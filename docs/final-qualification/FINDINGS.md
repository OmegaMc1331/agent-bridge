# Final qualification findings

Every defect, limitation and surprise met during the final qualification, with its evidence. Severity: **Critical** (blocks a stable release), **High**, **Medium**, **Low**, **Info**. Type: **product** (Agent Bridge itself), **harness** (the qualification's own tools), **environment** (the machines), **agent** (a third-party agent's behaviour), **documentation**.

| ID | Severity | Type | Summary | Status |
|---|---|---|---|---|
| FQ-F01 | Low | harness | The SDK matrix failed every combination when run on a published release | Fixed in the harness |
| FQ-F02 | Low | harness | The interface check of native agents could not tell two projects apart | Fixed in the harness |
| FQ-F03 | Info | environment | Both earlier long local runs were stopped by the agent session that launched them, not by Agent Bridge | Explained; S-16 BLOCKED |
| FQ-F04 | Info | agent | Claude Code 2.1.346 selects "No, exit" first on its folder trust question | Handled by the harness |
| FQ-F05 | Low | harness | The real-agent harness's terminal views sent no heartbeat and were disconnected after 120 seconds, as the protocol says | Fixed in the harness |
| FQ-F06 | Medium | product or agent, open | Once, Claude Code 2.1.346 reported the Agent Bridge `Stop` hook as failed, and no `turn_completed` arrived for that turn | Open: one in 19 turns with tools, not reproduced in the 18 with a hook log; cause unknown; documented |
| FQ-F07 | Low | harness | The renderer scenarios deleted running sessions and named sessions that were prefixes of others | Fixed in the test |
| FQ-F08 | Low | documentation | An interrupted Claude Code turn leaves the state "turn running"; the documentation did not say so | Documented in agent-integrations.md |
| FQ-F09 | Medium | adapter (Codex) | A Codex turn that ends in an error is reported as `turn_completed`; the documentation says such a turn reports nothing | Open; documented |
| FQ-F10 | Low | documentation | An OpenCode answer interrupted with Esc is shown as "Turn failed" | Documented in agent-integrations.md |
| FQ-F11 | Low | harness | The N-07 repetitions ran as one Playwright run with `--repeat-each`, which the reconstruction scenarios do not support | Fixed in the harness |
| FQ-F12 | Low | harness | The renderer test read terminal text from the page when WebGL drew it into a canvas | Fixed in the test |
| FQ-F13 | Medium | web interface (accessibility) | A terminal's tab shows no focus indicator when reached with the keyboard; four other controls use the same classes | Open; product frozen |
| FQ-F14 | — | harness (withdrawn) | Four yanked crate versions were attributed to the release's `Cargo.lock`; they are in the lock file of `cargo-audit`, the tool the audit job installs | Withdrawn: the release's lock file is clean |
| FQ-F15 | Low | harness | The renderer test of N-12 had the configuration's 90 seconds for all its rounds, which the macOS Apple silicon runner needs more than | Fixed in the test |
| FQ-F16 | High | web interface (WebKit on macOS) | N-07 reproduced: a tmux view moved to another group shows an earlier screen though it received every byte: 12 of 129 moves on macOS Apple silicon, 42 of 129 on Intel, none on Linux in any engine | Open; product frozen |
| FQ-F17 | Medium | product or harness, open | S-15 on macOS Intel: 3 Git processes counted at the one sample after the idle period | Open: not seen again in a second run (0); cause not established |
| FQ-F18 | Low | web interface (WebKit) | WebKit logs WebGL errors when the interface uses more WebGL contexts than WebKit keeps, and when it releases contexts WebKit already took back | Open; product frozen |
| FQ-F19 | Low | harness | The Safari check read WebDriver element references under a mistyped key, then read a session's size from fields the API does not have | Fixed in the script |
| FQ-F20 | Low | web interface (WebKit), open | Once in 30 runs, the terminal search's count stayed empty for 15 seconds where "No results" was expected | Open; seen once |

## FQ-F01: the SDK matrix failed every combination on a published release

