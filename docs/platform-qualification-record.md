# Platform qualification record

> **Historical record.** This is the platform support page as it was in v1.0.1, kept whole: what ran on each system and in each browser, with the measurements. For what is supported today, read [platform and browser support](platform-support.md).

Agent Bridge is one native binary per platform. It needs a modern browser and, for projects, the `git` command line. It does not need Node.js, Python or any runtime at run time.

## Status

| Platform | Release binary | How it is tested |
|---|---|---|
| Windows 10 1809+ / 11, x64 | `x86_64-pc-windows-msvc` | Every suite on a developer machine (Windows 11, build 26200): Rust, web unit, end-to-end in Edge and Firefox, fidelity, real agents, performance. In CI (`windows-latest`): Rust tests, clippy, end-to-end in Chromium and Firefox, release build with a start-up test. |
| Linux, x64 | `x86_64-unknown-linux-gnu` | In CI (`ubuntu-latest`): Rust tests, clippy, formatting, minimum Rust version, end-to-end in Chromium and Firefox, terminal fidelity, release build with a start-up test in a stripped environment. The published binary is built on Ubuntu 22.04 and needs glibc 2.35 or newer. |
| Linux, arm64 | `aarch64-unknown-linux-gnu` | Built and start-up tested natively on arm64 runners: Ubuntu 22.04 by the release workflow, Ubuntu 24.04 in CI. The runtime qualification and the performance comparison run natively on `ubuntu-24.04-arm`. The Rust and end-to-end suites do not run on arm64, except the Git crate's tests, the daemon's working tree, supervision and integration tests (security included) and the Git qualification, which run natively there. |
| macOS 11+, Apple silicon | `aarch64-apple-darwin` | In CI (`macos-latest`): Rust tests, clippy, end-to-end in Chromium and Firefox, release build with a start-up test in a stripped environment. |
| macOS 11+, Intel | `x86_64-apple-darwin` | Cross-compiled on Apple silicon by the release workflow, then run natively on an Intel Mac runner (`macos-15-intel`, checked to be an x86-64 processor without Rosetta): start-up test and installer tests before publication, public command after it. CI also builds it natively on that runner and runs the installer tests; the runtime qualification and the performance comparison run there natively. The Rust and end-to-end suites do not run on Intel, except the Git crate's tests, the daemon's working tree, supervision and integration tests (security included) and the Git qualification, which run natively there. |

The runtime qualification ([runtime-qualification.md](runtime-qualification.md)) runs the terminal scenarios S-01 to S-13, the Git tests and the Git qualification, and the performance comparison (with and without an agent using Git) natively on all five targets, and the browser reload scenarios on Windows, Linux x64 and macOS Apple silicon.

A start-up test runs the binary's `--version`, `start`, `status`, a request for the health endpoint and the interface, and `stop`. It prints the binary's shared libraries, which are only system libraries. On Linux and macOS it runs with `PATH=/usr/bin:/bin` and an otherwise empty environment, where neither Rust nor Node.js is available. It also runs `agent-bridge` without a command. On Windows and macOS (in CI, or with `AGENT_BRIDGE_SMOKE_BROWSER=1`) the system opens the runner's default browser, and the test waits until that browser has loaded the interface and signed in with the one-time link. On Linux, where CI has no desktop, a stand-in `xdg-open` records what it was asked to open and the test checks that it received a sign-in link; with no opener on `PATH`, it checks that the link is printed instead.

### Installers

The one-command installers ([installation](installation.md)) choose the archive from the system they run on.

