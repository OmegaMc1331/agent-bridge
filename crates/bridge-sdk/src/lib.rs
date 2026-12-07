//! A client for the local integration API of Agent Bridge, version 1.1.
//!
//! It talks only to Agent Bridge on this computer, over the loopback
//! interface, with an integration token you create in Agent Bridge (or, for
//! adapters, the credential Agent Bridge gives a run). It never writes the
//! token to logs, URLs or error messages.
//!
//! ```no_run
//! use agent_bridge_sdk::{Client, EventFilter};
//!
//! let client = Client::new("http://127.0.0.1:7432", std::env::var("AGENT_BRIDGE_TOKEN")?)?;
//! client.check_compatible()?;
//! for session in client.sessions(&Default::default())? {
//!     println!("{} {} {}", session.name, session.status, session.agent_state);
//! }
//! let mut events = client.subscribe(&EventFilter::default(), None)?;
//! while let Some(item) = events.next_item()? {
//!     println!("{item:?}");
//! }
//! # Ok::<(), Box<dyn std::error::Error>>(())
//! ```

mod adapter;
pub mod models;
mod stream;

use std::fmt;
use std::time::Duration;

use serde::de::DeserializeOwned;
use uuid::Uuid;

pub use adapter::{AdapterClient, AgentEvent};
pub use models::*;
pub use stream::{StreamItem, Subscription};

/// The integration API major version this client speaks.
pub const API_MAJOR: u32 = 1;
/// The version of the integration API this client asks for.
pub const API_VERSION: &str = "1.1";
pub(crate) const VERSION_HEADER: &str = "Agent-Bridge-API-Version";
pub const SDK_VERSION: &str = env!("CARGO_PKG_VERSION");
const PREFIX: &str = "/api/integrations/v1";
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug)]
pub enum Error {
    /// The base address is not an `http://` address on the loopback interface.
    InvalidUrl(String),
    /// A value given to the client is not acceptable, such as an empty token.
    InvalidInput(String),
    /// Agent Bridge is not running at this address, or did not answer.
    Unavailable(String),
    Timeout,
    /// The token is missing, wrong, revoked or expired (HTTP 401).
    Unauthorized {
        code: String,
        message: String,
    },
    /// The token lacks the permission, or the request came from a browser
    /// (HTTP 403).
    Forbidden {
        code: String,
        message: String,
    },
    /// The resource does not exist, or is outside the token's reach (HTTP 404).
    NotFound {
        message: String,
    },
    /// Too many requests; try again after the given number of seconds.
    RateLimited {
        code: String,
        retry_after: Option<u64>,
    },
    /// The request was refused as invalid (HTTP 400, 413, 415, 422).
    Rejected {
        status: u16,
        code: String,
        message: String,
    },
    /// Agent Bridge failed to answer the request (HTTP 5xx).
    Server {
        status: u16,
        code: String,
        message: String,
    },
    /// The answer does not follow the integration API.
    Protocol(String),
    /// Agent Bridge speaks another major version of the integration API.
    Incompatible {
        api_version: String,
    },
}

impl fmt::Display for Error {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidUrl(message) => write!(formatter, "invalid address: {message}"),
            Self::InvalidInput(message) => write!(formatter, "invalid input: {message}"),
            Self::Unavailable(message) => {
                write!(formatter, "Agent Bridge is not reachable: {message}")
            }
            Self::Timeout => write!(formatter, "Agent Bridge did not answer in time"),
            Self::Unauthorized { code, message } => {
                write!(formatter, "not authorized ({code}): {message}")
            }
            Self::Forbidden { code, message } => write!(formatter, "forbidden ({code}): {message}"),
            Self::NotFound { message } => write!(formatter, "not found: {message}"),
            Self::RateLimited { code, retry_after } => match retry_after {
                Some(seconds) => write!(
                    formatter,
                    "too many requests ({code}); retry in {seconds} s"
                ),
                None => write!(formatter, "too many requests ({code})"),
            },
            Self::Rejected {
                status,
                code,
                message,
            } => write!(formatter, "refused with {status} ({code}): {message}"),
            Self::Server {
                status,
                code,
                message,
            } => write!(
                formatter,
                "Agent Bridge failed with {status} ({code}): {message}"
            ),
            Self::Protocol(message) => write!(formatter, "unexpected answer: {message}"),
            Self::Incompatible { api_version } => write!(
                formatter,
                "Agent Bridge speaks integration API {api_version}; this client speaks {API_MAJOR}.x"
            ),
        }
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;

