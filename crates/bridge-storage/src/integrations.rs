use serde::{Deserialize, Serialize};
use sqlx::Row;
use sqlx::sqlite::SqliteRow;

use crate::{Database, StorageError};

/// An integration token as stored: the secret itself is never kept, only its
/// SHA-256 digest. Scopes and resources are kept as the daemon wrote them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenRecord {
    pub id: String,
    pub name: String,
    pub secret_hash: String,
    pub scopes: Vec<String>,
    pub resources: serde_json::Value,
    pub created_at: i64,
    pub expires_at: Option<i64>,
    pub last_used_at: Option<i64>,
    pub revoked_at: Option<i64>,
}

/// A file Agent Bridge wrote for an integration, with the digest of what it
/// wrote, so disabling removes it only if nobody changed it since.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GeneratedFile {
    pub path: String,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IntegrationRecord {
    pub id: String,
    pub kind: String,
    pub manifest: Option<serde_json::Value>,
    pub enabled: bool,
    pub granted_permissions: Vec<String>,
    pub generated_files: Vec<GeneratedFile>,
    pub registered_at: i64,
    pub updated_at: i64,
    pub last_error: Option<String>,
}

impl Database {
    pub async fn insert_token(&self, token: &TokenRecord) -> Result<(), StorageError> {
        sqlx::query(
            "INSERT INTO integration_tokens (id, name, secret_hash, scopes, resources, created_at,
                expires_at, last_used_at, revoked_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&token.id)
        .bind(&token.name)
        .bind(&token.secret_hash)
        .bind(serde_json::to_string(&token.scopes)?)
        .bind(serde_json::to_string(&token.resources)?)
        .bind(token.created_at)
        .bind(token.expires_at)
        .bind(token.last_used_at)
        .bind(token.revoked_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn list_tokens(&self) -> Result<Vec<TokenRecord>, StorageError> {
        sqlx::query("SELECT * FROM integration_tokens ORDER BY created_at, id")
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(token_from_row)
            .collect()
    }

    pub async fn revoke_token(&self, id: &str, at: i64) -> Result<bool, StorageError> {
        let result = sqlx::query(
            "UPDATE integration_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
        )
        .bind(at)
        .bind(id)
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn delete_token(&self, id: &str) -> Result<bool, StorageError> {
        let result = sqlx::query("DELETE FROM integration_tokens WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(result.rows_affected() == 1)
    }

    pub async fn record_token_use(&self, uses: &[(String, i64)]) -> Result<(), StorageError> {
        if uses.is_empty() {
            return Ok(());
        }
        let mut transaction = self.write().await?;
        for (id, at) in uses {
            sqlx::query(
                "UPDATE integration_tokens SET last_used_at = MAX(COALESCE(last_used_at, 0), ?)
                 WHERE id = ?",
            )
            .bind(at)
            .bind(id)
            .execute(&mut *transaction)
            .await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    pub async fn list_integrations(&self) -> Result<Vec<IntegrationRecord>, StorageError> {
        sqlx::query("SELECT * FROM integrations ORDER BY registered_at, id")
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(integration_from_row)
            .collect()
    }

    pub async fn save_integration(&self, record: &IntegrationRecord) -> Result<(), StorageError> {
        sqlx::query(
            "INSERT INTO integrations (id, kind, manifest, enabled, granted_permissions,
                generated_files, registered_at, updated_at, last_error)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, manifest = excluded.manifest,
                enabled = excluded.enabled, granted_permissions = excluded.granted_permissions,
                generated_files = excluded.generated_files, updated_at = excluded.updated_at,
                last_error = excluded.last_error",
        )
        .bind(&record.id)
        .bind(&record.kind)
        .bind(
            record
                .manifest
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
        )
        .bind(record.enabled)
        .bind(serde_json::to_string(&record.granted_permissions)?)
        .bind(serde_json::to_string(&record.generated_files)?)
        .bind(record.registered_at)
        .bind(record.updated_at)
        .bind(&record.last_error)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn delete_integration(&self, id: &str) -> Result<bool, StorageError> {
        let mut transaction = self.write().await?;
        let result = sqlx::query("DELETE FROM integrations WHERE id = ?")
            .bind(id)
            .execute(&mut *transaction)
            .await?;
        sqlx::query("UPDATE agent_profiles SET adapter = NULL WHERE adapter = ?")
            .bind(id)
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(result.rows_affected() == 1)
    }
}

fn token_from_row(row: &SqliteRow) -> Result<TokenRecord, StorageError> {
    Ok(TokenRecord {
        id: row.try_get("id")?,
        name: row.try_get("name")?,
        secret_hash: row.try_get("secret_hash")?,
        scopes: serde_json::from_str(&row.try_get::<String, _>("scopes")?)?,
        resources: serde_json::from_str(&row.try_get::<String, _>("resources")?)?,
        created_at: row.try_get("created_at")?,
        expires_at: row.try_get("expires_at")?,
        last_used_at: row.try_get("last_used_at")?,
        revoked_at: row.try_get("revoked_at")?,
    })
}

fn integration_from_row(row: &SqliteRow) -> Result<IntegrationRecord, StorageError> {
    let manifest: Option<String> = row.try_get("manifest")?;
    Ok(IntegrationRecord {
        id: row.try_get("id")?,
        kind: row.try_get("kind")?,
        manifest: manifest.as_deref().map(serde_json::from_str).transpose()?,
        enabled: row.try_get("enabled")?,
        granted_permissions: serde_json::from_str(
            &row.try_get::<String, _>("granted_permissions")?,
        )?,
        generated_files: serde_json::from_str(&row.try_get::<String, _>("generated_files")?)?,
        registered_at: row.try_get("registered_at")?,
        updated_at: row.try_get("updated_at")?,
        last_error: row.try_get("last_error")?,
    })
}
