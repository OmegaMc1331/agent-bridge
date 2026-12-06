use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use bridge_core::model::{ProjectId, RepositoryId, Session, Worktree, WorktreeId, now_ms};
use tokio::sync::watch;

use super::announce;
use crate::App;
use crate::views::Event;

const TICK: Duration = Duration::from_secs(2);
const WATCH_FOR: Duration = Duration::from_secs(60);
const QUIET_MS: i64 = 1_000;
const ACTIVITY_EVERY: Duration = Duration::from_secs(10);
const WORKTREE_FILES: &[&str] = &[
    "HEAD",
    "index",
    "logs/HEAD",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "BISECT_LOG",
    "rebase-merge",
    "rebase-apply",
];
const REPOSITORY_FILES: &[&str] = &[
    "packed-refs",
    "FETCH_HEAD",
    "refs/heads",
    "refs/tags",
    "worktrees",
];

pub type Stamp = Option<(SystemTime, u64)>;

pub struct Watch {
    path: PathBuf,
    git_dir: PathBuf,
    common_dir: PathBuf,
    project_id: ProjectId,
    repository_id: RepositoryId,
    requested: Instant,
    fingerprint: Option<Vec<Stamp>>,
    exists: Option<bool>,
    activity: i64,
    signalled: Instant,
}

fn runs_in(session: &Session, id: WorktreeId, path: &Path) -> bool {
    session.worktree_id.map_or_else(
        || Path::new(&session.cwd).starts_with(path),
        |worktree| worktree == id,
    )
}

fn stamp(path: &Path) -> Stamp {
    let metadata = std::fs::symlink_metadata(path).ok()?;
    Some((metadata.modified().ok()?, metadata.len()))
}

fn worktree_fingerprint(watch: &Watch) -> (bool, Vec<Stamp>) {
    let exists = watch.path.is_dir();
    let mut stamps: Vec<Stamp> = WORKTREE_FILES
        .iter()
        .map(|name| stamp(&watch.git_dir.join(name)))
        .collect();
    stamps.extend(["packed-refs", "FETCH_HEAD"].map(|name| stamp(&watch.common_dir.join(name))));
    (exists, stamps)
}

fn repository_fingerprint(common_dir: &Path) -> Vec<Stamp> {
    let mut stamps: Vec<Stamp> = REPOSITORY_FILES
        .iter()
        .map(|name| stamp(&common_dir.join(name)))
        .collect();
    if let Ok(entries) = std::fs::read_dir(common_dir.join("worktrees")) {
        let mut names: Vec<PathBuf> = entries
            .filter_map(|entry| Some(entry.ok()?.path()))
            .collect();
        names.sort();
        for name in names {
            stamps.push(stamp(&name.join("gitdir")));
            stamps.push(stamp(&name.join("locked")));
        }
    }
    stamps
}

impl super::Repos {
    pub fn watch(&self, worktree: &Worktree, common_dir: &str) {
        if let Some(entry) = self.watched.lock().get_mut(&worktree.id) {
            entry.requested = Instant::now();
            return;
        }
        let mut watch = Watch {
            path: PathBuf::from(&worktree.path),
            git_dir: PathBuf::from(&worktree.admin_dir),
            common_dir: PathBuf::from(common_dir),
            project_id: worktree.project_id,
            repository_id: worktree.repository_id,
            requested: Instant::now(),
            fingerprint: None,
            exists: None,
            activity: now_ms(),
            signalled: Instant::now(),
        };
        let (exists, fingerprint) = worktree_fingerprint(&watch);
        watch.exists = Some(exists);
        watch.fingerprint = Some(fingerprint);
        let baseline = repository_fingerprint(&watch.common_dir);
        self.baselines
            .lock()
            .entry(worktree.repository_id)
            .or_insert(baseline);
        self.watched.lock().entry(worktree.id).or_insert(watch);
    }
}

struct Sample {
    id: WorktreeId,
    project_id: ProjectId,
    repository_id: RepositoryId,
    path: PathBuf,
    expired: bool,
    exists: bool,
    fingerprint: Vec<Stamp>,
}

