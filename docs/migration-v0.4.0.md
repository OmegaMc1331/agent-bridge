# Upgrading from v0.3.0

Stop Agent Bridge (`agent-bridge stop`), run the installation command again (or replace the binary yourself), and start it. The first start of v0.4.0 upgrades the database in the data directory; there is nothing to run by hand. The installers only replace the binary: they never open, migrate or copy the database.

From v0.2.x, the upgrade to schema 3 described in [migration-v0.3.0.md](migration-v0.3.0.md) runs first, with its own backup, then the one below. From v0.1.0, the upgrade to schema 2 ([migration-v0.2.0.md](migration-v0.2.0.md)) runs before both.

Stopping v0.3.0 stops its sessions, as every stop does. Their saved screens are kept and they appear as exited after the upgrade; start them again when you want. Nothing is relaunched automatically.

## What the upgrade does

1. **Backup.** Before changing anything, the daemon writes a complete copy of the database next to it, named `agent-bridge.db.schema-3.<time>.backup` (`<time>` is in milliseconds since 1970), with SQLite's `VACUUM INTO`. If the copy cannot be written, for example because the disk is full, the upgrade does not start and Agent Bridge reports the error.
2. **Migration 4**, in a single transaction, adds four tables:
   - `session_executions`: one row per run of a session (number, profile and program names, working tree and branch, process id, state, why it stopped, exit code or signal, start and end times);
   - `supervision_events`: the [event journal](supervision-events.md);
   - `notifications` and `notification_rules`: see [notifications.md](notifications.md).
3. The schema version becomes 4.
4. At the first start, the default notification rules are created once. Supervision settings that are not in the stored preferences take their defaults (silence threshold 5 minutes, CPU and memory measured, desktop notifications off, history kept 30 days).

Nothing existing is modified or removed: projects, repositories, working trees, Git operations, agent profiles with their environment variables, sessions with their launch configurations and saved screens, the workspace, saved layouts, preferences and browser sign-ins stay as they were. If a step fails, the transaction is rolled back, the database stays at version 3, and Agent Bridge does not start and reports the error.

Runs are recorded from the first start of v0.4.0. Sessions that ran under v0.3.0 have no recorded runs: their details say "No run recorded" until they are started again. No run or exit code is made up for them.

The new tables do not reference sessions, projects or working trees with foreign keys, on purpose: the history of a session that you delete, or of a working tree that you remove, keeps its names and ids.

The upgrade is covered by:

- a Rust test (SUP-24) that upgrades `crates/bridge-storage/tests/fixtures/v0.3.0.db`, a database written by the published v0.3.0 binary (two projects and repositories, three working trees, three sessions of which one exited with code 3, six profiles, a Git operation, saved screens and changed preferences), and checks the backup is identical to the original and that every row of every v0.3.0 table is unchanged;
- the installer tests, which install the published v0.3.0 and v0.2.3, create a project, a profile, a session, a layout and preferences, update to v0.4.0 with the installer, and check that the installer left the data directory untouched, that everything is still there after the first start, and that the backup was written.

## Interface changes to expect

- The toolbar has a view switch: **Terminals** (as before), **Supervision** and **Activity**. The terminals stay connected while another view is shown. See [supervision.md](supervision.md).
- A bell in the toolbar opens the notification center. Desktop notifications are off until you turn them on.
- **Settings → Supervision** holds the silence threshold, resource measurement, retention and notification rules.
- New commands in the palette: show supervision (`Ctrl+Alt+O`), show activity (`Ctrl+Alt+Y`), show session details, show execution history, filter sessions, refresh resource metrics, show notifications, mark all notifications read, export activity, open notification settings. See [keyboard-shortcuts.md](keyboard-shortcuts.md).
- The faint text colour is slightly lighter, so secondary text reaches a contrast of 4.5:1 on every background of the interface.

## API changes

The changes are additions; existing requests and responses keep their meaning.

- `GET /api/v1/preferences` includes `supervision`; `PATCH` accepts it.
- New routes under `/api/v1/supervision`, `/api/v1/notifications` and `/api/v1/notification-rules`, and new messages on `/ws/v1/events` (`supervision_event`, `notification_created`, `notifications_changed`, `notification_rules_changed`). See [supervision.md](supervision.md#api).

## Going back to v0.3.0

v0.3.0 refuses to open a database with a newer schema: it does not start on an upgraded database and says `the database uses schema version 4, but this version of Agent Bridge supports up to 3`. It changes nothing in the database when it refuses. To go back:

1. Stop v0.4.0 (`agent-bridge stop`).
2. In the data directory, move `agent-bridge.db`, `agent-bridge.db-wal` and `agent-bridge.db-shm` aside.
3. Copy `agent-bridge.db.schema-3.<time>.backup` to `agent-bridge.db`.
4. Install v0.3.0 with the installer's downgrade option, or put its binary back, and start it.

Everything changed after the upgrade (new projects, sessions, profiles, layouts, settings, and all supervision history) is not in the backup. Agent Bridge never restores a backup by itself and never deletes one; remove old backups yourself once you no longer need them.

The data directory is `%LOCALAPPDATA%\AgentBridge` on Windows, `~/.local/share/agent-bridge` on Linux and `~/Library/Application Support/AgentBridge` on macOS, or `AGENT_BRIDGE_HOME` if it is set.
