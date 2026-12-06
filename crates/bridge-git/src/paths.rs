use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, Default)]
pub struct Protected {
    pub data_dir: Option<PathBuf>,
    pub install_dir: Option<PathBuf>,
    pub home_dir: Option<PathBuf>,
    pub git_dirs: Vec<PathBuf>,
    pub worktrees: Vec<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum DestinationError {
    #[error("the destination must be an absolute path")]
    NotAbsolute,
    #[error("the destination contains characters that cannot be used in a path")]
    InvalidCharacters,
    #[error("the destination contains `.` or `..`")]
    RelativeComponents,
    #[error("the destination is not valid Unicode")]
    NonUnicode,
    #[error("{0} exists and is not an empty directory")]
    NotEmpty(PathBuf),
    #[error("{0} is a file")]
    IsFile(PathBuf),
    #[error("{0} is a system directory")]
    SystemDirectory(PathBuf),
    #[error("{0} is inside Agent Bridge's data directory")]
    DataDirectory(PathBuf),
    #[error("{0} is inside the directory Agent Bridge is installed in")]
    InstallDirectory(PathBuf),
    #[error("{0} is inside a Git directory")]
    GitDirectory(PathBuf),
    #[error("{0} is already a working tree of this repository")]
    ExistingWorktree(PathBuf),
    #[error("{0} cannot be read: {1}")]
    Unreadable(PathBuf, String),
    #[error("you cannot create folders in {0}")]
    NotWritable(PathBuf),
}

pub fn same_directory(left: &Path, right: &Path) -> bool {
    if left == right {
        return true;
    }
    match (dunce::canonicalize(left), dunce::canonicalize(right)) {
        (Ok(left), Ok(right)) if left == right => true,
        _ => same_file_identity(left, right),
    }
}

#[cfg(unix)]
fn same_file_identity(left: &Path, right: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (std::fs::metadata(left), std::fs::metadata(right)) {
        (Ok(left), Ok(right)) => left.dev() == right.dev() && left.ino() == right.ino(),
        _ => false,
    }
}

#[cfg(not(unix))]
fn same_file_identity(_: &Path, _: &Path) -> bool {
    false
}

pub fn is_within(path: &Path, base: &Path) -> bool {
    path.starts_with(base)
}

pub fn check_destination(
    destination: &Path,
    protected: &Protected,
) -> Result<PathBuf, DestinationError> {
    let text = destination.to_str().ok_or(DestinationError::NonUnicode)?;
    if text.chars().any(char::is_control) {
        return Err(DestinationError::InvalidCharacters);
    }
    if !destination.is_absolute() {
        return Err(DestinationError::NotAbsolute);
    }
    if destination
        .components()
        .any(|component| matches!(component, Component::CurDir | Component::ParentDir))
    {
        return Err(DestinationError::RelativeComponents);
    }
    let resolved = resolve_existing_prefix(destination)?;
    match std::fs::symlink_metadata(&resolved) {
        Ok(metadata) if metadata.is_dir() => {
            let mut entries = std::fs::read_dir(&resolved).map_err(|error| {
                DestinationError::Unreadable(resolved.clone(), error.to_string())
            })?;
            if entries.next().is_some() {
                return Err(DestinationError::NotEmpty(resolved));
            }
        }
        Ok(_) => return Err(DestinationError::IsFile(resolved)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(DestinationError::Unreadable(resolved, error.to_string())),
    }
    if resolved
        .components()
        .any(|component| component.as_os_str() == ".git")
        || protected
            .git_dirs
            .iter()
            .any(|git_dir| is_within(&resolved, git_dir))
    {
        return Err(DestinationError::GitDirectory(resolved));
    }
    if protected.worktrees.contains(&resolved) {
        return Err(DestinationError::ExistingWorktree(resolved));
    }
    if protected
        .data_dir
        .as_deref()
        .is_some_and(|data| is_within(&resolved, data))
    {
        return Err(DestinationError::DataDirectory(resolved));
    }
    if protected
        .install_dir
        .as_deref()
        .is_some_and(|install| is_within(&resolved, install))
    {
        return Err(DestinationError::InstallDirectory(resolved));
    }
    if is_system_directory(&resolved, protected.home_dir.as_deref()) {
        return Err(DestinationError::SystemDirectory(resolved));
    }
    if let Some(existing) = resolved.ancestors().find(|ancestor| ancestor.is_dir())
        && !writable(existing)
    {
        return Err(DestinationError::NotWritable(existing.to_path_buf()));
    }
    Ok(resolved)
}

#[cfg(unix)]
fn writable(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    std::ffi::CString::new(path.as_os_str().as_bytes()).map_or(true, |path| unsafe {
        libc::access(path.as_ptr(), libc::W_OK | libc::X_OK) == 0
    })
}

// Windows grants folder access through ACLs, inherited and possibly denied by
// group, which no single query answers the way the file system will. Creating
// the first folder Git would create, then removing it, asks the file system
// itself, before Git creates a branch for a working tree it cannot write.
#[cfg(windows)]
fn writable(path: &Path) -> bool {
    use std::sync::atomic::{AtomicU64, Ordering};
    static PROBES: AtomicU64 = AtomicU64::new(0);
    let probe = path.join(format!(
        ".agent-bridge-write-check-{}-{}",
        std::process::id(),
        PROBES.fetch_add(1, Ordering::Relaxed)
    ));
    match std::fs::create_dir(&probe) {
        Ok(()) => {
            let _ = std::fs::remove_dir(&probe);
            true
        }
        Err(error) => !matches!(
            error.kind(),
            std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem
        ),
    }
}

#[cfg(not(any(unix, windows)))]
fn writable(_: &Path) -> bool {
    true
}

fn resolve_existing_prefix(path: &Path) -> Result<PathBuf, DestinationError> {
    let mut existing = path.to_path_buf();
    let mut rest = Vec::new();
    loop {
        match dunce::canonicalize(&existing) {
            Ok(canonical) => {
                let mut resolved = canonical;
                for component in rest.iter().rev() {
                    resolved.push(component);
                }
                return if resolved.to_str().is_some() {
                    Ok(resolved)
                } else {
                    Err(DestinationError::NonUnicode)
                };
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let Some(name) = existing.file_name().map(ToOwned::to_owned) else {
                    return Err(DestinationError::Unreadable(
                        existing,
                        "no part of the path exists".into(),
                    ));
                };
                rest.push(name);
                if !existing.pop() {
                    return Err(DestinationError::NotAbsolute);
                }
            }
            Err(error) => {
                return Err(DestinationError::Unreadable(existing, error.to_string()));
            }
        }
    }
}

fn is_system_directory(path: &Path, home: Option<&Path>) -> bool {
    if path.parent().is_none() || home.is_some_and(|home| path == home) {
        return true;
    }
    let (inside, exact) = system_directories();
    inside.iter().any(|base| is_within(path, base)) || exact.iter().any(|base| path == base)
}

#[cfg(windows)]
fn system_directories() -> (Vec<PathBuf>, Vec<PathBuf>) {
    let from_env = |names: &[&str]| -> Vec<PathBuf> {
        names
            .iter()
            .filter_map(std::env::var_os)
            .map(PathBuf::from)
            .filter_map(|path| dunce::canonicalize(&path).ok())
            .collect()
    };
    let inside = from_env(&[
        "SystemRoot",
        "windir",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
        "ProgramData",
    ]);
    let mut exact = from_env(&["PUBLIC", "USERPROFILE"]);
    exact.extend(
        from_env(&["SystemDrive"])
            .into_iter()
            .map(|drive| drive.join("Users")),
    );
    (inside, exact)
}

#[cfg(not(windows))]
fn system_directories() -> (Vec<PathBuf>, Vec<PathBuf>) {
    let canonical = |names: &[&str]| -> Vec<PathBuf> {
        names
            .iter()
            .map(PathBuf::from)
            .flat_map(|path| {
                let resolved = dunce::canonicalize(&path).ok();
                std::iter::once(path).chain(resolved)
            })
            .collect()
    };
    let inside = canonical(&[
        "/bin",
        "/boot",
        "/dev",
        "/etc",
        "/lib",
        "/lib32",
        "/lib64",
        "/proc",
        "/run",
        "/sbin",
        "/sys",
        "/usr",
        "/System",
        "/Library",
        "/private/etc",
    ]);
    let exact = canonical(&[
        "/home",
        "/Users",
        "/var",
        "/private",
        "/private/var",
        "/tmp",
        "/opt",
        "/mnt",
        "/media",
        "/srv",
        "/Volumes",
        "/Applications",
        "/root",
    ]);
    (inside, exact)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn protected(home: &Path) -> Protected {
        Protected {
            home_dir: Some(home.to_path_buf()),
            ..Protected::default()
        }
    }

    #[test]
    fn missing_and_empty_directories_are_accepted() {
        let temp = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(temp.path()).unwrap();
        let wanted = root.join("worktrees").join("feature api é");
        assert_eq!(
            check_destination(&wanted, &protected(Path::new("/nowhere"))),
            Ok(wanted.clone())
        );
        std::fs::create_dir_all(&wanted).unwrap();
        assert_eq!(
            check_destination(&wanted, &protected(Path::new("/nowhere"))),
            Ok(wanted.clone())
        );
        std::fs::write(wanted.join("keep.txt"), "mine").unwrap();
        assert!(matches!(
            check_destination(&wanted, &protected(Path::new("/nowhere"))),
            Err(DestinationError::NotEmpty(_))
        ));
        assert!(matches!(
            check_destination(&wanted.join("keep.txt"), &protected(Path::new("/nowhere"))),
            Err(DestinationError::IsFile(_))
        ));
    }

    #[test]
    fn relative_ambiguous_and_protected_destinations_are_refused() {
        let temp = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(temp.path()).unwrap();
        let none = protected(Path::new("/nowhere"));
        assert_eq!(
            check_destination(Path::new("relative/dir"), &none),
            Err(DestinationError::NotAbsolute)
        );
        assert_eq!(
            check_destination(&root.join("a").join("..").join("b"), &none),
            Err(DestinationError::RelativeComponents)
        );
        assert_eq!(
            check_destination(&root.join("line\nbreak"), &none),
            Err(DestinationError::InvalidCharacters)
        );
        assert!(matches!(
            check_destination(&root.join("repo").join(".git").join("x"), &none),
            Err(DestinationError::GitDirectory(_))
        ));
        let data = root.join("data");
        let guarded = Protected {
            data_dir: Some(data.clone()),
            install_dir: Some(root.join("bin")),
            git_dirs: vec![root.join("bare.git")],
            worktrees: vec![root.join("main")],
            home_dir: Some(root.join("home")),
        };
        assert!(matches!(
            check_destination(&data.join("tree"), &guarded),
            Err(DestinationError::DataDirectory(_))
        ));
        assert!(matches!(
            check_destination(&root.join("bin").join("tree"), &guarded),
            Err(DestinationError::InstallDirectory(_))
        ));
        assert!(matches!(
            check_destination(&root.join("bare.git").join("tree"), &guarded),
            Err(DestinationError::GitDirectory(_))
        ));
        assert!(matches!(
            check_destination(&root.join("main"), &guarded),
            Err(DestinationError::ExistingWorktree(_))
        ));
        assert!(matches!(
            check_destination(&root.join("home"), &guarded),
            Err(DestinationError::SystemDirectory(_))
        ));
        let filesystem_root = root.ancestors().last().unwrap().to_path_buf();
        assert!(matches!(
            check_destination(&filesystem_root, &none),
            Err(DestinationError::SystemDirectory(_) | DestinationError::NotEmpty(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn folders_the_user_cannot_write_to_are_refused() {
        use std::os::unix::fs::PermissionsExt;
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(temp.path()).unwrap();
        let locked = root.join("locked");
        std::fs::create_dir(&locked).unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o555)).unwrap();
        let none = protected(Path::new("/nowhere"));
        let refused = check_destination(&locked.join("a").join("tree"), &none);
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(refused, Err(DestinationError::NotWritable(locked.clone())));
        assert!(check_destination(&locked.join("tree"), &none).is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn folders_the_user_cannot_write_to_are_refused() {
        let temp = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(temp.path()).unwrap();
        let locked = root.join("locked");
        std::fs::create_dir(&locked).unwrap();
        let icacls = |args: &[&str]| {
            let status = std::process::Command::new("icacls")
                .arg(&locked)
                .args(args)
                .stdout(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success(), "icacls {args:?}");
        };
        // Everyone (S-1-1-0) may not add files or folders in it.
        icacls(&["/deny", "*S-1-1-0:(WD,AD)"]);
        // What the file system answers this account: an administrator
        // without UAC, as on hosted runners, may be let through anyway.
        let direct = std::fs::create_dir(locked.join("direct"));
        if direct.is_ok() {
            let _ = std::fs::remove_dir(locked.join("direct"));
        }
        let none = protected(Path::new("C:\\nowhere"));
        let refused = check_destination(&locked.join("a").join("tree"), &none);
        let inside = std::fs::read_dir(&locked).map(|entries| entries.count());
        icacls(&["/remove:d", "*S-1-1-0"]);
        match &direct {
            Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
                assert_eq!(refused, Err(DestinationError::NotWritable(locked.clone())));
            }
            Ok(()) => {
                // The folder is writable for this account, so Git could
                // create the working tree: the check must not refuse it.
                eprintln!(
                    "this account is not stopped by the deny entry; checking only that the check agrees"
                );
                assert!(refused.is_ok(), "{refused:?}");
            }
            Err(error) => panic!(
                "creating a folder where Everyone is denied failed with {:?} ({error}), which the check counts as writable",
                error.kind()
            ),
        }
        assert_eq!(inside.unwrap(), 0, "the check leaves nothing behind");
        assert!(check_destination(&locked.join("tree"), &none).is_ok());
        assert_eq!(std::fs::read_dir(&locked).unwrap().count(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn links_are_resolved_before_the_checks() {
        let temp = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(temp.path()).unwrap();
        let data = root.join("data");
        std::fs::create_dir(&data).unwrap();
        std::os::unix::fs::symlink(&data, root.join("alias")).unwrap();
        let guarded = Protected {
            data_dir: Some(data.clone()),
            ..Protected::default()
        };
        assert!(matches!(
            check_destination(&root.join("alias").join("tree"), &guarded),
            Err(DestinationError::DataDirectory(path)) if path == data.join("tree")
        ));
        assert!(same_directory(&data, &root.join("alias")));
        assert!(!same_directory(&data, &root));
        assert!(check_destination(Path::new("/usr/local/tree"), &Protected::default()).is_err());
    }
}