/// A token that never shows in `Debug` output.
#[derive(Clone)]
pub(crate) struct Token(String);

impl fmt::Debug for Token {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Token(<hidden>)")
    }
}

/// Filters for events, used by [`Client::events`] and [`Client::subscribe`].
#[derive(Debug, Clone, Default)]
pub struct EventFilter {
    pub project_id: Option<Uuid>,
    pub worktree_id: Option<Uuid>,
    pub session_id: Option<Uuid>,
    pub execution_id: Option<Uuid>,
    pub categories: Vec<String>,
    pub severities: Vec<String>,
    pub kinds: Vec<String>,
}

impl EventFilter {
    fn query(&self) -> Vec<(&'static str, String)> {
        let mut query = Vec::new();
        let mut id = |name, value: Option<Uuid>| {
            if let Some(value) = value {
                query.push((name, value.to_string()));
            }
        };
        id("project_id", self.project_id);
        id("worktree_id", self.worktree_id);
        id("session_id", self.session_id);
        id("execution_id", self.execution_id);
        for (name, values) in [
            ("category", &self.categories),
            ("severity", &self.severities),
            ("kind", &self.kinds),
        ] {
            if !values.is_empty() {
                query.push((name, values.join(",")));
            }
        }
        query
    }
}

/// Where a page of events starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cursor {
    /// The newest events, newest first.
    Latest,
    /// Events older than the event with this id, newest first.
    Before(Uuid),
    /// Events newer than the event with this id, oldest first.
    After(Uuid),
}

#[derive(Debug, Clone, Default)]
pub struct SessionFilter {
    pub project_id: Option<Uuid>,
    pub worktree_id: Option<Uuid>,
    pub status: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct NotificationFilter {
    /// Only notifications older than the one with this id.
    pub before: Option<Uuid>,
    pub limit: Option<usize>,
    pub unread_only: bool,
    pub session_id: Option<Uuid>,
    pub severities: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Client {
    base: String,
    token: Token,
    agent: ureq::Agent,
    timeout: Duration,
}

fn loopback(base: &str) -> Result<String> {
    let base = base.trim().trim_end_matches('/');
    let rest = base
        .strip_prefix("http://")
        .ok_or_else(|| Error::InvalidUrl("use an http:// address on this computer".to_owned()))?;
    let host = rest.split('/').next().unwrap_or("");
    if host.len() != rest.len() {
        return Err(Error::InvalidUrl(
            "give the address without a path".to_owned(),
        ));
    }
    let name = match host.rsplit_once(':') {
        Some((name, port))
            if !name.is_empty() && port.parse::<u16>().is_ok_and(|port| port > 0) =>
        {
            name
        }
        _ => {
            return Err(Error::InvalidUrl(
                "give the address with its port".to_owned(),
            ));
        }
    };
    if !matches!(name, "127.0.0.1" | "localhost" | "[::1]") {
        return Err(Error::InvalidUrl(
            "the integration API answers only on this computer (127.0.0.1, localhost or [::1])"
                .to_owned(),
        ));
    }
    Ok(base.to_owned())
}

fn agent(timeout: Option<Duration>) -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(timeout)
        .timeout_connect(Some(Duration::from_secs(3)))
        .max_redirects(0)
        .user_agent(format!("agent-bridge-sdk-rust/{SDK_VERSION}"))
        .build()
        .into()
}

#[derive(serde::Deserialize)]
struct ErrorBody {
    error: ErrorDetail,
}

#[derive(serde::Deserialize)]
struct ErrorDetail {
    code: String,
    message: String,
}

pub(crate) fn failure(status: u16, retry_after: Option<u64>, text: &str) -> Error {
    let (code, message) = serde_json::from_str::<ErrorBody>(text).map_or_else(
        |_| ("unknown".to_owned(), format!("HTTP {status}")),
        |body| (body.error.code, body.error.message),
    );
    match status {
        401 => Error::Unauthorized { code, message },
        403 => Error::Forbidden { code, message },
        404 => Error::NotFound { message },
        429 => Error::RateLimited { code, retry_after },
        500..=599 => Error::Server {
            status,
            code,
            message,
        },
        _ => Error::Rejected {
            status,
            code,
            message,
        },
    }
}

pub(crate) fn transport(error: &ureq::Error) -> Error {
    match error {
        ureq::Error::Timeout(_) => Error::Timeout,
        // The message names the failure, never the request headers.
        other => Error::Unavailable(other.to_string()),
    }
}

fn encode(value: &str) -> String {
    value
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (byte as char).to_string()
            }
            other => format!("%{other:02X}"),
        })
        .collect()
}

