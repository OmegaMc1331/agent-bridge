use bridge_core::model::{ProjectId, RepositoryId, SessionId, WorktreeId, now_ms};
use bridge_core::supervision::{
    AgentEventType, AgentState, Category, EventKind, EventPayload, EventSource, Execution,
    MAX_SUMMARY_CHARS, Metric, Severity, StopReason, SupervisionEvent, bounded,
};
use uuid::Uuid;

#[derive(Debug, Clone, Default)]
pub struct Subject {
    pub project_id: Option<ProjectId>,
    pub repository_id: Option<RepositoryId>,
    pub worktree_id: Option<WorktreeId>,
    pub session_id: Option<SessionId>,
    pub execution_id: Option<Uuid>,
    pub name: Option<String>,
}

impl Subject {
    pub fn of_execution(execution: &Execution) -> Self {
        Self {
            project_id: execution.project_id,
            repository_id: execution.repository_id,
            worktree_id: execution.worktree_id,
            session_id: Some(execution.session_id),
            execution_id: Some(execution.id),
            name: Some(execution.session_name.clone()),
        }
    }
}

pub fn event(kind: EventKind, subject: Subject, payload: EventPayload) -> SupervisionEvent {
    SupervisionEvent {
        id: Uuid::new_v4(),
        sequence: 0,
        occurred_at: now_ms(),
        kind,
        category: kind.category(),
        source: source_of(kind),
        severity: severity_of(kind, &payload),
        project_id: subject.project_id,
        repository_id: subject.repository_id,
        worktree_id: subject.worktree_id,
        session_id: subject.session_id,
        execution_id: subject.execution_id,
        subject: subject.name.map(|name| bounded(&name, 120)),
        summary: bounded(&summary(kind, &payload), MAX_SUMMARY_CHARS),
        payload,
    }
}

const fn source_of(kind: EventKind) -> EventSource {
    if matches!(kind.category(), Category::Agent) {
        return EventSource::Adapter;
    }
    match kind {
        EventKind::SessionStarted
        | EventKind::SessionStopping
        | EventKind::SessionExited
        | EventKind::SessionFailed
        | EventKind::SessionRestarted => EventSource::Runtime,
        EventKind::SessionInterrupted | EventKind::EventsDropped => EventSource::Daemon,
        EventKind::TerminalUnread | EventKind::TerminalIdle | EventKind::TerminalResumed => {
            EventSource::Terminal
        }
        EventKind::CpuThresholdExceeded
        | EventKind::CpuThresholdRecovered
        | EventKind::MemoryThresholdExceeded
        | EventKind::MemoryThresholdRecovered => EventSource::Sampler,
        EventKind::GitOperationFailed => EventSource::GitOperation,
        EventKind::GitStatusChanged
        | EventKind::GitHeadChanged
        | EventKind::GitBranchChanged
        | EventKind::WorktreeCreated
        | EventKind::WorktreeRemoved
        | EventKind::WorktreeMissing => EventSource::GitMonitor,
        _ => EventSource::Adapter,
    }
}

// An exit the user did not ask for is a warning, not an error: a non-zero code
// says how the process ended, not whether the agent's work failed.
fn severity_of(kind: EventKind, payload: &EventPayload) -> Severity {
    match (kind, payload) {
        (EventKind::SessionExited, EventPayload::Exit { code, reason, .. }) => {
            if reason.requested() || *code == Some(0) {
                Severity::Info
            } else {
                Severity::Warning
            }
        }
        (EventKind::SessionFailed, _) => Severity::Error,
        (
            EventKind::SessionInterrupted
            | EventKind::CpuThresholdExceeded
            | EventKind::MemoryThresholdExceeded
            | EventKind::WorktreeMissing
            | EventKind::GitOperationFailed
            | EventKind::AgentTurnFailed
            | EventKind::EventsDropped,
            _,
        ) => Severity::Warning,
        _ => Severity::Info,
    }
}

pub fn duration_text(seconds: u64) -> String {
    match seconds {
        0..=89 => format!("{seconds} seconds"),
        90..=3569 => {
            let minutes = (seconds + 30) / 60;
            if minutes == 1 {
                "1 minute".to_owned()
            } else {
                format!("{minutes} minutes")
            }
        }
        _ => {
            let hours = (seconds + 1800) / 3600;
            if hours == 1 {
                "1 hour".to_owned()
            } else {
                format!("{hours} hours")
            }
        }
    }
}

