use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use bridge_core::model::WorktreeId;
use bridge_core::runtime::Activity;
use bridge_core::supervision::{EventKind, EventPayload, SupervisionEvent};
use parking_lot::Mutex;
use serde::Serialize;
use tokio::sync::watch;

use super::RunKey;
use super::events::{Subject, event};
use crate::App;

const TICK: Duration = Duration::from_secs(2);
const KEEP_WATCHED: Duration = Duration::from_secs(30);
// Output within this long counts as active; after the silence threshold the
// terminal is idle; in between it is quiet.
pub const ACTIVE_WITHIN: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TerminalActivity {
    Active,
    Quiet,
    Idle,
    Ended,
}

pub fn classify(activity: Option<&Activity>, silence: Duration) -> TerminalActivity {
    match activity {
        None => TerminalActivity::Ended,
        Some(activity) if activity.since_output >= silence => TerminalActivity::Idle,
        Some(activity) if activity.since_output < ACTIVE_WITHIN => TerminalActivity::Active,
        Some(_) => TerminalActivity::Quiet,
    }
}

#[derive(Debug, Clone, Copy)]
struct Silence {
    // Monotonic offset, within the run, of the last output before the silence.
    output_at: Duration,
}

#[derive(Default)]
pub struct Tracker {
    silent: Mutex<HashMap<RunKey, Silence>>,
    missing: Mutex<HashSet<WorktreeId>>,
}

impl Tracker {
    pub fn forget(&self, key: RunKey) {
        self.silent.lock().remove(&key);
    }

    // Returns whether the state changed.
    pub fn note_missing(&self, worktree: WorktreeId, missing: bool) -> bool {
        let mut set = self.missing.lock();
        if missing {
            set.insert(worktree)
        } else {
            set.remove(&worktree)
        }
    }

    pub fn is_missing(&self, worktree: WorktreeId) -> bool {
        self.missing.lock().contains(&worktree)
    }

    // One `terminal_idle` per silence, and one `terminal_resumed` when output
    // comes back, with the length of the silence measured on the monotonic clock.
    // A silence noticed on the tick after it crossed the threshold is reported
    // as the threshold; one noticed later, after the threshold was lowered, as
    // measured.
    fn step(
        &self,
        key: RunKey,
        activity: &Activity,
        threshold: Duration,
    ) -> Option<(EventKind, u64)> {
        let output_at = activity.running_for.saturating_sub(activity.since_output);
        let mut silent = self.silent.lock();
        match silent.get(&key).copied() {
            None if activity.since_output >= threshold => {
                silent.insert(key, Silence { output_at });
                let reported = if activity.since_output < threshold + TICK * 2 {
                    threshold
                } else {
                    activity.since_output
                };
                Some((EventKind::TerminalIdle, reported.as_secs()))
            }
            Some(previous) if output_at > previous.output_at => {
                silent.remove(&key);
                let gap = output_at.saturating_sub(previous.output_at);
                Some((EventKind::TerminalResumed, gap.as_secs()))
            }
            _ => None,
        }
    }
}

pub async fn run_activity(app: Arc<App>, mut shutdown: watch::Receiver<bool>) {
    let mut tick = tokio::time::interval(TICK);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut watched_at: Option<Instant> = None;
    loop {
        tokio::select! {
            _ = tick.tick() => {}
            _ = shutdown.changed() => return,
        }
        let supervision = &app.supervision;
        let threshold = Duration::from_secs(u64::from(supervision.preferences().silence_seconds));
        let mut found: Vec<SupervisionEvent> = Vec::new();
        let running = supervision.running();
        for ((session, instance), execution) in &running {
            let Some(runtime) = app
                .supervisor
                .get(*session)
                .filter(|runtime| runtime.instance() == *instance && !runtime.is_exited())
            else {
                continue;
            };
            let activity = runtime.activity();
            if let Some((kind, seconds)) =
                supervision
                    .activity
                    .step((*session, *instance), &activity, threshold)
            {
                found.push(event(
                    kind,
                    Subject::of_execution(execution),
                    EventPayload::Silence { seconds },
                ));
            }
        }
        for item in found {
            supervision.offer(item);
        }
        if watched_at.is_none_or(|at| at.elapsed() >= KEEP_WATCHED) {
            watched_at = Some(Instant::now());
            keep_watched(&app, &running).await;
        }
    }
}

