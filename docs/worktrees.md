# Working trees

A Git working tree is a folder where a repository is checked out. A repository has one main working tree and can have linked ones (`git worktree add`), each on its own branch, sharing the same history. Giving each agent its own working tree lets them change files, build and commit at the same time without seeing each other's uncommitted work.

Agent Bridge needs Git 2.36 or later for everything on this page. See [Git integration](git-integration.md) for the panel and the model, and [Git operations](git-operations.md) for the API.

## Origins

| Origin | Meaning | Agent Bridge may |
| --- | --- | --- |
| **Imported** | The folder existed before Agent Bridge tracked it: the project's own folder, the main working tree, or a working tree created in a terminal and imported. | Show it, start sessions in it, switch its branch, forget it. Never delete it. |
| **Managed** | Agent Bridge created it with **New working tree**. | Everything above, and remove it with `git worktree remove` when it is clean. |

## Creating a working tree

**New working tree…** (project menu, Worktrees tab, palette, or **Create a new worktree…** in **New session**) has three ways to check out:

- **New branch**: creates a branch from a start point (a local branch, tag, remote-tracking branch or commit; the current branch by default) and checks it out. `git worktree add -b <branch> <folder> <start>`.
- **Existing branch**: checks out a local branch that no other working tree has checked out. Git refuses to check out one branch in two working trees, and so does Agent Bridge (`branch_in_use`).
- **Detached HEAD**: checks out a commit without a branch.

As you type, the dialog asks the daemon where the working tree would go and which commit the start point is (`POST /projects/{id}/worktrees/plan`), and shows mistakes on the field they concern: an invalid or existing branch name, an unknown start point, an unusable folder. Nothing is created until **Create working tree**. The working tree is created at the commit shown in the dialog, even if the branch moved in between.

### Where it goes

By default next to the main working tree, in a folder named after the repository:

```
~/code/sendroom                       main working tree
~/code/sendroom.worktrees/feature-api  New branch feature/api
~/code/sendroom.worktrees/feature-ui   New branch feature/ui
```

The folder name comes from the branch (`feature/api` → `feature-api`), or the first 10 characters of the commit for a detached HEAD; `-2`, `-3`… is added if the folder exists. **Settings → Git → Folder for new working trees** puts them under `<folder>/<repository>/` instead. **Choose another folder** in the dialog accepts any absolute path.

A destination is refused when it:

- is not absolute, contains `.` or `..`, or characters a path cannot hold;
- exists and is not an empty folder, or is a file;
- is inside a `.git` folder, is already a working tree of the repository, or is inside Agent Bridge's data or install folder;
- is in a folder you cannot create folders in (Linux and macOS; on Windows, where permissions are ACLs, Git reports it when it tries);
- is a system folder (`/`, `/etc`, `/usr`, `C:\Windows`, `C:\Program Files`, your home folder itself, …).

Creating a working tree runs the repository's `post-checkout` hook, as `git worktree add` does in a terminal.

## Importing a working tree

A working tree created in a terminal shows up in the Worktrees tab under **Working trees not tracked** (Git lists it, Agent Bridge does not track it yet). **Import** tracks it as imported. **Import worktree** in the palette accepts a folder path; it must be a working tree of the same repository (`not_the_same_worktree` otherwise).

## Starting sessions

See [Sessions in working trees](git-integration.md#sessions-in-working-trees). The session's process starts with the working tree's folder as its working directory, so the agent sees that checkout, its branch and its files. Several sessions can share a working tree.

## Switching the branch

**Switch branch…** checks out another local branch in a working tree (`git checkout`, refusing to overwrite ignored files). It is refused while a session runs in that working tree (`active_sessions`), while it has uncommitted changes (`dirty_worktree`), and during a merge, rebase or similar operation (`operation_in_progress`). Only branches no other working tree has checked out are offered. A session's working directory does not change when the branch does.

## When a folder goes missing

If a working tree's folder is deleted or moved outside Agent Bridge, it is marked **missing** (the folder is gone) or **not listed** (Git no longer lists it, for example after `git worktree prune`). Its sessions keep their history; new sessions cannot start there.

- **Locate…** points it to its new folder (`POST /worktrees/{id}/relocate`). The folder must be the same working tree of the same repository. Running `git worktree repair` there first may be needed after a move.
- **Forget…** stops tracking it.

Agent Bridge never deletes, prunes or repairs anything on its own to make its records match.

## Forgetting a working tree

**Forget…** removes Agent Bridge's record of a working tree and leaves its folder and branch alone. It is offered for imported working trees, and for managed ones whose folder is missing or that Git no longer lists. It is refused for the project's own folder and while a session runs there. Sessions that ran there stay in the sidebar under **Removed working trees**.

## Removing a managed working tree

**Remove…** deletes the folder of a working tree Agent Bridge created, with `git worktree remove` (never `--force`). Before anything is deleted, the dialog shows what Git reports and refuses when the working tree:

| Blocker | Why |
| --- | --- |
| `not_managed` | Agent Bridge did not create it. Forget it instead. |
| `main_worktree`, `project_folder` | It is the repository's main working tree or the project's own folder. |
| `active_sessions` | A session runs in it. Stop it first. |
| `staged_changes`, `unstaged_changes`, `untracked_files`, `ignored_files`, `conflicts` | It has files that would be lost, including ignored ones such as build output or `.env`. |
| `unreachable_commits` | Its `HEAD` has commits no branch or tag contains (a detached HEAD after committing). |
| `submodules` | It declares submodules (a `.gitmodules` file), or Git reports a submodule in it. |
| `operation_in_progress` | A merge, rebase, cherry-pick, revert or bisect is in progress. |
| `missing`, `unlisted`, `status_unavailable`, `locked` | Its state cannot be checked, or Git has it locked. |

When nothing blocks, you confirm by ticking **Delete this folder**. The request carries the path and `HEAD` you saw; if either changed since, the removal is refused (`operation_conflict`) and the dialog checks again. The daemon checks everything again under the repository lock right before running Git. **Check again** re-reads the blockers after you fixed them.

The branch is kept, with all its commits, and so are the sessions that ran there and their history. To delete the branch, use Git.

**A folder held open (Windows).** Windows does not delete a folder that a program is using as its current folder, such as a terminal or an editor opened in the working tree outside Agent Bridge. Git then deletes the files and stops listing the working tree, but cannot delete the folder itself, and reports an error. Agent Bridge does not retry or force anything: the operation fails with `removal_incomplete` and a message saying what happened, and the working tree stays in the list as **not listed**. Since removal only runs on a clean working tree, nothing that was not in a commit is lost. Close the program, delete what is left of the folder, and **Forget…** the working tree.
