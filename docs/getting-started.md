# Getting started

This guide takes you from nothing to two agents working side by side, each on its own branch. Allow ten minutes.

You need a [supported system](installation.md#supported-systems), [Git](https://git-scm.com/) 2.36 or later, a recent Chromium-based browser, Firefox or Safari, and at least one agent. Install each agent with its own installer and sign in to it once in a regular terminal. Agent Bridge does not install agents or sign in for you.

<a id="what-you-need"></a>
## 1. Install

**Windows**, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 | iex
```

**Linux and macOS**:

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh
```

Open a new terminal so that `agent-bridge` is on your `PATH`. Other ways to install are in [installation](installation.md).

## 2. Start

```sh
agent-bridge
```

Agent Bridge starts in the background and opens the workspace in your browser. It keeps running when you close the terminal or the browser, and so do your agents.

The page opens with a single-use sign-in link. If a page says you are not signed in, run `agent-bridge open`. On a machine without a browser, `agent-bridge --no-browser` prints the link.

Agent Bridge listens on `http://localhost:7432` only. `--port <PORT>` or `AGENT_BRIDGE_PORT` picks another port.

## 3. Add a project

A project is a Git repository on your disk. At the top of the sidebar, choose **Import a local repository**, or **Clone a repository**.

## 4. Start a session

1. Choose **New session** (`Ctrl+Alt+N`).
2. Pick the project and an [agent profile](agent-profiles.md): Codex, Claude Code, OpenCode, Gemini CLI, Antigravity, or one of your own.
3. Start it. The session opens as a tab, in a real terminal.

The agent starts as if you had typed its name in the project folder, with its own login and permission prompts. `Ctrl+C` and the other terminal keys reach it. `Ctrl+V` pastes ([copy and paste](keyboard-shortcuts.md#copy-and-paste)).

## 5. Give a second agent its own branch

Two agents in the same folder edit the same files. A Git *working tree* gives each its own folder and branch:

1. In **New session**, choose **Create a new worktree…** and name a branch. Agent Bridge creates both.
2. Pick an agent and start the session. It runs in the new working tree.
3. Drag its tab to the right edge of the first terminal to see both side by side.

The Git panel (`Ctrl+Alt+G`) shows what each agent changed. Agent Bridge never commits, merges or pushes: you review and integrate the branches yourself ([Git integration](git-integration.md)).

## 6. Keep an eye on things

- A dot on a tab means that its session printed something while you were not looking.
- **Supervision** (`Ctrl+Alt+O`) shows every session: its process, its last output, its processor and memory use, and how each run ended.
- Notifications tell you when an agent exits with an error or prints in a session nobody is watching ([supervision and notifications](supervision.md)).

`Ctrl+Shift+P` lists every command. On macOS, read `Cmd` for `Ctrl` and `Option` for `Alt` in these shortcuts.

## 7. Stop

```sh
agent-bridge stop
```

This ends every session and Agent Bridge, after asking if any still runs. Sessions keep their last screen. The next start shows them again, without starting any agent.

<a id="where-to-go-next"></a>
## Next

- [Workspace](workspace.md): groups, tabs, layouts, search and export.
- [Sessions](session-lifecycle.md): what survives a closed browser, a stop or a crash.
- [Troubleshooting](troubleshooting.md), when something does not work.
