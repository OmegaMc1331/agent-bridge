use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use bridge_core::launch;
use bridge_core::model::{
    AgentProfile, LaunchConfiguration, Project, Session, SessionId, SessionStatus, now_ms,
};
use bridge_core::runtime::{RuntimeExit, SessionRuntime, Supervisor};
use bridge_core::supervision::StopReason;
use bridge_core::terminal::TerminalSize;
use bridge_core::validate;
use bridge_storage::{BACKGROUND_PATIENCE, Database, REQUEST_PATIENCE};
use parking_lot::Mutex;
use tokio::sync::{OwnedMutexGuard, broadcast, watch};
use uuid::Uuid;

use crate::error::ApiError;
use crate::integrations::{self, Integrations};
use crate::repos::Placement;
use crate::supervision::Supervision;
use crate::views::{Event, SessionView};

const STOP_SETTLE: Duration = Duration::from_secs(3);
const SHUTDOWN_SETTLE: Duration = Duration::from_secs(10);
const ACTIVITY_COALESCE: Duration = Duration::from_millis(250);

pub struct Sessions {
    database: Database,
    supervisor: Arc<Supervisor>,
    events: broadcast::Sender<Event>,
    locks: Mutex<HashMap<SessionId, Arc<tokio::sync::Mutex<()>>>>,
    persisted: Mutex<HashMap<SessionId, u64>>,
    unread_after_exit: Mutex<HashSet<SessionId>>,
    supervision: Arc<Supervision>,
    integrations: Arc<Integrations>,
    data: PathBuf,
    port: u16,
}

impl Sessions {
    pub fn new(
        database: Database,
        supervisor: Arc<Supervisor>,
        events: broadcast::Sender<Event>,
        supervision: Arc<Supervision>,
        integrations: Arc<Integrations>,
        data: PathBuf,
        port: u16,
    ) -> Self {
        Self {
            database,
            supervisor,
            events,
            supervision,
            integrations,
            data,
            port,
            locks: Mutex::new(HashMap::new()),
            persisted: Mutex::new(HashMap::new()),
            unread_after_exit: Mutex::new(HashSet::new()),
        }
    }

    async fn guard(&self, id: SessionId) -> OwnedMutexGuard<()> {
        let lock = Arc::clone(self.locks.lock().entry(id).or_default());
        lock.lock_owned().await
    }

    pub fn view(&self, session: Session) -> SessionView {
        let runtime = self.supervisor.get(session.id);
        let unread = self.unread_after_exit.lock().contains(&session.id);
        SessionView::new(session, runtime.as_deref(), unread)
    }

    pub fn mark_seen(&self, id: SessionId) {
        tracing::debug!(session = %id, "output marked seen through the API");
        if let Some(runtime) = self.supervisor.get(id) {
            runtime.mark_seen();
        }
        if self.unread_after_exit.lock().remove(&id) {
            let _ = self
                .events
                .send(Event::SessionActivity { id, unread: false });
        }
    }

    fn forward_activity(&self, runtime: &SessionRuntime) {
        tokio::spawn(announce_activity(
            runtime.id(),
            runtime.subscribe_unread(),
            runtime.unread_announcement(),
            self.events.clone(),
        ));
    }

    fn publish(&self, session: &Session) {
        let _ = self.events.send(Event::SessionUpdated {
            session: Box::new(self.view(session.clone())),
        });
    }

    async fn load(&self, id: SessionId) -> Result<Session, ApiError> {
        self.database
            .get_session(id)
            .await?
            .ok_or_else(|| ApiError::not_found("session"))
    }

