# Agent Bridge v0.5.0 — Delivery report

Release: **Agent Bridge v0.5.0 — Extensibility**. Programs on your computer can now read what Agent Bridge sees through a local, versioned API with tokens you create and limit; agents can tell Agent Bridge what they are doing through adapters you turn on; profiles can be shared as files. Everything stays on the loopback interface, nothing is downloaded, and integrations only observe: no route starts, stops, answers or approves anything. Results presented here come from runs made for this version, named by their GitHub Actions run or their commit; results of v0.4.0 are quoted as published and marked so.

## Executive summary

Delivered in v0.5.0:

- **Foundation hardening.** The four suspected defects of v0.4.0 were confirmed by reading the code and fixed, each with a test that fails without its fix: a bounded, ordered overflow for essential events instead of a task each (F-01); a bound on distinct pending Git reads, in all and per place, with cancellation of reads nobody waits for (F-02); tabs that agree on which of them is in view before a desktop notification is shown (F-03); events and their notifications saved in one transaction (F-04).
- **Integration API** `/api/integrations/v1`, version 1.0, described by `api/openapi.yaml` and checked against it in CI: projects, repositories, working trees and their Git status, sessions, runs, metrics, events by page and as a resumable server-sent event stream, notifications. Read only, except adapter events. Separate from the internal API; browser requests are refused.
- **Integration tokens**: nine read scopes, deny by default, optionally limited to projects, a working tree, a session or a run; 256-bit secrets shown once and stored as SHA-256 digests; expiry and revocation take effect on the next request and end open streams.
- **Adapter protocol 1.0** with credentials bound to one run, in memory; a closed vocabulary of events with no field for free text; duplicates and late events never change the state back.
- **Adapters**, off by default: Claude Code (fully qualified with Claude Code 2.1.337 on Windows 11), Codex CLI and OpenCode (experimental). They change no file of the agent's configuration. An example adapter shows how to write one without changing Agent Bridge.
- **Agent state** next to process state and terminal activity, with its source and freshness; four opt-in notification rules on agent events that never approve anything.
- **Integration registry**, **portable profiles** (export without secrets, import unreviewed), **SDKs** for Rust and TypeScript attached to the release (not published on crates.io or npm), **command line** with `--json` and documented exit codes, **Settings → Integrations** and **Settings → API tokens**.
- **Schema 5**, after a backup; a database written by v0.4.0 keeps every row.

Qualification: 316, 308 and 306 Rust tests (Windows, Linux, macOS), 175 web unit tests, and 50 end-to-end tests in Chromium and Firefox on Windows, Linux and macOS (98 passed and 2 skipped per system: desktop notification permissions are tested in Chromium only), including the new views with an accessibility audit and from the keyboard alone. EXT-01 to EXT-35 each have an automated test except EXT-33, which is the real agent qualification. The runtime scenarios S-01 to S-13 passed on the five targets (40 of 40 results each), S-13 being terminals while integrations read, follow and report. The performance comparison with v0.4.0 ran five pairs per target; the only difference that meets the regression test is 1.6 MiB more memory on Linux x64 at idle, a fixed amount of executable pages (L-11). The release build was checked through the integration API on the five targets before publication, and each published archive after it.

