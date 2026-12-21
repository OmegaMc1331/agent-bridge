# Security

Agent Bridge runs programs that can read and change your code, and shows their terminals in a browser. This page says what it protects against, how, and what it does not protect. To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## Threat model

Agent Bridge is made for one person on their own computer. It protects against:

- **web pages** open in the same browser, which can send requests to `localhost`;
- **other computers** on the network;
- **other users** of the same computer;
- **secrets leaking** into logs, addresses or browser history.

**It does not protect against programs running under your own account.** They can read the data folder, tokens included, as they can read your agents' own credentials. Agent Bridge is not a sandbox: an agent can do whatever you could do in a terminal.

## Network exposure

- The server listens on `127.0.0.1` and `[::1]` only.
- Every request must name `localhost`, `127.0.0.1` or `[::1]` with the right port as its `Host`. This stops DNS rebinding.
- A request that carries an `Origin` must come from Agent Bridge's own page. Other web pages cannot use the API or open a terminal, and no CORS header is ever sent.
- Agent Bridge contacts no outside service: no telemetry, no AI provider, no remote notification.

## Authentication

Every route except the health check and the sign-in exchange needs a token.

1. `agent-bridge` asks the daemon for a sign-in link, which works once and for two minutes.
2. The link carries its code in the URL fragment, which browsers never send to servers. The page removes it from the address bar at once.
3. The page exchanges it for a browser token, valid for 30 days and extended while in use. **Sign out**, in the settings, revokes it.

The command line uses its own token, made at each start and written to `daemon.json`, readable only by you. Tokens come from the system's random generator. Browser and integration tokens are stored only as SHA-256 digests, and no token appears in addresses or logs.

## Browser hardening

- The interface is built into the binary and loads nothing from another site. A strict Content Security Policy forbids inline scripts, framing and outside connections.
- Terminal output and names are drawn as text, never as HTML.
- A link in a terminal opens only if it is `http:` or `https:`, after a confirmation that shows the address.

<a id="agents-and-their-credentials"></a>
## Agents

- Agent Bridge never asks for, stores or forwards API keys. Agents use their own login.
- It never adds arguments to an agent, and none that skip approvals. An [adapter](agent-integrations.md) you turned on adds only the option or variable it documents, which changes nothing in what the agent may do.
- Your environment is passed to the agent and not stored. **The variables of a profile are stored in plain text**; the interface shows only their names until you ask for the values. Keep keys out of profiles.

<a id="running-programs"></a>
Programs are started directly, never through a shell. A command name is looked up on `PATH` only, so a repository cannot substitute its own program. Arguments that `cmd.exe` would change are refused for Windows `.cmd` launchers.

<a id="workspace-features-v020"></a>
## Clipboard, search and export

- **Paste.** The browser hands over the text when you paste; Agent Bridge never asks to read the clipboard, and never logs the text. Pasted text cannot end its own paste and press Enter: the end marker it may hold is made harmless.
- **Search** runs in the page. What you search for is not sent anywhere.
- **Export** keeps only colours and styles, so that printing the file cannot act on your terminal.

## Logs

Logs record starts, stops, identifiers and errors, for seven days. They never hold terminal input or output, tokens, sign-in codes or variable values, at any log level.

## Git

Agent Bridge changes a repository only when you ask it to: creating a branch, creating, switching or removing a working tree, or cloning. It never commits, merges, rebases, resets, fetches, pushes or deletes a branch, and never uses `--force`. It refuses to remove a working tree that has changes, and never deletes one it did not create ([Git integration](git-integration.md#remove-one)).

- Git runs with a list of arguments, never through a shell, and never asks for credentials. File names are passed as names, not patterns.
- A repository cannot make Agent Bridge run its diff programs, `core.fsmonitor` or the `ext` and `fd` transports. Variables that would point Git elsewhere, such as `GIT_DIR`, are removed.
- **Hooks run.** Git runs the repository's `post-checkout` hook when a working tree is created or switched, and its filters, as in your terminal. Only open repositories you trust.
- **`safe.directory` is respected.** A repository owned by someone else is refused, and Agent Bridge never changes your Git configuration.
- Credentials in a clone URL are removed before it is shown, stored or logged.

[Git operations](git-operations.md#how-git-is-run) lists the exact options, limits and checks.

<a id="directory-browsing"></a>The folder picker shows folder names only, never file names or contents.

<a id="supervision-v040"></a>
## Supervision

Supervision observes from outside: process state, the time of the last output, resources and Git changes. Events, notifications and exports never hold terminal output, prompts, arguments, variables, file contents or diffs. Notification rules can only notify.

<a id="integrations-v050"></a>
## Integrations

Other programs read Agent Bridge through a separate API, with tokens that you create.

- A token has only the read permissions you give it, and can be limited to some projects, a working tree, a session or a run. Nothing it can do starts, answers or approves anything.
- Web pages cannot use this API, whatever token they have.
- An adapter's credential can only report events from a closed list, for one run, and ends with that run.
- An imported profile or a manifest runs nothing. A profile must be reviewed before it can start a session.

**Revoking a token** takes effect at once and ends its streams. It is confirmed only once it is on the disk, so a restart cannot undo it. If it can be saved nowhere, the answer is `503 revocation_not_saved`: **the token is refused only until Agent Bridge stops**, and you must revoke it again ([troubleshooting](troubleshooting.md#a-revocation-or-a-deletion-answers-503)).

[Security of integrations](integration-security.md) lists each threat and what answers it.

<a id="hardening-v051"></a>
## Deleted data

Deleting a session removes its rows, but SQLite can keep the old bytes in the database file and its backups until the space is reused. [Compacting the database](data-management.md#compacting-the-database) removes them from the file.

## Installers

The installers download only from GitHub over HTTPS, and check the archive against the checksums of the same release. They need no administrator rights and never touch your data. The binaries carry a build provenance attestation, but **no code signature** ([trust model](installation.md#trust-model)).

<a id="release-candidate-v100-rc1"></a>
## More

- [Event stream security](event-stream-security.md): what revocation, expiry and a slow client do to a stream.
- [Security invariants](v1.0.0-rc.4/SECURITY-INVARIANTS.md): the exact guarantees of revocation and storage, and their limits.
- [Architecture](architecture.md#the-daemon): the HTTP headers, tokens and size limits in detail.
- [Release process](release-process.md): how the build pipeline is protected.
