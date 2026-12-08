use super::*;

fn git_in(dir: &Path, args: &[&str]) -> String {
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
            "-c",
            "core.autocrlf=false",
        ])
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .expect("git runs");
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn canonical(path: &Path) -> String {
    dunce::canonicalize(path)
        .expect("path exists")
        .to_string_lossy()
        .into_owned()
}

fn commit_file(dir: &Path, name: &str, content: &str, message: &str) -> String {
    std::fs::write(dir.join(name), content).expect("file written");
    git_in(dir, &["add", "--", name]);
    git_in(dir, &["commit", "--quiet", "-m", message]);
    git_in(dir, &["rev-parse", "HEAD"])
}

fn project_at(daemon: &Daemon, token: &str, path: &Path) -> Value {
    let (status, project) = daemon.call(
        "POST",
        "/api/v1/projects",
        Some(token),
        Some(json!({"path": path.to_string_lossy()})),
    );
    assert_eq!(status, 201, "{project}");
    project
}

fn worktrees(daemon: &Daemon, token: &str, project: &Value) -> Value {
    let (status, view) = daemon.call(
        "GET",
        &format!(
            "/api/v1/projects/{}/worktrees",
            project["id"].as_str().expect("id")
        ),
        Some(token),
        None,
    );
    assert_eq!(status, 200, "{view}");
    view
}

fn tracked<'a>(view: &'a Value, path: &str) -> &'a Value {
    view["worktrees"]
        .as_array()
        .expect("worktrees")
        .iter()
        .find(|worktree| worktree["path"] == path)
        .unwrap_or_else(|| panic!("{path} is not tracked: {view}"))
}

fn wait_for<T>(what: &str, mut check: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + WAIT;
    loop {
        if let Some(value) = check() {
            return value;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn finished(daemon: &Daemon, token: &str, operation: &Value) -> Value {
    let id = operation["id"].as_str().expect("operation id").to_owned();
    wait_for("the Git operation", || {
        let (status, current) = daemon.call(
            "GET",
            &format!("/api/v1/git/operations/{id}"),
            Some(token),
            None,
        );
        assert_eq!(status, 200, "{current}");
        (current["state"] != "running").then_some(current)
    })
}

fn create_worktree(daemon: &Daemon, token: &str, project: &Value, body: Value) -> Value {
    let (status, operation) = daemon.call(
        "POST",
        &format!(
            "/api/v1/projects/{}/worktrees",
            project["id"].as_str().expect("id")
        ),
        Some(token),
        Some(body),
    );
    assert_eq!(status, 202, "{operation}");
    finished(daemon, token, &operation)
}

fn new_worktree(daemon: &Daemon, token: &str, project: &Value, branch: &str, path: &Path) -> Value {
    let operation = create_worktree(
        daemon,
        token,
        project,
        json!({"mode": "new_branch", "branch": branch, "path": path.to_string_lossy()}),
    );
    assert_eq!(operation["state"], "succeeded", "{operation}");
    let (status, worktree) = daemon.call(
        "GET",
        &format!(
            "/api/v1/worktrees/{}",
            operation["worktree_id"].as_str().expect("worktree id")
        ),
        Some(token),
        None,
    );
    assert_eq!(status, 200, "{worktree}");
    worktree
}

fn removal(daemon: &Daemon, token: &str, worktree: &Value) -> Value {
    let (status, check) = daemon.call(
        "GET",
        &format!(
            "/api/v1/worktrees/{}/removal",
            worktree["id"].as_str().expect("id")
        ),
        Some(token),
        None,
    );
    assert_eq!(status, 200, "{check}");
    check
}

fn remove(daemon: &Daemon, token: &str, worktree: &Value, check: &Value) -> Value {
    let (status, operation) = daemon.call(
        "POST",
        &format!(
            "/api/v1/worktrees/{}/remove",
            worktree["id"].as_str().expect("id")
        ),
        Some(token),
        Some(json!({"path": check["path"], "head": check["head"]})),
    );
    assert_eq!(status, 202, "{operation}");
    finished(daemon, token, &operation)
}

fn session_in(
    daemon: &Daemon,
    token: &str,
    project: &Value,
    worktree: &Value,
    profile: &str,
) -> (u16, Value) {
    daemon.call(
        "POST",
        "/api/v1/sessions",
        Some(token),
        Some(json!({
            "project_id": project["id"],
            "worktree_id": worktree["id"],
            "profile_id": profile,
            "cols": 100,
            "rows": 30
        })),
    )
}

fn status_of(daemon: &Daemon, token: &str, worktree: &Value) -> Value {
    let (status, view) = daemon.call(
        "GET",
        &format!(
            "/api/v1/worktrees/{}/status?refresh=true",
            worktree["id"].as_str().expect("id")
        ),
        Some(token),
        None,
    );
    assert_eq!(status, 200, "{view}");
    view
}

#[test]
fn g01_to_g05_identity_discovery_creation_and_branch_conflicts() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let root = daemon.home.path();
    let main = git_repository(root, "main repo");
    let first = root.join("linked one");
    let second = root.join("linked two");
    git_in(
        &main,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "one",
            first.to_str().unwrap(),
        ],
    );
    git_in(
        &main,
        &[
            "worktree",
            "add",
            "--quiet",
            "--detach",
            second.to_str().unwrap(),
        ],
    );
    let project = project_at(&daemon, &token, &main);
    assert!(project["repository_id"].is_string(), "{project}");

    let view = worktrees(&daemon, &token, &project);
    let repository = view["repository"]["id"].clone();
    assert_eq!(repository, project["repository_id"]);
    assert_eq!(view["worktrees"].as_array().unwrap().len(), 1);
    let home = tracked(&view, &canonical(&main));
    assert_eq!(home["main"], true);
    assert_eq!(home["home"], true);
    assert_eq!(home["origin"], "imported");
    assert_eq!(home["branch"], "main");
    let discovered = view["discovered"].as_array().unwrap();
    assert_eq!(discovered.len(), 2, "{view}");
    let head_before = git_in(&first, &["rev-parse", "HEAD"]);
    for path in [&first, &second] {
        let (status, imported) = daemon.call(
            "POST",
            &format!(
                "/api/v1/projects/{}/worktrees/import",
                project["id"].as_str().unwrap()
            ),
            Some(&token),
            Some(json!({"path": path.to_string_lossy()})),
        );
        assert_eq!(status, 201, "{imported}");
        assert_eq!(imported["origin"], "imported");
        assert_eq!(imported["repository_id"], repository);
        assert_eq!(imported["state"], "available");
    }
    assert_eq!(git_in(&first, &["rev-parse", "HEAD"]), head_before);
    assert_eq!(git_in(&first, &["status", "--porcelain"]), "");
    let view = worktrees(&daemon, &token, &project);
    assert_eq!(view["worktrees"].as_array().unwrap().len(), 3);
    assert!(view["discovered"].as_array().unwrap().is_empty());
    assert_eq!(tracked(&view, &canonical(&second))["detached"], true);
    let (status, again) = daemon.call(
        "POST",
        &format!(
            "/api/v1/projects/{}/worktrees/import",
            project["id"].as_str().unwrap()
        ),
        Some(&token),
        Some(json!({"path": first.to_string_lossy()})),
    );
    assert_eq!(
        (status, again["error"]["code"].as_str()),
        (409, Some("worktree_tracked"))
    );

    let origin = git_repository(root, "origin");
    let clones: Vec<Value> = ["clone-a", "clone-b"]
        .iter()
        .map(|name| {
            let path = root.join(name);
            git_in(
                root,
                &[
                    "clone",
                    "--quiet",
                    origin.to_str().unwrap(),
                    path.to_str().unwrap(),
                ],
            );
            project_at(&daemon, &token, &path)
        })
        .collect();
    assert_ne!(clones[0]["repository_id"], clones[1]["repository_id"]);
    assert_ne!(clones[0]["repository_id"], repository);

    let start = git_in(&main, &["rev-parse", "HEAD"]);
    let destination = root.join("trees").join("feature api");
    let (status, plan) = daemon.call(
        "POST",
        &format!(
            "/api/v1/projects/{}/worktrees/plan",
            project["id"].as_str().unwrap()
        ),
        Some(&token),
        Some(json!({"mode": "new_branch", "branch": "feature/api"})),
    );
    assert_eq!(status, 200, "{plan}");
    assert_eq!(plan["default_path"], true);
    assert_eq!(plan["start_oid"], start);
    let suggested = PathBuf::from(plan["path"].as_str().unwrap());
    assert!(
        suggested.ends_with(Path::new("main repo.worktrees").join("feature-api")),
        "{plan}"
    );
    assert!(!suggested.exists(), "planning creates nothing");
    let created = new_worktree(&daemon, &token, &project, "feature/api", &destination);
    assert_eq!(created["origin"], "managed");
    assert_eq!(created["branch"], "feature/api");
    assert_eq!(created["head"], start);
    assert_eq!(created["path"], canonical(&destination));
    assert_eq!(created["repository_id"], repository);
    assert_eq!(
        git_in(&destination, &["symbolic-ref", "--short", "HEAD"]),
        "feature/api"
    );
}

#[test]
fn g05_branches_in_use_or_existing_are_refused_without_changes() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let root = daemon.home.path();
    let main = git_repository(root, "repo");
    let other = root.join("other");
    git_in(
        &main,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "taken",
            other.to_str().unwrap(),
        ],
    );
    git_in(&main, &["branch", "free"]);
    let project = project_at(&daemon, &token, &main);
    let before = git_in(&main, &["worktree", "list", "--porcelain"]);
    let refs_before = git_in(&main, &["for-each-ref"]);
    for (body, code) in [
        (
            json!({"mode": "existing_branch", "branch": "taken"}),
            "branch_in_use",
        ),
        (
            json!({"mode": "existing_branch", "branch": "main"}),
            "branch_in_use",
        ),
        (
            json!({"mode": "new_branch", "branch": "free"}),
            "branch_exists",
        ),
        (
            json!({"mode": "new_branch", "branch": "--force"}),
            "invalid_branch",
        ),
        (
            json!({"mode": "new_branch", "branch": "bad..name"}),
            "invalid_branch",
        ),
        (
            json!({"mode": "existing_branch", "branch": "missing"}),
            "unknown_reference",
        ),
        (
            json!({"mode": "detached", "start": "--all"}),
            "invalid_reference",
        ),
        (
            json!({"mode": "new_branch", "branch": "x", "path": "relative/path"}),
            "unsafe_destination",
        ),
        (
            json!({"mode": "new_branch", "branch": "x", "path": main.join("inside").to_string_lossy()}),
            "unsafe_destination",
        ),
        (
            json!({"mode": "new_branch", "branch": "x", "path": main.join(".git").join("x").to_string_lossy()}),
            "unsafe_destination",
        ),
        (
            json!({"mode": "new_branch", "branch": "x", "path": daemon.home.path().join("data").join("x").to_string_lossy()}),
            "unsafe_destination",
        ),
    ] {
        let (status, error) = daemon.call(
            "POST",
            &format!(
                "/api/v1/projects/{}/worktrees",
                project["id"].as_str().unwrap()
            ),
            Some(&token),
            Some(body.clone()),
        );
        assert!(status >= 400, "{body} was accepted: {error}");
        assert_eq!(error["error"]["code"], code, "{body}: {error}");
    }
    let occupied = root.join("occupied");
    std::fs::create_dir(&occupied).unwrap();
    std::fs::write(occupied.join("keep.txt"), "mine").unwrap();
    let (status, error) = daemon.call(
        "POST",
        &format!(
            "/api/v1/projects/{}/worktrees",
            project["id"].as_str().unwrap()
        ),
        Some(&token),
        Some(json!({"mode": "new_branch", "branch": "y", "path": occupied.to_string_lossy()})),
    );
    assert_eq!(
        (status, error["error"]["code"].as_str()),
        (422, Some("unsafe_destination"))
    );
    assert_eq!(
        std::fs::read_to_string(occupied.join("keep.txt")).unwrap(),
        "mine"
    );
    assert_eq!(git_in(&main, &["worktree", "list", "--porcelain"]), before);
    assert_eq!(git_in(&main, &["for-each-ref"]), refs_before);
}

