# Git integration and worktrees

Agent Bridge gives each agent its own working tree and branch, and shows what every agent changes. It uses the Git already installed on your computer.

**Agent Bridge never commits, merges, rebases, pushes or fetches.** It creates, switches and removes working trees only when you ask, and refuses when files could be lost.

## Requirements

You need Git 2.36 or later. With an older Git, or none, sessions still work, without working trees or the Git panel. **Settings → Git** shows the version found.

## Model

| Term | Meaning |
|---|---|
| Repository | One Git repository. Several projects can point to it. |
| Project | A folder you imported or cloned, in a repository. |
| Working tree (worktree) | A folder where a branch of the repository is checked out. A repository has one main working tree, and can have others that share its history. |
| Session | An agent that runs in the folder of one working tree. |

<a id="sessions-in-working-trees"></a>
## Working trees

With a working tree each, agents can edit, build and commit at the same time without seeing each other's uncommitted work.

| Origin | Meaning | Agent Bridge may |
|---|---|---|
| Imported | The folder existed before: the project's own folder, or one made in a terminal. | Start sessions in it, switch its branch, forget it. **Never delete it.** |
| Managed | Agent Bridge created it. | The same, and remove it when it is clean. |

### Create one

1. In **New session**, choose **Create a new worktree…**, or use **New working tree…** in the project menu.
2. Choose a new branch, an existing local branch, or a commit without a branch (*detached HEAD*).
3. Check the folder and the starting commit that the dialog shows, then confirm.

By default the folder goes next to the repository:

```text
~/code/sendroom                        main working tree
~/code/sendroom.worktrees/feature-api  branch feature/api
```

**Settings → Git → Folder for new working trees** changes this. The dialog refuses system folders, folders that are not empty and folders inside `.git`. A branch can be checked out in only one working tree at a time.

### Import one

A working tree made in a terminal appears in the panel's **Worktrees** tab under *Working trees not tracked*. Choose **Import**.

### Switch its branch

**Switch branch…** checks out another local branch. It is refused while a session runs there, with uncommitted changes, or during a merge or rebase.

### Locate or forget one

If its folder was moved, **Locate…** points to the new place. **Forget…** removes only Agent Bridge's record, and leaves the folder and the branch alone.

### Remove one

**Remove…** deletes the folder of a *managed* working tree with `git worktree remove`, never with `--force`. The branch and its commits are kept.

It is refused when:

- a session runs there, or a merge or rebase is in progress;
- there are changed, staged, untracked, conflicting or **ignored** files, such as build output or `.env`;
- there are commits that no branch or tag contains;
- it has submodules, Git has it locked, or its state cannot be read.

On Windows, a folder that another program holds open cannot be deleted completely. Git deletes the files and stops listing the working tree, and Agent Bridge says so. Close the program, delete the empty folder, then **Forget…** the working tree.

## Sidebar

A project with several working trees shows its sessions grouped under them, with the branch and the number of running sessions. **+** starts a session there. Sessions of a removed working tree stay under *Removed working trees*.

## Git panel

Open it with the branch button of the toolbar or `Ctrl+Alt+G`. It shows the working tree chosen in its picker, and does not follow the focused terminal by itself.

| Tab | Shows |
|---|---|
| **Changes** | Conflicts, staged, unstaged and untracked files, and how far the branch is ahead or behind, from local references |
| **Branches** | Branches, tags and where each is checked out; create, switch and compare |
| **History** | The commits of the working tree, newest first |
| **Worktrees** | Every working tree of the repository |

![The Git panel beside a terminal, on the Changes tab: the diff of one changed file of a working tree, with a line added](images/git-changes.png)

### Diffs

Select a file to see its diff, unified or side by side. Staged and unstaged changes are separate. Binary files show no text. A diff larger than 2 MiB or 20,000 lines is cut, and says so.

### Comparing branches

**Compare**, in the Branches tab, shows commits and files in two ways:

- **From the common ancestor**: what the branch changed since it diverged, as a pull request shows.
- **Direct**: every difference between the two branches.

Uncommitted changes are not included, and a comparison does not say whether a merge would conflict.

## Keeping up with changes

The panel refreshes when Git's own files change, about a second after a session prints something, every 30 seconds while it is visible, when you come back to the window, and on **Refresh**.

Agent Bridge does not watch every file. A change made by a program outside Agent Bridge can take up to 30 seconds to appear.

## Limits

| What | Limit |
|---|---|
| Files in a status | 20,000 |
| One diff | 2 MiB or 20,000 lines |
| Untracked file shown | 2 MiB |
| Commits listed on each side of a comparison | 200 |
| References listed | 10,000 |

Lists that are cut say so. Git runs at a lower priority than your agents, at most 8 processes at a time.

<a id="commands"></a>
## Security

- Creating or switching a working tree runs the repository's `post-checkout` hook, and Git filters such as LFS run as they do in a terminal. **Do not open a repository you do not trust.**
- Git refuses a repository that belongs to another user, and every repository on exFAT, FAT32 and some network drives, until you add it to `safe.directory`. Agent Bridge reports `unsafe_repository` and never changes that setting.

How Git is run is described in [security](security.md#git).

## Git configurations

| Configuration | Status |
|---|---|
| Git LFS, partial clones, SHA-256 repositories, cone-mode sparse checkouts, `extensions.worktreeConfig` | Tested |
| Submodules | Shown as changed or not. A working tree that has some is never removed. |
| Bare repository | Cannot be a project. |
| Other Git filters, non-cone sparse checkouts, WSL repositories opened from Windows | Not tested |

Reads never fetch the missing objects of a partial clone; a diff that needs one fails with Git's message. On Windows, a path longer than about 260 characters fails unless long paths are enabled in Windows and in Git.

The API, the locks and what happens after a crash are in [Git operations](git-operations.md).
