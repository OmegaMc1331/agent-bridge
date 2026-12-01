# Agent Bridge v0.2.0 — Delivery report

Release: **Agent Bridge v0.2.0 — Workspace Experience**, built on v0.1.0 without replacing any of its components.

## Executive summary

v0.2.0 replaces the fixed Single/Split/Quad panes of v0.1.0 with a workspace of tabs and nested, resizable groups, and adds a command palette, customizable shortcuts that leave terminal programs their keys, find in terminal, export, new-output indicators, saved layouts, sidebar search, favorites, recent sessions and ordering, and terminal preferences. The daemon now enforces the scrollback length chosen in the settings, keeps the workspace with a revision so that windows cannot overwrite each other, and keeps profile environment values out of API listings. A v0.1.0 database is upgraded by a new migration after a full backup.

Nothing in the workspace starts, stops or restarts a process: closing tabs and groups, changing or opening layouts, reloading and closing the browser only detach views. The release keeps every v0.1.0 feature, its security model and its data.

All critical criteria pass: processes, migration (including a failed upgrade leaving the old database intact), security, and terminal fidelity (9/9 recordings; Codex, Claude Code and OpenCode rebuilt identically from snapshots apart from hyperlinks). Checking real agents found three snapshot faults (24-bit colours, bold next to faint, synchronized output), fixed before the release. The first full CI run of the release branch found two more problems, also handled before the tag: a terminal could be resized a second time at the first tab switch because its computed size depended on its previous size (seen in Firefox on Windows; fixed), and on Linux and macOS a full-screen program that does not redraw after a narrowing and widening is shown differently by the page and by a rebuilt page (documented as a limitation; real programs redraw). Performance matches v0.1.0 except for the memory spent on keeping up to six hidden terminals alive, which is bounded. 26 criteria pass and two are partial. AC-17: a workspace change whose save is still being sent when the page is reloaded or closed can be lost; v0.1.0 has the same fault, CI found it on `main` after the release, and it is fixed there for the next version. AC-28: commits published with v0.1.0 carry AI co-author trailers that cannot be removed without rewriting `main` and the `v0.1.0` tag.

## Baseline

Measured before any change, on the code at `e82d84b` (v0.1.0 plus its delivery report) and the published v0.1.0 Windows binary, on Windows 11 build 26200, Intel Core i5-12500H, 16 GB:

| Suite | v0.1.0 result |
|---|---|
| Rust (`cargo test --workspace --locked`) | 128 passed, 0 failed |
| Web unit, lint, type check, format, build | 30 passed; all clean |
| Playwright (Edge 158 and Firefox) | 34 passed (17 × 2) with the published binary |
| Terminal fidelity | 7/7 recordings at every cut |
| Real agents | v0.1.0 evidence kept (`docs/measurements/real-agents-windows-x64.json` at tag v0.1.0) |

Limitations found at that point are listed in [docs/v0.2.0-audit.md](docs/v0.2.0-audit.md), with their status in v0.2.0.

## Implementation

| Area | What was built |
|---|---|
| Tabs and groups | A layout tree of splits (horizontal or vertical, ratio 0.1–0.9) whose leaves are groups of tabs; up to 8 groups and 32 tabs per group; one tab per session; split right/down, resize by dragging (one resize at the end of the drag), maximize and restore, Single/Split/Quad presets that never close a tab, focus movement between groups. |
| Moving tabs | Drag and drop within and between tab bars, onto a terminal, or near an edge to split; from the sidebar; tab context menu and keyboard. |
| Hidden terminals | A registry keeps one xterm.js instance per open tab, attached to the page when shown and detached (still connected) when hidden; at most 6 hidden per window, older ones released and rebuilt from a snapshot. |
| Command palette | One command registry for the palette, shortcuts and menus; deterministic fuzzy matching; sessions and saved layouts as items; disabled commands say why; destructive commands open the same confirmation as the buttons. |
| Shortcuts | Defaults on `Ctrl+Alt` / `Ctrl+Shift` (`Cmd` on macOS); customization in the settings; refusal of combinations terminal programs need; warnings for browser-reserved combinations; conflicts shown. |
| Find in terminal | xterm.js search addon with case, whole word and regular expressions, match count, safe-pattern checks (length, back-references, nested repetition); runs only in the page. |
| Scrollback | The daemon keeps 1,000 lines as emulator cells and older lines as encoded styled text, up to the chosen length (2,000–25,000) and 8 MiB per session; snapshots replay it; the browser uses the same length. |
| Export | `GET /sessions/{id}/export`, plain text or SGR-only ANSI, screen or everything kept, rendered by the daemon; browser download with a safe file name; truncation reported. |
| New output | The daemon tracks unread output from offsets and client visibility; `session_activity` events; dots on tabs and in the sidebar; cleared when shown. |
| Sidebar | Search, favorites, recent sessions (5), drag-and-drop order of projects and sessions stored by the daemon. |
| Preferences | Separate resource with JSON merge patches; theme (6), font family, size, line height, letter spacing, cursor style and blink, scrollback, stop confirmation, shortcut overrides; applied live in every window. |
| Saved layouts | Create, replace (with confirmation), open, rename, delete; up to 50; opening never starts or stops a session; missing sessions reported. |
| Workspace sync | Revisioned workspace; `409` on a stale save; the window reloads the newer version and says so. |
| Environment values | Write-only in the API except `GET /agents/{id}/environment`; `null` keeps a stored value; names only in listings and logs. |
| Grow fidelity | When a main-screen terminal grows, daemon and browser add rows below the screen as ConPTY does, and the browser writes them before later output. |
| Snapshot styles | Extended colours written with semicolons, intensity cleared before bold or faint is set, synchronized output restored, so a rebuilt view matches xterm.js fed the live stream. |
| Terminal fit | Sizes are computed from xterm.js's unrounded cell size instead of FitAddon's, whose cell width is rounded to the current width, so a fit no longer depends on the size the terminal had before; the page also fits a terminal again after it applies a resize or changes renderer. FitAddon is no longer used. |
| Tooling | Smoke test comparing the interface served by the binary with `web/dist`; real-agent check comparing rebuilt and live terminals cell by cell; v0.1.0/v0.2.0 comparison script runs; screenshot script. |

