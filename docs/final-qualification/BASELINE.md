# Final qualification baseline

What the final qualification of Agent Bridge before 1.0.0 qualifies, and with what. Verified on 2026-12-13 before any change.

## The candidate

| Item | Value |
|---|---|
| Release candidate | [Agent Bridge v1.0.0-rc.2 — Antigravity CLI Support](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.2), a GitHub pre-release published 2026-12-12 22:16 UTC |
| Release commit | `aba9b36573df87366ab9ba1302b3b2b4f9408565` |
| Tag | `v1.0.0-rc.2`, annotated, object `7cfd5372a26e3da2d3db10a57f5253cb5b765789` |
| Product code | That of `0c7645c`: the commits after it up to the release commit change tests, scripts, workflows and documentation only |
| Previous candidate | `v1.0.0-rc.1`: tag object `e9f72b0048957799f9414ac8995f90edacd5acc0` on `96005b49bc6b0647d40ce6ef3a8dd028ed405169` |
| Latest stable release | `v0.5.1` (tag object `5ff067b` on `97f35cc`), still `releases/latest` |
| `main` when the qualification started | `0f89ab255140d6e1653053110339d1d5e8b07da3` (the release commit plus the delivery report) |
| Qualification branch | `final-qualification`, from `0f89ab2`; it changes tests, scripts, workflows and documentation only |
| Database schema | 5 |
| Integration API, adapter protocol | 1.1 (1.0 still answered), 1.0 |

## Published files of v1.0.0-rc.2

| File | Bytes | SHA-256 |
|---|---|---|
| `agent-bridge-v1.0.0-rc.2-x86_64-pc-windows-msvc.zip` | 5,824,822 | `ce4cb5289d042df0e5a11573277433055e56aadcc224d8bd17c1bfe9e9a53286` |
| `agent-bridge-v1.0.0-rc.2-x86_64-unknown-linux-gnu.tar.gz` | 5,739,313 | `bb131ce49b3d26fb5fcd784f24fbac74a6a0e509272c1d88f0b248cdec20ae0a` |
| `agent-bridge-v1.0.0-rc.2-aarch64-unknown-linux-gnu.tar.gz` | 5,449,179 | `46ba7e0bd17954044c8e0e5fc0ad9ab2300f41f41d0ca1febabb17c1e247586f` |
| `agent-bridge-v1.0.0-rc.2-aarch64-apple-darwin.tar.gz` | 5,244,069 | `833000041613f322e8756a64de431833be8f85257af32e79ed5cc1e62d895c0a` |
| `agent-bridge-v1.0.0-rc.2-x86_64-apple-darwin.tar.gz` | 5,608,061 | `187cb6b1040c7f692c77c84457b7aaf3efd94b474dc20008b31831ccfbb0bb58` |
| `agent-bridge-sdk-1.0.0-rc.2.crate` | 23,528 | `a9e21cdd28ed2ed41ba2acf603b31861c66dd8f6006987b04f2e70caf3857489` |
| `agent-bridge-sdk-1.0.0-rc.2.tgz` | 11,441 | `227000459cd2b0c64eee47734dd162fad32889524e375da8d58690b400d79547` |
| `SHA256SUMS` | 800 | `4b5eecd66d5795ec06f3770f6e2915d65f15e95061da5ee4e795187fba54c507` |

The Windows binary inside the archive, `agent-bridge.exe`, has the SHA-256 `82a33366154879d7b39e94c16cfbd873fb1b7aa9d2756360cee55ae99dd60930` and reports `agent-bridge 1.0.0-rc.2`. The binaries of the other targets are recorded by each run that uses them (`scripts/use-published-binary.sh` prints the archive's and the binary's SHA-256 and the version).

## Reference runs of v1.0.0-rc.2

| Run | What | Result |
|---|---|---|
| CI [49027064596](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49027064596) | The release commit on `main` | 24 of 24 |
| Release [49030250696](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49030250696) | Build, installers, publication, checks of the published release | 26 of 26 |
| Published release [49033596081](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49033596081) | Public installers from v1.0.0-rc.1, five targets | 5 of 5 |
| CI [49033908617](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49033908617) | `0f89ab2` on `main` | 24 of 24 |
| Runtime qualification [49020999386](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49020999386) | `scenarios` and `git`, five targets, `68825d3` | 11 of 11 |
| Runtime qualification [49023561226](https://github.com/OmegaMc1331/agent-bridge/actions/runs/49023561226) | `git`, five targets, `05107f1` | 6 of 6 |

These are inherited results. The final qualification runs its suites again and says so for each.

## Environments

| Environment | Details | Used for |
|---|---|---|
| Local machine | Windows 11 Home 10.0.26300 (build 26300), x64; Intel Core i5-12500H, 12 cores, 16 threads; 15.6 GiB of memory, a 16 GiB page file; the maintainer's everyday laptop, shared with a browser, a music player, a chat client and the maintainer's own agent sessions | Real agents with authentication; short harness measurements; memory diagnosis |
| GitHub-hosted runners | `windows-latest` (Windows Server 2025, x64), `ubuntu-latest` (Ubuntu 24.04, x64), `ubuntu-24.04-arm` (ARM64), `macos-latest` (Apple silicon), `macos-15-intel` (Intel); virtual machines, no GPU; a job runs at most 6 hours | Every suite on the five targets; S-14, S-15; browsers; installers; real agents without accounts on Linux and macOS; Safari through `safaridriver` |
| Not available | No physical Mac, no Linux machine, no machine able to run for 24 hours without other use, no screen reader | — |

Toolchains on the local machine: Rust 1.99.1, Node.js 24.22.1, npm 12.0.2, Git 2.55.0.windows.5. The runners use the toolchains the workflows install (Rust stable, Node.js 24) and record them in their logs.

## Agents available

| Agent | Version on the local machine | Account |
|---|---|---|
| Claude Code | 2.1.346 | The maintainer's, authorised for minimal prompts in synthetic repositories |
| Codex CLI | 0.175.0 | The maintainer's, authorised likewise |
| OpenCode | 1.19.4 | The maintainer's, authorised likewise |
| Antigravity CLI | 1.5.30 | The maintainer's Google sign-in, authorised likewise, including the workspace trust of a synthetic folder |
| Gemini CLI | not installed | — |

On the runners agents are installed only for the job, from their official packages, and run without an account.

## How each result is labelled

| Label | Meaning |
|---|---|
| Published binary | The binary from the release's archive, checked against `SHA256SUMS` |
| Same-source build | A build of the checked-out code whose product code is that of the release |
| Earlier version | A published binary of an earlier release |
| Fixture | The deterministic test program stands in for an agent |
| Real agent | The agent's own executable |
| Inherited | A result of an earlier run, not run again here |
| Re-run | Run again during this qualification |

Earlier results are never presented as re-runs.
