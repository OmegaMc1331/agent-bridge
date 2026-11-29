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
