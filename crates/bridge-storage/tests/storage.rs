use std::collections::BTreeMap;
use std::path::Path;

use bridge_core::model::{
    AgentProfile, GitOperation, LaunchConfiguration, OperationKind, OperationState, Project,
    Repository, Session, SessionStatus, Worktree, WorktreeOrigin,
};
use bridge_core::preferences::{CursorStyle, Preferences, Theme};
use bridge_core::presets::{ANTIGRAVITY_PRESETS, builtin_profiles};
use bridge_core::terminal::{Snapshot, TerminalSize};
use bridge_core::workspace::{Layout, SavedLayout, Workspace};
use bridge_storage::{
    ANTIGRAVITY_PROFILE_SEEDED, Database, PROFILES_SEEDED, StorageError, WorkspaceSave,
};
use uuid::Uuid;

async fn open() -> (Database, tempfile::TempDir) {
    let dir = tempfile::tempdir().expect("temporary directory");
    let database = Database::open(&dir.path().join("agent-bridge.db"))
        .await
        .expect("database opens");
    (database, dir)
}

fn project(path: &str) -> Project {
    Project {
        id: Uuid::new_v4(),
        name: "Repo".into(),
        path: path.into(),
        remote_url: None,
        position: 0,
        favorite: false,
        repository_id: None,
        created_at: 1,
        updated_at: 1,
    }
}

fn profile(id: &str) -> AgentProfile {
    AgentProfile {
        id: id.into(),
        name: "Custom".into(),
        command: "my-agent".into(),
        args: vec!["--flag".into(), "two words".into()],
        env: BTreeMap::from([("AGENT_MODE".to_owned(), "local".to_owned())]),
        adapter: None,
        verified: true,
        created_at: 2,
        updated_at: 2,
    }
}

fn session(project: &Project, profile: &AgentProfile, status: SessionStatus) -> Session {
    Session {
        id: Uuid::new_v4(),
        project_id: project.id,
        agent_profile_id: Some(profile.id.clone()),
        name: "Session".into(),
        launch_configuration: LaunchConfiguration::from_profile(profile),
        cwd: project.path.clone(),
        repository_id: None,
        worktree_id: None,
        status,
        error: None,
        started_at: Some(10),
        ended_at: None,
        exit_code: None,
        exit_signal: None,
        process_id: Some(4242),
        position: 0,
        created_at: 10,
        updated_at: 10,
    }
}

#[tokio::test]
async fn reopening_keeps_data_and_newer_schemas_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("agent-bridge.db");
    let database = Database::open(&path).await.unwrap();
    let mut repo = project("/work/repo");
    database.insert_project(&mut repo).await.unwrap();
    database.close().await;

    let database = Database::open(&path).await.unwrap();
    assert_eq!(database.list_projects().await.unwrap(), vec![repo]);
    database.close().await;

    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&path);
    let pool = sqlx::SqlitePool::connect_with(options).await.unwrap();
    sqlx::query(
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES (99, 'future', 0)",
    )
    .execute(&pool)
    .await
    .unwrap();
    pool.close().await;
    assert!(matches!(
        Database::open(&path).await,
        Err(StorageError::NewerSchema { found: 99, .. })
    ));
}

#[tokio::test]
async fn projects_are_unique_by_path() {
    let (database, _dir) = open().await;
    let mut repo = project("C:\\Users\\Dev User\\Projets\\dépôt");
    database.insert_project(&mut repo).await.unwrap();
    assert!(matches!(
        database.insert_project(&mut project(&repo.path)).await,
        Err(StorageError::Conflict(_))
    ));
    repo.name = "Renamed 漢字".into();
    repo.favorite = true;
    repo.updated_at = 5;
    assert!(database.update_project(&repo).await.unwrap());
    assert_eq!(
        database.find_project_by_path(&repo.path).await.unwrap(),
        Some(repo.clone())
    );
    assert!(database.delete_project(repo.id).await.unwrap());
    assert!(database.get_project(repo.id).await.unwrap().is_none());
}

/// The built-in profiles of rc.1 and earlier, created once when the database was new.
async fn seed_first_profiles(database: &Database) -> Vec<String> {
    let profiles = builtin_profiles(1);
    database
        .seed_profiles(PROFILES_SEEDED, &profiles[..ANTIGRAVITY_PRESETS.start])
        .await
        .expect("the first built-in profiles are seeded")
}

/// What the daemon does when it starts.
async fn seed_builtin_profiles(database: &Database) -> Vec<String> {
    let mut created = seed_first_profiles(database).await;
    let profiles = builtin_profiles(bridge_core::model::now_ms());
    created.extend(
        database
            .seed_profiles(ANTIGRAVITY_PROFILE_SEEDED, &profiles[ANTIGRAVITY_PRESETS])
            .await
            .expect("Antigravity is seeded"),
    );
    created
}

fn ids(profiles: &[AgentProfile]) -> Vec<&str> {
    profiles.iter().map(|profile| profile.id.as_str()).collect()
}

#[tokio::test]
async fn builtin_profiles_are_seeded_once() {
    let (database, _dir) = open().await;
    assert_eq!(seed_builtin_profiles(&database).await.len(), 5);
    let profiles = database.list_profiles().await.unwrap();
    assert_eq!(profiles.len(), builtin_profiles(1).len());
    for profile in &profiles {
        assert!(database.delete_profile(&profile.id).await.unwrap());
    }
    assert!(seed_builtin_profiles(&database).await.is_empty());
    assert!(database.list_profiles().await.unwrap().is_empty());
}

/// AGY-01, AGY-02, AGY-03: a new installation has Antigravity with the other built-in agents,
/// starting `agy` with nothing added.
#[tokio::test]
async fn agy03_a_new_database_has_the_antigravity_profile() {
    let (database, _dir) = open().await;
    seed_builtin_profiles(&database).await;
    let profiles = database.list_profiles().await.unwrap();
    assert_eq!(
        ids(&profiles),
        [
            "codex",
            "claude-code",
            "opencode",
            "gemini-cli",
            "antigravity"
        ]
    );
    let antigravity = database.get_profile("antigravity").await.unwrap().unwrap();
    assert_eq!(antigravity.name, "Antigravity");
    assert_eq!(antigravity.command, "agy");
    assert!(antigravity.args.is_empty());
    assert!(antigravity.env.is_empty());
    assert_eq!(antigravity.adapter, None);
    assert!(antigravity.verified);
}

/// AGY-04: a database written by the published v1.0.0-rc.1 binary (`scripts/make-db-fixture.mjs`)
/// receives Antigravity on the first start and never again; everything else stays as it was.
#[tokio::test]
async fn agy04_a_database_written_by_rc1_receives_antigravity_once() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("agent-bridge.db");
    std::fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/v1.0.0-rc.1.db"),
        &path,
    )
    .expect("fixture copied");
    let database = Database::open(&path).await.unwrap();
    let before = database.list_profiles().await.unwrap();
    let sessions = database.list_sessions().await.unwrap();
    assert_eq!(before.len(), 7);
    assert!(!before.iter().any(|profile| profile.id == "antigravity"));

    assert_eq!(seed_builtin_profiles(&database).await, ["antigravity"]);
    let after = database.list_profiles().await.unwrap();
    assert_eq!(after.len(), 8);
    assert_eq!(after[..7], before[..], "the other profiles are unchanged");
    assert_eq!(after[7].id, "antigravity");
    assert_eq!(after[7].command, "agy");
    assert_eq!(database.list_sessions().await.unwrap(), sessions);

    for _ in 0..2 {
        assert!(seed_builtin_profiles(&database).await.is_empty());
    }
    assert_eq!(database.list_profiles().await.unwrap(), after);
    database.close().await;
    assert_eq!(schema_version(&path).await, 5);
    assert_eq!(backups(dir.path()), Vec::<String>::new());
}

