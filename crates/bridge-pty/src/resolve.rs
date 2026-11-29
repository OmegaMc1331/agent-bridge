use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProgramKind {
    Native,
    BatchScript,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedProgram {
    pub path: PathBuf,
    pub kind: ProgramKind,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ResolveError {
    #[error("the command is empty")]
    Empty,
    #[error("`{0}` was not found in PATH")]
    NotFound(String),
    #[error("{} does not exist", .0.display())]
    MissingFile(PathBuf),
    #[error("{} is a directory", .0.display())]
    IsDirectory(PathBuf),
    #[error("{} is not executable", .0.display())]
    NotExecutable(PathBuf),
    #[error("{} cannot be started directly; use an .exe, .com, .cmd or .bat file", .0.display())]
    UnsupportedFileType(PathBuf),
}

pub fn resolve_program(
    command: &str,
    cwd: &Path,
    search_path: Option<&OsStr>,
) -> Result<ResolvedProgram, ResolveError> {
    let command = command.trim();
    if command.is_empty() {
        return Err(ResolveError::Empty);
    }
    if is_path_like(command) {
        let path = Path::new(command);
        let path = if path.is_absolute() {
            path.to_path_buf()
        } else {
            cwd.join(path)
        };
        return resolve_explicit_path(&path);
    }
    let search_path = search_path.unwrap_or_default();
    std::env::split_paths(search_path)
        .filter(|dir| !dir.as_os_str().is_empty() && dir.is_absolute())
        .find_map(|dir| find_in_directory(&dir, command))
        .ok_or_else(|| ResolveError::NotFound(command.to_owned()))
}

fn is_path_like(command: &str) -> bool {
    let separators: &[char] = if cfg!(windows) { &['/', '\\'] } else { &['/'] };
    command.contains(separators) || Path::new(command).is_absolute()
}

fn resolve_explicit_path(path: &Path) -> Result<ResolvedProgram, ResolveError> {
    if path.is_dir() {
        return Err(ResolveError::IsDirectory(path.to_path_buf()));
    }
    if is_file(path) {
        return classify(path);
    }
    if cfg!(windows)
        && path.extension().is_none()
        && let Some(found) = windows_candidates(path).into_iter().find(|p| is_file(p))
    {
        return classify(&found);
    }
    Err(ResolveError::MissingFile(path.to_path_buf()))
}

fn find_in_directory(dir: &Path, name: &str) -> Option<ResolvedProgram> {
    let base = dir.join(name);
    if cfg!(windows) {
        let candidates = if windows_kind(&base).is_some() {
            vec![base]
        } else {
            windows_candidates(&base)
        };
        candidates
            .into_iter()
            .find(|p| is_file(p))
            .and_then(|p| classify(&p).ok())
    } else if is_file(&base) {
        classify(&base).ok()
    } else {
        None
    }
}

const WINDOWS_EXTENSIONS: [&str; 4] = ["exe", "com", "cmd", "bat"];

fn windows_candidates(base: &Path) -> Vec<PathBuf> {
    let order = windows_extension_order();
    order
        .iter()
        .map(|ext| {
            let mut name = base.as_os_str().to_owned();
            name.push(".");
            name.push(ext);
            PathBuf::from(name)
        })
        .collect()
}

fn windows_extension_order() -> Vec<String> {
    let from_env: Vec<String> = std::env::var("PATHEXT")
        .unwrap_or_default()
        .split(';')
        .map(|ext| ext.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|ext| WINDOWS_EXTENSIONS.contains(&ext.as_str()))
        .collect();
    if from_env.is_empty() {
        WINDOWS_EXTENSIONS.iter().map(|e| (*e).to_owned()).collect()
    } else {
        from_env
    }
}

fn windows_kind(path: &Path) -> Option<ProgramKind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "exe" | "com" => Some(ProgramKind::Native),
        "cmd" | "bat" => Some(ProgramKind::BatchScript),
        _ => None,
    }
}

fn is_file(path: &Path) -> bool {
    match fs::metadata(path) {
        Ok(meta) => meta.is_file(),
        Err(_) => fs::symlink_metadata(path).is_ok_and(|meta| !meta.is_dir()),
    }
}

