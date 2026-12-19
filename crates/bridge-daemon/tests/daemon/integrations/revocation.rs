// A revocation takes effect at once whatever the database is doing (FQ2-F01),
// and one that took effect is never undone by a restart (FQ2-F02).

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use super::streams::sql;
use super::*;

/// The bound S-14 and S-15 hold every revocation to.
const BOUND: Duration = Duration::from_secs(1);

const REFUSE_REVOCATIONS: &str = "CREATE TRIGGER refuse_revocation
    BEFORE UPDATE OF revoked_at ON integration_tokens
    BEGIN SELECT RAISE(ABORT, 'injected storage failure'); END";
const ALLOW_REVOCATIONS: &str = "DROP TRIGGER refuse_revocation";

fn revoke_path(id: &str) -> String {
    format!("/api/v1/integration-tokens/{id}/revoke")
}

fn post_in_background(daemon: &Daemon, token: &str, path: &str) -> JoinHandle<(u16, Value)> {
    let agent = daemon.agent();
    let url = daemon.url(path);
    let bearer = format!("Bearer {token}");
    std::thread::spawn(move || {
        let response = agent
            .post(&url)
            .header("Authorization", &bearer)
            .send_empty()
            .expect("daemon answers");
        let status = response.status().as_u16();
        let text = response.into_body().read_to_string().unwrap_or_default();
        (status, serde_json::from_str(&text).unwrap_or(Value::Null))
    })
}

fn refused(daemon: &Daemon, secret: &str) -> (u16, Value) {
    public(daemon, secret, "/projects")
}

fn listed(daemon: &Daemon, id: &str) -> Value {
    let (status, tokens) = daemon.cli("GET", "/api/v1/integration-tokens", None);
    assert_eq!(status, 200, "{tokens}");
    tokens
        .as_array()
        .expect("tokens")
        .iter()
        .find(|token| token["id"] == id)
        .cloned()
        .expect("the token is listed")
}

fn storage(daemon: &Daemon) -> Value {
    let (status, body) = daemon.cli("GET", "/api/v1/status", None);
    assert_eq!(status, 200, "{body}");
    body["storage"].clone()
}

#[test]
fn rc4_every_stream_is_told_of_a_revocation_at_once_while_the_database_is_locked() {
    let daemon = Daemon::start();
    let owner = daemon.info.token.clone();
    let (token, secret) = create_token(&daemon, &owner, &["events:read"], None);
    let id = token["id"].as_str().expect("id").to_owned();
    let streams: Vec<Stream> = (0..3)
        .map(|_| {
            let stream = open_stream(&daemon, &secret, "", None)
                .map_err(|raw| raw.body)
                .expect("stream");
            stream.next("ready", WAIT).expect("ready");
            stream
        })
        .collect();

    let lock = WriteLock::hold(&daemon.home);
    let asked = Instant::now();
    let revoking = post_in_background(&daemon, &owner, &revoke_path(&id));
    for (index, stream) in streams.iter().enumerate() {
        let notice = stream.next("token_revoked", BOUND.saturating_sub(asked.elapsed()));
        assert!(
            notice.is_some(),
            "stream {index} was not told within {BOUND:?} while the database was locked"
        );
    }
    let told = asked.elapsed();
    let (status, body) = refused(&daemon, &secret);
    assert_eq!(
        (status, body["error"]["code"].as_str()),
        (401, Some("token_revoked")),
        "{body}"
    );
    lock.release();

    let (status, answer) = revoking.join().expect("revocation");
    assert_eq!(status, 200, "{answer}");
    assert_eq!(answer["state"], "revoked", "{answer}");
    for stream in &streams {
        assert!(stream.closed(WAIT), "a revoked stream ends");
    }
    eprintln!(
        "every stream was told {} ms after the request",
        told.as_millis()
    );
}

#[test]
fn rc4_a_revocation_that_took_effect_survives_a_restart_while_the_database_stays_locked() {
    let daemon = Daemon::start();
    let owner = daemon.info.token.clone();
    let (token, secret) = create_token(&daemon, &owner, &["projects:read"], None);
    let id = token["id"].as_str().expect("id").to_owned();

    let lock = WriteLock::hold(&daemon.home);
    let asked = Instant::now();
    let (status, answer) = daemon.cli("POST", &revoke_path(&id), None);
    let answered = asked.elapsed();
    let (during, during_body) = refused(&daemon, &secret);
    // The daemon stops before the database could record anything.
    let home = daemon.stop();
    lock.release();

    let daemon = Daemon::start_in(home);
    let (after, after_body) = refused(&daemon, &secret);
    assert_eq!(
        (during, after),
        (401, 401),
        "revocation answered {status} {answer}; while the daemon ran the token got {during} {during_body}, after a restart {after} {after_body}"
    );
    assert_eq!(after_body["error"]["code"], "token_revoked");
    assert_eq!(status, 200, "{answer}");
    assert_eq!(answer["state"], "revoked", "{answer}");
    assert!(answered < BOUND, "answered after {answered:?}");
    let token = listed(&daemon, &id);
    assert_eq!(token["state"], "revoked", "{token}");
    assert_eq!(token["revoked_at"], answer["revoked_at"], "{token}");
    assert_eq!(storage(&daemon)["revocations_pending"], 0);
}

