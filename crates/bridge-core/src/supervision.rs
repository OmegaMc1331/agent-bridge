use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::model::{ProfileId, ProjectId, RepositoryId, SessionId, WorktreeId};

pub type ExecutionId = Uuid;
pub type EventId = Uuid;
pub type NotificationId = Uuid;
pub type RuleId = Uuid;

pub const MAX_SUMMARY_CHARS: usize = 200;
pub const MAX_DETAIL_CHARS: usize = 300;

macro_rules! named {
    ($(#[$meta:meta])* $name:ident { $($variant:ident => $text:literal),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        #[serde(rename_all = "snake_case")]
        pub enum $name {
            $($variant),+
        }

        impl $name {
            pub const ALL: &'static [Self] = &[$(Self::$variant),+];

            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $text),+
                }
            }

            pub fn parse(value: &str) -> Option<Self> {
                Self::ALL.iter().copied().find(|item| item.as_str() == value)
            }
        }
    };
}

named!(ExecutionState {
    Running => "running",
    Exited => "exited",
    Failed => "failed",
    Interrupted => "interrupted",
});

named!(StopReason {
    UserStop => "user_stop",
    Restart => "restart",
    DaemonShutdown => "daemon_shutdown",
    ProcessExit => "process_exit",
    LaunchFailed => "launch_failed",
    DaemonLost => "daemon_lost",
});

impl StopReason {
    pub const fn requested(self) -> bool {
        matches!(self, Self::UserStop | Self::Restart | Self::DaemonShutdown)
    }
}

named!(Severity {
    Info => "info",
    Warning => "warning",
    Error => "error",
});

named!(Category {
    Process => "process",
    Terminal => "terminal",
    Resources => "resources",
    Git => "git",
    Agent => "agent",
    Supervision => "supervision",
});

named!(EventSource {
    Runtime => "runtime",
    Terminal => "terminal",
    Sampler => "sampler",
    GitMonitor => "git_monitor",
    GitOperation => "git_operation",
    Adapter => "adapter",
    Daemon => "daemon",
});

named!(EventKind {
    SessionStarted => "session_started",
    SessionStopping => "session_stopping",
    SessionExited => "session_exited",
    SessionFailed => "session_failed",
    SessionInterrupted => "session_interrupted",
    SessionRestarted => "session_restarted",
    TerminalUnread => "terminal_unread",
    TerminalIdle => "terminal_idle",
    TerminalResumed => "terminal_resumed",
    CpuThresholdExceeded => "cpu_threshold_exceeded",
    CpuThresholdRecovered => "cpu_threshold_recovered",
    MemoryThresholdExceeded => "memory_threshold_exceeded",
    MemoryThresholdRecovered => "memory_threshold_recovered",
    GitStatusChanged => "git_status_changed",
    GitHeadChanged => "git_head_changed",
    GitBranchChanged => "git_branch_changed",
    WorktreeCreated => "worktree_created",
    WorktreeRemoved => "worktree_removed",
    WorktreeMissing => "worktree_missing",
    GitOperationFailed => "git_operation_failed",
    AgentConnected => "agent_connected",
    AgentDisconnected => "agent_disconnected",
    AgentTurnStarted => "agent_turn_started",
    AgentTurnCompleted => "agent_turn_completed",
    AgentTurnFailed => "agent_turn_failed",
    AgentTurnInterrupted => "agent_turn_interrupted",
    AgentInputRequested => "agent_input_requested",
    AgentInputReceived => "agent_input_received",
    AgentApprovalRequested => "agent_approval_requested",
    AgentApprovalResolved => "agent_approval_resolved",
    AgentStateChanged => "agent_state_changed",
    EventsDropped => "events_dropped",
});

// What an agent says it is doing, as reported by an adapter. Agent Bridge never
// works it out from what a terminal prints.
named!(AgentState {
    Unknown => "unknown",
    TurnRunning => "turn_running",
    WaitingForInput => "waiting_for_input",
    WaitingForApproval => "waiting_for_approval",
    TurnCompleted => "turn_completed",
    TurnFailed => "turn_failed",
    Interrupted => "interrupted",
});

// The events of the adapter protocol, version 1.
named!(AgentEventType {
    AgentConnected => "agent_connected",
    AgentDisconnected => "agent_disconnected",
    TurnStarted => "turn_started",
    TurnCompleted => "turn_completed",
    TurnFailed => "turn_failed",
    TurnInterrupted => "turn_interrupted",
    InputRequested => "input_requested",
    InputReceived => "input_received",
    ApprovalRequested => "approval_requested",
    ApprovalResolved => "approval_resolved",
    AgentStateChanged => "agent_state_changed",
});

