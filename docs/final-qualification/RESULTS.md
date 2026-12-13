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

Pending.

## FQ-Q04 Antigravity CLI, authenticated

Pending.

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
| Turn events | `agent_turn_started`, `agent_turn_completed`; state "turn completed", source adapter | Run 1 (manual mode by a launch option): `agent_turn_started`, `agent_approval_requested`, state "waiting for approval". Run 2: `agent_turn_started`, then `agent_input_requested` a minute later, **no `turn_completed`** ([FQ-F06](FINDINGS.md#fq-f06-a-claude-code-turn-without-turn_completed)). Two diagnostic runs: `turn_started`, `turn_completed` |
| Interrupted turn (Esc after 6 s) | `agent_turn_started` only; state stays "turn running" (Claude Code runs no hook on an interruption) | — |
| Terminal closed and opened again | The agent kept running; the screen rebuilt from the daemon was the same | — |
| End of the run | Stopped by Agent Bridge after `/exit` was typed into a restored prompt (harness, fixed); run 1 ended `user_stop` | Run 2: `/exit` gave `agent_disconnected` and exit code 0 |
| First run's credential after its run | `401 credential_expired` | Run 2: same |
| Second run | Ready; a new credential (different token and run); one credential active; the first run's credential still `401 credential_expired` | — |
| Adapter turned off while the agent runs | Exit 0; state "unknown" at once; no credential active; the second run's credential `401 credential_expired`; the adapter's files removed | Runs 1 and 2: same |
| `~/.claude/settings.json` | Byte for byte the same | Same in every run |

Claude Code's hook log (`--debug=hooks --debug-file`, for that session only, into the test's folder) in run 3 and the diagnostic runs: every Agent Bridge hook "finished with status 0", in 120 to 740 ms.

## FQ-Q05 Native agents across systems

Pending: Native agents runs 49043471035 and 49045374768.

## FQ-Q06 WebKit N-07 and N-12

Pending: Browser engines runs 49045844406 and 49046996940.

## FQ-Q07 Native Safari

Pending.

## FQ-Q08 Accessibility

Pending.

## FQ-Q09 Public contract freeze

See [PUBLIC-CONTRACT-FREEZE.md](PUBLIC-CONTRACT-FREEZE.md). Pending.

## FQ-Q10 Regression and security

Pending: Runtime qualification 49043140755.

## FQ-Q11 Published artifacts

Pending: Upgrades 49046078161, Published release 49046104581.
