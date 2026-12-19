use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use bridge_core::runtime::{Liveness, RuntimeConfig};
use bridge_daemon::{DaemonInfo, Paths, ServeOptions};
use serde_json::{Value, json};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::stream::MaybeTlsStream;
use tokio_tungstenite::tungstenite::{self, Message, WebSocket};

const WAIT: Duration = Duration::from_secs(20);

struct Daemon {
    info: DaemonInfo,
    home: tempfile::TempDir,
    thread: Option<JoinHandle<anyhow::Result<()>>>,
}

impl Daemon {
    fn start() -> Self {
        Self::start_in(tempfile::tempdir().expect("temporary home"))
    }

    fn start_in(home: tempfile::TempDir) -> Self {
        Self::start_with(home, Liveness::default())
    }

    fn start_with(home: tempfile::TempDir, liveness: Liveness) -> Self {
        let paths = Paths::at(home.path().join("data"));
        let (ready_tx, ready_rx) = mpsc::channel();
        let thread = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .build()?;
            runtime.block_on(bridge_daemon::serve(
                ServeOptions {
                    port: 0,
                    paths,
                    runtime: RuntimeConfig {
                        stop_grace: Duration::from_millis(800),
                        liveness,
                        ..RuntimeConfig::default()
                    },
                },
                move |ready| {
                    let _ = ready_tx.send(ready.info.clone());
                },
            ))
        });
        let info = ready_rx.recv_timeout(WAIT).expect("daemon becomes ready");
        Self {
            info,
            home,
            thread: Some(thread),
        }
    }

    fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.info.port)
    }

    fn agent(&self) -> ureq::Agent {
        ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .into()
    }

    fn call(
        &self,
        method: &str,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (u16, Value) {
        let agent = self.agent();
        let url = self.url(path);
        let mut request = ureq::http::Request::builder().method(method).uri(&url);
        if let Some(token) = token {
            request = request.header("Authorization", format!("Bearer {token}"));
        }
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

    fn cli(&self, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
        self.call(method, path, Some(&self.info.token), body)
    }

    fn browser_token(&self) -> String {
        let (status, code) = self.cli("POST", "/api/v1/auth/launch-code", None);
        assert_eq!(status, 200);
        let (status, token) = self.call(
            "POST",
            "/api/v1/auth/exchange",
            None,
            Some(json!({"code": code["code"]})),
        );
        assert_eq!(status, 200, "{token}");
        token["token"].as_str().expect("token").to_owned()
    }

    fn stop(mut self) -> tempfile::TempDir {
        self.shutdown();
        std::mem::replace(&mut self.home, tempfile::tempdir().expect("placeholder"))
    }

    fn shutdown(&mut self) {
        if let Some(thread) = self.thread.take() {
            for attempt in 1..=5 {
                let sent = self
                    .agent()
                    .post(&self.url("/api/v1/shutdown"))
                    .header("Authorization", format!("Bearer {}", self.info.token))
                    .send_empty();
                match sent {
                    Ok(response) if response.status().as_u16() == 202 => break,
                    Ok(response) => panic!("shutdown refused with {}", response.status()),
                    Err(error) => {
                        eprintln!("shutdown request attempt {attempt} failed: {error}");
                        std::thread::sleep(Duration::from_millis(200));
                    }
                }
            }
            thread
                .join()
                .expect("daemon thread")
                .expect("daemon stops cleanly");
        }
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        self.shutdown();
    }
}

type Socket = WebSocket<MaybeTlsStream<TcpStream>>;

/// Another program holding the database's write lock until released, as
/// `scripts/revocation.mjs` does.
struct WriteLock {
    release: Option<mpsc::Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl WriteLock {
    fn hold(home: &tempfile::TempDir) -> Self {
        let database = home.path().join("data").join("agent-bridge.db");
        let (held, is_held) = mpsc::channel();
        let (release, released) = mpsc::channel::<()>();
        let thread = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("runtime");
            runtime.block_on(async {
                use sqlx::Connection;
                let options = sqlx::sqlite::SqliteConnectOptions::new()
                    .filename(&database)
                    .busy_timeout(Duration::from_secs(20));
                let mut connection = sqlx::SqliteConnection::connect_with(&options)
                    .await
                    .expect("database");
                sqlx::query("BEGIN IMMEDIATE")
                    .execute(&mut connection)
                    .await
                    .expect("write lock");
                held.send(()).expect("held");
                let _ = released.recv();
                sqlx::query("ROLLBACK")
                    .execute(&mut connection)
                    .await
                    .expect("released");
                let _ = connection.close().await;
            });
        });
        is_held.recv_timeout(WAIT).expect("the write lock is held");
        Self {
            release: Some(release),
            thread: Some(thread),
        }
    }

    fn release(mut self) {
        self.end();
    }

    fn end(&mut self) {
        if let Some(release) = self.release.take() {
            let _ = release.send(());
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for WriteLock {
    fn drop(&mut self) {
        self.end();
    }
}

fn connect(
    daemon: &Daemon,
    path: &str,
    token: &str,
    origin: Option<&str>,
) -> Result<Socket, tungstenite::Error> {
    let mut request = format!("ws://127.0.0.1:{}{path}", daemon.info.port)
        .into_client_request()
        .expect("request");
    request.headers_mut().insert(
        "Sec-WebSocket-Protocol",
        HeaderValue::from_str(&format!("agent-bridge.v1, auth.{token}")).expect("header"),
    );
    if let Some(origin) = origin {
        request
            .headers_mut()
            .insert("Origin", HeaderValue::from_str(origin).expect("origin"));
    }
    let (mut socket, response) = tungstenite::connect(request)?;
    assert_eq!(
        response
            .headers()
            .get("sec-websocket-protocol")
            .and_then(|value| value.to_str().ok()),
        Some("agent-bridge.v1")
    );
    if let MaybeTlsStream::Plain(stream) = socket.get_mut() {
        stream
            .set_read_timeout(Some(Duration::from_millis(200)))
            .expect("timeout");
    }
    Ok(socket)
}

fn close_gracefully(socket: &mut Socket) {
    socket.close(None).expect("send close");
    let deadline = Instant::now() + WAIT;
    loop {
        match socket.read() {
            Ok(_) => {}
            Err(tungstenite::Error::ConnectionClosed) => return,
            Err(tungstenite::Error::Io(error))
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock
                        | std::io::ErrorKind::TimedOut
                        | std::io::ErrorKind::Interrupted
                ) => {}
            Err(error) => panic!("the server did not complete the close handshake: {error}"),
        }
        assert!(Instant::now() < deadline, "close handshake timed out");
    }
}

#[derive(Default)]
struct Terminal {
    messages: Vec<Value>,
    snapshots: Vec<(u64, Vec<u8>)>,
    output: Vec<u8>,
    next_offset: Option<u64>,
    closed: bool,
}

impl Terminal {
    fn pump(&mut self, socket: &mut Socket) {
        match socket.read() {
            Ok(Message::Text(text)) => self
                .messages
                .push(serde_json::from_str(text.as_str()).expect("json message")),
            Ok(Message::Binary(frame)) => match frame[0] {
                1 => {
                    let offset = u64::from_be_bytes(frame[1..9].try_into().expect("offset"));
                    if let Some(expected) = self.next_offset {
                        assert_eq!(offset, expected, "output frames are contiguous");
                    }
                    self.next_offset = Some(offset + (frame.len() - 9) as u64);
                    self.output.extend_from_slice(&frame[9..]);
                }
                2 => {
                    let sequence = u64::from_be_bytes(frame[1..9].try_into().expect("sequence"));
                    self.snapshots.push((sequence, frame[13..].to_vec()));
                    self.next_offset = Some(sequence);
                }
                other => panic!("unknown frame type {other}"),
            },
            Ok(Message::Close(_)) | Err(tungstenite::Error::ConnectionClosed) => self.closed = true,
            Ok(_) => {}
            Err(tungstenite::Error::Io(error))
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock
                        | std::io::ErrorKind::TimedOut
                        | std::io::ErrorKind::Interrupted
                ) => {}
            Err(tungstenite::Error::AlreadyClosed) => self.closed = true,
            Err(error) => panic!("socket error: {error}"),
        }
    }

    fn wait_until(&mut self, socket: &mut Socket, what: &str, mut done: impl FnMut(&Self) -> bool) {
        let deadline = Instant::now() + WAIT;
        while !done(self) {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            assert!(!self.closed, "socket closed while waiting for {what}");
            self.pump(socket);
        }
    }

    fn has_message(&self, kind: &str) -> Option<&Value> {
        self.messages.iter().find(|message| message["type"] == kind)
    }

    fn output_text(&self) -> String {
        String::from_utf8_lossy(&self.output).into_owned()
    }
}

fn git_repository(root: &Path, name: &str) -> PathBuf {
    let repo = root.join(name);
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

fn fixture_profile(daemon: &Daemon, token: &str, id: &str, args: &[&str]) {
    let (status, body) = daemon.call(
        "POST",
        "/api/v1/agents",
        Some(token),
        Some(json!({
            "id": id,
            "name": format!("Fixture {id}"),
            "command": bridge_fixture::binary_path().to_string_lossy(),
            "args": args,
        })),
    );
    assert_eq!(status, 201, "{body}");
    assert_eq!(body["availability"]["status"], "available");
}

fn import_project(daemon: &Daemon, token: &str) -> Value {
    import_named_project(daemon, token, "work repo é")
}

fn import_named_project(daemon: &Daemon, token: &str, name: &str) -> Value {
    let repo = git_repository(daemon.home.path(), name);
    let (status, project) = daemon.call(
        "POST",
        "/api/v1/projects",
        Some(token),
        Some(json!({"path": repo.to_string_lossy()})),
    );
    assert_eq!(status, 201, "{project}");
    project
}

fn create_session(daemon: &Daemon, token: &str, project: &Value, profile: &str) -> Value {
    let (status, session) = daemon.call(
        "POST",
        "/api/v1/sessions",
        Some(token),
        Some(json!({"project_id": project["id"], "profile_id": profile, "cols": 100, "rows": 30})),
    );
    assert_eq!(status, 201, "{session}");
    assert_eq!(session["status"], "running", "{session}");
    session
}

#[test]
fn requests_are_restricted_to_loopback_origins_and_authenticated_clients() {
    let daemon = Daemon::start();
    let (status, body) = daemon.call("GET", "/api/v1/health", None, None);
    assert_eq!((status, body["status"].as_str()), (200, Some("ok")));

    let (status, body) = daemon.call("GET", "/api/v1/status", None, None);
    assert_eq!(status, 401);
    assert_eq!(body["error"]["code"], "unauthorized");

    let (status, _) = daemon.call("GET", "/api/v1/status", Some("forged"), None);
    assert_eq!(status, 401);

    let agent = daemon.agent();
    let rebinding = agent
        .get(&daemon.url("/api/v1/health"))
        .header("Host", format!("attacker.example:{}", daemon.info.port))
        .call()
        .expect("response");
    assert_eq!(rebinding.status().as_u16(), 403);

    let cross_site = agent
        .post(&daemon.url("/api/v1/shutdown"))
        .header("Authorization", format!("Bearer {}", daemon.info.token))
        .header("Origin", "http://attacker.example")
        .send_empty()
        .expect("response");
    assert_eq!(cross_site.status().as_u16(), 403);

    let other_port = agent
        .get(&daemon.url("/api/v1/status"))
        .header("Authorization", format!("Bearer {}", daemon.info.token))
        .header("Origin", "http://localhost:3000")
        .call()
        .expect("response");
    assert_eq!(other_port.status().as_u16(), 403);

    let response = agent.get(&daemon.url("/")).call().expect("response");
    let csp = response
        .headers()
        .get("content-security-policy")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    assert!(csp.contains("script-src 'self'"), "{csp}");
    assert!(csp.contains("frame-ancestors 'none'"));
    assert!(
        csp.split([';', ' '])
            .all(|source| !source.contains('[') && !source.contains(']')),
        "{csp}"
    );
    assert_eq!(
        response
            .headers()
            .get("x-frame-options")
            .and_then(|v| v.to_str().ok()),
        Some("DENY")
    );
    assert!(
        response
            .headers()
            .get("access-control-allow-origin")
            .is_none()
    );

    let (status, body) = daemon.cli("GET", "/api/v1/nothing-here", None);
    assert_eq!(status, 404);
    assert_eq!(body["error"]["code"], "not_found");

    let huge = "x".repeat(300 * 1024);
    let (status, _) = daemon.cli(
        "POST",
        "/api/v1/agents/validate",
        Some(json!({"command": huge})),
    );
    assert_eq!(status, 413);
}

fn raw_get(daemon: &Daemon, target: &str) -> String {
    use std::io::{Read, Write};
    let mut stream = TcpStream::connect(("127.0.0.1", daemon.info.port)).expect("connect");
    stream.set_read_timeout(Some(WAIT)).expect("timeout");
    write!(
        stream,
        "GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
        daemon.info.port
    )
    .expect("request");
    let mut response = Vec::new();
    stream.read_to_end(&mut response).expect("response");
    String::from_utf8_lossy(&response).into_owned()
}

fn primary_interface_address() -> Option<std::net::IpAddr> {
    let socket = std::net::UdpSocket::bind(("0.0.0.0", 0)).ok()?;
    socket.connect(("192.0.2.1", 9)).ok()?;
    let address = socket.local_addr().ok()?.ip();
    (!address.is_loopback() && !address.is_unspecified()).then_some(address)
}

#[test]
fn preflights_path_traversal_and_other_interfaces_are_refused() {
    let daemon = Daemon::start();
    let agent = daemon.agent();
    let preflight = agent
        .run(
            ureq::http::Request::builder()
                .method("OPTIONS")
                .uri(daemon.url("/api/v1/sessions"))
                .header("Origin", "http://attacker.example")
                .header("Access-Control-Request-Method", "POST")
                .header(
                    "Access-Control-Request-Headers",
                    "authorization, content-type",
                )
                .body(())
                .expect("request"),
        )
        .expect("response");
    assert_eq!(preflight.status().as_u16(), 403);
    for header in [
        "access-control-allow-origin",
        "access-control-allow-headers",
        "access-control-allow-methods",
        "access-control-allow-credentials",
    ] {
        assert!(preflight.headers().get(header).is_none(), "{header}");
    }

    let manifest =
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../Cargo.toml"))
            .expect("workspace manifest");
    assert!(manifest.contains("[workspace]"));
    for target in [
        "/../../Cargo.toml",
        "/assets/../../../Cargo.toml",
        "/..%2f..%2fCargo.toml",
        "/assets/..%2F..%2F..%2FCargo.toml",
        "/..\\..\\Cargo.toml",
        "/C:/Windows/win.ini",
        "/%2e%2e/%2e%2e/Cargo.toml",
    ] {
        let response = raw_get(&daemon, target);
        let status = response.lines().next().unwrap_or_default().to_owned();
        assert!(status.starts_with("HTTP/1.1 4"), "{target}: {status}");
        assert!(!response.contains("[workspace]"), "{target} leaked a file");
    }

    match primary_interface_address() {
        Some(address) => {
            let reached = TcpStream::connect_timeout(
                &std::net::SocketAddr::new(address, daemon.info.port),
                Duration::from_secs(2),
            );
            assert!(
                reached.is_err(),
                "the daemon answered on {address}, which is not a loopback interface"
            );
        }
        None => {
            eprintln!("no non-loopback interface on this machine; listener exposure not checked")
        }
    }
}

#[test]
fn launch_codes_grant_single_use_browser_tokens() {
    let daemon = Daemon::start();
    let (_, code) = daemon.cli("POST", "/api/v1/auth/launch-code", None);
    let exchange = json!({"code": code["code"]});
    let (status, token) = daemon.call(
        "POST",
        "/api/v1/auth/exchange",
        None,
        Some(exchange.clone()),
    );
    assert_eq!(status, 200);
    let token = token["token"].as_str().unwrap().to_owned();
    let (status, _) = daemon.call("POST", "/api/v1/auth/exchange", None, Some(exchange));
    assert_eq!(status, 401);

    let (status, body) = daemon.call("GET", "/api/v1/status", Some(&token), None);
    assert_eq!(status, 200);
    assert_eq!(body["version"], env!("CARGO_PKG_VERSION"));
    let (status, _) = daemon.call("POST", "/api/v1/auth/launch-code", Some(&token), None);
    assert_eq!(status, 403);

    let (status, _) = daemon.call("POST", "/api/v1/auth/logout", Some(&token), None);
    assert_eq!(status, 204);
    let (status, _) = daemon.call("GET", "/api/v1/status", Some(&token), None);
    assert_eq!(status, 401);
}

#[test]
fn projects_profiles_and_directory_browsing() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let (status, profiles) = daemon.call("GET", "/api/v1/agents", Some(&token), None);
    assert_eq!(status, 200);
    let ids: Vec<&str> = profiles
        .as_array()
        .unwrap()
        .iter()
        .map(|profile| profile["id"].as_str().unwrap())
        .collect();
    assert_eq!(
        ids,
        [
            "codex",
            "claude-code",
            "opencode",
            "gemini-cli",
            "antigravity"
        ]
    );
    for profile in profiles.as_array().unwrap() {
        assert_eq!(profile["args"], json!([]));
    }

    let (status, missing) = daemon.call(
        "POST",
        "/api/v1/agents/validate",
        Some(&token),
        Some(json!({"command": "agent-bridge-missing-cli"})),
    );
    assert_eq!(status, 200);
    assert_eq!(missing["status"], "not_found");

    let (status, invalid) = daemon.call(
        "POST",
        "/api/v1/agents",
        Some(&token),
        Some(json!({"name": "Bad", "command": "x", "env": {"BAD-NAME": "1"}})),
    );
    assert_eq!(status, 422);
    assert_eq!(invalid["error"]["code"], "invalid_input");

    let project = import_project(&daemon, &token);
    assert_eq!(project["git"]["branch"], "main");
    assert_eq!(project["git"]["available"], true);
    let path = project["path"].as_str().unwrap().to_owned();
    let (status, duplicate) = daemon.call(
        "POST",
        "/api/v1/projects",
        Some(&token),
        Some(json!({"path": path})),
    );
    assert_eq!(status, 409, "{duplicate}");

    let plain = daemon.home.path().join("plain");
    std::fs::create_dir(&plain).unwrap();
    let (status, not_repo) = daemon.call(
        "POST",
        "/api/v1/projects",
        Some(&token),
        Some(json!({"path": plain.to_string_lossy()})),
    );
    assert_eq!(status, 422, "{not_repo}");
    assert_eq!(not_repo["error"]["code"], "not_a_repository");

    let id = project["id"].as_str().unwrap();
    let (status, renamed) = daemon.call(
        "PATCH",
        &format!("/api/v1/projects/{id}"),
        Some(&token),
        Some(json!({"name": "Renamed 漢字"})),
    );
    assert_eq!(status, 200);
    assert_eq!(renamed["name"], "Renamed 漢字");

    let parent = Path::new(&path)
        .parent()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let (status, listing) = daemon.call(
        "GET",
        &format!("/api/v1/fs/directories?path={}", urlencode(&parent)),
        Some(&token),
        None,
    );
    assert_eq!(status, 200, "{listing}");
    let entry = listing["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["name"] == "work repo é")
        .expect("repository listed");
    assert_eq!(entry["repository"], true);

    let (status, _) = daemon.call(
        "DELETE",
        &format!("/api/v1/projects/{id}"),
        Some(&token),
        None,
    );
    assert_eq!(status, 204);
    assert!(Path::new(&path).join("README.md").is_file());
}

fn urlencode(value: &str) -> String {
    value
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (byte as char).to_string()
            }
            other => format!("%{other:02X}"),
        })
        .collect()
}

