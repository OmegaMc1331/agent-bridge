use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use bridge_core::model::{ProjectId, RepositoryId, SessionId, WorktreeId, now_ms};
use bridge_core::supervision::{AgentEventType, AgentState, ExecutionId};
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{ADAPTER_PROTOCOL_VERSION, ADAPTER_TOKEN, issue, secret_matches};
use crate::error::ApiError;

/// A credential lives as long as its run, and never longer than this.
const MAX_LIFETIME: Duration = Duration::from_secs(7 * 24 * 60 * 60);
/// An agent state not confirmed for this long is shown as stale.
pub const STALE_AFTER_MS: i64 = 15 * 60 * 1000;
const RECEIPTS_PER_RUN: usize = 1024;
const MAX_RUNS: usize = 512;

/// What one run may report, and for whom. It is made when a run of a session
/// whose profile uses an enabled adapter starts, given to that process only
/// through its environment, kept in memory only, and revoked when the run ends.
pub struct Credential {
    pub id: String,
    secret_hash: String,
    pub adapter: String,
    pub session_id: SessionId,
    pub execution_id: ExecutionId,
    pub project_id: ProjectId,
    pub repository_id: Option<RepositoryId>,
    pub worktree_id: Option<WorktreeId>,
    pub session_name: String,
    instance: Mutex<Option<u64>>,
    revoked: AtomicBool,
    created: Instant,
}

impl Credential {
    pub fn active(&self) -> bool {
        !self.revoked.load(Ordering::Relaxed) && self.created.elapsed() < MAX_LIFETIME
    }

    pub fn instance(&self) -> Option<u64> {
        *self.instance.lock()
    }
}