## Architecture changes

| Decision | Why |
|---|---|
| Workspace as a binary split tree with groups of tabs at the leaves, validated by the daemon | Any nesting with a small, checkable model; the daemon refuses invalid trees from any client. |
| Workspace revision with `409 Conflict` | Two windows used to overwrite each other silently; now a stale window reloads. |
| Preferences as their own resource with merge patches | Two windows changing different settings no longer overwrite each other, and preferences no longer travel with every layout save. |
| Order and favorites as table columns | They describe the data, not one window's layout. |
| Unread state and control decided by the daemon from visibility reports | The frontend is never the source of truth about processes or output; a view remounted during a layout change does not lose control (300 ms hide delay). |
| Scrollback split between emulator cells (1,000 lines) and encoded history | Recent lines keep reflowing on resize; older lines cost a fraction of the memory, which is why 5,000 lines in v0.2.0 cost less than v0.1.0's fixed 2,000. |
| Resize gate in the browser | Only the controlling visible view resizes, once per drag, never on tab switches: fewer resizes for programs that mishandle them (MSYS2). |
| Step/barrier queue for snapshot resets and resizes in the browser | xterm.js runs write callbacks between chunks; rows added by a grow must be written before output that followed the resize. Found by the reconstruction tests. |
| Export rendered in the daemon | Covers the scrollback the daemon keeps, not only what one browser holds, and works for sessions that ended. |
| No new runtime dependency besides `@xterm/addon-search` | Search uses xterm.js's own addon; everything else reuses the v0.1.0 stack. |

## Migration

Migration 2 runs once, on the first start of v0.2.0 against a v0.1.0 database:

1. The daemon writes a full copy of the database with `VACUUM INTO` to `agent-bridge.db.schema-1.<milliseconds>.backup` next to it.
2. In one transaction: `position` and `favorite` columns on projects and sessions (projects in the alphabetical order v0.1.0 showed, sessions in creation order), the workspace revision, the `preferences` and `layouts` tables; the v0.1.0 workspace document is converted (its panes become groups with the same sessions, preferences are carried over with the scrollback rounded up to the next choice) and the original document is kept in `metadata` under `workspace_v1`.
3. If anything fails, the transaction is rolled back, the daemon does not start and reports the error; the original database and the backup are untouched.

v0.1.0 refuses a database with a newer schema; going back means restoring the backup ([docs/migration-v0.2.0.md](docs/migration-v0.2.0.md)).

## Acceptance criteria

Critical criteria (processes, data migration, security, terminal fidelity) are marked **critical**. Test names refer to `web/e2e/*.spec.ts` (Playwright, run in Edge and Firefox) and to the Rust tests under `crates/*/tests` and `crates/*/src`.

