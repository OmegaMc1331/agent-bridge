use std::io;
use std::mem;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr;

use std::time::Duration;

use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob, JOB_OBJECT_LIMIT_BREAKAWAY_OK,
    JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_BASIC_PROCESS_ID_LIST,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectBasicAccountingInformation,
    JobObjectBasicProcessIdList, JobObjectExtendedLimitInformation, QueryInformationJobObject,
    SetInformationJobObject, TerminateJobObject,
};
use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows_sys::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
};

use crate::usage::{ProcessKey, ProcessUsage, TreeUsage};

const MAX_LISTED: usize = 1024;

pub(super) struct Job {
    handle: OwnedHandle,
}

impl Job {
    pub(super) fn create() -> io::Result<Self> {
        let raw = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Self {
            handle: unsafe { OwnedHandle::from_raw_handle(raw) },
        };
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { mem::zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK
            | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION
            | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let size = u32::try_from(mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>())
            .map_err(io::Error::other)?;
        let ok = unsafe {
            SetInformationJobObject(
                job.handle.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }

    pub(super) fn assign(&self, process: &OwnedHandle) -> io::Result<()> {
        let ok = unsafe {
            AssignProcessToJobObject(self.handle.as_raw_handle(), process.as_raw_handle())
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    pub(super) fn terminate(&self) -> io::Result<()> {
        let ok = unsafe { TerminateJobObject(self.handle.as_raw_handle(), 1) };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    // The job holds every process the terminal's program started, unless one
    // asked to leave it. Ids come from the job, and each opened process is
    // checked to still be in the job, so a reused id is never counted.
    pub(super) fn usage(&self) -> io::Result<TreeUsage> {
        let job = self.handle.as_raw_handle();
        let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { mem::zeroed() };
        let size = u32::try_from(mem::size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>())
            .map_err(io::Error::other)?;
        // SAFETY: the buffer is the size passed.
        let ok = unsafe {
            QueryInformationJobObject(
                job,
                JobObjectBasicAccountingInformation,
                (&raw mut accounting).cast(),
                size,
                ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        let hundreds =
            u64::try_from(accounting.TotalUserTime + accounting.TotalKernelTime).unwrap_or(0);
        let words = 2 + MAX_LISTED;
        let mut list = vec![0_usize; words];
        let bytes = u32::try_from(words * mem::size_of::<usize>()).map_err(io::Error::other)?;
        // SAFETY: the buffer holds `bytes` bytes and is aligned for the structure.
        let ok = unsafe {
            QueryInformationJobObject(
                job,
                JobObjectBasicProcessIdList,
                list.as_mut_ptr().cast(),
                bytes,
                ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: the system filled the header and `NumberOfProcessIdsInList` ids.
        let header = unsafe { &*list.as_ptr().cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>() };
        let listed = usize::try_from(header.NumberOfProcessIdsInList)
            .unwrap_or(0)
            .min(MAX_LISTED);
        let offset = mem::offset_of!(JOBOBJECT_BASIC_PROCESS_ID_LIST, ProcessIdList)
            / mem::size_of::<usize>();
        let mut usage = TreeUsage {
            cpu_total: Some(Duration::from_nanos(hundreds.saturating_mul(100))),
            ..TreeUsage::default()
        };
        for &pid in &list[offset..offset + listed] {
            let Ok(pid) = u32::try_from(pid) else {
                continue;
            };
            match process_usage(job, pid) {
                Some(process) => usage.processes.push(process),
                None => usage.unreadable += 1,
            }
        }
        Ok(usage)
    }
}

pub(super) fn creation_key(process: HANDLE, pid: u32) -> Option<ProcessKey> {
    times(process).map(|(created, _)| ProcessKey {
        pid,
        started: created,
    })
}

fn filetime(time: FILETIME) -> u64 {
    (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime)
}

fn times(process: HANDLE) -> Option<(u64, u64)> {
    let zero = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
    // SAFETY: the handle is open and the four outputs are valid.
    let ok = unsafe {
        GetProcessTimes(
            process,
            &raw mut created,
            &raw mut exited,
            &raw mut kernel,
            &raw mut user,
        )
    };
    (ok != 0).then(|| (filetime(created), filetime(kernel) + filetime(user)))
}

fn process_usage(job: HANDLE, pid: u32) -> Option<ProcessUsage> {
    // SAFETY: a null handle is checked before use and every handle is closed.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return None;
    }
    let result = (|| {
        let mut member = 0;
        // SAFETY: both handles are open.
        if unsafe { IsProcessInJob(process, job, &raw mut member) } == 0 || member == 0 {
            return None;
        }
        let (created, hundreds) = times(process)?;
        let mut memory: PROCESS_MEMORY_COUNTERS = unsafe { mem::zeroed() };
        let size = u32::try_from(mem::size_of::<PROCESS_MEMORY_COUNTERS>()).ok()?;
        memory.cb = size;
        // SAFETY: the buffer is the size passed.
        if unsafe { K32GetProcessMemoryInfo(process, &raw mut memory, size) } == 0 {
            return None;
        }
        Some(ProcessUsage {
            key: ProcessKey {
                pid,
                started: created,
            },
            cpu: Duration::from_nanos(hundreds.saturating_mul(100)),
            resident: u64::try_from(memory.WorkingSetSize).unwrap_or(u64::MAX),
        })
    })();
    // SAFETY: the handle was opened above.
    unsafe { CloseHandle(process) };
    result
}
