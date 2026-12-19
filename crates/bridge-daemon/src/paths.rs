use std::io;
use std::path::{Path, PathBuf};

pub const HOME_ENV: &str = "AGENT_BRIDGE_HOME";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paths {
    root: PathBuf,
}

impl Paths {
    pub fn resolve() -> anyhow::Result<Self> {
        if let Some(home) = std::env::var_os(HOME_ENV).filter(|value| !value.is_empty()) {
            return Ok(Self::at(PathBuf::from(home)));
        }
        let base = directories::BaseDirs::new()
            .ok_or_else(|| anyhow::anyhow!("could not determine the user's data directory"))?;
        let name = if cfg!(any(windows, target_os = "macos")) {
            "AgentBridge"
        } else {
            "agent-bridge"
        };
        Ok(Self::at(base.data_local_dir().join(name)))
    }

    pub fn at(root: PathBuf) -> Self {
        Self { root }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn database(&self) -> PathBuf {
        self.root.join("agent-bridge.db")
    }

    /// Revocations the database does not hold yet ([`crate::integrations::revocations`]).
    pub fn revocations(&self) -> PathBuf {
        self.root.join("revocations.pending")
    }

    pub fn discovery(&self) -> PathBuf {
        self.root.join("daemon.json")
    }

    pub fn lock(&self) -> PathBuf {
        self.root.join("daemon.lock")
    }

    pub fn logs(&self) -> PathBuf {
        self.root.join("logs")
    }

    pub fn ensure(&self) -> io::Result<()> {
        std::fs::create_dir_all(self.logs())?;
        restrict_directory(&self.root)?;
        restrict_directory(&self.logs())
    }
}

#[cfg(unix)]
fn restrict_directory(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
}

#[cfg(not(unix))]
fn restrict_directory(_path: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(unix)]
pub(crate) fn restrict_file(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
}

#[cfg(not(unix))]
pub(crate) fn restrict_file(_path: &Path) -> io::Result<()> {
    Ok(())
}
