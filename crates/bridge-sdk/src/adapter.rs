use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::json;
use uuid::Uuid;

use crate::{Client, Error, Receipt, Result};

/// The protocol version this client sends.
pub const PROTOCOL_VERSION: &str = "1.0";

/// One event of the adapter protocol. `detail` takes one of the values the
/// protocol allows for the event type (see the capabilities), never free text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentEvent {
    pub event_type: String,
    pub detail: Option<String>,
    /// Only for `agent_state_changed`.
    pub state: Option<String>,
}

impl AgentEvent {
    pub fn new(event_type: &str) -> Self {
        Self {
            event_type: event_type.to_owned(),
            detail: None,
            state: None,
        }
    }

    #[must_use]
    pub fn with_detail(mut self, detail: &str) -> Self {
        self.detail = Some(detail.to_owned());
        self
    }

    pub fn state_changed(state: &str) -> Self {
        Self {
            event_type: "agent_state_changed".to_owned(),
            detail: None,
            state: Some(state.to_owned()),
        }
    }
}

/// Reports what an agent is doing for the run Agent Bridge launched it in.
/// Agent Bridge gives that run its address and a credential through the
/// environment; the credential works for that run only.
#[derive(Debug, Clone)]
pub struct AdapterClient {
    client: Client,
    adapter: String,
    session_id: Uuid,
    execution_id: Uuid,
    sequence: std::sync::Arc<std::sync::atomic::AtomicU64>,
}

fn variable(name: &str) -> Result<String> {
    std::env::var(name).map_err(|_| {
        Error::InvalidInput(format!(
            "{name} is not set; was this program started by Agent Bridge with an adapter turned on?"
        ))
    })
}

fn id(name: &str) -> Result<Uuid> {
    variable(name)?
        .parse()
        .map_err(|_| Error::InvalidInput(format!("{name} is not an identifier")))
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        })
}

impl AdapterClient {
    /// Reads `AGENT_BRIDGE_URL`, `AGENT_BRIDGE_ADAPTER_TOKEN`,
    /// `AGENT_BRIDGE_ADAPTER`, `AGENT_BRIDGE_SESSION_ID` and
    /// `AGENT_BRIDGE_EXECUTION_ID`. Requests time out after two seconds so a
    /// stopped Agent Bridge never holds up the agent.
    pub fn from_environment() -> Result<Self> {
        let client = Client::new(
            &variable("AGENT_BRIDGE_URL")?,
            variable("AGENT_BRIDGE_ADAPTER_TOKEN")?,
        )?
        .with_timeout(Duration::from_secs(2));
        Ok(Self::new(
            client,
            &variable("AGENT_BRIDGE_ADAPTER")?,
            id("AGENT_BRIDGE_SESSION_ID")?,
            id("AGENT_BRIDGE_EXECUTION_ID")?,
        ))
    }

    pub fn new(client: Client, adapter: &str, session_id: Uuid, execution_id: Uuid) -> Self {
        let start = u64::try_from(now_ms()).unwrap_or(0).saturating_mul(1000);
        Self {
            client,
            adapter: adapter.to_owned(),
            session_id,
            execution_id,
            sequence: std::sync::Arc::new(std::sync::atomic::AtomicU64::new(start)),
        }
    }

    /// Sends one event. Each call gets a new event id and a higher sequence,
    /// so Agent Bridge recognises a repeated or late event.
    pub fn send(&self, event: &AgentEvent) -> Result<Receipt> {
        let sequence = self
            .sequence
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            .max(u64::try_from(now_ms()).unwrap_or(0).saturating_mul(1000));
        self.send_with(event, Uuid::new_v4(), Some(sequence))
    }

    /// Sends one event with the given id and sequence, to resend it after an
    /// error: Agent Bridge answers `duplicate` if it already has it.
    pub fn send_with(
        &self,
        event: &AgentEvent,
        event_id: Uuid,
        sequence: Option<u64>,
    ) -> Result<Receipt> {
        let mut payload = serde_json::Map::new();
        if let Some(detail) = &event.detail {
            payload.insert("detail".to_owned(), json!(detail));
        }
        if let Some(state) = &event.state {
            payload.insert("state".to_owned(), json!(state));
        }
        let mut body = json!({
            "protocol_version": PROTOCOL_VERSION,
            "event_id": event_id,
            "source": self.adapter,
            "session_id": self.session_id,
            "execution_id": self.execution_id,
            "event_type": event.event_type,
            "occurred_at": now_ms(),
            "payload": payload,
        });
        if let Some(sequence) = sequence {
            body["sequence"] = json!(sequence);
        }
        self.client.post("/agent-events", &body)
    }
}
