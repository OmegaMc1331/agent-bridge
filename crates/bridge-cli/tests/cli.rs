use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

const WAIT: Duration = Duration::from_secs(20);

struct Home {
    dir: tempfile::TempDir,
}

impl Home {
    fn new() -> Self {
        Self {
            dir: tempfile::tempdir().expect("temporary home"),
        }
    }

    fn data(&self) -> PathBuf {
        self.dir.path().join("data")
    }

    fn run(&self, args: &[&str]) -> Run {
        self.run_with(args, &[])
    }

    fn run_with(&self, args: &[&str], environment: &[(&str, &str)]) -> Run {
        let started = Instant::now();
        let output = Command::new(env!("CARGO_BIN_EXE_agent-bridge"))
            .args(args)
            .env("AGENT_BRIDGE_HOME", self.data())
            .env_remove("AGENT_BRIDGE_PORT")
            .envs(environment.iter().copied())
            .stdin(Stdio::null())
            .output()
            .expect("agent-bridge runs");
        Run {
            output,
            elapsed: started.elapsed(),
        }
    }

    fn info(&self) -> Option<Value> {
        let bytes = std::fs::read(self.data().join("daemon.json")).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    fn token(&self) -> String {
        self.info().expect("daemon.json")["token"]
            .as_str()
            .expect("token")
            .to_owned()
    }

    fn call(&self, port: u16, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .into();
        let request = ureq::http::Request::builder()
            .method(method)
            .uri(format!("http://127.0.0.1:{port}{path}"))
            .header("Authorization", format!("Bearer {}", self.token()));
        let response = match body {
            Some(body) => agent.run(
                request
                    .header("Content-Type", "application/json")
                    .body(body.to_string())
                    .expect("request"),
            ),
            None => agent.run(request.body(()).expect("request")),
        }
        .expect("daemon answers");
        let status = response.status().as_u16();
        let text = response.into_body().read_to_string().unwrap_or_default();
        (status, serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    fn wait_until_stopped(&self) {
        let deadline = Instant::now() + WAIT;
        while self.run(&["status"]).code() != 3 {
            assert!(Instant::now() < deadline, "the daemon did not go away");
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let stopped = self.run(&["stop", "--yes"]);
        if stopped.code() != 0
            && let Some(pid) = self.info().and_then(|info| info["pid"].as_u64())
        {
            kill(u32::try_from(pid).expect("pid"));
        }
    }
}

struct Run {
    output: Output,
    elapsed: Duration,
}

impl Run {
    fn code(&self) -> i32 {
        self.output.status.code().unwrap_or(-1)
    }

    fn stdout(&self) -> String {
        String::from_utf8_lossy(&self.output.stdout).into_owned()
    }

    fn stderr(&self) -> String {
        String::from_utf8_lossy(&self.output.stderr).into_owned()
    }

    fn json(&self) -> Value {
        serde_json::from_str(self.stdout().trim()).expect("JSON output")
    }

    #[track_caller]
    fn succeeds(&self) -> &Self {
        assert_eq!(
            self.code(),
            0,
            "stdout: {}\nstderr: {}",
            self.stdout(),
            self.stderr()
        );
        self
    }
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .expect("bind")
        .local_addr()
        .expect("address")
        .port()
}

fn kill(pid: u32) {
    let pid = pid.to_string();
    let status = if cfg!(windows) {
        Command::new("taskkill")
            .args(["/F", "/PID", &pid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
    } else {
        Command::new("kill").args(["-KILL", &pid]).status()
    };
    assert!(status.expect("kill runs").success(), "could not kill {pid}");
}

fn git_repository(root: &Path) -> PathBuf {
    let repo = root.join("project");
    std::fs::create_dir_all(&repo).expect("repo dir");
    let git = |args: &[&str]| {
        let output = Command::new("git")
            .args([
                "-c",
                "user.name=Agent Bridge Tests",
                "-c",
                "user.email=tests@agent-bridge.invalid",
                "-c",
                "init.defaultBranch=main",
                "-c",
                "commit.gpgsign=false",
            ])
            .arg("-C")
            .arg(&repo)
            .args(args)
            .output()
            .expect("git");
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    git(&["init", "--quiet"]);
    std::fs::write(repo.join("README.md"), "hi\n").expect("readme");
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "init"]);
    repo
}

#[test]
fn the_daemon_lifecycle_is_driven_from_the_command_line() {
    let home = Home::new();
    let port = free_port();
    let port_text = port.to_string();

    let status = home.run(&["status"]);
    assert_eq!(status.code(), 3);
    assert!(status.stdout().contains("not running"));
    assert_eq!(
        home.run(&["status", "--json"]).json(),
        json!({"running": false})
    );
    assert_eq!(home.run(&["open"]).code(), 3);
    assert!(
        home.run(&["stop"])
            .succeeds()
            .stdout()
            .contains("not running")
    );

    let started = home.run(&["start", "--port", &port_text]);
    started.succeeds();
    assert!(
        started
            .stdout()
            .contains(&format!("started at http://localhost:{port}")),
        "{}",
        started.stdout()
    );
    assert!(started.elapsed < Duration::from_secs(15));

    let status = home.run(&["status", "--json"]);
    status.succeeds();
    let status = status.json();
    assert_eq!(status["running"], true);
    assert_eq!(status["port"], port);
    assert_eq!(status["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(status["sessions"]["active"], 0);
    let human = home.run(&["status"]);
    human.succeeds();
    assert!(human.stdout().contains(&format!("http://localhost:{port}")));

    let other_port = free_port().to_string();
    let conflict = home.run(&["start", "--port", &other_port]);
    assert_eq!(conflict.code(), 1);
    assert!(
        conflict
            .stderr()
            .contains(&format!("already running on port {port}")),
        "{}",
        conflict.stderr()
    );
    let again = home.run(&["start"]);
    again.succeeds();
    assert!(again.stdout().contains("already running"));
    let foreground = home.run(&["start", "--foreground"]);
    assert_eq!(foreground.code(), 1);
    assert!(foreground.stderr().contains("already running"));

    let link = home.run(&["--no-browser", "--port", &port_text]);
    link.succeeds();
    let stdout = link.stdout();
    let code = stdout
        .split("#launch=")
        .nth(1)
        .map(|rest| rest.trim().to_owned())
        .expect("a single-use sign-in link");
    let (status, token) = home.call(
        port,
        "POST",
        "/api/v1/auth/exchange",
        Some(json!({"code": code})),
    );
    assert_eq!(status, 200, "{token}");
    let (status, _) = home.call(
        port,
        "POST",
        "/api/v1/auth/exchange",
        Some(json!({"code": code})),
    );
    assert_eq!(status, 401);

    let stopped = home.run(&["stop"]);
    stopped.succeeds();
    assert!(stopped.stdout().contains("Agent Bridge stopped."));
    assert_eq!(home.run(&["status"]).code(), 3);
    assert!(home.info().is_none());
}

#[test]
fn a_port_held_by_another_program_is_reported_and_never_replaced() {
    let home = Home::new();
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = listener.local_addr().expect("address").port();
    let failed = home.run(&["start", "--port", &port.to_string()]);
    assert_eq!(failed.code(), 1);
    assert!(
        failed
            .stderr()
            .contains(&format!("port {port} is already in use")),
        "{}",
        failed.stderr()
    );
    assert_eq!(home.run(&["status"]).code(), 3);
    drop(listener);
}

#[test]
fn a_killed_daemon_takes_its_agents_down_and_leaves_interrupted_sessions() {
    let home = Home::new();
    let port = free_port();
    let port_text = port.to_string();
    home.run(&["start", "--port", &port_text]).succeeds();

    let (status, profile) = home.call(
        port,
        "POST",
        "/api/v1/agents",
        Some(json!({
            "id": "sleeper",
            "name": "Sleeper",
            "command": bridge_fixture::binary_path().to_string_lossy(),
            "args": ["sleep", "120"],
        })),
    );
    assert_eq!(status, 201, "{profile}");
    let repo = git_repository(home.dir.path());
    let (status, project) = home.call(
        port,
        "POST",
        "/api/v1/projects",
        Some(json!({"path": repo.to_string_lossy()})),
    );
    assert_eq!(status, 201, "{project}");
    let (status, session) = home.call(
        port,
        "POST",
        "/api/v1/sessions",
        Some(json!({"project_id": project["id"], "profile_id": "sleeper"})),
    );
    assert_eq!(status, 201, "{session}");
    assert_eq!(session["status"], "running");
    let session_id = session["id"].as_str().expect("id").to_owned();
    let agent_pid = u32::try_from(session["process_id"].as_u64().expect("agent pid")).expect("pid");
    assert!(bridge_fixture::process_alive(agent_pid));

    let refused = home.run(&["stop"]);
    assert_eq!(refused.code(), 1);
    assert!(
        refused
            .stderr()
            .contains("1 agent session is still running"),
        "{}",
        refused.stderr()
    );
    assert_eq!(home.run(&["status"]).code(), 0);

    let daemon_pid = u32::try_from(
        home.info().expect("daemon.json")["pid"]
            .as_u64()
            .expect("pid"),
    )
    .expect("pid");
    kill(daemon_pid);
    home.wait_until_stopped();
    let deadline = Instant::now() + WAIT;
    while bridge_fixture::process_alive(agent_pid) {
        assert!(Instant::now() < deadline, "the agent outlived its daemon");
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(
        home.info().is_none(),
        "stale discovery file was not removed"
    );

    home.run(&["start", "--port", &port_text]).succeeds();
    let (status, restored) =
        home.call(port, "GET", &format!("/api/v1/sessions/{session_id}"), None);
    assert_eq!(status, 200);
    assert_eq!(restored["status"], "interrupted", "{restored}");
    assert!(restored["live"].is_null());
    assert!(
        restored["error"]
            .as_str()
            .is_some_and(|reason| reason.contains("stopped unexpectedly"))
    );
    let status = home.run(&["status", "--json"]).json();
    assert_eq!(status["sessions"]["active"], 0);
    home.run(&["stop"]).succeeds();
}

fn unique(label: &str) -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_nanos();
    format!("{label}-{nanos:x}-{}", std::process::id())
}

fn files_under(root: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(&dir).expect("read dir") {
            let path = entry.expect("entry").path();
            if path.is_dir() {
                pending.push(path);
            } else {
                found.push(path);
            }
        }
    }
    found
}

fn contains(haystack: &[u8], needle: &str) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle.as_bytes())
}

fn type_into_session(port: u16, session_id: &str, token: &str, line: &str) {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    use tokio_tungstenite::tungstenite::http::HeaderValue;
    use tokio_tungstenite::tungstenite::stream::MaybeTlsStream;
    use tokio_tungstenite::tungstenite::{self, Message};

    let mut request = format!("ws://127.0.0.1:{port}/ws/v1/sessions/{session_id}")
        .into_client_request()
        .expect("request");
    request.headers_mut().insert(
        "Sec-WebSocket-Protocol",
        HeaderValue::from_str(&format!("agent-bridge.v1, auth.{token}")).expect("header"),
    );
    let (mut socket, _) = tungstenite::connect(request).expect("terminal socket");
    if let MaybeTlsStream::Plain(stream) = socket.get_mut() {
        stream
            .set_read_timeout(Some(Duration::from_millis(200)))
            .expect("timeout");
    }
    socket
        .send(Message::Binary(format!("{line}\r").into_bytes().into()))
        .expect("input");
    let echoed = format!("LINE {line}");
    let mut screen = Vec::new();
    let deadline = Instant::now() + WAIT;
    while !contains(&screen, &echoed) {
        assert!(
            Instant::now() < deadline,
            "the agent never echoed the input"
        );
        match socket.read() {
            Ok(Message::Binary(frame)) if frame.first() == Some(&1) => {
                screen.extend_from_slice(&frame[9..]);
            }
            Ok(Message::Binary(frame)) if frame.first() == Some(&2) => {
                screen.extend_from_slice(&frame[13..]);
            }
            Ok(_) => {}
            Err(tungstenite::Error::Io(error))
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock
                        | std::io::ErrorKind::TimedOut
                        | std::io::ErrorKind::Interrupted
                ) => {}
            Err(error) => panic!("terminal socket failed: {error}"),
        }
    }
    let _ = socket.close(None);
}

#[test]
fn logs_and_stored_state_never_hold_terminal_traffic_or_secrets() {
    let home = Home::new();
    let port = free_port();
    let inherited = unique("inherited-secret");
    let typed = unique("typed-input");
    home.run_with(
        &["start", "--port", &port.to_string()],
        &[
            ("AGENT_BRIDGE_LOG", "trace"),
            ("AGENT_BRIDGE_TEST_INHERITED_SECRET", &inherited),
        ],
    )
    .succeeds();
    let cli_token = home.token();

    let (status, profile) = home.call(
        port,
        "POST",
        "/api/v1/agents",
        Some(json!({
            "id": "echo",
            "name": "Echo",
            "command": bridge_fixture::binary_path().to_string_lossy(),
            "args": ["lines"],
        })),
    );
    assert_eq!(status, 201, "{profile}");
    let repo = git_repository(home.dir.path());
    let (status, project) = home.call(
        port,
        "POST",
        "/api/v1/projects",
        Some(json!({"path": repo.to_string_lossy()})),
    );
    assert_eq!(status, 201, "{project}");
    let (status, session) = home.call(
        port,
        "POST",
        "/api/v1/sessions",
        Some(json!({"project_id": project["id"], "profile_id": "echo"})),
    );
    assert_eq!(status, 201, "{session}");
    let session_id = session["id"].as_str().expect("id").to_owned();

    let (status, launch) = home.call(port, "POST", "/api/v1/auth/launch-code", None);
    assert_eq!(status, 200, "{launch}");
    let launch_code = launch["code"].as_str().expect("code").to_owned();
    let (status, exchanged) = home.call(
        port,
        "POST",
        "/api/v1/auth/exchange",
        Some(json!({"code": launch_code})),
    );
    assert_eq!(status, 200, "{exchanged}");
    let browser_token = exchanged["token"].as_str().expect("token").to_owned();

    type_into_session(port, &session_id, &browser_token, &typed);
    home.run(&["stop", "--yes"]).succeeds();

    let logs = files_under(&home.data().join("logs"));
    assert!(!logs.is_empty(), "the daemon wrote no log file");
    let mut logged = Vec::new();
    for file in &logs {
        logged.extend(std::fs::read(file).expect("log file"));
    }
    assert!(
        contains(&logged, " DEBUG "),
        "verbose logging was not enabled, so the check would prove nothing"
    );
    for (what, secret) in [
        ("typed input", typed.as_str()),
        ("CLI token", cli_token.as_str()),
        ("browser token", browser_token.as_str()),
        ("launch code", launch_code.as_str()),
        ("inherited environment", inherited.as_str()),
    ] {
        assert!(!contains(&logged, secret), "the logs contain the {what}");
    }

    for file in files_under(&home.data()) {
        let bytes = std::fs::read(&file).expect("data file");
        for (what, secret) in [
            ("inherited environment", inherited.as_str()),
            ("browser token", browser_token.as_str()),
            ("launch code", launch_code.as_str()),
            ("CLI token", cli_token.as_str()),
        ] {
            assert!(
                !contains(&bytes, secret),
                "{} stores the {what}",
                file.display()
            );
        }
    }
}

#[test]
fn the_daemon_outlives_the_terminal_it_was_started_from() {
    let home = Home::new();
    let port = free_port();
    let terminal = bridge_pty::spawn(&bridge_pty::SpawnSpec {
        program: bridge_pty::ResolvedProgram {
            path: PathBuf::from(env!("CARGO_BIN_EXE_agent-bridge")),
            kind: bridge_pty::ProgramKind::Native,
        },
        args: vec!["start".to_owned(), "--port".to_owned(), port.to_string()],
        cwd: home.dir.path().to_path_buf(),
        env_set: vec![(
            "AGENT_BRIDGE_HOME".to_owned(),
            home.data().to_string_lossy().into_owned(),
        )],
        env_remove: vec!["AGENT_BRIDGE_PORT".to_owned()],
        size: bridge_pty::PtySize::default(),
    })
    .expect("the command line starts in a terminal");
    let (chunks, received) = std::sync::mpsc::channel::<Vec<u8>>();
    let reader = terminal.reader;
    let reading = std::thread::spawn(move || {
        reader.run(|chunk| {
            let _ = chunks.send(chunk.to_vec());
        });
    });
    let exit = terminal.waiter.wait().expect("the command line exits");
    assert!(exit.success(), "{exit:?}");

    let mut printed = Vec::new();
    let deadline = Instant::now() + WAIT;
    while !String::from_utf8_lossy(&printed).contains("started") {
        assert!(Instant::now() < deadline, "nothing printed: {printed:?}");
        if let Ok(chunk) = received.recv_timeout(Duration::from_millis(100)) {
            printed.extend(chunk);
        }
    }
    let pid = home.info().expect("discovery file")["pid"]
        .as_u64()
        .expect("daemon pid");

    terminal.control.hang_up();
    terminal.control.kill_tree();
    terminal.control.close();
    reading.join().expect("the terminal reader finishes");
    std::thread::sleep(Duration::from_secs(1));

    let status = home.run(&["status", "--json"]).succeeds().json();
    assert_eq!(status["running"], true);
    assert_eq!(status["pid"], pid);
    let (code, health) = home.call(port, "GET", "/api/v1/health", None);
    assert_eq!(code, 200, "{health}");
}
