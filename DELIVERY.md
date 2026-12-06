# Agent Bridge v0.3.0 — Delivery report

Release: **Agent Bridge v0.3.0 — Git Integration**. Agent Bridge now knows the Git repository behind each project. Each agent can get its own working tree and branch, the Git panel shows what every working tree changed, and history and comparisons are a click away. Sessions, branches and folders stay consistent. Agent Bridge never commits, merges, rebases, pushes, stashes or deletes a branch, and it removes only the working trees it created, and only when nothing would be lost. The database moves from schema 2 to schema 3 at the first start, after a backup; the installers still only replace the binary.

## Executive summary

Delivered in v0.3.0:

- **Repository identity.** Repositories are identified by Git's common directory, so the working trees of one repository are one repository, and two clones stay two. At every start, projects are linked to their repository and home working tree, and sessions to the working tree they ran in, without changing anything on disk.
- **Working trees.** Create one from a new branch, an existing branch or a commit, import one that exists, locate one that moved, switch its branch, forget it, or remove one Agent Bridge created. Removal runs `git worktree remove` without `--force`, only after a check of every way work could be lost; the branch is always kept.
- **Sessions in working trees.** A session starts in the working tree you choose and records it. The sidebar groups sessions by working tree, a stopped session can be restarted in another one, and a working tree with a running session cannot be removed or switched.
- **Git panel** (`Ctrl+Alt+G`): changes of the chosen working tree (staged, unstaged, untracked, conflicts, line counts), unified and side-by-side diffs, branches and tags with the working tree each branch is checked out in, branch creation, paged history, commit details, comparisons from the common ancestor or direct. Thirteen palette commands.
- **Keeping up with agents** through a monitor of Git's own files and of session output, daemon events, and a 30-second refresh while the page is visible.
- **Operations** recorded in the database with ids, run under repository and working tree locks, and recovered after a crash from what Git reports.
- **REST routes and events** for all of it, additive to the v0.2 API.

Qualification: 225 Rust tests (Windows count; 217 on Linux, 216 on macOS), 115 web unit tests, and the 45 end-to-end tests in Chromium and Firefox on Windows, Linux and macOS, including the 23 steps of the working tree scenario. On the five targets, the Git crate and daemon tests run natively with the Git qualification Q-01 to Q-07, and again with Apple's Git on macOS. The runtime scenarios S-01 to S-11 ran on the five targets, along with a performance comparison with v0.2.3, with and without an agent using Git. Codex, Claude Code and OpenCode ran in their own working trees on Windows.

The qualification found, before release:

- Git reads slowing a terminal almost tenfold on Windows (F-10): Git now runs at a lower priority than terminals. That removed most of the slowdown on a local machine, but not on the hosted Windows runner, where continuous Git reads still made a burst take 4.9 to 8.4 times as long (L-10).
- The first version of that change forked the daemon for every Git process, which slowed terminals on Linux and macOS (F-16): fixed.
- A 40 ms delay on some keystroke echoes on Linux, present since before v0.2.3 (F-11): `TCP_NODELAY`.
- A branch left behind by a failed creation in a read-only folder (F-14).
- A sidebar that regrouped while loading (F-01).
- Agents' edits not refreshing the status (F-02).
- Two defects of the tests themselves on Windows, a reused process id and a locked database file (F-17, F-18).

**Verdict: GO WITH DOCUMENTED LIMITATIONS.** All 39 acceptance criteria pass, the 38 critical ones included. The main limitation is the Windows slowdown under continuous Git reads (L-10), which the interface's own reads do not cause.

## Baseline

| Item | Value |
|---|---|
| Starting commit | `main` at `cfe3428`, two documentation commits after `v0.2.3` (`7b59134` snapshot timing, `cfe3428` delivery report); work branch `git-integration` from it |
| v0.2.3 | annotated tag object `86a5d6c` of commit `bae5e7a`, published on 2026-12-05 with five archives and `SHA256SUMS` |
| Reference results | Read back from GitHub, not run again: Release [47568390523](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47568390523) on `v0.2.3`, 19 / 19 jobs; CI [47572200398](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47572200398) on `cfe3428`, 20 / 20; Runtime qualification [47559816470](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47559816470) on `bae5e7a`, 27 / 27 |
| Repository state | clean; branches `main`, `v0.2.2` and `release-v0.2.0` on GitHub, tags `v0.1.0` to `v0.2.3` |
| Test counts at v0.2.3 | Rust 168 (Windows), web unit 71, end-to-end 44 × 2 browsers |
| Limitations inherited from v0.2.3 | ConPTY repaints over scrollback lines after a resize during heavy output (v0.2.3 F-09); ConPTY's throughput under a saturated processor; v0.2.3 F-13 not confirmed; memory steps during session cycles on Linux; ordering windows H-01 to H-03; no real agent run; Linux ARM64 and macOS Intel without Rust or browser suites; and, found during this work, the 40 ms echo delay on Linux (F-11) |

## Architecture

