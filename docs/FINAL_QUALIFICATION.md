# Agent Bridge v1.0.0-rc.2 — Final qualification

The qualification of the published v1.0.0-rc.2 before a 1.0.0 stable release, made on 2026-12-13 on the branch `final-qualification`. No product file was changed and nothing was published: the binaries, packages and tags qualified are those of the pre-release [v1.0.0-rc.2](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.2); v0.5.1 stays the latest stable release.

The working documents, with every piece of evidence, are in [final-qualification/](final-qualification/):

| Document | What it holds |
|---|---|
| [PLAN.md](final-qualification/PLAN.md) | The work items, their order, the maintainer's decisions, what may change |
| [BASELINE.md](final-qualification/BASELINE.md) | The candidate's identities: tag, commit, files, sizes, SHA-256; environments and agents |
| [RESULTS.md](final-qualification/RESULTS.md) | What was run and what it gave, item by item |
| [FINDINGS.md](final-qualification/FINDINGS.md) | Every defect, limit and harness fault met, with its evidence |
| [PUBLIC-CONTRACT-FREEZE.md](final-qualification/PUBLIC-CONTRACT-FREEZE.md) | What 1.0.0 would promise, contract by contract; the SDK matrix; OpenAPI |
| [RELEASE-READINESS.md](final-qualification/RELEASE-READINESS.md) | The 45 acceptance criteria as given, with status and evidence |
| [STATUS.md](final-qualification/STATUS.md) | Every run started, its state, how to resume |

## Verdict

**ADDITIONAL QUALIFICATION REQUIRED.**

1.0.0 cannot be declared ready on this evidence:

- **The continuous 24-hour run (FQ-AC06, critical) was not made.** By the maintainer's decision there was no machine for it in this phase; the hosted runners stop a job after six hours. S-16 is defined, with its command, its load, its pass criteria and the machine it needs ([runtime-qualification.md](runtime-qualification.md#s-16-continuous-stable-release-endurance)). It must run on the final candidate.
- **The stable Claude Code adapter lost one end of turn** in 19 turns that used tools (FQ-F06): Claude Code reported Agent Bridge's `Stop` hook as failed, and no `turn_completed` arrived. The 18 others, all with Claude Code's hook log on, delivered it, every hook finishing with status 0; the failing turn had no log and the cause is not known. A stable adapter needs that understood, or the limit stated with a rate, before 1.0.0.
- **Two defects should be fixed in the final candidate** (a product change, so a new release candidate, which this phase may not publish): the keyboard focus is invisible on a terminal's tab and on four other controls (FQ-F13, accessibility, Medium), and the lock file pins four crate versions crates.io has yanked (FQ-F14, Low). Neither stops a workflow or exposes data; both are small.

Everything else that was measured holds: real agents on Windows did what their documentation says, with the exceptions recorded; the five agents start and are supervised on the five targets; upgrades from four releases and the way back pass on the five targets; the published files' checksums and build attestations verify; no vulnerability was found; the SDKs work across releases in both directions; no performance change is both above the threshold and steady.

## What was qualified

