use std::path::Path;
use std::str::FromStr;
use std::time::Duration;

use bridge_core::model::{
    AgentProfile, Project, ProjectId, Session, SessionId, SessionStatus, WorkspaceState, now_ms,
};
use bridge_core::terminal::{Snapshot, TerminalSize};
use sqlx::sqlite::{
    SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions, SqliteRow,
    SqliteSynchronous,
};
use sqlx::{Row, Sqlite, Transaction};
use uuid::Uuid;

const MIGRATIONS: &[(i64, &str, &str)] =
    &[(1, "initial", include_str!("../migrations/0001_initial.sql"))];

const PROFILES_SEEDED: &str = "profiles_seeded";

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
}

impl From<serde_json::Error> for StorageError {
    fn from(error: serde_json::Error) -> Self {
        Self::Corrupt(error.to_string())
    }
}

#[derive(Debug, Clone)]
pub struct Database {
    pool: SqlitePool,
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
        let pool = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(options)
            .await?;
        let database = Self { pool };
        database.migrate().await?;
        Ok(database)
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
        for (version, name, sql) in MIGRATIONS.iter().filter(|migration| migration.0 > current) {
            let mut transaction = self.pool.begin().await?;
            sqlx::raw_sql(*sql).execute(&mut *transaction).await?;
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

    pub async fn list_projects(&self) -> Result<Vec<Project>, StorageError> {
        sqlx::query("SELECT * FROM projects ORDER BY created_at, name")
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

    pub async fn insert_project(&self, project: &Project) -> Result<(), StorageError> {
        sqlx::query(
            "INSERT INTO projects (id, name, path, remote_url, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(project.id.to_string())
        .bind(&project.name)
        .bind(&project.path)
        .bind(&project.remote_url)
        .bind(project.created_at)
        .bind(project.updated_at)
        .execute(&self.pool)
        .await
        .map_err(|error| conflict(error, "a project with this path"))?;
        Ok(())
    }

    pub async fn update_project(&self, project: &Project) -> Result<bool, StorageError> {
        let result = sqlx::query(
            "UPDATE projects SET name = ?, remote_url = ?, updated_at = ? WHERE id = ?",
        )
        .bind(&project.name)
        .bind(&project.remote_url)
        .bind(project.updated_at)
        .bind(project.id.to_string())
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn delete_project(&self, id: ProjectId) -> Result<bool, StorageError> {
        let result = sqlx::query("DELETE FROM projects WHERE id = ?")
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn seed_profiles(&self, profiles: &[AgentProfile]) -> Result<bool, StorageError> {
        let mut transaction = self.pool.begin().await?;
        let seeded: Option<String> = sqlx::query_scalar("SELECT value FROM metadata WHERE key = ?")
            .bind(PROFILES_SEEDED)
            .fetch_optional(&mut *transaction)
            .await?;
        if seeded.is_some() {
            return Ok(false);
        }
        for profile in profiles {
            write_profile(&mut transaction, profile, false).await?;
        }
        sqlx::query("INSERT INTO metadata (key, value) VALUES (?, ?)")
            .bind(PROFILES_SEEDED)
            .bind(now_ms().to_string())
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(true)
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
        let mut transaction = self.pool.begin().await?;
        write_profile(&mut transaction, profile, false).await?;
        transaction.commit().await?;
        Ok(())
    }

    pub async fn update_profile(&self, profile: &AgentProfile) -> Result<bool, StorageError> {
        let mut transaction = self.pool.begin().await?;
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
        sqlx::query("SELECT * FROM sessions ORDER BY created_at")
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

    pub async fn save_session(&self, session: &Session) -> Result<(), StorageError> {
        sqlx::query(
            "INSERT INTO sessions (
                id, project_id, agent_profile_id, name, launch_configuration, cwd, status, error,
                started_at, ended_at, exit_code, exit_signal, process_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET
                agent_profile_id = excluded.agent_profile_id,
                name = excluded.name,
                launch_configuration = excluded.launch_configuration,
                cwd = excluded.cwd,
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
        .bind(session.status.as_str())
        .bind(&session.error)
        .bind(session.started_at)
        .bind(session.ended_at)
        .bind(session.exit_code)
        .bind(&session.exit_signal)
        .bind(session.process_id.map(i64::from))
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

    pub async fn load_workspace(&self) -> Result<WorkspaceState, StorageError> {
        let state: Option<String> =
            sqlx::query_scalar("SELECT state FROM workspace_state WHERE id = 1")
                .fetch_optional(&self.pool)
                .await?;
        match state {
            Some(json) => match serde_json::from_str(&json) {
                Ok(state) => Ok(state),
                Err(error) => {
                    tracing::warn!(%error, "stored workspace state is invalid, using defaults");
                    Ok(WorkspaceState::default())
                }
            },
            None => Ok(WorkspaceState::default()),
        }
    }

    pub async fn save_workspace(&self, state: &WorkspaceState) -> Result<(), StorageError> {
        sqlx::query(
            "INSERT INTO workspace_state (id, state, updated_at) VALUES (1, ?, ?)
             ON CONFLICT (id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at",
        )
        .bind(serde_json::to_string(state)?)
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        Ok(())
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

async fn write_profile(
    transaction: &mut Transaction<'_, Sqlite>,
    profile: &AgentProfile,
    update: bool,
) -> Result<bool, StorageError> {
    let args = serde_json::to_string(&profile.args)?;
    let env = serde_json::to_string(&profile.env)?;
    let result = if update {
        sqlx::query(
            "UPDATE agent_profiles SET name = ?, command = ?, args = ?, env = ?, updated_at = ?
             WHERE id = ?",
        )
        .bind(&profile.name)
        .bind(&profile.command)
        .bind(args)
        .bind(env)
        .bind(profile.updated_at)
        .bind(&profile.id)
        .execute(&mut **transaction)
        .await?
    } else {
        sqlx::query(
            "INSERT INTO agent_profiles (id, name, command, args, env, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&profile.id)
        .bind(&profile.name)
        .bind(&profile.command)
        .bind(args)
        .bind(env)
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

fn project_from_row(row: &SqliteRow) -> Result<Project, StorageError> {
    Ok(Project {
        id: parse_uuid(row.try_get("id")?)?,
        name: row.try_get("name")?,
        path: row.try_get("path")?,
        remote_url: row.try_get("remote_url")?,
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
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}
