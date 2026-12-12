# Session lifecycle

A session is one run of an agent profile inside a project. It has a UUID, a name, the project, the profile it came from, and a **launch configuration snapshot**: the command, arguments and environment overrides copied from the profile when the session was created. Editing or deleting the profile later does not change the session; Restart always runs the snapshot.

## States

| State | Meaning |
|---|---|
| `starting` | The session is being created or restarted and its process is being spawned. |
| `running` | The process is alive in its pseudo-terminal. |
| `stopping` | A stop was requested; the process has been asked to exit and is being waited for. |
| `exited` | The process ended (on its own or after a stop). The exit code or signal is recorded. |
| `failed` | The process could not be started (command not found, not executable, invalid working directory, …). The reason is recorded and nothing ran. |
| `interrupted` | Agent Bridge itself stopped unexpectedly while the session was active. The process is gone and is **never** restarted automatically. |

```
            create / restart
                  │
                  ▼
             ┌─────────┐  spawn fails   ┌────────┐
             │starting │ ─────────────► │ failed │
             └────┬────┘                └────────┘
                  │ spawned
                  ▼
             ┌─────────┐  process ends  ┌────────┐
             │ running │ ─────────────► │ exited │
             └────┬────┘                └────────┘
                  │ stop                     ▲
                  ▼                          │
             ┌─────────┐   process ends      │
             │stopping │ ────────────────────┘
             └─────────┘

  daemon crash while starting, running or stopping  ──►  interrupted
```

`exited`, `failed` and `interrupted` sessions can be restarted or deleted. Active sessions (`starting`, `running`, `stopping`) cannot be deleted; stop them first.

## Runs

