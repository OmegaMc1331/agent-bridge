# API tokens and permissions

Programs you run read Agent Bridge through the [integration API](integration-api.md), with a token you create. A token can only read, and only what you allow. This page says how to make one, what it may see, and how it ends.

- [Create a token](#creating-one)
- [Scopes](#scopes) and [resources](#resources): what a token may read
- [What no token can do](#what-no-token-can-do)
- [Expiry and revocation](#integration-tokens)
- [Other credentials](#other-credentials): the owner token and adapter credentials

<a id="creating-one"></a>
## Create a token

1. In **Settings → API tokens**, choose **Create token** and name it after the program that uses it.
2. Tick the permissions it needs, choose all projects or some, and an expiry.
3. Copy the token. It is shown only once.

![Creating a token: a name, the read scopes each with what it allows (sessions, events and notifications chosen), all projects or only some, and an expiry](images/token-create.png)

From the command line:

```sh
agent-bridge token create --name "Status bar" --scope sessions:read,events:read --expires-in-days 30
agent-bridge token create --name "CI dashboard" --scope sessions:read --project 0b6f…
agent-bridge token list
agent-bridge token revoke 3f9a51c07e2b8d14
```

<a id="keeping-one"></a>
**Keep it private.** Give it to the program through the `AGENT_BRIDGE_TOKEN` environment variable, which both SDKs read, or a file only you can read. Do not put it in a repository, a command line or a URL. Give each program its own token.

The program sends it in one header; a token anywhere else is ignored:

```text
Authorization: Bearer abt_3f9a51c07e2b8d14_<64 hexadecimal characters>
```

## Scopes

| Scope | Allows | Routes |
|---|---|---|
| `projects:read` | Read project names and folders | `/projects`, `/projects/{id}` |
| `repositories:read` | Read which repositories the projects use | `/repositories`, `/repositories/{id}` |
| `worktrees:read` | Read working tree names and folders | `/worktrees`, `/worktrees/{id}` |
| `git:status:read` | Read the branch and change counts of a working tree | `/worktrees/{id}/status` |
| `sessions:read` | Read sessions, their process state, terminal activity and reported agent state | `/sessions`, `/sessions/{id}` |
| `executions:read` | Read the runs of sessions and how they ended | `/sessions/{id}/executions` |
| `metrics:read` | Read processor and memory use of sessions | `/sessions/{id}/metrics` |
| `events:read` | Read and follow supervision events | `/events`, `/events/stream` |
| `notifications:read` | Read notifications | `/notifications` |
| `agent-events:write` | Report what an agent is doing, for one run only | `POST /agent-events` |

`agent-events:write` cannot be put in a token: only the [adapter credential](api-authentication.md#adapter-credentials) of a run has it, and that credential has no other scope. `agent-bridge token scopes` and `GET /capabilities` list the scopes.

Nothing is allowed by default: a token with no scope can only call `/info` and `/capabilities`. A route the token's scopes do not allow answers `403 insufficient_scope`, whatever the resource.

## Resources

| Resources | The token sees |
|---|---|
| All projects (the default) | Everything its scopes allow, including projects added later |
| Some projects | Those projects, their repositories, working trees, sessions, runs, events and notifications |
| One working tree | That working tree, the sessions in it, their runs, events and notifications |
| One session | That session, its runs, events and notifications |
| One run of a session | That run, with its events and notifications; the session, its state and its metrics only until the session starts a later run |

The interface offers all projects or a choice of projects. The command line also offers one working tree (`--worktree`) or one session (`--session`); the internal API offers a run too, for tools that hand a token to one run.

A token limited to a working tree, a session or a run does not see projects or repositories at all: their names and folders stay hidden even though the session belongs to one.

A token limited to one run sees its session only while that run is the session's latest. Once the session starts another run, the session's state, current run, exit and metrics describe a run the token does not reach: the session, its metrics and the later runs then answer `404 not_found` to that token and leave its lists, while its own run, events and notifications stay readable.

The limit applies everywhere data is returned:

- **Details.** Asking for a resource the token may not see answers `404 not_found`, exactly as for one that does not exist, so a token cannot test which identifiers exist.
- **Lists.** Resources outside the token's reach are left out. The answer has no total that would count them.
- **Filters.** A filter is narrowed to the token's reach, never widened: asking for the events of a project outside it returns no event, not an error that confirms the project exists.
- **Events and notifications.** An event or notification is returned only if the project, working tree, session or run it concerns is within reach. Events about no project at all (Agent Bridge itself starting or stopping) are seen only by tokens with all projects.
- **Subscriptions.** The same rule is applied to each event before it is sent on a stream.
- **Aggregates.** Change counts, metrics and run lists are given only for a resource within reach.
- **Position in the journal.** A token for all projects pages events by their sequence, which counts every event of the computer, and gets `latest`, the newest sequence. A token limited to some resources must use version 1.1 of the API for events, notifications and streams: it pages by event id, gets no sequence, no `latest` and no bound of the journal, and a cursor it was not given is refused the same way as one that does not exist, so it learns nothing of activity outside its reach. See [version 1.1](integration-api.md#version-11) and [event stream security](event-stream-security.md).

## What no token can do

Scopes only read. Whatever its scopes and resources, an integration token cannot:

- start, stop, restart or delete a session, type into a terminal or read what it prints;
- run a command, a shell or a Git operation, or read a diff or file contents;
- read environment variables, profile arguments, credentials, other tokens or the owner token;
- create, change or revoke tokens, including its own;
- turn an adapter or integration on or off, register one, or change an agent profile or a setting;
- approve, refuse or answer anything an agent asks.

Those operations exist only on the internal API used by the interface and the `agent-bridge` command, which integration tokens cannot call.

## Choosing scopes

Give each program its own token with the least it needs:

| Program | Scopes | Resources |
|---|---|---|
| A status bar showing which agents wait for you | `sessions:read` | All projects |
| A script that follows what happens in one repository | `events:read` | That project |
| A dashboard of runs and resource use | `sessions:read`, `executions:read`, `metrics:read` | Some projects |
| A tool that reacts to Git changes in a working tree | `worktrees:read`, `git:status:read`, `events:read` | That working tree |

**A token is not a sandbox.** A program running under your account can also read the data folder and the owner token. Scopes do not protect you from a program you should not run ([security of integrations](integration-security.md#what-is-not-protected)).

<a id="integration-tokens"></a>
## Expiry and revocation

- **Expiry** is 7, 30, 90 (the default) or 365 days, or never. An expired token gets `401 token_expired`, and its event streams end within about a second.
- **Revocation** takes effect at once. The next request gets `401 token_revoked`, its event streams end, and what was waiting to be sent is dropped ([event stream security](event-stream-security.md)). It is answered as done only once it is on the disk, so it holds after any stop of Agent Bridge. If it can be saved nowhere, the answer is `503 revocation_not_saved`: the token is refused only until Agent Bridge stops, and you must revoke it again ([security invariants](v1.0.0-rc.4/SECURITY-INVARIANTS.md)).
- **Deleting** a token from the list revokes it first.
- **Storage.** Agent Bridge keeps only the SHA-256 digest of the secret. If you lose a token, revoke it and create another.
- **Limits.** 200 tokens, with names of 1 to 80 characters. The time of last use is saved at most once a minute.

<a id="other-credentials"></a>
## Other credentials

| Credential | Made by | Can |
|---|---|---|
| Integration token (`abt_…`) | You | Read what its scopes and resources allow |
| Owner token | The daemon, at each start | Read everything; used by the `agent-bridge` command |
| Adapter credential (`aba_…`) | The daemon, for one run | Report [adapter events](adapter-protocol.md) for that run |

The sign-in of the web interface does not work on the integration API (`403 browser_session_refused`). Integration tokens and adapter credentials do not work on the interface's internal API (`401`).

### The owner token

It is in `daemon.json`, in the data folder, readable only by you, and valid until the daemon stops. Use integration tokens for your programs: the owner token cannot be limited or revoked.

### Adapter credentials

When a session starts with a profile whose adapter is on, the daemon makes a credential for that run and gives it to the agent's process in `AGENT_BRIDGE_ADAPTER_TOKEN`, with `AGENT_BRIDGE_URL`, `AGENT_BRIDGE_ADAPTER`, `AGENT_BRIDGE_SESSION_ID` and `AGENT_BRIDGE_EXECUTION_ID`. It is kept in memory only, never written to the database, to a file or to the session's launch configuration.

It is bound on the server to one adapter, one session and one run: it can only post events whose `source`, `session_id` and `execution_id` are those (`403 binding_mismatch` otherwise), and it cannot read anything. It ends when the run ends, when the adapter is turned off, when Agent Bridge stops, or after seven days, whichever comes first; after that it gets `401 credential_expired`. A restarted session gets a new one.

The agent's child processes inherit the variables, as they inherit everything in its environment. Any program the agent runs could therefore report events for that run, and nothing more. See [security of integrations](integration-security.md).

## Requests that are refused before any credential is checked

- A `Host` header that is not `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>` (DNS rebinding).
- An `Origin` header or any `Sec-Fetch-*` header: browsers always send one of them, so a web page cannot call the integration API even with a stolen token (`403 browser_requests_refused`).
- A read with a body over 4 KiB, or an adapter event over 64 KiB (`413`).
