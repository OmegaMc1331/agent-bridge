use std::path::{Path, PathBuf};
use std::process::Command;

use bridge_git::{
    CheckoutTarget, EntryKind, Git, GitError, PatchLimits, RefKind, Scope, read_worktree_file,
    same_directory,
};

const LIMITS: PatchLimits = PatchLimits {
    bytes: 2 << 20,
    lines: 20_000,
};

fn git_output(dir: &Path, args: &[&str]) -> String {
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
        .env("GIT_AUTHOR_DATE", "2026-01-01T00:00:00Z")
        .env("GIT_COMMITTER_DATE", "2026-01-01T00:00:00Z")
        .output()
        .expect("git runs");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn git(dir: &Path, args: &[&str]) {
    git_output(dir, args);
}

fn write(path: &Path, content: &str) {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).expect("parent directory");
    }
    std::fs::write(path, content).expect("file written");
}

fn repository(dir: &Path) -> PathBuf {
    std::fs::create_dir_all(dir).expect("repository directory");
    git(dir, &["init", "--quiet"]);
    git(dir, &["config", "core.autocrlf", "false"]);
    write(&dir.join("README.md"), "hello\n");
    git(dir, &["add", "README.md"]);
    git(dir, &["commit", "--quiet", "-m", "initial"]);
    dunce::canonicalize(dir).expect("canonical repository")
}

fn commit_file(dir: &Path, name: &str, content: &str, message: &str) -> String {
    write(&dir.join(name), content);
    git(dir, &["add", "--", name]);
    git(dir, &["commit", "--quiet", "-m", message]);
    git_output(dir, &["rev-parse", "HEAD"])
}

#[tokio::test]
async fn linked_worktrees_share_one_identity_and_clones_do_not() {
    let git_cli = Git::locate().expect("git is installed");
    let temp = tempfile::tempdir().unwrap();
    let main = repository(&temp.path().join("projet principal"));
    let linked = temp.path().join("arbres").join("fonctionnalité 漢字");
    git(
        &main,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "feature",
            linked.to_str().unwrap(),
        ],
    );
    let main_location = git_cli.location(&main).await.unwrap();
    let linked_location = git_cli.location(&linked).await.unwrap();
    assert!(main_location.is_main());
    assert!(!linked_location.is_main());
    assert_eq!(main_location.common_dir, linked_location.common_dir);
    assert_ne!(main_location.git_dir, linked_location.git_dir);
    assert!(
        linked.join(".git").is_file(),
        "a linked worktree has a .git file"
    );
    assert_eq!(
        git_cli
            .location(&linked.join("..").join("fonctionnalité 漢字"))
            .await
            .unwrap(),
        linked_location
    );

    let origin = repository(&temp.path().join("origin"));
    let first = temp.path().join("clone-a");
    let second = temp.path().join("clone-b");
    for clone in [&first, &second] {
        git(
            temp.path(),
            &[
                "clone",
                "--quiet",
                origin.to_str().unwrap(),
                clone.to_str().unwrap(),
            ],
        );
    }
    let first = git_cli.location(&first).await.unwrap();
    let second = git_cli.location(&second).await.unwrap();
    assert_ne!(first.common_dir, second.common_dir);
    assert!(!same_directory(&first.common_dir, &second.common_dir));
    let worktrees = git_cli.worktrees(&first.worktree).await.unwrap();
    assert_eq!(worktrees.entries.len(), 1);
}

#[tokio::test]
async fn another_spelling_of_the_path_gives_the_same_identity() {
    let git_cli = Git::locate().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let main = repository(&temp.path().join("repo"));
    let alias = temp.path().join("alias");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&main, &alias).unwrap();
    #[cfg(windows)]
    {
        let status = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&alias)
            .arg(&main)
            .output()
            .expect("mklink runs");
        assert!(status.status.success(), "{status:?}");
    }
    let direct = git_cli.location(&main).await.unwrap();
    let through_link = git_cli.location(&alias).await.unwrap();
    assert_eq!(direct, through_link);
    assert!(same_directory(&main, &alias));

    let upper = PathBuf::from(main.to_str().unwrap().to_uppercase());
    if upper.is_dir() {
        let other_case = git_cli.location(&upper).await.unwrap();
        assert!(same_directory(&other_case.common_dir, &direct.common_dir));
    }
}

