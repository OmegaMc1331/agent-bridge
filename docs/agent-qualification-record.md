# Agent qualification record

> **Historical record.** This is the agent integrations page as it was in v1.0.1, kept whole: how each real agent was run, with which version, and what was seen. For how to use adapters today, read [agent integrations](agent-integrations.md).

Agent Bridge ships adapters for three agents. Each is off until you turn it on, works only for the sessions Agent Bridge launches with a profile that names it, and only reports: it never answers, approves, types or changes how the agent behaves.

Two things are qualified separately. The **terminal runtime** runs any agent as it would run in your own terminal: a real PTY, input, resizing, reconnection, snapshots and stopping. It does not depend on the agent and is qualified on all five release targets with synthetic programs and recordings of real ones ([runtime qualification](runtime-qualification.md)). The **adapter** is the optional part that lets an agent report its state; it depends on the agent and its version.

| Agent | Version | System | Terminal runtime | Native interaction with the adapter | Capabilities verified with the real agent | Adapter status |
|---|---|---|---|---|---|---|
| Claude Code | 2.1.337, 2.1.339, 2.1.340, 2.1.346, 2.1.347 | Windows 11 | Qualified | Real interaction, with v0.5.0, v0.5.1, 1.0.0-rc.1, 1.0.0-rc.2 and the published 1.0.0-rc.3 (37 turns in Final Qualification II): prompts, an approval answered in the terminal, exit, then the adapter turned off while Claude Code ran; each event attributed to the right run; no prompt, tool or credential in events, notifications, runs or logs | Connected, turn started, turn completed, approval requested, approval resolved, disconnected. Declared, never caused by a real prompt: turn failed, input requested | **Stable** |
| Claude Code | not run | Linux, macOS | Qualified | None: the adapter's hook command is tested with a synthetic agent on all five targets | None | Stable on Windows; untested elsewhere |
| Codex CLI | 0.175.0 | Windows 11 | Qualified | Real interaction with 1.0.0-rc.2 and 1.0.0-rc.3: turns answered, failed and interrupted, the adapter turned off while Codex ran | End of a turn, reported since 1.0.0-rc.3 as waiting at the prompt (`input_requested`), whether the turn succeeded or failed. Codex reports no turn start, approval or interruption | Experimental |
| OpenCode | 1.19.4 | Windows 11 | Qualified | Real interaction with a free model, with 1.0.0-rc.2 (a task, an approval answered in OpenCode, an answer interrupted, exit, the adapter turned off while OpenCode ran) and with 1.0.0-rc.3 (the same without the approval) | Connected, turn started, approval requested, approval resolved, interrupted (since 1.0.0-rc.3), end of a turn (reported as an unknown state since 1.0.0-rc.1). Declared, not seen: failed, input requested. Disconnected: never sent by OpenCode 1.19.4 | Experimental |
| Gemini CLI | none | none | Expected to work like any terminal program; not run | No adapter | None | Not shipped |
| Antigravity CLI | 1.5.30 | Windows 11 | Qualified with the real, signed-in CLI (1.0.0-rc.2 final qualification and 1.0.0-rc.3); a stand-in program elsewhere | No adapter | None | Not shipped |

**Release candidate 1.0.0-rc.1.** By decision, only Claude Code ran real turns for this candidate (2.1.340, step 9 below), on Windows only; running real agents on Linux and macOS was left for later. Codex and OpenCode were tested without a model: the notify command with the payload Codex documents (`codex_notifications_report_completed_turns_only`, and the launch argument and conflict check in `integration_commands_read_manage_and_report_through_the_command_line`) on Windows, Linux x64 and macOS Apple silicon, and the OpenCode plugin run by Node against a daemon (`rc23_opencode_reports_the_end_of_a_turn_as_unknown_never_as_completed`) on all five targets. They stay experimental.

