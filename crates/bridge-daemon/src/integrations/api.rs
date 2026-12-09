//! The integration API, version 1: read-only views of the workspace for local
//! programs holding an integration token, and the one route adapters use to
//! report what an agent is doing. Nothing here runs a command, writes to a
//! terminal, changes a setting or returns terminal output.

use std::collections::HashMap;
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path as UrlPath, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use bridge_core::model::{
    Project, ProjectId, RepositoryId, Session, SessionId, SessionStatus, Worktree, WorktreeId,
    WorktreeOrigin,
};
use bridge_core::supervision::{
    AgentEventType, AgentState, Category, EventKind, EventPayload, Execution, ExecutionId,
    Notification, Severity,
};
use bridge_storage::{NotificationQuery, SessionsWithin};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::adapters::{self, AgentReport, Received};
use super::admin::{ScopeView, scope_views};
use super::contract::{self, Contract, IdCursors};
use super::limits::{INGEST_BURST, INGEST_RATE, READ_BURST, READ_RATE, SUBSCRIPTIONS_PER_TOKEN};
use super::registry::Status;
use super::{ADAPTER_PROTOCOL_VERSION, API_VERSION, Access, Caller, Resources, Scope, stream};
use crate::App;
use crate::error::{ApiError, ApiQuery};
use crate::repos::{SHARED_FRESH, shared_status};
use crate::supervision::{self, EventPage, EventsQuery, TerminalActivity};

pub const PREFIX: &str = "/api/integrations/v1";
pub const MAX_INGEST_BYTES: usize = 64 * 1024;
pub const EVENTS_PAGE: usize = 100;
pub const MAX_EVENTS_PAGE: usize = 500;
const NOTIFICATIONS_PAGE: usize = 50;
const MAX_NOTIFICATIONS_PAGE: usize = 200;
const MAX_EXECUTIONS_PAGE: usize = 200;

type ApiResult<T> = Result<Json<T>, ApiError>;

/// Every route, with the permission it needs. The OpenAPI description is
/// checked against this list.
pub const ENDPOINTS: &[(&str, &str, Option<Scope>)] = &[
    ("GET", "/info", None),
    ("GET", "/capabilities", None),
    ("GET", "/projects", Some(Scope::ProjectsRead)),
    ("GET", "/projects/{id}", Some(Scope::ProjectsRead)),
    ("GET", "/repositories", Some(Scope::RepositoriesRead)),
    ("GET", "/repositories/{id}", Some(Scope::RepositoriesRead)),
    ("GET", "/worktrees", Some(Scope::WorktreesRead)),
    ("GET", "/worktrees/{id}", Some(Scope::WorktreesRead)),
    ("GET", "/worktrees/{id}/status", Some(Scope::GitStatusRead)),
    ("GET", "/sessions", Some(Scope::SessionsRead)),
    ("GET", "/sessions/{id}", Some(Scope::SessionsRead)),
    (
        "GET",
        "/sessions/{id}/executions",
        Some(Scope::ExecutionsRead),
    ),
    ("GET", "/sessions/{id}/metrics", Some(Scope::MetricsRead)),
    ("GET", "/events", Some(Scope::EventsRead)),
    ("GET", "/events/stream", Some(Scope::EventsRead)),
    ("GET", "/notifications", Some(Scope::NotificationsRead)),
    ("POST", "/agent-events", Some(Scope::AgentEventsWrite)),
];

pub fn router() -> Router<Arc<App>> {
    Router::new()
        .route(&format!("{PREFIX}/info"), get(info))
        .route(&format!("{PREFIX}/capabilities"), get(capabilities))
        .route(&format!("{PREFIX}/projects"), get(projects))
        .route(&format!("{PREFIX}/projects/{{id}}"), get(project))
        .route(&format!("{PREFIX}/repositories"), get(repositories))
        .route(&format!("{PREFIX}/repositories/{{id}}"), get(repository))
        .route(&format!("{PREFIX}/worktrees"), get(worktrees))
        .route(&format!("{PREFIX}/worktrees/{{id}}"), get(worktree))
        .route(
            &format!("{PREFIX}/worktrees/{{id}}/status"),
            get(worktree_status),
        )
        .route(&format!("{PREFIX}/sessions"), get(sessions))
        .route(&format!("{PREFIX}/sessions/{{id}}"), get(session))
        .route(
            &format!("{PREFIX}/sessions/{{id}}/executions"),
            get(executions),
        )
        .route(&format!("{PREFIX}/sessions/{{id}}/metrics"), get(metrics))
        .route(&format!("{PREFIX}/events"), get(events))
        .route(&format!("{PREFIX}/events/stream"), get(stream::subscribe))
        .route(&format!("{PREFIX}/notifications"), get(notifications))
        .route(&format!("{PREFIX}/agent-events"), post(agent_event))
}

