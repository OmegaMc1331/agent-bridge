# Agent Bridge v0.2.3 — Delivery report

Release: **Agent Bridge v0.2.3 — Runtime Reliability**, a corrective release of v0.2.2. It fixes two defects in how session activity reaches clients, makes terminals affordable on machines whose browser draws WebGL in software, lets the runtime report its own progress, and qualifies the terminal runtime under load on the five targets. It adds no feature, no API change other than one read-only diagnostics endpoint, and no database migration.

## Executive summary

v0.2.2 left four post-release fixes unpublished, an intermittent heavy-output failure on Windows Chromium, an intermittent installer fixture failure on macOS, and no way to see which stage of the terminal pipeline stalled. The work for v0.2.3:

- **Session activity.** The initial-activity race fixed after v0.2.2 (F-01) ships in the binaries. The qualification found a second, more frequent defect (F-06): session views reported the raw unread flag, and a change undone inside the 250 ms announcement window was never announced, so a window could keep a session marked unread forever. It failed the end-to-end scenario 16 times in 60 on Linux; with the fix, 0 in 240 runs on four platforms. Session views now report the announced value.
- **Windows Chromium heavy output (F-02): REPRODUCED AND MITIGATED.** Headless Chromium on the hosted runners draws WebGL with SwiftShader, on the processor; ConPTY's throughput collapses when the processor is saturated. Terminals now use the DOM renderer when WebGL is software. Windows Chromium passed 30 of 30 reload runs idle and 30 of 30 with half the processors busy.
- **Observability (F-05).** Per-session counters, `GET /api/v1/sessions/{id}/diagnostics`, `window.agentBridgeTerminals()` and debug log lines, none of which carries terminal content.
- **Runtime qualification.** Ten scenarios from 1,000 to 1,000,000 lines, session cycles, repeated activity, reload and resize tests, and an interleaved performance comparison with v0.2.2, natively on the five targets. Windows ConPTY was shown to repaint over lines after a resize during heavy output (F-09); the daemon delivers every byte.
- **Test reliability.** The macOS installer stub (F-03) missed `SIGINT` 616 times in 800 trials at first, 3 times in 8,000 after the first fix, and never in 24,000 after the second. The qualification also found defects in its own harness and in the replaying fixture (F-07, F-08, F-11, F-14); all are fixed and the daemon was not changed for them. A single Windows screen mismatch after resizes (F-13) did not recur in 202 further Windows runs; it is probably a check made while ConPTY repainted, which is not confirmed.

Every criterion, AC-01 to AC-26, is PASS with evidence. v0.2.3 is published, with verified provenance. The verdict is **GO WITH DOCUMENTED LIMITATIONS**.

## Baseline

| Item | Value |
|---|---|
| v0.2.2 tag | annotated tag `c58f859` of commit `b9a4513`; CI [47450560851](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47450560851) and release run [47453659885](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47453659885) green; published 2026-12-05 with five archives and `SHA256SUMS` |
| `main` at the start | `ffc810f`, CI [47475313846](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47475313846) green |
| Post-release commits on `main` | `949c585` (installer lock record), `0fce991` (published-release check), `4ae95f5` (F-01), `b5a459b` (F-03), two report updates |
| Reference failures | run [47460795256](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47460795256): Windows Chromium heavy-output reload (F-02) and macOS installer interruption tests (F-03) |
| Work branch | `runtime-reliability`, from `ffc810f` |
| Test counts at v0.2.2 | Rust 163 (Windows), web unit 69, end-to-end 44 × 2 browsers |

## Audit findings

The full audit is [docs/v0.2.3-audit.md](docs/v0.2.3-audit.md).

