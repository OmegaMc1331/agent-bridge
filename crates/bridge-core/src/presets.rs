use std::collections::BTreeMap;

use serde::Serialize;

use crate::model::AgentProfile;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Preset {
    pub id: &'static str,
    pub name: &'static str,
    pub command: &'static str,
    pub homepage: &'static str,
}

pub const PRESETS: &[Preset] = &[
    Preset {
        id: "codex",
        name: "Codex",
        command: "codex",
        homepage: "https://github.com/openai/codex",
    },
    Preset {
        id: "claude-code",
        name: "Claude Code",
        command: "claude",
        homepage: "https://github.com/anthropics/claude-code",
    },
    Preset {
        id: "opencode",
        name: "OpenCode",
        command: "opencode",
        homepage: "https://github.com/sst/opencode",
    },
    Preset {
        id: "gemini-cli",
        name: "Gemini CLI",
        command: "gemini",
        homepage: "https://github.com/google-gemini/gemini-cli",
    },
];

pub fn builtin_profiles(now: i64) -> Vec<AgentProfile> {
    PRESETS
        .iter()
        .zip(now..)
        .map(|(preset, created_at)| AgentProfile {
            id: preset.id.to_owned(),
            name: preset.name.to_owned(),
            command: preset.command.to_owned(),
            args: Vec::new(),
            env: BTreeMap::new(),
            adapter: None,
            verified: true,
            created_at,
            updated_at: created_at,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::validate;

    #[test]
    fn presets_are_valid_profiles_without_extra_arguments() {
        for profile in builtin_profiles(1) {
            assert!(validate::profile_id(&profile.id).is_ok());
            assert!(validate::command(&profile.command).is_ok());
            assert!(profile.args.is_empty());
            assert!(profile.env.is_empty());
        }
    }
}
