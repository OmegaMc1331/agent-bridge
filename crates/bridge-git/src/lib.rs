mod diff;
mod exec;
mod history;
mod paths;
mod refs;
mod status;
mod url;
mod version;
mod worktree;

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub use diff::{FileChange, FileContent, Patch, PatchLimits, read_worktree_file};
pub use exec::{ClassStats, Git, Priority, ProcessStats};
pub use history::{Commit, HistoryPage, MAX_PAGE};
pub use paths::{DestinationError, Protected, check_destination, is_within, same_directory};
pub use refs::{RefKind, Reference, ReferenceList, validate_branch_name, validate_revision};
pub use status::{EntryKind, Operation, Scope, Status, StatusEntry, operations_in_progress};
pub use url::{redact_credentials, repository_name, sanitize_remote_url, validate_clone_url};
pub use version::GitVersion;
pub use worktree::{CheckoutTarget, WorktreeEntry, WorktreeList};

use exec::{Limits, Output};

const INSPECT: Limits = Limits::read(Duration::from_secs(15), 64 * 1024);
const CLONE: Limits = Limits::write(Duration::from_secs(30 * 60), 64 * 1024);
const MAX_MESSAGE_CHARS: usize = 2000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Repository {
    pub root: PathBuf,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub detached: bool,
    pub linked_worktree: bool,
    pub remote_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Location {
    pub worktree: PathBuf,
    pub git_dir: PathBuf,
    pub common_dir: PathBuf,
}

impl Location {
    pub fn is_main(&self) -> bool {
        same_directory(&self.git_dir, &self.common_dir)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum GitError {
    #[error("Git was not found in PATH")]
    NotInstalled,
    #[error("the directory does not exist: {0}")]
    MissingDirectory(PathBuf),
    #[error("the path is not a directory: {0}")]
    NotADirectory(PathBuf),
    #[error("the path contains characters that are not valid Unicode")]
    NonUnicodePath,
    #[error("not a Git working tree: {0}")]
    NotARepository(PathBuf),
    #[error("Git refused to use this repository: {0}")]
    UnsafeRepository(String),
    #[error("the clone URL is not allowed: {0}")]
    InvalidUrl(String),
    #[error("the destination already exists and is not an empty directory: {0}")]
    DestinationExists(PathBuf),
    #[error("the destination's parent directory does not exist: {0}")]
    DestinationParentMissing(PathBuf),
    #[error("authentication failed; configure a Git credential helper or SSH key and try again")]
    AuthenticationRequired,
    #[error("`{0}` is not a valid branch name")]
    InvalidBranch(String),
    #[error("`{0}` is not a valid reference")]
    InvalidReference(String),
    #[error("`{0}` does not name a commit in this repository")]
    UnknownReference(String),
    #[error("a branch named `{0}` already exists")]
    BranchExists(String),
    #[error("the branch is checked out in another working tree: {0}")]
    BranchInUse(String),
    #[error("another Git process holds a lock on this repository: {0}")]
    Locked(String),
    #[error("permission denied: {0}")]
    PermissionDenied(String),
    #[error("Git produced more output than Agent Bridge reads for this request")]
    OutputTooLarge,
    #[error("Git's output could not be read: {0}")]
    UnexpectedOutput(String),
    #[error("too many Git commands are already running; try again")]
    Busy,
    #[error("git timed out")]
    Timeout,
    #[error("git failed: {0}")]
    Failed(String),
    #[error("could not run git: {0}")]
    Io(String),
}

impl Git {
    pub async fn version(&self) -> Result<String, GitError> {
        let output = self.run(None, &["--version"], INSPECT).await?;
        if output.success {
            Ok(output.text().trim().to_owned())
        } else {
            Err(GitError::Failed(summarize(&output.stderr)))
        }
    }

    pub async fn parsed_version(&self) -> Result<GitVersion, GitError> {
        let text = self.version().await?;
        GitVersion::parse(&text).ok_or(GitError::UnexpectedOutput(text))
    }

    pub async fn location(&self, path: &Path) -> Result<Location, GitError> {
        let path = existing_directory(path)?;
        let output = self
            .run(
                Some(&path),
                &[
                    "rev-parse",
                    "--is-inside-work-tree",
                    "--show-toplevel",
                    "--absolute-git-dir",
                    "--git-common-dir",
                ],
                INSPECT,
            )
            .await?;
        if !output.success {
            return Err(repository_error(&path, &output.stderr));
        }
        let text = output.text();
        let mut lines = text.lines();
        if lines.next() != Some("true") {
            return Err(GitError::NotARepository(path));
        }
        let mut next = |what: &str| {
            lines
                .next()
                .filter(|line| !line.is_empty())
                .map(PathBuf::from)
                .ok_or_else(|| GitError::UnexpectedOutput(format!("git did not report the {what}")))
        };
        let worktree = next("working tree")?;
        let git_dir = next("Git directory")?;
        let common_dir = next("common Git directory")?;
        let common_dir = if common_dir.is_absolute() {
            common_dir
        } else {
            path.join(common_dir)
        };
        Ok(Location {
            worktree: strict_canonical(&worktree)?,
            git_dir: strict_canonical(&git_dir)?,
            common_dir: strict_canonical(&common_dir)?,
        })
    }

    pub async fn inspect(&self, path: &Path) -> Result<Repository, GitError> {
        let location = self.location(path).await?;
        let root = location.worktree.clone();
        let (branch, head, remote) = tokio::join!(
            self.read(&root, &["symbolic-ref", "--quiet", "--short", "HEAD"]),
            self.read(
                &root,
                &["rev-parse", "--verify", "--quiet", "--short", "HEAD"]
            ),
            self.read(&root, &["config", "--get", "remote.origin.url"]),
        );
        let branch = branch?;
        let detached = !branch.success && branch.code == Some(1);
        let non_empty = |output: Output| {
            let value = output.text().trim().to_owned();
            (output.success && !value.is_empty()).then_some(value)
        };
        Ok(Repository {
            linked_worktree: !location.is_main(),
            root,
            branch: non_empty(branch),
            head: non_empty(head?),
            detached,
            remote_url: non_empty(remote?).map(|url| sanitize_remote_url(&url)),
        })
    }

    pub async fn clone_repository(&self, url: &str, destination: &Path) -> Result<(), GitError> {
        validate_clone_url(url)?;
        let parent = destination
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .ok_or_else(|| GitError::DestinationParentMissing(destination.to_path_buf()))?;
        if !parent.is_dir() {
            return Err(GitError::DestinationParentMissing(parent.to_path_buf()));
        }
        let created = match std::fs::metadata(destination) {
            Ok(metadata) if metadata.is_dir() && is_empty_dir(destination) => false,
            Ok(_) => return Err(GitError::DestinationExists(destination.to_path_buf())),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
            Err(error) => return Err(GitError::Io(error.to_string())),
        };
        let mut cleanup = Cleanup {
            path: destination.to_path_buf(),
            armed: created,
        };
        let args = [
            OsString::from("clone"),
            OsString::from("--"),
            OsString::from(url),
            destination.as_os_str().to_owned(),
        ];
        let output = self.run(None, &args, CLONE).await?;
        if !output.success {
            return Err(clone_error(&output.stderr));
        }
        cleanup.armed = false;
        Ok(())
    }

    async fn read(&self, cwd: &Path, args: &[&str]) -> Result<Output, GitError> {
        self.run(Some(cwd), args, INSPECT).await
    }
}

struct Cleanup {
    path: PathBuf,
    armed: bool,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        if self.armed
            && self.path.exists()
            && let Err(error) = std::fs::remove_dir_all(&self.path)
        {
            tracing::warn!(path = %self.path.display(), %error, "could not remove incomplete clone");
        }
    }
}

fn existing_directory(path: &Path) -> Result<PathBuf, GitError> {
    match std::fs::metadata(path) {
        Ok(metadata) if metadata.is_dir() => {}
        Ok(_) => return Err(GitError::NotADirectory(path.to_path_buf())),
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            return Err(GitError::PermissionDenied(path.display().to_string()));
        }
        Err(_) => return Err(GitError::MissingDirectory(path.to_path_buf())),
    }
    strict_canonical(path)
}

fn strict_canonical(path: &Path) -> Result<PathBuf, GitError> {
    let canonical = dunce::canonicalize(path).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => GitError::MissingDirectory(path.to_path_buf()),
        std::io::ErrorKind::PermissionDenied => {
            GitError::PermissionDenied(path.display().to_string())
        }
        _ => GitError::Io(error.to_string()),
    })?;
    if canonical.to_str().is_none() {
        return Err(GitError::NonUnicodePath);
    }
    Ok(canonical)
}

