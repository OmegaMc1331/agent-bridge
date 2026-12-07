//! The SDK against a real Agent Bridge daemon started for the test.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use agent_bridge_sdk::{
    AdapterClient, AgentEvent, Client, Cursor, Error, EventFilter, NotificationFilter,
    SessionFilter, StreamItem,
};
use bridge_core::runtime::RuntimeConfig;
use bridge_daemon::{DaemonInfo, Paths, ServeOptions};
use serde_json::{Value, json};

const WAIT: Duration = Duration::from_secs(20);

struct Daemon {
    info: DaemonInfo,
    home: tempfile::TempDir,
}

impl Daemon {
    fn start() -> Self {
        let home = tempfile::tempdir().expect("home");
        let paths = Paths::at(home.path().join("data"));
        let (ready_tx, ready_rx) = mpsc::channel();
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .build()
                .expect("runtime");
            let _ = runtime.block_on(bridge_daemon::serve(
                ServeOptions {
                    port: 0,
                    paths,
                    runtime: RuntimeConfig::default(),
                },
                move |ready| {
                    let _ = ready_tx.send(ready.info.clone());
                },
            ));
        });
        let info = ready_rx.recv_timeout(WAIT).expect("daemon ready");
        Self { info, home }
    }

    fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.info.port)
    }

    fn admin(&self, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .into();
        let request = ureq::http::Request::builder()
            .method(method)
            .uri(format!("{}{path}", self.url()))
            .header("Authorization", format!("Bearer {}", self.info.token));
        let response = match body {
            Some(body) => agent.run(
                request
                    .header("Content-Type", "application/json")
                    .body(body.to_string())
                    .expect("request"),
            ),
            None => agent.run(request.body(()).expect("request")),
        }
        .expect("answer");
        let status = response.status().as_u16();
        let text = response.into_body().read_to_string().unwrap_or_default();
        (status, serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    fn token(&self, scopes: &[&str]) -> String {
        self.create_token(json!({"name": "sdk test", "scopes": scopes}))
    }

    fn token_for(&self, scopes: &[&str], resources: Value) -> String {
        self.create_token(json!({"name": "sdk test", "scopes": scopes, "resources": resources}))
    }

    fn create_token(&self, body: Value) -> String {
        let (status, body) = self.admin("POST", "/api/v1/integration-tokens", Some(body));
        assert_eq!(status, 201, "{body}");
        body["secret"].as_str().expect("secret").to_owned()
    }

    fn stop(self) {
        let _ = self.admin("POST", "/api/v1/shutdown", None);
        std::thread::sleep(Duration::from_millis(500));
    }
}

fn until<T>(what: &str, mut check: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + WAIT;
    loop {
        if let Some(found) = check() {
            return found;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn repository(root: &Path) -> PathBuf {
    let repo = root.join("sdk repo");
    std::fs::create_dir_all(&repo).expect("repo");
    let git = |args: &[&str]| {
        let output = Command::new("git")
            .args([
                "-c",
                "user.name=SDK Tests",
                "-c",
                "user.email=sdk@agent-bridge.invalid",
            ])
            .args([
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
    std::fs::write(repo.join("README.md"), "sdk\n").expect("readme");
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "init"]);
    repo
}

const ALL: &[&str] = &[
    "projects:read",
    "repositories:read",
    "worktrees:read",
    "git:status:read",
    "sessions:read",
    "executions:read",
    "metrics:read",
    "events:read",
    "notifications:read",
];

#[test]
fn the_sdk_reads_follows_and_reports_against_a_real_daemon() {
    let daemon = Daemon::start();
    let repo = repository(daemon.home.path());
    let (status, project) = daemon.admin(
        "POST",
        "/api/v1/projects",
        Some(json!({"path": repo.to_string_lossy()})),
    );
    assert_eq!(status, 201, "{project}");
    let fixture = bridge_fixture::binary_path().to_string_lossy().into_owned();
    let (status, body) = daemon.admin(
        "POST",
        "/api/v1/agents",
        Some(json!({"id": "holder", "name": "Holder", "command": fixture, "args": ["args"]})),
    );
    assert_eq!(status, 201, "{body}");

    let client = Client::new(&daemon.url(), daemon.token(ALL)).expect("client");
    let info = client.check_compatible().expect("compatible");
    assert_eq!(info.api_version, "1.1");
    assert_eq!(info.caller.kind, "integration_token");
    let capabilities = client.capabilities().expect("capabilities");
    assert!(capabilities.granted("events:read") && !capabilities.granted("agent-events:write"));
    assert!(
        capabilities
            .agent_event_types
            .iter()
            .any(|kind| kind == "turn_completed")
    );

    let projects = client.projects().expect("projects");
    assert_eq!(projects.len(), 1);
    let project_id = projects[0].id;
    assert_eq!(
        client.project(project_id).expect("project").name,
        projects[0].name
    );
    assert_eq!(client.repositories().expect("repositories").len(), 1);
    let worktrees = client.worktrees(Some(project_id)).expect("worktrees");
    if let Some(worktree) = worktrees.first() {
        let status = client.worktree_status(worktree.id).expect("status");
        assert_eq!(status.branch.as_deref(), Some("main"));
    }

    let mut subscription = client
        .subscribe(&EventFilter::default(), None)
        .expect("subscribe");
    assert!(matches!(
        subscription.next_item().expect("ready"),
        Some(StreamItem::Ready { .. })
    ));
    let (status, session) = daemon.admin(
        "POST",
        "/api/v1/sessions",
        Some(json!({"project_id": project["id"], "profile_id": "holder", "cols": 80, "rows": 24})),
    );
    assert_eq!(status, 201, "{session}");
    let session_id: uuid::Uuid = session["id"].as_str().expect("id").parse().expect("uuid");
    let first = until("a live event", || match subscription.next_item() {
        Ok(Some(StreamItem::Event(event))) => Some(event),
        _ => None,
    });
    assert_eq!(first.session_id, Some(session_id));

    let sessions = client
        .sessions(&SessionFilter::default())
        .expect("sessions");
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].agent_state, "unknown");
    assert_eq!(client.session(session_id).expect("session").id, session_id);
    let executions = client.executions(session_id, Some(5)).expect("executions");
    assert_eq!(executions.len(), 1);
    let metrics = client.metrics(session_id, "5m").expect("metrics");
    assert_eq!(metrics.range, "5m");

    let (status, _) = daemon.admin("POST", &format!("/api/v1/sessions/{session_id}/stop"), None);
    assert_eq!(status, 200);
    let exited = until("the exit, read again from the journal", || {
        client
            .events_after(&EventFilter::default(), first.id)
            .filter_map(Result::ok)
            .find(|event| event.kind == "session_exited")
    });
    let page = client
        .events(&EventFilter::default(), Cursor::Latest, Some(1))
        .expect("page");
    assert_eq!(page.events.len(), 1);
    assert!(page.more);
    let older = client
        .events(
            &EventFilter::default(),
            Cursor::Before(page.before_id.expect("cursor")),
            Some(500),
        )
        .expect("older");
    assert!(!older.events.is_empty());

    drop(subscription);
    let mut resumed = client
        .subscribe(&EventFilter::default(), Some(first.id))
        .expect("resume");
    let caught_up = until("the missed exit", || match resumed.next_item() {
        Ok(Some(StreamItem::Event(event))) if event.id == exited.id => Some(event),
        _ => None,
    });
    assert_eq!(caught_up.kind, "session_exited");
    assert_eq!(resumed.last_event_id(), Some(exited.id));
    resumed.reconnect().expect("reconnect");
    assert!(
        exited.sequence.is_some(),
        "a token that reaches everything sees sequences"
    );

    // A token limited to the project reads the same events, without the
    // sequences that count those of the whole computer.
    let scoped = Client::new(
        &daemon.url(),
        daemon.token_for(
            &["events:read", "notifications:read"],
            json!({"kind": "projects", "ids": [project["id"]]}),
        ),
    )
    .expect("client");
    let mine: Vec<_> = scoped
        .events_after(&EventFilter::default(), first.id)
        .collect::<Result<_, _>>()
        .expect("events");
    assert!(mine.iter().any(|event| event.id == exited.id));
    assert!(mine.iter().all(|event| event.sequence.is_none()));
    let mut scoped_stream = scoped
        .subscribe(&EventFilter::default(), Some(first.id))
        .expect("subscribe");
    until("the exit, replayed", || match scoped_stream.next_item() {
        Ok(Some(StreamItem::Event(event))) if event.id == exited.id => Some(()),
        _ => None,
    });
    scoped
        .notifications(&NotificationFilter::default())
        .expect("notifications");

    let notifications = client
        .notifications(&NotificationFilter::default())
        .expect("notifications");
    assert!(notifications.items.len() <= 50);

    let narrow = Client::new(&daemon.url(), daemon.token(&["projects:read"])).expect("client");
    assert!(
        matches!(narrow.sessions(&SessionFilter::default()), Err(Error::Forbidden { code, .. }) if code == "insufficient_scope")
    );
    assert!(matches!(
        client.session(uuid::Uuid::new_v4()),
        Err(Error::NotFound { .. })
    ));
    let forged = Client::new(
        &daemon.url(),
        format!("abt_{}_{}", "0".repeat(16), "1".repeat(64)),
    )
    .expect("client");
    assert!(
        matches!(forged.info(), Err(Error::Unauthorized { code, .. }) if code == "invalid_token")
    );

    // An adapter registered from a manifest, turned on, and given to a profile.
    let (status, body) = daemon.admin("POST", "/api/v1/integrations", Some(json!({
        "manifest_version": 1, "id": "sdk-adapter", "name": "SDK adapter", "version": "1.0.0",
        "type": "adapter", "agent": "Fixture", "protocol_version": "1.0",
        "permissions": ["agent-events:write"], "capabilities": ["turn_started", "turn_completed"]
    })));
    assert_eq!(status, 201, "{body}");
    let (status, _) = daemon.admin(
        "POST",
        "/api/v1/integrations/sdk-adapter/enable",
        Some(json!({"confirm": true})),
    );
    assert_eq!(status, 200);
    let (status, body) = daemon.admin("POST", "/api/v1/agents", Some(json!({
        "id": "observed", "name": "Observed", "command": bridge_fixture::binary_path().to_string_lossy(),
        "args": ["write-env", "env.json", "AGENT_BRIDGE_URL", "AGENT_BRIDGE_ADAPTER_TOKEN", "AGENT_BRIDGE_ADAPTER", "AGENT_BRIDGE_SESSION_ID", "AGENT_BRIDGE_EXECUTION_ID"],
        "adapter": "sdk-adapter"
    })));
    assert_eq!(status, 201, "{body}");
    let (status, observed) = daemon.admin(
        "POST",
        "/api/v1/sessions",
        Some(
            json!({"project_id": project["id"], "profile_id": "observed", "cols": 80, "rows": 24}),
        ),
    );
    assert_eq!(status, 201, "{observed}");
    let env: Value = until("the adapter environment", || {
        serde_json::from_str(&std::fs::read_to_string(repo.join("env.json")).ok()?).ok()
    });
    let text = |name: &str| env[name].as_str().expect(name).to_owned();
    let adapter = AdapterClient::new(
        Client::new(
            &text("AGENT_BRIDGE_URL"),
            text("AGENT_BRIDGE_ADAPTER_TOKEN"),
        )
        .expect("client"),
        &text("AGENT_BRIDGE_ADAPTER"),
        text("AGENT_BRIDGE_SESSION_ID").parse().expect("uuid"),
        text("AGENT_BRIDGE_EXECUTION_ID").parse().expect("uuid"),
    );
    let receipt = adapter
        .send(&AgentEvent::new("turn_started"))
        .expect("sent");
    assert_eq!(
        (receipt.status.as_str(), receipt.state.as_str()),
        ("accepted", "turn_running")
    );
    let id = uuid::Uuid::new_v4();
    let done = AgentEvent::new("turn_completed");
    adapter.send_with(&done, id, None).expect("sent");
    assert_eq!(
        adapter.send_with(&done, id, None).expect("resent").status,
        "duplicate"
    );
    assert!(matches!(
        adapter.send(&AgentEvent::new("approval_requested").with_detail("free text")),
        Err(Error::Rejected { status: 400, .. })
    ));
    let observed_id: uuid::Uuid = observed["id"].as_str().expect("id").parse().expect("uuid");
    assert_eq!(
        client.session(observed_id).expect("session").agent_state,
        "turn_completed"
    );

    let url = daemon.url();
    daemon.stop();
    let gone = Client::new(&url, "abt_0123456789abcdef_0").expect("client");
    assert!(matches!(
        gone.info(),
        Err(Error::Unavailable(_) | Error::Timeout)
    ));
}
