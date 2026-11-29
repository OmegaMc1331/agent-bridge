# Testing

Every test in this repository runs real code against real processes: real pseudo-terminals, a real daemon on a real port, real SQLite files, real `git`, real browsers. Nothing is mocked except the browser APIs that the web unit tests replace with jsdom.

| Suite | What | Where it runs |
|---|---|---|
| Rust | 128 tests (on Windows; a few are specific to one platform) | `cargo test --workspace`, CI on Windows, Linux and macOS |
| Web unit | 30 Vitest tests | `npm test` in `web/` |
| End-to-end | 17 Playwright scenarios × 2 browsers | `npm run test:e2e` in `web/` |
| Terminal fidelity | 7 recordings of real terminal programs | `npm run test:fidelity` in `web/` |
| Interface check | a real shell, Vim and optionally a built-in agent started and used from the interface, including Ctrl+C | `node scripts/interface-check.mjs`, CI on Windows, Linux and macOS |
| Clone check | a public GitHub repository cloned through the API and used by a session | `node scripts/clone-check.mjs`, CI on Windows, Linux and macOS |
| Real agents | Codex, Claude Code, OpenCode, Gemini CLI | `node scripts/real-agents.mjs`, on demand |
| Performance | latency, throughput, memory, CPU, clean-up | `node scripts/measure.mjs`, on demand |

## Running everything

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

cd web
npm ci
npm run lint
npm run typecheck
npm run format:check
npm test
npm run build