fn is_empty_dir(path: &Path) -> bool {
    std::fs::read_dir(path).is_ok_and(|mut entries| entries.next().is_none())
}

fn summarize(stderr: &str) -> String {
    let message: String = redact_credentials(stderr.trim())
        .lines()
        .map(|line| {
            line.trim_start_matches("fatal: ")
                .trim_start_matches("error: ")
        })
        .collect::<Vec<_>>()
        .join(" ");
    let mut message: String = message.chars().take(MAX_MESSAGE_CHARS).collect();
    if message.is_empty() {
        message = "unknown error".into();
    }
    message
}

fn repository_error(path: &Path, stderr: &str) -> GitError {
    if stderr.contains("dubious ownership") || stderr.contains("safe.directory") {
        GitError::UnsafeRepository(summarize(stderr))
    } else if stderr.contains("not a git repository")
        || stderr.contains("must be run in a work tree")
    {
        GitError::NotARepository(path.to_path_buf())
    } else {
        failure(stderr)
    }
}

fn failure(stderr: &str) -> GitError {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains(".lock': file exists")
        || lower.contains("unable to create '")
        || lower.contains("cannot lock ref")
        || lower.contains("is locked")
    {
        GitError::Locked(summarize(stderr))
    } else if lower.contains("permission denied") || lower.contains("access is denied") {
        GitError::PermissionDenied(summarize(stderr))
    } else if lower.contains("dubious ownership") {
        GitError::UnsafeRepository(summarize(stderr))
    } else {
        GitError::Failed(summarize(stderr))
    }
}