#[test]
fn terminals_stream_reconnect_and_hand_over_control() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "lines", &["lines"]);
    let project = import_project(&daemon, &token);
    let session = create_session(&daemon, &token, &project, "lines");
    let id = session["id"].as_str().unwrap().to_owned();
    let path = format!("/ws/v1/sessions/{id}");

    assert!(matches!(
        connect(&daemon, &path, &token, Some("http://attacker.example")),
        Err(tungstenite::Error::Http(response)) if response.status() == 403
    ));
    assert!(matches!(
        connect(&daemon, &path, "forged", None),
        Err(tungstenite::Error::Http(response)) if response.status() == 401
    ));

    let origin = format!("http://localhost:{}", daemon.info.port);
    let mut first = connect(&daemon, &path, &token, Some(&origin)).expect("first client");
    let mut one = Terminal::default();
    one.wait_until(&mut first, "attach", |t| {
        t.has_message("attached").is_some() && !t.snapshots.is_empty()
    });
    assert_eq!(one.has_message("attached").unwrap()["controller"], true);
    one.wait_until(&mut first, "ready", |t| {
        t.output_text().contains("READY")
            || String::from_utf8_lossy(&t.snapshots[0].1).contains("READY")
    });
    first
        .send(Message::Binary(b"hello bridge\r".to_vec().into()))
        .unwrap();
    one.wait_until(&mut first, "echo", |t| {
        t.output_text().contains("LINE hello bridge")
    });

    let mut second = connect(&daemon, &path, &token, None).expect("second client");
    let mut two = Terminal::default();
    two.wait_until(&mut second, "attach", |t| !t.snapshots.is_empty());
    assert_eq!(two.has_message("attached").unwrap()["controller"], false);
    assert!(String::from_utf8_lossy(&two.snapshots[0].1).contains("LINE hello bridge"));
    second
        .send(Message::Binary(b"ignored\r".to_vec().into()))
        .unwrap();
    two.wait_until(&mut second, "rejection", |t| {
        t.messages
            .iter()
            .any(|m| m["type"] == "error" && m["code"] == "not_controller")
    });

    let (_, listed) = daemon.call("GET", &format!("/api/v1/sessions/{id}"), Some(&token), None);
    assert_eq!(listed["live"]["clients"], 2);

    close_gracefully(&mut first);
    drop(first);
    two.wait_until(&mut second, "control handover", |t| {
        t.messages
            .iter()
            .any(|m| m["type"] == "control" && m["controller"] == true)
    });
    second
        .send(Message::Binary(b"from second\r".to_vec().into()))
        .unwrap();
    two.wait_until(&mut second, "second echo", |t| {
        t.output_text().contains("LINE from second")
    });
    assert!(!two.output_text().contains("LINE ignored"));
    let before = two.snapshots.len();
    second
        .send(Message::Text(json!({"type": "resync"}).to_string().into()))
        .unwrap();
    two.wait_until(&mut second, "requested snapshot", |t| {
        t.snapshots.len() > before
    });
    assert!(String::from_utf8_lossy(&two.snapshots[before].1).contains("LINE from second"));
    second
        .send(Message::Text(
            json!({"type": "resize", "cols": 90, "rows": 25})
                .to_string()
                .into(),
        ))
        .unwrap();
    two.wait_until(&mut second, "resize notice", |t| {
        t.messages
            .iter()
            .any(|m| m["type"] == "resize" && m["cols"] == 90)
    });
    drop(second);

    let mut third = connect(&daemon, &path, &token, None).expect("reconnect");
    let mut three = Terminal::default();
    three.wait_until(&mut third, "restore", |t| !t.snapshots.is_empty());
    let restored = String::from_utf8_lossy(&three.snapshots[0].1).into_owned();
    assert!(restored.contains("LINE hello bridge") && restored.contains("LINE from second"));
    assert_eq!(three.has_message("attached").unwrap()["cols"], 90);

    let (status, stopped) = daemon.call(
        "POST",
        &format!("/api/v1/sessions/{id}/stop"),
        Some(&token),
        None,
    );
    assert_eq!(status, 200);
    assert_eq!(stopped["status"], "exited", "{stopped}");
    three.wait_until(&mut third, "exit", |t| t.has_message("exit").is_some());
    three.wait_until(&mut third, "close", |t| t.closed);

    let mut fourth = connect(&daemon, &path, &token, None).expect("exited session");
    let mut four = Terminal::default();
    four.wait_until(&mut fourth, "stored terminal", |t| {
        t.has_message("exit").is_some()
    });
    assert!(String::from_utf8_lossy(&four.snapshots[0].1).contains("LINE from second"));
    assert_eq!(four.has_message("attached").unwrap()["controller"], false);
}