pub struct Run {
    pub adapter: String,
    pub session_id: SessionId,
    pub execution_id: ExecutionId,
    pub project_id: ProjectId,
    pub repository_id: Option<RepositoryId>,
    pub worktree_id: Option<WorktreeId>,
    pub session_name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentReport {
    pub state: AgentState,
    pub source: &'static str,
    pub adapter: String,
    pub execution_id: ExecutionId,
    pub last_event: AgentEventType,
    pub received_at: i64,
    pub reported_at: Option<i64>,
    pub valid_until: i64,
    pub freshness: &'static str,
}

struct RunState {
    adapter: String,
    session_id: SessionId,
    state: AgentState,
    last_event: Option<AgentEventType>,
    received_at: i64,
    reported_at: Option<i64>,
    last_sequence: Option<u64>,
    receipts: VecDeque<Uuid>,
    seen: HashSet<Uuid>,
}

impl RunState {
    fn report(&self, execution_id: ExecutionId, now: i64) -> Option<AgentReport> {
        let last_event = self.last_event?;
        let valid_until = self.received_at + STALE_AFTER_MS;
        Some(AgentReport {
            state: self.state,
            source: "adapter",
            adapter: self.adapter.clone(),
            execution_id,
            last_event,
            received_at: self.received_at,
            reported_at: self.reported_at,
            valid_until,
            freshness: if now < valid_until { "fresh" } else { "stale" },
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Received {
    /// Applied: the agent state now reflects this event.
    Accepted,
    /// Accepted, but it changed nothing, so nothing was recorded.
    Unchanged,
    /// The same event was received before.
    Duplicate,
    /// Older than an event already applied; it does not change the state.
    Stale,
}

pub struct Applied {
    pub received: Received,
    pub state: AgentState,
    /// Whether to record the event in the supervision journal.
    pub record: bool,
}

#[derive(Default)]
pub struct Credentials {
    by_id: RwLock<HashMap<String, Arc<Credential>>>,
    runs: Mutex<HashMap<ExecutionId, RunState>>,
    issued: AtomicU64,
    refused: AtomicU64,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct CredentialStats {
    pub active: usize,
    pub issued: u64,
    pub refused: u64,
}

impl Credentials {
    pub fn issue(&self, run: Run) -> std::io::Result<(Arc<Credential>, String)> {
        let issued = issue(ADAPTER_TOKEN)?;
        let credential = Arc::new(Credential {
            id: issued.id,
            secret_hash: issued.secret_hash,
            adapter: run.adapter,
            session_id: run.session_id,
            execution_id: run.execution_id,
            project_id: run.project_id,
            repository_id: run.repository_id,
            worktree_id: run.worktree_id,
            session_name: run.session_name,
            instance: Mutex::new(None),
            revoked: AtomicBool::new(false),
            created: Instant::now(),
        });
        let mut by_id = self.by_id.write();
        by_id.retain(|_, credential| credential.active());
        by_id.insert(credential.id.clone(), Arc::clone(&credential));
        self.issued.fetch_add(1, Ordering::Relaxed);
        Ok((credential, issued.token))
    }

    pub fn bind(&self, credential: &Credential, instance: u64) {
        *credential.instance.lock() = Some(instance);
    }

    pub fn find(&self, id: &str, secret: &str) -> Option<Arc<Credential>> {
        let credential = self.by_id.read().get(id).cloned();
        let found = credential.filter(|credential| {
            secret_matches(secret, &credential.secret_hash) && credential.active()
        });
        if found.is_none() {
            self.refused.fetch_add(1, Ordering::Relaxed);
        }
        found
    }

    fn revoke_where(&self, matches: impl Fn(&Credential) -> bool) -> usize {
        let mut ended = Vec::new();
        self.by_id.write().retain(|_, credential| {
            if matches(credential) {
                credential.revoked.store(true, Ordering::Relaxed);
                ended.push(credential.execution_id);
                false
            } else {
                true
            }
        });
        let mut runs = self.runs.lock();
        for execution in &ended {
            runs.remove(execution);
        }
        ended.len()
    }

    /// Ends what a run could report: its credential stops working and its
    /// agent state is forgotten, so nothing of it can describe a later run.
    pub fn end_run(&self, session: SessionId, instance: u64) {
        self.revoke_where(|credential| {
            credential.session_id == session && credential.instance() == Some(instance)
        });
    }

    pub fn end_execution(&self, execution: ExecutionId) {
        self.revoke_where(|credential| credential.execution_id == execution);
    }

    /// Used when an adapter is turned off: its runs stop reporting at once.
    pub fn end_adapter(&self, adapter: &str) -> usize {
        self.revoke_where(|credential| credential.adapter == adapter)
    }

    pub fn stats(&self) -> CredentialStats {
        CredentialStats {
            active: self
                .by_id
                .read()
                .values()
                .filter(|credential| credential.active())
                .count(),
            issued: self.issued.load(Ordering::Relaxed),
            refused: self.refused.load(Ordering::Relaxed),
        }
    }

    pub fn report(&self, execution: ExecutionId) -> Option<AgentReport> {
        self.runs
            .lock()
            .get(&execution)?
            .report(execution, now_ms())
    }

    pub fn report_for(&self, session: SessionId) -> Option<AgentReport> {
        let now = now_ms();
        self.runs
            .lock()
            .iter()
            .filter(|(_, run)| run.session_id == session)
            .filter_map(|(execution, run)| run.report(*execution, now))
            .max_by_key(|report| report.received_at)
    }

    pub fn apply(&self, credential: &Credential, event: &AgentEvent) -> Applied {
        let now = now_ms();
        let mut runs = self.runs.lock();
        if runs.len() >= MAX_RUNS && !runs.contains_key(&credential.execution_id) {
            let active: HashSet<ExecutionId> = self
                .by_id
                .read()
                .values()
                .map(|credential| credential.execution_id)
                .collect();
            runs.retain(|execution, _| active.contains(execution));
        }
        let run = runs
            .entry(credential.execution_id)
            .or_insert_with(|| RunState {
                adapter: credential.adapter.clone(),
                session_id: credential.session_id,
                state: AgentState::Unknown,
                last_event: None,
                received_at: now,
                reported_at: None,
                last_sequence: None,
                receipts: VecDeque::new(),
                seen: HashSet::new(),
            });
        if run.seen.contains(&event.event_id) {
            return Applied {
                received: Received::Duplicate,
                state: run.state,
                record: false,
            };
        }
        run.seen.insert(event.event_id);
        run.receipts.push_back(event.event_id);
        if run.receipts.len() > RECEIPTS_PER_RUN
            && let Some(old) = run.receipts.pop_front()
        {
            run.seen.remove(&old);
        }
        if let (Some(sequence), Some(last)) = (event.sequence, run.last_sequence)
            && sequence <= last
        {
            return Applied {
                received: Received::Stale,
                state: run.state,
                record: false,
            };
        }
        if event.sequence.is_some() {
            run.last_sequence = event.sequence;
        }
        let next = match event.event_type {
            AgentEventType::AgentStateChanged => event.payload.state.unwrap_or(AgentState::Unknown),
            AgentEventType::ApprovalResolved if run.state != AgentState::WaitingForApproval => {
                run.received_at = now;
                return Applied {
                    received: Received::Unchanged,
                    state: run.state,
                    record: false,
                };
            }
            other => other.state().unwrap_or(AgentState::Unknown),
        };
        let changed = next != run.state || run.last_event.is_none();
        let distinct = run.last_event != Some(event.event_type);
        run.state = next;
        run.received_at = now;
        run.reported_at = Some(event.occurred_at);
        run.last_event = Some(event.event_type);
        let record = changed || (distinct && event.event_type != AgentEventType::AgentStateChanged);
        Applied {
            received: if record {
                Received::Accepted
            } else {
                Received::Unchanged
            },
            state: next,
            record,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AgentEvent {
    pub protocol_version: String,
    pub event_id: Uuid,
    pub source: String,
    pub session_id: SessionId,
    pub execution_id: ExecutionId,
    pub event_type: AgentEventType,
    pub occurred_at: i64,
    #[serde(default)]
    pub sequence: Option<u64>,
    #[serde(default)]
    pub payload: AgentEventPayload,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AgentEventPayload {
    #[serde(default)]
    pub state: Option<AgentState>,
    #[serde(default)]
    pub detail: Option<String>,
}

/// The only values `detail` may take for each event. Anything else, and any
/// field the protocol does not define, is refused: an adapter cannot pass
/// prompts, tool arguments or messages through.
pub const fn details(event: AgentEventType) -> &'static [&'static str] {
    match event {
        AgentEventType::AgentConnected => &["startup", "resume", "clear", "compact", "fork"],
        AgentEventType::AgentDisconnected => &["exit", "logout", "clear", "resume", "other"],
        AgentEventType::TurnFailed => &[
            "rate_limit",
            "authentication",
            "billing",
            "server_error",
            "tool_error",
            "other",
        ],
        AgentEventType::TurnInterrupted => &["user", "other"],
        AgentEventType::InputRequested => &["prompt", "question", "elicitation", "other"],
        AgentEventType::ApprovalRequested => &[
            "tool_permission",
            "command",
            "file_change",
            "network",
            "other",
        ],
        AgentEventType::ApprovalResolved => &["approved", "denied", "cancelled"],
        _ => &[],
    }
}

fn invalid(message: impl Into<String>) -> ApiError {
    ApiError::bad_request("invalid_agent_event", message)
}

pub fn validate(event: &AgentEvent, credential: &Credential) -> Result<(), ApiError> {
    let major = ADAPTER_PROTOCOL_VERSION.split('.').next().unwrap_or("1");
    let mut version = event.protocol_version.split('.');
    let compatible = version.next() == Some(major)
        && version
            .next()
            .is_some_and(|minor| minor.parse::<u32>().is_ok())
        && version.next().is_none();
    if !compatible {
        return Err(ApiError::bad_request(
            "unsupported_protocol_version",
            format!("this Agent Bridge speaks adapter protocol {ADAPTER_PROTOCOL_VERSION}"),
        ));
    }
    if event.source != credential.adapter
        || event.session_id != credential.session_id
        || event.execution_id != credential.execution_id
    {
        return Err(ApiError::new(
            axum::http::StatusCode::FORBIDDEN,
            "binding_mismatch",
            "this credential reports for one adapter, session and run only",
        ));
    }
    if event.occurred_at <= 0 {
        return Err(invalid("occurred_at must be a time in milliseconds"));
    }
    match (event.event_type, event.payload.state) {
        (AgentEventType::AgentStateChanged, None) => {
            return Err(invalid("agent_state_changed needs payload.state"));
        }
        (AgentEventType::AgentStateChanged, Some(_)) | (_, None) => {}
        (_, Some(_)) => return Err(invalid("only agent_state_changed carries payload.state")),
    }
    if let Some(detail) = &event.payload.detail
        && !details(event.event_type).contains(&detail.as_str())
    {
        return Err(invalid(format!(
            "payload.detail is not one of the values {} allows",
            event.event_type.as_str()
        )));
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Stability {
    Stable,
    Experimental,
}

#[derive(Debug, Clone, Serialize)]
pub struct Capability {
    pub event: AgentEventType,
    pub supported: bool,
    pub source: &'static str,
    pub observed: bool,
}

/// An event an adapter reports, where it comes from in the agent, and whether a real agent was seen
/// sending it during a qualification.
pub struct Support {
    pub event: AgentEventType,
    pub source: &'static str,
    pub observed: bool,
}

const fn seen(event: AgentEventType, source: &'static str) -> Support {
    Support {
        event,
        source,
        observed: true,
    }
}

const fn declared(event: AgentEventType, source: &'static str) -> Support {
    Support {
        event,
        source,
        observed: false,
    }
}

/// An adapter Agent Bridge ships. It only describes what to give a session at
/// launch; it never edits the agent's own configuration.
pub struct BuiltIn {
    pub id: &'static str,
    pub name: &'static str,
    pub agent: &'static str,
    pub programs: &'static [&'static str],
    pub description: &'static str,
    pub stability: Stability,
    pub tested_versions: &'static str,
    pub tested_platforms: &'static str,
    pub mechanism: &'static str,
    pub capabilities: &'static [Support],
    pub received: &'static str,
    pub sent: &'static str,
    pub disable: &'static str,
    pub limitations: &'static str,
}

const CLAUDE_CAPABILITIES: &[Support] = &[
    seen(AgentEventType::AgentConnected, "SessionStart hook"),
    seen(AgentEventType::AgentDisconnected, "SessionEnd hook"),
    seen(AgentEventType::TurnStarted, "UserPromptSubmit hook"),
    seen(AgentEventType::TurnCompleted, "Stop hook"),
    declared(AgentEventType::TurnFailed, "StopFailure hook"),
    declared(
        AgentEventType::InputRequested,
        "Notification hook (idle_prompt, elicitation_dialog)",
    ),
    seen(
        AgentEventType::ApprovalRequested,
        "PermissionRequest hook and Notification hook (permission_prompt)",
    ),
    seen(
        AgentEventType::ApprovalResolved,
        "PostToolUse and PermissionDenied hooks",
    ),
];

// Codex runs its notify program when a turn ends, after an answer and after an error alike, and the
// argument it gives has no field that tells them apart; so the end of a turn is reported as Codex
// waiting at its prompt, never as a completed turn.
const CODEX_CAPABILITIES: &[Support] = &[seen(
    AgentEventType::InputRequested,
    "notify program (agent-turn-complete), after an answer or an error alike",
)];

// OpenCode sends session.idle after an answer and after an interruption alike, and documents no
// event that tells them apart, so the end of a turn is reported as an unknown state, never as a
// completed turn.
const OPENCODE_CAPABILITIES: &[Support] = &[
    seen(AgentEventType::AgentConnected, "plugin loaded"),
    declared(
        AgentEventType::AgentDisconnected,
        "server.instance.disposed event",
    ),
    seen(AgentEventType::TurnStarted, "session.status event (busy)"),
    seen(
        AgentEventType::AgentStateChanged,
        "session.idle event, reported as unknown",
    ),
    declared(AgentEventType::TurnFailed, "session.error event"),
    seen(
        AgentEventType::TurnInterrupted,
        "session.error event naming MessageAbortedError",
    ),
    declared(AgentEventType::InputRequested, "question.asked event"),
    declared(AgentEventType::ApprovalRequested, "permission.asked event"),
    declared(AgentEventType::ApprovalResolved, "permission.replied event"),
];

pub const BUILT_IN: &[BuiltIn] = &[
    BuiltIn {
        id: "claude-code",
        name: "Claude Code adapter",
        agent: "Claude Code",
        programs: &["claude"],
        description: "Reports turns, input requests and approval requests of Claude Code through its hooks.",
        stability: Stability::Stable,
        tested_versions: "2.1.337, 2.1.339, 2.1.340, 2.1.346, 2.1.347",
        tested_platforms: "Windows 11",
        mechanism: "Sessions launched by Agent Bridge get --settings with a file of hooks that Agent Bridge writes in its own data folder. Claude Code adds these hooks to yours for that session only; your settings files are not changed.",
        capabilities: CLAUDE_CAPABILITIES,
        received: "The hook command receives the JSON Claude Code gives every hook: the session identifier, the transcript path, the working folder and, for some hooks, the prompt or the tool and its arguments.",
        sent: "Only the hook name and, where it has one, the kind of notification, start or end reason or error category, mapped to a closed list. Prompts, messages, tool names, tool arguments and paths are dropped before anything is sent.",
        disable: "Turn the adapter off here. Sessions started afterwards no longer get --settings, running sessions stop being able to report at once, and the settings file Agent Bridge wrote is removed.",
        limitations: "Qualified with the Windows build of Claude Code only. Failed turns and input requests have not been seen from a real Claude Code. If Agent Bridge's executable moves while a session runs, that session's hooks fail silently until it restarts. Once, in 19 turns that used tools, Claude Code 2.1.346 reported its Stop hook as failed and no turn end arrived; the cause is not known. Each hook ends within about four seconds, with success, whatever Agent Bridge does, and Claude Code gives it ten.",
    },
    BuiltIn {
        id: "codex",
        name: "Codex adapter",
        agent: "Codex CLI",
        programs: &["codex"],
        description: "Reports when a Codex turn has ended and Codex waits at its prompt, through its notify program.",
        stability: Stability::Experimental,
        tested_versions: "0.175.0 (turns answered, failed and interrupted)",
        tested_platforms: "Windows 11",
        mechanism: "Sessions launched by Agent Bridge get -c notify=[...] so Codex runs Agent Bridge when a turn ends. For that session this replaces a notify program set in your config.toml, so Agent Bridge refuses to turn the adapter on while your config sets one. Codex hooks are not used: Codex asks you to review and trust each hook first, and Agent Bridge does not go around that.",
        capabilities: CODEX_CAPABILITIES,
        received: "The notify program receives one JSON argument with the thread and turn identifiers, the working folder, the input messages and the last assistant message.",
        sent: "Only that Codex waits at its prompt (input_requested, prompt). Messages, identifiers and paths are dropped before anything is sent.",
        disable: "Turn the adapter off here. Sessions started afterwards no longer get the notify setting, and running sessions stop being able to report at once. Agent Bridge wrote no file for this adapter.",
        limitations: "Codex runs notify when a turn ends, whether it finished or failed, and does not say which: neither is reported as completed, and the terminal shows the outcome. No turn start, approval or failure is reported; an interrupted turn reports nothing. It cannot be turned on while your config.toml sets its own notify program.",
    },
    BuiltIn {
        id: "opencode",
        name: "OpenCode adapter",
        agent: "OpenCode",
        programs: &["opencode"],
        description: "Reports what OpenCode is doing through a plugin loaded for the sessions Agent Bridge launches.",
        stability: Stability::Experimental,
        tested_versions: "1.19.4 (startup, turns with a free model, approvals, interruption, end of run)",
        tested_platforms: "Windows 11",
        mechanism: "Sessions launched by Agent Bridge get OPENCODE_CONFIG_DIR pointing to a folder in Agent Bridge's data folder that holds one plugin file. OpenCode adds that folder to your configuration for that session only; your files are not changed. No OpenCode server is started.",
        capabilities: OPENCODE_CAPABILITIES,
        received: "The plugin runs inside OpenCode and sees the events OpenCode gives plugins, which can include message and tool details.",
        sent: "Only the event kind, mapped to a closed list. Messages, tools, arguments and paths are never read into what is sent.",
        disable: "Turn the adapter off here. Sessions started afterwards no longer get OPENCODE_CONFIG_DIR, running sessions stop being able to report at once, and the plugin file Agent Bridge wrote is removed.",
        limitations: "OpenCode sends the same event when a turn ends with an answer and when you interrupt it, so the end of a turn shows as an unknown state, never as a completed turn; an answer you stop shows as interrupted, from the error OpenCode names for it. Other errors show as failed turns. OpenCode 1.19.4 tells plugins nothing when it exits; the state returns to unknown when its process ends. At the first start OpenCode installs about 62 MB of packages into the adapter's folder, which stay there when the adapter is turned off.",
    },
];

pub fn built_in(id: &str) -> Option<&'static BuiltIn> {
    BUILT_IN.iter().find(|adapter| adapter.id == id)
}

impl BuiltIn {
    pub fn capability_matrix(&self) -> Vec<Capability> {
        AgentEventType::ALL
            .iter()
            .map(|event| {
                let support = self
                    .capabilities
                    .iter()
                    .find(|support| support.event == *event);
                Capability {
                    event: *event,
                    supported: support.is_some(),
                    source: support.map_or("", |support| support.source),
                    observed: support.is_some_and(|support| support.observed),
                }
            })
            .collect()
    }

    pub fn folder(&self, data: &Path) -> PathBuf {
        data.join("adapters").join(self.id)
    }

    /// The files the adapter needs, written by Agent Bridge in its own data
    /// folder. They hold no secret: the credential reaches the agent through
    /// its environment only.
    pub fn files(&self, data: &Path, program: &Path) -> Vec<(PathBuf, String)> {
        let folder = self.folder(data);
        match self.id {
            "claude-code" => {
                let command = format!(
                    "\"{}\" adapter hook claude-code",
                    program.display().to_string().replace('\\', "/")
                );
                let hook = serde_json::json!([{
                    "hooks": [{ "type": "command", "command": command, "timeout": 10 }]
                }]);
                let events = [
                    "SessionStart",
                    "SessionEnd",
                    "UserPromptSubmit",
                    "Stop",
                    "StopFailure",
                    "Notification",
                    "PermissionRequest",
                    "PermissionDenied",
                    "PostToolUse",
                ];
                let hooks: serde_json::Map<String, serde_json::Value> = events
                    .iter()
                    .map(|event| ((*event).to_owned(), hook.clone()))
                    .collect();
                let settings = serde_json::json!({ "hooks": hooks });
                vec![(
                    folder.join("settings.json"),
                    serde_json::to_string_pretty(&settings).unwrap_or_default() + "\n",
                )]
            }
            "opencode" => vec![(
                folder.join("plugins").join("agent-bridge.js"),
                OPENCODE_PLUGIN.to_owned(),
            )],
            _ => Vec::new(),
        }
    }

    /// What a launched session gets, beyond the credential.
    pub fn launch(&self, data: &Path, program: &Path) -> Result<Launch, String> {
        let folder = self.folder(data);
        match self.id {
            "claude-code" => Ok(Launch {
                args: vec![
                    "--settings".to_owned(),
                    folder.join("settings.json").display().to_string(),
                ],
                env: Vec::new(),
            }),
            "codex" => {
                let program = program.display().to_string();
                if program.contains('\'') {
                    return Err(
                        "the path of Agent Bridge contains a quote, which a Codex setting cannot hold"
                            .to_owned(),
                    );
                }
                Ok(Launch {
                    args: vec![
                        "-c".to_owned(),
                        format!("notify=['{program}','adapter','notify','codex']"),
                    ],
                    env: Vec::new(),
                })
            }
            "opencode" => Ok(Launch {
                args: Vec::new(),
                env: vec![(
                    "OPENCODE_CONFIG_DIR".to_owned(),
                    folder.display().to_string(),
                )],
            }),
            _ => Ok(Launch::default()),
        }
    }

    /// What turning the adapter on changes, shown before the user confirms.
    pub fn changes(&self, data: &Path, program: &Path) -> Vec<String> {
        let mut changes: Vec<String> = self
            .files(data, program)
            .into_iter()
            .map(|(path, _)| format!("Agent Bridge writes {}", path.display()))
            .collect();
        if let Ok(launch) = self.launch(data, program) {
            if !launch.args.is_empty() {
                changes.push(format!(
                    "Sessions whose profile uses this adapter start with: {}",
                    launch.args.join(" ")
                ));
            }
            for (name, value) in launch.env {
                changes.push(format!(
                    "Sessions whose profile uses this adapter get {name}={value}"
                ));
            }
        }
        changes.push(
            "Those sessions also get AGENT_BRIDGE_URL, AGENT_BRIDGE_ADAPTER, AGENT_BRIDGE_EXECUTION_ID and AGENT_BRIDGE_ADAPTER_TOKEN, a credential that only reports for that run and stops working when it ends. Programs the agent starts inherit them."
                .to_owned(),
        );
        changes.push("Your own configuration files of the agent are not changed.".to_owned());
        changes
    }
}

#[derive(Debug, Default, Clone)]
pub struct Launch {
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
}

/// Reasons not to turn an adapter on, found in the agent's own configuration
/// without changing it.
pub fn conflicts(adapter: &str) -> Vec<String> {
    let mut found = Vec::new();
    match adapter {
        "codex" => {
            let home = std::env::var_os("CODEX_HOME")
                .map(PathBuf::from)
                .or_else(|| home().map(|home| home.join(".codex")));
            if let Some(config) = home.map(|home| home.join("config.toml"))
                && let Ok(text) = std::fs::read_to_string(&config)
                && sets_notify(&text)
            {
                found.push(format!(
                    "{} sets a notify program; the adapter would replace it in the sessions Agent Bridge launches. Remove it there, or keep the adapter off.",
                    config.display()
                ));
            }
        }
        "opencode" if std::env::var_os("OPENCODE_CONFIG_DIR").is_some() => {
            found.push(
                "OPENCODE_CONFIG_DIR is already set for Agent Bridge; the adapter would replace it"
                    .to_owned(),
            );
        }
        _ => {}
    }
    found
}

fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// Whether a config.toml sets `notify` at its top level, before any table.
pub fn sets_notify(text: &str) -> bool {
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            return false;
        }
        if let Some(rest) = line.strip_prefix("notify")
            && rest.trim_start().starts_with('=')
        {
            return true;
        }
    }
    false
}

const OPENCODE_PLUGIN: &str = r#"// Written by Agent Bridge for the OpenCode sessions it launches with its
// OpenCode adapter turned on. It sends only the kind of each event to the
// local Agent Bridge, with the credential of the run, and nothing when that
// credential is absent. Turning the adapter off in Agent Bridge removes it.
const url = process.env.AGENT_BRIDGE_URL;
const token = process.env.AGENT_BRIDGE_ADAPTER_TOKEN;
const session = process.env.AGENT_BRIDGE_SESSION_ID;
const execution = process.env.AGENT_BRIDGE_EXECUTION_ID;
let sequence = 0;
let busy = false;

async function send(type, detail, state) {
  if (!url || !token || !session || !execution) return;
  try {
    await fetch(`${url}/api/integrations/v1/agent-events`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        protocol_version: "1.0",
        event_id: crypto.randomUUID(),
        source: "opencode",
        session_id: session,
        execution_id: execution,
        event_type: type,
        occurred_at: Date.now(),
        sequence: Date.now() * 1000 + (sequence++ % 1000),
        payload: { ...(detail ? { detail } : {}), ...(state ? { state } : {}) },
      }),
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // Agent Bridge is not reachable: OpenCode goes on as if nothing happened.
  }
}

export const AgentBridge = async () => {
  await send("agent_connected", "startup");
  return {
    event: async ({ event }) => {
      switch (event?.type) {
        case "session.status":
          if (event.properties?.status?.type === "busy" && !busy) {
            busy = true;
            await send("turn_started");
          }
          break;
        case "session.idle":
          // Sent after an answer and after an interruption alike: a turn still running is over, but how it
          // ended is unknown. After an error the failure stands.
          if (busy) {
            busy = false;
            await send("agent_state_changed", undefined, "unknown");
          }
          break;
        case "session.error":
          busy = false;
          // OpenCode names the error of an answer that was stopped MessageAbortedError, as its own
          // interface does to show "Session aborted"; any other error is a failure.
          if (event.properties?.error?.name === "MessageAbortedError") await send("turn_interrupted");
          else await send("turn_failed", "other");
          break;
        case "question.asked":
          await send("input_requested", "question");
          break;
        case "permission.asked":
          await send("approval_requested", "tool_permission");
          break;
        case "permission.replied": {
          const reply = event.properties?.reply;
          await send("approval_resolved", reply === "reject" ? "denied" : reply ? "approved" : undefined);
          break;
        }
        case "server.instance.disposed":
          await send("agent_disconnected", "exit");
          break;
      }
    },
  };
};
"#;

#[cfg(test)]
mod tests {
    use super::*;

    fn run(adapter: &str) -> Run {
        Run {
            adapter: adapter.to_owned(),
            session_id: Uuid::new_v4(),
            execution_id: Uuid::new_v4(),
            project_id: Uuid::new_v4(),
            repository_id: None,
            worktree_id: None,
            session_name: "Claude 1".to_owned(),
        }
    }

    fn event(
        credential: &Credential,
        event_type: AgentEventType,
        sequence: Option<u64>,
    ) -> AgentEvent {
        AgentEvent {
            protocol_version: "1.0".to_owned(),
            event_id: Uuid::new_v4(),
            source: credential.adapter.clone(),
            session_id: credential.session_id,
            execution_id: credential.execution_id,
            event_type,
            occurred_at: 1,
            sequence,
            payload: AgentEventPayload::default(),
        }
    }

    // RC3-08 (FQ-F08): a state no event has confirmed for 15 minutes is reported as stale, with
    // the state and the event it came from left as they were: silence is never turned into an
    // interruption, an end or a new state.
    #[test]
    fn a_state_turns_stale_after_fifteen_minutes_and_stays_what_it_was() {
        let received_at = 1_000_000;
        let run = RunState {
            adapter: "codex".to_owned(),
            session_id: Uuid::new_v4(),
            state: AgentState::TurnRunning,
            last_event: Some(AgentEventType::TurnStarted),
            received_at,
            reported_at: None,
            last_sequence: None,
            receipts: VecDeque::new(),
            seen: HashSet::new(),
        };
        let execution = Uuid::new_v4();
        let at = |now| {
            let report = run.report(execution, now).expect("reported");
            (
                report.state,
                report.last_event,
                report.valid_until,
                report.freshness,
            )
        };
        let until = received_at + STALE_AFTER_MS;
        assert_eq!(
            at(until - 1),
            (
                AgentState::TurnRunning,
                AgentEventType::TurnStarted,
                until,
                "fresh"
            )
        );
        for now in [until, until + 24 * 60 * 60 * 1000] {
            assert_eq!(
                at(now),
                (
                    AgentState::TurnRunning,
                    AgentEventType::TurnStarted,
                    until,
                    "stale"
                )
            );
        }
        let unseen = RunState {
            last_event: None,
            state: AgentState::Unknown,
            ..run
        };
        assert!(
            unseen.report(execution, until).is_none(),
            "no event, no report"
        );
    }

    #[test]
    fn duplicates_stale_events_and_unchanged_states_are_not_recorded() {
        let credentials = Credentials::default();
        let (credential, token) = credentials.issue(run("claude-code")).unwrap();
        assert!(token.starts_with("aba_"));
        let started = event(&credential, AgentEventType::TurnStarted, Some(10));
        let applied = credentials.apply(&credential, &started);
        assert_eq!(
            (applied.received, applied.state),
            (Received::Accepted, AgentState::TurnRunning)
        );
        assert_eq!(
            credentials.apply(&credential, &started).received,
            Received::Duplicate
        );
        let late = event(&credential, AgentEventType::TurnCompleted, Some(9));
        assert_eq!(
            credentials.apply(&credential, &late).received,
            Received::Stale
        );
        let resolved = event(&credential, AgentEventType::ApprovalResolved, Some(11));
        assert_eq!(
            credentials.apply(&credential, &resolved).received,
            Received::Unchanged
        );
        let asked = event(&credential, AgentEventType::ApprovalRequested, Some(12));
        assert_eq!(
            credentials.apply(&credential, &asked).state,
            AgentState::WaitingForApproval
        );
        let again = event(&credential, AgentEventType::ApprovalRequested, Some(13));
        assert_eq!(
            credentials.apply(&credential, &again).received,
            Received::Unchanged
        );
        let report = credentials
            .report(credential.execution_id)
            .expect("reported");
        assert_eq!(
            (report.state, report.freshness),
            (AgentState::WaitingForApproval, "fresh")
        );
    }

    #[test]
    fn a_run_that_ends_forgets_its_state_and_its_credential() {
        let credentials = Credentials::default();
        let (credential, token) = credentials.issue(run("codex")).unwrap();
        credentials.bind(&credential, 7);
        let (_, id, secret) = super::super::parse(&token).unwrap();
        assert!(credentials.find(id, secret).is_some());
        credentials.apply(
            &credential,
            &event(&credential, AgentEventType::TurnCompleted, None),
        );
        assert!(credentials.report_for(credential.session_id).is_some());
        credentials.end_run(credential.session_id, 7);
        assert!(credentials.find(id, secret).is_none());
        assert!(!credential.active());
        assert!(credentials.report_for(credential.session_id).is_none());
        assert_eq!(credentials.stats().refused, 1);
    }

    #[test]
    fn events_are_bound_to_their_run_and_carry_no_free_text() {
        let credentials = Credentials::default();
        let (credential, _) = credentials.issue(run("claude-code")).unwrap();
        let mut good = event(&credential, AgentEventType::ApprovalRequested, None);
        good.payload.detail = Some("tool_permission".to_owned());
        assert!(validate(&good, &credential).is_ok());
        let mut other_session = good.clone();
        other_session.session_id = Uuid::new_v4();
        assert_eq!(
            validate(&other_session, &credential).unwrap_err().code(),
            "binding_mismatch"
        );
        let mut text = good.clone();
        text.payload.detail = Some("rm -rf /".to_owned());
        assert_eq!(
            validate(&text, &credential).unwrap_err().code(),
            "invalid_agent_event"
        );
        let mut version = good.clone();
        version.protocol_version = "2.0".to_owned();
        assert_eq!(
            validate(&version, &credential).unwrap_err().code(),
            "unsupported_protocol_version"
        );
        let extra = serde_json::json!({
            "protocol_version": "1.0", "event_id": Uuid::new_v4(), "source": "claude-code",
            "session_id": credential.session_id, "execution_id": credential.execution_id,
            "event_type": "turn_started", "occurred_at": 1, "payload": { "prompt": "secret" }
        });
        assert!(serde_json::from_value::<AgentEvent>(extra).is_err());
    }

    #[test]
    fn a_top_level_notify_is_found_but_not_one_inside_a_table() {
        assert!(sets_notify("model = \"x\"\nnotify = [\"a\"]\n"));
        assert!(!sets_notify("[tui]\nnotify = true\n"));
        assert!(!sets_notify("notifications = 1\n"));
    }

    #[test]
    fn the_integrations_page_says_what_each_adapter_was_tested_with() {
        let page = include_str!("../../../../docs/agent-integrations.md");
        for adapter in BUILT_IN {
            let line = format!(
                "**Tested with:** {} {} on {}.",
                adapter.agent, adapter.tested_versions, adapter.tested_platforms
            );
            assert!(page.contains(&line), "the page lacks {line:?}");
        }
        let opencode = &page[page.find("## OpenCode").expect("OpenCode section")..];
        let opencode = &opencode[..opencode.find("\n## ").unwrap_or(opencode.len())];
        assert!(
            !opencode.contains("| `turn_completed` |"),
            "OpenCode does not report completed turns"
        );
    }
}
