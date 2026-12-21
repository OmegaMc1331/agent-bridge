# Rust SDK

`agent-bridge-sdk` is a blocking Rust client for the [integration API](integration-api.md). It reads projects, working trees, sessions, runs, metrics, events and notifications with a [token](api-authentication.md), follows events as they happen, and sends [adapter events](adapter-protocol.md). It needs Rust 1.94 or later and no async runtime.

<a id="distribution"></a>
## Install

The crate is **not on crates.io**. Each [release](https://github.com/OmegaMc1331/agent-bridge/releases/latest) attaches it as `agent-bridge-sdk-<version>.crate`, with its SHA-256 in `SHA256SUMS`:

```sh
sha256sum -c SHA256SUMS --ignore-missing
mkdir -p vendor
tar -xzf agent-bridge-sdk-1.0.1.crate -C vendor
```

```toml
[dependencies]
agent-bridge-sdk = { path = "vendor/agent-bridge-sdk-1.0.1" }
```

You can also depend on the repository at a release tag:

```toml
agent-bridge-sdk = { git = "https://github.com/OmegaMc1331/agent-bridge", tag = "v1.0.1" }
```

The SDK speaks version 1.1 of the API. It works with Agent Bridge v0.5.1 and later ([compatibility](public-contracts.md#sdk-compatibility)).

<a id="reading"></a>
## Read

```rust
use agent_bridge_sdk::{Client, Cursor, EventFilter, SessionFilter};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let client = Client::new("http://127.0.0.1:7432", std::env::var("AGENT_BRIDGE_TOKEN")?)?;
    // Or Client::from_environment(), which reads AGENT_BRIDGE_URL and AGENT_BRIDGE_TOKEN.
    let info = client.check_compatible()?; // Error::Incompatible with another major version
    println!("Agent Bridge {}", info.product_version);

    for session in client.sessions(&SessionFilter::default())? {
        println!("{} {} {}", session.name, session.status, session.agent_state);
    }

    let newest = client.events(&EventFilter::default(), Cursor::Latest, Some(50))?;
    if let Some(oldest) = newest.events.last() {
        // Every event after this one, oldest first, page after page.
        for event in client.events_after(&EventFilter::default(), oldest.id) {
            let event = event?;
            println!("{} {}", event.id, event.kind);
        }
    }
    Ok(())
}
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

Cursors are event ids. `event.sequence` is `None` for a token limited to some resources ([why](integration-api.md#version-11)).

<a id="following-events"></a>
## Follow events

```rust
use agent_bridge_sdk::{Client, EventFilter, StreamItem};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let client = Client::from_environment()?;
    let mut events = client.subscribe(&EventFilter::default(), None)?;
    loop {
        match events.next_item() {
            Ok(Some(StreamItem::Event(event))) => println!("{} {}", event.kind, event.summary),
            Ok(Some(StreamItem::ResyncRequired { reason })) => {
                // Some events may be missing: read what you need again.
                println!("read again ({reason})");
            }
            Ok(Some(StreamItem::Ready { .. })) => {}
            // The token ended, Agent Bridge stopped, or this program read too slowly.
            Ok(Some(_)) | Ok(None) => break,
            Err(_) => {
                std::thread::sleep(std::time::Duration::from_secs(1));
                events.reconnect()?; // resumes after the last event received
            }
        }
    }
    Ok(())
}
```

A subscription never reconnects by itself, so your program decides how long to wait and when to give up. `reconnect` resumes after `last_event_id()`, and Agent Bridge first sends what was missed. An event can arrive twice: skip the ids you have already processed.

<a id="reporting-as-an-adapter"></a>
## Report as an adapter

```rust
use agent_bridge_sdk::{AdapterClient, AgentEvent};

fn main() {
    if let Ok(adapter) = AdapterClient::from_environment() {
        let _ = adapter.send(&AgentEvent::new("turn_started"));
        let _ = adapter.send(&AgentEvent::new("approval_requested").with_detail("tool_permission"));
    }
}
```

`from_environment` reads the five variables that Agent Bridge gives a run. It fails if one is missing, which means that the program was not started with an adapter turned on. `send` makes a new event id and a growing sequence each time; `send_with` takes yours. Requests time out after 2 seconds. Ignore errors, as [developing an adapter](developing-an-adapter.md#5-handle-errors-by-ignoring-them) explains.

## Errors

Every call returns `Result<T, agent_bridge_sdk::Error>`:

| Variant | When |
|---|---|
| `InvalidUrl`, `InvalidInput` | The address is not a loopback `http` address with a port, or an argument is not acceptable |
| `Unavailable`, `Timeout` | Agent Bridge does not run there, or did not answer in time (10 seconds by default, `with_timeout`) |
| `Unauthorized { code, .. }` | `401`: the token is missing, wrong, revoked or expired |
| `Forbidden { code, .. }` | `403`: the token lacks the scope, or the credential is bound to another run |
| `NotFound` | `404`: missing, or out of the token's reach |
| `RateLimited { retry_after, .. }` | `429` |
| `Rejected { status, code, .. }` | `400`, `413`, `415`, `422` |
| `Server`, `Protocol` | `5xx`, or an answer that the API does not define |
| `Incompatible` | Agent Bridge speaks another major version |

## Guarantees

- The token never appears in `Debug` output, addresses or error messages, and the SDK writes no log.
- Only loopback addresses are accepted, so a token cannot be sent to another computer by mistake.
- Fields that a later 1.x adds are ignored, and open names (event kinds, states) are kept as text.

<a id="tests"></a>
A complete program is in [`examples/sdk-consumers/rust`](../examples/sdk-consumers).