#[test]
fn sessions_restart_report_exits_and_protect_their_project() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "sleeper", &["sleep", "120"]);
    fixture_profile(&daemon, &token, "quitter", &["exit", "3"]);
    let project = import_project(&daemon, &token);

    let quitter = create_session(&daemon, &token, &project, "quitter");
    let quitter_id = quitter["id"].as_str().unwrap().to_owned();
    let deadline = Instant::now() + WAIT;
    let exited = loop {
        let (_, current) = daemon.call(
            "GET",
            &format!("/api/v1/sessions/{quitter_id}"),
            Some(&token),
            None,
        );
        if current["status"] == "exited" {
            break current;
        }
        assert!(Instant::now() < deadline, "session did not exit");
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(exited["exit_code"], 3);
    assert!(exited["live"].is_null());

    let sleeper = create_session(&daemon, &token, &project, "sleeper");
    let sleeper_id = sleeper["id"].as_str().unwrap().to_owned();
    let first_pid = sleeper["process_id"].as_u64().unwrap();
    let (status, restarted) = daemon.call(
        "POST",
        &format!("/api/v1/sessions/{sleeper_id}/restart"),
        Some(&token),
        None,
    );
    assert_eq!(status, 200, "{restarted}");
    assert_eq!(restarted["status"], "running");
    assert_ne!(restarted["process_id"].as_u64().unwrap(), first_pid);
    assert!(!bridge_fixture::process_alive(
        u32::try_from(first_pid).unwrap()
    ));

    let (status, refused) = daemon.call(
        "DELETE",
        &format!("/api/v1/sessions/{sleeper_id}"),
        Some(&token),
        None,
    );
    assert_eq!(status, 409);
    assert_eq!(refused["error"]["code"], "session_active");

    let project_id = project["id"].as_str().unwrap();
    let (status, blocked) = daemon.call(
        "DELETE",
        &format!("/api/v1/projects/{project_id}"),
        Some(&token),
        None,
    );
    assert_eq!(status, 409);
    assert_eq!(blocked["error"]["code"], "project_has_active_sessions");

    let second_pid = u32::try_from(restarted["process_id"].as_u64().unwrap()).unwrap();
    let (status, _) = daemon.call(
        "DELETE",
        &format!("/api/v1/projects/{project_id}?stop_sessions=true"),
        Some(&token),
        None,
    );
    assert_eq!(status, 204);
    assert!(!bridge_fixture::process_alive(second_pid));
    let (_, sessions) = daemon.call("GET", "/api/v1/sessions", Some(&token), None);
    assert_eq!(sessions, json!([]));

    let (status, failed) = daemon.call(
        "POST",
        "/api/v1/agents",
        Some(&token),
        Some(json!({"id": "ghost", "name": "Ghost", "command": "agent-bridge-missing-cli"})),
    );
    assert_eq!(status, 201, "{failed}");
    let other = import_named_project(&daemon, &token, "second");
    let (status, ghost) = daemon.call(
        "POST",
        "/api/v1/sessions",
        Some(&token),
        Some(json!({"project_id": other["id"], "profile_id": "ghost"})),
    );
    assert_eq!(status, 201);
    assert_eq!(ghost["status"], "failed");
    assert!(ghost["error"].as_str().unwrap().contains("not found"));
}