#[test]
fn rc4_a_revocation_the_database_refuses_is_kept_and_written_after_a_restart() {
    let daemon = Daemon::start();
    let owner = daemon.info.token.clone();
    let (token, secret) = create_token(&daemon, &owner, &["projects:read"], None);
    let id = token["id"].as_str().expect("id").to_owned();
    sql(&daemon.home, &[(REFUSE_REVOCATIONS, vec![])]);

    let (status, answer) = daemon.cli("POST", &revoke_path(&id), None);
    let (during, _) = refused(&daemon, &secret);
    let pending = storage(&daemon)["revocations_pending"].clone();
    let home = daemon.stop();
    sql(&home, &[(ALLOW_REVOCATIONS, vec![])]);

    let daemon = Daemon::start_in(home);
    let (after, after_body) = refused(&daemon, &secret);
    assert_eq!(
        (during, after),
        (401, 401),
        "revocation answered {status} {answer}; after a restart {after_body}"
    );
    assert_eq!(status, 200, "{answer}");
    assert_eq!(
        pending, 1,
        "the database refused it: the pending file holds it"
    );
    assert_eq!(listed(&daemon, &id)["state"], "revoked");
    assert_eq!(storage(&daemon)["revocations_pending"], 0);
}

#[test]
fn rc4_a_revocation_that_cannot_be_saved_says_so_and_can_be_repeated() {
    let daemon = Daemon::start();
    let owner = daemon.info.token.clone();
    let (token, secret) = create_token(&daemon, &owner, &["projects:read"], None);
    let id = token["id"].as_str().expect("id").to_owned();
    sql(&daemon.home, &[(REFUSE_REVOCATIONS, vec![])]);
    let pending_file = daemon.home.path().join("data").join("revocations.pending");
    std::fs::create_dir(&pending_file).expect("block the pending revocations file");

    let (status, answer) = daemon.cli("POST", &revoke_path(&id), None);
    assert_eq!(status, 503, "{answer}");
    assert_eq!(answer["error"]["code"], "revocation_not_saved", "{answer}");
    let (during, body) = refused(&daemon, &secret);
    assert_eq!(
        (during, body["error"]["code"].as_str()),
        (401, Some("token_revoked")),
        "a revocation that could not be saved still holds while the daemon runs"
    );

    std::fs::remove_dir(&pending_file).expect("unblock");
    sql(&daemon.home, &[(ALLOW_REVOCATIONS, vec![])]);
    let (status, answer) = daemon.cli("POST", &revoke_path(&id), None);
    assert_eq!(status, 200, "repeating it saves it: {answer}");
    let home = daemon.stop();
    let daemon = Daemon::start_in(home);
    let (after, _) = refused(&daemon, &secret);
    assert_eq!(after, 401);
}

#[test]
fn rc4_a_token_deleted_while_the_database_is_locked_stays_revoked() {
    let daemon = Daemon::start();
    let owner = daemon.info.token.clone();
    let (token, secret) = create_token(&daemon, &owner, &["projects:read"], None);
    let id = token["id"].as_str().expect("id").to_owned();
    let path = format!("/api/v1/integration-tokens/{id}");

    let lock = WriteLock::hold(&daemon.home);
    let (status, answer) = daemon.cli("DELETE", &path, None);
    let (during, _) = refused(&daemon, &secret);
    let home = daemon.stop();
    lock.release();

    let daemon = Daemon::start_in(home);
    let (after, after_body) = refused(&daemon, &secret);
    assert_eq!(
        (during, after),
        (401, 401),
        "deletion answered {status} {answer}; after a restart {after_body}"
    );
    assert_eq!(status, 503, "{answer}");
    assert_eq!(answer["error"]["code"], "storage_unavailable", "{answer}");
    assert_eq!(listed(&daemon, &id)["state"], "revoked");
    let (status, _) = daemon.cli("DELETE", &path, None);
    assert_eq!(status, 204);
}