The levels used below: **installed** (the program runs), **launched** (Agent Bridge started it with the adapter's settings), **native event observed** (an event sent by the real agent through its own mechanism reached Agent Bridge), **real interaction** (a person used the agent and every expected event was seen), **fully qualified** (all of that, plus attribution to the right run, turning off, privacy and failure behaviour checked). Only Claude Code is fully qualified. Codex is launched, with no native event observed; OpenCode has native events observed, without a full interaction.

**Settings → Integrations** shows, for each adapter, the versions and systems it was tested with, the events a real agent was seen sending (**Seen reporting**), the events it maps but no real agent has sent in a qualification (**Not yet seen**), and its limitations. Those values and the **Tested with** line of each section below come from one table in Agent Bridge's code, and a test checks that this page says the same.

### How the v0.5.1 runs were made

On 2026-12-07, on Windows 11, with the v0.5.1 candidate built from the release branch, each agent ran in a session of a separate Agent Bridge with a new data folder, in a new Git repository holding one synthetic file, with the user's own sign-in and the shortest prompts that could cause an event ("Reply with just the word OK.", "Create a file named note.txt containing OK."). The screen was read and the keys typed through the session's terminal, as the interface does. No transcript was kept. Before and after, the agents' own configuration files were compared byte for byte.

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

![The Claude Code adapter turned on, in Settings → Integrations: the events seen from a real Claude Code and those not yet seen, the versions it was tested with, the events it does not report, how it works, what it receives, what it sends, its limitations, its one permission for the run it reports on, and how to turn it off](images/integration-enabled.png)

**Real qualification** (2026-12-07, Claude Code 2.1.337 on Windows 11, Agent Bridge built from the release branch, a throwaway repository with synthetic content, the user's own Claude Code sign-in):

1. Turned on from Settings → Integrations; a profile running `claude` with the adapter.
2. Started a session. Claude Code asked whether to trust the new folder (its own prompt, answered in the terminal); this adds the folder to Claude Code's own `~/.claude.json`, as it does for any folder. `agent_connected` (startup) arrived from the `SessionStart` hook.
3. Prompt "Reply with just the word OK.": `turn_started`, then `turn_completed` three seconds later. The supervision view showed "Turn completed", reported by the Claude Code adapter, fresh, for that run.
4. In manual permission mode for that session, prompt "Create a file named ok.txt containing OK.": `approval_requested` (tool permission); the view showed "Waiting for approval" with no way to approve from Agent Bridge. Answered in the terminal: `approval_resolved`, then `turn_completed`.
5. `/exit`: `agent_disconnected` (exit), the run ended with code 0, the state returned to unknown.
6. A second session: the adapter turned off while Claude Code ran. The settings file was removed, the state became unknown at once, Claude Code went on and exited normally.
7. Again with the release candidate (the Windows build CI made of commit `fbddd76`), in the same throwaway repository and a new data folder: prompt "Create a file named note.txt containing OK." in manual mode gave `agent_connected` (startup), `turn_started`, `approval_requested` (tool permission) three seconds later, `approval_resolved` once answered in the terminal, `turn_completed`, and on `/exit` `agent_disconnected` (exit) and an exit with code 0.

8. With v0.5.1 and Claude Code 2.1.339, in manual permission mode, in a repository Claude Code already trusted (so it asked nothing and wrote no new trust entry): `agent_connected` (startup); "Reply with just the word OK." gave `turn_started` and `turn_completed` 2.1 seconds later; "Create a file named note.txt containing OK." gave `turn_started`, `approval_requested` (tool permission) while the view showed "Waiting for approval", `approval_resolved` once answered in the terminal, the file written, and `turn_completed`; `/exit` gave `agent_disconnected` (exit) and the run ended with code 0, the state back to unknown. All eight events carried the same run. In a second session, turning the adapter off removed its settings file and folder, the state became unknown at once, Claude Code went on answering, and nothing it sent afterwards was recorded.

9. With 1.0.0-rc.1 (a release build of the candidate) and Claude Code 2.1.340, in the same trusted repository, emptied and initialised again: Claude Code started in its auto permission mode, switched to manual mode for that session only with `Shift+Tab`. `agent_connected` (startup); "Reply with just the word OK." gave `turn_started` and `turn_completed` 0.9 seconds later; "Create a file named note.txt containing the word hi." gave `turn_started`, `approval_requested` (tool permission), `approval_resolved` once "Yes" was chosen in the terminal, the file written, and `turn_completed`; `/exit` gave `agent_disconnected` (exit) and an exit with code 0. All eight events carried the same run. In a second session, the adapter turned off while Claude Code ran: its settings file was removed, "Reply with just the word OK." was answered, and nothing was recorded after `agent_connected`; `/exit` ended the run with code 0. (A first attempt at this second session was cut short by a restart of the computer before any prompt; it recorded no agent event either.)

10. Final qualification of v1.0.0-rc.2 (2026-12-13), with the published Windows binary and Claude Code 2.1.346 in its own permission mode (auto), driven by `scripts/agent-turns.mjs` in a synthetic repository and a working tree Agent Bridge created: folder trust answered in Claude Code's own question; `agent_connected` (startup) for run 1; the task "create `qualification.txt` containing a given marker" wrote exactly that file and nothing else, with `turn_started` and `turn_completed` in 18 of 19 turns that used tools (see the limitations); a turn interrupted with Esc gave `turn_started` only; the terminal closed and opened again showed the same screen; the run's credential was refused (`401 credential_expired`) once the run ended, while a second run used a new one, and after the adapter was turned off; turning it off made the state unknown at once and removed its files. In an earlier run of the same day with manual approval as a launch option, the file task gave `approval_requested` and the state "Waiting for approval". `~/.claude/settings.json` was byte for byte the same after every run.

Afterwards, the journal, notifications, runs, integrations and logs held none of the prompts, the file name, the tool name, the transcript path or any credential. The session's stored terminal does hold what Claude Code showed on screen, the prompt included, as it does for every session whatever the adapter ([session lifecycle](session-lifecycle.md#renaming-and-deleting)); deleting the session removes it. `~/.claude/settings.json` was byte for byte the same.

![The Supervision view during step 7: the Claude Code session running and quiet, its agent state "Waiting for approval" reported by the Claude Code adapter 10 seconds earlier, with a note that Agent Bridge shows what the agent says, does not check it, and that the answer belongs in the agent's terminal](images/agent-state.png)

**Tested with:** Claude Code 2.1.337, 2.1.339, 2.1.340, 2.1.346, 2.1.347 on Windows 11. 2.1.346 was also started without an account, with the adapter off, on the hosted runners of the five targets ([final qualification](final-qualification/RESULTS.md#fq-q05-native-agents-across-systems)).

**Limitations.** Only the Windows build of Claude Code was used. `input_requested` was never caused by a real prompt; `turn_failed` was, once, when the account's usage limit refused a turn (Final Qualification II). The hooks run Agent Bridge's own executable; if you move or reinstall it while a session runs, that session's hooks fail silently until it is restarted. A hook takes at most about two seconds when Agent Bridge does not answer. Since v1.0.0-rc.3 it reads the one JSON value Claude Code sends without waiting for the end of its input, and ends with success after four seconds whatever happens (RC3-14); the settings file gives each hook 10 seconds before Claude Code stops waiting for it. Claude Code runs no hook when you interrupt a turn, so after an interruption the state stays "turn running" until it changes (the end of the next turn, an idle notice, the end of the run) or is marked stale after 15 minutes; it is never shown as completed. The next prompt adds no "turn started" event to the journal, since the state is already "turn running" (the adapter protocol records nothing that changes nothing). Once in the final qualification of v1.0.0-rc.2, Claude Code 2.1.346 reported the `Stop` hook as failed and no `turn_completed` arrived for that turn; it did not happen again in 18 turns that used tools with Claude Code's hook log on, and the cause is not known (FQ-F06 in the [findings](final-qualification/FINDINGS.md)). For v1.0.0-rc.3 no real Claude Code turn was run, by decision: the hook's bounds are tested with a synthetic agent and Agent Bridge stopped, silent, slow, closing connections or leaving the hook's input open, and whether FQ-F06 can still happen is not known ([v1.0.0-rc.3 audit](v1.0.0-rc.3-audit.md#fq-f06-a-claude-code-stop-hook-reported-as-failed)). In Final Qualification II (2026-12-14), Claude Code 2.1.347 ran 37 real turns with the published 1.0.0-rc.3: 36 right (approvals, interruptions, turns finished while no view was attached), one refused by the account's usage limit and reported as `turn_failed`; no `Stop` hook failed in the 31 turns that ran to their end, which bounds FQ-F06's rate below about 9 % without excluding it ([results](final-qualification-ii/RESULTS.md#fq2-q03-claude-code)).

## Codex CLI

**Mechanism.** Sessions get `-c notify=['<agent-bridge>','adapter','notify','codex']`, so Codex runs Agent Bridge when a turn ends. For that session, this replaces a `notify` program set in your `config.toml`; so while your configuration sets one, Agent Bridge refuses to turn the adapter on and says why. Codex hooks are not used: Codex asks you to review and trust each hook, and Agent Bridge does not go around that.

| Event | Codex mechanism |
|---|---|
| `input_requested` (`prompt`) | notify program (`agent-turn-complete`), after an answer and after an error alike |

**What the adapter receives.** One JSON argument with the thread and turn ids, the working folder, the input messages and the last assistant message. It has no field that says whether the turn succeeded. **What it sends.** That Codex is back at its prompt (`input_requested`, kind `prompt`); nothing else.

**Why the end of a turn is not "completed".** Codex 0.175.0 runs `notify` with `agent-turn-complete` when a turn ends with an answer and when it ends in an error, such as a model the account may not use (FQ-F09), and the argument carries no status. Since v1.0.0-rc.3 the adapter reports it as Codex waiting at its prompt for the next request, which is true in both cases, never as a completed turn; the terminal shows whether the turn succeeded. Agent Bridge does not read the last message to guess. Before v1.0.0-rc.3 it was reported as `turn_completed`.

**Real qualification of v0.5.0** (Codex 0.174.0 on Windows 11): the qualification machine's `config.toml` sets its own `notify`. Agent Bridge found it (a top-level `notify`, not one inside a table), showed the conflict and refused to turn the adapter on (`exit code 5` from the command line), changing nothing. Replacing that `notify` to test the other path would have changed the user's own setup, so it was not done: no real Codex turn was reported to Agent Bridge. The notify command is tested with the payload Codex documents, on all five targets.

**Real qualification of v0.5.1** (Codex 0.174.0 on Windows 11, the user's own configuration and sign-in, both left unchanged):

- The test's Agent Bridge was started with `CODEX_HOME` pointing at an empty folder, so that the conflict check, which reads the configuration of the Agent Bridge process, let the adapter be turned on; the profile gave the session the real `CODEX_HOME`. This replaced the user's own `notify` for that one session, at run time, which is what the conflict check exists to prevent and was done knowingly for the test; nothing was written.
- At the first start Codex asked whether to trust the new folder and said the answer would be saved in its configuration; it was not answered (Ctrl+C). The next start added `-c projects.<folder>.trust_level="trusted"` to the profile, so Codex asked nothing and wrote nothing.
- The Codex process had `-c notify=['<agent-bridge>','adapter','notify','codex']` on its command line.
- The prompt "Reply with just the word OK." was refused by the account's usage limit. Codex offered a cheaper model; it was not taken, since that could spend credits. No turn completed, so Codex ran no `notify` and nothing was reported. Ctrl+C ended the run with code 0.
- `config.toml` was byte for byte the same afterwards.

Codex reports only completed turns through `notify`; its hooks, which could report more, ask the user to trust each one, which Agent Bridge does not go around. An interrupted turn, or one refused by the account's usage limit, runs no `notify`; a turn that ends in another error does (see the final qualification below).

**Release candidate v1.0.0-rc.1.** No Codex turn was run: no model use was authorised for this candidate, and the conflict check still forbids replacing a `notify` of your own. The adapter did not change. Its notify command and launch setting are tested with the payload Codex documents; whether a real Codex 0.174.0 runs `notify` after a completed turn is still unverified.

**Final qualification of v1.0.0-rc.2** (2026-12-13, published Windows binary, Codex CLI 0.175.0 signed in with a ChatGPT account, `scripts/agent-turns.mjs`, synthetic repository and a working tree Agent Bridge created):

- As in v0.5.0, the qualification machine's `config.toml` sets its own `notify`, so the test's Agent Bridge was started with an empty `CODEX_HOME` and the profile gave the session the real one; for these sessions only, Codex ran Agent Bridge's `notify` instead of the machine's. The folder was trusted with a launch option (`-c projects.<repository>.trust_level="trusted"`), so Codex asked nothing and wrote nothing. Codex's offer to update itself was answered "Skip" (that start only). Its approval and sandbox settings were left as configured; it asked for no approval.
- The model set in `config.toml` is refused for a ChatGPT account by Codex 0.175.0. With it, a prompt failed at once and still produced `agent_turn_completed` (FQ-F09 below). The scenario was then run with `-c model=… -c model_reasoning_effort="low"` as launch options, for those runs only.
- The task "create `qualification.txt` containing a given marker" wrote exactly that file and nothing else; `agent_turn_completed` arrived 7.8 seconds after the prompt and the state became "Turn completed", from the adapter, for run 1. A turn interrupted with Esc ("Conversation interrupted") reported nothing, as expected, so the state stayed at the previous turn's. The terminal closed and opened again showed the same screen. The run's credential was refused (`401 credential_expired`) once Codex exited (`/quit`, code 0), while a second run used a new one, and after the adapter was turned off; turning it off made the state unknown at once and left no file. `config.toml` was byte for byte the same after every run.

In v1.0.0-rc.2, **a turn that ended in an error ran `notify` like a completed one**, so it was shown as "Turn completed" (seen with a model refused by the account; [FQ-F09](final-qualification/FINDINGS.md)). This is corrected in v1.0.0-rc.3, below.

**Release candidate v1.0.0-rc.3** (2026-12-13, a Windows release build of the candidate, Codex CLI 0.175.0 with the same account, the same script and precautions as above):

- With the model set in `config.toml`, which the account may not use, the prompt failed at once: `agent_input_requested` arrived 6.1 seconds after it and the state became "Waiting for input" (prompt), from the adapter; no `agent_turn_completed`.
- With `-c model=… -c model_reasoning_effort="low"`: the task wrote exactly `qualification.txt` and nothing else, `agent_input_requested` arrived 7.6 seconds after the prompt, and the state became "Waiting for input". A turn interrupted with Esc reported nothing. The terminal closed and opened again showed the same screen. `/quit` ended the run with code 0, its credential was refused afterwards (`401 credential_expired`), a second run got a new one, and turning the adapter off made the state unknown at once and left no file.
- `config.toml` was byte for byte the same after the second session. During the first one (the failed turn), it changed once, a minute after Codex started. Agent Bridge writes no file for this adapter (sessions get `-c` options only), and the test's Agent Bridge reads an empty `CODEX_HOME`; Codex keeps counters of the model notices it has shown in that file (`[tui.model_availability_nux]`), and other Codex sessions of the same user were running at the time. No copy had been kept to compare, so which of them wrote it is not known.

Codex has no turn start, approval or failure notice through `notify`, and the end of a turn does not say whether it succeeded.

**Tested with:** Codex CLI 0.175.0 (turns answered, failed and interrupted) on Windows 11. Before that, 0.174.0 for the launch settings and the notify conflict check only; 0.177.4 started without an account, with the adapter off, on the hosted runners of the five targets ([final qualification](final-qualification/RESULTS.md#fq-q05-native-agents-across-systems)).

**Status.** Experimental: one real event, the end of a turn, observed and reported as Codex waiting at its prompt, whether the turn succeeded or failed. Remove the `notify` line from your `config.toml` (or move it to a profile Agent Bridge does not launch) to use it.

## OpenCode

**Mechanism.** Sessions get `OPENCODE_CONFIG_DIR=<data>/adapters/opencode`, which holds one plugin file, `plugins/agent-bridge.js`. OpenCode loads it in addition to your configuration; your files are not changed. No OpenCode server is started.

| Event | OpenCode plugin event |
|---|---|
| `agent_connected` | plugin loaded |
| `agent_disconnected` | `server.instance.disposed` |
| `turn_started` | `session.status` (busy) |
| `agent_state_changed`, state `unknown` | `session.idle`, while a turn is running |
| `turn_interrupted` | `session.error` naming `MessageAbortedError` (an answer you stopped) |
| `turn_failed` | `session.error`, any other error |
| `input_requested` | `question.asked` |
| `approval_requested` | `permission.asked` |
| `approval_resolved` | `permission.replied` |

**Why the end of a turn is unknown.** OpenCode sends `session.idle` when a turn ends with an answer and when you interrupt it (seen with OpenCode 1.19.4 in the v0.5.1 qualification below), and its plugin documentation describes no event or field that tells the two apart. So since v1.0.0-rc.1 the plugin reports the end of a running turn as the state `unknown` (an `agent_state_changed` event), never as `turn_completed`: Agent Bridge does not say a turn succeeded when it may have been interrupted, and sends no "turn completed" notification for OpenCode. A `session.idle` that follows a `session.error` changes nothing, so the failure stays the state. Before v1.0.0-rc.1 it was reported as `turn_completed`. An enabled adapter's plugin file is rewritten when Agent Bridge starts, so upgrading is enough.

**What the plugin receives.** It runs inside OpenCode and sees the events OpenCode gives plugins, which can carry messages and tool details. **What it sends.** The event kind only; it never reads message or tool fields into what it sends.

**Real qualification of v0.5.0** (OpenCode 1.19.4 on Windows 11, start and stop only, no prompt):

- At the first start with the adapter, OpenCode printed nothing for about 70 seconds while it installed its plugin package `@opencode-ai/plugin` (about 62 MB: `node_modules`, `package.json`, `package-lock.json`) into the configuration folder Agent Bridge gave it. Later starts are quick. This is OpenCode's own behaviour for any configuration folder with plugins.
- `agent_connected` (startup) arrived from the plugin.
- Stopping OpenCode with Ctrl+C ended the run with code 0, but no `agent_disconnected` arrived: the state returned to unknown because the run ended, not because of the plugin.
- Turning the adapter off removed `agent-bridge.js` only. The packages OpenCode installed stay in `<data>/adapters/opencode`; delete that folder yourself if you no longer use the adapter. `~/.config/opencode` was not changed.

**Real qualification of v0.5.1** (OpenCode 1.19.4 on Windows 11, the user's own configuration, OpenCode's free models):

- `agent_connected` (startup) arrived about 20 seconds after the start, the packages being installed again in the new configuration folder.
- "Reply with just the word OK." gave `turn_started` (`session.status` busy). The free model answered "Free usage exceeded"; another free model, chosen with `--model` for the session, answered "Free limit reached". No paid model was used. Interrupting the waiting turn (Esc) gave `turn_completed`: OpenCode sends `session.idle` after an interruption as after an answer, so an interrupted turn is reported as completed. The refusal itself sent no `session.error`.
- `/exit` ended the run with code 0, but no `agent_disconnected` arrived. A copy of the plugin that wrote the type of each event OpenCode gave it (types only) showed why: at exit OpenCode 1.19.4 gives plugins no event at all, `server.instance.disposed` included. The state returns to unknown because the run ends.
- Turning the adapter off while OpenCode ran: the plugin, still loaded, went on sending (`session.status`, `session.idle`), and Agent Bridge recorded nothing more. Because the plugin file had been changed for the test, Agent Bridge left it in place and said so ("changed since Agent Bridge wrote it and was left in place"), as it should.
- No model answered, so no question or permission was asked and `input_requested`, `approval_requested`, `approval_resolved` and `turn_failed` were not observed.
- `~/.config/opencode` was unchanged. OpenCode added the prompts of the first session to its own prompt history (`~/.local/state/opencode/prompt-history.jsonl`), as it does for every prompt; later sessions were given a state folder of their own.

**The packages.** The configuration folder Agent Bridge gives OpenCode (`<data>/adapters/opencode`) holds, after the first start, `package.json` (one dependency, `@opencode-ai/plugin` at OpenCode's own version), `package-lock.json` (every package resolved from `registry.npmjs.org`), a `.gitignore` and `node_modules`: 26 packages, 62 MB, among them `@opencode-ai/plugin`, `effect`, `zod`, `@ai-sdk` packages and `msgpackr`. OpenCode installs them itself, from the npm registry, in every configuration folder that has plugins, so that plugins can import its plugin API; Agent Bridge's plugin imports nothing and does not need them. They are installed once and reused by every session; they stay when the adapter is turned off, since Agent Bridge removes only the file it wrote, and Agent Bridge never downloads or deletes them. Delete that folder yourself if you stop using the adapter. Whether OpenCode starts without network access when they are missing was not tested. Avoiding the installation would need a setting of OpenCode that 1.19.4 does not document.

**Release candidate v1.0.0-rc.1.** No OpenCode turn was run: the qualification was limited to tests without a model. RC-23 runs the plugin file Agent Bridge writes, with Node, against a daemon, feeding it the events OpenCode sends: a turn that starts then goes idle ends as `unknown` with an `agent_state_changed` event; a turn that fails then goes idle stays `turn_failed`; no `agent_turn_completed` event or notification is ever recorded.

**Final qualification of v1.0.0-rc.2** (2026-12-13, published Windows binary, OpenCode 1.19.4 with the user's configuration and its free model, which answered; `scripts/agent-turns.mjs`; the session had a state folder of its own, so the test's prompts stayed out of the user's prompt history):

- `agent_connected` for run 1 and again for run 2. The task "create `qualification.txt` containing a given marker" wrote exactly that file; `turn_started` 3.1 seconds after the prompt, then the state `unknown` (`session.idle`) at 21.4 seconds, never `turn_completed`.
- Asked to read a file outside the working tree, OpenCode asked its own question ("Access external directory"): `approval_requested` and the state "Waiting for approval"; "Allow once" gave `approval_resolved`, then `unknown` at the end of the answer. OpenCode's permission settings were not changed.
- **An answer interrupted with Esc gave `turn_failed`**: OpenCode sends `session.error` for an aborted answer. The state shown is "Turn failed", not "completed" ([FQ-F10](final-qualification/FINDINGS.md)).
- `/exit` ended the run with code 0 and no `agent_disconnected`, as in v0.5.1. The terminal closed and opened again showed the same screen; the run's credential was refused once the run ended, while a second run used a new one, and after the adapter was turned off; turning it off removed the plugin and left the packages. `~/.config/opencode` was unchanged.
- A provider error was not observed with the plugin able to report it.

**Why an interruption is `turn_interrupted` since v1.0.0-rc.3.** When you stop an answer, OpenCode 1.19.4 sends `session.error` with an error named `MessageAbortedError`, the name its own interface uses to show "Session aborted". The plugin reports that error as `turn_interrupted` and any other error as `turn_failed`. It reads only the error's name, never its message. Before v1.0.0-rc.3 every `session.error` was `turn_failed`.

**Release candidate v1.0.0-rc.3** (2026-12-13, a Windows release build of the candidate, OpenCode 1.19.4 with the same configuration, free model and precautions as above):

- `agent_connected` for run 1 and run 2. The task wrote exactly `qualification.txt`; `turn_started` 3.1 seconds after the prompt, then the state `unknown` (`session.idle`) at 31.2 seconds, never `turn_completed`.
- An answer interrupted with Esc twice gave `turn_started`, then `turn_interrupted` 8.4 seconds after the prompt; the state shown was "Interrupted", from the adapter, no longer "Turn failed".
- `/exit` ended the run with code 0; the terminal closed and opened again showed the same screen; the run's credential was refused once the run ended, a second run used a new one, and turning the adapter off made the state unknown at once, removed the plugin and left OpenCode's packages (`package.json`, `package-lock.json`, `.gitignore`). `~/.config/opencode` was unchanged.

**Tested with:** OpenCode 1.19.4 (startup, turns with a free model, approvals, interruption, end of run) on Windows 11. 1.19.6 was also started with the adapter off on the hosted runners of the five targets ([final qualification](final-qualification/RESULTS.md#fq-q05-native-agents-across-systems)).

**Status.** Experimental: turn start, approvals, interruption (as `turn_interrupted` since v1.0.0-rc.3, `turn_failed` before) and the end of a turn (as `unknown`) observed with a real model; no question (`input_requested`) or provider error observed; no disconnection is reported, since OpenCode 1.19.4 tells plugins nothing at exit.

## Gemini CLI

Gemini CLI was not installed on the qualification machine, so no adapter for it ships: Agent Bridge does not claim support for an agent it did not run. A Gemini CLI adapter would use its `BeforeAgent`, `AfterAgent`, `Notification`, `SessionStart` and `SessionEnd` hooks the way the Claude Code adapter uses Claude Code's. Anyone can write one today as an [external adapter](developing-an-adapter.md).

## Antigravity CLI

Antigravity CLI (`agy`) has a built-in [profile](agent-profiles.md#antigravity) since 1.0.0-rc.2, and no adapter: Agent Bridge runs it in a terminal and supervises its process (status, run time, activity, processor and memory, runs, generic notifications), and reports its own state as unknown. It does not read the CLI's screen to guess a state, and claims nothing about turns, approvals or questions. The CLI's sign-in with Google, its workspace trust question, its permission prompts and modes, its settings and its keys are its own and are not changed. Agent Bridge does not start it in print mode (`--print`), as an ACP server (`agy acp`) or through the Antigravity SDK, and never adds `--dangerously-skip-permissions`.

What was run for 1.0.0-rc.2 ([qualification](v1.0.0-rc.2-qualification.md)), at the levels above:

| Level | Status |
|---|---|
| Profile implemented | Yes, on every target |
| Synthetic launch tested | Yes, on all five targets: the test program copied as `agy` and started by the profile (AGY-01 to AGY-14) |
| Real CLI launched | Yes, Antigravity CLI 1.5.30 on Windows 11: in a project and in a working tree, with the arrow keys, resizing, the browser closed and opened again, supervision and stopping |
| Agent authenticated | Not checked: by decision no key that confirms anything was typed, so the CLI stayed at its workspace trust question |
| Real interaction qualified | No: no prompt was sent |

**Final qualification of v1.0.0-rc.2** (2026-12-13, published Windows binary, Antigravity CLI 1.5.30 started by the built-in profile with no option, from the user's own profile and Google sign-in; `scripts/agent-turns.mjs`; [results](final-qualification/RESULTS.md#fq-q04-antigravity-cli-authenticated)):

| Level | Status |
|---|---|
| Agent authenticated | Yes: signed in with Google, ready for a prompt 7.4 seconds after the start; the workspace trust question answered "Yes, I trust this folder" for the synthetic working trees only |
| Real interaction qualified | Yes: "create `qualification.txt` containing a given marker" wrote exactly that file and nothing else, in the CLI's own default mode ("Auto": edits and safe commands approved by the CLI), which was not changed; an answer interrupted with Esc ("Interrupted") |
| Terminal | Keys typed and erased with Backspace; resized to 90×26 and back to 120×32, redrawn at each size; closed and opened again with the same screen |
| Supervision | Processor and memory measured (one process, about 265 MiB, 1 to 4 % of the processor while idle); state unknown throughout, no agent event recorded |
| Two instances | A second CLI in another working tree of the same repository, both running; the second ended with `/exit` (code 0) while the first kept running and taking keys |
| Native configuration | `settings.json` changed only by the CLI's own record of the trusted folders (`trustedWorkspaces`, the synthetic working trees added); nothing else |

**Release candidate v1.0.0-rc.3** (2026-12-13, a Windows release build of the candidate, the same CLI, sign-in, script and precautions): the same steps gave the same results. Ready 7.1 seconds after the start once the folder was trusted; the task wrote exactly `qualification.txt` and nothing else; an answer interrupted with Esc; the screen the same after the terminal was closed and opened again; resized to 90×26 and back to 120×32; one process of about 272 MiB; a second CLI in another working tree, both running; `/exit` ended the run with code 0 and a second run started. The state stayed unknown and no agent event was recorded. `settings.json` changed, and now lists the two synthetic working trees among its trusted folders; no copy of it was kept, so the rest was not compared.

An adapter would need the CLI's hooks or its ACP server; neither is used.

**Status.** No adapter; the profile is supported as any terminal program is, and was used with a real, signed-in CLI.

## Other agents

Any agent that can run a command on an event, load a plugin or make an HTTP request can have an adapter: see [developing-an-adapter.md](developing-an-adapter.md) and the [protocol](adapter-protocol.md).