| Item | Result | Where |
|---|---|---|
| FQ-Q01 Memory pressure, endurance | The earlier local failures came from the launching session on a laptop low on memory, not from the product (FQ-F03); the harness is now bounded and records its own memory. **S-16 (24 h): BLOCKED** | [RESULTS.md](final-qualification/RESULTS.md#fq-q01-memory-pressure-and-continuous-endurance) |
| FQ-Q02 Codex CLI, signed in | Real turns with Codex 0.175.0 on Windows: the 16 steps pass; a turn that fails is reported as completed (FQ-F09); no turn start, approval or failure notice exists through `notify`. **Stays Experimental** | [RESULTS.md](final-qualification/RESULTS.md#fq-q02-codex-cli-authenticated) |
| FQ-Q03 OpenCode, signed in | Real turns with OpenCode 1.19.4 and its free model: turn start, idle as `unknown` (never a success), approval asked and answered, interruption (shown as failed, FQ-F10), end, new run; packages documented. **Stays Experimental** | [RESULTS.md](final-qualification/RESULTS.md#fq-q03-opencode-authenticated) |
| FQ-Q04 Antigravity CLI, signed in | Antigravity 1.5.30 from its native profile and Google sign-in: the 17 steps pass, including a real answer, a second instance in another working tree and the native configuration kept | [RESULTS.md](final-qualification/RESULTS.md#fq-q04-antigravity-cli-authenticated) |
| Claude Code regression | Claude Code 2.1.346: every step right in a complete run; one lost end of turn in 19 turns with tools (FQ-F06); an interrupted turn stays "turn running" (FQ-F08, documented) | [RESULTS.md](final-qualification/RESULTS.md#claude-code-regression-fq-ac14) |
| FQ-Q05 Agents × systems | Codex, Claude Code, OpenCode, Gemini CLI and Antigravity started by their profiles on the five targets, without an account: all pass | [RESULTS.md](final-qualification/RESULTS.md#fq-q05-native-agents-across-systems) |
| FQ-Q06 WebKit N-07, N-12 | See [RESULTS.md](final-qualification/RESULTS.md#fq-q06-webkit-n-07-and-n-12) | |
| FQ-Q07 Safari | See [RESULTS.md](final-qualification/RESULTS.md#fq-q07-native-safari) | |
| FQ-Q08 Accessibility | Keyboard-only workflows pass in Chromium and Firefox; the focus of a terminal's tab is invisible (FQ-F13); axe passes in the suite; **screen readers NOT TESTED** | [RESULTS.md](final-qualification/RESULTS.md#fq-q08-accessibility) |
| FQ-Q09 Public contracts | Every contract classified; the adapter protocol is stable 1.0; OpenAPI agrees with the daemon; SDKs 0.5.0 to rc.2 against daemons 0.5.1 to rc.2, Rust and TypeScript: as expected | [PUBLIC-CONTRACT-FREEZE.md](final-qualification/PUBLIC-CONTRACT-FREEZE.md) |
| FQ-Q10 Regression, security | CI on the release commit: 25 of 25; the Runtime qualification on the published binaries: see RESULTS; `cargo audit` and `npm audit` find nothing; yanked crates (FQ-F14) | [RESULTS.md](final-qualification/RESULTS.md#fq-q10-regression-and-security) |
| FQ-Q11 Published artifacts | Seven files and `SHA256SUMS` verified, with their build attestations; upgrades from v0.4.0, v0.5.0, v0.5.1, v1.0.0-rc.1 and back: 20 of 20; the public installers still install v0.5.1 by default | [RESULTS.md](final-qualification/RESULTS.md#fq-q11-published-artifacts) |
| Performance | Against v0.5.1 on four systems: no change both above 10 % and steady | [RESULTS.md](final-qualification/RESULTS.md#performance) |

## Acceptance criteria

The 45 criteria are in [RELEASE-READINESS.md](final-qualification/RELEASE-READINESS.md), worded as given, each with its status and evidence. A criterion without proof is not a PASS.

## Real agents: what was and was not exercised

| Agent | Signed in, real prompts | Without an account | Status after this qualification |
|---|---|---|---|
| Claude Code 2.1.346 | Windows 11 | Five targets | Adapter stable; FQ-F06 open |
| Codex CLI 0.175.0 (0.177.4 on runners) | Windows 11, ChatGPT account | Five targets | Adapter Experimental |
| OpenCode 1.19.4 (1.19.6 on runners) | Windows 11, built-in free model | Five targets | Adapter Experimental |
| Antigravity CLI 1.5.30 | Windows 11, Google account | Five targets | Profile without an adapter |
| Gemini CLI 0.73.0 | — | Five targets | Profile without an adapter |

Not exercised: a signed-in agent on Linux or macOS (no account on the hosted runners, no other machine); an OpenCode provider error with the plugin able to report it; an approval through Codex's `notify` (it has none). Screens and transcripts of the real runs stayed on the qualification machine; none is published. No agent's approval policy, permission mode or sign-in was changed; no option that skips permissions was used; no API credit was spent (Codex used the maintainer's ChatGPT plan, OpenCode its free model).

## What remains before 1.0.0

1. Fix FQ-F13 (`outline-hidden` instead of `outline-none` on the five elements, with `web/e2e/keyboard.spec.ts` as the test) and FQ-F14 (move the yanked crates), in a new release candidate. Decide whether FQ-F09 is fixed (Codex leaving Experimental) or stays a documented limit.
2. Establish FQ-F06: none in 18 logged turns bounds the rate only below about one in six; run Claude Code turns with its hook log on until the failure is seen again with a log, or enough turns to state a useful bound, and document the result.
3. Run S-16 for 24 hours on the final candidate, on a machine that meets [its needs](runtime-qualification.md#s-16-continuous-stable-release-endurance).
4. Repeat on the final candidate what its changes touch; screen readers if a stable claim about them is wanted.

## Git audit

- Branch `final-qualification`, from `0f89ab2` (the record of the rc.2 publication on `main`); `main` fast-forwarded to it so that the qualification workflows could be dispatched; no merge, no rewrite, no force push.
- Every new commit: author and committer OmegaMc1331 with the account's no-reply address; no `Co-authored-by`, no tool or assistant mention; no signature added or changed.
- Changed since `v1.0.0-rc.2`: workflows, scripts, tests, the Playwright configuration and documents only (`git diff --name-only v1.0.0-rc.2..final-qualification`).
- Tags `v0.5.1`, `v1.0.0-rc.1` and `v1.0.0-rc.2`: unchanged (`git ls-remote`); their files unchanged; no release, tag or package published.

## Reproducing

- Real agents on a machine where they are signed in: `AGENT_BRIDGE_BIN=<published agent-bridge> node scripts/agent-turns.mjs --agent <claude-code|codex|opencode|antigravity> --work <empty folder> --out <file.json> [--screens <folder>]`.
- The keyboard walk-through: `AGENT_BRIDGE_E2E_KEYBOARD=1 npx playwright test e2e/keyboard.spec.ts` in `web/`, with `AGENT_BRIDGE_BIN` and `BRIDGE_FIXTURE_BIN`.
- The workflows, each with `release=v1.0.0-rc.2`: "Runtime qualification" (`qualification.yml`, `baseline` for the performance comparison), "Native agents" (`agents.yml`), "Browser engines" (`webkit.yml`: `n07`, `renderer`, `suite`, `safari`), "Upgrades of a published release" (`upgrades.yml`), "Published release" (`published.yml`).
