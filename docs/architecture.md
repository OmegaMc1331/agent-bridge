# Architecture

How Agent Bridge is built, for people who want to change it. It is one native binary, `agent-bridge`, that plays two roles:

- **The command-line tool** finds or starts the background daemon, waits until it answers, and opens the browser.
- **The daemon** (`agent-bridge serve`, started by the tool) owns the agent processes, their pseudo-terminals, the SQLite database and a small HTTP and WebSocket server on the loopback interface. The web interface is compiled into the binary.

Agents are ordinary command-line programs. Agent Bridge starts each one in its own pseudo-terminal, streams the terminal to the browser and sends keystrokes back. It never reads the agent's output for meaning and never sends input the user did not type. It adds nothing to the agent's command line, except the single option that an [adapter](agent-integrations.md) you turned on documents.

```
 browser tab ──HTTP/WebSocket (127.0.0.1)──┐
 browser tab ──────────────────────────────┤
                                           ▼
 agent-bridge (CLI) ──HTTP──►  daemon ── SQLite (projects, repositories, worktrees, profiles, sessions, workspace, layouts,
                                 │                 runs, supervision events, notifications, rules)
                                 │
                                 ├── session runtime ── PTY ── codex
                                 ├── session runtime ── PTY ── claude
                                 └── session runtime ── PTY ── opencode
                                 │
                                 ├── repository monitor (Git metadata, session activity)
                                 ├── git (CLI: status, diffs, history, branches, worktrees, clones)
                                 └── supervision (runs, terminal activity, resource sampler, event journal, notification rules)
```

## Crates

| Crate | Role |
|---|---|
| `bridge-pty` | Spawns a program in a pseudo-terminal: ConPTY plus a Job Object on Windows, `portable-pty` with session and process-group signalling on Unix. Resolves commands on `PATH`, launches `.cmd`/`.bat` scripts safely, hangs up or kills a whole process tree, and reads the processor time and memory of that tree (`usage`: the job object on Windows, `/proc` on Linux, `libproc` on macOS). |
| `bridge-core` | The domain model (projects, agent profiles, sessions, launch configurations, the workspace layout tree, saved layouts, preferences), input validation, the built-in agent presets, the terminal state engine (an `avt` emulator, encoded history, an output ring, the snapshot encoder and the exporter), and the session runtime that ties a PTY to that engine. |
| `bridge-storage` | SQLite through SQLx: migrations with a backup before each upgrade, projects, profiles, sessions, terminal snapshots, the workspace with its revision, preferences, saved layouts, browser sessions, and the supervision tables (runs, events, notifications, rules) with their retention. |
| `bridge-git` | A hardened wrapper around the `git` command line: version detection, repository location, working tree listing and changes, status with line counts, diffs, history pages, references, commit details and comparisons, branch creation, clones, and checks on destination folders. |
| `bridge-daemon` | The Axum server: REST API, WebSocket endpoints, authentication, the security middleware, embedded web assets, the process supervisor that launches and ends sessions, single-instance lock and discovery file. Connections are accepted with `TCP_NODELAY`, so a small frame such as a keystroke's echo is sent at once instead of waiting for the browser to acknowledge the previous one. Its `repos` module links projects to repositories and working trees, runs Git operations under locks, recovers them after a crash, shares Git reads between requests and watches repositories. Its `supervision` module records runs, terminal activity, resource samples and events, and creates notifications ([supervision events](supervision-events.md)). Its `integrations` module serves the [integration API](integration-api.md), its tokens and event streams, the adapters and portable profiles. |
| `bridge-sdk` (package `agent-bridge-sdk`) | The [Rust SDK](sdk-rust.md). It depends on the integration API only, on no other crate. |
| `bridge-cli` (package `agent-bridge`) | The `agent-bridge` binary: command-line parsing, daemon discovery, detached start-up, readiness handshake, stop, status and the browser sign-in link. |
| `bridge-fixture` | A small terminal program used by the tests (echo, colours, alternate screen, floods, process trees, ignoring hang-ups, …). Never shipped. |