/// AGY-05: a profile the user already has with the id `antigravity`, or that already runs `agy`,
/// is kept as it is and no second Antigravity is added.
#[tokio::test]
async fn agy05_an_existing_antigravity_profile_is_kept_and_not_doubled() {
    let installed = if cfg!(windows) {
        r"C:\Tools\Antigravity\AGY.EXE"
    } else {
        "/home/me/.local/bin/agy"
    };
    for (id, command) in [
        ("antigravity", "agy"),
        ("antigravity", "/opt/agy/bin/agy-preview"),
        ("my-agy", "agy"),
        ("my-agy", installed),
    ] {
        let (database, _dir) = open().await;
        seed_first_profiles(&database).await;
        let mut own = profile(id);
        own.name = "My Antigravity".into();
        own.command = command.into();
        own.args = vec!["--sandbox".into()];
        database.insert_profile(&own).await.unwrap();

        assert!(
            seed_builtin_profiles(&database).await.is_empty(),
            "{id} {command}"
        );
        let profiles = database.list_profiles().await.unwrap();
        assert_eq!(profiles.len(), 5, "{id} {command}");
        assert_eq!(database.get_profile(id).await.unwrap(), Some(own));
    }
}

/// AGY-06: a built-in profile deleted before the upgrade stays deleted.
#[tokio::test]
async fn agy06_built_in_profiles_deleted_before_the_upgrade_stay_deleted() {
    let (database, _dir) = open().await;
    seed_first_profiles(&database).await;
    assert!(database.delete_profile("gemini-cli").await.unwrap());
    assert!(database.delete_profile("codex").await.unwrap());
    let mut custom = profile("custom");
    custom.created_at = 50;
    database.insert_profile(&custom).await.unwrap();

    assert_eq!(seed_builtin_profiles(&database).await, ["antigravity"]);
    assert_eq!(
        ids(&database.list_profiles().await.unwrap()),
        ["claude-code", "opencode", "custom", "antigravity"]
    );
    assert_eq!(database.get_profile("custom").await.unwrap(), Some(custom));
}

/// AGY-07: once Antigravity was added, deleting it is final.
#[tokio::test]
async fn agy07_a_deleted_antigravity_profile_does_not_come_back() {
    let (database, _dir) = open().await;
    seed_first_profiles(&database).await;
    assert_eq!(seed_builtin_profiles(&database).await, ["antigravity"]);
    assert!(database.delete_profile("antigravity").await.unwrap());
    for _ in 0..2 {
        assert!(seed_builtin_profiles(&database).await.is_empty());
    }
    assert_eq!(
        ids(&database.list_profiles().await.unwrap()),
        ["codex", "claude-code", "opencode", "gemini-cli"]
    );
}

#[tokio::test]
async fn profiles_round_trip_arguments_and_environment() {
    let (database, _dir) = open().await;
    let mut custom = profile("custom");
    database.insert_profile(&custom).await.unwrap();
    assert!(matches!(
        database.insert_profile(&custom).await,
        Err(StorageError::Conflict(_))
    ));
    custom.args.push("--verbose".into());
    custom.updated_at = 3;
    assert!(database.update_profile(&custom).await.unwrap());
    assert_eq!(database.get_profile("custom").await.unwrap(), Some(custom));
    assert!(!database.update_profile(&profile("missing")).await.unwrap());
}

#[tokio::test]
async fn sessions_keep_their_launch_snapshot_and_follow_their_project() {
    let (database, _dir) = open().await;
    let mut repo = project("/work/repo");
    let agent = profile("custom");
    database.insert_project(&mut repo).await.unwrap();
    database.insert_profile(&agent).await.unwrap();
    let mut running = session(&repo, &agent, SessionStatus::Running);
    database.save_session(&running).await.unwrap();
    running.status = SessionStatus::Exited;
    running.exit_code = Some(0);
    running.ended_at = Some(20);
    running.process_id = None;
    database.save_session(&running).await.unwrap();
    assert_eq!(
        database.get_session(running.id).await.unwrap(),
        Some(running.clone())
    );

    database.delete_profile(&agent.id).await.unwrap();
    let orphaned = database.get_session(running.id).await.unwrap().unwrap();
    assert_eq!(orphaned.agent_profile_id, None);
    assert_eq!(orphaned.launch_configuration.command, "my-agent");

    database.delete_project(repo.id).await.unwrap();
    assert!(database.list_sessions().await.unwrap().is_empty());
}

#[tokio::test]
async fn active_sessions_become_interrupted_after_a_restart() {
    let (database, _dir) = open().await;
    let mut repo = project("/work/repo");
    let agent = profile("custom");
    database.insert_project(&mut repo).await.unwrap();
    database.insert_profile(&agent).await.unwrap();
    let running = session(&repo, &agent, SessionStatus::Running);
    let stopping = session(&repo, &agent, SessionStatus::Stopping);
    let mut exited = session(&repo, &agent, SessionStatus::Exited);
    exited.exit_code = Some(1);
    for session in [&running, &stopping, &exited] {
        database.save_session(session).await.unwrap();
    }
    let snapshot = Snapshot {
        sequence: 77,
        size: TerminalSize {
            cols: 100,
            rows: 30,
        },
        data: b"\x1b[1mbold\x1b[m".to_vec(),
    };
    database
        .save_terminal_state(running.id, &snapshot, 55)
        .await
        .unwrap();

    let mut interrupted = database
        .interrupt_active_sessions("daemon restarted")
        .await
        .unwrap();
    interrupted.sort();
    let mut expected = vec![running.id, stopping.id];
    expected.sort();
    assert_eq!(interrupted, expected);

    let restored = database.get_session(running.id).await.unwrap().unwrap();
    assert_eq!(restored.status, SessionStatus::Interrupted);
    assert_eq!(restored.process_id, None);
    assert_eq!(restored.ended_at, Some(55));
    assert_eq!(restored.error.as_deref(), Some("daemon restarted"));
    assert_eq!(
        database
            .get_session(exited.id)
            .await
            .unwrap()
            .unwrap()
            .status,
        SessionStatus::Exited
    );
    assert_eq!(
        database.load_terminal_state(running.id).await.unwrap(),
        Some((snapshot, 55))
    );
}

#[tokio::test]
async fn workspace_saves_are_refused_when_their_revision_is_stale() {
    let (database, _dir) = open().await;
    let mut workspace = database.load_workspace().await.unwrap();
    assert_eq!(workspace, Workspace::default());
    workspace.layout = Layout::single(vec![Uuid::new_v4()]);
    assert_eq!(
        database.save_workspace(&workspace).await.unwrap(),
        WorkspaceSave::Saved(1)
    );
    let stored = database.load_workspace().await.unwrap();
    assert_eq!(stored.revision, 1);
    assert_eq!(stored.layout, workspace.layout);
    assert_eq!(
        database.save_workspace(&workspace).await.unwrap(),
        WorkspaceSave::Stale(1)
    );
    assert_eq!(
        database.save_workspace(&stored).await.unwrap(),
        WorkspaceSave::Saved(2)
    );
}

#[tokio::test]
async fn preferences_round_trip() {
    let (database, _dir) = open().await;
    assert_eq!(
        database.load_preferences().await.unwrap(),
        Preferences::default()
    );
    let mut preferences = Preferences::default();
    preferences.terminal.theme = Theme::TokyoNight;
    preferences.terminal.scrollback_lines = 25_000;
    preferences
        .shortcuts
        .insert("palette.open".into(), "Mod+Shift+K".into());
    database.save_preferences(&preferences).await.unwrap();
    assert_eq!(database.load_preferences().await.unwrap(), preferences);
}