#[tokio::test]
async fn worktrees_are_created_from_validated_targets_and_branches_are_not_reused() {
    let git_cli = Git::locate().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let main = repository(&temp.path().join("repo"));
    let start = git_output(&main, &["rev-parse", "HEAD"]);
    git(&main, &["branch", "existing"]);
    git(&main, &["tag", "-a", "v1", "-m", "first release"]);

    let api = temp.path().join("trees").join("feature api");
    git_cli
        .add_worktree(
            &main,
            &api,
            CheckoutTarget::NewBranch {
                name: "feature/api",
                start: &start,
            },
        )
        .await
        .unwrap();
    assert!(api.join("README.md").is_file());
    let existing = temp.path().join("trees").join("existing");
    git_cli
        .add_worktree(&main, &existing, CheckoutTarget::Branch("existing"))
        .await
        .unwrap();
    let tag = git_cli.resolve_commit(&main, "refs/tags/v1").await.unwrap();
    assert_eq!(tag, start);
    let detached = temp.path().join("trees").join("detached");
    git_cli
        .add_worktree(&main, &detached, CheckoutTarget::Detached(&tag))
        .await
        .unwrap();

    let list = git_cli.worktrees(&main).await.unwrap();
    assert_eq!(list.entries.len(), 4);
    let api_entry = list.find(&dunce::canonicalize(&api).unwrap()).unwrap();
    assert_eq!(api_entry.branch.as_deref(), Some("feature/api"));
    assert_eq!(api_entry.head.as_deref(), Some(start.as_str()));
    let detached_entry = list.find(&dunce::canonicalize(&detached).unwrap()).unwrap();
    assert!(detached_entry.detached);
    assert_eq!(
        list.holding_branch("existing").unwrap().path,
        dunce::canonicalize(&existing).unwrap()
    );

    let again = temp.path().join("trees").join("again");
    let refused = git_cli
        .add_worktree(&main, &again, CheckoutTarget::Branch("feature/api"))
        .await;
    assert!(
        matches!(refused, Err(GitError::BranchInUse(_))),
        "{refused:?}"
    );
    assert!(!again.exists());
    let duplicate = git_cli
        .add_worktree(
            &main,
            &temp.path().join("trees").join("duplicate"),
            CheckoutTarget::NewBranch {
                name: "existing",
                start: &start,
            },
        )
        .await;
    assert_eq!(duplicate, Err(GitError::BranchExists("existing".into())));
    assert_eq!(git_cli.worktrees(&main).await.unwrap().entries.len(), 4);

    assert!(matches!(
        git_cli.resolve_commit(&main, "no-such-branch").await,
        Err(GitError::UnknownReference(_))
    ));
    assert!(matches!(
        git_cli.resolve_commit(&main, "--all").await,
        Err(GitError::InvalidReference(_))
    ));
    assert!(git_cli.check_branch_name("feature/ok").await.is_ok());
    for bad in ["bad..name", "ends.lock", "a//b", "-x", "x~1", "x:y"] {
        assert!(git_cli.check_branch_name(bad).await.is_err(), "{bad}");
    }

    let references = git_cli.references(&main, Some(&list)).await.unwrap();
    let api_ref = references
        .references
        .iter()
        .find(|reference| reference.short == "feature/api")
        .unwrap();
    assert_eq!(api_ref.kind, RefKind::Branch);
    assert_eq!(
        api_ref.worktree.as_deref(),
        Some(dunce::canonicalize(&api).unwrap().to_str().unwrap())
    );
    assert!(
        references
            .references
            .iter()
            .any(|reference| reference.kind == RefKind::Tag)
    );

    git_cli
        .create_branch(&main, "from-tag", &tag)
        .await
        .unwrap();
    assert!(git_cli.branch_exists(&main, "from-tag").await.unwrap());
    assert_eq!(
        git_cli.create_branch(&main, "from-tag", &tag).await,
        Err(GitError::BranchExists("from-tag".into()))
    );
}

