# Agent Bridge v1.0.0-rc.1 — Delivery report

Release: **Agent Bridge v1.0.0-rc.1 — Release Candidate**, a GitHub pre-release. v0.5.1 stays the latest stable release. The candidate is v0.5.1 stabilised under a feature freeze: terminal pages that stop speaking no longer hold a session, deleted data can be removed from the database file, OpenCode no longer reports an interrupted turn as completed, the public contracts are written down and checked against earlier releases, pre-releases have their own channel, and the release workflow's supply chain is pinned. No feature was added beyond what the fixes needed.

## Executive summary

- **Fixed, each with a test that fails without the fix:** a terminal page whose script froze or whose process was suspended kept the session's control for as long as its connection lived (RC-F01): a page now speaks every 10 seconds, is unresponsive after 30 seconds of silence and gives control to a window on screen, and is disconnected after 120 seconds; it never takes control back by itself. OpenCode's `session.idle`, sent for a completed and an interrupted turn alike, was reported as a completed turn (RC-F03); it now returns the state to unknown. Response times of the integration API told a token limited to a project how much happened in the others (RC-F08); such a token now reads only its own sessions. Settings → Integrations showed the versions of v0.5.0 (RC-F13); it now shows status, versions, systems, events seen and limitations from one source a test compares with the documentation. Nothing distinguished a pre-release (RC-F14); the release workflow publishes a version with a pre-release part as a pre-release, never as the latest, and the installers install it only by name.
- **Found and fixed during qualification:** three "database is locked" errors in the two-hour S-14 run on Windows, when the database pool replaced its connections during a slow spell of the disk (N-13, present since the first release): connections now stay open for the daemon's life, and S-14 on Windows passed with no error. Focus lost after creating a token in WebKit (N-08) and terminals that stayed blank when the browser handed out a WebGL context already lost (N-09), both in the interface. serde 1.0.229, yanked during the candidate, replaced by 1.0.230 (N-01).
- **Changed:** `agent-bridge data compact`, `data remove-backup` and `data info` remove deleted text from the database file and its backups, with Agent Bridge stopped (RC-F05); [public contracts](docs/public-contracts.md) and a [compatibility policy](docs/compatibility-policy.md), with tests of the SDKs of v0.5.0, v0.5.1 and the candidate against both daemons and of the command line against v0.5.1 (RC-F06); workflow actions pinned to commits, no persisted credentials, write permissions only where publishing needs them (RC-F07); S-15, a four-hour endurance scenario, and a deterministic test of recovery after interrupted token operations (RC-F12, RC-35); the browser qualification on 13 configurations (RC-F11).
- **Established and documented, no product change:** Codex and OpenCode stay experimental (RC-F02); real agents ran on Windows only, by decision (RC-F04); Windows output slows about three times while Git is read without pause, as since v0.4.0 (RC-F09); the daemon's memory on Linux levels off after two to three hours of heavy load (RC-F10); first-use and failure journeys needed no change (RC-F15); idle terminal views cost up to half a percent of a core through the new liveness check (N-15).
- **Qualification:** product code `97777e0`. CI [48955151817](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48955151817): every job passed. Runtime qualification [48955149805](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48955149805): every job passed but WebKit on Apple silicon, where one "logged no errors" check failed on WebGL running out of memory (N-12), and the integration measurement on macOS Intel, whose runner twice could not resolve github.com before measuring (measured on the same commit in 48961859914); S-15 passed on the five targets. The continuous 24-hour run was not completed. SDK matrix [48965304520](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48965304520): every combination as expected on three systems. Full record in the [qualification](docs/v1.0.0-rc.1-qualification.md).
- **Published** on 2026-12-12 as the GitHub pre-release [v1.0.0-rc.1](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.1); v0.5.1 stays the latest release and what the installers install by default. Every check of the published release passed on the five targets; one, on Windows, only after its test was fixed (N-16).
- **Verdict: GO WITH DOCUMENTED LIMITATIONS.** Stable release readiness: **ADDITIONAL QUALIFICATION REQUIRED**, chiefly the continuous 24-hour run and real agents on Linux and macOS.

## Baseline

| Item | Value |
|---|---|
| Previous stable release | [Agent Bridge v0.5.1 — Integration & Security Hardening](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.5.1), release commit `97f35cc`, annotated tag object `5ff067b` |
| `main` before this version | `aec8fca` (v0.5.1 plus its delivery report) |
| Work branch | `release-candidate`, from `aec8fca` |
| v0.5.1's qualified product code | `0563114`; CI 48080960620; Runtime qualification 48082503476, 48092000913, 48126956275, 48139551438 |
| Starting findings | RC-F01 to RC-F15; the eighteen limitations v0.5.1 shipped with (L-01 to L-18); N-01 to N-17 found on the way (N-16 and N-17 after publication) ([audit](docs/v1.0.0-rc.1-audit.md)) |
| Qualified product code | `97777e0` |
| Release commit | `96005b4` on `main` (fast-forward from `aec8fca`), annotated tag `v1.0.0-rc.1` (object `e9f72b0`); its product code is that of `97777e0`: the commits after it change documentation, measurements, the qualification workflow and the screenshot script only. CI [48984035682](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48984035682) on `96005b4`: 24 of 24 jobs passed |
| Schema | 5, unchanged: v0.5.1 opens the data the candidate used |

**Historical results.** v0.5.1 passed HARD-01 to HARD-32 but the native Codex and OpenCode runs, S-14 for two hours on Windows, Linux x64 and macOS Apple silicon and 30 minutes on the other two targets, and every earlier suite (G, Q, SUP, EXT, S-01 to S-14) ([v0.5.1 qualification](docs/v0.5.1-qualification.md)). Those results are not counted for this candidate: every suite below ran again on `97777e0`.

