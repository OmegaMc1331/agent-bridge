# Upgrading from v0.4.0

Stop Agent Bridge (`agent-bridge stop`), run the installation command again (or replace the binary yourself), and start it. The first start of v0.5.0 upgrades the database in the data directory; there is nothing to run by hand. The installers only replace the binary: they never open, migrate or copy the database, and they never install an SDK, a hook, an agent or an adapter.

From older versions, the earlier upgrades run first, each with its own backup: schema 4 ([migration-v0.4.0.md](migration-v0.4.0.md)) from v0.3.x, schema 3 ([migration-v0.3.0.md](migration-v0.3.0.md)) from v0.2.x, schema 2 ([migration-v0.2.0.md](migration-v0.2.0.md)) from v0.1.0.

Stopping v0.4.0 stops its sessions, as every stop does. Their saved screens and run history are kept and they appear as exited after the upgrade. Nothing is relaunched automatically.

## What the upgrade does

1. **Backup.** Before changing anything, the daemon writes a complete copy of the database next to it, named `agent-bridge.db.schema-4.<time>.backup` (`<time>` is in milliseconds since 1970), with SQLite's `VACUUM INTO`. If the copy cannot be written, for example because the disk is full, the upgrade does not start and Agent Bridge reports the error.
2. **Migration 5**, in a single transaction:
   - adds `integration_tokens`: one row per [integration token](api-authentication.md) (public id, name, a SHA-256 digest of the secret, scopes, resources, creation, expiry, last use and revocation times). The secret itself is never stored;
   - adds `integrations`: one row per adapter or registered integration that you turned on, registered or turned off (its manifest for external ones, whether it is on, the permissions granted, the files Agent Bridge wrote for it, and the last error);
   - adds two columns to `agent_profiles`: `adapter` (empty for every existing profile) and `verified` (1, "reviewed", for every existing profile, since you created them yourself).
3. The schema version becomes 5.
4. At the first start, four notification rules about what agents report are created once, all turned off: "An agent asked for approval", "An agent is waiting for input", "An agent reported a failed turn" and "An agent reported a completed turn". Your own rules and the defaults of v0.4.0 are not changed.

Nothing existing is modified or removed: projects, repositories, working trees, Git operations, agent profiles with their environment variables, sessions with their launch configurations and saved screens, runs, the supervision journal, notifications and rules, the workspace, layouts, preferences and browser sign-ins stay as they were. If a step fails, the transaction is rolled back, the database stays at version 4, and Agent Bridge does not start and reports the error.

After the upgrade no token exists, every built-in adapter is off, and no profile uses an adapter. Nothing reports anything to Agent Bridge until you turn something on.

The upgrade is covered by:

- a Rust test (EXT-32) that upgrades `crates/bridge-storage/tests/fixtures/v0.4.0.db`, a database written by the published v0.4.0 binary (a project and its repository, two working trees, one of them created by a Git operation, two sessions with their saved screens and runs, one of which exited with code 3, six profiles, one with two environment variables, seven supervision events, two notifications, a custom notification rule and changed preferences), and checks that the backup is identical to the original, that every row of every v0.4.0 table is unchanged, that every profile is reviewed and has no adapter, and that no token or integration exists;
- the installer tests, which install the published v0.4.0 and v0.3.0, create a project, a profile, a session, a layout and preferences, update to v0.5.0 with the installer, and check that the installer left the data directory untouched, that everything is still there after the first start, that the backup was written, that no token exists, that every built-in adapter is off and that the profile is still reviewed.

The fixture was written by running the published v0.4.0 binary (downloaded from its release and checked against its `SHA256SUMS`) in an empty data folder and creating its contents through the v0.4.0 API with synthetic values only.

## Interface changes to expect

- **Settings → Integrations** lists the built-in adapters and the integrations you registered, with what each reports, receives, sends and changes, and turns them on and off. See [agent-integrations.md](agent-integrations.md).
- **Settings → API tokens** creates, lists and revokes integration tokens. See [api-authentication.md](api-authentication.md).
- **Settings → Agents** can import and export profiles ([profile-format.md](profile-format.md)) and choose an adapter for a profile. An imported profile is marked **Not reviewed** and cannot start a session until you review it.
- The supervision view has an **Agent (reported)** column: what the agent's adapter last said, which adapter said it and how long ago. It is empty when no adapter reports for the session.

## Command line changes

New commands, each with `--json` and the exit codes described in [integration-api.md](integration-api.md#command-line): `projects list`, `sessions list|show`, `worktrees list|status`, `events list|watch`, `notifications list`, `token create|list|revoke`, `integrations list|inspect|enable|disable|add|remove` and `profiles export|import`. `adapter hook` and `adapter notify` are run by agents, not by you. Existing commands are unchanged.

## API changes

The changes are additions; existing requests and responses keep their meaning, with one exception below.

- A new API for programs you run yourself, under `/api/integrations/v1`. See [integration-api.md](integration-api.md).
- New routes for the interface: `/api/v1/integration-tokens`, `/api/v1/integration-scopes`, `/api/v1/integrations`, `/api/v1/agents/{id}/export`, `/api/v1/agents/{id}/verify`, `/api/v1/agents/import/preview`, `/api/v1/agents/import` and `/api/v1/sessions/{id}/agent`.
- Agent profiles carry `adapter` and `verified`; supervision rows and sessions carry `agent_state` and `agent`; `GET /api/v1/status` carries `integrations` (versions, active adapter credentials, open subscriptions and the integrations turned on).
- The exception: creating a session with a profile that is not reviewed is refused with `409 profile_not_verified`. Only imported profiles start unreviewed.

## Going back to v0.4.0

v0.4.0 refuses to open a database with a newer schema: it does not start on an upgraded database and says `the database uses schema version 5, but this version of Agent Bridge supports up to 4`. It changes nothing in the database when it refuses. To go back:

1. Stop v0.5.0 (`agent-bridge stop`). Turn off the adapters you turned on first if you want Agent Bridge to remove the files it wrote for them; files left in `adapters/` are not used by v0.4.0.
2. In the data directory, move `agent-bridge.db`, `agent-bridge.db-wal` and `agent-bridge.db-shm` aside.
3. Copy `agent-bridge.db.schema-4.<time>.backup` to `agent-bridge.db`.
4. Install v0.4.0 with the installer's downgrade option, or put its binary back, and start it.

Everything changed after the upgrade (new projects, sessions, profiles, runs, events, tokens and integrations) is not in the backup. Tokens disappear with it: programs using them get `401`. Agent Bridge never restores a backup by itself and never deletes one; remove old backups yourself once you no longer need them.

The data directory is `%LOCALAPPDATA%\AgentBridge` on Windows, `~/.local/share/agent-bridge` on Linux and `~/Library/Application Support/AgentBridge` on macOS, or `AGENT_BRIDGE_HOME` if it is set.
