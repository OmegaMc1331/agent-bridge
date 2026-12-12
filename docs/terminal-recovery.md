# Terminal recovery

A terminal view in the interface reaches its session through a WebSocket (`/ws/v1/sessions/{id}`, see [the terminal protocol](terminal-protocol.md)). This page says what the view does when that connection fails, how long each step may take, and what it never does. It describes v0.5.1, which replaced an unbounded connection attempt (finding F-01 of the [v0.5.1 audit](v0.5.1-audit.md)) with the contract below.

## What went wrong before

In v0.5.0 a connection attempt had no deadline and no handler for a socket that failed before opening. An attempt that the browser left pending (opened by neither side, refused by neither side) stayed pending: the view said "Connection lost. Reconnecting…" and never tried again. This was seen once in CI, in Firefox on macOS after a daemon restart (F-15 of the [v0.5.0 audit](v0.5.0-audit.md#summary-of-findings)). A page reload opened a new connection.

## Stages and deadlines

Each attempt goes through three stages, each with its own deadline:

| Stage | Ends when | Deadline |
|---|---|---|
| Opening | the socket opens | 5 seconds |
| Attaching | the daemon sends `attached` (the token was accepted and the client registered) | 5 seconds |
| Synchronizing | the first snapshot has been written into the terminal | 10 seconds |

The view is then **live**. When a deadline passes, or the socket closes or fails at any stage, the attempt is abandoned and another is scheduled. A view never waits on a socket without a deadline.

## Retries

- Delays grow from 0.25 seconds, doubling, up to 5 seconds: 0.25, 0.5, 1, 2, 4, 5, 5… They start again from 0.25 seconds after an attempt reaches the live stage, and when the page's event stream reconnects to the daemon (the daemon is back, so the view tries at once instead of waiting out its delay).
- One attempt at a time per view: scheduling a retry cancels the previous timer, and starting an attempt abandons the previous one.
- A view that is closed (its tab, group or window) cancels its timer and abandons its attempt; nothing is scheduled for it afterwards.
- A view whose session has ended (`exit` received, or the session is exited, failed or interrupted) stops retrying and shows the last stored screen.

## Abandoned attempts

Abandoning an attempt clears its deadline, detaches the socket's handlers and closes the socket (code 1000). Every handler also checks, before doing anything, that its socket is still the current one. So an obsolete attempt whose answer arrives late cannot write into the terminal, change the view's state or size, send input, or become the controller: its messages are dropped. The daemon detaches a client when its connection closes; if the closed client was the controller, control passes to a visible client.

A page closes its sockets when it unloads, and the operating system closes them when the browser process ends. A page that froze without closing is caught by the daemon instead: a page speaks at least every 10 seconds, and one that has said nothing for 30 seconds is unresponsive and gives control to a view on screen; after 120 seconds it is disconnected with code `4001`. When it speaks again it does not take control back by itself ([liveness](terminal-protocol.md#liveness)). Another window can take control at any time with **Take control**.

## Sessions that ended while the view was away

When the view reconnects to a session that is no longer running, the daemon answers with `attached` (`client_id: null`), the last stored snapshot and `exit`, then closes the connection. The view shows that screen and the session's end state and stops retrying. A session left *interrupted* by a daemon that was killed is shown as interrupted, with its process id cleared; it is never restarted by reconnecting, by reloading or by the daemon starting again. Restarting is your decision (**Restart**).

## What is kept

The terminal's history is kept by the daemon, not by the view: each attempt starts from a snapshot of the whole terminal (scrollback, both screens, modes) and continues with the output from that point, so nothing printed while the view was away is lost or shown twice. Input typed while the view is not live is not sent; it is not queued for later either.

## How it is tested

- **Unit tests** (`connection.test.ts`, "TerminalConnection attempts"): a socket that never opens, one that opens but is never attached, one whose first screen never arrives, everything a replaced attempt does later, a daemon restart during an attempt, a fresh attempt when the page reaches the daemon again, waiting for a token, a view closed while reconnecting, and one socket with bounded delays over a hundred failed reconnections. Seven of these nine tests fail with the v0.5.0 connection code.
- **End-to-end** (`web/e2e/terminal-recovery.spec.ts`, Chromium and Firefox, HARD-01 to HARD-07): the page's terminal socket goes through a route the test controls. It is dropped a hundred times; every twenty-fifth attempt is held before `attached` or before the snapshot until its deadline passes. Each cycle must come back live with exactly one connection and control, input typed every tenth cycle must reach the agent exactly once, and the daemon must see one client at the end. A socket the daemon refuses is retried with growing delays. The daemon is killed while an attempt waits for `attached`, then started again: the session must be interrupted, its process gone, the view ended and nothing relaunched. No page error may be logged.
- **Runtime qualification**: S-04 reloads in the middle of 100,000 lines, and S-13 drops and reconnects the view every tenth of a second while integrations read and subscribe (HARD-32); the final screen and history must be exact.
- **Prolonged runtime** (S-14): for two hours, clients type into ten sessions and must get every echo back; they reconnect after the daemon is stopped and after it is killed, while event sockets are closed and reopened at random. See [runtime qualification](runtime-qualification.md#s-14-prolonged-runtime-and-integration-recovery).
