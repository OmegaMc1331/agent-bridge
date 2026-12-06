export type SessionStatus = "starting" | "running" | "stopping" | "exited" | "failed" | "interrupted";

export const ACTIVE_STATUSES: readonly SessionStatus[] = ["starting", "running", "stopping"];

export function isActive(status: SessionStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

export interface GitInfo {
  available: boolean;
  root: string | null;
  branch: string | null;
  head: string | null;
  detached: boolean;
  linked_worktree: boolean;
  error_code: string | null;
  error: string | null;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  remote_url: string | null;
  position: number;
  favorite: boolean;
  created_at: number;
  updated_at: number;
  repository_id: string | null;
  git: GitInfo;
}

export interface Availability {
  status: "available" | "not_found" | "invalid";
  path: string | null;
  kind: "native" | "batch" | null;
  message: string | null;
}

export interface AgentProfile {
  id: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, null>;
  created_at: number;
  updated_at: number;
  availability: Availability;
  inherited_overrides: string[];
}

export interface ProfileInput {
  id?: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string | null>;
}

export interface Preset {
  id: string;
  name: string;
  command: string;
  homepage: string;
}

export interface LaunchConfiguration {
  profile_id: string | null;
  profile_name: string;
  command: string;
  args: string[];
  env: Record<string, null>;
}

export interface LiveInfo {
  clients: number;
  controlled: boolean;
  cols: number;
  rows: number;
}

export interface Session {
  id: string;
  project_id: string;
  agent_profile_id: string | null;
  name: string;
  launch_configuration: LaunchConfiguration;
  cwd: string;
  repository_id: string | null;
  worktree_id: string | null;
  status: SessionStatus;
  error: string | null;
  started_at: number | null;
  ended_at: number | null;
  exit_code: number | null;
  exit_signal: string | null;
  process_id: number | null;
  position: number;
  created_at: number;
  updated_at: number;
  live: LiveInfo | null;
  unread: boolean;
}

export type Direction = "horizontal" | "vertical";

export interface GroupNode {
  type: "group";
  id: string;
  tabs: string[];
  active: string | null;
}

export interface SplitNode {
  type: "split";
  id: string;
  direction: Direction;
  ratio: number;
  children: [LayoutNode, LayoutNode];
}

export type LayoutNode = GroupNode | SplitNode;

export interface Layout {
  root: LayoutNode;
  focused_group: string | null;
  maximized_group: string | null;
}

export interface Workspace {
  revision: number;
  layout: Layout;
  selected_project: string | null;
  collapsed_projects: string[];
  recent_sessions: string[];
}

export interface SavedLayout {
  id: string;
  name: string;
  layout: Layout;
  created_at: number;
  updated_at: number;
}

export type CursorStyle = "block" | "bar" | "underline";

export type ThemeName =
  "agent-bridge-dark" | "agent-bridge-light" | "one-dark" | "nord" | "tokyo-night" | "monochrome";

export interface TerminalPreferences {
  font_size: number;
  font_family: string;
  line_height: number;
  letter_spacing: number;
  cursor_style: CursorStyle;
  cursor_blink: boolean;
  theme: ThemeName;
  scrollback_lines: number;
}

export interface GitPreferences {
  worktree_root: string;
}

export interface Preferences {
  terminal: TerminalPreferences;
  confirm_before_stop: boolean;
  shortcuts: Record<string, string>;
  git: GitPreferences;
}

export type PreferencesPatch = {
  terminal?: { [K in keyof TerminalPreferences]?: TerminalPreferences[K] | null } | null;
  confirm_before_stop?: boolean | null;
  shortcuts?: Record<string, string | null> | null;
  git?: { worktree_root?: string | null } | null;
};

export const SCROLLBACK_CHOICES = [2000, 5000, 10000, 25000] as const;

export const DEFAULT_TERMINAL_PREFERENCES: TerminalPreferences = {
  font_size: 13,
  font_family: "",
  line_height: 1.2,
  letter_spacing: 0,
  cursor_style: "block",
  cursor_blink: true,
  theme: "agent-bridge-dark",
  scrollback_lines: 5000,
};

export const DEFAULT_GIT_PREFERENCES: GitPreferences = { worktree_root: "" };

export const DEFAULT_PREFERENCES: Preferences = {
  terminal: DEFAULT_TERMINAL_PREFERENCES,
  confirm_before_stop: true,
  shortcuts: {},
  git: DEFAULT_GIT_PREFERENCES,
};

export const DEFAULT_WORKSPACE: Workspace = {
  revision: 0,
  layout: {
    root: { type: "group", id: "group-1", tabs: [], active: null },
    focused_group: "group-1",
    maximized_group: null,
  },
  selected_project: null,
  collapsed_projects: [],
  recent_sessions: [],
};

export interface DaemonStatus {
  version: string;
  pid: number;
  port: number;
  url: string;
  started_at: number;
  data_dir: string;
  log_dir: string;
  os: string;
  arch: string;
  git: {
    available: boolean;
    version: string | null;
    worktrees: boolean;
    minimum_for_worktrees: string;
    processes: number;
  };
  sessions: { active: number; total: number };
}

export interface DirectoryEntry {
  name: string;
  path: string;
  repository: boolean;
}

export interface DirectoryListing {
  path: string;
  parent: string | null;
  home: string;
  roots: string[];
  entries: DirectoryEntry[];
  truncated: boolean;
}

export type ServerEvent =
  | { type: "hello"; version: string }
  | { type: "session_updated"; session: Session }
  | { type: "session_deleted"; id: string }
  | { type: "session_activity"; id: string; unread: boolean }
  | { type: "projects_changed" }
  | { type: "profiles_changed" }
  | { type: "workspace_changed"; revision: number }
  | { type: "preferences_changed"; preferences: Preferences }
  | { type: "layouts_changed" }
  | { type: "repository_updated"; repository_id: string }
  | { type: "worktree_created"; worktree_id: string; project_id: string; repository_id: string }
  | { type: "worktree_updated"; worktree_id: string; project_id: string; repository_id: string }
  | { type: "worktree_removed"; worktree_id: string; project_id: string; repository_id: string }
  | { type: "git_status_changed"; worktree_id: string; project_id: string }
  | ({ type: "git_operation_started" } & OperationEvent)
  | ({ type: "git_operation_finished" } & OperationEvent)
  | ({ type: "git_operation_failed"; code: string } & OperationEvent)
  | { type: "shutdown" }
  | { type: "resync" }
  | { type: "pong" };

export type ExportFormat = "text" | "ansi";
export type ExportScope = "visible" | "all";

export interface TerminalExport {
  content: string;
  lines: number;
  truncated: boolean;
}

export interface OperationEvent {
  operation_id: string;
  kind: OperationKind;
  project_id: string;
  repository_id: string;
  worktree_id: string | null;
}

export type WorktreeOrigin = "imported" | "managed";
export type WorktreeState = "available" | "missing" | "unlisted" | "unknown";

export interface Worktree {
  id: string;
  repository_id: string;
  project_id: string;
  name: string;
  path: string;
  admin_dir: string;
  origin: WorktreeOrigin;
  created_at: number;
  updated_at: number;
  state: WorktreeState;
  main: boolean;
  home: boolean;
  branch: string | null;
  head: string | null;
  detached: boolean;
  locked: string | null;
  prunable: string | null;
  moved_to: string | null;
  sessions: number;
  active_sessions: number;
}

export interface DiscoveredWorktree {
  path: string;
  main: boolean;
  exists: boolean;
  branch: string | null;
  head: string | null;
  detached: boolean;
  locked: string | null;
  prunable: string | null;
  project_id: string | null;
}

export interface RepositoryInfo {
  id: string;
  common_dir: string;
  shallow: boolean;
}

export interface WorktreeList {
  project_id: string;
  repository: RepositoryInfo | null;
  worktrees: Worktree[];
  discovered: DiscoveredWorktree[];
  unreadable: number;
  error_code: string | null;
  error: string | null;
}

export type CreateMode = "new_branch" | "existing_branch" | "detached";

export interface CreateWorktreeInput {
  operation_id?: string;
  mode: CreateMode;
  branch?: string;
  start?: string;
  path?: string;
}

export interface WorktreePlan {
  path: string;
  default_path: boolean;
  mode: CreateMode;
  branch: string | null;
  start: string | null;
  start_oid: string;
}

export type OperationKind = "create_worktree" | "remove_worktree" | "switch_branch";
export type OperationState = "running" | "succeeded" | "failed" | "interrupted" | "recovered";

export interface GitOperation {
  id: string;
  kind: OperationKind;
  project_id: string;
  repository_id: string;
  worktree_id: string | null;
  request: unknown;
  state: OperationState;
  error_code: string | null;
  error: string | null;
  created_at: number;
  finished_at: number | null;
}

export interface RemovalBlocker {
  code: string;
  message: string;
}

export interface RemovalCheck {
  worktree_id: string;
  path: string;
  origin: WorktreeOrigin;
  branch: string | null;
  head: string | null;
  allowed: boolean;
  forgettable: boolean;
  blockers: RemovalBlocker[];
}

export type EntryKind = "changed" | "renamed" | "copied" | "unmerged" | "untracked" | "ignored";
export type GitOperationInProgress = "merge" | "rebase" | "am" | "cherry-pick" | "revert" | "bisect";

export interface Change {
  path: string;
  original_path: string | null;
  kind: EntryKind;
  index: string;
  worktree: string;
  staged: boolean;
  unstaged: boolean;
  submodule: boolean;
  added: number | null;
  deleted: number | null;
  binary: boolean;
}

export interface WorktreeStatus {
  worktree_id: string;
  oid: string | null;
  branch: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  detached: boolean;
  entries: Change[];
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
  truncated: boolean;
  unreadable: number;
  operations: GitOperationInProgress[];
  checked_at: number;
}

export interface Patch {
  text: string;
  bytes: number;
  lines: number;
  truncated: boolean;
  binary: boolean;
}

export interface FileContent {
  text: string;
  bytes: number;
  truncated: boolean;
  binary: boolean;
  link: string | null;
}

export interface FileDiff {
  path: string;
  staged: boolean;
  untracked: boolean;
  patch: Patch | null;
  file: FileContent | null;
}

export interface Commit {
  oid: string;
  short: string;
  parents: string[];
  author_name: string;
  author_email: string;
  authored_at: number;
  committer_name: string;
  committed_at: number;
  subject: string;
  body: string;
}

export type RefKind = "branch" | "remote" | "tag";

export interface RefLabel {
  name: string;
  kind: RefKind;
}

export interface History {
  head: string | null;
  branch: string | null;
  start: string | null;
  commits: Commit[];
  more: boolean;
  shallow: boolean;
  refs: Record<string, RefLabel[]>;
}

export interface Branch {
  name: string;
  short: string;
  kind: RefKind;
  oid: string;
  upstream: string | null;
  date: number | null;
  subject: string;
  worktree: string | null;
  worktree_id: string | null;
}

export interface BranchList {
  repository_id: string;
  references: Branch[];
  truncated: boolean;
}

export interface FileChange {
  status: string;
  path: string;
  original_path: string | null;
  added: number | null;
  deleted: number | null;
  binary: boolean;
}

export interface CommitDetails {
  commit: Commit;
  base: string;
  files: FileChange[];
  truncated: boolean;
  patch: Patch | null;
}

export type CompareMode = "merge_base" | "direct";

export interface Comparison {
  mode: CompareMode;
  base: string;
  head: string;
  base_oid: string;
  head_oid: string;
  merge_base: string | null;
  ahead: number;
  behind: number;
  head_only: Commit[];
  head_only_more: boolean;
  base_only: Commit[];
  base_only_more: boolean;
  files: FileChange[];
  truncated: boolean;
  patch: Patch | null;
}