The web interface lives in `web/` (React, TypeScript, Vite, Tailwind, xterm.js). `npm run build` writes `web/dist`, which `rust-embed` compiles into the daemon. In debug builds the files are read from disk, so a rebuilt frontend is picked up without recompiling Rust.

## The daemon

**Single instance.** The daemon takes an exclusive lock on `daemon.lock` in the data folder before binding its port, and holds it for its whole life. If the lock is held, a second daemon reports `already_running` and exits. The lock is released by the operating system when the process ends, so a crashed daemon never leaves a lock behind.

**Discovery.** Once listening, the daemon writes `daemon.json` (pid, port, version, start time, CLI token) with owner-only permissions on Unix. The CLI reads it to find the daemon. If the file exists but the lock is free, the daemon is gone and the CLI deletes the stale file.

**Start-up handshake.** `agent-bridge start` launches `agent-bridge serve --port N` detached from the terminal: a new session with `setsid` on Unix; `DETACHED_PROCESS`, a new process group and breakaway from the caller's job on Windows. The daemon's standard output is a pipe on which it writes exactly one line, `READY <port>` or `ERROR <code> <message>`, so the CLI knows the outcome without polling. On Windows the CLI first makes its own standard handles non-inheritable, so a caller that captures the CLI's output is not kept waiting by the daemon.

**Port.** The default port is 7432. `--port` or `AGENT_BRIDGE_PORT` picks another. A running daemon is never moved: asking for a different port while one runs is an error that tells you to stop it first. A port held by another program is reported, never taken over.

**Data directory.** `%LOCALAPPDATA%\AgentBridge` on Windows, `~/Library/Application Support/AgentBridge` on macOS, `$XDG_DATA_HOME/agent-bridge` (usually `~/.local/share/agent-bridge`) on Linux. `AGENT_BRIDGE_HOME` overrides it. It holds `agent-bridge.db`, `daemon.json`, `daemon.lock` and `logs/` (daily rotation, seven files kept).

**HTTP protections.** What they protect against is in [security](security.md). In detail:

- Browser tokens and the command-line token are 32 random bytes, hex encoded. HTTP requests send them as `Authorization: Bearer`, WebSockets in `Sec-WebSocket-Protocol`. A sign-in code is valid for 120 seconds, and at most 32 are outstanding.
- Every response carries the headers below; API responses also carry `Cache-Control: no-store`.

  ```text
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline';
    img-src 'self' data:; font-src 'self' data:; connect-src 'self' ws://127.0.0.1:<port> ws://localhost:<port>;
    manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Resource-Policy: same-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
  ```

