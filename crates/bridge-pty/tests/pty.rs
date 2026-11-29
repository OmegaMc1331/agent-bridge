use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use bridge_pty::{
    ExitStatus, ProgramKind, PtyControl, PtySize, PtyWriter, ResolvedProgram, SpawnError,
    SpawnSpec, spawn,
};

const TIMEOUT: Duration = Duration::from_secs(20);

struct Session {
    control: PtyControl,
    writer: PtyWriter,
    output: Arc<Mutex<Vec<u8>>>,
    reader: Option<thread::JoinHandle<()>>,
    exit: mpsc::Receiver<ExitStatus>,
    size: PtySize,
}

fn fixture_program() -> ResolvedProgram {
    ResolvedProgram {
        path: bridge_fixture::binary_path(),
        kind: ProgramKind::Native,
    }
}

fn spec(program: ResolvedProgram, args: &[&str], size: PtySize) -> SpawnSpec {
    SpawnSpec {
        program,
        args: args.iter().map(|a| (*a).to_owned()).collect(),
        cwd: std::env::temp_dir(),
        env_set: vec![("TERM".into(), "xterm-256color".into())],
        env_remove: Vec::new(),
        size,
    }
}

fn start(args: &[&str]) -> Session {
    start_spec(spec(
        fixture_program(),
        args,
        PtySize {
            cols: 100,
            rows: 30,
        },
    ))
}

fn start_spec(spec: SpawnSpec) -> Session {
    let spawned = spawn(&spec).expect("spawn fixture");
    let output = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&output);
    let reader = thread::spawn(move || {
        spawned
            .reader
            .run(|chunk| sink.lock().expect("output lock").extend_from_slice(chunk));
    });
    let (exit_tx, exit) = mpsc::channel();
    let waiter = spawned.waiter;
    thread::spawn(move || {
        if let Ok(status) = waiter.wait() {
            let _ = exit_tx.send(status);
        }
    });
    Session {
        control: spawned.control,
        writer: spawned.writer,
        output,
        reader: Some(reader),
        exit,
        size: spec.size,
    }
}

impl Session {
    fn screen(&self) -> avt::Terminal {
        let bytes = self.output.lock().expect("output lock").clone();
        let mut terminal =
            avt::Terminal::new(usize::from(self.size.cols), usize::from(self.size.rows))
                .expect("valid terminal size");
        terminal.feed(String::from_utf8_lossy(&bytes).as_ref());
        terminal
    }

