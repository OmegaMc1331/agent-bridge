use std::path::{Path, PathBuf};
use std::sync::Arc;

use bridge_core::model::{
    GitOperation, OperationKind, OperationState, Project, Repository, Worktree, WorktreeId,
    WorktreeOrigin, now_ms,
};
use bridge_git::{
    CheckoutTarget, Git, GitError, Priority, Scope, WorktreeList, check_destination,
    operations_in_progress,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use super::{
    Repos, active_sessions, announce, display_name, git_for_worktrees, home_of, protected,
    repository_cwd, resolve_project, text,
};
use crate::App;
use crate::error::ApiError;
use crate::views::Event;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CreateMode {
    NewBranch,
    ExistingBranch,
    Detached,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateBody {
    pub operation_id: Option<Uuid>,
    pub mode: CreateMode,
    pub branch: Option<String>,
    pub start: Option<String>,
    pub path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Plan {
    pub path: String,
    pub default_path: bool,
    pub mode: CreateMode,
    pub branch: Option<String>,
    pub start: Option<String>,
    pub start_oid: String,
}

fn slug(text: &str) -> String {
    let mut slug = String::new();
    for character in text.chars() {
        if character.is_alphanumeric() || matches!(character, '.' | '_' | '-') {
            slug.push(character);
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_matches(['-', '.']).to_owned();
    if slug.is_empty() {
        "worktree".to_owned()
    } else {
        slug
    }
}

fn required<'a>(value: Option<&'a str>, what: &str) -> Result<&'a str, ApiError> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| ApiError::unprocessable("invalid_request", format!("{what} is required")))
}

pub async fn plan_creation(
    app: &App,
    project: &Project,
    body: &CreateBody,
) -> Result<(Plan, Repository, WorktreeList, PathBuf), ApiError> {
    let git = &git_for_worktrees(app)?.with_priority(Priority::Mutation);
    let resolved = resolve_project(app, project).await?;
    let cwd = resolved.location.worktree.clone();
    let list = git.worktrees(&cwd).await?;
    let branch = body.branch.as_deref().map(str::trim);
    let (branch, start_oid) = match body.mode {
        CreateMode::NewBranch => {
            let name = required(branch, "a branch name")?;
            git.check_branch_name(name).await?;
            if git.branch_exists(&cwd, name).await? {
                return Err(GitError::BranchExists(name.to_owned()).into());
            }
            let start = body
                .start
                .as_deref()
                .map(str::trim)
                .filter(|start| !start.is_empty())
                .unwrap_or("HEAD");
            (
                Some(name.to_owned()),
                git.resolve_commit(&cwd, start).await?,
            )
        }
        CreateMode::ExistingBranch => {
            let name = required(branch, "a branch")?;
            bridge_git::validate_branch_name(name)?;
            if !git.branch_exists(&cwd, name).await? {
                return Err(GitError::UnknownReference(name.to_owned()).into());
            }
            if let Some(holder) = list.holding_branch(name) {
                return Err(GitError::BranchInUse(format!(
                    "{name} is checked out in {}",
                    holder.path.display()
                ))
                .into());
            }
            let reference = format!("refs/heads/{name}");
            (
                Some(name.to_owned()),
                git.resolve_commit(&cwd, &reference).await?,
            )
        }
        CreateMode::Detached => {
            let start = required(
                body.start.as_deref(),
                "a commit, tag or branch to start from",
            )?;
            (None, git.resolve_commit(&cwd, start).await?)
        }
    };
    let requested = body
        .path
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty());
    let destination = match requested {
        Some(path) => PathBuf::from(path),
        None => {
            default_destination(
                app,
                &list,
                &resolved.location.worktree,
                branch.as_deref(),
                &start_oid,
            )
            .await?
        }
    };
    let checked = check_destination(
        &destination,
        &protected(app, &resolved.location.common_dir, &list),
    )?;
    if let Some(parent) = list
        .entries
        .iter()
        .find(|entry| checked.starts_with(&entry.path))
    {
        return Err(ApiError::unprocessable(
            "unsafe_destination",
            format!(
                "{} is inside the working tree {}; choose a folder outside it",
                checked.display(),
                parent.path.display()
            ),
        ));
    }
    let plan = Plan {
        path: text(&checked)?,
        default_path: requested.is_none(),
        mode: body.mode,
        branch,
        start: body.start.clone(),
        start_oid,
    };
    Ok((plan, resolved.repository, list, cwd))
}

async fn default_destination(
    app: &App,
    list: &WorktreeList,
    home: &Path,
    branch: Option<&str>,
    start_oid: &str,
) -> Result<PathBuf, ApiError> {
    let main = list.main().map_or(home, |main| main.path.as_path());
    let repository = display_name(main);
    let preferences = app.database.load_preferences().await?;
    let root = if preferences.git.worktree_root.is_empty() {
        main.parent()
            .unwrap_or(main)
            .join(format!("{repository}.worktrees"))
    } else {
        PathBuf::from(&preferences.git.worktree_root).join(&repository)
    };
    let name = branch.map_or_else(|| start_oid.chars().take(10).collect(), slug);
    let mut candidate = root.join(&name);
    let mut attempt = 2;
    while candidate.exists() {
        candidate = root.join(format!("{name}-{attempt}"));
        attempt += 1;
    }
    Ok(candidate)
}

pub async fn begin(
    app: &App,
    id: Uuid,
    kind: OperationKind,
    project_id: Uuid,
    repository_id: Uuid,
    worktree_id: Option<WorktreeId>,
    request: Value,
) -> Result<GitOperation, ApiError> {
    let operation = GitOperation {
        id,
        kind,
        project_id,
        repository_id,
        worktree_id,
        request,
        state: OperationState::Running,
        error_code: None,
        error: None,
        created_at: now_ms(),
        finished_at: None,
    };
    app.database.insert_operation(&operation).await?;
    announce(
        app,
        Event::GitOperationStarted {
            operation_id: id,
            kind,
            project_id,
            repository_id,
            worktree_id,
        },
    );
    Ok(operation)
}

pub async fn existing(
    app: &App,
    id: Uuid,
    kind: OperationKind,
) -> Result<Option<GitOperation>, ApiError> {
    match app.database.get_operation(id).await? {
        Some(operation) if operation.kind == kind => Ok(Some(operation)),
        Some(_) => Err(ApiError::conflict(
            "operation_conflict",
            "this operation id was already used for another kind of operation",
        )),
        None => Ok(None),
    }
}

async fn finish(
    app: &App,
    mut operation: GitOperation,
    result: Result<Option<WorktreeId>, ApiError>,
) {
    operation.finished_at = Some(now_ms());
    match result {
        Ok(worktree) => {
            operation.state = OperationState::Succeeded;
            operation.worktree_id = worktree.or(operation.worktree_id);
        }
        Err(error) => {
            operation.state = OperationState::Failed;
            operation.error_code = Some(error.code().to_owned());
            operation.error = Some(error.message().to_owned());
        }
    }
    if let Err(error) = app
        .database
        .retrying(
            "record the end of a Git operation",
            bridge_storage::BACKGROUND_PATIENCE,
            || app.database.finish_operation(&operation),
        )
        .await
    {
        tracing::error!(operation = %operation.id, %error, "could not record the end of a Git operation");
    }
    tracing::info!(
        operation = %operation.id,
        kind = operation.kind.as_str(),
        state = operation.state.as_str(),
        code = operation.error_code.as_deref().unwrap_or(""),
        "Git operation finished"
    );
    let event = match operation.state {
        OperationState::Succeeded => Event::GitOperationFinished {
            operation_id: operation.id,
            kind: operation.kind,
            project_id: operation.project_id,
            repository_id: operation.repository_id,
            worktree_id: operation.worktree_id,
        },
        _ => Event::GitOperationFailed {
            operation_id: operation.id,
            kind: operation.kind,
            project_id: operation.project_id,
            repository_id: operation.repository_id,
            worktree_id: operation.worktree_id,
            code: operation.error_code.clone().unwrap_or_default(),
        },
    };
    announce(app, event);
}

struct Pending<'a>(&'a Repos);

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        self.0.end_task();
    }
}

