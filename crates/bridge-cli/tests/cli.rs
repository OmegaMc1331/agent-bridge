use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

const WAIT: Duration = Duration::from_secs(20);

#[path = "cli/contracts.rs"]
mod contracts;
#[path = "cli/data.rs"]
mod data;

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
fn n08_a_start_while_a_killed_daemon_still_holds_the_lock_starts_one_once_it_lets_go() {
    let home = Home::new();
    let port = free_port();
    let port_text = port.to_string();
    home.run(&["start", "--port", &port_text]).succeeds();
    let details = std::fs::read(home.data().join("daemon.json")).expect("daemon.json");
    let killed = home.info().expect("daemon.json");
    let pid = killed["pid"].as_u64().expect("pid");
    kill(u32::try_from(pid).expect("pid"));
    home.wait_until_stopped();

    // What a daemon still exiting after a crash leaves: its details, and the
    // lock, held until the process is gone.
    std::fs::write(home.data().join("daemon.json"), &details).expect("daemon.json");
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(home.data().join("daemon.lock"))
        .expect("daemon.lock");
    lock.lock().expect("lock");
    let exiting = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(1));
        drop(lock);
    });
    let started = home.run(&["start", "--port", &port_text]);
    exiting.join().expect("lock let go");

    started.succeeds();
    assert!(started.elapsed >= Duration::from_secs(1));
    // A new daemon, told by its instance: Windows may hand the killed one's
    // process id to the next process at once.
    let info = home.info().expect("daemon.json");
    assert_ne!(info["instance"], killed["instance"]);
    assert_eq!(info["port"].as_u64(), Some(u64::from(port)));
    assert_eq!(home.run(&["status"]).code(), 0);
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

impl Home {
    fn run_input(&self, args: &[&str], environment: &[(&str, &str)], input: &[u8]) -> Run {
        use std::io::Write as _;
        let started = Instant::now();
        let mut child = Command::new(env!("CARGO_BIN_EXE_agent-bridge"))
            .args(args)
            .env("AGENT_BRIDGE_HOME", self.data())
            .env_remove("AGENT_BRIDGE_PORT")
            .envs(environment.iter().copied())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("agent-bridge runs");
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(input);
        }
        let output = child.wait_with_output().expect("agent-bridge ends");
        Run {
            output,
            elapsed: started.elapsed(),
        }
    }
}

/// A copy of the fixture named like an agent, so a built-in adapter takes it.
fn agent_named(root: &Path, name: &str) -> PathBuf {
    let folder = root.join("agents");
    std::fs::create_dir_all(&folder).expect("agents folder");
    let path = folder.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
    std::fs::copy(bridge_fixture::binary_path(), &path).expect("copy the fixture");
    path
}