#[tokio::test]
async fn projects_and_sessions_keep_a_custom_order() {
    let (database, _dir) = open().await;
    let mut ids = Vec::new();
    for path in ["/a", "/b", "/c"] {
        let mut repo = project(path);
        database.insert_project(&mut repo).await.unwrap();
        ids.push(repo.id);
    }
    let positions = |projects: Vec<Project>| -> Vec<(Uuid, i64)> {
        projects
            .iter()
            .map(|project| (project.id, project.position))
            .collect()
    };
    assert_eq!(
        positions(database.list_projects().await.unwrap()),
        vec![(ids[0], 0), (ids[1], 1), (ids[2], 2)]
    );
    let reordered = database.reorder_projects(&[ids[2], ids[0]]).await.unwrap();
    assert_eq!(
        positions(reordered),
        vec![(ids[2], 0), (ids[0], 1), (ids[1], 2)]
    );
    assert!(matches!(
        database.reorder_projects(&[Uuid::new_v4()]).await,
        Err(StorageError::Invalid(_))
    ));
    assert!(matches!(
        database.reorder_projects(&[ids[0], ids[0]]).await,
        Err(StorageError::Invalid(_))
    ));

    let agent = profile("custom");
    database.insert_profile(&agent).await.unwrap();
    let repo = database.get_project(ids[0]).await.unwrap().unwrap();
    let other = database.get_project(ids[1]).await.unwrap().unwrap();
    let mut sessions = Vec::new();
    for _ in 0..3 {
        let mut created = session(&repo, &agent, SessionStatus::Exited);
        created.position = database.next_session_position(repo.id).await.unwrap();
        database.save_session(&created).await.unwrap();
        sessions.push(created.id);
    }
    let mut foreign = session(&other, &agent, SessionStatus::Exited);
    foreign.position = database.next_session_position(other.id).await.unwrap();
    assert_eq!(foreign.position, 0);
    database.save_session(&foreign).await.unwrap();
    let reordered = database
        .reorder_sessions(repo.id, &[sessions[2]])
        .await
        .unwrap();
    assert_eq!(
        reordered
            .iter()
            .map(|session| (session.id, session.position))
            .collect::<Vec<_>>(),
        vec![(sessions[2], 0), (sessions[0], 1), (sessions[1], 2)]
    );
    assert!(matches!(
        database.reorder_sessions(repo.id, &[foreign.id]).await,
        Err(StorageError::Invalid(_))
    ));
    assert_eq!(
        database
            .get_session(foreign.id)
            .await
            .unwrap()
            .unwrap()
            .project_id,
        other.id
    );
}

#[tokio::test]
async fn named_layouts_are_unique_by_name() {
    let (database, _dir) = open().await;
    let review = SavedLayout {
        id: Uuid::new_v4(),
        name: "Review".into(),
        layout: Layout::single(vec![Uuid::new_v4()]),
        created_at: 1,
        updated_at: 1,
    };
    database.save_layout(&review).await.unwrap();
    let clash = SavedLayout {
        id: Uuid::new_v4(),
        name: "review".into(),
        ..review.clone()
    };
    assert!(matches!(
        database.save_layout(&clash).await,
        Err(StorageError::Conflict(_))
    ));
    assert_eq!(
        database.find_layout_by_name("REVIEW").await.unwrap(),
        Some(review.clone())
    );
    let renamed = SavedLayout {
        name: "Daily".into(),
        updated_at: 2,
        ..review.clone()
    };
    database.save_layout(&renamed).await.unwrap();
    assert_eq!(
        database.list_layouts().await.unwrap(),
        vec![renamed.clone()]
    );
    assert_eq!(database.count_layouts().await.unwrap(), 1);
    assert!(database.delete_layout(review.id).await.unwrap());
    assert!(database.get_layout(review.id).await.unwrap().is_none());
}

fn backups(directory: &Path) -> Vec<String> {
    std::fs::read_dir(directory)
        .expect("data directory")
        .filter_map(|entry| {
            let name = entry.ok()?.file_name().to_string_lossy().into_owned();
            name.ends_with(".backup").then_some(name)
        })
        .collect()
}

#[tokio::test]
async fn a_database_written_by_version_0_1_0_is_upgraded_without_loss() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("agent-bridge.db");
    std::fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/v0.1.0.db"),
        &path,
    )
    .unwrap();
    let database = Database::open(&path).await.unwrap();

    let found = backups(dir.path());
    assert_eq!(found.len(), 1, "one backup was written: {found:?}");
    assert!(found[0].starts_with("agent-bridge.db.schema-1."));

    let projects = database.list_projects().await.unwrap();
    assert_eq!(
        projects
            .iter()
            .map(|project| (
                project.name.as_str(),
                project.path.as_str(),
                project.position,
                project.favorite
            ))
            .collect::<Vec<_>>(),
        vec![
            ("alpha app", "/home/user/projects/alpha-app", 0, false),
            ("Zeta service", "/home/user/projects/zeta-service", 1, false),
        ]
    );
    let (alpha, zeta) = (projects[0].id, projects[1].id);

    let profiles = database.list_profiles().await.unwrap();
    assert_eq!(profiles.len(), 5);
    let custom = profiles
        .iter()
        .find(|profile| profile.id == "line-echo")
        .unwrap();
    assert_eq!(custom.args, vec!["lines".to_owned()]);
    assert_eq!(custom.env["FIXTURE_MODE"], "demo");

    let sessions = database.list_sessions().await.unwrap();
    let summary: Vec<(&str, Uuid, i64, SessionStatus)> = sessions
        .iter()
        .map(|session| {
            (
                session.name.as_str(),
                session.project_id,
                session.position,
                session.status,
            )
        })
        .collect();
    assert!(summary.contains(&("first", alpha, 0, SessionStatus::Exited)));
    assert!(summary.contains(&("second", alpha, 1, SessionStatus::Exited)));
    assert!(summary.contains(&("third", zeta, 0, SessionStatus::Exited)));
    for session in &sessions {
        assert_eq!(
            session.launch_configuration.profile_id.as_deref(),
            Some("line-echo")
        );
        assert_eq!(session.launch_configuration.env["FIXTURE_MODE"], "demo");
        let (snapshot, _) = database
            .load_terminal_state(session.id)
            .await
            .unwrap()
            .expect("terminal state kept");
        assert!(!snapshot.data.is_empty());
    }
    let by_name = |name: &str| {
        sessions
            .iter()
            .find(|session| session.name == name)
            .unwrap()
            .id
    };

    let workspace = database.load_workspace().await.unwrap();
    assert_eq!(workspace.revision, 0);
    assert_eq!(workspace.selected_project, Some(alpha));
    assert_eq!(workspace.collapsed_projects, vec![zeta]);
    assert_eq!(workspace.recent_sessions, vec![by_name("third")]);
    assert_eq!(workspace.layout.focused_group.as_deref(), Some("group-4"));
    assert_eq!(
        workspace
            .layout
            .groups()
            .iter()
            .map(|group| group.tabs.clone())
            .collect::<Vec<_>>(),
        vec![
            vec![by_name("first")],
            vec![by_name("second")],
            vec![],
            vec![by_name("third")]
        ]
    );

    let preferences = database.load_preferences().await.unwrap();
    assert_eq!(preferences.terminal.font_size, 15);
    assert!((preferences.terminal.line_height - 1.4).abs() < 1e-9);
    assert_eq!(preferences.terminal.cursor_style, CursorStyle::Bar);
    assert!(!preferences.terminal.cursor_blink);
    assert_eq!(preferences.terminal.scrollback_lines, 10_000);
    assert!(!preferences.confirm_before_stop);
    database.close().await;

    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&path);
    let pool = sqlx::SqlitePool::connect_with(options).await.unwrap();
    let kept: String = sqlx::query_scalar("SELECT value FROM metadata WHERE key = 'workspace_v1'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(kept.contains(r#""layout":"quad""#));
    pool.close().await;

    let reopened = Database::open(&path).await.unwrap();
    assert_eq!(reopened.list_projects().await.unwrap(), projects);
    assert_eq!(
        backups(dir.path()).len(),
        1,
        "no second backup once upgraded"
    );
    reopened.close().await;

    let backup = dir.path().join(&found[0]);
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&backup);
    let pool = sqlx::SqlitePool::connect_with(options).await.unwrap();
    let version: i64 = sqlx::query_scalar("SELECT MAX(version) FROM schema_migrations")
        .fetch_one(&pool)
        .await
        .unwrap();
    let state: String = sqlx::query_scalar("SELECT state FROM workspace_state")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(version, 1);
    assert!(state.contains(r#""layout":"quad""#));
    pool.close().await;
}

#[tokio::test]
async fn a_failed_upgrade_leaves_the_version_0_1_0_database_as_it_was() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("agent-bridge.db");
    std::fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/v0.1.0.db"),
        &path,
    )
    .unwrap();
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&path);
    let pool = sqlx::SqlitePool::connect_with(options.clone())
        .await
        .unwrap();
    sqlx::raw_sql("CREATE TABLE layouts (blocking INTEGER)")
        .execute(&pool)
        .await
        .unwrap();
    let projects_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM projects")
        .fetch_one(&pool)
        .await
        .unwrap();
    pool.close().await;

    assert!(Database::open(&path).await.is_err());
    assert_eq!(backups(dir.path()).len(), 1);

    let pool = sqlx::SqlitePool::connect_with(options).await.unwrap();
    let version: i64 = sqlx::query_scalar("SELECT MAX(version) FROM schema_migrations")
        .fetch_one(&pool)
        .await
        .unwrap();
    let position_columns: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('projects') WHERE name = 'position'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let projects_after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM projects")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(version, 1);
    assert_eq!(position_columns, 0);
    assert_eq!(projects_after, projects_before);
    sqlx::raw_sql("DROP TABLE layouts")
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;

    let database = Database::open(&path).await.unwrap();
    assert_eq!(
        i64::try_from(database.list_projects().await.unwrap().len()).unwrap(),
        projects_before
    );
    database.close().await;
}

