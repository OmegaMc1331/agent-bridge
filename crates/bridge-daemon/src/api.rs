use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Extension;
use axum::Json;
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use axum::http::{HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use bridge_core::model::{AgentProfile, LaunchConfiguration, Project, Session, now_ms};
use bridge_core::preferences::SCROLLBACK_CHOICES;
use bridge_core::presets::PRESETS;
use bridge_core::runtime::RuntimeDiagnostics;
use bridge_core::terminal::{
    ExportFormat, ExportScope, HISTORY_BYTES, TerminalLimits, TerminalSize, TerminalState,
};
use bridge_core::validate;
use bridge_git::repository_name;
use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::App;
use crate::auth::Principal;
use crate::error::{ApiError, ApiJson};
use crate::views::{Availability, Event, ProfileView, ProjectView, SessionView, project_view};

type ApiResult<T> = Result<Json<T>, ApiError>;

const MAX_DIRECTORY_ENTRIES: usize = 2000;

pub fn parse_id(value: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(value).map_err(|_| ApiError::not_found("resource"))
}

pub async fn health() -> Json<Value> {
    Json(json!({"status": "ok", "service": "agent-bridge"}))
}

#[derive(Deserialize)]
pub struct ExchangeBody {
    code: String,
}

pub async fn exchange(
    State(app): State<Arc<App>>,
    ApiJson(body): ApiJson<ExchangeBody>,
) -> ApiResult<Value> {
    match app.auth.exchange(body.code.trim()).await {
        Ok(Some(token)) => {
            tracing::info!("a browser signed in with a one-time link");
            Ok(Json(json!({"token": token})))
        }
        Ok(None) => Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "invalid_launch_code",
            "this link has expired or was already used; run `agent-bridge open` again",
        )),
        Err(error) => Err(ApiError::internal(error)),
    }
}

pub async fn launch_code(
    State(app): State<Arc<App>>,
    Extension(principal): Extension<Principal>,
) -> ApiResult<Value> {
    if principal != Principal::Cli {
        return Err(ApiError::forbidden(
            "launch codes are issued to the command-line tool only",
        ));
    }
    let code = app.auth.issue_launch_code().map_err(ApiError::internal)?;
    Ok(Json(json!({"code": code})))
}

