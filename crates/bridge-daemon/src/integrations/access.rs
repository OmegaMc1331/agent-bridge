use std::collections::BTreeSet;

use bridge_core::model::{
    Project, ProjectId, RepositoryId, Session, SessionId, Worktree, WorktreeId,
};
use bridge_core::supervision::{Execution, ExecutionId, Notification, SupervisionEvent};
use bridge_storage::{EventQuery, NotificationQuery};
use serde::{Deserialize, Serialize};

use crate::error::ApiError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub enum Scope {
    #[serde(rename = "projects:read")]
    ProjectsRead,
    #[serde(rename = "repositories:read")]
    RepositoriesRead,
    #[serde(rename = "worktrees:read")]
    WorktreesRead,
    #[serde(rename = "git:status:read")]
    GitStatusRead,
    #[serde(rename = "sessions:read")]
    SessionsRead,
    #[serde(rename = "executions:read")]
    ExecutionsRead,
    #[serde(rename = "metrics:read")]
    MetricsRead,
    #[serde(rename = "events:read")]
    EventsRead,
    #[serde(rename = "notifications:read")]
    NotificationsRead,
    #[serde(rename = "agent-events:write")]
    AgentEventsWrite,
}

impl Scope {
    pub const ALL: [Self; 10] = [
        Self::ProjectsRead,
        Self::RepositoriesRead,
        Self::WorktreesRead,
        Self::GitStatusRead,
        Self::SessionsRead,
        Self::ExecutionsRead,
        Self::MetricsRead,
        Self::EventsRead,
        Self::NotificationsRead,
        Self::AgentEventsWrite,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ProjectsRead => "projects:read",
            Self::RepositoriesRead => "repositories:read",
            Self::WorktreesRead => "worktrees:read",
            Self::GitStatusRead => "git:status:read",
            Self::SessionsRead => "sessions:read",
            Self::ExecutionsRead => "executions:read",
            Self::MetricsRead => "metrics:read",
            Self::EventsRead => "events:read",
            Self::NotificationsRead => "notifications:read",
            Self::AgentEventsWrite => "agent-events:write",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|scope| scope.as_str() == value)
    }

    pub const fn description(self) -> &'static str {
        match self {
            Self::ProjectsRead => "Read project names and folders",
            Self::RepositoriesRead => "Read which repositories the projects use",
            Self::WorktreesRead => "Read working tree names and folders",
            Self::GitStatusRead => "Read the branch and change counts of a working tree",
            Self::SessionsRead => "Read sessions, their process state and terminal activity",
            Self::ExecutionsRead => "Read the runs of sessions and how they ended",
            Self::MetricsRead => "Read processor and memory use of sessions",
            Self::EventsRead => "Read and follow supervision events",
            Self::NotificationsRead => "Read notifications",
            Self::AgentEventsWrite => "Report what an agent is doing, for one run only",
        }
    }

    /// Agent events are written only with the credential Agent Bridge gives a
    /// run; a person cannot put this scope in an integration token.
    pub const fn grantable(self) -> bool {
        !matches!(self, Self::AgentEventsWrite)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Resources {
    All {},
    Projects {
        ids: Vec<ProjectId>,
    },
    Worktree {
        id: WorktreeId,
    },
    Session {
        id: SessionId,
    },
    Execution {
        session_id: SessionId,
        id: ExecutionId,
    },
}

// What a caller may read. Every check happens here, in the daemon; a resource
// outside the caller's reach is answered as if it did not exist.
#[derive(Debug, Clone)]
pub struct Access {
    scopes: BTreeSet<Scope>,
    resources: Resources,
}

impl Access {
    pub fn new(scopes: impl IntoIterator<Item = Scope>, resources: Resources) -> Self {
        Self {
            scopes: scopes.into_iter().collect(),
            resources,
        }
    }

    pub fn owner() -> Self {
        Self::new(
            Scope::ALL.into_iter().filter(|scope| scope.grantable()),
            Resources::All {},
        )
    }

    pub fn scopes(&self) -> impl Iterator<Item = Scope> + '_ {
        self.scopes.iter().copied()
    }

    pub const fn resources(&self) -> &Resources {
        &self.resources
    }

    pub fn has(&self, scope: Scope) -> bool {
        self.scopes.contains(&scope)
    }

    pub fn require(&self, scope: Scope) -> Result<(), ApiError> {
        if self.has(scope) {
            Ok(())
        } else {
            Err(ApiError::new(
                axum::http::StatusCode::FORBIDDEN,
                "insufficient_scope",
                format!("this token does not have the {} scope", scope.as_str()),
            ))
        }
    }

    pub fn project(&self, id: ProjectId) -> bool {
        match &self.resources {
            Resources::All {} => true,
            Resources::Projects { ids } => ids.contains(&id),
            _ => false,
        }
    }

    pub fn repository(&self, id: RepositoryId, projects: &[Project]) -> bool {
        match &self.resources {
            Resources::All {} => true,
            Resources::Projects { ids } => projects
                .iter()
                .any(|project| project.repository_id == Some(id) && ids.contains(&project.id)),
            _ => false,
        }
    }

    pub fn worktree(&self, worktree: &Worktree) -> bool {
        match &self.resources {
            Resources::All {} => true,
            Resources::Projects { ids } => ids.contains(&worktree.project_id),
            Resources::Worktree { id } => *id == worktree.id,
            _ => false,
        }
    }

    pub fn session(&self, session: &Session) -> bool {
        match &self.resources {
            Resources::All {} => true,
            Resources::Projects { ids } => ids.contains(&session.project_id),
            Resources::Worktree { id } => session.worktree_id == Some(*id),
            Resources::Session { id } | Resources::Execution { session_id: id, .. } => {
                *id == session.id
            }
        }
    }

    pub fn execution(&self, execution: &Execution) -> bool {
        self.reaches(
            execution.project_id,
            execution.worktree_id,
            Some(execution.session_id),
            Some(execution.id),
        )
    }

    pub fn event(&self, event: &SupervisionEvent) -> bool {
        self.reaches(
            event.project_id,
            event.worktree_id,
            event.session_id,
            event.execution_id,
        )
    }

    pub fn notification(&self, notification: &Notification) -> bool {
        self.reaches(
            notification.project_id,
            notification.worktree_id,
            notification.session_id,
            notification.execution_id,
        )
    }

    fn reaches(
        &self,
        project: Option<ProjectId>,
        worktree: Option<WorktreeId>,
        session: Option<SessionId>,
        execution: Option<ExecutionId>,
    ) -> bool {
        match &self.resources {
            Resources::All {} => true,
            Resources::Projects { ids } => project.is_some_and(|project| ids.contains(&project)),
            Resources::Worktree { id } => worktree == Some(*id),
            Resources::Session { id } => session == Some(*id),
            Resources::Execution { id, .. } => execution == Some(*id),
        }
    }

    /// Narrows a query to what the caller may read. Returns false when the
    /// filters the caller asked for and its reach have nothing in common.
    pub fn restrict_events(&self, query: &mut EventQuery) -> bool {
        match &self.resources {
            Resources::All {} => true,
            Resources::Projects { ids } => {
                let ids: Vec<String> = ids.iter().map(ToString::to_string).collect();
                if let Some(asked) = &query.project_id
                    && !ids.contains(asked)
                {
                    return false;
                }
                query.project_ids = Some(ids);
                true
            }
            Resources::Worktree { id } => narrow(&mut query.worktree_id, *id),
            Resources::Session { id } => narrow(&mut query.session_id, *id),
            Resources::Execution { id, .. } => narrow(&mut query.execution_id, *id),
        }
    }

    pub fn restrict_notifications(&self, query: &mut NotificationQuery) -> bool {
        match &self.resources {
            Resources::All {} => true,
            Resources::Projects { ids } => {
                query.project_ids = Some(ids.iter().map(ToString::to_string).collect());
                true
            }
            Resources::Worktree { id } => narrow(&mut query.worktree_id, *id),
            Resources::Session { id } => narrow(&mut query.session_id, *id),
            Resources::Execution { id, .. } => narrow(&mut query.execution_id, *id),
        }
    }
}

