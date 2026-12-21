# Known limitations

These are the limits of the current stable release, v1.0.1. Those that belong to one system or browser are in [platform and browser support](platform-support.md).

## Scope

- One person on one computer. There is no remote access and no sharing, and the interface is in English only.
- Updating means stopping Agent Bridge and its sessions, then running the installer again. There is no automatic update.
- The binaries are not signed or notarized ([trust model](installation.md#trust-model)).
- The SDKs are files attached to each release, not packages on crates.io or npm.

## Sessions and terminals

- Sessions do not survive the daemon. After a crash or a reboot they are *interrupted*, and you restart them.
- On Linux and macOS, an agent that ignores `SIGHUP` can outlive a daemon that was killed ([details](platform-support.md#after-a-crash-on-linux-and-macos)).
- The scrollback is not a complete record: at most 25,000 lines and about 8 MiB per session.
- After a reload, links written by an agent become plain text, and text both bold and faint keeps only one of the two.
- On Linux and macOS, if a full-screen program does not redraw after its terminal is narrowed and widened again, the text cut off can differ between the page and a reloaded one. Programs that redraw on resize, as agents, editors and pagers do, are not affected.
- *Paste text* pastes text only. An agent reads an image itself, when `Ctrl+V` is set to [*Send to terminal*](keyboard-shortcuts.md#copy-and-paste).
- Text selected in a terminal is deselected when the terminal's number of rows changes.
- A page that does not respond for 30 seconds gives control to another window, and is disconnected after two minutes.

## Agents

- An agent's state is known only through an [adapter](agent-integrations.md) you turned on, and only as reliably as the agent reports it. The Codex and OpenCode adapters are experimental. Gemini CLI and Antigravity have none.
- Signed-in agents were tested on Windows only, and Gemini CLI never was ([agents](platform-support.md#agents)).
- *No output* does not mean that an agent is stuck.

## Git

- Agent Bridge does not watch every file. A change made by another program can take up to 30 seconds to appear.
- Hooks and filters of a repository run when a working tree is created or switched. Do not open a repository you do not trust.
- A bare repository cannot be a project. Some [Git configurations](git-integration.md#git-configurations) are not tested.
- On Windows, a working tree whose folder another program holds open cannot be removed completely.

## Data and security

- **Environment variables of profiles are stored in plain text.**
- **Integration tokens do not protect you from programs running under your own account**, which can read the data folder ([security](security.md#integrations)).
- Deleted text can remain in the database file and its backups until you [compact the database](data-management.md#compacting-the-database).
- A revocation that can be saved nowhere holds only until Agent Bridge stops, and says so.
- On a stalled disk, the answer to a revocation waits, though the token is already refused.

## Supervision

- Resource figures cover the processes of a session on this computer. A helper that left the session is not counted.
- Desktop notifications need an open Agent Bridge page and the browser's permission.

## Not qualified

These checks were not completed for 1.0.0, by the maintainer's decision, and are planned for v1.1.0. They are not passes:

- a continuous 24-hour run;
- a pass with a screen reader.

Other checks were accepted with less than the plan asked: the long run on Windows used hosted machines rather than a dedicated one, and Claude Code was accepted on the turns already run. A rare stall of the first page in [WebKit on macOS Intel](platform-support.md#browsers) was accepted as a known limitation.

Against v0.5.1, one measurement on Linux x64, the full terminal snapshot, was about 0.17 ms slower in one of two runs, for a cause not established. The [v1.0.0 release report](V1.0.0_RELEASE_REPORT.md) lists every criterion and exception.
