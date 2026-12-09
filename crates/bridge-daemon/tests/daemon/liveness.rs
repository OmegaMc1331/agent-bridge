use tokio_tungstenite::tungstenite::protocol::CloseFrame;

use super::*;

const QUICK: Liveness = Liveness {
    heartbeat: Duration::from_millis(250),
    unresponsive_after: Duration::from_millis(1500),
    detach_after: Duration::from_millis(4000),
};

struct Client {
    socket: Socket,
    terminal: Terminal,
    pinged: Instant,
    close: Option<CloseFrame>,
}

impl Client {
    fn attach(daemon: &Daemon, token: &str, id: &str) -> Self {
        let socket = connect(daemon, &format!("/ws/v1/sessions/{id}"), token, None)
            .expect("terminal client");
        let mut client = Self {
            socket,
            terminal: Terminal::default(),
            pinged: Instant::now(),
            close: None,
        };
        client.read_until("attachment", |terminal| {
            terminal.has_message("attached").is_some() && !terminal.snapshots.is_empty()
        });
        client
    }

    fn controls(&self) -> bool {
        self.terminal
            .messages
            .iter()
            .rev()
            .find_map(|message| match message["type"].as_str() {
                Some("control" | "attached") => message["controller"].as_bool(),
                _ => None,
            })
            .unwrap_or(false)
    }

    fn send(&mut self, message: Value) {
        self.socket
            .send(Message::Text(message.to_string().into()))
            .expect("send message");
    }

    fn type_text(&mut self, text: &str) {
        self.socket
            .send(Message::Binary(text.as_bytes().to_vec().into()))
            .expect("send input");
    }

    fn read_once(&mut self) {
        match self.socket.read() {
            Ok(Message::Close(frame)) => {
                self.close = frame;
                self.terminal.closed = true;
            }
            Ok(message) => self.terminal.apply(message),
            Err(tungstenite::Error::Io(error))
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock
                        | std::io::ErrorKind::TimedOut
                        | std::io::ErrorKind::Interrupted
                ) => {}
            Err(tungstenite::Error::ConnectionClosed | tungstenite::Error::AlreadyClosed) => {
                self.terminal.closed = true;
            }
            Err(error) => panic!("socket error: {error}"),
        }
        if self.terminal.output.len() > 1 << 20 {
            let keep = self.terminal.output.len() - 4096;
            self.terminal.output.drain(..keep);
        }
    }

    /// Reads like a page whose script runs: answers the heartbeat on time.
    fn live(&mut self) {
        if self.pinged.elapsed() >= QUICK.heartbeat && !self.terminal.closed {
            self.send(json!({"type": "ping"}));
            self.pinged = Instant::now();
        }
        self.read_once();
    }

    fn read_until(&mut self, what: &str, mut done: impl FnMut(&Terminal) -> bool) {
        let deadline = Instant::now() + WAIT;
        while !done(&self.terminal) {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            assert!(
                !self.terminal.closed,
                "socket closed while waiting for {what}"
            );
            self.live();
        }
    }
}

impl Terminal {
    fn apply(&mut self, message: Message) {
        match message {
            Message::Text(text) => self
                .messages
                .push(serde_json::from_str(text.as_str()).expect("json message")),
            Message::Binary(frame) => match frame[0] {
                1 => {
                    self.next_offset = Some(
                        u64::from_be_bytes(frame[1..9].try_into().expect("offset"))
                            + (frame.len() - 9) as u64,
                    );
                    self.output.extend_from_slice(&frame[9..]);
                }
                2 => {
                    let sequence = u64::from_be_bytes(frame[1..9].try_into().expect("sequence"));
                    self.snapshots.push((sequence, frame[13..].to_vec()));
                    self.next_offset = Some(sequence);
                }
                other => panic!("unknown frame type {other}"),
            },
            _ => {}
        }
    }
}

fn transport(daemon: &Daemon, token: &str, id: &str) -> Value {
    diagnostics(daemon, token, id)["transport"].clone()
}

fn start_lines(daemon: &Daemon, token: &str) -> String {
    fixture_profile(daemon, token, "lines", &["lines"]);
    let project = import_project(daemon, token);
    let session = create_session(daemon, token, &project, "lines");
    session["id"].as_str().expect("session id").to_owned()
}

