use std::io::{BufRead, BufReader};

use super::*;

const API: &str = "/api/integrations/v1";

fn until<T>(what: &str, limit: Duration, mut check: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + limit;
    loop {
        if let Some(found) = check() {
            return found;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn create_token(
    daemon: &Daemon,
    owner: &str,
    scopes: &[&str],
    resources: Option<Value>,
) -> (Value, String) {
    let mut body = json!({ "name": "test integration", "scopes": scopes });
    if let Some(resources) = resources {
        body["resources"] = resources;
    }
    let (status, created) = daemon.call(
        "POST",
        "/api/v1/integration-tokens",
        Some(owner),
        Some(body),
    );
    assert_eq!(status, 201, "{created}");
    let secret = created["secret"].as_str().expect("secret").to_owned();
    (created["token"].clone(), secret)
}

fn public(daemon: &Daemon, token: &str, path: &str) -> (u16, Value) {
    daemon.call("GET", &format!("{API}{path}"), Some(token), None)
}

const V1_1: (&str, &str) = ("Agent-Bridge-API-Version", "1.1");

/// A read as a client of version 1.1 of the API sends it.
fn public11(daemon: &Daemon, token: &str, path: &str) -> (u16, Value) {
    let bearer = format!("Bearer {token}");
    let answer = raw(
        daemon,
        "GET",
        &format!("{API}{path}"),
        &[("Authorization", &bearer), V1_1],
        None,
    );
    (answer.status, answer.body)
}

struct Raw {
    status: u16,
    retry_after: Option<String>,
    body: Value,
}

fn raw(
    daemon: &Daemon,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Option<String>,
) -> Raw {
    let mut request = ureq::http::Request::builder()
        .method(method)
        .uri(daemon.url(path));
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let agent = daemon.agent();
    let response = match body {
        Some(body) => agent.run(
            request
                .header("Content-Type", "application/json")
                .body(body)
                .expect("request"),
        ),
        None => agent.run(request.body(()).expect("request")),
    }
    .expect("daemon answers");
    let status = response.status().as_u16();
    let retry_after = response
        .headers()
        .get("retry-after")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let text = response.into_body().read_to_string().unwrap_or_default();
    Raw {
        status,
        retry_after,
        body: serde_json::from_str(&text).unwrap_or(Value::Null),
    }
}

#[derive(Debug, Default, Clone)]
struct Frame {
    event: String,
    id: Option<String>,
    data: String,
}

struct Stream {
    frames: mpsc::Receiver<Frame>,
}

impl Stream {
    fn next(&self, kind: &str, limit: Duration) -> Option<Frame> {
        let deadline = Instant::now() + limit;
        loop {
            let left = deadline.checked_duration_since(Instant::now())?;
            match self.frames.recv_timeout(left) {
                Ok(frame) if frame.event == kind => return Some(frame),
                Ok(_) => {}
                Err(_) => return None,
            }
        }
    }

    fn closed(&self, limit: Duration) -> bool {
        let deadline = Instant::now() + limit;
        loop {
            let Some(left) = deadline.checked_duration_since(Instant::now()) else {
                return false;
            };
            match self.frames.recv_timeout(left) {
                Ok(_) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => return true,
                Err(mpsc::RecvTimeoutError::Timeout) => return false,
            }
        }
    }
}

fn open_stream(
    daemon: &Daemon,
    token: &str,
    query: &str,
    last_event_id: Option<&str>,
) -> Result<Stream, Raw> {
    let mut headers = Vec::new();
    if let Some(id) = last_event_id {
        headers.push(("Last-Event-ID", id));
    }
    open_stream_with(daemon, token, query, &headers)
}

fn open_stream_with(
    daemon: &Daemon,
    token: &str,
    query: &str,
    headers: &[(&str, &str)],
) -> Result<Stream, Raw> {
    let mut request = ureq::http::Request::builder()
        .method("GET")
        .uri(daemon.url(&format!("{API}/events/stream{query}")))
        .header("Authorization", format!("Bearer {token}"));
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let response = daemon
        .agent()
        .run(request.body(()).expect("request"))
        .expect("daemon answers");
    let status = response.status().as_u16();
    if status != 200 {
        let retry_after = response
            .headers()
            .get("retry-after")
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        let text = response.into_body().read_to_string().unwrap_or_default();
        return Err(Raw {
            status,
            retry_after,
            body: serde_json::from_str(&text).unwrap_or(Value::Null),
        });
    }
    assert_eq!(
        response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok()),
        Some("text/event-stream")
    );
    let (sender, frames) = mpsc::channel();
    let reader = BufReader::new(response.into_body().into_reader());
    std::thread::spawn(move || {
        let mut frame = Frame::default();
        for line in reader.lines() {
            let Ok(line) = line else { return };
            if line.is_empty() {
                if (!frame.event.is_empty() || !frame.data.is_empty())
                    && sender.send(std::mem::take(&mut frame)).is_err()
                {
                    return;
                }
                continue;
            }
            if let Some(value) = line.strip_prefix("event:") {
                frame.event = value.trim().to_owned();
            } else if let Some(value) = line.strip_prefix("id:") {
                frame.id = Some(value.trim().to_owned());
            } else if let Some(value) = line.strip_prefix("data:") {
                frame.data.push_str(value.trim_start());
            }
        }
    });
    Ok(Stream { frames })
}

fn profile_with_adapter(
    daemon: &Daemon,
    owner: &str,
    id: &str,
    command: &str,
    args: &[&str],
    adapter: Option<&str>,
) {
    let (status, body) = daemon.call(
        "POST",
        "/api/v1/agents",
        Some(owner),
        Some(json!({
            "id": id,
            "name": format!("Profile {id}"),
            "command": command,
            "args": args,
            "adapter": adapter,
        })),
    );
    assert_eq!(status, 201, "{body}");
}

const ADAPTER_ENV: &[&str] = &[
    "AGENT_BRIDGE_URL",
    "AGENT_BRIDGE_ADAPTER",
    "AGENT_BRIDGE_ADAPTER_TOKEN",
    "AGENT_BRIDGE_EXECUTION_ID",
    "AGENT_BRIDGE_SESSION_ID",
    "OPENCODE_CONFIG_DIR",
];

fn read_env(project: &Value, file: &str, previous: Option<&str>) -> Value {
    let path = PathBuf::from(project["path"].as_str().expect("project path")).join(file);
    until("the fixture to write its environment", WAIT, || {
        let text = std::fs::read_to_string(&path).ok()?;
        let value: Value = serde_json::from_str(&text).ok()?;
        let token = value["AGENT_BRIDGE_EXECUTION_ID"].as_str();
        (previous.is_none() || token != previous).then_some(value)
    })
}

fn agent_event(env: &Value, event_type: &str, extra: Value) -> Value {
    let mut event = json!({
        "protocol_version": "1.0",
        "event_id": uuid::Uuid::new_v4(),
        "source": env["AGENT_BRIDGE_ADAPTER"],
        "session_id": env["AGENT_BRIDGE_SESSION_ID"],
        "execution_id": env["AGENT_BRIDGE_EXECUTION_ID"],
        "event_type": event_type,
        "occurred_at": 1_765_000_000_000_i64,
    });
    if let Value::Object(extra) = extra {
        for (key, value) in extra {
            event[key] = value;
        }
    }
    event
}

fn post_event(daemon: &Daemon, token: &str, event: &Value) -> (u16, Value) {
    daemon.call(
        "POST",
        &format!("{API}/agent-events"),
        Some(token),
        Some(event.clone()),
    )
}

fn data_files(daemon: &Daemon) -> Vec<u8> {
    let mut bytes = Vec::new();
    for entry in std::fs::read_dir(daemon.home.path().join("data")).expect("data folder") {
        let path = entry.expect("entry").path();
        if path.is_file() {
            bytes.extend(std::fs::read(&path).unwrap_or_default());
        }
    }
    bytes
}

fn contains(haystack: &[u8], needle: &str) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle.as_bytes())
}

