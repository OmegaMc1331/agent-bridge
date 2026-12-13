# Final qualification findings

Every defect, limitation and surprise met during the final qualification, with its evidence. Severity: **Critical** (blocks a stable release), **High**, **Medium**, **Low**, **Info**. Type: **product** (Agent Bridge itself), **harness** (the qualification's own tools), **environment** (the machines), **agent** (a third-party agent's behaviour), **documentation**.

| ID | Severity | Type | Summary | Status |
|---|---|---|---|---|
| FQ-F01 | Low | harness | The SDK matrix failed every combination when run on a published release | Fixed in the harness |
| FQ-F02 | Low | harness | The interface check of native agents could not tell two projects apart | Fixed in the harness |
| FQ-F03 | Info | environment | Both earlier long local runs were stopped by the agent session that launched them, not by Agent Bridge | Explained; S-16 BLOCKED |
| FQ-F04 | Info | agent | Claude Code 2.1.346 selects "No, exit" first on its folder trust question | Handled by the harness |
| FQ-F05 | Low | harness | The real-agent harness's terminal views sent no heartbeat and were disconnected after 120 seconds, as the protocol says | Fixed in the harness |
| FQ-F06 | Medium | product or agent, open | Once, Claude Code 2.1.346 reported the Agent Bridge `Stop` hook as failed, and no `turn_completed` arrived for that turn | Under investigation |
| FQ-F07 | Low | harness | The renderer scenarios deleted running sessions and named sessions that were prefixes of others | Fixed in the test |

## FQ-F01: the SDK matrix failed every combination on a published release

- **Where:** Runtime qualification [49043140755](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49043140755), jobs "Published SDKs against the releases" on Ubuntu and Windows.
- **What:** all twelve combinations failed their first check, the SDK v0.5.1 against the daemon v0.5.1 included, which passed in run [48965304520](https://github.com/OmegaMc1331/agent-bridge/actions/runs/48965304520). The second check (a token limited to a project) passed everywhere.
- **Cause:** `examples/sdk-consumers/check.mjs` type-checks the TypeScript consumer with the compiler in `sdk/typescript/node_modules`. Only the step that packages a candidate's SDKs installed it, and that step is skipped when a published release is tested (`release` input, added for this qualification).
- **Fix:** the job installs the compiler in a step of its own (`2b1b509`). No product file changed.
- **Re-run:** [49044319186](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49044319186).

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
- **Reproduction:** two further runs with Claude Code's hook log turned on (`--debug=hooks --debug-file`, for that session only, to a file in the test's folder), one with a tool-less reply and one with the same file task, both delivered `turn_completed`: every hook, `Stop` included, "finished with status 0" in 120 to 740 ms. A third full run is in progress.
- **Status:** seen once in three turns that used tools; cause not established. The Claude Code adapter is documented as stable; whether this is Agent Bridge's or Claude Code's, and how often, decides whether it blocks a stable release.

## FQ-F07: the renderer scenarios' own mistakes

- **What:** the first run of `web/e2e/renderer.spec.ts` (Browser engines [49045844406](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49045844406), Firefox on Linux) stopped at its first clean-up: it deleted a running session, which the API refuses with `409 session_active`, as documented. Its session names were also prefixes of one another ("round 1", "round 10"), so a click could pick the wrong one.
- **Fix:** sessions are stopped, then deleted; names are numbered with two digits.