| ID | Criterion | Status | Evidence |
|---|---|---|---|
| AC-01 | Core v0.1.0 features preserved | PASS | `workspace.spec.ts` (the v0.1.0 suite, adapted to tabs and groups): one-time sign-in link, refused visits without it, repository import, custom agent, a real terminal taking input, read-only second tab until it takes control, reconnect restoring the screen, stop keeping history and restart starting a fresh process, CSP and foreign-origin checks, deleting sessions and projects without touching files. The Rust suites of v0.1.0 all still pass. |
| AC-02 | Tabs navigate between active sessions | PASS | `scenario.spec.ts` steps 1–6 (three sessions opened as tabs and switched, process ids unchanged); `persistence.spec.ts` "moving between projects keeps every session running". |
| AC-03 | Closing a tab does not stop its process (**critical**) | PASS | `scenario.spec.ts` (tab closed and reopened, same process id, output produced meanwhile marked as new); `reconnect.spec.ts` "closing the group that shows a session keeps it running and frees its connection". |
| AC-04 | Nested layouts really work | PASS | `scenario.spec.ts` (workspace split horizontally and vertically, each group taking its own input); `reconstruction.spec.ts` "views rebuilt after a group change and a maximize match a live terminal"; `resize.spec.ts` (dividers and maximize); layout-tree validation in `bridge-core` and the daemon (invalid trees refused). |
| AC-05 | Tabs move between groups | PASS | `scenario.spec.ts` step 8 moves tabs between three groups from the tab menu, with process ids unchanged; layout model unit tests (`web/src/stores/layout.test.ts`) cover moving, dropping on an edge to split, and limits. Moving a tab by dragging it with the mouse uses the same layout operations but is not covered by a browser test. |
| AC-06 | Layout changes restart no agent (**critical**) | PASS | `scenario.spec.ts` checks every process id after each layout step; `layouts.spec.ts` "a layout is saved, replaced only after confirmation, and reopened without starting anything"; `reconnect.spec.ts` "changing the layout while terminals restore keeps their output". |
| AC-07 | Command palette works | PASS | `scenario.spec.ts` opens saved layouts from the palette (steps 16–17) and opens and closes it with the focus in a terminal program (step 23); command registry and fuzzy matching unit tests (unique ids, sessions and commands found, unavailable commands explained). |
| AC-08 | Shortcuts are customizable | PASS | `search-export.spec.ts` "a shortcut assigned in the settings replaces the default and survives a reload" records a new combination, checks that the old one no longer opens search and the new one does, before and after a reload; key-binding unit tests (refused, warned and conflicting combinations, overrides). |
| AC-09 | Native CLI shortcuts keep working | PASS | `scenario.spec.ts` step 23: with the focus in a fixture program that reports the bytes it receives, `Ctrl+C`, `Ctrl+R` and `Alt+B` reach it unchanged while the palette and search shortcuts still work; `scripts/interface-check.mjs` sends `Ctrl+C` to a real shell and Vim. Real agents: the arrow keys reached Codex and Claude Code, and typed text reached OpenCode (`docs/measurements/real-agents-windows-x64.json`). |
| AC-10 | Terminal search works on the available content | PASS | `search-export.spec.ts` "search finds text in the scrollback without sending it to the agent"; search pattern safety unit tests. |
| AC-11 | Scrollback configurable and bounded | PASS | `reconstruction.spec.ts` "history kept after the scrollback is increased is restored, and dropped history does not come back"; `reconnect.spec.ts` "a reload in the middle of heavy output restores what the scrollback keeps"; `bridge-core` history tests (line and 8 MiB limits); memory per setting in `docs/testing.md`. |
| AC-12 | New output on a hidden session is flagged | PASS | `scenario.spec.ts` (output produced while the tab is closed or hidden marks the tab and the sidebar, cleared when shown); daemon unread tests. |
| AC-13 | Project and session order persists | PASS | `bridge-storage` "projects_and_sessions_keep_a_custom_order"; `bridge-daemon` "named_layouts_and_custom_order" reorders through the API, restarts the daemon and finds the same order and favorite. |
| AC-14 | Terminal customization applies without restart | PASS | `scenario.spec.ts` step 14 (font size changed in the settings, the open terminals re-measured without a reload, processes unchanged, the setting kept after the browser is reopened); `reconstruction.spec.ts` "views match a live terminal after repeated resizes and a font change". |
| AC-15 | Exports produce real, usable files | PASS | `search-export.spec.ts` "output exports as plain or coloured text with a safe file name" reads the downloaded files and checks their content; `bridge-core` export tests (only colour and style codes kept). |
| AC-16 | Named layouts can be saved and restored | PASS | `layouts.spec.ts` (save, replace only after confirmation, reopen, rename, delete); daemon and storage layout tests. |
| AC-17 | Workspace restored after the browser closes | PARTIAL | `persistence.spec.ts` "closing the browser keeps agents running and reopening it restores sessions, terminals and the workspace"; `scenario.spec.ts` (browser closed and reopened mid-scenario). Fault found after the release: a change whose save is being sent when the page goes away is lost, because the browser cancels that request and only a save still waiting for its 400 ms delay was handed over to a keepalive request. CI caught it on macOS (a tab opened 335 ms before five quick reloads was missing; the trace shows the save cancelled with `net::ERR_ABORTED`). v0.1.0 has the same fault. Fixed on `main` in `e555b93` with a unit test that fails without the fix; not in the v0.2.0 binaries. |
| AC-18 | v0.1.0 data migrated without loss (**critical**) | PASS | `bridge-storage` "a_database_written_by_version_0_1_0_is_upgraded_without_loss" (a database written by the published v0.1.0 binary: backup, every project, profile, session and argument, converted groups and preferences, original document kept) and "a_failed_upgrade_leaves_the_version_0_1_0_database_as_it_was"; `scenario.spec.ts` steps 24–25 start the release binary on that database. |
| AC-19 | Exclusive terminal control preserved | PASS | `workspace.spec.ts` "a second tab watches read-only until it takes control"; `reconnect.spec.ts` "control moves between two browsers and a reload does not take it back"; `scenario.spec.ts` (control exclusive between two browsers); runtime controller tests. |
| AC-20 | Security protections remain effective (**critical**) | PASS | The v0.1.0 security tests in `bridge-daemon` (loopback only, tokens, origins, CSP, logs free of input and secrets) all pass; new: environment values absent from listings and logs, layout and preference validation, safe export file names, search confined to the page, exported files offered as downloads only. `workspace.spec.ts` checks the CSP and foreign-origin rejection in the browser. |
| AC-21 | Terminal fidelity tests pass (**critical**) | PASS | `npm run test:fidelity`: 9/9 recordings at every cut (7 real programs, 24-bit colours, styles); `reconstruction.spec.ts` compares rebuilt views with a live terminal after tab and group changes, maximize, resizes, a font change and reconnects. Real agents: Codex, Claude Code and OpenCode rebuilt identically after both resizes, apart from hyperlinks (see known limitations). Three snapshot faults found by the real-agent check were fixed before the release. |
| AC-22 | No significant memory leak | PASS | 6,000 tab switches: page heap 8.1 → 9.0 MiB between 300 and 6,000 switches with DOM nodes, listeners and connections constant; 50 create/attach/stop/delete cycles leave no process and no growth beyond noise (`docs/testing.md`, `docs/measurements/v0.2.0-comparison/`). |
| AC-23 | Performance measured and compared with v0.1.0 | PASS | Both binaries run alternately five times on the same machine, medians with ranges and Mann–Whitney tests; see the performance table below. |
| AC-24 | Cross-platform limitations documented | PASS | `docs/platform-support.md` (status per platform, browsers, Windows, Linux and macOS behaviour), README "Current limitations". |
| AC-25 | Binaries run without Rust or Node.js | PASS | Start-up test of each release binary in CI and in the release workflow, with `PATH` reduced to system directories on Linux and macOS; shared libraries are system libraries only; the downloaded Windows archive was run on the test machine (see Release). |
| AC-26 | Documentation matches real features | PASS | Every document was checked against the code; statements that did not match (key bindings, wrapped history lines, attach and layout rules, migration order) were corrected. |
| AC-27 | GitHub release and artifacts verified | PASS | See Release: archives downloaded again into an empty folder, `SHA256SUMS` verified, contents listed. |
| AC-28 | No commit mentions an AI co-author | PARTIAL | None of the 32 commits of v0.2.0 does, and no file in the tree. The 20 commits published with v0.1.0 (`d84c1d7` to `e82d84b`) end with a `Co-Authored-By` trailer naming an AI model; removing it would mean rewriting `main` and the `v0.1.0` tag, which the brief forbids. See Git audit. |