fn clone_error(stderr: &str) -> GitError {
    let lower = stderr.to_ascii_lowercase();
    let auth = [
        "terminal prompts disabled",
        "authentication failed",
        "could not read username",
        "permission denied (publickey",
        "host key verification failed",
        "repository not found",
    ];
    if auth.iter().any(|needle| lower.contains(needle)) {
        GitError::AuthenticationRequired
    } else {
        GitError::Failed(summarize(stderr))
    }
}

fn split_nul(data: &[u8]) -> impl Iterator<Item = &[u8]> {
    data.split(|byte| *byte == 0)
}

fn utf8(bytes: &[u8]) -> Option<String> {
    std::str::from_utf8(bytes).ok().map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_failures_are_recognised() {
        assert_eq!(
            clone_error(
                "fatal: could not read Username for 'https://github.com': terminal prompts disabled"
            ),
            GitError::AuthenticationRequired
        );
        assert_eq!(
            clone_error("git@github.com: Permission denied (publickey)."),
            GitError::AuthenticationRequired
        );
    }

    #[test]
    fn messages_are_trimmed_and_redacted() {
        let message = summarize(
            "fatal: unable to access 'https://user:secret@example.com/repo.git/': Could not resolve host\n",
        );
        assert!(!message.contains("secret"));
        assert!(message.starts_with("unable to access 'https://example.com/repo.git/'"));
    }

    #[test]
    fn ownership_refusals_are_reported_as_unsafe() {
        assert!(matches!(
            repository_error(
                Path::new("/x"),
                "fatal: detected dubious ownership in repository at '/x'"
            ),
            GitError::UnsafeRepository(_)
        ));
    }

    #[test]
    fn locks_and_permissions_are_recognised() {
        assert!(matches!(
            failure(
                "fatal: Unable to create '/r/.git/index.lock': File exists.\n\nAnother git process seems to be running"
            ),
            GitError::Locked(_)
        ));
        assert!(matches!(
            failure("error: cannot lock ref 'refs/heads/x': reference already exists"),
            GitError::Locked(_)
        ));
        assert!(matches!(
            failure("fatal: could not create work tree dir '/x': Permission denied"),
            GitError::PermissionDenied(_)
        ));
        assert!(matches!(
            failure("fatal: invalid reference: nope"),
            GitError::Failed(_)
        ));
    }
}
