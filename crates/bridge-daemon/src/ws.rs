use std::sync::Arc;
use std::time::Instant;

use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use bridge_core::model::{Session, SessionStatus};
use bridge_core::runtime::{Attachment, InputError, RuntimeStatus, SessionRuntime};
use bridge_core::terminal::{RingRead, Snapshot, TerminalSize};
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::{broadcast, watch};

use crate::App;
use crate::error::ApiError;
use crate::views::Event;

pub const PROTOCOL: &str = "agent-bridge.v1";
pub const MAX_CLIENT_MESSAGE: usize = 1024 * 1024;
const OUTPUT_CHUNK: usize = 64 * 1024;
const CHUNKS_PER_TURN: usize = 4;
const FRAME_OUTPUT: u8 = 1;
const FRAME_SNAPSHOT: u8 = 2;
const CLOSE_NORMAL: u16 = 1000;
const CLOSE_GOING_AWAY: u16 = 1001;

type Sink = SplitSink<WebSocket, Message>;
type Stream = SplitStream<WebSocket>;
type SendResult = Result<(), axum::Error>;

pub async fn session_socket(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    upgrade: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let id = crate::api::parse_id(&id)?;
    let session = app
        .database
        .get_session(id)
        .await?
        .ok_or_else(|| ApiError::not_found("session"))?;
    Ok(configure(upgrade)
        .on_upgrade(move |socket| async move {
            let (sink, stream) = socket.split();
            let shutdown = app.shutdown.subscribe();
            let result = match app.supervisor.get(session.id) {
                Some(runtime) => live(runtime, sink, stream, shutdown).await,
                None => stored(&app, &session, sink).await,
            };
            if let Err(error) = result {
                tracing::debug!(session = %session.id, %error, "terminal socket closed");
            }
        })
        .into_response())
}

pub async fn events_socket(State(app): State<Arc<App>>, upgrade: WebSocketUpgrade) -> Response {
    configure(upgrade)
        .on_upgrade(move |socket| async move {
            let (sink, stream) = socket.split();
            if let Err(error) = events(&app, sink, stream).await {
                tracing::debug!(%error, "event socket closed");
            }
        })
        .into_response()
}

fn configure(upgrade: WebSocketUpgrade) -> WebSocketUpgrade {
    upgrade
        .protocols([PROTOCOL])
        .max_message_size(MAX_CLIENT_MESSAGE)
        .max_frame_size(MAX_CLIENT_MESSAGE)
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMessage {
    Resize { cols: u16, rows: u16 },
    TakeControl,
    Visibility { visible: bool },
    Resync,
    Ping,
}

#[derive(Serialize)]
struct Attached<'a> {
    r#type: &'static str,
    client_id: Option<u64>,
    controller: bool,
    status: &'a str,
    pid: Option<u32>,
    cols: u16,
    rows: u16,
}

async fn live(
    runtime: Arc<SessionRuntime>,
    mut sink: Sink,
    mut stream: Stream,
    mut shutdown: watch::Receiver<bool>,
) -> SendResult {
    let attachment = runtime.attach();
    let mut output = runtime.subscribe_output();
    let mut status = runtime.subscribe_status();
    let mut view = runtime.subscribe_view();
    let initial = *view.borrow_and_update();
    let mut controller = initial.controller == Some(attachment.id());
    let status_name = status_name(&status.borrow_and_update());
    send_json(
        &mut sink,
        &Attached {
            r#type: "attached",
            client_id: Some(attachment.id()),
            controller,
            status: status_name,
            pid: Some(runtime.pid()),
            cols: initial.size.cols,
            rows: initial.size.rows,
        },
    )
    .await?;
    let snapshot = runtime.snapshot();
    let mut size = snapshot.size;
    let mut offset = snapshot.sequence;
    sink.send(snapshot_frame(&snapshot)).await?;
    let mut announced_stopping = false;

    loop {
        output.borrow_and_update();
        let current = *view.borrow_and_update();
        if current.size != size {
            offset = flush_until(&runtime, &mut sink, offset, current.resized_at).await?;
            send_json(
                &mut sink,
                &json!({"type": "resize", "cols": current.size.cols, "rows": current.size.rows}),
            )
            .await?;
            size = current.size;
        }
        let is_controller = current.controller == Some(attachment.id());
        if is_controller != controller {
            controller = is_controller;
            send_json(
                &mut sink,
                &json!({"type": "control", "controller": controller}),
            )
            .await?;
        }
        let (next, drained) = flush(&runtime, &mut sink, offset).await?;
        offset = next;
        let current_status = status.borrow_and_update().clone();
        match current_status {
            RuntimeStatus::Exited(exit) if drained => {
                send_json(
                    &mut sink,
                    &json!({
                        "type": "exit",
                        "status": "exited",
                        "exit_code": exit.code,
                        "exit_signal": exit.signal,
                    }),
                )
                .await?;
                return close(&mut sink, CLOSE_NORMAL, "session exited").await;
            }
            RuntimeStatus::Stopping if !announced_stopping => {
                announced_stopping = true;
                send_json(&mut sink, &json!({"type": "status", "status": "stopping"})).await?;
            }
            _ => {}
        }
        if !drained {
            tokio::task::yield_now().await;
        }

        tokio::select! {
            _ = output.changed(), if drained => {}
            _ = status.changed() => {}
            _ = view.changed() => {}
            message = stream.next() => {
                match message {
                    None | Some(Err(_)) => return Ok(()),
                    Some(Ok(Message::Close(_))) => return finish_close(&mut sink).await,
                    Some(Ok(Message::Binary(bytes))) => {
                        if let Err(InputError::NotController) = attachment.write(bytes.to_vec()).await {
                            send_error(&mut sink, "not_controller", "take control of the terminal to type").await?;
                        }
                    }
                    Some(Ok(Message::Text(text))) => {
                        offset = command(&attachment, text.as_str(), &mut sink, offset).await?;
                    }
                    Some(Ok(_)) => {}
                }
            }
            _ = shutdown.changed() => {
                return close(&mut sink, CLOSE_GOING_AWAY, "Agent Bridge is shutting down").await;
            }
            () = std::future::ready(()), if !drained => {}
        }
    }
}