- Sizes are bounded: request bodies 256 KiB, WebSocket messages 1 MiB, names 80 characters, commands 1,024, at most 64 arguments of 4,096 characters and 64 environment variables of 8,192. The integration API has [its own limits](integration-api.md#limits).

## Sessions

A session is one run of one agent profile in one project. When it is created, the profile is copied into a **launch configuration snapshot** stored with the session, so editing or deleting the profile later never changes an existing session, and Restart runs exactly what ran before.

Each live session has a `SessionRuntime` (in `bridge-core`) with three threads: one reads the PTY, one writes keyboard input to it, one waits for the process to exit. Output goes into a `TerminalState`:

- an **output ring** that keeps the most recent 1 MiB of raw output, addressed by absolute byte offset since the session started;
- an **`avt` emulator** that keeps the screen, the most recent 1,000 lines of scrollback, both screen buffers, cursor and modes;
- an **encoded history** of older lines, which the emulator hands over as they scroll out of its own scrollback. Each line is stored as text with the escape codes for its colours and attributes, up to the scrollback chosen in the settings and at most 8 MiB per session (see [terminal-preferences.md](terminal-preferences.md#scrollback));
- a **mode tracker** for input modes the emulator does not model (application cursor keys, bracketed paste, mouse tracking and encodings, focus events, keypad mode);
- an **unread marker**: the offset up to which output was produced while a client was on screen. Output past it sets the session's `unread` flag. A task per session announces changes of the flag on the event stream at most 250 ms after them and records the value it announced; session views report that value, so they never show a change that is never announced.

When the terminal grows taller on the main screen, the emulator would pull lines back from the scrollback onto the screen. ConPTY does not: it adds the rows below and repaints its own screen from the top. Agent Bridge follows ConPTY, in the daemon and in the browser, so that no history is overwritten by the repaint.

A browser that attaches gets a **snapshot** (escape sequences that rebuild the whole terminal state, history included, in a freshly reset xterm.js), followed by live output from the snapshot's offset. A browser that falls behind by more than the ring holds gets a new snapshot instead of the missing bytes. Each attached client says whether it is on screen; that decides who controls the session and whether output counts as seen. See [terminal-protocol.md](terminal-protocol.md).

**Export** renders the same state (history and screen) as plain text or as text with colour codes only, in the daemon, on request.

**Counters.** Each runtime counts its PTY reads, bytes and waiting time, the time spent ingesting output and waiting for the terminal lock, its snapshots, and the frames, bytes, sending time and resyncs of its clients, with atomic additions. `GET /api/v1/sessions/{id}/diagnostics` returns them; they hold no terminal content. See [runtime-qualification.md](runtime-qualification.md#diagnostics).

Session states and transitions are described in [session-lifecycle.md](session-lifecycle.md).

## Persistence

SQLite (WAL mode, foreign keys on) holds projects (with their order and favorite flag), agent profiles, sessions with their launch snapshots and order, the latest terminal snapshot of each session, the workspace with its revision, the preferences, the saved layouts, the supervision history, the registered integrations, and digests of browser and integration tokens. Terminal snapshots are saved every 15 seconds while output changes and when a session ends, so a session's last screen is still shown after it exits or after Agent Bridge restarts.

The schema is versioned (version 5 since v0.5.0). Before upgrading an existing database, the daemon writes a full copy of it next to the original (`VACUUM INTO`); each migration then runs in one transaction. A database with a newer schema than the binary knows is refused. What each version changed is in the [migration notes](maintainers.md#migrations).

**Supervision history** (runs, events, notifications, rules) is written by one writer task in batches and trimmed by age and count ([supervision-events.md](supervision-events.md#guarantees)). Its rows refer to sessions, projects and working trees by id without foreign keys, so the history of a deleted session keeps its names.

**The workspace** (the layout tree, the selected project, collapsed projects and recently opened sessions) is a single document with a revision number. A save based on an older revision is refused, so one window cannot silently overwrite a change made in another; every accepted save is announced on the event stream. **Preferences** are a separate document updated with JSON merge patches, so two windows changing different settings do not overwrite each other. Project and session order and favorites are columns of their tables, not workspace state, because they describe the data rather than one window.

Nothing is stored outside the data directory, and nothing is sent anywhere else.

## Git

A **repository** is identified by its Git common directory (the `.git` folder shared by all its working trees). A **project** is a folder you imported or cloned; it is linked to the repository it belongs to and to its **home working tree**, the working tree at its folder. A **working tree** is either **imported** (it existed before, Agent Bridge only tracks it) or **managed** (Agent Bridge created it with `git worktree add`, and is the only one allowed to remove it). A **session** records the working tree it runs in. These links are rows of the database (`repositories`, `worktrees`, and `repository_id` and `worktree_id` on projects and sessions), but Git stays the source of truth: every list is compared with `git worktree list --porcelain`, and a tracked working tree Git no longer lists, or whose folder is gone, is shown as such instead of being repaired.

Creating, removing and switching are **operations** recorded in `git_operations` before they start, run under a repository lock and a working tree lock, and announced on the event stream; an operation interrupted by a crash is examined again at the next start. Reads (status, diffs, history, branches, commits, comparisons) run Git with optional locks off and limits on time and output. Every Git process runs at a lower priority than the daemon (below normal on Windows, niceness 10 or more elsewhere), so terminals keep the processor when Git and output compete for it. Reads go through **shared reads** (`repos/reads.rs`): requests for the same status, diff, history page or references share one Git process while it runs, and reuse its result for a second (thirty seconds for a history page); `?refresh=true` asks for a result read after the request arrived. A change seen by the repository monitor makes earlier results stale at once. At most 256 results (32 MiB) are kept, and none unused for five minutes. Git processes are admitted by class: at most 8 at a time, of which at most 6 reads and at most 3 background reads (the panel's periodic refresh and supervision), so background work never takes the places of a read you asked for or of an operation. `GET /api/v1/git/activity` returns the counters of both: Git processes running and, for each class, how many started, how many were refused, and the total and longest wait; and reads requested, computed, shared with a read already running, served from the cache, failed and evicted, with the number and size of the results kept.

The **repository monitor** checks, every two seconds, small fingerprints of the Git metadata of the working trees someone looked at during the last minute or that have a running session: `HEAD`, the index, references, `packed-refs`, `FETCH_HEAD`, the working tree list and the files that mark a merge or rebase in progress. It also watches the output of sessions running in a working tree: when one has printed and then stayed quiet for a second, or every ten seconds while it keeps printing, the working tree's status is read again. It does not watch every file of a working tree; a change made by a program outside Agent Bridge, with no session printing, is picked up by the periodic refresh of the web interface (every 30 seconds while the page is visible, backing off up to five minutes while reads fail), when the window comes back to the foreground, or on demand.

See [Git operations](git-operations.md) for the changes, locks and routes, and [security](security.md#git) for how Git is invoked.

## Web interface

The interface is a single-page React application with zustand stores:

- `api/` is the REST client, the sign-in flow, the event stream (`/ws/v1/events`, which pushes changes to sessions, projects, profiles, the workspace, preferences and saved layouts), and WebSocket helpers.
- `features/terminals/` holds `TerminalConnection` (protocol, sequencing, backpressure, reconnects, visibility reports), the terminal registry, groups, tabs, the split tree, the find bar and the export dialog. The registry keeps one xterm.js instance (with the fit, Unicode 11, search and WebGL addons) per open tab. It uses the DOM renderer instead of WebGL when WebGL is unavailable or runs on the processor (SwiftShader, llvmpipe, softpipe, Microsoft Basic Render Driver), and `window.agentBridgeTerminals()` reports each terminal's renderer, phase and connection counters. A terminal is moved into a group's terminal area when its tab is shown and detached from the page, still connected, when it is hidden; at most six hidden terminals are kept, the least recently shown beyond that are released and rebuilt from a snapshot when shown again.
- `features/commands/` holds the command registry shared by the palette and the shortcuts, the fuzzy matcher and the key-binding rules.
- `features/projects`, `features/sessions`, `features/agents`, `features/layouts` and `features/settings` hold the sidebar, dialogs, profile editor, saved layouts and settings.
- `features/supervision/` holds the Supervision and Activity views, the notification center, the live handling of supervision events and the coordination of desktop notifications between tabs; `features/settings/SupervisionSettings.tsx` the settings and rules. `stores/supervision.ts` keeps the current view, the overview, the timeline (merged by sequence, at most 2,000 events) and the notifications. The terminals stay mounted and connected while another view is shown, and report themselves hidden.
- `features/git/` holds the Git panel (changes, branches, history, worktrees), the diff viewer, commit and comparison details, the dialogs for working trees and branches, and the grouping of sessions by working tree; `stores/git.ts` caches what the daemon returned and reads it again on Git events, on focus and on a timer.
- `stores/` holds application state and the pure layout model (split, move, close, presets, validation). The workspace is saved to the daemon a short moment after each change with the revision it was based on; a conflict loads the newer version. See [workspace.md](workspace.md).
