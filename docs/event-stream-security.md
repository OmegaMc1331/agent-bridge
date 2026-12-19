# Event stream security

`GET /api/integrations/v1/events/stream` sends supervision events to an integration as server-sent events (see [the integration API](integration-api.md#following-events)). This page says when a stream stops serving a caller, what a caller can learn from a stream and from event pages, and how these are tested. It describes v0.5.1, which fixed findings F-02, F-03 and F-05 of the [v0.5.1 audit](v0.5.1-audit.md).

## When a stream stops

| Cause | What the client receives last | When |
|---|---|---|
| The token is revoked (or deleted) | `token_revoked` (`"reason": "revoked"`) | At once: revocation wakes every stream of the token before anything is written, so a busy or failing database does not delay it (since v1.0.0-rc.4) |
| The adapter run of a credential ends | `token_revoked` (`"reason": "run_ended"`) | At once |
| The token expires | `token_expired` (`"reason": "expired"`) | Within about a second of its expiry time, quiet or busy |
| The client leaves the stream unread | `too_slow` (`"reason": "consumer_too_slow"`) | After 60 seconds without room in its queue |
| The journal cannot be read | `resync_required` (`"reason": "read_failed"`) | As soon as the read fails |
| Agent Bridge stops | `shutdown` | At once |
| The client goes away | nothing | The subscription is released when the connection closes |

After any of these, the stream sends nothing else and closes. A client that wants to go on reads what it missed with `GET /events` and opens a new stream; for `token_revoked` and `token_expired` it needs another token.

### The order of checks

Revocation and expiry are checked at every step a stream takes, not only while it waits:

1. **When the stream opens.** The request is authenticated like any other; a revoked or expired token gets `401` and no stream (HARD-08). The stream then subscribes to revocations, to shutdown and to the live journal **before** it looks at the token again, so a revocation made at any moment after the request was authenticated reaches it.
2. **During the replay** of what the client missed, read from the database 500 events at a time. Before each event is queued, the token is checked.
3. **While waiting for room** in the client's queue (64 events), the stream wakes on a revocation, on a shutdown, at the token's expiry time (reading the clock again at least every second, so a changed clock or a computer waking from sleep is noticed), and after 60 seconds without progress.
4. **When an event is handed to the connection.** The response side checks the token again before taking each event from the queue. When a stream ends, everything still queued is dropped.

From the moment a revocation takes effect, or a token's expiry time passes, no event is handed to the connection. A revocation takes effect in memory before it is written anywhere ([security invariants](v1.0.0-rc.4/SECURITY-INVARIANTS.md)). Events handed over before that moment may still be in the operating system's buffers or already received; Agent Bridge cannot take back what was sent, and does not claim to.

### Resources

A stream that ends releases its subscription slot (10 per token, 100 in all), its queue and its task: at once for a revocation, a run end or a shutdown, within a second for an expiry, and within 60 seconds for a client that stopped reading. A client that falls behind the live journal is caught up from the database, not from memory, so a slow client holds at most its queue of 64 events.

## Continuity

Delivery is at least once and in order within a stream, never exactly once. When a stream cannot promise that the client missed nothing, it says so with `resync_required` instead of carrying on:

| Reason | When | Then |
|---|---|---|
| `cursor_expired` | The resume point is older than the oldest event kept | The stream follows from now |
| `cursor_ahead` | The resume point is newer than the newest event (a restored database) | The stream follows from now |
| `cursor_unknown` | The event given as resume point (1.1) is not kept, or not within the token's reach | The stream follows from now |
| `retention_gap` | During a replay, retention deleted events not yet replayed | The replay goes on with what is left |
| `read_failed` | The journal could not be read | The stream ends |

Before v0.5.1, a replay that failed to read the journal went on as if it had succeeded, and events deleted by retention during a replay were skipped without a word (HARD-14, HARD-15).

## What a token can learn

Event sequences number every event of the computer. A token limited to some projects, a working tree, a session or a run that could see sequences would learn how much happens in places it may not read: the newest sequence, the gaps between two of its events, the bounds of a page. In v0.5.0, which spoke only version 1.0 of the API, `latest`, `before`, `after`, `sequence`, the `id` of stream events, `ready` and `resync_required` carried such numbers to every token, whatever its reach.

In version 1.1 (`Agent-Bridge-API-Version: 1.1`):

- a token that reaches every resource still sees sequences;
- any other token gets events without `sequence`, notifications without `event_sequence`, pages without `latest`, stream events whose `id` is the event's own id, and `ready` and `resync_required` without sequence bounds; it pages with `after_id` and `before_id`, the ids of events and notifications it was given;
- an id it may not reach, or that is no longer kept, answers `410 cursor_unknown`, exactly like an id that never existed, so a cursor cannot be used to probe for events of other projects;
- a numeric cursor from such a token is refused (`400 invalid_cursor`), and such a token that does not ask for 1.1 gets `400 api_version_required` on `/events`, `/events/stream` and `/notifications` instead of version 1.0 answers.

A cursor is an id the token was given, checked against the token's reach on every use. It is not a secret and not an encoding of anything: Agent Bridge does not sign, encrypt or encode cursors, and needs not, because a cursor gives no access the token does not already have.

### What remains observable

- **Timing.** A token sees when its own events happen. Response times were measured as a channel for 1.0.0-rc.1 ([RC-F08](v1.0.0-rc.1-audit.md#rc-f08-response-times)): a token limited to some projects, a working tree or a session reads only its own sessions, so its requests no longer slow down with activity elsewhere. Its notifications still take about 4% longer after many notifications elsewhere, and a session of another project answers some 25 µs slower than one that does not exist. No delay is added to hide such differences.
- **Ids.** Event ids are random UUIDs; they carry no count or order.
- **Its own resources' history.** A token limited to one run sees that run's events and only those (HARD-23); a token limited to a project sees events of that project's sessions and working trees, including those of sessions deleted since.

## How it is tested

| Scenario | Test |
|---|---|
| HARD-08 revocation before the replay | `hard08_a_token_revoked_before_its_replay_receives_nothing` |
| HARD-09 revocation during the replay | `hard09_revoking_a_token_during_replay_stops_the_replay`: 30,000 events, revoked after the first; the replay stops and ends with `token_revoked` within 5 seconds |
| HARD-10 revocation between replay and live | `hard10_revoking_between_replay_and_live_delivery_sends_no_live_event` |
| HARD-11 revocation while the client is stalled | `hard11_revoking_while_the_consumer_is_stalled_frees_the_subscription_at_once`: the subscription slot is free within seconds, not after the 60-second wait |
| HARD-12 expiry of a quiet stream | `hard12_a_silent_stream_ends_within_a_second_of_its_token_expiring` |
| HARD-13 expiry of a busy stream | `hard13_a_busy_stream_sends_nothing_that_happened_after_its_token_expired` |
| HARD-14 retention during a replay | `hard14_events_removed_by_retention_during_replay_are_reported` |
| HARD-15 a failed read during a replay | `hard15_a_replay_that_cannot_read_the_journal_says_so_and_can_resume` |
| HARD-20 scoped pages | `hard20_a_scoped_token_pages_with_ids_and_learns_nothing_of_other_projects` |
| HARD-21 invalid, altered and foreign cursors | `hard21_cursors_a_token_cannot_use_are_refused` |
| Unit tests of the stream | `an_ended_outbox_drops_what_it_holds_and_refuses_more`, `delivery_sends_nothing_queued_once_the_caller_lapses`, `an_expiring_token_interrupts_a_silent_stream_when_it_expires` |
| Under load for two hours | S-14 revokes and lets expire subscriptions among a hundred, while twenty clients saturate the API, and measures how long each takes to be told ([runtime qualification](runtime-qualification.md#s-14-prolonged-runtime-and-integration-recovery)) |

Run against the v0.5.0 stream, HARD-09, HARD-11, HARD-12, HARD-13 and HARD-14 fail and HARD-15 never ends, since the replay carried on silently after the failed read. HARD-10 passes with v0.5.0 too: the token was already checked between the replay and live delivery.
