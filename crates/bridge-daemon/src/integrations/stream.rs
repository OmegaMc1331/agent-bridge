//! The event stream: supervision events as Server-Sent Events, in sequence
//! order, resumable from the last sequence a client saw.

use std::collections::VecDeque;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::Extension;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use bridge_core::model::now_ms;
use bridge_core::supervision::SupervisionEvent;
use bridge_storage::EventQuery;
use futures_util::stream;
use parking_lot::Mutex;
use serde_json::json;
use tokio::sync::{Notify, broadcast, watch};
use uuid::Uuid;

use super::contract::{self, Contract, IdCursors};
use super::{Access, Caller, Lapse, Scope};
use crate::App;
use crate::error::{ApiError, ApiQuery};
use crate::supervision::{self, EventsQuery};
use crate::views::Event;

pub const HEARTBEAT: Duration = Duration::from_secs(15);
const CATCH_UP_PAGE: usize = 500;
const BUFFER: usize = 64;
/// How long a client may leave the stream unread before it is dropped.
pub const STALLED: Duration = Duration::from_secs(60);
/// How long a stream opened with a token that expires waits at most before it
/// reads the clock again, so a clock change or a resume from sleep is noticed.
pub const CLOCK_RECHECK: Duration = Duration::from_secs(1);

fn matches(filter: &EventQuery, access: &Access, event: &SupervisionEvent) -> bool {
    let id_is = |wanted: &Option<String>, actual: Option<uuid::Uuid>| {
        wanted
            .as_ref()
            .is_none_or(|wanted| actual.is_some_and(|actual| actual.to_string() == *wanted))
    };
    access.event(event)
        && id_is(&filter.project_id, event.project_id)
        && id_is(&filter.worktree_id, event.worktree_id)
        && id_is(&filter.session_id, event.session_id)
        && id_is(&filter.execution_id, event.execution_id)
        && filter.project_ids.as_ref().is_none_or(|ids| {
            event
                .project_id
                .is_some_and(|id| ids.contains(&id.to_string()))
        })
        && (filter.categories.is_empty() || filter.categories.contains(&event.category))
        && (filter.severities.is_empty() || filter.severities.contains(&event.severity))
        && (filter.kinds.is_empty() || filter.kinds.contains(&event.kind))
}

fn supervision_event(
    event: &SupervisionEvent,
    version: Contract,
    access: &Access,
) -> Option<SseEvent> {
    let id = match version {
        Contract::V1_0 => event.sequence.to_string(),
        Contract::V1_1 => event.id.to_string(),
    };
    SseEvent::default()
        .event("supervision_event")
        .id(id)
        .json_data(contract::event(event, access))
        .ok()
}

/// Where a stream starts: now, after a sequence (callers that see sequences
/// only), or after an event the caller reaches.
#[derive(Debug, Clone, Copy)]
enum Start {
    Now,
    Sequence(i64),
    Event(Uuid),
}

fn notice(kind: &str, data: &serde_json::Value) -> SseEvent {
    SseEvent::default()
        .event(kind)
        .json_data(data)
        .unwrap_or_else(|_| SseEvent::default().event(kind))
}

/// Why a stream ended. The client is told as the last event of the stream,
/// unless it went away first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum End {
    Lapsed(Lapse),
    Shutdown,
    TooSlow,
    ReadFailed,
    Gone,
}

impl End {
    fn notice(self) -> Option<SseEvent> {
        let (kind, reason) = match self {
            Self::Lapsed(Lapse::Revoked) => ("token_revoked", "revoked"),
            Self::Lapsed(Lapse::RunEnded) => ("token_revoked", "run_ended"),
            Self::Lapsed(Lapse::Expired) => ("token_expired", "expired"),
            Self::Shutdown => ("shutdown", "shutdown"),
            Self::TooSlow => ("too_slow", "consumer_too_slow"),
            Self::ReadFailed => ("resync_required", "read_failed"),
            Self::Gone => return None,
        };
        Some(notice(kind, &json!({ "reason": reason })))
    }
}

#[derive(Default)]
struct Queue {
    events: VecDeque<SseEvent>,
    end: Option<End>,
}