#[tokio::test]
async fn browser_sessions_expire() {
    let (database, _dir) = open().await;
    database.insert_browser_session("aa", 1, 100).await.unwrap();
    database.insert_browser_session("bb", 1, 300).await.unwrap();
    database.extend_browser_session("aa", 250).await.unwrap();
    assert_eq!(database.browser_sessions(200).await.unwrap().len(), 2);
    let remaining = database.browser_sessions(260).await.unwrap();
    assert_eq!(remaining, vec![("bb".to_owned(), 300)]);
    database.delete_browser_session("bb").await.unwrap();
    assert!(database.browser_sessions(0).await.unwrap().is_empty());
}

fn v0_2_3_database(dir: &Path) -> std::path::PathBuf {
    let path = dir.join("agent-bridge.db");
    std::fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/v0.2.3.db"),
        &path,
    )
    .expect("fixture copied");
    path
}

async fn schema_version(path: &Path) -> i64 {
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(path);
    let pool = sqlx::SqlitePool::connect_with(options)
        .await
        .expect("database opens");
    let version = sqlx::query_scalar("SELECT MAX(version) FROM schema_migrations")
        .fetch_one(&pool)
        .await
        .expect("schema version");
    pool.close().await;
    version
}

#[tokio::test]
async fn a_database_written_by_version_0_2_3_is_upgraded_without_loss() {
    let dir = tempfile::tempdir().unwrap();
    let path = v0_2_3_database(dir.path());
    assert_eq!(schema_version(&path).await, 2);
    let database = Database::open(&path).await.unwrap();
    let found = backups(dir.path());
    assert_eq!(found.len(), 1, "one backup was written: {found:?}");
    assert!(found[0].starts_with("agent-bridge.db.schema-2."));

    let projects = database.list_projects().await.unwrap();
    let id = |text: &str| Uuid::parse_str(text).unwrap();
    assert_eq!(
        projects
            .iter()
            .map(|project| (
                project.id,
                project.name.as_str(),
                project.path.as_str(),
                project.position,
                project.favorite,
                project.repository_id
            ))
            .collect::<Vec<_>>(),
        vec![
            (
                id("57c70b42-e464-42e6-8393-64958249153e"),
                "Alpha",
                r"C:\abfix\projects\alpha",
                0,
                false,
                None
            ),
            (
                id("65e348cd-b055-4e4f-8659-4dfa46bd06af"),
                "Alpha feature",
                r"C:\abfix\projects\alpha feature",
                1,
                false,
                None
            ),
            (
                id("3d88340c-f189-48c1-8614-7e1d87b296e0"),
                "Alpha clone",
                r"C:\abfix\projects\alpha-clone",
                2,
                true,
                None
            ),
            (
                id("ba5522d8-29f5-4e4a-9331-32daf5a47d02"),
                "Gone",
                r"C:\abfix\projects\gone",
                3,
                false,
                None
            ),
        ]
    );

    let sessions = database.list_sessions().await.unwrap();
    assert_eq!(sessions.len(), 5);
    for (session_id, name, project) in [
        (
            "369b3e57-2edc-47d3-8f45-5a868a05549e",
            "first",
            &projects[0],
        ),
        (
            "0d67c98e-ff5f-43ae-bfe0-182821524e4c",
            "second",
            &projects[0],
        ),
        (
            "260b875b-3fa5-4316-9b18-25bff8e8f770",
            "third",
            &projects[1],
        ),
        (
            "c21b2cbf-8134-4dee-b7cf-7484fcfebc8f",
            "fourth",
            &projects[2],
        ),
        (
            "dc9a168f-7610-4c6d-8a60-873891725beb",
            "fifth",
            &projects[3],
        ),
    ] {
        let session = sessions
            .iter()
            .find(|session| session.id == id(session_id))
            .unwrap();
        assert_eq!(session.name, name);
        assert_eq!(session.project_id, project.id);
        assert_eq!(session.cwd, project.path);
        assert_eq!(session.status, SessionStatus::Exited);
        assert_eq!(session.exit_code, Some(0));
        assert_eq!((session.repository_id, session.worktree_id), (None, None));
        assert_eq!(
            session.launch_configuration.args,
            vec!["--version".to_owned()]
        );
        assert_eq!(session.launch_configuration.env["FIXTURE_MODE"], "v0.2.3");
        let (snapshot, _) = database
            .load_terminal_state(session.id)
            .await
            .unwrap()
            .expect("terminal state kept");
        assert!(snapshot.data.starts_with(b"git version"));
    }

    let profiles = database.list_profiles().await.unwrap();
    assert_eq!(profiles.len(), 5);
    let custom = profiles
        .iter()
        .find(|profile| profile.id == "git-version")
        .unwrap();
    assert_eq!(custom.command, "git");
    assert_eq!(custom.env["FIXTURE_MODE"], "v0.2.3");

    let workspace = database.load_workspace().await.unwrap();
    assert_eq!(workspace.revision, 1);
    assert_eq!(workspace.selected_project, Some(projects[0].id));
    assert_eq!(workspace.collapsed_projects, vec![projects[3].id]);
    assert_eq!(
        workspace.recent_sessions,
        vec![
            id("260b875b-3fa5-4316-9b18-25bff8e8f770"),
            id("369b3e57-2edc-47d3-8f45-5a868a05549e")
        ]
    );
    assert_eq!(
        database
            .load_preferences()
            .await
            .unwrap()
            .terminal
            .font_size,
        15
    );
    assert_eq!(
        database
            .list_layouts()
            .await
            .unwrap()
            .iter()
            .map(|layout| layout.name.as_str())
            .collect::<Vec<_>>(),
        vec!["Review"]
    );
    assert!(database.list_repositories().await.unwrap().is_empty());
    assert!(database.list_worktrees().await.unwrap().is_empty());
    database.close().await;
    assert_eq!(schema_version(&path).await, 5);

    let reopened = Database::open(&path).await.unwrap();
    assert_eq!(reopened.list_projects().await.unwrap(), projects);
    assert_eq!(
        backups(dir.path()).len(),
        1,
        "no second backup once upgraded"
    );
    reopened.close().await;
    assert_eq!(schema_version(&dir.path().join(&found[0])).await, 2);
}

#[tokio::test]
async fn a_failed_upgrade_leaves_the_version_0_2_3_database_as_it_was() {
    let dir = tempfile::tempdir().unwrap();
    let path = v0_2_3_database(dir.path());
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&path);
    let pool = sqlx::SqlitePool::connect_with(options.clone())
        .await
        .unwrap();
    sqlx::raw_sql("CREATE TABLE worktrees (blocking INTEGER)")
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;

    assert!(Database::open(&path).await.is_err());
    assert_eq!(schema_version(&path).await, 2);
    let pool = sqlx::SqlitePool::connect_with(options).await.unwrap();
    let added: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('projects') WHERE name = 'repository_id'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let repositories: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'repositories'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((added, repositories), (0, 0));
    sqlx::raw_sql("DROP TABLE worktrees")
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;

    let database = Database::open(&path).await.unwrap();
    assert_eq!(database.list_projects().await.unwrap().len(), 4);
    assert_eq!(database.list_sessions().await.unwrap().len(), 5);
    database.close().await;
}

