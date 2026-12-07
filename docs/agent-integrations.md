# Agent integrations

Agent Bridge ships adapters for three agents. Each is off until you turn it on, works only for the sessions Agent Bridge launches with a profile that names it, and only reports: it never answers, approves, types or changes how the agent behaves.

| Agent | Versions | Capabilities | Native qualification | Status |
|---|---|---|---|---|
| Claude Code | 2.1.337 (Windows 11) | Connected, disconnected, turn started, completed, failed, input requested, approval requested, approval resolved | Real interaction: two prompts, one approval, exit, then one more prompt with an approval on the release candidate; every event seen except `turn_failed` and `input_requested`, which no prompt caused, each attributed to the right run; no prompt, tool or credential in events, notifications, runs or logs | **Stable** |
| Codex CLI | 0.174.0 (Windows 11) | Turn completed | Launch settings and the conflict check with a real configuration; no turn reported by a real Codex | Experimental |
| OpenCode | 1.19.4 (Windows 11) | Connected, disconnected, turn started, completed, failed, input requested, approval requested, approval resolved (declared) | Started and stopped only: the start was reported, the stop was not | Experimental |
| Gemini CLI | none | none | Not installed on the qualification machine | Not shipped |

The levels used below: **installed** (the program runs), **launched** (Agent Bridge started it with the adapter's settings), **native event observed** (an event sent by the real agent through its own mechanism reached Agent Bridge), **real interaction** (a person used the agent and every expected event was seen), **fully qualified** (all of that, plus attribution to the right run, turning off, privacy and failure behaviour checked). Only Claude Code is fully qualified.

The adapter protocol itself, the hook and notify commands and the example adapter are tested on all five release targets (Windows x64, Linux x64 and ARM64, macOS ARM64 and Intel) with a synthetic agent. The real agents were run on Windows 11 only.

## Turning an adapter on

**Settings → Integrations**, open the adapter, read what it does, then **Turn on…** and confirm. The dialog says which agent it is for, how it works, what changes, what the adapter receives from the agent, what it sends to Agent Bridge, and how to turn it off. From the command line: `agent-bridge integrations inspect claude-code`, then `agent-bridge integrations enable claude-code`.

![Settings → Integrations: the Claude Code adapter on, the Codex and OpenCode adapters experimental and off, and an example adapter registered from a manifest, off](images/integrations.png)

![The confirmation before turning the Claude Code adapter on: the settings file Agent Bridge writes in its own data folder, the option added to sessions, the variables they get, and a line saying the agent's own configuration files are not changed](images/integration-enable.png)

Then choose the adapter in the profiles that should use it (**Settings → Agents → Adapter**). Sessions already running are not changed; sessions started afterwards are.

No adapter edits your agent's configuration. Each one gives the sessions Agent Bridge launches something extra for that session only (a command-line option or an environment variable), pointing at files Agent Bridge writes in its own data folder, under `adapters/<id>`. Your settings files, hooks and plugins stay as they are and keep working (EXT-26).

## Turning an adapter off

**Turn off** in the same place, or `agent-bridge integrations disable <id>`. At once:

- the credentials of running sessions that use it stop working, so their agent state returns to unknown; the agents keep running;
- sessions started afterwards no longer get the adapter's option or variable;
- Agent Bridge removes the files it wrote, and only those, after checking each is still the one it wrote. A file that was changed since is kept, the adapter shows an error, and you decide what to do with it (EXT-27).

## Claude Code

**Mechanism.** Sessions get `--settings <data>/adapters/claude-code/settings.json`. That file holds hooks that run `agent-bridge adapter hook claude-code`. Claude Code merges these hooks with your own for that session only; `~/.claude/settings.json`, project settings and your hooks are not changed.

| Event | Claude Code hook |
|---|---|
| `agent_connected` | `SessionStart` |
| `agent_disconnected` | `SessionEnd` |
| `turn_started` | `UserPromptSubmit` |
| `turn_completed` | `Stop` |
| `turn_failed` | `StopFailure` |
| `input_requested` | `Notification` (idle prompt, elicitation dialog) |
| `approval_requested` | `PermissionRequest`, `Notification` (permission prompt) |
| `approval_resolved` | `PostToolUse`, `PermissionDenied` |

**What the adapter receives.** Each hook gets the JSON Claude Code gives hooks: the session id, the transcript path, the working folder and, for some hooks, the prompt or the tool and its arguments.

**What it sends.** Only the hook name and, where there is one, the kind of notification, the start or end reason or the error category, mapped to the protocol's closed lists. The hook command reads at most 1 MiB, keeps those few fields, drops the rest before sending, and never writes anything to a file or the terminal. It never returns a decision: it cannot allow or block a tool, add context or stop a turn.

![The Claude Code adapter turned on, in Settings → Integrations: the events it reports and does not report, how it works, what it receives, what it sends, its one permission for the run it reports on, and how to turn it off](images/integration-enabled.png)

**Real qualification** (2026-12-07, Claude Code 2.1.337 on Windows 11, Agent Bridge built from the release branch, a throwaway repository with synthetic content, the user's own Claude Code sign-in):

1. Turned on from Settings → Integrations; a profile running `claude` with the adapter.
2. Started a session. Claude Code asked whether to trust the new folder (its own prompt, answered in the terminal); this adds the folder to Claude Code's own `~/.claude.json`, as it does for any folder. `agent_connected` (startup) arrived from the `SessionStart` hook.
3. Prompt "Reply with just the word OK.": `turn_started`, then `turn_completed` three seconds later. The supervision view showed "Turn completed", reported by the Claude Code adapter, fresh, for that run.
4. In manual permission mode for that session, prompt "Create a file named ok.txt containing OK.": `approval_requested` (tool permission); the view showed "Waiting for approval" with no way to approve from Agent Bridge. Answered in the terminal: `approval_resolved`, then `turn_completed`.
5. `/exit`: `agent_disconnected` (exit), the run ended with code 0, the state returned to unknown.
6. A second session: the adapter turned off while Claude Code ran. The settings file was removed, the state became unknown at once, Claude Code went on and exited normally.
7. Again with the release candidate (the Windows build CI made of commit `fbddd76`), in the same throwaway repository and a new data folder: prompt "Create a file named note.txt containing OK." in manual mode gave `agent_connected` (startup), `turn_started`, `approval_requested` (tool permission) three seconds later, `approval_resolved` once answered in the terminal, `turn_completed`, and on `/exit` `agent_disconnected` (exit) and an exit with code 0.

Afterwards, the journal, notifications, runs, integrations and logs held none of the prompts, the file name, the tool name, the transcript path or any credential. The session's stored terminal does hold what Claude Code showed on screen, the prompt included, as it does for every session whatever the adapter ([session lifecycle](session-lifecycle.md#renaming-and-deleting)); deleting the session removes it. `~/.claude/settings.json` was byte for byte the same.

![The Supervision view during step 7: the Claude Code session running and quiet, its agent state "Waiting for approval" reported by the Claude Code adapter 10 seconds earlier, with a note that Agent Bridge shows what the agent says, does not check it, and that the answer belongs in the agent's terminal](images/agent-state.png)

**Limitations.** Only the Windows build of Claude Code was used. The hooks run Agent Bridge's own executable; if you move or reinstall it while a session runs, that session's hooks fail silently until it is restarted. A hook takes at most about two seconds when Agent Bridge does not answer; the settings file gives each hook 10 seconds before Claude Code stops waiting for it.

## Codex CLI

**Mechanism.** Sessions get `-c notify=['<agent-bridge>','adapter','notify','codex']`, so Codex runs Agent Bridge when a turn completes. For that session, this replaces a `notify` program set in your `config.toml`; so while your configuration sets one, Agent Bridge refuses to turn the adapter on and says why. Codex hooks are not used: Codex asks you to review and trust each hook, and Agent Bridge does not go around that.

| Event | Codex mechanism |
|---|---|
| `turn_completed` | notify program (`agent-turn-complete`) |

**What the adapter receives.** One JSON argument with the thread and turn ids, the working folder, the input messages and the last assistant message. **What it sends.** That a turn completed; nothing else.

**Real qualification** (Codex 0.174.0 on Windows 11): the qualification machine's `config.toml` sets its own `notify`. Agent Bridge found it (a top-level `notify`, not one inside a table), showed the conflict and refused to turn the adapter on (`exit code 5` from the command line), changing nothing. Replacing that `notify` to test the other path would have changed the user's own setup, so it was not done: no real Codex turn was reported to Agent Bridge. The notify command is tested with the payload Codex documents, on all five targets.

**Status.** Experimental. Remove the `notify` line from your `config.toml` (or move it to a profile Agent Bridge does not launch) to use it, and expect only completed turns.

## OpenCode

**Mechanism.** Sessions get `OPENCODE_CONFIG_DIR=<data>/adapters/opencode`, which holds one plugin file, `plugins/agent-bridge.js`. OpenCode loads it in addition to your configuration; your files are not changed. No OpenCode server is started.

| Event | OpenCode plugin event |
|---|---|
| `agent_connected` | plugin loaded |
| `agent_disconnected` | `server.instance.disposed` |
| `turn_started` | `session.status` (busy) |
| `turn_completed` | `session.idle` |
| `turn_failed` | `session.error` |
| `input_requested` | `question.asked` |
| `approval_requested` | `permission.asked` |
| `approval_resolved` | `permission.replied` |

**What the plugin receives.** It runs inside OpenCode and sees the events OpenCode gives plugins, which can carry messages and tool details. **What it sends.** The event kind only; it never reads message or tool fields into what it sends.

**Real qualification** (OpenCode 1.19.4 on Windows 11, start and stop only, no prompt):

- At the first start with the adapter, OpenCode printed nothing for about 70 seconds while it installed its plugin package `@opencode-ai/plugin` (about 62 MB: `node_modules`, `package.json`, `package-lock.json`) into the configuration folder Agent Bridge gave it. Later starts are quick. This is OpenCode's own behaviour for any configuration folder with plugins.
- `agent_connected` (startup) arrived from the plugin.
- Stopping OpenCode with Ctrl+C ended the run with code 0, but no `agent_disconnected` arrived: the state returned to unknown because the run ended, not because of the plugin.
- Turning the adapter off removed `agent-bridge.js` only. The packages OpenCode installed stay in `<data>/adapters/opencode`; delete that folder yourself if you no longer use the adapter. `~/.config/opencode` was not changed.

**Status.** Experimental: only the start was observed with a real OpenCode. Turns, questions and permissions are mapped from OpenCode's documented plugin events but were not observed.

## Gemini CLI

Gemini CLI was not installed on the qualification machine, so no adapter for it ships: Agent Bridge does not claim support for an agent it did not run. A Gemini CLI adapter would use its `BeforeAgent`, `AfterAgent`, `Notification`, `SessionStart` and `SessionEnd` hooks the way the Claude Code adapter uses Claude Code's. Anyone can write one today as an [external adapter](developing-an-adapter.md).

## Other agents

Any agent that can run a command on an event, load a plugin or make an HTTP request can have an adapter: see [developing-an-adapter.md](developing-an-adapter.md) and the [protocol](adapter-protocol.md).
