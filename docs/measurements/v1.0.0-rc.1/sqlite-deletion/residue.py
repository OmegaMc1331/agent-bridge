# Where the text of a deleted 200 KB screen remains in a WAL-mode SQLite database, for each secure_delete
# mode, after the delete, a passive checkpoint, a truncating checkpoint and VACUUM. Counts are occurrences
# of the marker (written twice in the screen) in the database file and in its write-ahead log.
# Usage: python -I residue.py <empty work folder>
import os, sqlite3, sys, time, shutil, tempfile
MARK = b"DELETED-SCREEN-MARKER-7f3a"
def blob(n, mark):
    body = (b"x" * 997 + b"\n") * (n // 998)
    return mark + body + mark if mark else body
def contains(path, needle):
    try:
        return open(path, "rb").read().count(needle)
    except FileNotFoundError:
        return 0
def where(db):
    return {s: contains(db + s, MARK) for s in ("", "-wal")}
def run(mode):
    d = tempfile.mkdtemp(dir=sys.argv[1])
    db = os.path.join(d, "t.db")
    c = sqlite3.connect(db, isolation_level=None)
    c.execute("PRAGMA journal_mode=WAL"); c.execute("PRAGMA synchronous=NORMAL")
    c.execute(f"PRAGMA secure_delete={mode}")
    c.execute("CREATE TABLE s (id INTEGER PRIMARY KEY, data BLOB NOT NULL) STRICT")
    for i in range(20):
        c.execute("INSERT INTO s VALUES (?, ?)", (i, blob(200_000, MARK if i == 7 else b"")))
    c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    before = where(db)
    c.execute("DELETE FROM s WHERE id = 7")
    after_delete = where(db)
    c.execute("PRAGMA wal_checkpoint(PASSIVE)")
    after_ckpt = where(db)
    c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    after_trunc = where(db)
    c.execute("VACUUM"); c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    after_vacuum = where(db)
    c.close(); shutil.rmtree(d)
    print(f"secure_delete={mode:4} before={before} delete={after_delete} passive={after_ckpt} truncate={after_trunc} vacuum={after_vacuum}")
print("sqlite", sqlite3.sqlite_version)
for mode in ("OFF", "FAST", "ON"):
    run(mode)
