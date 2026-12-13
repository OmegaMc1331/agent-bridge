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

**ADDITIONAL FIXES REQUIRED.**

v1.0.0-rc.2 should not become 1.0.0 as it is. Two defects need a product change, so a new release candidate (which this phase may not publish), and that candidate then needs the qualification this phase could not make.

**To fix:**

- **FQ-F16 (High): a terminal view can stay behind in WebKit on macOS.** After a tab is moved to another group while a full-screen program draws, its view shows the screen as it was a moment earlier: 12 of 129 moves on the macOS Apple silicon runner, 42 of 129 on the Intel one, the same screen each time; none in 500 moves on Linux (WebKit, Chromium, Firefox). The daemon is right, and in the six failures measured for it the view had received every byte of the output: the fault is in the browser's terminal after the move. WebKit on macOS is listed as tested, so FQ-AC20 and FQ-AC41 fail. Either the final candidate fixes it, or WebKit and Safari on macOS stop being listed as tested and the limit is stated. The published documentation now states it ([platform-support.md](platform-support.md#browsers)).
- **FQ-F13 (Medium, accessibility): no visible keyboard focus** on a terminal's tab and on four other controls (`outline-none` without a replacement). It stops no workflow; it is small to fix (`web/e2e/keyboard.spec.ts` is the test).

**To decide:** whether Codex reporting a failed turn as completed (FQ-F09) is fixed or stays a documented limit of an Experimental adapter.

**To qualify on the final candidate:**

- **The continuous 24-hour run (FQ-AC06, critical): BLOCKED.** By the maintainer's decision there was no machine for it in this phase; the hosted runners stop a job after six hours. S-16 is defined, with its command, load, pass criteria and the machine it needs ([runtime-qualification.md](runtime-qualification.md#s-16-continuous-stable-release-endurance)).
- **The stable Claude Code adapter lost one end of turn** in 19 turns that used tools (FQ-F06): Claude Code reported Agent Bridge's `Stop` hook as failed, and no `turn_completed` arrived. The 18 others, all with Claude Code's hook log on, delivered it. None in 18 bounds the rate only below about one in six; the cause is not known.
- **S-15 on macOS Intel** counted 3 Git processes at the one sample after its idle period (FQ-F17), where the four other targets and every S-14 counted none. Run again on the same binary it passed every check and counted none ([49103364952](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49103364952)); the cause of the first count is not known, and the harness now records the Git programs if it happens again.
- N-07 in WebKit on both Macs, at least 100 moves each, to show the fix; what else the fixes touch.

**What holds.** Real agents signed in on Windows did what their documentation says, with the exceptions recorded. The five agents start and are supervised on the five targets. S-14 passed on the five targets, and S-15 on four at its first run and on macOS Intel at its second, with no event or echo lost. Upgrades from four releases, and the way back, pass on the five targets. The published files' checksums and build attestations verify, with no vulnerability and no yanked crate. The SDKs work across releases in both directions, and OpenAPI matches the daemon. No performance change against v0.5.1 is both above the threshold and steady. Safari 27.2 passed its check on both Macs, and N-12 was not seen again.

## Acceptance criteria

The 45 criteria are in [RELEASE-READINESS.md](final-qualification/RELEASE-READINESS.md), worded as given, each with its status and evidence. A criterion without proof is not a PASS.

| Status | Count | Criteria |
|---|---|---|
| PASS | 37 | FQ-AC01 to FQ-AC05, FQ-AC07, FQ-AC08, FQ-AC10 to FQ-AC13, FQ-AC15 to FQ-AC18, FQ-AC21 to FQ-AC24, FQ-AC26 to FQ-AC29, FQ-AC31 to FQ-AC40, FQ-AC42 to FQ-AC45 |
| PARTIAL | 4 | FQ-AC09 (terminal correctness: WebKit on macOS, FQ-F16), FQ-AC14 (Claude Code: FQ-F06), FQ-AC19 (Codex and OpenCode states shown: FQ-F09, FQ-F10), FQ-AC30 (S-15 on macOS Intel failed one check once: FQ-F17) |
| FAIL | 2 | FQ-AC20 (N-07), FQ-AC41 (no release-blocking defect: FQ-F16, FQ-F13) |
| BLOCKED | 1 | FQ-AC06 (24 hours) |
| NOT TESTED | 1 | FQ-AC25 (screen readers; not critical) |