#[test]
fn g06_g10_g14_sessions_run_in_their_own_worktree_and_protect_it() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let root = daemon.home.path();
    fixture_profile(&daemon, &token, "writer", &["write-cwd", "notes.txt"]);
    fixture_profile(&daemon, &token, "lines", &["lines"]);
    let main = git_repository(root, "repo");
    let project = project_at(&daemon, &token, &main);
    let home = tracked(&worktrees(&daemon, &token, &project), &canonical(&main)).clone();
    let left = new_worktree(&daemon, &token, &project, "left", &root.join("left"));
    let right = new_worktree(&daemon, &token, &project, "right", &root.join("right"));

    let mut sessions = Vec::new();
    for worktree in [&home, &left, &right] {
        let (status, session) = session_in(&daemon, &token, &project, worktree, "writer");
        assert_eq!(status, 201, "{session}");
        assert_eq!(session["worktree_id"], worktree["id"]);
        assert_eq!(session["cwd"], worktree["path"]);
        sessions.push(session);
    }
    let paths: Vec<PathBuf> = [&home, &left, &right]
        .iter()
        .map(|worktree| PathBuf::from(worktree["path"].as_str().unwrap()).join("notes.txt"))
        .collect();
    for (path, worktree) in paths.iter().zip([&home, &left, &right]) {
        // The file exists before the fixture has written its line.
        let content = wait_for("the agent's file", || {
            std::fs::read_to_string(path)
                .ok()
                .filter(|content| content.ends_with('\n'))
        });
        assert_eq!(
            content.trim(),
            format!("written in {}", worktree["path"].as_str().unwrap())
        );
    }
    let contents: std::collections::HashSet<String> = paths
        .iter()
        .map(|path| std::fs::read_to_string(path).unwrap())
        .collect();
    assert_eq!(contents.len(), 3, "each worktree has its own file");

    let check = removal(&daemon, &token, &left);
    assert_eq!(check["allowed"], false);
    assert_eq!(check["blockers"][0]["code"], "active_sessions", "{check}");
    let operation = remove(&daemon, &token, &left, &check);
    assert_eq!(operation["state"], "failed");
    assert_eq!(operation["error_code"], "active_sessions", "{operation}");
    assert!(PathBuf::from(left["path"].as_str().unwrap()).is_dir());
    let (_, session) = daemon.call(
        "GET",
        &format!("/api/v1/sessions/{}", sessions[1]["id"].as_str().unwrap()),
        Some(&token),
        None,
    );
    assert_eq!(session["status"], "running", "the agent keeps running");
    let (status, switched) = daemon.call(
        "POST",
        &format!(
            "/api/v1/worktrees/{}/switch-branch",
            left["id"].as_str().unwrap()
        ),
        Some(&token),
        Some(json!({"branch": "right"})),
    );
    assert_eq!(status, 202);
    let switched = finished(&daemon, &token, &switched);
    assert_eq!(switched["error_code"], "active_sessions", "{switched}");

    for round in 0..4 {
        let target = new_worktree(
            &daemon,
            &token,
            &project,
            &format!("race-{round}"),
            &root.join(format!("race-{round}")),
        );
        let check = removal(&daemon, &token, &target);
        assert_eq!(check["allowed"], true, "{check}");
        let (removal_result, launch) = std::thread::scope(|scope| {
            let removing = scope.spawn(|| remove(&daemon, &token, &target, &check));
            let launching = scope.spawn(|| session_in(&daemon, &token, &project, &target, "lines"));
            (removing.join().unwrap(), launching.join().unwrap())
        });
        let directory = PathBuf::from(target["path"].as_str().unwrap());
        match (removal_result["state"].as_str(), launch.0) {
            (Some("succeeded"), 201) => {
                let (_, session) = daemon.call(
                    "GET",
                    &format!("/api/v1/sessions/{}", launch.1["id"].as_str().unwrap()),
                    Some(&token),
                    None,
                );
                assert_ne!(session["status"], "running", "round {round}: {session}");
                assert!(!directory.exists());
            }
            (Some("succeeded"), _) => assert!(!directory.exists()),
            (Some("failed"), 201) => {
                assert_eq!(
                    removal_result["error_code"], "active_sessions",
                    "{removal_result}"
                );
                assert!(directory.is_dir());
                let id = launch.1["id"].as_str().unwrap();
                daemon.call(
                    "POST",
                    &format!("/api/v1/sessions/{id}/stop"),
                    Some(&token),
                    None,
                );
            }
            other => panic!(
                "round {round}: unexpected outcome {other:?}: {removal_result} {}",
                launch.1
            ),
        }
    }
}

#[test]
fn g07_external_changes_are_announced_without_a_restart() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let main = git_repository(daemon.home.path(), "repo");
    let project = project_at(&daemon, &token, &main);
    let home = tracked(&worktrees(&daemon, &token, &project), &canonical(&main)).clone();
    let before = status_of(&daemon, &token, &home);
    assert_eq!(before["entries"].as_array().unwrap().len(), 0);
    let mut socket = connect(&daemon, "/ws/v1/events", &token, None).expect("events");
    let mut events = Terminal::default();

    std::fs::write(main.join("README.md"), "edited outside\n").unwrap();
    let edited = status_of(&daemon, &token, &home);
    assert_eq!(edited["entries"][0]["path"], "README.md");
    assert_eq!(edited["entries"][0]["unstaged"], true);
    assert_eq!(edited["entries"][0]["added"], 1);

    let commit = commit_file(&main, "README.md", "committed outside\n", "external commit");
    events.wait_until(&mut socket, "a status change", |events| {
        events.messages.iter().any(|message| {
            message["type"] == "git_status_changed" && message["worktree_id"] == home["id"]
        })
    });
    let after = status_of(&daemon, &token, &home);
    assert_eq!(after["oid"], commit);
    assert!(after["entries"].as_array().unwrap().is_empty());

    git_in(&main, &["branch", "made-outside"]);
    events.wait_until(&mut socket, "a repository change", |events| {
        events.messages.iter().any(|message| {
            message["type"] == "repository_updated"
                && message["repository_id"] == project["repository_id"]
        })
    });
    let (_, branches) = daemon.call(
        "GET",
        &format!(
            "/api/v1/repositories/{}/branches",
            project["repository_id"].as_str().unwrap()
        ),
        Some(&token),
        None,
    );
    assert!(
        branches["references"]
            .as_array()
            .unwrap()
            .iter()
            .any(|reference| reference["short"] == "made-outside")
    );
    close_gracefully(&mut socket);
}