fn worktree(
    repository: &Repository,
    project: &Project,
    path: &str,
    origin: WorktreeOrigin,
) -> Worktree {
    let name = path.rsplit('/').next().unwrap_or(path);
    Worktree {
        id: Uuid::new_v4(),
        repository_id: repository.id,
        project_id: project.id,
        name: name.to_owned(),
        path: path.to_owned(),
        admin_dir: format!("/work/repo/.git/worktrees/{name}"),
        origin,
        created_at: 5,
        updated_at: 5,
    }
}

#[tokio::test]
async fn repositories_and_worktrees_keep_session_history_when_removed() {
    let (database, _dir) = open().await;
    let repository = database.ensure_repository("/work/repo/.git").await.unwrap();
    assert_eq!(
        database.ensure_repository("/work/repo/.git").await.unwrap(),
        repository
    );
    let other = database
        .ensure_repository("/work/clone/.git")
        .await
        .unwrap();
    assert_ne!(other.id, repository.id);

    let mut repo = project("/work/repo");
    repo.repository_id = Some(repository.id);
    database.insert_project(&mut repo).await.unwrap();
    assert_eq!(
        database
            .get_project(repo.id)
            .await
            .unwrap()
            .unwrap()
            .repository_id,
        Some(repository.id)
    );
    let home = worktree(&repository, &repo, "/work/repo", WorktreeOrigin::Imported);
    let feature = worktree(
        &repository,
        &repo,
        "/work/trees/feature",
        WorktreeOrigin::Managed,
    );
    database.insert_worktree(&home).await.unwrap();
    database.insert_worktree(&feature).await.unwrap();
    let mut duplicate = worktree(
        &repository,
        &repo,
        "/work/trees/feature",
        WorktreeOrigin::Managed,
    );
    duplicate.id = Uuid::new_v4();
    assert!(matches!(
        database.insert_worktree(&duplicate).await,
        Err(StorageError::Conflict(_))
    ));
    assert_eq!(database.project_worktrees(repo.id).await.unwrap().len(), 2);
    assert_eq!(
        database
            .repository_worktrees(repository.id)
            .await
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        database
            .find_worktree_by_path("/work/trees/feature")
            .await
            .unwrap(),
        Some(feature.clone())
    );

    let profile = profile("custom");
    database.insert_profile(&profile).await.unwrap();
    let historical = session(&repo, &profile, SessionStatus::Exited);
    database.save_session(&historical).await.unwrap();
    assert_eq!(
        database
            .associate_sessions(repo.id, "/work/repo", repository.id, home.id)
            .await
            .unwrap(),
        1
    );
    let mut in_feature = session(&repo, &profile, SessionStatus::Exited);
    in_feature.cwd = feature.path.clone();
    in_feature.repository_id = Some(repository.id);
    in_feature.worktree_id = Some(feature.id);
    database.save_session(&in_feature).await.unwrap();

    assert!(
        database
            .relocate_worktree(
                feature.id,
                "/work/moved/feature",
                "/work/repo/.git/worktrees/feature"
            )
            .await
            .unwrap()
    );
    assert!(database.delete_worktree(feature.id).await.unwrap());
    assert!(!database.delete_worktree(feature.id).await.unwrap());
    let kept = database.get_session(in_feature.id).await.unwrap().unwrap();
    assert_eq!(kept.worktree_id, Some(feature.id));
    assert_eq!(kept.cwd, "/work/trees/feature");
    let associated = database.get_session(historical.id).await.unwrap().unwrap();
    assert_eq!(associated.worktree_id, Some(home.id));
    assert_eq!(associated.cwd, "/work/repo");

    assert!(database.delete_project(repo.id).await.unwrap());
    assert!(database.list_worktrees().await.unwrap().is_empty());
    assert_eq!(database.list_repositories().await.unwrap().len(), 2);
}

#[tokio::test]
async fn git_operations_are_recorded_and_interrupted_ones_found_again() {
    let (database, _dir) = open().await;
    let repository = database.ensure_repository("/work/repo/.git").await.unwrap();
    let mut repo = project("/work/repo");
    database.insert_project(&mut repo).await.unwrap();
    let mut operation = GitOperation {
        id: Uuid::new_v4(),
        kind: OperationKind::CreateWorktree,
        project_id: repo.id,
        repository_id: repository.id,
        worktree_id: None,
        request: serde_json::json!({ "path": "/work/trees/api", "branch": "api" }),
        state: OperationState::Running,
        error_code: None,
        error: None,
        created_at: 7,
        finished_at: None,
    };
    database.insert_operation(&operation).await.unwrap();
    assert!(matches!(
        database.insert_operation(&operation).await,
        Err(StorageError::Conflict(_))
    ));
    assert_eq!(
        database.get_operation(operation.id).await.unwrap(),
        Some(operation.clone())
    );

    let mut second = operation.clone();
    second.id = Uuid::new_v4();
    second.kind = OperationKind::SwitchBranch;
    database.insert_operation(&second).await.unwrap();
    second.state = OperationState::Succeeded;
    second.finished_at = Some(9);
    database.finish_operation(&second).await.unwrap();

    assert_eq!(database.interrupt_running_operations().await.unwrap(), 1);
    let interrupted = database.get_operation(operation.id).await.unwrap().unwrap();
    assert_eq!(interrupted.state, OperationState::Interrupted);
    assert_eq!(interrupted.error_code.as_deref(), Some("interrupted"));
    assert_eq!(
        database
            .unresolved_operations(repository.id)
            .await
            .unwrap()
            .iter()
            .map(|operation| operation.id)
            .collect::<Vec<_>>(),
        vec![operation.id]
    );
    operation.state = OperationState::Recovered;
    operation.worktree_id = Some(Uuid::new_v4());
    operation.finished_at = Some(11);
    database.finish_operation(&operation).await.unwrap();
    assert!(
        database
            .unresolved_operations(repository.id)
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        database
            .get_operation(second.id)
            .await
            .unwrap()
            .unwrap()
            .state,
        OperationState::Succeeded
    );
}

// Every row of every table, as text, so an upgrade that changes or drops a
// value is noticed whatever the table.
async fn table_contents(path: &Path) -> BTreeMap<String, Vec<String>> {
    table_contents_as(path, path).await
}

// Reads the tables and columns `schema` has, so a table or column a later
// version added does not hide whether the earlier rows were kept.
async fn table_contents_as(path: &Path, schema: &Path) -> BTreeMap<String, Vec<String>> {
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(schema);
    let schema_pool = sqlx::SqlitePool::connect_with(options)
        .await
        .expect("database opens");
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(path);
    let pool = sqlx::SqlitePool::connect_with(options)
        .await
        .expect("database opens");
    let tables: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .fetch_all(&schema_pool)
    .await
    .expect("tables");
    let mut contents = BTreeMap::new();
    for table in tables {
        let columns: Vec<String> =
            sqlx::query_scalar("SELECT name FROM pragma_table_info(?) ORDER BY cid")
                .bind(table.as_str())
                .fetch_all(&schema_pool)
                .await
                .expect("columns");
        let columns: Vec<String> = columns
            .iter()
            .map(|name| format!("quote(\"{name}\")"))
            .collect();
        // The table and column names come from the schema, not from input.
        let sql = format!(
            "SELECT json_array({}) FROM {table} ORDER BY rowid",
            columns.join(", ")
        );
        let rows: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
            .fetch_all(&pool)
            .await
            .unwrap_or_else(|error| panic!("{table}: {error}"));
        contents.insert(table, rows);
    }
    pool.close().await;
    schema_pool.close().await;
    contents
}

