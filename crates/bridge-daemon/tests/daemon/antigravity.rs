use super::*;

const MISSING: &str = "`agy` was not found in PATH; install Antigravity from https://antigravity.google/product/antigravity-cli";

/// A folder holding the fixture program as `agy`: started without arguments, it stands in for the
/// Antigravity CLI.
fn agy_folder(daemon: &Daemon, name: &str) -> PathBuf {
    let folder = daemon.home.path().join(name);
    std::fs::create_dir_all(&folder).expect("folder");
    let suffix = if cfg!(windows) { ".exe" } else { "" };
    std::fs::copy(
        bridge_fixture::binary_path(),
        folder.join(format!("agy{suffix}")),
    )
    .expect("fixture copied as agy");
    folder
}

/// The built-in profile as it is, `agy` without arguments, looked up in `folder` only.
fn look_for_agy_in(daemon: &Daemon, token: &str, folder: &Path) -> Value {
    let (status, profile) = daemon.call(
        "PUT",
        "/api/v1/agents/antigravity",
        Some(token),
        Some(json!({
            "name": "Antigravity",
            "command": "agy",
            "args": [],
            "env": {"PATH": folder.to_string_lossy()},
        })),
    );
    assert_eq!(status, 200, "{profile}");
    profile
}

fn start(daemon: &Daemon, token: &str, body: Value) -> Value {
    let (status, session) = daemon.call("POST", "/api/v1/sessions", Some(token), Some(body));
    assert_eq!(status, 201, "{session}");
    session
}

fn attach(daemon: &Daemon, token: &str, session: &Value) -> (Socket, Terminal) {
    let path = format!("/ws/v1/sessions/{}", session["id"].as_str().expect("id"));
    let mut socket = connect(daemon, &path, token, None).expect("terminal");
    let mut terminal = Terminal::default();
    terminal.wait_until(&mut socket, "attach", |t| !t.snapshots.is_empty());
    (socket, terminal)
}

fn seen(terminal: &Terminal, text: &str) -> bool {
    terminal.output_text().contains(text)
        || terminal
            .snapshots
            .iter()
            .any(|(_, screen)| String::from_utf8_lossy(screen).contains(text))
}

fn supervision_row(daemon: &Daemon, token: &str, session: &Value) -> Value {
    let (status, overview) = daemon.call("GET", "/api/v1/supervision", Some(token), None);
    assert_eq!(status, 200, "{overview}");
    overview["sessions"]
        .as_array()
        .expect("sessions")
        .iter()
        .find(|row| row["session_id"] == session["id"])
        .expect("the session has a row")
        .clone()
}

