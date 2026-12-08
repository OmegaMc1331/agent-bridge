// The event stream stops serving a caller whose authorization ends, at any
// point of the stream, and never claims a continuity it cannot guarantee.

use std::io::{Read, Write};

use super::*;

pub(super) fn sql(home: &tempfile::TempDir, statements: &[(&'static str, Vec<i64>)]) {
    let database = home.path().join("data").join("agent-bridge.db");
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime");
    runtime.block_on(async {
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&database)
            .busy_timeout(Duration::from_secs(10));
        let pool = sqlx::SqlitePool::connect_with(options)
            .await
            .expect("database");
        for (statement, values) in statements {
            let mut query = sqlx::query(*statement);
            for value in values {
                query = query.bind(*value);
            }
            query.execute(&pool).await.expect(statement);
        }
        pool.close().await;
    });
}

const COPY_EVENTS: &str =
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
    INSERT INTO supervision_events (id, occurred_at, kind, category, source, severity, project_id,
        repository_id, worktree_id, session_id, execution_id, subject, summary, payload)
    SELECT lower(printf('%s-%s-4%s-a%s-%s', hex(randomblob(4)), hex(randomblob(2)),
            substr(hex(randomblob(2)), 2), substr(hex(randomblob(2)), 2), hex(randomblob(6)))),
        e.occurred_at, e.kind, e.category, e.source, e.severity, e.project_id, e.repository_id,
        e.worktree_id, e.session_id, e.execution_id, e.subject, e.summary, e.payload
    FROM n, (SELECT * FROM supervision_events ORDER BY sequence LIMIT 1) AS e";

/// A daemon whose journal holds `count` copies of a real event, with an owner
/// token and the project the event belongs to.
pub(super) fn daemon_with_events(count: i64) -> (Daemon, String, Value) {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    fixture_profile(&daemon, &owner, "holder", &["args"]);
    let project = import_project(&daemon, &owner);
    create_session(&daemon, &owner, &project, "holder");
    until("a first event to copy", WAIT, || {
        let (_, page) = daemon.call(
            "GET",
            "/api/v1/supervision/events?limit=1",
            Some(&owner),
            None,
        );
        page["events"][0]["sequence"].is_i64().then_some(())
    });
    let home = daemon.stop();
    sql(&home, &[(COPY_EVENTS, vec![count])]);
    let daemon = Daemon::start_in(home);
    let owner = daemon.browser_token();
    (daemon, owner, project)
}

fn revoke(daemon: &Daemon, owner: &str, token: &Value) {
    let (status, body) = daemon.call(
        "POST",
        &format!(
            "/api/v1/integration-tokens/{}/revoke",
            token["id"].as_str().expect("token id")
        ),
        Some(owner),
        None,
    );
    assert_eq!(status, 200, "{body}");
}

/// Every frame until the stream closes.
fn rest(stream: &Stream, limit: Duration) -> Vec<Frame> {
    let deadline = Instant::now() + limit;
    let mut frames = Vec::new();
    loop {
        let left = deadline
            .checked_duration_since(Instant::now())
            .expect("the stream closes in time");
        match stream.frames.recv_timeout(left) {
            Ok(frame) => frames.push(frame),
            Err(mpsc::RecvTimeoutError::Disconnected) => return frames,
            Err(mpsc::RecvTimeoutError::Timeout) => panic!("the stream did not close"),
        }
    }
}

fn kinds(frames: &[Frame]) -> Vec<&str> {
    frames.iter().map(|frame| frame.event.as_str()).collect()
}

/// A client that reads only when told to, so the daemon's queue for it fills.
struct Slow {
    socket: std::net::TcpStream,
    seen: Vec<u8>,
}

impl Slow {
    fn open(daemon: &Daemon, token: &str, query: &str) -> Self {
        let mut socket =
            std::net::TcpStream::connect(("127.0.0.1", daemon.info.port)).expect("connects");
        write!(
            socket,
            "GET {API}/events/stream{query} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {token}\r\nAccept: text/event-stream\r\n\r\n",
            daemon.info.port
        )
        .expect("request sent");
        socket
            .set_read_timeout(Some(Duration::from_secs(20)))
            .expect("timeout");
        let mut slow = Self {
            socket,
            seen: Vec::new(),
        };
        slow.read_until("event: supervision_event");
        slow
    }

    fn read_until(&mut self, text: &str) {
        let mut chunk = [0_u8; 8192];
        while !String::from_utf8_lossy(&self.seen).contains(text) {
            let read = self.socket.read(&mut chunk).expect("stream answers");
            assert!(read > 0, "stream closed early");
            self.seen.extend_from_slice(&chunk[..read]);
        }
    }

    /// Reads the rest of the stream, parsed into frames.
    fn finish(mut self) -> Vec<Frame> {
        let mut chunk = [0_u8; 65536];
        loop {
            match self.socket.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => self.seen.extend_from_slice(&chunk[..read]),
            }
            if String::from_utf8_lossy(&self.seen).ends_with("0\r\n\r\n") {
                break;
            }
        }
        let text = String::from_utf8_lossy(&self.seen).replace("\r\n", "\n");
        let mut frames = Vec::new();
        let mut frame = Frame::default();
        for line in text.lines() {
            if line.is_empty() {
                if !frame.event.is_empty() {
                    frames.push(std::mem::take(&mut frame));
                }
            } else if let Some(value) = line.strip_prefix("event:") {
                frame.event = value.trim().to_owned();
            } else if let Some(value) = line.strip_prefix("id:") {
                frame.id = Some(value.trim().to_owned());
            } else if let Some(value) = line.strip_prefix("data:") {
                frame.data.push_str(value.trim_start());
            }
        }
        frames
    }
}

