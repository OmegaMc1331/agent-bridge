# Upgrading from v0.1.0

Replace the binary and start Agent Bridge as usual. The first start of v0.2.0 upgrades the database in the data directory; there is nothing to run by hand.

Stopping v0.1.0 stops its sessions, as every stop does. Their saved screens are kept, and they appear as exited after the upgrade; start them again when you want. Nothing is relaunched automatically.

## What the upgrade does

1. **Backup.** Before changing anything, the daemon writes a complete copy of the database next to it, named `agent-bridge.db.schema-1.<time>.backup` (`<time>` is in milliseconds since 1970). It is a normal SQLite database made with `VACUUM INTO`. If the copy cannot be written, for example because the disk is full, the upgrade does not start and Agent Bridge reports the error.
2. **Migration 2**, in a single transaction:
   - projects get a position and a favorite flag, sessions a position. The initial order is the order v0.1.0 showed: projects by name, ignoring case; sessions by creation time;
   - the workspace gets a revision number, used to detect changes made from two windows;
   - new tables hold the preferences and the saved layouts;
   - the v0.1.0 workspace is converted:
     - each pane of the Single, Split or Quad layout becomes a group, and the session it showed becomes that group's only tab;
     - pane sizes, the maximized pane, the selected project and the collapsed projects are kept;
   - the terminal preferences move out of the workspace into their own table: font size, line height, cursor style and blinking, scrollback, and the stop confirmation. A scrollback value that is not one of the new choices is rounded up to the next one (2,000, 5,000, 10,000 or 25,000 lines);
   - the original v0.1.0 workspace document is kept unchanged in the `metadata` table under the key `workspace_v1`.
3. The schema version becomes 2.

Projects, agent profiles (including their environment variables), sessions with their launch configurations and saved screens, and browser sign-ins are not modified or removed. If any step fails, the transaction is rolled back, the database stays at version 1, and Agent Bridge does not start and reports the error.

The upgrade is covered by a Rust test that opens a database written by v0.1.0 (`crates/bridge-storage/tests/fixtures/v0.1.0.db`) and by an end-to-end test that starts the v0.2.0 binary on a copy of it and checks, in the interface and through the API, that every project, agent profile, session and preference is still there and that the backup was written.

## Interface changes to expect

- The Single, Split and Quad buttons still exist; they now rearrange tabs instead of panes. See [workspace.md](workspace.md).
- Closing a pane is now closing a tab or a group. As before, it never stops the session.
- The terminal history setting now also controls what the daemon keeps. v0.1.0 kept 2,000 lines in the daemon whatever the setting said, so up to 3,000 lines seen live could be missing after a reload. See [terminal-preferences.md](terminal-preferences.md#scrollback).
- New shortcuts use `Ctrl+Alt` combinations; see [keyboard-shortcuts.md](keyboard-shortcuts.md).

## API changes

For scripts that use the REST API (see [terminal-protocol.md](terminal-protocol.md#rest-api)):

- `GET /api/v1/workspace` returns the new layout tree and a `revision`. `PUT` must send the revision it is based on and gets `409 Conflict` if the workspace changed in between. Terminal preferences are no longer part of the workspace.
- Profile and session responses no longer include environment variable values. `env` maps each name to `null`. `GET /api/v1/agents/{id}/environment` returns the values. When creating or replacing a profile, a `null` value keeps the stored value of that variable.
- New: `GET`/`PATCH /api/v1/preferences`; `/api/v1/layouts`; `PUT /api/v1/projects/order` and `/api/v1/projects/{id}/sessions/order`; `PATCH /api/v1/projects/{id}` also takes `favorite`; `POST /api/v1/sessions/{id}/seen`; `GET /api/v1/sessions/{id}/export`; sessions have an `unread` flag.

## Going back to v0.1.0

v0.1.0 refuses to open a database with a newer schema, so it does not start on an upgraded database. To go back:

1. Stop v0.2.0 (`agent-bridge stop`).
2. In the data directory, move `agent-bridge.db`, `agent-bridge.db-wal` and `agent-bridge.db-shm` aside.
3. Copy `agent-bridge.db.schema-1.<time>.backup` to `agent-bridge.db`.
4. Start v0.1.0.

Everything changed after the upgrade (new projects, sessions, profiles, layouts and settings) is not in the backup. Agent Bridge never restores a backup by itself, and it never deletes one; remove old backups yourself once you no longer need them.

The data directory is `%LOCALAPPDATA%\AgentBridge` on Windows, `~/.local/share/agent-bridge` on Linux and `~/Library/Application Support/AgentBridge` on macOS, or `AGENT_BRIDGE_HOME` if it is set.
