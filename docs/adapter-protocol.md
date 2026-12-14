# Adapter protocol, version 1.0

An adapter tells Agent Bridge what an agent is doing: that a turn started or ended, that the agent waits for input or for an approval. Agent Bridge shows it beside what it observes itself (the process, the terminal, Git), marked as reported by the adapter. It never works an agent's state out from what a terminal prints, and it never acts on what an adapter reports: no answer, no approval, no keystroke.

An adapter can be built into Agent Bridge ([agent-integrations.md](agent-integrations.md)) or written by anyone ([developing-an-adapter.md](developing-an-adapter.md)). Both use this protocol.

## How an adapter gets its credential

1. The adapter is registered (built-in adapters always are) and turned on by you.
2. A profile names the adapter (Settings → Agents → Adapter).
3. When a session starts with that profile, Agent Bridge makes a credential for that run and starts the agent with these variables in its environment:

| Variable | Value |
|---|---|
| `AGENT_BRIDGE_URL` | `http://127.0.0.1:<port>` |
| `AGENT_BRIDGE_ADAPTER` | The adapter's id |
| `AGENT_BRIDGE_ADAPTER_TOKEN` | The run's credential, `aba_…` |
| `AGENT_BRIDGE_SESSION_ID` | The session |
| `AGENT_BRIDGE_EXECUTION_ID` | The run |