enum Pushed {
    Queued,
    Full(SseEvent),
    Ended(End),
}

// Events wait here between the task that reads them and the response. Once the
// stream ends, whatever is still waiting is dropped, so nothing queued before a
// revocation or an expiry is sent after it.
#[derive(Default)]
struct Outbox {
    queue: Mutex<Queue>,
    readable: Notify,
    writable: Notify,
    ended: Notify,
}

impl Outbox {
    fn push(&self, event: SseEvent) -> Pushed {
        let mut queue = self.queue.lock();
        if let Some(end) = queue.end {
            return Pushed::Ended(end);
        }
        if queue.events.len() >= BUFFER {
            return Pushed::Full(event);
        }
        queue.events.push_back(event);
        drop(queue);
        self.readable.notify_one();
        Pushed::Queued
    }

    fn end(&self, end: End) {
        let mut queue = self.queue.lock();
        queue.events.clear();
        queue.end.get_or_insert(end);
        drop(queue);
        self.readable.notify_one();
        self.writable.notify_one();
        self.ended.notify_one();
    }

    async fn wait_end(&self) -> End {
        loop {
            let ended = self.ended.notified();
            tokio::pin!(ended);
            ended.as_mut().enable();
            if let Some(end) = self.queue.lock().end {
                return end;
            }
            ended.await;
        }
    }
}

/// The response side: it hands queued events to the client and looks at the
/// caller's authorization again before each one.
struct Delivery {
    outbox: Arc<Outbox>,
    caller: Caller,
    finished: bool,
}

impl Delivery {
    async fn next(&mut self) -> Option<SseEvent> {
        if self.finished {
            return None;
        }
        loop {
            let readable = self.outbox.readable.notified();
            tokio::pin!(readable);
            readable.as_mut().enable();
            if let Some(lapse) = self.caller.lapse() {
                self.outbox.end(End::Lapsed(lapse));
            }
            {
                let mut queue = self.outbox.queue.lock();
                if let Some(end) = queue.end {
                    queue.events.clear();
                    self.finished = true;
                    return end.notice();
                }
                if let Some(event) = queue.events.pop_front() {
                    drop(queue);
                    self.outbox.writable.notify_one();
                    return Some(event);
                }
            }
            readable.await;
        }
    }
}

impl Drop for Delivery {
    fn drop(&mut self) {
        self.outbox.end(End::Gone);
    }
}

async fn sleep_for(duration: Option<Duration>) {
    match duration {
        Some(duration) => tokio::time::sleep(duration).await,
        None => std::future::pending().await,
    }
}

/// Resolves once the caller may no longer read or the daemon stops. A
/// revocation is announced; an expiry is waited for, with the clock read again
/// at least every [`CLOCK_RECHECK`].
async fn interrupted(
    caller: &Caller,
    revocations: &mut watch::Receiver<u64>,
    shutdown: &mut watch::Receiver<bool>,
) -> End {
    loop {
        if let Some(lapse) = caller.lapse() {
            return End::Lapsed(lapse);
        }
        if *shutdown.borrow() {
            return End::Shutdown;
        }
        let recheck = caller.expires_at().map(|expires| {
            let left = u64::try_from(expires.saturating_sub(now_ms())).unwrap_or(0);
            Duration::from_millis(left).min(CLOCK_RECHECK)
        });
        tokio::select! {
            changed = revocations.changed() => if changed.is_err() {
                return End::Shutdown;
            },
            changed = shutdown.changed() => if changed.is_err() {
                return End::Shutdown;
            },
            () = sleep_for(recheck) => {}
        }
    }
}

enum Step {
    Received(Result<Event, broadcast::error::RecvError>),
    Ended(End),
}

struct Follow {
    app: Arc<App>,
    caller: Caller,
    access: Access,
    version: Contract,
    filter: EventQuery,
    allowed: bool,
    cursor: i64,
    outbox: Arc<Outbox>,
    revocations: watch::Receiver<u64>,
    shutdown: watch::Receiver<bool>,
}

