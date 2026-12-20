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

## Merge, publication and the checks after it

Recorded once the release is published, in the commit that follows it.