#[tokio::test]
async fn sup24_a_database_written_by_version_0_3_0_is_upgraded_without_loss() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("agent-bridge.db");
    std::fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/v0.3.0.db"),
        &path,
    )
    .expect("fixture copied");
    assert_eq!(schema_version(&path).await, 3);
    let before = table_contents(&path).await;
    assert_eq!(before["sessions"].len(), 3);
    assert_eq!(before["worktrees"].len(), 3);

    let database = Database::open(&path).await.unwrap();
    let found = backups(dir.path());
    assert_eq!(found.len(), 1, "one backup was written: {found:?}");
    assert!(found[0].starts_with("agent-bridge.db.schema-3."));
    let preferences = database.load_preferences().await.unwrap();
    assert_eq!(preferences.terminal.scrollback_lines, 5000);
    assert!(!preferences.confirm_before_stop);
    assert_eq!(preferences.supervision.silence_seconds, 300);
    assert!(preferences.supervision.resource_sampling);
    assert!(!preferences.supervision.desktop_notifications);
    assert_eq!(preferences.supervision.retention_days, 30);
    let sessions = database.list_sessions().await.unwrap();
    assert_eq!(sessions.len(), 3);
    assert!(sessions.iter().any(|session| session.exit_code == Some(3)));
    assert_eq!(
        database.latest_executions().await.unwrap().len(),
        0,
        "no run is invented"
    );
    assert_eq!(database.event_range().await.unwrap(), (None, None));
    database.close().await;

    assert_eq!(schema_version(&path).await, 5);
    let backup = dir.path().join(&found[0]);
    let mut after = table_contents_as(&path, &backup).await;
    let migrations = after.get_mut("schema_migrations").unwrap();
    assert_eq!(migrations.len(), 5);
    migrations.truncate(3);
    assert_eq!(
        after, before,
        "every row written by v0.3.0 is kept as it was"
    );

    assert_eq!(schema_version(&backup).await, 3);
    assert_eq!(
        table_contents(&backup).await,
        before,
        "the backup is the v0.3.0 database"
    );
}

#[tokio::test]
async fn ext32_a_database_written_by_version_0_4_0_is_upgraded_without_loss() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("agent-bridge.db");
    std::fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/v0.4.0.db"),
        &path,
    )
    .expect("fixture copied");
    assert_eq!(schema_version(&path).await, 4);
    let before = table_contents(&path).await;
    assert_eq!(before["sessions"].len(), 2);
    assert_eq!(before["supervision_events"].len(), 7);
    assert_eq!(before["notifications"].len(), 2);

    let database = Database::open(&path).await.unwrap();
    let found = backups(dir.path());
    assert_eq!(found.len(), 1, "one backup was written: {found:?}");
    assert!(found[0].starts_with("agent-bridge.db.schema-4."));
    let profiles = database.list_profiles().await.unwrap();
    assert_eq!(profiles.len(), 6);
    assert!(
        profiles
            .iter()
            .all(|profile| profile.verified && profile.adapter.is_none()),
        "profiles made before 0.5.0 stay usable and get no adapter"
    );
    let custom = profiles
        .iter()
        .find(|profile| profile.id == "fixture-agent")
        .expect("custom profile kept");
    assert_eq!(custom.env.len(), 2);
    let preferences = database.load_preferences().await.unwrap();
    assert_eq!(preferences.terminal.scrollback_lines, 10_000);
    assert_eq!(preferences.supervision.silence_seconds, 600);
    assert_eq!(preferences.supervision.retention_days, 14);
    let sessions = database.list_sessions().await.unwrap();
    assert!(sessions.iter().any(|session| session.exit_code == Some(3)));
    assert_eq!(database.latest_executions().await.unwrap().len(), 2);
    let events = database
        .list_events(&bridge_storage::EventQuery {
            limit: 100,
            ..bridge_storage::EventQuery::default()
        })
        .await
        .unwrap();
    assert_eq!(events.len(), 7);
    let rules = database.list_rules().await.unwrap();
    let custom_rule = rules
        .iter()
        .find(|rule| !rule.builtin)
        .expect("custom rule kept");
    assert_eq!(custom_rule.name, "Feature branch changed");
    assert_eq!(custom_rule.cooldown_seconds, 120);
    assert!(database.list_tokens().await.unwrap().is_empty());
    assert!(database.list_integrations().await.unwrap().is_empty());
    database.close().await;

    assert_eq!(schema_version(&path).await, 5);
    let backup = dir.path().join(&found[0]);
    let mut after = table_contents_as(&path, &backup).await;
    let migrations = after.get_mut("schema_migrations").unwrap();
    assert_eq!(migrations.len(), 5);
    migrations.truncate(4);
    assert_eq!(
        after, before,
        "every row written by v0.4.0 is kept as it was"
    );

    assert_eq!(schema_version(&backup).await, 4);
    assert_eq!(
        table_contents(&backup).await,
        before,
        "the backup is the v0.4.0 database"
    );
}

/// RC-38: databases written by the published v0.5.0, v0.5.1 and v1.0.0-rc.1 binaries
/// (`scripts/make-db-fixture.mjs`) already have the current schema, so this version opens them as
/// they are: no migration, no backup, every row unchanged. v0.5.1 can therefore open them again
/// after this version used them.
#[tokio::test]
async fn rc38_databases_written_by_versions_0_5_0_0_5_1_and_1_0_0_rc_1_open_unchanged() {
    for version in ["v0.5.0", "v0.5.1", "v1.0.0-rc.1"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("agent-bridge.db");
        std::fs::copy(
            Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("tests/fixtures/{version}.db")),
            &path,
        )
        .expect("fixture copied");
        assert_eq!(schema_version(&path).await, 5, "{version}");
        assert_eq!(Database::schema_version(), 5, "schema 5 is kept");
        let before = table_contents(&path).await;

        let database = Database::open(&path).await.unwrap();
        assert_eq!(
            backups(dir.path()),
            Vec::<String>::new(),
            "{version}: no migration, no backup"
        );
        let profiles = database.list_profiles().await.unwrap();
        assert_eq!(profiles.len(), 7, "{version}");
        let custom = profiles
            .iter()
            .find(|profile| profile.id == "fixture-agent")
            .expect("custom profile kept");
        assert_eq!(custom.env.len(), 2);
        let shared = profiles
            .iter()
            .find(|profile| profile.id == "shared-agent")
            .expect("imported profile kept");
        assert!(
            !shared.verified,
            "{version}: an imported profile stays to be reviewed"
        );
        let sessions = database.list_sessions().await.unwrap();
        assert_eq!(sessions.len(), 2);
        assert!(sessions.iter().any(|session| session.exit_code == Some(3)));
        for session in &sessions {
            assert!(
                database
                    .load_terminal_state(session.id)
                    .await
                    .unwrap()
                    .is_some(),
                "{version}: the saved screen of {} is kept",
                session.name
            );
        }
        let preferences = database.load_preferences().await.unwrap();
        assert_eq!(preferences.terminal.scrollback_lines, 10_000);
        assert_eq!(preferences.supervision.retention_days, 14);
        assert_eq!(database.list_layouts().await.unwrap().len(), 1);
        let events = database
            .list_events(&bridge_storage::EventQuery {
                limit: 100,
                ..bridge_storage::EventQuery::default()
            })
            .await
            .unwrap();
        assert_eq!(events.len(), 7, "{version}");
        assert!(
            database
                .list_rules()
                .await
                .unwrap()
                .iter()
                .any(|rule| rule.name == "Feature branch changed")
        );
        let tokens = database.list_tokens().await.unwrap();
        assert_eq!(tokens.len(), 2);
        assert_eq!(
            tokens
                .iter()
                .filter(|token| token.revoked_at.is_some())
                .count(),
            1
        );
        let integrations = database.list_integrations().await.unwrap();
        for id in ["claude-code", "fixture-adapter"] {
            assert!(
                integrations
                    .iter()
                    .any(|record| record.id == id && record.enabled),
                "{version}: {id} stays on"
            );
        }
        database.close().await;

        assert_eq!(schema_version(&path).await, 5);
        assert_eq!(
            table_contents(&path).await,
            before,
            "{version}: every row is kept as it was"
        );
    }
}

