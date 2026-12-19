use super::*;

fn wait_for<T>(what: &str, limit: Duration, mut check: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + limit;
    loop {
        if let Some(found) = check() {
            return found;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn overview(daemon: &Daemon, token: &str) -> Value {
    let (status, body) = daemon.call("GET", "/api/v1/supervision", Some(token), None);
    assert_eq!(status, 200, "{body}");
    body
}

fn row<'a>(overview: &'a Value, session: &Value) -> &'a Value {
    overview["sessions"]
        .as_array()
        .expect("sessions")
        .iter()
        .find(|row| row["session_id"] == session["id"])
        .expect("the session has a row")
}

fn events(daemon: &Daemon, token: &str, query: &str) -> Vec<Value> {
    let (status, body) = daemon.call(
        "GET",
        &format!("/api/v1/supervision/events?limit=500{query}"),
        Some(token),
        None,
    );
    assert_eq!(status, 200, "{body}");
    body["events"].as_array().expect("events").clone()
}

fn kinds_of(daemon: &Daemon, token: &str, session: &Value) -> Vec<String> {
    let mut found: Vec<Value> = events(
        daemon,
        token,
        &format!("&session_id={}", session["id"].as_str().expect("id")),
    );
    found.sort_by_key(|event| event["sequence"].as_i64());
    found
        .iter()
        .map(|event| event["kind"].as_str().expect("kind").to_owned())
        .collect()
}

fn wait_for_kind(daemon: &Daemon, token: &str, query: &str, kind: &str, limit: Duration) -> Value {
    wait_for(kind, limit, || {
        events(daemon, token, query)
            .into_iter()
            .find(|event| event["kind"] == kind)
    })
}

fn executions(daemon: &Daemon, token: &str, session: &Value) -> Vec<Value> {
    let (status, body) = daemon.call(
        "GET",
        &format!(
            "/api/v1/supervision/sessions/{}/executions",
            session["id"].as_str().expect("id")
        ),
        Some(token),
        None,
    );
    assert_eq!(status, 200, "{body}");
    body.as_array().expect("executions").clone()
}

fn notifications(daemon: &Daemon, token: &str) -> Value {
    let (status, body) = daemon.call("GET", "/api/v1/notifications?limit=200", Some(token), None);
    assert_eq!(status, 200, "{body}");
    body
}

fn session_query(session: &Value) -> String {
    format!("&session_id={}", session["id"].as_str().expect("id"))
}

fn metrics(daemon: &Daemon, token: &str, session: &Value) -> Value {
    let (status, body) = daemon.call(
        "GET",
        &format!(
            "/api/v1/supervision/sessions/{}/metrics",
            session["id"].as_str().expect("id")
        ),
        Some(token),
        None,
    );
    assert_eq!(status, 200, "{body}");
    body
}

fn post(daemon: &Daemon, token: &str, path: &str, body: Option<Value>) -> Value {
    let (status, answer) = daemon.call("POST", path, Some(token), body);
    assert!((200..300).contains(&status), "{path}: {status} {answer}");
    answer
}

fn set_preferences(daemon: &Daemon, token: &str, supervision: Value) {
    let (status, body) = daemon.call(
        "PATCH",
        "/api/v1/preferences",
        Some(token),
        Some(json!({ "supervision": supervision })),
    );
    assert_eq!(status, 200, "{body}");
}

#[test]
fn sup01_sup03_runs_follow_start_stop_and_restart_and_a_stop_is_not_a_crash() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "sleeper", &["sleep", "600"]);
    let project = import_project(&daemon, &token);
    let session = create_session(&daemon, &token, &project, "sleeper");
    let id = session["id"].as_str().expect("id");

    let started = wait_for("the first run", WAIT, || {
        let view = overview(&daemon, &token);
        let found = row(&view, &session).clone();
        (found["execution"]["state"] == "running").then_some(found)
    });
    assert_eq!(started["execution"]["number"], 1);
    assert_eq!(started["status"], "running");
    assert_eq!(
        started["agent_state"], "unknown",
        "no integration reports an agent state"
    );
    assert_eq!(
        started["execution"]["program"],
        bridge_fixture::binary_path()
            .file_name()
            .expect("name")
            .to_string_lossy()
            .as_ref()
    );

    post(
        &daemon,
        &token,
        &format!("/api/v1/sessions/{id}/stop"),
        None,
    );
    let stopped = wait_for("the end of the first run", WAIT, || {
        let runs = executions(&daemon, &token, &session);
        (runs.first()?["state"] == "exited").then(|| runs[0].clone())
    });
    assert_eq!(stopped["stop_reason"], "user_stop");
    assert!(stopped["ended_at"].as_i64() >= stopped["started_at"].as_i64());

    post(
        &daemon,
        &token,
        &format!("/api/v1/sessions/{id}/restart"),
        None,
    );
    let runs = wait_for("the second run", WAIT, || {
        let runs = executions(&daemon, &token, &session);
        (runs.len() == 2 && runs[0]["state"] == "running").then_some(runs)
    });
    assert_eq!(runs[0]["number"], 2);
    assert_ne!(runs[0]["id"], runs[1]["id"]);

    post(
        &daemon,
        &token,
        &format!("/api/v1/sessions/{id}/restart"),
        None,
    );
    let runs = wait_for("the restart to end the second run", WAIT, || {
        let runs = executions(&daemon, &token, &session);
        (runs.len() == 3 && runs[1]["state"] == "exited").then_some(runs)
    });
    assert_eq!(runs[1]["stop_reason"], "restart", "{runs:?}");
    assert_eq!(runs[0]["state"], "running");

    let kinds = wait_for("the lifecycle events", WAIT, || {
        let kinds = kinds_of(&daemon, &token, &session);
        (kinds
            .iter()
            .filter(|kind| *kind == "session_exited")
            .count()
            == 2)
            .then_some(kinds)
    });
    for expected in [
        "session_started",
        "session_stopping",
        "session_exited",
        "session_restarted",
    ] {
        assert!(
            kinds.iter().any(|kind| kind == expected),
            "{expected} in {kinds:?}"
        );
    }
    let page = notifications(&daemon, &token);
    assert!(
        page["notifications"]
            .as_array()
            .expect("notifications")
            .iter()
            .all(|notification| notification["kind"] != "session_exited"),
        "stops the user asked for do not notify: {page}"
    );
}

