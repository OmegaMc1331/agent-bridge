# Architecture

Agent Bridge is one native binary, `agent-bridge`, that plays two roles:

- **The command-line tool** finds or starts the background daemon, waits until it answers, and opens the browser.
- **The daemon** (`agent-bridge serve`, started by the tool) owns the agent processes, their pseudo-terminals, the SQLite database and a small HTTP and WebSocket server on the loopback interface. The web interface is compiled into the binary.

Agents are ordinary command-line programs. Agent Bridge starts each one in its own pseudo-terminal, streams the terminal to the browser and sends keystrokes back. It never reads the agent's output for meaning, never sends input the user did not type, and never adds arguments to the agent's command line.

```
 browser tab ──HTTP/WebSocket (127.0.0.1)──┐
 browser tab ──────────────────────────────┤
                                           ▼
 agent-bridge (CLI) ──HTTP──►  daemon ── SQLite (projects, profiles, sessions, workspace)
                                 │
                                 ├── session runtime ── PTY ── codex
                                 ├── session runtime ── PTY ── claude
                                 └── session runtime ── PTY ── opencode
                                 │
                                 └── git (CLI, for project metadata and clones)
```

## Crates

| Crate | Role |
|---|---|
| `bridge-pty` | Spawns a program in a pseudo-terminal: ConPTY plus a Job Object on Windows, `portable-pty` with session and process-group signalling on Unix. Resolves commands on `PATH`, launches `.cmd`/`.bat` scripts safely, and hangs up or kills a whole process tree. |
| `bridge-core` | The domain model (projects, agent profiles, sessions, launch configurations), input validation, the built-in agent presets, the terminal state engine (an `avt` emulator plus an output ring and snapshot encoder), and the session runtime that ties a PTY to that engine. |
| `bridge-storage` | SQLite through SQLx: migrations, projects, profiles, sessions, terminal snapshots, workspace state, browser sessions. |
| `bridge-git` | A hardened wrapper around the `git` command line for inspecting repositories and cloning. |
| `bridge-daemon` | The Axum server: REST API, WebSocket endpoints, authentication, the security middleware, embedded web assets, session supervision, single-instance lock and discovery file. |
| `bridge-cli` (package `agent-bridge`) | The `agent-bridge` binary: command-line parsing, daemon discovery, detached start-up, readiness handshake, stop, status and the browser sign-in link. |
| `bridge-fixture` | A small terminal program used by the tests (echo, colours, alternate screen, floods, process trees, ignoring hang-ups, …). Never shipped. |

The web interface lives in `web/` (React, TypeScript, Vite, Tailwind, xterm.js). `npm run build` writes `web/dist`, which `rust-embed` compiles into the daemon. In debug builds the files are read from disk, so a rebuilt frontend is picked up without recompiling Rust.

## The daemon

**Single instance.** The daemon takes an exclusive lock on `daemon.lock` in the data directory before binding its port, and holds it for its whole life. If the lock is held, a second daemon reports `already_running` and exits. The lock is released by the operating system when the process ends, so a crashed daemon never leaves a lock behind.

**Discovery.** Once listening, the daemon writes `daemon.json` (pid, port, version, start time, CLI token) with owner-only permissions on Unix. The CLI reads it to find the daemon. If the file exists but the lock is free, the daemon is gone and the CLI deletes the stale file.

**Start-up handshake.** `agent-bridge start` launches `agent-bridge serve --port N` detached from the terminal: a new session with `setsid` on Unix; `DETACHED_PROCESS`, a new process group and breakaway from the caller's job on Windows. The daemon's standard output is a pipe on which it writes exactly one line, `READY <port>` or `ERROR <code> <message>`, so the CLI knows the outcome without polling. On Windows the CLI first makes its own standard handles non-inheritable, so a caller that captures the CLI's output is not kept waiting by the daemon.

**Port.** The default port is 7432. `--port` or `AGENT_BRIDGE_PORT` picks another. A running daemon is never moved: asking for a different port while one runs is an error that tells you to stop it first. A port held by another program is reported, never taken over.

**Data directory.** `%LOCALAPPDATA%\AgentBridge` on Windows, `~/Library/Application Support/AgentBridge` on macOS, `$XDG_DATA_HOME/agent-bridge` (usually `~/.local/share/agent-bridge`) on Linux. `AGENT_BRIDGE_HOME` overrides it. It holds `agent-bridge.db`, `daemon.json`, `daemon.lock` and `logs/` (daily rotation, seven files kept).

## Sessions

A session is one run of one agent profile in one project. When it is created, the profile is copied into a **launch configuration snapshot** stored with the session, so editing or deleting the profile later never changes an existing session, and Restart runs exactly what ran before.

Each live session has a `SessionRuntime` (in `bridge-core`) with three threads: one reads the PTY, one writes keyboard input to it, one waits for the process to exit. Output goes into a `TerminalState`:

- an **output ring** that keeps the most recent 1 MiB of raw output, addressed by absolute byte offset since the session started;
- an **`avt` emulator** that keeps the screen, 2,000 lines of scrollback, both screen buffers, cursor and modes;
- a **mode tracker** for input modes the emulator does not model (application cursor keys, bracketed paste, mouse tracking and encodings, focus events, keypad mode).

A browser that attaches gets a **snapshot** (escape sequences that rebuild the whole terminal state in a freshly reset xterm.js), followed by live output from the snapshot's offset. A browser that falls behind by more than the ring holds gets a new snapshot instead of the missing bytes. See [terminal-protocol.md](terminal-protocol.md).

Session states and transitions are described in [session-lifecycle.md](session-lifecycle.md).

## Persistence

SQLite (WAL mode, foreign keys on) holds projects, agent profiles, sessions with their launch snapshots, the latest terminal snapshot of each session, the workspace layout and preferences, and hashes of browser session tokens. Terminal snapshots are saved every 15 seconds while output changes and when a session ends, so a session's last screen is still shown after it exits or after Agent Bridge restarts.

Nothing is stored outside the data directory, and nothing is sent anywhere else.

## Git

Projects are Git working trees on the local disk. Agent Bridge runs the `git` executable to read the branch, the remote URL (credentials removed) and whether the tree is dirty, and to clone. It never pulls, fetches, resets, checks out or commits on its own. Removing a project from Agent Bridge never deletes files. See [security.md](security.md#git) for how Git is invoked.

## Web interface

The interface is a single-page React application with zustand stores:

- `api/` is the REST client, the sign-in flow, the event stream (`/ws/v1/events`, which pushes session, project and profile changes), and WebSocket helpers.
- `features/terminals/` holds `TerminalConnection` (protocol, sequencing, backpressure, reconnects), `TerminalView` (xterm.js with the fit, Unicode 11 and WebGL addons, falling back to the DOM renderer) and the workspace grid with its Single, Split and Quad layouts.
- `features/projects`, `features/sessions` and `features/agents` hold the sidebar, dialogs, profile editor and settings.
- `stores/` holds application state and the layout model. The workspace (layout, panes, pane sizes, collapsed projects, preferences) is saved to the daemon a short moment after each change.
