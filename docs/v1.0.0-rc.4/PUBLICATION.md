# v1.0.0-rc.4: publication

The maintainer approved the publication of v1.0.0-rc.4 as a GitHub pre-release, provided the gates below were passed first. This page records those checks, the merge, the publication, and the checks run on the published files. It does not change the [qualification](../v1.0.0-rc.4-qualification.md) recorded before; it adds to it.

## Before publication

### The candidate

- **Branch and head.** `release/v1.0.0-rc.4`, head `b7991be` when the publication was approved. The checks below added `96447a1`, a scenario of the revocation campaign, then the commit that documents the release: the release notes, the README and this record. Neither changes product code.
- **The product code is the one qualified.** Between `d38b3e4` and the release commit, the only files changed outside the documentation are tests, workflows and campaign scripts:
  - `crates/bridge-storage/src/retry.rs`: inside `mod tests` only;
  - `crates/bridge-daemon/tests/daemon/supervision.rs`;
  - `scripts/revocation.mjs`, `tests/installers/upgrade.test.mjs`;
  - `.github/workflows/qualification.yml`, `.github/workflows/upgrades.yml`.

  `git diff d38b3e4 <release commit> -- crates web/src api sdk Cargo.toml Cargo.lock install.sh install.ps1 uninstall.sh uninstall.ps1` shows only the two test files.
- **Clean checkout.** `git status` was empty before each commit, and the branch was pushed without force.
- **CI.** The last complete CI before the merge was run [50482897504](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50482897504) on `7bc082a`: 24 of 24. CI on the release commit is recorded after publication.
- **Evidence.** The raw results are committed under [evidence](evidence) (`579344a`, and the recovery results with this record). Every result names version 1.0.0-rc.4 and a commit whose product code is that of `d38b3e4`. The revocation results also carry their binary's SHA-256. The campaign of `bdf944e`, before RC4-F02 was fixed, is kept apart and not counted.

### FQ2-F02, clarified

