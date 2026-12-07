use std::collections::BTreeMap;
use std::path::Path;

use bridge_core::model::{AgentProfile, LaunchConfiguration, now_ms};
use bridge_core::validate;
use serde::{Deserialize, Serialize};

use crate::error::ApiError;

pub const FORMAT_VERSION: u32 = 1;

/// A profile as a file: what to run, with which arguments and variables, and
/// which adapter observes it. Never a script, never something that runs when
/// imported.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PortableProfile {
    pub format_version: u32,
    pub name: String,
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// A value of `null` stands for a value left out on export; whoever
    /// imports the profile sets it.
    #[serde(default)]
    pub environment: BTreeMap<String, Option<String>>,
    #[serde(default)]
    pub adapter: Option<String>,
}

/// What to share beyond the portable minimum. Nothing is chosen for the
/// person: every field they add is one they picked.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    /// Arguments to include, by position (from 0).
    #[serde(default)]
    pub args: Vec<usize>,
    /// Variables whose value is included; the others keep their name only.
    #[serde(default)]
    pub values: Vec<String>,
    /// Variables left out, name included.
    #[serde(default)]
    pub omit: Vec<String>,
    /// The program as configured, folder included, rather than its file name.
    #[serde(default)]
    pub program_path: bool,
    #[serde(default)]
    pub without_adapter: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// The program's name, the variables' names and the adapter: nothing a
    /// person typed as an argument or a value.
    Portable,
    Custom,
}

#[derive(Debug, Clone, Serialize)]
pub struct Exported {
    pub mode: Mode,
    pub profile: PortableProfile,
    /// The file, exactly as it is saved.
    pub text: String,
    pub warnings: Vec<String>,
}

const SENSITIVE: &[&str] = &[
    "KEY",
    "TOKEN",
    "SECRET",
    "PASSWORD",
    "PASSWD",
    "CREDENTIAL",
    "AUTH",
    "COOKIE",
    "SESSION",
    "PRIVATE",
    "CERT",
];

/// A hint shown when someone chooses to share a value; never what decides
/// whether a value is shared.
fn sensitive_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    SENSITIVE.iter().any(|word| upper.contains(word))
}

fn homes() -> Vec<String> {
    ["USERPROFILE", "HOME"]
        .iter()
        .filter_map(std::env::var_os)
        .map(|home| home.to_string_lossy().into_owned())
        .filter(|home| home.len() > 3)
        .collect()
}

fn personal(value: &str, homes: &[String]) -> bool {
    let normalized = value.replace('\\', "/").to_lowercase();
    homes.iter().any(|home| {
        let home = home.replace('\\', "/").to_lowercase();
        normalized.contains(&home)
    }) || normalized.contains("/users/")
        || normalized.contains("/home/")
}

fn has_folder(program: &str) -> bool {
    program.contains('/') || program.contains('\\')
}

fn file_name(program: &str) -> String {
    program
        .rsplit(['/', '\\'])
        .next()
        .filter(|name| !name.is_empty())
        .unwrap_or(program)
        .to_owned()
}

fn plural(count: usize, one: &str, many: &str) -> String {
    if count == 1 {
        format!("1 {one}")
    } else {
        format!("{count} {many}")
    }
}

