# Security of integrations

v0.5.0 opens Agent Bridge to programs other than its own interface: integrations that read through a token, and adapters that report what agents do. This page says what protects what, and what does not. It adds to [security.md](security.md), whose protections (loopback only, `Host` and `Origin` checks, authenticated HTTP and WebSocket, content security policy, no permissive CORS) are unchanged and still checked by the same tests.

## What is new

- A second API, `/api/integrations/v1`, for native programs only, separate from the internal API the interface uses.
- Integration tokens, scoped and revocable, stored as digests.
- Adapter credentials, one per run, in memory only.
- Built-in adapters that add a command-line option or an environment variable to the sessions Agent Bridge launches, pointing at files in its own data folder.
- A local registry of integrations described by manifests, and portable profiles.

Nothing new listens on the network, calls a remote service or sends telemetry. Agent Bridge downloads nothing, runs no code from a manifest or a profile file, and loads no plugin or library.

## Threats and what answers them

| Threat | Answer | Checked by |
|---|---|---|
| A web page you visit calls the integration API, with or without a stolen token | Requests with `Origin` or any `Sec-Fetch-*` header are refused before the token is read; `Host` must be a loopback name with the right port (DNS rebinding); no CORS headers are ever sent | EXT-01, security suite of v0.2.0 onward |
| A token leaks | It works only on the integration API, only for its scopes and resources, until it expires or you revoke it; revocation takes effect on the next request and ends its streams at once, during a replay too, with nothing more handed over; an expired token's streams end within about a second of the expiry ([event stream security](event-stream-security.md)) | EXT-02, EXT-05, EXT-06, EXT-08, EXT-10, HARD-08 to HARD-13 |
| A token is guessed or forged | 256-bit secret from the operating system; only a SHA-256 digest is stored; compared in constant time; a wrong token gets the same `401` whatever is wrong | EXT-01, EXT-02 |
| An integration reads more than it was given | Every route checks its scope; every answer is filtered by resource: details answer `404` as for a missing resource, lists leave out, filters narrow, events and notifications are filtered one by one, also on streams; a token limited to some resources gets no global sequence or count and pages by id, with cursors checked against it; a token limited to one run loses the session once a later run starts | EXT-05, EXT-06, EXT-07, HARD-20 to HARD-23 |
| An integration raises its own privileges | No route of the integration API creates or changes tokens, settings, adapters, integrations or profiles; the internal routes that do refuse integration tokens; `agent-events:write` cannot be put in a token | EXT-01, EXT-02, EXT-05 |
| A busy or hostile integration slows the terminals | Per-caller and global limits on rate, concurrency and subscriptions, refused at once with `429`; small request bodies; 30-second request limit; Git status read through the shared, limited Git reads at background priority | EXT-11, EXT-12, S-13 |
| A client stops reading its event stream | A bounded buffer per subscription; the daemon waits at most 60 seconds for room, but a revocation ends the subscription at once and an expiry within a second, and what was queued is dropped; a client that falls behind is caught up from the database, not from memory | EXT-10, HARD-11, S-13 |
| An adapter reports for another session or run, or pretends to be another adapter | The credential is bound on the server to one adapter, session and run; anything else is `403 binding_mismatch` | EXT-18, EXT-19 |
| An old credential reports into a new run | Credentials end with their run, with the adapter being turned off, and with the daemon; a new run gets a new credential and starts unknown | EXT-20, EXT-23 |
| Replayed, duplicated, late or reordered events corrupt the state | Event ids are deduplicated per run; with a `sequence`, older events are answered `stale` and ignored; the adapter's clock is shown, never trusted for order | EXT-21, EXT-22 |
| An adapter leaks prompts, tool arguments or messages | The protocol has no field for them: unknown fields are refused, `detail` takes a value from a closed list or nothing; the built-in adapters filter before sending; nothing an adapter receives is logged or stored | EXT-18, EXT-24 |
| Oversized or malformed requests | 4 KiB for reads, 64 KiB for an adapter event, 64 KiB for a manifest, 1 MiB for a profile file; strict schemas everywhere | EXT-11, EXT-29, EXT-31 |
| A manifest or profile runs code | A manifest describes and cannot name a program; a profile is data, never run on import, and must be reviewed before it can start a session; the review covers the version shown, and changing what the profile runs needs a new one | EXT-29, EXT-31, HARD-19 |
| An exported profile carries a secret | The default export holds no variable value, no argument and the program by its file name only, whatever they look like; a custom export holds only the fields picked, shown first as the file itself | EXT-30, HARD-16 to HARD-18 |
| An adapter breaks your agent setup | Built-in adapters change no file of the agent; they add an option or a variable to the sessions Agent Bridge launches; turning one off removes only the files Agent Bridge wrote, and keeps any it finds changed | EXT-26, EXT-27 |
| Agent Bridge being down blocks the agent | Hooks and notify commands give up after about two seconds, print nothing and exit 0 whatever happens; since v1.0.0-rc.3 they also end at most four seconds after they start when the agent keeps their input open | EXT-25, RC3-14 |

## What is not protected

- **Programs running as you.** Agent Bridge is not a sandbox. Any program running under your user account can read the data folder, including the owner token in `daemon.json` and the database, and can reach the loopback port. Tokens limit what a program you gave one can do through the API; they do not protect you from a program you should not run.
- **The agent's children.** An adapter credential is in the agent's environment, which every process the agent starts inherits. Any of them can report events for that run, and nothing more: the credential reads nothing and works for no other run.
- **What an adapter receives.** A hook or plugin receives what the agent gives it, which can include prompts, tool arguments and messages. The built-in adapters drop all of that before sending, and Agent Bridge would refuse it anyway, but the adapter itself sees it. An adapter you write is responsible for not passing it on.
- **Other users on a shared computer.** The port is on the loopback interface, which every local user can reach; they need a valid token for the integration API, and the data folder is readable by you only (owner-only permissions on Unix, your profile folder on Windows).
- **Exactly-once delivery.** Event streams deliver at least once, in order; a client must skip what it already saw. An adapter event that could not be sent is lost.

## Privacy

Agent Bridge stores and logs, for agent events, only the event type, its `detail` from a closed list, the adapter, the session, the run and the times. It never stores or logs hook input, prompts, conversations, transcripts or their paths, tool names or arguments, messages, tokens or credentials. What an agent shows in its terminal is another matter: as for every session since v0.2.0, the session's screen and scrollback are kept until the session is deleted, adapter or not. The tests send synthetic secrets through every hook and check that no file in the data folder, the logs included at the most verbose level, contains them (EXT-24); the real qualification with Claude Code checked the same on real data ([agent-integrations.md](agent-integrations.md#claude-code)).

Diagnostics show counts (active credentials, open subscriptions, refused requests), never contents.