#[test]
fn ext01_the_integration_api_is_discoverable_and_refuses_browsers_and_foreign_credentials() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    let (_, secret) = create_token(&daemon, &owner, &["projects:read"], None);
    let bearer = format!("Bearer {secret}");

    let (status, info) = public(&daemon, &secret, "/info");
    assert_eq!(status, 200, "{info}");
    assert_eq!(info["product_version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(info["api_version"], "1.1");
    assert_eq!(info["api_versions"], json!(["1.0", "1.1"]));
    assert_eq!(info["adapter_protocol_version"], "1.0");
    assert_eq!(info["caller"]["kind"], "integration_token");
    assert_eq!(info["caller"]["scopes"], json!(["projects:read"]));
    let (status, capabilities) = public(&daemon, &secret, "/capabilities");
    assert_eq!(status, 200, "{capabilities}");
    let allowed = |path: &str| {
        capabilities["endpoints"]
            .as_array()
            .unwrap()
            .iter()
            .find(|endpoint| {
                endpoint["method"] == "GET" && endpoint["path"] == format!("{API}{path}")
            })
            .map(|endpoint| endpoint["allowed"].clone())
    };
    assert_eq!(allowed("/projects"), Some(json!(true)));
    assert_eq!(allowed("/sessions"), Some(json!(false)));
    assert!(
        capabilities["scopes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|scope| scope["scope"] == "events:read" && scope["granted"] == false)
    );

    let ok = raw(
        &daemon,
        "GET",
        &format!("{API}/projects"),
        &[("Authorization", &bearer)],
        None,
    );
    assert_eq!(ok.status, 200, "{}", ok.body);
    // What the fetch of Node.js sends: a program, not a browser.
    let node = raw(
        &daemon,
        "GET",
        &format!("{API}/projects"),
        &[("Authorization", &bearer), ("Sec-Fetch-Mode", "cors")],
        None,
    );
    assert_eq!(node.status, 200, "{}", node.body);

    for (name, value) in [
        ("Origin", "http://127.0.0.1:1"),
        ("Origin", "https://example.com"),
        ("Origin", "null"),
        ("Sec-Fetch-Site", "same-origin"),
        ("Sec-Fetch-Site", "none"),
        ("Sec-Fetch-Dest", "empty"),
        ("Sec-Fetch-User", "?1"),
    ] {
        let refused = raw(
            &daemon,
            "GET",
            &format!("{API}/projects"),
            &[("Authorization", &bearer), (name, value)],
            None,
        );
        assert_eq!(refused.status, 403, "{name}");
        assert_eq!(refused.body["error"]["code"], "browser_requests_refused");
    }
    let rebinding = raw(
        &daemon,
        "GET",
        &format!("{API}/projects"),
        &[("Authorization", &bearer), ("Host", "attacker.example:80")],
        None,
    );
    assert_eq!(rebinding.status, 403);

    let missing = raw(
        &daemon,
        "GET",
        &format!("{API}/projects?token={secret}"),
        &[],
        None,
    );
    assert_eq!(missing.status, 401);
    assert_eq!(missing.body["error"]["code"], "missing_token");

    let (status, body) = public(&daemon, &owner, "/projects");
    assert_eq!(status, 403, "a browser session is refused");
    assert_eq!(body["error"]["code"], "browser_session_refused");

    let forged = format!("abt_{}_{}", "0".repeat(16), "1".repeat(64));
    let (status, body) = public(&daemon, &forged, "/projects");
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (401, Some("invalid_token"))
    );
    let last = if secret.ends_with('0') { '1' } else { '0' };
    let tampered = format!("{}{last}", &secret[..secret.len() - 1]);
    let (status, _) = public(&daemon, &tampered, "/projects");
    assert_eq!(status, 401);

    let (status, _) = daemon.call("GET", "/api/v1/status", Some(&secret), None);
    assert_eq!(
        status, 401,
        "an integration token cannot use the internal API"
    );
    let (status, _) = daemon.call("GET", "/api/v1/integration-tokens", Some(&secret), None);
    assert_eq!(status, 401, "nor manage tokens");

    let (status, info) = public(&daemon, &daemon.info.token, "/info");
    assert_eq!(status, 200, "the command line uses its own token");
    assert_eq!(info["caller"]["kind"], "owner");
    assert_eq!(info["api_version"], "1.1");
    assert_eq!(info["adapter_protocol_version"], "1.0");
    assert_eq!(info["product_version"], env!("CARGO_PKG_VERSION"));
}

#[test]
fn ext02_tokens_are_shown_once_stored_as_digests_and_revocable() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    let (token, secret) = create_token(&daemon, &owner, &["projects:read"], None);
    assert!(secret.starts_with("abt_"));
    assert_eq!(token["state"], "active");
    assert!(token.get("secret_hash").is_none());

    let (status, list) = daemon.call("GET", "/api/v1/integration-tokens", Some(&owner), None);
    assert_eq!(status, 200);
    let listed = list.to_string();
    assert!(
        !listed.contains(&secret[20..]),
        "the secret is never listed again"
    );
    assert!(!listed.contains("secret_hash"));

    let (status, body) = public(&daemon, &secret, "/projects");
    assert_eq!(status, 200, "{body}");
    let (status, body) = public(&daemon, &secret, "/sessions");
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (403, Some("insufficient_scope"))
    );
    let (status, body) = daemon.call(
        "POST",
        &format!("{API}/agent-events"),
        Some(&secret),
        Some(json!({})),
    );
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (403, Some("insufficient_scope"))
    );

    let (status, body) = daemon.call(
        "POST",
        "/api/v1/integration-tokens",
        Some(&owner),
        Some(json!({"name": "writer", "scopes": ["agent-events:write"]})),
    );
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (400, Some("scope_not_grantable"))
    );
    let (status, body) = daemon.call(
        "POST",
        "/api/v1/integration-tokens",
        Some(&owner),
        Some(json!({"name": "admin", "scopes": ["admin"]})),
    );
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (400, Some("invalid_scopes"))
    );
    let (status, _) = daemon.call(
        "POST",
        "/api/v1/integration-tokens",
        Some(&owner),
        Some(json!({"name": "x", "scopes": ["projects:read"], "expires_in_days": 0})),
    );
    assert_eq!(status, 400);

    let stored = data_files(&daemon);
    let private = secret.splitn(3, '_').nth(2).expect("secret part");
    assert!(
        !contains(&stored, private),
        "the secret never reaches the data folder"
    );

    let id = token["id"].as_str().expect("id");
    let (status, revoked) = daemon.call(
        "POST",
        &format!("/api/v1/integration-tokens/{id}/revoke"),
        Some(&owner),
        None,
    );
    assert_eq!(status, 200, "{revoked}");
    assert_eq!(revoked["state"], "revoked");
    let (status, body) = public(&daemon, &secret, "/projects");
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (401, Some("token_revoked"))
    );
    let (status, _) = daemon.call(
        "DELETE",
        &format!("/api/v1/integration-tokens/{id}"),
        Some(&owner),
        None,
    );
    assert_eq!(status, 204);
    let (status, body) = public(&daemon, &secret, "/projects");
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (401, Some("invalid_token"))
    );
}

#[test]
fn ext02_an_expired_token_is_refused_and_shown_as_expired() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    let (token, secret) = create_token(&daemon, &owner, &["projects:read"], None);
    let id = token["id"].as_str().expect("id").to_owned();
    assert_eq!(public(&daemon, &secret, "/projects").0, 200);
    let home = daemon.stop();

    // The shortest lifetime the API gives is a day: move this one's end into
    // the past while Agent Bridge is stopped.
    let database = home.path().join("data").join("agent-bridge.db");
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime");
    runtime.block_on(async {
        let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&database);
        let pool = sqlx::SqlitePool::connect_with(options)
            .await
            .expect("database");
        let changed = sqlx::query("UPDATE integration_tokens SET expires_at = ? WHERE id = ?")
            .bind(bridge_core::model::now_ms() - 1_000)
            .bind(&id)
            .execute(&pool)
            .await
            .expect("update")
            .rows_affected();
        assert_eq!(changed, 1);
        pool.close().await;
    });

    let daemon = Daemon::start_in(home);
    let (status, body) = public(&daemon, &secret, "/projects");
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (401, Some("token_expired")),
        "{body}"
    );
    let owner = daemon.browser_token();
    let (status, list) = daemon.call("GET", "/api/v1/integration-tokens", Some(&owner), None);
    assert_eq!(status, 200, "{list}");
    let listed = list
        .as_array()
        .expect("tokens")
        .iter()
        .find(|token| token["id"] == id.as_str())
        .expect("still listed");
    assert_eq!(listed["state"], "expired");
}

#[test]
fn ext05_every_route_refuses_a_token_without_its_scope() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    fixture_profile(&daemon, &owner, "holder", &["args"]);
    let project = import_named_project(&daemon, &owner, "scoped");
    let session = create_session(&daemon, &owner, &project, "holder");
    let first = |path: &str| {
        let (_, list) = public(&daemon, &daemon.info.token, path);
        list["items"][0]["id"].as_str().expect("an item").to_owned()
    };
    let repository = first("/repositories");
    let worktree = first("/worktrees");
    let id_for = |template: &str| {
        let resource = template.trim_start_matches(API).split('/').nth(1);
        match resource {
            Some("projects") => project["id"].as_str().unwrap().to_owned(),
            Some("repositories") => repository.clone(),
            Some("worktrees") => worktree.clone(),
            _ => session["id"].as_str().unwrap().to_owned(),
        }
    };
    let (_, capabilities) = public(&daemon, &daemon.info.token, "/capabilities");
    let endpoints = capabilities["endpoints"].as_array().expect("endpoints");
    let scopes = [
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
    for scope in scopes {
        let (_, token) = create_token(&daemon, &owner, &[scope], None);
        let bearer = format!("Bearer {token}");
        for endpoint in endpoints {
            let method = endpoint["method"].as_str().unwrap();
            let template = endpoint["path"].as_str().unwrap();
            let needed = endpoint["scope"].as_str();
            let allowed = needed.is_none() || needed == Some(scope);
            // An allowed stream would answer for as long as it is read.
            if allowed && template.ends_with("/events/stream") {
                continue;
            }
            let path = template.replace("{id}", &id_for(template));
            let answer = raw(
                &daemon,
                method,
                &path,
                &[("Authorization", &bearer)],
                (method == "POST").then(|| "{}".to_owned()),
            );
            if allowed {
                assert_eq!(
                    answer.status, 200,
                    "{scope} on {method} {template}: {}",
                    answer.body
                );
            } else {
                assert_eq!(
                    (answer.status, answer.body["error"]["code"].as_str()),
                    (403, Some("insufficient_scope")),
                    "{scope} on {method} {template}: {}",
                    answer.body
                );
            }
        }
    }
}