    pub async fn create(
        &self,
        project: &Project,
        profile: &AgentProfile,
        name: Option<&str>,
        size: TerminalSize,
        placement: &Placement,
    ) -> Result<Session, ApiError> {
        let name = match name.filter(|name| !name.trim().is_empty()) {
            Some(name) => validate::display_name("name", name)?,
            None => self.default_name(project, profile).await?,
        };
        let now = now_ms();
        let mut session = Session {
            id: Uuid::new_v4(),
            project_id: project.id,
            agent_profile_id: Some(profile.id.clone()),
            name,
            launch_configuration: LaunchConfiguration::from_profile(profile),
            cwd: placement.cwd.clone(),
            repository_id: placement.repository_id,
            worktree_id: placement.worktree_id,
            status: SessionStatus::Starting,
            error: None,
            started_at: None,
            ended_at: None,
            exit_code: None,
            exit_signal: None,
            process_id: None,
            position: self.database.next_session_position(project.id).await?,
            created_at: now,
            updated_at: now,
        };
        let _guard = self.guard(session.id).await;
        self.database.save_session(&session).await?;
        self.launch(&mut session, size, false).await?;
        Ok(session)
    }

    async fn default_name(
        &self,
        project: &Project,
        profile: &AgentProfile,
    ) -> Result<String, ApiError> {
        let existing = self
            .database
            .list_sessions()
            .await?
            .into_iter()
            .filter(|session| {
                session.project_id == project.id
                    && session.agent_profile_id.as_deref() == Some(profile.id.as_str())
            })
            .count();
        Ok(format!("{} {}", profile.name, existing + 1))
    }

    async fn launch(
        &self,
        session: &mut Session,
        size: TerminalSize,
        restarted: bool,
    ) -> Result<(), ApiError> {
        let cwd = PathBuf::from(&session.cwd);
        let execution_id = Uuid::new_v4();
        let binding = if cwd.is_dir() {
            integrations::prepare(
                &self.integrations,
                &self.database,
                &self.data,
                self.port,
                session,
                execution_id,
            )
            .await
        } else {
            None
        };
        let outcome = if cwd.is_dir() {
            launch::spawn_spec(&session.launch_configuration, &cwd, session.id, size)
                .map_err(|error| launch::describe_error(&session.launch_configuration, &error))
                .map(|mut spec| {
                    if let Some(binding) = &binding {
                        binding.apply(&mut spec);
                    }
                    spec
                })
                .and_then(|spec| {
                    self.supervisor
                        .start(session.id, &spec)
                        .map_err(|error| error.to_string())
                })
        } else {
            Err(format!(
                "the working directory {} does not exist",
                cwd.display()
            ))
        };
        let now = now_ms();
        let started = match &outcome {
            Ok(runtime) => Ok((runtime.pid(), runtime.instance())),
            Err(message) => Err(message.clone()),
        };
        if let Some(binding) = &binding {
            match &started {
                Ok((_, instance)) => self
                    .integrations
                    .adapters
                    .bind(&binding.credential, *instance),
                Err(_) => self
                    .integrations
                    .adapters
                    .end_execution(binding.credential.execution_id),
            }
        }
        drop(binding);
        match outcome {
            Ok(runtime) => {
                tracing::info!(session = %session.id, pid = runtime.pid(), "session started");
                self.unread_after_exit.lock().remove(&session.id);
                self.forward_activity(&runtime);
                session.status = SessionStatus::Running;
                session.process_id = Some(runtime.pid());
                session.started_at = Some(runtime.started_at());
                session.error = None;
            }
            Err(message) => {
                tracing::info!(session = %session.id, %message, "session failed to start");
                session.status = SessionStatus::Failed;
                session.error = Some(message);
                session.ended_at = Some(now);
                session.process_id = None;
            }
        }
        session.updated_at = now;
        // The process is already started: its record waits out a busy database.
        self.database
            .retrying("record a started session", REQUEST_PATIENCE, || {
                self.database.save_session(session)
            })
            .await?;
        let started = started.as_ref().map(|run| *run).map_err(String::as_str);
        self.supervision
            .launched(session, started, restarted, execution_id)
            .await;
        self.publish(session);
        Ok(())
    }

