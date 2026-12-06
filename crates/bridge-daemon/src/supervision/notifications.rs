use std::collections::HashMap;
use std::time::{Duration, Instant};

use bridge_core::model::{ProfileId, now_ms};
use bridge_core::supervision::{
    EventKind, EventPayload, Notification, NotificationRule, RuleId, RuleScope, RuleTrigger,
    ScopeKind, StopReason, SupervisionEvent, bounded,
};
use parking_lot::{Mutex, RwLock};
use uuid::Uuid;

pub const MAX_RULES: usize = 64;
const MAX_RULE_NAME_CHARS: usize = 80;
const MAX_COOLDOWN_SECONDS: u64 = 24 * 60 * 60;

// Fixed identities, so the defaults are created once and keep their identity
// when the user edits or disables them.
const DEFAULT_IDS: [u128; 11] = [
    0x6a1c_0001_0000_4000_8000_0000_0000_0001,
    0x6a1c_0001_0000_4000_8000_0000_0000_0002,
    0x6a1c_0001_0000_4000_8000_0000_0000_0003,
    0x6a1c_0001_0000_4000_8000_0000_0000_0004,
    0x6a1c_0001_0000_4000_8000_0000_0000_0005,
    0x6a1c_0001_0000_4000_8000_0000_0000_0006,
    0x6a1c_0001_0000_4000_8000_0000_0000_0007,
    0x6a1c_0001_0000_4000_8000_0000_0000_0008,
    0x6a1c_0001_0000_4000_8000_0000_0000_0009,
    0x6a1c_0001_0000_4000_8000_0000_0000_000a,
    0x6a1c_0001_0000_4000_8000_0000_0000_000b,
];

// The rules for what agents report were added in 0.5.0. They start turned off:
// nothing is notified until the user turns one on.
pub const AGENT_RULES: std::ops::Range<usize> = 7..11;

pub fn default_rules() -> Vec<NotificationRule> {
    let now = now_ms();
    let all = RuleScope {
        kind: ScopeKind::All,
        id: None,
    };
    let rule = |index: usize, name: &str, trigger: RuleTrigger, enabled: bool, cooldown: u64| {
        NotificationRule {
            id: Uuid::from_u128(DEFAULT_IDS[index]),
            name: name.to_owned(),
            trigger,
            scope: all.clone(),
            center: true,
            desktop: enabled,
            enabled,
            cooldown_seconds: cooldown,
            builtin: true,
            created_at: now,
            updated_at: now,
        }
    };
    vec![
        rule(
            0,
            "Unexpected exit or failed start",
            RuleTrigger::ProcessFailed,
            true,
            0,
        ),
        rule(
            1,
            "New output in a session nobody is viewing",
            RuleTrigger::UnreadOutput,
            true,
            60,
        ),
        rule(
            2,
            "A working tree in use is missing",
            RuleTrigger::WorktreeMissing,
            true,
            0,
        ),
        rule(
            3,
            "A Git operation failed",
            RuleTrigger::GitOperationFailed,
            true,
            0,
        ),
        rule(
            4,
            "No output for the silence threshold",
            RuleTrigger::Silence,
            false,
            0,
        ),
        rule(
            5,
            "CPU above 200% for 30 seconds",
            RuleTrigger::CpuAbove {
                percent: 200.0,
                seconds: 30,
            },
            false,
            300,
        ),
        rule(
            6,
            "Memory above 2048 MiB for 30 seconds",
            RuleTrigger::MemoryAbove {
                mib: 2048.0,
                seconds: 30,
            },
            false,
            300,
        ),
        rule(
            7,
            "An agent asked for approval",
            RuleTrigger::AgentApprovalRequested,
            false,
            0,
        ),
        rule(
            8,
            "An agent is waiting for input",
            RuleTrigger::AgentInputRequested,
            false,
            0,
        ),
        rule(
            9,
            "An agent reported a failed turn",
            RuleTrigger::AgentTurnFailed,
            false,
            0,
        ),
        rule(
            10,
            "An agent reported a completed turn",
            RuleTrigger::AgentTurnCompleted,
            false,
            0,
        ),
    ]
}