async fn command(
    attachment: &Attachment,
    text: &str,
    sink: &mut Sink,
    offset: u64,
) -> Result<u64, axum::Error> {
    match serde_json::from_str::<ClientMessage>(text) {
        Ok(ClientMessage::Resize { cols, rows }) => {
            if let Err(InputError::NotController) = attachment.resize(TerminalSize { cols, rows }) {
                send_error(
                    sink,
                    "not_controller",
                    "only the controlling client can resize",
                )
                .await?;
            }
            Ok(offset)
        }
        Ok(ClientMessage::TakeControl) => {
            attachment.take_control();
            Ok(offset)
        }
        Ok(ClientMessage::Visibility { visible }) => {
            attachment.set_visible(visible);
            Ok(offset)
        }
        Ok(ClientMessage::Resync) => resync(attachment.runtime(), sink).await,
        Ok(ClientMessage::Ping) => send_json(sink, &json!({"type": "pong"}))
            .await
            .map(|()| offset),
        Err(_) => send_error(sink, "invalid_message", "unrecognised message")
            .await
            .map(|()| offset),
    }
}

async fn flush(
    runtime: &SessionRuntime,
    sink: &mut Sink,
    mut offset: u64,
) -> Result<(u64, bool), axum::Error> {
    for _ in 0..CHUNKS_PER_TURN {
        match runtime.read_from(offset, OUTPUT_CHUNK) {
            RingRead::Bytes(bytes) => {
                send_output(runtime, sink, offset, &bytes).await?;
                offset += bytes.len() as u64;
            }
            RingRead::UpToDate => return Ok((offset, true)),
            RingRead::Evicted => offset = resync(runtime, sink).await?,
        }
    }
    Ok((
        offset,
        matches!(runtime.read_from(offset, 1), RingRead::UpToDate),
    ))
}

async fn flush_until(
    runtime: &SessionRuntime,
    sink: &mut Sink,
    mut offset: u64,
    limit: u64,
) -> Result<u64, axum::Error> {
    while offset < limit {
        let max =
            usize::try_from(limit - offset).map_or(OUTPUT_CHUNK, |left| left.min(OUTPUT_CHUNK));
        match runtime.read_from(offset, max) {
            RingRead::Bytes(bytes) => {
                send_output(runtime, sink, offset, &bytes).await?;
                offset += bytes.len() as u64;
            }
            RingRead::UpToDate => break,
            RingRead::Evicted => return resync(runtime, sink).await,
        }
    }
    Ok(offset)
}

async fn send_output(
    runtime: &SessionRuntime,
    sink: &mut Sink,
    offset: u64,
    bytes: &[u8],
) -> SendResult {
    let started = Instant::now();
    sink.send(output_frame(offset, bytes)).await?;
    runtime.record_sent(bytes.len(), started.elapsed());
    Ok(())
}

