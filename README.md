# Agent Bridge

**One workspace. Independent agents.**

> **v1.0.1 is the latest stable release.** It makes `Ctrl+V` paste text in terminals on Windows and Linux ([changelog](CHANGELOG.md#101---2026-12-21)). **v1.0.0 was the first stable release.** Its product code is that of v1.0.0-rc.4, qualified and published as a pre-release, with only the version changed. From v0.5.1 it brings the fixes, hardening and qualification of four release candidates, and a built-in profile for Google's Antigravity CLI (`agy`). Revoking a token takes effect at once and survives restarts, and writes are no longer lost while the database is busy. Its public contracts now follow the [compatibility policy](docs/compatibility-policy.md). Its qualification passed with five exceptions the maintainer approved; they are not passes ([release report](docs/V1.0.0_RELEASE_REPORT.md)). The 24-hour endurance run and a screen reader pass are deferred to v1.1.0. S-15 on Windows was accepted on hosted runners, Claude Code on the turns already run, and a rare first-load stall in WebKit on macOS Intel as a known limitation ([changelog](CHANGELOG.md#100---2026-12-20)). Its [known limitations](#current-limitations) apply. How each candidate was examined and tested is in the [v1.0.0-rc.1 audit](docs/v1.0.0-rc.1-audit.md) and [qualification](docs/v1.0.0-rc.1-qualification.md), the [v1.0.0-rc.2 qualification](docs/v1.0.0-rc.2-qualification.md), the [v1.0.0-rc.3 audit](docs/v1.0.0-rc.3-audit.md) and [qualification](docs/v1.0.0-rc.3-qualification.md), and the [v1.0.0-rc.4 audit](docs/v1.0.0-rc.4-audit.md), [qualification](docs/v1.0.0-rc.4-qualification.md), [security invariants](docs/v1.0.0-rc.4/SECURITY-INVARIANTS.md) and [publication](docs/v1.0.0-rc.4/PUBLICATION.md).

Agent Bridge runs your command-line coding agents (Codex, Claude Code, OpenCode, Gemini CLI, Antigravity or any other terminal program) in real terminals on your computer, and lets you work with all of them side by side from one local web page.

![Agent Bridge with two groups of tabs: a PowerShell session and a build in one, two more sessions in the other, and a dot on a tab that has new output](docs/images/workspace.png)

Each agent runs exactly as it would in your own terminal: its own process, its own login, its own configuration, its own permission prompts. Agent Bridge does not talk to any AI provider, does not read or rewrite what agents say, does not coordinate them, and never types for you.

## Features

- **Real terminals.** Every session is a pseudo-terminal (ConPTY on Windows, a Unix PTY elsewhere) rendered with xterm.js: colours, the alternate screen, mouse, bracketed paste and resizing all work.
- **Sessions that outlive the browser.** Close the tab or the whole browser, reload, open a second window: agents keep running and every view comes back exactly as it was, scrollback included.
- **Tabs and groups.** Open sessions as tabs, split the workspace into up to eight groups side by side or stacked, drag tabs between them, maximize one, and save arrangements you use often. Closing a tab or changing the layout never stops an agent. A dot marks a tab whose session printed something while you were not looking.
- **Keyboard first, without taking keys from your agents.** A command palette lists every action, and shortcuts use combinations that terminal programs leave alone. `Ctrl+C`, `Ctrl+R` and `Alt` keys still reach the agent. `Ctrl+V` pastes text, or goes to the agent if you prefer.
- **Find and export.** Search a terminal's scrollback (plain text, case, whole word or regular expression) and save it as plain or coloured text.
- **Your terminal settings.** Theme, font, size, spacing, cursor and how much scrollback Agent Bridge keeps, applied at once to every terminal and window.
- **Git working trees.** Projects are Git repositories you import from disk or clone. Give each agent its own working tree and branch, created, switched and removed safely from the interface, with the sessions grouped under the working tree they run in. A Git panel shows each working tree's changes and diffs, branches, history and comparisons, and keeps up when an agent edits files. Agent Bridge never commits, merges, pushes, resets or deletes your work. See [Git integration](docs/git-integration.md).
- **Supervision.** One view shows every session: whether its process runs, when its terminal last printed, its processor and memory use, its runs and how each ended, and the Git changes of its working tree. A timeline records what happened, even with no window open, and notifications (in the page, or on the desktop if you allow them) tell you when an agent exits with an error or prints in a session nobody is watching. Supervision only observes: it never stops, restarts or types into an agent, and never reads what agents print. See [supervision](docs/supervision.md).
- **Integrations.** Other programs on your computer can read sessions, runs, events and notifications through a local, versioned API ([integration API](docs/integration-api.md)) with tokens you create, limit to some projects and revoke in **Settings → API tokens**; Rust and TypeScript SDKs are attached to each release. Agents can report what they are doing (a turn running, waiting for input, waiting for an approval) through adapters you turn on per profile: Claude Code is supported, Codex and OpenCode are experimental, and no adapter changes the agent's own configuration ([agent integrations](docs/agent-integrations.md)). Profiles can be exported with no variable value or argument unless you pick them, and imported for review ([portable profiles](docs/profile-format.md)). Integrations only observe: nothing can approve, answer or start anything through them.
- **One controller per session.** Any number of windows can watch; one types and sizes the terminal. Taking control is explicit.
- **Clean stops.** Stopping a session ends the agent and everything it started. After a crash, sessions are marked *interrupted* and are never relaunched behind your back.
- **Local and locked down.** One small native binary with the interface built in. No account, no cloud service, no telemetry, nothing loaded from the internet. It listens on `localhost` only, needs a sign-in token for every request, and checks Host and Origin headers against DNS rebinding and cross-site requests. See [security](docs/security.md).

## Installation

### Windows

In PowerShell:

```powershell
irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 | iex
```

### Linux and macOS

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh
```

The installer downloads the latest release for your system from [GitHub Releases](https://github.com/OmegaMc1331/agent-bridge/releases), verifies its SHA-256 checksum, installs `agent-bridge` in `%LOCALAPPDATA%\AgentBridge\bin` (Windows) or `~/.local/bin` (Linux and macOS) and adds that directory to your `PATH`. It needs no administrator rights, no Rust and no Node.js, and does not start anything. Open a new terminal afterwards.

Supported: Windows 10 1809+ and 11 on x64, Linux x64 and ARM64 with glibc 2.35+, macOS 11+ on Apple silicon and Intel. A specific version, another directory, leaving `PATH` alone, uninstalling, and how far to trust a script piped into a shell are covered in [installation](docs/installation.md). To read the script before running it, download it first and open it.

You also need [Git](https://git-scm.com/) for projects, and the agents you want to use, each installed with its own installer.

### A specific version

The commands above install the latest stable release. To install another version, such as v0.5.1 or a release candidate, stop Agent Bridge (`agent-bridge stop`) and name it, adding `-AllowDowngrade` (`--allow-downgrade`) to go back to an older one:

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1))) -Version v0.5.1 -AllowDowngrade   # Windows
```

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh -s -- --version v0.5.1 --allow-downgrade   # Linux and macOS
```

v1.0.1 keeps the database schema of v0.5.0, v0.5.1, the release candidates and v1.0.0, so going back needs no restore, once `revocations.pending` in the data folder is absent or empty ([compatibility policy](docs/compatibility-policy.md#data)). See [going back](docs/installation.md#going-back-to-an-earlier-version) and [pre-releases](docs/installation.md#pre-releases).

## Quick start

```sh
agent-bridge
```

starts Agent Bridge in the background if it is not running, waits until it is ready, opens the workspace in your browser and returns. Then:

1. **Add a project**: import a Git repository from your disk or clone one.
2. **Start a session**: pick an agent. It starts in the project folder and opens as a tab.
3. **Arrange**: split the workspace, drag tabs between groups, or pick Single, Split or Quad. Rename, stop, restart or delete sessions from their menu.

Press `Ctrl+Shift+P` (`Cmd+Shift+P` on macOS) for every command. [Workspace](docs/workspace.md) and [keyboard shortcuts](docs/keyboard-shortcuts.md) describe the rest.

![The command palette filtered to the split commands, each with its shortcut](docs/images/command-palette.png)

`Ctrl+Shift+F` searches the terminal you are in, scrollback included, without anything reaching the agent.

![The search bar over a PowerShell terminal, with one match of “token” highlighted](docs/images/terminal-search.png)

`Ctrl+Alt+O` shows every session at once: process, terminal activity, processor and memory use, runs and branch, with the details of the one you select.

![The Supervision view: seven sessions with their process state, terminal activity, CPU, memory, run and branch, and the details of a load test using 196% of one core, with its CPU and memory over five minutes and its runs](docs/images/supervision.png)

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

The workspace is at <http://localhost:7432>. Opening it needs the sign-in link that the command line opens for you; if a page says you are not signed in, run `agent-bridge open`. In a terminal, select text and press Ctrl+Shift+C (Cmd+C on macOS) to copy; Ctrl+V or Ctrl+Shift+V (Cmd+V on macOS) pastes ([copy and paste](docs/keyboard-shortcuts.md#copy-and-paste)).

## Update

Run the installation command again. It replaces an older version, does nothing when the latest version is already installed, and never installs an older one unless you ask for it. Stop Agent Bridge first (`agent-bridge stop`): the installer does not replace a running Agent Bridge, and it does not stop your sessions for you. Projects, sessions, the workspace and your settings are kept. The update is journaled: if it fails or is interrupted, the previous binary is put back, by the installer itself or by the next one you run. Two installers or uninstallers never work on the same directory at once. See [updating](docs/installation.md#updating) and [installer transactions](docs/installer-transactions.md).

To remove Agent Bridge, keeping your data:

```powershell
irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/uninstall.ps1 | iex   # Windows
```

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/uninstall.sh | sh   # Linux and macOS
```

### Upgrading from v1.0.0

Stop Agent Bridge and run the installation command again. The database and your preferences stay as they are. What a user notices: on Windows and Linux, `Ctrl+V` in a terminal pastes the clipboard's text instead of reaching the program. If you use `Ctrl+V` to give an agent an image, or in a program such as Vim, choose *Send to terminal* for **Settings → Terminal → Ctrl+V behavior** ([copy and paste](docs/keyboard-shortcuts.md#copy-and-paste)). Going back to v1.0.0 needs no restore; choose *Paste text* again first, or v1.0.0 starts with default preferences.

### Upgrading from v1.0.0-rc.4

Stop Agent Bridge and run the installation command again. v1.0.0 is v1.0.0-rc.4 with only its version changed, so only the change from v1.0.0 above applies.

### Upgrading from v1.0.0-rc.3

Stop Agent Bridge and run the installation command again. The database stays at schema 5 and is not copied or changed. What a user notices, from v1.0.0-rc.4: revoking a token takes effect at once, even while another program holds the database. A revocation is kept in `revocations.pending` in the data folder until the database records it. If it can be saved nowhere, the revocation answers that it holds only until Agent Bridge stops, and asks you to revoke the token again. While the database is locked, a request that must write answers `503 storage_busy` instead of failing with `500`, and what Agent Bridge records on its own is written once the database is free ([security invariants](docs/v1.0.0-rc.4/SECURITY-INVARIANTS.md)). Before going back to v1.0.0-rc.3 or an earlier version, check that `revocations.pending` is absent or empty ([compatibility policy](docs/compatibility-policy.md#data)); no restore is needed.

### Upgrading from v1.0.0-rc.2

Stop Agent Bridge and run the installation command again. The database stays at schema 5 and is not copied or changed. What a user notices, from v1.0.0-rc.3: the open terminal's tab, the rows of the supervision table, the entries of the folder browser and two lists of the Git panel show the focus outline when reached with the keyboard; with the Codex adapter on, the end of a turn shows as Codex waiting at its prompt instead of a completed turn, since Codex does not say whether the turn succeeded; with the OpenCode adapter on, an answer you stop shows as interrupted instead of failed ([agent integrations](docs/agent-integrations.md)). The changes from v1.0.0-rc.3 above apply as well. Going back to v1.0.0-rc.2, v1.0.0-rc.1 or v0.5.1 needs no restore.

### Upgrading from v1.0.0-rc.1

Stop Agent Bridge and run the installation command again. The database stays at schema 5. On its first start, the new version adds the Antigravity profile to your agents, once: not if you already have a profile with the id `antigravity` or one that runs `agy`, and never again if you delete it ([details](docs/agent-profiles.md#built-in-profiles-added-by-a-later-version)). Nothing else changes. Going back to v1.0.0-rc.1 or v0.5.1 keeps the Antigravity profile as an ordinary profile. The changes from v1.0.0-rc.2 and v1.0.0-rc.3 above apply as well.

### Upgrading from v0.5.1

Stop Agent Bridge and run the installation command again. The database stays at schema 5 and is not copied or changed; tokens, profiles, adapters and the workspace stay as they were, and programs keep speaking integration API 1.1. What a user notices: a terminal page that stops responding for 30 seconds gives control to a window that is on screen, and after two minutes it is disconnected ([liveness](docs/terminal-protocol.md#liveness)); an OpenCode session that becomes idle shows its state as unknown rather than a completed turn, and the end of a Codex turn shows as Codex waiting at its prompt; a token limited to some projects reads only their sessions; a revocation takes effect at once and is kept across restarts, as above. `agent-bridge data` is new ([data management](docs/data-management.md)).

### Upgrading from v0.5.0

Stop Agent Bridge and run the installation command again. v0.5.1 keeps the database at schema 5: nothing is copied or changed, and tokens, profiles and adapters stay as they were. A program that reads events or notifications with a token limited to some projects, a working tree, a session or a run must now ask for version 1.1 of the integration API (`Agent-Bridge-API-Version: 1.1`, which the v0.5.1 SDKs send); with a token for all projects nothing changes ([version 1.1](docs/integration-api.md#version-11)). To go back, install v0.5.0 with `--version v0.5.0 --allow-downgrade` (`-Version v0.5.0 -AllowDowngrade` on Windows); it reads the same data.

### Upgrading from v0.4.0

Stop Agent Bridge and run the installation command again. The first start of v0.5.0 makes a full copy of the database (`agent-bridge.db.schema-4.<time>.backup`) and adds the tables of integration tokens and the integration registry; existing profiles are kept, marked reviewed and with no adapter. No adapter is turned on and no agent configuration is touched. See [migration](docs/migration-v0.5.0.md), including how to go back.

### Upgrading from v0.3.0

Stop Agent Bridge and run the installation command again. The first start makes a full copy of the database (`agent-bridge.db.schema-3.<time>.backup`) and adds the supervision tables, then continues with the upgrade from v0.4.0 above; nothing existing changes, and the installer itself never touches the database. See [migration](docs/migration-v0.4.0.md), including how to go back.

### Upgrading from v0.2.x

Stop Agent Bridge and run the installation command again. The first start makes a full copy of the database (`agent-bridge.db.schema-2.<time>.backup`), upgrades it, and links your projects and sessions to their Git working tree, then continues with the upgrade from v0.3.0 above; nothing else changes, and the installer itself never touches the database. See [migration](docs/migration-v0.3.0.md), including how to go back.

### Upgrading from v0.1.0

Install v0.2.0 or later with the installer, or replace the binary yourself, and start it. The first start makes a full copy of the database next to it (`agent-bridge.db.schema-1.<time>.backup`) and then upgrades it; projects, agents, sessions and your layout are kept. Stop v0.1.0 first (`agent-bridge stop`). See [migration](docs/migration-v0.2.0.md), including how to go back.

## Manual installation

Download the archive for your platform and `SHA256SUMS` from the [latest release](https://github.com/OmegaMc1331/agent-bridge/releases/latest), check the archive, extract it and put `agent-bridge` (or `agent-bridge.exe`) somewhere on your `PATH`.

`<version>` is the tag, such as `v1.0.1` or `v0.5.1`.

| Platform | Archive |
|---|---|
| Windows x64 | `agent-bridge-<version>-x86_64-pc-windows-msvc.zip` |
| Linux x64 | `agent-bridge-<version>-x86_64-unknown-linux-gnu.tar.gz` |
| Linux arm64 | `agent-bridge-<version>-aarch64-unknown-linux-gnu.tar.gz` |
| macOS Apple silicon | `agent-bridge-<version>-aarch64-apple-darwin.tar.gz` |
| macOS Intel | `agent-bridge-<version>-x86_64-apple-darwin.tar.gz` |

```sh
sha256sum -c SHA256SUMS --ignore-missing          # Linux
shasum -a 256 -c SHA256SUMS --ignore-missing      # macOS
```

```powershell
Get-FileHash agent-bridge-v1.0.0-rc.1-x86_64-pc-windows-msvc.zip -Algorithm SHA256   # Windows
```

The binaries are not code-signed or notarized: Windows SmartScreen may warn on first run of a browser download, and macOS quarantines downloaded files (`xattr -d com.apple.quarantine agent-bridge` after checking the checksum). From v0.2.2 each archive also has a build provenance attestation; with the GitHub CLI, `gh attestation verify <archive> --repo OmegaMc1331/agent-bridge` checks that this repository's release workflow built it.

## Supported agents

Five agents are configured out of the box. Agent Bridge runs them with no extra arguments, so each one asks for approvals exactly as it does in a terminal.

| Agent | Command | Checked with a real installation | Adapter (agent state) |
|---|---|---|---|
| [Codex](https://github.com/openai/codex) | `codex` | Yes (Windows) | Experimental |
| [Claude Code](https://github.com/anthropics/claude-code) | `claude` | Yes (Windows) | Supported, qualified with 2.1.337, 2.1.339 and 2.1.340 on Windows |
| [OpenCode](https://github.com/sst/opencode) | `opencode` | Yes (Windows) | Experimental |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | `gemini` | No, it was not installed on the test machine | None |
| [Antigravity](https://antigravity.google/product/antigravity-cli) | `agy` | Yes (Windows, 1.5.30): launched and used up to its workspace trust question, no prompt sent | None |

Install and sign in to each agent the usual way first. Settings shows which agents are found on your `PATH`, and New session links to the installation page of a built-in agent that is not. Antigravity is Google's Antigravity CLI, not Gemini CLI: it is a profile, with no adapter, so its state is shown as unknown ([Antigravity](docs/agent-profiles.md#antigravity)).

## Custom agent profiles

Any program that runs in a terminal can be added in **Settings → Agents** without touching the code: a name, a command (looked up on `PATH`, or a path), arguments (one per line, passed exactly as written, never through a shell) and environment variables. Several sessions of the same profile can run at once. Agent Bridge never adds arguments of its own, in particular none that skip an agent's approvals; an adapter you turn on adds only the one option or variable it documents. Profiles can be exported and imported as files ([portable profiles](docs/profile-format.md)). Details in [agent profiles](docs/agent-profiles.md).

## Session persistence

Agents run in the Agent Bridge daemon, not in the browser:

- Closing a tab or the whole browser does not stop anything. When you come back, the same sessions are there and each terminal is restored from a snapshot of its full state (screen, scrollback, colours, cursor and modes), including output produced while no browser was open.
- Closing the terminal you started `agent-bridge` from does not stop the daemon either.
- `agent-bridge stop` ends every session cleanly and keeps its last screen, which stays visible until you restart or delete the session.
- If the daemon dies (a crash, a kill, a reboot), its sessions lose their terminal. On Windows the agents end with it. On Linux and macOS they receive `SIGHUP`, which ends almost every program, but a program that ignores it can keep running ([details](docs/platform-support.md#after-a-crash-on-linux-and-macos)). On the next start the sessions are marked *interrupted*, keep their last saved screen and are **never relaunched automatically**; restart them when you want.
- The workspace (groups, tabs, sizes, the selected project, collapsed projects) and your preferences are saved by the daemon and restored in every window. Two windows never overwrite each other's changes silently: a window that is behind reloads the newer workspace.

All of it is stored locally in `%LOCALAPPDATA%\AgentBridge` on Windows, `~/Library/Application Support/AgentBridge` on macOS and `~/.local/share/agent-bridge` on Linux (or `AGENT_BRIDGE_HOME`). Terminal input and output are never written to the logs. See [session lifecycle](docs/session-lifecycle.md).

## Supported platforms

| Platform | Status |
|---|---|
| Windows 10 1809+ / 11, x64 | Tested on a real machine (all suites, real agents, performance) and in CI. |
| Linux x64 | Tested in CI (Rust, end-to-end, terminal fidelity, release binary) and in the runtime qualification. |
| macOS, Apple silicon | Tested in CI (Rust, end-to-end, release binary) and in the runtime qualification, also with Apple's Git. |
| Linux arm64 | Release binary built and smoke-tested on an arm64 runner; the runtime qualification runs there natively: Git, supervision and resource sampling, PTY, runtime scenarios, performance, installers. |
| macOS, Intel | Release binary cross-compiled on Apple silicon and smoke-tested on an Intel runner; the runtime qualification runs there natively: Git (also with Apple's Git), supervision and resource sampling, PTY, runtime scenarios, performance, installers. |

Browsers: tested with Microsoft Edge, Chromium and Firefox. See [platform support](docs/platform-support.md).

## Development

```sh
cd web && npm ci && npm run build && cd ..
cargo build --release -p agent-bridge
```

needs Rust 1.94+, Node.js 24+ and a C compiler. [CONTRIBUTING.md](CONTRIBUTING.md) covers the development workflow, the dev server and the checks to run. Reference documentation:

- [Installation, update and uninstallation](docs/installation.md)
- [Installer transactions: locking, recovery and their limits](docs/installer-transactions.md)
- [Workspace: tabs, groups, palette, search, export, saved layouts](docs/workspace.md)
- [Keyboard shortcuts](docs/keyboard-shortcuts.md)
- [Terminal preferences and scrollback](docs/terminal-preferences.md)
- [Git integration: working trees, the Git panel, diffs, history, compare](docs/git-integration.md)
- [Working trees: creating, importing, switching, removing](docs/worktrees.md)
- [Git operations: what changes a repository, locks, recovery, API](docs/git-operations.md)
- [Supervision: sessions, runs, activity, resources, agent integrations](docs/supervision.md)
- [Supervision events: catalog, guarantees, API](docs/supervision-events.md)
- [Resource monitoring: units, process attribution, sampling](docs/resource-monitoring.md)
- [Notifications: center, rules, desktop notifications](docs/notifications.md)
- [Integration API: routes, events, limits, command line](docs/integration-api.md)
- [API authentication: tokens and the owner token](docs/api-authentication.md)
- [API permissions: scopes and resources](docs/api-permissions.md)
- [Adapter protocol](docs/adapter-protocol.md)
- [Developing an adapter](docs/developing-an-adapter.md)
- [Agent integrations: Claude Code, Codex, OpenCode](docs/agent-integrations.md)
- [Security of integrations](docs/integration-security.md)
- [Event stream security: revocation, expiry, cursors](docs/event-stream-security.md)
- [Terminal recovery: reconnection, deadlines, what is kept](docs/terminal-recovery.md)
- [Portable profiles](docs/profile-format.md)
- [Rust SDK](docs/sdk-rust.md) and [TypeScript SDK](docs/sdk-typescript.md)
- [Data management: what is kept, compacting, backups](docs/data-management.md)
- [Public contracts](docs/public-contracts.md) and [compatibility policy](docs/compatibility-policy.md)
- [Release process](docs/release-process.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Migrating from v0.4.0](docs/migration-v0.5.0.md)
- [Migrating from v0.3.0](docs/migration-v0.4.0.md)
- [Migrating from v0.2.x](docs/migration-v0.3.0.md)
- [Migrating from v0.1.0](docs/migration-v0.2.0.md)
- [Architecture](docs/architecture.md)
- [Agent profiles](docs/agent-profiles.md)
- [Session lifecycle](docs/session-lifecycle.md)
- [Terminal protocol and REST API](docs/terminal-protocol.md)
- [Security](docs/security.md)
- [Platform support](docs/platform-support.md)
- [Testing and performance](docs/testing.md)
- [Runtime qualification: scenarios, guarantees and diagnostics](docs/runtime-qualification.md)
- [v1.0.0 release report](docs/V1.0.0_RELEASE_REPORT.md): the release, its checks, the qualification matrix and the exceptions the maintainer approved
- [v1.0.0-rc.4 audit](docs/v1.0.0-rc.4-audit.md), [qualification](docs/v1.0.0-rc.4-qualification.md) and [security invariants](docs/v1.0.0-rc.4/SECURITY-INVARIANTS.md)
- [v1.0.0-rc.3 audit](docs/v1.0.0-rc.3-audit.md) and [qualification](docs/v1.0.0-rc.3-qualification.md)
- [v1.0.0-rc.2 qualification](docs/v1.0.0-rc.2-qualification.md)
- [v1.0.0-rc.1 audit](docs/v1.0.0-rc.1-audit.md) and [qualification](docs/v1.0.0-rc.1-qualification.md)
- [v0.5.1 audit](docs/v0.5.1-audit.md) and [qualification](docs/v0.5.1-qualification.md)

## Current limitations

- Real agents were signed in and given real prompts on Windows only: Claude Code, Codex CLI, OpenCode and Antigravity CLI in the [final qualification](docs/FINAL_QUALIFICATION.md) of v1.0.0-rc.2, and Codex CLI, OpenCode and Antigravity CLI again for [v1.0.0-rc.3](docs/v1.0.0-rc.3-qualification.md), which ran no real Claude Code turn. v1.0.0-rc.4, v1.0.0 and v1.0.1 ran no real agent; the maintainer accepted the Claude Code coverage already run for 1.0.0. On Linux and macOS the five agents were started through their profiles without an account, on hosted runners, and not used for real work; those systems are covered by automated tests and the runtime qualification, not by daily use.
- A terminal page that sends nothing for 30 seconds (its script stuck, its computer overloaded, its browser suspended) counts as unresponsive: if another window shows the session, control passes to it, and after two minutes the page is disconnected and attaches again when it recovers. A page busy for less than 20 seconds keeps control, and a tab left in the background stays connected ([liveness](docs/terminal-protocol.md#liveness)).
- Gemini CLI was started from a real installation without an account only; no prompt was sent to it.
- Antigravity CLI was signed in and used for a real exchange on Windows only (1.5.30, [final qualification](docs/final-qualification/RESULTS.md#fq-q04-antigravity-cli-authenticated)); on Linux and macOS it was started without an account. It has no adapter, so its state stays unknown.
- On Windows, ConPTY adds up to one frame (about 16 ms) to keystroke echo and caps output at roughly 14 MiB/s.
- On Windows, resizing a terminal while a program prints at full speed can drop a few lines from the scrollback, because ConPTY repaints over them; the screen is right ([details](docs/platform-support.md#windows)).
- On Windows, programs built on MSYS2, such as Git Bash and Git's Vim, can lose the first key typed after a terminal resize; this comes from their runtime ([details](docs/platform-support.md#windows)).
- On Linux and macOS, if the daemon is killed, an agent that ignores `SIGHUP` can outlive it.
- Hyperlinks written by agents (Codex and Claude Code use them) are not kept across a reload or a reconnect: the text stays, with its colours, but is no longer a link until the agent draws it again.
- A cell that is both bold and faint comes back with only one of the two after a reload or a reconnect.
- On Linux and macOS, if a full-screen program does not redraw after its terminal is narrowed and widened again, the page shows again the text the narrower size cut off, and a reloaded page shows it cut off. Programs that redraw on resize, as agents, editors and pagers do, are not affected.
- Git working trees need Git 2.36 or later; with an older Git, projects and sessions work as before, without working trees or the Git panel. Agent Bridge never installs Git.
- Agent Bridge watches Git's own files and the output of sessions, not every file of a working tree: a change made outside Agent Bridge by a program that prints nothing there appears within 30 seconds while the page is visible, when the window comes back to the foreground, or on Refresh ([details](docs/git-integration.md#keeping-up-with-changes)).
- Git runs the repository's hooks when a working tree is created or switched, as it would in your terminal ([details](docs/security.md#git)).
- On Windows, a working tree whose folder another program keeps open (a terminal or editor opened in it) cannot be removed completely: Git deletes its files and stops listing it, but the empty folder stays until that program closes; Agent Bridge says so and lets you forget it ([details](docs/worktrees.md#removing-a-managed-working-tree)).
- On exFAT, FAT32 and some network drives, Git refuses repositories as owned by someone else until you add them to `safe.directory` yourself; Agent Bridge reports them as unsafe and never changes that setting.
- On Windows, a working tree destination longer than about 260 characters fails in Git unless long paths are enabled in Windows and in Git; Agent Bridge does not enable them, and nothing is left behind ([details](docs/platform-support.md#git)).
- On Windows, Git reads made without pause slow a terminal that prints heavily: about three times as long on the hosted Windows runner (2.7 to 3.7 times in this candidate's qualification, as with v0.4.0 to v0.5.1), against 1.3 to 1.7 times on Linux and macOS. Typing is not slowed. The cost follows the launch of Git processes on Windows, not processor time ([platform support](docs/platform-support.md#windows), [audit RC-F09](docs/v1.0.0-rc.1-audit.md#summary-of-findings)).
- On Linux, under sustained heavy load, the daemon's memory rises for two to three hours before it levels off, at about 170 MiB in the qualification's heaviest scenario, because glibc keeps memory freed by the daemon's threads ([details](docs/platform-support.md#linux)).
- A bare repository cannot be a project. SHA-256 repositories, cone-mode sparse checkouts, `extensions.worktreeConfig`, partial clones and Git LFS are qualified; Git filters other than LFS, non-cone sparse checkouts and repositories in WSL opened from Windows are not tested ([Git configurations](docs/git-integration.md#git-configurations)).
- An agent's own state is known only through an adapter you turned on, and only as reliably as the agent reports it: Claude Code is qualified (once in 19 turns with tools, with v1.0.0-rc.2, its end of turn was not reported; an interrupted turn stays "turn running" until its next event), Codex and OpenCode are experimental (Codex does not say whether a turn succeeded, so its end of turn shows as Codex waiting at its prompt; the end of an OpenCode answer is unknown), Gemini CLI and Antigravity have none. Without one it is *unknown*, and *no output* only means the terminal printed nothing, not that the agent is stuck or waiting ([details](docs/agent-integrations.md)).
- Deleting a session removes its rows, but SQLite can keep their bytes in unused space of the database file and in its backups until the space is reused. `agent-bridge data compact`, with Agent Bridge stopped, rewrites the database without them, and `agent-bridge data remove-backup` removes a backup ([data management](docs/data-management.md)).
- Integration tokens limit what a program can do through the API; they do not protect you from programs running under your own account, which can read Agent Bridge's data folder ([integration security](docs/integration-security.md#what-is-not-protected)). The SDKs are release files, not packages on crates.io or npm.
- Resource figures cover the processes a session started on this computer; a helper that leaves the session's job (Windows), session (Linux) or process group (macOS) is not counted, and memory shared between processes is counted in each ([details](docs/resource-monitoring.md)).
- Desktop notifications need the browser's permission and an open Agent Bridge page; without one, notifications wait in the notification center.
- A revocation is answered as done only once it is synced to the disk, so on a stalled disk the answer waits, though the token is refused and its streams are told at once (up to 2.7 s on a loaded Windows runner). A revocation that can be saved nowhere holds only until Agent Bridge stops, and says so ([security invariants](docs/v1.0.0-rc.4/SECURITY-INVARIANTS.md#what-is-not-guaranteed)).
- Against v0.5.1, the full terminal snapshot on Linux x64 is about 0.17 ms slower (0.72 → 0.89 ms in one of two runs, a regression by the test used since v0.3.0). It comes from between v0.5.1 and v1.0.0-rc.3, for a cause not established ([publication of v1.0.0-rc.4](docs/v1.0.0-rc.4/PUBLICATION.md#the-two-stable-performance-deviations-against-v051)).
- *Paste text* pastes text only: an image in the clipboard reaches an agent only if the agent reads it itself, with `Ctrl+V` set to *Send to terminal* on Windows and Linux. Pasting was tested with stand-ins for the agents' programs, not with signed-in agents.
- Not qualified for 1.0.0, by the maintainer's decision: the continuous 24-hour endurance run (S-16) and a pass with a screen reader, both deferred to v1.1.0. S-15 on Windows ran on hosted runners, not on a dedicated machine.
- Sessions do not survive the daemon: after a crash or a reboot they are *interrupted* and must be restarted by hand.
- Scrollback is limited to the number of lines chosen in the settings (5,000 by default, at most 25,000) and to about 8 MiB per session. It is not a complete record of a session: older lines are dropped.
- A window keeps up to six hidden terminals ready; a tab hidden longer than that is rebuilt from the daemon when shown again, which takes a moment for a long scrollback.
- Firefox keeps `Ctrl+Shift+P` for a private window; use the palette button or another shortcut there.
- In WebKit on the hosted macOS Intel runner, the first page of a new browser sometimes never loaded during the test campaigns: in 6 of 450 repetitions with v1.0.0-rc.3's code and 1 of 300 in Final Qualification II. Agent Bridge's whole answer had reached the browser's network process, which then never asked for the page's script (FQ2-F08). It was not seen on Apple silicon, in the other engines or in Safari. The maintainer accepted it as a known limitation for 1.0.0; WebKit and Safari stay supported ([Final Qualification II](docs/FINAL_QUALIFICATION_II.md)).
- One user on one machine: no remote access, no sharing, and the interface is in English only.
- Profile environment variables are stored in plain text in the local database. The API returns their values only to the profile editor, but that is not encryption.
- Binaries are not signed or notarized, and the published checksums come from the same release as the archives; provenance attestations say which workflow built an archive but are not signatures. There is no Windows on Arm or musl build yet; Safari was checked only on hosted macOS virtual machines, with a short scenario.
- Updating means stopping Agent Bridge and its sessions first, then running the installer again; there is no automatic update. A binary replacement is journaled and recoverable, not atomic ([limits](docs/installer-transactions.md#limitations)).

## Contributing

Bug reports, platform reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) for reporting vulnerabilities privately.

## License

[MIT](LICENSE)
