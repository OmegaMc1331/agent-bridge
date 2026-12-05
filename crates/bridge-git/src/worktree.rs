use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::exec::Limits;
use crate::{Git, GitError, failure, split_nul, utf8};

const LIST: Limits = Limits::read(Duration::from_secs(15), 4 << 20);
const CHANGE: Limits = Limits::write(Duration::from_secs(10 * 60), 256 * 1024);
const NULL_OID_PREFIX: &str = "0000000000";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeEntry {
    pub path: PathBuf,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub bare: bool,
    pub locked: Option<String>,
    pub prunable: Option<String>,
}

impl WorktreeEntry {
    pub fn exists(&self) -> bool {
        self.path.is_dir()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WorktreeList {
    pub entries: Vec<WorktreeEntry>,
    pub unreadable: usize,
}

impl WorktreeList {
    pub fn main(&self) -> Option<&WorktreeEntry> {
        self.entries.first().filter(|entry| !entry.bare)
    }

    pub fn find(&self, path: &Path) -> Option<&WorktreeEntry> {
        self.entries
            .iter()
            .find(|entry| !entry.bare && entry.path == path)
    }

    pub fn holding_branch(&self, branch: &str) -> Option<&WorktreeEntry> {
        self.entries
            .iter()
            .find(|entry| entry.branch.as_deref() == Some(branch))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckoutTarget<'a> {
    NewBranch { name: &'a str, start: &'a str },
    Branch(&'a str),
    Detached(&'a str),
}

pub fn parse_worktree_list(output: &[u8]) -> Result<WorktreeList, GitError> {
    let mut list = WorktreeList::default();
    let mut current: Option<Result<WorktreeEntry, ()>> = None;
    for field in split_nul(output) {
        if field.is_empty() {
            match current.take() {
                Some(Ok(entry)) => list.entries.push(normalized(entry)),
                Some(Err(())) => list.unreadable += 1,
                None => {}
            }
            continue;
        }
        let Some(text) = utf8(field) else {
            if field.starts_with(b"worktree ") {
                current = Some(Err(()));
            }
            continue;
        };
        let (key, value) = text.split_once(' ').unwrap_or((text.as_str(), ""));
        if key == "worktree" {
            if let Some(Ok(entry)) = current.take() {
                list.entries.push(normalized(entry));
            }
            current = Some(Ok(WorktreeEntry {
                path: PathBuf::from(value),
                head: None,
                branch: None,
                detached: false,
                bare: false,
                locked: None,
                prunable: None,
            }));
            continue;
        }
        let Some(Ok(entry)) = current.as_mut() else {
            continue;
        };
        match key {
            "HEAD" => entry.head = Some(value.to_owned()),
            "branch" => {
                entry.branch = Some(
                    value
                        .strip_prefix("refs/heads/")
                        .unwrap_or(value)
                        .to_owned(),
                );
            }
            "detached" => entry.detached = true,
            "bare" => entry.bare = true,
            "locked" => entry.locked = Some(value.to_owned()),
            "prunable" => entry.prunable = Some(value.to_owned()),
            _ => {}
        }
    }
    match current {
        Some(Ok(entry)) => list.entries.push(normalized(entry)),
        Some(Err(())) => list.unreadable += 1,
        None => {}
    }
    if list.entries.is_empty() && list.unreadable == 0 && !output.is_empty() {
        return Err(GitError::UnexpectedOutput(
            "git worktree list returned no worktree".into(),
        ));
    }
    Ok(list)
}

fn normalized(mut entry: WorktreeEntry) -> WorktreeEntry {
    if entry
        .head
        .as_deref()
        .is_some_and(|head| head.starts_with(NULL_OID_PREFIX) && head.bytes().all(|b| b == b'0'))
    {
        entry.head = None;
    }
    if let Ok(canonical) = dunce::canonicalize(&entry.path) {
        entry.path = canonical;
    }
    entry
}

impl Git {
    pub async fn worktrees(&self, repository: &Path) -> Result<WorktreeList, GitError> {
        let output = self
            .run(
                Some(repository),
                &["worktree", "list", "--porcelain", "-z"],
                LIST,
            )
            .await?
            .complete()?;
        if !output.success {
            return Err(failure(&output.stderr));
        }
        parse_worktree_list(&output.stdout)
    }

    pub async fn add_worktree(
        &self,
        repository: &Path,
        destination: &Path,
        target: CheckoutTarget<'_>,
    ) -> Result<(), GitError> {
        let mut args: Vec<OsString> = vec!["worktree".into(), "add".into(), "--quiet".into()];
        match target {
            CheckoutTarget::NewBranch { name, start } => {
                args.extend([
                    "-b".into(),
                    name.into(),
                    destination.as_os_str().to_owned(),
                    start.into(),
                ]);
            }
            CheckoutTarget::Branch(name) => {
                args.extend([destination.as_os_str().to_owned(), name.into()]);
            }
            CheckoutTarget::Detached(commit) => {
                args.extend([
                    "--detach".into(),
                    destination.as_os_str().to_owned(),
                    commit.into(),
                ]);
            }
        }
        let output = self.run(Some(repository), &args, CHANGE).await?;
        if output.success {
            Ok(())
        } else {
            Err(change_error(&output.stderr))
        }
    }

    pub async fn remove_worktree(
        &self,
        repository: &Path,
        worktree: &Path,
    ) -> Result<(), GitError> {
        let args: [OsString; 3] = [
            "worktree".into(),
            "remove".into(),
            worktree.as_os_str().to_owned(),
        ];
        let output = self.run(Some(repository), &args, CHANGE).await?;
        if output.success {
            Ok(())
        } else {
            Err(change_error(&output.stderr))
        }
    }

    pub async fn switch_branch(&self, worktree: &Path, branch: &str) -> Result<(), GitError> {
        let output = self
            .run(
                Some(worktree),
                &["checkout", "--quiet", "--no-overwrite-ignore", branch, "--"],
                CHANGE,
            )
            .await?;
        if output.success {
            Ok(())
        } else {
            Err(change_error(&output.stderr))
        }
    }
}

fn change_error(stderr: &str) -> GitError {
    const NAMED: &str = "a branch named '";
    if stderr.contains("already exists")
        && let Some(start) = stderr.find(NAMED).map(|at| at + NAMED.len())
        && let Some(length) = stderr[start..].find('\'')
    {
        return GitError::BranchExists(stderr[start..start + length].to_owned());
    }
    if stderr.contains("is already checked out at")
        || stderr.contains("is already used by worktree at")
    {
        return GitError::BranchInUse(crate::summarize(stderr));
    }
    failure(stderr)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn porcelain_records_are_read_with_their_attributes() {
        let output = b"worktree /repo\0HEAD 1111111111111111111111111111111111111111\0branch refs/heads/main\0\0\
worktree /trees/feature api\0HEAD 2222222222222222222222222222222222222222\0branch refs/heads/feature/api\0locked\0\0\
worktree /trees/detached\0HEAD 3333333333333333333333333333333333333333\0detached\0locked moved to a USB disk\0\0\
worktree /gone\0HEAD 4444444444444444444444444444444444444444\0detached\0prunable gitdir file points to non-existent location\0\0";
        let list = parse_worktree_list(output).unwrap();
        assert_eq!(list.unreadable, 0);
        assert_eq!(list.entries.len(), 4);
        let main = list.main().unwrap();
        assert_eq!(main.path, PathBuf::from("/repo"));
        assert_eq!(main.branch.as_deref(), Some("main"));
        assert!(!main.detached);
        let feature = &list.entries[1];
        assert_eq!(feature.path, PathBuf::from("/trees/feature api"));
        assert_eq!(feature.branch.as_deref(), Some("feature/api"));
        assert_eq!(feature.locked.as_deref(), Some(""));
        let detached = &list.entries[2];
        assert!(detached.detached);
        assert_eq!(detached.branch, None);
        assert_eq!(detached.locked.as_deref(), Some("moved to a USB disk"));
        let gone = &list.entries[3];
        assert!(gone.prunable.as_deref().unwrap().contains("non-existent"));
        assert_eq!(
            list.holding_branch("feature/api").map(|entry| &entry.path),
            Some(&PathBuf::from("/trees/feature api"))
        );
        assert_eq!(list.holding_branch("feature"), None);
    }

    #[test]
    fn bare_and_unborn_entries_are_recognised() {
        let output = b"worktree /srv/project.git\0bare\0\0\
worktree /work/project\0HEAD 0000000000000000000000000000000000000000\0branch refs/heads/main\0\0";
        let list = parse_worktree_list(output).unwrap();
        assert!(list.entries[0].bare);
        assert_eq!(list.main(), None);
        assert_eq!(list.entries[1].head, None);
        assert_eq!(list.entries[1].branch.as_deref(), Some("main"));
    }

    #[test]
    fn paths_with_new_lines_and_invalid_unicode() {
        let mut output = b"worktree /repo\0HEAD 1111111111111111111111111111111111111111\0branch refs/heads/main\0\0".to_vec();
        output.extend_from_slice(
            b"worktree /odd\nname\0HEAD 2222222222222222222222222222222222222222\0detached\0\0",
        );
        output.extend_from_slice(
            b"worktree /bad\xff\0HEAD 3333333333333333333333333333333333333333\0detached\0\0",
        );
        let list = parse_worktree_list(&output).unwrap();
        assert_eq!(list.entries.len(), 2);
        assert_eq!(list.entries[1].path, PathBuf::from("/odd\nname"));
        assert_eq!(list.unreadable, 1);
    }

    #[test]
    fn existing_branches_are_reported_by_name() {
        assert_eq!(
            change_error("fatal: a branch named 'feature/api' already exists"),
            GitError::BranchExists("feature/api".into())
        );
        assert_eq!(
            change_error("fatal: a branch named 'Feature/API' already exists"),
            GitError::BranchExists("Feature/API".into())
        );
        for message in [
            "fatal: 'feature/api' is already used by worktree at '/trees/api'",
            "fatal: 'feature/api' is already checked out at '/trees/api'",
        ] {
            assert!(matches!(change_error(message), GitError::BranchInUse(_)));
        }
        assert!(matches!(
            change_error("fatal: '/trees/api' already exists"),
            GitError::Failed(_)
        ));
    }
}
