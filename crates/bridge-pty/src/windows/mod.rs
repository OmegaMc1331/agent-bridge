mod cmdline;
mod conpty;
mod environment;
mod job;

use std::ffi::c_void;
use std::io;
use std::mem;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{HANDLE, WAIT_OBJECT_0};
use windows_sys::Win32::Storage::FileSystem::{ReadFile, WriteFile};
use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::Threading::{
    CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT, CreateProcessW, DeleteProcThreadAttributeList,
    EXTENDED_STARTUPINFO_PRESENT, GetExitCodeProcess, INFINITE, InitializeProcThreadAttributeList,
    LPPROC_THREAD_ATTRIBUTE_LIST, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, PROCESS_INFORMATION,
    ResumeThread, STARTF_USESTDHANDLES, STARTUPINFOEXW, TerminateProcess,
    UpdateProcThreadAttribute, WaitForSingleObject,
};

use crate::usage::{ProcessKey, ProcessTable, TreeUsage, UsageError};
use crate::{ExitStatus, PlatformParts, PtySize, READ_CHUNK_SIZE, SpawnError, SpawnSpec};
use conpty::PseudoConsole;
use job::Job;

const CONSOLE_ATTACH_SETTLE: Duration = Duration::from_millis(200);

pub(crate) fn spawn(spec: &SpawnSpec) -> Result<PlatformParts, SpawnError> {
    allow_interrupts_in_children();
    let launch = cmdline::build(&spec.program, &spec.args)?;
    let environment = environment::block(&spec.env_set, &spec.env_remove)?;
    let cwd = cmdline::nul_terminated(cmdline::wide(spec.cwd.as_os_str()));
    if cwd[..cwd.len() - 1].contains(&0) {
        return Err(SpawnError::NulCharacter);
    }

    let (input_read, input_write) = create_pipe().map_err(SpawnError::Pty)?;
    let (output_read, output_write) = create_pipe().map_err(SpawnError::Pty)?;
    let console =
        PseudoConsole::create(spec.size, &input_read, &output_write).map_err(SpawnError::Pty)?;
    drop(input_read);
    drop(output_write);

    let job = Job::create()
        .inspect_err(|error| tracing::warn!(%error, "could not create a job object"))
        .ok();
    let created = create_suspended(&launch, &environment, &cwd, &console)?;
    let job = job.filter(|job| match job.assign(&created.process) {
        Ok(()) => true,
        Err(error) => {
            tracing::warn!(%error, "could not assign the process to its job object");
            false
        }
    });
    if unsafe { ResumeThread(created.thread.as_raw_handle()) } == u32::MAX {
        let error = io::Error::last_os_error();
        unsafe { TerminateProcess(created.process.as_raw_handle(), 1) };
        return Err(SpawnError::Start(error));
    }
    drop(created.thread);

    let process = Arc::new(created.process);
    Ok(PlatformParts {
        pid: created.pid,
        control: Control {
            root: job::creation_key(process.as_raw_handle(), created.pid),
            console,
            job,
            process: Arc::clone(&process),
            started: Instant::now(),
        },
        reader: Reader { pipe: output_read },
        writer: Writer { pipe: input_write },
        waiter: Waiter { process },
    })
}

fn allow_interrupts_in_children() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        if unsafe { SetConsoleCtrlHandler(None, 0) } == 0 {
            tracing::warn!(error = %io::Error::last_os_error(), "could not re-enable Ctrl+C for child processes");
        }
    });
}

struct CreatedProcess {
    pid: u32,
    process: OwnedHandle,
    thread: OwnedHandle,
}

fn create_suspended(
    launch: &cmdline::Launch,
    environment: &[u16],
    cwd: &[u16],
    console: &PseudoConsole,
) -> Result<CreatedProcess, SpawnError> {
    let console_handle = console
        .raw()
        .ok_or_else(|| SpawnError::Pty(io::Error::other("pseudo-console already closed")))?;
    let mut attributes =
        AttributeList::with_pseudo_console(console_handle).map_err(SpawnError::Pty)?;

    let mut startup: STARTUPINFOEXW = unsafe { mem::zeroed() };
    startup.StartupInfo.cb = u32::try_from(mem::size_of::<STARTUPINFOEXW>())
        .map_err(|e| SpawnError::Start(io::Error::other(e)))?;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.lpAttributeList = attributes.as_mut_ptr();

    let mut command_line = launch.command_line.clone();
    let mut info: PROCESS_INFORMATION = unsafe { mem::zeroed() };
    let ok = unsafe {
        CreateProcessW(
            launch.application.as_ptr(),
            command_line.as_mut_ptr(),
            ptr::null(),
            ptr::null(),
            0,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED,
            environment.as_ptr().cast::<c_void>(),
            cwd.as_ptr(),
            &raw const startup.StartupInfo,
            &raw mut info,
        )
    };
    if ok == 0 {
        return Err(SpawnError::Start(io::Error::last_os_error()));
    }
    Ok(CreatedProcess {
        pid: info.dwProcessId,
        process: unsafe { OwnedHandle::from_raw_handle(info.hProcess) },
        thread: unsafe { OwnedHandle::from_raw_handle(info.hThread) },
    })
}

