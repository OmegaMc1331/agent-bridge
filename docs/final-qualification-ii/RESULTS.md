# Final Qualification II results

Every result of this phase with its evidence. The product is v1.0.0-rc.3 ([BASELINE.md](BASELINE.md)): runner jobs use the published binaries, checked against `SHA256SUMS`; the PC uses the published Windows executable (`edea59cf…`). Harness commits are named with each result. Local trials of a harness are not evidence and are not counted.

## FQ2-Q01: Windows endurance

**Result: both runs FAIL.** The failures fall inside two periods in which Windows servicing on the runner (Windows Update, the Windows Modules Installer, DISM, a Defender signature update) took the processor and the disk. In those periods Agent Bridge made three kinds of mistake. It told some streams of a revocation late, because the notice waits for the database write (FQ2-F01). It answered `500`, and wrote nothing for some changes, while SQLite stayed locked longer than its 5-second busy timeout (FQ2-F05). And it lost echoes while the harness itself was stopped. FQ-AC30 stays PARTIAL.

| | Run 1 | Run 2 |
|---|---|---|
| Run | [49415068658](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415068658) | [49415073302](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415073302) |
| Product | published v1.0.0-rc.3, `agent-bridge.exe` `edea59cf…` | the same |
| Harness | `a7b0b65` (instrumentation of `e21db56`) | the same |
| Runner | hosted `windows-latest`, Windows Server 2025 (10.0.26100), AMD EPYC 7763, 4 cores, 16 GiB, Node 24.23.0 | the same |
| Command | `gh workflow run qualification.yml --ref final-qualification-ii -f jobs=extended-endurance -f extended_targets=windows-latest -f release=v1.0.0-rc.3`: `scripts/endurance.mjs --scenario S-15 --minutes 240 --probe-seconds 1`, S-15's load unchanged, with `scripts/windows-sampler.ps1` | the same |
| Real duration | job 2026-12-14 23:02:35 → 2026-12-15 03:15:36 UTC; load 240 min, then the idle period, until 14,814 s | job 23:02:33 → 03:15:06 UTC; until 14,777 s |
| Failed checks | `noErrors` (67 errors), `noLostEchoes` (53) | `noErrors` (45 errors), `noLostEchoes` (40) |
| Passed checks | `noLostEvents` (2,926,516 events delivered, none lost), `nothingRelaunched`, `resourcesReleased`, `tokensBounded`, `memoryBounded` (peak 91.7 MiB), `handlesBounded`, `noLeftovers` | the same (2,936,417 events, peak 94.1 MiB) |
| Activity | 11,596 tokens revoked, 32 expired; 675,249 keystrokes; 1,094 sessions created and deleted; 238 runs restarted; 4 daemon restarts (stop, kill), 0.7–1.7 s each, none relaunched by itself | 11,656 revoked, 32 expired; 676,052 keystrokes; 1,100 sessions; 238 runs; 4 restarts, 0.7–1.4 s |
| Latencies p50 / p99 / max | revocation told 1.2 / 49.5 / 7,027 ms; echo 2.1 / 40.2 / 12,691 ms; health probe 0.8 / 41 / 7,012 ms | 1.1 / 52 / 12,192 ms; 1.9 / 42.2 / 15,261 ms; 0.8 / 42.2 / 12,188 ms |

### Each error, with what the machine was doing

All times are seconds from the start of the run. Machine counters come from the sampler (every 5 s; process shares and disk transfers every 30 s); daemon warnings come from the run's results.

