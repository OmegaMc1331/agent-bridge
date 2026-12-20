# v1.0.0-rc.4: regression results

Every result of this candidate's qualification, with its run and its evidence. The product code is `d38b3e4` throughout, unless a row says otherwise. Runs on GitHub-hosted runners are linked; their artifacts are kept for 90 days. The files they produced that this report relies on are copied into [evidence/](evidence/), without the secrets of the throwaway tokens the campaigns create. A result is PASS only when every check of its run passed. A run that was interrupted, by the runner or anything else, is reported as such and never counted as a pass.

## Regression tests of the three findings

Each test was run against rc.3's product code (`762e351`, with the test files copied in) and against this candidate's, on Windows 11 with a debug build.

| Test | Finding | rc.3 | rc.4 |
|---|---|---|---|
| `rc4_every_stream_is_told_of_a_revocation_at_once_while_the_database_is_locked` | FQ2-F01 | FAIL: "stream 0 was not told within 1s while the database was locked" | PASS: three streams told 1 ms after the request |
| `rc4_a_revocation_that_took_effect_survives_a_restart_while_the_database_stays_locked` | FQ2-F02 | FAIL: `500`, then `401` while running, then `200` after a restart | PASS |
| `rc4_a_revocation_the_database_refuses_is_kept_and_written_after_a_restart` | FQ2-F02 | FAIL: the same, with a trigger refusing the write | PASS |
| `rc4_a_token_deleted_while_the_database_is_locked_stays_revoked` | FQ2-F02 | FAIL: accepted after a restart | PASS |
| `rc4_a_revocation_that_cannot_be_saved_says_so_and_can_be_repeated` | FQ2-F02 | FAIL: `500` where `503 revocation_not_saved` was required | PASS |
| `rc4_revoking_again_keeps_the_first_revocation` | FQ2-F02 | PASS | PASS |
| `rc4_no_request_that_starts_after_a_revocation_is_answered_is_authorized` | FQ2-F01 | PASS | PASS |
| `rc4_a_session_that_ends_while_the_database_is_locked_is_recorded_once_it_is_free` | FQ2-F05 | FAIL: the run stays "running" | PASS |
| `rc4_a_request_that_meets_a_locked_database_says_so_and_saves_nothing` | FQ2-F05 | not run (rc.3 answers `500 internal` by design) | PASS |
| `rc4_a_revocation_is_answered_at_once_while_other_writes_wait_for_the_database` | RC4-F02 | FAIL on `bdf944e`: answered after 5.03 s | PASS |
| `retry::tests::*` (3 tests of the storage layer) | FQ2-F05 | not present | PASS |
| `revocations::tests::*` (4 tests of the pending file) | FQ2-F02 | not present | PASS |

The two tests that pass on rc.3 check properties rc.3 already had: a repeated revocation keeps the first time, and a request that starts after the answer is refused. They are kept as regression tests.

Evidence: [rc4-tests-on-rc3.log](evidence/rc4-tests-on-rc3.log), [rc4-tests-fixed.log](evidence/rc4-tests-fixed.log), [rc4-tests-436642d.log](evidence/rc4-tests-436642d.log), [rc4-f02-test-on-bdf944e.log](evidence/rc4-f02-test-on-bdf944e.log), [rc4-tests-d38b3e4.log](evidence/rc4-tests-d38b3e4.log).

## CI

| Run | Commit | Result | What failed |
|---|---|---|---|
| [50480320393](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50480320393) | `921a802` | FAIL, superseded | The Rust jobs on all three systems, in `the_integrations_page_says_what_each_adapter_was_tested_with` (RC4-F01, already failing on `main`); fixed in `6ee2d74` |
| [50481051047](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50481051047) | `bdf944e` | Cancelled | Replaced when RC4-F02 was fixed |
| [50482315279](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50482315279) | `d38b3e4` | FAIL, superseded | Rust on macOS: `retry::tests::a_write_waits_for_a_lock_held_past_the_busy_timeout`, a test of this candidate that assumed SQLite's busy timeout lasts 5 s of wall time; on the loaded macOS runner the first attempt outlasted the 6.5 s lock. Test corrected in `7bc082a`; no product change |
| [50482897504](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50482897504) | `7bc082a` (product code of `d38b3e4`) | **PASS**, 24 of 24 jobs | — |

The jobs of the passing run: formatting and Clippy; the Rust tests on Linux, Windows and macOS, the daemon's integration tests with the EXT and HARD security tests among them; the minimum Rust version; the dependency audit; the web interface's lint, type check, formatting, unit tests and build; the end-to-end suites on Linux, Windows and macOS in Chromium, Firefox and WebKit (110 to 112 tests each, no retry, every axe check passed); the OpenAPI contract, the Rust and TypeScript SDKs against a real daemon and the SDK packages in projects of their own on three systems; release builds and installers on the five targets.

The accessibility failure seen on `main` in Firefox (`scrollable-region-focusable`, RC4-F03) did not occur in this run.

## Revocation campaign

`scripts/revocation.mjs`, run by the qualification workflow's `revocation` job on Windows, Linux and macOS. Each scenario revokes a token with an open event stream and times each stage of the revocation from the request: the refusal (`refusedMs`), the notice to the stream (`toldMs`), the end of the stream, the answer, and the database record. Where events are emitted, every event offered after the refusal is checked against what reached the stream.

The checks, all of which must pass:

- `nothingAfterRefusal`: no event offered after the refusal reaches a stream;
- `refusedOnceAnswered`: once the revocation is answered as done, the token is refused, after a restart too;
- `everyStreamTold`: every stream receives `token_revoked`;
- `withinBound`: every notice within 1 s (timed scenarios), new in this candidate;
- `sameAfterRestart`, `recordedAfterRestart`, `refusedOnceMadeAgain`: for `failed-write` and `refused-write`;
- `databaseAgrees`: for `restart` and `killed`.

The new scenarios:

- `database-lock-1s` to `database-lock-60s`: another connection holds the write lock for 1 to 60 s from just before the request;
- `refused-write`: a trigger refuses the write with an error that is not a lock;
- `killed`: the daemon is killed from 8 ms before to 30 ms after the request, the lock held in every other run;
- `streams`: ten streams on each token.

Run [50482325422](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50482325422) on `d38b3e4`, a release build, with the whole campaign on each of the three systems: the brief asked for Linux and Windows, and for a targeted check on macOS. Evidence: [evidence/revocation](evidence/revocation), with each scenario's JSON and log.

**Result: PASS on all three. Every check of every scenario passed: 63 of 63.**

| | Linux x64 | Windows | macOS Apple silicon |
|---|---|---|---|
| Scenarios passed | 21 of 21 | 21 of 21 | 21 of 21 |
| Revocations | 3,245 | 3,245 | 3,245 |
| Told over 1 s | 0 | 0 | 0 |
| Told, P50 / P99 / max (ms), timed scenarios | 0.5 / 5.8 / 23.8 | 0.6 / 3.9 / 17 | 0.6 / 4.7 / 19.2 |
| Refused, P50 / P99 / max (ms) | 0.7 / 7 / 23.9 | 0.7 / 2.1 / 17.9 | 0.8 / 5.3 / 23.4 |
| Answered, P50 / P99 / max (ms) | 0.8 / 10.2 / 24 | 5.7 / 211.7 / 2,071 | 2.4 / 13.2 / 30.1 |
| Events offered after the refusal / reached a stream | 62,946 / 0 | 57,984 / 0 | 60,623 / 0 |
| Requests with the token let in after the answer | 0 of 15,019 | 0 of 15,544 | 0 of 14,066 |

Told, in milliseconds from the request, P50 / P95 / P99 / max, and the number over 1 s. For `slow-consumer`, whose client reads nothing for 2 s after the answer on purpose, the time counts from when it reads again, as in Final Qualification II. `killed` and `restart` time no notice, since the daemon stops:

| Scenario | Runs | Linux told | Over | Windows told | Over | macOS told | Over |
|---|---|---|---|---|---|---|---|
| `cpu` | 200 | 2.2 / 6.2 / 9.8 / 22.9 | 0 | 0.7 / 1 / 2.2 / 2.8 | 0 | 0.8 / 4 / 4.8 / 8.9 | 0 |
| `database-lock-15s` | 5 | 0.8 / 1.1 / 1.1 / 1.1 | 0 | 0.8 / 1.8 / 1.8 / 1.8 | 0 | 1.5 / 2.7 / 2.7 / 2.7 | 0 |
| `database-lock-1s` | 50 | 0.4 / 0.9 / 2.6 / 2.6 | 0 | 0.6 / 2 / 3.1 / 3.1 | 0 | 1.4 / 2.8 / 5.3 / 5.3 | 0 |
| `database-lock-30s` | 3 | 1 / 1 / 1 / 1 | 0 | 3 / 4.9 / 4.9 / 4.9 | 0 | 1.9 / 2.3 / 2.3 / 2.3 | 0 |
| `database-lock-5s` | 10 | 0.6 / 1 / 1 / 1 | 0 | 0.8 / 3.2 / 3.2 / 3.2 | 0 | 1.4 / 1.9 / 1.9 / 1.9 | 0 |
| `database-lock-60s` | 2 | 0.9 / 1 / 1 / 1 | 0 | 0.7 / 1.2 / 1.2 / 1.2 | 0 | 2 / 2.2 / 2.2 / 2.2 | 0 |
| `database-lock-7s` | 5 | 1 / 3.9 / 3.9 / 3.9 | 0 | 0.9 / 1.4 / 1.4 / 1.4 | 0 | 1 / 3.5 / 3.5 / 3.5 | 0 |
| `database-lock` | 50 | 0.4 / 0.9 / 5 / 5 | 0 | 0.6 / 1.2 / 2.5 / 2.5 | 0 | 1.3 / 2.6 / 2.9 / 2.9 | 0 |
| `events` | 200 | 0.5 / 0.7 / 1.1 / 1.9 | 0 | 0.6 / 0.9 / 1.1 / 2.3 | 0 | 1.4 / 2.9 / 4.5 / 6.4 | 0 |
| `expiry` | 50 | 0.6 / 1.3 / 1.7 / 1.7 | n/a | 0.8 / 1.4 / 1.8 / 1.8 | n/a | 0.7 / 3.2 / 3.3 / 3.3 | n/a |
| `failed-write` | 10 | 0.4 / 0.9 / 0.9 / 0.9 | 0 | 0.4 / 0.9 / 0.9 / 0.9 | 0 | 0.8 / 2 / 2 / 2 | 0 |
| `git` | 200 | 0.4 / 0.8 / 2.2 / 4.5 | 0 | 0.6 / 0.8 / 2.4 / 7 | 0 | 0.9 / 1.7 / 3.3 / 6.1 | 0 |
| `killed` | 50 | — | n/a | — | n/a | — | n/a |
| `load` | 1000 | 2.2 / 4.1 / 6.1 / 23.8 | 0 | 0.6 / 0.8 / 1 / 17 | 0 | 0.4 / 1.5 / 4.6 / 19.2 | 0 |
| `quiet` | 1000 | 0.3 / 0.6 / 0.8 / 2.8 | 0 | 0.5 / 0.7 / 0.9 / 9.5 | 0 | 0.4 / 1.5 / 2.3 / 6.7 | 0 |
| `refused-write` | 10 | 0.4 / 1 / 1 / 1 | 0 | 0.5 / 1.3 / 1.3 / 1.3 | 0 | 0.8 / 1.4 / 1.4 / 1.4 | 0 |
| `replay` | 50 | 2 / 5.5 / 8.4 / 8.4 | 0 | 3.9 / 6.4 / 9.9 / 9.9 | 0 | 3.4 / 6 / 8.9 / 8.9 | 0 |
| `restart` | 50 | 0.2 / 0.8 / 2 / 2 | n/a | 0.3 / 0.6 / 1.9 / 1.9 | n/a | 0.5 / 1.5 / 3.7 / 3.7 | n/a |
| `slow-consumer` | 50 | 18.1 / 35.1 / 37.1 / 37.1 | 0 | 3.7 / 4.7 / 5.9 / 5.9 | 0 | 19.4 / 29.5 / 29.9 / 29.9 | 0 |
| `streams` | 50 | 0.6 / 1.6 / 4.2 / 4.2 | 0 | 0.8 / 1.8 / 2.2 / 2.2 | 0 | 1.5 / 2.6 / 3.4 / 3.4 | 0 |
| `terminal` | 200 | 0.5 / 0.8 / 1.6 / 2.5 | 0 | 0.7 / 1 / 1.5 / 3.2 | 0 | 1.5 / 2.4 / 4.2 / 8.5 | 0 |