struct AttributeList {
    buffer: Vec<usize>,
}

impl AttributeList {
    fn with_pseudo_console(
        console: windows_sys::Win32::System::Console::HPCON,
    ) -> io::Result<Self> {
        let mut size = 0usize;
        unsafe { InitializeProcThreadAttributeList(ptr::null_mut(), 1, 0, &raw mut size) };
        if size == 0 {
            return Err(io::Error::last_os_error());
        }
        let words = size.div_ceil(mem::size_of::<usize>());
        let mut list = Self {
            buffer: vec![0usize; words],
        };
        if unsafe { InitializeProcThreadAttributeList(list.as_mut_ptr(), 1, 0, &raw mut size) } == 0
        {
            list.buffer.clear();
            return Err(io::Error::last_os_error());
        }
        let ok = unsafe {
            UpdateProcThreadAttribute(
                list.as_mut_ptr(),
                0,
                PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
                console as *const c_void,
                mem::size_of_val(&console),
                ptr::null_mut(),
                ptr::null(),
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(list)
    }

    fn as_mut_ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.buffer.as_mut_ptr().cast()
    }
}

impl Drop for AttributeList {
    fn drop(&mut self) {
        if !self.buffer.is_empty() {
            unsafe { DeleteProcThreadAttributeList(self.as_mut_ptr()) };
        }
    }
}

fn create_pipe() -> io::Result<(OwnedHandle, OwnedHandle)> {
    let mut read: HANDLE = ptr::null_mut();
    let mut write: HANDLE = ptr::null_mut();
    if unsafe { CreatePipe(&raw mut read, &raw mut write, ptr::null(), 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe {
        (
            OwnedHandle::from_raw_handle(read),
            OwnedHandle::from_raw_handle(write),
        )
    })
}

pub(crate) struct Control {
    root: Option<ProcessKey>,
    console: PseudoConsole,
    job: Option<Job>,
    process: Arc<OwnedHandle>,
    started: Instant,
}

impl Control {
    pub(crate) fn root(&self) -> Option<ProcessKey> {
        self.root
    }

    pub(crate) fn usage(&self, _table: &ProcessTable) -> Result<TreeUsage, UsageError> {
        let job = self.job.as_ref().ok_or(UsageError::Unsupported)?;
        Ok(job.usage()?)
    }

    pub(crate) fn resize(&self, size: PtySize) -> io::Result<()> {
        self.console.resize(size)
    }

    pub(crate) fn hang_up(&self) {
        if let Some(remaining) = CONSOLE_ATTACH_SETTLE.checked_sub(self.started.elapsed()) {
            let millis = u32::try_from(remaining.as_millis()).unwrap_or(u32::MAX);
            unsafe { WaitForSingleObject(self.process.as_raw_handle(), millis) };
        }
        self.console.close();
    }

    pub(crate) fn kill_tree(&self) {
        let job_terminated = self.job.as_ref().is_some_and(|job| match job.terminate() {
            Ok(()) => true,
            Err(error) => {
                tracing::warn!(%error, "could not terminate the job object");
                false
            }
        });
        if !job_terminated {
            unsafe { TerminateProcess(self.process.as_raw_handle(), 1) };
        }
    }

    pub(crate) fn close(&self) {
        self.console.close();
    }
}

pub(crate) struct Reader {
    pipe: OwnedHandle,
}

impl Reader {
    pub(crate) fn run(self, mut sink: impl FnMut(&[u8])) {
        let mut buffer = vec![0u8; READ_CHUNK_SIZE];
        let capacity = u32::try_from(buffer.len()).unwrap_or(u32::MAX);
        loop {
            let mut read = 0u32;
            let ok = unsafe {
                ReadFile(
                    self.pipe.as_raw_handle(),
                    buffer.as_mut_ptr(),
                    capacity,
                    &raw mut read,
                    ptr::null_mut(),
                )
            };
            if ok == 0 || read == 0 {
                return;
            }
            sink(&buffer[..read as usize]);
        }
    }
}

pub(crate) struct Writer {
    pipe: OwnedHandle,
}

impl Writer {
    pub(crate) fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let length = u32::try_from(buf.len()).unwrap_or(u32::MAX);
        let mut written = 0u32;
        let ok = unsafe {
            WriteFile(
                self.pipe.as_raw_handle(),
                buf.as_ptr(),
                length,
                &raw mut written,
                ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(written as usize)
    }

    pub(crate) fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(crate) struct Waiter {
    process: Arc<OwnedHandle>,
}

impl Waiter {
    pub(crate) fn wait(self) -> io::Result<ExitStatus> {
        let handle = self.process.as_raw_handle();
        if unsafe { WaitForSingleObject(handle, INFINITE) } != WAIT_OBJECT_0 {
            return Err(io::Error::last_os_error());
        }
        let mut code = 0u32;
        if unsafe { GetExitCodeProcess(handle, &raw mut code) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(ExitStatus {
            code: Some(i64::from(code)),
            signal: None,
        })
    }
}