pub fn spawn<F>(app: Arc<App>, operation: GitOperation, work: F)
where
    F: Future<Output = Result<Option<WorktreeId>, ApiError>> + Send + 'static,
{
    app.repos.begin_task();
    tokio::spawn(async move {
        let _pending = Pending(&app.repos);
        let result = work.await;
        finish(&app, operation, result).await;
    });
}

pub async fn create_worktree(
    app: &App,
    project: Project,
    body: CreateBody,
    planned: Plan,
    repository: Repository,
) -> Result<Option<WorktreeId>, ApiError> {
    let git = &git_for_worktrees(app)?.with_priority(Priority::Mutation);
    let _repository = app.repos.lock_repository(repository.id).await?;
    let mut recheck = body.clone();
    recheck.path = Some(planned.path.clone());
    recheck.start = Some(planned.start_oid.clone());
    let (plan, _, _, cwd) = plan_creation(app, &project, &recheck).await?;
    let destination = PathBuf::from(&plan.path);
    let target = match (plan.mode, plan.branch.as_deref()) {
        (CreateMode::NewBranch, Some(name)) => CheckoutTarget::NewBranch {
            name,
            start: &plan.start_oid,
        },
        (CreateMode::ExistingBranch, Some(name)) => CheckoutTarget::Branch(name),
        _ => CheckoutTarget::Detached(&plan.start_oid),
    };
    tracing::info!(project = %project.id, path = %destination.display(), "creating a working tree");
    let added = git.add_worktree(&cwd, &destination, target).await;
    let adopted = adopt(app, git, &project, &repository, &cwd, &destination).await;
    match (added, adopted) {
        (Ok(()), Ok(Some(worktree))) => Ok(Some(worktree)),
        (Ok(()), Ok(None)) => Err(ApiError::internal(
            "git reported success but does not list the new working tree",
        )),
        (Ok(()), Err(error)) => Err(error),
        (Err(error), Ok(Some(worktree))) => {
            tracing::warn!(%worktree, %error, "the working tree was created but Git reported an error");
            Err(ApiError::from(error))
        }
        (Err(error), _) => Err(ApiError::from(error)),
    }
}

