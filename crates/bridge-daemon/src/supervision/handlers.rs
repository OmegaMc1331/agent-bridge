use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_TYPE};
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use bridge_core::model::{Session, SessionId, SessionStatus, now_ms};
use bridge_core::supervision::{
    AgentState, Category, EventKind, EventPayload, Execution, Notification, NotificationRule,
    RuleScope, RuleTrigger, Severity, SupervisionEvent,
};
use bridge_storage::{EventQuery, MAX_EVENT_PAGE, NotificationQuery};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::JournalStats;
use super::activity::{TerminalActivity, classify};
use super::events::{Subject, event};
use super::notifications::{self, MAX_RULES, bounded_name, validate};
use super::resources::{History, Reading, Sample};
use crate::App;
use crate::api::parse_id;
use crate::error::{ApiError, ApiJson};
use crate::views::Event;

type ApiResult<T> = Result<Json<T>, ApiError>;

const MAX_EXPORT: usize = 10_000;
const MAX_NOTIFICATION_PAGE: usize = 200;
const MAX_EXECUTION_PAGE: usize = 200;

#[derive(Debug, Clone, Serialize)]
pub struct ResourceView {
    pub reading: Reading,
    pub cpu_percent: Option<f64>,
    pub memory_bytes: Option<u64>,
    pub processes: Option<u32>,
    pub sampled_at: Option<i64>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SupervisionRow {
    pub session_id: SessionId,
    pub name: String,
    pub project_id: Uuid,
    pub repository_id: Option<Uuid>,
    pub worktree_id: Option<Uuid>,
    pub worktree_missing: bool,
    pub status: SessionStatus,
    pub execution: Option<Execution>,
    pub activity: TerminalActivity,
    pub last_output_at: Option<i64>,
    pub since_output_ms: Option<u64>,
    pub last_input_at: Option<i64>,
    pub since_input_ms: Option<u64>,
    pub running_for_ms: Option<u64>,
    pub unread: bool,
    pub resources: ResourceView,
    /// What the agent itself says it is doing, as an adapter reported it;
    /// unknown when no adapter reports for the current run. It is never
    /// guessed from what the terminal prints.
    pub agent_state: AgentState,
    pub agent: Option<crate::integrations::adapters::AgentReport>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Counts {
    pub sessions: usize,
    pub running: usize,
    pub active: usize,
    pub quiet: usize,
    pub idle: usize,
    pub stopped: usize,
    pub failed: usize,
    pub unread: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct Sampling {
    pub enabled: bool,
    pub interval_ms: u64,
    pub method: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct Overview {
    pub sessions: Vec<SupervisionRow>,
    pub counts: Counts,
    pub unread_notifications: i64,
    pub silence_seconds: u32,
    pub sampling: Sampling,
    pub journal: JournalStats,
    pub checked_at: i64,
}

const fn sampling_method() -> &'static str {
    if cfg!(windows) {
        "job_object"
    } else if cfg!(target_os = "linux") {
        "proc_session"
    } else if cfg!(target_os = "macos") {
        "libproc_descendants"
    } else {
        "unsupported"
    }
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

fn resource_view(enabled: bool, latest: Option<Sample>, reason: Option<String>) -> ResourceView {
    match latest {
        _ if !enabled => ResourceView {
            reading: Reading::Disabled,
            cpu_percent: None,
            memory_bytes: None,
            processes: None,
            sampled_at: None,
            reason: Some("resource sampling is turned off".to_owned()),
        },
        Some(sample) => ResourceView {
            reading: sample.reading,
            cpu_percent: sample.cpu_percent,
            memory_bytes: sample.memory_bytes,
            processes: Some(sample.processes),
            sampled_at: Some(sample.at),
            reason,
        },
        None => ResourceView {
            reading: Reading::Warming,
            cpu_percent: None,
            memory_bytes: None,
            processes: None,
            sampled_at: None,
            reason: None,
        },
    }
}

pub async fn overview(State(app): State<Arc<App>>) -> ApiResult<Overview> {
    let supervision = &app.supervision;
    supervision.resources.viewed();
    let preferences = supervision.preferences();
    let (rows, counts) = rows(&app).await?;
    Ok(Json(Overview {
        sessions: rows,
        counts,
        unread_notifications: app.database.unread_notifications().await?,
        silence_seconds: preferences.silence_seconds,
        sampling: Sampling {
            enabled: preferences.resource_sampling,
            interval_ms: millis(supervision.resources.interval()),
            method: sampling_method(),
        },
        journal: supervision.stats(),
        checked_at: now_ms(),
    }))
}

/// One row per session, as the supervision view shows it.
pub async fn rows(app: &Arc<App>) -> Result<(Vec<SupervisionRow>, Counts), ApiError> {
    let sessions = app.database.list_sessions().await?;
    let latest = app.database.latest_executions().await?;
    Ok(rows_of(app, sessions, latest))
}

/// The rows of `sessions`, given the latest run of each. The integration API
/// reads only the sessions a token may see and their runs, so the time it
/// takes does not depend on the others.
pub fn rows_of(
    app: &Arc<App>,
    sessions: Vec<Session>,
    latest: Vec<Execution>,
) -> (Vec<SupervisionRow>, Counts) {
    let supervision = &app.supervision;
    let preferences = supervision.preferences();
    let silence = Duration::from_secs(u64::from(preferences.silence_seconds));
    let latest: HashMap<SessionId, Execution> = latest
        .into_iter()
        .map(|execution| (execution.session_id, execution))
        .collect();
    let mut counts = Counts::default();
    let mut rows = Vec::with_capacity(sessions.len());
    for session in sessions {
        let view = app.sessions.view(session.clone());
        let runtime = app
            .supervisor
            .get(session.id)
            .filter(|runtime| !runtime.is_exited());
        let activity = runtime.as_ref().map(|runtime| runtime.activity());
        let key = runtime
            .as_ref()
            .map(|runtime| (session.id, runtime.instance()));
        let execution = key
            .and_then(|key| supervision.runs.lock().get(&key).cloned())
            .or_else(|| latest.get(&session.id).cloned());
        let (sample, reason) = key.map_or((None, None), |key| supervision.resources.latest(key));
        let class = classify(activity.as_ref(), silence);
        // Only the run that is going on now has an agent state.
        let agent = execution
            .as_ref()
            .filter(|_| runtime.is_some())
            .and_then(|execution| app.integrations.adapters.report(execution.id));
        counts.sessions += 1;
        match class {
            TerminalActivity::Active => counts.active += 1,
            TerminalActivity::Quiet => counts.quiet += 1,
            TerminalActivity::Idle => counts.idle += 1,
            TerminalActivity::Ended => {}
        }
        if runtime.is_some() {
            counts.running += 1;
        } else if session.status == SessionStatus::Failed {
            counts.failed += 1;
        } else {
            counts.stopped += 1;
        }
        if view.unread {
            counts.unread += 1;
        }
        let resources = if runtime.is_some() {
            resource_view(preferences.resource_sampling, sample, reason)
        } else {
            ResourceView {
                reading: Reading::Unavailable,
                cpu_percent: None,
                memory_bytes: None,
                processes: None,
                sampled_at: None,
                reason: Some("the session is not running".to_owned()),
            }
        };
        rows.push(SupervisionRow {
            session_id: session.id,
            name: session.name.clone(),
            project_id: session.project_id,
            repository_id: session.repository_id,
            worktree_id: session.worktree_id,
            worktree_missing: session
                .worktree_id
                .is_some_and(|id| supervision.activity.is_missing(id)),
            status: session.status,
            execution,
            activity: class,
            last_output_at: activity.and_then(|activity| activity.last_output_at),
            since_output_ms: activity.map(|activity| millis(activity.since_output)),
            last_input_at: activity.and_then(|activity| activity.last_input_at),
            since_input_ms: activity
                .and_then(|activity| activity.since_input)
                .map(millis),
            running_for_ms: activity.map(|activity| millis(activity.running_for)),
            unread: view.unread,
            resources,
            agent_state: agent
                .as_ref()
                .map_or(AgentState::Unknown, |agent| agent.state),
            agent,
        });
    }
    (rows, counts)
}

#[derive(Deserialize)]
pub struct MetricsQuery {
    range: Option<String>,
}

#[derive(Serialize)]
pub struct Metrics {
    pub session_id: SessionId,
    pub execution_id: Option<Uuid>,
    pub range: &'static str,
    pub enabled: bool,
    #[serde(flatten)]
    pub history: History,
}

pub async fn metrics(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    Query(query): Query<MetricsQuery>,
) -> ApiResult<Metrics> {
    let id = parse_id(&id)?;
    if app.database.get_session(id).await?.is_none() {
        return Err(ApiError::not_found("session"));
    }
    Ok(Json(metrics_of(&app, id, query.range.as_deref())?))
}

pub fn metrics_of(app: &Arc<App>, id: SessionId, range: Option<&str>) -> Result<Metrics, ApiError> {
    let long = match range.unwrap_or("5m") {
        "5m" => false,
        "1h" => true,
        _ => {
            return Err(ApiError::bad_request(
                "invalid_range",
                "the range must be 5m or 1h",
            ));
        }
    };
    let supervision = &app.supervision;
    supervision.resources.viewed();
    let instance = app.supervisor.get(id).map(|runtime| runtime.instance());
    let execution =
        instance.and_then(|instance| supervision.runs.lock().get(&(id, instance)).cloned());
    let history = instance.map_or_else(
        || History {
            latest: None,
            reason: Some("the session is not running".to_owned()),
            points: Vec::new(),
            interval_ms: 0,
        },
        |instance| supervision.resources.history((id, instance), long),
    );
    Ok(Metrics {
        session_id: id,
        execution_id: execution.map(|execution| execution.id),
        range: if long { "1h" } else { "5m" },
        enabled: supervision.preferences().resource_sampling,
        history,
    })
}

#[derive(Deserialize)]
pub struct ExecutionsQuery {
    limit: Option<usize>,
}

pub async fn session_executions(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    Query(query): Query<ExecutionsQuery>,
) -> ApiResult<Vec<Execution>> {
    let id = parse_id(&id)?;
    let limit = query.limit.unwrap_or(50).clamp(1, MAX_EXECUTION_PAGE);
    let mut executions = app.database.session_executions(id, limit).await?;
    // Runs outlive their session: only an id that has neither is unknown.
    if executions.is_empty() && app.database.get_session(id).await?.is_none() {
        return Err(ApiError::not_found("session"));
    }
    // The branch of a running run is noted after it starts.
    let running = app.supervision.current_execution(id);
    for execution in &mut executions {
        if let Some(running) = running
            .as_ref()
            .filter(|running| running.id == execution.id)
        {
            execution.branch.clone_from(&running.branch);
        }
    }
    Ok(Json(executions))
}

#[derive(Deserialize, Default)]
pub struct EventsQuery {
    pub before: Option<i64>,
    pub after: Option<i64>,
    pub limit: Option<usize>,
    pub project_id: Option<Uuid>,
    pub worktree_id: Option<Uuid>,
    pub session_id: Option<Uuid>,
    pub execution_id: Option<Uuid>,
    pub category: Option<String>,
    pub severity: Option<String>,
    pub kind: Option<String>,
    pub since: Option<i64>,
    pub until: Option<i64>,
    pub q: Option<String>,
    pub format: Option<String>,
}

fn names<T: Copy>(
    value: Option<&str>,
    parse: fn(&str) -> Option<T>,
    what: &str,
) -> Result<Vec<T>, ApiError> {
    let Some(value) = value.filter(|value| !value.is_empty()) else {
        return Ok(Vec::new());
    };
    value
        .split(',')
        .map(|name| {
            parse(name.trim()).ok_or_else(|| {
                ApiError::bad_request("invalid_filter", format!("unknown {what}: {name}"))
            })
        })
        .collect()
}

pub fn event_query(query: &EventsQuery, limit: usize) -> Result<EventQuery, ApiError> {
    if query.before.is_some() && query.after.is_some() {
        return Err(ApiError::bad_request(
            "invalid_cursor",
            "use either before or after",
        ));
    }
    let text = query
        .q
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(|text| text.chars().take(200).collect());
    Ok(EventQuery {
        before: query.before,
        after: query.after,
        limit,
        project_id: query.project_id.map(|id| id.to_string()),
        worktree_id: query.worktree_id.map(|id| id.to_string()),
        session_id: query.session_id.map(|id| id.to_string()),
        execution_id: query.execution_id.map(|id| id.to_string()),
        categories: names(query.category.as_deref(), Category::parse, "category")?,
        severities: names(query.severity.as_deref(), Severity::parse, "severity")?,
        kinds: names(query.kind.as_deref(), EventKind::parse, "event kind")?,
        since: query.since,
        until: query.until,
        text,
        ..EventQuery::default()
    })
}

#[derive(Serialize)]
pub struct EventPage {
    pub events: Vec<SupervisionEvent>,
    // Pass `before` to read older events and `after` to read newer ones.
    pub before: Option<i64>,
    pub after: Option<i64>,
    pub more: bool,
    pub latest: Option<i64>,
}

pub async fn list_events(
    State(app): State<Arc<App>>,
    Query(query): Query<EventsQuery>,
) -> ApiResult<EventPage> {
    let limit = query.limit.unwrap_or(100).clamp(1, MAX_EVENT_PAGE);
    let mut filter = event_query(&query, limit + 1)?;
    filter.limit = limit + 1;
    let mut events = app.database.list_events(&filter).await?;
    let more = events.len() > limit;
    events.truncate(limit);
    let (_, latest) = app.database.event_range().await?;
    let oldest = events.iter().map(|event| event.sequence).min();
    let newest = events.iter().map(|event| event.sequence).max();
    Ok(Json(EventPage {
        before: oldest,
        after: newest
            .or(query.after)
            .or(query.before.map(|before| before - 1)),
        more,
        latest,
        events,
    }))
}

// Spreadsheet programs run a cell that starts with one of these as a formula.
fn csv_cell(value: &str) -> String {
    let risky = value
        .chars()
        .next()
        .is_some_and(|first| matches!(first, '=' | '+' | '-' | '@' | '\t' | '\r'));
    let value = if risky {
        format!("'{value}")
    } else {
        value.to_owned()
    };
    format!("\"{}\"", value.replace('"', "\"\""))
}

pub fn utc_text(ms: i64) -> String {
    let seconds = ms.div_euclid(1000);
    let millis = ms.rem_euclid(1000);
    let days = seconds.div_euclid(86_400);
    let rest = seconds.rem_euclid(86_400);
    // Days to a civil date, after Howard Hinnant's algorithm.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

fn id_text(id: Option<Uuid>) -> String {
    id.map(|id| id.to_string()).unwrap_or_default()
}

pub fn events_csv(events: &[SupervisionEvent]) -> String {
    let mut out = String::from(
        "sequence,occurred_at,kind,category,severity,source,project_id,worktree_id,session_id,execution_id,subject,summary\r\n",
    );
    for item in events {
        let cells = [
            item.sequence.to_string(),
            utc_text(item.occurred_at),
            item.kind.as_str().to_owned(),
            item.category.as_str().to_owned(),
            item.severity.as_str().to_owned(),
            item.source.as_str().to_owned(),
            id_text(item.project_id),
            id_text(item.worktree_id),
            id_text(item.session_id),
            id_text(item.execution_id),
            item.subject.clone().unwrap_or_default(),
            item.summary.clone(),
        ];
        let line: Vec<String> = cells.iter().map(|cell| csv_cell(cell)).collect();
        let _ = write!(out, "{}\r\n", line.join(","));
    }
    out
}

#[derive(Serialize)]
struct EventExport<'a> {
    format: &'static str,
    exported_at: String,
    count: usize,
    truncated: bool,
    events: &'a [SupervisionEvent],
}

pub async fn export_events(
    State(app): State<Arc<App>>,
    Query(query): Query<EventsQuery>,
) -> Result<Response, ApiError> {
    let csv = match query.format.as_deref().unwrap_or("json") {
        "json" => false,
        "csv" => true,
        _ => {
            return Err(ApiError::bad_request(
                "invalid_export",
                "the format must be json or csv",
            ));
        }
    };
    let mut filter = event_query(
        &EventsQuery {
            before: None,
            after: None,
            ..query
        },
        MAX_EVENT_PAGE,
    )?;
    let mut events: Vec<SupervisionEvent> = Vec::new();
    let mut truncated = false;
    loop {
        let page = app.database.list_events(&filter).await?;
        let full = page.len() == MAX_EVENT_PAGE;
        filter.before = page.iter().map(|event| event.sequence).min();
        events.extend(page);
        if events.len() >= MAX_EXPORT {
            truncated = full || events.len() > MAX_EXPORT;
            events.truncate(MAX_EXPORT);
            break;
        }
        if !full {
            break;
        }
    }
    let stamp = utc_text(now_ms());
    let day = stamp.get(..10).unwrap_or("export").to_owned();
    let (body, kind, extension) = if csv {
        (events_csv(&events), "text/csv; charset=utf-8", "csv")
    } else {
        let export = EventExport {
            format: "agent-bridge-events/1",
            exported_at: stamp,
            count: events.len(),
            truncated,
            events: &events,
        };
        (
            serde_json::to_string_pretty(&export).map_err(ApiError::internal)?,
            "application/json",
            "json",
        )
    };
    let disposition = format!("attachment; filename=\"agent-bridge-events-{day}.{extension}\"");
    Ok((
        [
            (CONTENT_TYPE, HeaderValue::from_static(kind)),
            (CACHE_CONTROL, HeaderValue::from_static("no-store")),
            (
                CONTENT_DISPOSITION,
                HeaderValue::from_str(&disposition).map_err(ApiError::internal)?,
            ),
        ],
        body,
    )
        .into_response())
}

#[derive(Serialize)]
pub struct CatalogEntry {
    pub kind: EventKind,
    pub category: Category,
    pub severity: Severity,
    pub essential: bool,
    pub example: String,
}

pub async fn catalog() -> Json<Vec<CatalogEntry>> {
    Json(
        EventKind::ALL
            .iter()
            .map(|kind| {
                let sample = event(*kind, Subject::default(), example_payload(*kind));
                CatalogEntry {
                    kind: *kind,
                    category: kind.category(),
                    severity: sample.severity,
                    essential: kind.essential(),
                    example: sample.summary,
                }
            })
            .collect(),
    )
}

fn example_payload(kind: EventKind) -> EventPayload {
    use bridge_core::supervision::{Metric, StopReason};
    match kind {
        EventKind::SessionStarted => EventPayload::Started {
            program: "codex".to_owned(),
            number: 1,
        },
        EventKind::SessionExited => EventPayload::Exit {
            code: Some(1),
            signal: None,
            reason: StopReason::ProcessExit,
        },
        EventKind::SessionFailed => EventPayload::LaunchFailed {
            reason: "the program was not found".to_owned(),
        },
        EventKind::TerminalIdle | EventKind::TerminalResumed => {
            EventPayload::Silence { seconds: 300 }
        }
        EventKind::CpuThresholdExceeded | EventKind::CpuThresholdRecovered => {
            EventPayload::Threshold {
                metric: Metric::Cpu,
                value: 240.0,
                threshold: 200.0,
                sustained_seconds: 30,
                rule_id: Uuid::nil(),
            }
        }
        EventKind::MemoryThresholdExceeded | EventKind::MemoryThresholdRecovered => {
            EventPayload::Threshold {
                metric: Metric::Memory,
                value: 2300.0,
                threshold: 2048.0,
                sustained_seconds: 30,
                rule_id: Uuid::nil(),
            }
        }
        EventKind::GitStatusChanged => EventPayload::GitStatus {
            staged: 1,
            unstaged: 2,
            untracked: 0,
            conflicted: 0,
        },
        EventKind::GitHeadChanged => EventPayload::GitHead {
            from: Some("1a2b3c4d5e".to_owned()),
            to: Some("5e4d3c2b1a".to_owned()),
        },
        EventKind::GitBranchChanged => EventPayload::GitBranch {
            from: Some("main".to_owned()),
            to: Some("feature".to_owned()),
        },
        EventKind::GitOperationFailed => EventPayload::GitOperation {
            operation_id: Uuid::nil(),
            operation: "switch_branch".to_owned(),
            code: "dirty_worktree".to_owned(),
        },
        EventKind::EventsDropped => EventPayload::Dropped { count: 12 },
        kind if kind.category() == Category::Agent => {
            let event = bridge_core::supervision::AgentEventType::ALL
                .iter()
                .copied()
                .find(|event| event.kind() == kind)
                .unwrap_or(bridge_core::supervision::AgentEventType::AgentStateChanged);
            EventPayload::Agent {
                adapter: "claude-code".to_owned(),
                event,
                state: event
                    .state()
                    .unwrap_or(bridge_core::supervision::AgentState::WaitingForApproval),
                detail: (event == bridge_core::supervision::AgentEventType::ApprovalRequested)
                    .then(|| "tool_permission".to_owned()),
                reported_at: None,
            }
        }
        _ => EventPayload::None,
    }
}

#[derive(Deserialize)]
pub struct NotificationsQuery {
    before: Option<i64>,
    limit: Option<usize>,
    unread: Option<bool>,
    session_id: Option<Uuid>,
    severity: Option<String>,
}

#[derive(Serialize)]
pub struct NotificationPage {
    pub notifications: Vec<Notification>,
    pub unread: i64,
    pub before: Option<i64>,
    pub more: bool,
}

pub async fn list_notifications(
    State(app): State<Arc<App>>,
    Query(query): Query<NotificationsQuery>,
) -> ApiResult<NotificationPage> {
    let limit = query.limit.unwrap_or(50).clamp(1, MAX_NOTIFICATION_PAGE);
    let mut notifications = app
        .database
        .list_notifications(&NotificationQuery {
            before: query.before,
            limit: limit + 1,
            unread_only: query.unread.unwrap_or(false),
            session_id: query.session_id.map(|id| id.to_string()),
            severities: names(query.severity.as_deref(), Severity::parse, "severity")?,
            ..NotificationQuery::default()
        })
        .await?;
    let more = notifications.len() > limit;
    notifications.truncate(limit);
    let before = match notifications.last() {
        Some(last) => app.database.notification_cursor(last.id).await?,
        None => None,
    };
    Ok(Json(NotificationPage {
        notifications,
        unread: app.database.unread_notifications().await?,
        before,
        more,
    }))
}

const fn yes() -> bool {
    true
}

#[derive(Deserialize)]
pub struct MarkQuery {
    read: Option<bool>,
}

async fn announce_notifications(app: &App) {
    if let Ok(unread) = app.database.unread_notifications().await {
        let _ = app.events.send(Event::NotificationsChanged { unread });
    }
}

pub async fn mark_notification(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    Query(query): Query<MarkQuery>,
) -> ApiResult<Notification> {
    let read = query.read.unwrap_or(true);
    let notification = app
        .database
        .mark_notification(parse_id(&id)?, read.then(now_ms))
        .await?
        .ok_or_else(|| ApiError::not_found("notification"))?;
    announce_notifications(&app).await;
    Ok(Json(notification))
}

#[derive(Serialize)]
pub struct Marked {
    pub count: u64,
}

pub async fn mark_all_notifications(State(app): State<Arc<App>>) -> ApiResult<Marked> {
    let count = app.database.mark_all_notifications(now_ms()).await?;
    announce_notifications(&app).await;
    Ok(Json(Marked { count }))
}

pub async fn delete_notification(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> Result<StatusCode, ApiError> {
    if !app.database.delete_notification(parse_id(&id)?).await? {
        return Err(ApiError::not_found("notification"));
    }
    announce_notifications(&app).await;
    Ok(StatusCode::NO_CONTENT)
}

// Viewing a session reads the notifications about its unread output.
pub async fn session_seen(app: &App, session: SessionId) {
    match app
        .database
        .mark_session_notifications(session, EventKind::TerminalUnread, now_ms())
        .await
    {
        Ok(0) => {}
        Ok(_) => announce_notifications(app).await,
        Err(error) => tracing::debug!(%error, "could not mark notifications read"),
    }
}

pub async fn list_rules(State(app): State<Arc<App>>) -> ApiResult<Vec<NotificationRule>> {
    Ok(Json(app.database.list_rules().await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RuleBody {
    name: String,
    trigger: RuleTrigger,
    scope: RuleScope,
    #[serde(default = "yes")]
    center: bool,
    #[serde(default)]
    desktop: bool,
    #[serde(default = "yes")]
    enabled: bool,
    #[serde(default)]
    cooldown_seconds: u64,
}

fn rule_from(
    body: RuleBody,
    id: Uuid,
    builtin: bool,
    created_at: i64,
) -> Result<NotificationRule, ApiError> {
    let rule = NotificationRule {
        id,
        name: bounded_name(&body.name),
        trigger: body.trigger,
        scope: body.scope,
        center: body.center,
        desktop: body.desktop,
        enabled: body.enabled,
        cooldown_seconds: body.cooldown_seconds,
        builtin,
        created_at,
        updated_at: now_ms(),
    };
    validate(&rule).map_err(|message| ApiError::unprocessable("invalid_rule", message))?;
    Ok(rule)
}

async fn rules_changed(app: &App) {
    app.supervision.reload_rules().await;
    let _ = app.events.send(Event::NotificationRulesChanged);
}

pub async fn create_rule(
    State(app): State<Arc<App>>,
    ApiJson(body): ApiJson<RuleBody>,
) -> Result<(StatusCode, Json<NotificationRule>), ApiError> {
    if app.database.count_rules().await? >= MAX_RULES {
        return Err(ApiError::conflict(
            "too_many_rules",
            format!("there can be at most {MAX_RULES} notification rules"),
        ));
    }
    let rule = rule_from(body, Uuid::new_v4(), false, now_ms())?;
    app.database.save_rule(&rule).await?;
    rules_changed(&app).await;
    Ok((StatusCode::CREATED, Json(rule)))
}

pub async fn update_rule(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<RuleBody>,
) -> ApiResult<NotificationRule> {
    let existing = app
        .database
        .get_rule(parse_id(&id)?)
        .await?
        .ok_or_else(|| ApiError::not_found("rule"))?;
    if existing.builtin
        && std::mem::discriminant(&existing.trigger) != std::mem::discriminant(&body.trigger)
    {
        return Err(ApiError::unprocessable(
            "invalid_rule",
            "a default rule keeps its trigger; create a new rule instead",
        ));
    }
    let rule = rule_from(body, existing.id, existing.builtin, existing.created_at)?;
    app.database.save_rule(&rule).await?;
    rules_changed(&app).await;
    Ok(Json(rule))
}

pub async fn delete_rule(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> Result<StatusCode, ApiError> {
    let existing = app
        .database
        .get_rule(parse_id(&id)?)
        .await?
        .ok_or_else(|| ApiError::not_found("rule"))?;
    if existing.builtin {
        return Err(ApiError::conflict(
            "builtin_rule",
            "a default rule can be turned off but not deleted",
        ));
    }
    app.database.delete_rule(existing.id).await?;
    rules_changed(&app).await;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn reset_rules(State(app): State<Arc<App>>) -> ApiResult<Vec<NotificationRule>> {
    for rule in notifications::default_rules() {
        app.database.save_rule(&rule).await?;
    }
    rules_changed(&app).await;
    Ok(Json(app.database.list_rules().await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_cells_never_start_a_formula() {
        assert_eq!(csv_cell("=1+1"), "\"'=1+1\"");
        assert_eq!(csv_cell("-rm"), "\"'-rm\"");
        assert_eq!(csv_cell("@SUM(A1)"), "\"'@SUM(A1)\"");
        assert_eq!(csv_cell("say \"hi\""), "\"say \"\"hi\"\"\"");
        assert_eq!(csv_cell("plain"), "\"plain\"");
    }

    #[test]
    fn times_are_written_in_utc() {
        assert_eq!(utc_text(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(utc_text(1_780_000_000_123), "2026-05-28T20:26:40.123Z");
        assert_eq!(utc_text(951_782_400_000), "2000-02-29T00:00:00.000Z");
    }

    #[test]
    fn the_catalog_describes_every_kind() {
        for kind in EventKind::ALL {
            let sample = event(*kind, Subject::default(), example_payload(*kind));
            assert!(!sample.summary.is_empty());
            assert!(
                !sample.summary.contains('_'),
                "{}: {}",
                kind.as_str(),
                sample.summary
            );
        }
    }
}
