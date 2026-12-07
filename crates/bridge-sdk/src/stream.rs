use std::io::{BufRead, BufReader};
use std::sync::mpsc;
use std::time::Duration;

use uuid::Uuid;

use crate::{
    API_VERSION, Client, Error, Event, EventFilter, Result, VERSION_HEADER, failure, query_string,
    transport,
};

/// No line for this long, heartbeats included, means the connection is gone.
const SILENCE: Duration = Duration::from_secs(45);

/// What the event stream says.
#[derive(Debug, Clone, PartialEq)]
pub enum StreamItem {
    /// The stream is open and follows the events after this one (`None`
    /// when no event within reach was recorded yet).
    Ready {
        after: Option<Uuid>,
    },
    Event(Box<Event>),
    /// Some events may have been missed: read the current state again.
    /// `reason` is `cursor_expired`, `cursor_ahead` or `cursor_unknown` when
    /// the resume point is gone (the stream follows from now),
    /// `retention_gap` when events were removed before they were replayed
    /// (the stream goes on), or `read_failed` (the stream is over).
    ResyncRequired {
        reason: String,
    },
    /// The token was revoked, or the adapter's run ended. The stream is over.
    TokenRevoked,
    /// The token expired. The stream is over.
    TokenExpired,
    /// The client left the stream unread for too long. The stream is over;
    /// reconnect to resume.
    TooSlow,
    /// Agent Bridge is shutting down. Reconnect later.
    Shutdown,
}

enum Line {
    Item(StreamItem),
    Alive,
}

pub struct Subscription {
    client: Client,
    filter: EventFilter,
    last: Option<Uuid>,
    lines: mpsc::Receiver<std::result::Result<Line, Error>>,
    ended: bool,
}

fn parse(event: &str, id: Option<&str>, data: &str) -> Result<Option<StreamItem>> {
    let value: serde_json::Value = if data.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_str(data).map_err(|error| Error::Protocol(error.to_string()))?
    };
    Ok(match event {
        "ready" => Some(StreamItem::Ready {
            after: value["after_id"].as_str().and_then(|id| id.parse().ok()),
        }),
        "supervision_event" => {
            let event: Event = serde_json::from_value(value)
                .map_err(|error| Error::Protocol(error.to_string()))?;
            if id.and_then(|id| id.parse::<Uuid>().ok()) != Some(event.id) {
                return Err(Error::Protocol(
                    "a message id does not match its event".to_owned(),
                ));
            }
            Some(StreamItem::Event(Box::new(event)))
        }
        "resync_required" => Some(StreamItem::ResyncRequired {
            reason: value["reason"].as_str().unwrap_or("unknown").to_owned(),
        }),
        "token_revoked" => Some(StreamItem::TokenRevoked),
        "token_expired" => Some(StreamItem::TokenExpired),
        "too_slow" => Some(StreamItem::TooSlow),
        "shutdown" => Some(StreamItem::Shutdown),
        // A later minor version may add notices; they are skipped.
        _ => None,
    })
}

impl Subscription {
    pub(crate) fn open(client: Client, filter: EventFilter, after: Option<Uuid>) -> Result<Self> {
        let lines = connect(&client, &filter, after)?;
        Ok(Self {
            client,
            filter,
            last: after,
            lines,
            ended: false,
        })
    }

    /// The id of the last event received, to resume from.
    pub fn last_event_id(&self) -> Option<Uuid> {
        self.last
    }

    /// Opens the stream again, resuming after the last event received.
    pub fn reconnect(&mut self) -> Result<()> {
        self.lines = connect(&self.client, &self.filter, self.last)?;
        self.ended = false;
        Ok(())
    }

    /// The next item; `Ok(None)` when the stream ended normally. A stream
    /// silent for 45 seconds fails with [`Error::Timeout`].
    pub fn next_item(&mut self) -> Result<Option<StreamItem>> {
        loop {
            if self.ended {
                return Ok(None);
            }
            match self.lines.recv_timeout(SILENCE) {
                Ok(Ok(Line::Alive)) => {}
                Ok(Ok(Line::Item(item))) => {
                    match &item {
                        StreamItem::Event(event) => self.last = Some(event.id),
                        StreamItem::Ready { after } => self.last = *after,
                        StreamItem::ResyncRequired { reason } if reason == "read_failed" => {
                            self.ended = true;
                        }
                        StreamItem::ResyncRequired { .. } => {}
                        StreamItem::TokenRevoked
                        | StreamItem::TokenExpired
                        | StreamItem::TooSlow
                        | StreamItem::Shutdown => self.ended = true,
                    }
                    return Ok(Some(item));
                }
                Ok(Err(error)) => {
                    self.ended = true;
                    return Err(error);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    self.ended = true;
                    return Err(Error::Timeout);
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    self.ended = true;
                    return Err(Error::Unavailable("the event stream closed".to_owned()));
                }
            }
        }
    }
}

