# @agent-bridge/sdk

A TypeScript client for the local integration API of Agent Bridge, version 1,
for Node.js 20.3 or later. It has no runtime dependencies and keeps nothing
between runs.

It talks only to Agent Bridge on the same computer, over the loopback
interface, with an integration token created in Agent Bridge (Settings →
API Tokens, or `agent-bridge token create`). Adapters use the credential
Agent Bridge gives the run instead. Web pages cannot use the API: Agent
Bridge refuses requests that browsers send.

This package is not published on npm, and the `@agent-bridge` scope there is
not reserved by this project. Each release of Agent Bridge attaches the built
package as `agent-bridge-sdk-<version>.tgz`, listed in the release's
`SHA256SUMS` and covered by its build provenance attestation. Install it from
the file:

```sh
npm install ./agent-bridge-sdk-0.5.1.tgz
```

or build it from the repository (`npm ci && npm run build` in
`sdk/typescript`) and depend on the folder.

## Read and follow

```ts
import { AgentBridgeClient } from "@agent-bridge/sdk";

const client = new AgentBridgeClient({
  baseUrl: "http://127.0.0.1:7432",
  token: process.env.AGENT_BRIDGE_TOKEN!,
});
await client.checkCompatible();
for (const session of await client.sessions()) {
  console.log(session.name, session.status, session.agent_state);
}

const events = await client.subscribe({ categories: ["process", "agent"] });
for (;;) {
  try {
    for await (const item of events) {
      if (item.type === "event") console.log(item.event.kind, item.event.summary);
    }
    break; // the stream ended normally (token revoked or Agent Bridge stopped)
  } catch {
    await events.reconnect(); // resumes after the last event received
  }
}
```

## Report as an adapter

```ts
import { AdapterClient } from "@agent-bridge/sdk";

// Reads AGENT_BRIDGE_URL, AGENT_BRIDGE_ADAPTER_TOKEN, AGENT_BRIDGE_ADAPTER,
// AGENT_BRIDGE_SESSION_ID and AGENT_BRIDGE_EXECUTION_ID.
const adapter = AdapterClient.fromEnvironment();
await adapter.send({ eventType: "turn_started" });
await adapter.send({ eventType: "approval_requested", detail: "tool_permission" });
```

## Behaviour

- Only `http://127.0.0.1`, `http://localhost` and `http://[::1]` addresses
  with a port are accepted.
- The token is kept in a private field: it does not appear when the client
  is printed or serialised, nor in URLs or error messages.
- Every failure is an `AgentBridgeError` with a `kind`: `unauthorized`,
  `forbidden`, `not_found`, `rate_limited` (with `retryAfter`), `rejected`,
  `server`, `unavailable`, `timeout`, `protocol`, `incompatible`, `aborted`,
  `invalid_url` or `invalid_input`, plus the HTTP `status` and the API's
  `code` when there is one.
- Every method takes an optional `AbortSignal`. Requests time out after 10
  seconds by default (`timeoutMs`); adapter requests after 2 seconds.
- Fields added by a later minor version are kept; names (kinds, states,
  statuses) are typed as strings.
- A subscription never reconnects by itself.
- The client speaks version 1.1 of the API (Agent Bridge 0.5.1 and later): it
  pages and resumes with event ids (`{ before: id }`, `{ after: id }`,
  `subscription.lastEventId`). `event.sequence` is absent for a token limited
  to some resources, since sequences count every event of the computer.

See `docs/integration-api.md`, `docs/developing-an-adapter.md` and
`api/openapi.yaml` in the repository.

## Tests

`npm test` runs the unit tests. With `AGENT_BRIDGE_BIN` set to an
`agent-bridge` binary and `AGENT_BRIDGE_FIXTURE` to the test agent
(`cargo build -p agent-bridge -p bridge-fixture`), it also runs the SDK
against a real Agent Bridge started in a temporary folder.