/// RC-F08: what a token limited to some projects or one session sees is read without the rest,
/// and is the same as reading everything and keeping its part.
#[tokio::test]
async fn sessions_and_runs_within_a_limit_are_those_of_everything_kept_to_it() {
    use bridge_core::supervision::{Execution, ExecutionState};
    use bridge_storage::SessionsWithin;
    let (database, _dir) = open().await;
    let mut first = project("/work/first");
    database.insert_project(&mut first).await.unwrap();
    let mut second = project("/work/second");
    database.insert_project(&mut second).await.unwrap();
    let profile = profile("within");
    database.insert_profile(&profile).await.unwrap();
    let mut all = Vec::new();
    for (index, owner) in [&first, &second, &first, &second, &second]
        .into_iter()
        .enumerate()
    {
        let mut item = session(owner, &profile, SessionStatus::Exited);
        item.position = i64::try_from(index).unwrap();
        database.save_session(&item).await.unwrap();
        for number in 1..=i64::try_from(index % 3 + 1).unwrap() {
            database
                .insert_execution(&Execution {
                    id: Uuid::new_v4(),
                    session_id: item.id,
                    number,
                    session_name: item.name.clone(),
                    project_id: Some(owner.id),
                    repository_id: None,
                    worktree_id: None,
                    worktree_path: None,
                    branch: None,
                    profile_id: Some(profile.id.clone()),
                    profile_name: profile.name.clone(),
                    program: "within".into(),
                    process_id: None,
                    state: ExecutionState::Exited,
                    stop_reason: None,
                    exit_code: Some(number),
                    exit_signal: None,
                    error: None,
                    started_at: 100 + number,
                    ended_at: Some(200 + number),
                })
                .await
                .unwrap();
        }
        all.push(item);
    }
    let everything = database.list_sessions().await.unwrap();
    let ids = |sessions: &[Session]| sessions.iter().map(|item| item.id).collect::<Vec<_>>();
    for projects in [
        vec![first.id],
        vec![second.id],
        vec![first.id, second.id],
        vec![],
    ] {
        let within = database
            .list_sessions_within(SessionsWithin::Projects(&projects))
            .await
            .unwrap();
        let kept: Vec<Session> = everything
            .iter()
            .filter(|item| projects.contains(&item.project_id))
            .cloned()
            .collect();
        assert_eq!(ids(&within), ids(&kept), "{projects:?}");
    }
    let one = database
        .list_sessions_within(SessionsWithin::Session(all[3].id))
        .await
        .unwrap();
    assert_eq!(ids(&one), vec![all[3].id]);

    let latest = database.latest_executions().await.unwrap();
    let wanted = [all[1].id, all[2].id, all[4].id];
    let mut of = database.latest_executions_of(&wanted).await.unwrap();
    let mut expected: Vec<Execution> = latest
        .into_iter()
        .filter(|run| wanted.contains(&run.session_id))
        .collect();
    of.sort_by_key(|run| run.id);
    expected.sort_by_key(|run| run.id);
    assert_eq!(of, expected);
    assert_eq!(of.len(), 3);
    assert!(of.iter().all(|run| run.number == run.exit_code.unwrap()));
    assert!(database.latest_executions_of(&[]).await.unwrap().is_empty());
}

#[tokio::test]
async fn sup17_retention_removes_the_oldest_records_and_nothing_else() {
    use bridge_core::supervision::{
        Category, EventKind, EventPayload, EventSource, Execution, ExecutionState, Severity,
        StopReason, SupervisionEvent,
    };
    use bridge_storage::EventQuery;
    let (database, _dir) = open().await;
    let mut project = project("/work/retention");
    database.insert_project(&mut project).await.unwrap();
    let profile = profile("retained");
    database.insert_profile(&profile).await.unwrap();
    let session = session(&project, &profile, SessionStatus::Exited);
    database.save_session(&session).await.unwrap();
    let now = bridge_core::model::now_ms();
    let day = 24 * 60 * 60 * 1000;
    let event = |occurred_at: i64| SupervisionEvent {
        id: Uuid::new_v4(),
        sequence: 0,
        occurred_at,
        kind: EventKind::TerminalIdle,
        category: Category::Terminal,
        source: EventSource::Terminal,
        severity: Severity::Info,
        project_id: Some(project.id),
        repository_id: None,
        worktree_id: None,
        session_id: Some(session.id),
        execution_id: None,
        subject: Some("retained".into()),
        summary: "No output for 5 minutes".into(),
        payload: EventPayload::Silence { seconds: 300 },
    };
    let mut old: Vec<SupervisionEvent> = (0..50).map(|_| event(now - 40 * day)).collect();
    database.insert_events(&mut old).await.unwrap();
    let mut recent: Vec<SupervisionEvent> =
        (0..250).map(|index| event(now - 1000 + index)).collect();
    database.insert_events(&mut recent).await.unwrap();
    let stored = database
        .list_events(&EventQuery {
            limit: 500,
            ..EventQuery::default()
        })
        .await
        .unwrap();
    assert_eq!(stored.len(), 300);
    for number in 1..=4 {
        database
            .insert_execution(&Execution {
                id: Uuid::new_v4(),
                session_id: session.id,
                number,
                session_name: session.name.clone(),
                project_id: Some(project.id),
                repository_id: None,
                worktree_id: None,
                worktree_path: None,
                branch: None,
                profile_id: Some(profile.id.clone()),
                profile_name: profile.name.clone(),
                program: "retained".into(),
                process_id: None,
                state: ExecutionState::Exited,
                stop_reason: Some(StopReason::ProcessExit),
                exit_code: Some(0),
                exit_signal: None,
                error: None,
                started_at: now - 10_000 + number,
                ended_at: Some(now - 5_000 + number),
            })
            .await
            .unwrap();
    }
    // The oldest run is still going: it is never removed, whatever its age.
    database
        .insert_execution(&Execution {
            id: Uuid::new_v4(),
            session_id: session.id,
            number: 0,
            session_name: session.name.clone(),
            project_id: Some(project.id),
            repository_id: None,
            worktree_id: None,
            worktree_path: None,
            branch: None,
            profile_id: Some(profile.id.clone()),
            profile_name: profile.name.clone(),
            program: "retained".into(),
            process_id: Some(4242),
            state: ExecutionState::Running,
            stop_reason: None,
            exit_code: None,
            exit_signal: None,
            error: None,
            started_at: now - 60 * day,
            ended_at: None,
        })
        .await
        .unwrap();

    let mut total = 0;
    loop {
        let trimmed = database
            .trim_supervision(now - 30 * day, 200, 5000, 2, 40)
            .await
            .unwrap();
        assert!(trimmed.events <= 40, "trimming works in bounded batches");
        total += trimmed.events;
        if trimmed.events + trimmed.executions == 0 {
            break;
        }
    }
    assert_eq!(total, 100, "the 50 old events and the 50 beyond the limit");
    let page = database
        .list_events(&EventQuery {
            limit: 500,
            ..EventQuery::default()
        })
        .await
        .unwrap();
    assert_eq!(page.len(), 200);
    assert!(
        page.iter().all(|event| event.occurred_at > now - day),
        "recent events are kept"
    );
    assert_eq!(
        page[0].sequence,
        recent.last().unwrap().sequence,
        "newest first"
    );
    let runs = database.session_executions(session.id, 10).await.unwrap();
    assert_eq!(
        runs.iter().map(|run| run.number).collect::<Vec<_>>(),
        vec![4, 3, 0],
        "the two newest finished runs and the run still going"
    );
    assert!(
        database.get_session(session.id).await.unwrap().is_some(),
        "sessions are not trimmed"
    );
    assert_eq!(database.list_projects().await.unwrap().len(), 1);
}

// Every session list reads the latest runs. Runs of deleted sessions stay in
// the history, and reading them made each list cost more as sessions came and
// went (N-06).
#[tokio::test]
async fn n06_the_latest_runs_are_those_of_sessions_that_still_exist() {
    use bridge_core::supervision::{Execution, ExecutionState, StopReason};
    let (database, _dir) = open().await;
    let mut project = project("/work/runs");
    database.insert_project(&mut project).await.unwrap();
    let profile = profile("runs");
    database.insert_profile(&profile).await.unwrap();
    let kept = session(&project, &profile, SessionStatus::Exited);
    database.save_session(&kept).await.unwrap();
    let deleted = session(&project, &profile, SessionStatus::Exited);
    database.save_session(&deleted).await.unwrap();
    let now = bridge_core::model::now_ms();
    for (owner, number) in [(&kept, 1), (&kept, 2), (&deleted, 1)] {
        database
            .insert_execution(&Execution {
                id: Uuid::new_v4(),
                session_id: owner.id,
                number,
                session_name: owner.name.clone(),
                project_id: Some(project.id),
                repository_id: None,
                worktree_id: None,
                worktree_path: None,
                branch: None,
                profile_id: Some(profile.id.clone()),
                profile_name: profile.name.clone(),
                program: "runs".into(),
                process_id: None,
                state: ExecutionState::Exited,
                stop_reason: Some(StopReason::ProcessExit),
                exit_code: Some(0),
                exit_signal: None,
                error: None,
                started_at: now + number,
                ended_at: Some(now + 10 + number),
            })
            .await
            .unwrap();
    }
    assert!(database.delete_session(deleted.id).await.unwrap());

    let latest = database.latest_executions().await.unwrap();
    assert_eq!(latest.len(), 1, "{latest:?}");
    assert_eq!((latest[0].session_id, latest[0].number), (kept.id, 2));
    assert_eq!(
        database
            .session_executions(deleted.id, 10)
            .await
            .unwrap()
            .len(),
        1,
        "the deleted session's run stays in the history"
    );
}