#[test]
fn a_clean_shutdown_stops_agents_and_keeps_their_history() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "sleeper", &["sleep", "120"]);
    let project = import_project(&daemon, &token);
    let session = create_session(&daemon, &token, &project, "sleeper");
    let pid = u32::try_from(session["process_id"].as_u64().unwrap()).unwrap();
    let id = session["id"].as_str().unwrap().to_owned();
    let mut socket = connect(&daemon, &format!("/ws/v1/sessions/{id}"), &token, None).unwrap();
    let mut terminal = Terminal::default();
    terminal.wait_until(&mut socket, "sleeping", |t| {
        t.output_text().contains("SLEEPING")
            || t.snapshots
                .iter()
                .any(|(_, data)| String::from_utf8_lossy(data).contains("SLEEPING"))
    });
    drop(socket);
    let home = daemon.stop();
    assert!(!bridge_fixture::process_alive(pid));

    let daemon = Daemon::start_in(home);
    let (_, restored) = daemon.cli("GET", &format!("/api/v1/sessions/{id}"), None);
    assert_eq!(restored["status"], "exited");
    let mut socket = connect(&daemon, &format!("/ws/v1/sessions/{id}"), &token, None).unwrap();
    let mut terminal = Terminal::default();
    terminal.wait_until(&mut socket, "history", |t| t.has_message("exit").is_some());
    assert!(String::from_utf8_lossy(&terminal.snapshots[0].1).contains("SLEEPING"));
}

#[test]
fn ten_sessions_of_one_agent_keep_their_input_and_output_apart() {
    const SESSIONS: usize = 10;
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "lines", &["lines"]);
    let projects = [
        import_named_project(&daemon, &token, "first"),
        import_named_project(&daemon, &token, "second"),
    ];
    let sessions: Vec<Value> = (0..SESSIONS)
        .map(|index| create_session(&daemon, &token, &projects[index % 2], "lines"))
        .collect();
    let mut pids: Vec<u64> = sessions
        .iter()
        .map(|session| session["process_id"].as_u64().expect("process id"))
        .collect();
    pids.sort_unstable();
    pids.dedup();
    assert_eq!(pids.len(), SESSIONS, "every session runs its own process");

    let text = |terminal: &Terminal| {
        let mut text = terminal
            .snapshots
            .iter()
            .map(|(_, data)| String::from_utf8_lossy(data).into_owned())
            .collect::<String>();
        text.push_str(&terminal.output_text());
        text
    };
    let mut sockets: Vec<(Socket, Terminal)> = sessions
        .iter()
        .map(|session| {
            let id = session["id"].as_str().expect("id");
            let mut socket =
                connect(&daemon, &format!("/ws/v1/sessions/{id}"), &token, None).expect("attach");
            let mut terminal = Terminal::default();
            terminal.wait_until(&mut socket, "ready", |t| text(t).contains("READY"));
            assert_eq!(
                terminal.has_message("attached").unwrap()["controller"],
                true
            );
            (socket, terminal)
        })
        .collect();

    let marker = |index: usize| format!("marker-{index:02}-of-{SESSIONS}");
    for round in 0..3 {
        for (index, (socket, _)) in sockets.iter_mut().enumerate() {
            let input = format!("{} round {round}\r", marker(index));
            socket
                .send(Message::Binary(input.into_bytes().into()))
                .expect("send input");
        }
    }
    for (index, (socket, terminal)) in sockets.iter_mut().enumerate() {
        terminal.wait_until(socket, "all echoes", |t| {
            text(t).contains(&format!("LINE {} round 2", marker(index)))
        });
        let seen = text(terminal);
        for round in 0..3 {
            assert!(seen.contains(&format!("LINE {} round {round}", marker(index))));
        }
        for other in (0..SESSIONS).filter(|other| *other != index) {
            assert!(
                !seen.contains(&marker(other)),
                "session {index} received the input of session {other}"
            );
        }
    }

    let (_, listed) = daemon.call("GET", "/api/v1/sessions", Some(&token), None);
    let listed = listed.as_array().expect("sessions");
    assert_eq!(listed.len(), SESSIONS);
    assert!(listed.iter().all(|session| session["status"] == "running"));
    for (socket, _) in &mut sockets {
        close_gracefully(socket);
    }
}