#[test]
fn sup02_an_unexpected_exit_keeps_its_code_and_notifies_once() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "crasher", &["exit", "3"]);
    let project = import_project(&daemon, &token);
    let (status, session) = daemon.call(
        "POST",
        "/api/v1/sessions",
        Some(&token),
        Some(json!({"project_id": project["id"], "profile_id": "crasher"})),
    );
    assert_eq!(status, 201, "{session}");
    let exited = wait_for_kind(
        &daemon,
        &token,
        &session_query(&session),
        "session_exited",
        WAIT,
    );
    assert_eq!(exited["severity"], "warning");
    assert_eq!(exited["payload"]["code"], 3);
    assert_eq!(exited["payload"]["reason"], "process_exit");
    assert_eq!(exited["summary"], "Process exited with code 3");
    let run = &executions(&daemon, &token, &session)[0];
    assert_eq!(run["state"], "exited");
    assert_eq!(run["exit_code"], 3);
    let notification = wait_for("the notification", WAIT, || {
        notifications(&daemon, &token)["notifications"]
            .as_array()?
            .iter()
            .find(|notification| notification["kind"] == "session_exited")
            .cloned()
    });
    assert_eq!(notification["session_id"], session["id"]);
    assert_eq!(notification["event_id"], exited["id"]);
    assert!(notification["read_at"].is_null());
    std::thread::sleep(Duration::from_millis(500));
    let page = notifications(&daemon, &token);
    let count = page["notifications"]
        .as_array()
        .expect("notifications")
        .iter()
        .filter(|item| item["event_id"] == exited["id"])
        .count();
    assert_eq!(count, 1, "{page}");
    assert!(page["unread"].as_i64() >= Some(1));
    let id = notification["id"].as_str().expect("id");
    let read = post(
        &daemon,
        &token,
        &format!("/api/v1/notifications/{id}/read"),
        None,
    );
    assert!(read["read_at"].is_i64());
}

#[test]
fn sup04_sup05_a_silent_live_process_is_idle_not_ended() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    set_preferences(&daemon, &token, json!({"silence_seconds": 30}));
    fixture_profile(&daemon, &token, "quiet", &["sleep", "600"]);
    let project = import_project(&daemon, &token);
    let session = create_session(&daemon, &token, &project, "quiet");
    let first = wait_for("the first output", WAIT, || {
        let view = overview(&daemon, &token);
        let found = row(&view, &session).clone();
        found["last_output_at"].is_i64().then_some(found)
    });
    assert_eq!(first["activity"], "active");
    assert!(first["since_output_ms"].as_u64() < Some(10_000));
    assert!(first["last_input_at"].is_null());
    let idle = wait_for_kind(
        &daemon,
        &token,
        &session_query(&session),
        "terminal_idle",
        Duration::from_secs(60),
    );
    assert!(idle["payload"]["seconds"].as_u64() >= Some(30), "{idle}");
    assert_eq!(idle["summary"], "No output for 30 seconds");
    let view = overview(&daemon, &token);
    let found = row(&view, &session);
    assert_eq!(found["activity"], "idle");
    assert_eq!(found["status"], "running", "silence is not an exit");
    assert_eq!(found["execution"]["state"], "running");
    assert!(found["since_output_ms"].as_u64() >= Some(30_000));
    assert_eq!(
        kinds_of(&daemon, &token, &session)
            .iter()
            .filter(|kind| *kind == "terminal_idle")
            .count(),
        1,
        "one event per silence"
    );
}