#[tokio::test]
async fn removal_and_switching_respect_git_protections() {
    let git_cli = Git::locate().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let main = repository(&temp.path().join("repo"));
    write(&main.join(".gitignore"), "build/\nsecret.env\n");
    git(&main, &["add", ".gitignore"]);
    commit_file(&main, "tracked.txt", "one\n", "tracked");
    git(&main, &["checkout", "--quiet", "-b", "other"]);
    commit_file(&main, "other-only.txt", "x\n", "only on other");
    write(&main.join("secret.env"), "from the branch\n");
    git(&main, &["add", "--force", "secret.env"]);
    git(
        &main,
        &["commit", "--quiet", "-m", "track a file ignored elsewhere"],
    );
    git(&main, &["checkout", "--quiet", "main"]);
    let tree = temp.path().join("tree");
    git(
        &main,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "work",
            tree.to_str().unwrap(),
        ],
    );

    write(&tree.join("tracked.txt"), "changed\n");
    assert!(git_cli.remove_worktree(&main, &tree).await.is_err());
    assert_eq!(
        std::fs::read_to_string(tree.join("tracked.txt")).unwrap(),
        "changed\n"
    );
    git(&tree, &["checkout", "--", "tracked.txt"]);

    assert!(
        git_cli
            .status(&tree, Scope::Everything)
            .await
            .unwrap()
            .clean()
    );
    write(&tree.join("build").join("output.bin"), "artifact");
    let everything = git_cli.status(&tree, Scope::Everything).await.unwrap();
    assert_eq!(everything.ignored(), 1);
    assert!(
        everything
            .entries
            .iter()
            .any(|entry| entry.kind == EntryKind::Ignored && entry.path == "build/")
    );
    assert_eq!(
        git_cli
            .status(&tree, Scope::Changes)
            .await
            .unwrap()
            .ignored(),
        0
    );

    write(&tree.join("other-only.txt"), "mine\n");
    assert!(git_cli.switch_branch(&tree, "other").await.is_err());
    assert_eq!(
        std::fs::read_to_string(tree.join("other-only.txt")).unwrap(),
        "mine\n"
    );
    std::fs::remove_file(tree.join("other-only.txt")).unwrap();

    write(&tree.join("secret.env"), "local secret\n");
    assert!(git_cli.status(&tree, Scope::Changes).await.unwrap().clean());
    assert!(
        git_cli.switch_branch(&tree, "other").await.is_err(),
        "an ignored file the checkout would overwrite stops it"
    );
    assert_eq!(
        std::fs::read_to_string(tree.join("secret.env")).unwrap(),
        "local secret\n"
    );
    std::fs::remove_file(tree.join("secret.env")).unwrap();
    std::fs::remove_dir_all(tree.join("build")).unwrap();

    git_cli.switch_branch(&tree, "other").await.unwrap();
    assert_eq!(
        git_output(&tree, &["symbolic-ref", "--short", "HEAD"]),
        "other"
    );
    assert!(matches!(
        git_cli.switch_branch(&tree, "main").await,
        Err(GitError::BranchInUse(_))
    ));

    git_cli.remove_worktree(&main, &tree).await.unwrap();
    assert!(!tree.exists());
    assert!(git_cli.branch_exists(&main, "work").await.unwrap());
    assert!(git_cli.branch_exists(&main, "other").await.unwrap());

    let detached = temp.path().join("detached");
    git(
        &main,
        &[
            "worktree",
            "add",
            "--quiet",
            "--detach",
            detached.to_str().unwrap(),
        ],
    );
    assert_eq!(git_cli.unreachable_commits(&detached).await.unwrap(), 0);
    commit_file(
        &detached,
        "lost.txt",
        "only here
",
        "commit on a detached head",
    );
    assert_eq!(git_cli.unreachable_commits(&detached).await.unwrap(), 1);
}

#[tokio::test]
async fn locks_held_by_other_processes_are_reported_and_left_alone() {
    let git_cli = Git::locate().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let main = repository(&temp.path().join("repo"));
    git(&main, &["branch", "other"]);
    let lock = main.join(".git").join("index.lock");
    std::fs::write(&lock, "").unwrap();
    let result = git_cli.switch_branch(&main, "other").await;
    assert!(matches!(result, Err(GitError::Locked(_))), "{result:?}");
    assert!(lock.exists(), "Agent Bridge never removes Git's locks");
    std::fs::remove_file(&lock).unwrap();
    git_cli.switch_branch(&main, "other").await.unwrap();
}