| Platform | Installer | How it is tested |
|---|---|---|
| Windows x64 | `install.ps1` | Run on a developer machine (Windows 11, Windows PowerShell 5.1) and in CI on `windows-latest` with Windows PowerShell 5.1 and PowerShell 7, against stand-in releases and the real v0.2.2, v0.2.3 and candidate binaries, including `Ctrl+C` and forced termination at each step. `install.sh` also runs there under Git Bash, with Linux simulated. |
| Linux x64 | `install.sh` | In CI on `ubuntu-latest` with dash, bash, ksh, BusyBox `sh` and zsh in `sh` mode, including signals at each step and a full small file system; before publication on `ubuntu-22.04` with the archives being released; after publication with the public command. |
| Linux arm64 | `install.sh` | In CI on `ubuntu-24.04-arm`, before publication on `ubuntu-22.04-arm` with the archives being released, after publication with the public command on `ubuntu-24.04-arm`. |
| macOS, Apple silicon | `install.sh` | In CI on `macos-latest` with `/bin/sh`, bash, dash, ksh and zsh in `sh` mode, and with `/bin/sh` running under Rosetta (which must still choose the Apple silicon archive); before and after publication as above. |
| macOS, Intel | `install.sh` | In CI and before publication on `macos-15-intel`, natively, with the Intel candidate and the real v0.2.2 and v0.2.3 Intel binaries; after publication with the public command. |

