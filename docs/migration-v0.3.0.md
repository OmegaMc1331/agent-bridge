# Upgrading from v0.2.x

Stop Agent Bridge (`agent-bridge stop`), then run the installation command again or replace the binary yourself, and start it. The first start of v0.3.0 upgrades the database in the data directory; there is nothing to run by hand. The installers only replace the binary: they never open, migrate or copy the database.

This applies to v0.2.0, v0.2.1, v0.2.2 and v0.2.3, which all use schema version 2. From v0.1.0, the upgrade to schema 2 described in [migration-v0.2.0.md](migration-v0.2.0.md) runs first, with its own backup.

Stopping v0.2.x stops its sessions, as every stop does. Their saved screens are kept and they appear as exited after the upgrade; start them again when you want. Nothing is relaunched automatically.

## What the upgrade does

1. **Backup.** Before changing anything, the daemon writes a complete copy of the database next to it, named `agent-bridge.db.schema-2.<time>.backup` (`<time>` is in milliseconds since 1970), with SQLite's `VACUUM INTO`. If the copy cannot be written, for example because the disk is full, the upgrade does not start and Agent Bridge reports the error.
2. **Migration 3**, in a single transaction:
   - new tables for repositories, working trees and Git operations;
   - projects get an optional `repository_id`, sessions an optional `repository_id` and `worktree_id`, all empty at first.
3. The schema version becomes 3.

Nothing existing is modified or removed by the migration: projects, agent profiles with their environment variables, sessions with their launch configurations, folders and saved screens, the workspace, saved layouts, preferences and browser sign-ins stay as they were. If a step fails, the transaction is rolled back, the database stays at version 2, and Agent Bridge does not start and reports the error.

## Linking projects and sessions to Git

Once the daemon is running, and every time it starts, it links each project to its repository, in the background:

- the project's folder is located with Git; its repository (identified by its common `.git` directory) is recorded, and the working tree at the project's folder is tracked as the project's **home working tree**, with the origin *imported*: Agent Bridge did not create it and will never remove it;
- sessions of that project whose folder is the project folder, and that are not linked yet, are linked to that repository and working tree. Their folder, command, name, order and saved screen do not change.

A project that cannot be linked (its folder is gone, it is not a Git repository, Git refuses it as unsafe, or Git is missing or older than 2.36) stays as it was and works as in v0.2.x; the reason is logged, and linking is tried again at the next start or when the project is opened. No working tree is created, removed, moved, pruned or repaired during the upgrade, and no Git command that changes anything runs.

The upgrade is covered by:

- a Rust test that writes a database as v0.2.3 does, upgrades it and checks the backup and every project, profile, session and setting;
- a daemon test (G-19) that starts on a v0.2.3 database and checks that projects and sessions are linked to their working tree without any other change;
- the installer tests, which install the published v0.2.3 and v0.2.2, create a project, a profile, a session, a layout and preferences, update to v0.3.0 with the installer, and check that the installer left the data directory untouched, that everything is still there after the first start, that the backup was written, and that the project and session are linked to the home working tree.

## Interface changes to expect

- Projects with more than one working tree show their sessions grouped by working tree in the sidebar. A project with one working tree looks as before.
- **New session** asks in which working tree to start when the project has several.
- A Git panel (`Ctrl+Alt+G`, or the branch button in the top bar) shows changes, branches, history and working trees. See [git-integration.md](git-integration.md).
- The Git commands are in the command palette; see [keyboard-shortcuts.md](keyboard-shortcuts.md).

## API changes

The changes are additions; existing requests and responses keep their meaning.

- Session views include `repository_id` and `worktree_id` (both may be `null`). `POST /api/v1/sessions` accepts `worktree_id`; `POST /api/v1/sessions/{id}/restart` accepts `?worktree_id=`.
- `GET /api/v1/status` includes `git.worktrees`, `git.minimum_for_worktrees` and `git.processes`; `agent-bridge status` says when Git is too old for working trees.
- New routes for working trees, status, diffs, history, branches, commits, comparisons and operations, and new events on `/ws/v1/events`: see [git-operations.md](git-operations.md#api).

## Going back to v0.2.x

v0.2.x refuses to open a database with a newer schema: it does not start on an upgraded database and says `the database uses schema version 3, but this version of Agent Bridge supports up to 2`. It changes nothing in the database when it refuses. To go back:

1. Stop v0.3.0 (`agent-bridge stop`).
2. In the data directory, move `agent-bridge.db`, `agent-bridge.db-wal` and `agent-bridge.db-shm` aside.
3. Copy `agent-bridge.db.schema-2.<time>.backup` to `agent-bridge.db`.
4. Install the older version with the installer's downgrade option, or put its binary back, and start it.

Everything changed after the upgrade (new projects, sessions, profiles, layouts and settings) is not in the backup. Working trees created with v0.3.0 stay on disk and in Git; v0.2.x does not know about them, and you can keep using them with Git, or remove them with `git worktree remove` once you no longer need them. Agent Bridge never restores a backup by itself and never deletes one; remove old backups yourself once you no longer need them.

The data directory is `%LOCALAPPDATA%\AgentBridge` on Windows, `~/.local/share/agent-bridge` on Linux and `~/Library/Application Support/AgentBridge` on macOS, or `AGENT_BRIDGE_HOME` if it is set.
