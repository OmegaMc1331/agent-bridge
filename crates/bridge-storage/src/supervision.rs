use bridge_core::model::SessionId;
use bridge_core::supervision::{
    Category, EventKind, EventSource, Execution, ExecutionId, ExecutionState, Notification,
    NotificationId, NotificationRule, RuleId, Severity, StopReason, SupervisionEvent,
};
use sqlx::sqlite::SqliteRow;
use sqlx::{QueryBuilder, Row, Sqlite, Transaction};

use crate::{Database, StorageError, optional_uuid, parse_uuid};

/// The largest page a caller shows. A read returns one item more, so the
/// caller can tell whether another page follows.
pub const MAX_EVENT_PAGE: usize = 500;
pub const RULES_SEEDED: &str = "notification_rules_seeded";
pub const AGENT_RULES_SEEDED: &str = "agent_notification_rules_seeded";

// Two subqueries, each one search of the primary key: MIN and MAX in a single
// statement make SQLite read every event.
const EVENT_RANGE: &str = "SELECT (SELECT MIN(sequence) FROM supervision_events) AS oldest,
        (SELECT MAX(sequence) FROM supervision_events) AS latest";

// The latest run of each session that still exists. Runs of deleted sessions
// stay in the history, up to its limit, and are not read here; the cross join
// keeps sessions as the outer loop.
const LATEST_EXECUTIONS: &str = "SELECT e.* FROM sessions s
     CROSS JOIN session_executions e
       ON e.session_id = s.id
      AND e.number = (SELECT MAX(number) FROM session_executions WHERE session_id = s.id)";

