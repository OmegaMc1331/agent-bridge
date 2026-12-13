# Agent Bridge v1.0.0-rc.2 — Delivery report

Release: **Agent Bridge v1.0.0-rc.2 — Antigravity CLI Support**, a GitHub pre-release. v0.5.1 stays the latest stable release. The candidate is v1.0.0-rc.1 with one addition: a built-in profile for Google's Antigravity CLI (`agy`), added once to existing installations. The report of v1.0.0-rc.1 is [DELIVERY.md at its tag](https://github.com/OmegaMc1331/agent-bridge/blob/v1.0.0-rc.1/DELIVERY.md); its findings, limitations and campaigns still apply and are not repeated here.

## Executive summary

- **Added:** the `antigravity` profile starts `agy` with no arguments, no environment variables and no adapter, in the session's project folder or working tree, through the existing terminal runtime and program lookup. The CLI keeps its own sign-in with Google, workspace trust question, permission prompts, modes, settings and keys. Its state stays unknown; no semantic capability is claimed.
- **Upgrade:** a new installation gets five built-in profiles. An installation made by an earlier version gets Antigravity once, at the first start of v1.0.0-rc.2, unless a profile already has its id or runs `agy`; deleted afterwards, it stays deleted. Schema 5 is kept; no migration was added or changed.
- **Missing agent:** when the program of a built-in profile is not found, the profile and a failed session say where to get it, and New session links to its page.
- **Qualification:** AGY-01 to AGY-15 pass with a stand-in program on the five targets. Antigravity CLI 1.5.30 was launched for real on Windows 11 through the profile and the interface, all twelve native steps passed, up to its workspace trust question: by decision no key that confirms anything was typed, so its sign-in and a real exchange were not exercised. Before publication, AGY-16 passed with the real v0.5.0 and v0.5.1 releases on the five targets. CI [49023558640](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49023558640) on `05107f1`: 24 of 24 jobs passed; Runtime qualification [49020999386](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49020999386) and [49023561226](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49023561226): every job passed.
- **Published** on 2026-12-12 as the GitHub pre-release [v1.0.0-rc.2](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.2); v0.5.1 stays the latest release. Every check of the published release passed on the five targets, including the update from v1.0.0-rc.1 and the way back to v0.5.1.
- **Verdict: GO WITH DOCUMENTED LIMITATIONS.** All twenty acceptance criteria pass; Antigravity CLI is launched for real but not authenticated or used for a real exchange, on Windows only.

## Baseline

| Item | Value |
|---|---|
| Previous candidate | [Agent Bridge v1.0.0-rc.1 — Release Candidate](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.1), release commit `96005b4`, annotated tag object `e9f72b0` |
| Latest stable release | [v0.5.1](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.5.1) |
| `main` before this version | `5cdc43c` (v1.0.0-rc.1 and the commits after its publication, none of which changes the product) |
| Work branch | `release-candidate`, from `5cdc43c` |
| Qualified product code | `0c7645c`; the commits after it change tests, scripts, workflows and documentation only |
| Schema | 5, unchanged |

## Implementation

