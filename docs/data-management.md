# Data management

Everything Agent Bridge keeps is on your computer, in its data folder, in your projects' repositories when you create working trees, and in your browser. This page lists each, how long it stays, what deleting it removes, what can remain afterwards, and how to clean up. Agent Bridge sends none of it anywhere.

- [The data folder](#the-data-folder)
- [What deleting removes](#what-deleting-removes)
- [What can remain after a deletion](#what-can-remain-after-a-deletion)
- [Compacting the database](#compacting-the-database)
- [Database backups](#database-backups)
- [Removing everything](#removing-everything)
- [Why `secure_delete` is not used](#why-secure_delete-is-not-used)

## The data folder

| Windows | Linux | macOS |
|---|---|---|
| `%LOCALAPPDATA%\AgentBridge` | `$XDG_DATA_HOME/agent-bridge`, by default `~/.local/share/agent-bridge` | `~/Library/Application Support/AgentBridge` |

`AGENT_BRIDGE_HOME` replaces it when set. `agent-bridge data info` prints the folder and what it holds (`--json` for a script); it only reads.

| What | Where | Holds | Kept | Removed by |
|---|---|---|---|---|
| Database | `agent-bridge.db`, with `agent-bridge.db-wal` and `agent-bridge.db-shm` while Agent Bridge runs | Projects (names, folders), agent profiles (command, arguments, environment variables in plain text), sessions and their saved screens (the terminal's scrollback and both screens, as last saved), the workspace and saved layouts, preferences, tracked working trees, supervision events, notifications and rules, executions, integrations, and integration tokens as SHA-256 digests | Until you delete them; supervision events and notifications for the retention you choose (7, 14, 30 or 90 days; 30 by default) and at most 50,000 events, 5,000 notifications and 10,000 finished executions | Deleting each in the interface or the API; retention, every 5 minutes |
| Database backups | `agent-bridge.db.schema-<version>.<time>.backup` | A full copy of the database, made before an upgrade changed its format | Until you delete them | `agent-bridge data remove-backup <name>` |
| Logs | `logs/daemon.<date>.log` | What the daemon did: starts and stops, sessions started and ended (identifiers, exit codes), the folders of working trees it created or removed, errors. Never typed input, terminal output, tokens or environment values (tested by `logs_and_stored_state_never_hold_terminal_traffic_or_secrets`) | One file per day, the last 7 | Rotation |
| Revocations not yet in the database | `revocations.pending` | One line per revoked token whose revocation the database has not recorded yet: the token's identifier and the time, never a secret | Emptied as soon as the database has them all, usually within milliseconds; applied and emptied at the next start otherwise | Do not delete it while it holds lines: the revocations it holds would be lost if the database never received them |
| Running daemon | `daemon.json`, `daemon.lock` | Process, port, version and the command-line token of the running daemon, readable only by you | While it runs | Stopping Agent Bridge removes `daemon.json` |
| Adapter files | `adapters/<id>/` | The files an adapter you turned on gives its agent (Claude Code `settings.json`, the OpenCode plugin). OpenCode itself installs about 62 MB of packages there the first time it starts | While the adapter is on | Turning the adapter off removes the files Agent Bridge wrote, and only those. What OpenCode installed stays: delete the folder yourself once the adapter is off |
| Installed binary (Windows) | `bin\agent-bridge.exe` | The program | Until you uninstall | The uninstaller |

Outside the data folder:

- **Working trees** Agent Bridge creates are in the folder you pick, by default next to the repository (`<repository>.worktrees/<name>`). They are yours: deleting a session or a project never removes them; **Remove** in the Worktrees tab does, after its checks ([worktrees](worktrees.md)).
- **Your browser** keeps the sign-in of this workspace (a browser session that expires after 30 days, or when you sign out) and the Git panel's layout, in its local storage for `localhost`.
- **Agents** keep their own data (conversations, credentials, settings) where they always do. Agent Bridge neither reads nor deletes it.

## What deleting removes

Deleting something in Agent Bridge removes it from Agent Bridge at once: it is no longer shown, returned by the API or exported.

| You delete | Removed | Not removed |
|---|---|---|
| A session (stopped) | The session, its saved screen, its supervision state | Its events, notifications and executions until retention removes them; its working tree; the agent's own data |
| A project | The project, its sessions and their saved screens, its tracked working trees' records | The repository and the working trees on disk |
| A profile | The profile | Sessions already started with it keep their copy of its command |
| An integration token | The token; every request and event stream using it ends | Events it read, which stay in the journal until retention |
| An adapter (turned off) | The files Agent Bridge wrote in `adapters/<id>/`; the credentials of running sessions | Files changed since Agent Bridge wrote them (it reports them); files the agent added there |

## What can remain after a deletion

Deleting a row tells SQLite the space is free; it does not write over the bytes. Until SQLite reuses that space, a copy of what was deleted (for example the text of a deleted session's screen, or of an older version of a screen that was saved again) can remain in:

- unused pages of `agent-bridge.db`, and in the free space of pages still in use;
- `agent-bridge.db-wal`, the write-ahead log, which keeps recent versions of pages until SQLite writes over them;
- the database backups, which are full copies made at the time;
- copies made by other programs: your own backups, file history, cloud sync, snapshots of the disk;
- the disk itself: SSDs and some file systems keep old blocks after a file is rewritten or deleted, beyond the reach of any program.

Anyone who can read your data folder can find such text, as they could read the live data. `rc20_compacting_removes_what_was_deleted_and_keeps_everything_else` shows it: the line of a deleted session's screen is still in the database file after the deletion, and in no file of the data folder after compacting.

## Compacting the database

```sh
agent-bridge stop
agent-bridge data compact
```

`agent-bridge data compact` copies the live data into a new database file (SQLite's `VACUUM`) and empties the write-ahead log, so neither holds what was deleted any more. It asks for confirmation; `--yes` skips the question, and without a terminal to ask in it refuses. It:

- runs only while Agent Bridge is stopped, and keeps Agent Bridge from starting until it is done;
- checks the database first (`PRAGMA quick_check`) and does nothing if SQLite reports damage, then checks it again afterwards;
- does not touch backups, logs, adapter files, repositories, working trees or agents' configuration;
- needs free disk space about the size of the database while it runs;
- is safe to interrupt: SQLite commits the new file atomically, so if it is killed, or the computer stops, the database is as it was before. `rc21_a_compaction_killed_at_any_moment_leaves_the_database_whole` kills it nine times at different moments on a 30 MB database and checks each time that SQLite finds the file intact and every row is unchanged, and that no file is left behind.

It does not reach the backups, copies made by other programs, or what the disk keeps.

## Database backups

Before an upgrade changes the database's format, Agent Bridge copies it to `agent-bridge.db.schema-<version>.<time>.backup` ([migration](migration-v0.5.0.md)). The copy is never deleted automatically: it is how you go back to the previous version. Each one holds everything the database held then, including what was deleted since.

`agent-bridge data info` lists them with their size and format version. Once you no longer need one:

```sh
agent-bridge data remove-backup agent-bridge.db.schema-4.1765000000000.backup
```

It deletes that file only, after confirmation, and refuses any name that is not a backup of this data folder, as listed.

## Removing everything

Stop Agent Bridge, uninstall it ([installation](installation.md#uninstalling)), and delete the data folder. Then, if you want: the working trees you created and no longer need (with Git: `git worktree remove`), and in your browser the site data of `localhost` for the port Agent Bridge used. Your repositories and your agents' own data are never inside the data folder.

## Why `secure_delete` is not used

SQLite's `secure_delete` writes zeros over deleted content. Measured on SQLite 3.50.4, saving changing 200 KB screens in WAL mode:

| `secure_delete` | Deleted screen still in the database file after a checkpoint | Median time per screen save |
|---|---|---|
| `OFF` (Agent Bridge) | yes, until compacted | 1.97 ms |
| `FAST` | yes (large screens are stored on overflow pages, which `FAST` does not clear) | 1.90 ms |
| `ON` | no | 3.34 ms |

`ON` would remove a deleted screen from the database file at the next checkpoint, at the cost of about 70% more time and more writes for each screen save (one every 15 seconds per session whose screen changed). It would still leave older versions in the write-ahead log until written over, in the backups, in other programs' copies and on the disk. Agent Bridge keeps `OFF` and offers compaction, which you run when you decide, removes both the file's and the log's copies, and costs nothing the rest of the time. The scripts and their output are in [measurements/v1.0.0-rc.1/sqlite-deletion](measurements/v1.0.0-rc.1/sqlite-deletion/).
