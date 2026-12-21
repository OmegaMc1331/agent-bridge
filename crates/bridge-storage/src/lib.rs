use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::time::Duration;

use bridge_core::model::{
    AgentProfile, GitOperation, OperationKind, OperationState, Project, ProjectId, Repository,
    RepositoryId, Session, SessionId, SessionStatus, Worktree, WorktreeId, WorktreeOrigin, now_ms,
};
use bridge_core::preferences::Preferences;
use bridge_core::terminal::{Snapshot, TerminalSize};
use bridge_core::workspace::{Layout, SavedLayout, Workspace};
use serde_json::Value;
use sqlx::sqlite::{
    SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteRow,
    SqliteSynchronous,
};
use sqlx::{Row, Sqlite, Transaction};
use uuid::Uuid;

mod integrations;
pub mod maintenance;
mod retry;
mod supervision;

pub use integrations::{GeneratedFile, IntegrationRecord, TokenRecord};
pub use retry::{Attempts, BACKGROUND_PATIENCE, REQUEST_PATIENCE, WriteStats};
pub use supervision::{
    AGENT_RULES_SEEDED, EventQuery, MAX_EVENT_PAGE, NotificationQuery, RULES_SEEDED, Trimmed,
};

const MIGRATIONS: &[(i64, &str, &str)] = &[
    (1, "initial", include_str!("../migrations/0001_initial.sql")),
    (
        2,
        "workspace",
        include_str!("../migrations/0002_workspace.sql"),
    ),
    (3, "git", include_str!("../migrations/0003_git.sql")),
    (
        4,
        "supervision",
        include_str!("../migrations/0004_supervision.sql"),
    ),
    (
        5,
        "integrations",
        include_str!("../migrations/0005_integrations.sql"),
    ),
];

pub const PROFILES_SEEDED: &str = "profiles_seeded";
pub const ANTIGRAVITY_PROFILE_SEEDED: &str = "antigravity_profile_seeded";

