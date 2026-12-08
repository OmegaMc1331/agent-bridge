use std::io::{self, BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use anyhow::{Context, bail};
use bridge_daemon::discovery;
use bridge_daemon::paths::HOME_ENV;
use bridge_daemon::{DaemonInfo, Paths};

use crate::client;

const READY_TIMEOUT: Duration = Duration::from_secs(30);
const STARTING_TIMEOUT: Duration = Duration::from_secs(20);
const STOP_TIMEOUT: Duration = Duration::from_secs(45);
const POLL: Duration = Duration::from_millis(100);

pub enum State {
    Stopped,
    Running(DaemonInfo),
    Unresponsive(Option<DaemonInfo>),
}

pub fn probe(paths: &Paths) -> anyhow::Result<State> {
    let running = discovery::is_running(&paths.lock())
        .with_context(|| format!("could not check {}", paths.lock().display()))?;
    let info = discovery::read_info(&paths.discovery())
        .with_context(|| format!("could not read {}", paths.discovery().display()))?;
    if !running {
        if let Some(stale) = info {
            discovery::remove_info(&paths.discovery(), &stale.instance);
        }
        return Ok(State::Stopped);
    }
    match info {
        Some(info) if client::responds(&info) => Ok(State::Running(info)),
        info => Ok(State::Unresponsive(info)),
    }
}

pub fn ensure_running(
    paths: &Paths,
    port: u16,
    explicit: bool,
) -> anyhow::Result<(DaemonInfo, bool)> {
    let answered = match probe(paths)? {
        State::Running(info) => Some(info),
        // The process holding the lock is starting, or it is a daemon still
        // exiting after a crash, which lets go without ever answering: one is
        // started then.
        State::Unresponsive(_) => wait_until_responsive(paths)?,
        State::Stopped => None,
    };
    let info = match answered {
        Some(info) => info,
        None => match spawn(paths, port)? {
            Spawned::Ready(info) => return Ok((info, true)),
            Spawned::AlreadyRunning => wait_until_responsive(paths)?.with_context(|| {
                format!(
                    "Agent Bridge stopped while it was starting; see the logs in {}",
                    paths.logs().display()
                )
            })?,
        },
    };
    if explicit && info.port != port {
        bail!(
            "Agent Bridge is already running on port {}. Run `agent-bridge stop` first to use port {port}.",
            info.port
        );
    }
    Ok((info, false))
}

/// The daemon holding the lock once it answers, or `None` if the lock is let go
/// first.
pub fn wait_until_responsive(paths: &Paths) -> anyhow::Result<Option<DaemonInfo>> {
    let deadline = Instant::now() + STARTING_TIMEOUT;
    loop {
        match probe(paths)? {
            State::Running(info) => return Ok(Some(info)),
            State::Stopped => return Ok(None),
            State::Unresponsive(info) if Instant::now() >= deadline => {
                return Err(unresponsive(paths, info.as_ref()));
            }
            State::Unresponsive(_) => std::thread::sleep(POLL),
        }
    }
}

pub fn unresponsive(paths: &Paths, info: Option<&DaemonInfo>) -> anyhow::Error {
    match info {
        Some(info) => anyhow::anyhow!(
            "Agent Bridge (process {}) holds the instance lock but does not answer on port {}. End that process and try again; logs are in {}",
            info.pid,
            info.port,
            paths.logs().display()
        ),
        None => anyhow::anyhow!(
            "another Agent Bridge process holds the instance lock in {} but has not finished starting. End that process and try again; logs are in {}",
            paths.root().display(),
            paths.logs().display()
        ),
    }
}

pub fn wait_until_stopped(paths: &Paths) -> anyhow::Result<()> {
    let deadline = Instant::now() + STOP_TIMEOUT;
    while discovery::is_running(&paths.lock())? {
        if Instant::now() >= deadline {
            bail!(
                "Agent Bridge is still shutting down after {} seconds; see the logs in {}",
                STOP_TIMEOUT.as_secs(),
                paths.logs().display()
            );
        }
        std::thread::sleep(POLL);
    }
    Ok(())
}

enum Spawned {
    Ready(DaemonInfo),
    AlreadyRunning,
}

fn spawn(paths: &Paths, port: u16) -> anyhow::Result<Spawned> {
    paths
        .ensure()
        .with_context(|| format!("could not create {}", paths.root().display()))?;
    let executable =
        std::env::current_exe().context("could not locate the agent-bridge executable")?;
    let mut command = Command::new(executable);
    command
        .arg("serve")
        .arg("--port")
        .arg(port.to_string())
        .env(HOME_ENV, paths.root())
        .env_remove("AGENT_BRIDGE_PORT")
        .current_dir(paths.root())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = spawn_detached(command).context("could not start the Agent Bridge daemon")?;
    let stdout = child
        .stdout
        .take()
        .context("the daemon's output was not captured")?;
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let result = BufReader::new(stdout).read_line(&mut line).map(|_| line);
        let _ = sender.send(result);
    });
    let line = match receiver.recv_timeout(READY_TIMEOUT) {
        Ok(Ok(line)) => line,
        Ok(Err(error)) => return Err(error).context("could not read the daemon's startup status"),
        Err(_) => bail!(
            "Agent Bridge did not become ready within {} seconds; see the logs in {}",
            READY_TIMEOUT.as_secs(),
            paths.logs().display()
        ),
    };
    let line = line.trim_end();
    if let Some(ready_port) = line.strip_prefix("READY ") {
        let ready_port: u16 = ready_port
            .parse()
            .context("the daemon reported an invalid port")?;
        let info = discovery::read_info(&paths.discovery())?
            .filter(|info| info.port == ready_port)
            .context("the daemon started but did not publish its connection details")?;
        return Ok(Spawned::Ready(info));
    }
    if let Some(failure) = line.strip_prefix("ERROR ") {
        let (code, message) = failure.split_once(' ').unwrap_or((failure, ""));
        let _ = child.wait();
        return match code {
            "already_running" => Ok(Spawned::AlreadyRunning),
            "port_in_use" => bail!(
                "port {port} is already in use by another program. Choose another one, for example `agent-bridge --port {}`.",
                alternative_port(port)
            ),
            _ => bail!("Agent Bridge could not start: {message}"),
        };
    }
    let status = child.wait().ok();
    match status {
        Some(status) => bail!(
            "Agent Bridge exited during startup ({status}); see the logs in {}",
            paths.logs().display()
        ),
        None => bail!(
            "Agent Bridge exited during startup; see the logs in {}",
            paths.logs().display()
        ),
    }
}

fn alternative_port(port: u16) -> u16 {
    if port == 8080 { 8081 } else { 8080 }
}

#[cfg(windows)]
fn keep_standard_handles_private() {
    use windows_sys::Win32::Foundation::{
        HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, SetHandleInformation,
    };
    use windows_sys::Win32::System::Console::{
        GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
    };

    for id in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
        unsafe {
            let handle = GetStdHandle(id);
            if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
                SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0);
            }
        }
    }
}

#[cfg(windows)]
fn spawn_detached(mut command: Command) -> io::Result<Child> {
    use std::os::windows::process::CommandExt;

    keep_standard_handles_private();
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
    const ERROR_ACCESS_DENIED: i32 = 5;

    command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB);
    match command.spawn() {
        Err(error) if error.raw_os_error() == Some(ERROR_ACCESS_DENIED) => {
            command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
            command.spawn()
        }
        result => result,
    }
}

#[cfg(unix)]
fn spawn_detached(mut command: Command) -> io::Result<Child> {
    use std::os::unix::process::CommandExt;

    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1 {
                Err(io::Error::last_os_error())
            } else {
                Ok(())
            }
        });
    }
    command.spawn()
}