**Inherited limitations.** L-01 to L-18 are each followed in the [audit](docs/v1.0.0-rc.1-audit.md#limitations-of-v051): fixed (L-03, L-06, L-09, L-11), changed (L-10), measured again (L-13, L-15, L-16, L-18) or documented.

## Findings

How each was established: **reproduced**, **confirmed by reading**, **measured**, **ruled out**, **documented**. Details in the [audit](docs/v1.0.0-rc.1-audit.md#summary-of-findings).

| Finding | Evidence | Severity | Root cause | Fix | Status |
|---|---|---|---|---|---|
| RC-F01 Frozen terminal page kept control (L-09) | Reproduced: three of four daemon liveness tests fail without the change; RC-05 to RC-08 in four browser engines | High | The daemon did not watch terminal clients | Heartbeats every 10 s; unresponsive after 30 s, control to a window on screen; disconnected after 120 s with `4001`; no implicit return of control | Fixed |
| RC-F02 Codex adapter never reported a real turn (L-01) | No model turn authorised; deterministic tests of its notify command | Medium | No authorised Codex turn | — | Experimental, documented |
| RC-F03 OpenCode reported an interrupted turn as completed (L-03) | Reproduced with OpenCode 1.19.4's events | Medium | `session.idle` is sent in both cases | `session.idle` returns the state to unknown; `turn_completed` removed from OpenCode's capabilities | Fixed |
| RC-F04 Real agents qualified on Windows only (L-05) | — | Medium | No real agents run on Linux and macOS | — | Documented, by decision |
| RC-F05 Deleted data stayed in the file, log and backups (L-10) | Reproduced: a deleted marker in the database file | Low | SQLite keeps freed pages | `data compact`, `data remove-backup`, `data info` | Changed |
| RC-F06 Public contracts not written or checked | Documented | Medium | — | Public contracts, compatibility policy, SDK matrix, command-line contract test, v0.5.0/v0.5.1 databases | Changed |
| RC-F07 Actions by tag, persisted credentials | Confirmed by reading | Medium | — | Pinned to commits, no persisted credentials, least privilege | Fixed |
| RC-F08 Response times told a scoped token about other projects (L-11) | Measured: × 10.9 with v0.5.1's code | Medium | The session list read every session, then filtered | A scoped token reads only its own sessions (× 0.99, p = 0.23) | Fixed |
| RC-F09 Windows output slows while Git is read (L-13) | Measured: 2.7–3.7 × against 2.8–3.6 × with v0.5.1 | Low | Windows process launches; part not found | — | Documented, no regression |
| RC-F10 Linux x64 memory after cycles +3.3% (L-18) | Measured: 290-minute runs level off at 160–170 MiB | Low | glibc per-thread arenas | — (no allocator change) | Documented |
| RC-F11 Browsers tested in Chromium and Firefox only | Measured: 13 configurations | Medium | — | Liveness and the suite in Chromium, Edge, Firefox, WebKit | Changed |
| RC-F12 S-14 could not tell the daemon from the harness | Documented | Medium | — | Latencies over bound classified and still failures; RC-35; S-15 | Changed |
| RC-F13 Integration metadata of v0.5.0 (L-06) | Confirmed by reading | Medium | Two sources | One source, compared with the docs by a test | Fixed |
| RC-F14 No pre-release channel | Confirmed by reading | High | — | Pre-release publication; installers by name only | Fixed |
| RC-F15 Journeys not walked from a clean environment | 11 journeys on the release build | Low | — | None needed | Checked |
| N-01 serde 1.0.229 yanked | Registry | Low | Resolver problem upstream | serde 1.0.230 | Fixed |
| N-02 Installer job fetched the wrong release | CI | Low | Target read before the version | Read after | Fixed |
| N-03 Liveness scenarios' timing and window assumptions | Qualification runs | — (test) | Measured from the freeze; covered window | Measured from the last frame; both windows on screen | Fixed in the test |
| N-04 Edge slowed by DevTools went 30.5–38 s silent | Qualification runs | Low | The runner; the protocol applied | — | Documented |
| N-05 S-15 lives too short to see the memory plateau | 290-minute diagnostics | — | — | — | Measured (RC-F10) |
| N-06 WebKit `Tab` | Reading, WebKit | Low | Safari's default | Test uses `Option+Tab` | Documented |
| N-07 WebKit tmux view behind | 4 of 14 WebKit jobs | Low | Not found | — | Documented |
| N-08 Focus lost after creating a token | WebKit | Medium | Dialog content replaced | Focus restored | Fixed |
| N-09 WebGL context lost from the start | WebKit | Medium | Lost context taken for a working one | Counted as no WebGL | Fixed |
| N-10 Background tab never hidden in Chromium | Playwright | — (test) | DevTools focus emulation | Own browser, `noDefaults` | Fixed in the test |
| N-11 One key per read assumed | WebKit | — (test) | Reads may hold two keys | Bytes compared in order | Fixed in the test |
| N-12 WebKit on the hosted Apple silicon runner slow, WebGL out of memory | Memory samples of the runner | Low | The runner's virtual machine | — | Documented |
| N-13 "database is locked" in S-14 on Windows | Reproduced by reading the timing; unit test | High | Pool replaced connections every 30 min | Connections kept for the daemon's life | Fixed |
| N-14 Suspended-page reference taken too early | Edge on Windows | — (test) | PowerShell start-up | Reference when the process stopped | Fixed in the test |
| N-15 Idle terminal views cost a little processor time | Measured: 20 views, 0.2 to 0.5% of a core on Intel; echo p99 +0.09 ms on Linux x64 | Low | A liveness check per view every second | — (one timer for all views would need the liveness qualification again) | Documented |
| N-16 Public installer check failed on Windows after publication | Reproduced locally with a stand-in script | — (test) | `Out-String` wrapped at 120 columns; a switch splatted from a hashtable reached the installer as a stray `True` in Windows PowerShell 5.1 | Test fixed on `main` after publication; checked again on the published release | Fixed in the test |
| N-17 Lock test failed on Windows in CI on `main` after publication | Confirmed by reading | — (test) | The test told a new daemon by its process id; Windows gave it the killed daemon's id | Told by the daemon's `instance` | Fixed in the test |

## Runtime reliability

- **Liveness.** A terminal page sends a heartbeat at least every 10 seconds. After 30 seconds of silence the daemon marks it unresponsive and, if another window shows the session, gives that window control; after 120 seconds it disconnects it with code `4001`. The agent is never signalled ([terminal protocol](docs/terminal-protocol.md#liveness)).
- **Heartbeats and false positives.** A page busy for 18 seconds kept control in Chromium, Edge, Firefox and WebKit; slowed 6 and 20 times by DevTools for 70 seconds it kept control on Linux and macOS (longest silence 10.0 to 10.3 s); on the Windows runner it went 27.0 to 30.9 s silent, and past 30 s gave control to the window on screen, as the protocol says, never disconnected. A tab hidden for seven minutes stayed attached in Chromium on the five targets and Edge (RC-06).
- **Control.** In the final run control moved 30.6 to 31.3 s after a stuck page's last message and the page was disconnected 120.1 to 121.7 s after it, in 13 browser configurations; a suspended renderer process was disconnected and attached again when resumed; another window took control at once when asked; a page that answered again watched until the person took control (RC-05, RC-07, RC-08).
- **Reconnection.** 30 reloads during heavy output passed in seven configurations; S-14 and S-15 stop and kill the daemon, and every restart left nothing relaunched and no event lost (RC-03, RC-04).
- **Deterministic tests.** The daemon's liveness tests (`crates/bridge-daemon/tests/daemon/liveness.rs`) cover the silent controller, the frozen client that stops reading, the client that keeps answering, and control not taken back.

## Agent integrations

| Agent | Version | Platform | Native interaction | Verified capabilities | Status |
|---|---|---|---|---|---|
| Claude Code | 2.1.337, 2.1.339, 2.1.340 | Windows 11 | Real turns with v0.5.0, v0.5.1 and 1.0.0-rc.1 (2.1.340, release build): prompts, an approval answered in the terminal, the adapter turned off while it ran | Connected, turn started, turn completed, approval requested, approval resolved, disconnected; nothing after turning off; no prompt, file, tool or credential stored; `~/.claude/settings.json` unchanged | Stable on Windows |
| Claude Code | — | Linux, macOS | None; the hook command is tested with a synthetic agent on the five targets | — | Untested with the real agent |
| Codex CLI | 0.174.0 | Windows 11 | Launched with the adapter (v0.5.1); no turn (account limit); not run again | Notify command tested with Codex's documented payload, on three systems | Experimental |
| OpenCode | 1.19.4 | Windows 11 | Start, turn started, end of a turn (v0.5.1); not run again | The plugin run against a daemon with OpenCode 1.19.4's events on the five targets (RC-23) | Experimental |
| Gemini CLI | — | — | Not run | — | No adapter |

## Data privacy

- **Retention.** Events are kept as the [data management](docs/data-management.md) page says; replays say when retention removed events (RC-16).
- **Deletion.** Deleting a session removes its rows; SQLite can keep their bytes in free pages of the file and its log. RC-20 shows a marker written then deleted still in the file until `agent-bridge data compact`, and gone from the file and its log afterwards.
- **Maintenance.** `data compact` refuses while Agent Bridge runs and without confirmation, takes the instance lock, and checks the database before and after; nine kills during compaction left the database whole, with the same data and no stray file (RC-21).
- **Backups.** `data remove-backup` removes only a file named exactly like a backup of this folder.
- **Physical limits.** Copies outside the data folder (backups of the computer, blocks the disk or file system keeps after a rewrite) are out of reach, as [data management](docs/data-management.md) says. `secure_delete` stays off (+70% per screen save).
- **Results.** RC-18 to RC-21 and RC-29 pass.

## Public contracts

- **API.** Integration API 1.1, described by [`api/openapi.yaml`](api/openapi.yaml); a test checks every route, field and error against the daemon's answers (RC-11). No route, field or error changed since v0.5.1.
- **SDK.** Rust and TypeScript SDKs 1.0.0-rc.1, attached to the release. The SDKs of v0.5.0, v0.5.1 and the candidate were run against the candidate and v0.5.1 (RC-12, RC-13).
- **CLI.** The commands, options and JSON fields of v0.5.1 are kept; a test compares them with v0.5.1's output.
- **Adapter protocol.** Version 1, experimental for third parties.
- **Compatibility.** [Compatibility policy](docs/compatibility-policy.md): semantic versions, minor API versions kept within a major version, schema changes with a backup.
- **Proposed for 1.0.0.** The command line, the integration API 1.1 and its SDKs, the profile format 1 and the database upgrade policy can be frozen as they are; the adapter protocol and the Codex and OpenCode adapters stay experimental ([public contracts](docs/public-contracts.md)).

## Security audit

The [audit](docs/v1.0.0-rc.1-audit.md#security-audit) covered every entry into the daemon and every write outside its data folder, with the security probe (20 of 20 checks on the release build of `97777e0`).

- **Authentication.** Every route but the health check and the launch-link exchange needs a token; secrets stored as SHA-256 digests, compared in constant time; a known token id with a wrong secret answers like an unknown id.
- **Authorisation.** Scopes and resource limits in pages, streams, notifications and response times (RC-14, RC-F08).
- **Isolation.** Loopback only; Host and Origin checked before anything else; terminal sockets need the token in the subprotocol.
- **Dependencies.** `cargo audit` (259 crates): no vulnerability, unsafe-libyaml unmaintained and used by tests only; `npm audit`: none.
- **Residual risks.** Inline styles allowed by the Content Security Policy (no script); an adapter credential visible to the agent's children; tokens do not protect against programs running as the same user (L-12).
- **Corrections.** RC-F01, RC-F08, N-13.
- No critical or serious finding remains open.

## Supply-chain security

- **Pinned actions.** Every action is pinned to the commit of a verified tag, the tag in a comment.
- **Permissions.** `contents: read` by default; write permissions only in the publishing jobs; no persisted checkout credentials.
- **Provenance.** Build attestations for each archive (`actions/attest-build-provenance`); verified after publication (RC-43).
- **Checksums.** `SHA256SUMS` covers the five archives and two SDK packages; the installers check it before replacing anything.
- **SBOM.** None is published, as [release process](docs/release-process.md) says.
- **Reproducibility.** Builds are not bit-for-bit reproducible.

## User experience

- **Journeys.** Eleven journeys on the release build of `97777e0` from a clean data folder: Agent Bridge not running, first launch with `--no-browser`, port already in use, agent not installed, a profile pointing to a file that is not a program, a working tree deleted outside Agent Bridge, a token without the scope, a revoked token, a token limited to a project with API 1.0, a resource out of reach, Git not installed. Each message names the cause and, where there is one, the way out; none needed a change (RC-F15, [result](docs/measurements/v1.0.0-rc.1/ux-journeys/windows-x64.json)).
- **Installation.** Installer tests on the five targets in every shell and both PowerShells (RC-01, RC-37, RC-39 to RC-41).
- **Ergonomics.** Settings → Integrations says what each adapter was tested with (RC-F13); dialogs keep the focus (N-08).
- **Accessibility.** axe-core on the main views and dialogs in four engines: no violation; keyboard journeys pass in four engines; no manual keyboard audit (RC-31 PARTIAL, RC-32).
- **Real screenshots.** 21 of the 22 documentation screenshots were taken with the release build of `97777e0`; the 22nd is the real Claude Code session of v0.5.0 it is captioned with.

## Platform qualification

On `97777e0`: CI [48955151817](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48955151817) and the final Runtime qualification run [48955149805](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48955149805), each job on a hosted runner of its target.

| Job | Windows x64 | Linux x64 | Linux ARM64 | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Rust tests, web interface, end-to-end, SDKs (CI) | Pass | Pass | — | Pass | — |
| Installers, release binary check (CI) | Pass | Pass | Pass | Pass | Pass |
| Git operations, supervision and integration tests (G, Q, SUP, EXT, HARD) | Pass | Pass | Pass | Pass | Pass |
| Runtime scenarios (S-01 to S-13) | Pass | Pass | Pass | Pass | Pass |
| Terminal and Git performance against v0.5.1 | Pass | Pass | Pass | Pass | Pass |
| Integration API performance against v0.5.1 | Pass | Pass | Pass | Pass | Failed before measuring, twice (the runner could not resolve github.com); 12 pairs on the same commit in 48961859914 passed |
| Activity announcements | Pass (idle, busy) | Pass (idle, busy, one processor) | — | Pass (idle, busy) | — |
| Reload under heavy output | Pass (Chromium idle and half a processor, Firefox) | Pass (Chromium, Firefox) | — | Pass (Chromium, Firefox) | — |
| Installer stub | — | — | — | Pass | Pass |
| Liveness and the browser suite | Pass (Chromium, Edge, Firefox) | Pass (Chromium, Firefox) | Pass (Chromium, Firefox) | Chromium, Firefox pass; WebKit: every functional and liveness test passed, one "logged no errors" check failed on WebGL out of memory (N-12) | Pass (Chromium, Firefox, WebKit) |
| S-14 | Pass, 2 h | Pass, 2 h | Pass, 30 min | Pass, 2 h | Pass, 30 min |
| RC-35, then S-15 | Pass, 4 h | Pass, 4 h | Pass, 2 h | Pass, 4 h | Pass, 2 h |

The WebKit failure was not run again to make it pass: it is reported as it happened and documented.

## Endurance qualification

Final run 48955149805, release builds of `97777e0`, each a single continuous run on one hosted runner; every agent is the deterministic fixture, so no model was called. Full figures in the [qualification](docs/v1.0.0-rc.1-qualification.md#s-15).

**S-15**, 4 hours on Windows, Linux x64 and macOS Apple silicon, 2 hours on Linux ARM64 and macOS Intel: **passed every check on the five targets.**

- **Load:** 19 to 20 sessions at once (12 echoing what clients type, 6 printing in bursts with silences, the adapter's), 3 projects, 4 working trees, 12 typing clients, 12 terminal viewers of which a quarter read slowly and a quarter freeze, browser event sockets opened and closed at random, 20 integration clients with a minute of saturation every five minutes, 90 event streams renewed as their tokens are revoked or expire, 2 clients that follow the journal and resume, Git status read without pause, tokens created, revoked and expired without pause, 552 to 1,106 sessions created and deleted, one session stopped and started every seven minutes, the daemon stopped and killed twice each.
- **Events:** 1.5 to 3.0 million delivered to event sockets (206 to 212 a second); each resuming client received every event the journal held for it (16,016 to 32,382), no resync, no event missing.
- **Terminal:** 341,783 to 689,585 keystrokes echoed, none lost; echo p99 2.7 to 33.8 ms, slowest 1.6 s on Windows while the test process itself stalled 1.8 s. Viewer attach p95 1.6 to 21.7 ms.
- **Revocation and expiry:** 5,922 to 11,993 revocations per run, all told within 1 s (p95 1.5 to 18.6 ms, slowest 703 ms), expiries within 35 ms (bound 2 s).
- **Liveness:** every frozen viewer was disconnected with 4001 after 120.1 to 120.9 s (165 or 345 per run; the others were cut first by a restart, a session's stop or the run's end).
- **Restarts:** back in 0.25 to 1.4 s, no agent relaunched by the daemon.
- **Resources:** memory levelled off within each of the daemon's five lives on every target (resident peak 91.5 MiB on Windows to 129.3 MiB on Linux x64; on Linux x64 by a small margin, RC-F10); handles and sockets back to within one of the start; threads 68 to 71 on Linux; database 3.5 to 31.7 MiB, growing with the journal; daemon processor under load 12 to 31% of one core on average. A minute after the load: no subscription, request or Git process; one rate bucket and one adapter credential, the live ones; the 31 tokens the test keeps; no daemon or fixture process left.
- **Warnings:** one "sessions marked as interrupted" after each kill, as designed; on Windows six statements over a second within five minutes while the whole runner slowed, with no request failing.
- **Not covered by S-15:** retention (its journal stays under the 50,000-event limit; RC-16's tests cover it), notifications (the SUP tests), internal queue sizes (bounded in the code, not visible from outside).

**RC-35**, before S-15 in each job: 4 of 4 on the five targets.

**S-14**, 2 hours on Windows, Linux x64 and macOS Apple silicon, 30 minutes on Linux ARM64 and macOS Intel: passed every check on the five targets. On Windows the slowest echo was 3.7 s while the test process stalled 2.3 s, and the slowest revocation 993.5 ms (bound 1 s): within bounds, with little margin on that runner. On `7eaf205` the same run on Windows had three "database is locked" errors (N-13), fixed in `4c4eb15`.

**Continuous 24 hours: not completed.** It was started twice on the Windows development machine with half of S-15's load, on `49912e0`, and stopped from outside both times (after 52 minutes and after 2 hours 3 minutes) by the tool that ran it, because the computer was critically low on memory. Neither produced a result; the shorter runs above are not presented as one. It remains to be done before 1.0.0, on a machine with enough memory.

## Performance

The candidate against the published v0.5.1 binary on the same hosted runner, in alternated pairs (odd pairs v0.5.1 first, even pairs the candidate first); each figure is the median of the pairs, with a two-sided Mann-Whitney test. The terminal and Git measurements ran twice (the final run and [48969383530](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48969383530)), the integration API in 5 and then 12 pairs. The full tables, per target, are in the [qualification](docs/v1.0.0-rc.1-qualification.md#performance): start-up, idle processor and memory, memory with 1, 4, 10 and 20 sessions, terminal throughput, keystroke to echo, reconnection, stop, Git reads (idle, with an agent using Git, during S-11), the integration API (information, sessions, events page, latency p50/p95/p99 under load, stream revocation, memory per stream, adapter events, the hook), memory after session cycles, and installation size.

- **Differences that came back in the second run**, each small and documented:
  - processor with 20 sessions and 20 idle terminal views: 0.2 to 0.5% of one core on macOS Intel (p = 0.01), 0 to 0.45% on Windows (p = 0.08); none with 10 views. Each view's liveness is checked every second (N-15, a cost of RC-F01);
  - keystroke to echo p99 on Linux x64: 0.47 against 0.56 ms over 15 pairs in three runs (p = 0.05), p50 and p95 unchanged (N-15);
  - start-up on macOS Apple silicon: 26.2 against 33.0 ms over 10 pairs (p = 0.09), with pairs from 16 to 43 ms in both builds; no start-up step was added, the other targets show −6.7 to +3.8%; cause not found.
- **Differences of the final run that did not come back:** stop with 10 sessions on Windows (+45.4%, then −31.4%: a stop takes about 220 or 321 ms in both builds), Git reads during S-11 on Apple silicon (+41.7% at p50, then equal), terminal throughput on Windows and Intel. Not significant is not shown equal: these are figures the hosted runners cannot resolve (L-16).
- **Git reads during S-11:** p50 higher on Linux x64 in both runs (+53%, +33%) with overlapping pairs and a lower p95 in one; the code that answers these reads is unchanged, and their latency follows how many reads fit in each run.
- **Integration API:** a first 5-pair run on Linux x64 showed +27 to +31% on the information read; 12 pairs on the five targets did not reproduce it (−2.8%, p = 0.98). Under load the daemon used 12 to 19% less processor on Windows, Linux and macOS Intel, where latency was also 17 to 23% lower (p ≤ 0.04).
- **Memory:** idle and with 1 to 20 sessions within −0.8 to +4.5% (20 sessions: +0.0 to +1.5%); after fifty session cycles see RC-F10.
- **Installation size:** archives +1.0 to +2.0%, binaries +1.0 to +2.0%.

## Regression qualification

Every suite carried from earlier releases ran again on `97777e0`; none is counted from an earlier run. Details and counts in the [qualification](docs/v1.0.0-rc.1-qualification.md#regression).

| Suite | Where | Result |
|---|---|---|
| Rust workspace | CI, three systems | 363, 355 and 353 tests in 24 binaries; none failed or ignored |
| Web interface (Vitest) | CI | 199 tests in 26 files |
| Terminal fidelity | CI, Linux x64 | 9 of 9 recorded programs |
| End-to-end (Playwright) | CI, three systems | 56 in Chromium and 54 in Firefox on each |
| SDKs and API contract | CI, three systems | Passed |
| Installers | CI, five targets | No failure ([installer qualification](#installer-qualification)) |
| G-01 to G-22 | Final run, five targets | Passed |
| Q-01 to Q-08 | Final run, five targets, again with Apple's Git on both Macs | 8 of 8 on each |
| SUP-01 to SUP-28 | Final run, five targets | Passed |
| EXT-01 to EXT-35, HARD-01 to HARD-32 | Final run, five targets | Passed, but the native Codex and OpenCode runs (not run) |
| S-01 to S-13 | Final run, five targets | 48 of 48 on each |
| Activity announcements | Final run, 7 configurations | 0 failures |
| Reload under heavy output | Final run, 7 configurations | 30 of 30 and 2 of 2 in each |
| Browser suite and liveness | Final run, 13 configurations | See [platform qualification](#platform-qualification) |
| S-14 | Final run | Passed every check on the five targets (two hours on Windows, Linux x64 and macOS Apple silicon, 30 minutes on Linux ARM64 and macOS Intel) |

## Release candidate qualification

Each scenario with its preconditions, fixture, expected and actual result, evidence, tested commit, platform and limitations is in the [qualification](docs/v1.0.0-rc.1-qualification.md#release-candidate-scenarios).

| Scenario | | Status |
|---|---|---|
| [RC-01](docs/v1.0.0-rc.1-qualification.md#rc-01-clean-installation-and-first-launch) | Clean installation and first launch | PASS |
| [RC-02](docs/v1.0.0-rc.1-qualification.md#rc-02-multi-agent-workspace-workflow) | Multi-agent workspace workflow | PASS |
| [RC-03](docs/v1.0.0-rc.1-qualification.md#rc-03-terminal-session-recovery-after-browser-reload) | Terminal session recovery after browser reload | PASS |
| [RC-04](docs/v1.0.0-rc.1-qualification.md#rc-04-terminal-session-recovery-after-daemon-interruption) | Terminal session recovery after daemon interruption | PASS |
| [RC-05](docs/v1.0.0-rc.1-qualification.md#rc-05-frozen-terminal-client-detection) | Frozen terminal client detection | PASS |
| [RC-06](docs/v1.0.0-rc.1-qualification.md#rc-06-background-browser-tab-without-false-detachment) | Background browser tab without false detachment | PASS |
| [RC-07](docs/v1.0.0-rc.1-qualification.md#rc-07-terminal-control-recovery) | Terminal control recovery | PASS |
| [RC-08](docs/v1.0.0-rc.1-qualification.md#rc-08-obsolete-client-cannot-regain-control) | Obsolete client cannot regain control | PASS |
| [RC-09](docs/v1.0.0-rc.1-qualification.md#rc-09-git-worktree-safety-under-concurrent-use) | Git worktree safety under concurrent use | PASS |
| [RC-10](docs/v1.0.0-rc.1-qualification.md#rc-10-runtime-behaviour-under-sustained-git-activity) | Runtime behaviour under sustained Git activity | PASS |
| [RC-11](docs/v1.0.0-rc.1-qualification.md#rc-11-public-api-contract-validation) | Public API contract validation | PASS |
| [RC-12](docs/v1.0.0-rc.1-qualification.md#rc-12-sdk-backward-compatibility) | SDK backward compatibility | PASS |
| [RC-13](docs/v1.0.0-rc.1-qualification.md#rc-13-sdk-forward-compatibility) | SDK forward compatibility | PASS |
| [RC-14](docs/v1.0.0-rc.1-qualification.md#rc-14-integration-token-isolation) | Integration token isolation | PASS |
| [RC-15](docs/v1.0.0-rc.1-qualification.md#rc-15-sse-revocation-and-expiry-regression) | SSE revocation and expiry regression | PASS |
| [RC-16](docs/v1.0.0-rc.1-qualification.md#rc-16-historical-event-replay-and-retention) | Historical event replay and retention | PASS |
| [RC-17](docs/v1.0.0-rc.1-qualification.md#rc-17-integration-resource-bounds) | Integration resource bounds | PASS |
| [RC-18](docs/v1.0.0-rc.1-qualification.md#rc-18-secure-profile-export) | Secure profile export | PASS |
| [RC-19](docs/v1.0.0-rc.1-qualification.md#rc-19-imported-profile-review-safeguards) | Imported profile review safeguards | PASS |
| [RC-20](docs/v1.0.0-rc.1-qualification.md#rc-20-data-deletion-and-maintenance-policy) | Data deletion and maintenance policy | PASS |
| [RC-21](docs/v1.0.0-rc.1-qualification.md#rc-21-data-integrity-after-interrupted-maintenance) | Data integrity after interrupted maintenance | PASS |
| [RC-22](docs/v1.0.0-rc.1-qualification.md#rc-22-native-codex-adapter-qualification) | Native Codex adapter qualification | NOT TESTED |
| [RC-23](docs/v1.0.0-rc.1-qualification.md#rc-23-opencode-semantic-state-correctness) | OpenCode semantic state correctness | PASS |
| [RC-24](docs/v1.0.0-rc.1-qualification.md#rc-24-native-opencode-adapter-qualification) | Native OpenCode adapter qualification | NOT TESTED |
| [RC-25](docs/v1.0.0-rc.1-qualification.md#rc-25-native-claude-code-adapter-regression) | Native Claude Code adapter regression | PASS |
| [RC-26](docs/v1.0.0-rc.1-qualification.md#rc-26-native-agent-qualification-on-additional-operating-systems) | Native agent qualification on additional operating systems | NOT TESTED |
| [RC-27](docs/v1.0.0-rc.1-qualification.md#rc-27-adapter-activation-and-removal) | Adapter activation and removal | PASS |
| [RC-28](docs/v1.0.0-rc.1-qualification.md#rc-28-adapter-credential-isolation) | Adapter credential isolation | PASS |
| [RC-29](docs/v1.0.0-rc.1-qualification.md#rc-29-adapter-payload-confidentiality) | Adapter payload confidentiality | PASS |
| [RC-30](docs/v1.0.0-rc.1-qualification.md#rc-30-adapter-compatibility-metadata) | Adapter compatibility metadata | PASS |
| [RC-31](docs/v1.0.0-rc.1-qualification.md#rc-31-keyboard-only-workflow) | Keyboard-only workflow | PARTIAL |
| [RC-32](docs/v1.0.0-rc.1-qualification.md#rc-32-accessibility-regression) | Accessibility regression | PASS |
| [RC-33](docs/v1.0.0-rc.1-qualification.md#rc-33-dependency-security-audit) | Dependency security audit | PASS |
| [RC-34](docs/v1.0.0-rc.1-qualification.md#rc-34-workflow-supply-chain-audit) | Workflow supply-chain audit | PASS |
| [RC-35](docs/v1.0.0-rc.1-qualification.md#rc-35-recovery-after-interrupted-token-management) | Recovery after interrupted token management | PASS |
| [RC-36](docs/v1.0.0-rc.1-qualification.md#rc-36-extended-endurance-qualification) | Extended endurance qualification | PASS for the primary qualification; the 24-hour run NOT TESTED |
| [RC-37](docs/v1.0.0-rc.1-qualification.md#rc-37-upgrade-from-v051) | Upgrade from v0.5.1 | PASS |
| [RC-38](docs/v1.0.0-rc.1-qualification.md#rc-38-historical-database-migration) | Historical database migration | PASS |
| [RC-39](docs/v1.0.0-rc.1-qualification.md#rc-39-explicit-prerelease-installation) | Explicit prerelease installation | PASS |
| [RC-40](docs/v1.0.0-rc.1-qualification.md#rc-40-stable-installation-ignores-prereleases) | Stable installation ignores prereleases | PASS |
| [RC-41](docs/v1.0.0-rc.1-qualification.md#rc-41-explicit-return-to-the-stable-version) | Explicit return to the stable version | PASS |
| [RC-42](docs/v1.0.0-rc.1-qualification.md#rc-42-published-sdk-package-consumption) | Published SDK package consumption | PASS |
| [RC-43](docs/v1.0.0-rc.1-qualification.md#rc-43-release-artifact-integrity-and-provenance) | Release artifact integrity and provenance | PASS |
| [RC-44](docs/v1.0.0-rc.1-qualification.md#rc-44-published-binary-functional-verification) | Published binary functional verification | PASS |
| [RC-45](docs/v1.0.0-rc.1-qualification.md#rc-45-public-documentation-accuracy) | Public documentation accuracy | PASS |

## Acceptance criteria

Statuses use the brief's terms. Each scenario named is in the [qualification](docs/v1.0.0-rc.1-qualification.md).

**Criteria that depend only on checks of the published release:** AC-33, AC-49, AC-50, AC-51, AC-52, AC-56, AC-57, AC-58. They were identified before publication; each passed its check before publication where one exists (stand-in releases for the installers, packages built as the release builds them for the SDKs), and is marked PASS only after the published files pass.

| ID | Criterion | Critical | Status | Evidence |
|---|---|---|---|---|
| AC-01 | The release candidate preserves the existing product architecture and feature scope. | Yes | PASS | Feature freeze kept: fixes, qualification, documentation, distribution only ([audit](docs/v1.0.0-rc.1-audit.md#starting-point)) |
| AC-02 | Existing v0.5.1 user data is preserved during upgrade. | Yes | PASS | RC-37, RC-38 |
| AC-03 | Frozen terminal client behaviour is addressed by a documented and qualified liveness contract. | Yes | PASS | RC-05, RC-07; [terminal protocol](docs/terminal-protocol.md#liveness) |
| AC-04 | Background tabs and temporary system stalls do not cause unacceptable false detachments. | Yes | PASS | RC-06; liveness tests (a daemon that slept disconnects nothing); N-04 documented |
| AC-05 | Obsolete terminal clients cannot regain control implicitly. | Yes | PASS | RC-08 |
| AC-06 | Terminal reconnection and interrupted-session recovery remain functional. | Yes | PASS | RC-03, RC-04 |
| AC-07 | Terminal fidelity remains correct within the documented platform limits. | Yes | PASS | Fidelity 9 of 9, S-01 to S-13 on the five targets ([regression](#regression-qualification)) |
| AC-08 | Git safety and worktree protection remain effective. | Yes | PASS | RC-09, RC-10; G-01 to G-22, Q-01 to Q-08 on the five targets |
| AC-09 | Public API stability boundaries are documented. | Yes | PASS | [Public contracts](docs/public-contracts.md), [compatibility policy](docs/compatibility-policy.md) |
| AC-10 | The integration API matches its documented OpenAPI contract. | Yes | PASS | RC-11 |
| AC-11 | SDK compatibility is tested and accurately documented. | Yes | PASS | RC-12, RC-13 on Linux x64, Windows and macOS Apple silicon; [compatibility policy](docs/compatibility-policy.md) |
| AC-12 | API authorization and resource isolation remain effective. | Yes | PASS | RC-14, RC-F08 |
| AC-13 | SSE revocation, expiry and recovery guarantees remain effective. | Yes | PASS | RC-15, RC-16 |
| AC-14 | Integration resource usage remains bounded under prolonged load. | Yes | PASS | RC-17 |
| AC-15 | Default profile export preserves its privacy guarantees. | Yes | PASS | RC-18 |
| AC-16 | Imported profiles cannot execute automatically. | Yes | PASS | RC-19 |
| AC-17 | The data deletion and retention policy accurately describes what is removed and what may remain. | Yes | PASS | RC-20; [data management](docs/data-management.md) |
| AC-18 | Data maintenance operations do not corrupt unrelated user data. | Yes | PASS | RC-21 |
| AC-19 | The previously qualified Claude Code integration remains functional. | Yes | PASS | RC-25 (Claude Code 2.1.340, release build, Windows 11) |
| AC-20 | Codex is natively qualified where authorized environments permit, or remains explicitly experimental. | No | PASS | Experimental, with the reason in Settings → Integrations and the documentation; RC-22 not run, by decision |
| AC-21 | OpenCode does not claim successful task completion from ambiguous native events. | Yes | PASS | RC-23 |
| AC-22 | OpenCode is natively qualified where authorized environments permit, or remains explicitly experimental. | No | PASS | Experimental, as AC-20; RC-24 not run, by decision |
| AC-23 | Native agent qualification is extended to additional systems where authorized environments permit. | No | NOT TESTED | RC-26: real agents on Windows only, by decision for this candidate |
| AC-24 | Adapter credentials remain restricted to authorized executions. | Yes | PASS | RC-28 |
| AC-25 | Adapter activation and removal preserve unrelated native configuration. | Yes | PASS | RC-27; RC-25 (`~/.claude/settings.json` unchanged) |
| AC-26 | Adapter metadata matches actual tested capabilities and versions. | Yes | PASS | RC-30 |
| AC-27 | Adapter events and diagnostics exclude unauthorized private contents and secrets. | Yes | PASS | RC-29; RC-25 |
| AC-28 | The targeted application security audit is completed. | Yes | PASS | [Security audit](docs/v1.0.0-rc.1-audit.md#security-audit); security probe 20 of 20 |
| AC-29 | No unresolved applicable critical or serious release-blocking vulnerability remains. | Yes | PASS | Audit: none open |
| AC-30 | Dependency audits are completed and applicable findings are addressed. | Yes | PASS | RC-33; N-01 |
| AC-31 | GitHub Actions dependencies are pinned to verified immutable references. | Yes | PASS | RC-34 |
| AC-32 | Release workflow permissions follow least-privilege principles. | Yes | PASS | RC-34 |
| AC-33 | Release artifacts retain verified checksums and provenance. | Yes | PASS | RC-43: checksums, GitHub digests and attestations of the eight published files, in the release run and locally |
| AC-34 | SBOM availability and coverage are accurately documented. | No | PASS | [Release process](docs/release-process.md): no SBOM published |
| AC-35 | Existing supervision regression suites pass. | Yes | PASS | SUP-01 to SUP-28 ([regression](#regression-qualification)) |
| AC-36 | Existing integration regression suites pass. | Yes | PASS | EXT-01 to EXT-35, HARD-01 to HARD-32 but the native agent runs ([regression](#regression-qualification)) |
| AC-37 | Existing terminal and runtime regression suites pass. | Yes | PASS | S-01 to S-14 on the five targets; [regression](#regression-qualification) |
| AC-38 | S-14 recovery coverage addresses the remaining harness limitations. | Yes | PASS | RC-F12; RC-35 on the five targets |
| AC-39 | S-15 primary endurance qualification passes on all five distribution targets. | Yes | PASS | RC-36; [endurance](#endurance-qualification) |
| AC-40 | A continuous 24-hour endurance run is completed, or the remaining qualification requirement is documented. | No | PASS (documented, not completed) | RC-36; [audit](docs/v1.0.0-rc.1-audit.md#known-limitations) |
| AC-41 | No continuous unbounded resource growth is observed in the qualified endurance workloads. | Yes | PASS | RC-36; RC-F10 (Linux memory levels off after two to three hours) |
| AC-42 | Performance is compared against the published v0.5.1 release. | Yes | PASS | [Performance](#performance): every measure the brief names, on the five targets, twice for the terminal and Git |
| AC-43 | Significant performance regressions are investigated and documented. | Yes | PASS | [Performance](#performance); N-15 |
| AC-44 | Core backend functionality is qualified natively on all five targets. | Yes | PASS | [Platform qualification](#platform-qualification) |
| AC-45 | Browser qualification and platform-specific limitations are accurately documented. | Yes | PASS | RC-F11; [platform support](docs/platform-support.md#browsers) |
| AC-46 | Primary user workflows are qualified from clean environments. | Yes | PASS | RC-01, RC-02, RC-F15 |
| AC-47 | Keyboard navigation and automated accessibility checks pass within their documented scope. | Yes | PASS | RC-32; RC-31's automated keyboard journeys pass in four engines. Its scope says no person walked the interface with the keyboard alone, which is why RC-31 is PARTIAL |
| AC-48 | Historical database migrations are qualified within the advertised upgrade policy. | Yes | PASS | RC-38 |
| AC-49 | The prerelease can be installed explicitly on all five targets. | Yes | PASS | RC-39 with the published releases on the five targets; on Windows after the test's fix (N-16) |
| AC-50 | Default public installation continues to select the latest stable release. | Yes | PASS | RC-40: the documented command installed v0.5.1 and left the candidate alone, five targets; `releases/latest` is v0.5.1 |
| AC-51 | Return to the stable release follows a tested and documented procedure. | Yes | PASS | RC-41 with the published releases on the five targets; [installation](docs/installation.md#pre-releases) |
| AC-52 | Rust and TypeScript SDK packages work in external consumer projects. | Yes | PASS | RC-42: the published packages in projects of their own against the published binary; EXT-15, EXT-16 on three systems before publication |
| AC-53 | SDK distribution status is accurately documented. | Yes | PASS | Release files only, not on crates.io or npm ([public contracts](docs/public-contracts.md)) |
| AC-54 | Public documentation matches the implemented behaviour. | Yes | PASS | RC-45 |
| AC-55 | All new commits comply with the requested Git attribution rules. | Yes | PASS | [Git audit](#git-audit) |
| AC-56 | The release tag, product version, SDK versions and provenance are consistent. | Yes | PASS | [Release](#release): tag `v1.0.0-rc.1` on `96005b4`, binaries report 1.0.0-rc.1, SDK packages 1.0.0-rc.1, attestations made at `refs/tags/v1.0.0-rc.1` |
| AC-57 | The release is published as a prerelease without replacing the latest stable release. | Yes | PASS | [Release](#release): pre-release, not a draft; the latest release is v0.5.1 |
| AC-58 | Published artifacts pass their required post-publication checks. | Yes | PASS | RC-42 to RC-44 and the installer checks on the published release; one check failed on its test's defect, fixed and passed again (N-16) |
| AC-59 | Remaining limitations and unsupported configurations are accurately documented. | Yes | PASS | [Known limitations](#known-limitations) |
| AC-60 | No telemetry, remote service requirement or automatic agent orchestration is introduced. | Yes | PASS | Feature freeze; no telemetry code (the daemon has no HTTP client; it reaches the network only through Git, when the person clones a repository); it listens on loopback only; adapters only report, never answer or launch |

## Installer qualification

Before publication, the installer suites (`tests/installers`: installation, update, reinstallation, downgrade, uninstallation, concurrency, recovery, the installer contract, and the pre-release cases RC-39 to RC-41 against stand-in releases) ran in CI [48955151817](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48955151817) on the five targets with the build of `97777e0`:

| Suite | Windows x64 | Linux x64 | Linux ARM64 | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| `install.sh`, in each of five shells (Git Bash on Windows) | 125 tests: 71 pass, 54 skipped | 125 per shell: 116 pass, 9 skipped | 125 per shell: 116 pass, 9 skipped | 125 per shell: 115 pass, 10 skipped; under Rosetta 39: 36 pass, 3 skipped | 125 per shell: 115 pass, 10 skipped |
| `install.ps1`, PowerShell 5.1 and 7 | 111 tests: 93 pass, 18 skipped, in each | — | — | — | — |
| Release binary check (`published-check.mjs` on the release build) | 9 of 9 | 9 of 9 | 9 of 9 | 9 of 9 | 9 of 9 |

Skipped tests are those for another system or shell. Upgrade from v0.5.1 and v0.5.0 with user data (RC-37), going back to 0.5.1 only with `--allow-downgrade` (RC-41), and installing the pre-release only by name (RC-39, RC-40) passed in each.

After publication, the public installer checks (`tests/installers/public.sh`, `public.ps1`) ran with the real releases: the documented command installs v0.5.1, the candidate installs only by name and says it is a pre-release, the documented command then leaves it alone, it starts on the data v0.5.1 wrote, a second installation changes nothing, the uninstaller refuses while it runs, v0.5.1 comes back with `--allow-downgrade` and starts on the same data, and the uninstaller keeps the database.

| | Windows x64 | Linux x64 | Linux ARM64 | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Release run 48987015197 | Failed: a defect of the test (N-16) | Pass | Pass | Pass | Pass |
| Published release 48993482242 (first fix of the test) | Failed: the test's second defect (N-16) | Pass | Pass | Pass | Pass |
| Published release 48993858513 (both fixes) | Pass, Windows PowerShell 5.1 and PowerShell 7 | — | — | — | — |
| `published-check.mjs` and the example adapter on the published archive | Pass | Pass | Pass | Pass | Pass |

## Git audit

| Item | Value |
|---|---|
| Identity | `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>`, the identity configured in the repository; it was not changed |
| New commits | 59 from `aec8fca` to the commit that last updates this report: 51 up to the release commit `96005b4`, then 8 after publication ([release](#release)). Every one authored and committed by that identity, none signed, as in earlier versions |
| AI co-authors | none: no `Co-authored-by` or other trailer, and no message mentions a generator or an assistant (`git log --format=%B aec8fca..`); the one message naming Claude, `c4d3c4f` "Record the Claude Code 2.1.340 regression run", names the agent that was tested |
| History | `aec8fca` is an ancestor of the work; `main` moved only by fast-forward (`aec8fca` to `96005b4` for the release, then the commits after publication); no merge, no rewrite, no force push |
| Tags | `v1.0.0-rc.1` added (annotated, object `e9f72b0`, on `96005b4`). v0.2.3, v0.3.0, v0.4.0, v0.5.0 and v0.5.1 unchanged, locally and on GitHub; no tag moved or deleted |
| Branches | `release-candidate` (the work) and `main` pushed by fast-forward only; `agent-supervision`, `extensibility`, `git-integration`, `hardening`, `release-v0.2.0` and `v0.2.2` not touched |

## Release

| Item | Value |
|---|---|
| Release | [Agent Bridge v1.0.0-rc.1 — Release Candidate](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.1), published 2026-12-12 15:40 UTC by the release workflow |
| Kind | Pre-release, not a draft; never marked latest (`--prerelease --latest=false`); `releases/latest` is still v0.5.1, checked by the workflow and again afterwards |
| Tag | `v1.0.0-rc.1`, annotated (object `e9f72b0`), on `96005b4`, by the configured identity, not signed, like the earlier tags; no existing tag moved |
| Release run | [48987015197](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48987015197): web interface, five builds, the Intel build on an Intel Mac, the SDK packages, the installer suites on five systems, publication with `SHA256SUMS` and attestations, then the checks of the published release; 25 of 26 jobs passed, the Windows installer check failed on its test (N-16) |
| Notes | The `## [1.0.0-rc.1] - 2026-12-12` section of `CHANGELOG.md`, then the checksums and how to verify them; links resolve to the files at the tag |
| SDKs | Attached to the release only; nothing was published to crates.io or npm, and no name was reserved |

| File | Bytes | SHA-256 |
|---|---|---|
| `agent-bridge-v1.0.0-rc.1-x86_64-pc-windows-msvc.zip` | 5,818,387 | `b2a2aff96eca1a78cebf06308b5a36547fee44dff060fbdba40f330160c7e426` |
| `agent-bridge-v1.0.0-rc.1-x86_64-unknown-linux-gnu.tar.gz` | 5,731,885 | `368d74028e3c2721020209159e51cb1e0ed627d42f445d77957924e581edb4fa` |
| `agent-bridge-v1.0.0-rc.1-aarch64-unknown-linux-gnu.tar.gz` | 5,442,517 | `31f066507c0b3fce20561d333d0c1a5617691da1900d9b0ec77fae48f6c4733e` |
| `agent-bridge-v1.0.0-rc.1-aarch64-apple-darwin.tar.gz` | 5,237,952 | `9698210aed5223d34073bd69ccaaac0436c4124dcfcc201aeef88e6aeeca41c3` |
| `agent-bridge-v1.0.0-rc.1-x86_64-apple-darwin.tar.gz` | 5,600,094 | `99300cd7df97f88467b97e368f866b502a03d0c8ef1557e5812f486b4ab8c9d2` |
| `agent-bridge-sdk-1.0.0-rc.1.crate` | 23,522 | `38d9cfb92bcfe0b796baaeca6b7d4a8fad90214f647554c6ab562d9654248e09` |
| `agent-bridge-sdk-1.0.0-rc.1.tgz` | 11,439 | `e16807b236f5bbc6b019fde742d91483d5594b1dff0bbdeee8f7714f0cdda27a` |

**After publication.** Checked by the release run's last jobs and locally in an empty folder ([qualification](docs/v1.0.0-rc.1-qualification.md#after-publication)):

- checksums and GitHub's digests of the eight files, and their build attestations (made by `release.yml` at `refs/tags/v1.0.0-rc.1`): OK;
- each published binary reports `agent-bridge 1.0.0-rc.1`, upgrades a database written by v0.4.0, answers the integration API 1.0 and 1.1, runs the command line and profiles, and works with an adapter through the adapter protocol, on the five targets;
- the published SDK packages work in projects of their own against the published binary;
- the public installers: the documented command installs v0.5.1 and leaves an installed candidate alone, the candidate installs by name over v0.5.1 and opens its data, and v0.5.1 comes back with `--allow-downgrade` on the same data, on the five targets. On Windows the release run's check failed twice on defects of the test itself (N-16); fixed on `main`, it passed against the release as published, in Windows PowerShell 5.1 and PowerShell 7 ([48993858513](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48993858513)).

**Commits after publication**, on `main` only; the release, its tag and its files were not changed:

| Commit | What |
|---|---|
| `63d215e` | The public installer test reads the installer's output without wrapping it (N-16) |
| `ef03c89` | A Published release workflow, which runs the public installer tests of `main` against a release already published |
| `0c67935` | The public installer test passes `-AllowDowngrade` as the documentation writes it (N-16) |
| `04dd440` | The Published release workflow can run on one system |
| `c9258cf`, `a7bf592` | The after-publication record in the audit and the qualification; this report |
| `d03f406` | The lock test tells a restarted daemon by its instance, not its process id (N-17), after it failed on Windows in CI on `main` |
| the next one | N-17 recorded in the audit, the qualification and this report |

## Known limitations

From the [audit](docs/v1.0.0-rc.1-audit.md#known-limitations), where each says where it is documented for users:

- **Terminal liveness.** Each attached view is checked every second and sends a heartbeat every 10 seconds: with 20 idle views, up to half a percent of one core (N-15). A page busy or throttled for 20 to 30 seconds may lose control to another window on screen; it never loses its connection before 120 seconds of silence and gets control back only when the person takes it. On the hosted Windows runner a page slowed by DevTools went up to 38 seconds without sending anything (N-04).
- **Windows output while Git is read** (L-13, RC-F09): about three times slower on the hosted runner, typing unaffected, as since v0.4.0.
- **Linux memory** (RC-F10): under sustained load the daemon's memory rises for two to three hours, then levels off (about 170 MiB); `MALLOC_ARENA_MAX=2` lowers it at a cost in processor time.
- **Real agents** (L-01, L-02, L-05): Claude Code is the only agent qualified with real turns, on Windows only; Codex and OpenCode stay experimental, tested without a model; OpenCode gives plugins no event at exit; the 62 MB of packages OpenCode installs stay where it puts them (L-04).
- **Browsers.** WebKit is Playwright's build, not Safari; in Safari `Tab` reaches buttons only with `Option+Tab` or Safari's setting (N-06); in WebKit a moved tmux view sometimes showed an earlier screen, cause not found (N-07); WebKit on the hosted Apple silicon runner ran out of memory for WebGL at times (N-12). The liveness scenarios that need DevTools ran in Chromium and Edge only. No physical Mac was tested.
- **Integration API.** API 1.0 clients with a token limited to some resources must move to 1.1 (L-07); streams deliver at least once (L-08); a token limited to a project still sees notifications answer about 4% slower after much activity elsewhere, and a session of another project some 25 µs slower than one that does not exist (RC-F08).
- **Local trust model** (L-12): an adapter credential is visible to the agent's children; tokens do not protect against programs running as the same user; the SDKs are release files, not on crates.io or npm.
- **Notifications** (L-14): a program that prints and exits at once may or may not leave an unread notification.
- **Deleted data** (RC-F05): stays in the database file and its backups until `agent-bridge data compact` and `data remove-backup`; copies outside the data folder are out of reach.
- **Performance figures on macOS** (L-16): too noisy on the hosted runners to see a terminal regression under about 20%.
- **Accessibility.** Automated keyboard journeys and axe-core checks on the main views; no manual keyboard audit, no WCAG certification.
- **Distribution.** Binaries are not code-signed, so SmartScreen and macOS quarantine may ask before the first run; the archives carry build attestations; no SBOM; builds are not bit-for-bit reproducible.
- **Not qualified.** Windows on ARM, Linux distributions other than Ubuntu, more than 20 sessions at once, Safari itself, real agents on Linux and macOS.
- **Continuous 24-hour run:** not completed; two attempts on the development machine were stopped for lack of memory with no result. S-15's runs of two and four hours passed on the five targets.

## Release candidate verdict

**GO WITH DOCUMENTED LIMITATIONS.**

- Every critical acceptance criterion passed (55 of 55): 47 before publication, and the eight that depend on the published release (AC-33, AC-49 to AC-52, AC-56 to AC-58), identified as such before publication, after it. AC-23, not critical, was not tested by decision.
- Every finding RC-F01 to RC-F15 was fixed with a test that fails without the fix, or established and documented; N-13, a product defect found by the qualification (present since the first release), was fixed and the run that found it passed again.
- The qualification ran on the product code that is released, on the five targets, with v0.5.1 as the reference: no event or echo lost, no agent relaunched by the daemon, no late revocation, no resource left, memory that levels off.
- What is not proven is written where users read it: real agents only on Windows and only Claude Code, WebKit as Playwright's build and not Safari, the cost of the liveness check, Linux memory under sustained load, no continuous 24-hour run.
- After publication, the Windows installer check failed on two defects of its own test (N-16): the test was fixed and passed against the release as published. CI on `main`, for the report, then failed on Windows on a test that told a new daemon by its process id, which Windows had reused (N-17): fixed in the test, not run again to make it pass. The release was not changed.
- One failure of the final run stays a failure: WebKit on macOS Apple silicon, one "logged no errors" check on WebGL running out of memory on the hosted runner (N-12), with every functional and liveness test passed in that job. It was not run again to make it pass.

## Stable release readiness

**ADDITIONAL QUALIFICATION REQUIRED.**

No defect is known that 1.0.0 must fix: the fixes this candidate needed are in it, and its open findings are documented limitations of low severity. What 1.0.0 needs is qualification this candidate could not give:

1. **A continuous 24-hour endurance run**, on a machine with enough memory for S-15's whole load. The brief makes it an important objective before 1.0.0; two attempts on the development machine were stopped for lack of memory with no result, and shorter runs are not counted as one.
2. **Real agent turns on Linux and macOS** (RC-26, AC-23), at least for Claude Code, whose adapter is stable on Windows only; and a decision on Codex and OpenCode, which stay experimental until a real turn of each is reported.
3. **The published pre-release in use**: the post-publication checks of this release ([release](#release)), and feedback from people installing it by name, before its contracts are frozen.
4. **What the hosted runners cannot show**: a physical Mac, Safari itself rather than Playwright's WebKit (N-06, N-07, N-12), and a manual keyboard audit (RC-31, PARTIAL).

Worth deciding before 1.0.0, not blocking: one timer for all terminal views instead of one per view (N-15), and the index that would remove the last 4% timing difference for limited tokens (RC-F08), both of which would need their qualification again.
