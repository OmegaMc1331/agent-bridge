# Final Qualification II status

The checkpoint of the phase, kept up to date so that the work can be resumed from here.

| Item | Value |
|---|---|
| Branch | `final-qualification-ii`, from `a6811e8` |
| Product qualified | v1.0.0-rc.3: published binaries ([BASELINE.md](BASELINE.md)); product code of `762e351` |
| State (2026-12-19) | Every work item ended or blocked; report written ([FINAL_QUALIFICATION_II.md](../FINAL_QUALIFICATION_II.md)); verdict ADDITIONAL QUALIFICATION REQUIRED |
| Still running | Browser engines [50407754830](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50407754830): the lost navigation job again (IPv4, page without scripts, independent server) |
| Blockers | S-16: no machine for 24 hours (FQ-AC06 BLOCKED); S-15 on Windows: no hosted runner free of servicing (FQ2-F06); Claude Code: the account's quota (FQ2-F09) |
| Pause | 2026-12-15 to 2026-12-19, the account's usage limit; the session's temporary folder was cleared meanwhile (the Claude Code steps' local result files were lost, their summaries kept) |

## Harness commits

| Commit | What |
|---|---|
| `e21db56` | S-15 on Windows: machine counters every 5 s, a health probe every second, the harness's event-loop delay |
| `a7b0b65` | `scripts/revocation.mjs` and the revocation job |
| `7587e0d` | `scripts/first-navigation.mjs` and the navigation job |
| `06c4338` | `scripts/agent-turns.mjs --series --hook-log` (with the FQ2-F04 check) |
| `2a960b4`, `2622985` | The `failed-write` revocation scenario; the revocation job's scenarios chosen by input |
| `3892b3e` | The navigation job's runs chosen by input |
| `4db9ea3` | S-15's run cycle tests an ended run's credential only after a restart that answered 200 (FQ2-F07) |

## Runs

| Run | Workflow | Ref | Inputs | Result |
|---|---|---|---|---|
| [49415068658](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415068658) | Runtime qualification | `a7b0b65` | `jobs=extended-endurance`, `extended_targets=windows-latest`, `release=v1.0.0-rc.3` | S-15 Windows #1: FAIL (FQ2-F01, F05, F06, F07) |
| [49415073302](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415073302) | Runtime qualification | `a7b0b65` | the same | S-15 Windows #2: FAIL (FQ2-F01, F06) |
| [49415077759](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415077759) | Runtime qualification | `a7b0b65` | `jobs=revocation`, `release=v1.0.0-rc.3` | Revocation stages, Windows and Linux x64: every check passed; FQ2-F01 measured |
| [49418978439](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49418978439) | Runtime qualification | `2622985` | `jobs=revocation`, `revocation_scenarios=failed-write` | FQ2-F02 confirmed, 10 of 10 on both systems (job failed as intended) |
| [49415899957](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415899957) | Browser engines | `7587e0d` | `jobs=navigation`, `release=v1.0.0-rc.3` | 6 of 7 jobs ran; WebKit Intel cold 1 of 300 failed (FQ2-F08); one job lost to the runner |
| [50407754830](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50407754830) | Browser engines | `3892b3e` | `jobs=navigation`, `navigation=[{"os":"macos-15-intel","engine":"webkit","modes":"ipv4:150,minimal:150,independent:300"}]` | Running |
| [49416747137](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49416747137) | CI | `7587e0d` | — | All jobs passed but two macOS jobs never given a runner (capacity) |
| [50409539047](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50409539047) | CI | `4db9ea3` | — | Running; dependency audit passed (1,662 advisories, no vulnerability) |

## Claude Code turns on the PC

| Step | Turns | Result |
|---|---|---|
| 1 | 5 | 5 of 5 as expected |
| 2, first attempt | 9 | Stopped by FQ2-F04 (harness); the turns right |
| 2 again | 20 | 20 of 20 right |
| 3 | 3 of up to 66 | Stopped: the 3rd refused by the account's usage limit (429), reported as `turn_failed` (FQ2-F09) |

## Resuming

- A run's state: `gh run view <run> --json status,conclusion,jobs`; its evidence: `gh run download <run> -D <empty folder>` (kept 30 days).
- S-15 on Windows, unchanged: `gh workflow run qualification.yml --ref final-qualification-ii -f jobs=extended-endurance -f extended_targets=windows-latest -f release=v1.0.0-rc.3` (hosted runners service themselves during the run: FQ2-F06).
- Revocation: `gh workflow run qualification.yml --ref final-qualification-ii -f jobs=revocation -f release=v1.0.0-rc.3` (`-f revocation_scenarios=<list>`, `-f revocation_runs=<n>`).
- First navigation: `gh workflow run webkit.yml --ref final-qualification-ii -f jobs=navigation -f release=v1.0.0-rc.3` (`-f navigation='<JSON list of {os, engine, modes}>'` for some runs only).
- Claude Code's remaining 63 turns (PC, the published `agent-bridge.exe` in `AGENT_BRIDGE_BIN`, with the maintainer's decision and quota): `node scripts/agent-turns.mjs --agent claude-code --work <new empty folder> --series 61 --hook-log <file outside the repository> --out <file>`.
- S-16: [RESULTS.md](RESULTS.md#fq2-q05-continuous-endurance).

## Next action

Record the result of 50407754830 in [RESULTS.md](RESULTS.md#fq2-q04-webkit-on-macos-intel) and the report; then the maintainer's decisions listed in the report.