    pub async fn stop(&self, id: SessionId) -> Result<Session, ApiError> {
        let guard = self.guard(id).await;
        let mut session = self.load(id).await?;
        let Some(runtime) = self
            .supervisor
            .get(id)
            .filter(|runtime| !runtime.is_exited())
        else {
            return Ok(session);
        };
        session.status = SessionStatus::Stopping;
        session.updated_at = now_ms();
        self.database.save_session(&session).await?;
        self.supervision
            .stop_requested(id, runtime.instance(), StopReason::UserStop)
            .await;
        self.publish(&session);
        let mut events = self.events.subscribe();
        runtime.terminate(self.supervisor.config().stop_grace).await;
        drop(guard);
        let _ = tokio::time::timeout(STOP_SETTLE, async {
            loop {
                match events.recv().await {
                    Ok(Event::SessionUpdated { session })
                        if session.session.id == id && !session.session.status.is_active() =>
                    {
                        return;
                    }
                    Err(broadcast::error::RecvError::Closed) => return,
                    _ => {}
                }
            }
        })
        .await;
        self.load(id).await
    }

    pub async fn restart(
        &self,
        id: SessionId,
        size: Option<TerminalSize>,
        placement: Option<&Placement>,
    ) -> Result<Session, ApiError> {
        let _guard = self.guard(id).await;
        let mut session = self.load(id).await?;
        if let Some(placement) = placement {
            let active = self
                .supervisor
                .get(id)
                .is_some_and(|runtime| !runtime.is_exited());
            if active && placement.worktree_id != session.worktree_id {
                return Err(ApiError::conflict(
                    "session_active",
                    "stop the session before moving it to another working tree",
                ));
            }
            session.cwd.clone_from(&placement.cwd);
            session.repository_id = placement.repository_id;
            session.worktree_id = placement.worktree_id;
        }
        let mut size = size;
        if let Some(runtime) = self.supervisor.get(id) {
            size = size.or(Some(runtime.view().size));
            if !runtime.is_exited() {
                session.status = SessionStatus::Stopping;
                session.updated_at = now_ms();
                self.database.save_session(&session).await?;
                self.supervision
                    .stop_requested(id, runtime.instance(), StopReason::Restart)
                    .await;
                self.publish(&session);
                Arc::clone(&runtime)
                    .terminate(self.supervisor.config().stop_grace)
                    .await;
            }
            self.supervisor.remove(id, runtime.instance());
        }
        self.database
            .retrying(
                "clear the terminal of a restarted session",
                REQUEST_PATIENCE,
                || self.database.delete_terminal_state(id),
            )
            .await?;
        self.persisted.lock().remove(&id);
        session.status = SessionStatus::Starting;
        session.error = None;
        session.started_at = None;
        session.ended_at = None;
        session.exit_code = None;
        session.exit_signal = None;
        session.process_id = None;
        let size = size.unwrap_or(TerminalSize {
            cols: 120,
            rows: 32,
        });
        self.launch(&mut session, size, true).await?;
        Ok(session)
    }

    pub async fn rename(&self, id: SessionId, name: &str) -> Result<Session, ApiError> {
        let _guard = self.guard(id).await;
        let mut session = self.load(id).await?;
        session.name = validate::display_name("name", name)?;
        session.updated_at = now_ms();
        self.database.save_session(&session).await?;
        self.publish(&session);
        Ok(session)
    }

    pub async fn delete(&self, id: SessionId) -> Result<(), ApiError> {
        let guard = self.guard(id).await;
        if let Some(runtime) = self.supervisor.get(id) {
            if !runtime.is_exited() {
                return Err(ApiError::conflict(
                    "session_active",
                    "stop the session before deleting it",
                ));
            }
            self.supervisor.remove(id, runtime.instance());
        }
        if !self.database.delete_session(id).await? {
            return Err(ApiError::not_found("session"));
        }
        self.persisted.lock().remove(&id);
        self.unread_after_exit.lock().remove(&id);
        self.supervision.forget_session(id);
        drop(guard);
        self.locks.lock().remove(&id);
        let _ = self.events.send(Event::SessionDeleted { id });
        Ok(())
    }

    pub fn is_active(&self, id: SessionId) -> bool {
        self.supervisor
            .get(id)
            .is_some_and(|runtime| !runtime.is_exited())
    }

