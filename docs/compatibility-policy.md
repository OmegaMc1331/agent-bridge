# Compatibility policy

What may change from one version of Agent Bridge to the next. It applies to the contracts marked stable or experimental in [public contracts](public-contracts.md); internal parts may change in any version.

## Versions

- The product follows [Semantic Versioning](https://semver.org/) from 1.0.0: `MAJOR.MINOR.PATCH`.
  - A patch version fixes problems. It adds no feature, removes nothing and never changes the database schema.
  - A minor version may add features, routes, fields, event kinds, commands and options. It removes nothing stable.
  - A major version may remove or change stable contracts. Each removal is listed in the changelog and, when possible, announced in an earlier minor version.
- A release candidate (`1.0.0-rc.2`) is a pre-release. Its stable contracts are those the release is meant to have; the release changes them only to fix a problem found while the candidate is qualified, and the change is named in the changelog. 1.0.0 changed none of the contracts of 1.0.0-rc.4. Installers never install a pre-release unless asked for it by name ([installation](installation.md)).
- The integration API, the adapter protocol, the profile format and the integration manifest have versions of their own, separate from the product version. 1.0.0 and 1.0.1 speak integration API 1.1 and adapter protocol 1.0, as v0.5.1 and the 1.0.0 release candidates did.

## Integration API and adapter protocol

- A minor version of the API (1.0 to 1.1) only adds: routes, optional parameters, fields, event kinds, values in fields documented as open. Clients must ignore fields they do not know.
- A major version (2.0) would have a new base path, `/api/integrations/v2`, and the previous major version would keep answering beside it for at least one minor release of the product.
- Within a major version, every minor version stays available: a client asks for one with `Agent-Bridge-API-Version`. A restriction can be added to an older minor version only to close a security problem. This was done once: since v0.5.1, tokens limited to some resources must ask for 1.1 for events, notifications and streams (`400 api_version_required` otherwise), because 1.0 cursors would have told them about other projects.
- The adapter protocol follows the same rules. An adapter written for 1.0 keeps working with every 1.x.
- Error codes are stable: a code is not reused for another meaning, and the HTTP status of a code does not change within a major version.

## SDKs

- The SDK version follows the product version. An SDK speaks one major version of the API and works with any Agent Bridge that speaks it: `check_compatible` / `checkCompatible` refuses only a different major version.
- New SDK versions add methods and fields; they do not remove or rename public items within a major version.
- Newer SDKs work with older Agent Bridge of the same API major, as long as they call routes the older one has. The [SDK matrix](public-contracts.md#sdk-compatibility) is measured for each release and release candidate.

## Command line

- Commands and options are not removed or renamed within a major version. A command or option to be removed first prints a warning for at least one minor version.
- `--json` output keeps its fields; new fields may be added.
- Exit codes keep their meaning.
- Text written for people may change in any version.

## Profiles and manifests

- An exported profile carries `format_version`; a manifest carries `manifest_version`. A new major format gets a new number, and Agent Bridge keeps importing the previous one for at least the next major version of the product.
- A file of a newer format than this Agent Bridge knows is refused with a clear message, never half-read.

## Data

- Upgrading migrates the database by itself and first copies the old file to `agent-bridge.db.schema-<version>.<time>.backup` in the data folder. A migration that fails leaves the database as it was (tested from the databases of v0.1.0 and v0.2.3).
- An older Agent Bridge refuses to open a database written with a newer schema, with a message naming both versions; nothing is changed (`reopening_keeps_data_and_newer_schemas_are_refused`).
- 1.0.0-rc.1 and 1.0.0-rc.2 keep schema 5, the schema of v0.5.0 and v0.5.1: going back to v0.5.1 after using a candidate needs no restore (RC-38, [data management](data-management.md)).
- 1.0.0-rc.4 and 1.0.0 keep schema 5 too, and add `revocations.pending` to the data folder: revocations the database has not recorded yet ([data management](data-management.md)). Earlier versions do not read that file, so a revocation still in it would be forgotten. Before going back to an earlier version, stop Agent Bridge and check that `revocations.pending` is absent or empty. If it is not, start Agent Bridge again while no other program holds its database, and stop it once more: the revocations are then in the database, which every version reads.
- 1.0.1 keeps schema 5 and adds one preference, `terminal.ctrl_v`. Earlier versions ignore stored preferences that hold a field they do not know and use the defaults, so it is stored only when it is not the default ([terminal preferences](terminal-preferences.md#where-preferences-are-stored)).
- A built-in agent profile added by a later version reaches an existing installation once and is never recreated after you delete it; a profile of yours with its id or program is kept instead ([agent profiles](agent-profiles.md#built-in-profiles-added-by-a-later-version)).

## Platforms

Supported systems, browsers and Git versions are listed in [platform support](platform-support.md). Dropping a system is a change of a minor version at least, and is announced in the changelog of the version before.

## What may still change

- Security fixes take priority over compatibility. A fix that has to restrict a contract is made in the smallest way that closes the problem and is named in the changelog and in [SECURITY.md](../SECURITY.md).
- Experimental contracts (the Codex CLI and OpenCode adapters, `AGENT_BRIDGE_LOG` targets) may change in a minor version. v1.0.0-rc.3 changed what the two experimental adapters report, so that neither says a turn completed or failed when the agent did not say so ([agent integrations](agent-integrations.md)); the adapter protocol, its event types and version 1.0 did not change.