Answered, in milliseconds, P50 / P95 / P99 / max:

| Scenario | Linux answered | Windows answered | macOS answered |
|---|---|---|---|
| `cpu` | 5.9 / 11.3 / 13.7 / 23.3 | 4.9 / 21.9 / 40 / 51.1 | 2.4 / 10.8 / 15.9 / 18.2 |
| `database-lock-15s` | 1 / 1.3 / 1.3 / 1.3 | 5.5 / 112 / 112 / 112 | 3.6 / 4.9 / 4.9 / 4.9 |
| `database-lock-1s` | 0.7 / 1.6 / 2.7 / 2.7 | 5.1 / 71.6 / 120.9 / 120.9 | 3.1 / 5.3 / 7.7 / 7.7 |
| `database-lock-30s` | 1.2 / 1.8 / 1.8 / 1.8 | 11.7 / 13.2 / 13.2 / 13.2 | 4.2 / 4.9 / 4.9 / 4.9 |
| `database-lock-5s` | 0.9 / 1.2 / 1.2 / 1.2 | 5.7 / 9.1 / 9.1 / 9.1 | 3.5 / 5.6 / 5.6 / 5.6 |
| `database-lock-60s` | 1 / 1.3 / 1.3 / 1.3 | 8 / 8.2 / 8.2 / 8.2 | 4.2 / 5.2 / 5.2 / 5.2 |
| `database-lock-7s` | 1.2 / 1.8 / 1.8 / 1.8 | 6.1 / 7.8 / 7.8 / 7.8 | 2.6 / 4.2 / 4.2 / 4.2 |
| `database-lock` | 0.6 / 2.6 / 5.2 / 5.2 | 4.9 / 28.8 / 78.2 / 78.2 | 3 / 4.3 / 5.3 / 5.3 |
| `events` | 0.7 / 1.1 / 2 / 3.5 | 4.9 / 14.3 / 23.7 / 34.2 | 3.1 / 7.2 / 13 / 17.7 |
| `expiry` | 1.1 / 1.9 / 2.9 / 2.9 | 5.2 / 29.3 / 179.2 / 179.2 | 4.8 / 6.6 / 10.9 / 10.9 |
| `failed-write` | 0.9 / 1.6 / 1.6 / 1.6 | 4.8 / 24.3 / 24.3 / 24.3 | 3.8 / 6.4 / 6.4 / 6.4 |
| `git` | 0.6 / 2.4 / 3.4 / 6 | 5.4 / 26.9 / 148.9 / 392.3 | 2.6 / 4.2 / 5.4 / 23.1 |
| `killed` | 0.7 / 1.1 / 2.7 / 2.7 | 4.9 / 36.3 / 48.9 / 48.9 | 2 / 3.6 / 4.5 / 4.5 |
| `load` | 3.7 / 8.5 / 11.3 / 24 | 5.4 / 110.3 / 423.9 / 2,071 | 2.3 / 7.8 / 16 / 30.1 |
| `quiet` | 0.5 / 0.9 / 2.6 / 7.5 | 10 / 26.5 / 30.5 / 58.9 | 2.1 / 3.5 / 6.9 / 10.4 |
| `refused-write` | 0.8 / 1.9 / 1.9 / 1.9 | 5.2 / 102.4 / 102.4 / 102.4 | 3 / 3.7 / 3.7 / 3.7 |
| `replay` | 1.1 / 5 / 6.9 / 6.9 | 5.2 / 11.8 / 15 / 15 | 2.6 / 5.2 / 7.8 / 7.8 |
| `restart` | — | — | — |
| `slow-consumer` | 0.7 / 1.8 / 3 / 3 | 5.2 / 98.9 / 272.4 / 272.4 | 4.6 / 7.7 / 9.7 / 9.7 |
| `streams` | 1 / 2.8 / 6.3 / 6.3 | 5.1 / 163 / 247.6 / 247.6 | 2.9 / 4.2 / 5.7 / 5.7 |
| `terminal` | 0.8 / 1.4 / 2.1 / 3.8 | 5.1 / 21.1 / 70.1 / 165.2 | 3.3 / 4.4 / 8.7 / 11.2 |

Restarts. "Answer not 200" is a request that got no answer because the daemon had already stopped or died (connection refused or reset): no success was claimed. "Same after restart" means the restarted daemon and the database agreed on the token in every run:

| System | Scenario | Runs | Answered `200` | Refused after the restart, of those | In the database after the restart, of those | Answer not `200` | Same after restart |
|---|---|---|---|---|---|---|---|
| Linux | `failed-write` | 10 | 10 | 10 | 10 | 0 | 10 |
| Linux | `killed` | 50 | 40 | 40 | 40 | 10 | 50 |
| Linux | `refused-write` | 10 | 10 | 10 | 10 | 0 | 10 |
| Linux | `restart` | 50 | 32 | 32 | 32 | 18 | 50 |
| Windows | `failed-write` | 10 | 10 | 10 | 10 | 0 | 10 |
| Windows | `killed` | 50 | 29 | 29 | 29 | 21 | 50 |
| Windows | `refused-write` | 10 | 10 | 10 | 10 | 0 | 10 |
| Windows | `restart` | 50 | 41 | 41 | 41 | 9 | 50 |
| macOS | `failed-write` | 10 | 10 | 10 | 10 | 0 | 10 |
| macOS | `killed` | 50 | 39 | 39 | 39 | 11 | 50 |
| macOS | `refused-write` | 10 | 10 | 10 | 10 | 0 | 10 |
| macOS | `restart` | 50 | 45 | 45 | 45 | 5 | 50 |