## Test results

The Rust, unit and end-to-end suites ran locally on the code tagged `v0.2.0`, the end-to-end suite with a release build of it; the test changed last (`reconnect.spec.ts`, a retry of one browser protocol error) was run again after its change. The interface check and the real agents ran with an earlier release build, before the replay fixture's redraw and the terminal fit changes, which CI then tested on three systems. Test machine: Windows 11 (build 26200), Intel Core i5-12500H, 16 GB, Node.js 24, Edge 158 and Firefox from Playwright 1.65.1.

| Suite | Result | Where |
|---|---|---|
| Rust | 163 passed, 0 failed, 0 ignored (20 test binaries) | locally; CI on Windows, Linux and macOS |
| Clippy (`-D warnings`), rustfmt, minimum Rust 1.94 | clean | locally; CI |
| Web unit (Vitest) | 68 passed in 13 files | locally; CI |
| Web lint, types, formatting, build | clean | locally; CI |
| End-to-end (Playwright) | 44 tests × Edge and Firefox: 88/88 passed with a release build of the tagged commit | locally; CI on 3 OS (Chromium, Firefox) |
| Terminal fidelity | 9/9 recordings rebuilt faithfully at every cut point | locally; CI on Linux |
| Interface check | passed: PowerShell, Ctrl+C, Vim on the alternate screen, four groups, paste, rename, Codex started from the dialog and stopped, no process left, no page error | locally in Edge |
| Clone check | passed | CI on 3 OS |
| Smoke test | passed, including the check that the binary serves exactly the interface in `web/dist` | locally; CI on 3 OS; release workflow on 4 targets |
| Real agents | Codex, Claude Code, OpenCode: started, reacted to keys, resized, rebuilt identically after shrink and grow apart from hyperlinks, stopped with no process left; Gemini CLI not installed | locally |