fn sequence(frame: &Frame) -> i64 {
    serde_json::from_str::<Value>(&frame.data).expect("json")["sequence"]
        .as_i64()
        .expect("a sequence")
}

const SEEDED: i64 = 30_000;

#[test]
fn hard08_a_token_revoked_before_its_replay_receives_nothing() {
    let (daemon, owner, _) = daemon_with_events(100);
    let (token, secret) = create_token(&daemon, &owner, &["events:read"], None);
    revoke(&daemon, &owner, &token);
    let refused = open_stream(&daemon, &secret, "?after=0", None)
        .err()
        .expect("the stream is refused");
    assert_eq!(
        (refused.status, refused.body["error"]["code"].as_str()),
        (401, Some("token_revoked"))
    );
    let (_, status) = daemon.call("GET", "/api/v1/status", Some(&owner), None);
    assert_eq!(status["integrations"]["subscriptions"], 0);
}

#[test]
fn hard09_revoking_a_token_during_replay_stops_the_replay() {
    let (daemon, owner, _) = daemon_with_events(SEEDED);
    let (token, secret) = create_token(&daemon, &owner, &["events:read"], None);
    let stream = open_stream(&daemon, &secret, "?after=0", None)
        .map_err(|raw| raw.body)
        .expect("stream");
    stream.next("ready", WAIT).expect("ready");
    stream
        .next("supervision_event", WAIT)
        .expect("the replay starts");
    revoke(&daemon, &owner, &token);
    let revoked = Instant::now();
    let frames = rest(&stream, WAIT);
    let replayed = 1 + frames
        .iter()
        .filter(|frame| frame.event == "supervision_event")
        .count();
    assert_eq!(kinds(&frames).last(), Some(&"token_revoked"));
    assert!(
        replayed < usize::try_from(SEEDED).unwrap(),
        "the whole replay of {replayed} events was sent after the revocation"
    );
    assert!(revoked.elapsed() < Duration::from_secs(5));
}

#[test]
fn hard10_revoking_between_replay_and_live_delivery_sends_no_live_event() {
    let (daemon, owner, project) = daemon_with_events(20);
    let (token, secret) = create_token(&daemon, &owner, &["events:read"], None);
    let stream = open_stream(&daemon, &secret, "?after=0", None)
        .map_err(|raw| raw.body)
        .expect("stream");
    stream.next("ready", WAIT).expect("ready");
    let mut replayed = 0;
    while stream
        .next("supervision_event", Duration::from_millis(800))
        .is_some()
    {
        replayed += 1;
    }
    assert!(replayed >= 20);
    revoke(&daemon, &owner, &token);
    fixture_profile(&daemon, &owner, "late", &["args"]);
    create_session(&daemon, &owner, &project, "late");
    let frames = rest(&stream, WAIT);
    assert_eq!(kinds(&frames), vec!["token_revoked"]);
}

