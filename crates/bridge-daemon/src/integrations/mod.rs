mod access;
pub mod adapters;
mod admin;
mod api;
mod contract;
mod launch;
pub mod limits;
mod profiles;
mod registry;
mod stream;

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use axum::http::StatusCode;
use bridge_core::model::now_ms;
use bridge_storage::{Database, TokenRecord};
use parking_lot::{Mutex, RwLock};
use tokio::sync::watch;

pub use access::{Access, Resources, Scope};
pub use adapters::Credential;
pub use admin::*;
pub use api::{MAX_INGEST_BYTES, router};
pub use launch::prepare;
pub use limits::Limits;
pub use registry::Registry;

use crate::auth::{constant_time_eq, digest, hex};
use crate::error::ApiError;

pub const API_VERSION: &str = "1.1";
pub const ADAPTER_PROTOCOL_VERSION: &str = "1.0";
pub const INTEGRATION_TOKEN: &str = "abt";
pub const ADAPTER_TOKEN: &str = "aba";
const ID_BYTES: usize = 8;
const SECRET_BYTES: usize = 32;
const MAX_TOKENS: usize = 200;
pub const REQUEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
pub const MAX_TOKEN_NAME_CHARS: usize = 80;

/// A token as handed out once: `<kind>_<id>_<secret>`. Only the digest of the
/// secret is kept.
pub struct Issued {
    pub id: String,
    pub token: String,
    pub secret_hash: String,
}

pub fn issue(kind: &str) -> std::io::Result<Issued> {
    let mut id = [0u8; ID_BYTES];
    let mut secret = [0u8; SECRET_BYTES];
    getrandom::fill(&mut id).map_err(|error| std::io::Error::other(error.to_string()))?;
    getrandom::fill(&mut secret).map_err(|error| std::io::Error::other(error.to_string()))?;
    let id = hex(&id);
    let secret = hex(&secret);
    Ok(Issued {
        token: format!("{kind}_{id}_{secret}"),
        secret_hash: digest(&secret),
        id,
    })
}

pub fn parse(token: &str) -> Option<(&str, &str, &str)> {
    let mut parts = token.splitn(3, '_');
    let kind = parts.next()?;
    let id = parts.next()?;
    let secret = parts.next()?;
    let hex_of = |text: &str, bytes: usize| {
        text.len() == bytes * 2
            && text
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    };
    (hex_of(id, ID_BYTES) && hex_of(secret, SECRET_BYTES)).then_some((kind, id, secret))
}

pub fn secret_matches(secret: &str, hash: &str) -> bool {
    constant_time_eq(digest(secret).as_bytes(), hash.as_bytes())
}

pub struct TokenState {
    pub id: String,
    pub name: String,
    secret_hash: String,
    pub access: Access,
    pub expires_at: Option<i64>,
    revoked: AtomicBool,
}

impl TokenState {
    fn from_record(record: &TokenRecord) -> Option<Self> {
        let scopes: Option<Vec<Scope>> = record
            .scopes
            .iter()
            .map(|scope| Scope::parse(scope))
            .collect();
        let resources: Resources = serde_json::from_value(record.resources.clone()).ok()?;
        Some(Self {
            id: record.id.clone(),
            name: record.name.clone(),
            secret_hash: record.secret_hash.clone(),
            access: Access::new(scopes?, resources),
            expires_at: record.expires_at,
            revoked: AtomicBool::new(record.revoked_at.is_some()),
        })
    }

    pub fn active(&self, now: i64) -> bool {
        self.lapse(now).is_none()
    }

    fn lapse(&self, now: i64) -> Option<Lapse> {
        if self.revoked.load(Ordering::Relaxed) {
            Some(Lapse::Revoked)
        } else if self.expires_at.is_some_and(|expires| expires <= now) {
            Some(Lapse::Expired)
        } else {
            None
        }
    }
}

/// Why a caller may no longer use a request it opened earlier.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lapse {
    Revoked,
    Expired,
    RunEnded,
}

