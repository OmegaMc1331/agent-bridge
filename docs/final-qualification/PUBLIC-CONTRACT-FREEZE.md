# Public contract freeze

What 1.0.0 would promise, contract by contract, as found in v1.0.0-rc.2. Classes: **Stable** (kept within the major version, additions only in minor versions), **Legacy supported** (an older version of a contract still answered, not extended), **Experimental** (may change in a minor version, named in the changelog), **Internal** (may change at any time), **Unsupported** (not offered; not to be relied on). The documented contracts are in [public-contracts.md](../public-contracts.md); this file checks that list against the evidence and settles where two documents disagreed.

## Classification

| Contract | Version | Class | Evidence |
|---|---|---|---|
| Integration API 1.1: routes, parameters, fields, types, errors, statuses | 1.1 | Stable | `openapi_the_file_describes_the_integration_api_as_it_answers` (every route and real answers against `api/openapi.yaml`); EXT, HARD tests on five targets |
| Integration API 1.0 (answered as in v0.5.0 for tokens that reach every project) | 1.0 | Legacy supported | The SDK matrix: the v0.5.0 SDK, which speaks 1.0, against every daemon |
| Token scopes and resource limits; cursors and pages; the event stream (`ready`, `Last-Event-ID`, `resync_required`, at-least-once); revocation and expiry | 1.1 | Stable | EXT-05 to EXT-11, HARD-08 to HARD-23, RC-35; S-14 and S-15 |
| Supervision event kinds and fields | 1.1 | Stable, new kinds may be added | SUP tests |
| Retention of events and notifications | — | Stable behaviour, configurable | SUP-17; S-15 |
| Adapter protocol: credential, `POST /api/integrations/v1/agent-events`, event types, answers, environment variables | 1.0 | Stable (settled here, see below) | EXT-18, EXT-26, RC-23; the real Claude Code runs of this qualification: credentials per run, refused once the run ended (`401 credential_expired`), refused after the adapter was turned off |
| `agent-bridge adapter hook <adapter>`, `agent-bridge adapter notify <adapter>` | 1.0 | Stable: always exit 0, print nothing | EXT-25; run by hand in this qualification: exit 0 in 0.2 s, and in 2.2 s with Agent Bridge unreachable |
| Integration manifest | `manifest_version` 1 | Stable | EXT-26 |
| Portable agent profile | `format_version` 1 | Stable | EXT-30, HARD-16 to HARD-19 |
| The Claude Code adapter | — | Stable | Real runs of every candidate; this qualification: see [RESULTS.md](RESULTS.md#claude-code-regression-fq-ac14) and FQ-F06 |
| The Codex CLI and OpenCode adapters | — | Experimental | RC-23 with the events each agent documents; real runs in [RESULTS.md](RESULTS.md) |
| Built-in profiles without an adapter (Gemini CLI, Antigravity CLI) | — | Stable as launch profiles; the agent's state is unknown | AGY tests; real launches on five targets ([RESULTS.md](RESULTS.md#fq-q05-native-agents-across-systems)) |
| Turns, approvals or completion of an agent without an adapter | — | Unsupported: never inferred from the terminal | AGY tests; supervision shows "unknown" |
| Command line: commands, options, `--json` output, exit codes | — | Stable | `contracts_the_command_line_keeps_every_command_and_option_of_v0_5_1`; CLI tests |
| Command line: text meant for people | — | Internal | — |
| Rust SDK `agent-bridge-sdk`, TypeScript SDK `@agent-bridge/sdk` | product version | Stable public items | `examples/sdk-consumers`, the SDK matrix below |
| Installer options, release archive names, `SHA256SUMS` | — | Stable | `tests/installers`; the upgrade and public installer runs of FQ-Q11 |
| `AGENT_BRIDGE_HOME`, `AGENT_BRIDGE_PORT` | — | Stable | CLI tests |
| `AGENT_BRIDGE_LOG` | — | Experimental | — |
| Data folder and database | schema 5 | Internal; the upgrade (migration with a backup) is Stable | Storage tests from real databases of v0.3.0 to v1.0.0-rc.1; the upgrade runs of FQ-Q11 |
| Internal API `/api/v1`, WebSockets `/ws/v1`, `daemon.json` | — | Internal | — |
| Web interface: layout, shortcuts, wording | — | Not a programming contract | — |
| MCP, telemetry, remote access, agents started outside Agent Bridge | — | Unsupported | Out of scope of 1.0 |

## The adapter protocol: stable

Two documents disagreed. [public-contracts.md](../public-contracts.md) lists the adapter protocol 1.0 as stable since v0.5.1; the [v1.0.0-rc.1 audit](../v1.0.0-rc.1-audit.md#the-candidate-as-a-whole) lists "the adapter protocol for third parties" as experimental. The evidence:

- the protocol has a version (1.0), reported by `GET /api/v1/status` as `adapter_protocol_version`, and a documented rule for later versions (any 1.x accepted, another major refused with `400 unsupported_protocol_version`);
- it has not changed since v0.5.0;
- the stable Claude Code adapter uses nothing else, and so do the example adapter and the experimental adapters: what is experimental in them is how each maps its agent's mechanism to the protocol's events, not the protocol;
- its credential rules were exercised with a real agent in this qualification.

What the audit's wording reflected is that no third-party adapter exists yet. Settled: the **adapter protocol 1.0 is stable**; the **Codex CLI and OpenCode adapters are experimental**. public-contracts.md already says so; the rc.1 audit is a record of its time and is not rewritten.

## SDK compatibility

Measured with `scripts/sdk-matrix.mjs`: each SDK package as published (checked against its release's `SHA256SUMS`), against each published Agent Bridge binary, in Runtime qualification [49044319186](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49044319186) (`release=v1.0.0-rc.2`). "Scoped" builds the Rust and the TypeScript consumers of `examples/sdk-consumers` against the packages and runs both with a token limited by scope (version, sessions, events, the stream, a refused scope); "one project" reads events with the TypeScript SDK and a token limited to one project.

| SDK \ daemon | v0.5.1 | v1.0.0-rc.1 | v1.0.0-rc.2 |
|---|---|---|---|
| v0.5.0 | scoped pass; one project `400 api_version_required` (expected: it speaks 1.0) | same | same |
| v0.5.1 | scoped pass; one project pass | same | same |
| v1.0.0-rc.1 | scoped pass; one project pass | same | same |
| v1.0.0-rc.2 | scoped pass; one project pass | same | same |

The same twelve results on Ubuntu (job 150876832527), Windows (job 150876832514) and macOS Apple silicon (job 150876832504).

## OpenAPI against real answers

`openapi_the_file_describes_the_integration_api_as_it_answers` runs every route of the integration API against a daemon built from the same source as v1.0.0-rc.2 and compares the answers with `api/openapi.yaml`; it passed in CI on the release commit (run 49027064596) and in the daemon tests of the final qualification's runs. The OpenAPI document is the same as in v0.5.1 and v1.0.0-rc.1.

## Changes in v1.0.0-rc.3

The classification above holds for v1.0.0-rc.3; this record of rc.2 is not rewritten. What changed within it ([audit](../v1.0.0-rc.3-audit.md)):

| Contract | Class | Change | Evidence |
|---|---|---|---|
| The Codex CLI adapter | Experimental | The end of a Codex turn is reported as `input_requested` with the detail `prompt`, no longer as `turn_completed`: Codex runs its notify program after an answer and after an error alike (FQ-F09). Settings → Integrations declares `input_requested`, seen with 0.175.0 | `a_codex_turn_end_is_reported_as_waiting_at_the_prompt_never_as_completed`; a real Codex 0.175.0 on Windows, failed and answered turns |
| The OpenCode adapter | Experimental | A `session.error` naming `MessageAbortedError` is reported as `turn_interrupted`; any other error is still `turn_failed`; `session.idle` is still `unknown` (FQ-F10) | `rc23_opencode_reports_the_end_of_a_turn_as_unknown_never_as_completed`; a real OpenCode 1.19.4 on Windows, an answer stopped with Esc |
| `agent-bridge adapter hook <adapter>`, `agent-bridge adapter notify <adapter>` | Stable | Still exit 0 and print nothing; they now read one JSON value without waiting for the end of their input, and end at most 4 seconds after they start (FQ-F06) | `rc3_14_a_hook_ends_with_success_in_time_however_its_input_and_agent_bridge_behave`; EXT-25 |
| The adapter protocol | Stable, 1.0 | Unchanged; its documentation now says that `turn_completed`, `turn_failed` and `turn_interrupted` are reported only when the agent says so, and that a stale state is never turned into another | [adapter protocol](../adapter-protocol.md) |

The integration API (1.1), the OpenAPI document, the SDKs' interfaces, the database schema (5) and the command line are unchanged.
