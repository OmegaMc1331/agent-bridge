use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::Semaphore;

use crate::GitError;

const MAX_PROCESSES: usize = 8;
const STDERR_LIMIT: usize = 64 * 1024;
#[cfg(unix)]
const NICENESS: libc::c_int = 10;

const REDIRECTING_VARIABLES: &[&str] = &[
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CEILING_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_CONFIG",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_PARAMETERS",
    "GIT_DIFF_OPTS",
    "GIT_DIR",
    "GIT_DISCOVERY_ACROSS_FILESYSTEM",
    "GIT_EDITOR",
    "GIT_EXTERNAL_DIFF",
    "GIT_GLOB_PATHSPECS",
    "GIT_GRAFT_FILE",
    "GIT_ICASE_PATHSPECS",
    "GIT_INDEX_FILE",
    "GIT_LITERAL_PATHSPECS",
    "GIT_NAMESPACE",
    "GIT_NOGLOB_PATHSPECS",
    "GIT_NO_REPLACE_OBJECTS",
    "GIT_OBJECT_DIRECTORY",
    "GIT_PAGER",
    "GIT_PREFIX",
    "GIT_QUARANTINE_PATH",
    "GIT_REPLACE_REF_BASE",
    "GIT_SEQUENCE_EDITOR",
    "GIT_SHALLOW_FILE",
    "GIT_WORK_TREE",
    "PAGER",
];
const REDIRECTING_PREFIXES: &[&str] = &["GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_", "GIT_TRACE"];

#[derive(Debug, Clone)]
pub struct Git {
    program: PathBuf,
    slots: Arc<Semaphore>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Access {
    Read,
    Write,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Limits {
    pub access: Access,
    pub timeout: Duration,
    pub output: usize,
}

impl Limits {
    pub const fn read(timeout: Duration, output: usize) -> Self {
        Self {
            access: Access::Read,
            timeout,
            output,
        }
    }

    pub const fn write(timeout: Duration, output: usize) -> Self {
        Self {
            access: Access::Write,
            timeout,
            output,
        }
    }
}

pub(crate) struct Output {
    pub success: bool,
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub truncated: bool,
}

impl Output {
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }

    pub fn complete(self) -> Result<Self, GitError> {
        if self.truncated {
            Err(GitError::OutputTooLarge)
        } else {
            Ok(self)
        }
    }
}

impl Git {
    pub fn locate() -> Result<Self, GitError> {
        let cwd = std::env::temp_dir();
        let search = std::env::var_os("PATH");
        bridge_pty::resolve_program("git", &cwd, search.as_deref())
            .map(|program| Self {
                program: program.path,
                slots: Arc::new(Semaphore::new(MAX_PROCESSES)),
            })
            .map_err(|_| GitError::NotInstalled)
    }

    pub fn program(&self) -> &Path {
        &self.program
    }

    pub fn running(&self) -> usize {
        MAX_PROCESSES - self.slots.available_permits()
    }

    pub(crate) async fn run(
        &self,
        cwd: Option<&Path>,
        args: &[impl AsRef<OsStr>],
        limits: Limits,
    ) -> Result<Output, GitError> {
        let deadline = tokio::time::Instant::now() + limits.timeout;
        let _slot = tokio::time::timeout_at(deadline, Arc::clone(&self.slots).acquire_owned())
            .await
            .map_err(|_| GitError::Busy)?
            .map_err(|error| GitError::Io(error.to_string()))?;
        let mut command = self.command(cwd, limits.access);
        command.args(args);
        let mut child = spawn(&mut command)?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| GitError::Io("git's output is not readable".into()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| GitError::Io("git's errors are not readable".into()))?;
        let collect = async {
            let (stdout, stderr) = tokio::join!(
                read_capped(stdout, limits.output),
                read_capped(stderr, STDERR_LIMIT)
            );
            let (stdout, truncated) = stdout?;
            let (stderr, _) = stderr?;
            if truncated {
                child.start_kill().ok();
            }
            let status = child.wait().await?;
            Ok::<_, std::io::Error>((status, stdout, stderr, truncated))
        };
        match tokio::time::timeout_at(deadline, collect).await {
            Err(_) => Err(GitError::Timeout),
            Ok(Err(error)) => Err(GitError::Io(error.to_string())),
            Ok(Ok((status, stdout, stderr, truncated))) => Ok(Output {
                success: status.success() && !truncated,
                code: status.code(),
                stdout,
                stderr: String::from_utf8_lossy(&stderr).into_owned(),
                truncated,
            }),
        }
    }