/// Who sent a request to the integration API.
#[derive(Clone)]
pub enum Caller {
    /// The command line, with the token of the daemon's discovery file.
    Owner,
    Integration(Arc<TokenState>),
    Adapter(Arc<Credential>),
}

impl Caller {
    pub fn access(&self) -> Access {
        match self {
            Self::Owner => Access::owner(),
            Self::Integration(token) => token.access.clone(),
            Self::Adapter(_) => Access::new([Scope::AgentEventsWrite], Resources::All {}),
        }
    }

    pub fn key(&self) -> String {
        match self {
            Self::Owner => "owner".to_owned(),
            Self::Integration(token) => format!("token:{}", token.id),
            Self::Adapter(credential) => format!("adapter:{}", credential.id),
        }
    }

    /// Why the caller may no longer use a request it opened earlier, such as
    /// the event stream: a revoked or expired token, or the credential of a
    /// run that ended, may not.
    pub fn lapse(&self) -> Option<Lapse> {
        match self {
            Self::Owner => None,
            Self::Integration(token) => token.lapse(now_ms()),
            Self::Adapter(credential) => (!credential.active()).then_some(Lapse::RunEnded),
        }
    }

    pub fn expires_at(&self) -> Option<i64> {
        match self {
            Self::Integration(token) => token.expires_at,
            Self::Owner | Self::Adapter(_) => None,
        }
    }
}

fn unauthorized(code: &'static str, message: &str) -> ApiError {
    ApiError::new(StatusCode::UNAUTHORIZED, code, message)
}

pub struct Integrations {
    tokens: RwLock<HashMap<String, Arc<TokenState>>>,
    used: Mutex<HashMap<String, i64>>,
    revocations: watch::Sender<u64>,
    pub adapters: adapters::Credentials,
    pub limits: Limits,
    pub registry: Registry,
}

impl Integrations {
    pub async fn load(database: &Database) -> anyhow::Result<Self> {
        let mut tokens = HashMap::new();
        for record in database.list_tokens().await? {
            match TokenState::from_record(&record) {
                Some(state) => {
                    tokens.insert(record.id.clone(), Arc::new(state));
                }
                None => {
                    tracing::warn!(token = %record.id, "an integration token has scopes this version does not know; it is refused")
                }
            }
        }
        Ok(Self {
            tokens: RwLock::new(tokens),
            used: Mutex::new(HashMap::new()),
            revocations: watch::Sender::new(0),
            adapters: adapters::Credentials::default(),
            limits: Limits::default(),
            registry: Registry::load(database).await?,
        })
    }

    pub fn authenticate(&self, token: &str) -> Result<Caller, ApiError> {
        let invalid = || unauthorized("invalid_token", "the token is not valid");
        let (kind, id, secret) = parse(token).ok_or_else(invalid)?;
        match kind {
            INTEGRATION_TOKEN => {
                let state = self.tokens.read().get(id).cloned().ok_or_else(invalid)?;
                if !secret_matches(secret, &state.secret_hash) {
                    return Err(invalid());
                }
                if state.revoked.load(Ordering::Relaxed) {
                    return Err(unauthorized("token_revoked", "this token was revoked"));
                }
                if !state.active(now_ms()) {
                    return Err(unauthorized("token_expired", "this token has expired"));
                }
                self.used.lock().insert(state.id.clone(), now_ms());
                Ok(Caller::Integration(state))
            }
            ADAPTER_TOKEN => {
                let credential = self.adapters.find(id, secret).ok_or_else(|| {
                    unauthorized(
                        "credential_expired",
                        "this adapter credential belongs to a run that ended or never existed",
                    )
                })?;
                Ok(Caller::Adapter(credential))
            }
            _ => Err(invalid()),
        }
    }

    pub fn revocations(&self) -> watch::Receiver<u64> {
        self.revocations.subscribe()
    }

    fn announce_revocation(&self) {
        self.revocations.send_modify(|count| *count += 1);
    }