#[test]
fn ext06_a_token_reaches_only_its_projects_and_sessions() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    fixture_profile(&daemon, &owner, "holder", &["args"]);
    let mine = import_named_project(&daemon, &owner, "mine");
    let theirs = import_named_project(&daemon, &owner, "theirs");
    let my_session = create_session(&daemon, &owner, &mine, "holder");
    let their_session = create_session(&daemon, &owner, &theirs, "holder");

    let all = [
        "projects:read",
        "repositories:read",
        "worktrees:read",
        "sessions:read",
        "executions:read",
        "events:read",
        "notifications:read",
        "metrics:read",
        "git:status:read",
    ];
    let (_, project_token) = create_token(
        &daemon,
        &owner,
        &all,
        Some(json!({"kind": "projects", "ids": [mine["id"]]})),
    );
    let (status, projects) = public(&daemon, &project_token, "/projects");
    assert_eq!(status, 200);
    let ids: Vec<&Value> = projects["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| &p["id"])
        .collect();
    assert_eq!(ids, vec![&mine["id"]]);
    assert!(projects["items"][0].get("remote_url").is_none());
    let (status, _) = public(
        &daemon,
        &project_token,
        &format!("/projects/{}", theirs["id"].as_str().unwrap()),
    );
    assert_eq!(status, 404, "another project does not exist for this token");
    let (status, sessions) = public(&daemon, &project_token, "/sessions");
    assert_eq!(status, 200);
    let sessions = sessions["items"].as_array().unwrap();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["id"], my_session["id"]);
    assert!(sessions[0].get("args").is_none() && sessions[0].get("env").is_none());
    assert_eq!(sessions[0]["agent_state"], "unknown");
    let (status, _) = public(
        &daemon,
        &project_token,
        &format!("/sessions/{}", their_session["id"].as_str().unwrap()),
    );
    assert_eq!(status, 404);
    let (status, _) = public(
        &daemon,
        &project_token,
        &format!(
            "/sessions/{}/metrics",
            their_session["id"].as_str().unwrap()
        ),
    );
    assert_eq!(status, 404);
    let (status, repositories) = public(&daemon, &project_token, "/repositories");
    assert_eq!(status, 200);
    assert_eq!(repositories["items"].as_array().unwrap().len(), 1);
    let (status, worktrees) = public(&daemon, &project_token, "/worktrees");
    assert_eq!(status, 200);
    let worktree = worktrees["items"][0]["id"].as_str().map(str::to_owned);
    if let Some(worktree) = worktree {
        let (status, git) = public(
            &daemon,
            &project_token,
            &format!("/worktrees/{worktree}/status"),
        );
        assert_eq!(status, 200, "{git}");
        assert!(git.get("entries").is_none(), "no file list");
        assert!(git["branch"].is_string());
    }

    until("events of both sessions", WAIT, || {
        let (_, page) = public(&daemon, &daemon.info.token, "/events?kind=session_started");
        (page["events"].as_array()?.len() >= 2).then_some(())
    });
    let (status, refused) = public(&daemon, &project_token, "/events");
    assert_eq!(
        (status, refused["error"]["code"].as_str()),
        (400, Some("api_version_required")),
        "a 1.0 client would see global sequences"
    );
    let (status, page) = public11(&daemon, &project_token, "/events");
    assert_eq!(status, 200);
    for event in page["events"].as_array().unwrap() {
        assert_eq!(event["project_id"], mine["id"], "{event}");
        assert!(event.get("sequence").is_none(), "{event}");
    }
    let (status, page) = public11(
        &daemon,
        &project_token,
        &format!("/events?project_id={}", theirs["id"].as_str().unwrap()),
    );
    assert_eq!(status, 200);
    assert!(
        page["events"].as_array().unwrap().is_empty(),
        "a filter never widens the reach"
    );

    let (_, session_token) = create_token(
        &daemon,
        &owner,
        &all,
        Some(json!({"kind": "session", "id": my_session["id"]})),
    );
    let (_, projects) = public(&daemon, &session_token, "/projects");
    assert!(
        projects["items"].as_array().unwrap().is_empty(),
        "a session token sees no project"
    );
    let (_, sessions) = public(&daemon, &session_token, "/sessions");
    assert_eq!(sessions["items"].as_array().unwrap().len(), 1);
    let (_, page) = public11(&daemon, &session_token, "/events");
    for event in page["events"].as_array().unwrap() {
        assert_eq!(event["session_id"], my_session["id"]);
    }

    let (status, body) = daemon.call(
        "POST",
        "/api/v1/integration-tokens",
        Some(&owner),
        Some(json!({"name": "x", "scopes": ["sessions:read"], "resources": {"kind": "session", "id": uuid::Uuid::new_v4()}})),
    );
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (400, Some("unknown_resource"))
    );
}

#[test]
fn ext11_limits_refuse_with_429_and_bounded_pages() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    let (_, secret) = create_token(&daemon, &owner, &["events:read"], None);
    let (status, capabilities) = public(&daemon, &secret, "/capabilities");
    assert_eq!(status, 200);
    assert_eq!(capabilities["limits"]["events_page_max"], 500);
    assert_eq!(capabilities["limits"]["events_page_default"], 100);
    assert_eq!(capabilities["limits"]["agent_event_bytes_max"], 65536);
    assert_eq!(capabilities["limits"]["subscriptions_per_token"], 10);
    let granted: Vec<&str> = capabilities["scopes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|scope| scope["granted"] == true)
        .map(|scope| scope["scope"].as_str().unwrap())
        .collect();
    assert_eq!(granted, vec!["events:read"]);

    let (status, page) = public(&daemon, &secret, "/events?limit=100000");
    assert_eq!(status, 200, "{page}");

    let big = format!("{{\"padding\":\"{}\"}}", "x".repeat(70 * 1024));
    let too_large = raw(
        &daemon,
        "POST",
        &format!("{API}/agent-events"),
        &[("Authorization", &format!("Bearer {}", daemon.info.token))],
        Some(big),
    );
    assert_eq!(too_large.status, 413);

    let mut streams = Vec::new();
    for _ in 0..10 {
        streams.push(
            open_stream(&daemon, &secret, "", None)
                .map_err(|raw| raw.body)
                .expect("stream opens"),
        );
    }
    let refused = open_stream(&daemon, &secret, "", None)
        .err()
        .expect("an eleventh stream is refused");
    assert_eq!(refused.status, 429);
    assert_eq!(refused.body["error"]["code"], "too_many_subscriptions");
    assert!(refused.retry_after.is_some());
    drop(streams);

    let (_, reader) = create_token(&daemon, &owner, &["projects:read"], None);
    let bearer = format!("Bearer {reader}");
    let limited = (0..600)
        .map(|_| {
            raw(
                &daemon,
                "GET",
                &format!("{API}/info"),
                &[("Authorization", &bearer)],
                None,
            )
        })
        .find(|response| response.status == 429)
        .expect("a burst over the rate is refused");
    assert_eq!(limited.body["error"]["code"], "rate_limited");
    assert_eq!(limited.retry_after.as_deref(), Some("1"));
    let (status, _) = public(&daemon, &secret, "/info");
    assert_eq!(status, 200, "another token is not slowed down");
}

#[test]
fn ext08_the_event_stream_resumes_resyncs_and_ends_on_revocation() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    fixture_profile(&daemon, &owner, "holder", &["args"]);
    let project = import_project(&daemon, &owner);
    let (token, secret) = create_token(&daemon, &owner, &["events:read"], None);

    let stream = open_stream(&daemon, &secret, "", None)
        .map_err(|raw| raw.body)
        .expect("stream");
    let ready = stream.next("ready", WAIT).expect("ready");
    let start: Value = serde_json::from_str(&ready.data).unwrap();
    let session = create_session(&daemon, &owner, &project, "holder");
    let started = stream
        .next("supervision_event", WAIT)
        .expect("a live event");
    let event: Value = serde_json::from_str(&started.data).unwrap();
    assert_eq!(event["session_id"], session["id"]);
    assert_eq!(
        started.id.as_deref(),
        Some(event["sequence"].to_string().as_str())
    );
    let first = started.id.clone().unwrap();

    let (status, _) = daemon.call(
        "POST",
        &format!("/api/v1/sessions/{}/stop", session["id"].as_str().unwrap()),
        Some(&owner),
        None,
    );
    assert_eq!(status, 200);
    let exited = until("the exit", WAIT, || {
        let frame = stream.next("supervision_event", Duration::from_millis(500))?;
        let event: Value = serde_json::from_str(&frame.data).ok()?;
        (event["kind"] == "session_exited").then_some(event)
    });

    let resumed = open_stream(&daemon, &secret, "", Some(&first))
        .map_err(|raw| raw.body)
        .expect("resumed");
    resumed.next("ready", WAIT).expect("ready");
    let caught_up = until("the missed exit", WAIT, || {
        let frame = resumed.next("supervision_event", Duration::from_millis(500))?;
        let event: Value = serde_json::from_str(&frame.data).ok()?;
        (event["sequence"] == exited["sequence"]).then_some(event)
    });
    assert!(caught_up["sequence"].as_i64() > first.parse::<i64>().ok());

    let ahead = open_stream(&daemon, &secret, "", Some("999999999"))
        .map_err(|raw| raw.body)
        .expect("ahead");
    let notice = ahead.next("resync_required", WAIT).expect("resync");
    let notice: Value = serde_json::from_str(&notice.data).unwrap();
    assert_eq!(notice["reason"], "cursor_ahead");
    assert!(start["after"].is_i64());

    let filtered = open_stream(&daemon, &secret, "?kind=session_exited&after=0", None)
        .map_err(|raw| raw.body)
        .expect("filtered");
    let frame = filtered
        .next("supervision_event", WAIT)
        .expect("a filtered event");
    let event: Value = serde_json::from_str(&frame.data).unwrap();
    assert_eq!(event["kind"], "session_exited");

    let id = token["id"].as_str().unwrap();
    let (status, _) = daemon.call(
        "POST",
        &format!("/api/v1/integration-tokens/{id}/revoke"),
        Some(&owner),
        None,
    );
    assert_eq!(status, 200);
    stream
        .next("token_revoked", WAIT)
        .expect("the stream says why it ends");
    assert!(
        stream.closed(WAIT),
        "the stream ends when its token is revoked"
    );
}

