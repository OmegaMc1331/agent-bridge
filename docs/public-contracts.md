# Public contracts

What other programs and people may rely on in Agent Bridge, and how firmly. The [compatibility policy](compatibility-policy.md) says what may change between versions for each level.

- **Stable**: kept as documented within a major version. Only additions in minor versions.
- **Experimental**: documented and tested, but may change in a minor version. The change is named in the changelog.
- **Internal**: used by Agent Bridge itself. It may change in any version without notice. Do not build on it.

The product version (`agent-bridge --version`, `product_version`) is separate from the version of each contract below. 1.0.0-rc.1 speaks integration API 1.1 and adapter protocol 1.0, as v0.5.1 did.

## Inventory

| Contract | Where it is described | Version | Level | Checked by |
|---|---|---|---|---|
| Integration API: routes, parameters, response fields and types | [integration-api.md](integration-api.md), [`api/openapi.yaml`](../api/openapi.yaml) | 1.1 (1.0 still answered) | Stable | `openapi_the_file_describes_the_integration_api_as_it_answers` compares every route and real responses with the OpenAPI document |
| Error codes and HTTP statuses of the integration API | [integration-api.md](integration-api.md#errors) | 1.1 | Stable | The OpenAPI test; EXT-01, EXT-05, EXT-11 |
| Scopes and resource limits of tokens | [api-permissions.md](api-permissions.md) | 1.1 | Stable | EXT-05, EXT-06, HARD-20 to HARD-23 |
| Cursors and pages (`before_id`, `after_id`, `limit` up to 500, `more`) | [integration-api.md](integration-api.md#events) | 1.1 | Stable | The OpenAPI test; EXT-11, HARD-20, HARD-21 |
| Event stream (server-sent events): `ready`, `Last-Event-ID`, `resync_required`, at-least-once delivery | [integration-api.md](integration-api.md#following-events), [event-stream-security.md](event-stream-security.md) | 1.1 | Stable | EXT-08, EXT-10, HARD-08 to HARD-15; S-14 and S-15 |
| Revocation and expiry of tokens | [api-authentication.md](api-authentication.md) | 1.1 | Stable | EXT-02, HARD-08 to HARD-13; RC-35 |
| Event kinds and fields of supervision events | [supervision-events.md](supervision-events.md) | 1.1 | Stable; new kinds may be added | SUP tests |
| Retention of events and notifications | [supervision.md](supervision.md) | — | Stable behaviour, configurable | SUP-17 |
| Adapter protocol: credential, `POST /agent-events`, event types, answers | [adapter-protocol.md](adapter-protocol.md) | 1.0 | Stable | EXT-18; RC-23 |
| Adapter environment variables (`AGENT_BRIDGE_URL`, `AGENT_BRIDGE_ADAPTER`, `AGENT_BRIDGE_ADAPTER_TOKEN`, `AGENT_BRIDGE_SESSION_ID`, `AGENT_BRIDGE_EXECUTION_ID`) | [adapter-protocol.md](adapter-protocol.md#how-an-adapter-gets-its-credential) | 1.0 | Stable | EXT-18, EXT-26 |
| `agent-bridge adapter hook <adapter>`, `agent-bridge adapter notify <adapter>` | [agent-integrations.md](agent-integrations.md) | 1.0 | Stable: always exit with 0 and print nothing | EXT-25 |
| Built-in adapters (Claude Code, Codex CLI, OpenCode) and what each reports | [agent-integrations.md](agent-integrations.md) | — | Claude Code: stable; Codex CLI and OpenCode: experimental. In v1.0.0-rc.3, within the protocol's types: Codex's end of turn is `input_requested` (`prompt`), no longer `turn_completed`; an OpenCode answer stopped by the user is `turn_interrupted`, no longer `turn_failed` | EXT-26; RC-23; RC3-09, RC3-10; the real Claude Code runs |
| Integration manifest | [developing-an-adapter.md](developing-an-adapter.md) | `manifest_version` 1 | Stable | EXT-26; `a_manifest_describes_and_cannot_ask_for_more` |
| Portable agent profile | [profile-format.md](profile-format.md) | `format_version` 1 | Stable | EXT-30, HARD-16 to HARD-19 |
| Command line: commands and options | `agent-bridge --help` | — | Stable | `contracts_the_command_line_keeps_every_command_and_option_of_v0_5_1` compares with the surface of the published v0.5.1 binary |
| Command line: `--json` output of `projects`, `sessions`, `worktrees`, `events`, `notifications`, `token`, `integrations`, `data info` | [integration-api.md](integration-api.md#command-line), [data-management.md](data-management.md) | — | Stable: same fields as the API answers they print | CLI tests |
| Command line: exit codes (`0` success, `1` error, `2` wrong usage, `3` not running, `4` not found, `5` refused) | [integration-api.md](integration-api.md#command-line) | — | Stable | CLI tests |
| Command line: text output | — | — | Internal: meant for people, wording may change | — |
| Rust SDK `agent-bridge-sdk` | [sdk-rust.md](sdk-rust.md) | follows the product version | Stable public items; adding is not breaking | `examples/sdk-consumers`, `scripts/sdk-matrix.mjs` |
| TypeScript SDK `@agent-bridge/sdk` | [sdk-typescript.md](sdk-typescript.md) | follows the product version | Stable exported names and types | the same |
| Installer options: `install.sh --version`, `--allow-downgrade`, `--non-interactive`, `install.ps1 -Version`, `-AllowDowngrade`, `-NonInteractive`; the release archive names and `SHA256SUMS` | [installation.md](installation.md) | — | Stable | `tests/installers`; the checks after publication |
| Environment variables of the daemon: `AGENT_BRIDGE_HOME`, `AGENT_BRIDGE_PORT` | [installation.md](installation.md), [data-management.md](data-management.md) | — | Stable | CLI tests |
| `AGENT_BRIDGE_LOG` (log filter) | [troubleshooting.md](troubleshooting.md) | — | Experimental: the names of log targets may change | — |
| Data folder layout and the SQLite database | [data-management.md](data-management.md) | schema 5 | Internal. What is promised is the upgrade: a newer version migrates the database and keeps a backup of the old one; see the [compatibility policy](compatibility-policy.md#data) | EXT-32, RC-38 |
| Internal API under `/api/v1` and the WebSockets under `/ws/v1` | [terminal-protocol.md](terminal-protocol.md) | — | Internal: used by the bundled web interface, which always ships with the daemon. Integration tokens cannot use it | — |
| Web interface: layout, shortcuts, wording | [workspace.md](workspace.md), [keyboard-shortcuts.md](keyboard-shortcuts.md) | — | Not a programming contract | — |
| `daemon.json` in the data folder | — | — | Internal | — |

## The integration API in 1.0.0-rc.1

- Version 1.1 stays the main version. There is no version 2.0.
- Version 1.0 keeps answering as in v0.5.0 for tokens that reach every project. Tokens limited to some projects, a working tree, a session or a run must ask for 1.1 for events, notifications and streams; a 1.0 request from one gets `400 api_version_required`. The v0.5.0 SDKs do not ask for 1.1, so they work only with tokens for every project (L-07 in the [v0.5.1 audit](v0.5.1-audit.md)).
- No route, field or error code was removed or changed since v0.5.1. The OpenAPI document is the same as in v0.5.1.

## SDK compatibility

Measured with `scripts/sdk-matrix.mjs`: each SDK package, as published, against each Agent Bridge binary. "Scoped" is a token limited by scope only (sessions and events), "one project" a token limited to one project. Results in [`docs/measurements/v1.0.0-rc.1/sdk-matrix`](measurements/v1.0.0-rc.1/sdk-matrix).

| SDK | Agent Bridge 1.0.0-rc.1 | Agent Bridge 0.5.1 |
|---|---|---|
| 0.5.0 (published) | Scoped: works. One project: `api_version_required`, as documented | Same |
| 0.5.1 (published) | Works with both tokens | Works with both tokens |
| 1.0.0-rc.1 | Works with both tokens | Works with both tokens |

## What is not a contract

- Timing. How long a request takes is not promised, and a token can see the timing of its own requests. See the [audit](v1.0.0-rc.1-audit.md#rc-f08-response-times) for what timing reveals.
- The order of fields in JSON, whitespace, and the order of items that the documentation does not say are ordered.
- Anything an agent prints in its terminal.
