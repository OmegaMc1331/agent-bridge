use std::io;
use std::time::Duration;

// A process is identified by its id together with its start time, in units
// that are only compared with each other on one computer: ids are reused, the
// pair is not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ProcessKey {
    pub pid: u32,
    pub started: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcessUsage {
    pub key: ProcessKey,
    pub cpu: Duration,
    pub resident: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TreeUsage {
    pub processes: Vec<ProcessUsage>,
    // CPU time used by every process that ever belonged to the tree, ended
    // ones included, where the system keeps that total (Windows job objects).
    pub cpu_total: Option<Duration>,
    pub unreadable: u32,
}

#[derive(Debug, thiserror::Error)]
pub enum UsageError {
    #[error("the process has ended")]
    Ended,
    #[error("this platform does not report process usage")]
    Unsupported,
    #[error("process usage is not readable: {0}")]
    Io(#[from] io::Error),
}

pub use platform::ProcessTable;

#[cfg(unix)]
pub(crate) use platform::identify;

#[cfg(target_os = "linux")]
mod platform {
    use std::collections::HashMap;
    use std::fs;
    use std::time::Duration;

    use super::{ProcessKey, ProcessUsage, TreeUsage, UsageError};

    #[derive(Debug, Clone, Copy)]
    struct Entry {
        ppid: u32,
        session: u32,
        group: u32,
        started: u64,
        ticks: u64,
        pages: u64,
    }

    #[derive(Debug, Default)]
    pub struct ProcessTable {
        entries: HashMap<u32, Entry>,
        tick: Duration,
        page: u64,
    }

    fn parse(text: &str) -> Option<Entry> {
        let fields: Vec<&str> = text
            .get(text.rfind(')')? + 2..)?
            .split_whitespace()
            .collect();
        let number = |index: usize| fields.get(index)?.parse::<u64>().ok();
        Some(Entry {
            ppid: u32::try_from(number(1)?).ok()?,
            group: u32::try_from(number(2)?).ok()?,
            session: u32::try_from(number(3)?).ok()?,
            ticks: number(11)? + number(12)?,
            started: number(19)?,
            pages: number(21)?,
        })
    }

    fn read(pid: u32) -> Option<Entry> {
        parse(&fs::read_to_string(format!("/proc/{pid}/stat")).ok()?)
    }

    pub(crate) fn identify(pid: u32) -> Option<ProcessKey> {
        read(pid).map(|entry| ProcessKey {
            pid,
            started: entry.started,
        })
    }

    impl ProcessTable {
        pub fn capture() -> std::io::Result<Self> {
            // SAFETY: sysconf only reads configuration values.
            let (hertz, page) = unsafe {
                (
                    libc::sysconf(libc::_SC_CLK_TCK),
                    libc::sysconf(libc::_SC_PAGESIZE),
                )
            };
            let mut entries = HashMap::new();
            for item in fs::read_dir("/proc")? {
                let Ok(item) = item else { continue };
                let Some(pid) = item
                    .file_name()
                    .to_str()
                    .and_then(|name| name.parse::<u32>().ok())
                else {
                    continue;
                };
                if let Some(entry) = read(pid) {
                    entries.insert(pid, entry);
                }
            }
            Ok(Self {
                entries,
                tick: Duration::from_secs(1) / u32::try_from(hertz.max(1)).unwrap_or(100),
                page: u64::try_from(page.max(1)).unwrap_or(4096),
            })
        }

        fn descends_from(&self, mut pid: u32, root: u32) -> bool {
            for _ in 0..64 {
                if pid == root {
                    return true;
                }
                match self.entries.get(&pid) {
                    Some(entry) if entry.ppid != pid && entry.ppid != 0 => pid = entry.ppid,
                    _ => return false,
                }
            }
            false
        }

        // The terminal's first process leads its own session: everything still in
        // that session, or still descended from it, belongs to the tree. A process
        // that left the session and was re-parented is no longer found.
        pub(crate) fn tree(&self, root: ProcessKey) -> Result<TreeUsage, UsageError> {
            let leader = self.entries.get(&root.pid).ok_or(UsageError::Ended)?;
            if leader.started != root.started {
                return Err(UsageError::Ended);
            }
            let processes = self
                .entries
                .iter()
                .filter(|(pid, entry)| {
                    entry.session == root.pid
                        || entry.group == root.pid
                        || self.descends_from(**pid, root.pid)
                })
                .map(|(pid, entry)| ProcessUsage {
                    key: ProcessKey {
                        pid: *pid,
                        started: entry.started,
                    },
                    cpu: self.tick * u32::try_from(entry.ticks).unwrap_or(u32::MAX),
                    resident: entry.pages * self.page,
                })
                .collect();
            Ok(TreeUsage {
                processes,
                cpu_total: None,
                unreadable: 0,
            })
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn stat_lines_with_spaces_in_the_name_parse() {
            let line = "4242 (my (odd) agent) S 1 4242 4242 34816 4242 4194560 1 0 0 0 150 25 0 0 20 0 3 0 987654 1000000 2560 18446744073709551615";
            let entry = parse(line).unwrap();
            assert_eq!((entry.ppid, entry.group, entry.session), (1, 4242, 4242));
            assert_eq!(
                (entry.ticks, entry.started, entry.pages),
                (175, 987654, 2560)
            );
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::collections::HashMap;
    use std::mem;
    use std::sync::OnceLock;
    use std::time::Duration;

    use super::{ProcessKey, ProcessUsage, TreeUsage, UsageError};

    #[repr(C)]
    struct Timebase {
        numer: u32,
        denom: u32,
    }

    unsafe extern "C" {
        fn mach_timebase_info(info: *mut Timebase) -> libc::c_int;
    }

    // Task times are in Mach absolute time units, which are nanoseconds on Intel
    // processors and need this ratio on Apple silicon.
    fn timebase() -> (u64, u64) {
        static RATIO: OnceLock<(u64, u64)> = OnceLock::new();
        *RATIO.get_or_init(|| {
            let mut info = Timebase { numer: 1, denom: 1 };
            // SAFETY: the pointer is valid for the duration of the call.
            if unsafe { mach_timebase_info(&raw mut info) } == 0 && info.denom != 0 {
                (u64::from(info.numer), u64::from(info.denom))
            } else {
                (1, 1)
            }
        })
    }

    #[derive(Debug, Clone, Copy)]
    struct Entry {
        ppid: u32,
        group: u32,
        started: u64,
        cpu: Duration,
        resident: u64,
    }

    #[derive(Debug, Default)]
    pub struct ProcessTable {
        entries: HashMap<u32, Entry>,
        unreadable: Vec<(u32, u32)>,
    }

    fn bsd_info(pid: u32) -> Option<libc::proc_bsdinfo> {
        let mut info: libc::proc_bsdinfo = unsafe { mem::zeroed() };
        let size = libc::c_int::try_from(mem::size_of::<libc::proc_bsdinfo>()).ok()?;
        // SAFETY: the buffer is exactly the size passed.
        let read = unsafe {
            libc::proc_pidinfo(
                libc::c_int::try_from(pid).ok()?,
                libc::PROC_PIDTBSDINFO,
                0,
                (&raw mut info).cast(),
                size,
            )
        };
        (read == size).then_some(info)
    }

    fn task_info(pid: u32) -> Option<libc::proc_taskinfo> {
        let mut info: libc::proc_taskinfo = unsafe { mem::zeroed() };
        let size = libc::c_int::try_from(mem::size_of::<libc::proc_taskinfo>()).ok()?;
        // SAFETY: the buffer is exactly the size passed.
        let read = unsafe {
            libc::proc_pidinfo(
                libc::c_int::try_from(pid).ok()?,
                libc::PROC_PIDTASKINFO,
                0,
                (&raw mut info).cast(),
                size,
            )
        };
        (read == size).then_some(info)
    }

    fn started(info: &libc::proc_bsdinfo) -> u64 {
        info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec
    }

    pub(crate) fn identify(pid: u32) -> Option<ProcessKey> {
        bsd_info(pid).map(|info| ProcessKey {
            pid,
            started: started(&info),
        })
    }

    impl ProcessTable {
        pub fn capture() -> std::io::Result<Self> {
            let mut pids = vec![0 as libc::c_int; 4096];
            loop {
                let bytes = libc::c_int::try_from(pids.len() * mem::size_of::<libc::c_int>())
                    .map_err(std::io::Error::other)?;
                // SAFETY: the buffer holds `bytes` bytes.
                let count = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
                if count < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                let count = usize::try_from(count).unwrap_or(0);
                if count < pids.len() {
                    pids.truncate(count);
                    break;
                }
                pids.resize(pids.len() * 2, 0);
            }
            let (numer, denom) = timebase();
            let mut table = Self::default();
            for pid in pids.into_iter().filter_map(|pid| u32::try_from(pid).ok()) {
                let Some(bsd) = bsd_info(pid) else { continue };
                let entry = Entry {
                    ppid: bsd.pbi_ppid,
                    group: bsd.pbi_pgid,
                    started: started(&bsd),
                    cpu: Duration::ZERO,
                    resident: 0,
                };
                match task_info(pid) {
                    Some(task) => {
                        let ticks = task.pti_total_user + task.pti_total_system;
                        table.entries.insert(
                            pid,
                            Entry {
                                cpu: Duration::from_nanos(ticks.saturating_mul(numer) / denom),
                                resident: task.pti_resident_size,
                                ..entry
                            },
                        );
                    }
                    None => table.unreadable.push((pid, bsd.pbi_ppid)),
                }
                table.entries.entry(pid).or_insert(entry);
            }
            Ok(table)
        }

        fn descends_from(&self, mut pid: u32, root: u32) -> bool {
            for _ in 0..64 {
                if pid == root {
                    return true;
                }
                match self.entries.get(&pid) {
                    Some(entry) if entry.ppid != pid && entry.ppid != 0 => pid = entry.ppid,
                    _ => return false,
                }
            }
            false
        }

        pub(crate) fn tree(&self, root: ProcessKey) -> Result<TreeUsage, UsageError> {
            let leader = self.entries.get(&root.pid).ok_or(UsageError::Ended)?;
            if leader.started != root.started {
                return Err(UsageError::Ended);
            }
            let unreadable: std::collections::HashSet<u32> =
                self.unreadable.iter().map(|(pid, _)| *pid).collect();
            let members: Vec<(u32, Entry)> = self
                .entries
                .iter()
                .filter(|(pid, entry)| {
                    entry.group == root.pid || self.descends_from(**pid, root.pid)
                })
                .map(|(pid, entry)| (*pid, *entry))
                .collect();
            Ok(TreeUsage {
                unreadable: u32::try_from(
                    members
                        .iter()
                        .filter(|(pid, _)| unreadable.contains(pid))
                        .count(),
                )
                .unwrap_or(u32::MAX),
                processes: members
                    .into_iter()
                    .filter(|(pid, _)| !unreadable.contains(pid))
                    .map(|(pid, entry)| ProcessUsage {
                        key: ProcessKey {
                            pid,
                            started: entry.started,
                        },
                        cpu: entry.cpu,
                        resident: entry.resident,
                    })
                    .collect(),
                cpu_total: None,
            })
        }
    }
}

#[cfg(windows)]
mod platform {
    // Windows reads each session's processes from its job object instead.
    #[derive(Debug, Default)]
    pub struct ProcessTable;

    impl ProcessTable {
        pub fn capture() -> std::io::Result<Self> {
            Ok(Self)
        }
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
mod platform {
    use super::{ProcessKey, TreeUsage, UsageError};

    #[derive(Debug, Default)]
    pub struct ProcessTable;

    impl ProcessTable {
        pub fn capture() -> std::io::Result<Self> {
            Ok(Self)
        }

        pub(crate) fn tree(&self, _root: ProcessKey) -> Result<TreeUsage, UsageError> {
            Err(UsageError::Unsupported)
        }
    }

    pub(crate) fn identify(_pid: u32) -> Option<ProcessKey> {
        None
    }
}
