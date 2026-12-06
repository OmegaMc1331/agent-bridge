use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::StatusCode;
use bridge_core::model::{
    GitOperation, OperationKind, Project, Repository, RepositoryId, Worktree, WorktreeId,
    WorktreeOrigin, now_ms,
};
use bridge_git::{
    Commit, EntryKind, FileChange, FileContent, Git, HistoryPage, MAX_PAGE, Operation, Patch,
    PatchLimits, Priority, RefKind, Reference, ReferenceList, Scope, WorktreeList,
    operations_in_progress, read_worktree_file,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::OwnedMutexGuard;
use uuid::Uuid;

use super::operations::{
    self, CreateBody, Plan, RemovalCheck, RemoveBody, SwitchBody, plan_creation, removal_check,
};
use super::reads::{Freshness, ReadKey, Shared};
use super::{
    WorktreeView, WorktreesView, announce, display_name, git_for_worktrees, home_of,
    repository_cwd, resolve_project, text, worktree_unavailable, worktree_view, worktrees_view,
};
use crate::App;
use crate::api::parse_id;
use crate::error::{ApiError, ApiJson};
use crate::views::Event;

type ApiResult<T> = Result<Json<T>, ApiError>;

const STATUS_FRESH: Duration = Duration::from_secs(1);
pub const SHARED_FRESH: Freshness = Freshness::Recent(STATUS_FRESH);
const HISTORY_KEEP: Freshness = Freshness::Recent(Duration::from_secs(30));
const MAX_CHANGES: usize = 20_000;
const MAX_UNTRACKED_BYTES: usize = 2 << 20;
const PATCH_LIMITS: PatchLimits = PatchLimits {
    bytes: 2 << 20,
    lines: 20_000,
};
const MAX_COMPARE_COMMITS: usize = 200;

async fn load_project(app: &App, id: &str) -> Result<Project, ApiError> {
    app.database
        .get_project(parse_id(id)?)
        .await?
        .ok_or_else(|| ApiError::not_found("project"))
}

async fn load_worktree(app: &App, id: &str) -> Result<Worktree, ApiError> {
    app.database
        .get_worktree(parse_id(id)?)
        .await?
        .ok_or_else(|| ApiError::not_found("working tree"))
}

async fn load_repository(app: &App, id: &str) -> Result<Repository, ApiError> {
    app.database
        .get_repository(parse_id(id)?)
        .await?
        .ok_or_else(|| ApiError::not_found("repository"))
}

fn available_path(worktree: &Worktree) -> Result<PathBuf, ApiError> {
    let path = PathBuf::from(&worktree.path);
    if path.is_dir() {
        Ok(path)
    } else {
        Err(worktree_unavailable(&worktree.path))
    }
}

pub async fn list_worktrees(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<WorktreesView> {
    let project = load_project(&app, &id).await?;
    Ok(Json(worktrees_view(&app, &project).await?))
}

async fn single_view(app: &App, worktree: Worktree) -> Result<WorktreeView, ApiError> {
    let project = app
        .database
        .get_project(worktree.project_id)
        .await?
        .ok_or_else(|| ApiError::not_found("project"))?;
    let list = match (app.git.as_ref(), Path::new(&worktree.path).is_dir()) {
        (Some(git), true) => git.worktrees(Path::new(&worktree.path)).await.ok(),
        (Some(git), false) => {
            let repository = app.database.get_repository(worktree.repository_id).await?;
            match repository {
                Some(repository) => git
                    .worktrees(&repository_cwd(app, &repository).await?)
                    .await
                    .ok(),
                None => None,
            }
        }
        (None, _) => None,
    };
    let sessions = app.database.list_sessions().await?;
    let tracked = app.database.project_worktrees(project.id).await?;
    Ok(worktree_view(app, &project, worktree, list.as_ref(), &sessions, &tracked).await)
}

pub async fn get_worktree(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<WorktreeView> {
    let worktree = load_worktree(&app, &id).await?;
    Ok(Json(single_view(&app, worktree).await?))
}

pub async fn plan_worktree(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<CreateBody>,
) -> ApiResult<Plan> {
    let project = load_project(&app, &id).await?;
    let (plan, ..) = plan_creation(&app, &project, &body).await?;
    Ok(Json(plan))
}

fn accepted(operation: GitOperation, fresh: bool) -> (StatusCode, Json<GitOperation>) {
    (
        if fresh {
            StatusCode::ACCEPTED
        } else {
            StatusCode::OK
        },
        Json(operation),
    )
}

pub async fn create_worktree(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<CreateBody>,
) -> Result<(StatusCode, Json<GitOperation>), ApiError> {
    let project = load_project(&app, &id).await?;
    let operation_id = body.operation_id.unwrap_or_else(Uuid::new_v4);
    if let Some(existing) =
        operations::existing(&app, operation_id, OperationKind::CreateWorktree).await?
    {
        return Ok(accepted(existing, false));
    }
    let (plan, repository, ..) = plan_creation(&app, &project, &body).await?;
    let operation = operations::begin(
        &app,
        operation_id,
        OperationKind::CreateWorktree,
        project.id,
        repository.id,
        None,
        serde_json::to_value(&plan).map_err(ApiError::internal)?,
    )
    .await?;
    let task = Arc::clone(&app);
    operations::spawn(Arc::clone(&app), operation.clone(), async move {
        operations::create_worktree(&task, project, body, plan, repository).await
    });
    Ok(accepted(operation, true))
}

#[derive(Deserialize)]
pub struct ImportBody {
    path: String,
}

pub async fn import_worktree(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<ImportBody>,
) -> Result<(StatusCode, Json<WorktreeView>), ApiError> {
    let git = git_for_worktrees(&app)?;
    let project = load_project(&app, &id).await?;
    let resolved = resolve_project(&app, &project).await?;
    let _repository = app.repos.lock_repository(resolved.repository.id).await?;
    let requested = PathBuf::from(body.path.trim());
    let canonical = dunce::canonicalize(&requested)
        .map_err(|_| worktree_unavailable(&requested.to_string_lossy()))?;
    let list = git.worktrees(&resolved.location.worktree).await?;
    let entry = list.find(&canonical).ok_or_else(|| {
        ApiError::unprocessable(
            "not_a_worktree",
            format!(
                "{} is not a working tree of this repository",
                canonical.display()
            ),
        )
    })?;
    let location = git.location(&entry.path).await?;
    if location.common_dir != resolved.location.common_dir {
        return Err(ApiError::unprocessable(
            "not_a_worktree",
            "this folder belongs to another repository",
        ));
    }
    let path = text(&entry.path)?;
    if let Some(existing) = app.database.find_worktree_by_path(&path).await? {
        return Err(ApiError::conflict(
            "worktree_tracked",
            if existing.project_id == project.id {
                "this working tree is already part of the project".to_owned()
            } else {
                "this working tree is already tracked by another project".to_owned()
            },
        ));
    }
    let now = now_ms();
    let worktree = Worktree {
        id: Uuid::new_v4(),
        repository_id: resolved.repository.id,
        project_id: project.id,
        name: display_name(&entry.path),
        path,
        admin_dir: text(&location.git_dir)?,
        origin: WorktreeOrigin::Imported,
        created_at: now,
        updated_at: now,
    };
    app.database.insert_worktree(&worktree).await?;
    tracing::info!(project = %project.id, worktree = %worktree.id, "working tree imported");
    announce(
        &app,
        Event::WorktreeCreated {
            worktree_id: worktree.id,
            project_id: project.id,
            repository_id: resolved.repository.id,
        },
    );
    Ok((
        StatusCode::CREATED,
        Json(single_view(&app, worktree).await?),
    ))
}

pub async fn get_removal(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<RemovalCheck> {
    let worktree = load_worktree(&app, &id).await?;
    Ok(Json(removal_check(&app, &worktree).await?))
}

pub async fn remove_worktree(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<RemoveBody>,
) -> Result<(StatusCode, Json<GitOperation>), ApiError> {
    git_for_worktrees(&app)?;
    let worktree = load_worktree(&app, &id).await?;
    let operation_id = body.operation_id.unwrap_or_else(Uuid::new_v4);
    if let Some(existing) =
        operations::existing(&app, operation_id, OperationKind::RemoveWorktree).await?
    {
        return Ok(accepted(existing, false));
    }
    if worktree.origin != WorktreeOrigin::Managed {
        return Err(ApiError::conflict(
            "not_managed",
            "Agent Bridge only deletes working trees it created; forget this one instead",
        ));
    }
    let operation = operations::begin(
        &app,
        operation_id,
        OperationKind::RemoveWorktree,
        worktree.project_id,
        worktree.repository_id,
        Some(worktree.id),
        json!({ "path": body.path, "head": body.head }),
    )
    .await?;
    let task = Arc::clone(&app);
    let target = worktree.id;
    operations::spawn(Arc::clone(&app), operation.clone(), async move {
        operations::remove_worktree(&task, target, body).await
    });
    Ok(accepted(operation, true))
}

pub async fn forget_worktree(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> Result<StatusCode, ApiError> {
    let worktree = load_worktree(&app, &id).await?;
    let _guard = app.repos.lock_worktree(worktree.id).await?;
    let check = removal_check(&app, &worktree).await?;
    if !check.forgettable {
        return Err(ApiError::conflict(
            "forget_refused",
            if check
                .blockers
                .iter()
                .any(|blocker| blocker.code == "active_sessions")
            {
                "sessions are running in this working tree; stop them first"
            } else if check
                .blockers
                .iter()
                .any(|blocker| blocker.code == "project_folder")
            {
                "this working tree is the project's own folder"
            } else {
                "only imported or missing working trees can be forgotten; delete managed ones instead"
            },
        ));
    }
    app.database.delete_worktree(worktree.id).await?;
    app.repos.forget_worktree(worktree.id);
    tracing::info!(worktree = %worktree.id, "working tree forgotten; its files were left untouched");
    announce(
        &app,
        Event::WorktreeRemoved {
            worktree_id: worktree.id,
            project_id: worktree.project_id,
            repository_id: worktree.repository_id,
            name: Some(worktree.name.clone()),
        },
    );
    Ok(StatusCode::NO_CONTENT)
}

pub async fn switch_branch(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<SwitchBody>,
) -> Result<(StatusCode, Json<GitOperation>), ApiError> {
    git_for_worktrees(&app)?;
    let worktree = load_worktree(&app, &id).await?;
    let operation_id = body.operation_id.unwrap_or_else(Uuid::new_v4);
    if let Some(existing) =
        operations::existing(&app, operation_id, OperationKind::SwitchBranch).await?
    {
        return Ok(accepted(existing, false));
    }
    let branch = body.branch.trim().to_owned();
    bridge_git::validate_branch_name(&branch)?;
    let operation = operations::begin(
        &app,
        operation_id,
        OperationKind::SwitchBranch,
        worktree.project_id,
        worktree.repository_id,
        Some(worktree.id),
        json!({ "branch": branch }),
    )
    .await?;
    let task = Arc::clone(&app);
    let target = worktree.id;
    operations::spawn(Arc::clone(&app), operation.clone(), async move {
        operations::switch_branch(&task, target, branch).await
    });
    Ok(accepted(operation, true))
}

#[derive(Deserialize)]
pub struct RelocateBody {
    path: String,
}

pub async fn relocate_worktree(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<RelocateBody>,
) -> ApiResult<WorktreeView> {
    let git = git_for_worktrees(&app)?;
    let worktree = load_worktree(&app, &id).await?;
    let _guard = app.repos.lock_worktree(worktree.id).await?;
    if Path::new(&worktree.path).is_dir() {
        return Err(ApiError::conflict(
            "worktree_available",
            "the working tree is still at its recorded location",
        ));
    }
    let requested = PathBuf::from(body.path.trim());
    let canonical = dunce::canonicalize(&requested)
        .map_err(|_| worktree_unavailable(&requested.to_string_lossy()))?;
    let location = git.location(&canonical).await?;
    let repository = app
        .database
        .get_repository(worktree.repository_id)
        .await?
        .ok_or_else(|| ApiError::not_found("repository"))?;
    if location.common_dir != Path::new(&repository.common_dir)
        || !bridge_git::same_directory(&location.git_dir, Path::new(&worktree.admin_dir))
    {
        return Err(ApiError::unprocessable(
            "not_the_same_worktree",
            "this folder is not the working tree that was moved; Agent Bridge only follows a working tree Git still knows under the same name",
        ));
    }
    let path = text(&location.worktree)?;
    app.database
        .relocate_worktree(worktree.id, &path, &text(&location.git_dir)?)
        .await?;
    app.repos.forget_worktree(worktree.id);
    tracing::info!(worktree = %worktree.id, "working tree location updated");
    announce(
        &app,
        Event::WorktreeUpdated {
            worktree_id: worktree.id,
            project_id: worktree.project_id,
            repository_id: worktree.repository_id,
        },
    );
    let worktree = load_worktree(&app, &id).await?;
    Ok(Json(single_view(&app, worktree).await?))
}

#[derive(Debug, Clone, Serialize)]
pub struct ChangeView {
    pub path: String,
    pub original_path: Option<String>,
    pub kind: EntryKind,
    pub index: char,
    pub worktree: char,
    pub staged: bool,
    pub unstaged: bool,
    pub submodule: bool,
    pub added: Option<u64>,
    pub deleted: Option<u64>,
    pub binary: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatusView {
    pub worktree_id: WorktreeId,
    pub oid: Option<String>,
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    pub detached: bool,
    pub entries: Vec<ChangeView>,
    pub staged: usize,
    pub unstaged: usize,
    pub untracked: usize,
    pub conflicted: usize,
    pub truncated: bool,
    pub unreadable: usize,
    pub operations: Vec<Operation>,
    pub checked_at: i64,
}

fn add_counts(
    totals: &mut HashMap<String, (Option<u64>, Option<u64>, bool)>,
    changes: Vec<FileChange>,
) {
    for change in changes {
        let entry = totals
            .entry(change.path)
            .or_insert((Some(0), Some(0), false));
        entry.0 = entry.0.zip(change.added).map(|(left, right)| left + right);
        entry.1 = entry
            .1
            .zip(change.deleted)
            .map(|(left, right)| left + right);
        entry.2 |= change.binary;
    }
}

async fn compute_status(git: &Git, worktree: &Worktree) -> Result<StatusView, ApiError> {
    let path = available_path(worktree)?;
    let (status, staged, unstaged) = tokio::join!(
        git.status(&path, Scope::Changes),
        git.numstat(&path, true),
        git.numstat(&path, false)
    );
    let status = status?;
    let mut totals = HashMap::new();
    add_counts(&mut totals, staged.unwrap_or_default());
    add_counts(&mut totals, unstaged.unwrap_or_default());
    let truncated = status.truncated || status.entries.len() > MAX_CHANGES;
    let entries = status
        .entries
        .iter()
        .take(MAX_CHANGES)
        .map(|entry| {
            let counts = totals.get(&entry.path);
            ChangeView {
                path: entry.path.clone(),
                original_path: entry.original_path.clone(),
                kind: entry.kind,
                index: entry.index,
                worktree: entry.worktree,
                staged: entry.staged(),
                unstaged: entry.unstaged(),
                submodule: entry.submodule,
                added: counts.and_then(|counts| counts.0),
                deleted: counts.and_then(|counts| counts.1),
                binary: counts.is_some_and(|counts| counts.2),
            }
        })
        .collect();
    Ok(StatusView {
        worktree_id: worktree.id,
        oid: status.oid.clone(),
        branch: status.branch.clone(),
        upstream: status.upstream.clone(),
        ahead: status.ahead,
        behind: status.behind,
        detached: status.detached(),
        entries,
        staged: status.staged(),
        unstaged: status.unstaged(),
        untracked: status.untracked(),
        conflicted: status.conflicted(),
        truncated,
        unreadable: status.unreadable,
        operations: operations_in_progress(Path::new(&worktree.admin_dir)),
        checked_at: now_ms(),
    })
}

fn weigh_status(view: &StatusView) -> usize {
    512 + view
        .entries
        .iter()
        .map(|entry| 128 + entry.path.len() + entry.original_path.as_ref().map_or(0, String::len))
        .sum::<usize>()
}

fn weigh_patch(patch: &Patch) -> usize {
    256 + patch.text.len()
}

fn weigh_history(page: &HistoryPage) -> usize {
    256 + page
        .commits
        .iter()
        .map(|commit| {
            256 + commit.subject.len()
                + commit.body.len()
                + commit.author_name.len()
                + commit.author_email.len()
                + commit.committer_name.len()
        })
        .sum::<usize>()
}

fn weigh_references(references: &(WorktreeList, ReferenceList)) -> usize {
    512 + references.1.references.len() * 256 + references.0.entries.len() * 256
}

fn weigh_flag(_: &bool) -> usize {
    64
}

pub fn read_priority(background: bool) -> Priority {
    if background {
        Priority::Background
    } else {
        Priority::Interactive
    }
}

pub async fn shared_status(
    app: &Arc<App>,
    worktree: &Worktree,
    freshness: Freshness,
    priority: Priority,
) -> Result<Shared<StatusView>, ApiError> {
    let git = git_for_worktrees(app)?.with_priority(priority);
    let owned = worktree.clone();
    let recorder = Arc::clone(app);
    app.repos
        .reads
        .read(
            ReadKey::Status(worktree.id),
            freshness,
            weigh_status,
            move || async move {
                let started = std::time::Instant::now();
                let view = compute_status(&git, &owned).await;
                recorder
                    .repos
                    .record_status(owned.id, started.elapsed(), view.is_ok());
                view
            },
        )
        .await
}

async fn shared_references(
    app: &Arc<App>,
    repository: RepositoryId,
    cwd: PathBuf,
    priority: Priority,
) -> Result<Shared<(WorktreeList, ReferenceList)>, ApiError> {
    let git = git_for_worktrees(app)?.with_priority(priority);
    app.repos
        .reads
        .read(
            ReadKey::References(repository),
            SHARED_FRESH,
            weigh_references,
            move || async move {
                let list = git.worktrees(&cwd).await?;
                let references = git.references(&cwd, Some(&list)).await?;
                Ok((list, references))
            },
        )
        .await
}

#[derive(Deserialize)]
pub struct StatusQuery {
    #[serde(default)]
    refresh: bool,
    #[serde(default)]
    background: bool,
}

pub async fn worktree_status(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    Query(query): Query<StatusQuery>,
) -> ApiResult<StatusView> {
    let worktree = load_worktree(&app, &id).await?;
    if let Some(repository) = app.database.get_repository(worktree.repository_id).await? {
        app.repos.watch(&worktree, &repository.common_dir);
    }
    let freshness = if query.refresh {
        Freshness::Fresh
    } else {
        SHARED_FRESH
    };
    let shared = shared_status(&app, &worktree, freshness, read_priority(query.background)).await?;
    Ok(Json(StatusView::clone(&shared.value)))
}

#[derive(Deserialize)]
pub struct DiffQuery {
    path: String,
    original: Option<String>,
    #[serde(default)]
    staged: bool,
    #[serde(default)]
    untracked: bool,
    #[serde(default)]
    background: bool,
}

#[derive(Debug, Serialize)]
pub struct DiffView {
    pub path: String,
    pub staged: bool,
    pub untracked: bool,
    pub patch: Option<Patch>,
    pub file: Option<FileContent>,
}

pub async fn worktree_diff(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    Query(query): Query<DiffQuery>,
) -> ApiResult<DiffView> {
    let git = git_for_worktrees(&app)?;
    let worktree = load_worktree(&app, &id).await?;
    let root = available_path(&worktree)?;
    if query.path.is_empty() || query.path.chars().any(char::is_control) {
        return Err(ApiError::bad_request("invalid_path", "choose a file"));
    }
    if query.untracked {
        let relative = query.path.clone();
        let file = tokio::task::spawn_blocking(move || {
            read_worktree_file(&root, &relative, MAX_UNTRACKED_BYTES)
        })
        .await
        .map_err(ApiError::internal)??;
        return Ok(Json(DiffView {
            path: query.path,
            staged: false,
            untracked: true,
            patch: None,
            file: Some(file),
        }));
    }
    let mut paths: Vec<&str> = Vec::new();
    if let Some(original) = query
        .original
        .as_deref()
        .filter(|original| !original.is_empty())
    {
        paths.push(original);
    }
    paths.push(&query.path);
    let paths: Vec<String> = paths.into_iter().map(str::to_owned).collect();
    let git = git.with_priority(read_priority(query.background));
    let staged = query.staged;
    let key = ReadKey::Diff {
        worktree: worktree.id,
        staged,
        paths: paths.clone(),
    };
    let patch = app
        .repos
        .reads
        .read(key, SHARED_FRESH, weigh_patch, move || async move {
            let paths: Vec<&str> = paths.iter().map(String::as_str).collect();
            Ok(git
                .worktree_patch(&root, staged, &paths, PATCH_LIMITS)
                .await?)
        })
        .await?;
    Ok(Json(DiffView {
        path: query.path.clone(),
        staged: query.staged,
        untracked: false,
        patch: Some(Patch::clone(&patch.value)),
        file: None,
    }))
}

#[derive(Debug, Clone, Serialize)]
pub struct RefLabel {
    pub name: String,
    pub kind: RefKind,
}

#[derive(Debug, Serialize)]
pub struct HistoryView {
    pub head: Option<String>,
    pub branch: Option<String>,
    pub start: Option<String>,
    pub commits: Vec<Commit>,
    pub more: bool,
    pub shallow: bool,
    pub refs: HashMap<String, Vec<RefLabel>>,
    pub checked_at: i64,
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    start: Option<String>,
    #[serde(default)]
    skip: usize,
    limit: Option<usize>,
    #[serde(default)]
    background: bool,
}

fn labels(references: &[Reference], commits: &[Commit]) -> HashMap<String, Vec<RefLabel>> {
    let mut labels: HashMap<String, Vec<RefLabel>> = HashMap::new();
    for reference in references {
        if commits.iter().any(|commit| commit.oid == reference.oid) {
            labels
                .entry(reference.oid.clone())
                .or_default()
                .push(RefLabel {
                    name: reference.short.clone(),
                    kind: reference.kind,
                });
        }
    }
    labels
}

pub async fn worktree_history(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    Query(query): Query<HistoryQuery>,
) -> ApiResult<HistoryView> {
    let priority = read_priority(query.background);
    let git = git_for_worktrees(&app)?.with_priority(priority);
    let worktree = load_worktree(&app, &id).await?;
    let root = available_path(&worktree)?;
    let limit = query.limit.unwrap_or(50).clamp(1, MAX_PAGE);
    let status = shared_status(&app, &worktree, SHARED_FRESH, priority)
        .await
        .ok();
    let branch = status
        .as_ref()
        .and_then(|status| status.value.branch.clone());
    let head = match &status {
        Some(status) => status.value.oid.clone(),
        None => match git.resolve_commit(&root, "HEAD").await {
            Ok(oid) => Some(oid),
            Err(bridge_git::GitError::UnknownReference(_)) => None,
            Err(error) => return Err(error.into()),
        },
    };
    let start = match query
        .start
        .as_deref()
        .map(str::trim)
        .filter(|start| !start.is_empty())
    {
        Some(start) => Some(git.resolve_commit(&root, start).await?),
        None => head.clone(),
    };
    let shallow = {
        let git = git.clone();
        let root = root.clone();
        app.repos.reads.read(
            ReadKey::Shallow(worktree.repository_id),
            SHARED_FRESH,
            weigh_flag,
            move || async move { Ok(git.is_shallow(&root).await?) },
        )
    };
    let Some(start) = start else {
        return Ok(Json(HistoryView {
            head,
            branch,
            start: None,
            commits: Vec::new(),
            more: false,
            shallow: shallow.await.is_ok_and(|shallow| *shallow.value),
            refs: HashMap::new(),
            checked_at: now_ms(),
        }));
    };
    let page = {
        let git = git.clone();
        let root = root.clone();
        let start = start.clone();
        let skip = query.skip;
        app.repos.reads.read(
            ReadKey::History {
                repository: worktree.repository_id,
                start: start.clone(),
                skip,
                limit,
            },
            HISTORY_KEEP,
            weigh_history,
            move || async move { Ok(git.history(&root, &start, skip, limit).await?) },
        )
    };
    let references = shared_references(&app, worktree.repository_id, root.clone(), priority);
    let (page, references, shallow) = tokio::join!(page, references, shallow);
    let page = page?;
    let references = references
        .map(|shared| shared.value.1.references.clone())
        .unwrap_or_default();
    Ok(Json(HistoryView {
        refs: labels(&references, &page.value.commits),
        head,
        branch,
        start: Some(start),
        commits: page.value.commits.clone(),
        more: page.value.more,
        shallow: shallow.is_ok_and(|shallow| *shallow.value),
        checked_at: page.observed_at,
    }))
}

#[derive(Debug, Serialize)]
pub struct BranchView {
    #[serde(flatten)]
    pub reference: Reference,
    pub worktree_id: Option<WorktreeId>,
}

#[derive(Debug, Serialize)]
pub struct BranchesView {
    pub repository_id: RepositoryId,
    pub references: Vec<BranchView>,
    pub truncated: bool,
    pub checked_at: i64,
}

#[derive(Deserialize)]
pub struct BranchesQuery {
    #[serde(default)]
    background: bool,
}

pub async fn list_branches(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    Query(query): Query<BranchesQuery>,
) -> ApiResult<BranchesView> {
    git_for_worktrees(&app)?;
    let repository = load_repository(&app, &id).await?;
    let cwd = repository_cwd(&app, &repository).await?;
    let shared =
        shared_references(&app, repository.id, cwd, read_priority(query.background)).await?;
    let references = &shared.value.1;
    let tracked = app.database.repository_worktrees(repository.id).await?;
    Ok(Json(BranchesView {
        repository_id: repository.id,
        truncated: references.truncated,
        checked_at: shared.observed_at,
        references: references
            .references
            .iter()
            .cloned()
            .map(|reference| BranchView {
                worktree_id: reference.worktree.as_deref().and_then(|path| {
                    tracked
                        .iter()
                        .find(|worktree| worktree.path == path)
                        .map(|worktree| worktree.id)
                }),
                reference,
            })
            .collect(),
    }))
}

#[derive(Deserialize)]
pub struct BranchBody {
    name: String,
    start: String,
}

pub async fn create_branch(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    ApiJson(body): ApiJson<BranchBody>,
) -> Result<(StatusCode, Json<serde_json::Value>), ApiError> {
    let git = git_for_worktrees(&app)?;
    let repository = load_repository(&app, &id).await?;
    let _guard = app.repos.lock_repository(repository.id).await?;
    let cwd = repository_cwd(&app, &repository).await?;
    let name = body.name.trim();
    git.check_branch_name(name).await?;
    let start = git.resolve_commit(&cwd, body.start.trim()).await?;
    git.create_branch(&cwd, name, &start).await?;
    tracing::info!(repository = %repository.id, "branch created");
    announce(
        &app,
        Event::RepositoryUpdated {
            repository_id: repository.id,
        },
    );
    Ok((
        StatusCode::CREATED,
        Json(json!({ "name": name, "oid": start })),
    ))
}

#[derive(Deserialize)]
pub struct CommitQuery {
    path: Option<String>,
    #[serde(default)]
    patch: bool,
}

#[derive(Debug, Serialize)]
pub struct CommitView {
    pub commit: Commit,
    pub base: String,
    pub files: Vec<FileChange>,
    pub truncated: bool,
    pub patch: Option<Patch>,
}

pub async fn commit_details(
    State(app): State<Arc<App>>,
    UrlPath((id, revision)): UrlPath<(String, String)>,
    Query(query): Query<CommitQuery>,
) -> ApiResult<CommitView> {
    let git = git_for_worktrees(&app)?;
    let repository = load_repository(&app, &id).await?;
    let cwd = repository_cwd(&app, &repository).await?;
    let oid = git.resolve_commit(&cwd, &revision).await?;
    let commit = git.commit(&cwd, &oid).await?;
    let base = match commit.parents.first() {
        Some(parent) => parent.clone(),
        None => git.empty_tree(&cwd).await?,
    };
    let (files, truncated) = git.tree_changes(&cwd, &base, &oid).await?;
    let patch = match query.path.as_deref().filter(|path| !path.is_empty()) {
        Some(path) => Some(
            git.tree_patch(&cwd, &base, &oid, &[path], PATCH_LIMITS)
                .await?,
        ),
        None if query.patch => Some(git.tree_patch(&cwd, &base, &oid, &[], PATCH_LIMITS).await?),
        None => None,
    };
    Ok(Json(CommitView {
        commit,
        base,
        files,
        truncated,
        patch,
    }))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum CompareMode {
    #[default]
    MergeBase,
    Direct,
}

#[derive(Deserialize)]
pub struct CompareQuery {
    base: String,
    head: String,
    #[serde(default)]
    mode: CompareMode,
    path: Option<String>,
    #[serde(default)]
    patch: bool,
}

#[derive(Debug, Serialize)]
pub struct CompareView {
    pub mode: CompareMode,
    pub base: String,
    pub head: String,
    pub base_oid: String,
    pub head_oid: String,
    pub merge_base: Option<String>,
    pub ahead: u64,
    pub behind: u64,
    pub head_only: Vec<Commit>,
    pub head_only_more: bool,
    pub base_only: Vec<Commit>,
    pub base_only_more: bool,
    pub files: Vec<FileChange>,
    pub truncated: bool,
    pub patch: Option<Patch>,
}

pub async fn compare(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
    Query(query): Query<CompareQuery>,
) -> ApiResult<CompareView> {
    let git = git_for_worktrees(&app)?;
    let repository = load_repository(&app, &id).await?;
    let cwd = repository_cwd(&app, &repository).await?;
    let base_oid = git.resolve_commit(&cwd, query.base.trim()).await?;
    let head_oid = git.resolve_commit(&cwd, query.head.trim()).await?;
    let merge_base = git.merge_base(&cwd, &base_oid, &head_oid).await?;
    let from = match (query.mode, &merge_base) {
        (CompareMode::Direct, _) => base_oid.clone(),
        (CompareMode::MergeBase, Some(merge_base)) => merge_base.clone(),
        (CompareMode::MergeBase, None) => {
            return Err(ApiError::unprocessable(
                "no_common_history",
                "these references share no history; compare their trees directly instead",
            ));
        }
    };
    let (counts, head_only, base_only, changes) = tokio::join!(
        git.ahead_behind(&cwd, &base_oid, &head_oid),
        git.commits_between(&cwd, &head_oid, &base_oid, MAX_COMPARE_COMMITS),
        git.commits_between(&cwd, &base_oid, &head_oid, MAX_COMPARE_COMMITS),
        git.tree_changes(&cwd, &from, &head_oid)
    );
    let (ahead, behind) = counts?;
    let (head_only, base_only) = (head_only?, base_only?);
    let (files, truncated) = changes?;
    let patch = match query.path.as_deref().filter(|path| !path.is_empty()) {
        Some(path) => Some(
            git.tree_patch(&cwd, &from, &head_oid, &[path], PATCH_LIMITS)
                .await?,
        ),
        None if query.patch => Some(
            git.tree_patch(&cwd, &from, &head_oid, &[], PATCH_LIMITS)
                .await?,
        ),
        None => None,
    };
    Ok(Json(CompareView {
        mode: query.mode,
        base: query.base,
        head: query.head,
        base_oid,
        head_oid,
        merge_base,
        ahead,
        behind,
        head_only: head_only.commits,
        head_only_more: head_only.more,
        base_only: base_only.commits,
        base_only_more: base_only.more,
        files,
        truncated,
        patch,
    }))
}

pub async fn get_operation(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<String>,
) -> ApiResult<GitOperation> {
    app.database
        .get_operation(parse_id(&id)?)
        .await?
        .map(Json)
        .ok_or_else(|| ApiError::not_found("operation"))
}

pub struct Placement {
    pub cwd: String,
    pub repository_id: Option<RepositoryId>,
    pub worktree_id: Option<WorktreeId>,
    pub _guard: Option<OwnedMutexGuard<()>>,
}

pub async fn placement(
    app: &App,
    project: &Project,
    worktree_id: Option<WorktreeId>,
) -> Result<Placement, ApiError> {
    let Some(worktree_id) = worktree_id else {
        let tracked = match project.repository_id {
            Some(_) => app.database.project_worktrees(project.id).await?,
            None => Vec::new(),
        };
        let home = match home_of(project, &tracked) {
            Some(home) => Some(home.clone()),
            None => match project.repository_id {
                Some(_) => app
                    .database
                    .list_worktrees()
                    .await?
                    .into_iter()
                    .filter(|worktree| Path::new(&project.path).starts_with(&worktree.path))
                    .max_by_key(|worktree| worktree.path.len()),
                None => None,
            },
        };
        return Ok(Placement {
            cwd: project.path.clone(),
            repository_id: home.as_ref().map(|home| home.repository_id),
            worktree_id: home.as_ref().map(|home| home.id),
            _guard: None,
        });
    };
    let guard = app.repos.lock_worktree(worktree_id).await?;
    let worktree = app
        .database
        .get_worktree(worktree_id)
        .await?
        .ok_or_else(|| ApiError::not_found("working tree"))?;
    let home = Path::new(&project.path).starts_with(&worktree.path);
    if worktree.project_id != project.id && !home {
        return Err(ApiError::unprocessable(
            "worktree_not_in_project",
            "this working tree belongs to another project",
        ));
    }
    available_path(&worktree)?;
    if let Some(repository) = app.database.get_repository(worktree.repository_id).await? {
        app.repos.watch(&worktree, &repository.common_dir);
    }
    Ok(Placement {
        cwd: if home {
            project.path.clone()
        } else {
            worktree.path.clone()
        },
        repository_id: Some(worktree.repository_id),
        worktree_id: Some(worktree.id),
        _guard: Some(guard),
    })
}
