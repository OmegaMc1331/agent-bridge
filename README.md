# Agent Bridge

**One workspace. Independent agents.**

Agent Bridge runs your command-line coding agents (Codex, Claude Code, OpenCode, Gemini CLI or any other terminal program) in real terminals on your computer, and lets you work with all of them side by side from one local web page.

![Agent Bridge running Codex, Claude Code, OpenCode and a PowerShell session in the Quad layout](docs/images/workspace.png)

Each agent runs exactly as it would in your own terminal: its own process, its own login, its own configuration, its own permission prompts. Agent Bridge does not talk to any AI provider, does not read or rewrite what agents say, does not coordinate them, and never types for you.

## Features

- **Real terminals.** Every session is a pseudo-terminal (ConPTY on Windows, a Unix PTY elsewhere) rendered with xterm.js: colours, the alternate screen, mouse, bracketed paste and resizing all work.
- **Sessions that outlive the browser.** Close the tab or the whole browser, reload, open a second window: agents keep running and every view comes back exactly as it was, scrollback included.
- **Single, Split and Quad layouts** to watch and drive up to four agents at once, with resizable panes.
- **Projects are Git repositories** you import from disk or clone. Agent Bridge shows the branch and never pulls, resets or commits.
- **One controller per session.** Any number of tabs can watch; one types. Taking control is explicit.
- **Clean stops.** Stopping a session ends the agent and everything it started. After a crash, sessions are marked *interrupted* and are never relaunched behind your back.
- **Local and locked down.** One small native binary with the interface built in. No account, no cloud service, no telemetry, nothing loaded from the internet. It listens on `localhost` only, needs a sign-in token for every request, and checks Host and Origin headers against DNS rebinding and cross-site requests. See [security](docs/security.md).

## Installation

