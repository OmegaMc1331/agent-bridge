use std::collections::HashMap;
use std::io::Write;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::mpsc as std_mpsc;
use std::thread;
use std::time::{Duration, Instant};

use bridge_pty::{ExitStatus, PtyControl, SpawnError, SpawnSpec};
pub use bridge_pty::{ProcessTable, TreeUsage, UsageError};
use parking_lot::Mutex;
use serde::Serialize;
use tokio::sync::{mpsc, watch};

use crate::model::{SessionId, now_ms};
use crate::terminal::{
    Export, ExportFormat, ExportScope, RingRead, Snapshot, TerminalLimits, TerminalSize,
    TerminalState,
};

pub type ClientId = u64;

const INPUT_QUEUE: usize = 64;
const THREAD_STACK: usize = 256 * 1024;
const EXIT_QUIET_MS: i64 = 150;
const EXIT_DRAIN_LIMIT: Duration = Duration::from_secs(1);
const HANG_UP_DRAIN_LIMIT: Duration = Duration::from_secs(1);
const CLOSE_DRAIN_LIMIT: Duration = Duration::from_secs(2);
const KILL_WAIT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy)]
pub struct RuntimeConfig {
    pub limits: TerminalLimits,
    pub stop_grace: Duration,
    pub liveness: Liveness,
}

impl Default for RuntimeConfig {
    fn default() -> Self {
        Self {
            limits: TerminalLimits::default(),
            stop_grace: Duration::from_secs(3),
            liveness: Liveness::default(),
        }
    }
}

/// How often terminal clients must speak, and how long a silent one keeps its place.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Liveness {
    pub heartbeat: Duration,
    pub unresponsive_after: Duration,
    pub detach_after: Duration,
}