#[test]
fn g07_files_written_by_a_session_invalidate_the_status() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "writer", &["write-cwd", "notes.txt"]);
    let main = git_repository(daemon.home.path(), "repo");
    let project = project_at(&daemon, &token, &main);
    let linked = new_worktree(
        &daemon,
        &token,
        &project,
        "feature/notes",
        &daemon.home.path().join("notes"),
    );
    let cached = |daemon: &Daemon| {
        let (status, view) = daemon.call(
            "GET",
            &format!(
                "/api/v1/worktrees/{}/status",
                linked["id"].as_str().unwrap()
            ),
            Some(&token),
            None,
        );
        assert_eq!(status, 200, "{view}");
        view
    };
    assert!(cached(&daemon)["entries"].as_array().unwrap().is_empty());
    let mut socket = connect(&daemon, "/ws/v1/events", &token, None).expect("events");
    let mut events = Terminal::default();

    let (status, session) = session_in(&daemon, &token, &project, &linked, "writer");
    assert_eq!(status, 201, "{session}");
    events.wait_until(
        &mut socket,
        "a status change after the session wrote",
        |events| {
            events.messages.iter().any(|message| {
                message["type"] == "git_status_changed" && message["worktree_id"] == linked["id"]
            })
        },
    );
    let after = cached(&daemon);
    assert_eq!(after["entries"][0]["path"], "notes.txt", "{after}");
    assert_eq!(after["entries"][0]["kind"], "untracked");
    assert!(!main.join("notes.txt").exists());
    close_gracefully(&mut socket);
}

#[cfg(windows)]
#[test]
fn g08_a_folder_held_open_by_another_program_is_reported_and_kept() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let main = git_repository(daemon.home.path(), "repo");
    let project = project_at(&daemon, &token, &main);
    let target = daemon.home.path().join("held");
    let linked = new_worktree(&daemon, &token, &project, "feature/held", &target);
    std::fs::create_dir(target.join("inside")).unwrap();
    let mut holder = std::process::Command::new(bridge_fixture::binary_path())
        .args(["sleep", "60"])
        .current_dir(target.join("inside"))
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();

    let check = removal(&daemon, &token, &linked);
    assert_eq!(check["allowed"], true, "{check}");
    let operation = remove(&daemon, &token, &linked, &check);
    holder.kill().unwrap();
    holder.wait().unwrap();
    assert_eq!(operation["state"], "failed", "{operation}");
    assert_eq!(operation["error_code"], "removal_incomplete", "{operation}");
    assert!(target.exists());
    let after = worktrees(&daemon, &token, &project);
    let kept = after["worktrees"]
        .as_array()
        .unwrap()
        .iter()
        .find(|worktree| worktree["id"] == linked["id"])
        .expect("the working tree is still tracked");
    assert_eq!(kept["state"], "unlisted", "{kept}");
    assert_eq!(removal(&daemon, &token, &linked)["forgettable"], true);
    assert_eq!(
        git_in(&main, &["branch", "--list", "feature/held"]).trim(),
        "feature/held"
    );

    std::fs::remove_dir_all(&target).unwrap();
    let (status, body) = daemon.call(
        "POST",
        &format!(
            "/api/v1/worktrees/{}/forget",
            linked["id"].as_str().unwrap()
        ),
        Some(&token),
        None,
    );
    assert_eq!(status, 204, "{body}");
}

#[test]
fn g08_working_trees_that_declare_submodules_are_not_removed() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let main = git_repository(daemon.home.path(), "repo");
    let project = project_at(&daemon, &token, &main);
    let target = daemon.home.path().join("modules");
    let linked = new_worktree(&daemon, &token, &project, "feature/modules", &target);
    commit_file(
        &target,
        ".gitmodules",
        "[submodule \"lib\"]\n\tpath = lib\n\turl = ../lib\n",
        "declare a submodule",
    );
    let check = removal(&daemon, &token, &linked);
    let codes: Vec<&str> = check["blockers"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|blocker| blocker["code"].as_str())
        .collect();
    assert_eq!(check["allowed"], false, "{check}");
    assert_eq!(codes, ["submodules"], "{check}");
    assert!(target.join(".gitmodules").exists());
}

#[test]
fn g08_g09_g22_removal_keeps_user_files_branches_and_history() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let root = daemon.home.path();
    fixture_profile(&daemon, &token, "quick", &["exit", "0"]);
    fixture_profile(&daemon, &token, "lines", &["lines"]);
    let main = git_repository(root, "repo");
    std::fs::write(main.join(".gitignore"), "build/\n").unwrap();
    git_in(&main, &["add", ".gitignore"]);
    git_in(&main, &["commit", "--quiet", "-m", "ignore build output"]);
    let project = project_at(&daemon, &token, &main);
    let home = tracked(&worktrees(&daemon, &token, &project), &canonical(&main)).clone();
    let tree = new_worktree(&daemon, &token, &project, "work", &root.join("work"));
    let path = PathBuf::from(tree["path"].as_str().unwrap());
    let (status, session) = session_in(&daemon, &token, &project, &tree, "quick");
    assert_eq!(status, 201, "{session}");
    let session_id = session["id"].as_str().unwrap().to_owned();
    wait_for("the session to exit", || {
        let (_, session) = daemon.call(
            "GET",
            &format!("/api/v1/sessions/{session_id}"),
            Some(&token),
            None,
        );
        (session["status"] == "exited").then_some(())
    });

    for (name, content, code) in [
        ("README.md", "changed\n", "unstaged_changes"),
        ("untracked.txt", "draft\n", "untracked_files"),
        ("build/output.bin", "artifact", "ignored_files"),
    ] {
        let file = path.join(name);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, content).unwrap();
        let check = removal(&daemon, &token, &tree);
        assert_eq!(check["allowed"], false, "{check}");
        assert!(
            check["blockers"]
                .as_array()
                .unwrap()
                .iter()
                .any(|blocker| blocker["code"] == code),
            "{check}"
        );
        let operation = remove(&daemon, &token, &tree, &check);
        assert_eq!(operation["state"], "failed");
        assert_eq!(operation["error_code"], "dirty_worktree", "{operation}");
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            content,
            "{name} was kept"
        );
        if name == "README.md" {
            git_in(&path, &["checkout", "--", "README.md"]);
        } else {
            std::fs::remove_file(&file).unwrap();
        }
    }
    std::fs::remove_dir(path.join("build")).unwrap();
    let staged_file = path.join("staged.txt");
    std::fs::write(&staged_file, "staged\n").unwrap();
    git_in(&path, &["add", "staged.txt"]);
    let check = removal(&daemon, &token, &tree);
    assert!(
        check["blockers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|blocker| blocker["code"] == "staged_changes"),
        "{check}"
    );
    git_in(&path, &["rm", "--quiet", "--cached", "staged.txt"]);
    std::fs::remove_file(&staged_file).unwrap();

    let check = removal(&daemon, &token, &tree);
    assert_eq!(check["allowed"], true, "{check}");
    let mut stale = check.clone();
    stale["head"] = json!("0000000000000000000000000000000000000000");
    let operation = remove(&daemon, &token, &tree, &stale);
    assert_eq!(operation["error_code"], "operation_conflict", "{operation}");
    assert!(path.is_dir());
    let operation = remove(&daemon, &token, &tree, &check);
    assert_eq!(operation["state"], "succeeded", "{operation}");
    assert!(!path.exists());
    assert_eq!(
        git_in(&main, &["rev-parse", "--verify", "refs/heads/work"]).len(),
        40
    );
    let (status, kept) = daemon.call(
        "GET",
        &format!("/api/v1/sessions/{session_id}"),
        Some(&token),
        None,
    );
    assert_eq!(status, 200);
    assert_eq!(kept["worktree_id"], tree["id"]);
    assert_eq!(kept["cwd"], tree["path"]);
    let (status, refused) = daemon.call(
        "POST",
        &format!("/api/v1/sessions/{session_id}/restart"),
        Some(&token),
        None,
    );
    assert_eq!(
        (status, refused["error"]["code"].as_str()),
        (409, Some("worktree_unavailable"))
    );
    let (status, moved) = daemon.call(
        "POST",
        &format!(
            "/api/v1/sessions/{session_id}/restart?worktree_id={}",
            home["id"].as_str().unwrap()
        ),
        Some(&token),
        None,
    );
    assert_eq!(status, 200, "{moved}");
    assert_eq!(moved["cwd"], home["path"]);
    assert_eq!(moved["worktree_id"], home["id"]);

    let (status, error) = daemon.call(
        "POST",
        &format!("/api/v1/worktrees/{}/remove", home["id"].as_str().unwrap()),
        Some(&token),
        Some(json!({"path": home["path"], "head": null})),
    );
    assert_eq!(
        (status, error["error"]["code"].as_str()),
        (409, Some("not_managed"))
    );
    let home_check = removal(&daemon, &token, &home);
    let codes: Vec<&str> = home_check["blockers"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|blocker| blocker["code"].as_str())
        .collect();
    assert!(
        codes.contains(&"main_worktree") && codes.contains(&"project_folder"),
        "{home_check}"
    );

    let external = root.join("external");
    git_in(
        &main,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "outside",
            external.to_str().unwrap(),
        ],
    );
    std::fs::write(external.join("draft.txt"), "keep me\n").unwrap();
    let (status, imported) = daemon.call(
        "POST",
        &format!(
            "/api/v1/projects/{}/worktrees/import",
            project["id"].as_str().unwrap()
        ),
        Some(&token),
        Some(json!({"path": external.to_string_lossy()})),
    );
    assert_eq!(status, 201, "{imported}");
    let (status, error) = daemon.call(
        "POST",
        &format!(
            "/api/v1/worktrees/{}/remove",
            imported["id"].as_str().unwrap()
        ),
        Some(&token),
        Some(json!({"path": imported["path"], "head": imported["head"]})),
    );
    assert_eq!(
        (status, error["error"]["code"].as_str()),
        (409, Some("not_managed"))
    );
    let (status, _) = daemon.call(
        "POST",
        &format!(
            "/api/v1/worktrees/{}/forget",
            imported["id"].as_str().unwrap()
        ),
        Some(&token),
        None,
    );
    assert_eq!(status, 204);
    assert_eq!(
        std::fs::read_to_string(external.join("draft.txt")).unwrap(),
        "keep me\n"
    );
    assert!(git_in(&main, &["worktree", "list"]).contains("outside"));
    let view = worktrees(&daemon, &token, &project);
    assert!(
        view["discovered"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["path"] == canonical(&external))
    );

    let managed = new_worktree(&daemon, &token, &project, "kept", &root.join("kept"));
    let (status, error) = daemon.call(
        "POST",
        &format!(
            "/api/v1/worktrees/{}/forget",
            managed["id"].as_str().unwrap()
        ),
        Some(&token),
        None,
    );
    assert_eq!(
        (status, error["error"]["code"].as_str()),
        (409, Some("forget_refused"))
    );
}

