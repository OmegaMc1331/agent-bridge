mod api;
mod assets;
mod auth;
pub mod discovery;
mod error;
mod http;
mod integrations;
pub mod maintenance;
pub mod paths;
mod repos;
mod sessions;
mod supervision;
mod views;
mod workspace;
mod ws;

use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use axum::serve::{Listener, ListenerExt};
use bridge_core::model::now_ms;
use bridge_core::presets::{ANTIGRAVITY_PRESETS, builtin_profiles};
use bridge_core::runtime::{RuntimeConfig, Supervisor};
use bridge_git::{Git, GitVersion};
use bridge_storage::Database;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Notify, broadcast, watch};

pub use discovery::DaemonInfo;
pub use paths::Paths;
pub use ws::PROTOCOL as WEBSOCKET_PROTOCOL;

use crate::auth::Auth;
use crate::sessions::Sessions;
use crate::views::Event;

pub const DEFAULT_PORT: u16 = 7432;
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

const PERSIST_INTERVAL: Duration = Duration::from_secs(15);
const TOKEN_USE_INTERVAL: Duration = Duration::from_secs(60);
const SERVER_DRAIN: Duration = Duration::from_secs(5);
const JOURNAL_DRAIN: Duration = Duration::from_secs(3);
const LOCK_ATTEMPTS: u32 = 10;
const LOCK_RETRY: Duration = Duration::from_millis(50);
const OPERATION_DRAIN: Duration = Duration::from_secs(30);
const INTERRUPTED_REASON: &str = "Agent Bridge stopped unexpectedly while this session was running; the process was not reattached";

#[derive(Debug, thiserror::Error)]
pub enum DaemonError {
    #[error("Agent Bridge is already running for this user")]
    AlreadyRunning,
    #[error("port {0} is already in use by another program")]
    PortInUse(u16),
}

pub struct App {
    port: u16,
    pid: u32,
    started_at: i64,
    paths: Paths,
    database: Database,
    auth: Auth,
    git: Option<Git>,
    git_version: Option<String>,
    repos: repos::Repos,
    supervisor: Arc<Supervisor>,
    sessions: Sessions,
    supervision: Arc<supervision::Supervision>,
    integrations: Arc<integrations::Integrations>,
    events: broadcast::Sender<Event>,
    shutdown: watch::Sender<bool>,
    stop_requested: Notify,
    preferences_lock: tokio::sync::Mutex<()>,
}

#[derive(Debug, Clone)]
pub struct ServeOptions {
    pub port: u16,
    pub paths: Paths,
    pub runtime: RuntimeConfig,
}

pub struct Ready {
    pub info: DaemonInfo,
}