What these show:

- **FQ2-F01 is gone.** The notice no longer follows the database. With the write lock held from 1 to 60 s, every stream was told within 5.3 ms, while the database received the revocation 4 to 958 ms after the lock was released. In rc.3, a stream was told only once the lock was released, at 1.5 or 7 s, and one revocation under load on Windows was told after 2,192 ms.
- **Nothing reached a stream after the refusal**, of 181,553 events offered after it on the three systems.
- **Every `200` held.** Each revocation answered `200`, 9,661 in all, was refused afterwards. In the 360 runs that restarted the daemon, gracefully or by killing it, the 286 revocations answered `200` were refused after the restart, and the database held them.
- **The answer costs a disk sync.** On the Windows runner it takes about 5 ms, 10 ms on the idle machine of `quiet`, with a long tail under load: in `load`, P95 110 ms, P99 424 ms, and one answer of 2,071 ms whose token had been refused at 0.7 ms and whose stream had been told at 0.6 ms. rc.3's answers in `load` on Windows were 0.8 / 1.3 / 50.9 / 2,192.5 ms. On Linux and macOS the answer stays under 31 ms.
- **Daemon warnings** were the expected ones: slow statements while the lock was held, a write given up in `refused-write`, and in `restart` one recording of token use refused by a closing pool.

### Before publication: what an answer promises

Added on 2026-12-20, before publication, at the maintainer's request to clarify FQ2-F02: the `recovery` scenario of `scripts/revocation.mjs` (commit `96447a1`, which changes no product code). Each run is one of these:

- **200, then killed:** the write lock is held so that only `revocations.pending` can record the revocation. The daemon is killed as soon as it answers.
- **503, then killed:** the pending file is replaced by a folder and the database refuses the write, so that nothing can record it. The daemon is then killed, and storage is repaired.
- **503, storage repaired, then stopped:** as above, but storage is repaired while the daemon runs, then the daemon is stopped.

After each 503, the revocation is made again and the daemon killed as soon as it answers. After every restart, a token that was never revoked is checked inside its scope and outside it.

Runtime qualification [50572117402](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50572117402), release builds of `96447a1`, product code of `d38b3e4`:

| System | Binary SHA-256 | 200, then killed: held after the restart | 503 `revocation_not_saved`: refused while running, told within | 503: after the restart | Made again, then killed: held | Never-revoked token: inside / outside its scope | Result |
|---|---|---|---|---|---|---|---|
| Linux x64 | `ee5d8076c2e7…` | 25 of 25, recorded | 25 of 25 (13 killed, 12 stopped), 2.6 ms | accepted, not recorded, listed `active`: 25 of 25 | 25 of 25, recorded | `200` / `403 insufficient_scope` in every check | PASS |
| Windows | `15c412dcd2c5…` | 25 of 25, recorded | 25 of 25 (13, 12), 1.0 ms | the same, 25 of 25 | 25 of 25, recorded | the same | PASS |
| macOS Apple silicon | `baecd6b9ffab…` | 25 of 25, recorded | 25 of 25 (13, 12), 2.6 ms | the same, 25 of 25 | 25 of 25, recorded | the same | PASS |
| Windows 11, local | `03fb55a27b91…` (the CI build of `7bc082a`) | 4 of 4, recorded | 4 of 4 (2, 2), 3.1 ms | the same, 4 of 4 | 4 of 4, recorded | the same | PASS |