fn classify(path: &Path) -> Result<ResolvedProgram, ResolveError> {
    let path: PathBuf = path.components().collect();
    if cfg!(windows) {
        let kind =
            windows_kind(&path).ok_or_else(|| ResolveError::UnsupportedFileType(path.clone()))?;
        return Ok(ResolvedProgram { path, kind });
    }
    if !is_executable(&path) {
        return Err(ResolveError::NotExecutable(path));
    }
    Ok(ResolvedProgram {
        path,
        kind: ProgramKind::Native,
    })
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_executable(_path: &Path) -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    fn make_executable(path: &Path) {
        fs::write(path, b"#!/bin/sh\nexit 0\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    fn path_of(dirs: &[&Path]) -> OsString {
        std::env::join_paths(dirs).unwrap()
    }

    #[test]
    fn rejects_empty_command() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            resolve_program("   ", dir.path(), None),
            Err(ResolveError::Empty)
        );
    }

    #[test]
    fn reports_missing_command() {
        let dir = tempfile::tempdir().unwrap();
        let search = path_of(&[dir.path()]);
        assert_eq!(
            resolve_program("definitely-missing-agent", dir.path(), Some(&search)),
            Err(ResolveError::NotFound("definitely-missing-agent".into()))
        );
    }

    #[test]
    fn never_resolves_bare_names_from_the_working_directory() {
        let project = tempfile::tempdir().unwrap();
        let bin = tempfile::tempdir().unwrap();
        let name = if cfg!(windows) { "agent.exe" } else { "agent" };
        make_executable(&project.path().join(name));
        let search = path_of(&[bin.path()]);
        assert!(matches!(
            resolve_program("agent", project.path(), Some(&search)),
            Err(ResolveError::NotFound(_))
        ));
    }

    #[test]
    fn finds_program_in_search_path_with_spaces_and_unicode() {
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("tools dir é");
        fs::create_dir_all(&bin).unwrap();
        let name = if cfg!(windows) { "agent.exe" } else { "agent" };
        make_executable(&bin.join(name));
        let search = path_of(&[bin.as_path()]);
        let resolved = resolve_program("agent", root.path(), Some(&search)).unwrap();
        assert_eq!(resolved.path, bin.join(name));
        assert_eq!(resolved.kind, ProgramKind::Native);
    }

    #[test]
    fn resolves_relative_paths_against_the_working_directory() {
        let project = tempfile::tempdir().unwrap();
        fs::create_dir_all(project.path().join("bin")).unwrap();
        let name = if cfg!(windows) { "tool.exe" } else { "tool" };
        make_executable(&project.path().join("bin").join(name));
        let resolved = resolve_program(&format!("./bin/{name}"), project.path(), None).unwrap();
        assert_eq!(resolved.path, project.path().join("bin").join(name));
    }

    #[test]
    fn rejects_directories() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("folder");
        fs::create_dir_all(&target).unwrap();
        assert_eq!(
            resolve_program(target.to_str().unwrap(), dir.path(), None),
            Err(ResolveError::IsDirectory(target))
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_non_executable_files() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("plain");
        fs::write(&target, b"data").unwrap();
        assert_eq!(
            resolve_program(target.to_str().unwrap(), dir.path(), None),
            Err(ResolveError::NotExecutable(target))
        );
    }

    #[cfg(windows)]
    #[test]
    fn prefers_launchers_over_extensionless_npm_scripts() {
        let bin = tempfile::tempdir().unwrap();
        fs::write(bin.path().join("codex"), b"#!/bin/sh\n").unwrap();
        fs::write(bin.path().join("codex.cmd"), b"@echo off\r\n").unwrap();
        let search = path_of(&[bin.path()]);
        let resolved = resolve_program("codex", bin.path(), Some(&search)).unwrap();
        assert_eq!(resolved.path, bin.path().join("codex.cmd"));
        assert_eq!(resolved.kind, ProgramKind::BatchScript);
    }

    #[cfg(windows)]
    #[test]
    fn rejects_scripts_windows_cannot_start_directly() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("agent.ps1");
        fs::write(&script, b"Write-Host hi").unwrap();
        assert_eq!(
            resolve_program(script.to_str().unwrap(), dir.path(), None),
            Err(ResolveError::UnsupportedFileType(script))
        );
    }

    #[cfg(windows)]
    #[test]
    fn explicit_path_without_extension_finds_executable() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("agent.exe"), b"MZ").unwrap();
        let resolved =
            resolve_program(dir.path().join("agent").to_str().unwrap(), dir.path(), None).unwrap();
        assert_eq!(resolved.path, dir.path().join("agent.exe"));
    }
}
