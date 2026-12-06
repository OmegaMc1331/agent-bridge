# Git integration

Agent Bridge v0.3.0 lets several agents work on the same repository at once, each in its own working tree, and shows what they change without leaving the browser. It runs the Git command line that is already installed; it never downloads Git, never fetches from remotes, and never commits, merges, rebases or pushes on its own.

- [Working trees](worktrees.md): creating, importing, switching, locating, forgetting and removing them, and the checks that protect your files.
- [Git operations](git-operations.md): how changes are carried out, locks, recovery after a crash, and the REST and WebSocket API.
- [Migration to v0.3.0](migration-v0.3.0.md): what happens to v0.2.x data.

## Requirements

| Git version | What works |
| --- | --- |
| Not found | Projects and sessions work as in v0.2.3. Importing and cloning need Git. |
| Older than 2.36 | Projects and sessions work as in v0.2.3. The Git panel, working trees and the Git commands are unavailable, and say `Git 2.36.0 or later is needed`. |
| 2.36 or later | Everything described here. |

`agent-bridge status`, `GET /api/v1/status` (`git.version`, `git.worktrees`, `git.minimum_for_worktrees`) and **Settings → Git** show the version found. Git is looked up on `PATH` when the daemon starts.

## Model

| Object | What it is |
| --- | --- |
| **Repository** | One Git repository, identified by its common directory (the `.git` folder shared by all its working trees). Several projects can point to the same repository. |
| **Project** | A folder you imported or cloned. It belongs to the repository that contains it. Its folder is its *home* working tree. |
| **Worktree** | A folder where the repository is checked out: the main working tree, or a linked one made with `git worktree add`. Its *origin* is **imported** (it existed before, or was made outside Agent Bridge) or **managed** (Agent Bridge created it). |
| **Session** | An agent process. It records the working tree it was started in, and its working directory is that folder. |

Agent Bridge stores which working trees it knows about and where each session runs. Branches, commits, files and the list of working trees always come from Git when they are shown.

## Sessions in working trees

**New session** has a **Working tree** field. It lists the project's working trees with their branch; unavailable ones (missing folder, not listed by Git) cannot be chosen. **Create a new worktree…** at the end of the list creates one and then starts the session in it. A session started without choosing runs in the project folder, as before.

The session's working directory is the working tree's folder; for the home working tree it is the project folder, which can be a subfolder of the repository. A running session cannot be moved to another working tree. **Restart in a working tree…** in a stopped session's menu starts it again in another one.

## Sidebar

When a project has more than one working tree, its sessions are grouped under them: the home working tree first, then the main working tree, then the others by creation date. Each row shows the branch (or `detached at 1a2b3c4`), the number of running sessions, a warning when the folder is missing or Git no longer lists it, a **+** to start a session there, and a menu: New session here, Show changes, Show history, Switch branch…, Copy path, Locate…, Forget…, Remove…. Groups collapse and expand; the choice is kept in the browser. Sessions of a removed working tree stay under **Removed working trees** with their history.

A project with a single working tree shows its sessions as a flat list, as in v0.2.3.

## Git panel

The Git panel opens on the right with the branch button of the toolbar or `Ctrl+Alt+G` (`⌘⌥G` on macOS). It can be resized by dragging or with the arrow keys on its edge, and remembers its width, tab and working tree in the browser.

The panel always names what it shows: project, working tree, branch and folder. It shows the working tree you chose in its picker; it does not follow the focused terminal on its own. When the focused session runs in another working tree, a **Show the working tree of …** link switches to it.

| Tab | Shows |
| --- | --- |
| **Changes** | Conflicts, staged, unstaged and untracked files, with `+`/`−` line counts, the upstream branch and how far ahead or behind it is (from local refs, nothing is fetched), and merges, rebases, cherry-picks, reverts or bisects in progress. Selecting a file opens its diff. |
| **Branches** | Local branches, remote-tracking branches and tags, the working tree where each branch is checked out, and a form to compare two references. Branches can be created from here, and a working tree created or switched to a branch. |
| **History** | The commits reachable from the working tree's `HEAD`, newest first, 100 at a time, with branch and tag labels, merge and root markers. Selecting a commit shows its message, parents and files. History is read only. |
| **Worktrees** | All working trees of the repository, Git's own `locked` and `prunable` notes, creations in progress, and working trees Git lists that Agent Bridge does not track yet, with **Import**. |

The arrow keys move between rows, `Home` and `End` go to the first and last, and the tabs follow the ARIA tab pattern.

### Diffs

The diff viewer shows unified or side-by-side diffs (side by side needs a panel at least 640 pixels wide), with old and new line numbers. Unchanged runs longer than 8 lines are folded to 3 lines of context and open on click. Hunks fold too.

- Staged and unstaged changes of the same file are shown separately.
- Renames and copies show both paths and the similarity; mode changes show both modes.
- Deleted files show their old content; untracked files show their content as added lines, up to 2 MiB, and symbolic links show only that they are links, without reading their target.
- Binary files say so and show no text.
- Conflicted files show Git's combined diff.
- A diff larger than 2 MiB or 20,000 lines is cut and says it is incomplete; the viewer draws 2,000 lines at a time.

File content is text. It is never interpreted as HTML, and control characters in file names are shown as `\n`, `\t` or `\xNN`.

### Comparing branches

**Compare** in the Branches tab has two modes:

- **From the common ancestor** (three dots, `git diff base...head`): what the compared branch changed since it diverged from the base. This is what a pull request shows.
- **Direct** (two dots, `git diff base..head`): the difference between the two trees, including what changed on the base since.

The result lists the commits only on each side (up to 200), how many commits each side is ahead (from local refs), the common ancestor, and the files that differ, each with its diff. Uncommitted changes are not included. A comparison is not a merge preview: it does not say whether a merge would conflict.