### Continuous integration

CI run [46565432158](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46565432158) on `a5e4d27`, the commit tagged `v0.2.0`, passed every job (table below).

The push of `main` then started run [46566749169](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46566749169) on the same commit. Every job passed except the end-to-end job on Windows: 87 of 88 tests passed, and the scenario's final check, that its pages logged no errors, failed in Firefox. Firefox had logged "The connection to ws://… was interrupted while the page was loading", its own notice when a reload closes an open terminal socket, which the scenario does on purpose. The reconnect, reconstruction and workspace tests already ignored that notice; the scenario did not. `1f15d25`, after the tag, adds it to the scenario's list and changes nothing else; CI run [46568084680](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46568084680) on `1f15d25`: every job passed, with 88/88 end-to-end tests on each system. The tag was not moved.

| Job | Systems | Result |
|---|---|---|
| Rust: clippy with `-D warnings` and tests (format check on Linux) | Linux, Windows, macOS | passed |
| Minimum Rust version (1.94) | Linux | passed |
| Web interface: lint, types, format, unit tests, build | Linux | passed |
| Terminal fidelity | Linux | 9/9 recordings |
| Release binary: build, start, check the embedded interface against `web/dist`, stop | Linux, Windows, macOS | passed |
| End-to-end: Playwright in Chromium and Firefox | Linux, Windows, macOS | 88/88 on each system |
| End-to-end: a real shell started and typed into from the interface; a remote repository cloned and used | Linux, Windows, macOS | passed |

The runs before it on the release branch failed and were fixed, not retried until green: see the Git audit.

### Real agents

`scripts/real-agents.mjs` with the release build (`docs/measurements/real-agents-windows-x64.json`). Memory is the working set of the agent's own process tree, then of the Agent Bridge daemon; the daemon used 18.3 MiB before the first session.

| Agent | First output | Memory: agent / daemon | Keys | Rebuilt from a snapshot after 100 × 30 and 120 × 36 | Stop | Left over |
|---|---|---|---|---|---|---|
| Codex | 32 ms | 50.5 / 19.5 MiB | the screen reacted to the arrows | identical except 84 cells of hyperlinks | 16 ms | 0 |
| Claude Code | 44 ms | 176.5 / 19.7 MiB | the screen reacted to the arrows | identical except 14 cells of hyperlinks | 525 ms | 0 |
| OpenCode | 34 ms | 575.6 / 19.8 MiB | no reaction to the arrows; the typed character appeared | identical | 52 ms | 0 |
| Gemini CLI | not installed on the test machine | | | | | |

No prompt was answered and nothing was sent to an agent's service. The first runs of this check found three faults in v0.2.0 snapshots: 24-bit colours lost a channel (all of OpenCode's cells differed), text drawn faint next to bold text came back both bold and faint (Codex, Claude Code), and synchronized output was lost in the middle of an update. They were fixed in `c407f6b` with two new fidelity recordings that fail without the fix.

## Performance