| Part | What |
|---|---|
| Preset | `crates/bridge-core/src/presets.rs`: the fifth preset `{id: "antigravity", name: "Antigravity", command: "agy", homepage: "https://antigravity.google/product/antigravity-cli"}`, after Codex, Claude Code, OpenCode and Gemini CLI, which are unchanged |
| Program lookup | The existing resolver: `agy.exe` on Windows, `agy` elsewhere, found on the `PATH` Agent Bridge starts with (or the profile's own); a full path in a custom profile works as before; a bare name is never taken from the project folder, so a repository cannot put its own `agy` in place of the real one |
| Missing program | `launch::describe_error`: for a built-in profile whose program is not found, `` `agy` was not found in PATH; install Antigravity from https://antigravity.google/product/antigravity-cli ``, in the profile's availability and in a session that fails to start; New session shows the same with a link |
| Introduction | `Database::seed_profiles(marker, profiles)` and the markers `profiles_seeded` (the first four) and `antigravity_profile_seeded`, at each daemon start, one transaction per group ([qualification](docs/v1.0.0-rc.2-qualification.md#how-an-existing-installation-gets-the-profile)) |
| Interface | No new component: the agent picker, Settings and the welcome text read the presets from the API; Settings now says "Built-in agents not in your list" |

## Qualification

The details, with every scenario and its evidence, are in the [v1.0.0-rc.2 qualification](docs/v1.0.0-rc.2-qualification.md).

| Level | Status |
|---|---|
| Profile implemented | Yes |
| Synthetic launch tested | Yes, on the five targets |
| Real CLI launched | Yes: Antigravity CLI 1.5.30 on Windows 11 x64 |
| Agent authenticated | Not checked |
| Real interaction qualified | No |

| Run | Commit | Result |
|---|---|---|
| CI [49020996599](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49020996599) | `68825d3` | Rust failed on three systems: Clippy refused `unwrap()` in two new test helpers. Corrected in `0086248`, not run again to pass |
| Runtime qualification [49020999386](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49020999386) | `68825d3` | Runtime scenarios and Git operations, with the AGY tests, on the five targets: 11 of 11 jobs passed |
| CI [49022548569](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49022548569) | `0086248` | Every job that finished passed (Rust on three systems among them); cancelled by the next run before the end-to-end and installer jobs ended |
| Runtime qualification [49023561226](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49023561226) | `05107f1` | Git operations with the AGY and program resolution tests on the five targets: 6 of 6 passed |
| CI [49023558640](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49023558640) | `05107f1` | 24 of 24 passed: Rust, Clippy, MSRV, audit, web, end-to-end on three systems, SDKs and API contract, terminal fidelity, release binaries and installers on five targets |
| CI [49027064596](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49027064596) | `aba9b36` on `main` | The release commit: 24 of 24 passed, before the tag was pushed |
| Release [49030250696](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49030250696) | tag `v1.0.0-rc.2` | 26 of 26 passed: builds, installers, publication, checks of the published release |
| Published release [49033596081](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49033596081) | `main`, against the release | From v1.0.0-rc.1, on the five targets: 5 of 5 passed |

| Scenarios | Result |
|---|---|
| AGY-01 to AGY-15 | PASS on the five targets with the stand-in program; AGY-09 to AGY-15 also with the real CLI on Windows |
| AGY-16 | PASS before publication (v0.5.0 and v0.5.1 to the candidate) and after it (v0.5.1 to v1.0.0-rc.1 to v1.0.0-rc.2 and back), on the five targets |
| Native steps 1 to 12 | PASS on Windows 11 with Antigravity CLI 1.5.30, without answering its trust question |
| AC-01 to AC-20 | PASS, 20 of 20: AC-01 to AC-13, AC-16 and AC-20 before publication; AC-14, AC-15 and AC-17 to AC-19 on the published release ([qualification](docs/v1.0.0-rc.2-qualification.md#acceptance-criteria)) |

The capture of the agent picker with Antigravity, taken from the interface during the native run, is [docs/images/new-session-antigravity.png](docs/images/new-session-antigravity.png).

## Git audit

| Item | Value |
|---|---|
| Identity | `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>`, the identity configured in the repository; it was not changed |
| New commits | From `5cdc43c`: 12 up to the release commit `aba9b36`, then the commit that records the publication. Every one authored and committed by that identity, none signed, as in earlier versions |
| AI co-authors | None: no `Co-authored-by` or other trailer, and no message mentions a generator or an assistant (`git log --format=%B 5cdc43c..`) |
| History | `5cdc43c` is an ancestor of the work; `main` moved only by fast-forward (`5cdc43c` to `aba9b36`, then the record after publication); no merge, no rewrite, no force push |
| Tags | `v1.0.0-rc.2` added (annotated, object `7cfd537`, on `aba9b36`, by the configured identity, not signed, like the earlier tags). `v1.0.0-rc.1` (object `e9f72b0` on `96005b4`) and every earlier tag unchanged; no tag moved or deleted |
| Branches | Only `release-candidate` and `main` pushed; the other branches not touched |

## Release

| Item | Value |
|---|---|
| Release | [Agent Bridge v1.0.0-rc.2 — Antigravity CLI Support](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.2), published 2026-12-12 22:16 UTC by the release workflow |
| Kind | Pre-release, not a draft; never marked latest; `releases/latest` is still v0.5.1, checked by the workflow and again afterwards |
| Release commit | `aba9b36` on `main`, fast-forward from `5cdc43c`; its product code is that of `0c7645c` |
| Notes | The `## [1.0.0-rc.2] - 2026-12-12` section of `CHANGELOG.md`, then the checksums and how to verify them |
| SDKs | Attached to the release only; nothing was published to crates.io or npm |
| v1.0.0-rc.1 | Its tag, release and seven files unchanged: same sizes and SHA-256 as recorded at its publication |

| File | Bytes | SHA-256 |
|---|---|---|
| `agent-bridge-v1.0.0-rc.2-x86_64-pc-windows-msvc.zip` | 5,824,822 | `ce4cb5289d042df0e5a11573277433055e56aadcc224d8bd17c1bfe9e9a53286` |
| `agent-bridge-v1.0.0-rc.2-x86_64-unknown-linux-gnu.tar.gz` | 5,739,313 | `bb131ce49b3d26fb5fcd784f24fbac74a6a0e509272c1d88f0b248cdec20ae0a` |
| `agent-bridge-v1.0.0-rc.2-aarch64-unknown-linux-gnu.tar.gz` | 5,449,179 | `46ba7e0bd17954044c8e0e5fc0ad9ab2300f41f41d0ca1febabb17c1e247586f` |
| `agent-bridge-v1.0.0-rc.2-aarch64-apple-darwin.tar.gz` | 5,244,069 | `833000041613f322e8756a64de431833be8f85257af32e79ed5cc1e62d895c0a` |
| `agent-bridge-v1.0.0-rc.2-x86_64-apple-darwin.tar.gz` | 5,608,061 | `187cb6b1040c7f692c77c84457b7aaf3efd94b474dc20008b31831ccfbb0bb58` |
| `agent-bridge-sdk-1.0.0-rc.2.crate` | 23,528 | `a9e21cdd28ed2ed41ba2acf603b31861c66dd8f6006987b04f2e70caf3857489` |
| `agent-bridge-sdk-1.0.0-rc.2.tgz` | 11,441 | `227000459cd2b0c64eee47734dd162fad32889524e375da8d58690b400d79547` |

**After publication** ([qualification](docs/v1.0.0-rc.2-qualification.md#after-publication)):

- checksums and GitHub's digests of the eight files, and their build attestations (made by `release.yml` at `refs/tags/v1.0.0-rc.2`), checked by the release run and again locally in an empty folder: OK;
- each published binary reports `agent-bridge 1.0.0-rc.2`, upgrades an older database, answers the integration API 1.0 and 1.1, and works with an adapter, on the five targets; the published SDK packages work against it;
- the public installers on the five targets: the documented command installs v0.5.1 and leaves the candidate alone; the candidate installs by name; v0.5.1 comes back with `--allow-downgrade` on the same data;
- from v1.0.0-rc.1 (Published release run, `previous: v1.0.0-rc.1`): v0.5.1, then v1.0.0-rc.1, then v1.0.0-rc.2, each installed by version; Antigravity is present after the update and still present once back on v0.5.1, on the five targets.

## Known limitations

- **Antigravity CLI** was run for real on Windows 11 only, version 1.5.30, up to its workspace trust question; its sign-in, a real exchange with the model and its permission prompts were not exercised through Agent Bridge. On Linux and macOS only the stand-in program ran.
- **No adapter for Antigravity:** its state is unknown; a turn, a question or an approval is not reported.
- **Not run again for this candidate:** S-14, S-15, the liveness scenarios and the suite in browsers, the performance comparison and the SDK matrix of v1.0.0-rc.1. The changes do not touch what they measure; their results are those of v1.0.0-rc.1.
- **Continuous 24-hour run:** still to be done, in the next phase, on the final candidate.
- The [known limitations of v1.0.0-rc.1](https://github.com/OmegaMc1331/agent-bridge/blob/v1.0.0-rc.1/DELIVERY.md#known-limitations) remain.

## Release candidate verdict

**GO WITH DOCUMENTED LIMITATIONS.**

- All twenty acceptance criteria pass, each with its evidence in the [qualification](docs/v1.0.0-rc.2-qualification.md#acceptance-criteria): AC-01 to AC-13, AC-16 and AC-20 before publication, AC-14, AC-15 and AC-17 to AC-19 on the published release.
- AGY-01 to AGY-16 pass: with a stand-in program on the five targets, with the real releases for the installation paths, and AGY-09 to AGY-15 also with the real Antigravity CLI on Windows.
- The only failure met, Clippy on two test helpers in CI, was fixed in the code and not hidden by running again.
- What is not proven is written where users read it: Antigravity CLI was not authenticated or used for a real exchange through Agent Bridge, was run for real on Windows only, and has no adapter; the long campaigns of v1.0.0-rc.1 were not repeated.

## Stable release readiness

**ADDITIONAL QUALIFICATION REQUIRED**, as for v1.0.0-rc.1: the continuous 24-hour run and real agents on Linux and macOS remain, now for Antigravity CLI too, with a real exchange where one is authorised. They belong to the final qualification, on the final candidate.

## Final qualification (2026-12-13)

The published v1.0.0-rc.2 was qualified for a 1.0.0 stable release on the branch `final-qualification`, without changing the product or publishing anything: report in [docs/FINAL_QUALIFICATION.md](docs/FINAL_QUALIFICATION.md), evidence in [docs/final-qualification/](docs/final-qualification/).

- **Real agents, signed in, on Windows 11:** Claude Code 2.1.346, Codex CLI 0.175.0, OpenCode 1.19.4 and Antigravity CLI 1.5.30, each driven through Agent Bridge in a synthetic repository and a working tree it created, with real prompts, interruptions, closed and reopened terminals, new runs and the adapters turned off. Codex reports a failed turn as completed (FQ-F09) and stays Experimental; OpenCode never reports a success from its idle event and stays Experimental; Antigravity passed its 17 steps; Claude Code lost one end of turn in 19 turns that used tools (FQ-F06, cause unknown).
- **Agents on the five targets** without an account: all five start, draw, take keys, survive a closed browser and stop cleanly.
- **Published files:** checksums and build attestations of the seven files verified; upgrades from v0.4.0, v0.5.0, v0.5.1 and v1.0.0-rc.1 and the way back pass on the five targets; the public installers still install v0.5.1 by default.
- **Contracts:** every public contract classified; SDKs from v0.5.0 to v1.0.0-rc.2 work against daemons from v0.5.1 to v1.0.0-rc.2 as documented.
- **Browsers:** in WebKit on macOS, a terminal view moved to another group while a full-screen program draws showed an earlier screen in 12 of 129 moves on Apple silicon and 42 of 129 on Intel, though it had received all the output (FQ-F16, N-07 of rc.1); never on Linux, in WebKit, Chromium or Firefox. N-12 was not seen again; terminals whose WebGL context is lost keep drawing. Safari 27.2 passed its check on both macOS runners.
- **Endurance:** S-14 passed on the five targets; S-15, with four daemon restarts, on four, and on macOS Intel failed one check in its first run (3 Git processes counted after the idle period, FQ-F17, cause not known) and passed every check in a second; no event or echo lost anywhere.
- **Performance:** against v0.5.1 on the five targets and v1.0.0-rc.1 on three, no change both above 10 % and steady.
- **Accessibility:** keyboard-only workflows pass; the focus of a terminal's tab is not visible (FQ-F13); screen readers not tested.
- **Security:** no vulnerability and no yanked crate in the Rust or npm dependencies (a first report of yanked crates, FQ-F14, concerned the audit tool's own lock file and was withdrawn).
- **Not done:** the continuous 24-hour run (no machine in this phase, by decision); signed-in agents on Linux and macOS.

**Stable release readiness: ADDITIONAL FIXES REQUIRED.** A final candidate fixing FQ-F16 (or no longer listing WebKit on macOS as tested) and FQ-F13, then on it the 24-hour run, an explanation or a bound for FQ-F06 and what the fixes touch; the 45 criteria are in [RELEASE-READINESS.md](docs/final-qualification/RELEASE-READINESS.md). v1.0.0 and v1.0.0-rc.3 were not published.
