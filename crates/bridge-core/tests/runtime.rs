use std::sync::Arc;
use std::time::Duration;

use bridge_core::launch;
use bridge_core::model::{LaunchConfiguration, SessionId};
use bridge_core::runtime::{
    InputError, RuntimeConfig, RuntimeExit, RuntimeStatus, SessionRuntime, StartError, Supervisor,
};
use bridge_core::terminal::{RingRead, TerminalSize};
use tokio::sync::mpsc;

const WAIT: Duration = Duration::from_secs(20);

struct Harness {
    supervisor: Supervisor,
    exits: mpsc::UnboundedReceiver<RuntimeExit>,
    _dir: tempfile::TempDir,
}

impl Harness {
    fn new() -> Self {
        let config = RuntimeConfig {
            stop_grace: Duration::from_millis(700),
            ..RuntimeConfig::default()
        };
        let (supervisor, exits) = Supervisor::new(config);
        Self {
            supervisor,
            exits,
            _dir: tempfile::tempdir().expect("temporary directory"),
        }
    }

    fn start(&self, args: &[&str]) -> Arc<SessionRuntime> {
        let id = SessionId::new_v4();
        let config = LaunchConfiguration {
            profile_id: None,
            profile_name: "Fixture".into(),
            command: bridge_fixture::binary_path()
                .to_str()
                .expect("fixture path is UTF-8")
                .into(),
            args: args.iter().map(|arg| (*arg).to_owned()).collect(),
            env: Default::default(),
        };
        let spec = launch::spawn_spec(
            &config,
            self._dir.path(),
            id,
            TerminalSize { cols: 80, rows: 24 },
        )
        .expect("fixture resolves");
        self.supervisor.start(id, &spec).expect("fixture starts")
    }

    async fn next_exit(&mut self) -> RuntimeExit {
        tokio::time::timeout(WAIT, self.exits.recv())
            .await
            .expect("session exits in time")
            .expect("supervisor is alive")
    }
}

async fn wait_for_screen(runtime: &SessionRuntime, needle: &str) {
    let mut output = runtime.subscribe_output();
    let found = tokio::time::timeout(WAIT, async {
        loop {
            if runtime
                .screen_text()
                .iter()
                .any(|line| line.contains(needle))
            {
                return;
            }
            if output.changed().await.is_err() {
                return;
            }
        }
    })
    .await;
    assert!(
        found.is_ok()
            && runtime
                .screen_text()
                .iter()
                .any(|line| line.contains(needle)),
        "`{needle}` not found in {:?}",
        runtime.screen_text()
    );
}

