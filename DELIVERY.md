# Agent Bridge v0.4.0 — Delivery report

Release: **Agent Bridge v0.4.0 — Agent Supervision**. Agent Bridge now shows what every session is doing as far as it can observe it: whether its process runs, when its terminal last printed, how much processor time and memory its processes use, how each of its runs ended, and what happened in its working tree. A timeline records it with or without a window open, and notifications say when an agent exits with an error or prints in a session nobody is watching. Supervision only observes: it never stops, restarts, answers or types into an agent, and it never reads what agents print. Before adding it, Git reads were made shared, so that supervising more working trees does not multiply Git processes. The database moves from schema 3 to schema 4 at the first start, after a backup; the installers still only replace the binary.

## Executive summary

Delivered in v0.4.0:

- **Shared Git reads.** Identical concurrent reads share one Git process, results are reused for a second (thirty for a history page) and made stale by any change the repository monitor sees, and Git processes are admitted by class so background work never takes the place of a read you asked for. Git processes per read in S-11 on Windows: 2.75 to 2.79 with v0.3.0, 0.56 to 0.60 with v0.4.0.
- **Supervision view** (`Ctrl+Alt+O`): every session with its process state, terminal activity, CPU, memory, run and branch, sorted and filtered; details with CPU and memory over five minutes or an hour, and the runs; **Open terminal** shows the existing terminal.
- **Runs**: one record per start, with why it ended (stopped by you, restarted, Agent Bridge shut down, exited by itself, failed to start, or interrupted with no exit code made up).
- **Resource monitoring** from the operating system's accounting: job objects on Windows, the process session on Linux, the process group and descendants on macOS; process ids matched with their start time; unmeasured figures never shown as zero.
- **Activity**: a timeline of 21 kinds of typed events, kept across restarts, filtered, paged, exported as JSON or formula-safe CSV, and read again without duplicates after a reconnection.
- **Notifications**: a center, toasts, and desktop notifications from one tab when allowed; seven default rules and rules of your own, which only create notifications; one notification per event, whatever the number of windows.
- **Settings → Supervision**, palette commands for every action, REST routes and event stream messages, additive to the v0.3 API.

Qualification: 276 Rust tests on Windows (268 on Linux, 266 on macOS), 162 web unit tests, and 48 end-to-end tests in Chromium and Firefox on Windows, Linux and macOS, including the 26 steps of the supervision scenario with an accessibility audit of every supervision view. Each of SUP-01 to SUP-28 has an automated test; the daemon's supervision tests, resource sampling included, run on the five targets. The runtime scenarios S-01 to S-12 (S-12: terminals while supervision is read without pause), the Git qualification Q-01 to Q-08 and a performance comparison with v0.3.0 ran on the five targets; the installers update from v0.3.0 and v0.2.3 on the five targets. Codex, Claude Code and OpenCode were supervised on Windows.

