use std::collections::BTreeMap;
use std::fmt;

use serde::ser::SerializeMap;
use serde::{Deserialize, Serialize, Serializer};
use uuid::Uuid;

pub type ProjectId = Uuid;
pub type SessionId = Uuid;
pub type ProfileId = String;
pub type RepositoryId = Uuid;
pub type WorktreeId = Uuid;

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Project {
    pub id: ProjectId,
    pub name: String,
    pub path: String,
    pub remote_url: Option<String>,
    #[serde(default)]
    pub position: i64,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub repository_id: Option<RepositoryId>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Repository {
    pub id: RepositoryId,
    pub common_dir: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorktreeOrigin {
    Imported,
    Managed,
}

impl WorktreeOrigin {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Imported => "imported",
            Self::Managed => "managed",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        [Self::Imported, Self::Managed]
            .into_iter()
            .find(|origin| origin.as_str() == value)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Worktree {
    pub id: WorktreeId,
    pub repository_id: RepositoryId,
    pub project_id: ProjectId,
    pub name: String,
    pub path: String,
    pub admin_dir: String,
    pub origin: WorktreeOrigin,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OperationKind {
    CreateWorktree,
    RemoveWorktree,
    SwitchBranch,
}

impl OperationKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::CreateWorktree => "create_worktree",
            Self::RemoveWorktree => "remove_worktree",
            Self::SwitchBranch => "switch_branch",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        [
            Self::CreateWorktree,
            Self::RemoveWorktree,
            Self::SwitchBranch,
        ]
        .into_iter()
        .find(|kind| kind.as_str() == value)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OperationState {
    Running,
    Succeeded,
    Failed,
    Interrupted,
    Recovered,
}

impl OperationState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::Interrupted => "interrupted",
            Self::Recovered => "recovered",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        [
            Self::Running,
            Self::Succeeded,
            Self::Failed,
            Self::Interrupted,
            Self::Recovered,
        ]
        .into_iter()
        .find(|state| state.as_str() == value)
    }

    pub const fn is_finished(self) -> bool {
        !matches!(self, Self::Running)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitOperation {
    pub id: Uuid,
    pub kind: OperationKind,
    pub project_id: ProjectId,
    pub repository_id: RepositoryId,
    pub worktree_id: Option<WorktreeId>,
    pub request: serde_json::Value,
    pub state: OperationState,
    pub error_code: Option<String>,
    pub error: Option<String>,
    pub created_at: i64,
    pub finished_at: Option<i64>,
}

pub struct EnvNames<'a>(pub &'a BTreeMap<String, String>);

impl Serialize for EnvNames<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.0.len()))?;
        for name in self.0.keys() {
            map.serialize_entry(name, &())?;
        }
        map.end()
    }
}

impl fmt::Debug for EnvNames<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_map()
            .entries(self.0.keys().map(|name| (name, "<redacted>")))
            .finish()
    }
}

