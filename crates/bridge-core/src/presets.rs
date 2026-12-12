use std::collections::BTreeMap;
use std::ops::Range;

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
    Preset {
        id: "antigravity",
        name: "Antigravity",
        command: "agy",
        homepage: "https://antigravity.google/product/antigravity-cli",
    },
];

/// The presets added after the first four, which existing installations receive once.
pub const ANTIGRAVITY_PRESETS: Range<usize> = 4..5;

/// The built-in profile a profile still is: same id, same program.
pub fn preset_of(profile_id: &str, command: &str) -> Option<&'static Preset> {
    PRESETS
        .iter()
        .find(|preset| preset.id == profile_id && preset.command == command)
}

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
            assert_eq!(profile.adapter, None);
        }
    }

    #[test]
    fn antigravity_starts_its_interactive_cli_as_a_fifth_preset() {
        let ids: Vec<_> = PRESETS.iter().map(|preset| preset.id).collect();
        assert_eq!(
            ids,
            [
                "codex",
                "claude-code",
                "opencode",
                "gemini-cli",
                "antigravity"
            ]
        );
        let added: Vec<_> = PRESETS[ANTIGRAVITY_PRESETS]
            .iter()
            .map(|preset| (preset.id, preset.name, preset.command, preset.homepage))
            .collect();
        assert_eq!(
            added,
            [(
                "antigravity",
                "Antigravity",
                "agy",
                "https://antigravity.google/product/antigravity-cli"
            )]
        );
        assert_eq!(
            preset_of("antigravity", "agy").map(|p| p.name),
            Some("Antigravity")
        );
        assert_eq!(preset_of("antigravity", "C:\\tools\\agy.exe"), None);
        assert_eq!(preset_of("my-agy", "agy"), None);
    }
}
