# Agent Bridge v0.1.0 — Delivery report

This report records what was built for v0.1.0, how it was verified and what is still missing. Every status below cites its evidence: a test in this repository, a CI run, or a run on a real machine. Nothing was simulated. The test machine runs Windows 11 (build 26200) on an Intel Core i5-12500H with 16 GB. Linux and macOS were verified on GitHub-hosted runners.

## Implementation summary

Agent Bridge is a local web workspace for command-line coding agents. One native binary, `agent-bridge`, provides the command-line tool, the background daemon and the web interface compiled into it.

- **Command line.** `agent-bridge` starts the daemon if needed, waits until it is ready and opens the workspace in the default browser with a one-time sign-in link. There are also `start`, `stop` (it asks before stopping running sessions), `status [--json]`, `open`, `--port`, `--foreground` and `--no-browser`. A running daemon is never moved to another port, and a port held by another program is reported, never taken over.
- **Daemon.** It runs as a single instance (exclusive lock, discovery file, stale-instance detection) and reports start-up through a `READY`/`ERROR` handshake. It is detached from the launching terminal, so it survives that terminal's closing. It listens on loopback only.
- **Agent profiles.** Built-in profiles for Codex, Claude Code, OpenCode and Gemini CLI are added with no extra arguments. Any terminal program can be added as a custom profile, with arguments and environment variables. Programs are found on `PATH`, `.cmd`/`.bat` launchers on Windows are launched safely, and the interface checks whether each program is available.
- **Sessions.** Every session runs in a real pseudo-terminal: ConPTY plus a Job Object on Windows, a Unix PTY with its own session and process group elsewhere. Sessions can be created, renamed, stopped, restarted and deleted. Each one stores a launch-configuration snapshot. The states are `starting`, `running`, `stopping`, `exited`, `failed` and `interrupted`. Stopping a session cleans up its whole process tree. A session interrupted by a crash is never relaunched on its own.
- **Terminal streaming.** WebSocket frames carry absolute output offsets. A browser that attaches or reconnects receives a full-state snapshot built by an `avt` terminal emulator: screen, scrollback, both buffers, cursor and modes. Memory per session is bounded, and flow control is applied per client. One tab controls the terminal, with explicit hand-over; other tabs watch read-only. While no tab is attached, the daemon answers the terminal queries itself.
- **Projects.** Projects are local Git repositories, either imported or cloned. Clones accept `https`, `http`, `ssh`, `git` and `file` URLs; cloning over HTTPS from GitHub is tested. The interface shows the branch, the remote with credentials removed, and whether the tree is dirty. Agent Bridge never pulls, fetches or resets, and removing a project leaves its files in place.
- **Web interface.** React with xterm.js. It has a project sidebar and Single, Split and Quad layouts with resizable panes. Settings cover terminal appearance, agents and about. Every state has a screen: signed out, connecting, stopped, unreachable, empty, failed, exited and interrupted. The workspace (layout, panes, sizes, collapsed projects, preferences) is saved in SQLite and restored on reopening.
- **Security.** The listener is loopback only and needs a token. Single-use launch codes in the URL fragment are exchanged for browser tokens, of which the daemon stores only hashes. Host and Origin are checked, and there is no CORS. Responses carry a strict CSP and security headers, and request and message sizes are bounded. Terminal traffic, tokens and launch codes are never logged. See [docs/security.md](docs/security.md).
- **Distribution.** Five release archives are published with SHA-256 checksums. Each one is self-contained and needs neither Rust nor Node.js. The Windows binary links the C runtime statically.

## Architecture

The final architecture is described in [docs/architecture.md](docs/architecture.md). It follows the brief's Cargo workspace (`bridge-cli`, `bridge-core`, `bridge-daemon`, `bridge-pty`, `bridge-git`, `bridge-storage`) and the `web/` layout, with the stack the brief named: Tokio, Axum, SQLx with SQLite, Clap, Serde, Tracing, UUID and rust-embed; React, TypeScript, Vite, Tailwind and xterm.js over native WebSockets; Git through its command line.