#[test]
fn sup06_unread_output_is_reported_once_and_cleared_when_seen() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "talker", &["sleep", "600"]);
    let project = import_project(&daemon, &token);
    let session = create_session(&daemon, &token, &project, "talker");
    let id = session["id"].as_str().expect("id");
    wait_for_kind(
        &daemon,
        &token,
        &session_query(&session),
        "terminal_unread",
        WAIT,
    );
    let view = overview(&daemon, &token);
    assert_eq!(row(&view, &session)["unread"], true);
    assert!(view["counts"]["unread"].as_u64() >= Some(1));
    let notification = wait_for("the unread notification", WAIT, || {
        notifications(&daemon, &token)["notifications"]
            .as_array()?
            .iter()
            .find(|item| item["kind"] == "terminal_unread" && item["session_id"] == session["id"])
            .cloned()
    });
    assert!(notification["read_at"].is_null());
    let (status, _) = daemon.call(
        "POST",
        &format!("/api/v1/sessions/{id}/seen"),
        Some(&token),
        None,
    );
    assert_eq!(status, 204);
    wait_for("the session to be read", WAIT, || {
        let view = overview(&daemon, &token);
        (row(&view, &session)["unread"] == false).then_some(())
    });
    let page = notifications(&daemon, &token);
    let same = page["notifications"]
        .as_array()
        .expect("notifications")
        .iter()
        .find(|item| item["id"] == notification["id"])
        .expect("kept")
        .clone();
    assert!(
        same["read_at"].is_i64(),
        "viewing the session reads its notification"
    );
}

#[test]
fn sup07_sup08_resources_cover_the_whole_process_tree() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "spinner", &["spin", "2"]);
    fixture_profile(&daemon, &token, "holder", &["allocate", "96"]);
    let project = import_project(&daemon, &token);
    let spinner = create_session(&daemon, &token, &project, "spinner");
    let holder = create_session(&daemon, &token, &project, "holder");
    let busy = wait_for(
        "CPU figures for three spinning processes",
        Duration::from_secs(40),
        || {
            overview(&daemon, &token);
            let found = metrics(&daemon, &token, &spinner);
            let latest = found["latest"].clone();
            (latest["processes"].as_u64() >= Some(3) && latest["cpu_percent"].as_f64() > Some(60.0))
                .then_some(found)
        },
    );
    assert_eq!(busy["latest"]["reading"], "measured", "{busy}");
    assert!(busy["points"].as_array().expect("points").len() >= 2);
    let held = wait_for("memory figures", Duration::from_secs(40), || {
        overview(&daemon, &token);
        let found = metrics(&daemon, &token, &holder)["latest"].clone();
        (found["memory_bytes"].as_u64() >= Some(96 * 1024 * 1024)).then_some(found)
    });
    assert!(held["memory_bytes"].as_u64() < Some(4 * 1024 * 1024 * 1024));
    let view = overview(&daemon, &token);
    let sampling = &view["sampling"];
    assert_eq!(sampling["enabled"], true);
    assert_ne!(sampling["method"], "unsupported");
}

#[test]
fn sup10_resources_that_are_not_measured_are_not_zero() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    set_preferences(&daemon, &token, json!({"resource_sampling": false}));
    fixture_profile(&daemon, &token, "spinner", &["spin", "0"]);
    let project = import_project(&daemon, &token);
    let session = create_session(&daemon, &token, &project, "spinner");
    std::thread::sleep(Duration::from_secs(3));
    let view = overview(&daemon, &token);
    let resources = &row(&view, &session)["resources"];
    assert_eq!(resources["reading"], "disabled");
    assert!(resources["cpu_percent"].is_null());
    assert!(resources["memory_bytes"].is_null());
    assert!(resources["reason"].is_string());
    post(
        &daemon,
        &token,
        &format!(
            "/api/v1/sessions/{}/stop",
            session["id"].as_str().expect("id")
        ),
        None,
    );
    let view = overview(&daemon, &token);
    let resources = &row(&view, &session)["resources"];
    assert!(
        resources["cpu_percent"].is_null(),
        "an ended session has no figures, not zero"
    );
}

