use std::path::Path;
use std::time::Duration;

use serde::Serialize;

use crate::diff::{FileChange, parse_numstat};
use crate::exec::Limits;
use crate::{Git, GitError, failure, split_nul, utf8};

const STATUS: Limits = Limits::read(Duration::from_secs(30), 32 << 20);
const NUMSTAT: Limits = Limits::read(Duration::from_secs(30), 8 << 20);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    Changed,
    Renamed,
    Copied,
    Unmerged,
    Untracked,
    Ignored,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct StatusEntry {
    pub kind: EntryKind,
    pub index: char,
    pub worktree: char,
    pub path: String,
    pub original_path: Option<String>,
    pub submodule: bool,
}

impl StatusEntry {
    pub fn staged(&self) -> bool {
        matches!(
            self.kind,
            EntryKind::Changed | EntryKind::Renamed | EntryKind::Copied
        ) && self.index != '.'
    }

    pub fn unstaged(&self) -> bool {
        matches!(
            self.kind,
            EntryKind::Changed | EntryKind::Renamed | EntryKind::Copied
        ) && self.worktree != '.'
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Status {
    pub oid: Option<String>,
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    pub entries: Vec<StatusEntry>,
    pub unreadable: usize,
    pub truncated: bool,
}

impl Status {
    pub fn detached(&self) -> bool {
        self.branch.is_none()
    }

    pub fn conflicted(&self) -> usize {
        self.count(EntryKind::Unmerged)
    }

    pub fn untracked(&self) -> usize {
        self.count(EntryKind::Untracked)
    }

    pub fn ignored(&self) -> usize {
        self.count(EntryKind::Ignored)
    }

    pub fn staged(&self) -> usize {
        self.entries.iter().filter(|entry| entry.staged()).count()
    }

    pub fn unstaged(&self) -> usize {
        self.entries.iter().filter(|entry| entry.unstaged()).count()
    }

    pub fn clean(&self) -> bool {
        self.unreadable == 0
            && !self.truncated
            && self
                .entries
                .iter()
                .all(|entry| entry.kind == EntryKind::Ignored)
    }

    fn count(&self, kind: EntryKind) -> usize {
        self.entries
            .iter()
            .filter(|entry| entry.kind == kind)
            .count()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Operation {
    Merge,
    Rebase,
    Am,
    CherryPick,
    Revert,
    Bisect,
}

pub fn operations_in_progress(git_dir: &Path) -> Vec<Operation> {
    let exists = |name: &str| git_dir.join(name).exists();
    let mut found = Vec::new();
    if exists("MERGE_HEAD") {
        found.push(Operation::Merge);
    }
    if exists("rebase-merge") || (exists("rebase-apply") && !exists("rebase-apply/applying")) {
        found.push(Operation::Rebase);
    }
    if exists("rebase-apply/applying") {
        found.push(Operation::Am);
    }
    if exists("CHERRY_PICK_HEAD") || exists("sequencer/todo") && !exists("REVERT_HEAD") {
        found.push(Operation::CherryPick);
    }
    if exists("REVERT_HEAD") {
        found.push(Operation::Revert);
    }
    if exists("BISECT_LOG") {
        found.push(Operation::Bisect);
    }
    found
}

pub(crate) fn parse_status(output: &[u8], truncated: bool) -> Result<Status, GitError> {
    let mut status = Status {
        truncated,
        ..Status::default()
    };
    let mut fields = split_nul(output).peekable();
    while let Some(field) = fields.next() {
        if field.is_empty() {
            continue;
        }
        if truncated && fields.peek().is_none() {
            break;
        }
        let Some(record) = utf8(field) else {
            if field.starts_with(b"2 ") {
                fields.next();
            }
            status.unreadable += 1;
            continue;
        };
        if let Some(header) = record.strip_prefix("# ") {
            read_header(&mut status, header);
            continue;
        }
        let entry = match record.as_bytes().first() {
            Some(b'1') => changed(&record, 9, EntryKind::Changed, None)?,
            Some(b'2') => {
                let original = fields.next().map(utf8);
                let Some(Some(original)) = original else {
                    status.unreadable += 1;
                    continue;
                };
                let kind = if record
                    .split(' ')
                    .nth(8)
                    .is_some_and(|score| score.starts_with('C'))
                {
                    EntryKind::Copied
                } else {
                    EntryKind::Renamed
                };
                changed(&record, 10, kind, Some(original))?
            }
            Some(b'u') => changed(&record, 11, EntryKind::Unmerged, None)?,
            Some(b'?') => plain(&record, EntryKind::Untracked)?,
            Some(b'!') => plain(&record, EntryKind::Ignored)?,
            _ => {
                return Err(GitError::UnexpectedOutput(format!(
                    "unknown status record `{}`",
                    record.chars().take(40).collect::<String>()
                )));
            }
        };
        status.entries.push(entry);
    }
    Ok(status)
}

fn read_header(status: &mut Status, header: &str) {
    let (key, value) = header.split_once(' ').unwrap_or((header, ""));
    match key {
        "branch.oid" if value != "(initial)" => status.oid = Some(value.to_owned()),
        "branch.head" if value != "(detached)" => status.branch = Some(value.to_owned()),
        "branch.upstream" => status.upstream = Some(value.to_owned()),
        "branch.ab" => {
            let mut counts = value.split(' ');
            status.ahead = counts
                .next()
                .and_then(|ahead| ahead.trim_start_matches('+').parse().ok());
            status.behind = counts
                .next()
                .and_then(|behind| behind.trim_start_matches('-').parse().ok());
        }
        _ => {}
    }
}

fn changed(
    record: &str,
    fields: usize,
    kind: EntryKind,
    original_path: Option<String>,
) -> Result<StatusEntry, GitError> {
    let parts: Vec<&str> = record.splitn(fields, ' ').collect();
    if parts.len() != fields {
        return Err(GitError::UnexpectedOutput(format!(
            "a status record has {} fields instead of {fields}",
            parts.len()
        )));
    }
    let mut states = parts[1].chars();
    let index = states.next().unwrap_or('.');
    let worktree = states.next().unwrap_or('.');
    Ok(StatusEntry {
        kind,
        index,
        worktree,
        path: parts[fields - 1].to_owned(),
        original_path,
        submodule: parts[2].starts_with('S'),
    })
}

fn plain(record: &str, kind: EntryKind) -> Result<StatusEntry, GitError> {
    let path = record
        .get(2..)
        .filter(|path| !path.is_empty())
        .ok_or_else(|| GitError::UnexpectedOutput("a status record has no path".into()))?;
    let state = if kind == EntryKind::Untracked {
        '?'
    } else {
        '!'
    };
    Ok(StatusEntry {
        kind,
        index: state,
        worktree: state,
        path: path.to_owned(),
        original_path: None,
        submodule: false,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    Changes,
    Everything,
}

impl Git {
    pub async fn status(&self, worktree: &Path, scope: Scope) -> Result<Status, GitError> {
        let mut args = vec![
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--find-renames",
            "--untracked-files=normal",
        ];
        if scope == Scope::Everything {
            args.extend(["--ignored=traditional", "--ignore-submodules=none"]);
        }
        let output = self.run(Some(worktree), &args, STATUS).await?;
        if !output.truncated && !output.success {
            return Err(failure(&output.stderr));
        }
        parse_status(&output.stdout, output.truncated)
    }

    pub async fn numstat(
        &self,
        worktree: &Path,
        staged: bool,
    ) -> Result<Vec<FileChange>, GitError> {
        let mut args = vec![
            "diff",
            "--numstat",
            "-z",
            "--find-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
        ];
        if staged {
            args.push("--cached");
        }
        let output = self.run(Some(worktree), &args, NUMSTAT).await?.complete()?;
        if !output.success {
            return Err(failure(&output.stderr));
        }
        Ok(parse_numstat(&output.stdout))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OID: &str = "1111111111111111111111111111111111111111";

    #[test]
    fn porcelain_v2_records_are_read() {
        let output = format!(
            "# branch.oid {OID}\0# branch.head feature/api\0# branch.upstream origin/feature/api\0# branch.ab +3 -2\0\
1 M. N... 100644 100644 100644 {OID} {OID} src/staged file.rs\0\
1 .M N... 100644 100644 100644 {OID} {OID} -leading-dash.txt\0\
1 MM N... 100644 100644 100644 {OID} {OID} both.txt\0\
1 A. N... 000000 100644 100644 {OID} {OID} added.txt\0\
1 .D N... 100644 100644 000000 {OID} {OID} gone.txt\0\
2 R. N... 100644 100644 100644 {OID} {OID} R100 new name.txt\0old name.txt\0\
2 C. N... 100644 100644 100644 {OID} {OID} C75 copy.txt\0source.txt\0\
u UU N... 100644 100644 100644 100644 {OID} {OID} {OID} conflict.txt\0\
1 .M SC.. 160000 160000 160000 {OID} {OID} vendor/lib\0\
? scratch notes.txt\0\
? new dir/\0\
! target/\0"
        );
        let status = parse_status(output.as_bytes(), false).unwrap();
        assert_eq!(status.oid.as_deref(), Some(OID));
        assert_eq!(status.branch.as_deref(), Some("feature/api"));
        assert_eq!(status.upstream.as_deref(), Some("origin/feature/api"));
        assert_eq!((status.ahead, status.behind), (Some(3), Some(2)));
        assert_eq!(status.entries.len(), 12);
        assert_eq!(status.entries[0].path, "src/staged file.rs");
        assert!(status.entries[0].staged() && !status.entries[0].unstaged());
        assert_eq!(status.entries[1].path, "-leading-dash.txt");
        assert!(!status.entries[1].staged() && status.entries[1].unstaged());
        assert!(status.entries[2].staged() && status.entries[2].unstaged());
        assert_eq!(status.entries[5].kind, EntryKind::Renamed);
        assert_eq!(status.entries[5].path, "new name.txt");
        assert_eq!(
            status.entries[5].original_path.as_deref(),
            Some("old name.txt")
        );
        assert_eq!(status.entries[6].kind, EntryKind::Copied);
        assert_eq!(status.entries[7].kind, EntryKind::Unmerged);
        assert!(status.entries[8].submodule);
        assert_eq!(status.entries[9].path, "scratch notes.txt");
        assert_eq!(status.entries[11].kind, EntryKind::Ignored);
        assert_eq!(status.staged(), 5);
        assert_eq!(status.unstaged(), 4);
        assert_eq!(status.conflicted(), 1);
        assert_eq!(status.untracked(), 2);
        assert_eq!(status.ignored(), 1);
        assert!(!status.clean());
        assert!(!status.detached());
    }

    #[test]
    fn detached_initial_and_clean_states() {
        let status =
            parse_status(b"# branch.oid (initial)\0# branch.head (detached)\0", false).unwrap();
        assert_eq!(status.oid, None);
        assert!(status.detached());
        assert!(status.clean());
        let ignored_only = parse_status(
            format!("# branch.oid {OID}\0# branch.head main\0! build/\0").as_bytes(),
            false,
        )
        .unwrap();
        assert!(ignored_only.clean());
        assert_eq!(ignored_only.upstream, None);
        assert_eq!(ignored_only.ahead, None);
    }

    #[test]
    fn truncated_and_unreadable_output_is_never_clean() {
        let cut = parse_status(
            format!("# branch.oid {OID}\0# branch.head main\0? one.txt\0? tw").as_bytes(),
            true,
        )
        .unwrap();
        assert_eq!(cut.entries.len(), 1);
        assert!(cut.truncated);
        assert!(!cut.clean());
        let invalid = parse_status(b"# branch.head main\0? bad\xff.txt\0", false).unwrap();
        assert_eq!(invalid.unreadable, 1);
        assert!(!invalid.clean());
        assert!(parse_status(b"Z what\0", false).is_err());
    }

    #[test]
    fn operations_are_found_in_the_git_directory() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        assert!(operations_in_progress(dir).is_empty());
        std::fs::write(dir.join("MERGE_HEAD"), OID).unwrap();
        std::fs::create_dir_all(dir.join("rebase-merge")).unwrap();
        std::fs::write(dir.join("BISECT_LOG"), "").unwrap();
        assert_eq!(
            operations_in_progress(dir),
            vec![Operation::Merge, Operation::Rebase, Operation::Bisect]
        );
        std::fs::remove_dir(dir.join("rebase-merge")).unwrap();
        std::fs::create_dir_all(dir.join("rebase-apply")).unwrap();
        std::fs::write(dir.join("rebase-apply").join("applying"), "").unwrap();
        std::fs::write(dir.join("CHERRY_PICK_HEAD"), OID).unwrap();
        assert_eq!(
            operations_in_progress(dir),
            vec![
                Operation::Merge,
                Operation::Am,
                Operation::CherryPick,
                Operation::Bisect
            ]
        );
    }
}
