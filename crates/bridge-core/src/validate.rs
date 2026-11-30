use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{field}: {message}")]
pub struct ValidationError {
    pub field: &'static str,
    pub message: String,
}

impl ValidationError {
    fn new(field: &'static str, message: impl Into<String>) -> Self {
        Self {
            field,
            message: message.into(),
        }
    }
}

pub const MAX_NAME_CHARS: usize = 80;
pub const MAX_COMMAND_CHARS: usize = 1024;
pub const MAX_ARGS: usize = 64;
pub const MAX_ARG_CHARS: usize = 4096;
pub const MAX_ENV_VARS: usize = 64;
pub const MAX_ENV_VALUE_CHARS: usize = 8192;
pub const MAX_PROFILE_ID_CHARS: usize = 48;

pub fn display_name(field: &'static str, value: &str) -> Result<String, ValidationError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(ValidationError::new(field, "must not be empty"));
    }
    if trimmed.chars().count() > MAX_NAME_CHARS {
        return Err(ValidationError::new(
            field,
            format!("must be at most {MAX_NAME_CHARS} characters"),
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(ValidationError::new(
            field,
            "must not contain control characters",
        ));
    }
    Ok(trimmed.to_owned())
}

pub fn profile_id(value: &str) -> Result<String, ValidationError> {
    let valid = !value.is_empty()
        && value.len() <= MAX_PROFILE_ID_CHARS
        && value.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit())
        && value
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if valid {
        Ok(value.to_owned())
    } else {
        Err(ValidationError::new(
            "id",
            "must use lowercase letters, digits and hyphens, starting with a letter or digit",
        ))
    }
}

pub fn slug(name: &str) -> String {
    let mut slug = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
    }
    let slug: String = slug
        .trim_end_matches('-')
        .chars()
        .take(MAX_PROFILE_ID_CHARS)
        .collect();
    let slug = slug.trim_end_matches('-').to_owned();
    if slug.is_empty() {
        "agent".to_owned()
    } else {
        slug
    }
}

pub fn command(value: &str) -> Result<String, ValidationError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(ValidationError::new("command", "must not be empty"));
    }
    if trimmed.chars().count() > MAX_COMMAND_CHARS {
        return Err(ValidationError::new(
            "command",
            format!("must be at most {MAX_COMMAND_CHARS} characters"),
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(ValidationError::new(
            "command",
            "must not contain control characters",
        ));
    }
    Ok(trimmed.to_owned())
}

pub fn args(values: &[String]) -> Result<Vec<String>, ValidationError> {
    if values.len() > MAX_ARGS {
        return Err(ValidationError::new(
            "args",
            format!("at most {MAX_ARGS} arguments"),
        ));
    }
    for (index, arg) in values.iter().enumerate() {
        if arg.chars().count() > MAX_ARG_CHARS {
            return Err(ValidationError::new(
                "args",
                format!("argument {} exceeds {MAX_ARG_CHARS} characters", index + 1),
            ));
        }
        if arg.contains(['\0', '\r', '\n']) {
            return Err(ValidationError::new(
                "args",
                format!(
                    "argument {} contains a line break or NUL character",
                    index + 1
                ),
            ));
        }
    }
    Ok(values.to_vec())
}

pub fn environment(
    values: &BTreeMap<String, String>,
) -> Result<BTreeMap<String, String>, ValidationError> {
    if values.len() > MAX_ENV_VARS {
        return Err(ValidationError::new(
            "env",
            format!("at most {MAX_ENV_VARS} variables"),
        ));
    }
    for (name, value) in values {
        let valid_name = name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        if !valid_name {
            return Err(ValidationError::new(
                "env",
                format!("`{name}` is not a valid variable name"),
            ));
        }
        if value.chars().count() > MAX_ENV_VALUE_CHARS || value.contains('\0') {
            return Err(ValidationError::new(
                "env",
                format!("value of `{name}` is too long or contains a NUL character"),
            ));
        }
    }
    Ok(values.clone())
}

pub fn environment_update(
    values: &BTreeMap<String, Option<String>>,
    stored: &BTreeMap<String, String>,
) -> Result<BTreeMap<String, String>, ValidationError> {
    let mut merged = BTreeMap::new();
    for (name, value) in values {
        let value = match value {
            Some(value) => value.clone(),
            None => stored.get(name).cloned().ok_or_else(|| {
                ValidationError::new("env", format!("`{name}` has no stored value to keep"))
            })?,
        };
        merged.insert(name.clone(), value);
    }
    environment(&merged)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_trimmed_and_bounded() {
        assert_eq!(display_name("name", "  Codex #2 ").unwrap(), "Codex #2");
        assert!(display_name("name", "   ").is_err());
        assert!(display_name("name", "bad\nname").is_err());
        assert!(display_name("name", &"x".repeat(81)).is_err());
        assert_eq!(display_name("name", "Équipe 漢字").unwrap(), "Équipe 漢字");
    }

    #[test]
    fn profile_ids_are_slugs() {
        assert!(profile_id("claude-code").is_ok());
        assert!(profile_id("Claude").is_err());
        assert!(profile_id("-x").is_err());
        assert!(profile_id("a b").is_err());
        assert_eq!(slug("Claude Code (beta)"), "claude-code-beta");
        assert_eq!(slug("   "), "agent");
        assert_eq!(slug("Équipe"), "quipe");
    }

    #[test]
    fn commands_and_args_reject_control_characters() {
        assert_eq!(command(" codex ").unwrap(), "codex");
        assert!(command("").is_err());
        assert!(command("codex\nrm -rf /").is_err());
        assert!(args(&["--model".into(), "gpt 5".into()]).is_ok());
        assert!(args(&["a\nb".into()]).is_err());
        assert!(args(&vec!["x".into(); 65]).is_err());
    }

    #[test]
    fn environment_names_are_portable_identifiers() {
        let mut env = BTreeMap::new();
        env.insert("OPENAI_BASE_URL".to_owned(), "http://localhost".to_owned());
        assert!(environment(&env).is_ok());
        env.insert("BAD-NAME".to_owned(), "x".to_owned());
        assert!(environment(&env).is_err());
        let mut env = BTreeMap::new();
        env.insert("1ABC".to_owned(), "x".to_owned());
        assert!(environment(&env).is_err());
    }

    #[test]
    fn environment_updates_keep_hidden_values_and_drop_removed_names() {
        let stored = BTreeMap::from([
            ("KEEP".to_owned(), "kept".to_owned()),
            ("DROP".to_owned(), "dropped".to_owned()),
        ]);
        let update = BTreeMap::from([
            ("KEEP".to_owned(), None),
            ("NEW".to_owned(), Some("fresh".to_owned())),
        ]);
        assert_eq!(
            environment_update(&update, &stored).unwrap(),
            BTreeMap::from([
                ("KEEP".to_owned(), "kept".to_owned()),
                ("NEW".to_owned(), "fresh".to_owned()),
            ])
        );
        let missing = BTreeMap::from([("OTHER".to_owned(), None)]);
        assert!(environment_update(&missing, &stored).is_err());
        let invalid = BTreeMap::from([("BAD-NAME".to_owned(), Some("x".to_owned()))]);
        assert!(environment_update(&invalid, &stored).is_err());
    }
}
