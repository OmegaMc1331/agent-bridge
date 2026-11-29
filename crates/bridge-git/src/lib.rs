mod url;

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

pub use url::{redact_credentials, repository_name, sanitize_remote_url, validate_clone_url};

const INSPECT_TIMEOUT: Duration = Duration::from_secs(15);
const CLONE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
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
    #[error("git timed out")]
    Timeout,
    #[error("git failed: {0}")]
    Failed(String),
    #[error("could not run git: {0}")]
    Io(String),
}

#[derive(Debug, Clone)]
pub struct Git {
    program: PathBuf,
}

struct Output {
    success: bool,
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

impl Git {
    pub fn locate() -> Result<Self, GitError> {
        let cwd = std::env::temp_dir();
        let search = std::env::var_os("PATH");
        bridge_pty::resolve_program("git", &cwd, search.as_deref())
            .map(|program| Self {
                program: program.path,
            })
            .map_err(|_| GitError::NotInstalled)
    }

    pub fn program(&self) -> &Path {
        &self.program
    }

    pub async fn version(&self) -> Result<String, GitError> {
        let output = self
            .run(None, &[OsStr::new("--version")], INSPECT_TIMEOUT)
            .await?;
        if output.success {
            Ok(output.stdout.trim().to_owned())
        } else {
            Err(GitError::Failed(summarize(&output.stderr)))
        }
    }

    pub async fn inspect(&self, path: &Path) -> Result<Repository, GitError> {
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
                INSPECT_TIMEOUT,
            )
            .await?;
        if !output.success {
            return Err(repository_error(&path, &output.stderr));
        }
        let mut lines = output.stdout.lines();
        if lines.next() != Some("true") {
            return Err(GitError::NotARepository(path));
        }
        let root = lines
            .next()
            .map(PathBuf::from)
            .ok_or_else(|| GitError::Failed("git did not report the repository root".into()))?;
        let git_dir = lines.next().map(PathBuf::from);
        let common_dir = lines.next().map(|dir| {
            let dir = PathBuf::from(dir);
            if dir.is_absolute() {
                dir
            } else {
                path.join(dir)
            }
        });
        let linked_worktree = match (git_dir, common_dir) {
            (Some(git_dir), Some(common_dir)) => canonical(&git_dir) != canonical(&common_dir),
            _ => false,
        };

        let (branch, head, remote) = tokio::join!(
            self.run(
                Some(&path),
                &["symbolic-ref", "--quiet", "--short", "HEAD"],
                INSPECT_TIMEOUT
            ),
            self.run(
                Some(&path),
                &["rev-parse", "--verify", "--quiet", "--short", "HEAD"],
                INSPECT_TIMEOUT
            ),
            self.run(
                Some(&path),
                &["config", "--get", "remote.origin.url"],
                INSPECT_TIMEOUT
            ),
        );
        let branch = branch?;
        let detached = !branch.success && branch.code == Some(1);
        let non_empty = |output: Output| {
            let value = output.stdout.trim();
            (output.success && !value.is_empty()).then(|| value.to_owned())
        };
        Ok(Repository {
            root: canonical(&root),
            branch: non_empty(branch),
            head: non_empty(head?),
            detached,
            linked_worktree,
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
        let output = self.run(None, &args, CLONE_TIMEOUT).await?;
        if !output.success {
            return Err(clone_error(&output.stderr));
        }
        cleanup.armed = false;
        Ok(())
    }

    async fn run(
        &self,
        cwd: Option<&Path>,
        args: &[impl AsRef<OsStr>],
        timeout: Duration,
    ) -> Result<Output, GitError> {
        let mut command = tokio::process::Command::new(&self.program);
        command
            .args([
                "-c",
                "core.fsmonitor=false",
                "-c",
                "protocol.ext.allow=never",
                "-c",
                "protocol.fd.allow=never",
            ])
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        if let Some(cwd) = cwd {
            command.arg("-C").arg(cwd);
        }
        command.args(args);
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let output = match tokio::time::timeout(timeout, command.output()).await {
            Ok(Ok(output)) => output,
            Ok(Err(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                return Err(GitError::NotInstalled);
            }
            Ok(Err(error)) => return Err(GitError::Io(error.to_string())),
            Err(_) => return Err(GitError::Timeout),
        };
        Ok(Output {
            success: output.status.success(),
            code: output.status.code(),
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        })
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
        Err(_) => return Err(GitError::MissingDirectory(path.to_path_buf())),
    }
    let path = dunce::canonicalize(path).map_err(|error| GitError::Io(error.to_string()))?;
    if path.to_str().is_none() {
        return Err(GitError::NonUnicodePath);
    }
    Ok(path)
}

fn canonical(path: &Path) -> PathBuf {
    dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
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
}
