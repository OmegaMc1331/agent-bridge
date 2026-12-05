import pathlib

p = pathlib.Path("crates/bridge-daemon/src/sessions.rs")
t = p.read_text(encoding="utf-8")
new = """    let mut announced = false;
    loop {
        let current = *unread.borrow_and_update();
        if current != announced {
            announced = current;
            let _ = events.send(Event::SessionActivity {
                id,
                unread: current,
            });
        }
        if unread.changed().await.is_err() {
            break;
        }
        tokio::time::sleep(ACTIVITY_COALESCE).await;
    }
"""
old = """    let mut announced = *unread.borrow_and_update();
    while unread.changed().await.is_ok() {
        tokio::time::sleep(ACTIVITY_COALESCE).await;
        let current = *unread.borrow_and_update();
        if current != announced {
            announced = current;
            let _ = events.send(Event::SessionActivity {
                id,
                unread: current,
            });
        }
    }
"""
assert t.count(new) == 1
p.write_text(t.replace(new, old), encoding="utf-8", newline="\n")
print("restored the activity announcer of ffc810f^ (before 4ae95f5)")