async fn adopt(
    app: &App,
    git: &Git,
    project: &Project,
    repository: &Repository,
    cwd: &Path,
    destination: &Path,
) -> Result<Option<WorktreeId>, ApiError> {
    let list = git.worktrees(cwd).await?;
    let canonical = dunce::canonicalize(destination).unwrap_or_else(|_| destination.to_path_buf());
    let Some(entry) = list.find(&canonical) else {
        return Ok(None);
    };
    let path = text(&entry.path)?;
    if let Some(existing) = app.database.find_worktree_by_path(&path).await? {
        return Ok(Some(existing.id));
    }
    let location = git.location(&entry.path).await?;
    let now = now_ms();
    let worktree = Worktree {
        id: Uuid::new_v4(),
        repository_id: repository.id,
        project_id: project.id,
        name: display_name(&entry.path),
        path,
        admin_dir: text(&location.git_dir)?,
        origin: WorktreeOrigin::Managed,
        created_at: now,
        updated_at: now,
    };
    app.database.insert_worktree(&worktree).await?;
    announce(
        app,
        Event::WorktreeCreated {
            worktree_id: worktree.id,
            project_id: project.id,
            repository_id: repository.id,
        },
    );
    Ok(Some(worktree.id))
}

#[derive(Debug, Clone, Serialize)]
pub struct Blocker {
    pub code: &'static str,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct RemovalCheck {
    pub worktree_id: WorktreeId,
    pub path: String,
    pub origin: WorktreeOrigin,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub allowed: bool,
    pub forgettable: bool,
    pub blockers: Vec<Blocker>,
}

fn block(blockers: &mut Vec<Blocker>, code: &'static str, message: impl Into<String>) {
    blockers.push(Blocker {
        code,
        message: message.into(),
    });
}

fn count(blockers: &mut Vec<Blocker>, code: &'static str, number: usize, what: &str) {
    if number > 0 {
        block(
            blockers,
            code,
            format!("{number} {what}{}", if number == 1 { "" } else { "s" }),
        );
    }
}

