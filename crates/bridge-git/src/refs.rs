use std::path::Path;
use std::time::Duration;

use serde::Serialize;

use crate::exec::Limits;
use crate::worktree::WorktreeList;
use crate::{Git, GitError, failure};

const REFS: Limits = Limits::read(Duration::from_secs(30), 16 << 20);
const SMALL: Limits = Limits::read(Duration::from_secs(15), 64 * 1024);
const CHANGE: Limits = Limits::write(Duration::from_secs(30), 64 * 1024);
const MAX_REFERENCES: usize = 10_000;
const MAX_NAME_CHARS: usize = 200;
const MAX_REVISION_CHARS: usize = 256;
const FORMAT: &str = "--format=%(refname)%00%(objectname)%00%(*objectname)%00%(upstream)%00%(creatordate:unix)%00%(contents:subject)";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RefKind {
    Branch,
    Remote,
    Tag,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Reference {
    pub name: String,
    pub short: String,
    pub kind: RefKind,
    pub oid: String,
    pub upstream: Option<String>,
    pub date: Option<i64>,
    pub subject: String,
    pub worktree: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct ReferenceList {
    pub references: Vec<Reference>,
    pub truncated: bool,
}

pub fn validate_branch_name(name: &str) -> Result<(), GitError> {
    let invalid = || Err(GitError::InvalidBranch(name.to_owned()));
    if name.is_empty()
        || name.chars().count() > MAX_NAME_CHARS
        || name.starts_with('-')
        || name == "HEAD"
        || name.contains("@{")
        || name.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return invalid();
    }
    Ok(())
}

pub fn validate_revision(revision: &str) -> Result<(), GitError> {
    if revision.is_empty()
        || revision.chars().count() > MAX_REVISION_CHARS
        || revision.starts_with('-')
        || revision
            .chars()
            .any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(GitError::InvalidReference(revision.to_owned()));
    }
    Ok(())
}

pub(crate) fn parse_references(output: &[u8], worktrees: Option<&WorktreeList>) -> ReferenceList {
    let text = String::from_utf8_lossy(output);
    let mut list = ReferenceList::default();
    for line in text.lines() {
        let fields: Vec<&str> = line.splitn(6, '\0').collect();
        let [name, oid, peeled, upstream, date, subject] = fields[..] else {
            continue;
        };
        let (kind, short) = if let Some(short) = name.strip_prefix("refs/heads/") {
            (RefKind::Branch, short)
        } else if let Some(short) = name.strip_prefix("refs/remotes/") {
            if short.ends_with("/HEAD") {
                continue;
            }
            (RefKind::Remote, short)
        } else if let Some(short) = name.strip_prefix("refs/tags/") {
            (RefKind::Tag, short)
        } else {
            continue;
        };
        if list.references.len() == MAX_REFERENCES {
            list.truncated = true;
            break;
        }
        let worktree = (kind == RefKind::Branch)
            .then(|| worktrees.and_then(|list| list.holding_branch(short)))
            .flatten()
            .map(|entry| entry.path.to_string_lossy().into_owned());
        list.references.push(Reference {
            name: name.to_owned(),
            short: short.to_owned(),
            kind,
            oid: if peeled.is_empty() { oid } else { peeled }.to_owned(),
            upstream: Some(upstream)
                .filter(|upstream| !upstream.is_empty())
                .map(|upstream| {
                    upstream
                        .strip_prefix("refs/remotes/")
                        .unwrap_or(upstream)
                        .to_owned()
                }),
            date: date.parse().ok(),
            subject: subject.to_owned(),
            worktree,
        });
    }
    list
}

impl Git {
    pub async fn references(
        &self,
        repository: &Path,
        worktrees: Option<&WorktreeList>,
    ) -> Result<ReferenceList, GitError> {
        let count = format!("--count={}", MAX_REFERENCES + 1);
        let output = self
            .run(
                Some(repository),
                &[
                    "for-each-ref",
                    FORMAT,
                    count.as_str(),
                    "refs/heads",
                    "refs/remotes",
                    "refs/tags",
                ],
                REFS,
            )
            .await?
            .complete()?;
        if !output.success {
            return Err(failure(&output.stderr));
        }
        Ok(parse_references(&output.stdout, worktrees))
    }

    pub async fn check_branch_name(&self, name: &str) -> Result<(), GitError> {
        validate_branch_name(name)?;
        let reference = format!("refs/heads/{name}");
        let output = self
            .run(None, &["check-ref-format", reference.as_str()], SMALL)
            .await?;
        if output.success {
            Ok(())
        } else {
            Err(GitError::InvalidBranch(name.to_owned()))
        }
    }

