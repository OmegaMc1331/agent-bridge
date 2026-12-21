# Troubleshooting

<a id="first-checks"></a>Start with these two commands:

```sh
agent-bridge --version
agent-bridge status
```

`status` shows whether Agent Bridge runs, its address, its sessions, the Git it found, and where its data and logs are. Problems with the installer have their own table in [installation](installation.md#common-errors).

- [Agent Bridge is not running](#agent-bridge-is-not-running)
- [The page says you are not signed in](#the-page-says-you-are-not-signed-in)
- [The port is in use](#the-port-is-in-use)
- [An agent does not start](#an-agent-does-not-start)
- [An agent says that the clipboard is empty](#an-agent-says-that-the-clipboard-is-empty)
- [Typing does nothing](#typing-does-nothing)
- [Git is not found, or a repository is refused](#git-is-not-found)
- [A working tree is missing](#a-working-tree-was-deleted-outside-agent-bridge)
- [An integration token is refused](#an-integration-token-is-refused)
- [Answers with 503](#a-revocation-or-a-deletion-answers-503)
- [The database could not be upgraded](#the-database-could-not-be-upgraded)
- [Logs](#logs) and [reporting a problem](#reporting-a-problem)

## Agent Bridge is not running

The message is `Agent Bridge is not running.`, with exit code 3. Run `agent-bridge`.

Sessions that were running are shown as ended, or as *interrupted* after a crash or a reboot, with their last screen. Agent Bridge never starts them again by itself: restart them from their menu.

## The page says you are not signed in

The workspace opens only from a single-use link, valid for two minutes. Run `agent-bridge open` for a new one. On a computer without a browser, `agent-bridge --no-browser` prints the link.

## The port is in use

```text
error: port 7432 is already in use by another program. Choose another one, for example `agent-bridge --port 8080`.
```

Start on another port with `--port`, or set `AGENT_BRIDGE_PORT` so that every command uses it. A running Agent Bridge does not move to another port.

<a id="the-browser-was-closed-or-the-computer-slept"></a>
## Typing does nothing

- **The terminal is view-only.** Another window controls the session. Choose **Take control**.
- **The terminal is reconnecting.** What you type meanwhile is not sent. The terminal comes back by itself, with everything printed since ([sessions](session-lifecycle.md#reconnecting)).
- **The session has ended.** Restart it from its menu.

Closing the browser or putting the computer to sleep stops no agent. Run `agent-bridge open` to come back.

## An agent does not start

**`... was not found in PATH`.** Install the agent, and check that its command works in a new terminal. Agent Bridge reads `PATH` when it starts, so run `agent-bridge stop`, then `agent-bridge` again. You can also give the full path of the program in its profile.

**`... cannot be started directly; use an .exe, .com, .cmd or .bat file`.** On Windows, the profile names a file that is not a program. Correct its command in **Settings → Agents** ([how the command is found](agent-profiles.md#how-the-command-is-found)).

**The agent starts and exits at once.** Its terminal shows what it printed. Run the same command in a regular terminal, in the same folder: it often needs a sign-in or a setting.

## An agent says that the clipboard is empty

Until v1.0.0, `Ctrl+V` reached the agent as a key, and an agent that uses this key to read an image could say that the clipboard was empty. [Update](installation.md#updating) to v1.0.1 or later, where `Ctrl+V` pastes text on Windows and Linux.

If it still happens, look at **Settings → Terminal → Ctrl+V behavior**. *Send to terminal* passes the key to the agent, which is what you want for an image. *Paste text* pastes text. `Ctrl+Shift+V` pastes text in both cases ([copy and paste](keyboard-shortcuts.md#copy-and-paste)).

## Git is not found

Install [Git](https://git-scm.com/) 2.36 or later, then restart Agent Bridge, which looks for Git when it starts. Without it, sessions work, but a project cannot be imported.

If Git refuses a repository as owned by someone else (`unsafe_repository`), which always happens on exFAT and FAT32, add the repository to Git's `safe.directory` yourself if you trust it. Agent Bridge never changes your Git configuration.

## A working tree was deleted outside Agent Bridge

It is shown as **missing**, and sessions cannot start in it (`409 worktree_unavailable`). If its folder was moved, use **Locate…**. Otherwise **Forget…** removes the record and keeps the branch ([working trees](git-integration.md#locate-or-forget-one)).

## An integration token is refused

| Answer | Meaning | What to do |
|---|---|---|
| `401 invalid_token` | The token is wrong, incomplete or deleted | Check that it was copied whole, or create a new one |
| `401 token_revoked` | It was revoked | Create a new one |
| `401 token_expired` | It is past its expiry, 90 days by default | Create a new one, with `--expires-in-days` if needed |
| `403 insufficient_scope` | It lacks the permission named in the answer | Create one with that [scope](api-authentication.md#scopes) |
| `400 api_version_required` | It is limited to some resources, and the program uses version 1.0 of the API | Send `Agent-Bridge-API-Version: 1.1`, or use a recent SDK ([version 1.1](integration-api.md#version-11)) |
| `404 not_found` | The object does not exist, or the token may not see it | Check the identifier and the token's resources |
| `429` | Too many requests or streams | Wait for the time given in `Retry-After` ([limits](integration-api.md#limits)) |

## A revocation or a deletion answers 503

| Answer | Meaning | What to do |
|---|---|---|
| `503 revocation_not_saved` | The token is refused now, but **would be accepted again after a restart**, because the revocation could not be written anywhere | Find why the data folder cannot be written (full disk, permissions, another program), then revoke the token again |
| `503 storage_unavailable` | The token is revoked for good, but could not be deleted | Delete it again later |
| `503 storage_busy` | The database was busy for several seconds, and nothing was saved | Try again |

<a id="the-database-is-busy"></a>
Another program that holds the database, such as a backup tool, a database browser or an antivirus, causes `storage_busy`. What Agent Bridge records on its own waits up to 2 minutes and is written once the database is free. `GET /api/v1/status` counts the writes that waited or were given up, under `storage`.

## The installer was interrupted

Run it again. It finishes or undoes the interrupted update first, and the previous binary is never lost ([if something fails](installation.md#if-something-fails)).

## The database could not be upgraded

A new version copies the database before upgrading it. If the upgrade fails, the database stays as it was, and the new version stops with the error. You can go back to your previous version.

An older version refuses a database that a newer one upgraded:

```text
the database uses schema version 6, but this version of Agent Bridge supports up to 5
```

v0.5.0 to v1.0.1 all use schema 5 and open each other's data ([going back](installation.md#going-back-to-an-earlier-version)).

## Logs

Agent Bridge writes one log file a day in the `logs` folder of the data folder, and keeps the last seven. They never hold what you type, what a terminal prints, or tokens.

For more detail, restart with `AGENT_BRIDGE_LOG=debug`:

```sh
agent-bridge stop
AGENT_BRIDGE_LOG=debug agent-bridge --foreground
```

In PowerShell, set `$env:AGENT_BRIDGE_LOG = 'debug'` first.

## Reporting a problem

Open an [issue](https://github.com/OmegaMc1331/agent-bridge/issues/new/choose) with the version, the system, the steps and the relevant log lines. Remove anything private first, such as paths and project names. Report security problems privately, as [SECURITY.md](../SECURITY.md) explains.