pub async fn removal_check(app: &App, worktree: &Worktree) -> Result<RemovalCheck, ApiError> {
    let git = &git_for_worktrees(app)?.with_priority(Priority::Mutation);
    let path = Path::new(&worktree.path);
    let mut blockers = Vec::new();
    let project = app.database.get_project(worktree.project_id).await?;
    let tracked = app.database.project_worktrees(worktree.project_id).await?;
    let home = project
        .as_ref()
        .and_then(|project| home_of(project, &tracked))
        .is_some_and(|home| home.id == worktree.id);
    let active = active_sessions(app, worktree).await?;
    let exists = path.is_dir();
    let cwd = repository_cwd_for(app, worktree).await?;
    let list = git.worktrees(&cwd).await;
    let entry = list.as_ref().ok().and_then(|list| list.find(path).cloned());
    let main = list
        .as_ref()
        .ok()
        .and_then(WorktreeList::main)
        .is_some_and(|main| main.path == path);
    if worktree.origin != WorktreeOrigin::Managed {
        block(
            &mut blockers,
            "not_managed",
            "Agent Bridge only deletes working trees it created; forget this one instead",
        );
    }
    if main {
        block(
            &mut blockers,
            "main_worktree",
            "this is the repository's main working tree",
        );
    }
    if home {
        block(
            &mut blockers,
            "project_folder",
            "this working tree is the project's own folder",
        );
    }
    count(&mut blockers, "active_sessions", active, "running session");
    match (&list, &entry, exists) {
        (Err(error), _, _) => block(&mut blockers, "status_unavailable", error.to_string()),
        (Ok(_), _, false) => block(&mut blockers, "missing", "the folder does not exist"),
        (Ok(_), None, true) => block(
            &mut blockers,
            "unlisted",
            "Git does not list this folder as a working tree of the repository",
        ),
        (Ok(_), Some(entry), true) => {
            if let Some(reason) = &entry.locked {
                block(
                    &mut blockers,
                    "locked",
                    if reason.is_empty() {
                        "the working tree is locked".to_owned()
                    } else {
                        format!("the working tree is locked: {reason}")
                    },
                );
            }
        }
    }
    let mut head = entry.as_ref().and_then(|entry| entry.head.clone());
    if exists && entry.is_some() {
        inspect_contents(git, worktree, &mut blockers, &mut head).await;
    }
    let forgettable = !home
        && active == 0
        && (worktree.origin == WorktreeOrigin::Imported || !exists || entry.is_none());
    Ok(RemovalCheck {
        worktree_id: worktree.id,
        path: worktree.path.clone(),
        origin: worktree.origin,
        branch: entry.as_ref().and_then(|entry| entry.branch.clone()),
        head,
        allowed: blockers.is_empty(),
        forgettable,
        blockers,
    })
}