pub async fn logout(
    State(app): State<Arc<App>>,
    Extension(principal): Extension<Principal>,
) -> Result<StatusCode, ApiError> {
    app.auth.revoke(&principal).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
pub struct Status {
    version: &'static str,
    pid: u32,
    port: u16,
    url: String,
    started_at: i64,
    data_dir: String,
    log_dir: String,
    os: &'static str,
    arch: &'static str,
    git: GitStatus,
    sessions: SessionCounts,
    integrations: IntegrationCounts,
    storage: StorageCounts,
}

/// Writes that met a busy database since the daemon started, and revocations
/// the database does not hold yet.
#[derive(Serialize)]
struct StorageCounts {
    writes_retried: u64,
    writes_failed: u64,
    revocations_pending: usize,
}

#[derive(Serialize)]
struct IntegrationCounts {
    api_version: &'static str,
    adapter_protocol_version: &'static str,
    adapter_credentials: crate::integrations::adapters::CredentialStats,
    subscriptions: usize,
    limits: crate::integrations::limits::LimitStats,
    enabled: Vec<String>,
}

#[derive(Serialize)]
struct GitStatus {
    available: bool,
    version: Option<String>,
    worktrees: bool,
    minimum_for_worktrees: String,
    processes: usize,
}

#[derive(Serialize)]
struct SessionCounts {
    active: usize,
    total: usize,
}

pub async fn status(State(app): State<Arc<App>>) -> ApiResult<Status> {
    let total = app.database.list_sessions().await?.len();
    Ok(Json(Status {
        version: crate::VERSION,
        pid: app.pid,
        port: app.port,
        url: format!("http://localhost:{}", app.port),
        started_at: app.started_at,
        data_dir: app.paths.root().to_string_lossy().into_owned(),
        log_dir: app.paths.logs().to_string_lossy().into_owned(),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        git: GitStatus {
            available: app.git.is_some(),
            version: app.git_version.clone(),
            worktrees: app.git.is_some() && app.repos.supported(),
            minimum_for_worktrees: bridge_git::GitVersion::WORKTREES.to_string(),
            processes: app.git.as_ref().map_or(0, bridge_git::Git::running),
        },
        sessions: SessionCounts {
            active: app.supervisor.live_count(),
            total,
        },
        integrations: IntegrationCounts {
            api_version: crate::integrations::API_VERSION,
            adapter_protocol_version: crate::integrations::ADAPTER_PROTOCOL_VERSION,
            adapter_credentials: app.integrations.adapters.stats(),
            subscriptions: app.integrations.limits.subscriptions(),
            limits: app.integrations.limits.stats(),
            enabled: app.integrations.registry.enabled_ids(),
        },
        storage: {
            let writes = app.database.write_stats();
            StorageCounts {
                writes_retried: writes.retried,
                writes_failed: writes.failed,
                revocations_pending: app.integrations.pending_revocations(),
            }
        },
    }))
}

pub async fn shutdown(State(app): State<Arc<App>>) -> Response {
    tracing::info!("shutdown requested through the API");
    app.stop_requested.notify_one();
    (StatusCode::ACCEPTED, Json(json!({"status": "stopping"}))).into_response()
}

pub async fn list_projects(State(app): State<Arc<App>>) -> ApiResult<Vec<ProjectView>> {
    let projects = app.database.list_projects().await?;
    let git = app.git.as_ref();
    Ok(Json(
        join_all(
            projects
                .into_iter()
                .map(|project| project_view(git, project)),
        )
        .await,
    ))
}

pub async fn get_project(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<ProjectView> {
    let project = load_project(&app, &id).await?;
    Ok(Json(project_view(app.git.as_ref(), project).await))
}

async fn load_project(app: &App, id: &str) -> Result<Project, ApiError> {
    app.database
        .get_project(parse_id(id)?)
        .await?
        .ok_or_else(|| ApiError::not_found("project"))
}

#[derive(Deserialize)]
pub struct ImportBody {
    path: String,
    name: Option<String>,
}

pub async fn import_project(
    State(app): State<Arc<App>>,
    ApiJson(body): ApiJson<ImportBody>,
) -> Result<(StatusCode, Json<ProjectView>), ApiError> {
    let git = app
        .git
        .as_ref()
        .ok_or_else(|| ApiError::from(bridge_git::GitError::NotInstalled))?;
    let path = expand_home(body.path.trim());
    git.inspect(&path).await?;
    let canonical = dunce::canonicalize(&path).map_err(ApiError::internal)?;
    let project = register_project(&app, &canonical, body.name.as_deref(), None).await?;
    let project = link_repository(&app, project).await;
    Ok((
        StatusCode::CREATED,
        Json(project_view(Some(git), project).await),
    ))
}

async fn register_project(
    app: &App,
    path: &Path,
    name: Option<&str>,
    remote_url: Option<String>,
) -> Result<Project, ApiError> {
    let path_text = path
        .to_str()
        .ok_or_else(|| ApiError::bad_request("invalid_path", "the path is not valid Unicode"))?
        .to_owned();
    if app
        .database
        .find_project_by_path(&path_text)
        .await?
        .is_some()
    {
        return Err(ApiError::conflict(
            "project_exists",
            "this directory is already a project",
        ));
    }
    let default_name = path.file_name().map_or_else(
        || path_text.clone(),
        |name| name.to_string_lossy().into_owned(),
    );
    let name = validate::display_name(
        "name",
        name.filter(|name| !name.trim().is_empty())
            .unwrap_or(&default_name),
    )?;
    let remote_url = match remote_url {
        Some(url) => Some(url),
        None => match app.git.as_ref() {
            Some(git) => git
                .inspect(path)
                .await
                .ok()
                .and_then(|repo| repo.remote_url),
            None => None,
        },
    };
    let now = now_ms();
    let mut project = Project {
        id: Uuid::new_v4(),
        name,
        path: path_text,
        remote_url,
        position: 0,
        favorite: false,
        repository_id: None,
        created_at: now,
        updated_at: now,
    };
    app.database.insert_project(&mut project).await?;
    tracing::info!(project = %project.id, "project added");
    let _ = app.events.send(Event::ProjectsChanged);
    Ok(project)
}

async fn link_repository(app: &App, project: Project) -> Project {
    if !app.repos.supported() {
        return project;
    }
    match crate::repos::resolve_project(app, &project).await {
        Ok(resolved) => Project {
            repository_id: Some(resolved.repository.id),
            ..project
        },
        Err(error) => {
            tracing::info!(project = %project.id, code = error.code(), "project not linked to a repository");
            project
        }
    }
}

#[derive(Deserialize)]
pub struct CloneBody {
    url: String,
    parent: String,
    name: Option<String>,
}

pub async fn clone_project(
    State(app): State<Arc<App>>,
    ApiJson(body): ApiJson<CloneBody>,
) -> Result<(StatusCode, Json<ProjectView>), ApiError> {
    let git = app
        .git
        .as_ref()
        .ok_or_else(|| ApiError::from(bridge_git::GitError::NotInstalled))?;
    let url = body.url.trim();
    bridge_git::validate_clone_url(url)?;
    let folder = match body
        .name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        Some(name) => name.to_owned(),
        None => repository_name(url).ok_or_else(|| {
            ApiError::bad_request("invalid_name", "choose a folder name for the clone")
        })?,
    };
    if folder == "."
        || folder == ".."
        || folder.contains(['/', '\\'])
        || folder.chars().any(char::is_control)
    {
        return Err(ApiError::bad_request(
            "invalid_name",
            "the folder name must be a single path component",
        ));
    }
    let parent = expand_home(body.parent.trim());
    let destination = parent.join(&folder);
    tracing::info!(destination = %destination.display(), "cloning repository");
    git.clone_repository(url, &destination).await?;
    let canonical = dunce::canonicalize(&destination).map_err(ApiError::internal)?;
    let project = register_project(
        &app,
        &canonical,
        Some(&folder),
        Some(bridge_git::sanitize_remote_url(url)),
    )
    .await?;
    let project = link_repository(&app, project).await;
    Ok((
        StatusCode::CREATED,
        Json(project_view(Some(git), project).await),
    ))
}

#[derive(Deserialize)]
pub struct RenameBody {
    name: String,
}

#[derive(Deserialize)]
pub struct ProjectPatch {
    name: Option<String>,
    favorite: Option<bool>,
}

pub async fn update_project(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<ProjectPatch>,
) -> ApiResult<ProjectView> {
    let mut project = load_project(&app, &id).await?;
    if let Some(name) = body.name {
        project.name = validate::display_name("name", &name)?;
    }
    if let Some(favorite) = body.favorite {
        project.favorite = favorite;
    }
    project.updated_at = now_ms();
    app.database.update_project(&project).await?;
    let _ = app.events.send(Event::ProjectsChanged);
    Ok(Json(project_view(app.git.as_ref(), project).await))
}

#[derive(Deserialize)]
pub struct DeleteProjectQuery {
    #[serde(default)]
    stop_sessions: bool,
}

pub async fn delete_project(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    Query(query): Query<DeleteProjectQuery>,
) -> Result<StatusCode, ApiError> {
    let project = load_project(&app, &id).await?;
    let sessions: Vec<Session> = app
        .database
        .list_sessions()
        .await?
        .into_iter()
        .filter(|session| session.project_id == project.id)
        .collect();
    let active: Vec<&Session> = sessions
        .iter()
        .filter(|session| app.sessions.is_active(session.id))
        .collect();
    if !active.is_empty() && !query.stop_sessions {
        return Err(ApiError::conflict(
            "project_has_active_sessions",
            format!(
                "{} session(s) are still running in this project; stop them first",
                active.len()
            ),
        ));
    }
    for session in active {
        app.sessions.stop(session.id).await?;
    }
    for session in &sessions {
        app.sessions.delete(session.id).await?;
    }
    app.database.delete_project(project.id).await?;
    tracing::info!(project = %project.id, "project removed; files were left untouched");
    let _ = app.events.send(Event::ProjectsChanged);
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) fn profile_cwd() -> PathBuf {
    directories::BaseDirs::new()
        .map_or_else(std::env::temp_dir, |dirs| dirs.home_dir().to_path_buf())
}

pub async fn list_profiles(State(app): State<Arc<App>>) -> ApiResult<Vec<ProfileView>> {
    let cwd = profile_cwd();
    let profiles = app.database.list_profiles().await?;
    Ok(Json(
        profiles
            .into_iter()
            .map(|profile| ProfileView::new(profile, &cwd))
            .collect(),
    ))
}

pub async fn presets() -> Json<Value> {
    Json(json!(PRESETS))
}

pub(crate) async fn load_profile(app: &App, id: &str) -> Result<AgentProfile, ApiError> {
    app.database
        .get_profile(id)
        .await?
        .ok_or_else(|| ApiError::not_found("agent profile"))
}

pub async fn get_profile(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<ProfileView> {
    let profile = load_profile(&app, &id).await?;
    Ok(Json(ProfileView::new(profile, &profile_cwd())))
}

#[derive(Deserialize)]
pub struct ProfileBody {
    id: Option<String>,
    name: String,
    command: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env: BTreeMap<String, Option<String>>,
    #[serde(default)]
    adapter: Option<String>,
}

fn profile_adapter(app: &App, adapter: Option<&String>) -> Result<Option<String>, ApiError> {
    match adapter
        .map(String::as_str)
        .filter(|adapter| !adapter.is_empty())
    {
        None => Ok(None),
        Some(adapter) if app.integrations.registry.is_adapter(adapter) => {
            Ok(Some(adapter.to_owned()))
        }
        Some(_) => Err(ApiError::bad_request(
            "unknown_adapter",
            "choose an adapter Agent Bridge knows",
        )),
    }
}

pub async fn create_profile(
    State(app): State<Arc<App>>,
    ApiJson(body): ApiJson<ProfileBody>,
) -> Result<(StatusCode, Json<ProfileView>), ApiError> {
    let name = validate::display_name("name", &body.name)?;
    let id = match body.id.as_deref().filter(|id| !id.is_empty()) {
        Some(id) => validate::profile_id(id)?,
        None => unique_profile_id(&app, &validate::slug(&name)).await?,
    };
    let now = now_ms();
    let profile = AgentProfile {
        id,
        name,
        command: validate::command(&body.command)?,
        args: validate::args(&body.args)?,
        env: validate::environment_update(&body.env, &BTreeMap::new())?,
        adapter: profile_adapter(&app, body.adapter.as_ref())?,
        verified: true,
        created_at: now,
        updated_at: now,
    };
    app.database.insert_profile(&profile).await?;
    let _ = app.events.send(Event::ProfilesChanged);
    Ok((
        StatusCode::CREATED,
        Json(ProfileView::new(profile, &profile_cwd())),
    ))
}

pub(crate) async fn unique_profile_id(app: &App, base: &str) -> Result<String, ApiError> {
    let existing: Vec<String> = app
        .database
        .list_profiles()
        .await?
        .into_iter()
        .map(|profile| profile.id)
        .collect();
    let mut candidate = base.to_owned();
    let mut counter = 2;
    while existing.contains(&candidate) {
        let suffix = format!("-{counter}");
        let keep = validate::MAX_PROFILE_ID_CHARS.saturating_sub(suffix.len());
        candidate = format!("{}{suffix}", &base[..base.len().min(keep)]);
        counter += 1;
    }
    Ok(candidate)
}

pub async fn update_profile(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<ProfileBody>,
) -> ApiResult<ProfileView> {
    let mut profile = load_profile(&app, &id).await?;
    let before = (
        profile.command.clone(),
        profile.args.clone(),
        profile.env.clone(),
        profile.adapter.clone(),
    );
    profile.name = validate::display_name("name", &body.name)?;
    profile.command = validate::command(&body.command)?;
    profile.args = validate::args(&body.args)?;
    profile.env = validate::environment_update(&body.env, &profile.env)?;
    profile.adapter = profile_adapter(&app, body.adapter.as_ref())?;
    let changed = before
        != (
            profile.command.clone(),
            profile.args.clone(),
            profile.env.clone(),
            profile.adapter.clone(),
        );
    // What was reviewed in an imported profile is what it runs, so a change
    // to it is reviewed again.
    if changed && profile.verified && crate::integrations::imported_profile(&app, &id) {
        profile.verified = false;
        crate::integrations::unreview_profile(&app, &id).await?;
    }
    profile.updated_at = now_ms();
    app.database.update_profile(&profile).await?;
    let _ = app.events.send(Event::ProfilesChanged);
    Ok(Json(ProfileView::new(profile, &profile_cwd())))
}

pub async fn delete_profile(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> Result<StatusCode, ApiError> {
    if !app.database.delete_profile(&id).await? {
        return Err(ApiError::not_found("agent profile"));
    }
    crate::integrations::forget_profile(&app, &id).await;
    let _ = app.events.send(Event::ProfilesChanged);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
pub struct EnvironmentView {
    env: BTreeMap<String, String>,
}

pub async fn profile_environment(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<EnvironmentView> {
    let profile = load_profile(&app, &id).await?;
    Ok(Json(EnvironmentView { env: profile.env }))
}

#[derive(Deserialize)]
pub struct ValidateBody {
    command: String,
    #[serde(default)]
    profile_id: Option<String>,
    #[serde(default)]
    env: BTreeMap<String, Option<String>>,
}

pub async fn validate_command(
    State(app): State<Arc<App>>,
    ApiJson(body): ApiJson<ValidateBody>,
) -> ApiResult<Availability> {
    let stored = match body.profile_id.as_deref() {
        Some(id) => load_profile(&app, id).await?.env,
        None => BTreeMap::new(),
    };
    let config = LaunchConfiguration {
        profile_id: None,
        profile_name: String::new(),
        command: validate::command(&body.command)?,
        args: Vec::new(),
        env: validate::environment_update(&body.env, &stored)?,
    };
    Ok(Json(Availability::check(&config, &profile_cwd())))
}

pub async fn validate_profile(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<Availability> {
    let profile = load_profile(&app, &id).await?;
    Ok(Json(Availability::check(
        &LaunchConfiguration::from_profile(&profile),
        &profile_cwd(),
    )))
}

pub async fn list_sessions(State(app): State<Arc<App>>) -> ApiResult<Vec<SessionView>> {
    let sessions = app.database.list_sessions().await?;
    Ok(Json(
        sessions
            .into_iter()
            .map(|session| app.sessions.view(session))
            .collect(),
    ))
}

async fn load_session(app: &App, id: &str) -> Result<Session, ApiError> {
    app.database
        .get_session(parse_id(id)?)
        .await?
        .ok_or_else(|| ApiError::not_found("session"))
}

pub async fn get_session(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<SessionView> {
    let session = load_session(&app, &id).await?;
    Ok(Json(app.sessions.view(session)))
}

#[derive(Deserialize)]
pub struct CreateSessionBody {
    project_id: Uuid,
    profile_id: String,
    worktree_id: Option<Uuid>,
    name: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
}

pub async fn create_session(
    State(app): State<Arc<App>>,
    ApiJson(body): ApiJson<CreateSessionBody>,
) -> Result<(StatusCode, Json<SessionView>), ApiError> {
    let project = app
        .database
        .get_project(body.project_id)
        .await?
        .ok_or_else(|| ApiError::not_found("project"))?;
    let profile = load_profile(&app, &body.profile_id).await?;
    if !profile.verified {
        return Err(ApiError::conflict(
            "profile_not_verified",
            "this profile was imported from a file; review it and mark it as reviewed before starting a session",
        ));
    }
    let size = TerminalSize::clamped(body.cols.unwrap_or(120), body.rows.unwrap_or(32));
    let placement = crate::repos::placement(&app, &project, body.worktree_id).await?;
    let session = app
        .sessions
        .create(&project, &profile, body.name.as_deref(), size, &placement)
        .await?;
    drop(placement);
    Ok((StatusCode::CREATED, Json(app.sessions.view(session))))
}

pub async fn rename_session(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<RenameBody>,
) -> ApiResult<SessionView> {
    let session = app.sessions.rename(parse_id(&id)?, &body.name).await?;
    Ok(Json(app.sessions.view(session)))
}

pub async fn delete_session(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> Result<StatusCode, ApiError> {
    app.sessions.delete(parse_id(&id)?).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn mark_session_seen(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> Result<StatusCode, ApiError> {
    let id = parse_id(&id)?;
    if app.database.get_session(id).await?.is_none() {
        return Err(ApiError::not_found("session"));
    }
    app.sessions.mark_seen(id);
    crate::supervision::session_seen(&app, id).await;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
pub struct GitActivity {
    processes: Option<bridge_git::ProcessStats>,
    reads: crate::repos::ReadStats,
}

pub async fn git_activity(State(app): State<Arc<App>>) -> Json<GitActivity> {
    Json(GitActivity {
        processes: app.git.as_ref().map(bridge_git::Git::stats),
        reads: crate::repos::git_reads(&app),
    })
}

pub async fn session_diagnostics(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<RuntimeDiagnostics> {
    let session = load_session(&app, &id).await?;
    app.supervisor
        .get(session.id)
        .filter(|runtime| !runtime.is_exited())
        .map(|runtime| Json(runtime.diagnostics()))
        .ok_or_else(|| ApiError::conflict("session_not_running", "the session is not running"))
}

pub async fn stop_session(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<SessionView> {
    let session = app.sessions.stop(parse_id(&id)?).await?;
    Ok(Json(app.sessions.view(session)))
}

#[derive(Deserialize)]
pub struct ExportQuery {
    format: Option<String>,
    scope: Option<String>,
}

pub async fn export_session(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    Query(query): Query<ExportQuery>,
) -> Result<Response, ApiError> {
    let format = match query.format.as_deref().unwrap_or("text") {
        "text" => ExportFormat::Text,
        "ansi" => ExportFormat::Ansi,
        _ => {
            return Err(ApiError::bad_request(
                "invalid_export",
                "the format must be text or ansi",
            ));
        }
    };
    let scope = match query.scope.as_deref().unwrap_or("all") {
        "all" => ExportScope::All,
        "visible" => ExportScope::Visible,
        _ => {
            return Err(ApiError::bad_request(
                "invalid_export",
                "the scope must be visible or all",
            ));
        }
    };
    let id = parse_id(&id)?;
    if app.database.get_session(id).await?.is_none() {
        return Err(ApiError::not_found("session"));
    }
    let export = if let Some(runtime) = app.supervisor.get(id) {
        tokio::task::spawn_blocking(move || runtime.export(scope, format))
            .await
            .map_err(ApiError::internal)?
    } else if let Some((snapshot, _)) = app.database.load_terminal_state(id).await? {
        tokio::task::spawn_blocking(move || {
            let limits = TerminalLimits {
                scrollback_lines: SCROLLBACK_CHOICES[SCROLLBACK_CHOICES.len() - 1] as usize,
                history_bytes: HISTORY_BYTES,
                ..TerminalLimits::default()
            };
            let mut state = TerminalState::new(snapshot.size, limits);
            state.ingest(&snapshot.data);
            state.discard_queries();
            state.export(scope, format)
        })
        .await
        .map_err(ApiError::internal)?
    } else {
        bridge_core::terminal::Export {
            content: String::new(),
            lines: 0,
            truncated: false,
        }
    };
    let header = |value: String| HeaderValue::from_str(&value).map_err(ApiError::internal);
    Ok((
        [
            (
                CONTENT_TYPE,
                HeaderValue::from_static("text/plain; charset=utf-8"),
            ),
            (CACHE_CONTROL, HeaderValue::from_static("no-store")),
            (
                HeaderName::from_static("x-agent-bridge-lines"),
                header(export.lines.to_string())?,
            ),
            (
                HeaderName::from_static("x-agent-bridge-truncated"),
                header(export.truncated.to_string())?,
            ),
        ],
        export.content,
    )
        .into_response())
}

#[derive(Deserialize)]
pub struct RestartQuery {
    cols: Option<u16>,
    rows: Option<u16>,
    worktree_id: Option<Uuid>,
}

pub async fn restart_session(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    Query(query): Query<RestartQuery>,
) -> ApiResult<SessionView> {
    let size = match (query.cols, query.rows) {
        (Some(cols), Some(rows)) => Some(TerminalSize::clamped(cols, rows)),
        _ => None,
    };
    let session = load_session(&app, &id).await?;
    let placement = match query.worktree_id {
        Some(worktree) => {
            if app.sessions.is_active(session.id) {
                return Err(ApiError::conflict(
                    "session_active",
                    "stop the session before moving it to another working tree",
                ));
            }
            let project = app
                .database
                .get_project(session.project_id)
                .await?
                .ok_or_else(|| ApiError::not_found("project"))?;
            Some(crate::repos::placement(&app, &project, Some(worktree)).await?)
        }
        None => match session.worktree_id {
            Some(worktree) => match app.database.get_worktree(worktree).await? {
                Some(_) => Some(crate::repos::Placement {
                    _guard: Some(app.repos.lock_worktree(worktree).await?),
                    cwd: session.cwd.clone(),
                    repository_id: session.repository_id,
                    worktree_id: session.worktree_id,
                }),
                None => {
                    return Err(ApiError::conflict(
                        "worktree_unavailable",
                        "the working tree of this session was removed; choose another working tree to restart it",
                    ));
                }
            },
            None => None,
        },
    };
    let session = app
        .sessions
        .restart(session.id, size, placement.as_ref())
        .await?;
    drop(placement);
    Ok(Json(app.sessions.view(session)))
}

#[derive(Deserialize)]
pub struct DirectoryQuery {
    path: Option<String>,
}

#[derive(Serialize)]
pub struct DirectoryListing {
    path: String,
    parent: Option<String>,
    home: String,
    roots: Vec<String>,
    entries: Vec<DirectoryEntry>,
    truncated: bool,
}

#[derive(Serialize)]
pub struct DirectoryEntry {
    name: String,
    path: String,
    repository: bool,
}

pub async fn list_directories(Query(query): Query<DirectoryQuery>) -> ApiResult<DirectoryListing> {
    let home = profile_cwd();
    let requested = query
        .path
        .filter(|path| !path.trim().is_empty())
        .map_or_else(|| home.clone(), |path| expand_home(path.trim()));
    let listing = tokio::task::spawn_blocking(move || read_directory(&requested, &home))
        .await
        .map_err(ApiError::internal)??;
    Ok(Json(listing))
}

fn read_directory(path: &Path, home: &Path) -> Result<DirectoryListing, ApiError> {
    let path = dunce::canonicalize(path).map_err(|_| {
        ApiError::new(
            StatusCode::NOT_FOUND,
            "missing_directory",
            format!("{} does not exist", path.display()),
        )
    })?;
    let reader = std::fs::read_dir(&path).map_err(|error| {
        ApiError::new(
            StatusCode::FORBIDDEN,
            "unreadable_directory",
            format!("{} cannot be read: {error}", path.display()),
        )
    })?;
    let mut entries = Vec::new();
    let mut truncated = false;
    for entry in reader.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let entry_path = entry.path();
        let is_dir = kind.is_dir() || (kind.is_symlink() && entry_path.is_dir());
        let name = entry.file_name().to_string_lossy().into_owned();
        if !is_dir || name.starts_with('.') {
            continue;
        }
        if entries.len() == MAX_DIRECTORY_ENTRIES {
            truncated = true;
            break;
        }
        entries.push(DirectoryEntry {
            repository: entry_path.join(".git").exists(),
            path: entry_path.to_string_lossy().into_owned(),
            name,
        });
    }
    entries.sort_by_key(|entry| entry.name.to_lowercase());
    Ok(DirectoryListing {
        parent: path
            .parent()
            .map(|parent| parent.to_string_lossy().into_owned()),
        path: path.to_string_lossy().into_owned(),
        home: home.to_string_lossy().into_owned(),
        roots: filesystem_roots(),
        entries,
        truncated,
    })
}

#[cfg(windows)]
fn filesystem_roots() -> Vec<String> {
    (b'A'..=b'Z')
        .map(|letter| format!("{}:\\", letter as char))
        .filter(|root| Path::new(root).is_dir())
        .collect()
}

#[cfg(not(windows))]
fn filesystem_roots() -> Vec<String> {
    vec!["/".to_owned()]
}

fn expand_home(path: &str) -> PathBuf {
    let home = || directories::BaseDirs::new().map(|dirs| dirs.home_dir().to_path_buf());
    if path == "~" {
        return home().unwrap_or_else(|| PathBuf::from(path));
    }
    if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\"))
        && let Some(home) = home()
    {
        return home.join(rest);
    }
    PathBuf::from(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn home_is_expanded() {
        let home = directories::BaseDirs::new()
            .unwrap()
            .home_dir()
            .to_path_buf();
        assert_eq!(expand_home("~"), home);
        assert_eq!(expand_home("~/code"), home.join("code"));
        assert_eq!(expand_home("/abs"), PathBuf::from("/abs"));
    }
}
