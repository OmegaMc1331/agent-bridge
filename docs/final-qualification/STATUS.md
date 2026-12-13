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
| [49043140755](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49043140755) | Runtime qualification | `final-qualification` at `6d3318b` | `release=v1.0.0-rc.2`, `jobs=all` | Running |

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
