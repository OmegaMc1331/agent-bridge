# Final Qualification II findings

Every defect, limitation and surprise met in Final Qualification II, with its evidence. Severity: **Critical** (blocks a stable release), **High**, **Medium**, **Low**, **Info**. Type: **PRODUCT_DEFECT**, **TEST_DEFECT**, **INFRASTRUCTURE_FAILURE**, **DOCUMENTATION_MISMATCH**, **KNOWN_LIMITATION**, **UNCONFIRMED_RISK**, **QUALIFICATION_BLOCKER**. Findings of earlier phases keep their identifiers; those still open are listed at the end.

| ID | Severity | Type | Summary | Status |
|---|---|---|---|---|
| FQ2-F01 | Medium | PRODUCT_DEFECT | A revoked token is refused at once, but its open streams are told only once the revocation is written to the database: under a slow write, later than "at once" and than the 1-second bound of S-14 and S-15 | Open; confirmed on Windows and Linux; caused the S-15 revocations of 1.07, 1.17 and 1.49 s with the test running |
| FQ2-F02 | Medium | PRODUCT_DEFECT | When the revocation cannot be written (write lock held over the 5-second busy timeout), the API answers 500, the token stays refused until the daemon restarts, and is accepted again after it | Open; 10 of 10 on Windows and Linux |
| FQ2-F03 | Info | DOCUMENTATION_MISMATCH | `public-contracts.md` names the hook command `agent-bridge hook <adapter>`; it is `agent-bridge adapter hook <adapter>` | Fixed in the documentation (`public-contracts.md`) |
| FQ2-F04 | Low | TEST_DEFECT | The Claude Code series expected a `turn_started` for every turn; after an interrupted turn the state is already "turn running" and the adapter protocol records nothing for it, as documented | Fixed in the harness; the series run again |
| FQ2-F05 | Medium | PRODUCT_DEFECT | When SQLite stays locked longer than the 5-second busy timeout (a storage stall), requests that write answer `500`, and records written in the background are dropped with a warning, not retried: a run's start and end, its final screen, a session's exit, when tokens were used | Open; seen in S-15 on Windows (run 1) |
| FQ2-F06 | High | INFRASTRUCTURE_FAILURE | Windows servicing on the hosted `windows-latest` runner (Windows Update, the Modules Installer, DISM, a Defender signature update) takes the processor and the disk at about 1 h 51 min and 3 h 52 min into a job, so S-15's four hours without error cannot be met there | Open; blocks FQ-AC30 on hosted Windows runners |
| FQ2-F07 | Low | TEST_DEFECT | S-15's run cycle tested the previous run's credential even when the restart had failed, and reported a valid credential of a run that had not ended as "ended run credential answered 202" | Fixed in the harness (`4db9ea3`) |
| FQ2-F08 | Medium | KNOWN_LIMITATION | In Playwright's WebKit on macOS Intel, a first page load sometimes stalls inside the browser after its network process has received Agent Bridge's complete answer | Open; localised, cause in WebKit unknown |
| FQ2-F09 | Low | QUALIFICATION_BLOCKER | The Claude Code series stopped at 37 of the 100 authorised turns: the 37th was refused by the account's usage limit (429) | Open; the remaining turns need the maintainer's decision and quota |

## FQ2-F01: a revoked stream is told after the database write

