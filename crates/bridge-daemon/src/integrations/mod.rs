mod access;
pub mod adapters;
mod admin;
mod api;
mod contract;
mod launch;
pub mod limits;
mod profiles;
mod registry;
pub mod revocations;
mod stream;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};

use axum::http::StatusCode;
use bridge_core::model::now_ms;
use bridge_storage::{BACKGROUND_PATIENCE, Database, REQUEST_PATIENCE, TokenRecord};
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

fn hex_of(text: &str, bytes: usize) -> bool {
    text.len() == bytes * 2
        && text
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn parse_id(id: &str) -> bool {
    hex_of(id, ID_BYTES)
}

pub fn parse(token: &str) -> Option<(&str, &str, &str)> {
    let mut parts = token.splitn(3, '_');
    let kind = parts.next()?;
    let id = parts.next()?;
    let secret = parts.next()?;
    (parse_id(id) && hex_of(secret, SECRET_BYTES)).then_some((kind, id, secret))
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
    /// When the token was revoked, 0 while it is not. Set before anything is
    /// written, so the revocation takes effect at once.
    revoked_at: AtomicI64,
    /// Whether the database holds the revocation.
    saved: AtomicBool,
    /// When the token was last let in, 0 if never.
    used_at: AtomicI64,
    /// The token as it was loaded or created. Only its revocation and its use
    /// change afterwards, and they are kept above.
    record: TokenRecord,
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
            revoked_at: AtomicI64::new(record.revoked_at.unwrap_or(0)),
            saved: AtomicBool::new(record.revoked_at.is_some()),
            used_at: AtomicI64::new(record.last_used_at.unwrap_or(0)),
            record: record.clone(),
        })
    }

    /// The token as it stands, read from memory only.
    fn current(&self) -> TokenRecord {
        TokenRecord {
            last_used_at: Some(self.used_at.load(Ordering::Relaxed)).filter(|at| *at != 0),
            revoked_at: self.revoked_at(),
            ..self.record.clone()
        }
    }

    fn revoked_at(&self) -> Option<i64> {
        Some(self.revoked_at.load(Ordering::SeqCst)).filter(|at| *at != 0)
    }

    /// Revokes the token in memory and returns when it was revoked: now, or
    /// earlier if it already was.
    fn take_effect(&self, now: i64) -> i64 {
        match self
            .revoked_at
            .compare_exchange(0, now.max(1), Ordering::SeqCst, Ordering::SeqCst)
        {
            Ok(_) => now.max(1),
            Err(earlier) => earlier,
        }
    }

    pub fn active(&self, now: i64) -> bool {
        self.lapse(now).is_none()
    }

    fn lapse(&self, now: i64) -> Option<Lapse> {
        if self.revoked_at().is_some() {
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
    pending: Arc<revocations::Pending>,
    pub adapters: adapters::Credentials,
    pub limits: Limits,
    pub registry: Registry,
}

impl Integrations {
    /// Reads the tokens, and applies the revocations a previous daemon could
    /// not write to the database before it stopped.
    pub async fn load(database: &Database, pending: PathBuf) -> anyhow::Result<Self> {
        let pending = revocations::Pending::load(pending.clone()).map_err(|error| {
            anyhow::anyhow!(
                "could not read the pending revocations in {}: {error}",
                pending.display()
            )
        })?;
        let left: HashMap<String, i64> = pending.entries().into_iter().collect();
        let mut tokens = HashMap::new();
        for record in database.list_tokens().await? {
            match TokenState::from_record(&record) {
                Some(state) => {
                    if let Some(at) = left.get(&record.id) {
                        state.take_effect(*at);
                    }
                    tokens.insert(record.id.clone(), Arc::new(state));
                }
                None => {
                    tracing::warn!(token = %record.id, "an integration token has scopes this version does not know; it is refused")
                }
            }
        }
        let integrations = Self {
            tokens: RwLock::new(tokens),
            used: Mutex::new(HashMap::new()),
            revocations: watch::Sender::new(0),
            pending: Arc::new(pending),
            adapters: adapters::Credentials::default(),
            limits: Limits::default(),
            registry: Registry::load(database).await?,
        };
        if !left.is_empty() {
            tracing::info!(
                count = left.len(),
                "applying revocations a previous daemon had not written to the database"
            );
            integrations.settle_pending(database).await;
        }
        Ok(integrations)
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
                if state.revoked_at().is_some() {
                    return Err(unauthorized("token_revoked", "this token was revoked"));
                }
                if !state.active(now_ms()) {
                    return Err(unauthorized("token_expired", "this token has expired"));
                }
                let now = now_ms();
                self.used.lock().insert(state.id.clone(), now);
                state.used_at.fetch_max(now, Ordering::Relaxed);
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

    /// Revokes a token. It takes effect before anything is written: from then
    /// on every request with the token is refused and its event streams end.
    /// Success is returned only once the revocation is durable, in the pending
    /// revocations file or in the database. If neither can be written, the
    /// token stays refused while this daemon runs and the error says so.
    pub async fn revoke_token(&self, database: &Database, id: &str) -> Result<(), ApiError> {
        let Some(state) = self.tokens.read().get(id).cloned() else {
            return Err(ApiError::not_found("integration token"));
        };
        let at = state.take_effect(now_ms());
        self.announce_revocation();
        if state.saved.load(Ordering::SeqCst) || self.pending.contains(id) {
            return Ok(());
        }
        let recorded = {
            let pending = Arc::clone(&self.pending);
            let id = id.to_owned();
            tokio::task::spawn_blocking(move || pending.record(&id, at))
                .await
                .unwrap_or_else(|error| Err(std::io::Error::other(error)))
        };
        match recorded {
            Ok(()) => {
                let database = database.clone();
                let pending = Arc::clone(&self.pending);
                let id = id.to_owned();
                tokio::spawn(async move {
                    let written = database
                        .retrying("record a revocation", BACKGROUND_PATIENCE, || {
                            database.revoke_token(&id, at)
                        })
                        .await;
                    if written.is_ok() {
                        state.saved.store(true, Ordering::SeqCst);
                        settle(&pending, vec![id]).await;
                    }
                });
                Ok(())
            }
            Err(error) => {
                tracing::error!(token = %id, %error, file = %self.pending.path().display(), "could not write a revocation to the pending revocations file");
                let written = database
                    .retrying("record a revocation", REQUEST_PATIENCE, || {
                        database.revoke_token(id, at)
                    })
                    .await;
                if written.is_ok() {
                    state.saved.store(true, Ordering::SeqCst);
                    return Ok(());
                }
                Err(ApiError::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "revocation_not_saved",
                    "the token is refused from now on, but its revocation could not be saved: it would be accepted again after Agent Bridge restarts; revoke it again",
                ))
            }
        }
    }

    /// Deletes a token: it is revoked first, durably, then removed.
    pub async fn delete_token(&self, database: &Database, id: &str) -> Result<(), ApiError> {
        self.revoke_token(database, id).await?;
        if let Err(error) = database.delete_token(id).await {
            tracing::error!(token = %id, %error, "could not delete an integration token");
            return Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "storage_unavailable",
                "the token is revoked, but it could not be deleted; try again",
            ));
        }
        self.tokens.write().remove(id);
        settle(&self.pending, vec![id.to_owned()]).await;
        Ok(())
    }

    /// When a token was revoked, as this daemon knows it: a revocation the
    /// database does not hold yet included.
    pub fn revoked_at(&self, id: &str) -> Option<i64> {
        self.tokens
            .read()
            .get(id)
            .and_then(|state| state.revoked_at())
    }

    pub fn pending_revocations(&self) -> usize {
        self.pending.len()
    }

    /// Writes to the database the revocations it does not hold yet, once
    /// each, and forgets those it now holds.
    pub async fn settle_pending(&self, database: &Database) {
        let mut settled = Vec::new();
        for (id, at) in self.pending.entries() {
            match database.revoke_token(&id, at).await {
                Ok(_) => {
                    if let Some(state) = self.tokens.read().get(&id) {
                        state.saved.store(true, Ordering::SeqCst);
                    }
                    settled.push(id);
                }
                Err(error) => {
                    tracing::warn!(token = %id, %error, "a pending revocation could not be written to the database yet");
                }
            }
        }
        if !settled.is_empty() {
            settle(&self.pending, settled).await;
        }
    }

    /// A token as it stands, without reading the database: a revocation is
    /// answered from memory, so its answer does not wait for the database.
    pub fn token(&self, id: &str) -> Option<TokenRecord> {
        self.tokens.read().get(id).map(|state| state.current())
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

async fn settle(pending: &Arc<revocations::Pending>, ids: Vec<String>) {
    let pending = Arc::clone(pending);
    let settled = tokio::task::spawn_blocking(move || pending.settle(&ids)).await;
    if let Ok(Err(error)) = settled {
        tracing::warn!(%error, "could not empty the pending revocations file; it is applied again at the next start");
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
            revoked_at: AtomicI64::new(0),
            saved: AtomicBool::new(false),
            used_at: AtomicI64::new(0),
            record: TokenRecord {
                id: "0123456789abcdef".to_owned(),
                name: "test".to_owned(),
                secret_hash: String::new(),
                scopes: Vec::new(),
                resources: serde_json::json!({ "kind": "all" }),
                created_at: 0,
                expires_at,
                last_used_at: None,
                revoked_at: None,
            },
        });
        let revoked = Arc::clone(&state);
        (Caller::Integration(state), move || {
            revoked.take_effect(now_ms());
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