#[tokio::test]
async fn status_and_diffs_match_git() {
    let git_cli = Git::locate().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let main = repository(&temp.path().join("repo"));
    commit_file(
        &main,
        "rename me.txt",
        "line 1\nline 2\nline 3\n",
        "add file",
    );
    commit_file(&main, "delete.txt", "bye\n", "add delete");
    commit_file(&main, "-dash.txt", "dash\n", "add dash");
    std::fs::write(main.join("image.bin"), [0_u8, 1, 2, 3, 255]).unwrap();
    git(&main, &["add", "image.bin"]);
    git(&main, &["commit", "--quiet", "-m", "binary"]);

    git(&main, &["mv", "rename me.txt", "renamed.txt"]);
    std::fs::remove_file(main.join("delete.txt")).unwrap();
    write(&main.join("-dash.txt"), "dash\nmore\n");
    write(&main.join("staged.txt"), "new\n");
    git(&main, &["add", "staged.txt"]);
    std::fs::write(main.join("image.bin"), [9_u8, 0, 9]).unwrap();
    write(&main.join("untracked é.txt"), "draft\n");

    let status = git_cli.status(&main, Scope::Changes).await.unwrap();
    let find = |path: &str| {
        status
            .entries
            .iter()
            .find(|entry| entry.path == path)
            .unwrap()
    };
    let renamed = find("renamed.txt");
    assert_eq!(renamed.kind, EntryKind::Renamed);
    assert_eq!(renamed.original_path.as_deref(), Some("rename me.txt"));
    assert_eq!(find("delete.txt").worktree, 'D');
    assert_eq!(find("-dash.txt").worktree, 'M');
    assert_eq!(find("staged.txt").index, 'A');
    assert_eq!(find("untracked é.txt").kind, EntryKind::Untracked);
    assert_eq!(status.branch.as_deref(), Some("main"));

    let unstaged = git_cli
        .worktree_patch(&main, false, &["-dash.txt"], LIMITS)
        .await
        .unwrap();
    assert!(unstaged.text.contains("+more"));
    assert_eq!(
        unstaged.text,
        format!(
            "{}\n",
            git_output(
                &main,
                &[
                    "diff",
                    "--no-color",
                    "--src-prefix=a/",
                    "--dst-prefix=b/",
                    "--",
                    "-dash.txt"
                ]
            )
        )
    );
    let staged = git_cli
        .worktree_patch(&main, true, &["rename me.txt", "renamed.txt"], LIMITS)
        .await
        .unwrap();
    assert!(
        staged.text.contains("rename from rename me.txt"),
        "{}",
        staged.text
    );
    let binary = git_cli
        .worktree_patch(&main, false, &["image.bin"], LIMITS)
        .await
        .unwrap();
    assert!(binary.binary);
    let deleted = git_cli
        .worktree_patch(&main, false, &["delete.txt"], LIMITS)
        .await
        .unwrap();
    assert!(deleted.text.contains("deleted file mode"));
    assert!(deleted.text.contains("-bye"));
    let counts = git_cli.numstat(&main, true).await.unwrap();
    assert!(
        counts
            .iter()
            .any(|count| count.path == "staged.txt" && count.added == Some(1))
    );
    let untracked = read_worktree_file(&main, "untracked é.txt", 1024).unwrap();
    assert_eq!(untracked.text, "draft\n");

    let big: String = (0..30_000).map(|line| format!("line {line}\n")).collect();
    write(&main.join("big.txt"), &big);
    git(&main, &["add", "big.txt"]);
    let bounded = git_cli
        .worktree_patch(
            &main,
            true,
            &["big.txt"],
            PatchLimits {
                bytes: 64 * 1024,
                lines: 20_000,
            },
        )
        .await
        .unwrap();
    assert!(bounded.truncated);
    assert!(bounded.bytes <= 64 * 1024);
    let by_lines = git_cli
        .worktree_patch(&main, true, &["big.txt"], LIMITS)
        .await
        .unwrap();
    assert!(by_lines.truncated);
    assert_eq!(by_lines.lines, 20_000);
}

