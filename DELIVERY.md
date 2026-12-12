# Agent Bridge v1.0.0-rc.2 — Delivery report

Release: **Agent Bridge v1.0.0-rc.2 — Antigravity CLI Support**, a GitHub pre-release. v0.5.1 stays the latest stable release. The candidate is v1.0.0-rc.1 with one addition: a built-in profile for Google's Antigravity CLI (`agy`), added once to existing installations. The report of v1.0.0-rc.1 is [DELIVERY.md at its tag](https://github.com/OmegaMc1331/agent-bridge/blob/v1.0.0-rc.1/DELIVERY.md); its findings, limitations and campaigns still apply and are not repeated here.

## Executive summary

- **Added:** the `antigravity` profile starts `agy` with no arguments, no environment variables and no adapter, in the session's project folder or working tree, through the existing terminal runtime and program lookup. The CLI keeps its own sign-in with Google, workspace trust question, permission prompts, modes, settings and keys. Its state stays unknown; no semantic capability is claimed.
- **Upgrade:** a new installation gets five built-in profiles. An installation made by an earlier version gets Antigravity once, at the first start of v1.0.0-rc.2, unless a profile already has its id or runs `agy`; deleted afterwards, it stays deleted. Schema 5 is kept; no migration was added or changed.
- **Missing agent:** when the program of a built-in profile is not found, the profile and a failed session say where to get it, and New session links to its page.
- **Qualification:** AGY-01 to AGY-15 pass with a stand-in program on the five targets. Antigravity CLI 1.5.30 was launched for real on Windows 11 through the profile and the interface, all twelve native steps passed, up to its workspace trust question: by decision no key that confirms anything was typed, so its sign-in and a real exchange were not exercised. Before publication, AGY-16 passed with the real v0.5.0 and v0.5.1 releases on the five targets. CI [49023558640](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49023558640) on `05107f1`: 24 of 24 jobs passed; Runtime qualification [49020999386](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49020999386) and [49023561226](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49023561226): every job passed.
- **Verdict:** given after publication, once the published release is checked.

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

| Scenarios | Result |
|---|---|
| AGY-01 to AGY-15 | PASS on the five targets with the stand-in program; AGY-09 to AGY-15 also with the real CLI on Windows |
| AGY-16 | PASS before publication; checked again after publication |
| Native steps 1 to 12 | PASS on Windows 11 with Antigravity CLI 1.5.30, without answering its trust question |
| AC-01 to AC-20 | PASS before publication: AC-01 to AC-13, AC-16 and AC-20; AC-14, AC-15 and AC-17 to AC-19 depend on the published release |

The capture of the agent picker with Antigravity, taken from the interface during the native run, is [docs/images/new-session-antigravity.png](docs/images/new-session-antigravity.png).

## Git audit

| Item | Value |
|---|---|
| Identity | `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>`, the identity configured in the repository; it was not changed |
| New commits | From `5cdc43c`: every one authored and committed by that identity, none signed, as in earlier versions |
| AI co-authors | None: no `Co-authored-by` or other trailer, and no message mentions a generator or an assistant (`git log --format=%B 5cdc43c..`) |
| History | `5cdc43c` is an ancestor of the work; no merge, no rewrite, no force push |
| Tags | v1.0.0-rc.1 and every earlier tag unchanged |
| Branches | Only `release-candidate` and `main` pushed; the other branches not touched |

## Release

Recorded after publication.

## Known limitations

- **Antigravity CLI** was run for real on Windows 11 only, version 1.5.30, up to its workspace trust question; its sign-in, a real exchange with the model and its permission prompts were not exercised through Agent Bridge. On Linux and macOS only the stand-in program ran.
- **No adapter for Antigravity:** its state is unknown; a turn, a question or an approval is not reported.
- **Not run again for this candidate:** S-14, S-15, the liveness scenarios and the suite in browsers, the performance comparison and the SDK matrix of v1.0.0-rc.1. The changes do not touch what they measure; their results are those of v1.0.0-rc.1.
- **Continuous 24-hour run:** still to be done, in the next phase, on the final candidate.
- The [known limitations of v1.0.0-rc.1](https://github.com/OmegaMc1331/agent-bridge/blob/v1.0.0-rc.1/DELIVERY.md#known-limitations) remain.

## Release candidate verdict

Given after publication.