| Run | At | Error | Machine and daemon at that moment | Attribution |
|---|---|---|---|---|
| 1 | 14,210 | A revocation told after 1,074.4 ms | Harness not stopped, processor 18.8 % busy; the daemon's `UPDATE integration_tokens SET revoked_at` took 1.09 s; DISM servicing (`DismHost`, `TiWorker`), the disk 26–52 % idle | FQ2-F01 on a slow disk |
| 1 | 14,227 | Harness stopped for 16.1 s | A `SELECT` of 15.5 s and an `INSERT` of 22.7 s, then for 50 s every write waits 5.5 s and fails, "database is locked"; disk 0 % idle (queue 2) at 14,231 and 14,262 s | Storage stall caused by servicing |
| 1 | 14,233–14,282 | 8 token creations answered `500` (one every 6–10 s); a session `DELETE` (14,259) and a session `POST` (14,275) answered `500` | The same 50 s; the daemon also could not record when tokens were used, nor a run's start and end, nor its final screen, nor a session's exit | FQ2-F05 |
| 1 | 14,269 | "Ended run credential answered 202" | The restart before it answered `500` (its first write, at 03:05:30 UTC, failed on the lock), so the run had not ended and its credential was still valid; the harness tested that credential anyway | FQ2-F07 (test defect, fixed in `4db9ea3`) |
| 1 | 14,352 | A revocation told after 7,027 ms | `wuaucltcore` (the Windows Update client) using 3.4 of the 4 cores; harness stopped 5.1–5.8 s at a time | Machine saturated |
| 1 | 14,352–14,358 | 53 keystrokes with no echo within 10 s | The same seconds; the harness's own 10-second clock includes its 5.7 s stops | Machine saturated; whether the daemon was late too is not separable |
| 1 | 14,362 | Session `DELETE` answered `409 session_active` | The `short` profile's `exit 0` had not ended 3 s after starting while the processor was taken; the answer is the documented one | Test timing under saturation |
| 2 | 14,118 | A revocation told after 1,146.9 ms | Harness stopped for most of it | Harness stopped |
| 2 | 14,125 | A revocation told after 3,571 ms | Machine saturated (DISM) | Machine saturated |
| 2 | 14,150 | A revocation told after 1,486.3 ms | Harness not stopped, processor 14.7 % busy; `DismHost` 116 % of a core and `wimserv` writing 25 MB/s, disk 44 % idle, queue 2 | FQ2-F01 on a slow disk |
| 2 | 14,176 | Harness stopped for 16.4 s | Disk 0 % idle at 14,175 s; the sampler's 5-second rhythm slipped to 33 s | Storage stall caused by servicing |
| 2 | 14,255 | A revocation told after 12,191.7 ms; 40 keystrokes with no echo within 10 s (14,255–14,260) | `wuaucltcore` 1.5–2 cores; harness stopped 5.3–6.5 s at a time; the sampler itself 39–47 s late | Machine saturated |
| 2 | 14,263 | Session `DELETE` answered `409 session_active` | As in run 1 | Test timing under saturation |

Run 2 had no "database is locked": its slowest moments gave 34 slow statements and 11 slow waits for a connection, all within the 5-second timeout.

### What took the runner

Both runs started at 23:08 UTC on separate runners. Both saw the same two periods at the same times. Outside those periods neither run had an error.