// The working trees running sessions use stay watched, so their Git changes
// and their disappearance are noticed without a client asking.
async fn keep_watched(app: &Arc<App>, running: &[(RunKey, bridge_core::supervision::Execution)]) {
    let mut worktrees: Vec<WorktreeId> = running
        .iter()
        .filter_map(|(_, execution)| execution.worktree_id)
        .collect();
    worktrees.sort_unstable();
    worktrees.dedup();
    app.supervision.forget_worktrees(&worktrees);
    if !app.repos.supported() {
        return;
    }
    for id in worktrees {
        let Ok(Some(tree)) = app.database.get_worktree(id).await else {
            continue;
        };
        app.supervision.check_present(&tree);
        if let Ok(Some(repository)) = app.database.get_repository(tree.repository_id).await {
            app.repos.watch(&tree, &repository.common_dir);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn at(running: u64, since_output: u64) -> Activity {
        Activity {
            started_at: 0,
            last_output_at: Some(0),
            since_output: Duration::from_secs(since_output),
            last_input_at: None,
            since_input: None,
            running_for: Duration::from_secs(running),
        }
    }

    #[test]
    fn silence_is_reported_once_and_its_end_once() {
        let tracker = Tracker::default();
        let key = (Uuid::new_v4(), 1);
        let threshold = Duration::from_secs(300);
        assert_eq!(tracker.step(key, &at(100, 100), threshold), None);
        assert_eq!(
            tracker.step(key, &at(401, 301), threshold),
            Some((EventKind::TerminalIdle, 300)),
            "a silence seen on the next tick is the threshold"
        );
        assert_eq!(
            tracker.step(key, &at(500, 400), threshold),
            None,
            "still the same silence"
        );
        assert_eq!(
            tracker.step(key, &at(520, 1), threshold),
            Some((EventKind::TerminalResumed, 419))
        );
        assert_eq!(tracker.step(key, &at(522, 3), threshold), None);
        let lowered = (Uuid::new_v4(), 1);
        assert_eq!(
            tracker.step(lowered, &at(900, 600), threshold),
            Some((EventKind::TerminalIdle, 600)),
            "a silence longer than a newly lowered threshold is measured"
        );
    }

    // SUP-27: the wall-clock times only label events. A clock moved forward
    // or back changes neither silence nor its length, which come from the
    // monotonic offsets, so no extra idle event or notification appears.
    #[test]
    fn a_clock_change_does_not_create_or_stretch_a_silence() {
        let tracker = Tracker::default();
        let key = (Uuid::new_v4(), 1);
        let threshold = Duration::from_secs(300);
        let mut moved = at(100, 5);
        moved.last_output_at = Some(i64::MAX / 2);
        moved.started_at = -86_400_000;
        assert_eq!(tracker.step(key, &moved, threshold), None);
        assert_eq!(classify(Some(&moved), threshold), TerminalActivity::Active);
        moved.last_output_at = Some(0);
        assert_eq!(tracker.step(key, &moved, threshold), None);
    }

    #[test]
    fn activity_is_classified_from_the_time_since_output() {
        let silence = Duration::from_secs(60);
        assert_eq!(classify(Some(&at(5, 2)), silence), TerminalActivity::Active);
        assert_eq!(
            classify(Some(&at(50, 30)), silence),
            TerminalActivity::Quiet
        );
        assert_eq!(classify(Some(&at(90, 60)), silence), TerminalActivity::Idle);
        assert_eq!(classify(None, silence), TerminalActivity::Ended);
    }
}