    pub fn last_output(&self, id: SessionId) -> Option<i64> {
        self.supervisor
            .get(id)
            .filter(|runtime| !runtime.is_exited())
            .map(|runtime| runtime.last_output_ms())
    }

    pub async fn handle_exit(&self, exit: RuntimeExit) {
        let id = exit.session_id;
        // The run is over: what it could report ends now.
        self.integrations.adapters.end_run(id, exit.instance);
        let _guard = self.guard(id).await;
        self.supervision
            .exited(
                id,
                exit.instance,
                exit.status.code,
                exit.status.signal.clone(),
                exit.ended_at,
            )
            .await;
        let current = self.supervisor.get(id).map(|runtime| runtime.instance());
        if current != Some(exit.instance) {
            return;
        }
        if let Err(error) = self
            .database
            .retrying("save the final terminal state", BACKGROUND_PATIENCE, || {
                self.database
                    .save_terminal_state(id, &exit.snapshot, exit.ended_at)
            })
            .await
        {
            tracing::warn!(session = %id, %error, "could not save the final terminal state");
        }
        let session = match self
            .database
            .retrying("read an exited session", BACKGROUND_PATIENCE, || {
                self.database.get_session(id)
            })
            .await
        {
            Ok(session) => session,
            Err(error) => {
                tracing::error!(session = %id, %error, "could not load the exited session");
                None
            }
        };
        if let Some(runtime) = self.supervisor.remove(id, exit.instance)
            && runtime.unread()
        {
            self.unread_after_exit.lock().insert(id);
        }
        self.persisted.lock().remove(&id);
        let Some(mut session) = session else {
            return;
        };
        session.status = SessionStatus::Exited;
        session.exit_code = exit.status.code;
        session.exit_signal = exit.status.signal;
        session.ended_at = Some(exit.ended_at);
        session.process_id = None;
        session.updated_at = now_ms();
        tracing::info!(session = %id, code = ?session.exit_code, signal = ?session.exit_signal, "session exited");
        if let Err(error) = self
            .database
            .retrying("record a session exit", BACKGROUND_PATIENCE, || {
                self.database.save_session(&session)
            })
            .await
        {
            tracing::error!(session = %id, %error, "could not record the session exit");
        }
        self.publish(&session);
    }

    pub async fn persist_terminals(&self) {
        for runtime in self.supervisor.runtimes() {
            if runtime.is_exited() {
                continue;
            }
            let id = runtime.id();
            let end = runtime.end_offset();
            if self.persisted.lock().get(&id) == Some(&end) {
                continue;
            }
            let Ok(snapshot) = tokio::task::spawn_blocking(move || runtime.snapshot()).await else {
                continue;
            };
            match self
                .database
                .save_terminal_state(id, &snapshot, now_ms())
                .await
            {
                Ok(()) => {
                    self.persisted.lock().insert(id, end);
                }
                Err(error) => {
                    tracing::debug!(session = %id, %error, "could not save terminal state");
                }
            }
        }
    }

