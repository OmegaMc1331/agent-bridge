# Runtime qualification

This document describes how Agent Bridge's terminal runtime is qualified, what it guarantees and where its limits are. The findings that led to it are in the [v0.2.3 audit](v0.2.3-audit.md); the regular test suites are in [testing.md](testing.md).

## What is qualified

The runtime is the path from an agent's PTY to a browser tab: the PTY reader thread, the terminal state in the daemon, the per-session output ring, the WebSocket transport and the browser's terminal. Qualification runs it under loads the regular suites do not reach, repeats it to catch intermittent faults, and checks the output byte for byte against what the program wrote.

Everything runs against the deterministic fixture (`crates/bridge-fixture`), never a real agent, so no model is called and no private content exists to leak. Each run uses its own temporary home and data directory and a daemon on a free loopback port.

## How to run it

```sh
cargo build --release -p agent-bridge -p bridge-fixture
(cd web && npm ci && npm run build)
node scripts/runtime-qualification.mjs                     # S-01 to S-13 at 1,000, 10,000 and 100,000 lines
node scripts/runtime-qualification.mjs --scenarios S-08 --loads 100000 --kinds ascii --record
node scripts/measure.mjs --out measurements.json           # performance figures
node scripts/integration-measure.mjs --out integration.json # integration API, subscriptions and adapter events
node scripts/git-qualification.mjs --out git.json         # Git paths, links, letter case and a large repository
node scripts/endurance.mjs --minutes 120 --out s14.json    # S-14, the whole load at once for two hours
node scripts/endurance.mjs --scenario S-15 --minutes 240 --sessions 12 --worktrees 4 --projects 3 \
  --tickers 6 --viewers 12 --restarts 4 --session-cycle-minutes 7 --out s15.json  # S-15, four hours
```

Options of `runtime-qualification.mjs`: `--scenarios`, `--loads` (lines per burst), `--kinds` (`ascii`, `unicode`, `ansi`, `long`, `cursor`, `nonewline`, `alt`), `--cycles` (rounds of the session cycle check, 0 to skip), `--record` (keep every received byte to trace history gaps), `--memory-bound-mb` (default 128) and `--out` (JSON results). It prints one `PASS` or `FAIL` line per scenario with its metrics, and the problems found under a failure.

The **Runtime qualification** workflow (`.github/workflows/qualification.yml`, started by hand) runs all of it on the hosted runners: the activity tests 1,000 times per configuration on Linux and 300 times on Windows and macOS; the scenarios on all five targets, then one million lines, then S-08 twenty times; the browser reload scenarios 30 times and the whole end-to-end suite twice per browser on Windows, Linux and macOS, plus Windows Chromium with half the processors busy; the installer test stub on both macOS runners; the Git crate tests, the daemon's working tree, supervision and integration tests (the EXT and HARD scenarios), the PTY crate and `scripts/git-qualification.mjs` on all five targets, and the Git qualification again on macOS with the system Git; interleaved measurements of the published previous release (v0.5.1 since 1.0.0-rc.1) and the candidate on all five targets, once as before, once while `scripts/git-load.mjs` uses Git in the sessions' repository (`measure.mjs --git-load`), and S-11 for each build, with Git processes counted in three more runs; and, in a job of its own (`integrations`), `scripts/integration-measure.mjs` for both builds, interleaved, on all five targets. Since v0.5.1, S-14 runs in a job of its own (`endurance`): two hours on Windows, Linux x64 and macOS Apple silicon, 30 minutes on Linux ARM64 and macOS Intel (`endurance_minutes` sets the long runs). The `jobs` input runs only some of the jobs. Since 1.0.0-rc.1 there are three more: `liveness` runs the terminal liveness scenarios (`web/e2e/liveness.spec.ts`) and then the whole end-to-end suite in 13 browser configurations (Chromium and Firefox on the five targets, Edge on Windows, WebKit on both Macs); `sdk-matrix` runs the published SDKs of v0.5.0 and v0.5.1 and the candidate's against the candidate and v0.5.1 (`scripts/sdk-matrix.mjs`) on Windows, Linux x64 and macOS Apple silicon; and `extended-endurance` runs the RC-35 tests (`scripts/token-ledger.test.mjs`) and then [S-15](#s-15-extended-endurance), four hours on Windows, Linux x64 and macOS Apple silicon and two on Linux ARM64 and macOS Intel (`extended_minutes` sets the four hours). The performance job also measures 20 sessions.

## Scenarios

Each scenario starts the fixture, waits for it to be ready, attaches the clients, sends Enter and lets it print. A client is a WebSocket with a headless xterm.js terminal that applies the stream with flow control, as the browser does.

| ID | Scenario | Checks besides the common ones |
|---|---|---|
| S-01 | A single burst of each kind of output | — |
| S-02 | Four sessions printing at once | Each session's history holds only its own lines |
| S-03 | A burst while the only view is hidden | The session is unread afterwards |
| S-04 | The only client is dropped after a third of the burst and a new one attaches, as a reload does | The new client ends on the daemon's screen |
| S-05 | A client stops reading during the burst while another keeps reading | The burst finishes for the reading client; the stalled one catches up once it reads again |
| S-06 | A burst with no client attached | The session is unread; a client attached afterwards gets the final screen |
| S-07 | 40 clients connect and leave during the burst | The first client keeps control and its stream stays contiguous |
| S-08 | 20 resizes during the burst | The size ends as requested on every client |
| S-09 | 20 lines typed during the burst | The agent reads each line once, in order |
| S-10 | Memory while the burst goes through one session | Peak and final RSS stay under the bound |
| S-11 | The heaviest burst once alone, then again while three clients read Git in a loop (status read again from Git, the diff of a modified file, a page of 50 commits, the branch list) in the session's repository, which has 2,000 files and a modified file | At least one Git read finished during the burst; the burst took at most three times as long as alone, plus 5 s; Git read times are reported (`gitReads`, `gitReadP95Ms`) |
| S-12 | Supervision under load (SUP-21): with a CPU rule low enough for the printing process to cross it, the heaviest burst once alone, again while three clients read in a loop what the Supervision and Activity views read (the overview, which keeps resources sampled every two seconds, the session's CPU and memory history, new events after the last one read, notifications), and a third time with 20 lines typed during it under the same load | At least one supervision read finished during the burst; no event was read twice or out of order; the supervised burst took at most twice as long as alone, plus 3 s; the agent reads each typed line once, in order. The times are reported (`supervisionReads`, `supervisionReadP95Ms`, `withoutSupervisionMs`) |
| S-13 | The integration API under load (EXT-34): the heaviest burst once alone, then again while three programs read through an integration token what an integration reads (sessions, events, notifications, metrics, the Git status of the working tree), waiting as long as `Retry-After` says when refused, three subscriptions follow the event stream, a fourth stops reading once open, and an agent in another session reports through its adapter at about 15 events a second; a third time with 20 lines typed during it under the same load; a fourth time under the same load while the view drops and reconnects up to five times, 100 ms apart (HARD-32) | At least one integration read finished during the burst; every subscription said it was ready, got events in order and saw what the adapter reported; the burst under load took at most twice as long as alone, plus 3 s; the agent reads each typed line once, in order; every subscription, the stalled one included, ended within 45 s once its client had gone; the client the view ends with holds the daemon's screen and history. The times are reported (`integrationReads`, `integrationReadP95Ms`, `integrationRefused`, `streamEvents`, `streamAdapterEvents`, `withoutIntegrationsMs`, `subscriptionsEndedMs`) |

The common checks after every burst, made once the terminal has printed nothing for 1 s (within 15 s), because ConPTY can still be repainting after a final resize:

- the daemon's history, read through the export, holds the lines in order, each with its expected text, ending with the last one; it may start later than line 1 only if the export says older lines were dropped;
- every client received contiguous output frames and ends on the daemon's screen;
- a client attached afterwards ends on the same screen; if it does not, the check reports whether the terminal printed meanwhile and whether the daemon's screen then matches it;
- the daemon's peak RSS stays under the bound.

A resource check follows the scenarios: no agent process is left, deleted sessions are gone, and after repeated rounds of eight sessions started, watched by two clients, stopped and deleted, the daemon's handle count stays flat after the first round. Samples are taken 12 s after the last session ends, once idle runtime threads have exited. Since v0.4.0, the starting count is taken after one session has been started, watched, read through supervision and Git, and deleted: the first session makes Windows load what the process then keeps (the pseudo-console, sockets, job objects), which runs without session cycles used to count as growth: in the S-11 runs of the performance comparison on Windows (run 47649370869), 35 to 38 handles with v0.3.0 and 38 to 42 with the v0.4.0 candidate, above the allowance of 32 for both, while ten rounds of session cycles stayed flat. The run also reports the cold count.

**History gaps.** On Windows, ConPTY renders the program's output in its own buffer and repaints its screen after a resize, which can draw over a few lines it had already sent (audit F-09). With `--record`, a gap in the daemon's history passes only when every missing line is in the stream the client received and an independent emulator fed the same stream lacks it too; any other gap fails. S-08 always records.

## S-14 prolonged runtime and integration recovery

`scripts/endurance.mjs --minutes N` runs the whole load at once against one release build of the daemon, with the test fixture as every agent; nothing is an AI agent:

- ten sessions in three working trees of one repository, each echoing what a browser client types four times a second; the client times each echo;
- browser event sockets opened and closed at random;
- 90 integration subscriptions, and two clients that follow the event stream and resume with the last id they received, one with a token for everything, one with a token for one project;
- twenty integration clients reading in waves above the rate limits, so that requests are refused (`429`) through much of the run;
- Git reads, adapter events sent through the adapter route, tokens created, used, revoked and deleted without pause, batches of tokens that expire, sessions created and deleted, runs ended and started;
- the daemon stopped at a third of the run and killed at two thirds, then started again; the test restarts the sessions, the daemon never does.

Every 10 seconds it records the daemon's resident memory, private memory, processor time, handles (file descriptors on Linux and macOS), sessions, subscriptions, requests running, rate buckets, Git processes, adapter credentials and the size of the database. After the load it waits 60 seconds and records them once more, then stops everything and looks for processes left. The figures of the process are read without holding up the test, which times echoes and revocations meanwhile; the test also records its own stalls, the longest and any over a second, since every time it measures across one includes it. A failure during a restart is tolerated and listed.

It fails when:

- an answer is not one the test expects;
- a resuming client missed an event: afterwards, every event it should have seen is listed page by page and compared;
- a typed line is never echoed;
- a revoked subscription is not told within 1 s, an expired one within 2 s (a revocation check during which the daemon is restarted is counted apart, since the restart cut its stream);
- a run is relaunched by the daemon itself, or a credential of an ended run still works;
- after the idle period, a subscription, a request or a Git process is still there, more than one rate bucket or adapter credential remains (the request made just before the measurement, so that the limiter forgets the buckets that refilled, has one that is not full yet; the live adapter run keeps its credential), or the token list is not back to the tokens the test keeps (a token made to be deleted whose deletion got no answer, because a restart cut it, a step before it or the creation itself, is deleted once the run is over, found by its id or, when the creation got no answer, by its name, each token being named apart; those and any token left over are listed with their state);
- handles grew by more than 200;
- memory did not level off (below);
- the daemon or a session's process is left after cleanup.

**Memory.** Each daemon's life between restarts is cut into two halves of equal time. The peak of the second half may exceed the peak of the first by a quarter of what memory grew over the first half, or by 4 MiB, whichever is more. A leak grows with the work done, as much over the second half as over the first; caches and terminal histories that fill up (up to 5,000 rows or 8 MiB per session, SQLite's page cache on four connections) grow mostly in the first half. The baseline before any session, the peak and the memory after the idle period are recorded as well. A run of a few minutes cannot pass this check: its lives end while memory still grows.

The first version of the check compared memory after the idle period with the baseline, allowing half as much again plus 32 MiB. On the first 30-minute runs (qualification 47938176843) it failed on Linux ARM64 (70.9 MiB against 62.9) and macOS Intel (62.9 against 58.4), every other check passing: ten live sessions and the database's cache make the daemon larger than before any session, which measures the workload, not whether memory is bounded. In those two runs the second halves grew by 0.1 to 3.7 MiB per life. On ARM64 the memory after the idle period, 70.9 MiB, was above the peak under load, 65.1 MiB, with no subscription, request or Git process left; what kept it was not identified. In a 15-minute local run without restarts (Windows, debug build) memory levelled off between 80 and 91 MiB.

**Results.** On `b8ba314`, whose product code is `0563114`, the released one (runtime qualification 48092000913), for two hours on Windows, Linux x64 and macOS Apple silicon and 30 minutes on Linux ARM64 and macOS Intel; all five passed:

| S-14 | Windows (b8ba314) | Linux x64 (b8ba314) | Linux ARM64 (b8ba314) | macOS Apple silicon (b8ba314) | macOS Intel (b8ba314) |
|---|---|---|---|---|---|
| Duration (minutes) | 120 | 120 | 30 | 120 | 30 |
| Result | pass | pass | pass | pass | pass |
| Keystrokes echoed | 283,872 | 287,270 | 71,620 | 282,867 | 70,534 |
| Echo p99 / slowest (ms) | 19.2 / 174.1 | 3.5 / 31.7 | 1 / 10 | 12.1 / 95.8 | 62.4 / 257 |
| Events delivered to subscriptions | 1,466,132 | 1,487,013 | 384,066 | 1,467,566 | 374,697 |
| Events the resuming clients missed | 0 of 15,808, 0 of 15,808 | 0 of 16,032, 0 of 16,032 | 0 of 4,065, 0 of 4,065 | 0 of 15,823, 0 of 15,823 | 0 of 3,965, 0 of 3,965 |
| Reads answered / refused (429) | 2,012,509 / 97,869 | 2,043,780 / 111,228 | 509,924 / 28,373 | 2,012,607 / 102,378 | 486,709 / 18,245 |
| Tokens revoked with a stream open | 5,890 | 5,993 | 1,500 | 5,915 | 1,465 |
| Revocation told, p99 / slowest (ms) | 25.2 / 822.6 | 5.3 / 33 | 1.9 / 6.9 | 21.3 / 105 | 123.1 / 368.6 |
| Revocations cut by a restart | 1 | 0 | 1 | 0 | 0 |
| Expiry told, slowest (ms) | 31 (16 tokens) | 5 (16 tokens) | 2 (16 tokens) | 11 (16 tokens) | 20 (16 tokens) |
| Sessions created and deleted / runs ended | 553 / 119 | 554 / 119 | 138 / 29 | 552 / 119 | 138 / 29 |
| Restarts: stop, kill (daemon down, ms) | stop 1289, kill 671 | stop 334, kill 198 | stop 272, kill 162 | stop 562, kill 363 | stop 656, kill 413 |
| Relaunched by the daemon | 0 | 0 | 0 | 0 | 0 |
| Memory: baseline, peak, after idle (MiB) | 25.8, 59.1, 49.0 | 22.0, 73.8, 73.8 | 20.9, 70.6, 70.6 | 20.4, 83.6, 83.6 | 17.7, 70.1, 62.8 |
| Second half over first, per life (MiB) | +0.4 (≤ 7.3), +0.2 (≤ 4.9), +0.5 (≤ 4.8) | +3.5 (≤ 10.9), +4.4 (≤ 8.5), +0.8 (≤ 8.1) | +2.3 (≤ 10.2), +2.3 (≤ 6.6), +3.5 (≤ 6.8) | +3.0 (≤ 10.1), +1.8 (≤ 10.0), +0.7 (≤ 10.1) | +0.8 (≤ 12.2), +2.5 (≤ 8.7), +5.0 (≤ 8.2) |
| Handles: baseline, after idle | 283, 252 | 80, 81 | 80, 81 | 82, 83 | 81, 82 |
| Held after idle | rateBuckets 1, adapterCredentials 1 | rateBuckets 1, adapterCredentials 1 | rateBuckets 1, adapterCredentials 1 | rateBuckets 1, adapterCredentials 1 | rateBuckets 1, adapterCredentials 1 |
| Tokens left / kept | 31 / 31 | 31 / 31 | 31 / 31 | 31 / 31 | 31 / 31 |
| Processes left | none | none | none | none | none |

- One revocation check on Windows and one on Linux ARM64 fell during a restart and were counted apart. Nothing else failed during the restarts, so no token had to be deleted after a run.
- The test stalled for 1.2 s at its start and 2.2 s at 339 s on Windows, and at most 0.44 s on the other targets. The slowest revocation on Windows, 822.6 ms (99th percentile 25.2 ms), may have been timed across the second.
- Memory after the idle period stayed at the peak on Linux and macOS Apple silicon (73.8, 70.6 and 83.6 MiB) and fell back on Windows and macOS Intel; within each life the second half grew by at most 5.0 MiB, under its bound.

