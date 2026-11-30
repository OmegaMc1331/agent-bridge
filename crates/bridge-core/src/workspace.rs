use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::model::{ProjectId, SessionId};

pub const MAX_SAVED_LAYOUTS: usize = 50;
pub const MAX_GROUPS: usize = 8;
pub const MAX_TABS: usize = 32;
pub const MAX_RECENT: usize = 12;
pub const MIN_RATIO: f64 = 0.1;
pub const MAX_RATIO: f64 = 0.9;
const MAX_NODE_ID_CHARS: usize = 40;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Horizontal,
    Vertical,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Group {
    pub id: String,
    #[serde(default)]
    pub tabs: Vec<SessionId>,
    #[serde(default)]
    pub active: Option<SessionId>,
}

impl Group {
    pub fn new(id: impl Into<String>, tabs: Vec<SessionId>) -> Self {
        let active = tabs.first().copied();
        Self {
            id: id.into(),
            tabs,
            active,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Split {
    pub id: String,
    pub direction: Direction,
    #[serde(default = "half")]
    pub ratio: f64,
    pub children: Box<[LayoutNode; 2]>,
}

const fn half() -> f64 {
    0.5
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LayoutNode {
    Group(Group),
    Split(Split),
}

impl LayoutNode {
    fn split(id: &str, direction: Direction, ratio: f64, first: Self, second: Self) -> Self {
        Self::Split(Split {
            id: id.to_owned(),
            direction,
            ratio,
            children: Box::new([first, second]),
        })
    }

    fn groups<'a>(&'a self, out: &mut Vec<&'a Group>) {
        match self {
            Self::Group(group) => out.push(group),
            Self::Split(split) => {
                for child in split.children.iter() {
                    child.groups(out);
                }
            }
        }
    }

    fn ids<'a>(&'a self, out: &mut Vec<&'a str>) {
        match self {
            Self::Group(group) => out.push(&group.id),
            Self::Split(split) => {
                out.push(&split.id);
                for child in split.children.iter() {
                    child.ids(out);
                }
            }
        }
    }

    fn retain_tabs(&mut self, keep: &mut impl FnMut(SessionId) -> bool) -> usize {
        match self {
            Self::Group(group) => {
                let before = group.tabs.len();
                group.tabs.retain(|tab| keep(*tab));
                if group
                    .active
                    .is_none_or(|active| !group.tabs.contains(&active))
                {
                    group.active = group.tabs.first().copied();
                }
                before - group.tabs.len()
            }
            Self::Split(split) => {
                if !split.ratio.is_finite() {
                    split.ratio = half();
                }
                split.ratio = split.ratio.clamp(MIN_RATIO, MAX_RATIO);
                let [first, second] = &mut *split.children;
                first.retain_tabs(keep) + second.retain_tabs(keep)
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum LayoutError {
    #[error("a layout can have at most {MAX_GROUPS} groups")]
    TooManyGroups,
    #[error("a group can have at most {MAX_TABS} tabs")]
    TooManyTabs,
    #[error("layout node ids must be unique and made of 1 to 40 letters, digits, '-' or '_'")]
    InvalidId,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Layout {
    pub root: LayoutNode,
    #[serde(default)]
    pub focused_group: Option<String>,
    #[serde(default)]
    pub maximized_group: Option<String>,
}

impl Default for Layout {
    fn default() -> Self {
        Self::single(Vec::new())
    }
}

impl Layout {
    pub fn single(tabs: Vec<SessionId>) -> Self {
        Self {
            root: LayoutNode::Group(Group::new("group-1", tabs)),
            focused_group: Some("group-1".to_owned()),
            maximized_group: None,
        }
    }

    pub fn groups(&self) -> Vec<&Group> {
        let mut groups = Vec::new();
        self.root.groups(&mut groups);
        groups
    }

    pub fn sessions(&self) -> Vec<SessionId> {
        self.groups()
            .into_iter()
            .flat_map(|group| group.tabs.iter().copied())
            .collect()
    }

    pub fn validate(&self) -> Result<(), LayoutError> {
        let groups = self.groups();
        if groups.len() > MAX_GROUPS {
            return Err(LayoutError::TooManyGroups);
        }
        if groups.iter().any(|group| group.tabs.len() > MAX_TABS) {
            return Err(LayoutError::TooManyTabs);
        }
        let mut ids = Vec::new();
        self.root.ids(&mut ids);
        let mut seen = HashSet::new();
        if ids.iter().all(|id| valid_node_id(id) && seen.insert(*id)) {
            Ok(())
        } else {
            Err(LayoutError::InvalidId)
        }
    }

    pub fn retain_sessions(&mut self, known: &HashSet<SessionId>) -> usize {
        let mut seen = HashSet::new();
        let dropped = self
            .root
            .retain_tabs(&mut |tab| known.contains(&tab) && seen.insert(tab));
        let groups: Vec<String> = self.groups().iter().map(|group| group.id.clone()).collect();
        if self
            .focused_group
            .as_ref()
            .is_none_or(|focused| !groups.contains(focused))
        {
            self.focused_group = groups.first().cloned();
        }
        if groups.len() < 2
            || self
                .maximized_group
                .as_ref()
                .is_some_and(|maximized| !groups.contains(maximized))
        {
            self.maximized_group = None;
        }
        dropped
    }

    pub fn repaired(self) -> Self {
        if self.validate().is_ok() {
            return self;
        }
        let mut tabs = Vec::new();
        for tab in self.sessions() {
            if tabs.len() < MAX_TABS && !tabs.contains(&tab) {
                tabs.push(tab);
            }
        }
        Self::single(tabs)
    }
}

fn valid_node_id(id: &str) -> bool {
    (1..=MAX_NODE_ID_CHARS).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Workspace {
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub layout: Layout,
    #[serde(default)]
    pub selected_project: Option<ProjectId>,
    #[serde(default)]
    pub collapsed_projects: Vec<ProjectId>,
    #[serde(default)]
    pub recent_sessions: Vec<SessionId>,
}

impl Workspace {
    pub fn normalize(
        &mut self,
        sessions: &HashSet<SessionId>,
        projects: &HashSet<ProjectId>,
    ) -> usize {
        let dropped = self.layout.retain_sessions(sessions);
        self.selected_project = self
            .selected_project
            .filter(|project| projects.contains(project));
        let mut seen = HashSet::new();
        self.collapsed_projects
            .retain(|project| projects.contains(project) && seen.insert(*project));
        let mut seen = HashSet::new();
        self.recent_sessions
            .retain(|session| sessions.contains(session) && seen.insert(*session));
        self.recent_sessions.truncate(MAX_RECENT);
        dropped
    }

    pub fn from_stored(value: &Value) -> Self {
        if value.get("layout").is_some_and(Value::is_object) {
            match serde_json::from_value::<Self>(value.clone()) {
                Ok(mut workspace) => {
                    workspace.layout = workspace.layout.repaired();
                    workspace
                }
                Err(error) => {
                    tracing::warn!(%error, "stored workspace is invalid, using defaults");
                    Self::default()
                }
            }
        } else {
            Self::from_legacy(value)
        }
    }

    pub fn from_legacy(value: &Value) -> Self {
        let session = |value: Option<&Value>| {
            value
                .and_then(Value::as_str)
                .and_then(|text| text.parse::<SessionId>().ok())
        };
        let pane = |index: usize| {
            let tabs = session(value.get("panes").and_then(|panes| panes.get(index)))
                .into_iter()
                .collect();
            LayoutNode::Group(Group::new(format!("group-{}", index + 1), tabs))
        };
        let size = |name: &str| {
            value
                .get("pane_sizes")
                .and_then(|sizes| sizes.get(name))
                .and_then(Value::as_f64)
                .filter(|ratio| ratio.is_finite())
                .map_or(half(), |ratio| ratio.clamp(MIN_RATIO, MAX_RATIO))
        };
        let kind = value
            .get("layout")
            .and_then(Value::as_str)
            .unwrap_or("single");
        let (root, panes) = match kind {
            "split" => (
                LayoutNode::split(
                    "split-1",
                    Direction::Horizontal,
                    size("split"),
                    pane(0),
                    pane(1),
                ),
                2,
            ),
            "quad" => {
                let columns = size("quad_columns");
                let top =
                    LayoutNode::split("split-2", Direction::Horizontal, columns, pane(0), pane(1));
                let bottom =
                    LayoutNode::split("split-3", Direction::Horizontal, columns, pane(2), pane(3));
                (
                    LayoutNode::split(
                        "split-1",
                        Direction::Vertical,
                        size("quad_rows"),
                        top,
                        bottom,
                    ),
                    4,
                )
            }
            _ => (pane(0), 1),
        };
        let selected = session(value.get("selected_session"));
        let mut layout = Layout {
            root,
            focused_group: Some("group-1".to_owned()),
            maximized_group: value
                .get("maximized_pane")
                .and_then(Value::as_u64)
                .filter(|pane| panes > 1 && *pane < panes as u64)
                .map(|pane| format!("group-{}", pane + 1)),
        };
        if let Some(selected) = selected
            && let Some(group) = layout
                .groups()
                .into_iter()
                .find(|group| group.tabs.contains(&selected))
        {
            layout.focused_group = Some(group.id.clone());
        }
        let ids = |name: &str| -> Vec<ProjectId> {
            value
                .get(name)
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str()?.parse().ok())
                        .collect()
                })
                .unwrap_or_default()
        };
        Self {
            revision: 0,
            layout,
            selected_project: value
                .get("selected_project")
                .and_then(Value::as_str)
                .and_then(|text| text.parse().ok()),
            collapsed_projects: ids("collapsed_projects"),
            recent_sessions: selected.into_iter().collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedLayout {
    pub id: Uuid,
    pub name: String,
    pub layout: Layout,
    pub created_at: i64,
    pub updated_at: i64,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn group(id: &str, tabs: &[SessionId]) -> LayoutNode {
        LayoutNode::Group(Group::new(id, tabs.to_vec()))
    }

    #[test]
    fn layouts_round_trip_through_json() {
        let a = Uuid::new_v4();
        let layout = Layout {
            root: LayoutNode::split(
                "split-1",
                Direction::Vertical,
                0.3,
                group("group-1", &[a]),
                group("group-2", &[]),
            ),
            focused_group: Some("group-2".into()),
            maximized_group: None,
        };
        let text = serde_json::to_string(&layout).unwrap();
        assert!(text.contains(r#""type":"split""#));
        assert!(text.contains(r#""direction":"vertical""#));
        assert_eq!(serde_json::from_str::<Layout>(&text).unwrap(), layout);
    }

    #[test]
    fn validation_enforces_limits_and_unique_ids() {
        let mut root = group("group-0", &[]);
        for index in 1..MAX_GROUPS {
            root = LayoutNode::split(
                &format!("split-{index}"),
                Direction::Horizontal,
                0.5,
                root,
                group(&format!("group-{index}"), &[]),
            );
        }
        let mut layout = Layout {
            root: root.clone(),
            focused_group: None,
            maximized_group: None,
        };
        assert_eq!(layout.validate(), Ok(()));
        layout.root = LayoutNode::split(
            "split-x",
            Direction::Vertical,
            0.5,
            root,
            group("extra", &[]),
        );
        assert_eq!(layout.validate(), Err(LayoutError::TooManyGroups));

        let duplicate = Layout {
            root: LayoutNode::split(
                "same",
                Direction::Horizontal,
                0.5,
                group("same", &[]),
                group("b", &[]),
            ),
            focused_group: None,
            maximized_group: None,
        };
        assert_eq!(duplicate.validate(), Err(LayoutError::InvalidId));
        let bad = Layout::single(Vec::new());
        let mut bad = bad;
        if let LayoutNode::Group(group) = &mut bad.root {
            group.id = "<script>".into();
        }
        assert_eq!(bad.validate(), Err(LayoutError::InvalidId));

        let tabs: Vec<SessionId> = (0..=MAX_TABS).map(|_| Uuid::new_v4()).collect();
        assert_eq!(
            Layout::single(tabs).validate(),
            Err(LayoutError::TooManyTabs)
        );
    }

    #[test]
    fn unknown_and_duplicate_sessions_are_dropped() {
        let (a, b, gone) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let mut layout = Layout {
            root: LayoutNode::split(
                "split-1",
                Direction::Horizontal,
                f64::NAN,
                LayoutNode::Group(Group {
                    id: "left".into(),
                    tabs: vec![a, gone, b],
                    active: Some(gone),
                }),
                LayoutNode::Group(Group {
                    id: "right".into(),
                    tabs: vec![b],
                    active: Some(b),
                }),
            ),
            focused_group: Some("missing".into()),
            maximized_group: Some("missing".into()),
        };
        let dropped = layout.retain_sessions(&HashSet::from([a, b]));
        assert_eq!(dropped, 2);
        let groups = layout.groups();
        assert_eq!(groups[0].tabs, vec![a, b]);
        assert_eq!(groups[0].active, Some(a));
        assert!(groups[1].tabs.is_empty());
        assert_eq!(groups[1].active, None);
        assert_eq!(layout.focused_group.as_deref(), Some("left"));
        assert_eq!(layout.maximized_group, None);
        let LayoutNode::Split(split) = &layout.root else {
            panic!("root is a split")
        };
        assert!((split.ratio - 0.5).abs() < f64::EPSILON);
    }

    #[test]
    fn ratios_are_clamped() {
        let mut layout = Layout {
            root: LayoutNode::split(
                "s",
                Direction::Horizontal,
                7.0,
                group("a", &[]),
                group("b", &[]),
            ),
            focused_group: None,
            maximized_group: None,
        };
        layout.retain_sessions(&HashSet::new());
        let LayoutNode::Split(split) = &layout.root else {
            panic!("root is a split")
        };
        assert!((split.ratio - MAX_RATIO).abs() < f64::EPSILON);
    }

    #[test]
    fn invalid_stored_layouts_are_repaired_without_losing_tabs() {
        let (a, b) = (Uuid::new_v4(), Uuid::new_v4());
        let layout = Layout {
            root: LayoutNode::split(
                "x",
                Direction::Horizontal,
                0.5,
                group("x", &[a]),
                group("y", &[b, a]),
            ),
            focused_group: None,
            maximized_group: None,
        };
        let repaired = layout.repaired();
        assert_eq!(repaired.sessions(), vec![a, b]);
        assert_eq!(repaired.validate(), Ok(()));
    }

    #[test]
    fn legacy_quad_layouts_become_nested_splits() {
        let panes: Vec<SessionId> = (0..4).map(|_| Uuid::new_v4()).collect();
        let project = Uuid::new_v4();
        let legacy = json!({
            "selected_project": project,
            "selected_session": panes[3],
            "layout": "quad",
            "panes": [panes[0], panes[1], null, panes[3]],
            "pane_sizes": {"split": 0.4, "quad_columns": 0.3, "quad_rows": 0.7},
            "maximized_pane": 1,
            "collapsed_projects": [project, "not-a-uuid"],
            "preferences": {"terminal_font_size": 15}
        });
        let workspace = Workspace::from_stored(&legacy);
        assert_eq!(workspace.selected_project, Some(project));
        assert_eq!(workspace.collapsed_projects, vec![project]);
        assert_eq!(workspace.recent_sessions, vec![panes[3]]);
        assert_eq!(workspace.layout.focused_group.as_deref(), Some("group-4"));
        assert_eq!(workspace.layout.maximized_group.as_deref(), Some("group-2"));
        assert_eq!(workspace.layout.validate(), Ok(()));
        let LayoutNode::Split(rows) = &workspace.layout.root else {
            panic!("quad becomes a split")
        };
        assert_eq!(rows.direction, Direction::Vertical);
        assert!((rows.ratio - 0.7).abs() < f64::EPSILON);
        let LayoutNode::Split(top) = &rows.children[0] else {
            panic!("top row is a split")
        };
        assert_eq!(top.direction, Direction::Horizontal);
        assert!((top.ratio - 0.3).abs() < f64::EPSILON);
        let tabs: Vec<Vec<SessionId>> = workspace
            .layout
            .groups()
            .iter()
            .map(|group| group.tabs.clone())
            .collect();
        assert_eq!(
            tabs,
            vec![vec![panes[0]], vec![panes[1]], vec![], vec![panes[3]]]
        );
    }

    #[test]
    fn legacy_single_and_split_layouts_convert() {
        let a = Uuid::new_v4();
        let single = Workspace::from_stored(&json!({"layout": "single", "panes": [a]}));
        assert_eq!(single.layout, Layout::single(vec![a]));
        let split = Workspace::from_stored(
            &json!({"layout": "split", "panes": [null, a], "maximized_pane": 0}),
        );
        let groups = split.layout.groups();
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[1].tabs, vec![a]);
        assert_eq!(split.layout.maximized_group.as_deref(), Some("group-1"));
        assert_eq!(Workspace::from_stored(&json!({})), Workspace::default());
        assert_eq!(
            Workspace::from_stored(&json!({"layout": "hexagonal"})),
            Workspace::default()
        );
    }

    #[test]
    fn normalizing_drops_references_to_deleted_records() {
        let (a, b) = (Uuid::new_v4(), Uuid::new_v4());
        let (p, q) = (Uuid::new_v4(), Uuid::new_v4());
        let mut workspace = Workspace {
            revision: 3,
            layout: Layout::single(vec![a, b]),
            selected_project: Some(q),
            collapsed_projects: vec![p, q, p],
            recent_sessions: vec![b, a, b],
        };
        let dropped = workspace.normalize(&HashSet::from([a]), &HashSet::from([p]));
        assert_eq!(dropped, 1);
        assert_eq!(workspace.layout.sessions(), vec![a]);
        assert_eq!(workspace.selected_project, None);
        assert_eq!(workspace.collapsed_projects, vec![p]);
        assert_eq!(workspace.recent_sessions, vec![a]);
    }
}
