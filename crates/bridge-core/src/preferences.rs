use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const SCROLLBACK_CHOICES: [u32; 4] = [2_000, 5_000, 10_000, 25_000];
pub const DEFAULT_SCROLLBACK: u32 = 5_000;
pub const MAX_SHORTCUTS: usize = 64;
const MAX_FONT_FAMILY_CHARS: usize = 120;
const MAX_ACTION_CHARS: usize = 48;
const MAX_BINDING_CHARS: usize = 48;
const MAX_WORKTREE_ROOT_CHARS: usize = 1024;
pub const SILENCE_CHOICES: [u32; 5] = [30, 60, 300, 600, 1800];
pub const RETENTION_CHOICES: [u32; 4] = [7, 14, 30, 90];

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CursorStyle {
    #[default]
    Block,
    Bar,
    Underline,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Theme {
    #[default]
    AgentBridgeDark,
    AgentBridgeLight,
    OneDark,
    Nord,
    TokyoNight,
    Monochrome,
}

/// What Ctrl+V does in a terminal, on Windows and Linux: paste the clipboard's text, or reach the
/// program as the control character it was before 1.0.1.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CtrlV {
    #[default]
    Paste,
    Send,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct TerminalPreferences {
    pub font_size: u8,
    pub font_family: String,
    pub line_height: f64,
    pub letter_spacing: i8,
    pub cursor_style: CursorStyle,
    pub cursor_blink: bool,
    pub theme: Theme,
    pub scrollback_lines: u32,
    pub ctrl_v: CtrlV,
}

impl Default for TerminalPreferences {
    fn default() -> Self {
        Self {
            font_size: 13,
            font_family: String::new(),
            line_height: 1.2,
            letter_spacing: 0,
            cursor_style: CursorStyle::Block,
            cursor_blink: true,
            theme: Theme::AgentBridgeDark,
            scrollback_lines: DEFAULT_SCROLLBACK,
            ctrl_v: CtrlV::Paste,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct GitPreferences {
    pub worktree_root: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct SupervisionPreferences {
    pub silence_seconds: u32,
    pub resource_sampling: bool,
    pub desktop_notifications: bool,
    pub retention_days: u32,
}

impl Default for SupervisionPreferences {
    fn default() -> Self {
        Self {
            silence_seconds: 300,
            resource_sampling: true,
            desktop_notifications: false,
            retention_days: 30,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Preferences {
    pub terminal: TerminalPreferences,
    pub confirm_before_stop: bool,
    pub shortcuts: BTreeMap<String, String>,
    pub git: GitPreferences,
    pub supervision: SupervisionPreferences,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            terminal: TerminalPreferences::default(),
            confirm_before_stop: true,
            shortcuts: BTreeMap::new(),
            git: GitPreferences::default(),
            supervision: SupervisionPreferences::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PreferenceError {
    #[error("{0}")]
    Invalid(String),
}

fn invalid(message: impl Into<String>) -> PreferenceError {
    PreferenceError::Invalid(message.into())
}

impl Preferences {
    pub fn validate(&self) -> Result<(), PreferenceError> {
        let terminal = &self.terminal;
        if !(8..=32).contains(&terminal.font_size) {
            return Err(invalid("the font size must be between 8 and 32"));
        }
        if !terminal.line_height.is_finite() || !(1.0..=2.0).contains(&terminal.line_height) {
            return Err(invalid("the line height must be between 1.0 and 2.0"));
        }
        if !(-2..=8).contains(&terminal.letter_spacing) {
            return Err(invalid(
                "the letter spacing must be between -2 and 8 pixels",
            ));
        }
        if terminal.font_family.chars().count() > MAX_FONT_FAMILY_CHARS
            || !terminal.font_family.chars().all(|character| {
                character.is_alphanumeric()
                    || matches!(character, ' ' | ',' | '-' | '_' | '.' | '\'' | '"')
            })
        {
            return Err(invalid(
                "the font family may contain letters, digits, spaces and , - _ . ' \" only",
            ));
        }
        if !SCROLLBACK_CHOICES.contains(&terminal.scrollback_lines) {
            return Err(invalid(
                "the scrollback must be 2,000, 5,000, 10,000 or 25,000 lines",
            ));
        }
        if !SILENCE_CHOICES.contains(&self.supervision.silence_seconds) {
            return Err(invalid(
                "the silence threshold must be 30 seconds, or 1, 5, 10 or 30 minutes",
            ));
        }
        if !RETENTION_CHOICES.contains(&self.supervision.retention_days) {
            return Err(invalid(
                "supervision events are kept for 7, 14, 30 or 90 days",
            ));
        }
        let root = &self.git.worktree_root;
        if !root.is_empty()
            && (root.chars().count() > MAX_WORKTREE_ROOT_CHARS
                || root.chars().any(char::is_control)
                || !std::path::Path::new(root).is_absolute())
        {
            return Err(invalid(
                "the worktree folder must be an absolute path, or empty for the default",
            ));
        }
        if self.shortcuts.len() > MAX_SHORTCUTS {
            return Err(invalid("too many shortcut overrides"));
        }
        for (action, binding) in &self.shortcuts {
            if !valid_action(action) {
                return Err(invalid(format!("{action:?} is not a valid action name")));
            }
            if !binding.is_empty() && !valid_binding(binding) {
                return Err(invalid(format!(
                    "{binding:?} is not a valid key combination"
                )));
            }
        }
        Ok(())
    }

    pub fn from_stored(value: &Value) -> Self {
        serde_json::from_value::<Self>(value.clone())
            .ok()
            .filter(|preferences| preferences.validate().is_ok())
            .unwrap_or_else(|| {
                tracing::warn!("stored preferences are invalid, using defaults");
                Self::default()
            })
    }

    /// What the database keeps. 1.0.0 opens the same database and refuses preferences with a field it
    /// does not know, so `ctrl_v` is left out unless it was changed.
    pub fn to_stored(&self) -> Result<Value, serde_json::Error> {
        let mut stored = serde_json::to_value(self)?;
        if self.terminal.ctrl_v == CtrlV::default()
            && let Some(terminal) = stored.get_mut("terminal").and_then(Value::as_object_mut)
        {
            terminal.remove("ctrl_v");
        }
        Ok(stored)
    }

    pub fn from_legacy(value: &Value) -> Self {
        let mut preferences = Self::default();
        let field = |name: &str| value.get(name);
        if let Some(size) = field("terminal_font_size").and_then(Value::as_u64) {
            preferences.terminal.font_size = u8::try_from(size.clamp(8, 32)).unwrap_or(13);
        }
        if let Some(tenths) = field("terminal_line_height").and_then(Value::as_u64) {
            preferences.terminal.line_height = (tenths.clamp(10, 20) as f64) / 10.0;
        }
        if let Some(style) = field("terminal_cursor_style")
            .cloned()
            .and_then(|style| serde_json::from_value(style).ok())
        {
            preferences.terminal.cursor_style = style;
        }
        if let Some(blink) = field("terminal_cursor_blink").and_then(Value::as_bool) {
            preferences.terminal.cursor_blink = blink;
        }
        if let Some(lines) = field("terminal_scrollback").and_then(Value::as_u64) {
            preferences.terminal.scrollback_lines = SCROLLBACK_CHOICES
                .into_iter()
                .find(|choice| u64::from(*choice) >= lines)
                .unwrap_or(SCROLLBACK_CHOICES[SCROLLBACK_CHOICES.len() - 1]);
        }
        if let Some(confirm) = field("confirm_before_stop").and_then(Value::as_bool) {
            preferences.confirm_before_stop = confirm;
        }
        preferences
    }

    pub fn patched(&self, patch: &Value) -> Result<Self, PreferenceError> {
        if !patch.is_object() {
            return Err(invalid("preferences must be sent as a JSON object"));
        }
        let mut merged = serde_json::to_value(self).map_err(|error| invalid(error.to_string()))?;
        merge_patch(&mut merged, patch);
        let preferences: Self =
            serde_json::from_value(merged).map_err(|error| invalid(error.to_string()))?;
        preferences.validate()?;
        Ok(preferences)
    }
}

fn merge_patch(target: &mut Value, patch: &Value) {
    let Value::Object(patch) = patch else {
        *target = patch.clone();
        return;
    };
    if !target.is_object() {
        *target = Value::Object(serde_json::Map::new());
    }
    let Value::Object(target) = target else {
        return;
    };
    for (key, value) in patch {
        if value.is_null() {
            target.remove(key);
        } else {
            merge_patch(target.entry(key.clone()).or_insert(Value::Null), value);
        }
    }
}

fn valid_action(action: &str) -> bool {
    action.len() <= MAX_ACTION_CHARS
        && action.split('.').all(|part| {
            part.bytes()
                .next()
                .is_some_and(|byte| byte.is_ascii_lowercase())
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        })
}

fn valid_binding(binding: &str) -> bool {
    binding.len() <= MAX_BINDING_CHARS
        && binding
            .split('+')
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_alphanumeric()))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn defaults_are_valid() {
        assert_eq!(Preferences::default().validate(), Ok(()));
        assert_eq!(Preferences::from_stored(&json!({})), Preferences::default());
    }

    #[test]
    fn legacy_preferences_are_carried_over() {
        let preferences = Preferences::from_legacy(&json!({
            "terminal_font_size": 15,
            "terminal_line_height": 14,
            "terminal_cursor_style": "bar",
            "terminal_cursor_blink": false,
            "terminal_scrollback": 3000,
            "confirm_before_stop": false
        }));
        assert_eq!(preferences.terminal.font_size, 15);
        assert!((preferences.terminal.line_height - 1.4).abs() < 1e-9);
        assert_eq!(preferences.terminal.cursor_style, CursorStyle::Bar);
        assert!(!preferences.terminal.cursor_blink);
        assert_eq!(preferences.terminal.scrollback_lines, 5_000);
        assert!(!preferences.confirm_before_stop);
        assert_eq!(preferences.validate(), Ok(()));
        let huge = Preferences::from_legacy(
            &json!({"terminal_scrollback": 100_000, "terminal_font_size": 200}),
        );
        assert_eq!(huge.terminal.scrollback_lines, 25_000);
        assert_eq!(huge.terminal.font_size, 32);
    }

    #[test]
    fn patches_merge_nested_objects_and_remove_null_entries() {
        let mut preferences = Preferences::default();
        preferences
            .shortcuts
            .insert("tab.next".into(), "Mod+Alt+ArrowRight".into());
        let patched = preferences
            .patched(&json!({
                "terminal": {"theme": "nord", "scrollback_lines": 10000},
                "shortcuts": {"tab.next": null, "palette.open": "", "group.split-right": "Mod+Alt+H"}
            }))
            .unwrap();
        assert_eq!(patched.terminal.theme, Theme::Nord);
        assert_eq!(patched.terminal.scrollback_lines, 10_000);
        assert_eq!(patched.terminal.font_size, 13);
        assert!(!patched.shortcuts.contains_key("tab.next"));
        assert_eq!(patched.shortcuts["palette.open"], "");
        assert_eq!(patched.shortcuts["group.split-right"], "Mod+Alt+H");
    }

    #[test]
    fn ctrl_v_pastes_unless_changed_and_is_stored_only_then() {
        let before: Value = json!({"terminal": {"font_size": 15}});
        let preferences = Preferences::from_stored(&before);
        assert_eq!(preferences.terminal.ctrl_v, CtrlV::Paste);
        assert_eq!(preferences.terminal.font_size, 15);
        let stored = preferences.to_stored().unwrap();
        assert_eq!(stored["terminal"]["font_size"], 15);
        assert!(stored["terminal"].get("ctrl_v").is_none());

        let sent = preferences
            .patched(&json!({"terminal": {"ctrl_v": "send"}}))
            .unwrap();
        assert_eq!(sent.terminal.ctrl_v, CtrlV::Send);
        let stored = sent.to_stored().unwrap();
        assert_eq!(stored["terminal"]["ctrl_v"], "send");
        assert_eq!(Preferences::from_stored(&stored), sent);
        for back in [json!("paste"), Value::Null] {
            let patch = json!({"terminal": {"ctrl_v": back}});
            assert_eq!(sent.patched(&patch).unwrap(), preferences);
        }
        assert!(
            preferences
                .patched(&json!({"terminal": {"ctrl_v": "type"}}))
                .is_err()
        );
    }

    #[test]
    fn invalid_patches_are_refused() {
        let preferences = Preferences::default();
        for patch in [
            json!({"terminal": {"scrollback_lines": 1_000_000}}),
            json!({"terminal": {"font_size": 99}}),
            json!({"terminal": {"line_height": 9.5}}),
            json!({"terminal": {"theme": "neon"}}),
            json!({"terminal": {"font_family": "x; background: url(evil)"}}),
            json!({"terminal": {"unknown": true}}),
            json!({"shortcuts": {"Tab Next": "Mod+K"}}),
            json!({"shortcuts": {"tab.next": "Mod+<script>"}}),
            json!({"colour": "blue"}),
            json!({"git": {"worktree_root": "relative/trees"}}),
            json!({"git": {"worktree_root": "/trees
next"}}),
            json!({"git": {"unknown": true}}),
            json!([1, 2]),
        ] {
            assert!(preferences.patched(&patch).is_err(), "{patch} was accepted");
        }
    }

    #[test]
    fn the_worktree_folder_is_optional_and_absolute() {
        let preferences = Preferences::default();
        assert_eq!(preferences.git.worktree_root, "");
        let root = std::env::temp_dir().join("trees");
        let patched = preferences
            .patched(&json!({"git": {"worktree_root": root.to_str().unwrap()}}))
            .unwrap();
        assert_eq!(patched.git.worktree_root, root.to_str().unwrap());
        let cleared = patched
            .patched(&json!({"git": {"worktree_root": ""}}))
            .unwrap();
        assert_eq!(cleared, Preferences::default());
        let stored: Preferences = serde_json::from_value(json!({
            "terminal": {}, "confirm_before_stop": false, "shortcuts": {}
        }))
        .unwrap();
        assert_eq!(stored.git, GitPreferences::default());
    }
}
