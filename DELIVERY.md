# Agent Bridge v0.5.1 — Delivery report

Release: **Agent Bridge v0.5.1 — Integration & Security Hardening**. A corrective release of v0.5.0: event streams follow their token at every step, tokens limited to some resources learn nothing of the rest, profile export no longer guesses what is secret, a terminal view never waits for ever on a connection, and dialogs open where the keyboard is expected. No feature was added beyond what the fixes needed.

## Executive summary

- **Fixed, each with a test that fails without the fix:** terminal connection attempts without deadlines (F-01, the v0.5.0 F-15); event streams that went on replaying, and handed over what they had queued, after their token was revoked (F-02); streams of an expired token that lasted up to a minute (F-03); a token limited to one run that still saw its session's later runs (F-06); dialogs that opened on their Close button (F-08); pages of the largest size that said no page followed (N-01); refusals answered with a reset connection (N-03).
- **Found and fixed during qualification:** the new retention gap check could miss events removed between its two reads and skip them silently (N-05), seen once when HARD-14 failed on Linux ARM64 and reproduced by pausing between the reads; the range and the page are now read from one snapshot. The samples of the two-hour S-14 runs, which passed, showed the daemon working harder as its history grew: every session list read the runs of all deleted sessions (N-06, since v0.4.0, 55 ms per list at the history's limit) and the journal's range was read by scanning it (N-07). Both now go through indexes. An end-to-end test on macOS met `agent-bridge start` failing right after a crash while the crashed daemon was still exiting (N-08, since v0.1.0); the start now launches a daemon once the lock is free. The reload test in Firefox on macOS met a tab opened just before a reload missing after it: Firefox cancels a leaving page's save before the page hands its pending save over, and the page then had nothing to hand over (N-09, since v0.2.0); a save that did not reach the daemon is now handed over too. Investigating it showed a second defect: when the page's event connection came back, the workspace it read again replaced a change not yet saved, which the save then wrote back to the daemon (N-10, since v0.2.0); such a change, and a workspace newer than the one read, are now kept.
- **Fixed by design change:** profile export holds no variable value, no argument and no program path unless the user picks them, whatever they look like (F-04); tokens limited to some resources page events by id and never see the journal's global sequence, through version 1.1 of the integration API (F-05); the rate limiter forgets a caller's bucket as soon as it is full again (F-07).
- **Dependency:** serde_json 1.0.157 fixes RUSTSEC-2026-0649 and RUSTSEC-2026-0650, found by the dependency audit added to CI in this release (N-04).
- **Established and documented, no product change:** the Codex and OpenCode adapters stay experimental after real runs (F-09, F-10); the Windows slowdown under Git reads is not a regression and follows Git process launches (F-11); the Linux x64 idle memory increase is executable pages (F-12); deleted data can stay in SQLite's free space (N-02).
- **Qualification:** on the released product code `0563114`: CI [48080960620](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48080960620), 24 of 24 jobs; runtime qualifications [48082503476](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48082503476) and [48126956275](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48126956275); S-14 in [48092000913](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48092000913), on the five targets. HARD-01 to HARD-32 pass, except the native Codex and OpenCode runs (experimental, documented). S-14 passes for two hours on Windows, Linux x64 and macOS Apple silicon and 30 minutes on Linux ARM64 and macOS Intel. Every earlier suite passes, and no performance difference meets the regression test. CI passed again on the release commit `97f35cc`, and the release run published five archives and two SDK packages, verified on the published files.
- **Verdict:** GO WITH DOCUMENTED LIMITATIONS; [v0.5.1 is published](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.5.1).

## Baseline

| Item | Value |
|---|---|
| Previous release | [Agent Bridge v0.5.0 — Extensibility](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.5.0), release commit `4019758`, annotated tag object `272947f` |
| `main` before this version | `2532089` (v0.5.0 plus its delivery report) |
| Work branch | `hardening`, from `2532089` |
| Starting findings | F-01 to F-12, each confirmed or ruled out before anything changed; N-01 to N-10 found on the way ([audit](docs/v0.5.1-audit.md)) |
| Released product code | `0563114`, qualified; release commit `97f35cc`, the same product code with the S-14 harness corrections and the documentation |
| Release | `v0.5.1`, annotated tag object `5ff067b` on `97f35cc`, published 2026-12-08 |
| Schema | 5, unchanged |

## Findings

How each was established: **reproduced** (a test made it happen on the v0.5.0 code), **confirmed by reading**, **measured**, **ruled out**, **documented**. Details in the [audit](docs/v0.5.1-audit.md#summary-of-findings).

| Finding | Evidence | Severity | Root cause | Fix | Status |
|---|---|---|---|---|---|
| F-01 Terminal reconnection pending for ever | Reproduced: 7 of 9 new connection unit tests fail on v0.5.0 | High | An attempt had no deadline and no handler for a socket failing before it opened | Three stages with deadlines (5 s, 5 s, 10 s), one attempt at a time, abandoned attempts closed and ignored, bounded backoff | Fixed |
| F-02 Revocation during replay | Reproduced: HARD-09, HARD-11 fail on v0.5.0 | High | The stream watched revocation only after the replay; queued events were sent after it | Revocation watched before the token is checked again; checks before queueing and before handing over; queue dropped at the end | Fixed |
| F-03 Expired tokens keep streams | Reproduced: HARD-12, HARD-13 fail on v0.5.0 (up to 60 s, not indefinitely) | High | Expiry checked by a sweep once a minute; a stream waiting on a full queue looked at nothing else | Each stream of an expiring token wakes at its expiry, rereading the clock at least every second | Fixed |
| F-04 Export redaction by heuristics | Confirmed by reading; reproduced by HARD-16 | High | Only values that looked secret were left out | Portable export by default (no value, argument or path); custom export of picked fields, previewed as the file | Fixed |
| F-05 Global sequence to scoped tokens | Confirmed by reading; HARD-20 | Medium | Pages, streams and notifications carried global sequences and bounds | API 1.1: scoped tokens page by id, get no sequence, must ask for 1.1 | Fixed |
| F-06 Run token sees later runs | Reproduced: HARD-23 fails without the fix | High | Session views were checked against the session, not the run | Session, metrics and later runs answer `404` once a later run exists | Fixed |
| F-07 Rate buckets kept | Confirmed by reading; not a leak | Medium | Buckets forgotten only past 1,024 and idle 60 s | Forgotten when full again, swept every second; counts in status | Changed |
| F-08 Dialog focus on Close | Reproduced: 7 of 8 new dialog tests fail on v0.5.0 | Low | The dialog focused its first focusable element | First field, Cancel for destructive confirmations, title for information | Fixed |
| F-09 Codex never reported a real turn | Real run, Codex 0.174.0: usage limit refused the prompt | High | No completed turn, so no `notify` | None possible without spending | Documented, experimental |
| F-10 OpenCode reports little | Real run, OpenCode 1.19.4: start, turn start, turn end | High | OpenCode 1.19.4 gives plugins no event at exit; packages installed by OpenCode | None in Agent Bridge | Documented, experimental |
| F-11 Windows slowdown under Git | Measured: 2.99 (v0.5.1) vs 2.75 (v0.5.0) on the hosted runner, 2.88 vs 2.70 in twelve more pairs; affinity, worker and cached-read experiments | Medium | Follows Git process launches on Windows; the part of the launch was not identified | None: no cause to remove | Documented |
| F-12 Linux x64 idle memory | Measured: anonymous memory 5.95 → 5.9 MiB, file pages 10.65 → 10.9 MiB | Low | Pages of the larger executable | None | Explained |
| N-01 Full pages said no more | Found by S-14; two tests fail without the fix | Medium | Storage capped the extra row | Storage allows it | Fixed |
| N-02 Bytes left in SQLite free space | Found in the adapter runs | Low | SQLite reuses free pages later | Documented; `secure_delete` would not cover the log and backups | Documented |
| N-03 Refusals reset | Found by EXT-10; test fails without the fix | Low | Refused before reading the body | Body read (bounded) first | Fixed |
| N-04 serde_json advisories | `cargo audit`, CI 47965194802 | Medium | serde_json 1.0.154 | 1.0.157; yanked pin-project-lite and sha2 replaced | Fixed |
| N-05 Retention gap missed between two reads | HARD-14 failed once on Linux ARM64 (qualification 47984008786); reproduced by a 300 ms pause between the reads (jump from 3,000 to 28,003, no notice) | Medium | The oldest event kept and the next page were read in two queries | Both read in one read transaction; the same pause gives one `retention_gap` notice and no jump | Fixed |
| N-06 Session lists slowed with the history | The samples of S-14, which passed: in the minutes that saturate the read limits, daemon processor use grew steadily over two hours and through both restarts (55% → 198% on Linux x64, 100% → 217% on Windows). Measured on a release build: a list took 0.62 ms with no old run, 3.85 ms with the 565 S-14 leaves, 55 ms with 10,000; v0.5.0 the same | Medium | The latest run of every session that ever ran was read, deleted sessions included, then filtered (since v0.4.0) | Only the runs of existing sessions are read, through the index of runs; a test fails without the fix | Fixed in `13cfe60` |
| N-07 The journal's range was read by scanning it | Found with N-06: opening a stream 0.68 → 2.66 ms and an API 1.0 page 0.67 → 3.30 ms with 50,000 events; SQLite plans `MIN` and `MAX` in one statement as a scan | Low | One statement for both values; v0.5.1 also reads the range in every stream catch-up | A subquery for each value, no count; a test of the query plan fails without the fix | Fixed in `13cfe60` |
| N-08 A start right after a crash could fail | The end-to-end test of a crashed daemon, once on macOS in Chromium (qualification 48049746119): "Agent Bridge stopped while it was starting". Reproduced on Windows by holding the instance lock for a second after the kill: 5 failures out of 5 | Low | The start waited for the process holding the lock to answer and gave up when it let go (since v0.1.0) | Once the lock is free a daemon is started; a CLI test fails without the fix; the reproduction starts one 5 times out of 5 | Fixed in `efd814c` |
| N-09 A workspace change made just before leaving the page could be lost in Firefox | The reload test, once on macOS in Firefox (qualification 48053859438): a tab opened about 100 ms before five quick reloads was missing after them, and no save had reached the daemon. Reproduced on Windows in Firefox by reloading 330 ms after a change: the save cancelled (`NS_BINDING_ABORTED`) or never sent, 2 changes lost out of 12 | Low | Firefox cancels a leaving page's requests before `pagehide`; the failed save was ignored and nothing was left to hand over (since v0.2.0) | A save that did not reach the daemon is handed over when the page is left; a unit test fails without the fix; the reproduction lost nothing in 48 reloads in Firefox and 16 in Chromium | Fixed in `59a4399` |
| N-10 A workspace change made just before the event connection dropped was undone | Found while investigating N-09. Reproduced in Chromium on Windows by dropping the page's event connection right after a session was opened in a new tab: the change lost on the page and on the daemon 8 times out of 8 | Low | When the connection came back the page read everything again and the workspace read replaced a change not yet saved; the save then wrote the former workspace back (since v0.2.0) | A change the daemon does not have yet, and a workspace newer than the one read, are kept; a unit test and a new end-to-end test fail without the fix in both browsers; nothing lost in 20 rounds per browser | Fixed in `0563114` |

## Terminal recovery

A terminal view connects in three stages, each with a deadline: opening (5 s), attaching (5 s, until the daemon accepts the token and registers the client) and synchronizing (10 s, until the first snapshot is written). An attempt that misses a deadline, fails or closes is abandoned: its socket is closed, its timers cancelled, and anything it does later is ignored, so it can neither change the terminal nor keep control. One attempt runs at a time; retries wait 0.25 s, doubling up to 5 s, and the view tries at once when the page reaches the daemon again. A session that ended or was interrupted while the view was away is shown as it is and never relaunched; its history is kept. See [terminal recovery](docs/terminal-recovery.md).

Tests: nine unit tests of the connection (seven fail with the v0.5.0 code) and four end-to-end tests in Chromium and Firefox on Windows, Linux x64 and macOS Apple silicon, including a hundred dropped connections that each come back one at a time with input delivered once, and a daemon restart during an attempt (HARD-01 to HARD-07).

## SSE security

A stream subscribes to its token's revocation before it checks the token again, checks it before each event it queues and before each event it hands over, during a replay too and while the client is not reading, and drops what is queued when it ends. A revoked token's streams end at once with `token_revoked`; an expiring token's streams wake at the expiry time and end within about a second with `token_expired`, quiet or busy; a client that does not read for 60 seconds gets `too_slow`. A replay that cannot read the journal ends with `resync_required` (`read_failed`) instead of claiming success, and events deleted by retention during a replay are reported (`retention_gap`): the oldest event kept and each page are read from one snapshot, so a deletion between the two cannot go unnoticed (N-05). Delivery is at least once; what was handed to the connection before the end may still reach the client, and nothing already sent is recalled. See [event stream security](docs/event-stream-security.md). Tests: HARD-08 to HARD-15.

## Resource isolation

Every route was already tried against every scope and resource limit in v0.5.0 (EXT-05 to EXT-07). v0.5.1 adds projects that share one repository, where each project's token sees its project's working trees, sessions, events and notifications only (HARD-22), and a token limited to one run, which loses the session, its metrics and later runs once the session starts another run, while its own run's events stay readable (HARD-23). Scoped tokens get no global sequence, bound or count, and a cursor is an event id checked against the token on every use: malformed, altered, foreign and removed cursors are refused with `invalid_cursor` or `cursor_unknown` and never widen access (HARD-20, HARD-21). What remains observable (timing of a token's own events) is in [event stream security](docs/event-stream-security.md#what-remains-observable).

## Profile privacy

The default export is portable: variable names without values, no arguments, the program by its file name. A custom export holds exactly the fields the user picks (arguments, values, the full program path, the adapter), none preselected, and the dialog and `agent-bridge profiles export --custom` show the file exactly as it will be written before writing it (HARD-16 to HARD-18). An imported profile never runs, installs or downloads anything; it stays unreviewed until reviewed, the review covers the version shown (`updated_at`), and changing what it runs needs a new review (HARD-19). Synthetic secrets of every form the brief lists (short, with spaces, multiline, in URLs, bare arguments, unrecognisable names, personal paths) are absent from the default export. See [profile format](docs/profile-format.md).

## API and SDK compatibility

Version 1.1 of the integration API is asked for with `Agent-Bridge-API-Version: 1.1`; version 1.0 is unchanged for tokens with all projects. Tokens limited to some resources must use 1.1 for events, notifications and streams; a 1.0 request from one gets `400 api_version_required` naming the header. The OpenAPI document, both SDKs, the command line and the docs describe 1.1. The published v0.5.0 SDK packages were run against the candidate: they keep working with a token for all projects and get the clear refusal with a scoped token; the v0.5.1 packages run from projects of their own on three systems (HARD-31). See [integration API](docs/integration-api.md#version-11).

## Native adapters

| Agent | Version | Platform | Native events observed | Qualification | Status |
|---|---|---|---|---|---|
| Claude Code | 2.1.339 (2.1.337 in v0.5.0) | Windows 11 | connected, turn started, completed, approval requested and resolved, disconnected | Real interaction again with v0.5.1; attribution to the right run, turning off while running, privacy, configuration unchanged (HARD-29) | Stable |
| Codex CLI | 0.174.0 | Windows 11 | none: the account's usage limit refused the prompt, so no turn completed | Launched with the adapter's `notify`; configuration unchanged; no credit spent (HARD-27) | Experimental |
| OpenCode | 1.19.4 | Windows 11 | connected, turn started, turn completed (an interrupted turn reported as completed) | No model answered (free limits); nothing at exit, which OpenCode 1.19.4 does not tell plugins; configuration unchanged (HARD-28) | Experimental |

The prompts were the shortest that could cause an event; no transcript was kept and no model was paid for. OpenCode appended the two prompts of its first session to its own prompt history and rewrote its `model.json`, as it does for any use. See [agent integrations](docs/agent-integrations.md).

## Accessibility

Dialogs open on their first field, a destructive confirmation on Cancel, an information dialog on its title; `Tab` and `Shift+Tab` stay inside, `Escape` closes, and focus returns to what opened the dialog, also for a dialog opened from another (HARD-26). The end-to-end accessibility audit (axe) of the integration views passes in Chromium and Firefox. No conformance level is claimed.

## Security audit

Modified components were reviewed against §24 of the brief; every point below is backed by a test or a reading of the code named in the [audit](docs/v0.5.1-audit.md) and [security](docs/security.md#hardening-v051).

| Area | Result |
|---|---|
| HTTP and WebSocket authentication, owner vs integration API | Unchanged in v0.5.1; covered by EXT-01 and the existing security checks |
| Revocation and expiry | Fixed (F-02, F-03); HARD-08 to HARD-13 |
| Replay integrity | Events removed during a replay always reported (F-02's work, N-05 found and fixed during qualification); HARD-14, HARD-15 |
| Permissions, scopes, resource isolation | Fixed (F-05, F-06); HARD-20 to HARD-23, EXT-05 to EXT-07 |
| Input validation and cursors | Malformed and altered cursors and filters refused; HARD-21 |
| Host, Origin, DNS rebinding, CORS, CSP | Unchanged; EXT-01 and the security checks pass; no CORS header is ever sent |
| Secret storage | Unchanged: token secrets as SHA-256 digests, credentials in memory |
| Logs, events, notifications, exports | Synthetic secrets absent (EXT-24, HARD-16); deleted data can remain in SQLite free space (N-02, documented) |
| Rust dependencies | `cargo audit` 0.23.0 in CI 48080960620 on the released code, RustSec database of 2026-12-08 (1,629 advisories), 259 crates: no vulnerability after serde_json 1.0.157 (N-04). One warning: unsafe-libyaml unmaintained (RUSTSEC-2024-0449), through serde_yaml in the daemon's tests only, not shipped |
| JavaScript dependencies | `npm audit` (Node.js 24.22.3) in the same run: 0 vulnerabilities in the web interface and the TypeScript SDK |
| GitHub Actions | Read-only token by default; write and attestation permissions only in the release's publish job; no `pull_request_target`; no secret other than the job's own token. Residual, unchanged from earlier versions: actions pinned by version tag rather than commit, and one dispatch input of the qualification expanded in a shell line, which only people with write access can dispatch |

No applicable critical vulnerability remains. Whether a request to Agent Bridge could reach the serde_json flaws was not examined; the update removes the question.

## Hardening qualification

Each scenario is written out in [the qualification record](docs/v0.5.1-qualification.md#hard-scenarios) with its preconditions, fixture, actions, expected and actual results, status, evidence, tested commits and platforms. "With v0.5.0" says what the test does against the v0.5.0 code where that was run. The Rust daemon tests run in CI on Linux x64, Windows and macOS Apple silicon and in the runtime qualification on the five targets; the web unit tests in CI on Linux; the end-to-end suite in CI on Windows, Linux x64 and macOS Apple silicon, in Chromium and Firefox. On the released product code `0563114`: CI [48080960620](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48080960620) and runtime qualifications [48082503476](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48082503476), [48126956275](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48126956275) (macOS Apple silicon) and [48092000913](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48092000913) (S-14).

| Scenario | Status | With v0.5.0 | Where | Main evidence |
|---|---|---|---|---|
| HARD-01 WebSocket connection never opens | PASS | Fails (waits for ever) | Unit; end-to-end on 3 systems, 2 browsers | `connection.test.ts`, `terminal-recovery.spec.ts` |
| HARD-02 WebSocket authentication never completes | PASS | Fails | As HARD-01 | The same |
| HARD-03 Initial terminal synchronization stalls | PASS | Fails | As HARD-01 | The same |
| HARD-04 Daemon restart during connection attempt | PASS | Not run | As HARD-01 | "a daemon restart during an attempt ends in the interrupted session, never relaunched" |
| HARD-05 Late callback from an obsolete connection | PASS | Fails | Unit (Linux) | `connection.test.ts` |
| HARD-06 Repeated reconnections with bounded resources | PASS | Not run | As HARD-01 | A hundred dropped connections, one client at the end |
| HARD-07 Interrupted session state reconciliation | PASS | Not run | As HARD-01 | `terminal-recovery.spec.ts`, `reconnect.spec.ts` |
| HARD-08 SSE revocation before historical replay | PASS | Passes (guard) | Daemon, 5 targets | `hard08_…` |
| HARD-09 SSE revocation during historical replay | PASS | Fails (whole replay sent) | Daemon, 5 targets | `hard09_revoking_a_token_during_replay_stops_the_replay` |
| HARD-10 SSE revocation between replay and live delivery | PASS | Passes | Daemon, 5 targets | `hard10_…` |
| HARD-11 SSE revocation while the consumer is stalled | PASS | Fails (slot kept up to 60 s) | Daemon, 5 targets | `hard11_…` |
| HARD-12 Silent SSE subscription expiration | PASS | Fails (up to 60 s) | Daemon, 5 targets | `hard12_…` |
| HARD-13 SSE expiration during continuous delivery | PASS | Fails | Daemon, 5 targets | `hard13_…` |
| HARD-14 Retention gap during historical replay | PASS | Fails (gap not reported) | Daemon, 5 targets | `hard14_…`; failed once on `58c6edb` on Linux ARM64, which found N-05, fixed in `60964b9` |
| HARD-15 SSE recovery after database read failure | PASS | Fails (stream never ends) | Daemon, 5 targets | `hard15_…` |
| HARD-16 Default profile export with arbitrary synthetic secrets | PASS | Fails (values exported) | Daemon, 5 targets; published archives | `hard16_…`; `scripts/published-check.mjs` |
| HARD-17 Explicit selection of portable profile fields | PASS | New | Daemon, 5 targets; web unit | `hard17_…`, `integrations.test.tsx` |
| HARD-18 Export preview matches the final file | PASS | New | Daemon, 5 targets | `hard18_the_preview_is_the_file_in_both_modes` |
| HARD-19 Imported profile review and execution safeguards | PASS | Not run | Daemon, 5 targets | `hard19_an_imported_profile_runs_only_as_reviewed` |
| HARD-20 Scoped event pagination without global metadata leakage | PASS | Fails (global sequence and `latest`) | Daemon, 5 targets; published archives | `hard20_…` |
| HARD-21 Invalid, altered and mismatched cursors | PASS | New | Daemon, 5 targets | `hard21_cursors_a_token_cannot_use_are_refused` |
| HARD-22 Cross-project and shared-repository isolation | PASS | Not run | Daemon, 5 targets | `hard22_projects_that_share_a_repository_stay_apart` |
| HARD-23 Execution-scoped access across session restarts | PASS | Fails (later run shown) | Daemon, 5 targets; published Windows binary | `hard23_…`; check after publication |
| HARD-24 Prolonged API saturation and resource recovery | PASS | — | S-14, 5 targets | 18,245 to 111,228 requests refused with `429` per run; nothing held after the idle period |
| HARD-25 Repeated token creation, expiry and revocation | PASS | — | S-14, 5 targets; local | 1,465 to 5,993 revocations per run, 16 expiries; 1,000 tokens locally: private memory 8.9 → 8.7 MiB |
| HARD-26 Dialog focus and keyboard-only interaction | PASS | Fails (7 of 8 tests) | Web unit (Linux) | Dialog tests; axe in end-to-end |
| HARD-27 Native Codex adapter qualification | NOT TESTED beyond launch | — | Windows 11, Codex 0.174.0 | Usage limit refused the prompt; no event; configuration unchanged. Experimental |
| HARD-28 Native OpenCode adapter qualification | PARTIAL | — | Windows 11, OpenCode 1.19.4 | Connected, turn started and completed; no answer, no event at exit. Experimental |
| HARD-29 Claude Code adapter regression | PASS | — | Windows 11, Claude Code 2.1.339 | All eight events on one run; turning off removed the settings |
| HARD-30 Upgrade from the published v0.5.0 binary | PASS | — | 5 targets | Installer tests from the published v0.5.0 and v0.4.0; after publication, the public command from v0.5.0 to 0.5.1 |
| HARD-31 SDK compatibility and contract validation | PASS | — | CI on 3 systems; local Windows | v0.5.0 packages against v0.5.1; v0.5.1 packages in projects of their own; OpenAPI contract |
| HARD-32 Terminal fidelity under integration and reconnection stress | PASS | — | 5 targets | 100,000 lines with 2 to 5 reconnections; screen and history match the reference emulator |

HARD-27 to HARD-29 ran on a candidate build after `f7f96c0`. The product changes since then change how event pages, the event range and session runs are read, the CLI's start and the web interface's workspace saving; none touches the adapters, their hooks, routes or credentials, whose tests with the test fixture passed on the released code, and the example adapter ran through the adapter protocol against every published archive.

## Prolonged qualification

S-14 runs the whole load at once: ten agents typing and echoing, sessions created, restarted and deleted every few seconds, subscriptions resuming, the read limits saturated in bursts, a token created, streamed, revoked and deleted every second, tokens expiring, Git reads, two daemon restarts (a stop, then a kill), then an idle period and the checks. It ran for two hours on Windows, Linux x64 and macOS Apple silicon and 30 minutes on Linux ARM64 and macOS Intel, and passed on the five targets on `b8ba314`, whose product code is `0563114`, the released one ([48092000913](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48092000913)). The description of the scenario and its pass conditions is in [runtime qualification](docs/runtime-qualification.md#s-14-prolonged-runtime-and-integration-recovery).

| S-14 | Windows | Linux x64 | Linux ARM64 | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Duration (minutes) | 120 | 120 | 30 | 120 | 30 |
| Result | pass | pass | pass | pass | pass |
| Keystrokes echoed | 283,872 | 287,270 | 71,620 | 282,867 | 70,534 |
| Echo p99 / slowest (ms) | 19.2 / 174.1 | 3.5 / 31.7 | 1 / 10 | 12.1 / 95.8 | 62.4 / 257 |
| Events delivered to subscriptions | 1,466,132 | 1,487,013 | 384,066 | 1,467,566 | 374,697 |
| Events the resuming clients missed | 0 of 15,808, 0 of 15,808 | 0 of 16,032, 0 of 16,032 | 0 of 4,065, 0 of 4,065 | 0 of 15,823, 0 of 15,823 | 0 of 3,965, 0 of 3,965 |
| Reads answered / refused (429) | 2,012,509 / 97,869 | 2,043,780 / 111,228 | 509,924 / 28,373 | 2,012,607 / 102,378 | 486,709 / 18,245 |
| Tokens revoked with a stream open | 5,890 | 5,993 | 1,500 | 5,915 | 1,465 |
| Revocation told, p99 / slowest (ms) | 25.2 / 822.6 | 5.3 / 33 | 1.9 / 6.9 | 21.3 / 105 | 123.1 / 368.6 |
| Revocations cut by a restart | 1 | 0 | 1 | 0 | 0 |
| Expiry told, slowest (ms) | 31 (16 tokens) | 5 (16 tokens) | 2 (16 tokens) | 11 (16 tokens) | 20 (16 tokens) |
| Sessions created and deleted / runs ended | 553 / 119 | 554 / 119 | 138 / 29 | 552 / 119 | 138 / 29 |
| Restarts: stop, kill (daemon down, ms) | stop 1289, kill 671 | stop 334, kill 198 | stop 272, kill 162 | stop 562, kill 363 | stop 656, kill 413 |
| Relaunched by the daemon | 0 | 0 | 0 | 0 | 0 |
| Memory: baseline, peak, after idle (MiB) | 25.8, 59.1, 49.0 | 22.0, 73.8, 73.8 | 20.9, 70.6, 70.6 | 20.4, 83.6, 83.6 | 17.7, 70.1, 62.8 |
| Second half over first, per life (MiB) | +0.4 (≤ 7.3), +0.2 (≤ 4.9), +0.5 (≤ 4.8) | +3.5 (≤ 10.9), +4.4 (≤ 8.5), +0.8 (≤ 8.1) | +2.3 (≤ 10.2), +2.3 (≤ 6.6), +3.5 (≤ 6.8) | +3.0 (≤ 10.1), +1.8 (≤ 10.0), +0.7 (≤ 10.1) | +0.8 (≤ 12.2), +2.5 (≤ 8.7), +5.0 (≤ 8.2) |
| Handles: baseline, after idle | 283, 252 | 80, 81 | 80, 81 | 82, 83 | 81, 82 |
| Held after idle | rateBuckets 1, adapterCredentials 1 | the same | the same | the same | the same |
| Tokens left / kept | 31 / 31 | 31 / 31 | 31 / 31 | 31 / 31 | 31 / 31 |
| Processes left | none | none | none | none | none |

- **Processor.** In the minutes that saturate the read limits, the daemon's processor use stayed level over each run (medians of each minute): 45% to 53% on Windows, 42% to 44% on Linux x64, 26% to 48% on macOS Apple silicon, 34% to 37% and 82% to 104% over the 30 minutes on Linux ARM64 and macOS Intel. Before N-06 and N-07 it grew over two hours (55% → 198% on Linux x64).
- **Requests in flight** peaked at 34 on Windows, 9 and 10 on the two Linux targets, 36 and 60 on the two Macs, under the limit of 64.
- **Restarts.** Nothing failed during them, so no token had to be deleted after the run; one revocation check on Windows and one on Linux ARM64 fell during a restart and were counted apart.
- **The test's own stalls.** The test process stalled for 1.2 s at its start and 2.2 s at 339 s on Windows, at most 0.44 s on the other targets; the slowest revocation on Windows, 822.6 ms against a bound of 1 s, may have been timed across the second (L-17).
- **On the way**, S-14 ran on the five targets on `a38b93a`'s product code, `60964b9`, `13cfe60`, `efd814c`, `dba191c` and `5408812`. Every run on the five targets passed except four, each kept with its cause in [failures](docs/v0.5.1-qualification.md#failures-met-on-the-way): a revocation check cut by the kill (macOS Intel, a test defect, `2401ef0`); a process id held by a live process two seconds after the final stop (Windows, `13cfe60`, cause not established, the check made to name what it finds in `dba191c`, never seen again in fifteen runs); a revocation timed at 4.4 s (Windows, `dba191c`), with the test stopped by its own synchronous process sampling, now asynchronous (`5408812`) and its stalls recorded; one token left after a kill cut its steps (Linux ARM64, `5408812`), the test now deleting every token whose deletion a restart cut (`e4ebf61`, `b8ba314`). That deletion was not needed in the final runs, so it has not been exercised by a real cut.

## Regression qualification

Every suite of earlier versions ran again on the released product code, `0563114`.

| Suite | Run | Result |
|---|---|---|
| Rust: the Git crate, G-01 to G-22, the supervision, EXT and HARD tests of the daemon, storage, terminal, security | CI [48080960620](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48080960620) on `0563114` | 338 passed on Linux x64, 336 on macOS Apple silicon, 346 on Windows; none failed or ignored |
| Web unit tests, lint, types, format, build; terminal fidelity | the same | 195 of 195; lint, types, format and build pass; 9 of 9 recordings reconstructed |
| End-to-end in Chromium and Firefox: v0.2.0 acceptance, working trees, supervision, reconnection, integration views, terminal recovery, workspace sync | the same, on Windows, Linux x64 and macOS Apple silicon | 110 passed and 2 skipped on each system |
| Both SDKs in projects of their own; OpenAPI contract | the same, three systems | 7 Rust and 6 TypeScript tests on each |
| Release builds on five targets, checked as published (`scripts/published-check.mjs`) | the same | its nine checks on each target |
| Installers on five targets, updating from v0.5.0 and v0.4.0 | the same | 5 of 5, none failed |
| Git operations: the Git crate, G-01 to G-22, supervision (SUP-01 to SUP-28), integration (EXT-01 to EXT-35, HARD) and terminal tests of the daemon, Q-01 to Q-08, also with Apple's Git on both Macs | Runtime qualification [48082503476](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48082503476) on `5408812`; on macOS Apple silicon [48126956275](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48126956275) on `b8ba314` (the same product code) | 5 of 5: the Git crate 47 tests (45 on Windows), working trees 20 (21 on Windows), supervision 15 and 19, integrations 30 and 21; Q-01 to Q-08 8 of 8 (7 of 7 on Windows, where Q-06 does not apply), and 8 of 8 with Apple's Git on both Macs |
| Runtime scenarios S-01 to S-13, a million lines, 20 resize runs | 48082503476 | 5 of 5: 41 of 41, 5 of 5 and 20 of 20 on each target |
| Activity announcements, seven configurations | 48082503476 (macOS Apple silicon idle in its second attempt) | 7 of 7: 300 or 1,000 runs each, no failure |
| Reload under heavy output, seven configurations | 48082503476 | 7 of 7: 30 of 30 reloads and 2 of 2 runs of the end-to-end suite each |
| Installer test stub, both Macs | 48082503476 | 2 of 2: 200 runs per shell and polling, none missed |
| The CI jobs again on the release commit `97f35cc` (same product code) | CI [48139551438](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48139551438) | 24 of 24 jobs; the two macOS Apple silicon jobs no runner took up in the first attempt passed in the second |

The same suites ran on `a38b93a`'s product code, `60964b9`, `13cfe60` and `efd814c`, with the failures listed in the [qualification record](docs/v0.5.1-qualification.md#failures-met-on-the-way). None was rerun to pass: each was kept, its cause found and classified (product, test or infrastructure), fixed where it lay, and the suite run again on the next commit. Jobs cancelled because no hosted runner took them up (macOS Apple silicon, several times) were run again on their own and are counted as infrastructure.

## Performance

Conditions: GitHub's hosted runners (four processors, three to five on Apple silicon, no GPU, shared); the published v0.5.0 binary and the v0.5.1 build alternately on the same runner, a fresh data directory per run, the same fixtures (`scripts/measure.mjs`, then again with `--git-load`; `scripts/integration-measure.mjs` with ten sessions). A difference counts as a regression when it is more than 10% worse, the variation of both builds is under 10% and an exact two-sided Mann–Whitney test gives p < 0.05. The released product code was measured in [48082503476](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48082503476) (five pairs on four targets, its macOS Apple silicon job having found no runner; the integration API on five) and [48126956275](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48126956275) (five pairs on the five); earlier candidates in seven more runs. Every figure, run by run, is in [runtime qualification](docs/runtime-qualification.md#v051-against-v050), the raw results in `docs/measurements/v0.5.1-*`.

- **No difference meets the regression test on the released code.** The terminal figures more than 10% worse in one run did not hold up, either varying by more than 10% in one build or with p ≥ 0.079. They were keystroke echo p99 (Linux x64, Windows, macOS Apple silicon), session cycles at p95 (both Linux targets, macOS Intel), stop with ten sessions (both Macs), restoration (macOS Intel) and reconnection (macOS Apple silicon). With Git activity they were start-up (Windows, macOS Apple silicon), reconnection (Windows) and session cycles at p95 (Linux x64).
- **Windows with Git activity, investigated.** Start-up was +60.2% in 48082503476 (v0.5.1 105 to 154 ms in three of five runs, v0.5.0 64 to 69 ms), then −7.9% in 48126956275; reconnection +17.7% (p = 0.079), then +4.1%. Over the 37 pairs measured on Windows for this version, start-up with Git activity was slower in 22 of 36 (median +7.4%, sign test p = 0.24), with starts above 100 ms in both builds, and reconnection in 20 of 37 (p = 0.74). Starting a daemon runs v0.5.0's code but for one background task fewer; N-08 applies only when a crashed daemon still holds its lock. Not a regression.
- **Memory after the session cycles on Linux, with Git activity.** On Linux x64 +6.2% and +10.9% in the two runs on the released code (variations under 6%, p = 0.095 in the second). Over the seven runs of this version v0.5.1 ended higher in 30 of 41 pairs, a median of +3.3% (sign test p = 0.004): small and steady, under 10%, only with Git activity and only on Linux. The Git and terminal crates are v0.5.0's; no cause was found (L-18).
- **Terminal output while Git is read (S-11).** On Windows the burst with Git reads took 2.76 → 2.70 and 3.07 → 2.68 times the burst alone, as in v0.4.0 and v0.5.0 (L-13, F-11); 1.3 to 2.0 times on the other targets.
- **Integration API.** No difference meets the test. Three figures were more than 10% slower without holding up, with variations of 12% to 109%: revocation of ten streams at p50 (+17.3%) and adapter events at p99 (+10.1%) on macOS Apple silicon, and the hook answering on macOS Intel (+12.1%). Six were more than 10% faster. The two Linux ARM64 figures of L-15, seen on earlier candidates, were −0.5% and +0.0%.
- **Memory.** Idle and with sessions, with or without Git activity, and after the cycles without it, memory is within 5.5% of v0.5.0 on every target in both runs on the released code; after the cycles with Git activity, Linux x64 +6.2% and +10.9%, Linux ARM64 +3.3% and +7.4% (above, L-18). Over two hours: see [Prolonged qualification](#prolonged-qualification).

## Acceptance criteria

The criteria that depend on the published files (AC-38 to AC-40, AC-42) were identified before publication and confirmed on the published release.

| Id | Criterion | Critical | Status | Evidence |
|---|---|---|---|---|
| AC-01 | Existing v0.5.0 user data is preserved during upgrade. | Yes | PASS | HARD-30: the installer tests update the published v0.5.0 and v0.4.0 archives, with tokens and an imported profile, on the five targets (CI 48080960620; release run 48149219454 on the archives then published, same checksums); after publication the public PowerShell command installed v0.5.0, made a project and a session, updated to 0.5.1 and both were still there (Windows, in a folder of its own); each published archive upgrades a v0.4.0 database after a backup. Schema 5, unchanged |
| AC-02 | Terminal connection attempts have bounded deadlines and cannot remain pending indefinitely. | Yes | PASS | Three stages with deadlines (5 s, 5 s, 10 s); HARD-01 to HARD-03 fail with the v0.5.0 code; end-to-end on three systems in two browsers; again with the published Windows binary (13 of 13 reconnection, recovery and workspace sync tests in Chromium) |
| AC-03 | Obsolete WebSocket connection attempts cannot modify current terminal state or retain control. | Yes | PASS | HARD-05 (fails with v0.5.0), HARD-06; "control moves between two browsers and a reload does not take it back" |
| AC-04 | Interrupted sessions are reconciled without automatically relaunching agents. | Yes | PASS | HARD-04, HARD-07; S-14: relaunched by the daemon 0 on the five targets after a stop and a kill |
| AC-05 | The historical F-15 reconnection failure is addressed by deterministic regression tests. | Yes | PASS | F-01: nine unit tests with a fake socket and fake timers, seven failing with the v0.5.0 code; a hundred dropped connections end to end |
| AC-06 | SSE revocation during historical replay is reproduced or experimentally ruled out, and any confirmed defect is fixed. | Yes | PASS | Reproduced: HARD-09 fails with v0.5.0 (the whole replay is sent); fixed (F-02); HARD-08 to HARD-11 |
| AC-07 | Revoked subscriptions stop authorizing new event delivery within the documented bound. | Yes | PASS | HARD-08 to HARD-11; S-14 on the released code: 1,465 to 5,993 revocations per run, slowest 822.6 ms against 1 s; after publication `token_revoked` 1 ms after the revocation (Windows) and the stream ended on each published archive |
| AC-08 | Expired tokens cannot retain authorized SSE access indefinitely. | Yes | PASS | HARD-12, HARD-13 (fail with v0.5.0, up to 60 s); S-14: expiry told within 31 ms at most; after publication `token_expired` 1 ms after the expiry (Windows) |
| AC-09 | Slow subscribers release application resources within documented bounds after authorization ends. | Yes | PASS | HARD-11 (fails with v0.5.0: the slot was kept until the send timed out, up to 60 s); `too_slow` after 60 s unread; S-14 after the idle period: no subscription, no request running |
| AC-10 | SSE replay failures and retention gaps are handled without silently claiming successful recovery. | Yes | PASS | HARD-14 (N-05 found and fixed), HARD-15 |
| AC-11 | Default profile export excludes custom environment values without relying on secret detection heuristics. | Yes | PASS | F-04; HARD-16 (fails with v0.5.0); after publication through the API and the CLI (Windows) and on each published archive |
| AC-12 | Custom arguments and other potentially private profile fields require explicit sharing decisions by default. | Yes | PASS | HARD-17: nothing preselected; a custom export holds exactly what is picked, after confirmation |
| AC-13 | The profile export preview matches the actual exported file. | Yes | PASS | HARD-18, in both modes, API and CLI |
| AC-14 | Imported profiles never execute automatically and retain explicit review safeguards. | Yes | PASS | HARD-19; each published archive imports a profile unreviewed |
| AC-15 | Resource-scoped event responses do not expose unauthorized global activity counters or bounds. | Yes | PASS | F-05, HARD-20 (v0.5.0 gave the global sequence and `latest`); each published archive: a token limited to one project pages by id and sees no global sequence |
| AC-16 | Event cursors cannot bypass token permissions or resource restrictions. | Yes | PASS | HARD-21: malformed, altered, foreign and removed cursors refused |
| AC-17 | Public API compatibility changes are versioned, documented and tested. | Yes | PASS | API 1.1 through `Agent-Bridge-API-Version`; `api/openapi.yaml` version 1.1, checked against the daemon in CI on three systems; [integration API](docs/integration-api.md#version-11); the published binary reports versions 1.0 and 1.1 |
| AC-18 | Project, repository, worktree, session and execution isolation is verified through actual API responses. | Yes | PASS | HARD-22, HARD-23; EXT-05 to EXT-07 on the five targets |
| AC-19 | Execution-scoped tokens cannot access unauthorized later executions of the same session. | Yes | PASS | F-06; HARD-23 fails without the fix; again on the published Windows binary |
| AC-20 | Integration resource limits remain effective under prolonged load. | Yes | PASS | HARD-24; S-14 on the five targets: 18,245 to 111,228 requests refused with `429` per run, requests in flight at most 60 under the limit of 64, nothing held after the idle period |
| AC-21 | Repeated token and execution lifecycle operations do not cause unbounded resource accumulation. | Yes | PASS | HARD-25; S-14: 138 to 554 sessions created and deleted, tokens left 31 of 31 kept, memory levelling off within each daemon's life, handles back to their baseline; 1,000 tokens locally: private memory 8.9 → 8.7 MiB |
| AC-22 | Dialog initial focus and keyboard navigation follow the documented accessibility contract. | Yes | PASS | F-08; HARD-26 (seven of eight tests fail with v0.5.0); axe audit of the integration views in Chromium and Firefox |
| AC-23 | Codex CLI is natively qualified where authorized environments are available, or its experimental status is accurately documented. | No | PASS (status documented) | Native qualification not reached: Codex 0.174.0 launched with the adapter, the account's usage limit refused the prompt, no event (HARD-27, NOT TESTED beyond launch). Experimental status and what was observed: [agent integrations](docs/agent-integrations.md#codex-cli), L-01 |
| AC-24 | OpenCode is natively qualified where authorized environments are available, or its experimental status is accurately documented. | No | PASS (status documented) | Partly observed with OpenCode 1.19.4: connected, turn started and completed; no answer, no event at exit (HARD-28, PARTIAL). Experimental status: [agent integrations](docs/agent-integrations.md#opencode), L-01 to L-04 |
| AC-25 | Previously qualified Claude Code integration behaviour remains functional. | Yes | PASS | HARD-29: Claude Code 2.1.339 on Windows 11, the eight events on one run, attribution to the right run, turning off while running; the adapter tests with the fixture on the released code; the example adapter against each published archive |
| AC-26 | Adapter activation and removal preserve unrelated native agent configuration. | Yes | PASS | HARD-27 to HARD-29: Codex, OpenCode and Claude Code configuration unchanged by turning on and off; EXT-26 and EXT-27 on the released code |
| AC-27 | Synthetic secrets are excluded from unauthorized exports, events, notifications and diagnostics. | Yes | PASS | HARD-16 (exports); EXT-24 (events, notifications, logs at `trace`) on the released code |
| AC-28 | The targeted security and dependency audit is completed with no unresolved applicable critical vulnerability. | Yes | PASS | [Security audit](#security-audit); `cargo audit` and `npm audit` in CI 48080960620 without vulnerability; N-04 fixed |
| AC-29 | The Rust and TypeScript SDKs support the documented integration contract. | Yes | PASS | 7 Rust and 6 TypeScript tests on three systems; the published packages in projects of their own against the published binary (release run, Linux x64; locally, Windows) |
| AC-30 | Compatibility with v0.5.0 SDKs is tested and any necessary restrictions are documented. | Yes | PASS | HARD-31: the published v0.5.0 packages keep working with a token for all projects and get `400 api_version_required` with a scoped one; L-07 |
| AC-31 | Existing Git safety and worktree regression suites pass. | Yes | PASS | G-01 to G-22, worktree tests, Q-01 to Q-08 (also with Apple's Git) on the five targets on the released code |
| AC-32 | Existing supervision and integration regression suites pass. | Yes | PASS | SUP-01 to SUP-28 and EXT-01 to EXT-35 on the five targets on the released code |
| AC-33 | Existing terminal fidelity and runtime qualification suites pass. | Yes | PASS | Terminal fidelity 9 of 9; S-01 to S-13 41 of 41, a million lines and 20 resize runs on the five targets; activity and reload configurations 7 of 7; HARD-32 |
| AC-34 | The new prolonged runtime and integration recovery qualification passes. | Yes | PASS | S-14 on the released product code, 48092000913: two hours on Windows, Linux x64 and macOS Apple silicon, 30 minutes on Linux ARM64 and macOS Intel, all checks passed |
| AC-35 | Performance is compared with v0.5.0 using representative and reproducible workloads. | Yes | PASS | `scripts/measure.mjs` (with and without Git activity) and `scripts/integration-measure.mjs`, the two builds alternated on the same runner, nine runs; raw results in `docs/measurements/v0.5.1-*` |
| AC-36 | Significant performance regressions are investigated and accurately documented. | Yes | PASS | No difference meets the regression test on the released code; every difference above 10% investigated across runs ([Performance](#performance)); L-13, L-15, L-16, L-18 |
| AC-37 | Backend security corrections are qualified on all five distribution targets. | Yes | PASS | HARD-08 to HARD-23 in the daemon's integration tests on the five targets (48082503476, 48126956275); S-14 on the five; revocation, scoped tokens and profile export on each published archive |
| AC-38 | Installation, upgrade and uninstallation remain functional on all five distribution targets. | Yes | PASS | Installer suites on the five targets before publication, on the archives then published; after publication the public one-line installer on the five systems (release run 48149219454); the macOS Apple silicon job, given no runner three times, ran in the fifth attempt; the public update from v0.5.0 on Windows |
| AC-39 | Published SDK packages are tested from external consumer projects. | Yes | PASS | Release job "Use the published SDK packages" (Linux x64); locally on Windows from the downloaded packages: Rust and TypeScript consumers against the published binary, both ok |
| AC-40 | Release archives and SDK packages have verified checksums and provenance attestations. | Yes | PASS | `sha256sum -c SHA256SUMS`: seven files OK; GitHub's recorded digests: eight OK; `gh attestation verify`: eight, `refs/tags/v0.5.1`, commit `97f35cc`, `release.yml`, run 48149219454; and in the release job that verifies them |
| AC-41 | All new commits comply with the requested Git attribution rules. | Yes | PASS | [Git audit](#git-audit): 44 commits, all authored and committed by the configured identity, no trailer, no mention of a generator or an assistant |
| AC-42 | Release tag, qualified source commit, binary versions and provenance are consistent. | Yes | PASS | Tag object `5ff067b` → `97f35cc`, whose product code is the qualified `0563114` (empty diff of the crates, web interface, SDKs, lockfiles and packaging scripts); attestations name `97f35cc` and `refs/tags/v0.5.1`; `agent-bridge 0.5.1` on each published archive; SDK packages 0.5.1; API contract 1.1 |
| AC-43 | Remaining findings and limitations are accurately documented. | Yes | PASS | [Audit](docs/v0.5.1-audit.md): F-01 to F-12, N-01 to N-10, L-01 to L-18; CHANGELOG; this report |
| AC-44 | The product remains local, independent, and free of automatic agent orchestration or telemetry. | Yes | PASS | No change adds an outgoing connection beyond the loopback interface, a download or a data collection; no route or rule starts, answers or approves an agent; interrupted sessions are never relaunched (HARD-07, S-14) and imported profiles never run (HARD-19) |

## Platform qualification

| Target | Build and smoke test | Rust tests | Release build check | HARD and integration tests | Git qualification, Q-01 to Q-08 | Runtime scenarios, S-13 | S-14 | Browser end-to-end | Performance and integration measurements | Installers | After publication |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Windows x86_64 | Yes | All (346) | Yes | Yes | Yes | Yes | 2 h: pass | Chromium, Firefox | Yes | Yes | Public installer (PowerShell 5.1 and 7), published archive check, example adapter; locally: update from v0.5.0 with the public commands, the checks after publication, both SDKs, reconnection end to end |
| Linux x86_64 | Yes | All (338) | Yes | Yes | Yes | Yes | 2 h: pass | Chromium, Firefox | Yes | Yes | Public installer, published archive check, example adapter, published SDKs |
| Linux ARM64 | Yes | Git and PTY crates, daemon working tree, supervision and integration tests | Yes | Yes | Yes | Yes | 30 min: pass | — | Yes | Yes | Public installer, published archive check, example adapter |
| macOS Apple silicon | Yes | All (336) | Yes | Yes | Yes, also with Apple's Git | Yes | 2 h: pass | Chromium, Firefox | Yes | Yes | Public installer, published archive check, example adapter |
| macOS Intel | Yes | Git and PTY crates, daemon working tree, supervision and integration tests | Yes | Yes | Yes, also with Apple's Git | Yes | 30 min: pass | — | Yes | Yes | Public installer, published archive check, example adapter |

The backend corrections (HARD-08 to HARD-23) are tested by the daemon's integration tests, which run on the five targets in the runtime qualification and on Windows, Linux x64 and macOS Apple silicon in CI. The SDKs are tested on Windows, Linux x64 and macOS Apple silicon. Real agents were run on Windows 11 only ([platform support](docs/platform-support.md)).

## Installer qualification

The installer suites (`tests/installers`: installation, update, reinstallation, downgrade, uninstallation, concurrency, recovery and the installer contract) ran in CI [48080960620](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48080960620) on the five targets with the build of `0563114`, and in the release run [48149219454](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48149219454) on the archives that were then published: the five checksums each installer job computed are those of the published files. In the release run, 124 tests per shell on Linux and macOS (dash, bash, ksh, BusyBox and zsh; 115 passed on Linux, 114 on macOS, the rest belonging to another system), 38 more with a shell under Rosetta on Apple silicon; on Windows 124 under Git Bash and 110 with each of Windows PowerShell 5.1 and PowerShell 7 (70 and 92 passed, the rest belonging to another system); none failed. Each configuration updated the published v0.5.0 and v0.4.0 archives with tokens and an imported profile, reinstalled, refused a downgrade unless allowed, downgraded when it was, and uninstalled while keeping the data directory (HARD-30).

After publication, the release run's last jobs used the published release:

| Check | Windows x86_64 | Linux x86_64 | Linux ARM64 | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Public one-line installer: download, install, start, uninstall 0.5.1 | Pass (PowerShell 5.1 and 7) | Pass | Pass | Pass | Pass |
| `scripts/published-check.mjs` on the published archive: version 0.5.1, upgrade of a v0.4.0 database after a backup, token, scopes, API 1.1 for a scoped token, revocation and stream end, command line, profiles, stop | 9 of 9 | 9 of 9 | 9 of 9 | 9 of 9 | 9 of 9 |
| Example adapter on the published archive | Pass | Pass | Pass | Pass | Pass |
| Published SDK packages against the published binary | | Rust and TypeScript: pass | | | |

Locally on Windows, in folders of their own (a temporary install directory and data directory, the user PATH untouched):

- **Public commands.** `install.ps1` from `main` with `AGENT_BRIDGE_INSTALL_VERSION=v0.5.0` installed 0.5.0; a project, an agent profile and a session were made; the same command without a version updated to 0.5.1, and the project and the session were still there; `uninstall.ps1` removed the binary and kept the data; the user PATH was unchanged.
- **Downloaded files.** The files were downloaded into an empty folder; `sha256sum -c SHA256SUMS` passed for the seven files and GitHub's recorded digests for the eight; `gh attestation verify` passed for the eight. The published `agent-bridge.exe`, run from that folder without installing it, printed `agent-bridge 0.5.1`. With it:
  - the checks after publication passed: API 1.1 reported, profile export through the API and the CLI without value or argument, a token limited to one run losing the session when it restarts, `token_revoked` 1 ms and `token_expired` 1 ms after the event;
  - both SDK consumer projects passed with the published packages;
  - the reconnection, terminal recovery and workspace sync end-to-end tests passed in Chromium, 13 of 13.
- **Install scripts.** `install.sh`, `install.ps1`, `uninstall.sh` and `uninstall.ps1` at the raw URLs of `main` and of the tag are byte-identical to those of the tag (and unchanged since v0.5.0).

## Git audit

| Item | Value |
|---|---|
| Identity | `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>`, the identity configured in the repository; it was not changed |
| New commits | 44 from `2532089` (`main` before this version) to `97f35cc`, listed below, then the commit that adds this report; every one authored and committed by that identity, none signed, as in earlier versions |
| AI co-authors | none: no `Co-authored-by` or other trailer, and no message mentions a generator or an assistant (`git log --format=%B 2532089..97f35cc`) |
| Final `main` | `97f35cc` at publication, fast-forwarded from `2532089` without force; then the commit that adds this report |
| History | `2532089` is an ancestor of `97f35cc`; nothing published was rewritten |
| Tags | `v0.1.0` to `v0.5.0` unchanged (same objects as before the work, compared with `git ls-remote`); `v0.5.1` is a new annotated tag |
| Branches | `agent-supervision`, `extensibility`, `git-integration`, `release-v0.2.0` and `v0.2.2` unchanged; work branch `hardening` at `97f35cc` |

- `6017744` Bound terminal connection attempts
- `f162785` Enforce authorization during event replay and expire streams on time
- `303c526` Answer refused integration requests instead of resetting them
- `1e21499` Protect scoped event cursors
- `1ba7527` Restrict execution-level access
- `65bb707` Tell version 1.1 streams where to resume from the start
- `717fb58` Speak version 1.1 of the integration API in the SDKs and the CLI
- `ddbf812` Forget rate limit buckets as soon as they refill
- `15a68ee` Sweep refilled rate limit buckets every second
- `7ad253a` Say that another page follows a page of the largest size
- `cf55881` Qualify prolonged use and recovery against v0.5.0
- `ec8a212` Export profiles without guessing what is secret
- `cf44e4d` Open dialogs where the keyboard is expected
- `6c2fb7e` Qualify terminal recovery in real browsers
- `bce2b68` Check terminal fidelity while the view reconnects under integration load
- `f7f96c0` Set the version to 0.5.1
- `0f5b0bd` Update from v0.5.0 and v0.4.0 in the installer tests
- `e525606` Close the server side of a dropped test socket with a code a page may use
- `302c4fb` Audit the Rust crates and npm packages in CI
- `509efa8` Check that a token revoked before its replay opens no stream
- `cfdd704` Check the published binaries and SDK packages against API 1.1
- `d91e290` Pace the sessions the busy expiring stream test starts
- `6a32022` Let S-14 finish two-hour runs and judge memory by whether it levels off
- `4a0e4d6` Update serde_json past two advisories
- `a38b93a` Look for the end of a burst in the screen a lagging watcher is sent
- `4480eec` Run the integration security tests on all five targets in qualification
- `02be4ce` Follow the exit's notification in the SUP-13 test
- `6600508` Document terminal recovery, event stream security and API version 1.1
- `92764bf` Record the v0.5.1 adapter runs and where the hardening is tested
- `2401ef0` Leave S-14's revocation check unjudged when a restart cuts its stream
- `58c6edb` Check SUP-19's refreshes against their own rule, not their arrival
- `60964b9` Read the retention range and each replay page from one snapshot
- `f1b88e8` Wait for the announced unread flag in S-03 and S-06
- `13cfe60` Read session runs and the event range through indexes
- `7d7980e` Forward nothing from a connection the recovery test has dropped
- `237e464` Leave the recovery test's relay out of the page's console errors
- `efd814c` Start a daemon when a crashed one lets go of the lock without answering
- `dba191c` Tell S-14's agents left behind from programs that took their ids
- `59a4399` Hand over a workspace change whose save a page reload cut off
- `0563114` Keep a workspace change the page has not saved across a resync
- `5408812` Read S-14's process figures without holding up the test
- `e4ebf61` Delete the tokens of S-14 whose deletion a restart cut
- `b8ba314` Find by name an S-14 token whose creation a restart cut
- `97f35cc` Document the v0.5.1 audit and qualification

## Release

| Item | Value |
|---|---|
| Release commit | `97f35cc` ("Document the v0.5.1 audit and qualification"), the tagged commit. Its product code is identical to `0563114`, the code qualified (no difference in the crates, the web interface, the SDKs, the lockfiles or the packaging scripts); the four commits after `0563114` change the S-14 harness and the documentation. CI [48139551438](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48139551438) passed 24 of 24 jobs on it after the push to `main` (two macOS Apple silicon jobs, never given a runner in the first attempt, ran again) |
| Final `main` | `97f35cc` at publication, fast-forwarded from `2532089` without force; verified on GitHub |
| Tag | `v0.5.1`, annotated (object `5ff067b`), "Agent Bridge v0.5.1 — Integration & Security Hardening", on `97f35cc`, tagged by `OmegaMc1331` |
| Release | [Agent Bridge v0.5.1 — Integration & Security Hardening](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.5.1), published 2026-12-08 at 20:51 UTC by the Release workflow, not a draft or a prerelease, marked latest; notes taken from the CHANGELOG, with the verification instructions |
| Workflow | Release run [48149219454](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48149219454), 26 jobs: web interface, five builds with smoke tests, the macOS Intel build run on an Intel runner, SDK packages, installers on the five archives, publication, verification of the published files and their provenance, the published SDKs, the published archive on each target, the public installer on each system. In the first attempt the installers on macOS Apple silicon found no runner and nothing was published; they passed in the second, which published the release. After publication, the public installer job on macOS Apple silicon found no runner three times and was run again on its own each time; it passed in the fifth attempt. All 26 jobs passed; the publication job ran once, and no file was replaced. |
| Archives | `agent-bridge-v0.5.1-x86_64-pc-windows-msvc.zip`, `-x86_64-unknown-linux-gnu.tar.gz`, `-aarch64-unknown-linux-gnu.tar.gz`, `-x86_64-apple-darwin.tar.gz`, `-aarch64-apple-darwin.tar.gz` |
| SDK packages | `agent-bridge-sdk-0.5.1.crate`, `agent-bridge-sdk-0.5.1.tgz` (release files only, not on crates.io or npm) |
| SHA-256 | `a54c8d6c…8bbe` Windows x86_64, `279c5f8d…caab` Linux x86_64, `1c8e3d0f…d971` Linux ARM64, `c21e880a…1711` macOS Intel, `b990195d…39ad` macOS Apple silicon, `7c7aae5c…39d0` Rust SDK, `4c2dabf1…c9ed` TypeScript SDK, `2f7537b2…5f75` `SHA256SUMS` |
| Checksums | `sha256sum -c SHA256SUMS`: seven files OK; GitHub's recorded digest of each of the eight files matches the download |
| Provenance | One SLSA provenance v1 attestation per file and for `SHA256SUMS`, verified with `gh attestation verify` (repository, `refs/tags/v0.5.1`, `release.yml`), source commit `97f35cc`, run 48149219454 |
| Versions | `agent-bridge 0.5.1` on each published archive (release run) and from the downloaded Windows binary; SDK packages 0.5.1; integration API contract 1.1 (versions 1.0 and 1.1 reported by `/info`) |
| Public installation | The one-line commands of the README installed, started and uninstalled 0.5.1 on the five systems; on Windows the same command updated v0.5.0 to 0.5.1 with its data |
| Upgrade | v0.5.0 and v0.4.0 updated to the published archives by the installers with every piece of user data, on the five targets; a v0.4.0 database upgraded by each published binary after a backup |
| Previous releases | v0.1.0 to v0.5.0 still published, with the same files and dates as before the work (release ids, publication dates and the update time of every file compared) |
| References | Only `main`, `hardening` and the new tag `v0.5.1` changed on GitHub; every other branch and tag points where it did before (`git ls-remote` compared) |

## Known limitations

From the [audit](docs/v0.5.1-audit.md#known-limitations):

- **Agents.** Codex CLI and OpenCode stay experimental (L-01); OpenCode sends no event at exit, reports an interrupted turn as completed and leaves its 62 MB of packages after the adapter is turned off (L-02 to L-04); real agents were run on Windows only (L-05); the tested versions shown in Settings → Integrations read as in v0.5.0 (L-06).
- **API.** Clients of version 1.0 with a token limited to some resources must move to 1.1 for events and notifications, which the v0.5.0 SDKs cannot do (L-07); streams deliver at least once, so what was handed to a connection before a revocation or an expiry may still arrive (L-08); response times were not examined as a side channel (L-11).
- **Terminal.** A frozen page that keeps its connection open stays attached, with control if it had it (L-09); a program that prints and exits at once may or may not also get an unread-output notification (L-14).
- **Data.** Deleted sessions and replaced screens can leave bytes in the database file, its log and its backups until SQLite reuses the space (L-10).
- **From v0.5.0.** An adapter credential is visible to the agent's children, tokens do not protect against programs running as you, the SDKs are release files only (L-12).
- **Performance.** On Windows terminal output slows 2.7 to 3.0 times while Git is read without pause, as in v0.4.0 and v0.5.0 (L-13); on Linux ARM64 two integration figures were more than 10% slower in one run each on earlier candidates and not in the others, no cause found (L-15); the macOS runners vary too much to show differences under 13% to 66% (L-16); on Linux, with Git activity, memory after fifty session cycles is about 3% higher than with v0.5.0, steady across runs and under 10%, no cause found (L-18).
- **Qualification.** On the hosted Windows runner the S-14 test process itself stalls for one to three seconds at times, which a figure timed across a stall includes; the 1 s bound on revocations was kept (L-17). The S-14 cleanup of tokens whose deletion a restart cut has not yet been exercised by a real cut.

## Final verdict

**GO WITH DOCUMENTED LIMITATIONS.** The verdict rests on the critical acceptance criteria: all 42 pass, with the evidence above. The two non-critical ones pass through their second branch: Codex CLI and OpenCode could not be qualified natively without spending, and their experimental status is documented with what was and was not observed.

The defects of v0.5.0 the brief named are fixed or established:
- **Fixed with tests that fail without the fixes:** terminal connections without deadlines, revocation during replay, streams of expired tokens, a run token seeing later runs, dialog focus.
- **Changed by design:** profile export without heuristics, scoped tokens without global counters.
- **Found during qualification and fixed:** N-01 and N-03 to N-10, each with its test.

Every earlier suite passes on the released code on the five targets. S-14 passes for two hours on three systems and 30 minutes on the other two. No performance difference meets the regression test, and the differences above 10% were investigated and documented.

The release was published from the qualified code by its workflow and verified on the published files: checksums, provenance, versions, public installation, upgrade from v0.5.0, the essential fixes on the real binaries, and both SDK packages from projects of their own. No critical defect was found after publication.

The limitations that remain are listed above and in the audit (L-01 to L-18). None makes a fix of this version incomplete:
- the adapters for Codex CLI and OpenCode stay experimental;
- version 1.1 is required for scoped tokens;
- delivery is at least once;
- performance variation on hosted runners limits what can be shown;
- memory after the cycles on Linux with Git activity is about 3% higher, under the test and without a cause found.

## V1.0.0 readiness

**Not yet ready for 1.0.0.** `main` is at the published v0.5.1, plus this report. CI, the runtime qualification and the release pass, and no known defect blocks further work. Nothing of a next version was started.

Before a 1.0.0 that promises stable integrations on the five targets, these points need work. None blocks v0.5.1:
- **Agents.** Qualify Codex CLI and OpenCode natively, with accounts that can complete turns, and real agents on Linux and macOS (L-01 to L-05). Update the tested versions shown in Settings (L-06).
- **Terminal.** Decide whether a terminal client that no longer reads should be detected by the daemon, for example by pinging it (L-09).
- **Data.** Decide whether deleted data must leave the database file, its log and its backups (L-10).
- **Distribution.** Publish the SDKs to crates.io and npm, once the owner allows it (L-12). Pin the GitHub Actions by commit.
- **Performance.** Look for the cause of the memory difference on Linux with Git activity (L-18). Measure on dedicated machines, where the macOS and Windows variation (L-15, L-16) hides less, if smaller differences must be shown.
- **Qualification.** Give S-14 a sampling path on Windows that never stalls the test, or a bound that accounts for it (L-17). Exercise the cleanup of tokens whose deletion a restart cut.
- **Security.** Look at the response timing of a token's own events (L-11).
