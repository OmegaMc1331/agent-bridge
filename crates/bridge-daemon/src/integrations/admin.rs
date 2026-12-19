//! Owner-only routes of the internal API: integration tokens, the local
//! registry and portable profiles. Integration tokens cannot reach them.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path as UrlPath, State};
use axum::http::StatusCode;
use bridge_core::model::{SessionId, now_ms};
use bridge_storage::{GeneratedFile, TokenRecord};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::adapters::{self, BuiltIn, Capability};
use super::profiles::{self, Exported, Mode, PortableProfile, Preview, Selection};
use super::registry::{IntegrationView, Kind, Manifest, ManifestType, manifest_of, new_record};
use super::{Access, MAX_TOKEN_NAME_CHARS, Resources, Scope, now_plus_days};
use crate::App;
use crate::api::{load_profile, profile_cwd, unique_profile_id};
use crate::error::{ApiError, ApiJson};
use crate::views::{Event, ProfileView};

type ApiResult<T> = Result<Json<T>, ApiError>;

const MAX_EXPIRY_DAYS: u32 = 365;

#[derive(Debug, Serialize)]
pub struct TokenView {
    pub id: String,
    pub name: String,
    pub scopes: Vec<String>,
    pub resources: serde_json::Value,
    pub created_at: i64,
    pub expires_at: Option<i64>,
    pub last_used_at: Option<i64>,
    pub revoked_at: Option<i64>,
    pub state: &'static str,
}

fn token_view(app: &App, record: TokenRecord) -> TokenView {
    let now = now_ms();
    let revoked_at = record
        .revoked_at
        .or_else(|| app.integrations.revoked_at(&record.id));
    let state = if revoked_at.is_some() {
        "revoked"
    } else if record.expires_at.is_some_and(|expires| expires <= now) {
        "expired"
    } else {
        "active"
    };
    TokenView {
        last_used_at: app
            .integrations
            .last_used(&record.id)
            .max(record.last_used_at),
        id: record.id,
        name: record.name,
        scopes: record.scopes,
        resources: record.resources,
        created_at: record.created_at,
        expires_at: record.expires_at,
        revoked_at,
        state,
    }
}

#[derive(Serialize)]
pub struct ScopeView {
    pub scope: Scope,
    pub description: &'static str,
    pub grantable: bool,
}

pub fn scope_views() -> Vec<ScopeView> {
    Scope::ALL
        .into_iter()
        .map(|scope| ScopeView {
            scope,
            description: scope.description(),
            grantable: scope.grantable(),
        })
        .collect()
}

pub async fn list_scopes() -> Json<Vec<ScopeView>> {
    Json(scope_views())
}