Download the archive for your platform from the [latest release](https://github.com/OmegaMc1331/agent-bridge/releases/latest), check it against `SHA256SUMS`, extract it and put `agent-bridge` (or `agent-bridge.exe`) somewhere on your `PATH`. Nothing else is needed to run it: no Rust, no Node.js.

| Platform | Archive |
|---|---|
| Windows x64 | `agent-bridge-v0.1.0-x86_64-pc-windows-msvc.zip` |
| Linux x64 | `agent-bridge-v0.1.0-x86_64-unknown-linux-gnu.tar.gz` |
| Linux arm64 | `agent-bridge-v0.1.0-aarch64-unknown-linux-gnu.tar.gz` |
| macOS Apple silicon | `agent-bridge-v0.1.0-aarch64-apple-darwin.tar.gz` |
| macOS Intel | `agent-bridge-v0.1.0-x86_64-apple-darwin.tar.gz` |

```sh
sha256sum -c SHA256SUMS --ignore-missing          # Linux
shasum -a 256 -c SHA256SUMS --ignore-missing      # macOS
```

```powershell
Get-FileHash agent-bridge-v0.1.0-x86_64-pc-windows-msvc.zip -Algorithm SHA256   # Windows
```

The binaries are not code-signed: Windows SmartScreen may warn on first run, and macOS quarantines downloaded files (`xattr -d com.apple.quarantine agent-bridge` after checking the checksum).

You also need [Git](https://git-scm.com/) for projects, and the agents you want to use, each installed with its own installer.

## Quick start

```sh
agent-bridge
```

starts Agent Bridge in the background if it is not running, waits until it is ready, opens the workspace in your browser and returns. Then:

1. **Add a project**: import a Git repository from your disk or clone one.
2. **Start a session**: pick an agent. It starts in the project folder, in a terminal sized to the pane.
3. **Arrange**: choose Single, Split or Quad and put sessions in panes. Rename, stop, restart or delete sessions from their menu.

| Command | |
|---|---|
| `agent-bridge` | Start if needed and open the workspace. |
| `agent-bridge start` | Start without opening the browser. |
| `agent-bridge open` | Open the workspace of the running Agent Bridge. |
| `agent-bridge status [--json]` | Show whether it runs, where, and how many sessions are active. Exit code 3 when not running. |
| `agent-bridge stop [--yes]` | Stop every session and Agent Bridge. Asks first when sessions are running. |

| Option | |
|---|---|
| `--port <PORT>` | Port of the local interface. Default `7432`, or `AGENT_BRIDGE_PORT`. A running Agent Bridge is never moved to another port. |
| `--foreground` | Run in this terminal instead of the background; stop with Ctrl+C. |
| `--no-browser` | Print a single-use sign-in link instead of opening a browser. |

The workspace is at <http://localhost:7432>. Opening it needs the sign-in link that the command line opens for you; if a page says you are not signed in, run `agent-bridge open`. In a terminal, select text and press Ctrl+Shift+C (Cmd+C on macOS) to copy.

## Supported agents

Four agents are configured out of the box. Agent Bridge runs them with no extra arguments, so each one asks for approvals exactly as it does in a terminal.

| Agent | Command | Checked with a real installation |
|---|---|---|
| [Codex](https://github.com/openai/codex) | `codex` | Yes (Windows) |
| [Claude Code](https://github.com/anthropics/claude-code) | `claude` | Yes (Windows) |
| [OpenCode](https://github.com/sst/opencode) | `opencode` | Yes (Windows) |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | `gemini` | No, it was not installed on the test machine |

Install and sign in to each agent the usual way first. Settings shows which agents are found on your `PATH`.

## Custom agent profiles

Any program that runs in a terminal can be added in **Settings → Agents** without touching the code: a name, a command (looked up on `PATH`, or a path), arguments (one per line, passed exactly as written, never through a shell) and environment variables. Several sessions of the same profile can run at once. Agent Bridge never adds arguments of its own, in particular none that skip an agent's approvals. Details in [agent profiles](docs/agent-profiles.md).

## Session persistence

Agents run in the Agent Bridge daemon, not in the browser:

- Closing a tab or the whole browser does not stop anything. When you come back, the same sessions are there and each terminal is restored from a snapshot of its full state (screen, scrollback, colours, cursor and modes), including output produced while no browser was open.
- Closing the terminal you started `agent-bridge` from does not stop the daemon either.
- `agent-bridge stop` ends every session cleanly and keeps its last screen, which stays visible until you restart or delete the session.
- If the daemon dies (a crash, a kill, a reboot), its sessions lose their terminal. On Windows the agents end with it. On Linux and macOS they receive `SIGHUP`, which ends almost every program, but a program that ignores it can keep running ([details](docs/platform-support.md#after-a-crash-on-linux-and-macos)). On the next start the sessions are marked *interrupted*, keep their last saved screen and are **never relaunched automatically**; restart them when you want.
- The workspace (layout, panes, pane sizes, collapsed projects, preferences) is saved and restored.

All of it is stored locally in `%LOCALAPPDATA%\AgentBridge` on Windows, `~/Library/Application Support/AgentBridge` on macOS and `~/.local/share/agent-bridge` on Linux (or `AGENT_BRIDGE_HOME`). Terminal input and output are never written to the logs. See [session lifecycle](docs/session-lifecycle.md).

## Supported platforms

| Platform | Status |
|---|---|
| Windows 10 1809+ / 11, x64 | Tested on a real machine (all suites, real agents, performance) and in CI. |
| Linux x64 | Tested in CI (Rust, end-to-end, terminal fidelity, release binary). |
| macOS, Apple silicon | Tested in CI (Rust, end-to-end, release binary). |
| Linux arm64 | Release binary built and smoke-tested on an arm64 runner. |
| macOS, Intel | Release binary cross-compiled; not run. |

Browsers: tested with Microsoft Edge, Chromium and Firefox. See [platform support](docs/platform-support.md).

## Development

```sh
cd web && npm ci && npm run build && cd ..
cargo build --release -p agent-bridge
```

needs Rust 1.94+, Node.js 24+ and a C compiler. [CONTRIBUTING.md](CONTRIBUTING.md) covers the development workflow, the dev server and the checks to run. Reference documentation:

- [Architecture](docs/architecture.md)
- [Agent profiles](docs/agent-profiles.md)
- [Session lifecycle](docs/session-lifecycle.md)
- [Terminal protocol and REST API](docs/terminal-protocol.md)
- [Security](docs/security.md)
- [Platform support](docs/platform-support.md)
- [Testing and performance](docs/testing.md)

## Current limitations

- Real agents and performance were only measured on Windows. Linux and macOS are covered by automated tests in CI, not by daily use.
- Gemini CLI has not been run with a real installation.
- On Windows, ConPTY adds up to one frame (about 16 ms) to keystroke echo and caps output at roughly 14 MiB/s.
- On Windows, programs built on MSYS2, such as Git Bash and Git's Vim, can lose the first key typed after a terminal resize; this comes from their runtime ([details](docs/platform-support.md#windows)).
- On Linux and macOS, if the daemon is killed, an agent that ignores `SIGHUP` can outlive it.
- Sessions do not survive the daemon: after a crash or a reboot they are *interrupted* and must be restarted by hand.
- A reconnecting browser gets the last 2,000 lines of scrollback.
- One user on one machine: no remote access, no sharing, and the interface is in English only.
- Profile environment variables are stored in plain text in the local database.
- Binaries are not signed or notarized; there is no Windows on Arm build yet; Safari is untested.

## Contributing

Bug reports, platform reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) for reporting vulnerabilities privately.

## License

[MIT](LICENSE)