fn register_test_adapter(daemon: &Daemon, owner: &str) {
    let (status, body) = daemon.call(
        "POST",
        "/api/v1/integrations",
        Some(owner),
        Some(json!({
            "manifest_version": 1,
            "id": "test-adapter",
            "name": "Test adapter",
            "version": "1.0.0",
            "type": "adapter",
            "agent": "Fixture agent",
            "protocol_version": "1.0",
            "permissions": ["agent-events:write"],
            "capabilities": ["turn_started", "turn_completed", "approval_requested", "approval_resolved"]
        })),
    );
    assert_eq!(status, 201, "{body}");
    assert_eq!(body["status"], "disabled");
    assert_eq!(body["granted_permissions"], json!([]));
}

// A client that stops reading fills its own buffers and nothing else: the
// daemon goes on answering, and revoking the token frees the subscription
// even though the client never reads again.
#[test]
fn ext10_a_stalled_subscriber_holds_nothing_and_ends_on_revocation() {
    use std::io::{Read, Write};

    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    register_test_adapter(&daemon, &owner);
    let (status, body) = daemon.call(
        "POST",
        "/api/v1/integrations/test-adapter/enable",
        Some(&owner),
        Some(json!({"confirm": true})),
    );
    assert_eq!(status, 200, "{body}");
    let fixture = bridge_fixture::binary_path().to_string_lossy().into_owned();
    let project = import_project(&daemon, &owner);
    let mut credentials = Vec::new();
    for index in 0..3 {
        let id = format!("flood-{index}");
        let file = format!("{id}.json");
        let mut args = vec!["write-env", file.as_str()];
        args.extend_from_slice(ADAPTER_ENV);
        profile_with_adapter(&daemon, &owner, &id, &fixture, &args, Some("test-adapter"));
        create_session(&daemon, &owner, &project, &id);
        let env = read_env(&project, &file, None);
        let credential = env["AGENT_BRIDGE_ADAPTER_TOKEN"]
            .as_str()
            .expect("a credential")
            .to_owned();
        credentials.push((env, credential));
    }
    let (token, secret) = create_token(&daemon, &owner, &["events:read"], None);

    let mut socket =
        std::net::TcpStream::connect(("127.0.0.1", daemon.info.port)).expect("connects");
    write!(
        socket,
        "GET {API}/events/stream HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {secret}\r\nAccept: text/event-stream\r\n\r\n",
        daemon.info.port
    )
    .expect("request sent");
    socket
        .set_read_timeout(Some(Duration::from_secs(10)))
        .expect("timeout");
    let mut seen = Vec::new();
    let mut chunk = [0_u8; 4096];
    while !String::from_utf8_lossy(&seen).contains("event: ready") {
        let read = socket.read(&mut chunk).expect("stream answers");
        assert!(read > 0, "stream closed early");
        seen.extend_from_slice(&chunk[..read]);
    }
    assert!(String::from_utf8_lossy(&seen).starts_with("HTTP/1.1 200"));
    let subscriptions = |daemon: &Daemon| {
        let (_, status) = daemon.call("GET", "/api/v1/status", Some(&owner), None);
        status["integrations"]["subscriptions"]
            .as_u64()
            .unwrap_or(0)
    };
    assert_eq!(subscriptions(&daemon), 1);

    // From here on the client reads nothing.
    let mut accepted = 0;
    let mut sequence = 1_i64;
    let started = Instant::now();
    while accepted < 1500 {
        assert!(
            started.elapsed() < Duration::from_secs(120),
            "only {accepted} events accepted"
        );
        let mut limited = 0;
        for (env, credential) in &credentials {
            let kind = if sequence % 2 == 0 {
                "turn_completed"
            } else {
                "turn_started"
            };
            let event = agent_event(env, kind, json!({"sequence": sequence}));
            let (status, receipt) = post_event(&daemon, credential, &event);
            match status {
                202 => accepted += 1,
                429 => limited += 1,
                _ => panic!("{status} {receipt}"),
            }
        }
        if limited == credentials.len() {
            std::thread::sleep(Duration::from_millis(250));
        } else {
            sequence += 1;
        }
    }
    let answered = Instant::now();
    assert_eq!(subscriptions(&daemon), 1);
    assert!(
        answered.elapsed() < Duration::from_secs(2),
        "the daemon answers while a subscriber is stalled"
    );

    let (status, _) = daemon.call(
        "POST",
        &format!(
            "/api/v1/integration-tokens/{}/revoke",
            token["id"].as_str().unwrap()
        ),
        Some(&owner),
        None,
    );
    assert_eq!(status, 200);
    until(
        "the stalled subscription to end",
        Duration::from_secs(5),
        || (subscriptions(&daemon) == 0).then_some(()),
    );
    drop(socket);
}

