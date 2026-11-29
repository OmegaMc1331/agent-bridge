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
  created_at: number;
  updated_at: number;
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
  env: Record<string, string>;
  created_at: number;
  updated_at: number;
  availability: Availability;
}

export interface ProfileInput {
  id?: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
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
  env: Record<string, string>;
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
  status: SessionStatus;
  error: string | null;
  started_at: number | null;
  ended_at: number | null;
  exit_code: number | null;
  exit_signal: string | null;
  process_id: number | null;
  created_at: number;
  updated_at: number;
  live: LiveInfo | null;
}

export type Layout = "single" | "split" | "quad";

export type CursorStyle = "block" | "bar" | "underline";

export interface Preferences {
  terminal_font_size: number;
  terminal_line_height: number;
  terminal_cursor_style: CursorStyle;
  terminal_cursor_blink: boolean;
  terminal_scrollback: number;
  confirm_before_stop: boolean;
}

export interface PaneSizes {
  split: number;
  quad_columns: number;
  quad_rows: number;
}

export interface WorkspaceState {
  selected_project: string | null;
  selected_session: string | null;
  layout: Layout;
  panes: (string | null)[];
  pane_sizes: PaneSizes;
  maximized_pane: number | null;
  collapsed_projects: string[];
  preferences: Preferences;
}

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
  git: { available: boolean; version: string | null };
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
  | { type: "projects_changed" }
  | { type: "profiles_changed" }
  | { type: "shutdown" }
  | { type: "resync" }
  | { type: "pong" };

export const DEFAULT_PREFERENCES: Preferences = {
  terminal_font_size: 13,
  terminal_line_height: 12,
  terminal_cursor_style: "block",
  terminal_cursor_blink: true,
  terminal_scrollback: 5000,
  confirm_before_stop: true,
};

export const DEFAULT_WORKSPACE: WorkspaceState = {
  selected_project: null,
  selected_session: null,
  layout: "single",
  panes: [null],
  pane_sizes: { split: 0.5, quad_columns: 0.5, quad_rows: 0.5 },
  maximized_pane: null,
  collapsed_projects: [],
  preferences: DEFAULT_PREFERENCES,
};
