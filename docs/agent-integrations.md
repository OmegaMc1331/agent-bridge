# Agent integrations

An *adapter* lets an agent tell Agent Bridge what it is doing: a turn running, waiting for input, waiting for an approval. Without one, the agent runs just as well, and its state is shown as unknown.

Adapters are optional and off by default. They only report: an adapter never answers, approves, types or changes how the agent behaves.

| Agent | Adapter | What it reports |
|---|---|---|
| Claude Code | **Supported**, tested on Windows only | Turns, approvals, connection |
| Codex CLI | **Experimental** | The end of a turn, as waiting for input |
| OpenCode | **Experimental** | Turns starting, approvals, interruptions |
| Gemini CLI | None | Unknown |
| Antigravity CLI | None | Unknown |

What an agent reports is only as reliable as the agent. Agent Bridge does not check it.

## Turning an adapter on

1. Open **Settings → Integrations** and select the adapter.
2. Read what it does, then choose **Turn on…** and confirm.
3. In **Settings → Agents**, choose it as the **Adapter** of the profiles that should use it.

Sessions started afterwards use it; running ones do not change.

![The confirmation before turning the Claude Code adapter on: the settings file Agent Bridge writes in its own data folder, the option added to sessions, the variables they get, and a line saying the agent's own configuration files are not changed](images/integration-enable.png)

No adapter edits your agent's configuration. Agent Bridge gives its own sessions one extra option or variable, which points at files in its data folder, under `adapters/<id>`. Your settings, hooks and plugins keep working.

From the command line: `agent-bridge integrations inspect claude-code`, then `agent-bridge integrations enable claude-code`.

## Turning an adapter off

Choose **Turn off** in the same place, or run `agent-bridge integrations disable <id>`. The state of its sessions becomes unknown at once, and the agents keep running. Agent Bridge removes the files it wrote, and keeps one that was changed since.

## Reading the state

![The Supervision view: a Claude Code session running and quiet, its agent state "Waiting for approval" reported by the Claude Code adapter, with a note that Agent Bridge shows what the agent says and that the answer belongs in the agent's terminal](images/agent-state.png)

The state appears in [supervision](supervision.md), with the adapter that reported it and when. Answer the agent in its own terminal: nothing in Agent Bridge approves for it. A state with no news for 15 minutes is marked stale.

<a id="how-the-v051-runs-were-made"></a>
## Claude Code

**How it works.** Sessions get `--settings <data>/adapters/claude-code/settings.json`, whose hooks run `agent-bridge adapter hook claude-code`. Claude Code adds them to your own hooks for that session.

| Event | Claude Code hook |
|---|---|
| `agent_connected`, `agent_disconnected` | `SessionStart`, `SessionEnd` |
| `turn_started` | `UserPromptSubmit` |
| `turn_completed` | `Stop` |
| `turn_failed` | `StopFailure` |
| `input_requested` | `Notification` (idle prompt, elicitation dialog) |
| `approval_requested` | `PermissionRequest`, `Notification` (permission prompt) |
| `approval_resolved` | `PostToolUse`, `PermissionDenied` |

**Privacy.** Claude Code gives its hooks the session id, the transcript path and, for some, the prompt or the tool. The adapter sends only the kind of event. It drops the rest before sending, and writes nothing to a file.

**Tested with:** Claude Code 2.1.337, 2.1.339, 2.1.340, 2.1.346, 2.1.347 on Windows 11.

**Limitations.**

- An interrupted turn stays "turn running" until the next event, because Claude Code runs no hook then.
- The end of a turn was missed once in the qualification of v1.0.0-rc.2, for a cause not known. It did not happen again in the 31 turns that ran to their end with v1.0.0-rc.3.
- `input_requested` was never seen from a real Claude Code.
- If you move or reinstall Agent Bridge while a session runs, its hooks stop working until you restart the session.

## Codex CLI

**How it works.** Sessions get `-c notify=[…]`, so that Codex runs Agent Bridge when a turn ends. This would replace a `notify` program of your own. So if your `config.toml` sets one, Agent Bridge refuses to turn the adapter on, and says why. Remove or move that line to use the adapter.

| Event | Codex mechanism |
|---|---|
| `input_requested` | `notify` (`agent-turn-complete`), after an answer and after an error alike |

**Privacy.** Codex passes the turn's messages with the notification. The adapter sends only that Codex is back at its prompt.

**Tested with:** Codex CLI 0.175.0 (turns answered, failed and interrupted) on Windows 11.

**Limitations.** Codex does not say whether a turn succeeded, so its end is shown as waiting for input, never as completed. It reports no turn start, approval or interruption.

## OpenCode

**How it works.** Sessions get `OPENCODE_CONFIG_DIR=<data>/adapters/opencode`, which holds one plugin. OpenCode loads it in addition to your configuration.

| Event | OpenCode plugin event |
|---|---|
| `agent_connected` | Plugin loaded |
| `turn_started` | `session.status` (busy) |
| `agent_state_changed`, state `unknown` | `session.idle`, while a turn is running |
| `turn_interrupted` | `session.error` naming `MessageAbortedError` |
| `turn_failed` | `session.error`, any other error |
| `input_requested` | `question.asked` |
| `approval_requested`, `approval_resolved` | `permission.asked`, `permission.replied` |
| `agent_disconnected` | `server.instance.disposed` |

**Privacy.** The plugin can see messages and tool details, as any OpenCode plugin can. It sends only the kind of event.

**Tested with:** OpenCode 1.19.4 (startup, turns with a free model, approvals, interruption, end of run) on Windows 11.

**Limitations.**

- OpenCode sends the same event when an answer ends and when it is interrupted, so the end of a turn is shown as unknown, never as completed.
- OpenCode 1.19.4 tells plugins nothing when it exits, so no disconnection is reported.
- `input_requested` and a provider error were never seen from a real OpenCode.
- At the first start, OpenCode installs its own plugin package (about 62 MB) from npm into the adapter's folder, which can take a minute. Agent Bridge does not remove it. Delete `<data>/adapters/opencode` yourself once you no longer use the adapter.

## Gemini CLI

There is no adapter, because Gemini CLI was never run with a real account during qualification. Its [profile](agent-profiles.md) works as any terminal program does.

## Antigravity CLI

There is no adapter. The [profile](agent-profiles.md#antigravity) was used with a real, signed-in CLI on Windows. Agent Bridge does not read its screen to guess a state.

## Other agents

An agent that can run a command, load a plugin or send an HTTP request can have an adapter. See [developing an adapter](developing-an-adapter.md).

How each agent was tested, run by run, is in the [agent qualification record](agent-qualification-record.md).
