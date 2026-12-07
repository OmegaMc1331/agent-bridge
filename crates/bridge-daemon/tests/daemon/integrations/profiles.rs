// A profile leaves the computer with nothing a person typed unless they
// picked it, the file is the preview, and an imported profile runs nothing
// until it has been reviewed as it stands.

use super::*;

// Values no detector would take for secrets (§25 of the brief).
const SECRETS: &[&str] = &[
    "hunter",
    "correct horse battery staple",
    "first line\nsecond line",
    "someone:pass@example.test",
    "plainword",
    "/home/someone",
    "acct-in-the-middle",
];

fn assert_no_secret(what: &str, text: &str) {
    for secret in SECRETS {
        assert!(!text.contains(secret), "{what} holds {secret:?}: {text}");
    }
}

fn secretive_profile(daemon: &Daemon, owner: &str) {
    let (status, body) = daemon.call(
        "POST",
        "/api/v1/agents",
        Some(owner),
        Some(json!({
            "id": "secretive",
            "name": "Secretive",
            "command": bridge_fixture::binary_path().to_string_lossy(),
            "args": ["args", "hunter", "--endpoint", "https://someone:pass@example.test/repo",
                     "plainword", "run acct-in-the-middle now"],
            "env": {
                "LABEL": "correct horse battery staple",
                "MOTD": "first line\nsecond line",
                "NOTES": "/home/someone/private",
                "X": "hunter",
            },
        })),
    );
    assert_eq!(status, 201, "{body}");
}

fn export(daemon: &Daemon, owner: &str, body: Option<Value>) -> (u16, Value) {
    let method = if body.is_some() { "POST" } else { "GET" };
    daemon.call(method, "/api/v1/agents/secretive/export", Some(owner), body)
}

/// The file is the preview: what is shown is what is saved, byte for byte.
fn file_of(exported: &Value) -> Value {
    let text = exported["text"].as_str().expect("text");
    assert!(text.ends_with('\n'));
    let file: Value = serde_json::from_str(text).expect("the file is JSON");
    assert_eq!(
        file, exported["profile"],
        "the file holds the profile shown"
    );
    file
}

#[test]
fn hard16_a_default_export_holds_no_value_whatever_it_looks_like() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    secretive_profile(&daemon, &owner);
    let (status, exported) = export(&daemon, &owner, None);
    assert_eq!(status, 200, "{exported}");
    assert_eq!(exported["mode"], "portable");
    let file = file_of(&exported);
    assert_no_secret("the export", &exported.to_string());
    assert_eq!(file["args"], json!([]));
    assert_eq!(file["name"], "Secretive");
    let program = file["program"].as_str().expect("program");
    assert!(
        program.starts_with("bridge-fixture") && !program.contains(['/', '\\']),
        "{program}"
    );
    let environment = file["environment"].as_object().expect("environment");
    assert_eq!(
        environment.keys().collect::<Vec<_>>(),
        vec!["LABEL", "MOTD", "NOTES", "X"]
    );
    assert!(environment.values().all(Value::is_null));
    let warnings = exported["warnings"].to_string();
    assert!(
        warnings.contains("PATH"),
        "the program swap is told: {warnings}"
    );

    // Nor do the secrets reach the journal, the notifications or a token.
    let project = import_project(&daemon, &owner);
    let session = create_session(&daemon, &owner, &project, "secretive");
    let id = session["id"].as_str().expect("id");
    let (status, _) = daemon.call(
        "POST",
        &format!("/api/v1/sessions/{id}/stop"),
        Some(&owner),
        None,
    );
    assert_eq!(status, 200);
    until("the session has exited", WAIT, || {
        let (_, events) = daemon.call(
            "GET",
            &format!("/api/v1/supervision/events?session_id={id}"),
            Some(&owner),
            None,
        );
        events.to_string().contains("session_exited").then_some(())
    });
    let (_, secret) = create_token(
        &daemon,
        &owner,
        &["events:read", "sessions:read", "notifications:read"],
        None,
    );
    for (what, answer) in [
        (
            "the journal",
            daemon
                .call("GET", "/api/v1/supervision/events", Some(&owner), None)
                .1,
        ),
        (
            "the notifications",
            daemon
                .call("GET", "/api/v1/notifications", Some(&owner), None)
                .1,
        ),
        (
            "integration events",
            public11(&daemon, &secret, "/events").1,
        ),
        (
            "integration sessions",
            public11(&daemon, &secret, "/sessions").1,
        ),
        (
            "integration notifications",
            public11(&daemon, &secret, "/notifications").1,
        ),
    ] {
        assert_no_secret(what, &answer.to_string());
    }
    let home = daemon.stop();
    for entry in std::fs::read_dir(home.path().join("data").join("logs")).expect("logs") {
        let path = entry.expect("log").path();
        let text = String::from_utf8_lossy(&std::fs::read(&path).expect("log file")).into_owned();
        assert_no_secret(&path.display().to_string(), &text);
    }
}

