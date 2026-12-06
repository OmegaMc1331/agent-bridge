CREATE TABLE session_executions (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL,
    number INTEGER NOT NULL,
    session_name TEXT NOT NULL,
    project_id TEXT,
    repository_id TEXT,
    worktree_id TEXT,
    worktree_path TEXT,
    branch TEXT,
    profile_id TEXT,
    profile_name TEXT NOT NULL,
    program TEXT NOT NULL,
    process_id INTEGER,
    state TEXT NOT NULL CHECK (state IN ('running', 'exited', 'failed', 'interrupted')),
    stop_reason TEXT CHECK (stop_reason IN ('user_stop', 'restart', 'daemon_shutdown', 'process_exit', 'launch_failed', 'daemon_lost')),
    exit_code INTEGER,
    exit_signal TEXT,
    error TEXT,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    UNIQUE (session_id, number)
) STRICT;

CREATE INDEX session_executions_by_state ON session_executions (state);
CREATE INDEX session_executions_by_end ON session_executions (ended_at);

CREATE TABLE supervision_events (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    occurred_at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    category TEXT NOT NULL,
    source TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'error')),
    project_id TEXT,
    repository_id TEXT,
    worktree_id TEXT,
    session_id TEXT,
    execution_id TEXT,
    subject TEXT,
    summary TEXT NOT NULL,
    payload TEXT NOT NULL
) STRICT;

CREATE INDEX supervision_events_by_time ON supervision_events (occurred_at);
CREATE INDEX supervision_events_by_session ON supervision_events (session_id, sequence);
CREATE INDEX supervision_events_by_worktree ON supervision_events (worktree_id, sequence);
CREATE INDEX supervision_events_by_project ON supervision_events (project_id, sequence);

CREATE TABLE notifications (
    id TEXT PRIMARY KEY NOT NULL,
    dedupe_key TEXT NOT NULL UNIQUE,
    event_id TEXT,
    event_sequence INTEGER,
    rule_id TEXT,
    kind TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'error')),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    project_id TEXT,
    worktree_id TEXT,
    session_id TEXT,
    execution_id TEXT,
    desktop INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    read_at INTEGER
) STRICT;

CREATE INDEX notifications_by_time ON notifications (created_at);
CREATE INDEX notifications_unread ON notifications (read_at);

CREATE TABLE notification_rules (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    rule TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    builtin INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;
