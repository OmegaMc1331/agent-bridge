# Agent Bridge

Agent Bridge runs your command-line coding agents in real terminals on your computer, and shows them side by side in one local web page. Each agent keeps its own process, login, configuration and permission prompts. Agent Bridge never types for you and does not contact any AI provider.

![Agent Bridge with two groups of tabs: a PowerShell session and a build in one, two more sessions in the other, and a dot on a tab that has new output](docs/images/workspace.png)

## Features

- **Sessions outlive the browser.** Close the page and come back later: agents keep running, and each terminal returns with its history.
- **Tabs, groups and layouts.** Split the workspace, search a terminal, and use the command palette or shortcuts that leave your agents their keys.
- **A Git working tree for each agent.** Create, switch and remove them from the interface, and review changes, branches and history. Agent Bridge never commits, merges or pushes.
- **Supervision.** See which sessions run, print or have ended, what they use, and get notified when one fails.
- **Local integrations.** Your own programs can read sessions and events through an API, with tokens you limit and revoke.

<a id="windows"></a><a id="linux-and-macos"></a><a id="manual-installation"></a>
## Installation

**Windows**, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 | iex
```

**Linux and macOS:**

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh
```

The installer checks the download against its SHA-256 checksum and needs no administrator rights. You can [read the script first](docs/installation.md#trust-model), or [install by hand](docs/installation.md#manual-installation).

<a id="supported-platforms"></a>
You need:

- Windows 10 (1809) or 11 on x64, Linux with glibc 2.35 or later, or macOS 11 or later. Linux and macOS run on x64 and ARM64.
- [Git](https://git-scm.com/) 2.36 or later, and a recent browser.
- At least one agent, installed and signed in.

The binaries are not code-signed, so Windows or macOS may warn about one downloaded with a browser.

<a id="update"></a><a id="a-specific-version"></a><a id="upgrading-from-v010"></a><a id="upgrading-from-v02x"></a><a id="upgrading-from-v030"></a><a id="upgrading-from-v040"></a><a id="upgrading-from-v050"></a><a id="upgrading-from-v051"></a><a id="upgrading-from-v100"></a><a id="upgrading-from-v100-rc1"></a><a id="upgrading-from-v100-rc2"></a><a id="upgrading-from-v100-rc3"></a><a id="upgrading-from-v100-rc4"></a>
### Updating

**Stopping Agent Bridge ends every running session.** Finish your work, then run:

```sh
agent-bridge stop
```

Run the installer again and start `agent-bridge`. Your projects, profiles and settings are kept. [Going back and uninstalling](docs/installation.md#going-back-to-an-earlier-version) are described in the installation guide.

## Quick start

1. Open a new terminal and run `agent-bridge`. Your browser opens, already signed in.
2. Choose **Import a local repository** and pick a Git repository.
3. Choose **New session**, pick an agent and a name.
4. Work with the agent as in any terminal. Closing the browser does not stop it; `agent-bridge open` brings the page back.
5. When you have finished, `agent-bridge stop` ends every session.

[Getting started](docs/getting-started.md) explains each step.

<a id="custom-agent-profiles"></a>
## Supported agents

Any command-line program can run as an agent. These have a built-in profile:

| Agent | Command | Reports its state |
|---|---|---|
| Claude Code | `claude` | Yes, with an adapter you turn on |
| Codex CLI | `codex` | Experimental |
| OpenCode | `opencode` | Experimental |
| Gemini CLI | `gemini` | No |
| Antigravity CLI | `agy` | No |

Signed-in agents were tested on Windows only, and Gemini CLI never was. See [what was tested](docs/platform-support.md#agents).

<a id="current-limitations"></a><a id="session-persistence"></a>
## Before you rely on it

- **Agents have your permissions.** Agent Bridge is not a sandbox: an agent can do whatever you could do in a terminal.
- **Sessions end with Agent Bridge.** After a crash or a restart of the computer, they are marked *interrupted* and you restart them yourself.
- **One person, one computer.** It listens on `localhost` only. Using it from another machine is not supported.
- **Profile variables are stored in plain text.** Keep API keys out of profiles.

[Known limitations](docs/known-limitations.md) lists the rest, including the checks that were not completed for 1.0.

## Documentation

- [User guide](docs/README.md#user-guide): agents, workspace, Git, supervision, settings, [troubleshooting](docs/troubleshooting.md)
- [Developer reference](docs/README.md#developer-reference): [integration API](docs/integration-api.md), SDKs, adapters, protocols
- [Security and compatibility](docs/README.md#security-and-compatibility): [security](docs/security.md), data, [supported platforms](docs/platform-support.md)
- [Maintainer documentation](docs/maintainers.md): testing, releases, audits and qualification records
- [Changelog](CHANGELOG.md)

<a id="development"></a>
## Contributing

Bug reports, platform reports and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately, as [SECURITY.md](SECURITY.md) explains.

## License

[MIT](LICENSE)