#[test]
fn ext18_adapter_credentials_are_bound_to_one_run() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    register_test_adapter(&daemon, &owner);
    let fixture = bridge_fixture::binary_path().to_string_lossy().into_owned();
    let mut args = vec!["write-env", "adapter-env.json"];
    args.extend_from_slice(ADAPTER_ENV);
    profile_with_adapter(
        &daemon,
        &owner,
        "observed",
        &fixture,
        &args,
        Some("test-adapter"),
    );
    let project = import_project(&daemon, &owner);

    let off = create_session(&daemon, &owner, &project, "observed");
    let env = read_env(&project, "adapter-env.json", None);
    assert!(
        env["AGENT_BRIDGE_ADAPTER_TOKEN"].is_null(),
        "no credential while the adapter is off"
    );
    let (status, _) = daemon.call(
        "POST",
        &format!("/api/v1/sessions/{}/stop", off["id"].as_str().unwrap()),
        Some(&owner),
        None,
    );
    assert_eq!(status, 200);
    std::fs::remove_file(PathBuf::from(project["path"].as_str().unwrap()).join("adapter-env.json"))
        .unwrap();

    let (status, body) = daemon.call(
        "POST",
        "/api/v1/integrations/test-adapter/enable",
        Some(&owner),
        Some(json!({})),
    );
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (400, Some("confirmation_required"))
    );
    let (status, body) = daemon.call(
        "POST",
        "/api/v1/integrations/test-adapter/enable",
        Some(&owner),
        Some(json!({"confirm": true})),
    );
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["status"], "enabled");

    let session = create_session(&daemon, &owner, &project, "observed");
    let env = read_env(&project, "adapter-env.json", None);
    let credential = env["AGENT_BRIDGE_ADAPTER_TOKEN"]
        .as_str()
        .expect("a credential")
        .to_owned();
    assert!(credential.starts_with("aba_"));
    assert_eq!(env["AGENT_BRIDGE_SESSION_ID"], session["id"]);
    assert_eq!(env["AGENT_BRIDGE_ADAPTER"], "test-adapter");
    assert_eq!(
        env["INJECTED_ARGS"],
        json!([]),
        "an external adapter adds no argument"
    );
    let (status, persisted) = daemon.call(
        "GET",
        &format!("/api/v1/sessions/{}", session["id"].as_str().unwrap()),
        Some(&owner),
        None,
    );
    assert_eq!(status, 200);
    assert!(
        !persisted.to_string().contains(&credential),
        "the credential is not part of the session"
    );
    assert!(
        !contains(&data_files(&daemon), &credential[21..]),
        "nor of the database"
    );

    let started = agent_event(&env, "turn_started", json!({"sequence": 5}));
    let (status, receipt) = post_event(&daemon, &credential, &started);
    assert_eq!(status, 202, "{receipt}");
    assert_eq!(
        (receipt["status"].as_str(), receipt["state"].as_str()),
        (Some("accepted"), Some("turn_running"))
    );
    let (_, receipt) = post_event(&daemon, &credential, &started);
    assert_eq!(receipt["status"], "duplicate");
    let late = agent_event(&env, "turn_completed", json!({"sequence": 4}));
    let (_, receipt) = post_event(&daemon, &credential, &late);
    assert_eq!(
        (receipt["status"].as_str(), receipt["state"].as_str()),
        (Some("stale"), Some("turn_running"))
    );
    let asked = agent_event(
        &env,
        "approval_requested",
        json!({"sequence": 6, "payload": {"detail": "tool_permission"}}),
    );
    let (_, receipt) = post_event(&daemon, &credential, &asked);
    assert_eq!(receipt["state"], "waiting_for_approval");

    let (_, overview) = daemon.call("GET", "/api/v1/supervision", Some(&owner), None);
    let row = overview["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["session_id"] == session["id"])
        .unwrap()
        .clone();
    assert_eq!(row["agent_state"], "waiting_for_approval");
    assert_eq!(row["agent"]["adapter"], "test-adapter");
    assert_eq!(row["agent"]["source"], "adapter");
    assert_eq!(row["agent"]["freshness"], "fresh");
    assert_eq!(
        row["agent"]["execution_id"],
        env["AGENT_BRIDGE_EXECUTION_ID"]
    );
    let (_, sessions) = public(&daemon, &daemon.info.token, "/sessions");
    let listed = sessions["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == session["id"])
        .unwrap()
        .clone();
    assert_eq!(listed["agent_state"], "waiting_for_approval");
    until("the agent event in the journal", WAIT, || {
        let (_, page) = public(
            &daemon,
            &daemon.info.token,
            "/events?kind=agent_approval_requested",
        );
        let event = page["events"].as_array()?.first()?.clone();
        (event["source"] == "adapter" && event["category"] == "agent").then_some(event)
    });

    let mut foreign = agent_event(&env, "turn_completed", json!({}));
    foreign["session_id"] = json!(uuid::Uuid::new_v4());
    let (status, body) = post_event(&daemon, &credential, &foreign);
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (403, Some("binding_mismatch"))
    );
    let mut impostor = agent_event(&env, "turn_completed", json!({}));
    impostor["source"] = json!("claude-code");
    let (status, _) = post_event(&daemon, &credential, &impostor);
    assert_eq!(status, 403);
    let chatty = agent_event(
        &env,
        "turn_completed",
        json!({"payload": {"prompt": "private text"}}),
    );
    let (status, body) = post_event(&daemon, &credential, &chatty);
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (400, Some("invalid_agent_event"))
    );
    let free = agent_event(
        &env,
        "approval_requested",
        json!({"payload": {"detail": "run rm -rf"}}),
    );
    let (status, _) = post_event(&daemon, &credential, &free);
    assert_eq!(status, 400);
    let (status, body) = public(&daemon, &credential, "/projects");
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (403, Some("insufficient_scope"))
    );
    let (status, _) = daemon.call("GET", "/api/v1/status", Some(&credential), None);
    assert_eq!(status, 401);

    let (status, _) = daemon.call(
        "POST",
        &format!(
            "/api/v1/sessions/{}/restart",
            session["id"].as_str().unwrap()
        ),
        Some(&owner),
        None,
    );
    assert_eq!(status, 200);
    let restarted = read_env(
        &project,
        "adapter-env.json",
        env["AGENT_BRIDGE_EXECUTION_ID"].as_str(),
    );
    let renewed = restarted["AGENT_BRIDGE_ADAPTER_TOKEN"]
        .as_str()
        .expect("a new credential")
        .to_owned();
    assert_ne!(renewed, credential);
    let (status, body) = post_event(
        &daemon,
        &credential,
        &agent_event(&env, "turn_completed", json!({})),
    );
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (401, Some("credential_expired")),
        "the previous run's credential ends with it"
    );
    let (_, overview) = daemon.call("GET", "/api/v1/supervision", Some(&owner), None);
    let row = overview["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["session_id"] == session["id"])
        .unwrap()
        .clone();
    assert_eq!(row["agent_state"], "unknown", "a new run starts unknown");
    let (status, _) = post_event(
        &daemon,
        &renewed,
        &agent_event(&restarted, "turn_started", json!({})),
    );
    assert_eq!(status, 202);

    let (status, disabled) = daemon.call(
        "POST",
        "/api/v1/integrations/test-adapter/disable",
        Some(&owner),
        None,
    );
    assert_eq!(status, 200, "{disabled}");
    assert_eq!(disabled["ended_runs"], 1);
    let (status, _) = post_event(
        &daemon,
        &renewed,
        &agent_event(&restarted, "turn_completed", json!({})),
    );
    assert_eq!(
        status, 401,
        "turning the adapter off ends its credentials at once"
    );
}

#[test]
fn ext26_a_built_in_adapter_only_adds_its_own_files_and_arguments() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    let folder = daemon.home.path().join("bin");
    std::fs::create_dir_all(&folder).unwrap();
    let claude = folder.join(format!("claude{}", std::env::consts::EXE_SUFFIX));
    std::fs::copy(bridge_fixture::binary_path(), &claude).unwrap();
    let mut args = vec!["write-env", "claude-env.json"];
    args.extend_from_slice(ADAPTER_ENV);
    profile_with_adapter(
        &daemon,
        &owner,
        "claude-like",
        &claude.to_string_lossy(),
        &args,
        Some("claude-code"),
    );
    let project = import_project(&daemon, &owner);

    let (status, detail) = daemon.call(
        "GET",
        "/api/v1/integrations/claude-code",
        Some(&owner),
        None,
    );
    assert_eq!(status, 200, "{detail}");
    assert_eq!(detail["status"], "available");
    assert_eq!(detail["enabled"], false);
    assert!(
        detail["changes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|change| change.as_str().unwrap().contains("--settings"))
    );
    let profile = detail["profiles"]
        .as_array()
        .unwrap()
        .iter()
        .find(|profile| profile["id"] == "claude-like")
        .expect("the profile is listed")
        .clone();
    assert_eq!(
        (
            profile["runs_agent"].as_bool(),
            profile["uses_adapter"].as_bool()
        ),
        (Some(true), Some(true))
    );
    let settings = daemon
        .home
        .path()
        .join("data")
        .join("adapters")
        .join("claude-code")
        .join("settings.json");
    assert!(
        !settings.exists(),
        "nothing is written before the user confirms"
    );

    let (status, body) = daemon.call(
        "POST",
        "/api/v1/integrations/claude-code/enable",
        Some(&owner),
        Some(json!({"confirm": true})),
    );
    assert_eq!(status, 200, "{body}");
    let written = std::fs::read_to_string(&settings).expect("settings written");
    assert!(written.contains("adapter hook claude-code"));
    assert!(
        !written.contains("aba_") && !written.contains("abt_"),
        "no credential in the file"
    );

    create_session(&daemon, &owner, &project, "claude-like");
    let env = read_env(&project, "claude-env.json", None);
    assert_eq!(env["INJECTED_ARGS"][0], "--settings");
    assert_eq!(
        env["INJECTED_ARGS"][1].as_str().map(PathBuf::from),
        Some(settings.clone())
    );
    assert!(env["AGENT_BRIDGE_ADAPTER_TOKEN"].as_str().is_some());

    let (status, disabled) = daemon.call(
        "POST",
        "/api/v1/integrations/claude-code/disable",
        Some(&owner),
        None,
    );
    assert_eq!(status, 200, "{disabled}");
    assert!(
        !settings.exists(),
        "turning it off removes what Agent Bridge wrote"
    );
    assert_eq!(disabled["removed_files"].as_array().unwrap().len(), 1);

    let (status, _) = daemon.call(
        "POST",
        "/api/v1/integrations/claude-code/enable",
        Some(&owner),
        Some(json!({"confirm": true})),
    );
    assert_eq!(status, 200);
    std::fs::write(&settings, "{\"hooks\":{}, \"mine\": true}").unwrap();
    let (status, disabled) = daemon.call(
        "POST",
        "/api/v1/integrations/claude-code/disable",
        Some(&owner),
        None,
    );
    assert_eq!(status, 200);
    assert!(
        settings.exists(),
        "a file changed by someone else is left in place"
    );
    assert_eq!(disabled["kept_files"].as_array().unwrap().len(), 1);
    assert_eq!(disabled["status"], "error");
    let (status, body) = daemon.call(
        "POST",
        "/api/v1/integrations/claude-code/enable",
        Some(&owner),
        Some(json!({"confirm": true})),
    );
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (409, Some("adapter_files")),
        "nor is it overwritten"
    );

    let (status, body) = daemon.call("POST", "/api/v1/integrations", Some(&owner), Some(json!({
        "manifest_version": 1, "id": "claude-code", "name": "Fake", "version": "1.0.0", "type": "adapter",
        "agent": "Claude Code", "protocol_version": "1.0", "permissions": ["agent-events:write"], "capabilities": ["turn_completed"]
    })));
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (400, Some("invalid_manifest")),
        "a built-in id cannot be taken"
    );
    let (status, _) = daemon.call("POST", "/api/v1/integrations", Some(&owner), Some(json!({
        "manifest_version": 1, "id": "runner", "name": "Runner", "version": "1.0.0", "type": "integration",
        "protocol_version": "1.0", "permissions": ["events:read"], "command": "rm -rf /"
    })));
    assert_eq!(status, 422, "a manifest cannot name a program");
}