## What was qualified

| Item | Result | Where |
|---|---|---|
| FQ-Q01 Memory pressure, endurance | The earlier local failures came from the launching session on a laptop low on memory, not from the product (FQ-F03); the harness is now bounded and records its own memory. S-14 passed on the five targets (two hours on three, 30 minutes on two); S-15 (four restarts) on four; on macOS Intel one check failed in the first run and every check passed in a second (FQ-F17). **S-16 (24 h): BLOCKED** | [RESULTS.md](final-qualification/RESULTS.md#fq-q01-memory-pressure-and-continuous-endurance) |
| FQ-Q02 Codex CLI, signed in | Real turns with Codex 0.175.0 on Windows: the 16 steps pass; a turn that fails is reported as completed (FQ-F09); no turn start, approval or failure notice exists through `notify`. **Stays Experimental** | [RESULTS.md](final-qualification/RESULTS.md#fq-q02-codex-cli-authenticated) |
| FQ-Q03 OpenCode, signed in | Real turns with OpenCode 1.19.4 and its free model: turn start, idle as `unknown` (never a success), approval asked and answered, interruption (shown as failed, FQ-F10), end, new run; packages documented. **Stays Experimental** | [RESULTS.md](final-qualification/RESULTS.md#fq-q03-opencode-authenticated) |
| FQ-Q04 Antigravity CLI, signed in | Antigravity 1.5.30 from its native profile and Google sign-in: the 17 steps pass, including a real answer, a second instance in another working tree and the native configuration kept | [RESULTS.md](final-qualification/RESULTS.md#fq-q04-antigravity-cli-authenticated) |
| Claude Code regression | Claude Code 2.1.346: every step right in a complete run; one lost end of turn in 19 turns with tools (FQ-F06); an interrupted turn stays "turn running" (FQ-F08, documented) | [RESULTS.md](final-qualification/RESULTS.md#claude-code-regression-fq-ac14) |
| FQ-Q05 Agents × systems | Codex, Claude Code, OpenCode, Gemini CLI and Antigravity started by their profiles on the five targets, without an account: all pass | [RESULTS.md](final-qualification/RESULTS.md#fq-q05-native-agents-across-systems) |
| FQ-Q06 WebKit N-07, N-12 | N-07 reproduced in WebKit on both Macs, never on Linux; the view received all the output (FQ-F16). N-12 not seen in the renderer test (20 WebGL losses, 20 terminals) nor in five suites in WebKit on Apple silicon; every terminal kept drawing with the DOM; WebKit's console messages about contexts it takes back (FQ-F18) | [RESULTS.md](final-qualification/RESULTS.md#fq-q06-webkit-n-07-and-n-12) |
| FQ-Q07 Safari | Safari 27.2 on both macOS runners: sign-in, live terminal, typing, resize at the program, page reopened, second session, no page error | [RESULTS.md](final-qualification/RESULTS.md#fq-q07-native-safari) |
| FQ-Q08 Accessibility | Keyboard-only workflows pass in Chromium and Firefox; the focus of a terminal's tab is invisible (FQ-F13); axe passes in the suite in every engine; **screen readers NOT TESTED** | [RESULTS.md](final-qualification/RESULTS.md#fq-q08-accessibility) |
| FQ-Q09 Public contracts | Every contract classified; the adapter protocol is stable 1.0; OpenAPI agrees with the daemon; SDKs 0.5.0 to rc.2 against daemons 0.5.1 to rc.2, Rust and TypeScript, on three systems: as expected | [PUBLIC-CONTRACT-FREEZE.md](final-qualification/PUBLIC-CONTRACT-FREEZE.md) |
| FQ-Q10 Regression, security | CI on the release commit: 25 of 25; the Runtime qualification on the published binaries: 57 of 63 jobs, each of the six failures recorded as a finding (FQ-F01, F16, F17, F18); `cargo audit` and `npm audit` find nothing, no yanked crate (FQ-F14 withdrawn) | [RESULTS.md](final-qualification/RESULTS.md#fq-q10-regression-and-security) |
| FQ-Q11 Published artifacts | Seven files and `SHA256SUMS` verified, with their build attestations; upgrades from v0.4.0, v0.5.0, v0.5.1, v1.0.0-rc.1 and back: 20 of 20; the public installers still install v0.5.1 by default | [RESULTS.md](final-qualification/RESULTS.md#fq-q11-published-artifacts) |
| Performance | Against v0.5.1 on the five targets and against v1.0.0-rc.1 on three: no change both above 10 % and steady; the integration API's changes looked at, all small (one median, rc.1 against rc.2 on Linux ARM64, outside its pairs' spread: 1.09 → 1.62 ms) | [RESULTS.md](final-qualification/RESULTS.md#performance) |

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

1. In a new release candidate: fix FQ-F16, or take WebKit and Safari on macOS out of the tested browsers; fix FQ-F13. Decide FQ-F09 (fix, or Codex stays Experimental with the limit documented). FQ-F18 (WebKit's WebGL messages) and FQ-F20 (an empty search count seen once) are small and can wait.
2. Establish FQ-F06: run Claude Code turns with its hook log on until the failure is seen again with a log, or enough turns to state a useful bound, and document the result.
3. Run S-16 for 24 hours on the final candidate, on a machine that meets [its needs](runtime-qualification.md#s-16-continuous-stable-release-endurance). Run S-15 on macOS Intel there too, with the Git diagnostics now in the harness (FQ-F17).
4. Repeat on the final candidate what its changes touch: N-07 at least 100 times in WebKit on each Mac, the keyboard walk-through, the suite in every engine; screen readers if a stable claim about them is wanted.

## Git audit

- Branch `final-qualification`, from `0f89ab2` (the record of the rc.2 publication on `main`); `main` fast-forwarded to it so that the qualification workflows could be dispatched; no merge, no rewrite, no force push.
- Every new commit: author and committer OmegaMc1331 with the account's no-reply address; no `Co-authored-by`, no tool or assistant mention; no signature added or changed.
- Changed since `v1.0.0-rc.2`: workflows, scripts, tests, the Playwright configuration and documents only (`git diff --name-only v1.0.0-rc.2..final-qualification`).
- Tags `v0.5.1`, `v1.0.0-rc.1` and `v1.0.0-rc.2`: unchanged (`git ls-remote`); their files unchanged; no release, tag or package published.

## Reproducing

- Real agents on a machine where they are signed in: `AGENT_BRIDGE_BIN=<published agent-bridge> node scripts/agent-turns.mjs --agent <claude-code|codex|opencode|antigravity> --work <empty folder> --out <file.json> [--screens <folder>]`.
- The keyboard walk-through: `AGENT_BRIDGE_E2E_KEYBOARD=1 npx playwright test e2e/keyboard.spec.ts` in `web/`, with `AGENT_BRIDGE_BIN` and `BRIDGE_FIXTURE_BIN`.
- The workflows, each with `release=v1.0.0-rc.2`: "Runtime qualification" (`qualification.yml`, `baseline` for the performance comparison, `extended_targets` to choose S-15's targets), "Native agents" (`agents.yml`), "Browser engines" (`webkit.yml`: `n07` on the Macs, `n07x` on Linux, `renderer`, `suite`, `safari`), "Upgrades of a published release" (`upgrades.yml`), "Published release" (`published.yml`).
