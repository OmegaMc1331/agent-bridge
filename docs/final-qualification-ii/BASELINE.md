# Final Qualification II baseline

What Final Qualification II qualifies, and with what. Verified on 2026-12-14 before any change.

## The candidate

| Item | Value |
|---|---|
| Release candidate | [Agent Bridge v1.0.0-rc.3 — Final Reliability Fixes](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v1.0.0-rc.3), a GitHub pre-release published 2026-12-14 08:44:51 UTC |
| Release commit | `1f43133d6202ee7f31c2ebfb46540022d820d8c3` |
| Tag | `v1.0.0-rc.3`, annotated, object `75dcb33a99aff79d3be93c8a8f37afb77af75eea` |
| Product code | That of `762e351` ("Set the version to 1.0.0-rc.3"): the commits after it up to the release commit change no file under `crates/`, `web/src`, `Cargo.toml` or `Cargo.lock` |
| Previous candidates | `v1.0.0-rc.2`: tag object `7cfd537` on `aba9b36`; `v1.0.0-rc.1`: tag object `e9f72b0` on `96005b4` |
| Latest stable release | `v0.5.1` (tag object `5ff067b` on `97f35cc`), still `releases/latest` |
| `main` when this phase started | `a6811e860f5f4b683360a74ddd36e865bb98e1fd` (the release commit plus the rc.3 delivery record) |
| Qualification branch | `final-qualification-ii`, from `a6811e8`; it changes tests, scripts, workflows and documentation only |
| Database schema | 5 |
| Integration API, adapter protocol | 1.1 (1.0 still answered), 1.0 |
| Verdicts before this phase | rc.3: GO WITH DOCUMENTED LIMITATIONS; 1.0.0: ADDITIONAL QUALIFICATION REQUIRED ([v1.0.0-rc.3 audit](../v1.0.0-rc.3-audit.md)) |

## Published files of v1.0.0-rc.3

Every run of this phase that says "published" downloads these with `scripts/use-published-binary.sh`, which checks them against `SHA256SUMS` before use.

| File | Bytes | SHA-256 |
|---|---|---|
| `agent-bridge-v1.0.0-rc.3-x86_64-pc-windows-msvc.zip` | 5,833,614 | `03d099d35714c33ac089982f703bb8e28e68f1f22f2e39f34342c3b16eb474c3` |
| `agent-bridge-v1.0.0-rc.3-x86_64-unknown-linux-gnu.tar.gz` | 5,747,777 | `fd7afca5f438aeec849c6b189228ebae441e2d2e2bd57c767cbb2a2199122dc1` |
| `agent-bridge-v1.0.0-rc.3-aarch64-unknown-linux-gnu.tar.gz` | 5,459,230 | `2b72483f5b0989b2094cda26130737c3caaea04b3647c76bfa7b9ee48c7d6490` |
| `agent-bridge-v1.0.0-rc.3-aarch64-apple-darwin.tar.gz` | 5,252,062 | `f0e5adf3b79fd75ca9793fcf7e7e3642ae8d86b9bdc57eb3fe4f30deaca6b7e8` |
| `agent-bridge-v1.0.0-rc.3-x86_64-apple-darwin.tar.gz` | 5,615,011 | `a38d8989df48c52aa22ba6ca3462aa6471c936ef7d720ba0b5384a26cd1f636e` |
| `agent-bridge-sdk-1.0.0-rc.3.crate` | 23,528 | `4b9424c723355e6b860734db2bd7634f64d1468db3b8439dbe571cfbb94e61b9` |
| `agent-bridge-sdk-1.0.0-rc.3.tgz` | 11,442 | `c9d222f4c6244c29abe1c5e19d6b19db5751361d7df7908897465eceb196007f` |

The Windows executable inside the zip, used for the runs on the maintainer's PC: `agent-bridge.exe`, version `1.0.0-rc.3`, SHA-256 `edea59cf47e11c3e3140d38c0914b72244a10390e162ab4dfa05743aa00291fa`.

## Published binary or local build

| Where | What runs |
|---|---|
| Runner jobs with `release=v1.0.0-rc.3` (S-15, revocation stages, first navigation) | `agent-bridge` from the published archive above. `bridge-fixture`, the synthetic agent, is built from the branch: it is a test program, not part of the product |
| The maintainer's PC (Claude Code turns, local trials of the harnesses) | The published `agent-bridge.exe` above |
| CI on the branch (dependency audit, tests) | Built from source; the branch's product code is that of `762e351` |

No instrumented build of the product was used in this phase: the instrumentation is in the test harnesses (`scripts/endurance.mjs --probe-seconds`, `scripts/windows-sampler.ps1`, `scripts/revocation.mjs`, `scripts/first-navigation.mjs`, `scripts/agent-turns.mjs --series --hook-log`).

## Environment

| Item | Value |
|---|---|
| Maintainer's PC | Windows 11 Home 10.0.26300 (French), Intel Core i5-12500H (16 threads), 15.6 GiB RAM, Microsoft Defender real-time protection on |
| Tools on the PC | Node.js 24.22.1, Git 2.55.0.windows.5, Rust 1.99.1, Playwright 1.65.1 (WebKit 27.2) |
| Agents on the PC | Claude Code 2.1.347, signed in with the maintainer's account; Codex CLI, OpenCode, Antigravity CLI present but not run in this phase |
| Hosted runners | `windows-latest`, `ubuntu-latest`, `macos-15-intel`, `macos-latest` (Apple silicon), as GitHub provides them on the day; versions are recorded in each run's log |
| Not available | A machine for a continuous 24-hour run (S-16); NVDA (only Narrator exists on the PC); signed-in agents on Linux and macOS |

## Decisions of the maintainer for this phase (2026-12-14)

| Question | Decision |
|---|---|
| Real Claude Code turns on the PC | Up to 100, in steps of 5, 20 and the rest, stopping at the first failure; metadata only |
| Long runs on the PC (S-15 on Windows, S-16) | None: S-15 on hosted runners only; S-16 stays BLOCKED |
| Screen readers | Kept NOT TESTED |
| Signed-in agents on Linux and macOS | Nothing more |