#[test]
fn hard11_revoking_while_the_consumer_is_stalled_frees_the_subscription_at_once() {
    let (daemon, owner, _) = daemon_with_events(SEEDED);
    let (token, secret) = create_token(&daemon, &owner, &["events:read"], None);
    let subscriptions = || {
        let (_, status) = daemon.call("GET", "/api/v1/status", Some(&owner), None);
        status["integrations"]["subscriptions"]
            .as_u64()
            .unwrap_or(0)
    };
    let slow = Slow::open(&daemon, &secret, "?after=0");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(subscriptions(), 1);
    revoke(&daemon, &owner, &token);
    let revoked = Instant::now();
    until("the subscription to end", Duration::from_secs(5), || {
        (subscriptions() == 0).then_some(())
    });
    assert!(revoked.elapsed() < Duration::from_secs(1));
    let frames = slow.finish();
    assert_eq!(kinds(&frames).last(), Some(&"token_revoked"));
    assert!(
        frames
            .iter()
            .filter(|frame| frame.event == "supervision_event")
            .count()
            < usize::try_from(SEEDED).unwrap()
    );
}

/// Starts a daemon with a project and a token that expires `after` once the
/// daemon is up.
fn expiring_token(after: Duration) -> (Daemon, String, Value, String, i64) {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    let project = import_project(&daemon, &owner);
    let (token, secret) = create_token(&daemon, &owner, &["events:read"], None);
    let id = token["id"].as_str().expect("token id").to_owned();
    let home = daemon.stop();
    let database = home.path().join("data").join("agent-bridge.db");
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime");
    let expires_at =
        bridge_core::model::now_ms() + i64::try_from(after.as_millis()).expect("milliseconds");
    runtime.block_on(async {
        let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&database);
        let pool = sqlx::SqlitePool::connect_with(options)
            .await
            .expect("database");
        let changed = sqlx::query("UPDATE integration_tokens SET expires_at = ? WHERE id = ?")
            .bind(expires_at)
            .bind(&id)
            .execute(&pool)
            .await
            .expect("update")
            .rows_affected();
        assert_eq!(changed, 1);
        pool.close().await;
    });
    let daemon = Daemon::start_in(home);
    let owner = daemon.browser_token();
    (daemon, owner, project, secret, expires_at)
}

#[test]
fn hard12_a_silent_stream_ends_within_a_second_of_its_token_expiring() {
    let (daemon, _, _, secret, expires_at) = expiring_token(Duration::from_secs(6));
    let stream = open_stream(&daemon, &secret, "", None)
        .map_err(|raw| raw.body)
        .expect("stream");
    stream.next("ready", WAIT).expect("ready");
    let notice = stream
        .next("token_expired", Duration::from_secs(15))
        .expect("the stream says the token expired");
    let late = bridge_core::model::now_ms() - expires_at;
    assert!(
        (0..1500).contains(&late),
        "ended {late} ms after the expiry"
    );
    let notice: Value = serde_json::from_str(&notice.data).unwrap();
    assert_eq!(notice["reason"], "expired");
    assert!(stream.closed(WAIT));
}