How the runs on the way went, three failures among them, is in the [v0.5.1 qualification](v0.5.1-qualification.md#s-14).

Before, on `60964b9` (runtime qualification 48004559571), all five passed:

| S-14 | Windows (60964b9) | Linux x64 (60964b9) | Linux ARM64 (60964b9) | macOS Apple silicon (60964b9) | macOS Intel (60964b9) |
|---|---|---|---|---|---|
| Duration (minutes) | 120 | 120 | 30 | 120 | 30 |
| Result | pass | pass | pass | pass | pass |
| Keystrokes echoed | 272,250 | 287,288 | 71,570 | 282,569 | 69,904 |
| Echo p99 / slowest (ms) | 116.4 / 1073.9 | 3.1 / 28.6 | 3 / 19.7 | 17.2 / 230.1 | 49.2 / 466.2 |
| Events delivered to subscriptions | 1,391,027 | 1,484,710 | 383,591 | 1,449,337 | 374,134 |
| Events the resuming clients missed | 0 of 14,999, 0 of 14,999 | 0 of 16,007, 0 of 16,007 | 0 of 4,060, 0 of 4,060 | 0 of 15,626, 0 of 15,626 | 0 of 3,960, 0 of 3,960 |
| Reads answered / refused (429) | 1,921,230 / 40,867 | 2,041,138 / 107,759 | 510,520 / 27,795 | 2,001,290 / 88,614 | 498,620 / 16,426 |
| Tokens revoked with a stream open | 5,681 | 5,991 | 1,509 | 5,881 | 1,460 |
| Revocation told, p99 / slowest (ms) | 245.8 / 545.3 | 10.4 / 60 | 5.6 / 32.2 | 64.9 / 175.9 | 93.9 / 434.1 |
| Revocations cut by a restart | 0 | 0 | 0 | 1 | 0 |
| Expiry told, slowest (ms) | 152 (16 tokens) | 8 (16 tokens) | 2 (16 tokens) | 9 (16 tokens) | 31 (16 tokens) |
| Sessions created and deleted / runs ended | 550 / 119 | 554 / 119 | 138 / 29 | 552 / 119 | 138 / 29 |
| Restarts: stop, kill (daemon down, ms) | stop 898, kill 604 | stop 449, kill 198 | stop 313, kill 236 | stop 604, kill 320 | stop 1202, kill 404 |
| Relaunched by the daemon | 0 | 0 | 0 | 0 | 0 |
| Memory: baseline, peak, after idle (MiB) | 25.4, 71.2, 60.6 | 22.5, 81.7, 81.7 | 20.5, 69.6, 69.6 | 20.3, 94.1, 94.1 | 17.7, 70.1, 62.2 |
| Second half over first, per life (MiB) | +1.5 (≤ 7.8), +4.1 (≤ 6.2), +3.2 (≤ 6.9) | +2.8 (≤ 11.5), +4.6 (≤ 8.5), +2.6 (≤ 9.4) | -0.6 (≤ 10.5), +0.4 (≤ 7.9), +3.1 (≤ 6.7) | +4.7 (≤ 11.5), +0.0 (≤ 10.4), +4.6 (≤ 10.9) | +2.4 (≤ 11.9), +1.9 (≤ 9.5), +4.2 (≤ 8.8) |
| Handles: baseline, after idle | 284, 252 | 80, 81 | 80, 81 | 82, 83 | 81, 82 |
| Held after idle | rateBuckets 1, adapterCredentials 1 | rateBuckets 1, adapterCredentials 1 | rateBuckets 1, adapterCredentials 1 | rateBuckets 1, adapterCredentials 1 | rateBuckets 1, adapterCredentials 1 |
| Tokens left / kept | 31 / 31 | 31 / 31 | 31 / 31 | 31 / 31 | 31 / 31 |
| Processes left | none | none | none | none | none |

- On macOS Apple silicon one revocation check fell during the stop at 2,401 s and was counted apart; the other 5,758 were told within 176 ms.
- On Windows one typed line took 1.07 s to come back, the 99th percentile 116 ms; no line was lost. The check asks that every line comes back, not within a time; the two-hour run before gave 531 ms and 128 ms.
- Memory after the idle period stayed at the peak on Linux and macOS Apple silicon (81.7, 69.6 and 94.1 MiB) and fell back on Windows and macOS Intel; within each life the second half grew by at most 4.7 MiB, under its bound.

**What the samples showed.** S-14 saturates the read limits one minute in five. In those minutes the daemon's processor use grew steadily over the two hours, through both restarts: from 46% to 218% on Linux x64, from 47% to 200% on macOS Apple silicon, from 78% to 230% on Windows (medians of each minute), and from 9% to 20% between them on Linux, while the limits kept the number of answers the same. Requests in flight reached the limit of 64 at moments in the last forty minutes, refused beyond it with `429`. The run on `4480eec` shows the same. A cost that grows with what is kept, not with time, since it survives restarts: every session list read the latest run of every session that ever ran, and S-14 creates and deletes 552 sessions (N-06 in the [audit](v0.5.1-audit.md)); the journal's range was read by scanning the journal (N-07). Both were fixed in `13cfe60`, and S-14 ran again on it (48033837817): in the saturated minutes the processor use stayed level over the two hours, 41% to 43% on Linux x64, 29% to 46% on macOS Apple silicon and 65% to 75% on Windows, and level in the 30-minute runs; requests in flight peaked at 8 on both Linux targets, 36 and 31 on the two Macs and 34 on Windows, under the limit of 64. On `b8ba314` the same: 45% to 53% on Windows, 42% to 44% on Linux x64, 26% to 48% on macOS Apple silicon, and level in the 30-minute runs; requests in flight peaked at 34 on Windows, 9 and 10 on the two Linux targets, 36 and 60 on the two Macs.

Earlier runs passed as well: two hours on Windows, Linux x64 and macOS Apple silicon on `4480eec`, whose product code is that of `a38b93a` (47972052974; memory after the idle period 51.5, 82.7 and 89.5 MiB, second halves +2.1 to +5.9 MiB per life), and 30 minutes on the five targets on `2401ef0` (47980814488). In 47972052974 the 30-minute run on macOS Intel failed one revocation check cut by the kill, which led the check to count such revocations apart ([qualification](v0.5.1-qualification.md#failures-met-on-the-way)).

## S-15 extended endurance

`scripts/endurance.mjs --scenario S-15` runs S-14's load with more of everything and for longer, still with the test fixture as every agent:

- twelve echoing sessions in four working trees, and six more sessions that print on their own (a burst every half second, then 15 seconds of silence after every twentieth), spread over three projects: eighteen sessions at once, nineteen or twenty with the ones S-14 adds;
- twelve terminal viewers beside them: half reconnect again and again, a quarter read slowly (a raw socket that stops reading for a while, so the daemon's sends back up), a quarter attach and then never speak, which the daemon must disconnect with code `4001` before the viewer gives up, 140 seconds after it connected ([liveness](terminal-protocol.md#liveness));
- one of the printing sessions stopped and started again every seven minutes;
- the daemon stopped and killed twice each, at a fifth of the run and every fifth after.

It records what S-14 records, plus sockets and threads on Linux, how long a viewer takes to attach, and how long a silent viewer takes to be released, and fails on the same conditions plus a silent viewer not disconnected with `4001` before it gives up. Each of the five lives of the daemon is judged for memory as in S-14.

The results of the release candidate are in its [qualification](v1.0.0-rc.1-qualification.md#s-15): four hours on Windows, Linux x64 and macOS Apple silicon and two hours on Linux ARM64 and macOS Intel passed. A continuous 24-hour run has not been completed yet.

## S-16 continuous stable release endurance

S-16 is S-15's load, unreduced, for at least 24 hours without a break, on the published binary of the release candidate:

```sh
AGENT_BRIDGE_BIN=<published agent-bridge> node scripts/endurance.mjs --scenario S-16 --minutes 1440 \
  --sessions 12 --worktrees 4 --projects 3 --tickers 6 --viewers 12 --readers 20 --subscriptions 90 \
  --restarts 4 --session-cycle-minutes 7 --progress s16/progress.jsonl --out s16/s16.json
```

**The load, fixed before the run.** Eighteen to twenty sessions at once, all of them the deterministic test fixture: twelve that echo what they are sent, in four working trees, and six that print on their own, in bursts and silences, over three projects and their repositories; one of the printing sessions stopped and started every seven minutes, and the sessions S-14 creates and deletes; twenty Git readers; ninety event subscriptions, some of them slow readers; twelve terminal viewers that reconnect, read slowly or never speak; integration tokens created, revoked and left to expire; notifications and the events they persist, with the journal's retention removing the oldest; the daemon stopped twice and killed twice, at each fifth of the run. No agent and no model is used.

**What is recorded,** every ten seconds in `--progress` (one JSON line per sample, written as the run goes, so a run that is stopped keeps what it measured), and summed up in `--out`: the time since the start; the daemon's processor time, resident and private memory, handles (Windows), sockets and threads (Linux), sessions, subscriptions, requests in flight, Git processes, adapter credentials and database size; the harness's own memory (`process.memoryUsage()`); the machine's free and total memory and whether it was busy; the latency of terminal input to its echo, of a revocation, of an expiry, of releasing a frozen viewer and of attaching one, as histograms with bounded memory; the events expected and received; errors. The harness's memory is bounded except for the samples themselves, about 3.5 MB a day. Not recorded: the memory of a browser (the viewers are protocol clients, not browsers), the system's committed memory, the daemon's internal task count and queue sizes, which no interface exposes. No terminal content is kept.

**Pass criteria,** as in S-14 and S-15, plus: the whole duration reached in one run, without a break; memory of each of the five lives of the daemon judged for growth that does not level off; no leftover process after the run.

**Where it can run.** Not on the hosted runners, which stop a job after six hours. It needs a machine used for nothing else for the whole day, with enough memory that nothing on it stops the run: S-15 peaked at 129 MiB for the daemon on the runners; the harness, at under 100 MiB; at least 8 GiB of memory with 4 GiB free throughout, four processor cores, 10 GB of free disk, and a power plan that never sleeps. Run it detached from any interactive session (a service, `nohup`, or a scheduled task), so that nothing that ends the session ends the run, and keep the machine's own logs of the period to tell a harness stop from a machine event.

**State.** Not run for v1.0.0-rc.2 nor for v1.0.0-rc.3: no such machine was available ([FQ-Q01](final-qualification/RESULTS.md)), and by the maintainer's decision it is not split into shorter runs. It is to be run, as above, on the published binary of the candidate meant to become 1.0.0; until it has passed, that candidate is not ready for a stable release.

## Session activity

A session is **unread** when it produced output while none of its clients was on screen. The guarantees, checked by the activity tests and the end-to-end scenario:

- every change of the flag is announced on the event stream with `session_activity`, at most 250 ms after it, with the value current at that moment; changes that cancel out within the window are not announced;
- the first output of a new session is announced like any other change;
- session views (responses, `session_updated`, the session list) carry the value last announced, so a client that applies responses and events in the order it receives them ends with the daemon's value;
- after a session ends, the flag keeps the value it had and is cleared by `POST /api/v1/sessions/{id}/seen`;
- a client that falls behind the event stream receives `resync` and reloads.

The repeated tests are `output_before_the_announcer_first_runs_is_announced`, `each_change_is_announced_once_after_the_coalescing_window` and `the_reported_flag_changes_only_with_an_announcement` (paused clock), and the daemon tests `output_missed_by_hidden_views_stays_unread_until_seen` and `a_client_that_follows_responses_and_events_ends_with_the_daemons_flag`.

## Restoration

A client that attaches, reconnects or reloads first receives a snapshot of the daemon's terminal state, then the output that follows it. The snapshot restores the screens, the scrollback the daemon holds, colours and attributes, the cursor and the input modes ([terminal protocol](terminal-protocol.md#attaching)). What can be restored is bounded:

| Limit | Default | What happens past it |
|---|---|---|
| Scrollback | 5,000 lines | Older lines are dropped; the export reports `X-Agent-Bridge-Truncated: true` |
| History text | 8 MiB | Older lines are dropped, as above |
| Output ring | 1 MiB per session | A client further behind gets a snapshot instead of the lost bytes |

Snapshots write runs of a repeated character with `REP` (`CSI n b`); a terminal shows the same text. Tools that search a snapshot's raw bytes must render it first.

A client that stops reading costs no memory in the daemon and does not slow the agent or other clients: output is never buffered per client, and the stalled client is resynchronised when it reads again (S-05). The browser bounds what waits to be drawn the same way.

## Diagnostics

For a running session, `GET /api/v1/sessions/{id}/diagnostics` returns counters kept by its runtime:

- `pty`: reads, bytes, largest read, time spent waiting for output, time since the last read;
- `terminal`: end and retained offsets, seen offset, the unread flag and the value last announced, size, history rows and bytes, the limits, time spent ingesting and waiting for the terminal lock, snapshots and their time;
- `transport`: attached and controlling clients, frames and bytes sent, time spent sending, resyncs, clients currently unresponsive and clients disconnected for not responding ([liveness](terminal-protocol.md#liveness)).

In the web interface, `window.agentBridgeTerminals()` returns each mounted terminal's phase, renderer and connection counters (connections, frames, bytes, snapshots, skipped output, resync requests, backlog). Debug log lines for attaching, detaching, visibility and the unread flag are turned on with `AGENT_BRIDGE_LOG=info,bridge_core=debug,bridge_daemon=debug`.

None of these carries terminal content, input, environment values, tokens or paths, and nothing is sent outside the machine. When a qualification scenario fails, the script prints the client's and the daemon's counters with the problems.

## Rendering in the browser

Terminals render with xterm.js's WebGL renderer when the browser has hardware acceleration. When WebGL runs on the processor (SwiftShader, llvmpipe, softpipe or Microsoft Basic Render Driver), they use the DOM renderer, which costs far less processor time there (audit F-02). `window.agentBridgeTerminals()` reports which one each terminal uses.

## Performance

### v0.5.1 against v0.5.0

`scripts/measure.mjs` measured the published v0.5.0 binary and the v0.5.1 candidate alternately, five times each, on each hosted runner, with the same fixture and a fresh data directory per run; then five more pairs with `--git-load`. Runtime qualification run 47972052974 on commit `4480eec`, whose product code is that of `a38b93a`. The release adds later fixes (N-05 to N-10): how an integration stream reads its replay, how session runs and the journal's range are read, how the command line starts a daemon, how the web interface saves the workspace. Both comparisons were repeated on `60964b9` and on `0563114`'s product code, the released one ([below](#on-the-released-code)). The raw results, S-11's included, are in [measurements/v0.5.1-comparison](measurements/v0.5.1-comparison). Each cell gives v0.5.1's median and its difference from v0.5.0; differences in bold are more than 10% worse.

Without Git activity:

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Daemon start-up (ms) | 14 (-3.4%) | 12.7 (+1.6%) | 54 (-1.6%) | 33.3 (-15.1%) | 37.5 (-5.8%) |
| Idle CPU (%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) |
| Idle memory (MiB) | 17.2 (+3.0%) | 15.4 (+1.3%) | 16.3 (+0.0%) | 13.2 (+0.0%) | 10.4 (+1.0%) |
| Memory, 1 session (MiB) | 19 (+2.2%) | 17.4 (+0.6%) | 21.3 (+0.5%) | 15.7 (+0.6%) | 12.9 (-0.8%) |
| Memory, 4 sessions (MiB) | 20.5 (+1.5%) | 18.9 (+0.5%) | 22.8 (+0.0%) | 17.4 (+0.0%) | 14.7 (-0.7%) |
| Memory, 10 sessions (MiB) | 23.2 (+1.8%) | 21.8 (+1.4%) | 26.3 (+0.4%) | 20.7 (+2.0%) | 18.3 (+0.5%) |
| CPU, 10 sessions (%) | 0.10 (+0.0%) | 0.10 (+0.0%) | 0 (-100.0%) | 0.20 (+0.0%) | 0.10 (+0.0%) |
| Throughput (MiB/s) | 35.4 (+1.1%) | 52.6 (+1.3%) | 9.7 (-1.0%) | 22.8 (**-20.6%**) | 10.7 (+11.5%) |
| Keystroke echo p50 (ms) | 0.24 (+0.0%) | 0.28 (+0.0%) | 0.38 (+0.0%) | 0.30 (**+25.0%**) | 0.46 (+4.5%) |
| Keystroke echo p95 (ms) | 0.34 (+0.0%) | 0.36 (+2.9%) | 10.1 (+0.9%) | 0.60 (+1.7%) | 0.68 (-1.4%) |
| Keystroke echo p99 (ms) | 0.54 (-12.9%) | 0.58 (-9.4%) | 19.9 (**+11.8%**) | 0.97 (-11.0%) | 0.82 (-4.7%) |
| Full snapshot (ms) | 0.89 (-10.1%) | 0.83 (-5.7%) | 0.84 (-1.2%) | 0.70 (+1.4%) | 0.99 (-2.0%) |
| Reconnection (ms) | 1.1 (+1.9%) | 1.19 (-2.5%) | 1.25 (+0.0%) | 1.49 (**+60.2%**) | 1.73 (+0.6%) |
| Restoration during a burst (ms) | 140 (+1.0%) | 106 (+3.9%) | 570 (+0.0%) | 199 (**+27.0%**) | 362 (-6.7%) |
| Burst alone (ms) | 170 (+2.6%) | 119 (+1.3%) | 657 (-0.0%) | 243 (**+42.5%**) | 461 (-2.8%) |
| Burst with a stalled client (ms) | 168 (-2.6%) | 124 (+0.4%) | 664 (+0.0%) | 254 (**+38.3%**) | 515 (**+14.2%**) |
| Create, stop and delete p50 (ms) | 11.6 (+3.0%) | 10.7 (-1.3%) | 210 (-0.1%) | 17.1 (+0.8%) | 21.2 (+3.0%) |
| Create, stop and delete p95 (ms) | 13.9 (+3.9%) | 14.2 (-1.5%) | 224 (+0.6%) | 32.5 (-9.1%) | 28.2 (+7.1%) |
| Memory after the cycles (MiB) | 46.8 (+4.5%) | 38.8 (-2.3%) | 28.3 (-0.4%) | 28.5 (+0.4%) | 31.2 (+0.6%) |
| Stop with 10 sessions (ms) | 106 (-0.2%) | 106 (-0.1%) | 317 (**+46.5%**) | 199 (+6.9%) | 232 (**+23.8%**) |

While an agent uses Git in the repository:

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Daemon start-up (ms) | 13.7 (+0.0%) | 12.3 (-2.4%) | 55.5 (-0.9%) | 37.4 (-11.0%) | 37 (-0.3%) |
| Idle CPU (%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) |
| Idle memory (MiB) | 17.2 (+5.5%) | 15.7 (+1.9%) | 16.3 (+0.0%) | 13 (-1.5%) | 10.3 (+0.0%) |
| Memory, 1 session (MiB) | 19.7 (+3.1%) | 18.2 (+1.1%) | 21.9 (+0.5%) | 16.4 (-1.2%) | 13.8 (-0.7%) |
| Memory, 4 sessions (MiB) | 21.3 (+2.9%) | 19.7 (+1.5%) | 23.6 (-1.3%) | 18 (-1.1%) | 15.6 (-0.6%) |
| Memory, 10 sessions (MiB) | 24 (+2.6%) | 22.5 (+1.4%) | 27.1 (+0.7%) | 21.1 (-0.9%) | 19 (-0.5%) |
| CPU, 10 sessions (%) | 0.20 (+0.0%) | 0.20 (+0.0%) | 0.45 (+200.0%) | 0.40 (+0.0%) | 0.40 (+0.0%) |
| Throughput (MiB/s) | 35.1 (+1.4%) | 50.6 (-1.4%) | 9.2 (-1.1%) | 19.2 (**-36.0%**) | 8.5 (**-20.6%**) |
| Keystroke echo p50 (ms) | 0.24 (-4.0%) | 0.28 (+0.0%) | 0.38 (+0.0%) | 0.28 (**+16.7%**) | 0.48 (+4.3%) |
| Keystroke echo p95 (ms) | 0.35 (+2.9%) | 0.36 (-2.7%) | 9.92 (-2.8%) | 0.46 (+2.2%) | 0.69 (-5.5%) |
| Keystroke echo p99 (ms) | 0.60 (+7.1%) | 0.60 (+9.1%) | 16.4 (-23.1%) | 0.64 (-13.5%) | 0.87 (-9.4%) |
| Full snapshot (ms) | 1.04 (+9.5%) | 0.84 (+3.7%) | 0.89 (-7.3%) | 0.66 (-12.0%) | 0.98 (-14.8%) |
| Reconnection (ms) | 1.11 (+0.0%) | 1.16 (-0.9%) | 1.25 (-1.6%) | 1.59 (**+57.4%**) | 1.88 (+2.7%) |
| Restoration during a burst (ms) | 140 (-2.3%) | 104 (-0.1%) | 596 (-1.7%) | 212 (**+30.8%**) | 391 (-20.2%) |
| Burst alone (ms) | 169 (-3.3%) | 122 (+5.0%) | 695 (+1.9%) | 199 (**+19.6%**) | 510 (-17.2%) |
| Burst with a stalled client (ms) | 173 (-1.4%) | 122 (+0.5%) | 699 (-0.7%) | 219 (+6.9%) | 463 (-24.1%) |
| Create, stop and delete p50 (ms) | 11.7 (-3.5%) | 11.1 (-3.7%) | 211 (+0.4%) | 15.8 (-14.4%) | 21.8 (-2.6%) |
| Create, stop and delete p95 (ms) | 14.4 (-1.7%) | 13.2 (-3.6%) | 232 (+0.6%) | 35.8 (+0.7%) | 30.1 (+2.0%) |
| Memory after the cycles (MiB) | 43.8 (-0.2%) | 37.5 (-8.5%) | 29.1 (+0.0%) | 28.9 (-0.3%) | 31.1 (+0.6%) |
| Stop with 10 sessions (ms) | 106 (-0.3%) | 107 (-0.2%) | 217 (+0.0%) | 240 (+3.4%) | 202 (-6.6%) |

The test for a regression is the one used since v0.3.0: more than 10% worse, a variation below 10% in both builds, and p < 0.05 in an exact two-sided Mann–Whitney test over the five runs of each. No difference meets it. v0.5.1 changes the integration API, its tokens and its event stream; none of that code runs in these measurements, which open no integration stream and use no integration token.

- **Stop with ten sessions on Windows** (216 → 317 ms, +46.5%, p = 0.31) is a count of steps, not a slower stop. `agent-bridge stop` checks every 100 ms whether the daemon has exited, so on Windows the command takes 216, 316 or 518 ms: v0.5.0 gave 216 ms five times and, with Git activity, 317 ms once; v0.5.1 gave 216 ms three times, 317 ms once and 518 ms once, and 216 ms in three of five runs with Git activity. Measured locally on Windows 11 with the published v0.5.0 binary and the candidate built by CI, 40 pairs alternately with ten sessions running: the daemon exited after a median of 123.5 ms for v0.5.0 and 110.5 ms for v0.5.1 (first 10 pairs: 111 and 126 ms, p = 0.30), and the command returned after 125 and 120.5 ms, both builds landing on the same two steps (117 to 127 ms or 218 to 227 ms).
- **macOS Apple silicon** gave lower throughput (−20.6%, and −36.0% with Git activity), slower bursts, restoration and reconnection; pair by pair, v0.5.1 was slower in 8 of the 10 pairs on throughput and on the burst alone. Every one of these varies by 17% to 60% from run to run in both builds, as on that runner in earlier comparisons (v0.5.0 against v0.4.0 above: reconnection +92.4%, burst alone +31.7%), and none is significant (p ≥ 0.087). Twelve more pairs on the five targets (run 47981418241, commit `2401ef0`, the same product code; raw results in [measurements/v0.5.1-comparison-12](measurements/v0.5.1-comparison-12)) did not repeat them: on that runner throughput was +1.5% and the burst alone +1.4% without Git activity, v0.5.1 slower in 5 and 6 of the 12 pairs; with Git activity throughput was −16.6% (slower in 8 of 12) and the burst alone +28.8% (6 of 12), with variations of 13% to 29% and p ≥ 0.24. No figure on any target met the test in those twelve pairs; stop with ten sessions on Windows was 220 ms in both builds, with and without Git activity. On macOS Intel stop with ten sessions was slower again (+19.9%, and +14.5% with Git activity, p ≥ 0.18): both builds stop in 110 to 360 ms there, in steps of about 100 ms as on Windows, and their runs overlap.
- **Other differences above 10%** did not hold up statistically either (variation from 14% to 44%, p ≥ 0.22). Slower: keystroke echo p99 on Windows (+11.8%) and p50 on macOS Apple silicon; the burst with a stalled client (+14.2%), stop with ten sessions (+23.8%) and, with Git activity, throughput (−20.6%) on macOS Intel. Faster: start-up on macOS Apple silicon; keystroke echo p99 on Linux x64, on macOS Apple silicon and, with Git activity, on Windows; the full snapshot on Linux x64 and, with Git activity, on both Macs; restoration and bursts on macOS Intel with Git activity; session cycles on macOS Apple silicon with Git activity; throughput on macOS Intel without it. Processor percentages differ by 0.3 points or less.

S-11 ran in the same job, five pairs per target, and three more runs of each build with Git processes counted:

| S-11 | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Git processes per read, v0.5.0 | 0.64 to 0.67 | 0.65 to 0.70 | 0.56 to 0.58 | 0.60 to 0.73 | 0.60 to 0.71 |
| Git processes per read, v0.5.1 | 0.66 to 0.73 | 0.64 to 0.72 | 0.56 to 0.58 | 0.66 to 0.71 | 0.62 to 0.69 |
| Burst with Git reads ÷ burst alone, v0.5.0 | 1.37 (1.23 to 1.78) | 1.39 (1.18 to 1.86) | 2.75 (2.30 to 2.84) | 1.70 (1.18 to 2.21) | 1.50 (1.15 to 1.60) |
| Burst with Git reads ÷ burst alone, v0.5.1 | 1.40 (1.20 to 1.51) | 1.36 (1.13 to 1.42) | 2.99 (2.19 to 3.11) | 1.52 (1.23 to 2.87) | 1.58 (1.51 to 1.67) |

Ratios are medians of the five pairs, with their range. They move by less than 10% (Windows 2.75 → 2.99, +8.7%), and Git processes per read stay where they were.

**The integration API.** `scripts/integration-measure.mjs` ran both builds alternately, five times each, with ten idle sessions, in the same run. Both builds have the integration API, so every row compares; the raw results are in [measurements/v0.5.1-integrations](measurements/v0.5.1-integrations). Each cell gives v0.5.1's median and its difference from v0.5.0; the refused requests give v0.5.0's count in brackets.

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Idle memory, 10 sessions (MiB) | 21.6 (+2.4%) | 20.2 (+1.5%) | 25 (-0.4%) | 19.6 (+0.0%) | 16.7 (+0.6%) |
| `/api/v1/sessions` p50 (ms) | 0.79 (-8.1%) | 1.00 (+1.0%) | 1.14 (-1.7%) | 2.27 (+2.7%) | 2.59 (-1.1%) |
| `/api/v1/sessions` p99 (ms) | 1.45 (-4.0%) | 1.70 (-4.0%) | 2.16 (**+22.0%**) | 4.04 (+4.1%) | 3.30 (-11.1%) |
| `/info` p50 (ms) | 0.55 (**+12.2%**) | 0.79 (+6.8%) | 0.82 (+3.8%) | 1.44 (-10.0%) | 2.13 (-2.7%) |
| `/sessions`, token for all projects, p50 (ms) | 1.11 (+8.8%) | 1.31 (-0.8%) | 1.60 (-1.2%) | 1.12 (-60.8%) | 3.17 (-3.1%) |
| `/sessions`, token for all projects, p99 (ms) | 2.49 (**+56.6%**) | 1.57 (-1.9%) | 2.36 (-8.9%) | 4.65 (-5.7%) | 4.20 (-4.3%) |
| `/sessions`, token for one project, p50 (ms) | 0.97 (+0.0%) | 1.25 (+0.0%) | 1.44 (-4.0%) | 2.61 (-5.8%) | 3.15 (-0.3%) |
| `/sessions`, owner token, p50 (ms) | 0.96 (+0.0%) | 1.24 (+0.0%) | 1.44 (-1.4%) | 2.75 (-0.7%) | 3.19 (+0.0%) |
| `/events?limit=100` p50 (ms) | 0.84 (+0.0%) | 1.14 (+6.5%) | 1.34 (+7.2%) | 2.44 (+3.8%) | 2.87 (-3.0%) |
| 20 clients: answers per second | 1,147 (+0.2%) | 1,140 (-0.2%) | 1,163 (+2.7%) | 1,164 (-1.4%) | 1,141 (-2.0%) |
| 20 clients: refused (429) in 10 s | 167 (168) | 167 (166) | 107 (111) | 180 (180) | 106 (125) |
| 20 clients: latency p50 (ms) | 3.64 (+0.6%) | 3.56 (-0.6%) | 9.12 (+3.9%) | 2.91 (**+11.9%**) | 7.88 (**+15.4%**) |
| 20 clients: latency p99 (ms) | 12.6 (+9.0%) | 11 (-2.8%) | 17.8 (+0.9%) | 11 (+1.7%) | 20.6 (+0.8%) |
| 20 clients: daemon CPU (%) | 48.7 (-1.8%) | 48.1 (-4.8%) | 83.8 (+4.0%) | 29.6 (+2.1%) | 96.1 (-1.2%) |
| 20 clients: daemon memory (MiB) | 25.9 (+2.4%) | 24.2 (+1.3%) | 30.7 (+1.0%) | 24.8 (+0.0%) | 21.4 (+1.4%) |
| Memory per subscription (KiB) | 52.5 (+0.2%) | 50.8 (-6.1%) | 46.4 (-3.3%) | 56.5 (-2.9%) | 41.3 (-6.3%) |
| Revocation, 10 streams: p50 (ms) | 2.08 (-5.5%) | 1.89 (+8.0%) | 2.86 (-0.3%) | 1.60 (-10.6%) | 2.14 (-13.0%) |
| Revocation, 10 streams: slowest (ms) | 3.40 (-14.8%) | 3.23 (+5.2%) | 5.14 (+0.6%) | 2.63 (-8.0%) | 3.69 (-11.1%) |
| Adapter event accepted p50 (ms) | 0.83 (+0.0%) | 1.19 (+2.6%) | 1.23 (-2.4%) | 2.62 (+5.2%) | 2.74 (+9.2%) |
| Adapter event accepted p99 (ms) | 2.63 (+5.2%) | 2.35 (+4.4%) | 2.87 (**+15.7%**) | 5.79 (+7.4%) | 4.31 (-59.9%) |
| Duplicate adapter event p50 (ms) | 0.69 (+1.5%) | 1.14 (-1.7%) | 1.09 (-3.5%) | 2.43 (+6.1%) | 2.64 (+6.9%) |
| Hook, request answered, p50 (ms) | 4.28 (+4.1%) | 4.83 (-0.4%) | 16 (-4.7%) | 16.2 (+0.7%) | 8.18 (+3.4%) |
| Hook, nothing listening, p50 (ms) | 3.22 (-0.9%) | 3.67 (-1.1%) | 2,017 (-0.0%) | 4.99 (-3.3%) | 7.27 (**+10.7%**) |
| Hook, listener that never answers, p50 (ms) | 2,048 (-0.0%) | 2,048 (+0.0%) | 2,037 (+0.3%) | 2,020 (+0.3%) | 2,009 (+0.0%) |

- No difference meets the test for a regression. Slower by more than 10% without holding up (variation from 9% to 79%, p ≥ 0.15): the session list with a token for all projects at p99 on Linux x64 (1.59 → 2.49 ms) and `/info` there (0.49 → 0.55 ms), the internal session list at p99 and adapter events at p99 on Windows, the latency of twenty clients at p50 on both Macs, and the hook when nothing listens on macOS Intel. None repeated in twelve more pairs (run 47981833339, commit `2401ef0`; raw results in [measurements/v0.5.1-integrations-12](measurements/v0.5.1-integrations-12)): +8.3%, −1.1%, −26.6%, +3.6%, −7.6% and +3.0%, and −4.2% in that order. Two other figures were more than 10% slower there, again without holding up: the session list with a token for all projects at p99 on Windows (+18.1%, p = 0.54) and on macOS Apple silicon (+10.2%, p = 0.14).
- **Revocation on Linux ARM64** was slower at p50 in the twelve pairs: 1.75 → 2.04 ms (+16.9%), p = 0.016, but a variation of 12.1% and 11.1%, above the test's 10%. v0.5.1 was slower in 9 of the 12 pairs and in 4 of the 5 of the first run (+8.0%), the slowest of the ten streams by 2.6% and 5.2%; the other targets did not move that way (Linux x64 −6.9% and −5.5%). The figure covers the revocation request itself, a database write, ten at once, and the notice reaching the stream. v0.5.1 left the request unchanged; it hands the notice to the connection through a new queue (the `Outbox`, which bounds a stalled client), with as many tasks woken per revocation as before. No cause was found for the 0.3 ms; see [the released code](#on-the-released-code) for the two runs that followed.
- The limits behave as in v0.5.0: twenty clients get about 1,150 answers a second in all, the rest refused at once with `429`; a subscription costs 41 to 57 KiB; revoking a token ends its ten streams within 2.6 to 5.1 ms; an adapter event is accepted in 0.8 to 2.7 ms.

S-13 (100,000 lines while integrations read, follow and report) passed on the five targets in run 47972052974, with S-01 to S-12. v0.5.1 adds a fourth run in which the view drops and reconnects while the output runs (HARD-32): the last view's screen must match the reference emulator's. Where three values are given, they are those of the runs under load, with typing and with reconnections:

| S-13 | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| 100,000 lines, no integration (ms) | 138.7 | 127.7 | 633.7 | 293.9 | 501.8 |
| 100,000 lines under integration load (ms) | 202.6 | 204.5 | 691.2 | 346.1 | 483.3 |
| Ratio | 1.46 | 1.60 | 1.09 | 1.18 | 0.96 |
| 100,000 lines with 20 typed lines, under load (ms) | 461.2 | 434.2 | 710.8 | 479.5 | 475.7 |
| 100,000 lines under load while the view reconnects (ms) | 277.1 | 257.9 | 706.8 | 419 | 539.5 |
| Reconnections of the view | 2 | 2 | 5 | 3 | 4 |
| Integration reads answered | 107, 75, 89 | 105, 76, 85 | 101, 102, 101 | 101, 94, 96 | 102, 92, 92 |
| Their p95 (ms) | 10.5, 18.4, 15.9 | 15.8, 15, 10.2 | 6.8, 6.3, 7.3 | 6, 21.3, 24.1 | 5.4, 8.2, 6.7 |
| Reads refused with 429 | 1, 3, 3 | 3, 3, 3 | 3, 3, 3 | 3, 3, 3 | 3, 3, 3 |
| Adapter events seen by every stream | 3, 7, 4 | 3, 7, 4 | 9, 9, 7 | 5, 7, 6 | 7, 7, 8 |
| Stream resyncs | 0, 0, 0 | 0, 0, 0 | 0, 0, 0 | 0, 0, 0 | 0, 0, 0 |
| Terminal resyncs: alone, under load, typing, reconnecting | 0, 0, 0, 0 | 0, 0, 0, 0 | 0, 0, 0, 0 | 0, 0, 2, 2 | 0, 0, 0, 0 |
| Subscriptions ended after their clients left (ms) | 1 | 1.3 | 1.5 | 2.1 | 3.1 |

On macOS Apple silicon the view fell behind twice in the runs with typing and with reconnections and was brought back with a snapshot, as the protocol does for a slow client; its screen was exact.

#### On the released code

The product code changed after `60964b9` with N-06 to N-10 (`13cfe60`, `efd814c`, `59a4399`, `0563114`). Both comparisons ran again on `0563114`'s product code: runtime qualification 48082503476 (on `5408812`) on four targets, its macOS Apple silicon job having found no runner, with the integration measurements on the five; and 48126956275 (on `b8ba314`), the terminal comparison on the five. The raw results are in [measurements/v0.5.1-comparison-released](measurements/v0.5.1-comparison-released), [measurements/v0.5.1-comparison-released-2](measurements/v0.5.1-comparison-released-2) and [measurements/v0.5.1-integrations-released](measurements/v0.5.1-integrations-released).

- **No difference meets the test** in either run. More than 10% worse without holding up (a variation above 10% for at least one build, or p ≥ 0.079): keystroke echo p99 on Linux x64 (+31.6%, +31.7%), Windows and macOS Apple silicon; session cycles at p95 on both Linux targets and macOS Intel; stop with ten sessions on both Macs; restoration on macOS Intel; reconnection on macOS Apple silicon; with Git activity, start-up on Windows and macOS Apple silicon, reconnection on Windows and session cycles at p95 on Linux x64; in 48126956275 only, the full snapshot on Linux x64 (+21.0%, p = 0.119) and, with Git activity, on Linux ARM64.
- **Windows with Git activity.** Start-up was +60.2% in 48082503476, v0.5.1 taking 105 to 154 ms in three of five runs and v0.5.0 64 to 69 ms, then −7.9% in 48126956275; reconnection +17.7% (variations of 3.6% and 7.9%, p = 0.079), then +4.1%. Over the 37 pairs of the six runs of this version on Windows, start-up with Git activity was slower in 22 of 36 (median +7.4%, sign test p = 0.24), with starts above 100 ms in both builds (6 and 13 of 37 runs), and reconnection in 20 of 37 (p = 0.74). Starting a daemon runs v0.5.0's code but for one background task fewer; the command line's change (N-08) applies only when a crashed daemon still holds its lock.
- **Memory after the session cycles on Linux, with Git activity.** On Linux x64 +6.2% and +10.9% (variations under 6%, p = 0.095 in the second). Over the seven runs of this version v0.5.1 ended higher in 30 of 41 pairs, a median of +3.3%, sign test p = 0.004: small and steady, under the test's 10%, only with Git activity (20 of 42 without it) and only on Linux (ARM64 +3.2%, 25 of 42, p = 0.28; Windows and both Macs none). The Git and terminal crates are those of v0.5.0; no cause was found (L-18 in the [audit](v0.5.1-audit.md#known-limitations)).
- **S-11.** On Windows 2.76 → 2.70 and 3.07 → 2.68 times the burst alone; on the other targets 1.3 to 2.0 times, medians moving by up to 17% either way within ranges of 1.0 to 2.6. Git processes per read stay at 0.55 to 0.75 in 48082503476, as before (one v0.5.0 run on Linux ARM64 gave 0.96).
- **Integration API.** No difference meets the test. More than 10% slower without holding up: revocation of ten streams at p50 (+17.3%) and adapter events at p99 (+10.1%) on macOS Apple silicon, the hook answering on macOS Intel (+12.1%), with variations of 12% to 109%; six figures were more than 10% faster. The two Linux ARM64 figures of L-15 were −0.5% (latency of twenty clients) and +0.0% (revocation).
- S-01 to S-13 passed on the five targets in 48082503476.

Terminal, without Git activity (48082503476; macOS Apple silicon 48126956275):

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Daemon start-up (ms) | 11.4 (-4.2%) | 12.8 (-3.0%) | 66.2 (+1.5%) | 31.4 (-8.2%) | 53 (+4.3%) |
| Idle CPU (%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) |
| Idle memory (MiB) | 16.9 (+2.4%) | 15.8 (+3.3%) | 16.3 (+0.0%) | 13.1 (-0.8%) | 10.3 (+0.0%) |
| Memory, 1 session (MiB) | 18.8 (+3.3%) | 17.6 (+2.3%) | 21 (-0.5%) | 15.7 (+0.6%) | 13.1 (+0.8%) |
| Memory, 4 sessions (MiB) | 20.5 (+2.0%) | 19.2 (+2.1%) | 22.7 (-0.4%) | 17.4 (+0.0%) | 14.9 (+0.7%) |
| Memory, 10 sessions (MiB) | 23.2 (+2.2%) | 21.8 (+1.9%) | 26.4 (+0.4%) | 20.4 (-1.4%) | 18.2 (+0.6%) |
| CPU, 10 sessions (%) | 0.10 (+0.0%) | 0 (-100.0%) | 0 (-100.0%) | 0.10 (-50.0%) | 0.30 (+50.0%) |
| Throughput (MiB/s) | 45.5 (-2.4%) | 51.3 (+0.2%) | 7.3 (+0.0%) | 25.9 (+14.1%) | 6.5 (-1.5%) |
| Keystroke echo p50 (ms) | 0.17 (+0.0%) | 0.29 (+3.6%) | 0.57 (-1.7%) | 0.24 (-11.1%) | 0.70 (-9.1%) |
| Keystroke echo p95 (ms) | 0.24 (-4.0%) | 0.38 (+5.6%) | 10.2 (-11.1%) | 0.41 (+2.5%) | 0.93 (-9.7%) |
| Keystroke echo p99 (ms) | 0.50 (**+31.6%**) | 0.57 (+0.0%) | 21.5 (**+30.8%**) | 0.69 (**+13.1%**) | 1 (-13.0%) |
| Full snapshot (ms) | 0.78 (+0.0%) | 0.92 (+1.1%) | 0.99 (-1.0%) | 0.56 (-5.1%) | 1.64 (-2.4%) |
| Reconnection (ms) | 0.85 (+0.0%) | 1.28 (+2.4%) | 1.65 (+0.0%) | 1.24 (**+13.8%**) | 2.86 (+0.4%) |
| Restoration during a burst (ms) | 112 (+1.4%) | 105 (+0.6%) | 770 (+0.8%) | 162 (-30.5%) | 682 (**+19.4%**) |
| Burst alone (ms) | 138 (+0.3%) | 122 (+4.4%) | 867 (-0.8%) | 204 (-13.4%) | 826 (+6.8%) |
| Burst with a stalled client (ms) | 136 (-1.0%) | 123 (+0.6%) | 853 (-1.4%) | 169 (-38.2%) | 834 (+8.3%) |
| Create, stop and delete p50 (ms) | 10.1 (+4.2%) | 12 (-0.4%) | 214 (-0.0%) | 11.2 (-37.6%) | 27.8 (+4.8%) |
| Create, stop and delete p95 (ms) | 19.9 (**+47.0%**) | 23.5 (**+65.1%**) | 234 (+3.7%) | 31.4 (-11.2%) | 40.8 (**+13.8%**) |
| Memory after the cycles (MiB) | 43.3 (+4.3%) | 38.6 (+5.5%) | 28.3 (-0.4%) | 28.9 (+0.3%) | 30.8 (-0.6%) |
| Stop with 10 sessions (ms) | 105 (-0.1%) | 107 (+0.0%) | 220 (-0.3%) | 238 (**+54.4%**) | 240 (**+11.1%**) |

While an agent uses Git in the repository (48082503476; macOS Apple silicon 48126956275):

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Daemon start-up (ms) | 11.3 (-34.3%) | 12.6 (-3.1%) | 105 (**+60.2%**) | 32.1 (**+19.3%**) | 56.8 (-19.9%) |
| Idle CPU (%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) |
| Idle memory (MiB) | 17 (+3.0%) | 15.9 (+3.2%) | 16.3 (+0.0%) | 13.1 (-0.8%) | 10.3 (+0.0%) |
| Memory, 1 session (MiB) | 19.5 (+1.6%) | 18.3 (+2.2%) | 21.9 (+0.5%) | 16.5 (+0.0%) | 13.9 (+0.7%) |
| Memory, 4 sessions (MiB) | 21.2 (+1.4%) | 19.9 (+3.1%) | 23.6 (+0.0%) | 18.2 (+0.0%) | 15.5 (-0.6%) |
| Memory, 10 sessions (MiB) | 24.1 (+2.1%) | 22.7 (+2.3%) | 26.9 (+0.0%) | 21.2 (+0.0%) | 19 (+0.0%) |
| CPU, 10 sessions (%) | 0.20 (+0.0%) | 0.20 (+0.0%) | 0.45 (-25.0%) | 0.40 (+33.3%) | 0.60 (+0.0%) |
| Throughput (MiB/s) | 44.8 (-2.6%) | 50.3 (+0.0%) | 7 (+1.4%) | 36.4 (+4.6%) | 6.4 (+3.2%) |
| Keystroke echo p50 (ms) | 0.17 (+0.0%) | 0.29 (+0.0%) | 0.58 (-4.9%) | 0.16 (-27.3%) | 0.74 (-7.5%) |
| Keystroke echo p95 (ms) | 0.25 (+0.0%) | 0.39 (+2.6%) | 9.87 (-2.8%) | 0.37 (-17.8%) | 0.91 (-22.9%) |
| Keystroke echo p99 (ms) | 0.42 (-16.0%) | 0.56 (-5.1%) | 16 (-25.8%) | 0.51 (-51.0%) | 1.09 (-31.9%) |
| Full snapshot (ms) | 0.71 (-14.5%) | 0.91 (+0.0%) | 1.05 (+8.2%) | 0.44 (-6.4%) | 1.63 (+3.8%) |
| Reconnection (ms) | 0.85 (+0.0%) | 1.21 (-2.4%) | 1.93 (**+17.7%**) | 0.66 (-13.2%) | 2.8 (+2.9%) |
| Restoration during a burst (ms) | 112 (-1.6%) | 106 (+2.1%) | 847 (+1.9%) | 136 (-6.9%) | 740 (+3.1%) |
| Burst alone (ms) | 145 (+1.5%) | 118 (-3.2%) | 919 (+0.0%) | 156 (-12.9%) | 855 (-3.0%) |
| Burst with a stalled client (ms) | 142 (-1.0%) | 126 (+1.5%) | 941 (+0.7%) | 157 (-1.9%) | 905 (+3.3%) |
| Create, stop and delete p50 (ms) | 10.1 (+0.2%) | 11.9 (-1.2%) | 216 (+0.0%) | 13.9 (-3.1%) | 30.1 (-2.5%) |
| Create, stop and delete p95 (ms) | 16 (**+25.1%**) | 14.3 (-3.9%) | 235 (-4.5%) | 34.6 (+4.7%) | 40.8 (-6.9%) |
| Memory after the cycles (MiB) | 45.9 (+6.2%) | 41 (+3.3%) | 29.2 (+0.3%) | 29 (+0.0%) | 31.2 (+0.3%) |
| Stop with 10 sessions (ms) | 106 (-0.1%) | 107 (-0.1%) | 220 (-0.1%) | 223 (**+22.9%**) | 252 (**+13.2%**) |

The integration API, five pairs (48082503476):

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Idle memory, 10 sessions (MiB) | 21.7 (+2.8%) | 20.2 (+2.0%) | 25 (+0.4%) | 19.6 (+0.0%) | 16.5 (+0.0%) |
| `/api/v1/sessions` p50 (ms) | 1.17 (+2.6%) | 1.08 (-3.6%) | 0.85 (+1.2%) | 1.58 (+1.3%) | 3.03 (+0.3%) |
| `/api/v1/sessions` p99 (ms) | 2.19 (-0.5%) | 1.88 (-5.5%) | 1.63 (+1.2%) | 2.75 (-9.2%) | 3.76 (-4.8%) |
| `/info` p50 (ms) | 0.78 (+5.4%) | 0.82 (+0.0%) | 0.52 (+0.0%) | 1.10 (+0.9%) | 2.41 (+0.4%) |
| `/sessions`, token for all projects, p50 (ms) | 1.54 (+5.5%) | 1.40 (-3.4%) | 1.18 (+0.9%) | 1.95 (-0.5%) | 3.81 (-3.8%) |
| `/sessions`, token for all projects, p99 (ms) | 2.89 (-7.7%) | 1.84 (-4.7%) | 1.66 (-11.7%) | 3.35 (-5.1%) | 5.43 (-7.7%) |
| `/sessions`, token for one project, p50 (ms) | 1.48 (+3.5%) | 1.35 (-2.2%) | 1.16 (+2.7%) | 1.68 (-9.7%) | 3.85 (-0.3%) |
| `/sessions`, owner token, p50 (ms) | 1.47 (+0.7%) | 1.37 (+3.0%) | 1.13 (+0.0%) | 1.85 (-1.6%) | 3.94 (+1.5%) |
| `/events?limit=100` p50 (ms) | 1.25 (+0.0%) | 1.22 (+4.3%) | 0.93 (-3.1%) | 1.38 (-16.9%) | 3.58 (+8.8%) |
| 20 clients: answers per second | 1,130 (-0.1%) | 1,144 (+0.0%) | 1,134 (-2.5%) | 1,142 (-0.6%) | 1,154 (+2.1%) |
| 20 clients: refused (429) in 10 s | 167 (167) | 165 (166) | 109 (112) | 180 (180) | 64 (62) |
| 20 clients: latency p50 (ms) | 3.36 (-1.8%) | 3.72 (-0.5%) | 8.75 (+3.1%) | 1.85 (-15.9%) | 11.8 (+0.2%) |
| 20 clients: latency p99 (ms) | 11.3 (-1.1%) | 11.8 (+3.1%) | 16.5 (+1.0%) | 9.40 (-1.7%) | 30 (-16.5%) |
| 20 clients: daemon CPU (%) | 47.5 (+0.8%) | 50.2 (+1.2%) | 79.5 (+2.6%) | 30.6 (+0.0%) | 141 (+3.0%) |
| 20 clients: daemon memory (MiB) | 26 (+3.2%) | 24.2 (+0.8%) | 30.5 (+0.3%) | 24.9 (+0.4%) | 21.2 (+0.5%) |
| Memory per subscription (KiB) | 51.2 (-1.0%) | 52.4 (+0.6%) | 54.6 (+8.1%) | 59.8 (+0.5%) | 43.5 (+1.2%) |
| Revocation, 10 streams: p50 (ms) | 1.71 (-17.8%) | 1.97 (+0.0%) | 2.81 (+4.5%) | 0.95 (**+17.3%**) | 3.41 (+4.6%) |
| Revocation, 10 streams: slowest (ms) | 3.18 (-21.1%) | 3.39 (-1.5%) | 4.50 (-7.6%) | 1.50 (+8.7%) | 5.66 (+1.1%) |
| Adapter event accepted p50 (ms) | 1.18 (-0.8%) | 1.26 (+0.8%) | 0.89 (+0.0%) | 1.57 (-0.6%) | 2.97 (+2.8%) |
| Adapter event accepted p99 (ms) | 3.07 (+4.8%) | 2.42 (-2.8%) | 2.14 (-3.6%) | 4.03 (**+10.1%**) | 4.77 (+7.0%) |
| Duplicate adapter event p50 (ms) | 1.04 (+0.0%) | 1.23 (+0.8%) | 0.74 (-1.3%) | 1.38 (-1.4%) | 2.89 (+4.3%) |
| Hook, request answered, p50 (ms) | 4.29 (+0.2%) | 5.06 (+0.0%) | 13.1 (-1.4%) | 8.45 (-0.2%) | 10.7 (**+12.1%**) |
| Hook, nothing listening, p50 (ms) | 2.62 (+1.6%) | 4.14 (+2.0%) | 2,014 (-0.0%) | 3.39 (-0.3%) | 9.25 (-5.8%) |
| Hook, listener that never answers, p50 (ms) | 2,048 (+0.0%) | 2,048 (-0.0%) | 2,026 (-0.1%) | 2,016 (+0.3%) | 2,011 (+0.1%) |

Before, on `60964b9`:

Runtime qualification run 48004559571 repeated both comparisons on `60964b9`, five pairs per target, and run 48015296609 the integration measurements with twelve pairs on `f1b88e8`, whose product code is the same. The raw results are in [measurements/v0.5.1-comparison-final](measurements/v0.5.1-comparison-final), [measurements/v0.5.1-integrations-final](measurements/v0.5.1-integrations-final) and [measurements/v0.5.1-integrations-final-12](measurements/v0.5.1-integrations-final-12).

- **Terminal figures.** No difference meets the test. More than 10% worse without holding up (a variation of 12% to 40% for at least one build, p ≥ 0.056): keystroke echo p99 on Linux x64 (+15.4%); the full snapshot on Linux ARM64 (+18.8%) and, with Git activity, on Linux x64 (+22.2%); with Git activity on macOS Apple silicon, the burst alone (+22.0%), the burst with a stalled client (+36.7%), throughput (−23.5%) and start-up (+13.0%); start-up with Git activity on Windows (+22.4%, p = 0.056), where v0.5.1 took 82, 112, 166, 64 and 81 ms against 62 to 68 ms, while without Git activity it started in 61 to 64 ms against 63 to 67 ms. Start-up did not move in the 17 pairs of the earlier runs, and its code is the same. S-11: Windows 2.61 → 2.70, the other targets within 10% (Linux ARM64 1.39 → 1.52, +9.4%).
- **The latency of twenty clients on Linux ARM64** met the test in the five pairs: p50 1.55 → 1.76 ms (+13.5%), variation 6.1% and 8.7%, p = 0.024, v0.5.1 slower in all five pairs. The twelve pairs on the same product code did not repeat it: 3.72 → 3.63 ms (−2.4%), slower in 4 of 12; nor had the 17 pairs before (−0.6%, −6.4%). Over the four runs v0.5.1 was slower in 15 of 34 pairs. In the run that met the test, the ARM64 runner answered twice as fast as in the three others, for both builds (1.6 against 3.6 ms per request under that load). The requests of that load (sessions, events and projects, with tokens for all projects) go through code that v0.5.1 changed only by the rate limiter's sweep, at most once a second over some forty buckets, and by checks that return at once for such tokens; the replay fix (N-05) is not on that path. No cause was found, and a cost that shows only on faster ARM64 machines cannot be ruled out.
- **Revocation on Linux ARM64** was −2.4% in the five pairs and +7.3% in the twelve, v0.5.1 slower in 3 of 5 and 5 of 12; over the four runs, in 21 of 34 pairs.
- **Other integration differences above 10%** did not hold up either (p ≥ 0.15): in the five pairs, the internal session list on macOS Apple silicon (p50 +39.0%, p99 +26.9%), adapter events at p99 there (+11.9%) and revocation there (+80.3%, a variation of 128% for v0.5.0); in the twelve, the hook on macOS Intel when nothing listens (+22.1%) and when a request is answered (+12.5%). Several figures were faster by more than 10%.
- S-01 to S-13, S-13 with reconnections included, passed again on the five targets on `f1b88e8` (run 48010542401).

Each cell gives v0.5.1's median and its difference from v0.5.0; differences above 10% are in bold. Terminal, without Git activity (48004559571):

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Daemon start-up (ms) | 13.8 (-7.4%) | 12.9 (-1.5%) | 62.8 (-4.6%) | 37.4 (-4.6%) | 52.1 (+1.2%) |
| Idle CPU (%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) |
| Idle memory (MiB) | 16.8 (+1.2%) | 15.5 (+2.6%) | 16.3 (+0.0%) | 13.2 (+0.0%) | 10.3 (+0.0%) |
| Memory, 1 session (MiB) | 18.9 (+2.2%) | 17.1 (+0.6%) | 21.3 (+0.9%) | 15.8 (+0.6%) | 13 (+0.0%) |
| Memory, 4 sessions (MiB) | 20.4 (+1.5%) | 18.9 (+1.1%) | 22.8 (+0.0%) | 17.4 (+0.0%) | 14.8 (+0.0%) |
| Memory, 10 sessions (MiB) | 23.1 (+1.3%) | 21.6 (+0.5%) | 26.3 (-0.8%) | 20.6 (+1.5%) | 18.1 (-0.5%) |
| CPU, 10 sessions (%) | 0.10 (+0.0%) | 0 (-100.0%) | 0.15 (+0.0%) | 0.20 (+0.0%) | 0.10 (+0.0%) |
| Throughput (MiB/s) | 35.2 (+0.6%) | 49.7 (-1.2%) | 7.3 (-2.7%) | 21.8 (+11.8%) | 7.7 (-7.2%) |
| Keystroke echo p50 (ms) | 0.24 (+0.0%) | 0.30 (+3.4%) | 0.56 (+1.8%) | 0.29 (-19.4%) | 0.56 (-11.1%) |
| Keystroke echo p95 (ms) | 0.32 (-3.0%) | 0.38 (-2.6%) | 10.1 (-2.2%) | 0.51 (-28.2%) | 0.76 (-9.5%) |
| Keystroke echo p99 (ms) | 0.60 (**+15.4%**) | 0.61 (-1.6%) | 17.5 (+9.7%) | 1.05 (-18.6%) | 0.93 (-13.1%) |
| Full snapshot (ms) | 1.05 (-4.5%) | 1.01 (**+18.8%**) | 1 (+1.0%) | 0.62 (-21.5%) | 1.33 (+3.9%) |
| Reconnection (ms) | 1.11 (+1.8%) | 1.3 (+3.2%) | 1.64 (+0.6%) | 1.17 (-19.3%) | 2.17 (-9.6%) |
| Restoration during a burst (ms) | 137 (-0.7%) | 111 (-1.0%) | 768 (+0.2%) | 219 (-7.0%) | 546 (+2.3%) |
| Burst alone (ms) | 173 (+2.6%) | 131 (+5.6%) | 863 (+0.6%) | 241 (-12.8%) | 647 (-0.7%) |
| Burst with a stalled client (ms) | 173 (+0.1%) | 133 (+1.8%) | 856 (+1.8%) | 251 (-2.8%) | 684 (+3.0%) |
| Create, stop and delete p50 (ms) | 12.6 (+7.9%) | 11.6 (-1.9%) | 214 (+0.1%) | 18.2 (-4.2%) | 23.8 (-4.0%) |
| Create, stop and delete p95 (ms) | 15.6 (+7.8%) | 18.9 (+9.1%) | 234 (+2.2%) | 28.4 (-20.8%) | 34 (-10.2%) |
| Memory after the cycles (MiB) | 44.2 (-3.9%) | 39.6 (+1.0%) | 28.3 (-0.7%) | 28.6 (+0.0%) | 30.8 (-1.0%) |
| Stop with 10 sessions (ms) | 106 (-0.2%) | 107 (+0.2%) | 220 (+0.5%) | 187 (+3.9%) | 131 (-5.5%) |

While an agent uses Git in the repository (48004559571):

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Daemon start-up (ms) | 14.5 (+2.1%) | 13.1 (+2.3%) | 82.1 (**+22.4%**) | 46 (**+13.0%**) | 47.6 (-8.8%) |
| Idle CPU (%) | 0 (-100.0%) | 0 (-100.0%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) |
| Idle memory (MiB) | 17 (+3.0%) | 15.5 (+2.6%) | 16.4 (+1.2%) | 13.2 (+0.0%) | 10.3 (+0.0%) |
| Memory, 1 session (MiB) | 19.7 (+4.2%) | 18 (+0.6%) | 21.9 (+1.4%) | 16.6 (+0.6%) | 13.8 (-1.4%) |
| Memory, 4 sessions (MiB) | 21.3 (+2.9%) | 19.5 (+0.5%) | 23.8 (+0.0%) | 18.2 (+0.0%) | 15.6 (+0.0%) |
| Memory, 10 sessions (MiB) | 24.1 (+2.6%) | 22.3 (+0.5%) | 27 (-0.4%) | 21.3 (+0.0%) | 19.1 (+0.0%) |
| CPU, 10 sessions (%) | 0.20 (+0.0%) | 0.20 (+0.0%) | 0.30 (-33.3%) | 0.30 (-25.0%) | 0.70 (+40.0%) |
| Throughput (MiB/s) | 34.4 (+1.2%) | 48.4 (-3.2%) | 6.9 (+0.0%) | 21.8 (**-23.5%**) | 8.9 (+17.1%) |
| Keystroke echo p50 (ms) | 0.24 (+0.0%) | 0.30 (+3.4%) | 0.58 (+3.6%) | 0.29 (-12.1%) | 0.63 (+0.0%) |
| Keystroke echo p95 (ms) | 0.36 (+2.9%) | 0.40 (+0.0%) | 10 (-1.3%) | 0.54 (-29.9%) | 0.88 (-3.3%) |
| Keystroke echo p99 (ms) | 0.62 (-1.6%) | 0.60 (+3.4%) | 16.1 (-2.4%) | 0.81 (-68.2%) | 1.15 (-19.0%) |
| Full snapshot (ms) | 1.21 (**+22.2%**) | 0.95 (+4.4%) | 0.98 (-5.8%) | 0.77 (-2.5%) | 1.41 (+3.7%) |
| Reconnection (ms) | 1.09 (-1.8%) | 1.27 (+0.8%) | 1.79 (+9.8%) | 1.24 (-9.5%) | 2.28 (+5.6%) |
| Restoration during a burst (ms) | 141 (-1.5%) | 109 (-2.3%) | 820 (-0.4%) | 224 (+3.4%) | 492 (-11.0%) |
| Burst alone (ms) | 173 (-1.2%) | 127 (-0.9%) | 930 (+2.5%) | 292 (**+22.0%**) | 612 (-10.9%) |
| Burst with a stalled client (ms) | 175 (-0.2%) | 133 (-1.9%) | 927 (+0.5%) | 297 (**+36.7%**) | 661 (+2.4%) |
| Create, stop and delete p50 (ms) | 12.7 (-7.3%) | 11.9 (-4.3%) | 213 (-0.1%) | 19.4 (+6.1%) | 25.1 (-6.8%) |
| Create, stop and delete p95 (ms) | 15.3 (-5.9%) | 13.9 (-11.5%) | 235 (+0.0%) | 36.6 (+3.9%) | 35 (-12.3%) |
| Memory after the cycles (MiB) | 46 (+2.7%) | 40.7 (+1.5%) | 28.9 (-0.7%) | 29 (+0.0%) | 32.1 (+2.2%) |
| Stop with 10 sessions (ms) | 107 (-0.3%) | 107 (-0.2%) | 222 (-2.5%) | 209 (-20.5%) | 204 (+0.1%) |

| S-11 | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Git processes per read, v0.5.0 | 0.63 to 0.91 | 0.60 to 0.70 | 0.58 to 0.58 | 0.64 to 0.90 | 0.61 to 0.69 |
| Git processes per read, v0.5.1 | 0.66 to 0.70 | 0.65 to 0.96 | 0.57 to 0.58 | 0.63 to 0.91 | 0.62 to 0.68 |
| Burst with Git reads ÷ burst alone, v0.5.0 | 1.45 (1.21 to 1.61) | 1.39 (1.21 to 1.51) | 2.61 (2.58 to 2.98) | 1.61 (1.36 to 2.84) | 1.72 (1.53 to 2.07) |
| Burst with Git reads ÷ burst alone, v0.5.1 | 1.52 (1.17 to 1.90) | 1.52 (1.46 to 2.02) | 2.70 (2.42 to 3.13) | 1.43 (1.25 to 2.55) | 1.50 (1.20 to 1.81) |

The integration API, five pairs (48004559571):

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Idle memory, 10 sessions (MiB) | 21.8 (+2.3%) | 20 (+1.0%) | 25.1 (+0.4%) | 19.8 (+0.5%) | 16.6 (+0.0%) |
| `/api/v1/sessions` p50 (ms) | 0.84 (-9.7%) | 0.48 (+4.3%) | 0.93 (-16.2%) | 2.03 (**+39.0%**) | 2.36 (-1.7%) |
| `/api/v1/sessions` p99 (ms) | 1.56 (-4.3%) | 0.96 (-5.0%) | 1.71 (-10.9%) | 4.91 (**+26.9%**) | 3.23 (-7.7%) |
| `/info` p50 (ms) | 0.47 (-26.6%) | 0.32 (+0.0%) | 0.72 (-8.9%) | 1.32 (+3.9%) | 1.97 (-1.0%) |
| `/sessions`, token for all projects, p50 (ms) | 1.05 (-7.9%) | 0.72 (+1.4%) | 1.37 (-1.4%) | 2.64 (-5.7%) | 2.85 (+0.0%) |
| `/sessions`, token for all projects, p99 (ms) | 2.12 (-1.9%) | 1.12 (-5.1%) | 2.30 (-4.2%) | 5.48 (-11.9%) | 3.98 (-0.5%) |
| `/sessions`, token for one project, p50 (ms) | 1.08 (-0.9%) | 0.68 (+3.0%) | 1.27 (-5.2%) | 2.43 (-9.3%) | 2.84 (+0.4%) |
| `/sessions`, owner token, p50 (ms) | 1.03 (-5.5%) | 0.65 (-1.5%) | 1.18 (-7.8%) | 2.76 (+1.5%) | 2.85 (+0.7%) |
| `/events?limit=100` p50 (ms) | 0.87 (-8.4%) | 0.53 (+0.0%) | 0.92 (-22.0%) | 2.31 (+4.1%) | 2.59 (-0.4%) |
| 20 clients: answers per second | 1,140 (-0.4%) | 1,150 (+0.2%) | 1,164 (-0.2%) | 1,163 (+3.3%) | 1,162 (+1.6%) |
| 20 clients: refused (429) in 10 s | 183 (184) | 183 (184) | 145 (131) | 163 (160) | 145 (145) |
| 20 clients: latency p50 (ms) | 1.96 (+0.5%) | 1.76 (**+13.5%**) | 5.95 (-5.6%) | 3.32 (-4.9%) | 5.21 (-0.2%) |
| 20 clients: latency p99 (ms) | 8.24 (+0.0%) | 8.10 (+4.2%) | 13.2 (-6.1%) | 13.4 (-9.4%) | 14.6 (-1.8%) |
| 20 clients: daemon CPU (%) | 35.5 (-1.7%) | 46 (+1.5%) | 59.4 (-2.3%) | 35.6 (+4.7%) | 80 (+1.3%) |
| 20 clients: daemon memory (MiB) | 26 (+1.2%) | 24.4 (+0.4%) | 29.9 (-1.0%) | 25 (+1.2%) | 21 (+0.0%) |
| Memory per subscription (KiB) | 52 (+0.4%) | 50.1 (-5.1%) | 57.7 (+4.9%) | 58.1 (+0.5%) | 43.4 (-4.2%) |
| Revocation, 10 streams: p50 (ms) | 1.11 (-12.6%) | 0.82 (-2.4%) | 2.08 (+1.5%) | 2.38 (**+80.3%**) | 1.80 (+5.9%) |
| Revocation, 10 streams: slowest (ms) | 1.95 (+3.7%) | 1.18 (-24.8%) | 3.73 (-1.3%) | 3.06 (**+67.2%**) | 3.02 (-3.2%) |
| Adapter event accepted p50 (ms) | 0.87 (-6.5%) | 0.79 (+8.2%) | 1.08 (-4.4%) | 2.18 (-1.8%) | 2.37 (+0.4%) |
| Adapter event accepted p99 (ms) | 2.07 (-11.2%) | 1.56 (+0.6%) | 2.30 (-3.8%) | 5.94 (**+11.9%**) | 3.27 (-51.8%) |
| Duplicate adapter event p50 (ms) | 0.81 (-14.7%) | 0.80 (-2.4%) | 0.99 (-3.9%) | 1.86 (-8.8%) | 2.27 (-1.3%) |
| Hook, request answered, p50 (ms) | 3.13 (-11.6%) | 3.36 (+1.8%) | 13.7 (-2.0%) | 8.54 (-27.4%) | 6.88 (+1.6%) |
| Hook, nothing listening, p50 (ms) | 2.19 (-0.5%) | 2.30 (-2.1%) | 2,014 (+0.0%) | 5.09 (-8.8%) | 5.84 (-0.3%) |
| Hook, listener that never answers, p50 (ms) | 2,048 (-0.0%) | 2,048 (-0.0%) | 2,034 (+0.2%) | 2,012 (-0.3%) | 2,007 (-0.0%) |

The integration API, twelve pairs (48015296609):

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Idle memory, 10 sessions (MiB) | 21.4 (+1.7%) | 20.2 (+1.5%) | 25.2 (+0.4%) | 19.8 (+1.0%) | 16.4 (-0.6%) |
| `/api/v1/sessions` p50 (ms) | 0.74 (+0.7%) | 0.88 (+0.0%) | 1.22 (-1.2%) | 1.69 (-0.3%) | 2.73 (-3.2%) |
| `/api/v1/sessions` p99 (ms) | 1.31 (+2.7%) | 1.54 (-7.5%) | 2.04 (-6.2%) | 3.64 (+2.4%) | 3.60 (-7.2%) |
| `/info` p50 (ms) | 0.49 (+2.1%) | 0.60 (-0.8%) | 0.77 (-2.5%) | 1.18 (-2.9%) | 2.25 (-4.3%) |
| `/sessions`, token for all projects, p50 (ms) | 0.92 (+0.5%) | 1.19 (-0.4%) | 1.60 (-2.1%) | 2.10 (-3.0%) | 3.31 (-7.9%) |
| `/sessions`, token for all projects, p99 (ms) | 1.38 (+2.2%) | 1.59 (+3.2%) | 2.45 (-1.4%) | 4.29 (-1.9%) | 4.35 (-4.0%) |
| `/sessions`, token for one project, p50 (ms) | 0.88 (+1.1%) | 1.15 (+0.0%) | 1.57 (+0.6%) | 2.04 (+0.0%) | 3.38 (-2.9%) |
| `/sessions`, owner token, p50 (ms) | 0.88 (+0.0%) | 1.14 (-0.9%) | 1.56 (+3.0%) | 2.04 (+1.5%) | 3.23 (-10.2%) |
| `/events?limit=100` p50 (ms) | 0.76 (+0.0%) | 1.06 (+7.0%) | 1.36 (+0.7%) | 1.89 (+1.6%) | 2.92 (-5.3%) |
| 20 clients: answers per second | 1,150 (-0.2%) | 1,142 (-0.1%) | 1,162 (+0.3%) | 1,151 (-0.6%) | 1,155 (+0.9%) |
| 20 clients: refused (429) in 10 s | 181 (180) | 166 (165) | 127 (128) | 150 (146) | 113 (122) |
| 20 clients: latency p50 (ms) | 2.38 (+0.0%) | 3.62 (-2.4%) | 7.50 (+1.7%) | 4.19 (-3.2%) | 7.59 (+4.1%) |
| 20 clients: latency p99 (ms) | 9.18 (+3.7%) | 10.9 (-1.4%) | 17 (+1.2%) | 15.8 (+1.5%) | 19.3 (-6.9%) |
| 20 clients: daemon CPU (%) | 36.4 (-0.5%) | 48.2 (+0.0%) | 82.4 (-1.1%) | 45.7 (-5.4%) | 98.7 (+5.6%) |
| 20 clients: daemon memory (MiB) | 25.9 (+2.4%) | 24.1 (+1.0%) | 30.6 (+0.7%) | 25.1 (+0.4%) | 21 (+0.0%) |
| Memory per subscription (KiB) | 52.3 (-1.9%) | 54.5 (+0.6%) | 53.1 (-1.4%) | 57.8 (-0.7%) | 43.3 (-0.9%) |
| Revocation, 10 streams: p50 (ms) | 1.46 (+4.7%) | 1.91 (+7.3%) | 2.13 (-7.2%) | 1.49 (-12.4%) | 2.16 (-12.6%) |
| Revocation, 10 streams: slowest (ms) | 2.44 (-0.2%) | 3.42 (+3.5%) | 4.01 (-3.5%) | 2.30 (-2.1%) | 3.53 (-14.7%) |
| Adapter event accepted p50 (ms) | 0.95 (+0.0%) | 1.11 (+0.9%) | 1.28 (-0.4%) | 1.76 (+1.7%) | 2.71 (+1.1%) |
| Adapter event accepted p99 (ms) | 2.29 (-5.7%) | 2.17 (-3.3%) | 2.56 (+0.0%) | 4.82 (-14.0%) | 4.57 (-2.3%) |
| Duplicate adapter event p50 (ms) | 0.84 (+0.0%) | 1.06 (+0.5%) | 1.14 (+0.9%) | 1.56 (+1.3%) | 2.60 (+1.8%) |
| Hook, request answered, p50 (ms) | 3.95 (-1.0%) | 4.71 (-1.1%) | 16.6 (+0.0%) | 9.73 (+6.9%) | 8.36 (**+12.5%**) |
| Hook, nothing listening, p50 (ms) | 2.69 (-2.4%) | 3.59 (-0.6%) | 2,017 (-0.0%) | 4.88 (-8.9%) | 7.54 (**+22.1%**) |
| Hook, listener that never answers, p50 (ms) | 2,048 (-0.0%) | 2,048 (+0.0%) | 2,031 (-0.1%) | 2,012 (+0.0%) | 2,009 (+0.0%) |

### v0.5.0 against v0.4.0

`scripts/measure.mjs` measured the published v0.4.0 binary and the v0.5.0 candidate alternately, five times each, on each hosted runner, with the same fixture and a fresh data directory per run; then five more pairs with `--git-load`. Runtime qualification run 47801011718 on commit `fbddd76`, whose product code is the released code (later commits changed tests, scripts and documentation only); the raw results, S-11's included, are in [measurements/v0.5.0-comparison](measurements/v0.5.0-comparison). Each cell gives v0.5.0's median and its difference from v0.4.0; differences in bold are more than 10% worse.

Without Git activity:

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Daemon start-up (ms) | 10.9 (+2.8%) | 13.5 (+8.9%) | 60.9 (+0.8%) | 37.7 (+0.8%) | 45.4 (-1.5%) |
| Idle CPU (%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) |
| Idle memory (MiB) | 16.8 (**+10.5%**) | 15.1 (+7.9%) | 16.3 (+3.8%) | 13.2 (+6.5%) | 10.3 (+5.1%) |
| Memory, 1 session (MiB) | 18.6 (**+10.1%**) | 16.9 (+7.6%) | 20.9 (+1.5%) | 15.7 (+6.1%) | 13 (+4.0%) |
| Memory, 4 sessions (MiB) | 20.6 (**+12.0%**) | 18.7 (+7.5%) | 22.7 (+2.7%) | 17.5 (+5.4%) | 14.7 (+3.5%) |
| Memory, 10 sessions (MiB) | 23.3 (+8.9%) | 21.4 (+5.4%) | 26.1 (+2.8%) | 20.5 (+3.5%) | 18.2 (+4.0%) |
| CPU, 10 sessions (%) | 0.10 (+0.0%) | 0.20 (+100.0%) | 0 (+0.0%) | 0.10 (-50.0%) | 0.20 (+0.0%) |
| Throughput (MiB/s) | 45.6 (-0.7%) | 50.4 (+2.0%) | 7.20 (+0.0%) | 19.7 (-1.5%) | 8.70 (-7.4%) |
| Keystroke echo p50 (ms) | 0.18 (+0.0%) | 0.27 (-6.9%) | 0.55 (+0.0%) | 0.33 (+3.1%) | 0.67 (**+15.5%**) |
| Keystroke echo p95 (ms) | 0.25 (+0.0%) | 0.37 (-2.6%) | 10.2 (+0.3%) | 0.75 (**+13.6%**) | 0.95 (**+33.8%**) |
| Keystroke echo p99 (ms) | 0.51 (**+18.6%**) | 0.72 (**+24.1%**) | 21.4 (+0.0%) | 1.39 (**+61.6%**) | 2.80 (**+218.2%**) |
| Full snapshot (ms) | 0.74 (-1.3%) | 0.84 (-7.7%) | 0.93 (**+12.0%**) | 0.75 (**+15.4%**) | 1.24 (-2.4%) |
| Reconnection (ms) | 0.87 (+2.4%) | 1.23 (-4.7%) | 1.62 (+4.5%) | 2.29 (**+92.4%**) | 2.61 (**+17.6%**) |
| Restoration during a burst (ms) | 109 (-3.1%) | 110 (-2.1%) | 788 (+0.3%) | 266 (**+10.9%**) | 466 (-10.9%) |
| Burst alone (ms) | 136 (+0.6%) | 126 (+4.1%) | 891 (-0.1%) | 290 (**+31.7%**) | 584 (-2.6%) |
| Burst with a stalled client (ms) | 139 (-0.6%) | 128 (-0.2%) | 870 (-1.1%) | 271 (-0.6%) | 614 (+2.5%) |
| Create, stop and delete p50 (ms) | 8.58 (-1.7%) | 11.4 (-3.6%) | 213 (+0.4%) | 18.9 (+2.2%) | 23.1 (-0.4%) |
| Create, stop and delete p95 (ms) | 11.3 (-2.8%) | 14.1 (-3.2%) | 234 (+0.3%) | 35.8 (+7.3%) | 30.4 (-8.3%) |
| Memory after the cycles (MiB) | 43.3 (-2.0%) | 36.2 (-4.0%) | 28.2 (+1.8%) | 28.6 (+2.1%) | 31.1 (+1.6%) |
| Stop with 10 sessions (ms) | 105 (+0.0%) | 107 (+0.2%) | 219 (+0.4%) | 261 (**+19.5%**) | 250 (**+16.9%**) |

While an agent uses Git in the repository:

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Daemon start-up (ms) | 10.8 (+4.9%) | 13.1 (+5.6%) | 61.2 (-6.8%) | 31.9 (-13.6%) | 37.7 (+7.4%) |
| Idle CPU (%) | 0 (+0.0%) | 0 (+0.0%) | 0 (+0.0%) | 0.10 (+0.0%) | 0 (+0.0%) |
| Idle memory (MiB) | 16.6 (**+10.7%**) | 15.1 (+7.9%) | 16.3 (+3.8%) | 13.3 (+7.3%) | 10.3 (+5.1%) |
| Memory, 1 session (MiB) | 19.5 (+8.9%) | 17.7 (+8.6%) | 22 (+4.3%) | 16.5 (+6.5%) | 13.9 (+5.3%) |
| Memory, 4 sessions (MiB) | 21.1 (+8.8%) | 19.3 (+6.6%) | 23.7 (+2.6%) | 18.1 (+4.0%) | 15.5 (+4.0%) |
| Memory, 10 sessions (MiB) | 23.9 (+7.2%) | 22.1 (+5.2%) | 27.1 (+3.0%) | 21.2 (+3.9%) | 19 (+2.7%) |
| CPU, 10 sessions (%) | 0.20 (+0.0%) | 0.20 (+0.0%) | 0.30 (-33.3%) | 0.40 (+0.0%) | 0.50 (+25.0%) |
| Throughput (MiB/s) | 45 (-1.1%) | 49.8 (+1.6%) | 6.70 (+1.5%) | 20.6 (+2.0%) | 9.40 (-8.7%) |
| Keystroke echo p50 (ms) | 0.17 (-5.6%) | 0.30 (+0.0%) | 0.55 (+0.0%) | 0.27 (+0.0%) | 0.42 (-4.5%) |
| Keystroke echo p95 (ms) | 0.24 (+0.0%) | 0.40 (-2.4%) | 10.3 (+1.9%) | 0.42 (+0.0%) | 0.53 (+0.0%) |
| Keystroke echo p99 (ms) | 0.42 (-2.3%) | 0.61 (-20.8%) | 18.9 (-12.3%) | 0.59 (-6.3%) | 0.73 (**+14.1%**) |
| Full snapshot (ms) | 0.72 (-2.7%) | 0.95 (**+11.8%**) | 0.93 (+4.5%) | 0.61 (**+22.0%**) | 1.16 (**+13.7%**) |
| Reconnection (ms) | 0.82 (-1.2%) | 1.29 (+2.4%) | 1.57 (-2.5%) | 1 (-5.7%) | 1.67 (+8.4%) |
| Restoration during a burst (ms) | 113 (-3.0%) | 111 (+2.2%) | 840 (-0.8%) | 257 (**+18.4%**) | 405 (-1.1%) |
| Burst alone (ms) | 140 (+0.4%) | 126 (+1.8%) | 951 (-1.2%) | 265 (**+21.3%**) | 484 (**+10.0%**) |
| Burst with a stalled client (ms) | 139 (-0.1%) | 128 (-5.3%) | 947 (-0.6%) | 290 (**+30.3%**) | 513 (+4.7%) |
| Create, stop and delete p50 (ms) | 9.52 (+2.9%) | 12.7 (-2.2%) | 213 (-0.0%) | 19.3 (**+13.0%**) | 21.7 (-1.8%) |
| Create, stop and delete p95 (ms) | 12.3 (-1.2%) | 14.8 (-11.4%) | 235 (+0.0%) | 42.6 (**+20.7%**) | 30.8 (-5.8%) |
| Memory after the cycles (MiB) | 46.2 (+2.4%) | 38.7 (-0.5%) | 28.7 (+1.8%) | 29.1 (+3.6%) | 31.4 (+2.3%) |
| Stop with 10 sessions (ms) | 105 (+0.0%) | 108 (+0.2%) | 219 (+0.2%) | 269 (**+37.8%**) | 142 (+9.3%) |

The test for a regression is the one used for v0.3.0 below: more than 10% worse, a variation below 10% in both builds, and p < 0.05 in an exact two-sided Mann–Whitney test over the five runs of each.

- **Memory on Linux x64** is the only difference that meets it: 15.2 → 16.8 MiB at idle (+10.5%, p < 0.01), 16.9 → 18.6 MiB with one session (+10.1%), 18.4 → 20.6 MiB with four (+12.0%), and 15.0 → 16.6 MiB at idle while an agent uses Git (+10.7%). It is a fixed amount: with ten sessions the difference is the same 1.9 MiB (+8.9%), and after 40 create, stop and delete cycles v0.5.0 uses less (-2.0%). The private memory `measure.mjs` records at idle moved from 5.9 to 6.1 MiB; the rest is pages of the executable. A separate run on the same runner type (47809085887, three idle starts of each build, `/proc/<pid>/smaps_rollup`) gave 14.8 → 15.7 MiB resident, of which pages mapped from the executable 9.0 → 9.8 MiB and anonymous memory 5.8 → 5.8 to 6.0 MiB, with the same eight threads. The Linux x64 executable grew from 11.3 to 13.2 MB with the integration code and the larger interface it serves. On the other targets the same growth stays under 10% (Linux ARM64 +7.9% at idle, Windows +3.8%, macOS +5.1% to +7.3%).
- **Other differences above 10%** did not hold up statistically (variation from 8% to 132%, p ≥ 0.056). Slower: keystroke echo p99 on Linux; keystroke echo, reconnection and stop with ten sessions on macOS Intel, and the full snapshot and the burst alone there with Git activity; keystroke echo p95 and p99, reconnection, bursts, restoration, full snapshot, session cycles and stop with ten sessions on macOS Apple silicon; the full snapshot on Windows and, with Git activity, on Linux ARM64. Faster: start-up on macOS Apple silicon with Git activity, keystroke echo p99 on Linux ARM64 and Windows and session cycles p95 on Linux ARM64 with Git activity, restoration on macOS Intel. Processor percentages differ by 0.15 points or less.

S-11 ran in the same job, five pairs per target, and three more runs of each build with Git processes counted:

| S-11 | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Git processes per read, v0.4.0 | 0.66 to 0.72 | 0.65 to 0.77 | 0.57 to 0.59 | 0.61 to 0.76 | 0.63 to 0.72 |
| Git processes per read, v0.5.0 | 0.63 to 0.73 | 0.59 to 0.73 | 0.57 to 0.58 | 0.66 to 0.68 | 0.57 to 0.69 |
| Burst with Git reads ÷ burst alone, v0.4.0 | 1.49 (0.98 to 1.70) | 1.60 (1.18 to 1.64) | 2.49 (2.22 to 2.69) | 1.65 (0.95 to 2.33) | 1.49 (1.24 to 1.86) |
| Burst with Git reads ÷ burst alone, v0.5.0 | 1.43 (1.02 to 1.55) | 1.52 (1.16 to 1.85) | 2.49 (2.38 to 3.09) | 1.52 (0.91 to 1.94) | 1.49 (1.20 to 1.61) |

Ratios are medians of the five pairs, with their range.

**What v0.5.0 adds.** `scripts/integration-measure.mjs` ran both builds alternately, five times each, with ten idle sessions (run 47803830107 on commit `470d05b`, the same product code). v0.4.0 has no integration API, so only its idle memory and its internal reads compare; the other rows are v0.5.0's medians. The raw results are in [measurements/v0.5.0-integrations](measurements/v0.5.0-integrations).

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Idle memory, 10 sessions (MiB) | 21.2 (+6.5%) | 19.7 (+6.5%) | 25.1 (+2.0%) | 19.7 (+4.8%) | 16.5 (+3.1%) |
| `/api/v1/sessions` p50 (ms) | 1.21 (-1.6%) | 0.45 (-2.2%) | 1.11 (-1.8%) | 1.70 (-4.0%) | 2.76 (-5.5%) |
| `/api/v1/sessions` p99 (ms) | 1.76 (+1.7%) | 0.97 (-15.7%) | 1.69 (-2.3%) | 5.38 (**+10.0%**) | 3.72 (-2.6%) |
| `/info` p50 (ms) | 0.87 | 0.30 | 0.77 | 1.14 | 2.31 |
| `/sessions`, token for all projects, p50 (ms) | 1.36 | 0.67 | 1.39 | 2.04 | 3.49 |
| `/sessions`, token for all projects, p99 (ms) | 1.96 | 1.15 | 2.26 | 5.12 | 4.92 |
| `/sessions`, token for one project, p50 (ms) | 1.27 | 0.61 | 1.32 | 2.05 | 3.33 |
| `/sessions`, owner token, p50 (ms) | 1.25 | 0.63 | 1.27 | 1.86 | 3.56 |
| `/events?limit=100` p50 (ms) | 1.07 | 0.46 | 1.17 | 1.79 | 3.20 |
| 20 clients: answers per second | 1,146 | 1,145 | 1,167 | 1,171 | 1,124 |
| 20 clients: refused (429) in 10 s | 166 | 184 | 131 | 164 | 86 |
| 20 clients: latency p50 (ms) | 3.71 | 1.67 | 6.16 | 3.68 | 10.1 |
| 20 clients: latency p99 (ms) | 11.7 | 7.38 | 13.7 | 13.7 | 26.1 |
| 20 clients: daemon CPU (%) | 49.9 | 43.6 | 60.2 | 39.4 | 116 |
| 20 clients: daemon memory (MiB) | 25.6 | 24.1 | 30.2 | 25 | 21.1 |
| Memory per subscription (KiB) | 52.3 | 51.8 | 54.9 | 56.5 | 42.5 |
| Revocation, 10 streams: p50 (ms) | 2.31 | 0.73 | 2.10 | 1.24 | 2.64 |
| Revocation, 10 streams: slowest (ms) | 3.92 | 1.42 | 3.92 | 2.08 | 4.42 |
| Adapter event accepted p50 (ms) | 1.21 | 0.72 | 1.11 | 1.74 | 2.77 |
| Adapter event accepted p99 (ms) | 2.96 | 1.51 | 2.20 | 5.56 | 4.36 |
| Duplicate adapter event p50 (ms) | 1.05 | 0.78 | 0.99 | 1.57 | 2.62 |
| Hook, request answered, p50 (ms) | 4.85 | 3.35 | 13.7 | 9.56 | 8.76 |
| Hook, nothing listening, p50 (ms) | 3.42 | 2.33 | 2,014 | 4.78 | 7.73 |
| Hook, listener that never answers, p50 (ms) | 2,048 | 2,048 | 2,031 | 2,011 | 2,009 |

- The integration API answers the session list 0.04 to 0.80 ms slower than the internal API (medians), with a token for all projects, a token for one project or the owner's token alike: a token limited to one project is no slower than one for all projects, so checking resources costs no measurable time. The internal API itself answers as fast as in v0.4.0; its p99 on macOS Apple silicon (+10.0%) varies by 58% from run to run (p = 1).
- Twenty clients reading as fast as they can get about 1,150 answers a second in all, the rate their twenty tokens allow (50 a second each, with a burst of 100); the rest are refused at once with `429`. The daemon then uses 39% to 116% of one processor and 21 to 30 MiB.
- An open subscription costs 42 to 57 KiB. Revoking a token ends its ten streams within 1.4 to 4.4 ms.
- An adapter event is accepted in 0.7 to 2.8 ms, a duplicate answered in about the same time.
- The hook command takes 3 to 14 ms when Agent Bridge answers. When nothing listens on the port it gives up at once on Linux and macOS (2 to 8 ms) and after about 2 seconds on Windows, where a connection to a closed local port is retried before it fails; against a listener that never answers it gives up after its 2-second limit. It always exits with 0 and prints nothing.

S-13 (100,000 lines while integrations read, follow and report) passed on the five targets in run 47801011718, with S-01 to S-12: all the output arrived in order, under load in at most twice the time plus three seconds, the twenty typed lines were echoed once each and in order, every stream said it was ready and saw what the adapter reported, and every subscription ended once its client left. Where two values are given, they are those of the run without and with typing:

| S-13 | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| 100,000 lines, no integration (ms) | 193.7 | 140.9 | 828 | 418.6 | 771.4 |
| 100,000 lines under integration load (ms) | 228 | 213.5 | 866.5 | 431.6 | 860.8 |
| Ratio | 1.18 | 1.52 | 1.05 | 1.03 | 1.12 |
| 100,000 lines with 20 typed lines, under load (ms) | 484.9 | 415.9 | 1001 | 512.8 | 622.6 |
| Integration reads answered | 63 and 109 | 102 and 77 | 101 and 101 | 88 and 101 | 106 and 107 |
| Their p95 (ms) | 28.5 and 30 | 6.7 and 10.7 | 5.6 and 5.3 | 46.9 and 7.9 | 15.1 and 12.7 |
| Reads refused with 429 | 0 and 3 | 3 and 3 | 3 and 3 | 0 and 3 | 3 and 3 |
| Adapter events seen by every stream | 4 and 8 | 4 and 7 | 11 and 13 | 6 and 8 | 13 and 9 |
| Stream resyncs | 0 and 0 | 0 and 0 | 0 and 0 | 0 and 0 | 0 and 0 |
| Terminal resyncs: alone, under load, typing | 0, 0, 0 | 0, 0, 0 | 0, 0, 0 | 2, 0, 0 | 2, 2, 3 |
| Subscriptions ended after their clients left (ms) | 1 | 1.4 | 1.3 | 1.7 | 2.7 |

### v0.4.0 against v0.3.0

`scripts/measure.mjs` measured the published v0.3.0 binary and the v0.4.0 candidate alternately, five times each, on each hosted runner, with the same fixture and a fresh data directory per run; then five more pairs with `--git-load`, as below. Resource sampling was on, as by default. Runtime qualification run 47683820282 on commit `2cdc00e`; the raw results, S-11's included, are in [measurements/v0.4.0-comparison](measurements/v0.4.0-comparison). Each cell gives v0.4.0's median and its difference from v0.3.0; differences in bold are more than 10% worse.

Without Git activity:

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Daemon start-up (ms) | 7.40 (+5.7%) | 11.2 (+6.7%) | 65.1 (+6.0%) | 20.4 (-44.6%) | 40.7 (+6.0%) |
| Idle CPU (%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| Idle memory (MiB) | 15.4 (+8.5%) | 14.5 (**+13.3%**) | 15.7 (+2.6%) | 12.4 (+6.9%) | 9.80 (+6.5%) |
| Memory, 1 session (MiB) | 17.3 (+9.5%) | 16.2 (**+12.5%**) | 20.6 (+6.7%) | 14.8 (+9.6%) | 12.4 (**+10.7%**) |
| Memory, 4 sessions (MiB) | 18.9 (**+11.2%**) | 17.7 (**+13.5%**) | 22.1 (+6.3%) | 16.6 (**+10.7%**) | 14.1 (**+11.0%**) |
| Memory, 10 sessions (MiB) | 21.8 (**+12.4%**) | 20.5 (**+11.4%**) | 25.8 (+8.4%) | 19.9 (**+12.4%**) | 17.7 (**+14.2%**) |
| CPU, 10 sessions (%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0.10 (0.0%) | 0.10 (0.0%) |
| Throughput (MiB/s) | 54.7 (-2.1%) | 52.4 (+0.2%) | 11.3 (-1.7%) | 37.9 (+33.0%) | 8.00 (+1.3%) |
| Keystroke echo p50 (ms) | 0.14 (0.0%) | 0.26 (+4.0%) | 0.50 (0.0%) | 0.17 (-32.0%) | 0.53 (+8.2%) |
| Keystroke echo p95 (ms) | 0.22 (-4.3%) | 0.34 (-2.9%) | 10.6 (+5.0%) | 0.36 (-33.3%) | 0.68 (**+11.5%**) |
| Keystroke echo p99 (ms) | 0.42 (**+13.5%**) | 0.53 (-3.6%) | 15.9 (-16.5%) | 0.54 (-27.0%) | 0.82 (**+12.3%**) |
| Full snapshot (ms) | 0.61 (+7.0%) | 0.76 (-8.4%) | 1.16 (+2.7%) | 0.56 (-30.0%) | 1.26 (-0.8%) |
| Reconnection (ms) | 0.85 (0.0%) | 1.11 (+0.9%) | 1.74 (-1.1%) | 0.72 (-11.1%) | 1.89 (+6.2%) |
| Restoration during a burst (ms) | 86.1 (-0.7%) | 104 (+0.5%) | 485 (-0.5%) | 126 (+2.4%) | 530 (-0.1%) |
| Burst alone (ms) | 104 (-1.0%) | 123 (+4.6%) | 582 (+2.8%) | 148 (+1.2%) | 631 (-4.1%) |
| Burst with a stalled client (ms) | 107 (+0.9%) | 123 (+0.2%) | 576 (+2.3%) | 154 (-5.2%) | 676 (+1.1%) |
| Create, stop and delete p50 (ms) | 6.73 (**+30.4%**) | 9.49 (**+21.5%**) | 215 (+1.6%) | 12.1 (**+118.6%**) | 21.6 (**+22.9%**) |
| Create, stop and delete p95 (ms) | 7.60 (**+21.6%**) | 21.9 (**+120.3%**) | 234 (+4.8%) | 23.2 (**+216.2%**) | 31.8 (**+54.7%**) |
| Memory after the cycles (MiB) | 43.2 (+7.5%) | 37.5 (+5.3%) | 28.0 (+7.3%) | 28.0 (+7.7%) | 30.5 (**+10.1%**) |
| Stop with 10 sessions (ms) | 104 (0.0%) | 106 (0.0%) | 220 (+0.1%) | 182 (**+14.9%**) | 214 (-7.3%) |

While an agent uses Git in the repository:

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Daemon start-up (ms) | 7.40 (+8.8%) | 10.5 (+5.0%) | 99.4 (-1.4%) | 33.9 (-3.7%) | 38.9 (-3.2%) |
| Idle CPU (%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| Idle memory (MiB) | 15.4 (+8.5%) | 14.4 (**+12.5%**) | 15.8 (+3.3%) | 12.4 (+6.9%) | 9.80 (+6.5%) |
| Memory, 1 session (MiB) | 18.3 (**+11.6%**) | 16.8 (+9.1%) | 21.1 (+5.0%) | 15.5 (**+11.5%**) | 13.2 (+10.0%) |
| Memory, 4 sessions (MiB) | 19.7 (**+10.7%**) | 18.4 (**+10.2%**) | 23.1 (+7.4%) | 17.3 (**+11.6%**) | 15.0 (**+11.9%**) |
| Memory, 10 sessions (MiB) | 22.6 (**+10.8%**) | 21.3 (**+10.4%**) | 26.4 (+6.5%) | 20.3 (+9.7%) | 18.4 (**+10.2%**) |
| CPU, 10 sessions (%) | 0.10 (0.0%) | 0.10 (0.0%) | 0.45 (0.0%) | 0.40 (+100.0%) | 0.50 (+66.7%) |
| Throughput (MiB/s) | 56.2 (+0.2%) | 51.1 (-0.8%) | 10.3 (-1.9%) | 31.4 (-1.9%) | 7.70 (+4.1%) |
| Keystroke echo p50 (ms) | 0.14 (+7.7%) | 0.24 (-4.0%) | 0.49 (-3.9%) | 0.17 (-15.0%) | 0.51 (-8.9%) |
| Keystroke echo p95 (ms) | 0.24 (+4.3%) | 0.33 (0.0%) | 10.2 (+0.6%) | 0.43 (+2.4%) | 0.72 (-20.9%) |
| Keystroke echo p99 (ms) | 0.35 (+9.4%) | 0.49 (+4.3%) | 21.5 (**+34.0%**) | 0.62 (**+10.7%**) | 0.81 (-30.8%) |
| Full snapshot (ms) | 0.64 (+4.9%) | 0.70 (-4.1%) | 1.08 (-4.4%) | 0.45 (-18.2%) | 1.22 (-5.4%) |
| Reconnection (ms) | 0.84 (-3.4%) | 1.08 (-0.9%) | 1.69 (-1.7%) | 0.77 (-13.5%) | 1.98 (**+11.9%**) |
| Restoration during a burst (ms) | 87.9 (+0.8%) | 106 (+1.7%) | 508 (-2.8%) | 127 (-8.3%) | 558 (-3.8%) |
| Burst alone (ms) | 107 (+2.6%) | 121 (-0.4%) | 645 (+6.0%) | 156 (+1.6%) | 674 (+6.3%) |
| Burst with a stalled client (ms) | 105 (-3.6%) | 126 (+4.0%) | 617 (-3.1%) | 154 (-0.8%) | 627 (-4.9%) |
| Create, stop and delete p50 (ms) | 6.76 (**+28.3%**) | 9.43 (**+24.6%**) | 214 (+1.0%) | 15.3 (**+146.5%**) | 23.7 (**+32.0%**) |
| Create, stop and delete p95 (ms) | 8.25 (**+38.7%**) | 11.2 (**+23.2%**) | 232 (+4.0%) | 32.3 (**+234.1%**) | 31.4 (**+37.9%**) |
| Memory after the cycles (MiB) | 46.3 (**+18.1%**) | 38.0 (+4.4%) | 28.7 (+7.5%) | 28.1 (+5.6%) | 30.7 (+3.7%) |
| Stop with 10 sessions (ms) | 104 (0.0%) | 106 (+0.1%) | 219 (**+84.3%**) | 250 (**+19.9%**) | 211 (+3.6%) |

The test for a regression is the one used for v0.3.0 below.

- **Memory.** v0.4.0 uses 0.4 to 1.7 MiB more at idle and 0.04 to 0.16 MiB more per session: 1.0 to 2.4 MiB more with sessions. That is more than 10% on Linux and macOS, where totals are smallest (19.4 → 21.8 MiB with ten sessions on Linux x64, +12.4%, p < 0.01), and 3% to 8% on Windows. After 40 create, stop and delete cycles: +1.1 to +3.0 MiB (+10.1% on macOS Intel, 27.7 → 30.5 MiB), and +7.1 MiB on Linux x64 with Git activity, with a variation of 12%. Not broken down further.
- **Creating, stopping and deleting a session** takes 1.5 to 5.7 ms more at the median on Linux and macOS Intel, with or without Git activity (5.16 → 6.73 ms on Linux x64, +30%, p < 0.01; 7.81 → 9.49 ms on ARM64; 17.6 → 21.6 ms on macOS Intel), and 2.2 to 3.5 ms (+1% to +2%) on Windows, where a cycle takes 212 ms. On macOS Apple silicon it went from 5.5 to 12.1 ms (6.2 to 15.3 ms with Git activity) with a variation of 26% to 34%, which does not meet the test. Every start now reads the next run number and writes the run before the request returns, and every exit writes the end of its run (`supervision/mod.rs`); that cost was not measured on its own.
- **Stopping Agent Bridge with ten sessions on Windows while an agent uses Git**: 119 → 219 ms (p < 0.01). `agent-bridge stop` checks every 100 ms whether the daemon has exited, so these times fall near 119 or 219 ms. Without Git activity both builds took 220 ms in the same run, and v0.3.0 took 215 to 217 ms with Git activity in run 47649370869. v0.4.0 also records the end of every run as it stops, which may move its exit past the first check.
- **Other differences above 10%** did not hold up statistically (variation above 10% or p ≥ 0.09). Slower: keystroke echo p95 or p99 on Linux x64, on Windows with Git activity and on both Macs, reconnection on macOS Intel with Git activity, stop with ten sessions on macOS Apple silicon. Faster: start-up, throughput, keystroke echo, full snapshot and reconnection on macOS Apple silicon, keystroke echo p99 on Windows without Git activity. Processor percentages differ by less than 0.5 points; bursts and restoration stayed within 10% everywhere.

S-11 (100,000 lines alone, then while three clients read Git without pause) ran in the same job, five pairs per target, and three more runs of each build with Git processes counted:

| S-11 | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Git processes per read, v0.3.0 | 2.76 to 2.88 | 2.77 to 2.86 | 2.75 to 2.79 | 2.77 to 2.79 | 2.75 to 2.78 |
| Git processes per read, v0.4.0 | 0.62 to 0.68 | 0.67 to 0.74 | 0.56 to 0.60 | 0.63 to 0.80 | 0.63 to 0.68 |
| Burst with Git reads ÷ burst alone, v0.3.0 | 1.69 (1.46 to 1.79) | 1.34 (1.21 to 1.90) | 8.96 (4.93 to 9.22) | 2.50 (2.20 to 4.47) | 2.10 (1.42 to 2.29) |
| Burst with Git reads ÷ burst alone, v0.4.0 | 1.40 (1.14 to 1.57) | 1.30 (1.22 to 1.85) | 2.56 (2.38 to 3.41) | 2.06 (0.94 to 3.09) | 1.33 (1.20 to 1.70) |
| Longest wait of an interactive Git read, v0.4.0 (ms) | 2 | 3 | 69 | 25 | 18 |

Ratios are medians of the five pairs, with their range. On Windows, the burst alone took 586 ms with v0.3.0 and 651 ms with v0.4.0 (medians).

S-12 (100,000 lines alone, then while three clients read supervision without pause) took 1.00 to 1.25 times as long with the readers on Linux and macOS in the final qualification, and 2.25 times on the hosted Windows runner (856 → 1,928 ms, 3,187 reads). On a Windows 11 machine with 16 logical processors, four alternating rounds took 1.11 times as long with supervision readers and 1.05 times with the same number of reads of `/api/v1/health` and the session list (medians 436, 483 and 456 ms). See [audit L-06](v0.4.0-audit.md#known-limitations).

### v0.3.0 against v0.2.3

`scripts/measure.mjs` measured the published v0.2.3 binary and the v0.3.0 candidate alternately, five times each, on each hosted runner, with the same fixture and a fresh data directory per run; then five more pairs with `--git-load`, where `scripts/git-load.mjs` plays an agent working in the sessions' repository (2,000 files; a file edited and `git status` run every 250 ms, a commit every second) and, for v0.3.0, reads each changed working tree's status as the Git panel does. Runtime qualification run 47623123809 on commit `105313c`; the raw results are in [measurements/v0.3.0-comparison](measurements/v0.3.0-comparison). Each cell gives v0.3.0's median and its difference from v0.2.3; differences in bold are more than 10% worse.

Without Git activity:

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Daemon start-up (ms) | 11.5 (+5.5%) | 11.0 (+6.8%) | 58.0 (+2.3%) | 30.1 (-8.8%) | 47.0 (**+21.1%**) |
| Idle CPU (%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0 (-100.0%) | 0 (0.0%) |
| Idle memory (MiB) | 14.2 (+6.8%) | 13.1 (+7.4%) | 15.3 (+2.7%) | 11.6 (+2.7%) | 9.10 (+1.1%) |
| Memory, 1 session (MiB) | 15.9 (+8.9%) | 14.6 (+9.0%) | 19.2 (+2.7%) | 13.6 (+5.4%) | 11.3 (+6.6%) |
| Memory, 4 sessions (MiB) | 17.0 (+6.9%) | 15.9 (+7.4%) | 20.8 (+3.0%) | 15.0 (+4.9%) | 12.7 (+4.1%) |
| Memory, 10 sessions (MiB) | 19.4 (+5.4%) | 18.6 (+6.3%) | 23.6 (+1.7%) | 17.6 (+3.5%) | 15.5 (+2.6%) |
| CPU, 10 sessions (%) | 0.10 (0.0%) | 0.10 (0.0%) | 0 (0.0%) | 0 (-100.0%) | 0.10 (0.0%) |
| Throughput (MiB/s) | 35.3 (-0.3%) | 50.6 (+2.4%) | 13.2 (+2.3%) | 28.9 (+11.2%) | 8.80 (+14.3%) |
| Keystroke echo p50 (ms) | 0.24 (-4.0%) | 0.27 (-6.9%) | 0.45 (0.0%) | 0.19 (-26.9%) | 0.48 (-25.0%) |
| Keystroke echo p95 (ms) | 0.33 (-25.0%) | 0.38 (-99.1%) | 10.9 (+7.4%) | 0.43 (-17.3%) | 0.79 (-8.1%) |
| Keystroke echo p99 (ms) | 0.57 (-98.6%) | 0.61 (-98.5%) | 20.0 (**+23.8%**) | 0.58 (-26.6%) | 1.03 (+3.0%) |
| Full snapshot (ms) | 0.83 (-11.7%) | 0.82 (-2.4%) | 1.09 (-6.0%) | 0.54 (-11.5%) | 1.22 (**+14.0%**) |
| Reconnection (ms) | 1.09 (-0.9%) | 1.19 (-0.8%) | 1.47 (+3.5%) | 0.77 (-12.5%) | 1.88 (-22.0%) |
| Restoration during a burst (ms) | 137 (+1.7%) | 108 (+3.1%) | 417 (+0.5%) | 189 (**+13.2%**) | 528 (+0.9%) |
| Burst alone (ms) | 170 (-15.5%) | 124 (-21.2%) | 488 (+0.5%) | 190 (-7.7%) | 609 (+3.9%) |
| Burst with a stalled client (ms) | 169 (-19.8%) | 129 (-19.2%) | 473 (-0.6%) | 193 (+8.6%) | 601 (-4.5%) |
| Create, stop and delete p50 (ms) | 9.55 (+2.9%) | 8.12 (-0.9%) | 212 (+0.0%) | 6.29 (-5.6%) | 19.0 (+1.0%) |
| Create, stop and delete p95 (ms) | 11.7 (+7.6%) | 10.4 (+9.8%) | 223 (-0.0%) | 8.66 (-2.1%) | 21.2 (+1.3%) |
| Memory after the cycles (MiB) | 41.7 (+4.0%) | 38.2 (+1.9%) | 25.9 (+1.6%) | 25.6 (+0.8%) | 28.0 (+1.1%) |
| Stop with 10 sessions (ms) | 106 (-0.1%) | 106 (0.0%) | 218 (-0.0%) | 227 (+1.3%) | 156 (+3.6%) |

While an agent uses Git in the repository:

| Metric | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Daemon start-up (ms) | 11.7 (+8.3%) | 10.8 (+2.9%) | 58.3 (-19.7%) | 26.6 (+0.8%) | 37.6 (-17.9%) |
| Idle CPU (%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| Idle memory (MiB) | 14.3 (+7.5%) | 13.1 (+7.4%) | 15.3 (+2.7%) | 11.6 (+2.7%) | 9.20 (+2.2%) |
| Memory, 1 session (MiB) | 16.7 (**+10.6%**) | 15.5 (**+14.0%**) | 20.2 (+5.2%) | 14.0 (+7.7%) | 11.9 (+9.2%) |
| Memory, 4 sessions (MiB) | 18.1 (+9.7%) | 16.8 (**+12.0%**) | 21.5 (+3.9%) | 15.4 (+6.2%) | 13.3 (+6.4%) |
| Memory, 10 sessions (MiB) | 20.6 (+9.0%) | 19.4 (+9.6%) | 24.9 (+6.0%) | 18.2 (+5.8%) | 16.5 (+7.8%) |
| CPU, 10 sessions (%) | 0.20 (0.0%) | 0.10 (0.0%) | 0.61 (0.0%) | 0.20 (0.0%) | 0.40 (+300.0%) |
| Throughput (MiB/s) | 35.0 (+2.6%) | 49.0 (-0.2%) | 12.5 (-2.3%) | 37.3 (+2.5%) | 8.10 (0.0%) |
| Keystroke echo p50 (ms) | 0.24 (-4.0%) | 0.28 (-6.7%) | 0.46 (+2.2%) | 0.16 (-11.1%) | 0.58 (-12.1%) |
| Keystroke echo p95 (ms) | 0.34 (-48.5%) | 0.37 (-99.1%) | 10.2 (+7.9%) | 0.22 (-24.1%) | 0.83 (-19.4%) |
| Keystroke echo p99 (ms) | 0.62 (-98.5%) | 0.59 (-98.6%) | 16.6 (-23.8%) | 0.29 (-29.3%) | 1.15 (-39.5%) |
| Full snapshot (ms) | 1.01 (**+14.8%**) | 0.80 (+6.7%) | 1.08 (+0.9%) | 0.54 (-1.8%) | 1.18 (-19.2%) |
| Reconnection (ms) | 1.06 (-3.6%) | 1.20 (+2.6%) | 1.48 (+0.7%) | 0.71 (-6.6%) | 2.43 (**+13.0%**) |
| Restoration during a burst (ms) | 146 (+6.6%) | 111 (+4.3%) | 442 (+2.7%) | 136 (-4.8%) | 543 (+0.9%) |
| Burst alone (ms) | 170 (-19.4%) | 124 (-23.5%) | 492 (-3.4%) | 158 (-7.1%) | 627 (-0.3%) |
| Burst with a stalled client (ms) | 171 (-19.1%) | 129 (-18.9%) | 493 (-1.2%) | 161 (+0.8%) | 643 (-2.3%) |
| Create, stop and delete p50 (ms) | 9.58 (0.0%) | 9.19 (+8.0%) | 212 (+0.3%) | 5.48 (+0.4%) | 17.4 (-13.7%) |
| Create, stop and delete p95 (ms) | 12.1 (+8.5%) | 10.6 (+6.5%) | 224 (+0.5%) | 6.46 (-5.6%) | 20.5 (-11.4%) |
| Memory after the cycles (MiB) | 42.4 (+4.2%) | 40.2 (+6.1%) | 27.0 (+3.8%) | 26.1 (+2.4%) | 29.3 (+4.3%) |
| Stop with 10 sessions (ms) | 106 (-0.2%) | 107 (-0.3%) | 219 (+0.0%) | 208 (-2.8%) | 125 (-44.0%) |

A difference counts as a regression when it is more than 10% worse, the runs of both builds vary by less than 10%, and an exact two-sided Mann–Whitney test over the two sets of five runs gives p < 0.05. Processor percentages differ by less than 0.5 points, which is below what the measurement resolves.

- **Memory on Linux while an agent uses Git** is the only difference that met the test: with one session, 15.1 → 16.7 MiB on x64 (+10.6%, p < 0.01) and 13.6 → 15.5 MiB on ARM64 (+14.0%, p < 0.01), and 15.0 → 16.8 MiB with four sessions on ARM64 (+12.0%). It is a fixed amount, not growth: the idle daemon already uses 0.9 to 1.0 MiB more than v0.2.3 on Linux with or without Git activity, and once the daemon has run Git and kept a working tree's state the difference is 1.6 to 1.9 MiB, and it stays there with 4 and 10 sessions and after 40 create, stop and delete cycles (1.7 and 2.3 MiB, +4.2% and +6.1%). It only exceeds 10% where the total is smallest. On Windows and macOS the same difference is 0.6 to 1.4 MiB. Q-07 found the daemon at 16.8 to 25.8 MiB with 1,001 branches, 21 working trees and 10 sessions.
- **Other differences above 10%** did not hold up statistically (variation of 13% to 35%, p ≥ 0.22): daemon start-up on macOS Intel, keystroke echo p99 on Windows, full snapshot on Linux x64 and macOS Intel, restoration on macOS Apple silicon, reconnection on macOS Intel. Each of them went the other way in the other half of the measurement or in the previous run (47608674404). Start-up compared locally on Windows, twelve alternating runs each: 83.4 ms for v0.2.3 and 83.6 ms for v0.3.0 when the database exists, 111.5 and 114.9 ms for a first start.
- **Faster**: on Linux the keystroke echo's 99th percentile fell from about 41 ms to 0.6 ms (F-11, `TCP_NODELAY`), and a burst of output took 15% to 24% less time.

The Git qualification's own timings are in [platform-support.md](platform-support.md#git), and S-11 measures a terminal while Git is read without pause ([audit F-10](v0.3.0-audit.md#f-10-git-reads-competing-with-a-terminal-on-windows)).

### v0.2.3 against v0.2.2

`scripts/measure.mjs` measured the published v0.2.2 binary and the v0.2.3 candidate alternately, eight times each, on each hosted runner, with the same fixture and a fresh data directory per run (run 47541879157). The raw results are in [measurements/v0.2.3-comparison](measurements/v0.2.3-comparison/). Medians of the eight v0.2.3 runs, with the change from v0.2.2:

| Metric | Linux x86_64 | Linux ARM64 | Windows x86_64 | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Daemon start-up (ms) | 8.20 (-4.1%) | 10.5 (0%) | 59.7 (-2.6%) | 34.6 (+5.0%) | 27.9 (-2.1%) |
| Idle CPU (%) | 0 (0%) | 0 (0%) | 0 (0%) | 0 (0%) | 0 (0%) |
| Idle memory (MiB) | 13.8 (+1.9%) | 12.4 (+1.6%) | 14.9 (0%) | 11.3 (0%) | 9.00 (+1.1%) |
| Memory, 1 session (MiB) | 15.0 (+1.4%) | 13.4 (0%) | 18.7 (-0.3%) | 13.0 (+0.8%) | 10.6 (+1.0%) |
| Memory, 4 sessions (MiB) | 16.4 (+1.6%) | 14.8 (0%) | 20.3 (+0.5%) | 14.3 (0%) | 12.2 (+0.8%) |
| Memory, 10 sessions (MiB) | 18.9 (+0.5%) | 17.5 (+1.7%) | 23.2 (+0.4%) | 17.0 (0%) | 15.1 (+0.7%) |
| Throughput (MiB/s) | 52.9 (-4.6%) | 51.6 (+1.0%) | 7.60 (+1.3%) | 20.6 (-4.6%) | 10.2 (-1.4%) |
| Keystroke echo p50 (ms) | 0.29 (0%) | 0.29 (0%) | 0.55 (-1.8%) | 0.29 (-10.9%) | 0.41 (0%) |
| Keystroke echo p95 (ms) | 41.3 (-0.1%) | 40.8 (-0.1%) | 10.2 (-25.3%) | 0.60 (-4.7%) | 0.49 (+2.1%) |
| Full snapshot (ms) | 0.69 (+0.7%) | 0.91 (+3.4%) | 0.96 (+12.4%) | 0.83 (+1.8%) | 0.98 (+4.8%) |
| Reconnection (ms) | 0.88 (+1.7%) | 1.23 (-5.0%) | 1.58 (+2.6%) | 1.60 (-5.6%) | 1.47 (+4.6%) |
| Restoration during a burst (ms) | 91.7 (+1.9%) | 99.3 (+0.9%) | 771 (+0.1%) | 240 (+3.3%) | 381 (-1.1%) |
| Burst alone (ms) | 145 (-0.6%) | 150 (+0.7%) | 839 (+0.3%) | 274 (+0.8%) | 490 (+6.2%) |
| Burst with a stalled client (ms) | 146 (+0.1%) | 153 (-0.4%) | 844 (+1.1%) | 271 (+2.1%) | 466 (-4.5%) |

A difference counts as a regression when it is above 10%, the runs of both builds vary by less than 10%, and an exact two-sided Mann–Whitney test over the two sets of runs gives p < 0.05. Only one difference met that test:

- **Full snapshot on Windows**: 0.85 → 0.96 ms (+12.4%, p = 0.001) against the published v0.2.2 binary. The code is not the cause. Built the same way in the same job, the v0.2.2 and v0.2.3 sources took 0.925 and 0.94 ms (+1.6%, p = 0.67, ten runs each, run 47545399359). The published binary was the fastest of the three. Release binaries come from the release workflow, which builds v0.2.3 the same way. After the release, the published v0.2.3 and v0.2.2 binaries took 1.165 and 1.17 ms in twelve alternating rounds on `windows-latest` (−0.4%, p = 0.83, runs varying by 4–5%; run 47570947613): the release binary is not slower.

Other differences above 10% did not hold up statistically: keystroke echo p95 on Windows (−25%) and p50 on macOS Apple silicon (−11%), and the time to stop ten sessions on macOS. That time varied from 111 to 250 ms with both builds (p ≥ 0.38), and the stop path did not change. v0.2.3 does not claim a performance gain.

## Platform coverage

| Target | Build and smoke test | Rust tests | Git tests and Q-01 to Q-08 | Runtime scenarios | Browser end-to-end | Reload repetitions | Performance | Installers |
|---|---|---|---|---|---|---|---|---|
| Linux x86_64 | Yes | Yes | Yes | Yes | Chromium, Firefox | Chromium, Firefox | Yes | Yes |
| Linux ARM64 | Yes | Git and PTY crates, daemon working tree and supervision tests (resource sampling included) | Yes | Yes | — | — | Yes | Yes |
| macOS Apple silicon | Yes | Yes | Yes, also with Apple's Git | Yes | Chromium, Firefox | Chromium, Firefox | Yes | Yes |
| macOS Intel | Yes | Git and PTY crates, daemon working tree and supervision tests (resource sampling included) | Yes, also with Apple's Git | Yes | — | — | Yes | Yes |
| Windows x86_64 | Yes | Yes | Yes | Yes | Chromium, Firefox | Chromium, Firefox, and Chromium under load | Yes | Yes |

Every cell marked yes runs natively on that target. All runs are on GitHub's hosted runners: four processors (three to five on Apple silicon), no GPU, shared hardware. Terminal fidelity recordings are checked on Linux only. Linux ARM64 and macOS Intel are qualified for the release binary, Git, supervision and resource sampling (the daemon's supervision tests, since v0.4.0), the PTY crate, the runtime scenarios, performance and installation, and since v0.5.0 the integration API through S-13 and `integration-measure.mjs`; the rest of the Rust test suite (the integration and SDK tests included) and the browser are not run there.

## Platform differences

- **Windows.** ConPTY re-renders output instead of passing the program's bytes through, so the stream differs from Unix for the same output. Its throughput falls sharply when the processor is saturated (30,000 lines: about 270 ms idle, 16.7 s with one busy loop per core). Resizing while a program prints at full speed can lose a few lines from the scrollback (audit F-09). The daemon holds more handles than on Unix after its first sessions; the count stays flat afterwards.
- **macOS.** During the fastest bursts the qualification client received one to three resync snapshots per 100,000 lines, where it received none on Linux; the final screens and histories matched.
- **Linux.** No platform-specific difference was found.

## Limitations

- Real agents are not part of this workflow; paid model calls are not repeated to test a terminal. For v0.3.0 and v0.4.0 they were run separately on Windows: in working trees ([v0.3.0 results](measurements/real-agents-v0.3.0-windows-x64.json)), then under supervision ([v0.4.0 results](measurements/real-agents-v0.4.0-windows-x64.json)). For v0.5.0, the adapters were tried with the real agents on Windows: see the [agent integrations table](agent-integrations.md).
- On the hosted Windows runner, S-11's burst takes 2.4 to 3.1 times as long with Git reads in v0.5.0 (v0.4.0: 2.2 to 2.7 times in the same run), and 0.91 to 1.94 times on the other targets; S-12's takes 2.34 times as long while three clients read supervision without pause (run 47801011718). See [audit L-06](v0.4.0-audit.md#known-limitations).
- Hosted runners have no GPU. The WebGL renderer is exercised by Firefox on macOS, not on Windows.
- An intermittent fault rarer than the number of repetitions can still exist.
- After the heavy scenarios, the daemon's resident memory does not return to its starting level. On Linux it rose in steps of about 1.5 MiB during session cycles, then levelled off: 67.7 MiB on x86_64 and 63.2 MiB on ARM64 over the last 14 of 40 rounds, with the handle count flat (run 47547698957). It fell during the cycles on Windows and macOS Apple silicon. The cause of the steps was not determined.
- Measurements on shared runners vary from run to run; a difference above 10% is a signal to investigate, not proof of a regression.
- On the hosted Windows runner the S-14 test process stops for one to three seconds at times, for a reason not established (L-17 in the [v0.5.1 audit](v0.5.1-audit.md#known-limitations)); a latency timed across such a stop includes it. The test records its stops, the longest and each over a second.
