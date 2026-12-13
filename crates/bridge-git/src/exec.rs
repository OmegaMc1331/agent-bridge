use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::GitError;

const MAX_PROCESSES: usize = 8;
const MAX_READS: usize = 6;
const MAX_BACKGROUND_READS: usize = 3;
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
    pool: Arc<Pool>,
    priority: Priority,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    Background,
    Interactive,
    Mutation,
}

#[derive(Debug)]
struct Pool {
    slots: Arc<Semaphore>,
    reads: Arc<Semaphore>,
    background: Arc<Semaphore>,
    counters: [ClassCounters; 3],
}

#[derive(Debug, Default)]
struct ClassCounters {
    started: AtomicU64,
    waited_us: AtomicU64,
    longest_wait_us: AtomicU64,
    refused: AtomicU64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct ClassStats {
    pub started: u64,
    pub waited_ms: u64,
    pub longest_wait_ms: u64,
    pub refused: u64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct ProcessStats {
    pub running: usize,
    pub background: ClassStats,
    pub interactive: ClassStats,
    pub mutation: ClassStats,
}

impl ProcessStats {
    pub fn started(&self) -> u64 {
        self.background.started + self.interactive.started + self.mutation.started
    }
}

impl Pool {
    fn new() -> Self {
        Self {
            slots: Arc::new(Semaphore::new(MAX_PROCESSES)),
            reads: Arc::new(Semaphore::new(MAX_READS)),
            background: Arc::new(Semaphore::new(MAX_BACKGROUND_READS)),
            counters: Default::default(),
        }
    }

    fn counters(&self, priority: Priority) -> &ClassCounters {
        &self.counters[priority as usize]
    }

    // Permits are always taken in the order background, reads, slots, so two
    // callers never wait on each other's permits in opposite orders.
    async fn admit(&self, priority: Priority) -> Result<Vec<OwnedSemaphorePermit>, GitError> {
        let closed = |error: tokio::sync::AcquireError| GitError::Io(error.to_string());
        let mut permits = Vec::with_capacity(3);
        if priority == Priority::Background {
            permits.push(
                Arc::clone(&self.background)
                    .acquire_owned()
                    .await
                    .map_err(closed)?,
            );
        }
        if priority != Priority::Mutation {
            permits.push(
                Arc::clone(&self.reads)
                    .acquire_owned()
                    .await
                    .map_err(closed)?,
            );
        }
        permits.push(
            Arc::clone(&self.slots)
                .acquire_owned()
                .await
                .map_err(closed)?,
        );
        Ok(permits)
    }

    fn stats(&self) -> ProcessStats {
        let class = |priority| {
            let counters = self.counters(priority);
            ClassStats {
                started: counters.started.load(Ordering::Relaxed),
                waited_ms: counters.waited_us.load(Ordering::Relaxed) / 1000,
                longest_wait_ms: counters.longest_wait_us.load(Ordering::Relaxed) / 1000,
                refused: counters.refused.load(Ordering::Relaxed),
            }
        };
        ProcessStats {
            running: MAX_PROCESSES - self.slots.available_permits(),
            background: class(Priority::Background),
            interactive: class(Priority::Interactive),
            mutation: class(Priority::Mutation),
        }
    }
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
                pool: Arc::new(Pool::new()),
                priority: Priority::Interactive,
            })
            .map_err(|_| GitError::NotInstalled)
    }

    pub fn program(&self) -> &Path {
        &self.program
    }

    pub fn running(&self) -> usize {
        MAX_PROCESSES - self.pool.slots.available_permits()
    }

    pub fn stats(&self) -> ProcessStats {
        self.pool.stats()
    }

    pub fn with_priority(&self, priority: Priority) -> Self {
        Self {
            program: self.program.clone(),
            pool: Arc::clone(&self.pool),
            priority,
        }
    }

    pub fn priority(&self) -> Priority {
        self.priority
    }

    pub(crate) async fn run(
        &self,
        cwd: Option<&Path>,
        args: &[impl AsRef<OsStr>],
        limits: Limits,
    ) -> Result<Output, GitError> {
        let deadline = tokio::time::Instant::now() + limits.timeout;
        let priority = if limits.access == Access::Write {
            Priority::Mutation
        } else {
            self.priority
        };
        let counters = self.pool.counters(priority);
        let asked = Instant::now();
        let admitted = tokio::time::timeout_at(deadline, self.pool.admit(priority)).await;
        let waited = u64::try_from(asked.elapsed().as_micros()).unwrap_or(u64::MAX);
        counters.waited_us.fetch_add(waited, Ordering::Relaxed);
        counters
            .longest_wait_us
            .fetch_max(waited, Ordering::Relaxed);
        let Ok(admitted) = admitted else {
            counters.refused.fetch_add(1, Ordering::Relaxed);
            return Err(GitError::Busy);
        };
        let _permits = admitted?;
        let mut command = self.command(cwd, limits.access);
        command.args(args);
        let mut child = spawn(&mut command)?;
        counters.started.fetch_add(1, Ordering::Relaxed);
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

    #[tokio::test]
    async fn automatic_reads_cannot_take_the_slots_interactive_work_needs() {
        let pool = Pool::new();
        let soon = Duration::from_millis(50);
        let mut held = Vec::new();
        for _ in 0..MAX_BACKGROUND_READS {
            held.push(pool.admit(Priority::Background).await.unwrap());
        }
        assert!(
            tokio::time::timeout(soon, pool.admit(Priority::Background))
                .await
                .is_err(),
            "a fourth automatic read waits"
        );
        for _ in MAX_BACKGROUND_READS..MAX_READS {
            held.push(pool.admit(Priority::Interactive).await.unwrap());
        }
        assert!(
            tokio::time::timeout(soon, pool.admit(Priority::Interactive))
                .await
                .is_err(),
            "reads never take the last slots"
        );
        for _ in MAX_READS..MAX_PROCESSES {
            held.push(
                tokio::time::timeout(soon, pool.admit(Priority::Mutation))
                    .await
                    .expect("a change is admitted while reads fill their share")
                    .unwrap(),
            );
        }
        assert_eq!(pool.stats().running, MAX_PROCESSES);
        held.clear();
        assert_eq!(pool.stats().running, 0);
    }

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

    // RC3-17 (FQ-F17): a read that outlives its deadline, or whose caller gives up (a client gone,
    // a request cut short), gives its slot back at once, and its Git process is killed with it.
    const PAUSE: [&str; 3] = ["-c", "alias.pause=!sleep 5", "pause"];

    #[tokio::test]
    async fn a_read_past_its_deadline_frees_its_slot() {
        let git = Git::locate().unwrap().with_priority(Priority::Background);
        let started = Instant::now();
        let result = git
            .run(None, &PAUSE, Limits::read(Duration::from_millis(300), 1024))
            .await;
        assert!(
            matches!(result, Err(GitError::Timeout)),
            "{:?}",
            result.as_ref().err()
        );
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "{:?}",
            started.elapsed()
        );
        assert_eq!(git.running(), 0);
        assert_eq!(git.stats().background.started, 1);
    }

    #[tokio::test]
    async fn a_read_given_up_by_its_caller_frees_its_slot() {
        let git = Git::locate().unwrap().with_priority(Priority::Background);
        let reading = tokio::spawn({
            let git = git.clone();
            async move {
                git.run(None, &PAUSE, Limits::read(Duration::from_secs(30), 1024))
                    .await
            }
        });
        let deadline = Instant::now() + Duration::from_secs(10);
        while git.running() == 0 {
            assert!(Instant::now() < deadline, "the read never started");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        reading.abort();
        assert!(reading.await.is_err_and(|error| error.is_cancelled()));
        assert_eq!(git.running(), 0);
    }

    #[tokio::test]
    async fn a_read_that_finds_every_slot_taken_gives_up_at_its_deadline() {
        let git = Git::locate().unwrap().with_priority(Priority::Background);
        let mut held = Vec::new();
        for _ in 0..MAX_BACKGROUND_READS {
            held.push(git.pool.admit(Priority::Background).await.unwrap());
        }
        let result = git
            .run(
                None,
                &["--version"],
                Limits::read(Duration::from_millis(200), 1024),
            )
            .await;
        assert!(
            matches!(result, Err(GitError::Busy)),
            "{:?}",
            result.as_ref().err()
        );
        let stats = git.stats();
        assert_eq!((stats.background.refused, stats.background.started), (1, 0));
        held.clear();
        assert_eq!(git.running(), 0);
        assert!(
            git.run(
                None,
                &["--version"],
                Limits::read(Duration::from_secs(10), 1024)
            )
            .await
            .is_ok_and(|output| output.success)
        );
        assert_eq!(git.running(), 0);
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
