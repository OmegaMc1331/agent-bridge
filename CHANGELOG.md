# Changelog

All notable changes to Agent Bridge are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.1] - 2026-12-21

A patch release for pasting in terminals. `Ctrl+V` now pastes text on Windows and Linux, as in the rest of the browser. Nothing else changes: the integration API stays at version 1.1, the adapter protocol at 1.0 and the database at schema 5.

### Fixed

- **`Ctrl+V` in a terminal did not paste.** The terminal turned the key into the control character `^V` (0x16), sent it to the program and stopped the browser from pasting. An agent that answers `^V` by looking for an image could then say that the clipboard was empty, though it held text. The key is now left to the browser, which pastes the text into the terminal that has the focus, once and without pressing Enter. It needs no clipboard permission.
- **A paste that went nowhere said nothing.** In a terminal that is reconnecting or has ended, and when the clipboard has no text, the page now says that nothing was pasted. In a view-only window it says how to take control. A copy with `Ctrl+Shift+C` that the browser refuses is reported too.
- **Pasted text could end its own bracketed paste.** Text that held the end marker (`ESC [ 201 ~`) made the program take what followed for typed keys, Enter included. The marker no longer ends the paste.

### Changed

- **`Ctrl+V` no longer reaches the program by default, on Windows and Linux.** To give an agent an image from the clipboard with `Ctrl+V`, or to use `Ctrl+V` in a program such as Vim, choose **Settings → Terminal → Ctrl+V behavior → Send to terminal**, which restores the behaviour of v1.0.0. The choice is kept and applies to every terminal and window at once.
- `Ctrl+Shift+V` still pastes in both cases. On macOS nothing changes: `Cmd+V` pastes and `Ctrl+V` goes to the program. Every other key reaches the program as before ([copy and paste](docs/keyboard-shortcuts.md#copy-and-paste)).
- `GET` and `PATCH /api/v1/preferences` have `terminal.ctrl_v`: `paste` or `send`.
- Version 1.0.1 for the product and both SDKs. The SDKs are otherwise unchanged.

### Upgrading

Stop Agent Bridge (`agent-bridge stop`) and run the installation command again ([README](README.md#update)). The database is neither copied nor changed, and preferences are kept.

Going back to v1.0.0 needs no restore. If you chose *Send to terminal*, choose *Paste text* again first: v1.0.0 does not know the setting, and would start with default preferences.

### Known limitations

- An image is not pasted as such, and nothing is converted: *Paste text* pastes text only, and says so when the clipboard holds an image.
- WebKit as built for Windows and Linux does not always paste on `Ctrl+Shift+V`, which Agent Bridge leaves to the browser; `Ctrl+V` pastes there. Chromium and Firefox paste on both.
- The tests paste into stand-ins for the programs of the five built-in profiles, not into signed-in agents. Pasting was not tested in Safari itself, only in WebKit on macOS.
- The known limitations of v1.0.0, and what it deferred to v1.1.0, are unchanged.

## [1.0.0] - 2026-12-20

The first stable release of Agent Bridge. Its product code is that of v1.0.0-rc.4, qualified and published as a pre-release, with only the version changed; it adds nothing to it. From v0.5.1, it is the work of four release candidates: no new feature beyond the Antigravity CLI profile, and the fixes, hardening and qualification that 1.0.0 needed. The integration API is version 1.1, the adapter protocol 1.0, the database schema 5, and both SDKs are 1.0.0. From this version on, the [compatibility policy](docs/compatibility-policy.md) applies to the [public contracts](docs/public-contracts.md). The installers now install 1.0.0 by default.

### Since v0.5.1

The details are in the sections of v1.0.0-rc.1 to v1.0.0-rc.4 below.

- **Revocation of integration tokens**:
  - It takes effect at once, before anything is written, and tells the token's open streams within the 1-second bound, even while the database is locked.
  - It is synced to the disk before it is answered as done, and a restart keeps it, including after the daemon is killed.
  - If it cannot be saved, the answer says so: `503 revocation_not_saved`.
  - Deleting a token revokes it durably first.
- **A busy database**:
  - Writes are retried within bounds, and only while the database is busy.
  - What cannot be written is counted and logged, never dropped silently.
  - A request that cannot write answers `503 storage_busy`.
- **Tokens limited to some projects** read only those projects' sessions.
- **Terminal liveness**: a page that stops responding gives control to a window on screen, and is disconnected after two minutes.
- **New commands**: `agent-bridge data info`, `data compact` and `data remove-backup`.
- **Settings → Integrations** shows each adapter's status, the versions it was tested with and its limitations.
- **A built-in profile for Antigravity CLI** (`agy`), added once to existing installations.
- **Fixed**:
  - a terminal view left behind its program in WebKit;
  - keyboard focus outlines;
  - Codex and OpenCode events that claimed more than the agents say;
  - the adapter hook commands;
  - terminals without a usable graphics processor;
  - database connections replaced under load.
- **Public contracts** are written down, with what may change; tests check the SDKs and databases of earlier versions.

### Changed

- Version 1.0.0 for the product and both SDKs.
- Without `--version`, the installers install 1.0.0. They replace v0.5.1 or any v1.0.0 release candidate and keep the data as it is, at schema 5.

### Upgrading

Stop Agent Bridge (`agent-bridge stop`) and run the installation command again ([README](README.md#update)):

- **From v0.5.1 or a release candidate:** the database stays at schema 5 and is neither copied nor changed.
- **From v0.5.0 or earlier:** the migrations of those versions run first, each after a backup.
- **Going back to v0.5.1 or a release candidate** needs no restore, once `revocations.pending` in the data folder is absent or empty ([compatibility policy](docs/compatibility-policy.md#data)).

### Qualification

The final qualification has 45 acceptance criteria, unchanged since it began. On the product code of this release, 40 PASS, 3 PARTIAL, 1 BLOCKED and 1 NOT TESTED; of the 40 critical criteria, 36 PASS ([release readiness](docs/v1.0.0-rc.4/RELEASE-READINESS.md)).

The maintainer approved five exceptions for 1.0.0. They are recorded as exceptions, not as passes:

- **FQ-AC06, BLOCKED:** the continuous 24-hour endurance run (S-16) is deferred to v1.1.0.
- **FQ-AC30, PARTIAL:** S-15 on Windows is accepted on the two 4-hour runs that passed on hosted runners (runs [50482330712](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50482330712) and [50482333214](https://github.com/OmegaMc1331/agent-bridge/actions/runs/50482333214), on this release's product code). They were not on a dedicated machine with servicing paused, as the criterion asks.
- **FQ-AC14, PARTIAL:** Claude Code is accepted on the coverage already run. That is 37 real turns with Claude Code 2.1.347 in Final Qualification II, and earlier series; once in 19 turns with tools, with v1.0.0-rc.2, its end of turn was not reported.
- **FQ-AC20, PARTIAL:** the first-load stall in WebKit on macOS Intel (FQ2-F08) is accepted as a known limitation. WebKit and Safari stay supported. Native Safari was checked only on hosted macOS virtual machines, with its own short steps and 100 first loads.
- **FQ-AC25, NOT TESTED:** the screen reader pass is deferred.

On the published v1.0.0-rc.4 binaries, the same product code:

- revocation on Linux, Windows and macOS: 9,885 revocations, none told after 1 s, nothing delivered after a refusal, every revocation answered `200` kept through restarts and kills;
- the storage faults on three systems;
- S-14 on the five targets;
- upgrades from six earlier releases on the five targets;
- the SDK matrix on three systems.

Every check passed ([publication of v1.0.0-rc.4](docs/v1.0.0-rc.4/PUBLICATION.md)).

**Performance against v0.5.1:** one measure meets the regression test used since v0.3.0 (more than 10 % worse, a variation under 10 % in both builds, p < 0.05). It is the full terminal snapshot on Linux x64, 0.72 → 0.89 ms (+23.6 %, p = 0.008), in one of two runs; in the other it was +30.5 % but too variable to count. It is not this release's doing: against v1.0.0-rc.3 it is within 2 %. Its cause, between v0.5.1 and v1.0.0-rc.3, is not established ([publication of v1.0.0-rc.4](docs/v1.0.0-rc.4/PUBLICATION.md#the-two-stable-performance-deviations-against-v051)).

### Known limitations

- Real agents were signed in and given real prompts on Windows only. On Linux and macOS they were started through their profiles without an account.
- Agents' adapters:
  - Claude Code's adapter is qualified: an interrupted turn stays "turn running" until its next event.
  - Codex's and OpenCode's adapters are experimental.
  - Gemini CLI and Antigravity CLI have no adapter.
- In WebKit on macOS Intel, the first page of a new browser rarely stalls inside the browser (FQ2-F08). It happened in 6 of 450 first loads with v1.0.0-rc.3's code and 1 of 300 in Final Qualification II, though Agent Bridge's whole answer had reached the browser. WebKit was tested as Playwright's build on hosted runners. Safari itself was tested only briefly.
- In Safari, the activity view's list cannot be scrolled with the keyboard alone while none of its sessions is loaded (RC4-F03).
- No screen reader pass has been made.
- Revocation:
  - A revocation's answer waits for the disk (up to 2.7 s on a loaded Windows runner), though the token is refused and its streams are told at once.
  - A revocation answered `503 revocation_not_saved` holds only until Agent Bridge stops.
- A request that meets a busy database can take 10 to 15 s to answer `503 storage_busy`.
- The full terminal snapshot on Linux x64 is about 0.17 ms slower than in v0.5.1 (above).
- Binaries are not signed or notarized; provenance attestations say which workflow built them.
- The other limitations are listed in the [README](README.md#current-limitations) and [platform support](docs/platform-support.md).

### Deferred to v1.1.0

- S-16, the continuous 24-hour endurance run (FQ-AC06).
- S-15 on a dedicated Windows machine whose servicing is paused (FQ-AC30).
- More real Claude Code turns: 63 of the 100 authorised were not run (FQ-AC14).
- The first-load stall in WebKit on macOS Intel (FQ2-F08, FQ-AC20).
- A screen reader pass (FQ-AC25).
- RC4-F03.
- The cause of the full-snapshot difference on Linux x64.

## [1.0.0-rc.4] - 2026-12-20

The fourth release candidate of 1.0.0, published as a pre-release: installers keep installing v0.5.1 unless you name the candidate. It is v1.0.0-rc.3 with the fixes Final Qualification II asked for, on the revocation of integration tokens and on writes to a busy database, and nothing else. It is not the stable release, and not fully qualified for it: what 1.0.0 still needs is listed below. The integration API stays at version 1.1, the adapter protocol at 1.0 and the database at schema 5. What was found is in the [audit](docs/v1.0.0-rc.4-audit.md), what was run in the [qualification](docs/v1.0.0-rc.4-qualification.md), and what is guaranteed in the [security invariants](docs/v1.0.0-rc.4/SECURITY-INVARIANTS.md).

### Fixed

These were found by Final Qualification II of v1.0.0-rc.3 ([findings](docs/final-qualification-ii/FINDINGS.md)).

- **A revoked token's streams were told only once the database recorded the revocation** (FQ2-F01): a slow or locked database delayed the `token_revoked` notice past the one-second bound, by as long as the write took. A revocation now takes effect and wakes the token's streams before anything is written.
- **A revocation the database could not record was undone by a restart** (FQ2-F02): when the database stayed locked past its five-second wait, the revocation answered `500`, the token was refused while Agent Bridge ran, and accepted again after a restart. A revocation is now written to `revocations.pending` in the data folder and synced to the disk before it is answered as done; the database receives it afterwards, and a restart applies what it did not get. If it can be saved nowhere, the answer is `503 revocation_not_saved` and the token stays refused until Agent Bridge stops. Deleting a token revokes it durably first; a deletion the database refuses answers `503 storage_unavailable` and leaves the token revoked.
- **Writes dropped while the database was locked** (FQ2-F05): when another program, or a stalled disk, kept the database locked past five seconds, the end of a session, its final screen, the start and end of a run, the end of a Git operation and a batch of supervision events were logged as failed and dropped. They are now written again once the database is free, for up to two minutes, and a write given up is counted (`storage.writes_failed` in `GET /api/v1/status`) and logged as an error. Only a busy database is retried, so nothing is written twice. A session's record after its process was started or stopped waits out a busy database for up to 30 seconds instead of failing the request. A request whose write still finds the database busy after five seconds answers `503 storage_busy`, with nothing saved, instead of `500 internal`. When tokens were last used is kept for the next write instead of being dropped.

### Changed

- Version 1.0.0-rc.4 for the product and both SDKs.
- `GET /api/v1/status` reports `storage`: `writes_retried`, `writes_failed` and `revocations_pending`.
- The internal API can answer `503 revocation_not_saved` on a revocation and `503 storage_unavailable` on a deletion. A request whose write meets a busy database answers `503 storage_busy` with `Retry-After: 5` where it answered `500 internal`, on the internal API and on the integration API's adapter events. The integration API's routes, fields and documented statuses, and its OpenAPI description, are unchanged.
- The data folder can hold `revocations.pending`. Before going back to v1.0.0-rc.3 or an earlier version, which do not read it, check that it is absent or empty ([compatibility policy](docs/compatibility-policy.md#data)).

### Qualification

Measured on GitHub-hosted runners with this candidate's product code ([regression results](docs/v1.0.0-rc.4/REGRESSION-RESULTS.md)):

- **Revocation**, on Linux, Windows and macOS, under load and with the database locked for up to 60 s: 9,735 revocations. The slowest was told to its streams in 38 ms, none after the 1-second bound. None of 181,553 events offered after a refusal reached a stream. Every revocation answered `200` held after a restart, including after the daemon was killed. Checked again before publication on three systems: 75 revocations answered `200` held after the daemon was killed as soon as it answered, and 75 answered `503 revocation_not_saved` were not kept by a restart, as their answers said.
- **Storage**, with locks of 1 to 60 s and a write the database refuses, on three systems: nothing answered as done was lost, nothing refused was kept, and authorization never waited.
- **Non-regression:** CI, the runtime scenarios, Git operations, S-14 and the installers on the five targets; upgrades from v1.0.0-rc.1, rc.2 and rc.3; S-15 on four targets; the SDK matrix. Against v1.0.0-rc.3, no performance measure is more than 10 % worse and steady on any target. Against v0.5.1, each of two runs found two such measures, not the same ones. Only the full terminal snapshot on Linux x64 was slower in both, by 0.1 to 0.25 ms, and the cause, from before v1.0.0-rc.3, was not established.
- **Found and fixed before publication:** the answer to a revocation waited up to 5 s for a database connection in an earlier build of this candidate (RC4-F02), and CI failed on `main` (RC4-F01).

### Known limitations

- A revocation is answered as done only once it is synced to the disk. On a stalled disk the answer waits, though the token is refused and its streams told at once: one answer took 2,071 ms on a loaded Windows runner, its stream told after 0.6 ms.
- A revocation answered `503 revocation_not_saved` holds only while Agent Bridge runs, and the token is listed as revoked meanwhile. Revoke it again once storage works.
- A request whose write meets a busy database can take about 10 s to answer `503 storage_busy`, up to 15 s on a loaded Mac.
- The activity view's list can scroll with nothing in it to focus while none of its sessions is loaded: in Safari it cannot then be scrolled with the keyboard alone. An accessibility check flagged it once in Firefox, with v1.0.0-rc.3's interface (RC4-F03). It is not fixed.
- In WebKit on the hosted macOS Intel runner, the first page of a new browser sometimes never loaded (v1.0.0-rc.3, FQ2-F08). It is unchanged and awaits the maintainer's decision. Safari and WebKit stay supported.
- The other known limitations of v1.0.0-rc.1 to v1.0.0-rc.3 remain.

### Before 1.0.0

- S-15, the four-hour endurance scenario, on a dedicated Windows machine whose servicing is paused: it was not run. Two runs on hosted Windows runners passed, and count only as supplementary evidence.
- S-16, the continuous 24-hour endurance run.
- Real Claude Code turns, or the maintainer's acceptance of those already run. None was run for this candidate.
- The maintainer's decision on the WebKit issue above.
- A pass with a screen reader, not yet tested.

## [1.0.0-rc.3] - 2026-12-14

The third release candidate of 1.0.0, published as a pre-release: installers keep installing v0.5.1 unless you name the candidate. It is v1.0.0-rc.2 with the fixes its final qualification asked for, and nothing else. The integration API stays at version 1.1, the adapter protocol at 1.0 and the database at schema 5. What was found is in the [audit](docs/v1.0.0-rc.3-audit.md); what was run, in the [qualification](docs/v1.0.0-rc.3-qualification.md).

### Fixed

- **A terminal view behind its program after a change of the scrollback** (FQ-F16): changing the number of history lines while a program that keeps part of the screen for itself was drawing, as tmux does with its status line, made the open view scroll the whole screen where the program scrolls only its region. The view then stayed wrong until the program set its region again; it was seen when a tab was moved to another group in WebKit on macOS, two rows behind tmux. A view now keeps the region, and a cursor waiting at the end of a line, when the scrollback changes.
- **A view closed while it was being rebuilt** no longer acts on its closed terminal.
- **Keyboard focus** (FQ-F13): the tab of the open terminal, the rows of the supervision table, the entries of the folder browser and two lists of the Git panel show the focus outline when reached with the keyboard. They had none.
- **Codex** (FQ-F09): the end of a Codex turn is reported as Codex waiting at its prompt (`input_requested`), never as a completed turn. Codex runs its `notify` program after an answer and after an error alike, with nothing that tells them apart, and a failed turn was shown as "Turn completed".
- **OpenCode** (FQ-F10): an answer stopped by the user is reported as interrupted (`turn_interrupted`); it was reported as failed. Any other error is still a failed turn, and the end of a turn is still unknown.
- **Hook command** (FQ-F06): `agent-bridge adapter hook` and `agent-bridge adapter notify` read the one JSON value they are given without waiting for the end of their input, and end with success at most four seconds after they start, whatever Agent Bridge and the agent do.

### Changed

- Version 1.0.0-rc.3 for the product and both SDKs.
- Settings → Integrations: Codex declares `input_requested` (seen with 0.175.0) instead of `turn_completed`; OpenCode declares `turn_interrupted` (seen with 1.19.4). These adapters stay experimental; their events changed within adapter protocol 1.0 ([compatibility policy](docs/compatibility-policy.md)).

### Known limitations

- Agent Bridge cannot tell from Codex whether a turn succeeded, nor from OpenCode whether an idle session finished its answer; the terminal shows it.
- Claude Code runs no hook when a turn is interrupted: the state stays "turn running" until its next event, and is marked stale after 15 minutes. A `Stop` hook reported as failed once in 19 turns with rc.2 was not reproduced; its cause is not established. No real Claude Code turn was run for this candidate.
- In WebKit on the hosted macOS Intel runner, the first page of a new browser sometimes never loaded during the test campaigns (6 of 450 repetitions; once in 100 with v1.0.0-rc.2), though the daemon answered the same page at once. Why is not known.
- S-15, the four-hour endurance scenario, failed on hosted Windows runners in two of the candidate's four runs, each time while the runner held up the test and the daemon; the published v1.0.0-rc.2 failed the same way in one of three runs ([qualification](docs/v1.0.0-rc.3-qualification.md#s-15-on-windows)).
- The other known limitations of v1.0.0-rc.1 and v1.0.0-rc.2 remain.
- The continuous 24-hour endurance run (S-16) is still to be done.

## [1.0.0-rc.2] - 2026-12-12

The second release candidate of 1.0.0, published as a pre-release: installers keep installing v0.5.1 unless you name the candidate. It is v1.0.0-rc.1 with one addition made past the feature freeze, a built-in profile for Google's Antigravity CLI. The integration API stays at version 1.1, the adapter protocol at 1.0 and the database at schema 5.

### Added

- **Antigravity CLI profile**: a built-in profile, `antigravity`, starts `agy`, the interactive command of Antigravity CLI, with no arguments, no environment variables and no adapter, in the session's project folder or working tree. It is a profile, not an adapter: Agent Bridge supervises the process and reports the agent's state as unknown, and the CLI's sign-in with Google, workspace trust question, permission prompts, modes and settings are its own ([agent profiles](docs/agent-profiles.md#antigravity)). Gemini CLI keeps its own profile.
- **Built-in profiles added by a later version reach existing installations**: on its first start, this version adds Antigravity to the agents of an installation made by an earlier one, once. It is not added if a profile already has its id or runs `agy`, and not again after you delete it; nothing else in the data changes ([agent profiles](docs/agent-profiles.md#built-in-profiles-added-by-a-later-version)).
- **Where to get a missing built-in agent**: when the program of a built-in profile is not found, the profile and a session that fails to start say where to get it (`` `agy` was not found in PATH; install Antigravity from https://antigravity.google/product/antigravity-cli ``), and New session links to that page.

### Changed

- Version 1.0.0-rc.2 for the product and both SDKs.
- Settings offers the built-in agents missing from your list under "Built-in agents not in your list"; it said "Built-in agents you removed", which an agent never added to an existing list would not be.
- `scripts/agent-browser-check.mjs` runs a built-in agent through the interface in a real browser without typing anything that answers a question; `scripts/real-agents.mjs` includes Antigravity; the Published release workflow can upgrade from an earlier pre-release.

### Known limitations

- Antigravity CLI was run for real on Windows 11 only (1.5.30), up to its workspace trust question: by decision no key that confirms anything was typed and no prompt was sent, so its sign-in, a real exchange and its permission prompts were not exercised through Agent Bridge. On Linux and macOS a stand-in program named `agy` was run ([qualification](docs/v1.0.0-rc.2-qualification.md)).
- No adapter for Antigravity CLI: its state is unknown, and a turn, a question or an approval is not reported.
- The known limitations of v1.0.0-rc.1 remain ([changelog](CHANGELOG.md)). S-14, S-15 and the browser and performance campaigns of v1.0.0-rc.1 were not run again for this candidate, and the continuous 24-hour endurance run is still to be done.

## [1.0.0-rc.1] - 2026-12-12

The first release candidate of 1.0.0, published as a pre-release: installers keep installing v0.5.1 unless you name the candidate. It adds no feature beyond what stabilizing the existing ones needed. The integration API stays at version 1.1, the adapter protocol at 1.0 and the database at schema 5, so v0.5.1 opens the candidate's data as it is. What was tested, and how, is in the [qualification](docs/v1.0.0-rc.1-qualification.md); what was found, in the [audit](docs/v1.0.0-rc.1-audit.md).

### Security

- **Integration API**: a token limited to some projects, a worktree or a session reads only those sessions. It used to read every session and then keep its own, so the time it took grew with activity it cannot see (RC-F08). The differences that remain are measured in the audit.
- **Release workflow**: every action is pinned to a commit, checkouts keep no credentials, and Dependabot proposes action updates (RC-F07).

### Added

- **Terminal liveness**: a page speaks at least every 10 seconds. One that has said nothing for 30 seconds is unresponsive and gives control to a window that is on screen; after 120 seconds it is disconnected (close code `4001`) and its place freed. A page that answers again does not take control back by itself. A frozen page no longer keeps control for as long as its connection stays open (L-09). See [terminal protocol](docs/terminal-protocol.md#liveness).
- **`agent-bridge data info`, `data compact` and `data remove-backup`**: see where the data is and what it holds (it only reads), rewrite the database so that deleted text leaves the file, and remove one migration backup by name. Compacting runs only while Agent Bridge is stopped; compacting and removing a backup ask for confirmation. See [data management](docs/data-management.md).
- **Settings → Integrations** says, for each adapter, its status, the versions and systems it was tested with, which events were seen from the real agent and which are only declared, and its limitations (RC-F13, L-06).

### Fixed

- **Terminals in a browser without a usable graphics processor**: when the browser hands the page a WebGL context that is lost from the start, as WebKit does in a virtual machine, terminals are drawn without WebGL at once. They used to try WebGL, log shader errors and wait three seconds for the context to come back before falling back.
- **Keyboard focus after creating a token**: the dialog that shows the new token now puts the focus on it. The focus used to be left on the page behind, where Tab in Safari and WebKit never brought it back into the dialog.
- **Database connections**: the daemon keeps its database connections open for as long as it runs. It replaced each one after thirty minutes of use or ten idle, and opening the new one waits for the other connections: on a disk slowed for a few seconds, as by an antivirus scan, that wait outlasted the five seconds allowed and requests failed with an internal error. Seen once, three failed reads in the two-hour S-14 run on Windows of the candidate's qualification; present since the first release.
- **OpenCode**: OpenCode's `session.idle` follows a finished turn and an interrupted one alike, so it no longer counts as a completed turn; the state returns to unknown (RC-F03, L-03).

### Changed

- Version 1.0.0-rc.1 for the product and both SDKs. A version with a pre-release part is published as a GitHub pre-release and never becomes the latest release; the public installers install it only with `--version v1.0.0-rc.1` (`-Version` in PowerShell), and go back to v0.5.1 with `--allow-downgrade` ([installation](docs/installation.md#pre-releases)).
- Claude Code 2.1.340 was qualified with the adapter, as were 2.1.337 and 2.1.339.
- serde 1.0.230: 1.0.229 was yanked for a resolver problem, not a security one.
- The public contracts and what may change are written down ([public contracts](docs/public-contracts.md), [compatibility policy](docs/compatibility-policy.md)); tests check the SDKs of v0.5.0, v0.5.1 and the candidate against v0.5.1 and the candidate, the command line against v0.5.1's, and databases written by v0.5.0 and v0.5.1.
- The Runtime qualification workflow compares performance with v0.5.1, runs the liveness scenarios and the end-to-end suite in Chromium, Firefox, Edge on Windows and WebKit on macOS, and S-15, extended endurance.

### Known limitations

- This is a release candidate: a contract can still change before 1.0.0 if the candidate shows a problem with it, and the change will be named here.
- Only Claude Code ran real turns for this candidate, on Windows only; the Claude Code adapter is untested with a real agent on Linux and macOS.
- Codex CLI and OpenCode adapters stay experimental: no real Codex turn has been reported, and no OpenCode turn ran for this candidate. OpenCode 1.19.4 gives plugins no event at exit, and the 62 MB of packages it installs in the adapter's folder stay after the adapter is turned off.
- A page whose script is busy for 20 to 30 seconds may lose control to another window on screen, depending on when its last heartbeat went out; busy for longer, it loses control, and after 120 seconds of silence it is disconnected. Slowed six or twenty times by DevTools on the hosted Windows runner, Chromium and Edge pages went up to 38 seconds without sending anything and gave control to the other window; none was disconnected, and each took control back with **Take control** ([audit](docs/v1.0.0-rc.1-audit.md), N-04).
- Each attached terminal view is checked every second for silence: with 20 idle views the daemon used up to half a percent of one core more than v0.5.1, and keystroke echo at the 99th percentile was a tenth of a millisecond slower on Linux x64 ([audit](docs/v1.0.0-rc.1-audit.md#summary-of-findings), N-15).
- On Windows, terminal output slows while Git is read without pause: about three times on the hosted runner (2.7 to 3.7 times in the qualification, as with v0.5.1), against 1.3 to 1.7 times on Linux and macOS. Typing is not slowed ([platform support](docs/platform-support.md#windows)).
- On Linux, under sustained load, the daemon's memory rises for two to three hours before it levels off, at about 170 MiB in the qualification's heaviest scenario: glibc keeps memory freed by the daemon's threads. Starting Agent Bridge with `MALLOC_ARENA_MAX=2` held it at about 120 MiB, at the cost of more processor time ([platform support](docs/platform-support.md#linux)).
- WebKit was tested as Playwright's build on macOS, not Safari itself, and only on the hosted runners: there a moved tmux view sometimes showed an earlier screen, for a cause not found, and WebKit at times ran out of memory for WebGL ([platform support](docs/platform-support.md#browsers)).
- A token limited to some projects still takes about 4% longer to read its notifications after many notifications elsewhere; the index that would avoid it waits for the next schema change ([audit](docs/v1.0.0-rc.1-audit.md#rc-f08-response-times)).
- The continuous 24-hour endurance run was not completed: two attempts on a development machine were stopped for lack of memory, with no result. S-15 passed for four hours on Windows, Linux x64 and macOS Apple silicon and for two hours on Linux ARM64 and macOS Intel; the 24-hour run remains to be done before 1.0.0 ([qualification](docs/v1.0.0-rc.1-qualification.md#s-15)).
- The limitations of v0.5.1 not changed here remain ([audit](docs/v1.0.0-rc.1-audit.md#limitations-of-v051)).

## [0.5.1] - 2026-12-08

Integration and security hardening. A corrective release: event streams follow their token at every step, tokens limited to some resources learn nothing of the rest, profile export no longer guesses what is secret, and a terminal view never waits for ever on a connection. Findings and their evidence are in the [v0.5.1 audit](docs/v0.5.1-audit.md), the tests in the [qualification](docs/v0.5.1-qualification.md).

### Security

- **Event streams** check their token before each event they queue and before each event they hand over, during a replay of past events too and while the client is not reading. Revoking a token ends its streams at once and drops what was queued; an expired token's streams end within about a second of the expiry, busy or silent, where v0.5.0 took up to a minute (F-02, F-03). See [event stream security](docs/event-stream-security.md).
- **Tokens limited to some resources** no longer see the journal's global sequence, its bounds or `latest`, which told how much happened elsewhere on the computer (F-05). They must use version 1.1 of the integration API for events, notifications and streams.
- **A token limited to one run** loses the session once the session starts a later run: the session's state, current run and metrics described a run it does not reach (F-06).
- **Profile export** holds no variable value, no argument and no program path by default, whatever they look like; v0.5.0 left out only values that looked secret (F-04).
- **serde_json** 1.0.157 fixes RUSTSEC-2026-0649 and RUSTSEC-2026-0650, which affect the 1.0.154 shipped with v0.5.0 (N-04). Yanked pin-project-lite and sha2 releases are replaced.

### Added

- **Version 1.1 of the integration API**, asked for with the `Agent-Bridge-API-Version: 1.1` header: events and notifications paged by id (`after_id`, `before_id`), streams that resume by id and say where to resume from, `410 cursor_unknown` and `400 invalid_cursor`, `token_expired` and `too_slow` end notices, `resync_required` with a reason (`cursor_expired`, `cursor_ahead`, `retention_gap`, `read_failed`). Version 1.0 keeps working for tokens with all projects. The SDKs and `agent-bridge events --after/--before EVENT_ID` speak 1.1. See [integration API](docs/integration-api.md#version-11).
- **Custom profile export**: pick the arguments, the values and the full program path to include, see the file exactly as it will be saved, then save. `agent-bridge profiles export --custom` with `--arg`, `--value`, `--omit`, `--program-path`, `--without-adapter`.
- **Dependency audit** in CI: `cargo audit` and `npm audit`.

### Fixed

- **Terminal reconnection** (F-01, v0.5.0 F-15): a connection attempt has three stages with deadlines (open 5 s, attached 5 s, first screen 10 s); an attempt that misses one is closed and replaced, an abandoned attempt is ignored whatever it does later, retries wait up to 5 s, and the view tries at once when the page reaches the daemon again. See [terminal recovery](docs/terminal-recovery.md).
- **Dialogs** open on their first field, a destructive confirmation on Cancel, an information dialog on its title, instead of the Close button (F-08).
- A page of the largest size (500 events, 200 notifications) always said no other page followed, in the integration API and the interface (N-01).
- A request refused for its token or a limit before its body was read could see its connection reset instead of its answer; the body is now read first (N-03).
- A replay that could not read the journal ended as if it had sent everything; it now ends with `resync_required` (`read_failed`). Events removed by retention during a replay are reported (`retention_gap`).
- Session lists no longer slow down as sessions come and go: each read the latest run of every session that ever ran, deleted ones included, up to 10,000 (N-06, since v0.4.0). The oldest and the newest event are read through the journal's index instead of by reading every event, in stream catch-ups and pages of API 1.0 (N-07).
- `agent-bridge start` right after a crash no longer fails with "Agent Bridge stopped while it was starting" while the crashed daemon is still exiting: it waits for the daemon to let go and starts one (N-08, since v0.1.0).
- In Firefox, a change to the workspace made just before the page is reloaded or left is no longer lost: a save the browser cancelled as the page left is handed over with the page's last request (N-09, since v0.2.0).
- A change to the workspace made just before the page's event connection drops (network, daemon restart, a computer waking) is no longer undone when the page reads everything again; a workspace read before a save that then succeeded no longer replaces the newer one (N-10, since v0.2.0).
- An imported profile's review covers it as it was shown: verifying needs the `updated_at` that was reviewed, and changing what the profile runs needs a new review.

### Changed

- The rate limiter forgets a caller's bucket as soon as it is full again (F-07); `GET /api/v1/status` reports `requests_running` and `rate_buckets`.
- Codex CLI and OpenCode adapters were qualified again with real agents (F-09, F-10): both stay experimental, with what was and was not observed in [agent integrations](docs/agent-integrations.md). Claude Code was qualified again with 2.1.339.
- The Runtime qualification workflow compares performance with v0.5.0, runs the integration tests on all five targets and S-14, prolonged runtime and integration recovery, for two hours on Windows, Linux x64 and macOS Apple silicon and 30 minutes on Linux ARM64 and macOS Intel; the installer tests update from v0.5.0 and v0.4.0 with tokens and an imported profile.
- The database stays at schema 5: updating from v0.5.0 writes no backup and changes no data, and v0.5.0 can read the data again.

### Known limitations

- Codex CLI and OpenCode adapters are experimental. No real Codex turn has been reported; OpenCode was seen starting a turn and ending one, never answering, asking or reporting its exit: OpenCode 1.19.4 gives plugins no event at exit, and reports an interrupted turn as completed.
- The 62 MB of packages OpenCode installs in the configuration folder Agent Bridge gives it stay after the adapter is turned off.
- Clients of version 1.0 with a token limited to some resources, the v0.5.0 SDKs among them, must move to version 1.1 for events and notifications.
- On Windows, terminal output slows while Git is read without pause (2.7 to 3.0 times on the hosted runner), as in v0.4.0 and v0.5.0; the cause lies in launching Git processes on Windows and was not narrowed further (F-11).
- Deleted sessions and replaced screens can leave bytes in the database file, its log and its backups until SQLite reuses the space (N-02).
- In Settings → Integrations the versions each adapter was tested with read as in v0.5.0.
- On Linux ARM64, two integration measurements were slower than with v0.5.0 in one run each and not in the others: revoking ten streams at once (+17% at the median in twelve pairs) and the latency of twenty clients (+13.5% in five pairs); no cause was found. On the macOS runners most measurements vary by 13% to 66% from run to run, too much to show smaller differences.
- On Linux x64, with an agent using Git, the daemon's memory after fifty session cycles is about 3% higher than with v0.5.0 (a median of +3.3% over 41 alternated pairs); no cause was found (L-18).
- The limitations of v0.5.0 not changed here remain.

## [0.5.0] - 2026-12-07

Extensibility. Programs on your computer can read what Agent Bridge sees through a local, versioned API with tokens you create and limit; agents can tell Agent Bridge what they are doing through adapters you turn on; profiles can be shared as files. Everything stays on the loopback interface, nothing is downloaded, and integrations only observe: no route starts, stops, answers or approves anything. The database moves to schema 5 at the first start, after a backup; updating from v0.4.0 keeps all data. See [docs/integration-api.md](docs/integration-api.md), [docs/agent-integrations.md](docs/agent-integrations.md), the [migration guide](docs/migration-v0.5.0.md) and the [audit](docs/v0.5.0-audit.md).

### Added

- **Integration API** (`/api/integrations/v1`, version 1.0, described by [`api/openapi.yaml`](api/openapi.yaml)): projects, repositories, working trees and their Git status, sessions with their process state, terminal activity and agent state, runs, resource metrics, events by page and as a server-sent event stream that resumes after the last event received and says when it cannot (`resync_required`), and notifications. Separate from the internal API the interface uses, for native programs only: requests a browser sends are refused, whatever the token. Rate, concurrency, subscription and size limits answer `429` or `413` at once. See [docs/integration-api.md](docs/integration-api.md).
- **Integration tokens** (**Settings → API tokens**, `agent-bridge token`): nine read scopes, optionally limited to some projects, a working tree, a session or a run, with a lifetime of up to a year or none. The secret is shown once and stored as a SHA-256 digest; revoking a token takes effect on its next request and ends its open streams. No scope can create tokens, change settings or turn adapters on. See [docs/api-authentication.md](docs/api-authentication.md) and [docs/api-permissions.md](docs/api-permissions.md).
- **Adapter protocol** 1.0: an agent reports a closed list of events (connected, turn started, input received, waiting for input, approval requested and resolved, turn completed, failed or interrupted, a change of state, disconnected), each with an optional detail from a closed list and never free text, with a credential Agent Bridge gives that run only, in memory, ending with the run. Duplicates and late events never change the state back. See [docs/adapter-protocol.md](docs/adapter-protocol.md) and [docs/developing-an-adapter.md](docs/developing-an-adapter.md), with a complete example adapter in `examples/custom-adapter`.
- **Built-in adapters**, off by default and turned on per profile after a preview of what changes: Claude Code (qualified with Claude Code 2.1.337), Codex CLI and OpenCode (experimental). They change no file of the agent's own configuration: Agent Bridge adds an option or an environment variable to the sessions it launches, pointing at files in its own data folder, and turning an adapter off removes only those. A hook gives up after about two seconds and always lets the agent continue. See [docs/agent-integrations.md](docs/agent-integrations.md).
- **Agent state** in the supervision view, the session details and the API: what the agent reported, labelled with the adapter and how long ago, next to the process state and terminal activity it never replaces; *unknown* without an adapter, *stale* after 15 minutes without news.
- **Four notification rules** on agent events, off by default: an agent asked for approval, is waiting for input, reported a failed turn, reported a completed turn. Notifications never answer or approve anything.
- **Integration registry** (**Settings → Integrations**, `agent-bridge integrations`): built-in adapters, adapters and integrations registered from a manifest, and their state. A manifest describes; Agent Bridge never runs anything it names. See [docs/integration-security.md](docs/integration-security.md).
- **Portable profiles** (**Settings → Agents → Export / Import**, `agent-bridge profiles`): a profile as a JSON file, with variables and arguments that look secret or personal left out on export, and an import that shows what the profile runs and creates it unreviewed: it cannot start a session until you review it. See [docs/profile-format.md](docs/profile-format.md).
- **SDKs** for Rust (`agent-bridge-sdk`) and TypeScript (`@agent-bridge/sdk`, Node.js 20.3 or later), attached to the release as `agent-bridge-sdk-0.5.0.crate` and `agent-bridge-sdk-0.5.0.tgz` with their checksums and provenance attestations. They are not published on crates.io or npm. See [docs/sdk-rust.md](docs/sdk-rust.md) and [docs/sdk-typescript.md](docs/sdk-typescript.md).
- **Command line**: `agent-bridge projects`, `worktrees`, `sessions`, `events`, `notifications`, `token`, `integrations` and `profiles`, each with `--json` and documented exit codes (0 done, 1 error, 2 usage, 3 Agent Bridge not running, 4 not found, 5 refused or not confirmed), and the `adapter` commands the built-in adapters run. See [the command line](docs/integration-api.md#command-line).
- Tests for the 35 integration scenarios (EXT-01 to EXT-35, listed in [docs/testing.md](docs/testing.md#integrations)), an end-to-end test of the new views in Chromium and Firefox with an accessibility audit, runtime scenario S-13 (terminals while integrations read, follow and report), a contract check of the API against `api/openapi.yaml`, the SDKs used from separate projects on three systems, and the installer tests updating from v0.4.0.

### Changed

- **Supervision under load** (findings F-01 to F-04 of the [audit](docs/v0.5.0-audit.md#summary-of-findings)): essential events that do not fit in the full journal wait in a bounded, ordered overflow instead of a task each; distinct pending Git reads are bounded in all and per working tree or repository, and a read nobody waits for any more stops; tabs agree on which of them is in view, so a desktop notification appears only when none is; events and the notifications they cause are saved in one transaction.
- The database moves to schema 5 (integration tokens, the registry, the adapter and review mark of profiles), after a copy named `agent-bridge.db.schema-4.<time>.backup`. Existing profiles are marked reviewed and have no adapter.
- `GET /api/v1/status` and `agent-bridge status` report integrations: tokens, enabled adapters, active credentials and open subscriptions, as counts.
- The Runtime qualification workflow compares performance with v0.4.0 and runs S-13; the installer tests update from v0.4.0 and v0.3.0 and check the migration to schema 5; the release workflow builds, checks and attests the SDK packages and runs them against the published binaries.

### Known limitations

- Only the Claude Code adapter is fully qualified, with Claude Code 2.1.337 on Windows 11. Codex CLI and OpenCode adapters are experimental: no real Codex turn was observed through the adapter, and OpenCode was seen starting but sent nothing when stopped with Ctrl+C. There is no Gemini CLI adapter.
- With the OpenCode adapter, OpenCode installs about 62 MB of packages into the configuration folder Agent Bridge gives it at the first start, and they stay after the adapter is turned off.
- Real agents were run with their adapters on Windows only; the protocol and the adapter commands are tested on the five targets with a synthetic agent.
- An adapter credential is visible to every process the agent starts; tokens do not protect against programs running under your own account, which can read the data folder.
- Event streams deliver at least once; adapter events that cannot be sent are lost.
- The checks that keep secrets out of exported profiles recognise common forms only.
- On Linux x64 the daemon uses about 1.6 MiB more memory than v0.4.0 at idle and with up to four sessions (15.2 → 16.8 MiB at idle, +10.5%), almost all of it pages of its larger executable; on the other targets the difference stays under 10%. Terminal output, input, reconnection and Git reads show no regression on any target ([runtime qualification](docs/runtime-qualification.md#v050-against-v040)).
- The limitations of v0.4.0 remain, apart from the agent state, which an adapter now reports.

## [0.4.0] - 2026-12-06

Agent Supervision. See what every session is doing, how much processor time and memory it uses, how each of its runs ended, and what happened while you were away, and be told when an agent exits with an error or prints in a session nobody is watching. Supervision only observes: it never stops, restarts, answers or types into an agent, and never reads what agents print. It works the same for every terminal program, because it relies on the operating system and the terminal, not on the agent. The database moves to schema 4 at the first start, after a backup. See [docs/supervision.md](docs/supervision.md), the [migration guide](docs/migration-v0.4.0.md) and the [audit](docs/v0.4.0-audit.md).

### Added

- **Supervision view** (`Ctrl+Alt+O`): every session with its process state (starting, running, stopping, exited with its code or signal, failed to start, interrupted), terminal activity measured on the monotonic clock (output now, quiet, no output for the silence threshold, not running), CPU and memory, current run and branch, sorted and filtered, with counts above. A session's details show when it last printed and received input, its CPU and memory over five minutes or an hour, and its runs; **Open terminal** shows its existing terminal and never creates a session. The agent's own state is reported as *unknown*: no agent tells Agent Bridge what it is doing, and nothing is guessed from what it prints.
- **Runs.** Each start of a session is a numbered run that records the profile and program names (never the arguments), working tree, branch, process id, start and end, and why it ended: stopped by you, restarted, Agent Bridge shut down, the process exited by itself, it failed to start, or Agent Bridge was killed before the end was seen (*interrupted*, with no exit code made up). A stop you asked for is never reported as a crash, whatever code the process returns.
- **Resource monitoring.** CPU as a percentage of one logical processor and resident memory, for the processes Agent Bridge started and their descendants: the session's job object on Windows, its process session on Linux, its process group and descendants on macOS. Processes are matched by id and start time, so a reused process id never adds another program's time. Figures that cannot be measured are shown as such, never as zero. Sampling every 2 seconds while someone looks, every 10 seconds otherwise; can be turned off. See [docs/resource-monitoring.md](docs/resource-monitoring.md).
- **Activity** (`Ctrl+Alt+Y`): a timeline of 21 kinds of typed events (process, terminal, resources, Git, supervision), recorded by the daemon with or without a window open, kept across restarts, filtered by category, severity, session and text, paged, and exported as JSON or CSV (cells a spreadsheet would read as formulas are escaped). A window that reconnects reads what it missed by sequence, without duplicates. Git changes name the working tree, never a session or an agent. See [docs/supervision-events.md](docs/supervision-events.md).
- **Notifications.** A notification center behind a bell with the unread count, toasts in a window that is in view, and desktop notifications from the browser when you allow them and no window is in view (one tab shows them). Seven rules by default (unexpected exit or failed start, output nobody is viewing, a missing working tree, a failed Git operation on; silence, CPU and memory thresholds off), editable in **Settings → Supervision** with a scope and a cooldown, plus rules of your own. Rules only create notifications. The daemon creates one notification per event whatever the number of windows, and never twice for the same event. See [docs/notifications.md](docs/notifications.md).
- **Settings → Supervision**: silence threshold (30 seconds to 30 minutes, 5 minutes by default), resource measurement, desktop notifications, history kept 7, 14, 30 or 90 days, and the rules.
- Palette commands for every supervision action: show supervision, activity or terminals, show session details and execution history, filter sessions, refresh resource metrics, show notifications, mark all notifications read, export activity as JSON or CSV, open notification settings.
- REST routes under `/api/v1/supervision`, `/api/v1/notifications` and `/api/v1/notification-rules`; event stream messages `supervision_event`, `notification_created`, `notifications_changed` and `notification_rules_changed`; `supervision` in the preferences; `GET /api/v1/git/activity` with the counters of Git processes and shared reads.
- Tests for the 28 supervision scenarios (SUP-01 to SUP-28, listed in [docs/testing.md](docs/testing.md#supervision)), a 26-step end-to-end scenario in Chromium and Firefox with an accessibility audit of every supervision view, desktop notification permissions tested in the browser, runtime scenario S-12 (terminals while three clients read supervision without pause), Git scenario Q-08 (SHA-256, sparse checkout, `extensions.worktreeConfig`, partial clone and Git LFS repositories), and `scripts/real-agents.mjs --supervision`.

### Changed

- **Shared Git reads.** Identical status, diff, history, branch, commit and comparison requests share one Git process while it runs and reuse its result for a second (30 seconds for a history page); `?refresh=true` asks for a result read after the request; a change seen by the repository monitor makes earlier results stale at once. Git processes are admitted by class (at most 8, of which 6 reads and 3 background reads), so the panel's periodic refresh and supervision never take the place of a read you asked for or of an operation. In S-11, three clients reading Git without pause now start 0.56 to 0.80 Git processes per read instead of 2.75 to 2.88.
- On Windows, a terminal burst while three clients read Git without pause takes 2.56 times as long as alone on the hosted runner, at the median of five runs (v0.3.0: 8.96 times).
- The database moves to schema 4 (runs, events, notifications and rules), after a copy named `agent-bridge.db.schema-3.<time>.backup`. Nothing existing changes.
- The faint text colour is slightly lighter, so secondary text reaches a contrast of 4.5:1 on every background.
- The Runtime qualification workflow compares performance with v0.3.0, and the installer tests update from v0.3.0 and v0.2.3 and check the migration to schema 4 at the first start. Short runtime runs take the daemon's starting handle count after one session warmed it up.

### Fixed

- On Windows, creating a working tree with a new branch in a folder you cannot write to left the new branch behind (v0.3.0 limitation L-08): the folder is now checked before Git runs, as on Linux and macOS, and Q-06 covers it on Windows.
- macOS browser shortcuts on `Cmd+Option` and combinations such as `Meta+Shift+N` were not recognised as reserved when assigning a shortcut.

### Known limitations

- The agent's own state (working, waiting for you, waiting for an approval) is unknown for every agent. The structured sources of Claude Code, Codex, OpenCode and Gemini CLI were studied; each needs a change to the agent's own configuration, and several send conversation content, so no adapter is shipped.
- *No output* means only that nothing was printed: a silent agent may be working, waiting for a model, or waiting for you.
- Resource figures cover the processes Agent Bridge started and their descendants on this computer; a process that leaves the session's job, session or process group is not counted. Resource histories are kept in memory only.
- Desktop notifications need a page of Agent Bridge open and the browser's permission; with no page open, notifications wait in the center.
- On Windows, Git reads made without pause still slow a terminal that prints heavily, less than in v0.3.0: 2.4 to 3.4 times as long on the hosted runner, against 4.9 to 9.2 times ([audit L-06](docs/v0.4.0-audit.md#known-limitations)).
- The daemon uses 0.4 to 2.4 MiB more memory than v0.3.0 with up to ten sessions, and creating, stopping and deleting a session takes 1.5 to 9.1 ms more at the median on Linux and macOS ([comparison](docs/runtime-qualification.md#v040-against-v030)).
- Real agents (Codex, Claude Code, OpenCode) were supervised on Windows only; Gemini CLI was not installed on the test machine.
- The limitations of v0.3.0 remain, apart from L-08: Agent Bridge does not watch every file of a working tree, Git runs the repository's hooks, a folder held open on Windows is left behind after removal, exFAT and FAT32 repositories need `safe.directory`, and the ConPTY limitations of v0.2.3.

## [0.3.0] - 2026-12-06

Git Integration. Give each agent its own Git working tree and branch, see what every working tree changed, and keep sessions, branches and folders consistent, without Agent Bridge ever committing, merging, pushing or deleting your work. Git 2.36 or later is needed for working trees; Agent Bridge uses the Git already installed and never downloads it. The database moves to schema 3 at the first start, after a backup; updating from v0.2.x keeps all data. See [docs/git-integration.md](docs/git-integration.md), [docs/migration-v0.3.0.md](docs/migration-v0.3.0.md) and the [audit](docs/v0.3.0-audit.md).

### Added

- **Working trees.** Create a working tree from a new branch, an existing branch or a commit (`git worktree add`), import one that already exists, switch its branch, locate it again after it moved, forget it, or remove one Agent Bridge created. Each working tree is *imported* (Agent Bridge never deletes it) or *managed* (created by Agent Bridge). New working trees go next to the repository in `<repository>.worktrees/<branch>`, or in a folder chosen in **Settings → Git**. Destinations inside `.git`, another working tree, a system folder or Agent Bridge's own folders, a folder that is not empty, or (on Linux and macOS) a folder you cannot write to, are refused before Git runs. See [docs/worktrees.md](docs/worktrees.md).
- **Safe removal.** A managed working tree is removed with `git worktree remove`, never `--force`, and only when no session runs in it and it has no staged, unstaged, untracked or ignored files, conflicts, unreachable commits, submodules or operation in progress. The dialog lists every blocker, **Check again** re-reads them, and the request carries the path and `HEAD` you confirmed. The branch and its commits are always kept.
- **Sessions in working trees.** A session starts in the working tree you choose and records it; the sidebar groups a project's sessions under their working tree, with its branch, and a stopped session can be restarted in another working tree. A working tree with a running session cannot be removed or switched.
- **Git panel** (`Ctrl+Alt+G`): the changes of the chosen working tree (staged, unstaged, untracked, conflicts, with line counts), unified and side-by-side diffs, branches and tags with the working tree each branch is checked out in, branch creation, history with paging that does not drift, commit details, and comparisons of two references from their common ancestor or directly. Thirteen Git commands in the command palette. See [docs/git-integration.md](docs/git-integration.md).
- **Keeping up with agents.** A session that writes files and goes quiet refreshes its working tree's status; Git's own files (`HEAD`, the index, references, the working tree list, merge and rebase markers) are watched for the working trees in use; the panel also refreshes every 30 seconds while visible, when the window comes back to the foreground and on demand. Events are coalesced, and a failing read backs off.
- **Operations, locks and recovery.** Creating, removing and switching are recorded operations with their own id (a repeated request with the same `operation_id` is not run twice), run under a repository lock and a working tree lock, and announced on the event stream. After a crash, an interrupted creation or removal is recognised from what Git reports; nothing is deleted, pruned, repaired or forced. See [docs/git-operations.md](docs/git-operations.md).
- REST routes for working trees, status, diffs, history, branches, commits, comparisons and operations, and the events `repository_updated`, `worktree_created`, `worktree_updated`, `worktree_removed`, `git_status_changed`, `git_operation_started`, `git_operation_finished` and `git_operation_failed`. `GET /api/v1/status` and `agent-bridge status` say whether Git supports working trees, and the status gives the number of Git processes running.
- `scripts/git-qualification.mjs`: paths with spaces, accents, CJK and decomposed Unicode, long paths, letter case, junctions and symbolic links, read-only folders, 1,000 branches with 20 working trees and 10 sessions in one repository, and timings on a 50,000-file, 10,000-commit repository, run on the five targets (and with Apple's Git on macOS) by the Runtime qualification workflow with the Git crate and daemon tests. Runtime scenario S-11 reads Git while a terminal prints heavily, and `scripts/measure.mjs --git-load` measures the daemon while an agent uses Git in its repository.
- `scripts/real-agents.mjs --worktrees --isolated` runs each real agent in its own working tree with a configuration folder of its own.

### Changed

- The database moves to schema 3 (repositories, working trees, Git operations, and the repository and working tree of projects and sessions), after a copy named `agent-bridge.db.schema-2.<time>.backup`. At every start, projects are linked to their repository and home working tree, and sessions to the working tree they ran in; nothing on disk changes.
- Git reads run with optional locks off, so they never rewrite the index of a repository an agent is using, without the environment variables that redirect Git, and with external diff, `textconv` and `core.fsmonitor` disabled. Every Git process runs at a lower priority than terminals (below normal on Windows, niceness 10 or more on Linux and macOS). See [docs/security.md](docs/security.md#git).
- The Runtime qualification workflow compares performance with v0.2.3, with and without an agent using Git, and the installer tests update from v0.2.3 and v0.2.2, check the migration at the first start, and check that v0.2.3 refuses an upgraded database without changing it.

### Fixed

- On Linux, a keystroke's echo or another small piece of terminal output could wait 40 ms for the browser to acknowledge the previous piece, because the daemon's connections delayed small writes; it showed in the 95th and 99th percentiles of keystroke latency of v0.2.3 and earlier. Connections now send at once (`TCP_NODELAY`).

### Known limitations

- Agent Bridge does not watch every file of a working tree. A change made outside Agent Bridge by a program that prints nothing in one of its sessions appears within 30 seconds while the page is visible, when the window comes back to the foreground, or on Refresh.
- Git runs the repository's hooks (`post-checkout`) when a working tree is created or switched, as it would in a terminal.
- On Windows, removing a working tree whose folder another program keeps open deletes its files and its Git registration but not the folder; the operation reports `removal_incomplete` and the working tree can be forgotten once the folder is deleted.
- On exFAT, FAT32 and some network drives, Git refuses repositories as owned by someone else until they are added to `safe.directory`; Agent Bridge reports them as unsafe and never changes that setting.
- On Windows, where a folder's permissions are not checked in advance, creating a working tree with a new branch in a folder you cannot write to fails after Git created the branch; the branch stays, and Agent Bridge does not delete it.
- On Windows, Git reads made without pause slow a terminal that prints heavily: in the qualification's worst case, three clients reading Git continuously made a burst of 100,000 lines take 4.9 to 9.6 times as long on a four-processor machine (1.8 to 3.2 times on Linux and macOS). Every line arrives, and with the interface's own reads and an agent using Git, terminal performance is that of v0.2.3.
- Agent Bridge does not commit, stage, merge, rebase, fetch, pull, push, stash or delete branches; use Git or your agent for those.
- Real agents (Codex, Claude Code, OpenCode) were run in working trees on Windows only, at their first-run screen; Gemini CLI was not installed on the test machine.
- The limitations of v0.2.3 remain, among them lines missing from the scrollback after resizing during heavy output on Windows (ConPTY).

## [0.2.3] - 2026-12-05

Runtime Reliability. Session activity now stays consistent between the API and the event stream, terminals no longer overload the processor when the browser draws WebGL in software, and the runtime can report its own progress. The database is unchanged; updating from v0.2.1 or v0.2.2 keeps all data. See [docs/runtime-qualification.md](docs/runtime-qualification.md) and the [audit](docs/v0.2.3-audit.md).

### Added

- **Runtime diagnostics.** `GET /api/v1/sessions/{id}/diagnostics` returns counters of a running session's PTY, terminal state and transport: reads, bytes, waiting and ingest times, snapshots, frames, resyncs, clients. In the web interface, `window.agentBridgeTerminals()` returns each terminal's renderer, phase and connection counters. Debug log lines for viewers and the unread flag are turned on with `AGENT_BRIDGE_LOG=info,bridge_core=debug,bridge_daemon=debug`. None of them holds terminal content, input or credentials, and nothing is sent anywhere.
- **Runtime qualification.** `scripts/runtime-qualification.mjs` runs ten terminal scenarios (bursts of up to one million lines, concurrent sessions, hidden and absent viewers, reloads, stalled clients, reconnection storms, resizes, typing during output, memory) and checks every line of the history and every client's screen. A manual workflow repeats it on the five targets with the activity, reload, resize and installer-stub tests, and compares performance with the previous release.
- `scripts/measure.mjs` measures memory per session count, reconnection, full snapshots, bursts with a stalled client and restoration during a burst; `scripts/compare-measurements.mjs` compares two builds and flags differences above 10%.

### Changed

- Terminals use xterm.js's DOM renderer when WebGL runs on the processor (SwiftShader, llvmpipe and other software renderers, as in virtual machines, remote desktops and headless browsers). On a Windows runner without GPU, a 100,000-line burst took 8.1–17 s to draw with WebGL and 2.8–3.4 s with the DOM renderer. Browsers with hardware acceleration keep WebGL.

### Fixed

- A window could keep a session marked unread after it had been read. Session views (responses, `session_updated`, the session list) reported the unread flag before its change was announced, and a change undone within the 250 ms the announcer waits was never announced, so nothing corrected the window. Session views now report the value last announced. Seen as an intermittent end-to-end failure, 16 times in 60 runs on Linux; none in 240 runs on four platforms with the fix. v0.2.1 and v0.2.2 have this fault.
- When nothing read its output any more (`curl ... | sh | head`) and `SIGPIPE` was ignored, as on CI runners, the Linux and macOS installer could leave its lock on the shell startup files behind; the next installer or uninstaller then left the startup files alone and asked for the lock to be removed by hand. bash 3.2, the `/bin/sh` of macOS, kept the text it had failed to write and added it to the lock's record, so the installer no longer recognized its own lock. After a failed write, the installers and uninstallers now send their output to `/dev/null`. Found by the check that installs the published v0.2.2 on macOS Intel. The one-line commands download the scripts from `main`, so they include this fix; the v0.2.2 archives are unchanged.
- When a new session printed before the daemon started watching it, no `session_activity` event announced its unread output. The session's own state in the API usually showed it unread, but a client that relied on the events could show it as read until its next change. Seen as an intermittent failure of a daemon test: it failed 34 times in 240 on a busy Linux runner, and none with the fix. The same code is in v0.2.1 and v0.2.2.
- The stand-in binary of the macOS installer interruption tests could miss `SIGINT` under bash 3.2, so the tests waited until their timeout. It now traps `SIGINT` before its barrier and waits for its commands with the `wait` builtin. The real installers were not affected and are unchanged.
- Test fixes: the end-to-end scenario no longer counts its own screen reads as a viewer, the screen-reading helper waits for its socket to open before its timer starts, and on Linux and macOS the replaying fixture redraws on every `SIGWINCH`, so it no longer misses a size that lasts less than its 50 ms check.

### Known limitations

- On Windows, resizing a terminal while a program prints at full speed can drop a few lines from the scrollback, because ConPTY repaints over lines it has already sent. The screen is right, and the daemon delivers every byte ConPTY writes.

## [0.2.2] - 2026-12-05

Installer Hardening. The installers and uninstallers no longer get in each other's way, recover from interruptions, and never delete the only copy of a working binary. Agent Bridge itself is unchanged; updating from v0.2.0 or v0.2.1 keeps all data. See [docs/installer-transactions.md](docs/installer-transactions.md) and the [audit](docs/v0.2.2-audit.md).

### Added

- **Recovery of interrupted updates.** A binary replacement is recorded in a small journal (`.agent-bridge-install.journal`) before anything is changed. If an installer is killed or the computer stops, the next installer or uninstaller finishes or undoes it first, checking each file's SHA-256 against the journal, and says `Restored Agent Bridge 0.2.1, left by an interrupted installation.` When the files do not match, it changes nothing and points to [manual recovery](docs/installer-transactions.md#manual-recovery).
- **Build provenance attestations** for every release archive and `SHA256SUMS`, made by the release workflow after the release candidate passes its tests. `gh attestation verify <archive> --repo OmegaMc1331/agent-bridge` checks them; the installers do not need the GitHub CLI. They are not code signatures.
- Installer test suites for two operations at once, recovery, real interruptions (`Ctrl+C` in Windows PowerShell 5.1 and PowerShell 7, `SIGINT`, `SIGTERM`, `SIGHUP`, forced termination) at each step, real updates from v0.2.0 and v0.2.1 with projects, profiles, sessions, layouts and preferences checked, and the contract shared by the four scripts. See [docs/testing.md](docs/testing.md#installers).

### Changed

- **One operation per install directory.** Installation, update, uninstallation and recovery all take the same lock, inside the install directory, before they read what is installed; a second one stops with `another installer or uninstaller is working on ...`. Every spelling of the directory (symbolic links, junctions, `..`, letter case on Windows) leads to the same lock.
- **Stale locks.** On Linux and macOS a lock records its owner's process, start time, machine and boot, and is taken over only when that process is provably gone; a reused process number is recognized. A lock that cannot be identified is never removed: the installer says how to remove it.
- The installed version is read again once the lock is held, so an installer never acts on what it saw before another one finished.
- An Agent Bridge started during an update, after the installer's last check, is reported instead of going unnoticed: it keeps running the previous version until you restart it. On Windows, the backup it runs from is kept, with the journal, until a later installer or uninstaller can delete it.
- Installers and uninstallers working on different directories take turns on the shell startup files and the user `PATH`, so no line or entry is lost.
- An interrupted PowerShell installer or uninstaller exits with code 130 after cleaning up, instead of 0. A binary checked by the PowerShell installer no longer delays `Ctrl+C`.
- SemVer: the installers accept and order pre-release versions as SemVer 2.0.0 does, and refuse leading zeros, build metadata and versions longer than 64 characters.
- Release metadata is read strictly: a property must appear exactly once with the expected type, so a draft or pre-release flag cannot be misread.
- CI and the release workflow run every installer suite, on Linux ARM64 and on an Intel Mac (`macos-15-intel`) as well, with a shell under Rosetta on Apple silicon and a full file system on Linux; the macOS Intel build is run natively before publication.

### Fixed

- An uninstaller took no lock: started during an installation or update, it deleted the installer's temporary new binary and the backup of the previous version (`.agent-bridge.old`, `agent-bridge.exe.old`) whatever their state, and could remove the binary being installed. v0.2.1 has this fault.
- On Linux and macOS, the installer decided what to do from the installed version it read before taking its lock, so a decision could rest on a version another installer had just replaced. v0.2.1 has this fault.
- An installer could delete the backup of the previous version when it was the only working copy: on Windows when the installed binary was damaged, on Linux and macOS when the binary was missing and the new installation then failed. v0.2.1 has this fault.
- On Linux and macOS, a lock whose process number had been reused by another program blocked installations while that program ran, and a lock whose process belonged to another user was taken over as if it had ended. v0.2.1 has this fault.
- Two installers adding their directory to the user `PATH` or to a startup file at the same time could lose one of the changes. v0.2.1 has this fault.
- A binary that printed the expected version but exited with an error was accepted as installed. v0.2.1 has this fault.
- On Ubuntu 25.10 and later, two installers started at the same moment could both take the lock and change the same files, because the lock relied on `mkdir`, and the `mkdir` of uutils coreutils can report success to both. The lock is now held by whoever creates its owner file, an exclusive creation made by the shell. v0.2.1 has this fault.
- With zsh 5.8 as `sh` (the zsh of Ubuntu 22.04), `Ctrl+C` while the installer read the release or made its last running check, or while the uninstaller checked the binary, could end the run with an unrelated error (`could not reach GitHub`, `could not tell whether Agent Bridge is running`) and exit code 1 instead of 130: in zsh 5.8, `exit` in a trap takes effect only when the interrupted function returns, and the rest of that function reported the error first. The same code is in v0.2.1.
- On Windows, a user `PATH` that could not be changed made the installer end with an error although Agent Bridge had been installed. It now says so in a note and tells you what to add. v0.2.1 has this fault.

## [0.2.1] - 2026-12-01

Installation & Distribution. Agent Bridge installs, updates and uninstalls with one command, without Rust, Node.js or a clone of the repository. Updating from v0.2.0 changes nothing in the database.

### Added

- **One-command installation.** `irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 | iex` on Windows (Windows PowerShell 5.1 and PowerShell 7) and `curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh` on Linux and macOS (any POSIX `sh`). The installer detects the system and processor (including Rosetta on Apple silicon), reads the latest stable release from GitHub Releases, downloads the matching archive and `SHA256SUMS` of that release over HTTPS, refuses to install on a missing, ambiguous, malformed or mismatched checksum, checks the archive for paths outside its folder and links, runs the new binary before installing it, and installs into `%LOCALAPPDATA%\AgentBridge\bin` or `~/.local/bin` without administrator rights. See [docs/installation.md](docs/installation.md).
- **PATH set up once.** The Windows installer adds its directory to the user `PATH` (never the system one) and to the current session; the Linux and macOS installer adds one marked line to the startup file of bash, zsh, fish or `sh`, and prints the command for the current terminal.
- **Updates by running the command again.** Versions are compared by SemVer: the same version is left alone, an older one is replaced, a newer one is never replaced unless you ask for an older version and confirm it (`--allow-downgrade`). The previous binary is kept until the new one has started, and put back if it does not.
- **No update under a running Agent Bridge.** The installers ask the installed binary for its status and look for a process running it, refuse to continue while Agent Bridge runs, and print the command to stop it. They never stop Agent Bridge or its sessions themselves.
- **Uninstallers** (`uninstall.ps1`, `uninstall.sh`) that remove the binary and the `PATH` change the installer made, and keep projects, sessions, the workspace, settings and logs.
- Options: `--version`, `--install-dir`, `--no-modify-path`, `--allow-downgrade`, `--non-interactive`, `--verbose`, `--help` (`-Version`, `-InstallDir` and so on in PowerShell), also settable through `AGENT_BRIDGE_INSTALL_*` environment variables for `irm | iex`.
- Installer tests: a local GitHub stand-in serves real and deliberately broken releases (bad, missing and duplicated checksums, damaged archives, path traversal, links, HTTP errors, rate limits, interrupted downloads) to both installers, which also update the published v0.2.0 to the release candidate and check that user data is unchanged. See [docs/testing.md](docs/testing.md#installers).

### Changed

- The release workflow runs the installer tests against the archives it has just built, on Windows x64, Linux x64, Linux ARM64 and macOS on Apple silicon, before it publishes anything, and installs the published release with the one-line commands once it is out. CI runs them on every change, with dash, bash, ksh, BusyBox and zsh, Windows PowerShell 5.1 and PowerShell 7, and lints the scripts with ShellCheck and PSScriptAnalyzer.
- The README leads with the one-command installation; manual installation stays documented.

### Fixed

- A workspace change could be lost when the page was reloaded or closed while its save was being sent: the browser cancelled the request, and only a save still waiting to be sent was handed over as the page left. A save in progress is now sent again as the page leaves. v0.1.0 and v0.2.0 have this fault.

## [0.2.0] - 2026-12-01

Workspace Experience. Upgrading from v0.1.0 is automatic and keeps every project, profile and session; see [docs/migration-v0.2.0.md](docs/migration-v0.2.0.md).

### Added

- **Tabs and groups.** Sessions open as tabs inside up to eight groups, split side by side or one above the other, resized by dragging a divider. Tabs move by drag and drop, from their menu or with the keyboard; dropping a tab near the edge of a group splits it. A group can be maximized and restored. Single, Split and Quad remain as presets that rearrange the tabs without closing any. Closing a tab or a group never stops a session. See [docs/workspace.md](docs/workspace.md).
- **Command palette** (`Ctrl+Shift+P`, `Cmd+Shift+P` on macOS) listing every command, open session and saved layout, with deterministic fuzzy matching. Unavailable commands say why.
- **Keyboard shortcuts** for tabs, groups, layouts, search and the palette, chosen so terminal programs keep `Ctrl`, `Alt` and `AltGr` keys, and customizable in the settings. See [docs/keyboard-shortcuts.md](docs/keyboard-shortcuts.md).
- **Find in terminal** (`Ctrl+Shift+F`) with case, whole-word and regular-expression options. It runs in the page; the search text never reaches the daemon or the agent.
- **Export output** of one session as plain text or text with colours, for the screen or everything kept, rendered by the daemon and saved through the browser's download.
- **New output indicators**: a dot on the tab and in the sidebar when a session produced output that no window showed. The daemon tracks it from output offsets and from each view's visibility.
- **Saved layouts**: save, rename, delete and reopen named arrangements of groups and tabs, from a dialog or the palette. Opening a layout never starts or stops a session; deleted sessions are left out with a notice.
- **Sidebar** search, favorite projects, the five most recent sessions, and drag and drop ordering of projects and sessions, stored by the daemon.
- **Terminal preferences**: theme (six), font family, size, line height, letter spacing, cursor, scrollback (2,000 to 25,000 lines) and the stop confirmation, applied to open terminals at once and shared by every window. See [docs/terminal-preferences.md](docs/terminal-preferences.md).
- API: `/api/v1/preferences`, `/api/v1/layouts`, project and session ordering, favorites, `/sessions/{id}/seen`, `/sessions/{id}/export`, `/agents/{id}/environment`, and the `visibility` terminal message. See [docs/terminal-protocol.md](docs/terminal-protocol.md).
- End-to-end tests for the 25 acceptance steps of this release, reconnects during output, resizes and layout changes, resize counts, and the reconstruction of terminals after tab and group changes, maximize, repeated resizes, font changes, a larger scrollback and reconnects, compared with a terminal that never reconnected.

### Changed

- **Scrollback is enforced by the daemon** at the length chosen in the settings: the last 1,000 lines as terminal cells, older ones as styled text, at most about 8 MiB per session. The browser keeps the same number, so the history seen live is the history restored after a reload. v0.1.0 kept 2,000 lines in the daemon whatever the setting.
- Terminals of open tabs stay alive while hidden (up to six per window), so switching tabs no longer rebuilds the terminal and its connection.
- The workspace is stored with a revision. A save based on an older revision is refused with `409 Conflict` and the window loads the newer workspace, so two windows no longer overwrite each other silently. Preferences moved out of the workspace into their own resource, changed with merge patches.
- Profile environment variable **values are write-only in the API**: listings, session launch configurations, events and debug logs carry the names only; `GET /api/v1/agents/{id}/environment` returns the values for the profile editor, which shows them as password fields. A `null` value when saving a profile keeps the stored value. Values are still stored unencrypted in the local database, as before, and the editor says so.
- Only the controlling view of a session resizes it, only while on screen, only when the size changed, and once at the end of a divider drag instead of continuously. Switching tabs and restoring a maximized group send no resize. This reduces how often MSYS2 programs on Windows can lose the first key after a resize; see [docs/platform-support.md](docs/platform-support.md#windows).
- A view on screen takes control from a hidden controller, and a view is reported hidden only after 300 ms, so remounting during a layout change never hands control to another window.
- The database is upgraded by migration 2 after a full backup (`agent-bridge.db.schema-1.<time>.backup`).

### Fixed

- Up to 3,000 lines seen live could be missing after a reload, because the daemon kept 2,000 lines while the browser kept 5,000.
- After a reload or a reconnect, 24-bit colours (used by OpenCode and other agents) were shown with one channel shifted: white became yellow. Snapshots wrote them in a colon form that xterm.js reads differently; they are now written with semicolons, and a fidelity recording of 24-bit colours covers it.
- After a reload or a reconnect, text drawn faint right after bold text (or the other way round), as Codex does, was shown both bold and faint, and a reconnect in the middle of a synchronized update lost that mode. Snapshots now clear the intensity before setting it and restore synchronized output; a fidelity recording covers both.
- Fitting a terminal could give a size one column off depending on the size it had before, because xterm.js reports a cell width rounded to the terminal's current width. Opening a terminal or maximizing a group could then be followed by another resize at the next tab switch (seen in Firefox on Windows). Sizes are now computed from the unrounded cell size, and a terminal is fitted again after it applies a resize or changes renderer.
- When a terminal grew taller, the lines xterm.js and the daemon pulled back from the scrollback were overwritten by ConPTY's repaint. Both now add the rows below the screen, as ConPTY does, and the browser writes them before any output that follows the resize.
- The README said both that sessions end with a crashed daemon and that, on Unix, an agent ignoring `SIGHUP` can outlive it. The documentation now describes exactly what can survive a crash on Linux and macOS, how to find it, and why no PID saved before the crash is ever used to kill a process.

## [0.1.0] - 2026-11-30

First release.

### Added

- `agent-bridge` command line: starts a single background instance when needed, waits until it is ready and opens the workspace; `start`, `stop` (asks before stopping running sessions, `--yes` to skip), `status` (`--json`) and `open`; `--port`, `--foreground`, `--no-browser`. A running instance is never moved to another port, and a port held by another program is reported, not taken.
- Background daemon with an exclusive lock, a discovery file, stale-instance detection and a readiness handshake.
- Agent profiles with command validation and `PATH` resolution; built-in profiles for Codex, Claude Code, OpenCode and Gemini CLI with no added arguments; custom profiles with arguments and environment variables; safe launching of Windows `.cmd` and `.bat` scripts.
- Sessions in real pseudo-terminals (ConPTY with Job Objects on Windows, Unix PTYs with process-group signalling): create, rename, stop, restart and delete; launch configuration snapshots; states `starting`, `running`, `stopping`, `exited`, `failed` and `interrupted`; clean-up of whole process trees; sessions interrupted by a crash are never relaunched automatically.
- Terminal streaming over WebSocket with absolute output offsets, full-state snapshots for attaching and reconnecting, bounded memory per session, per-client flow control and browser-side backpressure.
- One controlling tab per session with explicit control transfer; view-only tabs; terminal queries answered while no tab is attached.
- Projects from local Git repositories or clones, with branch, remote and status; no automatic pull, fetch or reset; removing a project keeps its files.
- Web workspace with Single, Split and Quad layouts, resizable panes, project sidebar, settings (terminal appearance, agents, about) and a screen for every state (signed out, connecting, stopped, unreachable, empty, failed, exited, interrupted). The workspace layout is saved in SQLite.
- Security: loopback-only listener, CLI token and single-use launch codes exchanged for hashed browser tokens, Host and Origin checks, no CORS, strict Content Security Policy and security headers, request and message size limits, terminal traffic never logged.
- Documentation: architecture, agent profiles, session lifecycle, terminal protocol and REST API, security, platform support, testing and performance.
- Test suites: Rust unit and integration tests, web unit tests, Playwright end-to-end tests in Chromium and Firefox, terminal fidelity checks against recordings of real programs, a real-agent check and performance measurements.

[Unreleased]: https://github.com/OmegaMc1331/agent-bridge/compare/v1.0.1...HEAD
[1.0.1]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.1
[1.0.0]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0
[1.0.0-rc.4]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.4
[1.0.0-rc.3]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.3
[1.0.0-rc.2]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.2
[1.0.0-rc.1]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.1
[0.5.1]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.5.1
[0.5.0]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.5.0
[0.4.0]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.4.0
[0.3.0]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.3.0
[0.2.3]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.2.3
[0.2.2]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.2.2
[0.2.1]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.2.1
[0.2.0]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.2.0
[0.1.0]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.1.0