async fn resync(runtime: &SessionRuntime, sink: &mut Sink) -> Result<u64, axum::Error> {
    runtime.record_resync();
    let snapshot = runtime.snapshot();
    sink.send(snapshot_frame(&snapshot)).await?;
    Ok(snapshot.sequence)
}

async fn stored(app: &App, session: &Session, mut sink: Sink) -> SendResult {
    let state = app
        .database
        .load_terminal_state(session.id)
        .await
        .ok()
        .flatten();
    let size = state.as_ref().map_or(
        TerminalSize {
            cols: 120,
            rows: 32,
        },
        |(snapshot, _)| snapshot.size,
    );
    send_json(
        &mut sink,
        &Attached {
            r#type: "attached",
            client_id: None,
            controller: false,
            status: session.status.as_str(),
            pid: None,
            cols: size.cols,
            rows: size.rows,
        },
    )
    .await?;
    if let Some((snapshot, _)) = state {
        sink.send(snapshot_frame(&snapshot)).await?;
    }
    send_json(
        &mut sink,
        &json!({
            "type": "exit",
            "status": session.status.as_str(),
            "exit_code": session.exit_code,
            "exit_signal": session.exit_signal,
            "error": session.error,
        }),
    )
    .await?;
    let reason = if session.status == SessionStatus::Interrupted {
        "session was interrupted"
    } else {
        "session is not running"
    };
    close(&mut sink, CLOSE_NORMAL, reason).await
}

async fn events(app: &App, mut sink: Sink, mut stream: Stream) -> SendResult {
    let mut events = app.events.subscribe();
    let mut shutdown = app.shutdown.subscribe();
    send_json(
        &mut sink,
        &json!({"type": "hello", "version": crate::VERSION}),
    )
    .await?;
    loop {
        tokio::select! {
            event = events.recv() => match event {
                Ok(event) => send_json(&mut sink, &event).await?,
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    send_json(&mut sink, &json!({"type": "resync"})).await?;
                }
                Err(broadcast::error::RecvError::Closed) => return Ok(()),
            },
            message = stream.next() => match message {
                None | Some(Err(_)) => return Ok(()),
                Some(Ok(Message::Close(_))) => return finish_close(&mut sink).await,
                Some(Ok(Message::Text(text))) if text.as_str().contains("\"ping\"") => {
                    send_json(&mut sink, &json!({"type": "pong"})).await?;
                }
                Some(Ok(_)) => {}
            },
            _ = shutdown.changed() => {
                send_json(&mut sink, &Event::Shutdown).await?;
                return close(&mut sink, CLOSE_GOING_AWAY, "Agent Bridge is shutting down").await;
            }
        }
    }
}

fn status_name(status: &RuntimeStatus) -> &'static str {
    match status {
        RuntimeStatus::Running => "running",
        RuntimeStatus::Stopping => "stopping",
        RuntimeStatus::Exited(_) => "exited",
    }
}

fn output_frame(offset: u64, bytes: &[u8]) -> Message {
    let mut frame = Vec::with_capacity(9 + bytes.len());
    frame.push(FRAME_OUTPUT);
    frame.extend_from_slice(&offset.to_be_bytes());
    frame.extend_from_slice(bytes);
    Message::Binary(frame.into())
}

fn snapshot_frame(snapshot: &Snapshot) -> Message {
    let mut frame = Vec::with_capacity(13 + snapshot.data.len());
    frame.push(FRAME_SNAPSHOT);
    frame.extend_from_slice(&snapshot.sequence.to_be_bytes());
    frame.extend_from_slice(&snapshot.size.cols.to_be_bytes());
    frame.extend_from_slice(&snapshot.size.rows.to_be_bytes());
    frame.extend_from_slice(&snapshot.data);
    Message::Binary(frame.into())
}

async fn send_json(sink: &mut Sink, value: &impl Serialize) -> SendResult {
    let text = serde_json::to_string(value).map_err(axum::Error::new)?;
    sink.send(Message::Text(text.into())).await
}

async fn send_error(sink: &mut Sink, code: &str, message: &str) -> SendResult {
    send_json(
        sink,
        &json!({"type": "error", "code": code, "message": message}),
    )
    .await
}

async fn finish_close(sink: &mut Sink) -> SendResult {
    match sink.close().await {
        Ok(()) => Ok(()),
        Err(error) => {
            tracing::debug!(%error, "client went away before the close handshake finished");
            Ok(())
        }
    }
}

async fn close(sink: &mut Sink, code: u16, reason: &'static str) -> SendResult {
    sink.send(Message::Close(Some(CloseFrame {
        code,
        reason: reason.into(),
    })))
    .await
}
