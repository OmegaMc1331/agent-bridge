mod activity;
pub mod events;
mod handlers;
pub mod notifications;
mod resources;

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock, Weak};
use std::time::{Duration, Instant};

use bridge_core::model::{
    ProfileId, ProjectId, RepositoryId, Session, SessionId, Worktree, WorktreeId, now_ms,
};
use bridge_core::preferences::SupervisionPreferences;
use bridge_core::supervision::{
    EventKind, EventPayload, Execution, ExecutionState, MAX_DETAIL_CHARS, Notification, StopReason,
    SupervisionEvent, bounded, program_name,
};
use bridge_storage::{BACKGROUND_PATIENCE, Database, REQUEST_PATIENCE};
use parking_lot::{Mutex, RwLock};
use serde::Serialize;
use tokio::sync::{Notify, broadcast, mpsc, watch};
use uuid::Uuid;

use crate::App;
use crate::views::Event;
use events::{Subject, event};

pub use activity::{TerminalActivity, run_activity};
pub use events::{Subject as EventSubject, event as new_event};
pub use handlers::*;
pub use resources::run_sampler;

const JOURNAL_CAPACITY: usize = 4096;
const BATCH: usize = 256;
const ESSENTIAL_OVERFLOW: usize = 1024;
const EARLY_UNREAD: Duration = Duration::from_secs(10);
const TRIM_EVERY: Duration = Duration::from_secs(300);
const TRIM_BATCH: i64 = 2000;
const MAX_EVENTS: i64 = 50_000;
const MAX_NOTIFICATIONS: i64 = 5_000;
const MAX_EXECUTIONS: i64 = 10_000;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Default)]
struct Counters {
    offered: AtomicU64,
    persisted: AtomicU64,
    dropped: AtomicU64,
    overflowed: AtomicU64,
    lost: AtomicU64,
    notifications: AtomicU64,
    deduplicated: AtomicU64,
    trimmed: AtomicU64,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct JournalStats {
    pub capacity: usize,
    pub pending: usize,
    pub overflow_capacity: usize,
    pub overflow_pending: usize,
    pub offered: u64,
    pub persisted: u64,
    pub dropped: u64,
    pub overflowed: u64,
    pub lost: u64,
    pub notifications: u64,
    pub deduplicated: u64,
    pub trimmed: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Observed {
    oid: Option<String>,
    branch: Option<String>,
    counts: (u64, u64, u64, u64),
}

// A run is one process started for a session; a restart starts a new run of
// the same session. Runs are kept per runtime instance, so the end of an old
// run that arrives after a restart closes the old run, not the new one.
type RunKey = (SessionId, u64);

pub struct Supervision {
    database: Database,
    events: broadcast::Sender<Event>,
    journal: mpsc::Sender<SupervisionEvent>,
    overflow: Mutex<VecDeque<SupervisionEvent>>,
    overflow_ready: Notify,
    counters: Arc<Counters>,
    unreported: AtomicU64,
    preferences: RwLock<SupervisionPreferences>,
    rules: notifications::Rules,
    profiles: Mutex<HashMap<SessionId, Option<ProfileId>>>,
    runs: Mutex<HashMap<RunKey, Execution>>,
    stop_reasons: Mutex<HashMap<RunKey, StopReason>>,
    early_unread: Mutex<HashMap<SessionId, Instant>>,
    observed: Mutex<HashMap<WorktreeId, Observed>>,
    pub(crate) activity: activity::Tracker,
    resources: resources::Resources,
    busy: watch::Sender<usize>,
    app: OnceLock<Weak<App>>,
}

impl Supervision {
    pub fn new(
        database: Database,
        events: broadcast::Sender<Event>,
    ) -> (Arc<Self>, mpsc::Receiver<SupervisionEvent>) {
        let (journal, receiver) = mpsc::channel(JOURNAL_CAPACITY);
        let supervision = Arc::new(Self {
            database,
            events,
            journal,
            overflow: Mutex::new(VecDeque::new()),
            overflow_ready: Notify::new(),
            counters: Arc::default(),
            unreported: AtomicU64::new(0),
            preferences: RwLock::new(SupervisionPreferences::default()),
            rules: notifications::Rules::default(),
            profiles: Mutex::new(HashMap::new()),
            runs: Mutex::new(HashMap::new()),
            stop_reasons: Mutex::new(HashMap::new()),
            early_unread: Mutex::new(HashMap::new()),
            observed: Mutex::new(HashMap::new()),
            activity: activity::Tracker::default(),
            resources: resources::Resources::default(),
            busy: watch::Sender::new(0),
            app: OnceLock::new(),
        });
        (supervision, receiver)
    }

    pub fn attach(&self, app: &Arc<App>) {
        let _ = self.app.set(Arc::downgrade(app));
    }

    fn app(&self) -> Option<Arc<App>> {
        self.app.get().and_then(Weak::upgrade)
    }

    pub async fn load(&self) {
        match self.database.load_preferences().await {
            Ok(preferences) => *self.preferences.write() = preferences.supervision,
            Err(error) => tracing::warn!(%error, "could not read the supervision preferences"),
        }
        let defaults = notifications::default_rules();
        let groups = [
            (
                bridge_storage::RULES_SEEDED,
                &defaults[..notifications::AGENT_RULES.start],
            ),
            (
                bridge_storage::AGENT_RULES_SEEDED,
                &defaults[notifications::AGENT_RULES],
            ),
        ];
        for (marker, rules) in groups {
            match self.database.seed_rules(marker, rules).await {
                Ok(true) => {
                    tracing::info!(count = rules.len(), "default notification rules created")
                }
                Ok(false) => {}
                Err(error) => {
                    tracing::warn!(%error, "could not create the default notification rules");
                }
            }
        }
        self.reload_rules().await;
    }

    pub async fn reload_rules(&self) {
        match self.database.list_rules().await {
            Ok(rules) => self.rules.replace(rules),
            Err(error) => tracing::warn!(%error, "could not read the notification rules"),
        }
    }

    pub fn set_preferences(&self, preferences: SupervisionPreferences) {
        if !preferences.resource_sampling {
            self.resources.clear();
        }
        *self.preferences.write() = preferences;
    }

    pub fn preferences(&self) -> SupervisionPreferences {
        self.preferences.read().clone()
    }

    // Events that are not essential never wait: when the journal is full they
    // are counted, and one `events_dropped` event later reports how many.
    pub fn offer(&self, event: SupervisionEvent) {
        self.counters.offered.fetch_add(1, Ordering::Relaxed);
        if event.kind.essential() {
            self.offer_essential(event);
            return;
        }
        match self.journal.try_send(event) {
            Ok(()) => {}
            Err(mpsc::error::TrySendError::Full(_)) => {
                self.counters.dropped.fetch_add(1, Ordering::Relaxed);
                self.unreported.fetch_add(1, Ordering::Relaxed);
            }
            Err(mpsc::error::TrySendError::Closed(_)) => {
                self.counters.lost.fetch_add(1, Ordering::Relaxed);
            }
        }
    }

    // An essential event that finds the journal full waits in a bounded
    // overflow that the journal writer drains. Once one waits there, the next
    // essential events queue behind it, so they are saved in the order they
    // happened. Nothing here waits, so no caller and no task is held up.
    fn offer_essential(&self, event: SupervisionEvent) {
        let mut overflow = self.overflow.lock();
        let event = if overflow.is_empty() {
            match self.journal.try_send(event) {
                Ok(()) => return,
                Err(mpsc::error::TrySendError::Full(event)) => event,
                Err(mpsc::error::TrySendError::Closed(_)) => {
                    self.counters.lost.fetch_add(1, Ordering::Relaxed);
                    return;
                }
            }
        } else {
            event
        };
        if overflow.len() >= ESSENTIAL_OVERFLOW {
            drop(overflow);
            self.counters.lost.fetch_add(1, Ordering::Relaxed);
            tracing::warn!("a supervision event was lost: the journal and its overflow are full");
            return;
        }
        overflow.push_back(event);
        drop(overflow);
        self.counters.overflowed.fetch_add(1, Ordering::Relaxed);
        self.overflow_ready.notify_one();
    }

    fn take_overflow(&self, batch: &mut Vec<SupervisionEvent>) {
        let mut overflow = self.overflow.lock();
        while batch.len() < BATCH {
            match overflow.pop_front() {
                Some(event) => batch.push(event),
                None => break,
            }
        }
    }

    pub fn stats(&self) -> JournalStats {
        JournalStats {
            capacity: JOURNAL_CAPACITY,
            pending: JOURNAL_CAPACITY - self.journal.capacity(),
            overflow_capacity: ESSENTIAL_OVERFLOW,
            overflow_pending: self.overflow.lock().len(),
            offered: self.counters.offered.load(Ordering::Relaxed),
            persisted: self.counters.persisted.load(Ordering::Relaxed),
            dropped: self.counters.dropped.load(Ordering::Relaxed),
            overflowed: self.counters.overflowed.load(Ordering::Relaxed),
            lost: self.counters.lost.load(Ordering::Relaxed),
            notifications: self.counters.notifications.load(Ordering::Relaxed),
            deduplicated: self.counters.deduplicated.load(Ordering::Relaxed),
            trimmed: self.counters.trimmed.load(Ordering::Relaxed),
        }
    }

    // Waits until every queued event is saved, for the end of a daemon run.
    pub async fn flush(&self, limit: Duration) -> bool {
        let deadline = tokio::time::Instant::now() + limit;
        loop {
            let queued =
                self.journal.capacity() < JOURNAL_CAPACITY || !self.overflow.lock().is_empty();
            if !queued && *self.busy.borrow() == 0 {
                return true;
            }
            if tokio::time::Instant::now() >= deadline {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    pub fn current_execution(&self, session: SessionId) -> Option<Execution> {
        self.runs
            .lock()
            .iter()
            .filter(|((id, _), _)| *id == session)
            .max_by_key(|((_, instance), _)| *instance)
            .map(|(_, execution)| execution.clone())
    }

    fn running(&self) -> Vec<(RunKey, Execution)> {
        self.runs
            .lock()
            .iter()
            .map(|(key, execution)| (*key, execution.clone()))
            .collect()
    }

    fn profile_of(&self, session: Option<SessionId>) -> Option<ProfileId> {
        session.and_then(|id| self.profiles.lock().get(&id).cloned().flatten())
    }

    pub async fn launched(
        &self,
        session: &Session,
        outcome: Result<(u32, u64), &str>,
        restarted: bool,
        execution_id: Uuid,
    ) {
        let number = match self
            .database
            .retrying("number a run", REQUEST_PATIENCE, || {
                self.database.next_execution_number(session.id)
            })
            .await
        {
            Ok(number) => number,
            Err(error) => {
                tracing::warn!(session = %session.id, %error, "could not number the run");
                return;
            }
        };
        let launch = &session.launch_configuration;
        let now = now_ms();
        let mut execution = Execution {
            id: execution_id,
            session_id: session.id,
            number,
            session_name: session.name.clone(),
            project_id: Some(session.project_id),
            repository_id: session.repository_id,
            worktree_id: session.worktree_id,
            worktree_path: session.worktree_id.map(|_| session.cwd.clone()),
            branch: None,
            profile_id: launch.profile_id.clone(),
            profile_name: launch.profile_name.clone(),
            program: program_name(&launch.command),
            process_id: None,
            state: ExecutionState::Running,
            stop_reason: None,
            exit_code: None,
            exit_signal: None,
            error: None,
            started_at: session.started_at.unwrap_or(now),
            ended_at: None,
        };
        self.profiles
            .lock()
            .insert(session.id, launch.profile_id.clone());
        let subject = Subject::of_execution(&execution);
        if restarted {
            self.offer(event(
                EventKind::SessionRestarted,
                subject.clone(),
                EventPayload::None,
            ));
        }
        let mut early_unread = false;
        let recorded = match outcome {
            Ok((pid, instance)) => {
                execution.process_id = Some(pid);
                {
                    let mut runs = self.runs.lock();
                    runs.insert((session.id, instance), execution.clone());
                    early_unread = self
                        .early_unread
                        .lock()
                        .remove(&session.id)
                        .is_some_and(|at| at.elapsed() < EARLY_UNREAD);
                }
                event(
                    EventKind::SessionStarted,
                    subject,
                    EventPayload::Started {
                        program: execution.program.clone(),
                        number,
                    },
                )
            }
            Err(reason) => {
                let reason = bounded(reason, MAX_DETAIL_CHARS);
                execution.state = ExecutionState::Failed;
                execution.stop_reason = Some(StopReason::LaunchFailed);
                execution.error = Some(reason.clone());
                execution.ended_at = Some(now);
                event(
                    EventKind::SessionFailed,
                    subject,
                    EventPayload::LaunchFailed { reason },
                )
            }
        };
        if let Err(error) = self
            .database
            .retrying("record a run", REQUEST_PATIENCE, || {
                self.database.insert_execution(&execution)
            })
            .await
        {
            tracing::warn!(session = %session.id, %error, "could not record the run");
        }
        self.offer(recorded);
        if early_unread {
            self.offer(event(
                EventKind::TerminalUnread,
                Subject::of_execution(&execution),
                EventPayload::None,
            ));
        }
        if execution.state == ExecutionState::Running
            && let Some(worktree) = execution.worktree_id
        {
            self.note_branch(execution.id, worktree);
        }
    }

    fn note_branch(&self, execution: Uuid, worktree: WorktreeId) {
        let Some(app) = self.app() else { return };
        tokio::spawn(async move {
            let Ok(Some(tree)) = app.database.get_worktree(worktree).await else {
                return;
            };
            // The working tree is watched from the start of the run, so the
            // changes its program makes are noticed without a client asking.
            if app.repos.supported()
                && let Ok(Some(repository)) = app.database.get_repository(tree.repository_id).await
            {
                app.repos.watch(&tree, &repository.common_dir);
            }
            let Some(observed) = observe_status(&app, &tree).await else {
                return;
            };
            let Some(branch) = observed.branch else {
                return;
            };
            if let Err(error) = app.database.set_execution_branch(execution, &branch).await {
                tracing::debug!(%error, "could not record the branch of a run");
            }
            if let Some(current) = app
                .supervision
                .runs
                .lock()
                .values_mut()
                .find(|current| current.id == execution)
            {
                current.branch = Some(branch);
            }
        });
    }

    pub async fn stop_requested(&self, session: SessionId, instance: u64, reason: StopReason) {
        self.stop_reasons.lock().insert((session, instance), reason);
        let execution = self.runs.lock().get(&(session, instance)).cloned();
        if reason == StopReason::UserStop
            && let Some(execution) = execution
        {
            self.offer(event(
                EventKind::SessionStopping,
                Subject::of_execution(&execution),
                EventPayload::None,
            ));
        }
    }

    pub fn shutting_down(&self) {
        let keys: Vec<RunKey> = self.runs.lock().keys().copied().collect();
        let mut reasons = self.stop_reasons.lock();
        for key in keys {
            reasons.entry(key).or_insert(StopReason::DaemonShutdown);
        }
    }

    pub async fn exited(
        &self,
        session: SessionId,
        instance: u64,
        code: Option<i64>,
        signal: Option<String>,
        ended_at: i64,
    ) {
        let key = (session, instance);
        let reason = self
            .stop_reasons
            .lock()
            .remove(&key)
            .unwrap_or(StopReason::ProcessExit);
        self.activity.forget(key);
        self.resources.forget(key);
        let Some(mut execution) = self.runs.lock().remove(&key) else {
            return;
        };
        execution.state = ExecutionState::Exited;
        execution.stop_reason = Some(reason);
        execution.exit_code = code;
        execution.exit_signal.clone_from(&signal);
        execution.ended_at = Some(ended_at);
        if let Err(error) = self
            .database
            .retrying("record the end of a run", BACKGROUND_PATIENCE, || {
                self.database.finish_execution(&execution)
            })
            .await
        {
            tracing::warn!(session = %session, %error, "could not record the end of a run");
        }
        self.offer(event(
            EventKind::SessionExited,
            Subject::of_execution(&execution),
            EventPayload::Exit {
                code,
                signal,
                reason,
            },
        ));
    }

    pub fn forget_session(&self, session: SessionId) {
        self.profiles.lock().remove(&session);
        self.early_unread.lock().remove(&session);
    }

    // Runs a previous daemon left marked as running ended unobserved.
    pub async fn reconcile(&self) {
        match self.database.interrupt_running_executions().await {
            Ok(executions) => {
                for execution in executions {
                    self.offer(event(
                        EventKind::SessionInterrupted,
                        Subject::of_execution(&execution),
                        EventPayload::None,
                    ));
                }
            }
            Err(error) => {
                tracing::warn!(%error, "could not reconcile the runs of a previous daemon");
            }
        }
    }

    // A program can print before its run is recorded; that unread output is
    // reported when the run is.
    pub fn unread(&self, session: SessionId) {
        let execution = {
            let runs = self.runs.lock();
            let current = runs
                .iter()
                .filter(|((id, _), _)| *id == session)
                .max_by_key(|((_, instance), _)| *instance)
                .map(|(_, execution)| execution.clone());
            if current.is_none() {
                self.early_unread.lock().insert(session, Instant::now());
            }
            current
        };
        if let Some(execution) = execution {
            self.offer(event(
                EventKind::TerminalUnread,
                Subject::of_execution(&execution),
                EventPayload::None,
            ));
        }
    }

    fn watched(&self, worktree: WorktreeId) -> bool {
        self.runs
            .lock()
            .values()
            .any(|execution| execution.worktree_id == Some(worktree))
            || self.observed.lock().contains_key(&worktree)
    }

    // Repository events, from the monitor and from operations. A change the
    // monitor suspects is read back from Git before anything is recorded. Git
    // changes name the working tree, never an agent: several programs can
    // write to one working tree.
    pub fn repository_event(&self, happened: &Event) {
        let Some(app) = self.app() else { return };
        match happened {
            Event::GitStatusChanged { worktree_id, .. } if self.watched(*worktree_id) => {
                let worktree_id = *worktree_id;
                tokio::spawn(async move {
                    if let Ok(Some(tree)) = app.database.get_worktree(worktree_id).await {
                        observe_status(&app, &tree).await;
                    }
                });
            }
            Event::WorktreeCreated {
                worktree_id,
                project_id,
                repository_id,
            } => {
                let (worktree_id, project_id, repository_id) =
                    (*worktree_id, *project_id, *repository_id);
                tokio::spawn(async move {
                    let name = app
                        .database
                        .get_worktree(worktree_id)
                        .await
                        .ok()
                        .flatten()
                        .map(|tree| tree.name);
                    app.supervision.offer(worktree_event(
                        EventKind::WorktreeCreated,
                        worktree_id,
                        project_id,
                        repository_id,
                        name,
                    ));
                });
            }
            Event::WorktreeRemoved {
                worktree_id,
                project_id,
                repository_id,
                name,
            } => {
                self.observed.lock().remove(worktree_id);
                // The row is gone: the name comes with the announcement.
                app.supervision.offer(worktree_event(
                    EventKind::WorktreeRemoved,
                    *worktree_id,
                    *project_id,
                    *repository_id,
                    name.clone(),
                ));
            }
            Event::WorktreeUpdated { worktree_id, .. } if self.watched(*worktree_id) => {
                let worktree_id = *worktree_id;
                tokio::spawn(async move {
                    let Ok(Some(tree)) = app.database.get_worktree(worktree_id).await else {
                        return;
                    };
                    app.supervision.check_present(&tree);
                });
            }
            Event::GitOperationFailed {
                operation_id,
                kind,
                project_id,
                repository_id,
                worktree_id,
                code,
            } => self.offer(event(
                EventKind::GitOperationFailed,
                Subject {
                    project_id: Some(*project_id),
                    repository_id: Some(*repository_id),
                    worktree_id: *worktree_id,
                    ..Subject::default()
                },
                EventPayload::GitOperation {
                    operation_id: *operation_id,
                    operation: kind.as_str().to_owned(),
                    code: bounded(code, 64),
                },
            )),
            _ => {}
        }
    }

    // A working tree a run uses that disappears is reported once, until it
    // is back.
    fn check_present(&self, tree: &Worktree) {
        let missing = !std::path::Path::new(&tree.path).is_dir();
        if !self.activity.note_missing(tree.id, missing) || !missing {
            return;
        }
        self.offer(event(
            EventKind::WorktreeMissing,
            Subject {
                project_id: Some(tree.project_id),
                repository_id: Some(tree.repository_id),
                worktree_id: Some(tree.id),
                name: Some(tree.name.clone()),
                ..Subject::default()
            },
            EventPayload::None,
        ));
    }

    fn compare(&self, tree: &Worktree, now: &Observed) -> Vec<SupervisionEvent> {
        let previous = self.observed.lock().insert(tree.id, now.clone());
        let Some(previous) = previous else {
            return Vec::new();
        };
        let subject = Subject {
            project_id: Some(tree.project_id),
            repository_id: Some(tree.repository_id),
            worktree_id: Some(tree.id),
            name: Some(tree.name.clone()),
            ..Subject::default()
        };
        let mut found = Vec::new();
        if previous.branch != now.branch {
            found.push(event(
                EventKind::GitBranchChanged,
                subject.clone(),
                EventPayload::GitBranch {
                    from: previous.branch.clone(),
                    to: now.branch.clone(),
                },
            ));
        }
        if previous.oid != now.oid {
            found.push(event(
                EventKind::GitHeadChanged,
                subject.clone(),
                EventPayload::GitHead {
                    from: previous.oid.clone(),
                    to: now.oid.clone(),
                },
            ));
        }
        if previous.counts != now.counts {
            let (staged, unstaged, untracked, conflicted) = now.counts;
            found.push(event(
                EventKind::GitStatusChanged,
                subject,
                EventPayload::GitStatus {
                    staged,
                    unstaged,
                    untracked,
                    conflicted,
                },
            ));
        }
        found
    }

    fn forget_worktrees(&self, keep: &[WorktreeId]) {
        self.observed.lock().retain(|id, _| keep.contains(id));
    }
}

// Status reads go through the shared Git reads at background priority, so
// supervision never adds a Git process a client's read already started.
fn worktree_event(
    kind: EventKind,
    worktree_id: WorktreeId,
    project_id: ProjectId,
    repository_id: RepositoryId,
    name: Option<String>,
) -> SupervisionEvent {
    event(
        kind,
        Subject {
            project_id: Some(project_id),
            repository_id: Some(repository_id),
            worktree_id: Some(worktree_id),
            name,
            ..Subject::default()
        },
        EventPayload::None,
    )
}

async fn observe_status(app: &Arc<App>, tree: &Worktree) -> Option<Observed> {
    let shared = crate::repos::shared_status(
        app,
        tree,
        crate::repos::SHARED_FRESH,
        bridge_git::Priority::Background,
    )
    .await
    .ok()?;
    let view = &shared.value;
    let count = |value: usize| u64::try_from(value).unwrap_or(u64::MAX);
    let observed = Observed {
        oid: view.oid.clone(),
        branch: view.branch.clone(),
        counts: (
            count(view.staged),
            count(view.unstaged),
            count(view.untracked),
            count(view.conflicted),
        ),
    };
    for found in app.supervision.compare(tree, &observed) {
        app.supervision.offer(found);
    }
    Some(observed)
}

pub async fn run_journal(
    app: Arc<App>,
    mut receiver: mpsc::Receiver<SupervisionEvent>,
    mut shutdown: watch::Receiver<bool>,
) {
    let mut trim = tokio::time::interval(TRIM_EVERY);
    trim.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut batch = Vec::with_capacity(BATCH);
    let supervision = &app.supervision;
    loop {
        tokio::select! {
            received = receiver.recv() => match received {
                Some(first) => batch.push(first),
                None => return,
            },
            () = supervision.overflow_ready.notified() => {}
            _ = trim.tick() => {
                trim_supervision(&app).await;
                continue;
            }
            changed = shutdown.changed() => {
                if changed.is_err() {
                    return;
                }
                continue;
            }
        }
        supervision.busy.send_modify(|busy| *busy += 1);
        while batch.len() < BATCH {
            match receiver.try_recv() {
                Ok(next) => batch.push(next),
                Err(_) => break,
            }
        }
        supervision.take_overflow(&mut batch);
        let dropped = supervision.unreported.swap(0, Ordering::Relaxed);
        if dropped > 0 {
            batch.push(event(
                EventKind::EventsDropped,
                Subject::default(),
                EventPayload::Dropped { count: dropped },
            ));
        }
        if !batch.is_empty() {
            save(supervision, &mut batch).await;
        }
        supervision.busy.send_modify(|busy| *busy -= 1);
    }
}

// Events and the notifications their rules ask for are saved in one
// transaction, so an interruption leaves both or neither. Clients hear of them
// only after the commit; one that misses the announcement reads them again
// from the journal when it reconnects.
async fn save(supervision: &Supervision, batch: &mut Vec<SupervisionEvent>) {
    let desktop = supervision.preferences.read().desktop_notifications;
    let mut decided: u64;
    // A busy database is waited out: the batch is kept, and events offered
    // meanwhile wait in the bounded channel and its overflow.
    let mut attempts = bridge_storage::Attempts::new(BACKGROUND_PATIENCE);
    let saved = loop {
        decided = 0;
        let saved = supervision
            .database
            .insert_journal(batch, |recorded| {
                let profile = supervision.profile_of(recorded.session_id);
                let decision = supervision
                    .rules
                    .decide(recorded, profile.as_ref(), desktop)?;
                decided += 1;
                Some((decision.notification, decision.dedupe_key))
            })
            .await;
        let error = match saved {
            Ok(created) => break Ok(created),
            Err(error) => error,
        };
        if !supervision
            .database
            .again("save supervision events", &mut attempts, &error)
            .await
        {
            break Err(error);
        }
    };
    match saved {
        Ok(created) => {
            let counters = &supervision.counters;
            counters
                .persisted
                .fetch_add(batch.len() as u64, Ordering::Relaxed);
            counters
                .notifications
                .fetch_add(created.len() as u64, Ordering::Relaxed);
            counters
                .deduplicated
                .fetch_add(decided - created.len() as u64, Ordering::Relaxed);
            let mut created: HashMap<Uuid, Notification> = created
                .into_iter()
                .filter_map(|notification| Some((notification.event_id?, notification)))
                .collect();
            for recorded in batch.drain(..) {
                if let Some(notification) = created.remove(&recorded.id) {
                    let _ = supervision.events.send(Event::NotificationCreated {
                        notification: Box::new(notification),
                    });
                }
                let _ = supervision.events.send(Event::Supervision {
                    event: Box::new(recorded),
                });
            }
        }
        Err(error) => {
            tracing::warn!(%error, count = batch.len(), "could not save supervision events");
            supervision
                .counters
                .lost
                .fetch_add(batch.len() as u64, Ordering::Relaxed);
            batch.clear();
        }
    }
}

async fn trim_supervision(app: &Arc<App>) {
    let days = i64::from(app.supervision.preferences.read().retention_days);
    let older_than = now_ms() - days * DAY_MS;
    loop {
        let trimmed = app
            .supervision
            .database
            .trim_supervision(
                older_than,
                MAX_EVENTS,
                MAX_NOTIFICATIONS,
                MAX_EXECUTIONS,
                TRIM_BATCH,
            )
            .await;
        match trimmed {
            Ok(trimmed) => {
                let total = trimmed.events + trimmed.notifications + trimmed.executions;
                app.supervision
                    .counters
                    .trimmed
                    .fetch_add(total, Ordering::Relaxed);
                if total == 0 {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            Err(error) => {
                tracing::warn!(%error, "could not remove old supervision records");
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn supervision() -> (
        Arc<Supervision>,
        mpsc::Receiver<SupervisionEvent>,
        tempfile::TempDir,
    ) {
        let dir = tempfile::tempdir().expect("directory");
        let database = Database::open(&dir.path().join("agent-bridge.db"))
            .await
            .expect("database");
        let (events, _) = broadcast::channel(16);
        let (supervision, receiver) = Supervision::new(database, events);
        (supervision, receiver, dir)
    }

    fn git_change() -> SupervisionEvent {
        event(
            EventKind::GitStatusChanged,
            Subject::default(),
            EventPayload::GitStatus {
                staged: 0,
                unstaged: 1,
                untracked: 0,
                conflicted: 0,
            },
        )
    }

    #[tokio::test]
    async fn sup22_a_full_journal_drops_activity_but_keeps_lifecycle_transitions() {
        let (supervision, receiver, _dir) = supervision().await;
        for _ in 0..JOURNAL_CAPACITY + 500 {
            supervision.offer(git_change());
        }
        let stats = supervision.stats();
        assert_eq!(stats.pending, JOURNAL_CAPACITY, "the queue is bounded");
        assert_eq!(stats.dropped, 500);
        assert_eq!(supervision.unreported.load(Ordering::Relaxed), 500);
        let exit = event(
            EventKind::SessionExited,
            Subject::default(),
            EventPayload::Exit {
                code: Some(1),
                signal: None,
                reason: StopReason::ProcessExit,
            },
        );
        let id = exit.id;
        supervision.offer(exit);
        let stats = supervision.stats();
        assert_eq!(stats.dropped, 500, "an exit is never dropped");
        assert_eq!(stats.overflow_pending, 1, "it waits in the overflow");
        let mut batch = Vec::new();
        supervision.take_overflow(&mut batch);
        assert_eq!(batch.iter().map(|event| event.id).collect::<Vec<_>>(), [id]);
        assert_eq!(receiver.len(), JOURNAL_CAPACITY);
        assert_eq!(supervision.stats().lost, 0);
    }

    fn exit(code: i64) -> SupervisionEvent {
        event(
            EventKind::SessionExited,
            Subject::default(),
            EventPayload::Exit {
                code: Some(code),
                signal: None,
                reason: StopReason::ProcessExit,
            },
        )
    }

    #[tokio::test]
    async fn f01_essential_events_beyond_the_overflow_are_counted_not_queued_in_tasks() {
        let (supervision, mut receiver, _dir) = supervision().await;
        for _ in 0..JOURNAL_CAPACITY {
            supervision.offer(git_change());
        }
        let tasks = tokio::runtime::Handle::current()
            .metrics()
            .num_alive_tasks();
        let offered = ESSENTIAL_OVERFLOW + 976;
        let exits: Vec<SupervisionEvent> = (0..offered).map(|code| exit(code as i64)).collect();
        let ids: Vec<Uuid> = exits.iter().map(|event| event.id).collect();
        for exit in exits {
            supervision.offer(exit);
        }
        assert_eq!(
            tokio::runtime::Handle::current()
                .metrics()
                .num_alive_tasks(),
            tasks,
            "waiting essential events hold no task"
        );
        let stats = supervision.stats();
        assert_eq!(stats.pending, JOURNAL_CAPACITY);
        assert_eq!(stats.overflow_pending, ESSENTIAL_OVERFLOW);
        assert_eq!(stats.overflowed, ESSENTIAL_OVERFLOW as u64);
        assert_eq!(stats.lost, 976, "what does not fit is counted as lost");
        assert_eq!(stats.dropped, 0);

        let mut first = Vec::new();
        supervision.take_overflow(&mut first);
        assert_eq!(first.len(), BATCH);
        let mut saved: Vec<Uuid> = first.into_iter().map(|event| event.id).collect();
        receiver.recv().await.expect("room for one");
        let late = exit(-1);
        let late_id = late.id;
        supervision.offer(late);
        assert_eq!(
            receiver.len(),
            JOURNAL_CAPACITY - 1,
            "with events waiting in the overflow, a new essential event queues behind them"
        );
        loop {
            let mut batch = Vec::new();
            supervision.take_overflow(&mut batch);
            if batch.is_empty() {
                break;
            }
            assert!(batch.len() <= BATCH);
            saved.extend(batch.into_iter().map(|event| event.id));
        }
        let mut expected = ids[..ESSENTIAL_OVERFLOW].to_vec();
        expected.push(late_id);
        assert_eq!(saved, expected, "essential events keep their order");
        assert_eq!(supervision.stats().overflow_pending, 0);
    }
}
