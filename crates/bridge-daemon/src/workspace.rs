use std::collections::HashSet;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path as UrlPath, State};
use axum::http::StatusCode;
use bridge_core::model::{ProjectId, SessionId, now_ms};
use bridge_core::preferences::Preferences;
use bridge_core::validate;
use bridge_core::workspace::{Layout, MAX_SAVED_LAYOUTS, SavedLayout, Workspace};
use bridge_storage::WorkspaceSave;
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

use crate::App;
use crate::api::parse_id;
use crate::error::{ApiError, ApiJson};
use crate::views::{Event, SessionView};

type ApiResult<T> = Result<Json<T>, ApiError>;

async fn known_records(app: &App) -> Result<(HashSet<SessionId>, HashSet<ProjectId>), ApiError> {
    let sessions = app.database.list_sessions().await?;
    let projects = app.database.list_projects().await?;
    Ok((
        sessions.iter().map(|session| session.id).collect(),
        projects.iter().map(|project| project.id).collect(),
    ))
}

pub async fn get_workspace(State(app): State<Arc<App>>) -> ApiResult<Workspace> {
    let mut workspace = app.database.load_workspace().await?;
    let (sessions, projects) = known_records(&app).await?;
    workspace.normalize(&sessions, &projects);
    Ok(Json(workspace))
}

pub async fn put_workspace(
    State(app): State<Arc<App>>,
    ApiJson(mut workspace): ApiJson<Workspace>,
) -> ApiResult<Workspace> {
    workspace.layout.validate()?;
    let (sessions, projects) = known_records(&app).await?;
    workspace.normalize(&sessions, &projects);
    match app.database.save_workspace(&workspace).await? {
        WorkspaceSave::Saved(revision) => {
            workspace.revision = revision;
            let _ = app.events.send(Event::WorkspaceChanged { revision });
            Ok(Json(workspace))
        }
        WorkspaceSave::Stale(_) => Err(ApiError::conflict(
            "workspace_conflict",
            "the workspace was changed in another window",
        )),
    }
}

pub async fn get_preferences(State(app): State<Arc<App>>) -> ApiResult<Preferences> {
    Ok(Json(app.database.load_preferences().await?))
}

pub async fn patch_preferences(
    State(app): State<Arc<App>>,
    ApiJson(patch): ApiJson<Value>,
) -> ApiResult<Preferences> {
    let _guard = app.preferences_lock.lock().await;
    let current = app.database.load_preferences().await?;
    let preferences = current.patched(&patch)?;
    if preferences != current {
        app.database.save_preferences(&preferences).await?;
        if preferences.supervision != current.supervision {
            app.supervision
                .set_preferences(preferences.supervision.clone());
        }
        if preferences.terminal.scrollback_lines != current.terminal.scrollback_lines {
            app.supervisor
                .set_scrollback(preferences.terminal.scrollback_lines as usize);
        }
        let _ = app.events.send(Event::PreferencesChanged {
            preferences: Box::new(preferences.clone()),
        });
    }
    Ok(Json(preferences))
}

pub async fn list_layouts(State(app): State<Arc<App>>) -> ApiResult<Vec<SavedLayout>> {
    Ok(Json(app.database.list_layouts().await?))
}

pub async fn get_layout(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<SavedLayout> {
    Ok(Json(load_layout(&app, &id).await?))
}

async fn load_layout(app: &App, id: &str) -> Result<SavedLayout, ApiError> {
    app.database
        .get_layout(parse_id(id)?)
        .await?
        .ok_or_else(|| ApiError::not_found("layout"))
}

async fn check_name_free(app: &App, name: &str, own: Option<Uuid>) -> Result<(), ApiError> {
    match app.database.find_layout_by_name(name).await? {
        Some(existing) if Some(existing.id) != own => Err(ApiError::conflict(
            "layout_exists",
            format!(
                "a layout named \u{201c}{}\u{201d} already exists",
                existing.name
            ),
        )),
        _ => Ok(()),
    }
}

#[derive(Deserialize)]
pub struct NewLayout {
    name: String,
    layout: Layout,
}

pub async fn create_layout(
    State(app): State<Arc<App>>,
    ApiJson(body): ApiJson<NewLayout>,
) -> Result<(StatusCode, Json<SavedLayout>), ApiError> {
    let name = validate::display_name("name", &body.name)?;
    body.layout.validate()?;
    if app.database.count_layouts().await? >= MAX_SAVED_LAYOUTS {
        return Err(ApiError::unprocessable(
            "too_many_layouts",
            format!("at most {MAX_SAVED_LAYOUTS} layouts can be saved; delete one first"),
        ));
    }
    check_name_free(&app, &name, None).await?;
    let now = now_ms();
    let layout = SavedLayout {
        id: Uuid::new_v4(),
        name,
        layout: body.layout,
        created_at: now,
        updated_at: now,
    };
    app.database.save_layout(&layout).await?;
    let _ = app.events.send(Event::LayoutsChanged);
    Ok((StatusCode::CREATED, Json(layout)))
}

#[derive(Deserialize)]
pub struct LayoutPatch {
    name: Option<String>,
    layout: Option<Layout>,
}

pub async fn update_layout(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<LayoutPatch>,
) -> ApiResult<SavedLayout> {
    let mut saved = load_layout(&app, &id).await?;
    if let Some(name) = body.name {
        let name = validate::display_name("name", &name)?;
        check_name_free(&app, &name, Some(saved.id)).await?;
        saved.name = name;
    }
    if let Some(layout) = body.layout {
        layout.validate()?;
        saved.layout = layout;
    }
    saved.updated_at = now_ms();
    app.database.save_layout(&saved).await?;
    let _ = app.events.send(Event::LayoutsChanged);
    Ok(Json(saved))
}

pub async fn delete_layout(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> Result<StatusCode, ApiError> {
    if !app.database.delete_layout(parse_id(&id)?).await? {
        return Err(ApiError::not_found("layout"));
    }
    let _ = app.events.send(Event::LayoutsChanged);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct Order {
    ids: Vec<Uuid>,
}

const MAX_ORDER: usize = 10_000;

pub async fn reorder_projects(
    State(app): State<Arc<App>>,
    ApiJson(body): ApiJson<Order>,
) -> Result<StatusCode, ApiError> {
    if body.ids.len() > MAX_ORDER {
        return Err(ApiError::unprocessable(
            "invalid_input",
            "too many projects",
        ));
    }
    app.database.reorder_projects(&body.ids).await?;
    let _ = app.events.send(Event::ProjectsChanged);
    Ok(StatusCode::NO_CONTENT)
}

pub async fn reorder_sessions(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<Order>,
) -> ApiResult<Vec<SessionView>> {
    let project = parse_id(&id)?;
    if app.database.get_project(project).await?.is_none() {
        return Err(ApiError::not_found("project"));
    }
    if body.ids.len() > MAX_ORDER {
        return Err(ApiError::unprocessable(
            "invalid_input",
            "too many sessions",
        ));
    }
    let sessions = app.database.reorder_sessions(project, &body.ids).await?;
    let views: Vec<SessionView> = sessions
        .into_iter()
        .map(|session| app.sessions.view(session))
        .collect();
    for view in &views {
        let _ = app.events.send(Event::SessionUpdated {
            session: Box::new(view.clone()),
        });
    }
    Ok(Json(views))
}
