# Troubleshooting

What to do when something does not work. The messages quoted here are those Agent Bridge 1.0.0-rc.1 prints; they were recorded by `scripts/ux-journeys.mjs` in a clean data folder ([recording](measurements/v1.0.0-rc.1/ux-journeys/windows-x64.json)). Problems with the installers have their own table in [installation](installation.md#common-errors).

## First checks

```sh
agent-bridge --version
agent-bridge status
```

`status` says whether Agent Bridge runs, at which address, how many sessions are active, which Git it found, and where the data and the logs are:

```text
Agent Bridge 1.0.0-rc.1 is running
  URL       http://localhost:7432
  Process   22984
  Uptime    2h 14m
  Sessions  3 active, 9 total
  Git       git version 2.52.0
  Data      C:\Users\you\AppData\Local\AgentBridge
  Logs      C:\Users\you\AppData\Local\AgentBridge\logs
```

## Agent Bridge is not running

| Command | Answer | Exit code |
|---|---|---|
| `agent-bridge status` | `Agent Bridge is not running.` | 3 |
| `agent-bridge open` | ``Agent Bridge is not running. Run `agent-bridge` to start it and open the workspace.`` | 3 |
| `agent-bridge sessions list` (and the other reading commands) | ``error: Agent Bridge is not running; start it with `agent-bridge start` `` | 3 |

Run `agent-bridge`. Sessions that were running when Agent Bridge stopped are shown as *stopped* (after `agent-bridge stop`) or *interrupted* (after a crash, a kill or a reboot), with their last screen. They are never started again by themselves: restart them from their menu when you want.

## The page says you are not signed in

The workspace opens only from a single-use link created on this computer, valid for two minutes. The page says `This sign-in link has expired`, `This browser was signed out.` or `This workspace only opens from a one-time link created on this computer.` Run:

```sh
agent-bridge open
```

which opens a signed-in window. On a computer without a desktop browser, `agent-bridge --no-browser` prints the link instead:

```text
Agent Bridge 1.0.0-rc.1 started at http://localhost:7432
Open this single-use link within 2 minutes to sign in:
  http://localhost:7432/#launch=…
```

## The port is in use

```text
error: port 7432 is already in use by another program. Choose another one, for example `agent-bridge --port 8080`.
```

Exit code 1; nothing is started and nothing is changed. Start on another port with `--port`, or set `AGENT_BRIDGE_PORT` so that every command uses it. A running Agent Bridge is never moved to another port.

## The browser was closed, or the computer slept

Nothing stops. Agents run in the Agent Bridge daemon, not in the page. Open the workspace again (`agent-bridge open`) and every terminal comes back with its scrollback, including what was printed meanwhile.

A page that freezes without closing (a stuck tab, a busy computer) loses control of its terminals after 30 seconds of silence if another window is on screen, and is disconnected after 120 seconds; the agent is never stopped. When the page works again it reconnects by itself, and shows **Take control** if another window took over. Keystrokes typed in a window that does not have control never reach the agent ([terminal protocol](terminal-protocol.md#liveness)).

## An agent does not start

**The agent is not installed**, or not on the `PATH` Agent Bridge was started with. The session is marked *failed* at once, with:

```text
`claude` was not found in PATH
```

Install the agent with its own installer and check that its command works in a new terminal. Agent Bridge reads `PATH` when it starts: after installing an agent, run `agent-bridge stop` and `agent-bridge` again. **Settings → Agents** marks the profiles whose command it cannot find. You can also give the full path of the program in the profile.

**The profile names a file that is not a program**. On Windows:

```text
C:\tools\notes.txt cannot be started directly; use an .exe, .com, .cmd or .bat file
```

Fix the command in **Settings → Agents** ([agent profiles](agent-profiles.md#how-the-command-is-found)). In both cases nothing runs, a *session failed* event is recorded in the timeline, and nothing is retried.

**The agent starts and exits at once**. Its terminal shows what it printed, and the session shows its exit code. Run the same command in a regular terminal, in the same folder: most often the agent needs a sign-in or a setting it asks for there.

## An agent says that the clipboard is empty

Up to v1.0.0, `Ctrl+V` in a terminal reached the agent as a key instead of pasting. An agent that uses this key to read an image then looked for one, and could say that the clipboard was empty although it held text. Since v1.0.1, `Ctrl+V` pastes the text on Windows and Linux.

If it still happens, look at **Settings → Terminal → Ctrl+V behavior**: *Send to terminal* passes the key to the agent, as before v1.0.1. To give an agent an image from the clipboard, choose *Send to terminal* and press `Ctrl+V`; `Ctrl+Shift+V` pastes text in both cases ([copy and paste](keyboard-shortcuts.md#copy-and-paste)).

## Git is not found

Without Git, Agent Bridge starts and sessions work, but a project cannot be imported:

```text
503 git_not_installed: Git was not found in PATH
```

`agent-bridge status` and **Settings → Git** say which Git was found. Install [Git](https://git-scm.com/) 2.36 or later (working trees and the Git panel need 2.36), then restart Agent Bridge, which looks Git up when it starts ([Git integration](git-integration.md#requirements)).

On exFAT, FAT32 and some network drives, Git refuses a repository as owned by someone else. Agent Bridge reports it as unsafe and never changes your Git configuration; add it to `safe.directory` yourself if you trust it.

## A working tree was deleted outside Agent Bridge

The working tree is shown as **missing**. Starting a session in it is refused:

```text
the working tree /home/you/src/repo-feature is not available
```

(`409 worktree_unavailable`). Sessions that ran in it keep their history. If the folder was moved, **Locate…** points Agent Bridge to it; otherwise **Forget…** removes Agent Bridge's record of the working tree and leaves the branch alone ([working trees](worktrees.md#when-a-folder-goes-missing)). Agent Bridge never prunes or repairs anything by itself.

## An integration token is refused

| Answer | Meaning | What to do |
|---|---|---|
| `401 invalid_token`: `the token is not valid` | The token is wrong, incomplete or was deleted | Check that the whole token was copied; create a new one |
| `401 token_revoked`: `this token was revoked` | Revoked in **Settings → API tokens** or with `agent-bridge token revoke` | Create a new one |
| `401 token_expired`: `this token has expired` | Past its expiry (90 days by default) | Create a new one; `--expires-in-days` or `--no-expiry` |
| `403 insufficient_scope`: `this token does not have the projects:read scope` | The token lacks the permission the route needs | Create a token with that scope ([permissions](api-permissions.md)) |
| `400 api_version_required`: `this token is limited to some resources: send Agent-Bridge-API-Version: 1.1 and page with after_id and before_id` | A token limited to some projects, a working tree, a session or a run, used with version 1.0 of the API | Send the header, or use an SDK of v0.5.1 or later ([version 1.1](integration-api.md#version-11)) |
| `404 not_found`: `session not found` | The session does not exist, or is outside what the token may see; the two answers are the same on purpose | Check the identifier and the token's resources |
| `429` | Too many requests or streams for this token | Wait for the time given in `Retry-After` ([limits](integration-api.md#limits)) |

## A revocation or a deletion answers 503

| Answer | Meaning | What to do |
|---|---|---|
| `503 revocation_not_saved` | The token is refused from now on, but its revocation could be written neither to `revocations.pending` nor to the database: after a restart it would be accepted again | Find why the data folder cannot be written (full disk, permissions, another program holding the database), then revoke the token again |
| `503 storage_unavailable` on a deletion | The token is revoked, durably, but the database could not delete it | Delete it again later |
| `503 storage_busy` | The database stayed busy for 5 seconds and nothing was saved ([below](#the-database-is-busy)) | Try again |

## The database is busy

Another program holding Agent Bridge's database (a backup tool, a database browser, an antivirus scan), or a disk that stalls, makes writes wait. Requests that write wait about 5 seconds, and then fail with `503 storage_busy`, leaving nothing behind: try again. The wait is longer when many writes wait at once, or on a loaded Mac, where up to 15 seconds were measured. What Agent Bridge writes on its own, such as the end of a session, a run or a Git operation, supervision events and revocations, waits up to 2 minutes and is written once the database is free. `GET /api/v1/status` reports under `storage` the writes that met a busy database (`writes_retried`), those given up (`writes_failed`, each also logged as an error) and the revocations the database does not hold yet (`revocations_pending`). Sessions and runs left recorded as running by a write that was given up are marked interrupted at the next start.

## The installer was interrupted

Run the installer again. A replacement that was under way is finished or undone first (`Restored Agent Bridge …, left by an interrupted installation.`), and the previous binary is never lost ([installer transactions](installer-transactions.md)). The data folder is never touched by the installers.

## The database could not be upgraded

When a new version starts, it first copies the database next to it (`agent-bridge.db.schema-<version>.<time>.backup`) and then upgrades it. If the upgrade fails, the database stays as it was and the new version stops with the error, also written to the log. Going back to the version you had works on the same data ([compatibility policy](compatibility-policy.md#data)). An older version refuses a database a newer one upgraded:

```text
the database uses schema version 6, but this version of Agent Bridge supports up to 5
```

1.0.0-rc.1 keeps schema 5, so v0.5.0, v0.5.1 and the candidate open each other's data.

## Logs

The daemon writes one log file a day in the `logs` folder of the data folder (`agent-bridge status` shows where), and keeps the last seven. They never contain what you type or what a terminal prints, nor tokens.

For more detail, start Agent Bridge with `AGENT_BRIDGE_LOG=debug` in the environment (`$env:AGENT_BRIDGE_LOG = 'debug'` in PowerShell), or in the foreground to see the log in the terminal:

```sh
agent-bridge stop
AGENT_BRIDGE_LOG=debug agent-bridge --foreground
```

`AGENT_BRIDGE_LOG` takes the same filters as Rust's `tracing` (`info`, `debug`, `info,sqlx=warn`); the default is `info,sqlx=warn`.

## Reporting a problem

Open an [issue](https://github.com/OmegaMc1331/agent-bridge/issues/new/choose) with the version, the system, the steps and the relevant log lines. Remove anything private from the logs first: paths, project names, the contents of terminals. Report security problems privately, as [SECURITY.md](../SECURITY.md) explains.