pub async fn list_tokens(State(app): State<Arc<App>>) -> ApiResult<Vec<TokenView>> {
    let records = app.database.list_tokens().await?;
    Ok(Json(
        records
            .into_iter()
            .map(|record| token_view(&app, record))
            .collect(),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateTokenBody {
    name: String,
    scopes: Vec<String>,
    #[serde(default)]
    resources: Option<Resources>,
    #[serde(default)]
    expires_in_days: Option<u32>,
}

#[derive(Serialize)]
pub struct CreatedToken {
    pub token: TokenView,
    /// Shown once. Agent Bridge keeps only a digest of it.
    pub secret: String,
}

async fn check_resources(app: &App, resources: &Resources) -> Result<(), ApiError> {
    let missing =
        |what: &str| ApiError::bad_request("unknown_resource", format!("{what} not found"));
    match resources {
        Resources::All {} => {}
        Resources::Projects { ids } => {
            if ids.is_empty() || ids.len() > 100 {
                return Err(ApiError::bad_request(
                    "invalid_resources",
                    "choose 1 to 100 projects",
                ));
            }
            for id in ids {
                if app.database.get_project(*id).await?.is_none() {
                    return Err(missing("a project"));
                }
            }
        }
        Resources::Worktree { id } => {
            if app.database.get_worktree(*id).await?.is_none() {
                return Err(missing("the working tree"));
            }
        }
        Resources::Session { id } => {
            if app.database.get_session(*id).await?.is_none() {
                return Err(missing("the session"));
            }
        }
        Resources::Execution { session_id, id } => {
            let execution = app.database.get_execution(*id).await?;
            if execution.is_none_or(|execution| execution.session_id != *session_id) {
                return Err(missing("the run"));
            }
        }
    }
    Ok(())
}

pub async fn create_token(
    State(app): State<Arc<App>>,
    ApiJson(body): ApiJson<CreateTokenBody>,
) -> Result<(StatusCode, Json<CreatedToken>), ApiError> {
    let name = body.name.trim().to_owned();
    if name.is_empty()
        || name.chars().count() > MAX_TOKEN_NAME_CHARS
        || name.chars().any(char::is_control)
    {
        return Err(ApiError::bad_request(
            "invalid_name",
            format!("name the token in 1 to {MAX_TOKEN_NAME_CHARS} characters"),
        ));
    }
    if body.scopes.is_empty() {
        return Err(ApiError::bad_request(
            "invalid_scopes",
            "choose at least one permission",
        ));
    }
    let mut scopes = Vec::new();
    for name in &body.scopes {
        let scope = Scope::parse(name).ok_or_else(|| {
            ApiError::bad_request("invalid_scopes", format!("{name} is not a permission"))
        })?;
        if !scope.grantable() {
            return Err(ApiError::bad_request(
                "scope_not_grantable",
                "agent-events:write is given only to the runs of an adapter",
            ));
        }
        scopes.push(scope);
    }
    let resources = body.resources.unwrap_or(Resources::All {});
    check_resources(&app, &resources).await?;
    let expires_at = match body.expires_in_days {
        None => None,
        Some(days) if (1..=MAX_EXPIRY_DAYS).contains(&days) => Some(now_plus_days(days)),
        Some(_) => {
            return Err(ApiError::bad_request(
                "invalid_expiry",
                format!("a token expires after 1 to {MAX_EXPIRY_DAYS} days, or never"),
            ));
        }
    };
    let access = Access::new(scopes, resources);
    let (record, secret) = app
        .integrations
        .create_token(&app.database, name, &access, expires_at)
        .await?;
    tracing::info!(token = %record.id, "integration token created");
    let _ = app.events.send(Event::IntegrationsChanged);
    Ok((
        StatusCode::CREATED,
        Json(CreatedToken {
            token: token_view(&app, record),
            secret,
        }),
    ))
}

async fn token_record(app: &App, id: &str) -> Result<TokenRecord, ApiError> {
    app.database
        .list_tokens()
        .await?
        .into_iter()
        .find(|record| record.id == id)
        .ok_or_else(|| ApiError::not_found("integration token"))
}

pub async fn revoke_token(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<TokenView> {
    app.integrations.revoke_token(&app.database, &id).await?;
    tracing::info!(token = %id, "integration token revoked");
    let _ = app.events.send(Event::IntegrationsChanged);
    Ok(Json(token_view(&app, token_record(&app, &id).await?)))
}

pub async fn delete_token(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> Result<StatusCode, ApiError> {
    app.integrations.delete_token(&app.database, &id).await?;
    tracing::info!(token = %id, "integration token deleted");
    let _ = app.events.send(Event::IntegrationsChanged);
    Ok(StatusCode::NO_CONTENT)
}

pub async fn list_integrations(State(app): State<Arc<App>>) -> Json<Vec<IntegrationView>> {
    Json(app.integrations.registry.list())
}

#[derive(Serialize)]
pub struct ProfileUse {
    pub id: String,
    pub name: String,
    pub uses_adapter: bool,
    pub runs_agent: bool,
}

#[derive(Serialize)]
pub struct IntegrationDetail {
    #[serde(flatten)]
    pub integration: IntegrationView,
    pub capability_matrix: Vec<Capability>,
    pub mechanism: Option<&'static str>,
    pub changes: Vec<String>,
    pub data_received: Option<&'static str>,
    pub data_sent: Option<&'static str>,
    pub conflicts: Vec<String>,
    pub disable_steps: Option<&'static str>,
    pub limitations: Option<&'static str>,
    pub profiles: Vec<ProfileUse>,
}

fn program() -> PathBuf {
    std::env::current_exe().unwrap_or_else(|_| PathBuf::from("agent-bridge"))
}

fn program_name(command: &str) -> String {
    Path::new(command)
        .file_stem()
        .map(|stem| stem.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

pub async fn get_integration(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<IntegrationDetail> {
    let integration = app
        .integrations
        .registry
        .view(&id)
        .ok_or_else(|| ApiError::not_found("integration"))?;
    let built_in = adapters::built_in(&id);
    let profiles = app
        .database
        .list_profiles()
        .await?
        .into_iter()
        .filter(|profile| integration.adapter || profile.adapter.as_deref() == Some(&id))
        .map(|profile| ProfileUse {
            uses_adapter: profile.adapter.as_deref() == Some(id.as_str()),
            runs_agent: built_in.is_some_and(|adapter| {
                adapter
                    .programs
                    .contains(&program_name(&profile.command).as_str())
            }),
            id: profile.id,
            name: profile.name,
        })
        .collect();
    let data = app.paths.root();
    let capability_matrix = built_in.map_or_else(
        || {
            bridge_core::supervision::AgentEventType::ALL
                .iter()
                .map(|event| Capability {
                    event: *event,
                    supported: integration.capabilities.contains(event),
                    source: if integration.capabilities.contains(event) {
                        "declared by the integration"
                    } else {
                        ""
                    },
                    observed: false,
                })
                .collect()
        },
        BuiltIn::capability_matrix,
    );
    let changes = built_in.map_or_else(
        || {
            if integration.adapter {
                vec![
                    "Sessions whose profile uses this adapter get AGENT_BRIDGE_URL, AGENT_BRIDGE_ADAPTER, AGENT_BRIDGE_EXECUTION_ID and AGENT_BRIDGE_ADAPTER_TOKEN, a credential that only reports agent events for that run.".to_owned(),
                    "Nothing else changes: Agent Bridge writes no file and runs no program for an external adapter.".to_owned(),
                ]
            } else {
                vec!["Nothing changes on this computer: an external integration reads Agent Bridge with an integration token you create for it.".to_owned()]
            }
        },
        |adapter| adapter.changes(data, &program()),
    );
    Ok(Json(IntegrationDetail {
        capability_matrix,
        mechanism: built_in.map(|adapter| adapter.mechanism),
        changes,
        data_received: built_in.map(|adapter| adapter.received),
        data_sent: built_in.map(|adapter| adapter.sent),
        conflicts: built_in.map_or_else(Vec::new, |adapter| adapters::conflicts(adapter.id)),
        disable_steps: built_in.map(|adapter| adapter.disable),
        limitations: built_in.map(|adapter| adapter.limitations),
        profiles,
        integration,
    }))
}

fn sha256(content: &[u8]) -> String {
    let digest = Sha256::digest(content);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn write_file(path: &Path, content: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let partial = path.with_extension("partial");
    std::fs::write(&partial, content)?;
    std::fs::rename(&partial, path)
}

/// Writes the files of an adapter, refusing to replace one that was changed
/// since Agent Bridge wrote it.
fn write_files(
    adapter: &BuiltIn,
    data: &Path,
    previous: &[GeneratedFile],
) -> Result<Vec<GeneratedFile>, String> {
    let mut written = Vec::new();
    for (path, content) in adapter.files(data, &program()) {
        let display = path.display().to_string();
        if let Ok(existing) = std::fs::read(&path) {
            let ours = previous
                .iter()
                .any(|file| file.path == display && file.sha256 == sha256(&existing));
            if !ours && existing != content.as_bytes() {
                return Err(format!(
                    "{display} exists and was not written by Agent Bridge; move it away and try again"
                ));
            }
        }
        write_file(&path, &content)
            .map_err(|error| format!("could not write {display}: {error}"))?;
        written.push(GeneratedFile {
            path: display,
            sha256: sha256(content.as_bytes()),
        });
    }
    Ok(written)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EnableBody {
    #[serde(default)]
    confirm: bool,
}

pub async fn enable_integration(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<EnableBody>,
) -> ApiResult<IntegrationView> {
    if !body.confirm {
        return Err(ApiError::bad_request(
            "confirmation_required",
            "review what turning this integration on changes, then confirm",
        ));
    }
    let registry = &app.integrations.registry;
    let mut record = match (adapters::built_in(&id), registry.record(&id)) {
        (_, Some(record)) => record,
        (Some(_), None) => new_record(&id, Kind::BuiltinAdapter, None),
        (None, None) => return Err(ApiError::not_found("integration")),
    };
    if record.kind == Kind::ProfilePackage.as_str() {
        return Err(ApiError::bad_request(
            "not_an_integration",
            "a profile package is reviewed from its profile",
        ));
    }
    let granted: Vec<String> = if let Some(adapter) = adapters::built_in(&id) {
        let conflicts = adapters::conflicts(adapter.id);
        if !conflicts.is_empty() {
            return Err(ApiError::conflict("adapter_conflict", conflicts.join(" ")));
        }
        match write_files(adapter, app.paths.root(), &record.generated_files) {
            Ok(files) => record.generated_files = files,
            Err(message) => {
                record.last_error = Some(message.clone());
                record.updated_at = now_ms();
                registry.save(&app.database, record).await?;
                return Err(ApiError::conflict("adapter_files", message));
            }
        }
        vec![Scope::AgentEventsWrite.as_str().to_owned()]
    } else {
        let manifest = manifest_of(&record)
            .filter(|manifest| manifest.validate().is_ok())
            .ok_or_else(|| {
                ApiError::conflict(
                    "incompatible_integration",
                    "this integration's manifest is not valid for this version",
                )
            })?;
        manifest
            .permissions
            .iter()
            .map(|scope| scope.as_str().to_owned())
            .collect()
    };
    record.enabled = true;
    record.granted_permissions = granted;
    record.last_error = None;
    record.updated_at = now_ms();
    registry.save(&app.database, record).await?;
    tracing::info!(integration = %id, "integration turned on");
    let _ = app.events.send(Event::IntegrationsChanged);
    registry
        .view(&id)
        .map(Json)
        .ok_or_else(|| ApiError::not_found("integration"))
}

#[derive(Serialize)]
pub struct Disabled {
    #[serde(flatten)]
    pub integration: IntegrationView,
    pub ended_runs: usize,
    pub removed_files: Vec<String>,
    /// Files Agent Bridge wrote that were changed since; they are left alone.
    pub kept_files: Vec<String>,
}

/// Removes only what Agent Bridge wrote, and only if it is unchanged.
fn remove_files(files: &[GeneratedFile]) -> (Vec<String>, Vec<GeneratedFile>) {
    let mut removed = Vec::new();
    let mut kept = Vec::new();
    for file in files {
        let path = Path::new(&file.path);
        match std::fs::read(path) {
            Ok(content) if sha256(&content) == file.sha256 => {
                if std::fs::remove_file(path).is_ok() {
                    removed.push(file.path.clone());
                    let mut parent = path.parent();
                    while let Some(folder) = parent {
                        if folder.file_name().is_some_and(|name| name == "adapters")
                            || std::fs::remove_dir(folder).is_err()
                        {
                            break;
                        }
                        parent = folder.parent();
                    }
                } else {
                    kept.push(file.clone());
                }
            }
            Ok(_) => kept.push(file.clone()),
            Err(_) => {}
        }
    }
    (removed, kept)
}

pub async fn disable_integration(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<Disabled> {
    let registry = &app.integrations.registry;
    let Some(mut record) = registry.record(&id) else {
        if adapters::built_in(&id).is_some() {
            return Ok(Json(Disabled {
                integration: registry
                    .view(&id)
                    .ok_or_else(|| ApiError::not_found("integration"))?,
                ended_runs: 0,
                removed_files: Vec::new(),
                kept_files: Vec::new(),
            }));
        }
        return Err(ApiError::not_found("integration"));
    };
    let ended_runs = app.integrations.adapters.end_adapter(&id);
    let (removed_files, kept) = remove_files(&record.generated_files);
    record.enabled = false;
    record.granted_permissions = Vec::new();
    record.last_error = (!kept.is_empty()).then(|| {
        format!(
            "{} changed since Agent Bridge wrote it and was left in place; remove it yourself if you no longer need it",
            kept.iter().map(|file| file.path.as_str()).collect::<Vec<_>>().join(", ")
        )
    });
    let kept_files = kept.iter().map(|file| file.path.clone()).collect();
    record.generated_files = kept;
    record.updated_at = now_ms();
    registry.save(&app.database, record).await?;
    tracing::info!(integration = %id, ended_runs, "integration turned off");
    let _ = app.events.send(Event::IntegrationsChanged);
    Ok(Json(Disabled {
        integration: registry
            .view(&id)
            .ok_or_else(|| ApiError::not_found("integration"))?,
        ended_runs,
        removed_files,
        kept_files,
    }))
}

pub async fn register_integration(
    State(app): State<Arc<App>>,
    ApiJson(manifest): ApiJson<Manifest>,
) -> Result<(StatusCode, Json<IntegrationView>), ApiError> {
    manifest.validate()?;
    let registry = &app.integrations.registry;
    if registry.record(&manifest.id).is_some() {
        return Err(ApiError::conflict(
            "integration_exists",
            "an integration with this id is already registered",
        ));
    }
    registry.can_register()?;
    let record = new_record(
        &manifest.id,
        Kind::External,
        Some(serde_json::to_value(&manifest).map_err(ApiError::internal)?),
    );
    registry.save(&app.database, record).await?;
    tracing::info!(integration = %manifest.id, adapter = manifest.kind == ManifestType::Adapter, "integration registered");
    let _ = app.events.send(Event::IntegrationsChanged);
    Ok((
        StatusCode::CREATED,
        Json(
            registry
                .view(&manifest.id)
                .ok_or_else(|| ApiError::not_found("integration"))?,
        ),
    ))
}

pub async fn remove_integration(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> Result<StatusCode, ApiError> {
    let registry = &app.integrations.registry;
    let record = registry
        .record(&id)
        .filter(|record| record.kind == Kind::External.as_str())
        .ok_or_else(|| ApiError::not_found("external integration"))?;
    app.integrations.adapters.end_adapter(&record.id);
    registry.remove(&app.database, &record.id).await?;
    tracing::info!(integration = %id, "integration removed");
    let _ = app.events.send(Event::IntegrationsChanged);
    let _ = app.events.send(Event::ProfilesChanged);
    Ok(StatusCode::NO_CONTENT)
}

/// Writes the files of enabled adapters again at start, so they name the
/// program that runs now; a file changed by someone else is left alone.
pub async fn refresh_adapters(app: &App) {
    for id in app.integrations.registry.enabled_ids() {
        let (Some(adapter), Some(mut record)) = (
            adapters::built_in(&id),
            app.integrations.registry.record(&id),
        ) else {
            continue;
        };
        match write_files(adapter, app.paths.root(), &record.generated_files) {
            Ok(files) if files == record.generated_files && record.last_error.is_none() => continue,
            Ok(files) => {
                record.generated_files = files;
                record.last_error = None;
            }
            Err(message) => {
                tracing::warn!(integration = %id, %message, "could not refresh the adapter files");
                record.last_error = Some(message);
            }
        }
        record.updated_at = now_ms();
        if let Err(error) = app.integrations.registry.save(&app.database, record).await {
            tracing::warn!(integration = %id, error = error.message(), "could not save the adapter state");
        }
    }
}

pub fn imported_profile(app: &App, id: &str) -> bool {
    app.integrations
        .registry
        .record(&format!("profile:{id}"))
        .is_some()
}

pub async fn unreview_profile(app: &App, id: &str) -> Result<(), ApiError> {
    if let Some(mut record) = app.integrations.registry.record(&format!("profile:{id}")) {
        record.enabled = false;
        record.updated_at = now_ms();
        app.integrations
            .registry
            .save(&app.database, record)
            .await?;
        tracing::info!(profile = %id, "imported agent profile changed, to be reviewed again");
        let _ = app.events.send(Event::IntegrationsChanged);
    }
    Ok(())
}

pub async fn forget_profile(app: &App, id: &str) {
    let package = format!("profile:{id}");
    if app.integrations.registry.record(&package).is_some()
        && let Err(error) = app
            .integrations
            .registry
            .remove(&app.database, &package)
            .await
    {
        tracing::warn!(
            error = error.message(),
            "could not forget the imported profile"
        );
    }
}

pub async fn export_profile(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<Exported> {
    let profile = load_profile(&app, &id).await?;
    Ok(Json(profiles::export(
        &profile,
        Mode::Portable,
        &Selection::default(),
    )?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExportBody {
    mode: Mode,
    #[serde(default)]
    selection: Selection,
}

pub async fn export_profile_custom(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<ExportBody>,
) -> ApiResult<Exported> {
    let profile = load_profile(&app, &id).await?;
    Ok(Json(profiles::export(
        &profile,
        body.mode,
        &body.selection,
    )?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportBody {
    profile: PortableProfile,
}

fn checked(app: &App, profile: &PortableProfile) -> Result<profiles::Checked, ApiError> {
    profiles::check(profile, |adapter| {
        app.integrations.registry.is_adapter(adapter)
    })
}

pub async fn preview_import(
    State(app): State<Arc<App>>,
    ApiJson(body): ApiJson<ImportBody>,
) -> ApiResult<Preview> {
    Ok(Json(checked(&app, &body.profile)?.preview))
}

pub async fn import_profile(
    State(app): State<Arc<App>>,
    ApiJson(body): ApiJson<ImportBody>,
) -> Result<(StatusCode, Json<ProfileView>), ApiError> {
    let checked = checked(&app, &body.profile)?;
    let id = unique_profile_id(&app, &bridge_core::validate::slug(&checked.preview.name)).await?;
    let profile = profiles::imported(id, checked);
    app.database.insert_profile(&profile).await?;
    let package = new_record(
        &format!("profile:{}", profile.id),
        Kind::ProfilePackage,
        Some(
            serde_json::json!({ "name": profile.name, "format_version": profiles::FORMAT_VERSION }),
        ),
    );
    app.integrations
        .registry
        .save(&app.database, package)
        .await?;
    tracing::info!(profile = %profile.id, "agent profile imported, not yet reviewed");
    let _ = app.events.send(Event::ProfilesChanged);
    let _ = app.events.send(Event::IntegrationsChanged);
    Ok((
        StatusCode::CREATED,
        Json(ProfileView::new(profile, &profile_cwd())),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VerifyBody {
    /// The version of the profile that was reviewed.
    updated_at: i64,
}

pub async fn verify_profile(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<VerifyBody>,
) -> ApiResult<ProfileView> {
    let mut profile = load_profile(&app, &id).await?;
    if profile.updated_at != body.updated_at {
        return Err(ApiError::conflict(
            "profile_changed",
            "the profile changed after you opened it; review it again",
        ));
    }
    if !profile.verified {
        profile.verified = true;
        profile.updated_at = now_ms();
        app.database.update_profile(&profile).await?;
        let package = format!("profile:{id}");
        if let Some(mut record) = app.integrations.registry.record(&package) {
            record.enabled = true;
            record.updated_at = now_ms();
            app.integrations
                .registry
                .save(&app.database, record)
                .await?;
        }
        tracing::info!(profile = %id, "imported agent profile reviewed");
        let _ = app.events.send(Event::ProfilesChanged);
        let _ = app.events.send(Event::IntegrationsChanged);
    }
    Ok(Json(ProfileView::new(profile, &profile_cwd())))
}

/// What the runs of a session report through an adapter, for the internal
/// API.
pub async fn session_agent(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<SessionId>,
) -> Json<Option<adapters::AgentReport>> {
    Json(app.integrations.adapters.report_for(id))
}