The qualification found and fixed, before release: eight defects of the product (F-02 to F-09; F-03, F-05 and F-09 already existed in v0.3.0, and F-08, a storage transaction failing with `database is locked`, was made reachable by the supervision journal), an order of arrival that could keep a tab from announcing a notification (F-12), and seven defects of the tests (F-10, F-11, F-13 to F-17), among them a comparison step that ignored failed v0.3.0 runs. F-01, the v0.3.0 Git limitation, was addressed first. Details are in the [audit](docs/v0.4.0-audit.md#summary-of-findings).

**Verdict: GO WITH DOCUMENTED LIMITATIONS.** All 48 acceptance criteria pass, the 46 critical ones included, and v0.4.0 is published with verified provenance.

## Baseline

| Item | Value |
|---|---|
| Starting commit | `main` at `7cd36f1`, one documentation commit after `v0.3.0` (the v0.3.0 delivery report); work branch `agent-supervision` from it |
| v0.3.0 | annotated tag object `d7b81b7` of commit `273b5aa`, published on 2026-12-06 with five archives and `SHA256SUMS` |
| Reference results | Read back from GitHub, not run again: Release [47635676398](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47635676398) on `v0.3.0`, 19 / 19 jobs; CI [47635662531](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47635662531) on `main`, 20 / 20; Runtime qualification [47623123809](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623123809), 32 / 32 |
| Repository state | clean; branches `main`, `git-integration`, `v0.2.2` and `release-v0.2.0` on GitHub, tags `v0.1.0` to `v0.3.0` |
| Test counts at v0.3.0 | Rust 225 (Windows), web unit 115, end-to-end 45 × 2 browsers |
| Limitations inherited from v0.3.0 | L-01 to L-10 of the [v0.3.0 audit](docs/v0.3.0-audit.md#known-limitations), among them the Windows slowdown under continuous Git reads (L-10) and a branch left behind on Windows by a creation in a folder that cannot be written to (L-08) |

## Git optimization

**Cause of redundant reads.** In v0.3.0 every request ran its own Git processes. Three clients showing the same working tree asked for the same status three times, each status followed by its line counts, and the panel's periodic refresh, the window coming back to the foreground and the activity of sessions added more. Nothing shared a result that was being computed or had just been computed.

**Single-flight.** `crates/bridge-daemon/src/repos/reads.rs` keys each read by what it reads (status of a working tree, diff of a path, history page, branches, commit, comparison) and its freshness. A request for a key being computed waits for that computation; the result is kept for a second (thirty for a history page) and reused; `?refresh=true` asks for a result computed after the request arrived. Any change the repository monitor sees bumps the epoch of the repository or working tree, so older results are never served again. At most 256 results and 32 MiB are kept, and results unused for five minutes are dropped. Failures are not cached.

**Scheduling.** `crates/bridge-git/src/exec.rs` admits Git processes by class: at most 8 at a time, of which at most 6 reads and at most 3 background reads (the panel's periodic refresh, activity refreshes and supervision). An operation or a read you asked for never waits behind background work for a slot. Checks made before a change (the removal check, the branch switch) never use a shared result (SUP-20).

**Measurements.** `GET /api/v1/git/activity` reports the counters; S-11 records them and counts Git processes independently.

| | v0.3.0 | v0.4.0 |
|---|---|---|
| Twelve identical concurrent status reads (SUP-19) | twelve statuses | one status: 3 Git processes (status and two line counts) |
| S-11, Git processes per read, hosted Windows runner | 2.75 to 2.79 | 0.56 to 0.60 |
| S-11, burst with Git reads ÷ burst alone, Windows (median, five pairs) | 8.96 (4.93 to 9.22) | 2.56 (2.38 to 3.41) |
| S-11, same ratio on the other targets | 1.34 to 2.50 | 1.30 to 2.06 |

**Remaining limits.** On the hosted Windows runner the burst still takes 2.4 to 3.4 times as long while three clients read Git without pause (L-06): reads that differ cannot be shared, and the work Windows does for every new process shares the runner's four processors with the terminal ([v0.3.0 audit F-10](docs/v0.3.0-audit.md#f-10-git-reads-competing-with-a-terminal-on-windows)). Reads now take at most six of the eight Git places, so 21 statuses read at once took longer than in v0.3.0's reference run (Q-07). Q-05's status was slower on Linux x64 and macOS Apple silicon in both v0.4.0 runs than in two v0.3.0 runs, with the status code unchanged; interleaved on Windows locally the two versions took the same time (249.3 and 249.8 ms), and no interleaved comparison was made on Linux or macOS ([audit](docs/v0.4.0-audit.md#performance)).

## Architecture

- **Supervision model.** Three states kept apart: process state (from the process), terminal activity (from the monotonic time of the last output) and agent state (from the agent, unknown today). Runs are keyed by session and runtime instance, so the exit of a restarted run closes that run and not the next.
- **Collectors.** In the daemon (`crates/bridge-daemon/src/supervision/`): runtime hooks for starts, stops and exits; an activity task every two seconds; one resource sampler for all sessions; the repository monitor's events for Git, read at background priority through the shared reads.
- **Events.** A bounded queue (4,096) to one writer task that stores batches of up to 256 in one transaction, evaluates the rules and announces events and notifications on the event stream.
- **Executions.** `session_executions`, created at launch and finished at exit; reconciled at start: a run still marked running after a crash becomes interrupted, with no exit code.
- **Notifications.** Created only by the daemon after the event is stored, keyed by the event, refused twice by the database.
- **Persistence.** Schema 4 adds `session_executions`, `supervision_events`, `notifications` and `notification_rules`, without foreign keys to sessions, projects or working trees, so history keeps its references. Every storage transaction begins immediate (F-08).

## Resource monitoring

| | |
|---|---|
| Methods | Windows: the session's job object (accounting of every process that ever belonged to it, working set of those still in it). Linux: `/proc` in one pass, processes of the session (`setsid`) or descended from its first process. macOS: `proc_listallpids` and `proc_pidinfo`, process group and descendants; Mach times converted with the system timebase. |
| Units | CPU in percent of one logical processor; memory as the sum of resident memory (working set on Windows); process count. |
| Attribution | Processes identified by id and start time; a reused id adds nothing (SUP-09); a process seen for the first time adds nothing until its next sample. |
| Sampling | One task; every 2 s while someone looks at resource figures (15 s after the last request), every 10 s otherwise; histories of 150 samples and one hour at 10 s per point, in memory, dropped when the run ends. |
| Readings | measured, warming, partial, unavailable, disabled; never zero for a missing figure (SUP-10). |
| Per-OS limits | A process that breaks away from the job (Windows) or leaves the session or process group and is re-parented (Linux, macOS) is not counted; shared memory is counted in each process. |
| Qualification | SUP-07 and SUP-08 (a busy process with a busy child and grandchild, and a known allocation) on the five targets: CI on Windows, Linux x64 and macOS Apple silicon, the qualification's Git job on all five (runtime qualification run [47683820282](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47683820282)). |

## Event system

- **Catalog.** 21 kinds in five categories: process (started, stopping, exited, failed, interrupted, restarted), terminal (unread, idle, resumed), resources (CPU and memory exceeded and recovered), Git (status, head and branch changed, working tree created, removed, missing, operation failed), supervision (events dropped). See [docs/supervision-events.md](docs/supervision-events.md#catalog).
- **Guarantees.** A total order by sequence; one writer; summaries built from allowed metadata only; Git events name the working tree, never a session.
- **Retention.** Every five minutes and at start: older than the setting (7, 14, 30 or 90 days), then beyond 50,000 events, 5,000 notifications and 10,000 finished runs; batches of 2,000 rows; running runs are never removed (SUP-17).
- **Reconnection.** A window asks for everything after the newest sequence it shows and merges by sequence (SUP-14); the timeline is read in full when the view first opens (F-06).
- **Overload.** Activity, resource and Git status events are dropped when the queue is full and counted; one `events_dropped` reports how many; lifecycle events wait up to five seconds without blocking their producer (SUP-22).

## Notifications

- **Channels.** Notification center (bell with the unread count), toasts in a window in view, desktop notifications from the browser when allowed and no window is in view, shown by one tab holding a Web Lock.
- **Rules.** Ten triggers, a scope (everywhere, project, working tree, profile, session), center and desktop switches, a cooldown of 0 to 24 hours; seven built-in rules, four on by default; at most 64 rules. Rules only create notifications (AC-23).
- **Deduplication.** One notification per event, from the first matching rule, keyed by the event and refused twice by the database (SUP-15); a tab announces a notification once (F-12).
- **Permissions.** Unsupported, not asked, refused or allowed, each stated in the center; the center works in every state (SUP-16).
- **Browser limits.** A page must be open; Firefox's permission prompt is not automated by the tests.

## Migration

| | |
|---|---|
| Old schema | 3 (v0.3.0) |
| New schema | 4 |
| Backup | `agent-bridge.db.schema-3.<time>.backup` with `VACUUM INTO` before any change; no backup, no upgrade |
| Results | SUP-24 upgrades a database written by the published v0.3.0 binary: backup identical to the original, every row of every v0.3.0 table unchanged. The installer tests install v0.3.0 and v0.2.3, create data, update to the candidate, and check the data, the backup and the first start on the five targets (CI run [47692528457](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47692528457) and Release run [47695179471](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47695179471)). |
| Data kept | projects, repositories, working trees, Git operations, profiles and their environment, sessions and saved screens, workspace, layouts, preferences, browser sign-ins |
| Downgrade | v0.3.0 refuses schema 4 without changing it; going back means restoring the backup, which loses what was changed after the upgrade ([docs/migration-v0.4.0.md](docs/migration-v0.4.0.md#going-back-to-v030)) |

## Frontend

- **Features.** View switch (Terminals, Supervision, Activity) with terminals kept connected; the supervision table and details; the timeline with filters, older pages and export; the notification center and toasts; Settings → Supervision with the rule editor; palette commands.
- **Screenshots.** Taken from the real interface with `scripts/screenshots.mjs` on demonstration repositories: [supervision](docs/images/supervision.png), [activity](docs/images/activity.png), [notifications](docs/images/notifications.png), [rules](docs/images/notification-rules.png), [terminal opened from supervision](docs/images/supervision-open-terminal.png).
- **Tests.** 162 web unit tests; the 26-step supervision scenario and the desktop notification test in Chromium and Firefox on Windows, Linux and macOS.
- **Accessibility.** axe (WCAG 2.1 A and AA) on the Supervision view with a session's details open, the Activity view, the notification center (also without the Notification API) and Settings → Supervision with the rule editor, as on the Git panel since v0.3.0; rows reachable with the arrows and `Enter`; faint text raised to 4.5:1 (F-05).

## Agent integrations

| Agent | Official structured source | Used | Why not |
|---|---|---|---|
| Claude Code | hooks in `settings.json` | no | needs a change to the user's or project's settings; hook input can carry message text |
| Codex CLI | `notify` in `~/.codex/config.toml` | no | needs a change to the user's configuration; the payload carries the input and the last assistant message; turn completion only |
| OpenCode | local server event stream, plugins | no | needs the agent to run as a server or a plugin to be installed; plugin API changing |
| Gemini CLI | hooks in `settings.json` | no | needs a change to the user's settings; not installed on the test machines |

Exposed states: process state and terminal activity for every profile; `agent_state: "unknown"` for every session. Nothing is inferred from terminal content (AC-37).

## Supervision qualification

Every scenario has an automated test, listed in [docs/testing.md](docs/testing.md#supervision). CI ran the Rust tests on Windows, Linux x64 and macOS Apple silicon and the end-to-end tests there in Chromium and Firefox; the qualification's Git job ran the daemon's supervision tests natively on the five targets (runtime qualification run [47683820282](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47683820282)).

| Scenario | What is checked | Test | Ran on | Status |
|---|---|---|---|---|
| SUP-01, SUP-03 | Create, start, stop and restart: one run per start, `user_stop` and `restart` recorded whatever code the process returns, no crash reported for a stop you asked for. | `tests/daemon/supervision.rs` `sup01_sup03_…`; end-to-end steps 12 and 21–22 | CI Rust, 3 systems; qualification, 5 targets; CI end-to-end | PASS |
| SUP-02 | An unexpected exit keeps its code, is a warning, and creates exactly one notification. | `sup02_…`; end-to-end steps 13–14 | CI Rust, 3 systems; qualification, 5 targets; CI end-to-end | PASS |
| SUP-04, SUP-05 | Last output and input times, the transitions from output to quiet to no output; a silent live process is *No output*, still running, never exited or blocked. | `sup04_sup05_…`; `supervision/activity.rs` | CI Rust, 3 systems; qualification, 5 targets | PASS |
| SUP-06 | Output in a hidden session is unread in the session, the overview and one notification, and all three clear when it is viewed. | `sup06_…`; end-to-end steps 7–8 | CI Rust, 3 systems; qualification, 5 targets; CI end-to-end | PASS |
| SUP-07, SUP-08 | A fixture keeping one processor busy with a child and a grandchild doing the same, and one holding a known amount of memory: CPU, memory and process counts on each system. | `sup07_sup08_…` | CI Rust, 3 systems; qualification, 5 targets | PASS |
| SUP-09 | A process id reused by another process never adds that process's time. | `supervision/resources.rs` `a_reused_process_id_does_not_count_another_process_time` | CI Rust, 3 systems; qualification, 5 targets | PASS |
| SUP-10 | Measurement off, or a session that ended: no figures, never zeros. | `sup10_…` | CI Rust, 3 systems; qualification, 5 targets | PASS |
| SUP-11 | A threshold is crossed once after holding for its duration, recovers once below 90%, and respects the cooldown. | `sup11_…`; `resources.rs`; end-to-end steps 10–11 | CI Rust, 3 systems; qualification, 5 targets; CI end-to-end | PASS |
| SUP-12, SUP-23 | Events and runs survive a daemon restart; a run whose end was not observed (daemon killed) is *interrupted* with no exit code. | `sup12_sup23_…`; end-to-end steps 25–26 | CI Rust, 3 systems; qualification, 5 targets; CI end-to-end | PASS |
| SUP-13, SUP-14, SUP-15 | Events are collected with no client; several clients reconnecting read what they missed with no duplicate; one notification per event whatever the number of clients. | `sup13_sup14_sup15_…`; `stores/supervision.test.ts`; end-to-end steps 15–18 | CI Rust, 3 systems; qualification, 5 targets; CI end-to-end | PASS |
| SUP-16 | Desktop notifications unavailable, allowed and refused: the center keeps working and says which applies; allowed, one desktop notification appears while the page is out of view. | `e2e/supervision.spec.ts` (Chromium for permissions, Chromium and Firefox without the API); `features/supervision/desktop.test.ts` | CI end-to-end, 3 systems (permissions in Chromium) | PASS |
| SUP-17 | Retention removes what is older than the setting and beyond the limits, in batches, and keeps running runs and recent records. | `tests/storage.rs` `sup17_…` | CI Rust, 3 systems | PASS |
| SUP-18 | A change in a working tree shared by two sessions is an event of the working tree, with no session. | `sup18_…`; end-to-end step 9 | CI Rust, 3 systems; qualification, 5 targets; CI end-to-end | PASS |
| SUP-19 | Twelve identical concurrent status reads start Git once (three processes: status and two line counts). | `tests/daemon/worktrees.rs` `sup19_…` | CI Rust, 3 systems; qualification Git job, 5 targets | PASS |
| SUP-20 | Cached reads never stand in for the checks made before removing or switching. | `worktrees.rs` `sup20_…` | CI Rust, 3 systems; qualification Git job, 5 targets | PASS |
| SUP-21 | Terminal fidelity, throughput and typed input while supervision is read without pause. | S-12 in the [runtime qualification](docs/runtime-qualification.md), on the five targets | qualification, S-12 on the 5 targets | PASS |
| SUP-22 | A full journal drops activity events, counts them, and still keeps an exit. | `supervision/mod.rs` `sup22_…` | CI Rust, 3 systems; qualification, 5 targets | PASS |
| SUP-24 | A database written by the published v0.3.0 is upgraded with every row kept and a backup identical to the original. | `tests/storage.rs` `sup24_…`; the installer tests | CI Rust, 3 systems; installer tests, 5 targets | PASS |
| SUP-25 | A synthetic secret given to an agent (environment, command line, output) appears in no event, notification, overview, run, export or log. | `sup25_…`; end-to-end steps 7 and 23–24 (a secret typed into a shell and printed, absent from both exports) | CI Rust, 3 systems; qualification, 5 targets; CI end-to-end | PASS |
| SUP-26 | Supervision, event, notification and rule routes refuse requests without a token or from another origin. | `sup26_…` | CI Rust, 3 systems; qualification, 5 targets | PASS |
| SUP-27 | Moving the computer's clock neither creates nor stretches a silence, so no extra event or notification. | `supervision/activity.rs` `a_clock_change_does_not_create_or_stretch_a_silence` | CI Rust, 3 systems; qualification, 5 targets | PASS |
| SUP-28 | A deleted session and a removed working tree keep their names and ids in events and runs, and their runs can still be read. | `sup28_history_keeps_its_references_after_a_session_is_deleted`; `worktrees.rs` `sup28_history_keeps_its_references_after_a_working_tree_is_removed` | CI Rust, 3 systems; qualification, 5 targets | PASS |

## Git qualification

`scripts/git-qualification.mjs` ran natively on the five targets with the Git each runner provides, and again on both Macs with Apple's Git, in runtime qualification run [47683820282](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47683820282) on `2cdc00e` ([results](docs/measurements/v0.4.0-git)). The Git crate tests and the daemon's working tree tests (G-01 to G-22, SUP-19, SUP-20) ran in the same job on the five targets, and in CI on Windows, Linux x64 and macOS Apple silicon.

| | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Git | 2.56.1 | 2.56.1 | 2.56.1 (Git for Windows) | 2.56.1, and Apple's 2.50.1 | 2.55.0, and Apple's 2.39.5 |
| Q-01 to Q-05, Q-07 | PASS | PASS | PASS | PASS with both | PASS with both |
| Q-06, a folder that cannot be written to | PASS | PASS | SKIP: the runner's account can create folders where Everyone is denied (F-13); refused before Git runs on Windows 11 with an ordinary account | PASS with both | PASS with both |
| Q-08, SHA-256, cone sparse checkout, `extensions.worktreeConfig`, partial clone, Git LFS | PASS (LFS 3.8.1) | PASS (LFS 3.8.1) | PASS (LFS 3.8.1) | PASS with both (LFS 3.8.1) | PASS with both (LFS 3.7.1) |

Q-08 is new in v0.4.0. Timings on a repository of 50,000 files and 10,000 commits (Q-05) and with 1,001 branches, 21 working trees and 10 sessions (Q-07) are in [docs/platform-support.md](docs/platform-support.md#git).

## Runtime qualification

Runtime qualification run [47683820282](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47683820282) on `2cdc00e`: 32 of 32 jobs. The commits after it only add documentation and measurements.

| | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Scenarios S-01 to S-12 at 1,000, 10,000 and 100,000 lines | 36 / 36 | 36 / 36 | 36 / 36 | 36 / 36 | 36 / 36 |
| One million lines | 5 / 5 | 5 / 5 | 5 / 5 | 5 / 5 | 5 / 5 |
| S-08 (resize during a burst) twenty times | 20 / 20 | 20 / 20 | 20 / 20 | 20 / 20 | 20 / 20 |
| Resource check: no agent left, handle count flat after the first round | PASS | PASS | PASS | PASS | PASS |
| Activity announcements | 1,000 × 3 loads, 0 failures | — | 300 × 2 loads, 0 failures | 300 × 2 loads, 0 failures | — |
| Reload under heavy output (30 restorations, end-to-end suite twice) | Chromium, Firefox | — | Chromium, Firefox, Chromium with half the processors busy | Chromium, Firefox | — |
| Installer interruption stub | — | — | — | 2,000 trials, 0 missed; 20 / 20 interruptions | 2,000 trials, 0 missed; 20 / 20 interruptions |

S-11 with three clients reading Git: 0.56 to 0.80 Git processes per read with v0.4.0 (2.75 to 2.88 with v0.3.0); the burst took 1.30 to 2.56 times as long as alone at the median, 2.56 on Windows. S-12 with three clients reading supervision without pause: 1.00 to 1.25 times as long on Linux and macOS, 2.25 times on the hosted Windows runner (1.11 on a Windows 11 machine with 16 logical processors, 1.05 with as many reads of the health route and the session list); every line in order and typed input in order on every target. Details in [docs/runtime-qualification.md](docs/runtime-qualification.md#v040-against-v030).

## Real agents

Codex, Claude Code and OpenCode ran on Windows 11 with the v0.4.0 release candidate built by CI (`c7471e8`) and Git 2.55, each in its own working tree and with a configuration folder of its own, so no model was called (`node scripts/real-agents.mjs --worktrees --isolated --supervision`, [results](docs/measurements/real-agents-v0.4.0-windows-x64.json)).

| Agent | Supervision while running | CPU, memory, processes | Run after stop | Events | First output | Rebuilt after resizes | Stop | Left over |
|---|---|---|---|---|---|---|---|---|
| Codex | running, output now, agent state unknown | 43.9%, 61.5 MiB, 1 | 1 run, `user_stop` (exit code 0xC000013A) | started, stop requested, exited | 54 ms | same on screen (91 cells encode a colour differently, as in v0.3.0) | 49 ms | 0 |
| Claude Code | running, output now, agent state unknown | 0%, 184.5 MiB, 1 | 1 run, `user_stop` (exit code 129) | started, stop requested, exited | 109 ms | same on screen (186 and 227 blank cells, as in v0.3.0) | 186 ms | 0 |
| OpenCode | running, output now, agent state unknown | 111.2%, 664.6 MiB, 2 | 1 run, `user_stop` (exit code 1) | started, stop requested, exited | 34 ms | identical | 3,018 ms | 0 |
| Gemini CLI | not installed | | | | | | | |

Each ran in its working tree, whose removal was refused while it ran and succeeded after; the project folder was unchanged. No agent was run on Linux or macOS, and none was signed in and working (L-07).

## Performance

**Conditions.** `scripts/measure.mjs` measured the published v0.3.0 binary and the v0.4.0 candidate alternately, five pairs per target, with the same fixture and a fresh data directory per run, once without and once with an agent using Git in the sessions' repository (`--git-load`: a file edited and `git status` run every 250 ms, a commit every second, and each changed working tree's status read as the Git panel does). Runtime qualification run [47683820282](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47683820282) on `2cdc00e`, on GitHub's hosted runners (four processors, three to five on Apple silicon, no GPU). Resource sampling was on, as by default. Values are medians of five runs.

Every metric on Windows without Git activity, then every difference on the other targets and workloads that met the regression test:

| Metric | v0.3.0 | v0.4.0 | Difference | Qualification |
|---|---|---|---|---|
| Windows: Daemon start-up (ms) | 61.4 | 65.1 | +6.0% | within 10% |
| Windows: Idle CPU (%) | 0 | 0 | 0.0% | unchanged |
| Windows: Idle memory (MiB) | 15.3 | 15.7 | +2.6% | within 10% |
| Windows: Memory, 1 session (MiB) | 19.3 | 20.6 | +6.7% | within 10% |
| Windows: Memory, 4 sessions (MiB) | 20.8 | 22.1 | +6.3% | within 10% |
| Windows: Memory, 10 sessions (MiB) | 23.8 | 25.8 | +8.4% | within 10% |
| Windows: CPU, 10 sessions (%) | 0 | 0 | 0.0% | unchanged |
| Windows: Throughput (MiB/s) | 11.5 | 11.3 | -1.7% | within 10% |
| Windows: Keystroke echo p50 (ms) | 0.50 | 0.50 | 0.0% | unchanged |
| Windows: Keystroke echo p95 (ms) | 10.1 | 10.6 | +5.0% | within 10% |
| Windows: Keystroke echo p99 (ms) | 19.1 | 15.9 | -16.5% | not significant (p = 0.09, variation 15%) |
| Windows: Full snapshot (ms) | 1.13 | 1.16 | +2.7% | within 10% |
| Windows: Reconnection (ms) | 1.76 | 1.74 | -1.1% | within 10% |
| Windows: Restoration during a burst (ms) | 487 | 485 | -0.5% | within 10% |
| Windows: Burst alone (ms) | 567 | 582 | +2.8% | within 10% |
| Windows: Burst with a stalled client (ms) | 563 | 576 | +2.3% | within 10% |
| Windows: Create, stop and delete p50 (ms) | 212 | 215 | +1.6% | within 10% |
| Windows: Create, stop and delete p95 (ms) | 223 | 234 | +4.8% | within 10% |
| Windows: Memory after the cycles (MiB) | 26.1 | 28.0 | +7.3% | within 10% |
| Windows: Stop with 10 sessions (ms) | 220 | 220 | +0.1% | within 10% |
| Linux x64: Memory, 4 sessions (MiB) | 17.0 | 18.9 | +11.2% | **regression** (p < 0.01, variation 2%) |
| Linux x64: Memory, 10 sessions (MiB) | 19.4 | 21.8 | +12.4% | **regression** (p < 0.01, variation 1%) |
| Linux x64: Create, stop and delete p50 (ms) | 5.16 | 6.73 | +30.4% | **regression** (p < 0.01, variation 3%) |
| Linux x64: Create, stop and delete p95 (ms) | 6.25 | 7.60 | +21.6% | **regression** (p < 0.01, variation 6%) |
| Linux x64, Git activity: Memory, 1 session (MiB) | 16.4 | 18.3 | +11.6% | **regression** (p < 0.01, variation 2%) |
| Linux x64, Git activity: Memory, 4 sessions (MiB) | 17.8 | 19.7 | +10.7% | **regression** (p < 0.01, variation 1%) |
| Linux x64, Git activity: Memory, 10 sessions (MiB) | 20.4 | 22.6 | +10.8% | **regression** (p < 0.01, variation 1%) |
| Linux x64, Git activity: Create, stop and delete p50 (ms) | 5.27 | 6.76 | +28.3% | **regression** (p < 0.01, variation 6%) |
| Linux x64, Git activity: Create, stop and delete p95 (ms) | 5.95 | 8.25 | +38.7% | **regression** (p < 0.01, variation 6%) |
| Linux ARM64: Idle memory (MiB) | 12.8 | 14.5 | +13.3% | **regression** (p < 0.01, variation 1%) |
| Linux ARM64: Memory, 1 session (MiB) | 14.4 | 16.2 | +12.5% | **regression** (p < 0.01, variation 1%) |
| Linux ARM64: Memory, 4 sessions (MiB) | 15.6 | 17.7 | +13.5% | **regression** (p < 0.01, variation 1%) |
| Linux ARM64: Memory, 10 sessions (MiB) | 18.4 | 20.5 | +11.4% | **regression** (p < 0.01, variation 1%) |
| Linux ARM64: Create, stop and delete p50 (ms) | 7.81 | 9.49 | +21.5% | **regression** (p < 0.01, variation 5%) |
| Linux ARM64, Git activity: Idle memory (MiB) | 12.8 | 14.4 | +12.5% | **regression** (p < 0.01, variation 2%) |
| Linux ARM64, Git activity: Memory, 4 sessions (MiB) | 16.7 | 18.4 | +10.2% | **regression** (p < 0.01, variation 1%) |
| Linux ARM64, Git activity: Memory, 10 sessions (MiB) | 19.3 | 21.3 | +10.4% | **regression** (p < 0.01, variation 1%) |
| Linux ARM64, Git activity: Create, stop and delete p50 (ms) | 7.57 | 9.43 | +24.6% | **regression** (p < 0.01, variation 3%) |
| Linux ARM64, Git activity: Create, stop and delete p95 (ms) | 9.09 | 11.2 | +23.2% | **regression** (p < 0.01, variation 8%) |
| Windows, Git activity: Stop with 10 sessions (ms) | 119 | 219 | +84.3% | **regression** (p < 0.01, variation 1%) |
| macOS Apple silicon: Memory, 4 sessions (MiB) | 15.0 | 16.6 | +10.7% | **regression** (p < 0.01, variation 1%) |
| macOS Apple silicon, Git activity: Memory, 1 session (MiB) | 13.9 | 15.5 | +11.5% | **regression** (p < 0.01, variation 2%) |
| macOS Apple silicon, Git activity: Memory, 4 sessions (MiB) | 15.5 | 17.3 | +11.6% | **regression** (p < 0.01, variation 2%) |
| macOS Intel: Memory, 1 session (MiB) | 11.2 | 12.4 | +10.7% | **regression** (p < 0.01, variation 1%) |
| macOS Intel: Memory, 4 sessions (MiB) | 12.7 | 14.1 | +11.0% | **regression** (p < 0.01, variation 1%) |
| macOS Intel: Memory, 10 sessions (MiB) | 15.5 | 17.7 | +14.2% | **regression** (p < 0.01, variation 1%) |
| macOS Intel: Create, stop and delete p50 (ms) | 17.6 | 21.6 | +22.9% | **regression** (p < 0.01, variation 9%) |
| macOS Intel: Memory after the cycles (MiB) | 27.7 | 30.5 | +10.1% | **regression** (p < 0.01, variation 2%) |
| macOS Intel, Git activity: Memory, 4 sessions (MiB) | 13.4 | 15.0 | +11.9% | **regression** (p < 0.01, variation 1%) |
| macOS Intel, Git activity: Memory, 10 sessions (MiB) | 16.7 | 18.4 | +10.2% | **regression** (p < 0.01, variation 1%) |
| macOS Intel, Git activity: Create, stop and delete p50 (ms) | 18.0 | 23.7 | +32.0% | **regression** (p < 0.01, variation 4%) |

S-11 (100,000 lines while three clients read Git without pause), same run: 0.56 to 0.80 Git processes per read with v0.4.0 against 2.75 to 2.88 with v0.3.0, and a burst 2.56 times as long as alone on Windows against 8.96 (medians of five pairs; [per target](docs/runtime-qualification.md#v040-against-v030)).

**Explanations.** Memory: 0.4 to 1.7 MiB more at idle and 0.04 to 0.16 MiB more per session, not broken down further. Creating, stopping and deleting a session: each start now reads the next run number and writes the run before the request returns, and each exit writes the end of its run. Stopping with ten sessions on Windows under Git load: `agent-bridge stop` checks every 100 ms whether the daemon has exited, so times fall near 119 or 219 ms; v0.3.0 took 215 to 217 ms under the same load in run 47649370869, and both builds 220 ms without it here. None of these is on the path of a terminal's output or input ([audit](docs/v0.4.0-audit.md#performance)).

**Statistical limits.** A difference counts as a regression when it is more than 10% worse, the runs of both builds vary by less than 10%, and an exact two-sided Mann–Whitney test over the two sets of five runs gives p < 0.05; with five runs each the smallest possible p is 0.008. Processor percentages that differ by 0.5 points or less are within the measurement's resolution. Shared runners vary from run to run, so a difference above 10% that does not meet the test is a signal, not a result. Two Git timings of the qualification also moved between runs and are discussed in the [audit](docs/v0.4.0-audit.md#performance): Q-07's 21 statuses read at once (fewer Git places for reads) and Q-05's status on Linux x64 and macOS Apple silicon (not confirmed by an interleaved comparison).

**Raw results.** [docs/measurements/v0.4.0-comparison](docs/measurements/v0.4.0-comparison), one folder per target with every run of both builds, S-11's included.

## Privacy and security

- **Authentication.** Every new route needs a signed-in browser or the CLI token and passes the Host and Origin checks; SUP-26 calls every supervision, event, notification and rule route without a token and with a wrong token (`401`), and the export, the notification list and marking read from a foreign origin and with a rebinding host name, with the right token (`403`); the Host and Origin checks are shared by all routes.
- **Privacy.** Events, notifications, runs and exports are built from a fixed list of fields; no terminal output, input, prompts, environment, arguments, file contents or diffs.
- **Synthetic secrets.** SUP-25 gives an agent a secret in its environment and on its command line and makes it print it, then searches events, notifications, the overview, runs, both exports and the daemon's logs; the end-to-end scenario types a secret into a shell and searches both downloaded exports.
- **Export.** At most 10,000 events, on request only; CSV cells starting with `=`, `+`, `-`, `@`, a tab or a carriage return are prefixed with `'`.
- **Permissions.** Desktop notifications only after the user turns them on and the browser allows them; no other permission is asked for.
- **Local only.** No telemetry, remote service or AI API; desktop notifications use the page's own origin (AC-48).

## Acceptance criteria

Statuses: PASS, FAIL, PARTIAL, NOT TESTED. CI is run [47692528457](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47692528457) on `b5f5cd3`, the tagged commit; the runtime qualification is run [47683820282](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47683820282) on `2cdc00e`, whose code `b5f5cd3` keeps unchanged (the four commits between them add documentation and measurements only); the release is run [47695179471](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47695179471).

| Id | Criterion | Critical | Status | Evidence |
|---|---|---|---|---|
| AC-01 | Existing v0.3.0 data is preserved during migration. | Yes | PASS | SUP-24 (`tests/storage.rs`) upgrades a database written by the published v0.3.0 binary: backup identical to the original, every row of every v0.3.0 table unchanged. The installer tests install the published v0.3.0 and v0.2.3, add data, update to the candidate and find everything after the first start, with the backup, on the five targets. |
| AC-02 | The supervision view reflects actual daemon session state. | Yes | PASS | SUP-01, SUP-03, SUP-12/23 read `GET /api/v1/supervision` against runs the daemon started, stopped, restarted and lost; end-to-end steps 4, 5, 14 and 26 check the table; the real agents were reported running, then exited with `user_stop`. |
| AC-03 | Process state and terminal activity are represented separately. | Yes | PASS | `status` and `activity` are separate fields and columns; SUP-04/05: a silent live process is `running` with activity `idle`; `supervision/activity.rs` unit tests. |
| AC-04 | Terminal silence is not presented as evidence of task completion or agent failure. | Yes | PASS | SUP-05: after the silence threshold the process stays `running`, never exited or failed; `terminal_idle` is `info` and its summary says only "No output for 5 minutes" (`events.rs` `silence_is_described_as_silence`); the agent state stays `unknown`. |
| AC-05 | Session activity timestamps are based on observable runtime signals. | Yes | PASS | Last output from the PTY reader's monotonic timestamp, last input from writes to the PTY; SUP-04 checks both; SUP-27: a clock change creates or stretches no silence. |
| AC-06 | CPU and memory measurements are based on actual observed processes. | Yes | PASS | SUP-07/08: a busy process with a busy child and grandchild, and a known allocation, measured on the five targets (CI on three, the qualification's Git job on all five); the real agents were measured through their job objects (Codex 43.9%, 61.5 MiB; OpenCode 111.2%, 664.6 MiB, 2 processes). |
| AC-07 | Unavailable resource measurements are not represented as zero. | Yes | PASS | SUP-10 (measurement off, run ended: `null`, never 0); `resources.rs` `unavailable_is_not_zero`; the interface shows "—" (unit tests and the screenshots). |
| AC-08 | Process attribution accounts for PID reuse and documented platform limitations. | Yes | PASS | Processes keyed by id and start time; `a_reused_process_id_does_not_count_another_process_time` (SUP-09); limits per system in [docs/resource-monitoring.md](docs/resource-monitoring.md). |
| AC-09 | Resource collection is shared and bounded. | Yes | PASS | One sampler task for all sessions, every 2 s while viewed and 10 s otherwise; S-12 (three clients reading supervision without pause during heavy output) on the five targets. |
| AC-10 | Resource metric history remains bounded. | Yes | PASS | 150 recent samples and 360 ten-second points per run, dropped at the end of the run; `histories_stay_bounded_and_keep_the_newest_points` feeds ten hours of samples. |
| AC-11 | Important session lifecycle transitions produce supervision events. | Yes | PASS | SUP-01/02/03 (started, stopping, exited, restarted, failed), SUP-12/23 (interrupted), checked by kind and count; the real agents produced exactly started, stopping, exited. |
| AC-12 | Event persistence does not permanently block terminal processing. | Yes | PASS | The PTY path only updates an atomic timestamp; SUP-22: a full journal drops activity events and keeps an exit, without blocking; S-12 and the terminal fidelity suite with supervision active. |
| AC-13 | Event retention is enforced without deleting unrelated user data. | Yes | PASS | SUP-17: age and count limits, batches, running runs and recent records kept, projects, sessions and profiles untouched. |
| AC-14 | Session executions remain distinguishable across restarts. | Yes | PASS | Runs numbered per session and keyed by runtime instance; SUP-01/03 (restart gives run 2) and SUP-12/23 (daemon restart), end-to-end step 26 (`#2`, `daemon_shutdown`). |
| AC-15 | Interrupted executions are reconciled without inventing exit codes. | Yes | PASS | SUP-12/23: a daemon killed during a run leaves a run `interrupted`, `daemon_lost`, with no exit code or signal. |
| AC-16 | The event timeline supports stable pagination and filtering. | Yes | PASS | `events_are_paged_by_sequence_and_filtered` (newest first by sequence, the next page strictly older than its cursor, filters by severity and category, values outside the catalog refused with `400`); store tests for older pages and catch-up merged by sequence; end-to-end steps 18 and 23. |
| AC-17 | Browser reconnection restores available events without duplicate timeline entries. | Yes | PASS | SUP-13/14/15 (several clients reconnecting with `after=`), `stores/supervision.test.ts` (merge by sequence, a timeline read in full on first open), end-to-end steps 15–18. |
| AC-18 | Local notifications are generated according to configured rules. | Yes | PASS | SUP-02 (unexpected exit, once), SUP-06 (unread), SUP-11 (threshold, cooldown); `notifications.rs` unit tests for defaults, scopes and cooldowns; end-to-end steps 10–11 and 14. |
| AC-19 | Notifications are persisted and available after browser absence. | Yes | PASS | SUP-13 (created with no client), end-to-end steps 15–19 (browser closed, then the unread notifications are there) and 25–26 (daemon restarted). |
| AC-20 | Browser notification permission failures do not break supervision. | Yes | PASS | SUP-16 end-to-end: no Notification API (Chromium and Firefox), permission refused and allowed (Chromium), the center works and says which applies; `desktop.test.ts`. |
| AC-21 | Repeated events and multiple clients do not create duplicate persisted notifications. | Yes | PASS | Unique key on the event; SUP-15 with several clients; SUP-02 counts exactly one; a tab announces a notification once (F-12). |
| AC-22 | Resource threshold rules support sustained conditions and recovery. | Yes | PASS | SUP-11 and `thresholds_need_to_hold_and_recover_with_a_margin`: exceeded once after holding for its duration, recovered once below 90%, cooldown respected. |
| AC-23 | Notification rules never execute commands or control agents automatically. | Yes | PASS | A rule has a trigger, a scope, two channel switches and a cooldown, nothing else; its body refuses unknown fields, and an unknown trigger such as `run_command` is refused (`notification_rules_are_validated_and_defaults_cannot_be_deleted`); the evaluator only inserts notifications. |
| AC-24 | Git events reflect actual observed repository state without false agent attribution. | Yes | PASS | SUP-18: a change in a working tree shared by two sessions is an event of the working tree with no session; end-to-end step 9. |
| AC-25 | Identical concurrent Git reads are demonstrably deduplicated. | Yes | PASS | SUP-19: twelve concurrent identical status reads start one status (three processes); `GET /api/v1/git/activity` counts shared reads; S-11 on the five targets. |
| AC-26 | Git caching cannot bypass fresh safety checks before mutations. | Yes | PASS | SUP-20: the removal and switch checks read Git again after a change a cached result had not seen. |
| AC-27 | Git supervision measurably reduces redundant Git process creation. | Yes | PASS | S-11 counts Git processes per read: 2.75 to 2.79 with v0.3.0, 0.56 to 0.60 with v0.4.0 on the hosted Windows runner (0.62 to 0.80 against 2.75 to 2.88 elsewhere). |
| AC-28 | The S-11 slowdown is measured again and remaining limitations are accurately documented. | Yes | PASS | Measured again against v0.3.0 on the five targets (five pairs each): Windows 8.96 times as long as alone at the median with v0.3.0, 2.56 times with v0.4.0; documented as L-06 in the audit, the README and the CHANGELOG. |
| AC-29 | Event overload is handled with bounded memory and observable loss handling. | Yes | PASS | Queue of 4,096; SUP-22 fills it: activity events dropped and counted, one `events_dropped`, the exit kept; journal counters in the overview. |
| AC-30 | Existing terminal fidelity and runtime qualification suites pass. | Yes | PASS | Terminal fidelity in CI; S-01 to S-12 on the five targets; reload under heavy output in Chromium and Firefox. |
| AC-31 | Existing Git safety and worktree regression suites pass. | Yes | PASS | G-01 to G-22 and Q-01 to Q-08 on the five targets (Q-06 skipped where the account is not refused, F-13), and with Apple's Git on macOS; the v0.3.0 working tree end-to-end scenario. |
| AC-32 | New supervision features do not leak terminal contents or credentials into persisted event records. | Yes | PASS | SUP-25 (secret in the environment, on the command line and printed: absent from events, notifications, overview, runs, both exports and logs); end-to-end steps 7 and 23–24 (a typed secret absent from both downloaded exports). |
| AC-33 | Existing localhost authentication and security protections remain effective. | Yes | PASS | SUP-26: every new route refuses no token and a wrong token (`401`), and the export, the notification list and marking read refuse a foreign origin and a rebinding host name even with the right token (`403`); the Host and Origin checks run in one middleware before every route, covered by the unit tests of `http.rs` and `requests_are_restricted_to_loopback_origins_and_authenticated_clients`. |
| AC-34 | Event exports are functional, bounded and safe. | Yes | PASS | At most 10,000 events with `truncated`; `csv_cells_never_start_a_formula`, `times_are_written_in_utc`; end-to-end steps 23–24 download both formats and check the escaped `=2+3` cell. |
| AC-35 | Supervision is usable from the existing minimal workspace interface. | Yes | PASS | View switch and bell in the toolbar, palette commands, terminals kept connected; the 26-step end-to-end scenario uses only the interface for the user actions. |
| AC-36 | New interface features receive keyboard and automated accessibility checks. | Yes | PASS | axe (WCAG 2.1 A and AA) in the end-to-end scenario on the Supervision view with a session's details open, the Activity view, the notification center (also without the Notification API) and Settings → Supervision with the rule editor; keyboard: the palette shortcut, `Escape` and `Tab` in the scenario, arrows and `Enter` on the table's rows in the unit tests. |
| AC-37 | Agent-specific semantic states are exposed only through verified integrations. | Yes | PASS | No integration shipped; `agent_state` is `unknown` for every session (SUP tests, real agents); nothing is inferred from terminal content. |
| AC-38 | Optional agent-specific adapters are implemented where reliable or their limitations are documented. | No | PASS | No adapter is reliable without changing the agent's configuration or receiving conversation content; each official source and why it is not used is in [docs/supervision.md](docs/supervision.md#agent-integrations). |
| AC-39 | Real agent smoke tests are completed when available and accurately described. | No | PASS | Codex, Claude Code and OpenCode supervised on Windows with the release candidate ([testing.md](docs/testing.md#v040-real-agents-under-supervision)); Gemini CLI not installed; not run on Linux or macOS (L-07). |
| AC-40 | Resource monitoring is qualified on all five distribution targets. | Yes | PASS | The daemon's supervision tests, SUP-07/08/10/11 included, run natively in the qualification's Git job on Linux x64 and ARM64, Windows, macOS Apple silicon and Intel (run 47683820282). |
| AC-41 | Performance is compared with v0.3.0 under representative workloads. | Yes | PASS | `v0.3.0 against the candidate` on the five targets: start-up, idle, ten sessions, echo latency, throughput, reconnection, snapshots, slow clients, churn, shutdown, with and without an agent using Git (three regressions met the test, none on a terminal's path: 0.4 to 2.4 MiB more memory, 1.5 to 5.7 ms more to create, stop and delete a session on Linux and macOS Intel, and one more of the CLI's 100 ms checks when stopping ten sessions on Windows under Git load; [figures](docs/runtime-qualification.md#v040-against-v030)). |
| AC-42 | Remaining significant regressions are investigated and documented without hiding critical failures. | Yes | PASS | [Audit](docs/v0.4.0-audit.md): F-01 to F-17, hypotheses not confirmed, L-01 to L-11. |
| AC-43 | Installation, upgrade and uninstallation remain functional on all five distribution targets. | Yes | PASS | Installer tests on the five targets before publication (install, update from v0.3.0 and v0.2.3, migration, uninstall); the public installation commands after publication (Release run [47695179471](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47695179471): the public one-line installers (sh on Linux and macOS, Windows PowerShell 5.1 and PowerShell 7) installed, started and uninstalled the published 0.4.0 on the five targets; on Windows, the published v0.4.0 upgraded the data of the published v0.3.0 with its backup, and v0.3.0 then refused schema 4 and left the database byte-identical). |
| AC-44 | Release archives and checksums carry verified provenance attestations. | Yes | PASS | The five archives and `SHA256SUMS` each carry an SLSA provenance v1 attestation, verified after download with `gh attestation verify` against `refs/tags/v0.4.0`, commit `b5f5cd3` and `.github/workflows/release.yml`; `SHA256SUMS` matches the five archives, checked in an empty folder and by the release's own verification job. |
| AC-45 | All new commits comply with the requested Git attribution rules. | Yes | PASS | 47 commits from `7cd36f1` to `b5f5cd3`, and the commit adding this report, all authored and committed by `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>`; no `Co-authored-by` or other trailer, no mention of a generator (checked with `git log --format=%B` and `%(trailers)`). |
| AC-46 | Release tag, source commit, binary versions and provenance are consistent. | Yes | PASS | The annotated tag `v0.4.0` (object `5d2e72f`) points to `b5f5cd3`, the commit `main` was fast-forwarded to; the attestations name `refs/tags/v0.4.0` and `b5f5cd3`; each binary printed `agent-bridge 0.4.0` and started as 0.4.0 on its own target in the release run (the macOS Intel binary on an Intel runner), as the Windows binary downloaded from the release does; `Cargo.toml` and `web/package.json` say 0.4.0. |
| AC-47 | Remaining limitations and unsupported configurations are accurately documented. | Yes | PASS | README "Current limitations", CHANGELOG "Known limitations", audit L-01 to L-11, [docs/git-integration.md](docs/git-integration.md#git-configurations), [docs/platform-support.md](docs/platform-support.md). |
| AC-48 | Supervision remains local and does not introduce telemetry or remote dependencies. | Yes | PASS | No new network client or dependency; supervision reads the operating system and the database; desktop notifications use the page's own origin; the CSP is unchanged. |

## Platform qualification

CI run [47692528457](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47692528457) on `b5f5cd3` (20 of 20 jobs), runtime qualification run [47683820282](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47683820282) on `2cdc00e` (32 of 32), Release run [47695179471](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47695179471) on the tag. Every cell runs natively on that target, on GitHub's hosted runners.

| Target | CI | Runtime qualification | Release |
|---|---|---|---|
| Windows x86_64 | Rust (276 tests), end-to-end in Chromium and Firefox (95 passed, 1 skipped: the desktop permission test in Firefox, whose permissions Playwright cannot set), release binary, installers | S-01 to S-12, one million lines, S-08 twenty times, Git Q-01 to Q-08 (Q-06 skipped, F-13), supervision and PTY tests, reload in Chromium and Firefox and under load, activity announcements, performance against v0.3.0 | archive built and smoke-tested, installers on the archive, public installers in PowerShell 5.1 and 7 |
| Linux x86_64 | Rust (268), end-to-end in Chromium and Firefox (95 passed, 1 skipped), terminal fidelity, release binary, installers | scenarios, Git, supervision and PTY tests, reload in Chromium and Firefox, activity announcements, performance | archive built (Ubuntu 22.04) and smoke-tested, installers, public installer |
| Linux ARM64 | release binary, installers | scenarios, Git, supervision and PTY tests, performance | archive built natively and smoke-tested, installers, public installer |
| macOS Apple silicon | Rust (266), end-to-end in Chromium and Firefox (95 passed, 1 skipped), release binary, installers | scenarios, Git also with Apple's Git, supervision and PTY tests, reload in Chromium and Firefox, activity announcements, installer interruption stub, performance | archive built and smoke-tested, installers, public installer |
| macOS Intel | release binary, installers | scenarios, Git also with Apple's Git, supervision and PTY tests, installer interruption stub, performance | archive cross-compiled on Apple silicon and run on an Intel runner, installers, public installer |

Linux ARM64 and macOS Intel do not run the rest of the Rust suites or the browser suites (L-08).

## Installer qualification

The installer suites (`tests/installers`: installation, update, reinstallation, downgrade, uninstallation, concurrency, recovery and the installer contract) ran in CI [47692528457](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47692528457) on the five targets with the candidate (124 tests per run on Linux and macOS, 110 to 124 per configuration on Windows, none failed; the skipped ones belong to another system or shell), and in the Release run [47695179471](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47695179471) on the published archives. Both update the published v0.3.0 and v0.2.3 to v0.4.0 with projects, profiles and their environment, sessions, layouts and preferences, and find everything after the first start, with a backup of the older schema. From v0.3.0 the test then reinstalls, refuses to replace v0.4.0 with v0.3.0 unless a downgrade is allowed explicitly, downgrades when it is (v0.3.0 then refuses the schema 4 database and leaves it byte-identical), updates again, uninstalls while keeping the data directory, and installs again with the data intact. After publication, the Release run's last jobs ran the public one-line installers against the published release on the five targets (sh on Linux and macOS, Windows PowerShell 5.1 and PowerShell 7 on Windows): each installed 0.4.0, started it and uninstalled it. On Windows, a separate check started the published v0.3.0, created a project, a profile with its environment, a session and a layout, then started the published v0.4.0 on that data: version 0.4.0, the backup `agent-bridge.db.schema-3.<time>.backup`, the data served unchanged, the session still linked to its working tree and listed in the supervision overview, seven notification rules; v0.3.0 then refused the schema 4 database and left it byte-identical, and the project folder stayed clean.

## Git audit

| Item | Value |
|---|---|
| Identity | `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>`, the identity configured in the repository; it was not changed |
| New commits | 47 from `7cd36f1` (the v0.3.0 delivery report, one commit after `v0.3.0`) to `b5f5cd3`, listed below, then the commit adding this report; every one authored and committed by that identity |
| AI co-authors | none: no `Co-authored-by` or other trailer, and no message mentions a generator or an assistant (`git log --format=%B 7cd36f1..b5f5cd3` and `--format=%(trailers)`) |
| Final `main` | `b5f5cd3`, fast-forwarded from `7cd36f1` without force, then the commit adding this report |
| History | `7cd36f1` is an ancestor of `b5f5cd3` (`git merge-base --is-ancestor`); nothing published was rewritten |
| Tags | `v0.1.0` to `v0.3.0` unchanged (same objects as before the work); `v0.4.0` is a new annotated tag |
| Branches | `v0.2.2`, `release-v0.2.0` and `git-integration` unchanged; work branch `agent-supervision` |

- `b507a59` Prioritize interactive Git operations
- `66583a5` Share concurrent Git reads between clients
- `c2818f5` Count Git processes while S-11 reads Git
- `1214ef1` Let a qualification run choose its jobs
- `33e1c57` Measure session processes and terminal activity
- `6c3d74d` Persist supervision events, runs and notifications
- `8af4f8a` Supervise sessions in the daemon
- `76b526d` Install the terminal emulator before the S-11 measurements
- `1486eeb` Report output printed before a run is recorded
- `f846cad` Show supervision, activity and notifications in the web app
- `0771379` Compare reserved shortcuts in canonical modifier order
- `a85eda9` Update from v0.3.0 and v0.2.3 in the installer tests
- `2fd7248` Add notification rules without a form nested in the settings dialog
- `6fabd01` Raise faint text contrast and label the unread marker
- `d933bd4` Walk through supervision end to end and audit accessibility
- `81470b9` Qualify terminals while supervision is read without pause
- `621cb53` Report supervision in the real agent smoke test
- `55dcb88` Document supervision, events, resources and notifications
- `7ea80b2` Refuse a Windows working tree folder that cannot be written to
- `d4ea8a4` Read the whole timeline when the Activity view first opens
- `9639773` Qualify SHA-256, sparse, partial clone, LFS and per-worktree config
- `c344018` Move to 0.4.0
- `53d3b47` Show supervision in the screenshots
- `0db5b7a` Document Q-08 and the Git configurations it covers
- `1ebd0d6` Keep the history of removed working trees readable
- `66fcf6c` Cover foreign origins in SUP-26 and running runs in SUP-17
- `aac76b6` List the test behind each supervision scenario
- `4085768` Take the write lock when a storage transaction begins
- `b0c232e` Compare only the scenario's own events after the daemon restart
- `215c93d` Warm the daemon up before the resource baseline
- `1ea7968` Document the Git activity counters
- `afff244` Check the Windows write probe against what the system allows
- `c7471e8` Announce a notification even when a list read brought it first
- `acf9a36` Bring the test counts and descriptions up to date
- `1fcd5a4` Run the supervision and PTY tests on all five targets
- `9e2c08c` Supervise Codex, Claude Code and OpenCode with the release candidate
- `876a5b8` Check that resource histories stay bounded
- `38270b1` Keep the projects Q-08 added instead of finding them by path
- `0f613f7` Skip Q-06 where the account can write despite the permissions
- `b049ffa` Test desktop notification permissions in Chromium itself
- `a01c345` Find the timeline rows of step 18 by sequence
- `83dbea6` Warm v0.3.0 up without supervision reads in the comparison
- `2cdc00e` Fail the S-11 comparison when a run writes no report
- `669a462` Add the v0.4.0 comparison and Git qualification results
- `f629cc2` Document the v0.4.0 performance, S-11, S-12 and Git timings
- `eae2f49` Add the v0.4.0 audit
- `b5f5cd3` Describe v0.4.0 in the changelog and the README
- the commit adding this report

## Release

| Item | Value |
|---|---|
| Release commit | `b5f5cd3` ("Describe v0.4.0 in the changelog and the README"), the tagged commit, on which CI run [47692528457](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47692528457) passed 20 of 20 jobs |
| Final `main` | `b5f5cd3` at publication, fast-forwarded from `7cd36f1` without force; then the commit adding this report |
| Tag | `v0.4.0`, annotated (object `5d2e72f`), "Agent Bridge v0.4.0 — Agent Supervision", on `b5f5cd3`, tagged by `OmegaMc1331` |
| Release | [Agent Bridge v0.4.0 — Agent Supervision](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.4.0), published 2026-12-06 by the Release workflow, not a draft or a prerelease, marked latest; notes taken from the CHANGELOG |
| Workflow | Release run [47695179471](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47695179471), 19 of 19 jobs: web interface, five builds with smoke tests, the macOS Intel build run on an Intel runner, installers on the five archives with updates from the published v0.3.0 and v0.2.3, publication, verification of the published archives and provenance, the public installers on the five targets |
| Archives | `agent-bridge-v0.4.0-x86_64-pc-windows-msvc.zip`, `-x86_64-unknown-linux-gnu.tar.gz`, `-aarch64-unknown-linux-gnu.tar.gz`, `-x86_64-apple-darwin.tar.gz`, `-aarch64-apple-darwin.tar.gz`, and `SHA256SUMS` |
| SHA-256 | `d8d98ec8…0bca` Windows x86_64, `7ab55ff6…ce7d` Linux x86_64, `8d581280…fc4e` Linux ARM64, `002012f1…7e48` macOS Intel, `190aad25…1dca` macOS Apple silicon, `baca7b44…54ed` `SHA256SUMS` |
| Checksums | `sha256sum -c SHA256SUMS`: five archives OK |
| Provenance | One SLSA provenance v1 attestation per archive and for `SHA256SUMS`, verified with `gh attestation verify` (repository, `refs/tags/v0.4.0`, `release.yml`), source commit `b5f5cd3` |
| Versions | `agent-bridge 0.4.0` on each target in the release run; the downloaded Windows binary prints the same |
| Public installation | the one-line commands of the README installed, started and uninstalled 0.4.0 on the five targets |
| Upgrade | from the published v0.3.0 to the published v0.4.0 on Windows: data kept, backup made, downgrade refused by v0.3.0 without touching the database |
| References | tags `v0.1.0` to `v0.3.0` and branches `git-integration`, `release-v0.2.0` and `v0.2.2` point where they did before the release; `main` moved forward from `7cd36f1` to `b5f5cd3`, then to the commit adding this report |

## Known limitations

From the [audit](docs/v0.4.0-audit.md#known-limitations):

- **L-01.** The agent's own state is unknown for every agent; no adapter is shipped.
- **L-02.** *No output* means only that nothing was printed for the silence threshold.
- **L-03.** Resource figures cover the processes Agent Bridge started and their descendants on this computer; a process that breaks away from the job (Windows) or leaves the session or process group and is re-parented (Linux, macOS) is not counted; shared memory is counted in each process.
- **L-04.** Resource histories live in memory and are lost when Agent Bridge stops.
- **L-05.** Desktop notifications need a page of Agent Bridge open and the browser's permission. Allowed and refused permissions are tested in Chromium; in Firefox, only a browser without the Notification API.
- **L-06.** On Windows, Git reads made without pause still slow a terminal that prints heavily: on the hosted runner, S-11's burst took 2.56 times as long at the median (2.38 to 3.41) while three clients read Git, against 8.96 with v0.3.0; three clients reading supervision without pause made S-12's burst take 2.25 times as long there, and 1.11 times on a Windows 11 machine with more processors.
- **L-07.** Real agents were supervised on Windows only; Gemini CLI was not installed; no agent was signed in and working.
- **L-08.** Linux ARM64 and macOS Intel run the Git qualification, the daemon's supervision tests, the PTY crate, the runtime scenarios, performance and the installers, not the rest of the Rust suites or the browser suites.
- **L-09.** From v0.3.0, L-01 to L-07 and L-09 remain (Git's own files and session output are watched, not every file; hooks run; a folder held open on Windows stays after removal; exFAT and FAT32 need `safe.directory`; ConPTY limits); L-08 is fixed (F-09) and L-10 is reduced to L-06.
- **L-10.** Git configurations not tested: non-cone sparse checkouts, repositories in WSL opened from Windows, other Git builds on Windows.
- **L-11.** On Windows, the write check of F-09 is qualified on a Windows 11 machine with an ordinary account; on GitHub's Windows runner Q-06 is skipped (F-13).

## Final verdict

**GO WITH DOCUMENTED LIMITATIONS.** The verdict rests on the critical acceptance criteria: all 46 pass, with the evidence above, and the two others too. Supervision is implemented and tested in the daemon and the interface: process state, terminal activity and the agent's unknown state kept apart, resources from the operating system's accounting on the five targets, a persistent timeline, notifications created once per event, and an upgrade that keeps every v0.3.0 row after a backup. Git reads are shared and admitted by class, which brought Git processes per read in S-11 from about 2.8 to 0.56–0.80 and the Windows S-11 slowdown from 8.96 to 2.56 times. All 48 acceptance criteria pass. CI (20 of 20 jobs) ran on the tagged commit, the runtime qualification (32 of 32) on the commit whose code it keeps, and the release (19 of 19) produced five archives with checksums and verified provenance. What remains is documented rather than hidden: the agent's own state is unknown (L-01), Windows still slows a printing terminal under continuous Git reads (L-06), real agents were supervised on Windows only (L-07), Linux ARM64 and macOS Intel skip the rest of the Rust and browser suites (L-08), and three small regressions (memory, session cycle time, one more stop check on Windows under Git load) are measured and documented in the audit. No critical defect is known.

## Next version readiness

**Ready for v0.5.0.** `main` is at the published v0.4.0 plus this report; CI, the runtime qualification and the release pass, and no known defect blocks further work. Nothing of v0.5.0 (Extensibility) was started. Points to carry into it, none of them blocking: an agent integration that the user enables explicitly could fill `agent_state` (L-01); the Windows slowdown under continuous Git reads (L-06) comes from the cost of starting processes on Windows and can be measured again; Linux ARM64 and macOS Intel could run the remaining Rust and browser suites (L-08).