#[test]
fn g11_branches_switch_only_in_clean_inactive_worktrees() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let root = daemon.home.path();
    fixture_profile(&daemon, &token, "lines", &["lines"]);
    let main = git_repository(root, "repo");
    let project = project_at(&daemon, &token, &main);
    let repository = project["repository_id"].as_str().unwrap().to_owned();
    let tree = new_worktree(&daemon, &token, &project, "feature-a", &root.join("tree"));
    let path = PathBuf::from(tree["path"].as_str().unwrap());
    let (status, created) = daemon.call(
        "POST",
        &format!("/api/v1/repositories/{repository}/branches"),
        Some(&token),
        Some(json!({"name": "feature-b", "start": "main"})),
    );
    assert_eq!(status, 201, "{created}");
    let (status, error) = daemon.call(
        "POST",
        &format!("/api/v1/repositories/{repository}/branches"),
        Some(&token),
        Some(json!({"name": "feature-b", "start": "main"})),
    );
    assert_eq!(
        (status, error["error"]["code"].as_str()),
        (409, Some("branch_exists"))
    );
    let (_, branches) = daemon.call(
        "GET",
        &format!("/api/v1/repositories/{repository}/branches"),
        Some(&token),
        None,
    );
    let find = |name: &str| {
        branches["references"]
            .as_array()
            .unwrap()
            .iter()
            .find(|reference| reference["short"] == name)
            .cloned()
            .unwrap()
    };
    assert_eq!(find("feature-a")["worktree_id"], tree["id"]);
    assert_eq!(find("feature-b")["worktree_id"], Value::Null);

    let switch = |branch: &str| {
        let (status, operation) = daemon.call(
            "POST",
            &format!(
                "/api/v1/worktrees/{}/switch-branch",
                tree["id"].as_str().unwrap()
            ),
            Some(&token),
            Some(json!({"branch": branch})),
        );
        if status == 202 {
            finished(&daemon, &token, &operation)
        } else {
            operation
        }
    };
    std::fs::write(path.join("README.md"), "dirty\n").unwrap();
    assert_eq!(switch("feature-b")["error_code"], "dirty_worktree");
    assert_eq!(
        std::fs::read_to_string(path.join("README.md")).unwrap(),
        "dirty\n"
    );
    git_in(&path, &["checkout", "--", "README.md"]);
    std::fs::write(path.join("new.txt"), "untracked\n").unwrap();
    assert_eq!(switch("feature-b")["error_code"], "dirty_worktree");
    std::fs::remove_file(path.join("new.txt")).unwrap();
    assert_eq!(switch("main")["error_code"], "branch_in_use");
    assert_eq!(switch("missing")["error_code"], "unknown_reference");
    assert_eq!(switch("-x")["error"]["code"], "invalid_branch");

    let (status, session) = session_in(&daemon, &token, &project, &tree, "lines");
    assert_eq!(status, 201, "{session}");
    assert_eq!(switch("feature-b")["error_code"], "active_sessions");
    let id = session["id"].as_str().unwrap();
    daemon.call(
        "POST",
        &format!("/api/v1/sessions/{id}/stop"),
        Some(&token),
        None,
    );
    wait_for("the session to stop", || {
        let (_, session) =
            daemon.call("GET", &format!("/api/v1/sessions/{id}"), Some(&token), None);
        (session["status"] != "running" && session["status"] != "stopping").then_some(())
    });
    let done = switch("feature-b");
    assert_eq!(done["state"], "succeeded", "{done}");
    assert_eq!(
        git_in(&path, &["symbolic-ref", "--short", "HEAD"]),
        "feature-b"
    );
    let (_, session) = daemon.call("GET", &format!("/api/v1/sessions/{id}"), Some(&token), None);
    assert_eq!(
        session["cwd"], tree["path"],
        "a stopped session keeps its directory"
    );
}

#[test]
fn g12_missing_and_moved_worktrees_keep_their_sessions() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let root = daemon.home.path();
    fixture_profile(&daemon, &token, "quick", &["exit", "0"]);
    let main = git_repository(root, "repo");
    let project = project_at(&daemon, &token, &main);
    let gone = new_worktree(&daemon, &token, &project, "gone", &root.join("gone"));
    let (status, session) = session_in(&daemon, &token, &project, &gone, "quick");
    assert_eq!(status, 201);
    let session_id = session["id"].as_str().unwrap().to_owned();
    wait_for("the session to exit", || {
        let (_, session) = daemon.call(
            "GET",
            &format!("/api/v1/sessions/{session_id}"),
            Some(&token),
            None,
        );
        (session["status"] == "exited").then_some(())
    });
    std::fs::remove_dir_all(gone["path"].as_str().unwrap()).unwrap();
    let view = worktrees(&daemon, &token, &project);
    let missing = tracked(&view, gone["path"].as_str().unwrap());
    assert_eq!(missing["state"], "missing", "{view}");
    assert_eq!(missing["sessions"], 1);
    assert_eq!(missing["moved_to"], Value::Null);
    let (status, restarted) = daemon.call(
        "POST",
        &format!("/api/v1/sessions/{session_id}/restart"),
        Some(&token),
        None,
    );
    assert_eq!(status, 200);
    assert_eq!(restarted["status"], "failed");
    assert!(
        restarted["error"]
            .as_str()
            .unwrap()
            .contains("does not exist")
    );
    assert_eq!(
        restarted["cwd"], gone["path"],
        "the directory is never guessed"
    );
    let check = removal(&daemon, &token, &gone);
    assert_eq!(check["forgettable"], true, "{check}");

    let moving = new_worktree(&daemon, &token, &project, "moving", &root.join("moving"));
    let target = root.join("moved here");
    git_in(
        &main,
        &[
            "worktree",
            "move",
            moving["path"].as_str().unwrap(),
            target.to_str().unwrap(),
        ],
    );
    let view = worktrees(&daemon, &token, &project);
    let moved = tracked(&view, moving["path"].as_str().unwrap());
    assert_eq!(moved["state"], "missing");
    assert_eq!(moved["moved_to"], canonical(&target), "{view}");
    let (status, decoy) = daemon.call(
        "POST",
        &format!(
            "/api/v1/worktrees/{}/relocate",
            moving["id"].as_str().unwrap()
        ),
        Some(&token),
        Some(json!({"path": main.to_string_lossy()})),
    );
    assert_eq!(
        (status, decoy["error"]["code"].as_str()),
        (422, Some("not_the_same_worktree"))
    );
    let (status, relocated) = daemon.call(
        "POST",
        &format!(
            "/api/v1/worktrees/{}/relocate",
            moving["id"].as_str().unwrap()
        ),
        Some(&token),
        Some(json!({"path": target.to_string_lossy()})),
    );
    assert_eq!(status, 200, "{relocated}");
    assert_eq!(relocated["state"], "available");
    assert_eq!(relocated["path"], canonical(&target));
    assert_eq!(relocated["origin"], "managed");
}