impl Follow {
    /// Waits for room in the client's queue, but not past the end of its
    /// authorization, a shutdown, or a client that has stopped reading.
    async fn send(&mut self, event: SseEvent) -> Result<(), End> {
        let outbox = Arc::clone(&self.outbox);
        let stalled = tokio::time::sleep(STALLED);
        tokio::pin!(stalled);
        let mut event = event;
        loop {
            if let Some(lapse) = self.caller.lapse() {
                return Err(End::Lapsed(lapse));
            }
            let writable = outbox.writable.notified();
            tokio::pin!(writable);
            writable.as_mut().enable();
            match outbox.push(event) {
                Pushed::Queued => return Ok(()),
                Pushed::Ended(end) => return Err(end),
                Pushed::Full(back) => event = back,
            }
            tokio::select! {
                () = &mut writable => {}
                end = interrupted(&self.caller, &mut self.revocations, &mut self.shutdown) => {
                    return Err(end);
                }
                () = &mut stalled => return Err(End::TooSlow),
            }
        }
    }

    fn read_failed(error: &bridge_storage::StorageError) -> End {
        tracing::warn!(%error, "could not read events for a subscriber");
        End::ReadFailed
    }

    /// Reads what was saved after the cursor, page by page. Events removed by
    /// retention before they were read are reported, never skipped silently.
    async fn catch_up(&mut self) -> Result<(), End> {
        if !self.allowed {
            return Ok(());
        }
        loop {
            if let Some(lapse) = self.caller.lapse() {
                return Err(End::Lapsed(lapse));
            }
            let (oldest, latest) = self
                .app
                .database
                .event_range()
                .await
                .map_err(|error| Self::read_failed(&error))?;
            if let Some(oldest) = oldest.filter(|oldest| *oldest > self.cursor + 1) {
                self.send(notice(
                    "resync_required",
                    &json!({ "reason": "retention_gap" }),
                ))
                .await?;
                self.cursor = oldest - 1;
            }
            let mut query = self.filter.clone();
            query.after = Some(self.cursor);
            query.before = None;
            query.limit = CATCH_UP_PAGE;
            let page = self
                .app
                .database
                .list_events(&query)
                .await
                .map_err(|error| Self::read_failed(&error))?;
            let full = page.len() == CATCH_UP_PAGE;
            for event in &page {
                self.cursor = self.cursor.max(event.sequence);
                if let Some(sse) = supervision_event(event, self.version, &self.access) {
                    self.send(sse).await?;
                }
            }
            // Everything saved up to `latest` that matches was in this page. An
            // event saved since still arrives through the live channel.
            if !full {
                self.cursor = self.cursor.max(latest.unwrap_or(0));
                return Ok(());
            }
        }
    }

    /// The id of the newest event within reach up to `sequence`: where a
    /// client that has received nothing yet resumes from.
    async fn newest_until(&self, sequence: i64) -> Result<Option<Uuid>, End> {
        if !self.allowed {
            return Ok(None);
        }
        let mut query = self.filter.clone();
        query.after = None;
        query.before = Some(sequence + 1);
        query.limit = 1;
        let newest = self
            .app
            .database
            .list_events(&query)
            .await
            .map_err(|error| Self::read_failed(&error))?;
        Ok(newest.first().map(|event| event.id))
    }

    async fn resync(&mut self, reason: &str, oldest: Option<i64>, latest: i64) -> Result<(), End> {
        let data = match self.version {
            Contract::V1_0 => json!({ "reason": reason, "oldest": oldest, "latest": latest }),
            Contract::V1_1 => json!({ "reason": reason }),
        };
        self.send(notice("resync_required", &data)).await
    }