impl AgentEventType {
    pub const fn kind(self) -> EventKind {
        match self {
            Self::AgentConnected => EventKind::AgentConnected,
            Self::AgentDisconnected => EventKind::AgentDisconnected,
            Self::TurnStarted => EventKind::AgentTurnStarted,
            Self::TurnCompleted => EventKind::AgentTurnCompleted,
            Self::TurnFailed => EventKind::AgentTurnFailed,
            Self::TurnInterrupted => EventKind::AgentTurnInterrupted,
            Self::InputRequested => EventKind::AgentInputRequested,
            Self::InputReceived => EventKind::AgentInputReceived,
            Self::ApprovalRequested => EventKind::AgentApprovalRequested,
            Self::ApprovalResolved => EventKind::AgentApprovalResolved,
            Self::AgentStateChanged => EventKind::AgentStateChanged,
        }
    }

    /// The state an event leaves the agent in; `None` keeps the state given
    /// with `agent_state_changed`.
    pub const fn state(self) -> Option<AgentState> {
        match self {
            Self::AgentConnected | Self::AgentDisconnected => Some(AgentState::Unknown),
            Self::TurnStarted | Self::InputReceived | Self::ApprovalResolved => {
                Some(AgentState::TurnRunning)
            }
            Self::TurnCompleted => Some(AgentState::TurnCompleted),
            Self::TurnFailed => Some(AgentState::TurnFailed),
            Self::TurnInterrupted => Some(AgentState::Interrupted),
            Self::InputRequested => Some(AgentState::WaitingForInput),
            Self::ApprovalRequested => Some(AgentState::WaitingForApproval),
            Self::AgentStateChanged => None,
        }
    }
}

impl EventKind {
    pub const fn category(self) -> Category {
        match self {
            Self::SessionStarted
            | Self::SessionStopping
            | Self::SessionExited
            | Self::SessionFailed
            | Self::SessionInterrupted
            | Self::SessionRestarted => Category::Process,
            Self::TerminalUnread | Self::TerminalIdle | Self::TerminalResumed => Category::Terminal,
            Self::CpuThresholdExceeded
            | Self::CpuThresholdRecovered
            | Self::MemoryThresholdExceeded
            | Self::MemoryThresholdRecovered => Category::Resources,
            Self::GitStatusChanged
            | Self::GitHeadChanged
            | Self::GitBranchChanged
            | Self::WorktreeCreated
            | Self::WorktreeRemoved
            | Self::WorktreeMissing
            | Self::GitOperationFailed => Category::Git,
            Self::AgentConnected
            | Self::AgentDisconnected
            | Self::AgentTurnStarted
            | Self::AgentTurnCompleted
            | Self::AgentTurnFailed
            | Self::AgentTurnInterrupted
            | Self::AgentInputRequested
            | Self::AgentInputReceived
            | Self::AgentApprovalRequested
            | Self::AgentApprovalResolved
            | Self::AgentStateChanged => Category::Agent,
            Self::EventsDropped => Category::Supervision,
        }
    }

    // Lifecycle transitions are not dropped when the journal is full; they wait
    // in a bounded overflow instead.
    pub const fn essential(self) -> bool {
        matches!(self.category(), Category::Process | Category::Supervision)
            || matches!(
                self,
                Self::WorktreeRemoved | Self::WorktreeMissing | Self::GitOperationFailed
            )
    }
}