- **Where:** Runtime qualification [49043140755](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49043140755), jobs "Published SDKs against the releases" on Ubuntu and Windows.
- **What:** all twelve combinations failed their first check, the SDK v0.5.1 against the daemon v0.5.1 included, which passed in run [48965304520](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48965304520). The second check (a token limited to a project) passed everywhere.
- **Cause:** `examples/sdk-consumers/check.mjs` type-checks the TypeScript consumer with the compiler in `sdk/typescript/node_modules`. Only the step that packages a candidate's SDKs installed it, and that step is skipped when a published release is tested (`release` input, added for this qualification).
- **Fix:** the job installs the compiler in a step of its own (`2b1b509`). No product file changed.
- **Re-run:** [49044319186](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49044319186): all twelve combinations as expected on Ubuntu and Windows ([PUBLIC-CONTRACT-FREEZE.md](PUBLIC-CONTRACT-FREEZE.md#sdk-compatibility)).

## FQ-F02: the interface check could not tell two projects apart

- **Where:** Native agents [49043471035](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49043471035), every target, step "Each agent through the interface".
- **What:** `scripts/agent-browser-check.mjs` looked for the button "New session in repo"; the working tree it creates, `repo-second`, shows as a group of its own whose button is "New session in repo-second", and Playwright's name match is a substring match, so the locator found two buttons and stopped.
- **Fix:** the name is matched exactly (`f7a0161`). No product file changed.
- **Re-run:** [49044760039](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49044760039).

## FQ-F03: the earlier long local runs were stopped by their launcher

- **What:** both earlier attempts at a long continuous run on the local machine ended early. Their last samples show the daemon steady (82.6 MB resident, 81.6 MB private at 7,408 s) and no error from Agent Bridge or the harness: the background shell of the agent session that launched them was stopped because the machine was low on memory, while that session was idle.
- **Why the machine was low on memory:** it is the maintainer's everyday laptop, 15.6 GiB, shared with a browser, a music player, a chat client and the maintainer's own agent sessions; 2.7 GiB were free when this qualification started.
- **What it means:** nothing about Agent Bridge. It shows that a 24-hour run needs a machine of its own. See FQ-Q01 in [RESULTS.md](RESULTS.md).

## FQ-F04: Claude Code selects "No, exit" first on its trust question

- **What:** in a new folder, Claude Code 2.1.346 asks "Quick safety check: Is this a project you created or one you trust?" with **No, exit** selected and **Yes, I trust this folder and its repository** below it. Pressing Enter without moving the selection exits.
- **Effect on Agent Bridge:** none; Agent Bridge passes keys through. A script that answers by pressing Enter would end the run instead of trusting the folder.
- **Handling:** `scripts/agent-turns.mjs` moves the selection onto the option it wants, checks that it is there, then presses Enter, and presses nothing when it cannot tell which option is selected.

## FQ-F05: the real-agent harness was disconnected for saying nothing

- **What:** in the first two local Claude Code runs, the screen the harness read stopped changing about two minutes after it attached, and what it typed afterwards had no effect, while the agent kept running.
- **Cause:** `scripts/agent-turns.mjs` opened the session's terminal socket like the web interface but sent nothing while it only read. The daemon disconnects a client that sends nothing for 120 seconds with close code `4001` ([terminal protocol, liveness](../terminal-protocol.md#liveness)); the web interface sends `ping` every 10 seconds. Agent Bridge did what its protocol says.
- **Fix:** the harness sends `ping` every 5 seconds and records how each of its sockets was closed. No product file changed.
- **Effect on the results:** the steps of those runs after the disconnection (an interruption typed into a closed socket, a terminal "reopened" against a frozen copy) are not counted; the runs were made again.

## FQ-F06: a Claude Code turn without `turn_completed`

- **What:** in the second local run (Claude Code 2.1.346, the published v1.0.0-rc.2 binary, a synthetic repository), the task wrote `qualification.txt` with the expected content, and Claude Code then showed "Ran 1 stop hook — Stop hook failed — No stderr output". The only `Stop` hook in that session was Agent Bridge's (`agent-bridge adapter hook claude-code`; the user's settings have no hooks and the one plugin enabled declares none). Agent Bridge recorded `agent_turn_started`, then about a minute later `agent_input_requested` from Claude Code's idle notification, and no `agent_turn_completed`; the state shown was "waiting for input".
- **What it was not:** the hook command itself, run by hand with a `Stop` input, exits with 0 and prints nothing in 0.2 s when Agent Bridge answers and in 2.2 s when it does not (it gives up after two seconds), as its contract says.
- **Reproduction attempts:** nine further turns with Claude Code's hook log turned on (`--debug=hooks --debug-file`, for that session only, into the test's folder): one tool-less reply, the same file task six times (one of them inside a complete run with an interruption, a second run and the adapter turned off), and twice with no terminal client attached while the turn ended (the condition of run 2, whose harness view had been disconnected, FQ-F05). All nine delivered `agent_turn_completed`; every Agent Bridge hook, `Stop` included, "finished with status 0" in 120 to 740 ms.
- **Ten more, one after the other** (each a new session and run, the same file task, hook log on): all ten wrote exactly the file and delivered `agent_turn_started` then `agent_turn_completed`; every hook finished with status 0 in 119 to 1,132 ms, the `Stop` hook in 156 to 384 ms; Claude Code's settings byte for byte the same after each.
- **Status:** one failure in 19 turns that used tools, not reproduced in the 18 with a log; cause not established. No failure in 18 bounds its rate only loosely (below about one in six at 95 % confidence); it is rare, not shown to be absent. Run 2 had no hook log, so whether Claude Code stopped the hook (its 10-second limit), could not start it, or reported something else as a failure is unknown. The hook cannot exit with anything but 0 by construction (`crates/bridge-cli/src/main.rs`), and a lost `turn_completed` leaves the state at the previous event, never at a success that did not happen. The Claude Code adapter is documented as stable; a turn end that is occasionally not reported is a reliability limit to document, and to understand before 1.0.0.

