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

#[derive(Debug, Clone, Serialize)]
pub struct Exported {
    pub profile: PortableProfile,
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

pub fn sensitive_name(name: &str) -> bool {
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

/// Long runs of letters and digits with no path or word structure are kept
/// out: they are usually keys.
fn looks_like_key(value: &str) -> bool {
    let candidate = value.rsplit('=').next().unwrap_or(value);
    candidate.len() >= 24
        && candidate
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && candidate.chars().any(|c| c.is_ascii_digit())
        && candidate.chars().any(|c| c.is_ascii_alphabetic())
}

fn secret_flag(arg: &str) -> bool {
    let name = arg.trim_start_matches('-');
    arg.starts_with('-') && sensitive_name(name.split('=').next().unwrap_or(name))
}

pub fn export(profile: &AgentProfile) -> Exported {
    let homes = homes();
    let mut warnings = Vec::new();
    let program = if personal(&profile.command, &homes) {
        let name = Path::new(&profile.command).file_name().map_or_else(
            || profile.command.clone(),
            |name| name.to_string_lossy().into_owned(),
        );
        warnings.push(format!(
            "The program path is in your user folder; the file names only {name}, found through PATH on import."
        ));
        name
    } else {
        profile.command.clone()
    };
    let mut args = Vec::new();
    let mut skip_value = false;
    for (index, arg) in profile.args.iter().enumerate() {
        if skip_value {
            skip_value = false;
            warnings.push(format!(
                "Argument {} was left out: it follows an option that looks like it takes a secret.",
                index + 1
            ));
            continue;
        }
        if secret_flag(arg) {
            if arg.contains('=') {
                warnings.push(format!(
                    "Argument {} was left out: it looks like it holds a secret.",
                    index + 1
                ));
            } else {
                warnings.push(format!(
                    "Argument {} was left out: it looks like an option that takes a secret.",
                    index + 1
                ));
                skip_value = true;
            }
            continue;
        }
        if looks_like_key(arg) {
            warnings.push(format!(
                "Argument {} was left out: it looks like a key.",
                index + 1
            ));
            continue;
        }
        if personal(arg, &homes) {
            warnings.push(format!(
                "Argument {} was left out: it holds a path in your user folder.",
                index + 1
            ));
            continue;
        }
        args.push(arg.clone());
    }
    let mut environment = BTreeMap::new();
    for (name, value) in &profile.env {
        let kept = if sensitive_name(name) {
            warnings.push(format!(
                "The value of {name} was left out: its name suggests a secret."
            ));
            None
        } else if looks_like_key(value) {
            warnings.push(format!(
                "The value of {name} was left out: it looks like a key."
            ));
            None
        } else if personal(value, &homes) {
            warnings.push(format!(
                "The value of {name} was left out: it holds a path in your user folder."
            ));
            None
        } else {
            Some(value.clone())
        };
        environment.insert(name.clone(), kept);
    }
    Exported {
        profile: PortableProfile {
            format_version: FORMAT_VERSION,
            name: profile.name.clone(),
            program,
            args,
            environment,
            adapter: profile.adapter.clone(),
        },
        warnings,
    }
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
    let cwd = std::env::current_dir().unwrap_or_else(|_| std::env::temp_dir());
    let resolved_program = bridge_core::launch::resolve(&config, &cwd)
        .ok()
        .map(|program| program.path.to_string_lossy().into_owned());
    if resolved_program.is_none() {
        warnings.push(format!("{program} was not found on this computer."));
    }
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

    fn profile() -> AgentProfile {
        AgentProfile {
            id: "claude".to_owned(),
            name: "Claude".to_owned(),
            command: "claude".to_owned(),
            args: vec![
                "--model".to_owned(),
                "opus".to_owned(),
                "--api-key".to_owned(),
                "sk-not-a-real-key".to_owned(),
                "--token=abc".to_owned(),
                "a1b2c3d4e5f6a1b2c3d4e5f6a1b2".to_owned(),
                "/home/someone/notes".to_owned(),
            ],
            env: BTreeMap::from([
                ("ANTHROPIC_API_KEY".to_owned(), "not-real".to_owned()),
                ("EDITOR".to_owned(), "vim".to_owned()),
                ("CACHE".to_owned(), "C:\\Users\\someone\\cache".to_owned()),
            ]),
            adapter: Some("claude-code".to_owned()),
            verified: true,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn export_leaves_out_secrets_and_personal_paths() {
        let exported = export(&profile());
        assert_eq!(exported.profile.args, vec!["--model", "opus"]);
        assert_eq!(exported.profile.environment["ANTHROPIC_API_KEY"], None);
        assert_eq!(
            exported.profile.environment["EDITOR"].as_deref(),
            Some("vim")
        );
        assert_eq!(exported.profile.environment["CACHE"], None);
        assert_eq!(exported.warnings.len(), 7);
        let text = serde_json::to_string(&exported.profile).unwrap();
        for secret in ["not-real", "sk-not", "abc", "someone"] {
            assert!(!text.contains(secret), "{secret}");
        }
    }

    #[test]
    fn import_never_verifies_and_refuses_unknown_fields() {
        let exported = export(&profile());
        let checked = check(&exported.profile, |adapter| adapter == "claude-code").unwrap();
        assert_eq!(
            checked.preview.values_to_set,
            vec!["ANTHROPIC_API_KEY", "CACHE"]
        );
        let imported = imported("claude-2".to_owned(), checked);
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
}
