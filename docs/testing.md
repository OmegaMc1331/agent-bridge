# Testing

How to test a change to Agent Bridge. The tests run real code: real pseudo-terminals, a real daemon, real SQLite files, real Git and real browsers. Use a data folder of your own when you try things by hand ([contributing](../CONTRIBUTING.md#developing)).

The [testing record](testing-record.md) describes every scenario one by one, with the results of past releases.

<a id="running-everything"></a>
## Before a pull request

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
```

If you changed the interface or terminals, also run the end-to-end and fidelity tests:

```sh
cargo build -p agent-bridge -p bridge-fixture
cd web
npx playwright install chromium firefox
npm run test:e2e
npm run test:fidelity
```

- End-to-end tests use the newest build in `target/release` or `target/debug`, or the binaries named by `AGENT_BRIDGE_BIN` and `BRIDGE_FIXTURE_BIN`.
- With little memory, add `-j 2` to the Cargo commands.
- The clipboard tests (`e2e/clipboard.spec.ts`) can use the system's clipboard and replace what it holds.

<a id="rust-tests"></a><a id="web-unit-tests"></a><a id="end-to-end-tests"></a><a id="terminal-fidelity"></a><a id="interface-check"></a><a id="clone-check"></a>
## What each suite covers

| Suite | Command | In CI |
|---|---|---|
| Rust: terminals, storage, Git, daemon, API contract, command line, Rust SDK | `cargo test --workspace` | Every push to `main` and pull request, on Windows, Linux x64 and macOS |
| Web unit | `npm test` in `web` | Yes |
| End-to-end, Chromium and Firefox | `npm run test:e2e` in `web` | Yes, on three systems |
| Terminal fidelity: snapshots against recordings of real programs | `npm run test:fidelity` in `web` | Yes, on Linux |
| TypeScript SDK | `npm test` in `sdk/typescript` | Yes |
| SDKs from projects of their own | `node examples/sdk-consumers/check.mjs <agent-bridge>` | Yes |
| Example adapter | `node examples/custom-adapter/check.mjs <agent-bridge>` | Yes |
| [Installers](#installers) | `bash tests/installers/run.sh` | Yes, on the five targets |
| Dependency audit | `cargo audit`, `npm audit` | Yes |
| A release build, used from outside | `node scripts/published-check.mjs <agent-bridge> <version>` | Yes, on the five targets |

<a id="security-checks"></a>
Security has no suite of its own: `Host` and `Origin` checks, tokens, scopes, revocation and secrets kept out of logs and storage are tested by the Rust suite. `node scripts/security-probe.mjs <agent-bridge>` checks a release build from outside.

## Git integration

`cargo test -p bridge-git` covers the Git wrapper, and `cargo test -p bridge-daemon` the operations, locks and recovery, on real repositories in temporary folders. `node scripts/git-qualification.mjs` adds large and unusual repositories. The scenarios (`G-…`) are in the [record](testing-record.md#git-integration).

## Supervision

`cargo test -p bridge-daemon` covers events, runs, notifications and rules, and `e2e/supervision.spec.ts` the views. The scenarios (`SUP-…`) are in the [record](testing-record.md#supervision).

<a id="hardening"></a><a id="release-candidate"></a>
## Integrations

`cargo test -p bridge-daemon` covers the integration API, tokens, event streams, adapters and profiles, and compares the API with [`api/openapi.yaml`](../api/openapi.yaml). The scenarios (`EXT-…` and `HARD-…`) are in the [record](testing-record.md#integrations).

A test also reads [agent integrations](agent-integrations.md): the page must name the versions each adapter was tested with, exactly as the code does.

<a id="concurrency"></a><a id="recovery"></a><a id="interruptions"></a><a id="real-releases"></a><a id="running-them"></a>
## Installers

The suites in `tests/installers` run the scripts as people do, against a local server that stands in for GitHub:

```sh
bash tests/installers/run.sh                                                  # every POSIX shell found
node --test --test-concurrency=1 tests/installers/*.test.mjs                  # install.sh, or install.ps1 on Windows
INSTALLER=pwsh node --test --test-concurrency=1 tests/installers/*.test.mjs   # PowerShell 7
```

Keep `--test-concurrency=1`. The test that changes the real user `PATH` on Windows runs only with `INSTALLER_TEST_USER_PATH=1`, which CI sets. The scenarios are in the [record](testing-record.md#installers).

<a id="long-runs"></a><a id="scrollback"></a>
## Performance

These scripts measure a release build with a temporary data folder. Compare two builds on the same computer, alternating them, before you say that one is faster.

| Script | Measures |
|---|---|
| `scripts/measure.mjs` | Start-up, memory, echo, output, reconnection |
| `scripts/integration-measure.mjs` | The integration API, event streams, adapter events |
| `scripts/workspace-measure.mjs` | The interface in a browser |
| `scripts/compare-measurements.mjs` | Two sets of results |

What each figure means, and past results, are in the [record](testing-record.md#performance).

## Real agents

`scripts/real-agents.mjs` and `scripts/agent-browser-check.mjs` start agents installed on your computer. An agent may use your account and your quota: read the script first, and never run it on someone else's behalf. They never confirm a question an agent asks. Results are in the [agent qualification record](agent-qualification-record.md).

## Workflows run by hand

| Workflow | What it does |
|---|---|
| Runtime qualification (`qualification.yml`) | Long and heavy scenarios on the five targets, by job ([scenarios](runtime-qualification.md)). A full run takes several hours |
| Browser engines (`webkit.yml`) | Repeated tests in WebKit, and a check in Safari |
| Upgrades of a published release (`upgrades.yml`) | Updates from each earlier release, with data |
| Published release (`published.yml`) | The public installers against a published release |
| Native agents (`agents.yml`) | Starts each built-in agent without an account |

## Screenshots of the interface

`node scripts/screenshots.mjs` takes the images in `docs/images` from a release build, with demo repositories and a temporary data folder, so that nothing of yours appears. `agent-state.png` is the exception: it shows a real Claude Code session.
