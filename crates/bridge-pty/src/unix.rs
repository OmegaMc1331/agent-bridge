use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};

use portable_pty::{Child, CommandBuilder, MasterPty, native_pty_system};

use crate::usage::{self, ProcessKey, ProcessTable, TreeUsage, UsageError};
use crate::{ExitStatus, PlatformParts, PtySize, READ_CHUNK_SIZE, SpawnError, SpawnSpec};

pub(crate) fn spawn(spec: &SpawnSpec) -> Result<PlatformParts, SpawnError> {
    if spec
        .args
        .iter()
        .chain(spec.env_set.iter().flat_map(|(k, v)| [k, v]))
        .any(|value| value.contains('\0'))
    {
        return Err(SpawnError::NulCharacter);
    }
    let pair = native_pty_system()
        .openpty(portable_size(spec.size))
        .map_err(|error| SpawnError::Pty(into_io_error(error)))?;

    let mut command = CommandBuilder::new(&spec.program.path);
    command.args(&spec.args);
    command.cwd(&spec.cwd);
    for name in &spec.env_remove {
        command.env_remove(name);
    }
    for (name, value) in &spec.env_set {
        command.env(name, value);
    }

    let child = pair
        .slave
        .spawn_command(command)
        .map_err(|error| SpawnError::Start(into_io_error(error)))?;
    drop(pair.slave);

    let pid = child
        .process_id()
        .ok_or_else(|| SpawnError::Start(io::Error::other("process id unavailable")))?;
    let master_fd = pair
        .master
        .as_raw_fd()
        .ok_or_else(|| SpawnError::Pty(io::Error::other("pty master has no descriptor")))?;
    let reader_fd = duplicate(master_fd).map_err(SpawnError::Pty)?;
    let writer_fd = duplicate(master_fd).map_err(SpawnError::Pty)?;
    let (wake_read, wake_write) = wake_pipe().map_err(SpawnError::Pty)?;

    Ok(PlatformParts {
        pid,
        control: Control {
            root: usage::identify(pid),
            session_id: pid,
            master: Mutex::new(Some(pair.master)),
            wake: File::from(wake_write),
            closed: AtomicBool::new(false),
        },
        reader: Reader {
            pty: File::from(reader_fd),
            wake: wake_read,
        },
        writer: Writer {
            pty: File::from(writer_fd),
        },
        waiter: Waiter { child },
    })
}

fn portable_size(size: PtySize) -> portable_pty::PtySize {
    let size = PtySize::clamped(size.cols, size.rows);
    portable_pty::PtySize {
        rows: size.rows,
        cols: size.cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn into_io_error(error: anyhow::Error) -> io::Error {
    match error.downcast::<io::Error>() {
        Ok(io_error) => io_error,
        Err(other) => io::Error::other(format!("{other:#}")),
    }
}

fn duplicate(fd: RawFd) -> io::Result<OwnedFd> {
    let duplicated = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 0) };
    if duplicated < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { OwnedFd::from_raw_fd(duplicated) })
}

fn wake_pipe() -> io::Result<(OwnedFd, OwnedFd)> {
    let mut fds = [0 as RawFd; 2];
    if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let (read, write) = unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) };
    for fd in [&read, &write] {
        if unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) } != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok((read, write))
}

pub(crate) struct Control {
    root: Option<ProcessKey>,
    session_id: u32,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    wake: File,
    closed: AtomicBool,
}

impl Control {
    pub(crate) fn root(&self) -> Option<ProcessKey> {
        self.root
    }

    pub(crate) fn usage(&self, table: &ProcessTable) -> Result<TreeUsage, UsageError> {
        table.tree(self.root.ok_or(UsageError::Ended)?)
    }

    pub(crate) fn resize(&self, size: PtySize) -> io::Result<()> {
        let master = self.master.lock().unwrap_or_else(PoisonError::into_inner);
        match master.as_ref() {
            Some(master) => master.resize(portable_size(size)).map_err(into_io_error),
            None => Ok(()),
        }
    }

    pub(crate) fn hang_up(&self) {
        for group in self.process_groups() {
            signal_group(group, libc::SIGHUP);
            signal_group(group, libc::SIGCONT);
        }
    }

    pub(crate) fn kill_tree(&self) {
        for group in self.process_groups() {
            signal_group(group, libc::SIGKILL);
        }
        #[cfg(target_os = "linux")]
        kill_session_members(self.session_id);
    }

    pub(crate) fn close(&self) {
        if self.closed.swap(true, Ordering::SeqCst) {
            return;
        }
        let _ = (&self.wake).write_all(&[1]);
        self.master
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
    }

