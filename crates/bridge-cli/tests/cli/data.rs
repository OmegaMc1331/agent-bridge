//! RC-20 and RC-21: what `agent-bridge data` removes, and that interrupting it changes nothing.

use std::hash::{Hash, Hasher};

use sqlx::Row;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

use super::*;

fn browser_token(home: &Home, port: u16) -> String {
    let (status, launch) = home.call(port, "POST", "/api/v1/auth/launch-code", None);
    assert_eq!(status, 200, "{launch}");
    let (status, exchanged) = home.call(
        port,
        "POST",
        "/api/v1/auth/exchange",
        Some(json!({"code": launch["code"]})),
    );
    assert_eq!(status, 200, "{exchanged}");
    exchanged["token"].as_str().expect("token").to_owned()
}

fn files_holding(root: &Path, needle: &str) -> Vec<PathBuf> {
    files_under(root)
        .into_iter()
        .filter(|file| contains(&std::fs::read(file).unwrap_or_default(), needle))
        .collect()
}

/// Starts a daemon with one project, one profile and one session whose screen shows `marker`.
fn project_with_a_screen(home: &Home, port: u16, marker: &str) -> (Value, String) {
    home.run(&["start", "--port", &port.to_string()]).succeeds();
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
    type_into_session(port, &session_id, &browser_token(home, port), marker);
    (project, session_id)
}

#[test]
fn rc20_compacting_removes_what_was_deleted_and_keeps_everything_else() {
    let home = Home::new();
    let port = free_port();
    let marker = unique("deleted-screen");
    let (project, session_id) = project_with_a_screen(&home, port, &marker);

    let refused = home.run(&["data", "compact", "--yes"]);
    assert_ne!(refused.code(), 0);
    assert!(
        refused.stderr().contains("Agent Bridge is running"),
        "{}",
        refused.stderr()
    );
    home.run(&["stop", "--yes"]).succeeds();
    assert!(
        !files_holding(&home.data(), &format!("LINE {marker}")).is_empty(),
        "the saved screen holds the line, so the check below proves something"
    );

    home.run(&["start", "--port", &port.to_string()]).succeeds();
    let (status, body) = home.call(
        port,
        "DELETE",
        &format!("/api/v1/sessions/{session_id}"),
        None,
    );
    assert_eq!(status, 204, "{body}");
    home.run(&["stop", "--yes"]).succeeds();
    let left = files_holding(&home.data(), &format!("LINE {marker}"));
    assert!(
        !left.is_empty(),
        "SQLite keeps deleted bytes in unused pages; if it no longer does, docs/data-management.md must change"
    );

    let info = home.run(&["data", "info", "--json"]);
    info.succeeds();
    let report = info.json();
    assert_eq!(report["running"], false);
    assert!(
        report["database"]["free_bytes"].is_u64(),
        "{report}; the deleted line can sit in free space of pages still in use, so it may be 0"
    );
    assert_eq!(report["backups"], json!([]));

    let unconfirmed = home.run(&["data", "compact"]);
    assert_ne!(unconfirmed.code(), 0, "no terminal to confirm in");
    assert!(
        unconfirmed
            .stderr()
            .contains("agent-bridge data compact --yes"),
        "{}",
        unconfirmed.stderr()
    );
    assert!(
        !files_holding(&home.data(), &format!("LINE {marker}")).is_empty(),
        "nothing changed without confirmation"
    );

    home.run(&["data", "compact", "--yes"]).succeeds();
    assert_eq!(
        files_holding(&home.data(), &marker),
        Vec::<PathBuf>::new(),
        "the deleted screen is gone from every file of the data folder"
    );
    let report = home.run(&["data", "info", "--json"]).json();
    assert_eq!(report["database"]["free_bytes"], 0, "{report}");

    home.run(&["start", "--port", &port.to_string()]).succeeds();
    let (status, projects) = home.call(port, "GET", "/api/v1/projects", None);
    assert_eq!(status, 200);
    assert!(
        projects
            .to_string()
            .contains(project["id"].as_str().expect("id"))
    );
    let (_, profiles) = home.call(port, "GET", "/api/v1/agents", None);
    assert!(profiles.to_string().contains("\"echo\""), "{profiles}");
    let (status, _) = home.call(port, "GET", &format!("/api/v1/sessions/{session_id}"), None);
    assert_eq!(status, 404);
}

