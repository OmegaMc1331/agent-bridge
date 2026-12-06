mod handlers;
mod monitor;
mod operations;
mod reads;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use bridge_core::model::{
    Project, ProjectId, Repository, RepositoryId, Session, Worktree, WorktreeId, WorktreeOrigin,
    now_ms,
};
use bridge_git::{Git, GitError, GitVersion, Location, Protected, WorktreeEntry, WorktreeList};
use parking_lot::Mutex;
use serde::Serialize;
use tokio::sync::{OwnedMutexGuard, watch};
use uuid::Uuid;

use crate::App;
use crate::error::ApiError;
use crate::views::Event;

pub use handlers::*;
pub use monitor::run_monitor;
pub use operations::reconcile;
pub use reads::ReadStats;

const REPOSITORY_WAIT: Duration = Duration::from_secs(30);
const ACTIVITY_EVERY: Duration = Duration::from_secs(10);
const ACTIVITY_COST_FACTOR: u32 = 50;
const ACTIVITY_LONGEST: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, Default)]
struct ReadCost {
    last: Duration,
    failures: u32,
}
const WORKTREE_WAIT: Duration = Duration::from_secs(5);

#[derive(Default)]
struct Locks {
    map: Mutex<HashMap<Uuid, Arc<tokio::sync::Mutex<()>>>>,
}

impl Locks {
    fn handle(&self, id: Uuid) -> Arc<tokio::sync::Mutex<()>> {
        Arc::clone(self.map.lock().entry(id).or_default())
    }

    async fn acquire(&self, id: Uuid, wait: Duration) -> Option<OwnedMutexGuard<()>> {
        tokio::time::timeout(wait, self.handle(id).lock_owned())
            .await
            .ok()
    }

    fn forget(&self, id: Uuid) {
        self.map.lock().remove(&id);
    }
}

pub struct Repos {
    version: Option<GitVersion>,
    repositories: Locks,
    worktrees: Locks,
    resolving: tokio::sync::Mutex<()>,
    reads: reads::Reads,
    costs: Mutex<HashMap<WorktreeId, ReadCost>>,
    watched: Mutex<HashMap<WorktreeId, monitor::Watch>>,
    baselines: Mutex<HashMap<RepositoryId, Vec<monitor::Stamp>>>,
    pending: watch::Sender<usize>,
}

impl Repos {
    pub fn new(version: Option<GitVersion>) -> Self {
        Self {
            version,
            repositories: Locks::default(),
            worktrees: Locks::default(),
            resolving: tokio::sync::Mutex::new(()),
            reads: reads::Reads::default(),
            costs: Mutex::new(HashMap::new()),
            watched: Mutex::new(HashMap::new()),
            baselines: Mutex::new(HashMap::new()),
            pending: watch::Sender::new(0),
        }
    }

    pub fn supported(&self) -> bool {
        self.version.is_some_and(GitVersion::supports_worktrees)
    }

    pub async fn lock_worktree(&self, id: WorktreeId) -> Result<OwnedMutexGuard<()>, ApiError> {
        self.worktrees
            .acquire(id, WORKTREE_WAIT)
            .await
            .ok_or_else(worktree_busy)
    }

    async fn lock_repository(&self, id: RepositoryId) -> Result<OwnedMutexGuard<()>, ApiError> {
        self.repositories
            .acquire(id, REPOSITORY_WAIT)
            .await
            .ok_or_else(|| {
                ApiError::conflict(
                    "repository_busy",
                    "another Git operation is running in this repository; try again when it finishes",
                )
            })
    }

    fn forget_worktree(&self, id: WorktreeId) {
        self.worktrees.forget(id);
        self.reads.invalidate_worktree(id);
        self.watched.lock().remove(&id);
        self.costs.lock().remove(&id);
    }