#[test]
fn sup11_thresholds_hold_for_their_duration_then_recover_once() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "burst", &["spin", "0", "15"]);
    let (status, rule) = daemon.call(
        "POST",
        "/api/v1/notification-rules",
        Some(&token),
        Some(json!({
            "name": "Busy fixture",
            "trigger": {"type": "cpu_above", "percent": 30.0, "seconds": 3},
            "scope": {"kind": "profile", "id": "burst"},
            "desktop": false,
            "cooldown_seconds": 600
        })),
    );
    assert_eq!(status, 201, "{rule}");
    let project = import_project(&daemon, &token);
    let session = create_session(&daemon, &token, &project, "burst");
    let query = session_query(&session);
    let exceeded = wait_for("the CPU threshold", Duration::from_secs(40), || {
        overview(&daemon, &token);
        events(&daemon, &token, &query)
            .into_iter()
            .find(|event| event["kind"] == "cpu_threshold_exceeded")
    });
    assert_eq!(exceeded["payload"]["rule_id"], rule["id"]);
    assert_eq!(exceeded["payload"]["sustained_seconds"], 3);
    let recovered = wait_for("the recovery", Duration::from_secs(40), || {
        overview(&daemon, &token);
        events(&daemon, &token, &query)
            .into_iter()
            .find(|event| event["kind"] == "cpu_threshold_recovered")
    });
    assert!(recovered["sequence"].as_i64() > exceeded["sequence"].as_i64());
    let kinds = kinds_of(&daemon, &token, &session);
    assert_eq!(
        kinds
            .iter()
            .filter(|kind| *kind == "cpu_threshold_exceeded")
            .count(),
        1
    );
    let page = notifications(&daemon, &token);
    let from_rule: Vec<&Value> = page["notifications"]
        .as_array()
        .expect("notifications")
        .iter()
        .filter(|item| item["rule_id"] == rule["id"])
        .collect();
    assert_eq!(from_rule.len(), 1, "{page}");
}

#[test]
fn sup12_sup23_history_survives_a_restart_and_unobserved_ends_get_no_exit_code() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "crasher", &["exit", "5"]);
    let project = import_project(&daemon, &token);
    let (status, session) = daemon.call(
        "POST",
        "/api/v1/sessions",
        Some(&token),
        Some(json!({"project_id": project["id"], "profile_id": "crasher"})),
    );
    assert_eq!(status, 201);
    let exited = wait_for_kind(
        &daemon,
        &token,
        &session_query(&session),
        "session_exited",
        WAIT,
    );
    let home = daemon.stop();

    let database = home.path().join("data").join("agent-bridge.db");
    let lost = uuid::Uuid::new_v4();
    let session_id = session["id"].as_str().expect("id").to_owned();
    let started_at = bridge_core::model::now_ms() - 60_000;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime");
    runtime.block_on(async {
        let db = bridge_storage::Database::open(&database)
            .await
            .expect("database");
        let session: bridge_core::model::SessionId = session_id.parse().expect("id");
        let mut run = db
            .session_executions(session, 1)
            .await
            .expect("runs")
            .remove(0);
        run.id = lost;
        run.number = 2;
        run.state = bridge_core::supervision::ExecutionState::Running;
        run.stop_reason = None;
        run.exit_code = None;
        run.ended_at = None;
        run.started_at = started_at;
        db.insert_execution(&run).await.expect("running run");
        db.close().await;
    });

    let daemon = Daemon::start_in(home);
    let token = daemon.browser_token();
    let kept = events(&daemon, &token, &session_query(&session));
    assert!(
        kept.iter().any(|event| event["id"] == exited["id"]),
        "events survive a restart"
    );
    let interrupted = wait_for_kind(
        &daemon,
        &token,
        &session_query(&session),
        "session_interrupted",
        WAIT,
    );
    assert_eq!(interrupted["execution_id"], lost.to_string());
    let runs = executions(&daemon, &token, &session);
    let run = runs
        .iter()
        .find(|run| run["id"] == lost.to_string())
        .expect("run");
    assert_eq!(run["state"], "interrupted");
    assert_eq!(run["stop_reason"], "daemon_lost");
    assert!(
        run["exit_code"].is_null(),
        "an unobserved end has no exit code"
    );
    let first = runs
        .iter()
        .find(|run| run["number"] == 1)
        .expect("first run");
    assert_eq!(first["exit_code"], 5);
}

