# v1.0.0-rc.4: security invariants of revocation and storage

What Agent Bridge guarantees about the revocation of integration tokens and about its writes to the database, since v1.0.0-rc.4. It answers FQ2-F01, FQ2-F02 and FQ2-F05 of [Final Qualification II](../final-qualification-ii/FINDINGS.md). Each invariant names the test that checks it, or the campaign that measures it.

## The lifecycle of a revocation

A revocation goes through these moments, in this order. T0 is when `POST /api/v1/integration-tokens/{id}/revoke` reaches the daemon.

| Moment | What happens | Depends on the database? | Depends on the disk? |
|---|---|---|---|
| T1 effect | The token's revocation time is set in memory, with one atomic compare-and-set. From then on every authentication with the token answers `401 token_revoked`. | No | No |
| T2 notice | The revocation is announced to every event stream in memory. Each stream of the token wakes, sends `token_revoked` and ends. | No | No |
| T3 durable | A line `<token id> <time>` is appended to `revocations.pending` in the data folder, and the file is synced to the disk. | No | Yes |
| T4 answer | `200` with the token shown as `revoked`. | No | No |
| T5 recorded | `revoked_at` is written to the database, in the background, waiting out a busy database. Once the database holds every revocation of the file, the file is emptied. | Yes | Yes |

In rc.3 the order was T1, then the database write, then T2 and T4: the notice and the answer waited for the database (FQ2-F01), and a database write that failed left T1 in memory only, undone by the next restart (FQ2-F02).

## Invariants

### R1: a revocation takes effect before anything is written

T1 is the first thing the request does, before any input or output. A request whose authentication starts after T1 is refused. A request authenticated before T1 may finish: it was let in before the revocation.

- `rc4_no_request_that_starts_after_a_revocation_is_answered_is_authorized`: four clients call the API in a loop while the token is revoked. Every request started after the answer is refused.
- EXT-02, HARD-08 to HARD-13: unchanged.

### R2: streams are told at once, whatever the database is doing

T2 follows T1 without waiting for the disk or the database. Each stream checks the token before it queues an event and before it hands one to the connection. Once a stream has seen the revocation it hands nothing more and ends with `token_revoked`. Only an event being handed over at the instant of T1 can still leave. This was already true in rc.3.

- `rc4_every_stream_is_told_of_a_revocation_at_once_while_the_database_is_locked`: three streams on one token. Another connection holds the database's write lock for the whole test. All three are told within 1 s of the request; locally they were told within 1 ms.
- The revocation campaign: the `database-lock` scenario with locks of 1, 5, 15, 30 and 60 s, and the 1-second bound is now a check of every timed scenario. Results are in [REGRESSION-RESULTS.md](REGRESSION-RESULTS.md).

### R3: success is answered only once the revocation is durable

`200` is sent only after T3 has completed, or, if the file could not be written, after the database committed the revocation. A revocation answered with success survives any later stop of the daemon, including a killed process or a crash of the system after T4. The answer itself is built from memory (S5), so a revocation that is durable is never answered with an error because the database is busy.

### R4: a restart never undoes a revocation that was answered with success

When the daemon starts, it reads `revocations.pending` before it answers any request. It marks those tokens revoked in memory, writes them to the database, and empties the file once the database holds them all. If the database cannot be written then, the tokens stay revoked in memory and the file is kept. The daemon tries again every minute, and at its next start.

If the file exists but cannot be read, the daemon does not start: it may hold revocations that must not be forgotten. The error names the file.

- `rc4_a_revocation_that_took_effect_survives_a_restart_while_the_database_stays_locked`: the write lock is held through the revocation and the stop. After a restart the token is refused, and the database holds the revocation with the time of the answer. With rc.3's code this test fails: the token is accepted after the restart.
- `rc4_a_revocation_the_database_refuses_is_kept_and_written_after_a_restart`: a trigger makes the database refuse the write with an error that is not a lock. The answer is `200` and the file holds the revocation. After a restart the token is refused and the database holds it.
- The revocation campaign: `failed-write` (lock of 7 s), `refused-write` (trigger), `restart` (stopped during the request) and `killed` (process killed from 8 ms before to 30 ms after the request, with the lock held in every other run). In every run the database agrees with what the daemon does after the restart.
- The revocation campaign's `recovery` scenario, added before publication: the write lock is held so that only the file can record the revocation, and the daemon is killed as soon as it answers `200`. After the restart the token is refused, the database holds the revocation, and a token never revoked keeps exactly its access: let in within its scope, `403 insufficient_scope` outside it. 75 runs on Linux, Windows and macOS, all held ([REGRESSION-RESULTS.md](REGRESSION-RESULTS.md#before-publication-what-an-answer-promises)).