cargo build -p agent-bridge -p bridge-fixture
npx playwright install chromium firefox
npm run test:e2e
npm run test:fidelity
```

The end-to-end tests use the newest build they find, `target/release` before `target/debug` (or `CARGO_TARGET_DIR`), or the binaries named by `AGENT_BRIDGE_BIN` and `BRIDGE_FIXTURE_BIN`. Set `PLAYWRIGHT_CHANNEL=msedge` (or `chrome`) to run the Chromium project in an installed browser.

On a machine with little memory, add `-j 2` to Cargo commands.

## Rust tests

The `bridge-fixture` crate builds a small terminal program that the tests start in real pseudo-terminals. It can echo, print colours and Unicode, switch to the alternate screen, report its size, flood output, spawn process trees, ignore hang-ups, and exit with a given code.

| Crate | Covers |
|---|---|
| `bridge-pty` (35) | Line and raw input, Ctrl+C, colours, Unicode split across reads, cursor movement, alternate screen, resize, large output without stalls, independence of sessions, exit codes, environment overrides and removals, missing working directories, killing whole process trees, programs that ignore hang-ups, hang-ups right after spawning, `.cmd` launchers receiving arguments exactly (Windows), command resolution, Windows command-line quoting and refused batch arguments. |
| `bridge-core` (46) | Validation, presets, the terminal state engine (output ring, offsets, eviction, snapshots of screens, modes, scrollback, character sets, rows restored without the blank cells at their end), the session runtime (controller rules, answers to terminal queries while no browser is attached, exit reporting, stopping programs that ignore hang-ups, resize, single launch). |
| `bridge-storage` (8) | Migrations and refusing newer schemas, uniqueness, seeding built-in profiles once, launch snapshots, marking sessions `interrupted` after a restart, workspace state, browser session expiry. |
| `bridge-git` (11) | Branch, head and remote, detached heads, unborn branches, worktrees, rejecting non-repositories, cloning local repositories without overwriting destinations, URL validation and credential redaction. |
| `bridge-daemon` (19) | The HTTP API, WebSockets, authentication and the security checks below, terminal streaming with reconnection and control hand-over, restarts, exits, project protection, clean shutdown, requests whose body arrives after the headers being read completely before the answer (otherwise Windows resets the connection), and ten simultaneous sessions of one profile in two projects, each receiving three rounds of input at once and echoing only its own. |
| `bridge-cli` (9) | Starting, status, opening, stopping with confirmation, the daemon surviving the terminal it was started from (the command line runs in a real pseudo-terminal that is then hung up and has its process tree killed), refusing to move a running daemon to another port, reporting a port held by another program, a killed daemon taking its agents down and leaving `interrupted` sessions, logs and stored files free of terminal traffic and secrets. |

### Security checks

These tests start a real daemon and talk to it over TCP:

- requests with a foreign `Host` (DNS rebinding) or `Origin` (cross-site requests and WebSockets) are refused, and nothing answers without a token;
- CORS preflights are refused and responses carry no `Access-Control-Allow-*` header;
- encoded path traversal (`/..%2f`, backslashes, drive letters) never reaches the file system;
- the daemon does not answer on the machine's non-loopback address;
- a launch code works once, a browser token cannot mint new launch codes, and a revoked browser token stops working (expiry of browser tokens is covered by the storage tests);
- the Content Security Policy is present and contains no bracketed IPv6 source, which browsers reject;
- with logging at `trace`, a unique string typed into a session and a secret placed in the daemon's environment appear in no log file, in the database or anywhere else in the data directory, and no token or launch code reaches the logs.

## Web unit tests

Vitest with jsdom covers the sign-in flow (taking the launch code from the fragment and removing it, storage that throws), the terminal protocol client (frame parsing, ordering of snapshots, output and resizes, gap detection, replay trimming, backpressure, input chunking, view-only clients, reconnection with backoff), the layout model, the profile editor and the status components.

## End-to-end tests

Playwright drives the real binary in Chromium and Firefox, with a fresh data directory and temporary Git repositories. Each spec cleans up after itself, so both run against the same daemon.

`e2e/persistence.spec.ts` creates two projects with one session each:

1. Moving between projects keeps every session running: typing into each, switching back and forth and collapsing a project leave both processes running with the same process ids and separate output.
2. Closing the browser keeps agents running and reopening it restores sessions, terminals and the workspace: with both sessions in a Split layout, the whole browser context is closed; the sessions keep their processes and have no viewer left; a separate client types into one of them; a new browser context with the same stored sign-in reopens the Split layout with the same sessions in the same panes, live and in control, showing the output typed before and while the browser was closed.
3. The pages logged no errors.

`e2e/workspace.spec.ts` covers the rest of the interface, in order:

1. A visit without a sign-in link is refused.
2. The one-time link signs in, disappears from the address bar and cannot be reused.
3. A local repository can be imported.
4. A custom agent can be added and validated.
5. A session runs the agent in a real terminal that takes keyboard input.
6. A second tab watches read-only until it takes control.
7. Layouts split the workspace and survive a reload.
8. Reconnecting after a reload restores the full screen.
9. Stopping keeps the history and restarting starts a fresh process.
10. A crashed daemon leaves interrupted sessions that are never relaunched.
11. Responses carry a strict Content Security Policy and the API rejects foreign origins.
12. Sessions and projects can be deleted without touching the files.
13. Stopping Agent Bridge shows the stopped screen and the page recovers when it starts again.
14. The page logged no errors (any console error in the previous scenarios fails this test; network errors are only tolerated in the two scenarios that deliberately stop the daemon).

## Terminal fidelity

A reconnecting browser receives a snapshot instead of the full output history, so the snapshot must rebuild exactly the screen the agent drew. `tests/fidelity/` holds raw output recorded from real programs (vim, less, nano, tmux, top, whiptail and a Python curses program using colours, line drawing and wide characters) at 100 × 30 with `tests/fidelity/record-linux.sh`.

`web/scripts/terminal-fidelity.mjs` cuts each recording at 33 or 34 points (the end, every tenth and 24 seeded random positions, often in the middle of an escape sequence). At each cut it compares, cell by cell (character, width, colours, attributes), cursor, modes, wrap flags and scrollback:

- xterm.js fed the raw bytes up to the cut, against a fresh xterm.js fed Agent Bridge's snapshot;
- the same against a terminal that was first left in a messy state (alternate screen, mouse modes, scroll region, line-drawing charset, colours) and then reset and restored, as a reconnecting tab does;
- both again after the rest of the recording is written, to prove that live output continues correctly after a restore.

Result: 7/7 recordings reconstructed faithfully.

The comparison treats an empty cell and a blank one alike, which is what the screen shows. They differ in one respect: xterm.js counts a written space as text when it copies a selection and when it reflows lines after the terminal is narrowed. Unit tests in `bridge-core` therefore check that a snapshot does not write the blank cells at the end of a row, so that a restored screen narrowed later wraps like the original instead of gaining a blank line after every row.

## Interface check

`scripts/interface-check.mjs` drives the interface the way a person does. In a real browser it signs in with the one-time link and imports a repository through the import dialog, after checking that the dialog refuses a folder that is not a repository and says why. In Settings it checks that a command that does not exist is reported as not found, then adds the system shell as a custom agent (Windows PowerShell on Windows, `sh` elsewhere). It checks that the New session dialog reports a profile whose program is missing and will not start it, then starts the shell from the dialog, types two commands into the terminal pane and waits for their results (a computed value, and the project folder as the working directory), presses Ctrl+C during a 300-second command and checks that the shell stops it, keeps running and answers the next command. If Vim is installed (Git for Windows ships one), it then starts Vim on a file in the project at the pane's size and opens it from the sidebar, so that the pane never resizes it (Git's Vim can drop the first key typed after a resize, see [platform-support.md](platform-support.md#windows)). It waits for Vim's screen on the alternate screen, types insert mode, text, Escape and `:wq`, waiting for each mode change as a person would, and checks the saved file, the exit code and the return to the main screen. In the Quad layout it starts three more shells from the empty panes' own New session buttons, types a different command into each of the four panes and checks that each shows only its own result. It pastes a command into a terminal (the browser's paste event, as Ctrl+V raises it) and checks that it runs, ends a POSIX shell with Ctrl+D, and renames a running session from the sidebar menu, checking that the process is unchanged. Finally it stops the sessions and checks that their processes are gone. With `--agent <id>` it also starts that built-in agent from the same dialog, waits for its first screen and stops it without answering anything. The script prints outcomes only.

CI runs it without `--agent` on Windows, Linux and macOS (Vim from Git for Windows, `/usr/bin/vim` on the Linux and macOS runners). Results of the runs used for the release are in [DELIVERY.md](../DELIVERY.md).

## Clone check

`scripts/clone-check.mjs` clones a remote repository through `POST /api/v1/projects/clone` (by default this project's own GitHub repository, over HTTPS without credentials), checks that the clone is a working tree that records its remote, starts a session running `git log --oneline -n 3` in it, and checks that the session ran in the clone's folder, exited with code 0 and printed the clone's last three commits.

## Real agents

`scripts/real-agents.mjs` uses a release build and a temporary data directory and repository. For each agent it creates a session through the API, attaches as a browser would, waits for the agent's first screen, checks that the WebSocket client is the controller, resizes to 100 × 30 and waits for the acknowledgement, records the process tree, stops the session and checks that no process is left. It records sizes and timings only, never screen content.

Results on Windows 11 (`docs/measurements/real-agents-windows-x64.json`):

| Agent | First output | Alternate screen | Resize | Processes | Stop | Left over |
|---|---|---|---|---|---|---|
| Codex | 36 ms | yes | 100 × 30 | 1 | 14 ms | 0 |
| Claude Code | 43 ms | no | 100 × 30 | 1 | 493 ms | 0 |
| OpenCode | 31 ms | yes | 100 × 30 | 2 | 78 ms | 0 |
| Gemini CLI | not installed on the test machine | | | | | |

The script answers no prompt: each agent stayed at its first screen (an update prompt, a folder-trust question, the main screen) until it was stopped. The screenshot in the README shows the same three agents and a PowerShell session in the Quad layout.

## Performance

`scripts/measure.mjs` runs against release builds with a temporary data directory:

- **start-up**: time from `agent-bridge start` to a daemon that answers (3 runs);
- **idle**: resident memory and CPU of the daemon over 10 seconds with no sessions;
- **10 sessions**: 10 fixture sessions, each with an attached WebSocket viewer, idle for 10 seconds;
- **keystroke echo**: time from sending one byte over the WebSocket to receiving its echo (200 samples);
- **throughput**: 32 MiB of output delivered to a WebSocket client;
- **churn**: 50 cycles of create, attach, stop and delete, with memory before and after and any processes left behind;
- **shutdown**: `agent-bridge stop` with 10 running sessions.

Results on Windows 11 (`docs/measurements/windows-x64.json`; Intel Core i5-12500H, 16 GB, release build of commit `02f4183`, 9.2 MB binary):

| Measure | Result |
|---|---|
| Start-up | 104 ms (p50), 130 ms (max) |
| Idle | 16.2 MiB resident, 0 % CPU |
| 10 sessions + 10 viewers | 25.2 MiB resident, 0 % CPU |
| Keystroke echo | 0.21 ms p50, 15.2 ms p95, 16.0 ms p99 |
| Throughput | 14.2 MiB/s (32 MiB in 2.25 s), 32.2 MiB resident afterwards |
| Create, stop, delete | 233 ms p50, 264 ms p95 per cycle; 26.6 → 26.9 MiB over 50 cycles; 0 processes left |
| Stop with 10 sessions | 126 ms, 0 processes left |

For comparison, `cargo run --release -p bridge-pty --example pty-baseline` measures the bare pseudo-terminal layer without the daemon, the WebSocket or the terminal engine:

| Bare ConPTY | Result |
|---|---|
| Keystroke echo | 0.07 ms p50, 15.7 ms p95, 16.3 ms p99 |
| Throughput | 13.0 MiB/s |

The two distributions match: on Windows, both the ≈ 16 ms echo tail and the throughput ceiling come from ConPTY, which re-renders the console on a frame timer, not from Agent Bridge. Each cycle includes the 150 ms of quiet output that the stop sequence waits for after the process has exited (see [session-lifecycle.md](session-lifecycle.md#stopping)).

Measurements have not yet been taken on Linux or macOS.

## Screenshots of the interface

Take screenshots at the browser's native scale (`--force-device-scale-factor=2` with `viewport: null` in Playwright). Playwright's `deviceScaleFactor` emulation scales the page but not the WebGL drawing buffer, which produces oversized or blank terminals in captures; that is an artefact of emulation, not of real high-density displays.
