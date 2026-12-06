use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};

use bridge_core::model::now_ms;
use bridge_core::runtime::{ProcessTable, TreeUsage, UsageError};
use bridge_core::supervision::{EventKind, EventPayload, Metric, RuleId, RuleTrigger};
use bridge_pty::ProcessKey;
use parking_lot::Mutex;
use serde::Serialize;
use tokio::sync::watch;

use super::RunKey;
use super::events::{Subject, event};
use super::notifications::in_scope;
use crate::App;

// Sampling is frequent only while someone looks at resource figures.
const VISIBLE_EVERY: Duration = Duration::from_secs(2);
const BACKGROUND_EVERY: Duration = Duration::from_secs(10);
const VIEWED_RECENTLY: Duration = Duration::from_secs(15);
const FINE_POINTS: usize = 150;
const COARSE_POINTS: usize = 360;
const COARSE_BUCKET_MS: i64 = 10_000;
// A threshold that was crossed recovers only once the value is clearly
// below it, so a value hovering at the threshold does not flap.
const RECOVERY_RATIO: f64 = 0.9;
const MIB: f64 = 1024.0 * 1024.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reading {
    Measured,
    // The first sample of a run has no earlier CPU time to compare with.
    Warming,
    Partial,
    Unavailable,
    Disabled,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Sample {
    pub at: i64,
    // Percent of one logical processor: 250 means two and a half fully used.
    pub cpu_percent: Option<f64>,
    pub memory_bytes: Option<u64>,
    pub processes: u32,
    pub reading: Reading,
}

#[derive(Debug, Default)]
struct RunUsage {
    previous: HashMap<ProcessKey, Duration>,
    previous_total: Option<Duration>,
    previous_at: Option<Instant>,
    latest: Option<Sample>,
    reason: Option<String>,
    fine: VecDeque<Sample>,
    coarse: VecDeque<Sample>,
    bucket: Option<(i64, f64, u32, u64)>,
    above: HashMap<RuleId, (Instant, bool)>,
}

#[derive(Default)]
pub struct Resources {
    runs: Mutex<HashMap<RunKey, RunUsage>>,
    viewed: Mutex<Option<Instant>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct History {
    pub latest: Option<Sample>,
    pub reason: Option<String>,
    pub points: Vec<Sample>,
    pub interval_ms: u64,
}

impl Resources {
    pub fn forget(&self, key: RunKey) {
        self.runs.lock().remove(&key);
    }

    pub fn clear(&self) {
        self.runs.lock().clear();
    }

    pub fn viewed(&self) {
        *self.viewed.lock() = Some(Instant::now());
    }

    pub(super) fn interval(&self) -> Duration {
        let recent = self
            .viewed
            .lock()
            .is_some_and(|at| at.elapsed() < VIEWED_RECENTLY);
        if recent {
            VISIBLE_EVERY
        } else {
            BACKGROUND_EVERY
        }
    }

    pub fn latest(&self, key: RunKey) -> (Option<Sample>, Option<String>) {
        self.runs
            .lock()
            .get(&key)
            .map_or((None, None), |run| (run.latest, run.reason.clone()))
    }

    pub fn history(&self, key: RunKey, long: bool) -> History {
        let runs = self.runs.lock();
        let Some(run) = runs.get(&key) else {
            return History {
                latest: None,
                reason: None,
                points: Vec::new(),
                interval_ms: 0,
            };
        };
        let points = if long { &run.coarse } else { &run.fine };
        History {
            latest: run.latest,
            reason: run.reason.clone(),
            points: points.iter().copied().collect(),
            interval_ms: if long {
                COARSE_BUCKET_MS.unsigned_abs()
            } else {
                u64::try_from(self.interval().as_millis()).unwrap_or(0)
            },
        }
    }

    fn record(&self, key: RunKey, usage: Result<TreeUsage, UsageError>) -> Sample {
        let mut runs = self.runs.lock();
        let run = runs.entry(key).or_default();
        let now = Instant::now();
        let at = now_ms();
        let sample = match usage {
            Ok(usage) => {
                let sample = measure(run, &usage, now, at);
                run.reason = (usage.unreadable > 0).then(|| {
                    format!(
                        "{} of the session's processes could not be read",
                        usage.unreadable
                    )
                });
                sample
            }
            Err(error) => {
                run.previous.clear();
                run.previous_total = None;
                run.previous_at = None;
                run.reason = Some(error.to_string());
                Sample {
                    at,
                    cpu_percent: None,
                    memory_bytes: None,
                    processes: 0,
                    reading: Reading::Unavailable,
                }
            }
        };
        run.latest = Some(sample);
        push(&mut run.fine, sample, FINE_POINTS);
        aggregate(run, sample);
        sample
    }
}

fn push(points: &mut VecDeque<Sample>, sample: Sample, limit: usize) {
    if points.len() == limit {
        points.pop_front();
    }
    points.push_back(sample);
}

// Long history keeps one point per ten seconds: the mean CPU and the
// highest memory seen in that time. Unavailable samples add nothing.
fn aggregate(run: &mut RunUsage, sample: Sample) {
    let bucket = sample.at - sample.at.rem_euclid(COARSE_BUCKET_MS);
    if let Some((start, cpu_sum, cpu_count, memory)) = run.bucket
        && start != bucket
    {
        let point = Sample {
            at: start,
            cpu_percent: (cpu_count > 0).then(|| cpu_sum / f64::from(cpu_count)),
            memory_bytes: (memory > 0).then_some(memory),
            processes: 0,
            reading: if cpu_count > 0 || memory > 0 {
                Reading::Measured
            } else {
                Reading::Unavailable
            },
        };
        push(&mut run.coarse, point, COARSE_POINTS);
        run.bucket = None;
    }
    let (start, mut cpu_sum, mut cpu_count, mut memory) = run.bucket.unwrap_or((bucket, 0.0, 0, 0));
    if let Some(cpu) = sample.cpu_percent {
        cpu_sum += cpu;
        cpu_count += 1;
    }
    if let Some(bytes) = sample.memory_bytes {
        memory = memory.max(bytes);
    }
    run.bucket = Some((start, cpu_sum, cpu_count, memory));
}

// CPU is the CPU time the session's processes used since the last sample,
// over the time elapsed. Processes are matched by id and start time, so a
// reused id never counts the time of another process. Where the system keeps
// the total of the whole tree, ended processes included, that total is used.
fn measure(run: &mut RunUsage, usage: &TreeUsage, now: Instant, at: i64) -> Sample {
    let memory: u64 = usage.processes.iter().map(|process| process.resident).sum();
    let elapsed = run.previous_at.map(|previous| now.duration_since(previous));
    let used = match (usage.cpu_total, run.previous_total) {
        (Some(total), Some(previous)) => Some(total.saturating_sub(previous)),
        (None, _) if run.previous_at.is_some() => Some(
            usage
                .processes
                .iter()
                .map(|process| {
                    process
                        .cpu
                        .saturating_sub(run.previous.get(&process.key).copied().unwrap_or_default())
                })
                .sum(),
        ),
        _ => None,
    };
    let cpu_percent = match (used, elapsed) {
        (Some(used), Some(elapsed)) if elapsed > Duration::from_millis(200) => {
            Some(used.as_secs_f64() / elapsed.as_secs_f64() * 100.0)
        }
        _ => None,
    };
    run.previous = usage
        .processes
        .iter()
        .map(|process| (process.key, process.cpu))
        .collect();
    run.previous_total = usage.cpu_total;
    run.previous_at = Some(now);
    let reading = match (cpu_percent, usage.unreadable) {
        (_, unreadable) if unreadable > 0 && usage.processes.is_empty() => Reading::Unavailable,
        (_, unreadable) if unreadable > 0 => Reading::Partial,
        (None, _) => Reading::Warming,
        (Some(_), _) => Reading::Measured,
    };
    Sample {
        at,
        cpu_percent,
        memory_bytes: (!usage.processes.is_empty()).then_some(memory),
        processes: u32::try_from(usage.processes.len()).unwrap_or(u32::MAX),
        reading,
    }
}

// Wakes every second and samples once the current interval has passed, so a
// view that opens gets frequent figures without waiting for a slow interval.
pub async fn run_sampler(app: Arc<App>, mut shutdown: watch::Receiver<bool>) {
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut last: Option<Instant> = None;
    loop {
        tokio::select! {
            _ = tick.tick() => {}
            _ = shutdown.changed() => return,
        }
        if !app.supervision.preferences().resource_sampling {
            continue;
        }
        let due = last.is_none_or(|at| {
            at.elapsed() + Duration::from_millis(500) >= app.supervision.resources.interval()
        });
        if due {
            last = Some(Instant::now());
            sample_once(&app).await;
        }
    }
}

pub async fn sample_once(app: &Arc<App>) {
    let supervision = &app.supervision;
    let running = supervision.running();
    if running.is_empty() {
        return;
    }
    let runtimes: Vec<_> = running
        .iter()
        .filter_map(|(key, execution)| {
            app.supervisor
                .get(key.0)
                .filter(|runtime| runtime.instance() == key.1 && !runtime.is_exited())
                .map(|runtime| (*key, execution.clone(), runtime))
        })
        .collect();
    let measured = tokio::task::spawn_blocking(move || {
        let table = ProcessTable::capture();
        runtimes
            .into_iter()
            .map(|(key, execution, runtime)| {
                let usage = match &table {
                    Ok(table) => runtime.usage(table),
                    Err(error) => Err(UsageError::Io(std::io::Error::new(
                        error.kind(),
                        error.to_string(),
                    ))),
                };
                (key, execution, usage)
            })
            .collect::<Vec<_>>()
    })
    .await;
    let Ok(measured) = measured else { return };
    let thresholds = supervision.rules.thresholds();
    for (key, execution, usage) in measured {
        let sample = supervision.resources.record(key, usage);
        for rule in &thresholds {
            let (metric, limit, seconds) = match rule.trigger {
                RuleTrigger::CpuAbove { percent, seconds } => (Metric::Cpu, percent, seconds),
                RuleTrigger::MemoryAbove { mib, seconds } => (Metric::Memory, mib, seconds),
                _ => continue,
            };
            let value = match metric {
                Metric::Cpu => sample.cpu_percent,
                #[allow(clippy::cast_precision_loss)]
                Metric::Memory => sample.memory_bytes.map(|bytes| bytes as f64 / MIB),
            };
            let probe = event(
                EventKind::CpuThresholdExceeded,
                Subject::of_execution(&execution),
                EventPayload::None,
            );
            if !in_scope(&rule.scope, &probe, execution.profile_id.as_ref()) {
                continue;
            }
            let Some(change) = supervision
                .resources
                .threshold(key, rule.id, value, limit, seconds)
            else {
                continue;
            };
            let kind = match (metric, change) {
                (Metric::Cpu, true) => EventKind::CpuThresholdExceeded,
                (Metric::Cpu, false) => EventKind::CpuThresholdRecovered,
                (Metric::Memory, true) => EventKind::MemoryThresholdExceeded,
                (Metric::Memory, false) => EventKind::MemoryThresholdRecovered,
            };
            supervision.offer(event(
                kind,
                Subject::of_execution(&execution),
                EventPayload::Threshold {
                    metric,
                    value: value.unwrap_or_default(),
                    threshold: limit,
                    sustained_seconds: seconds,
                    rule_id: rule.id,
                },
            ));
        }
    }
}

impl Resources {
    // Some(true) when the value has stayed above the limit for the whole
    // duration, Some(false) when it is back clearly below, once each. A
    // missing value neither starts, extends nor ends a crossing.
    fn threshold(
        &self,
        key: RunKey,
        rule: RuleId,
        value: Option<f64>,
        limit: f64,
        seconds: u64,
    ) -> Option<bool> {
        let value = value?;
        let mut runs = self.runs.lock();
        let above = &mut runs.get_mut(&key)?.above;
        let now = Instant::now();
        match above.get(&rule).copied() {
            None if value > limit => {
                above.insert(rule, (now, false));
                (seconds == 0).then(|| {
                    above.insert(rule, (now, true));
                    true
                })
            }
            Some((since, false)) if value > limit => {
                if now.duration_since(since) >= Duration::from_secs(seconds) {
                    above.insert(rule, (since, true));
                    Some(true)
                } else {
                    None
                }
            }
            Some((_, false)) => {
                above.remove(&rule);
                None
            }
            Some((_, true)) if value < limit * RECOVERY_RATIO => {
                above.remove(&rule);
                Some(false)
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bridge_pty::ProcessUsage;
    use uuid::Uuid;

    fn process(pid: u32, started: u64, cpu_ms: u64, resident: u64) -> ProcessUsage {
        ProcessUsage {
            key: ProcessKey { pid, started },
            cpu: Duration::from_millis(cpu_ms),
            resident,
        }
    }

    #[test]
    fn a_reused_process_id_does_not_count_another_process_time() {
        let mut run = RunUsage::default();
        let start = Instant::now();
        let first = TreeUsage {
            processes: vec![process(10, 1, 5_000, 100)],
            ..TreeUsage::default()
        };
        let sample = measure(&mut run, &first, start, 0);
        assert_eq!(
            sample.cpu_percent, None,
            "no earlier sample to compare with"
        );
        assert_eq!(sample.reading, Reading::Warming);
        assert_eq!(sample.memory_bytes, Some(100));
        let reused = TreeUsage {
            processes: vec![process(10, 2, 1_000, 50), process(11, 3, 500, 50)],
            ..TreeUsage::default()
        };
        let sample = measure(&mut run, &reused, start + Duration::from_secs(1), 1000);
        let cpu = sample.cpu_percent.unwrap();
        assert!((cpu - 150.0).abs() < 0.01, "both processes are new: {cpu}");
        assert_eq!(sample.memory_bytes, Some(100));
        assert_eq!(sample.processes, 2);
    }

    #[test]
    fn job_totals_include_processes_that_ended_between_samples() {
        let mut run = RunUsage::default();
        let start = Instant::now();
        let first = TreeUsage {
            processes: vec![process(10, 1, 1_000, 10)],
            cpu_total: Some(Duration::from_millis(1_000)),
            unreadable: 0,
        };
        measure(&mut run, &first, start, 0);
        let second = TreeUsage {
            processes: vec![process(10, 1, 1_200, 10)],
            cpu_total: Some(Duration::from_millis(2_000)),
            unreadable: 0,
        };
        let sample = measure(&mut run, &second, start + Duration::from_secs(2), 2000);
        let cpu = sample.cpu_percent.unwrap();
        assert!((cpu - 50.0).abs() < 0.01, "{cpu}");
    }

    #[test]
    fn unavailable_is_not_zero() {
        let resources = Resources::default();
        let key = (Uuid::new_v4(), 1);
        let sample = resources.record(key, Err(UsageError::Unsupported));
        assert_eq!(sample.reading, Reading::Unavailable);
        assert_eq!(sample.cpu_percent, None);
        assert_eq!(sample.memory_bytes, None);
        assert!(resources.latest(key).1.is_some(), "the reason is kept");
        let unreadable = TreeUsage {
            processes: Vec::new(),
            cpu_total: None,
            unreadable: 2,
        };
        let sample = resources.record(key, Ok(unreadable));
        assert_eq!(sample.reading, Reading::Unavailable);
        assert_eq!(sample.memory_bytes, None);
    }

    #[test]
    fn thresholds_need_to_hold_and_recover_with_a_margin() {
        let resources = Resources::default();
        let key = (Uuid::new_v4(), 1);
        let rule = Uuid::new_v4();
        resources.record(key, Ok(TreeUsage::default()));
        assert_eq!(
            resources.threshold(key, rule, Some(300.0), 200.0, 0),
            Some(true)
        );
        assert_eq!(
            resources.threshold(key, rule, Some(190.0), 200.0, 0),
            None,
            "within the margin"
        );
        assert_eq!(
            resources.threshold(key, rule, None, 200.0, 0),
            None,
            "unknown changes nothing"
        );
        assert_eq!(
            resources.threshold(key, rule, Some(100.0), 200.0, 0),
            Some(false)
        );
        assert_eq!(
            resources.threshold(key, rule, Some(300.0), 200.0, 60),
            None,
            "must hold 60 s"
        );
        assert_eq!(resources.threshold(key, rule, Some(100.0), 200.0, 60), None);
    }

    #[test]
    fn long_history_keeps_one_point_per_bucket() {
        let mut run = RunUsage::default();
        for (at, cpu) in [(0, 10.0), (2_000, 30.0), (10_000, 50.0)] {
            aggregate(
                &mut run,
                Sample {
                    at,
                    cpu_percent: Some(cpu),
                    memory_bytes: Some(1),
                    processes: 1,
                    reading: Reading::Measured,
                },
            );
        }
        assert_eq!(run.coarse.len(), 1);
        assert_eq!(run.coarse[0].cpu_percent, Some(20.0));
    }

    #[test]
    fn histories_stay_bounded_and_keep_the_newest_points() {
        let mut run = RunUsage::default();
        // Ten hours of samples every two seconds.
        for step in 0..18_000_i64 {
            let sample = Sample {
                at: step * 2_000,
                cpu_percent: Some(1.0),
                memory_bytes: Some(1),
                processes: 1,
                reading: Reading::Measured,
            };
            push(&mut run.fine, sample, FINE_POINTS);
            aggregate(&mut run, sample);
        }
        assert_eq!(run.fine.len(), FINE_POINTS);
        assert_eq!(
            run.fine.back().map(|sample| sample.at),
            Some(17_999 * 2_000)
        );
        assert_eq!(run.coarse.len(), COARSE_POINTS);
        let newest = run.coarse.back().map(|point| point.at).unwrap_or_default();
        // The bucket holding the last sample is still open.
        let last: i64 = 17_999 * 2_000;
        assert_eq!(
            newest,
            last - last.rem_euclid(COARSE_BUCKET_MS) - COARSE_BUCKET_MS
        );
        assert!(
            run.coarse
                .iter()
                .zip(run.coarse.iter().skip(1))
                .all(|(a, b)| b.at - a.at == COARSE_BUCKET_MS)
        );
    }
}