    pub async fn create_token(
        &self,
        database: &Database,
        name: String,
        access: &Access,
        expires_at: Option<i64>,
    ) -> Result<(TokenRecord, String), ApiError> {
        if self.tokens.read().len() >= MAX_TOKENS {
            return Err(ApiError::conflict(
                "too_many_tokens",
                format!(
                    "at most {MAX_TOKENS} integration tokens exist at once; delete revoked ones"
                ),
            ));
        }
        let issued = issue(INTEGRATION_TOKEN).map_err(ApiError::internal)?;
        let record = TokenRecord {
            id: issued.id,
            name,
            secret_hash: issued.secret_hash,
            scopes: access
                .scopes()
                .map(|scope| scope.as_str().to_owned())
                .collect(),
            resources: serde_json::to_value(access.resources()).map_err(ApiError::internal)?,
            created_at: now_ms(),
            expires_at,
            last_used_at: None,
            revoked_at: None,
        };
        database.insert_token(&record).await?;
        let state = TokenState::from_record(&record)
            .ok_or_else(|| ApiError::internal("a new token could not be read back"))?;
        self.tokens
            .write()
            .insert(record.id.clone(), Arc::new(state));
        Ok((record, issued.token))
    }

    pub async fn revoke_token(&self, database: &Database, id: &str) -> Result<bool, ApiError> {
        let Some(state) = self.tokens.read().get(id).cloned() else {
            return Err(ApiError::not_found("integration token"));
        };
        let revoked = !state.revoked.swap(true, Ordering::Relaxed);
        database.revoke_token(id, now_ms()).await?;
        self.announce_revocation();
        Ok(revoked)
    }

    pub async fn delete_token(&self, database: &Database, id: &str) -> Result<(), ApiError> {
        let state = self.tokens.write().remove(id);
        let Some(state) = state else {
            return Err(ApiError::not_found("integration token"));
        };
        state.revoked.store(true, Ordering::Relaxed);
        self.announce_revocation();
        database.delete_token(id).await?;
        Ok(())
    }

    pub fn last_used(&self, id: &str) -> Option<i64> {
        self.used.lock().get(id).copied()
    }

    /// Writes when tokens were last used, at most once a minute, so a busy
    /// integration does not write to the database on every request.
    /// A write that fails is kept for the next one.
    pub async fn save_use(&self, database: &Database) {
        let uses: Vec<(String, i64)> = self.used.lock().drain().collect();
        if let Err(error) = database.record_token_use(&uses).await {
            tracing::warn!(%error, "could not record when integration tokens were used; trying again later");
            let mut used = self.used.lock();
            for (id, at) in uses {
                let latest = used.entry(id).or_insert(at);
                *latest = (*latest).max(at);
            }
        }
    }
}

pub fn now_plus_days(days: u32) -> i64 {
    now_ms() + i64::from(days) * 24 * 60 * 60 * 1000
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn token_caller(expires_at: Option<i64>) -> (Caller, impl Fn()) {
        let state = Arc::new(TokenState {
            id: "0123456789abcdef".to_owned(),
            name: "test".to_owned(),
            secret_hash: String::new(),
            access: Access::owner(),
            expires_at,
            revoked: AtomicBool::new(false),
        });
        let revoked = Arc::clone(&state);
        (Caller::Integration(state), move || {
            revoked.revoked.store(true, Ordering::Relaxed);
        })
    }

    #[test]
    fn tokens_carry_a_public_id_and_a_256_bit_secret() {
        let first = issue(INTEGRATION_TOKEN).unwrap();
        let second = issue(INTEGRATION_TOKEN).unwrap();
        assert_ne!(first.token, second.token);
        let (kind, id, secret) = parse(&first.token).expect("parsed");
        assert_eq!((kind, id), (INTEGRATION_TOKEN, first.id.as_str()));
        assert_eq!(secret.len(), 64, "32 random bytes");
        assert!(secret_matches(secret, &first.secret_hash));
        assert!(!secret_matches(secret, &second.secret_hash));
        assert!(!first.secret_hash.contains(secret));
        assert!(parse("abt_short_secret").is_none());
        assert!(parse(&first.token.to_uppercase()).is_none());
    }
}
