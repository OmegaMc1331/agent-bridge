# Contributing to Agent Bridge

Thank you for helping. Bug reports, platform reports (especially for agents and systems that are not tested yet), documentation fixes and pull requests are all welcome.

Agent Bridge has a deliberately narrow scope: it runs independent command-line agents in faithful terminals and organises them. Changes that make it talk to AI providers, interpret or rewrite agent output, coordinate agents, send input on the user's behalf, or weaken the security model will not be accepted. If you are unsure whether an idea fits, open an issue first.

## Repository layout

| Path | |
|---|---|
| `crates/bridge-pty` | Pseudo-terminals and process trees (ConPTY and Job Objects on Windows, Unix PTYs elsewhere). |
| `crates/bridge-core` | Domain model (including the workspace layout tree, saved layouts and preferences), validation, presets, terminal state engine, export, session runtime. |
| `crates/bridge-storage` | SQLite persistence and migrations. A v0.1.0 database used by the migration tests is in `tests/fixtures/`. |
| `crates/bridge-git` | The hardened `git` wrapper. |
| `crates/bridge-daemon` | HTTP and WebSocket server, authentication, session supervision. |
| `crates/bridge-cli` | The `agent-bridge` binary. |
| `crates/bridge-fixture` | Terminal program used by the tests. |
| `web/` | The interface (React, TypeScript, Vite, Tailwind, xterm.js). |
| `tests/fidelity/` | Recorded terminal sessions for the fidelity check. |
| `scripts/` | Performance, workspace performance and real-agent measurements, the interface check and the screenshots in `docs/images`. |
| `crates/bridge-sdk`, `sdk/typescript` | The Rust and TypeScript SDKs. |
| `api/openapi.yaml` | The contract of the integration API. |
| `examples/` | A custom adapter and two programs that use the SDKs. |
| `docs/` | Documentation; [docs/README.md](docs/README.md) is its index. |

[docs/architecture.md](docs/architecture.md) explains how the pieces fit.

## Building

You need:

- Rust 1.94 or newer (`rustup` installs it);
- Node.js 24 or newer with npm;
- Git;
- a C compiler for the bundled SQLite: the Visual Studio C++ build tools on Windows, Xcode command-line tools on macOS, `build-essential` (or your distribution's equivalent) on Linux.

```sh
git clone https://github.com/OmegaMc1331/agent-bridge
cd agent-bridge
cd web && npm ci && npm run build && cd ..
cargo build --release -p agent-bridge
```

The binary is `target/release/agent-bridge` (`agent-bridge.exe` on Windows). Release builds embed `web/dist`, so build the interface first; a binary built without it starts but shows a page explaining that the interface is missing.

## Developing

Use a separate data directory and port so that development never touches your real workspace:

```sh
export AGENT_BRIDGE_HOME="$PWD/target/dev-home"     # PowerShell: $env:AGENT_BRIDGE_HOME = "$PWD\target\dev-home"
cargo run -p agent-bridge -- start --port 7433
```

**Backend changes:** stop with `cargo run -p agent-bridge -- stop --yes` and start again. Debug builds read the interface from `web/dist` on disk at run time, so after `npm run build` a reload is enough.

**Interface changes:** run the Vite dev server against that daemon. It proxies `/api` and `/ws` to it:

```sh
cd web
AGENT_BRIDGE_DEV_TARGET=http://127.0.0.1:7433 npm run dev
```

Then get a sign-in link with `cargo run -p agent-bridge -- --no-browser --port 7433` and open it with the dev server's address instead: replace `http://localhost:7433` by `http://127.0.0.1:5173`, keeping the `#launch=…` part.

`AGENT_BRIDGE_LOG=debug` (any [`tracing` filter](https://docs.rs/tracing-subscriber/latest/tracing_subscriber/filter/struct.EnvFilter.html)) makes the daemon's log, in `logs/` under the data directory, more detailed. `--foreground` keeps the daemon in your terminal.

## Before opening a pull request

Run the same checks as CI:

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

cd web
npm run lint
npm run typecheck
npm run format:check
npm test
npm run build
npm run test:e2e          # after cargo build -p agent-bridge -p bridge-fixture and npx playwright install chromium firefox
npm run test:fidelity     # when you touch the terminal engine
```

[docs/testing.md](docs/testing.md) describes every suite.

## Guidelines

- **Tests use real processes.** Use `bridge-fixture` for terminal behaviour and real `git` repositories in temporary folders. Do not mock the PTY, the database or the network.
- **No `unwrap()` outside tests.** Clippy denies it; handle the error or use `expect` with a reason where a failure is truly impossible. Also denied: `todo!`, `unimplemented!`, `dbg!`.
- **No shells, no string-built command lines.** Programs start from argument vectors. Arguments that cannot be passed safely are refused, not escaped on a best-effort basis.
- **Never log terminal input or output**, tokens, launch codes or environment variable values, at any level.
- **Destructive actions keep their confirmation** from every entry point: a new command in the palette or a new shortcut must open the same confirmation as the button.
- **Schema changes are new migrations.** Never edit a migration that has been released; add one, keep every row, and extend the migration tests with a database written by the previous release.
- **Shortcuts** must leave terminal programs their keys: no combination with a single modifier or with only `Alt+Shift`, and not the terminal's copy and paste keys (`bindingProblem` in `web/src/features/commands/keys.ts` refuses them).
- **Never add arguments to agents** or anything that answers their prompts.
- **Interface:** no `innerHTML` or `dangerouslySetInnerHTML` (ESLint enforces it), no resources from other origins, keyboard reachable controls with accessible names.
- **Keep it small.** New dependencies need a good reason.
- **Documentation** describes the current behaviour: update it in the same pull request. Write short, direct sentences, and keep limits and warnings visible. Do not rewrite audits, qualification reports, evidence or past changelog entries, which are [records](docs/maintainers.md).
- Code is formatted by `rustfmt` and Prettier; do not disable lint rules to make a check pass.

## Reporting bugs

Please include the output of `agent-bridge status`, your operating system, the browser, the agent and its version, and what you saw. Logs are in the `logs/` folder of the data directory (`agent-bridge status` prints it); they never contain terminal content, but check them before attaching.

Security issues: please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
