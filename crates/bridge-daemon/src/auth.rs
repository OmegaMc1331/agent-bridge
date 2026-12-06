use std::collections::HashMap;
use std::time::{Duration, Instant};

use bridge_core::model::now_ms;
use bridge_storage::{Database, StorageError};
use parking_lot::Mutex;
use sha2::{Digest, Sha256};

const TOKEN_BYTES: usize = 32;
const LAUNCH_CODE_TTL: Duration = Duration::from_secs(120);
const MAX_LAUNCH_CODES: usize = 32;
const BROWSER_SESSION_TTL_MS: i64 = 30 * 24 * 60 * 60 * 1000;
const EXTEND_AFTER_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Principal {
    Cli,
    Browser(String),
}

#[derive(Debug)]
pub struct Auth {
    cli_token: String,
    launch_codes: Mutex<HashMap<String, Instant>>,
    browser_sessions: Mutex<HashMap<String, i64>>,
    database: Database,
}

impl Auth {
    pub async fn load(database: Database) -> anyhow::Result<Self> {
        let sessions = database.browser_sessions(now_ms()).await?;
        Ok(Self {
            cli_token: random_token()?,
            launch_codes: Mutex::new(HashMap::new()),
            browser_sessions: Mutex::new(sessions.into_iter().collect()),
            database,
        })
    }

    pub fn cli_token(&self) -> &str {
        &self.cli_token
    }

    pub fn issue_launch_code(&self) -> std::io::Result<String> {
        let code = random_token()?;
        let now = Instant::now();
        let mut codes = self.launch_codes.lock();
        codes.retain(|_, expires| *expires > now);
        if codes.len() >= MAX_LAUNCH_CODES
            && let Some(oldest) = codes
                .iter()
                .min_by_key(|(_, expires)| **expires)
                .map(|(code, _)| code.clone())
        {
            codes.remove(&oldest);
        }
        codes.insert(code.clone(), now + LAUNCH_CODE_TTL);
        Ok(code)
    }

    pub async fn exchange(&self, code: &str) -> Result<Option<String>, AuthError> {
        let valid = self
            .launch_codes
            .lock()
            .remove(code)
            .is_some_and(|expires| expires > Instant::now());
        if !valid {
            return Ok(None);
        }
        let token = random_token().map_err(AuthError::Random)?;
        let hash = digest(&token);
        let now = now_ms();
        let expires = now + BROWSER_SESSION_TTL_MS;
        self.database
            .insert_browser_session(&hash, now, expires)
            .await?;
        self.browser_sessions.lock().insert(hash, expires);
        Ok(Some(token))
    }

    pub async fn authorize(&self, token: &str) -> Option<Principal> {
        if constant_time_eq(token.as_bytes(), self.cli_token.as_bytes()) {
            return Some(Principal::Cli);
        }
        if token.len() != TOKEN_BYTES * 2 {
            return None;
        }
        let hash = digest(token);
        let now = now_ms();
        let extend = {
            let mut sessions = self.browser_sessions.lock();
            let expires = *sessions.get(&hash)?;
            if expires <= now {
                sessions.remove(&hash);
                return None;
            }
            let renewed = now + BROWSER_SESSION_TTL_MS;
            if renewed - expires >= EXTEND_AFTER_MS {
                sessions.insert(hash.clone(), renewed);
                Some(renewed)
            } else {
                None
            }
        };
        if let Some(renewed) = extend
            && let Err(error) = self.database.extend_browser_session(&hash, renewed).await
        {
            tracing::warn!(%error, "could not extend browser session");
        }
        Some(Principal::Browser(hash))
    }

    pub async fn revoke(&self, principal: &Principal) -> Result<(), StorageError> {
        if let Principal::Browser(hash) = principal {
            self.browser_sessions.lock().remove(hash);
            self.database.delete_browser_session(hash).await?;
        }
        Ok(())
    }
}

#[derive(Debug, thiserror::Error)]
pub enum AuthError {
    #[error("could not generate a token: {0}")]
    Random(std::io::Error),
    #[error(transparent)]
    Storage(#[from] StorageError),
}

pub fn random_token() -> std::io::Result<String> {
    let mut bytes = [0u8; TOKEN_BYTES];
    getrandom::fill(&mut bytes).map_err(|error| std::io::Error::other(error.to_string()))?;
    Ok(hex(&bytes))
}

pub(crate) fn digest(token: &str) -> String {
    hex(&Sha256::digest(token.as_bytes()))
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut out, byte| {
            let _ = write!(out, "{byte:02x}");
            out
        })
}

pub(crate) fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    left.len() == right.len()
        && left
            .iter()
            .zip(right)
            .fold(0u8, |diff, (a, b)| diff | (a ^ b))
            == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn auth() -> (Auth, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let database = Database::open(&dir.path().join("db.sqlite")).await.unwrap();
        (Auth::load(database).await.unwrap(), dir)
    }

    #[test]
    fn tokens_are_random_hex() {
        let first = random_token().unwrap();
        let second = random_token().unwrap();
        assert_eq!(first.len(), 64);
        assert!(first.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(first, second);
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"ab"));
    }

    #[tokio::test]
    async fn launch_codes_are_single_use() {
        let (auth, _dir) = auth().await;
        let code = auth.issue_launch_code().unwrap();
        let token = auth.exchange(&code).await.unwrap().expect("token");
        assert!(auth.exchange(&code).await.unwrap().is_none());
        assert!(matches!(
            auth.authorize(&token).await,
            Some(Principal::Browser(_))
        ));
        assert_eq!(auth.authorize(auth.cli_token()).await, Some(Principal::Cli));
        assert_eq!(auth.authorize(&random_token().unwrap()).await, None);
        assert_eq!(auth.authorize("").await, None);
    }

    #[tokio::test]
    async fn browser_sessions_survive_a_restart_until_revoked() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("db.sqlite");
        let database = Database::open(&path).await.unwrap();
        let auth = Auth::load(database.clone()).await.unwrap();
        let code = auth.issue_launch_code().unwrap();
        let token = auth.exchange(&code).await.unwrap().unwrap();
        let restarted = Auth::load(database).await.unwrap();
        assert_ne!(restarted.cli_token(), auth.cli_token());
        let principal = restarted.authorize(&token).await.expect("still valid");
        restarted.revoke(&principal).await.unwrap();
        assert_eq!(restarted.authorize(&token).await, None);
    }
}
