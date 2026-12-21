# Agent Bridge — Delivery report

Latest release: **Agent Bridge v1.0.1 — Clipboard & Terminal Input Fix**, published on 2026-12-21 (below). Before it, **v1.0.0 — First Stable Release** and **v1.0.0-rc.4 — Security & Reliability Hardening**, a GitHub pre-release, both published on 2026-12-20. The rest of this file is kept as it was, from the rc.3 report on.

Release, at the time of the rc.3 report: **Agent Bridge v1.0.0-rc.3 — Final Reliability Fixes**, a GitHub pre-release. v0.5.1 stays the latest stable release. The candidate is v1.0.0-rc.2 with the fixes its [final qualification](docs/FINAL_QUALIFICATION.md) asked for, and nothing else. The reports of the earlier candidates are DELIVERY.md at their tags: [v1.0.0-rc.1](https://github.com/OmegaMc1331/agent-bridge/blob/v1.0.0-rc.1/DELIVERY.md), [v1.0.0-rc.2](https://github.com/OmegaMc1331/agent-bridge/blob/v1.0.0-rc.2/DELIVERY.md) and, for the final qualification of rc.2, [this file at `9688d62`](https://github.com/OmegaMc1331/agent-bridge/blob/9688d62/DELIVERY.md).

## v1.0.1: clipboard and terminal input fix (2026-12-21)

**Agent Bridge v1.0.1 — Clipboard & Terminal Input Fix** is published as the latest release: [release](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.1). What changed is in the [changelog](CHANGELOG.md#101---2026-12-21).

- **Verdict: V1.0.1 RELEASED AND VERIFIED.**
- **Root cause:** on `Ctrl+V`, xterm.js sent the control character `^V` (0x16) to the program and cancelled the key, so the browser never pasted. Reproduced with the published v1.0.0 binary.
- **Fix:** the key is left to the browser, whose own paste event reaches the terminal. **Settings → Terminal → Ctrl+V behavior** restores the behaviour of v1.0.0. No agent is configured or driven, and the integration API, the adapter protocol and the database schema are unchanged.
- **Identity:**
  - The release commit is `f3acc56`. Its product code is that of `315703f`; the commits between them change tests, the qualification workflow and documentation.
  - The tag `v1.0.1` is annotated, object `c808d5c`, by OmegaMc1331.
  - `main` was fast-forwarded from `0e701ae`. The earlier tags and releases are unchanged.
- **Before publication:**
  - CI on `main`, 24 of 24 ([50744970741](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50744970741)).
  - Pasting with real keys and a real clipboard on the five systems in Chromium, Firefox and WebKit, 15 of 15 ([50743474065](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50743474065)). Each combination ran without a window, then with one and the system's clipboard.
  - Upgrades from eight releases, v0.4.0 to v1.0.0, on the five targets, 40 of 40 ([50724382131](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50724382131), with the archives of `315703f`).
- **Release workflow [50753018482](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50753018482):** 26 of 26 on the first attempt. It published the five archives, the two SDK packages and `SHA256SUMS` (`7de1c391…`).
- **After publication, on the published files:**
  - checksums (7 of 7) and attestations (8 of 8) verified on a downloaded copy;
  - pasting, 15 of 15, and the runtime scenarios S-01 to S-13 on the five targets, all passed ([50758851928](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50758851928));
  - upgrades, 40 of 40 ([50758857022](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50758857022)).
- **Qualification runs that failed first:** six runs of the paste tests, on earlier commits of the branch, did not pass in every combination: [50722316415](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50722316415), [50723174050](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50723174050), [50725376537](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50725376537), [50730054882](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50730054882), [50732204895](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50732204895) and [50736598236](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50736598236). The causes were in the tests and in Playwright's recording, not in the product:
  - The recording crashes Firefox with a window on the hosted Apple silicon runners, with v1.0.0 as with v1.0.1 (20 of 20 each). Without it, the suite passed 10 of 10.
  - The recording slows WebKit down: on Windows the suite took 250 and 345 s with it, 46 s without. Without it, v1.0.0 and v1.0.1 take the same time.
  - These two cases now run without the recording. No check was removed.
- **One failure not reproduced as such:** in a comparison run, the message for a refused copy was once missing in WebKit on macOS. It then showed in 216 of 216 repetitions on Windows and both Macs. The likely cause is that xterm.js drops a selection when the terminal's number of rows changes; this was reproduced on Windows in Chromium, with v1.0.0 too. The test now waits for the terminal's final size.
- **Limitations:**
  - Pasting was tested with stand-ins for the five built-in agents, not with signed-in agents, and in WebKit, not in Safari itself.
  - *Paste text* does not paste an image. An agent that reads images on `Ctrl+V` needs *Send to terminal*.
  - WebKit as built for Windows and Linux does not always paste on `Ctrl+Shift+V`; `Ctrl+V` pastes there.
  - Text selected in a terminal is deselected when the terminal's number of rows changes, as in v1.0.0.
  - What v1.0.0 deferred to v1.1.0 stays deferred. The 24-hour endurance run was not started for this patch.
- **Git:** every commit authored by OmegaMc1331, with no trailer. Nothing was forced or amended. No package registry was used.

## v1.0.0: stable release (2026-12-20)

**Agent Bridge v1.0.0 — First Stable Release** is published as the latest release, with the maintainer's approval: [release](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0). Report: [V1.0.0_RELEASE_REPORT.md](docs/V1.0.0_RELEASE_REPORT.md).

- **Verdict: V1.0.0 RELEASED AND VERIFIED**, with five exceptions the maintainer approved. They are not passes.
- **Identity:**
  - The release commit `9abb538` holds the product code of `d38b3e4`, qualified as v1.0.0-rc.4, with only the version changed.
  - The tag `v1.0.0` is annotated, object `cf4c7ff`, by OmegaMc1331.
  - `main` was fast-forwarded from `35f3ef9`. The earlier tags and releases are unchanged, and the release candidates stay pre-releases.
- **Before publication:**
  - CI passed, 24 of 24, on the release branch ([50636706840](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50636706840)) and on `main` ([50640264000](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50640264000)). `cargo audit` and `npm audit` found 0 vulnerabilities.
  - The release's candidate archives were installed over seven earlier releases on the five targets, 35 of 35 ([50640001598](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50640001598)).
- **Release workflow [50643064299](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50643064299):** 26 of 26 on the first attempt. It published the five archives, the two SDK packages and `SHA256SUMS` (`63b14209…`), with build attestations, and checked them after publication on the five targets.
- **After publication:**
  - checksums and attestations verified on a downloaded copy;
  - upgrades from v0.4.0 to rc.4, 35 of 35 ([50645941208](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50645941208));
  - the runtime scenarios S-01 to S-13 on the published binaries of the five targets, all passed ([50645944063](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50645944063)).
- **Gates:**
  - FQ2-F01, F02 and F05 stay fixed, with no product code changed.
  - Revocation stays within the 1-second bound.
  - Revocations answered `200` held through kills, and `503` answers follow the invariants.
  - No unresolved critical or high-severity product defect remains.
- **Criteria unchanged:** 40 PASS, 3 PARTIAL, 1 BLOCKED, 1 NOT TESTED; 36 of 40 critical PASS.
- **Exceptions approved by the maintainer:**
  - FQ-AC06: S-16 deferred to v1.1.0.
  - FQ-AC30: accepted on the two hosted 4-hour Windows S-15 runs, whose evidence and commit were verified.
  - FQ-AC14: accepted on the Claude Code turns already run.
  - FQ-AC20: FQ2-F08 accepted as a known limitation of WebKit on macOS Intel.
  - FQ-AC25: screen reader pass deferred.
- **Reported:** against v0.5.1, the full terminal snapshot on Linux x64 meets the historical regression test in one of two runs: 0.72 → 0.89 ms, p = 0.008. It comes from before v1.0.0-rc.3, for a cause not established. FQ-AC40 asks only that it be investigated and documented.
- **Git:** every commit authored by OmegaMc1331, with no trailer. Nothing was forced or amended. No package registry was used.

## v1.0.0-rc.4: publication (2026-12-20)

**Agent Bridge v1.0.0-rc.4 — Security & Reliability Hardening** is published as a GitHub pre-release, with the maintainer's approval: [release](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.4). v0.5.1 stays the latest release. Record: [PUBLICATION.md](docs/v1.0.0-rc.4/PUBLICATION.md), with the raw results in [evidence/pre-publication](docs/v1.0.0-rc.4/evidence/pre-publication) and [evidence/post-publication](docs/v1.0.0-rc.4/evidence/post-publication).

- **Verdict: RC.4 PUBLISHED AND VERIFIED.** It is not a stable release and not fully qualified.
- **Before publication:**
  - The release commit `3253165` holds the qualified product code of `d38b3e4`, with test and documentation changes only.
  - FQ2-F02 was clarified by a new scenario, `recovery`, on Linux, Windows and macOS and on the maintainer's computer. A `200` held through an immediate kill. When nothing could save the revocation, the answer was `503 revocation_not_saved`, and the token was accepted again after a restart, as that answer says.
  - Against v0.5.1, neither earlier stable performance deviation reproduced. A new one appeared, the full snapshot on Linux x64. It is not attributable to rc.4 and its cause is not established. FQ-AC40 was neither waived nor changed.
- **Merge and tag:**
  - `main` was fast-forwarded from `2eb7ba0` to `3253165`. CI [50576436277](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50576436277) passed, 24 of 24.
  - The tag `v1.0.0-rc.4` is annotated, object `1d5bd63`, by OmegaMc1331.
- **Release workflow [50580794801](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50580794801):**
  - It published the five archives, the two SDK packages and `SHA256SUMS` (`261fe765…`), with build attestations.
  - Both macOS installer jobs failed once on the GitHub API's rate limit and passed when run again. This is recorded, not counted as a pass.
- **On the published files and binaries:**
  - checksums and attestations verified;
  - upgrades from v0.4.0, v0.5.0, v0.5.1, rc.1, rc.2 and rc.3 on the five targets, 30 of 30 ([50583979830](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50583979830));
  - in [50583987907](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50583987907): revocation, 22 of 22 scenarios on each of three systems (9,885 revocations, none told after 1 s); storage faults, 6 of 6 cycles on three; S-14 on the five targets; SDK matrix, 12 of 12 pairs on three;
  - every job recorded the archive and binary SHA-256 it used.
- **Criteria: unchanged.** 40 PASS, 3 PARTIAL, 0 FAIL, 1 BLOCKED, 1 NOT TESTED. Critical: 36 of 40 PASS.
- **Still needed before 1.0.0:**
  - S-15 on Windows on a dedicated machine;
  - S-16 (24 h);
  - Claude Code real turns, or the maintainer's acceptance;
  - the maintainer's decision on WebKit on macOS Intel (FQ2-F08);
  - optionally, a screen reader pass and a decision on RC4-F03.
- **Git:** every commit authored by OmegaMc1331, with no trailer. Nothing was forced or amended. The earlier tags and releases are unchanged.

## v1.0.0-rc.4: security and reliability hardening (2026-12-19)

The fixes for FQ2-F01, FQ2-F02 and FQ2-F05, which the maintainer ruled release-blocking after Final Qualification II, on the branch `release/v1.0.0-rc.4`. Nothing is published: no tag, no release, no package. Reports:

- [audit](docs/v1.0.0-rc.4-audit.md): causes, decisions, alternatives rejected;
- [qualification](docs/v1.0.0-rc.4-qualification.md): the runs, the verdict, what Final Qualification III needs;
- [security invariants](docs/v1.0.0-rc.4/SECURITY-INVARIANTS.md);
- [regression results](docs/v1.0.0-rc.4/REGRESSION-RESULTS.md), with the raw results in [evidence](docs/v1.0.0-rc.4/evidence);
- [release readiness](docs/v1.0.0-rc.4/RELEASE-READINESS.md): the 45 criteria.

What came before is kept below as it was.

- **Verdict: RC.4 CANDIDATE READY.** It publishes nothing: rc.4 needs the maintainer's approval, and rc.3 is not promoted.
- **FQ2-F01:** a revocation takes effect in memory and tells the token's streams before anything is written, so the notice no longer waits for the database. On Linux, Windows and macOS, 9,735 revocations were measured under load and with the database locked for up to 60 s. None was told after 1 s, and none of 181,553 events offered after a refusal reached a stream.
- **FQ2-F02:** a revocation is written to `revocations.pending` and synced to the disk before it is answered as done. The database follows, and a restart applies what it missed. If it can be saved nowhere, the answer is `503 revocation_not_saved` and the token stays refused. Deleting a token revokes it durably first. Every revocation answered `200` held, after graceful restarts and after kills too. The cost is a disk sync in the answer: about 5 ms on Windows, and 2,071 ms once on a loaded runner, where that revocation's streams were told after 0.6 ms.
- **FQ2-F05:** writes that meet a busy database are tried again within a bounded patience, and only when the database is busy. Writes given up are counted and logged. A request whose write finds the database busy answers `503 storage_busy`, with nothing saved. A new storage campaign, with locks of 1 to 60 s and a refused write, passed on three systems and on the maintainer's computer: nothing answered as done was lost, nothing refused was kept, and authorization never waited.
- **Found and fixed during this phase:** RC4-F01, CI failing on `main` since the record of Final Qualification II (a version list); RC4-F02, the answer to a revocation waiting up to 5 s for a database connection, found by the storage campaign. **Documented, not fixed:** RC4-F03, an activity list a keyboard cannot reach in Safari while no session is loaded (Low, from rc.3 or earlier).
- **Non-regression:** CI 24 of 24 jobs; runtime scenarios, Git operations, S-14 and installers on the five targets; upgrades from the published rc.1, rc.2 and rc.3 on the five; S-15 on four targets; the SDK matrix; the keyboard walk-through; no performance difference attributable to the candidate against rc.3.
- **S-15 on Windows: BLOCKED.** No dedicated Windows machine without servicing was available. Two hosted runs passed and are kept as supplementary evidence only.
- **Not run:** S-16 (24 h), Claude Code real turns, real agents on Linux and macOS, a screen reader. FQ2-F08 (WebKit on macOS Intel) is unchanged and awaits the maintainer's decision.
- **Criteria:** 40 PASS, 3 PARTIAL, 0 FAIL, 1 BLOCKED, 1 NOT TESTED. Critical: 36 of 40 PASS (35 after Final Qualification II); FQ-AC10 goes from PARTIAL to PASS. Still open: FQ-AC06 (BLOCKED), FQ-AC14, FQ-AC20 and FQ-AC30 (PARTIAL).
- **Git:** commits authored by OmegaMc1331 with the account's no-reply address, no trailer; no force push; tags and releases unchanged; v0.5.1 still the latest release.

## Final Qualification II (2026-12-14 to 2026-12-19)

A targeted qualification of the published v1.0.0-rc.3, to close the criteria it left open; it changed no product code and published nothing. Report: [FINAL_QUALIFICATION_II.md](docs/FINAL_QUALIFICATION_II.md); evidence in [docs/final-qualification-ii/](docs/final-qualification-ii/). The rc.3 delivery report below is kept as it was at publication.

- **Verdict: ADDITIONAL QUALIFICATION REQUIRED.**
- **Criteria:** 39 PASS, 4 PARTIAL, 0 FAIL, 1 BLOCKED, 1 NOT TESTED. Critical criteria: 35 of 40 PASS, against 36 after rc.3, because FQ-AC10 moved from PASS to PARTIAL. Still open: FQ-AC06 (BLOCKED), FQ-AC10, FQ-AC14, FQ-AC20 and FQ-AC30 (all PARTIAL), and FQ-AC25 (NOT TESTED, not critical).
- **S-15 on Windows** failed both 4-hour runs. The hosted runner was servicing itself (Windows Update, the Modules Installer, DISM), and the machine sampler names these processes at the same two moments in both runs. In those minutes Agent Bridge sent revocation notices late and lost writes.
- **Revocation** was measured stage by stage, 1,000 times without load and 1,000 under load, on Windows and Linux. No event was ever delivered after a refusal. A stream is told only once the revocation is written, so a slow write delays the notice past the 1-second bound (FQ2-F01). A revocation whose write fails is lifted at the next restart (FQ2-F02).
- **Claude Code 2.1.347** ran 37 real turns: 36 right, and one refused by the account's usage limit, which Agent Bridge reported as a failed turn.
- **WebKit on macOS Intel:** the rare first-load stall is localised inside the browser, after Agent Bridge's complete answer.
- **Security:** no vulnerability; xterm.js stays pinned at 6.0.0; the OpenAPI document is unchanged.
- **New product defects:** three of Medium severity, FQ2-F01, FQ2-F02 and FQ2-F05, open for the maintainer's decision, fix or documentation. No fix was merged and no rc.4 was made.
- **Git:** branch `final-qualification-ii` holds tests, scripts, workflows and documents only. Every commit has the configured identity and carries no trailer. Tags and releases are unchanged, and v0.5.1 is still the latest release.

## Executive summary

- **FQ-F16, a terminal view left behind in WebKit:** the cause is established. In xterm.js 6.0.0, a change of the scrollback resizes both buffers to their own size, which resets the scrolling region a program set (tmux, for its status line) and a cursor waiting to wrap, without telling the program. A view now keeps both. In WebKit, no view was behind its program in 450 repetitions of the scenarios on the macOS Apple silicon runner and in the 444 that ran on the Intel one, against 11 and 32 of 100 with rc.2's terminal code. WebKit and Safari remain supported as before.
- **FQ-F13:** the five controls without a visible keyboard focus show an outline, tested in Chromium, Edge, Firefox and WebKit.
- **Agents:** a Codex turn's end is reported as Codex waiting at its prompt, never as a completed turn, since Codex does not say whether the turn failed (FQ-F09). An interrupted OpenCode answer is reported as interrupted (FQ-F10). The hook command reads one JSON value and ends within four seconds (FQ-F06; its cause was not found).
- **Qualification:** CI, the runtime scenarios, S-14 on five targets, S-15 on four, the browser campaigns, the renderer fallback, Safari, performance against rc.2 and the SDK matrix pass. On Windows, S-15 passed two of the candidate's four runs and failed two while the hosted runner held up the test and the daemon; the published rc.2 failed the same way in one of three runs.
- **Published** on 2026-12-14 as the GitHub pre-release [v1.0.0-rc.3](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.3); v0.5.1 stays the latest release. Every check of the published release passed on the five targets, including the updates from v0.4.0 to v1.0.0-rc.2 and the way back to v0.5.1, the SDK matrix and the five agents started by their profiles.
- **Verdict: GO WITH DOCUMENTED LIMITATIONS. v1.0.0: ADDITIONAL QUALIFICATION REQUIRED.**

## Baseline

| Item | Value |
|---|---|
| Previous candidate | [Agent Bridge v1.0.0-rc.2 — Antigravity CLI Support](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.2), release commit `aba9b36`, annotated tag object `7cfd537` |
| Latest stable release | [v0.5.1](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.5.1) |
| `main` before this version | `9688d62` (v1.0.0-rc.2 and its final qualification, no product change) |
| Work branch | `rc3-reliability-fixes`, from `9688d62` |
| Qualified product code | `762e351`; the commits after it change tests, scripts, workflows and documentation only |
| Contracts | Integration API 1.1, adapter protocol 1.0, database schema 5, unchanged |

## Implementation

| Finding | Change | Where |
|---|---|---|
| FQ-F16 | A change of the scrollback keeps the scrolling region a program set and a cursor waiting to wrap | `web/src/features/terminals/sink.ts` (`setScrollback`), `registry.ts` |
| RC3-07 | A closed connection does nothing more to its terminal, whatever it had queued | `web/src/features/terminals/connection.ts` |
| FQ-F16 | Where a view's output stands (received, queued, parsed), and for synthetic sessions only what it parsed and its rows | `connection.ts`, `registry.ts` (`window.agentBridgeReadScreens`, set only by the tests) |
| FQ-F13 | A visible focus outline on the open terminal's tab, the supervision rows, the folder entries and two Git lists | `Group.tsx`, `SupervisionView.tsx`, `DirectoryBrowser.tsx`, `git/Views.tsx` |
| FQ-F09 | Codex's end of turn reported as `input_requested` (`prompt`), never `turn_completed` | `crates/bridge-cli/src/adapter.rs`, `crates/bridge-daemon/src/integrations/adapters.rs` |
| FQ-F10 | OpenCode's `MessageAbortedError` reported as `turn_interrupted` | the OpenCode plugin in `adapters.rs` |
| FQ-F06 | The hook command reads one JSON value and ends at most four seconds after it starts | `crates/bridge-cli/src/adapter.rs`, `main.rs` |

No dependency was added or updated, no route, setting, permission or agent was added, and WebKit, Safari, WebGL and moving tabs stay supported as before.

## Qualification

The details, with every scenario and its evidence, are in the [v1.0.0-rc.3 qualification](docs/v1.0.0-rc.3-qualification.md); the findings, their causes and what remains of them in the [v1.0.0-rc.3 audit](docs/v1.0.0-rc.3-audit.md).

| Run | Commit | Result |
|---|---|---|
| Browser engines 49124361766, 49129022605, 49134941865, 49137960201 | `dc2567d` to `1010db4` | FQ-F16 reproduced with rc.2's terminal code (11 of 100 moves on Apple silicon, 32 of 100 on Intel) and measured |
| Browser engines [49138900404](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49138900404), [49144644091](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49144644091), [49159794837](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49159794837), [49188067920](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49188067920) | the fix to `cfeb085` | N-07 in WebKit: no view behind in 450 repetitions on Apple silicon and in the 444 that ran on Intel; 1,000 in Chromium, Firefox and WebKit on Linux and the other Mac engines; Safari on both Macs; the renderer fallback in six configurations |
| CI [49144610896](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49144610896) | `762e351` | 24 of 24 (the macOS Intel installer job at its second attempt, a Homebrew download from ftp.gnu.org) |
| Runtime qualification [49144614152](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49144614152) | `762e351` | 62 of 63 jobs, the performance comparison against rc.2 among them; S-15 on Windows failed |
| Runtime qualification [49144624621](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49144624621) | `762e351` | The second instrumented S-15 on macOS Intel: passed |
| Runtime qualification [49176887068](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49176887068), [49205289462](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49205289462), [49205296215](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49205296215), [49205292399](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49205292399), [49205299218](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49205299218) | `ca3bfd1`, `02d07fa` | S-15 on Windows: the candidate failed once more and passed twice; the published rc.2 failed once and passed once |
| CI [49237930040](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49237930040) | `1f43133` | The release commit: 24 of 24, before the tag was pushed |
| CI [49242633025](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49242633025) | `1f43133` on `main` | 24 of 24; the macOS SDK job at its second attempt, the first never having been given a runner |
| Release [49242657585](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49242657585) | tag `v1.0.0-rc.3` | 26 of 26: builds, installers, publication, checks of the published release |
| Published release [49249038833](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49249038833) | `main`, against the release | From v1.0.0-rc.2, on the five targets: 5 of 5 passed |
| Upgrades [49249034423](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49249034423), [49251958841](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49251958841) | `1f43133`, then `9907c37` | 20 of 25, the five updates from v1.0.0-rc.2 stopped by the test's table of schemas; then 25 of 25 |
| Agents [49249043177](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49249043177) | `main`, against the release | The five agents on the five targets: 5 of 5 passed |
| Runtime qualification [49249047670](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49249047670) | `main`, against the release | The SDK matrix on the published packages: 3 of 3 passed, 12 of 12 cells each |

## Git audit

| Item | Value |
|---|---|
| Identity | `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>`, the identity configured in the repository; it was not changed |
| New commits | From `9688d62`: 34 up to the release commit `1f43133`, then the upgrade test's fix `9907c37` and the commit that records the publication. Every one authored and committed by that identity, none signed, as in earlier versions |
| AI co-authors | None: no `Co-authored-by` or other trailer, and no message mentions a generator or an assistant (`git log --format=%B 9688d62..`) |
| History | `9688d62` is an ancestor of the work; `main` moved only by fast-forward (`9688d62` to `1f43133`, then `9907c37` and the record after publication); no merge, no rewrite, no force push |
| Tags | `v1.0.0-rc.3` added (annotated, object `75dcb33`, on `1f43133`, by the configured identity, not signed, like the earlier tags). `v1.0.0-rc.2` (object `7cfd537` on `aba9b36`), `v1.0.0-rc.1` (object `e9f72b0` on `96005b4`) and every earlier tag unchanged; no tag moved or deleted |
| Branches | Only `rc3-reliability-fixes` and `main` pushed; the other branches not touched |

## Release

| Item | Value |
|---|---|
| Release | [Agent Bridge v1.0.0-rc.3 — Final Reliability Fixes](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.3), published 2026-12-14 08:44 UTC by the release workflow |
| Kind | Pre-release, not a draft; never marked latest; `releases/latest` is still v0.5.1, checked by the workflow and again afterwards |
| Release commit | `1f43133` on `main`, fast-forward from `9688d62`; its product code is that of `762e351` |
| Notes | The `## [1.0.0-rc.3] - 2026-12-14` section of `CHANGELOG.md`, then the checksums and how to verify them |
| SDKs | Attached to the release only; nothing was published to crates.io or npm |
| v1.0.0-rc.1 and v1.0.0-rc.2 | Their tags, releases and files unchanged: pre-releases, not drafts, eight files each, the same SHA-256 as recorded at their publication |

| File | Bytes | SHA-256 |
|---|---|---|
| `agent-bridge-v1.0.0-rc.3-x86_64-pc-windows-msvc.zip` | 5,833,614 | `03d099d35714c33ac089982f703bb8e28e68f1f22f2e39f34342c3b16eb474c3` |
| `agent-bridge-v1.0.0-rc.3-x86_64-unknown-linux-gnu.tar.gz` | 5,747,777 | `fd7afca5f438aeec849c6b189228ebae441e2d2e2bd57c767cbb2a2199122dc1` |
| `agent-bridge-v1.0.0-rc.3-aarch64-unknown-linux-gnu.tar.gz` | 5,459,230 | `2b72483f5b0989b2094cda26130737c3caaea04b3647c76bfa7b9ee48c7d6490` |
| `agent-bridge-v1.0.0-rc.3-aarch64-apple-darwin.tar.gz` | 5,252,062 | `f0e5adf3b79fd75ca9793fcf7e7e3642ae8d86b9bdc57eb3fe4f30deaca6b7e8` |
| `agent-bridge-v1.0.0-rc.3-x86_64-apple-darwin.tar.gz` | 5,615,011 | `a38d8989df48c52aa22ba6ca3462aa6471c936ef7d720ba0b5384a26cd1f636e` |
| `agent-bridge-sdk-1.0.0-rc.3.crate` | 23,528 | `4b9424c723355e6b860734db2bd7634f64d1468db3b8439dbe571cfbb94e61b9` |
| `agent-bridge-sdk-1.0.0-rc.3.tgz` | 11,442 | `c9d222f4c6244c29abe1c5e19d6b19db5751361d7df7908897465eceb196007f` |

**After publication** ([qualification](docs/v1.0.0-rc.3-qualification.md#after-publication)):

- checksums and GitHub's digests of the seven files, and their build attestations (made by `release.yml` at `refs/tags/v1.0.0-rc.3`), checked by the release run and again locally in an empty folder: OK;
- each published binary reports `agent-bridge 1.0.0-rc.3`, upgrades an older database, answers the integration API 1.0 and 1.1, and works with an adapter, on the five targets; the published SDK packages work against it, and the SDK matrix passed 12 of 12 on Linux, macOS and Windows;
- the public installers on the five targets: the documented command installs v0.5.1 and leaves the candidate alone; v0.5.1, then v1.0.0-rc.2, then v1.0.0-rc.3, each installed by version, keep the data and the Antigravity profile, and v0.5.1 comes back with `--allow-downgrade` on the same data;
- updates from v0.4.0, v0.5.0, v0.5.1, v1.0.0-rc.1 and v1.0.0-rc.2 to the published candidate and back, on the five targets: 25 of 25 at the second run. In the first, the five updates from v1.0.0-rc.2 stopped before installing anything, because the test's table of the releases' schemas ended at v1.0.0-rc.1; the table was completed (`9907c37`, a change of the test only) and the whole matrix run again;
- the five agents (Codex, Claude Code, OpenCode, Gemini CLI, Antigravity) started by their profiles from the published binary on the five targets, without an account: each starts, draws, takes keys, survives a closed browser and stops.

## Known limitations

- **S-15 on Windows:** on hosted Windows runners the four-hour endurance scenario failed in two of the candidate's four runs, each time while the runner held up the test and the daemon; the published v1.0.0-rc.2 failed the same way in one of three. One late revocation (1.17 s) in those runs has no established cause.
- **The first page load in WebKit on the macOS Intel runner** sometimes never came (6 of 450 repetitions with rc.3's code, once in 100 with rc.2); the cause is not established.
- **Agents:** Agent Bridge cannot tell from Codex whether a turn succeeded, nor from OpenCode whether an idle session finished its answer. Claude Code reports no interruption; its state is marked stale after 15 minutes. The `Stop` hook reported as failed once with rc.2 (FQ-F06) was not reproduced and its cause is not established. No real Claude Code turn was run for this candidate (maintainer's decision); Codex, OpenCode and Antigravity ran for real on Windows only.
- **Not run:** the continuous 24-hour run (S-16, BLOCKED by decision: no machine for a day, not to be split); a screen reader.
- The other known limitations of [v1.0.0-rc.1](https://github.com/OmegaMc1331/agent-bridge/blob/v1.0.0-rc.1/DELIVERY.md#known-limitations) and [v1.0.0-rc.2](https://github.com/OmegaMc1331/agent-bridge/blob/v1.0.0-rc.2/DELIVERY.md#known-limitations) remain.

## Release candidate verdict

**GO WITH DOCUMENTED LIMITATIONS.**

- All twenty-five acceptance criteria pass, each with its evidence in the [qualification](docs/v1.0.0-rc.3-qualification.md#acceptance-criteria): RC3-AC01 to RC3-AC20 and RC3-AC23 before publication, RC3-AC21, RC3-AC22, RC3-AC24 and RC3-AC25 on the published release.
- FQ-F16 and FQ-F13, the defects that held v1.0.0 back, are fixed, the first with its cause established and campaigns on both Macs; FQ-F09 and FQ-F10 are corrected; no feature was added.
- Failures met were reported, not hidden: the Windows S-15 runs were compared with the published rc.2 rather than run until one passed; the upgrade test's missing entry was fixed in the test and the whole matrix run again; the jobs run a second time were those a runner never took or whose download failed.
- What is not proven is written where users read it.

## Stable release readiness

**ADDITIONAL QUALIFICATION REQUIRED.** Of the final qualification's 45 criteria, 40 pass on rc.3's evidence; FQ-AC14 (no real Claude Code turn), FQ-AC20 (the first page load in WebKit on macOS Intel) and FQ-AC30 (S-15 on Windows not clean in every run) are PARTIAL, FQ-AC06 (S-16) is BLOCKED and FQ-AC25 (screen reader) NOT TESTED ([qualification](docs/v1.0.0-rc.3-qualification.md#the-final-qualifications-criteria)). No known defect requires a fix; what remains is qualification: the continuous 24-hour run on the candidate meant for 1.0.0, real Claude Code turns, signed-in agents on Linux and macOS, the page load on an Intel Mac, S-15 on a Windows machine that is not held up, and a screen reader. v1.0.0 was not published, and no rc.4 was started.

**Update after Final Qualification II (2026-12-19): still ADDITIONAL QUALIFICATION REQUIRED.**

- **Criteria:** 39 of 45 pass and 35 of 40 critical. FQ-AC10 is now PARTIAL: rc.3's late revocation has a cause in the product, FQ2-F01. FQ-AC06, FQ-AC14, FQ-AC20, FQ-AC25 and FQ-AC30 are unchanged.
- **The sentence above that no known defect requires a fix** no longer holds. FQ2-F01, FQ2-F02 and FQ2-F05 are Medium product defects, not release-blocking by the qualification's scale. Each is to be fixed in a new candidate or documented, by the maintainer's decision.
- **Details:** see [FINAL_QUALIFICATION_II.md](docs/FINAL_QUALIFICATION_II.md).
