//! What the data folder holds, and the maintenance operations run from the command line while Agent
//! Bridge is stopped. Nothing here touches a project's repository, a working tree, an agent's own
//! configuration, or a file it was not asked about.

use std::path::{Path, PathBuf};

use bridge_storage::maintenance::{DatabaseFile, Facts};
use serde::Serialize;

use crate::discovery::{self, InstanceLock};
use crate::paths::Paths;

#[derive(Debug, Clone, Serialize)]
pub struct DataReport {
    pub root: String,
    pub running: bool,
    pub database: Option<DatabaseReport>,
    pub backups: Vec<Backup>,
    pub logs: Files,
    pub adapters: Vec<AdapterFolder>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DatabaseReport {
    pub path: String,
    pub bytes: u64,
    pub log_bytes: u64,
    pub schema_version: Option<i64>,
    pub free_bytes: Option<u64>,
}

/// A copy of the database made before a migration (`agent-bridge.db.schema-<version>.<time>.backup`).
#[derive(Debug, Clone, Serialize)]
pub struct Backup {
    pub name: String,
    pub bytes: u64,
    pub schema_version: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Copy, Default, Serialize)]
pub struct Files {
    pub count: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct AdapterFolder {
    pub id: String,
    pub files: Files,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Compacted {
    pub bytes_before: u64,
    pub bytes_after: u64,
    pub free_bytes_before: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum MaintenanceError {
    #[error("Agent Bridge is running. Stop it with `agent-bridge stop`, then try again.")]
    Running,
    #[error("there is no database in {0}")]
    NoDatabase(String),
    #[error(
        "{0} is not a database backup of this data folder; run `agent-bridge data info` to list them"
    )]
    NotABackup(String),
    #[error(transparent)]
    Storage(#[from] bridge_storage::StorageError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub async fn report(paths: &Paths) -> Result<DataReport, MaintenanceError> {
    let root = paths.root();
    let running = discovery::is_running(&paths.lock())?;
    let database = paths.database();
    let database = if database.is_file() {
        let facts = match DatabaseFile::open(&database, true).await {
            Ok(file) => {
                let facts = file.facts().await.ok();
                file.close().await;
                facts
            }
            Err(_) => None,
        };
        Some(DatabaseReport {
            path: database.to_string_lossy().into_owned(),
            bytes: size(&database),
            log_bytes: size(&wal(&database)),
            schema_version: facts.map(|facts| facts.schema_version),
            free_bytes: facts.as_ref().map(Facts::free_bytes),
        })
    } else {
        None
    };
    let mut adapters = Vec::new();
    if let Ok(entries) = std::fs::read_dir(root.join("adapters")) {
        for entry in entries.flatten() {
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                adapters.push(AdapterFolder {
                    id: entry.file_name().to_string_lossy().into_owned(),
                    files: tally(&entry.path()),
                });
            }
        }
    }
    adapters.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(DataReport {
        root: root.to_string_lossy().into_owned(),
        running,
        database,
        backups: backups(paths)?,
        logs: tally(&paths.logs()),
        adapters,
    })
}

/// Compacts the database. It holds the instance lock throughout, so Agent Bridge cannot start
/// while the file is rewritten.
pub async fn compact(paths: &Paths) -> Result<Compacted, MaintenanceError> {
    let Some(_lock) = InstanceLock::acquire(&paths.lock())? else {
        return Err(MaintenanceError::Running);
    };
    let database = paths.database();
    if !database.is_file() {
        return Err(MaintenanceError::NoDatabase(
            paths.root().to_string_lossy().into_owned(),
        ));
    }
    let bytes_before = size(&database) + size(&wal(&database));
    let file = DatabaseFile::open(&database, false).await?;
    let free_bytes_before = file.facts().await.map(|facts| facts.free_bytes());
    let compacted = file.compact().await;
    file.close().await;
    compacted?;
    tracing::info!("compacted the database");
    Ok(Compacted {
        bytes_before,
        bytes_after: size(&database) + size(&wal(&database)),
        free_bytes_before: free_bytes_before?,
    })
}

/// Deletes one database backup, named as `agent-bridge data info` lists it, and nothing else.
pub fn remove_backup(paths: &Paths, name: &str) -> Result<u64, MaintenanceError> {
    let backup = backups(paths)?
        .into_iter()
        .find(|backup| backup.name == name)
        .ok_or_else(|| MaintenanceError::NotABackup(name.to_owned()))?;
    std::fs::remove_file(paths.root().join(&backup.name))?;
    Ok(backup.bytes)
}

pub fn backups(paths: &Paths) -> Result<Vec<Backup>, MaintenanceError> {
    let database = paths.database();
    let Some(base) = database
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
    else {
        return Ok(Vec::new());
    };
    let mut found = Vec::new();
    let entries = match std::fs::read_dir(paths.root()) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(found),
        Err(error) => return Err(error.into()),
    };
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if let Some((schema_version, created_at)) = backup_name(&base, &name) {
            found.push(Backup {
                bytes: size(&entry.path()),
                name,
                schema_version,
                created_at,
            });
        }
    }
    found.sort_by_key(|backup| backup.created_at);
    Ok(found)
}

/// `<database>.schema-<version>.<milliseconds>.backup`, as the migration writes it.
fn backup_name(base: &str, name: &str) -> Option<(i64, i64)> {
    let rest = name.strip_prefix(base)?.strip_prefix(".schema-")?;
    let rest = rest.strip_suffix(".backup")?;
    let (version, stamp) = rest.split_once('.')?;
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    if !digits(version) || !digits(stamp) {
        return None;
    }
    Some((version.parse().ok()?, stamp.parse().ok()?))
}

fn wal(database: &Path) -> PathBuf {
    let mut name = database.as_os_str().to_owned();
    name.push("-wal");
    PathBuf::from(name)
}

fn size(path: &Path) -> u64 {
    std::fs::metadata(path).map_or(0, |metadata| metadata.len())
}

fn tally(folder: &Path) -> Files {
    let mut files = Files::default();
    let mut pending = vec![folder.to_path_buf()];
    while let Some(folder) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                pending.push(entry.path());
            } else if kind.is_file() {
                files.count += 1;
                files.bytes += size(&entry.path());
            }
        }
    }
    files
}

#[cfg(test)]
mod tests {
    use super::backup_name;

    #[test]
    fn only_the_names_a_migration_writes_are_backups() {
        let base = "agent-bridge.db";
        assert_eq!(
            backup_name(base, "agent-bridge.db.schema-4.1765000000000.backup"),
            Some((4, 1_765_000_000_000))
        );
        for other in [
            "agent-bridge.db",
            "agent-bridge.db-wal",
            "agent-bridge.db.schema-4.backup",
            "agent-bridge.db.schema-x.1.backup",
            "agent-bridge.db.schema-4.1.backup.txt",
            "other.db.schema-4.1.backup",
            "agent-bridge.db.schema-4.1.2.backup",
            "agent-bridge.db.schema-.1.backup",
        ] {
            assert_eq!(backup_name(base, other), None, "{other}");
        }
    }
}
