# Sessions

A session runs one agent in one project folder or working tree. Agents run in Agent Bridge's background process (the *daemon*), not in the browser.

## What survives

| You | The agent | What you see afterwards |
|---|---|---|
| Close a tab, reload, or close the browser | Keeps running | The same terminal, with everything printed meanwhile |
| Close the terminal you started Agent Bridge from | Keeps running | No change |
| Run `agent-bridge stop` | Is stopped | The last screen, until you restart or delete the session |
| Lose the daemon (crash, kill, reboot) | Loses its terminal | *Interrupted*, with a screen saved at most 15 seconds before |

**Agent Bridge never restarts an agent by itself.** Restart an ended session when you want.

## States

| State | Meaning |
|---|---|
| `starting` | The process is being started. |
| `running` | The process is alive in its terminal. |
| `stopping` | A stop was requested, and the process is being waited for. |
| `exited` | The process ended. Its exit code or signal is recorded. |
| `failed` | The process could not start, for example because the command was not found. The reason is recorded. |
| `interrupted` | Agent Bridge stopped unexpectedly while the session was active. |

A session that is `exited`, `failed` or `interrupted` can be restarted or deleted. An active one must be stopped first.

## Starting

The session copies its [profile](agent-profiles.md) when it is created. Editing or deleting the profile later does not change it, and **Restart** runs the copy. What the agent receives is described in [what a session receives](agent-profiles.md#what-a-session-receives).

A session starts in the project folder, or in the [working tree](git-integration.md#working-trees) you chose. While it is active, that working tree cannot be removed or switched to another branch.

## Stopping

1. Agent Bridge asks the agent to exit, as closing a terminal window would: `SIGHUP` on Linux and macOS, a console close event on Windows.
2. It waits up to 3 seconds.
3. It then kills every process of the session that is still running.

When an agent exits on its own, the processes it left in its session are ended too. A helper that deliberately left the session (Linux and macOS: another session or process group; Windows: `CREATE_BREAKAWAY_FROM_JOB`) can remain.

## Restarting

Restart stops the session if needed, clears its terminal and runs the same launch settings again. The session keeps its name and id. **Restart in a working tree…** moves a stopped session to another working tree of the same project.

## Runs

Each start of a session is a *run*, numbered from 1, with the reason it ended: `user_stop`, `restart`, `daemon_shutdown`, `process_exit`, `launch_failed` or `daemon_lost`. An exit you asked for is never reported as a crash. Runs are shown in the session's details in [supervision](supervision.md#runs), and are kept after the session is deleted.

## Renaming and deleting

Renaming changes only the displayed name. Deleting removes the session, its launch settings and its saved terminal.

SQLite can keep deleted bytes in unused space of the database file and in older backups. To remove them, see [data management](data-management.md).

## When Agent Bridge stops

`agent-bridge stop` stops every session as above, saves each terminal and exits. It asks first when sessions are running, or needs `--yes` outside a terminal.

If the daemon is killed or crashes:

- **On Windows**, the agents end with it.
- **On Linux and macOS**, they receive `SIGHUP`, which ends almost every program. One that ignores it can keep running, and Agent Bridge does not look for it afterwards ([details](platform-support.md#after-a-crash-on-linux-and-macos)).

The sessions are marked `interrupted` at the next start.

<a id="terminals-and-viewers"></a>
## Several windows, one controller

Any number of windows can show a session. One of them is the *controller*: only its keys reach the agent, and only its size sizes the terminal. The others are view-only and say so. **Take control** moves control explicitly.

Control passes by itself to a window that is on screen when the controller is hidden, closed, or has not responded for 30 seconds. After two minutes without a response, a page is disconnected; it attaches again when it recovers, but does not take control back. The exact rules are in the [terminal protocol](terminal-protocol.md#liveness).

## Reconnecting

When a page loses its connection, the terminal shows it and tries again, after 0.25 seconds at first and at most every 5 seconds. Each attempt has a deadline: 5 seconds to open, 5 to attach, and 10 to receive the screen.

- Nothing printed meanwhile is lost: the terminal is rebuilt from the daemon's copy.
- **What you type while the terminal is disconnected is not sent**, then or later.
- If the session ended meanwhile, its last screen and its end state are shown.

## History limits

The scrollback is not a complete record of a session. Agent Bridge keeps the [number of lines you choose](terminal-preferences.md#scrollback), up to about 8 MiB per session, and drops the oldest. After a reload, links written by an agent become plain text, and text both bold and faint keeps only one of the two.
