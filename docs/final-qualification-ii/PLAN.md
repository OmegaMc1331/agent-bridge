# Final Qualification II plan

A targeted qualification of the published v1.0.0-rc.3, to close the acceptance criteria the [v1.0.0-rc.3 audit](../v1.0.0-rc.3-audit.md) left open. It develops nothing: a defect found here is recorded, and a fix, if any, goes on a separate branch and is not merged without a decision of the maintainer. The criteria keep their wording ([RELEASE-READINESS.md](RELEASE-READINESS.md)); none is weakened.

## What is open after rc.3

| Criterion | Status after rc.3 | Why | Work item |
|---|---|---|---|
| FQ-AC06 | BLOCKED | S-16, 24 hours without interruption, needs a machine for a day | FQ2-Q05 |
| FQ-AC14 | PARTIAL | No real Claude Code turn with rc.3; whether FQ-F06 (a `Stop` hook reported as failed) can still happen is unknown | FQ2-Q03 |
| FQ-AC20 | PARTIAL | WebKit on macOS Intel: the first page of the N-07 scenarios sometimes never loads (0 to 3 in 100) | FQ2-Q04 |
| FQ-AC30 | PARTIAL | S-15 on Windows failed checks in some 4-hour runs | FQ2-Q01 |
| FQ-AC25 | NOT TESTED | Screen readers (not critical) | FQ2-Q07 |
| FQ-AC10 | PASS, re-examined | One SSE revocation took 1.17 s in S-15 on Windows against a 1-second bound | FQ2-Q02 |

## Work items

| Item | What | Where | Evidence |
|---|---|---|---|
| A | Baseline, plan, status; the resource matrix below | — | [BASELINE.md](BASELINE.md), [STATUS.md](STATUS.md) |
| FQ2-Q01 | S-15 on Windows, 4 hours, twice, load and checks unchanged, with machine counters every 5 s (`scripts/windows-sampler.ps1`), a health probe every second and the harness's event-loop delay; the six earlier runs analysed again | Hosted `windows-latest` | [RESULTS.md](RESULTS.md#fq2-q01-windows-endurance) |
| FQ2-Q02 | Revocation measured stage by stage (`scripts/revocation.mjs`): refused, recorded, answered, told, ended; 1,000 revocations without load and 1,000 under load, and the other scenarios, on Windows and Linux x64 | Hosted `windows-latest`, `ubuntu-latest` | [RESULTS.md](RESULTS.md#fq2-q02-sse-revocation) |
| FQ2-Q03 | Real Claude Code turns: 5, then 20, then up to 100 in all, stopping at the first failure; metadata only | The maintainer's PC | [RESULTS.md](RESULTS.md#fq2-q03-claude-code) |
| FQ2-Q04 | The first page load alone, at least 300 times in WebKit on macOS Intel, with packet headers on the loopback interface and controls (browser kept open, new context, new page, IPv4, a page without scripts, a server that is not Agent Bridge, Chromium, Firefox, Safari, Apple silicon); timeout unchanged, no retry | Hosted `macos-15-intel`, `macos-latest` | [RESULTS.md](RESULTS.md#fq2-q04-webkit-on-macos-intel) |
| FQ2-Q05 | S-16: no machine; the exact procedure and what resuming the reports needs | — | [RESULTS.md](RESULTS.md#fq2-q05-continuous-endurance) |
| FQ2-Q06 | Signed-in agents on Linux and macOS: none, by decision | — | [RESULTS.md](RESULTS.md#fq2-q06-native-agents-on-linux-and-macos) |
| FQ2-Q07 | Screen readers: NOT TESTED, by decision | — | [RESULTS.md](RESULTS.md#fq2-q07-accessibility) |
| Audit | `cargo audit`, `npm audit` today; xterm.js pinned at 6.0.0 (the F16 fix reads its internals); the public contract documents against each other and the OpenAPI document | CI on the branch; reading | [RESULTS.md](RESULTS.md#security-and-contract-verification) |
| FQ2-Q08 | The 45 criteria with their rc.2, rc.3 and Final Qualification II statuses; the report | — | [RELEASE-READINESS.md](RELEASE-READINESS.md), [FINAL_QUALIFICATION_II.md](../FINAL_QUALIFICATION_II.md) |

## Resources

| Resource | Available | Used for | Limit |
|---|---|---|---|
| Hosted Windows runner | Yes | S-15 (4 h ×2), revocation | 6 hours per job: S-16 cannot run there and is never split |
| Hosted Linux x64 runner | Yes | Revocation | The same |
| Hosted macOS Intel runner | Yes | First navigation in WebKit, Chromium, Firefox, Safari | The same; few runners, jobs may queue |
| Hosted macOS Apple silicon runner | Yes | First navigation in WebKit (control) | The same |
| The maintainer's PC | Yes, for short runs | Claude Code turns; local trials of the harnesses (not evidence) | No long run, by decision; one local agent at a time |
| A machine for 24 hours | No | S-16 | FQ-AC06 stays BLOCKED |
| A screen reader | Narrator only | — | Not tested, by decision |
| Signed-in agents on Linux, macOS | No | — | By decision |

## Rules of evidence

- Each result names the product commit, the tag, the binary's checksum, the harness commit, the system and architecture, the hardware, the dependency versions, the command, the real duration, the result and where the evidence is.
- A published binary is said to be one; nothing local or instrumented is presented as the release.
- A run that fails is not run again to obtain a pass. A run cut short is reported as cut short, never as a continuous run. A failure is not called an infrastructure failure only because a later run passed.
- No conversation, prompt, answer, token, sign-in fragment or other process's arguments is recorded.