fn env_names<S: Serializer>(
    env: &BTreeMap<String, String>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    EnvNames(env).serialize(serializer)
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentProfile {
    pub id: ProfileId,
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    #[serde(serialize_with = "env_names")]
    pub env: BTreeMap<String, String>,
    /// The integration that observes sessions started from this profile.
    #[serde(default)]
    pub adapter: Option<String>,
    /// False for a profile imported from a file until the user has reviewed it;
    /// no session starts from an unverified profile.
    #[serde(default = "verified_by_default")]
    pub verified: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

const fn verified_by_default() -> bool {
    true
}

impl fmt::Debug for AgentProfile {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("AgentProfile")
            .field("id", &self.id)
            .field("name", &self.name)
            .field("command", &self.command)
            .field("args", &self.args)
            .field("env", &EnvNames(&self.env))
            .field("adapter", &self.adapter)
            .field("verified", &self.verified)
            .field("created_at", &self.created_at)
            .field("updated_at", &self.updated_at)
            .finish()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionStatus {
    Starting,
    Running,
    Stopping,
    Exited,
    Failed,
    Interrupted,
}

impl SessionStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Starting => "starting",
            Self::Running => "running",
            Self::Stopping => "stopping",
            Self::Exited => "exited",
            Self::Failed => "failed",
            Self::Interrupted => "interrupted",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        [
            Self::Starting,
            Self::Running,
            Self::Stopping,
            Self::Exited,
            Self::Failed,
            Self::Interrupted,
        ]
        .into_iter()
        .find(|status| status.as_str() == value)
    }

    pub const fn is_active(self) -> bool {
        matches!(self, Self::Starting | Self::Running | Self::Stopping)
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LaunchConfiguration {
    pub profile_id: Option<ProfileId>,
    pub profile_name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
}

impl LaunchConfiguration {
    pub fn from_profile(profile: &AgentProfile) -> Self {
        Self {
            profile_id: Some(profile.id.clone()),
            profile_name: profile.name.clone(),
            command: profile.command.clone(),
            args: profile.args.clone(),
            env: profile.env.clone(),
        }
    }
}

impl fmt::Debug for LaunchConfiguration {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("LaunchConfiguration")
            .field("profile_id", &self.profile_id)
            .field("profile_name", &self.profile_name)
            .field("command", &self.command)
            .field("args", &self.args)
            .field("env", &EnvNames(&self.env))
            .finish()
    }
}

fn launch_without_values<S: Serializer>(
    config: &LaunchConfiguration,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    #[derive(Serialize)]
    struct Public<'a> {
        profile_id: &'a Option<ProfileId>,
        profile_name: &'a str,
        command: &'a str,
        args: &'a [String],
        env: EnvNames<'a>,
    }
    Public {
        profile_id: &config.profile_id,
        profile_name: &config.profile_name,
        command: &config.command,
        args: &config.args,
        env: EnvNames(&config.env),
    }
    .serialize(serializer)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Session {
    pub id: SessionId,
    pub project_id: ProjectId,
    pub agent_profile_id: Option<ProfileId>,
    pub name: String,
    #[serde(serialize_with = "launch_without_values")]
    pub launch_configuration: LaunchConfiguration,
    pub cwd: String,
    #[serde(default)]
    pub repository_id: Option<RepositoryId>,
    #[serde(default)]
    pub worktree_id: Option<WorktreeId>,
    pub status: SessionStatus,
    pub error: Option<String>,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub exit_code: Option<i64>,
    pub exit_signal: Option<String>,
    pub process_id: Option<u32>,
    #[serde(default)]
    pub position: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statuses_round_trip_through_their_names() {
        for status in [
            SessionStatus::Starting,
            SessionStatus::Running,
            SessionStatus::Stopping,
            SessionStatus::Exited,
            SessionStatus::Failed,
            SessionStatus::Interrupted,
        ] {
            assert_eq!(SessionStatus::parse(status.as_str()), Some(status));
            assert_eq!(
                serde_json::to_string(&status).unwrap(),
                format!("\"{}\"", status.as_str())
            );
        }
        assert_eq!(SessionStatus::parse("thinking"), None);
    }

    #[test]
    fn environment_values_stay_out_of_api_output_and_debug_logs() {
        let profile = AgentProfile {
            id: "codex".into(),
            name: "Codex".into(),
            command: "codex".into(),
            args: vec!["--model".into()],
            env: BTreeMap::from([("OPENAI_API_KEY".into(), "sk-secret-value".into())]),
            adapter: None,
            verified: true,
            created_at: 1,
            updated_at: 1,
        };
        let launch = LaunchConfiguration::from_profile(&profile);
        let session = Session {
            id: Uuid::nil(),
            project_id: Uuid::nil(),
            agent_profile_id: Some("codex".into()),
            name: "Codex".into(),
            launch_configuration: launch.clone(),
            cwd: "/work".into(),
            repository_id: None,
            worktree_id: None,
            status: SessionStatus::Running,
            error: None,
            started_at: None,
            ended_at: None,
            exit_code: None,
            exit_signal: None,
            process_id: None,
            position: 0,
            created_at: 1,
            updated_at: 1,
        };
        let profile_json = serde_json::to_value(&profile).unwrap();
        assert_eq!(
            profile_json["env"],
            serde_json::json!({ "OPENAI_API_KEY": null })
        );
        let session_json = serde_json::to_value(&session).unwrap();
        assert_eq!(
            session_json["launch_configuration"]["env"],
            serde_json::json!({ "OPENAI_API_KEY": null })
        );
        assert_eq!(session_json["launch_configuration"]["command"], "codex");
        for text in [
            profile_json.to_string(),
            session_json.to_string(),
            format!("{profile:?}"),
            format!("{launch:?}"),
            format!("{session:?}"),
        ] {
            assert!(!text.contains("sk-secret-value"), "{text}");
            assert!(text.contains("OPENAI_API_KEY"), "{text}");
        }
        let stored = serde_json::to_string(&launch).unwrap();
        assert!(stored.contains("sk-secret-value"));
        assert_eq!(
            serde_json::from_str::<LaunchConfiguration>(&stored).unwrap(),
            launch
        );
    }

    #[test]
    fn worktree_origins_round_trip_through_their_names() {
        for origin in [WorktreeOrigin::Imported, WorktreeOrigin::Managed] {
            assert_eq!(WorktreeOrigin::parse(origin.as_str()), Some(origin));
            assert_eq!(
                serde_json::to_string(&origin).unwrap(),
                format!("\"{}\"", origin.as_str())
            );
        }
        assert_eq!(WorktreeOrigin::parse("cloned"), None);
    }

    #[test]
    fn only_live_processes_are_active() {
        assert!(SessionStatus::Running.is_active());
        assert!(SessionStatus::Stopping.is_active());
        assert!(!SessionStatus::Exited.is_active());
        assert!(!SessionStatus::Interrupted.is_active());
    }
}