### R5: a revocation that cannot be saved says so

If neither the file nor the database can be written, the answer is `503 revocation_not_saved`. The token is refused from then on while this daemon runs, and its streams have ended. The message says that it would be accepted again after a restart, and asks the user to revoke it again. Repeating the revocation once storage works saves it and answers `200`. This is the conservative recovery policy for a storage failure: Agent Bridge does not claim a durability it does not have, and the token is not released in the meantime.

What the user sees meanwhile, and what is not done for them:

- While the daemon runs, the token is listed as `revoked`, because it is refused. The listing does not say whether the revocation was saved: the `503` answer, whose message the web interface shows, and the error in the log say so.
- Nothing tries to save it later. It is in neither the file nor the database, so the minute's retry of pending revocations does not see it, even once storage works again.
- After a restart, whether the daemon was stopped or killed, the token is listed as `active` and accepted, as the answer said.

Tests:

- `rc4_a_revocation_that_cannot_be_saved_says_so_and_can_be_repeated`.
- The `recovery` scenario: the pending file is replaced by a folder and the database refuses the write. The answer is `503 revocation_not_saved` and the token is refused, its streams told within 3 ms. Then the daemon is killed, or storage is repaired and the daemon stopped. After the restart the token is accepted again and the database does not hold the revocation, as the answer said. Made again, the revocation answers `200` and holds across another kill. A token never revoked keeps exactly its access throughout. 75 runs on Linux, Windows and macOS, all as described.

### R6: repeating a revocation changes nothing

The first revocation time is kept. A repeat answers `200` once the revocation is durable, at once if it already is.

- `rc4_revoking_again_keeps_the_first_revocation`.

### R7: deleting a token revokes it first

Deletion is a durable revocation (R1 to R5) followed by the removal of the row. If the row cannot be removed, the answer is `503 storage_unavailable` and the token stays listed as revoked. The deletion can then be asked again.

- `rc4_a_token_deleted_while_the_database_is_locked_stays_revoked`. With rc.3's code the deleted token is accepted after a restart.

### R8: a request that was never answered promises nothing

If the daemon stops between T1 and T4, the client gets no answer. The revocation may or may not survive. It does if its line reached the file, which happens within milliseconds of T1. The client was not told it succeeded and must repeat the request, as after any lost answer. Making T3 come before T1 would close this window, but the notice would then wait for the disk. S-15 saw the disk of a loaded machine stall for several seconds, so the notice would miss the 1-second bound in the very conditions that revealed FQ2-F01.

### R9: authorization never waits for the database

Authentication, the revocation check and the check before each stream event read memory only. When a token was last used is kept in memory and written at most once a minute. A write that fails is kept for the next one (it was dropped in rc.3).

- The storage campaign checks that a valid token is let in, and a revoked one refused, within 250 ms while the write lock is held for 1 to 60 s.

### R10: adapter credentials are not affected

An adapter run's credential lives in memory, ends with its run, and dies with the daemon. It is never written, so no restart can bring one back (EXT-18).

## Invariants of the database writes

SQLite answers "database is locked" when another connection keeps the write lock past the daemon's 5-second busy timeout, or when a stalled disk keeps the daemon's own connections waiting. A statement or transaction that fails this way changed nothing.

### S1: a request that has done nothing yet fails explicitly

A request whose first write fails, such as creating a token or a session or renaming a session, answers with an error and leaves nothing behind. When the database stayed busy for the 5-second busy timeout, the error is `503 storage_busy` with `Retry-After: 5`; any other storage error is `500 internal`. A request that first waited for a connection (S5) can take about 10 s to say so: the storage campaign saw one such rename on Linux. On macOS, SQLite's own waits stretch on a loaded system, and the campaign measured up to 14.6 s. A client that is told the request failed can trust that nothing was kept, and may repeat it. Test: `rc4_a_request_that_meets_a_locked_database_says_so_and_saves_nothing`. The storage campaign checks this for each request: what was answered as done is in the database, and what failed left nothing (`accepted`, `rejected`).

### S2: a write that records what a request already did waits out a busy database

A session's record after its process was started, and the clearing of its screen after it was stopped for a restart, are retried while the database is busy, for up to 30 s. The retry happens inside the session's lock, so no later change to that session can overtake it. In rc.3 the request failed at once and left the process started or stopped while the record said otherwise.

### S3: what the daemon writes on its own is retried, and never dropped silently

These writes wait out a busy database for up to 120 s, or 5 s once the daemon is stopping:

- the exit of a session, its final screen and the end of its run;
- the start of a run;
- the end of a Git operation;
- supervision events and the notifications they create, as one transaction;
- pending revocations.

