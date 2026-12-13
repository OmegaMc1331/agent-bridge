# Final qualification plan

The work items of the final qualification, how each is run, where, and what cannot be run. The baseline is in [BASELINE.md](BASELINE.md), progress in [STATUS.md](STATUS.md), results in [RESULTS.md](RESULTS.md), findings in [FINDINGS.md](FINDINGS.md).

## Decisions taken before running anything

Asked of the maintainer on 2026-12-13, with the facts found by the preflight:

- **No continuous 24-hour run in this phase.** GitHub-hosted runners stop a job after 6 hours, and the only other machine is the maintainer's everyday laptop. S-16 is defined and its harness made ready; its run is BLOCKED.
- **Real prompts are authorised on Windows** for Claude Code, Codex CLI, OpenCode and Antigravity CLI, in synthetic repositories, including Antigravity's workspace trust for a synthetic folder and its Google sign-in. Nothing they print is published.
- **Environments:** the local Windows machine and GitHub-hosted runners only. Safari can only be run through `safaridriver` on a virtualised macOS runner; agents on Linux and macOS only without an account; no screen reader is available.

## Work items

| ID | Work item | How | Where | Planned status |
|---|---|---|---|---|
| FQ-Q01 | Memory-pressure diagnosis and continuous 24-hour endurance | Read the samples of the two stopped attempts; map the local machine's memory; audit `scripts/endurance.mjs` for memory that grows with time and bound it; measure the harness's own memory in every S-14 and S-15 run; define S-16. The 24-hour run itself is not made | Local; runners | Diagnosis: run. 24 hours: BLOCKED |
| FQ-Q02 | Native authenticated Codex qualification | Codex CLI with the adapter in a synthetic repository and a working tree: a minimal task, the end of the turn, an approval when Codex asks for one, the browser closed and opened again, a second run, the adapter turned off | Local Windows | Run |
| FQ-Q03 | Native authenticated OpenCode qualification | The same with OpenCode, plus an interrupted turn and a failed one; the packages it installs measured | Local Windows | Run |
| FQ-Q04 | Native authenticated Antigravity qualification | The built-in profile, workspace trust for the synthetic folder, a minimal task, the generic checks of rc.2 again | Local Windows | Run |
| FQ-Q05 | Native agents on Linux and macOS | Each agent's official package installed on the runner for the job, started by Agent Bridge without an account, up to its first screen: startup, rendering, keys, resize, reconnection, working tree, supervision, cleanup | Runners, four non-Windows targets | Run, without authentication |
| FQ-Q06 | WebKit N-07 and N-12 | A deterministic reproduction of a tmux terminal moved between groups while it prints, repeated at least 100 times in WebKit on macOS, with the daemon's and the page's state compared; WebGL contexts created, lost and released repeatedly, with the fallback checked | Runners, macOS | Run |
| FQ-Q07 | Native Safari | Safari driven through `safaridriver` (WebDriver) on a macOS runner: the parcours the hosted machine allows | Runner, macOS (virtualised) | Run, partial by nature |
| FQ-Q08 | Manual accessibility | Keyboard-only journeys and axe-core checks again; screen readers cannot be run | Runners; local | Keyboard: run. Screen readers: NOT TESTED |
| FQ-Q09 | Public contract freeze | Each contract classified with its evidence; the adapter protocol's two statements reconciled; OpenAPI against real answers; the SDK matrix including v1.0.0-rc.1 and v1.0.0-rc.2 | Runners; documents | Run |
| FQ-Q10 | Final regression and security qualification | CI and the whole Runtime qualification on the published rc.2 binary, S-14 and S-15 at their reference durations on the five targets; dependency audits; a targeted review of the exposed interfaces | Runners; local | Run |
| FQ-Q11 | Published artifact qualification | The published files checked again; installed by the public installers on the five targets; updates from v0.4.0, v0.5.0, v0.5.1 and v1.0.0-rc.1 with data written by those versions; back to v0.5.1 | Runners | Run |
| FQ-Q12 | Stable release readiness decision | The 45 acceptance criteria, the findings and the support matrix in [RELEASE-READINESS.md](RELEASE-READINESS.md) and [../FINAL_QUALIFICATION.md](../FINAL_QUALIFICATION.md) | — | Run |

## Order

The milestones of the brief, A to H. The hosted-runner campaigns (the Runtime qualification with S-14 and S-15, the agents on Linux and macOS, WebKit, Safari, the installers) run on GitHub while the local work goes on, so that the local machine never carries two heavy loads at once. Local real-agent runs are made one at a time.

## What the qualification may change

Tests, fixtures, scripts, workflows, diagnostics and documentation. A defect that needs a product change is recorded with its evidence and, if needed, fixed on a separate branch that is not part of v1.0.0-rc.2.