| Finding | Reproduction | Root cause | Fix | Evidence | Remaining limitation |
|---|---|---|---|---|---|
| F-01 First unread output of a new session not announced | Daemon test failed 34 / 240 on busy Linux (47459759460) | The announcer compared the first value with the value when it started, not with "read" | `4ae95f5`; announcer extracted and tested with a paused clock (`775939b`) | Deterministic test fails on the old logic (47521657012, job 145679148335); activity tests 0 failures in 1,000 × 3 Linux loads and 300 × Windows/macOS loads | None known |
| F-02 Windows Chromium heavy-output reload timeout | Conditions reproduced: WebGL in software, 30 runs, median 14.5 s, one at 58.4 s of 60 (47521657012) | Software WebGL (SwiftShader) competes with ConPTY for a saturated four-processor runner; ConPTY's throughput collapses under processor contention | `d8dc7e0`: DOM renderer when WebGL is software | 30 / 30 on every platform and browser (47521563097); final qualification 30 / 30 each, including Windows Chromium with half the processors busy | ConPTY's sensitivity to a saturated processor is a Windows property; the exact >60 s failure was not seen again |
| F-03 macOS installer stub missed `SIGINT` | 616 misses in 800 with the old order (47473305650); after the first fix, 3 in 8,000 (47542988074, 47547916552) | bash 3.2 carries on after `SIGINT` when the foreground command it waits for exits normally, even with the signal trapped: first the trap came after the barrier, then the barrier's `mv` still ran in the foreground | `b5a459b`: trap before the barrier; `1681b7c`: `mv` in the background, awaited with the `wait` builtin (fixture only); trials record the process group on a miss (`292ef25`) | `mv` in the background: 0 misses in 24,000 `/bin/sh` trials (47551638409) against 3 in 8,000 for the unchanged stub on the same runners (47550521523); interruption tests 5 / 5 per shell on both macOS runners in every qualification run | None known; the installers were never involved |
| F-04 Post-release fixes not released | `git tag --contains` | Fixes landed after the tag | v0.2.3 descends from all four; none re-applied | `git merge-base --is-ancestor` for each | None |
| F-05 No runtime observability | — | Missing capability | Counters, diagnostics endpoint, browser counters, debug logs (`b5b03e9`, `d930d72`, `8b0c14e`, `a4f93a2`, `000bd99`) | Daemon test checks the counters and that diagnostics hold only numbers and booleans | Diagnostics exist only for running sessions |
| F-06 A window could keep a session marked unread after it was read | End-to-end scenario 16 / 60 on Linux (47525097265) | Views reported the raw flag; a change undone inside the 250 ms window was never announced, so nothing corrected the client | `705ae5d`: views report the announced value | 0 / 240 on four platforms (47528567955); control with raw views fails the new daemon test 5 / 20 on Linux (47528603404) | H-01, H-02, H-03: ordering windows not observed, documented |
| F-07 Screen read failed on a saturated runner | Helper closed a socket still connecting (47521657012) | Settle timer started before the socket opened | `e4d162a` | No recurrence in later runs | None |
| F-08 Qualification harness missed REP-compressed text | S-05 at 1,000,000 lines timed out on every platform (47521563097) | Snapshot writes repeated characters with `REP`; harness matched raw bytes | `8a90808`: also match the rendered screen | Reruns 3 / 3 (47523022135, 47525097265); final qualification passes | None |
| F-09 Windows: lines missing from the history after resizes during heavy output | S-08 at rest: 2 / 3 runs, 12 lines each (47526778292) | ConPTY repaints its screen after a resize and draws over lines it already sent; the daemon follows the stream exactly | Qualification distinguishes it from daemon loss: a gap passes only if every missing line is in the stream and an independent emulator lacks it too (`e2cdfca`) | Every missing line was in the stream (contiguous offsets, no resync) and absent from xterm.js too; 2 / 20 more runs (47542089492); none on Linux or macOS | Platform limitation, documented in README and platform support |
| F-10 Windows daemon held more handles after the qualification | +44, then +37 handles above the cold start | Warm-up of the first sessions; flat afterwards | Check compares the end with the level session cycles settle at (`3d98200`) | 10 cycle rounds flat at 200 handles (47542988074); 40 rounds flat on Linux (47545981767) | None |
| F-11 New measurement script missed a mid-burst line | 8-pair runs stopped on three platforms (47526117091, 47528781760) | Text trimmed before the search; readers resynchronised past the line | `644222f`, `db73f56`: search before trimming, attach by stream offset | 8-pair run passes on five platforms (47541879157) | None |
| F-12 Full snapshot on Windows 12% slower than the published v0.2.2 binary | 8 interleaved pairs, p = 0.001 (47541879157) | Build difference: the v0.2.2 and v0.2.3 sources built alike differ by 1.6%, p = 0.67 (47545399359) | None needed; release binaries come from the same workflow as v0.2.2's | Published v0.2.3 against published v0.2.2 after release: 1.165 against 1.17 ms, −0.4%, p = 0.83, twelve alternating rounds (47570947613) | None |
| F-13 Windows: a client attached after S-08 showed the screen one row further scrolled | 1 of 21 runs (47547916552); 0 of 160 further runs (47550230550) | Probable: the check ran while ConPTY was still repainting after the final resize (end states of the 21 runs; Linux and macOS late clients match the same kind of state); not confirmed | `a8d6ce0`: checks wait until the terminal has printed nothing for 1 s, within 15 s; a late-client mismatch now reports whether the terminal printed meanwhile | S-08 21 / 21 on every target in the last two qualifications (47553120082, 47559816470) | Cause not confirmed; a real restoration fault would still fail the check |
| F-14 A rebuilt vim view differed from a live terminal after a brief narrowing | Whole end-to-end suite 1 of 14 (47553120082); 1 of 48 runs with resizes logged (47557713449) | The replaying test fixture checked the size every 50 ms and missed a narrowing that lasted 175 ms, so it did not redraw; the engine then keeps what the narrower size cut off, as documented, while xterm.js shows it again | `a041c0c`: on Linux and macOS the fixture redraws on every `SIGWINCH` (test fixture only) | Forced 10 ms narrowings: 18 / 30 (Linux) and 29 / 30 (macOS) differ with the old fixture, 0 / 30 on each with the new one (47559122003); whole suite 14 / 14 on the release commit (47559816470) | The engine/xterm.js difference for programs that do not redraw remains, as documented in the README |

## Session activity qualification

| Configuration | Runs | Failures |
|---|---|---|
| Linux, at rest | 1,000 | 0 |
| Linux, every processor busy | 1,000 | 0 |
| Linux, pinned to one processor | 1,000 | 0 |
| Windows, at rest | 300 | 0 |
| Windows, every processor busy | 300 | 0 |
| macOS Apple silicon, at rest | 300 | 0 |
| macOS Apple silicon, every processor busy | 300 | 0 |

Each run executes the announcer unit tests (paused clock) and the daemon test `output_missed_by_hidden_views_stays_unread_until_seen` (final qualification run 47559816470 on the release commit `bae5e7a`; the earlier runs 47553120082 and 47542988074 gave the same totals). Further evidence:

- the end-to-end scenario, which checks the marker in the browser against the API, 60 times on each of four platforms with the fix, without a failure (47528567955);
- `a_client_that_follows_responses_and_events_ends_with_the_daemons_flag`: ten sessions, the value a client derives from the creation response, the session updates and the activity events equals the daemon's; it fails 5 / 20 on Linux with views reverted to the raw flag;
- S-03 and S-06 check that output with no visible viewer is unread, under 100,000-line bursts, on the five targets.

