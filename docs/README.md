# Agent Bridge documentation

These pages describe the latest stable release, v1.0.1. New here? Read [installation](installation.md), then [getting started](getting-started.md).

## User guide

- [Installation](installation.md): install, update, go back, uninstall
- [Getting started](getting-started.md): your first project and session
- [Agents and custom profiles](agent-profiles.md): the built-in agents, and your own
- [Agent integrations](agent-integrations.md): let Claude Code, Codex or OpenCode report what they do
- [Workspace](workspace.md): groups, tabs and layouts
- [Sessions](session-lifecycle.md): stop, restart, reconnect, export
- [Keyboard shortcuts](keyboard-shortcuts.md): shortcuts, copy and paste
- [Terminal settings](terminal-preferences.md): font, scrollback, Ctrl+V
- [Git integration and worktrees](git-integration.md): changes, branches, history, a folder for each agent
- [Supervision and notifications](supervision.md): what each session does, and when to be told
- [Troubleshooting](troubleshooting.md): messages and what to do

## Developer reference

- [Integration API](integration-api.md): read Agent Bridge from your own programs
- [API tokens and permissions](api-authentication.md): create, limit and revoke tokens
- [Event stream security](event-stream-security.md): how streams end, resume and stay private
- [Rust SDK](sdk-rust.md) and [TypeScript SDK](sdk-typescript.md)
- [Developing an adapter](developing-an-adapter.md) and the [adapter protocol](adapter-protocol.md)
- [Supervision events and API](supervision-events.md): the journal, event kinds and rules
- [Portable profiles](profile-format.md): the file format of exported profiles
- [Public contracts](public-contracts.md): what is stable, experimental or internal
- [Architecture](architecture.md), [terminal protocol](terminal-protocol.md) and [Git operations](git-operations.md): how Agent Bridge works inside

## Security and compatibility

- [Security](security.md): what is protected, how, and what is not
- [Security of integrations](integration-security.md): threats of tokens and adapters
- [Data management](data-management.md): what is stored, backups, deleting for good
- [Platform and browser support](platform-support.md): supported, partially tested, experimental
- [Compatibility policy](compatibility-policy.md): what may change between versions
- [Known limitations](known-limitations.md)

To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## Maintainer documentation

- [Maintainer index](maintainers.md): development, testing, releases, migrations, audits and qualification records