#[test]
fn sup13_sup14_sup15_events_are_collected_without_clients_and_replayed_without_duplicates() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "crasher", &["exit", "7"]);
    let project = import_project(&daemon, &token);
    let mut first = connect(&daemon, "/ws/v1/events", &token, None).expect("first client");
    let mut second = connect(&daemon, "/ws/v1/events", &token, None).expect("second client");
    let (status, session) = daemon.call(
        "POST",
        "/api/v1/sessions",
        Some(&token),
        Some(json!({"project_id": project["id"], "profile_id": "crasher"})),
    );
    assert_eq!(status, 201);
    let mut one = Terminal::default();
    let mut two = Terminal::default();
    // The fixture prints before it exits. When that output is announced before
    // the exit, the rule on unread output notifies it too, so the exit's
    // notification is the one followed here.
    let exit_notification = |terminal: &Terminal| {
        terminal
            .messages
            .iter()
            .find(|message| {
                message["type"] == "notification_created"
                    && message["notification"]["kind"] == "session_exited"
            })
            .map(|message| message["notification"]["id"].clone())
    };
    one.wait_until(&mut first, "the exit's notification", |terminal| {
        exit_notification(terminal).is_some()
    });
    two.wait_until(&mut second, "the exit's notification", |terminal| {
        exit_notification(terminal).is_some()
    });
    assert_eq!(
        exit_notification(&one),
        exit_notification(&two),
        "both clients see the one notification"
    );
    let stored = notifications(&daemon, &token);
    let stored: Vec<&Value> = stored["notifications"]
        .as_array()
        .expect("notifications")
        .iter()
        .filter(|item| item["session_id"] == session["id"])
        .collect();
    assert_eq!(
        stored
            .iter()
            .filter(|item| item["kind"] == "session_exited")
            .count(),
        1
    );
    let mut events: Vec<String> = stored
        .iter()
        .map(|item| item["event_id"].to_string())
        .collect();
    let count = events.len();
    events.sort_unstable();
    events.dedup();
    assert_eq!(events.len(), count, "one notification per event");
    let streamed: Vec<i64> = one
        .messages
        .iter()
        .filter(|message| message["type"] == "supervision_event")
        .filter_map(|message| message["event"]["sequence"].as_i64())
        .collect();
    assert!(!streamed.is_empty());
    close_gracefully(&mut first);
    close_gracefully(&mut second);

    // Events while no client is connected are still collected.
    let (status, again) = daemon.call(
        "POST",
        "/api/v1/sessions",
        Some(&token),
        Some(json!({"project_id": project["id"], "profile_id": "crasher"})),
    );
    assert_eq!(status, 201);
    wait_for_kind(
        &daemon,
        &token,
        &session_query(&again),
        "session_exited",
        WAIT,
    );

    // A client that reconnects reads what it missed after its last sequence.
    let last = *streamed.iter().max().expect("last");
    let (status, page) = daemon.call(
        "GET",
        &format!("/api/v1/supervision/events?after={last}&limit=500"),
        Some(&token),
        None,
    );
    assert_eq!(status, 200);
    let missed: Vec<i64> = page["events"]
        .as_array()
        .expect("events")
        .iter()
        .filter_map(|event| event["sequence"].as_i64())
        .collect();
    assert!(missed.iter().all(|sequence| *sequence > last));
    let mut all: Vec<i64> = streamed.iter().chain(missed.iter()).copied().collect();
    let count = all.len();
    all.sort_unstable();
    all.dedup();
    assert_eq!(all.len(), count, "no event is seen twice");
    assert!(
        page["events"]
            .as_array()
            .expect("events")
            .iter()
            .any(|event| event["session_id"] == again["id"] && event["kind"] == "session_exited")
    );
}

#[test]
fn sup18_git_changes_name_the_working_tree_not_an_agent() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "sleeper", &["sleep", "600"]);
    fixture_profile(&daemon, &token, "writer", &["write-cwd", "notes.txt"]);
    let project = import_project(&daemon, &token);
    let first = create_session(&daemon, &token, &project, "sleeper");
    // The first status read records the starting point; the change is the next.
    let worktree = wait_for("the starting status", WAIT, || {
        let view = overview(&daemon, &token);
        let found = row(&view, &first);
        found["execution"]["branch"]
            .is_string()
            .then(|| found["worktree_id"].clone())
    });
    assert!(worktree.is_string());
    // Two programs share the working tree; one of them writes a file.
    let second = create_session(&daemon, &token, &project, "writer");
    let changed = wait_for_kind(
        &daemon,
        &token,
        &format!("&worktree_id={}", worktree.as_str().expect("id")),
        "git_status_changed",
        Duration::from_secs(40),
    );
    assert!(changed["session_id"].is_null(), "{changed}");
    assert!(changed["execution_id"].is_null());
    assert_eq!(changed["payload"]["untracked"], 1);
    assert_eq!(changed["category"], "git");
    let view = overview(&daemon, &token);
    assert_eq!(row(&view, &second)["worktree_id"], worktree);
}

