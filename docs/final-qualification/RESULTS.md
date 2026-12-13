# Final qualification results

Results of each work item, with what was run, on what, and where the evidence is. Labels as in [BASELINE.md](BASELINE.md#how-each-result-is-labelled). The product under test is v1.0.0-rc.2: its published binaries unless a line says otherwise.

## FQ-Q01 Memory pressure and continuous endurance

**Earlier attempts (inherited, analysed again).** Both earlier long local runs ended early because the background shell of the agent session that launched them was stopped while the machine was low on memory; the samples up to then show the daemon steady (82.6 MB resident, 81.6 MB private at 7,408 s) and no error from Agent Bridge or the harness ([FQ-F03](FINDINGS.md#fq-f03-the-earlier-long-local-runs-were-stopped-by-their-launcher)). The cause is the shared laptop, not the product.

**The harness, bounded.** `scripts/endurance.mjs` kept every latency it measured in arrays for the whole run; they now go into histograms of fixed size (`LatencyHistogram` in `scripts/harness.mjs`, logarithmic buckets 1% wide: checked against exact percentiles on 200,000 values, within 0.2 to 0.6%). Each sample now also records the harness's own memory (`process.memoryUsage()`) and the machine's free memory, and the summary gives the harness's first, peak and last heap and resident memory. What still grows with time is the list of samples, one every 10 seconds, about 3.5 MB a day. Local check: S-14 for one minute on the published Windows binary passed, harness heap 10.4 → 18.7 → 18 MiB. The S-14 and S-15 runs of FQ-Q10 record it on every target.

**S-16, 24 hours continuous.** Defined in [runtime-qualification.md](../runtime-qualification.md#s-16-continuous-stable-release-endurance): S-15's load unreduced for 1,440 minutes, the command, what is recorded, the pass criteria and the machine it needs. **BLOCKED**: the hosted runners stop a job after six hours, and the only other machine is the maintainer's everyday laptop; the maintainer decided that no 24-hour run is made in this phase. Needed: a machine used for nothing else for a day, at least 8 GiB of memory with 4 GiB free throughout, four cores, 10 GB of free disk, no sleep, and the run detached from any interactive session.

## FQ-Q02 Codex CLI, authenticated

Real agent, Codex CLI 0.175.0 (Windows), signed in with the maintainer's ChatGPT account; the published v1.0.0-rc.2 Windows binary (SHA-256 `82a33366…0930`); Windows 11 Home 10.0.26300; a synthetic repository and a working tree created by Agent Bridge; `scripts/agent-turns.mjs`. Screens were kept on the qualification machine only. Codex's approval and sandbox settings were not changed. The machine's `config.toml` sets its own `notify`, which Agent Bridge's conflict check refuses to replace: the test's Agent Bridge read an empty `CODEX_HOME` so that the adapter could be turned on, and the profile gave the session the real one (as in the v0.5.0 qualification).

| Step (brief) | Result | Evidence |
|---|---|---|
| 1. Synthetic repository | Created by the harness: one commit, README | Run 2 |
| 2. Working tree created by Agent Bridge | `qualification/codex`, the session ran in it | Run 2 |
| 3. Adapter turned on | `integrations enable codex`, exit 0 | Runs 1 to 3 |
| 4. Real Codex launched from Agent Bridge | Profile `codex` with `-c notify=…` added by Agent Bridge and `-c projects.<repository>.trust_level="trusted"` as a launch option; Codex offered an update, answered "Skip" for that start | Runs 1 to 3 |
| 5. Native sign-in | Ready for a prompt 5 to 9 s after the start, nothing asked | Runs 1 to 3 |
| 6. Minimal interaction | Run 1: the model set in `config.toml` is refused for a ChatGPT account by Codex 0.175.0; no turn could run. Run 2, with `-c model=… -c model_reasoning_effort="low"` for that run: "create `qualification.txt` containing a random marker" wrote exactly that file, nothing else changed, main checkout unchanged | Runs 1, 2 |
| 7. Real end-of-turn event | `agent_turn_completed` 7.8 s after the prompt, from Codex's `notify` | Run 2 |
| 8. Associated with the right run | State "Turn completed", source adapter, run 1 | Run 2 |
| 9. Semantic state | Right for the completed turn. **A turn that ended in an error was also reported as `turn_completed`** (runs 1 and 3, [FQ-F09](FINDINGS.md#fq-f09-a-codex-turn-that-fails-is-reported-as-completed)). An interrupted turn reported nothing, so the state stayed at the previous turn's | Runs 1 to 3 |
| 10. Browser closed and opened again | Codex kept running without a viewer; the screen rebuilt from the daemon was the same | Runs 1, 2 |
| 11. Terminal restored | Same screen; the second viewer typed into it | Runs 1, 2 |
| 12. Agent ended | `/quit`: exit code 0, `session_exited` | Runs 1, 2 |
| 13. New run | Restarted: run 2 ready, a new credential issued, one active | Runs 1, 2 |
| 14. Old credentials rejected | The first run's credential: `401 credential_expired` after its run and while run 2 ran | Runs 1, 2 |
| 15. Adapter turned off | Exit 0; state unknown at once; no credential active; the second run's credential `401 credential_expired`; no adapter file left | Runs 1, 2 |
| 16. Configuration preserved | `~/.codex/config.toml` byte for byte the same (SHA-256 before and after each run) | Runs 1 to 3 |

| Capability | Observed |
|---|---|
| Turn start | Not reported (`notify` runs at the end of a turn only) |
| Turn end | Yes, `turn_completed` |
| Interruption | Nothing reported (as documented) |
| Failure | Reported as `turn_completed` (FQ-F09) |
| Approval asked and answered | Not reported by `notify`; Codex asked for none with the machine's settings, which were not changed |

Runs: run 1 with the configured model (task and interruption both refused by the account); run 2 complete with a model the account accepts; run 3, the configured model again, a single prompt, to tell whether the completion of run 1 came from the failed turn or from the harness's shell command (`!`): the shell command reported nothing in 8 s, the failed turn reported `agent_turn_completed` in 3.8 s. The refused prompts used no quota.

**Status:** the adapter does what is documented for completed and interrupted turns, and reports failed turns as completed. **Codex stays Experimental.**

## FQ-Q03 OpenCode, authenticated

Real agent, OpenCode 1.19.4 (Windows, Scoop), the maintainer's own configuration. OpenCode holds no stored credential on this machine (`opencode auth list`: 0) and answered with its built-in free model ("Big Pickle", OpenCode Zen): no account, no spending. The published v1.0.0-rc.2 Windows binary; Windows 11 Home 10.0.26300; a synthetic repository and a working tree created by Agent Bridge; `scripts/agent-turns.mjs`. The session was given a state folder of the test's own (`XDG_STATE_HOME`), so that the test's prompts stayed out of the maintainer's prompt history; OpenCode's permission settings were not changed.

| Step (brief) | Result | Evidence |
|---|---|---|
| Start | Ready for a prompt in 25 s at the first start of a new adapter folder (OpenCode installs its plugin packages), quicker afterwards | Run 1 |
| Authentication | None needed for the free model; nothing asked | Runs 1 to 3 |
| `agent_connected` | From the plugin, for run 1, and again for run 2 | Run 1 |
| Interaction | "create `qualification.txt` containing a random marker": exactly that file, nothing else changed, main checkout unchanged | Run 1 |
| Turn start | `agent_turn_started` 3.1 s after the prompt (`session.status` busy) | Run 1 |
| Answer and idle | The answer on screen; `agent_state_changed` to `unknown` 21.4 s after the prompt (`session.idle`): **never `turn_completed`**, no "turn completed" notification | Runs 1 to 3 |
| Approval | Asked to read a file outside the working tree, OpenCode asked its own question ("Access external directory"): `agent_approval_requested` at 10.4 s, state "Waiting for approval"; "Allow once" chosen; `agent_approval_resolved` at 20.2 s; the file's content given; then `unknown` | Run 2 |
| Interruption | Esc twice while it answered: OpenCode showed "interrupted"; `agent_turn_failed` 8.4 s after the prompt (OpenCode sends `session.error` for an aborted answer), state "Turn failed" ([FQ-F10](FINDINGS.md#fq-f10-an-interrupted-opencode-answer-is-shown-as-a-failed-turn)) | Run 1 |
| Failure | A provider error was not observed with the plugin able to report: an unreachable proxy given to the session blocked the plugin's reports too (OpenCode showed "Cannot connect to API" and nothing was recorded), and with local addresses excluded OpenCode stopped responding after its start (the run was stopped). A missing model given with `--model` was ignored: OpenCode answered with its default | Attempts 4 to 6 |
| Termination | `/exit`: exit code 0, `session_exited`; no `agent_disconnected` (OpenCode gives plugins no event at exit, as in v0.5.1) | Run 1 |
| Reconciliation | Browser closed: OpenCode kept running; reopened: the same screen | Run 1 |
| New run | Restarted: run 2 ready, `agent_connected` again, a new credential, one active; run 1's credential `401 credential_expired` | Run 1 |
| Adapter turned off | Exit 0; state unknown at once; no credential active; run 2's credential `401 credential_expired`; `plugins/agent-bridge.js` removed; `.gitignore`, `package.json`, `package-lock.json` and `node_modules` left in place, as documented | Run 1 |
| `~/.config/opencode` | Unchanged (SHA-256 of every file outside `node_modules` before and after each run) | Runs 1 to 6 |

**The packages** (adapter folder of run 1, `<data>/adapters/opencode`): `package.json` with one dependency, `@opencode-ai/plugin` 1.19.4 (OpenCode's own version); `package-lock.json` resolving 32 packages, every one from `registry.npmjs.org`; `node_modules`, 62 MB; a `.gitignore` that excludes all of these and `bun.lock`. OpenCode installs them itself, at the first start of every configuration folder that has plugins, so that plugins can import its plugin API; they are reused by later starts of the same folder (written 25 s after run 1 started, not rewritten when run 2 started minutes later). With the npm registry unreachable (attempt 4), nothing was installed: the folder held only the plugin. They stay after the adapter is turned off; Agent Bridge does not delete them, and none of OpenCode's own data (`~/.local/share/opencode`, `~/.config/opencode`) was deleted.

**Status:** start, connection, turn start, the idle state never shown as a success, approvals asked and answered, interruption (shown as failed), end of run, new run, credentials and turning the adapter off all observed with a real model. A provider error was not observed. OpenCode stays Experimental.

## FQ-Q04 Antigravity CLI, authenticated

Real agent, Antigravity CLI 1.5.30 (Windows), started by Agent Bridge's built-in profile (`agy`, no option) from the maintainer's own profile (`~/.gemini/antigravity-cli`) and Google sign-in; the published v1.0.0-rc.2 Windows binary; Windows 11 Home 10.0.26300; `scripts/agent-turns.mjs`. The maintainer's own Antigravity sessions kept running throughout and were not touched. Screens were kept on the qualification machine only (the account shown on them is not reproduced here). No headless mode, no option that skips permissions, no change of mode: the CLI's default mode is "Auto" ("edits & safe commands auto-approved"), as it says at its start.

| Step (brief) | Result | Evidence |
|---|---|---|
| 1. Synthetic repository | Created by the harness, with a working tree `qualification/antigravity` created by Agent Bridge | Run 1 |
| 2. CLI version | `agy --version`: 1.5.30 | Run 1 |
| 3. Launched from the native profile | Profile `antigravity`: command `agy`, no argument, no adapter | Run 1 and the dry run before it |
| 4. Interface (TUI) | Drawn in Agent Bridge's terminal: sign-in line, model, folder, prompt, shortcuts | Run 1 |
| 5. Working folder | The working tree, shown by the CLI and where the file was written | Run 1 |
| 6. Workspace trust | The CLI asked; "Yes, I trust this folder" (selected first) was confirmed after the harness checked the selection | Run 1 and the dry run before it |
| 7. Google sign-in | Already signed in from the native profile; ready 7.4 s after the start, nothing asked | Run 1 and the dry run before it |
| 8. Minimal interaction | "create `qualification.txt` containing a random marker" | Run 1 |
| 9. Real result | The file with exactly the marker; nothing else changed in the working tree; main checkout unchanged; the CLI answered after 27 s | Run 1 |
| 10. Keys and resize | Text typed then erased with Backspace; resized to 90×26 (widest line 90 columns, prompt shown) and back to 120×32 (prompt shown); an answer interrupted with Esc ("Interrupted · What should Antigravity CLI do instead?") | Run 1 |
| 11. Browser closed and opened again | The CLI kept running without a viewer | Run 1 |
| 12. Interface restored | The screen rebuilt from the daemon was the same | Run 1 |
| 13. Processor and memory | Measured by Agent Bridge: one process, 266 MiB, 3.9 % of the processor shortly after the answer; 262 to 264 MiB and 0.8 to 2.3 % later | Run 1 |
| 14. Second instance in another working tree | `qualification/antigravity-2`, trust asked and answered, ready; both running; the second at 236 MiB, 1.5 % | Run 1 |
| 15. Independent processes | `/exit` in the second: exit code 0; the first still running, taking keys, its memory unchanged | Run 1 |
| 16. Clean end | `/exit`: exit code 0, `session_exited`; restarted: run 2 ready, then `/exit` again | Run 1 |
| 17. Native configuration | `settings.json` differs only in `trustedWorkspaces`, where the CLI added the synthetic working trees (two in run 1, one in a dry run before it), as the trust answer asks it to; every other setting the same | Run 1 and the dry run before it |

State: unknown throughout, no agent event recorded, as documented for a profile without an adapter. Every terminal socket closed normally (1000 or 1005).

**Status:** every step of the brief observed with a real, signed-in CLI. Antigravity has no adapter; no claim about its turns is made.

## Claude Code regression (FQ-AC14)

Real agent, Claude Code 2.1.346 (Windows build), the maintainer's own sign-in; the published v1.0.0-rc.2 Windows binary (SHA-256 `82a33366…0930`); Windows 11 Home 10.0.26300; a synthetic repository and a working tree created by Agent Bridge; `scripts/agent-turns.mjs`. Nothing Claude Code printed or was told was kept.

| Step | Run 3 (complete) | Other runs |
|---|---|---|
| Adapter turned on (`integrations enable claude-code`) | Exit 0 | Same in every run |
| Session in the working tree | Yes | Same |
| Folder trust | Claude Code asked; "Yes, I trust this folder and its repository" chosen | Same; Claude Code selects "No, exit" first ([FQ-F04](FINDINGS.md#fq-f04-claude-code-selects-no-exit-first-on-its-trust-question)) |
| Native sign-in | Ready for a task 6.5 s after the start, nothing asked | Same |
| `agent_connected` from `SessionStart`, for run 1 | Yes | Same |
| Task: create `qualification.txt` with a random marker | File written with exactly the marker; no other change in the working tree; main checkout unchanged | Run 2: same file result |
| Turn events | `agent_turn_started`, `agent_turn_completed`; state "turn completed", source adapter | Run 1 (manual mode by a launch option): `agent_turn_started`, `agent_approval_requested`, state "waiting for approval". Run 2: `agent_turn_started`, then `agent_input_requested` a minute later, **no `turn_completed`** ([FQ-F06](FINDINGS.md#fq-f06-a-claude-code-turn-without-turn_completed)). The 17 other turns with tools (diagnostic runs, then ten in a row): `turn_started`, `turn_completed` |
| Interrupted turn (Esc after 6 s) | `agent_turn_started` only; state stays "turn running" (Claude Code runs no hook on an interruption) | — |
| Terminal closed and opened again | The agent kept running; the screen rebuilt from the daemon was the same | — |
| End of the run | Stopped by Agent Bridge after `/exit` was typed into a restored prompt (harness, fixed); run 1 ended `user_stop` | Run 2: `/exit` gave `agent_disconnected` and exit code 0 |
| First run's credential after its run | `401 credential_expired` | Run 2: same |
| Second run | Ready; a new credential (different token and run); one credential active; the first run's credential still `401 credential_expired` | — |
| Adapter turned off while the agent runs | Exit 0; state "unknown" at once; no credential active; the second run's credential `401 credential_expired`; the adapter's files removed | Runs 1 and 2: same |
| `~/.claude/settings.json` | Byte for byte the same | Same in every run |

Claude Code's hook log (`--debug=hooks --debug-file`, for that session only, into the test's folder) in the 19 runs that had it (run 3, 17 other turns with tools, one reply without): every Agent Bridge hook "finished with status 0", in 119 to 1,132 ms. In all, one turn in 19 that used tools gave no `turn_completed` (run 2, without a hook log); see [FQ-F06](FINDINGS.md#fq-f06-a-claude-code-turn-without-turn_completed).

## FQ-Q05 Native agents across systems

Without an account, on GitHub's hosted runners, with the published v1.0.0-rc.2 binary of each target (workflow "Native agents", `scripts/real-agents.mjs` and `scripts/agent-browser-check.mjs`): each agent installed from its official package or installer, started by its built-in profile in a project and in a working tree, through the PTY and through the web interface (Chromium). What is checked: the program starts and draws, the screen rebuilt by the daemon is the same as the live one, keys reach it, a resize reaches it, the browser closed and opened again finds it running, a second session in a working tree is another process, stopping leaves no process, the state stays unknown. No account was signed in on a runner, so no prompt was sent there: the authenticated runs are those of Windows (FQ-Q02 to FQ-Q04 and the Claude Code regression).

Versions on the runners: Codex CLI 0.177.4, Claude Code 2.1.346, OpenCode 1.19.6, Gemini CLI 0.73.0, Antigravity CLI 1.5.30.

| Agent | Windows x64 | Linux x64 | Linux ARM64 | macOS Intel | macOS Apple silicon |
|---|---|---|---|---|---|
| Codex CLI | Pass | Pass | Pass | Pass | Pass |
| Claude Code | Pass | Pass | Pass | Pass | Pass |
| OpenCode | Pass | Pass | Pass | Pass (see below) | Pass |
| Gemini CLI | Pass | Pass | Pass | Pass | Pass |
| Antigravity CLI | Pass | Pass | Pass | Pass | Pass |

Run [49047152525](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49047152525). "Pass" means every check above held; for Codex everywhere and for the other agents on Windows, the rebuilt screen had the same text and colours, the colours written in another form ("same on screen, colours encoded differently"), which the check accepts.

- **Gemini CLI.** In the first run ([49045374768](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49045374768)) it exited at once with code 41 on every runner: it treats `CI` and `GITHUB_ACTIONS` as a sign that it runs unattended and refuses to start without credentials. Started without those two variables, as on a person's machine, it drew its interface and passed. This is the runner's environment, not Agent Bridge.
- **OpenCode on macOS Intel.** The first key check of the interface found the screen still empty (0 lines; OpenCode at 99 % of a processor while it started on that runner) and saw no change; after the browser was closed and opened again, keys changed the screen and Backspace restored it, and the PTY check saw the typed character. Counted as a pass: the check ran before OpenCode had drawn anything, the same in both runs.
- **macOS versions.** The step that prints each agent's version uses `timeout`, which macOS lacks, so it printed nothing on either Mac; the interface check recorded OpenCode 1.19.6 there, and the same packages were installed as elsewhere.

## FQ-Q06 WebKit N-07 and N-12

Workflow "Browser engines" (`webkit.yml`, `scripts/engine-runs.sh`), on the published rc.2 binary of each runner.

**N-07** (a tmux view moved to another group showed an earlier screen, seen once in WebKit for rc.1): `e2e/reconstruction.spec.ts`, one Playwright run per repetition, 100 repetitions on macOS Apple silicon and on macOS Intel, run [49048034817](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49048034817). The first attempt measured nothing (FQ-F11). Then the same on Linux x64 in Chromium, Firefox and WebKit (`n07x`), and 30 more repetitions on each Mac with the output's position reported when a view falls behind.

| Runner, engine | Runs | N-07 failures | Other failures | Run |
|---|---|---|---|---|
| macOS Apple silicon, WebKit | 100 | **12** | 2: WebKit's "Fetch API cannot load … due to access control checks" during a reload | [49048034817](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49048034817) |
| macOS Intel, WebKit | 100 | **36** of 99 | 1: a repetition out of time before the test | [49048034817](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49048034817) |
| Linux x64, Chromium | 100 | 0 | 0 | [49066469838](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49066469838) |
| Linux x64, Firefox | 100 | 0 | 0 | [49066469838](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49066469838) |
| Linux x64, WebKit | 100 | — | WebKit refused to start with Chromium's switches: the test's fault, fixed | [49066469838](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49066469838) |
| Linux x64, Chromium, Firefox, WebKit (run again) | 100 each | 0 | 0 | [49103182710](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49103182710) |
| macOS Apple silicon, WebKit, with offsets | 30 | 0 of 29 | 2: the same "Fetch API" message; an empty search count ([FQ-F20](FINDINGS.md#fq-f20-an-empty-search-count-in-webkit)) | [49104799735](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49104799735) |
| macOS Intel, WebKit, with offsets | 30 | **6** | 0 | [49104799735](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49104799735) |

In all 54 N-07 failures the view shows the same screen: each tmux pane two counts behind (`pane-one 53 │ pane-two 38` where the program shows `55 │ 40`), at the right size, for the 15 seconds the test waits. The daemon is right: a new connection receives the program's screen. The six failures with offsets settle where the fault is: the view had received every byte the program wrote (its position 29,909, the same as the daemon's and a terminal that never reconnected), with one connection, one snapshot, nothing waiting and no resynchronisation asked for, and yet what it draws lacks the last updates. The fault is in the browser's terminal (what xterm.js holds or draws after the tab's move), not in the daemon or the transport; and in WebKit on macOS only: 0 of 100 in WebKit on Linux, 0 of 200 in each of Chromium and Firefox. Over both runs: 12 of 129 moves on Apple silicon, 42 of 129 on Intel ([FQ-F16](FINDINGS.md#fq-f16-n-07-reproduced-a-moved-terminal-view-behind-in-webkit)).

The test was also run three times in Playwright's WebKit on the Windows 11 qualification laptop (not an advertised configuration): N-07 passed each time; the history test ran out of its 90 seconds each time.

**N-12 and the renderer** (WebGL out of memory in WebKit on Apple silicon for rc.1; terminals without WebGL): `e2e/renderer.spec.ts`, added in this qualification. A live terminal loses its WebGL context 20 times on purpose (`WEBGL_lose_context`) and must go on drawing without it and taking input; then 20 terminals at once each take input; the page must log no error. The graphics processor's name is reported as a real one so that the interface takes the WebGL path where the browser gives the page a working context at all.

| Runner, browser | WebGL given to the page | 20 losses | 20 terminals | Page errors | Run |
|---|---|---|---|---|---|
| Linux x64, Chromium | A working WebGL 2 context | 20 × WebGL → DOM, input kept | Pass (drawn with WebGL) | None | [49049656470](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49049656470) |
| Linux x64, Firefox | None (no WebGL 2) | 20 × DOM from the start, input kept | Pass (DOM) | None | [49049656470](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49049656470) |
| macOS Apple silicon, Chromium, Firefox, WebKit (first run) | A working WebGL 2 context in each | Chromium and WebKit 18 rounds WebGL → DOM, Firefox 20, then out of the test's time ([FQ-F15](FINDINGS.md#fq-f15-the-renderer-test-ran-out-of-time-on-macos-apple-silicon)) | Not run | — | [49049656470](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49049656470) |
| macOS Apple silicon, Chromium (run again) | A working WebGL 2 context | 20 × WebGL → DOM, input kept | Pass (drawn with WebGL) | None | [49063140098](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49063140098) |
| macOS Intel, WebKit (run again) | A context lost from the start (no usable graphics processor) | 20 × DOM from the start, input kept | Pass (DOM) | None | [49063140098](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49063140098) |
| macOS Apple silicon, Firefox (run again) | A working WebGL 2 context | 20 × WebGL → DOM, input kept | Pass (drawn with WebGL) | None | [49063140098](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49063140098) |
| macOS Apple silicon, WebKit (run again) | A working WebGL 2 context | 20 × WebGL → DOM, input kept | Pass (drawn with WebGL) | **81 WebGL messages** from WebKit ([FQ-F18](FINDINGS.md#fq-f18-webgl-errors-logged-by-webkit)): the test fails on them | [49063140098](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49063140098) |

Every terminal went on drawing and taking input after each loss, in every browser; WebGL "out of memory" (N-12) was not seen. The one failure is WebKit's console on Apple silicon: with 20 terminals open it took back the oldest WebGL contexts ("too many active WebGL contexts", 17 times), and the interface then released contexts and objects WebKit had already taken (64 `INVALID_OPERATION` messages). Nothing was drawn wrong.

**The whole suite again and again in WebKit on Apple silicon** (where N-12 was seen), five times in a row on one runner, counting "out of memory" lines: run [49052959599](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49052959599).

| Run | Passed | Failed or out of time | Skipped after a failure | Minutes | "Out of memory" lines |
|---|---|---|---|---|---|
| 1 | 53 | 1: WebGL messages on the reconnect pages (FQ-F18) | 2 | 8.2 | 0 |
| 2 | 50 | 2: WebGL messages (FQ-F18); "sessions and projects can be deleted" out of its 90 s | 4 | 9.8 | 0 |
| 3 | 40 | 4: N-07 (FQ-F16); three tests out of their time (integrations, control between two browsers, a second tab read-only) | 12 | 13.0 | 0 |
| 4 | 52 | 1: "control moves between two browsers" out of its 90 s | 3 | 8.2 | 0 |
| 5 | 54 | 0 | 2 (by design) | 8.2 | 0 |

N-12 was not seen in five suites, nor in the renderer test. The tests that ran out of time did so because each step was slow, not because one waited for something that never came: in "control moves between two browsers" every click took 5 to 9 s and typing a line 21 s (Playwright's trace), in WebKit only, on this runner; each of these tests passed in WebKit in the other runs (run 5 passed them all) and in Chromium and Firefox on the same runners. A slowdown of WebKit on these virtual machines, or of the page there, cannot be told apart from these runs.

## FQ-Q07 Native Safari

`scripts/safari-check.mjs`, added in this qualification: Safari itself, driven by Apple's `safaridriver` over WebDriver (Playwright's WebKit is not Safari), against the published binary, on macOS Apple silicon and macOS Intel runners (run [49052763559](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49052763559)). It signs in with the launch link, opens a session of the test program, types into it, resizes the window, leaves the page and opens it again, opens a second session, and collects the page's uncaught errors. The first three runs stopped on faults of the check itself, not of Safari or Agent Bridge ([FQ-F19](FINDINGS.md#fq-f19-the-safari-check-could-not-see-the-interface)): it read WebDriver's element references under a mistyped key, then a session's size from fields the API does not have. Diagnostics added for this (the page's address, title, text and errors, a screenshot, the daemon's answer from outside Safari, the window's and the terminal's sizes) showed Safari signed in and the interface working each time.

| Runner | Safari | Signed in | Terminal live | Typed line at the program and on the page | Window 1400×900 → 1000×700 | Page left and opened again | Typed after reopening | Second session | Page errors | Run |
|---|---|---|---|---|---|---|---|---|---|---|
| macOS Apple silicon (Darwin 25.6, arm64) | 27.2 | Yes | Yes (WebGL) | Yes | 160×42 → 102×31 at the program | Live again (WebGL) | Yes | Yes | None | [49105560088](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49105560088) |
| macOS Intel (Darwin 24.6, x64) | 27.2 | Yes | Yes (DOM: no usable graphics processor) | Yes | 143×42 → 91×31 at the program | Live again; the earlier line shown | Yes | Yes | None | [49105560088](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49105560088) |

A physical Mac was not available; the runners are virtual machines. What the check does not cover: Safari's own settings and extensions, the liveness scenarios, N-07 and the rest of the end-to-end suite (Playwright drives WebKit, not Safari).

## FQ-Q08 Accessibility

**Keyboard.** `web/e2e/keyboard.spec.ts`, added in this qualification (run with `AGENT_BRIDGE_E2E_KEYBOARD=1`), against the published rc.2 binary on Windows 11, in Chromium and Firefox:

| Check | Chromium | Firefox |
|---|---|---|
| The new-session dialog opened with Enter from its button opens on its first field; 30 Tab and 30 Shift+Tab stay inside it; Escape closes it and gives the focus back to the button (the contract of [keyboard-shortcuts.md](../keyboard-shortcuts.md#dialogs)) | Pass | Pass |
| A session started without the mouse: Tab to the agents, arrows to the test's program, Tab to "Start session", Enter; the terminal gets the focus; typed text reaches the program; Tab stays with the program; `Ctrl+Shift+P` opens the palette with its field focused; "Show supervision" and Enter show it; `Ctrl+Alt+O` goes back | Pass | Pass |
| Every control reached with Tab from the first one (24) is on screen and shows that it has the focus | **Fail**: the terminal's tab shows nothing ([FQ-F13](FINDINGS.md#fq-f13-no-visible-focus-on-a-terminals-tab)) | **Fail**: the same |

**Automated checks.** axe-core 4.14.1 runs in the end-to-end tests on the Git panel, the integration settings and their dialogs, the token settings, the supervision view, the notification centre, the activity view and the supervision settings, failing on any violation. Those tests passed in the "Terminal liveness and the suite in browsers" jobs of Runtime qualification 49043140755: Chromium and Firefox on the five targets, Edge on Windows, and WebKit on both Macs (where the jobs failed on other tests, FQ-F16 and FQ-F18). axe finds what can be found automatically; it did not find FQ-F13, which only a keyboard walk shows.

**Screen readers:** NOT TESTED. No screen reader (NVDA, JAWS, VoiceOver, Orca) was available in this phase, and none was simulated; the dialogs' titles, roles and labels are checked by axe and by the role-based locators of the tests, which is not the same thing.

## FQ-Q09 Public contract freeze

See [PUBLIC-CONTRACT-FREEZE.md](PUBLIC-CONTRACT-FREEZE.md). Pending.

## FQ-Q10 Regression and security

**Regression.** No product file changed since `v1.0.0-rc.2`. CI passed on the release commit (run [49027064596](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49027064596), 25 jobs: Rust tests on Linux, Windows and macOS and the minimum Rust version, release binaries for the five targets, the web interface, terminal fidelity, the end-to-end suite on Linux, Windows and macOS, the SDKs and the API contract on three systems, the installers on five targets, the dependency audit). The Runtime qualification on the published binaries, run [49043140755](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49043140755): 63 jobs, 57 passed, 6 failed. The failures: the SDK matrix on three systems (the harness, FQ-F01; passed on its re-run [49044319186](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49044319186)); the liveness scenarios and the suite in WebKit on both Macs (the liveness scenarios passed; in the suite, one test each: WebGL console messages on Apple silicon, FQ-F18, and N-07 on Intel, FQ-F16); S-15 on macOS Intel (one check, FQ-F17). Passed: activity announcements on Linux, Windows and macOS (busy, idle, one processor); Git operations, runtime scenarios, the integration API and the terminal measures against v0.5.1, S-14 and S-15 (but Intel's) on the five targets; reload under heavy output on Linux, Windows and macOS; terminal liveness and the whole suite in Chromium and Firefox on the five targets and in Edge on Windows; the installer stub on both Macs; the web interface.

**Git safety and data maintenance.** In CI on the release commit (Rust jobs on Linux, macOS and Windows: 365, 363 and 373 tests passed, none failed): G-01 to G-22 (`worktrees::g01_…` to `g08_g09_g22_removal_keeps_user_files_branches_and_history`: a branch in use or existing is refused without changes, a session's working tree is protected, removal keeps the user's files, branches and history, a folder held open is reported and kept); RC-20 (`data compact` removes only what was deleted, `data remove-backup` only a file named exactly like a backup) and RC-21 (a compaction killed at any of nine moments leaves the database whole, with the same data and no stray file). In the Runtime qualification, G-01 to G-22, supervision and the EXT and HARD scenarios again on each target (job "Git operations"). The upgrade runs (FQ-Q11) keep every piece of data written by four earlier releases. During the real-agent runs, no file outside the synthetic repositories and the agents' own records was changed.

**S-14 and S-15 on five targets.** Runtime qualification [49043140755](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49043140755), the published binary of each target, the harness of this qualification (bounded, recording its own memory). S-14: 10 sessions, 3 working trees, 20 readers, 90 event subscriptions, one stop and one kill of the daemon, adapter credentials replaced, tokens revoked and expired during the run; 120 minutes on Windows, Linux x64 and macOS Apple silicon, 30 on the two others. S-15: 12 sessions, 4 working trees, 3 projects, four restarts, retention; 240 minutes, 120 on Linux ARM64 and macOS Intel.

| S-14 | Minutes | Result | Events lost | Errors | Daemon memory: start → each life's peak | Handles at start → after the idle period | Harness heap: first → peak → last; longest pause |
|---|---|---|---|---|---|---|---|
| Windows x64 | 120 | Pass, every check | 0 of 15,775 (two clients) | 0 | 25.7 → 56.2 / 58.6 / 61.5 MiB, level within each 40-minute life (55–59 MiB per 10 minutes) | 284 → 252 | 9.3 → 115.3 → 47.2 MiB; one pause of 4.5 s at 295 s (the shared runner), no event lost |
| Linux ARM64 | 30 | Pass, every check | 0 of 4,062 | 0 | 20.5 → 65.2 / 64.9 / 66.2 MiB | 80 → 81 | 11.1 → 125 → 20.6 MiB; 131 ms |
| macOS Intel | 30 | Pass, every check | 0 of 4,030 | 0 | 17.7 → 66.5 / 67.4 / 65.1 MiB | 81 → 82 | 11.5 → 143.9 → 20.9 MiB; 960 ms |
| Linux x64 | 120 | Pass, every check | 0 of 16,041 (two clients) | 0 | 21.9 → 66.8 / 71.2 / 74.7 MiB; each life levels off, and each starts and peaks a few MiB higher than the one before | 80 → 81 | 11.6 → 251.6 → 48 MiB; 90 ms |
| macOS Apple silicon | 120 | Pass, every check | 0 of 15,829 | 0 | 20.5 → 80.3 / 80 / 80.3 MiB | 82 → 83 | 11.3 → 144.5 → 42.4 MiB; 373 ms; the runner's free memory fell to 67 MiB |

In every finished S-14 (the checks of `scripts/endurance.mjs`): no daemon relaunched by itself; the tokens made during the run all gone at the end, none back after a restart (`tokensBounded`); subscriptions, running requests, rate buckets, Git processes and adapter credentials released after the idle period; each daemon life's memory levels off (second-half peak within the larger of 4 MiB and a quarter of the first half's growth); handles within 200 of the start; no process left behind. The database grows with the events kept (7 → 17 MiB in two hours on Windows, 6 → 17 MiB on Linux x64); keeping them is the documented retention, which S-15 checks. On Linux x64 the peak of each daemon life is higher than the last (66.8, 71.2, 74.7 MiB) while the database grows; this matches the documented behaviour of the Linux build, whose memory rises for two to three hours under sustained load before it levels off ([platform support](../platform-support.md#linux)); two hours do not show the level.

S-15 adds to S-14's load 6 tickers, 12 terminal viewers and sessions replaced every 7 minutes; RC-35 (recovery after interrupted token management) runs first in the same job.

| S-15 | Minutes | Result | Events lost | Errors | Daemon memory: each life's peak (five lives, four restarts) | Handles at start → after idle | Harness heap: first → peak → last; longest pause | RC-35 |
|---|---|---|---|---|---|---|---|---|
| Linux ARM64 | 120 | Pass, every check | 0 of 16,323 and 16,204 (two clients) | 0 | 105.1 / 112.7 / 107.4 / 111.3 / 114.1 MiB (start 24.2 MiB) | 120 → 121 | 13.3 → 244.3 → 48.3 MiB; 180 ms | Pass |
| Windows x64 | 240 | Pass, every check | 0 of 31,762 and 31,588 | 0 | 86.2 / 90.3 / 89.9 / 91.5 / 90.2 MiB (start 31.4 MiB) | 341 → 314 | 9.3 → 346.4 → 68 MiB; one pause of 4.0 s | Pass |
| Linux x64 | 240 | Pass, every check | 0 of 32,398 and 32,224 | 0 | 113.1 / 121.4 / 118.6 / 122.2 / 121.6 MiB (start 25.7 MiB) | 120 → 121 | 12.4 → 360.2 → 68.8 MiB; 96 ms | Pass |
| macOS Apple silicon | 240 | Pass, every check | 0 of 31,989 and 31,815 | 0 | 122.1 / 116.6 / 120.8 / 116.7 / 120.6 MiB (start 25 MiB) | 122 → 123 | 11.7 → 156.4 → 75.5 MiB; 399 ms; the runner's free memory fell to 66 MiB | Pass |
| macOS Intel | 120 | **Fail, one check**: 3 Git processes counted at the one sample after the idle period (`resourcesReleased`); every other check passed | 0 of 15,965 and 15,846 | 0 | 103 / 106.1 / 105 / 104.1 / 106.1 MiB (start 22.3 MiB) | 121 → 122 | 553 ms | Pass |
| macOS Intel, run again ([49103364952](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49103364952)) | 120 | Pass, every check; 0 Git processes after the idle period | 0 of 16,071 and 15,952 | 0 | 100.8 / 101.6 / 103.1 / 105.3 / 105.9 MiB (start 22.3 MiB) | 121 → 122 | 11.9 → 261.5 → 43.7 MiB; 602 ms | Pass |

The S-15 failure on macOS Intel: during the load the daemon counted up to 3 Git processes at a time (32 samples) and none in the last 2 minutes of it; the single sample taken after the 7-minute idle period counted 3, with every session still running and no client. One sample cannot tell a status refresh that happened to be running from processes that never end. The harness now lists the Git programs and counts them every 5 seconds for a minute when this happens (diagnostics only; the check is unchanged), and S-15 was started again on macOS Intel, the same published binary and load: run [49103364952](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49103364952) passed every check, with 0 Git processes at the sample after the idle period, so the diagnostics had nothing to record. One failure in two runs, and none in the nine other S-14 and S-15 runs, does not establish the cause ([FQ-F17](FINDINGS.md#fq-f17-git-processes-counted-after-s-15s-idle-period-on-macos-intel)). In the second run the daemon logged its two expected warnings (sessions from the killed daemon marked as interrupted) and nothing else.

During S-15 on Linux ARM64 the database grew from 9 to 19 MiB with the events kept; one token revocation was refused while the daemon was killed (counted as tolerated during a restart, as the scenario defines).

**Security.**

- Dependencies, 2026-12-13: `cargo audit` no vulnerability (one allowed warning, a development dependency); `npm audit` nothing in the web interface or the TypeScript SDK; no yanked crate in the release's lock file (four yanked versions first attributed to it belong to the audit tool's own lock file: [FQ-F14](FINDINGS.md#fq-f14-yanked-crate-versions-withdrawn), withdrawn).
- Adapter credentials, with real agents: each run's credential was refused (`401 credential_expired`) once its run ended, while the next run ran, and once the adapter was turned off (Claude Code, Codex, OpenCode); one credential active per running session; the credential reached the agent's own environment only (read by a shell command typed into the agent, written to a file outside the repository); Codex shows it as `[REDACTED_SECRET]` in its transcript.
- Native settings: no agent's configuration was changed by Agent Bridge (byte-for-byte checks of Claude Code's `settings.json`, Codex's `config.toml` and OpenCode's configuration folder); Antigravity's changed only by its own record of the folders trusted in its own question. No approval policy or permission mode was changed; no option that skips permissions was used.
- Browser sign-in: the end-to-end suite (passed, see above) checks that a visit without the one-time link is refused and that the link cannot be used twice.
- Nothing published in this qualification contains a token, a transcript, an agent's screen or a personal path.

## FQ-Q11 Published artifacts

**Identities.** The tag `v1.0.0-rc.2` (object `7cfd537`, commit `aba9b36`) and the seven files and `SHA256SUMS` of its release have the sizes and SHA-256 of [BASELINE.md](BASELINE.md); every workflow of this qualification downloads the binary it tests from the release, checks it against `SHA256SUMS` and prints its digest (`scripts/use-published-binary.sh`, `fetch-release.sh`). `v1.0.0-rc.1`'s tag and its seven files are as recorded at its publication (sizes and SHA-256 compared with the table of its delivery report, `a7bf592`). Both are still pre-releases; `releases/latest` is v0.5.1.

**Upgrades.** Workflow "Upgrades of a published release", run [49046078161](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49046078161): `tests/installers/upgrade.test.mjs` with the published archives of both releases (their SHA-256 printed and checked), the installer of the candidate (`install.sh`, or `install.ps1` under Windows PowerShell 5.1 and PowerShell 7): the older release installed and given data (projects, profiles, a session, layouts, preferences and, from the releases that have them, integration tokens), the candidate installed over it, all of it kept (tokens with their scopes, resources and expiry, and still working), the candidate installed again, then the older release installed back (the downgrade) and everything uninstalled.

| From \ on | Windows x64 | Linux x64 | Linux ARM64 | macOS Intel | macOS Apple silicon |
|---|---|---|---|---|---|
| v0.4.0 | Pass | Pass | Pass | Pass | Pass |
| v0.5.0 | Pass | Pass | Pass | Pass | Pass |
| v0.5.1 | Pass | Pass | Pass | Pass | Pass |
| v1.0.0-rc.1 | Pass | Pass | Pass | Pass | Pass |

20 of 20 jobs. In each, the second test of the file, from a release older than the one under test, is skipped by design (`INSTALLER_OLDER_DIR` not set). The downgrade to v0.5.1 is the last part of each v0.5.1 job.

**Public installers.** Workflow "Published release", run [49046104581](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49046104581), `tag=v1.0.0-rc.2`, `previous=v1.0.0-rc.1`: the documented one-line commands, from GitHub, as a person runs them. The default command installs the latest stable release, v0.5.1 (checksum verified); a pre-release is installed only by naming it; v1.0.0-rc.1 by version, then v1.0.0-rc.2 over it; asking for 0.5.1 over 1.0.0-rc.2 says "0.5.1 is older" and that a database upgraded by a newer version may not open in an older one. Pass on the five targets: Windows (PowerShell 5.1 and 7), Linux x64, Linux ARM64, macOS Intel and macOS Apple silicon.

## Performance

The candidate's published binary against the published v0.5.1, five interleaved pairs per system, in three loads (alone, while an agent uses Git, with 20 sessions), 21 measures each (`scripts/compare-measurements.mjs`, threshold 10 %; a change is "flagged" when the median is worse by more than 10 % and by more than the measure's absolute noise; "stable" when the coefficient of variation of both sides is at most 10 %). Runtime qualification 49043140755, jobs "v0.5.1 against the candidate".

| System | Measures compared | Flagged | Flagged and stable |
|---|---|---|---|
| Windows x64 (Xeon 8370C, 4 cores) | 63 | 0 | 0 |
| Linux x64 (EPYC 7763, 4 cores) | 63 | 1: keystroke to echo p99, 0.53 → 0.61 ms (variation 12–13 %) | 0 |
| Linux ARM64 | 63 | 4: full snapshot p50 three times (0.32–0.40 → 0.46–0.47 ms) and create/stop/delete p95 (8.4 → 9.4 ms), variation 11–31 % | 0 |
| macOS Intel | 63 | 9: stop with sessions (130 → 165 ms; 142 → 201 ms), keystroke to echo p95/p99 (0.82 → 0.92 ms; 0.93 → 1.12 ms), and five with 20 sessions (startup, reconnection, bursts, create/stop/delete), variation 9–45 % | 0 |
| macOS Apple silicon | 63 | 4: stop with sessions alone (155 → 250 ms; with Git 258 → 166 ms and with 20 sessions 248 → 195 ms, the other way), startup p50 alone (27.6 → 36.1 ms), create/stop/delete p95 alone (31.7 → 37.6 ms), keystroke to echo p99 with Git (0.41 → 0.53 ms), variation 16–37 % | 0 |

No change is both flagged and stable: every flagged change is on a measure whose runs varied by more than the threshold on these shared runners. Memory is within ±2 % everywhere (idle 16.4–16.5 MiB on Linux and Windows, 13.2 → 13.4 MiB on Apple silicon). A comparison with v1.0.0-rc.1 as the baseline is in run [49054126587](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49054126587).

**Integration API and adapter against v0.5.1** (the same run, jobs "Integration API against v0.5.1", 81 figures, five interleaved pairs; `scripts/integration-measure.mjs`). All five jobs passed. Medians worse by more than 10 %: Linux x64 3 (all maxima: the slowest read of events or sessions and the adapter's slowest answer, 43.7 → 49.3 ms); Linux ARM64 6, all under 2.4 ms (subscription revocation 1.18 → 1.37 ms, pairs 1.09–1.41 against 1.18–1.43); Windows 5 (the slowest read with a project token 3.1 → 6.8 ms, the adapter's answer to a hook p99 18.1 → 20.3 ms, pairs overlapping); macOS Intel 7, maxima and p99 whose pairs range from 2 to 150 ms in both builds; macOS Apple silicon 17, among them subscription revocation p50 1.04 → 2.19 ms (pairs 0.79–1.91 against 1.12–4.56) and the adapter's answer to a hook p50 12.7 → 14.8 ms (pairs 10.8–14.3 against 11.1–17.9), with reads by token 11–44 % better. Every such median has overlapping pairs; none is above 50 ms.

**The flagged changes were looked at.** Each is on a measure where the same comparison already showed a difference of that size for v1.0.0-rc.1, investigated pair by pair in its [qualification](../v1.0.0-rc.1-qualification.md#differences-over-10): keystroke to echo p99 on Linux x64 (+18.9 % for rc.1, +15 % here: the second-slowest of 200 keystrokes, p50 and p95 unchanged), stop with sessions on macOS Intel (+25.9 % for rc.1; two figures per build, the pairs overlapping), and figures of the ARM64 and Intel runners whose pairs spread wider than the difference. rc.2 adds to rc.1 a built-in profile, its addition to existing installations and a hint where to get a missing agent; none of it runs in these measures. Nothing here is claimed as a regression or as an improvement.

**Against v1.0.0-rc.1** (run [49054126587](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49054126587), `baseline=v1.0.0-rc.1`; each "before" file reports `1.0.0-rc.1`, each "after" `1.0.0-rc.2`; the same five interleaved pairs and three loads). Between the two, the product code differs only by the version numbers, the Antigravity profile and its addition at start-up, and the message of a session whose program is missing; `Cargo.lock` changes only the workspace's own versions.

| System | Terminal and daemon measures | Flagged | Integration API and adapter (81 figures, 5 pairs) |
|---|---|---|---|
| Linux x64 | 63 | 0 | Two medians worse by more than 10 %: the information read p50 0.48 → 0.54 ms and the load's slowest request 14.0 → 15.7 ms, the pairs overlapping for the first |
| Linux ARM64 | 63 | 0 | Eleven worse by more than 10 %, all under 4.5 ms: revocation of a subscription p95 2.87 → 3.53 ms (pairs 2.63–3.92 against 3.11–4.00), the adapter's answers p50 0.78 → 0.87 ms; the answer to a duplicate event p99 1.09 → 1.62 ms with the pairs apart (0.94–1.24 against 1.27–1.76) |
| Windows x64 | 63 | 1: stop with 20 sessions 219 → 319 ms; every stop takes about 219 or about 320 ms in both builds (rc.1: 219, 321, 218, 320, 219; rc.2: 319, 319, 319, 218, 320), as found for rc.1; not stable | Two worse by more than 10 %, both maximums or p99 of a few ms with the pairs overlapping; three better by the same kind of margin |
| macOS Apple silicon, macOS Intel | Not run | | Not run: cancelled while queued, to leave the macOS runners to S-15, Safari and WebKit; the comparison with v0.5.1 covers macOS |

The ARM64 figure whose pairs do not overlap, half a millisecond at the 99th percentile of the adapter's answer to a duplicate event, is on code that is the same in both builds; it is recorded, not explained, and not claimed as a regression.