#[derive(Debug, thiserror::Error)]
pub enum StorageError {
    #[error("database error: {0}")]
    Database(#[from] sqlx::Error),
    #[error("stored data is invalid: {0}")]
    Corrupt(String),
    #[error(
        "the database uses schema version {found}, but this version of Agent Bridge supports up to {supported}"
    )]
    NewerSchema { found: i64, supported: i64 },
    #[error("{0} already exists")]
    Conflict(&'static str),
    #[error("{0}")]
    Invalid(String),
    #[error("could not back up the database before upgrading it: {0}")]
    Backup(sqlx::Error),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkspaceSave {
    Saved(u64),
    Stale(u64),
}

impl From<serde_json::Error> for StorageError {
    fn from(error: serde_json::Error) -> Self {
        Self::Corrupt(error.to_string())
    }
}

/// The sessions [`Database::list_sessions_within`] reads.
#[derive(Debug, Clone, Copy)]
pub enum SessionsWithin<'a> {
    Projects(&'a [ProjectId]),
    Worktree(WorktreeId),
    Session(SessionId),
}

#[derive(Debug, Clone)]
pub struct Database {
    pool: SqlitePool,
    path: PathBuf,
    retries: std::sync::Arc<retry::Retries>,
}

impl Database {
    pub async fn open(path: &Path) -> Result<Self, StorageError> {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(5));
        let migrating = Self::connect(path, options.clone(), 1).await?;
        let migrated = migrating.migrate().await;
        migrating.close().await;
        migrated?;
        Self::connect(path, options, 4).await
    }

    async fn connect(
        path: &Path,
        options: SqliteConnectOptions,
        connections: u32,
    ) -> Result<Self, StorageError> {
        // The connections stay open for the daemon's life. sqlx otherwise closes
        // one after ten idle minutes or thirty minutes of use and opens another,
        // and opening one runs `PRAGMA journal_mode`, which waits for the locks
        // of the other connections: on a disk slowed for a few seconds (an
        // antivirus scanning the data folder), it outlasted the busy timeout
        // and requests failed with "database is locked".
        let pool = SqlitePoolOptions::new()
            .max_connections(connections)
            .idle_timeout(None)
            .max_lifetime(None)
            .connect_with(options)
            .await?;
        Ok(Self {
            pool,
            path: path.to_path_buf(),
            retries: std::sync::Arc::default(),
        })
    }

    /// Starts a transaction that holds the write lock from its first
    /// statement. A deferred transaction that reads first fails at once with
    /// "database is locked" when another connection commits before it writes
    /// (WAL mode does not wait in that case); this one waits for the busy
    /// timeout instead, like a single statement.
    pub(crate) async fn write(&self) -> Result<Transaction<'static, Sqlite>, StorageError> {
        Ok(self.pool.begin_with("BEGIN IMMEDIATE").await?)
    }

    pub async fn close(&self) {
        self.pool.close().await;
    }

    pub fn schema_version() -> i64 {
        MIGRATIONS.last().map_or(0, |migration| migration.0)
    }

    async fn migrate(&self) -> Result<(), StorageError> {
        sqlx::raw_sql(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY NOT NULL,
                name TEXT NOT NULL,
                applied_at INTEGER NOT NULL
            ) STRICT",
        )
        .execute(&self.pool)
        .await?;
        let current: i64 =
            sqlx::query_scalar("SELECT COALESCE(MAX(version), 0) FROM schema_migrations")
                .fetch_one(&self.pool)
                .await?;
        let supported = Self::schema_version();
        if current > supported {
            return Err(StorageError::NewerSchema {
                found: current,
                supported,
            });
        }
        if current > 0 && current < supported {
            let backup = self.backup(current).await?;
            tracing::info!(
                path = %backup.display(),
                from = current,
                to = supported,
                "backed up the database before upgrading it"
            );
        }
        for (version, name, sql) in MIGRATIONS.iter().filter(|migration| migration.0 > current) {
            let mut transaction = self.write().await?;
            sqlx::raw_sql(*sql).execute(&mut *transaction).await?;
            if *version == 2 {
                convert_workspace(&mut transaction).await?;
            }
            sqlx::query(
                "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
            )
            .bind(version)
            .bind(name)
            .bind(now_ms())
            .execute(&mut *transaction)
            .await?;
            transaction.commit().await?;
            tracing::info!(version, name, "applied database migration");
        }
        Ok(())
    }

    pub fn backup_path(&self, version: i64, stamp: i64) -> PathBuf {
        let name = self.path.file_name().map_or_else(
            || "agent-bridge.db".into(),
            |name| name.to_string_lossy().into_owned(),
        );
        self.path
            .with_file_name(format!("{name}.schema-{version}.{stamp}.backup"))
    }

    async fn backup(&self, version: i64) -> Result<PathBuf, StorageError> {
        let backup = self.backup_path(version, now_ms());
        sqlx::query("VACUUM INTO ?")
            .bind(backup.to_string_lossy().into_owned())
            .execute(&self.pool)
            .await
            .map_err(StorageError::Backup)?;
        Ok(backup)
    }

    pub async fn list_projects(&self) -> Result<Vec<Project>, StorageError> {
        sqlx::query("SELECT * FROM projects ORDER BY position, created_at, name")
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(project_from_row)
            .collect()
    }

    pub async fn get_project(&self, id: ProjectId) -> Result<Option<Project>, StorageError> {
        sqlx::query("SELECT * FROM projects WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(project_from_row)
            .transpose()
    }

    pub async fn find_project_by_path(&self, path: &str) -> Result<Option<Project>, StorageError> {
        sqlx::query("SELECT * FROM projects WHERE path = ?")
            .bind(path)
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(project_from_row)
            .transpose()
    }

    pub async fn insert_project(&self, project: &mut Project) -> Result<(), StorageError> {
        project.position = sqlx::query_scalar(
            "INSERT INTO projects (
                id, name, path, remote_url, position, favorite, repository_id, created_at,
                updated_at
            ) VALUES (
                ?, ?, ?, ?, (SELECT COALESCE(MAX(position) + 1, 0) FROM projects), ?, ?, ?, ?
            )
            RETURNING position",
        )
        .bind(project.id.to_string())
        .bind(&project.name)
        .bind(&project.path)
        .bind(&project.remote_url)
        .bind(project.favorite)
        .bind(project.repository_id.map(|id| id.to_string()))
        .bind(project.created_at)
        .bind(project.updated_at)
        .fetch_one(&self.pool)
        .await
        .map_err(|error| conflict(error, "a project with this path"))?;
        Ok(())
    }

    pub async fn update_project(&self, project: &Project) -> Result<bool, StorageError> {
        let result = sqlx::query(
            "UPDATE projects SET name = ?, remote_url = ?, favorite = ?, updated_at = ?
             WHERE id = ?",
        )
        .bind(&project.name)
        .bind(&project.remote_url)
        .bind(project.favorite)
        .bind(project.updated_at)
        .bind(project.id.to_string())
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn reorder_projects(
        &self,
        order: &[ProjectId],
    ) -> Result<Vec<Project>, StorageError> {
        let mut transaction = self.write().await?;
        let current: Vec<String> =
            sqlx::query_scalar("SELECT id FROM projects ORDER BY position, created_at, name")
                .fetch_all(&mut *transaction)
                .await?;
        apply_order(
            &mut transaction,
            "UPDATE projects SET position = ? WHERE id = ?",
            &current,
            order,
            "project",
        )
        .await?;
        transaction.commit().await?;
        self.list_projects().await
    }

    pub async fn delete_project(&self, id: ProjectId) -> Result<bool, StorageError> {
        let result = sqlx::query("DELETE FROM projects WHERE id = ?")
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(result.rows_affected() == 1)
    }

    /// Creates built-in profiles once per `marker`, so a profile added by a later version reaches an
    /// existing database without bringing back one the user deleted. A profile with the same id or
    /// that already runs the same program is kept as it is, and the built-in one is not added.
    pub async fn seed_profiles(
        &self,
        marker: &str,
        profiles: &[AgentProfile],
    ) -> Result<Vec<String>, StorageError> {
        let mut transaction = self.write().await?;
        let seeded: Option<String> = sqlx::query_scalar("SELECT value FROM metadata WHERE key = ?")
            .bind(marker)
            .fetch_optional(&mut *transaction)
            .await?;
        if seeded.is_some() {
            return Ok(Vec::new());
        }
        let existing: Vec<(String, String)> =
            sqlx::query_as("SELECT id, command FROM agent_profiles")
                .fetch_all(&mut *transaction)
                .await?;
        let mut created = Vec::new();
        for profile in profiles {
            if let Some((id, _)) = existing
                .iter()
                .find(|(id, command)| *id == profile.id || same_program(command, &profile.command))
            {
                tracing::info!(
                    profile = %profile.id,
                    existing = %id,
                    "built-in agent profile not added: a profile with its id or program exists"
                );
                continue;
            }
            write_profile(&mut transaction, profile, false).await?;
            created.push(profile.id.clone());
        }
        sqlx::query("INSERT INTO metadata (key, value) VALUES (?, ?)")
            .bind(marker)
            .bind(now_ms().to_string())
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(created)
    }

    pub async fn list_profiles(&self) -> Result<Vec<AgentProfile>, StorageError> {
        sqlx::query("SELECT * FROM agent_profiles ORDER BY created_at, name")
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(profile_from_row)
            .collect()
    }

    pub async fn get_profile(&self, id: &str) -> Result<Option<AgentProfile>, StorageError> {
        sqlx::query("SELECT * FROM agent_profiles WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(profile_from_row)
            .transpose()
    }

    pub async fn insert_profile(&self, profile: &AgentProfile) -> Result<(), StorageError> {
        let mut transaction = self.write().await?;
        write_profile(&mut transaction, profile, false).await?;
        transaction.commit().await?;
        Ok(())
    }

    pub async fn update_profile(&self, profile: &AgentProfile) -> Result<bool, StorageError> {
        let mut transaction = self.write().await?;
        let updated = write_profile(&mut transaction, profile, true).await?;
        transaction.commit().await?;
        Ok(updated)
    }

    pub async fn delete_profile(&self, id: &str) -> Result<bool, StorageError> {
        let result = sqlx::query("DELETE FROM agent_profiles WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn list_sessions(&self) -> Result<Vec<Session>, StorageError> {
        sqlx::query("SELECT * FROM sessions ORDER BY position, created_at")
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(session_from_row)
            .collect()
    }

    /// The sessions of some projects, of one working tree or one session, read without the others:
    /// what a token limited to them may see takes the same time however busy the rest is.
    pub async fn list_sessions_within(
        &self,
        within: SessionsWithin<'_>,
    ) -> Result<Vec<Session>, StorageError> {
        let mut builder = sqlx::QueryBuilder::<Sqlite>::new("SELECT * FROM sessions WHERE ");
        match within {
            SessionsWithin::Projects(ids) => {
                if ids.is_empty() {
                    return Ok(Vec::new());
                }
                builder.push("project_id IN (");
                let mut separated = builder.separated(", ");
                for id in ids {
                    separated.push_bind(id.to_string());
                }
                separated.push_unseparated(")");
            }
            SessionsWithin::Worktree(id) => {
                builder.push("worktree_id = ").push_bind(id.to_string());
            }
            SessionsWithin::Session(id) => {
                builder.push("id = ").push_bind(id.to_string());
            }
        }
        builder.push(" ORDER BY position, created_at");
        builder
            .build()
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(session_from_row)
            .collect()
    }

    pub async fn get_session(&self, id: SessionId) -> Result<Option<Session>, StorageError> {
        sqlx::query("SELECT * FROM sessions WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(session_from_row)
            .transpose()
    }

    pub async fn next_session_position(&self, project: ProjectId) -> Result<i64, StorageError> {
        Ok(sqlx::query_scalar(
            "SELECT COALESCE(MAX(position) + 1, 0) FROM sessions WHERE project_id = ?",
        )
        .bind(project.to_string())
        .fetch_one(&self.pool)
        .await?)
    }

    pub async fn reorder_sessions(
        &self,
        project: ProjectId,
        order: &[SessionId],
    ) -> Result<Vec<Session>, StorageError> {
        let mut transaction = self.write().await?;
        let current: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM sessions WHERE project_id = ? ORDER BY position, created_at",
        )
        .bind(project.to_string())
        .fetch_all(&mut *transaction)
        .await?;
        apply_order(
            &mut transaction,
            "UPDATE sessions SET position = ? WHERE id = ?",
            &current,
            order,
            "session",
        )
        .await?;
        transaction.commit().await?;
        sqlx::query("SELECT * FROM sessions WHERE project_id = ? ORDER BY position, created_at")
            .bind(project.to_string())
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(session_from_row)
            .collect()
    }

    pub async fn save_session(&self, session: &Session) -> Result<(), StorageError> {
        sqlx::query(
            "INSERT INTO sessions (
                id, project_id, agent_profile_id, name, launch_configuration, cwd, repository_id,
                worktree_id, status, error, started_at, ended_at, exit_code, exit_signal,
                process_id, position, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET
                agent_profile_id = excluded.agent_profile_id,
                name = excluded.name,
                launch_configuration = excluded.launch_configuration,
                cwd = excluded.cwd,
                repository_id = excluded.repository_id,
                worktree_id = excluded.worktree_id,
                status = excluded.status,
                error = excluded.error,
                started_at = excluded.started_at,
                ended_at = excluded.ended_at,
                exit_code = excluded.exit_code,
                exit_signal = excluded.exit_signal,
                process_id = excluded.process_id,
                updated_at = excluded.updated_at",
        )
        .bind(session.id.to_string())
        .bind(session.project_id.to_string())
        .bind(&session.agent_profile_id)
        .bind(&session.name)
        .bind(serde_json::to_string(&session.launch_configuration)?)
        .bind(&session.cwd)
        .bind(session.repository_id.map(|id| id.to_string()))
        .bind(session.worktree_id.map(|id| id.to_string()))
        .bind(session.status.as_str())
        .bind(&session.error)
        .bind(session.started_at)
        .bind(session.ended_at)
        .bind(session.exit_code)
        .bind(&session.exit_signal)
        .bind(session.process_id.map(i64::from))
        .bind(session.position)
        .bind(session.created_at)
        .bind(session.updated_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn delete_session(&self, id: SessionId) -> Result<bool, StorageError> {
        let result = sqlx::query("DELETE FROM sessions WHERE id = ?")
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn interrupt_active_sessions(
        &self,
        reason: &str,
    ) -> Result<Vec<SessionId>, StorageError> {
        let now = now_ms();
        let rows = sqlx::query(
            "UPDATE sessions SET
                status = 'interrupted',
                error = ?,
                process_id = NULL,
                ended_at = COALESCE(
                    (SELECT captured_at FROM terminal_states WHERE session_id = sessions.id),
                    updated_at
                ),
                updated_at = ?
             WHERE status IN ('starting', 'running', 'stopping')
             RETURNING id",
        )
        .bind(reason)
        .bind(now)
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|row| parse_uuid(row.try_get("id")?))
            .collect()
    }

    pub async fn save_terminal_state(
        &self,
        session_id: SessionId,
        snapshot: &Snapshot,
        captured_at: i64,
    ) -> Result<(), StorageError> {
        sqlx::query(
            "INSERT INTO terminal_states (session_id, sequence, cols, rows, data, captured_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (session_id) DO UPDATE SET
                sequence = excluded.sequence,
                cols = excluded.cols,
                rows = excluded.rows,
                data = excluded.data,
                captured_at = excluded.captured_at",
        )
        .bind(session_id.to_string())
        .bind(i64::try_from(snapshot.sequence).unwrap_or(i64::MAX))
        .bind(i64::from(snapshot.size.cols))
        .bind(i64::from(snapshot.size.rows))
        .bind(&snapshot.data)
        .bind(captured_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn delete_terminal_state(&self, session_id: SessionId) -> Result<(), StorageError> {
        sqlx::query("DELETE FROM terminal_states WHERE session_id = ?")
            .bind(session_id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn load_terminal_state(
        &self,
        session_id: SessionId,
    ) -> Result<Option<(Snapshot, i64)>, StorageError> {
        let Some(row) = sqlx::query("SELECT * FROM terminal_states WHERE session_id = ?")
            .bind(session_id.to_string())
            .fetch_optional(&self.pool)
            .await?
        else {
            return Ok(None);
        };
        let dimension = |name: &str| -> Result<u16, StorageError> {
            u16::try_from(row.try_get::<i64, _>(name)?)
                .map_err(|_| StorageError::Corrupt(format!("terminal {name} out of range")))
        };
        let snapshot = Snapshot {
            sequence: u64::try_from(row.try_get::<i64, _>("sequence")?)
                .map_err(|_| StorageError::Corrupt("negative terminal sequence".into()))?,
            size: TerminalSize::clamped(dimension("cols")?, dimension("rows")?),
            data: row.try_get("data")?,
        };
        Ok(Some((snapshot, row.try_get("captured_at")?)))
    }

    pub async fn load_workspace(&self) -> Result<Workspace, StorageError> {
        let row = sqlx::query("SELECT state, revision FROM workspace_state WHERE id = 1")
            .fetch_optional(&self.pool)
            .await?;
        let Some(row) = row else {
            return Ok(Workspace::default());
        };
        let state: Value =
            serde_json::from_str(&row.try_get::<String, _>("state")?).unwrap_or(Value::Null);
        let mut workspace = Workspace::from_stored(&state);
        workspace.revision = u64::try_from(row.try_get::<i64, _>("revision")?).unwrap_or(0);
        Ok(workspace)
    }

    pub async fn save_workspace(
        &self,
        workspace: &Workspace,
    ) -> Result<WorkspaceSave, StorageError> {
        let base = i64::try_from(workspace.revision).unwrap_or(i64::MAX);
        let mut transaction = self.write().await?;
        let current: Option<i64> =
            sqlx::query_scalar("SELECT revision FROM workspace_state WHERE id = 1")
                .fetch_optional(&mut *transaction)
                .await?;
        let current = current.unwrap_or(0);
        if current != base {
            return Ok(WorkspaceSave::Stale(u64::try_from(current).unwrap_or(0)));
        }
        let next = current + 1;
        let mut stored = workspace.clone();
        stored.revision = u64::try_from(next).unwrap_or(0);
        sqlx::query(
            "INSERT INTO workspace_state (id, state, revision, updated_at) VALUES (1, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET
                state = excluded.state,
                revision = excluded.revision,
                updated_at = excluded.updated_at",
        )
        .bind(serde_json::to_string(&stored)?)
        .bind(next)
        .bind(now_ms())
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(WorkspaceSave::Saved(stored.revision))
    }

    pub async fn load_preferences(&self) -> Result<Preferences, StorageError> {
        let state: Option<String> =
            sqlx::query_scalar("SELECT state FROM preferences WHERE id = 1")
                .fetch_optional(&self.pool)
                .await?;
        Ok(state
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .map_or_else(Preferences::default, |value| {
                Preferences::from_stored(&value)
            }))
    }

    pub async fn save_preferences(&self, preferences: &Preferences) -> Result<(), StorageError> {
        sqlx::query(
            "INSERT INTO preferences (id, state, updated_at) VALUES (1, ?, ?)
             ON CONFLICT (id) DO UPDATE SET
                state = excluded.state,
                updated_at = excluded.updated_at",
        )
        .bind(preferences.to_stored()?.to_string())
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn list_layouts(&self) -> Result<Vec<SavedLayout>, StorageError> {
        sqlx::query("SELECT * FROM layouts ORDER BY name_key")
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(layout_from_row)
            .collect()
    }

    pub async fn get_layout(&self, id: Uuid) -> Result<Option<SavedLayout>, StorageError> {
        sqlx::query("SELECT * FROM layouts WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(layout_from_row)
            .transpose()
    }

    pub async fn find_layout_by_name(
        &self,
        name: &str,
    ) -> Result<Option<SavedLayout>, StorageError> {
        sqlx::query("SELECT * FROM layouts WHERE name_key = ?")
            .bind(name.to_lowercase())
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(layout_from_row)
            .transpose()
    }

    pub async fn count_layouts(&self) -> Result<usize, StorageError> {
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM layouts")
            .fetch_one(&self.pool)
            .await?;
        Ok(usize::try_from(count).unwrap_or(usize::MAX))
    }

    pub async fn save_layout(&self, layout: &SavedLayout) -> Result<(), StorageError> {
        sqlx::query(
            "INSERT INTO layouts (id, name, name_key, layout, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET
                name = excluded.name,
                name_key = excluded.name_key,
                layout = excluded.layout,
                updated_at = excluded.updated_at",
        )
        .bind(layout.id.to_string())
        .bind(&layout.name)
        .bind(layout.name.to_lowercase())
        .bind(serde_json::to_string(&layout.layout)?)
        .bind(layout.created_at)
        .bind(layout.updated_at)
        .execute(&self.pool)
        .await
        .map_err(|error| conflict(error, "a layout with this name"))?;
        Ok(())
    }

    pub async fn delete_layout(&self, id: Uuid) -> Result<bool, StorageError> {
        let result = sqlx::query("DELETE FROM layouts WHERE id = ?")
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn set_project_repository(
        &self,
        project: ProjectId,
        repository: Option<RepositoryId>,
    ) -> Result<(), StorageError> {
        sqlx::query("UPDATE projects SET repository_id = ? WHERE id = ?")
            .bind(repository.map(|id| id.to_string()))
            .bind(project.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn list_repositories(&self) -> Result<Vec<Repository>, StorageError> {
        sqlx::query("SELECT * FROM repositories ORDER BY created_at")
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(repository_from_row)
            .collect()
    }

    pub async fn get_repository(
        &self,
        id: RepositoryId,
    ) -> Result<Option<Repository>, StorageError> {
        sqlx::query("SELECT * FROM repositories WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(repository_from_row)
            .transpose()
    }

    pub async fn ensure_repository(&self, common_dir: &str) -> Result<Repository, StorageError> {
        sqlx::query(
            "INSERT INTO repositories (id, common_dir, created_at) VALUES (?, ?, ?)
             ON CONFLICT (common_dir) DO NOTHING",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(common_dir)
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        let row = sqlx::query("SELECT * FROM repositories WHERE common_dir = ?")
            .bind(common_dir)
            .fetch_one(&self.pool)
            .await?;
        repository_from_row(&row)
    }

    pub async fn list_worktrees(&self) -> Result<Vec<Worktree>, StorageError> {
        sqlx::query("SELECT * FROM worktrees ORDER BY created_at, name")
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(worktree_from_row)
            .collect()
    }

    pub async fn project_worktrees(
        &self,
        project: ProjectId,
    ) -> Result<Vec<Worktree>, StorageError> {
        sqlx::query("SELECT * FROM worktrees WHERE project_id = ? ORDER BY created_at, name")
            .bind(project.to_string())
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(worktree_from_row)
            .collect()
    }

    pub async fn repository_worktrees(
        &self,
        repository: RepositoryId,
    ) -> Result<Vec<Worktree>, StorageError> {
        sqlx::query("SELECT * FROM worktrees WHERE repository_id = ? ORDER BY created_at, name")
            .bind(repository.to_string())
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(worktree_from_row)
            .collect()
    }

    pub async fn get_worktree(&self, id: WorktreeId) -> Result<Option<Worktree>, StorageError> {
        sqlx::query("SELECT * FROM worktrees WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(worktree_from_row)
            .transpose()
    }

    pub async fn find_worktree_by_path(
        &self,
        path: &str,
    ) -> Result<Option<Worktree>, StorageError> {
        sqlx::query("SELECT * FROM worktrees WHERE path = ?")
            .bind(path)
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(worktree_from_row)
            .transpose()
    }

    pub async fn insert_worktree(&self, worktree: &Worktree) -> Result<(), StorageError> {
        sqlx::query(
            "INSERT INTO worktrees (
                id, repository_id, project_id, name, path, admin_dir, origin, created_at,
                updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(worktree.id.to_string())
        .bind(worktree.repository_id.to_string())
        .bind(worktree.project_id.to_string())
        .bind(&worktree.name)
        .bind(&worktree.path)
        .bind(&worktree.admin_dir)
        .bind(worktree.origin.as_str())
        .bind(worktree.created_at)
        .bind(worktree.updated_at)
        .execute(&self.pool)
        .await
        .map_err(|error| conflict(error, "a worktree with this path"))?;
        Ok(())
    }

    pub async fn relocate_worktree(
        &self,
        id: WorktreeId,
        path: &str,
        admin_dir: &str,
    ) -> Result<bool, StorageError> {
        let result = sqlx::query(
            "UPDATE worktrees SET path = ?, admin_dir = ?, updated_at = ? WHERE id = ?",
        )
        .bind(path)
        .bind(admin_dir)
        .bind(now_ms())
        .bind(id.to_string())
        .execute(&self.pool)
        .await
        .map_err(|error| conflict(error, "a worktree with this path"))?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn delete_worktree(&self, id: WorktreeId) -> Result<bool, StorageError> {
        let result = sqlx::query("DELETE FROM worktrees WHERE id = ?")
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn associate_sessions(
        &self,
        project: ProjectId,
        cwd: &str,
        repository: RepositoryId,
        worktree: WorktreeId,
    ) -> Result<u64, StorageError> {
        let result = sqlx::query(
            "UPDATE sessions SET repository_id = ?, worktree_id = ?
             WHERE project_id = ? AND cwd = ? AND worktree_id IS NULL",
        )
        .bind(repository.to_string())
        .bind(worktree.to_string())
        .bind(project.to_string())
        .bind(cwd)
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected())
    }

    pub async fn insert_operation(&self, operation: &GitOperation) -> Result<(), StorageError> {
        sqlx::query(
            "INSERT INTO git_operations (
                id, kind, project_id, repository_id, worktree_id, request, state, error_code,
                error, created_at, finished_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(operation.id.to_string())
        .bind(operation.kind.as_str())
        .bind(operation.project_id.to_string())
        .bind(operation.repository_id.to_string())
        .bind(operation.worktree_id.map(|id| id.to_string()))
        .bind(serde_json::to_string(&operation.request)?)
        .bind(operation.state.as_str())
        .bind(&operation.error_code)
        .bind(&operation.error)
        .bind(operation.created_at)
        .bind(operation.finished_at)
        .execute(&self.pool)
        .await
        .map_err(|error| conflict(error, "an operation with this id"))?;
        Ok(())
    }

    pub async fn finish_operation(&self, operation: &GitOperation) -> Result<(), StorageError> {
        sqlx::query(
            "UPDATE git_operations SET
                state = ?, worktree_id = ?, error_code = ?, error = ?, finished_at = ?
             WHERE id = ?",
        )
        .bind(operation.state.as_str())
        .bind(operation.worktree_id.map(|id| id.to_string()))
        .bind(&operation.error_code)
        .bind(&operation.error)
        .bind(operation.finished_at)
        .bind(operation.id.to_string())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn get_operation(&self, id: Uuid) -> Result<Option<GitOperation>, StorageError> {
        sqlx::query("SELECT * FROM git_operations WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(operation_from_row)
            .transpose()
    }

    pub async fn unresolved_operations(
        &self,
        repository: RepositoryId,
    ) -> Result<Vec<GitOperation>, StorageError> {
        sqlx::query(
            "SELECT * FROM git_operations
             WHERE repository_id = ? AND state IN ('failed', 'interrupted')
             ORDER BY created_at",
        )
        .bind(repository.to_string())
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(operation_from_row)
        .collect()
    }

    pub async fn interrupt_running_operations(&self) -> Result<u64, StorageError> {
        let result = sqlx::query(
            "UPDATE git_operations SET
                state = 'interrupted',
                error_code = 'interrupted',
                error = 'Agent Bridge stopped before the operation finished',
                finished_at = ?
             WHERE state = 'running'",
        )
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected())
    }

    pub async fn insert_browser_session(
        &self,
        token_hash: &str,
        created_at: i64,
        expires_at: i64,
    ) -> Result<(), StorageError> {
        sqlx::query(
            "INSERT INTO browser_sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)",
        )
        .bind(token_hash)
        .bind(created_at)
        .bind(expires_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn extend_browser_session(
        &self,
        token_hash: &str,
        expires_at: i64,
    ) -> Result<(), StorageError> {
        sqlx::query("UPDATE browser_sessions SET expires_at = ? WHERE token_hash = ?")
            .bind(expires_at)
            .bind(token_hash)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn browser_sessions(&self, now: i64) -> Result<Vec<(String, i64)>, StorageError> {
        sqlx::query("DELETE FROM browser_sessions WHERE expires_at <= ?")
            .bind(now)
            .execute(&self.pool)
            .await?;
        let rows = sqlx::query("SELECT token_hash, expires_at FROM browser_sessions")
            .fetch_all(&self.pool)
            .await?;
        rows.iter()
            .map(|row| Ok((row.try_get("token_hash")?, row.try_get("expires_at")?)))
            .collect()
    }

    pub async fn delete_browser_session(&self, token_hash: &str) -> Result<(), StorageError> {
        sqlx::query("DELETE FROM browser_sessions WHERE token_hash = ?")
            .bind(token_hash)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}

async fn apply_order(
    transaction: &mut Transaction<'_, Sqlite>,
    statement: &'static str,
    current: &[String],
    order: &[Uuid],
    what: &str,
) -> Result<(), StorageError> {
    let wanted: Vec<String> = order.iter().map(ToString::to_string).collect();
    if let Some(unknown) = wanted.iter().find(|id| !current.contains(id)) {
        return Err(StorageError::Invalid(format!(
            "{what} {unknown} is not part of this list"
        )));
    }
    if wanted.iter().collect::<HashSet<_>>().len() != wanted.len() {
        return Err(StorageError::Invalid(format!("a {what} is listed twice")));
    }
    let rest = current.iter().filter(|id| !wanted.contains(id));
    for (position, id) in wanted.iter().chain(rest).enumerate() {
        sqlx::query(statement)
            .bind(i64::try_from(position).unwrap_or(i64::MAX))
            .bind(id)
            .execute(&mut **transaction)
            .await?;
    }
    Ok(())
}

async fn convert_workspace(transaction: &mut Transaction<'_, Sqlite>) -> Result<(), StorageError> {
    let stored: Option<String> =
        sqlx::query_scalar("SELECT state FROM workspace_state WHERE id = 1")
            .fetch_optional(&mut **transaction)
            .await?;
    let legacy: Value = stored
        .as_deref()
        .and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or(Value::Null);
    let workspace = Workspace::from_legacy(&legacy);
    let preferences = Preferences::from_legacy(legacy.get("preferences").unwrap_or(&Value::Null));
    if let Some(stored) = stored {
        sqlx::query("INSERT INTO metadata (key, value) VALUES ('workspace_v1', ?)")
            .bind(stored)
            .execute(&mut **transaction)
            .await?;
    }
    sqlx::query(
        "INSERT INTO workspace_state (id, state, revision, updated_at) VALUES (1, ?, 0, ?)
         ON CONFLICT (id) DO UPDATE SET
            state = excluded.state,
            revision = 0,
            updated_at = excluded.updated_at",
    )
    .bind(serde_json::to_string(&workspace)?)
    .bind(now_ms())
    .execute(&mut **transaction)
    .await?;
    sqlx::query("INSERT INTO preferences (id, state, updated_at) VALUES (1, ?, ?)")
        .bind(preferences.to_stored()?.to_string())
        .bind(now_ms())
        .execute(&mut **transaction)
        .await?;
    Ok(())
}

fn same_program(command: &str, other: &str) -> bool {
    let name = |command: &str| {
        Path::new(command.trim())
            .file_stem()
            .map(|stem| stem.to_string_lossy().to_lowercase())
    };
    name(command) == name(other)
}

async fn write_profile(
    transaction: &mut Transaction<'_, Sqlite>,
    profile: &AgentProfile,
    update: bool,
) -> Result<bool, StorageError> {
    let args = serde_json::to_string(&profile.args)?;
    let env = serde_json::to_string(&profile.env)?;
    let result = if update {
        sqlx::query(
            "UPDATE agent_profiles SET name = ?, command = ?, args = ?, env = ?, adapter = ?,
                verified = ?, updated_at = ?
             WHERE id = ?",
        )
        .bind(&profile.name)
        .bind(&profile.command)
        .bind(args)
        .bind(env)
        .bind(&profile.adapter)
        .bind(profile.verified)
        .bind(profile.updated_at)
        .bind(&profile.id)
        .execute(&mut **transaction)
        .await?
    } else {
        sqlx::query(
            "INSERT INTO agent_profiles (id, name, command, args, env, adapter, verified,
                created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&profile.id)
        .bind(&profile.name)
        .bind(&profile.command)
        .bind(args)
        .bind(env)
        .bind(&profile.adapter)
        .bind(profile.verified)
        .bind(profile.created_at)
        .bind(profile.updated_at)
        .execute(&mut **transaction)
        .await
        .map_err(|error| conflict(error, "an agent profile with this id"))?
    };
    Ok(result.rows_affected() == 1)
}

fn conflict(error: sqlx::Error, what: &'static str) -> StorageError {
    match &error {
        sqlx::Error::Database(database) if database.is_unique_violation() => {
            StorageError::Conflict(what)
        }
        _ => StorageError::Database(error),
    }
}

fn parse_uuid(value: String) -> Result<Uuid, StorageError> {
    Uuid::from_str(&value).map_err(|_| StorageError::Corrupt(format!("invalid id `{value}`")))
}

fn optional_uuid(value: Option<String>) -> Result<Option<Uuid>, StorageError> {
    value.map(parse_uuid).transpose()
}

fn repository_from_row(row: &SqliteRow) -> Result<Repository, StorageError> {
    Ok(Repository {
        id: parse_uuid(row.try_get("id")?)?,
        common_dir: row.try_get("common_dir")?,
        created_at: row.try_get("created_at")?,
    })
}

fn worktree_from_row(row: &SqliteRow) -> Result<Worktree, StorageError> {
    let origin: String = row.try_get("origin")?;
    Ok(Worktree {
        id: parse_uuid(row.try_get("id")?)?,
        repository_id: parse_uuid(row.try_get("repository_id")?)?,
        project_id: parse_uuid(row.try_get("project_id")?)?,
        name: row.try_get("name")?,
        path: row.try_get("path")?,
        admin_dir: row.try_get("admin_dir")?,
        origin: WorktreeOrigin::parse(&origin)
            .ok_or_else(|| StorageError::Corrupt(format!("unknown worktree origin `{origin}`")))?,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

fn operation_from_row(row: &SqliteRow) -> Result<GitOperation, StorageError> {
    let kind: String = row.try_get("kind")?;
    let state: String = row.try_get("state")?;
    Ok(GitOperation {
        id: parse_uuid(row.try_get("id")?)?,
        kind: OperationKind::parse(&kind)
            .ok_or_else(|| StorageError::Corrupt(format!("unknown operation `{kind}`")))?,
        project_id: parse_uuid(row.try_get("project_id")?)?,
        repository_id: parse_uuid(row.try_get("repository_id")?)?,
        worktree_id: optional_uuid(row.try_get("worktree_id")?)?,
        request: serde_json::from_str(&row.try_get::<String, _>("request")?)?,
        state: OperationState::parse(&state)
            .ok_or_else(|| StorageError::Corrupt(format!("unknown operation state `{state}`")))?,
        error_code: row.try_get("error_code")?,
        error: row.try_get("error")?,
        created_at: row.try_get("created_at")?,
        finished_at: row.try_get("finished_at")?,
    })
}

fn project_from_row(row: &SqliteRow) -> Result<Project, StorageError> {
    Ok(Project {
        id: parse_uuid(row.try_get("id")?)?,
        name: row.try_get("name")?,
        path: row.try_get("path")?,
        remote_url: row.try_get("remote_url")?,
        position: row.try_get("position")?,
        favorite: row.try_get("favorite")?,
        repository_id: optional_uuid(row.try_get("repository_id")?)?,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

fn profile_from_row(row: &SqliteRow) -> Result<AgentProfile, StorageError> {
    Ok(AgentProfile {
        id: row.try_get("id")?,
        name: row.try_get("name")?,
        command: row.try_get("command")?,
        args: serde_json::from_str(&row.try_get::<String, _>("args")?)?,
        env: serde_json::from_str(&row.try_get::<String, _>("env")?)?,
        adapter: row.try_get("adapter")?,
        verified: row.try_get("verified")?,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

fn session_from_row(row: &SqliteRow) -> Result<Session, StorageError> {
    let status: String = row.try_get("status")?;
    Ok(Session {
        id: parse_uuid(row.try_get("id")?)?,
        project_id: parse_uuid(row.try_get("project_id")?)?,
        agent_profile_id: row.try_get("agent_profile_id")?,
        name: row.try_get("name")?,
        launch_configuration: serde_json::from_str(
            &row.try_get::<String, _>("launch_configuration")?,
        )?,
        cwd: row.try_get("cwd")?,
        repository_id: optional_uuid(row.try_get("repository_id")?)?,
        worktree_id: optional_uuid(row.try_get("worktree_id")?)?,
        status: SessionStatus::parse(&status)
            .ok_or_else(|| StorageError::Corrupt(format!("unknown session status `{status}`")))?,
        error: row.try_get("error")?,
        started_at: row.try_get("started_at")?,
        ended_at: row.try_get("ended_at")?,
        exit_code: row.try_get("exit_code")?,
        exit_signal: row.try_get("exit_signal")?,
        process_id: row
            .try_get::<Option<i64>, _>("process_id")?
            .and_then(|pid| u32::try_from(pid).ok()),
        position: row.try_get("position")?,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

fn layout_from_row(row: &SqliteRow) -> Result<SavedLayout, StorageError> {
    let layout: Layout = serde_json::from_str(&row.try_get::<String, _>("layout")?)?;
    Ok(SavedLayout {
        id: parse_uuid(row.try_get("id")?)?,
        name: row.try_get("name")?,
        layout: layout.repaired(),
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

#[cfg(test)]
mod tests {
    use super::Database;

    #[tokio::test]
    async fn the_connections_are_never_replaced_while_the_daemon_runs() {
        let folder = tempfile::tempdir().unwrap();
        let database = Database::open(&folder.path().join("bridge.db"))
            .await
            .unwrap();
        let options = database.pool.options();
        assert_eq!(options.get_idle_timeout(), None);
        assert_eq!(options.get_max_lifetime(), None);
    }
}