#[tokio::test]
async fn conflicts_are_reported_as_unmerged() {
    let git_cli = Git::locate().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let main = repository(&temp.path().join("repo"));
    commit_file(&main, "shared.txt", "base\n", "base");
    git(&main, &["checkout", "--quiet", "-b", "theirs"]);
    commit_file(&main, "shared.txt", "theirs\n", "theirs");
    git(&main, &["checkout", "--quiet", "main"]);
    commit_file(&main, "shared.txt", "ours\n", "ours");
    let merge = Command::new("git")
        .args(["-c", "user.name=T", "-c", "user.email=t@t.invalid", "-C"])
        .arg(&main)
        .args(["merge", "theirs"])
        .output()
        .unwrap();
    assert!(!merge.status.success());
    let status = git_cli.status(&main, Scope::Changes).await.unwrap();
    assert_eq!(status.conflicted(), 1);
    let location = git_cli.location(&main).await.unwrap();
    assert_eq!(
        bridge_git::operations_in_progress(&location.git_dir),
        vec![bridge_git::Operation::Merge]
    );
    let patch = git_cli
        .worktree_patch(&main, false, &["shared.txt"], LIMITS)
        .await
        .unwrap();
    assert!(
        patch.text.starts_with("diff --cc shared.txt"),
        "{}",
        patch.text
    );
}

#[tokio::test]
async fn history_pages_merges_roots_and_comparisons() {
    let git_cli = Git::locate().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let main = repository(&temp.path().join("repo"));
    let root = git_output(&main, &["rev-parse", "HEAD"]);
    for index in 0..25 {
        commit_file(
            &main,
            "counter.txt",
            &format!("{index}\n"),
            &format!("step {index}\n\nbody {index}"),
        );
    }
    git(&main, &["checkout", "--quiet", "-b", "feature"]);
    commit_file(&main, "feature.txt", "f1\n", "feature one");
    commit_file(&main, "feature.txt", "f1\nf2\n", "feature two");
    git(&main, &["checkout", "--quiet", "main"]);
    commit_file(&main, "main.txt", "m\n", "main only");
    git(
        &main,
        &[
            "merge",
            "--quiet",
            "--no-ff",
            "-m",
            "merge feature",
            "feature",
        ],
    );
    let head = git_output(&main, &["rev-parse", "HEAD"]);

    let first = git_cli.history(&main, &head, 0, 10).await.unwrap();
    assert_eq!(first.commits.len(), 10);
    assert!(first.more);
    assert_eq!(first.commits[0].oid, head);
    assert_eq!(first.commits[0].parents.len(), 2);
    let expected: Vec<String> = git_output(&main, &["log", "--format=%H", &head])
        .lines()
        .map(str::to_owned)
        .collect();
    let mut seen = Vec::new();
    let mut skip = 0;
    loop {
        let page = git_cli.history(&main, &head, skip, 7).await.unwrap();
        skip += page.commits.len();
        seen.extend(page.commits.into_iter().map(|commit| commit.oid));
        if !page.more {
            break;
        }
    }
    assert_eq!(seen, expected);
    let last = git_cli
        .history(&main, &head, expected.len() - 1, 10)
        .await
        .unwrap();
    assert_eq!(last.commits[0].oid, root);
    assert!(last.commits[0].parents.is_empty());
    assert!(!last.more);
    let step = git_cli
        .commit(&main, &git_output(&main, &["rev-parse", "HEAD~2"]))
        .await
        .unwrap();
    assert_eq!(step.subject, "step 24");
    assert_eq!(step.body, "body 24");

    let empty_tree = git_cli.empty_tree(&main).await.unwrap();
    let (root_files, _) = git_cli
        .tree_changes(&main, &empty_tree, &root)
        .await
        .unwrap();
    assert_eq!(root_files.len(), 1);
    assert_eq!(root_files[0].status, 'A');
    assert!(!git_cli.is_shallow(&main).await.unwrap());

    let base = git_output(&main, &["rev-parse", "main~1"]);
    let feature = git_output(&main, &["rev-parse", "feature"]);
    assert_eq!(
        git_cli.ahead_behind(&main, &base, &feature).await.unwrap(),
        (2, 1)
    );
    let merge_base = git_cli
        .merge_base(&main, &base, &feature)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        merge_base,
        git_output(&main, &["merge-base", &base, &feature])
    );
    let only_feature = git_cli
        .commits_between(&main, &feature, &base, 50)
        .await
        .unwrap();
    assert_eq!(only_feature.commits.len(), 2);
    let (direct, _) = git_cli.tree_changes(&main, &base, &feature).await.unwrap();
    let (since_base, _) = git_cli
        .tree_changes(&main, &merge_base, &feature)
        .await
        .unwrap();
    let names = |changes: &[bridge_git::FileChange]| {
        let mut names: Vec<String> = changes.iter().map(|change| change.path.clone()).collect();
        names.sort();
        names
    };
    assert_eq!(names(&direct), vec!["feature.txt", "main.txt"]);
    assert_eq!(names(&since_base), vec!["feature.txt"]);
    assert_eq!(
        names(&direct).join("\n"),
        git_output(&main, &["diff", "--name-only", &base, &feature])
    );
    assert_eq!(
        names(&since_base).join("\n"),
        git_output(
            &main,
            &["diff", "--name-only", &format!("{base}...{feature}")]
        )
    );

    git(&main, &["checkout", "--quiet", "--orphan", "unrelated"]);
    git(&main, &["rm", "-r", "--quiet", "--cached", "."]);
    let lone = commit_file(&main, "lone.txt", "x\n", "unrelated root");
    git(&main, &["checkout", "--quiet", "--force", "main"]);
    assert_eq!(git_cli.merge_base(&main, &head, &lone).await.unwrap(), None);
}