pub async fn run_monitor(app: Arc<App>, mut shutdown: watch::Receiver<bool>) {
    let mut interval = tokio::time::interval(TICK);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = interval.tick() => {}
            _ = shutdown.changed() => return,
        }
        if app.repos.watched.lock().is_empty() {
            app.repos.baselines.lock().clear();
            continue;
        }
        let inputs: Vec<(WorktreeId, Watch)> = app
            .repos
            .watched
            .lock()
            .iter()
            .map(|(id, watch)| {
                (
                    *id,
                    Watch {
                        path: watch.path.clone(),
                        git_dir: watch.git_dir.clone(),
                        common_dir: watch.common_dir.clone(),
                        project_id: watch.project_id,
                        repository_id: watch.repository_id,
                        requested: watch.requested,
                        fingerprint: None,
                        exists: None,
                        activity: watch.activity,
                        signalled: watch.signalled,
                    },
                )
            })
            .collect();
        let sampled = tokio::task::spawn_blocking(move || {
            let mut common: HashMap<RepositoryId, PathBuf> = HashMap::new();
            let samples: Vec<Sample> = inputs
                .into_iter()
                .map(|(id, watch)| {
                    common.insert(watch.repository_id, watch.common_dir.clone());
                    let (exists, fingerprint) = worktree_fingerprint(&watch);
                    Sample {
                        id,
                        project_id: watch.project_id,
                        repository_id: watch.repository_id,
                        path: watch.path,
                        expired: watch.requested.elapsed() > WATCH_FOR,
                        exists,
                        fingerprint,
                    }
                })
                .collect();
            let repositories: Vec<(RepositoryId, Vec<Stamp>)> = common
                .into_iter()
                .map(|(id, dir)| (id, repository_fingerprint(&dir)))
                .collect();
            (samples, repositories)
        })
        .await;
        let Ok((samples, repository_samples)) = sampled else {
            continue;
        };
        let sessions = app.database.list_sessions().await.unwrap_or_default();
        let mut keep: HashSet<WorktreeId> = HashSet::new();
        let mut activity: HashMap<WorktreeId, i64> = HashMap::new();
        for sample in &samples {
            let mut pinned = false;
            for session in sessions
                .iter()
                .filter(|session| runs_in(session, sample.id, &sample.path))
            {
                if let Some(last) = app.sessions.last_output(session.id) {
                    pinned = true;
                    let latest = activity.entry(sample.id).or_insert(last);
                    *latest = (*latest).max(last);
                }
            }
            if pinned {
                keep.insert(sample.id);
            }
        }
        let now = now_ms();
        let mut events = Vec::new();
        {
            let mut watched = app.repos.watched.lock();
            for sample in &samples {
                if sample.expired && !keep.contains(&sample.id) {
                    watched.remove(&sample.id);
                    continue;
                }
                let Some(watch) = watched.get_mut(&sample.id) else {
                    continue;
                };
                if watch.exists.is_some_and(|exists| exists != sample.exists) {
                    events.push(Event::WorktreeUpdated {
                        worktree_id: sample.id,
                        project_id: sample.project_id,
                        repository_id: sample.repository_id,
                    });
                }
                let mut changed = watch
                    .fingerprint
                    .as_ref()
                    .is_some_and(|previous| *previous != sample.fingerprint);
                if let Some(&latest) = activity.get(&sample.id)
                    && latest > watch.activity
                    && (now - latest >= QUIET_MS || watch.signalled.elapsed() >= ACTIVITY_EVERY)
                {
                    watch.activity = latest;
                    watch.signalled = Instant::now();
                    changed = true;
                }
                if changed {
                    events.push(Event::GitStatusChanged {
                        worktree_id: sample.id,
                        project_id: sample.project_id,
                    });
                }
                watch.exists = Some(sample.exists);
                watch.fingerprint = Some(sample.fingerprint.clone());
            }
        }
        {
            let active: HashSet<RepositoryId> =
                repository_samples.iter().map(|(id, _)| *id).collect();
            let mut baselines = app.repos.baselines.lock();
            baselines.retain(|id, _| active.contains(id));
            for (id, fingerprint) in repository_samples {
                if baselines
                    .insert(id, fingerprint.clone())
                    .is_some_and(|previous| previous != fingerprint)
                {
                    events.push(Event::RepositoryUpdated { repository_id: id });
                }
            }
        }
        for event in events {
            if let Event::GitStatusChanged { worktree_id, .. } = &event {
                app.repos.statuses.lock().remove(worktree_id);
            }
            announce(&app, event);
        }
    }
}
