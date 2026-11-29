# Agent Bridge

**One workspace. Independent agents.**

Agent Bridge runs your command-line coding agents (Codex, Claude Code, OpenCode, Gemini CLI or any other terminal program) in real terminals on your computer, and lets you work with all of them side by side from one local web page.

![Agent Bridge running Codex, Claude Code, OpenCode and a PowerShell session in the Quad layout](docs/images/workspace.png)

Each agent runs exactly as it would in your own terminal: its own process, its own login, its own configuration, its own permission prompts. Agent Bridge does not talk to any AI provider, does not read or rewrite what agents say, does not coordinate them, and never types for you. It gives each one a faithful terminal and keeps them organised by project.

- **Real terminals.** Every session is a pseudo-terminal (ConPTY on Windows, a Unix PTY elsewhere) rendered with xterm.js: colours, the alternate screen, mouse, bracketed paste and resizing all work.
- **Sessions that survive the browser.** Close the tab, reload, open a second window: agents keep running and every view is restored exactly, scrollback included.
- **Single, Split and Quad layouts** to watch and drive up to four agents at once.
- **Projects are Git repositories** you import or clone. Agent Bridge shows the branch and never pulls, resets or commits.
- **One controller per session.** Any number of tabs can watch; one types. Taking control is explicit.
- **Clean stops.** Stopping a session ends the agent and everything it started. After a crash, sessions are marked *interrupted* and are never relaunched behind your back.
- **Local only.** One small native binary with the interface built in. No account, no cloud service, no telemetry, nothing loaded from the internet. It listens on `localhost` only and requires a sign-in token.

## Install

Download the archive for your platform from the [latest release](https://github.com/OmegaMc1331/agent-bridge/releases/latest), check it against `SHA256SUMS`, and put `agent-bridge` (or `agent-bridge.exe`) somewhere on your `PATH`.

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

You also need [Git](https://git-scm.com/) for projects, and the agents you want to use, installed with their own installers. Sign in to each agent once in a regular terminal if it asks you to. See [platform support](docs/platform-support.md) for requirements and what is tested where.

To build from source instead, see [CONTRIBUTING.md](CONTRIBUTING.md#building).

## Use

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

The workspace is at <http://localhost:7432>. Opening it requires the sign-in link the command line opens for you; if a page says you are not signed in, run `agent-bridge open`.

In a terminal, select text and press Ctrl+Shift+C (Cmd+C on macOS) to copy.

### Agents

Codex (`codex`), Claude Code (`claude`), OpenCode (`opencode`) and Gemini CLI (`gemini`) are configured out of the box, with no extra arguments. Add any other terminal program in **Settings → Agents**: a command, arguments and environment variables. Agent Bridge never adds arguments of its own, in particular none that skip an agent's approvals. See [agent profiles](docs/agent-profiles.md).

### Data

Everything is stored in one folder: `%LOCALAPPDATA%\AgentBridge` on Windows, `~/Library/Application Support/AgentBridge` on macOS, `~/.local/share/agent-bridge` on Linux (or `AGENT_BRIDGE_HOME`). It holds the SQLite database, the discovery file of the running instance and the logs. Terminal input and output are never written to the logs. Removing a project from Agent Bridge never deletes its files.

## Security

Agent Bridge exposes terminals that can run anything you can, so it is locked down: loopback-only listener, a token for every request, Host and Origin checks against DNS rebinding and cross-site requests, no CORS, a strict Content Security Policy, no shell in between when starting programs, and no credentials collected or stored. Read [docs/security.md](docs/security.md) for the details and [SECURITY.md](SECURITY.md) to report a vulnerability.

## Documentation

- [Architecture](docs/architecture.md)
- [Agent profiles](docs/agent-profiles.md)
- [Session lifecycle](docs/session-lifecycle.md)
- [Terminal protocol and REST API](docs/terminal-protocol.md)
- [Security](docs/security.md)
- [Platform support](docs/platform-support.md)
- [Testing and performance](docs/testing.md)

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