fn stream_text(runtime: &SessionRuntime) -> String {
    match runtime.read_from(0, usize::MAX) {
        RingRead::Bytes(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        RingRead::UpToDate => String::new(),
        RingRead::Evicted => panic!("output was evicted"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn input_from_the_controller_reaches_the_program() {
    let mut harness = Harness::new();
    let runtime = harness.start(&["lines"]);
    wait_for_screen(&runtime, "READY").await;
    let client = runtime.attach();
    assert!(client.is_controller());
    client.write(b"hello bridge\r".to_vec()).await.unwrap();
    wait_for_screen(&runtime, "LINE hello bridge").await;
    assert!(stream_text(&runtime).contains("LINE hello bridge"));
    Arc::clone(&runtime).terminate(Duration::from_secs(2)).await;
    let exit = harness.next_exit().await;
    assert_eq!(exit.session_id, runtime.id());
    assert!(runtime.is_exited());
}

#[tokio::test(flavor = "multi_thread")]
async fn control_is_exclusive_and_passes_to_the_oldest_viewer() {
    let mut harness = Harness::new();
    let runtime = harness.start(&["lines"]);
    wait_for_screen(&runtime, "READY").await;
    let first = runtime.attach();
    let second = runtime.attach();
    let third = runtime.attach();
    assert!(first.is_controller());
    assert!(!second.is_controller());
    assert_eq!(
        second.write(b"nope\r".to_vec()).await,
        Err(InputError::NotController)
    );
    assert_eq!(
        second.resize(TerminalSize { cols: 90, rows: 20 }),
        Err(InputError::NotController)
    );
    third.take_control();
    assert!(third.is_controller());
    assert!(!first.is_controller());
    drop(third);
    assert!(first.is_controller());
    drop(first);
    assert!(second.is_controller());
    assert_eq!(runtime.view().controller, Some(second.id()));
    drop(second);
    assert_eq!(runtime.view().controller, None);
    runtime.terminate(Duration::from_secs(2)).await;
    harness.next_exit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn queries_are_answered_while_no_browser_is_attached() {
    let mut harness = Harness::new();
    let runtime = harness.start(&["cursor-report"]);
    wait_for_screen(&runtime, "REPORT ^[[3;5R").await;
    runtime.terminate(Duration::from_secs(2)).await;
    harness.next_exit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn exit_status_and_final_output_are_reported() {
    let mut harness = Harness::new();
    let runtime = harness.start(&["exit", "7"]);
    let exit = harness.next_exit().await;
    assert_eq!(exit.status.code, Some(7));
    assert_eq!(exit.instance, runtime.instance());
    assert!(String::from_utf8_lossy(&exit.snapshot.data).contains("EXITING"));
    assert_eq!(runtime.status(), RuntimeStatus::Exited(exit.status.clone()));
    let client = runtime.attach();
    assert_eq!(client.write(b"x".to_vec()).await, Err(InputError::Closed));
}

#[tokio::test(flavor = "multi_thread")]
async fn stopping_kills_programs_that_ignore_hangup() {
    let mut harness = Harness::new();
    let runtime = harness.start(&["ignore-hangup"]);
    wait_for_screen(&runtime, "IGNORING").await;
    let pid = runtime.pid();
    assert!(harness.supervisor.stop(runtime.id()).await);
    let exit = harness.next_exit().await;
    assert!(!exit.status.success());
    assert!(!bridge_fixture::process_alive(pid));
}

#[tokio::test(flavor = "multi_thread")]
async fn resizing_reaches_the_program_and_viewers() {
    let mut harness = Harness::new();
    let runtime = harness.start(&["size"]);
    wait_for_screen(&runtime, "SIZE 80x24").await;
    let controller = runtime.attach();
    let mut view = runtime.subscribe_view();
    view.borrow_and_update();
    let applied = controller
        .resize(TerminalSize {
            cols: 100,
            rows: 30,
        })
        .unwrap();
    assert_eq!(
        applied,
        TerminalSize {
            cols: 100,
            rows: 30
        }
    );
    assert!(view.has_changed().unwrap());
    assert_eq!(view.borrow().size, applied);
    wait_for_screen(&runtime, "SIZE 100x30").await;
    assert_eq!(runtime.snapshot().size, applied);
    runtime.terminate(Duration::from_secs(2)).await;
    harness.next_exit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_runs_at_most_once_and_stale_removals_are_ignored() {
    let mut harness = Harness::new();
    let runtime = harness.start(&["sleep", "60"]);
    wait_for_screen(&runtime, "SLEEPING").await;
    let config = LaunchConfiguration {
        profile_id: None,
        profile_name: "Fixture".into(),
        command: bridge_fixture::binary_path().to_string_lossy().into_owned(),
        args: vec!["sleep".into(), "60".into()],
        env: Default::default(),
    };
    let spec = launch::spawn_spec(
        &config,
        harness._dir.path(),
        runtime.id(),
        TerminalSize { cols: 80, rows: 24 },
    )
    .unwrap();
    assert!(matches!(
        harness.supervisor.start(runtime.id(), &spec),
        Err(StartError::AlreadyRunning)
    ));
    assert!(
        harness
            .supervisor
            .remove(runtime.id(), runtime.instance() + 1)
            .is_none()
    );
    assert_eq!(harness.supervisor.live_count(), 1);
    harness.supervisor.stop_all().await;
    let exit = harness.next_exit().await;
    assert!(
        harness
            .supervisor
            .remove(exit.session_id, exit.instance)
            .is_some()
    );
    assert_eq!(harness.supervisor.live_count(), 0);
}

async fn wait_for_unread(runtime: &SessionRuntime, expected: bool) {
    let mut unread = runtime.subscribe_unread();
    tokio::time::timeout(
        Duration::from_secs(10),
        unread.wait_for(|value| *value == expected),
    )
    .await
    .expect("unread state changes in time")
    .expect("runtime is alive");
}

#[tokio::test(flavor = "multi_thread")]
async fn hidden_views_give_up_control_and_output_they_miss_is_unread() {
    let mut harness = Harness::new();
    let runtime = harness.start(&["lines"]);
    wait_for_screen(&runtime, "READY").await;
    assert!(runtime.unread(), "output without any viewer is unread");
    let hidden = runtime.attach();
    assert!(hidden.is_controller());
    hidden.set_visible(false);
    assert!(
        hidden.is_controller(),
        "a hidden view keeps control while nobody else watches"
    );
    let shown = runtime.attach();
    assert!(
        shown.is_controller(),
        "a visible view takes control from a hidden one"
    );
    assert!(
        runtime.unread(),
        "attaching alone does not mark output as seen"
    );
    shown.set_visible(true);
    assert!(!runtime.unread());
    assert_eq!(runtime.seen_offset(), runtime.end_offset());

    shown.write(b"while watched\r".to_vec()).await.unwrap();
    wait_for_screen(&runtime, "LINE while watched").await;
    assert!(!runtime.unread(), "output shown in a visible view is seen");

    shown.set_visible(false);
    assert!(
        shown.is_controller(),
        "control stays when no visible view remains"
    );
    hidden.set_visible(true);
    assert!(
        hidden.is_controller(),
        "control moves to the view that became visible"
    );
    hidden.set_visible(false);
    hidden.write(b"while hidden\r".to_vec()).await.unwrap();
    wait_for_unread(&runtime, true).await;
    assert!(runtime.seen_offset() < runtime.end_offset());
    runtime.mark_seen();
    assert!(!runtime.unread());
    drop(hidden);
    assert!(shown.is_controller());
    runtime.terminate(Duration::from_secs(2)).await;
    harness.next_exit().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn unresponsive_clients_lose_control_to_clients_on_screen_and_do_not_take_it_back() {
    let mut harness = Harness::new();
    let runtime = harness.start(&["lines"]);
    wait_for_screen(&runtime, "READY").await;
    let frozen = runtime.attach();
    frozen.set_visible(true);
    assert!(frozen.is_controller());
    frozen.set_responsive(false);
    assert!(
        frozen.is_controller(),
        "an unresponsive client keeps control while nobody else watches"
    );
    let newcomer = runtime.attach();
    assert!(
        newcomer.is_controller(),
        "a client that attaches takes control from an unresponsive one"
    );
    frozen.set_responsive(true);
    frozen.set_visible(true);
    assert!(
        newcomer.is_controller(),
        "answering again does not bring control back"
    );
    assert_eq!(
        frozen.write(b"stale\r".to_vec()).await,
        Err(InputError::NotController)
    );

    let watcher = runtime.attach();
    watcher.set_visible(true);
    newcomer.set_responsive(false);
    assert!(
        frozen.is_controller(),
        "control passes to the first client on screen"
    );
    frozen.set_responsive(false);
    assert!(watcher.is_controller());
    drop(watcher);
    assert!(
        frozen.is_controller(),
        "with only unresponsive clients left, the oldest holds control"
    );
    newcomer.set_responsive(true);
    newcomer.set_visible(false);
    drop(frozen);
    assert!(newcomer.is_controller());

    runtime.mark_seen();
    let shown = runtime.attach();
    shown.set_visible(true);
    shown.set_responsive(false);
    shown.write(b"while frozen\r".to_vec()).await.unwrap();
    wait_for_unread(&runtime, true).await;
    shown.set_responsive(true);
    assert!(
        !runtime.unread(),
        "output is seen once the view answers again"
    );
    assert_eq!(runtime.diagnostics().transport.unresponsive_clients, 0);
    drop(shown);
    drop(newcomer);
    runtime.terminate(Duration::from_secs(2)).await;
    harness.next_exit().await;
}