The credential is valid for that adapter, session and run only, until the run ends, the adapter is turned off, Agent Bridge stops, or seven days pass. See [api-authentication.md](api-authentication.md#adapter-credentials).

A program that does not find these variables was not started by Agent Bridge with an adapter turned on, and should do nothing.

## Sending an event

```
POST /api/integrations/v1/agent-events
Authorization: Bearer <AGENT_BRIDGE_ADAPTER_TOKEN>
Content-Type: application/json
```

```json
{
  "protocol_version": "1.0",
  "event_id": "5b0f9b6e-4f8e-4d0e-9a51-1f6f3c2f0d7a",
  "source": "example-agent",
  "session_id": "…AGENT_BRIDGE_SESSION_ID…",
  "execution_id": "…AGENT_BRIDGE_EXECUTION_ID…",
  "event_type": "approval_requested",
  "occurred_at": 1765100000000,
  "sequence": 1765100000000001,
  "payload": { "detail": "command" }
}
```

| Field | Required | Meaning |
|---|---|---|
| `protocol_version` | yes | `1.<minor>`. Any 1.x is accepted; another major version is refused with `400 unsupported_protocol_version`. |
| `event_id` | yes | A UUID the adapter makes for each event. Sending the same id again is answered `duplicate` and changes nothing. |
| `source` | yes | `AGENT_BRIDGE_ADAPTER`. |
| `session_id`, `execution_id` | yes | From the environment. |
| `event_type` | yes | One of the types below. |
| `occurred_at` | yes | When it happened, in milliseconds since 1970, by the adapter's clock. Shown, never trusted for ordering or security. |
| `sequence` | no | A number that grows with each event of the run. Lets Agent Bridge recognise late events. |
| `payload` | no | `detail` and, for `agent_state_changed` only, `state`. Nothing else. |

Unknown fields, at any level, are refused with `400 invalid_agent_event`. The body is at most 64 KiB. A credential reports for its own adapter, session and run only: anything else is refused with `403 binding_mismatch`.

## Event types

| Type | State after it | Allowed `detail` |
|---|---|---|
| `agent_connected` | unknown | `startup`, `resume`, `clear`, `compact`, `fork` |
| `agent_disconnected` | unknown | `exit`, `logout`, `clear`, `resume`, `other` |
| `turn_started` | turn running | none |
| `turn_completed` | turn completed | none |
| `turn_failed` | turn failed | `rate_limit`, `authentication`, `billing`, `server_error`, `tool_error`, `other` |
| `turn_interrupted` | interrupted | `user`, `other` |
| `input_requested` | waiting for input | `prompt`, `question`, `elicitation`, `other` |
| `input_received` | turn running | none |
| `approval_requested` | waiting for approval | `tool_permission`, `command`, `file_change`, `network`, `other` |
| `approval_resolved` | turn running | `approved`, `denied`, `cancelled` |
| `agent_state_changed` | the `state` given | none |

`detail` takes one of the listed values or is left out; any other text is refused. This is how the protocol keeps prompts, messages, commands, file names and tool arguments out of Agent Bridge: there is no field that could carry them.

What the types mean, and do not mean:

- `turn_completed` means the agent finished answering. It does not mean the task is done or that what it did is right. An adapter sends it only when the agent itself says the turn ended with an answer; an end of turn that may also be a failure or an interruption is reported as what is known for sure, such as `input_requested` (`prompt`) when the agent is back at its prompt, or the state `unknown`.
- `turn_failed` means the agent says the turn ended in an error; `turn_interrupted` means it says the turn was stopped before it ended. An adapter does not guess either from the agent's messages or its screen.
- `approval_requested` means the agent is waiting for someone to approve something in its own interface. Agent Bridge shows it and can notify you; it cannot approve, refuse or see what is asked. You answer in the terminal.
- `approval_resolved` is only applied while the agent waits for an approval; otherwise it is accepted and changes nothing.

An adapter declares the types it can send (its capabilities). Agent Bridge shows them in Settings → Integrations, and does not refuse other types from an adapter that declared fewer.

## The answer

`202 Accepted` with a receipt:

```json
{ "status": "accepted", "event_id": "5b0f9b6e-…", "state": "waiting_for_approval" }
```

| `status` | Meaning |
|---|---|
| `accepted` | Applied and recorded in the journal. |
| `unchanged` | Valid, but it changed nothing (the same state again), so nothing was recorded. |
| `duplicate` | An event with this `event_id` was received for this run before. |
| `stale` | Its `sequence` is not above the last one applied for this run: it arrived late and does not change the state. |

`state` is the agent's state after the event.

Errors: `400` (invalid event or protocol version), `401` (credential missing, unknown or ended: `credential_expired`), `403` (`binding_mismatch`), `413`, `429` (more than 20 events a second, bursts of 40, with `Retry-After`).

## Agent state

For each run, Agent Bridge keeps in memory the state the adapter last reported, with where it came from:

```json
{
  "state": "waiting_for_approval",
  "source": "adapter",
  "adapter": "claude-code",
  "execution_id": "430b0755-…",
  "last_event": "approval_requested",
  "received_at": 1765100000120,
  "reported_at": 1765100000000,
  "valid_until": 1765100900120,
  "freshness": "fresh"
}
```

It is returned as `agent` and `agent_state` on sessions and supervision rows, apart from the process state (running, exited…) and the terminal activity (printing, silent, unread), which Agent Bridge observes itself. The three are never merged: a process can run while its agent says nothing, and an agent can say it waits for input while its terminal prints.

- **Freshness.** A report becomes `stale` 15 minutes after it was received (`valid_until`). The state and the event it came from are still shown, unchanged and marked as old, and no notification rule fires on it. Staleness only says that nothing confirmed the state for that long: Agent Bridge never turns it into an interruption, an end or any other state, and never sends an event the agent did not send. A turn interrupted by an agent that reports nothing for it (Claude Code runs no hook, Codex no `notify`) therefore stays "turn running" or at the state before it, fresh at first, then stale.
- **Back to unknown.** The state is `unknown`, with `agent` empty, when no adapter has reported for the run, when the run ends, when the adapter is turned off, after `agent_connected` or `agent_disconnected`, and when Agent Bridge restarts. A new run of a session starts unknown: an event from an earlier run can never become the state of a new one, because its credential ended with its run.
- **Order.** Agent Bridge applies events in the order it receives them. With `sequence`, a late event is answered `stale` and ignored, so the state never goes back to something older. Without `sequence`, the last event received wins.
- **Duplicates.** The last 1,024 event ids of each run are remembered; an event sent twice is applied once.

Each accepted event that changes something is recorded in the [supervision journal](supervision-events.md) as `agent_<type>` (for example `agent_approval_requested`), category `agent`, source `adapter`, with the adapter, the run and `detail`. Notification rules on agent events are off until you turn them on in Settings → Supervision; they only inform, and clicking one opens the session's terminal.

## When Agent Bridge is not there

An adapter must never slow its agent down or make it fail because Agent Bridge is stopped, restarting, busy, or answering something unexpected:

- send with a short timeout (the built-in adapters and the SDKs use 2 seconds);
- ignore every error, including `401`, `429` and malformed answers;
- do not retry in a loop and do not keep a queue on disk: an event that could not be sent is lost, and the state shown in Agent Bridge returns to unknown or becomes stale;
- never write to the agent's output.

`agent-bridge adapter hook` and `adapter notify`, which the built-in adapters use, exit with code 0 and print nothing whatever happens. They give up on Agent Bridge after about two seconds: Agent Bridge stopped, a closed port, a server that never answers, malformed answers, `401`, `429` or another protocol version (EXT-25). Since v1.0.0-rc.3 they read the one JSON value they are given without waiting for the end of their input, and end at most four seconds after they start, even when the agent keeps their input open or the system holds them up (RC3-14).

## Versions

The protocol version is `1.0`, given as `adapter_protocol_version` by `GET /info`. A minor version may add event types, `detail` values or optional fields; an adapter written for 1.0 keeps working. A major version would be announced with a release and the earlier one accepted beside it for at least one release.