impl Default for Liveness {
    fn default() -> Self {
        Self {
            heartbeat: Duration::from_secs(10),
            unresponsive_after: Duration::from_secs(30),
            detach_after: Duration::from_secs(120),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuntimeStatus {
    Running,
    Stopping,
    Exited(ExitStatus),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct View {
    pub controller: Option<ClientId>,
    pub size: TerminalSize,
    pub resized_at: u64,
}

#[derive(Debug)]
pub struct RuntimeExit {
    pub session_id: SessionId,
    pub instance: u64,
    pub status: ExitStatus,
    pub ended_at: i64,
    pub snapshot: Snapshot,
}

#[derive(Debug, thiserror::Error)]
pub enum StartError {
    #[error("the session is already running")]
    AlreadyRunning,
    #[error(transparent)]
    Spawn(#[from] SpawnError),
    #[error("could not start session threads: {0}")]
    Thread(std::io::Error),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum InputError {
    #[error("this client does not control the terminal")]
    NotController,
    #[error("the session no longer accepts input")]
    Closed,
}

#[derive(Debug, Default)]
struct Counters {
    reads: AtomicU64,
    bytes_read: AtomicU64,
    largest_read: AtomicU64,
    read_wait_ns: AtomicU64,
    ingest_ns: AtomicU64,
    lock_wait_ns: AtomicU64,
    snapshots: AtomicU64,
    snapshot_ns: AtomicU64,
    frames_sent: AtomicU64,
    bytes_sent: AtomicU64,
    send_wait_ns: AtomicU64,
    resyncs: AtomicU64,
    unresponsive_detaches: AtomicU64,
}

fn add_duration(counter: &AtomicU64, duration: Duration) {
    let nanos = u64::try_from(duration.as_nanos()).unwrap_or(u64::MAX);
    counter.fetch_add(nanos, Ordering::Relaxed);
}

fn millis(counter: &AtomicU64) -> f64 {
    counter.load(Ordering::Relaxed) as f64 / 1_000_000.0
}

#[derive(Debug, Clone, Serialize)]
pub struct RuntimeDiagnostics {
    pub uptime_ms: i64,
    pub pty: PtyDiagnostics,
    pub terminal: TerminalDiagnostics,
    pub transport: TransportDiagnostics,
}

#[derive(Debug, Clone, Serialize)]
pub struct PtyDiagnostics {
    pub reads: u64,
    pub bytes: u64,
    pub largest_read: u64,
    pub waiting_ms: f64,
    pub last_read_ms_ago: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct TerminalDiagnostics {
    pub end_offset: u64,
    pub retained_from: u64,
    pub seen_offset: u64,
    pub unread: bool,
    pub announced_unread: bool,
    pub cols: u16,
    pub rows: u16,
    pub history_rows: usize,
    pub history_bytes: usize,
    pub scrollback_lines: usize,
    pub replay_bytes: usize,
    pub ingest_ms: f64,
    pub lock_wait_ms: f64,
    pub snapshots: u64,
    pub snapshot_ms: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct TransportDiagnostics {
    pub clients: usize,
    pub controlled: bool,
    pub frames_sent: u64,
    pub bytes_sent: u64,
    pub send_wait_ms: f64,
    pub resyncs: u64,
    pub unresponsive_clients: usize,
    pub unresponsive_detaches: u64,
}

#[derive(Default)]
struct Clients {
    next: ClientId,
    order: Vec<ClientId>,
    hidden: Vec<ClientId>,
    unresponsive: Vec<ClientId>,
}

// A client is on screen while its view is shown and it keeps answering. An unresponsive client
// counts as hidden: it cannot keep control from a client that is on screen, and output it
// cannot draw is unread.
impl Clients {
    fn on_screen(&self, client: ClientId) -> bool {
        !self.hidden.contains(&client) && !self.unresponsive.contains(&client)
    }

    fn first_on_screen(&self) -> Option<ClientId> {
        self.order
            .iter()
            .copied()
            .find(|client| self.on_screen(*client))
    }

    fn successor(&self) -> Option<ClientId> {
        self.first_on_screen()
            .or_else(|| {
                self.order
                    .iter()
                    .copied()
                    .find(|client| !self.unresponsive.contains(client))
            })
            .or_else(|| self.order.first().copied())
    }
}

pub struct SessionRuntime {
    id: SessionId,
    instance: u64,
    pid: u32,
    started_at: i64,
    control: PtyControl,
    terminal: Mutex<TerminalState>,
    output: watch::Sender<u64>,
    status: watch::Sender<RuntimeStatus>,
    view: watch::Sender<View>,
    clients: Mutex<Clients>,
    has_controller: AtomicBool,
    any_visible: AtomicBool,
    seen: AtomicU64,
    unread: watch::Sender<bool>,
    announced_unread: Arc<AtomicBool>,
    input: Mutex<Option<mpsc::Sender<Vec<u8>>>>,
    last_output: AtomicI64,
    origin: Instant,
    output_at: AtomicU64,
    printed: AtomicBool,
    last_input: AtomicI64,
    input_at: AtomicU64,
    counters: Counters,
}

// Wall-clock times are for display and records; the monotonic offsets from
// `origin` are what durations and silence thresholds are measured with, so a
// change of the system clock does not move them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Activity {
    pub started_at: i64,
    pub last_output_at: Option<i64>,
    pub since_output: Duration,
    pub last_input_at: Option<i64>,
    pub since_input: Option<Duration>,
    pub running_for: Duration,
}

const NEVER: u64 = u64::MAX;

impl SessionRuntime {
    fn start(
        id: SessionId,
        instance: u64,
        spec: &SpawnSpec,
        limits: TerminalLimits,
        events: mpsc::UnboundedSender<RuntimeExit>,
    ) -> Result<Arc<Self>, StartError> {
        let spawned = bridge_pty::spawn(spec)?;
        let size = TerminalSize::clamped(spec.size.cols, spec.size.rows);
        let (input_tx, input_rx) = mpsc::channel(INPUT_QUEUE);
        let runtime = Arc::new(Self {
            id,
            instance,
            pid: spawned.pid,
            started_at: now_ms(),
            control: spawned.control,
            terminal: Mutex::new(TerminalState::new(size, limits)),
            output: watch::Sender::new(0),
            status: watch::Sender::new(RuntimeStatus::Running),
            view: watch::Sender::new(View {
                controller: None,
                size,
                resized_at: 0,
            }),
            clients: Mutex::new(Clients::default()),
            has_controller: AtomicBool::new(false),
            any_visible: AtomicBool::new(false),
            seen: AtomicU64::new(0),
            unread: watch::Sender::new(false),
            announced_unread: Arc::new(AtomicBool::new(false)),
            input: Mutex::new(Some(input_tx)),
            last_output: AtomicI64::new(now_ms()),
            origin: Instant::now(),
            output_at: AtomicU64::new(0),
            printed: AtomicBool::new(false),
            last_input: AtomicI64::new(0),
            input_at: AtomicU64::new(NEVER),
            counters: Counters::default(),
        });
        let label = id.simple().to_string();
        let label = &label[..8];
        let (reader_done_tx, reader_done_rx) = std_mpsc::channel::<()>();

        let reader_runtime = Arc::clone(&runtime);
        let reader = spawned.reader;
        let started = spawn_thread(format!("pty-read-{label}"), move || {
            let mut waiting_since = Instant::now();
            reader.run(|chunk| {
                reader_runtime.ingest(chunk, waiting_since.elapsed());
                waiting_since = Instant::now();
            });
            drop(reader_done_tx);
        })
        .and_then(|()| {
            let mut writer = spawned.writer;
            let mut input_rx = input_rx;
            spawn_thread(format!("pty-write-{label}"), move || {
                while let Some(bytes) = input_rx.blocking_recv() {
                    if writer.write_all(&bytes).and_then(|()| writer.flush()).is_err() {
                        break;
                    }
                }
            })
        })
        .and_then(|()| {
            let waiter = spawned.waiter;
            let waiter_runtime = Arc::clone(&runtime);
            spawn_thread(format!("pty-wait-{label}"), move || {
                let status = waiter.wait().unwrap_or_else(|error| {
                    tracing::warn!(session = %waiter_runtime.id, %error, "could not read exit status");
                    ExitStatus {
                        code: None,
                        signal: None,
                    }
                });
                waiter_runtime.finish(status, &reader_done_rx, &events);
            })
        });
        if let Err(error) = started {
            runtime.control.kill_tree();
            runtime.control.close();
            return Err(StartError::Thread(error));
        }
        Ok(runtime)
    }

    pub fn id(&self) -> SessionId {
        self.id
    }

    // CPU time and resident memory of the processes the terminal's program
    // started; see `bridge_pty::usage` for how each platform finds them.
    pub fn usage(&self, table: &ProcessTable) -> Result<TreeUsage, UsageError> {
        self.control.usage(table)
    }

    pub fn instance(&self) -> u64 {
        self.instance
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    pub fn started_at(&self) -> i64 {
        self.started_at
    }

    pub fn status(&self) -> RuntimeStatus {
        self.status.borrow().clone()
    }

    pub fn is_exited(&self) -> bool {
        matches!(*self.status.borrow(), RuntimeStatus::Exited(_))
    }

    pub fn last_output_ms(&self) -> i64 {
        self.last_output.load(Ordering::Relaxed)
    }

    pub fn subscribe_output(&self) -> watch::Receiver<u64> {
        self.output.subscribe()
    }

    pub fn subscribe_status(&self) -> watch::Receiver<RuntimeStatus> {
        self.status.subscribe()
    }

    pub fn subscribe_view(&self) -> watch::Receiver<View> {
        self.view.subscribe()
    }

    pub fn view(&self) -> View {
        *self.view.borrow()
    }

    pub fn client_count(&self) -> usize {
        self.clients.lock().order.len()
    }

    pub fn snapshot(&self) -> Snapshot {
        let terminal = self.terminal.lock();
        let started = Instant::now();
        let snapshot = terminal.snapshot();
        drop(terminal);
        self.counters.snapshots.fetch_add(1, Ordering::Relaxed);
        add_duration(&self.counters.snapshot_ns, started.elapsed());
        snapshot
    }

    pub fn end_offset(&self) -> u64 {
        self.terminal.lock().end_offset()
    }

    pub fn read_from(&self, offset: u64, max: usize) -> RingRead {
        self.terminal.lock().read_from(offset, max)
    }

    pub fn screen_text(&self) -> Vec<String> {
        self.terminal.lock().screen_text()
    }

    pub fn export(&self, scope: ExportScope, format: ExportFormat) -> Export {
        self.terminal.lock().export(scope, format)
    }

    pub fn limits(&self) -> TerminalLimits {
        self.terminal.lock().limits()
    }

    pub fn set_scrollback(&self, scrollback_lines: usize, history_bytes: usize) {
        self.terminal
            .lock()
            .set_scrollback(scrollback_lines, history_bytes);
    }

    pub fn attach(self: &Arc<Self>) -> Attachment {
        let mut clients = self.clients.lock();
        clients.next += 1;
        let id = clients.next;
        clients.order.push(id);
        let current = &*clients;
        let controls = self.view.send_if_modified(|view| {
            if view
                .controller
                .is_none_or(|controller| !current.on_screen(controller))
            {
                view.controller = Some(id);
                true
            } else {
                false
            }
        });
        self.has_controller.store(true, Ordering::Release);
        self.any_visible.store(true, Ordering::Release);
        let clients_now = clients.order.len();
        drop(clients);
        tracing::debug!(session = %self.id, client = id, controls, clients = clients_now, "client attached");
        Attachment {
            runtime: Arc::clone(self),
            id,
        }
    }

    fn detach(&self, id: ClientId) {
        let mut clients = self.clients.lock();
        clients.order.retain(|client| *client != id);
        clients.hidden.retain(|client| *client != id);
        clients.unresponsive.retain(|client| *client != id);
        let successor = clients.successor();
        self.any_visible
            .store(clients.first_on_screen().is_some(), Ordering::Release);
        self.view.send_if_modified(|view| {
            if view.controller == Some(id) {
                view.controller = successor;
                true
            } else {
                false
            }
        });
        self.has_controller
            .store(successor.is_some(), Ordering::Release);
        tracing::debug!(session = %self.id, client = id, clients = clients.order.len(), "client detached");
    }

    fn take_control(&self, id: ClientId) {
        let clients = self.clients.lock();
        if clients.order.contains(&id) {
            self.view.send_if_modified(|view| {
                let changed = view.controller != Some(id);
                view.controller = Some(id);
                changed
            });
        }
    }

    fn set_visible(&self, id: ClientId, visible: bool) {
        let mut clients = self.clients.lock();
        if !clients.order.contains(&id) {
            return;
        }
        clients.hidden.retain(|client| *client != id);
        if !visible {
            clients.hidden.push(id);
        }
        let first_visible = clients.first_on_screen();
        self.any_visible
            .store(first_visible.is_some(), Ordering::Release);
        let current = &*clients;
        self.view.send_if_modified(|view| {
            let current_hidden = view
                .controller
                .is_none_or(|controller| !current.on_screen(controller));
            let next = if visible && current_hidden {
                Some(id)
            } else if !visible && view.controller == Some(id) {
                first_visible.or(view.controller)
            } else {
                view.controller
            };
            let changed = next != view.controller;
            view.controller = next;
            changed
        });
        drop(clients);
        tracing::debug!(session = %self.id, client = id, visible, "client visibility");
        if visible {
            self.mark_seen();
        }
    }

    // A client that falls silent hands control to a client on screen, if there is one. One that
    // speaks again gets its place back but not control: it takes control explicitly, or by the
    // usual rules when a view is shown or a controller leaves.
    fn set_responsive(&self, id: ClientId, responsive: bool) {
        let mut clients = self.clients.lock();
        if !clients.order.contains(&id) || clients.unresponsive.contains(&id) != responsive {
            return;
        }
        if responsive {
            clients.unresponsive.retain(|client| *client != id);
        } else {
            clients.unresponsive.push(id);
        }
        let first_on_screen = clients.first_on_screen();
        self.any_visible
            .store(first_on_screen.is_some(), Ordering::Release);
        if !responsive {
            self.view.send_if_modified(|view| {
                if view.controller != Some(id) || first_on_screen.is_none() {
                    return false;
                }
                view.controller = first_on_screen;
                true
            });
        }
        let shown = responsive && clients.on_screen(id);
        drop(clients);
        tracing::debug!(session = %self.id, client = id, responsive, "client responsiveness");
        if shown {
            self.mark_seen();
        }
    }

    pub fn record_unresponsive_detach(&self) {
        self.counters
            .unresponsive_detaches
            .fetch_add(1, Ordering::Relaxed);
    }

    pub fn mark_seen(&self) {
        let end = self.terminal.lock().end_offset();
        self.seen.fetch_max(end, Ordering::AcqRel);
        if self
            .unread
            .send_if_modified(|unread| std::mem::replace(unread, false))
        {
            tracing::debug!(session = %self.id, offset = end, "output seen");
        }
    }

    pub fn unread(&self) -> bool {
        *self.unread.borrow()
    }

    pub fn seen_offset(&self) -> u64 {
        self.seen.load(Ordering::Acquire)
    }

    pub fn subscribe_unread(&self) -> watch::Receiver<bool> {
        self.unread.subscribe()
    }

    /// The unread flag as last announced on the event stream.
    pub fn announced_unread(&self) -> bool {
        self.announced_unread.load(Ordering::Acquire)
    }

    pub fn unread_announcement(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.announced_unread)
    }

    pub fn record_sent(&self, bytes: usize, waited: Duration) {
        self.counters.frames_sent.fetch_add(1, Ordering::Relaxed);
        self.counters
            .bytes_sent
            .fetch_add(bytes as u64, Ordering::Relaxed);
        add_duration(&self.counters.send_wait_ns, waited);
    }

    pub fn record_resync(&self) {
        self.counters.resyncs.fetch_add(1, Ordering::Relaxed);
    }

    pub fn diagnostics(&self) -> RuntimeDiagnostics {
        let (end_offset, retained_from, size, history_rows, history_bytes, limits) = {
            let terminal = self.terminal.lock();
            (
                terminal.end_offset(),
                terminal.retained_from(),
                terminal.size(),
                terminal.history_rows(),
                terminal.history_bytes(),
                terminal.limits(),
            )
        };
        let counters = &self.counters;
        let now = now_ms();
        RuntimeDiagnostics {
            uptime_ms: now - self.started_at,
            pty: PtyDiagnostics {
                reads: counters.reads.load(Ordering::Relaxed),
                bytes: counters.bytes_read.load(Ordering::Relaxed),
                largest_read: counters.largest_read.load(Ordering::Relaxed),
                waiting_ms: millis(&counters.read_wait_ns),
                last_read_ms_ago: now - self.last_output.load(Ordering::Relaxed),
            },
            terminal: TerminalDiagnostics {
                end_offset,
                retained_from,
                seen_offset: self.seen_offset(),
                unread: self.unread(),
                announced_unread: self.announced_unread(),
                cols: size.cols,
                rows: size.rows,
                history_rows,
                history_bytes,
                scrollback_lines: limits.scrollback_lines,
                replay_bytes: limits.replay_bytes,
                ingest_ms: millis(&counters.ingest_ns),
                lock_wait_ms: millis(&counters.lock_wait_ns),
                snapshots: counters.snapshots.load(Ordering::Relaxed),
                snapshot_ms: millis(&counters.snapshot_ns),
            },
            transport: TransportDiagnostics {
                clients: self.client_count(),
                controlled: self.has_controller.load(Ordering::Acquire),
                frames_sent: counters.frames_sent.load(Ordering::Relaxed),
                bytes_sent: counters.bytes_sent.load(Ordering::Relaxed),
                send_wait_ms: millis(&counters.send_wait_ns),
                resyncs: counters.resyncs.load(Ordering::Relaxed),
                unresponsive_clients: self.clients.lock().unresponsive.len(),
                unresponsive_detaches: counters.unresponsive_detaches.load(Ordering::Relaxed),
            },
        }
    }

    fn is_controller(&self, id: ClientId) -> bool {
        self.view.borrow().controller == Some(id)
    }

    async fn write(&self, id: ClientId, bytes: Vec<u8>) -> Result<(), InputError> {
        if !self.is_controller(id) {
            return Err(InputError::NotController);
        }
        let sender = self.input.lock().clone().ok_or(InputError::Closed)?;
        sender.send(bytes).await.map_err(|_| InputError::Closed)?;
        self.last_input.store(now_ms(), Ordering::Relaxed);
        self.input_at.store(self.elapsed_ms(), Ordering::Relaxed);
        Ok(())
    }

    fn elapsed_ms(&self) -> u64 {
        u64::try_from(self.origin.elapsed().as_millis()).unwrap_or(NEVER - 1)
    }

    pub fn activity(&self) -> Activity {
        let now = self.elapsed_ms();
        let output_at = self.output_at.load(Ordering::Relaxed);
        let input_at = self.input_at.load(Ordering::Relaxed);
        let printed = self.printed.load(Ordering::Relaxed);
        Activity {
            started_at: self.started_at,
            last_output_at: printed.then(|| self.last_output.load(Ordering::Relaxed)),
            since_output: Duration::from_millis(now.saturating_sub(output_at)),
            last_input_at: (input_at != NEVER).then(|| self.last_input.load(Ordering::Relaxed)),
            since_input: (input_at != NEVER)
                .then(|| Duration::from_millis(now.saturating_sub(input_at))),
            running_for: Duration::from_millis(now),
        }
    }

    fn resize(&self, id: ClientId, size: TerminalSize) -> Result<TerminalSize, InputError> {
        if !self.is_controller(id) {
            return Err(InputError::NotController);
        }
        if self.is_exited() {
            return Err(InputError::Closed);
        }
        let size = TerminalSize::clamped(size.cols, size.rows);
        let mut terminal = self.terminal.lock();
        if terminal.size() == size {
            return Ok(size);
        }
        terminal.resize(size);
        let offset = terminal.end_offset();
        if let Err(error) = self.control.resize(size.into()) {
            tracing::debug!(session = %self.id, %error, "pty resize failed");
        }
        drop(terminal);
        self.view.send_modify(|view| {
            view.size = size;
            view.resized_at = offset;
        });
        Ok(size)
    }

    pub async fn terminate(self: Arc<Self>, grace: Duration) {
        let mut status = self.status.subscribe();
        let stopping = self.status.send_if_modified(|current| {
            if *current == RuntimeStatus::Running {
                *current = RuntimeStatus::Stopping;
                true
            } else {
                false
            }
        });
        if !stopping && self.is_exited() {
            return;
        }
        let control = self.control.clone();
        let _ = tokio::task::spawn_blocking(move || control.hang_up()).await;
        if tokio::time::timeout(grace, wait_exited(&mut status))
            .await
            .is_ok()
        {
            return;
        }
        tracing::info!(session = %self.id, "session ignored hang-up, killing its process tree");
        let control = self.control.clone();
        let _ = tokio::task::spawn_blocking(move || control.kill_tree()).await;
        if tokio::time::timeout(KILL_WAIT, wait_exited(&mut status))
            .await
            .is_err()
        {
            tracing::warn!(session = %self.id, pid = self.pid, "session process did not exit after being killed");
        }
    }

    fn ingest(&self, chunk: &[u8], waited: Duration) {
        let asked = Instant::now();
        let (end, replies, seen) = {
            let mut terminal = self.terminal.lock();
            add_duration(&self.counters.lock_wait_ns, asked.elapsed());
            terminal.ingest(chunk);
            let replies = if self.has_controller.load(Ordering::Acquire) {
                terminal.discard_queries();
                Vec::new()
            } else {
                terminal.take_query_replies()
            };
            let end = terminal.end_offset();
            let seen = self.any_visible.load(Ordering::Acquire);
            if seen {
                self.seen.fetch_max(end, Ordering::AcqRel);
            }
            (end, replies, seen)
        };
        if !seen
            && self
                .unread
                .send_if_modified(|unread| !std::mem::replace(unread, true))
        {
            tracing::debug!(session = %self.id, offset = end, "output unread");
        }
        self.last_output.store(now_ms(), Ordering::Relaxed);
        self.output_at.store(self.elapsed_ms(), Ordering::Relaxed);
        self.printed.store(true, Ordering::Relaxed);
        self.output.send_replace(end);
        if !replies.is_empty()
            && let Some(input) = self.input.lock().as_ref()
        {
            let _ = input.try_send(replies);
        }
        let counters = &self.counters;
        counters.reads.fetch_add(1, Ordering::Relaxed);
        counters
            .bytes_read
            .fetch_add(chunk.len() as u64, Ordering::Relaxed);
        counters
            .largest_read
            .fetch_max(chunk.len() as u64, Ordering::Relaxed);
        add_duration(&counters.read_wait_ns, waited);
        add_duration(&counters.ingest_ns, asked.elapsed());
    }

    fn finish(
        &self,
        status: ExitStatus,
        reader_done: &std_mpsc::Receiver<()>,
        events: &mpsc::UnboundedSender<RuntimeExit>,
    ) {
        let mut drained = self.drain_after_exit(reader_done);
        if !drained {
            self.control.hang_up();
            drained = wait_disconnected(reader_done, HANG_UP_DRAIN_LIMIT);
        }
        self.control.kill_tree();
        self.control.close();
        if !drained && !wait_disconnected(reader_done, CLOSE_DRAIN_LIMIT) {
            tracing::warn!(session = %self.id, "terminal reader did not stop after the session closed");
        }
        self.input.lock().take();
        let ended_at = now_ms();
        let snapshot = self.snapshot();
        self.status
            .send_replace(RuntimeStatus::Exited(status.clone()));
        let _ = events.send(RuntimeExit {
            session_id: self.id,
            instance: self.instance,
            status,
            ended_at,
            snapshot,
        });
    }

    fn drain_after_exit(&self, reader_done: &std_mpsc::Receiver<()>) -> bool {
        let deadline = Instant::now() + EXIT_DRAIN_LIMIT;
        loop {
            match reader_done.recv_timeout(Duration::from_millis(50)) {
                Err(std_mpsc::RecvTimeoutError::Timeout) => {
                    let quiet =
                        now_ms() - self.last_output.load(Ordering::Relaxed) >= EXIT_QUIET_MS;
                    if quiet || Instant::now() >= deadline {
                        return false;
                    }
                }
                Ok(()) | Err(std_mpsc::RecvTimeoutError::Disconnected) => return true,
            }
        }
    }
}

impl std::fmt::Debug for SessionRuntime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SessionRuntime")
            .field("id", &self.id)
            .field("instance", &self.instance)
            .field("pid", &self.pid)
            .field("status", &*self.status.borrow())
            .finish_non_exhaustive()
    }
}

#[derive(Debug)]
pub struct Attachment {
    runtime: Arc<SessionRuntime>,
    id: ClientId,
}

impl Attachment {
    pub fn id(&self) -> ClientId {
        self.id
    }

    pub fn runtime(&self) -> &Arc<SessionRuntime> {
        &self.runtime
    }

    pub fn is_controller(&self) -> bool {
        self.runtime.is_controller(self.id)
    }

    pub fn take_control(&self) {
        self.runtime.take_control(self.id);
    }

    pub fn set_visible(&self, visible: bool) {
        self.runtime.set_visible(self.id, visible);
    }

    pub fn set_responsive(&self, responsive: bool) {
        self.runtime.set_responsive(self.id, responsive);
    }

    pub async fn write(&self, bytes: Vec<u8>) -> Result<(), InputError> {
        self.runtime.write(self.id, bytes).await
    }

    pub fn resize(&self, size: TerminalSize) -> Result<TerminalSize, InputError> {
        self.runtime.resize(self.id, size)
    }
}

impl Drop for Attachment {
    fn drop(&mut self) {
        self.runtime.detach(self.id);
    }
}

#[derive(Debug)]
pub struct Supervisor {
    config: Mutex<RuntimeConfig>,
    runtimes: Mutex<HashMap<SessionId, Arc<SessionRuntime>>>,
    events: mpsc::UnboundedSender<RuntimeExit>,
    next_instance: AtomicU64,
}

impl Supervisor {
    pub fn new(config: RuntimeConfig) -> (Self, mpsc::UnboundedReceiver<RuntimeExit>) {
        let (events, receiver) = mpsc::unbounded_channel();
        let supervisor = Self {
            config: Mutex::new(config),
            runtimes: Mutex::new(HashMap::new()),
            events,
            next_instance: AtomicU64::new(1),
        };
        (supervisor, receiver)
    }

    pub fn config(&self) -> RuntimeConfig {
        *self.config.lock()
    }

    pub fn set_scrollback(&self, scrollback_lines: usize) {
        let history_bytes = {
            let mut config = self.config.lock();
            config.limits.scrollback_lines = scrollback_lines;
            config.limits.history_bytes
        };
        for runtime in self.runtimes() {
            runtime.set_scrollback(scrollback_lines, history_bytes);
        }
    }

    pub fn start(
        &self,
        id: SessionId,
        spec: &SpawnSpec,
    ) -> Result<Arc<SessionRuntime>, StartError> {
        let limits = self.config().limits;
        let mut runtimes = self.runtimes.lock();
        if runtimes.contains_key(&id) {
            return Err(StartError::AlreadyRunning);
        }
        let instance = self.next_instance.fetch_add(1, Ordering::Relaxed);
        let runtime = SessionRuntime::start(id, instance, spec, limits, self.events.clone())?;
        runtimes.insert(id, Arc::clone(&runtime));
        Ok(runtime)
    }

    pub fn get(&self, id: SessionId) -> Option<Arc<SessionRuntime>> {
        self.runtimes.lock().get(&id).cloned()
    }

    pub fn remove(&self, id: SessionId, instance: u64) -> Option<Arc<SessionRuntime>> {
        let mut runtimes = self.runtimes.lock();
        if runtimes
            .get(&id)
            .is_some_and(|runtime| runtime.instance == instance)
        {
            runtimes.remove(&id)
        } else {
            None
        }
    }

    pub fn runtimes(&self) -> Vec<Arc<SessionRuntime>> {
        self.runtimes.lock().values().cloned().collect()
    }

    pub fn live_count(&self) -> usize {
        self.runtimes
            .lock()
            .values()
            .filter(|runtime| !runtime.is_exited())
            .count()
    }

    pub async fn stop(&self, id: SessionId) -> bool {
        match self.get(id) {
            Some(runtime) => {
                runtime.terminate(self.config().stop_grace).await;
                true
            }
            None => false,
        }
    }

    pub async fn stop_all(&self) {
        let mut tasks = tokio::task::JoinSet::new();
        for runtime in self.runtimes() {
            tasks.spawn(runtime.terminate(self.config().stop_grace));
        }
        while tasks.join_next().await.is_some() {}
    }
}

async fn wait_exited(status: &mut watch::Receiver<RuntimeStatus>) {
    let _ = status
        .wait_for(|status| matches!(status, RuntimeStatus::Exited(_)))
        .await;
}

fn wait_disconnected(receiver: &std_mpsc::Receiver<()>, limit: Duration) -> bool {
    matches!(
        receiver.recv_timeout(limit),
        Ok(()) | Err(std_mpsc::RecvTimeoutError::Disconnected)
    )
}

fn spawn_thread(name: String, body: impl FnOnce() + Send + 'static) -> std::io::Result<()> {
    thread::Builder::new()
        .name(name)
        .stack_size(THREAD_STACK)
        .spawn(body)
        .map(drop)
}
