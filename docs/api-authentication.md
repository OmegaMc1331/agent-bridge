# Authentication of the integration API

Every request to the [integration API](integration-api.md) carries a credential in the `Authorization` header:

```
Authorization: Bearer abt_3f9a51c07e2b8d14_<64 hexadecimal characters>
```

Agent Bridge accepts three kinds of credential there, and only there:

| Credential | Made by | Can |
|---|---|---|
| Integration token (`abt_…`) | You, in Settings → API tokens or with `agent-bridge token create` | Read what its [scopes](api-permissions.md) and resources allow |
| Owner token | The daemon at each start, in `daemon.json` in the data folder | Read everything; used by the `agent-bridge` command |
| Adapter credential (`aba_…`) | The daemon, for one run of one session with an adapter | Send [adapter events](adapter-protocol.md) for that run only |

A token in the URL, in a cookie or in any other header is ignored. The sign-in of the web interface does not work on the integration API (`403 browser_session_refused`), and integration tokens and adapter credentials do not work on the internal API the interface uses (`401`).

## Integration tokens

A token has a public id (16 hexadecimal characters, 64 bits), a secret (64 hexadecimal characters, 256 bits, from the operating system's random generator), a name you choose, a set of scopes, the resources it may see, a creation time, an expiry and the time it was last used.

- **Shown once.** The full token is shown when it is created and never again: not in the list, not in the API, not in logs or diagnostics. Agent Bridge keeps only the SHA-256 digest of the secret and compares digests in constant time. If you lose a token, revoke it and create another.
- **Expiry.** 7, 30, 90 (the default) or 365 days, or never. An expired token is refused with `401 token_expired`. Every event subscription open with it is sent `token_expired` within about a second of the expiry, then ends, whether it is busy or silent (HARD-12, HARD-13); before v0.5.1 that could take up to a minute.
- **Revocation.** Revoking a token takes effect at once: the next request gets `401 token_revoked`, and every event subscription open with it receives `token_revoked` and ends, also in the middle of a replay of past events or while its client is not reading, and what was waiting to be sent to it is dropped (EXT-02, EXT-08, EXT-10, HARD-08 to HARD-11). See [event stream security](event-stream-security.md). Since v1.0.0-rc.4 this does not wait for the database. The revocation takes effect in memory first; then it is written to `revocations.pending` in the data folder and synced to the disk; only then is it answered as done. The database receives it afterwards, also when it is busy, and a restart applies what the database did not get yet: a revocation answered as done holds after any stop of Agent Bridge. If it cannot be saved anywhere, the answer is `503 revocation_not_saved`. The token is then refused until Agent Bridge stops, and the message asks you to revoke it again. See the [security invariants](v1.0.0-rc.4/SECURITY-INVARIANTS.md). A revoked or expired token can be deleted from the list; deleting a token revokes it first.
- **Last used.** Updated in memory on each request and written to the database at most once a minute.
- **Limits.** 200 tokens, names of 1 to 80 characters.

A token cannot create, change, list or revoke tokens, change its own scopes or resources, read the owner token, change a setting, turn an adapter or integration on, register one, change an agent profile or start anything: none of these exist on the integration API, and the routes that do them refuse integration tokens.

### Creating one

In **Settings → API tokens**, choose **Create token**, give it a name that says which program uses it, tick the permissions it needs, choose all projects or some, and an expiry. The token is shown once with a **Copy** button.

![Creating a token: a name, the read scopes each with what it allows (sessions, events and notifications chosen), all projects or only some, and an expiry](images/token-create.png)

![Settings → API tokens with two tokens: one for all projects with three scopes, one limited to a project with two; each shows when it was created, when it expires and when it was last used, never its secret](images/tokens.png)

From the command line:

```sh
agent-bridge token create --name "Status bar" --scope sessions:read,events:read --expires-in-days 30
agent-bridge token create --name "CI dashboard" --scope sessions:read --project 0b6f…
agent-bridge token list
agent-bridge token revoke 3f9a51c07e2b8d14
```

`agent-bridge token scopes` lists the scopes. The command line asks the daemon with the owner token; it never needs, and never accepts, a secret as an argument.

### Keeping one

Give a program its token through an environment variable (`AGENT_BRIDGE_TOKEN`, which both SDKs read) or a file only you can read. Do not put it in a repository, a command line (other users may see process arguments), a URL or a shared shell history. Anyone who has the token and can reach the port can use it until it expires or you revoke it, so give each program its own token with the fewest scopes and projects it needs.

## The owner token

The daemon writes a new random owner token to `daemon.json` in the data folder at each start; it is valid until the daemon stops. Only your user account can read the data folder. The `agent-bridge` command uses it for its read commands and for the commands that manage tokens, integrations and profiles. Programs should use their own integration token instead: an owner token cannot be limited or revoked other than by restarting Agent Bridge.

## Adapter credentials

When a session starts with a profile whose adapter is on, the daemon makes a credential for that run and gives it to the agent's process in `AGENT_BRIDGE_ADAPTER_TOKEN`, with `AGENT_BRIDGE_URL`, `AGENT_BRIDGE_ADAPTER`, `AGENT_BRIDGE_SESSION_ID` and `AGENT_BRIDGE_EXECUTION_ID`. It is kept in memory only, never written to the database, to a file or to the session's launch configuration (EXT-18).

It is bound on the server to one adapter, one session and one run: it can only post events whose `source`, `session_id` and `execution_id` are those (`403 binding_mismatch` otherwise), and it cannot read anything. It ends when the run ends, when the adapter is turned off, when Agent Bridge stops, or after seven days, whichever comes first; after that it gets `401 credential_expired`. A restarted session gets a new one.

The agent's child processes inherit the variables, as they inherit everything in its environment. Any program the agent runs could therefore report events for that run, and nothing more. See [integration-security.md](integration-security.md).

## Requests that are refused before any credential is checked

- A `Host` header that is not `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>` (DNS rebinding).
- An `Origin` header or any `Sec-Fetch-*` header: browsers always send one of them, so a web page cannot call the integration API even with a stolen token (`403 browser_requests_refused`).
- A read with a body over 4 KiB, or an adapter event over 64 KiB (`413`).