#[derive(Debug, Clone, Default)]
pub struct EventQuery {
    pub before: Option<i64>,
    pub after: Option<i64>,
    pub limit: usize,
    pub project_id: Option<String>,
    /// When set, only events of these projects; an empty list matches none.
    pub project_ids: Option<Vec<String>>,
    pub worktree_id: Option<String>,
    pub session_id: Option<String>,
    pub execution_id: Option<String>,
    pub categories: Vec<Category>,
    pub severities: Vec<Severity>,
    pub kinds: Vec<EventKind>,
    pub since: Option<i64>,
    pub until: Option<i64>,
    pub text: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct NotificationQuery {
    pub before: Option<i64>,
    pub limit: usize,
    pub unread_only: bool,
    pub session_id: Option<String>,
    /// When set, only notifications of these projects; an empty list matches none.
    pub project_ids: Option<Vec<String>>,
    pub worktree_id: Option<String>,
    pub execution_id: Option<String>,
    pub severities: Vec<Severity>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Trimmed {
    pub events: u64,
    pub notifications: u64,
    pub executions: u64,
}

impl Database {
    pub async fn next_execution_number(&self, session: SessionId) -> Result<i64, StorageError> {
        Ok(sqlx::query_scalar(
            "SELECT COALESCE(MAX(number), 0) + 1 FROM session_executions WHERE session_id = ?",
        )
        .bind(session.to_string())
        .fetch_one(&self.pool)
        .await?)
    }

    pub async fn insert_execution(&self, execution: &Execution) -> Result<(), StorageError> {
        sqlx::query(
            "INSERT INTO session_executions (id, session_id, number, session_name, project_id,
                repository_id, worktree_id, worktree_path, branch, profile_id, profile_name, program,
                process_id, state, stop_reason, exit_code, exit_signal, error, started_at, ended_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(execution.id.to_string())
        .bind(execution.session_id.to_string())
        .bind(execution.number)
        .bind(&execution.session_name)
        .bind(execution.project_id.map(|id| id.to_string()))
        .bind(execution.repository_id.map(|id| id.to_string()))
        .bind(execution.worktree_id.map(|id| id.to_string()))
        .bind(&execution.worktree_path)
        .bind(&execution.branch)
        .bind(&execution.profile_id)
        .bind(&execution.profile_name)
        .bind(&execution.program)
        .bind(execution.process_id.map(i64::from))
        .bind(execution.state.as_str())
        .bind(execution.stop_reason.map(StopReason::as_str))
        .bind(execution.exit_code)
        .bind(&execution.exit_signal)
        .bind(&execution.error)
        .bind(execution.started_at)
        .bind(execution.ended_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn finish_execution(&self, execution: &Execution) -> Result<(), StorageError> {
        sqlx::query(
            "UPDATE session_executions SET state = ?, stop_reason = ?, exit_code = ?,
                exit_signal = ?, error = ?, ended_at = ?, process_id = ?
             WHERE id = ? AND state = 'running'",
        )
        .bind(execution.state.as_str())
        .bind(execution.stop_reason.map(StopReason::as_str))
        .bind(execution.exit_code)
        .bind(&execution.exit_signal)
        .bind(&execution.error)
        .bind(execution.ended_at)
        .bind(execution.process_id.map(i64::from))
        .bind(execution.id.to_string())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn set_execution_branch(
        &self,
        id: ExecutionId,
        branch: &str,
    ) -> Result<(), StorageError> {
        sqlx::query("UPDATE session_executions SET branch = ? WHERE id = ? AND branch IS NULL")
            .bind(branch)
            .bind(id.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn get_execution(&self, id: ExecutionId) -> Result<Option<Execution>, StorageError> {
        sqlx::query("SELECT * FROM session_executions WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(execution_from_row)
            .transpose()
    }

    pub async fn session_executions(
        &self,
        session: SessionId,
        limit: usize,
    ) -> Result<Vec<Execution>, StorageError> {
        sqlx::query(
            "SELECT * FROM session_executions WHERE session_id = ? ORDER BY number DESC LIMIT ?",
        )
        .bind(session.to_string())
        .bind(i64::try_from(limit).unwrap_or(i64::MAX))
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(execution_from_row)
        .collect()
    }

    pub async fn latest_executions(&self) -> Result<Vec<Execution>, StorageError> {
        sqlx::query(LATEST_EXECUTIONS)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(execution_from_row)
            .collect()
    }

    /// The latest run of each of `sessions`, read without the others.
    pub async fn latest_executions_of(
        &self,
        sessions: &[SessionId],
    ) -> Result<Vec<Execution>, StorageError> {
        if sessions.is_empty() {
            return Ok(Vec::new());
        }
        let mut builder = QueryBuilder::<Sqlite>::new(
            "SELECT e.* FROM session_executions e
              WHERE e.number = (SELECT MAX(number) FROM session_executions WHERE session_id = e.session_id)",
        );
        let ids: Vec<String> = sessions.iter().map(ToString::to_string).collect();
        push_in(&mut builder, "e.session_id", ids.iter().map(String::as_str));
        builder
            .build()
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(execution_from_row)
            .collect()
    }

    // Executions still marked running belong to a daemon that stopped without
    // recording their end. Their exit was never observed, so no exit code is
    // set; the end is the last moment their terminal was saved, when known.
    pub async fn interrupt_running_executions(&self) -> Result<Vec<Execution>, StorageError> {
        sqlx::query(
            "UPDATE session_executions SET
                state = 'interrupted',
                stop_reason = 'daemon_lost',
                process_id = NULL,
                ended_at = (SELECT captured_at FROM terminal_states
                            WHERE terminal_states.session_id = session_executions.session_id
                              AND captured_at >= session_executions.started_at)
             WHERE state = 'running'
             RETURNING *",
        )
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(execution_from_row)
        .collect()
    }

    pub async fn insert_events(&self, events: &mut [SupervisionEvent]) -> Result<(), StorageError> {
        self.insert_journal(events, |_| None).await.map(drop)
    }

    /// Saves events and, in the same transaction, the notification `decide`
    /// returns for each of them once it has its sequence. Returns the
    /// notifications that were created; one whose key already exists is not.
    pub async fn insert_journal(
        &self,
        events: &mut [SupervisionEvent],
        mut decide: impl FnMut(&SupervisionEvent) -> Option<(Notification, String)> + Send,
    ) -> Result<Vec<Notification>, StorageError> {
        let mut transaction = self.write().await?;
        let mut created = Vec::new();
        for event in events.iter_mut() {
            event.sequence = sqlx::query_scalar(
                "INSERT INTO supervision_events (id, occurred_at, kind, category, source, severity,
                    project_id, repository_id, worktree_id, session_id, execution_id, subject,
                    summary, payload)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 RETURNING sequence",
            )
            .bind(event.id.to_string())
            .bind(event.occurred_at)
            .bind(event.kind.as_str())
            .bind(event.category.as_str())
            .bind(event.source.as_str())
            .bind(event.severity.as_str())
            .bind(event.project_id.map(|id| id.to_string()))
            .bind(event.repository_id.map(|id| id.to_string()))
            .bind(event.worktree_id.map(|id| id.to_string()))
            .bind(event.session_id.map(|id| id.to_string()))
            .bind(event.execution_id.map(|id| id.to_string()))
            .bind(&event.subject)
            .bind(&event.summary)
            .bind(serde_json::to_string(&event.payload)?)
            .fetch_one(&mut *transaction)
            .await?;
            if let Some((notification, dedupe_key)) = decide(event)
                && insert_notification(&mut transaction, &notification, &dedupe_key).await?
            {
                created.push(notification);
            }
        }
        transaction.commit().await?;
        Ok(created)
    }

    pub async fn get_event(&self, id: &str) -> Result<Option<SupervisionEvent>, StorageError> {
        sqlx::query("SELECT * FROM supervision_events WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(event_from_row)
            .transpose()
    }

    /// The oldest and the newest sequence kept.
    pub async fn event_range(&self) -> Result<(Option<i64>, Option<i64>), StorageError> {
        let row = sqlx::query(EVENT_RANGE).fetch_one(&self.pool).await?;
        Ok((row.try_get("oldest")?, row.try_get("latest")?))
    }

    // Pages run newest first from `before`, or oldest first from `after`, so a
    // client follows the sequence without gaps or repeats while events arrive.
    pub async fn list_events(
        &self,
        query: &EventQuery,
    ) -> Result<Vec<SupervisionEvent>, StorageError> {
        events_page(query)
            .build()
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(event_from_row)
            .collect()
    }

    /// The oldest and the newest sequence kept, and a page of events, read
    /// from one snapshot: events removed between the two reads cannot leave
    /// the page without the range showing it.
    pub async fn event_page(
        &self,
        query: &EventQuery,
    ) -> Result<(Option<i64>, Option<i64>, Vec<SupervisionEvent>), StorageError> {
        let mut snapshot = self.pool.begin().await?;
        let range = sqlx::query(EVENT_RANGE).fetch_one(&mut *snapshot).await?;
        let rows = events_page(query).build().fetch_all(&mut *snapshot).await?;
        snapshot.commit().await?;
        let page = rows.iter().map(event_from_row).collect::<Result<_, _>>()?;
        Ok((range.try_get("oldest")?, range.try_get("latest")?, page))
    }

    pub async fn insert_notification(
        &self,
        notification: &Notification,
        dedupe_key: &str,
    ) -> Result<bool, StorageError> {
        let mut transaction = self.write().await?;
        let created = insert_notification(&mut transaction, notification, dedupe_key).await?;
        transaction.commit().await?;
        Ok(created)
    }

    pub async fn list_notifications(
        &self,
        query: &NotificationQuery,
    ) -> Result<Vec<Notification>, StorageError> {
        let mut builder = QueryBuilder::<Sqlite>::new("SELECT * FROM notifications WHERE 1 = 1");
        if let Some(before) = query.before {
            builder.push(" AND rowid < ").push_bind(before);
        }
        if query.unread_only {
            builder.push(" AND read_at IS NULL");
        }
        for (column, value) in [
            ("session_id", &query.session_id),
            ("worktree_id", &query.worktree_id),
            ("execution_id", &query.execution_id),
        ] {
            if let Some(value) = value {
                builder
                    .push(format!(" AND {column} = "))
                    .push_bind(value.clone());
            }
        }
        push_projects(&mut builder, query.project_ids.as_deref());
        push_in(
            &mut builder,
            "severity",
            query.severities.iter().map(|item| item.as_str()),
        );
        builder.push(" ORDER BY rowid DESC LIMIT ");
        builder.push_bind(i64::try_from(query.limit.clamp(1, MAX_EVENT_PAGE + 1)).unwrap_or(1));
        builder
            .build()
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(notification_from_row)
            .collect()
    }

    /// A notification with the position it takes in pages.
    pub async fn notification_with_cursor(
        &self,
        id: NotificationId,
    ) -> Result<Option<(Notification, i64)>, StorageError> {
        let row = sqlx::query("SELECT rowid AS cursor, * FROM notifications WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?;
        row.map(|row| Ok((notification_from_row(&row)?, row.try_get("cursor")?)))
            .transpose()
    }

    pub async fn notification_cursor(
        &self,
        id: NotificationId,
    ) -> Result<Option<i64>, StorageError> {
        Ok(
            sqlx::query_scalar("SELECT rowid FROM notifications WHERE id = ?")
                .bind(id.to_string())
                .fetch_optional(&self.pool)
                .await?,
        )
    }

    pub async fn unread_notifications(&self) -> Result<i64, StorageError> {
        Ok(
            sqlx::query_scalar("SELECT COUNT(*) FROM notifications WHERE read_at IS NULL")
                .fetch_one(&self.pool)
                .await?,
        )
    }

    pub async fn mark_notification(
        &self,
        id: NotificationId,
        read_at: Option<i64>,
    ) -> Result<Option<Notification>, StorageError> {
        sqlx::query("UPDATE notifications SET read_at = ? WHERE id = ? RETURNING *")
            .bind(read_at)
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(notification_from_row)
            .transpose()
    }

    pub async fn mark_all_notifications(&self, read_at: i64) -> Result<u64, StorageError> {
        Ok(
            sqlx::query("UPDATE notifications SET read_at = ? WHERE read_at IS NULL")
                .bind(read_at)
                .execute(&self.pool)
                .await?
                .rows_affected(),
        )
    }

    pub async fn mark_session_notifications(
        &self,
        session: SessionId,
        kind: EventKind,
        read_at: i64,
    ) -> Result<u64, StorageError> {
        Ok(sqlx::query(
            "UPDATE notifications SET read_at = ?
             WHERE session_id = ? AND kind = ? AND read_at IS NULL",
        )
        .bind(read_at)
        .bind(session.to_string())
        .bind(kind.as_str())
        .execute(&self.pool)
        .await?
        .rows_affected())
    }

    pub async fn delete_notification(&self, id: NotificationId) -> Result<bool, StorageError> {
        Ok(sqlx::query("DELETE FROM notifications WHERE id = ?")
            .bind(id.to_string())
            .execute(&self.pool)
            .await?
            .rows_affected()
            == 1)
    }

    pub async fn list_rules(&self) -> Result<Vec<NotificationRule>, StorageError> {
        sqlx::query("SELECT * FROM notification_rules ORDER BY builtin DESC, created_at")
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(rule_from_row)
            .collect()
    }

    pub async fn get_rule(&self, id: RuleId) -> Result<Option<NotificationRule>, StorageError> {
        sqlx::query("SELECT * FROM notification_rules WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?
            .as_ref()
            .map(rule_from_row)
            .transpose()
    }

    pub async fn count_rules(&self) -> Result<usize, StorageError> {
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM notification_rules")
            .fetch_one(&self.pool)
            .await?;
        Ok(usize::try_from(count).unwrap_or(usize::MAX))
    }

    pub async fn save_rule(&self, rule: &NotificationRule) -> Result<(), StorageError> {
        sqlx::query(
            "INSERT INTO notification_rules (id, name, rule, enabled, builtin, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET name = excluded.name, rule = excluded.rule,
                enabled = excluded.enabled, updated_at = excluded.updated_at",
        )
        .bind(rule.id.to_string())
        .bind(&rule.name)
        .bind(serde_json::to_string(&StoredRule::from(rule))?)
        .bind(rule.enabled)
        .bind(rule.builtin)
        .bind(rule.created_at)
        .bind(rule.updated_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn delete_rule(&self, id: RuleId) -> Result<bool, StorageError> {
        Ok(sqlx::query("DELETE FROM notification_rules WHERE id = ?")
            .bind(id.to_string())
            .execute(&self.pool)
            .await?
            .rows_affected()
            == 1)
    }

    /// Creates default rules once per `marker`, so rules added by a later
    /// version reach an existing database without bringing back a default the
    /// user changed.
    pub async fn seed_rules(
        &self,
        marker: &str,
        rules: &[NotificationRule],
    ) -> Result<bool, StorageError> {
        let mut transaction = self.write().await?;
        let seeded: Option<String> = sqlx::query_scalar("SELECT value FROM metadata WHERE key = ?")
            .bind(marker)
            .fetch_optional(&mut *transaction)
            .await?;
        if seeded.is_some() {
            return Ok(false);
        }
        for rule in rules {
            sqlx::query(
                "INSERT INTO notification_rules (id, name, rule, enabled, builtin, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING",
            )
            .bind(rule.id.to_string())
            .bind(&rule.name)
            .bind(serde_json::to_string(&StoredRule::from(rule))?)
            .bind(rule.enabled)
            .bind(rule.builtin)
            .bind(rule.created_at)
            .bind(rule.updated_at)
            .execute(&mut *transaction)
            .await?;
        }
        sqlx::query("INSERT INTO metadata (key, value) VALUES (?, '1')")
            .bind(marker)
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(true)
    }

    // Deletes in small batches so a long cleanup never holds the database for
    // long; sessions, projects and working trees are never touched.
    pub async fn trim_supervision(
        &self,
        older_than: i64,
        max_events: i64,
        max_notifications: i64,
        max_executions: i64,
        batch: i64,
    ) -> Result<Trimmed, StorageError> {
        let events = sqlx::query(
            "DELETE FROM supervision_events WHERE sequence IN (
                SELECT sequence FROM supervision_events
                WHERE occurred_at < ?
                   OR sequence <= (SELECT MAX(sequence) FROM supervision_events) - ?
                ORDER BY sequence LIMIT ?)",
        )
        .bind(older_than)
        .bind(max_events)
        .bind(batch)
        .execute(&self.pool)
        .await?
        .rows_affected();
        let notifications = sqlx::query(
            "DELETE FROM notifications WHERE rowid IN (
                SELECT rowid FROM notifications
                WHERE created_at < ?
                   OR rowid <= (SELECT MAX(rowid) FROM notifications) - ?
                ORDER BY rowid LIMIT ?)",
        )
        .bind(older_than)
        .bind(max_notifications)
        .bind(batch)
        .execute(&self.pool)
        .await?
        .rows_affected();
        let finished: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM session_executions WHERE state != 'running'")
                .fetch_one(&self.pool)
                .await?;
        let executions = if finished > max_executions {
            sqlx::query(
                "DELETE FROM session_executions WHERE id IN (
                    SELECT id FROM session_executions WHERE state != 'running'
                    ORDER BY COALESCE(ended_at, started_at) LIMIT ?)",
            )
            .bind((finished - max_executions).min(batch))
            .execute(&self.pool)
            .await?
            .rows_affected()
        } else {
            0
        };
        Ok(Trimmed {
            events,
            notifications,
            executions,
        })
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
struct StoredRule {
    trigger: bridge_core::supervision::RuleTrigger,
    scope: bridge_core::supervision::RuleScope,
    center: bool,
    desktop: bool,
    cooldown_seconds: u64,
}

impl From<&NotificationRule> for StoredRule {
    fn from(rule: &NotificationRule) -> Self {
        Self {
            trigger: rule.trigger.clone(),
            scope: rule.scope.clone(),
            center: rule.center,
            desktop: rule.desktop,
            cooldown_seconds: rule.cooldown_seconds,
        }
    }
}

fn events_page(query: &EventQuery) -> QueryBuilder<Sqlite> {
    let mut builder = QueryBuilder::<Sqlite>::new("SELECT * FROM supervision_events WHERE 1 = 1");
    if let Some(before) = query.before {
        builder.push(" AND sequence < ").push_bind(before);
    }
    if let Some(after) = query.after {
        builder.push(" AND sequence > ").push_bind(after);
    }
    for (column, value) in [
        ("project_id", &query.project_id),
        ("worktree_id", &query.worktree_id),
        ("session_id", &query.session_id),
        ("execution_id", &query.execution_id),
    ] {
        if let Some(value) = value {
            builder
                .push(format!(" AND {column} = "))
                .push_bind(value.clone());
        }
    }
    push_projects(&mut builder, query.project_ids.as_deref());
    push_in(
        &mut builder,
        "category",
        query.categories.iter().map(|item| item.as_str()),
    );
    push_in(
        &mut builder,
        "severity",
        query.severities.iter().map(|item| item.as_str()),
    );
    push_in(
        &mut builder,
        "kind",
        query.kinds.iter().map(|item| item.as_str()),
    );
    if let Some(since) = query.since {
        builder.push(" AND occurred_at >= ").push_bind(since);
    }
    if let Some(until) = query.until {
        builder.push(" AND occurred_at <= ").push_bind(until);
    }
    if let Some(text) = query.text.as_deref().filter(|text| !text.is_empty()) {
        let pattern = format!("%{}%", escape_like(text));
        builder
            .push(" AND (summary LIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '\\' OR subject LIKE ")
            .push_bind(pattern)
            .push(" ESCAPE '\\')");
    }
    builder.push(if query.after.is_some() {
        " ORDER BY sequence ASC LIMIT "
    } else {
        " ORDER BY sequence DESC LIMIT "
    });
    builder.push_bind(i64::try_from(query.limit.clamp(1, MAX_EVENT_PAGE + 1)).unwrap_or(1));
    builder
}

fn push_projects(builder: &mut QueryBuilder<Sqlite>, projects: Option<&[String]>) {
    match projects {
        None => {}
        Some([]) => {
            builder.push(" AND 0");
        }
        Some(projects) => push_in(builder, "project_id", projects.iter().map(String::as_str)),
    }
}

fn push_in<'a>(
    builder: &mut QueryBuilder<Sqlite>,
    column: &str,
    values: impl Iterator<Item = &'a str>,
) {
    let values: Vec<&str> = values.collect();
    if values.is_empty() {
        return;
    }
    builder.push(format!(" AND {column} IN ("));
    let mut separated = builder.separated(", ");
    for value in values {
        separated.push_bind(value.to_owned());
    }
    separated.push_unseparated(")");
}

fn escape_like(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for character in text.chars() {
        if matches!(character, '%' | '_' | '\\') {
            escaped.push('\\');
        }
        escaped.push(character);
    }
    escaped
}

fn parse_named<T>(
    row: &SqliteRow,
    column: &str,
    parse: fn(&str) -> Option<T>,
) -> Result<T, StorageError> {
    let value: String = row.try_get(column)?;
    parse(&value).ok_or_else(|| StorageError::Corrupt(format!("unknown {column} `{value}`")))
}

fn execution_from_row(row: &SqliteRow) -> Result<Execution, StorageError> {
    let reason: Option<String> = row.try_get("stop_reason")?;
    Ok(Execution {
        id: parse_uuid(row.try_get("id")?)?,
        session_id: parse_uuid(row.try_get("session_id")?)?,
        number: row.try_get("number")?,
        session_name: row.try_get("session_name")?,
        project_id: optional_uuid(row.try_get("project_id")?)?,
        repository_id: optional_uuid(row.try_get("repository_id")?)?,
        worktree_id: optional_uuid(row.try_get("worktree_id")?)?,
        worktree_path: row.try_get("worktree_path")?,
        branch: row.try_get("branch")?,
        profile_id: row.try_get("profile_id")?,
        profile_name: row.try_get("profile_name")?,
        program: row.try_get("program")?,
        process_id: row
            .try_get::<Option<i64>, _>("process_id")?
            .and_then(|pid| u32::try_from(pid).ok()),
        state: parse_named(row, "state", ExecutionState::parse)?,
        stop_reason: reason.as_deref().and_then(StopReason::parse),
        exit_code: row.try_get("exit_code")?,
        exit_signal: row.try_get("exit_signal")?,
        error: row.try_get("error")?,
        started_at: row.try_get("started_at")?,
        ended_at: row.try_get("ended_at")?,
    })
}

fn event_from_row(row: &SqliteRow) -> Result<SupervisionEvent, StorageError> {
    Ok(SupervisionEvent {
        id: parse_uuid(row.try_get("id")?)?,
        sequence: row.try_get("sequence")?,
        occurred_at: row.try_get("occurred_at")?,
        kind: parse_named(row, "kind", EventKind::parse)?,
        category: parse_named(row, "category", Category::parse)?,
        source: parse_named(row, "source", EventSource::parse)?,
        severity: parse_named(row, "severity", Severity::parse)?,
        project_id: optional_uuid(row.try_get("project_id")?)?,
        repository_id: optional_uuid(row.try_get("repository_id")?)?,
        worktree_id: optional_uuid(row.try_get("worktree_id")?)?,
        session_id: optional_uuid(row.try_get("session_id")?)?,
        execution_id: optional_uuid(row.try_get("execution_id")?)?,
        subject: row.try_get("subject")?,
        summary: row.try_get("summary")?,
        payload: serde_json::from_str(&row.try_get::<String, _>("payload")?)?,
    })
}

fn notification_from_row(row: &SqliteRow) -> Result<Notification, StorageError> {
    Ok(Notification {
        id: parse_uuid(row.try_get("id")?)?,
        event_id: optional_uuid(row.try_get("event_id")?)?,
        event_sequence: row.try_get("event_sequence")?,
        rule_id: optional_uuid(row.try_get("rule_id")?)?,
        kind: parse_named(row, "kind", EventKind::parse)?,
        severity: parse_named(row, "severity", Severity::parse)?,
        title: row.try_get("title")?,
        body: row.try_get("body")?,
        project_id: optional_uuid(row.try_get("project_id")?)?,
        worktree_id: optional_uuid(row.try_get("worktree_id")?)?,
        session_id: optional_uuid(row.try_get("session_id")?)?,
        execution_id: optional_uuid(row.try_get("execution_id")?)?,
        desktop: row.try_get("desktop")?,
        created_at: row.try_get("created_at")?,
        read_at: row.try_get("read_at")?,
    })
}

fn rule_from_row(row: &SqliteRow) -> Result<NotificationRule, StorageError> {
    let stored: StoredRule = serde_json::from_str(&row.try_get::<String, _>("rule")?)?;
    Ok(NotificationRule {
        id: parse_uuid(row.try_get("id")?)?,
        name: row.try_get("name")?,
        trigger: stored.trigger,
        scope: stored.scope,
        center: stored.center,
        desktop: stored.desktop,
        enabled: row.try_get("enabled")?,
        cooldown_seconds: stored.cooldown_seconds,
        builtin: row.try_get("builtin")?,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

async fn insert_notification(
    transaction: &mut Transaction<'static, Sqlite>,
    notification: &Notification,
    dedupe_key: &str,
) -> Result<bool, StorageError> {
    let result = sqlx::query(
        "INSERT INTO notifications (id, dedupe_key, event_id, event_sequence, rule_id, kind,
            severity, title, body, project_id, worktree_id, session_id, execution_id, desktop,
            created_at, read_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (dedupe_key) DO NOTHING",
    )
    .bind(notification.id.to_string())
    .bind(dedupe_key)
    .bind(notification.event_id.map(|id| id.to_string()))
    .bind(notification.event_sequence)
    .bind(notification.rule_id.map(|id| id.to_string()))
    .bind(notification.kind.as_str())
    .bind(notification.severity.as_str())
    .bind(&notification.title)
    .bind(&notification.body)
    .bind(notification.project_id.map(|id| id.to_string()))
    .bind(notification.worktree_id.map(|id| id.to_string()))
    .bind(notification.session_id.map(|id| id.to_string()))
    .bind(notification.execution_id.map(|id| id.to_string()))
    .bind(notification.desktop)
    .bind(notification.created_at)
    .bind(notification.read_at)
    .execute(&mut **transaction)
    .await?;
    Ok(result.rows_affected() == 1)
}

#[cfg(test)]
mod tests {
    use sqlx::Row;

    use super::{EVENT_RANGE, LATEST_EXECUTIONS};
    use crate::Database;

    async fn plan(database: &Database, query: &str) -> Vec<String> {
        sqlx::query(sqlx::AssertSqlSafe(format!("EXPLAIN QUERY PLAN {query}")))
            .fetch_all(&database.pool)
            .await
            .unwrap()
            .iter()
            .map(|row| row.get("detail"))
            .collect()
    }

    // Both run on every session list and every stream catch-up: their cost
    // must not grow with the history kept.
    #[tokio::test]
    async fn the_event_range_and_the_latest_runs_are_read_through_indexes() {
        let dir = tempfile::tempdir().unwrap();
        let database = Database::open(&dir.path().join("agent-bridge.db"))
            .await
            .unwrap();
        let range = plan(&database, EVENT_RANGE).await;
        assert!(
            range
                .iter()
                .all(|step| !step.starts_with("SCAN supervision_events")),
            "{range:?}"
        );
        let latest = plan(&database, LATEST_EXECUTIONS).await;
        assert!(latest[0].starts_with("SCAN s "), "{latest:?}");
        assert!(
            latest.iter().skip(1).all(|step| !step.starts_with("SCAN")),
            "{latest:?}"
        );
        database.close().await;
    }
}