pub fn validate(rule: &NotificationRule) -> Result<(), String> {
    if rule.name.trim().is_empty() || rule.name.chars().count() > MAX_RULE_NAME_CHARS {
        return Err(format!(
            "a rule name has 1 to {MAX_RULE_NAME_CHARS} characters"
        ));
    }
    if rule.name.chars().any(char::is_control) {
        return Err("a rule name cannot contain control characters".to_owned());
    }
    if rule.cooldown_seconds > MAX_COOLDOWN_SECONDS {
        return Err("the cooldown is at most 24 hours".to_owned());
    }
    match rule.trigger {
        RuleTrigger::CpuAbove { percent, seconds } => {
            if !percent.is_finite() || !(1.0..=6400.0).contains(&percent) {
                return Err("the CPU threshold is between 1% and 6400%".to_owned());
            }
            if !(2..=3600).contains(&seconds) {
                return Err("a threshold must hold for 2 seconds to 1 hour".to_owned());
            }
        }
        RuleTrigger::MemoryAbove { mib, seconds } => {
            if !mib.is_finite() || !(1.0..=1_048_576.0).contains(&mib) {
                return Err("the memory threshold is between 1 MiB and 1 TiB".to_owned());
            }
            if !(2..=3600).contains(&seconds) {
                return Err("a threshold must hold for 2 seconds to 1 hour".to_owned());
            }
        }
        _ => {}
    }
    let needs_id = rule.scope.kind != ScopeKind::All;
    match &rule.scope.id {
        Some(id) if needs_id && !id.is_empty() && id.len() <= 128 => Ok(()),
        None if !needs_id => Ok(()),
        _ => Err("choose what the rule applies to".to_owned()),
    }
}

pub fn bounded_name(name: &str) -> String {
    bounded(name.trim(), MAX_RULE_NAME_CHARS)
}

fn triggered_by(rule: &NotificationRule, event: &SupervisionEvent) -> bool {
    match (&rule.trigger, event.kind, &event.payload) {
        (RuleTrigger::ProcessFailed, EventKind::SessionFailed, _) => true,
        (
            RuleTrigger::ProcessFailed,
            EventKind::SessionExited,
            EventPayload::Exit {
                code,
                signal,
                reason,
            },
        ) => *reason == StopReason::ProcessExit && (signal.is_some() || *code != Some(0)),
        (RuleTrigger::ProcessStopped, EventKind::SessionExited, _) => true,
        (RuleTrigger::UnreadOutput, EventKind::TerminalUnread, _) => true,
        (RuleTrigger::Silence, EventKind::TerminalIdle, _) => true,
        (RuleTrigger::ActivityResumed, EventKind::TerminalResumed, _) => true,
        (
            RuleTrigger::CpuAbove { .. },
            EventKind::CpuThresholdExceeded,
            EventPayload::Threshold { rule_id, .. },
        )
        | (
            RuleTrigger::MemoryAbove { .. },
            EventKind::MemoryThresholdExceeded,
            EventPayload::Threshold { rule_id, .. },
        ) => *rule_id == rule.id,
        (
            RuleTrigger::GitChanged,
            EventKind::GitStatusChanged | EventKind::GitHeadChanged | EventKind::GitBranchChanged,
            _,
        ) => true,
        (RuleTrigger::GitOperationFailed, EventKind::GitOperationFailed, _) => true,
        (RuleTrigger::WorktreeMissing, EventKind::WorktreeMissing, _) => true,
        (RuleTrigger::AgentTurnCompleted, EventKind::AgentTurnCompleted, _) => true,
        (RuleTrigger::AgentTurnFailed, EventKind::AgentTurnFailed, _) => true,
        (RuleTrigger::AgentInputRequested, EventKind::AgentInputRequested, _) => true,
        (RuleTrigger::AgentApprovalRequested, EventKind::AgentApprovalRequested, _) => true,
        _ => false,
    }
}

pub fn in_scope(scope: &RuleScope, event: &SupervisionEvent, profile: Option<&ProfileId>) -> bool {
    let id = scope.id.as_deref();
    let same =
        |value: Option<Uuid>| value.is_some_and(|value| Some(value.to_string().as_str()) == id);
    match scope.kind {
        ScopeKind::All => true,
        ScopeKind::Project => same(event.project_id),
        ScopeKind::Worktree => same(event.worktree_id),
        ScopeKind::Session => same(event.session_id),
        ScopeKind::Profile => profile.is_some_and(|profile| Some(profile.as_str()) == id),
    }
}

#[derive(Default)]
pub struct Rules {
    rules: RwLock<Vec<NotificationRule>>,
    cooldowns: Mutex<HashMap<(RuleId, String), Instant>>,
}

pub struct Decision {
    pub notification: Notification,
    pub dedupe_key: String,
}

impl Rules {
    pub fn replace(&self, rules: Vec<NotificationRule>) {
        *self.rules.write() = rules;
    }

    pub fn thresholds(&self) -> Vec<NotificationRule> {
        self.rules
            .read()
            .iter()
            .filter(|rule| {
                rule.enabled
                    && matches!(
                        rule.trigger,
                        RuleTrigger::CpuAbove { .. } | RuleTrigger::MemoryAbove { .. }
                    )
            })
            .cloned()
            .collect()
    }

