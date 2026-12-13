# Final qualification status

Updated as the work goes on, so that it can be resumed from here.

| Item | Value |
|---|---|
| Branch | `final-qualification` |
| Product qualified | v1.0.0-rc.2: published binaries; product code of `aba9b36` |
| Milestone in progress | A, B and F started; the Runtime qualification runs on GitHub |
| Milestones done | — |

## Runs started

| Run | Workflow | Ref | Inputs | State |
|---|---|---|---|---|
| [49043140755](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49043140755) | Runtime qualification | `6d3318b` | `release=v1.0.0-rc.2`, `jobs=all` | Running; the SDK matrix failed on a harness defect (FQ-F01) |
| [49044319186](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49044319186) | Runtime qualification | `2b1b509` | `release=v1.0.0-rc.2`, `jobs=sdk-matrix` | Queued: the SDK matrix after the fix of FQ-F01 |
| [49043471035](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49043471035) | Native agents | `22c7783` | `release=v1.0.0-rc.2` | Running; the interface check stopped on a harness defect (FQ-F02) |
| [49044760039](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49044760039) | Native agents | `f7a0161` | `release=v1.0.0-rc.2` | Cancelled before it started, replaced by the next |
| [49045374768](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49045374768) | Native agents | `8c7284f` | `release=v1.0.0-rc.2` | Queued: after FQ-F02, and without `CI` set (Gemini CLI) |
| [49045844406](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49045844406) | Browser engines | `5aa8829` | `release=v1.0.0-rc.2`, 100 repetitions, 20 rounds, 5 suite runs | Queued |

## Local runs

| Run | What | State |
|---|---|---|
| Claude Code 1 | `scripts/agent-turns.mjs --agent claude-code`, published rc.2 binary | Done; the harness could not answer the approval question (fixed); product behaviour recorded |
| Claude Code 2 | The same, after the fix | Running |

## Long campaigns

| Campaign | Where | State |
|---|---|---|
| S-14, S-15 on the five targets | Runtime qualification 49043140755 | Running on GitHub; nothing runs on the local machine |
| S-16, 24 hours continuous | — | BLOCKED by decision: no machine for it in this phase |

## Resuming

- See the state of a run: `gh run view <id> --json status,conclusion,jobs --jq '.jobs[] | "\(.name): \(.conclusion)"'`.
- Its files: `gh run download <id> --dir <empty folder>`.
- Run the qualification on the published binary again: `gh workflow run qualification.yml --ref final-qualification -f release=v1.0.0-rc.2 -f jobs=<jobs>`.

## Blockers

- 24-hour S-16: no machine (see [PLAN.md](PLAN.md)).
- Physical Mac, Safari outside a virtual machine, screen readers: not available.

## Next action

Local real-agent runs on Windows, one at a time; agents on Linux and macOS runners; the WebKit and Safari workflows.
