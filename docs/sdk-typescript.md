# TypeScript SDK

`@agent-bridge/sdk` is a TypeScript client for the [integration API](integration-api.md), version 1, for Node.js 20.3 or later. It reads projects, working trees, sessions, runs, metrics, events and notifications with an integration token, follows events as they happen, and sends [adapter events](adapter-protocol.md) with a run's credential. It has no runtime dependencies, ships ES modules with type declarations, and keeps nothing between runs (no files, no `localStorage`).

It is for programs on your computer. Web pages cannot use it: Agent Bridge refuses requests that browsers send, whatever the token.

## Distribution

The package is **not published on npm**, and the `@agent-bridge` scope on npm is not reserved by this project. Each release of Agent Bridge attaches it:

- `agent-bridge-sdk-<version>.tgz`: the package exactly as `npm pack` makes it, with `dist/` built;
- its SHA-256 in the release's `SHA256SUMS`, and a GitHub build provenance attestation (`gh attestation verify agent-bridge-sdk-0.5.1.tgz --repo OmegaMc1331/agent-bridge`).

The SDK's version is the version of Agent Bridge it was released with. It works with any Agent Bridge that answers API version 1.x.

```sh
sha256sum -c SHA256SUMS --ignore-missing
npm install ./agent-bridge-sdk-0.5.1.tgz
```

npm records the file in your `package.json` (`"@agent-bridge/sdk": "file:agent-bridge-sdk-0.5.1.tgz"`); keep the file with your project. To build it yourself instead: `npm ci && npm run build && npm pack` in `sdk/typescript`.

Installing Agent Bridge itself never needs Node.js; only programs you write with the SDK do.

## Reading

```ts
import { AgentBridgeClient } from "@agent-bridge/sdk";

const client = new AgentBridgeClient({ baseUrl: "http://127.0.0.1:7432", token: process.env.AGENT_BRIDGE_TOKEN! });
// Or AgentBridgeClient.fromEnvironment(), which reads AGENT_BRIDGE_URL and AGENT_BRIDGE_TOKEN.
const info = await client.checkCompatible(); // throws kind "incompatible" on API 2.x
console.log(`Agent Bridge ${info.product_version}`);

for (const session of await client.sessions({ status: "running" })) {
  console.log(session.name, session.agent_state);
}

const page = await client.events({ categories: ["agent"] }, { latest: true }, 50);
for await (const event of client.eventsAfter({}, 1200)) {
  console.log(event.sequence, event.kind); // every event after 1200, oldest first
}
```

| Method | Route |
|---|---|
| `info`, `checkCompatible`, `capabilities` | `/info`, `/capabilities` |
| `projects`, `project(id)` | `/projects` |
| `repositories`, `repository(id)` | `/repositories` |
| `worktrees(filter)`, `worktree(id)`, `worktreeStatus(id)` | `/worktrees` |
| `sessions(filter)`, `session(id)`, `executions(id, limit)`, `metrics(id, range)` | `/sessions` |
| `events(filter, cursor, limit)`, `eventsAfter(filter, after)` | `/events` |
| `notifications(filter)` | `/notifications` |
| `subscribe(filter, { after, signal })` | `/events/stream` |

Every method takes an optional `{ signal }` to cancel it.

## Following events

```ts
const events = await client.subscribe({ categories: ["process", "agent"] });
for (;;) {
  try {
    for await (const item of events) {
      if (item.type === "event") console.log(item.event.kind, item.event.summary);
      if (item.type === "resync_required") console.log(`resync from ${item.latest}`);
    }
    break; // the stream ended: token revoked or Agent Bridge stopped
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await events.reconnect(); // resumes after events.lastSequence
  }
}
```

Items are `ready`, `event`, `resync_required` (the events to resume from are gone: read what you need again), `token_revoked` and `shutdown`. A subscription never reconnects by itself; `reconnect()` resumes after the last event received, and Agent Bridge sends what was missed first. Delivery is at least once: skip events at or below the last sequence you processed. `close()` ends it.

## Reporting as an adapter

```ts
import { AdapterClient } from "@agent-bridge/sdk";

let adapter: AdapterClient | undefined;
try {
  adapter = AdapterClient.fromEnvironment();
} catch {
  // Not started by Agent Bridge with an adapter turned on.
}
await adapter?.send({ eventType: "approval_requested", detail: "tool_permission" }).catch(() => undefined);
```

`fromEnvironment` reads the five variables Agent Bridge gives a run. Requests time out after 2 seconds. `send` makes a new event id and a growing sequence for each event; pass `{ eventId, sequence }` to choose them. Ignore errors: see [developing-an-adapter.md](developing-an-adapter.md).

## Errors

Every failure is an `AgentBridgeError` with:

- `kind`: `invalid_url`, `invalid_input`, `unavailable`, `timeout`, `unauthorized` (401), `forbidden` (403), `not_found` (404), `rate_limited` (429), `rejected` (400, 413, 415, 422), `server` (5xx), `protocol` (an answer the API does not define), `incompatible` (another major version) or `aborted`;
- `status`, the HTTP status, and `code`, the API's error code, when there is one;
- `retryAfter`, in seconds, for `rate_limited`.

Requests time out after 10 seconds by default (`timeoutMs`).

## Guarantees

- The token is kept in a private class field: it is not in `JSON.stringify(client)`, `console.log(client)`, URLs or error messages, and the SDK logs nothing.
- Only loopback `http` addresses with a port are accepted.
- Inputs are checked before a request is made (identifiers, limits, ranges).
- Responses are checked against API 1.0; fields a later 1.x adds are kept, and open names are typed as strings.

## Tests

`npm test` in `sdk/typescript` runs the unit tests and, with `AGENT_BRIDGE_BIN` and `AGENT_BRIDGE_FIXTURE` set, the SDK against a real Agent Bridge started in a temporary folder. `examples/sdk-consumers/check.mjs` installs the packed `.tgz` in a separate project, type-checks it against the declarations the package ships, and runs it against a real Agent Bridge; CI runs it on Linux, Windows and macOS, and the release workflow runs it again on the published package and binary (EXT-16).