#[tokio::test]
async fn reads_do_not_run_helpers_configured_in_the_repository() {
    let git_cli = Git::locate().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let main = repository(&temp.path().join("repo"));
    commit_file(&main, "notes.txt", "one\n", "notes");
    let marker = temp.path().join("markers");
    std::fs::create_dir(&marker).unwrap();
    let hit = |name: &str| {
        let path = marker.join(name);
        format!(
            "echo hit >> '{}'",
            path.to_str().unwrap().replace('\\', "/")
        )
    };
    git(&main, &["config", "core.fsmonitor", &hit("fsmonitor")]);
    git(&main, &["config", "diff.external", &hit("external")]);
    git(&main, &["config", "core.pager", &hit("pager")]);
    git(
        &main,
        &[
            "config",
            "diff.evil.textconv",
            &format!("{}; cat", hit("textconv")),
        ],
    );
    git(&main, &["config", "diff.evil.command", &hit("driver")]);
    write(&main.join(".gitattributes"), "*.txt diff=evil\n");
    write(&main.join("notes.txt"), "two\n");

    let status = git_cli.status(&main, Scope::Everything).await.unwrap();
    assert!(!status.clean());
    git_cli.numstat(&main, false).await.unwrap();
    git_cli
        .worktree_patch(&main, false, &["notes.txt"], LIMITS)
        .await
        .unwrap();
    git_cli
        .worktree_patch(&main, true, &[], LIMITS)
        .await
        .unwrap();
    let head = git_output(&main, &["rev-parse", "HEAD"]);
    git_cli.history(&main, &head, 0, 10).await.unwrap();
    git_cli
        .tree_patch(&main, &format!("{head}~1"), &head, &[], LIMITS)
        .await
        .unwrap();
    git_cli
        .tree_changes(&main, &format!("{head}~1"), &head)
        .await
        .unwrap();
    git_cli.references(&main, None).await.unwrap();
    git_cli.worktrees(&main).await.unwrap();
    let ran: Vec<String> = std::fs::read_dir(&marker)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(ran.is_empty(), "helpers ran: {ran:?}");

    let control = Command::new("git")
        .arg("-C")
        .arg(&main)
        .args(["diff", "--", "notes.txt"])
        .output()
        .unwrap();
    assert!(control.status.success() || !control.stderr.is_empty());
    assert!(
        marker.join("external").exists() || marker.join("driver").exists(),
        "plain git runs the configured diff helper, so the check above is meaningful"
    );
}
