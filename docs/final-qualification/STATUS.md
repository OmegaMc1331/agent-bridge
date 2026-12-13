# Final qualification status

Updated as the work goes on, so that it can be resumed from here.

| Item | Value |
|---|---|
| Branch | `final-qualification` |
| Product qualified | v1.0.0-rc.2: published binaries; product code of `aba9b36` |
| Milestone in progress | None: the qualification is finished; verdict **ADDITIONAL FIXES REQUIRED** ([FINAL_QUALIFICATION.md](../FINAL_QUALIFICATION.md)) |
| Milestones done | Real agents on Windows (Claude Code, Codex, OpenCode, Antigravity); native agents on the five targets; upgrades and installers on the five targets; SDK matrix on three systems; S-14 and S-15 on the five targets; performance against v0.5.1 and rc.1; the renderer, the WebKit suite, Safari; N-07 on Linux and with output offsets on the Macs; S-15 on macOS Intel again; the readiness table and the final report |

## Runs started

| Run | Workflow | Ref | Inputs | State |
|---|---|---|---|---|
| [49043140755](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49043140755) | Runtime qualification | `6d3318b` | `release=v1.0.0-rc.2`, `jobs=all` | Done: 57 of 63 jobs passed; failed: the SDK matrix on three systems (FQ-F01, passed in 49044319186), the suite in WebKit on both Macs (FQ-F16, FQ-F18), S-15 on macOS Intel (FQ-F17) |
| [49044319186](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49044319186) | Runtime qualification | `2b1b509` | `release=v1.0.0-rc.2`, `jobs=sdk-matrix` | Ubuntu, Windows and macOS pass |
| [49043471035](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49043471035) | Native agents | `22c7783` | `release=v1.0.0-rc.2` | Done; the interface check stopped on a harness defect (FQ-F02) |
| [49044760039](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49044760039) | Native agents | `f7a0161` | `release=v1.0.0-rc.2` | Cancelled before it started, replaced by the next |
| [49045374768](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49045374768) | Native agents | `8c7284f` | `release=v1.0.0-rc.2` | Four targets done (Gemini CLI exit 41 under `CI`); cancelled before macOS Apple silicon, replaced by the next |
| [49047152525](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49047152525) | Native agents | `21729bb` | `release=v1.0.0-rc.2` | Five targets pass |
| [49045844406](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49045844406) | Browser engines | `5aa8829` | 100 repetitions, 20 rounds, 5 suite runs | N-07 jobs ran the harness wrongly (one Playwright run for all repetitions, FQ-F11); renderer jobs on the first version of the test (FQ-F07); cancelled before the suite ran |
| [49046996940](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49046996940) | Browser engines | `a21cc36` | `jobs=renderer` | Linux Firefox pass; Linux Chromium failed on the test (FQ-F12); macOS queued |
| [49048034817](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49048034817) | Browser engines | `cfe4992` | `jobs=n07`, 100 repetitions | macOS Apple silicon: the N-07 failure in 12 of 100 (FQ-F16); macOS Intel: in 36 of 99, one repetition out of time before the test |
| [49049656470](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49049656470) | Browser engines | `491a20e` | `jobs=renderer`, 20 rounds | Linux Chromium and Firefox pass; on macOS Apple silicon the three browsers ran out of the test's time (FQ-F15); cancelled before macOS Intel |
| [49063140098](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49063140098) | Browser engines | `2c14acf` | `jobs=renderer`, 20 rounds | Pass but WebKit on Apple silicon, which failed on WebGL console messages only (FQ-F18) |
| [49052763559](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49052763559) | Browser engines | `b840a77` | `jobs=safari` | macOS Intel: Safari 27.2 started, the interface not seen within 20 s, nothing recorded about why; macOS Apple silicon cancelled while queued, replaced by the next with diagnostics |
| [49065330210](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49065330210) | Browser engines | `eaba13a` | `jobs=safari` | macOS Intel: Safari showed the interface signed in, but safaridriver's element search found nothing (the check's fault); cancelled before macOS Apple silicon |
| [49066562793](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49066562793) | Browser engines | `6b046c9` | `jobs=safari` | Both Macs: Safari showed the interface signed in; the check read element references under a mistyped key (FQ-F19) |
| [49066469838](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49066469838) | Browser engines | `d999139` | `jobs=n07x`, 100 repetitions | Chromium and Firefox 100 of 100; WebKit could not start (the test passed Chromium's switches to it), fixed and run again in 49103182710 |
| [49052959599](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49052959599) | Browser engines | `b840a77` | `jobs=suite`, 5 runs | Five suites in WebKit on Apple silicon: no "out of memory"; failures FQ-F18 (2), FQ-F16 (1), tests out of time on a slow runner (4) |
| [49103182710](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49103182710) | Browser engines | `102e8ba` | `jobs=n07x`, 100 repetitions | Chromium, Firefox and WebKit: N-07 in none of 100 each |
| [49103364952](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49103364952) | Runtime qualification | `79fe7c1` | `jobs=extended-endurance`, `extended_targets=macos-15-intel` | S-15 on macOS Intel again, with the Git process diagnostics: passed every check, 0 Git processes after the idle period (FQ-F17) |
| [49104799735](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49104799735) | Browser engines | `15f4b50` | `jobs=n07`, 30 repetitions | macOS Apple silicon: N-07 in none of 29, two other failures (FQ-F20 and the "Fetch API" message); macOS Intel: N-07 in 6 of 30, each time the view at the daemon's offset (FQ-F16) |
| [49104940963](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49104940963) | Browser engines | `e9580f5` | `jobs=safari` | Both Macs: up to the resize, then the check read the size from fields the API does not have (FQ-F19) |
| [49105254168](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49105254168) | Browser engines | `e0eb79c` | `jobs=safari` | The same, with the window's and terminal's sizes measured: both changed |
| [49105560088](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49105560088) | Browser engines | `f7e3f13` | `jobs=safari` | Both Macs pass |
| [49054126587](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49054126587) | Runtime qualification | `1772091` | `release=v1.0.0-rc.2`, `baseline=v1.0.0-rc.1`, `jobs=performance,integrations` | Linux x64, Linux ARM64 and Windows done; the macOS jobs cancelled while queued, to leave the runners to S-15, Safari and WebKit |
| [49046078161](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49046078161) | Upgrades of a published release | `b5f2c37` | 4 sources × 5 targets | 20 of 20 pass |
| [49046104581](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49046104581) | Published release | `b5f2c37` | `v1.0.0-rc.2` | 5 of 5 targets pass |

## Local runs

All on Windows 11 with the published rc.2 binary, one agent at a time, with `scripts/agent-turns.mjs`; screens kept on the machine only.

| Run | What | State |
|---|---|---|
| Claude Code 1 to 3, two that stop once ready, and 8 short trials | The full scenario; hook logs | Done ([RESULTS.md](RESULTS.md#claude-code-regression-fq-ac14)) |
| Claude Code, ten turns in a row | FQ-F06: the file task with Claude Code's hook log on, a new session each time | Done: ten of ten delivered `turn_completed` ([FQ-F06](FINDINGS.md#fq-f06-a-claude-code-turn-without-turn_completed)) |
| Codex 1 to 3 | The full scenario; a refused model; a failed turn alone | Done ([RESULTS.md](RESULTS.md#fq-q02-codex-cli-authenticated)) |
| OpenCode 1 to 6 | The full scenario; an approval; failure attempts | Done ([RESULTS.md](RESULTS.md#fq-q03-opencode-authenticated)) |
| Antigravity, dry run and 1 | The full scenario with the interface checks | Done ([RESULTS.md](RESULTS.md#fq-q04-antigravity-cli-authenticated)) |

## Long campaigns

| Campaign | Where | State |
|---|---|---|
| S-14, S-15 on the five targets | Runtime qualification 49043140755 | Done: S-14 passed on five; S-15 on four, and on macOS Intel failed one check (FQ-F17) then passed every check in 49103364952 |
| S-16, 24 hours continuous | — | BLOCKED by decision: no machine for it in this phase |

## Resuming

- See the state of a run: `gh run view <id> --json status,conclusion,jobs --jq '.jobs[] | "\(.name): \(.conclusion)"'`.
- Its files: `gh run download <id> --dir <empty folder>`.
- Run the qualification on the published binary again: `gh workflow run qualification.yml --ref final-qualification -f release=v1.0.0-rc.2 -f jobs=<jobs>`.

## Blockers

- 24-hour S-16: no machine (see [PLAN.md](PLAN.md)).
- Physical Mac, Safari outside a virtual machine, screen readers: not available.

## Next action

None in this phase. For the next: a release candidate that fixes FQ-F16 and FQ-F13, then on it what [FINAL_QUALIFICATION.md](../FINAL_QUALIFICATION.md#what-remains-before-100) lists (S-16 for 24 hours, FQ-F06, N-07 in WebKit on each Mac, S-15 on macOS Intel with the Git diagnostics).