#[test]
fn hard17_a_custom_export_holds_only_the_fields_picked() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    secretive_profile(&daemon, &owner);
    let (status, nothing) = export(&daemon, &owner, Some(json!({"mode": "custom"})));
    assert_eq!(status, 200, "{nothing}");
    assert_eq!(file_of(&nothing), file_of(&export(&daemon, &owner, None).1));

    let (status, picked) = export(
        &daemon,
        &owner,
        Some(json!({"mode": "custom", "selection": {
            "args": [0], "values": ["LABEL"], "omit": ["NOTES"], "without_adapter": true
        }})),
    );
    assert_eq!(status, 200, "{picked}");
    assert_eq!(picked["mode"], "custom");
    let file = file_of(&picked);
    assert_eq!(file["args"], json!(["args"]));
    assert_eq!(
        file["environment"],
        json!({"LABEL": "correct horse battery staple", "MOTD": null, "X": null})
    );
    let shared = picked["text"]
        .as_str()
        .unwrap()
        .replace("correct horse battery staple", "");
    assert_no_secret("the custom export", &shared);

    for (body, code) in [
        (
            json!({"mode": "portable", "selection": {"args": [0]}}),
            "selection_needs_custom",
        ),
        (
            json!({"mode": "custom", "selection": {"args": [6]}}),
            "unknown_argument",
        ),
        (
            json!({"mode": "custom", "selection": {"values": ["HOME"]}}),
            "unknown_variable",
        ),
        (
            json!({"mode": "custom", "selection": {"values": ["X"], "omit": ["X"]}}),
            "conflicting_selection",
        ),
    ] {
        let (status, refused) = export(&daemon, &owner, Some(body));
        assert_eq!(
            (status, refused["error"]["code"].as_str()),
            (400, Some(code)),
            "{refused}"
        );
    }
    let (status, _) = export(&daemon, &owner, Some(json!({"mode": "full"})));
    assert_eq!(status, 422, "there is no full export");
}

#[test]
fn hard18_the_preview_is_the_file_in_both_modes() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    secretive_profile(&daemon, &owner);
    let (_, first) = export(&daemon, &owner, None);
    let (_, second) = export(&daemon, &owner, None);
    assert_eq!(
        first["text"], second["text"],
        "the same profile gives the same file"
    );
    file_of(&first);
    let (_, custom) = export(
        &daemon,
        &owner,
        Some(json!({"mode": "custom", "selection": {"args": [0, 4], "program_path": true}})),
    );
    let file = file_of(&custom);
    assert_eq!(file["args"], json!(["args", "plainword"]));
    assert_eq!(
        file["program"],
        bridge_fixture::binary_path().to_string_lossy().as_ref()
    );
    let (status, preview) = daemon.call(
        "POST",
        "/api/v1/agents/import/preview",
        Some(&owner),
        Some(json!({"profile": file})),
    );
    assert_eq!(status, 200, "{preview}");
    assert_eq!(preview["name"], "Secretive");
    assert_eq!(preview["args"], json!(["args", "plainword"]));
}