#[test]
fn requests_are_read_completely_before_the_connection_closes() {
    use std::io::{Read, Write};
    let daemon = Daemon::start();
    for attempt in 0..20 {
        let mut stream =
            TcpStream::connect(("127.0.0.1", daemon.info.port)).expect("connect to the daemon");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .expect("timeout");
        let headers = format!(
            "POST /api/v1/auth/launch-code HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n",
            daemon.info.port, daemon.info.token
        );
        stream.write_all(headers.as_bytes()).expect("send headers");
        // The end of the (empty) body arrives after the server has seen the
        // headers. A server that answers without reading it closes the
        // connection with the terminator unread, which resets it.
        std::thread::sleep(Duration::from_millis(50));
        stream
            .write_all(b"0\r\n\r\n")
            .expect("send the end of the body");
        let mut response = Vec::new();
        if let Err(error) = stream.read_to_end(&mut response) {
            panic!("attempt {attempt}: the connection was reset instead of closed: {error}");
        }
        let response = String::from_utf8_lossy(&response);
        assert!(
            response.starts_with("HTTP/1.1 200"),
            "attempt {attempt}: {response}"
        );
    }
}

fn group(id: &str, tabs: &[&Value]) -> Value {
    let tabs: Vec<&Value> = tabs.iter().map(|session| &session["id"]).collect();
    json!({"type": "group", "id": id, "tabs": tabs, "active": tabs.first()})
}

#[test]
fn the_workspace_is_versioned_and_refuses_stale_saves() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    for (method, path) in [
        ("GET", "/api/v1/workspace"),
        ("PUT", "/api/v1/workspace"),
        ("GET", "/api/v1/preferences"),
        ("PATCH", "/api/v1/preferences"),
        ("GET", "/api/v1/layouts"),
        ("POST", "/api/v1/layouts"),
        ("PUT", "/api/v1/projects/order"),
    ] {
        let (status, _) = daemon.call(method, path, None, Some(json!({})));
        assert_eq!(status, 401, "{method} {path}");
    }

    let (status, workspace) = daemon.call("GET", "/api/v1/workspace", Some(&token), None);
    assert_eq!(status, 200, "{workspace}");
    assert_eq!(workspace["revision"], 0);
    assert_eq!(workspace["layout"]["root"]["type"], "group");

    fixture_profile(&daemon, &token, "sleeper", &["sleep", "120"]);
    let project = import_project(&daemon, &token);
    let first = create_session(&daemon, &token, &project, "sleeper");
    let second = create_session(&daemon, &token, &project, "sleeper");
    let unknown = json!({"id": "00000000-0000-4000-8000-000000000000"});
    let layout = json!({
        "root": {
            "type": "split", "id": "split-1", "direction": "horizontal", "ratio": 0.3,
            "children": [group("left", &[&first, &unknown]), group("right", &[&second])],
        },
        "focused_group": "right",
    });
    let (status, saved) = daemon.call(
        "PUT",
        "/api/v1/workspace",
        Some(&token),
        Some(json!({"revision": 0, "layout": layout, "recent_sessions": [second["id"]]})),
    );
    assert_eq!(status, 200, "{saved}");
    assert_eq!(saved["revision"], 1);
    assert_eq!(
        saved["layout"]["root"]["children"][0]["tabs"],
        json!([first["id"]])
    );
    assert_eq!(saved["layout"]["root"]["ratio"], 0.3);

    let (status, stale) = daemon.call(
        "PUT",
        "/api/v1/workspace",
        Some(&token),
        Some(json!({"revision": 0, "layout": {"root": group("group-1", &[])}})),
    );
    assert_eq!(status, 409, "{stale}");
    assert_eq!(stale["error"]["code"], "workspace_conflict");
    let (_, current) = daemon.call("GET", "/api/v1/workspace", Some(&token), None);
    assert_eq!(current, saved);

    let mut root = group("g0", &[]);
    for index in 1..9 {
        root = json!({
            "type": "split", "id": format!("s{index}"), "direction": "vertical",
            "children": [root, group(&format!("g{index}"), &[])],
        });
    }
    let (status, refused) = daemon.call(
        "PUT",
        "/api/v1/workspace",
        Some(&token),
        Some(json!({"revision": 1, "layout": {"root": root}})),
    );
    assert_eq!(status, 422, "{refused}");
    assert_eq!(refused["error"]["code"], "invalid_layout");

    let (_, sessions) = daemon.call("GET", "/api/v1/sessions", Some(&token), None);
    let sessions = sessions.as_array().expect("sessions");
    assert_eq!(sessions.len(), 2, "saving a workspace starts nothing");
    assert!(
        sessions
            .iter()
            .all(|session| session["status"] == "running")
    );
}

#[test]
fn preferences_are_merged_and_validated() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let (status, defaults) = daemon.call("GET", "/api/v1/preferences", Some(&token), None);
    assert_eq!(status, 200);
    assert_eq!(defaults["terminal"]["scrollback_lines"], 5000);
    assert_eq!(defaults["confirm_before_stop"], true);

    let (status, patched) = daemon.call(
        "PATCH",
        "/api/v1/preferences",
        Some(&token),
        Some(json!({
            "terminal": {"font_size": 16, "theme": "nord"},
            "shortcuts": {"palette.open": "Ctrl+Alt+P"},
        })),
    );
    assert_eq!(status, 200, "{patched}");
    let (_, again) = daemon.call(
        "PATCH",
        "/api/v1/preferences",
        Some(&token),
        Some(json!({"terminal": {"scrollback_lines": 25000}})),
    );
    assert_eq!(again["terminal"]["font_size"], 16);
    assert_eq!(again["terminal"]["theme"], "nord");
    assert_eq!(again["terminal"]["scrollback_lines"], 25000);
    assert_eq!(again["shortcuts"]["palette.open"], "Ctrl+Alt+P");

    let (_, reset) = daemon.call(
        "PATCH",
        "/api/v1/preferences",
        Some(&token),
        Some(json!({"terminal": {"font_size": null}, "shortcuts": null})),
    );
    assert_eq!(reset["terminal"]["font_size"], 13);
    assert_eq!(reset["terminal"]["theme"], "nord");
    assert_eq!(reset["shortcuts"], json!({}));

    for invalid in [
        json!({"terminal": {"scrollback_lines": 1234}}),
        json!({"terminal": {"font_size": 99}}),
        json!({"terminal": {"theme": "neon"}}),
        json!({"terminal": {"font_family": "x; } body { color: red"}}),
        json!({"shortcuts": {"palette.open": "Ctrl+<script>"}}),
        json!({"unknown": true}),
        json!([1, 2]),
    ] {
        let (status, error) = daemon.call(
            "PATCH",
            "/api/v1/preferences",
            Some(&token),
            Some(invalid.clone()),
        );
        assert_eq!(status, 422, "{invalid}: {error}");
    }
    let (_, kept) = daemon.call("GET", "/api/v1/preferences", Some(&token), None);
    assert_eq!(kept, reset);
}