    async fn start(&mut self, start: Start) -> Result<(), End> {
        let (oldest, latest) = self
            .app
            .database
            .event_range()
            .await
            .map_err(|error| Self::read_failed(&error))?;
        let latest = latest.unwrap_or(0);
        let mut resumed = None;
        self.cursor = match start {
            Start::Now => latest,
            Start::Sequence(after)
                if oldest.is_some_and(|oldest| after < oldest - 1) || after > latest =>
            {
                let reason = if after > latest {
                    "cursor_ahead"
                } else {
                    "cursor_expired"
                };
                self.resync(reason, oldest, latest).await?;
                latest
            }
            Start::Sequence(after) => {
                resumed = Some(after);
                after
            }
            Start::Event(id) => {
                let event = self
                    .app
                    .database
                    .get_event(&id.to_string())
                    .await
                    .map_err(|error| Self::read_failed(&error))?
                    .filter(|event| self.access.event(event));
                if let Some(event) = event {
                    resumed = Some(event.sequence);
                    event.sequence
                } else {
                    self.resync("cursor_unknown", oldest, latest).await?;
                    latest
                }
            }
        };
        let ready = match (self.version, start) {
            (Contract::V1_0, _) => json!({ "after": self.cursor }),
            (Contract::V1_1, Start::Event(id)) if resumed.is_some() => json!({ "after_id": id }),
            (Contract::V1_1, _) => json!({ "after_id": self.newest_until(self.cursor).await? }),
        };
        self.send(notice("ready", &ready)).await?;
        if resumed.is_some() {
            self.catch_up().await?;
        }
        Ok(())
    }

    async fn follow(&mut self, start: Start, events: &mut broadcast::Receiver<Event>) -> End {
        if let Err(end) = self.start(start).await {
            return end;
        }
        loop {
            let outbox = Arc::clone(&self.outbox);
            let step = tokio::select! {
                received = events.recv() => Step::Received(received),
                end = interrupted(&self.caller, &mut self.revocations, &mut self.shutdown) => {
                    Step::Ended(end)
                }
                end = outbox.wait_end() => Step::Ended(end),
            };
            match step {
                Step::Ended(end) => return end,
                Step::Received(Ok(Event::Supervision { event })) => {
                    if event.sequence <= self.cursor {
                        continue;
                    }
                    self.cursor = event.sequence;
                    if self.allowed
                        && matches(&self.filter, &self.access, &event)
                        && let Some(sse) = supervision_event(&event, self.version, &self.access)
                        && let Err(end) = self.send(sse).await
                    {
                        return end;
                    }
                }
                Step::Received(Ok(Event::Shutdown) | Err(broadcast::error::RecvError::Closed)) => {
                    return End::Shutdown;
                }
                Step::Received(Ok(_)) => {}
                // Too slow to follow live: read the rest from the database.
                Step::Received(Err(broadcast::error::RecvError::Lagged(_))) => {
                    if let Err(end) = self.catch_up().await {
                        return end;
                    }
                }
            }
        }
    }
}

fn lapse_error(lapse: Lapse) -> ApiError {
    let (code, message) = match lapse {
        Lapse::Revoked => ("token_revoked", "this token was revoked"),
        Lapse::Expired => ("token_expired", "this token has expired"),
        Lapse::RunEnded => (
            "credential_expired",
            "this adapter credential belongs to a run that ended",
        ),
    };
    ApiError::new(StatusCode::UNAUTHORIZED, code, message)
}

fn start_of(
    headers: &HeaderMap,
    query: &EventsQuery,
    ids: &IdCursors,
    access: &Access,
) -> Result<Start, ApiError> {
    let invalid = || {
        ApiError::bad_request(
            "invalid_cursor",
            "Last-Event-ID must be the id of an event, or a sequence",
        )
    };
    let last_event_id = headers
        .get("last-event-id")
        .map(|value| {
            let value = value.to_str().map_err(|_| invalid())?.trim();
            if let Ok(sequence) = value.parse::<i64>() {
                Ok(Start::Sequence(sequence))
            } else {
                value
                    .parse::<Uuid>()
                    .map(Start::Event)
                    .map_err(|_| invalid())
            }
        })
        .transpose()?;
    let start = last_event_id
        .or(ids.after_id.map(Start::Event))
        .or(query.after.map(Start::Sequence))
        .unwrap_or(Start::Now);
    contract::refuse_sequence_cursor(access, matches!(start, Start::Sequence(_)))?;
    Ok(start)
}