Guarantee, documented in [docs/runtime-qualification.md](docs/runtime-qualification.md#session-activity): every change is announced at most 250 ms after it, with the value current then; a new session's first output is announced; session views carry the announced value; a lagging event client receives `resync`.

## Windows Chromium investigation

1. **Reference failure** (47460795256): after 60 s the daemon's own screen showed line 66,915 of 100,000; Firefox passed in 4.5 s in the same job. The daemon was still receiving output, so the browser was not the stage that stopped.
2. **Instrumentation** (F-05): the test records the time to reload, to the live terminal, to the daemon reaching the end, to the browser showing it, and the fixture's production time; it samples daemon and browser counters every 250 ms and stops with the last sample after 15 s without progress. The 60 s limit, the 100,000 lines and the browser were not changed.
3. **Measurements**: Chromium's WebGL is SwiftShader on the runners. On `windows-latest`, a burst drawn with WebGL took 8.1–17 s, with the DOM renderer 2.8–3.4 s (47518794299). 30,000 lines through ConPTY took ~270 ms idle, 16.7 s with one busy loop per processor, 78 s with two. With WebGL in software, 30 runs produced the burst in 14.5 s median, max 58.4 s (47521657012).
4. **Hypotheses**: daemon stall refuted (PTY reads continue, no resync, no blocked send); browser drawing the largest processor consumer while WebGL is software; ConPTY slowdown measured directly; timeout too short for normal work refuted (2–4 s when the processor is free).
5. **Correction**: DOM renderer when WebGL reports a software renderer. Browsers with hardware acceleration keep WebGL.
6. **After**: Windows Chromium 30 / 30, produced in 2.9 s median, no resync (47521563097); final qualification 30 / 30 idle and 30 / 30 with half the processors busy, and the whole suite twice in each configuration.

**Classification: REPRODUCED AND MITIGATED.** The failure's conditions were reproduced to within 1.6 s of the limit, the cause was identified by measurement, and the product change removes the main competitor for the processor. ConPTY's behaviour under processor saturation remains.

## Runtime stress tests

Final qualification run 47559816470 on the release commit `bae5e7a`, natively on each target (`node scripts/runtime-qualification.mjs`: 1,000, 10,000 and 100,000 lines of seven kinds of output, then 1,000,000 lines, then S-08 twenty times). The two runs before it, 47542988074 and 47553120082, passed every scenario too.

| ID | Scenario | Linux x86_64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|---|
| S-01 | Single burst, every kind, up to 1,000,000 lines | PASS | PASS | PASS | PASS | PASS |
| S-02 | Four concurrent bursts | PASS | PASS | PASS | PASS | PASS |
| S-03 | Burst while the only view is hidden | PASS | PASS | PASS | PASS | PASS |
| S-04 | Reload in the middle of the burst | PASS | PASS | PASS | PASS | PASS |
| S-05 | Client that stops reading, up to 1,000,000 lines | PASS | PASS | PASS | PASS | PASS |
| S-06 | Burst with no client attached | PASS | PASS | PASS | PASS | PASS |
| S-07 | 40 clients connecting and leaving | PASS | PASS | PASS | PASS | PASS |
| S-08 | 20 resizes during the burst, 21 runs | PASS | PASS | PASS (gaps that ConPTY overwrote, F-09) | PASS | PASS |
| S-09 | 20 lines typed during the burst | PASS | PASS | PASS | PASS | PASS |
| S-10 | Memory, peak RSS at 100,000 / 1,000,000 lines (bound 128 MiB) | 40.9 / 27.1 MiB | 40.7 / 24.9 MiB | 28.4 / 23.4 MiB | 47.3 / 20.3 MiB | 32.5 / 24.3 MiB |
| — | 10 rounds of 8 sessions started, watched and deleted (handles) | flat at 24 | flat at 24 | flat at 200 | flat at 26 | flat at 25 |

Every burst checks the daemon's history line by line, contiguous frames on every client, every client's screen against the daemon's, a client attached afterwards, and peak memory. One million lines of ASCII went through at 54.4 MiB/s on Linux x86_64, 58.6 MiB/s on Linux ARM64, 38.6 MiB/s on Apple silicon, 9.4 MiB/s on Windows and 12.3 MiB/s on macOS Intel; single runs on shared runners, which varied by up to half between qualifications. All 38 checks passed on each target, including the resource check.

## Terminal fidelity

- Terminal fidelity recordings (seven real programs, two scripted) pass in CI on the release commit.
- The end-to-end suite (44 tests × Chromium and Firefox) passes on Windows, Linux and macOS in CI; it includes native input, Ctrl+C, a TUI, ANSI colours, Unicode and the reconstruction of terminals against a live one. In the final qualification on the release commit it ran twice per browser and platform and passed 14 of 14 runs. In the run before, 13 of 14 passed; the failure was F-14, a test fixture defect, fixed in between.
- The interface check (a real shell started from the interface and typed into, and Vim where installed) passes in CI on three platforms.
- S-01 to S-10 cover ASCII, Unicode, ANSI, long lines, cursor movement, output without newlines and the alternate screen.

## Performance

Measured with `scripts/measure.mjs`: the published v0.2.2 binary and the candidate alternately, eight runs each, on GitHub's hosted runners (four processors, three on Apple silicon, no GPU), with release builds, the deterministic fixture, a fresh data directory per run, Node.js 24 (run 47541879157; raw files in `docs/measurements/v0.2.3-comparison/`). Each cell gives the median of the eight runs and, in brackets, their p95. The qualification states the 10% threshold, the coefficient of variation (CV) and an exact two-sided Mann–Whitney p over the two sets of runs.

**Linux x86_64** (Intel(R) Xeon(R) 6975P-C, 4 processors, 8 runs of each build)

| Metric | v0.2.2 | v0.2.3 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 8.55 (p95 8.90) | 8.20 (p95 8.40) | -4.1% | Within 10% (p = 0.01); CV 4% |
| Idle CPU (%) | 0 (p95 0) | 0 (p95 0) | 0% | Within 10% (p = 1.00); CV 0% |
| Idle memory (MiB) | 13.5 (p95 13.6) | 13.8 (p95 14.0) | +1.9% | Within 10% (p < 0.01); CV 1% |
| Memory, 1 session (MiB) | 14.8 (p95 14.9) | 15.0 (p95 15.4) | +1.4% | Within 10% (p < 0.01); CV 1% |
| Memory, 4 sessions (MiB) | 16.1 (p95 16.4) | 16.4 (p95 16.8) | +1.6% | Within 10% (p < 0.01); CV 1% |
| Memory, 10 sessions (MiB) | 18.9 (p95 19.0) | 18.9 (p95 19.2) | +0.5% | Within 10% (p = 0.15); CV 1% |
| Throughput (MiB/s) | 55.4 (p95 57.2) | 52.9 (p95 56.1) | -4.6% | Within 10% (p = 0.19); CV 4% |
| Keystroke echo p50 (ms) | 0.30 (p95 0.36) | 0.29 (p95 0.36) | 0% | Within 10% (p = 0.86); CV 21% |
| Keystroke echo p95 (ms) | 41.4 (p95 41.5) | 41.3 (p95 41.4) | -0.1% | Within 10% (p = 0.26); CV 0% |
| Full snapshot (ms) | 0.69 (p95 0.78) | 0.69 (p95 0.78) | +0.7% | Within 10% (p = 0.90); CV 10% |
| Reconnection (ms) | 0.86 (p95 0.94) | 0.88 (p95 0.92) | +1.7% | Within 10% (p = 0.28); CV 4% |
| Restoration during a burst (ms) | 89.9 (p95 96.9) | 91.7 (p95 127) | +1.9% | Within 10% (p = 0.65); CV 13% |
| Burst alone (ms) | 146 (p95 150) | 145 (p95 149) | -0.6% | Within 10% (p = 0.33); CV 11% |
| Burst with a stalled client (ms) | 146 (p95 147) | 146 (p95 150) | +0.1% | Within 10% (p = 0.51); CV 13% |

**Linux ARM64** (unknown, 4 processors, 8 runs of each build)

| Metric | v0.2.2 | v0.2.3 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 10.5 (p95 10.8) | 10.5 (p95 12.6) | 0% | Within 10% (p = 0.61); CV 7% |
| Idle CPU (%) | 0 (p95 0) | 0 (p95 0) | 0% | Within 10% (p = 1.00); CV 0% |
| Idle memory (MiB) | 12.2 (p95 12.2) | 12.4 (p95 12.4) | +1.6% | Within 10% (p < 0.01); CV 0% |
| Memory, 1 session (MiB) | 13.4 (p95 13.4) | 13.4 (p95 13.4) | 0% | Within 10% (p = 1.00); CV 0% |
| Memory, 4 sessions (MiB) | 14.8 (p95 15.1) | 14.8 (p95 15.0) | 0% | Within 10% (p = 0.36); CV 1% |
| Memory, 10 sessions (MiB) | 17.2 (p95 17.5) | 17.5 (p95 17.6) | +1.7% | Within 10% (p = 0.43); CV 1% |
| Throughput (MiB/s) | 51.1 (p95 52.2) | 51.6 (p95 52.8) | +1.0% | Within 10% (p = 0.43); CV 2% |
| Keystroke echo p50 (ms) | 0.29 (p95 0.30) | 0.29 (p95 0.31) | 0% | Within 10% (p = 0.48); CV 4% |
| Keystroke echo p95 (ms) | 40.9 (p95 41.1) | 40.8 (p95 41.1) | -0.1% | Within 10% (p = 0.67); CV 0% |
| Full snapshot (ms) | 0.88 (p95 0.99) | 0.91 (p95 0.99) | +3.4% | Within 10% (p = 0.45); CV 6% |
| Reconnection (ms) | 1.29 (p95 1.40) | 1.23 (p95 1.45) | -5.0% | Within 10% (p = 0.40); CV 7% |
| Restoration during a burst (ms) | 98.4 (p95 104) | 99.3 (p95 106) | +0.9% | Within 10% (p = 0.43); CV 4% |
| Burst alone (ms) | 149 (p95 157) | 150 (p95 155) | +0.7% | Within 10% (p = 0.74); CV 9% |
| Burst with a stalled client (ms) | 153 (p95 161) | 153 (p95 156) | -0.4% | Within 10% (p = 0.55); CV 8% |

**Windows x86_64** (AMD EPYC 7763 64-Core Processor, 4 processors, 8 runs of each build)

| Metric | v0.2.2 | v0.2.3 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 61.3 (p95 126) | 59.7 (p95 75.5) | -2.6% | Within 10% (p = 0.34); CV 31% |
| Idle CPU (%) | 0 (p95 0) | 0 (p95 0) | 0% | Within 10% (p = 1.00); CV 0% |
| Idle memory (MiB) | 14.9 (p95 14.9) | 14.9 (p95 14.9) | 0% | Within 10% (p = 1.00); CV 0% |
| Memory, 1 session (MiB) | 18.8 (p95 18.9) | 18.7 (p95 18.7) | -0.3% | Within 10% (p = 0.05); CV 0% |
| Memory, 4 sessions (MiB) | 20.2 (p95 20.3) | 20.3 (p95 20.4) | +0.5% | Within 10% (p = 0.38); CV 0% |
| Memory, 10 sessions (MiB) | 23.1 (p95 23.2) | 23.2 (p95 23.4) | +0.4% | Within 10% (p = 0.07); CV 1% |
| Throughput (MiB/s) | 7.50 (p95 7.70) | 7.60 (p95 7.80) | +1.3% | Within 10% (p = 0.16); CV 5% |
| Keystroke echo p50 (ms) | 0.56 (p95 0.57) | 0.55 (p95 0.56) | -1.8% | Within 10% (p = 0.31); CV 1% |
| Keystroke echo p95 (ms) | 13.6 (p95 15.8) | 10.2 (p95 15.8) | -25.3% | Above 10%, not significant (p = 0.17); CV 21% |
| Full snapshot (ms) | 0.85 (p95 0.92) | 0.96 (p95 1.00) | +12.4% | Slower than the published binary (p = 0.001), not between the sources, and not between the two published binaries (see below); CV 5% |
| Reconnection (ms) | 1.54 (p95 1.63) | 1.58 (p95 1.78) | +2.6% | Within 10% (p = 0.62); CV 6% |
| Restoration during a burst (ms) | 770 (p95 786) | 771 (p95 910) | +0.1% | Within 10% (p = 0.43); CV 6% |
| Burst alone (ms) | 837 (p95 859) | 839 (p95 1084) | +0.3% | Within 10% (p = 0.12); CV 9% |
| Burst with a stalled client (ms) | 835 (p95 865) | 844 (p95 983) | +1.1% | Within 10% (p = 0.06); CV 5% |

**macOS Apple silicon** (Apple M1 (Virtual), 3 processors, 8 runs of each build)

| Metric | v0.2.2 | v0.2.3 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 33.0 (p95 43.7) | 34.6 (p95 54.1) | +5.0% | Within 10% (p = 0.51); CV 22% |
| Idle CPU (%) | 0 (p95 0) | 0 (p95 0.10) | 0% | Within 10% (p = 1.00); CV 265% |
| Idle memory (MiB) | 11.3 (p95 11.3) | 11.3 (p95 11.3) | 0% | Within 10% (p = 1.00); CV 0% |
| Memory, 1 session (MiB) | 12.9 (p95 13.0) | 13.0 (p95 13.0) | +0.8% | Within 10% (p = 0.31); CV 1% |
| Memory, 4 sessions (MiB) | 14.3 (p95 14.5) | 14.3 (p95 14.5) | 0% | Within 10% (p = 0.67); CV 1% |
| Memory, 10 sessions (MiB) | 17.0 (p95 17.2) | 17.0 (p95 17.1) | 0% | Within 10% (p = 1.00); CV 8% |
| Throughput (MiB/s) | 21.5 (p95 29.7) | 20.6 (p95 24.5) | -4.6% | Within 10% (p = 0.65); CV 20% |
| Keystroke echo p50 (ms) | 0.32 (p95 0.41) | 0.29 (p95 0.38) | -10.9% | Above 10%, not significant (p = 0.34); CV 16% |
| Keystroke echo p95 (ms) | 0.64 (p95 1.41) | 0.60 (p95 0.89) | -4.7% | Within 10% (p = 0.29); CV 41% |
| Full snapshot (ms) | 0.82 (p95 1.10) | 0.83 (p95 2.42) | +1.8% | Within 10% (p = 0.72); CV 54% |
| Reconnection (ms) | 1.70 (p95 3.76) | 1.60 (p95 2.01) | -5.6% | Within 10% (p = 0.80); CV 45% |
| Restoration during a burst (ms) | 233 (p95 276) | 240 (p95 316) | +3.3% | Within 10% (p = 0.65); CV 15% |
| Burst alone (ms) | 272 (p95 341) | 274 (p95 360) | +0.8% | Within 10% (p = 0.80); CV 15% |
| Burst with a stalled client (ms) | 266 (p95 387) | 271 (p95 388) | +2.1% | Within 10% (p = 0.80); CV 20% |

**macOS Intel** (Intel(R) Core(TM) i7-8700B CPU @ 3.20GHz, 4 processors, 8 runs of each build)

| Metric | v0.2.2 | v0.2.3 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 28.6 (p95 30.4) | 27.9 (p95 36.3) | -2.1% | Within 10% (p = 0.12); CV 10% |
| Idle CPU (%) | 0 (p95 0) | 0 (p95 0) | 0% | Within 10% (p = 1.00); CV 0% |
| Idle memory (MiB) | 8.90 (p95 9.00) | 9.00 (p95 9.00) | +1.1% | Within 10% (p = 0.12); CV 1% |
| Memory, 1 session (MiB) | 10.5 (p95 10.6) | 10.6 (p95 10.6) | +1.0% | Within 10% (p = 0.03); CV 0% |
| Memory, 4 sessions (MiB) | 12.1 (p95 12.2) | 12.2 (p95 12.2) | +0.8% | Within 10% (p = 0.31); CV 0% |
| Memory, 10 sessions (MiB) | 15.0 (p95 15.1) | 15.1 (p95 15.1) | +0.7% | Within 10% (p = 0.01); CV 0% |
| Throughput (MiB/s) | 10.4 (p95 11.5) | 10.2 (p95 11.1) | -1.4% | Within 10% (p = 0.56); CV 8% |
| Keystroke echo p50 (ms) | 0.41 (p95 0.43) | 0.41 (p95 0.42) | 0% | Within 10% (p = 1.00); CV 3% |
| Keystroke echo p95 (ms) | 0.48 (p95 0.78) | 0.49 (p95 0.56) | +2.1% | Within 10% (p = 0.67); CV 19% |
| Full snapshot (ms) | 0.94 (p95 1.00) | 0.98 (p95 1.04) | +4.8% | Within 10% (p = 0.05); CV 4% |
| Reconnection (ms) | 1.40 (p95 2.41) | 1.47 (p95 1.72) | +4.6% | Within 10% (p = 0.29); CV 22% |
| Restoration during a burst (ms) | 386 (p95 440) | 381 (p95 450) | -1.1% | Within 10% (p = 0.72); CV 11% |
| Burst alone (ms) | 462 (p95 495) | 490 (p95 544) | +6.2% | Within 10% (p = 0.06); CV 6% |
| Burst with a stalled client (ms) | 488 (p95 549) | 466 (p95 614) | -4.5% | Within 10% (p = 0.72); CV 12% |

**Investigation of the one significant difference.** The full snapshot on Windows was 12.4% slower than the published v0.2.2 binary with low variation (p = 0.001). The snapshot path gained two clock reads and two atomic additions. In a controlled run (47545399359) on `windows-latest`, the published v0.2.2 binary, the v0.2.2 source and the candidate source, both built in the same job with the release workflow's command, took 0.86, 0.925 and 0.94 ms (medians of ten rotated rounds; v0.2.2 source against candidate p = 0.67). The code does not account for the difference. Release binaries are built by the same workflow as v0.2.2's. After the release, the published v0.2.3 and v0.2.2 binaries took 1.165 and 1.17 ms in twelve alternating rounds on `windows-latest` (−0.4%, p = 0.83, runs varying by 4–5%; run 47570947613): the release binary is not slower.

Other observations: keystroke echo p95 on Windows (−25%) and p50 on macOS Apple silicon (−11%) did not hold up statistically; the time to stop ten sessions on macOS varied from 111 to 250 ms in both builds (p ≥ 0.38) and once took 2.6 s in eight candidate runs on Windows (p = 0.20), with the stop path unchanged since v0.2.2. No performance gain is claimed.

The final qualification on the release commit (47559816470) repeated the comparison with five pairs per target. The only metrics above 10% were keystroke echo percentiles with a coefficient of variation of 16–30%: p50 on Linux x86_64 (0.22 → 0.34 ms), p95 and p99 on Apple silicon, p99 on macOS Intel. They are unstable, and in the eight-pair comparison, which reports p50 and p95, neither differed significantly on any target; they are signals, not regressions. The Windows full snapshot was 0.97 ms with both binaries (CV 7.6%).

## Test stability

| Suite | Runs | Failures |
|---|---|---|
| End-to-end scenario with the F-06 fix, four platforms | 240 | 0 |
| Reload during heavy output, three platforms × two browsers, plus Windows Chromium under load, last two qualifications | 2 × 7 × 30 | 0 |
| Whole end-to-end suite, qualification on `f9a19e7` | 7 × 2 | 1 (F-14) |
| Whole end-to-end suite, qualification on the release commit | 7 × 2 | 0 |
| Reconstruction spec with resizes logged, two platforms × two browsers | 4 × 12 | 1 (F-14) |
| S-08 resizes during 100,000 lines, five targets, last two qualifications | 2 × 5 × 21 | 0 (Windows gaps classified, F-09) |
| S-08 on Windows with the snapshot captured on a mismatch | 160 | 0 |
| Activity tests, last two qualifications | 2 × (3 × 1,000 + 4 × 300) | 0 |
| Installer stub `SIGINT` trials, five shells on two macOS runners, last two qualifications | 2 × 4,000 | 0 |
| `/bin/sh` stub trials with the barrier `mv` in the background | 24,000 | 0 |
| Installer interruption tests per shell, two macOS runners, last two qualifications | 2 × 40 | 0 |
| CI on `8d2e36f`, `f9a19e7` and the release commit `bae5e7a` (47559818905 and 47565554781, 20 / 20 jobs each) | 4 full runs | 0 |

Failures seen during the work and their status: F-06 (product defect, fixed); F-03 (fixture, fixed twice); F-07, F-08, F-11 and F-14 (test harness and fixture defects, fixed); F-10 (criterion corrected); F-13 (probable check timing, check made to wait, not reproduced); and one job that could not resolve `index.crates.io` while building (runner network; it ran no test and was repeated).

## Installer qualification

- CI on the release commit: the five installer suites on Linux x64 (sh, dash, bash, ksh, BusyBox `sh`, zsh in `sh` mode; 124 tests per shell, 115 run and 9 platform-specific skips, 0 failures), Linux ARM64, macOS Apple silicon (with a shell under Rosetta), macOS Intel, and Windows (Windows PowerShell 5.1 and PowerShell 7, and `install.sh` under Git Bash).
- Real updates from the published v0.2.2 and v0.2.1 on every target: projects, profiles, sessions, layouts, preferences and every file of the data directory kept; same version again changes nothing; downgrade refused unless asked; uninstall keeps the data.
- Locking, journaling, recovery, interruption and checksum suites pass unchanged. Since v0.2.2 the installer scripts changed only in `949c585`, the lock-record fix made on `main` after v0.2.2; the v0.2.3 work did not modify them.
- The release workflow runs the installer suites against the archives being released before publishing, and the public commands after.

## Acceptance criteria

| ID | Criterion | Status | Evidence |
|---|---|---|---|
| AC-01 | The published binary includes the initial session activity race fix. | PASS | The five published archives were built by release run 47568390523 from `refs/tags/v0.2.3`, commit `bae5e7a`, as their verified provenance attests; `4ae95f5` (F-01) is an ancestor of that commit, and its regression test passed in CI on it (47559818905, 47565554781) |
| AC-02 | The initial session activity race has a deterministic regression test. | PASS | `output_before_the_announcer_first_runs_is_announced` with Tokio's paused clock; fails on the old logic (47521657012, job 145679148335) |
| AC-03 | Session activity remains consistent between runtime state, REST API and WebSocket events. | PASS | F-06 fixed (`705ae5d`); `the_reported_flag_changes_only_with_an_announcement`; `a_client_that_follows_responses_and_events_ends_with_the_daemons_flag` (fails 5 / 20 on the old logic); scenario 0 / 240 (47528567955); remaining ordering windows H-01 to H-03 documented, not observed |
| AC-04 | Session activity is qualified under concurrent load. | PASS | Activity tests 1,000 runs per Linux load (idle, all processors busy, one processor) and 300 per Windows and macOS load, 0 failures; S-03 / S-06 under 100,000-line bursts on five targets |
| AC-05 | The Windows Chromium heavy-output timeout has been investigated with actionable evidence. | PASS | Phase timings and counters in the test; measurements in [Windows Chromium investigation](#windows-chromium-investigation) |
| AC-06 | The root cause of the Windows Chromium timeout is identified and corrected when reproducible, or its unresolved status is documented accurately. | PASS | Cause identified by measurement; renderer change; REPRODUCED AND MITIGATED with the remaining ConPTY behaviour documented |
| AC-07 | Heavy-output qualification detects terminal pipeline stalls and regressions. | PASS | Stall detection with counters (15 s without progress); line-by-line history checks, contiguous frames, screen comparisons; it caught F-08, F-09 and F-06 during this work |
| AC-08 | Browser reconnection preserves the expected terminal state within configured retention limits. | PASS | S-04, S-06 and a client attached after every burst on five targets; reload repetitions 30 per browser and platform; restoration limits documented; one late-client mismatch on Windows (F-13), probably a check made during ConPTY's repaint, not reproduced in 202 further Windows runs, documented |
| AC-09 | Slow or disconnected clients cannot permanently block PTY output processing. | PASS | S-05 up to 1,000,000 lines and S-06 on five targets; burst with a stalled client as fast as alone (performance table); daemon test with a stalled client |
| AC-10 | Terminal output remains ordered and isolated between sessions. | PASS | Line-by-line order checks, contiguous offsets, S-02 histories hold only their own lines, S-09 input read once in order; the Windows ConPTY repaint (F-09) loses lines but never reorders or mixes sessions |
| AC-11 | Runtime memory remains bounded under sustained terminal output. | PASS | S-10 peak RSS 20–52 MiB against a 128 MiB bound at 100,000 and 1,000,000 lines on five targets; bounded ring, history and scrollback; after every scenario, 40 rounds of session cycles levelled off at 67.7 MiB (Linux x86_64) and 63.2 MiB (ARM64) with handles flat (47547698957) |
| AC-12 | Native terminal input, ANSI handling, Unicode and TUI behaviour remain functional. | PASS | End-to-end suite, fidelity recordings and interface check in CI on the release candidate; S-01 kinds; S-09; the one reconstruction failure was a test fixture defect (F-14), fixed and verified |
| AC-13 | Installer interruption fixtures are qualified and remaining instability is documented. | PASS | Rare misses after the first fix traced to the barrier's foreground `mv` and removed: 0 in 24,000 `/bin/sh` trials against 3 in 8,000 (F-03); final qualification 0 misses in 4,000 trials with five shells; interruption tests 40 / 40 in every qualification run; no instability known to remain |
| AC-14 | All valid post-v0.2.2 fixes are included in the release candidate. | PASS | `949c585`, `0fce991`, `4ae95f5`, `b5a459b` are ancestors of the release commit; none re-applied |
| AC-15 | Installer locking, journaling, recovery and checksum verification remain functional. | PASS | Installer suites on five targets in CI on each candidate (47547917836, 47553120172, 47559818905) and in the release workflow against the released archives |
| AC-16 | Upgrade from v0.2.2 preserves user data. | PASS | Release run 47568390523, on the five targets with the published v0.2.2 and the v0.2.3 archives that were then published: the installer updates in place, the data directory is byte-identical, and projects, profiles, sessions, layouts and preferences are the same after 0.2.3 starts; reinstall, downgrade and an uninstall that keeps the data follow. The update from v0.2.1 passes too. No schema change |
| AC-17 | All valid existing regression suites pass on the qualified release candidate. | PASS | CI on the release commit `bae5e7a` (47559818905 and 47565554781, 20 / 20 jobs each): Rust (168 on Windows), web unit (71), end-to-end (44 × 2 on three platforms), fidelity, interface and clone checks, installers, release builds on five targets |
| AC-18 | Performance measurements are compared with the v0.2.2 baseline. | PASS | [Performance](#performance): 14 metrics, five targets, eight interleaved pairs, one significant difference investigated |
| AC-19 | Runtime diagnostics contain no private terminal content or credentials. | PASS | Diagnostics types hold only numbers and booleans; daemon test asserts it and that fixture output is absent; debug logs carry ids, offsets, counts and booleans only |
| AC-20 | The five existing distribution targets remain supported and qualified for installation. | PASS | Release run 47568390523: five archives built; installer suites with them on five native runners; the macOS Intel binary run on an Intel Mac; the public commands installed 0.2.3 on all five. The runtime scenarios ran on all five in the qualification. The Rust and browser suites run on three of them (see Platform qualification) |
| AC-21 | Additional native runtime qualification on Linux ARM64 and macOS Intel is completed or accurately documented as unavailable. | PASS | Runtime scenarios, 1,000,000 lines, S-08 × 20 and the performance comparison run natively on `ubuntu-24.04-arm` and `macos-15-intel`; the Rust and browser suites do not run there, as documented |
| AC-22 | Release archives and SHA256SUMS carry verified build provenance attestations. | PASS | Verified independently after download with `gh attestation verify --repo OmegaMc1331/agent-bridge` for the five archives and `SHA256SUMS`: SLSA provenance, source ref `refs/tags/v0.2.3`, source digest `bae5e7a`, signer `release.yml`, run 47568390523; also checked by the release workflow |
| AC-23 | All new commits comply with the requested Git attribution rules. | PASS | [Git audit](#git-audit) |
| AC-24 | The public one-line installation commands install the correct release. | PASS | The release workflow ran the public commands from `raw.githubusercontent.com/…/main`: `Invoke-RestMethod … \| Invoke-Expression`, the full form of `irm … \| iex`, on `windows-latest`, and `curl -fsSL … \| sh` on `ubuntu-latest`, `ubuntu-24.04-arm`, `macos-latest` and `macos-15-intel`: each installed 0.2.3 (`agent-bridge --version`), a second run reported it already installed, and the uninstaller removed it. The scripts served at the raw URLs are byte-identical to those at the tag |
| AC-25 | The release tag, source commit, binaries and provenance attestations are consistent. | PASS | Annotated tag object `86a5d6c` → commit `bae5e7a` (GitHub `git/ref` and `git/tags`, and locally); `Cargo.toml` at that commit says 0.2.3; the attestations name `refs/tags/v0.2.3` and `bae5e7a`; the archives' checksums match `SHA256SUMS` and GitHub's digests; the Windows binary reports `agent-bridge 0.2.3`; the installer jobs tested archives with the published digests |
| AC-26 | Remaining limitations and unresolved findings are accurately documented. | PASS | [Known limitations](#known-limitations), the audit, README, platform support and runtime qualification |

## Platform qualification

| Target | Build and smoke test | Rust tests | Runtime scenarios | Browser end-to-end | Reload repetitions | Performance | Installers |
|---|---|---|---|---|---|---|---|
| Linux x86_64 | Yes | Yes | Yes | Chromium, Firefox | Chromium, Firefox | Yes | Yes |
| Linux ARM64 | Yes | — | Yes | — | — | Yes | Yes |
| macOS Apple silicon | Yes | Yes | Yes | Chromium, Firefox | Chromium, Firefox | Yes | Yes |
| macOS Intel | Yes | — | Yes | — | — | Yes | Yes |
| Windows x86_64 | Yes | Yes | Yes | Chromium, Firefox | Chromium, Firefox, Chromium under load | Yes | Yes |

All on GitHub's hosted runners, natively. The five targets are not equally qualified: Linux ARM64 and macOS Intel have no Rust or browser suites. Real agents were not run for this version.

## Git audit

| Check | Result |
|---|---|
| Commits from `ffc810f` to `v0.2.3` | 38, no merge commit; `main` fast-forwarded from `ffc810f` to `bae5e7a`, without force |
| Author and committer | `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>` on all 38 and as tagger: the identity configured in the repository. The Git configuration was not changed |
| Attribution | no `Co-authored-by`, `Signed-off-by`, "Generated" or AI-assistant mention in any commit message or in the tag message |
| Signatures | no commit and no tag is signed, as with v0.2.2; signing is not configured, and nothing was signed on the user's behalf |
| Post-v0.2.2 fixes | `949c585`, `0fce991`, `4ae95f5` and `b5a459b` are ancestors of `v0.2.3`, each present once |
| History and tags | no history rewritten. `v0.2.2` is still tag object `c58f859` of commit `b9a4513`, locally and on GitHub, and its assets date from its publication |
| Messages | short English subjects, the longest 87 characters |
| After the tag | `main` received only documentation commits: the post-release snapshot timing and this report, with the same identity and no trailer |
| Branches | the `runtime-exp*` experiment branches and `runtime-reliability` were deleted after use; the user's `v0.2.2` and `release-v0.2.0` branches were not touched |

## Release

| Item | Result |
|---|---|
| Tag | `refs/tags/v0.2.3`, annotated: `git/ref/tags/v0.2.3` gives an object of type `tag`, `86a5d6cf6b2e`; `git/tags/86a5d6c` points to commit `bae5e7a9628d`. Subject "Agent Bridge v0.2.3 — Runtime Reliability" |
| CI on the release commit | 47565554781 (push to `main`) and 47559818905, 20 / 20 jobs each; qualification 47559816470, 27 / 27 jobs, every check passed |
| Release workflow | [47568390523](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47568390523), 19 / 19 jobs: web interface, five builds, the macOS Intel build run on an Intel Mac, installer suites on the five targets with the release archives, publish, provenance, published install on five runners |
| Release | [Agent Bridge v0.2.3 — Runtime Reliability](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.2.3), published 2026-12-05 at 21:20 UTC, Latest, neither draft nor prerelease; notes from the CHANGELOG section |
| Assets | five archives and `SHA256SUMS`, downloaded into an empty directory: `sha256sum -c` passes for all five, and the digests match those GitHub records. Each archive holds the binary, README, CHANGELOG and LICENSE |
| Provenance | `gh attestation verify` passes for all six files: source ref `refs/tags/v0.2.3`, digest `bae5e7a`, workflow `release.yml`, run 47568390523 |
| Binary | `agent-bridge.exe --version` from the downloaded Windows archive prints `agent-bridge 0.2.3`; the macOS Intel binary on an Intel Mac and every published install print 0.2.3 too |
| Update from v0.2.2 | passes on the five targets with the published archives (AC-16); the update from v0.2.1 passes too |
| Public commands | `irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 \| iex` on Windows and `curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh \| sh` on Linux x86_64, Linux ARM64, macOS Apple silicon and macOS Intel install 0.2.3 |
| Scripts | `install.sh`, `install.ps1`, `uninstall.sh` and `uninstall.ps1` are byte-identical at `v0.2.3`, on `main`, and at the raw URLs for `main` and for the tag |
| Earlier releases | v0.1.0 to v0.2.2 are still published, unchanged |

## Known limitations

- On Windows, resizing a terminal while a program prints at full speed can drop a few lines from the scrollback; ConPTY repaints over them (F-09). The screen is right.
- ConPTY's throughput falls sharply when the processor is saturated.
- On Windows, one client attached after resizes showed the screen one row further scrolled than the daemon's (F-13). It is probably a check made during ConPTY's repaint and did not recur in 202 further Windows runs, but the cause is not confirmed.
- After the heavy scenarios, the daemon's resident memory does not return to its starting level; on Linux it rose in steps during session cycles and levelled off at 67.7 MiB (x86_64) and 63.2 MiB (ARM64) over the last 14 of 40 rounds, handles flat. The cause of the steps was not determined.
- Ordering windows between REST responses and events (H-01 to H-03) were not observed and are not changed.
- On Linux and macOS, a full-screen program that does not redraw after its terminal is narrowed and widened again shows the cut-off text again in an open page and cut off after a reload (README). F-14 was this case, caused by a test fixture.
- Real agents were not run; hosted runners have no GPU, so the WebGL path is exercised only by Firefox on macOS.
- Linux ARM64 and macOS Intel have no Rust or browser suites.
- Limitations of earlier versions still apply (README).

## Final verdict

**GO WITH DOCUMENTED LIMITATIONS.**

All 26 criteria are PASS with evidence. No terminal corruption, loss of retained data, security regression or permanent stall was found; the product defect the qualification found (F-06) is fixed, and the fixes made on `main` after v0.2.2 are now in a tag (F-04). The release is published and its tag, commit, archives and provenance agree.

The limitations are documented rather than resolved:

- ConPTY's scrollback gaps after resizes under heavy output (F-09).
- F-13's cause is not confirmed.
- The cause of the memory steps during session cycles is not determined.
- Linux ARM64 and macOS Intel have no Rust or browser suites.
- No real agent and no GPU-backed WebGL were exercised.

## Next version readiness

V0.3.0 Git Integration is not started; nothing of it is implemented here. Risks found while qualifying the runtime that bear on worktrees:

- **Session working directories.** A session's `cwd` is fixed at creation in the launch snapshot. A worktree removed or moved under a running or exited session makes Restart fail with "the project directory does not exist"; the error path exists, but the lifecycle of a session whose worktree disappears needs a decision.
- **Project identity.** A project's path is unique in the database. Several worktrees of one repository would appear as unrelated projects unless the model gains a repository identity.
- **Concurrent Git commands.** Agent Bridge runs `git` only to read the branch, the commit and the remote, with a 15 s timeout, and to clone. Worktree commands take repository locks and can run while an agent commits or prunes worktrees; new Git operations must keep the reads read-only and decide how a held lock is reported.
- **Unread and activity per worktree.** Activity is per session; grouping by worktree is a presentation question, but the guarantee documented here (views carry the announced value) must hold for any new aggregate.
- **Qualification.** The runtime qualification uses a Git repository only as a project root. Worktree support will need scenarios with many sessions across worktrees of one repository, removal of a worktree under a running session, and the same five-target matrix.
- **Security.** Worktree paths come from Git metadata. Agent Bridge never changes `safe.directory` and reports Git's ownership refusal (Git 2.35.2 and later); the same must hold for every worktree path, not only the main one.