## FQ-F07: the renderer scenarios' own mistakes

- **What:** the first run of `web/e2e/renderer.spec.ts` (Browser engines [49045844406](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49045844406), Firefox on Linux) stopped at its first clean-up: it deleted a running session, which the API refuses with `409 session_active`, as documented. Its session names were also prefixes of one another ("round 1", "round 10"), so a click could pick the wrong one.
- **Fix:** sessions are stopped, then deleted; names are numbered with two digits.

## FQ-F08: an interrupted Claude Code turn stays "turn running"

- **What:** in run 3, a turn interrupted with Esc six seconds in gave `agent_turn_started` and nothing more: the state shown stayed "turn running", from the adapter, for that run. Claude Code runs no hook when the user interrupts a turn (its `Stop` hook runs when the agent finishes responding, not on an interruption), so the adapter has nothing to report.
- **Effect:** the state is behind until the next event (a new prompt, an idle notification, the end of the run), or marked stale after 15 minutes ([adapter protocol, freshness](../adapter-protocol.md)). It is never shown as completed.
- **Done:** said in the Claude Code section of [agent-integrations.md](../agent-integrations.md#claude-code).

## FQ-F09: a Codex turn that fails is reported as completed

- **What:** Codex CLI 0.175.0 runs its `notify` program (`agent-turn-complete`) when a turn ends in an error, and the Codex adapter turns every such notification into `turn_completed`. Seen twice on Windows 11 with the published rc.2 binary: the model set in the qualification machine's `config.toml` is refused for a ChatGPT account ("The '…' model is not supported when using Codex with a ChatGPT account"), Codex showed the error, and `agent_turn_completed` arrived 3.8 seconds after the prompt; the state shown became "Turn completed", from the adapter. A shell command run with `!` reported nothing (8 seconds watched, twice), so the report was the failed turn's.
- **Against the contract:** the [adapter protocol](../adapter-protocol.md#agent-state) says `turn_completed` means the agent finished answering and has a separate `turn_failed`; [agent-integrations.md](../agent-integrations.md#codex-cli) says "an interrupted or refused turn runs no `notify`". An interrupted turn indeed reported nothing (run 2 below); a turn refused by the model reported a completion.
- **Effect:** a failed Codex turn looks like a finished one in the supervision view and the notifications. The terminal shows the error. Nothing is lost or run.
- **Not fixed:** the product is frozen in this phase. The notification Codex sends carries the last assistant message, which may tell the two apart; that is for a later version to establish, with a test. Codex stays Experimental.

## FQ-F10: an interrupted OpenCode answer is shown as a failed turn

- **What:** with OpenCode 1.19.4 answering with a real model, Esc twice interrupted the answer ("interrupted" on screen) and the plugin reported `agent_turn_failed` 8.4 seconds after the prompt: OpenCode sends `session.error` for an aborted answer, which the plugin maps to `turn_failed`. In the v0.5.1 qualification, an interruption while OpenCode waited for a refused model sent `session.idle` only.
- **Effect:** the state shown is "Turn failed" after an interruption by the user. It is never shown as completed, which is what the adapter promises; the name is not exact.
- **Done:** said in the OpenCode section of [agent-integrations.md](../agent-integrations.md#opencode).

## FQ-F11: the N-07 repetitions were not repetitions

- **Where:** Browser engines [49045844406](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49045844406), job "N-07, tmux view after a move (macos-latest, WebKit)".
- **What:** `scripts/engine-runs.sh` ran `e2e/reconstruction.spec.ts` with `--repeat-each 10`, ten times. The scenarios set up their repository once per run, in `beforeAll`; a repeated test started a second set-up in the same folder, whose first commit failed ("Command failed: git … commit"), so 90 of 100 runs failed before any terminal was opened, and the other scenarios were skipped. Nothing about N-07 was measured.
- **Fix:** one Playwright run per repetition (`cfe4992`). No product file changed.
- **Re-run:** [49048034817](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49048034817).

## FQ-F12: the renderer test read text that WebGL draws into a canvas

- **Where:** Browser engines [49046996940](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49046996940), job "N-12, drawing without WebGL (ubuntu-latest, chromium)".
- **What:** "many terminals at once" looked for the typed line in the page's text. Chromium on that runner gave the page a working WebGL 2 context, so the terminals were drawn with WebGL, into a canvas, and the page held no text: the line had reached the program (the daemon's screen had it), the test could not see it. The first test, where the context is lost and the DOM draws, passed with 20 losses.
- **Fix:** with WebGL, the test checks that the canvas is drawn at the terminal's size and that the line reached the program; with the DOM, the page's text as before (`491a20e`). No product file changed.
- **Re-run:** [49049656470](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49049656470).

## FQ-F13: no visible focus on a terminal's tab

- **Where:** `web/e2e/keyboard.spec.ts` (FQ-Q08), Chromium and Firefox on Windows 11, published rc.2 binary.
- **What:** walking the interface with Tab from its first control reached 24 controls; every one but the tab of the open terminal showed that it had the focus (an outline or a ring). The tab is focused (`:focus-visible` applies: its outline is 2 px wide) but its outline style is `none`. Its classes are `outline-none focus-visible:outline-2 …`: in Tailwind CSS 4 (the version used), `outline-none` sets the outline style to `none` through the variable `focus-visible:outline-2` reads, so the focus outline never appears.
- **Same classes elsewhere** (not measured, the walk does not reach them): the rows of the supervision table (`SupervisionView.tsx`), the entries of the folder browser (`DirectoryBrowser.tsx`) and two lists of the Git panel (`git/Views.tsx`).
- **Effect:** a person using the keyboard cannot see which tab, row or entry has the focus there (WCAG 2.4.7, Focus Visible). Everything still works with the keyboard; the dialogs, the sidebar and the buttons show their focus.
- **Not fixed:** the product is frozen in this phase. The change is `outline-hidden` instead of `outline-none` on those five elements, with the walk-through as its test.

## FQ-F14: yanked crate versions, withdrawn

- **What was recorded first:** the "Dependency audit" job of CI on `main` (job 150885461870) printed that `serde`, `serde_core` and `serde_derive` 1.0.229 and `pin-project-lite` 0.2.17 are yanked; this report attributed them to the release's `Cargo.lock`.
- **What it was:** the warnings come from the job's first step, `cargo install cargo-audit --locked`, which builds `cargo-audit` from its own lock file. The release's `Cargo.lock` pins `serde` 1.0.230 and `pin-project-lite` 0.2.19, the same at `v1.0.0-rc.1` and `v1.0.0-rc.2`; it moved off `serde` 1.0.229 before v1.0.0-rc.1 (N-01 of the [v1.0.0-rc.1 audit](../v1.0.0-rc.1-audit.md#summary-of-findings)). `cargo audit` of the release's lock file (1,641 advisories, 259 crates) found no vulnerability and reported no yanked crate.
- **Withdrawn.** Nothing to fix in the product.

## FQ-F15: the renderer test ran out of time on macOS Apple silicon

- **Where:** "Browser engines" run [49049656470](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49049656470), `e2e/renderer.spec.ts`, macOS Apple silicon, Chromium, Firefox and WebKit.
- **What:** each browser was given a working WebGL 2 context there. Each round (a session started, opened, its WebGL context lost, typed into, removed) took 4.5 to 5 seconds, so 20 rounds needed about 95 seconds, more than the 90 seconds Playwright's configuration gives a test. Chromium and WebKit passed 18 rounds (WebGL, then the DOM after the loss) and were stopped in the 19th while the terminal was still changing renderer; Firefox passed all 20 and was stopped as it finished. The two later tests did not run (the file runs in series).
- **Fixed** in the test: each of the two long tests gets 30 seconds plus 15 seconds per round or terminal. Run again on macOS.

## FQ-F16: N-07 reproduced, a moved terminal view behind in WebKit

- **Where:** "Browser engines" run [49048034817](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49048034817), job "N-07, tmux view after a move (macos-latest, WebKit)": `e2e/reconstruction.spec.ts`, one Playwright run per repetition, Playwright's WebKit, the published rc.2 binary for macOS Apple silicon.
- **What:** in 12 of 100 runs (5, 22, 44, 50, 53, 58, 62, 79, 89, 96, 97, 98), after the tab of a full-screen program (a recording of tmux, two panes printing counters) was moved to the second group, its view never matched a terminal that had stayed connected: 23 rows differ, each pane two counts behind (`pane-one 53 │ pane-two 38` against `pane-one 55 │ pane-two 40`), at the same size (69×45), with no scrollback and no row offset that explains it, for the 15 seconds the test waits. The twelve failures are identical to the row.
- **What it is not:** the daemon's screen is right: a new connection made at the moment of the failure received the live terminal's screen. The view believed itself up to date: one connection, one snapshot, 43 frames applied, stage `synchronized`, nothing waiting (`backlog` 0), no resynchronisation asked for. The view therefore lacks the last updates that followed its rebuild at the new size, in WebKit only so far; v1.0.0-rc.1 saw the same rows in four WebKit jobs on both Macs and never in Chromium or Firefox (N-07 of the [v1.0.0-rc.1 audit](../v1.0.0-rc.1-audit.md#summary-of-findings)).
- **Also seen:** in 2 other runs (26, 93), WebKit logged "Fetch API cannot load …/api/v1/workspace due to access control checks" when the test reloaded the page: WebKit's report of a request cut short by the reload.
- **Effect:** a person using WebKit (Safari is built on it) who moves a tab between groups can see a screen that is not the program's, missing its latest output; it stayed so for the 15 seconds the test watched, and whether it catches up when the program draws again was not measured. Nothing is lost in the daemon. The failure rate in this scenario was 12 of 129 moves on the hosted Apple silicon runner and 42 of 129 on the Intel one.
- **Further runs:** macOS Intel, same run: the same failure in 36 of 99. Linux x64: 0 of 100 in each of Chromium, Firefox and WebKit (run [49103182710](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49103182710)), and 0 of 100 in Chromium and Firefox before (run [49066469838](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49066469838)). With the output's position reported (run [49104799735](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49104799735)): 0 of 29 on Apple silicon, 6 of 30 on Intel, identical to the row.
- **Where the fault is:** in those six, the view's position in the output was 29,909, the same as the daemon's (a new connection) and as a terminal that never reconnected: the view had received every byte, in order, and what it shows lacks the last of them. The test reads the rows the terminal draws (DOM renderer). So the fault is in the browser's terminal after the move, in what xterm.js holds or draws, not in the daemon, the protocol or the transport; it is seen in WebKit on macOS only.
- **Cause:** not established further. Product frozen in this phase: no fix tried. Telling whether the terminal's buffer or only its drawing is behind needs the page to expose the buffer, a product change.

## FQ-F17: Git processes counted after S-15's idle period on macOS Intel

- **Where:** Runtime qualification [49043140755](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49043140755), job "S-15 extended endurance (macos-15-intel, half)", 120 minutes, the published binary.
- **What:** the one check that failed is `resourcesReleased`: after the load and a 7-minute idle period, `GET /api/v1/status` counted 3 Git processes (`git.processes`) where the check wants none. Subscriptions, running requests, rate buckets and adapter credentials were released; no event was lost, no error, nothing relaunched by itself, every daemon life's memory levelled off, no process left after the stop. During the load the count reached 3 in 32 samples and was 0 in the last two minutes of it. The 19 sessions were still running during the idle period, with no client.
- **Not known:** whether a status refresh was running at that moment or 3 processes never ended; the harness took one sample. The four other S-15 runs and every S-14 counted 0.
- **Run again:** the harness now records, in that case only, the daemon's Git programs and the count every 5 seconds for a minute; the check is unchanged. S-15 on macOS Intel again, the same published binary and load, 120 minutes (run [49103364952](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49103364952)): every check passed, 0 Git processes at the sample after the idle period, so the diagnostics recorded nothing; no event lost (16,071 and 15,952), each life's peak 100.8–105.9 MiB.
- **Status:** open. One failure in two runs on macOS Intel and none in the nine other S-14 and S-15 runs of this qualification; whether it was a refresh caught at the wrong moment or processes left running is not known. **Next:** on the final candidate, S-15 on macOS Intel with these diagnostics, so that a repeat records the programs.

## FQ-F18: WebGL errors logged by WebKit

- **Where:** WebKit on macOS Apple silicon, the published rc.2 binary: the renderer test (run [49063140098](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49063140098)), the reconnect scenarios of the suite (Runtime qualification [49043140755](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49043140755), and two of five runs of [49052959599](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49052959599)).
- **What:** the page's console showed "There are too many active WebGL contexts on this page, the oldest context will be lost" (17 times with 20 terminals open), "WebGL: INVALID_OPERATION: loseContext: context already lost" (16) and "WebGL: INVALID_OPERATION: delete: object does not belong to this context" (48 in the renderer test, 50 in a reconnect run). WebKit keeps a limited number of WebGL contexts per page and takes back the oldest; when a terminal then releases its renderer, it releases a context or objects WebKit has already taken back.
- **Effect:** none seen: in the same runs every terminal went on drawing and taking input, and a terminal whose context was lost was drawn with the DOM. The tests count these messages as page errors, so those tests failed. No such message in Chromium or Firefox.
- **Not fixed:** product frozen. Releasing a renderer whose context is already lost without calling WebGL would remove them.

## FQ-F19: the Safari check could not see the interface

- **Where:** "Browser engines" runs [49052763559](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49052763559), [49065330210](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49065330210) and [49066562793](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49066562793), `scripts/safari-check.mjs`.
- **What:** Safari 27.2 opened the interface, signed in and showed it (screenshot and page text recorded by the diagnostics added for this), and safaridriver returned the elements looked for; the script read them under `element-6066-11e4-a52e-4f735466cecc` instead of the W3C key `element-6066-11e4-a52e-4f735466cecf`, so it found none and stopped after 20 seconds.
- **Then:** with that fixed (run [49104940963](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49104940963)), Safari signed in, opened the terminal live, and the typed line reached the program and was shown, on both Macs; the check then waited for a new size at the program after the window was made smaller. The size measured in the page (run [49105254168](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49105254168)) shows the window going from 1400 × 900 to 1000 × 700 and the terminal from 1144 × 766 to 744 × 566 pixels, with the page in control; the script compared `cols` and `rows`, which a session's answer does not have (its size is `live.cols` and `live.rows`), so it saw no change.
- **Fixed** in the script; run again in [49105560088](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49105560088): every step passed on both Macs.

## FQ-F20: an empty search count in WebKit

- **Where:** "Browser engines" run [49104799735](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49104799735), job "N-07, tmux view after a move (macos-latest, WebKit)", repetition 19 of 30: the test "history kept after the scrollback is increased is restored, and dropped history does not come back".
- **What:** after a search found "LINE later 0000" ("1 of 1"), a search for text that history no longer holds was expected to show "No results"; the count stayed empty for the 15 seconds the test waits (the bar was open, the text typed). The 29 other repetitions of this run, the 100 of each earlier run on both Macs and the 100 in each engine on Linux passed this step.
- **Not known:** whether the search did not run or its result was not shown; seen once, in WebKit on Apple silicon.