fn eventually<T>(what: &str, limit: Duration, mut check: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + limit;
    loop {
        if let Some(found) = check() {
            return found;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// AGY-01, AGY-02, AGY-08: Antigravity is a built-in profile that starts `agy` with nothing added;
/// where `agy` is not installed, the profile and the session say so and where to get it, and an
/// `agy` the project itself holds is not run in its place.
#[test]
fn agy01_agy02_agy08_antigravity_is_built_in_and_a_missing_agy_says_where_to_get_it() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let (status, presets) = daemon.call("GET", "/api/v1/agents/presets", Some(&token), None);
    assert_eq!(status, 200);
    assert_eq!(
        presets[4],
        json!({
            "id": "antigravity",
            "name": "Antigravity",
            "command": "agy",
            "homepage": "https://antigravity.google/product/antigravity-cli",
        })
    );
    let (status, profile) = daemon.call("GET", "/api/v1/agents/antigravity", Some(&token), None);
    assert_eq!(status, 200, "{profile}");
    assert_eq!(profile["command"], "agy");
    assert_eq!(profile["args"], json!([]));
    assert_eq!(profile["env"], json!({}));
    assert_eq!(profile["adapter"], Value::Null);
    assert_eq!(profile["verified"], true);

    let empty = daemon.home.path().join("no-agy");
    std::fs::create_dir_all(&empty).expect("folder");
    let missing = look_for_agy_in(&daemon, &token, &empty);
    assert_eq!(missing["availability"]["status"], "not_found");
    assert_eq!(missing["availability"]["message"], MISSING);

    let project = import_project(&daemon, &token);
    let repo = PathBuf::from(project["path"].as_str().expect("path"));
    let planted = agy_folder(&daemon, "planted");
    for entry in std::fs::read_dir(&planted).expect("planted") {
        let entry = entry.expect("entry");
        std::fs::copy(entry.path(), repo.join(entry.file_name())).expect("planted in the project");
    }
    let failed = start(
        &daemon,
        &token,
        json!({"project_id": project["id"], "profile_id": "antigravity"}),
    );
    assert_eq!(failed["status"], "failed", "{failed}");
    assert_eq!(failed["error"], MISSING);
    assert!(
        !repo.join("agy-fixture.txt").exists(),
        "the project's own agy did not run"
    );
}

/// AGY-09, AGY-11, AGY-12, AGY-13, AGY-14: started from its profile, Antigravity runs in the
/// project's folder in the ordinary terminal: input, output and resizing work, closing the browser
/// leaves it running, its runs and resources are supervised, and its own state stays unknown.
#[test]
fn agy09_agy11_to_agy14_antigravity_runs_in_its_project_like_any_terminal_agent() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let folder = agy_folder(&daemon, "agy-bin");
    let profile = look_for_agy_in(&daemon, &token, &folder);
    assert_eq!(profile["availability"]["status"], "available", "{profile}");
    let project = import_project(&daemon, &token);
    let repo = PathBuf::from(project["path"].as_str().expect("path"));

    let session = start(
        &daemon,
        &token,
        json!({"project_id": project["id"], "profile_id": "antigravity", "cols": 100, "rows": 30}),
    );
    assert_eq!(session["status"], "running", "{session}");
    assert_eq!(session["launch_configuration"]["command"], "agy");
    assert_eq!(session["launch_configuration"]["args"], json!([]));
    let pid = session["process_id"].as_u64().expect("process id");

    let (mut socket, mut terminal) = attach(&daemon, &token, &session);
    terminal.wait_until(&mut socket, "the agent", |t| seen(t, "READY"));
    assert!(
        repo.join("agy-fixture.txt").exists(),
        "agy runs in the project"
    );
    terminal.wait_until(&mut socket, "its size", |t| seen(t, "SIZE 100x30"));
    socket
        .send(Message::Binary(b"h".to_vec().into()))
        .expect("input");
    terminal.wait_until(&mut socket, "the keys", |t| seen(t, "IN 68"));
    socket
        .send(Message::Text(
            json!({"type": "resize", "cols": 90, "rows": 25})
                .to_string()
                .into(),
        ))
        .expect("resize");
    terminal.wait_until(&mut socket, "the new size", |t| seen(t, "SIZE 90x25"));
    drop(socket);

    std::thread::sleep(Duration::from_millis(500));
    let (_, current) = daemon.call(
        "GET",
        &format!("/api/v1/sessions/{}", session["id"].as_str().expect("id")),
        Some(&token),
        None,
    );
    assert_eq!(
        current["status"], "running",
        "the browser left, agy did not"
    );
    assert_eq!(current["process_id"].as_u64(), Some(pid));
    let (mut socket, mut terminal) = attach(&daemon, &token, &session);
    assert!(seen(&terminal, "IN 68"), "the screen is restored");
    socket
        .send(Message::Binary(b"x".to_vec().into()))
        .expect("input");
    terminal.wait_until(&mut socket, "keys after reconnecting", |t| seen(t, "IN 78"));

    let row = eventually("supervised resources", Duration::from_secs(40), || {
        let row = supervision_row(&daemon, &token, &session);
        (row["resources"]["memory_bytes"].as_u64() > Some(0)
            && row["resources"]["cpu_percent"].is_number())
        .then_some(row)
    });
    assert_eq!(row["execution"]["state"], "running");
    assert_eq!(row["execution"]["number"], 1);
    assert_eq!(row["execution"]["program"], "agy");
    assert_eq!(row["agent_state"], "unknown", "no adapter, no agent state");

    let (status, stopped) = daemon.call(
        "POST",
        &format!(
            "/api/v1/sessions/{}/stop",
            session["id"].as_str().expect("id")
        ),
        Some(&token),
        None,
    );
    assert_eq!(status, 200);
    assert_eq!(stopped["status"], "exited", "{stopped}");
    assert!(!bridge_fixture::process_alive(
        u32::try_from(pid).expect("pid")
    ));
}

/// AGY-10: one Antigravity session in the main checkout and another in a working tree each run
/// in their own folder, and what is typed in one never reaches the other.
#[test]
fn agy10_antigravity_runs_in_the_selected_worktree_apart_from_another_session() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let folder = agy_folder(&daemon, "agy-bin");
    look_for_agy_in(&daemon, &token, &folder);
    let project = import_project(&daemon, &token);
    let repo = PathBuf::from(project["path"].as_str().expect("path"));

    let tree = daemon.home.path().join("feature tree");
    let (status, operation) = daemon.call(
        "POST",
        &format!(
            "/api/v1/projects/{}/worktrees",
            project["id"].as_str().expect("id")
        ),
        Some(&token),
        Some(
            json!({"mode": "new_branch", "branch": "feature/agy", "path": tree.to_string_lossy()}),
        ),
    );
    assert_eq!(status, 202, "{operation}");
    let operation_id = operation["id"].as_str().expect("operation").to_owned();
    let finished = eventually("the working tree", WAIT, || {
        let (_, current) = daemon.call(
            "GET",
            &format!("/api/v1/git/operations/{operation_id}"),
            Some(&token),
            None,
        );
        (current["state"] != "running").then_some(current)
    });
    assert_eq!(finished["state"], "succeeded", "{finished}");

    let main = start(
        &daemon,
        &token,
        json!({"project_id": project["id"], "profile_id": "antigravity"}),
    );
    let linked = start(
        &daemon,
        &token,
        json!({
            "project_id": project["id"],
            "worktree_id": finished["worktree_id"],
            "profile_id": "antigravity",
        }),
    );
    assert_eq!(main["status"], "running", "{main}");
    assert_eq!(linked["status"], "running", "{linked}");
    assert_eq!(linked["worktree_id"], finished["worktree_id"]);
    assert_ne!(main["process_id"], linked["process_id"]);

    let (mut main_socket, mut main_terminal) = attach(&daemon, &token, &main);
    let (mut linked_socket, mut linked_terminal) = attach(&daemon, &token, &linked);
    main_terminal.wait_until(&mut main_socket, "the first agent", |t| seen(t, "READY"));
    linked_terminal.wait_until(&mut linked_socket, "the second agent", |t| seen(t, "READY"));
    assert!(repo.join("agy-fixture.txt").exists());
    assert!(tree.join("agy-fixture.txt").exists());
    assert_eq!(
        dunce::canonicalize(
            std::fs::read_to_string(tree.join("agy-fixture.txt"))
                .expect("written")
                .trim()
        )
        .expect("folder"),
        dunce::canonicalize(&tree).expect("tree")
    );

    linked_socket
        .send(Message::Binary(b"w".to_vec().into()))
        .expect("input");
    linked_terminal.wait_until(&mut linked_socket, "the second agent's keys", |t| {
        seen(t, "IN 77")
    });
    main_socket
        .send(Message::Binary(b"m".to_vec().into()))
        .expect("input");
    main_terminal.wait_until(&mut main_socket, "the first agent's keys", |t| {
        seen(t, "IN 6d")
    });
    std::thread::sleep(Duration::from_millis(300));
    main_terminal.pump(&mut main_socket);
    linked_terminal.pump(&mut linked_socket);
    assert!(!seen(&main_terminal, "IN 77"));
    assert!(!seen(&linked_terminal, "IN 6d"));
}
