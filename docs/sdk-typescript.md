# TypeScript SDK

`@agent-bridge/sdk` is a TypeScript client for the [integration API](integration-api.md), for Node.js 20.3 or later. It reads projects, working trees, sessions, runs, metrics, events and notifications with a [token](api-authentication.md), follows events as they happen, and sends [adapter events](adapter-protocol.md). It has no runtime dependencies and ships ES modules with type declarations.

It is for programs on your computer. Web pages cannot use it: Agent Bridge refuses what browsers send, whatever the token.

<a id="distribution"></a>
## Install

The package is **not on npm**, and this project does not own the `@agent-bridge` scope there: do not install it by name. Each [release](https://github.com/OmegaMc1331/agent-bridge/releases/latest) attaches it as `agent-bridge-sdk-<version>.tgz`, with its SHA-256 in `SHA256SUMS`:

```sh
sha256sum -c SHA256SUMS --ignore-missing
npm install ./agent-bridge-sdk-1.0.1.tgz
```

npm records the file in your `package.json`, so keep it with your project.

The SDK speaks version 1.1 of the API. It works with Agent Bridge v0.5.1 and later ([compatibility](public-contracts.md#sdk-compatibility)).

<a id="reading"></a>
## Read

```ts
import { AgentBridgeClient } from "@agent-bridge/sdk";

const client = new AgentBridgeClient({ baseUrl: "http://127.0.0.1:7432", token: process.env.AGENT_BRIDGE_TOKEN! });
// Or AgentBridgeClient.fromEnvironment(), which reads AGENT_BRIDGE_URL and AGENT_BRIDGE_TOKEN.
const info = await client.checkCompatible(); // throws kind "incompatible" with another major version
console.log(`Agent Bridge ${info.product_version}`);

for (const session of await client.sessions({ status: "running" })) {
  console.log(session.name, session.agent_state);
}

const newest = await client.events({ categories: ["agent"] }, { latest: true }, 50);
const oldest = newest.events.at(-1);
if (oldest) {
  // Every event after this one, oldest first, page after page.
  for await (const event of client.eventsAfter({}, oldest.id)) {
    console.log(event.id, event.kind);
  }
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

Cursors are event ids. `event.sequence` is absent for a token limited to some resources ([why](integration-api.md#version-11)). The read methods take an optional `{ signal }` to cancel them.

<a id="following-events"></a>
## Follow events

```ts
import { AgentBridgeClient } from "@agent-bridge/sdk";

const client = AgentBridgeClient.fromEnvironment();
const events = await client.subscribe({ categories: ["process", "agent"] });
for (;;) {
  try {
    for await (const item of events) {
      if (item.type === "event") console.log(item.event.kind, item.event.summary);
      // Some events may be missing: read what you need again.
      if (item.type === "resync_required") console.log(`read again (${item.reason})`);
    }
    break; // the token ended, Agent Bridge stopped, or this program read too slowly
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await events.reconnect(); // resumes after events.lastEventId
  }
}
```

Items are `ready`, `event`, `resync_required`, and those that end the stream: `token_revoked`, `token_expired`, `too_slow` and `shutdown`. A subscription never reconnects by itself. `reconnect()` resumes after the last event received, and Agent Bridge first sends what was missed. An event can arrive twice: skip the ids you have already processed. `close()` ends the subscription.

<a id="reporting-as-an-adapter"></a>
## Report as an adapter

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

`fromEnvironment` reads the five variables that Agent Bridge gives a run. `send` makes a new event id and a growing sequence each time; pass `{ eventId, sequence }` to choose them. Requests time out after 2 seconds. Ignore errors, as [developing an adapter](developing-an-adapter.md#5-handle-errors-by-ignoring-them) explains.

## Errors

Every failure is an `AgentBridgeError` with:

- `kind`: `invalid_url`, `invalid_input`, `unavailable`, `timeout`, `unauthorized` (401), `forbidden` (403), `not_found` (404), `rate_limited` (429), `rejected` (400, 413, 415, 422), `server` (5xx), `protocol` (an answer that the API does not define), `incompatible` (another major version) or `aborted`;
- `status`, the HTTP status, and `code`, the API's error code, when there is one;
- `retryAfter`, in seconds, for `rate_limited`.

Requests time out after 10 seconds by default (`timeoutMs`).

## Guarantees

- The token is kept in a private field. It does not appear when the client is printed or serialised, nor in addresses or error messages, and the SDK writes no log.
- Only loopback `http` addresses with a port are accepted.
- Fields that a later 1.x adds are kept, and open names are typed as strings.

<a id="tests"></a>
A complete program is in [`examples/sdk-consumers/typescript`](../examples/sdk-consumers).