pub(crate) fn query_string(query: &[(&str, String)]) -> String {
    if query.is_empty() {
        return String::new();
    }
    let pairs: Vec<String> = query
        .iter()
        .map(|(name, value)| format!("{name}={}", encode(value)))
        .collect();
    format!("?{}", pairs.join("&"))
}

impl Client {
    /// A client for Agent Bridge at `base_url`, such as
    /// `http://127.0.0.1:7432`, using `token`.
    pub fn new(base_url: &str, token: impl Into<String>) -> Result<Self> {
        let token = token.into();
        let token = token.trim();
        if token.is_empty() || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err(Error::InvalidInput(
                "the token is empty or malformed".to_owned(),
            ));
        }
        Ok(Self {
            base: loopback(base_url)?,
            token: Token(token.to_owned()),
            agent: agent(Some(DEFAULT_TIMEOUT)),
            timeout: DEFAULT_TIMEOUT,
        })
    }

    /// Reads `AGENT_BRIDGE_URL` and `AGENT_BRIDGE_TOKEN`.
    pub fn from_environment() -> Result<Self> {
        let url = std::env::var("AGENT_BRIDGE_URL")
            .map_err(|_| Error::InvalidInput("AGENT_BRIDGE_URL is not set".to_owned()))?;
        let token = std::env::var("AGENT_BRIDGE_TOKEN")
            .map_err(|_| Error::InvalidInput("AGENT_BRIDGE_TOKEN is not set".to_owned()))?;
        Self::new(&url, token)
    }

    /// How long a request may take before it fails with [`Error::Timeout`].
    #[must_use]
    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self.agent = agent(Some(timeout));
        self
    }

    pub fn base_url(&self) -> &str {
        &self.base
    }

    pub(crate) fn token(&self) -> &str {
        &self.token.0
    }

    pub(crate) fn url(&self, path: &str) -> String {
        format!("{}{PREFIX}{path}", self.base)
    }

    fn get<T: DeserializeOwned>(&self, path: &str, query: &[(&str, String)]) -> Result<T> {
        let request = ureq::http::Request::builder()
            .method("GET")
            .uri(format!("{}{}", self.url(path), query_string(query)))
            .header("Authorization", format!("Bearer {}", self.token()))
            .header("Accept", "application/json")
            .header(VERSION_HEADER, API_VERSION)
            .body(())
            .map_err(|error| Error::InvalidInput(error.to_string()))?;
        let response = self.agent.run(request).map_err(|error| transport(&error))?;
        read(response)
    }

    pub(crate) fn post<T: DeserializeOwned>(
        &self,
        path: &str,
        body: &serde_json::Value,
    ) -> Result<T> {
        let request = ureq::http::Request::builder()
            .method("POST")
            .uri(self.url(path))
            .header("Authorization", format!("Bearer {}", self.token()))
            .header("Content-Type", "application/json")
            .header(VERSION_HEADER, API_VERSION)
            .body(body.to_string())
            .map_err(|error| Error::InvalidInput(error.to_string()))?;
        let response = self.agent.run(request).map_err(|error| transport(&error))?;
        read(response)
    }

    pub fn info(&self) -> Result<Info> {
        self.get("/info", &[])
    }

    /// Fails with [`Error::Incompatible`] when Agent Bridge speaks another
    /// major version of the integration API.
    pub fn check_compatible(&self) -> Result<Info> {
        let info = self.info()?;
        let major = info
            .api_version
            .split('.')
            .next()
            .and_then(|major| major.parse::<u32>().ok());
        if major != Some(API_MAJOR) {
            return Err(Error::Incompatible {
                api_version: info.api_version,
            });
        }
        Ok(info)
    }

    pub fn capabilities(&self) -> Result<Capabilities> {
        self.get("/capabilities", &[])
    }

    pub fn projects(&self) -> Result<Vec<Project>> {
        Ok(self.get::<List<Project>>("/projects", &[])?.items)
    }

    pub fn project(&self, id: Uuid) -> Result<Project> {
        self.get(&format!("/projects/{id}"), &[])
    }

    pub fn repositories(&self) -> Result<Vec<Repository>> {
        Ok(self.get::<List<Repository>>("/repositories", &[])?.items)
    }

    pub fn repository(&self, id: Uuid) -> Result<Repository> {
        self.get(&format!("/repositories/{id}"), &[])
    }

    pub fn worktrees(&self, project: Option<Uuid>) -> Result<Vec<Worktree>> {
        let query: Vec<(&str, String)> = project
            .map(|id| ("project_id", id.to_string()))
            .into_iter()
            .collect();
        Ok(self.get::<List<Worktree>>("/worktrees", &query)?.items)
    }

    pub fn worktree(&self, id: Uuid) -> Result<Worktree> {
        self.get(&format!("/worktrees/{id}"), &[])
    }

    pub fn worktree_status(&self, id: Uuid) -> Result<WorktreeStatus> {
        self.get(&format!("/worktrees/{id}/status"), &[])
    }

    pub fn sessions(&self, filter: &SessionFilter) -> Result<Vec<Session>> {
        let mut query = Vec::new();
        if let Some(id) = filter.project_id {
            query.push(("project_id", id.to_string()));
        }
        if let Some(id) = filter.worktree_id {
            query.push(("worktree_id", id.to_string()));
        }
        if let Some(status) = &filter.status {
            query.push(("status", status.clone()));
        }
        Ok(self.get::<List<Session>>("/sessions", &query)?.items)
    }

    pub fn session(&self, id: Uuid) -> Result<Session> {
        self.get(&format!("/sessions/{id}"), &[])
    }

    pub fn executions(&self, session: Uuid, limit: Option<usize>) -> Result<Vec<Execution>> {
        let query: Vec<(&str, String)> = limit
            .map(|limit| ("limit", limit.to_string()))
            .into_iter()
            .collect();
        Ok(self
            .get::<List<Execution>>(&format!("/sessions/{session}/executions"), &query)?
            .items)
    }

    /// `range` is `5m` or `1h`.
    pub fn metrics(&self, session: Uuid, range: &str) -> Result<Metrics> {
        self.get(
            &format!("/sessions/{session}/metrics"),
            &[("range", range.to_owned())],
        )
    }

    /// One page of events. `limit` defaults to 100 and is at most 500.
    pub fn events(
        &self,
        filter: &EventFilter,
        cursor: Cursor,
        limit: Option<usize>,
    ) -> Result<EventPage> {
        let mut query = filter.query();
        match cursor {
            Cursor::Latest => {}
            Cursor::Before(id) => query.push(("before_id", id.to_string())),
            Cursor::After(id) => query.push(("after_id", id.to_string())),
        }
        if let Some(limit) = limit {
            query.push(("limit", limit.to_string()));
        }
        self.get("/events", &query)
    }

    /// Every event newer than the event `after`, oldest first, reading page
    /// after page.
    pub fn events_after(&self, filter: &EventFilter, after: Uuid) -> EventsAfter<'_> {
        EventsAfter {
            client: self,
            filter: filter.clone(),
            after,
            page: Vec::new().into_iter(),
            done: false,
        }
    }

    pub fn notifications(&self, filter: &NotificationFilter) -> Result<NotificationPage> {
        let mut query = Vec::new();
        if let Some(before) = filter.before {
            query.push(("before_id", before.to_string()));
        }
        if let Some(limit) = filter.limit {
            query.push(("limit", limit.to_string()));
        }
        if filter.unread_only {
            query.push(("unread", "true".to_owned()));
        }
        if let Some(id) = filter.session_id {
            query.push(("session_id", id.to_string()));
        }
        if !filter.severities.is_empty() {
            query.push(("severity", filter.severities.join(",")));
        }
        self.get("/notifications", &query)
    }

    /// Follows events as they happen, starting after the event `after` (or
    /// now). The subscription does not reconnect by itself: call
    /// [`Subscription::reconnect`] after an error to resume where it stopped.
    pub fn subscribe(&self, filter: &EventFilter, after: Option<Uuid>) -> Result<Subscription> {
        Subscription::open(self.clone(), filter.clone(), after)
    }
}

