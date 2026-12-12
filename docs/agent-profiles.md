# Agent profiles

An agent profile says how to start one command-line agent: a name, a command, optional arguments and optional environment variables. Profiles are managed in **Settings → Agents** or through `/api/v1/agents`.

Agent Bridge does not install agents, manage their accounts or know anything about how they work. A profile can start any program that runs in a terminal, including a shell.

## Built-in profiles

On first start, Agent Bridge creates five profiles:

| Profile | Command | Project |
|---|---|---|
| Codex | `codex` | <https://github.com/openai/codex> |
| Claude Code | `claude` | <https://github.com/anthropics/claude-code> |
| OpenCode | `opencode` | <https://github.com/sst/opencode> |
| Gemini CLI | `gemini` | <https://github.com/google-gemini/gemini-cli> |
| Antigravity | `agy` | <https://antigravity.google/product/antigravity-cli> |

They have **no arguments and no environment variables**: each agent starts exactly as if you had typed its name in a terminal, with its own defaults, its own login and its own permission prompts. They are ordinary profiles that you can edit or delete. A deleted built-in profile is not recreated; Settings offers it under "Built-in agents not in your list".

Install each agent with its own installer, and sign in with it once in a regular terminal if it asks you to. Settings marks a profile whose command cannot be found. When the command of a built-in profile is not found, the message says where to get the agent (`` `agy` was not found in PATH; install Antigravity from https://antigravity.google/product/antigravity-cli ``), and **New session** links to that page.

### Antigravity

The Antigravity profile starts Google's Antigravity CLI, `agy`, in its interactive mode, in the session's project folder or working tree. It is a profile like the others, not an [adapter](agent-integrations.md): Agent Bridge runs `agy` in a terminal and supervises the process, and knows nothing of what the agent is doing, so the agent's state stays unknown. Antigravity keeps its own sign-in with Google, its workspace trust question, its permission prompts and modes, its settings (`~/.gemini/antigravity-cli/settings.json`) and its keys; Agent Bridge adds no argument (no `--print`, no `--mode`, no `--dangerously-skip-permissions`) and does not run `agy acp`. Install it with the [installer Google documents](https://antigravity.google/docs/cli/getting-started/) (`%LOCALAPPDATA%\agy\bin\agy.exe` on Windows, `~/.local/bin/agy` on Linux and macOS) and make sure that folder is on the `PATH` Agent Bridge starts with. Antigravity CLI is not Gemini CLI: both profiles exist side by side.

### Built-in profiles added by a later version

A version that brings a new built-in profile adds it to an existing installation once, on its first start: 1.0.0-rc.2 adds Antigravity to databases created by earlier versions. The profile is not added if you already have a profile with its id (`antigravity`) or one that runs the same program (any profile whose command is `agy`, or a path to a program named `agy`): yours is kept as it is, and Settings offers the built-in one under "Built-in agents not in your list". Which additions were made is recorded in the database (the `antigravity_profile_seeded` entry of the `metadata` table, next to `profiles_seeded` for the first four), so a built-in profile you delete afterwards, Antigravity included, stays deleted. Nothing else changes: other profiles, sessions and their launch settings are left as they are, and the schema stays at version 5.

## Fields

| Field | Rules |
|---|---|
| Name | 1–80 characters, no control characters. |
| Id | Derived from the name when the profile is created (`My Agent` → `my-agent`, `my-agent-2`, …), then fixed. Lowercase letters, digits and hyphens, at most 48 characters. |
| Command | A program name looked up on `PATH`, or a path to a program. At most 1,024 characters, no control characters. |
| Arguments | One per line in the editor, passed to the program exactly as written, without a shell. At most 64 arguments of 4,096 characters, no line breaks or NUL characters. |
| Environment variables | Added on top of your environment. Names are letters, digits and `_`, not starting with a digit. At most 64 variables, values up to 8,192 characters. |
| Adapter | Optional: the [adapter](agent-integrations.md) that reports the agent's state for this profile's sessions, if it is turned on. None by default. |
| Reviewed | Profiles you create are reviewed. An [imported](profile-format.md) profile is not, and cannot start a session until you review it. |

Environment variables in a profile are stored in plain text in the local database. Keep API keys and tokens out of them: agents read their own credentials from their own configuration, and anything set in the shell you start Agent Bridge from is inherited anyway.

## How the command is found

- **A bare name** (`codex`) is looked up in the directories of `PATH`, in order. A `PATH` set in the profile's environment is used instead of yours. Relative `PATH` entries are ignored, and the project directory is never searched, so a repository cannot substitute its own program.
- **A path** (anything containing a `/`, or a `\` on Windows) is used as given. A relative path is resolved against the project directory when a session starts.
- **Windows** accepts `.exe`, `.com`, `.cmd` and `.bat` files. A name without an extension is tried with each of those, in the order given by `PATHEXT`. Other file types (for example `.ps1` or `.js`) cannot be started directly; make the profile run the interpreter instead (`powershell` with `-File script.ps1`, or `node` with `script.js`).
- **Unix** requires the file to be executable.

Settings and `POST /api/v1/agents/{id}/validate` show where the command resolves (`available`, with the path and whether it is a native program or a batch script), or why it cannot (`not_found`, `invalid`). The check runs from your home directory; a relative path is checked again against the project when a session starts. If the program cannot be started, the session is created in the `failed` state with the reason, and nothing runs.

## Windows `.cmd` launchers

Package managers such as npm install command-line tools on Windows as `.cmd` scripts (`%APPDATA%\npm\codex.cmd`). Windows can only run those through `cmd.exe`, which parses the command line again with its own rules. Agent Bridge runs them as:

```
"C:\Windows\System32\cmd.exe" /d /s /v:off /e:on /c ""C:\...\codex.cmd" arg1 "arg 2""
```

- `cmd.exe` is taken from the system directory, not from `ComSpec` or `PATH`.
- `/d` skips `AutoRun` commands from the registry; `/v:off` disables delayed `!` expansion.
- Every argument that contains anything other than letters, digits and `# $ * + - . / : ? @ \ _` is quoted, so `&`, `|`, `<`, `>`, `^` and `(` are passed as text.
- Characters that `cmd.exe` interprets even inside quotes (`%` and `!`), double quotes, line breaks and NUL are **refused** for batch scripts, in the script path and in the arguments. The session fails with a message naming the argument, rather than running something different from what you wrote. If you need such an argument, point the profile at the agent's real executable (for example `node` with the script path the `.cmd` file runs).

Native programs get a command line quoted with the Microsoft C runtime rules, so arguments arrive exactly as written.

## What a session receives

When a session starts, the profile is copied into the session's launch configuration (see [session-lifecycle.md](session-lifecycle.md)). The program runs:

- in the project directory;
- with your environment, plus the profile's variables, plus `TERM=xterm-256color`, `COLORTERM=truecolor`, `TERM_PROGRAM=AgentBridge`, `TERM_PROGRAM_VERSION` and `AGENT_BRIDGE_SESSION_ID`;
- without the variables that describe the terminal Agent Bridge was started from (`TMUX`, `VSCODE_*`, `WT_SESSION`, `ITERM_*`, `COLUMNS`, `LINES`, …), unless the profile sets them;
- with **exactly the profile's arguments**. Agent Bridge never adds arguments, in particular none that skip approvals or sandboxes. If you want an agent to run with different permissions, write those arguments in the profile yourself, knowing what they do. The only exception is an [adapter](agent-integrations.md) you turned on for the profile, which adds the one option or variable it documents and the run's adapter credential (`AGENT_BRIDGE_URL`, `AGENT_BRIDGE_ADAPTER`, `AGENT_BRIDGE_ADAPTER_TOKEN`, `AGENT_BRIDGE_SESSION_ID`, `AGENT_BRIDGE_EXECUTION_ID`).

## Custom profiles

Some examples:

| Name | Command | Arguments |
|---|---|---|
| Codex, another model | `codex` | `--model`, `<model name>` |
| Shell | `bash` (Unix) or `pwsh` (Windows) | |
| Aider | `aider` | |
| Local script | `./scripts/agent.sh` (relative to each project) | |

## API

| Method and path | Body or result |
|---|---|
| `GET /api/v1/agents` | Profiles, each with `availability`. |
| `POST /api/v1/agents` | `{"name", "command", "args"?, "env"?, "adapter"?, "id"?}` |
| `GET, PUT, DELETE /api/v1/agents/{id}` | `PUT` takes the same body as `POST` (without `id`). |
| `POST /api/v1/agents/validate` | `{"command", "env"?}`: check a command before saving. |
| `POST /api/v1/agents/{id}/validate` | Check a saved profile again (for example after installing the agent). |
| `GET /api/v1/agents/presets` | The built-in profiles. |
| `GET /api/v1/agents/{id}/export`, `POST /api/v1/agents/import/preview`, `POST /api/v1/agents/import`, `POST /api/v1/agents/{id}/verify` | [Portable profiles](profile-format.md#api). |
