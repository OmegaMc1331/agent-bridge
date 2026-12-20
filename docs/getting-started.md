# Getting started

From nothing to two agents working side by side, each in its own working tree. Allow ten minutes.

## What you need

- Windows 10 1809 or later, Windows 11, Linux (x64 or ARM64, glibc 2.35 or later) or macOS 11 or later ([platform support](platform-support.md)).
- [Git](https://git-scm.com/) 2.36 or later for working trees. Without Git, sessions work but projects cannot be imported ([Git integration](git-integration.md#requirements)).
- A recent Chromium-based browser, Firefox or Safari.
- The agents you want to use, each installed with its own installer, and signed in once in a regular terminal if it asks. Agent Bridge does not install, update or sign in to any agent.

## 1. Install

**Windows** (PowerShell):

```powershell
irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 | iex
```

**Linux and macOS**:

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh
```

This installs the latest stable release. To install another version, see [going back to an earlier version](installation.md#going-back-to-an-earlier-version) and [pre-releases](installation.md#pre-releases). Open a new terminal afterwards so that `agent-bridge` is on your `PATH`, and check:

```sh
agent-bridge --version
```

## 2. Start

```sh
agent-bridge
```

Agent Bridge starts in the background, waits until it is ready, opens the workspace in your browser and gives your terminal back. Closing the terminal or the browser does not stop it, nor the agents it runs.

The page opens with a single-use sign-in link. If a page later says you are not signed in, run `agent-bridge open`. On a machine without a desktop browser, `agent-bridge --no-browser` prints the link instead.

Agent Bridge listens on `http://localhost:7432` only, and nothing in it talks to the internet. `--port <PORT>` or `AGENT_BRIDGE_PORT` picks another port.

## 3. Add a project

A project is a Git repository on your disk. At the top of the sidebar, **Import a local repository** picks a folder, and **Clone a repository** clones one into a folder you choose. The project appears with its main working tree.

## 4. Start a session

**New session** (`Ctrl+Alt+N`): pick the project, the working tree and an agent profile. Agent Bridge has profiles for Codex, Claude Code, OpenCode, Gemini CLI and Antigravity (Google's Antigravity CLI, `agy`); each starts the agent exactly as if you had typed its name in the project folder, with its own login and permission prompts. Settings marks a profile whose command cannot be found, and New session links to the installation page of a built-in agent that is not installed. You can also make your own profiles, for a shell or any other program ([agent profiles](agent-profiles.md)).

The session opens as a tab, in a real terminal. Type into it as you would anywhere else; `Ctrl+C` and the other terminal keys reach the agent.

## 5. Give a second agent its own branch

To let two agents work at once without editing the same files:

1. In **New session**, choose **Create a new worktree…**. Give a branch name; Agent Bridge creates the branch and a working tree for it next to the repository ([working trees](worktrees.md)).
2. Pick an agent and start the session. It runs in the new working tree.
3. Drag its tab near the right edge of the first terminal (`Ctrl+Alt+S` splits too) to see both terminals side by side.

The Git panel (`Ctrl+Alt+G`) shows what each agent changed in its working tree. Agent Bridge never commits, merges, pushes, resets or deletes your work: you review and integrate the branches yourself.

## 6. Keep an eye on things

- A dot on a tab means its session printed something while you were not looking.
- `Ctrl+Alt+O` opens **Supervision**: every session, whether its process runs, when its terminal last printed, its processor and memory use, its runs and how each ended ([supervision](supervision.md)).
- Notifications tell you when an agent exits with an error or prints in a session nobody is watching ([notifications](notifications.md)).
- For Claude Code, turn on its adapter in **Settings → Integrations**, then choose it in the Claude Code profile (**Settings → Agents → Adapter**), to see when a turn runs, ends, or waits for an approval ([agent integrations](agent-integrations.md)). Adapters only observe: nothing in Agent Bridge approves or answers for an agent.

`Ctrl+Shift+P` (`Cmd+Shift+P` on macOS) lists every command with its shortcut ([keyboard shortcuts](keyboard-shortcuts.md)); on macOS, `Ctrl` in the shortcuts above is `Cmd` and `Alt` is `Option`.

## 7. Stop

```sh
agent-bridge stop
```

stops every session and Agent Bridge, after asking when sessions are still running. Sessions and their screens are kept; the next start shows them as they were, without relaunching any agent.

## Where to go next

- [Workspace](workspace.md): groups, tabs, layouts, search and export.
- [Git integration](git-integration.md) and [working trees](worktrees.md).
- [Data management](data-management.md): what Agent Bridge stores and how to remove it.
- [Troubleshooting](troubleshooting.md), when something does not work.
- [Integration API](integration-api.md), to read Agent Bridge from your own programs.
