//! Looking at the database file and compacting it, outside the daemon.
//!
//! Deleting a row leaves its bytes in unused pages of the file, and older versions of a page stay in
//! the write-ahead log until SQLite writes over them. Compacting copies the live data into a new file
//! (`VACUUM`) and empties the log, so what was deleted is no longer in either. SQLite makes the
//! rewrite atomic: if it is interrupted, the database stays as it was before.

use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use sqlx::SqlitePool;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

use crate::{Database, StorageError};

/// What the database file holds, in pages.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Facts {
    pub schema_version: i64,
    pub page_size: u64,
    pub pages: u64,
    pub free_pages: u64,
}

impl Facts {
    /// Space taken by pages that hold no live data, which may still hold deleted bytes. Deleted bytes
    /// can also remain in the free space of pages still in use, which this does not count.
    pub fn free_bytes(&self) -> u64 {
        self.free_pages * self.page_size
    }
}

/// An existing database opened on one connection, without creating it or running a migration.
pub struct DatabaseFile {
    pool: SqlitePool,
}

impl DatabaseFile {
    pub async fn open(path: &Path, read_only: bool) -> Result<Self, StorageError> {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(false)
            .read_only(read_only)
            .busy_timeout(Duration::from_secs(5));
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await?;
        Ok(Self { pool })
    }

    pub async fn facts(&self) -> Result<Facts, StorageError> {
        let tracked: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = 'schema_migrations'",
        )
        .fetch_one(&self.pool)
        .await?;
        let schema_version: i64 = if tracked == 0 {
            0
        } else {
            sqlx::query_scalar("SELECT COALESCE(MAX(version), 0) FROM schema_migrations")
                .fetch_one(&self.pool)
                .await?
        };
        let page_size: i64 = sqlx::query_scalar("PRAGMA page_size")
            .fetch_one(&self.pool)
            .await?;
        let pages: i64 = sqlx::query_scalar("PRAGMA page_count")
            .fetch_one(&self.pool)
            .await?;
        let free_pages: i64 = sqlx::query_scalar("PRAGMA freelist_count")
            .fetch_one(&self.pool)
            .await?;
        let count = |value: i64| u64::try_from(value).unwrap_or(0);
        Ok(Facts {
            schema_version,
            page_size: count(page_size),
            pages: count(pages),
            free_pages: count(free_pages),
        })
    }

    /// `PRAGMA quick_check`: fails when SQLite finds the file damaged.
    pub async fn check(&self) -> Result<(), StorageError> {
        let findings: Vec<String> = sqlx::query_scalar("PRAGMA quick_check")
            .fetch_all(&self.pool)
            .await?;
        if findings.len() == 1 && findings[0] == "ok" {
            Ok(())
        } else {
            Err(StorageError::Corrupt(format!(
                "SQLite reports the database file as damaged: {}",
                findings.join("; ")
            )))
        }
    }

    /// Rewrites the file with only its live data and empties the write-ahead log. The caller makes sure
    /// no other program uses the database.
    pub async fn compact(&self) -> Result<(), StorageError> {
        let found = self.facts().await?.schema_version;
        let supported = Database::schema_version();
        if found > supported {
            return Err(StorageError::NewerSchema { found, supported });
        }
        self.check().await?;
        self.checkpoint().await?;
        sqlx::raw_sql("VACUUM").execute(&self.pool).await?;
        self.checkpoint().await?;
        self.check().await
    }

    async fn checkpoint(&self) -> Result<(), StorageError> {
        let (busy, _, _): (i64, i64, i64) = sqlx::query_as("PRAGMA wal_checkpoint(TRUNCATE)")
            .fetch_one(&self.pool)
            .await?;
        if busy == 0 {
            Ok(())
        } else {
            Err(StorageError::Invalid(
                "another program is using the database".to_owned(),
            ))
        }
    }

    pub async fn close(self) {
        self.pool.close().await;
    }
}