- **Identifier:** FQ2-F01.
- **Description:** revoking an integration token sets a flag that makes every later request with it fail at once (`401 token_revoked`), then writes `revoked_at` to the database, then announces the revocation to the token's open event streams. A stream that receives no other event between those moments learns of the revocation only after the write.
- **Severity:** Medium (raised from Low: S-15 on Windows shows the condition, a slow write, during ordinary operation of the machine). **Type:** PRODUCT_DEFECT against the documented "at once" (first recorded as a documentation mismatch; whether the product or the documentation changes is the maintainer's decision).
- **Affected platform:** all; seen on Windows and Linux. **Affected component:** `crates/bridge-daemon/src/integrations/mod.rs` (`revoke_token`, line 292: the flag, then `database.revoke_token`, then `announce_revocation`; `delete_token`, line 302, announces before its write), `crates/bridge-daemon/src/integrations/stream.rs` (`interrupted`).
- **Product version:** v1.0.0-rc.3 (and every earlier version with event streams).
- **Reproduction:** `scripts/revocation.mjs --scenario database-lock --lock-ms 1500`: another connection holds SQLite's write lock from just before the revocation for 1.5 s.
- **Expected:** [api-authentication.md](../api-authentication.md) and [event-stream-security.md](../event-stream-security.md): "Revoking a token takes effect at once: the next request gets 401 token_revoked, and every event subscription open with it receives token_revoked and ends"; "revocation wakes every stream of the token".
- **Actual:** the token is refused within about 1 ms; the stream is told when the lock is released and the write ends (about 1,520 ms), unless another event of the daemon wakes it earlier. No event is handed to the stream after the refusal in any run (each event is checked against the revocation before it is sent). Measured on runners in FQ2-Q02 ([RESULTS.md](RESULTS.md#fq2-q02-sse-revocation)).
- **Evidence:**
  - **The revocation campaign**, run [49415077759](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415077759). With the lock held 1.5 s, streams were told after 1,528 ms (P50) on Windows and 1,531 ms on Linux: 47 and 48 of 50 over 1 s, the rest woken early by other events.
  - **S-15 on Windows**, runs [49415068658](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415068658) (1,074.4 ms, the daemon's `UPDATE integration_tokens SET revoked_at` taking 1.09 s) and [49415073302](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415073302) (1,486.3 ms). In both, the harness was running and the processor 15–19 % busy while DISM wrote to the disk.
  - **rc.3's qualification**: the 1.17 s of [49176887068](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49176887068), in a run with writes of 2.3–3.3 s.
- **Root cause:** the announcement to the streams is made after the database write, not when the flag is set; a stream with no expiry has nothing else that wakes it.
- **Release impact:**
  - **Security holds:** nothing is delivered after the refusal (about 41,000 events offered after it, none reached), and the token is refused at once.
  - **The delay:** the notice and the end of the stream can be late by the duration of a database write, which on a loaded machine reached 2–22 s in S-15.
  - **The bound:** the 1-second bound of S-14 and S-15 is not changed. These revocations are over it, and S-15 fails on them.
  - **FQ-AC10** is PARTIAL because of this finding.
- **Proposed resolution:** either announce the revocation as soon as the flag is set (a product change, on a separate branch, needing a decision), or document that a stream is told once the revocation is recorded.
- **Required requalification:** if the product changes: the revocation campaign on Windows and Linux, the EXT and HARD revocation tests, S-14 and S-15 on the five targets.
- **Status:** open.

## FQ2-F02: a revocation that cannot be written

- **Identifier:** FQ2-F02.
- **Description:** if writing `revoked_at` fails, because another connection holds the database's write lock for longer than the daemon's 5-second busy timeout, `POST /api/v1/integration-tokens/{id}/revoke` answers `500`. The in-memory flag is already set, so the token stays refused while the daemon runs; its quiet streams are not told until some other event; after a restart the token is accepted again, since nothing was recorded. Revoking it again once the database is free succeeds.
- **Severity:** Medium. It needs the write lock held for over 5 s by another program, or a disk that stalls that long. S-15 on Windows shows that such stalls happen on an ordinary machine: writes failed on "database is locked" for 50 s in run 1. The owner is told the revocation failed, and the token list shows the token active. **Type:** PRODUCT_DEFECT.
- **Affected platform:** all. **Affected component:** `revoke_token`.
- **Product version:** v1.0.0-rc.3.
- **Reproduction:** `scripts/revocation.mjs --scenario failed-write` (lock held 7 s).
- **Expected:** a revocation either holds, across restarts, or is reported as not done with the token still usable — not "refused now, accepted after a restart".
- **Actual:** in 10 of 10 runs on Windows and on Linux:
  - `500 internal` after 5.0–5.4 s;
  - while the daemon runs, the token is refused and `revoked_at` is empty;
  - **after a restart, the token is accepted (`200`)**;
  - when the revocation is asked again, the token is revoked for good.

  Details in [RESULTS.md](RESULTS.md#fq2-q02-sse-revocation).
- **Evidence:** run [49418978439](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49418978439), harness `2622985`, published rc.3 binaries `edea59cf…` and `a0eb29ac…`.
- **Root cause:** the flag is set before the write and not cleared when the write fails.
- **Release impact:** the documented behaviour of a failed request (`500`) is to retry; a retry succeeds. A user who does not retry has a token that works again after the next restart.
- **Proposed resolution:** product change on a separate branch (write first, or clear the flag on failure, or retry the write), needing a decision; meanwhile, document that a revocation answered with an error must be repeated.
- **Required requalification:** as FQ2-F01.
- **Status:** open.

## FQ2-F03: the hook command's name in the public contracts

- **Identifier:** FQ2-F03.
- **Description:** the inventory of [public-contracts.md](../public-contracts.md) lists `agent-bridge hook <adapter>` as a stable contract and links to developing-an-adapter.md, which does not describe it. The command is `agent-bridge adapter hook <adapter>` (and `agent-bridge adapter notify <adapter>`), as [PUBLIC-CONTRACT-FREEZE.md](../final-qualification/PUBLIC-CONTRACT-FREEZE.md) and [agent-integrations.md](../agent-integrations.md) say; `agent-bridge hook` is refused (`unrecognized subcommand`) by the published binary.
- **Severity:** Info. **Type:** DOCUMENTATION_MISMATCH.
- **Affected platform:** all. **Affected component:** documentation.
- **Product version:** v1.0.0-rc.3.
- **Reproduction:** `agent-bridge hook --help` and `agent-bridge adapter --help` with the published Windows binary.
- **Expected:** one name in every document. **Actual:** two.
- **Evidence:** the commands above; `docs/public-contracts.md:25`.
- **Root cause:** the inventory was not updated when the command was named.
- **Release impact:** none on the product; the stable contract's name must be right before 1.0.0.
- **Proposed resolution:** correct the inventory row (documentation only): done on this branch, the row now names `agent-bridge adapter hook <adapter>` and `agent-bridge adapter notify <adapter>` and links to agent-integrations.md.
- **Required requalification:** none.
- **Status:** fixed in the documentation.

## FQ2-F04: the Claude Code series expected a turn start after an interruption

- **Identifier:** FQ2-F04.
- **Description:** the first attempt of step 2 of FQ2-Q03 stopped at its 8th turn in series with "no turn_started". That turn followed an interrupted one. Claude Code runs no hook on an interruption, so the state stays "turn running" ([agent-integrations.md](../agent-integrations.md)); the next prompt's `UserPromptSubmit` hook ran (status 0 in Claude Code's hook log) and sent `turn_started`, which changes nothing, so the daemon answered `unchanged` and recorded nothing, as the [adapter protocol](../adapter-protocol.md) documents ("Valid, but it changed nothing (the same state again), so nothing was recorded"). The turn's approval, its end (`turn_completed`) and its file were right.
- **Severity:** Low. **Type:** TEST_DEFECT.
- **Affected platform:** Windows (where the series ran). **Affected component:** `scripts/agent-turns.mjs`.
- **Product version:** v1.0.0-rc.3, Claude Code 2.1.347.
- **Expected (of the harness):** to accept a turn without `turn_started` when the state before it was "turn running" and its `UserPromptSubmit` hook ran with status 0. **Actual:** it required the event.
- **Evidence:** the step's metadata (turn 8: events `agent_approval_requested`, `agent_approval_resolved`, `agent_turn_completed`; hooks `UserPromptSubmit` 0, `PostToolUse` 0, `PermissionRequest` 0, `PostToolUse` 0, `Stop` 0; state before `turn_running`), as printed when the step ended; its result file, kept on the maintainer's PC, was lost when the system cleared the session's temporary folder (2026-12-15 to 19); the daemon's unit test `duplicates_stale_events_and_unchanged_states_are_not_recorded`.
- **Root cause:** the harness's check, written before the documented `unchanged` answer was taken into account.
- **Release impact:** none on the product. What a user sees: after an interrupted Claude Code turn, the next turn adds no "turn started" event to the journal, while the state shown, "turn running", is right; [agent-integrations.md](../agent-integrations.md) says the state stays "turn running" "until the next event (a new prompt, …)", which could be read as a new prompt adding an event.
- **Proposed resolution:** harness fixed (the check above); the agent-integrations sentence could say that a new prompt keeps the state and adds no event.
- **Required requalification:** step 2 of FQ2-Q03 run again with the fixed harness, inside the maintainer's budget of 100 turns.
- **Status:** fixed in the harness.

## FQ2-F05: writes lost when the database stays locked

- **Identifier:** FQ2-F05.
- **Description:** while another connection holds SQLite's write lock for more than the daemon's 5-second busy timeout, every write the daemon tries fails with "database is locked". A write made for a request makes the request answer `500 internal`. That covered creating a token, and creating or deleting a session. A write made in the background is logged as a warning and dropped, not retried. That covered when tokens were last used, the start and the end of a run, a run's final screen, and a session's exit.
- **Severity:** Medium. **Type:** PRODUCT_DEFECT (a robustness defect; no data already written is damaged).
- **Affected platform:** all (seen on Windows). **Affected component:** `crates/bridge-daemon/src/supervision/mod.rs` (`could not record the run`, `could not record the end of a run`), `crates/bridge-daemon/src/sessions.rs` (`could not save the final terminal state`, `could not record the session exit`), the integration API's writes; the pool (busy timeout 5 s, 4 connections, WAL).
- **Product version:** v1.0.0-rc.3 (the same code in earlier versions).
- **Reproduction:** S-15 on a hosted Windows runner while it services itself (FQ2-F06); in a controlled way, `scripts/revocation.mjs --scenario failed-write` holds the lock 7 s (it shows the revocation case, FQ2-F02).
- **Expected:** a request that cannot be written fails with an error the client can retry (as it does). A record the daemon writes on its own is either kept until it can be written, or its loss is visible. A session that has exited is not left recorded as running.
- **Actual (run 1, [49415068658](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415068658)):**
  - At 03:05:08 UTC (14,227 s) a `SELECT` had taken 15.5 s and an `INSERT INTO sessions` 22.7 s.
  - From then until 03:05:57, each write waited about 5.5 s and failed: 8 token creations answered `500`, as did a session `DELETE` and a session `POST`.
  - The daemon logged that it could not record a run's start, nor its end, nor its final terminal state, nor the session's exit (session `79b3…`), nor when tokens were used.
  - The disk was 0 % idle while DISM serviced Windows.
  - Run 2 met slow writes (34 over 1 s), all within the timeout, and had no such error.
- **Evidence:** the daemon warnings in each run's `s15-windows-latest.json`; the sampler's `system-s15-windows-latest.jsonl` in the same artifact.
- **Root cause:** a 5-second wait for the lock, with no retry of background writes. When a session's exit is not recorded, its row keeps the status it had, which is corrected only at the next daemon start (sessions of a previous run are marked interrupted).
- **Release impact:**
  - **What is not affected:** events lost (none in either run), memory, handles, security.
  - **What is affected:** the history and states shown after a storage stall of more than 5 s can be incomplete or stale until a restart; API calls in that window fail with `500`.
  - **Earlier fix:** v1.0.0-rc.1 fixed one cause of such errors, the replacement of connections (N-13).
  - **What remains:** a stall of the disk itself still produces them.
- **Proposed resolution:** product change on a separate branch, needing a decision: retry background writes until they succeed, or queue them; consider a longer busy timeout for background writes. Otherwise, document that a storage stall of more than 5 s fails requests and may lose history.
- **Required requalification:** if the product changes: the storage and supervision tests, the revocation campaign (`failed-write`, `database-lock`), S-14 and S-15 on the five targets.
- **Status:** open.

## FQ2-F06: Windows servicing during S-15 on the hosted runner

- **Identifier:** FQ2-F06.
- **Description:** on the hosted `windows-latest` runner, Windows services itself twice during a four-hour job: at about 1 h 51 min to 2 h 00 min, and at 3 h 52 min to 4 h 01 min. Each time it takes most of the processor and the disk, and the machine stalls for up to about a minute. Every error of the two S-15 runs of this phase falls in the second period; the first period caused stalls only.
- **Severity:** High for the qualification (it blocks FQ-AC30 on these runners); none for the product. **Type:** INFRASTRUCTURE_FAILURE.
- **Affected platform:** hosted GitHub Windows Server 2025 runners. **Affected component:** the test infrastructure.
- **Product version:** independent of it: published rc.2 and rc.3 alike.
- **Reproduction:** S-15 for 240 minutes on `windows-latest` with `scripts/windows-sampler.ps1`.
- **Expected:** a machine that runs only the test.
- **Actual:**
  - **First period:** `svchost` up to a whole core, `MpSigStub` (Defender's signature update), `TiWorker` (the Windows Modules Installer) up to 1.4 cores, and `MsMpEng` reading 40 MB/s. `WindowsUpdateClient` event 20 ("installation failure") was logged at that moment in both runs.
  - **Second period:** `msiexec`, `TiWorker`, `wuaucltcore` (the Windows Update client) with up to 3.4 of 4 cores, and `DismHost` with `wimserv` writing up to 151 MB/s. The disk was 0 % idle for about a minute. The sampler, which takes a sample every 5 s, went 34 and 47 s without one, and the harness stopped for 16 s.
  - **Both runs:** they started at the same minute on different runners and saw the same periods.
  - **Defender's real-time protection** was off.
- **Evidence:** `system-s15-windows-latest.jsonl` of runs [49415068658](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415068658) and [49415073302](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415073302). The six earlier Windows runs had their stalls in the same periods: five of six around 6,790–6,960 s, and [49176887068](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49176887068) also at 3 h 50–3 h 59 min. That is consistent with this finding; it is not proven for those runs, which recorded no counters.
- **Root cause:** the runner image's own maintenance, scheduled from the machine's start, outside the test's control.
- **Release impact:** none directly. But the product's behaviour under such a stall is part of the result: FQ2-F01 and FQ2-F05 are real defects, shown by it.
- **Proposed resolution:** run S-15 on Windows on a machine whose updates and maintenance are paused for the run (a self-hosted or larger runner, or the maintainer's machine, by decision). If the maintainer agrees, also try a hosted run that first disables the Windows Update and Modules Installer services: that would be a change of the test environment, and it would be reported as one.
- **Required requalification:** S-15 on Windows, four hours, on such a machine.
- **Status:** open.

## FQ2-F07: S-15 tested a credential whose run had not ended

- **Identifier:** FQ2-F07.
- **Description:** every minute, S-15 restarts the observed session's run, then checks that the previous run's credential is refused. It did not check the restart's answer. In run 1 the restart answered `500`: its first write, at 03:05:30 UTC, failed on the lock (FQ2-F05). The run therefore did not end, and its credential, still valid, was accepted (`202`). The harness reported this as "ended run credential answered 202".
- **Severity:** Low. **Type:** TEST_DEFECT.
- **Affected platform:** all. **Affected component:** `scripts/endurance.mjs`.
- **Product version:** v1.0.0-rc.3.
- **Expected (of the harness):** to report the failed restart as the error, and to test the credential only after a restart answered `200`.
- **Actual:** the credential was tested anyway; the failure was misnamed.
- **Evidence:**
  - **The timeline:** the restart's failed write at 03:05:30, which is 14,248 s on the harness's clock (start 23:08:02 UTC, derived from two other errors and their log lines). The harness then waits at most 20 s for a new run's credential, and the error came at 14,269 s.
  - **The daemon log:** it records no exit of that run.
  - **The code:** the restart's first write is the session's status, an `INSERT … ON CONFLICT` on `sessions`.
- **Root cause:** a missing check in the harness.
- **Release impact:** none on the product. The error still counts (`noErrors`); it was the failed restart, already counted under FQ2-F05.
- **Proposed resolution:** fixed in `4db9ea3`: a restart that does not answer `200` is reported as "run cycle: restart answered …", and no credential is tested.
- **Required requalification:** none of its own; the next S-15 runs use the fix.
- **Status:** fixed in the harness.

## FQ2-F08: a first page load that stalls inside WebKit on macOS Intel

- **Identifier:** FQ2-F08.
- **Description:** in Playwright's WebKit 27.2 on the hosted macOS Intel runner, a first page load sometimes never completes within 60 s. Agent Bridge has already answered the request in full, and WebKit's network process has received the answer.
- **Severity:** Medium. A page that does not load in a browser listed as tested. The next load, in a new browser, succeeded every time; a reload in the same page was not tested. **Type:** KNOWN_LIMITATION. It is localised outside Agent Bridge. It stays open while its cause inside WebKit is unknown.
- **Affected platform:** macOS Intel, Playwright's WebKit; not seen in Safari (0 of 100), Chromium (0 of 150), Firefox (0 of 150), or WebKit on Apple silicon (0 of 150). **Affected component:** the browser; Agent Bridge's HTTP answer was complete.
- **Product version:** v1.0.0-rc.3 (also seen with rc.2's code).
- **Reproduction:** `scripts/first-navigation.mjs --engine webkit --modes cold:300` on `macos-15-intel`.
- **Expected:** every load completes.
- **Actual:** 1 of 300 cold loads in this phase, and none of the other 1,050 WebKit loads on that runner (browser kept open, new context, new page, IPv4 only, a page without scripts, 300 against a server that is not Agent Bridge, too few to tell the servers apart); 6 of 450 in rc.3's campaigns; 1 of 100 with rc.2. TCP headers of the failed load: request sent at 850.7 ms, the whole 1,238-byte answer at 853.4 ms, the client socket's receive queue empty, no further request for 59 s, the connection reset when the browser closed. Details in [RESULTS.md](RESULTS.md#fq2-q04-webkit-on-macos-intel).
- **Evidence:** run [49415899957](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415899957), artifact `navigation-macos-15-intel-webkit-0`.
- **Root cause:** inside WebKit, between the network process and the page process; not established further.
- **Release impact:** FQ-AC20 stays PARTIAL. The documented known issue in [platform-support.md](../platform-support.md) now has its localisation.
- **Proposed resolution:** the maintainer decides whether the known issue, as documented, is acceptable for 1.0.0. Removing WebKit or Safari from the support scope is the maintainer's decision only; it is not proposed here. A report to WebKit with the TCP evidence is possible.
- **Required requalification:** none if it stays documented. If a WebKit update changes it, the same navigation campaign.
- **Status:** open.

## FQ2-F09: the Claude Code series stopped by the account's limit

- **Identifier:** FQ2-F09.
- **Description:** step 3 of FQ2-Q03 stopped at its second turn in series. Claude Code received `429 rate_limit` from its API 0.4 s after the prompt, ran its `StopFailure` hook, and Agent Bridge reported `turn_failed`, as it should. The plan stops at the first failure, and continuing would have used up the account's quota again. So 37 of the 100 authorised turns were used.
- **Severity:** Low. **Type:** QUALIFICATION_BLOCKER (the account's usage limit, not a product defect).
- **Affected platform:** Windows (the PC). **Affected component:** none of the product.
- **Product version:** v1.0.0-rc.3, Claude Code 2.1.347.
- **Reproduction:** not applicable.
- **Expected (of the plan):** up to 100 turns. **Actual:** 37, of which 36 right and 1 refused by the account.
- **Evidence:** Claude Code's session metadata for the step's folder (first and last times, the `rate_limit` entries), on the PC; the step summaries in [RESULTS.md](RESULTS.md#fq2-q03-claude-code).
- **Root cause:** the account's usage limit, reached by this phase's own work on 2026-12-14.
- **Release impact:** FQ-AC14 stays PARTIAL. The behaviour seen was right in every turn, but the planned sample was not reached.
- **Proposed resolution:** with the maintainer's decision and quota, the remaining 63 turns with the same command (`--series 61`, then the interruption).
- **Required requalification:** that run.
- **Status:** open.

## Findings of earlier phases still open

| ID | Summary | What this phase did |
|---|---|---|
| FQ-F06 | Once, Claude Code 2.1.346 reported the `Stop` hook as failed and no `turn_completed` arrived | FQ2-Q03: every turn's hooks recorded from Claude Code's own log; no `Stop` hook failed in 31 turns that ran to their end with 2.1.347 (rate below 9.2 % at 95 %), cause still not established ([RESULTS.md](RESULTS.md#fq2-q03-claude-code)) |
| FQ-F16 | A moved terminal view behind in WebKit (fixed in rc.3, relying on xterm.js 6.0.0's internals) | xterm.js checked pinned at exactly 6.0.0 in `web/package.json` and the lock file |
| FQ-F17 | Git processes counted after S-15's idle period on macOS Intel | Not re-run in this phase (S-15 ran on Windows only) |
| The first page load in WebKit on macOS Intel (rc.3 audit) | Sometimes never loaded | Localised: FQ2-F08 |
| One late revocation on Windows (rc.3 qualification) | 1.17 s with the test running, cause not established | Cause established: FQ2-F01 |
| FQ-F20 | An empty search count, once, in WebKit | Not looked at in this phase |