The qualification found and fixed, before release: the four defects above, a help text pointing at a missing command (F-05), a subscriber that stopped reading kept waiting after its token was revoked (F-07), a doubled word in the interface (F-08), and six races in tests (F-06, F-09, F-10, F-11, F-13, F-14). F-12, a dialog giving the focus to its Close button rather than to its first field, exists since v0.1.0 and is documented. F-15, a terminal view seen once still waiting to reconnect after a daemon restart, in Firefox on macOS in the CI run of `main` after tagging, comes from code unchanged since v0.4.0; its cause was not established and it is documented (L-13). Details are in the [audit](docs/v0.5.0-audit.md#summary-of-findings).

**Verdict: GO WITH DOCUMENTED LIMITATIONS.** All 58 acceptance criteria pass, the 57 critical ones included; v0.5.0 is published and its files were checked after publication. The limitations that remain are documented below and in the audit.

## Baseline

| Item | Value |
|---|---|
| Starting commit | `main` at `023c6a0` ("Add the v0.4.0 delivery report"), one documentation commit after `v0.4.0`; work branch `extensibility` from it |
| v0.4.0 | annotated tag object `5d2e72f` of commit `b5f5cd3`, published on 2026-12-06 with five archives and `SHA256SUMS` |
| Reference results | Read back from GitHub, not run again: Release [47695179471](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47695179471) on `v0.4.0`, 19 / 19 jobs; CI [47692528457](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47692528457) and [47698671001](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47698671001) on `main`, 20 / 20; Runtime qualification [47683820282](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47683820282), 32 / 32 |
| Repository state | clean; branches `main`, `agent-supervision`, `git-integration`, `v0.2.2` and `release-v0.2.0` on GitHub, tags `v0.1.0` to `v0.4.0` |
| Test counts at v0.4.0 | Rust 276 (Windows), 268 (Linux), 266 (macOS); web unit 162; end-to-end 48 × 2 browsers; SUP-01 to SUP-28, G-01 to G-22, Q-01 to Q-08, S-01 to S-12; schema 4; five targets |
| Limitations inherited from v0.4.0 | L-01 to L-11 of the [v0.4.0 audit](docs/v0.4.0-audit.md#known-limitations), among them the unknown agent state (L-01), which an adapter now reports, and the Windows slowdown under continuous Git reads (L-06) |

## Foundation hardening

The four suspected defects of v0.4.0 were checked first, by reading the v0.4.0 code; none was reproduced on a running v0.4.0. All four were confirmed and fixed ([audit](docs/v0.5.0-audit.md#summary-of-findings)).

| Finding | Fix | Test that fails without it |
|---|---|---|
| F-01: each essential event beyond the full journal queue (4,096) spawned a task waiting up to 5 s, unbounded, possibly out of order | A bounded overflow of 1,024 essential events, kept in order and saved by the writer itself; beyond it, events are counted as lost and reported; the PTY never waits | `f01_essential_events_beyond_the_overflow_are_counted_not_queued_in_tasks` (EXT-13) |
| F-02: reads in flight were not bounded, only cached results | At most 64 distinct pending reads in all and 16 per working tree or repository, then `429 git_reads_busy`; a read every client gave up is cancelled; single flight and fresh reads before mutations kept | `f02_distinct_pending_reads_are_bounded_per_place_and_in_all`, `f02_a_read_every_client_left_stops_and_frees_its_place` (EXT-12) |
| F-03: the tab holding the desktop-notification lock decided from its own visibility | Tabs share which of them is in view (`BroadcastChannel`, heartbeat 5 s, expiry 12 s); a desktop notification only when no tab is in view | "tabs agree on where a notification appears" (EXT-14, Chromium), `presence.test.ts`, `desktop.test.ts` |
| F-04: events, then each notification, in separate transactions | Events and the notifications they cause are saved together or not at all | `f04_events_and_their_notifications_are_saved_together_or_not_at_all` (EXT-35) |

The guarantees that remain are written in the audit: at most one desktop notification per notification in one browser profile and none while a tab is in view, with no exactly-once claim while tabs open and close; an event that is saved has its notifications saved with it.

## Public API

`/api/integrations/v1` ([integration-api.md](docs/integration-api.md), [`api/openapi.yaml`](api/openapi.yaml)):

- `GET /info` (product, API and adapter protocol versions, the caller) and `GET /capabilities` (routes and scopes the caller may use);
- projects, repositories, working trees and `GET /worktrees/{id}/status` (branch, upstream, ahead and behind, counts of changed, staged, unstaged, untracked and conflicted files, read through the shared, limited Git reads at background priority);
- sessions with process state, terminal activity and agent state, their runs (`/executions`) and CPU and memory samples (`/metrics`);
- events by page (`after`, `before`, filters by resource, category, severity, kind, time and text) and as a stream (`/events/stream`), and notifications;
- `POST /agent-events`, the only write, with an adapter credential only.

Nothing runs a command, writes to a terminal, changes permissions, deletes a file, runs Git operations or returns credentials, environment variables, raw terminal content, conversations or full diffs. Versions: `product_version` 0.5.0, `api_version` 1.0, `adapter_protocol_version` 1.0; additive changes keep 1.x, anything else becomes `/api/integrations/v2` ([Versions](docs/integration-api.md#versions)). The internal API the interface uses is unchanged.

Limits ([integration-api.md](docs/integration-api.md#limits)): 50 reads a second per caller with bursts of 100; 20 adapter events a second per run; 8 requests at once per caller and 64 in all; 10 subscriptions per token and 100 in all; 4 KiB per read request and 64 KiB per adapter event; pages of 100 events (at most 500); 30 seconds per request; 200 tokens. Every limit answers `429` or `413` at once with `Retry-After`.

## Authentication and permissions

- **Tokens** ([api-authentication.md](docs/api-authentication.md)): `abt_<public id>_<secret>`, 64 bits of identifier and 256 bits of secret from the operating system's generator (`getrandom`); only a SHA-256 digest is stored and compared in constant time; the secret is shown once, never listed or logged; `Authorization: Bearer` only, never in a URL. Name, scopes, resources, creation, optional expiry (up to a year), last use, state.
- **Scopes** ([api-permissions.md](docs/api-permissions.md)), deny by default: `projects:read`, `repositories:read`, `worktrees:read`, `git:status:read`, `sessions:read`, `executions:read`, `metrics:read`, `events:read`, `notifications:read`; `agent-events:write` exists only in adapter credentials. No administrator scope.
- **Resources**: all projects, some projects, a working tree, a session or a run. They narrow details (`404` exactly like a missing resource), lists, counts, filters, events and notifications, on pages and streams.
- **What a token cannot do**: create or change tokens, read the owner token, change settings, turn adapters on, register integrations or change profiles. Those stay on the internal API, with the owner's credentials (the interface and the command line).
- **Requests from browsers** (`Origin` or any `Sec-Fetch-*` header) are refused before the token is read, and browser sessions cannot use the integration API; `Host`, loopback, CSP and the absence of CORS headers are unchanged ([integration-security.md](docs/integration-security.md)).

## Event subscriptions

Server-sent events, one transport. `event: ready`, then `supervision_event` messages with `id` = sequence, resumable with `Last-Event-ID` or `after=`: missed events come from the journal in SQLite, then live ones. `resync_required` (`cursor_expired`, `cursor_ahead`) when the cursor is gone or ahead; `token_revoked` when the token is revoked or expires, ending the stream; `shutdown` when Agent Bridge stops; a heartbeat every 15 seconds. Filters as for pages, and only events the token may see. Delivery is at least once and in order, documented with how to skip duplicates. A client that stops reading has a 64-event buffer; the daemon waits for room at most 60 seconds, checking every second whether the token is still valid (F-07), and catches up a late client from the database instead of memory. Neither the journal nor the terminals wait for a client (EXT-10, S-13).

## SDKs

| | Rust | TypeScript |
|---|---|---|
| Package | `agent-bridge-sdk` 0.5.0, `agent-bridge-sdk-0.5.0.crate` | `@agent-bridge/sdk` 0.5.0, `agent-bridge-sdk-0.5.0.tgz` |
| Runtime | blocking, `ureq`; no async runtime needed | the platform's `fetch`, no dependency; Node.js 20.3 or later |
| Covers | discovery, capabilities, every read, pages of events, a stream with explicit resumption, adapter events, typed errors, timeouts, loopback addresses only, a token that never appears in debug output | the same, with `AbortSignal`, input validation, no `localStorage`, not meant for web pages |
| Tests | 6 (one against a real daemon) | `npm test` in `sdk/typescript`, unit and against a real daemon |
| Docs | [sdk-rust.md](docs/sdk-rust.md) | [sdk-typescript.md](docs/sdk-typescript.md) |

Both are packaged as a release ships them and used from projects of their own outside the repository (`examples/sdk-consumers/check.mjs`, EXT-15 and EXT-16) in CI on Windows, Linux and macOS, and after publication with the files attached to the release against the published Linux binary (release run [47871468143](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47871468143), job “Use the published SDK packages”). They are not published on crates.io or npm, and the documentation says so; installing Agent Bridge needs neither Rust nor Node.js.

## CLI

`agent-bridge projects list`, `worktrees list|status`, `sessions list|show`, `events list|watch`, `notifications list`, `token create|list|revoke|scopes`, `integrations list|inspect|enable|disable|add|remove`, `profiles export|import`, and the `adapter` commands the built-in adapters run. Each has `--json`; exit codes 0 done, 1 error, 2 usage, 3 Agent Bridge not running, 4 not found, 5 refused or not confirmed; sensitive operations ask for `--yes`; secrets are never taken as arguments ([command line](docs/integration-api.md#command-line)). Administrative commands use the local owner credentials from the data folder, not an integration token. Tested by `integration_commands_read_manage_and_report_through_the_command_line` (EXT-17) and on the release build of each target by `scripts/published-check.mjs`.

## Adapter protocol

Version 1.0 ([adapter-protocol.md](docs/adapter-protocol.md), [developing-an-adapter.md](docs/developing-an-adapter.md)). An event has `protocol_version`, `event_id`, `source` (the adapter), `session_id`, `execution_id`, `event_type`, `occurred_at`, an optional `sequence` and an optional `payload` holding only a `detail` from a closed list per type (and a `state` for `agent_state_changed`); unknown fields and free text are refused; 64 KiB at most. Types: `agent_connected`, `agent_disconnected`, `turn_started`, `turn_completed`, `turn_failed`, `turn_interrupted`, `input_requested`, `input_received`, `approval_requested`, `approval_resolved`, `agent_state_changed`. Adapters declare the types they send. Agent states: unknown, turn running, waiting for input, waiting for approval, turn completed, turn failed, interrupted, each with its adapter, run, received and reported times and freshness (stale after 15 minutes); the process state and terminal activity stay separate and are never inferred from terminal text.

- **Credentials**: one per run, created at launch, given to the agent in its environment, held in memory, bound on the server to the adapter, session and run; they end with the run, with the adapter being turned off and with the daemon. Anything else is `403 binding_mismatch` or `401 credential_expired` (EXT-18 to EXT-20).
- **Order**: Agent Bridge's own order of receipt; duplicates by event id answer `duplicate`, older sequences `stale`, and neither changes the state; the adapter's clock is shown, never trusted (EXT-21, EXT-22). A new run, a turned-off adapter or an ended run starts or returns to unknown (EXT-23).
- **Privacy**: there is no field for prompts, tool arguments or messages; the built-in adapters keep only the kind of a hook before sending; the daemon stores the type, detail, adapter, session, run and times only (EXT-24).
- **Failure**: hooks and notify commands give up after about two seconds, print nothing and exit 0 whatever Agent Bridge does (EXT-25); an event that cannot be sent is lost, as documented.
- `turn_completed` does not mean the task is done, and `approval_requested` never lets Agent Bridge approve: approval happens in the agent's own terminal.

An example adapter with a deterministic synthetic agent (`examples/custom-adapter`) registers from its manifest and reports through the protocol with no daemon change (EXT-28), in CI on Windows, Linux and macOS, on the release build of the five targets, and after publication on each archive.

## Agent integrations

| Agent | Versions | Capabilities | Native qualification | Status |
|---|---|---|---|---|
| Claude Code | 2.1.337 (Windows 11) | Connected, disconnected, turn started, completed, failed, input requested, approval requested, approval resolved | Real interaction: two prompts, one approval, exit, then one more prompt with an approval on the release candidate; every event seen except `turn_failed` and `input_requested`, which no prompt caused, each attributed to the right run; no prompt, tool or credential in events, notifications, runs or logs | **Stable** |
| Codex CLI | 0.174.0 (Windows 11) | Turn completed | Launch settings and the conflict check with a real configuration; no turn reported by a real Codex | Experimental |
| OpenCode | 1.19.4 (Windows 11) | Connected, disconnected, turn started, completed, failed, input requested, approval requested, approval resolved (declared) | Started and stopped only: the start was reported, the stop was not | Experimental |
| Gemini CLI | none | none | Not installed on the qualification machine | Not shipped |

Claude Code ([agent-integrations.md](docs/agent-integrations.md#claude-code)): sessions get `--settings <data>/adapters/claude-code/settings.json`, whose hooks run `agent-bridge adapter hook claude-code`; Claude Code merges them with your own for that session only, and `~/.claude/settings.json`, project settings and your hooks are not changed. The qualification used the user's signed-in Claude Code with a few very short synthetic prompts in a throwaway repository, as the user allowed: trust prompt, `agent_connected`; "Reply with just the word OK." gave `turn_started` then `turn_completed`; a file creation in manual permission mode gave `approval_requested`, shown as "Waiting for approval" with no way to approve from Agent Bridge, then `approval_resolved` and `turn_completed` once answered in the terminal; `/exit` gave `agent_disconnected` and the state returned to unknown; turning the adapter off while Claude Code ran removed its settings file, made the state unknown at once, and Claude Code went on. The same was checked again with the Windows build CI made of the release candidate `fbddd76`. The journal, notifications, runs, integrations and logs held no prompt; the session's stored screen holds what the terminal showed, as for every session since v0.2.0, until the session is deleted.

Codex: sessions get `-c notify=[…, "adapter", "notify", "codex"]`; the qualification machine's `config.toml` sets its own `notify`, so Agent Bridge showed the conflict and refused to turn the adapter on, changing nothing; no Codex prompt was sent through the adapter. OpenCode: sessions get `OPENCODE_CONFIG_DIR` with one plugin file; only start and stop were tried, as the user asked; the start was reported, Ctrl+C sent no `agent_disconnected`, and OpenCode installed about 62 MB of packages in that folder at the first start (L-03).

## Integration registry

**Settings → Integrations** and `agent-bridge integrations`: built-in adapters, adapters and integrations registered from a manifest, with id, name, version, type, agent, capabilities, compatibility, status (available, enabled, disabled, incompatible, experimental, error), dates, requested and granted permissions. A manifest (`manifest_version` 1) describes and cannot run a program, install, download, change a configuration, grant itself permissions or call itself trusted; invalid and hostile manifests are refused with `422` and nothing runs (EXT-29). No marketplace, download, dynamic library, plugin runtime or WebAssembly. Turning an adapter on shows what changes first, in the interface and with `integrations inspect` (EXT-26).

## Portable profiles

`format_version` 1 ([profile-format.md](docs/profile-format.md)): name, program, arguments, environment, adapter. Export leaves out variables and arguments that look secret or personal (names containing `KEY`, `TOKEN`, `SECRET`, `PASSWORD` and the like, values that look like keys, secret options, paths in the user folder), says what it left out and shows the file before it is saved (EXT-30). Import shows what the profile runs and creates it **not reviewed**: it cannot start a session until a person reviews it; nothing runs on import, and no script comes with a profile (EXT-31).

## Migration

Schema 5 at the first start, after a copy `agent-bridge.db.schema-4.<time>.backup` made with `VACUUM INTO`; one transaction adds `integration_tokens`, `integrations` and two columns of `agent_profiles` (`adapter`, `verified`); existing profiles are marked reviewed with no adapter; four agent notification rules are created off ([migration-v0.5.0.md](docs/migration-v0.5.0.md)). Adapter credentials and receipts live in memory. Tested by EXT-32 on a database written by the published v0.4.0 binary (every row of every v0.4.0 table kept, the backup identical to the original), by the installer tests updating from the published v0.4.0 and v0.3.0 on the five targets, and by `scripts/published-check.mjs` on the release build of each target and on each published archive. v0.4.0 refuses a schema 5 database without touching it; going back is restoring the backup.

## Frontend

- **Settings → Integrations**: the registry, details with capabilities, tested versions and what changes, **Turn on…** with a confirmation that lists the files written, the option added, the variables given and that the agent's own files are not changed, **Turn off**, registering a manifest.
- **Settings → API tokens**: name, scopes with what each allows, projects, lifetime; the secret shown once with a copy button; list with scopes, reach, creation, expiry, last use and state; revocation with confirmation.
- **Settings → Agents**: an adapter per profile; **Export** with a preview and what was left out; **Import** with a preview; **Review** for unreviewed profiles.
- **Supervision**: an *Agent state* column and the same in session details, labelled with the adapter and how long ago, *unknown* or *stale* when it is; no approve button anywhere. **Settings → Supervision**: four agent notification rules, off by default.
- Tests: 9 Vitest tests of the new settings views, the supervision view's agent state in `views.test.tsx`, and the end-to-end test "integrations, tokens, reported agent state and portable profiles from the interface" in Chromium and Firefox on three systems, with axe (WCAG 2.1 A and AA) on each new view and dialog, then the same views from the keyboard alone (palette, `Tab`, `Enter`, `Space`, `Escape`).
- Screenshots taken from the release candidate with synthetic data: [integrations](docs/images/integrations.png), [turning an adapter on](docs/images/integration-enable.png), [enabled](docs/images/integration-enabled.png), [reported agent state](docs/images/agent-state.png), [token creation](docs/images/token-create.png), [tokens](docs/images/tokens.png), [profile export](docs/images/profile-export.png), [profile import](docs/images/profile-import.png).

## Security qualification

Every check runs against the real daemon over TCP, with no mock ([integration-security.md](docs/integration-security.md)):

| Case | Result | Test |
|---|---|---|
| No token, forged or tampered token, browser session, foreign `Host` (DNS rebinding), foreign `Origin`, `Sec-Fetch-*` | `401` or `403`, before the token is used | EXT-01; v0.2.0 security suite |
| Expired, revoked token; revocation during a stream | `401 token_expired` / `token_revoked`; stream ended with `token_revoked` | EXT-02 to EXT-04; release build check |
| Missing scope on every route; wrong scope | `403 insufficient_scope` | EXT-05 |
| Token of one project: other project, session, working tree; lists, counts, filters, events, notifications, stream | `404` as for a missing resource; left out | EXT-06, EXT-07 |
| Escalation: token management, settings, adapters, profiles, `agent-events:write` in a token | refused | EXT-01, EXT-02, EXT-05 |
| Arbitrary fields, source spoofing, other session or run, replay, event from an ended run | `400`, `403 binding_mismatch`, `duplicate`, `401 credential_expired` | EXT-18 to EXT-22 |
| Saturation, oversized requests | `429` / `413` at once; terminals unaffected | EXT-11, S-13 |
| Synthetic secrets through every hook | in no file, database or log | EXT-24 |
| Hostile manifest, hostile profile import | refused or unreviewed; nothing runs | EXT-29, EXT-31 |
| Secrets in an exported profile | left out | EXT-30 |

The security tests of earlier versions (loopback, `Host`, `Origin`, CORS, path traversal, launch codes, CSP, nothing typed or secret in logs) pass unchanged.

## Integration qualification (EXT-01..35)

| Scenario | Test | Result |
|---|---|---|
| EXT-01 API discovery | `ext01_the_integration_api_is_discoverable_and_refuses_browsers_and_foreign_credentials` | Pass |
| EXT-02 Token creation | `ext02_tokens_are_shown_once_stored_as_digests_and_revocable`, `ext02_an_expired_token_is_refused_and_shown_as_expired` | Pass |
| EXT-03 Token revocation | `ext02_tokens_are_shown_once_…`; release build check | Pass |
| EXT-04 Active stream revocation | `ext08_…`, `ext10_…`; release build check | Pass |
| EXT-05 Scope isolation | `ext05_every_route_refuses_a_token_without_its_scope` | Pass |
| EXT-06 Resource isolation | `ext06_a_token_reaches_only_its_projects_and_sessions` | Pass |
| EXT-07 Event filtering | `ext06_…` | Pass |
| EXT-08 Replay from cursor, deduplication | `ext08_the_event_stream_resumes_resyncs_and_ends_on_revocation` | Pass |
| EXT-09 Retention gap | `ext08_…` | Pass |
| EXT-10 Slow subscriber | `ext10_a_stalled_subscriber_holds_nothing_and_ends_on_revocation`; S-13 | Pass |
| EXT-11 API overload | `ext11_limits_refuse_with_429_and_bounded_pages`; S-13; integration measurements | Pass |
| EXT-12 Git read saturation | `f02_…` (two tests) | Pass |
| EXT-13 Journal overflow | `f01_…`, `sup22_…` | Pass |
| EXT-14 Multi-tab notifications | "tabs agree on where a notification appears" (Chromium); `presence.test.ts`, `desktop.test.ts` | Pass |
| EXT-15 Rust SDK, external project | `examples/sdk-consumers/check.mjs` (three systems; published files after release) | Pass |
| EXT-16 TypeScript SDK, external project | the same | Pass |
| EXT-17 CLI JSON and exit codes | `integration_commands_read_manage_and_report_through_the_command_line`; release build check | Pass |
| EXT-18 Adapter credential bound to a run | `ext18_adapter_credentials_are_bound_to_one_run` | Pass |
| EXT-19 Cross-session spoofing | `ext18_…` | Pass |
| EXT-20 Ended-run credential | `ext18_…` | Pass |
| EXT-21 Deduplication | `ext18_…`; `integrations/adapters.rs` unit tests | Pass |
| EXT-22 Out of order | the same | Pass |
| EXT-23 Unknown after turning off or disconnecting | the same | Pass |
| EXT-24 Agent event privacy | `integration_commands_…` (synthetic secrets in every hook, logs at `trace`) | Pass |
| EXT-25 Daemon unavailable | `ext25_a_hook_never_fails_or_holds_up_its_agent_whatever_agent_bridge_does`; hook timings on five targets | Pass |
| EXT-26 Configuration preserved | `ext26_a_built_in_adapter_only_adds_its_own_files_and_arguments` | Pass |
| EXT-27 Concurrent edits kept on turning off | `ext26_…` | Pass |
| EXT-28 Custom adapter from the guide | `examples/custom-adapter/check.mjs` (three systems in the SDK job, five with the release build, each published archive) | Pass |
| EXT-29 Manifest validation | `a_manifest_describes_and_cannot_ask_for_more`; `ext26_…`; end-to-end | Pass |
| EXT-30 Profile export | `ext30_profiles_export_without_secrets_and_import_unreviewed`; release build check | Pass |
| EXT-31 Profile import | `ext30_…`; `integrations/profiles.rs`; `integrations.test.tsx`; end-to-end | Pass |
| EXT-32 Migration from v0.4.0 | `ext32_a_database_written_by_version_0_4_0_is_upgraded_without_loss`; installer tests; release build check | Pass |
| EXT-33 Real agent | Claude Code 2.1.337 on Windows 11 ([Agent integrations](#agent-integrations)) | Pass for Claude Code |
| EXT-34 Runtime under integrations | S-13 on five targets | Pass |
| EXT-35 Notification recovery | `f04_events_and_their_notifications_are_saved_together_or_not_at_all` | Pass |

The full mapping with what each test checks is in [testing.md](docs/testing.md#integrations).

## Regression qualification

| Suite | Run | Result |
|---|---|---|
| Rust (G-01 to G-22, SUP daemon tests, security, storage, PTY, integration) | CI [47855959380](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47855959380) on `4019758` | 316 passed on Windows, 308 on Linux, 306 on macOS; none failed |
| Web unit, lint, types, format, build; terminal fidelity | the same | 175 of 175 unit tests; lint, types, format and build pass; terminal fidelity 9 of 9 recordings |
| End-to-end, Chromium and Firefox (v0.2.0 acceptance, v0.3.0 working trees, v0.4.0 supervision with SUP end-to-end steps, reconnection, the v0.5.0 views) | the same, on Windows, Linux and macOS | 98 passed and 2 skipped on each system. On `main` (CI [47871301003](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47871301003), the same commit), the first run of the macOS job failed one test in Firefox (F-15); run again, it passed |
| Release build on five targets: smoke test, upgrade from v0.4.0, integration API, command line, profiles, example adapter | the same | 5 of 5: the eight steps of `scripts/published-check.mjs` and the example adapter on each target |
| Installers on five targets, updating from v0.4.0 and v0.3.0 | the same | 5 of 5, none failed: 124 tests per configuration on Linux and macOS, 124 and 110 on Windows; the skipped ones belong to another system or shell |
| Runtime scenarios S-01 to S-13 | Runtime qualification [47801011718](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47801011718) on `fbddd76` | 40 of 40 results on each of the five targets |
| Git qualification Q-01 to Q-08 and the Git daemon tests, five targets, also with Apple's Git | the same | 4 of 5 jobs; macOS Intel failed SUP-19 (F-10, a test race) |
| Activity announcements, seven configurations | the same | 7 of 7 |
| Reload under heavy output, 30 repetitions and two full suites per configuration | the same | 5 of 7; SUP-16 (F-09) on Linux Chromium and a test driver error (F-13) on macOS Chromium |
| Git and reload jobs again, with the SUP-16 and SUP-19 test fixes | Runtime qualification [47807845381](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47807845381) on `45c2cb4` | 13 of 13: Git on the five targets, the seven reload configurations |
| Reload jobs again, with the F-13 test fix | Runtime qualification [47815127150](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47815127150) on `1f4057e` | 6 of 7; on Windows with Chromium and half the processors busy, 30 of 30 reloads, then one of two suite runs failed a second check of SUP-16, on the notification center (F-09) |
| Reload jobs again, with that check fixed | Runtime qualification [47823158628](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47823158628) on `3841a8d` | 6 of 7; the Windows configuration of run 47815127150 passed (30 of 30, 2 suites of 2); on macOS with Chromium, 6 of 30 reloads failed: a second window opened before the first had saved its workspace (F-14) |
| Reload jobs again, with the F-14 test fix | Runtime qualification [47855966255](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47855966255) on `4019758` | 8 of 8: the web build and the seven reload configurations, each with 30 of 30 reloads and 2 of 2 runs of the whole end-to-end suite (210 reloads, 14 suites, no failure) |

The product code (`crates/*/src`, `web/src`, `api`, the SDK sources, `Cargo.toml`, `Cargo.lock`) is identical in `fbddd76`, `470d05b`, `45c2cb4`, `1f4057e`, `3841a8d` and the release commit; later commits changed tests, scripts, workflows and documentation only. No failure was hidden by a rerun: each one is a finding of the audit with its cause, and the reruns were made after the fix.

## Performance

Conditions: GitHub's hosted runners (four processors, three to five on Apple silicon, no GPU, shared); the published v0.4.0 binary and the v0.5.0 candidate alternately, five times each per target, fresh data directory per run, same fixture (`scripts/measure.mjs`, then five more pairs with `--git-load`), runtime qualification [47801011718](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47801011718) on `fbddd76`; integration workloads with ten idle sessions, twenty API clients, a hundred subscriptions, revocation of ten streams, 200 adapter events and 100 duplicates, and the hook command (`scripts/integration-measure.mjs`, five pairs per target, run [47803830107](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47803830107) on `470d05b`, the same product code). A regression is more than 10% worse with a variation below 10% in both builds and p < 0.05 in an exact two-sided Mann–Whitney test. Medians:

| Metric | v0.4.0 | v0.5.0 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up, Linux x64 (ms) | 10.6 | 10.9 | +2.8% | Within 10% |
| Idle CPU, Linux x64 (%) | 0 | 0 | +0.0% | Unchanged |
| Idle memory, Linux x64 (MiB) | 15.2 | 16.8 | +10.5% | **Regression** (p < 0.01, variation 1%): a fixed amount, executable pages (L-11) |
| Memory, 1 session, Linux x64 (MiB) | 16.9 | 18.6 | +10.1% | **Regression** (p < 0.01, variation 2%): a fixed amount, executable pages (L-11) |
| Memory, 4 sessions, Linux x64 (MiB) | 18.4 | 20.6 | +12.0% | **Regression** (p < 0.01, variation 1%): a fixed amount, executable pages (L-11) |
| Memory, 10 sessions, Linux x64 (MiB) | 21.4 | 23.3 | +8.9% | Within 10% |
| Throughput, Linux x64 (MiB/s) | 45.9 | 45.6 | -0.7% | Within 10% |
| Keystroke echo p50, Linux x64 (ms) | 0.18 | 0.18 | +0.0% | Unchanged |
| Keystroke echo p99, Linux x64 (ms) | 0.43 | 0.51 | +18.6% | Not significant (p = 0.42, variation 25%) |
| Reconnection, Linux x64 (ms) | 0.85 | 0.87 | +2.4% | Within 10% |
| Restoration during a burst, Linux x64 (ms) | 112 | 109 | -3.1% | Within 10% |
| Burst alone, Linux x64 (ms) | 136 | 136 | +0.6% | Within 10% |
| Create, stop and delete p50, Linux x64 (ms) | 8.73 | 8.58 | -1.7% | Within 10% |
| Stop with 10 sessions, Linux x64 (ms) | 105 | 105 | +0.0% | Unchanged |
| Idle memory while an agent uses Git, Linux x64 (MiB) | 15 | 16.6 | +10.7% | **Regression** (p < 0.01, variation 2%): a fixed amount, executable pages (L-11) |
| S-11 burst with Git reads ÷ alone, Linux x64 | 1.49 | 1.43 | -4.0% | Within 10% (p = 0.42) |
| Daemon start-up, Linux ARM64 (ms) | 12.4 | 13.5 | +8.9% | Within 10% |
| Idle CPU, Linux ARM64 (%) | 0 | 0 | +0.0% | Unchanged |
| Idle memory, Linux ARM64 (MiB) | 14 | 15.1 | +7.9% | Within 10% |
| Memory, 1 session, Linux ARM64 (MiB) | 15.7 | 16.9 | +7.6% | Within 10% |
| Memory, 4 sessions, Linux ARM64 (MiB) | 17.4 | 18.7 | +7.5% | Within 10% |
| Memory, 10 sessions, Linux ARM64 (MiB) | 20.3 | 21.4 | +5.4% | Within 10% |
| Throughput, Linux ARM64 (MiB/s) | 49.4 | 50.4 | +2.0% | Within 10% |
| Keystroke echo p50, Linux ARM64 (ms) | 0.29 | 0.27 | -6.9% | Within 10% |
| Keystroke echo p99, Linux ARM64 (ms) | 0.58 | 0.72 | +24.1% | Not significant (p = 0.063, variation 15%) |
| Reconnection, Linux ARM64 (ms) | 1.29 | 1.23 | -4.7% | Within 10% |
| Restoration during a burst, Linux ARM64 (ms) | 112 | 110 | -2.1% | Within 10% |
| Burst alone, Linux ARM64 (ms) | 121 | 126 | +4.1% | Within 10% |
| Create, stop and delete p50, Linux ARM64 (ms) | 11.9 | 11.4 | -3.6% | Within 10% |
| Stop with 10 sessions, Linux ARM64 (ms) | 107 | 107 | +0.2% | Within 10% |
| Idle memory while an agent uses Git, Linux ARM64 (MiB) | 14 | 15.1 | +7.9% | Within 10% |
| S-11 burst with Git reads ÷ alone, Linux ARM64 | 1.6 | 1.52 | -5.0% | Within 10% (p = 1) |
| Daemon start-up, Windows (ms) | 60.4 | 60.9 | +0.8% | Within 10% |
| Idle CPU, Windows (%) | 0 | 0 | +0.0% | Unchanged |
| Idle memory, Windows (MiB) | 15.7 | 16.3 | +3.8% | Within 10% |
| Memory, 1 session, Windows (MiB) | 20.6 | 20.9 | +1.5% | Within 10% |
| Memory, 4 sessions, Windows (MiB) | 22.1 | 22.7 | +2.7% | Within 10% |
| Memory, 10 sessions, Windows (MiB) | 25.4 | 26.1 | +2.8% | Within 10% |
| Throughput, Windows (MiB/s) | 7.2 | 7.2 | +0.0% | Unchanged |
| Keystroke echo p50, Windows (ms) | 0.55 | 0.55 | +0.0% | Unchanged |
| Keystroke echo p99, Windows (ms) | 21.4 | 21.4 | +0.0% | Unchanged |
| Reconnection, Windows (ms) | 1.55 | 1.62 | +4.5% | Within 10% |
| Restoration during a burst, Windows (ms) | 785 | 788 | +0.3% | Within 10% |
| Burst alone, Windows (ms) | 891 | 891 | -0.1% | Within 10% |
| Create, stop and delete p50, Windows (ms) | 212 | 213 | +0.4% | Within 10% |
| Stop with 10 sessions, Windows (ms) | 218 | 219 | +0.4% | Within 10% |
| Idle memory while an agent uses Git, Windows (MiB) | 15.7 | 16.3 | +3.8% | Within 10% |
| S-11 burst with Git reads ÷ alone, Windows | 2.49 | 2.49 | +0.0% | Within 10% (p = 0.84) |
| Daemon start-up, macOS Apple silicon (ms) | 37.4 | 37.7 | +0.8% | Within 10% |
| Idle CPU, macOS Apple silicon (%) | 0 | 0 | +0.0% | Unchanged |
| Idle memory, macOS Apple silicon (MiB) | 12.4 | 13.2 | +6.5% | Within 10% |
| Memory, 1 session, macOS Apple silicon (MiB) | 14.8 | 15.7 | +6.1% | Within 10% |
| Memory, 4 sessions, macOS Apple silicon (MiB) | 16.6 | 17.5 | +5.4% | Within 10% |
| Memory, 10 sessions, macOS Apple silicon (MiB) | 19.8 | 20.5 | +3.5% | Within 10% |
| Throughput, macOS Apple silicon (MiB/s) | 20 | 19.7 | -1.5% | Within 10% |
| Keystroke echo p50, macOS Apple silicon (ms) | 0.32 | 0.33 | +3.1% | Within 10% |
| Keystroke echo p99, macOS Apple silicon (ms) | 0.86 | 1.39 | +61.6% | Not significant (p = 0.84, variation 94%) |
| Reconnection, macOS Apple silicon (ms) | 1.19 | 2.29 | +92.4% | Not significant (p = 0.15, variation 38%) |
| Restoration during a burst, macOS Apple silicon (ms) | 239 | 266 | +10.9% | Not significant (p = 0.69, variation 31%) |
| Burst alone, macOS Apple silicon (ms) | 220 | 290 | +31.7% | Not significant (p = 0.55, variation 29%) |
| Create, stop and delete p50, macOS Apple silicon (ms) | 18.5 | 18.9 | +2.2% | Within 10% |
| Stop with 10 sessions, macOS Apple silicon (ms) | 218 | 261 | +19.5% | Not significant (p = 0.42, variation 35%) |
| Idle memory while an agent uses Git, macOS Apple silicon (MiB) | 12.4 | 13.3 | +7.3% | Within 10% |
| S-11 burst with Git reads ÷ alone, macOS Apple silicon | 1.65 | 1.52 | -7.9% | Within 10% (p = 0.42) |
| Daemon start-up, macOS Intel (ms) | 46.1 | 45.4 | -1.5% | Within 10% |
| Idle CPU, macOS Intel (%) | 0 | 0 | +0.0% | Unchanged |
| Idle memory, macOS Intel (MiB) | 9.8 | 10.3 | +5.1% | Within 10% |
| Memory, 1 session, macOS Intel (MiB) | 12.5 | 13 | +4.0% | Within 10% |
| Memory, 4 sessions, macOS Intel (MiB) | 14.2 | 14.7 | +3.5% | Within 10% |
| Memory, 10 sessions, macOS Intel (MiB) | 17.5 | 18.2 | +4.0% | Within 10% |
| Throughput, macOS Intel (MiB/s) | 9.4 | 8.7 | -7.4% | Within 10% |
| Keystroke echo p50, macOS Intel (ms) | 0.58 | 0.67 | +15.5% | Not significant (p = 0.45, variation 27%) |
| Keystroke echo p99, macOS Intel (ms) | 0.88 | 2.8 | +218.2% | Not significant (p = 0.42, variation 132%) |
| Reconnection, macOS Intel (ms) | 2.22 | 2.61 | +17.6% | Not significant (p = 0.31, variation 29%) |
| Restoration during a burst, macOS Intel (ms) | 523 | 466 | -10.9% | Better, not significant (p = 1, variation 17%) |
| Burst alone, macOS Intel (ms) | 600 | 584 | -2.6% | Within 10% |
| Create, stop and delete p50, macOS Intel (ms) | 23.2 | 23.1 | -0.4% | Within 10% |
| Stop with 10 sessions, macOS Intel (ms) | 213 | 250 | +16.9% | Not significant (p = 0.095, variation 16%) |
| Idle memory while an agent uses Git, macOS Intel (MiB) | 9.8 | 10.3 | +5.1% | Within 10% |
| S-11 burst with Git reads ÷ alone, macOS Intel | 1.49 | 1.49 | +0.0% | Within 10% (p = 0.55) |
| Idle memory, 10 sessions, Linux x64 (MiB) | 19.9 | 21.2 | +6.5% | Within 10% |
| Internal /api/v1/sessions p50, Linux x64 (ms) | 1.23 | 1.21 | -1.6% | Within 10% |
| Integration /sessions, token p50, Linux x64 (ms) | — | 1.36 | — | New in v0.5.0 |
| Integration /sessions, project token p50, Linux x64 (ms) | — | 1.27 | — | New in v0.5.0 |
| 20 clients: answers per second, Linux x64 | — | 1150 | — | New in v0.5.0 |
| Memory per subscription, Linux x64 (KiB) | — | 52.3 | — | New in v0.5.0 |
| Revocation of 10 streams max, Linux x64 (ms) | — | 3.92 | — | New in v0.5.0 |
| Adapter event accepted p50, Linux x64 (ms) | — | 1.21 | — | New in v0.5.0 |
| Hook, request answered p50, Linux x64 (ms) | — | 4.85 | — | New in v0.5.0 |
| Idle memory, 10 sessions, Linux ARM64 (MiB) | 18.5 | 19.7 | +6.5% | Within 10% |
| Internal /api/v1/sessions p50, Linux ARM64 (ms) | 0.46 | 0.45 | -2.2% | Within 10% |
| Integration /sessions, token p50, Linux ARM64 (ms) | — | 0.67 | — | New in v0.5.0 |
| Integration /sessions, project token p50, Linux ARM64 (ms) | — | 0.61 | — | New in v0.5.0 |
| 20 clients: answers per second, Linux ARM64 | — | 1150 | — | New in v0.5.0 |
| Memory per subscription, Linux ARM64 (KiB) | — | 51.8 | — | New in v0.5.0 |
| Revocation of 10 streams max, Linux ARM64 (ms) | — | 1.42 | — | New in v0.5.0 |
| Adapter event accepted p50, Linux ARM64 (ms) | — | 0.72 | — | New in v0.5.0 |
| Hook, request answered p50, Linux ARM64 (ms) | — | 3.35 | — | New in v0.5.0 |
| Idle memory, 10 sessions, Windows (MiB) | 24.6 | 25.1 | +2.0% | Within 10% |
| Internal /api/v1/sessions p50, Windows (ms) | 1.13 | 1.11 | -1.8% | Within 10% |
| Integration /sessions, token p50, Windows (ms) | — | 1.39 | — | New in v0.5.0 |
| Integration /sessions, project token p50, Windows (ms) | — | 1.32 | — | New in v0.5.0 |
| 20 clients: answers per second, Windows | — | 1170 | — | New in v0.5.0 |
| Memory per subscription, Windows (KiB) | — | 54.9 | — | New in v0.5.0 |
| Revocation of 10 streams max, Windows (ms) | — | 3.92 | — | New in v0.5.0 |
| Adapter event accepted p50, Windows (ms) | — | 1.11 | — | New in v0.5.0 |
| Hook, request answered p50, Windows (ms) | — | 13.7 | — | New in v0.5.0 |
| Idle memory, 10 sessions, macOS Apple silicon (MiB) | 18.8 | 19.7 | +4.8% | Within 10% |
| Internal /api/v1/sessions p50, macOS Apple silicon (ms) | 1.77 | 1.7 | -4.0% | Within 10% |
| Integration /sessions, token p50, macOS Apple silicon (ms) | — | 2.04 | — | New in v0.5.0 |
| Integration /sessions, project token p50, macOS Apple silicon (ms) | — | 2.05 | — | New in v0.5.0 |
| 20 clients: answers per second, macOS Apple silicon | — | 1170 | — | New in v0.5.0 |
| Memory per subscription, macOS Apple silicon (KiB) | — | 56.5 | — | New in v0.5.0 |
| Revocation of 10 streams max, macOS Apple silicon (ms) | — | 2.08 | — | New in v0.5.0 |
| Adapter event accepted p50, macOS Apple silicon (ms) | — | 1.74 | — | New in v0.5.0 |
| Hook, request answered p50, macOS Apple silicon (ms) | — | 9.56 | — | New in v0.5.0 |
| Idle memory, 10 sessions, macOS Intel (MiB) | 16 | 16.5 | +3.1% | Within 10% |
| Internal /api/v1/sessions p50, macOS Intel (ms) | 2.92 | 2.76 | -5.5% | Within 10% |
| Integration /sessions, token p50, macOS Intel (ms) | — | 3.49 | — | New in v0.5.0 |
| Integration /sessions, project token p50, macOS Intel (ms) | — | 3.33 | — | New in v0.5.0 |
| 20 clients: answers per second, macOS Intel | — | 1120 | — | New in v0.5.0 |
| Memory per subscription, macOS Intel (KiB) | — | 42.5 | — | New in v0.5.0 |
| Revocation of 10 streams max, macOS Intel (ms) | — | 4.42 | — | New in v0.5.0 |
| Adapter event accepted p50, macOS Intel (ms) | — | 2.77 | — | New in v0.5.0 |
| Hook, request answered p50, macOS Intel (ms) | — | 8.76 | — | New in v0.5.0 |

- **Memory on Linux x64** is the only difference that meets the test: +1.6 to +2.2 MiB at idle and with up to four sessions, the same 1.9 MiB with ten sessions (+8.9%), less after 40 session cycles (-2.0%). It was investigated: private memory at idle moved from 5.9 to 6.1 MiB; a separate run on the same runner type ([47809085887](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47809085887), `/proc/<pid>/smaps_rollup`) gave 14.8 → 15.7 MiB resident, of which pages mapped from the executable 9.0 → 9.8 MiB and anonymous memory 5.8 → 5.8 to 6.0 MiB, with the same eight threads; the executable grew from 11.3 to 13.2 MB. It is the integration code and the larger interface it serves, not a leak, and it is documented (L-11). On the other targets the growth stays under 10%.
- Every other difference above 10% (keystroke echo percentiles, reconnection, bursts, snapshots and stops, mostly on macOS) failed the significance or variation test; the list is in [runtime-qualification.md](docs/runtime-qualification.md#v050-against-v040). Processor percentages differ by 0.15 points or less.
- The integration API answers the session list 0.04 to 0.80 ms slower than the internal API, whatever the token; twenty clients get about 1,150 answers a second, the rate their tokens allow, the rest refused at once; a subscription costs 42 to 57 KiB; revoking a token ends ten streams within 1.4 to 4.4 ms; an adapter event is accepted in 0.7 to 2.8 ms; the hook command takes 3 to 14 ms, and gives up after about 2 s when Agent Bridge does not answer.
- S-13: 100,000 lines under integration load took 1.03 to 1.52 times as long as without (bound: twice plus three seconds), with no stream resync, every typed line echoed once and in order, and every subscription ended 1.0 to 2.7 ms after its client left.

Raw results: [docs/measurements/v0.5.0-comparison](docs/measurements/v0.5.0-comparison) (with S-11) and [docs/measurements/v0.5.0-integrations](docs/measurements/v0.5.0-integrations); the per-target tables with the Git-activity runs, S-11 and S-13 are in [runtime-qualification.md](docs/runtime-qualification.md#v050-against-v040).

## Acceptance criteria

| Id | Criterion | Critical | Status | Evidence |
|---|---|---|---|---|
| AC-01 | Existing v0.4.0 data is preserved during migration. | Yes | PASS | EXT-32 on a database written by the published v0.4.0 binary: every row of every v0.4.0 table kept, backup identical to the original; installer tests updating from the published v0.4.0 and v0.3.0 on the five targets (CI [47855959380](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47855959380)); `scripts/published-check.mjs` on the release build of the five targets and on each published archive (release run [47871468143](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47871468143), five jobs “Use the published release through its integration API”; again on Windows with the downloaded archive) |
| AC-02 | The public integration API has a documented versioned contract. | Yes | PASS | `api/openapi.yaml` (API 1.0), [integration-api.md](docs/integration-api.md#versions): versions reported by `/info`, compatibility rules, `/capabilities` |
| AC-03 | Public API routes are separated from privileged internal operations. | Yes | PASS | `/api/integrations/v1` read-only apart from adapter events; integration tokens refused by the internal API and browser sessions by the integration API (EXT-01); no route manages tokens, settings, adapters or profiles (EXT-05) |
| AC-04 | Integration tokens use cryptographically secure secrets. | Yes | PASS | 256-bit secret from the operating system's generator (`getrandom`), format checked by EXT-02, the CLI test and the release build check |
| AC-05 | Integration token secrets are not stored in plaintext or exposed after creation. | Yes | PASS | SHA-256 digest only, constant-time comparison; EXT-02: shown once, never listed, in no file of the data folder; logs checked at `trace` (EXT-24); the end-to-end test checks the page no longer holds it |
| AC-06 | Token expiration and revocation are enforced. | Yes | PASS | EXT-02 (`401 token_expired`, listed as expired; revoked token refused on its next request); end-to-end revocation; release build check |
| AC-07 | Active event subscriptions are terminated when their token is revoked. | Yes | PASS | EXT-04 (`ext08_…`, `ext10_…`, also a subscriber that stopped reading, F-07); release build check on five targets; S-13 |
| AC-08 | Every public API operation enforces its required permissions. | Yes | PASS | EXT-05: every route with a token holding each other scope answers `403 insufficient_scope`; the OpenAPI contract test checks the scope of each route |
| AC-09 | Resource-scoped tokens cannot access unauthorized resources. | Yes | PASS | EXT-06: `404` for other projects' details, the same answer as a missing resource |
| AC-10 | Lists, aggregates and event streams do not leak unauthorized resource data. | Yes | PASS | EXT-06 and EXT-07: lists, counts, filters, event pages, notifications and the stream limited to the token's reach |
| AC-11 | Integration tokens cannot grant themselves additional privileges. | Yes | PASS | No integration route changes tokens or settings; the internal routes refuse integration tokens; `agent-events:write` cannot be given to a token (EXT-01, EXT-02, EXT-05, CLI test) |
| AC-12 | Existing localhost authentication and network security protections remain effective. | Yes | PASS | The security suite of v0.2.0 onward passes unchanged (CI [47855959380](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47855959380)); EXT-01 adds `Host`, `Origin` and `Sec-Fetch-*` checks on the new API |
| AC-13 | Public API requests, responses, concurrency and resource usage are bounded. | Yes | PASS | EXT-11 (`429`, `413`, `Retry-After`, bounded pages); measured: twenty clients get the rate their tokens allow, the rest refused at once, 21 to 30 MiB of daemon memory; 42 to 57 KiB per subscription |
| AC-14 | Event subscriptions support filtering, reconnection and explicit retention gaps. | Yes | PASS | EXT-07 (filters), EXT-08 (`Last-Event-ID`, `after`, no gap or duplicate), EXT-09 (`resync_required`) |
| AC-15 | Slow integration clients cannot permanently block the event journal or terminal runtime. | Yes | PASS | EXT-10 and F-07: a stalled subscriber holds nothing and ends after revocation or 60 s; S-13 on five targets: output 1.03 to 1.52 times as long under integration load, no lost or reordered input |
| AC-16 | The OpenAPI specification matches the implemented public API. | Yes | PASS | `openapi_the_file_describes_the_integration_api_as_it_answers` in the "SDKs and API contract" job on three systems (CI [47855959380](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47855959380)) |
| AC-17 | The Rust SDK works from an external consumer project. | Yes | PASS | `examples/sdk-consumers/check.mjs` in CI on three systems; after publication with the attached `.crate` against the published binary (release run [47871468143](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47871468143), job “Use the published SDK packages”) |
| AC-18 | The TypeScript SDK works from an external consumer project. | Yes | PASS | The same, with the attached `.tgz` |
| AC-19 | New CLI commands expose documented structured outputs and exit codes. | Yes | PASS | EXT-17 (`integration_commands_…`); exit codes documented in [integration-api.md](docs/integration-api.md#command-line); release build check (`--json`, exit codes 3, 4, 5) |
| AC-20 | The adapter protocol has validated, versioned and bounded event schemas. | Yes | PASS | Protocol 1.0 ([adapter-protocol.md](docs/adapter-protocol.md)): strict schema, unknown fields refused, closed details, 64 KiB; `400 unsupported_protocol_version`; EXT-18 and `adapters.rs` unit tests |
| AC-21 | Adapter credentials are restricted to their authorized session execution. | Yes | PASS | EXT-18: bound on the server to one adapter, session and run |
| AC-22 | Adapter credentials cannot impersonate another session or execution. | Yes | PASS | EXT-18 and EXT-19: `403 binding_mismatch`, also for an impostor adapter |
| AC-23 | Credentials from completed executions cannot submit new current-state events. | Yes | PASS | EXT-20: `401 credential_expired` after the run ends, after turning the adapter off and after a restart |
| AC-24 | Replayed and out-of-order events do not corrupt current agent state. | Yes | PASS | EXT-21 (`duplicate`), EXT-22 (`stale`, state unchanged) |
| AC-25 | Agent-reported state remains distinct from process state and terminal activity. | Yes | PASS | Three separate fields in the API, the supervision view and the session details; `views.test.tsx`; end-to-end step on the supervision view |
| AC-26 | Unavailable or stale semantic state is explicitly represented. | Yes | PASS | *unknown* without an adapter or after a run, *stale* after 15 minutes, freshness and source shown (EXT-23, `views.test.tsx`) |
| AC-27 | Native adapter payloads are filtered locally before transmission. | Yes | PASS | `agent-bridge adapter hook` keeps only the kind of a hook (`only_the_kind_of_hook_survives`, `codex_notifications_report_completed_turns_only`); the OpenCode plugin sends the event kind only; EXT-24 |
| AC-28 | Conversation contents and credentials are excluded from persisted adapter events and diagnostics. | Yes | PASS | EXT-24: synthetic secrets sent through every hook are in no file, database or log at `trace`; real qualification: no prompt in the journal, notifications, runs, integrations or logs. The terminal screen of a session is stored as for every session since v0.2.0 (documented) |
| AC-29 | At least one real agent adapter is fully qualified against an actual supported agent version. | Yes | PASS | Claude Code 2.1.337 on Windows 11, real interaction twice, the second with the release candidate `fbddd76` ([agent-integrations.md](docs/agent-integrations.md#claude-code)) |
| AC-30 | Additional agent adapters are qualified or their unsupported and experimental status is accurately documented. | No | PASS | Codex CLI and OpenCode marked experimental with what was and was not observed; Gemini CLI not shipped because not installed ([agent-integrations.md](docs/agent-integrations.md)) |
| AC-31 | Adapter activation is explicit and preserves existing agent configuration. | Yes | PASS | Off by default; turned on only after a preview and a confirmation (interface, `--yes`); EXT-26: only Agent Bridge's own files and option; real Claude Code: `~/.claude/settings.json` and project settings unchanged |
| AC-32 | Adapter removal preserves unrelated configuration changes. | Yes | PASS | EXT-26 and EXT-27: turning off removes only the files Agent Bridge wrote and keeps any it finds changed |
| AC-33 | Adapter failure or daemon unavailability does not permanently block native agent execution. | Yes | PASS | EXT-25: exit 0 within 5 s with no output whatever Agent Bridge does; measured on five targets: 3 to 14 ms answered, about 2 s at most otherwise; real: adapter turned off while Claude Code ran |
| AC-34 | A custom adapter can integrate without modifying daemon source code. | Yes | PASS | EXT-28: `examples/custom-adapter` from [developing-an-adapter.md](docs/developing-an-adapter.md), on three systems in the SDK job, on the release build of five targets and on each published archive (release run [47871468143](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47871468143), five jobs “Use the published release through its integration API”; again on Windows with the downloaded archive) |
| AC-35 | Integration manifests are validated and do not trigger automatic arbitrary code execution. | Yes | PASS | EXT-29: invalid and hostile manifests refused with `422`, nothing run |
| AC-36 | Profile export excludes sensitive information by default. | Yes | PASS | EXT-30; release build check with the v0.4.0 fixture's synthetic `API_TOKEN` |
| AC-37 | Imported profiles require validation and never execute automatically. | Yes | PASS | EXT-31: unreviewed profiles cannot start a session; nothing runs on import; end-to-end import and review |
| AC-38 | Integration and token management are usable from the existing interface. | Yes | PASS | Settings → Integrations, API tokens, Agents; end-to-end in Chromium and Firefox on three systems; screenshots |
| AC-39 | Agent semantic notifications never approve actions or control agents automatically. | Yes | PASS | Rules only create notifications; no approve control (the end-to-end test checks there is none); the integration API has no route that acts on an agent |
| AC-40 | Essential event overflow is bounded or the suspected defect is experimentally disproved. | Yes | PASS | F-01 fixed: bounded ordered overflow, `f01_…` (EXT-13) |
| AC-41 | Distinct pending Git reads are bounded or the suspected defect is experimentally disproved. | Yes | PASS | F-02 fixed: 64 in all, 16 per place, cancellation, `f02_…` (EXT-12) |
| AC-42 | Cross-tab notification behaviour is tested and its remaining guarantees are accurately documented. | Yes | PASS | F-03 fixed; EXT-14 (Chromium) and unit tests; guarantees in the [audit](docs/v0.5.0-audit.md#guarantees-after-f-03-and-f-04) |
| AC-43 | Event and notification consistency across interruption is investigated and qualified. | Yes | PASS | F-04 fixed: one transaction; `f04_…` (EXT-35); guarantees documented |
| AC-44 | Existing Git safety and worktree regression suites pass. | Yes | PASS | G-01 to G-22 in CI [47855959380](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47855959380); Q-01 to Q-08 on five targets: 4 of 5 in run 47801011718 (F-10, a test race), 5 of 5 in run 47807845381 |
| AC-45 | Existing supervision regression suites pass. | Yes | PASS | SUP-01 to SUP-28 in CI [47855959380](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47855959380) (daemon, web unit, end-to-end); after the SUP-16 and SUP-19 test fixes (F-09, F-10) |
| AC-46 | Existing terminal fidelity and runtime qualification suites pass. | Yes | PASS | Terminal fidelity in CI [47855959380](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47855959380); S-01 to S-12 on five targets (run 47801011718); reload repetitions 30 of 30 and two runs of the whole suite in each of the seven configurations (run [47855966255](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47855966255), after the test fixes of F-09, F-13 and F-14) |
| AC-47 | Public API and adapter load do not introduce critical runtime regressions. | Yes | PASS | S-13 on five targets; integration measurements; the only regression is 1.6 MiB of memory on Linux x64, a fixed amount, not critical (L-11) |
| AC-48 | Performance is compared with v0.4.0 under representative integration workloads. | Yes | PASS | Five pairs per target with and without Git activity, integration workloads, S-11 and S-13 ([Performance](#performance)) |
| AC-49 | The generic integration API is qualified on all five distribution targets. | Yes | PASS | S-13 and the integration measurements on the five targets; release build check on the five targets (CI [47855959380](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47855959380)) and on each published archive (release run [47871468143](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47871468143), five jobs “Use the published release through its integration API”; again on Windows with the downloaded archive) |
| AC-50 | Integration-specific platform and agent-version limitations are accurately documented. | Yes | PASS | Agent table with versions and systems; [platform-support.md](docs/platform-support.md#integrations); L-01 to L-04 |
| AC-51 | New interface features receive keyboard and automated accessibility checks. | Yes | PASS | axe (WCAG 2.1 A and AA) on each new view and dialog and a keyboard-only step in the end-to-end test, Chromium and Firefox on three systems; F-12 documented |
| AC-52 | Installation, upgrade and uninstallation remain functional on all five distribution targets. | Yes | PASS | Installer tests on the five targets, updating from v0.4.0 and v0.3.0 (CI [47855959380](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47855959380), release [47871468143](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47871468143) before publication); the public installation commands after publication (the one-line installers of the README with the published 0.5.0: sh on Linux x64, Linux ARM64, macOS Apple silicon and macOS Intel, Windows PowerShell 5.1 and PowerShell 7 on Windows; each installed, started and uninstalled it) |
| AC-53 | Published SDK packages are usable and their distribution status is accurately documented. | Yes | PASS | `agent-bridge-sdk-0.5.0.crate` and `agent-bridge-sdk-0.5.0.tgz` attached to the release, listed in `SHA256SUMS` and attested; each used from a project of its own against the published Linux binary (release run [47871468143](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47871468143)); [sdk-rust.md](docs/sdk-rust.md), [sdk-typescript.md](docs/sdk-typescript.md) and the CHANGELOG say they are release files, not published on crates.io or npm (L-09) |
| AC-54 | Release artifacts and checksums carry verified provenance attestations. | Yes | PASS | `SHA256SUMS` covers the seven files; `gh attestation verify` succeeds for the eight files (the seven and `SHA256SUMS`) in the release workflow and again after download; each attestation names `.github/workflows/release.yml`, `refs/tags/v0.5.0` and commit `4019758` |
| AC-55 | All new commits comply with the requested Git attribution rules. | Yes | PASS | The 42 commits from `023c6a0` to `4019758` and the commits made after publication, which record F-15 in the audit and add this report, all authored and committed by `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>`; no trailer; no message mentions a generator or an assistant ([Git audit](#git-audit)) |
| AC-56 | Release tag, source commit, binary versions and provenance are consistent. | Yes | PASS | Annotated tag `v0.5.0` (object `272947f`) on `4019758`, the commit CI and the last runtime qualification ran on; `Cargo.toml`, `web/package.json` and `sdk/typescript/package.json` say 0.5.0; each published binary prints `agent-bridge 0.5.0` (release run, and again on Windows); the attestations name the tag and that commit |
| AC-57 | Extensibility introduces no telemetry, remote service requirement or automatic agent orchestration. | Yes | PASS | No outgoing connection beyond the loopback interface (the SDKs and the adapter client accept loopback addresses only); nothing downloaded; no route or rule starts, answers or approves an agent |
| AC-58 | Remaining limitations and unresolved findings are accurately documented. | Yes | PASS | [Audit](docs/v0.5.0-audit.md): F-01 to F-15 with outcomes, L-01 to L-13; CHANGELOG known limitations; this report |

## Platform qualification

| Target | Build and smoke test | Rust tests | Release build check | Git qualification | Runtime scenarios, S-13 | Browser end-to-end | Performance and integration measurements | Installers | After publication |
|---|---|---|---|---|---|---|---|---|---|
| Windows x86_64 | Yes | All | Yes | Yes | Yes | Chromium, Firefox | Yes | Yes | Yes: public installer (PowerShell 5.1 and 7), integration API check, example adapter; again locally |
| Linux x86_64 | Yes | All | Yes | Yes | Yes | Chromium, Firefox | Yes | Yes | Yes: public installer, integration API check, example adapter, published SDKs |
| Linux ARM64 | Yes | Git and PTY crates, daemon working tree and supervision tests | Yes | Yes | Yes | — | Yes | Yes | Yes: public installer, integration API check, example adapter |
| macOS Apple silicon | Yes | All | Yes | Yes, also with Apple's Git | Yes | Chromium, Firefox | Yes | Yes | Yes: public installer, integration API check, example adapter |
| macOS Intel | Yes | Git and PTY crates, daemon working tree and supervision tests | Yes | Yes, also with Apple's Git | Yes | — | Yes | Yes | Yes: public installer, integration API check, example adapter |

The generic integration API (tokens, scopes, reads, limits, streams, revocation, adapter events, the hook command) is qualified on the five targets by S-13, the integration measurements and the release build check. The SDKs are tested on Windows, Linux x64 and macOS Apple silicon. Real agents were run on Windows 11 only ([platform-support.md](docs/platform-support.md#integrations)).

## Installer qualification

The installer suites (`tests/installers`: installation, update, reinstallation, downgrade, uninstallation, concurrency, recovery and the installer contract) ran in CI [47855959380](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47855959380) on the five targets with the candidate, and in the Release run [47871468143](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47871468143) on the archives that were then published (124 tests per configuration on Linux and macOS, 124 and 110 on Windows with Windows PowerShell 5.1 and PowerShell 7; none failed; the skipped ones belong to another system or shell). Both update the published v0.3.0 to 0.5.0 and keep every piece of user data, and update the published v0.4.0 to 0.5.0, then reinstall, refuse a downgrade unless it is allowed, downgrade when it is, and uninstall while keeping the data directory.

After publication, the Release run's last jobs used the published release:

| Check | Windows x86_64 | Linux x86_64 | Linux ARM64 | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Public one-line installer: download, install, start, uninstall 0.5.0 | Pass (PowerShell 5.1 and 7) | Pass | Pass | Pass | Pass |
| `scripts/published-check.mjs` on the published archive: version, upgrade of a v0.4.0 database after a backup, token, scopes, browser refusal, revocation and stream end, command line, profiles, stop | 8 of 8 | 8 of 8 | 8 of 8 | 8 of 8 | 8 of 8 |
| Example adapter on the published archive | Pass | Pass | Pass | Pass | Pass |
| Published SDK packages against the published binary | | Rust and TypeScript: pass | | | |

On Windows, the files were downloaded again into an empty folder: `sha256sum -c SHA256SUMS` passed for the seven files, `gh attestation verify` for the eight, and the published `agent-bridge.exe`, run from that folder without installing it, printed `agent-bridge 0.5.0`, passed the eight steps of `scripts/published-check.mjs` and the example adapter check. The published v0.4.0 then refused the upgraded database (“the database uses schema version 5, but this version of Agent Bridge supports up to 4”) and left it byte-identical; the schema 4 backup was there.

## Git audit

| Item | Value |
|---|---|
| Identity | `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>`, the identity configured in the repository; it was not changed |
| New commits | 42 from `023c6a0` (the v0.4.0 delivery report, `main` before this version) to `4019758`, listed below, then the commits made after publication, which record F-15 in the audit and add this report; every one authored and committed by that identity, none signed |
| AI co-authors | none: no `Co-authored-by` or other trailer, and no message mentions a generator or an assistant (`git log --format=%B 023c6a0..4019758` and `--format=%(trailers)`) |
| Final `main` | `4019758`, fast-forwarded from `023c6a0` without force, then the commits made after publication, which record F-15 in the audit and add this report |
| History | `023c6a0` is an ancestor of `4019758` (`git merge-base --is-ancestor`); nothing published was rewritten |
| Tags | `v0.1.0` to `v0.4.0` unchanged (same objects as before the work); `v0.5.0` is a new annotated tag |
| Branches | `agent-supervision`, `git-integration`, `release-v0.2.0` and `v0.2.2` unchanged; work branch `extensibility` |

- `6d754b8` Bound pending supervision events and save notifications with them
- `5961fa1` Limit outstanding Git reads
- `36a610d` Coordinate desktop notifications across tabs
- `865252c` Add the integration API, scoped tokens and agent adapters
- `384155c` Add the Rust SDK and integration commands to the CLI
- `600a444` Describe the integration API in OpenAPI and check it against the daemon
- `a093a69` Add the TypeScript SDK
- `8ad333e` Add a custom adapter example and commands to register integrations
- `c55117d` Open a dialog started from another one outside its form
- `9e53064` Manage integrations, API tokens and portable profiles from the interface
- `239b797` Upgrade a database written by v0.4.0 in the migration tests
- `b941a4f` Name an adapter whose name already says adapter only once
- `4f5d2fc` Mark the Codex and OpenCode adapters with what was tested on the real agents
- `6905c67` End event subscriptions of clients that stop reading
- `139bb82` Check that nothing a hook receives is stored or logged
- `837e49d` Check both SDK packages from projects of their own
- `38eed1b` Update from v0.4.0 and v0.3.0 in the installer tests
- `a646e14` Measure terminal output under integration load (S-13)
- `06aabc9` Attach both SDK packages to the release and check them once published
- `707bb47` Version 0.5.0
- `eaf7b4f` Check that a hook returns at once whatever state Agent Bridge is in
- `bf3ef7e` List the scopes a token can be given with token scopes
- `acf2944` Check every route against a token holding each other scope
- `3c7c7e7` Change the last character of a token for real when tampering with it
- `fbddd76` Document integrations, adapters, SDKs and the v0.5.0 audit
- `3068e11` Check that an expired token is refused and listed as expired
- `f7c5e9d` Describe v0.5.0 in the changelog, the README and the existing docs
- `470d05b` Measure what the integration API costs against v0.4.0
- `df0c659` Add screenshots of the integration views taken with the release candidate
- `45c2cb4` Make two timing-sensitive tests independent of runner load
- `9642473` Document the integration measurements and the two test findings of the qualification
- `a516f5b` Wait for the fixture to finish writing its file in G-06
- `2cc47e7` Check the integration, token and profile views from the keyboard alone
- `d905d58` Wait a moment before retrying a quick reload Chromium refused
- `5cd8552` Record the comparison with v0.4.0 and the cost of the integration API
- `8cd4a9d` Update the test counts and record the last findings of the qualification
- `1f4057e` Check the release build and the published archives through the integration API on every target
- `fb90535` List every adapter event type in the changelog
- `713cd6e` Check only the exit notification in the notification center too in SUP-16
- `3841a8d` Record the second check of SUP-16 in the audit
- `4571978` Wait for the first window's workspace to be saved before opening a second one
- `4019758` Record the second-window workspace race in the audit
- then, after publication, the commits made after publication, which record F-15 in the audit and add this report

## Release

| Item | Value |
|---|---|
| Release commit | `4019758` (“Record the second-window workspace race in the audit”), the tagged commit, on which CI run [47855959380](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47855959380) passed 23 of 23 jobs (one job, never given a macOS runner by GitHub, was run again) and the runtime qualification [47855966255](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47855966255) 8 of 8 |
| Final `main` | `4019758` at publication, fast-forwarded from `023c6a0` without force; then the commits made after publication, which record F-15 in the audit and add this report |
| Tag | `v0.5.0`, annotated (object `272947f`), “Agent Bridge v0.5.0 — Extensibility”, on `4019758`, tagged by `OmegaMc1331` |
| Release | [Agent Bridge v0.5.0 — Extensibility](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.5.0), published 2026-12-07 by the Release workflow, not a draft or a prerelease, marked latest; notes taken from the CHANGELOG |
| Workflow | Release run [47871468143](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47871468143), 26 of 26 jobs: web interface, five builds with smoke tests, the macOS Intel build run on an Intel runner, SDK packages, installers on the five archives with updates from the published v0.4.0 and v0.3.0, publication, verification of the published files and their provenance, the published SDK packages, the integration API on the five published archives, the public installers on the five targets |
| Archives | `agent-bridge-v0.5.0-x86_64-pc-windows-msvc.zip`, `-x86_64-unknown-linux-gnu.tar.gz`, `-aarch64-unknown-linux-gnu.tar.gz`, `-x86_64-apple-darwin.tar.gz`, `-aarch64-apple-darwin.tar.gz` |
| SDK packages | `agent-bridge-sdk-0.5.0.crate`, `agent-bridge-sdk-0.5.0.tgz` (release files only) |
| SHA-256 | `59ab0304…fe94` Windows x86_64, `c29cb9c7…2371` Linux x86_64, `7e0ab40f…d6ae` Linux ARM64, `73a9290f…c55a` macOS Intel, `a9fcc3e5…0dea` macOS Apple silicon, `1183f82c…486f` Rust SDK, `eae597cc…db67` TypeScript SDK, `03cece69…74fe` `SHA256SUMS` |
| Checksums | `sha256sum -c SHA256SUMS`: seven files OK |
| Provenance | One SLSA provenance v1 attestation per file and for `SHA256SUMS`, verified with `gh attestation verify` (repository, `refs/tags/v0.5.0`, `release.yml`), source commit `4019758` |
| Versions | `agent-bridge 0.5.0` on each target in the release run; the downloaded Windows binary prints the same |
| Public installation | the one-line commands of the README installed, started and uninstalled 0.5.0 on the five targets |
| Upgrade | a v0.4.0 database upgraded by each published binary after a backup, its project and sessions kept; the published v0.4.0 and v0.3.0 updated to 0.5.0 by the installers with every piece of user data; v0.4.0 refuses the upgraded database without touching it |
| Previous releases | v0.1.0 to v0.4.0 still published, each with its six files, none modified after its publication date |
| References | tags `v0.1.0` to `v0.4.0` and branches `agent-supervision`, `git-integration`, `release-v0.2.0` and `v0.2.2` point where they did before the release; `main` moved forward from `023c6a0` to `4019758`, then with the commits made after publication, which record F-15 in the audit and add this report |

## Known limitations

From the [audit](docs/v0.5.0-audit.md#known-limitations):

- **L-01.** Only the Claude Code adapter is fully qualified, with Claude Code 2.1.337 on Windows 11. Codex (0.174.0) and OpenCode (1.19.4) are experimental.
- **L-02.** No adapter for Gemini CLI: it was not installed on the qualification machine.
- **L-03.** OpenCode installs about 62 MB of packages into the configuration folder Agent Bridge gives it, and they stay after the adapter is turned off.
- **L-04.** Real agents were run on Windows only; the protocol, the hook command and the example adapter are tested on the five targets with a synthetic agent.
- **L-05.** An adapter credential is visible to every process the agent starts.
- **L-06.** Tokens do not protect against programs running under your own account, which can read the data folder.
- **L-07.** Event streams deliver at least once; adapter events that cannot be sent are lost.
- **L-08.** The checks that keep secrets out of exported profiles recognise common forms only.
- **L-09.** The SDKs are distributed as release files, not through crates.io or npm.
- **L-10.** The limitations of v0.4.0 not changed by this version remain, including the Windows slowdown under continuous Git reads (S-11 2.4 to 3.1 times on the hosted runner).
- **L-11.** On Linux x64 the daemon uses about 1.6 MiB more memory than v0.4.0 at idle and with up to four sessions, executable pages of its larger binary.
- **L-12.** The field meant to receive the focus when a dialog opens does not get it; the Close button does, and `Tab` reaches the field next.
- **L-13.** After the daemon restarts, a terminal view can stay on “Connection lost. Reconnecting…” although the page is connected and the sidebar shows the session's state; seen once, in Firefox on macOS, in CI (F-15). Reloading the page opens a new connection.

## Final verdict

**GO WITH DOCUMENTED LIMITATIONS.** The verdict rests on the critical acceptance criteria: all 57 pass, with the evidence above, and AC-30 too. The four suspected defects of v0.4.0 are fixed with tests that fail without the fixes. The integration API is local, versioned, read only except for adapter events, described by an OpenAPI file checked against the daemon, and protected by scoped tokens whose revocation ends open streams. Claude Code is fully qualified with a real installation on Windows; Codex CLI and OpenCode are shipped as experimental, and Gemini CLI is not shipped as an adapter. The SDKs work from projects of their own, also as published. A v0.4.0 database is upgraded after a backup without losing a row. S-01 to S-13 pass on the five targets, and the comparison with v0.4.0 finds one regression, 1.6 MiB of memory on Linux x64 (L-11). CI (23 of 23 jobs) and the runtime qualification (8 of 8) ran on the tagged commit, and the release (26 of 26) produced five archives and two SDK packages with checksums and verified provenance, checked again after publication. What remains is documented rather than hidden: only Claude Code is fully qualified and real agents ran on Windows only (L-01, L-04), Linux x64 memory (L-11), the dialog focus (L-12), and a terminal view seen once waiting to reconnect after a daemon restart in Firefox on macOS (L-13, F-15). No critical defect is known.

## Next version readiness

**Ready for the next version.** `main` is at the published v0.5.0 plus this report; CI, the runtime qualification and the release pass, and no known defect blocks further work. Nothing of the next version was started. Points to carry into it, none of them blocking: qualify Codex CLI and OpenCode with real installations and on more systems (L-01, L-04); add an adapter for Gemini CLI once it can be qualified (L-02); set a time limit on a terminal connection attempt so a view cannot wait indefinitely after a restart (L-13, F-15); give a dialog's first field the focus when it opens (L-12); measure again the Linux x64 memory difference (L-11).