#[test]
fn rc20_only_a_backup_named_exactly_is_removed() {
    let home = Home::new();
    let port = free_port();
    home.run(&["start", "--port", &port.to_string()]).succeeds();
    home.run(&["stop", "--yes"]).succeeds();
    let data = home.data();
    let backup = "agent-bridge.db.schema-4.1765000000000.backup";
    let other = "agent-bridge.db.schema-3.1764000000000.backup";
    for (name, text) in [(backup, "old"), (other, "older"), ("notes.backup", "mine")] {
        std::fs::write(data.join(name), text).expect("file");
    }
    let report = home.run(&["data", "info", "--json"]).json();
    let names: Vec<&str> = report["backups"]
        .as_array()
        .expect("backups")
        .iter()
        .filter_map(|backup| backup["name"].as_str())
        .collect();
    assert_eq!(names, [other, backup]);

    for refused in [
        "notes.backup",
        "agent-bridge.db",
        "../agent-bridge.db.schema-4.1765000000000.backup",
        "daemon.lock",
    ] {
        let run = home.run(&["data", "remove-backup", refused, "--yes"]);
        assert_ne!(run.code(), 0, "{refused}");
        assert!(
            run.stderr().contains("is not a database backup"),
            "{}",
            run.stderr()
        );
    }
    let unconfirmed = home.run(&["data", "remove-backup", backup]);
    assert_ne!(unconfirmed.code(), 0);
    assert!(data.join(backup).exists());

    home.run(&["data", "remove-backup", backup, "--yes"])
        .succeeds();
    assert!(!data.join(backup).exists());
    assert!(data.join(other).exists(), "the backup not named stays");
    assert!(data.join("notes.backup").exists());
    assert!(data.join("agent-bridge.db").exists());
}

/// Rows a user would not expect a maintenance run to change: real tables plus 30 MB of filler, half of
/// it deleted so that compacting has work to do.
async fn fingerprint(database: &Path) -> (String, u64) {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(SqliteConnectOptions::new().filename(database))
        .await
        .expect("database opens");
    let checked: Vec<String> = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_all(&pool)
        .await
        .expect("integrity check");
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    for table in ["projects", "agent_profiles", "sessions", "filler"] {
        for row in sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT * FROM {table} ORDER BY rowid"
        )))
        .fetch_all(&pool)
        .await
        .expect("rows")
        {
            for column in 0..row.len() {
                let value: Option<Vec<u8>> = row.try_get_unchecked(column).ok();
                value.hash(&mut hasher);
            }
        }
    }
    pool.close().await;
    (checked.join("; "), hasher.finish())
}

async fn add_filler(database: &Path) {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(SqliteConnectOptions::new().filename(database))
        .await
        .expect("database opens");
    sqlx::raw_sql("CREATE TABLE filler (id INTEGER PRIMARY KEY, data BLOB NOT NULL)")
        .execute(&pool)
        .await
        .expect("table");
    let mut state = 0x9e37_79b9_7f4a_7c15_u64;
    for id in 0..300 {
        let data: Vec<u8> = (0..200_000)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                state.to_le_bytes()[0]
            })
            .collect();
        sqlx::query("INSERT INTO filler (id, data) VALUES (?, ?)")
            .bind(id)
            .bind(data)
            .execute(&pool)
            .await
            .expect("row");
    }
    sqlx::raw_sql("DELETE FROM filler WHERE id % 2 = 0")
        .execute(&pool)
        .await
        .expect("delete");
    pool.close().await;
}

#[test]
fn rc21_a_compaction_killed_at_any_moment_leaves_the_database_whole() {
    let home = Home::new();
    let port = free_port();
    let _ = project_with_a_screen(&home, port, &unique("screen"));
    home.run(&["stop", "--yes"]).succeeds();
    let database = home.data().join("agent-bridge.db");
    let runtime = tokio::runtime::Runtime::new().expect("runtime");
    runtime.block_on(add_filler(&database));
    let (checked, expected) = runtime.block_on(fingerprint(&database));
    assert_eq!(checked, "ok");
    let before: Vec<PathBuf> = files_under(&home.data());

    let mut interrupted = 0;
    let mut mid_write = 0;
    for delay in [15, 40, 80, 150, 250, 400, 650, 1000, 1600] {
        let mut child = Command::new(env!("CARGO_BIN_EXE_agent-bridge"))
            .args(["data", "compact", "--yes"])
            .env("AGENT_BRIDGE_HOME", home.data())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("compaction starts");
        std::thread::sleep(Duration::from_millis(delay));
        if child.try_wait().expect("status").is_none() {
            child.kill().expect("kill");
            interrupted += 1;
        }
        let _ = child.wait();
        let log =
            std::fs::metadata(home.data().join("agent-bridge.db-wal")).map_or(0, |file| file.len());
        if log > 0 {
            mid_write += 1;
        }
        let (checked, found) = runtime.block_on(fingerprint(&database));
        assert_eq!(checked, "ok", "after a kill at {delay} ms");
        assert_eq!(
            found, expected,
            "the data changed after a kill at {delay} ms"
        );
        for file in files_under(&home.data()) {
            assert!(
                before.contains(&file)
                    || file.ends_with("agent-bridge.db-wal")
                    || file.ends_with("agent-bridge.db-shm"),
                "a kill at {delay} ms left {}",
                file.display()
            );
        }
    }
    assert!(
        interrupted > 0,
        "no compaction was still running when killed"
    );
    eprintln!(
        "{interrupted} of 9 compactions killed while running, {mid_write} of them leaving the write-ahead log not empty (killed during the rewrite or before the log was emptied)"
    );

    home.run(&["data", "compact", "--yes"]).succeeds();
    let (checked, found) = runtime.block_on(fingerprint(&database));
    assert_eq!((checked.as_str(), found), ("ok", expected));
    home.run(&["start", "--port", &port.to_string()]).succeeds();
    assert_eq!(home.run(&["status"]).code(), 0);
}
