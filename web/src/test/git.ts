import type { Change, Session, Worktree, WorktreeList, WorktreeStatus } from "../api/types";

export function worktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: "w-home",
    repository_id: "r-1",
    project_id: "p-1",
    name: "repo",
    path: "/work/repo",
    admin_dir: "/work/repo/.git",
    origin: "imported",
    created_at: 1,
    updated_at: 1,
    state: "available",
    main: true,
    home: true,
    branch: "main",
    head: "a".repeat(40),
    detached: false,
    locked: null,
    prunable: null,
    moved_to: null,
    sessions: 0,
    active_sessions: 0,
    ...overrides,
  };
}

export function session(id: string, overrides: Partial<Session> = {}): Session {
  return {
    id,
    project_id: "p-1",
    agent_profile_id: null,
    name: id,
    launch_configuration: {
      profile_id: null,
      profile_name: "Fixture",
      command: "fixture",
      args: [],
      env: {},
    },
    cwd: "/work/repo",
    repository_id: "r-1",
    worktree_id: "w-home",
    status: "exited",
    error: null,
    started_at: null,
    ended_at: null,
    exit_code: 0,
    exit_signal: null,
    process_id: null,
    position: 0,
    created_at: 1,
    updated_at: 1,
    live: null,
    unread: false,
    ...overrides,
  };
}

export function list(worktrees: Worktree[]): WorktreeList {
  return {
    project_id: "p-1",
    repository: { id: "r-1", common_dir: "/work/repo/.git", shallow: false },
    worktrees,
    discovered: [],
    unreadable: 0,
    error_code: null,
    error: null,
  };
}

export function change(overrides: Partial<Change>): Change {
  return {
    path: "file.txt",
    original_path: null,
    kind: "changed",
    index: ".",
    worktree: ".",
    staged: false,
    unstaged: false,
    submodule: false,
    added: null,
    deleted: null,
    binary: false,
    ...overrides,
  };
}

export function status(entries: Change[], overrides: Partial<WorktreeStatus> = {}): WorktreeStatus {
  return {
    worktree_id: "w-home",
    oid: "a".repeat(40),
    branch: "main",
    upstream: null,
    ahead: null,
    behind: null,
    detached: false,
    entries,
    staged: 0,
    unstaged: 0,
    untracked: 0,
    conflicted: 0,
    truncated: false,
    unreadable: 0,
    operations: [],
    checked_at: 0,
    ...overrides,
  };
}
