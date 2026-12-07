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
```

Options of `runtime-qualification.mjs`: `--scenarios`, `--loads` (lines per burst), `--kinds` (`ascii`, `unicode`, `ansi`, `long`, `cursor`, `nonewline`, `alt`), `--cycles` (rounds of the session cycle check, 0 to skip), `--record` (keep every received byte to trace history gaps), `--memory-bound-mb` (default 128) and `--out` (JSON results). It prints one `PASS` or `FAIL` line per scenario with its metrics, and the problems found under a failure.

The **Runtime qualification** workflow (`.github/workflows/qualification.yml`, started by hand) runs all of it on the hosted runners: the activity tests 1,000 times per configuration on Linux and 300 times on Windows and macOS; the scenarios on all five targets, then one million lines, then S-08 twenty times; the browser reload scenarios 30 times and the whole end-to-end suite twice per browser on Windows, Linux and macOS, plus Windows Chromium with half the processors busy; the installer test stub on both macOS runners; the Git crate tests, the daemon's working tree and supervision tests, the PTY crate and `scripts/git-qualification.mjs` on all five targets, and the Git qualification again on macOS with the system Git; interleaved measurements of the published previous release (v0.4.0 since v0.5.0) and the candidate on all five targets, once as before, once while `scripts/git-load.mjs` uses Git in the sessions' repository (`measure.mjs --git-load`), and S-11 for each build, with Git processes counted in three more runs; and, in a job of its own (`integrations`), `scripts/integration-measure.mjs` for both builds, interleaved, on all five targets.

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
| S-13 | The integration API under load (EXT-34): the heaviest burst once alone, then again while three programs read through an integration token what an integration reads (sessions, events, notifications, metrics, the Git status of the working tree), waiting as long as `Retry-After` says when refused, three subscriptions follow the event stream, a fourth stops reading once open, and an agent in another session reports through its adapter at about 15 events a second; a third time with 20 lines typed during it under the same load | At least one integration read finished during the burst; every subscription said it was ready, got events in order and saw what the adapter reported; the burst under load took at most twice as long as alone, plus 3 s; the agent reads each typed line once, in order; every subscription, the stalled one included, ended within 45 s once its client had gone. The times are reported (`integrationReads`, `integrationReadP95Ms`, `integrationRefused`, `streamEvents`, `streamAdapterEvents`, `withoutIntegrationsMs`, `subscriptionsEndedMs`) |

The common checks after every burst, made once the terminal has printed nothing for 1 s (within 15 s), because ConPTY can still be repainting after a final resize:

- the daemon's history, read through the export, holds the lines in order, each with its expected text, ending with the last one; it may start later than line 1 only if the export says older lines were dropped;
- every client received contiguous output frames and ends on the daemon's screen;
- a client attached afterwards ends on the same screen; if it does not, the check reports whether the terminal printed meanwhile and whether the daemon's screen then matches it;
- the daemon's peak RSS stays under the bound.

A resource check follows the scenarios: no agent process is left, deleted sessions are gone, and after repeated rounds of eight sessions started, watched by two clients, stopped and deleted, the daemon's handle count stays flat after the first round. Samples are taken 12 s after the last session ends, once idle runtime threads have exited. Since v0.4.0, the starting count is taken after one session has been started, watched, read through supervision and Git, and deleted: the first session makes Windows load what the process then keeps (the pseudo-console, sockets, job objects), which runs without session cycles used to count as growth: in the S-11 runs of the performance comparison on Windows (run 47649370869), 35 to 38 handles with v0.3.0 and 38 to 42 with the v0.4.0 candidate, above the allowance of 32 for both, while ten rounds of session cycles stayed flat. The run also reports the cold count.

**History gaps.** On Windows, ConPTY renders the program's output in its own buffer and repaints its screen after a resize, which can draw over a few lines it had already sent (audit F-09). With `--record`, a gap in the daemon's history passes only when every missing line is in the stream the client received and an independent emulator fed the same stream lacks it too; any other gap fails. S-08 always records.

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
- `transport`: attached and controlling clients, frames and bytes sent, time spent sending, resyncs.

In the web interface, `window.agentBridgeTerminals()` returns each mounted terminal's phase, renderer and connection counters (connections, frames, bytes, snapshots, skipped output, resync requests, backlog). Debug log lines for attaching, detaching, visibility and the unread flag are turned on with `AGENT_BRIDGE_LOG=info,bridge_core=debug,bridge_daemon=debug`.

None of these carries terminal content, input, environment values, tokens or paths, and nothing is sent outside the machine. When a qualification scenario fails, the script prints the client's and the daemon's counters with the problems.

## Rendering in the browser

Terminals render with xterm.js's WebGL renderer when the browser has hardware acceleration. When WebGL runs on the processor (SwiftShader, llvmpipe, softpipe or Microsoft Basic Render Driver), they use the DOM renderer, which costs far less processor time there (audit F-02). `window.agentBridgeTerminals()` reports which one each terminal uses.

## Performance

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