fn short(oid: Option<&String>) -> String {
    oid.map_or_else(|| "nothing".to_owned(), |oid| oid.chars().take(8).collect())
}

fn branch(name: Option<&String>) -> String {
    name.map_or_else(|| "a detached HEAD".to_owned(), Clone::clone)
}

fn amount(metric: Metric, value: f64) -> String {
    match metric {
        Metric::Cpu => format!("{value:.0}%"),
        Metric::Memory => format!("{value:.0} MiB"),
    }
}

const fn agent_event_text(event: AgentEventType) -> &'static str {
    match event {
        AgentEventType::AgentConnected => "Agent connected",
        AgentEventType::AgentDisconnected => "Agent disconnected",
        AgentEventType::TurnStarted => "Turn started",
        AgentEventType::TurnCompleted => "Turn completed",
        AgentEventType::TurnFailed => "Turn failed",
        AgentEventType::TurnInterrupted => "Turn interrupted",
        AgentEventType::InputRequested => "Waiting for input",
        AgentEventType::InputReceived => "Input received",
        AgentEventType::ApprovalRequested => "Waiting for approval",
        AgentEventType::ApprovalResolved => "Approval answered",
        AgentEventType::AgentStateChanged => "State changed",
    }
}

pub const fn agent_state_text(state: AgentState) -> &'static str {
    match state {
        AgentState::Unknown => "unknown",
        AgentState::TurnRunning => "turn in progress",
        AgentState::WaitingForInput => "waiting for input",
        AgentState::WaitingForApproval => "waiting for approval",
        AgentState::TurnCompleted => "turn completed",
        AgentState::TurnFailed => "turn failed",
        AgentState::Interrupted => "interrupted",
    }
}

fn agent_summary(
    adapter: &str,
    event: AgentEventType,
    state: AgentState,
    detail: Option<&str>,
) -> String {
    let mut text = if event == AgentEventType::AgentStateChanged {
        format!("State: {}", agent_state_text(state))
    } else {
        agent_event_text(event).to_owned()
    };
    if let Some(detail) = detail {
        text.push_str(&format!(" ({})", detail.replace('_', " ")));
    }
    text.push_str(&format!(", reported by the {adapter} adapter"));
    text
}

