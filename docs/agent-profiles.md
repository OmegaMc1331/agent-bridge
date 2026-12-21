# Agents and custom profiles

An agent profile says how to start one command-line agent: a name, a command, and optional arguments and environment variables. A profile can start any program that runs in a terminal, including a shell. Manage profiles in **Settings → Agents**.

Agent Bridge does not install agents or manage their accounts. Install each one with its own installer, and sign in to it once in a regular terminal.

## Built-in profiles

| Profile | Command | Agent state | Project |
|---|---|---|---|
| Claude Code | `claude` | [Adapter](agent-integrations.md#claude-code), supported | <https://github.com/anthropics/claude-code> |
| Codex | `codex` | [Adapter](agent-integrations.md#codex-cli), experimental | <https://github.com/openai/codex> |
| OpenCode | `opencode` | [Adapter](agent-integrations.md#opencode), experimental | <https://github.com/sst/opencode> |
| Gemini CLI | `gemini` | Unknown: no adapter | <https://github.com/google-gemini/gemini-cli> |
| Antigravity | `agy` | Unknown: no adapter | <https://antigravity.google/product/antigravity-cli> |

They have **no arguments and no variables**: each agent starts as if you had typed its name, with its own login and permission prompts. You can edit or delete them. Settings offers a deleted one again under *Built-in agents not in your list*.

How far each agent was tested with a real account is in [platform support](platform-support.md#agents).

### Antigravity

This profile starts Google's Antigravity CLI, `agy`, which is not Gemini CLI. It keeps its own sign-in, workspace trust question and permission prompts, and Agent Bridge adds no argument to it. [Install it as Google documents](https://antigravity.google/docs/cli/getting-started/), and make sure its folder is on the `PATH` that Agent Bridge starts with.

### Built-in profiles added by a later version

A new built-in profile is added to an existing installation once. It is not added if you already have a profile with its id or one that runs the same program. A built-in profile you delete stays deleted.

## Custom profiles

In **Settings → Agents**, add a profile with a name and a command. Some examples:

| Name | Command | Arguments |
|---|---|---|
| Codex, another model | `codex` | `--model`, `<model name>` |
| Shell | `bash` (Linux, macOS) or `pwsh` (Windows) | |
| Local script | `./scripts/agent.sh`, relative to each project | |

## Fields

| Field | Rules |
|---|---|
| Name | 1 to 80 characters. |
| Id | Made from the name when the profile is created, then fixed: `My Agent` becomes `my-agent`. |
| Command | A program name looked up on `PATH`, or a path. |
| Arguments | One per line, passed exactly as written, without a shell. At most 64. |
| Environment variables | Added to your environment. At most 64. |
| Adapter | Optional: the [adapter](agent-integrations.md) that reports what the agent is doing. None by default. |

**Do not put API keys or tokens in environment variables.** They are stored in plain text in the local database. Agents read their credentials from their own configuration, and inherit what is set in the shell you start Agent Bridge from.

## How the command is found

- **A name** (`codex`) is looked up on `PATH`, never in the project folder, so that a repository cannot substitute its own program.
- **A path** is used as given. A relative path starts from the project folder.
- **On Windows**, `.exe`, `.com`, `.cmd` and `.bat` files can be started. For another type, run its interpreter: `powershell` with `-File script.ps1`, or `node` with `script.js`.
- **On Linux and macOS**, the file must be executable.

Settings marks a profile whose command cannot be found. A session that cannot start its program ends as `failed`, with the reason.

## What a session receives

The program runs in the project folder or working tree you chose, with:

- **exactly the profile's arguments.** Agent Bridge never adds any, and none that skip approvals. To run an agent with other permissions, write its arguments in the profile yourself, knowing what they do. The one exception is an [adapter](agent-integrations.md) you turned on, which adds what it documents;
- your environment and the profile's variables, plus `TERM=xterm-256color`, `COLORTERM=truecolor`, `TERM_PROGRAM=AgentBridge`, `TERM_PROGRAM_VERSION` and `AGENT_BRIDGE_SESSION_ID`;
- without the variables that describe the terminal Agent Bridge was started from, such as `TMUX`, `VSCODE_*` and `WT_SESSION`, unless the profile sets them.

## Windows `.cmd` launchers

npm installs command-line tools on Windows as `.cmd` scripts, which only `cmd.exe` can run. Agent Bridge quotes their arguments so that characters such as `&` and `|` arrive as text.

It refuses arguments that hold `%`, `!`, double quotes or line breaks, because `cmd.exe` would change them. The session then fails with a message that names the argument. To use such an argument, point the profile at the real program, for example `node` with the script that the `.cmd` file runs.

## Sharing profiles

**Export** writes a profile to a file, `<profile>.agent-profile.json`:

- *Portable*, the default, holds the name, the program's file name, the names of the variables without their values, and the adapter. No argument and no value leaves your computer.
- *Custom* adds only what you pick, field by field. You see the file before it is saved.

![Exporting a profile: the portable file, with every value set to null and no argument, and a note for what was left out](images/profile-export.png)

**Import** shows what the profile would run before creating it, and runs nothing. An imported profile cannot start a session until you **review** it. The review shows the program, arguments, variable names and adapter; choose **Allow this profile** only if you trust them, because Agent Bridge does not sandbox what a profile runs. Changing what an imported profile runs asks for a new review.

![Importing a profile: the name, the program and that it was not found on this computer, its arguments, the variable names, the value to fill in, no adapter, and the warnings, before anything is created](images/profile-import.png)

From the command line:

```sh
agent-bridge profiles export reviewer -o reviewer.agent-profile.json
agent-bridge profiles import reviewer.agent-profile.json
```

The file format and the API are described in [portable profiles](profile-format.md).

## API

| Method and path | Body or result |
|---|---|
| `GET /api/v1/agents` | Profiles, each with `availability`. |
| `POST /api/v1/agents` | `{"name", "command", "args"?, "env"?, "adapter"?, "id"?}` |
| `GET, PUT, DELETE /api/v1/agents/{id}` | `PUT` takes the same body as `POST`, without `id`. |
| `POST /api/v1/agents/validate` | `{"command", "env"?}`: check a command before saving. |
| `POST /api/v1/agents/{id}/validate` | Check a saved profile again, for example after installing the agent. |
| `GET /api/v1/agents/presets` | The built-in profiles. |

These routes belong to the interface; [integration tokens](api-authentication.md) cannot use them.