// A transaction that reads before it writes must not fail when another
// connection commits in between: in WAL mode SQLite answers "database is
// locked" at once instead of waiting, unless the transaction took the write
// lock when it began. The supervision journal writes often, so the workspace,
// the order of projects and sessions, and the first profiles all meet it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn reads_then_writes_do_not_fail_while_events_are_written() {
    use bridge_core::supervision::{
        Category, EventKind, EventPayload, EventSource, Severity, SupervisionEvent,
    };
    let (database, _dir) = open().await;
    let mut first = project("/work/one");
    database.insert_project(&mut first).await.unwrap();
    let mut second = project("/work/two");
    database.insert_project(&mut second).await.unwrap();
    let event = || SupervisionEvent {
        id: Uuid::new_v4(),
        sequence: 0,
        occurred_at: bridge_core::model::now_ms(),
        kind: EventKind::TerminalUnread,
        category: Category::Terminal,
        source: EventSource::Terminal,
        severity: Severity::Info,
        project_id: None,
        repository_id: None,
        worktree_id: None,
        session_id: None,
        execution_id: None,
        subject: None,
        summary: "New output not yet viewed".into(),
        payload: EventPayload::None,
    };
    let journal = {
        let database = database.clone();
        tokio::spawn(async move {
            for _ in 0..300 {
                let mut batch: Vec<SupervisionEvent> = (0..8).map(|_| event()).collect();
                database.insert_events(&mut batch).await.unwrap();
            }
        })
    };
    let mut workspace = database.load_workspace().await.unwrap();
    for round in 0..300 {
        match database.save_workspace(&workspace).await {
            Ok(WorkspaceSave::Saved(revision)) => workspace.revision = revision,
            Ok(WorkspaceSave::Stale(revision)) => panic!("round {round}: stale at {revision}"),
            Err(error) => panic!("round {round}: saving the workspace failed: {error}"),
        }
        let order = if round % 2 == 0 {
            [second.id, first.id]
        } else {
            [first.id, second.id]
        };
        if let Err(error) = database.reorder_projects(&order).await {
            panic!("round {round}: reordering projects failed: {error}");
        }
    }
    journal.await.unwrap();
}

#[tokio::test]
async fn f04_events_and_their_notifications_are_saved_together_or_not_at_all() {
    use bridge_core::supervision::{
        Category, EventKind, EventPayload, EventSource, Notification, Severity, StopReason,
        SupervisionEvent,
    };
    use bridge_storage::{EventQuery, NotificationQuery};
    let (database, _dir) = open().await;
    let exit = || SupervisionEvent {
        id: Uuid::new_v4(),
        sequence: 0,
        occurred_at: bridge_core::model::now_ms(),
        kind: EventKind::SessionExited,
        category: Category::Process,
        source: EventSource::Runtime,
        severity: Severity::Warning,
        project_id: None,
        repository_id: None,
        worktree_id: None,
        session_id: None,
        execution_id: None,
        subject: Some("agent".into()),
        summary: "Exited with code 3".into(),
        payload: EventPayload::Exit {
            code: Some(3),
            signal: None,
            reason: StopReason::ProcessExit,
        },
    };
    let notify = |event: &SupervisionEvent| {
        Some((
            Notification {
                id: Uuid::new_v4(),
                event_id: Some(event.id),
                event_sequence: Some(event.sequence),
                rule_id: None,
                kind: event.kind,
                severity: event.severity,
                title: "agent".into(),
                body: event.summary.clone(),
                project_id: None,
                worktree_id: None,
                session_id: None,
                execution_id: None,
                desktop: false,
                created_at: event.occurred_at,
                read_at: None,
            },
            format!("event:{}", event.id),
        ))
    };
    let mut saved = vec![exit(), exit()];
    let created = database.insert_journal(&mut saved, notify).await.unwrap();
    assert_eq!(created.len(), 2);
    for (event, notification) in saved.iter().zip(&created) {
        assert!(event.sequence > 0);
        assert_eq!(notification.event_sequence, Some(event.sequence));
    }

    let repeated = saved[0].clone();
    let mut failing = vec![exit(), repeated];
    let error = database.insert_journal(&mut failing, notify).await;
    assert!(error.is_err(), "the second event repeats an id that exists");
    let events = database
        .list_events(&EventQuery {
            limit: 100,
            ..EventQuery::default()
        })
        .await
        .unwrap();
    assert_eq!(events.len(), 2, "the batch was rolled back as a whole");
    let notifications = database
        .list_notifications(&NotificationQuery {
            limit: 100,
            ..NotificationQuery::default()
        })
        .await
        .unwrap();
    assert_eq!(
        notifications.len(),
        2,
        "the notification of the first event went with it"
    );
}

#[tokio::test]
async fn a_full_page_tells_whether_another_follows() {
    use bridge_core::supervision::{
        Category, EventKind, EventPayload, EventSource, Notification, Severity, SupervisionEvent,
    };
    use bridge_storage::{EventQuery, MAX_EVENT_PAGE, NotificationQuery};
    let (database, _dir) = open().await;
    let event = || SupervisionEvent {
        id: Uuid::new_v4(),
        sequence: 0,
        occurred_at: bridge_core::model::now_ms(),
        kind: EventKind::TerminalUnread,
        category: Category::Terminal,
        source: EventSource::Terminal,
        severity: Severity::Info,
        project_id: None,
        repository_id: None,
        worktree_id: None,
        session_id: None,
        execution_id: None,
        subject: None,
        summary: "New output not yet viewed".into(),
        payload: EventPayload::None,
    };
    let notify = |event: &SupervisionEvent| {
        Some((
            Notification {
                id: Uuid::new_v4(),
                event_id: Some(event.id),
                event_sequence: Some(event.sequence),
                rule_id: None,
                kind: event.kind,
                severity: event.severity,
                title: "terminal".into(),
                body: event.summary.clone(),
                project_id: None,
                worktree_id: None,
                session_id: None,
                execution_id: None,
                desktop: false,
                created_at: event.occurred_at,
                read_at: None,
            },
            format!("event:{}", event.id),
        ))
    };
    let mut events: Vec<SupervisionEvent> = (0..MAX_EVENT_PAGE + 2).map(|_| event()).collect();
    database.insert_journal(&mut events, notify).await.unwrap();
    let newest = database
        .list_events(&EventQuery {
            limit: MAX_EVENT_PAGE + 1,
            ..EventQuery::default()
        })
        .await
        .unwrap();
    assert_eq!(newest.len(), MAX_EVENT_PAGE + 1);
    let oldest = database
        .list_events(&EventQuery {
            after: Some(0),
            limit: MAX_EVENT_PAGE + 1,
            ..EventQuery::default()
        })
        .await
        .unwrap();
    assert_eq!(oldest.len(), MAX_EVENT_PAGE + 1);
    let notifications = database
        .list_notifications(&NotificationQuery {
            limit: MAX_EVENT_PAGE + 1,
            ..NotificationQuery::default()
        })
        .await
        .unwrap();
    assert_eq!(notifications.len(), MAX_EVENT_PAGE + 1);
    let capped = database
        .list_events(&EventQuery {
            limit: usize::MAX,
            ..EventQuery::default()
        })
        .await
        .unwrap();
    assert_eq!(capped.len(), MAX_EVENT_PAGE + 1);
}