#[test]
fn g13_concurrent_creations_of_one_branch_stay_consistent() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let root = daemon.home.path();
    let main = git_repository(root, "repo");
    let project = project_at(&daemon, &token, &main);
    let results: Vec<(u16, Value)> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..4)
            .map(|index| {
                let daemon = &daemon;
                let token = &token;
                let project = &project;
                scope.spawn(move || {
                    daemon.call(
                        "POST",
                        &format!(
                            "/api/v1/projects/{}/worktrees",
                            project["id"].as_str().unwrap()
                        ),
                        Some(token),
                        Some(json!({
                            "mode": "new_branch",
                            "branch": "same",
                            "path": root.join(format!("same-{index}")).to_string_lossy()
                        })),
                    )
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect()
    });
    let mut succeeded = 0;
    for (status, body) in results {
        if status == 202 {
            let operation = finished(&daemon, &token, &body);
            if operation["state"] == "succeeded" {
                succeeded += 1;
            } else {
                assert_eq!(operation["error_code"], "branch_exists", "{operation}");
            }
        } else {
            assert_eq!(body["error"]["code"], "branch_exists", "{body}");
        }
    }
    assert_eq!(succeeded, 1);
    let listed = git_in(&main, &["worktree", "list", "--porcelain"]);
    assert_eq!(
        listed.matches("branch refs/heads/same").count(),
        1,
        "{listed}"
    );
    let created: Vec<PathBuf> = (0..4)
        .map(|index| root.join(format!("same-{index}")))
        .filter(|path| path.exists())
        .collect();
    assert_eq!(created.len(), 1, "{created:?}");
    assert_eq!(git_in(&main, &["fsck", "--no-progress"]), "");
    let view = worktrees(&daemon, &token, &project);
    assert_eq!(view["worktrees"].as_array().unwrap().len(), 2);
}

#[test]
fn g13_an_operation_sent_twice_runs_once() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let root = daemon.home.path();
    let main = git_repository(root, "repo");
    let project = project_at(&daemon, &token, &main);
    let operation_id = "6f1c2a7e-3b4d-4c5e-8f90-1a2b3c4d5e6f";
    let body = json!({
        "mode": "new_branch",
        "branch": "once",
        "path": root.join("once").to_string_lossy(),
        "operation_id": operation_id,
    });
    let first = create_worktree(&daemon, &token, &project, body.clone());
    assert_eq!(first["state"], "succeeded", "{first}");
    assert_eq!(first["id"], operation_id);
    let (status, again) = daemon.call(
        "POST",
        &format!(
            "/api/v1/projects/{}/worktrees",
            project["id"].as_str().unwrap()
        ),
        Some(&token),
        Some(body),
    );
    assert_eq!(status, 200, "{again}");
    assert_eq!(again["id"], operation_id);
    assert_eq!(again["state"], "succeeded");
    assert_eq!(again["worktree_id"], first["worktree_id"]);
    let listed = git_in(&main, &["worktree", "list", "--porcelain"]);
    assert_eq!(
        listed.matches("branch refs/heads/once").count(),
        1,
        "{listed}"
    );
    let view = worktrees(&daemon, &token, &project);
    assert_eq!(view["worktrees"].as_array().unwrap().len(), 2);
    let (status, reused) = daemon.call(
        "POST",
        &format!(
            "/api/v1/worktrees/{}/switch-branch",
            first["worktree_id"].as_str().unwrap()
        ),
        Some(&token),
        Some(json!({"branch": "other", "operation_id": operation_id})),
    );
    assert_eq!(
        (status, reused["error"]["code"].as_str()),
        (409, Some("operation_conflict")),
        "{reused}"
    );
}

#[test]
fn g15_an_interrupted_creation_is_reconciled_after_a_restart() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let root = daemon.home.path().to_path_buf();
    let main = git_repository(&root, "repo");
    let project = project_at(&daemon, &token, &main);
    let project_id = uuid::Uuid::parse_str(project["id"].as_str().unwrap()).unwrap();
    let repository_id = uuid::Uuid::parse_str(project["repository_id"].as_str().unwrap()).unwrap();
    let home = daemon.stop();

    let created = root.join("half done");
    git_in(
        &main,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "half",
            created.to_str().unwrap(),
        ],
    );
    let never = root.join("never started");
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let operations: Vec<uuid::Uuid> = runtime.block_on(async {
        let database = bridge_storage::Database::open(&home.path().join("data").join("agent-bridge.db"))
            .await
            .unwrap();
        let mut ids = Vec::new();
        for path in [&created, &never] {
            let operation = bridge_core::model::GitOperation {
                id: uuid::Uuid::new_v4(),
                kind: bridge_core::model::OperationKind::CreateWorktree,
                project_id,
                repository_id,
                worktree_id: None,
                request: json!({"path": path.to_string_lossy(), "mode": "new_branch", "branch": "half"}),
                state: bridge_core::model::OperationState::Running,
                error_code: None,
                error: None,
                created_at: 1,
                finished_at: None,
            };
            database.insert_operation(&operation).await.unwrap();
            ids.push(operation.id);
        }
        database.close().await;
        ids
    });

    let daemon = Daemon::start_in(home);
    let token = daemon.browser_token();
    let recovered = wait_for("the interrupted operation to be recovered", || {
        let (_, operation) = daemon.call(
            "GET",
            &format!("/api/v1/git/operations/{}", operations[0]),
            Some(&token),
            None,
        );
        (operation["state"] == "recovered").then_some(operation)
    });
    assert_eq!(recovered["error_code"], "interrupted");
    let (status, adopted) = daemon.call(
        "GET",
        &format!(
            "/api/v1/worktrees/{}",
            recovered["worktree_id"].as_str().unwrap()
        ),
        Some(&token),
        None,
    );
    assert_eq!(status, 200, "{adopted}");
    assert_eq!(adopted["origin"], "managed");
    assert_eq!(adopted["path"], canonical(&created));
    assert_eq!(adopted["branch"], "half");
    let nothing = wait_for("the empty operation to be recovered", || {
        let (_, operation) = daemon.call(
            "GET",
            &format!("/api/v1/git/operations/{}", operations[1]),
            Some(&token),
            None,
        );
        (operation["state"] == "recovered").then_some(operation)
    });
    assert_eq!(nothing["worktree_id"], Value::Null);
    assert!(!never.exists());
}

