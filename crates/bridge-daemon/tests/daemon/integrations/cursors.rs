// Paging events and notifications with a token limited to some resources:
// version 1.1 pages with ids, which say nothing about the rest of the
// computer, and refuses cursors the token cannot use.

use super::*;

struct Fixture {
    daemon: Daemon,
    mine: Value,
    token: String,
    foreign_event: String,
    foreign_notification: String,
}

fn start_crashing(daemon: &Daemon, owner: &str, project: &Value) {
    let (status, session) = daemon.call(
        "POST",
        "/api/v1/sessions",
        Some(owner),
        Some(json!({"project_id": project["id"], "profile_id": "crasher"})),
    );
    assert_eq!(status, 201, "{session}");
}

fn owner_events(daemon: &Daemon, project: &Value) -> Vec<Value> {
    let (status, page) = public(
        daemon,
        &daemon.info.token,
        &format!(
            "/events?limit=500&project_id={}",
            project["id"].as_str().expect("id")
        ),
    );
    assert_eq!(status, 200, "{page}");
    page["events"].as_array().expect("events").clone()
}

fn owner_notifications(daemon: &Daemon) -> Vec<Value> {
    let (status, page) = public(daemon, &daemon.info.token, "/notifications?limit=200");
    assert_eq!(status, 200, "{page}");
    page["items"].as_array().expect("items").clone()
}

fn fixture() -> Fixture {
    let daemon = Daemon::start();
    let owner = daemon.browser_token();
    fixture_profile(&daemon, &owner, "crasher", &["exit", "3"]);
    let mine = import_named_project(&daemon, &owner, "mine");
    let theirs = import_named_project(&daemon, &owner, "theirs");
    for _ in 0..4 {
        start_crashing(&daemon, &owner, &mine);
        start_crashing(&daemon, &owner, &theirs);
    }
    until("every run to end and notify", WAIT, || {
        let exits = |project: &Value| {
            owner_notifications(&daemon)
                .iter()
                .filter(|n| n["project_id"] == project["id"] && n["kind"] == "session_exited")
                .count()
        };
        (exits(&mine) == 4 && exits(&theirs) == 4).then_some(())
    });
    let foreign_event = owner_events(&daemon, &theirs)[0]["id"]
        .as_str()
        .expect("id")
        .to_owned();
    let foreign_notification = owner_notifications(&daemon)
        .into_iter()
        .find(|n| n["project_id"] == theirs["id"])
        .expect("a notification of the other project")["id"]
        .as_str()
        .expect("id")
        .to_owned();
    let (_, token) = create_token(
        &daemon,
        &owner,
        &["events:read", "notifications:read"],
        Some(json!({"kind": "projects", "ids": [mine["id"]]})),
    );
    Fixture {
        daemon,
        mine,
        token,
        foreign_event,
        foreign_notification,
    }
}

fn keys(value: &Value) -> Vec<&str> {
    let mut keys: Vec<&str> = value
        .as_object()
        .expect("an object")
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    keys
}

fn ids(values: &[Value]) -> Vec<String> {
    values
        .iter()
        .map(|value| value["id"].as_str().expect("id").to_owned())
        .collect()
}