    pub async fn shutdown(&self) {
        self.supervisor.stop_all().await;
        let deadline = Instant::now() + SHUTDOWN_SETTLE;
        while !self.supervisor.runtimes().is_empty() && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}

async fn announce_activity(
    id: SessionId,
    mut unread: watch::Receiver<bool>,
    announced: Arc<AtomicBool>,
    events: broadcast::Sender<Event>,
) {
    // `announced` starts read, as a new runtime does, so output before this task
    // first runs is announced. Session views report `announced`: a client can only
    // learn a value that is announced, and every later change is announced too.
    loop {
        let current = *unread.borrow_and_update();
        if current != announced.load(Ordering::Acquire) {
            announced.store(current, Ordering::Release);
            let _ = events.send(Event::SessionActivity {
                id,
                unread: current,
            });
        }
        if unread.changed().await.is_err() {
            break;
        }
        tokio::time::sleep(ACTIVITY_COALESCE).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn next_activity(events: &mut broadcast::Receiver<Event>) -> Option<(SessionId, bool)> {
        match tokio::time::timeout(Duration::from_secs(5), events.recv()).await {
            Ok(Ok(Event::SessionActivity { id, unread })) => Some((id, unread)),
            Ok(Ok(_)) => panic!("only activity events are sent here"),
            Ok(Err(broadcast::error::RecvError::Lagged(missed))) => {
                panic!("{missed} activity events were lost")
            }
            Ok(Err(broadcast::error::RecvError::Closed)) | Err(_) => None,
        }
    }

    #[tokio::test(start_paused = true)]
    async fn output_before_the_announcer_first_runs_is_announced() {
        let id = Uuid::new_v4();
        let (unread, watched) = watch::channel(false);
        let announced = Arc::new(AtomicBool::new(false));
        let (events, mut first) = broadcast::channel(16);
        let mut second = events.subscribe();
        unread.send_replace(true);
        let announcer = tokio::spawn(announce_activity(
            id,
            watched,
            Arc::clone(&announced),
            events,
        ));
        assert_eq!(next_activity(&mut first).await, Some((id, true)));
        assert!(announced.load(Ordering::Acquire));
        assert_eq!(next_activity(&mut second).await, Some((id, true)));
        assert_eq!(next_activity(&mut first).await, None);
        drop(unread);
        announcer
            .await
            .expect("the announcer ends with its runtime");
    }

    #[tokio::test(start_paused = true)]
    async fn each_change_is_announced_once_after_the_coalescing_window() {
        let id = Uuid::new_v4();
        let (unread, watched) = watch::channel(false);
        let (events, mut received) = broadcast::channel(16);
        let announcer = tokio::spawn(announce_activity(
            id,
            watched,
            Arc::new(AtomicBool::new(false)),
            events,
        ));
        assert_eq!(next_activity(&mut received).await, None);

        unread.send_replace(true);
        let changed = tokio::time::Instant::now();
        assert_eq!(next_activity(&mut received).await, Some((id, true)));
        assert!(changed.elapsed() >= ACTIVITY_COALESCE);

        unread.send_replace(false);
        unread.send_replace(true);
        assert_eq!(next_activity(&mut received).await, None);

        unread.send_replace(false);
        assert_eq!(next_activity(&mut received).await, Some((id, false)));
        unread.send_replace(true);
        assert_eq!(next_activity(&mut received).await, Some((id, true)));
        drop(unread);
        announcer
            .await
            .expect("the announcer ends with its runtime");
        assert_eq!(next_activity(&mut received).await, None);
    }

    #[tokio::test(start_paused = true)]
    async fn the_reported_flag_changes_only_with_an_announcement() {
        let id = Uuid::new_v4();
        let (unread, watched) = watch::channel(false);
        let announced = Arc::new(AtomicBool::new(false));
        let (events, mut received) = broadcast::channel(16);
        let announcer = tokio::spawn(announce_activity(
            id,
            watched,
            Arc::clone(&announced),
            events,
        ));
        tokio::task::yield_now().await;

        unread.send_replace(true);
        tokio::time::sleep(ACTIVITY_COALESCE / 2).await;
        assert!(
            !announced.load(Ordering::Acquire),
            "a change is reported only once it is announced"
        );
        unread.send_replace(false);
        assert_eq!(next_activity(&mut received).await, None);
        assert!(
            !announced.load(Ordering::Acquire),
            "a change undone before it was announced is never reported"
        );

        unread.send_replace(true);
        assert_eq!(next_activity(&mut received).await, Some((id, true)));
        assert!(announced.load(Ordering::Acquire));
        unread.send_replace(false);
        tokio::time::sleep(ACTIVITY_COALESCE / 2).await;
        assert!(
            announced.load(Ordering::Acquire),
            "the reported flag keeps the announced value until the next announcement"
        );
        assert_eq!(next_activity(&mut received).await, Some((id, false)));
        assert!(!announced.load(Ordering::Acquire));
        drop(unread);
        announcer
            .await
            .expect("the announcer ends with its runtime");
    }
}