pub fn summary(kind: EventKind, payload: &EventPayload) -> String {
    match (kind, payload) {
        (
            _,
            EventPayload::Agent {
                adapter,
                event,
                state,
                detail,
                ..
            },
        ) => agent_summary(adapter, *event, *state, detail.as_deref()),
        (EventKind::SessionStarted, EventPayload::Started { program, number }) => {
            format!("Started {program} (run {number})")
        }
        (EventKind::SessionStopping, _) => "Stop requested by the user".to_owned(),
        (
            EventKind::SessionExited,
            EventPayload::Exit {
                code,
                signal,
                reason,
            },
        ) => {
            let ending = match (code, signal) {
                (_, Some(signal)) => format!("ended by signal {signal}"),
                (Some(code), None) => format!("exited with code {code}"),
                (None, None) => "ended".to_owned(),
            };
            match reason {
                StopReason::UserStop => format!("Stopped by the user; the process {ending}"),
                StopReason::Restart => format!("Stopped for a restart; the process {ending}"),
                StopReason::DaemonShutdown => {
                    format!("Stopped when Agent Bridge shut down; the process {ending}")
                }
                _ => format!("Process {ending}"),
            }
        }
        (EventKind::SessionFailed, EventPayload::LaunchFailed { reason }) => {
            format!("Could not start: {reason}")
        }
        (EventKind::SessionInterrupted, _) => {
            "Agent Bridge stopped before the end of this run was observed".to_owned()
        }
        (EventKind::SessionRestarted, _) => "Restarted by the user".to_owned(),
        (EventKind::TerminalUnread, _) => "New output not yet viewed".to_owned(),
        (EventKind::TerminalIdle, EventPayload::Silence { seconds }) => {
            format!("No output for {}", duration_text(*seconds))
        }
        (EventKind::TerminalResumed, EventPayload::Silence { seconds }) => {
            format!(
                "Output resumed after {} without output",
                duration_text(*seconds)
            )
        }
        (
            EventKind::CpuThresholdExceeded | EventKind::MemoryThresholdExceeded,
            EventPayload::Threshold {
                metric,
                value,
                threshold,
                sustained_seconds,
                ..
            },
        ) => format!(
            "{} above {} for {} ({} now)",
            if *metric == Metric::Cpu {
                "CPU"
            } else {
                "Memory"
            },
            amount(*metric, *threshold),
            duration_text(*sustained_seconds),
            amount(*metric, *value)
        ),
        (
            EventKind::CpuThresholdRecovered | EventKind::MemoryThresholdRecovered,
            EventPayload::Threshold {
                metric,
                value,
                threshold,
                ..
            },
        ) => format!(
            "{} back below {} ({} now)",
            if *metric == Metric::Cpu {
                "CPU"
            } else {
                "Memory"
            },
            amount(*metric, *threshold),
            amount(*metric, *value)
        ),
        (
            EventKind::GitStatusChanged,
            EventPayload::GitStatus {
                staged,
                unstaged,
                untracked,
                conflicted,
            },
        ) => {
            let mut text = format!(
                "Working tree changed: {staged} staged, {unstaged} unstaged, {untracked} untracked"
            );
            if *conflicted > 0 {
                text.push_str(&format!(", {conflicted} conflicted"));
            }
            text
        }
        (EventKind::GitHeadChanged, EventPayload::GitHead { from, to }) => {
            format!(
                "HEAD moved from {} to {}",
                short(from.as_ref()),
                short(to.as_ref())
            )
        }
        (EventKind::GitBranchChanged, EventPayload::GitBranch { from, to }) => format!(
            "Checked out {} instead of {}",
            branch(to.as_ref()),
            branch(from.as_ref())
        ),
        (EventKind::WorktreeCreated, _) => "Working tree added".to_owned(),
        (EventKind::WorktreeRemoved, _) => "Working tree removed".to_owned(),
        (EventKind::WorktreeMissing, _) => "The working tree folder is missing".to_owned(),
        (
            EventKind::GitOperationFailed,
            EventPayload::GitOperation {
                operation, code, ..
            },
        ) => {
            format!(
                "Git operation {} failed ({})",
                operation.replace('_', " "),
                code.replace('_', " ")
            )
        }
        (EventKind::EventsDropped, EventPayload::Dropped { count }) => {
            format!("{count} supervision events were dropped while the journal was full")
        }
        (kind, _) => kind.as_str().replace('_', " "),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exits_are_described_by_how_they_ended_and_who_asked() {
        let exit = |code, reason| EventPayload::Exit {
            code,
            signal: None,
            reason,
        };
        let stopped = event(
            EventKind::SessionExited,
            Subject::default(),
            exit(Some(1), StopReason::UserStop),
        );
        assert_eq!(
            stopped.severity,
            Severity::Info,
            "a stop the user asked for is not a crash"
        );
        assert!(stopped.summary.starts_with("Stopped by the user"));
        let crashed = event(
            EventKind::SessionExited,
            Subject::default(),
            exit(Some(3), StopReason::ProcessExit),
        );
        assert_eq!(crashed.severity, Severity::Warning);
        assert_eq!(crashed.summary, "Process exited with code 3");
        let finished = event(
            EventKind::SessionExited,
            Subject::default(),
            exit(Some(0), StopReason::ProcessExit),
        );
        assert_eq!(finished.severity, Severity::Info);
        assert_eq!(finished.summary, "Process exited with code 0");
    }

    #[test]
    fn silence_is_described_as_silence() {
        let idle = event(
            EventKind::TerminalIdle,
            Subject::default(),
            EventPayload::Silence { seconds: 300 },
        );
        assert_eq!(idle.summary, "No output for 5 minutes");
        assert_eq!(idle.severity, Severity::Info);
        assert_eq!(duration_text(30), "30 seconds");
        assert_eq!(duration_text(60 * 60), "1 hour");
    }
}
