mod resolve;
#[cfg(unix)]
mod unix;
pub mod usage;
#[cfg(windows)]
mod windows;

use std::io;
use std::path::PathBuf;
use std::sync::Arc;

pub use resolve::{ProgramKind, ResolveError, ResolvedProgram, resolve_program};
pub use usage::{ProcessKey, ProcessTable, ProcessUsage, TreeUsage, UsageError};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PtySize {
    pub cols: u16,
    pub rows: u16,
}

impl PtySize {
    pub const MIN_COLS: u16 = 2;
    pub const MIN_ROWS: u16 = 1;
    pub const MAX_COLS: u16 = 1000;
    pub const MAX_ROWS: u16 = 500;

    pub fn clamped(cols: u16, rows: u16) -> Self {
        Self {
            cols: cols.clamp(Self::MIN_COLS, Self::MAX_COLS),
            rows: rows.clamp(Self::MIN_ROWS, Self::MAX_ROWS),
        }
    }
}

impl Default for PtySize {
    fn default() -> Self {
        Self {
            cols: 120,
            rows: 32,
        }
    }
}

#[derive(Clone)]
pub struct SpawnSpec {
    pub program: ResolvedProgram,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env_set: Vec<(String, String)>,
    pub env_remove: Vec<String>,
    pub size: PtySize,
}

impl std::fmt::Debug for SpawnSpec {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("SpawnSpec")
            .field("program", &self.program)
            .field("args", &self.args)
            .field("cwd", &self.cwd)
            .field(
                "env_set",
                &self
                    .env_set
                    .iter()
                    .map(|(name, _)| (name.as_str(), "<redacted>"))
                    .collect::<Vec<_>>(),
            )
            .field("env_remove", &self.env_remove)
            .field("size", &self.size)
            .finish()
    }
}

#[derive(Debug, thiserror::Error)]
pub enum SpawnError {
    #[error("working directory {} does not exist or is not a directory", .0.display())]
    InvalidWorkingDirectory(PathBuf),
    #[error("argument {index} contains characters that cannot be passed safely to a batch script")]
    UnsafeBatchArgument { index: usize },
    #[error("arguments and environment must not contain NUL characters")]
    NulCharacter,
    #[error("failed to create pseudo-terminal: {0}")]
    Pty(#[source] io::Error),
    #[error("failed to start process: {0}")]
    Start(#[source] io::Error),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExitStatus {
    pub code: Option<i64>,
    pub signal: Option<String>,
}

impl ExitStatus {
    pub fn success(&self) -> bool {
        self.signal.is_none() && self.code == Some(0)
    }
}

pub struct Spawned {
    pub pid: u32,
    pub control: PtyControl,
    pub reader: PtyReader,
    pub writer: PtyWriter,
    pub waiter: ExitWaiter,
}

pub fn spawn(spec: &SpawnSpec) -> Result<Spawned, SpawnError> {
    if !spec.cwd.is_dir() {
        return Err(SpawnError::InvalidWorkingDirectory(spec.cwd.clone()));
    }
    #[cfg(unix)]
    let parts = unix::spawn(spec)?;
    #[cfg(windows)]
    let parts = windows::spawn(spec)?;
    let control = PtyControl {
        inner: Arc::new(parts.control),
    };
    Ok(Spawned {
        pid: parts.pid,
        control,
        reader: PtyReader {
            inner: parts.reader,
        },
        writer: PtyWriter {
            inner: parts.writer,
        },
        waiter: ExitWaiter {
            inner: parts.waiter,
        },
    })
}

struct PlatformParts {
    pid: u32,
    control: platform::Control,
    reader: platform::Reader,
    writer: platform::Writer,
    waiter: platform::Waiter,
}

#[cfg(unix)]
use unix as platform;
#[cfg(windows)]
use windows as platform;

#[derive(Clone)]
pub struct PtyControl {
    inner: Arc<platform::Control>,
}

impl PtyControl {
    pub fn resize(&self, size: PtySize) -> io::Result<()> {
        self.inner.resize(size)
    }

    pub fn hang_up(&self) {
        self.inner.hang_up();
    }

    pub fn kill_tree(&self) {
        self.inner.kill_tree();
    }

    pub fn close(&self) {
        self.inner.close();
    }

    pub fn root(&self) -> Option<ProcessKey> {
        self.inner.root()
    }

    pub fn usage(&self, table: &ProcessTable) -> Result<TreeUsage, UsageError> {
        self.inner.usage(table)
    }
}

pub struct PtyReader {
    inner: platform::Reader,
}

impl PtyReader {
    pub fn run(self, sink: impl FnMut(&[u8])) {
        self.inner.run(sink);
    }
}

pub struct PtyWriter {
    inner: platform::Writer,
}

impl io::Write for PtyWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.inner.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

pub struct ExitWaiter {
    inner: platform::Waiter,
}

impl ExitWaiter {
    pub fn wait(self) -> io::Result<ExitStatus> {
        self.inner.wait()
    }
}

const READ_CHUNK_SIZE: usize = 64 * 1024;