    fn record_status(&self, id: WorktreeId, took: Duration, succeeded: bool) {
        let mut costs = self.costs.lock();
        let cost = costs.entry(id).or_default();
        cost.last = took;
        cost.failures = if succeeded {
            0
        } else {
            cost.failures.saturating_add(1)
        };
    }

    // How long the monitor waits between refreshes it asks for only because a
    // session in the working tree keeps printing: longer when the last status
    // read was slow or failed, so automatic reads stay a small share of the time.
    fn activity_interval(&self, id: WorktreeId) -> Duration {
        let cost = self.costs.lock().get(&id).copied().unwrap_or_default();
        let base = ACTIVITY_EVERY.max(cost.last * ACTIVITY_COST_FACTOR);
        (base * 2_u32.pow(cost.failures.min(3))).min(ACTIVITY_LONGEST)
    }

    fn begin_task(&self) {
        self.pending.send_modify(|count| *count += 1);
    }

    fn end_task(&self) {
        self.pending
            .send_modify(|count| *count = count.saturating_sub(1));
    }

    pub async fn wait_for_operations(&self, limit: Duration) -> bool {
        let mut pending = self.pending.subscribe();
        tokio::time::timeout(limit, pending.wait_for(|count| *count == 0))
            .await
            .is_ok()
    }
}

pub fn worktree_busy() -> ApiError {
    ApiError::conflict(
        "worktree_busy",
        "another Git operation is running on this working tree; try again when it finishes",
    )
}

pub fn worktree_unavailable(path: &str) -> ApiError {
    ApiError::conflict(
        "worktree_unavailable",
        format!("the working tree {path} is not available"),
    )
}

pub fn git_for_worktrees(app: &App) -> Result<&Git, ApiError> {
    let git = app
        .git
        .as_ref()
        .ok_or_else(|| ApiError::from(GitError::NotInstalled))?;
    if app.repos.supported() {
        Ok(git)
    } else {
        Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "unsupported_git_version",
            format!(
                "working trees need Git {} or later; this computer has {}",
                GitVersion::WORKTREES,
                app.git_version.as_deref().unwrap_or("an unknown version")
            ),
        ))
    }
}

pub struct Resolved {
    pub repository: Repository,
    pub location: Location,
    pub home: Worktree,
}

fn text(path: &Path) -> Result<String, GitError> {
    path.to_str()
        .map(str::to_owned)
        .ok_or(GitError::NonUnicodePath)
}

fn display_name(path: &Path) -> String {
    path.file_name().map_or_else(
        || path.to_string_lossy().into_owned(),
        |name| name.to_string_lossy().into_owned(),
    )
}

pub async fn resolve_project(app: &App, project: &Project) -> Result<Resolved, ApiError> {
    let git = git_for_worktrees(app)?;
    let location = git
        .location(Path::new(&project.path))
        .await
        .map_err(repository_unavailable)?;
    let common_dir = text(&location.common_dir)?;
    let worktree_path = text(&location.worktree)?;
    let admin_dir = text(&location.git_dir)?;
    let _resolving = app.repos.resolving.lock().await;
    let repository = app.database.ensure_repository(&common_dir).await?;
    if project.repository_id != Some(repository.id) {
        app.database
            .set_project_repository(project.id, Some(repository.id))
            .await?;
    }
    let home = match app.database.find_worktree_by_path(&worktree_path).await? {
        Some(home) => home,
        None => {
            let now = now_ms();
            let home = Worktree {
                id: Uuid::new_v4(),
                repository_id: repository.id,
                project_id: project.id,
                name: display_name(&location.worktree),
                path: worktree_path,
                admin_dir,
                origin: WorktreeOrigin::Imported,
                created_at: now,
                updated_at: now,
            };
            app.database.insert_worktree(&home).await?;
            home
        }
    };
    let associated = app
        .database
        .associate_sessions(project.id, &project.path, repository.id, home.id)
        .await?;
    if associated > 0 {
        tracing::info!(project = %project.id, sessions = associated, "sessions linked to their working tree");
    }
    Ok(Resolved {
        repository,
        location,
        home,
    })
}

