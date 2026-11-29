use std::path::Path;
use std::process::Command;

use bridge_git::{Git, GitError};

fn git_cmd(dir: &Path, args: &[&str]) {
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
        ])
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .expect("git runs");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn repository(dir: &Path) {
    std::fs::create_dir_all(dir).expect("repository directory");
    git_cmd(dir, &["init", "--quiet"]);
    std::fs::write(dir.join("README.md"), "hello\n").expect("readme");
    git_cmd(dir, &["add", "README.md"]);
    git_cmd(dir, &["commit", "--quiet", "-m", "initial"]);
}

#[tokio::test]
async fn inspects_branch_head_and_remote() {
    let git = Git::locate().expect("git is installed");
    assert!(git.version().await.unwrap().starts_with("git version"));
    let temp = tempfile::tempdir().unwrap();
    let repo = temp.path().join("dossier avec espaces").join("dépôt 漢字");
    repository(&repo);
    git_cmd(
        &repo,
        &[
            "remote",
            "add",
            "origin",
            "https://user:hunter2@example.com/team/repo.git",
        ],
    );
    let info = git.inspect(&repo).await.unwrap();
    assert_eq!(info.root, dunce::canonicalize(&repo).unwrap());
    assert_eq!(info.branch.as_deref(), Some("main"));
    assert!(!info.detached);
    assert!(!info.linked_worktree);
    assert_eq!(info.head.as_ref().map(String::len), Some(7));
    assert_eq!(
        info.remote_url.as_deref(),
        Some("https://example.com/team/repo.git")
    );

    let nested = repo.join("src");
    std::fs::create_dir(&nested).unwrap();
    assert_eq!(git.inspect(&nested).await.unwrap().root, info.root);
}

#[tokio::test]
async fn detached_heads_unborn_branches_and_worktrees() {
    let git = Git::locate().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let repo = temp.path().join("repo");
    repository(&repo);

    git_cmd(&repo, &["checkout", "--quiet", "--detach"]);
    let detached = git.inspect(&repo).await.unwrap();
    assert!(detached.detached);
    assert_eq!(detached.branch, None);
    assert!(detached.head.is_some());
    git_cmd(&repo, &["checkout", "--quiet", "main"]);

    let worktree = temp.path().join("feature tree");
    git_cmd(
        &repo,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "feature",
            worktree.to_str().unwrap(),
        ],
    );
    let linked = git.inspect(&worktree).await.unwrap();
    assert!(linked.linked_worktree);
    assert_eq!(linked.branch.as_deref(), Some("feature"));

    let empty = temp.path().join("empty");
    std::fs::create_dir(&empty).unwrap();
    git_cmd(&empty, &["init", "--quiet"]);
    let unborn = git.inspect(&empty).await.unwrap();
    assert_eq!(unborn.branch.as_deref(), Some("main"));
    assert_eq!(unborn.head, None);
}

#[tokio::test]
async fn missing_and_plain_directories_are_rejected() {
    let git = Git::locate().unwrap();
    let temp = tempfile::tempdir().unwrap();
    assert!(matches!(
        git.inspect(&temp.path().join("missing")).await,
        Err(GitError::MissingDirectory(_))
    ));
    let file = temp.path().join("file.txt");
    std::fs::write(&file, "x").unwrap();
    assert!(matches!(
        git.inspect(&file).await,
        Err(GitError::NotADirectory(_))
    ));
    let plain = temp.path().join("plain");
    std::fs::create_dir(&plain).unwrap();
    match git.inspect(&plain).await {
        Err(GitError::NotARepository(_)) => {}
        Ok(info) => assert_ne!(info.root, dunce::canonicalize(&plain).unwrap()),
        Err(other) => panic!("unexpected error {other:?}"),
    }
}

#[tokio::test]
async fn clones_local_repositories_and_protects_destinations() {
    let git = Git::locate().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source");
    repository(&source);
    let source_url = source.to_str().unwrap();

    let destination = temp.path().join("clones").join("copie é");
    std::fs::create_dir(temp.path().join("clones")).unwrap();
    git.clone_repository(source_url, &destination)
        .await
        .unwrap();
    assert!(destination.join("README.md").is_file());
    assert_eq!(
        git.inspect(&destination).await.unwrap().branch.as_deref(),
        Some("main")
    );

    assert!(matches!(
        git.clone_repository(source_url, &destination).await,
        Err(GitError::DestinationExists(_))
    ));

    let empty = temp.path().join("clones").join("empty");
    std::fs::create_dir(&empty).unwrap();
    git.clone_repository(source_url, &empty).await.unwrap();
    assert!(empty.join("README.md").is_file());

    assert!(matches!(
        git.clone_repository(source_url, &temp.path().join("no").join("parent"))
            .await,
        Err(GitError::DestinationParentMissing(_))
    ));

    let failed = temp.path().join("clones").join("failed");
    let missing_source = temp.path().join("does-not-exist");
    assert!(
        git.clone_repository(missing_source.to_str().unwrap(), &failed)
            .await
            .is_err()
    );
    assert!(!failed.exists());

    assert!(matches!(
        git.clone_repository("--upload-pack=evil", &temp.path().join("x"))
            .await,
        Err(GitError::InvalidUrl(_))
    ));
}
