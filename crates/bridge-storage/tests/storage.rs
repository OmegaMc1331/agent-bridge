use std::collections::BTreeMap;
use std::path::Path;

use bridge_core::model::{AgentProfile, LaunchConfiguration, Project, Session, SessionStatus};
use bridge_core::preferences::{CursorStyle, Preferences, Theme};
use bridge_core::presets::builtin_profiles;
use bridge_core::terminal::{Snapshot, TerminalSize};
use bridge_core::workspace::{Layout, SavedLayout, Workspace};
use bridge_storage::{Database, StorageError, WorkspaceSave};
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

#[tokio::test]
async fn builtin_profiles_are_seeded_once() {
    let (database, _dir) = open().await;
    assert!(database.seed_profiles(&builtin_profiles(1)).await.unwrap());
    let profiles = database.list_profiles().await.unwrap();
    assert_eq!(profiles.len(), builtin_profiles(1).len());
    for profile in &profiles {
        assert!(database.delete_profile(&profile.id).await.unwrap());
    }
    assert!(!database.seed_profiles(&builtin_profiles(1)).await.unwrap());
    assert!(database.list_profiles().await.unwrap().is_empty());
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
