# Supervision

Supervision shows, in one place, what every session is doing as far as Agent Bridge can observe it: whether its process runs, when its terminal last printed, how much processor time and memory its processes use, how its runs ended, and what happened in its working tree. It is **passive**: it observes and reports, and never stops, restarts, answers or types into an agent. Nothing it shows comes from reading what an agent prints.

It works the same for every command-line program you run in Agent Bridge, Codex, Claude Code, OpenCode, Gemini CLI or a shell, because it relies on the operating system and the terminal, not on the agent.

## In the interface

The view switch at the left of the toolbar shows one of three views. The terminals stay connected and keep their state while another view is shown; output that arrives meanwhile counts as unseen, exactly as for a hidden tab.

**Supervision** (`Ctrl+Alt+O`) is a table of all sessions with counts above it (running, printing now, quiet, no output, stopped, failed, unread):

| Column | What it shows |
|---|---|
| Session | Name and project; a blue dot when it has output you have not seen. |
| Process | Starting, running, stopping, exited, failed or interrupted; for an exit nobody asked for, how it ended. |
| Terminal | *Output now* (printed during the last 10 seconds), *Quiet*, *No output* (nothing for the silence threshold) or *Not running*, and how long ago it last printed. |
| CPU, Memory | See [resource-monitoring.md](resource-monitoring.md). "—" when not measured, never 0. |
| Run | The run number and how long it has been running, or when it ended. |
| Branch | The branch of the working tree when the run started, or *folder missing*. |
| Agent | *Unknown*: no integration reports what the agent itself is doing (see [Agent integrations](#agent-integrations)). |

![The Supervision view: seven sessions with their process state, terminal activity, CPU, memory, run and branch, and the details of a load test using 176% of one core, with its CPU and memory over five minutes and its runs](images/supervision.png)

Columns sort when their header is selected; CPU and memory start with the largest value, and sessions without figures stay last. The filter above the table narrows by name, profile or branch, and by state (running, no recent output, needing attention, not running). Rows are reachable with the keyboard: `Tab` to the table, arrows to move, `Enter` to select.

Selecting a session opens its details: when it last printed and last received input, the agent state, the reading of its resources, CPU and memory over the last five minutes or hour, and its **runs**. **Open terminal** shows the session's existing terminal; it never creates a session.

![The terminal of the Rate limits session after Open terminal in its supervision details: the same PowerShell session, still running, showing its earlier git status output, with no new session created](images/supervision-open-terminal.png)

**Activity** (`Ctrl+Alt+Y`) is the [event](supervision-events.md) timeline, newest first, filtered by category, severity, session and text. **Load older events** reads further back. **Export** downloads what the filters select as JSON or CSV.

![The Activity view: sessions starting, working trees added, unread output, a stop requested by the user, a restart, an exit with code 3 marked as a warning, and two silences of 30 seconds, with the category, severity, session and text filters above](images/activity.png)

The **bell** opens the [notification center](notifications.md).

**Settings → Supervision** holds:

- the silence threshold: 30 seconds, 1, 5 (default), 10 or 30 minutes;
- resource measurement (on by default);
- desktop notifications (off by default);
- how long history is kept: 7, 14, 30 (default) or 90 days;
- the notification rules.

Every action is also in the command palette: show supervision, show activity, show session details, show execution history, filter sessions, refresh resource metrics, show notifications, mark all notifications read, export activity as JSON or CSV, open notification settings.

## States

Agent Bridge keeps three kinds of state apart and never derives one from another:

- **Process state** comes from the process itself: started, running, stopping, exited with a code or a signal, failed to start, or interrupted (Agent Bridge stopped before it could see the end).
- **Terminal activity** comes from the time of the last output, measured on the monotonic clock: printing now, quiet, or no output for the silence threshold. A process that prints nothing for an hour is still running; supervision says *No output*, not *stopped* or *blocked*, because a silent agent may be thinking, waiting for a remote model, or waiting for you, and Agent Bridge cannot tell which.
- **Agent state** would come from the agent. No agent reports it to Agent Bridge today, so it is *unknown* for every session.

## Runs

Each start of a session is a **run**, numbered from 1 per session. A run records the profile and program names (never the arguments), the working tree and branch, the process id, when it started and ended, and why it ended:

| Stop reason | Meaning |
|---|---|
| `user_stop` | You stopped it. Whatever code the process returns, this is not a crash. |
| `restart` | You restarted it; the next run follows. |
| `daemon_shutdown` | Agent Bridge was stopped. |
| `process_exit` | The program ended by itself, with the recorded code or signal. |
| `launch_failed` | The program could not be started; the error is recorded. |
| `daemon_lost` | Agent Bridge was killed or the computer restarted while it ran. The run is *interrupted*, with no exit code: none is made up. |

Runs are kept after the session is deleted, with the names they had (see [Retention](supervision-events.md#guarantees)).

## Git

Supervision watches the working trees of running sessions (and those someone looked at in the last minute) through the existing [repository monitor](architecture.md#git), and reads their status at background priority through the shared Git reads, so supervision never adds Git processes that a request for the same status would not run. A change records `git_status_changed`, `git_head_changed` or `git_branch_changed` **for the working tree**.

Git changes are never attributed to a session or an agent. Several programs can write in one working tree (two sessions, an editor, a build), and Agent Bridge has no way to know which one changed a file. The Activity view shows them with the working tree's name; a session's own filter shows the events of its runs, not the Git changes of its folder.

## Architecture

All of supervision runs in the daemon (`crates/bridge-daemon/src/supervision/`), so it works with no window open:

- **Runs** are created when a session's process is launched and finished when it exits, keyed by the session and the runtime instance, so the exit of a run that was restarted closes that run and not the next one.
- **Activity**: a task checks every two seconds the monotonic time of each running session's last output and records silences and their end.
- **Resources**: one sampler task for all sessions (see [resource-monitoring.md](resource-monitoring.md)).
- **Events** go through a bounded queue to one writer task that stores them in batches, evaluates the notification rules and announces both on the event stream (see [supervision-events.md](supervision-events.md#guarantees)).
- **Persistence**: four tables in schema 4 (see [migration-v0.4.0.md](migration-v0.4.0.md)).

Nothing in supervision is on the path of terminal output: the PTY reader only updates an atomic timestamp, and events from the terminal side are dropped rather than waited for when the queue is full. The terminal fidelity and throughput tests run with supervision active.

In the web interface, `stores/supervision.ts` holds the views' state, the timeline (at most 2,000 events in memory, merged by sequence), notifications and rules; `features/supervision/` holds the views, the notification center and the desktop notification coordination.

## API

All routes need a signed-in browser or the CLI token.

| Method and path | Purpose |
|---|---|
| `GET /api/v1/supervision` | Every session with process state, terminal activity, resources, latest run and agent state; counts; journal counters; sampling method. Reading it marks resource figures as viewed (two-second sampling). |
| `GET /api/v1/supervision/sessions/{id}/metrics?range=5m\|1h` | Latest sample and history. |
| `GET /api/v1/supervision/sessions/{id}/executions?limit=` | Runs, newest first (at most 200), also for a session that was deleted; `404` only for an id that has neither a session nor runs. |
| `GET /api/v1/supervision/events`, `.../events/export`, `.../catalog` | See [supervision-events.md](supervision-events.md#api). |
| Notifications and rules | See [notifications.md](notifications.md#api). |

Supervision settings are part of `GET`/`PATCH /api/v1/preferences` (`supervision.silence_seconds`, `resource_sampling`, `desktop_notifications`, `retention_days`); values outside the choices above are refused.

## Agent integrations

An integration would let an agent tell Agent Bridge what it is doing (working, waiting for input, waiting for an approval, done, failed). The official documentation of each agent was studied for v0.4.0:

| Agent | Official structured source | Why it is not used |
|---|---|---|
| Claude Code | Hooks configured in its `settings.json` (`SessionStart`, `Notification` with `permission_prompt` and `idle_prompt`, `Stop`, …), run as commands with JSON input ([hooks reference](https://code.claude.com/docs/en/hooks)). | Needs a change to the user's or the project's Claude Code settings. Hook input can include message text. |
| Codex CLI | `notify` in the user's `~/.codex/config.toml` runs a program on `agent-turn-complete` with a JSON argument ([advanced configuration](https://developers.openai.com/codex/config-advanced)). | Needs a change to the user's configuration; the payload carries the input messages and the last assistant message; only turn completion is reported, not approvals. |
| OpenCode | A local server with an event stream (`GET /event`) and plugins that subscribe to events ([server](https://docs.opencode.ai/docs/server/), [plugins](https://opencode.ai/en/docs/plugins)). | Needs the agent to run as a server or a plugin to be installed; the plugin API is changing between versions, and the newer event stream drops events for slow or disconnected consumers. |
| Gemini CLI | Hooks in its `settings.json` (`SessionStart`, `BeforeAgent`, `AfterAgent`, `Notification`, …) ([hooks](https://geminicli.com/docs/hooks/)). | Needs a change to the user's settings. Not installed on the test machines, so nothing could be checked. |

Each source requires changing the agent's own configuration, which Agent Bridge must never do silently or install on its own, and several deliver conversation content that Agent Bridge must not receive. Reading the terminal for words such as "waiting" or "approve" is not an integration and is not done. So v0.4.0 ships no adapter: the API reports `agent_state: "unknown"` for every session, a field kept for an integration that the user would enable explicitly, and process and activity supervision work for every profile.

## Limits

- Agent state is unknown for every agent (above).
- *No output* means only that: a silent agent may be working, waiting for a model or waiting for you.
- Resource figures cover the processes Agent Bridge started and their descendants on this computer; a process that leaves the session's job, session or process group is not counted ([details](resource-monitoring.md#which-processes-belong-to-a-session)).
- Git changes are attributed to working trees, never to agents.
- Resource histories live in memory and are lost when Agent Bridge stops; events, runs and notifications are kept.
- Desktop notifications depend on the browser's permission and on a page of Agent Bridge being open; with no page open, notifications wait in the center.
