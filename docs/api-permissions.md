# Permissions of the integration API

An [integration token](api-authentication.md) has two limits, both checked by the daemon on every request, never by the client:

- **scopes**: which kinds of data it may read;
- **resources**: which projects, working trees, sessions or runs it may see.

Nothing is allowed by default: a token with no scope can only call `/info` and `/capabilities`. There is no administrator scope, and no scope lets a token change anything.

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

A route the token's scopes do not allow answers `403 insufficient_scope`, whatever the resource.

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

A token limited to one run sees its session only while that run is the session's latest. Once the session starts another run, the session's state, current run, exit and metrics describe a run the token does not reach: the session, its metrics and the later runs then answer `404 not_found` to that token and leave its lists, while its own run, events and notifications stay readable (HARD-23; before v0.5.1 the session stayed visible).

The limit applies everywhere data is returned (EXT-05, EXT-06, EXT-07):

- **Details.** Asking for a resource the token may not see answers `404 not_found`, exactly as for one that does not exist, so a token cannot test which identifiers exist.
- **Lists.** Resources outside the token's reach are left out. The answer has no total that would count them.
- **Filters.** A filter is narrowed to the token's reach, never widened: asking for the events of a project outside it returns no event, not an error that confirms the project exists.
- **Events and notifications.** An event or notification is returned only if the project, working tree, session or run it concerns is within reach. Events about no project at all (Agent Bridge itself starting or stopping) are seen only by tokens with all projects.
- **Subscriptions.** The same rule is applied to each event before it is sent on a stream.
- **Aggregates.** Change counts, metrics and run lists are given only for a resource within reach.
- **Position in the journal.** A token for all projects pages events by their sequence, which counts every event of the computer, and gets `latest`, the newest sequence. A token limited to some resources must use version 1.1 of the API for events, notifications and streams: it pages by event id, gets no sequence, no `latest` and no bound of the journal, and a cursor it was not given is refused the same way as one that does not exist, so it learns nothing of activity outside its reach (HARD-20, HARD-21). See [version 1.1](integration-api.md#version-11) and [event stream security](event-stream-security.md).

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

A token is not a sandbox. A program running under your user account can also read Agent Bridge's data folder and the owner token. Scopes limit what a program you gave a token can do through the API; they do not protect you from a program you should not run. See [integration-security.md](integration-security.md).
