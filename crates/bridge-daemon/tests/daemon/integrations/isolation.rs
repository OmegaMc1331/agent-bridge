// What a token limited to some resources may read, across projects that
// share a repository and across the runs of one session.

use super::*;

const READS: [&str; 9] = [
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

fn items(body: &Value) -> Vec<Value> {
    body["items"].as_array().expect("items").clone()
}

fn admin_runs(daemon: &Daemon, owner: &str, session: &str) -> Vec<Value> {
    let (status, body) = daemon.call(
        "GET",
        &format!("/api/v1/supervision/sessions/{session}/executions"),
        Some(owner),
        None,
    );
    assert_eq!(status, 200, "{body}");
    body.as_array().expect("runs").clone()
}

fn events11(daemon: &Daemon, token: &str) -> Vec<Value> {
    let (status, page) = public11(daemon, token, "/events?limit=500");
    assert_eq!(status, 200, "{page}");
    page["events"].as_array().expect("events").clone()
}

fn notifications11(daemon: &Daemon, token: &str) -> Vec<Value> {
    let (status, page) = public11(daemon, token, "/notifications");
    assert_eq!(status, 200, "{page}");
    items(&page)
}

fn stream_events(stream: &Stream, limit: Duration) -> Vec<Value> {
    let mut events = Vec::new();
    let end = Instant::now() + limit;
    while let Some(left) = end.checked_duration_since(Instant::now()) {
        let Ok(frame) = stream.frames.recv_timeout(left) else {
            break;
        };
        if frame.event == "supervision_event" {
            events.push(serde_json::from_str(&frame.data).expect("an event"));
        }
    }
    events
}

#[test]
fn hard22_projects_that_share_a_repository_stay_apart() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    fixture_profile(&daemon, &owner, "holder", &["sleep", "600"]);
    let main = git_repository(daemon.home.path(), "shared");
    let linked = daemon.home.path().join("shared-linked");
    let output = Command::new("git")
        .arg("-C")
        .arg(&main)
        .args(["worktree", "add", "--quiet", "-b", "other"])
        .arg(&linked)
        .output()
        .expect("git");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let import = |path: &Path| {
        let (status, project) = daemon.call(
            "POST",
            "/api/v1/projects",
            Some(&owner),
            Some(json!({ "path": path.to_string_lossy() })),
        );
        assert_eq!(status, 201, "{project}");
        project
    };
    let mine = import(&main);
    let theirs = import(&linked);
    assert_eq!(
        mine["repository_id"], theirs["repository_id"],
        "both projects are the same repository"
    );
    let my_session = create_session(&daemon, &owner, &mine, "holder");
    let their_session = create_session(&daemon, &owner, &theirs, "holder");
    until("both sessions started", WAIT, || {
        let (_, page) = public(&daemon, &daemon.info.token, "/events?kind=session_started");
        (page["events"].as_array()?.len() >= 2).then_some(())
    });

    let (_, token) = create_token(
        &daemon,
        &owner,
        &READS,
        Some(json!({"kind": "projects", "ids": [mine["id"]]})),
    );
    let stream =
        open_stream_with(&daemon, &token, "", &[V1_1]).unwrap_or_else(|raw| panic!("{}", raw.body));
    stream.next("ready", WAIT).expect("ready");

    let (_, repositories) = public(&daemon, &token, "/repositories");
    let repositories = items(&repositories);
    assert_eq!(repositories.len(), 1);
    assert_eq!(
        repositories[0]["project_ids"],
        json!([mine["id"]]),
        "the other project of the repository is not named"
    );
    let (_, worktrees) = public(&daemon, &token, "/worktrees");
    let worktrees = items(&worktrees);
    assert!(!worktrees.is_empty());
    assert!(
        worktrees.iter().all(|w| w["project_id"] == mine["id"]),
        "{worktrees:?}"
    );
    let (_, all_worktrees) = public(&daemon, &daemon.info.token, "/worktrees");
    let theirs_worktree = items(&all_worktrees)
        .into_iter()
        .find(|w| w["project_id"] == theirs["id"])
        .expect("a worktree of the other project");
    let theirs_worktree = theirs_worktree["id"].as_str().expect("id");
    for path in [
        format!("/worktrees/{theirs_worktree}"),
        format!("/worktrees/{theirs_worktree}/status"),
        format!("/projects/{}", theirs["id"].as_str().expect("id")),
        format!("/sessions/{}", their_session["id"].as_str().expect("id")),
        format!(
            "/sessions/{}/executions",
            their_session["id"].as_str().expect("id")
        ),
        format!(
            "/sessions/{}/metrics?range=1h",
            their_session["id"].as_str().expect("id")
        ),
    ] {
        let (status, body) = public(&daemon, &daemon.info.token, &path);
        assert_eq!(status, 200, "{path} exists: {body}");
        let (status, body) = public(&daemon, &token, &path);
        assert_eq!(status, 404, "{path}: {body}");
    }
    let (_, sessions) = public(&daemon, &token, "/sessions");
    let sessions = items(&sessions);
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["id"], my_session["id"]);

    // A run of each session ends, so each project gets new events.
    for session in [&my_session, &their_session] {
        let id = session["id"].as_str().expect("id");
        let (status, body) = daemon.call(
            "POST",
            &format!("/api/v1/sessions/{id}/stop"),
            Some(&owner),
            None,
        );
        assert!((200..300).contains(&status), "{body}");
    }
    until("both runs ended", WAIT, || {
        let (_, page) = public(&daemon, &daemon.info.token, "/events?kind=session_exited");
        (page["events"].as_array()?.len() >= 2).then_some(())
    });
    let events = events11(&daemon, &token);
    assert!(!events.is_empty());
    assert!(
        events.iter().all(|e| e["project_id"] == mine["id"]),
        "{events:?}"
    );
    let notifications = notifications11(&daemon, &token);
    assert!(
        notifications.iter().all(|n| n["project_id"] == mine["id"]),
        "{notifications:?}"
    );
    let live = stream_events(&stream, Duration::from_secs(2));
    assert!(!live.is_empty(), "the stream delivers the project's events");
    assert!(
        live.iter().all(|e| e["project_id"] == mine["id"]),
        "{live:?}"
    );

    let (_, worktree_token) = create_token(
        &daemon,
        &owner,
        &READS,
        Some(json!({"kind": "worktree", "id": theirs_worktree})),
    );
    let (_, repositories) = public(&daemon, &worktree_token, "/repositories");
    assert!(
        items(&repositories).is_empty(),
        "a worktree token sees no repository"
    );
    let (_, sessions) = public(&daemon, &worktree_token, "/sessions");
    let sessions = items(&sessions);
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["id"], their_session["id"]);
    let events = events11(&daemon, &worktree_token);
    assert!(
        events.iter().all(|e| e["worktree_id"] == theirs_worktree),
        "{events:?}"
    );
}