async fn inspect_contents(
    git: &Git,
    worktree: &Worktree,
    blockers: &mut Vec<Blocker>,
    head: &mut Option<String>,
) {
    let path = Path::new(&worktree.path);
    let operations = operations_in_progress(Path::new(&worktree.admin_dir));
    if !operations.is_empty() {
        block(
            blockers,
            "operation_in_progress",
            format!(
                "a Git operation is in progress: {}",
                operations
                    .iter()
                    .map(|operation| format!("{operation:?}").to_lowercase())
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
        );
    }
    if path.join(".gitmodules").exists() {
        block(
            blockers,
            "submodules",
            "the working tree contains submodules",
        );
    }
    match git.status(path, Scope::Everything).await {
        Ok(status) => {
            if status.truncated || status.unreadable > 0 {
                block(
                    blockers,
                    "status_unavailable",
                    "the complete state of the working tree could not be read",
                );
            }
            count(
                blockers,
                "conflicts",
                status.conflicted(),
                "conflicted file",
            );
            count(blockers, "staged_changes", status.staged(), "staged change");
            count(
                blockers,
                "unstaged_changes",
                status.unstaged(),
                "unstaged change",
            );
            count(
                blockers,
                "untracked_files",
                status.untracked(),
                "untracked file",
            );
            count(
                blockers,
                "ignored_files",
                status.ignored(),
                "ignored file or folder",
            );
            if status.entries.iter().any(|entry| entry.submodule) {
                block(
                    blockers,
                    "submodules",
                    "the working tree contains submodules",
                );
            }
            if status.oid.is_some() {
                head.clone_from(&status.oid);
            }
            if status.detached() {
                match git.unreachable_commits(path).await {
                    Ok(0) => {}
                    Ok(number) => count(
                        blockers,
                        "unreachable_commits",
                        usize::try_from(number).unwrap_or(usize::MAX),
                        "commit reachable only from this detached HEAD",
                    ),
                    Err(error) => block(blockers, "status_unavailable", error.to_string()),
                }
            }
        }
        Err(error) => block(blockers, "status_unavailable", error.to_string()),
    }
}

async fn repository_cwd_for(app: &App, worktree: &Worktree) -> Result<PathBuf, ApiError> {
    let repository = app
        .database
        .get_repository(worktree.repository_id)
        .await?
        .ok_or_else(|| ApiError::not_found("repository"))?;
    let others: Vec<Worktree> = app
        .database
        .repository_worktrees(repository.id)
        .await?
        .into_iter()
        .filter(|other| other.id != worktree.id)
        .collect();
    Ok(others
        .iter()
        .map(|other| PathBuf::from(&other.path))
        .find(|path| path.is_dir())
        .unwrap_or_else(|| PathBuf::from(&repository.common_dir)))
}

#[derive(Debug, Clone, Deserialize)]
pub struct RemoveBody {
    pub operation_id: Option<Uuid>,
    pub path: String,
    pub head: Option<String>,
}

pub async fn remove_worktree(
    app: &App,
    id: WorktreeId,
    body: RemoveBody,
) -> Result<Option<WorktreeId>, ApiError> {
    let git = &git_for_worktrees(app)?.with_priority(Priority::Mutation);
    let worktree = app
        .database
        .get_worktree(id)
        .await?
        .ok_or_else(|| ApiError::not_found("working tree"))?;
    let _repository = app.repos.lock_repository(worktree.repository_id).await?;
    let _worktree = app.repos.lock_worktree(id).await?;
    let worktree = app
        .database
        .get_worktree(id)
        .await?
        .ok_or_else(|| ApiError::not_found("working tree"))?;
    let check = removal_check(app, &worktree).await?;
    if worktree.path != body.path || check.head != body.head {
        return Err(ApiError::conflict(
            "operation_conflict",
            "the working tree changed since the removal was confirmed; review it again",
        ));
    }
    if let Some(blocker) = check.blockers.first() {
        let code = match blocker.code {
            "active_sessions" => "active_sessions",
            "staged_changes"
            | "unstaged_changes"
            | "untracked_files"
            | "ignored_files"
            | "conflicts"
            | "unreachable_commits"
            | "submodules" => "dirty_worktree",
            "operation_in_progress" => "operation_in_progress",
            "missing" | "unlisted" => "worktree_unavailable",
            "status_unavailable" => "status_unavailable",
            _ => "removal_refused",
        };
        return Err(ApiError::conflict(
            code,
            check
                .blockers
                .iter()
                .map(|blocker| blocker.message.as_str())
                .collect::<Vec<_>>()
                .join("; "),
        ));
    }
    let cwd = repository_cwd_for(app, &worktree).await?;
    tracing::info!(worktree = %id, path = %worktree.path, "removing a managed working tree");
    if let Err(error) = git.remove_worktree(&cwd, Path::new(&worktree.path)).await {
        let listed = git
            .worktrees(&cwd)
            .await
            .ok()
            .is_none_or(|list| list.find(Path::new(&worktree.path)).is_some());
        if listed {
            return Err(error.into());
        }
        tracing::warn!(worktree = %id, %error, "Git unregistered the working tree but left its folder");
        announce(
            app,
            Event::WorktreeUpdated {
                worktree_id: id,
                project_id: worktree.project_id,
                repository_id: worktree.repository_id,
            },
        );
        return Err(ApiError::conflict(
            "removal_incomplete",
            format!(
                "Git deleted the files of {} and no longer lists it, but could not delete the folder itself ({error}). \
                 A program may still be using it: close it, delete what is left of the folder, then forget this working tree.",
                worktree.path
            ),
        ));
    }
    app.database.delete_worktree(id).await?;
    app.repos.forget_worktree(id);
    announce(
        app,
        Event::WorktreeRemoved {
            worktree_id: id,
            project_id: worktree.project_id,
            repository_id: worktree.repository_id,
            name: Some(worktree.name.clone()),
        },
    );
    Ok(Some(id))
}

#[derive(Debug, Clone, Deserialize)]
pub struct SwitchBody {
    pub operation_id: Option<Uuid>,
    pub branch: String,
}

pub async fn switch_branch(
    app: &App,
    id: WorktreeId,
    branch: String,
) -> Result<Option<WorktreeId>, ApiError> {
    let git = &git_for_worktrees(app)?.with_priority(Priority::Mutation);
    let worktree = app
        .database
        .get_worktree(id)
        .await?
        .ok_or_else(|| ApiError::not_found("working tree"))?;
    let _repository = app.repos.lock_repository(worktree.repository_id).await?;
    let _worktree = app.repos.lock_worktree(id).await?;
    let path = Path::new(&worktree.path);
    if !path.is_dir() {
        return Err(super::worktree_unavailable(&worktree.path));
    }
    let active = active_sessions(app, &worktree).await?;
    if active > 0 {
        return Err(ApiError::conflict(
            "active_sessions",
            format!(
                "{active} session(s) are running in this working tree; stop them before switching branches"
            ),
        ));
    }
    let operations = operations_in_progress(Path::new(&worktree.admin_dir));
    if !operations.is_empty() {
        return Err(ApiError::conflict(
            "operation_in_progress",
            "a merge, rebase or similar operation is in progress in this working tree",
        ));
    }
    let status = git.status(path, Scope::Everything).await?;
    if status.truncated
        || status.unreadable > 0
        || status.conflicted() > 0
        || status.staged() > 0
        || status.unstaged() > 0
        || status.untracked() > 0
    {
        return Err(ApiError::conflict(
            "dirty_worktree",
            "the working tree has changes, untracked files or conflicts; Agent Bridge only switches branches in a clean working tree",
        ));
    }
    bridge_git::validate_branch_name(&branch)?;
    if status.branch.as_deref() == Some(branch.as_str()) {
        return Ok(Some(id));
    }
    if !git.branch_exists(path, &branch).await? {
        return Err(GitError::UnknownReference(branch).into());
    }
    let list = git.worktrees(path).await?;
    if let Some(holder) = list.holding_branch(&branch) {
        return Err(GitError::BranchInUse(format!(
            "{branch} is checked out in {}",
            holder.path.display()
        ))
        .into());
    }
    tracing::info!(worktree = %id, %branch, "switching branch");
    git.switch_branch(path, &branch).await?;
    announce(
        app,
        Event::WorktreeUpdated {
            worktree_id: id,
            project_id: worktree.project_id,
            repository_id: worktree.repository_id,
        },
    );
    Ok(Some(id))
}

pub async fn reconcile(app: &App) {
    let Ok(git) = git_for_worktrees(app) else {
        return;
    };
    let repositories = match app.database.list_repositories().await {
        Ok(repositories) => repositories,
        Err(error) => {
            tracing::warn!(%error, "could not list repositories to recover interrupted operations");
            return;
        }
    };
    for repository in repositories {
        let Ok(operations) = app.database.unresolved_operations(repository.id).await else {
            continue;
        };
        for mut operation in operations
            .into_iter()
            .filter(|operation| operation.state == OperationState::Interrupted)
        {
            match recover(app, git, &repository, &operation).await {
                Ok(worktree) => {
                    operation.state = OperationState::Recovered;
                    operation.worktree_id = worktree.or(operation.worktree_id);
                    if let Err(error) = app.database.finish_operation(&operation).await {
                        tracing::warn!(operation = %operation.id, %error, "could not record a recovered operation");
                    } else {
                        tracing::info!(operation = %operation.id, kind = operation.kind.as_str(), "interrupted Git operation re-examined");
                    }
                }
                Err(error) => {
                    tracing::info!(operation = %operation.id, code = error.code(), "interrupted Git operation left for later");
                }
            }
        }
    }
}

async fn recover(
    app: &App,
    git: &Git,
    repository: &Repository,
    operation: &GitOperation,
) -> Result<Option<WorktreeId>, ApiError> {
    let cwd = repository_cwd(app, repository).await?;
    let path = operation
        .request
        .get("path")
        .and_then(Value::as_str)
        .map(PathBuf::from);
    match (operation.kind, path) {
        (OperationKind::CreateWorktree, Some(path)) => {
            let Some(project) = app.database.get_project(operation.project_id).await? else {
                return Ok(None);
            };
            adopt(app, git, &project, repository, &cwd, &path).await
        }
        (OperationKind::RemoveWorktree, Some(path)) => {
            let list = git.worktrees(&cwd).await?;
            let gone = !path.exists() && list.find(&path).is_none();
            if gone && let Some(worktree) = operation.worktree_id {
                let name = app
                    .database
                    .get_worktree(worktree)
                    .await?
                    .map(|tree| tree.name);
                if app.database.delete_worktree(worktree).await? {
                    app.repos.forget_worktree(worktree);
                    announce(
                        app,
                        Event::WorktreeRemoved {
                            worktree_id: worktree,
                            project_id: operation.project_id,
                            repository_id: repository.id,
                            name,
                        },
                    );
                }
            }
            Ok(None)
        }
        _ => Ok(None),
    }
}
