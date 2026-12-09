//! RC-F06: the command line keeps every command and option of the last stable release.
//!
//! The surface is read from `--help`, command by command: each command and each option is one line.
//! `tests/contracts/cli-v0.5.1.txt` was written from the published v0.5.1 binary with
//!
//! ```text
//! CLI_SURFACE_OF=path/to/agent-bridge CLI_SURFACE_WRITE=crates/bridge-cli/tests/contracts/cli-v0.5.1.txt \
//!     cargo test -p agent-bridge --test cli contracts
//! ```
//!
//! Commands hidden from `--help` (`serve`, `hook`, `adapter`) are run by Agent Bridge itself and are
//! not part of it.

use std::collections::BTreeSet;

use super::*;

fn help(binary: &Path, path: &[String]) -> String {
    let output = Command::new(binary)
        .args(path)
        .arg("--help")
        .env_remove("AGENT_BRIDGE_PORT")
        .output()
        .expect("help runs");
    assert!(output.status.success(), "{path:?} --help");
    String::from_utf8(output.stdout).expect("help is UTF-8")
}

fn surface(binary: &Path) -> BTreeSet<String> {
    let mut lines = BTreeSet::new();
    let mut pending = vec![Vec::<String>::new()];
    while let Some(path) = pending.pop() {
        let command = std::iter::once("agent-bridge")
            .chain(path.iter().map(String::as_str))
            .collect::<Vec<_>>()
            .join(" ");
        lines.insert(command.clone());
        let mut section = String::new();
        for line in help(binary, &path).lines() {
            if line.is_empty() {
                continue;
            }
            if !line.starts_with(' ') {
                section = line.to_owned();
                continue;
            }
            let entry = line.trim_start();
            let indent = line.len() - entry.len();
            if section == "Commands:" && indent == 2 {
                let name = entry.split_whitespace().next().expect("a command name");
                if name != "help" {
                    let mut next = path.clone();
                    next.push(name.to_owned());
                    pending.push(next);
                }
            } else if section == "Options:" && entry.starts_with('-') {
                for word in entry.split([' ', ',', '=']) {
                    if word.starts_with("--") {
                        lines.insert(format!("{command} {word}"));
                    }
                }
            }
        }
    }
    lines
}

#[test]
fn contracts_the_command_line_keeps_every_command_and_option_of_v0_5_1() {
    let binary = std::env::var_os("CLI_SURFACE_OF").map_or_else(
        || PathBuf::from(env!("CARGO_BIN_EXE_agent-bridge")),
        PathBuf::from,
    );
    let current = surface(&binary);
    assert!(
        current.contains("agent-bridge token create --scope"),
        "{current:?}"
    );
    if let Some(file) = std::env::var_os("CLI_SURFACE_WRITE") {
        let text: String = current.iter().map(|line| format!("{line}\n")).collect();
        std::fs::write(file, text).unwrap();
        return;
    }
    let before = include_str!("../contracts/cli-v0.5.1.txt");
    let removed: Vec<&str> = before
        .lines()
        .filter(|line| !current.contains(*line))
        .collect();
    assert!(removed.is_empty(), "gone since v0.5.1: {removed:?}");
    assert!(before.lines().count() > 60, "the v0.5.1 surface was read");
}