#[test]
fn named_layouts_and_custom_order() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let layout = json!({"root": group("group-1", &[])});
    let (status, created) = daemon.call(
        "POST",
        "/api/v1/layouts",
        Some(&token),
        Some(json!({"name": "Review <b>", "layout": layout})),
    );
    assert_eq!(status, 201, "{created}");
    assert_eq!(created["name"], "Review <b>");
    let id = created["id"].as_str().expect("layout id").to_owned();
    let (status, clash) = daemon.call(
        "POST",
        "/api/v1/layouts",
        Some(&token),
        Some(json!({"name": "review <B>", "layout": layout})),
    );
    assert_eq!(status, 409, "{clash}");
    assert_eq!(clash["error"]["code"], "layout_exists");
    let (status, renamed) = daemon.call(
        "PATCH",
        &format!("/api/v1/layouts/{id}"),
        Some(&token),
        Some(json!({"name": "Two columns"})),
    );
    assert_eq!(status, 200, "{renamed}");
    assert_eq!(renamed["layout"], created["layout"]);
    let (_, listed) = daemon.call("GET", "/api/v1/layouts", Some(&token), None);
    assert_eq!(listed.as_array().expect("layouts").len(), 1);
    let (status, _) = daemon.call(
        "DELETE",
        &format!("/api/v1/layouts/{id}"),
        Some(&token),
        None,
    );
    assert_eq!(status, 204);
    let (status, _) = daemon.call("GET", &format!("/api/v1/layouts/{id}"), Some(&token), None);
    assert_eq!(status, 404);
    let (status, _) = daemon.call("GET", "/api/v1/layouts/not-an-id", Some(&token), None);
    assert_eq!(status, 404);

    let alpha = import_named_project(&daemon, &token, "alpha");
    let beta = import_named_project(&daemon, &token, "beta");
    let (status, _) = daemon.call(
        "PUT",
        "/api/v1/projects/order",
        Some(&token),
        Some(json!({"ids": [beta["id"], alpha["id"]]})),
    );
    assert_eq!(status, 204);
    let (_, projects) = daemon.call("GET", "/api/v1/projects", Some(&token), None);
    let names: Vec<&str> = projects
        .as_array()
        .expect("projects")
        .iter()
        .map(|project| project["name"].as_str().expect("name"))
        .collect();
    assert_eq!(names, ["beta", "alpha"]);
    let alpha_id = alpha["id"].as_str().expect("project id");
    let (status, favorite) = daemon.call(
        "PATCH",
        &format!("/api/v1/projects/{alpha_id}"),
        Some(&token),
        Some(json!({"favorite": true})),
    );
    assert_eq!(status, 200, "{favorite}");
    assert_eq!(favorite["favorite"], true);
    assert_eq!(favorite["name"], "alpha");

    fixture_profile(&daemon, &token, "sleeper", &["sleep", "120"]);
    let one = create_session(&daemon, &token, &alpha, "sleeper");
    let two = create_session(&daemon, &token, &alpha, "sleeper");
    let foreign = create_session(&daemon, &token, &beta, "sleeper");
    let order = format!("/api/v1/projects/{alpha_id}/sessions/order");
    let (status, reordered) = daemon.call(
        "PUT",
        &order,
        Some(&token),
        Some(json!({"ids": [two["id"], one["id"]]})),
    );
    assert_eq!(status, 200, "{reordered}");
    let reordered = reordered.as_array().expect("sessions");
    let ids: Vec<&Value> = reordered.iter().map(|session| &session["id"]).collect();
    assert_eq!(ids, [&two["id"], &one["id"]]);
    assert!(
        reordered
            .iter()
            .all(|session| session["status"] == "running")
    );
    let (status, refused) = daemon.call(
        "PUT",
        &order,
        Some(&token),
        Some(json!({"ids": [one["id"], foreign["id"]]})),
    );
    assert_eq!(status, 422, "{refused}");
    let foreign_id = foreign["id"].as_str().expect("session id");
    let (_, foreign_now) = daemon.call(
        "GET",
        &format!("/api/v1/sessions/{foreign_id}"),
        Some(&token),
        None,
    );
    assert_eq!(foreign_now["project_id"], beta["id"]);
    assert_eq!(foreign_now["status"], "running");

    let daemon = Daemon::start_in(daemon.stop());
    let (_, projects) = daemon.cli("GET", "/api/v1/projects", None);
    let projects = projects.as_array().expect("projects");
    let names: Vec<&str> = projects
        .iter()
        .map(|project| project["name"].as_str().expect("name"))
        .collect();
    assert_eq!(names, ["beta", "alpha"]);
    assert_eq!(projects[1]["favorite"], true);
    let (_, sessions) = daemon.cli("GET", "/api/v1/sessions", None);
    let ids: Vec<&Value> = sessions
        .as_array()
        .expect("sessions")
        .iter()
        .filter(|session| session["project_id"] == alpha["id"])
        .map(|session| &session["id"])
        .collect();
    assert_eq!(ids, [&two["id"], &one["id"]]);
}

fn session_unread(daemon: &Daemon, token: &str, id: &str) -> bool {
    let (status, session) =
        daemon.call("GET", &format!("/api/v1/sessions/{id}"), Some(token), None);
    assert_eq!(status, 200, "{session}");
    session["unread"].as_bool().expect("unread flag")
}

fn activity(events: &Terminal, id: &str) -> Vec<bool> {
    events
        .messages
        .iter()
        .filter(|message| message["type"] == "session_activity" && message["id"] == id)
        .map(|message| message["unread"].as_bool().expect("unread flag"))
        .collect()
}

fn learned_unread(events: &Terminal, id: &str, created: &Value) -> bool {
    events
        .messages
        .iter()
        .filter_map(|message| match message["type"].as_str() {
            Some("session_activity") if message["id"] == id => message["unread"].as_bool(),
            Some("session_updated") if message["session"]["id"] == id => {
                message["session"]["unread"].as_bool()
            }
            _ => None,
        })
        .next_back()
        .unwrap_or_else(|| created["unread"].as_bool().expect("unread flag"))
}

fn visibility(socket: &mut Socket, visible: bool) {
    socket
        .send(Message::Text(
            json!({"type": "visibility", "visible": visible})
                .to_string()
                .into(),
        ))
        .expect("send visibility");
}

#[test]
fn a_client_that_follows_responses_and_events_ends_with_the_daemons_flag() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "lines", &["lines"]);
    let project = import_project(&daemon, &token);
    let mut events_socket = connect(&daemon, "/ws/v1/events", &token, None).expect("events");
    let mut events = Terminal::default();
    events.wait_until(&mut events_socket, "hello", |events| {
        events.has_message("hello").is_some()
    });
    for _ in 0..10 {
        let created = create_session(&daemon, &token, &project, "lines");
        let id = created["id"].as_str().expect("session id").to_owned();
        let mut socket =
            connect(&daemon, &format!("/ws/v1/sessions/{id}"), &token, None).expect("terminal");
        let mut terminal = Terminal::default();
        terminal.wait_until(&mut socket, "attached", |terminal| {
            terminal.has_message("attached").is_some()
        });
        visibility(&mut socket, true);
        let settled = Instant::now() + Duration::from_secs(1);
        while Instant::now() < settled {
            events.pump(&mut events_socket);
        }
        let learned = learned_unread(&events, &id, &created);
        assert_eq!(
            learned,
            session_unread(&daemon, &token, &id),
            "the response, the session updates and the activity events lead to the daemon's flag"
        );
        assert!(!learned, "a session shown on screen is read");
    }
}