fn narrow(filter: &mut Option<String>, id: uuid::Uuid) -> bool {
    let id = id.to_string();
    match filter {
        Some(asked) if *asked != id => false,
        _ => {
            *filter = Some(id);
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn scope_names_round_trip_and_agent_events_cannot_be_granted() {
        for scope in Scope::ALL {
            assert_eq!(Scope::parse(scope.as_str()), Some(scope));
            assert_eq!(
                serde_json::to_string(&scope).unwrap(),
                format!("\"{}\"", scope.as_str())
            );
        }
        assert!(!Scope::AgentEventsWrite.grantable());
        assert!(!Access::owner().has(Scope::AgentEventsWrite));
        assert_eq!(Scope::parse("admin"), None);
    }

    #[test]
    fn a_project_token_never_widens_a_filter() {
        let mine = Uuid::new_v4();
        let other = Uuid::new_v4();
        let access = Access::new([Scope::EventsRead], Resources::Projects { ids: vec![mine] });
        let mut query = EventQuery::default();
        assert!(access.restrict_events(&mut query));
        assert_eq!(query.project_ids, Some(vec![mine.to_string()]));
        let mut asked = EventQuery {
            project_id: Some(other.to_string()),
            ..EventQuery::default()
        };
        assert!(!access.restrict_events(&mut asked));

        let session = Uuid::new_v4();
        let access = Access::new([Scope::EventsRead], Resources::Session { id: session });
        let mut asked = EventQuery {
            session_id: Some(Uuid::new_v4().to_string()),
            ..EventQuery::default()
        };
        assert!(!access.restrict_events(&mut asked));
        assert!(access.require(Scope::SessionsRead).is_err());
    }

    #[test]
    fn resources_refuse_unknown_kinds_and_fields() {
        assert!(serde_json::from_str::<Resources>(r#"{"kind":"all"}"#).is_ok());
        assert!(serde_json::from_str::<Resources>(r#"{"kind":"everything"}"#).is_err());
        assert!(
            serde_json::from_str::<Resources>(r#"{"kind":"session","id":"x","admin":true}"#)
                .is_err()
        );
        let session = Uuid::new_v4();
        let text = format!(r#"{{"kind":"session","id":"{session}","extra":1}}"#);
        assert!(serde_json::from_str::<Resources>(&text).is_err());
        assert!(serde_json::from_str::<Resources>(r#"{"kind":"all","admin":true}"#).is_err());
        assert_eq!(
            serde_json::to_string(&Resources::All {}).unwrap(),
            r#"{"kind":"all"}"#
        );
    }
}