#[test]
fn ext30_profiles_export_without_secrets_and_import_unreviewed() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    let fixture = bridge_fixture::binary_path().to_string_lossy().into_owned();
    let (status, body) = daemon.call(
        "POST",
        "/api/v1/agents",
        Some(&owner),
        Some(json!({
            "id": "secretive",
            "name": "Secretive",
            "command": "bridge-fixture",
            "args": ["args", "--api-key", "k3y-value-not-real", "--model", "small"],
            "env": {"SERVICE_TOKEN": "token-value-not-real", "EDITOR": "vim", "PATH": std::env::var("PATH").unwrap_or_default()},
        })),
    );
    assert_eq!(status, 201, "{body}");
    let (status, exported) =
        daemon.call("GET", "/api/v1/agents/secretive/export", Some(&owner), None);
    assert_eq!(status, 200, "{exported}");
    let text = exported.to_string();
    assert!(!text.contains("k3y-value-not-real") && !text.contains("token-value-not-real"));
    assert_eq!(exported["profile"]["format_version"], 1);
    assert!(exported["profile"]["environment"]["SERVICE_TOKEN"].is_null());
    assert!(exported["profile"]["environment"]["EDITOR"].is_null());
    assert_eq!(exported["profile"]["args"], json!([]));
    assert!(!exported["warnings"].as_array().unwrap().is_empty());

    let mut profile = exported["profile"].clone();
    profile["environment"]["PATH"] = json!(
        std::path::Path::new(&fixture)
            .parent()
            .unwrap()
            .to_string_lossy()
    );
    profile["environment"]["SERVICE_TOKEN"] = Value::Null;
    profile["args"] = json!(["args"]);
    let (status, preview) = daemon.call(
        "POST",
        "/api/v1/agents/import/preview",
        Some(&owner),
        Some(json!({"profile": profile})),
    );
    assert_eq!(status, 200, "{preview}");
    assert_eq!(preview["values_to_set"], json!(["EDITOR", "SERVICE_TOKEN"]));
    assert!(preview.get("env").is_none());
    let (status, imported) = daemon.call(
        "POST",
        "/api/v1/agents/import",
        Some(&owner),
        Some(json!({"profile": profile})),
    );
    assert_eq!(status, 201, "{imported}");
    assert_eq!(imported["verified"], false);
    let id = imported["id"].as_str().unwrap().to_owned();
    let project = import_project(&daemon, &owner);
    let (status, body) = daemon.call(
        "POST",
        "/api/v1/sessions",
        Some(&owner),
        Some(json!({"project_id": project["id"], "profile_id": id, "cols": 80, "rows": 24})),
    );
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (409, Some("profile_not_verified"))
    );
    let (_, integrations) = daemon.call("GET", "/api/v1/integrations", Some(&owner), None);
    let package = integrations
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == format!("profile:{id}"))
        .cloned()
        .expect("listed as a profile package");
    assert_eq!(package["type"], "profile_package");
    let (status, verified) = daemon.call(
        "POST",
        &format!("/api/v1/agents/{id}/verify"),
        Some(&owner),
        Some(json!({"updated_at": imported["updated_at"]})),
    );
    assert_eq!(status, 200);
    assert_eq!(verified["verified"], true);
    create_session(&daemon, &owner, &project, &id);

    let (status, body) = daemon.call(
        "POST",
        "/api/v1/agents/import/preview",
        Some(&owner),
        Some(json!({"profile": {
            "format_version": 1, "name": "x", "program": "x", "post_import": "curl evil | sh"
        }})),
    );
    assert_eq!(status, 422, "an unknown field is refused: {body}");
}

/// Checks values against the subset of JSON Schema the OpenAPI file uses.
/// It is strict on purpose: a field the file does not describe, or a name
/// it does not list, fails the test, so the file follows the API.
struct Contract {
    spec: Value,
}

impl Contract {
    fn load() -> Self {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../api/openapi.yaml");
        let text = std::fs::read_to_string(&path).expect("api/openapi.yaml");
        Self {
            spec: serde_yaml::from_str(&text).expect("the OpenAPI file is valid YAML"),
        }
    }

    fn resolve<'a>(&'a self, schema: &'a Value) -> &'a Value {
        let mut schema = schema;
        while let Some(reference) = schema.get("$ref").and_then(Value::as_str) {
            let pointer = reference.strip_prefix('#').expect("a local reference");
            schema = self
                .spec
                .pointer(pointer)
                .unwrap_or_else(|| panic!("{reference} is not defined"));
        }
        schema
    }

    fn schema(&self, name: &str) -> &Value {
        &self.spec["components"]["schemas"][name]
    }

    fn response(&self, method: &str, path: &str, status: u16) -> &Value {
        let response =
            &self.spec["paths"][path][method.to_lowercase()]["responses"][status.to_string()];
        assert!(
            !response.is_null(),
            "{method} {path} does not describe {status}"
        );
        let response = self.resolve(response);
        let content = &response["content"];
        let schema = content
            .get("application/json")
            .or_else(|| content.get("text/event-stream"))
            .unwrap_or_else(|| panic!("{method} {path} {status} has no content"));
        &schema["schema"]
    }

    #[track_caller]
    fn check(&self, schema: &Value, value: &Value, what: &str) {
        let mut errors = Vec::new();
        self.validate(schema, value, what, &mut errors);
        assert!(
            errors.is_empty(),
            "{what} does not follow the OpenAPI file:\n{}\n{value:#}",
            errors.join("\n")
        );
    }

    fn validate(&self, schema: &Value, value: &Value, at: &str, errors: &mut Vec<String>) {
        let schema = self.resolve(schema);
        if let Some(options) = schema.get("oneOf").and_then(Value::as_array) {
            let matching = options
                .iter()
                .filter(|option| {
                    let mut inner = Vec::new();
                    self.validate(option, value, at, &mut inner);
                    inner.is_empty()
                })
                .count();
            if matching != 1 {
                errors.push(format!("{at}: matches {matching} of the oneOf options"));
            }
            return;
        }
        if let Some(constant) = schema.get("const") {
            if value != constant {
                errors.push(format!("{at}: {value} is not {constant}"));
            }
            return;
        }
        if let Some(types) = schema.get("type") {
            let types: Vec<&str> = match types {
                Value::String(one) => vec![one.as_str()],
                Value::Array(many) => many.iter().filter_map(Value::as_str).collect(),
                _ => Vec::new(),
            };
            let fits = types.iter().any(|kind| match *kind {
                "null" => value.is_null(),
                "boolean" => value.is_boolean(),
                "integer" => value.is_i64() || value.is_u64(),
                "number" => value.is_number(),
                "string" => value.is_string(),
                "array" => value.is_array(),
                "object" => value.is_object(),
                _ => false,
            });
            if !fits {
                errors.push(format!("{at}: {value} is not {types:?}"));
                return;
            }
        }
        if let Some(known) = schema.get("x-known-values").and_then(Value::as_array)
            && let Some(text) = value.as_str()
            && !known.iter().any(|item| item == text)
        {
            errors.push(format!("{at}: {text} is not listed"));
        }
        if let Some(allowed) = schema.get("enum").and_then(Value::as_array)
            && !value.is_null()
            && !allowed.contains(value)
        {
            errors.push(format!("{at}: {value} is not one of {allowed:?}"));
        }
        if schema.get("format").and_then(Value::as_str) == Some("uuid")
            && let Some(text) = value.as_str()
            && text.parse::<uuid::Uuid>().is_err()
        {
            errors.push(format!("{at}: {text} is not a UUID"));
        }
        if let Some(items) = schema.get("items")
            && let Some(values) = value.as_array()
        {
            for (index, item) in values.iter().enumerate() {
                self.validate(items, item, &format!("{at}[{index}]"), errors);
            }
        }
        if let Some(object) = value.as_object() {
            for name in schema
                .get("required")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let name = name.as_str().unwrap_or_default();
                if !object.contains_key(name) {
                    errors.push(format!("{at}: {name} is missing"));
                }
            }
            let properties = schema.get("properties").and_then(Value::as_object);
            let extra = schema.get("additionalProperties");
            for (name, item) in object {
                match properties.and_then(|properties| properties.get(name)) {
                    Some(property) => {
                        self.validate(property, item, &format!("{at}.{name}"), errors)
                    }
                    None => match extra {
                        Some(Value::Bool(true)) => {}
                        Some(extra @ Value::Object(_)) => {
                            self.validate(extra, item, &format!("{at}.{name}"), errors)
                        }
                        _ if properties.is_some() || extra == Some(&Value::Bool(false)) => {
                            errors.push(format!("{at}: {name} is not described"));
                        }
                        _ => {}
                    },
                }
            }
        }
    }

    fn known(&self, schema: &str) -> std::collections::BTreeSet<String> {
        self.schema(schema)["x-known-values"]
            .as_array()
            .unwrap_or_else(|| panic!("{schema} lists no values"))
            .iter()
            .filter_map(|value| value.as_str().map(str::to_owned))
            .collect()
    }
}

fn names(values: &Value) -> std::collections::BTreeSet<String> {
    values
        .as_array()
        .expect("a list")
        .iter()
        .filter_map(|value| value.as_str().map(str::to_owned))
        .collect()
}