#[test]
fn g16_g17_g18_diffs_history_and_comparisons_match_git() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let root = daemon.home.path();
    let main = git_repository(root, "repo");
    git_in(&main, &["config", "core.autocrlf", "false"]);
    let root_commit = git_in(&main, &["rev-parse", "HEAD"]);
    commit_file(&main, "rename me.txt", "one\ntwo\nthree\n", "add rename");
    commit_file(&main, "delete.txt", "bye\n", "add delete");
    std::fs::write(main.join("data.bin"), [0_u8, 1, 2, 3]).unwrap();
    git_in(&main, &["add", "data.bin"]);
    git_in(&main, &["commit", "--quiet", "-m", "add binary"]);
    for index in 0..12 {
        commit_file(
            &main,
            "counter.txt",
            &format!("{index}\n"),
            &format!("step {index}\n\nbody {index}"),
        );
    }
    let project = project_at(&daemon, &token, &main);
    let repository = project["repository_id"].as_str().unwrap().to_owned();
    let home = tracked(&worktrees(&daemon, &token, &project), &canonical(&main)).clone();
    let id = home["id"].as_str().unwrap().to_owned();

    git_in(&main, &["mv", "rename me.txt", "renamed.txt"]);
    std::fs::remove_file(main.join("delete.txt")).unwrap();
    std::fs::write(main.join("data.bin"), [9_u8, 9]).unwrap();
    std::fs::write(main.join("counter.txt"), "edited\n").unwrap();
    std::fs::write(main.join("staged.txt"), "new\n").unwrap();
    git_in(&main, &["add", "staged.txt"]);
    std::fs::write(main.join("draft é.txt"), "<script>alert(1)</script>\n").unwrap();

    let status = status_of(&daemon, &token, &home);
    let entry = |path: &str| {
        status["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["path"] == path)
            .cloned()
            .unwrap_or_else(|| panic!("{path}: {status}"))
    };
    assert_eq!(entry("renamed.txt")["kind"], "renamed");
    assert_eq!(entry("renamed.txt")["original_path"], "rename me.txt");
    assert_eq!(entry("delete.txt")["worktree"], "D");
    assert_eq!(entry("staged.txt")["staged"], true);
    assert_eq!(entry("counter.txt")["unstaged"], true);
    assert_eq!(entry("data.bin")["binary"], true);
    assert_eq!(entry("draft é.txt")["kind"], "untracked");

    let diff = |query: &str| {
        let (status, view) = daemon.call(
            "GET",
            &format!("/api/v1/worktrees/{id}/diff?{query}"),
            Some(&token),
            None,
        );
        assert_eq!(status, 200, "{view}");
        view
    };
    for (query, args) in [
        (
            "path=counter.txt",
            vec![
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--find-renames",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                "--",
                "counter.txt",
            ],
        ),
        (
            "path=delete.txt",
            vec![
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--find-renames",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                "--",
                "delete.txt",
            ],
        ),
        (
            "path=staged.txt&staged=true",
            vec![
                "diff",
                "--cached",
                "--no-color",
                "--no-ext-diff",
                "--find-renames",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                "--",
                "staged.txt",
            ],
        ),
        (
            "path=renamed.txt&original=rename%20me.txt&staged=true",
            vec![
                "diff",
                "--cached",
                "--no-color",
                "--no-ext-diff",
                "--find-renames",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                "--",
                "rename me.txt",
                "renamed.txt",
            ],
        ),
    ] {
        let view = diff(query);
        assert_eq!(
            view["patch"]["text"].as_str().unwrap().trim_end(),
            git_in(&main, &args),
            "{query}"
        );
        assert_eq!(view["patch"]["truncated"], false);
    }
    assert!(
        diff("path=renamed.txt&original=rename%20me.txt&staged=true")["patch"]["text"]
            .as_str()
            .unwrap()
            .contains("rename from rename me.txt")
    );
    assert_eq!(diff("path=data.bin")["patch"]["binary"], true);
    let untracked = diff(&format!("path={}&untracked=true", urlencode("draft é.txt")));
    assert_eq!(untracked["file"]["text"], "<script>alert(1)</script>\n");
    let (status, outside) = daemon.call(
        "GET",
        &format!("/api/v1/worktrees/{id}/diff?path=..%2Foutside.txt&untracked=true"),
        Some(&token),
        None,
    );
    assert!(status >= 400, "{outside}");

    let conflict = root.join("conflict");
    git_in(
        &main,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "conflicting",
            conflict.to_str().unwrap(),
            &root_commit,
        ],
    );
    commit_file(&conflict, "README.md", "theirs\n", "theirs");
    git_in(
        &conflict,
        &["checkout", "--quiet", "-b", "ours", &root_commit],
    );
    commit_file(&conflict, "README.md", "ours\n", "ours");
    let merge = Command::new("git")
        .args(["-c", "user.name=T", "-c", "user.email=t@t.invalid", "-C"])
        .arg(&conflict)
        .args(["merge", "conflicting"])
        .output()
        .unwrap();
    assert!(!merge.status.success());
    let (status, imported) = daemon.call(
        "POST",
        &format!(
            "/api/v1/projects/{}/worktrees/import",
            project["id"].as_str().unwrap()
        ),
        Some(&token),
        Some(json!({"path": conflict.to_string_lossy()})),
    );
    assert_eq!(status, 201, "{imported}");
    let conflicted = status_of(&daemon, &token, &imported);
    assert_eq!(conflicted["conflicted"], 1);
    assert_eq!(conflicted["operations"], json!(["merge"]));
    let (_, view) = daemon.call(
        "GET",
        &format!(
            "/api/v1/worktrees/{}/diff?path=README.md",
            imported["id"].as_str().unwrap()
        ),
        Some(&token),
        None,
    );
    assert_eq!(
        view["patch"]["text"].as_str().unwrap().trim_end(),
        git_in(
            &conflict,
            &[
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                "--",
                "README.md"
            ]
        )
    );

    let expected: Vec<String> = git_in(&main, &["log", "--format=%H", "HEAD"])
        .lines()
        .map(str::to_owned)
        .collect();
    let mut seen = Vec::new();
    let mut skip = 0;
    loop {
        let (status, page) = daemon.call(
            "GET",
            &format!("/api/v1/worktrees/{id}/history?skip={skip}&limit=4"),
            Some(&token),
            None,
        );
        assert_eq!(status, 200, "{page}");
        let commits = page["commits"].as_array().unwrap();
        skip += commits.len();
        seen.extend(
            commits
                .iter()
                .map(|commit| commit["oid"].as_str().unwrap().to_owned()),
        );
        if page["more"] == false {
            break;
        }
    }
    assert_eq!(seen, expected);
    let (_, first) = daemon.call(
        "GET",
        &format!("/api/v1/worktrees/{id}/history?limit=1"),
        Some(&token),
        None,
    );
    assert_eq!(first["commits"][0]["subject"], "step 11");
    assert_eq!(first["commits"][0]["body"], "body 11");
    assert!(
        first["refs"][expected[0].as_str()]
            .as_array()
            .unwrap()
            .iter()
            .any(|label| label["name"] == "main")
    );
    let (_, root_view) = daemon.call(
        "GET",
        &format!("/api/v1/repositories/{repository}/commits/{root_commit}"),
        Some(&token),
        None,
    );
    assert_eq!(root_view["commit"]["parents"], json!([]));
    assert_eq!(root_view["files"][0]["path"], "README.md");
    assert_eq!(root_view["files"][0]["status"], "A");

    git_in(&main, &["stash", "--include-untracked", "--quiet"]);
    let base = git_in(&main, &["rev-parse", "HEAD~3"]);
    git_in(&main, &["branch", "left", "HEAD"]);
    git_in(&main, &["branch", "right", &base]);
    let side = root.join("side");
    git_in(
        &main,
        &[
            "worktree",
            "add",
            "--quiet",
            side.to_str().unwrap(),
            "right",
        ],
    );
    commit_file(&side, "side.txt", "side\n", "side one");
    commit_file(&side, "side.txt", "side\nmore\n", "side two");
    for mode in ["merge_base", "direct"] {
        let (status, view) = daemon.call(
            "GET",
            &format!("/api/v1/repositories/{repository}/compare?base=left&head=right&mode={mode}"),
            Some(&token),
            None,
        );
        assert_eq!(status, 200, "{view}");
        let counts = git_in(
            &main,
            &["rev-list", "--left-right", "--count", "left...right"],
        );
        let (behind, ahead) = counts.split_once(char::is_whitespace).unwrap();
        assert_eq!(view["ahead"].as_u64().unwrap().to_string(), ahead.trim());
        assert_eq!(view["behind"].as_u64().unwrap().to_string(), behind.trim());
        let range = if mode == "direct" {
            "left..right".replace("..", " ")
        } else {
            "left...right".to_owned()
        };
        let mut args = vec!["diff", "--name-only"];
        args.extend(range.split(' '));
        let mut files: Vec<&str> = view["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|file| file["path"].as_str().unwrap())
            .collect();
        files.sort_unstable();
        let reference = git_in(&main, &args);
        let mut expected: Vec<&str> = reference.lines().collect();
        expected.sort_unstable();
        assert_eq!(files, expected, "{mode}");
        let head_only: Vec<&str> = view["head_only"]
            .as_array()
            .unwrap()
            .iter()
            .map(|commit| commit["oid"].as_str().unwrap())
            .collect();
        assert_eq!(
            head_only.join("\n"),
            git_in(&main, &["log", "--format=%H", "right", "^left"])
        );
        let base_only: Vec<&str> = view["base_only"]
            .as_array()
            .unwrap()
            .iter()
            .map(|commit| commit["oid"].as_str().unwrap())
            .collect();
        assert_eq!(
            base_only.join("\n"),
            git_in(&main, &["log", "--format=%H", "left", "^right"])
        );
    }
}

#[test]
fn g19_a_version_0_2_3_database_is_linked_without_changing_sessions() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path();
    let alpha = git_repository(root, "alpha");
    let feature = root.join("alpha feature");
    git_in(
        &alpha,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "feature",
            feature.to_str().unwrap(),
        ],
    );
    let clone = root.join("alpha-clone");
    git_in(
        root,
        &[
            "clone",
            "--quiet",
            alpha.to_str().unwrap(),
            clone.to_str().unwrap(),
        ],
    );
    let gone = root.join("gone");
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let database = data.join("agent-bridge.db");
    std::fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../bridge-storage/tests/fixtures/v0.2.3.db"),
        &database,
    )
    .unwrap();
    let places = [
        ("57c70b42-e464-42e6-8393-64958249153e", canonical(&alpha)),
        ("65e348cd-b055-4e4f-8659-4dfa46bd06af", canonical(&feature)),
        ("3d88340c-f189-48c1-8614-7e1d87b296e0", canonical(&clone)),
        (
            "ba5522d8-29f5-4e4a-9331-32daf5a47d02",
            gone.to_string_lossy().into_owned(),
        ),
    ];
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&database);
        let pool = sqlx::SqlitePool::connect_with(options).await.unwrap();
        for (id, path) in &places {
            sqlx::query("UPDATE projects SET path = ? WHERE id = ?")
                .bind(path)
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query("UPDATE sessions SET cwd = ? WHERE project_id = ?")
                .bind(path)
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
        }
        pool.close().await;
    });

    let daemon = Daemon::start_in(home);
    let token = daemon.browser_token();
    let projects = wait_for("the projects to be linked", || {
        let (_, projects) = daemon.call("GET", "/api/v1/projects", Some(&token), None);
        let list = projects.as_array().unwrap().clone();
        (list
            .iter()
            .filter(|project| project["repository_id"].is_string())
            .count()
            == 3)
            .then_some(list)
    });
    assert_eq!(projects.len(), 4);
    let by_id = |id: &str| {
        projects
            .iter()
            .find(|project| project["id"] == id)
            .unwrap()
            .clone()
    };
    let (alpha_project, feature_project, clone_project, gone_project) = (
        by_id(places[0].0),
        by_id(places[1].0),
        by_id(places[2].0),
        by_id(places[3].0),
    );
    assert_eq!(
        alpha_project["repository_id"],
        feature_project["repository_id"]
    );
    assert_ne!(
        alpha_project["repository_id"],
        clone_project["repository_id"]
    );
    assert_eq!(gone_project["repository_id"], Value::Null);
    assert_eq!(clone_project["favorite"], true);
    for (id, path) in &places {
        assert_eq!(by_id(id)["path"], path.as_str());
    }
    let (_, sessions) = daemon.call("GET", "/api/v1/sessions", Some(&token), None);
    let sessions = sessions.as_array().unwrap();
    assert_eq!(sessions.len(), 5);
    for session in sessions {
        let place = places
            .iter()
            .find(|(id, _)| session["project_id"] == *id)
            .unwrap();
        assert_eq!(
            session["cwd"],
            place.1.as_str(),
            "the directory of a session never changes"
        );
        if place.0 == places[3].0 {
            assert_eq!(session["worktree_id"], Value::Null);
        } else {
            assert!(session["worktree_id"].is_string(), "{session}");
        }
    }
    let alpha_view = worktrees(&daemon, &token, &alpha_project);
    assert_eq!(
        alpha_view["worktrees"].as_array().unwrap().len(),
        1,
        "{alpha_view}"
    );
    let shared = alpha_view["discovered"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["path"] == canonical(&feature))
        .unwrap()
        .clone();
    assert_eq!(
        shared["project_id"], feature_project["id"],
        "historical projects of one repository are not merged"
    );
    let gone_view = worktrees(&daemon, &token, &gone_project);
    assert_eq!(
        gone_view["error_code"], "repository_unavailable",
        "{gone_view}"
    );
    let backups: Vec<String> = std::fs::read_dir(daemon.home.path().join("data"))
        .unwrap()
        .filter_map(|entry| {
            entry
                .ok()
                .map(|entry| entry.file_name().to_string_lossy().into_owned())
        })
        .filter(|name| name.contains(".schema-2."))
        .collect();
    assert_eq!(backups.len(), 1, "{backups:?}");
}