pub async fn serve(options: ServeOptions, ready: impl FnOnce(&Ready) + Send) -> anyhow::Result<()> {
    let paths = options.paths;
    paths.ensure()?;
    let lock = acquire_lock(&paths).await?;

    let database = Database::open(&paths.database()).await?;
    let interrupted = database
        .interrupt_active_sessions(INTERRUPTED_REASON)
        .await?;
    if !interrupted.is_empty() {
        tracing::warn!(
            count = interrupted.len(),
            "sessions from a previous run were marked as interrupted"
        );
    }
    let profiles = builtin_profiles(now_ms());
    let groups = [
        (
            bridge_storage::PROFILES_SEEDED,
            &profiles[..ANTIGRAVITY_PRESETS.start],
        ),
        (
            bridge_storage::ANTIGRAVITY_PROFILE_SEEDED,
            &profiles[ANTIGRAVITY_PRESETS],
        ),
    ];
    for (marker, profiles) in groups {
        let created = database.seed_profiles(marker, profiles).await?;
        if !created.is_empty() {
            tracing::info!(profiles = ?created, "built-in agent profiles created");
        }
    }
    let interrupted_operations = database.interrupt_running_operations().await?;
    if interrupted_operations > 0 {
        tracing::warn!(
            count = interrupted_operations,
            "Git operations from a previous run were marked as interrupted"
        );
    }
    let auth = Auth::load(database.clone()).await?;
    let git = Git::locate().ok();
    let git_version = match &git {
        Some(git) => git.version().await.ok(),
        None => None,
    };
    if git.is_none() {
        tracing::warn!("git was not found in PATH; project features are unavailable");
    }
    let parsed_version = git_version.as_deref().and_then(GitVersion::parse);
    if parsed_version.is_some_and(|version| !version.supports_worktrees()) {
        tracing::warn!(
            minimum = %GitVersion::WORKTREES,
            "this Git is too old for working tree features"
        );
    }

    let listener =
        match TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, options.port))).await {
            Ok(listener) => listener,
            Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {
                return Err(DaemonError::PortInUse(options.port).into());
            }
            Err(error) => return Err(error.into()),
        };
    let port = listener.local_addr()?.port();
    let listener_v6 = TcpListener::bind(SocketAddr::from((Ipv6Addr::LOCALHOST, port)))
        .await
        .inspect_err(|error| tracing::debug!(%error, "IPv6 loopback is unavailable"))
        .ok();

    let mut runtime = options.runtime;
    match database.load_preferences().await {
        Ok(preferences) => {
            runtime.limits.scrollback_lines = preferences.terminal.scrollback_lines as usize;
        }
        Err(error) => tracing::warn!(%error, "could not read the preferences; using defaults"),
    }
    let (supervisor, mut exits) = Supervisor::new(runtime);
    let supervisor = Arc::new(supervisor);
    let (events, _) = broadcast::channel(256);
    let (supervision, journal) = supervision::Supervision::new(database.clone(), events.clone());
    supervision.load().await;
    let integrations =
        Arc::new(integrations::Integrations::load(&database, paths.revocations()).await?);
    let app = Arc::new(App {
        port,
        pid: std::process::id(),
        started_at: now_ms(),
        sessions: Sessions::new(
            database.clone(),
            Arc::clone(&supervisor),
            events.clone(),
            Arc::clone(&supervision),
            Arc::clone(&integrations),
            paths.root().to_path_buf(),
            port,
        ),
        supervision,
        integrations,
        paths: paths.clone(),
        database: database.clone(),
        auth,
        git,
        git_version,
        repos: repos::Repos::new(parsed_version),
        supervisor,
        events,
        shutdown: watch::Sender::new(false),
        stop_requested: Notify::new(),
        preferences_lock: tokio::sync::Mutex::new(()),
    });

    app.supervision.attach(&app);
    tokio::spawn(supervision::run_journal(
        Arc::clone(&app),
        journal,
        app.shutdown.subscribe(),
    ));
    app.supervision.reconcile().await;
    tokio::spawn(supervision::run_activity(
        Arc::clone(&app),
        app.shutdown.subscribe(),
    ));
    tokio::spawn(supervision::run_sampler(
        Arc::clone(&app),
        app.shutdown.subscribe(),
    ));
    let unread_app = Arc::clone(&app);
    let mut unread_events = app.events.subscribe();
    tokio::spawn(async move {
        loop {
            match unread_events.recv().await {
                Ok(Event::SessionActivity { id, unread: true }) => {
                    unread_app.supervision.unread(id);
                }
                Ok(Event::Shutdown) | Err(broadcast::error::RecvError::Closed) => return,
                _ => {}
            }
        }
    });
    let exit_app = Arc::clone(&app);
    tokio::spawn(async move {
        while let Some(exit) = exits.recv().await {
            let app = Arc::clone(&exit_app);
            tokio::spawn(async move { app.sessions.handle_exit(exit).await });
        }
    });
    let persist_app = Arc::clone(&app);
    let mut persist_shutdown = app.shutdown.subscribe();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(PERSIST_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                _ = interval.tick() => persist_app.sessions.persist_terminals().await,
                _ = persist_shutdown.changed() => return,
            }
        }
    });

    integrations::refresh_adapters(&app).await;
    let use_app = Arc::clone(&app);
    let mut use_shutdown = app.shutdown.subscribe();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(TOKEN_USE_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                _ = interval.tick() => {
                    use_app.integrations.save_use(&use_app.database).await;
                    use_app.integrations.settle_pending(&use_app.database).await;
                }
                _ = use_shutdown.changed() => {
                    use_app.integrations.save_use(&use_app.database).await;
                    use_app.integrations.settle_pending(&use_app.database).await;
                    return;
                }
            }
        }
    });

    let monitor_app = Arc::clone(&app);
    tokio::spawn(repos::run_monitor(monitor_app, app.shutdown.subscribe()));

    let router = http::router(Arc::clone(&app));
    let mut servers = Vec::new();
    for listener in std::iter::once(listener).chain(listener_v6) {
        let mut closing = app.shutdown.subscribe();
        let server = axum::serve(without_delay(listener), router.clone()).with_graceful_shutdown(
            async move {
                let _ = closing.wait_for(|closing| *closing).await;
            },
        );
        servers.push(tokio::spawn(server.into_future()));
    }

    let instance = auth::random_token()?;
    let info = DaemonInfo {
        pid: app.pid,
        port,
        version: VERSION.to_owned(),
        instance: instance.clone(),
        started_at: app.started_at,
        token: app.auth.cli_token().to_owned(),
    };
    discovery::write_info(&paths.discovery(), &info)?;
    if !assets::has_web_interface() {
        tracing::warn!("this build does not include the web interface");
    }
    tracing::info!(
        port,
        pid = app.pid,
        version = VERSION,
        "Agent Bridge is ready"
    );
    ready(&Ready { info });
    let linking_app = Arc::clone(&app);
    tokio::spawn(async move {
        if linking_app.repos.supported() {
            repos::resolve_all(&linking_app).await;
            repos::reconcile(&linking_app).await;
        }
    });

    tokio::select! {
        () = app.stop_requested.notified() => {}
        () = termination_signal() => tracing::info!("termination signal received"),
    }
    tracing::info!("stopping sessions");
    database.stop_retrying();
    let _ = app.events.send(Event::Shutdown);
    if !app.repos.wait_for_operations(OPERATION_DRAIN).await {
        tracing::warn!("Git operations were still running when Agent Bridge stopped");
    }
    app.supervision.shutting_down();
    app.sessions.shutdown().await;
    app.sessions.persist_terminals().await;
    if !app.supervision.flush(JOURNAL_DRAIN).await {
        tracing::warn!("some supervision events were not saved before Agent Bridge stopped");
    }
    app.shutdown.send_replace(true);
    for server in servers {
        if tokio::time::timeout(SERVER_DRAIN, server).await.is_err() {
            tracing::warn!("HTTP connections did not close in time");
        }
    }
    database.close().await;
    discovery::remove_info(&paths.discovery(), &instance);
    drop(lock);
    tracing::info!("Agent Bridge stopped");
    Ok(())
}