#[test]
fn sup25_secrets_given_to_an_agent_stay_out_of_supervision_records() {
    let secret = "sk-SYNTHETIC-0123456789abcdef";
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let (status, body) = daemon.call(
        "POST",
        "/api/v1/agents",
        Some(&token),
        Some(json!({
            "id": "leaky",
            "name": "Leaky",
            "command": bridge_fixture::binary_path().to_string_lossy(),
            "args": ["env", "AB_SYNTHETIC_KEY"],
            "env": {"AB_SYNTHETIC_KEY": secret},
        })),
    );
    assert_eq!(status, 201, "{body}");
    fixture_profile(&daemon, &token, "crasher", &["exit", "9"]);
    let project = import_project(&daemon, &token);
    let leaky = create_session(&daemon, &token, &project, "leaky");
    let id = leaky["id"].as_str().expect("id");
    wait_for("the secret on the terminal", WAIT, || {
        let fetched = fetch_text(
            &daemon,
            &format!("/api/v1/sessions/{id}/export"),
            Some(&token),
        );
        fetched.text.contains(secret).then_some(())
    });
    post(
        &daemon,
        &token,
        &format!("/api/v1/sessions/{id}/stop"),
        None,
    );
    let (status, crash) = daemon.call(
        "POST",
        "/api/v1/sessions",
        Some(&token),
        Some(json!({"project_id": project["id"], "profile_id": "crasher"})),
    );
    assert_eq!(status, 201);
    wait_for_kind(
        &daemon,
        &token,
        &session_query(&crash),
        "session_exited",
        WAIT,
    );
    wait_for_kind(
        &daemon,
        &token,
        &session_query(&leaky),
        "session_exited",
        WAIT,
    );
    std::thread::sleep(Duration::from_millis(500));
    let mut records = vec![
        serde_json::to_string(&events(&daemon, &token, "")).expect("json"),
        notifications(&daemon, &token).to_string(),
        overview(&daemon, &token).to_string(),
        serde_json::to_string(&executions(&daemon, &token, &leaky)).expect("json"),
    ];
    for format in ["json", "csv"] {
        let fetched = fetch_text(
            &daemon,
            &format!("/api/v1/supervision/events/export?format={format}"),
            Some(&token),
        );
        assert_eq!(fetched.status, 200);
        records.push(fetched.text);
    }
    for record in &records {
        assert!(
            !record.contains(secret),
            "a secret reached a record: {record}"
        );
        assert!(
            !record.contains("AB_SYNTHETIC_KEY"),
            "an argument reached a record"
        );
    }
    let home = daemon.stop();
    let data = home.path().join("data");
    for entry in walk(&data) {
        let Ok(bytes) = std::fs::read(&entry) else {
            continue;
        };
        let name = entry.to_string_lossy().into_owned();
        if name.ends_with(".log") || name.contains("logs") {
            assert!(
                !String::from_utf8_lossy(&bytes).contains(secret),
                "the secret reached {name}"
            );
        }
    }
}

fn walk(dir: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                found.extend(walk(&path));
            } else {
                found.push(path);
            }
        }
    }
    found
}

#[test]
fn sup26_supervision_requires_an_authenticated_client() {
    let daemon = Daemon::start();
    let id = uuid::Uuid::new_v4();
    for (method, path) in [
        ("GET", "/api/v1/supervision".to_owned()),
        ("GET", "/api/v1/supervision/catalog".to_owned()),
        ("GET", "/api/v1/supervision/events".to_owned()),
        (
            "GET",
            "/api/v1/supervision/events/export?format=csv".to_owned(),
        ),
        ("GET", format!("/api/v1/supervision/sessions/{id}/metrics")),
        (
            "GET",
            format!("/api/v1/supervision/sessions/{id}/executions"),
        ),
        ("GET", "/api/v1/notifications".to_owned()),
        ("POST", "/api/v1/notifications/read".to_owned()),
        ("POST", format!("/api/v1/notifications/{id}/read")),
        ("DELETE", format!("/api/v1/notifications/{id}")),
        ("GET", "/api/v1/notification-rules".to_owned()),
        ("POST", "/api/v1/notification-rules".to_owned()),
        ("POST", "/api/v1/notification-rules/reset".to_owned()),
        ("DELETE", format!("/api/v1/notification-rules/{id}")),
    ] {
        let (status, _) = daemon.call(method, &path, None, None);
        assert_eq!(status, 401, "{method} {path}");
        let (status, _) = daemon.call(method, &path, Some("not-a-token"), None);
        assert_eq!(status, 401, "{method} {path} with a wrong token");
    }
    // With the right token, a page of another site, or a name that resolves
    // to this computer by DNS rebinding, is still refused.
    let agent = daemon.agent();
    for (header, value) in [
        ("Origin", "http://attacker.example".to_owned()),
        ("Host", format!("attacker.example:{}", daemon.info.port)),
    ] {
        for path in [
            "/api/v1/supervision/events/export?format=json",
            "/api/v1/notifications",
        ] {
            let response = agent
                .get(&daemon.url(path))
                .header("Authorization", format!("Bearer {}", daemon.info.token))
                .header(header, value.as_str())
                .call()
                .expect("response");
            assert_eq!(
                response.status().as_u16(),
                403,
                "{path} with {header} {value}"
            );
        }
        let response = agent
            .post(&daemon.url("/api/v1/notifications/read"))
            .header("Authorization", format!("Bearer {}", daemon.info.token))
            .header(header, value.as_str())
            .send_empty()
            .expect("response");
        assert_eq!(
            response.status().as_u16(),
            403,
            "marking read with {header} {value}"
        );
    }
}