#[test]
fn rc4_revoking_again_keeps_the_first_revocation() {
    let daemon = Daemon::start();
    let owner = daemon.info.token.clone();
    let (token, _) = create_token(&daemon, &owner, &["projects:read"], None);
    let id = token["id"].as_str().expect("id").to_owned();
    let (status, first) = daemon.cli("POST", &revoke_path(&id), None);
    assert_eq!(status, 200, "{first}");
    std::thread::sleep(Duration::from_millis(20));
    let (status, second) = daemon.cli("POST", &revoke_path(&id), None);
    assert_eq!(status, 200, "{second}");
    assert_eq!(first["revoked_at"], second["revoked_at"]);
    assert_eq!(listed(&daemon, &id)["revoked_at"], first["revoked_at"]);
}

#[test]
fn rc4_no_request_that_starts_after_a_revocation_is_answered_is_authorized() {
    let daemon = Daemon::start();
    let owner = daemon.info.token.clone();
    let (token, secret) = create_token(&daemon, &owner, &["projects:read"], None);
    let id = token["id"].as_str().expect("id").to_owned();
    let stop = Arc::new(AtomicBool::new(false));
    let callers: Vec<JoinHandle<Vec<(Instant, u16)>>> = (0..4)
        .map(|_| {
            let agent = daemon.agent();
            let url = daemon.url(&format!("{API}/projects"));
            let bearer = format!("Bearer {secret}");
            let stop = Arc::clone(&stop);
            std::thread::spawn(move || {
                let mut seen = Vec::new();
                while !stop.load(Ordering::Relaxed) {
                    let started = Instant::now();
                    let response = agent
                        .get(&url)
                        .header("Authorization", &bearer)
                        .call()
                        .expect("daemon answers");
                    seen.push((started, response.status().as_u16()));
                }
                seen
            })
        })
        .collect();
    std::thread::sleep(Duration::from_millis(300));
    let (status, answer) = daemon.cli("POST", &revoke_path(&id), None);
    let answered = Instant::now();
    assert_eq!(status, 200, "{answer}");
    std::thread::sleep(Duration::from_millis(300));
    stop.store(true, Ordering::Relaxed);
    let seen: Vec<(Instant, u16)> = callers
        .into_iter()
        .flat_map(|caller| caller.join().expect("caller"))
        .collect();
    let late: Vec<u16> = seen
        .iter()
        .filter(|(started, _)| *started >= answered)
        .map(|(_, status)| *status)
        .collect();
    assert!(
        seen.iter().any(|(_, status)| *status == 200),
        "the token worked before"
    );
    assert!(!late.is_empty(), "requests were made after the revocation");
    assert!(
        late.iter().all(|status| *status == 401),
        "a request started after the revocation was answered {late:?}"
    );
}

// The answer to a durable revocation reads nothing from the database, so it is
// not held up while every connection waits out the lock for other writes.
#[test]
fn rc4_a_revocation_is_answered_at_once_while_other_writes_wait_for_the_database() {
    let daemon = Daemon::start();
    let owner = daemon.info.token.clone();
    let (token, secret) = create_token(&daemon, &owner, &["projects:read"], None);
    let id = token["id"].as_str().expect("id").to_owned();

    let lock = WriteLock::hold(&daemon.home);
    let writers: Vec<JoinHandle<u16>> = (0..6)
        .map(|index| {
            let agent = daemon.agent();
            let url = daemon.url("/api/v1/integration-tokens");
            let bearer = format!("Bearer {owner}");
            std::thread::spawn(move || {
                agent
                    .post(&url)
                    .header("Authorization", &bearer)
                    .send_json(
                        json!({ "name": format!("waiting {index}"), "scopes": ["projects:read"] }),
                    )
                    .map(|response| response.status().as_u16())
                    .unwrap_or(0)
            })
        })
        .collect();
    std::thread::sleep(Duration::from_millis(500));
    let asked = Instant::now();
    let (status, answer) = daemon.cli("POST", &revoke_path(&id), None);
    let answered = asked.elapsed();
    lock.release();

    assert_eq!(status, 200, "{answer}");
    assert_eq!(answer["state"], "revoked", "{answer}");
    assert!(
        answered < BOUND,
        "the revocation was answered after {answered:?} while other writes waited"
    );
    assert_eq!(refused(&daemon, &secret).0, 401);
    for writer in writers {
        let status = writer.join().expect("writer");
        assert!(
            status == 201 || status == 503,
            "a write that met the lock either waited it out or said so: {status}"
        );
    }
}