#[test]
fn hard19_an_imported_profile_runs_only_as_reviewed() {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    let fixture = bridge_fixture::binary_path();
    let profile = json!({
        "format_version": 1,
        "name": "Shared",
        "program": fixture.file_name().unwrap().to_string_lossy(),
        "args": ["args"],
        "environment": {"PATH": fixture.parent().unwrap().to_string_lossy(), "TOKEN": null},
        "adapter": null,
    });
    let (status, preview) = daemon.call(
        "POST",
        "/api/v1/agents/import/preview",
        Some(&owner),
        Some(json!({"profile": profile})),
    );
    assert_eq!(status, 200, "{preview}");
    let warnings = preview["warnings"].to_string();
    assert!(warnings.contains("The profile sets PATH"), "{warnings}");
    assert!(
        warnings.contains("Nothing runs when you import"),
        "{warnings}"
    );
    assert_eq!(preview["values_to_set"], json!(["TOKEN"]));

    let project = import_project(&daemon, &owner);
    let (_, sessions_before) = daemon.call("GET", "/api/v1/sessions", Some(&owner), None);
    let (status, imported) = daemon.call(
        "POST",
        "/api/v1/agents/import",
        Some(&owner),
        Some(json!({"profile": profile})),
    );
    assert_eq!(status, 201, "{imported}");
    assert_eq!(imported["verified"], false);
    let id = imported["id"].as_str().unwrap().to_owned();
    let (_, sessions_after) = daemon.call("GET", "/api/v1/sessions", Some(&owner), None);
    assert_eq!(sessions_before, sessions_after, "importing starts nothing");
    let start = |daemon: &Daemon| {
        daemon.call(
            "POST",
            "/api/v1/sessions",
            Some(&owner),
            Some(json!({"project_id": project["id"], "profile_id": id, "cols": 80, "rows": 24})),
        )
    };
    let refused = |answer: (u16, Value)| {
        assert_eq!(
            (answer.0, answer.1["error"]["code"].as_str()),
            (409, Some("profile_not_verified")),
            "{}",
            answer.1
        );
    };
    refused(start(&daemon));

    // A review covers the profile as it was shown.
    let reviewed_at = imported["updated_at"].as_i64().unwrap();
    let edit = |args: Value, name: &str| {
        let (status, body) = daemon.call(
            "PUT",
            &format!("/api/v1/agents/{id}"),
            Some(&owner),
            Some(json!({"name": name, "command": profile["program"], "args": args, "env": {"PATH": null}})),
        );
        assert_eq!(status, 200, "{body}");
        body
    };
    let changed = edit(json!(["args", "--changed"]), "Shared");
    let verify = |updated_at: i64| {
        daemon.call(
            "POST",
            &format!("/api/v1/agents/{id}/verify"),
            Some(&owner),
            Some(json!({"updated_at": updated_at})),
        )
    };
    let (status, stale) = verify(reviewed_at);
    assert_eq!(
        (status, stale["error"]["code"].as_str()),
        (409, Some("profile_changed")),
        "{stale}"
    );
    let (status, missing) = daemon.call(
        "POST",
        &format!("/api/v1/agents/{id}/verify"),
        Some(&owner),
        None,
    );
    assert!(
        status == 400 || status == 415 || status == 422,
        "{status} {missing}"
    );
    refused(start(&daemon));
    let (status, verified) = verify(changed["updated_at"].as_i64().unwrap());
    assert_eq!(status, 200, "{verified}");
    assert_eq!(verified["verified"], true);
    let (status, session) = start(&daemon);
    assert_eq!(status, 201, "{session}");

    // Renaming changes nothing it runs; changing what it runs needs a new review.
    let renamed = edit(json!(["args", "--changed"]), "Shared again");
    assert_eq!(renamed["verified"], true);
    let rerun = edit(json!(["args", "--other"]), "Shared again");
    assert_eq!(rerun["verified"], false);
    refused(start(&daemon));
    let (_, integrations) = daemon.call("GET", "/api/v1/integrations", Some(&owner), None);
    let package = integrations
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == format!("profile:{id}"))
        .cloned()
        .expect("the package is listed");
    assert_eq!(package["enabled"], false);

    // A program given as a path inside the project is pointed out.
    let mut relative = profile.clone();
    relative["program"] = json!("tools/agent");
    let (status, preview) = daemon.call(
        "POST",
        "/api/v1/agents/import/preview",
        Some(&owner),
        Some(json!({"profile": relative})),
    );
    assert_eq!(status, 200, "{preview}");
    assert!(preview["resolved_program"].is_null());
    assert!(
        preview["warnings"]
            .to_string()
            .contains("inside the project folder"),
        "{preview}"
    );
    let mut future = profile.clone();
    future["format_version"] = json!(2);
    let (status, _) = daemon.call(
        "POST",
        "/api/v1/agents/import",
        Some(&owner),
        Some(json!({"profile": future})),
    );
    assert_eq!(status, 400);
}