#[test]
fn hard23_a_token_limited_to_one_run_loses_the_session_when_it_moves_on() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    fixture_profile(&daemon, &owner, "sleeper", &["sleep", "600"]);
    let project = import_project(&daemon, &owner);
    let session = create_session(&daemon, &owner, &project, "sleeper");
    let id = session["id"].as_str().expect("id").to_owned();
    let first = until("the first run", WAIT, || {
        let runs = admin_runs(&daemon, &owner, &id);
        (runs.first()?["state"] == "running").then(|| runs[0]["id"].clone())
    });

    let (_, token) = create_token(
        &daemon,
        &owner,
        &READS,
        Some(json!({"kind": "execution", "session_id": id, "id": first})),
    );
    let (status, view) = public(&daemon, &token, &format!("/sessions/{id}"));
    assert_eq!(status, 200, "{view}");
    assert_eq!(view["execution_id"], first);
    let (status, metrics) = public(&daemon, &token, &format!("/sessions/{id}/metrics?range=1h"));
    assert_eq!(status, 200, "{metrics}");
    let stream =
        open_stream_with(&daemon, &token, "", &[V1_1]).unwrap_or_else(|raw| panic!("{}", raw.body));
    stream.next("ready", WAIT).expect("ready");

    let (status, body) = daemon.call(
        "POST",
        &format!("/api/v1/sessions/{id}/restart"),
        Some(&owner),
        None,
    );
    assert!((200..300).contains(&status), "{body}");
    let second = until("the second run", WAIT, || {
        let runs = admin_runs(&daemon, &owner, &id);
        (runs.len() == 2 && runs[0]["state"] == "running" && runs[1]["state"] == "exited")
            .then(|| runs[0]["id"].clone())
    });
    assert_ne!(first, second);

    let (status, sessions) = public(&daemon, &token, "/sessions");
    assert_eq!(status, 200);
    assert!(
        items(&sessions).is_empty(),
        "the session now describes a run out of reach: {sessions}"
    );
    for path in [
        format!("/sessions/{id}"),
        format!("/sessions/{id}/metrics?range=1h"),
    ] {
        let (status, body) = public(&daemon, &token, &path);
        assert_eq!(status, 404, "{path}: {body}");
    }
    let (status, runs) = public(&daemon, &token, &format!("/sessions/{id}/executions"));
    assert_eq!(status, 200, "{runs}");
    let runs = items(&runs);
    assert_eq!(runs.len(), 1, "{runs:?}");
    assert_eq!(runs[0]["id"], first);
    assert_eq!(runs[0]["state"], "exited");

    let events = events11(&daemon, &token);
    assert!(!events.is_empty());
    assert!(
        events.iter().all(|e| e["execution_id"] == first),
        "{events:?}"
    );
    let notifications = notifications11(&daemon, &token);
    assert!(
        notifications.iter().all(|n| n["execution_id"] == first),
        "{notifications:?}"
    );
    let live = stream_events(&stream, Duration::from_secs(2));
    assert!(live.iter().all(|e| e["execution_id"] == first), "{live:?}");

    let (_, admin_events) = public(
        &daemon,
        &daemon.info.token,
        &format!("/events?execution_id={}", second.as_str().expect("id")),
    );
    assert!(
        !admin_events["events"]
            .as_array()
            .expect("events")
            .is_empty(),
        "the second run has events the token must not see"
    );
}
