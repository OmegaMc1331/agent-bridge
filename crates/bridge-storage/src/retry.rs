//! Writes that wait out a busy database.
//!
//! SQLite answers "database is locked" when another connection keeps the write
//! lock past the busy timeout, or a stalled disk keeps the daemon's own
//! connections waiting. Such a write did nothing, so it can be made again
//! without being made twice. Writes Agent Bridge makes on its own (the end of a
//! run, the exit of a session) and writes that record something a request has
//! already done (a process started or stopped) are tried again for a bounded
//! time instead of being dropped. A write that gives up is counted and logged.

use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::sync::Semaphore;

use crate::{Database, StorageError};

/// How long a write Agent Bridge makes on its own is tried again.
pub const BACKGROUND_PATIENCE: Duration = Duration::from_secs(120);
/// How long a write that records what a request already did is tried again.
pub const REQUEST_PATIENCE: Duration = Duration::from_secs(30);
/// How long writes are tried again once the daemon is stopping: what is still
/// unwritten then is reconciled when it starts again.
const STOPPING_PATIENCE: Duration = Duration::from_secs(5);
const FIRST_PAUSE: Duration = Duration::from_millis(100);
const LONGEST_PAUSE: Duration = Duration::from_secs(2);
/// Connections that writes being tried again may hold at once, so reads and
/// new requests always find one of the pool's four.
const RETRYING_WRITERS: usize = 2;

const SQLITE_BUSY: i32 = 5;
const SQLITE_LOCKED: i32 = 6;

/// What happened to the writes tried again since the daemon started.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct WriteStats {
    /// Attempts that found the database busy and were followed by another.
    pub retried: u64,
    /// Writes given up: the database stayed busy past their patience, or
    /// refused them for another reason.
    pub failed: u64,
}

#[derive(Debug)]
pub(crate) struct Retries {
    retried: AtomicU64,
    failed: AtomicU64,
    stopping: AtomicBool,
    writers: Semaphore,
}

impl Default for Retries {
    fn default() -> Self {
        Self {
            retried: AtomicU64::new(0),
            failed: AtomicU64::new(0),
            stopping: AtomicBool::new(false),
            writers: Semaphore::new(RETRYING_WRITERS),
        }
    }
}

impl StorageError {
    /// Whether the database was only busy: another connection held its lock
    /// past the busy timeout, or no connection was free in time. Nothing was
    /// written, so the write can be made again.
    pub fn is_busy(&self) -> bool {
        match self {
            Self::Database(sqlx::Error::PoolTimedOut) => true,
            Self::Database(sqlx::Error::Database(error)) => error
                .code()
                .and_then(|code| code.parse::<i32>().ok())
                .is_some_and(|code| matches!(code & 0xff, SQLITE_BUSY | SQLITE_LOCKED)),
            _ => false,
        }
    }
}

/// Where a write being tried again stands.
#[derive(Debug)]
pub struct Attempts {
    started: Instant,
    pause: Duration,
    patience: Duration,
}

impl Attempts {
    pub fn new(patience: Duration) -> Self {
        Self {
            started: Instant::now(),
            pause: FIRST_PAUSE,
            patience,
        }
    }
}

impl Database {
    /// Makes `write` until it succeeds, for as long as the database is only
    /// busy and `patience` lasts. Any other error is returned at once: trying
    /// again would not help. `write` must change nothing when it fails, as a
    /// single statement or a transaction does.
    pub async fn retrying<T, F, Fut>(
        &self,
        what: &'static str,
        patience: Duration,
        mut write: F,
    ) -> Result<T, StorageError>
    where
        F: FnMut() -> Fut,
        Fut: Future<Output = Result<T, StorageError>>,
    {
        let mut attempts = Attempts::new(patience);
        loop {
            let result = {
                let _writer = self.retries.writers.acquire().await.ok();
                write().await
            };
            match result {
                Ok(value) => return Ok(value),
                Err(error) => {
                    if !self.again(what, &mut attempts, &error).await {
                        return Err(error);
                    }
                }
            }
        }
    }

