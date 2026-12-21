# Data management

Everything Agent Bridge keeps stays on your computer. This page says where it is, what deleting removes, and how to clean up.

- [The data folder](#the-data-folder)
- [What deleting removes](#what-deleting-removes)
- [What can remain after a deletion](#what-can-remain-after-a-deletion)
- [Compacting the database](#compacting-the-database)
- [Database backups](#database-backups)
- [Removing everything](#removing-everything)

## The data folder

| Windows | Linux | macOS |
|---|---|---|
| `%LOCALAPPDATA%\AgentBridge` | `$XDG_DATA_HOME/agent-bridge`, by default `~/.local/share/agent-bridge` | `~/Library/Application Support/AgentBridge` |

`AGENT_BRIDGE_HOME` names another folder. `agent-bridge data info` shows the folder and what it holds, without changing anything.

| What | Where | Holds | Kept |
|---|---|---|---|
| Database | `agent-bridge.db`, `-wal`, `-shm` | Projects, profiles (**environment variables in plain text**), sessions and their saved screens, the workspace, preferences, events, notifications, runs, and tokens as SHA-256 digests | Until you delete them. Events, notifications and runs: 30 days by default, at most 50,000, 5,000 and 10,000 |
| Database backups | `agent-bridge.db.schema-<version>.<time>.backup` | A full copy, made before an upgrade changed the format | Until you delete them |
| Logs | `logs/daemon.<date>.log` | Starts, stops, identifiers, folders and errors. Never typed input, terminal output, tokens or variable values | The last 7 days |
| Pending revocations | `revocations.pending` | Revoked tokens that the database has not recorded yet; no secret | Until the database has them. **Do not delete it while it holds lines:** those tokens could work again |
| Running daemon | `daemon.json`, `daemon.lock` | Its process, port and command-line token, readable only by you | While it runs |
| Adapter files | `adapters/<id>/` | What an [adapter](agent-integrations.md) gives its agent. OpenCode installs about 62 MB of packages there | While the adapter is on; delete OpenCode's packages yourself |
| Program (Windows) | `bin\agent-bridge.exe` | The program | Until you uninstall |

Outside this folder:

- **Working trees** go next to the repository, or where you chose. Deleting a session or a project never removes them ([remove one](git-integration.md#remove-one)).
- **Your browser** keeps the sign-in, which ends after 30 days without use, and the layout of the Git panel.
- **Agents** keep their own data where they always do. Agent Bridge neither reads nor deletes it.

## What deleting removes

| You delete | Removed | Kept |
|---|---|---|
| A session | The session and its saved screen | Its events, notifications and runs, for the time above; its working tree; the agent's own data |
| A project | The project, its sessions and their screens | The repository and the working trees on disk |
| A profile | The profile | Sessions created with it keep their copy |
| An integration token | The token; the requests and streams that use it end | The events it read |
| An adapter (turned off) | The files Agent Bridge wrote, and the credentials of running sessions | Files changed since, or added by the agent |

## What can remain after a deletion

SQLite marks the space of a deleted row as free without erasing it. Until that space is reused, deleted text, such as the screen of a deleted session, can remain in the database file, in its `-wal` log, and in the backups. Copies made by your own backup or sync tools, and by the disk itself, are out of reach of Agent Bridge.

Someone who can read your data folder could find such text, as they could read the live data. To remove it, compact the database and delete the backups you no longer need.

## Compacting the database

```sh
agent-bridge stop
agent-bridge data compact
```

This rewrites the database without the deleted data and empties its log. It asks first, unless you add `--yes`. It checks the database before and after, and does nothing if it is damaged. It needs free disk space of about the size of the database, and an interruption leaves the database as it was. It does not touch the backups.

## Database backups

Before an upgrade changes the format of the database, Agent Bridge copies it. The copy is how you [go back](installation.md#going-back-to-an-earlier-version), so it is never deleted automatically. It holds everything the database held then, including what you deleted since.

`agent-bridge data info` lists the backups. To delete one:

```sh
agent-bridge data remove-backup agent-bridge.db.schema-4.1765000000000.backup
```

## Removing everything

1. Stop and [uninstall](installation.md#uninstalling) Agent Bridge.
2. Delete the data folder.
3. If you want, remove the working trees you no longer need with `git worktree remove`, and the site data of `localhost` in your browser.

Your repositories and your agents' own data are never inside the data folder.

## Why `secure_delete` is not used

SQLite's `secure_delete` writes zeros over deleted content. Measured on SQLite 3.50.4, saving changing 200 KB screens in WAL mode:

| `secure_delete` | Deleted screen still in the database file after a checkpoint | Median time per screen save |
|---|---|---|
| `OFF` (Agent Bridge) | yes, until compacted | 1.97 ms |
| `FAST` | yes (large screens are stored on overflow pages, which `FAST` does not clear) | 1.90 ms |
| `ON` | no | 3.34 ms |

`ON` would remove a deleted screen from the database file at the next checkpoint, at the cost of about 70% more time and more writes for each screen save (one every 15 seconds per session whose screen changed). It would still leave older versions in the write-ahead log until written over, in the backups, in other programs' copies and on the disk. Agent Bridge keeps `OFF` and offers compaction, which you run when you decide, removes both the file's and the log's copies, and costs nothing the rest of the time. The scripts and their output are in [measurements/v1.0.0-rc.1/sqlite-deletion](measurements/v1.0.0-rc.1/sqlite-deletion/).
