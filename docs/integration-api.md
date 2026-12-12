# Integration API

Agent Bridge has an API for programs you run yourself on the same computer: a status bar, a script, a dashboard, an adapter for an agent. It lets them read what Agent Bridge knows about projects, working trees, sessions, runs and events, follow events as they happen, and, for adapters only, report what an agent is doing.

It is read-only apart from that report. It cannot start or stop a session, type into a terminal, read what a terminal prints, run a command or a Git operation, change a setting, read environment variables or credentials, approve anything an agent asks, or create a token. The interface and the `agent-bridge` command keep doing those through the internal API, which integration tokens cannot use.

- Base URL: `http://127.0.0.1:<port>/api/integrations/v1` (default port 7432). Agent Bridge listens on the loopback interface only.
- Authentication: `Authorization: Bearer <token>` with an [integration token](api-authentication.md). Never in the URL.
- Permissions: each route needs one [scope](api-permissions.md), and a token sees only the [resources](api-permissions.md#resources) it was given.
- Format: JSON, UTF-8. Times are milliseconds since 1970 (UTC). Identifiers are UUIDs.
- Contract: [`api/openapi.yaml`](../api/openapi.yaml) (OpenAPI 3.1). CI checks that it lists exactly the routes the daemon answers and that real responses match its schemas.
- Clients: the [Rust SDK](sdk-rust.md), the [TypeScript SDK](sdk-typescript.md) and the [command line](#command-line). Any HTTP client works.

Browsers are refused: a request with an `Origin` header or any `Sec-Fetch-*` header gets `403 browser_requests_refused`, so a web page you visit cannot use a token even if it learns one. See [integration-security.md](integration-security.md).

## Versions

`GET /info` answers without any scope:

```json
{
  "product": "Agent Bridge",
  "product_version": "1.0.0-rc.1",
  "api_version": "1.1",
  "api_versions": ["1.0", "1.1"],
  "adapter_protocol_version": "1.0",
  "caller": {
    "kind": "integration_token",
    "token_id": "3f9a51c07e2b8d14",
    "name": "Status bar",
    "scopes": ["sessions:read", "events:read"],
    "resources": { "kind": "all" },
    "expires_at": 1788739200000
  }
}
```

- `api_version` is the newest version this Agent Bridge speaks, `major.minor`; `api_versions` lists every version a client may ask for. A client asks for one with the `Agent-Bridge-API-Version` header; without it, the answers are those of 1.0. A version this Agent Bridge does not speak gets `400 unsupported_api_version`.
- A minor version only adds: new routes, new optional parameters, new fields in responses, new event kinds, new values in fields documented as open (event `kind`, `agent_state` details). A major version may remove or change meaning; it would get a new base path (`/api/integrations/v2`), with the old one kept beside it for at least one release.
- Clients should ignore fields they do not know and check that the major version is the one they were written for. Both SDKs do (`check_compatible` / `checkCompatible`).
- `adapter_protocol_version` follows the same rule for [adapter events](adapter-protocol.md).

### Version 1.1

Version 1.1 (v0.5.1) changes what `/events`, `/events/stream` and `/notifications` give a token limited to some resources, because the sequences of 1.0 count every event of the computer and told such a token how much happened elsewhere ([event stream security](event-stream-security.md#what-a-token-can-learn)). It is the one exception to the rule above, made to close that leak; everything else is as in 1.0.

| | 1.0 | 1.1 |
|---|---|---|
| Event page | `{ events, before, after, more, latest }` with sequences | `{ events, before_id, after_id, more }` with event ids |
| Paging | `after`, `before` (sequences) | `after_id`, `before_id` (ids); `after`, `before` still for tokens that reach every resource |
| `sequence` in events, `event_sequence` in notifications | always | only for tokens that reach every resource |
| Notification page | `{ items, before, more }` | `{ items, before_id, more }` |
| Stream event `id`, `Last-Event-ID` | the sequence | the event's id |
| Stream `ready` | `{ "after": n }` | `{ "after_id": id }`: the resume point given, or the newest event within reach (`null` if none), so a client that reconnects before receiving any event misses nothing |
| `resync_required` | with `oldest` and `latest` | with `reason` only |

- A token that reaches every resource may keep speaking 1.0; nothing changes for it.
- A token limited to some resources must send `Agent-Bridge-API-Version: 1.1` on these three routes; otherwise it gets `400 api_version_required`. It cannot page with a sequence (`400 invalid_cursor`).
- An id given as a cursor that is no longer kept, or that the token does not reach, gets `410 cursor_unknown`; read the newest page and go on from there.
- The SDKs of v0.5.1 and the command line speak 1.1. The SDKs of v0.5.0 speak 1.0: with a token that reaches every resource they keep working against v0.5.1; with a limited token, their event and notification calls get `api_version_required` (checked with the published v0.5.0 packages, HARD-31).

This is a contract for 1.x of the API, not a promise that Agent Bridge itself is stable: the product is still before 1.0, and a later 0.x release may start API 2.0 if it has to, with 1.0 kept beside it.

`GET /capabilities` lists every route with the scope it needs and whether the caller may use it, and every scope with whether the caller has it, so a program can see what it can do without trying.

## Routes

| Method and path | Scope | Answer |
|---|---|---|
| `GET /info` | none | Versions and the caller |
| `GET /capabilities` | none | Routes and scopes the caller may use |
| `GET /projects` | `projects:read` | `{ "items": [Project] }` |
| `GET /projects/{id}` | `projects:read` | Project |
| `GET /repositories` | `repositories:read` | `{ "items": [Repository] }` |
| `GET /repositories/{id}` | `repositories:read` | Repository |
| `GET /worktrees?project_id=` | `worktrees:read` | `{ "items": [Worktree] }` |
| `GET /worktrees/{id}` | `worktrees:read` | Worktree |
| `GET /worktrees/{id}/status` | `git:status:read` | Branch, upstream, ahead and behind, and counts of changed, staged, unstaged, untracked and conflicted files |
| `GET /sessions?project_id=&worktree_id=&status=` | `sessions:read` | `{ "items": [Session] }` |
| `GET /sessions/{id}` | `sessions:read` | Session |
| `GET /sessions/{id}/executions?limit=` | `executions:read` | `{ "items": [Execution] }`, newest first, at most 200 |
| `GET /sessions/{id}/metrics?range=5m\|1h` | `metrics:read` | CPU and memory samples |
| `GET /events` | `events:read` | A page of events, see below |
| `GET /events/stream` | `events:read` | Server-sent events, see below |
| `GET /notifications?before=&before_id=&limit=&unread=&session_id=&severity=` | `notifications:read` | `{ "items": [Notification], "before": n, "more": bool }` (1.0) or `{ "items", "before_id", "more" }` (1.1) |
| `POST /agent-events` | adapter credential only | A receipt, see [adapter-protocol.md](adapter-protocol.md) |

What the responses hold is limited on purpose:

- a session has its name, project, working tree, profile name, program name (without its folder), process state, terminal activity, current run, exit code, and the [state its agent reported](adapter-protocol.md#agent-state) with where it came from; never its arguments, environment, terminal contents or saved screen. A token limited to one run sees the session only while that run is its latest: once the session starts another run, the session, its metrics and the later runs answer `404` to it ([permissions](api-permissions.md#resources));
- a working tree status has counts (staged, unstaged, untracked, conflicted), never file names or diffs;
- an event has its kind, category, severity, time, the session, run, project and working tree it concerns, a short summary and the fields its kind defines; never terminal output or anything an agent was asked.

Git status is read through the same shared, limited Git reads the interface uses, at background priority: an integration cannot start more Git processes than the interface would, and it never delays a read you asked for in the interface.

## Events

`GET /events` reads the [supervision journal](supervision-events.md).

| Parameter | Meaning |
|---|---|
| `after_id=<id>` (1.1), `after=<sequence>` | Events after this one, oldest first. Use it to catch up. |
| `before_id=<id>` (1.1), `before=<sequence>` | Events before this one, newest first. Use it to page back. |
| none of them | The newest events, newest first. |
| `limit` | 1 to 500, default 100. |
| `project_id`, `worktree_id`, `session_id`, `execution_id` | Only events about this resource. |
| `category`, `severity`, `kind` | Comma-separated lists. |
| `since`, `until` | Times in milliseconds. |
| `q` | Text in the summary. |

Give one cursor at most. In 1.1 the answer is `{ "events": [...], "before_id": id, "after_id": id, "more": bool }`; read on with `after_id=<after_id>` (or `before_id=<before_id>`) while `more` is true. In 1.0 it is `{ "events": [...], "before": n, "after": n, "more": bool, "latest": n }`, read on with `after` or `before`; `latest` is the newest sequence in the journal. `more` is true when another page follows in the same direction, including after a page of the largest size (before v0.5.1, a page of 500 events always said `false`).

Sequences only increase, across the whole journal; they are given only to tokens that reach every resource. Events older than the retention period (Settings → Supervision, 30 days by default) are deleted.

## Following events

`GET /events/stream` takes the same filters as `/events` (not `before`, `before_id`, `q` or `limit`) and answers `text/event-stream`. In 1.1:

```
event: ready
data: {"after_id":"0b6f1c2e-9a43-4d1b-8f7e-2c5d9e4a1b37"}

event: supervision_event
id: 6a2d4f80-3c1e-4b9a-a7d2-91e0c5b8f346
data: {"id":"6a2d4f80-3c1e-4b9a-a7d2-91e0c5b8f346","kind":"agent_approval_requested","category":"agent","source":"adapter",...}

: heartbeat
```

In 1.0, `ready` is `{"after": n}` and each event's `id` is its sequence.

- To resume, pass the last `id` you received in the `Last-Event-ID` header, or as `after_id=` (1.1) or `after=` (1.0). Agent Bridge first sends what you missed, from the journal, then follows live. Without a resume point, it starts with the next event; `ready` then names the newest event within reach, so resuming from it after an early disconnection misses nothing.
- `resync_required` means Agent Bridge cannot promise you missed nothing: the resume point is gone (`cursor_expired`), ahead of the journal (`cursor_ahead`, after the database was restored) or not within reach (`cursor_unknown`), in which case the stream goes on from now; retention deleted events during the replay (`retention_gap`), in which case the replay goes on; or the journal could not be read (`read_failed`), in which case the stream ends. Read what you need with `GET /events` and replace what you held.
- The stream ends with `token_revoked` (the token was revoked, or the adapter's run ended), `token_expired` (within about a second of the token's expiry), `too_slow` (the client left 64 events unread for 60 seconds) or `shutdown` (Agent Bridge stops). Once the token is revoked or expired, nothing is sent but that last message. See [event stream security](event-stream-security.md).
- A comment line is sent every 15 seconds so that a client can tell a quiet stream from a dead one.

Delivery is at least once in order, not exactly once: after a reconnection you can receive an event you already had. Keep the ids (or, with 1.0, the highest `sequence`) you processed and skip what you already had. Events are never sent out of order within a stream.

A client that stops reading is not waited for. Each subscription has a buffer of 64 events; when it is full Agent Bridge waits for room until the token is revoked or expires, Agent Bridge stops, or 60 seconds pass without progress, and then ends the subscription. If a client falls behind the live events, Agent Bridge reads what it missed from the database instead of keeping it in memory. Neither the journal, the terminals nor other clients wait for it (EXT-10, S-13, S-14).

At most 10 subscriptions are open per token and 100 in all.

## Errors

Errors have a status code and a body:

```json
{ "error": { "code": "insufficient_scope", "message": "this token does not have the events:read scope" } }
```

| Status | Codes |
|---|---|
| 400 | `invalid_filter`, `invalid_query`, `invalid_cursor`, `invalid_format`, `invalid_agent_event`, `unsupported_protocol_version`, `unsupported_api_version`, `api_version_required` |
| 401 | `missing_token`, `invalid_token`, `token_expired`, `token_revoked`, `credential_expired` |
| 403 | `insufficient_scope`, `browser_requests_refused`, `browser_session_refused`, `binding_mismatch` |
| 404 | `not_found`: the resource does not exist **or the token may not see it**; the two are not told apart |
| 408 | `timeout`: the request body did not arrive within 30 seconds |
| 410 | `cursor_unknown`: the event or notification given as a cursor is no longer kept or is not within the token's reach |
| 413 | `payload_too_large` |
| 429 | `rate_limited`, `too_many_concurrent_requests`, `too_many_subscriptions`, `integration_api_busy`, with `Retry-After` in seconds |
| 504 | `timeout`: the answer took more than 30 seconds |

Codes are stable within a major version; messages are for people and may change.

## Limits

Limits protect the terminals and the interface from a busy or broken integration. A request over a limit is refused at once with `429` and `Retry-After`, after its body has been read so that the client gets the answer instead of a reset connection; nothing queues.

| Limit | Value |
|---|---|
| Reads per caller | 50 a second, bursts of 100 |
| Adapter events per run | 20 a second, bursts of 40 |
| Requests at once | 8 per caller, 64 in all |
| Subscriptions | 10 per token, 100 in all |
| Request size | 4 KiB for reads, 64 KiB for an adapter event |
| Page size | events 100 (at most 500), notifications 50 (at most 200), runs 50 (at most 200) |
| Time per request | 30 seconds |
| Tokens | 200; registered integrations: 50 |

The rate of each caller is counted in a bucket that is forgotten once it is full again (at most a second after the caller's last request, swept at most once a second), so the number of buckets follows the callers active in the last second, not every token or run ever seen. `GET /api/v1/status` (internal API) reports, under `integrations`, the open subscriptions and `limits.requests_running` and `limits.rate_buckets`; S-14 checks that they return to zero once the load stops.

S-13 in the [runtime qualification](runtime-qualification.md) prints 100,000 lines in a terminal while three clients read through a token as fast as they are allowed, three subscriptions follow the journal, a fourth stops reading and an adapter reports 15 events a second: the output arrives complete, in order and as fast as without them, and typed input reaches the agent once each, in order.

## Command line

The `agent-bridge` command reads through this API with the token in the daemon's discovery file, which may read everything; you do not need a token for it. Commands that print data take `--json` for output meant for programs; for reads the JSON is the API's own answer, so it follows the same versioning.

| Command | What it does |
|---|---|
| `projects list` | Projects |
| `sessions list [--project ID] [--worktree ID] [--status S]` | Sessions with process, terminal and reported agent state |
| `sessions show ID` | One session |
| `worktrees list [--project ID]`, `worktrees status ID` | Working trees and their change counts |
| `events list [--project\|--worktree\|--session ID] [--category C] [--severity S] [--kind K] [--after EVENT_ID\|--before EVENT_ID] [--limit N]` | Events, 50 by default, through API 1.1 |
| `events watch [filters] [--after EVENT_ID]` | Follows events until Ctrl+C |
| `notifications list [--unread] [--limit N]` | Notifications |
| `token create --name N --scope S[,S] [--project ID]... [--expires-in-days D\|--no-expiry]` | Creates a token and prints its secret once |
| `token list`, `token revoke ID` | Tokens |
| `token scopes` | The scopes a token can be given, and what each allows |
| `integrations list`, `integrations inspect ID` | Adapters and registered integrations |
| `integrations enable ID [--yes]`, `integrations disable ID` | Turns one on (after showing what changes) or off |
| `integrations add FILE`, `integrations remove ID [--yes]` | Registers an integration from its manifest, or removes it |
| `profiles export ID [--output FILE]`, `profiles export ID --custom [--arg N]... [--value NAME]... [--omit NAME]... [--program-path] [--without-adapter] [--yes]`, `profiles import FILE [--yes]` | [Portable profiles](profile-format.md): portable by default, or a custom export of the fields you pick |

Exit codes: `0` success, `1` error, `2` wrong usage, `3` Agent Bridge is not running, `4` not found, `5` refused (a conflict, a missing confirmation, a limit). Token, integration and profile commands go through the internal API with the daemon's owner token: an integration token can never run them.

`token create` never takes a secret as an argument, and the secret it prints is never written to a log or the shell's history by Agent Bridge. Copy it into the program that needs it and nowhere else.
