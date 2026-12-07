//! The event stream: supervision events as Server-Sent Events, in sequence
//! order, resumable from the last sequence a client saw.

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::Extension;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use bridge_core::supervision::SupervisionEvent;
use bridge_storage::EventQuery;
use futures_util::stream;
use serde_json::json;
use tokio::sync::mpsc::error::SendTimeoutError;
use tokio::sync::{broadcast, mpsc};
use tokio::time::Instant;

use super::{Access, Caller, Scope};
use crate::App;
use crate::error::ApiError;
use crate::supervision::{self, EventsQuery};
use crate::views::Event;

pub const HEARTBEAT: Duration = Duration::from_secs(15);
const CATCH_UP_PAGE: usize = 500;
const BUFFER: usize = 64;
/// How long a client may leave the stream unread before it is dropped.
const STALLED: Duration = Duration::from_secs(60);
/// How often a send waiting on a client that does not read looks again at
/// revocation and shutdown.
const RECHECK: Duration = Duration::from_secs(1);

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

fn supervision_event(event: &SupervisionEvent) -> Option<SseEvent> {
    SseEvent::default()
        .event("supervision_event")
        .id(event.sequence.to_string())
        .json_data(event)
        .ok()
}

fn notice(kind: &str, data: &serde_json::Value) -> SseEvent {
    SseEvent::default()
        .event(kind)
        .json_data(data)
        .unwrap_or_else(|_| SseEvent::default().event(kind))
}

struct Follow {
    app: Arc<App>,
    caller: Caller,
    access: Access,
    filter: EventQuery,
    allowed: bool,
    cursor: i64,
    sender: mpsc::Sender<SseEvent>,
}

impl Follow {
    /// Waits for room in a client's buffer, but not past a revocation, a
    /// shutdown or a client that has stopped reading.
    async fn send(&self, event: SseEvent) -> bool {
        let deadline = Instant::now() + STALLED;
        let mut event = event;
        loop {
            match self.sender.send_timeout(event, RECHECK).await {
                Ok(()) => return true,
                Err(SendTimeoutError::Closed(_)) => return false,
                Err(SendTimeoutError::Timeout(back)) => {
                    if !self.caller.still_allowed()
                        || *self.app.shutdown.borrow()
                        || Instant::now() >= deadline
                    {
                        return false;
                    }
                    event = back;
                }
            }
        }
    }

    /// Reads what was saved after the cursor, page by page.
    async fn catch_up(&mut self) -> bool {
        loop {
            let mut query = self.filter.clone();
            query.after = Some(self.cursor);
            query.before = None;
            query.limit = CATCH_UP_PAGE;
            let page = if self.allowed {
                match self.app.database.list_events(&query).await {
                    Ok(page) => page,
                    Err(error) => {
                        tracing::warn!(%error, "could not read events for a subscriber");
                        return true;
                    }
                }
            } else {
                Vec::new()
            };
            let full = page.len() == CATCH_UP_PAGE;
            for event in &page {
                self.cursor = self.cursor.max(event.sequence);
                if let Some(sse) = supervision_event(event)
                    && !self.send(sse).await
                {
                    return false;
                }
            }
            // The cursor moves only past events read here, so an event saved
            // while this page was read still arrives through the live channel.
            if !full {
                return true;
            }
        }
    }

    async fn run(mut self, start: Option<i64>, mut events: broadcast::Receiver<Event>) {
        let bounds = self.app.database.event_bounds().await.ok();
        let latest = bounds
            .as_ref()
            .and_then(|bounds| bounds.latest)
            .unwrap_or(0);
        let oldest = bounds.as_ref().and_then(|bounds| bounds.oldest);
        self.cursor = match start {
            None => latest,
            Some(after) if oldest.is_some_and(|oldest| after < oldest - 1) || after > latest => {
                let notice_data = json!({
                    "reason": if after > latest { "cursor_ahead" } else { "cursor_expired" },
                    "oldest": oldest,
                    "latest": latest,
                });
                if !self.send(notice("resync_required", &notice_data)).await {
                    return;
                }
                latest
            }
            Some(after) => after,
        };
        if !self
            .send(notice("ready", &json!({ "after": self.cursor })))
            .await
        {
            return;
        }
        if start.is_some() && !self.catch_up().await {
            return;
        }
        let mut revocations = self.app.integrations.revocations();
        let mut shutdown = self.app.shutdown.subscribe();
        loop {
            tokio::select! {
                received = events.recv() => match received {
                    Ok(Event::Supervision { event }) => {
                        if event.sequence <= self.cursor {
                            continue;
                        }
                        self.cursor = event.sequence;
                        if self.allowed
                            && matches(&self.filter, &self.access, &event)
                            && let Some(sse) = supervision_event(&event)
                            && !self.send(sse).await
                        {
                            return;
                        }
                    }
                    Ok(Event::Shutdown) | Err(broadcast::error::RecvError::Closed) => return,
                    Ok(_) => {}
                    // Too slow to follow live: read the rest from the database.
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        if !self.catch_up().await {
                            return;
                        }
                    }
                },
                changed = revocations.changed() => {
                    if changed.is_err() || !self.caller.still_allowed() {
                        let _ = self.send(notice("token_revoked", &json!({
                            "reason": "the token was revoked, expired or its run ended"
                        }))).await;
                        return;
                    }
                }
                _ = shutdown.changed() => {
                    let _ = self.send(notice("shutdown", &json!({}))).await;
                    return;
                }
                () = self.sender.closed() => return,
            }
        }
    }
}

pub async fn subscribe(
    State(app): State<Arc<App>>,
    Extension(caller): Extension<Caller>,
    headers: HeaderMap,
    Query(query): Query<EventsQuery>,
) -> Result<Response, ApiError> {
    let access = caller.access();
    access.require(Scope::EventsRead)?;
    if query.before.is_some() || query.format.is_some() || query.q.is_some() {
        return Err(ApiError::bad_request(
            "invalid_filter",
            "the stream takes after, filters by id, category, severity and kind",
        ));
    }
    let last_event_id = headers
        .get("last-event-id")
        .and_then(|value| value.to_str().ok())
        .map(|value| {
            value.trim().parse::<i64>().map_err(|_| {
                ApiError::bad_request("invalid_cursor", "Last-Event-ID must be a sequence")
            })
        })
        .transpose()?;
    let start = last_event_id.or(query.after);
    let mut filter = supervision::event_query(&query, CATCH_UP_PAGE)?;
    filter.after = None;
    let allowed = access.restrict_events(&mut filter);
    let subscribed = app.integrations.limits.subscribe(&caller.key())?;
    let events = app.events.subscribe();
    let (sender, receiver) = mpsc::channel(BUFFER);
    let follow = Follow {
        app: Arc::clone(&app),
        caller,
        access,
        filter,
        allowed,
        cursor: 0,
        sender,
    };
    tokio::spawn(async move {
        follow.run(start, events).await;
        drop(subscribed);
    });
    let body = stream::unfold(receiver, |mut receiver| async move {
        receiver
            .recv()
            .await
            .map(|event| (Ok::<_, Infallible>(event), receiver))
    });
    Ok(Sse::new(body)
        .keep_alive(KeepAlive::new().interval(HEARTBEAT).text("heartbeat"))
        .into_response())
}
