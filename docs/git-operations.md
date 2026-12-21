# Git operations

How Agent Bridge changes repositories, keeps two changes from colliding, recovers after a crash, and the API it offers. This page is for developers; for what the interface does, see [Git integration and worktrees](git-integration.md).

## What Agent Bridge changes

Only these commands change anything, each started by an explicit action:

| Action | Git command |
| --- | --- |
| Create a working tree | `git worktree add [-b <branch>] [--detach] <folder> <commit>` |
| Remove a managed working tree | `git worktree remove <folder>` (never `--force`) |
| Switch a working tree's branch | `git checkout --no-overwrite-ignore <branch> --` |
| Create a branch | `git branch <name> <commit>` |
| Clone a repository | `git clone` |

Everything else reads: `status`, `diff`, `log`, `show`, `for-each-ref`, `rev-parse`, `rev-list`, `merge-base`, `worktree list`. Reads run with `--no-optional-locks`, so they do not rewrite the index of a repository an agent is using. Agent Bridge never commits, merges, rebases, resets, cleans, stashes, fetches, pulls, pushes, prunes, repairs or deletes branches.

## How Git is run

Agent Bridge runs the `git` found on `PATH`. Every command runs:

- with an argument list, never through a shell, with standard input closed and no console window on Windows;
- with `GIT_TERMINAL_PROMPT=0`, so Git never asks for credentials, `GIT_PAGER=cat` and `LC_ALL=C`;
- without the variables that would point Git at another repository, index, object store or configuration (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_CONFIG*`, `GIT_EXTERNAL_DIFF`, `GIT_TRACE*` and similar), even if the daemon was started with them;
- with `-c core.fsmonitor=false`, `-c protocol.ext.allow=never`, `-c protocol.fd.allow=never` and `--literal-pathspecs`;
- for reads, with `GIT_NO_LAZY_FETCH=1`, so that a partial clone never fetches; for diffs, with `--no-ext-diff --no-textconv`;
- with a limit on its output and on its time: 15 to 60 seconds for reads, 30 seconds to create a branch, 10 minutes to create, switch or remove a working tree, 30 minutes for a clone.

At most eight Git processes run at once, at a lower priority than terminals.

What a client sends is checked first:

- **Files.** Working trees are named by id, never by path. A file path must be relative and stay inside the working tree. An untracked file is read only if it is a regular file; a link is shown, not followed.
- **Folders.** The folder of a new working tree must be an absolute path without `.` or `..`, and be missing or empty. It cannot be inside a `.git` folder, another working tree of the repository, Agent Bridge's own folders or a system folder.
- **Names.** A branch or revision that starts with `-` or holds control characters is refused. New branch names go through `git check-ref-format`, and revisions through `rev-parse --verify`.
- **Clone addresses** must use `https`, `http`, `ssh`, `git` or `file`, or the `user@host:path` form.

## Operations

Creating, removing and switching are **operations**: the request returns `202 Accepted` with a `GitOperation`, and the work continues in the daemon.

```json
{
  "id": "6f3c…",
  "kind": "create_worktree",
  "project_id": "…",
  "repository_id": "…",
  "worktree_id": null,
  "request": { "mode": "new_branch", "branch": "feature/api", "path": "…" },
  "state": "running",
  "error_code": null,
  "error": null,
  "created_at": 1796515908239,
  "finished_at": null
}
```

`state` is `running`, then `succeeded` or `failed` (with `error_code` and `error`). `GET /api/v1/git/operations/{id}` returns its current state, and the event stream announces `git_operation_started`, `git_operation_finished` or `git_operation_failed`. Operations are stored in the database.

**Retrying safely.** A client may send its own `operation_id` (a UUID). Sending the same request again with the same id, for example after a lost connection, returns the operation already recorded instead of starting a second one. The web interface does this once when a request did not reach the daemon.

## Locks

Two changes to one repository never run at once:

- a **repository lock** for creating, removing and switching (waits up to 30 seconds, then `409 repository_busy`);
- a **working tree lock** for switching and for starting a session in a given working tree (waits up to 5 seconds, then `409 worktree_busy`).

Every check is made again once the locks are held: a removal checks the working tree's state, a creation checks that the branch and folder are still free, and starting a session checks that the working tree is still there. Git's own locks (`index.lock` and similar) are reported as `git_lock` and never removed.

The locks are inside the daemon. A Git command run at the same moment in a terminal, by an agent or by you, is not blocked by them; Git's own locking then decides, and Agent Bridge reports what Git said.

## After a crash

When the daemon starts, operations still marked `running` are marked `interrupted`, then examined again once Git is found:

- An interrupted **creation** whose folder exists and is listed by Git is tracked as a managed working tree; the operation becomes `recovered`.
- An interrupted **removal** whose folder is gone and no longer listed by Git is finished: the record is removed and `worktree_removed` announced.
- Anything else is left as it is, recorded as interrupted, and logged.

Recovery never deletes a folder, never runs `git worktree prune` or `repair`, and never forces anything. Projects are linked to their repository and working trees in the same pass.

## API

All routes are under `/api/v1` and need the same authentication as the rest of the API. Errors are `{ "error": { "code": "…", "message": "…" } }`.

### Working trees

| Method and path | Purpose |
| --- | --- |
| `GET /projects/{id}/worktrees` | The repository, the tracked working trees with their state, branch, `HEAD` and session counts, the working trees Git lists that are not tracked (`discovered`), and how many could not be read. |
| `POST /projects/{id}/worktrees/plan` | `{ mode, branch?, start?, path? }` → where a working tree would go and the commit it would start from. Changes nothing. |
| `POST /projects/{id}/worktrees` | `{ operation_id?, mode, branch?, start?, path? }` → operation. `mode` is `new_branch`, `existing_branch` or `detached`. |
| `POST /projects/{id}/worktrees/import` | `{ path }` → the imported working tree. |
| `GET /worktrees/{id}` | One working tree. |
| `GET /worktrees/{id}/removal` | Whether it can be removed or forgotten, and every blocker. |
| `POST /worktrees/{id}/remove` | `{ operation_id?, path, head }` (from the removal check) → operation. |
| `POST /worktrees/{id}/forget` | Stops tracking it; the folder is left alone. |
| `POST /worktrees/{id}/switch-branch` | `{ operation_id?, branch }` → operation. |
| `POST /worktrees/{id}/relocate` | `{ path }` → points a missing working tree to its new folder. |

#### Why a removal is refused

`GET /worktrees/{id}/removal` returns every blocker with one of these codes:

| Blocker | Why |
| --- | --- |
| `not_managed` | Agent Bridge did not create it. It can only be forgotten. |
| `main_worktree`, `project_folder` | It is the repository's main working tree or the project's own folder. |
| `active_sessions` | A session runs in it. |
| `staged_changes`, `unstaged_changes`, `untracked_files`, `ignored_files`, `conflicts` | It has files that would be lost, ignored ones such as `.env` included. |
| `unreachable_commits` | Its `HEAD` has commits that no branch or tag contains. |
| `submodules` | It declares or holds submodules. |
| `operation_in_progress` | A merge, rebase, cherry-pick, revert or bisect is in progress. |
| `missing`, `unlisted`, `status_unavailable`, `locked` | Its state cannot be checked, or Git has it locked. |

The request to remove carries the `path` and `HEAD` that were checked. The daemon checks everything again under the repository lock right before it runs Git, and answers `operation_conflict` if either changed.

### Reading Git

| Method and path | Purpose |
| --- | --- |
| `GET /worktrees/{id}/status?refresh=` | Branch, upstream, ahead and behind (local refs), entries with their index and working tree state and line counts, operations in progress, `truncated`, `checked_at`. A status read less than a second ago is reused unless `refresh=true`. |
| `GET /worktrees/{id}/diff?path=&original=&staged=&untracked=` | The patch of one file (staged or unstaged), or the content of an untracked file. |
| `GET /worktrees/{id}/history?start=&skip=&limit=` | Commits from `HEAD` or `start`, `limit` up to 200 (default 50), with labels and `more`. The response's `start` is the commit the page began at: pass it back with `skip` to page without drifting when `HEAD` moves. |
| `GET /repositories/{id}/branches` | Local and remote-tracking branches and tags, with the working tree each branch is checked out in. |
| `POST /repositories/{id}/branches` | `{ name, start }` → `201 { name, oid }`. |
| `GET /repositories/{id}/commits/{revision}?path=&patch=` | A commit, its files, and optionally its patch or one file's patch. Merges are compared with their first parent; a root commit with the empty tree. |
| `GET /repositories/{id}/compare?base=&head=&mode=&path=&patch=` | `mode` is `merge_base` (three dots, default) or `direct` (two dots). Commits on each side, ahead and behind, merge base, files, and optionally the patch. |
| `GET /git/operations/{id}` | One operation. |

`GET /status` includes `git: { available, version, worktrees, minimum_for_worktrees, processes }`, where `processes` is the number of Git processes the daemon is running at that moment (at most 8). With Git older than 2.36, the routes above answer `503 unsupported_git_version`.

### Sessions

`POST /sessions` accepts `worktree_id`; the session starts in that working tree's folder. `POST /sessions/{id}/restart?worktree_id=` restarts a stopped session in another working tree. Session views include `repository_id` and `worktree_id`.

### Events

The event stream (`/ws/v1/events`) adds:

| Event | Fields | Sent when |
| --- | --- | --- |
| `repository_updated` | `repository_id` | Branches, tags, `packed-refs`, `FETCH_HEAD` or the list of working trees changed. |
| `worktree_created`, `worktree_updated`, `worktree_removed` | `worktree_id`, `project_id`, `repository_id` | A working tree was tracked, changed state (missing, moved, relocated, imported) or removed. |
| `git_status_changed` | `worktree_id`, `project_id` | A watched working tree's Git metadata changed, or a session in it printed and went quiet. |
| `git_operation_started`, `git_operation_finished`, `git_operation_failed` | `operation_id`, `kind`, `project_id`, `repository_id`, `worktree_id` | An operation started or ended. |

Events are signals to read again, not the state itself: a client reads the status, list or operation it shows. After a reconnection, the web interface reads everything it shows again.

### Error codes

| Code | Meaning |
| --- | --- |
| `unsupported_git_version`, `git_not_installed` | Git is missing or older than 2.36. |
| `unsafe_repository` | Git refuses the repository (`safe.directory`). |
| `not_a_repository`, `missing_directory`, `repository_unavailable` | The project folder is not a Git working tree, is gone, or its repository cannot be read. |
| `repository_busy`, `worktree_busy` | Another operation holds the lock. |
| `operation_conflict` | The working tree changed since it was checked, or an operation id was reused for another request. |
| `branch_exists`, `branch_in_use`, `invalid_branch` | Branch name problems. |
| `unknown_reference`, `invalid_reference` | The start point or revision cannot be resolved. |
| `unsafe_destination`, `not_a_worktree`, `not_the_same_worktree`, `worktree_tracked`, `invalid_path` | Folder or file path problems. |
| `worktree_not_in_project` | A session was asked to start in a working tree of another project. |
| `active_sessions`, `dirty_worktree`, `operation_in_progress`, `not_managed`, `removal_refused`, `forget_refused` | A removal, switch or forget was refused; the message says why. |
| `removal_incomplete` | Git deleted the files and stopped listing the working tree, but another program kept its folder open (seen on Windows). The record stays, shown as not listed, so you can delete the folder and forget it. |
| `worktree_unavailable`, `worktree_available` | The folder is missing, or still in place when relocating. |
| `git_lock`, `git_timeout`, `git_busy`, `output_too_large`, `git_failed` | Git itself could not complete. |
