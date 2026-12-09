# Time to save changing screens of 150-260 KB (10 sessions, 40 rounds) in a WAL-mode SQLite database with
# synchronous=NORMAL, as Agent Bridge saves terminal screens, for each secure_delete mode; 7 trials.
# Usage: python -I cost.py <empty work folder>
import os, sqlite3, sys, time, shutil, tempfile, random
def screen(i):
    random.seed(i)
    lines = [(f"{i:08d} " + "".join(random.choice("abcdefghij klmnop") for _ in range(110))).encode() for _ in range(1500 + (i * 37) % 600)]
    return b"\n".join(lines)  # ~200 KB, changes everywhere (scrolling)
def run(mode, sessions, rounds):
    d = tempfile.mkdtemp(dir=sys.argv[1])
    db = os.path.join(d, "t.db")
    c = sqlite3.connect(db, isolation_level=None)
    c.execute("PRAGMA journal_mode=WAL"); c.execute("PRAGMA synchronous=NORMAL")
    c.execute(f"PRAGMA secure_delete={mode}")
    c.execute("CREATE TABLE s (id INTEGER PRIMARY KEY, data BLOB NOT NULL) STRICT")
    for s in range(sessions):
        c.execute("INSERT INTO s VALUES (?, ?)", (s, screen(s)))
    data = [screen(1000 + k) for k in range(rounds)]
    t = time.perf_counter()
    writes = 0
    for r in range(rounds):
        for s in range(sessions):
            c.execute("UPDATE s SET data = ? WHERE id = ?", (data[(r + s) % rounds], s)); writes += 1
    cost = time.perf_counter() - t
    size = os.path.getsize(db); wal = os.path.getsize(db + "-wal")
    c.close(); shutil.rmtree(d)
    return cost * 1000 / writes, size, wal
print("sqlite", sqlite3.sqlite_version)
import statistics
res={m:[] for m in ("OFF","FAST","ON")}
for trial in range(7):
    for mode in ("OFF", "FAST", "ON"):
        ms, size, wal = run(mode, 10, 40)
        res[mode].append(ms)
for m,v in res.items(): print(m, "median", round(statistics.median(v),2), "ms per save; all", [round(x,2) for x in v])
