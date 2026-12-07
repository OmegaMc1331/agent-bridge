# Developing an adapter

An adapter lets an agent tell Agent Bridge what it is doing: a turn started, it waits for input, it asks for an approval, the turn ended. You can write one for any agent without changing Agent Bridge: an adapter is a manifest that describes it and a few lines of code, inside the agent or in a hook the agent runs, that send events over HTTP.

[`examples/custom-adapter`](../examples/custom-adapter) is a complete adapter for a synthetic agent. CI runs it against a real Agent Bridge on every change (EXT-28). This guide follows it.

## 1. Describe the adapter

`manifest.json`:

```json
{
  "manifest_version": 1,
  "id": "example-agent",
  "name": "Example agent adapter",
  "version": "1.0.0",
  "type": "adapter",
  "agent": "Example agent",
  "protocol_version": "1.0",
  "description": "Reports the turns, questions and approval requests of the example agent.",
  "permissions": ["agent-events:write"],
  "capabilities": ["agent_connected", "agent_disconnected", "turn_started", "turn_completed",
                   "turn_interrupted", "input_requested", "input_received",
                   "approval_requested", "approval_resolved"]
}
```

| Field | Rule |
|---|---|
| `manifest_version` | `1` |
| `id` | 2 to 63 characters: lowercase letters, digits and single hyphens, starting with a letter. Not the id of a built-in adapter (`claude-code`, `codex`, `opencode`). |
| `name`, `agent` | 1 to 80 characters, no control characters. |
| `version` | The adapter's own version, `major.minor.patch`. |
| `type` | `adapter`, or `integration` for a program that only reads with a token. |
| `protocol_version` | `1.<minor>`. |
| `description` | Optional, at most 300 characters. |
| `permissions` | Exactly `["agent-events:write"]` for an adapter; one or more read scopes for an integration. |
| `capabilities` | The [event types](adapter-protocol.md#event-types) the adapter sends, each once. Integrations list none. |

Any other field is refused, and the command line and the interface refuse a file over 64 KiB. A manifest is a description, not a program: it cannot name anything to run, install, download or change, and registering it grants nothing (EXT-29). Agent Bridge never runs code from a manifest.

## 2. Register it and turn it on

```sh
agent-bridge integrations add examples/custom-adapter/manifest.json
agent-bridge integrations inspect example-agent
agent-bridge integrations enable example-agent
```

or **Settings → Integrations → Add from manifest**, then **Turn on…**. A registered integration starts turned off. Turning it on shows what it asks for and what it will receive, and asks you to confirm.

Then give a profile the adapter: **Settings → Agents**, edit the profile, choose the adapter under **Adapter**. From now on, each session started with that profile gets a credential for its run.

## 3. Read the run's credential

When Agent Bridge starts the agent, its environment holds `AGENT_BRIDGE_URL`, `AGENT_BRIDGE_ADAPTER`, `AGENT_BRIDGE_ADAPTER_TOKEN`, `AGENT_BRIDGE_SESSION_ID` and `AGENT_BRIDGE_EXECUTION_ID`. Check `AGENT_BRIDGE_ADAPTER` is your id: if it is missing or different, the agent was started some other way, and the adapter does nothing.

```js
const bridge = {
  url: process.env.AGENT_BRIDGE_URL,
  token: process.env.AGENT_BRIDGE_ADAPTER_TOKEN,
  adapter: process.env.AGENT_BRIDGE_ADAPTER,
  session: process.env.AGENT_BRIDGE_SESSION_ID,
  execution: process.env.AGENT_BRIDGE_EXECUTION_ID,
};
const reporting = bridge.url && bridge.token && bridge.adapter === "example-agent";
```

The credential is valid for this run of this session only. Do not store it, log it or pass it to another program.

## 4. Send events

```js
let sequence = Date.now() * 1000;

async function report(eventType, detail) {
  if (!reporting) return;
  sequence = Math.max(sequence + 1, Date.now() * 1000);
  try {
    await fetch(`${bridge.url}/api/integrations/v1/agent-events`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bridge.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        protocol_version: "1.0",
        event_id: crypto.randomUUID(),
        source: bridge.adapter,
        session_id: bridge.session,
        execution_id: bridge.execution,
        event_type: eventType,
        occurred_at: Date.now(),
        sequence,
        payload: detail === undefined ? {} : { detail },
      }),
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // Agent Bridge stopped or the run ended: keep working without it.
  }
}

await report("agent_connected", "startup");
await report("turn_started");
await report("approval_requested", "command");
```

- Send `detail` only with one of the values the protocol allows for that event type. There is no field for the prompt, the command, the file or the answer, on purpose: [filter in the adapter](#what-not-to-send), before anything leaves the agent.
- Make `sequence` grow with each event so that a late event cannot bring an old state back.
- Use a new `event_id` for each event. If you resend after a network error, reuse the same id: Agent Bridge answers `duplicate` and applies it once.

With the SDKs, the same is shorter:

```rust
use agent_bridge_sdk::{AdapterClient, AgentEvent};

if let Ok(adapter) = AdapterClient::from_environment() {
    let _ = adapter.send(&AgentEvent::new("approval_requested").with_detail("command"));
}
```

```ts
import { AdapterClient } from "@agent-bridge/sdk";

const adapter = AdapterClient.fromEnvironment();
await adapter.send({ eventType: "approval_requested", detail: "command" }).catch(() => undefined);
```

Both read the five variables, time out after 2 seconds, number events and make their ids. See [sdk-rust.md](sdk-rust.md) and [sdk-typescript.md](sdk-typescript.md).

## 5. Handle errors by ignoring them

Agent Bridge may be stopped, restarting, on another port, busy, or may have ended the run. None of that is the agent's problem:

| Answer | What it means | What the adapter does |
|---|---|---|
| no answer within 2 s, connection refused | Agent Bridge is not there | Nothing; go on |
| `401 credential_expired` | The run ended, the adapter was turned off or Agent Bridge restarted | Stop sending for this run |
| `403 binding_mismatch` | Wrong `source`, session or run | Fix the adapter |
| `400 invalid_agent_event` | A field or `detail` the protocol does not allow | Fix the adapter |
| `429` | More than 20 events a second | Drop the event |

Never retry in a loop, never queue events on disk, never print to the agent's terminal and never make the agent wait. An event that could not be sent is lost; Agent Bridge then shows the state as stale or unknown, which is true.

## 6. Shut down

Send `agent_disconnected` when the agent exits if you can. If the agent is killed, nothing needs to be sent: the run ends, its credential stops working and its state returns to unknown.

If you turn the adapter off while the agent runs, its credential stops working at once and the next event gets `401`; the agent goes on.

## What not to send

An adapter usually receives far more than it should pass on. A hook gets the prompt, the tool and its arguments; a plugin sees messages and files. The protocol refuses any field it does not define and any `detail` outside its closed lists, but the real protection is that the adapter never puts such content into an event. Read only the fields you map to an event type, drop everything else before building the request, and never log what you received.

## Check it

`node examples/custom-adapter/check.mjs path/to/agent-bridge` starts Agent Bridge in a temporary folder, registers and turns on the example, starts the synthetic agent in a session, checks the events and the state it reported, turns the adapter off and checks the state returns to unknown. Copy it for your own adapter.

The CI of Agent Bridge runs it on Linux, Windows and macOS. Nothing in the daemon knows about the example: it uses only the manifest, the API and the environment described here.
