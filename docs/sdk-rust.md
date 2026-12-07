# Rust SDK

`agent-bridge-sdk` is a Rust client for the [integration API](integration-api.md), version 1. It reads projects, working trees, sessions, runs, metrics, events and notifications with an integration token, follows events as they happen, and sends [adapter events](adapter-protocol.md) with a run's credential. It is blocking (no async runtime needed), depends on `ureq`, `serde`, `serde_json` and `uuid`, and supports Rust 1.94 or later.

## Distribution

The crate is **not published on crates.io**. Each release of Agent Bridge attaches it:

- `agent-bridge-sdk-<version>.crate`: the package exactly as `cargo package` makes it;
- its SHA-256 in the release's `SHA256SUMS`, and a GitHub build provenance attestation (`gh attestation verify agent-bridge-sdk-0.5.0.crate --repo OmegaMc1331/agent-bridge`).

The SDK's version is the version of Agent Bridge it was released with. It works with any Agent Bridge that answers API version 1.x.

```sh
sha256sum -c SHA256SUMS --ignore-missing
tar -xzf agent-bridge-sdk-0.5.0.crate
```

```toml
[dependencies]
agent-bridge-sdk = { path = "vendor/agent-bridge-sdk-0.5.0" }
```

You can also depend on the repository at a tag:

```toml
agent-bridge-sdk = { git = "https://github.com/OmegaMc1331/agent-bridge", tag = "v0.5.0" }
```

Installing Agent Bridge itself never needs Rust; only programs you build with the SDK do.

## Reading

```rust
use agent_bridge_sdk::{Client, Cursor, EventFilter, SessionFilter};

let client = Client::new("http://127.0.0.1:7432", std::env::var("AGENT_BRIDGE_TOKEN")?)?;
// Or Client::from_environment(), which reads AGENT_BRIDGE_URL and AGENT_BRIDGE_TOKEN.
let info = client.check_compatible()?; // fails with Error::Incompatible on API 2.x
println!("Agent Bridge {}", info.product_version);

for session in client.sessions(&SessionFilter::default())? {
    println!("{} {} {}", session.name, session.status, session.agent_state);
}

let page = client.events(&EventFilter::default(), Cursor::Latest, Some(50))?;
for event in client.events_after(&EventFilter::default(), 1200) {
    let event = event?; // every event after 1200, oldest first, page after page
    println!("{} {}", event.sequence, event.kind);
}
# Ok::<(), Box<dyn std::error::Error>>(())
```

| Method | Route |
|---|---|
| `info`, `check_compatible`, `capabilities` | `/info`, `/capabilities` |
| `projects`, `project(id)` | `/projects` |
| `repositories`, `repository(id)` | `/repositories` |
| `worktrees(project)`, `worktree(id)`, `worktree_status(id)` | `/worktrees` |
| `sessions(&filter)`, `session(id)`, `executions(id, limit)`, `metrics(id, range)` | `/sessions` |
| `events(&filter, cursor, limit)`, `events_after(&filter, after)` | `/events` |
| `notifications(&filter)` | `/notifications` |
| `subscribe(&filter, after)` | `/events/stream` |

## Following events

```rust
use agent_bridge_sdk::{Client, EventFilter, StreamItem};

let client = Client::from_environment()?;
let mut events = client.subscribe(&EventFilter::default(), None)?;
loop {
    match events.next_item() {
        Ok(Some(StreamItem::Event(event))) => println!("{} {}", event.kind, event.summary),
        Ok(Some(StreamItem::ResyncRequired { latest, .. })) => {
            // The events to resume from are gone: read what you need again.
            println!("resync from {latest}");
        }
        Ok(Some(StreamItem::TokenRevoked)) | Ok(None) => break,
        Ok(Some(_)) => {} // ready, shutdown
        Err(_) => {
            std::thread::sleep(std::time::Duration::from_secs(1));
            events.reconnect()?; // resumes after the last event received
        }
    }
}
# Ok::<(), Box<dyn std::error::Error>>(())
```

A subscription never reconnects by itself, so a program decides how long to wait and when to give up. `reconnect` resumes after `last_sequence()`; Agent Bridge sends what was missed first. Delivery is at least once: skip events at or below the last sequence you processed.

## Reporting as an adapter

```rust
use agent_bridge_sdk::{AdapterClient, AgentEvent};

if let Ok(adapter) = AdapterClient::from_environment() {
    let _ = adapter.send(&AgentEvent::new("turn_started"));
    let _ = adapter.send(&AgentEvent::new("approval_requested").with_detail("tool_permission"));
}
```

`from_environment` reads the five variables Agent Bridge gives a run and fails if one is missing, which means the program was not started by Agent Bridge with an adapter turned on. Requests time out after 2 seconds. `send` makes a new event id and a growing sequence for each event; `send_with` takes your own. Ignore errors: see [developing-an-adapter.md](developing-an-adapter.md).

## Errors

Every call returns `Result<T, agent_bridge_sdk::Error>`:

| Variant | When |
|---|---|
| `InvalidUrl`, `InvalidInput` | The address is not a loopback `http` address with a port, or an argument is unacceptable |
| `Unavailable`, `Timeout` | Agent Bridge is not running there or did not answer in time (10 seconds by default, `with_timeout`) |
| `Unauthorized { code, .. }` | `401`: missing, wrong, revoked or expired token |
| `Forbidden { code, .. }` | `403`: a scope the token lacks, a browser request, a credential bound elsewhere |
| `NotFound` | `404`: missing or outside the token's reach |
| `RateLimited { retry_after, .. }` | `429` |
| `Rejected { status, code, .. }` | `400`, `413`, `415`, `422` |
| `Server`, `Protocol`, `Incompatible` | `5xx`, an answer that is not what the API defines, a major version this SDK does not speak |

## Guarantees

- The token is never in `Debug` output, URLs or error messages, and the SDK writes no log.
- Only loopback addresses are accepted, so a token cannot be sent to another computer by mistake.
- Responses are checked against the types of API 1.0; fields a later 1.x adds are ignored, and open names (event kinds, states) are kept as text.
- No daemon code is linked: the SDK depends on the API only.

## Tests

`cargo test -p agent-bridge-sdk` runs the SDK against a real Agent Bridge started in a temporary folder (tokens, scopes, events, a subscription across a revocation, adapter events, errors). `examples/sdk-consumers/check.mjs` builds a separate project that depends on the packaged crate and runs it against a real Agent Bridge; CI runs it on Linux, Windows and macOS, and the release workflow runs it again on the published `.crate` and binary (EXT-15).
