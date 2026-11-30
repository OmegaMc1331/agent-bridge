ALTER TABLE projects ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1));
ALTER TABLE sessions ADD COLUMN position INTEGER NOT NULL DEFAULT 0;

UPDATE projects SET position = (
    SELECT COUNT(*) FROM projects AS other
    WHERE lower(other.name) < lower(projects.name)
       OR (lower(other.name) = lower(projects.name) AND other.id < projects.id)
);

UPDATE sessions SET position = (
    SELECT COUNT(*) FROM sessions AS other
    WHERE other.project_id = sessions.project_id
      AND (other.created_at < sessions.created_at
           OR (other.created_at = sessions.created_at AND other.id < sessions.id))
);

CREATE INDEX sessions_by_position ON sessions (project_id, position);

ALTER TABLE workspace_state ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;

CREATE TABLE preferences (
    id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
    state TEXT NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE layouts (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE,
    layout TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;
