CREATE TABLE integration_tokens (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    secret_hash TEXT NOT NULL,
    scopes TEXT NOT NULL,
    resources TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    last_used_at INTEGER,
    revoked_at INTEGER
) STRICT;

CREATE TABLE integrations (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('builtin_adapter', 'external', 'profile_package')),
    manifest TEXT,
    enabled INTEGER NOT NULL,
    granted_permissions TEXT NOT NULL,
    generated_files TEXT NOT NULL DEFAULT '[]',
    registered_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_error TEXT
) STRICT;

ALTER TABLE agent_profiles ADD COLUMN adapter TEXT;
ALTER TABLE agent_profiles ADD COLUMN verified INTEGER NOT NULL DEFAULT 1;