#[test]
fn hard20_a_scoped_token_pages_with_ids_and_learns_nothing_of_other_projects() {
    let Fixture {
        daemon,
        mine,
        token,
        ..
    } = fixture();
    let expected = ids(&owner_events(&daemon, &mine));
    assert!(expected.len() >= 8, "{expected:?}");

    let mut newest_first = Vec::new();
    let mut path = "/events?limit=3".to_owned();
    loop {
        let (status, page) = public11(&daemon, &token, &path);
        assert_eq!(status, 200, "{page}");
        assert_eq!(keys(&page), ["after_id", "before_id", "events", "more"]);
        let events = page["events"].as_array().expect("events");
        for event in events {
            assert_eq!(event["project_id"], mine["id"], "{event}");
            assert!(event.get("sequence").is_none(), "{event}");
        }
        newest_first.extend(ids(events));
        if page["more"] == false {
            break;
        }
        path = format!(
            "/events?limit=3&before_id={}",
            page["before_id"].as_str().expect("a cursor")
        );
    }
    assert_eq!(newest_first, expected, "every event once, newest first");

    let oldest = newest_first.last().expect("an event").clone();
    let mut oldest_first = vec![oldest.clone()];
    let mut path = format!("/events?limit=3&after_id={oldest}");
    loop {
        let (status, page) = public11(&daemon, &token, &path);
        assert_eq!(status, 200, "{page}");
        let events = page["events"].as_array().expect("events");
        oldest_first.extend(ids(events));
        if page["more"] == false {
            assert_eq!(
                page["after_id"],
                *oldest_first.last().expect("an event"),
                "the newest event read is where to resume"
            );
            break;
        }
        path = format!(
            "/events?limit=3&after_id={}",
            page["after_id"].as_str().expect("a cursor")
        );
    }
    oldest_first.reverse();
    assert_eq!(oldest_first, expected, "every event once, oldest first");

    let expected: Vec<String> = ids(&owner_notifications(&daemon)
        .into_iter()
        .filter(|n| n["project_id"] == mine["id"])
        .collect::<Vec<_>>());
    assert!(expected.len() >= 4, "{expected:?}");
    let mut read = Vec::new();
    let mut path = "/notifications?limit=1".to_owned();
    loop {
        let (status, page) = public11(&daemon, &token, &path);
        assert_eq!(status, 200, "{page}");
        assert_eq!(keys(&page), ["before_id", "items", "more"]);
        let items = page["items"].as_array().expect("items");
        for item in items {
            assert!(item.get("event_sequence").is_none(), "{item}");
        }
        read.extend(ids(items));
        if page["more"] == false {
            break;
        }
        path = format!(
            "/notifications?limit=1&before_id={}",
            page["before_id"].as_str().expect("a cursor")
        );
    }
    assert_eq!(read, expected);

    let stream = open_stream_with(&daemon, &token, &format!("?after_id={oldest}"), &[V1_1])
        .unwrap_or_else(|raw| panic!("{}", raw.body));
    let ready = stream.next("ready", WAIT).expect("ready");
    let ready: Value = serde_json::from_str(&ready.data).expect("JSON");
    assert_eq!(keys(&ready), ["after_id"]);
    let mut replayed = Vec::new();
    while replayed.len() < newest_first.len() - 1 {
        let frame = stream.next("supervision_event", WAIT).expect("an event");
        let event: Value = serde_json::from_str(&frame.data).expect("JSON");
        assert_eq!(frame.id.as_deref(), event["id"].as_str());
        assert!(event.get("sequence").is_none());
        replayed.push(event["id"].as_str().expect("id").to_owned());
    }
    replayed.reverse();
    assert_eq!(replayed, newest_first[..newest_first.len() - 1]);
    drop(stream);

    // A stream started from now says where to resume, so that a client that
    // receives nothing before it reconnects misses nothing either.
    let stream =
        open_stream_with(&daemon, &token, "", &[V1_1]).unwrap_or_else(|raw| panic!("{}", raw.body));
    let ready = stream.next("ready", WAIT).expect("ready");
    let ready: Value = serde_json::from_str(&ready.data).expect("JSON");
    assert_eq!(ready["after_id"], newest_first[0].as_str());
    drop(stream);
    let owner = daemon.browser_token();
    start_crashing(&daemon, &owner, &mine);
    let missed = until("the events of a run started meanwhile", WAIT, || {
        let events = owner_events(&daemon, &mine);
        (events.len() >= newest_first.len() + 2).then_some(events)
    });
    let missed = ids(&missed[..missed.len() - newest_first.len()]);
    let stream = open_stream_with(
        &daemon,
        &token,
        "",
        &[V1_1, ("Last-Event-ID", &newest_first[0])],
    )
    .unwrap_or_else(|raw| panic!("{}", raw.body));
    stream.next("ready", WAIT).expect("ready");
    let mut resumed = Vec::new();
    while resumed.len() < missed.len() {
        let frame = stream.next("supervision_event", WAIT).expect("an event");
        resumed.push(frame.id.expect("an id"));
    }
    resumed.reverse();
    assert_eq!(resumed, missed);
}

fn code(answer: &(u16, Value)) -> (u16, Option<&str>) {
    (answer.0, answer.1["error"]["code"].as_str())
}