fn wait_for_json(path: &Path) -> Value {
    let deadline = Instant::now() + WAIT;
    loop {
        if let Some(value) = std::fs::read_to_string(path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
        {
            return value;
        }
        assert!(
            Instant::now() < deadline,
            "{} never appeared",
            path.display()
        );
        std::thread::sleep(Duration::from_millis(100));
    }
}

const RUN_VARIABLES: [&str; 5] = [
    "AGENT_BRIDGE_URL",
    "AGENT_BRIDGE_ADAPTER_TOKEN",
    "AGENT_BRIDGE_ADAPTER",
    "AGENT_BRIDGE_SESSION_ID",
    "AGENT_BRIDGE_EXECUTION_ID",
];

fn run_environment(env: &Value) -> Vec<(&'static str, String)> {
    RUN_VARIABLES
        .iter()
        .map(|name| (*name, env[*name].as_str().unwrap_or_default().to_owned()))
        .collect()
}

#[test]
fn integration_commands_read_manage_and_report_through_the_command_line() {
    let home = Home::new();
    let port = free_port();
    let port_text = port.to_string();

    let absent = home.run(&["projects", "list"]);
    assert_eq!(absent.code(), 3);
    assert!(
        absent.stderr().contains("not running"),
        "{}",
        absent.stderr()
    );
    // A hook never fails or holds up the agent, even with Agent Bridge gone.
    let hook = home.run_input(
        &["adapter", "hook", "claude-code"],
        &[],
        br#"{"hook_event_name":"UserPromptSubmit","prompt":"private words"}"#,
    );
    hook.succeeds();
    assert!(hook.stdout().is_empty() && hook.elapsed < Duration::from_secs(5));

    let codex_home = home.dir.path().join("codex-home");
    std::fs::create_dir_all(&codex_home).expect("codex home");
    std::fs::write(codex_home.join("config.toml"), "notify = [\"notifier\"]\n").expect("config");
    let codex_home_text = codex_home.to_string_lossy().into_owned();
    home.run_with(
        &["start", "--port", &port_text],
        &[
            ("CODEX_HOME", &codex_home_text),
            ("AGENT_BRIDGE_LOG", "trace"),
        ],
    )
    .succeeds();

    let repo = git_repository(home.dir.path());
    let (status, project) = home.call(
        port,
        "POST",
        "/api/v1/projects",
        Some(json!({"path": repo.to_string_lossy()})),
    );
    assert_eq!(status, 201, "{project}");
    let projects = home.run(&["projects", "list", "--json"]);
    projects.succeeds();
    assert_eq!(projects.json()[0]["id"], project["id"]);
    assert!(
        home.run(&["projects", "list"])
            .succeeds()
            .stdout()
            .contains("FOLDER")
    );
    let worktrees = home.run(&["worktrees", "list", "--json"]);
    worktrees.succeeds();
    if let Some(id) = worktrees.json()[0]["id"].as_str() {
        let status = home.run(&["worktrees", "status", id, "--json"]);
        status.succeeds();
        assert_eq!(status.json()["branch"], "main");
    }

    // Tokens: the secret is shown once, never listed, and revocation asks first.
    let created = home.run(&[
        "token",
        "create",
        "--name",
        "dashboard",
        "--scope",
        "sessions:read,events:read",
        "--json",
    ]);
    created.succeeds();
    let created = created.json();
    let secret = created["secret"].as_str().expect("secret").to_owned();
    assert!(secret.starts_with("abt_"));
    let token_id = created["token"]["id"].as_str().expect("id").to_owned();
    let listed = home.run(&["token", "list"]);
    listed.succeeds();
    assert!(listed.stdout().contains("dashboard") && !listed.stdout().contains(&secret));
    let scopes = home.run(&["token", "scopes"]);
    scopes.succeeds();
    assert!(
        scopes.stdout().contains("git:status:read"),
        "{}",
        scopes.stdout()
    );
    assert!(
        !scopes.stdout().contains("agent-events:write"),
        "only scopes a token can be given are offered"
    );
    assert_eq!(
        home.run(&["token", "scopes", "--json"])
            .json()
            .as_array()
            .map(Vec::len),
        Some(10)
    );
    assert_eq!(
        home.run(&["token", "create", "--name", "x", "--scope", "admin"])
            .code(),
        5
    );
    let unconfirmed = home.run(&["token", "revoke", &token_id]);
    assert_eq!(unconfirmed.code(), 5);
    assert!(unconfirmed.stderr().contains("--yes"));
    home.run(&["token", "revoke", &token_id, "--yes"])
        .succeeds();
    assert_eq!(
        home.run(&["token", "list", "--json"]).json()[0]["state"],
        "revoked"
    );

    // Integrations: inspected, refused while Codex sets its own notify program.
    let list = home.run(&["integrations", "list", "--json"]);
    list.succeeds();
    let ids: Vec<String> = list
        .json()
        .as_array()
        .expect("list")
        .iter()
        .filter_map(|item| item["id"].as_str().map(str::to_owned))
        .collect();
    for id in ["claude-code", "codex", "opencode"] {
        assert!(ids.iter().any(|known| known == id), "{ids:?}");
    }
    assert_eq!(home.run(&["integrations", "inspect", "nothing"]).code(), 4);
    let inspected = home.run(&["integrations", "inspect", "claude-code"]);
    inspected.succeeds();
    assert!(
        inspected.stdout().contains("Turning it on:"),
        "{}",
        inspected.stdout()
    );
    let conflict = home.run(&["integrations", "enable", "codex", "--yes"]);
    assert_eq!(conflict.code(), 5);
    assert!(
        conflict.stdout().contains("Conflict:"),
        "{}",
        conflict.stdout()
    );
    std::fs::remove_file(codex_home.join("config.toml")).expect("remove config");
    home.run(&["integrations", "enable", "codex", "--yes", "--json"])
        .succeeds();
    assert_eq!(
        home.run(&["integrations", "enable", "claude-code"]).code(),
        5
    );
    let enabled = home.run(&["integrations", "enable", "claude-code", "--yes", "--json"]);
    enabled.succeeds();
    assert_eq!(enabled.json()["enabled"], true);
    let settings_path = home
        .data()
        .join("adapters")
        .join("claude-code")
        .join("settings.json");
    let settings: Value =
        serde_json::from_str(&std::fs::read_to_string(&settings_path).expect("settings"))
            .expect("json");
    let command = settings["hooks"]["Stop"][0]["hooks"][0]["command"]
        .as_str()
        .expect("command");
    assert!(
        command.ends_with("\" adapter hook claude-code"),
        "{command}"
    );

    // A session of an agent named claude gets the hooks and a run credential;
    // the hook command reports what the agent does.
    let claude = agent_named(home.dir.path(), "claude");
    let mut args = vec!["write-env".to_owned(), "claude-env.json".to_owned()];
    args.extend(RUN_VARIABLES.iter().map(|name| (*name).to_owned()));
    let (status, body) = home.call(
        port,
        "POST",
        "/api/v1/agents",
        Some(json!({
            "id": "claude-sim", "name": "Claude (simulated)", "command": claude.to_string_lossy(),
            "args": args, "adapter": "claude-code", "env": {"EXAMPLE_API_KEY": "not-a-real-key-123"}
        })),
    );
    assert_eq!(status, 201, "{body}");

    let mut watch = Command::new(env!("CARGO_BIN_EXE_agent-bridge"))
        .args(["events", "watch", "--json", "--category", "process"])
        .env("AGENT_BRIDGE_HOME", home.data())
        .env_remove("AGENT_BRIDGE_PORT")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("watch");
    let (lines_tx, lines_rx) = std::sync::mpsc::channel();
    let stdout = watch.stdout.take().expect("stdout");
    std::thread::spawn(move || {
        use std::io::BufRead as _;
        for line in std::io::BufReader::new(stdout)
            .lines()
            .map_while(Result::ok)
        {
            if lines_tx.send(line).is_err() {
                return;
            }
        }
    });
    std::thread::sleep(Duration::from_millis(1500));
    let (status, session) = home.call(
        port,
        "POST",
        "/api/v1/sessions",
        Some(json!({"project_id": project["id"], "profile_id": "claude-sim", "cols": 80, "rows": 24})),
    );
    assert_eq!(status, 201, "{session}");
    let session_id = session["id"].as_str().expect("id").to_owned();
    let watched: Value =
        serde_json::from_str(&lines_rx.recv_timeout(WAIT).expect("a watched event"))
            .expect("a JSON event per line");
    assert_eq!(watched["session_id"], session["id"]);
    assert_eq!(watched["category"], "process");
    let _ = watch.kill();
    let _ = watch.wait();

    let env = wait_for_json(&repo.join("claude-env.json"));
    assert_eq!(
        env["INJECTED_ARGS"],
        json!(["--settings", settings_path.to_string_lossy()])
    );
    assert_eq!(env["AGENT_BRIDGE_ADAPTER"], "claude-code");
    assert!(
        env["AGENT_BRIDGE_ADAPTER_TOKEN"]
            .as_str()
            .expect("credential")
            .starts_with("aba_")
    );
    let run = run_environment(&env);
    let run: Vec<(&str, &str)> = run
        .iter()
        .map(|(name, value)| (*name, value.as_str()))
        .collect();
    // What a hook receives can hold anything; none of it may be kept.
    let secret = unique("AB-SECRET-ext24");
    let prompt = json!({
        "hook_event_name": "UserPromptSubmit",
        "session_id": "x",
        "prompt": format!("private words {secret}"),
        "transcript_path": format!("/home/someone/{secret}.jsonl"),
        "cwd": "/somewhere",
    });
    let hook = home.run_input(
        &["adapter", "hook", "claude-code"],
        &run,
        prompt.to_string().as_bytes(),
    );
    hook.succeeds();
    assert!(hook.stdout().is_empty() && hook.stderr().is_empty());
    let shown = home.run(&["sessions", "show", &session_id, "--json"]);
    shown.succeeds();
    assert_eq!(shown.json()["agent_state"], "turn_running");
    assert_eq!(shown.json()["agent"]["adapter"], "claude-code");
    home.run_input(
        &["adapter", "hook", "claude-code"],
        &run,
        br#"{"hook_event_name":"Notification","notification_type":"permission_prompt","message":"private"}"#,
    )
    .succeeds();
    let listed = home.run(&["sessions", "list"]);
    listed.succeeds();
    assert!(
        listed
            .stdout()
            .contains("waiting_for_approval (claude-code, fresh)"),
        "{}",
        listed.stdout()
    );
    let tool = json!({
        "hook_event_name": "PostToolUse",
        "tool_name": "Bash",
        "tool_input": {"command": format!("curl -H 'Authorization: {secret}'")},
        "tool_response": {"stdout": secret},
    });
    home.run_input(
        &["adapter", "hook", "claude-code"],
        &run,
        tool.to_string().as_bytes(),
    )
    .succeeds();
    let agent_events = home.run(&["events", "list", "--category", "agent", "--json"]);
    agent_events.succeeds();
    let agent_events = agent_events.json();
    let recorded = agent_events["events"].as_array().expect("events");
    assert!(!recorded.is_empty());
    assert!(!agent_events.to_string().contains("private"));
    assert_eq!(
        home.run(&["sessions", "show", "00000000-0000-4000-8000-000000000000"])
            .code(),
        4
    );

    // Codex gets its notify program on the command line, and reports turns.
    let codex = agent_named(home.dir.path(), "codex");
    let mut args = vec!["write-env".to_owned(), "codex-env.json".to_owned()];
    args.extend(RUN_VARIABLES.iter().map(|name| (*name).to_owned()));
    let (status, body) = home.call(
        port,
        "POST",
        "/api/v1/agents",
        Some(json!({"id": "codex-sim", "name": "Codex (simulated)", "command": codex.to_string_lossy(), "args": args, "adapter": "codex"})),
    );
    assert_eq!(status, 201, "{body}");
    let (status, codex_session) = home.call(
        port,
        "POST",
        "/api/v1/sessions",
        Some(
            json!({"project_id": project["id"], "profile_id": "codex-sim", "cols": 80, "rows": 24}),
        ),
    );
    assert_eq!(status, 201, "{codex_session}");
    let env = wait_for_json(&repo.join("codex-env.json"));
    let injected = env["INJECTED_ARGS"].as_array().expect("injected");
    assert_eq!(injected[0], "-c");
    let notify = injected[1].as_str().expect("notify");
    assert!(
        notify.starts_with("notify=['") && notify.ends_with("','adapter','notify','codex']"),
        "{notify}"
    );
    let run = run_environment(&env);
    let run: Vec<(&str, &str)> = run
        .iter()
        .map(|(name, value)| (*name, value.as_str()))
        .collect();
    home.run_with(
        &[
            "adapter",
            "notify",
            "codex",
            r#"{"type":"agent-turn-complete","last-assistant-message":"private"}"#,
        ],
        &run,
    )
    .succeeds();
    let codex_id = codex_session["id"].as_str().expect("id");
    // A Codex turn's end does not say whether it succeeded: Codex is shown waiting at its prompt.
    assert_eq!(
        home.run(&["sessions", "show", codex_id, "--json"]).json()["agent_state"],
        "waiting_for_input"
    );

    // Profiles travel without secrets and come back unverified.
    let exported_path = home.dir.path().join("claude-sim.json");
    let exported_text = exported_path.to_string_lossy().into_owned();
    let exported = home.run(&[
        "profiles",
        "export",
        "claude-sim",
        "--output",
        &exported_text,
    ]);
    exported.succeeds();
    assert!(exported.stderr().contains("Note:"), "{}", exported.stderr());
    let file = std::fs::read_to_string(&exported_path).expect("exported");
    assert!(!file.contains("not-a-real-key-123"), "{file}");
    let portable: Value = serde_json::from_str(&file).expect("json");
    assert_eq!(portable["environment"]["EXAMPLE_API_KEY"], Value::Null);
    assert_eq!(portable["args"], json!([]), "no argument leaves unpicked");
    let (_, preview) = home.call(port, "GET", "/api/v1/agents/claude-sim/export", None);
    assert_eq!(
        preview["text"].as_str(),
        Some(file.as_str()),
        "the file is the preview"
    );
    let custom_path = home.dir.path().join("claude-custom.json");
    let custom_text = custom_path.to_string_lossy().into_owned();
    let unconfirmed = home.run(&[
        "profiles",
        "export",
        "claude-sim",
        "--custom",
        "--arg",
        "1",
        "--output",
        &custom_text,
    ]);
    assert_eq!(unconfirmed.code(), 5, "a custom export is confirmed");
    assert!(!custom_path.exists());
    let custom = home.run(&[
        "profiles",
        "export",
        "claude-sim",
        "--custom",
        "--arg",
        "1",
        "--value",
        "EXAMPLE_API_KEY",
        "--yes",
        "--output",
        &custom_text,
    ]);
    custom.succeeds();
    let custom_file = std::fs::read_to_string(&custom_path).expect("custom export");
    assert!(
        custom.stderr().contains(&custom_file),
        "the preview is the file: {}",
        custom.stderr()
    );
    let picked: Value = serde_json::from_str(&custom_file).expect("json");
    assert_eq!(picked["args"], json!(["write-env"]));
    assert_eq!(
        picked["environment"]["EXAMPLE_API_KEY"],
        "not-a-real-key-123"
    );
    assert_eq!(
        home.run(&["profiles", "export", "claude-sim", "--arg", "1"])
            .code(),
        2,
        "picking needs --custom"
    );
    assert_eq!(home.run(&["profiles", "import", &exported_text]).code(), 5);
    let imported = home.run(&["profiles", "import", &exported_text, "--yes", "--json"]);
    imported.succeeds();
    let imported = imported.json();
    assert_eq!(imported["verified"], false);
    let (status, refused) = home.call(
        port,
        "POST",
        "/api/v1/sessions",
        Some(json!({"project_id": project["id"], "profile_id": imported["id"], "cols": 80, "rows": 24})),
    );
    assert_eq!(status, 409, "{refused}");

    let notifications = home.run(&["notifications", "list", "--json"]);
    notifications.succeeds();
    assert!(notifications.json()["items"].is_array());

    // Turning the adapter off ends the runs using it and removes its file.
    let disabled = home.run(&["integrations", "disable", "claude-code", "--json"]);
    disabled.succeeds();
    let disabled = disabled.json();
    assert!(disabled["ended_runs"].as_u64().expect("ended") >= 1);
    assert!(!settings_path.exists());
    home.run_input(
        &["adapter", "hook", "claude-code"],
        &run,
        br#"{"hook_event_name":"Stop"}"#,
    )
    .succeeds();
    assert_eq!(
        home.run(&["sessions", "show", &session_id, "--json"])
            .json()["agent_state"],
        "unknown"
    );

    home.run(&["stop", "--yes"]).succeeds();
    home.wait_until_stopped();
    for file in files_under(&home.data()) {
        let bytes = std::fs::read(&file).expect("data file");
        assert!(
            !contains(&bytes, &secret) && !contains(&bytes, "private words"),
            "{} keeps what a hook received",
            file.display()
        );
    }
}

/// Answers every connection with `response`, whatever was asked.
fn answering(response: String) -> u16 {
    use std::io::{Read, Write};
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = listener.local_addr().expect("address").port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let mut request = [0u8; 16 * 1024];
            let _ = stream.read(&mut request);
            let _ = stream.write_all(response.as_bytes());
        }
    });
    port
}