A write that gives up is counted in `GET /api/v1/status` under `storage.writes_failed` and logged as an error, with what it was and how long it waited. `storage.writes_retried` counts the attempts that met a busy database. In rc.3 these writes were tried once and dropped with a warning.

- `rc4_a_session_that_ends_while_the_database_is_locked_is_recorded_once_it_is_free`. The program exits while the lock is held, beyond the busy timeout. Once the lock is released, the session is recorded as exited with its code, its run as exited, and its `session_exited` event is in the journal. `writes_failed` is 0 and `writes_retried` is not. With rc.3's code the session stays recorded as running.
- The storage campaign with locks of 1, 5, 15, 30 and 60 s (`background`, `noFailedWrites`).

### S4: only a busy database is retried

Only SQLite's `SQLITE_BUSY` and `SQLITE_LOCKED`, and the pool finding no free connection in time, are retried. Each of these means nothing was written, so a retry cannot make a change twice. Any other error is reported at once, because trying again would not help.

- `a_refused_write_is_not_tried_again`: a trigger refuses the write; it is attempted once and counted as failed.
- `a_write_waits_for_a_lock_held_past_the_busy_timeout`: written once, after the lock is released, never twice.
- The storage campaign's `refused` cycle: the database refuses the end of runs. The daemon counts the write it gave up, never shows the run as ended, and finds it interrupted after a restart.

### S5: retried writes cannot take every connection

At most two of the pool's four connections are held by writes being retried. A request's own write holds a connection for at most the busy timeout, 5 s. When writes waiting for the lock hold all four connections, a read waits for one, until one of those writes succeeds or gives up: about 5 s, longer on a loaded Mac. Nothing on the paths of R1, R2, R3 and R9 reads the database, so authorization, the revocation, its notice and its answer never wait for a connection.

The first runs of the storage campaign ([REGRESSION-RESULTS.md](REGRESSION-RESULTS.md)) found that the answer to a revocation still read the token back from the database, and waited 5 s for a connection when other writes held them all. It is now built from memory.

- `rc4_a_revocation_is_answered_at_once_while_other_writes_wait_for_the_database`: six token creations wait out the lock while a token is revoked; the revocation is answered within 1 s. Before the change it was answered after 5.03 s.

### S6: what waits is bounded

- A retry belongs to one session (under its lock), one Git operation, one revocation, or the event journal's single writer.
- The journal keeps the batch it is writing. Events offered meanwhile wait in its bounded channel and overflow. What does not fit is counted as lost and announced with `events_dropped`, as before.
- When tokens were last used is kept per token, and there are at most 200 tokens.
- No queue grows with the length of an outage.

### S7: a restart reconciles what was given up

Sessions and runs that a stopped daemon left recorded as running are marked interrupted at the next start. This was already true in rc.3.

## What is not guaranteed

- **The answer to a revocation still waits for the disk.** T3 syncs a small file. On a disk that stalls, the `200` waits for it. The effect (T1) and the notice to streams (T2) do not. On a loaded Windows runner, one answer took 2,071 ms while the stream had been told at 0.6 ms. On the published binary, 4 answers of 3,245 took more than 1 s on a hosted Windows runner, the longest 2,697 ms; each token was refused within 2.4 ms, and its streams told within 1.6 ms, apart from the client that reads nothing on purpose ([PUBLICATION.md](PUBLICATION.md#campaigns-on-the-published-binaries)).
- **Reads can wait for a connection.** When writes waiting out a lock hold all four connections, a read of the internal API waits for one, about 5 s, and a request's write can take about 10 s to answer `503 storage_busy`, up to 15 s on a loaded Mac (S1, S5). Authorization and revocation read no database and do not wait.
- **Some writes still have no retry and no counter.** Each is made again later instead:
  - the periodic save of the screens of running sessions, every 15 s;
  - the extension of a browser sign-in, which is kept in memory and written at the next extension;
  - the state of the built-in adapters, refreshed when the daemon starts;
  - the removal of old supervision records, every 5 minutes.
- **A record can stay stale after a long outage.** If a write of S2 still fails after 30 s, the request answers an error while its process is started or stopped. The record is corrected by the next write to that session, or by the next start.
- **Going back to an earlier version.** v1.0.0-rc.3 and v0.5.1 do not read `revocations.pending`. A revocation that the database never received before such a downgrade would be lost. That needs the database to have refused the write through the revocation's whole life. The [compatibility policy](../compatibility-policy.md#data) asks that `revocations.pending` be absent or empty before going back, and says how to empty it. The schema is still version 5, so going back needs no restore.