named!(Metric {
    Cpu => "cpu",
    Memory => "memory",
});

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum EventPayload {
    None,
    Started {
        program: String,
        number: i64,
    },
    Exit {
        code: Option<i64>,
        signal: Option<String>,
        reason: StopReason,
    },
    LaunchFailed {
        reason: String,
    },
    Silence {
        seconds: u64,
    },
    Threshold {
        metric: Metric,
        value: f64,
        threshold: f64,
        sustained_seconds: u64,
        rule_id: RuleId,
    },
    GitStatus {
        staged: u64,
        unstaged: u64,
        untracked: u64,
        conflicted: u64,
    },
    GitHead {
        from: Option<String>,
        to: Option<String>,
    },
    GitBranch {
        from: Option<String>,
        to: Option<String>,
    },
    GitOperation {
        operation_id: Uuid,
        operation: String,
        code: String,
    },
    Dropped {
        count: u64,
    },
    Agent {
        adapter: String,
        event: AgentEventType,
        state: AgentState,
        /// One value of the closed list the protocol allows for this event,
        /// such as the category of an approval request; never free text.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
        /// When the adapter says it happened; shown, never trusted.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reported_at: Option<i64>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SupervisionEvent {
    pub id: EventId,
    pub sequence: i64,
    pub occurred_at: i64,
    pub kind: EventKind,
    pub category: Category,
    pub source: EventSource,
    pub severity: Severity,
    pub project_id: Option<ProjectId>,
    pub repository_id: Option<RepositoryId>,
    pub worktree_id: Option<WorktreeId>,
    pub session_id: Option<SessionId>,
    pub execution_id: Option<ExecutionId>,
    pub subject: Option<String>,
    pub summary: String,
    pub payload: EventPayload,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Execution {
    pub id: ExecutionId,
    pub session_id: SessionId,
    pub number: i64,
    pub session_name: String,
    pub project_id: Option<ProjectId>,
    pub repository_id: Option<RepositoryId>,
    pub worktree_id: Option<WorktreeId>,
    pub worktree_path: Option<String>,
    pub branch: Option<String>,
    pub profile_id: Option<ProfileId>,
    pub profile_name: String,
    pub program: String,
    pub process_id: Option<u32>,
    pub state: ExecutionState,
    pub stop_reason: Option<StopReason>,
    pub exit_code: Option<i64>,
    pub exit_signal: Option<String>,
    pub error: Option<String>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Notification {
    pub id: NotificationId,
    pub event_id: Option<EventId>,
    pub event_sequence: Option<i64>,
    pub rule_id: Option<RuleId>,
    pub kind: EventKind,
    pub severity: Severity,
    pub title: String,
    pub body: String,
    pub project_id: Option<ProjectId>,
    pub worktree_id: Option<WorktreeId>,
    pub session_id: Option<SessionId>,
    pub execution_id: Option<ExecutionId>,
    pub desktop: bool,
    pub created_at: i64,
    pub read_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RuleTrigger {
    ProcessFailed,
    ProcessStopped,
    UnreadOutput,
    Silence,
    ActivityResumed,
    CpuAbove { percent: f64, seconds: u64 },
    MemoryAbove { mib: f64, seconds: u64 },
    GitChanged,
    GitOperationFailed,
    WorktreeMissing,
    AgentTurnCompleted,
    AgentTurnFailed,
    AgentInputRequested,
    AgentApprovalRequested,
}

named!(ScopeKind {
    All => "all",
    Project => "project",
    Worktree => "worktree",
    Profile => "profile",
    Session => "session",
});

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuleScope {
    pub kind: ScopeKind,
    #[serde(default)]
    pub id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NotificationRule {
    pub id: RuleId,
    pub name: String,
    pub trigger: RuleTrigger,
    pub scope: RuleScope,
    pub center: bool,
    pub desktop: bool,
    pub enabled: bool,
    pub cooldown_seconds: u64,
    pub builtin: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

pub fn bounded(text: &str, limit: usize) -> String {
    let mut chars = text.chars().filter(|char| !char.is_control());
    let mut out: String = chars.by_ref().take(limit).collect();
    if chars.next().is_some() {
        out.push('…');
    }
    out
}

pub fn program_name(command: &str) -> String {
    let name = command
        .rsplit(['/', '\\'])
        .next()
        .filter(|name| !name.is_empty())
        .unwrap_or(command);
    bounded(name, 80)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_round_trip() {
        for kind in EventKind::ALL {
            assert_eq!(EventKind::parse(kind.as_str()), Some(*kind));
            assert_eq!(
                serde_json::to_string(kind).unwrap(),
                format!("\"{}\"", kind.as_str())
            );
        }
        for reason in StopReason::ALL {
            assert_eq!(StopReason::parse(reason.as_str()), Some(*reason));
        }
        assert_eq!(EventKind::parse("thinking"), None);
    }

    #[test]
    fn lifecycle_transitions_are_essential_and_activity_is_not() {
        assert!(EventKind::SessionExited.essential());
        assert!(EventKind::EventsDropped.essential());
        assert!(EventKind::WorktreeMissing.essential());
        assert!(!EventKind::TerminalIdle.essential());
        assert!(!EventKind::GitStatusChanged.essential());
        assert!(!EventKind::CpuThresholdExceeded.essential());
    }

    #[test]
    fn programs_keep_only_their_name() {
        assert_eq!(program_name("/usr/local/bin/codex"), "codex");
        assert_eq!(program_name(r"C:\Tools\claude.exe"), "claude.exe");
        assert_eq!(program_name("opencode"), "opencode");
        assert_eq!(bounded("a\u{1b}[31mb", 10), "a[31mb");
        assert_eq!(bounded("abcdef", 3), "abc…");
    }
}