fn repository_unavailable(error: GitError) -> ApiError {
    match error {
        GitError::MissingDirectory(_)
        | GitError::NotARepository(_)
        | GitError::NotADirectory(_) => {
            ApiError::conflict("repository_unavailable", error.to_string())
        }
        other => ApiError::from(other),
    }
}

pub async fn resolve_all(app: &App) {
    let projects = match app.database.list_projects().await {
        Ok(projects) => projects,
        Err(error) => {
            tracing::warn!(%error, "could not list projects to link them to repositories");
            return;
        }
    };
    let mut linked = 0;
    for project in &projects {
        match resolve_project(app, project).await {
            Ok(_) => linked += 1,
            Err(error) => {
                tracing::info!(project = %project.id, code = error.code(), "project not linked to a repository");
            }
        }
    }
    tracing::info!(
        linked,
        total = projects.len(),
        "projects linked to their repositories"
    );
}

pub fn home_of<'a>(project: &Project, worktrees: &'a [Worktree]) -> Option<&'a Worktree> {
    worktrees
        .iter()
        .filter(|worktree| Path::new(&project.path).starts_with(&worktree.path))
        .max_by_key(|worktree| worktree.path.len())
}

pub fn uses_worktree(session: &Session, worktree: &Worktree) -> bool {
    session.worktree_id == Some(worktree.id) || Path::new(&session.cwd).starts_with(&worktree.path)
}

pub async fn active_sessions(app: &App, worktree: &Worktree) -> Result<usize, ApiError> {
    Ok(app
        .database
        .list_sessions()
        .await?
        .iter()
        .filter(|session| uses_worktree(session, worktree) && app.sessions.is_active(session.id))
        .count())
}

pub async fn repository_cwd(app: &App, repository: &Repository) -> Result<PathBuf, ApiError> {
    let worktrees = app.database.repository_worktrees(repository.id).await?;
    Ok(worktrees
        .iter()
        .map(|worktree| PathBuf::from(&worktree.path))
        .find(|path| path.is_dir())
        .unwrap_or_else(|| PathBuf::from(&repository.common_dir)))
}