/// Lets `frozen` stay silent while `others` keep answering, until `done` or the deadline.
fn wait_while_frozen(
    others: &mut [&mut Client],
    frozen: Option<&mut Client>,
    within: Duration,
    what: &str,
    mut done: impl FnMut(&[&mut Client]) -> bool,
) {
    let deadline = Instant::now() + within;
    let mut frozen = frozen;
    while !done(others) {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        for client in others.iter_mut() {
            client.live();
        }
        if let Some(frozen) = frozen.as_deref_mut()
            && !frozen.terminal.closed
        {
            frozen.read_once();
        }
    }
}

#[test]
fn a_silent_controller_hands_over_control_and_is_disconnected() {
    let daemon = Daemon::start_with(tempfile::tempdir().expect("home"), QUICK);
    let token = daemon.browser_token();
    let id = start_lines(&daemon, &token);
    let mut frozen = Client::attach(&daemon, &token, &id);
    let mut watcher = Client::attach(&daemon, &token, &id);
    assert!(frozen.controls());
    assert!(!watcher.controls());
    assert_eq!(
        frozen.terminal.has_message("attached").expect("attached")["heartbeat_ms"],
        250
    );

    let froze = Instant::now();
    wait_while_frozen(
        &mut [&mut watcher],
        Some(&mut frozen),
        WAIT,
        "control to pass to the client that answers",
        |others| others[0].controls(),
    );
    let handed_over = froze.elapsed();
    assert!(
        handed_over >= QUICK.unresponsive_after - Duration::from_millis(300),
        "control moved after {handed_over:?}"
    );
    let marked = transport(&daemon, &token, &id);
    assert_eq!(marked["clients"], 2, "{marked}");
    assert_eq!(marked["unresponsive_clients"], 1, "{marked}");
    watcher.type_text("from the watcher\r");
    watcher.read_until("the watcher's input", |terminal| {
        terminal.output_text().contains("LINE from the watcher")
    });

    wait_while_frozen(
        &mut [&mut watcher],
        Some(&mut frozen),
        WAIT,
        "the silent client to be disconnected",
        |_| transport(&daemon, &token, &id)["clients"] == 1,
    );
    let detached = froze.elapsed();
    assert!(
        detached >= QUICK.detach_after - Duration::from_millis(300),
        "disconnected after {detached:?}"
    );
    let deadline = Instant::now() + WAIT;
    while !frozen.terminal.closed {
        assert!(Instant::now() < deadline, "no close frame");
        frozen.read_once();
    }
    let close = frozen.close.as_ref().expect("close frame");
    assert_eq!(u16::from(close.code), 4001);
    let after = transport(&daemon, &token, &id);
    assert_eq!(after["unresponsive_clients"], 0, "{after}");
    assert_eq!(after["unresponsive_detaches"], 1, "{after}");
    assert!(watcher.controls());

    let mut returned = Client::attach(&daemon, &token, &id);
    assert!(
        !returned.controls(),
        "a page that comes back attaches again as a viewer"
    );
    returned.type_text("stale\r");
    returned.read_until("refusal", |terminal| {
        terminal
            .messages
            .iter()
            .any(|message| message["code"] == "not_controller")
    });
    returned.send(json!({"type": "take_control"}));
    returned.read_until("explicit control", |terminal| {
        terminal
            .messages
            .iter()
            .any(|message| message["type"] == "control" && message["controller"] == true)
    });
    returned.type_text("taken back\r");
    returned.read_until("input after taking control", |terminal| {
        terminal.output_text().contains("LINE taken back")
    });
    assert!(!returned.terminal.output_text().contains("LINE stale"));
}