impl Iterator for Subscription {
    type Item = Result<StreamItem>;

    fn next(&mut self) -> Option<Self::Item> {
        self.next_item().transpose()
    }
}

fn connect(
    client: &Client,
    filter: &EventFilter,
    after: Option<Uuid>,
) -> Result<mpsc::Receiver<std::result::Result<Line, Error>>> {
    let mut query = filter.query();
    if let Some(after) = after {
        query.push(("after_id", after.to_string()));
    }
    let request = ureq::http::Request::builder()
        .method("GET")
        .uri(format!(
            "{}{}",
            client.url("/events/stream"),
            query_string(&query)
        ))
        .header("Authorization", format!("Bearer {}", client.token()))
        .header("Accept", "text/event-stream")
        .header(VERSION_HEADER, API_VERSION)
        .body(())
        .map_err(|error| Error::InvalidInput(error.to_string()))?;
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_connect(Some(Duration::from_secs(3)))
        .timeout_recv_response(Some(Duration::from_secs(10)))
        .max_redirects(0)
        .build()
        .into();
    let response = agent.run(request).map_err(|error| transport(&error))?;
    let status = response.status().as_u16();
    if status != 200 {
        let retry_after = response
            .headers()
            .get("retry-after")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse().ok());
        let text = response.into_body().read_to_string().unwrap_or_default();
        return Err(failure(status, retry_after, &text));
    }
    let (sender, receiver) = mpsc::sync_channel(256);
    let reader = BufReader::new(response.into_body().into_reader());
    std::thread::spawn(move || {
        let mut event = String::new();
        let mut id: Option<String> = None;
        let mut data = String::new();
        for line in reader.lines() {
            let Ok(line) = line else {
                let _ = sender.send(Err(Error::Unavailable(
                    "the event stream was cut".to_owned(),
                )));
                return;
            };
            if line.starts_with(':') {
                if sender.send(Ok(Line::Alive)).is_err() {
                    return;
                }
                continue;
            }
            if line.is_empty() {
                if event.is_empty() && data.is_empty() {
                    continue;
                }
                let parsed = parse(&event, id.as_deref(), &data);
                event.clear();
                data.clear();
                id = None;
                let message = match parsed {
                    Ok(Some(item)) => Ok(Line::Item(item)),
                    Ok(None) => Ok(Line::Alive),
                    Err(error) => Err(error),
                };
                if sender.send(message).is_err() {
                    return;
                }
                continue;
            }
            if let Some(value) = line.strip_prefix("event:") {
                value.trim().clone_into(&mut event);
            } else if let Some(value) = line.strip_prefix("id:") {
                id = Some(value.trim().to_owned());
            } else if let Some(value) = line.strip_prefix("data:") {
                data.push_str(value.strip_prefix(' ').unwrap_or(value));
            }
        }
    });
    Ok(receiver)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_notices_are_read_and_unknown_ones_skipped() {
        let id = Uuid::new_v4();
        assert_eq!(
            parse("ready", None, &format!(r#"{{"after_id":"{id}"}}"#)).unwrap(),
            Some(StreamItem::Ready { after: Some(id) })
        );
        assert_eq!(
            parse("ready", None, r#"{"after_id":null}"#).unwrap(),
            Some(StreamItem::Ready { after: None })
        );
        assert!(matches!(
            parse("resync_required", None, r#"{"reason":"retention_gap"}"#).unwrap(),
            Some(StreamItem::ResyncRequired { reason }) if reason == "retention_gap"
        ));
        assert_eq!(
            parse("token_expired", None, r#"{"reason":"expired"}"#).unwrap(),
            Some(StreamItem::TokenExpired)
        );
        assert_eq!(
            parse("too_slow", None, r#"{"reason":"consumer_too_slow"}"#).unwrap(),
            Some(StreamItem::TooSlow)
        );
        assert_eq!(parse("something_new", None, "{}").unwrap(), None);
        assert!(parse("supervision_event", Some("1"), "{}").is_err());
    }
}