async fn acquire_lock(paths: &Paths) -> anyhow::Result<discovery::InstanceLock> {
    for _ in 0..LOCK_ATTEMPTS {
        if let Some(lock) = discovery::InstanceLock::acquire(&paths.lock())? {
            return Ok(lock);
        }
        tokio::time::sleep(LOCK_RETRY).await;
    }
    Err(DaemonError::AlreadyRunning.into())
}

async fn termination_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let terminate = signal(SignalKind::terminate());
        let hangup = signal(SignalKind::hangup());
        match (terminate, hangup) {
            (Ok(mut terminate), Ok(mut hangup)) => {
                tokio::select! {
                    _ = tokio::signal::ctrl_c() => {}
                    _ = terminate.recv() => {}
                    _ = hangup.recv() => {}
                }
            }
            _ => {
                let _ = tokio::signal::ctrl_c().await;
            }
        }
    }
    #[cfg(not(unix))]
    {
        if tokio::signal::ctrl_c().await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

pub fn init_logging(
    paths: &Paths,
    to_stderr: bool,
) -> anyhow::Result<tracing_appender::non_blocking::WorkerGuard> {
    use tracing_subscriber::EnvFilter;
    use tracing_subscriber::layer::SubscriberExt;
    use tracing_subscriber::util::SubscriberInitExt;

    paths.ensure()?;
    let appender = tracing_appender::rolling::Builder::new()
        .rotation(tracing_appender::rolling::Rotation::DAILY)
        .filename_prefix("daemon")
        .filename_suffix("log")
        .max_log_files(7)
        .build(paths.logs())?;
    let (writer, guard) = tracing_appender::non_blocking(appender);
    let filter = EnvFilter::try_from_env("AGENT_BRIDGE_LOG")
        .unwrap_or_else(|_| EnvFilter::new("info,sqlx=warn"));
    let file_layer = tracing_subscriber::fmt::layer()
        .with_writer(writer)
        .with_ansi(false)
        .with_target(false);
    let stderr_layer = to_stderr.then(|| {
        tracing_subscriber::fmt::layer()
            .with_writer(std::io::stderr)
            .with_target(false)
    });
    tracing_subscriber::registry()
        .with(filter)
        .with(file_layer)
        .with(stderr_layer)
        .try_init()?;
    Ok(guard)
}

fn without_delay(listener: TcpListener) -> impl Listener<Io = TcpStream, Addr = SocketAddr> {
    listener.tap_io(|stream| {
        if let Err(error) = stream.set_nodelay(true) {
            tracing::debug!(%error, "could not turn off delayed sending on a connection");
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn connections_send_small_writes_at_once() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let mut listener = without_delay(listener);
        let _client = TcpStream::connect(address).await.unwrap();
        let (stream, _) = listener.accept().await;
        assert!(stream.nodelay().unwrap());
    }
}
