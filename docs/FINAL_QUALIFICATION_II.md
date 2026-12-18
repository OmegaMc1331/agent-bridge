# Agent Bridge v1.0.0-rc.3 — Final Qualification II

**Verdict: ADDITIONAL QUALIFICATION REQUIRED.**

The phase ran from 2026-12-14 to 2026-12-19, on branch `final-qualification-ii`. It is a targeted qualification of the published v1.0.0-rc.3 and develops nothing. The evidence is in [final-qualification-ii/](final-qualification-ii/): [PLAN](final-qualification-ii/PLAN.md), [BASELINE](final-qualification-ii/BASELINE.md), [STATUS](final-qualification-ii/STATUS.md), [RESULTS](final-qualification-ii/RESULTS.md), [FINDINGS](final-qualification-ii/FINDINGS.md) and [RELEASE-READINESS](final-qualification-ii/RELEASE-READINESS.md).

## Executive summary

The phase set out to close the criteria that v1.0.0-rc.3 left open: FQ-AC06, FQ-AC14, FQ-AC20, FQ-AC25 and FQ-AC30, and to re-examine FQ-AC10. None of them closed. **35 of the 40 critical criteria pass**, against 36 after rc.3, because FQ-AC10 goes from PASS to PARTIAL.

| Criterion | Status | Why |
|---|---|---|
| FQ-AC06 (S-16) | BLOCKED | No machine for a continuous day, by decision |
| FQ-AC10 (revocation) | PARTIAL, was PASS | rc.3's late revocation now has a cause in the product |
| FQ-AC14 (Claude Code) | PARTIAL | 37 of the 100 authorised turns ran |
| FQ-AC20 (WebKit on macOS Intel) | PARTIAL | The first-load stall is localised inside WebKit, but its cause is unknown |
| FQ-AC25 (screen readers, not critical) | NOT TESTED | By decision |
| FQ-AC30 (S-15 on Windows) | PARTIAL | Both 4-hour runs failed |

What the phase established:

- **S-15 on Windows** fails because the hosted runner services itself twice during a 4-hour job. Windows Update, the Modules Installer and DISM took up to 3.4 of 4 cores, and the disk was 0 % idle for about a minute. The sampler names the processes, at the same moments in both runs (FQ2-F06). Agent Bridge's own behaviour in those minutes revealed two product defects (FQ2-F01, FQ2-F05).
- **Revocation** was measured stage by stage, 1,000 times without load and 1,000 under load, on Windows and Linux. With a normal disk, streams are told within 21 ms at P99. No event offered after a refusal ever reached a stream: about 41,000 were offered, none arrived. But a stream is told only after the revocation is written. With a slow write the notice exceeds the 1-second bound: 1.07, 1.17 and 1.49 s in S-15 on Windows with the test running (FQ2-F01). A revocation whose write fails is lifted at the next restart (FQ2-F02). The bound is kept.
- **Claude Code 2.1.347** ran 37 real turns with the published rc.3. 36 were right, including approvals, interruptions and turns finished with no view attached. The 37th was refused by the account's usage limit; Agent Bridge reported it as `turn_failed`, as it should. That refusal stopped the series under the first-failure rule (FQ2-F09). FQ-F06 was not seen in 31 complete turns, which bounds its rate below 9.2 % without excluding it.
- **WebKit on macOS Intel.** One first load in 300 stalled. The packet headers show Agent Bridge's whole answer reaching WebKit's network process within 2.7 ms, after which the page never asked for its script (FQ2-F08). No failure was seen in the other 1,050 WebKit loads on that runner, including 300 against a server that is not Agent Bridge, nor in Safari, Chromium, Firefox or Apple silicon.
- **Security and contracts.** No vulnerability. xterm.js is pinned at exactly 6.0.0. The OpenAPI document is unchanged and consistent. One documentation error was corrected: the hook command's name (FQ2-F03).

Three product defects of Medium severity are open, all in the storage and revocation path: FQ2-F01, FQ2-F02 and FQ2-F05. None is release-blocking by the qualification's scale, but the maintainer must decide, for each, a fix in a new candidate or its documentation.

## Baseline

