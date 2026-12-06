# Supervision events

Agent Bridge records what it observes about sessions, working trees and itself as **events**. Events are facts the daemon saw (a process started, a terminal printed nothing for five minutes, a working tree changed), never guesses about what an agent is doing. They are kept in the database, listed in the **Activity** view, sent live to every open window, and are the only input of [notification rules](notifications.md).

## What an event holds

| Field | Meaning |
|---|---|
| `id` | A UUID. |
| `sequence` | A number that only grows, given when the event is written. It orders events and is the cursor for pages and catch-up. |
| `occurred_at` | When it happened, in UTC milliseconds. |
| `kind`, `category`, `source`, `severity` | See the catalog below. |
| `project_id`, `repository_id`, `worktree_id`, `session_id`, `execution_id` | What it is about. Any of them can be empty. They are plain values, not links that break: an event still names a session after the session is deleted, and a working tree after it is removed. |
| `subject` | A name copied when the event was recorded (the session name, or the working tree name), at most 120 characters. |
| `summary` | A sentence built from the fields below, at most 200 characters. |
| `payload` | Typed details, one shape per kind. |

The summary is written by the daemon from allowed metadata only (names, numbers, exit codes, branch names, short commit ids). Events never contain terminal output, typed input, prompts, model responses, environment variables, command-line arguments, file contents or diffs. See [Privacy](#privacy).

## Catalog

| Kind | Category | Source | Severity | Payload | Example summary |
|---|---|---|---|---|---|
| `session_started` | process | runtime | info | `started`: program (file name only), run number | Started codex (run 2) |
| `session_stopping` | process | runtime | info | none | Stop requested by the user |
| `session_exited` | process | runtime | info when the user asked (stop, restart, Agent Bridge shut down) or the code is 0; warning otherwise | `exit`: code, signal, stop reason | Process exited with code 3 |
| `session_failed` | process | runtime | error | `launch_failed`: reason (at most 300 characters) | Could not start: the program was not found |
| `session_interrupted` | process | daemon | warning | none | Agent Bridge stopped before the end of this run was observed |
| `session_restarted` | process | runtime | info | none | Restarted by the user |
| `terminal_unread` | terminal | terminal | info | none | New output not yet viewed |
| `terminal_idle` | terminal | terminal | info | `silence`: seconds | No output for 5 minutes |
| `terminal_resumed` | terminal | terminal | info | `silence`: length of the silence | Output resumed after 12 minutes without output |
| `cpu_threshold_exceeded` | resources | sampler | warning | `threshold`: metric, value, threshold, seconds held, rule | CPU above 200% for 30 seconds (240% now) |
| `cpu_threshold_recovered` | resources | sampler | info | `threshold` | CPU back below 200% (35% now) |
| `memory_threshold_exceeded` | resources | sampler | warning | `threshold` | Memory above 2048 MiB for 30 seconds (2300 MiB now) |
| `memory_threshold_recovered` | resources | sampler | info | `threshold` | Memory back below 2048 MiB (900 MiB now) |
| `git_status_changed` | git | Git monitor | info | `git_status`: staged, unstaged, untracked and conflicted counts | Working tree changed: 0 staged, 2 unstaged, 1 untracked |
| `git_head_changed` | git | Git monitor | info | `git_head`: short commit ids before and after | HEAD moved from 1a2b3c4d to 5e6f7a8b |
| `git_branch_changed` | git | Git monitor | info | `git_branch`: branch before and after | Checked out feature/api instead of main |
| `worktree_created` | git | Git monitor | info | none | Working tree added |
| `worktree_removed` | git | Git monitor | info | none | Working tree removed |
| `worktree_missing` | git | Git monitor | warning | none | The working tree folder is missing |
| `git_operation_failed` | git | Git operation | warning | `git_operation`: operation id, operation, error code | Git operation create worktree failed (branch exists) |
| `events_dropped` | supervision | daemon | warning | `dropped`: count | 12 supervision events were dropped while the journal was full |

A non-zero exit code is a **warning**, not an error: it says how the process ended, not whether the agent's work failed. A stop the user asked for is never reported as a crash, whatever code the process returns. A run Agent Bridge could not watch to its end (the daemon was killed or the computer restarted) is `session_interrupted` and has no exit code; none is invented.

Git events name the **working tree**, never a session: several programs can write to one working tree, and Agent Bridge cannot tell which one made a change. See [Git attribution](supervision.md#git).

`terminal_idle` is recorded once per silence, when a running session has printed nothing for the silence threshold (30 seconds to 30 minutes, five minutes by default). It is measured on the monotonic clock, so changing the computer's clock neither creates nor hides one. The silence it reports is the threshold when it was noticed on the next check (every two seconds), and the measured silence when the threshold was lowered during a longer silence. `terminal_resumed` follows when output comes back, with the length of the silence.

## Guarantees

**Order and identity.** Events are written in batches by one writer task; `sequence` gives a total order. A notification refers to the event that caused it by `event_id`, and at most one notification exists per event.

**Bounded journal.** Producers hand events to a queue of 4,096 entries. The writer takes up to 256 at a time and writes them in one transaction.

- Lifecycle events (the `process` and `supervision` categories), `worktree_removed`, `worktree_missing` and `git_operation_failed` wait up to five seconds for room. They are never produced on a terminal's output path, so a full queue never slows a terminal.
- Other events (terminal activity, resources, Git status) are dropped when the queue is full. The number dropped is counted, and once the queue has room again a single `events_dropped` event says how many were lost.

`GET /api/v1/supervision` reports the journal counters (offered, persisted, dropped, lost, pending).

**Retention.** Every five minutes, and at start, the daemon removes events older than the retention setting (7, 14, 30 or 90 days; 30 by default), then the oldest beyond 50,000 events. The same applies to notifications (5,000) and finished runs (10,000); runs still going are never removed. Deletion goes in batches of 2,000 rows, so it never holds the database for long.

**Reconnection.** The event stream (`/ws/v1/events`) pushes each event once it is written. A window that reconnects asks for everything after the last sequence it shows (`after=`) and merges by sequence, so nothing is shown twice and nothing written while it was away is missed. When it was away long enough for retention to remove events, it shows what is left.

**No browser needed.** Collection runs in the daemon. Events happen and are recorded with no window open, and are shown the next time one opens.

## API

All endpoints need a signed-in browser or the CLI token, like the rest of the API.

`GET /api/v1/supervision/events` returns a page, newest first, or oldest first with `after=`, so that catch-up pages follow on:

```json
{ "events": [ ... ], "before": 812, "after": 860, "more": true, "latest": 860 }
```

| Parameter | Meaning |
|---|---|
| `before=N` | Events with a sequence below N (older pages). |
| `after=N` | Events with a sequence above N (catch-up after a reconnection). |
| `limit` | 1 to 500, 100 by default. |
| `project_id`, `worktree_id`, `session_id`, `execution_id` | Only events about this. |
| `category`, `severity`, `kind` | Comma-separated lists of values from the catalog. |
| `since`, `until` | UTC milliseconds. |
| `q` | Text searched in the subject and the summary. |

`more` says whether another page exists in that direction. Values outside the catalog, or both `before` and `after`, are refused with `400`.

`GET /api/v1/supervision/events/export?format=json|csv` takes the same filters and returns at most 10,000 events as a download, only when asked. The JSON form is `{ "format": "agent-bridge-events/1", "exported_at", "count", "truncated", "events" }`; `truncated` is true when more events matched than were exported. The CSV form has one header row (`sequence,occurred_at,kind,category,severity,source,project_id,worktree_id,session_id,execution_id,subject,summary`), times in UTC (ISO 8601), and every cell that a spreadsheet would read as a formula (starting with `=`, `+`, `-`, `@`, a tab or a carriage return) prefixed with `'`.

`GET /api/v1/supervision/catalog` lists the kinds with their category, source and severity.

On the event stream, new events arrive as `{ "type": "supervision_event", "event": { ... } }`.

## Privacy

Events and exports are built from a fixed list of fields. The daemon never reads terminal output for meaning, and nothing an agent prints can reach an event: `terminal_unread` and `terminal_idle` record that output happened and when, not what it was. Program names are file names (`codex`, `node`), never the arguments. A launch failure records the error the operating system returned, cut to 300 characters.

`crates/bridge-daemon/tests/daemon/supervision.rs` (SUP-25) starts a session whose environment holds a synthetic secret, named on its command line, and that prints it; then a session that exits with an error. It checks that neither the secret nor the variable name appears in events, notifications, the overview, the runs, either export or the daemon's logs. The end-to-end scenario does the same with a secret typed into a shell and printed by it.