- **The answers match the guarantees.** No `503` was followed by a revocation the restart kept, and no `200` by one it lost.
- **The listing while the daemon runs.** After a `503` the token was listed as `revoked` in every run, as it is refused. The listing does not show that the revocation was not saved; the `503` answer does. This is now stated in [SECURITY-INVARIANTS.md](SECURITY-INVARIANTS.md#r5-a-revocation-that-cannot-be-saved-says-so).
- **The other token's access stayed the same throughout:** it was let in within its scope and refused outside it while the daemon ran and after every restart.

Evidence: [evidence/pre-publication/recovery](evidence/pre-publication/recovery).

## Storage campaign

`scripts/storage-faults.mjs`, run by the qualification workflow's `storage` job on Windows, Linux and macOS. Each cycle holds the database's write lock for 1, 5, 15, 30 or 60 s. Meanwhile, a session's program exits, a token is revoked, a token and a session are created, and a session is renamed. A valid token and the revoked one are then used. A last cycle makes the database refuse the end of runs with an error that is not a lock.

The checks of each cycle, all of which must pass:

- `accepted`: what was answered as done is in the database;
- `rejected`: what failed left nothing;
- `explicit`: what failed is `503 storage_busy`;
- `authorization`: within 250 ms, lock or not;
- `revocation`: answered within 1 s, and in the database once the lock is gone;
- `background`: the exit, the end of the run and the event are recorded;
- `noFailedWrites`: nothing given up and no event lost;
- `sameAfterRestart` and `refusedAfterRestart`.

The refused cycle checks instead that the given-up write is counted, that the run is never shown as ended, and that a restart finds it interrupted.

### First runs, on `bdf944e`

Run [50481033489](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50481033489), before RC4-F02 was fixed. Not counted; kept for what it found ([evidence](evidence/storage-bdf944e)).

| System | Lock | Revocation answered | Requests during the lock | Result |
|---|---|---|---|---|
| Linux | 1 s | 200 in 7 ms | all done after the lock, 1.0–1.1 s | PASS |
| Linux | 5 s | **200 in 5,006 ms** | token `503 storage_busy`; session and rename done after 5.0 s | **FAIL** `revocation` |
| Linux | 15, 30, 60 s | 200 in 2.3–2.4 ms | all `503 storage_busy` after 5.0 s; one rename after 10.0 s, having waited for a connection first | PASS |
| Linux | refused run end | 200 in 4 ms | done | PASS |
| Windows | 1, 5 s | 200 in 12–38 ms | all done after the lock | PASS |
| Windows | 15 s | **200 in 5,309 ms** | all `503 storage_busy` after 5.3 s | **FAIL** `revocation` |
| Windows | 30, 60 s | 200 in 9–12 ms | all `503 storage_busy` after 5.4–5.5 s | PASS |
| Windows | refused run end | 200 in 34 ms | done | PASS |

In every cycle on both systems, the valid token was let in and the revoked one refused within 3 ms. The background writes were recorded within 1.3 s of the lock's release (the pause between attempts reaches 2 s). No write was given up, no event was lost, and the state was the same after a restart. The refused write was counted, and the run was found interrupted after the restart.

### Runs on `d38b3e4`

Run [50482325422](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50482325422), and one run on the maintainer's Windows 11 computer with a debug build. **PASS on all four: 24 cycles, every check passed** ([evidence/storage](evidence/storage)).

| System | Lock | Revocation answered | Valid / revoked token | Requests during the lock | Background writes recorded after release | Retried | Given up |
|---|---|---|---|---|---|---|---|
| Linux | 1 s | 200 in 7.2 ms | 1.8 / 2.0 ms | done, 1.0–1.1 s | 3.8 ms | 0 | 0 |
| Linux | 5 s | 200 in 3.2 ms | 1.0 / 1.0 ms | two `503 storage_busy` at 5.0 s, one done at 5.0 s | 254 ms | 1 | 0 |
| Linux | 15 s | 200 in 2.3 ms | 1.0 / 1.0 ms | `503 storage_busy` at 5.0–10.0 s | 507 ms | 5 | 0 |
| Linux | 30 s | 200 in 2.2 ms | 1.4 / 1.6 ms | `503 storage_busy` at 5.0 s | 507 ms | 13 | 0 |
| Linux | 60 s | 200 in 2.0 ms | 0.7 / 0.8 ms | `503 storage_busy` at 5.0–10.0 s | 1,264 ms | 27 | 0 |
| Linux | refused run end | 200 in 2.3 ms | 1.8 / 1.4 ms | done | — | 0 | 1, counted |
| Windows | 1 s | 200 in 24.4 ms | 1.9 / 1.7 ms | done, 1.1–1.2 s | 21.2 ms | 0 | 0 |
| Windows | 5 s | 200 in 10.5 ms | 1.7 / 1.5 ms | done, 5.1–5.2 s | 4.5 ms | 0 | 0 |
| Windows | 15 s | 200 in 10.5 ms | 1.8 / 1.6 ms | `503 storage_busy` at 5.4–5.5 s | 270 ms | 3 | 0 |
| Windows | 30 s | 200 in 11.2 ms | 2.4 / 2.3 ms | `503 storage_busy` at 5.4–5.5 s | 259 ms | 12 | 0 |
| Windows | 60 s | 200 in 10.8 ms | 1.5 / 1.0 ms | `503 storage_busy` at 5.4–5.5 s | 272 ms | 24 | 0 |
| Windows | refused run end | 200 in 33.4 ms | 1.6 / 1.3 ms | done | — | 0 | 1, counted |
| macOS | 1 s | 200 in 6.9 ms | 1.7 / 1.3 ms | done, 1.0–1.1 s | 65.8 ms | 0 | 0 |
| macOS | 5 s | 200 in 3.6 ms | 0.9 / 0.9 ms | done, 5.0–5.2 s | 2.2 ms | 0 | 0 |
| macOS | 15 s | 200 in 4.0 ms | 0.9 / 0.8 ms | `503 storage_busy` at 7.1–14.6 s | 255 ms | 3 | 0 |
| macOS | 30 s | 200 in 3.1 ms | 1.2 / 2.3 ms | `503 storage_busy` at 7.3–14.6 s | 268 ms | 9 | 0 |
| macOS | 60 s | 200 in 4.6 ms | 1.2 / 1.1 ms | `503 storage_busy` at 9.0–9.5 s | 1,534 ms | 15 | 0 |
| macOS | refused run end | 200 in 5.6 ms | 1.0 / 0.7 ms | done | — | 0 | 1, counted |
| Windows 11 (local) | 1 s | 200 in 10.9 ms | 3.4 / 3.2 ms | done, 1.1–1.2 s | 15.5 ms | 0 | 0 |
| Windows 11 (local) | 5 s | 200 in 10.5 ms | 3.0 / 2.8 ms | done, 5.0–5.2 s | 274 ms | 0 | 0 |
| Windows 11 (local) | 15, 30, 60 s | 200 in 8.8–10.1 ms | 2.5–3.5 ms | `503 storage_busy` at 5.5 s | 269–274 ms | 3, 12, 24 | 0 |
| Windows 11 (local) | refused run end | 200 in 9.4 ms | 1.7 / 1.5 ms | done | — | 0 | 1, counted |

What these show, on every system:

- **Nothing answered as done was lost, and nothing refused was kept.** In every cycle, each request answered `200` or `201` is in the database, and each one answered `503` left nothing (`accepted`, `rejected`).
- **Every refusal said why.** It was `503 storage_busy` (`explicit`). A request that hit the busy timeout just as the lock was released either failed explicitly or succeeded, never both.
- **Authorization never waited.** A valid token was let in, and the revoked one refused with `token_revoked`, within 3.5 ms during locks of up to 60 s.
- **The revocation never waited.** It was answered within 34 ms, and the database held it once the lock was gone.
- **No write was dropped.** The end of the session, of its run and its event were recorded within 1.6 s of the lock's release, with up to 27 retries and none given up. Nothing differed after a restart.
- **A refused write was not hidden.** When the database refused the end of runs, the write was given up at once, without a retry, and counted in `writes_failed`. The run was never shown as ended, and it was found interrupted after the restart.
- **On macOS, the `503` came later**, after 7 to 14.6 s instead of about 5 s. SQLite's busy timeout adds up the pauses it means to make, and macOS stretches short pauses on a loaded runner. The same stretch made a test of this candidate fail on the macOS runners. That test was corrected in `7bc082a` to wait for a retry instead of a fixed time.

## Non-regression on the runners

| Job | Run | Targets | Result |
|---|---|---|---|
| Runtime scenarios S-01 to S-13: output at 1,000 to 100,000 lines in seven kinds, 20 resize runs, a large output, restarts | [50482328181](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50482328181) | the five | **PASS**: 66 of 66 results on each ([evidence/scenarios](evidence/scenarios)) |
| Published SDKs 0.5.0, 0.5.1, 1.0.0-rc.1 and this candidate's, against the daemons 0.5.1, 1.0.0-rc.1 and this candidate | [50482328181](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50482328181) | Linux, Windows, macOS | **PASS**: 12 of 12 pairs on each, with and without a project scope ([evidence/sdk-matrix](evidence/sdk-matrix)) |
| Git operations: the Git crate, G-01 to G-22, supervision, the EXT and HARD scenarios, the AGY scenarios, Q-01 to Q-08 with 50,000 files and 10,000 commits | [50484548415](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50484548415) | the five | **PASS**: every step on each; Q-01 to Q-08 8 of 8 on each, with Git 2.56.1 (2.55.0 on macOS Intel) and with the Git that comes with macOS, 2.50.1 and 2.39.5 ([evidence/git](evidence/git)). The first run, [50482328181](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50482328181), passed on four targets and failed on macOS Intel in `rc4_a_session_that_ends_while_the_database_is_locked_is_recorded_once_it_is_free`, the test that `7bc082a` made wait for a retry instead of a fixed time; its later steps did not run there |
| Upgrades: the candidate archives of CI run 50482897504 installed by `install.sh` and `install.ps1` over the published rc.1, rc.2 and rc.3 with their data | [50485443500](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50485443500) | the five | **PASS**: 15 of 15 jobs. Each published archive checked against `SHA256SUMS`, its data written, then the candidate installed over it: every piece of user data kept, a second install said so, a downgrade refused unless asked for and then done, and the candidate uninstalled and installed again without losing data. On Windows with Windows PowerShell 5.1 and PowerShell 7. The test of a second, older release is skipped by design in this workflow; CI covers v0.5.0 and v0.5.1 |
| Performance against v0.5.1: the web interface's paths and the integration API | [50485835350](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50485835350) | the five | Below: no difference attributable to this candidate |

### Performance

Run [50485835350](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50485835350) on `676d0e7`: v0.5.1 and this candidate, five interleaved pairs on each target, in the same job.

**The integration API**, `scripts/integration-measure.mjs` with ten idle sessions. Each cell is the candidate's median of five runs and its difference from v0.5.1's:

| Metric | Linux x64 | Linux Arm | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Idle memory, 10 sessions (MiB) | 21.6 (+1.9%) | 20.2 (+2.5%) | 25.2 (+0.8%) | 19.8 (+0.5%) | 16.8 (+1.2%) |
| `/api/v1/sessions` p50 (ms) | 0.85 (+3.7%) | 0.83 (+3.7%) | 1.39 (-1.4%) | 1.63 (-5.8%) | 1.46 (+5.0%) |
| `/info` p50 (ms) | 0.53 (+1.9%) | 0.58 (+0.0%) | 0.9 (+3.4%) | 1.24 (+5.1%) | 0.95 (+0.0%) |
| `/sessions`, token for all projects, p50 (ms) | 0.89 (-23.3%) | 0.99 (-10.0%) | 1.66 (-8.3%) | 1.93 (-1.5%) | 1.73 (-16.0%) |
| `/events?limit=100` p50 (ms) | 0.89 (+0.0%) | 1.01 (+4.1%) | 1.6 (+1.9%) | 2.02 (+5.2%) | 1.77 (+5.4%) |
| 20 clients: answers per second | 1152.3 (-1.4%) | 1158.1 (+0.4%) | 1144.9 (-1.9%) | 1136.5 (-2.8%) | 1131.4 (-0.6%) |
| 20 clients: latency p99 (ms) | 10.73 (-5.0%) | 10.4 (+0.2%) | 17.17 (-0.3%) | 13.19 (-10.5%) | 18.62 (-29.4%) |
| Subscription revocation p50 (ms) | 2.89 (-0.7%) | 2.28 (-14.6%) | 3.28 (-10.1%) | 3.33 (+77.1%) | 3.16 (-6.5%) |
| Subscription revocation max (ms) | 3.35 (+2.4%) | 2.79 (-3.8%) | 3.55 (-18.9%) | 3.9 (+88.4%) | 3.42 (-15.6%) |
| Adapter event accepted p50 (ms) | 0.96 (-2.0%) | 1.06 (+5.0%) | 1.48 (+0.7%) | 1.87 (-0.5%) | 1.35 (-3.6%) |
| KiB per subscription | 52.8 (-0.4%) | 53.2 (-1.3%) | 54.5 (-2.2%) | 58.7 (+3.7%) | 43.6 (+2.3%) |

Every row is within 6 % of v0.5.1 or better, except the time from a revocation to `token_revoked` on a stream on macOS Apple silicon. It rose from 1.88 to 3.33 ms at the median and from 2.07 to 3.9 ms at most. The five runs' own medians spread from 1.47 to 3.7 ms for v0.5.1 and from 1.91 to 4.81 ms for the candidate, so this is within the runner's noise. The notice does not wait for the disk in this candidate. The `429` answers of the rate limit in 10 s are as many as with v0.5.1 on every target (105 to 170).

**The web interface's paths**, `scripts/measure.mjs` alone, with an agent using Git, and with 20 sessions: 63 rows on each target. `scripts/compare-measurements.mjs` flags a row when it is over 10 % worse, and counts it only when both builds vary by less than 10 % across their runs (stable).

| Target | Stable rows | Flagged, stable | Flagged, unstable |
|---|---|---|---|
| Linux x64 | 49 | 1: create, stop and delete p50, 11.68 → 13.23 ms (+13.3 %) | 4 |
| Linux Arm | 50 | 0 | 1 |
| Windows | 48 | 0 | 1 |
| macOS Apple silicon | 20 | 1: create, stop and delete p95 with Git, 33.86 → 38.93 ms (+15 %) | 9 |
| macOS Intel | 24 | 0 | 8 |

The two stable flags were investigated with a second run against rc.3, which isolates what this candidate changed: run [50506586046](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50506586046) on `676d0e7`, the same jobs with `baseline=v1.0.0-rc.3`. **No row was flagged as stable on any target.** Create, stop and delete, the operation of both flags, against rc.3:

| Target | Alone p50 / p95 | With Git p50 / p95 | With 20 sessions p50 / p95 |
|---|---|---|---|
| Linux x64 | -4.9 % / -6.9 % | -2.3 % / +1.1 % | +1.1 % / -9.5 % |
| Linux Arm | -0.1 % / -36.5 %* | -1.1 % / +3.1 % | -1.9 % / -12.3 %* |
| Windows | -0.4 % / -2.3 % | +0.5 % / +0.8 % | -0.7 % / -1.8 %* |
| macOS Apple silicon | -1.0 %* / +17.6 %* | +13.3 %* / +25.1 %* | -11.2 %* / +6.7 %* |
| macOS Intel | +6.4 %* / +7.6 %* | -20.2 %* / -22.9 %* | -3.6 %* / -10.4 %* |

\* unstable: one of the builds varied by 10 % or more across its five runs.

- **On Linux x64**, the candidate creates, stops and deletes sessions 4.9 % faster than rc.3 at the median. The 13.3 % against v0.5.1 is not this candidate's doing. In that run, v0.5.1 measured 11.68 ms. In this run, rc.3 measured 12.37 ms and the candidate 11.76 ms. The runtime qualification of earlier releases measured it at 11.6 to 11.7 ms on the same runners ([runtime-qualification.md](../runtime-qualification.md)).
- **On macOS**, only 18 and 20 of 63 rows are stable against rc.3. The flagged rows include paths this candidate does not change: the echo of a keystroke, reconnection and the terminal's snapshot moved by 11 % to 61 %. The flag of create, stop and delete with Git on Apple silicon goes the other way on Intel (-22.9 %). The final qualification of rc.2 saw the same operation move this way on the same runners, 31.7 → 37.6 ms ([RESULTS.md](../final-qualification/RESULTS.md)).
- **What this candidate changes on that path**, the retry of a write that meets a busy database, adds no wait when the database is free. One attempt is made, behind a semaphore of two writers that is free when nothing waits.

**Run again before publication**, at the maintainer's request to determine the two stable deviations' effect on the criterion: run [50572126398](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50572126398) on `96447a1`, v0.5.1 against the same candidate code, five pairs on each target. Neither deviation was flagged again: create, stop and delete p50 on Linux x64 was 8.88 → 9.12 ms (+2.7 %), and with Git p95 on macOS Apple silicon 33.68 → 34.68 ms (+3 %). Two other rows were flagged as stable, both on Linux x64: the full snapshot p50, 0.72 → 0.89 ms (+23.6 %) alone and 0.71 → 0.79 ms (+11.3 %) with Git. Windows, Linux Arm, macOS Apple silicon and macOS Intel: none.

The full snapshot on Linux x64 was slower than v0.5.1 in the first run too, +30.5 % and +21.8 %, but too spread to count as stable. It is 0.1 to 0.25 ms on a measure under 1.1 ms. Against rc.3 it is +2 %, -12.1 % and -7.9 %: it is not this candidate's doing. Neither v0.5.1 against rc.2 nor rc.2 against rc.3 flagged it, and which of the changes since v0.5.1 adds up to it was not established. How these findings bear on FQ-AC40 is in [PUBLICATION.md](PUBLICATION.md#the-two-stable-performance-deviations-against-v051).

Evidence: [evidence/performance](evidence/performance), the comparisons of the three runs and the integration API's measurements.

## S-14

Run [50482328181](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50482328181) on `d38b3e4`, a release build: 120 minutes on Linux x64, Windows and macOS Apple silicon, 30 on Linux Arm and macOS Intel, as in rc.3. Ten sessions with three worktrees, 20 readers of the integration API in waves, 90 event subscriptions, tokens revoked and expiring all the time, adapter events, and the daemon stopped once and killed once. Evidence: [evidence/s14](evidence/s14).

**Result: PASS on the five targets, every check.**

| Target | Minutes (last sample) | Result | Events lost, for each of the two resuming clients | Echo p99 / max (ms) | Revocations: told p99 / max (ms) | Over 1 s | Restarts | Daemon memory, start → peak → idle (MiB) | Harness heap, peak → end (MiB) | Longest harness stall (ms) |
|---|---|---|---|---|---|---|---|---|---|---|
| Linux x64 | 120 (121) | PASS | 0 of 16,041, 0 of 16,041 | 1.7 / 22.3 | 5,885: 1.8 / 14.7 | 0 | 2 | 22.5 → 75 → 75 | 234.8 → 45.6 | 105.4 |
| Linux Arm | 30 (31) | PASS | 0 of 4,061, 0 of 4,061 | 3 / 39.2 | 1,396: 3.7 / 24.1 | 0 | 2 | 20.9 → 69.5 → 69.5 | 117.9 → 26.7 | 97.8 |
| Windows | 120 (121) | PASS | 0 of 15,820, 0 of 15,820 | 17.2 / 93.2 | 5,789: 17.2 / 62.4 | 0 | 2 | 25.9 → 59.7 → 47.6 | 188.5 → 41.6 | 1,330 |
| macOS Apple silicon | 120 (121) | PASS | 0 of 15,836, 0 of 15,836 | 12.5 / 87.8 | 5,789: 16.1 / 39.1 | 0 | 2 | 20.6 → 84.1 → 84.1 | 210.5 → 43.7 | 320.2 |
| macOS Intel | 30 (31) | PASS | 0 of 3,983, 0 of 3,983 | 47.1 / 450.8 | 1,351: 76.7 / 137.9 | 0 | 2 | 17.9 → 69.5 → 64.4 | 137.1 → 27 | 540.5 |

No event or echo was lost, nothing was relaunched by itself, every resource was released after the load, and memory and handles stayed bounded across each daemon's life. On Windows the harness itself stalled for 1.3 s once. No revocation was late, the stall included.

## S-15

S-15 runs 240 minutes on Linux x64 and macOS Apple silicon, half that on Linux Arm and macOS Intel, as in rc.3. It runs twelve sessions in three projects with cycles of sessions every 7 minutes, twelve viewers, six tickers, 20 readers, 90 subscriptions, revocations and expiries throughout, and four restarts, two of them kills. Release builds, each with the product code of `d38b3e4`. Evidence: [evidence/s15](evidence/s15). S-15 on Windows is [BLOCKED](../v1.0.0-rc.4-qualification.md#s-15-on-windows); the two hosted Windows runs are reported there as supplementary evidence.

| Target | Run, commit | Minutes (last sample) | Result | Events lost, two resuming clients | Echo p99 / max (ms) | Revocations: told p99 / max (ms) | Over 1 s | Restarts | Daemon memory, start → peak → idle (MiB) | Harness heap, peak → end (MiB) | Longest harness stall (ms) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Linux x64 | [50483402140](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50483402140), `7bc082a` | 240 (246) | PASS | 0 of 32,379, 0 of 32,205 | 4.4 / 42.9 | 11,762: 4.4 / 20.8 | 0 | 4 | 26 → 131.4 → 131.4 | 189.3 → 75.7 | 149.6 |
| Linux Arm | [50483402140](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50483402140), `7bc082a` | 120 (127) | PASS | 0 of 16,344, 0 of 16,225 | 1 / 25 | 5,791: 0.9 / 9.4 | 0 | 4 | 24.5 → 113.9 → 112.5 | 282.8 → 45.4 | 110.3 |
| macOS Apple silicon | [50485644239](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50485644239), `676d0e7` | 240 (246) | PASS | 0 of 32,021, 0 of 31,847 | 14.6 / 362.5 | 11,594: 17.1 / 74.4 | 0 | 4 | 25.3 → 124 → 124 | 281.5 → 75.7 | 267.3 |
| macOS Intel | [50485644239](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50485644239), `676d0e7` | 120 (127) | PASS | 0 of 15,985, 0 of 15,866 | 55.8 / 643.5 | 5,583: 86.5 / 243.1 | 0 | 4 | 22.4 → 108.2 → 95.7 | 234.7 → 46.9 | 1,018 |

Every check passed on these targets: no event or echo lost, nothing relaunched by itself, resources released, memory and handles bounded in each of the daemon's five lives.

Memory rises within each life on Linux x64, by 10 to 15 MiB between the peaks of its first and second halves. It is under the check's bound, a quarter of the life's own growth. rc.3 showed the same in its S-15 on Linux x64 (run 49144614152): its peaks were 105 to 113 MiB in the first halves and 119 to 125 MiB in the second, against 103 to 115 and 114 to 130 here. Every restart brings memory back to 26 to 45 MiB. macOS Apple silicon shows the same pattern, with peaks of 113 to 118 MiB in the first halves and 118 to 123 MiB in the second.

## Upgrade and rollback

Run locally on Windows 11 with the published v1.0.0-rc.3. Its archive's SHA-256 is `03d099d3…`, as in `SHA256SUMS`, and its binary's is `edea59cf…`, as recorded in Final Qualification II. Both binaries used one data folder, in turn ([rollback-windows.json](evidence/rollback-windows.json), script [rollback.mjs](evidence/rollback.mjs)).

| Step | Token a (revoked by rc.3) | Token b | Token c | Project | `revocations.pending` |
|---|---|---|---|---|---|
| rc.4 on rc.3's data | refused, in the database | accepted | accepted | kept | absent |
| rc.4 revokes b with the write lock held, then stops before the lock is released | — | `200`; not in the database | — | — | 1 line |
| rc.3 started straight after (the documented step skipped) | refused | **accepted**: rc.3 does not read the file | accepted | kept | 1 line, left as it was |
| rc.4 started again | refused | refused, written to the database | accepted | kept | emptied |
| rc.3 after that (the documented step followed) | refused | refused | accepted | kept | empty |

The upgrade keeps every token, its state and the project. Going back to rc.3 opens the same data, since the schema is unchanged. A revocation still in `revocations.pending` is not seen by rc.3, which is why the [compatibility policy](../compatibility-policy.md#data) asks, before going back, that the file be absent or empty. When rc.4 starts again, it applies the revocation before anything else.

## Security audit

From the "Dependency audit" job of CI run [50482897504](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50482897504) on `7bc082a`, 2026-12-19:

| Check | Result |
|---|---|
| `cargo audit` | 0 vulnerabilities: 1,662 advisories, 259 crates. One allowed warning, RUSTSEC-2024-0449, `unsafe-libyaml` 0.2.11 unmaintained, a development dependency reached through `serde_yaml` and used only by tests. Unchanged from rc.3 |
| `npm audit`, web interface | 0 vulnerabilities |
| `npm audit`, TypeScript SDK | 0 vulnerabilities |
| Lock files against `main` (`2eb7ba0`) | Only the version of the project's own packages changed: 8 entries in `Cargo.lock` and 2 in each `package-lock.json`. No dependency added, removed or changed |
| Authorization tests | The EXT and HARD tests, the 39 integration tests and the daemon tests pass in CI on all three systems. The token, scope, resource, rate-limit and stream rules are unchanged |
| New data | `revocations.pending` holds token ids and times, no secret or digest, with the owner-only permissions of the data folder ([audit](../v1.0.0-rc.4-audit.md#security)) |
