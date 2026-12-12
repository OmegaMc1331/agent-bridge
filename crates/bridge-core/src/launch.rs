use std::ffi::OsString;
use std::path::Path;

use bridge_pty::{ResolveError, ResolvedProgram, SpawnSpec, resolve_program};

use crate::model::{LaunchConfiguration, SessionId};
use crate::presets::preset_of;
use crate::terminal::TerminalSize;

pub const TERMINAL_PROGRAM: &str = "AgentBridge";

const HOST_TERMINAL_VARIABLES: &[&str] = &[
    "COLUMNS",
    "LINES",
    "STY",
    "TERM_SESSION_ID",
    "TERMINAL_EMULATOR",
    "TMUX",
    "TMUX_PANE",
    "VTE_VERSION",
    "WINDOWID",
];

const HOST_TERMINAL_PREFIXES: &[&str] = &[
    "ALACRITTY_",
    "ConEmu",
    "GNOME_TERMINAL_",
    "ITERM_",
    "KITTY_",
    "KONSOLE_",
    "TERM_PROGRAM",
    "VSCODE_",
    "WEZTERM_",
    "WT_",
];

pub fn resolve(config: &LaunchConfiguration, cwd: &Path) -> Result<ResolvedProgram, ResolveError> {
    let search_path = config
        .env
        .iter()
        .find(|(name, _)| is_path_variable(name))
        .map(|(_, value)| OsString::from(value))
        .or_else(|| std::env::var_os("PATH"));
    resolve_program(&config.command, cwd, search_path.as_deref())
}

/// Why the configuration cannot start; for a built-in profile whose program is not installed,
/// where to get it.
pub fn describe_error(config: &LaunchConfiguration, error: &ResolveError) -> String {
    let preset = config
        .profile_id
        .as_deref()
        .and_then(|id| preset_of(id, &config.command));
    match (error, preset) {
        (ResolveError::NotFound(_), Some(preset)) => {
            format!("{error}; install {} from {}", preset.name, preset.homepage)
        }
        _ => error.to_string(),
    }
}

pub fn spawn_spec(
    config: &LaunchConfiguration,
    cwd: &Path,
    session_id: SessionId,
    size: TerminalSize,
) -> Result<SpawnSpec, ResolveError> {
    let program = resolve(config, cwd)?;
    let mut env_set = vec![
        ("TERM".to_owned(), "xterm-256color".to_owned()),
        ("COLORTERM".to_owned(), "truecolor".to_owned()),
        ("TERM_PROGRAM".to_owned(), TERMINAL_PROGRAM.to_owned()),
        (
            "TERM_PROGRAM_VERSION".to_owned(),
            env!("CARGO_PKG_VERSION").to_owned(),
        ),
        ("AGENT_BRIDGE_SESSION_ID".to_owned(), session_id.to_string()),
    ];
    for (name, value) in &config.env {
        env_set.retain(|(existing, _)| existing != name);
        env_set.push((name.clone(), value.clone()));
    }
    let env_remove = host_terminal_variables(std::env::vars_os().map(|(name, _)| name))
        .into_iter()
        .filter(|name| !env_set.iter().any(|(set, _)| set == name))
        .collect();
    Ok(SpawnSpec {
        program,
        args: config.args.clone(),
        cwd: cwd.to_path_buf(),
        env_set,
        env_remove,
        size: size.into(),
    })
}

pub fn is_path_variable(name: &str) -> bool {
    if cfg!(windows) {
        name.eq_ignore_ascii_case("PATH")
    } else {
        name == "PATH"
    }
}

fn host_terminal_variables(names: impl Iterator<Item = OsString>) -> Vec<String> {
    names
        .filter_map(|name| name.into_string().ok())
        .filter(|name| {
            HOST_TERMINAL_VARIABLES.contains(&name.as_str())
                || HOST_TERMINAL_PREFIXES
                    .iter()
                    .any(|prefix| name.starts_with(prefix))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn config(command: &str, env: &[(&str, &str)]) -> LaunchConfiguration {
        LaunchConfiguration {
            profile_id: Some("fixture".into()),
            profile_name: "Fixture".into(),
            command: command.into(),
            args: vec!["lines".into()],
            env: env
                .iter()
                .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
                .collect::<BTreeMap<_, _>>(),
        }
    }

    #[test]
    fn host_terminal_identity_is_scrubbed() {
        let names = [
            "VSCODE_PID",
            "WT_SESSION",
            "TERM_PROGRAM_VERSION",
            "TMUX",
            "PATH",
            "HOME",
            "OPENAI_API_KEY",
        ]
        .map(OsString::from);
        assert_eq!(
            host_terminal_variables(names.into_iter()),
            vec!["VSCODE_PID", "WT_SESSION", "TERM_PROGRAM_VERSION", "TMUX"]
        );
    }

    #[test]
    fn spawn_spec_sets_terminal_identity_and_profile_environment() {
        let fixture = bridge_fixture::binary_path();
        let dir = tempfile::tempdir().unwrap();
        let config = config(
            fixture.to_str().unwrap(),
            &[("TERM", "xterm"), ("AB_CUSTOM", "1")],
        );
        let id = SessionId::new_v4();
        let spec =
            spawn_spec(&config, dir.path(), id, TerminalSize { cols: 90, rows: 20 }).unwrap();
        assert_eq!(spec.program.path, fixture);
        assert_eq!(spec.args, vec!["lines"]);
        let value = |name: &str| {
            spec.env_set
                .iter()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(value("TERM"), Some("xterm"));
        assert_eq!(value("AB_CUSTOM"), Some("1"));
        assert_eq!(value("TERM_PROGRAM"), Some(TERMINAL_PROGRAM));
        assert_eq!(
            value("AGENT_BRIDGE_SESSION_ID"),
            Some(id.to_string().as_str())
        );
        assert!(!spec.env_remove.iter().any(|name| name == "TERM_PROGRAM"));
    }

    #[test]
    fn missing_executables_are_reported() {
        let dir = tempfile::tempdir().unwrap();
        let config = config("definitely-not-an-agent-cli", &[]);
        assert!(matches!(
            resolve(&config, dir.path()),
            Err(ResolveError::NotFound(_))
        ));
    }

    #[test]
    fn a_missing_built_in_agent_says_where_to_get_it() {
        let dir = tempfile::tempdir().unwrap();
        let mut agy = config("agy", &[("PATH", dir.path().to_str().unwrap())]);
        agy.profile_id = Some("antigravity".into());
        let error = resolve(&agy, dir.path()).unwrap_err();
        assert_eq!(
            describe_error(&agy, &error),
            "`agy` was not found in PATH; install Antigravity from https://antigravity.google/product/antigravity-cli"
        );

        agy.profile_id = Some("my-agent".into());
        assert_eq!(describe_error(&agy, &error), "`agy` was not found in PATH");

        let mut moved = config(dir.path().join("agy").to_str().unwrap(), &[]);
        moved.profile_id = Some("antigravity".into());
        let error = resolve(&moved, dir.path()).unwrap_err();
        assert_eq!(describe_error(&moved, &error), error.to_string());
    }
}