Differences from the brief, and why:

| Brief | Delivered | Reason |
|---|---|---|
| Evaluate `vt100` for terminal state | `avt` 0.21 (Apache-2.0), with Agent Bridge's own snapshot encoder and a tracker for the input modes `avt` doesn't model | `vt100` doesn't expose the main screen while the alternate screen is active, nor scrollback without moving the viewport. Both are needed to rebuild a terminal exactly. Fidelity is checked against recordings of real programs (7/7 faithful). |
| `portable-pty` | `portable-pty` on Linux and macOS; on Windows, Agent Bridge's own ConPTY code with a Job Object | Each Windows session needs a Job Object (*kill on close*) to clean up whole process trees and survive a daemon crash safely, plus control over handle inheritance. `portable-pty` exposes neither. |
| Six crates | The six crates plus `bridge-fixture` | A small deterministic terminal program for the tests: echo, colours, alternate screen, floods, process trees, ignoring hang-ups. It is never shipped. |
| `bridge-cli` | The directory is `crates/bridge-cli`; the package is named `agent-bridge` | So that `cargo install` and the binary carry the product name. |
| Profile format shown as TOML | Profiles live in SQLite only and are edited in the interface or through the API | The brief asks for a single source of truth. There is no configuration file to drift from the database. |
| "Custom CLI" preset | The *Add agent* form in Settings, available at all times | A custom profile has no default command, so a preset would only be an empty form. |
| Daemon and CLI | One binary; `agent-bridge serve` is the daemon | Simplest to install and to keep versions in step. |
| REST and terminal WebSockets | Also an events WebSocket (`/ws/v1/events`) that pushes session, project and profile changes | Keeps every tab current without polling. |

## Feature status