pub fn export(
    profile: &AgentProfile,
    mode: Mode,
    selection: &Selection,
) -> Result<Exported, ApiError> {
    if mode == Mode::Portable
        && (!selection.args.is_empty()
            || !selection.values.is_empty()
            || !selection.omit.is_empty()
            || selection.program_path
            || selection.without_adapter)
    {
        return Err(ApiError::bad_request(
            "selection_needs_custom",
            "choose fields to share in a custom export",
        ));
    }
    if let Some(index) = selection
        .args
        .iter()
        .find(|index| **index >= profile.args.len())
    {
        return Err(ApiError::bad_request(
            "unknown_argument",
            format!("the profile has no argument {}", index + 1),
        ));
    }
    if let Some(name) = selection
        .values
        .iter()
        .chain(&selection.omit)
        .find(|name| !profile.env.contains_key(*name))
    {
        return Err(ApiError::bad_request(
            "unknown_variable",
            format!("the profile has no variable {name}"),
        ));
    }
    if let Some(name) = selection
        .values
        .iter()
        .find(|name| selection.omit.contains(name))
    {
        return Err(ApiError::bad_request(
            "conflicting_selection",
            format!("{name} cannot be both shared and left out"),
        ));
    }
    let homes = homes();
    let mut warnings = Vec::new();
    let program = if has_folder(&profile.command) && !selection.program_path {
        let name = file_name(&profile.command);
        warnings.push(format!(
            "The program is written as {name}, without its folder: on the other computer it is looked up through PATH. Check which program it finds after importing."
        ));
        name
    } else {
        if has_folder(&profile.command) && personal(&profile.command, &homes) {
            warnings.push(
                "You chose to share the program's folder, which is in your user folder.".to_owned(),
            );
        }
        profile.command.clone()
    };
    let mut args = Vec::new();
    for (index, arg) in profile.args.iter().enumerate() {
        if !selection.args.contains(&index) {
            continue;
        }
        if personal(arg, &homes) {
            warnings.push(format!(
                "You chose to share argument {}, which holds a path in your user folder.",
                index + 1
            ));
        }
        args.push(arg.clone());
    }
    let left_out = profile.args.len() - args.len();
    if left_out > 0 {
        warnings.push(format!(
            "{} left out. Choose a custom export to share the ones you pick.",
            plural(left_out, "argument is", "arguments are")
        ));
    }
    let mut environment = BTreeMap::new();
    let mut without_value = 0;
    for (name, value) in &profile.env {
        if selection.omit.contains(name) {
            continue;
        }
        if selection.values.contains(name) {
            if sensitive_name(name) {
                warnings.push(format!(
                    "You chose to share the value of {name}, whose name suggests a secret."
                ));
            }
            if personal(value, &homes) {
                warnings.push(format!(
                    "You chose to share the value of {name}, which holds a path in your user folder."
                ));
            }
            environment.insert(name.clone(), Some(value.clone()));
        } else {
            without_value += 1;
            environment.insert(name.clone(), None);
        }
    }
    if without_value > 0 {
        warnings.push(format!(
            "The values of {} are left out: whoever imports the profile sets them.",
            plural(without_value, "variable", "variables")
        ));
    }
    let profile = PortableProfile {
        format_version: FORMAT_VERSION,
        name: profile.name.clone(),
        program,
        args,
        environment,
        adapter: if selection.without_adapter {
            None
        } else {
            profile.adapter.clone()
        },
    };
    let text = serde_json::to_string_pretty(&profile).map_err(ApiError::internal)? + "\n";
    Ok(Exported {
        mode,
        profile,
        text,
        warnings,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct Preview {
    pub name: String,
    pub program: String,
    pub args: Vec<String>,
    /// Names only: values are never sent back.
    pub environment: Vec<String>,
    pub values_to_set: Vec<String>,
    pub adapter: Option<String>,
    pub resolved_program: Option<String>,
    pub warnings: Vec<String>,
}

pub struct Checked {
    pub preview: Preview,
    pub env: BTreeMap<String, String>,
}

pub fn check(
    profile: &PortableProfile,
    adapter_known: impl Fn(&str) -> bool,
) -> Result<Checked, ApiError> {
    if profile.format_version != FORMAT_VERSION {
        return Err(ApiError::bad_request(
            "unsupported_profile_format",
            format!("this Agent Bridge reads profile format {FORMAT_VERSION}"),
        ));
    }
    let name = validate::display_name("name", &profile.name)?;
    let program = validate::command(&profile.program)?;
    let args = validate::args(&profile.args)?;
    let mut warnings = Vec::new();
    let mut env = BTreeMap::new();
    let mut values_to_set = Vec::new();
    for (name, value) in &profile.environment {
        match value {
            Some(value) => {
                env.insert(name.clone(), value.clone());
            }
            None => values_to_set.push(name.clone()),
        }
    }
    let env = validate::environment(&env)?;
    if !values_to_set.is_empty() {
        warnings.push(format!(
            "Set these values yourself after importing: {}.",
            values_to_set.join(", ")
        ));
    }
    let adapter = match &profile.adapter {
        Some(adapter) if adapter_known(adapter) => Some(adapter.clone()),
        Some(adapter) => {
            warnings.push(format!(
                "The adapter {adapter} is not known here; the profile is imported without it."
            ));
            None
        }
        None => None,
    };
    let config = LaunchConfiguration {
        profile_id: None,
        profile_name: name.clone(),
        command: program.clone(),
        args: args.clone(),
        env: env.clone(),
    };
    if let Some(path) = profile
        .environment
        .keys()
        .find(|name| bridge_core::launch::is_path_variable(name))
    {
        warnings.push(format!(
            "The profile sets {path}, which decides where {program} is looked up: check the folders it lists."
        ));
    }
    let relative = has_folder(&program) && !Path::new(&program).is_absolute();
    let resolved_program = if relative {
        warnings.push(format!(
            "{program} is a path inside the project folder: each session runs the file found there, which the project's content decides."
        ));
        None
    } else {
        let cwd = std::env::current_dir().unwrap_or_else(|_| std::env::temp_dir());
        let resolved = bridge_core::launch::resolve(&config, &cwd)
            .ok()
            .map(|program| program.path.to_string_lossy().into_owned());
        if resolved.is_none() {
            warnings.push(format!("{program} was not found on this computer."));
        }
        resolved
    };
    warnings.push(
        "Nothing runs when you import. Review the program, arguments and variables, then mark the profile as reviewed before starting a session with it."
            .to_owned(),
    );
    Ok(Checked {
        preview: Preview {
            name,
            program,
            args,
            environment: profile.environment.keys().cloned().collect(),
            values_to_set,
            adapter,
            resolved_program,
            warnings,
        },
        env,
    })
}

pub fn imported(id: String, checked: Checked) -> AgentProfile {
    let now = now_ms();
    AgentProfile {
        id,
        name: checked.preview.name,
        command: checked.preview.program,
        args: checked.preview.args,
        env: checked.env,
        adapter: checked.preview.adapter,
        verified: false,
        created_at: now,
        updated_at: now,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Values no detector would take for secrets: short, without digits, with
    // spaces, over several lines, inside a URL, a bare argument, under a plain
    // variable name, a personal path, an identifier inside a sentence.
    const SECRETS: &[&str] = &[
        "hunter",
        "correct horse battery staple",
        "first line\nsecond line",
        "someone:pass@example.test",
        "plainword",
        "someone\\private",
        "/home/someone",
        "acct-in-the-middle",
    ];

    fn profile() -> AgentProfile {
        let strings = |values: &[&str]| values.iter().map(|value| (*value).to_owned()).collect();
        AgentProfile {
            id: "agent".to_owned(),
            name: "Agent".to_owned(),
            command: "C:\\Users\\someone\\tools\\agent.exe".to_owned(),
            args: strings(&[
                "--model",
                "small",
                "hunter",
                "--endpoint",
                "https://someone:pass@example.test/repo",
                "plainword",
                "--notes=/home/someone/notes",
                "run acct-in-the-middle now",
            ]),
            env: BTreeMap::from([
                ("EDITOR".to_owned(), "vim".to_owned()),
                (
                    "LABEL".to_owned(),
                    "correct horse battery staple".to_owned(),
                ),
                ("MOTD".to_owned(), "first line\nsecond line".to_owned()),
                ("CACHE".to_owned(), "C:\\Users\\someone\\private".to_owned()),
                ("SERVICE_TOKEN".to_owned(), "hunter".to_owned()),
            ]),
            adapter: Some("claude-code".to_owned()),
            verified: true,
            created_at: 0,
            updated_at: 0,
        }
    }

    fn assert_no_secret(text: &str) {
        for secret in SECRETS {
            assert!(!text.contains(secret), "{secret:?} in {text}");
        }
    }

    #[test]
    fn portable_export_holds_no_argument_and_no_value() {
        let exported = export(&profile(), Mode::Portable, &Selection::default()).unwrap();
        assert_eq!(exported.mode, Mode::Portable);
        assert!(exported.profile.args.is_empty());
        assert_eq!(exported.profile.program, "agent.exe");
        assert_eq!(exported.profile.name, "Agent");
        assert_eq!(exported.profile.adapter.as_deref(), Some("claude-code"));
        assert_eq!(
            exported.profile.environment.keys().collect::<Vec<_>>(),
            vec!["CACHE", "EDITOR", "LABEL", "MOTD", "SERVICE_TOKEN"]
        );
        assert!(exported.profile.environment.values().all(Option::is_none));
        assert_no_secret(&exported.text);
        assert!(!exported.text.contains("vim") && !exported.text.contains("small"));
        assert_eq!(
            exported.text,
            serde_json::to_string_pretty(&exported.profile).unwrap() + "\n"
        );
        assert!(
            exported
                .warnings
                .iter()
                .any(|warning| warning.contains("PATH"))
        );
        assert!(
            exported
                .warnings
                .iter()
                .any(|warning| warning.contains("8 arguments"))
        );
    }

    #[test]
    fn custom_export_holds_only_what_was_picked() {
        let selection = Selection {
            args: vec![0, 1],
            values: vec!["EDITOR".to_owned(), "SERVICE_TOKEN".to_owned()],
            omit: vec!["CACHE".to_owned()],
            ..Selection::default()
        };
        let exported = export(&profile(), Mode::Custom, &selection).unwrap();
        assert_eq!(exported.profile.args, vec!["--model", "small"]);
        let environment = &exported.profile.environment;
        assert_eq!(environment["EDITOR"].as_deref(), Some("vim"));
        assert_eq!(environment["SERVICE_TOKEN"].as_deref(), Some("hunter"));
        assert_eq!(environment["LABEL"], None);
        assert!(!environment.contains_key("CACHE"));
        assert!(
            exported
                .warnings
                .iter()
                .any(|warning| warning.contains("SERVICE_TOKEN"))
        );
        let text = exported.text.replace("\"hunter\"", "");
        assert_no_secret(&text);
        let whole = Selection {
            program_path: true,
            without_adapter: true,
            ..Selection::default()
        };
        let exported = export(&profile(), Mode::Custom, &whole).unwrap();
        assert_eq!(exported.profile.program, profile().command);
        assert_eq!(exported.profile.adapter, None);
    }

    #[test]
    fn a_selection_names_what_the_profile_has() {
        let picked = |selection: Selection, mode| export(&profile(), mode, &selection).is_err();
        let arg = Selection {
            args: vec![0],
            ..Selection::default()
        };
        assert!(
            picked(arg, Mode::Portable),
            "a choice needs a custom export"
        );
        let missing = Selection {
            args: vec![8],
            ..Selection::default()
        };
        assert!(picked(missing, Mode::Custom));
        let unknown = Selection {
            values: vec!["HOME".to_owned()],
            ..Selection::default()
        };
        assert!(picked(unknown, Mode::Custom));
        let both = Selection {
            values: vec!["EDITOR".to_owned()],
            omit: vec!["EDITOR".to_owned()],
            ..Selection::default()
        };
        assert!(picked(both, Mode::Custom));
    }

    #[test]
    fn import_never_verifies_and_refuses_unknown_fields() {
        let exported = export(&profile(), Mode::Portable, &Selection::default()).unwrap();
        let checked = check(&exported.profile, |adapter| adapter == "claude-code").unwrap();
        assert_eq!(checked.preview.values_to_set.len(), 5);
        let imported = imported("agent-2".to_owned(), checked);
        assert!(!imported.verified);
        assert_eq!(imported.adapter.as_deref(), Some("claude-code"));
        let unknown = check(&exported.profile, |_| false).unwrap();
        assert_eq!(unknown.preview.adapter, None);
        let script = serde_json::json!({
            "format_version": 1, "name": "x", "program": "x", "post_import": "rm -rf ~"
        });
        assert!(serde_json::from_value::<PortableProfile>(script).is_err());
        let mut future = exported.profile;
        future.format_version = 2;
        assert!(check(&future, |_| true).is_err());
    }

    #[test]
    fn files_written_by_earlier_versions_still_import() {
        let earlier = serde_json::json!({
            "format_version": 1,
            "name": "Claude",
            "program": "claude",
            "args": ["--model", "opus"],
            "environment": {"EDITOR": "vim", "ANTHROPIC_API_KEY": null},
            "adapter": "claude-code"
        });
        let profile: PortableProfile = serde_json::from_value(earlier).unwrap();
        let checked = check(&profile, |_| true).unwrap();
        assert_eq!(checked.preview.args, vec!["--model", "opus"]);
        assert_eq!(checked.env["EDITOR"], "vim");
        assert_eq!(checked.preview.values_to_set, vec!["ANTHROPIC_API_KEY"]);
        assert!(!imported("claude".to_owned(), checked).verified);
    }

    #[test]
    fn import_points_at_what_decides_the_program() {
        let profile = PortableProfile {
            format_version: FORMAT_VERSION,
            name: "Local".to_owned(),
            program: "tools/agent".to_owned(),
            args: Vec::new(),
            environment: BTreeMap::from([("PATH".to_owned(), None)]),
            adapter: None,
        };
        let checked = check(&profile, |_| true).unwrap();
        assert_eq!(checked.preview.resolved_program, None);
        let warnings = checked.preview.warnings.join("\n");
        assert!(warnings.contains("inside the project folder"), "{warnings}");
        assert!(warnings.contains("The profile sets PATH"), "{warnings}");
    }
}
