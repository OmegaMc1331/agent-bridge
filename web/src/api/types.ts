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

export interface Preferences {
  terminal: TerminalPreferences;
  confirm_before_stop: boolean;
  shortcuts: Record<string, string>;
}

export type PreferencesPatch = {
  terminal?: { [K in keyof TerminalPreferences]?: TerminalPreferences[K] | null } | null;
  confirm_before_stop?: boolean | null;
  shortcuts?: Record<string, string | null> | null;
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

export const DEFAULT_PREFERENCES: Preferences = {
  terminal: DEFAULT_TERMINAL_PREFERENCES,
  confirm_before_stop: true,
  shortcuts: {},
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
  | { type: "session_activity"; id: string; unread: boolean }
  | { type: "projects_changed" }
  | { type: "profiles_changed" }
  | { type: "workspace_changed"; revision: number }
  | { type: "preferences_changed"; preferences: Preferences }
  | { type: "layouts_changed" }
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
