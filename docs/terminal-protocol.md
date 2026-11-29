# Terminal protocol

The browser talks to the daemon over two WebSocket endpoints. Both use the subprotocol `agent-bridge.v1` and are subject to the same Host, Origin and token checks as the REST API (see [security.md](security.md)).

## Authentication

Browsers cannot set headers on a WebSocket handshake, so the token travels in the subprotocol list:

```
Sec-WebSocket-Protocol: agent-bridge.v1, auth.<token>
```

The server answers with `Sec-WebSocket-Protocol: agent-bridge.v1` only; the token is never echoed. Non-browser clients may send `Authorization: Bearer <token>` instead.

## `/ws/v1/sessions/{id}`: a terminal

### Server to client

**Binary frames** carry terminal bytes. Integers are big-endian.

| Type | Layout | Meaning |
|---|---|---|
| `0x01` output | `u8 type`, `u64 offset`, `bytes` | Raw PTY output. `offset` is the absolute position of the first byte since the session started. Frames are contiguous: each starts where the previous one ended. |
| `0x02` snapshot | `u8 type`, `u64 sequence`, `u16 cols`, `u16 rows`, `bytes` | The complete terminal state as escape sequences, to be written into a **freshly reset** terminal of `cols × rows`. Output continues from offset `sequence`. |

**Text frames** are JSON objects with a `type`:

| `type` | Fields | When |
|---|---|---|
| `attached` | `client_id`, `controller`, `status`, `pid`, `cols`, `rows` | First message after the handshake. |
| `resize` | `cols`, `rows` | The terminal was resized. It is sent after all output produced at the old size, so the client can apply it in order. |
| `control` | `controller` | This client gained or lost control. |
| `status` | `status: "stopping"` | A stop was requested. |
| `exit` | `status`, `exit_code`, `exit_signal` (and `error` for stored sessions) | The process ended and all its output has been sent. The server then closes with code 1000. |
| `error` | `code`, `message` | A request was refused, for example `not_controller` when a view-only client types or resizes, or `invalid_message`. |
| `pong` | | Reply to `ping`. |

When Agent Bridge shuts down, the socket is closed with code 1001.

### Client to server

- **Binary frames**: keyboard input, sent to the PTY as-is. Only the controller's input is written; other clients get `error` `not_controller`.
- **Text frames**:
  - `{"type": "resize", "cols": C, "rows": R}`: resize the PTY (controller only). Sizes are clamped to 2–1000 columns and 1–500 rows.
  - `{"type": "take_control"}`: become the controller.
  - `{"type": "resync"}`: ask for a fresh snapshot.
  - `{"type": "ping"}`.

Client messages are limited to 1 MiB.

### Attaching

1. The server sends `attached`, then a snapshot frame, then output frames from the snapshot's sequence onwards.
2. If the session is not running (exited, failed or interrupted), the server sends `attached` with `client_id: null`, the last stored snapshot if there is one, an `exit` message, and closes the socket. This is how a finished session still shows its last screen.

The snapshot reproduces everything a terminal needs to continue exactly where the agent is: scrollback, the primary and alternate screen buffers, colours and attributes, cursor position, shape and visibility, saved cursors, scrolling regions, tab stops, character sets, and the input modes that change what keys send (application cursor keys and keypad, bracketed paste, mouse tracking and encoding, focus reporting). Sequences xterm.js does not implement (`DECRSPS`, `CTC`, 8-bit C1 controls) are rewritten into equivalents it understands. Blank cells at the end of a row are not written, so a restored row holds only its text, as the original did: copying a selection gives no trailing spaces, and narrowing the terminal later reflows it like the original. The one exception is the bottom row of a completely full screen, which keeps its blank cells.

### Flow control and bounded memory

- Each session keeps the latest **1 MiB** of output in a ring. A client reads from the ring at its own offset, at most 4 × 64 KiB per turn before the server checks for other events. The daemon never buffers output per client.
- If a client falls so far behind that its offset has left the ring, it gets a **new snapshot** instead of the lost bytes. A slow tab therefore costs no memory and cannot slow the agent or other tabs.
- The browser checks every frame's offset. A repeated range is trimmed; a gap triggers a `resync`.
- The browser also limits what is waiting to be drawn by xterm.js. If more than 4 MiB of output (not counting a snapshot) is queued, it stops writing, waits until the queue drains to 1 MiB, and asks for a `resync`. A flooding agent therefore cannot freeze the page.

### Reconnecting

A dropped socket is reopened with exponential backoff (250 ms, doubling, at most 5 s). The new attachment starts with a snapshot, so the screen is restored exactly, including any output produced while the tab was disconnected. Reloading the page works the same way.

## `/ws/v1/events`: application events

The server sends JSON messages:

| `type` | Fields |
|---|---|
| `hello` | `version` |
| `session_updated` | `session`, the same object `GET /api/v1/sessions/{id}` returns |
| `session_deleted` | `id` |
| `projects_changed` | |
| `profiles_changed` | |
| `resync` | The client missed events and should reload its lists. |
| `shutdown` | Agent Bridge is stopping; the socket then closes with code 1001. |

The client may send `{"type": "ping"}` and receives `{"type": "pong"}`. The web interface reconnects with the same backoff; after a `shutdown` it polls every 2 seconds and shows a "stopped" screen until Agent Bridge is back.

## REST API

All endpoints are under `/api/v1`, take and return JSON, and require a token except `GET /health` and `POST /auth/exchange`.

| Method and path | Purpose |
|---|---|
| `GET /health` | Liveness (`{"service":"agent-bridge","status":"ok"}`). |
| `POST /auth/launch-code` | Issue a one-time browser sign-in code (CLI token only). |
| `POST /auth/exchange` | Exchange a launch code for a browser token. |
| `POST /auth/logout` | Revoke the calling browser token. |
| `GET /status` | Version, pid, port, data directory, Git availability, session counts. |
| `POST /shutdown` | Stop Agent Bridge and every session. |
| `GET, POST /projects` | List projects; import a local repository (`{"path"}`). |
| `POST /projects/clone` | Clone a repository (`{"url", "parent", "name"?}`). |
| `GET, PATCH, DELETE /projects/{id}` | Read; rename (`{"name"}`); remove from Agent Bridge (files are kept; `?stop_sessions=true` stops its sessions first). |
| `GET, POST /agents` | List profiles with availability; create one. |
| `GET /agents/presets` | Built-in presets. |
| `POST /agents/validate` | Resolve a command without saving it. |
| `GET, PUT, DELETE /agents/{id}` | Read, replace, delete a profile. |
| `POST /agents/{id}/validate` | Re-check a profile's command. |
| `GET, POST /sessions` | List sessions; create one (`{"project_id", "profile_id", "name"?, "cols"?, "rows"?}`). |
| `GET, PATCH, DELETE /sessions/{id}` | Read; rename (`{"name"}`); delete (refused while active). |
| `POST /sessions/{id}/stop` | Stop and wait for the exit. |
| `POST /sessions/{id}/restart` | Restart (`?cols=&rows=`). |
| `GET, PUT /workspace` | Layout, panes, pane sizes, collapsed projects, preferences. |
| `GET /fs/directories?path=` | List subdirectories for the folder picker (no file contents). |

Errors are `{"error": {"code", "message"}}` with an appropriate HTTP status. API responses are sent with `Cache-Control: no-store`.
