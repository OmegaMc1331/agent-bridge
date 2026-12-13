//! The commands agents run through their own hook or notification
//! mechanism. They read what the agent gives them, keep only the kind of
//! event, and send that to Agent Bridge with the credential of the run.
//! They print nothing, never fail the agent, and give up after two seconds.

use std::io::Read;
use std::time::Duration;

use agent_bridge_sdk::{AdapterClient, AgentEvent};
use serde::Deserialize;
use serde_json::Value;

/// More than any hook input; a longer one is not read.
const MAX_INPUT: u64 = 1024 * 1024;

/// However the agent or Agent Bridge behaves, the command ends by then, with success: Claude Code
/// stops a hook after 10 seconds and reports it as failed.
pub const DEADLINE: Duration = Duration::from_secs(4);

/// Ends the process with success once [`DEADLINE`] has passed, whatever it is waiting for.
pub fn end_by_the_deadline() {
    std::thread::spawn(|| {
        std::thread::sleep(DEADLINE);
        std::process::exit(0);
    });
}

fn one_of(value: Option<&str>, allowed: &[&str]) -> Option<String> {
    value
        .filter(|value| allowed.contains(value))
        .map(str::to_owned)
}

/// Maps a Claude Code hook input to an agent event. Only the hook name and
/// a few closed-list fields are read; everything else is dropped.
pub fn claude_code(input: &Value) -> Option<AgentEvent> {
    let field = |name: &str| input.get(name).and_then(Value::as_str);
    let event = match field("hook_event_name")? {
        "SessionStart" => {
            let mut event = AgentEvent::new("agent_connected");
            event.detail = one_of(
                field("source"),
                &["startup", "resume", "clear", "compact", "fork"],
            );
            event
        }
        "SessionEnd" => {
            let detail = match field("reason") {
                Some("prompt_input_exit") => "exit",
                Some("logout") => "logout",
                Some("clear") => "clear",
                Some("resume") => "resume",
                _ => "other",
            };
            AgentEvent::new("agent_disconnected").with_detail(detail)
        }
        "UserPromptSubmit" => AgentEvent::new("turn_started"),
        "Stop" => AgentEvent::new("turn_completed"),
        "StopFailure" => {
            let detail = match field("error") {
                Some("rate_limit") => "rate_limit",
                Some("authentication_failed") => "authentication",
                Some("billing_error") => "billing",
                Some("server_error") => "server_error",
                _ => "other",
            };
            AgentEvent::new("turn_failed").with_detail(detail)
        }
        "Notification" => match field("notification_type")? {
            "permission_prompt" => {
                AgentEvent::new("approval_requested").with_detail("tool_permission")
            }
            "idle_prompt" => AgentEvent::new("input_requested").with_detail("prompt"),
            "elicitation_dialog" | "elicitation_url_dialog" => {
                AgentEvent::new("input_requested").with_detail("elicitation")
            }
            "agent_needs_input" => AgentEvent::new("input_requested").with_detail("question"),
            _ => return None,
        },
        "PermissionRequest" => AgentEvent::new("approval_requested").with_detail("tool_permission"),
        "PermissionDenied" => AgentEvent::new("approval_resolved").with_detail("denied"),
        "PostToolUse" => AgentEvent::new("approval_resolved"),
        _ => return None,
    };
    Some(event)
}

/// Maps the JSON argument Codex gives its notify program. Codex runs it when a turn ends, whether
/// the turn finished or failed, and nothing in the argument says which; so the event says only that
/// Codex is back at its prompt, waiting for the person.
pub fn codex(input: &Value) -> Option<AgentEvent> {
    (input.get("type").and_then(Value::as_str) == Some("agent-turn-complete"))
        .then(|| AgentEvent::new("input_requested").with_detail("prompt"))
}

fn send(adapter: &str, event: Option<AgentEvent>) {
    let Some(event) = event else { return };
    // Started outside Agent Bridge, or by another adapter: nothing to do.
    if std::env::var("AGENT_BRIDGE_ADAPTER").ok().as_deref() != Some(adapter) {
        return;
    }
    if let Ok(client) = AdapterClient::from_environment() {
        let _ = client.send(&event);
    }
}

pub fn hook(adapter: &str) {
    // One JSON value is read, without waiting for the end of the input: an agent that kept its end of
    // the pipe open would otherwise hold the hook until it is stopped.
    let stdin = std::io::stdin().lock().take(MAX_INPUT);
    let Ok(value) = Value::deserialize(&mut serde_json::Deserializer::from_reader(stdin)) else {
        return;
    };
    let event = match adapter {
        "claude-code" => claude_code(&value),
        _ => None,
    };
    send(adapter, event);
}

pub fn notify(adapter: &str, payload: Option<&str>) {
    let Some(value) = payload.and_then(|payload| serde_json::from_str::<Value>(payload).ok())
    else {
        return;
    };
    let event = match adapter {
        "codex" => codex(&value),
        _ => None,
    };
    send(adapter, event);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_the_kind_of_hook_survives() {
        let prompt = json!({
            "hook_event_name": "UserPromptSubmit",
            "session_id": "abc",
            "transcript_path": "/home/someone/.claude/x.jsonl",
            "prompt": "private request",
            "cwd": "/home/someone/project"
        });
        let event = claude_code(&prompt).expect("event");
        assert_eq!(event, AgentEvent::new("turn_started"));
        let permission = json!({
            "hook_event_name": "PermissionRequest",
            "tool_name": "Bash",
            "tool_input": {"command": "rm -rf build"}
        });
        assert_eq!(
            claude_code(&permission),
            Some(AgentEvent::new("approval_requested").with_detail("tool_permission"))
        );
        let start = json!({"hook_event_name": "SessionStart", "source": "something new"});
        assert_eq!(claude_code(&start).expect("event").detail, None);
        let failure = json!({"hook_event_name": "StopFailure", "error": "rate_limit", "error_details": "secret"});
        assert_eq!(
            claude_code(&failure).expect("event").detail.as_deref(),
            Some("rate_limit")
        );
        assert!(
            claude_code(
                &json!({"hook_event_name": "Notification", "notification_type": "auth_success"})
            )
            .is_none()
        );
        assert!(claude_code(&json!({"hook_event_name": "PreToolUse"})).is_none());
        assert!(claude_code(&json!({"prompt": "x"})).is_none());
    }

    #[test]
    fn a_codex_turn_end_is_reported_as_waiting_at_the_prompt_never_as_completed() {
        let answered = json!({
            "type": "agent-turn-complete",
            "thread-id": "t",
            "turn-id": "u",
            "cwd": "/home/someone/project",
            "client": "codex-tui",
            "input-messages": ["private"],
            "last-assistant-message": "private"
        });
        // What Codex 0.175.0 sends after a turn that failed: the same notification.
        let failed = json!({
            "type": "agent-turn-complete",
            "thread-id": "t",
            "turn-id": "v",
            "input-messages": ["private"],
            "last-assistant-message": null
        });
        let waiting = Some(AgentEvent::new("input_requested").with_detail("prompt"));
        assert_eq!(codex(&answered), waiting);
        assert_eq!(codex(&failed), waiting);
        assert!(codex(&json!({"type": "something-else"})).is_none());
        assert!(codex(&json!({"type": "agent-turn-failed"})).is_none());
        assert!(codex(&json!({})).is_none());
    }
}
