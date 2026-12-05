CREATE TABLE repositories (
    id TEXT PRIMARY KEY NOT NULL,
    common_dir TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE worktrees (
    id TEXT PRIMARY KEY NOT NULL,
    repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    admin_dir TEXT NOT NULL,
    origin TEXT NOT NULL CHECK (origin IN ('imported', 'managed')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX worktrees_by_project ON worktrees (project_id, created_at);
CREATE INDEX worktrees_by_repository ON worktrees (repository_id);

ALTER TABLE projects ADD COLUMN repository_id TEXT REFERENCES repositories (id) ON DELETE SET NULL;

ALTER TABLE sessions ADD COLUMN repository_id TEXT;
ALTER TABLE sessions ADD COLUMN worktree_id TEXT;

CREATE INDEX sessions_by_worktree ON sessions (worktree_id);

CREATE TABLE git_operations (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('create_worktree', 'remove_worktree', 'switch_branch')),
    project_id TEXT NOT NULL,
    repository_id TEXT NOT NULL,
    worktree_id TEXT,
    request TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('running', 'succeeded', 'failed', 'interrupted', 'recovered')),
    error_code TEXT,
    error TEXT,
    created_at INTEGER NOT NULL,
    finished_at INTEGER
) STRICT;

CREATE INDEX git_operations_by_repository ON git_operations (repository_id, state);