pub struct EventsAfter<'a> {
    client: &'a Client,
    filter: EventFilter,
    after: Uuid,
    page: std::vec::IntoIter<Event>,
    done: bool,
}

impl Iterator for EventsAfter<'_> {
    type Item = Result<Event>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            if let Some(event) = self.page.next() {
                self.after = event.id;
                return Some(Ok(event));
            }
            if self.done {
                return None;
            }
            match self
                .client
                .events(&self.filter, Cursor::After(self.after), Some(500))
            {
                Ok(page) => {
                    self.done = !page.more;
                    if page.events.is_empty() {
                        return None;
                    }
                    self.page = page.events.into_iter();
                }
                Err(error) => {
                    self.done = true;
                    return Some(Err(error));
                }
            }
        }
    }
}

pub(crate) fn read<T: DeserializeOwned>(response: ureq::http::Response<ureq::Body>) -> Result<T> {
    let status = response.status().as_u16();
    let retry_after = response
        .headers()
        .get("retry-after")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok());
    let json = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("application/json"));
    let text = response
        .into_body()
        .with_config()
        .limit(16 * 1024 * 1024)
        .read_to_string()
        .map_err(|error| transport(&error))?;
    if !(200..300).contains(&status) {
        return Err(failure(status, retry_after, &text));
    }
    if !json {
        return Err(Error::Protocol("the answer is not JSON".to_owned()));
    }
    serde_json::from_str(&text).map_err(|error| Error::Protocol(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_loopback_http_addresses_are_accepted() {
        for good in [
            "http://127.0.0.1:7432",
            "http://localhost:1/",
            "http://[::1]:7432",
        ] {
            assert!(loopback(good).is_ok(), "{good}");
        }
        for bad in [
            "https://127.0.0.1:7432",
            "http://example.com:7432",
            "http://127.0.0.1",
            "http://127.0.0.1:7432/api",
            "http://10.0.0.1:7432",
            "http://127.0.0.1.example.com:80",
        ] {
            assert!(loopback(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_token_never_shows_in_debug_output() {
        let client = Client::new("http://127.0.0.1:7432", "abt_0123456789abcdef_secret").unwrap();
        let text = format!("{client:?}");
        assert!(!text.contains("secret") && text.contains("<hidden>"));
        assert!(Client::new("http://127.0.0.1:7432", " ").is_err());
        assert!(Client::new("http://127.0.0.1:7432", "a b").is_err());
    }

    #[test]
    fn errors_follow_the_status() {
        let body = r#"{"error":{"code":"token_revoked","message":"this token was revoked"}}"#;
        assert!(
            matches!(failure(401, None, body), Error::Unauthorized { code, .. } if code == "token_revoked")
        );
        assert!(matches!(
            failure(429, Some(1), body),
            Error::RateLimited {
                retry_after: Some(1),
                ..
            }
        ));
        assert!(matches!(
            failure(413, None, "not json"),
            Error::Rejected { status: 413, .. }
        ));
        assert_eq!(
            query_string(&[("kind", "a b,c".to_owned())]),
            "?kind=a%20b%2Cc"
        );
    }
}
