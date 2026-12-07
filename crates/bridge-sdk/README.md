# agent-bridge-sdk

A Rust client for the local integration API of Agent Bridge, version 1.

It talks only to Agent Bridge on the same computer, over the loopback
interface, with an integration token created in Agent Bridge (Settings →
API Tokens, or `agent-bridge token create`). Adapters use the credential
Agent Bridge gives the run instead.

This crate is not published on crates.io. Each release of Agent Bridge
attaches it as `agent-bridge-sdk-<version>.crate`, listed in the release's
`SHA256SUMS` and covered by its build provenance attestation. Unpack it and
depend on the folder:

```sh
tar -xzf agent-bridge-sdk-0.5.0.crate
```

```toml
[dependencies]
agent-bridge-sdk = { path = "agent-bridge-sdk-0.5.0" }
```

or depend on the repository at a release tag:

```toml
[dependencies]
agent-bridge-sdk = { git = "https://github.com/OmegaMc1331/agent-bridge", tag = "v0.5.0" }
```

## Read and follow

```rust,no_run
use agent_bridge_sdk::{Client, EventFilter, SessionFilter, StreamItem};

let client = Client::new("http://127.0.0.1:7432", std::env::var("AGENT_BRIDGE_TOKEN")?)?;
client.check_compatible()?;
for session in client.sessions(&SessionFilter::default())? {
    println!("{} {} {}", session.name, session.status, session.agent_state);
}
let mut events = client.subscribe(&EventFilter::default(), None)?;
loop {
    match events.next_item() {
        Ok(Some(StreamItem::Event(event))) => println!("{} {}", event.kind, event.summary),
        Ok(Some(StreamItem::ResyncRequired { reason })) => println!("read again ({reason})"),
        Ok(Some(_)) => {}
        Ok(None) => break,
        Err(_) => events.reconnect()?, // resumes after the last event received
    }
}
# Ok::<(), Box<dyn std::error::Error>>(())
```

## Report as an adapter

```rust,no_run
use agent_bridge_sdk::{AdapterClient, AgentEvent};

// Reads AGENT_BRIDGE_URL, AGENT_BRIDGE_ADAPTER_TOKEN, AGENT_BRIDGE_ADAPTER,
// AGENT_BRIDGE_SESSION_ID and AGENT_BRIDGE_EXECUTION_ID.
let adapter = AdapterClient::from_environment()?;
adapter.send(&AgentEvent::new("turn_started"))?;
adapter.send(&AgentEvent::new("approval_requested").with_detail("tool_permission"))?;
# Ok::<(), Box<dyn std::error::Error>>(())
```

## Behaviour

- Only `http://127.0.0.1`, `http://localhost` and `http://[::1]` addresses
  with a port are accepted.
- The token never appears in `Debug` output, URLs or error messages.
- Errors are typed: `Unauthorized`, `Forbidden`, `NotFound`, `RateLimited`
  (with `retry_after`), `Rejected`, `Server`, `Unavailable`, `Timeout`,
  `Protocol`, `Incompatible`.
- Fields added by a later minor version are ignored; kinds and states are
  kept as text.
- Requests time out after 10 seconds by default (`with_timeout`); adapter
  requests after 2 seconds.
- A subscription never reconnects by itself: call `reconnect` to resume after
  the last event received.
- The client speaks version 1.1 of the API (Agent Bridge 0.5.1 and later): it
  pages and resumes with event ids (`Cursor::Before`, `Cursor::After`,
  `Subscription::last_event_id`). `Event::sequence` is `None` for a token
  limited to some resources, since sequences count every event of the
  computer.

See `docs/integration-api.md` and `docs/developing-an-adapter.md` in the
repository.