Every installer suite (`tests/installers/*.test.mjs`) runs on each of these; see [testing](testing.md#installers).

Windows on ARM64, 32-bit systems, other Linux processors and musl-based distributions are refused by the installers before anything is downloaded.

Real agents signed in and given real prompts (Claude Code, Codex CLI, OpenCode, Antigravity CLI) and the performance figures in [testing.md](testing.md) were measured on Windows only. In the [final qualification](final-qualification/RESULTS.md#fq-q05-native-agents-across-systems), Codex CLI, Claude Code, OpenCode, Gemini CLI and Antigravity CLI were started through their built-in profiles, without an account and with the adapters off, on the hosted runners of all five targets: drawn, typed into, resized, reopened after the browser was closed, run in a second working tree and stopped. The Antigravity profile is also tested with a stand-in program named `agy` on every target (AGY scenarios, [v1.0.0-rc.2 qualification](v1.0.0-rc.2-qualification.md)). Windows on Arm is not built yet; the x64 binary is expected to run under emulation, untested.

Words used here: *native* means run on a processor of that architecture; *emulated* means run through Rosetta or another translator; *simulated* means the installer is made to believe it runs on another system (`uname` and `sysctl` replaced), without running the binary; *cross-compiled* means built on another architecture.

### Integrations

| Platform | How the integration API, SDKs and adapters are tested |
|---|---|
| Windows x64 | In CI: the daemon's integration tests (EXT and HARD scenarios), both SDKs in projects of their own and the example adapter against a real daemon, the end-to-end tests of the new views and of terminal recovery. In the runtime qualification: the integration tests again, S-13, the integration measurements and S-14 for two hours. On a developer machine: Claude Code, Codex CLI and OpenCode with their adapters, the published v0.5.0 SDKs against v0.5.1 ([agent integrations](agent-integrations.md)). |
| Linux x64 | In CI as on Windows; after publication, the SDK packages attached to the release against the published binary. In the runtime qualification as on Windows, S-14 for two hours. |
| Linux arm64 | In the runtime qualification: the daemon's integration tests (EXT and HARD scenarios), S-13 and the integration measurements with a synthetic agent reporting through the adapter commands, S-14 for 30 minutes. |
| macOS, Apple silicon | In CI as on Windows. In the runtime qualification as on Windows, S-14 for two hours. |
| macOS, Intel | As Linux arm64. |

On every target, CI runs the release build, and the release workflow each published archive, through `scripts/published-check.mjs` (the upgrade of a v0.4.0 database, a token, its permissions, a stream ended by revocation, a token limited to a project that must use version 1.1 and pages by id, the command line, a portable profile holding no value or argument) and the example adapter ([testing](testing.md)).

## Browsers

The interface needs a browser from the last few years with WebSockets, ES2022 and Content Security Policy Level 3.

- **Tested:** Chromium (Playwright's build) on Windows, Linux x64, Linux ARM64 and both Macs; Microsoft Edge on Windows; Firefox on all five; WebKit (Playwright's build) on macOS Apple silicon and Intel. The release candidate's browser qualification runs the terminal liveness scenarios and the whole end-to-end suite in each of them; see [v1.0.0-rc.1-qualification.md](v1.0.0-rc.1-qualification.md).
- **Fixed in v1.0.0-rc.3, WebKit on macOS:** a terminal view could stay behind a full-screen program such as tmux after its tab was moved to another group (v1.0.0-rc.2, [FQ-F16](final-qualification/FINDINGS.md#fq-f16-n-07-reproduced-a-moved-terminal-view-behind-in-webkit)). A change of the scrollback setting reset the program's scrolling region in xterm.js; the view now keeps it. In WebKit, 0 views behind in 450 repetitions on the Apple silicon runner and in the 444 that ran on the Intel one, against 11 of 100 and 32 of 100 with v1.0.0-rc.2's terminal code; see the [v1.0.0-rc.3 audit](v1.0.0-rc.3-audit.md#fq-f16-a-moved-terminal-view-left-behind-in-webkit).
- **Known issue in WebKit on macOS Intel:** in the same campaigns, the first page of a new browser sometimes never loaded on the hosted Intel runner (6 of 450 repetitions with v1.0.0-rc.3's code, once in 100 with v1.0.0-rc.2), though the daemon answered the same page at once. In Final Qualification II (1 of 300 first loads), the packet headers showed the daemon's whole answer reaching WebKit's network process within 3 ms, after which the page never asked for its script; the stall is inside WebKit, and why is not known. Not seen in Safari (0 of 100), Chromium, Firefox or WebKit on Apple silicon ([audit](v1.0.0-rc.3-audit.md#the-first-page-load-in-webkit-on-macos-intel), [FQ2-F08](final-qualification-ii/FINDINGS.md#fq2-f08-a-first-page-load-that-stalls-inside-webkit-on-macos-intel)). The next load, in a new browser, succeeded every time; a reload in the same page was not tested. For 1.0.0 the maintainer accepted it as a known limitation, not fixed; WebKit and Safari stay supported, and it is to be looked at again for v1.1.0.
- **Safari:** Safari 27.2 on the macOS Apple silicon and Intel runners, driven by `safaridriver` ([final qualification](final-qualification/RESULTS.md#fq-q07-native-safari)): sign-in, a live terminal, typing, a resize reaching the program, leaving the page and opening it again, a second session, no page error. Only that check ran in Safari; the liveness scenarios and the end-to-end suite run in WebKit, the engine Safari is built on. Safari's own settings, extensions and release schedule are not covered, and the runners are virtual machines.
- **Copy and paste (v1.0.1):** the clipboard tests ([testing](testing.md)) run with real key presses in Chromium, Firefox and WebKit on all five targets, with the browser's own clipboard and with text that another program put on the system's clipboard. WebKit as built for Windows and Linux does not always paste on `Ctrl+Shift+V`, so it is tested with `Ctrl+V` only. Pasting was not tested in Safari itself.
- **Expected to work, not tested:** Chrome, Brave, Vivaldi and other Chromium browsers.
- **What ran where:** the whole end-to-end suite ran in each tested browser. Of the liveness scenarios, a page whose script is stuck, a page kept busy, a window taking control explicitly and a page answering again ran in all four engines; a page whose process the system suspends, a page slowed down by DevTools and a tab left in the background need DevTools to find the process, slow the page or start a browser without Playwright's focus emulation, so they ran in Chromium and Edge only.
- **Seen only on the hosted runners:** on the Windows runner, a page slowed down by DevTools sometimes went 30 to 38 seconds without sending anything, lost control to the window on screen and was never disconnected; on Linux and macOS it kept speaking every 10 seconds. On the macOS Apple silicon runner, a virtual machine that shares a few gigabytes of memory with a virtual graphics processor, WebKit at times ran out of memory for WebGL (the terminals concerned then drew with the DOM renderer) and was several times slower in some runs than in others. A physical Mac was not tested.

Terminals render with WebGL when the browser has hardware acceleration. When WebGL is unavailable, runs on the processor (SwiftShader, llvmpipe and similar software renderers, common in virtual machines, remote desktops and headless browsers), or the browser hands out a context that is lost from the start (WebKit in a macOS virtual machine without a usable graphics processor), they use xterm.js's DOM renderer, which costs far less processor time there.

In Safari and other WebKit browsers on macOS, `Tab` moves only between text fields unless Safari's setting "Press Tab to highlight each item on a webpage" is on; `Option+Tab` reaches every control, including the buttons of the interface's dialogs.

Shortcuts use `Ctrl` on Windows and Linux and `Cmd` on macOS. A browser can keep a combination for itself: Firefox opens a private window on `Ctrl+Shift+P`, so the palette needs another binding there or the palette button. The settings warn about combinations browsers are known to reserve; see [keyboard-shortcuts.md](keyboard-shortcuts.md).

`agent-bridge` opens the default browser with the operating system's mechanism (`ShellExecute` on Windows, `open` on macOS, `xdg-open` and friends on Linux). Without a desktop (SSH, servers), use `agent-bridge --no-browser` and open the printed link in a browser on the same machine. Agent Bridge only listens on the loopback interface, and using it from another machine is not a supported setup.

## Git

`git` on `PATH`, 2.36 or newer for working trees and the Git panel (2.35.2 or newer refuses repositories owned by other users). Agent Bridge uses the Git it finds and never downloads, bundles or updates one. With an older Git, projects, branches shown in the sidebar and sessions work as in v0.2.x, the Git features say which version they need, and `agent-bridge status` says so too. Without Git, Agent Bridge still starts and runs sessions in existing folders it already knows, and the interface explains that importing and cloning need Git.

The Git qualification ([testing.md](testing.md#git-integration)) ran on the five targets with the Git each runner provides: 2.56.1 on Linux x64 and ARM64, Windows and macOS Apple silicon, 2.55.0 on macOS Intel; and on both Macs again with Apple's Git (2.50.1 on Apple silicon, 2.39.5 on macOS Intel), which passes the same tests and scenarios (runtime qualification runs 47623123809 for v0.3.0 and 47683820282 for v0.4.0, with the same versions of Git). What differs between the platforms:

| | Windows | Linux | macOS |
|---|---|---|---|
| Letter case of paths | Insensitive: the same folder spelled differently is recognised as already tracked | Sensitive: another spelling is another folder | Insensitive (APFS default), as Windows |
| Branches differing only in case (`Feature/Case` next to `feature/case`) | Refused by Git (`branch_exists`) | Both exist | Refused by Git (`branch_exists`) |
| Folder names in decomposed Unicode (NFD) | Kept as written | Kept as written | Either form finds the folder |
| A destination longer than the usual limit | 305 characters: Git fails (`could not create leading directories`) and nothing is left behind; Git's `core.longpaths` and Windows long path support are not turned on by Agent Bridge | 1,105 characters: works | 1,123 characters: refused before Git runs (`unsafe_destination`), nothing created |
| A repository reached through a link | Junction: works; paths are shown resolved | Symbolic link: works, paths resolved | Symbolic link: works, paths resolved (`/private/var/…`) |
| A destination in a folder you cannot write to | Refused before Git runs (`unsafe_destination`), nothing created; since v0.4.0, checked by creating and removing a probe folder, because ACLs decide | Refused before Git runs (`unsafe_destination`), nothing created | Refused before Git runs (`unsafe_destination`), nothing created |

Timings on a repository of 50,000 files and 10,000 commits with 700 changed files (Q-05; median of five and, in parentheses, the longest; release build, hosted runners, v0.4.0, run 47683820282). Since v0.4.0, a request repeated within a second (30 seconds for a history page) reuses the first result, so for the diff, history and branches the median is the reused result and the longest is the read from Git; status is read from Git every time (`?refresh=true`):

| Operation | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| List the working trees | 5.2 ms (5.3 ms) | 5.5 ms (5.8 ms) | 69 ms (71 ms) | 33 ms (43 ms) | 30 ms (30 ms) |
| Status | 215 ms (230 ms) | 266 ms (299 ms) | 261 ms (1.3 s) | 262 ms (315 ms) | 216 ms (226 ms) |
| Diff of one file | 0.7 ms (9.6 ms) | 0.9 ms (8.6 ms) | 1.1 ms (36 ms) | 1.7 ms (36 ms) | 2.4 ms (26 ms) |
| History, first page of 100 | 0.9 ms (4.9 ms) | 1.0 ms (4.1 ms) | 1.3 ms (64 ms) | 2.1 ms (27 ms) | 2.8 ms (23 ms) |
| History, 100 commits from 9,000 deep | 2.3 ms (35 ms) | 2.4 ms (33 ms) | 25 ms (92 ms) | 15 ms (66 ms) | 13 ms (86 ms) |
| Branches | 0.8 ms (1.2 ms) | 0.9 ms (1.2 ms) | 1.2 ms (1.4 ms) | 2.1 ms (3.5 ms) | 3.4 ms (3.9 ms) |
| Compare from the common ancestor | 15 ms (15 ms) | 12 ms (13 ms) | 139 ms (150 ms) | 57 ms (66 ms) | 76 ms (81 ms) |
| Commit details | 6.6 ms (6.8 ms) | 6.5 ms (6.7 ms) | 78 ms (81 ms) | 39 ms (51 ms) | 39 ms (43 ms) |
| Create a working tree (checks out 50,000 files) | 2.0 s | 1.0 s | 24.6 s | 11.6 s | 15.6 s |
| Remove a working tree | 1.2 s | 987 ms | 11.7 s | 4.5 s | 6.9 s |

Creating and removing a working tree is Git writing or deleting the 50,000 files; Windows and the Macs are the slowest at it. The first status of a working tree on Windows took up to 1.3 s, later ones 261 ms. The v0.3.0 figures, from run 47623123809, are in [measurements/v0.3.0-git](measurements/v0.3.0-git).

With 1,001 branches, 21 working trees and 10 sessions in one repository (Q-07):

| | Linux x64 | Linux ARM64 | Windows | macOS Apple silicon | macOS Intel |
|---|---|---|---|---|---|
| Create a working tree | 111 ms (113 ms) | 111 ms (112 ms) | 972 ms (1.1 s) | 369 ms (772 ms) | 570 ms (683 ms) |
| List the working trees | 7.0 ms (7.7 ms) | 6.5 ms (7.0 ms) | 85 ms (88 ms) | 54 ms (57 ms) | 39 ms (42 ms) |
| List the branches | 3.1 ms (42 ms) | 3.4 ms (29 ms) | 3.6 ms (279 ms) | 5.5 ms (530 ms) | 6.0 ms (89 ms) |
| Read the 21 statuses at once | 249 ms | 111 ms | 2.1 s | 1.0 s | 574 ms |
| A commit made outside Agent Bridge announced (the monitor checks every 2 s) | 1.5 s | 1.5 s | 1.5 s | 1.5 s | 1.5 s |
| Daemon memory afterwards | 25.1 MiB | 23.4 MiB | 27 MiB | 23.2 MiB | 19.3 MiB |

At most six Git processes ran at once on every target. Since v0.4.0, reads take at most six of the eight places, which keeps two for operations, so reading 21 statuses at once takes longer than with v0.3.0 (159 ms on Linux x64, 1.6 s on Windows and 392 ms on macOS Apple silicon in run 47623123809).

On Windows, removing a working tree whose folder another program has open as its current folder deletes the files and the registration but not the folder; see [worktrees.md](worktrees.md#removing-a-managed-working-tree).

## Windows

- Terminals use **ConPTY**, the Windows pseudo-console (Windows 10 1809 or later). ConPTY is itself a terminal emulator: it re-renders the console at about 60 frames per second and re-encodes output, so the measured keystroke echo time has a floor of about one frame (≈ 16 ms at the 95th percentile, see [testing.md](testing.md)) and throughput is capped by ConPTY, not by Agent Bridge.
- ConPTY repaints its screen after a resize. Resizing while a program prints at full speed can therefore draw over a few lines ConPTY had just sent, and those lines are then missing from the scrollback; the screen is right. The runtime qualification found 12 to 19 lines missing in 4 of 23 runs of 20 resizes during 100,000 lines, and none without resizes ([audit F-09](v0.2.3-audit.md#f-09-on-windows-lines-missing-from-the-history-after-resizes-during-heavy-output)). The daemon delivers every byte ConPTY writes.
- ConPTY's throughput falls sharply when the processor is saturated: 30,000 lines took about 270 ms on an idle four-processor runner and 16.7 s with one busy loop per processor.
- Terminal output slows while Git is read without pause. On the hosted Windows runner, 100,000 lines with three clients reading Git took about three times as long as alone (2.7 to 3.7 times in the release candidate's qualification, as with v0.4.0 to v0.5.1), against 1.3 to 1.7 times on Linux and macOS. The cost follows the number of Git processes started, not processor time; which part of a Windows process launch holds the output back has not been found. Typing is not slowed: keystroke to echo stays the same with an agent using Git.
- Each session runs in a **Job Object** with *kill on close*: stopping a session or a crash of Agent Bridge ends every process the agent started, except helpers that deliberately leave the job (`CREATE_BREAKAWAY_FROM_JOB`).
- Hang-up closes the pseudo-console, which sends `CTRL_CLOSE_EVENT` to the attached programs.
- Supervision measures a session from its Job Object: processor time from the job's accounting, which includes processes that have already ended, and memory as the working set of each process still in the job. A helper that left the job is not counted ([resource-monitoring.md](resource-monitoring.md)).
- Programs built on MSYS2 or Cygwin, such as the `bash` and `vim` that come with Git for Windows, can lose the first key typed after the terminal is resized. Their runtime sometimes handles the console's resize notification together with the next key, and that key is lost. This happens in the runtime's console input handling, after ConPTY has applied the new size, so waiting before typing does not avoid it. With [`scripts/resize-probe.mjs`](../scripts/resize-probe.mjs) (20 runs per case, [results](measurements/resize-probe-windows-x64.json)), Git's bash lost the first key in 5 of 20 runs typed 50 ms after a resize and in 6 of 20 typed 500 ms after, and in none of the 40 runs typed without a resize. `cmd.exe` and Windows PowerShell lost none. In the v0.1.0 probes, Git's Vim lost it in 3 of 14 runs. Pressing the key again works. Native console programs, including the Node.js-based agents, are not affected.

  Agent Bridge does not hold keystrokes back to hide this. It sends fewer resizes instead: only the view in control resizes a terminal, a size that has not changed is never sent, switching tabs and restoring a maximized group send none, and dragging a divider resizes each terminal once, when the drag ends. Before v0.2.0, a drag with six pauses resized each of the two terminals six times.
- npm-installed agents are `.cmd` scripts; see [agent-profiles.md](agent-profiles.md#windows-cmd-launchers) for how they are launched and which arguments are refused.
- The data directory is `%LOCALAPPDATA%\AgentBridge`.
- The binary links the C runtime statically, so it does not need the Visual C++ Redistributable.
- Release binaries are not code-signed. SmartScreen may warn when a downloaded `agent-bridge.exe` is first run; check the checksum, then choose *More info → Run anyway*, or unblock the file in its properties.
- On a FAT32 or exFAT drive, Git refuses repositories with "dubious ownership" because those file systems record no owner. Agent Bridge reports such a project as unsafe instead of trusting it; mark it safe with `git config --global --add safe.directory <path>` if you trust it, or keep projects on NTFS.

## Linux

- Terminals use `openpty` through `portable-pty`. Each session gets its own session and process group.
- Stopping a session sends `SIGHUP` and `SIGCONT` to its process groups, then `SIGKILL` to the groups and to every process still in the terminal's session (found through `/proc`).
- If Agent Bridge is killed, the kernel hangs up the terminals; see [after a crash](#after-a-crash-on-linux-and-macos).
- Supervision measures a session from `/proc`: every process in the terminal's session or descended from its first process, recognised by process id and start time. A process that left the session and was re-parented is not counted.
- The data directory is `$XDG_DATA_HOME/agent-bridge` (by default `~/.local/share/agent-bridge`), created with mode `0700`; `daemon.json` is `0600`.
- Under sustained load (S-15: a dozen sessions with output, Git reads, event streams and clients for hours), the daemon's memory on Linux rises for two to three hours and then levels off, at about 170 MiB in the qualification. glibc keeps memory freed by the daemon's threads in per-thread arenas; starting Agent Bridge with `MALLOC_ARENA_MAX=2` in its environment held it at about 120 MiB in the same scenario, but the daemon then used 44% more processor time and answered a little later (keystroke to echo at the 95th percentile 1.3 ms instead of 0.9 ms), in one run of each. Agent Bridge does not set it itself.

### After a crash on Linux and macOS

When the daemon is killed or crashes, nothing runs its stop sequence. The kernel closes the master side of each pseudo-terminal, which hangs the terminal up: the session leader and the terminal's foreground process group receive `SIGHUP` and `SIGCONT`, and later reads and writes on the terminal fail. Almost every agent and shell exits at that point. Processes that do not are:

- programs that ignore or handle `SIGHUP` (for example anything started with `nohup`);
- processes in a background process group of the session, such as a shell's background jobs, which are not sent `SIGHUP`;
- processes that left the session with `setsid` or daemonized themselves.

Such a process keeps running with init (or the nearest subreaper) as its parent. Agent Bridge does not restart it and does not look for it: on the next start the session is only marked `interrupted`. Agent Bridge never kills a process from a PID it saved before the crash, because the PID may have been reused by an unrelated program by then, and a saved PID alone does not prove that a process belongs to a session.

Every process an agent starts inherits the variable `AGENT_BRIDGE_SESSION_ID`, unless it clears its environment. To look for leftovers after a crash, list the processes that carry it; a process whose parent is now init (`PPID` 1) or a subreaper was left behind by a session that no longer has a terminal:

- Linux: `grep -a -o "AGENT_BRIDGE_SESSION_ID=[0-9a-f-]*" /proc/[0-9]*/environ 2>/dev/null` prints `/proc/<pid>/environ:AGENT_BRIDGE_SESSION_ID=<session id>`; `ps -o pid,ppid,command -p <pid>` shows the process.
- macOS: `ps -E -ww -o pid=,ppid=,command= | grep AGENT_BRIDGE_SESSION_ID=` (not verified on a Mac for this release).

Check what a process is before you end it.

Mechanisms that would end these processes automatically were considered and not used in v0.2.0:

- `PR_SET_PDEATHSIG` (Linux only) signals only the direct child, and it fires when the *thread* that started the child exits, not the process. The daemon's worker threads come and go, so it could kill healthy sessions.
- Running each session in its own cgroup (Linux) needs a systemd user manager or delegated cgroups, which not every system has, and macOS has no equivalent.
- A watchdog process per session that kills the session when the daemon disappears can itself be killed together with the daemon (for example by the out-of-memory killer or `kill` of the whole process group), and it puts one more process between the daemon and every agent.

## macOS

- As on Linux, except that processes left in a terminal's session after its process groups were killed cannot be enumerated, so only the process groups are killed.
- A crash of Agent Bridge hangs up the terminals as on Linux, with the same exceptions; see [after a crash](#after-a-crash-on-linux-and-macos).
- Supervision measures a session with `libproc`: every process in its first process's process group or descended from it, recognised by process id and start time, with processor times converted with the system's Mach timebase (Intel and Apple silicon differ). A process that left the process group and was re-parented is not counted.
- The data directory is `~/Library/Application Support/AgentBridge`.
- Release binaries are not signed or notarized. A binary downloaded with a browser is quarantined by Gatekeeper; remove the attribute after checking the checksum: `xattr -d com.apple.quarantine agent-bridge`. `install.sh` downloads with `curl`, which does not quarantine files, and changes no Gatekeeper setting.

## Building from source

Rust 1.94 or newer and Node.js 24 or newer (for the web interface) on any of the platforms above. See [CONTRIBUTING.md](../CONTRIBUTING.md).