#[test]
fn sup28_history_keeps_its_references_after_a_session_is_deleted() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "crasher", &["exit", "2"]);
    let project = import_project(&daemon, &token);
    let (status, session) = daemon.call(
        "POST",
        "/api/v1/sessions",
        Some(&token),
        Some(json!({"project_id": project["id"], "profile_id": "crasher", "name": "Short lived"})),
    );
    assert_eq!(status, 201, "{session}");
    wait_for_kind(
        &daemon,
        &token,
        &session_query(&session),
        "session_exited",
        WAIT,
    );
    let id = session["id"].as_str().expect("id");
    let (status, _) = daemon.call(
        "DELETE",
        &format!("/api/v1/sessions/{id}"),
        Some(&token),
        None,
    );
    assert_eq!(status, 204);
    let kept = events(&daemon, &token, &session_query(&session));
    assert!(kept.len() >= 2, "{kept:?}");
    assert!(kept.iter().all(|event| event["subject"] == "Short lived"));
    let view = overview(&daemon, &token);
    assert!(
        view["sessions"]
            .as_array()
            .expect("sessions")
            .iter()
            .all(|row| row["session_id"] != session["id"])
    );
}

#[test]
fn events_are_paged_by_sequence_and_filtered() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "crasher", &["exit", "1"]);
    let project = import_project(&daemon, &token);
    for _ in 0..4 {
        let (status, session) = daemon.call(
            "POST",
            "/api/v1/sessions",
            Some(&token),
            Some(json!({"project_id": project["id"], "profile_id": "crasher"})),
        );
        assert_eq!(status, 201);
        wait_for_kind(
            &daemon,
            &token,
            &session_query(&session),
            "session_exited",
            WAIT,
        );
    }
    let (_, newest) = daemon.call(
        "GET",
        "/api/v1/supervision/events?limit=3",
        Some(&token),
        None,
    );
    let page: Vec<i64> = newest["events"]
        .as_array()
        .expect("events")
        .iter()
        .filter_map(|event| event["sequence"].as_i64())
        .collect();
    assert_eq!(page.len(), 3);
    assert!(
        page.windows(2).all(|pair| pair[0] > pair[1]),
        "newest first"
    );
    assert_eq!(newest["more"], true);
    let before = newest["before"].as_i64().expect("cursor");
    let (_, older) = daemon.call(
        "GET",
        &format!("/api/v1/supervision/events?limit=3&before={before}"),
        Some(&token),
        None,
    );
    assert!(
        older["events"]
            .as_array()
            .expect("events")
            .iter()
            .all(|event| event["sequence"].as_i64() < Some(before))
    );
    let (_, warnings) = daemon.call(
        "GET",
        "/api/v1/supervision/events?severity=warning&category=process",
        Some(&token),
        None,
    );
    let warnings = warnings["events"].as_array().expect("events");
    assert_eq!(warnings.len(), 4);
    assert!(
        warnings
            .iter()
            .all(|event| event["kind"] == "session_exited")
    );
    let (status, refused) = daemon.call(
        "GET",
        "/api/v1/supervision/events?category=thinking",
        Some(&token),
        None,
    );
    assert_eq!(status, 400, "{refused}");
    let csv = fetch_text(
        &daemon,
        "/api/v1/supervision/events/export?format=csv&kind=session_exited",
        Some(&token),
    );
    assert_eq!(csv.status, 200);
    let lines: Vec<&str> = csv.text.lines().collect();
    assert!(lines[0].starts_with("sequence,occurred_at,kind"));
    assert_eq!(lines.len(), 5);
    let (_, catalog) = daemon.call("GET", "/api/v1/supervision/catalog", Some(&token), None);
    assert!(catalog.as_array().expect("catalog").len() >= 21);
}