Both versions measured on the same machine in the same hour, the published v0.1.0 binary and the v0.2.0 release build run alternately, five runs each; medians, with the lowest and highest run in brackets. The memory of the programs in the sessions is not included (the fixture program was used); the memory of real agents is reported separately above. Method and raw files: [docs/testing.md](docs/testing.md#performance), `docs/measurements/v0.2.0-comparison/`. The v0.2.0 build measured is `2d6b7c4` with the version set to 0.2.0. Later changes, not measured again, touch how snapshots write styles and how the page computes a terminal's size (the same style reads as FitAddon, divided by an unrounded cell size), and test fixtures.

| Metric | V0.1.0 | V0.2.0 | Difference |
|---|---|---|---|
| Start-up (p50 of 3) | 102 ms | 100 ms | −2 ms, not significant (*p* = 0.84) |
| Idle daemon, working set | 15.2 MiB | 15.4 MiB | +0.2 MiB |
| Idle daemon CPU | 0 % | 0 % | none |
| Daemon with 1 / 4 / 10 sessions | 19.4 / 22.1 / 27.3 MiB | 19.9 / 22.4 / 27.5 MiB | +0.5 / +0.3 / +0.2 MiB |
| Daemon with 10 sessions and 10 viewers | 24.3 MiB | 24.1 MiB | −0.2 MiB, not significant |
| Keystroke echo, p50 / p95 | 0.25 / 15.2 ms | 0.24 / 15.2 ms | none |
| Throughput | 12.8 MiB/s | 13.2 MiB/s | +0.4 MiB/s, not significant |
| Create, attach, stop, delete (p50) | 233 ms | 234 ms | +1 ms, not significant |
| Stop with 10 sessions | 123 ms | 123 ms | none |
| First page load | 314 ms | 358 ms | +44 ms, not significant (*p* = 0.42) |
| Page heap after load | 4.5 MiB | 4.8 MiB | +0.3 MiB |
| Tab switch, p50 / p95 | 26.5 / 32.6 ms | 26.6 / 33.5 ms | +0.1 / +0.9 ms, not significant |
| After 300 tab switches: page heap | 6.3 MiB | 8.1 MiB | +1.8 MiB (six hidden terminals kept alive) |
| After 300 tab switches: DOM nodes | 581 | 2,594 | +2,013 (same cause) |
| After 300 tab switches: terminal connections | 1 | 7 | +6 (same cause, capped at 6 hidden) |
| After 300 tab switches: daemon | 30.8 MiB | 32.6 MiB | +1.8 MiB (the six extra clients) |
| Layout change Split / Quad / Single (p50) | 19.5 / 19.4 / 19.4 ms | 19.3 / 19.6 / 19.3 ms | within 0.2 ms |
| Reload until terminals are live (p50) | 197 ms | 188 ms | −9 ms, not significant |
| Daemon with the page open | 31.1 MiB | 32.0 MiB | +0.9 MiB |
| Scrollback memory per session | 5.9 MiB (2,000 lines, fixed) | 3.9 MiB (5,000 lines, default); 3.0 / 4.5 / 6.4 MiB at 2,000 / 10,000 / 25,000 | −2.0 MiB at the default |
| Snapshot size / time to show, default scrollback | 168 KiB / 36 ms | 418 KiB / 62 ms | grows with the lines kept |
| Page heap after 300 / 1,500 / 3,000 / 6,000 switches | | 8.1 / 8.9 / 8.9 / 9.0 MiB | flat after the cache fills: no leak |

"Not significant" means an exact two-sided Mann–Whitney *p* above 0.05 over the five runs of each version; the differences without that note have *p* = 0.008 to 0.048.

## Platform qualification

| Platform | Release binary | Qualification |
|---|---|---|
| Windows 11 x64 | `x86_64-pc-windows-msvc` | Every suite on the test machine (Rust, web, end-to-end in Edge and Firefox, fidelity, interface check, smoke test, real agents, performance); CI on `windows-latest`. |
| Linux x64 | `x86_64-unknown-linux-gnu` | CI: Rust tests, clippy, end-to-end in Chromium and Firefox, fidelity, interface and clone checks, smoke test in a stripped environment. No real agent run. |
| Linux arm64 | `aarch64-unknown-linux-gnu` | Built and smoke-tested on an arm64 runner by the release workflow. |
| macOS, Apple silicon | `aarch64-apple-darwin` | CI: Rust tests, clippy, end-to-end in Chromium and Firefox, interface and clone checks, smoke test. No real agent run. |
| macOS, Intel | `x86_64-apple-darwin` | Cross-compiled on Apple silicon; never run. |

Browsers: Edge, Chromium and Firefox tested. Safari not tested and not claimed.

## Known limitations

- Real agents, the performance measurements and the local end-to-end runs in Edge were done on Windows 11 only. Linux and macOS are covered by CI (Rust tests, end-to-end in Chromium and Firefox, fidelity on Linux, interface and clone checks, smoke tests); no real agent was run there.
- Gemini CLI is not installed on the test machine and was not run. Safari was not tested and is not claimed.
- Hyperlinks written by agents (OSC 8; Codex and Claude Code use them) are not kept across a reload or a reconnect: the text stays, with its colours, but is no longer a link until the agent draws it again. The daemon's terminal engine (avt) has no place for them. v0.1.0 behaved the same way.
- A cell that is bold and faint at the same time comes back with only the last of the two after a reload, for the same reason. None of the agents tested writes that.
- On Linux and macOS, when a full-screen program does not redraw after its terminal is narrowed and widened again, xterm.js in the page shows again the text the narrower size cut off, while the daemon keeps it cut off, so a reloaded page differs. Programs that redraw on resize (agents, editors, pagers) are not affected; on Windows ConPTY repaints after every resize. Found by CI on the release branch; the replay fixture now redraws after a resize like a real program.
- Scrollback is bounded (2,000–25,000 lines, about 8 MiB per session) and is not a complete record; lowering it drops lines at once, raising it does not bring back lines already dropped.
- A window keeps up to 6 hidden terminals; older hidden tabs are rebuilt from a snapshot when shown, which takes longer with a long scrollback.
- Moving a tab by dragging it with the mouse is not covered by a browser test (moving it from its menu is).
- Firefox keeps `Ctrl+Shift+P` for a private window; the palette's default shortcut does not reach the page there.
- On Windows, MSYS2 programs (Git Bash, Git's Vim) can lose the first key typed after a resize. Agent Bridge sends fewer resizes but cannot fix the runtime.
- On Linux and macOS, a program that ignores `SIGHUP` (or a background job, or a process that called `setsid`) can outlive a crashed daemon. It is documented with a way to find such processes.
- Profile environment variables are stored unencrypted in the local SQLite database; the API hides their values from listings, which is not encryption.
- A layout change made just before a reload or closing the page can be lost if its save is being sent at that moment, about the first few hundred milliseconds after the change (v0.1.0 has the same fault). Fixed on `main` (`e555b93`) for the next version.
- A database upgraded by v0.2.0 cannot be opened by v0.1.0; going back means restoring the automatic backup.
- Binaries are not code-signed or notarized; there is no Windows on Arm build; the macOS Intel binary is cross-compiled and not run.
- The interface is in English only.

## Git audit

- 32 commits from `c03ff80` to `a5e4d27` (the commit tagged `v0.2.0`), on top of `e82d84b` (the v0.1.0 delivery report, the last commit already on GitHub). No commit rewrote history; `main` was moved forward only; the `v0.1.0` tag is unchanged.
- Author and committer of every new commit: the repository's configured identity, `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>`. The identity was not changed.
- None of the 32 commits, and no file in the tree, contains a co-author trailer, a "generated by" line or any AI attribution (`git log e82d84b..v0.2.0`, `git grep` on the tagged tree); neither do the commits made on `main` after the tag.
- **The published history before v0.2.0 does.** 20 commits from v0.1.0, from `d84c1d7` to `e82d84b`, end with a `Co-Authored-By: Claude Opus 5.5` trailer. They are on `main` and under the `v0.1.0` tag on GitHub. Removing the trailers would mean rewriting `main` and the `v0.1.0` tag, which the brief forbids, so they were left as they are; this is why AC-28 is PARTIAL.
- No secret, token, personal path or e-mail address in the diff since v0.1.0. Measurement files hold sizes, timings, counts and hashes, and agent paths relative to the home folder; no screen content.
- Pull requests: none; the release branch `release-v0.2.0` was used to run CI before `main` was fast-forwarded. The first CI run on it failed because the v0.1.0 database used by the migration tests had never been committed (the `*.db` ignore rule); `c4f8e5b` adds it, with an exception in `.gitignore` and `*.db binary` in `.gitattributes`. The next run failed the end-to-end jobs: on Linux and macOS the rebuilt view of a replayed vim split differed from a terminal that never reconnected after a narrowing and widening (`ed90369`: the replay fixture redraws after a resize as real programs do; the difference is listed in the known limitations), the acceptance scenario read the saved layout before the save reached the daemon in Firefox on macOS (`f3cdd4b`), and in Firefox on Windows both terminals were resized at the first tab switch. `89c5dc2` fitted a terminal again after each applied resize on the theory that the font was measured late; the next run moved the extra resize to the maximize test, which showed the real cause, FitAddon's cell width rounded to the current width, fixed in `e00b3b7`. The same run had a daemon test fail on Linux when a signal interrupted a socket read in the test itself (`b34a400`). The run after that passed on Windows and macOS; on Linux, Chromium refused one of five back-to-back reloads with a protocol error, and the test now retries that error only (`a5e4d27`).

## Release

- **Release:** [Agent Bridge v0.2.0 — Workspace Experience](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.2.0), published on 2026-12-01 at 03:16 UTC by the release workflow; not a draft, not a pre-release. The release page and the downloads answer without signing in.
- **Tag:** `v0.2.0`, annotated, subject "Agent Bridge v0.2.0 — Workspace Experience", tagger `OmegaMc1331`, on `a5e4d27`. `main` was moved from `e82d84b` to `a5e4d27` by a fast-forward push, before the tag was pushed.
- **Release workflow:** run [46566751089](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46566751089), triggered by the tag: web interface, five builds (four of them started and checked in a stripped environment; the macOS Intel build is cross-compiled and its check is skipped by design), publication. All jobs passed.
- **Release notes:** the workflow's extract of the changelog was replaced with notes covering the new features, improvements, fixes, upgrade steps from v0.1.0, known limitations and the checksums.

| Archive | Bytes | SHA-256 |
|---|---|---|
| `agent-bridge-v0.2.0-aarch64-apple-darwin.tar.gz` | 3,697,615 | `4c38322e0e5a089de5555499424c462f6f7fc1b90103e77b37ceafbd38ff428b` |
| `agent-bridge-v0.2.0-aarch64-unknown-linux-gnu.tar.gz` | 3,870,076 | `c0057bd0f20f28a5201a76c5c455c22bc0e81a41d342dbdc49517de00bda168c` |
| `agent-bridge-v0.2.0-x86_64-apple-darwin.tar.gz` | 3,912,905 | `ffe86087f325ae0d6d4dae2064f43cd36b9ab3e4568f6892f1efb7c32a6770ab` |
| `agent-bridge-v0.2.0-x86_64-pc-windows-msvc.zip` | 3,983,812 | `30fa19933363731bb6b8aadea0948643fea5561d7f880631f5aea3bd1f690006` |
| `agent-bridge-v0.2.0-x86_64-unknown-linux-gnu.tar.gz` | 4,053,439 | `d16d92576b65f84d967aae24d1806bf6d1caa77643ef1e5c97e1c00083945d61` |

Checks made after publication, on the test machine:

1. All assets were downloaded again with `gh release download v0.2.0` into a new, empty folder.
2. `sha256sum -c SHA256SUMS`: OK for all five archives.
3. Contents listed: each archive holds one folder with the binary (`agent-bridge`, or `agent-bridge.exe` in the Windows zip), `README.md`, `CHANGELOG.md` and `LICENSE`; the Unix binaries are executable.
4. The Windows binary from the downloaded zip, extracted into another empty folder: `agent-bridge --version` printed `agent-bridge 0.2.0`; `scripts/smoke-test.sh` with that binary passed (start with a temporary data directory, status and health answered, the served interface identical to `web/dist` built from the tagged code, stop); no process was left.
5. Anonymous requests: the release page answered 200, `SHA256SUMS` 200, the Windows archive 206 to a range request.

```
4c38322e0e5a089de5555499424c462f6f7fc1b90103e77b37ceafbd38ff428b  agent-bridge-v0.2.0-aarch64-apple-darwin.tar.gz
c0057bd0f20f28a5201a76c5c455c22bc0e81a41d342dbdc49517de00bda168c  agent-bridge-v0.2.0-aarch64-unknown-linux-gnu.tar.gz
ffe86087f325ae0d6d4dae2064f43cd36b9ab3e4568f6892f1efb7c32a6770ab  agent-bridge-v0.2.0-x86_64-apple-darwin.tar.gz
30fa19933363731bb6b8aadea0948643fea5561d7f880631f5aea3bd1f690006  agent-bridge-v0.2.0-x86_64-pc-windows-msvc.zip
d16d92576b65f84d967aae24d1806bf6d1caa77643ef1e5c97e1c00083945d61  agent-bridge-v0.2.0-x86_64-unknown-linux-gnu.tar.gz
```

### After the release

`main` received these commits after the tag; none of them is part of the `v0.2.0` tree or its binaries:

| Commit | Change | CI on `main` |
|---|---|---|
| `1f15d25` | The scenario ignores Firefox's notice of a socket closed by a reload (see Test results). | [46568084680](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46568084680): every job passed. |
| `7c2a55a` | This report. | [46569616088](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46569616088): failed on macOS, `quick reloads leave one live connection` in Chromium, which revealed the workspace save fault described under AC-17. |
| `e555b93` | A save in progress is sent again as the page leaves; changelog entry under Unreleased. | [46572164123](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46572164123): every job passed except the end-to-end job on Linux, where scenario step 11 saw the new-output dot for the hidden session but the API already reported it as seen. The cause was not found: the daemon clears that flag only when a client reports itself visible or the page calls `POST /sessions/{id}/seen`, the page made no such request, and the test's helper sockets do not report themselves visible. The failed job was re-run once, unchanged, and passed (88/88); the test is counted as intermittent, not fixed. |
| (this commit) | This report brought up to date. | |

The release notes on GitHub were edited to list the workspace save fault among the known limitations. Still on GitHub: the `release-v0.2.0` branch, used to run CI before `main` was moved; it points at the tagged commit and can be deleted.

## Next version

- **Keep hyperlinks in snapshots**, by tracking OSC 8 links beside the terminal engine or with an engine that stores them.
- **Real agents on Linux and macOS**, and Linux and macOS performance numbers.
- **Gemini CLI** on a machine where it is installed.
- **Find why scenario step 11 failed once on Linux** (new-output flag already cleared when the API was read), with daemon logs kept as CI artifacts.
- **Start sessions at their group's size**, which avoids the redraw after start and, on Windows, the lost first key in MSYS2 programs.
- **A browser test for dragging tabs** between groups and onto edges.
- **Signed Windows binaries, notarized macOS binaries**, and a Windows on Arm build.
- **Sessions that survive a daemon restart**, which needs a separate process holding the terminals.
- **Encrypted or OS-keychain storage** for profile environment variables.
- **Safari** testing.
