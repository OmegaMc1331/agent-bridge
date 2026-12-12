use std::path::Path;

use bridge_core::launch;
use bridge_core::model::{
    AgentProfile, LaunchConfiguration, OperationKind, Project, ProjectId, RepositoryId, Session,
    SessionId, WorktreeId,
};
use bridge_core::preferences::Preferences;
use bridge_core::runtime::SessionRuntime;
use bridge_core::supervision::{Notification, SupervisionEvent};
use bridge_git::{Git, GitError, Repository};
use bridge_pty::{ProgramKind, ResolveError};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct SessionView {
    #[serde(flatten)]
    pub session: Session,
    pub live: Option<LiveView>,
    pub unread: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveView {
    pub clients: usize,
    pub controlled: bool,
    pub cols: u16,
    pub rows: u16,
}

impl SessionView {
    pub fn new(session: Session, runtime: Option<&SessionRuntime>, unread: bool) -> Self {
        let live = runtime
            .filter(|runtime| !runtime.is_exited())
            .map(|runtime| {
                let view = runtime.view();
                LiveView {
                    clients: runtime.client_count(),
                    controlled: view.controller.is_some(),
                    cols: view.size.cols,
                    rows: view.size.rows,
                }
            });
        let unread = runtime.map_or(unread, SessionRuntime::announced_unread);
        Self {
            session,
            live,
            unread,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ProjectView {
    #[serde(flatten)]
    pub project: Project,
    pub git: GitView,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct GitView {
    pub available: bool,
    pub root: Option<String>,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub detached: bool,
    pub linked_worktree: bool,
    pub error_code: Option<&'static str>,
    pub error: Option<String>,
}

impl GitView {
    pub fn from_result(result: Result<Repository, GitError>) -> Self {
        match result {
            Ok(repository) => Self {
                available: true,
                root: Some(repository.root.to_string_lossy().into_owned()),
                branch: repository.branch,
                head: repository.head,
                detached: repository.detached,
                linked_worktree: repository.linked_worktree,
                error_code: None,
                error: None,
            },
            Err(error) => Self {
                error_code: Some(match &error {
                    GitError::MissingDirectory(_) => "missing_directory",
                    GitError::NotARepository(_) => "not_a_repository",
                    GitError::UnsafeRepository(_) => "unsafe_repository",
                    GitError::NotInstalled => "git_not_installed",
                    _ => "git_failed",
                }),
                error: Some(error.to_string()),
                ..Self::default()
            },
        }
    }
}

pub async fn project_view(git: Option<&Git>, project: Project) -> ProjectView {
    let result = match git {
        Some(git) => git.inspect(Path::new(&project.path)).await,
        None => Err(GitError::NotInstalled),
    };
    ProjectView {
        project,
        git: GitView::from_result(result),
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ProfileView {
    #[serde(flatten)]
    pub profile: AgentProfile,
    pub availability: Availability,
    pub inherited_overrides: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Availability {
    pub status: &'static str,
    pub path: Option<String>,
    pub kind: Option<&'static str>,
    pub message: Option<String>,
}

impl Availability {
    pub fn check(config: &LaunchConfiguration, cwd: &Path) -> Self {
        match launch::resolve(config, cwd) {
            Ok(program) => Self {
                status: "available",
                path: Some(program.path.to_string_lossy().into_owned()),
                kind: Some(match program.kind {
                    ProgramKind::Native => "native",
                    ProgramKind::BatchScript => "batch",
                }),
                message: None,
            },
            Err(error) => Self {
                status: match error {
                    ResolveError::NotFound(_) | ResolveError::MissingFile(_) => "not_found",
                    _ => "invalid",
                },
                path: None,
                kind: None,
                message: Some(launch::describe_error(config, &error)),
            },
        }
    }
}

impl ProfileView {
    pub fn new(profile: AgentProfile, cwd: &Path) -> Self {
        let availability = Availability::check(&LaunchConfiguration::from_profile(&profile), cwd);
        let inherited_overrides = profile
            .env
            .keys()
            .filter(|name| std::env::var_os(name).is_some())
            .cloned()
            .collect();
        Self {
            profile,
            availability,
            inherited_overrides,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    SessionUpdated {
        session: Box<SessionView>,
    },
    SessionDeleted {
        id: SessionId,
    },
    SessionActivity {
        id: SessionId,
        unread: bool,
    },
    ProjectsChanged,
    ProfilesChanged,
    IntegrationsChanged,
    WorkspaceChanged {
        revision: u64,
    },
    PreferencesChanged {
        preferences: Box<Preferences>,
    },
    LayoutsChanged,
    RepositoryUpdated {
        repository_id: RepositoryId,
    },
    WorktreeCreated {
        worktree_id: WorktreeId,
        project_id: ProjectId,
        repository_id: RepositoryId,
    },
    WorktreeUpdated {
        worktree_id: WorktreeId,
        project_id: ProjectId,
        repository_id: RepositoryId,
    },
    WorktreeRemoved {
        worktree_id: WorktreeId,
        project_id: ProjectId,
        repository_id: RepositoryId,
        /// The name it had, for the supervision journal: the row is already
        /// deleted when this is announced. Not sent to clients.
        #[serde(skip)]
        name: Option<String>,
    },
    GitStatusChanged {
        worktree_id: WorktreeId,
        project_id: ProjectId,
    },
    GitOperationStarted {
        operation_id: uuid::Uuid,
        kind: OperationKind,
        project_id: ProjectId,
        repository_id: RepositoryId,
        worktree_id: Option<WorktreeId>,
    },
    GitOperationFinished {
        operation_id: uuid::Uuid,
        kind: OperationKind,
        project_id: ProjectId,
        repository_id: RepositoryId,
        worktree_id: Option<WorktreeId>,
    },
    GitOperationFailed {
        operation_id: uuid::Uuid,
        kind: OperationKind,
        project_id: ProjectId,
        repository_id: RepositoryId,
        worktree_id: Option<WorktreeId>,
        code: String,
    },
    #[serde(rename = "supervision_event")]
    Supervision {
        event: Box<SupervisionEvent>,
    },
    NotificationCreated {
        notification: Box<Notification>,
    },
    NotificationsChanged {
        unread: i64,
    },
    NotificationRulesChanged,
    Shutdown,
}