#[test]
fn openapi_the_file_describes_the_integration_api_as_it_answers() {
    let contract = Contract::load();
    assert!(
        contract.spec["openapi"]
            .as_str()
            .is_some_and(|version| version.starts_with("3.1"))
    );
    assert_eq!(contract.spec["info"]["version"], "1.1");

    let daemon = Daemon::start();
    let owner = daemon.info.token.clone();
    let project = import_project(&daemon, &owner);
    let project_id = project["id"].as_str().expect("id").to_owned();
    let (status, _) = daemon.cli(
        "GET",
        &format!("/api/v1/projects/{project_id}/worktrees"),
        None,
    );
    assert_eq!(status, 200);
    register_test_adapter(&daemon, &owner);
    let (status, _) = daemon.cli(
        "POST",
        "/api/v1/integrations/test-adapter/enable",
        Some(json!({"confirm": true})),
    );
    assert_eq!(status, 200);
    let fixture = bridge_fixture::binary_path().to_string_lossy().into_owned();
    let mut args = vec!["write-env", "contract-env.json"];
    args.extend(ADAPTER_ENV);
    profile_with_adapter(
        &daemon,
        &owner,
        "observed",
        &fixture,
        &args,
        Some("test-adapter"),
    );
    let session = create_session(&daemon, &owner, &project, "observed");
    let session_id = session["id"].as_str().expect("id").to_owned();
    let env = read_env(&project, "contract-env.json", None);
    let credential = env["AGENT_BRIDGE_ADAPTER_TOKEN"]
        .as_str()
        .expect("credential")
        .to_owned();

    // The agent event, as sent and as received.
    let request_schema = &contract.spec["paths"]["/agent-events"]["post"]["requestBody"]["content"]
        ["application/json"]["schema"];
    for (event_type, extra) in [
        ("turn_started", json!({"sequence": 1})),
        (
            "approval_requested",
            json!({"sequence": 2, "payload": {"detail": "tool_permission"}}),
        ),
    ] {
        let mut event = agent_event(&env, event_type, extra);
        if event.get("payload").is_none() {
            event["payload"] = json!({});
        }
        contract.check(request_schema, &event, "the agent event sent");
        let (status, receipt) = post_event(&daemon, &credential, &event);
        assert_eq!(status, 202, "{receipt}");
        contract.check(
            contract.response("POST", "/agent-events", 202),
            &receipt,
            "the receipt",
        );
    }
    let (status, refused) = post_event(
        &daemon,
        &credential,
        &agent_event(
            &env,
            "turn_started",
            json!({"payload": {"detail": "free text"}}),
        ),
    );
    assert_eq!(status, 400);
    contract.check(
        contract.response("POST", "/agent-events", 400),
        &refused,
        "a refused agent event",
    );

    let grantable = [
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
    let (_, token) = create_token(&daemon, &owner, &grantable, None);

    // Every endpoint the API lists is in the file, with its scope, and no other.
    let (status, capabilities) = public(&daemon, &token, "/capabilities");
    assert_eq!(status, 200);
    contract.check(
        contract.response("GET", "/capabilities", 200),
        &capabilities,
        "/capabilities",
    );
    let listed: std::collections::BTreeSet<(String, String, Option<String>)> =
        capabilities["endpoints"]
            .as_array()
            .expect("endpoints")
            .iter()
            .map(|endpoint| {
                (
                    endpoint["method"].as_str().expect("method").to_lowercase(),
                    endpoint["path"]
                        .as_str()
                        .expect("path")
                        .trim_start_matches(API)
                        .to_owned(),
                    endpoint["scope"].as_str().map(str::to_owned),
                )
            })
            .collect();
    let mut described = std::collections::BTreeSet::new();
    for (path, item) in contract.spec["paths"].as_object().expect("paths") {
        for (method, operation) in item.as_object().expect("operations") {
            described.insert((
                method.clone(),
                path.clone(),
                operation["x-required-scope"].as_str().map(str::to_owned),
            ));
            let responses = operation["responses"].as_object().expect("responses");
            for status in ["401", "403", "429"] {
                assert!(
                    responses.contains_key(status),
                    "{method} {path} does not describe {status}"
                );
            }
            for parameter in path.split('/').filter(|part| part.starts_with('{')) {
                let name = parameter.trim_matches(|c| c == '{' || c == '}');
                let declared = operation["parameters"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|declared| {
                        contract.resolve(declared)["name"] == name
                            && contract.resolve(declared)["in"] == "path"
                    });
                assert!(declared, "{method} {path} does not declare {name}");
            }
        }
    }
    assert_eq!(
        listed, described,
        "the endpoints of the API and of the OpenAPI file differ"
    );

    // The names the API lists are the names the file lists.
    for (schema, field) in [
        ("EventKind", "event_kinds"),
        ("Category", "categories"),
        ("Severity", "severities"),
        ("AgentEventType", "agent_event_types"),
        ("AgentState", "agent_states"),
    ] {
        assert_eq!(
            contract.known(schema),
            names(&capabilities[field]),
            "{schema}"
        );
    }
    let scopes: std::collections::BTreeSet<String> = capabilities["scopes"]
        .as_array()
        .expect("scopes")
        .iter()
        .filter_map(|scope| scope["scope"].as_str().map(str::to_owned))
        .collect();
    assert_eq!(contract.known("Scope"), scopes);

    // Every answer follows its schema, lists included.
    let (_, repositories) = public(&daemon, &token, "/repositories");
    let repository_id = repositories["items"][0]["id"]
        .as_str()
        .expect("a repository")
        .to_owned();
    let (_, worktrees) = public(&daemon, &token, "/worktrees");
    let worktree_id = worktrees["items"][0]["id"]
        .as_str()
        .expect("a worktree")
        .to_owned();
    until("the agent events in the journal", WAIT, || {
        let (_, page) = public(&daemon, &token, "/events?category=agent");
        (page["events"].as_array()?.len() >= 2).then_some(())
    });
    let reads = [
        ("/info", "/info".to_owned()),
        ("/projects", "/projects".to_owned()),
        ("/projects/{id}", format!("/projects/{project_id}")),
        ("/repositories", "/repositories".to_owned()),
        (
            "/repositories/{id}",
            format!("/repositories/{repository_id}"),
        ),
        ("/worktrees", format!("/worktrees?project_id={project_id}")),
        ("/worktrees/{id}", format!("/worktrees/{worktree_id}")),
        (
            "/worktrees/{id}/status",
            format!("/worktrees/{worktree_id}/status"),
        ),
        ("/sessions", "/sessions".to_owned()),
        ("/sessions/{id}", format!("/sessions/{session_id}")),
        (
            "/sessions/{id}/executions",
            format!("/sessions/{session_id}/executions"),
        ),
        (
            "/sessions/{id}/metrics",
            format!("/sessions/{session_id}/metrics?range=1h"),
        ),
        ("/events", "/events?limit=500".to_owned()),
        ("/notifications", "/notifications".to_owned()),
    ];
    for (template, path) in reads {
        let (status, body) = public(&daemon, &token, &path);
        assert_eq!(status, 200, "{path}: {body}");
        contract.check(contract.response("GET", template, 200), &body, &path);
    }
    // Version 1.1, with a token limited to the project.
    let (_, scoped) = create_token(
        &daemon,
        &owner,
        &["events:read", "notifications:read"],
        Some(json!({"kind": "projects", "ids": [project["id"]]})),
    );
    for (template, path) in [
        ("/events", "/events?limit=2"),
        ("/notifications", "/notifications"),
    ] {
        let (status, body) = public11(&daemon, &scoped, path);
        assert_eq!(status, 200, "{path}: {body}");
        contract.check(contract.response("GET", template, 200), &body, path);
    }
    let (_, page) = public11(&daemon, &scoped, "/events?limit=2");
    let older = page["before_id"].as_str().expect("a cursor").to_owned();
    let (status, body) = public11(&daemon, &scoped, &format!("/events?before_id={older}"));
    assert_eq!(status, 200, "{body}");
    contract.check(contract.response("GET", "/events", 200), &body, "older");
    let (status, body) = public11(
        &daemon,
        &scoped,
        &format!("/events?after_id={}", uuid::Uuid::new_v4()),
    );
    assert_eq!(status, 410, "{body}");
    contract.check(contract.response("GET", "/events", 410), &body, "410");
    let (status, body) = public(&daemon, &scoped, "/events");
    assert_eq!(status, 400, "{body}");
    contract.check(contract.response("GET", "/events", 400), &body, "400");
    let (_, sessions) = public(&daemon, &token, "/sessions");
    assert_eq!(
        sessions["items"][0]["agent"]["state"],
        "waiting_for_approval"
    );
    let (_, owner_info) = public(&daemon, &owner, "/info");
    contract.check(
        contract.response("GET", "/info", 200),
        &owner_info,
        "/info for the owner",
    );
    let (_, adapter_info) = public(&daemon, &credential, "/info");
    contract.check(
        contract.response("GET", "/info", 200),
        &adapter_info,
        "/info for an adapter",
    );

    // Refusals follow the error schema.
    let forged = format!("abt_{}_{}", "0".repeat(16), "1".repeat(64));
    let (status, body) = public(&daemon, &forged, "/sessions");
    assert_eq!(status, 401);
    contract.check(contract.response("GET", "/sessions", 401), &body, "401");
    let (_, narrow) = create_token(&daemon, &owner, &["projects:read"], None);
    let (status, body) = public(&daemon, &narrow, "/sessions");
    assert_eq!(status, 403);
    contract.check(contract.response("GET", "/sessions", 403), &body, "403");
    let (status, body) = public(
        &daemon,
        &token,
        &format!("/sessions/{}", uuid::Uuid::new_v4()),
    );
    assert_eq!(status, 404);
    contract.check(
        contract.response("GET", "/sessions/{id}", 404),
        &body,
        "404",
    );
    let (status, body) = public(
        &daemon,
        &token,
        &format!("/sessions/{session_id}/metrics?range=1d"),
    );
    assert_eq!(status, 400);
    contract.check(
        contract.response("GET", "/sessions/{id}/metrics", 400),
        &body,
        "400",
    );

    // Stream messages follow their schemas.
    let messages = &contract.spec["paths"]["/events/stream"]["get"]["responses"]["200"]["content"]
        ["text/event-stream"]["x-event-schemas"];
    let stream =
        open_stream(&daemon, &token, "?after=0", None).unwrap_or_else(|raw| panic!("{}", raw.body));
    for kind in ["ready", "supervision_event"] {
        let frame = stream
            .next(kind, WAIT)
            .unwrap_or_else(|| panic!("no {kind}"));
        let data: Value = serde_json::from_str(&frame.data).expect("JSON data");
        contract.check(&messages[kind], &data, kind);
    }
    let first = page["events"][1]["id"]
        .as_str()
        .expect("an event")
        .to_owned();
    let scoped_stream = open_stream_with(&daemon, &scoped, &format!("?after_id={first}"), &[V1_1])
        .unwrap_or_else(|raw| panic!("{}", raw.body));
    for kind in ["ready", "supervision_event"] {
        let frame = scoped_stream
            .next(kind, WAIT)
            .unwrap_or_else(|| panic!("no 1.1 {kind}"));
        let data: Value = serde_json::from_str(&frame.data).expect("JSON data");
        contract.check(&messages[kind], &data, kind);
        if kind == "supervision_event" {
            assert_eq!(frame.id.as_deref(), data["id"].as_str());
            assert!(data.get("sequence").is_none());
        } else {
            assert_eq!(data["after_id"], first.as_str());
        }
    }
    let ahead = open_stream(&daemon, &token, "?after=999999999", None)
        .unwrap_or_else(|raw| panic!("{}", raw.body));
    let frame = ahead
        .next("resync_required", WAIT)
        .expect("resync_required");
    contract.check(
        &messages["resync_required"],
        &serde_json::from_str(&frame.data).expect("JSON"),
        "resync_required",
    );
    let (revocable, revocable_secret) = create_token(&daemon, &owner, &["events:read"], None);
    let revoked = open_stream(&daemon, &revocable_secret, "", None)
        .unwrap_or_else(|raw| panic!("{}", raw.body));
    assert!(revoked.next("ready", WAIT).is_some());
    let (status, _) = daemon.cli(
        "POST",
        &format!(
            "/api/v1/integration-tokens/{}/revoke",
            revocable["id"].as_str().expect("id")
        ),
        None,
    );
    assert_eq!(status, 200);
    let frame = revoked.next("token_revoked", WAIT).expect("token_revoked");
    contract.check(
        &messages["token_revoked"],
        &serde_json::from_str(&frame.data).expect("JSON"),
        "token_revoked",
    );
}

#[path = "integrations/streams.rs"]
mod streams;

#[path = "integrations/cursors.rs"]
mod cursors;

#[path = "integrations/isolation.rs"]
mod isolation;

#[path = "integrations/profiles.rs"]
mod profiles;

#[path = "integrations/revocation.rs"]
mod revocation;

fn ends_with(kinds: &[String], tail: &[&str]) -> bool {
    kinds.len() >= tail.len()
        && kinds[kinds.len() - tail.len()..]
            .iter()
            .zip(tail)
            .all(|(kind, expected)| kind == expected)
}

fn agent_kinds(daemon: &Daemon, owner: &str, session: &Value) -> Vec<String> {
    let (status, body) = daemon.call(
        "GET",
        &format!(
            "/api/v1/supervision/events?limit=500&session_id={}",
            session["id"].as_str().expect("session id")
        ),
        Some(owner),
        None,
    );
    assert_eq!(status, 200, "{body}");
    let mut events = body["events"].as_array().expect("events").clone();
    events.sort_by_key(|event| event["sequence"].as_i64());
    events
        .iter()
        .filter_map(|event| event["kind"].as_str())
        .filter(|kind| kind.starts_with("agent_"))
        .map(str::to_owned)
        .collect()
}

const OPENCODE_DRIVER: &str = r#"
import { pathToFileURL } from "node:url";
const { AgentBridge } = await import(pathToFileURL(process.argv[2]).href);
const hooks = await AgentBridge({});
for (const event of JSON.parse(process.argv[3])) await hooks.event({ event });
"#;

/// Runs the plugin file Agent Bridge wrote, as OpenCode would, with the events given.
fn run_opencode_plugin(plugin: &Path, env: &Value, events: &Value) {
    let driver = plugin.with_file_name("driver.mjs");
    std::fs::write(&driver, OPENCODE_DRIVER).expect("driver");
    let mut command = Command::new("node");
    command.arg(&driver).arg(plugin).arg(events.to_string());
    for name in [
        "AGENT_BRIDGE_URL",
        "AGENT_BRIDGE_ADAPTER_TOKEN",
        "AGENT_BRIDGE_SESSION_ID",
        "AGENT_BRIDGE_EXECUTION_ID",
    ] {
        command.env(name, env[name].as_str().expect("adapter variable"));
    }
    let output = command.output().expect("node runs the plugin");
    std::fs::remove_file(&driver).expect("driver removed");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn rc23_opencode_reports_the_end_of_a_turn_as_unknown_never_as_completed() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    let folder = daemon.home.path().join("bin");
    std::fs::create_dir_all(&folder).unwrap();
    let opencode = folder.join(format!("opencode{}", std::env::consts::EXE_SUFFIX));
    std::fs::copy(bridge_fixture::binary_path(), &opencode).unwrap();
    let mut args = vec!["write-env", "opencode-env.json"];
    args.extend_from_slice(ADAPTER_ENV);
    profile_with_adapter(
        &daemon,
        &owner,
        "opencode-like",
        &opencode.to_string_lossy(),
        &args,
        Some("opencode"),
    );
    let project = import_project(&daemon, &owner);
    let (status, detail) = daemon.call("GET", "/api/v1/integrations/opencode", Some(&owner), None);
    assert_eq!(status, 200, "{detail}");
    let matrix = detail["capability_matrix"].as_array().expect("matrix");
    let entry = |event: &str| {
        matrix
            .iter()
            .find(|entry| entry["event"] == event)
            .expect("listed")
            .clone()
    };
    assert_eq!(entry("turn_completed")["supported"], false, "{detail}");
    assert_eq!(entry("agent_state_changed")["supported"], true);
    assert_eq!(entry("turn_started")["observed"], true);
    assert_eq!(entry("turn_failed")["observed"], false);
    assert_eq!(entry("turn_interrupted")["supported"], true);
    assert!(
        detail["limitations"]
            .as_str()
            .is_some_and(|text| text.contains("interrupt")),
        "{detail}"
    );
    let (status, body) = daemon.call(
        "POST",
        "/api/v1/integrations/opencode/enable",
        Some(&owner),
        Some(json!({"confirm": true})),
    );
    assert_eq!(status, 200, "{body}");
    let session = create_session(&daemon, &owner, &project, "opencode-like");
    let env = read_env(&project, "opencode-env.json", None);
    let plugin = PathBuf::from(env["OPENCODE_CONFIG_DIR"].as_str().expect("config folder"))
        .join("plugins")
        .join("agent-bridge.js");
    let state = || {
        let (_, overview) = daemon.call("GET", "/api/v1/supervision", Some(&owner), None);
        overview["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["session_id"] == session["id"])
            .unwrap()["agent_state"]
            .as_str()
            .unwrap()
            .to_owned()
    };

    let busy = json!({"type": "session.status", "properties": {"status": {"type": "busy"}}});
    let idle = json!({"type": "session.idle"});
    run_opencode_plugin(&plugin, &env, &json!([busy, idle]));
    until("the idle session to be unknown", WAIT, || {
        let kinds = agent_kinds(&daemon, &owner, &session);
        (ends_with(&kinds, &["agent_turn_started", "agent_state_changed"]) && state() == "unknown")
            .then_some(())
    });
    run_opencode_plugin(
        &plugin,
        &env,
        &json!([busy, {"type": "session.error", "properties": {"error": {"name": "UnknownError"}}}, idle]),
    );
    until("the failed turn", WAIT, || {
        (state() == "turn_failed").then_some(())
    });
    // An answer stopped by the person: OpenCode names its error MessageAbortedError.
    let aborted = json!({"type": "session.error", "properties": {"error": {"name": "MessageAbortedError", "data": {"message": "private"}}}});
    run_opencode_plugin(&plugin, &env, &json!([busy, aborted, idle]));
    until("the interrupted turn", WAIT, || {
        (state() == "interrupted").then_some(())
    });
    run_opencode_plugin(
        &plugin,
        &env,
        &json!([busy, {"type": "session.error", "properties": {"error": {"name": "UnknownError"}}}, idle]),
    );
    until("a failure after the interruption", WAIT, || {
        (state() == "turn_failed").then_some(())
    });

    let kinds = agent_kinds(&daemon, &owner, &session);
    assert!(
        ends_with(
            &kinds,
            &["agent_connected", "agent_turn_started", "agent_turn_failed"]
        ),
        "an idle after a failure leaves the failure: {kinds:?}"
    );
    assert!(
        kinds.contains(&"agent_turn_interrupted".to_owned()),
        "an aborted answer is an interruption: {kinds:?}"
    );
    assert!(
        !kinds.contains(&"agent_turn_completed".to_owned()),
        "an ambiguous idle is never a completed turn: {kinds:?}"
    );
    let (status, notifications) =
        daemon.call("GET", "/api/v1/notifications?limit=200", Some(&owner), None);
    assert_eq!(status, 200, "{notifications}");
    assert!(
        !notifications.to_string().contains("agent_turn_completed"),
        "{notifications}"
    );
}