#[test]
fn notification_rules_are_validated_and_defaults_cannot_be_deleted() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let (status, rules) = daemon.call("GET", "/api/v1/notification-rules", Some(&token), None);
    assert_eq!(status, 200);
    let rules = rules.as_array().expect("rules").clone();
    assert_eq!(rules.len(), 11);
    for trigger in [
        "agent_approval_requested",
        "agent_input_requested",
        "agent_turn_failed",
        "agent_turn_completed",
    ] {
        let rule = rules
            .iter()
            .find(|rule| rule["trigger"]["type"] == trigger)
            .unwrap_or_else(|| panic!("{trigger} has a default rule"));
        assert_eq!(
            rule["enabled"], false,
            "{trigger} stays off until the user turns it on"
        );
    }
    let enabled: Vec<&str> = rules
        .iter()
        .filter(|rule| rule["enabled"] == true)
        .filter_map(|rule| rule["trigger"]["type"].as_str())
        .collect();
    for trigger in [
        "process_failed",
        "unread_output",
        "worktree_missing",
        "git_operation_failed",
    ] {
        assert!(enabled.contains(&trigger), "{trigger} is on by default");
    }
    let builtin = rules[0]["id"].as_str().expect("id");
    let (status, _) = daemon.call(
        "DELETE",
        &format!("/api/v1/notification-rules/{builtin}"),
        Some(&token),
        None,
    );
    assert_eq!(status, 409);
    for invalid in [
        json!({"name": "", "trigger": {"type": "silence"}, "scope": {"kind": "all"}}),
        json!({"name": "x", "trigger": {"type": "cpu_above", "percent": 0.0, "seconds": 10}, "scope": {"kind": "all"}}),
        json!({"name": "x", "trigger": {"type": "silence"}, "scope": {"kind": "session"}}),
        json!({"name": "x", "trigger": {"type": "silence"}, "scope": {"kind": "all"}, "cooldown_seconds": 999999}),
        json!({"name": "x", "trigger": {"type": "run_command"}, "scope": {"kind": "all"}}),
    ] {
        let (status, body) = daemon.call(
            "POST",
            "/api/v1/notification-rules",
            Some(&token),
            Some(invalid.clone()),
        );
        assert!(
            status == 422 || status == 400,
            "{invalid} gave {status} {body}"
        );
    }
    let (status, created) = daemon.call(
        "POST",
        "/api/v1/notification-rules",
        Some(&token),
        Some(json!({"name": "Back to work", "trigger": {"type": "activity_resumed"}, "scope": {"kind": "all"}})),
    );
    assert_eq!(status, 201, "{created}");
    let id = created["id"].as_str().expect("id");
    let (status, _) = daemon.call(
        "DELETE",
        &format!("/api/v1/notification-rules/{id}"),
        Some(&token),
        None,
    );
    assert_eq!(status, 204);
}

// FQ2-F05: what the daemon writes on its own when a session ends waits out a
// database locked past the busy timeout, instead of being dropped.
#[test]
fn rc4_a_session_that_ends_while_the_database_is_locked_is_recorded_once_it_is_free() {
    let daemon = Daemon::start();
    let token = daemon.info.token.clone();
    fixture_profile(&daemon, &token, "napper", &["sleep", "2"]);
    let project = import_project(&daemon, &token);
    let session = create_session(&daemon, &token, &project, "napper");
    let id = session["id"].as_str().expect("id").to_owned();

    let lock = WriteLock::hold(&daemon.home);
    // The program exits after 2 s. The lock is held until the daemon has given
    // up a first attempt at its records and is waiting to try again.
    wait_for("a write tried again", Duration::from_secs(60), || {
        let (_, status) = daemon.call("GET", "/api/v1/status", Some(&token), None);
        (status["storage"]["writes_retried"].as_u64() > Some(0)).then_some(())
    });
    let (status, during) =
        daemon.call("GET", &format!("/api/v1/sessions/{id}"), Some(&token), None);
    assert_eq!(
        status, 200,
        "a read does not wait for the write lock: {during}"
    );
    lock.release();

    let exited = wait_for("the recorded exit", WAIT, || {
        let (_, session) =
            daemon.call("GET", &format!("/api/v1/sessions/{id}"), Some(&token), None);
        (session["status"] == "exited").then_some(session)
    });
    assert_eq!(exited["exit_code"], 0, "{exited}");
    let ended = wait_for_kind(
        &daemon,
        &token,
        &format!("&session_id={id}"),
        "session_exited",
        WAIT,
    );
    assert_eq!(ended["payload"]["code"], 0, "{ended}");
    let runs = executions(&daemon, &token, &session);
    assert_eq!(runs.len(), 1, "{runs:?}");
    assert_eq!(runs[0]["state"], "exited", "{runs:?}");

    let (_, status) = daemon.call("GET", "/api/v1/status", Some(&token), None);
    assert_eq!(status["storage"]["writes_failed"], 0, "{status}");
    assert!(
        status["storage"]["writes_retried"].as_u64() > Some(0),
        "the writes met the lock: {status}"
    );
    assert_eq!(overview(&daemon, &token)["journal"]["lost"], 0);
}

// FQ2-F05: a request whose write meets a database locked past the busy timeout
// says so, and leaves nothing behind.
#[test]
fn rc4_a_request_that_meets_a_locked_database_says_so_and_saves_nothing() {
    let daemon = Daemon::start();
    let body = json!({ "name": "made while locked", "scopes": ["projects:read"] });

    let lock = WriteLock::hold(&daemon.home);
    let (status, answer) = daemon.cli("POST", "/api/v1/integration-tokens", Some(body.clone()));
    lock.release();
    assert_eq!(status, 503, "{answer}");
    assert_eq!(answer["error"]["code"], "storage_busy", "{answer}");

    let (_, tokens) = daemon.cli("GET", "/api/v1/integration-tokens", None);
    assert!(
        !tokens
            .as_array()
            .expect("tokens")
            .iter()
            .any(|token| token["name"] == "made while locked"),
        "nothing was saved: {tokens}"
    );
    let (status, made) = daemon.cli("POST", "/api/v1/integration-tokens", Some(body));
    assert_eq!(status, 201, "once the database is free: {made}");
}