#[test]
fn hard13_a_busy_stream_sends_nothing_that_happened_after_its_token_expired() {
    let (daemon, owner, project, secret, expires_at) = expiring_token(Duration::from_secs(8));
    let stream = open_stream(&daemon, &secret, "", None)
        .map_err(|raw| raw.body)
        .expect("stream");
    stream.next("ready", WAIT).expect("ready");
    let mut frames = Vec::new();
    let mut created = 0;
    // Paced, so that the sessions it starts never use up the computer's
    // pseudo-terminals while the other tests run.
    while bridge_core::model::now_ms() < expires_at + 2_000 {
        let id = format!("busy-{created}");
        fixture_profile(&daemon, &owner, &id, &["args"]);
        create_session(&daemon, &owner, &project, &id);
        created += 1;
        while let Ok(frame) = stream.frames.try_recv() {
            frames.push(frame);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    frames.extend(rest(&stream, WAIT));
    assert_eq!(kinds(&frames).last(), Some(&"token_expired"));
    let delivered: Vec<i64> = frames
        .iter()
        .filter(|frame| frame.event == "supervision_event")
        .map(|frame| {
            serde_json::from_str::<Value>(&frame.data).unwrap()["occurred_at"]
                .as_i64()
                .unwrap()
        })
        .collect();
    assert!(
        !delivered.is_empty(),
        "events were delivered before the expiry"
    );
    assert!(
        delivered.iter().all(|occurred| *occurred < expires_at),
        "an event that happened after the expiry was delivered"
    );
}

#[test]
fn hard14_events_removed_by_retention_during_replay_are_reported() {
    let (daemon, owner, _) = daemon_with_events(SEEDED);
    let (token, secret) = create_token(&daemon, &owner, &["events:read"], None);
    let (_, page) = daemon.call(
        "GET",
        "/api/v1/supervision/events?limit=1",
        Some(&owner),
        None,
    );
    let latest = page["events"][0]["sequence"].as_i64().unwrap();
    let slow = Slow::open(&daemon, &secret, "?after=0");
    let removed_up_to = latest - 2_000;
    sql(
        &daemon.home,
        &[(
            "DELETE FROM supervision_events WHERE sequence <= ?",
            vec![removed_up_to],
        )],
    );
    let reader = std::thread::spawn(move || slow.finish());
    std::thread::sleep(Duration::from_secs(3));
    revoke(&daemon, &owner, &token);
    let frames = reader.join().expect("reader");
    let gap = frames
        .iter()
        .position(|frame| {
            frame.event == "resync_required" && frame.data.contains("\"retention_gap\"")
        })
        .expect("the gap is reported");
    let after_gap: Vec<i64> = frames[gap..]
        .iter()
        .filter(|frame| frame.event == "supervision_event")
        .map(sequence)
        .collect();
    assert!(!after_gap.is_empty());
    assert!(after_gap.iter().all(|value| *value > removed_up_to));
    assert_eq!(kinds(&frames).last(), Some(&"token_revoked"));
}

#[test]
fn hard15_a_replay_that_cannot_read_the_journal_says_so_and_can_resume() {
    let (daemon, owner, _) = daemon_with_events(SEEDED);
    let (_token, secret) = create_token(&daemon, &owner, &["events:read"], None);
    let slow = Slow::open(&daemon, &secret, "?after=0");
    sql(
        &daemon.home,
        &[(
            "ALTER TABLE supervision_events RENAME TO supervision_events_hidden",
            vec![],
        )],
    );
    let frames = slow.finish();
    sql(
        &daemon.home,
        &[(
            "ALTER TABLE supervision_events_hidden RENAME TO supervision_events",
            vec![],
        )],
    );
    let last = frames.last().expect("frames");
    assert_eq!(last.event, "resync_required");
    assert!(last.data.contains("\"read_failed\""), "{}", last.data);
    let resume_after = frames
        .iter()
        .rev()
        .find(|frame| frame.event == "supervision_event")
        .and_then(|frame| frame.id.clone())
        .expect("events before the failure");
    let resumed = open_stream(&daemon, &secret, "", Some(&resume_after))
        .map_err(|raw| raw.body)
        .expect("resumed");
    resumed.next("ready", WAIT).expect("ready");
    let next = resumed
        .next("supervision_event", WAIT)
        .expect("the replay goes on");
    assert_eq!(sequence(&next), resume_after.parse::<i64>().unwrap() + 1);
}

// A refusal sent before the body of a request was read used to close the
// connection with the body unread, which resets it: the client lost the
// answer, and with it the reason and the time to wait.
#[test]
fn a_refused_request_is_answered_even_when_its_body_arrives_late() {
    let daemon = Daemon::start();
    let forged = format!("abt_{}_{}", "0".repeat(16), "1".repeat(64));
    let body = json!({ "padding": "x".repeat(2000) }).to_string();
    for attempt in 0..5 {
        let mut socket =
            std::net::TcpStream::connect(("127.0.0.1", daemon.info.port)).expect("connects");
        socket
            .set_read_timeout(Some(Duration::from_secs(10)))
            .expect("timeout");
        write!(
            socket,
            "POST {API}/agent-events HTTP/1.1
Host: 127.0.0.1:{}
Authorization: Bearer {forged}
Content-Type: application/json
Content-Length: {}

",
            daemon.info.port,
            body.len()
        )
        .expect("headers sent");
        std::thread::sleep(Duration::from_millis(300));
        socket.write_all(body.as_bytes()).expect("body sent");
        let mut answer = Vec::new();
        let mut chunk = [0_u8; 4096];
        while !String::from_utf8_lossy(&answer).contains("invalid_token") {
            match socket.read(&mut chunk) {
                Ok(0) => break,
                Ok(read) => answer.extend_from_slice(&chunk[..read]),
                Err(error) => panic!("attempt {attempt}: the answer was lost: {error}"),
            }
        }
        let answer = String::from_utf8_lossy(&answer);
        assert!(answer.starts_with("HTTP/1.1 401"), "{answer}");
    }
}
