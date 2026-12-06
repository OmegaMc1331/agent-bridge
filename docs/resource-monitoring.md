# Resource monitoring

Agent Bridge measures the processor time and memory of each running session's processes and shows them in the **Supervision** view. The figures describe the processes Agent Bridge started for the session and their descendants, not the agent's remote work: a model running on a server uses no local processor time.

Measurement can be turned off in **Settings → Supervision → Measure CPU and memory**. Turned off, nothing is sampled and the figures show "Off".

## Units

- **CPU** is a percentage of **one logical processor**: 100% is one processor fully busy, 250% is two and a half. It is the processor time the session's processes used since the previous sample, divided by the time between the two samples.
- **Memory** is the sum of the **resident memory** (working set on Windows) of the session's processes, in bytes, shown in KiB, MiB or GiB. Memory shared between processes is counted in each of them, so the sum can exceed what the processes use together.
- **Processes** is the number of processes counted.

## Which processes belong to a session

The first process of a session is the one Agent Bridge starts in the pseudo-terminal. A process is identified by its **id together with its start time**: process ids are reused by the operating system, the pair is not. If the first process has ended, or its id now belongs to a process that started at another time, the session is not measured (see [Readings](#readings)).

| System | Method (`sampling.method`) | Processes counted |
|---|---|---|
| Windows | `job_object` | Every process in the session's job object. Agent Bridge puts each session in its own job object at start, and child processes stay in it unless they explicitly break away. The job's accounting gives the processor time of every process that ever belonged to it, ended ones included, so time used by a short-lived child between two samples is counted. Memory is the working set of each process still in the job. |
| Linux | `proc_session` | The first process leads its own session (`setsid`). Every process still in that session, or still descended from the first process, is counted, read from `/proc` in one pass per sample. |
| macOS | `libproc_descendants` | Every process in the first process's process group, or descended from it, read with `proc_listallpids` and `proc_pidinfo`. Task times are converted from Mach absolute time with the system timebase, which differs between Intel and Apple silicon. |

On Linux and macOS a process that leaves the session or process group and is re-parented (a daemonised helper, for example) is no longer found, and its use is not counted. On Windows a process that breaks away from the job is not counted either.

The processor time of a process is compared only with its own earlier reading, matched by id and start time, so a reused id never adds the time of an unrelated process, and a process seen for the first time adds nothing until its next sample.

## Readings

Every figure comes with a **reading** that says how far it can be trusted. A missing figure is never shown as zero.

| Reading | Meaning | Shown as |
|---|---|---|
| `measured` | Every process of the session was read. | The figures. |
| `warming` | The run has one sample so far; CPU needs two. | "…" |
| `partial` | Some processes could not be read (another user's process, or one that ended while it was read). The figures cover the others. | The figures with an asterisk; the details say how many processes were not read. |
| `unavailable` | The session's processes cannot be read at all (the first process has ended, or the system refused). | "—", with the reason. |
| `disabled` | Measurement is turned off, or the session is not running. | "—". |

## When samples are taken

One sampler task serves every session. It wakes every second and samples all running sessions:

- every **2 seconds** while someone looks at resource figures (the Supervision view or a session's details were requested during the last 15 seconds);
- every **10 seconds** otherwise, so thresholds keep working with no window open.

Each sample reads the process table once (Linux, macOS) or each job object once (Windows); it never starts a program. A run keeps two histories in memory: 150 samples (five minutes at the fast rate), and one point per ten seconds for an hour (the mean CPU and the highest memory of each ten seconds). Unavailable samples add nothing to either. Histories are dropped when the run ends and are not stored in the database.

`GET /api/v1/supervision/sessions/{id}/metrics?range=5m|1h` returns the latest sample, the reason when the figures are not measured, and the history.

## Thresholds

A [notification rule](notifications.md) can watch CPU or memory: for example "CPU above 200% for 30 seconds". A threshold is **crossed** when every sample over that duration was above it, and **recovers** only when a sample is below 90% of it, so a value hovering at the limit does not repeat. A missing sample neither starts, extends nor ends a crossing. Each crossing records `cpu_threshold_exceeded` or `memory_threshold_exceeded`, and each recovery the matching `*_recovered` event; the rule's cooldown limits how often it notifies.

## Cost

Sampling runs in the daemon and reads only system tables. Its cost is part of the daemon measurements compared with v0.3.0 in [testing.md](testing.md#performance).

## Tests

- `crates/bridge-pty`: parsing `/proc` entries, including process names with spaces.
- `crates/bridge-daemon/src/supervision/resources.rs`: a reused process id never counting another process's time, job totals including processes that ended between samples, unavailable never reported as zero, threshold duration and recovery margin, the hour history.
- `crates/bridge-daemon/tests/daemon/supervision.rs`: SUP-07 and SUP-08 start a fixture that keeps one processor busy with a child and a grandchild doing the same, and one that allocates a known amount of memory, and check the figures and the process count on Windows, Linux and macOS; SUP-10 checks that a session with measurement turned off, and a session that ended, have no figures rather than zeros; SUP-11 checks that a threshold is crossed once after holding for its duration and recovers once.