fn parse<T: std::str::FromStr>(id: &str, what: &str) -> Result<T, ApiError> {
    id.parse().map_err(|_| ApiError::not_found(what))
}

#[derive(Serialize)]
pub struct CallerView {
    pub kind: &'static str,
    pub token_id: Option<String>,
    pub name: Option<String>,
    pub scopes: Vec<Scope>,
    pub resources: Resources,
    pub expires_at: Option<i64>,
    pub adapter: Option<String>,
    pub session_id: Option<SessionId>,
    pub execution_id: Option<ExecutionId>,
}

impl CallerView {
    fn of(caller: &Caller) -> Self {
        let access = caller.access();
        let mut view = Self {
            kind: "owner",
            token_id: None,
            name: None,
            scopes: access.scopes().collect(),
            resources: access.resources().clone(),
            expires_at: None,
            adapter: None,
            session_id: None,
            execution_id: None,
        };
        match caller {
            Caller::Owner => {}
            Caller::Integration(token) => {
                view.kind = "integration_token";
                view.token_id = Some(token.id.clone());
                view.name = Some(token.name.clone());
                view.expires_at = token.expires_at;
            }
            Caller::Adapter(credential) => {
                view.kind = "adapter";
                view.adapter = Some(credential.adapter.clone());
                view.session_id = Some(credential.session_id);
                view.execution_id = Some(credential.execution_id);
                view.resources = Resources::Execution {
                    session_id: credential.session_id,
                    id: credential.execution_id,
                };
            }
        }
        view
    }
}