    pub async fn resolve_commit(
        &self,
        repository: &Path,
        revision: &str,
    ) -> Result<String, GitError> {
        validate_revision(revision)?;
        let peeled = format!("{revision}^{{commit}}");
        let output = self
            .run(
                Some(repository),
                &["rev-parse", "--verify", "--quiet", peeled.as_str()],
                SMALL,
            )
            .await?;
        let oid = output.text().trim().to_owned();
        if output.success && !oid.is_empty() {
            Ok(oid)
        } else if output.code == Some(1) || output.stderr.contains("Needed a single revision") {
            Err(GitError::UnknownReference(revision.to_owned()))
        } else {
            Err(failure(&output.stderr))
        }
    }

    pub async fn branch_exists(&self, repository: &Path, name: &str) -> Result<bool, GitError> {
        validate_branch_name(name)?;
        let reference = format!("refs/heads/{name}");
        let output = self
            .run(
                Some(repository),
                &["rev-parse", "--verify", "--quiet", reference.as_str()],
                SMALL,
            )
            .await?;
        match (output.success, output.code) {
            (true, _) => Ok(true),
            (false, Some(1)) => Ok(false),
            _ => Err(failure(&output.stderr)),
        }
    }

    pub async fn create_branch(
        &self,
        repository: &Path,
        name: &str,
        start: &str,
    ) -> Result<(), GitError> {
        self.check_branch_name(name).await?;
        validate_revision(start)?;
        let output = self
            .run(
                Some(repository),
                &["branch", "--no-track", name, start],
                CHANGE,
            )
            .await?;
        if output.success {
            Ok(())
        } else if output.stderr.contains("already exists") {
            Err(GitError::BranchExists(name.to_owned()))
        } else {
            Err(failure(&output.stderr))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::worktree::WorktreeEntry;
    use std::path::PathBuf;

    #[test]
    fn branch_names_are_checked_before_git_sees_them() {
        for name in ["feature/api", "fix-123", "über/straße", "a.b"] {
            assert!(validate_branch_name(name).is_ok(), "{name}");
        }
        for name in [
            "",
            "-b",
            "--force",
            "HEAD",
            "x@{1}",
            "has space",
            "tab\tname",
            "new\nline",
        ] {
            assert!(validate_branch_name(name).is_err(), "{name:?}");
        }
        assert!(validate_branch_name(&"x".repeat(201)).is_err());
        assert!(validate_revision("refs/remotes/origin/main").is_ok());
        assert!(validate_revision("--upload-pack=x").is_err());
        assert!(validate_revision("a b").is_err());
    }

    #[test]
    fn references_are_classified_and_linked_to_worktrees() {
        let output = "refs/heads/main\0aaa\0\0refs/remotes/origin/main\x001700000000\0Initial commit\n\
refs/heads/feature/api\0bbb\0\0\x001700000100\0Add the API\n\
refs/remotes/origin/HEAD\0aaa\0\0\x001700000000\0Initial commit\n\
refs/remotes/origin/main\0aaa\0\0\x001700000000\0Initial commit\n\
refs/tags/v1.0\0ttt\0aaa\0\x001700000000\0Release 1.0\n\
refs/notes/commits\0nnn\0\0\x00\0notes\n";
        let worktrees = WorktreeList {
            entries: vec![WorktreeEntry {
                path: PathBuf::from("/trees/api"),
                head: Some("bbb".into()),
                branch: Some("feature/api".into()),
                detached: false,
                bare: false,
                locked: None,
                prunable: None,
            }],
            unreadable: 0,
        };
        let list = parse_references(output.as_bytes(), Some(&worktrees));
        assert_eq!(list.references.len(), 4);
        let main = &list.references[0];
        assert_eq!(main.kind, RefKind::Branch);
        assert_eq!(main.upstream.as_deref(), Some("origin/main"));
        assert_eq!(main.worktree, None);
        let api = &list.references[1];
        assert_eq!(api.short, "feature/api");
        assert_eq!(api.worktree.as_deref(), Some("/trees/api"));
        assert_eq!(list.references[2].kind, RefKind::Remote);
        let tag = &list.references[3];
        assert_eq!(tag.kind, RefKind::Tag);
        assert_eq!(tag.oid, "aaa");
        assert_eq!(tag.date, Some(1_700_000_000));
    }
}