    fn command(&self, cwd: Option<&Path>, access: Access) -> tokio::process::Command {
        let mut command = tokio::process::Command::new(&self.program);
        for (name, _) in std::env::vars_os() {
            if redirects_git(&name) {
                command.env_remove(&name);
            }
        }
        command
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_PAGER", "cat")
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        if access == Access::Read {
            command.env("GIT_NO_LAZY_FETCH", "1");
        }
        if let Some(cwd) = cwd {
            command.arg("-C").arg(cwd);
        }
        command.args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.quotePath=false",
            "-c",
            "protocol.ext.allow=never",
            "-c",
            "protocol.fd.allow=never",
            "--no-pager",
            "--literal-pathspecs",
        ]);
        if access == Access::Read {
            command.arg("--no-optional-locks");
        }
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
            command.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
        }
        command
    }
}

fn spawn(command: &mut tokio::process::Command) -> Result<tokio::process::Child, GitError> {
    let child = command.spawn().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            GitError::NotInstalled
        } else {
            GitError::Io(error.to_string())
        }
    })?;
    #[cfg(unix)]
    if let Some(id) = child.id() {
        unsafe {
            let current = libc::getpriority(libc::PRIO_PROCESS, id);
            libc::setpriority(libc::PRIO_PROCESS, id, current.max(NICENESS));
        }
    }
    Ok(child)
}

fn redirects_git(name: &OsStr) -> bool {
    let Some(name) = name.to_str() else {
        return false;
    };
    let name = name.to_ascii_uppercase();
    REDIRECTING_VARIABLES.contains(&name.as_str())
        || REDIRECTING_PREFIXES
            .iter()
            .any(|prefix| name.starts_with(prefix))
}

async fn read_capped(
    mut reader: impl AsyncRead + Unpin,
    limit: usize,
) -> std::io::Result<(Vec<u8>, bool)> {
    let mut data = Vec::new();
    let mut chunk = vec![0_u8; 32 * 1024];
    loop {
        let read = reader.read(&mut chunk).await?;
        if read == 0 {
            return Ok((data, false));
        }
        let room = limit - data.len();
        if read > room {
            data.extend_from_slice(&chunk[..room]);
            return Ok((data, true));
        }
        data.extend_from_slice(&chunk[..read]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn variables_that_point_git_elsewhere_are_dropped() {
        for name in [
            "GIT_DIR",
            "git_work_tree",
            "GIT_INDEX_FILE",
            "GIT_CONFIG_PARAMETERS",
            "GIT_CONFIG_KEY_0",
            "GIT_EXTERNAL_DIFF",
            "GIT_TRACE2_EVENT",
            "PAGER",
        ] {
            assert!(redirects_git(OsStr::new(name)), "{name}");
        }
        for name in ["GIT_SSH_COMMAND", "HOME", "PATH", "GIT_ASKPASS"] {
            assert!(!redirects_git(OsStr::new(name)), "{name}");
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn git_runs_behind_the_terminals() {
        let git = Git::locate().unwrap();
        let mut command = git.command(None, Access::Read);
        command.args(["-c", "alias.pause=!sleep 2", "pause"]);
        let mut child = spawn(&mut command).unwrap();
        let id = child.id().unwrap();
        let niceness = unsafe { libc::getpriority(libc::PRIO_PROCESS, id) };
        child.start_kill().unwrap();
        child.wait().await.unwrap();
        assert!(niceness >= NICENESS, "{niceness}");
    }

    #[tokio::test]
    async fn output_is_cut_at_the_limit() {
        let data = [b'x'; 100];
        let (read, truncated) = read_capped(&data[..], 40).await.unwrap();
        assert_eq!(read.len(), 40);
        assert!(truncated);
        let (read, truncated) = read_capped(&data[..], 100).await.unwrap();
        assert_eq!(read.len(), 100);
        assert!(!truncated);
    }
}
