# Terminal protocol

This is the internal protocol between the web interface and the daemon. It is documented for people who work on Agent Bridge, and **may change in any version**: programs should use the [integration API](integration-api.md) instead.

The browser talks to the daemon over two WebSocket endpoints. Both use the subprotocol `agent-bridge.v1` and are subject to the same Host, Origin and token checks as the REST API ([security](security.md)).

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
| `attached` | `client_id`, `controller`, `status`, `pid`, `cols`, `rows`, `heartbeat_ms` | First message after the handshake. `heartbeat_ms` (running sessions only) is how often the client must speak; see [liveness](#liveness). |
| `resize` | `cols`, `rows` | The terminal was resized. It is sent after all output produced at the old size, so the client can apply it in order. |
| `control` | `controller` | This client gained or lost control, for example because another client took it or because this client became visible while the controller was hidden. |
| `status` | `status: "stopping"` | A stop was requested. |
| `exit` | `status`, `exit_code`, `exit_signal` (and `error` for stored sessions) | The process ended and all its output has been sent. The server then closes with code 1000. |
| `error` | `code`, `message` | A request was refused, for example `not_controller` when a view-only client types or resizes, or `invalid_message`. |
| `pong` | | Reply to `ping`. |

When Agent Bridge shuts down, the socket is closed with code 1001. A client that stopped responding is disconnected with code 4001 (see [liveness](#liveness)).

### Client to server

- **Binary frames**: keyboard input, sent to the PTY as-is. Only the controller's input is written; other clients get `error` `not_controller`.
- **Text frames**:
  - `{"type": "resize", "cols": C, "rows": R}`: resize the PTY (controller only). Sizes are clamped to 2–1000 columns and 1–500 rows.
  - `{"type": "take_control"}`: become the controller.
  - `{"type": "visibility", "visible": true|false}`: whether this client's view is on screen. See [visibility and control](#visibility-and-control).
  - `{"type": "resync"}`: ask for a fresh snapshot.
  - `{"type": "ping"}`: answered with `pong`; also how a client that has nothing else to say shows it is alive.

Client messages are limited to 1 MiB.

### Attaching

1. The server sends `attached`, then a snapshot frame, then output frames from the snapshot's sequence onwards.
2. If the session is not running (exited, failed or interrupted), the server sends `attached` with `client_id: null`, the last stored snapshot if there is one, an `exit` message, and closes the socket. This is how a finished session still shows its last screen.

The snapshot reproduces everything a terminal needs to continue exactly where the agent is: scrollback, the primary and alternate screen buffers, colours and attributes, cursor position, shape and visibility, saved cursors, scrolling regions, tab stops, character sets, and the input modes that change what keys send (application cursor keys and keypad, bracketed paste, mouse tracking and encoding, focus reporting). Sequences xterm.js does not implement (`DECRSPS`, `CTC`, 8-bit C1 controls) are rewritten into equivalents it understands. Blank cells at the end of a row are not written, so a restored row holds only its text, as the original did: copying a selection gives no trailing spaces, and narrowing the terminal later reflows it like the original. The one exception is the bottom row of a completely full screen, which keeps its blank cells. Runs of one repeated character are written with `REP` (`CSI n b`), so a line's text is not always present verbatim in a snapshot's bytes; compare text after rendering it.

### Visibility and control

A session has at most one controller, the client whose input and resizes reach the program. A client that attaches becomes the controller if there is none or if the controller is hidden. When the controller detaches, control passes to the first remaining client that is on screen, or else to the oldest remaining client.

Each client reports whether its view is on screen with `visibility`. A client counts as on screen from the moment it attaches until it says otherwise. The daemon uses this in two ways:

- **Control follows the screen.** A client that becomes visible takes control if the current controller is hidden, and a controller that becomes hidden hands control to a visible client if there is one. A visible controller keeps control until another client sends `take_control`.
- **Unread output.** Output produced while at least one client of the session is on screen counts as seen. Output produced while none is sets the session's `unread` flag, which is announced on the event stream and cleared when a client becomes visible or the session is marked seen (`POST /api/v1/sessions/{id}/seen`).

A client that stops responding counts as hidden as well; see [liveness](#liveness).

The web interface takes "on screen" from the browser: a view is hidden while its tab is in the background, its window is minimized, or the browser reports the page as hidden for another reason. Some browsers also report a window that another window covers entirely as hidden (Chromium does on Windows), so with two windows on the same terminal, the one in front can take control from the one it covers.

The web interface sends `visibility: true` as soon as a view is shown and `visibility: false` only after the view has stayed hidden for 300 ms, so a view that is unmounted and mounted again while the layout changes never looks hidden and never loses control. It sends `resize` only from the controlling view, only while that view is on screen, only when the size differs from the session's current size, and not while a divider is being dragged.

### Liveness

An open socket does not prove that the page behind it still works: a page whose script is frozen, or a computer whose browser is stuck, can keep its connection open for hours, and the browser answers WebSocket pings on its own. So the daemon judges a client by what the client itself sends:

- A client must send a message at least every `heartbeat_ms` (10 seconds). Any message counts; a client with nothing else to say sends `ping`. The web interface sends it from the same thread that draws the terminal, so a frozen page stops sending it.
- A client that has sent nothing for **30 seconds** is **unresponsive**. Since a page speaks at least every 10 seconds, a page that stops for less than 20 seconds is never unresponsive; one that stops for between 20 and 30 seconds may be, depending on when its last message went out. An unresponsive client counts as hidden: if it is the controller and another client is on screen, control passes to that client; a client that attaches, or that becomes visible, takes control from it; and output produced while only unresponsive clients are on screen is unread. An unresponsive client that is the only one keeps control, so a page that was only slow for a while carries on as before.
- A client that has sent nothing for **120 seconds** is disconnected with close code **4001** (`client stopped responding`). Its place is freed even if it stopped reading the socket.
- A client that speaks again before then is responsive again but does **not** get control back by itself, even if it was the controller. It takes control explicitly with `take_control` (the **Take control** button), or by the usual rules: when it becomes visible again after being hidden, or when the controller leaves. Keystrokes it sends meanwhile are refused with `not_controller` and never reach the program.
- A disconnected page reconnects like any other (see [reconnecting](#reconnecting)) and attaches as a new client: it is the controller only if nobody else on screen is.
- Losing a client never stops, restarts or signals the session's program.

The thresholds are measured on the daemon's monotonic clock. When the daemon itself was not running for a while, for example because the computer slept, every client's silence is counted again from the moment it resumed, so waking a computer does not disconnect its pages.

Browsers slow down the timers of hidden tabs (Chromium runs them at most once a minute after five minutes in the background), so a hidden tab may be marked unresponsive between two heartbeats. That changes nothing for a hidden tab, which does not have control while a visible client exists, and its heartbeats still arrive well within 120 seconds. A tab that the browser freezes or discards stops sending entirely; it is disconnected after 120 seconds and reconnects, with the screen restored, when it is shown again.

The counts of unresponsive clients and of disconnected ones are in the session's [diagnostics](runtime-qualification.md#diagnostics) (`transport.unresponsive_clients`, `transport.unresponsive_detaches`). Nothing about the client's input is recorded.

### Flow control and bounded memory

- Each session keeps the latest **1 MiB** of output in a ring. A client reads from the ring at its own offset, at most 4 × 64 KiB per turn before the server checks for other events. The daemon never buffers output per client.
- If a client falls so far behind that its offset has left the ring, it gets a **new snapshot** instead of the lost bytes. A slow tab therefore costs no memory and cannot slow the agent or other tabs.
- The browser checks every frame's offset. A repeated range is trimmed; a gap triggers a `resync`.
- The browser also limits what is waiting to be drawn by xterm.js. If more than 4 MiB of output (not counting a snapshot) is queued, it stops writing, waits until the queue drains to 1 MiB, and asks for a `resync`. A flooding agent therefore cannot freeze the page.
- The browser applies a snapshot's reset and every `resize` at their place in the stream. When a terminal on the main screen grows, the browser, like the daemon, keeps the scrollback where it was and adds the new rows below the screen, which is what ConPTY does; output that arrived after the resize is written only once those rows are in place.

### Reconnecting

A dropped socket is reopened with exponential backoff (250 ms, doubling, at most 5 s). The new attachment starts with a snapshot, so the screen is restored exactly, including any output produced while the tab was disconnected. Reloading the page works the same way.

Each step of an attempt has a deadline, so a view never waits on a socket that opened but does not answer:

| Step | Ends with | Deadline |
|---|---|---|
| Opening | The socket opens | 5 seconds |
| Attaching | `attached` | 5 seconds |
| Synchronizing | The first snapshot | 10 seconds |

An attempt that misses its deadline is closed and the next one is scheduled. Whatever a replaced attempt still sends is ignored. Input typed while the view is not live is not sent, and never queued for later.

## `/ws/v1/events`: application events

The server sends JSON messages:

| `type` | Fields |
|---|---|
| `hello` | `version` |
| `session_updated` | `session`, the same object `GET /api/v1/sessions/{id}` returns |
| `session_deleted` | `id` |
| `session_activity` | `id`, `unread`: the session's unread flag changed. A change is announced at most 250 ms after it happens, with the value current then; changes that cancel out within that time are not announced. |
| `projects_changed` | Projects were added, removed, renamed, reordered or starred. |
| `profiles_changed` | |
| `workspace_changed` | `revision`: the saved workspace has a new revision. |
| `preferences_changed` | `preferences`: the full preferences after a change. |
| `layouts_changed` | Saved layouts were created, renamed or deleted. |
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
| `GET, PATCH, DELETE /projects/{id}` | Read; rename or star (`{"name"?, "favorite"?}`); remove from Agent Bridge (files are kept; `?stop_sessions=true` stops its sessions first). |
| `PUT /projects/order` | Set the order of all projects (`{"ids": [...]}`). |
| `PUT /projects/{id}/sessions/order` | Set the order of a project's sessions (`{"ids": [...]}`). |
| `GET, POST /agents` | List profiles with availability; create one. |
| `GET /agents/presets` | Built-in presets. |
| `POST /agents/validate` | Resolve a command without saving it. |
| `GET, PUT, DELETE /agents/{id}` | Read, replace, delete a profile. |
| `GET /agents/{id}/environment` | The values of the profile's environment variables. |
| `POST /agents/{id}/validate` | Re-check a profile's command. |
| `GET, POST /sessions` | List sessions; create one (`{"project_id", "profile_id", "name"?, "cols"?, "rows"?}`). |
| `GET, PATCH, DELETE /sessions/{id}` | Read; rename (`{"name"}`); delete (refused while active). |
| `POST /sessions/{id}/stop` | Stop and wait for the exit. |
| `POST /sessions/{id}/restart` | Restart (`?cols=&rows=`). |
| `POST /sessions/{id}/seen` | Clear the session's `unread` flag. |
| `GET /sessions/{id}/export` | The session's scrollback and screen as text (`?format=text\|ansi&scope=all\|visible`). |
| `GET /sessions/{id}/diagnostics` | Counters of a running session's PTY, terminal state and transport, without any terminal content ([runtime qualification](runtime-qualification.md#diagnostics)); `409 session_not_running` otherwise. |
| `GET, PUT /workspace` | The layout tree, selected project, collapsed projects and recent sessions, with a `revision`. |
| `GET, PATCH /preferences` | Terminal preferences, stop confirmation and shortcuts. `PATCH` takes a JSON merge patch. |
| `GET, POST /layouts` | List saved layouts; save one (`{"name", "layout"}`). |
| `GET, PATCH, DELETE /layouts/{id}` | Read; rename or replace (`{"name"?, "layout"?}`); delete. |
| `GET /fs/directories?path=` | List subdirectories for the folder picker (no file contents). |

Routes for Git are in [Git operations](git-operations.md#api), and those for events, notifications and rules in [supervision events](supervision-events.md). The routes that manage tokens, integrations and portable profiles (`/integration-tokens`, `/integrations`, `/agents/import`, `/agents/{id}/export`) serve the settings and the command line.

Errors are `{"error": {"code", "message"}}` with an appropriate HTTP status. API responses are sent with `Cache-Control: no-store`.

### Sessions

A session object has the stored session (`id`, `project_id`, `agent_profile_id`, `name`, `launch_configuration`, `cwd`, `status`, `process_id`, exit details, timestamps, `position`) plus `unread` and `live`. `unread` is the value last announced with `session_activity`, so a client that applies responses and events in the order it receives them ends with the daemon's value. `live` is `null` unless the session's process is running and otherwise holds `clients` (attached terminal sockets), `controlled`, `cols` and `rows`.

### Environment variables

Profile and session responses list environment variable **names** only: `env` maps each name to `null`. The values are returned by `GET /agents/{id}/environment` alone. When a profile is created or replaced, each variable is either a string (the new value) or `null` (keep the stored value; refused with `422` if the variable has no stored value). A variable left out of the request is removed. The values are stored in the database in plain text ([security](security.md#agents)).

### Workspace revisions

`GET /workspace` returns a `revision`. A `PUT` must carry the revision it was based on. If the stored workspace has changed since, the request is refused with `409 Conflict` and the client should load the newer workspace. Every accepted change increases the revision and is announced with `workspace_changed`. The layout is validated before it is stored (at most 8 groups and 32 tabs per group, split ratios between 0.1 and 0.9, each session in at most one tab), and tabs of sessions that no longer exist are dropped.

### Export

`GET /sessions/{id}/export` renders the session's terminal state in the daemon. `format=text` (the default) gives plain text; `format=ansi` keeps only SGR colour and style sequences. `scope=all` (the default) covers the scrollback the daemon still holds and the screen; `scope=visible` covers the screen only. The response is `text/plain; charset=utf-8` with `X-Agent-Bridge-Lines` and `X-Agent-Bridge-Truncated` (`true` when older lines had already been dropped by the scrollback limit). The daemon never writes the file itself; the browser offers it as a download.
