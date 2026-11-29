# Changelog

All notable changes to Agent Bridge are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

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

[0.1.0]: https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.1.0