pub async fn subscribe(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    version: Contract,
    headers: HeaderMap,
    ApiQuery(query): ApiQuery<EventsQuery>,
    ApiQuery(ids): ApiQuery<IdCursors>,
) -> Result<Response, ApiError> {
    let access = caller.access();
    access.require(Scope::EventsRead)?;
    contract::require_paging(version, &access)?;
    if query.before.is_some()
        || ids.before_id.is_some()
        || query.format.is_some()
        || query.q.is_some()
    {
        return Err(ApiError::bad_request(
            "invalid_filter",
            "the stream takes after or after_id, filters by id, category, severity and kind",
        ));
    }
    let start = start_of(&headers, &query, &ids, &access)?;
    let mut filter = supervision::event_query(&query, CATCH_UP_PAGE)?;
    filter.after = None;
    let allowed = access.restrict_events(&mut filter);
    let subscribed = app.integrations.limits.subscribe(&caller.key())?;
    // The watches are taken before the authorization is looked at again, so a
    // revocation made at any point from here on reaches the stream.
    let revocations = app.integrations.revocations();
    let shutdown = app.shutdown.subscribe();
    let mut events = app.events.subscribe();
    if let Some(lapse) = caller.lapse() {
        return Err(lapse_error(lapse));
    }
    let outbox = Arc::new(Outbox::default());
    let mut follow = Follow {
        app: Arc::clone(&app),
        caller: caller.clone(),
        access,
        version,
        filter,
        allowed,
        cursor: 0,
        outbox: Arc::clone(&outbox),
        revocations,
        shutdown,
    };
    tokio::spawn(async move {
        let end = follow.follow(start, &mut events).await;
        follow.outbox.end(end);
        drop(subscribed);
    });
    let delivery = Delivery {
        outbox,
        caller,
        finished: false,
    };
    let body = stream::unfold(delivery, |mut delivery| async move {
        delivery
            .next()
            .await
            .map(|event| (Ok::<_, Infallible>(event), delivery))
    });
    Ok(Sse::new(body)
        .keep_alive(KeepAlive::new().interval(HEARTBEAT).text("heartbeat"))
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(name: &str) -> SseEvent {
        SseEvent::default().event(name)
    }

    #[test]
    fn an_ended_outbox_drops_what_it_holds_and_refuses_more() {
        let outbox = Outbox::default();
        for _ in 0..BUFFER {
            assert!(matches!(outbox.push(event("queued")), Pushed::Queued));
        }
        assert!(matches!(
            outbox.push(event("one too many")),
            Pushed::Full(_)
        ));
        outbox.end(End::Lapsed(Lapse::Revoked));
        assert!(outbox.queue.lock().events.is_empty());
        assert!(matches!(
            outbox.push(event("late")),
            Pushed::Ended(End::Lapsed(Lapse::Revoked))
        ));
        outbox.end(End::Gone);
        assert_eq!(outbox.queue.lock().end, Some(End::Lapsed(Lapse::Revoked)));
    }

    #[tokio::test]
    async fn delivery_sends_nothing_queued_once_the_caller_lapses() {
        let outbox = Arc::new(Outbox::default());
        for _ in 0..3 {
            assert!(matches!(outbox.push(event("queued")), Pushed::Queued));
        }
        let (token, revoke) = super::super::tests::token_caller(None);
        let mut delivery = Delivery {
            outbox: Arc::clone(&outbox),
            caller: token,
            finished: false,
        };
        assert!(delivery.next().await.is_some());
        revoke();
        let last = delivery.next().await;
        assert!(last.is_some(), "the client is told why the stream ends");
        assert!(outbox.queue.lock().events.is_empty());
        assert_eq!(outbox.queue.lock().end, Some(End::Lapsed(Lapse::Revoked)));
        assert!(delivery.next().await.is_none());
    }

    #[tokio::test]
    async fn an_expiring_token_interrupts_a_silent_stream_when_it_expires() {
        let (caller, _) = super::super::tests::token_caller(Some(now_ms() + 1500));
        let (_revocations_sender, mut revocations) = watch::channel(0_u64);
        let (_shutdown_sender, mut shutdown) = watch::channel(false);
        let started = std::time::Instant::now();
        let end = interrupted(&caller, &mut revocations, &mut shutdown).await;
        assert_eq!(end, End::Lapsed(Lapse::Expired));
        let waited = started.elapsed();
        assert!(waited >= Duration::from_millis(1400), "{waited:?}");
        assert!(waited < Duration::from_millis(3000), "{waited:?}");
    }
}