#[test]
fn clients_that_keep_answering_are_never_disconnected() {
    let daemon = Daemon::start_with(tempfile::tempdir().expect("home"), QUICK);
    let token = daemon.browser_token();
    let id = start_lines(&daemon, &token);
    let mut shown = Client::attach(&daemon, &token, &id);
    let mut hidden = Client::attach(&daemon, &token, &id);
    hidden.send(json!({"type": "visibility", "visible": false}));
    let until = Instant::now() + QUICK.detach_after * 2;
    while Instant::now() < until {
        shown.live();
        hidden.live();
        assert!(!shown.terminal.closed && !hidden.terminal.closed);
    }
    let after = transport(&daemon, &token, &id);
    assert_eq!(after["clients"], 2, "{after}");
    assert_eq!(after["unresponsive_clients"], 0, "{after}");
    assert_eq!(after["unresponsive_detaches"], 0, "{after}");
    assert!(shown.controls());
    shown.type_text("still here\r");
    shown.read_until("input", |terminal| {
        terminal.output_text().contains("LINE still here")
    });
}

#[test]
fn a_client_that_speaks_again_does_not_take_control_back_by_itself() {
    let daemon = Daemon::start_with(tempfile::tempdir().expect("home"), QUICK);
    let token = daemon.browser_token();
    let id = start_lines(&daemon, &token);
    let mut stalled = Client::attach(&daemon, &token, &id);
    let mut watcher = Client::attach(&daemon, &token, &id);
    wait_while_frozen(
        &mut [&mut watcher],
        Some(&mut stalled),
        WAIT,
        "control to pass",
        |others| others[0].controls(),
    );
    let messages = stalled.terminal.messages.len();
    stalled.send(json!({"type": "ping"}));
    stalled.send(json!({"type": "visibility", "visible": true}));
    stalled.type_text("queued while frozen\r");
    stalled.read_until("refused input", |terminal| {
        terminal.messages[messages..]
            .iter()
            .any(|message| message["code"] == "not_controller")
    });
    let settle = Instant::now() + QUICK.unresponsive_after;
    while Instant::now() < settle {
        stalled.live();
        watcher.live();
    }
    assert!(!stalled.controls(), "{:?}", stalled.terminal.messages);
    assert!(watcher.controls());
    let now = transport(&daemon, &token, &id);
    assert_eq!(now["unresponsive_clients"], 0, "{now}");
    assert_eq!(now["clients"], 2, "{now}");

    drop(watcher);
    stalled.read_until("control after the controller left", |terminal| {
        terminal
            .messages
            .iter()
            .any(|message| message["type"] == "control" && message["controller"] == true)
    });
    stalled.type_text("after the handover\r");
    stalled.read_until("input", |terminal| {
        terminal.output_text().contains("LINE after the handover")
    });
    assert!(
        !stalled
            .terminal
            .output_text()
            .contains("LINE queued while frozen")
    );
}

#[test]
fn a_frozen_client_that_stops_reading_is_still_released() {
    let daemon = Daemon::start_with(tempfile::tempdir().expect("home"), QUICK);
    let token = daemon.browser_token();
    fixture_profile(&daemon, &token, "burst", &["burst", "400000", "frozen"]);
    let project = import_project(&daemon, &token);
    let session = create_session(&daemon, &token, &project, "burst");
    let id = session["id"].as_str().expect("session id").to_owned();
    let mut frozen = Client::attach(&daemon, &token, &id);
    frozen.read_until("the burst waits", |terminal| {
        shown_text(terminal).contains("frozen WAITING")
    });
    let mut watcher = Client::attach(&daemon, &token, &id);
    frozen.type_text("\r");
    let froze = Instant::now();
    wait_while_frozen(
        &mut [&mut watcher],
        None,
        Duration::from_secs(60),
        "control to pass while the frozen client reads nothing",
        |others| others[0].controls(),
    );
    wait_while_frozen(
        &mut [&mut watcher],
        None,
        Duration::from_secs(60),
        "the frozen client to be disconnected",
        |_| transport(&daemon, &token, &id)["clients"] == 1,
    );
    assert!(froze.elapsed() >= QUICK.detach_after - Duration::from_millis(300));
    let after = transport(&daemon, &token, &id);
    assert_eq!(after["unresponsive_detaches"], 1, "{after}");
    watcher.read_until("the end of the burst", |terminal| {
        shown_text(terminal).contains("frozen READY")
    });
    watcher.type_text("typed by the watcher\r");
    watcher.read_until("input", |terminal| {
        terminal.output_text().contains("LINE typed by the watcher")
    });
    drop(frozen);
}