fn http(status: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nRetry-After: 1\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

/// Answers every connection with `response` once `delay` has passed, or closes it without a word.
fn answering_after(delay: Duration, response: Option<String>) -> u16 {
    use std::io::{Read, Write};
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = listener.local_addr().expect("address").port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let response = response.clone();
            std::thread::spawn(move || {
                let mut request = [0u8; 16 * 1024];
                let _ = stream.read(&mut request);
                std::thread::sleep(delay);
                if let Some(response) = response {
                    let _ = stream.write_all(response.as_bytes());
                }
            });
        }
    });
    port
}

impl Home {
    /// Runs the command with `input` on its standard input, which is left open until the command ends
    /// or `limit` passes.
    fn run_input_left_open(
        &self,
        args: &[&str],
        environment: &[(&str, &str)],
        input: &[u8],
        limit: Duration,
    ) -> (Option<i32>, Duration) {
        use std::io::Write as _;
        let started = Instant::now();
        let mut child = Command::new(env!("CARGO_BIN_EXE_agent-bridge"))
            .args(args)
            .env("AGENT_BRIDGE_HOME", self.data())
            .env_remove("AGENT_BRIDGE_PORT")
            .envs(environment.iter().copied())
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("agent-bridge runs");
        let mut stdin = child.stdin.take().expect("stdin");
        stdin.write_all(input).expect("input written");
        stdin.flush().expect("input flushed");
        loop {
            if let Some(status) = child.try_wait().expect("status") {
                drop(stdin);
                return (status.code(), started.elapsed());
            }
            if started.elapsed() > limit {
                let _ = child.kill();
                let _ = child.wait();
                drop(stdin);
                return (None, started.elapsed());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

// RC3-14 (FQ-F06): Claude Code stops a hook after 10 seconds and reports it as failed, with no
// output. Whatever the agent's pipe or Agent Bridge does, the hook ends well before, with success.
#[test]
fn rc3_14_a_hook_ends_with_success_in_time_however_its_input_and_agent_bridge_behave() {
    let home = Home::new();
    let session = uuid::Uuid::new_v4().to_string();
    let execution = uuid::Uuid::new_v4().to_string();
    let credential = format!("aba_{}", "0".repeat(64));
    let accepted = http(
        "202 Accepted",
        r#"{"status":"accepted","event_id":"e","state":"turn_completed"}"#,
    );
    let environment = |port: u16, adapter: &'static str| {
        vec![
            ("AGENT_BRIDGE_URL", format!("http://127.0.0.1:{port}")),
            ("AGENT_BRIDGE_ADAPTER_TOKEN", credential.clone()),
            ("AGENT_BRIDGE_ADAPTER", adapter.to_owned()),
            ("AGENT_BRIDGE_SESSION_ID", session.clone()),
            ("AGENT_BRIDGE_EXECUTION_ID", execution.clone()),
        ]
    };
    let stop = br#"{"hook_event_name":"Stop","session_id":"private"}"#;

    for (case, port) in [
        (
            "answers after 5 seconds",
            answering_after(Duration::from_secs(5), Some(accepted.clone())),
        ),
        (
            "closes the connection without answering",
            answering_after(Duration::from_millis(50), None),
        ),
    ] {
        let pairs = environment(port, "claude-code");
        let pairs: Vec<(&str, &str)> = pairs
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect();
        let run = home.run_input(&["adapter", "hook", "claude-code"], &pairs, stop);
        assert_eq!(run.code(), 0, "the hook when Agent Bridge {case}");
        assert!(
            run.stdout().is_empty() && run.stderr().is_empty(),
            "the hook printed when Agent Bridge {case}"
        );
        assert!(
            run.elapsed < Duration::from_secs(4),
            "the hook took {:?} when Agent Bridge {case}",
            run.elapsed
        );

        let pairs = environment(port, "codex");
        let pairs: Vec<(&str, &str)> = pairs
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect();
        let run = home.run_with(
            &[
                "adapter",
                "notify",
                "codex",
                r#"{"type":"agent-turn-complete"}"#,
            ],
            &pairs,
        );
        assert_eq!(run.code(), 0, "notify when Agent Bridge {case}");
        assert!(
            run.elapsed < Duration::from_secs(4),
            "notify took {:?} when Agent Bridge {case}",
            run.elapsed
        );
    }

    // The agent writes its JSON and keeps its end of the pipe open: the hook sends at once and ends.
    let port = answering_after(Duration::ZERO, Some(accepted));
    let pairs = environment(port, "claude-code");
    let pairs: Vec<(&str, &str)> = pairs
        .iter()
        .map(|(name, value)| (*name, value.as_str()))
        .collect();
    let (code, elapsed) = home.run_input_left_open(
        &["adapter", "hook", "claude-code"],
        &pairs,
        stop,
        Duration::from_secs(10),
    );
    assert_eq!(code, Some(0), "the hook with its input left open");
    assert!(
        elapsed < Duration::from_secs(3),
        "the hook with its input left open took {elapsed:?}"
    );

    // The agent writes nothing and keeps the pipe open: the hook gives up by its deadline, with success.
    let (code, elapsed) = home.run_input_left_open(
        &["adapter", "hook", "claude-code"],
        &pairs,
        b"",
        Duration::from_secs(10),
    );
    assert_eq!(code, Some(0), "the hook with no input");
    assert!(
        elapsed >= Duration::from_secs(3) && elapsed < Duration::from_secs(7),
        "the hook with no input ended after {elapsed:?}"
    );
}

#[test]
fn ext25_a_hook_never_fails_or_holds_up_its_agent_whatever_agent_bridge_does() {
    let home = Home::new();
    // Takes connections and never answers.
    let silent = TcpListener::bind("127.0.0.1:0").expect("bind");
    let cases = [
        ("stopped, or moved to another port", free_port()),
        ("silent", silent.local_addr().expect("address").port()),
        (
            "a malformed answer",
            answering(http("202 Accepted", "{\"status\":")),
        ),
        ("not HTTP", answering("hello\r\n\r\n".to_owned())),
        (
            "saturated",
            answering(http(
                "429 Too Many Requests",
                r#"{"error":{"code":"rate_limited","message":"Too many requests"}}"#,
            )),
        ),
        (
            "the run ended or Agent Bridge restarted",
            answering(http(
                "401 Unauthorized",
                r#"{"error":{"code":"credential_expired","message":"The credential has expired"}}"#,
            )),
        ),
        (
            "another protocol version",
            answering(http(
                "400 Bad Request",
                r#"{"error":{"code":"unsupported_protocol_version","message":"Use 2.0"}}"#,
            )),
        ),
    ];
    let session = uuid::Uuid::new_v4().to_string();
    let execution = uuid::Uuid::new_v4().to_string();
    let credential = format!("aba_{}", "0".repeat(64));
    for (case, port) in cases {
        let url = format!("http://127.0.0.1:{port}");
        for (adapter, args, input) in [
            (
                "claude-code",
                vec!["adapter", "hook", "claude-code"],
                br#"{"hook_event_name":"Stop"}"#.as_slice(),
            ),
            (
                "codex",
                vec![
                    "adapter",
                    "notify",
                    "codex",
                    r#"{"type":"agent-turn-complete"}"#,
                ],
                b"".as_slice(),
            ),
        ] {
            let run = home.run_input(
                &args,
                &[
                    ("AGENT_BRIDGE_URL", &url),
                    ("AGENT_BRIDGE_ADAPTER_TOKEN", &credential),
                    ("AGENT_BRIDGE_ADAPTER", adapter),
                    ("AGENT_BRIDGE_SESSION_ID", &session),
                    ("AGENT_BRIDGE_EXECUTION_ID", &execution),
                ],
                input,
            );
            assert_eq!(run.code(), 0, "{adapter} with Agent Bridge {case}");
            assert!(
                run.stdout().is_empty() && run.stderr().is_empty(),
                "{adapter} with Agent Bridge {case} printed {:?} {:?}",
                run.stdout(),
                run.stderr()
            );
            assert!(
                run.elapsed < Duration::from_secs(5),
                "{adapter} with Agent Bridge {case} took {:?}",
                run.elapsed
            );
        }
    }
    drop(silent);
}
