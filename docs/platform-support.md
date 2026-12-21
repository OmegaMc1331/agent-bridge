# Platform and browser support

This page says what is supported, how well it is tested, and what differs between systems.

- **Supported**: released, tested in every release, and problems are treated as bugs.
- **Partially tested**: supported, but part of the qualification did not run there. The gap is named.
- **Experimental**: works in the cases tested, and may change.
- **Not supported**: not released or refused.

<a id="installers"></a><a id="integrations"></a>
## Status

| System | Status | Notes |
|---|---|---|
| Windows 10 1809 or later, Windows 11, x64 | Supported | Every suite, on Windows 11 and hosted Windows runners, and real signed-in agents |
| Linux x64, glibc 2.35 or later | Supported | Every automated suite; no signed-in agent |
| macOS 11 or later, Apple silicon | Supported | Every automated suite; no signed-in agent |
| Linux ARM64, glibc 2.35 or later | Partially tested | The Rust suite runs only in part. Terminals, Git, integrations, installers and pasting run natively |
| macOS 11 or later, Intel | Partially tested | As Linux ARM64 |
| Windows on ARM64, 32-bit systems, other processors, musl (Alpine) | Not supported | The installer refuses them |

All automated tests run on hosted virtual machines. Only Windows 11 was also tested on a physical computer.

## Agents

Any command-line agent can run. These were tested through their [built-in profiles](agent-profiles.md#built-in-profiles):

| Agent | With a real account | Adapter |
|---|---|---|
| Claude Code | Windows | Supported on Windows, untested elsewhere |
| Codex CLI | Windows | Experimental |
| OpenCode | Windows | Experimental |
| Antigravity CLI | Windows | None |
| Gemini CLI | **Never**: started without an account only | None |

On Linux and macOS, all five were started without an account, and not used for real work. The last releases, from v1.0.0-rc.4 to v1.0.1, ran no signed-in agent.

## Browsers

| Browser | Status |
|---|---|
| Chromium, Firefox | Tested on all five systems |
| Microsoft Edge | Tested on Windows |
| WebKit, the engine of Safari | Tested on macOS; on Windows and Linux, for pasting only |
| Safari | Partially tested: sign-in, typing, resizing and reopening, on hosted Macs. Pasting was not tested in Safari itself |
| Chrome, Brave, Vivaldi and other Chromium browsers | Expected to work, not tested |

The browser must be recent (WebSockets, ES2022).

- **Firefox** keeps `Ctrl+Shift+P` for private windows. Use the palette button or [another shortcut](keyboard-shortcuts.md#changing-shortcuts).
- **Safari** moves `Tab` only between text fields, unless you turn on *Press Tab to highlight each item on a webpage*. `Option+Tab` reaches every control.
- **WebKit on macOS Intel** sometimes never loaded the first page of a new browser: between once in 75 and once in 300 tries, on hosted machines. Opening it again worked. This is a known limitation, not fixed. It was not seen in Safari.
- **WebKit on Windows and Linux** does not always paste on `Ctrl+Shift+V`; `Ctrl+V` pastes there.

Agent Bridge listens on this computer only. Using it from another machine is not supported.

## Git

Working trees and the Git panel need Git 2.36 or later. Git for Windows, the Git of Linux distributions and Apple's Git were tested.

| | Windows | Linux | macOS |
|---|---|---|---|
| Branches that differ only in letter case | Refused by Git | Both exist | Refused by Git |
| Path longer than the usual limit | Fails, unless long paths are enabled in Windows and in Git | Works | Refused before Git runs |

## Windows

- **Echo and speed.** Terminals use ConPTY, the Windows pseudo-console. It adds up to one frame (about 16 ms) to the echo of a key, and it, not Agent Bridge, sets the limit on how fast a terminal prints.
- **Resizing during heavy output** can lose a few lines of the scrollback, because ConPTY repaints over them. The screen is right.
- **Git Bash and other MSYS2 programs** can lose the first key typed after a resize. Press it again. Native programs, including Node.js agents, are not affected.
- **Git reads slow heavy output.** A terminal that prints without pause took about three times as long while Git was read constantly, against 1.3 to 1.7 times on Linux and macOS. Typing is not slowed.
- **SmartScreen** may warn when you run a binary downloaded with a browser, because it is not signed.
- **exFAT and FAT32 drives** record no owner, so Git refuses their repositories until you add them to `safe.directory`.

Agents installed with npm are `.cmd` scripts ([how they are started](agent-profiles.md#windows-cmd-launchers)).

## Linux

- The data folder is readable only by you (mode `0700`).
- Under heavy load for hours, the daemon's memory rises for two to three hours and then levels off, at about 170 MiB in the heaviest test, because glibc keeps memory that the daemon freed.

### After a crash on Linux and macOS

If the daemon is killed, the kernel hangs up its terminals, and almost every agent exits. A program that ignores `SIGHUP`, a background job or a process that left the session can keep running. Agent Bridge does not look for it: a saved process id does not prove what a process is.

To find what was left, look for processes that carry `AGENT_BRIDGE_SESSION_ID` and whose parent is process 1:

```sh
grep -a -o "AGENT_BRIDGE_SESSION_ID=[0-9a-f-]*" /proc/[0-9]*/environ 2>/dev/null     # Linux
ps -E -ww -o pid=,ppid=,command= | grep AGENT_BRIDGE_SESSION_ID=                     # macOS, not verified
```

Check what a process is before you end it.

## macOS

- Stopping a session ends its process groups. A process that left them can remain.
- A binary downloaded with a browser is quarantined. Run `xattr -d com.apple.quarantine agent-bridge` once you have checked its checksum. The installer's download is not quarantined.

## Building from source

You need Rust 1.94 or later, Node.js 24 or later and a C compiler. See [CONTRIBUTING.md](../CONTRIBUTING.md).

What ran on each system, with the measurements, is in the [platform qualification record](platform-qualification-record.md).
