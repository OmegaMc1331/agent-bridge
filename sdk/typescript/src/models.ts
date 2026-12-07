// What the integration API returns. A later minor version may add fields
// and new names (kinds, states, statuses): they are typed as strings so a
// newer Agent Bridge does not break an older client.

export type Uuid = string;
/** Milliseconds since 1970-01-01 UTC. */
export type Millis = number;

export interface Caller {
  kind: "owner" | "integration_token" | "adapter" | (string & {});
  token_id: string | null;
  name: string | null;
  scopes: string[];
  resources: { kind: string; [key: string]: unknown };
  expires_at: Millis | null;
  adapter: string | null;
  session_id: Uuid | null;
  execution_id: Uuid | null;
}

export interface Info {
  product: string;
  product_version: string;
  api_version: string;
  /** The versions of the API this Agent Bridge speaks; absent before 0.5.1. */
  api_versions?: string[];
  adapter_protocol_version: string;
  caller: Caller;
}

export interface Limits {
  events_page_default: number;
  events_page_max: number;
  notifications_page_max: number;
  agent_event_bytes_max: number;
  read_requests_per_second: number;
  read_burst: number;
  agent_events_per_second: number;
  agent_event_burst: number;
  concurrent_requests_per_caller: number;
  subscriptions_per_token: number;
  request_timeout_seconds: number;
  heartbeat_seconds: number;
}

export interface Capabilities {
  product_version: string;
  api_version: string;
  adapter_protocol_version: string;
  scopes: { scope: string; description: string; grantable: boolean; granted: boolean }[];
  endpoints: { method: string; path: string; scope: string | null; allowed: boolean }[];
  event_kinds: string[];
  categories: string[];
  severities: string[];
  agent_event_types: string[];
  agent_states: string[];
  agent_event_details: Record<string, string[]>;
  limits: Limits;
  integrations: {
    id: string;
    version: string;
    status: string;
    adapter: boolean;
    protocol_version: string;
  }[];
}

export interface Project {
  id: Uuid;
  name: string;
  path: string;
  repository_id: Uuid | null;
  favorite: boolean;
  created_at: Millis;
  updated_at: Millis;
}

export interface Repository {
  id: Uuid;
  common_dir: string;
  project_ids: Uuid[];
  created_at: Millis;
}

export interface Worktree {
  id: Uuid;
  project_id: Uuid;
  repository_id: Uuid;
  name: string;
  path: string;
  origin: string;
  missing: boolean;
  created_at: Millis;
  updated_at: Millis;
}

export interface WorktreeStatus {
  worktree_id: Uuid;
  branch: string | null;
  oid: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  detached: boolean;
  changed_files: number;
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
  truncated: boolean;
  operation_in_progress: boolean;
  checked_at: Millis;
}

/** What an agent says it is doing, as its adapter reported it. */
export interface AgentReport {
  state: string;
  source: string;
  adapter: string;
  execution_id: Uuid;
  last_event: string;
  received_at: Millis;
  reported_at: Millis | null;
  valid_until: Millis;
  freshness: "fresh" | "stale" | (string & {});
}

export interface Session {
  id: Uuid;
  name: string;
  project_id: Uuid;
  repository_id: Uuid | null;
  worktree_id: Uuid | null;
  profile_id: string | null;
  profile_name: string;
  program: string;
  status: string;
  terminal: {
    activity: string;
    unread: boolean;
    last_output_at: Millis | null;
    last_input_at: Millis | null;
  };
  agent_state: string;
  agent: AgentReport | null;
  execution_id: Uuid | null;
  started_at: Millis | null;
  ended_at: Millis | null;
  exit_code: number | null;
  created_at: Millis;
  updated_at: Millis;
}

export interface Execution {
  id: Uuid;
  session_id: Uuid;
  number: number;
  session_name: string;
  project_id: Uuid | null;
  repository_id: Uuid | null;
  worktree_id: Uuid | null;
  worktree_path: string | null;
  branch: string | null;
  profile_id: string | null;
  profile_name: string;
  program: string;
  process_id: number | null;
  state: string;
  stop_reason: string | null;
  exit_code: number | null;
  exit_signal: string | null;
  error: string | null;
  started_at: Millis;
  ended_at: Millis | null;
}

export interface Sample {
  at: Millis;
  cpu_percent: number | null;
  memory_bytes: number | null;
  processes: number;
  reading: string;
}

export interface Metrics {
  session_id: Uuid;
  execution_id: Uuid | null;
  range: string;
  enabled: boolean;
  latest: Sample | null;
  reason: string | null;
  points: Sample[];
  interval_ms: number;
}

export interface SupervisionEvent {
  id: Uuid;
  /**
   * Counts every event of the computer, so it is given only to tokens that
   * reach every resource. Page and resume with `id`.
   */
  sequence?: number;
  occurred_at: Millis;
  kind: string;
  category: string;
  source: string;
  severity: string;
  project_id: Uuid | null;
  repository_id: Uuid | null;
  worktree_id: Uuid | null;
  session_id: Uuid | null;
  execution_id: Uuid | null;
  subject: string | null;
  summary: string;
  payload: { type: string; [key: string]: unknown };
}

export interface EventPage {
  events: SupervisionEvent[];
  /** Pass as `{ before }` to read older events. */
  before_id: Uuid | null;
  /** Pass as `{ after }` to read newer events. */
  after_id: Uuid | null;
  more: boolean;
}

export interface Notification {
  id: Uuid;
  event_id: Uuid | null;
  /** Given only to tokens that reach every resource. */
  event_sequence?: number | null;
  rule_id: Uuid | null;
  kind: string;
  severity: string;
  title: string;
  body: string;
  project_id: Uuid | null;
  worktree_id: Uuid | null;
  session_id: Uuid | null;
  execution_id: Uuid | null;
  desktop: boolean;
  created_at: Millis;
  read_at: Millis | null;
}

export interface NotificationPage {
  items: Notification[];
  /** Pass as `before` to read older notifications. */
  before_id: Uuid | null;
  more: boolean;
}

/** The answer to an agent event: whether it changed the agent state. */
export interface Receipt {
  status: "accepted" | "unchanged" | "duplicate" | "stale" | (string & {});
  event_id: Uuid;
  state: string;
}