    fn process_groups(&self) -> Vec<libc::pid_t> {
        let mut groups = Vec::with_capacity(2);
        if let Ok(session) = libc::pid_t::try_from(self.session_id) {
            groups.push(session);
        }
        let master = self.master.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(foreground) = master.as_ref().and_then(|m| m.process_group_leader())
            && foreground > 0
            && !groups.contains(&foreground)
        {
            groups.push(foreground);
        }
        groups
    }
}

fn signal_group(group: libc::pid_t, signal: libc::c_int) {
    if group > 1 {
        unsafe { libc::kill(-group, signal) };
    }
}

#[cfg(target_os = "linux")]
fn kill_session_members(session_id: u32) {
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return;
    };
    let own_pid = std::process::id();
    for entry in entries.flatten() {
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|name| name.parse::<u32>().ok())
        else {
            continue;
        };
        if pid == own_pid {
            continue;
        }
        let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else {
            continue;
        };
        if session_of(&stat) == Some(session_id)
            && let Ok(pid) = libc::pid_t::try_from(pid)
        {
            unsafe { libc::kill(pid, libc::SIGKILL) };
        }
    }
}

#[cfg(target_os = "linux")]
fn session_of(stat: &str) -> Option<u32> {
    let after_command = &stat[stat.rfind(')')? + 1..];
    after_command.split_whitespace().nth(3)?.parse().ok()
}

pub(crate) struct Reader {
    pty: File,
    wake: OwnedFd,
}

impl Reader {
    pub(crate) fn run(mut self, mut sink: impl FnMut(&[u8])) {
        let mut buffer = vec![0u8; READ_CHUNK_SIZE];
        loop {
            match wait_readable(self.pty.as_raw_fd(), self.wake.as_raw_fd()) {
                Ok(Readiness::Data) => {}
                Ok(Readiness::Woken) => return,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => return,
            }
            match self.pty.read(&mut buffer) {
                Ok(0) => return,
                Ok(read) => sink(&buffer[..read]),
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock
                    ) => {}
                Err(_) => return,
            }
        }
    }
}

enum Readiness {
    Data,
    Woken,
}

#[cfg(not(target_os = "macos"))]
fn wait_readable(pty: RawFd, wake: RawFd) -> io::Result<Readiness> {
    let mut fds = [
        libc::pollfd {
            fd: pty,
            events: libc::POLLIN,
            revents: 0,
        },
        libc::pollfd {
            fd: wake,
            events: libc::POLLIN,
            revents: 0,
        },
    ];
    if unsafe { libc::poll(fds.as_mut_ptr(), 2, -1) } < 0 {
        return Err(io::Error::last_os_error());
    }
    if fds[1].revents != 0 {
        return Ok(Readiness::Woken);
    }
    Ok(Readiness::Data)
}

#[cfg(target_os = "macos")]
fn wait_readable(pty: RawFd, wake: RawFd) -> io::Result<Readiness> {
    if pty >= libc::FD_SETSIZE as RawFd || wake >= libc::FD_SETSIZE as RawFd {
        return Ok(Readiness::Data);
    }
    let mut set: libc::fd_set = unsafe { std::mem::zeroed() };
    unsafe {
        libc::FD_ZERO(&raw mut set);
        libc::FD_SET(pty, &raw mut set);
        libc::FD_SET(wake, &raw mut set);
    }
    let highest = pty.max(wake) + 1;
    let ready = unsafe {
        libc::select(
            highest,
            &raw mut set,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ready < 0 {
        return Err(io::Error::last_os_error());
    }
    if unsafe { libc::FD_ISSET(wake, &raw const set) } {
        return Ok(Readiness::Woken);
    }
    Ok(Readiness::Data)
}

pub(crate) struct Writer {
    pty: File,
}

impl Writer {
    pub(crate) fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.pty.write(buf)
    }

    pub(crate) fn flush(&mut self) -> io::Result<()> {
        self.pty.flush()
    }
}

pub(crate) struct Waiter {
    child: Box<dyn Child + Send + Sync>,
}

impl Waiter {
    pub(crate) fn wait(mut self) -> io::Result<ExitStatus> {
        let status = self.child.wait()?;
        Ok(match status.signal() {
            Some(signal) => ExitStatus {
                code: None,
                signal: Some(signal.to_owned()),
            },
            None => ExitStatus {
                code: Some(i64::from(status.exit_code())),
                signal: None,
            },
        })
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::session_of;

    #[test]
    fn parses_session_from_proc_stat_with_awkward_command_names() {
        let stat = "4242 (node (worker) x) S 1 4200 4100 34816 4200 4194560 0 0";
        assert_eq!(session_of(stat), Some(4100));
    }
}