| Item | Value |
|---|---|
| Product | v1.0.0-rc.3, tag `v1.0.0-rc.3` (object `75dcb33`) on release commit `1f43133`; product code of `762e351`; published 2026-12-14 08:44:51 UTC as a pre-release |
| Binaries used | the published archives, each checked against `SHA256SUMS` before use. Windows `agent-bridge.exe` `edea59cf…`, Linux x64 binary `a0eb29ac…`, macOS Intel archive `a38d8989…`, macOS Apple silicon archive `f0e5adf3…` ([BASELINE.md](final-qualification-ii/BASELINE.md)). No instrumented build of the product |
| Harness commits | `e21db56` (Windows endurance instrumentation), `a7b0b65` (revocation stages), `7587e0d` (first navigation), `06c4338` (Claude Code series), `2a960b4` and `2622985` (failed revocation write), `3892b3e` (navigation runs chosen by input), `4db9ea3` (S-15 run cycle, FQ2-F07) |
| Machines | hosted `windows-latest` (Windows Server 2025, AMD EPYC 7763 or 9V74, 4 cores, 16 GiB); `ubuntu-latest` (AMD EPYC 9V45, 4 cores); `macos-15-intel` (i7-8700B, 4 cores); `macos-latest` (Apple M1, virtual, 3 cores); the maintainer's PC (Windows 11 Home 10.0.26300, i5-12500H, 15.6 GiB) for Claude Code only |
| Maintainer's decisions (2026-12-14) | Claude Code up to 100 turns, stopping at the first failure; no long run on the PC (S-16 stays BLOCKED); screen readers kept NOT TESTED; nothing more for signed-in agents on Linux and macOS |

## Existing evidence reuse

