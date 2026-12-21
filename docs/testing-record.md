# Testing record

> **Historical record.** This is the testing page as it was in v1.0.1, kept whole: every suite and scenario in detail, with the results of the runs used for each release. To run the tests, read [testing](testing.md).

Every test in this repository runs real code against real processes: real pseudo-terminals, a real daemon on a real port, real SQLite files, real `git`, real browsers. Nothing is mocked except the browser APIs that the web unit tests replace with jsdom, and, in the installer tests, GitHub (a local server stands in for it) and the binary in the failure cases (a small program that only answers `--version` and `status`); the installer tests also run the real binaries.

| Suite | What | Where it runs |
|---|---|---|
| Rust | 363 tests on Windows, 355 on Linux, 353 on macOS in CI run 48955151817 (some are specific to one platform) | `cargo test --workspace`, CI on Windows, Linux and macOS |
| Web unit | 199 Vitest tests | `npm test` in `web/` |
| End-to-end | 56 Playwright tests in Chromium and 54 in Firefox, including the 25 steps of the v0.2.0 acceptance scenario, the 23 steps of the v0.3.0 working tree scenario, the 26 steps of the v0.4.0 supervision scenario, the new views of v0.5.0 with the mouse and with the keyboard alone, terminal recovery (HARD-01 to HARD-07), and the reconstruction of terminals against a live one; desktop notification permissions are tested in Chromium only (2 tests skipped in Firefox) | `npm run test:e2e` in `web/` |
| Terminal fidelity | 7 recordings of real terminal programs and 2 written by scripts | `npm run test:fidelity` in `web/` |
| Interface check | a real shell, Vim and optionally a built-in agent started and used from the interface, including Ctrl+C | `node scripts/interface-check.mjs`, CI on Windows, Linux and macOS |
| Clone check | a public GitHub repository cloned through the API and used by a session | `node scripts/clone-check.mjs`, CI on Windows, Linux and macOS |
| Installers | 125 Node tests run against `install.sh` in each shell the system has, 39 of them again under Rosetta on Apple silicon, and 111 against `install.ps1` with Windows PowerShell 5.1 and PowerShell 7: installation, update, reinstallation, downgrade, uninstallation, concurrency, recovery, pre-releases and the update from v0.5.0 and v0.5.1 with user data | `bash tests/installers/run.sh` (or `node --test tests/installers/*.test.mjs`), CI on the five targets, and the release workflow before publishing; `tests/installers/public.sh` and `public.ps1` after publishing |
| Release build | The release build updating a database written by v0.4.0, then an integration token reading what it may and refused what it may not, its stream ended by revoking it, the command line's JSON and exit codes, a profile exported and imported, and the example adapter reporting through the adapter protocol | `node scripts/published-check.mjs <binary> <version>` and `node examples/custom-adapter/check.mjs <binary>`, CI on the five targets with the release build, and the release workflow on each published archive |
| Real agents | Codex, Claude Code, OpenCode, Gemini CLI, Antigravity CLI, in working trees and under supervision | `node scripts/real-agents.mjs`, on demand |
| An agent through the interface | One built-in agent in a real browser: the agent picker, keys, resizing, the browser closed and opened again, supervision, a second session in a working tree; nothing that confirms a question is typed | `node scripts/agent-browser-check.mjs --work <empty folder>`, on demand |
| Dependency audit | `cargo audit` on the Rust crates, `npm audit` on the web interface and the TypeScript SDK | CI |
| Prolonged runtime | S-14: ten sessions, integration clients, subscriptions, Git, tokens, session cycles and two daemon restarts at once for two hours. S-15: the same with eighteen sessions in three projects, terminal viewers that reconnect, read slowly or freeze, and four restarts, for four hours | `node scripts/endurance.mjs`, and the Runtime qualification workflow on five targets ([details](runtime-qualification.md#s-15-extended-endurance)) |
| Token recovery | RC-35: the daemon killed at each step of token management, and a creation cut in flight, are recovered from after the restart | `node --test scripts/token-ledger.test.mjs`, before S-15 in the Runtime qualification workflow |
| Terminal liveness in browsers | a page whose script is stuck, kept busy, slowed down by DevTools, suspended, hidden behind another tab, or answering again after losing control, against the daemon's real thresholds | `AGENT_BRIDGE_E2E_LIVENESS=1 npx playwright test e2e/liveness.spec.ts` in `web/` (several minutes), and the Runtime qualification workflow in 13 browser configurations |
| SDK and command line compatibility | the published SDKs of v0.5.0 and v0.5.1 and the current ones against the current daemon and v0.5.1; the command line against the surface of the published v0.5.1; databases written by v0.5.0 and v0.5.1 | `node scripts/sdk-matrix.mjs`, the Runtime qualification workflow on Windows, Linux x64 and macOS; `crates/bridge-cli/tests/cli/contracts.rs` and `crates/bridge-storage/tests/storage.rs` in CI |
| Security probe | the security headers, Host and Origin checks, tokens on every route and socket, and that nothing answers on the computer's network address, against a release build | `node scripts/security-probe.mjs <binary>`, on demand |
| Timing probe | how long the integration API takes to answer a token limited to one project, with and without activity elsewhere | `node scripts/timing-probe.mjs <binary> <fixture agent>`, on demand |
| First-use and failure journeys | eleven journeys from a clean data folder, recording the messages and exit codes a person sees | `node scripts/ux-journeys.mjs <binary> <fixture agent>`, on demand |
| Runtime qualification | terminal scenarios S-01 to S-13 from 1,000 to 1,000,000 lines (S-11 reads Git, S-12 reads supervision and S-13 runs integrations during heavy output), session cycles, repeated activity, reload and resize tests | `node scripts/runtime-qualification.mjs` and the Runtime qualification workflow, on demand ([details](runtime-qualification.md)) |
| Git qualification | paths with spaces, accents, CJK and decomposed Unicode, long paths, letter case, links and junctions, read-only folders, 1,000 branches with 20 working trees and 10 sessions, timings on a 50,000-file, 10,300-commit repository, and SHA-256, sparse, per-worktree configuration, partial clone and Git LFS repositories | `node scripts/git-qualification.mjs` and the Git job of the Runtime qualification workflow on the five targets ([details](#git-integration)) |
| Performance | latency, throughput, memory, CPU, reconnection, snapshots, slow clients, clean-up | `node scripts/measure.mjs`, on demand, and against the previous release in the Runtime qualification workflow |
| Integration performance | integration API latency and throughput, subscriptions, revocation, adapter events, hook command | `node scripts/integration-measure.mjs`, on demand, and against the previous release in the Runtime qualification workflow |
| Workspace performance | tab switches, layout changes, group cycles, reload, frontend memory, scrollback cost | `node scripts/workspace-measure.mjs`, on demand |

## Running everything

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

cd web
npm ci
npm run lint
npm run typecheck
npm run format:check
npm test
npm run build

cargo build -p agent-bridge -p bridge-fixture
npx playwright install chromium firefox
npm run test:e2e
npm run test:fidelity
```

The end-to-end tests use the newest build they find, `target/release` before `target/debug` (or `CARGO_TARGET_DIR`), or the binaries named by `AGENT_BRIDGE_BIN` and `BRIDGE_FIXTURE_BIN`. Set `PLAYWRIGHT_CHANNEL=msedge` (or `chrome`) to run the Chromium project in an installed browser.

On a machine with little memory, add `-j 2` to Cargo commands.

## Rust tests

The `bridge-fixture` crate builds a small terminal program that the tests start in real pseudo-terminals. It can echo, print colours and Unicode, switch to the alternate screen, report its size, flood output, spawn process trees, ignore hang-ups, and exit with a given code.

| Crate | Covers |
|---|---|
| `bridge-pty` | Line and raw input, Ctrl+C, colours, Unicode split across reads, cursor movement, alternate screen, resize, large output without stalls, independence of sessions, exit codes, environment overrides and removals, missing working directories, killing whole process trees, programs that ignore hang-ups, hang-ups right after spawning, `.cmd` launchers receiving arguments exactly (Windows), command resolution, Windows command-line quoting and refused batch arguments. |
| `bridge-core` | Validation, presets, layout trees and their limits, the terminal state engine (output ring, offsets, eviction, snapshots of screens, modes, scrollback, character sets, rows restored without the blank cells at their end, 24-bit colours and intensities written as xterm.js reads them, unfinished synchronized updates), scrollback kept as encoded history up to the configured length and size, rows added below the screen when a terminal grows, export as plain text or text with colours, unread output, the session runtime (controller rules, answers to terminal queries while no browser is attached, exit reporting, stopping programs that ignore hang-ups, resize, single launch). |
| `bridge-storage` | Migrations and refusing newer schemas, the schema 5 upgrade of a database written by v0.4.0 (EXT-32), events and the notifications they cause saved together or not at all (F-04), the schema 4 upgrade of a database written by v0.3.0 (SUP-24), supervision retention (SUP-17), transactions that read before writing while events are written, the v0.1.0 upgrade (backup, converted workspace and preferences, roll-back on failure, a real v0.1.0 database), the schema 3 upgrade of a v0.2.3 database (backup, every row kept, roll-back on failure), repositories, working trees and Git operations, uniqueness, seeding built-in profiles once, launch snapshots, marking sessions `interrupted` after a restart, workspace revisions, preferences, saved layouts, custom order, browser session expiry. |
| `bridge-git` | Branch, head and remote, detached heads, unborn branches, worktrees, rejecting non-repositories, cloning local repositories without overwriting destinations, URL validation and credential redaction, and everything listed under [Git integration](#git-integration). |
| `bridge-daemon` | The integration API, its tokens, scopes, resources, limits, event stream and adapter credentials, built-in adapters and portable profiles (the EXT scenarios listed under [Integrations](#integrations)), the API checked against `api/openapi.yaml`, the overflow of essential events and the bounds on pending Git reads (F-01, F-02), supervision (SUP-01 to SUP-28 where a daemon test covers them, below), shared Git reads and their admission classes, the HTTP API, WebSockets, the Git routes and working tree operations (G-01 to G-22, below), connections without delayed sending, authentication and the security checks below, workspace saves with revisions, preferences, saved layouts, custom order and favorites kept across a restart, export, unread output, environment values kept out of responses, terminal streaming with reconnection and control hand-over, restarts, exits, project protection, clean shutdown, requests whose body arrives after the headers being read completely before the answer (otherwise Windows resets the connection), and ten simultaneous sessions of one profile in two projects, each receiving three rounds of input at once and echoing only its own. |
| `bridge-cli` | The integration commands with `--json` and their exit codes (projects, worktrees, sessions, events, notifications, tokens, integrations, profiles), the hook command never failing or holding up its agent (EXT-25) and keeping only the kind of a hook, starting, status, opening, stopping with confirmation, the daemon surviving the terminal it was started from (the command line runs in a real pseudo-terminal that is then hung up and has its process tree killed), refusing to move a running daemon to another port, reporting a port held by another program, a killed daemon taking its agents down and leaving `interrupted` sessions, logs and stored files free of terminal traffic and secrets. |
| `bridge-sdk` | The Rust SDK against a real daemon: versions and capabilities, typed reads of every resource, pages of events, a stream followed and resumed after its last event, typed errors for a missing scope, a resource out of reach and a forged token, and an adapter reporting through it (accepted, duplicate, a free-text detail refused); only loopback addresses, a token that never shows in debug output, errors by status, stream messages, and its documentation example. The TypeScript SDK has its own tests (`npm test` in `sdk/typescript`), and both are used from projects of their own by `examples/sdk-consumers/check.mjs` |

### Security checks

These tests start a real daemon and talk to it over TCP:

- requests with a foreign `Host` (DNS rebinding) or `Origin` (cross-site requests and WebSockets) are refused, and nothing answers without a token;
- CORS preflights are refused and responses carry no `Access-Control-Allow-*` header;
- encoded path traversal (`/..%2f`, backslashes, drive letters) never reaches the file system;
- the daemon does not answer on the machine's non-loopback address;
- a launch code works once, a browser token cannot mint new launch codes, and a revoked browser token stops working (expiry of browser tokens is covered by the storage tests);
- the Content Security Policy is present and contains no bracketed IPv6 source, which browsers reject;
- with logging at `trace`, a unique string typed into a session and a secret placed in the daemon's environment appear in no log file, in the database or anywhere else in the data directory, and no token or launch code reaches the logs.

## Web unit tests

Vitest with jsdom covers the sign-in flow (taking the launch code from the fragment and removing it, storage that throws), the terminal protocol client (frame parsing, ordering of snapshots, output and resizes, rows added by a resize written before later output, gap detection, replay trimming, backpressure, input chunking, view-only clients, reconnection with backoff, visibility reports), the resize gate (one resize per drag, none while hidden), growing a terminal without pulling history back, the layout model (splitting, moving, closing, presets, limits, validation of stored layouts), workspace saving with revisions and conflicts, the command registry and fuzzy matching, key-binding rules (refused and warned combinations, conflicts), search pattern safety, export file names, saved layouts and the profile editor's handling of environment values. For Git: the unified diff parser (headers, renames, binary files, no newline at the end, lines that look like headers), labels of working trees and branches, the grouping of sessions by working tree (including while the list is loading), status sections and line counts, the Git store (coalesced events, entries kept only while shown, a status read again when it is older than ten seconds, idempotent operation ids, retries) and the Git views (changes, branches, history, worktrees, the removal dialog and its blockers, Check again). Since v0.4.0 it also covers the supervision store (live events merged by sequence, a timeline read in full when the view first opens, catch-up after a reconnection without duplicates, older pages, filters), the supervision, activity and notification views (sorting, filtering, resources never shown as zero, export, the rule editor without a nested form), toasts and desktop notifications (one tab, permissions, a notification announced once even when a list read brought it first), and the shortcuts reserved by browsers in canonical modifier order.

## End-to-end tests

Playwright drives the real binary in Chromium and Firefox, with a fresh data directory and temporary Git repositories. Each spec cleans up after itself, so both run against the same daemon.

`e2e/persistence.spec.ts` creates two projects with one session each:

1. Moving between projects keeps every session running: typing into each, switching back and forth and collapsing a project leave both processes running with the same process ids and separate output.
2. Closing the browser keeps agents running and reopening it restores sessions, terminals and the workspace: with the two sessions in the two groups of a Split layout, the whole browser context is closed; the sessions keep their processes and have no viewer left; a separate client types into one of them; a new browser context with the same stored sign-in reopens the Split layout with the same sessions in the same groups, live and in control, showing the output typed before and while the browser was closed.
3. The pages logged no errors.

`e2e/workspace.spec.ts` covers the rest of the interface, in order:

1. A visit without a sign-in link is refused.
2. The one-time link signs in, disappears from the address bar and cannot be reused.
3. A local repository can be imported.
4. A custom agent can be added and validated.
5. A session runs the agent in a real terminal that takes keyboard input.
6. A second tab watches read-only until it takes control.
7. Layouts split the workspace and survive a reload.
8. Reconnecting after a reload restores the full screen.
9. Stopping keeps the history and restarting starts a fresh process.
10. A crashed daemon leaves interrupted sessions that are never relaunched.
11. Responses carry a strict Content Security Policy and the API rejects foreign origins.
12. Sessions and projects can be deleted without touching the files.
13. Stopping Agent Bridge shows the stopped screen and the page recovers when it starts again.
14. The page logged no errors (any console error in the previous scenarios fails this test; network errors are only tolerated in the two scenarios that deliberately stop the daemon).

`e2e/scenario.spec.ts` walks through the acceptance scenario of v0.2.0 as a person would, in one browser session, with two fixture agents: three sessions created and moved between, process ids unchanged throughout; a tab closed and reopened without its session stopping; the workspace split horizontally and vertically and tabs moved between groups, each session taking its own input; output produced while a session's tab is closed, marked as new; text found in the scrollback; the output exported; terminal settings changed; a layout saved, another opened and the first restored; the browser closed and reopened with the workspace and processes intact; a second browser watching until it takes control, with control exclusive; shortcuts working with the focus in a terminal program that keeps its own keys. A second test copies a database written by v0.1.0 (`crates/bridge-storage/tests/fixtures/v0.1.0.db`) into a fresh data directory, starts the binary on it and checks the backup, every project, agent, session and argument, the converted groups and the converted preferences.

`e2e/reconnect.spec.ts` covers reconnecting at awkward moments: a reload during heavy output restores what the scrollback keeps; quick successive reloads leave one live connection and input reaches the agent once; a reload during a window resize ends at the new window's size; changing the layout while terminals restore keeps their output; closing the group that shows a session keeps it running and frees its connection; control moves between two browsers and a reload does not take it back.

`e2e/workspace-sync.spec.ts` routes the page's event connection through the test and drops it right after a session is opened in a new tab, four times: each change reaches the daemon and stays on the page once the page has reconnected and read everything again.

`e2e/clipboard.spec.ts` checks what reaches the program when the user pastes. It presses real keys in the browser and pastes text copied with the keyboard; the fixture (`bridge-fixture record`) writes the bytes its terminal gives it to a file, and the test compares them with what it expects, byte for byte. It covers:

- `Ctrl+V`, `Ctrl+Shift+V` and `Cmd+V`, each pasting once, also with the key held down;
- several lines, spaces, tabs, accents, other scripts and emoji, and a prompt of more than 192 KiB;
- bracketed paste on and off, and text that holds the end marker of a bracketed paste;
- an empty clipboard, an image, a refused clipboard permission (Chromium) and a refused copy;
- a tab changed right after the key, a view-only window, a terminal that is reconnecting or has ended;
- text fields and dialogs, the native keys, and stand-ins for the programs of the five built-in profiles;
- the *Ctrl+V behavior* setting, across a reload and from another window.

The `clipboard` job of the qualification workflow runs it in Chromium, Firefox and WebKit on the five targets, then a second time with `AGENT_BRIDGE_E2E_SYSTEM_CLIPBOARD=1`: another program (`Set-Clipboard`, `xclip`, `pbcopy`) puts the text on the system's clipboard and a browser with a window pastes it. WebKit as built for Windows and Linux is checked with `Ctrl+V` only: it does not always paste on `Ctrl+Shift+V` by itself. Two cases run without Playwright's recording: Firefox with a window, whose screen capture it uses and which crashes on the hosted Apple silicon runners, and WebKit, which it slows down many times on runners without a graphics processor. That mode replaces what is on the clipboard of the machine it runs on.

`e2e/resize.spec.ts` counts the resizes that reach the program (the fixture reports each one): switching tabs sends none, dragging a divider sends one per terminal after the drag, maximizing and restoring resize only the maximized terminal.

`e2e/reconstruction.spec.ts` compares rebuilt views with a terminal that never reconnected. A second client follows each session from the start in a headless xterm.js, applying output and resizes as they come, and the test compares its visible rows and size with what the browser shows, row by row, using the DOM renderer so the text can be read. The sessions replay recordings of vim, tmux and less (from `tests/fidelity/`) and a 6,000-line history. It checks the views after a tab change, after moving a tab to another group, maximizing and restoring, after five window sizes and a font size change, after a reload with several sessions running, and that raising the scrollback restores the history kept from then on while lines already dropped do not come back.

The replaying fixture redraws its screen after every resize, clearing it and writing the recording again, as vim, less and tmux redraw theirs. On Linux and macOS it redraws on every `SIGWINCH`, so a size that lasts less than its 50 ms check is not missed. Without a redraw the two emulators part ways: when a terminal is narrowed and widened again, xterm.js shows again the text that the narrower size cut off, while the daemon's terminal engine keeps it cut off, as most terminals do. On Windows ConPTY repaints the screen after a resize, so the difference only appears on Linux and macOS, and only with a program that does not redraw (see the known limitations in the README).

`e2e/git-worktrees.spec.ts` walks through the working tree scenario of v0.3.0 in the interface, with a real shell in each session (PowerShell on Windows, `sh` elsewhere): a repository imported; a branch created in the Branches tab and a working tree for it from the project menu; a second branch and working tree from the command palette; three sessions, one in each working tree, each changing files from its terminal; each shell's folder and branch checked; the Git panel showing the status of the chosen working tree only; the diff of a modified and of an untracked file; commits made from the terminals; the history of each working tree; a comparison from the common ancestor; the browser closed and reopened with the same processes still running and still attached to their working trees; removal refused while a session runs (in the interface and through the API), the session stopped, removal still refused for an untracked file, the file deleted, Check again, the working tree removed; and its branch and commits kept.

It ends steps 9 and 12 with an accessibility audit of the Git panel (axe-core, WCAG 2.1 A and AA rules).

`e2e/supervision.spec.ts` walks through the supervision scenario of v0.4.0 (26 steps) with two real shells and a fixture that keeps a processor busy, each in its own working tree: a repository imported, two working trees, three sessions (one named `=2+3 api shell`, to check exports against spreadsheet formulas); the Supervision view opened from the palette and showing each session's process, terminal activity, run and branch and an *unknown* agent state; CPU and memory measured for the busy session, with its history; a synthetic secret typed into a shell and printed while nobody views it, reported as unread output and shown in the notification center; a file written in a working tree, recorded as a Git event of that working tree and of no session; a CPU rule added and changed in the settings, then crossed and notified; a normal exit (info, no notification) told apart from an exit with code 3 (warning, notified once); the browser closed while a session is stopped through the API, the events recorded without it and shown when it comes back; the notification opening the existing terminal without creating a session and marked read; a restart giving run 2 with run 1 kept in the history; the activity exported as JSON and CSV, without the secret, with the session name prefixed so a spreadsheet does not run it; the daemon restarted with events, runs (run 2 ended by the shutdown) and notifications kept. The Supervision view, its details, the notification center, the Activity view and the settings are audited with axe-core at the steps that show them. A last test checks that the pages logged no errors.

`e2e/layouts.spec.ts` saves, replaces after confirmation, reopens, renames and deletes saved layouts, checking that opening one starts and stops nothing. `e2e/search-export.spec.ts` assigns another shortcut to search in the settings and checks that the new one works and the old one no longer does, before and after a reload; it checks that search finds text in the scrollback without anything reaching the agent and that exports are plain or coloured text with a safe file name.

## Git integration

Git is tested against the real `git` of each runner, in temporary repositories, never against a mock.

- **`bridge-git`** (47 tests, 45 on Windows): version parsing and the 2.36 minimum, locating a repository and its common directory, `git worktree list --porcelain -z` with locked, prunable, detached and bare entries, status in porcelain v2 with renames, conflicts, submodules and line counts, diffs of staged, unstaged and untracked files, history pages that do not drift, references, commit details, comparisons in both modes, branch creation, destination checks (system folders, the data and install directories, `.git`, non-empty folders, folders the user cannot write to, `.` and `..`), URL redaction, and the environment and priority Git runs with.
- **Daemon** (`crates/bridge-daemon/tests/daemon/worktrees.rs`, 21 tests named after the cases G-01 to G-22, one of them on Windows only): identity of a repository across its working trees; discovery; creation in each mode with conflicts on branches and folders; sessions starting in their working tree and protecting it; external changes announced without a restart, and files written by a session invalidating the status; removal refused with every blocker and keeping user files, branches and history; a folder held open by another program (Windows); a working tree that declares submodules; branch switches only in clean working trees without sessions; missing and moved working trees keeping their sessions; concurrent creations of one branch, and an operation sent twice with one id running once; an interrupted creation reconciled after a restart; diffs, history and comparisons checked against Git's own output; a v0.2.3 database linked without changing sessions; terminals staying faithful while Git is read, with no more than eight Git processes at once and all of them finished afterwards; and reads through the API never running repository helpers (`core.fsmonitor`, external diff, `textconv`), checked with helpers that leave a trace if they run.
- **Storage**: the migration of a v0.2.3 database (schema 2 to 3) with its backup, keeping every project, session and setting.
- **End-to-end**: `e2e/git-worktrees.spec.ts` above, in Chromium and Firefox on Windows, Linux and macOS.
- **Installers**: the upgrade from v0.2.3 and v0.2.2 checks, at the first start of v0.3.0, that the database was copied before its schema changed and that projects and sessions are linked to their home working tree, without the installer touching the data directory; v0.2.3, installed again with the downgrade option, then refuses to start on the upgraded database and leaves it unchanged.
- **S-11** in the [runtime qualification](runtime-qualification.md) reads status, diffs, history and branches in a 2,000-file repository while a terminal prints, and checks every line of output and the Git read times.
- **`scripts/git-qualification.mjs`** runs through the API with a release build on each target:

| Scenario | What it checks |
|---|---|
| Q-01 | A repository and a working tree under folders with spaces, accents, CJK characters and a decomposed (NFD) name: creation, a session that writes a file in its folder, status, removal refused for an untracked file, removal, branch kept. |
| Q-02 | A destination longer than the usual limit (300 characters on Windows, 1,100 elsewhere): either it works end to end, or it fails cleanly, with no folder, no Git registration and no tracked working tree left behind. |
| Q-03 | Letter case: importing the same folder spelled differently is refused as already tracked on case-insensitive file systems; a branch differing only in case is created or refused as Git decides, and a refusal changes no reference. |
| Q-04 | A repository reached through a junction (Windows) or a symbolic link: creation, a session in the working tree, removal, nothing lost in the main working tree. |
| Q-05 | A repository of 20,000 files and 5,000 commits plus 300 on a branch by default (the workflow uses 50,000 files and 10,000 commits), with 500 modified and 200 untracked files: listing working trees, status, one diff, the first history page and the page 1,000 commits before the oldest, branches, a comparison, commit details, creating and removing a working tree, timed, with the results checked against what was written. |
| Q-06 | A new working tree inside a folder the user cannot write to (mode `0555` on Linux and macOS; on Windows since v0.4.0, an ACL that refuses Everyone the right to add files and folders): the creation is refused before Git runs (`unsafe_destination`), and no folder, branch, Git registration or tracked working tree is left behind. It first tries to create a folder there itself, and is skipped when it can: root ignores the mode, and the account of GitHub's Windows runner can create folders despite the ACL, so the folder is writable for them and the creation rightly goes ahead. |
| Q-07 | One repository with 1,001 files, 1,001 branches, 21 working trees created through the API and 10 sessions, each in its own working tree: the list of working trees and branches (with the working tree each branch is checked out in), every status read at once with the number of Git processes the daemon runs (at most 8), each session's folder and the files each working tree shows, the time until a commit made outside Agent Bridge is announced, and the daemon's memory. |
| Q-08 | Since v0.4.0, one repository of each kind: SHA-256 objects, a sparse checkout (cone mode), `extensions.worktreeConfig` with a per-worktree setting, a partial clone without blobs (`--filter=blob:none`) and Git LFS (when `git-lfs` is installed): import, status of a clean checkout, history, branches, the diff of a changed file, and a new working tree created, read and removed. In the partial clone, reading a commit whose files were never downloaded must leave the object store unchanged. |

On macOS, the workflow runs the daemon's working tree tests and the Git qualification a second time with only the system folders on `PATH`, so with the Git that comes with Apple's command line tools (`/usr/bin/git`) rather than the runner's Homebrew Git.

Locally on Windows 11 (debug build, 5,000 files and 1,250 commits) Q-01 to Q-05 passed with Git 2.55, and Q-06 and Q-08 with Git 2.55 and Git LFS 3.7.1. Results for the five targets are in [platform-support.md](platform-support.md#git) and the [v0.3.0 audit](v0.3.0-audit.md).

## Supervision

Each scenario of the v0.4.0 brief (SUP-01 to SUP-28) has at least one automated test. The daemon tests start the real binary with a fresh data directory and run on Windows, Linux and macOS in CI.

| Scenario | What is checked | Where |
|---|---|---|
| SUP-01, SUP-03 | Create, start, stop and restart: one run per start, `user_stop` and `restart` recorded whatever code the process returns, no crash reported for a stop you asked for. | `tests/daemon/supervision.rs` `sup01_sup03_…`; end-to-end steps 12 and 21–22 |
| SUP-02 | An unexpected exit keeps its code, is a warning, and creates exactly one notification. | `sup02_…`; end-to-end steps 13–14 |
| SUP-04, SUP-05 | Last output and input times, the transitions from output to quiet to no output; a silent live process is *No output*, still running, never exited or blocked. | `sup04_sup05_…`; `supervision/activity.rs` |
| SUP-06 | Output in a hidden session is unread in the session, the overview and one notification, and all three clear when it is viewed. | `sup06_…`; end-to-end steps 7–8 |
| SUP-07, SUP-08 | A fixture keeping one processor busy with a child and a grandchild doing the same, and one holding a known amount of memory: CPU, memory and process counts on each system. | `sup07_sup08_…` |
| SUP-09 | A process id reused by another process never adds that process's time. | `supervision/resources.rs` `a_reused_process_id_does_not_count_another_process_time` |
| SUP-10 | Measurement off, or a session that ended: no figures, never zeros. | `sup10_…` |
| SUP-11 | A threshold is crossed once after holding for its duration, recovers once below 90%, and respects the cooldown. | `sup11_…`; `resources.rs`; end-to-end steps 10–11 |
| SUP-12, SUP-23 | Events and runs survive a daemon restart; a run whose end was not observed (daemon killed) is *interrupted* with no exit code. | `sup12_sup23_…`; end-to-end steps 25–26 |
| SUP-13, SUP-14, SUP-15 | Events are collected with no client; several clients reconnecting read what they missed with no duplicate; one notification per event whatever the number of clients. | `sup13_sup14_sup15_…`; `stores/supervision.test.ts`; end-to-end steps 15–18 |
| SUP-16 | Desktop notifications unavailable, allowed and refused: the center keeps working and says which applies; allowed, one desktop notification appears while the page is out of view. | `e2e/supervision.spec.ts` (Chromium for permissions, Chromium and Firefox without the API); `features/supervision/desktop.test.ts` |
| SUP-17 | Retention removes what is older than the setting and beyond the limits, in batches, and keeps running runs and recent records. | `tests/storage.rs` `sup17_…` |
| SUP-18 | A change in a working tree shared by two sessions is an event of the working tree, with no session. | `sup18_…`; end-to-end step 9 |
| SUP-19 | Twelve identical concurrent status reads start Git once (three processes: status and two line counts). | `tests/daemon/worktrees.rs` `sup19_…` |
| SUP-20 | Cached reads never stand in for the checks made before removing or switching. | `worktrees.rs` `sup20_…` |
| SUP-21 | Terminal fidelity, throughput and typed input while supervision is read without pause. | S-12 in the [runtime qualification](runtime-qualification.md), on the five targets |
| SUP-22 | A full journal drops activity events, counts them, and still keeps an exit. | `supervision/mod.rs` `sup22_…` |
| SUP-24 | A database written by the published v0.3.0 is upgraded with every row kept and a backup identical to the original. | `tests/storage.rs` `sup24_…`; the installer tests |
| SUP-25 | A synthetic secret given to an agent (environment, command line, output) appears in no event, notification, overview, run, export or log. | `sup25_…`; end-to-end steps 7 and 23–24 (a secret typed into a shell and printed, absent from both exports) |
| SUP-26 | Supervision, event, notification and rule routes refuse requests without a token or from another origin. | `sup26_…` |
| SUP-27 | Moving the computer's clock neither creates nor stretches a silence, so no extra event or notification. | `supervision/activity.rs` `a_clock_change_does_not_create_or_stretch_a_silence` |
| SUP-28 | A deleted session and a removed working tree keep their names and ids in events and runs, and their runs can still be read. | `sup28_history_keeps_its_references_after_a_session_is_deleted`; `worktrees.rs` `sup28_history_keeps_its_references_after_a_working_tree_is_removed` |

## Integrations

Each scenario of the v0.5.0 brief (EXT-01 to EXT-35) has at least one automated test, except EXT-33, which needs a real agent. The daemon tests (`crates/bridge-daemon/tests/daemon/integrations.rs`) start the real binary with a fresh data directory, talk to it over TCP and run on Windows, Linux and macOS in CI.

| Scenario | What is checked | Where |
|---|---|---|
| EXT-01 | `/info` and `/capabilities` report the versions, the caller and what its token allows; requests with `Origin` or a `Sec-Fetch-*` header other than the one Node.js sends are refused, as are a foreign `Host` (DNS rebinding) and a browser session; a missing, forged or tampered token gets `401`; an integration token cannot use the internal API or manage tokens; the command line's own token is accepted as the owner | `ext01_the_integration_api_is_discoverable_and_refuses_browsers_and_foreign_credentials` |
| EXT-02, EXT-03 | A token's secret is shown once and never returned again; no file of the data folder contains it; revoking it refuses the next request; invalid names, scopes and lifetimes are refused; a token whose end has passed gets `401 token_expired` and is listed as expired | `ext02_tokens_are_shown_once_stored_as_digests_and_revocable`, `ext02_an_expired_token_is_refused_and_shown_as_expired` |
| EXT-04 | Revoking a token ends its open subscriptions with `token_revoked`, also one that has stopped reading | `ext08_…`, `ext10_…` |
| EXT-05 | Every route of the API, tried with a token holding each other scope, answers `403 insufficient_scope`; a `sessions:read` token reads sessions and nothing else | `ext05_every_route_refuses_a_token_without_its_scope` |
| EXT-06, EXT-07 | A token limited to one project gets `404` for others' details, lists without them, counts without them, filters narrowed to its reach, and events and notifications of its project only, on pages and on the stream | `ext06_a_token_reaches_only_its_projects_and_sessions` |
| EXT-08, EXT-09 | The stream resumes after `Last-Event-ID` or `after` without gap or duplicate, sends `resync_required` for a cursor older than the journal or ahead of it | `ext08_the_event_stream_resumes_resyncs_and_ends_on_revocation` |
| EXT-10 | While a subscriber has stopped reading and an adapter keeps reporting, the daemon keeps answering and accepting events; revoking the subscriber's token ends its subscription; S-13 measures the same under terminal load | `ext10_a_stalled_subscriber_holds_nothing_and_ends_on_revocation`; S-13 |
| EXT-11 | Rate, concurrency, subscription and body limits answer `429` or `413` at once with `Retry-After`; pages are bounded; terminals keep working | `ext11_limits_refuse_with_429_and_bounded_pages`; S-13 |
| EXT-12 | Distinct pending Git reads are bounded in all and per place; a read every client left stops | `repos/reads.rs` `f02_…` (two tests) |
| EXT-13 | Essential events beyond the full journal go to a bounded overflow, in order, with no task each; beyond it they are counted as lost; activity events are dropped and counted | `supervision/mod.rs` `f01_…`, `sup22_…` |
| EXT-14 | Several tabs: no desktop notification while any tab is in view, at most one when none is, a toast in every tab in view | `e2e/supervision.spec.ts` "tabs agree on where a notification appears" (Chromium); `presence.test.ts`, `desktop.test.ts` |
| EXT-15, EXT-16 | A separate Rust project and a separate Node.js project depend on the packaged SDKs and run against a real daemon | `examples/sdk-consumers/check.mjs` in CI on three systems and in the release workflow on the published files |
| EXT-17 | `agent-bridge projects`, `worktrees`, `sessions`, `events`, `notifications`, `token`, `integrations`, `profiles` and the adapter commands, with and without `--json`; exit codes for usage errors, missing things, refusals and confirmations (`--yes`) | `crates/bridge-cli/tests/cli.rs` `integration_commands_read_manage_and_report_through_the_command_line` |
| EXT-18 to EXT-23 | An adapter credential works for its own adapter, session and run only (`binding_mismatch` otherwise, also for an impostor adapter); it ends with the run, with the adapter being turned off and with the daemon (`credential_expired`); duplicates answer `duplicate`, older sequences `stale` without changing the state; a new run and a turned-off adapter start `unknown` | `ext18_adapter_credentials_are_bound_to_one_run`; `integrations/adapters.rs` unit tests |
| EXT-24 | Synthetic secrets sent through every hook (prompt, transcript path, tool input and output) are in no file of the data folder, the database and logs at `trace` included | `cli.rs` `integration_commands_…` |
| EXT-25 | The Claude Code hook and the Codex notify command exit 0 within 5 s with no output when Agent Bridge is stopped, silent, answers garbage, `429`, `401` or `400` | `cli.rs` `ext25_a_hook_never_fails_or_holds_up_its_agent_whatever_agent_bridge_does` |
| EXT-26, EXT-27 | Turning a built-in adapter on writes only its own files in the data folder and adds only its own option or variable; a user's existing hooks and settings are untouched; turning it off keeps files it finds changed | `ext26_a_built_in_adapter_only_adds_its_own_files_and_arguments` |
| EXT-28 | The example adapter, built from the public guide, registers from its manifest and reports through the protocol with no daemon change | `examples/custom-adapter/check.mjs`, in CI on three systems, with the release build on the five targets, and on each published archive |
| EXT-29 | A valid manifest registers from the interface; invalid and hostile ones (a field naming a command to run, `trusted`, a built-in adapter's id, permissions beyond the protocol's, a later protocol version, unknown capabilities, bad ids and versions) are refused, with `422` through the API, and nothing is run | `integrations/registry.rs` `a_manifest_describes_and_cannot_ask_for_more`; `ext26_…`; `e2e/integrations.spec.ts` |
| EXT-30, EXT-31 | Export leaves out synthetic secrets in variables and arguments and says so; import validates, never runs anything, creates an unreviewed profile that cannot start a session until reviewed | `ext30_profiles_export_without_secrets_and_import_unreviewed`; `integrations/profiles.rs` unit tests; `integrations.test.tsx`; `e2e/integrations.spec.ts` |
| EXT-32 | A database written by the published v0.4.0 binary is upgraded to schema 5 with every row kept and a backup identical to the original | `crates/bridge-storage/tests/storage.rs` `ext32_…`; the installer upgrade tests |
| EXT-33 | A real agent reports through its adapter and the state is attributed to it | Real agent qualification, [agent-integrations.md](agent-integrations.md) |
| EXT-34 | Terminal output, speed and typed input while integrations read, follow and report | S-13 in the [runtime qualification](runtime-qualification.md) |
| EXT-35 | An interruption between saving events and creating their notifications leaves both or neither | `storage.rs` `f04_events_and_their_notifications_are_saved_together_or_not_at_all` |

The end-to-end test "integrations, tokens, reported agent state and portable profiles from the interface" (`e2e/integrations.spec.ts`) registers the example adapter, creates and revokes a token, gives a profile an adapter, exports and imports a profile, and shows reported state, with an axe check of each new view, then does it again from the keyboard alone (the palette, `Tab`, `Enter`, `Space` and `Escape`): opens an adapter and steps back from turning it on, creates a token with one more scope and revokes it, and opens and leaves the profile import; in Chromium and Firefox.

## Hardening

Each scenario of the v0.5.1 brief (HARD-01 to HARD-32) is described with its preconditions, fixture, actions and results in [v0.5.1-qualification.md](v0.5.1-qualification.md). Where they run:

| Scenario | What is checked | Where |
|---|---|---|
| HARD-01 to HARD-07 | A terminal connection that never opens, is never attached or never gets its first screen is abandoned at its deadline and tried again; a replaced attempt is ignored; a hundred drops come back one at a time with input delivered once; a daemon killed during an attempt leaves the session interrupted and nothing relaunched | `web/src/features/terminals/connection.test.ts` ("TerminalConnection attempts", seven of its nine tests fail with the v0.5.0 code); `web/e2e/terminal-recovery.spec.ts` in Chromium and Firefox |
| HARD-08 to HARD-15 | Event streams: revocation before, during and after a replay and while the client is stalled; expiry of a silent and of a busy stream; a retention gap and a failed read during a replay | `crates/bridge-daemon/tests/daemon/integrations/streams.rs` `hard08_…` to `hard15_…` |
| HARD-16 to HARD-19 | Profile export with secrets no pattern recognises, a custom selection, the preview as the file, the review of an imported profile | `integrations/profiles.rs` `hard16_…` to `hard19_…`; `integrations.test.tsx` |
| HARD-20, HARD-21 | Paging by id with no global sequence for a limited token; malformed, altered, foreign and removed cursors | `integrations/cursors.rs` |
| HARD-22, HARD-23 | Projects sharing a repository; a token for one run once the session moves on | `integrations/isolation.rs` |
| HARD-24, HARD-25 | Saturation and resources released; tokens created, revoked and expiring for hours | S-14 (`scripts/endurance.mjs`); the unit test of the rate bucket sweep |
| HARD-26 | Where each kind of dialog puts the focus, Tab kept inside, focus given back | `web/src/components/Dialog.test.tsx` (seven of eight fail with the v0.5.0 dialog) |
| HARD-27 to HARD-29 | Codex, OpenCode and Claude Code through their adapters | [Real agents](#v051-adapters-of-real-agents) |
| HARD-30 | The update from the published v0.5.0 with tokens and an imported profile | `tests/installers/upgrade.test.mjs` |
| HARD-31 | The published v0.5.0 SDKs and the v0.5.1 SDKs against the candidate | `examples/sdk-consumers/check.mjs`, the SDK tests |
| HARD-32 | Terminal fidelity while the view reconnects under integration load | S-13 in the [runtime qualification](runtime-qualification.md) |

The daemon's integration tests, these included, run in CI on Linux x64, Windows and macOS Apple silicon and in the Runtime qualification workflow on all five targets.

## Release candidate

Each scenario of the 1.0.0-rc.1 brief (RC-01 to RC-45) is described with its preconditions, fixture, expected and actual result, evidence, tested commit and platform in [v1.0.0-rc.1-qualification.md](v1.0.0-rc.1-qualification.md#release-candidate-scenarios), which names the test or script behind each one. Most run in the suites above; the ones added for the candidate are the liveness scenarios, S-15, RC-35, the SDK matrix, the command line and database compatibility tests, and the probes.

## Terminal fidelity

A reconnecting browser receives a snapshot instead of the full output history, so the snapshot must rebuild exactly the screen the agent drew. `tests/fidelity/` holds raw output recorded from real programs (vim, less, nano, tmux, top, whiptail and a Python curses program using colours, line drawing and wide characters) at 100 × 30 with `tests/fidelity/record-linux.sh`. `truecolor.bin` is the output of `truecolor_demo.py`, which writes 24-bit colours into the scrollback, on the main screen and on an alternate screen erased with a colour, as agents such as OpenCode do; none of the recorded programs uses 24-bit colour. `styles.bin` is the output of `styles_demo.py`: bold and faint text next to each other, underlined inverse selections, and synchronized updates (`?2026`), one of them left unfinished, as Codex draws its screen.

`web/scripts/terminal-fidelity.mjs` cuts each recording at 33 or 34 points (the end, every tenth and 24 seeded random positions, often in the middle of an escape sequence). At each cut it compares, cell by cell (character, width, colours, attributes), cursor, modes, wrap flags and scrollback:

- xterm.js fed the raw bytes up to the cut, against a fresh xterm.js fed Agent Bridge's snapshot;
- the same against a terminal that was first left in a messy state (alternate screen, mouse modes, scroll region, line-drawing charset, colours) and then reset and restored, as a reconnecting tab does;
- both again after the rest of the recording is written, to prove that live output continues correctly after a restore.

Result: 9/9 recordings reconstructed faithfully.

The 24-bit colour recording was added for v0.2.0 after the real-agent check found that a page rebuilt from a snapshot showed OpenCode in the wrong colours. avt writes such colours as `38:2:r:g:b`, without the colour space that this colon form carries in ITU T.416, and xterm.js reads the first number as the colour space, so every colour lost a channel. Snapshots now write extended colours with semicolons (`38;2;r;g;b`), which every terminal reads the same way. The recording fails without that change.

The styles recording was added for the same reason, after Codex rebuilt from a snapshot showed bold text as bold and faint. avt keeps bold and faint as one intensity, so its dump switches from one to the other without a `22`, while xterm.js keeps both until a `22` clears them. Snapshots now write `22` before each `1` or `2`. They also restore synchronized output when the snapshot is taken in the middle of an update. The recording fails without these changes. A cell that is bold and faint at the same time (`1` and `2` with no `22` between them) is rebuilt with only the last of the two, because avt cannot hold both; none of the agents tested writes that.

The comparison treats an empty cell and a blank one alike, which is what the screen shows. They differ in one respect: xterm.js counts a written space as text when it copies a selection and when it reflows lines after the terminal is narrowed. Unit tests in `bridge-core` therefore check that a snapshot does not write the blank cells at the end of a row, so that a restored screen narrowed later wraps like the original instead of gaining a blank line after every row.

## Interface check

`scripts/interface-check.mjs` drives the interface the way a person does. In a real browser it signs in with the one-time link and imports a repository through the import dialog, after checking that the dialog refuses a folder that is not a repository and says why. In Settings it checks that a command that does not exist is reported as not found, then adds the system shell as a custom agent (Windows PowerShell on Windows, `sh` elsewhere). It checks that the New session dialog reports a profile whose program is missing and will not start it, then starts the shell from the dialog, types two commands into the terminal and waits for their results (a computed value, and the project folder as the working directory), presses Ctrl+C during a 300-second command and checks that the shell stops it, keeps running and answers the next command. If Vim is installed (Git for Windows ships one), it then starts Vim on a file in the project at the group's size and opens it from the sidebar, so that the view never resizes it (Git's Vim can drop the first key typed after a resize, see [platform-support.md](platform-support.md#windows)). It waits for Vim's screen on the alternate screen, types insert mode, text, Escape and `:wq`, waiting for each mode change as a person would, and checks the saved file, the exit code and the return to the main screen. In the Quad layout it starts three more shells from the empty groups' own New session buttons, types a different command into each of the four groups and checks that each shows only its own result. It pastes a command into a terminal (the browser's paste event, as Ctrl+V raises it) and checks that it runs, ends a POSIX shell with Ctrl+D, and renames a running session from the sidebar menu, checking that the process is unchanged. Finally it stops the sessions and checks that their processes are gone. With `--agent <id>` it also starts that built-in agent from the same dialog, waits for its first screen and stops it without answering anything. The script prints outcomes only.

CI runs it without `--agent` on Windows, Linux and macOS (Vim from Git for Windows, `/usr/bin/vim` on the Linux and macOS runners). Results of the runs used for the release are in [DELIVERY.md](../DELIVERY.md).

## Clone check

`scripts/clone-check.mjs` clones a remote repository through `POST /api/v1/projects/clone` (by default this project's own GitHub repository, over HTTPS without credentials), checks that the clone is a working tree that records its remote, starts a session running `git log --oneline -n 3` in it, and checks that the session ran in the clone's folder, exited with code 0 and printed the clone's last three commits.

## Installers

Five suites in `tests/installers` share one harness (`harness.mjs`, `suite.mjs`):

| Suite | What it covers |
|---|---|
| `installers.test.mjs` | Downloads, checksums, archives, versions, platforms, `PATH`, uninstalling. |
| `concurrency.test.mjs` | Two operations at once, locks and their owners (TC-01 to TC-10 below). |
| `recovery.test.mjs` | Interrupted and failed replacements and their recovery (R05 to R20 below). |
| `interrupt.test.mjs` | Real `Ctrl+C`, signals and forced termination at each step. |
| `upgrade.test.mjs` | Real updates from the published v0.2.1 and v0.2.2. |
| `contract.test.mjs` | The four scripts share the same lock, journal and recovery code, need no toolchain, and order versions by SemVer. |

`installers.test.mjs` runs the installers exactly as people do: `install.sh` is piped to `sh -s --` like `curl | sh`, and `install.ps1` runs through `-File`, `iex` and a script block. Each test gets its own home, temporary, install and data directories. A local server (`server.mjs`) answers like the GitHub API and release downloads, including the redirect to the download host; the installers reach it through `AGENT_BRIDGE_INSTALL_TEST_SERVER`, which only accepts a loopback address. Archives (`archives.mjs`) are written by the test itself so that broken ones can be built.

What is covered, for both installers unless noted:

- installing the latest release, a given version (with or without `v`), skipping drafts and pre-releases, an explicit pre-release;
- the same version again (no download), an update, refusing an implicit downgrade, a downgrade refused without confirmation and allowed with `--allow-downgrade`;
- a wrong, missing, duplicated or malformed checksum, a missing `SHA256SUMS`, a damaged archive, entries with `..`, absolute paths, entries outside the folder, symbolic and hard links, an archive without the binary, a binary that does not run;
- HTTP 500, 502 and 404 answers, a release that does not exist, the API rate limit (403 and 429) with the fall-back through github.com, pretty-printed JSON, a download cut in the middle, an installer interrupted during the download (Linux and macOS);
- directories with spaces, an apostrophe and non-ASCII characters, a custom directory shared with other programs, a directory that cannot be written, a file of another program in the way;
- the new binary failing after the swap (the previous one is put back, or the new one removed on a first installation);
- `PATH`: one line per startup file for bash, zsh, fish and `sh`, never duplicated, through a symbolic link, nothing when the directory is already on `PATH` or with `--no-modify-path`, and on Windows (CI only, `INSTALLER_TEST_USER_PATH=1`) one user `PATH` entry, an `REG_EXPAND_SZ` value kept as it was, and an entry the installer did not add left alone by the uninstaller;
- the platform: every supported Linux and macOS archive, including an Intel Mac and Rosetta, chosen with `uname`, `sysctl`, `sw_vers`, `getconf` and `ldd` replaced by scripts; 32-bit, RISC-V, old glibc, musl, old macOS, FreeBSD and Windows shells refused; Windows ARM64 and x86 refused;
- uninstalling, keeping the data directory byte for byte, and installing again.

### Concurrency

The stand-in binaries can be paused: a test arms a barrier (`STUB_BARRIER`) for `--version` or `status` of one version, optionally of one path or directory, and the binary waits there until the test releases it; the local server can hold an API answer or a download the same way. A test therefore holds the first operation at an exact step (the new binary staged, the binary replaced but not yet validated, the last running check, the read of the release) and starts the second one, without timing assumptions.

| Test | Scenario | Checked |
|---|---|---|
| TC-01 | install against install | The second stops before reading anything; the directory is unchanged; two updates started together end with one complete installation. |
| TC-02 | install against uninstall; uninstall against uninstall | The uninstaller stops with the first installation staged or replaced, changing no file; the second uninstaller stops; both then succeed in turn. |
| TC-03 | update against uninstall | The backup of the previous version is byte for byte unchanged; the update finishes. |
| TC-04 | stale decision | An installer that read the release while another installed a newer version reads the installed version again once it holds the lock, and does nothing; an explicit older version is refused without confirmation; an installer that has read the installed version keeps the lock until it has acted on it, so another one started meanwhile stops. |
| TC-05 | path aliases | Other spellings of a directory named `Agent Bridge ünïcødé` (`//`, `/./`, `/../`, a symbolic link; on Windows letter case, `/`, a trailing `\`, `..`, a junction) all find the lock. |
| TC-06 | shared `PATH` | Two installations into different directories and an uninstallation keep every line of `.bashrc` and every entry of the user `PATH` (Windows, CI only), with the `PATH` lock held during the test. |
| TC-07 | stale lock | A lock of a process that ended, or whose number was reused by another program, is taken over; a lock file left on Windows does not block. |
| TC-08 | unknown owner | A lock held by a running operation is never removed; a damaged record, one from another machine, a lock without record and a startup-file lock of unknown owner are reported and kept; a v0.2.1 lock is respected while its process runs. |
| TC-09 | daemon start race | Agent Bridge started while an update is prepared stops the update and restores the previous binary; started after the last check, it keeps running and the installer reports it; on Windows, a previous binary still running from its backup is kept with the journal, and the next run deletes both. |
| TC-10 | recovery against uninstall and install | An uninstaller or installer started during a recovery stops without touching the only copy of the previous version; an uninstaller after a killed installer recovers first, then uninstalls. |

### Recovery

`recovery.test.mjs` builds the state each step of a replacement leaves on disk (binary, new binary, backup, journal), runs an installer or uninstaller on it, and checks every file and its content afterwards. It also makes real runs fail at each step.

| Scenario | Where it is tested |
|---|---|
| R01–R04: before or during the download, after it, after the checksum | `interrupt.test.mjs` (reading the release, downloading the archive, the checksums, checking the binary) |
| R05: after staging | Undone, then done again. |
| R06: after the backup | The previous binary is kept or restored (both layouts). |
| R07: during the replacement | The backup is put back. |
| R08: after the replacement | Before validation the previous binary is restored; once committed the new one is kept; a first installation is removed. |
| R09: validation fails | A binary that prints its version but exits with an error is never installed. |
| R10: the restore fails | A backup that cannot be moved back (read-only directory, or held open on Windows) is kept with its journal; the next run restores it. |
| R11: interrupted during rollback | The previous binary already back in place: the rollback is finished. |
| R12: an interrupted installation found by the uninstaller | Recovered first, then uninstalled; a second run succeeds. |
| R13: unexpected files | Files the installer did not create are kept and listed; an unfinished journal file is discarded. |
| R14: the backup is the only good copy | Restored; kept when the installed binary is damaged; nothing changed when the files do not match the journal or the journal is damaged. |
| R15: stale lock | `concurrency.test.mjs`, TC-07 and TC-08. |
| R16: permissions | The uninstaller refuses a directory it cannot write and keeps the binary. |
| R17: full disk | With `INSTALLER_SMALL_FS` (a 2 MB tmpfs in CI on Linux), a new binary that does not fit leaves the previous one in place. |
| R18: a binary held open on Windows | Not replaced and not removed. |
| R19: `PATH` cannot be changed | The binary stays installed and the installer says what to add. |
| R20: interrupted twice | A recovery interrupted again is finished by the next run. |

### Interruptions

`interrupt.test.mjs` pauses a real run at each step (reading the release, downloading the archive, downloading the checksums, checking the verified binary, staging the new binary, the last running check before the replacement, validating the replaced binary, and the uninstaller's checks), then interrupts it:

- with `Ctrl+C`, sent to the console of Windows PowerShell 5.1 or PowerShell 7 (`GenerateConsoleCtrlEvent`), or with `SIGINT` to the process group, `SIGTERM` or `SIGHUP` to the shell on Linux and macOS. The run must end with exit code 130 (143, 129), print no error, leave the previous binary and the data directory byte for byte as they were, and leave no lock, journal or temporary file; a second run then updates normally;
- by force, with `taskkill /F /T` or `SIGKILL`. The previous binary or, after the replacement, its backup must be intact, a journal must exist exactly when files were changed, Windows must have released the lock, and the next run must recover (`Restored ...` after the replacement) and update.

A process created in a new process group ignores `Ctrl+C`, and its children inherit that. The test starts PowerShell through a small launcher (`console-host.exe`, built by the test) that turns `Ctrl+C` back on, as in a console window. `Ctrl+C` reaches every process of the console, including a stand-in binary paused at a barrier; the test releases that binary right after the signal, as a real one would end on its own, while held downloads stay held until the installer has exited. POSIX signals cannot be sent to Git Bash processes, so these tests are skipped there and run on Linux and macOS in CI.

### Real releases

With `INSTALLER_CANDIDATE_DIR` (archives and `SHA256SUMS` of the build under test), `INSTALLER_PREVIOUS_DIR` (the stable release before it: v1.0.0 for 1.0.1) and `INSTALLER_OLDER_DIR` (the one before that: v0.5.1), the tests use the real binaries:

- the candidate installs, starts, answers and stops;
- the older and the previous release are each installed and started; a project (a real Git repository), an agent profile, a session that runs to completion, a saved layout and a preference are created through the API; Agent Bridge is stopped and updated to the candidate. Every file of the data directory except logs is unchanged by the installer, and the candidate shows the same projects, profiles, sessions, layouts and preferences; when a database is upgraded to a new schema a backup is written, when the schema is the same (v0.5.0 to v0.5.1, both schema 5) none is;
- since schema 5, integration data is created in the previous release too: a token limited to a project, with two scopes and an expiry, and an imported profile that sets one variable and leaves another to fill in. After the update the token keeps its id, name, scopes, resources, expiry and state and still reads, and the profile is unchanged and still unreviewed (HARD-30);
- from the previous release, the update continues: the same version again changes nothing, an implicit downgrade is refused with the binary unchanged, an explicit one installs the previous release, which reads the same data when the schema did not change, the candidate is installed again, uninstalled with the data kept, and installed once more with the data still readable;
- a running Agent Bridge is neither replaced nor stopped by the installer or the uninstaller, also when it was started with another `AGENT_BRIDGE_HOME` and port.

### Running them

```sh
node --test --test-concurrency=1 tests/installers/*.test.mjs                 # install.sh with sh, or install.ps1 on Windows
INSTALLER_SHELL=dash node --test --test-concurrency=1 tests/installers/*.test.mjs
INSTALLER=pwsh node --test --test-concurrency=1 tests/installers/*.test.mjs   # PowerShell 7
INSTALLER=sh INSTALLER_SHELL=dash node --test --test-concurrency=1 tests/installers/*.test.mjs   # install.sh under Git Bash, Linux simulated
bash tests/installers/run.sh                                                  # every POSIX shell found
```

`--test-concurrency=1` runs one file at a time: the `PATH` tests on Windows change the real user `PATH` and must not overlap. `INSTALLER_SCRIPT_DIR` runs the suites against scripts in another directory, for example those of an earlier version.

After a release is published, `tests/installers/public.sh` and `public.ps1` run the public one-line commands on fresh runners: install (on Linux and macOS with `~/.local/bin` removed from `PATH`, so the startup files are changed), the version, `PATH` in a new shell, start, a second installation that changes nothing, an uninstallation refused while running, stop, uninstall, the database still there and, on Linux and macOS, no `PATH` line left in a startup file.

## Real agents

`scripts/real-agents.mjs` uses a release build and a temporary data directory and repository. For each agent it creates a session through the API at 120 × 32 and attaches as a browser would, following the terminal in a headless xterm.js. Once the agent's first screen has settled it:

- records the memory of the agent's process tree and of the Agent Bridge daemon separately;
- sends the arrow keys Down and then Up, in the encoding the agent asked for, and checks whether the agent's own menu or input reacted (its screen changed); if it did not, it types `x` and erases it with Backspace instead. It never sends Enter or any other key that could answer a prompt;
- resizes the terminal to 100 × 30 and then to 120 × 36, and after each resize attaches a second client that rebuilds the terminal from a snapshot, as a reloaded page does, and compares it cell by cell (characters, colours, attributes), with the cursor, the active screen and the input modes, against the client that followed the agent live;
- checks that the session is still the same process, stops it and checks that no process is left.

It records sizes, timings, counts and hashes only, never screen content.

Results on Windows 11 with the v0.2.0 release build (`docs/measurements/real-agents-windows-x64.json`). The daemon used 18.3 MiB before any session was created.

| Agent | First output | Alternate screen | Memory: agent / daemon | Keys | Rebuilt after each resize | Processes | Stop | Left over |
|---|---|---|---|---|---|---|---|---|
| Codex | 32 ms | yes | 50.5 / 19.5 MiB | the screen reacted to the arrows | same, except 84 cells of hyperlinks | 1 | 16 ms | 0 |
| Claude Code | 44 ms | no | 176.5 / 19.7 MiB | the screen reacted to the arrows | same, except 14 cells of hyperlinks | 1 | 525 ms | 0 |
| OpenCode | 34 ms | yes | 575.6 / 19.8 MiB | no reaction to the arrows; the typed `x` appeared | identical | 2 | 52 ms | 0 |
| Gemini CLI | not installed on the test machine | | | | | | | |

The script answers no prompt: each agent stayed at its first screen (an update prompt, a folder-trust question, the main screen) until it was stopped. After OpenCode erased the `x`, its screen was not exactly the one before it was typed; the script only compares hashes, so it cannot say what changed.

This check found three faults in v0.2.0 snapshots before the release, all fixed and now covered by the [fidelity recordings](#terminal-fidelity): 24-bit colours lost a channel (every OpenCode cell differed), text drawn faint next to bold text came back both bold and faint (Codex, Claude Code), and synchronized output was lost when a snapshot was taken in the middle of an update.

The remaining difference is hyperlinks. Codex and Claude Code write some text as OSC 8 hyperlinks. The terminal engine in the daemon (avt) does not keep them, so after a reload or a reconnect that text has the same characters and colours but is no longer a link (no dashed underline, not clickable) until the agent draws it again. v0.1.0 behaved the same way.

### v0.3.0: real agents in working trees

`--worktrees` gives each agent its own managed working tree (a new branch `agents/<agent>`) and starts its session there; the script then checks that the session runs in that folder, that removing the working tree is refused while the agent runs (`active_sessions`), that it can be removed once the agent is stopped, and that the project folder was not changed. `--isolated` starts each agent with a configuration folder of its own, inside the temporary directory (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`, the XDG folders for OpenCode), so that the run neither uses nor changes your configuration or login; agents then show their first-run screen (sign-in, theme or trust questions), and no model is called. The script still answers nothing and never sends Enter. The comparison of a rebuilt terminal also tells apart differences that cannot be seen: a colour on a blank cell, or the same palette colour written in 16-colour or 256-colour form.

Results on Windows 11 with the v0.3.0 release candidate built by CI and Git 2.55 (`docs/measurements/real-agents-v0.3.0-windows-x64.json`, `node scripts/real-agents.mjs --worktrees --isolated`). The daemon used 18.9 MiB before any session was created.

| Agent | Runs in its working tree | Removal while running | Removal after stop | Project folder | First output | Memory: agent / daemon | Rebuilt after each resize | Stop | Left over |
|---|---|---|---|---|---|---|---|---|---|
| Codex | yes | refused, `active_sessions` | removed, folder gone | unchanged | 32 ms | 61.2 / 20.9 MiB | same on screen; 91 cells write the same cyan as a 256-colour index instead of a 16-colour one | 41 ms | 0 |
| Claude Code | yes | refused, `active_sessions` | removed, folder gone | unchanged | 46 ms | 185.0 / 21.6 MiB | same on screen; 186 and 227 blank cells carry another foreground colour | 152 ms | 0 |
| OpenCode | yes | refused, `active_sessions` | removed, folder gone | unchanged | 38 ms | 1,006.8 / 21.8 MiB | identical | 3,016 ms | 0 |
| Gemini CLI | not installed on the test machine | | | | | | | | |

Each agent wrote only in its isolated folder (74, 3 and 303 files). The colour differences are not new: the published v0.2.3 binary gives exactly the same counts on the same screens. At its first-run screen OpenCode did not exit on hang-up and was ended after the three-second grace period (it stopped in 52 ms when signed in, with v0.2.0); nothing was left behind. These runs show the agents starting, drawing, resizing and stopping inside working trees; they do not exercise an agent signed in and working, which was last done with v0.2.0 above.

### v0.4.0: real agents under supervision

`--supervision` also reads, while the agent runs, its row in `GET /api/v1/supervision` until its resources are measured, then, once it is stopped, its runs and the kinds of its events. The run is counted as healthy only if the agent was reported running, with an unknown agent state and measured resources, and left exactly one run ended by `user_stop`, one `session_started` and one `session_exited`.

Results on Windows 11 with the v0.4.0 release candidate built by CI (commit `c7471e8`) and Git 2.55 (`docs/measurements/real-agents-v0.4.0-windows-x64.json`, `node scripts/real-agents.mjs --worktrees --isolated --supervision`). The daemon used 19.4 MiB before any session was created.

| Agent | Supervision while running | CPU, memory, processes (job object) | Run after stop | Events | Working tree checks | First output | Rebuilt after each resize | Stop | Left over |
|---|---|---|---|---|---|---|---|---|---|
| Codex | running, output now, agent state unknown | 43.9%, 61.5 MiB, 1 | 1 run, `user_stop`, exit code 0xC000013A | started, stop requested, exited | as v0.3.0: runs in it, removal refused while running, removed after | 54 ms | same on screen; the same 91 cells as v0.3.0 | 49 ms | 0 |
| Claude Code | running, output now, agent state unknown | 0%, 184.5 MiB, 1 | 1 run, `user_stop`, exit code 129 | started, stop requested, exited | as v0.3.0 | 109 ms | same on screen; the same 186 and 227 blank cells as v0.3.0 | 186 ms | 0 |
| OpenCode | running, output now, agent state unknown | 111.2%, 664.6 MiB, 2 | 1 run, `user_stop`, exit code 1 | started, stop requested, exited | as v0.3.0 | 34 ms | identical | 3,018 ms | 0 |
| Gemini CLI | not installed on the test machine | | | | | | | | |

Each agent's exit after a stop you asked for is recorded as `user_stop` whatever code it returned (0xC000013A is Windows' code for a program ended by Ctrl+C), so none is reported as a crash. The figures are one sample taken while each agent drew its first-run screen; the script's own reading of the agent's process tree, a moment later, gave 61.5, 184.5 and 749.8 MiB. Each agent wrote only in its isolated folder (74, 3 and 408 files). As with v0.3.0, these runs show agents starting, drawing, resizing and stopping under supervision; no model was called, so they do not show an agent working.

### v0.5.1: adapters of real agents

Codex, Claude Code and OpenCode were run through their adapters on Windows 11, each in a session of a separate Agent Bridge with a new data folder, in a new Git repository holding one synthetic file, with the user's own sign-in. The screen was read and keys typed through the session's terminal socket, as the interface does; the prompts were the shortest that could cause an event ("Reply with just the word OK.", "Create a file named note.txt containing OK."). The events, notifications, runs and logs were then searched for the prompts, file and tool names and credentials, and each agent's own configuration files compared byte for byte with copies taken before. No transcript was kept and nothing was paid for: where a usage limit refused the prompt, no answer from that agent was observed. Results are in [agent-integrations.md](agent-integrations.md).

### v1.0.0-rc.2: Antigravity CLI

Antigravity CLI 1.5.30 was run on Windows 11 with the v1.0.0-rc.2 release build, through its built-in profile as shipped (`agy`, no arguments), twice: with `node scripts/real-agents.mjs --agents antigravity --worktrees --supervision --settle 12` (`docs/measurements/v1.0.0-rc.2/real-agents-antigravity-windows-x64.json`), and through the interface in Chromium with `node scripts/agent-browser-check.mjs --work <empty folder>` (`docs/measurements/v1.0.0-rc.2/agent-browser-antigravity-windows-x64.json`). Each run used a new Agent Bridge data folder and a new Git repository with one synthetic file. Neither typed Enter or any key that answers a question, so the CLI stayed at its workspace trust question, which names the folder it was started in, and no prompt reached a model.

| Check | Result |
|---|---|
| Runs in its project and in a working tree | yes; removing the working tree refused while it runs (`active_sessions`), removed after |
| First output, alternate screen | 226 ms, yes |
| Keys | the arrows moved the trust question's choice and back, in the terminal socket and in the page |
| Resize | 100 × 30 and 120 × 36 rebuilt identically from a snapshot; the page resized to 102 × 31; same process |
| Browser closed and opened again | still running with no page, same process, screen back, keys working |
| Supervision | running, agent state unknown, program `agy`, 1 process in a job object, about 227 MiB |
| Second session in another working tree | another process, keys working, the first session unchanged |
| Stop | 125 ms, run `user_stop` with exit code 0, no process left |

The CLI's settings file was not changed by either run. The CLI itself writes its logs and caches in its own folder, as it does in any terminal.

## Performance

Two scripts measure release builds with a temporary data directory, using the test fixture as the program in every session. They measure the Agent Bridge daemon process and the page, never the programs it runs; the memory of real agents is reported separately in [real agents](#real-agents).

`scripts/measure.mjs`:

- **start-up**: time from `agent-bridge start` to a daemon that answers (3 starts);
- **idle**: resident memory and CPU of the daemon over 10 seconds with no sessions;
- **10 sessions**: 10 fixture sessions, each with an attached WebSocket viewer, idle for 10 seconds;
- **keystroke echo**: time from sending one byte over the WebSocket to receiving its echo (200 samples);
- **memory per session count**: resident memory after the first session and after the fourth;
- **reconnection**: time from opening a terminal socket to receiving its first snapshot (20 samples);
- **snapshot**: time to receive the snapshot of a session whose scrollback is full, and its size;
- **throughput**: 32 MiB of output delivered to a WebSocket client;
- **slow client**: a burst of 100,000 lines to one client, alone and with a second client that stops reading, five times each; the number of snapshots the reading client received;
- **restoration**: a client attached after a fifth of a 100,000-line burst, time until it shows the end, five times;
- **churn**: 50 cycles of create, attach, stop and delete, with memory before and after and any processes left behind;
- **shutdown**: `agent-bridge stop` with 10 running sessions.

`scripts/integration-measure.mjs` measures what v0.5.0 adds, with 10 idle fixture sessions running:

- **idle**: resident memory of the daemon with the sessions running;
- **internal reads**: latency of `GET /api/v1/sessions` with a browser session's token (200 samples, 40 a second), measured for any version, so the previous release gives the baseline;
- **integration reads** (when the daemon has the integration API): `/info`, `/sessions` with a token for all projects, with a token limited to one project and with the owner token, and `/events?limit=100`, 200 samples each at the same pace;
- **20 clients** reading `/sessions` as fast as they can for 10 seconds: requests answered, refused (`429`), latency, and the daemon's CPU and memory;
- **100 subscriptions** to the event stream: memory per subscription;
- **revocation**: 10 streams of one token, time until each receives `token_revoked`;
- **adapter events**, sent from inside a session with its run's credential: 200 accepted (about 16 a second) and 100 duplicates, with their latency; then the hook command `agent-bridge adapter hook claude-code` run 20 times with a credential it refuses, 10 times with nothing listening and 3 times against a listener that never answers, with its duration and exit code.

It records timings, counts and memory only, never the bodies of what it reads.

With `--git-load`, `scripts/git-load.mjs` runs beside the measurements as an agent working in the sessions' repository would: it adds 2,000 files, then every 250 ms edits one, runs `git status`, and every fourth step commits. When the daemon has a Git API, it also follows Git events and reads the working tree status as the Git panel does (on each event, at start and every 30 seconds). The summary of what it did is recorded as `gitLoad`.

`scripts/workspace-measure.mjs` drives the interface in a real browser (Edge, with xterm.js's DOM renderer):

- daemon memory with 1, 4 and 10 sessions;
- first page load, and the page's JavaScript heap (after a forced garbage collection), DOM nodes and event listeners;
- 300 switches between 9 sessions, then the terminals in the page and the live terminal connections;
- 60 cycles of Split, Quad and Single, and (v0.2.0) 60 cycles of splitting a group and closing it;
- 5 reloads, each until every visible terminal shows its session's content;
- daemon CPU over 10 seconds with the page open;
- for each scrollback setting, 4 sessions that print 30,000 coloured lines: daemon memory per session, snapshot size and encoding time, time to show the terminal, page heap.

### v0.2.3 compared with v0.2.2

The Runtime qualification workflow measures the published previous release and the candidate alternately on all five targets. The v0.2.3 results, with how a difference is judged, are in [runtime-qualification.md](runtime-qualification.md#performance); the raw files are in `docs/measurements/v0.2.3-comparison/`.

### v0.2.0 compared with v0.1.0

Both versions were measured on the same machine in the same hour (Windows 11 build 26200, Intel Core i5-12500H, 16 GB, Node.js 24, Edge 158): the published v0.1.0 binary (9.4 MB) and a release build of v0.2.0 (10.1 MB), run alternately five times each with the same fixture build. The table gives the median of the five runs, with the lowest and highest run in brackets. *p* is an exact two-sided Mann–Whitney test over the five runs of each version; with five runs on each side its smallest possible value is 0.008, and a difference with *p* above 0.05 is within the variation between runs. Raw results are in `docs/measurements/v0.2.0-comparison/`. The v0.2.0 build measured here is commit `2d6b7c4` with the version set to 0.2.0. Later changes were not measured again: how snapshots write styles (see [terminal fidelity](#terminal-fidelity)), how the page computes a terminal's size (the same style reads as FitAddon, divided by an unrounded cell size), and test fixtures.

| Metric | v0.1.0 | v0.2.0 | Difference | *p* |
|---|---|---|---|---|
| Start-up, p50 of 3 starts | 102 ms (80–112) | 100 ms (79–113) | −2 ms | 0.84 |
| Idle daemon, working set | 15.2 MiB (15.2–15.3) | 15.4 MiB (15.4–15.4) | +0.2 MiB | 0.008 |
| Idle daemon, private memory | 6.2 MiB | 6.2 MiB | 0 | 1.00 |
| Daemon with 1 / 4 / 10 sessions | 19.4 / 22.1 / 27.3 MiB | 19.9 / 22.4 / 27.5 MiB | +0.5 / +0.3 / +0.2 MiB | 0.008 / 0.048 / 0.040 |
| Daemon with 10 sessions and 10 viewers | 24.3 MiB (24.1–24.5) | 24.1 MiB (22.3–24.3) | −0.2 MiB | 0.14 |
| Idle daemon CPU, with or without the page | 0 % | 0 % | 0 | 1.00 |
| Keystroke echo, p50 / p95 | 0.25 / 15.2 ms | 0.24 / 15.2 ms | 0 | 0.89 / 0.69 |
| Throughput | 12.8 MiB/s (11.2–15.5) | 13.2 MiB/s (12.0–14.0) | +0.4 MiB/s | 0.89 |
| Create, attach, stop, delete, p50 | 233 ms (220–235) | 234 ms (220–236) | +1 ms | 0.84 |
| Stop with 10 sessions | 123 ms (117–128) | 123 ms (118–230) | 0 | 0.55 |
| First page load | 314 ms (294–492) | 358 ms (324–495) | +44 ms | 0.42 |
| Page heap after load | 4.5 MiB (4.4–4.5) | 4.8 MiB | +0.3 MiB | 0.008 |
| Tab switch, p50 / p95 | 26.5 / 32.6 ms | 26.6 / 33.5 ms | +0.1 / +0.9 ms | 0.29 / 0.21 |
| After 300 switches: page heap | 6.3 MiB | 8.1 MiB | +1.8 MiB | 0.008 |
| After 300 switches: DOM nodes | 581 | 2,594 | +2,013 | 0.008 |
| After 300 switches: terminal connections | 1 | 7 | +6 | 0.008 |
| After 300 switches: daemon | 30.8 MiB (30.6–31.1) | 32.6 MiB (32.5–32.7) | +1.8 MiB | 0.008 |
| Layout change to Split / Quad / Single, p50 | 19.5 / 19.4 / 19.4 ms | 19.3 / 19.6 / 19.3 ms | within 0.2 ms | 0.81 / 0.56 / 0.52 |
| Page heap after 180 layout changes | 6.3 MiB | 7.9 MiB | +1.6 MiB | 0.008 |
| Split a group and close it, p50 | not available | 19.6 ms (19.5–19.7) | | |
| Page heap after 60 group cycles | not available | 8.1 MiB | | |
| Reload until terminals are live, p50 | 197 ms (133–248) | 188 ms (158–244) | −9 ms | 0.84 |
| Daemon with the page open | 31.1 MiB (30.8–31.3) | 32.0 MiB (31.7–32.3) | +0.9 MiB | 0.008 |

Start-up, echo, throughput, churn, shutdown, tab switches, layout changes and reloads do not differ beyond the variation between runs. In a single run, throughput (12.0 against 12.8 MiB/s) and reloads (245 against 217 ms) looked slower; with five runs each, neither difference holds.

The differences that do hold come from keeping hidden terminals alive, which v0.2.0 does on purpose so that switching back to a tab does not rebuild it. After the switches the page keeps six hidden terminals, each with its xterm.js instance, DOM and connection: 1.8 MiB more page heap, about 2,000 more DOM nodes, six more connections, and 1.8 MiB more in the daemon for those six clients. The cap of six bounds this whatever the number of tabs. The extra 0.2–0.5 MiB in the daemon and 0.3 MiB in the page at start come from the new code (layouts, preferences, unread tracking, the palette and search). The first page load did not differ significantly (*p* = 0.42).

### Long runs

To look for leaks, the workspace measurement was also run with 1,500 switches, 200 layout cycles and 200 group cycles, and then with 3,000 and 6,000 switches (`v0.2.0-soak-1500.json`, `v0.2.0-switches-3000.json`, `v0.2.0-switches-6000.json`).

| Switches | Page heap | DOM nodes | Listeners | Connections | Daemon | Switch p50 / p95 |
|---|---|---|---|---|---|---|
| 300 | 8.1 MiB | 2,594 | 482 | 7 | 32.6 MiB | 26.6 / 27.3 ms |
| 1,500 | 8.9 MiB | 2,594 | 482 | 7 | 32.8 MiB | 26.6 / 29.4 ms |
| 3,000 | 8.9 MiB | 2,594 | 482 | 7 | 32.6 MiB | 26.6 / 27.6 ms |
| 6,000 | 9.0 MiB | 2,594 | 482 | 7 | 32.0 MiB | 26.7 / 27.7 ms |

DOM nodes, listeners, connections, daemon memory and switch time stay flat. The page heap grows by 0.8 MiB between 300 and 1,500 switches and then stays level up to 6,000, which is the behaviour of warm-up (compiled code and caches), not of a leak. Over 200 layout cycles and 200 group cycles the heap stayed at 8.6 MiB. No page logged an error.

### Scrollback

Four sessions printing 30,000 coloured lines each, median of five runs. *Memory per session* is the growth of the daemon's private memory divided by four. *Open* is the time from clicking the session to its content on screen in the page.

| Scrollback | Memory per session | Snapshot | Encoding | Open | Page heap |
|---|---|---|---|---|---|
| v0.1.0 (2,000 lines, fixed) | 5.9 MiB | 168 KiB | 2.8 ms | 36 ms | 5.1 MiB |
| v0.2.0, 2,000 lines | 3.0 MiB | 168 KiB | 3.1 ms | 36 ms | 5.5 MiB |
| v0.2.0, 5,000 lines (default) | 3.9 MiB | 418 KiB | 1.9 ms | 62 ms | 6.2 MiB |
| v0.2.0, 10,000 lines | 4.5 MiB | 833 KiB | 2.6 ms | 92 ms | 7.3 MiB |
| v0.2.0, 25,000 lines | 6.4 MiB | 2,078 KiB | 4.6 ms | 164 ms | 10.4 MiB |

v0.1.0 kept its 2,000 lines as emulator cells. v0.2.0 keeps the last 1,000 lines as cells and older lines as encoded text, so the default 5,000 lines cost less daemon memory than v0.1.0's 2,000, and 25,000 lines cost about as much. The snapshot, the time to show a terminal and the page's memory grow with the number of lines kept, because the whole scrollback is sent to the page when a terminal is first shown or rebuilt.

For comparison, `cargo run --release -p bridge-pty --example pty-baseline` measures the bare pseudo-terminal layer without the daemon, the WebSocket or the terminal engine (measured for v0.1.0; v0.2.0 only changed how this layer prints environment variables in debug output):

| Bare ConPTY | Result |
|---|---|
| Keystroke echo | 0.07 ms p50, 15.7 ms p95, 16.3 ms p99 |
| Throughput | 13.0 MiB/s |

The two distributions match: on Windows, both the ≈ 16 ms echo tail and the throughput ceiling come from ConPTY, which re-renders the console on a frame timer, not from Agent Bridge. Each cycle includes the 150 ms of quiet output that the stop sequence waits for after the process has exited (see [session-lifecycle.md](session-lifecycle.md#stopping)).

Measurements have not yet been taken on Linux or macOS.

## Screenshots of the interface

`scripts/screenshots.mjs` takes the screenshots in `docs/images` from a release build with a temporary data directory, demo repositories, the system shell and the test fixture, so nothing from the machine's own projects, agents or settings appears. It captures the workspace with two groups and a new-output marker, the command palette, find in terminal, the terminal and shortcut settings, the Git panel (changes, comparison, history, working trees), the Supervision view, activity and notifications with their rules, and Settings → Integrations, API tokens and profile export and import. The one screenshot it does not take is `agent-state.png`, a real Claude Code session ([agent integrations](agent-integrations.md#claude-code)). Run it with `node scripts/screenshots.mjs [--out docs/images] [--channel msedge]`; `AGENT_BRIDGE_BIN` and `BRIDGE_FIXTURE_BIN` select the binaries (by default `target/release`, then `target/debug`).

Take other screenshots at the browser's native scale (`--force-device-scale-factor=2` with `viewport: null` in Playwright). Playwright's `deviceScaleFactor` emulation scales the page but not the WebGL drawing buffer, which produces oversized or blank terminals in captures; that is an artefact of emulation, not of real high-density displays.