- **Data model.** Schema 3 adds `repositories` (identified by `common_dir`, unique), `worktrees` (path unique, administrative directory, origin *imported* or *managed*, project and repository) and `git_operations` (kind, state *running*, *succeeded*, *failed*, *interrupted* or *recovered*, error code, the paths and references involved). Projects gain an optional `repository_id`; sessions gain optional `repository_id` and `worktree_id`. Nothing existing changes meaning.
- **Repository identity.** `git rev-parse --absolute-git-dir --git-common-dir --show-toplevel` locates a folder; the canonical common directory identifies the repository, so another spelling of a path, a junction or a symbolic link leads to the same record, and two clones never share one.
- **Working tree management.** Git is the source of truth. Every list is `git worktree list --porcelain -z` compared with the records: a working tree Git no longer lists, or whose folder is gone, is shown as *not listed*, *missing* or *moved*, never repaired. Agent Bridge never runs `prune`, `repair`, `--force` or `-B`.
- **Session association.** A session's folder stays in its launch configuration, as in v0.2. It also records its repository and working tree. A new session in a working tree runs in that folder; without one, it runs in the project folder and is linked to the home working tree. Moving a session to another working tree is always an explicit restart.
- **Coordination of operations.** Creating, removing and switching are written to `git_operations` before Git runs, under a repository lock and a working tree lock, with an optional `operation_id` that makes a repeated request return the same operation. Starting a session takes the working tree lock too, so a launch and a removal never interleave. At start-up, operations left *running* become *interrupted* and are examined against Git.
- **Decisions.** The Git command line only, never a Git library, so Git's own rules (locks, `safe.directory`, hooks, configuration) apply as in a terminal; Git 2.36 or later for working trees (`git worktree list -z`); no full file watcher (Git's own files are fingerprinted, and session output triggers a refresh); hooks left alone; Git at a lower priority than terminals; at most eight Git processes; time and output limits on every command. The audit explains each one ([docs/v0.3.0-audit.md](docs/v0.3.0-audit.md#architectural-choices)).

## Implementation

- **`bridge-git`** (new crate): running Git (`exec.rs`, hardened environment, limits, priority), version parsing, locating repositories, `git worktree list -z` parsing, status in porcelain v2, diffs and untracked files with limits, history pages, references, commit details and comparisons, branch and revision validation, destination checks and clone URL checks.
- **`bridge-storage`**: migration `0003_git.sql` with the backup, and the queries for repositories, working trees, operations and the new session columns.
- **`bridge-daemon`**: the `repos` module, which links projects at start-up, places sessions, runs operations under locks, recovers them, caches status for a second and runs the repository monitor; the REST routes and events; the process count in `GET /api/v1/status`; `TCP_NODELAY` on connections.
- **Web interface**: `features/git` (panel, views, diff viewer, details, dialogs, sidebar grouping), `stores/git.ts` (cache refreshed on events, on focus and on a timer), 13 palette commands, **Settings → Git**.
- **CLI**: `agent-bridge status` says when Git is too old for working trees.
- **Scripts and workflows**: `scripts/git-qualification.mjs` (Q-01 to Q-07), `scripts/git-load.mjs` with `measure.mjs --git-load`, S-11 in `scripts/runtime-qualification.mjs`, `scripts/real-agents.mjs --worktrees --isolated`, and the Git and Git-load jobs of the Runtime qualification workflow.
- **Documentation**: [git-integration.md](docs/git-integration.md), [worktrees.md](docs/worktrees.md), [git-operations.md](docs/git-operations.md), [migration-v0.3.0.md](docs/migration-v0.3.0.md), the [audit](docs/v0.3.0-audit.md), and updates to the README, architecture, security, testing, platform support, runtime qualification, session lifecycle, shortcuts, installation and the screenshots.

## Git safety

- **Branches.** Names are checked before Git sees them (no leading `-`, spaces, control characters or `@{`; `git check-ref-format`), revisions with `git rev-parse --verify`. A branch checked out in another working tree is never offered or reused, an existing branch is never overwritten, and no branch is ever deleted, also after a removal.
- **Local changes.** A managed working tree is removed only when it has no staged or unstaged change, conflict, untracked or ignored file, commit reachable only from a detached `HEAD`, submodule or operation in progress, and only with the path and `HEAD` the user confirmed; Git's own refusal still applies, since `--force` is never passed. Branch switches use `git checkout` without forcing, only in a clean working tree.
- **Ignored files.** They block removal like untracked files, and switches refuse to overwrite them (`--no-overwrite-ignore`).
- **Sessions.** A working tree with a running session cannot be removed or switched (`active_sessions`); a launch and a removal take the same lock.
- **Imported working trees.** Agent Bridge never removes them; it can only forget them, which deletes nothing on disk or in Git.
- **Locks.** Git's lock files are reported (`git_lock`) and never deleted. Reads run with optional locks off, so they never rewrite an index an agent uses.
- **Partial failures.** Each operation is recorded before Git runs; a crash leaves an *interrupted* record that the next start examines against Git, without deleting, pruning or forcing anything. A removal Git could only finish halfway is reported (`removal_incomplete`) and the record kept. A destination the user cannot write to is refused before Git runs on Linux and macOS.
- **Limits on external operations.** Agent Bridge's locks cover only its own operations. A user or agent running Git in a terminal is not blocked: Agent Bridge sees the result through Git (a removed working tree becomes *not listed*, a held lock fails the next operation), and its checks are repeated at the moment of each operation.

## Migration

- **Previous schema**: 2 (v0.2.0 to v0.2.3).
- **New schema**: 3, which adds three tables and three nullable columns and changes no existing column.
- **Procedure**: at the first start, a complete copy with `VACUUM INTO` (`agent-bridge.db.schema-2.<time>.backup`); then migration 3 in one transaction; then the schema version. If the copy or a step fails, the database stays at version 2 and the daemon does not start. Linking projects and sessions runs afterwards, at every start, and changes no file.
- **Results**: `a_database_written_by_version_0_2_3_is_upgraded_without_loss` and `a_failed_upgrade_leaves_the_version_0_2_3_database_as_it_was` (storage); `g19_a_version_0_2_3_database_is_linked_without_changing_sessions` (daemon); the installer updates from the published v0.2.3 and v0.2.2 on the five targets (CI [47623121550](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623121550), release [47635676398](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47635676398)).
- **Data preservation**: projects, profiles with their environment, sessions with launch configuration and saved screen, the workspace, layouts, preferences and browser sign-ins, checked field by field in the storage test and through the API in the installer tests.
- **Downgrade**: v0.2.x refuses a schema 3 database (`the database uses schema version 3, but this version of Agent Bridge supports up to 2`) and changes nothing in it, as the installer test checks with v0.2.3. Going back means restoring the backup, which does not hold what changed after the upgrade ([migration-v0.3.0.md](docs/migration-v0.3.0.md#going-back-to-v02x)).

## Git qualification

Every G scenario is an automated test against the real Git of the machine, in temporary repositories with a local identity, without touching the user's Git configuration. The daemon tests live in `crates/bridge-daemon/tests/daemon/worktrees.rs`. They passed in CI on Windows, Linux and macOS ([47623121550](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623121550)) and, natively, in the Git job of the runtime qualification ([47623123809](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623123809)) on all five targets, and with Apple's Git on both Macs.

| ID | Scenario | Test | Result |
|---|---|---|---|
| G-01 | Repository identity | `g01_to_g05_identity_discovery_creation_and_branch_conflicts`: the main working tree imported, two linked working trees discovered, one repository id for all three; `linked_worktrees_share_one_identity_and_clones_do_not` (bridge-git) | PASS |
| G-02 | Independent clones | same test: two clones of one origin are two repositories and two projects | PASS |
| G-03 | Worktree creation | same test and `worktrees_are_created_from_validated_targets_and_branches_are_not_reused`: path, branch, `HEAD` at the planned commit, origin *managed*, Git's registration | PASS |
| G-04 | Existing worktree import | same test: a working tree made with `git worktree add` is listed as not tracked, imported as *imported* without change on disk, and a second import is refused (`worktree_tracked`) | PASS |
| G-05 | Branch conflict | `g05_branches_in_use_or_existing_are_refused_without_changes`: a branch checked out elsewhere (`branch_in_use`) and an existing branch (`branch_exists`) are refused, with no reference, folder or registration changed; no `--force` exists in the code | PASS |
| G-06 | Independent sessions | `g06_g10_g14_sessions_run_in_their_own_worktree_and_protect_it`: three sessions in three working trees each write `notes.txt`; three distinct files, each session's folder is its working tree; end-to-end steps 6 to 8 | PASS |
| G-07 | External Git changes | `g07_external_changes_are_announced_without_a_restart` (a file edited, a commit and a branch made outside Agent Bridge are announced and read) and `g07_files_written_by_a_session_invalidate_the_status`; end-to-end steps 11 and 12 (commits typed in the terminals appear in the panel) | PASS |
| G-08 | Dirty worktree protection | `g08_g09_g22_removal_keeps_user_files_branches_and_history` (staged and unstaged changes, conflicts, unreachable commits, an operation in progress: removal refused, files intact), `g08_working_trees_that_declare_submodules_are_not_removed`, `g08_a_folder_held_open_by_another_program_is_reported_and_kept`; end-to-end step 21 | PASS |
| G-09 | Untracked and ignored protection | `g08_g09_g22_removal_keeps_user_files_branches_and_history`: an untracked file and an ignored build output each block removal (`untracked_files`, `ignored_files`) and are still on disk | PASS |
| G-10 | Active session protection | `g06_g10_g14_sessions_run_in_their_own_worktree_and_protect_it`: removal refused (`active_sessions`), the operation recorded as failed, the folder kept and the agent still running; end-to-end steps 18 and 19 | PASS |
| G-11 | Branch switching | `g11_branches_switch_only_in_clean_inactive_worktrees`: a clean working tree without sessions switches; one with a session (`active_sessions`) or with changes (`dirty_worktree`) is refused and left as it was | PASS |
| G-12 | Missing worktree | `g12_missing_and_moved_worktrees_keep_their_sessions`: a folder deleted outside is *missing* and keeps its session history; a moved one is *moved* until **Locate…**; nothing is recreated or reassigned | PASS |
| G-13 | Concurrent mutations | `g13_concurrent_creations_of_one_branch_stay_consistent`: four concurrent creations of one branch, one succeeds, three get `branch_exists`, one folder, `git fsck` clean, Git and the database agree; `g13_an_operation_sent_twice_runs_once` | PASS |
| G-14 | Launch versus removal | `g06_g10_g14_sessions_run_in_their_own_worktree_and_protect_it`: four rounds of a launch racing a removal; a launch that wins blocks the removal, a removal that wins makes the launch fail, and no session ever runs in a removed folder | PASS |
| G-15 | Interrupted operation | `g15_an_interrupted_creation_is_reconciled_after_a_restart`: an operation left *running* is marked *interrupted*, examined against Git at the next start and *recovered* with its working tree; `git_operations_are_recorded_and_interrupted_ones_found_again` (storage) | PASS |
| G-16 | Diff fidelity | `g16_g17_g18_diffs_history_and_comparisons_match_git` and `status_and_diffs_match_git`: staged, unstaged, renamed, deleted, binary, untracked and conflicted files against `git diff` and `git status` | PASS |
| G-17 | Commit history | same test and `history_pages_merges_roots_and_comparisons`: pages against `git log`, a root commit, a merge with two parents, pages anchored so new commits do not shift them; Q-05 reads 9,000 commits deep | PASS |
| G-18 | Branch comparison | same tests: ahead and behind counts, and changed files from the common ancestor and direct, against `git rev-list --left-right --count` and `git diff --name-only` | PASS |
| G-19 | Migration | `a_database_written_by_version_0_2_3_is_upgraded_without_loss` (storage) and `g19_a_version_0_2_3_database_is_linked_without_changing_sessions`; the installer tests update from the published v0.2.3 and v0.2.2 binaries | PASS |
| G-20 | Runtime under Git load | `g20_terminals_stay_faithful_while_git_is_read`: input answered and every line delivered in order during a burst with continuous Git reads, at most eight Git processes, all finished afterwards; S-11 on five targets | PASS (Windows slowdown documented, L-10) |
| G-21 | Unsafe repository | `g21_reads_through_the_api_do_not_run_repository_helpers` and `reads_do_not_run_helpers_configured_in_the_repository`: `core.fsmonitor`, an external diff and a `textconv` driver configured to leave a trace never run on status, diff, history or comparison reads; Git's refusal of a repository owned by someone else is reported as `unsafe_repository` (`ownership_refusals_are_reported_as_unsafe`, on Git's message), and no code writes `safe.directory` | PASS |
| G-22 | Managed versus imported | `g08_g09_g22_removal_keeps_user_files_branches_and_history`: an imported working tree is forgotten (204) with its files and Git registration intact and cannot be removed (`not_managed`); a clean managed one is removed after confirmation with its branch, commits and session history kept; end-to-end steps 22 and 23 | PASS |

The platform qualification Q-01 to Q-07 (`scripts/git-qualification.mjs`, release build, run [47623123809](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623123809)):

| Scenario | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Apple silicon, Apple's Git | macOS Intel | macOS Intel, Apple's Git |
|---|---|---|---|---|---|---|---|
| Git | 2.56.1 | 2.56.1 | 2.56.1 (Git for Windows) | 2.56.1 | 2.50.1 (Apple Git-155) | 2.55.0 | 2.39.5 (Apple Git-154) |
| Commit | `105313c` | `105313c` | `105313c` | `105313c` | `105313c` | `105313c` | `105313c` |
| Q-01 | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| Q-02 | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| Q-03 | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| Q-04 | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| Q-05 | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| Q-06 | PASS | PASS | SKIP (folder permissions are ACLs on Windows) | PASS | PASS | PASS | PASS |
| Q-07 | PASS | PASS | PASS | PASS | PASS | PASS | PASS |

**Q-05**, median in ms (maximum)

| Operation | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Apple silicon, Apple's Git | macOS Intel | macOS Intel, Apple's Git |
|---|---:|---:|---:|---:|---:|---:|---:|
| *repository* | 50,000 files, 10,000 commits | 50,000 files, 10,000 commits | 50,000 files, 10,000 commits | 50,000 files, 10,000 commits | 20,000 files, 5,000 commits | 50,000 files, 10,000 commits | 20,000 files, 5,000 commits |
| list working trees | 4.4 (4.7) | 4.9 (5.7) | 70.8 (91.8) | 20.3 (22.1) | 108 (120) | 30.1 (30.8) | 64.6 (69.8) |
| status | 140 (148) | 259 (283) | 167 (1,097) | 177 (210) | 230 (241) | 208 (224) | 146 (147) |
| diff of one file | 8.2 (8.4) | 7.4 (7.9) | 35.1 (36.6) | 21.9 (27.5) | 29.7 (33.5) | 26.1 (27) | 30.2 (31.3) |
| history, first page | 118 (120) | 231 (237) | 131 (135) | 82.8 (107) | 180 (215) | 200 (370) | 280 (440) |
| history, page at 9000 | 144 (145) | 261 (263) | 194 (197) | 119 (121) | — | 324 (1,036) | — |
| branches | 3.1 (4) | 3.3 (4.4) | 45.1 (47.2) | 11.9 (12.4) | 36.3 (39.5) | 21.8 (22.2) | 44.6 (57.6) |
| compare from the common ancestor | 11.8 (13) | 11.4 (11.6) | 128 (129) | 35.5 (36.4) | 125 (169) | 63.8 (65.8) | 110 (128) |
| commit details | 5.8 (6.3) | 5.7 (5.8) | 73.2 (76.9) | 19.4 (20.1) | 59.2 (81.9) | 35.8 (37) | 68.6 (73.6) |
| create a working tree | 1,628 (1,628) | 1,022 (1,022) | 18,416 (18,416) | 7,491 (7,491) | 3,017 (3,017) | 18,036 (18,036) | 5,796 (5,796) |
| remove a working tree | 1,008 (1,008) | 1,169 (1,169) | 8,886 (8,886) | 2,698 (2,698) | 1,624 (1,624) | 6,915 (6,915) | 2,019 (2,019) |
| history, page at 4000 | — | — | — | — | 199 (226) | — | 209 (269) |

**Q-07**, median in ms (maximum)

| Operation | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Apple silicon, Apple's Git | macOS Intel | macOS Intel, Apple's Git |
|---|---:|---:|---:|---:|---:|---:|---:|
| *repository* | 1,001 branches, 21 working trees, 10 sessions | 1,001 branches, 21 working trees, 10 sessions | 1,001 branches, 21 working trees, 10 sessions | 1,001 branches, 21 working trees, 10 sessions | 1,001 branches, 21 working trees, 10 sessions | 1,001 branches, 21 working trees, 10 sessions | 1,001 branches, 21 working trees, 10 sessions |
| create a working tree | 110 (111) | 110 (111) | 783 (974) | 241 (249) | 502 (526) | 565 (781) | 627 (748) |
| list working trees | 6 (6.7) | 6 (6.8) | 80.3 (95.6) | 22.3 (23.1) | 77.6 (89.1) | 49.1 (55.8) | 68.2 (68.6) |
| branches | 34.2 (35.4) | 25.8 (27.7) | 161 (171) | 58.1 (62.7) | 113 (125) | 83 (143) | 145 (154) |
| outside commit announced | 1,498 (1,685) | 1,498 (1,522) | 1,503 (1,506) | 1,493 (1,497) | 1,505 (1,981) | 1,498 (1,499) | 1,497 (1,501) |
| read 21 statuses at once | 159 | 101 | 1,649 | 392 | 1,074 | 481 | 758 |
| most Git processes at once | 8 | 8 | 8 | 8 | 8 | 8 | 8 |
| daemon memory (MiB) | 22.3 | 21.1 | 25.8 | 20.7 | 20.5 | 16.8 | 17.1 |

On Windows, Q-06 cannot be set up the same way, because folder permissions are ACLs. A local run on Windows 11 with Git 2.55.0.windows.5 (debug build, 50,000 files and 10,000 commits) passed the other six scenarios too.

## Runtime qualification

Final qualification run [47623123809](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623123809) on commit `105313c`, 32 / 32 jobs, natively on each target with release builds (`node scripts/runtime-qualification.mjs`: seven kinds of output at 1,000, 10,000 and 100,000 lines, then 1,000,000 lines, then S-08 twenty more times). The run before it, on `682f937` (47608674404), passed every scenario on the five targets too; its only failure was the Windows resource check, a test defect (F-17).

| ID | Scenario | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|---|
| S-01 | Single burst, seven kinds, up to 1,000,000 lines | PASS | PASS | PASS | PASS | PASS |
| S-02 | Four concurrent bursts | PASS | PASS | PASS | PASS | PASS |
| S-03 | Burst while the only view is hidden | PASS | PASS | PASS | PASS | PASS |
| S-04 | Reload in the middle of the burst | PASS | PASS | PASS | PASS | PASS |
| S-05 | Client that stops reading, up to 1,000,000 lines | PASS | PASS | PASS | PASS | PASS |
| S-06 | Burst with no client attached | PASS | PASS | PASS | PASS | PASS |
| S-07 | 40 clients connecting and leaving | PASS | PASS | PASS | PASS | PASS |
| S-08 | 20 resizes during the burst, 21 runs | PASS (21 runs) | PASS (21 runs) | PASS (21 runs) | PASS (21 runs) | PASS (21 runs) |
| S-09 | 20 lines typed during the burst | PASS | PASS | PASS | PASS | PASS |
| S-10 | Memory, peak RSS at 100,000 / 1,000,000 lines (bound 128 MiB) | PASS, 44.4 / 27.8 MiB | PASS, 40.9 / 27.6 MiB | PASS, 28.4 / 24.3 MiB | PASS, 49.6 / 20.9 MiB | PASS, 35.5 / 24.3 MiB |
| S-11 | 100,000 lines alone / while three clients read Git without pause | PASS, 107.3 / 254.1 ms (×2.4; 46 reads, p95 31.1 ms) | PASS, 140.2 / 257.2 ms (×1.8; 34 reads, p95 46.7 ms) | PASS, 808.8 / 3928.5 ms (×4.9; 114 reads, p95 189.1 ms) | PASS, 207.9 / 661.1 ms (×3.2; 57 reads, p95 65.1 ms) | PASS, 1244.2 / 2201.9 ms (×1.8; 74 reads, p95 177.1 ms) |
| — | 10 rounds of 8 sessions started, watched and deleted | PASS, handles 24 → 24 | PASS, handles 24 → 24 | PASS, handles 204 → 200 | PASS, handles 26 → 26 | PASS, handles 25 → 25 |
| — | Resources at the end of each run | PASS (22 runs, 0 leftover agents) | PASS (22 runs, 0 leftover agents) | PASS (22 runs, 0 leftover agents) | PASS (22 runs, 0 leftover agents) | PASS (22 runs, 0 leftover agents) |

Every burst checks the daemon's history line by line, contiguous frames on every client, every client's screen against the daemon's, a client attached afterwards, and peak memory. One million lines of ASCII went through at 52.0 MiB/s on Linux x86_64, 51.8 MiB/s on Linux ARM64, 39.7 MiB/s on Apple silicon, 7.2 MiB/s on Windows and 7.1 MiB/s on macOS Intel, against 54.4, 58.6, 38.6, 9.4 and 12.3 MiB/s in v0.2.3's qualification. These are single runs on shared runners that vary from run to run; measured alternately against v0.2.3 on the same runner, five times each, throughput was within 3% on Linux and Windows and 11% to 14% higher on macOS ([Performance](#performance)). After every scenario, the session cycles levelled off at 68.4 MiB on Linux x86_64 and 64.1 MiB on ARM64 (67.7 and 63.2 MiB in v0.2.3), with handles flat.

S-11 is the Git load scenario: the same burst alone, then with three clients reading status (bypassing the cache), diffs, history and branches without pause. Every line arrived in order on every target. The slowdown is F-10 and F-16 in the [audit](docs/v0.3.0-audit.md); on Windows it remains (L-10).

| Repeated test (same run) | Runs | Failures |
|---|---|---|
| Activity announcements: Linux idle, all processors busy, one processor | 3 × 1,000 | 0 |
| Activity announcements: Windows and macOS, idle and busy | 4 × 300 | 0 |
| Reload during heavy output: three platforms × two browsers, and Windows Chromium with half the processors busy | 7 × 30 | 0 |
| Whole end-to-end suite (45 tests): same seven configurations | 7 × 2 | 0 |
| S-08, 20 resizes during 100,000 lines, five targets | 5 × 21 | 0 |
| Installer stub `SIGINT` trials, five shells, two polling modes, two macOS runners | 2 × 2,000 | 0 |
| Installer interruption tests, four shells, two macOS runners | 2 × 20 | 0 |
| Git qualification Q-01 to Q-07, five targets and Apple's Git on two | 7 runs | 0 |

Terminal fidelity: the fidelity recordings (seven real programs, two scripted), the interface check (a real shell started from the interface and typed into, and Vim where installed) and the end-to-end suite (45 tests × Chromium and Firefox on Windows, Linux and macOS, among them native input, Ctrl+C, a TUI, ANSI colours, Unicode and the reconstruction of terminals) pass in CI on the qualified commit ([47623121550](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623121550), 20 / 20 jobs) and on the final branch head.

## Frontend

- **Features**: the Git panel with Changes, Branches, History and Worktrees tabs; the diff viewer (unified and side by side, binary and truncated files marked); commit and comparison details; dialogs to create, import, locate, switch, remove and forget working trees and to create branches; sessions grouped by working tree in the sidebar; the working tree choice in **New session**; **Restart in a working tree…**; **Settings → Git**; 13 palette commands; `Ctrl+Alt+G`.
- **Real screenshots**: [git-changes.png](docs/images/git-changes.png), [git-history.png](docs/images/git-history.png), [git-compare.png](docs/images/git-compare.png) and [git-worktrees.png](docs/images/git-worktrees.png), taken by `scripts/screenshots.mjs` from a real daemon, real repositories and working trees, and a session.
- **Accessibility**: the panel's tabs are a `tablist` with selected state; tables of changes and commits use table roles; results and errors of operations are announced through `status` and `alert` regions; the panel's resize handle is a `separator` with its value; every icon-only button has a label; everything is reachable from the keyboard and the palette. No automated accessibility audit was run.
- **Tests**: 115 Vitest tests, among them grouping by working tree, Git state reducers, diff parsing (quoted paths, binary, truncation) and escaping of control characters; the 23-step `git-worktrees.spec.ts` in Chromium and Firefox on Windows, Linux and macOS, with the rest of the suite.
- **Limitations**: no staging, committing or merging from the interface, by design; a change made outside Agent Bridge by a program that prints nothing appears within 30 seconds while the page is visible; Safari untested.

## Real agents

Run with the Windows candidate built by CI run 47602554849 (commit `043586b`), Git 2.55, on Windows 11, each agent in its own managed working tree on branch `agents/<agent>`, with an empty configuration folder of its own (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `XDG_*`), so each showed its first-run screen. Later commits did not change session placement, removal checks or terminal handling. Raw results: [docs/measurements/real-agents-v0.3.0-windows-x64.json](docs/measurements/real-agents-v0.3.0-windows-x64.json).

| Agent | Run | Session in its working tree | Removal while running | After stop | Rebuilt terminal | First output | Memory (agent / daemon) | Stop |
|---|---|---|---|---|---|---|---|---|
| Codex | Yes | Yes | Refused (`active_sessions`) | Removed, folder gone, branch kept | Same on screen; 91 cells written with a 256-colour index that is the same cyan as the 16-colour one | 32 ms | 61.2 / 20.9 MiB | 41 ms |
| Claude Code | Yes | Yes | Refused (`active_sessions`) | Removed, folder gone, branch kept | Same on screen; 186 to 227 blank cells with a different foreground colour | 46 ms | 185.0 / 21.6 MiB | 152 ms |
| OpenCode | Yes | Yes | Refused (`active_sessions`) | Removed, folder gone, branch kept | Identical | 38 ms | 1006.8 / 21.8 MiB | 3,016 ms |
| Gemini CLI | No: not installed | — | — | — | — | — | — | — |

In every run the project folder was unchanged and no process was left behind. The published v0.2.3 binary gives the same colour differences on the same screens (audit F-07). Real agents were not run on Linux or macOS.

## Performance

Measured with `scripts/measure.mjs` in the Performance job of runtime qualification run [47623123809](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623123809) (commit `105313c`): the published v0.2.3 binary and the v0.3.0 candidate alternately, five runs each, release builds, the deterministic fixture, a fresh data directory per run; then five more pairs while `scripts/git-load.mjs` plays an agent in the sessions' repository (2,000 files, a file edited and `git status` run every 250 ms, a commit every second) and, for v0.3.0, reads the status of each announced working tree as the Git panel does. Each cell gives the median of the five runs and, in brackets, their p95. A difference is a regression when it is more than 10% worse, the coefficient of variation (CV) is under 10% and an exact two-sided Mann–Whitney test gives p < 0.05. Raw files: [docs/measurements/v0.3.0-comparison](docs/measurements/v0.3.0-comparison).

**Findings.** Two differences met that test, both memory on Linux while an agent uses Git: with one session 15.1 → 16.7 MiB on x86_64 (+10.6%) and 13.6 → 15.5 MiB on ARM64 (+14.0%), and with four sessions on ARM64 15.0 → 16.8 MiB (+12.0%). Investigated: it is a fixed amount, not growth. The idle daemon uses 0.9 to 1.0 MiB more on Linux with or without Git activity; once it has run Git and keeps a working tree's state, the difference is 1.6 to 1.9 MiB, and it stays at that level with 4 and 10 sessions and after 40 create, stop and delete cycles (1.7 and 2.3 MiB, +4.2% and +6.1%). On Windows and macOS it is 0.6 to 1.4 MiB. Every other difference above 10% went the other way in the other half of the measurement and had a CV of 13% to 35% (p ≥ 0.22). Start-up, flagged on macOS Intel, was also compared locally on Windows: 83.4 ms (v0.2.3) and 83.6 ms (v0.3.0) when the database exists. Better: the Linux keystroke echo's p99 fell from about 41 ms to 0.6 ms (F-11) and bursts took 15% to 24% less time on Linux. Under continuous Git reads (S-11), see [Runtime qualification](#runtime-qualification) and L-10.

**Linux x86_64** (Linux 7.0.0-1020-azure x64, AMD EPYC 7763 64-Core Processor, 4 processors, 5 + 5 runs)

| Metric | v0.2.3 | v0.3.0 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 10.9 (p95 11.2) | 11.5 (p95 12.3) | +5.5% | Within 10% (p < 0.01); CV 4% |
| Idle CPU (%) | 0 (p95 0) | 0 (p95 0) | 0.0% | Within 10% (p = 1.00); CV 0% |
| Idle memory (MiB) | 13.3 (p95 13.3) | 14.2 (p95 14.3) | +6.8% | Within 10% (p < 0.01); CV 1% |
| Memory, 1 session (MiB) | 14.6 (p95 14.6) | 15.9 (p95 15.9) | +8.9% | Within 10% (p < 0.01); CV 0% |
| Memory, 4 sessions (MiB) | 15.9 (p95 16.0) | 17.0 (p95 17.2) | +6.9% | Within 10% (p < 0.01); CV 1% |
| Memory, 10 sessions (MiB) | 18.4 (p95 18.9) | 19.4 (p95 19.8) | +5.4% | Within 10% (p < 0.01); CV 2% |
| CPU, 10 sessions (%) | 0 (p95 0.08) | 0.10 (p95 0.18) | 0.0% | Within 10% (p = 0.40); CV 224% |
| Throughput (MiB/s) | 35.4 (p95 35.6) | 35.3 (p95 35.9) | -0.3% | Within 10% (p = 0.97); CV 9% |
| Keystroke echo p50 (ms) | 0.25 (p95 0.25) | 0.24 (p95 0.26) | -4.0% | Within 10% (p = 0.05); CV 4% |
| Keystroke echo p95 (ms) | 0.44 (p95 0.52) | 0.33 (p95 0.39) | -25.0% | Better by more than 10% (p < 0.01); CV 11% |
| Keystroke echo p99 (ms) | 40.8 (p95 41.2) | 0.57 (p95 0.70) | -98.6% | Better by more than 10% (p < 0.01); CV 15% |
| Full snapshot (ms) | 0.94 (p95 1.03) | 0.83 (p95 0.98) | -11.7% | Better by more than 10% (p = 0.10); CV 16% |
| Reconnection (ms) | 1.10 (p95 1.18) | 1.09 (p95 1.16) | -0.9% | Within 10% (p = 1.00); CV 5% |
| Restoration during a burst (ms) | 135 (p95 137) | 137 (p95 141) | +1.7% | Within 10% (p = 0.15); CV 4% |
| Burst alone (ms) | 201 (p95 211) | 170 (p95 173) | -15.5% | Better by more than 10% (p = 0.03); CV 8% |
| Burst with a stalled client (ms) | 211 (p95 215) | 169 (p95 175) | -19.8% | Better by more than 10% (p < 0.01); CV 3% |
| Create, stop and delete p50 (ms) | 9.28 (p95 9.47) | 9.55 (p95 9.66) | +2.9% | Within 10% (p = 0.22); CV 4% |
| Create, stop and delete p95 (ms) | 10.9 (p95 13.0) | 11.7 (p95 12.4) | +7.6% | Within 10% (p = 0.31); CV 14% |
| Memory after the cycles (MiB) | 40.1 (p95 44.0) | 41.7 (p95 45.5) | +4.0% | Within 10% (p = 0.15); CV 9% |
| Stop with 10 sessions (ms) | 106 (p95 106) | 106 (p95 106) | -0.1% | Within 10% (p = 0.33); CV 0% |

**Linux ARM64** (Linux 7.0.0-1020-azure arm64, 4 processors, 5 + 5 runs)

| Metric | v0.2.3 | v0.3.0 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 10.3 (p95 10.5) | 11.0 (p95 11.4) | +6.8% | Within 10% (p < 0.01); CV 3% |
| Idle CPU (%) | 0 (p95 0) | 0 (p95 0) | 0.0% | Within 10% (p = 1.00); CV 0% |
| Idle memory (MiB) | 12.2 (p95 12.2) | 13.1 (p95 13.1) | +7.4% | Within 10% (p < 0.01); CV 0% |
| Memory, 1 session (MiB) | 13.4 (p95 13.4) | 14.6 (p95 14.7) | +9.0% | Within 10% (p < 0.01); CV 0% |
| Memory, 4 sessions (MiB) | 14.8 (p95 15.0) | 15.9 (p95 16.3) | +7.4% | Within 10% (p < 0.01); CV 1% |
| Memory, 10 sessions (MiB) | 17.5 (p95 17.5) | 18.6 (p95 18.7) | +6.3% | Within 10% (p < 0.01); CV 1% |
| CPU, 10 sessions (%) | 0.10 (p95 0.10) | 0.10 (p95 0.10) | 0.0% | Within 10% (p = 1.00); CV 91% |
| Throughput (MiB/s) | 49.4 (p95 50.4) | 50.6 (p95 52.0) | +2.4% | Within 10% (p = 0.79); CV 4% |
| Keystroke echo p50 (ms) | 0.29 (p95 0.31) | 0.27 (p95 0.30) | -6.9% | Within 10% (p = 0.24); CV 7% |
| Keystroke echo p95 (ms) | 41.0 (p95 41.0) | 0.38 (p95 0.43) | -99.1% | Better by more than 10% (p < 0.01); CV 54% |
| Keystroke echo p99 (ms) | 41.2 (p95 41.4) | 0.61 (p95 0.64) | -98.5% | Better by more than 10% (p < 0.01); CV 12% |
| Full snapshot (ms) | 0.84 (p95 0.86) | 0.82 (p95 0.95) | -2.4% | Within 10% (p = 0.89); CV 11% |
| Reconnection (ms) | 1.20 (p95 1.22) | 1.19 (p95 1.29) | -0.8% | Within 10% (p = 0.95); CV 6% |
| Restoration during a burst (ms) | 105 (p95 114) | 108 (p95 111) | +3.1% | Within 10% (p = 0.42); CV 5% |
| Burst alone (ms) | 157 (p95 160) | 124 (p95 129) | -21.2% | Better by more than 10% (p < 0.01); CV 4% |
| Burst with a stalled client (ms) | 159 (p95 166) | 129 (p95 133) | -19.2% | Better by more than 10% (p = 0.15); CV 12% |
| Create, stop and delete p50 (ms) | 8.19 (p95 8.55) | 8.12 (p95 9.06) | -0.9% | Within 10% (p = 0.79); CV 6% |
| Create, stop and delete p95 (ms) | 9.46 (p95 9.66) | 10.4 (p95 10.8) | +9.8% | Within 10% (p = 0.02); CV 5% |
| Memory after the cycles (MiB) | 37.5 (p95 40.1) | 38.2 (p95 39.8) | +1.9% | Within 10% (p = 0.84); CV 8% |
| Stop with 10 sessions (ms) | 106 (p95 107) | 106 (p95 107) | 0.0% | Within 10% (p = 0.56); CV 0% |

**Windows x86_64** (Windows_NT 10.0.26100 x64, Intel(R) Xeon(R) 6973P-C, 4 processors, 5 + 5 runs)

| Metric | v0.2.3 | v0.3.0 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 56.7 (p95 58.7) | 58.0 (p95 60.4) | +2.3% | Within 10% (p = 0.31); CV 3% |
| Idle CPU (%) | 0 (p95 0) | 0 (p95 0) | 0.0% | Within 10% (p = 1.00); CV 0% |
| Idle memory (MiB) | 14.9 (p95 14.9) | 15.3 (p95 15.3) | +2.7% | Within 10% (p < 0.01); CV 0% |
| Memory, 1 session (MiB) | 18.7 (p95 19.0) | 19.2 (p95 19.4) | +2.7% | Within 10% (p < 0.01); CV 1% |
| Memory, 4 sessions (MiB) | 20.2 (p95 20.6) | 20.8 (p95 21.0) | +3.0% | Within 10% (p = 0.02); CV 1% |
| Memory, 10 sessions (MiB) | 23.2 (p95 23.5) | 23.6 (p95 23.8) | +1.7% | Within 10% (p = 0.02); CV 1% |
| CPU, 10 sessions (%) | 0 (p95 0.12) | 0 (p95 0.12) | 0.0% | Within 10% (p = 1.00); CV 224% |
| Throughput (MiB/s) | 12.9 (p95 14.1) | 13.2 (p95 14.2) | +2.3% | Within 10% (p = 0.55); CV 7% |
| Keystroke echo p50 (ms) | 0.45 (p95 0.47) | 0.45 (p95 0.47) | 0.0% | Within 10% (p = 0.83); CV 4% |
| Keystroke echo p95 (ms) | 10.2 (p95 14.8) | 10.9 (p95 11.8) | +7.4% | Within 10% (p = 0.84); CV 24% |
| Keystroke echo p99 (ms) | 16.1 (p95 21.0) | 20.0 (p95 21.8) | +23.8% | **Above 10%** (p = 0.55); CV 15%, unstable |
| Full snapshot (ms) | 1.16 (p95 1.27) | 1.09 (p95 1.10) | -6.0% | Within 10% (p = 0.40); CV 14% |
| Reconnection (ms) | 1.42 (p95 1.60) | 1.47 (p95 1.53) | +3.5% | Within 10% (p = 0.89); CV 7% |
| Restoration during a burst (ms) | 415 (p95 429) | 417 (p95 435) | +0.5% | Within 10% (p = 0.69); CV 4% |
| Burst alone (ms) | 485 (p95 490) | 488 (p95 507) | +0.5% | Within 10% (p = 1.00); CV 3% |
| Burst with a stalled client (ms) | 475 (p95 492) | 473 (p95 487) | -0.6% | Within 10% (p = 1.00); CV 4% |
| Create, stop and delete p50 (ms) | 212 (p95 212) | 212 (p95 212) | +0.0% | Within 10% (p = 0.46); CV 0% |
| Create, stop and delete p95 (ms) | 223 (p95 224) | 223 (p95 225) | -0.0% | Within 10% (p = 0.89); CV 1% |
| Memory after the cycles (MiB) | 25.5 (p95 25.8) | 25.9 (p95 26.2) | +1.6% | Within 10% (p = 0.03); CV 1% |
| Stop with 10 sessions (ms) | 218 (p95 219) | 218 (p95 219) | -0.0% | Within 10% (p = 0.69); CV 23% |

**macOS Apple silicon** (Darwin 25.6.0 arm64, Apple M1 (Virtual), 3 processors, 5 + 5 runs)

| Metric | v0.2.3 | v0.3.0 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 33.0 (p95 33.3) | 30.1 (p95 37.0) | -8.8% | Within 10% (p = 0.82); CV 22% |
| Idle CPU (%) | 0.10 (p95 0.10) | 0 (p95 0) | -100.0% | Within 10% (p = 0.17); CV 91% |
| Idle memory (MiB) | 11.3 (p95 11.3) | 11.6 (p95 11.7) | +2.7% | Within 10% (p < 0.01); CV 1% |
| Memory, 1 session (MiB) | 12.9 (p95 13.0) | 13.6 (p95 13.7) | +5.4% | Within 10% (p < 0.01); CV 1% |
| Memory, 4 sessions (MiB) | 14.3 (p95 14.3) | 15.0 (p95 15.1) | +4.9% | Within 10% (p < 0.01); CV 0% |
| Memory, 10 sessions (MiB) | 17.0 (p95 17.2) | 17.6 (p95 17.9) | +3.5% | Within 10% (p < 0.01); CV 1% |
| CPU, 10 sessions (%) | 0.10 (p95 0.10) | 0 (p95 0.18) | -100.0% | Within 10% (p = 1.00); CV 149% |
| Throughput (MiB/s) | 26.0 (p95 36.2) | 28.9 (p95 35.3) | +11.2% | Better by more than 10% (p = 1.00); CV 23% |
| Keystroke echo p50 (ms) | 0.26 (p95 0.35) | 0.19 (p95 0.31) | -26.9% | Better by more than 10% (p = 0.26); CV 29% |
| Keystroke echo p95 (ms) | 0.52 (p95 0.62) | 0.43 (p95 0.58) | -17.3% | Better by more than 10% (p = 0.34); CV 29% |
| Keystroke echo p99 (ms) | 0.79 (p95 1.39) | 0.58 (p95 1.16) | -26.6% | Better by more than 10% (p = 0.69); CV 47% |
| Full snapshot (ms) | 0.61 (p95 0.86) | 0.54 (p95 0.74) | -11.5% | Better by more than 10% (p = 0.51); CV 24% |
| Reconnection (ms) | 0.88 (p95 1.54) | 0.77 (p95 1.51) | -12.5% | Better by more than 10% (p = 0.59); CV 39% |
| Restoration during a burst (ms) | 167 (p95 227) | 189 (p95 225) | +13.2% | **Above 10%** (p = 0.84); CV 23%, unstable |
| Burst alone (ms) | 206 (p95 276) | 190 (p95 278) | -7.7% | Within 10% (p = 1.00); CV 25% |
| Burst with a stalled client (ms) | 178 (p95 268) | 193 (p95 274) | +8.6% | Within 10% (p = 0.84); CV 26% |
| Create, stop and delete p50 (ms) | 6.66 (p95 11.0) | 6.29 (p95 8.52) | -5.6% | Within 10% (p = 0.31); CV 29% |
| Create, stop and delete p95 (ms) | 8.85 (p95 15.6) | 8.66 (p95 12.5) | -2.1% | Within 10% (p = 0.42); CV 34% |
| Memory after the cycles (MiB) | 25.4 (p95 25.6) | 25.6 (p95 25.8) | +0.8% | Within 10% (p = 0.17); CV 1% |
| Stop with 10 sessions (ms) | 224 (p95 258) | 227 (p95 325) | +1.3% | Within 10% (p = 1.00); CV 37% |

**macOS Intel** (Darwin 24.6.0 x64, Intel(R) Core(TM) i7-8700B CPU @ 3.20GHz, 4 processors, 5 + 5 runs)

| Metric | v0.2.3 | v0.3.0 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 38.8 (p95 44.0) | 47.0 (p95 57.7) | +21.1% | **Above 10%** (p = 0.31); CV 25%, unstable |
| Idle CPU (%) | 0 (p95 0.08) | 0 (p95 0) | 0.0% | Within 10% (p = 1.00); CV 224% |
| Idle memory (MiB) | 9.00 (p95 9.00) | 9.10 (p95 9.18) | +1.1% | Within 10% (p < 0.01); CV 0% |
| Memory, 1 session (MiB) | 10.6 (p95 10.6) | 11.3 (p95 11.5) | +6.6% | Within 10% (p < 0.01); CV 1% |
| Memory, 4 sessions (MiB) | 12.2 (p95 12.2) | 12.7 (p95 12.8) | +4.1% | Within 10% (p < 0.01); CV 1% |
| Memory, 10 sessions (MiB) | 15.1 (p95 15.1) | 15.5 (p95 15.5) | +2.6% | Within 10% (p < 0.01); CV 0% |
| CPU, 10 sessions (%) | 0.10 (p95 0.18) | 0.10 (p95 0.18) | 0.0% | Within 10% (p = 0.88); CV 105% |
| Throughput (MiB/s) | 7.70 (p95 9.52) | 8.80 (p95 9.86) | +14.3% | Better by more than 10% (p = 0.16); CV 14% |
| Keystroke echo p50 (ms) | 0.64 (p95 0.65) | 0.48 (p95 0.63) | -25.0% | Better by more than 10% (p = 0.09); CV 18% |
| Keystroke echo p95 (ms) | 0.86 (p95 1.00) | 0.79 (p95 1.65) | -8.1% | Within 10% (p = 0.13); CV 54% |
| Keystroke echo p99 (ms) | 1.00 (p95 1.27) | 1.03 (p95 7.01) | +3.0% | Within 10% (p = 0.84); CV 137% |
| Full snapshot (ms) | 1.07 (p95 1.26) | 1.22 (p95 1.96) | +14.0% | **Above 10%** (p = 0.69); CV 35%, unstable |
| Reconnection (ms) | 2.41 (p95 2.60) | 1.88 (p95 2.82) | -22.0% | Better by more than 10% (p = 0.22); CV 27% |
| Restoration during a burst (ms) | 523 (p95 642) | 528 (p95 619) | +0.9% | Within 10% (p = 0.84); CV 18% |
| Burst alone (ms) | 587 (p95 694) | 609 (p95 646) | +3.9% | Within 10% (p = 1.00); CV 12% |
| Burst with a stalled client (ms) | 629 (p95 703) | 601 (p95 725) | -4.5% | Within 10% (p = 0.84); CV 11% |
| Create, stop and delete p50 (ms) | 18.8 (p95 19.8) | 19.0 (p95 24.1) | +1.0% | Within 10% (p = 0.69); CV 24% |
| Create, stop and delete p95 (ms) | 20.9 (p95 24.5) | 21.2 (p95 69.2) | +1.3% | Within 10% (p = 1.00); CV 89% |
| Memory after the cycles (MiB) | 27.7 (p95 28.2) | 28.0 (p95 28.9) | +1.1% | Within 10% (p = 0.41); CV 2% |
| Stop with 10 sessions (ms) | 150 (p95 275) | 156 (p95 303) | +3.6% | Within 10% (p = 1.00); CV 48% |

**While an agent uses Git in the repository**

<details><summary>Linux x86_64</summary>

| Metric | v0.2.3 | v0.3.0 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 10.8 (p95 13.8) | 11.7 (p95 12.6) | +8.3% | Within 10% (p = 0.65); CV 14% |
| Idle CPU (%) | 0 (p95 0) | 0 (p95 0) | 0.0% | Within 10% (p = 1.00); CV 0% |
| Idle memory (MiB) | 13.3 (p95 13.3) | 14.3 (p95 14.4) | +7.5% | Within 10% (p < 0.01); CV 1% |
| Memory, 1 session (MiB) | 15.1 (p95 15.2) | 16.7 (p95 16.8) | +10.6% | **Above 10%** (p < 0.01); CV 1% |
| Memory, 4 sessions (MiB) | 16.5 (p95 16.6) | 18.1 (p95 18.1) | +9.7% | Within 10% (p < 0.01); CV 1% |
| Memory, 10 sessions (MiB) | 18.9 (p95 19.0) | 20.6 (p95 20.7) | +9.0% | Within 10% (p < 0.01); CV 1% |
| CPU, 10 sessions (%) | 0 (p95 0.10) | 0.20 (p95 0.20) | 0.0% | Within 10% (p = 0.02); CV 137% |
| Throughput (MiB/s) | 34.1 (p95 35.6) | 35.0 (p95 36.1) | +2.6% | Within 10% (p = 0.40); CV 3% |
| Keystroke echo p50 (ms) | 0.25 (p95 0.26) | 0.24 (p95 0.25) | -4.0% | Within 10% (p = 0.04); CV 2% |
| Keystroke echo p95 (ms) | 0.66 (p95 40.7) | 0.34 (p95 0.37) | -48.5% | Better by more than 10% (p < 0.01); CV 133% |
| Keystroke echo p99 (ms) | 41.3 (p95 41.4) | 0.62 (p95 0.69) | -98.5% | Better by more than 10% (p < 0.01); CV 17% |
| Full snapshot (ms) | 0.88 (p95 1.04) | 1.01 (p95 1.07) | +14.8% | **Above 10%** (p = 0.22); CV 13%, unstable |
| Reconnection (ms) | 1.10 (p95 1.12) | 1.06 (p95 1.15) | -3.6% | Within 10% (p = 0.47); CV 4% |
| Restoration during a burst (ms) | 137 (p95 139) | 146 (p95 148) | +6.6% | Within 10% (p = 0.10); CV 4% |
| Burst alone (ms) | 211 (p95 215) | 170 (p95 174) | -19.4% | Better by more than 10% (p < 0.01); CV 4% |
| Burst with a stalled client (ms) | 211 (p95 214) | 171 (p95 176) | -19.1% | Better by more than 10% (p < 0.01); CV 2% |
| Create, stop and delete p50 (ms) | 9.58 (p95 9.71) | 9.58 (p95 10.3) | 0.0% | Within 10% (p = 0.44); CV 5% |
| Create, stop and delete p95 (ms) | 11.1 (p95 12.3) | 12.1 (p95 13.0) | +8.5% | Within 10% (p = 0.10); CV 6% |
| Memory after the cycles (MiB) | 40.7 (p95 42.8) | 42.4 (p95 43.3) | +4.2% | Within 10% (p = 0.21); CV 4% |
| Stop with 10 sessions (ms) | 106 (p95 107) | 106 (p95 106) | -0.2% | Within 10% (p = 0.48); CV 0% |

Git load v0.2.3: steps 90/91/91/91/92, commits 22/22/22/22/23, interface reads 0/0/0/0/0, failures 0/0/0/0/0; Git load v0.3.0: steps 86/86/85/86/86, commits 21/21/21/21/21, interface reads 12/12/11/12/12, failures 0/0/0/0/0

</details>

<details><summary>Linux ARM64</summary>

| Metric | v0.2.3 | v0.3.0 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 10.5 (p95 10.7) | 10.8 (p95 11.3) | +2.9% | Within 10% (p = 0.02); CV 3% |
| Idle CPU (%) | 0 (p95 0) | 0 (p95 0) | 0.0% | Within 10% (p = 1.00); CV 0% |
| Idle memory (MiB) | 12.2 (p95 12.2) | 13.1 (p95 13.2) | +7.4% | Within 10% (p < 0.01); CV 1% |
| Memory, 1 session (MiB) | 13.6 (p95 13.7) | 15.5 (p95 15.6) | +14.0% | **Above 10%** (p < 0.01); CV 1% |
| Memory, 4 sessions (MiB) | 15.0 (p95 15.3) | 16.8 (p95 17.0) | +12.0% | **Above 10%** (p < 0.01); CV 1% |
| Memory, 10 sessions (MiB) | 17.7 (p95 17.8) | 19.4 (p95 19.7) | +9.6% | Within 10% (p < 0.01); CV 1% |
| CPU, 10 sessions (%) | 0 (p95 0.08) | 0.10 (p95 0.10) | 0.0% | Within 10% (p = 0.52); CV 224% |
| Throughput (MiB/s) | 49.1 (p95 51.0) | 49.0 (p95 50.6) | -0.2% | Within 10% (p = 0.84); CV 3% |
| Keystroke echo p50 (ms) | 0.30 (p95 0.31) | 0.28 (p95 0.29) | -6.7% | Within 10% (p = 0.05); CV 3% |
| Keystroke echo p95 (ms) | 41.0 (p95 41.1) | 0.37 (p95 0.41) | -99.1% | Better by more than 10% (p < 0.01); CV 6% |
| Keystroke echo p99 (ms) | 41.4 (p95 41.6) | 0.59 (p95 0.82) | -98.6% | Better by more than 10% (p < 0.01); CV 23% |
| Full snapshot (ms) | 0.75 (p95 0.84) | 0.80 (p95 0.84) | +6.7% | Within 10% (p = 0.28); CV 14% |
| Reconnection (ms) | 1.17 (p95 1.24) | 1.20 (p95 1.26) | +2.6% | Within 10% (p = 0.29); CV 3% |
| Restoration during a burst (ms) | 106 (p95 111) | 111 (p95 118) | +4.3% | Within 10% (p = 0.22); CV 4% |
| Burst alone (ms) | 162 (p95 165) | 124 (p95 127) | -23.5% | Better by more than 10% (p < 0.01); CV 2% |
| Burst with a stalled client (ms) | 159 (p95 165) | 129 (p95 140) | -18.9% | Better by more than 10% (p < 0.01); CV 5% |
| Create, stop and delete p50 (ms) | 8.51 (p95 9.31) | 9.19 (p95 9.46) | +8.0% | Within 10% (p = 0.22); CV 6% |
| Create, stop and delete p95 (ms) | 9.96 (p95 10.3) | 10.6 (p95 11.1) | +6.5% | Within 10% (p = 0.06); CV 5% |
| Memory after the cycles (MiB) | 37.9 (p95 40.1) | 40.2 (p95 40.5) | +6.1% | Within 10% (p = 0.10); CV 8% |
| Stop with 10 sessions (ms) | 107 (p95 107) | 107 (p95 107) | -0.3% | Within 10% (p = 0.44); CV 0% |

Git load v0.2.3: steps 91/91/89/89/89, commits 22/22/22/22/22, interface reads 0/0/0/0/0, failures 0/0/0/0/0; Git load v0.3.0: steps 83/83/82/83/83, commits 20/20/20/20/20, interface reads 12/11/12/11/11, failures 0/0/0/0/0

</details>

<details><summary>Windows x86_64</summary>

| Metric | v0.2.3 | v0.3.0 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 72.6 (p95 102) | 58.3 (p95 61.3) | -19.7% | Better by more than 10% (p = 0.69); CV 31% |
| Idle CPU (%) | 0 (p95 0) | 0 (p95 0) | 0.0% | Within 10% (p = 1.00); CV 0% |
| Idle memory (MiB) | 14.9 (p95 14.9) | 15.3 (p95 15.3) | +2.7% | Within 10% (p < 0.01); CV 0% |
| Memory, 1 session (MiB) | 19.2 (p95 19.3) | 20.2 (p95 20.4) | +5.2% | Within 10% (p < 0.01); CV 1% |
| Memory, 4 sessions (MiB) | 20.7 (p95 20.8) | 21.5 (p95 21.9) | +3.9% | Within 10% (p < 0.01); CV 1% |
| Memory, 10 sessions (MiB) | 23.5 (p95 23.7) | 24.9 (p95 25.1) | +6.0% | Within 10% (p < 0.01); CV 2% |
| CPU, 10 sessions (%) | 0 (p95 0) | 0.61 (p95 0.73) | 0.0% | Within 10% (p < 0.01); CV 52% |
| Throughput (MiB/s) | 12.8 (p95 13.3) | 12.5 (p95 13.1) | -2.3% | Within 10% (p = 0.49); CV 5% |
| Keystroke echo p50 (ms) | 0.45 (p95 0.47) | 0.46 (p95 0.49) | +2.2% | Within 10% (p = 0.44); CV 6% |
| Keystroke echo p95 (ms) | 9.46 (p95 14.7) | 10.2 (p95 12.9) | +7.9% | Within 10% (p = 0.80); CV 25% |
| Keystroke echo p99 (ms) | 21.7 (p95 22.8) | 16.6 (p95 21.6) | -23.8% | Better by more than 10% (p = 0.69); CV 28% |
| Full snapshot (ms) | 1.07 (p95 1.12) | 1.08 (p95 1.17) | +0.9% | Within 10% (p = 0.84); CV 9% |
| Reconnection (ms) | 1.47 (p95 1.56) | 1.48 (p95 1.55) | +0.7% | Within 10% (p = 0.98); CV 5% |
| Restoration during a burst (ms) | 430 (p95 444) | 442 (p95 464) | +2.7% | Within 10% (p = 0.55); CV 4% |
| Burst alone (ms) | 510 (p95 551) | 492 (p95 516) | -3.4% | Within 10% (p = 0.22); CV 5% |
| Burst with a stalled client (ms) | 499 (p95 538) | 493 (p95 506) | -1.2% | Within 10% (p = 0.69); CV 6% |
| Create, stop and delete p50 (ms) | 211 (p95 212) | 212 (p95 212) | +0.3% | Within 10% (p = 0.03); CV 0% |
| Create, stop and delete p95 (ms) | 223 (p95 223) | 224 (p95 229) | +0.5% | Within 10% (p = 0.06); CV 1% |
| Memory after the cycles (MiB) | 26.0 (p95 26.2) | 27.0 (p95 27.2) | +3.8% | Within 10% (p < 0.01); CV 1% |
| Stop with 10 sessions (ms) | 219 (p95 220) | 219 (p95 221) | +0.0% | Within 10% (p = 0.55); CV 23% |

Git load v0.2.3: steps 130/130/129/129/129, commits 32/32/32/32/32, interface reads 0/0/0/0/0, failures 0/0/0/0/0; Git load v0.3.0: steps 130/131/130/129/129, commits 32/32/32/32/32, interface reads 22/22/22/22/22, failures 0/0/0/0/0

</details>

<details><summary>macOS Apple silicon</summary>

| Metric | v0.2.3 | v0.3.0 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 26.4 (p95 31.6) | 26.6 (p95 34.0) | +0.8% | Within 10% (p = 0.69); CV 17% |
| Idle CPU (%) | 0 (p95 0) | 0 (p95 0) | 0.0% | Within 10% (p = 1.00); CV 0% |
| Idle memory (MiB) | 11.3 (p95 11.4) | 11.6 (p95 11.7) | +2.7% | Within 10% (p < 0.01); CV 1% |
| Memory, 1 session (MiB) | 13.0 (p95 13.3) | 14.0 (p95 14.1) | +7.7% | Within 10% (p < 0.01); CV 1% |
| Memory, 4 sessions (MiB) | 14.5 (p95 14.8) | 15.4 (p95 15.7) | +6.2% | Within 10% (p < 0.01); CV 1% |
| Memory, 10 sessions (MiB) | 17.2 (p95 17.5) | 18.2 (p95 18.5) | +5.8% | Within 10% (p < 0.01); CV 1% |
| CPU, 10 sessions (%) | 0 (p95 0.08) | 0.20 (p95 0.28) | 0.0% | Within 10% (p = 0.02); CV 224% |
| Throughput (MiB/s) | 36.4 (p95 37.7) | 37.3 (p95 39.1) | +2.5% | Within 10% (p = 0.42); CV 6% |
| Keystroke echo p50 (ms) | 0.18 (p95 0.19) | 0.16 (p95 0.16) | -11.1% | Better by more than 10% (p = 0.05); CV 6% |
| Keystroke echo p95 (ms) | 0.29 (p95 0.32) | 0.22 (p95 0.23) | -24.1% | Better by more than 10% (p = 0.03); CV 14% |
| Keystroke echo p99 (ms) | 0.41 (p95 0.98) | 0.29 (p95 0.33) | -29.3% | Better by more than 10% (p = 0.03); CV 61% |
| Full snapshot (ms) | 0.55 (p95 0.63) | 0.54 (p95 0.67) | -1.8% | Within 10% (p = 0.60); CV 18% |
| Reconnection (ms) | 0.76 (p95 0.78) | 0.71 (p95 0.74) | -6.6% | Within 10% (p = 0.06); CV 4% |
| Restoration during a burst (ms) | 143 (p95 158) | 136 (p95 138) | -4.8% | Within 10% (p = 0.21); CV 8% |
| Burst alone (ms) | 170 (p95 178) | 158 (p95 166) | -7.1% | Within 10% (p = 0.03); CV 5% |
| Burst with a stalled client (ms) | 160 (p95 164) | 161 (p95 163) | +0.8% | Within 10% (p = 1.00); CV 3% |
| Create, stop and delete p50 (ms) | 5.46 (p95 5.87) | 5.48 (p95 6.41) | +0.4% | Within 10% (p = 1.00); CV 11% |
| Create, stop and delete p95 (ms) | 6.84 (p95 10.6) | 6.46 (p95 8.22) | -5.6% | Within 10% (p = 0.42); CV 27% |
| Memory after the cycles (MiB) | 25.5 (p95 25.9) | 26.1 (p95 26.7) | +2.4% | Within 10% (p = 0.02); CV 2% |
| Stop with 10 sessions (ms) | 214 (p95 257) | 208 (p95 260) | -2.8% | Within 10% (p = 0.69); CV 28% |

Git load v0.2.3: steps 78/77/78/79/78, commits 19/19/19/19/19, interface reads 0/0/0/0/0, failures 0/0/0/0/0; Git load v0.3.0: steps 79/78/77/78/77, commits 19/19/19/19/19, interface reads 12/12/11/11/11, failures 0/0/0/0/0

</details>

<details><summary>macOS Intel</summary>

| Metric | v0.2.3 | v0.3.0 | Difference | Qualification |
|---|---|---|---|---|
| Daemon start-up (ms) | 45.8 (p95 67.8) | 37.6 (p95 48.4) | -17.9% | Better by more than 10% (p = 0.22); CV 27% |
| Idle CPU (%) | 0 (p95 0) | 0 (p95 0) | 0.0% | Within 10% (p = 1.00); CV 0% |
| Idle memory (MiB) | 9.00 (p95 9.00) | 9.20 (p95 9.20) | +2.2% | Within 10% (p < 0.01); CV 0% |
| Memory, 1 session (MiB) | 10.9 (p95 11.0) | 11.9 (p95 12.1) | +9.2% | Within 10% (p < 0.01); CV 1% |
| Memory, 4 sessions (MiB) | 12.5 (p95 12.6) | 13.3 (p95 13.4) | +6.4% | Within 10% (p < 0.01); CV 1% |
| Memory, 10 sessions (MiB) | 15.3 (p95 15.5) | 16.5 (p95 16.8) | +7.8% | Within 10% (p < 0.01); CV 1% |
| CPU, 10 sessions (%) | 0.10 (p95 0.10) | 0.40 (p95 0.48) | +300.0% | Within 10% (p < 0.01); CV 91% |
| Throughput (MiB/s) | 8.10 (p95 9.16) | 8.10 (p95 10.2) | 0.0% | Within 10% (p = 1.00); CV 21% |
| Keystroke echo p50 (ms) | 0.66 (p95 0.72) | 0.58 (p95 0.64) | -12.1% | Better by more than 10% (p = 0.22); CV 21% |
| Keystroke echo p95 (ms) | 1.03 (p95 1.31) | 0.83 (p95 0.95) | -19.4% | Better by more than 10% (p = 0.03); CV 24% |
| Keystroke echo p99 (ms) | 1.90 (p95 2.29) | 1.15 (p95 1.35) | -39.5% | Better by more than 10% (p = 0.06); CV 32% |
| Full snapshot (ms) | 1.46 (p95 2.45) | 1.18 (p95 1.39) | -19.2% | Better by more than 10% (p = 0.06); CV 36% |
| Reconnection (ms) | 2.15 (p95 2.90) | 2.43 (p95 2.51) | +13.0% | **Above 10%** (p = 0.97); CV 24%, unstable |
| Restoration during a burst (ms) | 539 (p95 634) | 543 (p95 575) | +0.9% | Within 10% (p = 0.69); CV 17% |
| Burst alone (ms) | 629 (p95 756) | 627 (p95 728) | -0.3% | Within 10% (p = 0.55); CV 19% |
| Burst with a stalled client (ms) | 658 (p95 795) | 643 (p95 734) | -2.3% | Within 10% (p = 0.42); CV 19% |
| Create, stop and delete p50 (ms) | 20.2 (p95 20.6) | 17.4 (p95 20.3) | -13.7% | Better by more than 10% (p = 0.31); CV 14% |
| Create, stop and delete p95 (ms) | 23.1 (p95 23.9) | 20.5 (p95 25.1) | -11.4% | Better by more than 10% (p = 1.00); CV 14% |
| Memory after the cycles (MiB) | 28.1 (p95 29.0) | 29.3 (p95 29.6) | +4.3% | Within 10% (p = 0.02); CV 2% |
| Stop with 10 sessions (ms) | 223 (p95 228) | 125 (p95 187) | -44.0% | Better by more than 10% (p = 0.03); CV 28% |

Git load v0.2.3: steps 110/114/111/116/117, commits 27/28/27/29/29, interface reads 0/0/0/0/0, failures 0/0/0/0/0; Git load v0.3.0: steps 105/107/114/114/116, commits 26/26/28/28/29, interface reads 17/16/19/18/19, failures 0/0/0/0/0

</details>

**Large repositories** (Git qualification, same run; details in [Git qualification](#git-qualification)): on 50,000 files and 10,000 commits, a status took 140 to 259 ms, a diff 7 to 35 ms, the first page of history 83 to 231 ms and a page 9,000 commits deep 119 to 324 ms; creating a working tree, which checks out 50,000 files, took 1.0 to 1.6 s on Linux, 7.5 s on Apple silicon and 18.0 to 18.4 s on Windows and macOS Intel. With 1,001 branches, 21 working trees and 10 sessions, the 21 statuses read at once took 101 ms to 1.6 s, at most eight Git processes ran at once, and the daemon used 16.8 to 25.8 MiB.

## Acceptance criteria

| ID | Criterion | Critical | Status | Evidence |
|---|---|---|---|---|
| AC-01 | Existing v0.2.3 projects, profiles, sessions and workspace data are preserved during migration. | Yes | PASS | `a_database_written_by_version_0_2_3_is_upgraded_without_loss` (a database written as v0.2.3 does: backup, then every project, the five profiles with their environment, five sessions with launch configuration and saved screen, the workspace, layouts and preferences unchanged at schema 3) and `a_failed_upgrade_leaves_the_version_0_2_3_database_as_it_was`; `g19_a_version_0_2_3_database_is_linked_without_changing_sessions`; installer updates from the published v0.2.3 and v0.2.2 on the five targets (CI [47623121550](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623121550)) |
| AC-02 | Linked worktrees share the correct local repository identity. | Yes | PASS | `linked_worktrees_share_one_identity_and_clones_do_not` and `another_spelling_of_the_path_gives_the_same_identity` (bridge-git); G-01 in `g01_to_g05_identity_discovery_creation_and_branch_conflicts`; Q-03 (another spelling of a path) and Q-04 (through a junction or link) on the five targets ([47623123809](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623123809)) |
| AC-03 | Independent clones are not incorrectly merged into one repository. | Yes | PASS | `linked_worktrees_share_one_identity_and_clones_do_not`; G-02 in `g01_to_g05_identity_discovery_creation_and_branch_conflicts` (two clones stay two repositories and two projects) |
| AC-04 | Existing Git worktrees can be discovered and imported. | Yes | PASS | G-04 in `g01_to_g05_identity_discovery_creation_and_branch_conflicts` (an existing working tree is listed as discovered, imported as *imported*, and a second import is refused); Q-03 (importing a tracked working tree under another letter case is refused: `worktree_tracked` on Windows and macOS, `worktree_unavailable` on Linux, where that spelling is another folder) |
| AC-05 | New worktrees can be created from validated references. | Yes | PASS | `worktrees_are_created_from_validated_targets_and_branches_are_not_reused` (new branch, existing branch, commit; invalid names and revisions refused before Git runs); G-03; end-to-end steps 2 to 5; Q-01, Q-04, Q-05 and Q-07 create working trees on the five targets ([47623123809](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623123809)) |
| AC-06 | Local branches can be created safely. | Yes | PASS | `branch_names_are_checked_before_git_sees_them` (leading `-`, spaces, control characters, `@{`, over 200 characters refused) and `git check-ref-format`; G-05 in `g05_branches_in_use_or_existing_are_refused_without_changes` (an existing branch is refused and no reference changes); Q-03 (a branch differing only in letter case: refused by Git on Windows and macOS with the references unchanged, created on Linux where Git allows it); end-to-end steps 2 and 4 |
| AC-07 | Branches already checked out elsewhere are not forcibly reused. | Yes | PASS | `g05_branches_in_use_or_existing_are_refused_without_changes`, `worktrees_are_created_from_validated_targets_and_branches_are_not_reused`; the branch list offers only branches no working tree has checked out; no `--force`, `-B` or `--ignore-other-worktrees` is passed to Git anywhere in `crates/` |
| AC-08 | Sessions launch in the exact selected worktree. | Yes | PASS | G-06 in `g06_g10_g14_sessions_run_in_their_own_worktree_and_protect_it` (session folder equals the working tree, each writes its own file); end-to-end step 8 (each shell prints its folder); Q-01 and Q-07 on the five targets; three real agents each in its own working tree |
| AC-09 | Multiple sessions can operate in distinct worktrees of one repository. | Yes | PASS | G-06 (three sessions in three working trees); end-to-end steps 6 to 8; Q-07 (ten sessions in ten working trees of one repository, each status listing only its own file) on the five targets ([47623123809](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623123809)) |
| AC-10 | Worktree changes do not silently alter the cwd of running sessions. | Yes | PASS | A session's folder is part of its launch configuration and never rewritten; switching (`g11_branches_switch_only_in_clean_inactive_worktrees`) and removal (G-10) are refused while a session runs; `g12_missing_and_moved_worktrees_keep_their_sessions` (a session whose working tree disappeared keeps its folder, and a moved working tree changes nothing until **Locate…**; another folder is used only through **Restart in a working tree…**) |
| AC-11 | Worktree status reflects actual Git state. | Yes | PASS | `status_and_diffs_match_git` and `g16_g17_g18_diffs_history_and_comparisons_match_git` compare with Git's own output; Q-05 (700 changes among 50,000 files) and Q-07 (21 working trees) compare with what was written, on the five targets; end-to-end step 9 |
| AC-12 | External Git changes are detected without requiring a daemon restart. | Yes | PASS | `g07_external_changes_are_announced_without_a_restart` and `g07_files_written_by_a_session_invalidate_the_status`; Q-07: a commit made outside Agent Bridge announced in 1.49 to 1.51 s (p50 per target); the 30-second refresh for changes by programs that print nothing is documented (L-01) |
| AC-13 | Staged, unstaged, untracked and conflicted files are represented accurately. | Yes | PASS | `status_and_diffs_match_git` (staged, unstaged, untracked, renamed, deleted, binary and a file named `-dash.txt`) and `conflicts_are_reported_as_unmerged`; G-16; web unit tests of the change list |
| AC-14 | File diffs are accurate, bounded and safely rendered. | Yes | PASS | G-16 and `status_and_diffs_match_git` against `git diff`; patches cut at 2 MiB or 20,000 lines and untracked files at 2 MiB, with the cut reported (`diff.rs` tests); `--no-ext-diff --no-textconv` (G-21); the interface renders text through React only, with no `innerHTML`, and shows control characters in paths as escapes (`model.test.ts`, `diff.test.ts`) |
| AC-15 | Local commit history is available with bounded pagination. | Yes | PASS | `history_pages_merges_roots_and_comparisons` (pages anchored on a starting commit do not drift when commits arrive; merges and roots) and G-17; at most 200 commits per page; Q-05 reads a page 9,000 commits deep on the five targets |
| AC-16 | Branch comparisons accurately reflect the selected Git comparison semantics. | Yes | PASS | `history_pages_merges_roots_and_comparisons` checks both modes (from the common ancestor and direct) against `git rev-list`; G-18; Q-05 checks ahead and behind counts on the five targets; end-to-end step 13 |
| AC-17 | Dirty worktrees cannot be destructively removed through Agent Bridge. | Yes | PASS | Removal runs only `git worktree remove` without `--force`, after the blocker check and with the confirmed path and `HEAD`; G-08 in `g08_g09_g22_removal_keeps_user_files_branches_and_history` (staged and unstaged changes, conflicts, unreachable commits, operation in progress), `removal_and_switching_respect_git_protections`, `g08_working_trees_that_declare_submodules_are_not_removed`; end-to-end step 21 |
| AC-18 | Untracked and ignored user files are protected during removal. | Yes | PASS | G-09 in `g08_g09_g22_removal_keeps_user_files_branches_and_history` (untracked and ignored files block removal and are still on disk); Q-01 refuses removal for an untracked file on the five targets; branch switches use `--no-overwrite-ignore` |
| AC-19 | Worktrees used by active managed sessions cannot be removed or switched by Agent Bridge. | Yes | PASS | G-10 and G-14 in `g06_g10_g14_sessions_run_in_their_own_worktree_and_protect_it` (removal refused with `active_sessions`; a launch racing a removal never leaves a session running in a removed folder), `g11_branches_switch_only_in_clean_inactive_worktrees`; end-to-end steps 18 and 19; real agents (removal refused while each ran) |
| AC-20 | Removing a worktree does not delete its branch or session history. | Yes | PASS | G-08 and G-22 (branch and commits kept after removal), `repositories_and_worktrees_keep_session_history_when_removed`; end-to-end step 23; Q-01 checks the branch on the five targets |
| AC-21 | Imported worktrees can be forgotten without deleting their files. | Yes | PASS | G-22 in `g08_g09_g22_removal_keeps_user_files_branches_and_history`: forgetting an imported working tree answers 204, leaves its files and Git's registration in place and lists it as discovered again; removing it is refused (`not_managed`) |
| AC-22 | Missing worktrees are handled without silently recreating or reassigning sessions. | Yes | PASS | `g12_missing_and_moved_worktrees_keep_their_sessions`: missing and moved working trees are shown as such with their sessions; restarting a session whose folder is gone fails and keeps its folder ("the directory is never guessed"); a new session there is refused (`worktree_unavailable`); a moved one is attached again only through **Locate…**; nothing is recreated or reassigned |
| AC-23 | Concurrent Agent Bridge Git operations preserve repository consistency. | Yes | PASS | `g13_concurrent_creations_of_one_branch_stay_consistent` (four concurrent creations of one branch: exactly one succeeds, the others get `branch_exists`, `git fsck` is clean and Git and the database agree); `g13_an_operation_sent_twice_runs_once` (a repeated `operation_id` returns the first operation without running Git again, and is refused for another kind of operation); repository and working tree locks; Q-07 (20 working trees created and 21 statuses read at once, at most eight Git processes) |
| AC-24 | External Git lock conflicts are handled without bypassing Git protections. | Yes | PASS | `locks_held_by_other_processes_are_reported_and_left_alone`: with `index.lock` held, a switch fails as `Locked` (`409 git_lock` through the API) and the lock file is left in place; the switch succeeds once it is gone |
| AC-25 | Interrupted or partially failed operations leave recoverable state. | Yes | PASS | `g15_an_interrupted_creation_is_reconciled_after_a_restart`, `git_operations_are_recorded_and_interrupted_ones_found_again`; `g08_a_folder_held_open_by_another_program_is_reported_and_kept` (`removal_incomplete`, record kept and forgettable); Q-02 on the five targets and Q-06 on Linux and macOS leave no folder, registration, record or branch (on Windows, a creation that fails for an unwritable folder can leave its new branch, which can be deleted: L-08) |
| AC-26 | Git operations are bounded and do not permanently block terminal processing. | Yes | PASS | Time limits on every Git command and at most eight Git processes (G-20 and Q-07: peak 8 on every target); Git at lower priority than terminals (F-10); G-20 (input answered and every line delivered during a burst with Git reads); S-11 on the five targets in [47623123809](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623123809): every line delivered in order; with Git reads the burst took 2.4, 1.8, 4.9, 3.2 and 1.8 times as long on Linux x86_64, Linux ARM64, Windows, macOS Apple silicon and macOS Intel, within the scenario's bound (the Windows slowdown is L-10) |
| AC-27 | Git command arguments, paths and displayed content are handled safely. | Yes | PASS | Argument lists, never a shell, `--literal-pathspecs`; `branch_names_are_checked_before_git_sees_them`; `clone_urls_reject_option_injection_and_helpers`; `worktree_files_are_read_without_leaving_the_tree`, and G-16 refusing `../outside.txt` and returning `<script>` content as plain text; G-21 and `reads_do_not_run_helpers_configured_in_the_repository`; Q-01 paths with spaces, accents, CJK and decomposed Unicode on the five targets; web tests of escaped paths |
| AC-28 | Existing localhost authentication and security protections remain effective. | Yes | PASS | `requests_are_restricted_to_loopback_origins_and_authenticated_clients`, `launch_codes_grant_single_use_browser_tokens`, and `git_routes_require_authentication` (every Git route refuses requests without a token) in CI [47623121550](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623121550) |
| AC-29 | Git features are usable from the existing minimal workspace interface. | Yes | PASS | `web/e2e/git-worktrees.spec.ts`, steps 1 to 23, in Chromium and Firefox on Windows, Linux and macOS (CI [47623121550](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623121550)); the Git panel, the sidebar grouping and 13 palette commands; screenshots in `docs/images/git-*.png` |
| AC-30 | Existing terminal fidelity and runtime qualification suites pass. | Yes | PASS | Terminal fidelity tests and the end-to-end suite in CI [47623121550](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623121550); runtime qualification [47623123809](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623123809): 32 / 32 jobs; S-01 to S-11 passed on the five targets (58 / 58 results each), with 0 failures in the repeated activity, reload, resize and end-to-end runs |
| AC-31 | Performance is compared with v0.2.3 under representative Git workloads. | Yes | PASS | Performance job of [47623123809](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623123809) on the five targets: five interleaved pairs of v0.2.3 and v0.3.0, without and with an agent using Git in the sessions' repository; Q-05 and Q-07 timings; see [Performance](#performance) |
| AC-32 | New Git operations are qualified on the existing distribution targets. | Yes | PASS | Git job of [47623123809](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623123809) on Linux x64, Linux ARM64, Windows, macOS Apple silicon and macOS Intel: bridge-git tests, daemon working tree tests and Q-01 to Q-07, and the same with Apple's Git on both macOS targets |
| AC-33 | Real agent smoke tests are completed when available, with unavailable agents documented. | No | PASS | Codex, Claude Code and OpenCode run on Windows, each in its own working tree with its own empty configuration (`docs/measurements/real-agents-v0.3.0-windows-x64.json`); Gemini CLI is not installed on the test machine, documented |
| AC-34 | Upgrading from v0.2.3 preserves existing user data. | Yes | PASS | Installer updates from the published v0.2.3 and v0.2.2 on the five targets (CI [47623121550](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623121550); release [47635676398](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47635676398)): the installer leaves the data directory untouched, the first start writes the schema-2 backup and links projects and sessions, every piece of data is still served, and v0.2.3 then refuses the upgraded database without changing it |
| AC-35 | Installation and uninstallation remain functional on all five distribution targets. | Yes | PASS | Installer suites on the five targets in CI [47623121550](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623121550) (qualified commit), [47632940892](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47632940892) and [47635662531](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47635662531) (release commit), and in the release workflow [47635676398](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47635676398) with the release archives, 0 failures; install, reinstall, explicit downgrade and uninstall (data kept) on each; the public one-line installers installed, started and uninstalled the published 0.3.0 on the five runners; see [Installer qualification](#installer-qualification) |
| AC-36 | Release archives and checksums carry verified provenance attestations. | Yes | PASS | `gh attestation verify --source-ref refs/tags/v0.3.0 --signer-workflow OmegaMc1331/agent-bridge/.github/workflows/release.yml` passes for the five archives and `SHA256SUMS`, downloaded into an empty folder: source `refs/tags/v0.3.0`, commit `273b5aa`, workflow `release.yml`, run 47635676398; `sha256sum -c SHA256SUMS` passes and every file matches the digest GitHub records; the release's own provenance job ([47635676398](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47635676398)) passed |
| AC-37 | All new commits comply with the requested Git attribution rules. | Yes | PASS | 46 commits from `cfe3428` to `v0.3.0` and the report commit after it: author and committer `OmegaMc1331` with the user's configured address for each, no trailer, no `Co-authored-by`, no mention of an AI tool, unsigned as before; `main` fast-forwarded only, no tag moved; see [Git audit](#git-audit) |
| AC-38 | Release tag, source commit, binary versions and provenance are consistent. | Yes | PASS | Annotated tag `v0.3.0` (object `d7b81b7`) of commit `273b5aa`, which was `origin/main` at publication and passed CI 20 / 20 twice; the attestations name `refs/tags/v0.3.0` and `273b5aa`; `Cargo.toml`, `Cargo.lock` and `web/package.json` say 0.3.0; the downloaded Windows binary prints `agent-bridge 0.3.0`, the macOS Intel build on an Intel processor and the five published installs report 0.3.0; the release title is the tag's subject |
| AC-39 | Remaining limitations and unsupported Git configurations are accurately documented. | Yes | PASS | README *Current limitations*; [Git configurations](docs/git-integration.md#git-configurations) (refused and untested configurations); [platform-support.md](docs/platform-support.md#git) (letter case, Unicode, long paths, links, permissions, timings per target); the audit's L-01 to L-10; CHANGELOG *Known limitations* |

## Platform qualification

| Target | Runner | Git | Build and smoke test | Rust tests | Git tests and Q-01 to Q-07 | Runtime scenarios | Browser end-to-end | Performance | Installers |
|---|---|---|---|---|---|---|---|---|---|
| Linux x86_64 | `ubuntu-latest`, Ubuntu 24.04 | 2.56.1 | Yes | 217 | Yes | S-01 to S-11 | Chromium, Firefox | Yes | Yes |
| Linux ARM64 | `ubuntu-24.04-arm` | 2.56.1 | Yes | Git crate (46) and daemon working tree tests (18) | Yes | S-01 to S-11 | — | Yes | Yes |
| Windows x86_64 | `windows-latest`, Windows 10.0.26100 | 2.56.1.windows.1 | Yes | 225 | Yes (Q-06 not applicable) | S-01 to S-11 | Chromium, Firefox | Yes | Windows PowerShell 5.1, PowerShell 7, `install.sh` under Git Bash |
| macOS Apple silicon | `macos-latest`, Darwin 25.6 | 2.56.1, and Apple's 2.50.1 | Yes | 216 | Yes, with both | S-01 to S-11 | Chromium, Firefox | Yes | Yes, and a shell under Rosetta |
| macOS Intel | `macos-15-intel`, Darwin 24.6 | 2.55.0, and Apple's 2.39.5 | Yes, also run on the Intel processor | Git crate (46) and daemon working tree tests (18) | Yes, with both | S-01 to S-11 | — | Yes | Yes |

All on GitHub's hosted runners, natively: four processors (three on Apple silicon), no GPU. The browsers are Playwright 1.65.1's Chromium (Chrome for Testing 159.0.8154.6) and Firefox 159.0; Safari is not tested. Real agents ran on a Windows 11 machine (build 26300, x64) with Git 2.55.0.windows.5, and a local Git qualification ran there too (six of six scenarios, Q-06 not applicable). The five targets are not equally qualified: Linux ARM64 and macOS Intel run the Git tests, the Git qualification, the runtime scenarios, performance and installation natively, but not the rest of the Rust tests or the browser suites.

## Installer qualification

The installer scripts (`install.sh`, `install.ps1`, `uninstall.sh`, `uninstall.ps1`) are byte-identical to those of v0.2.3: v0.3.0 neither rebuilt them nor gave them a database step. The schema 2 to 3 migration happens when the new daemon first starts.

- **Install, reinstall, downgrade, uninstall.** CI on the qualified commit ([47623121550](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623121550)) ran the installer suites on all five targets: on Linux x64 and ARM64 with five shells (124 tests each, 115 run, 9 platform-specific skips, 0 failures); on macOS Apple silicon and Intel with five shells (114 run, 10 skips), and on Apple silicon with a shell under Rosetta; on Windows with Windows PowerShell 5.1 and PowerShell 7 (110 tests, 92 run, 18 skips) and `install.sh` under Git Bash (124 tests, 70 run, 54 skips). Locking, journaling, recovery, interruption and checksum suites pass unchanged.
- **Update and migration.** On each target, `updates the published v0.2.3 to the candidate…` and `updates the published v0.2.2 to the candidate…` passed in every run of the full suite (the five shells on Linux and macOS, both PowerShells on Windows): the installer replaces only the binary and leaves the data directory byte-identical; at the first start 0.3.0 writes `agent-bridge.db.schema-2.<time>.backup`, every project, profile, session, layout and preference is served unchanged, and projects and sessions are linked to their repository and working tree; then reinstalling the same version changes nothing, a downgrade is refused unless asked for, an explicit downgrade installs v0.2.3 (with the warning that database upgrades only go forward), which refuses to start on the upgraded database and leaves it byte-identical; 0.3.0 is installed again, uninstalled with the data directory kept, and installed once more with every piece of data still served.
- **Preservation.** The data directory is never touched by the installers; the database is copied before its schema changes, and that copy restores v0.2.3 ([migration-v0.3.0.md](docs/migration-v0.3.0.md#going-back-to-v02x)).
- **Before and after publishing.** The release workflow [47635676398](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47635676398) ran the installer suites again with the release archives themselves on the five targets, 0 failures: on each target the updates from the published v0.2.3 and v0.2.2 passed in every full-suite run (five shells on Linux and macOS, both PowerShells on Windows). After publication, its five *Install the published release* jobs ran the public one-line installers (`curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh` on Linux and macOS, `irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 | iex` on Windows PowerShell 5.1 and PowerShell 7): each installed 0.3.0 and checked `--version` and the PATH, started it, saw a second install report it as installed and the uninstaller refuse while it ran, then stopped and uninstalled it with the database kept. Locally, in an isolated folder (own `AGENT_BRIDGE_HOME`, `LOCALAPPDATA` and port), the downloaded and verified Windows binaries updated a database seeded through v0.2.3's API: the published 0.3.0 wrote `agent-bridge.db.schema-2.<time>.backup`, served the project, profile with its environment, session, layout and preferences unchanged, and linked the session to the project's home working tree; v0.2.3 then refused the schema 3 database and left it byte-identical; the project's Git folder stayed clean.

## Git audit

| Check | Result |
|---|---|
| Identity | `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>`, the user's own local Git configuration, not changed during this work; no name or address was invented |
| New commits | 46 from `cfe3428` (`main` at the start) to `v0.3.0`, listed below; the commit that adds this report follows the tag on `main` |
| Authors and committers | `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>` for every commit, as author and as committer |
| Trailers | 0 commits with a trailer: no `Co-authored-by`, `Signed-off-by` or other trailer |
| Mentions of an AI tool | 0 lines in the messages of the new commits match `co-authored`, `generated`, `Claude`, `Codex`, `OpenAI`, `ChatGPT`, `Anthropic`, `Copilot`, `Gemini` or `AI` |
| Signatures | none, as for the commits before (`N`); no signature was added or forged |
| History | 0 merge commits; `main` moved from `cfe3428` to `273b5aa` by fast-forward only (yes); no history rewritten, no force push |
| Tag | `refs/tags/v0.3.0` is an annotated tag (`tag`, object `d7b81b7dd05a`) of commit `273b5aacd05e`, which is on `main` (yes), by `OmegaMc1331` |
| Existing tags | 5 tags `v0.1.0` to `v0.2.3` checked against the objects GitHub held before the release: none moved |
| Other branches | `v0.2.2` and `release-v0.2.0` unchanged; the work branch `git-integration` is at the release commit |
| Final state | working tree clean; `git fsck` reports no problem |

<details><summary>The new commits</summary>

| Commit | Subject |
|---|---|
| `4d22440` | Read worktrees, status, refs and history through the Git CLI |
| `0a05ed4` | Track repositories and worktrees independently of project paths |
| `ad3bb49` | Count commits only reachable from a detached HEAD and add a worktree folder preference |
| `3e86ccd` | Create, import, switch and remove worktrees through the daemon |
| `30d94ae` | Load Git state in the web interface and follow daemon events |
| `643be8f` | Add a Git panel for changes, branches, history and working trees |
| `91342b9` | Group sessions by working tree and choose one when starting a session |
| `144e165` | Refresh Git status after a session in the worktree writes and goes quiet |
| `8d2e1c4` | Say in agent-bridge status when Git is too old for working trees |
| `83f9f4d` | Run the worktree scenario end to end and recheck removal blockers on demand |
| `d457c8d` | Keep a flat session list until the working trees are known |
| `14e7e10` | Use a short PowerShell prompt in the worktree scenario |
| `170ae37` | Explain a removal that Git could only finish halfway |
| `1d7722d` | Move to 0.3.0 and update from v0.2.3 in the installer tests |
| `02b585f` | Read Git state while a terminal prints heavily as scenario S-11 |
| `8a43269` | Qualify Git operations on all five targets |
| `043586b` | Document Git integration, working trees and Git operations |
| `3267199` | Capture the Git panel in the documentation screenshots |
| `192eb54` | Check that v0.2.3 refuses an upgraded database without changing it |
| `47e4c2f` | Describe Git integration across the documentation |
| `5c1e0bd` | Run real agents in their own working trees with isolated settings |
| `e744b72` | Add the 0.3.0 changelog |
| `5a1ce2c` | Compare performance with v0.2.3 while an agent uses Git |
| `0bade24` | Qualify a read-only destination and the Git that comes with macOS |
| `fac4a49` | Run Git at a lower priority than terminals |
| `492de73` | Name git checkout where switching branches is described |
| `5d4426f` | Describe the Git qualification results of the five targets |
| `7be8343` | Write the v0.3.0 audit |
| `d377490` | Report the number of running Git processes in the status |
| `1ee7b5c` | Qualify many branches, working trees and sessions in one repository |
| `de73e5c` | Send small terminal frames without waiting for acknowledgements |
| `b5679c0` | Test that working trees declaring submodules are not removed |
| `1ee3ca1` | List the Git configurations that are refused or untested |
| `682f937` | Refuse a destination in a folder that cannot be written to |
| `66a48b9` | Record the findings made while qualifying on the five targets |
| `ae6d45a` | Lower Git's priority after starting it on Linux and macOS |
| `36daaaa` | Count a leftover agent only while its process is still the fixture |
| `105313c` | Look for the database backup by name while the daemon runs |
| `d6e1fae` | Give the current number of Rust tests per crate |
| `9c70ce6` | Test that an operation sent twice with one id runs once |
| `6bce82c` | Give the Git timings on 50,000 files and 1,000 branches |
| `4bed4a0` | Record the Git priority findings and the remaining Windows slowdown |
| `10d7b68` | Show the Git job in the platform coverage |
| `b318fd0` | Compare performance with v0.2.3 with and without Git activity |
| `7751442` | Include macOS Apple silicon in the S-11 slowdown figures |
| `273b5aa` | Give the daemon's memory in Q-07 exactly |

</details>

## Release

| Item | Result |
|---|---|
| Release commit | `273b5aacd05e8e5a8afd51a1afb032d9491b9008` (`273b5aa`, "Give the daemon's memory in Q-07 exactly"); `main` was fast-forwarded from `cfe3428` to it and `origin/main` was exactly this commit when the tag was pushed |
| Tag | `refs/tags/v0.3.0`, annotated: `git/ref/tags/v0.3.0` gives an object of type `tag`, `d7b81b7dd05a`; `git/tags/d7b81b7` points to commit `273b5aacd05e`. Message "Agent Bridge v0.3.0 — Git Integration", tagger `OmegaMc1331`, unsigned like earlier tags |
| CI on the release commit | [47632940892](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47632940892) (dispatched on `git-integration`) and [47635662531](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47635662531) (push to `main`), 20 / 20 jobs each |
| Qualification | Runtime qualification [47623123809](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623123809) on `105313c`, 32 / 32 jobs, and CI [47623121550](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47623121550) on it, 20 / 20. Between `105313c` and `273b5aa`, the only change outside documentation is one daemon test (`g13_an_operation_sent_twice_runs_once`, 54 lines), which passed on Windows, Linux and macOS in both CI runs on the release commit; the rest is documentation and raw measurements, so the qualification results apply to the release |
| Release workflow | [47635676398](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47635676398), 19 / 19 jobs, 09:55 to 10:23 UTC: web interface, five builds, the macOS Intel build run on an Intel processor (not translated), installer suites on the five targets with the release archives, publication, provenance verification, published install on five runners |
| Release | [Agent Bridge v0.3.0 — Git Integration](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.3.0), published 2026-12-06 at 10:23 UTC, Latest, neither draft nor prerelease; notes from the CHANGELOG section, Known limitations included (the Windows slowdown under continuous Git reads among them), then the checksums |
| Assets | five archives and `SHA256SUMS`, downloaded into an empty folder: `sha256sum -c` passes for all five, and all six files match the digests GitHub records. Each archive holds the binary, README, CHANGELOG and LICENSE |
| SHA-256 | `46ac9b3141549bb9898b120eaa08703fb08cb5129136e2efc8b8f8813bf7076a` agent-bridge-v0.3.0-aarch64-apple-darwin.tar.gz<br>`68070bdc153a4d52143730926ed06675fe333d2ca81bc360d7c8b477d93e6448` agent-bridge-v0.3.0-aarch64-unknown-linux-gnu.tar.gz<br>`9e8d01e2e1dd29c645597157f9ada942a29aa6a07a7500f7036ba0f4986e7253` agent-bridge-v0.3.0-x86_64-apple-darwin.tar.gz<br>`3b3f4012fb3ebbedfbea10024a636b471ec2f3555feb0c04c419fcf98f2569eb` agent-bridge-v0.3.0-x86_64-pc-windows-msvc.zip<br>`2870593988f987278a47dd2ee651c5a7e6aecad46fe63406c35cfa72097dfb74` agent-bridge-v0.3.0-x86_64-unknown-linux-gnu.tar.gz |
| Provenance | `gh attestation verify` with `--source-ref refs/tags/v0.3.0` and `--signer-workflow …/release.yml` passes for all six files: commit `273b5aa`, run 47635676398 |
| Binary | `agent-bridge.exe --version` from the downloaded Windows archive prints `agent-bridge 0.3.0`; the macOS Intel binary on an Intel processor and every published install report 0.3.0 |
| Update from v0.2.3 | passes on the five targets with the release archives, and locally with the published Windows binaries (backup written, data served unchanged, sessions linked, v0.2.3 refusing the upgraded database without changing it); see [Installer qualification](#installer-qualification) |
| Public commands | `irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 \| iex` on Windows (PowerShell 5.1 and 7) and `curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh \| sh` on Linux x86_64, Linux ARM64, macOS Apple silicon and macOS Intel install, start and uninstall 0.3.0 |
| Scripts | `install.sh`, `install.ps1`, `uninstall.sh` and `uninstall.ps1` are byte-identical at `v0.2.3`, at `v0.3.0`, and at the raw URLs for `main` and for the tag |
| Earlier releases | v0.1.0 to v0.2.3 are still published with their six assets each, none updated since its publication; the v0.2.3 digests are those read before the tag was pushed; no tag moved |
| This report | committed to `main` after publication, by fast-forward; the tag and the binaries were not changed |

## Known limitations

- A change made outside Agent Bridge by a program that prints nothing in one of its sessions appears within 30 seconds while the page is visible, on focus, or on Refresh (L-01).
- Repository hooks run on `git worktree add` and on branch switches (L-02).
- On Windows, a destination longer than about 260 characters fails in Git unless long paths are enabled in Windows and Git; nothing is left behind (L-03).
- On Windows, a working tree folder held open by another program is left behind after removal and reported (`removal_incomplete`) (L-04).
- On exFAT, FAT32 and some network drives, Git refuses repositories until they are in `safe.directory`, which Agent Bridge never changes (L-05).
- No commit, stage, merge, rebase, fetch, pull, push, stash or branch deletion from Agent Bridge; comparisons use local references only (L-06).
- Real agents were run in working trees on Windows only, at their first-run screen; Gemini CLI was not installed (L-07).
- On Windows, a creation with a new branch that fails because its folder cannot be written to can leave the branch (L-08).
- Bare repositories cannot be projects; Git LFS and other filters, partial clones, SHA-256 repositories, sparse checkouts and `extensions.worktreeConfig` are untested ([Git configurations](docs/git-integration.md#git-configurations)).
- No automated accessibility audit of the new interface.
- The runtime limitations of v0.2.3 remain: ConPTY repaints after a resize during heavy output, ConPTY's throughput under a saturated processor, v0.2.3 F-13 unconfirmed, memory steps during session cycles on Linux, ordering windows H-01 to H-03 (L-09).
- On Windows, Git reads made without pause slow a terminal that prints heavily: 4.9 to 9.6 times as long in S-11 on a four-processor hosted runner, against 1.8 to 3.2 times on the other targets. Every line arrives; with the interface's own reads and an agent using Git, terminal performance matches v0.2.3 (L-10).
- On Linux, the daemon uses 1.6 to 1.9 MiB more memory than v0.2.3 once it has read a repository (more than 10% with one session on ARM64 and x86_64); the amount does not grow with sessions or time.
- Linux ARM64 and macOS Intel run the Git tests, the Git qualification and the runtime scenarios natively, but not the other Rust tests or the browser suites.
- Limitations of earlier versions still apply (README).

## Final verdict

**GO WITH DOCUMENTED LIMITATIONS.**

- All 39 acceptance criteria are PASS, with evidence from runs on the five targets and from the published release; no critical criterion is FAIL, PARTIAL or NOT TESTED.
- G-01 to G-22 pass as automated tests on Windows, Linux and macOS; Q-01 to Q-07 pass on the five targets with 50,000 files, 10,000 commits and 1,000 branches, and with Apple's Git on both Macs; S-01 to S-11 and the v0.2.3 fidelity, activity, reload, resize and installer suites pass on the qualified commit.
- Performance was compared with v0.2.3 on the five targets, with and without an agent using Git. The only stable difference above 10%, memory on Linux under Git load, was investigated: a fixed 1.6 to 1.9 MiB, with no growth.
- Why not a plain GO: under continuous Git reads, a burst of terminal output on the hosted Windows runner takes 4.9 to 9.6 times as long (L-10), not reproduced at that scale locally and with its cause not verified; real agents ran on Windows only, at their first-run screens (L-07); Linux ARM64 and macOS Intel run the Git, runtime, performance and installer qualification but not the full Rust and browser suites; and no automated accessibility audit was run. Each is documented in the README, the CHANGELOG and the audit.

## Next version readiness

**Ready for v0.4.0 — Agent Supervision; no corrective v0.3.1 is required.** No known defect loses data, bypasses a Git protection or blocks a terminal, and the limitations above are documented rather than hidden. Nothing of v0.4.0 was implemented.

Points to carry into v0.4.0, since supervising agents will read Git more often:

1. L-10: measure where the time goes when Git starts on the Windows runner (process creation, console host, scanning), and reduce the number of Git processes per refresh (for example one `git status` per working tree per refresh, shared by every client) before adding readers.
2. L-08: on Windows, refuse a destination that cannot be written to before Git runs, as on Linux and macOS.
3. Real agents beyond their first-run screen and on Linux and macOS (L-07), with Gemini CLI when it can be installed.
4. The full Rust and browser suites on Linux ARM64 and macOS Intel, and an automated accessibility audit of the Git panel.
