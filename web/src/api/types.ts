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
  /** The adapter that reports what this agent does, if any. */
  adapter: string | null;
  /** False for an imported profile nobody has reviewed yet: it cannot start sessions. */
  verified: boolean;
}

export interface ProfileInput {
  id?: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string | null>;
  adapter?: string | null;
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

export type CtrlV = "paste" | "send";

export interface TerminalPreferences {
  font_size: number;
  font_family: string;
  line_height: number;
  letter_spacing: number;
  cursor_style: CursorStyle;
  cursor_blink: boolean;
  theme: ThemeName;
  scrollback_lines: number;
  ctrl_v: CtrlV;
}

export interface GitPreferences {
  worktree_root: string;
}

export interface SupervisionPreferences {
  silence_seconds: number;
  resource_sampling: boolean;
  desktop_notifications: boolean;
  retention_days: number;
}

export interface Preferences {
  terminal: TerminalPreferences;
  confirm_before_stop: boolean;
  shortcuts: Record<string, string>;
  git: GitPreferences;
  supervision: SupervisionPreferences;
}

export type PreferencesPatch = {
  terminal?: { [K in keyof TerminalPreferences]?: TerminalPreferences[K] | null } | null;
  confirm_before_stop?: boolean | null;
  shortcuts?: Record<string, string | null> | null;
  git?: { worktree_root?: string | null } | null;
  supervision?: { [K in keyof SupervisionPreferences]?: SupervisionPreferences[K] | null } | null;
};

export const SILENCE_CHOICES = [30, 60, 300, 600, 1800] as const;
export const RETENTION_CHOICES = [7, 14, 30, 90] as const;

export const DEFAULT_SUPERVISION_PREFERENCES: SupervisionPreferences = {
  silence_seconds: 300,
  resource_sampling: true,
  desktop_notifications: false,
  retention_days: 30,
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
  ctrl_v: "paste",
};

export const DEFAULT_GIT_PREFERENCES: GitPreferences = { worktree_root: "" };

export const DEFAULT_PREFERENCES: Preferences = {
  terminal: DEFAULT_TERMINAL_PREFERENCES,
  confirm_before_stop: true,
  shortcuts: {},
  git: DEFAULT_GIT_PREFERENCES,
  supervision: DEFAULT_SUPERVISION_PREFERENCES,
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
  | { type: "integrations_changed" }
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
  | { type: "supervision_event"; event: SupervisionEvent }
  | { type: "notification_created"; notification: AppNotification }
  | { type: "notifications_changed"; unread: number }
  | { type: "notification_rules_changed" }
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

export type Severity = "info" | "warning" | "error";
export type EventCategory = "process" | "terminal" | "resources" | "git" | "agent" | "supervision";
export type EventKind =
  | "session_started"
  | "session_stopping"
  | "session_exited"
  | "session_failed"
  | "session_interrupted"
  | "session_restarted"
  | "terminal_unread"
  | "terminal_idle"
  | "terminal_resumed"
  | "cpu_threshold_exceeded"
  | "cpu_threshold_recovered"
  | "memory_threshold_exceeded"
  | "memory_threshold_recovered"
  | "git_status_changed"
  | "git_head_changed"
  | "git_branch_changed"
  | "worktree_created"
  | "worktree_removed"
  | "worktree_missing"
  | "git_operation_failed"
  | "agent_connected"
  | "agent_disconnected"
  | "agent_turn_started"
  | "agent_turn_completed"
  | "agent_turn_failed"
  | "agent_turn_interrupted"
  | "agent_input_requested"
  | "agent_input_received"
  | "agent_approval_requested"
  | "agent_approval_resolved"
  | "agent_state_changed"
  | "events_dropped";

export const EVENT_CATEGORIES: EventCategory[] = [
  "process",
  "terminal",
  "resources",
  "git",
  "agent",
  "supervision",
];
export const SEVERITIES: Severity[] = ["info", "warning", "error"];

export interface SupervisionEvent {
  id: string;
  sequence: number;
  occurred_at: number;
  kind: EventKind;
  category: EventCategory;
  source: string;
  severity: Severity;
  project_id: string | null;
  repository_id: string | null;
  worktree_id: string | null;
  session_id: string | null;
  execution_id: string | null;
  subject: string | null;
  summary: string;
  payload: { type: string } & Record<string, unknown>;
}

export type ExecutionState = "running" | "exited" | "failed" | "interrupted";
export type StopReason =
  "user_stop" | "restart" | "daemon_shutdown" | "process_exit" | "launch_failed" | "daemon_lost";

export interface Execution {
  id: string;
  session_id: string;
  number: number;
  session_name: string;
  project_id: string | null;
  repository_id: string | null;
  worktree_id: string | null;
  worktree_path: string | null;
  branch: string | null;
  profile_id: string | null;
  profile_name: string;
  program: string;
  process_id: number | null;
  state: ExecutionState;
  stop_reason: StopReason | null;
  exit_code: number | null;
  exit_signal: string | null;
  error: string | null;
  started_at: number;
  ended_at: number | null;
}

export type TerminalActivity = "active" | "quiet" | "idle" | "ended";
export type Reading = "measured" | "warming" | "partial" | "unavailable" | "disabled";

export interface ResourceView {
  reading: Reading;
  cpu_percent: number | null;
  memory_bytes: number | null;
  processes: number | null;
  sampled_at: number | null;
  reason: string | null;
}

export interface SupervisionRow {
  session_id: string;
  name: string;
  project_id: string;
  repository_id: string | null;
  worktree_id: string | null;
  worktree_missing: boolean;
  status: SessionStatus;
  execution: Execution | null;
  activity: TerminalActivity;
  last_output_at: number | null;
  since_output_ms: number | null;
  last_input_at: number | null;
  since_input_ms: number | null;
  running_for_ms: number | null;
  unread: boolean;
  resources: ResourceView;
  agent_state: AgentState;
  agent: AgentReport | null;
}

export type AgentState =
  | "unknown"
  | "turn_running"
  | "waiting_for_input"
  | "waiting_for_approval"
  | "turn_completed"
  | "turn_failed"
  | "interrupted";

/** What an agent says it is doing, as its adapter reported it; Agent Bridge does not check it. */
export interface AgentReport {
  state: AgentState;
  source: "adapter";
  adapter: string;
  execution_id: string;
  last_event: string;
  received_at: number;
  reported_at: number | null;
  valid_until: number;
  freshness: "fresh" | "stale";
}

export interface JournalStats {
  capacity: number;
  pending: number;
  offered: number;
  persisted: number;
  dropped: number;
  lost: number;
  notifications: number;
  deduplicated: number;
  trimmed: number;
}

export interface SupervisionOverview {
  sessions: SupervisionRow[];
  counts: {
    sessions: number;
    running: number;
    active: number;
    quiet: number;
    idle: number;
    stopped: number;
    failed: number;
    unread: number;
  };
  unread_notifications: number;
  silence_seconds: number;
  sampling: { enabled: boolean; interval_ms: number; method: string };
  journal: JournalStats;
  checked_at: number;
}

export interface MetricSample {
  at: number;
  cpu_percent: number | null;
  memory_bytes: number | null;
  processes: number;
  reading: Reading;
}

export interface SessionMetrics {
  session_id: string;
  execution_id: string | null;
  range: "5m" | "1h";
  enabled: boolean;
  latest: MetricSample | null;
  reason: string | null;
  points: MetricSample[];
  interval_ms: number;
}

export interface EventPage {
  events: SupervisionEvent[];
  before: number | null;
  after: number | null;
  more: boolean;
  latest: number | null;
}

export interface EventFilters {
  categories: EventCategory[];
  severities: Severity[];
  sessionId: string | null;
  projectId: string | null;
  text: string;
}

export interface AppNotification {
  id: string;
  event_id: string | null;
  event_sequence: number | null;
  rule_id: string | null;
  kind: EventKind;
  severity: Severity;
  title: string;
  body: string;
  project_id: string | null;
  worktree_id: string | null;
  session_id: string | null;
  execution_id: string | null;
  desktop: boolean;
  created_at: number;
  read_at: number | null;
}

export interface NotificationPage {
  notifications: AppNotification[];
  unread: number;
  before: number | null;
  more: boolean;
}

export type RuleTrigger =
  | { type: "process_failed" }
  | { type: "process_stopped" }
  | { type: "unread_output" }
  | { type: "silence" }
  | { type: "activity_resumed" }
  | { type: "cpu_above"; percent: number; seconds: number }
  | { type: "memory_above"; mib: number; seconds: number }
  | { type: "git_changed" }
  | { type: "git_operation_failed" }
  | { type: "worktree_missing" }
  | { type: "agent_turn_completed" }
  | { type: "agent_turn_failed" }
  | { type: "agent_input_requested" }
  | { type: "agent_approval_requested" };

export type ScopeKind = "all" | "project" | "worktree" | "profile" | "session";

export interface NotificationRule {
  id: string;
  name: string;
  trigger: RuleTrigger;
  scope: { kind: ScopeKind; id?: string | null };
  center: boolean;
  desktop: boolean;
  enabled: boolean;
  cooldown_seconds: number;
  builtin: boolean;
  created_at: number;
  updated_at: number;
}

export type RuleInput = Pick<
  NotificationRule,
  "name" | "trigger" | "scope" | "center" | "desktop" | "enabled" | "cooldown_seconds"
>;

export type IntegrationStatus =
  "available" | "enabled" | "disabled" | "incompatible" | "experimental" | "error";

export interface IntegrationView {
  id: string;
  name: string;
  version: string;
  description: string;
  type: "builtin_adapter" | "external" | "profile_package";
  adapter: boolean;
  agent: string | null;
  stability: "stable" | "experimental" | null;
  status: IntegrationStatus;
  enabled: boolean;
  protocol_version: string;
  tested_versions: string | null;
  tested_platforms: string | null;
  capabilities: string[];
  observed_capabilities: string[];
  requested_permissions: string[];
  granted_permissions: string[];
  registered_at: number | null;
  updated_at: number | null;
  last_error: string | null;
}

export interface IntegrationDetail extends IntegrationView {
  capability_matrix: { event: string; supported: boolean; source: string; observed: boolean }[];
  mechanism: string | null;
  changes: string[];
  data_received: string | null;
  data_sent: string | null;
  conflicts: string[];
  disable_steps: string | null;
  limitations: string | null;
  profiles: { id: string; name: string; uses_adapter: boolean; runs_agent: boolean }[];
}

export interface DisabledIntegration extends IntegrationView {
  ended_runs: number;
  removed_files: string[];
  kept_files: string[];
}

export type TokenResources =
  | { kind: "all" }
  | { kind: "projects"; ids: string[] }
  | { kind: "worktree"; id: string }
  | { kind: "session"; id: string };

export interface IntegrationToken {
  id: string;
  name: string;
  scopes: string[];
  resources: TokenResources;
  created_at: number;
  expires_at: number | null;
  last_used_at: number | null;
  revoked_at: number | null;
  state: "active" | "expired" | "revoked";
}

export interface ScopeInfo {
  scope: string;
  description: string;
  grantable: boolean;
}

export interface TokenInput {
  name: string;
  scopes: string[];
  resources: TokenResources;
  expires_in_days: number | null;
}

export interface PortableProfile {
  format_version: number;
  name: string;
  program: string;
  args: string[];
  environment: Record<string, string | null>;
  adapter: string | null;
}

export type ExportMode = "portable" | "custom";

/** What a custom export shares beyond the program, the variable names and the adapter. */
export interface ExportSelection {
  /** Arguments to include, by position from 0. */
  args: number[];
  /** Variables whose value is included. */
  values: string[];
  /** Variables left out, name included. */
  omit: string[];
  program_path: boolean;
  without_adapter: boolean;
}

export interface ExportedProfile {
  mode: ExportMode;
  profile: PortableProfile;
  /** The file, exactly as it is saved. */
  text: string;
  warnings: string[];
}

export interface ImportPreview {
  name: string;
  program: string;
  args: string[];
  environment: string[];
  values_to_set: string[];
  adapter: string | null;
  resolved_program: string | null;
  warnings: string[];
}
