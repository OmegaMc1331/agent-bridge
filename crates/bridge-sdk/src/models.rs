//! What the integration API returns. Fields a later minor version adds are
//! ignored, and names of kinds, states and statuses are kept as text so a
//! newer Agent Bridge does not break an older client.

use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Caller {
    pub kind: String,
    #[serde(default)]
    pub token_id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    pub scopes: Vec<String>,
    pub resources: serde_json::Value,
    #[serde(default)]
    pub expires_at: Option<i64>,
    #[serde(default)]
    pub adapter: Option<String>,
    #[serde(default)]
    pub session_id: Option<Uuid>,
    #[serde(default)]
    pub execution_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Info {
    pub product: String,
    pub product_version: String,
    pub api_version: String,
    /// The versions of the API this Agent Bridge speaks; empty before 0.5.1.
    #[serde(default)]
    pub api_versions: Vec<String>,
    pub adapter_protocol_version: String,
    pub caller: Caller,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScopeGrant {
    pub scope: String,
    pub description: String,
    pub grantable: bool,
    pub granted: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Endpoint {
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub scope: Option<String>,
    pub allowed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InstalledIntegration {
    pub id: String,
    pub version: String,
    pub status: String,
    pub adapter: bool,
    pub protocol_version: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Capabilities {
    pub product_version: String,
    pub api_version: String,
    pub adapter_protocol_version: String,
    pub scopes: Vec<ScopeGrant>,
    pub endpoints: Vec<Endpoint>,
    pub event_kinds: Vec<String>,
    pub categories: Vec<String>,
    pub severities: Vec<String>,
    pub agent_event_types: Vec<String>,
    pub agent_states: Vec<String>,
    #[serde(default)]
    pub agent_event_details: std::collections::BTreeMap<String, Vec<String>>,
    pub limits: Limits,
    #[serde(default)]
    pub integrations: Vec<InstalledIntegration>,
}

impl Capabilities {
    pub fn granted(&self, scope: &str) -> bool {
        self.scopes
            .iter()
            .any(|grant| grant.scope == scope && grant.granted)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct List<T> {
    pub items: Vec<T>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Project {
    pub id: Uuid,
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub repository_id: Option<Uuid>,
    #[serde(default)]
    pub favorite: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Repository {
    pub id: Uuid,
    pub common_dir: String,
    #[serde(default)]
    pub project_ids: Vec<Uuid>,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Worktree {
    pub id: Uuid,
    pub project_id: Uuid,
    pub repository_id: Uuid,
    pub name: String,
    pub path: String,
    pub origin: String,
    #[serde(default)]
    pub missing: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorktreeStatus {
    pub worktree_id: Uuid,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub oid: Option<String>,
    #[serde(default)]
    pub upstream: Option<String>,
    #[serde(default)]
    pub ahead: Option<u32>,
    #[serde(default)]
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Terminal {
    pub activity: String,
    pub unread: bool,
    #[serde(default)]
    pub last_output_at: Option<i64>,
    #[serde(default)]
    pub last_input_at: Option<i64>,
}

/// What an agent says it is doing, as its adapter reported it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentReport {
    pub state: String,
    pub source: String,
    pub adapter: String,
    pub execution_id: Uuid,
    pub last_event: String,
    pub received_at: i64,
    #[serde(default)]
    pub reported_at: Option<i64>,
    pub valid_until: i64,
    pub freshness: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Session {
    pub id: Uuid,
    pub name: String,
    pub project_id: Uuid,
    #[serde(default)]
    pub repository_id: Option<Uuid>,
    #[serde(default)]
    pub worktree_id: Option<Uuid>,
    #[serde(default)]
    pub profile_id: Option<String>,
    pub profile_name: String,
    pub program: String,
    pub status: String,
    pub terminal: Terminal,
    pub agent_state: String,
    #[serde(default)]
    pub agent: Option<AgentReport>,
    #[serde(default)]
    pub execution_id: Option<Uuid>,
    #[serde(default)]
    pub started_at: Option<i64>,
    #[serde(default)]
    pub ended_at: Option<i64>,
    #[serde(default)]
    pub exit_code: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Execution {
    pub id: Uuid,
    pub session_id: Uuid,
    pub number: i64,
    pub session_name: String,
    #[serde(default)]
    pub project_id: Option<Uuid>,
    #[serde(default)]
    pub worktree_id: Option<Uuid>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub profile_name: String,
    #[serde(default)]
    pub program: String,
    pub state: String,
    #[serde(default)]
    pub stop_reason: Option<String>,
    #[serde(default)]
    pub exit_code: Option<i64>,
    pub started_at: i64,
    #[serde(default)]
    pub ended_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Sample {
    pub at: i64,
    #[serde(default)]
    pub cpu_percent: Option<f64>,
    #[serde(default)]
    pub memory_bytes: Option<u64>,
    #[serde(default)]
    pub processes: u32,
    #[serde(default)]
    pub reading: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Metrics {
    pub session_id: Uuid,
    #[serde(default)]
    pub execution_id: Option<Uuid>,
    pub range: String,
    pub enabled: bool,
    #[serde(default)]
    pub latest: Option<Sample>,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub points: Vec<Sample>,
    pub interval_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Event {
    pub id: Uuid,
    /// Counts every event of the computer, so it is given only to tokens
    /// that reach every resource. Page and resume with [`Event::id`].
    #[serde(default)]
    pub sequence: Option<i64>,
    pub occurred_at: i64,
    pub kind: String,
    pub category: String,
    pub source: String,
    pub severity: String,
    #[serde(default)]
    pub project_id: Option<Uuid>,
    #[serde(default)]
    pub repository_id: Option<Uuid>,
    #[serde(default)]
    pub worktree_id: Option<Uuid>,
    #[serde(default)]
    pub session_id: Option<Uuid>,
    #[serde(default)]
    pub execution_id: Option<Uuid>,
    #[serde(default)]
    pub subject: Option<String>,
    pub summary: String,
    #[serde(default)]
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EventPage {
    pub events: Vec<Event>,
    /// Pass as [`crate::Cursor::Before`] to read older events.
    #[serde(default)]
    pub before_id: Option<Uuid>,
    /// Pass as [`crate::Cursor::After`] to read newer events.
    #[serde(default)]
    pub after_id: Option<Uuid>,
    pub more: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Notification {
    pub id: Uuid,
    #[serde(default)]
    pub event_id: Option<Uuid>,
    #[serde(default)]
    pub event_sequence: Option<i64>,
    pub kind: String,
    pub severity: String,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub project_id: Option<Uuid>,
    #[serde(default)]
    pub worktree_id: Option<Uuid>,
    #[serde(default)]
    pub session_id: Option<Uuid>,
    #[serde(default)]
    pub execution_id: Option<Uuid>,
    pub created_at: i64,
    #[serde(default)]
    pub read_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NotificationPage {
    pub items: Vec<Notification>,
    /// Pass as [`crate::NotificationFilter::before`] to read older ones.
    #[serde(default)]
    pub before_id: Option<Uuid>,
    pub more: bool,
}

/// The answer to an agent event: whether it changed the agent state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Receipt {
    pub status: String,
    pub event_id: Uuid,
    pub state: String,
}
