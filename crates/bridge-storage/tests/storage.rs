use std::collections::BTreeMap;

use bridge_core::model::{
    AgentProfile, LaunchConfiguration, Layout, Project, Session, SessionStatus, WorkspaceState,
};
use bridge_core::presets::builtin_profiles;
use bridge_core::terminal::{Snapshot, TerminalSize};
use bridge_storage::{Database, StorageError};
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
        created_at: 10,
        updated_at: 10,
    }
}

#[tokio::test]
async fn reopening_keeps_data_and_newer_schemas_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("agent-bridge.db");
    let database = Database::open(&path).await.unwrap();
    let repo = project("/work/repo");
    database.insert_project(&repo).await.unwrap();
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
    database.insert_project(&repo).await.unwrap();
    assert!(matches!(
        database.insert_project(&project(&repo.path)).await,
        Err(StorageError::Conflict(_))
    ));
    repo.name = "Renamed 漢字".into();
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
    let repo = project("/work/repo");
    let agent = profile("custom");
    database.insert_project(&repo).await.unwrap();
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
    let repo = project("/work/repo");
    let agent = profile("custom");
    database.insert_project(&repo).await.unwrap();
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
async fn workspace_state_round_trips_and_defaults() {
    let (database, _dir) = open().await;
    assert_eq!(
        database.load_workspace().await.unwrap(),
        WorkspaceState::default()
    );
    let mut state = WorkspaceState {
        layout: Layout::Quad,
        panes: vec![Some(Uuid::new_v4()), None, None, Some(Uuid::new_v4())],
        maximized_pane: Some(3),
        ..WorkspaceState::default()
    };
    state.preferences.terminal_font_size = 15;
    database.save_workspace(&state).await.unwrap();
    assert_eq!(database.load_workspace().await.unwrap(), state);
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