#[test]
fn hard21_cursors_a_token_cannot_use_are_refused() {
    let Fixture {
        daemon,
        mine,
        token,
        foreign_event,
        foreign_notification,
    } = fixture();
    let events = owner_events(&daemon, &mine);
    let mine_event = events[0]["id"].as_str().expect("id").to_owned();
    let mut altered = mine_event.clone().into_bytes();
    altered[0] = if altered[0] == b'0' { b'1' } else { b'0' };
    let altered = String::from_utf8(altered).expect("text");

    for path in [
        "/events?after_id=not-an-id".to_owned(),
        "/events?before_id=12".to_owned(),
        "/notifications?before_id=%00".to_owned(),
    ] {
        let answer = public11(&daemon, &token, &path);
        assert_eq!(code(&answer), (400, Some("invalid_query")), "{path}");
    }
    for path in [
        "/events?after=1".to_owned(),
        "/events?before=99999".to_owned(),
        "/notifications?before=99999".to_owned(),
    ] {
        let answer = public11(&daemon, &token, &path);
        assert_eq!(
            code(&answer),
            (400, Some("invalid_cursor")),
            "{path}: sequences count the whole computer"
        );
    }
    let answer = public11(
        &daemon,
        &token,
        &format!("/events?after_id={mine_event}&before_id={mine_event}"),
    );
    assert_eq!(answer.0, 400, "{}", answer.1);
    for path in [
        format!("/events?after_id={altered}"),
        format!("/events?before_id={altered}"),
        format!("/events?after_id={foreign_event}"),
        format!("/events?before_id={foreign_event}"),
        format!("/notifications?before_id={foreign_notification}"),
    ] {
        let answer = public11(&daemon, &token, &path);
        assert_eq!(
            code(&answer),
            (410, Some("cursor_unknown")),
            "{path}: a foreign cursor is answered as one that does not exist"
        );
    }
    let (status, page) = public(
        &daemon,
        &daemon.info.token,
        &format!("/events?after_id={foreign_event}"),
    );
    assert_eq!(status, 200, "the token that reaches it may use it: {page}");

    // Retention removes the oldest events and notifications of the project.
    let oldest = events.last().expect("an event");
    let oldest_id = oldest["id"].as_str().expect("id").to_owned();
    let mine_notification = owner_notifications(&daemon)
        .into_iter()
        .find(|n| n["project_id"] == mine["id"])
        .expect("a notification")["id"]
        .as_str()
        .expect("id")
        .to_owned();
    let mut rowid = None;
    let mut path = "/notifications?limit=1".to_owned();
    while rowid.is_none() {
        let (_, page) = public(&daemon, &daemon.info.token, &path);
        let cursor = page["before"].as_i64().expect("a cursor");
        if page["items"][0]["id"] == mine_notification.as_str() {
            rowid = Some(cursor);
        }
        path = format!("/notifications?limit=1&before={cursor}");
    }
    super::streams::sql(
        &daemon.home,
        &[
            (
                "DELETE FROM supervision_events WHERE sequence <= ?",
                vec![oldest["sequence"].as_i64().expect("a sequence")],
            ),
            (
                "DELETE FROM notifications WHERE rowid = ?",
                vec![rowid.expect("found")],
            ),
        ],
    );
    let answer = public11(
        &daemon,
        &token,
        &format!("/notifications?before_id={mine_notification}"),
    );
    assert_eq!(code(&answer), (410, Some("cursor_unknown")));
    for path in [
        format!("/events?after_id={oldest_id}"),
        format!("/events?before_id={oldest_id}"),
    ] {
        let answer = public11(&daemon, &token, &path);
        assert_eq!(code(&answer), (410, Some("cursor_unknown")), "{path}");
    }

    for (query, headers) in [
        (format!("?after_id={oldest_id}"), vec![V1_1]),
        (
            String::new(),
            vec![V1_1, ("Last-Event-ID", foreign_event.as_str())],
        ),
        (
            String::new(),
            vec![V1_1, ("Last-Event-ID", altered.as_str())],
        ),
    ] {
        let stream = open_stream_with(&daemon, &token, &query, &headers)
            .unwrap_or_else(|raw| panic!("{}", raw.body));
        let resync = stream.next("resync_required", WAIT).expect("a resync");
        let resync: Value = serde_json::from_str(&resync.data).expect("JSON");
        assert_eq!(resync, json!({"reason": "cursor_unknown"}));
        let ready = stream.next("ready", WAIT).expect("ready");
        let ready: Value = serde_json::from_str(&ready.data).expect("JSON");
        assert_eq!(
            ready,
            json!({"after_id": owner_events(&daemon, &mine)[0]["id"]}),
            "the stream follows from the newest event within reach"
        );
    }
    for (query, headers) in [
        ("?after=1", vec![V1_1]),
        ("", vec![V1_1, ("Last-Event-ID", "42")]),
        ("", vec![]),
    ] {
        let refused = open_stream_with(&daemon, &token, query, &headers)
            .err()
            .expect("refused");
        assert_eq!(refused.status, 400, "{query} {headers:?}: {}", refused.body);
    }
}

#[test]
fn a_page_of_the_largest_size_says_whether_another_follows() {
    let (daemon, owner, _) = super::streams::daemon_with_events(600);
    let (_, secret) = create_token(&daemon, &owner, &["events:read"], None);
    let (status, first) = public11(&daemon, &secret, "/events?limit=500");
    assert_eq!(status, 200, "{first}");
    assert_eq!(first["events"].as_array().map(Vec::len), Some(500));
    assert_eq!(first["more"], true, "older events remain");
    let mut seen = 500;
    let mut oldest = first["before_id"].as_str().expect("before_id").to_owned();
    let mut more = true;
    while more {
        let (status, page) = public11(
            &daemon,
            &secret,
            &format!("/events?limit=500&before_id={oldest}"),
        );
        assert_eq!(status, 200, "{page}");
        seen += page["events"].as_array().map_or(0, Vec::len);
        more = page["more"] == true;
        if let Some(id) = page["before_id"].as_str() {
            oldest = id.to_owned();
        }
    }
    assert!(seen > 600, "every event was paged through: {seen}");
    let (status, ahead) = public11(
        &daemon,
        &secret,
        &format!("/events?limit=500&after_id={oldest}"),
    );
    assert_eq!(status, 200, "{ahead}");
    assert_eq!(ahead["events"].as_array().map(Vec::len), Some(500));
    assert_eq!(ahead["more"], true, "newer events remain");
}