    /// After a failed attempt of a write: whether to make it again, once a
    /// pause has passed. For writes [`Self::retrying`] cannot take, such as one
    /// that changes what it is given.
    pub async fn again(
        &self,
        what: &'static str,
        attempts: &mut Attempts,
        error: &StorageError,
    ) -> bool {
        let patience = if self.retries.stopping.load(Ordering::Relaxed) {
            attempts.patience.min(STOPPING_PATIENCE)
        } else {
            attempts.patience
        };
        if !error.is_busy() || attempts.started.elapsed() + attempts.pause > patience {
            self.retries.failed.fetch_add(1, Ordering::Relaxed);
            let waited_ms =
                u64::try_from(attempts.started.elapsed().as_millis()).unwrap_or(u64::MAX);
            tracing::error!(write = what, %error, waited_ms, "a write was given up");
            return false;
        }
        self.retries.retried.fetch_add(1, Ordering::Relaxed);
        tracing::warn!(write = what, %error, "the database is busy; the write will be tried again");
        tokio::time::sleep(attempts.pause).await;
        attempts.pause = (attempts.pause * 2).min(LONGEST_PAUSE);
        true
    }

    pub fn write_stats(&self) -> WriteStats {
        WriteStats {
            retried: self.retries.retried.load(Ordering::Relaxed),
            failed: self.retries.failed.load(Ordering::Relaxed),
        }
    }

    /// Shortens the patience of writes from now on, so stopping the daemon
    /// does not wait for a database that stays busy.
    pub fn stop_retrying(&self) {
        self.retries.stopping.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::AtomicU32;

    use sqlx::Connection;
    use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};

    use super::*;

    async fn holder(path: &std::path::Path) -> SqliteConnection {
        let options = SqliteConnectOptions::new().filename(path);
        let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
        sqlx::query("BEGIN IMMEDIATE")
            .execute(&mut connection)
            .await
            .unwrap();
        connection
    }

    async fn release(mut connection: SqliteConnection) {
        sqlx::query("ROLLBACK")
            .execute(&mut connection)
            .await
            .unwrap();
        connection.close().await.unwrap();
    }

    async fn write(database: &Database, key: &str) -> Result<(), StorageError> {
        sqlx::query("INSERT INTO metadata (key, value) VALUES (?, '1')")
            .bind(key)
            .execute(&database.pool)
            .await?;
        Ok(())
    }

    #[tokio::test]
    async fn a_write_waits_for_a_lock_held_past_the_busy_timeout() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("bridge.db");
        let database = Database::open(&path).await.unwrap();
        let lock = holder(&path).await;
        // Released once a write has been tried again: SQLite's busy timeout
        // adds up the pauses it means to make, and a loaded machine can
        // stretch them, so the first attempt may wait well past 5 s.
        let watched = database.clone();
        let released = tokio::spawn(async move {
            let started = tokio::time::Instant::now();
            while watched.write_stats().retried == 0 && started.elapsed() < Duration::from_secs(60)
            {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            release(lock).await;
        });
        let attempts = AtomicU32::new(0);
        database
            .retrying("test", Duration::from_secs(30), || {
                attempts.fetch_add(1, Ordering::Relaxed);
                write(&database, "once")
            })
            .await
            .expect("written once the lock is released");
        released.await.unwrap();
        assert!(attempts.load(Ordering::Relaxed) >= 2);
        let stats = database.write_stats();
        assert!(stats.retried >= 1, "{stats:?}");
        assert_eq!(stats.failed, 0);
        let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM metadata WHERE key = 'once'")
            .fetch_one(&database.pool)
            .await
            .unwrap();
        assert_eq!(rows, 1, "a retried write is made once");
    }

    #[tokio::test]
    async fn a_write_gives_up_after_its_patience_and_is_counted() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("bridge.db");
        let database = Database::open(&path).await.unwrap();
        let lock = holder(&path).await;
        let error = database
            .retrying("test", Duration::from_secs(1), || write(&database, "never"))
            .await
            .expect_err("the lock outlasts the patience");
        assert!(error.is_busy(), "{error}");
        assert_eq!(database.write_stats().failed, 1);
        release(lock).await;
    }

    #[tokio::test]
    async fn a_refused_write_is_not_tried_again() {
        let folder = tempfile::tempdir().unwrap();
        let database = Database::open(&folder.path().join("bridge.db"))
            .await
            .unwrap();
        sqlx::query(
            "CREATE TRIGGER refuse BEFORE INSERT ON metadata
             BEGIN SELECT RAISE(ABORT, 'injected failure'); END",
        )
        .execute(&database.pool)
        .await
        .unwrap();
        let attempts = Arc::new(AtomicU32::new(0));
        let error = database
            .retrying("test", Duration::from_secs(30), || {
                attempts.fetch_add(1, Ordering::Relaxed);
                write(&database, "refused")
            })
            .await
            .expect_err("refused");
        assert!(!error.is_busy(), "{error}");
        assert_eq!(attempts.load(Ordering::Relaxed), 1);
        assert_eq!(
            database.write_stats(),
            WriteStats {
                retried: 0,
                failed: 1
            }
        );
    }
}