    fn text(&self) -> String {
        self.screen()
            .screen()
            .visible_rows()
            .map(|row| row.text().trim_end().to_owned())
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn wait_for(&self, needle: &str) -> String {
        let deadline = Instant::now() + TIMEOUT;
        loop {
            let text = self.text();
            if text.contains(needle) {
                return text;
            }
            assert!(
                Instant::now() < deadline,
                "timed out waiting for {needle:?}; screen:\n{text}"
            );
            thread::sleep(Duration::from_millis(20));
        }
    }

    fn send(&mut self, bytes: &[u8]) {
        self.writer.write_all(bytes).expect("write to pty");
        self.writer.flush().expect("flush pty");
    }

    fn resize(&mut self, size: PtySize) {
        self.control.resize(size).expect("resize pty");
        self.size = size;
    }

    fn wait_exit(&self) -> ExitStatus {
        self.exit.recv_timeout(TIMEOUT).expect("process exit")
    }

    fn stop(mut self) {
        self.control.hang_up();
        if self.exit.recv_timeout(Duration::from_secs(3)).is_err() {
            self.control.kill_tree();
        }
        self.control.close();
        if let Some(reader) = self.reader.take() {
            reader.join().expect("reader thread");
        }
    }
}

#[test]
fn line_input_round_trips() {
    let mut session = start(&["lines"]);
    session.wait_for("READY");
    session.send(b"hello agent\r");
    session.wait_for("LINE hello agent");
    session.stop();
}

#[test]
fn raw_keys_reach_the_program_unaltered() {
    let mut session = start(&["echo-keys"]);
    session.wait_for("READY");
    session.send(b"\x1b[A");
    session.wait_for("IN 1b 5b 41");
    session.send(&[0x03]);
    session.wait_for("IN 03");
    session.send("é".as_bytes());
    session.wait_for("IN c3 a9");
    session.send(b"q");
    session.wait_for("BYE");
    assert!(session.wait_exit().success());
    session.stop();
}

#[test]
fn ctrl_c_interrupts_a_cooked_program() {
    let mut session = start(&["interrupt"]);
    session.wait_for("READY");
    session.send(&[0x03]);
    session.wait_for("INTERRUPTED");
    let status = session.wait_exit();
    assert_eq!(status.code, Some(130));
    session.stop();
}

#[test]
fn colors_are_preserved() {
    let session = start(&["colors"]);
    session.wait_for("DONE");
    let terminal = session.screen();
    let row = terminal.screen().row(0).unwrap();
    let cell_at = |needle: &str| {
        let col = row.text().find(needle).unwrap();
        row.cells()[col]
    };
    assert_eq!(
        cell_at("red").pen().foreground(),
        Some(avt::Color::Indexed(1))
    );
    assert!(cell_at("bold-green").pen().is_bold());
    assert_eq!(
        cell_at("indexed").pen().foreground(),
        Some(avt::Color::Indexed(208))
    );
    assert_eq!(
        cell_at("true").pen().foreground(),
        Some(avt::Color::RGB(avt::Rgb {
            r: 10,
            g: 20,
            b: 30
        }))
    );
    assert!(cell_at("under-inverse").pen().is_underline());
    assert!(cell_at("under-inverse").pen().is_inverse());
    session.stop();
}

#[test]
fn unicode_written_byte_by_byte_is_reassembled() {
    let session = start(&["unicode"]);
    let text = session.wait_for("DONE");
    assert!(text.contains("é漢字🙂 ok"), "screen:\n{text}");
    session.stop();
}

#[test]
fn cursor_movement_is_honoured() {
    let session = start(&["cursor"]);
    session.wait_for("DONE");
    let terminal = session.screen();
    let rows: Vec<String> = terminal
        .screen()
        .visible_rows()
        .map(|row| row.text().trim_end().to_owned())
        .collect();
    assert_eq!(rows[0], "top-left");
    assert_eq!(rows[2], "    third-row");
    assert_eq!(rows[4], "line-fixy");
    session.stop();
}

#[test]
fn alternate_screen_restores_the_primary_screen() {
    let mut session = start(&["alt-screen"]);
    let text = session.wait_for("ALT SCREEN");
    assert!(!text.contains("PRIMARY"), "screen:\n{text}");
    session.send(b"x");
    let text = session.wait_for("BACK");
    assert!(text.contains("PRIMARY"), "screen:\n{text}");
    assert!(!text.contains("ALT SCREEN"), "screen:\n{text}");
    session.stop();
}

#[test]
fn resize_reaches_the_program() {
    let mut session = start(&["size"]);
    session.wait_for("SIZE 100x30");
    session.resize(PtySize { cols: 80, rows: 24 });
    session.wait_for("SIZE 80x24");
    session.stop();
}

#[test]
fn large_output_is_read_without_stalling() {
    let total = 4 * 1024 * 1024;
    let session = start(&["flood", &total.to_string()]);
    let started = Instant::now();
    session.wait_for("FLOOD DONE");
    let received = session.output.lock().unwrap().len();
    if cfg!(unix) {
        assert!(received >= total, "received {received} of {total} bytes");
    }
    assert!(started.elapsed() < TIMEOUT);
    session.stop();
}

#[test]
fn sessions_are_independent() {
    let mut first = start(&["lines"]);
    let mut second = start(&["lines"]);
    first.wait_for("READY");
    second.wait_for("READY");
    first.send(b"alpha\r");
    second.send(b"beta\r");
    let first_text = first.wait_for("LINE alpha");
    let second_text = second.wait_for("LINE beta");
    assert!(!first_text.contains("beta"));
    assert!(!second_text.contains("alpha"));
    first.stop();
    second.stop();
}

#[test]
fn exit_code_is_reported() {
    let session = start(&["exit", "7"]);
    assert_eq!(session.wait_exit().code, Some(7));
    session.stop();
}

#[test]
fn environment_overrides_and_removals_apply() {
    unsafe { std::env::set_var("AB_PTY_REMOVED", "present") };
    let mut spec = spec(
        fixture_program(),
        &["env", "AB_PTY_SET", "AB_PTY_REMOVED"],
        PtySize {
            cols: 100,
            rows: 30,
        },
    );
    spec.env_set
        .push(("AB_PTY_SET".into(), "value with spaces".into()));
    spec.env_remove.push("AB_PTY_REMOVED".into());
    let session = start_spec(spec);
    let text = session.wait_for("DONE");
    assert!(text.contains("ENV AB_PTY_SET=value with spaces"), "{text}");
    assert!(text.contains("ENV AB_PTY_REMOVED=<unset>"), "{text}");
    session.stop();
}

#[test]
fn missing_working_directory_is_rejected() {
    let mut spec = spec(fixture_program(), &["lines"], PtySize::default());
    spec.cwd = PathBuf::from("/definitely/not/a/real/dir");
    assert!(matches!(
        spawn(&spec),
        Err(SpawnError::InvalidWorkingDirectory(_))
    ));
}

#[test]
fn stopping_terminates_the_whole_process_tree() {
    let dir = tempfile::tempdir().unwrap();
    let pid_file = dir.path().join("pids");
    let session = start(&["tree", "2", pid_file.to_str().unwrap()]);
    session.wait_for("TREE READY");
    let pids = wait_for_pids(&pid_file, 7);
    assert!(pids.iter().all(|pid| bridge_fixture::process_alive(*pid)));
    session.control.hang_up();
    thread::sleep(Duration::from_millis(500));
    session.control.kill_tree();
    let deadline = Instant::now() + TIMEOUT;
    while pids.iter().any(|pid| bridge_fixture::process_alive(*pid)) {
        assert!(Instant::now() < deadline, "processes survived: {pids:?}");
        thread::sleep(Duration::from_millis(50));
    }
    session.stop();
}

#[test]
fn a_hang_up_right_after_spawning_still_reaches_the_program() {
    for delay_ms in [0, 1, 2, 3, 4, 5, 6, 8, 12] {
        for attempt in 1..=3 {
            let session = start(&["lines"]);
            thread::sleep(Duration::from_millis(delay_ms));
            session.control.hang_up();
            let exited = session.exit.recv_timeout(Duration::from_secs(2));
            assert!(
                exited.is_ok(),
                "hang-up {delay_ms} ms after spawning (attempt {attempt}) never reached the program"
            );
            session.stop();
        }
    }
}

#[test]
fn programs_ignoring_hangup_are_killed() {
    let session = start(&["ignore-hangup"]);
    session.wait_for("IGNORING");
    session.control.hang_up();
    if cfg!(unix) {
        assert!(
            session
                .exit
                .recv_timeout(Duration::from_millis(800))
                .is_err()
        );
    }
    session.control.kill_tree();
    session.wait_exit();
    session.stop();
}

#[test]
fn close_unblocks_the_reader_while_the_program_runs() {
    let mut session = start(&["sleep", "600"]);
    session.wait_for("SLEEPING");
    let reader = session.reader.take().unwrap();
    session.control.close();
    let started = Instant::now();
    while !reader.is_finished() {
        assert!(started.elapsed() < TIMEOUT, "reader still blocked");
        thread::sleep(Duration::from_millis(20));
    }
    reader.join().unwrap();
    session.control.kill_tree();
    session.wait_exit();
}

fn wait_for_pids(path: &Path, count: usize) -> Vec<u32> {
    let deadline = Instant::now() + TIMEOUT;
    loop {
        let pids: Vec<u32> = std::fs::read_to_string(path)
            .unwrap_or_default()
            .lines()
            .filter_map(|line| line.trim().parse().ok())
            .collect();
        if pids.len() >= count {
            return pids;
        }
        assert!(
            Instant::now() < deadline,
            "only {} pids recorded",
            pids.len()
        );
        thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(windows)]
#[test]
fn batch_launchers_receive_arguments_exactly() {
    let dir = tempfile::tempdir().unwrap();
    let launcher = dir.path().join("fixture launcher.cmd");
    std::fs::write(
        &launcher,
        format!(
            "@echo off\r\n\"{}\" args %*\r\n",
            bridge_fixture::binary_path().display()
        ),
    )
    .unwrap();
    let program = ResolvedProgram {
        path: launcher,
        kind: ProgramKind::BatchScript,
    };
    let session = start_spec(spec(
        program,
        &[
            "plain",
            "two words",
            "a&b",
            "x|y",
            "<in>",
            "^caret",
            "semi;colon",
            r"C:\dir\",
        ],
        PtySize {
            cols: 100,
            rows: 30,
        },
    ));
    let text = session.wait_for("DONE");
    for expected in [
        "ARG [plain]",
        "ARG [two words]",
        "ARG [a&b]",
        "ARG [x|y]",
        "ARG [<in>]",
        "ARG [^caret]",
        "ARG [semi;colon]",
        r"ARG [C:\dir\]",
    ] {
        assert!(
            text.contains(expected),
            "missing {expected}; screen:\n{text}"
        );
    }
    session.stop();
}
