use std::fs::{File, OpenOptions, TryLockError};
use std::io::{self, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::paths::restrict_file;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DaemonInfo {
    pub pid: u32,
    pub port: u16,
    pub version: String,
    pub instance: String,
    pub started_at: i64,
    pub token: String,
}

impl DaemonInfo {
    pub fn url(&self) -> String {
        format!("http://localhost:{}", self.port)
    }

    pub fn api_base(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
}

#[derive(Debug)]
pub struct InstanceLock {
    _file: File,
}

impl InstanceLock {
    pub fn acquire(path: &Path) -> io::Result<Option<Self>> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)?;
        match file.try_lock() {
            Ok(()) => Ok(Some(Self { _file: file })),
            Err(TryLockError::WouldBlock) => Ok(None),
            Err(TryLockError::Error(error)) => Err(error),
        }
    }
}

pub fn is_running(lock_path: &Path) -> io::Result<bool> {
    let file = match OpenOptions::new().read(true).write(true).open(lock_path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    match file.try_lock() {
        Ok(()) => Ok(false),
        Err(TryLockError::WouldBlock) => Ok(true),
        Err(TryLockError::Error(error)) => Err(error),
    }
}

pub fn read_info(path: &Path) -> io::Result<Option<DaemonInfo>> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).ok()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub fn write_info(path: &Path, info: &DaemonInfo) -> io::Result<()> {
    let json = serde_json::to_vec_pretty(info).map_err(io::Error::other)?;
    let temporary = path.with_extension("json.tmp");
    {
        let mut file = File::create(&temporary)?;
        restrict_file(&temporary)?;
        file.write_all(&json)?;
        file.sync_all()?;
    }
    if std::fs::rename(&temporary, path).is_err() {
        std::fs::write(path, &json)?;
        restrict_file(path)?;
        let _ = std::fs::remove_file(&temporary);
    }
    Ok(())
}

pub fn remove_info(path: &Path, instance: &str) {
    if let Ok(Some(info)) = read_info(path)
        && info.instance == instance
    {
        let _ = std::fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_lock_is_exclusive_and_released_on_drop() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("daemon.lock");
        assert!(!is_running(&path).unwrap());
        let lock = InstanceLock::acquire(&path).unwrap().expect("first lock");
        assert!(InstanceLock::acquire(&path).unwrap().is_none());
        assert!(is_running(&path).unwrap());
        drop(lock);
        assert!(!is_running(&path).unwrap());
        assert!(InstanceLock::acquire(&path).unwrap().is_some());
    }

    #[test]
    fn info_is_only_removed_by_its_owner() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("daemon.json");
        let info = DaemonInfo {
            pid: 1,
            port: 7432,
            version: "0.1.0".into(),
            instance: "a".into(),
            started_at: 0,
            token: "t".into(),
        };
        write_info(&path, &info).unwrap();
        assert_eq!(read_info(&path).unwrap(), Some(info));
        remove_info(&path, "b");
        assert!(path.exists());
        remove_info(&path, "a");
        assert!(!path.exists());
        std::fs::write(&path, b"{not json").unwrap();
        assert_eq!(read_info(&path).unwrap(), None);
    }
}