## Commands

The command palette (`Ctrl+Shift+P`) has a **Git** category: Show or hide the Git panel, Show changes, Show history, Compare branches, Switch worktree view, Refresh Git status, Create worktree, Import worktree, New session in worktree, Create branch, Switch branch, Remove managed worktree and Forget imported worktree. They act on the working tree shown in the Git panel when it is open, otherwise on the focused session's working tree, otherwise on the selected project. A command that cannot run is shown disabled with the reason. Remove and forget open the same confirmation as the menus.

## Keeping up with changes

Agents run Git commands of their own, and other programs change files. Agent Bridge treats every signal below as a reason to read again from Git, never as the state itself:

- **Git metadata.** Every 2 seconds the daemon looks at the size and modification time of a few files of each watched working tree (`HEAD`, `index`, `logs/HEAD`, and the files that mark a merge, rebase, cherry-pick, revert or bisect) and of its repository (`packed-refs`, `FETCH_HEAD`, `refs/heads`, `refs/tags`, `worktrees`). A change announces `git_status_changed`, `repository_updated` or `worktree_updated`. This catches commits, checkouts, staging, branch and tag changes, fetches done by an agent, and working trees added or removed outside Agent Bridge.
- **Session activity.** When a session running in a watched working tree prints something and then stays quiet for a second, its status is announced as changed; during continuous output, at most every 10 seconds. This catches files an agent edits.
- **Periodic refresh.** The Changes tab reads the status of the working tree it shows every 30 seconds while the page is visible, and backs off up to 5 minutes after errors.
- **Back to the window.** Coming back to the browser tab reads what is shown again (at most every 5 seconds).
- **On demand.** The refresh buttons of each tab, and **Refresh Git status** in the palette.

A working tree is watched for 60 seconds after its status was last asked for, and as long as a session runs in it; nothing is read for working trees nobody looks at. Events are coalesced for 150 ms. A status shown again after 10 seconds is read again. Out-of-date information is labelled (**Changed on disk, refreshing…**, **Out of date**, the time it was read) and kept on screen with the error when a read fails.

Agent Bridge does not watch every file of a working tree. A file changed by a program that is not an Agent Bridge session, without touching Git's metadata, shows up at the next periodic refresh, when you come back to the window, or with **Refresh**.

## Limits

| What | Limit |
| --- | --- |
| Files listed in a status | 20,000 (the list says it is cut) |
| Patch of one diff | 2 MiB or 20,000 lines |
| Untracked file shown | 2 MiB |
| Commits per history page | 200 through the API, 100 in the interface |
| References listed | 10,000 |
| Commits listed per side of a comparison | 200 |
| Git processes at once | 8 |
| Priority of Git processes | below normal on Windows, niceness of at least 10 on Linux and macOS |
| Time allowed | 15–60 s for reads, 10 minutes for `git worktree add` and `remove` |

A slow or very large repository delays only its own panel: Git runs outside the daemon's terminal threads, with these limits and at a lower priority than the daemon and your agents, so when the processor is busy, terminals go first and Git reads wait (see [testing](testing.md#git-integration)).

## Security

See [security](security.md#git) for how Git is run: arguments only, no shell, `--literal-pathspecs`, no pager, prompts and `core.fsmonitor` turned off, the `ext` and `fd` protocols refused, environment variables that would redirect Git removed, and paths checked before anything is created or deleted.

Two Git behaviours to know:

- `git worktree add` and `git checkout` run the repository's `post-checkout` hook, as they do in a terminal. Agent Bridge does not change `core.hooksPath`.
- Git refuses repositories owned by another user unless they are listed in `safe.directory`; on exFAT, FAT32 and many network drives, files have no owner and every repository is refused. Agent Bridge reports `unsafe_repository` and never changes `safe.directory` for you.

## Git configurations

| Configuration | What happens |
| --- | --- |
| Git older than 2.36, or no Git | See [Requirements](#requirements). |
| A repository Git considers unsafe (owned by another user, or on a file system without owners) | Refused by Git; shown as `unsafe_repository` until you add it to `safe.directory` yourself. |
| A bare repository | It cannot be a project, since it has no working tree; the project is kept as a plain folder. Its linked working trees can be imported, and the bare entry of `git worktree list` is not shown. Reading such a list is tested; a bare repository end to end is not. |
| Repository hooks | `post-checkout` runs when a working tree is created and when its branch is switched. |
| `core.fsmonitor`, external diff programs, `textconv` | Never run by Agent Bridge, which shows the content Git stores. |
| Filters from your Git configuration, such as Git LFS | Run by Git, as in a terminal, when it checks out or compares files. A Git LFS repository is qualified (Q-08) where `git-lfs` is installed; other filters are not tested. |
| A partial clone | Reads never fetch missing objects (`GIT_NO_LAZY_FETCH=1`), so a diff or commit that needs one fails with Git's message instead. Qualified with a blobless clone (Q-08): status, history, diffs of downloaded files and working trees work, and reading an old commit downloads nothing. |
| Submodules | Listed in the status as changed or not; a working tree that declares submodules is never removed by Agent Bridge. Their own working trees are not shown. |
| Long paths on Windows, letter case, Unicode, links | Measured on each platform: see [platform-support.md](platform-support.md#git). Agent Bridge does not turn on `core.longpaths`. |
| SHA-256 repositories, sparse checkouts (cone mode), `extensions.worktreeConfig` | Qualified since v0.4.0 (Q-08): import, status, history, branches, diffs, and creating and removing a working tree. |
| Not tested | Sparse checkouts in non-cone mode, repositories in WSL opened from Windows (`\\wsl$`), and Git builds other than Git for Windows on Windows. |