#[test]
fn output_missed_by_hidden_views_stays_unread_until_seen() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "lines", &["lines"]);
    let project = import_project(&daemon, &token);
    let mut events_socket = connect(&daemon, "/ws/v1/events", &token, None).expect("events");
    let mut events = Terminal::default();
    events.wait_until(&mut events_socket, "hello", |events| {
        events.has_message("hello").is_some()
    });
    let session = create_session(&daemon, &token, &project, "lines");
    let id = session["id"].as_str().expect("session id").to_owned();
    events.wait_until(
        &mut events_socket,
        "unread output before any view",
        |events| activity(events, &id) == [true],
    );
    assert!(session_unread(&daemon, &token, &id));

    let mut socket =
        connect(&daemon, &format!("/ws/v1/sessions/{id}"), &token, None).expect("terminal");
    let mut terminal = Terminal::default();
    terminal.wait_until(&mut socket, "attached", |terminal| {
        terminal.has_message("attached").is_some()
    });
    assert!(
        session_unread(&daemon, &token, &id),
        "attaching alone does not mark output as seen"
    );
    visibility(&mut socket, true);
    events.wait_until(&mut events_socket, "seen", |events| {
        activity(events, &id) == [true, false]
    });
    assert!(!session_unread(&daemon, &token, &id));

    visibility(&mut socket, false);
    socket
        .send(Message::Binary(b"while hidden\r".to_vec().into()))
        .expect("send input");
    terminal.wait_until(&mut socket, "echo", |terminal| {
        terminal.output_text().contains("LINE while hidden")
    });
    events.wait_until(&mut events_socket, "unread again", |events| {
        activity(events, &id) == [true, false, true]
    });
    assert!(
        terminal.has_message("error").is_none(),
        "{:?}",
        terminal.messages
    );

    let (status, _) = daemon.call(
        "POST",
        &format!("/api/v1/sessions/{id}/seen"),
        Some(&token),
        None,
    );
    assert_eq!(status, 204);
    events.wait_until(&mut events_socket, "seen through the API", |events| {
        activity(events, &id) == [true, false, true, false]
    });

    socket
        .send(Message::Binary(b"before stopping\r".to_vec().into()))
        .expect("send input");
    terminal.wait_until(&mut socket, "echo", |terminal| {
        terminal.output_text().contains("LINE before stopping")
    });
    let (status, stopped) = daemon.call(
        "POST",
        &format!("/api/v1/sessions/{id}/stop"),
        Some(&token),
        None,
    );
    assert_eq!(status, 200, "{stopped}");
    assert!(
        session_unread(&daemon, &token, &id),
        "output nobody saw stays unread after the session ends"
    );
    let (status, _) = daemon.call(
        "POST",
        &format!("/api/v1/sessions/{id}/seen"),
        Some(&token),
        None,
    );
    assert_eq!(status, 204);
    assert!(!session_unread(&daemon, &token, &id));
    let (status, _) = daemon.call(
        "POST",
        "/api/v1/sessions/00000000-0000-4000-8000-000000000000/seen",
        Some(&token),
        None,
    );
    assert_eq!(status, 404);
}

struct Fetched {
    status: u16,
    text: String,
    lines: Option<String>,
    truncated: Option<String>,
}

fn fetch_text(daemon: &Daemon, path: &str, token: Option<&str>) -> Fetched {
    let mut request = ureq::http::Request::builder()
        .method("GET")
        .uri(daemon.url(path));
    if let Some(token) = token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    let response = daemon
        .agent()
        .run(request.body(()).expect("request"))
        .expect("daemon answers");
    let header = |name: &str| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned)
    };
    let lines = header("x-agent-bridge-lines");
    let truncated = header("x-agent-bridge-truncated");
    let status = response.status().as_u16();
    let text = response.into_body().read_to_string().unwrap_or_default();
    Fetched {
        status,
        text,
        lines,
        truncated,
    }
}

fn wait_for_export(daemon: &Daemon, token: &str, id: &str, needle: &str) -> Fetched {
    let deadline = Instant::now() + WAIT;
    loop {
        let fetched = fetch_text(
            daemon,
            &format!("/api/v1/sessions/{id}/export"),
            Some(token),
        );
        if fetched.status == 200 && fetched.text.contains(needle) {
            return fetched;
        }
        assert!(
            Instant::now() < deadline,
            "the export never contained {needle:?} (status {})",
            fetched.status
        );
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[test]
fn sessions_export_their_history_as_plain_or_styled_text() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "kept", &["history", "1500", "kept"]);
    fixture_profile(&daemon, &token, "big", &["history", "3000", "big"]);
    let project = import_project(&daemon, &token);
    let session = create_session(&daemon, &token, &project, "kept");
    let id = session["id"].as_str().expect("session id").to_owned();

    let all = wait_for_export(&daemon, &token, &id, "kept READY");
    assert!(
        all.text
            .starts_with("kept 000001 output line with colour and plain text after it\n"),
        "{}",
        &all.text[..all.text.len().min(120)]
    );
    assert!(all.text.contains("\nkept 001500 output line"));
    assert!(!all.text.contains('\u{1b}'));
    assert_eq!(all.lines, Some(all.text.lines().count().to_string()));
    assert_eq!(all.truncated.as_deref(), Some("false"));

    let export = |query: &str| {
        fetch_text(
            &daemon,
            &format!("/api/v1/sessions/{id}/export{query}"),
            Some(&token),
        )
    };
    let styled = export("?format=ansi&scope=all");
    assert_eq!(styled.status, 200);
    let first = styled.text.lines().next().unwrap_or_default();
    assert!(
        first.starts_with("\u{1b}[0;32mkept 000001")
            && first.contains("\u{1b}[0;1;34mwith colour\u{1b}[0m and plain text after it"),
        "{first:?}"
    );
    let visible = export("?format=text&scope=visible");
    assert!(visible.text.lines().count() <= 30);
    assert!(visible.text.contains("kept READY"));
    assert!(!visible.text.contains("kept 000001 "));

    assert_eq!(export("?format=html").status, 400);
    assert_eq!(export("?scope=everything").status, 400);
    let stranger = fetch_text(&daemon, &format!("/api/v1/sessions/{id}/export"), None);
    assert_eq!(stranger.status, 401);
    assert!(stranger.text.is_empty() || !stranger.text.contains("kept"));
    let missing = fetch_text(
        &daemon,
        "/api/v1/sessions/00000000-0000-4000-8000-000000000000/export",
        Some(&token),
    );
    assert_eq!(missing.status, 404);

    let (status, preferences) = daemon.call(
        "PATCH",
        "/api/v1/preferences",
        Some(&token),
        Some(json!({"terminal": {"scrollback_lines": 2000}})),
    );
    assert_eq!(status, 200, "{preferences}");
    let big = create_session(&daemon, &token, &project, "big");
    let big_id = big["id"].as_str().expect("session id").to_owned();
    let trimmed = wait_for_export(&daemon, &token, &big_id, "big READY");
    assert_eq!(trimmed.truncated.as_deref(), Some("true"));
    assert!(!trimmed.text.contains("big 000001 "));
    assert!(trimmed.text.contains("\nbig 003000 output line"));
    let kept_lines = trimmed.text.lines().count();
    assert!(
        (2_000..=2_031).contains(&kept_lines),
        "{kept_lines} lines kept"
    );

    let (status, stopped) = daemon.call(
        "POST",
        &format!("/api/v1/sessions/{id}/stop"),
        Some(&token),
        None,
    );
    assert_eq!(status, 200, "{stopped}");
    let deadline = Instant::now() + WAIT;
    loop {
        let (_, current) =
            daemon.call("GET", &format!("/api/v1/sessions/{id}"), Some(&token), None);
        if current["status"] == "exited" {
            break;
        }
        assert!(Instant::now() < deadline, "the session never exited");
        std::thread::sleep(Duration::from_millis(100));
    }
    let after = wait_for_export(&daemon, &token, &id, "kept 000001 output line");
    assert!(after.text.contains("kept 001500 output line"));
}