| Area | Feature | Status |
|---|---|---|
| CLI | `agent-bridge` (start if needed and open), `start`, `stop`, `status`, `open`, `--port`, `--foreground`, `--no-browser` | Done |
| CLI | Daemon outlives the launching terminal | Done |
| Daemon | Single instance, discovery file, stale-instance detection, start-up handshake | Done |
| Daemon | Loopback-only listener, data directory per platform, daily log rotation | Done |
| Profiles | Built-in Codex, Claude Code, OpenCode, Gemini CLI (no added arguments) | Done |
| Profiles | Create, edit and delete custom profiles; arguments; environment overrides; availability check | Done |
| Profiles | Windows `.cmd`/`.bat` launchers without shell interpolation | Done |
| Sessions | Create, rename, stop, restart, delete; several sessions per profile; launch snapshots | Done |
| Sessions | States, exit codes, `interrupted` after a crash, never relaunched automatically | Done |
| Sessions | Clean-up of whole process trees on stop and on daemon shutdown | Done |
| Terminals | Real PTYs, resize, colours, Unicode, alternate screen, Ctrl+C, paste, mouse and focus modes | Done |
| Terminals | Snapshots for attaching and reconnecting, 2,000 lines of scrollback, bounded memory, backpressure | Done |
| Terminals | One controlling tab, explicit control transfer, view-only tabs | Done |
| Terminals | Restoring live processes after a daemon crash or reboot | Not in v0.1.0 (by design, see the brief's §11) |
| Projects | Import a local repository; clone a remote one; branch, remote and status | Done |
| Projects | Remove a project without touching its files | Done |
| Interface | Sidebar, Single, Split and Quad layouts, resizable panes | Done |
| Interface | Settings (appearance, agents, about, sign out), a screen for every state | Done |
| Interface | Workspace saved and restored | Done |
| Security | Tokens, one-time links, Host and Origin checks, no CORS, CSP, limits, no secrets in logs | Done |
| Distribution | Five targets, archives, SHA-256 checksums, web interface embedded | Done |
| Distribution | Signed or notarized binaries | Not done |
| Distribution | Windows on Arm build | Not done |

## Acceptance criteria

CI runs referred to below:

- [CI on `a40f8ce`, the tagged commit](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46322454682) (all 12 jobs passed): Rust tests and clippy on three systems, end-to-end in Chromium and Firefox on three systems, the interface and clone checks on three systems, and the release binary with its start-up test on three systems.
- [Release workflow for `v0.1.0`](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46323465269): five targets built; four started and tested on their own systems.

| AC | Status | Evidence |
|---|---|---|
| AC-01 Startup | PASS | `the_daemon_lifecycle_is_driven_from_the_command_line` (bridge-cli, CI on 3 OS). In the start-up test, `agent-bridge` opened the runner's default browser on Windows and macOS, and that browser loaded the interface and signed in with the one-time link. On Linux the link was handed to `xdg-open`; with no opener it was printed. The interface check, on 3 OS, starts with `agent-bridge --no-browser`, signs in with the printed link and uses the interface. |
| AC-02 Daemon independence | PASS | `the_daemon_outlives_the_terminal_it_was_started_from` (bridge-cli, CI on 3 OS). The command runs in a real pseudo-terminal, which is then hung up and has its process tree killed; the daemon keeps answering. |
| AC-03 Real CLI | PASS | In a real browser, the interface check starts the system shell (PowerShell, `sh`) from the New session dialog, types commands, interrupts one with Ctrl+C and edits a file in Vim (CI on 3 OS). Codex was also started from the dialog on Windows with the published binary and drew its screen. |
| AC-04 Extensible profiles | PASS | The interface check adds the shell as a custom agent in Settings and runs it (CI on 3 OS); e2e scenario "a custom agent can be added and validated" (Chromium and Firefox, 3 OS). No source change is involved. |
| AC-05 Multiple sessions | PASS | `ten_sessions_of_one_agent_keep_their_input_and_output_apart` (bridge-daemon, CI on 3 OS) runs 10 fixture sessions in two projects. Each receives three rounds of input at once and echoes only its own. `scripts/measure.mjs` ran 10 sessions with 10 viewers on Windows. |
| AC-06 Multiple instances | PASS | The same test runs 10 instances of one profile. In the interface check's Quad layout, four instances of the shell profile run side by side and each shows only its own output (CI on 3 OS). |
| AC-07 Project navigation | PASS | e2e `persistence.spec.ts` scenario 1: switching projects back and forth and collapsing one keeps both sessions running with the same process ids (Chromium and Firefox, 3 OS). |
| AC-08 Browser persistence | PASS | e2e `persistence.spec.ts` scenario 2: the whole browser context is closed, and the sessions keep their processes while a separate client types into one (Chromium and Firefox, 3 OS). |
| AC-09 Terminal restoration | PASS | The same scenario reopens the browser: the same sessions come back in the same Split panes, live and in control, showing output written before and during the absence. e2e "reconnecting after a reload restores the full screen". Terminal fidelity is 7/7: snapshots rebuild recordings of vim, less, nano, tmux, top, whiptail and curses exactly, cell by cell, at 33–34 cut points each (CI on Linux). |
| AC-10 Terminal fidelity | PASS | bridge-pty tests (CI on 3 OS) cover colours, cursor movement, the alternate screen, raw keys, Ctrl+C, Unicode split across reads and resize. In the interface check, Vim opens on the alternate screen, takes insert mode, text, Escape and `:wq`, and returns to the main screen; Ctrl+C, Ctrl+D and paste also work (CI on 3 OS). Codex and OpenCode run on the alternate screen on Windows. Terminal fidelity: see AC-09. One upstream limitation is listed below (MSYS2 programs on Windows). |
| AC-11 Layout | PASS | The interface check's Quad layout has four live shells, each started from its pane's own button and typed into separately (CI on 3 OS). e2e "layouts split the workspace and survive a reload"; the persistence scenarios use Split (Chromium and Firefox, 3 OS). |
| AC-12 Git import | PASS | The interface check imports a repository through the import dialog (CI on 3 OS); e2e "a local repository can be imported"; bridge-git tests for branch, head, remote, detached heads, unborn branches and worktrees. |
| AC-13 Git clone | PASS | `scripts/clone-check.mjs` clones this project's public GitHub repository through the API over HTTPS. It checks that the clone records its remote and runs `git log` in a session in the clone, which prints the clone's last three commits (CI on 3 OS, and with the published Windows binary on the test machine). bridge-git tests cover local clones, refusing to overwrite destinations, URL validation and credential redaction. |
| AC-14 Process cleanup | PASS | `stopping_terminates_the_whole_process_tree` and `programs_ignoring_hangup_are_killed` (bridge-pty, CI on 3 OS). The interface check confirms that no process is left after Stop (CI on 3 OS). On Windows, `scripts/measure.mjs` left 0 processes after 50 create/stop/delete cycles, and `scripts/real-agents.mjs` left 0 after stopping Codex, Claude Code and OpenCode. The documented behaviour is in [docs/session-lifecycle.md](docs/session-lifecycle.md). |
| AC-15 Daemon shutdown | PASS | `a_clean_shutdown_stops_agents_and_keeps_their_history` (bridge-daemon, CI on 3 OS); `agent-bridge stop` with confirmation (bridge-cli). On Windows, `scripts/measure.mjs` stopped 10 sessions in 126 ms and left 0 processes. |
| AC-16 Workspace restoration | PASS | e2e: layouts survive a reload, and a new browser context reopens the same layout with the same sessions in the same panes (Chromium and Firefox, 3 OS). bridge-storage covers the workspace-state tests. |
| AC-17 Error handling | PASS | The interface check (CI on 3 OS) shows that a folder that isn't a repository is refused in the import dialog with "not a Git working tree", that a missing command is reported as not found in the agent editor, and that the New session dialog won't start a profile whose program is missing. bridge-pty tests cover missing commands, directories, non-executable files and missing working directories. bridge-git covers missing and plain directories, protected clone destinations, URLs that try option injection, authentication failures recognised in Git's output, and credentials removed from messages. bridge-daemon covers the API's error codes: `not_a_repository`, `invalid_input`, `not_found`, `session_active` and `project_has_active_sessions`. |
| AC-18 Security | PASS | `requests_are_restricted_to_loopback_origins_and_authenticated_clients`, `preflights_path_traversal_and_other_interfaces_are_refused` and `launch_codes_grant_single_use_browser_tokens` (bridge-daemon, CI on 3 OS). e2e: the one-time link can't be reused, a visit without a link is refused, the API rejects foreign origins and the CSP is strict. `logs_and_stored_state_never_hold_terminal_traffic_or_secrets` (bridge-cli). |
| AC-19 Cross-platform | PASS | Every core feature is tested on Windows, Linux and macOS in CI with real processes and real browsers: Rust tests, end-to-end, interface check, clone check and the release binary's start-up test. Limits: real agents and performance were measured on Windows only, Linux arm64 has only the start-up test, and macOS Intel is built but never run (see Platform support). |
| AC-20 Distribution | PASS | The web interface is embedded with rust-embed. In the release workflow, each binary is started on its own system before it is packaged, and the downloaded Windows archive was run again on the test machine. On Linux and macOS it runs with `PATH=/usr/bin:/bin` and an empty environment, where the test shows that `cargo`, `rustc`, `node` and `npm` are absent; the linked libraries are only system libraries. On Windows only system DLLs are linked and the C runtime is static, so no Visual C++ Redistributable is needed. |

No criterion is FAIL, PARTIAL or NOT TESTED.

## Test results

| Suite | Result | Where |
|---|---|---|
| Rust | 128 pass on Windows, 118 on Linux, 117 on macOS, none failed or ignored (some tests are specific to one platform) | `cargo test --workspace`, CI on Windows, Linux and macOS |
| Clippy, rustfmt, minimum Rust 1.94 | clean | CI |
| Web unit (Vitest) | 30 pass | CI, locally |
| Web lint, types, formatting | clean | CI |
| End-to-end (Playwright) | 17 scenarios × Chromium and Firefox pass | CI on 3 OS; locally in Edge and Firefox |
| Terminal fidelity | 7/7 recordings rebuilt faithfully | CI on Linux |
| Interface check | passes | CI on 3 OS; on the test machine with the published Windows binary in Edge |
| Clone check | passes | CI on 3 OS; on the test machine with the published Windows binary |
| Release start-up test | passes on 4 targets | Release workflow |

- **PTY tests** (`bridge-pty`, 35 tests, CI on 3 OS). Line and raw input, Ctrl+C, colours, Unicode split across reads, cursor movement, alternate screen, resize, large output without stalls, independent sessions, exit codes, environment overrides and removals, missing working directories, whole-tree termination, programs that ignore hang-ups, a hang-up right after spawning, exact arguments to `.cmd` launchers, command resolution, Windows quoting and refused batch arguments.
- **Security tests** (bridge-daemon, bridge-cli, e2e). Foreign `Host` (DNS rebinding) and `Origin` (CSRF, cross-site WebSocket) requests are refused, and nothing answers without a token. CORS preflights are refused and no `Access-Control-Allow-*` header is sent. Encoded path traversal fails. Nothing answers on the machine's non-loopback address. A launch code works once, a browser token can't mint launch codes, and a revoked token stops working. The CSP is checked for validity. At `trace` logging, typed input and a secret in the daemon's environment reach no log or stored file.
- **Cross-platform.** All suites except real agents and performance run in CI on `windows-latest`, `ubuntu-latest` and `macos-latest`. The release binaries are built on Ubuntu 22.04 (x64 and arm64), Windows and macOS.
- **Full details** are in [docs/testing.md](docs/testing.md).

### Real agents

| Agent | Result |
|---|---|
| Codex | **Really tested** on Windows. With `scripts/real-agents.mjs` the session started, first output came at 36 ms, the alternate screen was used, control was held, a 100 × 30 resize was acknowledged, Stop took 14 ms and 0 processes were left. It was also started from the New session dialog in a real browser twice, with a CI-built binary and with the published v0.1.0 binary. Each time it drew its screen on the alternate screen (16 and 4 non-blank lines) and stopped with no process left. |
| Claude Code | **Really tested** on Windows with `scripts/real-agents.mjs`. First output came at 43 ms, on the main screen. Control was held, the resize was acknowledged, Stop took 493 ms and 0 processes were left. |
| OpenCode | **Really tested** on Windows with `scripts/real-agents.mjs`. First output came at 31 ms, on the alternate screen. Control was held, the resize was acknowledged, there were 2 processes in the tree, Stop took 78 ms and 0 processes were left. |
| Gemini CLI | **Not available.** It isn't installed on the test machine. The built-in profile exists and reports "`gemini` was not found in PATH". |

- What "tested" covers: starting the real agent in a real terminal, its first screen, control, resize, stop and clean-up.
- No prompt was sent and no question was answered. Each agent stayed at its first screen (an update prompt, a folder-trust question, the main screen) until it was stopped. Nothing was sent to an agent's service, and no agent configuration was changed.
- On Linux and macOS no real agent was run. CI has no agent credentials, so there the agent-like behaviour is covered by the `bridge-fixture` program and by real shells and Vim.
- Fixture-based features: multiple sessions, flow control and floods, process trees, programs ignoring hang-ups, exit codes, crash recovery, and performance.

## Performance

Measured on Windows 11 (Intel Core i5-12500H, 16 GB) with `scripts/measure.mjs`, release build of commit `02f4183`. The method is in [docs/testing.md](docs/testing.md#performance), and the raw results are in `docs/measurements/windows-x64.json`.

| Measure | Result |
|---|---|
| Start-up to a responding daemon | 104 ms p50, 130 ms max |
| Idle daemon | 16.2 MiB resident, 0 % CPU |
| 10 sessions + 10 viewers | 25.2 MiB resident, 0 % CPU |
| Keystroke echo through the daemon | 0.21 ms p50, 15.2 ms p95, 16.0 ms p99 |
| Output throughput | 14.2 MiB/s |
| Create, attach, stop and delete | 233 ms p50 per cycle; 26.6 → 26.9 MiB over 50 cycles; 0 processes left |
| Stop with 10 sessions | 126 ms, 0 processes left |
| Binary size | 9.2 MB (Windows x64, the measured build) |

The published v0.1.0 Windows binary is 9,377,280 bytes (9.4 MB), slightly larger because the C runtime is now linked statically. The performance figures weren't measured again on it. The bare ConPTY layer measures 0.07 ms p50, 15.7 ms p95 and 13.0 MiB/s on the same machine, so the echo tail and the throughput ceiling come from ConPTY, not from Agent Bridge. No measurements were taken on Linux or macOS.

## Security

The protections are listed under Implementation summary and detailed in [docs/security.md](docs/security.md). Known limitations:

- The threat model is one user on their own computer. Software already running as that user can read the data directory, including the CLI token, just as it could read the agents' own credentials.
- Profile environment overrides are stored in plain text in the local database. The editor warns about this; agents should keep reading their own credentials.
- Agents inherit the user's environment, as in a terminal. That environment isn't stored.
- Release binaries are neither signed nor notarized. Users should check the SHA-256 checksums.
- On Linux and macOS, an agent that ignores `SIGHUP` can outlive a *killed* daemon; a clean stop kills it.

## Platform support

| Platform | Compilation | Automated tests | Real execution | Limitations |
|---|---|---|---|---|
| Windows x64 | CI and release | Rust, e2e (Chromium, Firefox), interface and clone checks, start-up test with the default browser | The development machine (Windows 11): all suites, real agents, performance, and the published binary | ConPTY echo floor (≈ 16 ms p95) and ≈ 14 MiB/s; MSYS2 programs can lose the first key after a resize; not signed |
| Linux x64 | CI and release (Ubuntu 22.04, glibc 2.35+) | Rust, e2e, fidelity, interface and clone checks, start-up test in a stripped environment | CI runners only | No real agents or performance measured; the browser launch is tested with a stand-in `xdg-open` |
| Linux arm64 | Release (Ubuntu 22.04 arm64) | Start-up test only | arm64 runner | Other suites not run on arm64 |
| macOS arm64 | CI and release | Rust, e2e, interface and clone checks, start-up test with the default browser | CI runners only | No real agents or performance measured; not notarized |
| macOS x64 | Release (cross-compiled) | None | Never run | Expected to work, unverified |

More detail is in [docs/platform-support.md](docs/platform-support.md).

## Known limitations

- Real agents and performance were only measured on Windows.
- Gemini CLI has never been run.
- The agents were only started, displayed, resized and stopped. No conversation with an agent is part of the tests.
- Sessions don't survive the daemon. After a crash or a reboot they are `interrupted` and must be restarted by hand (the brief's v0.1.0 limit).
- A reconnecting browser receives the last 2,000 lines of scrollback.
- When a snapshot is restored, the blank cells at the end of each row are not written, except on the bottom row of a full screen, which can then wrap differently if the terminal is narrowed afterwards. The screen itself is identical.
- On Windows, ConPTY adds up to one frame (≈ 16 ms) to keystroke echo and caps throughput at about 14 MiB/s.
- On Windows, programs built on MSYS2 (Git Bash, Git's Vim) can lose the first key typed after a terminal resize. Their runtime sometimes delivers the new size only with the next key and drops that key. Native console programs are unaffected. In probes that typed 50 ms after a resize, Git's bash lost the key in 6 of 12 runs and `cmd.exe` in none of 14.
- A new session starts at a default size (120 × 32), and its pane then fits it, so every agent redraws once just after starting.
- On Linux and macOS, an agent that ignores `SIGHUP` can outlive a killed daemon.
- One user on one machine: no remote access, no sharing, English interface only.
- Profile environment variables are stored in plain text.
- Binaries aren't signed or notarized. There's no Windows on Arm build. Safari has only been exercised by the macOS start-up test (loading and signing in), and macOS Intel has never run.

## GitHub

| | |
|---|---|
| Repository | https://github.com/OmegaMc1331/agent-bridge |
| Branch | `main` |
| Tagged commit | `a40f8ce0fb4fc1785b096ec5d68cf9f8d02db07c` (Date the 0.1.0 release) |
| Final commit | The commit that adds this report, right after the tagged commit; it changes no code |
| Tag | `v0.1.0` |
| Release | https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.1.0 |
| CI | [CI on `a40f8ce`](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46322454682): 12 of 12 jobs passed. [Release workflow](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46323465269): web build, 5 target builds, 4 start-up tests and the publish step passed. |

Release assets: five archives, each holding the binary, `README.md`, `LICENSE` and `CHANGELOG.md`, plus `SHA256SUMS`. They were downloaded again into an empty folder, and `sha256sum -c SHA256SUMS` reported all five OK.

| Archive | Size | Run before publishing |
|---|---|---|
| `agent-bridge-v0.1.0-x86_64-pc-windows-msvc.zip` | 3,700,010 bytes | Start-up test, default browser signed in; the downloaded copy passed the interface check (with Codex) and the clone check on the test machine |
| `agent-bridge-v0.1.0-x86_64-unknown-linux-gnu.tar.gz` | 3,788,247 bytes | Start-up test in a stripped environment (Ubuntu 22.04) |
| `agent-bridge-v0.1.0-aarch64-unknown-linux-gnu.tar.gz` | 3,622,083 bytes | Start-up test in a stripped environment (Ubuntu 22.04 arm64) |
| `agent-bridge-v0.1.0-aarch64-apple-darwin.tar.gz` | 3,454,344 bytes | Start-up test in a stripped environment, default browser signed in |
| `agent-bridge-v0.1.0-x86_64-apple-darwin.tar.gz` | 3,647,647 bytes | None (cross-compiled, never run) |

`SHA256SUMS`:

```
5feb3b8cf6c074efa8668d138293402f882d1664d843787d85f1867895c81318  agent-bridge-v0.1.0-aarch64-apple-darwin.tar.gz
0c45c0ead0eaa444fc4104c082a92d130f7165759e3d5b8c416239a1f51d373a  agent-bridge-v0.1.0-aarch64-unknown-linux-gnu.tar.gz
fcc967142f78c269e26bda0d8e8a7ab64851611505dbb36a78db3cef036378d2  agent-bridge-v0.1.0-x86_64-apple-darwin.tar.gz
b472cd2e7afe4e9350a0df14a18f920b11ab5cc3167215b471ef9f55e52e264d  agent-bridge-v0.1.0-x86_64-pc-windows-msvc.zip
9bfdb322ef12014b2bdc701fc8f5a0fe4e7ff0370919e2a74f83df5b984d9afe  agent-bridge-v0.1.0-x86_64-unknown-linux-gnu.tar.gz
```

## Next version

- **Start sessions at their pane's size.** That avoids the redraw right after start, and, on Windows, the lost first key in MSYS2 programs.
- **Real agents on Linux and macOS**, plus Linux and macOS performance numbers.
- **Gemini CLI** on a machine where it is installed.
- **Signed Windows binaries and notarized macOS binaries**, and a Windows on Arm build.
- **Write the trailing blanks of the bottom row** in snapshots only when they are visible, as for the other rows.
- **Sessions that survive a daemon restart.** This needs a separate process holding the PTYs, which v0.1.0 deliberately doesn't attempt.
- **Encrypted or OS-keychain storage** for profile environment variables.