    // At most one notification per event, whatever the number of rules or
    // clients: the key is the event, and only the daemon creates notifications.
    // Rules only ever produce notifications; they never act on a session.
    pub fn decide(
        &self,
        event: &SupervisionEvent,
        profile: Option<&ProfileId>,
        desktop_allowed: bool,
    ) -> Option<Decision> {
        let rules = self.rules.read();
        let matching: Vec<&NotificationRule> = rules
            .iter()
            .filter(|rule| rule.enabled && rule.center || rule.enabled && rule.desktop)
            .filter(|rule| triggered_by(rule, event) && in_scope(&rule.scope, event, profile))
            .collect();
        let first = matching.first()?;
        let place = event
            .session_id
            .or(event.worktree_id)
            .map_or_else(|| "everywhere".to_owned(), |id| id.to_string());
        {
            let mut cooldowns = self.cooldowns.lock();
            let key = (first.id, place);
            if let Some(last) = cooldowns.get(&key)
                && last.elapsed() < Duration::from_secs(first.cooldown_seconds)
            {
                return None;
            }
            cooldowns.insert(key, Instant::now());
            if cooldowns.len() > 4096 {
                cooldowns
                    .retain(|_, last| last.elapsed() < Duration::from_secs(MAX_COOLDOWN_SECONDS));
            }
        }
        let title = match &event.subject {
            Some(subject) => subject.clone(),
            None => "Agent Bridge".to_owned(),
        };
        Some(Decision {
            dedupe_key: format!("event:{}", event.id),
            notification: Notification {
                id: Uuid::new_v4(),
                event_id: Some(event.id),
                event_sequence: Some(event.sequence),
                rule_id: Some(first.id),
                kind: event.kind,
                severity: event.severity,
                title,
                body: event.summary.clone(),
                project_id: event.project_id,
                worktree_id: event.worktree_id,
                session_id: event.session_id,
                execution_id: event.execution_id,
                desktop: desktop_allowed && matching.iter().any(|rule| rule.desktop),
                created_at: now_ms(),
                read_at: None,
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::supervision::events::{Subject, event};

    fn exit(code: Option<i64>, reason: StopReason) -> SupervisionEvent {
        event(
            EventKind::SessionExited,
            Subject {
                session_id: Some(Uuid::new_v4()),
                name: Some("Codex".into()),
                ..Subject::default()
            },
            EventPayload::Exit {
                code,
                signal: None,
                reason,
            },
        )
    }

    #[test]
    fn the_defaults_notify_unexpected_exits_but_not_requested_stops() {
        let rules = Rules::default();
        rules.replace(default_rules());
        let crash = rules.decide(&exit(Some(2), StopReason::ProcessExit), None, true);
        let crash = crash.expect("an unexpected exit notifies");
        assert!(crash.notification.desktop);
        assert_eq!(crash.notification.title, "Codex");
        assert!(
            rules
                .decide(&exit(Some(1), StopReason::UserStop), None, true)
                .is_none()
        );
        assert!(
            rules
                .decide(&exit(Some(0), StopReason::ProcessExit), None, true)
                .is_none()
        );
        let silent = event(
            EventKind::TerminalIdle,
            Subject::default(),
            EventPayload::Silence { seconds: 300 },
        );
        assert!(
            rules.decide(&silent, None, true).is_none(),
            "silence is off by default"
        );
    }

    #[test]
    fn cooldowns_hold_back_repeats_for_the_same_session() {
        let rules = Rules::default();
        rules.replace(default_rules());
        let session = Uuid::new_v4();
        let unread = || {
            event(
                EventKind::TerminalUnread,
                Subject {
                    session_id: Some(session),
                    ..Subject::default()
                },
                EventPayload::None,
            )
        };
        assert!(rules.decide(&unread(), None, false).is_some());
        assert!(
            rules.decide(&unread(), None, false).is_none(),
            "within the 60 s cooldown"
        );
    }

    #[test]
    fn scopes_limit_rules_to_what_they_name() {
        let session = Uuid::new_v4();
        let mut rule = default_rules().remove(0);
        rule.scope = RuleScope {
            kind: ScopeKind::Profile,
            id: Some("codex".into()),
        };
        let mut crash = exit(Some(1), StopReason::ProcessExit);
        crash.session_id = Some(session);
        assert!(in_scope(&rule.scope, &crash, Some(&"codex".to_owned())));
        assert!(!in_scope(&rule.scope, &crash, Some(&"claude".to_owned())));
        rule.scope = RuleScope {
            kind: ScopeKind::Session,
            id: Some(session.to_string()),
        };
        assert!(in_scope(&rule.scope, &crash, None));
        assert!(validate(&rule).is_ok());
        rule.scope.id = None;
        assert!(validate(&rule).is_err());
    }
}