- **Reused unchanged.** The product is unchanged since rc.3, so rc.3's evidence stands for the criteria this phase did not target: CI, installers, upgrades, the SDK matrix, Git safety, data maintenance, the other agents, performance ([v1.0.0-rc.3 qualification](v1.0.0-rc.3-qualification.md)).
- **Analysed again.** The six earlier Windows S-15 runs ([RESULTS.md](final-qualification-ii/RESULTS.md#the-six-earlier-runs-analysed-again)).
- **Re-downloaded.** The runner artifacts of this phase are kept by GitHub for 30 days. The local result files of the Claude Code steps were lost when the system cleared the session's temporary folder during the pause of 2026-12-15 to 19. Their summaries, printed when each step ended, are what [RESULTS.md](final-qualification-ii/RESULTS.md#fq2-q03-claude-code) reports.

## Windows endurance

**FQ2-Q01.** Two runs of S-15 for 240 minutes on hosted Windows, with the published rc.3, load unchanged, a machine sampler, a health probe and the harness's event-loop delay: [49415068658](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415068658) and [49415073302](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415073302). Both **FAIL** `noErrors` and `noLostEchoes`, with 67 and 45 errors. Both pass every other check:

- no event lost in 2.9 million per run;
- memory and handles bounded (peaks 91.7 and 94.1 MiB);
- four restarts, none relaunched by itself;
- nothing left behind.

**When the errors happened.** Every error falls between 3 h 52 min and 4 h 01 min. In that window `msiexec`, `TiWorker`, `wuaucltcore` and `DismHost` ran, the disk was 0 % idle, and the 5-second sampler went 34 and 47 s without a sample. A first servicing window at 1 h 51 min to 2 h 00 min caused stalls only.

**How the errors divide:**

- **Late revocations with the test running (FQ2-F01):** 1.07 s and 1.49 s, while the disk was slow.
- **`500` answers and dropped records (FQ2-F05):** for 50 s in run 1, while SQLite stayed locked beyond its 5-second timeout.
- **Late revocations and lost echoes while the machine was saturated:** the harness itself was stopped for 5–16 s.
- **Test timing:** a short-lived session not yet ended after 3 s.
- **A misnamed failure:** a restart that failed was reported as an ended run's credential still working. This is a harness defect, FQ2-F07, fixed in `4db9ea3`.

The six earlier runs had their stalls in the same two windows. FQ-AC30 stays **PARTIAL**. Details in [RESULTS.md](final-qualification-ii/RESULTS.md#fq2-q01-windows-endurance).

## SSE revocation investigation

**FQ2-Q02.** Run [49415077759](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415077759), `scripts/revocation.mjs`, the published rc.3 on Windows and Linux x64. Thirteen scenarios: quiet, load, events, CPU, Git, terminal, replay, expiry, restart, slow consumer, a database lock of 1.5 s and one of 7 s.

Stream told, P50 / P95 / P99 / max in milliseconds:

| Scenario | Windows | Linux x64 |
|---|---|---|
| Quiet, 1,000 revocations | 0.6 / 0.8 / 1.1 / 12.3 | 0.4 / 0.7 / 2.8 / 14.3 |
| Load, 1,000 revocations | 0.6 / 1.1 / 20.6 / 2,192 | 2.5 / 6.1 / 11.3 / 25.8 |

On Windows under load, one revocation in 1,000 exceeded the 1-second bound, at 2,192 ms. The machine was 88.8 % busy and the harness was stopped for 2,184 ms of it. Every check held in every scenario: nothing after the refusal, refused once answered, every stream told, no errors.

- **FQ2-F01.** With the write lock held, the token is refused within about 1 ms, but the stream is told when the write ends: 95 of 100 runs over 1 s. In S-15 that happened with the test running.
- **FQ2-F02**, run [49418978439](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49418978439). When the write fails, the revocation answers `500`. The token stays refused while the daemon runs, is **accepted after a restart**, and is revoked for good when asked again. This happened in 10 of 10 runs on both systems.
- **The bound is kept.** The 1-second bound is not changed. FQ-AC10 becomes **PARTIAL**.

T4 to T6, the stages inside the daemon, cannot be seen without instrumenting the product, which was not done. T7 bounds them. Details in [RESULTS.md](final-qualification-ii/RESULTS.md#fq2-q02-sse-revocation).

## Claude Code qualification

**FQ2-Q03.** The run used real Claude Code 2.1.347 on the maintainer's PC with the published `agent-bridge.exe`, through `scripts/agent-turns.mjs`, recording metadata only.

| Step | Turns | Result |
|---|---|---|
| 1 | 5 | All right |
| 2, first attempt | 9 | Stopped by a harness defect, FQ2-F04, fixed. The turn itself was right |
| 2 again, `default` permission mode | 20 | All right, with 6 approvals, 2 interruptions and 3 turns finished with no view attached |
| 3 | 3 | The third, series turn 2, was refused by the account's usage limit (429). Agent Bridge reported it as `turn_failed` through the `StopFailure` hook |

- **Totals:** 37 turns, 36 right.
- **FQ-F06:** no `Stop` hook failed in 31 complete turns, so its rate is below 9.2 % at 95 % confidence.
- **Agent settings:** Claude Code's settings were unchanged after every step.
- **Status:** FQ-AC14 stays **PARTIAL**. 63 authorised turns remain (FQ2-F09). Details in [RESULTS.md](final-qualification-ii/RESULTS.md#fq2-q03-claude-code).

## WebKit Intel qualification

**FQ2-Q04.** Run [49415899957](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415899957), `scripts/first-navigation.mjs`, 60-second timeout, no retry, TCP headers of the loopback interface.

**WebKit on macOS Intel**, 1 failure in 1,350 loads:

| Mode | Loads | Failed |
|---|---|---|
| Cold browser | 300 | 1 (0.33 %; below 1.6 % at 95 % confidence, one-sided) |
| Warm daemon | 150 | 0 |
| New context | 150 | 0 |
| New page | 150 | 0 |
| IPv4 only (rerun) | 150 | 0 |
| Page without scripts (rerun) | 150 | 0 |
| Server that is not Agent Bridge (rerun) | 300 | 0 |

**Other engines**, no failure:

| Engine | Loads |
|---|---|
| Chromium on macOS Intel | 150 |
| Firefox on macOS Intel | 150 |
| Safari 27.2 on macOS Intel | 100 |
| WebKit on Apple silicon | 150 |

**The failed load.** WebKit's network process received the daemon's complete 1,238-byte answer 2.7 ms after its request. Its receive queue then stood empty, and no further request came for 59 s (FQ2-F08).

**The job lost to the runner.** The job holding the IPv4, script-free page and independent-server controls was lost to the runner ("lost communication with the server", no log or artifact). It was run again alone in run [50407754830](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50407754830): 0 failures in 600 loads (IPv4 only 150, a page without scripts 150, a server that is not Agent Bridge 300). At the observed rate, 0 in 300 against the other server is a chance result about one time in three, so it does not separate the two servers.

FQ-AC20 stays **PARTIAL**: the stall is localised outside Agent Bridge, but its cause is unknown, and Safari's 100 loads are too few to exclude it. Details in [RESULTS.md](final-qualification-ii/RESULTS.md#fq2-q04-webkit-on-macos-intel).

## Continuous endurance

**FQ2-Q05: BLOCKED.** No machine can run S-16 for 24 hours: hosted runners stop at 6 h, and the maintainer decided against long runs on the PC. S-16 is not split. The exact commands, the machine requirements and what to send back are in [RESULTS.md](final-qualification-ii/RESULTS.md#fq2-q05-continuous-endurance). On Windows that machine must also have its updates and maintenance paused for the day (FQ2-F06). FQ-AC06 stays **BLOCKED**.

## Native agent coverage

**FQ2-Q06: not done, by decision.** Signed-in Claude Code, Codex CLI and OpenCode are qualified on Windows only. On Linux and macOS the five predefined agents were started without an account in earlier phases, and the adapters are tested with a synthetic agent on the five targets. [agent-integrations.md](agent-integrations.md) states this, and now records Claude Code 2.1.347's turns of this phase.

## Accessibility

**FQ2-Q07: NOT TESTED, by decision.** Only Narrator is available on the PC, and no screen reader pass was made. The automated axe checks and the keyboard suite passed in CI on the branch ([50409539047](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50409539047), 24 of 24 jobs). FQ-AC25, which is not critical, stays **NOT TESTED**.

## Security and contract verification

| Check | Result |
|---|---|
| `cargo audit` | cargo-audit 0.23.0, 259 crates: no vulnerability, with 1,645 advisories on 2026-12-14 and 1,662 on 2026-12-18. One allowed warning, RUSTSEC-2024-0449, for a development dependency |
| `npm audit` | 0 vulnerabilities in the web interface and in the TypeScript SDK |
| xterm.js | `@xterm/xterm` and `@xterm/headless` pinned at exactly 6.0.0, and the lock file agrees. The FQ-F16 fix depends on this |
| OpenAPI | Unchanged since v0.5.1; its versions match the daemon's (API 1.1, adapter protocol 1.0) |
| Contract documents | public-contracts.md, compatibility-policy.md, agent-integrations.md, PUBLIC-CONTRACT-FREEZE.md and `api/openapi.yaml` are consistent, with two exceptions. The hook command's name in public-contracts.md was wrong and is now corrected (FQ2-F03). The revocation is documented as "at once" for open streams (FQ2-F01). Dated sentences name rc.1 and rc.2 and should be updated for 1.0.0 |

Evidence for the audits: CI [49416747137](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49416747137) (2026-12-14) and [50409539047](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50409539047) (2026-12-18, on `4db9ea3`). Details in [RESULTS.md](final-qualification-ii/RESULTS.md#security-and-contract-verification).

## Findings

| ID | Severity | Type | Summary | Status |
|---|---|---|---|---|
| FQ2-F01 | Medium | PRODUCT_DEFECT | A revoked token's streams are told only after the database write, so a slow write makes the notice late, past the 1-second bound | Open |
| FQ2-F02 | Medium | PRODUCT_DEFECT | A revocation whose write fails answers `500` and is lifted at the next restart | Open |
| FQ2-F03 | Info | DOCUMENTATION_MISMATCH | Wrong hook command name in public-contracts.md | Fixed (documentation) |
| FQ2-F04 | Low | TEST_DEFECT | The Claude Code series expected a turn start after an interruption | Fixed (harness) |
| FQ2-F05 | Medium | PRODUCT_DEFECT | When SQLite stays locked over 5 s, writes answer `500` and background records are dropped | Open |
| FQ2-F06 | High | INFRASTRUCTURE_FAILURE | Windows servicing on hosted runners during S-15 | Open |
| FQ2-F07 | Low | TEST_DEFECT | S-15 tested a credential whose run had not ended | Fixed (harness, `4db9ea3`) |
| FQ2-F08 | Medium | KNOWN_LIMITATION | First-load stall inside WebKit on macOS Intel | Open |
| FQ2-F09 | Low | QUALIFICATION_BLOCKER | Claude Code series stopped by the account's usage limit at 37 of 100 turns | Open |

Each finding is described in full, with its 16 fields, in [FINDINGS.md](final-qualification-ii/FINDINGS.md). The same file lists the open findings of earlier phases. FQ-F06 now has a bound on its rate. rc.3's late revocation now has a cause, FQ2-F01. The WebKit first load is now localised, FQ2-F08.

## Final acceptance criteria

The full matrix, with the criteria worded as given and their rc.2, rc.3 and Final Qualification II statuses, is in [RELEASE-READINESS.md](final-qualification-ii/RELEASE-READINESS.md).

| Total | PASS | PARTIAL | FAIL | BLOCKED | NOT TESTED |
|---|---|---|---|---|---|
| 45 | 39 | 4 | 0 | 1 | 1 |

- **Critical PASS:** 35 of 40.
- **Critical remaining:** FQ-AC06 (BLOCKED), FQ-AC10 (PARTIAL), FQ-AC14 (PARTIAL), FQ-AC20 (PARTIAL), FQ-AC30 (PARTIAL).
- **Not critical:** FQ-AC11, 13, 16 and 22 PASS; FQ-AC25 NOT TESTED.

## Git audit

Checked on 2026-12-19:

- **Branch.** `final-qualification-ii` starts from `a6811e8`, which is `main` after rc.3. Every commit since has author and committer OmegaMc1331 with the account's no-reply address, and no `Co-authored-by` or tool attribution. The only mention of "Claude" is the name of the agent under test. No history was rewritten and nothing was force-pushed.
- **Product unchanged.** `git diff v1.0.0-rc.3 final-qualification-ii` touches workflows, scripts, an installer test and documents only.
- **Tags.** `git ls-remote` shows each tag at its recorded commit:

  | Tag | Object | Commit |
  |---|---|---|
  | `v0.5.1` | `5ff067b` | `97f35cc` |
  | `v1.0.0-rc.1` | `e9f72b0` | `96005b4` |
  | `v1.0.0-rc.2` | `7cfd537` | `aba9b36` |
  | `v1.0.0-rc.3` | `75dcb33` | `1f43133` |

  There is no `v1.0.0` or `v1.0.0-rc.4` tag.
- **Releases.** rc.1 to rc.3 are still pre-releases, and `releases/latest` is v0.5.1. No release, package or artifact was published or replaced.
- **Main.** It is fast-forwarded to this branch's documents, scripts and workflows only, which change no product code.

## Remaining limitations

- **S-16 has never run.** FQ-AC06.
- **S-15 on Windows** has not passed on hosted runners in this phase (FQ2-F06). It needs a machine without servicing during the run.
- **Revocation notices** wait for the database write (FQ2-F01). A failed revocation write is lifted at restart (FQ2-F02). A storage stall over 5 s fails writes and drops background records (FQ2-F05).
- **Claude Code:** 37 of 100 turns. FQ-F06's rate is bounded, not excluded, and its cause is unknown. Signed-in Claude Code has run on Windows only.
- **WebKit on macOS Intel:** a rare first-load stall inside the browser (FQ2-F08). Safari has run only its own steps and 100 first loads.
- **Screen readers** not tested (FQ-AC25).
- **FQ-F17** (Git processes after S-15's idle period on macOS Intel) and **FQ-F20** (an empty search count once in WebKit) were not revisited.

## Final verdict

**ADDITIONAL QUALIFICATION REQUIRED.**

Five critical criteria are not PASS, so the release is not READY FOR STABLE RELEASE.

The verdict is not ADDITIONAL FIXES REQUIRED. No defect found is rated Critical or High, so FQ-AC41 holds. FQ-AC30, FQ-AC20, FQ-AC14 and FQ-AC06 need evidence, not fixes: S-15 on a Windows machine that does not service itself, a decision on WebKit's localised stall, the remaining Claude Code turns, and S-16.

FQ-AC10 is the exception. With its bound unchanged, it can close only if FQ2-F01 is fixed, or if S-15 and S-14 pass without a slow write and the maintainer accepts FQ2-F01 documented as it is. Should the maintainer judge FQ2-F01 or FQ2-F02 to be release-blocking, the verdict becomes ADDITIONAL FIXES REQUIRED.

## Maintainer decision

The maintainer is asked to decide:

1. **FQ2-F01, FQ2-F02 and FQ2-F05.** Either fix them on a separate branch, or document them as limitations.
   - **The fixes:**
     - FQ2-F01: announce the revocation when the token is refused.
     - FQ2-F02: keep the refusal and the record in step when the write fails.
     - FQ2-F05: retry or queue background writes.
   - **If fixed:** a v1.0.0-rc.4 would then need the revocation campaign, the EXT and HARD tests, S-14 and S-15 on the five targets, and CI.
   - **Not done here:** no fix is merged and no rc.4 is made without that decision.
2. **S-15 on Windows.** Choose the machine: self-hosted, larger, or the maintainer's own, with updates paused for four hours. This closes FQ-AC30.
3. **S-16.** A machine for 24 hours, with the procedure already prepared. This closes FQ-AC06.
4. **Claude Code.** Whether to run the remaining 63 turns, which need quota. This could close FQ-AC14.
5. **WebKit on macOS Intel.** Whether the localised first-load stall, documented in platform-support.md, is acceptable for 1.0.0. This could close FQ-AC20. Taking WebKit or Safari out of scope is only the maintainer's decision, and it is not recommended here.
6. **Screen readers.** Whether to run a screen reader pass, for FQ-AC25, which is not critical.

Nothing in this phase published a release, a tag or a package. v0.5.1 remains the release that the installers select.