Since v0.4.0, each start of a session is recorded as a **run**, numbered from 1 per session, with why it ended: `user_stop`, `restart`, `daemon_shutdown`, `process_exit`, `launch_failed` or `daemon_lost`. A session's state above is its latest run's; earlier runs stay in its history, shown in **Supervision → details** and through `GET /api/v1/supervision/sessions/{id}/executions`. An exit you asked for (stop, restart, `agent-bridge stop`) is never reported as a crash, whatever code the process returns; a run whose end Agent Bridge could not observe (a crash or a kill of the daemon) becomes *interrupted* with no exit code. Runs and their events are kept after the session is deleted. See [supervision.md](supervision.md#runs).

## Starting

The command is resolved before anything runs: a bare name is looked up on `PATH` (with `PATHEXT` on Windows) and never in the session's folder; a command with a path separator is resolved relative to that folder. The process starts in that folder with the user's environment, plus:

- `TERM=xterm-256color`, `COLORTERM=truecolor`, `TERM_PROGRAM=AgentBridge`, `TERM_PROGRAM_VERSION`, `AGENT_BRIDGE_SESSION_ID`;
- the profile's environment overrides;
- minus variables describing the terminal Agent Bridge itself was started from (`TMUX`, `VSCODE_*`, `WT_*`, `ITERM_*`, `COLUMNS`, `LINES`, …), which would otherwise mislead the agent about its terminal.

The initial size is the size of the terminal area of the group the session opens in.

**Which folder.** A session runs in the project folder, or in a working tree of the project's repository chosen when it is created (`worktree_id`; see [worktrees.md](worktrees.md)). The session records its repository and working tree, which is how the sidebar groups sessions and how a working tree knows it is in use. Starting a session in a working tree takes that working tree's lock and checks that its folder is still there, so a session never starts in a working tree being switched or removed, and never in a folder that has disappeared. A working tree with a starting, running or stopping session cannot be removed or switched to another branch. Sessions created before v0.3.0 are linked to their project's working tree at the first start of v0.3.0; their folder does not change.

## Stopping

Stop asks the agent to exit the way closing a terminal window would, then escalates:

1. **Hang up.** On Unix, `SIGHUP` followed by `SIGCONT` is sent to the session's process group and to the terminal's foreground process group. On Windows the pseudo-console is closed, which sends `CTRL_CLOSE_EVENT` to every process attached to it. A Windows process that is still attaching to its console does not receive that event, so a hang-up within 200 ms of the start waits for the attach to finish (or for the process to exit) first.
2. **Grace period.** Agent Bridge waits up to 3 seconds for the process to exit.
3. **Kill the tree.** If it is still running, every process of the session is killed: `SIGKILL` to the process groups (and, on Linux, to every process still in the terminal's session), or `TerminateJobObject` on Windows.
4. The final state is `exited` with the exit code or signal.

When the main process exits on its own, descendants that are still running in its process groups (on Linux, anywhere in its terminal session) or its job object are killed too, so nothing an agent started is left behind. On Windows, agents may still detach helpers deliberately with `CREATE_BREAKAWAY_FROM_JOB`.

After the process exits, Agent Bridge keeps reading for up to one second (or until the output has been quiet for 150 ms) so the agent's last words reach the screen.

## Restarting

Restart stops the session if it is active, clears its terminal, and starts the launch snapshot again in the same project and working tree, keeping the session's id and name. A stopped session can be restarted in another working tree of the same project (**Restart in a working tree…** in its menu, `POST /api/v1/sessions/{id}/restart?worktree_id=`); its folder then changes to that working tree's. The terminal size is the size the session had, or the size of the group that shows it.

## Renaming and deleting

Renaming changes only the display name. Deleting removes the session, its launch snapshot and its stored terminal; it is refused while the session is active. The rows are removed, but SQLite may keep their bytes in unused space of the database file, its write-ahead log and the backups of earlier versions until the space is reused; the same goes for a saved screen replaced by a newer one ([security](security.md#hardening-v051)). With Agent Bridge stopped, `agent-bridge data compact` rewrites the database so that deleted text leaves the file and its log, and `agent-bridge data remove-backup` removes a backup ([data management](data-management.md)).

## When Agent Bridge stops

- **`agent-bridge stop`** stops every session in parallel with the sequence above, saves each terminal, and exits. If sessions are running, it asks first (or requires `--yes` when not run from a terminal).
- **Crash or kill.** On Windows, every session's process tree is in a Job Object marked *kill on close*, so the agents die with the daemon. On Unix, the pseudo-terminal's master side closes with the daemon and the kernel sends `SIGHUP` to the session leader and the terminal's foreground process group; a program that ignores `SIGHUP`, a background job or a process that left the session can survive a crash there, and Agent Bridge does not look for it afterwards ([details](platform-support.md#after-a-crash-on-linux-and-macos)). On the next start, every session that was `starting`, `running` or `stopping` is marked `interrupted` with the reason "Agent Bridge stopped unexpectedly while this session was running". It keeps the last terminal snapshot that was saved (at most 15 seconds old) and is **never relaunched automatically**. You can restart it yourself. Its run is marked *interrupted* (`daemon_lost`), ended at the time of that snapshot, and a `session_interrupted` event is recorded.

## Terminals and viewers

Any number of views can watch a session: tabs of the workspace in one or several browser windows. One of them is the **controller**: only its keystrokes reach the agent and only its size resizes the terminal. A view that attaches or comes on screen takes control when there is no controller or the controller is hidden; a view on screen keeps control until another view takes it explicitly ("Take control"). When the controller leaves, control passes to a view that is on screen, or else to the one attached longest. A view whose page has said nothing for 30 seconds (a frozen or suspended page) counts as hidden, so a view on screen gets control; after 120 seconds of silence it is disconnected, and it never takes control back by itself ([liveness](terminal-protocol.md#liveness)). Other views are view-only and say so.

A session that produces output while none of its views is on screen is marked **unread** in the sidebar until one of its views is shown or it is marked seen. The mark follows the daemon's flag within 250 ms: every change is announced on the event stream, including a new session's first output, and the session's state in the API carries the value last announced, so a window never keeps a mark the daemon has cleared. A session that ends with unread output keeps the mark until it is opened.

Closing a tab, closing a group, changing or opening a layout, reloading the page and closing the browser only detach views. They never stop, restart or signal the session's process. While no tab is the controller, Agent Bridge answers the agent's terminal queries (cursor position, device attributes) itself, so agents that ask do not hang.