#[test]
fn g20_terminals_stay_faithful_while_git_is_read() {
    const LINES: usize = 20_000;
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let main = git_repository(daemon.home.path(), "repo");
    for index in 0..200 {
        std::fs::write(
            main.join(format!("file-{index}.txt")),
            format!("{index}\n").repeat(50),
        )
        .unwrap();
    }
    let project = project_at(&daemon, &token, &main);
    let home = tracked(&worktrees(&daemon, &token, &project), &canonical(&main)).clone();
    fixture_profile(
        &daemon,
        &token,
        "burst",
        &["burst", &LINES.to_string(), "load"],
    );
    let session = create_session(&daemon, &token, &project, "burst");
    let session_id = session["id"].as_str().unwrap().to_owned();
    let mut socket = connect(
        &daemon,
        &format!("/ws/v1/sessions/{session_id}"),
        &token,
        None,
    )
    .expect("attach");
    let mut terminal = Terminal::default();
    let text = |terminal: &Terminal| {
        let mut text: String = terminal
            .snapshots
            .iter()
            .map(|(_, data)| String::from_utf8_lossy(data).into_owned())
            .collect();
        text.push_str(&terminal.output_text());
        text
    };
    terminal.wait_until(&mut socket, "the agent to wait", |terminal| {
        text(terminal).contains("load WAITING")
    });
    struct StopOnDrop<'a>(&'a std::sync::atomic::AtomicBool);
    impl Drop for StopOnDrop<'_> {
        fn drop(&mut self) {
            self.0.store(true, std::sync::atomic::Ordering::Relaxed);
        }
    }
    let stop = std::sync::atomic::AtomicBool::new(false);
    let reads = std::sync::atomic::AtomicUsize::new(0);
    let peak = std::sync::atomic::AtomicU64::new(0);
    std::thread::scope(|scope| {
        let _stop = StopOnDrop(&stop);
        scope.spawn(|| {
            while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                let (_, body) = daemon.call("GET", "/api/v1/status", Some(&token), None);
                if let Some(running) = body["git"]["processes"].as_u64() {
                    peak.fetch_max(running, std::sync::atomic::Ordering::Relaxed);
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        for _ in 0..3 {
            scope.spawn(|| {
                let id = home["id"].as_str().unwrap();
                while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                    for path in [
                        format!("/api/v1/worktrees/{id}/status?refresh=true"),
                        format!("/api/v1/worktrees/{id}/diff?path=file-7.txt&untracked=true"),
                        format!("/api/v1/worktrees/{id}/history?limit=50"),
                    ] {
                        let (status, body) = daemon.call("GET", &path, Some(&token), None);
                        assert_eq!(status, 200, "{body}");
                        reads.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    }
                }
            });
        }
        while reads.load(std::sync::atomic::Ordering::Relaxed) < 6 {
            std::thread::sleep(Duration::from_millis(20));
        }
        socket
            .send(Message::Binary(b"go\r".to_vec().into()))
            .expect("start the burst");
        terminal.wait_until(&mut socket, "all output", |terminal| {
            text(terminal).contains("load READY")
        });
        let started = Instant::now();
        socket
            .send(Message::Binary(b"still here\r".to_vec().into()))
            .expect("input");
        terminal.wait_until(&mut socket, "the echo", |terminal| {
            text(terminal).contains("LINE still here")
        });
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "input stayed responsive"
        );
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
    });
    assert_eq!(
        terminal.snapshots.len(),
        1,
        "the client never had to resynchronise"
    );
    let output = terminal.output_text();
    assert_eq!(output.matches("output line").count(), LINES);
    for index in [1, LINES / 2, LINES] {
        assert!(
            output.contains(&format!("load {index:06}")),
            "line {index} is present"
        );
    }
    assert!(reads.load(std::sync::atomic::Ordering::Relaxed) > 6);
    let peak = peak.into_inner();
    assert!((1..=8).contains(&peak), "{peak} Git processes at once");
    let released = Instant::now();
    loop {
        let (_, body) = daemon.call("GET", "/api/v1/status", Some(&token), None);
        if body["git"]["processes"] == 0 {
            break;
        }
        assert!(
            released.elapsed() < Duration::from_secs(10),
            "Git processes are released: {body}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    close_gracefully(&mut socket);
}

#[test]
fn g21_reads_through_the_api_do_not_run_repository_helpers() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let root = daemon.home.path();
    let main = git_repository(root, "repo");
    commit_file(&main, "notes.txt", "one\n", "notes");
    let markers = root.join("markers");
    std::fs::create_dir(&markers).unwrap();
    let hit = |name: &str| {
        format!(
            "echo hit >> '{}'",
            markers.join(name).to_string_lossy().replace('\\', "/")
        )
    };
    git_in(&main, &["config", "core.fsmonitor", &hit("fsmonitor")]);
    git_in(&main, &["config", "diff.external", &hit("external")]);
    git_in(&main, &["config", "core.pager", &hit("pager")]);
    git_in(
        &main,
        &[
            "config",
            "diff.evil.textconv",
            &format!("{}; cat", hit("textconv")),
        ],
    );
    git_in(&main, &["config", "diff.evil.command", &hit("driver")]);
    std::fs::write(main.join(".gitattributes"), "*.txt diff=evil\n").unwrap();
    std::fs::write(main.join("notes.txt"), "two\n").unwrap();
    let project = project_at(&daemon, &token, &main);
    let repository = project["repository_id"].as_str().unwrap().to_owned();
    let home = tracked(&worktrees(&daemon, &token, &project), &canonical(&main)).clone();
    let id = home["id"].as_str().unwrap();
    let head = git_in(&main, &["rev-parse", "HEAD"]);
    for path in [
        format!("/api/v1/worktrees/{id}/status?refresh=true"),
        format!("/api/v1/worktrees/{id}/diff?path=notes.txt"),
        format!("/api/v1/worktrees/{id}/history"),
        format!("/api/v1/worktrees/{id}/removal"),
        format!("/api/v1/repositories/{repository}/commits/{head}?patch=true"),
        format!("/api/v1/repositories/{repository}/compare?base=HEAD~1&head=HEAD&patch=true"),
        format!("/api/v1/repositories/{repository}/branches"),
        format!(
            "/api/v1/projects/{}/worktrees",
            project["id"].as_str().unwrap()
        ),
    ] {
        let (status, body) = daemon.call("GET", &path, Some(&token), None);
        assert_eq!(status, 200, "{path}: {body}");
    }
    let ran: Vec<String> = std::fs::read_dir(&markers)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(ran.is_empty(), "helpers ran: {ran:?}");
}

#[test]
fn git_routes_require_authentication() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let main = git_repository(daemon.home.path(), "repo");
    let project = project_at(&daemon, &token, &main);
    let home = tracked(&worktrees(&daemon, &token, &project), &canonical(&main)).clone();
    let id = home["id"].as_str().unwrap();
    for (method, path) in [
        (
            "GET",
            format!(
                "/api/v1/projects/{}/worktrees",
                project["id"].as_str().unwrap()
            ),
        ),
        (
            "POST",
            format!(
                "/api/v1/projects/{}/worktrees",
                project["id"].as_str().unwrap()
            ),
        ),
        ("GET", format!("/api/v1/worktrees/{id}/status")),
        ("GET", format!("/api/v1/worktrees/{id}/diff?path=README.md")),
        ("POST", format!("/api/v1/worktrees/{id}/remove")),
        ("POST", format!("/api/v1/worktrees/{id}/forget")),
        ("POST", format!("/api/v1/worktrees/{id}/switch-branch")),
        (
            "GET",
            format!(
                "/api/v1/repositories/{}/branches",
                project["repository_id"].as_str().unwrap()
            ),
        ),
    ] {
        let (status, _) = daemon.call(method, &path, None, Some(json!({})));
        assert_eq!(status, 401, "{method} {path}");
        let (status, _) = daemon.call(method, &path, Some("not-a-token"), Some(json!({})));
        assert_eq!(status, 401, "{method} {path}");
    }
    assert!(Path::new(home["path"].as_str().unwrap()).is_dir());
}

fn git_activity(daemon: &Daemon, token: &str) -> Value {
    let (status, activity) = daemon.call("GET", "/api/v1/git/activity", Some(token), None);
    assert_eq!(status, 200, "{activity}");
    activity
}

fn counter(activity: &Value, path: &[&str]) -> u64 {
    path.iter()
        .fold(activity, |value, key| &value[key])
        .as_u64()
        .unwrap_or_else(|| panic!("{path:?} in {activity}"))
}

fn started(activity: &Value) -> u64 {
    ["background", "interactive", "mutation"]
        .iter()
        .map(|class| counter(activity, &["processes", class, "started"]))
        .sum()
}

// Each reader opens its connection before the barrier, so the twelve requests
// leave together on connections that are already open, and notes when it sent
// its request.
fn concurrent_status_reads(
    daemon: &Daemon,
    token: &str,
    id: &str,
    query: &str,
) -> Vec<(i64, Value)> {
    let barrier = std::sync::Barrier::new(12);
    std::thread::scope(|scope| {
        let readers: Vec<_> = (0..12)
            .map(|_| {
                scope.spawn(|| {
                    let agent = daemon.agent();
                    let warm = agent
                        .get(daemon.url("/api/v1/health"))
                        .call()
                        .expect("daemon answers");
                    assert_eq!(warm.status().as_u16(), 200);
                    warm.into_body().read_to_string().expect("health body");
                    barrier.wait();
                    let sent = bridge_core::model::now_ms();
                    let mut response = agent
                        .get(daemon.url(&format!("/api/v1/worktrees/{id}/status{query}")))
                        .header("Authorization", format!("Bearer {token}"))
                        .call()
                        .expect("daemon answers");
                    let status = response.status().as_u16();
                    let text = response.body_mut().read_to_string().unwrap_or_default();
                    let view: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                    assert_eq!(status, 200, "{view}");
                    (sent, view)
                })
            })
            .collect();
        readers
            .into_iter()
            .map(|reader| reader.join().expect("reader"))
            .collect()
    })
}

