use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub type ProjectId = Uuid;
pub type SessionId = Uuid;
pub type ProfileId = String;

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
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentProfile {
    pub id: ProfileId,
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub created_at: i64,
    pub updated_at: i64,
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Session {
    pub id: SessionId,
    pub project_id: ProjectId,
    pub agent_profile_id: Option<ProfileId>,
    pub name: String,
    pub launch_configuration: LaunchConfiguration,
    pub cwd: String,
    pub status: SessionStatus,
    pub error: Option<String>,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub exit_code: Option<i64>,
    pub exit_signal: Option<String>,
    pub process_id: Option<u32>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Layout {
    #[default]
    Single,
    Split,
    Quad,
}

impl Layout {
    pub const fn pane_count(self) -> usize {
        match self {
            Self::Single => 1,
            Self::Split => 2,
            Self::Quad => 4,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PaneSizes {
    pub split: f64,
    pub quad_columns: f64,
    pub quad_rows: f64,
}

impl Default for PaneSizes {
    fn default() -> Self {
        Self {
            split: 0.5,
            quad_columns: 0.5,
            quad_rows: 0.5,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CursorStyle {
    #[default]
    Block,
    Bar,
    Underline,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Preferences {
    pub terminal_font_size: u8,
    pub terminal_line_height: u8,
    pub terminal_cursor_style: CursorStyle,
    pub terminal_cursor_blink: bool,
    pub terminal_scrollback: u32,
    pub confirm_before_stop: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            terminal_font_size: 13,
            terminal_line_height: 12,
            terminal_cursor_style: CursorStyle::Block,
            terminal_cursor_blink: true,
            terminal_scrollback: 5000,
            confirm_before_stop: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct WorkspaceState {
    pub selected_project: Option<ProjectId>,
    pub selected_session: Option<SessionId>,
    pub layout: Layout,
    pub panes: Vec<Option<SessionId>>,
    pub pane_sizes: PaneSizes,
    pub maximized_pane: Option<usize>,
    pub collapsed_projects: Vec<ProjectId>,
    pub preferences: Preferences,
}

impl Default for WorkspaceState {
    fn default() -> Self {
        Self {
            selected_project: None,
            selected_session: None,
            layout: Layout::Single,
            panes: vec![None],
            pane_sizes: PaneSizes::default(),
            maximized_pane: None,
            collapsed_projects: Vec::new(),
            preferences: Preferences::default(),
        }
    }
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
    fn only_live_processes_are_active() {
        assert!(SessionStatus::Running.is_active());
        assert!(SessionStatus::Stopping.is_active());
        assert!(!SessionStatus::Exited.is_active());
        assert!(!SessionStatus::Interrupted.is_active());
    }

    #[test]
    fn workspace_state_fills_missing_fields_with_defaults() {
        let state: WorkspaceState = serde_json::from_str(r#"{"layout":"quad"}"#).unwrap();
        assert_eq!(state.layout, Layout::Quad);
        assert_eq!(state.preferences, Preferences::default());
        assert_eq!(state.pane_sizes, PaneSizes::default());
    }
}
