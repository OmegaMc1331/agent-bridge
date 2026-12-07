use std::io::{BufRead, BufReader};
use std::sync::mpsc;
use std::time::Duration;

use crate::{Client, Error, Event, EventFilter, Result, failure, query_string, transport};

/// No line for this long, heartbeats included, means the connection is gone.
const SILENCE: Duration = Duration::from_secs(45);

/// What the event stream says.
#[derive(Debug, Clone, PartialEq)]
pub enum StreamItem {
    /// The stream is open and follows events after this sequence.
    Ready {
        after: i64,
    },
    Event(Box<Event>),
    /// The resume point is no longer available (or is ahead of the journal);
    /// read the current state again, then follow from `latest`.
    ResyncRequired {
        reason: String,
        oldest: Option<i64>,
        latest: i64,
    },
    /// The token was revoked or expired, or the adapter's run ended. The
    /// stream is over.
    TokenRevoked,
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
    last: Option<i64>,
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
            after: value["after"].as_i64().unwrap_or(0),
        }),
        "supervision_event" => {
            let event: Event = serde_json::from_value(value)
                .map_err(|error| Error::Protocol(error.to_string()))?;
            if id.and_then(|id| id.parse::<i64>().ok()) != Some(event.sequence) {
                return Err(Error::Protocol(
                    "an event id does not match its sequence".to_owned(),
                ));
            }
            Some(StreamItem::Event(Box::new(event)))
        }
        "resync_required" => Some(StreamItem::ResyncRequired {
            reason: value["reason"].as_str().unwrap_or("unknown").to_owned(),
            oldest: value["oldest"].as_i64(),
            latest: value["latest"].as_i64().unwrap_or(0),
        }),
        "token_revoked" => Some(StreamItem::TokenRevoked),
        "shutdown" => Some(StreamItem::Shutdown),
        // A later minor version may add notices; they are skipped.
        _ => None,
    })
}

impl Subscription {
    pub(crate) fn open(client: Client, filter: EventFilter, after: Option<i64>) -> Result<Self> {
        let lines = connect(&client, &filter, after)?;
        Ok(Self {
            client,
            filter,
            last: after,
            lines,
            ended: false,
        })
    }

    /// The sequence of the last event received, to resume from.
    pub fn last_sequence(&self) -> Option<i64> {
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
                        StreamItem::Event(event) => self.last = Some(event.sequence),
                        StreamItem::Ready { after } if self.last.is_none() => {
                            self.last = Some(*after)
                        }
                        StreamItem::ResyncRequired { latest, .. } => self.last = Some(*latest),
                        StreamItem::TokenRevoked | StreamItem::Shutdown => self.ended = true,
                        StreamItem::Ready { .. } => {}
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
    after: Option<i64>,
) -> Result<mpsc::Receiver<std::result::Result<Line, Error>>> {
    let mut query = filter.query();
    if let Some(after) = after {
        query.push(("after", after.to_string()));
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
        assert_eq!(
            parse("ready", None, r#"{"after":7}"#).unwrap(),
            Some(StreamItem::Ready { after: 7 })
        );
        assert!(matches!(
            parse(
                "resync_required",
                None,
                r#"{"reason":"cursor_expired","oldest":10,"latest":20}"#
            )
            .unwrap(),
            Some(StreamItem::ResyncRequired { latest: 20, .. })
        ));
        assert_eq!(parse("something_new", None, "{}").unwrap(), None);
        assert!(parse("supervision_event", Some("1"), "{}").is_err());
    }
}