#[test]
fn environment_values_are_write_only_and_still_reach_the_agent() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let command = bridge_fixture::binary_path().to_string_lossy().into_owned();
    let args = json!(["env", "AB_SECRET", "AB_PUBLIC"]);
    let inherited_path = std::env::var("PATH").expect("PATH is set");
    let (status, created) = daemon.call(
        "POST",
        "/api/v1/agents",
        Some(&token),
        Some(json!({
            "id": "env-check",
            "name": "Env check",
            "command": command,
            "args": args,
            "env": {"AB_SECRET": "sk-test-secret", "PATH": inherited_path},
        })),
    );
    assert_eq!(status, 201, "{created}");
    assert_eq!(created["env"], json!({"AB_SECRET": null, "PATH": null}));
    assert_eq!(created["inherited_overrides"], json!(["PATH"]));
    assert!(!created.to_string().contains("sk-test-secret"));

    let (_, listed) = daemon.call("GET", "/api/v1/agents", Some(&token), None);
    assert!(!listed.to_string().contains("sk-test-secret"));
    let (status, _) = daemon.call("GET", "/api/v1/agents/env-check/environment", None, None);
    assert_eq!(status, 401);
    let (status, revealed) = daemon.call(
        "GET",
        "/api/v1/agents/env-check/environment",
        Some(&token),
        None,
    );
    assert_eq!(status, 200);
    assert_eq!(revealed["env"]["AB_SECRET"], "sk-test-secret");

    let (status, updated) = daemon.call(
        "PUT",
        "/api/v1/agents/env-check",
        Some(&token),
        Some(json!({
            "name": "Env check",
            "command": command,
            "args": args,
            "env": {"AB_SECRET": null, "AB_PUBLIC": "visible"},
        })),
    );
    assert_eq!(status, 200, "{updated}");
    assert_eq!(
        updated["env"],
        json!({"AB_PUBLIC": null, "AB_SECRET": null})
    );
    assert_eq!(updated["inherited_overrides"], json!([]));
    let (_, revealed) = daemon.call(
        "GET",
        "/api/v1/agents/env-check/environment",
        Some(&token),
        None,
    );
    assert_eq!(
        revealed["env"],
        json!({"AB_PUBLIC": "visible", "AB_SECRET": "sk-test-secret"})
    );

    let (status, refused) = daemon.call(
        "PUT",
        "/api/v1/agents/env-check",
        Some(&token),
        Some(json!({"name": "Env check", "command": command, "env": {"AB_OTHER": null}})),
    );
    assert_eq!(status, 422, "{refused}");
    let (status, checked) = daemon.call(
        "POST",
        "/api/v1/agents/validate",
        Some(&token),
        Some(json!({"command": command, "profile_id": "env-check", "env": {"AB_SECRET": null}})),
    );
    assert_eq!(status, 200, "{checked}");
    assert_eq!(checked["status"], "available");
    let (status, _) = daemon.call(
        "POST",
        "/api/v1/agents/validate",
        Some(&token),
        Some(json!({"command": command, "env": {"AB_SECRET": null}})),
    );
    assert_eq!(status, 422);

    let project = import_project(&daemon, &token);
    let session = create_session(&daemon, &token, &project, "env-check");
    assert_eq!(
        session["launch_configuration"]["env"],
        json!({"AB_PUBLIC": null, "AB_SECRET": null})
    );
    assert!(!session.to_string().contains("sk-test-secret"));
    let id = session["id"].as_str().expect("session id").to_owned();
    let output = wait_for_export(&daemon, &token, &id, "DONE");
    assert!(
        output.text.contains("ENV AB_SECRET=sk-test-secret"),
        "{}",
        output.text
    );
    assert!(output.text.contains("ENV AB_PUBLIC=visible"));
    let (_, sessions) = daemon.call("GET", "/api/v1/sessions", Some(&token), None);
    assert!(!sessions.to_string().contains("sk-test-secret"));
    let (_, one) = daemon.call("GET", &format!("/api/v1/sessions/{id}"), Some(&token), None);
    assert!(!one.to_string().contains("sk-test-secret"));
}

fn diagnostics(daemon: &Daemon, token: &str, id: &str) -> Value {
    let (status, body) = daemon.call(
        "GET",
        &format!("/api/v1/sessions/{id}/diagnostics"),
        Some(token),
        None,
    );
    assert_eq!(status, 200, "{body}");
    body
}

fn assert_only_counts(value: &Value) {
    match value {
        Value::Object(fields) => fields.values().for_each(assert_only_counts),
        Value::Number(_) | Value::Bool(_) => {}
        other => panic!("diagnostics hold only numbers and booleans, not {other}"),
    }
}

fn shown_text(terminal: &Terminal) -> String {
    let snapshot = terminal
        .snapshots
        .last()
        .map(|(_, data)| String::from_utf8_lossy(data).into_owned())
        .unwrap_or_default();
    snapshot + &terminal.output_text()
}

#[test]
fn a_client_that_stops_reading_holds_back_neither_the_terminal_nor_other_clients() {
    const LINES: &str = "400000";
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "burst", &["burst", LINES, "stalled"]);
    let project = import_project(&daemon, &token);
    let session = create_session(&daemon, &token, &project, "burst");
    let id = session["id"].as_str().expect("session id").to_owned();
    let path = format!("/ws/v1/sessions/{id}");

    let mut stalled_socket = connect(&daemon, &path, &token, None).expect("stalled client");
    let mut stalled = Terminal::default();
    stalled.wait_until(&mut stalled_socket, "the burst waits", |terminal| {
        shown_text(terminal).contains("stalled WAITING")
    });
    let mut watcher_socket = connect(&daemon, &path, &token, None).expect("watching client");
    let mut watcher = Terminal::default();
    watcher.wait_until(&mut watcher_socket, "attached", |terminal| {
        terminal.has_message("attached").is_some()
    });
    stalled_socket
        .send(Message::Binary(b"\r".to_vec().into()))
        .expect("start the burst");

    // A watcher that falls behind is sent the screen instead of the bytes it
    // missed, so the end of the burst may come in a snapshot.
    let deadline = Instant::now() + Duration::from_secs(180);
    while !shown_text(&watcher).contains("stalled READY") {
        assert!(
            Instant::now() < deadline,
            "the burst did not finish while one client stopped reading: {}",
            diagnostics(&daemon, &token, &id)
        );
        assert!(!watcher.closed, "the watching client was disconnected");
        watcher.pump(&mut watcher_socket);
        if watcher.output.len() > 1 << 20 {
            let keep = watcher.output.len() - 4096;
            watcher.output.drain(..keep);
        }
    }

    let held = diagnostics(&daemon, &token, &id);
    let end = held["terminal"]["end_offset"].as_u64().expect("end offset");
    let retained_from = held["terminal"]["retained_from"]
        .as_u64()
        .expect("retained offset");
    let replay = held["terminal"]["replay_bytes"]
        .as_u64()
        .expect("replay size");
    assert_eq!(held["pty"]["bytes"].as_u64(), Some(end), "{held}");
    assert!(end > 16 * replay, "the burst outgrew what is kept: {held}");
    assert!(end - retained_from <= replay, "{held}");
    assert_eq!(held["transport"]["clients"], 2, "{held}");

    let deadline = Instant::now() + Duration::from_secs(180);
    while !(stalled.snapshots.len() > 1 && stalled.next_offset.is_some_and(|offset| offset >= end))
    {
        assert!(
            Instant::now() < deadline,
            "the stalled client did not catch up: {}",
            diagnostics(&daemon, &token, &id)
        );
        assert!(!stalled.closed, "the stalled client was disconnected");
        stalled.pump(&mut stalled_socket);
    }
    let resumed = diagnostics(&daemon, &token, &id);
    assert!(
        resumed["transport"]["resyncs"].as_u64() >= Some(1),
        "the client that fell behind was resynchronised: {resumed}"
    );
    assert_only_counts(&resumed);
    assert!(!resumed.to_string().contains("stalled"), "{resumed}");
    assert!(shown_text(&stalled).contains("stalled READY"), "{resumed}");

    watcher_socket
        .send(Message::Binary(b"from the viewer\r".to_vec().into()))
        .expect("send input");
    watcher.wait_until(&mut watcher_socket, "an error for the viewer", |terminal| {
        terminal.has_message("error").is_some()
    });
    stalled_socket
        .send(Message::Binary(b"still interactive\r".to_vec().into()))
        .expect("send input");
    stalled.wait_until(&mut stalled_socket, "input after the burst", |terminal| {
        terminal.output_text().contains("LINE still interactive")
    });
    assert!(!stalled.output_text().contains("from the viewer"));
    close_gracefully(&mut stalled_socket);
    close_gracefully(&mut watcher_socket);
    let (status, _) = daemon.call(
        "POST",
        &format!("/api/v1/sessions/{id}/stop"),
        Some(&token),
        None,
    );
    assert_eq!(status, 200);
    let (status, body) = daemon.call(
        "GET",
        &format!("/api/v1/sessions/{id}/diagnostics"),
        Some(&token),
        None,
    );
    assert_eq!(status, 409, "{body}");
    assert_eq!(body["error"]["code"], "session_not_running", "{body}");
}

#[path = "daemon/worktrees.rs"]
mod worktrees;

#[path = "daemon/supervision.rs"]
mod supervision;

#[path = "daemon/integrations.rs"]
mod integrations;

#[path = "daemon/liveness.rs"]
mod liveness;

#[path = "daemon/antigravity.rs"]
mod antigravity;