- **1 h 51 min to 2 h 00 min (about 6,640–7,200 s).** `svchost` used up to a whole core, `MpSigStub` (Defender's signature update) 32–56 %, and `TiWorker` (the Windows Modules Installer) up to 1.4 cores. `MsMpEng` read 40 MB/s. The disk was down to 19–29 % idle, with up to 7,191 pages/s. The system log recorded `WindowsUpdateClient` event 20 ("installation failure") at 01:00:55 UTC in run 1 (6,767 s) and three times at 01:00:14–15 UTC in run 2. The harness was stopped for at most 1.0 s (run 1) and 5.9 s (run 2). No error in either run.
- **3 h 52 min to 4 h 01 min (about 13,950–14,480 s).** First `msiexec`, then `TiWorker`, then `wuaucltcore` with up to 3.4 cores, then `DismHost` with up to 1.2 cores and `wimserv`, writing up to 58 MB/s and later 151 MB/s. The disk was 0 % idle for about a minute. The sampler, which takes a sample every 5 s, went 34 s (run 1) and 47 s (run 2) without one. Every error of both runs falls in this period.
- **Defender.** Its real-time protection was off on the runners (sampler's first record). Its signature update still ran.

### The six earlier runs, analysed again

The earlier runs have no machine counters, so what took the runner then is not recorded. Their stalls fall in the same two periods, though. [49144614152](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49144614152) failed at 115 min (6,900 s). [49176887068](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49176887068) had its 1.17 s revocation at 1 h 48 min, and its 110-second stall, 36 lost echoes and other errors at 3 h 50 min to 3 h 59 min. [49205292399](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49205292399), the published rc.2, failed in the first period. [49205289462](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49205289462), [49205296215](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49205296215) and [49205299218](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49205299218) passed with stalls of the harness of up to 6.2, 8.9 and 2.7 s, in the same periods, that met no revocation.

Five of the six earlier runs had their longest stalls around 6,790–6,960 s. That is consistent with the servicing seen in the two new runs, without proving it for them. What these runs establish:

- **The infrastructure.** S-15's requirement of no error in four hours cannot be met on a hosted Windows runner that services itself during the run. This is not inferred from a later run passing: the sampler names the processes. It holds for rc.2 and rc.3 alike (FQ2-F06).
- **The product.** Agent Bridge's own behaviour in those minutes is part of the result. A revocation's notice waits for a slow write (FQ2-F01). A write blocked for more than 5 s fails, its request answers `500`, and some records are lost (FQ2-F05). It lost no event, and no token was let in after its revocation.
- **What would close FQ-AC30.** S-15 on Windows on a machine whose servicing is paused for the run. Separately, FQ2-F01 and FQ2-F05 are fixed or documented.

## FQ2-Q02: SSE revocation

**Result.** Every check held on both systems: no event offered after the refusal reached a stream (about 41,000 offered, none reached), the token was refused once the revocation was answered, every stream was told, and there were no errors. Against the 1-second bound for telling a stream, measured and not changed:

- quiet: 0 of 1,000 over on either system;
- load: 1 of 1,000 over on Windows (machine saturated), 0 of 1,000 on Linux;
- database lock: 95 of 100 over, which reproduces FQ2-F01;
- slow consumer: 100 of 100 over, by design (the notice waits for the reader to resume).

A revocation whose write fails is lifted again at the next restart (FQ2-F02).

| | Windows | Linux x64 |
|---|---|---|
| Run | [49415077759](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415077759), job "Revocation stages (windows-latest)" | the same run, "Revocation stages (ubuntu-latest)" |
| Product | published v1.0.0-rc.3, `edea59cf…` | published v1.0.0-rc.3 (`x86_64-unknown-linux-gnu` archive `fd7afca5…`), binary `a0eb29ac…` |
| Harness | `a7b0b65`, `scripts/revocation.mjs` | the same |
| Runner | Windows Server 2025 (10.0.26100), AMD EPYC 9V74, 4 cores, 16 GiB, Node 24.23.0 | Ubuntu, Linux 7.0.0-1020-azure, AMD EPYC 9V45, 4 cores, 15.6 GiB, Node 24.22.3 |
| Command | `gh workflow run qualification.yml --ref final-qualification-ii -f jobs=revocation -f release=v1.0.0-rc.3` | the same |
| Real duration | 23:02:39 → 23:29:56 UTC, 2026-12-14 | 23:02:39 → 23:26:10 UTC |

**Stages.** Every revocation is timed from the moment it is asked (T0). T2 is when the token is first refused: the last request let in was sent before T0 in every run. T3 is when another reader sees `revoked_at` written. T1 is when the revocation is answered. T7 is when the stream receives `token_revoked`, and the connection closes right after it. The stages inside the daemon (the announcement, the stream woken, the notice written to the socket) cannot be seen from outside the published binary, which is not instrumented. T7 bounds them.

Told (T7) in milliseconds, P50 / P95 / P99 / max, and the number over 1 s:

| Scenario | Runs | Windows | Over | Linux x64 | Over |
|---|---|---|---|---|---|
| quiet | 1,000 | 0.6 / 0.8 / 1.1 / 12.3 | 0 | 0.4 / 0.7 / 2.8 / 14.3 | 0 |
| load (all below at once, API readers, sessions created and deleted) | 1,000 | 0.6 / 1.1 / 20.6 / 2,192.4 | 1 | 2.5 / 6.1 / 11.3 / 25.8 | 0 |
| events (agent events offered all the time) | 200 | 0.7 / 1.0 / 1.8 / 5.7 | 0 | 0.5 / 1.1 / 2.7 / 9.4 | 0 |
| cpu (every processor busy) | 200 | 0.8 / 1.1 / 3.0 / 12.2 | 0 | 4.4 / 7.9 / 11.6 / 33.3 | 0 |
| git (status and commands, 3,000 files) | 200 | 0.7 / 1.4 / 6.9 / 11.8 | 0 | 0.5 / 2.3 / 4.6 / 12.1 | 0 |
| terminal (thousands of lines a second) | 200 | 0.8 / 1.0 / 3.2 / 11.9 | 0 | 0.5 / 1.0 / 3.0 / 4.2 | 0 |
| replay (revoked during a backlog) | 50 | 3.4 / 8.0 / 11.8 / 11.8 | 0 | 1.8 / 4.1 / 8.1 / 8.1 | 0 |
| expiry (expires as it is revoked) | 50 | 0.9 / 1.5 / 1.6 / 1.6 (30 `token_revoked`, 20 `token_expired`) | 0 | 0.7 / 1.5 / 2.9 / 2.9 (26, 24) | 0 |
| restart (daemon stopped meanwhile) | 50 | 0.5 / 0.8 / 2.1 / 2.1 (13 `shutdown`, 37 `token_revoked`) | 0 | 0.5 / 1.1 / 3.4 / 3.4 (18, 32) | 0 |
| slow consumer (stream not read, queue full) | 50 | 2,006 / 2,020 / 2,021 / 2,021 | 50 | 2,017 / 2,036 / 2,039 / 2,039 | 50 |
| database lock 1.5 s | 50 | 1,528 / 1,593 / 1,607 / 1,607 | 47 | 1,531 / 1,533 / 1,534 / 1,534 | 48 |
| database lock 7 s | 5 | 7,099 / 7,274 / 7,274 / 7,274 | 4 | 7,091 / 7,103 / 7,103 / 7,103 | 4 |

The other stages, in the same notation:

| Scenario | Stage | Windows | Linux x64 |
|---|---|---|---|
| quiet | refused (T2) | 0.8 / 1.0 / 1.5 / 13.2 | 0.5 / 0.9 / 1.9 / 14.5 |
| quiet | recorded (T3) | 0.5 / 0.7 / 0.9 / 12.0 | 0.3 / 0.6 / 2.3 / 14.1 |
| quiet | answered (T1) | 0.7 / 0.9 / 1.4 / 12.8 | 0.5 / 0.9 / 3.1 / 14.4 |
| load | refused (T2) | 0.8 / 1.2 / 2.1 / 2,193.8 | 2.3 / 6.7 / 15.6 / 37.8 |
| load | recorded (T3) | 0.6 / 0.9 / 10.2 / 2,193.3 | 2.5 / 6.1 / 10.0 / 24.5 |
| load | answered (T1) | 0.8 / 1.3 / 50.9 / 2,192.5 | 2.9 / 7.0 / 11.6 / 25.8 |
| database lock 1.5 s | refused (T2) | 0.6 / 1.0 / 1.9 / 1.9 | 0.5 / 2.1 / 3.2 / 3.2 |
| database lock 1.5 s | recorded (T3) | 1,543 / 1,717 / 1,744 / 1,744 | 1,531 / 1,534 / 1,632 / 1,632 |
| database lock 7 s | answered (T1) | `500` after 5,536 / 5,580 / 5,580 / 5,580 | `500` after 5,007 / 5,009 / 5,009 / 5,009 |
| slow consumer | answered (T1) | 0.8 / 1.1 / 7.7 / 7.7 | 0.6 / 1.8 / 2.5 / 2.5 |

What these show:

- **The one late revocation under load on Windows** (run 631) was refused, recorded and answered at about 2,193 ms too, not only told late. The harness itself had stopped for 2,184.4 ms of it, the machine was 88.8 % busy, and the daemon logged a `DELETE` of 4.36 s in those seconds. The next slowest told was 268 ms. Under the campaign's rule, a stall of the test process means machine saturation. The revocation still counts as over the bound.
- **Database lock (FQ2-F01).** The token is refused within about 1 ms. A quiet stream is told only when the lock is released and the write ends, unless another event of the daemon wakes it first: 3 runs of 50 on Windows and 2 on Linux were woken that way. With the lock held for 7 s, the revocation answers `500` after the 5-second busy timeout, nothing is recorded, the token stays refused, and the stream is told about 7.1 s after T0, once some later write wakes it.
- **Slow consumer.** The notice is queued behind the events the reader has not read and arrives when the reader resumes (2 s in the scenario). The subscription's resources are released 0.5 ms after the answer (max 11.6 ms on Windows). This is the documented behaviour of a full stream and is not counted as a defect.
- **Nothing after the refusal.** Every event offered after the token was refused was checked against the revocation before it was sent. None reached the stream in any scenario on either system (2,876–15,770 offered per scenario).

**A revocation whose write fails (FQ2-F02).** This was found while reading the code for the 7-second lock, then measured by run [49418978439](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49418978439): harness `2622985`, scenario `failed-write`, 10 runs on each system, the same published binaries, Windows 23:24:45 → 23:30:04 UTC and Linux 23:24:46 → 23:28:47 UTC. It behaved the same in 10 of 10 runs on both systems:

1. the revocation answers `500 internal` (after 5.4 s on Windows, 5.0 s on Linux), and the quiet stream is not told within 3 s;
2. while the daemon runs, the token is refused (`token_revoked`), but nothing is recorded: `revoked_at` is empty, so the token list, which reads the database (`integrations/admin.rs`), shows it `active`;
3. after a restart, the token is **accepted** (`200`);
4. revoking it again succeeds: `200`, refused, and recorded.

The job's `sameAfterRestart` check fails as intended, so the run is marked failed.

## FQ2-Q03: Claude Code

**Result: 36 of 37 turns sent were right; the 37th was refused by the account's usage limit, and the series stopped there under the first-failure rule.** The maintainer's budget was 100 turns; 37 were used. FQ-AC14 stays PARTIAL. FQ-F06 (a `Stop` hook reported as failed) was not seen.

| Item | Value |
|---|---|
| Product | published v1.0.0-rc.3, `agent-bridge.exe` `edea59cf…` |
| Agent | Claude Code 2.1.347 for Windows, signed in with the maintainer's account; Agent Bridge's built-in `claude-code` profile and adapter |
| Machine | the maintainer's PC: Windows 11 Home 10.0.26300, Intel Core i5-12500H, 15.6 GiB, Node.js 24.22.1, Git 2.55.0 |
| Harness | `scripts/agent-turns.mjs` as committed in `06c4338` (step 1 and step 2's first attempt ran it before the FQ2-F04 check was added) |
| Command | `node scripts/agent-turns.mjs --agent claude-code --work <new empty folder> --series <n> --hook-log <file outside the repository> --out <file>` with `AGENT_BRIDGE_BIN` set to the published executable; `--permission-mode default` added to the profile's arguments for step 2 |
| What is recorded | Metadata only: event types and times, hook names, exit statuses and durations from Claude Code's own `--debug=hooks` log, file names and contents written by the turns (fixed test strings), states, close codes. No prompt text beyond the harness's fixed test prompts, no answer, no transcript, no token |
| When | 2026-12-14: step 1 23:10–23:14 UTC, step 2 23:14–23:17, step 2 again 23:17–23:23, step 3 23:23–23:30 |

| Step | Turns sent | Result |
|---|---|---|
| 1: the first task, 3 in series (file, reply, tools), an interruption; Claude Code's own permission mode | 5 | 5 of 5 as expected. Every hook exited with 0. The interrupted turn gave `turn_started` only. A reopened view showed the same screen. Claude Code exited with 0. The run's credential answered `401 credential_expired` after its run, and the second run got a new one. With the adapter turned off, the state was `unknown` and no file was left. `settings.json` was byte-for-byte unchanged |
| 2: the first task and 18 in series in `default` permission mode, first attempt | 9 | Stopped at series turn 8, "no turn_started". That turn followed an interruption, and the turn itself was right: approval asked and answered, `turn_completed`, file exact, hooks `UserPromptSubmit` 0, `PostToolUse` 0, `PermissionRequest` 0, `PostToolUse` 0, `Stop` 0. It is a harness defect (FQ2-F04), not counted as a product failure, and it is counted in the 37 turns sent |
| 2 again, fixed harness | 20 (the first task, 18 in series, an interruption) | 20 of 20 right. 6 approvals asked and answered. 3 turns completed while no view was attached. The 2 interrupted turns were never reported as completed, and turns 8 and 18 after them were accepted on their `UserPromptSubmit` hook (status 0) with the state "turn running". A processor load ran during turns 7–12. Every hook exited with 0. `turn_completed` came about 2.4–2.7 s after a reply's prompt, 7.4–8.3 s after a file's, and 10–13 s after a tool's. `settings.json` was unchanged; the credential and turning off behaved as in step 1; sockets closed 1000 or 1005 |
| 3: the first task and up to 64 in series, Claude Code's own permission mode | 3 (the first task, series turns 1 and 2) | The first task and series turn 1 were right. Series turn 2 failed: "no turn_completed, turn_failed" after 243.8 s. Claude Code's own session record (its metadata) shows an API error, `rate_limit` (429), 0.4 s after the prompt; a second session at 23:29:57 got the same. This was the account's usage limit, the same that paused this qualification's work until 2026-12-19. Agent Bridge reported it right: Claude Code ran its `StopFailure` hook and the turn became `turn_failed`, the first real prompt to show that path |

**Totals:** 37 turns sent, 36 right, 1 refused by the account's limit and reported as failed, as it should be. Steps 1 and 2 ran their interruption steps; step 3 stopped before its own.

**What it supports.** Of the 36 right turns, 5 were interrupted, and an interrupted turn runs no `Stop` hook. No `Stop` hook failed in the other 31, which ran to their end. That bounds the rate of FQ-F06 below 9.2 % with 95 % confidence (exact binomial bound for 0 in 31; the rule of three gives 9.7 %). It does not show the rate is zero. The planned 100 turns would have bounded it near 3 %. The behaviour seen was right in every turn: turns, approvals, interruptions, detached turns, a failed turn, the credential's end, and the agent's settings left untouched.

**Why it stopped at 37.** The plan says to stop at the first failure. That rule does not distinguish a refusal by the account from a product failure, and resuming would have used up the account's quota again. The maintainer can decide to run the remaining 63 turns. They need the account's quota and about 15 minutes.

**Evidence kept and lost.** The step summaries were printed during the session and are reproduced here. Claude Code's own session files for the four test folders are on the PC. They give each session's first and last time and the 429 entries, which are metadata. The result files and hook logs of the four steps were in the session's temporary folder, which the system cleared during the pause of 2026-12-15 to 2026-12-19. They are lost, and they are not published in any case, since they stay on the PC by rule.

## FQ2-Q04: WebKit on macOS Intel

**Result.** One first load of 300 never completed in WebKit on macOS Intel (cold browser); none of the other 1,050 WebKit loads on that runner failed. The packet headers place the stall inside WebKit, after the page's answer had reached its network process; Agent Bridge answered the request in full within 2.7 ms. The controls had no failure: the browser kept open, a new context, a new page, Chromium, Firefox, Safari and Apple silicon. The timeout was 60 s, as before, and nothing was retried. FQ-AC20 stays PARTIAL. The stall is not an Agent Bridge defect, but its cause inside WebKit is unknown, and 100 Safari loads are too few to show Safari is free of it.

| Item | Value |
|---|---|
| Run | [49415899957](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49415899957), "Browser engines", `jobs=navigation`, `release=v1.0.0-rc.3`, harness `7587e0d` (`scripts/first-navigation.mjs`); the lost job again in run [50407754830](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50407754830) (at `3892b3e`, which adds the `navigation` input) |
| Product | published v1.0.0-rc.3, macOS archives `a38d8989…` (Intel) and `f0e5adf3…` (Apple silicon), checked against `SHA256SUMS` |
| Runners | `macos-15-intel`: Darwin 24.6.0, Intel Core i7-8700B, 4 cores, 14 GiB. `macos-latest`: Darwin 25.6.0, Apple M1 (virtual), 3 cores. Node 24.23.0, Playwright's WebKit 27.2, Chromium 159.0.8154.6, Firefox 159.0, Safari 27.2 (`safaridriver`) |
| Per navigation | a new browser (or context, or page, by mode), `page.goto` to the daemon's sign-in URL with the 60-second timeout; times of launch, page, document request and answer, `load`, the interface ready (`[data-testid=welcome]`); at 20 s without load, a diagnosis (sockets, queues, processes of the browser and of Agent Bridge, the same page fetched by Node.js); TCP headers of the loopback interface (`tcpdump -i lo0`, no payload). The sign-in fragment is never recorded |
| When | 2026-12-14 23:06–2026-12-15 00:02 UTC; the rerun 2026-12-18 23:08:54–23:26:13 UTC |

| Runner, engine | Mode | Loads | Failed | Total ms P50 / P95 / P99 / max |
|---|---|---|---|---|
| Intel, WebKit | cold (new browser each time) | 300 | **1** | 1,610 / 2,106 / 3,130 / 60,869 |
| Intel, WebKit | warm daemon (the daemon kept running) | 150 | 0 | 1,377 / 1,550 / 1,810 / 2,269 |
| Intel, WebKit | new context (browser kept open) | 150 | 0 | 854 / 993 / 1,331 / 1,714 |
| Intel, WebKit | new page (context kept open) | 150 | 0 | 806 / 840 / 893 / 1,281 |
| Intel, WebKit | IPv4 only (rerun) | 150 | 0 | 1,682 / 2,686 / 3,265 / 7,157 |
| Intel, WebKit | a page without scripts, `/api/v1/health` (rerun) | 150 | 0 | 1,168 / 1,528 / 1,707 / 1,782 |
| Intel, WebKit | a server that is not Agent Bridge (rerun) | 300 | 0 | 1,018 / 1,247 / 1,672 / 2,462 |
| Intel, Chromium | cold; a server that is not Agent Bridge | 100; 50 | 0; 0 | 1,508 / 3,560 / 4,574 / 4,782; 793 / 1,471 / 2,923 / 2,923 |
| Intel, Firefox | cold; a server that is not Agent Bridge | 100; 50 | 0; 0 | 6,719 / 10,086 / 10,962 / 11,281; 5,621 / 6,979 / 7,522 / 7,522 |
| Intel, Safari | cold; warm daemon; a server that is not Agent Bridge | 40; 40; 20 | 0; 0; 0 | 1,936 / 2,569 / 14,024 / 14,024; 1,977 / 4,020 / 5,625 / 5,625; 749 / 966 / 1,092 / 1,092 |
| Apple silicon, WebKit | cold | 150 | 0 | 2,028 / 3,120 / 4,025 / 4,512 |

**The failed load (cold, navigation 95).**

- The browser started in 246 ms and its page opened at 813 ms.
- At 820 ms, WebKit's network process opened a connection from `[::1]:50520` to the daemon. At 850.7 ms it sent the 455-byte request.
- At 853.4 ms the daemon answered with 1,238 bytes, the whole sign-in page. Those are the same bytes it gave the three diagnostic requests at 20 s, in 6–20 ms over `127.0.0.1`, `[::1]` and `localhost`.
- On the client socket, `netstat` showed an empty receive queue and `nettop` 1,238 bytes in: the network process had read the answer.
- Playwright reported the request at 991.8 ms and never a response. WebKit sent no other request for 59 s. The connection was reset at 59,912 ms, when the browser was closed after the timeout.
- The harness's event loop was never late by more than 158.5 ms.

A good load sends 876 bytes on its first connection (the page, then its script) and receives about 1.09 MB. The answer therefore reached the browser's network process and went no further: the page process never asked for the script.

**The slow loads that did complete** were all in the browser. In Safari, the slowest, 13.8 s, included a 9.2-second launch of Safari, and the others of 4–5.6 s were Safari's own gaps between its requests. In Firefox, loads were 5–11 s throughout; the daemon answered each request within milliseconds.

**What it shows.**

- **The rates.** WebKit on Intel failed once in 300 cold loads (0.33 %; below 1.6 % at 95 % confidence, one-sided, as every bound in this phase). Safari's 0 in 100 bounds its rate only below 3 %, so it cannot be distinguished from WebKit's. The rc.3 campaigns saw 6 failures in 450 (1.3 %) and rc.2 once in 100.
- **The controls.** No failure in 450 loads with a WebKit browser already running, nor in 150 on Apple silicon, 150 in Chromium, 150 in Firefox or 100 in Safari. With so few failures, these counts cannot show that the other configurations are free of the stall. They show only that none was seen.
- **Agent Bridge's part.** The one failure has TCP evidence that Agent Bridge answered in full and at once. Agent Bridge has no part between the network process receiving the answer and the page using it.
- **What would close FQ-AC20.** A decision of the maintainer to keep the known issue documented for Playwright's WebKit on macOS Intel, with this localisation; or a cause found in WebKit. Safari and WebKit stay in the support scope, which only the maintainer may change.

**The lost job.** In the first run the job "First navigation (macos-15-intel, webkit, ipv4:150,minimal:150,independent:150)" ran from 23:06:51 to 00:01:55 UTC and ended with "The hosted runner lost communication with the server". Its log and artifact were never uploaded (`BlobNotFound`), so nothing of it is counted. The `navigation` input (`3892b3e`) lets one job of the comparison run alone, and it was run again with the independent server's count raised to 300: 600 loads, none failed. With a rate near 0.33 %, 0 in 300 against the independent server is what chance gives about one time in three, so it neither shows nor excludes the stall outside Agent Bridge. The packet headers of the one failure are what localise it.

## FQ2-Q05: continuous endurance

**BLOCKED.** No machine can run S-16 in this phase: hosted runners stop a job after 6 hours, and the maintainer decided that no long run is made on the PC (2026-12-14). S-16 is not split into shorter runs and is not run on hosted runners.

What is ready, for the maintainer:

- **Definition and pass criteria:** [runtime-qualification.md](../runtime-qualification.md#s-16-continuous-stable-release-endurance): S-15's load unreduced for 1,440 minutes on the published binary, in one run.
- **Machine:** used for nothing else for 24 hours; 4 cores, 8 GiB of memory with 4 GiB free throughout, 10 GB of free disk, a power plan that never sleeps, automatic updates paused for the day; the run detached from any interactive session.
- **Commands** (Linux or macOS; on Windows the same from Git Bash, started by a scheduled task):

  ```sh
  git clone https://github.com/OmegaMc1331/agent-bridge && cd agent-bridge && git checkout final-qualification-ii
  bin=$(bash scripts/use-published-binary.sh v1.0.0-rc.3 "$PWD/published")   # checks SHA256SUMS
  cargo build --locked --release -p bridge-fixture                            # the synthetic agent
  (cd web && npm ci)
  mkdir -p s16
  # Windows only, beside the run: machine counters every 5 s until s16/stop exists
  #   powershell -NoProfile -File scripts/windows-sampler.ps1 -Out s16/system.jsonl -StopFile s16/stop
  AGENT_BRIDGE_BIN="$bin" nohup node scripts/endurance.mjs --scenario S-16 --minutes 1440 \
    --sessions 12 --worktrees 4 --projects 3 --tickers 6 --viewers 12 --readers 20 --subscriptions 90 \
    --restarts 4 --session-cycle-minutes 7 --probe-seconds 1 \
    --progress s16/progress.jsonl --out s16/s16.json > s16/s16.log 2>&1 &
  ```

  `--probe-seconds 1` adds the health probe used in FQ2-Q01, which reads neither the database nor Git; it adds no load worth counting and changes no check.
- **Reports when a run is cut short:** each sample (every 10 s) is appended to `s16/progress.jsonl` as it is taken, so a run that stops leaves its measurements up to the last sample. That keeps the evidence of an interrupted run; it does not make the run resumable: an interrupted S-16 is a failed or void S-16, never joined to another run.
- **What to send back:** `s16/s16.json`, `s16/progress.jsonl`, `s16/s16.log`, on Windows `s16/system.jsonl`, the binary's checksum line, the machine's description, and the system log of the day (errors and warnings only).

FQ-AC06 stays BLOCKED until such a run has passed on the candidate meant to become 1.0.0.

## FQ2-Q06: native agents on Linux and macOS

**Not done, by decision** (2026-12-14, "Nothing more"). The signed-in interaction of Claude Code, Codex CLI and OpenCode with Agent Bridge is qualified on Windows only; on Linux and macOS the agents were started without an account on hosted runners in earlier phases (v1.0.0-rc.2 final qualification, FQ-Q05), and the adapters' hook and notify commands are tested with a synthetic agent on the five targets. The limitation stays in [agent-integrations.md](../agent-integrations.md) ("Stable on Windows; untested elsewhere" for Claude Code). FQ-AC15 is unaffected: it asks for the five predefined agents to start and be supervised on the five targets, which earlier phases showed.

## FQ2-Q07: accessibility

**NOT TESTED, by decision** (2026-12-14). Only Windows Narrator is available on the PC; no NVDA, VoiceOver or Orca session was run. The keyboard walk-through of the final qualification (FQ-AC24) stands; FQ-AC25 (screen readers, not critical) stays NOT TESTED.

## Security and contract verification

| Check | Result | Evidence |
|---|---|---|
| `cargo audit` | cargo-audit 0.23.0, 1,645 advisories, 259 crates in `Cargo.lock`: **no vulnerability**; one allowed warning, RUSTSEC-2024-0449 (`unsafe-libyaml` 0.2.11 unmaintained, through `serde_yaml`, a dev-dependency of `bridge-daemon` used by the OpenAPI test, not in the shipped binary), as in rc.1 to rc.3 | CI [49416747137](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49416747137), job "Dependency audit", 2026-12-14 23:11 UTC, on `7587e0d` (product code of `762e351`); again in CI [50409539047](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50409539047) on `4db9ea3`, 2026-12-18 23:23 UTC: 1,662 advisories, 259 crates, no vulnerability, the same allowed warning |
| `npm audit` | **0 vulnerabilities** in `web` and in `sdk/typescript` | The same jobs, both days |
| xterm.js pin | `@xterm/xterm` `6.0.0` and `@xterm/headless` `6.0.0`, exact versions (no range) in `web/package.json`; the lock file resolves both to 6.0.0 (`@xterm/xterm` integrity `sha512-TQwDdQGt…`); the addons at exact versions too (search 0.16.0, unicode11 0.9.0, webgl 0.19.0). The FQ-F16 fix reads xterm.js 6.0.0's internals, so an update must be requalified | `web/package.json`, `web/package-lock.json` at `762e351` |
| OpenAPI document | Unchanged since v0.5.1 (`git diff v0.5.1 v1.0.0-rc.3 -- api/openapi.yaml` is empty); `info.version` 1.1 equals the daemon's `API_VERSION`; `adapter_protocol_version` 1.0 equals `ADAPTER_PROTOCOL_VERSION`. The test that compares every route and real answer with it ran in the same CI run | `api/openapi.yaml`, `crates/bridge-daemon/src/integrations/mod.rs:33-34` |
| Public contract documents | Consistent on the integration API (1.1, 1.0 still answered), the adapter protocol (1.0, stable), the experimental adapters (Codex CLI, OpenCode), schema 5, the command line and the SDKs, across [public-contracts.md](../public-contracts.md), [compatibility-policy.md](../compatibility-policy.md), [agent-integrations.md](../agent-integrations.md), [PUBLIC-CONTRACT-FREEZE.md](../final-qualification/PUBLIC-CONTRACT-FREEZE.md) and the OpenAPI document. Two differences: the hook command's name in public-contracts.md (FQ2-F03); revocation "at once" for open streams (FQ2-F01). Dated sentences ("1.0.0-rc.1 speaks…", "1.0.0-rc.1 and 1.0.0-rc.2 keep schema 5") are true but name no later candidate; to be brought up to date for 1.0.0 | Reading, 2026-12-14 |