#[test]
fn sup19_identical_concurrent_git_reads_start_git_once() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let repo = git_repository(daemon.home.path(), "shared-reads");
    for index in 0..300 {
        std::fs::write(repo.join(format!("file-{index}.txt")), "line\n").unwrap();
    }
    git_in(&repo, &["add", "."]);
    git_in(&repo, &["commit", "--quiet", "-m", "Files"]);
    std::fs::write(repo.join("file-1.txt"), "changed\n").unwrap();
    let project = project_at(&daemon, &token, &repo);
    let home = worktrees(&daemon, &token, &project)["worktrees"][0].clone();
    let id = home["id"].as_str().unwrap();

    let before = git_activity(&daemon, &token);
    let views = concurrent_status_reads(&daemon, &token, id, "");
    let after = git_activity(&daemon, &token);
    let computed =
        counter(&after, &["reads", "computed"]) - counter(&before, &["reads", "computed"]);
    let processes = started(&after) - started(&before);
    assert_eq!(
        counter(&after, &["reads", "requests"]) - counter(&before, &["reads", "requests"]),
        12
    );
    assert_eq!(computed, 1, "twelve identical reads share one: {after}");
    assert_eq!(processes, 3, "one status and two line counts: {after}");
    for (_, view) in &views {
        assert_eq!(view["unstaged"], 1, "{view}");
        assert_eq!(view["checked_at"], views[0].1["checked_at"], "{view}");
    }

    // A refresh shares only a read that started after it arrived. Requests
    // that reach the daemon over more than one read therefore need more than
    // two reads, as one did on a busy macOS runner, so the count of reads
    // depends on when they arrive. Whatever it is, each answer is newer than
    // its request, every read answers some of them, and they share reads.
    let before = git_activity(&daemon, &token);
    let views = concurrent_status_reads(&daemon, &token, id, "?refresh=true");
    let after = git_activity(&daemon, &token);
    let computed =
        counter(&after, &["reads", "computed"]) - counter(&before, &["reads", "computed"]);
    let processes = started(&after) - started(&before);
    assert_eq!(
        counter(&after, &["reads", "requests"]) - counter(&before, &["reads", "requests"]),
        12
    );
    let mut reads: Vec<i64> = views
        .iter()
        .map(|(sent, view)| {
            let checked = view["checked_at"].as_i64().unwrap();
            assert!(
                checked >= *sent,
                "a refresh sent at {sent} answered by {view}"
            );
            checked
        })
        .collect();
    reads.sort_unstable();
    reads.dedup();
    assert_eq!(
        computed as usize,
        reads.len(),
        "every read answers a refresh: {after}"
    );
    assert!(
        computed < 12,
        "twelve refreshes sent together share reads: {after}"
    );
    assert_eq!(processes, computed * 3, "{after}");
}

#[test]
fn sup20_cached_reads_never_stand_in_for_the_checks_before_a_change() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    let root = daemon.home.path();
    let main = git_repository(root, "repo");
    let project = project_at(&daemon, &token, &main);
    let repository = project["repository_id"].as_str().unwrap().to_owned();
    let tree = new_worktree(&daemon, &token, &project, "feature-a", &root.join("tree"));
    let id = tree["id"].as_str().unwrap();
    let path = PathBuf::from(tree["path"].as_str().unwrap());
    let (status, created) = daemon.call(
        "POST",
        &format!("/api/v1/repositories/{repository}/branches"),
        Some(&token),
        Some(json!({"name": "feature-b", "start": "main"})),
    );
    assert_eq!(status, 201, "{created}");
    let read = |query: &str| {
        let (status, view) = daemon.call(
            "GET",
            &format!("/api/v1/worktrees/{id}/status{query}"),
            Some(&token),
            None,
        );
        assert_eq!(status, 200, "{view}");
        view
    };
    assert_eq!(read("?refresh=true")["untracked"], 0);
    let cached_before = counter(&git_activity(&daemon, &token), &["reads", "cached"]);
    std::fs::write(path.join("draft.txt"), "not committed\n").unwrap();
    let cached_view = read("");
    if counter(&git_activity(&daemon, &token), &["reads", "cached"]) > cached_before {
        assert_eq!(
            cached_view["untracked"], 0,
            "the cached status was observed before the file existed"
        );
    }

    let check = removal(&daemon, &token, &tree);
    assert_eq!(check["allowed"], false, "{check}");
    assert!(
        check["blockers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|blocker| blocker["code"] == "untracked_files"),
        "{check}"
    );
    let operation = remove(&daemon, &token, &tree, &check);
    assert_eq!(operation["error_code"], "dirty_worktree", "{operation}");
    let (status, operation) = daemon.call(
        "POST",
        &format!("/api/v1/worktrees/{id}/switch-branch"),
        Some(&token),
        Some(json!({"branch": "feature-b"})),
    );
    let operation = if status == 202 {
        finished(&daemon, &token, &operation)
    } else {
        operation
    };
    assert_eq!(operation["error_code"], "dirty_worktree", "{operation}");
    assert_eq!(
        std::fs::read_to_string(path.join("draft.txt")).unwrap(),
        "not committed\n"
    );
    assert_eq!(read("?refresh=true")["untracked"], 1);
}

fn supervision_events(daemon: &Daemon, token: &str, query: &str) -> Vec<Value> {
    let (status, page) = daemon.call(
        "GET",
        &format!("/api/v1/supervision/events?limit=500{query}"),
        Some(token),
        None,
    );
    assert_eq!(status, 200, "{page}");
    page["events"].as_array().expect("events").clone()
}

#[test]
fn sup28_history_keeps_its_references_after_a_working_tree_is_removed() {
    let daemon = Daemon::start();
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "short", &["exit", "0"]);
    let repo = git_repository(daemon.home.path(), "history");
    let project = project_at(&daemon, &token, &repo);
    let path = daemon.home.path().join("history-feature");
    let worktree = new_worktree(&daemon, &token, &project, "feature/history", &path);
    let worktree_id = worktree["id"].as_str().expect("id").to_owned();
    let name = worktree["name"].as_str().expect("name").to_owned();
    let (status, session) = session_in(&daemon, &token, &project, &worktree, "short");
    assert_eq!(status, 201, "{session}");
    let session_id = session["id"].as_str().expect("id").to_owned();
    let runs_path = format!("/api/v1/supervision/sessions/{session_id}/executions");
    wait_for("the run to end", || {
        let (status, runs) = daemon.call("GET", &runs_path, Some(&token), None);
        assert_eq!(status, 200, "{runs}");
        runs.as_array()
            .filter(|runs| runs.len() == 1 && runs[0]["ended_at"].is_i64())
            .cloned()
    });

    // The session is forgotten, then its working tree removed.
    let (status, _) = daemon.call(
        "DELETE",
        &format!("/api/v1/sessions/{session_id}"),
        Some(&token),
        None,
    );
    assert_eq!(status, 204);
    let check = removal(&daemon, &token, &worktree);
    assert_eq!(check["allowed"], true, "{check}");
    let operation = remove(&daemon, &token, &worktree, &check);
    assert_eq!(operation["state"], "succeeded", "{operation}");

    let by_tree = format!("&worktree_id={worktree_id}");
    let removed = wait_for("worktree_removed", || {
        supervision_events(&daemon, &token, &by_tree)
            .into_iter()
            .find(|event| event["kind"] == "worktree_removed")
    });
    assert_eq!(removed["subject"], name.as_str(), "{removed}");
    assert_eq!(removed["project_id"], project["id"], "{removed}");
    let created = supervision_events(&daemon, &token, &by_tree)
        .into_iter()
        .find(|event| event["kind"] == "worktree_created")
        .expect("worktree_created is kept");
    assert_eq!(created["subject"], name.as_str(), "{created}");

    // The run and its events still name the session and the working tree.
    let of_session = supervision_events(&daemon, &token, &format!("&session_id={session_id}"));
    let kinds: Vec<&str> = of_session
        .iter()
        .filter_map(|event| event["kind"].as_str())
        .collect();
    assert!(kinds.contains(&"session_started"), "{kinds:?}");
    assert!(kinds.contains(&"session_exited"), "{kinds:?}");
    assert!(
        of_session
            .iter()
            .all(|event| event["worktree_id"] == worktree_id.as_str()),
        "{of_session:?}"
    );
    let (status, runs) = daemon.call("GET", &runs_path, Some(&token), None);
    assert_eq!(status, 200, "{runs}");
    let run = &runs.as_array().expect("runs")[0];
    assert_eq!(run["worktree_id"], worktree_id.as_str(), "{run}");
    assert_eq!(run["branch"], "feature/history", "{run}");
    assert_eq!(run["stop_reason"], "process_exit", "{run}");
    assert_eq!(run["exit_code"], 0, "{run}");
    // The folder is gone; the run still says where it ran.
    assert!(
        run["worktree_path"]
            .as_str()
            .is_some_and(|recorded| recorded.ends_with("history-feature")),
        "{run}"
    );
}
