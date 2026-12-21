# Security

Agent Bridge runs programs that can read and change your code, and it exposes their terminals over HTTP. This page describes what it protects against, how, and what it deliberately does not do. To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## Threat model

Agent Bridge is designed for one person on their own computer. It defends against:

- **web pages** open in the same browser, which can make requests to `localhost` (cross-site request forgery, cross-site WebSocket hijacking, DNS rebinding);
- **other machines** on the network;
- **other local users** on a shared machine, who can reach the loopback interface;
- secrets leaking into logs, the database, URLs, browser history or `Referer` headers.

It does not defend against software already running as your user account: such software can read the data directory, including the CLI token, just as it could read your shell history or your agents' own credentials.

## Installers

`install.ps1`, `install.sh` and the uninstallers are short scripts meant to be read; [installation](installation.md#trust-model) shows how to download, read and then run them, or pin them to a commit.

- They download only over HTTPS (TLS 1.2 or newer, certificates checked) from `api.github.com` and `github.com` for this repository, and refuse a redirect to plain HTTP. No option changes the address or turns verification off. A test-only variable that points them at a local stand-in accepts nothing but `http://127.0.0.1:<port>` or `http://localhost:<port>`.
- They install only an archive whose SHA-256 matches exactly one well-formed line of the `SHA256SUMS` file of the same release. That file is published by the release workflow next to the archives, so it detects damaged or mismatched downloads but is not an independent signature. The binaries are not signed or notarized.
- Archives are listed before extraction; absolute paths, `..`, links and special files are refused, and only the binary is extracted, into a private temporary directory (`mktemp -d`, or a new folder under the user's temporary directory on Windows).
- Options are validated (SemVer versions, absolute directories, flag values) and never evaluated; downloaded data is never evaluated either. The only programs they run are the system tools they need and the Agent Bridge binary itself (`--version`, `status --json`).
- They need no administrator rights or `sudo`, change only the install directory, the user `PATH` (Windows, `HKEY_CURRENT_USER`) or marked lines in shell startup files, never the execution policy, SmartScreen, Defender or Gatekeeper, and never touch the data directory.
- They send nothing except the GitHub requests (with the user agent `agent-bridge-installer`), print no secrets, and never stop a running Agent Bridge.
- Two operations on the same install directory never overlap: each takes a lock inside the directory before reading what is installed, so another spelling of the path, a link or a junction leads to the same lock. A lock whose owner cannot be proven gone is never removed automatically. A replacement is journaled, and a backup is removed only once the binary in place has the SHA-256 the journal expects. See [Installer transactions](installer-transactions.md).
- The new binary and the backup are created under names that include the process number or a random identifier, with exclusive creation, so they never overwrite an existing file; they are removed only when the journal names them. A file is never deleted because of its `.new` or `.old` suffix alone.
- Release archives and `SHA256SUMS` carry a GitHub build provenance attestation from v0.2.2, which `gh attestation verify <file> --repo OmegaMc1331/agent-bridge` checks. It records which workflow built a file; it is not a code signature, and the installers do not depend on it. No signing key is stored in the repository.

## Network exposure

- The server listens on `127.0.0.1` and `[::1]` only, never on `0.0.0.0` or another interface. A test connects to the machine's non-loopback address and asserts that nothing answers.
- **Host check.** Every request must carry a `Host` of `localhost`, `127.0.0.1` or `[::1]` with Agent Bridge's port. A hostile domain that re-points its DNS to `127.0.0.1` (DNS rebinding) is refused with 403.
- **Origin check.** A request that carries an `Origin` header (every cross-site fetch, form post and WebSocket handshake does) must come from Agent Bridge's own origin. Anything else is refused with 403, so other web pages cannot drive the API or open a terminal.
- **No CORS.** The server never sends `Access-Control-Allow-*` headers; preflight requests are refused.

## Authentication

Every endpoint except `GET /api/v1/health` and `POST /api/v1/auth/exchange` needs a token. There are two kinds, each 32 bytes from the operating system's random number generator, hex encoded:

- **The CLI token** is created each time the daemon starts and written to `daemon.json` in the data directory (owner-only permissions on Unix; on Windows the data directory is in your per-user profile). The command-line tool uses it.
- **Browser tokens** are obtained through a one-time sign-in link:
  1. `agent-bridge` (or `agent-bridge open`) asks the daemon for a **launch code**: single use, valid for 120 seconds, at most 32 outstanding.
  2. It opens `http://localhost:7432/#launch=<code>`. The code is in the URL **fragment**, which browsers never send to servers or put in `Referer` headers. The page removes it from the address bar and history with `history.replaceState` before doing anything else.
  3. The page exchanges the code for a browser token and keeps it in `localStorage`. The daemon stores only its SHA-256 hash.
  4. Browser tokens last 30 days and are extended while in use. "Sign out" in Settings revokes the token on the daemon.

A link that was already used or has expired shows a sign-in screen that tells you to run `agent-bridge open`. A page opened without a link gets the same screen.

Tokens are sent as `Authorization: Bearer` on HTTP requests and in the `Sec-WebSocket-Protocol` header for WebSockets (browsers cannot set other headers there). Apart from the exchange response that hands a browser its own token, tokens never appear in URLs, logs or API responses.

## Browser hardening

Every response carries:

```
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline';
  img-src 'self' data:; font-src 'self' data:; connect-src 'self' ws://127.0.0.1:<port> ws://localhost:<port>;
  manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: no-referrer
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
```

API responses are also `Cache-Control: no-store`. The interface is compiled into the binary; it loads nothing from a CDN or any other site and contains no inline scripts. Terminal output is drawn by xterm.js, never inserted as HTML, and an ESLint rule forbids `innerHTML`, `outerHTML` and `dangerouslySetInnerHTML` in the codebase. A hyperlink in terminal output (OSC 8) can be opened only if it is an `http:` or `https:` address: xterm.js ignores every other scheme, `javascript:` included, and asks for confirmation, showing the address, before it opens one in a new window that has no access to the page.

On a page opened at `http://[::1]:<port>`, WebSocket access relies on CSP Level 3, where `'self'` covers the same host's `ws:` URLs. Bracketed IPv6 addresses are not valid CSP host sources, so they are not listed.

## Agents and their credentials

- Agent Bridge **never asks for, stores or forwards API keys**, Git tokens or other credentials. Agents keep using their own login state, exactly as in a terminal.
- It **never adds arguments** to an agent's command line, in particular none that skip permission prompts or approvals. Each agent asks for confirmation exactly as it would in a terminal, and you answer it yourself. The one exception, since v0.5.0, is an [adapter](agent-integrations.md) you turned on for the profile: it adds the single option or variable it documents (`--settings` for Claude Code and `OPENCODE_CONFIG_DIR` for OpenCode, pointing at files in Agent Bridge's data folder; `-c notify=…` for Codex, pointing at the `agent-bridge` command), plus the run's adapter credential in the environment. None of them changes what the agent may do. See [integration-security.md](integration-security.md).
- Agents inherit your environment, as they would in a terminal. That environment is **not stored**: a session's launch snapshot holds only the overrides written in its profile. Tests check that a secret placed in the daemon's environment appears in no file of the data directory.
- Profile environment overrides *are* stored, in plain text, in the local database. Since v0.2.0 their **values are write-only in the API**: profile and session listings, events and the `Debug` output used in logs carry the names only, and the values are returned by a single endpoint (`GET /api/v1/agents/{id}/environment`) that the profile editor calls when you choose *Show values*. The editor shows values as password fields. This keeps values off the screen and out of responses that do not need them; it is **not encryption**, and anyone who can read the data directory can read them. The editor says so and asks you to keep API keys and tokens out of profiles: agents read their own credentials. Agent Bridge does not implement its own encryption for them.
- The editor marks an override that replaces a variable the daemon already has in its environment, so that an override does not hide an inherited value by accident.

## Running programs

- Programs are started directly with an argument vector, **never through a shell**, and no command line is built by joining user text.
- A bare command name is looked up on `PATH` only, never in the project directory, so a repository cannot plant an `agent.exe` that runs instead of your agent.
- Windows `.cmd` and `.bat` launchers (how npm installs CLIs) must run through `cmd.exe`, which re-parses the command line. Arguments containing characters that `cmd.exe` expands even inside quotes (`%`, `!`), double quotes or line breaks are refused for such launchers rather than escaped. Other arguments are quoted following the Microsoft C runtime rules.
- Input sizes are bounded: names 80 characters, commands 1,024, at most 64 arguments of 4,096 characters and 64 environment variables of 8,192. Names and commands may not contain control characters, arguments no line breaks or NUL characters. Request bodies are limited to 256 KiB and WebSocket messages to 1 MiB.

## Workspace features (v0.2.0)

- **Names are untrusted.** Project, session, profile and layout names are shown as text by React, never as HTML, in the sidebar, tabs, the palette, dialogs and toasts. Exported file names are built from the session name, with every character other than an ASCII letter, a digit, `.`, `-` or `_` replaced by `-`.
- **Layouts are validated by the daemon** before they are stored: node identifiers, split ratios, at most 8 groups and 32 tabs per group, each session at most once; tabs of unknown sessions are dropped. At most 50 saved layouts. Opening a layout never starts, stops or restarts a process.
- **Concurrent windows.** Workspace saves carry a revision and a stale save is refused with `409`, so an old tab cannot overwrite a newer workspace. Preferences are changed with merge patches under a lock and validated as a whole (ranges, an allow-list of characters for the font family, at most 64 shortcut overrides with validated names and key combinations).
- **Find in terminal** runs entirely in the page. The search text is never sent to the daemon, the agent or the logs. Patterns are limited to 200 characters, and regular expressions that can take exponential time (back-references, a repeated group that repeats inside or has alternatives) are refused before they run.
- **Pasting** reads the clipboard only when you paste: the browser hands the text over with the paste itself, so Agent Bridge never asks for the permission to read the clipboard. The text goes to the terminal that has the focus and is not logged or kept by the page. Text that holds the end marker of a bracketed paste (`ESC [ 201 ~`) cannot end it early and press Enter: its escape character is replaced by the symbol `␛`.
- **Export** is rendered by the daemon for one session and returned to the signed-in browser as `text/plain`; the browser offers it as a download, so nothing is written to disk without your action. The `.ansi` format keeps only colour and style sequences: cursor movement, window titles, hyperlinks, clipboard and every other control sequence are removed, so viewing the file cannot run anything or change the terminal that shows it. Exporting does not modify the session's history and covers no other session.
- **Shortcuts and the palette** run the same commands as the buttons. A destructive command (stop, restart, delete) opens the same confirmation from every entry point, and shortcuts are ignored while a dialog is open.
- **Unread markers and visibility** are derived from output offsets and visibility reports on the authenticated terminal socket; they carry no terminal content.

## Logs

Logs (`logs/daemon.<date>.log`, seven days kept) record lifecycle events: start-up, sessions starting and ending, errors. They **never contain terminal input or output, tokens, launch codes or environment variable values**. A test types a unique marker into a session with logging at its most verbose setting (`AGENT_BRIDGE_LOG=trace`) and checks that neither the marker nor any credential reaches the log files. Set `AGENT_BRIDGE_LOG` (for example `debug`) to change the level.

## Git

Agent Bridge runs the `git` executable found on `PATH`; it never downloads, bundles or updates Git. Every command runs:

- with an argument list, never through a shell, with standard input closed and no console window on Windows;
- with `GIT_TERMINAL_PROMPT=0`, so Git never asks for credentials (authentication uses your credential helper or SSH agent; Agent Bridge never sees or stores credentials), `GIT_PAGER=cat` and `LC_ALL=C`;
- without the environment variables that would point Git at another repository, index, object store or configuration (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_CONFIG*`, `GIT_EXTERNAL_DIFF`, `GIT_TRACE*` and similar), even if the daemon was started with them;
- with `-c core.fsmonitor=false` (a repository's configuration cannot make Git run a monitor program), `-c protocol.ext.allow=never -c protocol.fd.allow=never` (no command-executing transports) and `--literal-pathspecs` (a file name is never read as a pattern);
- for reads, with `--no-optional-locks` and `GIT_OPTIONAL_LOCKS=0`, so reading never rewrites the index of a repository an agent is working in, and `GIT_NO_LAZY_FETCH=1`, so a partial clone never fetches during a read;
- for diffs, with `--no-ext-diff --no-textconv`, so no external diff or conversion program configured in the repository runs;
- with a time limit (15 to 60 seconds for reads, 30 seconds for branch creation, 10 minutes for creating, switching or removing a working tree, 30 minutes for a clone) and a limit on the output it may return; at most eight Git processes run at once, at below-normal priority on Windows and with a niceness of at least 10 on Linux and macOS, so Git never takes the processor from terminals.

The browser names working trees by their id, never by a path. A file path it sends must be relative and stay inside the working tree; an untracked file is read only if it is a regular file inside it (a link is shown as a link, not followed), and paths reach Git after `--`, as literal paths. A new working tree's folder must be an absolute path without `.` or `..`, must not exist yet or be an empty folder, and must not be inside a `.git` folder, another working tree of the repository, Agent Bridge's data or install directory, or a system directory. A branch name or revision starting with `-`, or containing control characters, is refused before Git sees it; new branch names are checked with `git check-ref-format`, and revisions are resolved with `rev-parse --verify` before use.

**Changes are explicit.** Agent Bridge changes a repository only when you ask it to: creating a branch, creating, switching or removing a working tree, cloning. It never commits, merges, rebases, resets, cleans, stashes, fetches, pulls, pushes, prunes, repairs or deletes branches, and it never passes `--force` to Git. Removal is refused while a session runs in the working tree, while it has uncommitted or untracked files, or during a merge, rebase or similar; a working tree it did not create is only ever forgotten, never deleted. See [git-operations.md](git-operations.md).

**Hooks.** Git runs the repository's own hooks during `git worktree add` (`post-checkout`) and `git checkout` (`post-checkout`) when switching branches, exactly as it would in your terminal. Agent Bridge does not disable them, because that would change what your repository expects, and does not add any. Only create working trees in repositories whose hooks you trust, as you would before running Git there yourself.

**`safe.directory`.** Git's protection against repositories owned by another user is respected: such a repository is refused with `unsafe_repository` and an explanation instead of being trusted silently, and Agent Bridge never changes `safe.directory`, `core.hooksPath` or your identity. File systems that do not record owners (exFAT, FAT32, some network shares) make Git treat every repository on them as owned by someone else; adding the folder to `safe.directory` yourself is then the way to use it.

Clone URLs must use `https`, `http`, `ssh`, `git` or `file` (or the `user@host:path` SSH form). Credentials embedded in a URL are removed before the URL is displayed, stored or written to an error message. Removing a project never deletes files.

## Supervision (v0.4.0)

Supervision ([supervision.md](supervision.md)) observes sessions from the outside: process state from the operating system, terminal activity from the time of the last output, resources from the process table, Git changes from the repository monitor. It does not read what a terminal shows.

- **What is stored.** Runs, events, notifications and rules hold names (session, profile, project, working tree, branch), ids, times, exit codes and signals, the program's file name, counts and the error text of a failed launch, cut to 300 characters. They **never hold terminal output, typed input, prompts, model responses, environment variables or their names, command-line arguments, tokens, file contents or diffs**. Summaries are built by the daemon from these fields only; nothing an agent prints can reach an event.
- **Tests with a synthetic secret.** A daemon test (SUP-25) starts a session whose environment holds a unique marker, passes the variable's name on its command line and prints the marker; the end-to-end scenario types a marker into a shell that echoes it. Both check that the marker, and the variable name, are absent from events, notifications, runs, the overview, the JSON and CSV exports and the daemon's logs.
- **Same authentication.** Every supervision, notification and rule route needs a signed-in browser or the CLI token, and the event stream carries supervision messages only to authenticated sockets (SUP-26). They go through the same host and origin checks as the rest of the API.
- **Rules cannot act.** A notification rule only creates a notification. No rule, threshold or event stops, restarts, types into or answers a session, and no supervision code calls those paths.
- **Exports.** The JSON and CSV exports are produced only when you ask, for the filters you chose, at most 10,000 events, and returned as a download. CSV cells that a spreadsheet would read as a formula (starting with `=`, `+`, `-`, `@`, a tab or a carriage return) are prefixed with `'`.
- **Desktop notifications** are shown by the browser from the page's origin with the session or working tree name and the event summary, which is what a lock screen may show; they are off until you turn them on, and nothing goes through a push service.
- **Bounded.** The event queue, the batch size, page sizes, the export, the number of rules, the in-memory histories and the stored history are all bounded, and old history is removed by age and count ([supervision-events.md](supervision-events.md#guarantees)), so a noisy session cannot fill the disk or the daemon's memory.
- **Process reading** uses the operating system's process table or the session's job object, limited to the session's own process tree; it never opens another process's memory, command line or environment.
- **No outside service.** Supervision sends nothing anywhere: no telemetry, no AI service, no remote notification service.

## Integrations (v0.5.0)

- **A separate API for programs.** `/api/integrations/v1` takes integration tokens, adapter credentials and the command line's owner token, never a browser session; requests a browser sends (`Origin` or `Sec-Fetch-*` headers) are refused whatever the token, and the `Host` checks above apply. Integration tokens cannot use the internal API.
- **Tokens** are 256-bit secrets from the operating system, stored as SHA-256 digests, compared in constant time, shown once, limited to read scopes and optionally to some projects, a working tree, a session or a run, and revocable at once. A revocation takes effect before anything is written, and is answered as done only once it is on the disk, so a restart cannot undo it ([security invariants](v1.0.0-rc.4/SECURITY-INVARIANTS.md)). No scope manages tokens, settings, adapters, integrations or profiles.
- **Adapter credentials** exist in memory only, for one adapter, session and run, and end with the run, the adapter or the daemon. They can only report events from a closed list with no free text.
- **Nothing is run from data.** Manifests describe and cannot name a program; imported profiles cannot start a session until reviewed; no plugin, library or download is loaded.
- **No outside service.** Integrations add no telemetry, remote service or network listener.

The full threat model of integrations, and what it does not protect, is in [integration-security.md](integration-security.md).

## Hardening (v0.5.1)

- **Event streams follow the token.** A stream checks its token before each event it queues and before each event it hands over, also during a replay of past events and while its client is not reading; revocation ends it at once and expiry within about a second, and what was queued is dropped. A replay that cannot read the journal, or finds events removed by retention, says so instead of going on silently. See [event stream security](event-stream-security.md).
- **A limited token learns nothing of the rest of the computer.** With version 1.1 of the integration API, which such tokens must use for events, notifications and streams, it pages by event id and gets no sequence, no count and no bound of the journal; a cursor it was not given is refused like one that does not exist.
- **A token for one run** loses the session once the session starts a later run ([api-permissions.md](api-permissions.md)).
- **Profile export guesses nothing.** The default export holds no variable value, no argument and no program path; anything more is picked field by field and shown as the file before it is saved. A review of an imported profile covers it as it was shown: changing what it runs needs a new review. See [profile format](profile-format.md).
- **Refusals reach the client.** A request refused for its token or a limit is answered after its body is read (within the size limit and 30 seconds), so the client gets `401` or `429` and its `Retry-After`, not a reset connection.
- **Terminal connections have deadlines.** A view never waits on a socket without a deadline, abandoned attempts are closed and ignored, and input is never queued for later. See [terminal recovery](terminal-recovery.md).
- **Dependencies are audited.** CI runs `cargo audit` on the Rust crates and `npm audit` on the web interface and the TypeScript SDK; the first run found two advisories against serde_json, fixed in v0.5.1.
- **What deleted data leaves behind.** Deleting a session, or replacing its saved screen, removes the rows, but SQLite can keep the old bytes in unused pages of the database file, and in its write-ahead log and the backups of earlier versions, until it reuses that space. Someone who can read your data folder may find text of deleted terminal screens there. Agent Bridge does not turn on SQLite's `secure_delete`, which would not reach the log or the backups. `agent-bridge data compact`, run while Agent Bridge is stopped, rewrites the database and empties the log so neither holds deleted data; `agent-bridge data remove-backup` deletes a backup you no longer need. To remove everything, stop Agent Bridge and delete the data folder. See [data management](data-management.md).

The audit behind these changes is in [v0.5.1-audit.md](v0.5.1-audit.md).

## Release candidate (v1.0.0-rc.1)

- **A frozen page cannot hold a terminal.** A terminal page must speak at least every 10 seconds; after 30 seconds of silence it gives control to a window on screen, after 120 seconds it is disconnected, and when it answers again it does not take control back by itself. A frozen tab can no longer keep another window from typing, and keystrokes it sends while another window has control never reach the agent. See [liveness](terminal-protocol.md#liveness).
- **A limited token reads only its own sessions.** A token limited to some projects, a working tree or a session used to have every session read and then filtered, so the time its requests took grew with activity elsewhere (ten times as long after 600 runs in another project). It now reads only those it may see. What timing still reveals is measured in the [audit](v1.0.0-rc.1-audit.md#rc-f08-response-times); no artificial delay is added.
- **The build pipeline.** Every GitHub Action is pinned to a commit, checkouts keep no credentials, and only the publishing jobs can write. Release archives have checksums and build provenance attestations, but no SBOM, and builds are not bit-for-bit reproducible ([release process](release-process.md)).
- **A probe of the boundaries.** [`scripts/security-probe.mjs`](../scripts/security-probe.mjs) starts a build on a temporary data folder and checks from outside what this page promises: the security headers, Host and Origin checks, tokens on every route, socket and stream, and that nothing listens beyond the loopback interface. Its result on the candidate is in [`docs/measurements/v1.0.0-rc.1/security-probe`](measurements/v1.0.0-rc.1/security-probe).

The audit of the candidate, area by area, is in [v1.0.0-rc.1-audit.md](v1.0.0-rc.1-audit.md#security-audit).

## Directory browsing

The folder picker lists directory names and whether each is a Git repository. It never returns file names or contents.
