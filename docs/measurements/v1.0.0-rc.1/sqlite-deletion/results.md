# SQLite deletion study (v1.0.0-rc.1)

Run on 2026-12-09 on the Windows 11 qualification machine (exFAT data drive, other work running), with Python's SQLite 3.50.4; Agent Bridge bundles its own SQLite through `sqlx`, with the same on-disk behaviour. Used by [data management](../../../data-management.md#why-secure_delete-is-not-used).

## `residue.py`

Occurrences of a marker written twice in a deleted 200 KB screen, in the database file (`''`) and its write-ahead log (`-wal`):

```
sqlite 3.50.4
secure_delete=OFF  before={'': 2, '-wal': 0} delete={'': 2, '-wal': 1} passive={'': 2, '-wal': 1} truncate={'': 2, '-wal': 0} vacuum={'': 0, '-wal': 0}
secure_delete=FAST before={'': 2, '-wal': 0} delete={'': 2, '-wal': 0} passive={'': 1, '-wal': 0} truncate={'': 1, '-wal': 0} vacuum={'': 0, '-wal': 0}
secure_delete=ON   before={'': 2, '-wal': 0} delete={'': 2, '-wal': 0} passive={'': 0, '-wal': 0} truncate={'': 0, '-wal': 0} vacuum={'': 0, '-wal': 0}
```

With the default (`OFF`), the deleted text stays in the database file until `VACUUM`. `FAST` clears the cells on the screen's first page but not its overflow pages. `ON` clears everything at the checkpoint. `VACUUM` with a truncating checkpoint removes it in every mode.

## `cost.py`

Milliseconds per screen save, 7 trials of 400 saves each:

```
sqlite 3.50.4
OFF median 1.97 ms per save; all [1.97, 2.01, 1.93, 1.92, 5.55, 7.48, 1.79]
FAST median 1.9 ms per save; all [1.79, 2.04, 1.85, 1.9, 4.64, 7.03, 1.83]
ON median 3.34 ms per save; all [3.23, 9.15, 3.18, 9.31, 3.35, 3.34, 3.25]
```

The machine was shared, hence the outliers; the medians are what the page uses. A first run that saved identical screens measured nothing, since SQLite skips writing overflow pages whose content did not change; screens here differ on every save and in size.