The maintainer asked for targeted tests of five points. Each is covered, on Linux, Windows and macOS, by the `recovery` scenario added to the revocation campaign. Its results are in [REGRESSION-RESULTS.md](REGRESSION-RESULTS.md#before-publication-what-an-answer-promises).

| Point asked | Test | Result |
|---|---|---|
| A revocation answered `200`, then abrupt termination and restart | `recovery`, "200, then killed": the write lock held so that only the pending file can record it, `SIGKILL` as soon as the answer arrives | 75 of 75 held after the restart, and recorded in the database |
| `503` when neither SQLite nor the pending file can persist it | `recovery`, "503": the pending file replaced by a folder, the database refusing the write with a trigger; `rc4_a_revocation_that_cannot_be_saved_says_so_and_can_be_repeated` | 75 of 75 answered `503 revocation_not_saved`, saying the token would be accepted again after a restart; none answered `200` |
| Recovery after both failed at once | `recovery`: then killed, or storage repaired and the daemon stopped; then the revocation made again and the daemon killed | Refused while the daemon ran. After the restart, accepted and not recorded, as the answer said: 75 of 75. Made again: `200`, held across a kill, 75 of 75 |
| Authentication and authorization after restart | `recovery`: a token never revoked checked inside its scope (`GET /projects`) and outside it (`GET /sessions`) while running and after every restart | `200` inside and `403 insufficient_scope` outside, in every check; revoked tokens `401 token_revoked` |
| Consistency of behaviour, answers and guarantees | The checks `durableAnsweredAndHeld`, `unsavedSaidSo`, `unsavedRefusedWhileRunning`, `unsavedAsAnswered`, `madeAgainAndHeld`, `databaseAgrees`, `othersUnaffected` | All passed on the three systems and locally |

**What the tests showed that the guarantees did not say.** After a `503`, the token is listed as `revoked` while the daemon runs, because it is refused. The listing does not show that the revocation was not saved; the `503` answer does, and the web interface shows its message. Nothing saves it later, even once storage works. [R5](SECURITY-INVARIANTS.md#r5-a-revocation-that-cannot-be-saved-says-so) now says both. This does not contradict an invariant: no durability is claimed after a failed persistence, and no revocation answered as done was lost.

**Gate: passed.** No observed behaviour violates the approved invariants.

### The two stable performance deviations against v0.5.1

The criterion is unchanged: FQ-AC40, "Performance differences are investigated and accurately documented", with the comparison's own rule (`scripts/compare-measurements.mjs`, threshold 10 %; flagged when the median is worse by more than 10 %, stable when both builds vary by at most 10 % across their five runs).

The findings of run [50485835350](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50485835350) are kept as they were:

- Linux x64, create, stop and delete, p50: 11.68 → 13.23 ms (+13.3 %), flagged and stable.
- macOS Apple silicon, the same with Git activity, p95: 33.86 → 38.93 ms (+15 %), flagged and stable.

Investigated in three ways:

1. **Against rc.3** (run [50506586046](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50506586046)): no row flagged as stable on any target. Create, stop and delete on Linux x64 is 4.9 % faster than rc.3.
2. **The same comparison against v0.5.1, run again** before publication (run [50572126398](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50572126398), the same candidate code):

   | Target | Stable rows | Flagged and stable | Create, stop and delete p50 / p95 |
   |---|---|---|---|
   | Linux x64 | 46 of 63 | 2: full snapshot p50, 0.72 → 0.89 ms (+23.6 %) alone and 0.71 → 0.79 ms (+11.3 %) with Git | 8.88 → 9.12 ms (+2.7 %) / +88.7 %, unstable |
   | Linux Arm | 52 of 63 | 0 | -4.2 % / -14.8 % |
   | Windows | 44 of 63 | 0 | -0.1 % / +0.6 % |
   | macOS Apple silicon | 21 of 63 | 0 | +15.8 %, unstable / -3.6 %; with Git p95 33.68 → 34.68 ms (+3 %) |
   | macOS Intel | 40 of 63 | 0 | — |

   Neither deviation of the first run was flagged again. The Linux x64 runner of the second run was faster for both builds: 8.88 ms for v0.5.1 against 11.68 ms in the first run.
3. **The rows flagged the second time.** The full snapshot on Linux x64 was slower than v0.5.1 in both runs: +30.5 % and +21.8 % in the first, too spread to count as stable, and +23.6 % and +11.3 % in the second, stable. That is 0.1 to 0.25 ms on a measure under 1.1 ms. Against rc.3 it is +2 %, -12.1 % and -7.9 %, so it is not this candidate's doing. No comparison of one release with the next flagged it: neither v0.5.1 against rc.2 in the final qualification, nor rc.2 against rc.3. Smaller changes at each step may add up; which ones was not established.

**Effect on the criterion.** FQ-AC40 asks that differences be investigated and accurately documented, and that is what was done. It stays PASS, on that ground and no other. The earlier phases could add that no change was both flagged and stable against v0.5.1. This candidate cannot: each of its two runs against v0.5.1 had two such rows, though not the same ones. None of them is attributable to this candidate, and only the full snapshot on Linux x64 was slower in both runs. The criterion is not waived or changed, and these findings are recorded in [REGRESSION-RESULTS.md](REGRESSION-RESULTS.md#performance) and the [release readiness](RELEASE-READINESS.md).

**Gate: passed.**

## Merge

- **`main` fast-forwarded** from `2eb7ba0` to `3253165` on 2026-12-20, without force: `2eb7ba0` is an ancestor of the candidate, `main` had no commit the candidate lacked, and none was lost. The candidate branch points to the same commit.
- **The merge changed no code:** a fast-forward creates no commit, so the release commit is the candidate as checked above.
- **CI on the release commit:** run [50576436277](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50576436277) on `3253165`, 24 of 24 jobs passed. They are the formatting and Clippy checks, the Rust tests on Linux, macOS and Windows, the minimum Rust version and the dependency audit. They also cover the web interface, terminal fidelity, the SDKs and API contract on three systems, the end-to-end suite on three systems, the release binary on the five targets and the installers on the five targets.

## Publication

| | |
|---|---|
| Release commit | `325316533f2c46abe23d0e49c51745cb4ef851cc` |
| Tag | `v1.0.0-rc.4`, annotated, object `1d5bd6325086788b9b1620e984ba14c5b6238a8d`, tagger OmegaMc1331, not signed (as the earlier tags) |
| Release | [v1.0.0-rc.4 — Security & Reliability Hardening](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.4), published 2026-12-20 05:01 UTC |
| Kind | Pre-release, not a draft. The latest release is still v0.5.1 |
| Workflow | Release [50580794801](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50580794801), started by the tag |
| Notes | The `1.0.0-rc.4` section of [CHANGELOG.md](../../CHANGELOG.md), with the checksums |
| Registries | None: no crates.io or npm publication. The SDK packages are release files, as before |

The earlier tags and releases are unchanged: v1.0.0-rc.1 `e9f72b0` on `96005b4`, v1.0.0-rc.2 `7cfd537` on `aba9b36`, v1.0.0-rc.3 `75dcb33` on `1f43133`.

**Published files and their SHA-256** (`SHA256SUMS` of the release, checked again after download):

| File | SHA-256 | Binary inside (SHA-256) |
|---|---|---|
| `agent-bridge-v1.0.0-rc.4-x86_64-unknown-linux-gnu.tar.gz` | `c7d2d5e4e2b3095860727ea69b894de014f4d90e5b670015847dace131500d90` | `934c9d9fe3a09fa0ef0273d13945de3434aea1cc27a13e56ce0f0cef58775c8a` |
| `agent-bridge-v1.0.0-rc.4-aarch64-unknown-linux-gnu.tar.gz` | `654f520b55d1a80cfccf70f83d547460ec71179f0321a8a4b9b1246da2390531` | `777c410e736bcb327681bf6b588de22473d4e27fc0af3d65076255f0ec02cd64` |
| `agent-bridge-v1.0.0-rc.4-x86_64-pc-windows-msvc.zip` | `d15b6d6ea1dd81963ba163df79e78113e71e19cdec2d6b9bfccc5a81dc84437f` | `348e4f76045ee61a2c0902c69f98e063d0211029d508bb42afafeb5664d3afe9` |
| `agent-bridge-v1.0.0-rc.4-aarch64-apple-darwin.tar.gz` | `d4ae0126a4424a22f23e2ff6f32eefa46ab31b9b441cc25b5a94c7072cb8693c` | `6e42672d2afe3f27a60f340ee6a5c034d78884a02c4980a0135f0421f6905212` |
| `agent-bridge-v1.0.0-rc.4-x86_64-apple-darwin.tar.gz` | `bcc4fe79ce3b4612a771b3a1d18bb4054f8b0cfab25322d578dc02756550db0e` | `73eceb1914160c95b5aeaeab83d779d27cbea17202e3af363016d86bc305b280` |
| `agent-bridge-sdk-1.0.0-rc.4.crate` | `7fa810a6ba9df5e6d98b60fe21fbb8a2cd9bfc54c1ed222e6160ec27c34cff33` | — |
| `agent-bridge-sdk-1.0.0-rc.4.tgz` | `ba42a91a54a253ab006ce71a93723006e8c7469bc4f5c6d46b72cd0122ec6d9b` | — |

`SHA256SUMS` itself: `261fe76590033f8245a2dbe32e95f9e8d655e9ac1d0f35274f3e074bb0127074`.

## After publication

### Integrity and provenance

- **Checksums:** every file matches `SHA256SUMS`, checked by the release workflow's job "Verify the published archives and their provenance" and again on a downloaded copy (`sha256sum -c SHA256SUMS`).
- **Build attestations:** `gh attestation verify <file> --repo OmegaMc1331/agent-bridge` succeeds for the eight files. Each was built by `.github/workflows/release.yml@refs/tags/v1.0.0-rc.4`, in run 50580794801, from commit `3253165`.
- **The binary:** the Windows archive's `agent-bridge.exe` reports `agent-bridge 1.0.0-rc.4`. Each archive holds the binary, `README.md`, `CHANGELOG.md` and `LICENSE` of the release commit.

### The release workflow's own checks of the published files

| Job | Targets | Result |
|---|---|---|
| Verify the published archives and their provenance | — | Passed |
| Use the published SDK packages | Linux | Passed |
| Use the published release through its integration API: upgrade from v0.4.0, integration API, command line, profiles, the example adapter | the five | Passed |
| Install the published release with the public one-line installer: stable by default, the candidate by name, again without a version, back to v0.5.1 | the five | Linux x64, Linux Arm and Windows passed. Both macOS failed in the first attempt, then passed in a second attempt of the same jobs |

**Why both macOS jobs failed first.** On both macOS runners, the GitHub API's limit of requests without an account was reached. The installer said so: "The GitHub API rate limit is reached; reading the release from github.com instead." It then went straight to downloading the version it was given, without reading the release's details, as [installation.md](../installation.md) documents for that message. So it did not print "Note: v1.0.0-rc.4 is a pre-release.", which the test expects. The installer is unchanged since 2026-12-05. The failure was of the runners' shared address, not of the release. It is not counted as a pass: only the two failed jobs were run again (attempt 2 of run 50580794801), the API answered, and every step passed. Nothing was published again. The first attempt's logs are kept in [evidence/post-publication](evidence/post-publication).

What this shows about the installer: when the API is rate-limited, a pre-release named with `--version` is installed without the note that it is a pre-release. The user named that version. This is how the installers behaved before this candidate, and it is recorded here, not changed.

### Upgrades from every earlier published release

Upgrades of a published release [50583979830](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50583979830), on the tag, with `release=v1.0.0-rc.4`. Each job downloads the published archive of its target and of the release it starts from, then runs `tests/installers/upgrade.test.mjs`. That test installs the earlier release with data, updates it to rc.4 keeping every piece of user data, reinstalls, goes back, and uninstalls. It runs with `install.sh` on Linux and macOS, and with `install.ps1` under Windows PowerShell 5.1 and PowerShell 7 on Windows.

| From | Linux x64 | Linux Arm | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| v0.4.0 | PASS | PASS | PASS (both shells) | PASS | PASS |
| v0.5.0 | PASS | PASS | PASS (both shells) | PASS | PASS |
| v0.5.1 | PASS | PASS | PASS (both shells) | PASS | PASS |
| v1.0.0-rc.1 | PASS | PASS | PASS (both shells) | PASS | PASS |
| v1.0.0-rc.2 | PASS | PASS | PASS (both shells) | PASS | PASS |
| v1.0.0-rc.3 | PASS | PASS | PASS (both shells) | PASS | PASS |
| rc.4 archive used | `c7d2d5e4…` | `654f520b…` | `d15b6d6e…` | `d4ae0126…` | `bcc4fe79…` |

30 of 30 jobs passed, each with the archive of `SHA256SUMS` for its target. As in earlier phases, a second test of each job is skipped by design: it needs `INSTALLER_OLDER_DIR`, which this workflow does not set.

### Campaigns on the published binaries

Qualification run [50583987907](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50583987907), on the tag, with `release=v1.0.0-rc.4`, jobs `revocation`, `storage`, `endurance` and `sdk-matrix`, revocation on Linux, Windows and macOS. In each job, `scripts/use-published-binary.sh` downloaded the published archive of its target, checked it against `SHA256SUMS`, and printed the archive's and the binary's SHA-256 and the binary's version to the job's log. No job used a build of its own. Every job passed.

**The files each campaign used**, as each job's log prints them; every binary reports `agent-bridge 1.0.0-rc.4`:

| Target | Archive SHA-256 | Binary SHA-256 | Campaigns |
|---|---|---|---|
| Linux x64 | `c7d2d5e4e2b3095860727ea69b894de014f4d90e5b670015847dace131500d90` | `934c9d9fe3a09fa0ef0273d13945de3434aea1cc27a13e56ce0f0cef58775c8a` | revocation, storage, S-14 (120 min), SDK matrix |
| Linux Arm | `654f520b55d1a80cfccf70f83d547460ec71179f0321a8a4b9b1246da2390531` | `777c410e736bcb327681bf6b588de22473d4e27fc0af3d65076255f0ec02cd64` | S-14 (30 min) |
| Windows | `d15b6d6ea1dd81963ba163df79e78113e71e19cdec2d6b9bfccc5a81dc84437f` | `348e4f76045ee61a2c0902c69f98e063d0211029d508bb42afafeb5664d3afe9` | revocation, storage, S-14 (120 min), SDK matrix |
| macOS Apple silicon | `d4ae0126a4424a22f23e2ff6f32eefa46ab31b9b441cc25b5a94c7072cb8693c` | `6e42672d2afe3f27a60f340ee6a5c034d78884a02c4980a0135f0421f6905212` | revocation, storage, S-14 (120 min), SDK matrix |
| macOS Intel | `bcc4fe79ce3b4612a771b3a1d18bb4054f8b0cfab25322d578dc02756550db0e` | `73eceb1914160c95b5aeaeab83d779d27cbea17202e3af363016d86bc305b280` | S-14 (30 min) |

The revocation results also record the binary's SHA-256 in each file (`binary.sha256`), the same as above. The SDK matrix jobs also ran the published v0.5.1 and v1.0.0-rc.1 daemons, whose binaries their logs name separately.

#### Revocation

All 22 scenarios of `scripts/revocation.mjs`, the same as before publication, including `recovery`.

| | Linux x64 | Windows | macOS Apple silicon |
|---|---|---|---|
| Scenarios | 22 of 22 | 22 of 22 | 22 of 22 |
| Revocations | 3,295 | 3,295 | 3,295 |
| Streams told: p50 / p99 / max (ms) | 0.4 / 6.3 / 27 | 0.8 / 5.4 / 13.2 | 0.4 / 4.4 / 10 |
| Token refused: p50 / p99 / max (ms) | 0.5 / 8.3 / 27.4 | 1 / 3 / 15.8 | 0.5 / 5.4 / 12.3 |
| Revocation answered: p50 / p99 / max (ms) | 0.8 / 9.5 / 30.4 | 6.5 / 106.4 / 2,696.9 | 1.8 / 10.2 / 201.8 |
| Over 1 s, told | 0 | 0 | 0 |
| Events offered after a refusal / reaching a stream | 62,822 / 0 | 57,875 / 0 | 60,272 / 0 |
| Answered `200`, then the daemon restarted / still revoked | 25 / 25 | 39 / 39 | 38 / 38 |
| Answered `200`, then the daemon killed / still revoked | 32 / 32 | 32 / 32 | 29 / 29 |
| `recovery`: answered `200` and killed at once / still revoked | 25 / 25 | 25 / 25 | 25 / 25 |
| `recovery`: neither the file nor the database could save / answered `503 revocation_not_saved` | 25 / 25 | 25 / 25 | 25 / 25 |

In `recovery`, every check of [SECURITY-INVARIANTS](SECURITY-INVARIANTS.md#r5-a-revocation-that-cannot-be-saved-says-so) held on the three systems. While the daemon ran, the token was refused and listed `revoked`. After a restart, it was accepted again and listed `active`, as the answer had said. The revocation made again was answered `200` and held through a kill. A token with only `projects:read` was unaffected throughout. The database agreed with every answer.

The row of streams told leaves out the slow-consumer scenario, whose client reads nothing on purpose. That client is told once it reads again: within 29.4, 6.8 and 36.9 ms of resuming on Linux, Windows and macOS. The slowest other sample, 27 ms on Linux, is in the CPU scenario. On Windows, 4 answers of 3,245 took more than 1 s. The longest was 2,697 ms, in the slow-consumer scenario. The other three were in the load scenario, at 1,659 to 2,496 ms. In each case the token was refused within 2.4 ms. Its streams were told within 1.6 ms, apart from the client that reads nothing. The answer waits for the disk, and its time is not bounded ([SECURITY-INVARIANTS](SECURITY-INVARIANTS.md#what-is-not-guaranteed)). Before publication, the longest answer on a hosted Windows runner was 2,071 ms.

#### Storage faults

`scripts/storage-faults.mjs`, six cycles on each system: a database locked for 1, 5, 15, 30 and 60 s, and a write the database refuses.

| | Linux x64 | Windows | macOS Apple silicon |
|---|---|---|---|
| Cycles | 6 of 6 | 6 of 6 | 6 of 6 |
| Revocations answered `200` (max ms) | 6 (5.6) | 6 (40.3) | 6 (20.6) |
| Writes past their patience answered `503` | 15, 30 and 60 s locks | 15, 30 and 60 s locks | 15, 30 and 60 s locks |
| The same data after a restart | yes | yes | yes |
| Revoked token refused after a restart | yes | yes | yes |

Every check of every cycle held: accepted writes kept, rejected writes said so, authorization unchanged, revocations in force and saved, nothing failed in the background.

#### S-14 on the five targets

`scripts/endurance.mjs`, 120 minutes on Linux x64, Windows and macOS Apple silicon, 30 minutes on Linux Arm and macOS Intel, as in the release qualification.

| Target | Minutes (last sample) | Result | Events lost, two resuming clients | Echo p99 / max (ms) | Revocations: told p99 / max (ms) | Over 1 s | Restarts | Daemon memory, start → peak → idle (MiB) | Harness heap, peak → end (MiB) | Longest harness stall (ms) |
|---|---|---|---|---|---|---|---|---|---|---|
| Linux x64 | 120 (121) | PASS | 0 of 16,036, 0 of 16,036 | 2.2 / 26 | 5,816: 2.6 / 19.6 | 0 | 2 | 22.2 → 74.9 → 73.3 | 261 → 40.6 | 384.1 |
| Linux Arm | 30 (31) | PASS | 0 of 4,064, 0 of 4,064 | 0.8 / 15.6 | 1,398: 1 / 5.3 | 0 | 2 | 20.9 → 67.4 → 67.4 | 133.1 → 20.8 | 183.3 |
| Windows | 120 (121) | PASS | 0 of 15,804, 0 of 15,804 | 19.1 / 86.3 | 5,704: 21.3 / 67.3 | 0 | 2 | 25.5 → 60.5 → 48.2 | 236.8 → 44.7 | 1,023 |
| macOS Apple silicon | 120 (121) | PASS | 0 of 15,854, 0 of 15,854 | 11.2 / 135.5 | 5,800: 13.3 / 38.3 | 0 | 2 | 20.7 → 84 → 84 | 244 → 44.5 | 258.9 |
| macOS Intel | 30 (31) | PASS | 0 of 4,009, 0 of 4,009 | 35 / 338.5 | 1,362: 73.7 / 299.2 | 0 | 2 | 17.8 → 69.1 → 64 | 145.7 → 20.9 | 400 |

Each run's nine checks held: no error, no lost event or echo, nothing relaunched by itself, resources released, tokens, memory and handles bounded, nothing left over. On Linux x64 and macOS Apple silicon, one revocation each was cut by the planned restart: its stream was told `shutdown` instead of `token_revoked`. The harness counts that apart, as in earlier phases ([runtime qualification](../runtime-qualification.md)). On Linux x64 the revocation request itself found the daemon down (`ECONNREFUSED`): no answer was given, and the token, still active, was deleted after the run. Windows's longest harness stall, 1,023 ms, is the test's own process, not the daemon's; it is recorded as measured.

#### SDK matrix

The published SDKs 0.5.0, 0.5.1 and 1.0.0-rc.1, and rc.4's, against the published daemons 0.5.1, 1.0.0-rc.1 and rc.4: 12 of 12 pairs on each of Linux, Windows and macOS, 24 of 24 checks each, a token with scopes and one limited to a project.

The results are kept in [evidence/post-publication](evidence/post-publication): `revocation`, `storage`, `s14` and `sdk-matrix`, one folder for each system.

## Verdict

**RC.4 PUBLISHED AND VERIFIED.**

- The release commit `3253165` holds exactly the qualified product code of `d38b3e4`, with test and documentation changes only. `main` was fast-forwarded to it, and CI passed on it, 24 of 24.
- The tag `v1.0.0-rc.4` was published by the official release workflow as a pre-release. v0.5.1 stays the latest release.
- The eight files match `SHA256SUMS`, and their attestations name the workflow, the tag and the commit.
- On the published binaries, these all passed: the installers on the five targets, the upgrades from six earlier releases on the five targets (30 of 30), the revocation campaign including `recovery` on three systems, the storage faults on three, S-14 on the five, and the SDK matrix on three.
- The macOS installer jobs failed once on the GitHub API's rate limit and passed when run again. This is recorded above, not counted as a pass.

This does not make rc.4 a stable release, nor fully qualified. What stays open before 1.0.0 is in [the qualification report](../v1.0.0-rc.4-qualification.md#what-final-qualification-iii-needs) and [RELEASE-READINESS](RELEASE-READINESS.md).