pub fn protected(app: &App, common_dir: &Path, list: &WorktreeList) -> Protected {
    Protected {
        data_dir: dunce::canonicalize(app.paths.root()).ok(),
        install_dir: std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf))
            .and_then(|dir| dunce::canonicalize(dir).ok()),
        home_dir: directories::BaseDirs::new()
            .and_then(|dirs| dunce::canonicalize(dirs.home_dir()).ok()),
        git_dirs: vec![common_dir.to_path_buf()],
        worktrees: list
            .entries
            .iter()
            .map(|entry| entry.path.clone())
            .collect(),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorktreeState {
    Available,
    Missing,
    Unlisted,
    Unknown,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorktreeView {
    #[serde(flatten)]
    pub worktree: Worktree,
    pub state: WorktreeState,
    pub main: bool,
    pub home: bool,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub detached: bool,
    pub locked: Option<String>,
    pub prunable: Option<String>,
    pub moved_to: Option<String>,
    pub sessions: usize,
    pub active_sessions: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiscoveredView {
    pub path: String,
    pub main: bool,
    pub exists: bool,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub detached: bool,
    pub locked: Option<String>,
    pub prunable: Option<String>,
    pub project_id: Option<ProjectId>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RepositoryView {
    pub id: RepositoryId,
    pub common_dir: String,
    pub shallow: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorktreesView {
    pub project_id: ProjectId,
    pub repository: Option<RepositoryView>,
    pub worktrees: Vec<WorktreeView>,
    pub discovered: Vec<DiscoveredView>,
    pub unreadable: usize,
    pub error_code: Option<String>,
    pub error: Option<String>,
}

fn find_entry<'a>(list: &'a WorktreeList, path: &str) -> Option<&'a WorktreeEntry> {
    list.entries
        .iter()
        .find(|entry| !entry.bare && entry.path == Path::new(path))
}

pub async fn worktree_view(
    app: &App,
    project: &Project,
    worktree: Worktree,
    list: Option<&WorktreeList>,
    sessions: &[Session],
    tracked: &[Worktree],
) -> WorktreeView {
    let entry = list.and_then(|list| find_entry(list, &worktree.path));
    let exists = Path::new(&worktree.path).is_dir();
    let state = match (list, entry, exists) {
        (None, _, _) => WorktreeState::Unknown,
        (Some(_), Some(_), true) => WorktreeState::Available,
        (Some(_), _, false) => WorktreeState::Missing,
        (Some(_), None, true) => WorktreeState::Unlisted,
    };
    let moved_to = match (state, list, app.git.as_ref()) {
        (WorktreeState::Missing, Some(list), Some(git)) => {
            moved_location(git, &worktree, list, tracked).await
        }
        _ => None,
    };
    let using: Vec<&Session> = sessions
        .iter()
        .filter(|session| uses_worktree(session, &worktree))
        .collect();
    WorktreeView {
        state,
        main: list
            .and_then(WorktreeList::main)
            .is_some_and(|main| main.path == Path::new(&worktree.path)),
        home: home_of(project, tracked).is_some_and(|home| home.id == worktree.id),
        branch: entry.and_then(|entry| entry.branch.clone()),
        head: entry.and_then(|entry| entry.head.clone()),
        detached: entry.is_some_and(|entry| entry.detached),
        locked: entry.and_then(|entry| entry.locked.clone()),
        prunable: entry.and_then(|entry| entry.prunable.clone()),
        moved_to,
        sessions: using.len(),
        active_sessions: using
            .iter()
            .filter(|session| app.sessions.is_active(session.id))
            .count(),
        worktree,
    }
}

async fn moved_location(
    git: &Git,
    worktree: &Worktree,
    list: &WorktreeList,
    tracked: &[Worktree],
) -> Option<String> {
    for entry in &list.entries {
        if entry.bare
            || !entry.exists()
            || tracked
                .iter()
                .any(|known| Path::new(&known.path) == entry.path)
        {
            continue;
        }
        if let Ok(location) = git.location(&entry.path).await
            && bridge_git::same_directory(&location.git_dir, Path::new(&worktree.admin_dir))
        {
            return entry.path.to_str().map(str::to_owned);
        }
    }
    None
}

pub async fn worktrees_view(app: &App, project: &Project) -> Result<WorktreesView, ApiError> {
    let mut view = WorktreesView {
        project_id: project.id,
        repository: None,
        worktrees: Vec::new(),
        discovered: Vec::new(),
        unreadable: 0,
        error_code: None,
        error: None,
    };
    let resolved = match resolve_project(app, project).await {
        Ok(resolved) => Some(resolved),
        Err(error) => {
            view.error_code = Some(error.code().to_owned());
            view.error = Some(error.message().to_owned());
            None
        }
    };
    let git = app.git.as_ref();
    let repository = match (&resolved, project.repository_id) {
        (Some(resolved), _) => Some(resolved.repository.clone()),
        (None, Some(id)) => app.database.get_repository(id).await?,
        (None, None) => None,
    };
    let list = match (&resolved, git) {
        (Some(resolved), Some(git)) => match git.worktrees(&resolved.location.worktree).await {
            Ok(list) => Some(list),
            Err(error) => {
                view.error_code = Some(ApiError::from(error.clone()).code().to_owned());
                view.error = Some(error.to_string());
                None
            }
        },
        _ => None,
    };
    let sessions = app.database.list_sessions().await?;
    let tracked = app.database.project_worktrees(project.id).await?;
    let mut shown = tracked.clone();
    if let Some(resolved) = &resolved
        && !shown.iter().any(|worktree| worktree.id == resolved.home.id)
    {
        shown.insert(0, resolved.home.clone());
    }
    for worktree in shown.clone() {
        let view_item =
            worktree_view(app, project, worktree, list.as_ref(), &sessions, &shown).await;
        view.worktrees.push(view_item);
    }
    if let (Some(repository), Some(list)) = (&repository, &list) {
        let everything = app.database.repository_worktrees(repository.id).await?;
        view.unreadable = list.unreadable;
        for entry in list.entries.iter().filter(|entry| !entry.bare) {
            if shown
                .iter()
                .any(|worktree| Path::new(&worktree.path) == entry.path)
            {
                continue;
            }
            let Some(path) = entry.path.to_str() else {
                view.unreadable += 1;
                continue;
            };
            view.discovered.push(DiscoveredView {
                path: path.to_owned(),
                main: list.main().is_some_and(|main| main.path == entry.path),
                exists: entry.exists(),
                branch: entry.branch.clone(),
                head: entry.head.clone(),
                detached: entry.detached,
                locked: entry.locked.clone(),
                prunable: entry.prunable.clone(),
                project_id: everything
                    .iter()
                    .find(|worktree| Path::new(&worktree.path) == entry.path)
                    .map(|worktree| worktree.project_id),
            });
        }
    }
    if let Some(repository) = repository {
        let shallow = match (git, &resolved) {
            (Some(git), Some(resolved)) => git
                .is_shallow(&resolved.location.worktree)
                .await
                .unwrap_or(false),
            _ => false,
        };
        view.repository = Some(RepositoryView {
            id: repository.id,
            common_dir: repository.common_dir,
            shallow,
        });
    }
    Ok(view)
}

pub fn announce(app: &App, event: Event) {
    match &event {
        Event::GitStatusChanged { worktree_id, .. }
        | Event::WorktreeUpdated { worktree_id, .. } => {
            app.repos.reads.invalidate_worktree(*worktree_id);
        }
        Event::WorktreeCreated { repository_id, .. }
        | Event::RepositoryUpdated { repository_id } => {
            app.repos.reads.invalidate_repository(*repository_id);
        }
        Event::WorktreeRemoved {
            worktree_id,
            repository_id,
            ..
        } => {
            app.repos.reads.invalidate_worktree(*worktree_id);
            app.repos.reads.invalidate_repository(*repository_id);
        }
        Event::GitOperationFinished {
            repository_id,
            worktree_id,
            ..
        }
        | Event::GitOperationFailed {
            repository_id,
            worktree_id,
            ..
        } => {
            app.repos.reads.invalidate_repository(*repository_id);
            if let Some(worktree_id) = worktree_id {
                app.repos.reads.invalidate_worktree(*worktree_id);
            }
        }
        _ => {}
    }
    app.supervision.repository_event(&event);
    let _ = app.events.send(event);
}

pub fn git_reads(app: &App) -> reads::ReadStats {
    app.repos.reads.stats()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slow_or_failing_status_reads_space_out_activity_refreshes() {
        let repos = Repos::new(None);
        let id = Uuid::new_v4();
        assert_eq!(repos.activity_interval(id), ACTIVITY_EVERY);
        repos.record_status(id, Duration::from_millis(400), true);
        assert_eq!(repos.activity_interval(id), Duration::from_secs(20));
        repos.record_status(id, Duration::from_millis(100), false);
        assert_eq!(repos.activity_interval(id), Duration::from_secs(20));
        for _ in 0..3 {
            repos.record_status(id, Duration::from_millis(100), false);
        }
        assert_eq!(repos.activity_interval(id), ACTIVITY_LONGEST);
        repos.record_status(id, Duration::from_millis(100), true);
        assert_eq!(repos.activity_interval(id), ACTIVITY_EVERY);
    }
}
