# Supervision and notifications

Supervision shows what every session is doing, in one place, and notifications tell you when something needs you. Both only observe: they never stop, restart, answer or type into an agent, and never read what it prints.

<a id="in-the-interface"></a><a id="states"></a>
## The Supervision view

`Ctrl+Alt+O` opens a table of every session.

![The Supervision view: seven sessions with their process state, terminal activity, CPU, memory, run and branch, and the details of a load test using 196% of one core, with its CPU and memory over five minutes and its runs](images/supervision.png)

| Column | What it shows |
|---|---|
| Process | Whether the process runs, and how it ended. |
| Terminal | *Output now*, *Quiet*, *No output* or *Not running*, and when it last printed. |
| CPU, Memory | What its processes use on this computer. "—" means not measured, never zero. |
| Run | The number of the run, and how long it has lasted. |
| Branch | The branch of its working tree when the run started. |
| Agent | What the agent says it is doing, through an [adapter](agent-integrations.md); otherwise *Unknown*. |

Select a session to see its resources over time and its runs. **Open terminal** goes to its terminal.

**Agent Bridge never guesses.** *No output* means only that the terminal printed nothing: the agent may be thinking, waiting for a model, or waiting for you. Git changes are shown for a working tree, never for an agent, because several programs can write in it.

<a id="git"></a>
## Runs

Each start of a session is a run, with the reason it ended:

| Reason | Meaning |
|---|---|
| `user_stop`, `restart` | You asked for it. This is never shown as a crash. |
| `daemon_shutdown` | Agent Bridge was stopped. |
| `process_exit` | The program ended by itself, with the code or signal shown. |
| `launch_failed` | The program could not start. |
| `daemon_lost` | Agent Bridge was killed or the computer restarted. No exit code is made up. |

## Activity

`Ctrl+Alt+Y` opens the timeline of [events](supervision-events.md): starts, exits, silences, Git changes and agent reports, recorded even with no window open. Filter it by category, severity, session or text. **Export** saves what is shown as JSON or CSV.

![The Activity view: sessions starting, working trees added, unread output, a stop requested by the user, a restart, an exit with code 3 marked as a warning, and two silences of 30 seconds, with the category, severity, session and text filters above](images/activity.png)

## Processor and memory

- **CPU** is a percentage of one logical processor: 250% is two and a half processors.
- **Memory** adds up the resident memory of the session's processes. Memory they share is counted in each.
- An asterisk means that some processes could not be read.

Only processes on this computer that belong to the session are counted, not a remote model, and not a helper that left the session. **Settings → Supervision → Measure CPU and memory** turns the measurement off. How it is measured is in [supervision events and API](supervision-events.md#resource-figures).

## Notifications

A notification appears in the notification center (the bell in the toolbar), as a message at the bottom of a window in view, and on the desktop if you allow it. Selecting it opens the session's terminal.

![The notification center open over the Activity view: seven unread notifications, an exit with code 3 marked as a warning and new output in six sessions, with desktop notifications off and a Turn on button](images/notifications.png)

### Rules

**Settings → Supervision → Notification rules** decides what notifies you. These rules exist from the start:

| Rule | On by default |
|---|---|
| Unexpected exit or failed start | Yes |
| New output in a session nobody is viewing (at most once a minute per session) | Yes |
| A working tree in use is missing | Yes |
| A Git operation failed | Yes |
| No output for the silence threshold | No |
| CPU above 200%, or memory above 2048 MiB, for 30 seconds | No |
| An agent asked for approval, is waiting for input, or reported a failed or completed turn | No |

You can edit a rule, limit it to a project, working tree, profile or session, set a minimum time between two notifications, and add your own. **Restore defaults** resets the built-in rules and keeps yours. The rules about agents need an [adapter](agent-integrations.md).

### Desktop notifications

They are off until you turn them on in **Settings → Supervision** or in the notification center, and allow them in the browser. They appear only while an Agent Bridge page is open and out of view. They hold a title and a summary, never what a terminal shows. If the browser refused them, allow them again in its site settings.

## Settings

| Setting | Values | Default |
|---|---|---|
| Silence threshold | 30 seconds, 1, 5, 10 or 30 minutes | 5 minutes |
| Measure CPU and memory | On, off | On |
| Desktop notifications | On, off | Off |
| History kept | 7, 14, 30 or 90 days | 30 days |

Events, runs and notifications are kept for that time, and up to a maximum number ([data management](data-management.md)). The CPU and memory curves are lost when Agent Bridge stops.

<a id="agent-integrations"></a><a id="api"></a><a id="architecture"></a><a id="limits"></a>
## More

- [Agent integrations](agent-integrations.md): let an agent report its state.
- [Supervision events and API](supervision-events.md): the event catalog, its guarantees, and the routes of the API.