#[derive(Serialize)]
pub struct Info {
    pub product: &'static str,
    pub product_version: &'static str,
    pub api_version: &'static str,
    pub api_versions: [&'static str; 2],
    pub adapter_protocol_version: &'static str,
    pub caller: CallerView,
}

pub async fn info(Extension(caller): Extension<Caller>) -> Json<Info> {
    Json(Info {
        product: "Agent Bridge",
        product_version: env!("CARGO_PKG_VERSION"),
        api_version: API_VERSION,
        api_versions: contract::VERSIONS,
        adapter_protocol_version: ADAPTER_PROTOCOL_VERSION,
        caller: CallerView::of(&caller),
    })
}

#[derive(Serialize)]
pub struct EndpointView {
    pub method: &'static str,
    pub path: String,
    pub scope: Option<Scope>,
    pub allowed: bool,
}

#[derive(Serialize)]
pub struct GrantedScope {
    #[serde(flatten)]
    pub scope: ScopeView,
    pub granted: bool,
}

#[derive(Serialize)]
pub struct Limits {
    pub events_page_default: usize,
    pub events_page_max: usize,
    pub notifications_page_max: usize,
    pub agent_event_bytes_max: usize,
    pub read_requests_per_second: f64,
    pub read_burst: f64,
    pub agent_events_per_second: f64,
    pub agent_event_burst: f64,
    pub concurrent_requests_per_caller: usize,
    pub subscriptions_per_token: usize,
    pub request_timeout_seconds: u64,
    pub heartbeat_seconds: u64,
}

#[derive(Serialize)]
pub struct InstalledIntegration {
    pub id: String,
    pub version: String,
    pub status: Status,
    pub adapter: bool,
    pub protocol_version: String,
}

#[derive(Serialize)]
pub struct Capabilities {
    pub product_version: &'static str,
    pub api_version: &'static str,
    pub api_versions: [&'static str; 2],
    pub adapter_protocol_version: &'static str,
    pub scopes: Vec<GrantedScope>,
    pub endpoints: Vec<EndpointView>,
    pub event_kinds: &'static [EventKind],
    pub categories: &'static [Category],
    pub severities: &'static [Severity],
    pub agent_event_types: &'static [AgentEventType],
    pub agent_states: &'static [AgentState],
    pub agent_event_details: HashMap<&'static str, &'static [&'static str]>,
    pub limits: Limits,
    pub integrations: Vec<InstalledIntegration>,
}

pub async fn capabilities(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
) -> Json<Capabilities> {
    let access = caller.access();
    Json(Capabilities {
        product_version: env!("CARGO_PKG_VERSION"),
        api_version: API_VERSION,
        api_versions: contract::VERSIONS,
        adapter_protocol_version: ADAPTER_PROTOCOL_VERSION,
        scopes: scope_views()
            .into_iter()
            .map(|scope| GrantedScope {
                granted: access.has(scope.scope),
                scope,
            })
            .collect(),
        endpoints: ENDPOINTS
            .iter()
            .map(|(method, path, scope)| EndpointView {
                method,
                path: format!("{PREFIX}{path}"),
                scope: *scope,
                allowed: scope.is_none_or(|scope| access.has(scope)),
            })
            .collect(),
        event_kinds: EventKind::ALL,
        categories: Category::ALL,
        severities: Severity::ALL,
        agent_event_types: AgentEventType::ALL,
        agent_states: AgentState::ALL,
        agent_event_details: AgentEventType::ALL
            .iter()
            .map(|event| (event.as_str(), adapters::details(*event)))
            .filter(|(_, details)| !details.is_empty())
            .collect(),
        limits: Limits {
            events_page_default: EVENTS_PAGE,
            events_page_max: MAX_EVENTS_PAGE,
            notifications_page_max: MAX_NOTIFICATIONS_PAGE,
            agent_event_bytes_max: MAX_INGEST_BYTES,
            read_requests_per_second: READ_RATE,
            read_burst: READ_BURST,
            agent_events_per_second: INGEST_RATE,
            agent_event_burst: INGEST_BURST,
            concurrent_requests_per_caller: super::limits::CONCURRENT_PER_CALLER,
            subscriptions_per_token: SUBSCRIPTIONS_PER_TOKEN,
            request_timeout_seconds: super::REQUEST_TIMEOUT.as_secs(),
            heartbeat_seconds: stream::HEARTBEAT.as_secs(),
        },
        integrations: app
            .integrations
            .registry
            .list()
            .into_iter()
            .filter(|integration| integration.kind != super::registry::Kind::ProfilePackage)
            .map(|integration| InstalledIntegration {
                id: integration.id,
                version: integration.version,
                status: integration.status,
                adapter: integration.adapter,
                protocol_version: integration.protocol_version,
            })
            .collect(),
    })
}

#[derive(Serialize)]
pub struct ProjectView {
    pub id: ProjectId,
    pub name: String,
    pub path: String,
    pub repository_id: Option<RepositoryId>,
    pub favorite: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

// The remote address is left out: it can hold credentials.
fn project_view(project: Project) -> ProjectView {
    ProjectView {
        id: project.id,
        name: project.name,
        path: project.path,
        repository_id: project.repository_id,
        favorite: project.favorite,
        created_at: project.created_at,
        updated_at: project.updated_at,
    }
}

#[derive(Serialize)]
pub struct List<T> {
    pub items: Vec<T>,
}

pub async fn projects(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
) -> ApiResult<List<ProjectView>> {
    let access = caller.access();
    access.require(Scope::ProjectsRead)?;
    let items = app
        .database
        .list_projects()
        .await?
        .into_iter()
        .filter(|project| access.project(project.id))
        .map(project_view)
        .collect();
    Ok(Json(List { items }))
}

pub async fn project(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<ProjectView> {
    let access = caller.access();
    access.require(Scope::ProjectsRead)?;
    let id = parse(&id, "project")?;
    app.database
        .get_project(id)
        .await?
        .filter(|project| access.project(project.id))
        .map(|project| Json(project_view(project)))
        .ok_or_else(|| ApiError::not_found("project"))
}

#[derive(Serialize)]
pub struct RepositoryView {
    pub id: RepositoryId,
    pub common_dir: String,
    pub project_ids: Vec<ProjectId>,
    pub created_at: i64,
}

async fn repository_views(app: &App, caller: &Caller) -> Result<Vec<RepositoryView>, ApiError> {
    let access = caller.access();
    access.require(Scope::RepositoriesRead)?;
    let projects = app.database.list_projects().await?;
    Ok(app
        .database
        .list_repositories()
        .await?
        .into_iter()
        .filter(|repository| access.repository(repository.id, &projects))
        .map(|repository| RepositoryView {
            project_ids: projects
                .iter()
                .filter(|project| {
                    project.repository_id == Some(repository.id) && access.project(project.id)
                })
                .map(|project| project.id)
                .collect(),
            id: repository.id,
            common_dir: repository.common_dir,
            created_at: repository.created_at,
        })
        .collect())
}

pub async fn repositories(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
) -> ApiResult<List<RepositoryView>> {
    Ok(Json(List {
        items: repository_views(&app, &caller).await?,
    }))
}

pub async fn repository(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<RepositoryView> {
    let id: RepositoryId = parse(&id, "repository")?;
    repository_views(&app, &caller)
        .await?
        .into_iter()
        .find(|repository| repository.id == id)
        .map(Json)
        .ok_or_else(|| ApiError::not_found("repository"))
}

#[derive(Serialize)]
pub struct WorktreeView {
    pub id: WorktreeId,
    pub project_id: ProjectId,
    pub repository_id: RepositoryId,
    pub name: String,
    pub path: String,
    pub origin: WorktreeOrigin,
    pub missing: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

fn worktree_view(app: &App, worktree: Worktree) -> WorktreeView {
    WorktreeView {
        missing: app.supervision.activity.is_missing(worktree.id),
        id: worktree.id,
        project_id: worktree.project_id,
        repository_id: worktree.repository_id,
        name: worktree.name,
        path: worktree.path,
        origin: worktree.origin,
        created_at: worktree.created_at,
        updated_at: worktree.updated_at,
    }
}

#[derive(Deserialize)]
pub struct WorktreesQuery {
    project_id: Option<Uuid>,
}

pub async fn worktrees(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    ApiQuery(query): ApiQuery<WorktreesQuery>,
) -> ApiResult<List<WorktreeView>> {
    let access = caller.access();
    access.require(Scope::WorktreesRead)?;
    let items = app
        .database
        .list_worktrees()
        .await?
        .into_iter()
        .filter(|worktree| access.worktree(worktree))
        .filter(|worktree| query.project_id.is_none_or(|id| worktree.project_id == id))
        .map(|worktree| worktree_view(&app, worktree))
        .collect();
    Ok(Json(List { items }))
}

async fn reachable_worktree(app: &App, caller: &Caller, id: &str) -> Result<Worktree, ApiError> {
    let id = parse(id, "working tree")?;
    app.database
        .get_worktree(id)
        .await?
        .filter(|worktree| caller.access().worktree(worktree))
        .ok_or_else(|| ApiError::not_found("working tree"))
}

pub async fn worktree(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<WorktreeView> {
    caller.access().require(Scope::WorktreesRead)?;
    let worktree = reachable_worktree(&app, &caller, &id).await?;
    Ok(Json(worktree_view(&app, worktree)))
}

/// Counts and the branch only: file names and diffs are not part of the
/// integration API.
#[derive(Serialize)]
pub struct WorktreeStatus {
    pub worktree_id: WorktreeId,
    pub branch: Option<String>,
    pub oid: Option<String>,
    pub upstream: Option<String>,
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    pub detached: bool,
    pub changed_files: usize,
    pub staged: usize,
    pub unstaged: usize,
    pub untracked: usize,
    pub conflicted: usize,
    pub truncated: bool,
    pub operation_in_progress: bool,
    pub checked_at: i64,
}

pub async fn worktree_status(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<WorktreeStatus> {
    caller.access().require(Scope::GitStatusRead)?;
    let worktree = reachable_worktree(&app, &caller, &id).await?;
    let shared = shared_status(
        &app,
        &worktree,
        SHARED_FRESH,
        bridge_git::Priority::Background,
    )
    .await?;
    let status = &shared.value;
    Ok(Json(WorktreeStatus {
        worktree_id: status.worktree_id,
        branch: status.branch.clone(),
        oid: status.oid.clone(),
        upstream: status.upstream.clone(),
        ahead: status.ahead,
        behind: status.behind,
        detached: status.detached,
        changed_files: status.entries.len(),
        staged: status.staged,
        unstaged: status.unstaged,
        untracked: status.untracked,
        conflicted: status.conflicted,
        truncated: status.truncated,
        operation_in_progress: !status.operations.is_empty(),
        checked_at: status.checked_at,
    }))
}

#[derive(Serialize)]
pub struct TerminalView {
    pub activity: TerminalActivity,
    pub unread: bool,
    pub last_output_at: Option<i64>,
    pub last_input_at: Option<i64>,
}

/// A session as the integration API shows it: never its arguments, its
/// variables or its terminal content.
#[derive(Serialize)]
pub struct SessionView {
    pub id: SessionId,
    pub name: String,
    pub project_id: ProjectId,
    pub repository_id: Option<RepositoryId>,
    pub worktree_id: Option<WorktreeId>,
    pub profile_id: Option<String>,
    pub profile_name: String,
    pub program: String,
    pub status: SessionStatus,
    pub terminal: TerminalView,
    pub agent_state: AgentState,
    pub agent: Option<AgentReport>,
    pub execution_id: Option<ExecutionId>,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub exit_code: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

fn program_name(command: &str) -> String {
    std::path::Path::new(command).file_name().map_or_else(
        || command.to_owned(),
        |name| name.to_string_lossy().into_owned(),
    )
}

/// A token limited to one run sees that run's session, its state and its
/// metrics only until the session starts a later run: from then on they
/// describe a run the token does not reach.
async fn moved_on(app: &App, access: &Access, session: SessionId) -> Result<bool, ApiError> {
    let Resources::Execution { id, .. } = access.resources() else {
        return Ok(false);
    };
    let latest = app.database.session_executions(session, 1).await?;
    Ok(latest.first().is_none_or(|latest| latest.id != *id))
}

/// The sessions the caller may see, or the one session `only` when it may see
/// it. Only those sessions and their runs are read, so how long this takes
/// does not tell how busy the projects outside the token's reach are.
async fn session_views(
    app: &Arc<App>,
    caller: &Caller,
    only: Option<SessionId>,
) -> Result<Vec<SessionView>, ApiError> {
    let access = caller.access();
    access.require(Scope::SessionsRead)?;
    let database = &app.database;
    let read = match (only, access.resources()) {
        (Some(id), _) => database.get_session(id).await?.into_iter().collect(),
        (None, Resources::All {}) => database.list_sessions().await?,
        (None, Resources::Projects { ids }) => {
            database
                .list_sessions_within(SessionsWithin::Projects(ids))
                .await?
        }
        (None, Resources::Worktree { id }) => {
            database
                .list_sessions_within(SessionsWithin::Worktree(*id))
                .await?
        }
        (None, Resources::Session { id } | Resources::Execution { session_id: id, .. }) => {
            database
                .list_sessions_within(SessionsWithin::Session(*id))
                .await?
        }
    };
    let mut sessions: Vec<Session> = read
        .into_iter()
        .filter(|session| access.session(session))
        .collect();
    if let Resources::Execution { session_id, .. } = access.resources()
        && moved_on(app, &access, *session_id).await?
    {
        sessions.clear();
    }
    let latest = if only.is_none() && matches!(access.resources(), Resources::All {}) {
        database.latest_executions().await?
    } else {
        let ids: Vec<SessionId> = sessions.iter().map(|session| session.id).collect();
        database.latest_executions_of(&ids).await?
    };
    let sessions_by_id: HashMap<SessionId, Session> = sessions
        .iter()
        .map(|session| (session.id, session.clone()))
        .collect();
    let (rows, _) = supervision::rows_of(app, sessions, latest);
    let sessions = sessions_by_id;
    Ok(rows
        .into_iter()
        .filter_map(|row| {
            let session = sessions.get(&row.session_id)?;
            let launch = &session.launch_configuration;
            Some(SessionView {
                id: row.session_id,
                name: row.name,
                project_id: row.project_id,
                repository_id: row.repository_id,
                worktree_id: row.worktree_id,
                profile_id: launch.profile_id.clone(),
                profile_name: launch.profile_name.clone(),
                program: program_name(&launch.command),
                status: row.status,
                terminal: TerminalView {
                    activity: row.activity,
                    unread: row.unread,
                    last_output_at: row.last_output_at,
                    last_input_at: row.last_input_at,
                },
                agent_state: row.agent_state,
                agent: row.agent,
                execution_id: row.execution.map(|execution| execution.id),
                started_at: session.started_at,
                ended_at: session.ended_at,
                exit_code: session.exit_code,
                created_at: session.created_at,
                updated_at: session.updated_at,
            })
        })
        .collect())
}

#[derive(Deserialize)]
pub struct SessionsQuery {
    project_id: Option<Uuid>,
    worktree_id: Option<Uuid>,
    status: Option<String>,
}

pub async fn sessions(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    ApiQuery(query): ApiQuery<SessionsQuery>,
) -> ApiResult<List<SessionView>> {
    let items = session_views(&app, &caller, None)
        .await?
        .into_iter()
        .filter(|session| query.project_id.is_none_or(|id| session.project_id == id))
        .filter(|session| {
            query
                .worktree_id
                .is_none_or(|id| session.worktree_id == Some(id))
        })
        .filter(|session| {
            query.status.as_deref().is_none_or(|status| {
                serde_json::to_value(session.status)
                    .is_ok_and(|value| value.as_str() == Some(status))
            })
        })
        .collect();
    Ok(Json(List { items }))
}

pub async fn session(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<SessionView> {
    let id: SessionId = parse(&id, "session")?;
    session_views(&app, &caller, Some(id))
        .await?
        .into_iter()
        .find(|session| session.id == id)
        .map(Json)
        .ok_or_else(|| ApiError::not_found("session"))
}

async fn reachable_session(app: &App, caller: &Caller, id: &str) -> Result<Session, ApiError> {
    let id = parse(id, "session")?;
    app.database
        .get_session(id)
        .await?
        .filter(|session| caller.access().session(session))
        .ok_or_else(|| ApiError::not_found("session"))
}

#[derive(Deserialize)]
pub struct ExecutionsQuery {
    limit: Option<usize>,
}

pub async fn executions(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    UrlPath(id): UrlPath<String>,
    ApiQuery(query): ApiQuery<ExecutionsQuery>,
) -> ApiResult<List<Execution>> {
    let access = caller.access();
    access.require(Scope::ExecutionsRead)?;
    let session = reachable_session(&app, &caller, &id).await?;
    let limit = query.limit.unwrap_or(50).clamp(1, MAX_EXECUTIONS_PAGE);
    let running = app.supervision.current_execution(session.id);
    let items = app
        .database
        .session_executions(session.id, limit)
        .await?
        .into_iter()
        .filter(|execution| access.execution(execution))
        .map(|mut execution| {
            if let Some(running) = running
                .as_ref()
                .filter(|running| running.id == execution.id)
            {
                execution.branch.clone_from(&running.branch);
            }
            execution
        })
        .collect();
    Ok(Json(List { items }))
}

#[derive(Deserialize)]
pub struct MetricsQuery {
    range: Option<String>,
}

pub async fn metrics(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    UrlPath(id): UrlPath<String>,
    ApiQuery(query): ApiQuery<MetricsQuery>,
) -> ApiResult<supervision::Metrics> {
    let access = caller.access();
    access.require(Scope::MetricsRead)?;
    let session = reachable_session(&app, &caller, &id).await?;
    if moved_on(&app, &access, session.id).await? {
        return Err(ApiError::not_found("session"));
    }
    Ok(Json(supervision::metrics_of(
        &app,
        session.id,
        query.range.as_deref(),
    )?))
}

#[derive(Serialize)]
pub struct IdEventPage {
    pub events: Vec<serde_json::Value>,
    pub before_id: Option<Uuid>,
    pub after_id: Option<Uuid>,
    pub more: bool,
}

async fn event_position(app: &App, access: &Access, id: Uuid) -> Result<i64, ApiError> {
    app.database
        .get_event(&id.to_string())
        .await?
        .filter(|event| access.event(event))
        .map(|event| event.sequence)
        .ok_or_else(contract::unknown_cursor)
}

pub async fn events(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    version: Contract,
    ApiQuery(query): ApiQuery<EventsQuery>,
    ApiQuery(ids): ApiQuery<IdCursors>,
) -> Result<axum::response::Response, ApiError> {
    use axum::response::IntoResponse;

    let access = caller.access();
    access.require(Scope::EventsRead)?;
    contract::require_paging(version, &access)?;
    contract::refuse_sequence_cursor(&access, query.after.is_some() || query.before.is_some())?;
    if query.format.is_some() {
        return Err(ApiError::bad_request(
            "invalid_format",
            "the integration API answers in JSON only",
        ));
    }
    let given = [
        query.after.is_some(),
        query.before.is_some(),
        ids.after_id.is_some(),
        ids.before_id.is_some(),
    ];
    if given.iter().filter(|given| **given).count() > 1 {
        return Err(ApiError::bad_request(
            "invalid_cursor",
            "page with one of after, before, after_id or before_id",
        ));
    }
    let limit = query.limit.unwrap_or(EVENTS_PAGE).clamp(1, MAX_EVENTS_PAGE);
    let mut filter = supervision::event_query(&query, limit + 1)?;
    if let Some(id) = ids.after_id {
        filter.after = Some(event_position(&app, &access, id).await?);
    }
    if let Some(id) = ids.before_id {
        filter.before = Some(event_position(&app, &access, id).await?);
    }
    let allowed = access.restrict_events(&mut filter);
    let mut events = if allowed {
        app.database.list_events(&filter).await?
    } else {
        Vec::new()
    };
    let more = events.len() > limit;
    events.truncate(limit);
    if version == Contract::V1_0 {
        let (_, latest) = app.database.event_range().await?;
        let oldest = events.iter().map(|event| event.sequence).min();
        let newest = events.iter().map(|event| event.sequence).max();
        return Ok(Json(EventPage {
            before: oldest,
            after: newest
                .or(query.after)
                .or(query.before.map(|before| before - 1)),
            more,
            latest,
            events,
        })
        .into_response());
    }
    let oldest = events.iter().min_by_key(|event| event.sequence);
    let newest = events.iter().max_by_key(|event| event.sequence);
    Ok(Json(IdEventPage {
        before_id: oldest.map(|event| event.id),
        after_id: newest.map(|event| event.id).or(ids.after_id),
        more,
        events: events
            .iter()
            .map(|event| contract::event(event, &access))
            .collect(),
    })
    .into_response())
}

#[derive(Deserialize)]
pub struct NotificationsQuery {
    before: Option<i64>,
    limit: Option<usize>,
    #[serde(default)]
    unread: bool,
    session_id: Option<Uuid>,
    severity: Option<String>,
}

#[derive(Serialize)]
pub struct NotificationPage {
    pub items: Vec<Notification>,
    pub before: Option<i64>,
    pub more: bool,
}

#[derive(Serialize)]
pub struct IdNotificationPage {
    pub items: Vec<serde_json::Value>,
    pub before_id: Option<Uuid>,
    pub more: bool,
}

pub async fn notifications(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    version: Contract,
    ApiQuery(query): ApiQuery<NotificationsQuery>,
    ApiQuery(ids): ApiQuery<IdCursors>,
) -> Result<axum::response::Response, ApiError> {
    use axum::response::IntoResponse;

    let access = caller.access();
    access.require(Scope::NotificationsRead)?;
    contract::require_paging(version, &access)?;
    contract::refuse_sequence_cursor(&access, query.before.is_some())?;
    if ids.after_id.is_some() || (ids.before_id.is_some() && query.before.is_some()) {
        return Err(ApiError::bad_request(
            "invalid_cursor",
            "notifications are paged from the newest with before or before_id",
        ));
    }
    let limit = query
        .limit
        .unwrap_or(NOTIFICATIONS_PAGE)
        .clamp(1, MAX_NOTIFICATIONS_PAGE);
    let severities = match query.severity.as_deref().filter(|value| !value.is_empty()) {
        None => Vec::new(),
        Some(value) => value
            .split(',')
            .map(|name| {
                Severity::parse(name.trim()).ok_or_else(|| {
                    ApiError::bad_request("invalid_filter", format!("unknown severity {name}"))
                })
            })
            .collect::<Result<_, _>>()?,
    };
    let before = match ids.before_id {
        Some(id) => Some(
            app.database
                .notification_with_cursor(id)
                .await?
                .filter(|(notification, _)| access.notification(notification))
                .map(|(_, cursor)| cursor)
                .ok_or_else(contract::unknown_cursor)?,
        ),
        None => query.before,
    };
    let mut filter = NotificationQuery {
        before,
        limit: limit + 1,
        unread_only: query.unread,
        session_id: query.session_id.map(|id| id.to_string()),
        severities,
        ..NotificationQuery::default()
    };
    let mut items = if access.restrict_notifications(&mut filter) {
        app.database.list_notifications(&filter).await?
    } else {
        Vec::new()
    };
    items.retain(|notification| access.notification(notification));
    let more = items.len() > limit;
    items.truncate(limit);
    if version == Contract::V1_0 {
        let before = match items.last() {
            Some(last) => app.database.notification_cursor(last.id).await?,
            None => None,
        };
        return Ok(Json(NotificationPage {
            before,
            items,
            more,
        })
        .into_response());
    }
    Ok(Json(IdNotificationPage {
        before_id: items.last().map(|last| last.id),
        more,
        items: items
            .iter()
            .map(|notification| contract::notification(notification, &access))
            .collect(),
    })
    .into_response())
}

#[derive(Serialize)]
pub struct AgentEventReceipt {
    pub status: Received,
    pub event_id: Uuid,
    pub state: AgentState,
}

pub async fn agent_event(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    body: Bytes,
) -> Result<(StatusCode, Json<AgentEventReceipt>), ApiError> {
    let Caller::Adapter(credential) = &caller else {
        return Err(caller
            .access()
            .require(Scope::AgentEventsWrite)
            .err()
            .unwrap_or_else(|| {
                ApiError::forbidden("agent events are reported with an adapter credential")
            }));
    };
    if body.len() > MAX_INGEST_BYTES {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "payload_too_large",
            format!("an agent event is at most {} KiB", MAX_INGEST_BYTES / 1024),
        ));
    }
    let event: adapters::AgentEvent = serde_json::from_slice(&body).map_err(|error| {
        ApiError::bad_request(
            "invalid_agent_event",
            format!(
                "the event does not follow the adapter protocol: {}",
                error.classify_text()
            ),
        )
    })?;
    adapters::validate(&event, credential)?;
    let applied = app.integrations.adapters.apply(credential, &event);
    if applied.record {
        let subject = supervision::EventSubject {
            project_id: Some(credential.project_id),
            repository_id: credential.repository_id,
            worktree_id: credential.worktree_id,
            session_id: Some(credential.session_id),
            execution_id: Some(credential.execution_id),
            name: Some(credential.session_name.clone()),
        };
        app.supervision.offer(supervision::new_event(
            event.event_type.kind(),
            subject,
            EventPayload::Agent {
                adapter: credential.adapter.clone(),
                event: event.event_type,
                state: applied.state,
                detail: event.payload.detail.clone(),
                reported_at: Some(event.occurred_at),
            },
        ));
    }
    Ok((
        StatusCode::ACCEPTED,
        Json(AgentEventReceipt {
            status: applied.received,
            event_id: event.event_id,
            state: applied.state,
        }),
    ))
}

trait Classify {
    fn classify_text(&self) -> String;
}

// The reason goes back only to the adapter that sent the event; it is never
// logged or recorded.
impl Classify for serde_json::Error {
    fn classify_text(&self) -> String {
        let text = self.to_string();
        text.split(" at line ").next().unwrap_or(&text).to_owned()
    }
}
