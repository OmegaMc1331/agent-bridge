import type {
  AgentProfile,
  AppNotification,
  Availability,
  BranchList,
  CommitDetails,
  CompareMode,
  Comparison,
  CreateWorktreeInput,
  DaemonStatus,
  DirectoryListing,
  DisabledIntegration,
  EventFilters,
  EventPage,
  Execution,
  ExportFormat,
  ExportScope,
  ExportSelection,
  ExportedProfile,
  FileDiff,
  GitOperation,
  History,
  ImportPreview,
  IntegrationDetail,
  IntegrationToken,
  IntegrationView,
  Layout,
  NotificationPage,
  NotificationRule,
  PortableProfile,
  Preferences,
  PreferencesPatch,
  Preset,
  ProfileInput,
  Project,
  RemovalCheck,
  RuleInput,
  SavedLayout,
  ScopeInfo,
  Session,
  SessionMetrics,
  SupervisionOverview,
  TerminalExport,
  TokenInput,
  Workspace,
  Worktree,
  WorktreeList,
  WorktreePlan,
  WorktreeStatus,
} from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

let token: string | null = null;
let unauthorized: () => void = () => {};

export function setAuthToken(value: string | null): void {
  token = value;
}

export function authToken(): string | null {
  return token;
}

export function onUnauthorized(handler: () => void): void {
  unauthorized = handler;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function errorDetails(data: unknown): { code?: string; message?: string } {
  if (data && typeof data === "object" && "error" in data) {
    const error = (data as { error: unknown }).error;
    if (error && typeof error === "object") {
      const { code, message } = error as { code?: unknown; message?: unknown };
      return {
        code: typeof code === "string" ? code : undefined,
        message: typeof message === "string" ? message : undefined,
      };
    }
  }
  return {};
}

async function call(
  method: string,
  path: string,
  body: unknown,
  accept: string,
): Promise<{ response: Response; text: string }> {
  const headers: Record<string, string> = { Accept: accept };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
    });
  } catch {
    throw new ApiError(0, "unreachable", "Agent Bridge is not reachable. Is it still running?");
  }
  const text = response.status === 204 ? "" : await response.text();
  if (!response.ok) {
    const details = errorDetails(text ? parse(text) : null);
    if (response.status === 401 && !path.startsWith("/auth/exchange")) unauthorized();
    throw new ApiError(
      response.status,
      details.code ?? `http_${response.status}`,
      details.message ?? `The request failed with status ${response.status}.`,
    );
  }
  return { response, text };
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const { text } = await call(method, path, body, "application/json");
  return (text ? parse(text) : null) as T;
}

async function exportSession(
  sessionId: string,
  format: ExportFormat,
  scope: ExportScope,
): Promise<TerminalExport> {
  const query = new URLSearchParams({ format, scope });
  const { response, text } = await call(
    "GET",
    `/sessions/${encodeURIComponent(sessionId)}/export?${query.toString()}`,
    undefined,
    "text/plain",
  );
  return {
    content: text,
    lines: Number(response.headers.get("X-Agent-Bridge-Lines") ?? "0"),
    truncated: response.headers.get("X-Agent-Bridge-Truncated") === "true",
  };
}

const id = encodeURIComponent;

export function query(values: Record<string, string | number | boolean | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

function eventParams(filters: EventFilters, extra: Record<string, string | number | undefined> = {}) {
  return query({
    category: filters.categories.length ? filters.categories.join(",") : undefined,
    severity: filters.severities.length ? filters.severities.join(",") : undefined,
    session_id: filters.sessionId ?? undefined,
    project_id: filters.projectId ?? undefined,
    q: filters.text.trim() || undefined,
    ...extra,
  });
}

async function exportEvents(filters: EventFilters, format: "json" | "csv"): Promise<Blob> {
  const { text } = await call(
    "GET",
    `/supervision/events/export${eventParams(filters, { format })}`,
    undefined,
    format === "csv" ? "text/csv" : "application/json",
  );
  return new Blob([text], { type: format === "csv" ? "text/csv;charset=utf-8" : "application/json" });
}

export const api = {
  status: () => request<DaemonStatus>("GET", "/status"),
  exchange: (code: string) => request<{ token: string }>("POST", "/auth/exchange", { code }),
  logout: () => request<null>("POST", "/auth/logout"),

  projects: {
    list: () => request<Project[]>("GET", "/projects"),
    get: (projectId: string) => request<Project>("GET", `/projects/${id(projectId)}`),
    import: (path: string, name?: string) => request<Project>("POST", "/projects", { path, name }),
    clone: (url: string, parent: string, name?: string) =>
      request<Project>("POST", "/projects/clone", { url, parent, name }),
    rename: (projectId: string, name: string) =>
      request<Project>("PATCH", `/projects/${id(projectId)}`, { name }),
    setFavorite: (projectId: string, favorite: boolean) =>
      request<Project>("PATCH", `/projects/${id(projectId)}`, { favorite }),
    reorder: (ids: string[]) => request<null>("PUT", "/projects/order", { ids }),
    remove: (projectId: string, stopSessions: boolean) =>
      request<null>("DELETE", `/projects/${id(projectId)}${stopSessions ? "?stop_sessions=true" : ""}`),
  },

  agents: {
    list: () => request<AgentProfile[]>("GET", "/agents"),
    presets: () => request<Preset[]>("GET", "/agents/presets"),
    create: (profile: ProfileInput) => request<AgentProfile>("POST", "/agents", profile),
    update: (profileId: string, profile: ProfileInput) =>
      request<AgentProfile>("PUT", `/agents/${id(profileId)}`, profile),
    remove: (profileId: string) => request<null>("DELETE", `/agents/${id(profileId)}`),
    validate: (command: string, env: Record<string, string | null>, profileId?: string) =>
      request<Availability>("POST", "/agents/validate", { command, env, profile_id: profileId ?? null }),
    environment: (profileId: string) =>
      request<{ env: Record<string, string> }>("GET", `/agents/${id(profileId)}/environment`),
    exportProfile: (profileId: string) => request<ExportedProfile>("GET", `/agents/${id(profileId)}/export`),
    exportCustom: (profileId: string, selection: ExportSelection) =>
      request<ExportedProfile>("POST", `/agents/${id(profileId)}/export`, { mode: "custom", selection }),
    previewImport: (profile: PortableProfile) =>
      request<ImportPreview>("POST", "/agents/import/preview", { profile }),
    importProfile: (profile: PortableProfile) => request<AgentProfile>("POST", "/agents/import", { profile }),
    verify: (profileId: string, updatedAt: number) =>
      request<AgentProfile>("POST", `/agents/${id(profileId)}/verify`, { updated_at: updatedAt }),
  },

  integrations: {
    list: () => request<IntegrationView[]>("GET", "/integrations"),
    get: (integrationId: string) => request<IntegrationDetail>("GET", `/integrations/${id(integrationId)}`),
    register: (manifest: unknown) => request<IntegrationView>("POST", "/integrations", manifest),
    remove: (integrationId: string) => request<null>("DELETE", `/integrations/${id(integrationId)}`),
    enable: (integrationId: string) =>
      request<IntegrationView>("POST", `/integrations/${id(integrationId)}/enable`, { confirm: true }),
    disable: (integrationId: string) =>
      request<DisabledIntegration>("POST", `/integrations/${id(integrationId)}/disable`),
  },

  tokens: {
    list: () => request<IntegrationToken[]>("GET", "/integration-tokens"),
    scopes: () => request<ScopeInfo[]>("GET", "/integration-scopes"),
    create: (input: TokenInput) =>
      request<{ token: IntegrationToken; secret: string }>("POST", "/integration-tokens", input),
    revoke: (tokenId: string) =>
      request<IntegrationToken>("POST", `/integration-tokens/${id(tokenId)}/revoke`),
    remove: (tokenId: string) => request<null>("DELETE", `/integration-tokens/${id(tokenId)}`),
  },

  sessions: {
    list: () => request<Session[]>("GET", "/sessions"),
    create: (input: {
      project_id: string;
      profile_id: string;
      worktree_id?: string;
      name?: string;
      cols?: number;
      rows?: number;
    }) => request<Session>("POST", "/sessions", input),
    rename: (sessionId: string, name: string) =>
      request<Session>("PATCH", `/sessions/${id(sessionId)}`, { name }),
    remove: (sessionId: string) => request<null>("DELETE", `/sessions/${id(sessionId)}`),
    reorder: (projectId: string, ids: string[]) =>
      request<Session[]>("PUT", `/projects/${id(projectId)}/sessions/order`, { ids }),
    stop: (sessionId: string) => request<Session>("POST", `/sessions/${id(sessionId)}/stop`),
    seen: (sessionId: string) => request<null>("POST", `/sessions/${id(sessionId)}/seen`),
    export: exportSession,
    restart: (sessionId: string, size?: { cols: number; rows: number }, worktreeId?: string) =>
      request<Session>(
        "POST",
        `/sessions/${id(sessionId)}/restart${query({
          cols: size?.cols,
          rows: size?.rows,
          worktree_id: worktreeId,
        })}`,
      ),
  },

  workspace: {
    get: () => request<Workspace>("GET", "/workspace"),
    put: (workspace: Workspace) => request<Workspace>("PUT", "/workspace", workspace),
  },

  supervision: {
    overview: () => request<SupervisionOverview>("GET", "/supervision"),
    metrics: (sessionId: string, range: "5m" | "1h") =>
      request<SessionMetrics>("GET", `/supervision/sessions/${id(sessionId)}/metrics${query({ range })}`),
    executions: (sessionId: string) =>
      request<Execution[]>("GET", `/supervision/sessions/${id(sessionId)}/executions?limit=50`),
    events: (filters: EventFilters, cursor: { before?: number; after?: number } = {}, limit = 100) =>
      request<EventPage>("GET", `/supervision/events${eventParams(filters, { ...cursor, limit })}`),
    exportEvents,
  },
  notifications: {
    list: (before?: number, limit = 50) =>
      request<NotificationPage>("GET", `/notifications${query({ before, limit })}`),
    read: (notificationId: string, read = true) =>
      request<AppNotification>("POST", `/notifications/${id(notificationId)}/read${query({ read })}`),
    readAll: () => request<{ count: number }>("POST", "/notifications/read"),
    remove: (notificationId: string) => request<null>("DELETE", `/notifications/${id(notificationId)}`),
  },
  rules: {
    list: () => request<NotificationRule[]>("GET", "/notification-rules"),
    create: (rule: RuleInput) => request<NotificationRule>("POST", "/notification-rules", rule),
    update: (ruleId: string, rule: RuleInput) =>
      request<NotificationRule>("PUT", `/notification-rules/${id(ruleId)}`, rule),
    remove: (ruleId: string) => request<null>("DELETE", `/notification-rules/${id(ruleId)}`),
    reset: () => request<NotificationRule[]>("POST", "/notification-rules/reset"),
  },
  preferences: {
    get: () => request<Preferences>("GET", "/preferences"),
    patch: (patch: PreferencesPatch) => request<Preferences>("PATCH", "/preferences", patch),
  },

  layouts: {
    list: () => request<SavedLayout[]>("GET", "/layouts"),
    create: (name: string, layout: Layout) => request<SavedLayout>("POST", "/layouts", { name, layout }),
    update: (layoutId: string, change: { name?: string; layout?: Layout }) =>
      request<SavedLayout>("PATCH", `/layouts/${id(layoutId)}`, change),
    remove: (layoutId: string) => request<null>("DELETE", `/layouts/${id(layoutId)}`),
  },

  git: {
    worktrees: (projectId: string) => request<WorktreeList>("GET", `/projects/${id(projectId)}/worktrees`),
    worktree: (worktreeId: string) => request<Worktree>("GET", `/worktrees/${id(worktreeId)}`),
    plan: (projectId: string, input: CreateWorktreeInput) =>
      request<WorktreePlan>("POST", `/projects/${id(projectId)}/worktrees/plan`, input),
    create: (projectId: string, input: CreateWorktreeInput) =>
      request<GitOperation>("POST", `/projects/${id(projectId)}/worktrees`, input),
    import: (projectId: string, path: string) =>
      request<Worktree>("POST", `/projects/${id(projectId)}/worktrees/import`, { path }),
    removal: (worktreeId: string) => request<RemovalCheck>("GET", `/worktrees/${id(worktreeId)}/removal`),
    remove: (worktreeId: string, input: { operation_id?: string; path: string; head: string | null }) =>
      request<GitOperation>("POST", `/worktrees/${id(worktreeId)}/remove`, input),
    forget: (worktreeId: string) => request<null>("POST", `/worktrees/${id(worktreeId)}/forget`),
    switchBranch: (worktreeId: string, branch: string, operationId?: string) =>
      request<GitOperation>("POST", `/worktrees/${id(worktreeId)}/switch-branch`, {
        branch,
        operation_id: operationId,
      }),
    relocate: (worktreeId: string, path: string) =>
      request<Worktree>("POST", `/worktrees/${id(worktreeId)}/relocate`, { path }),
    status: (worktreeId: string, refresh = false, background = false) =>
      request<WorktreeStatus>(
        "GET",
        `/worktrees/${id(worktreeId)}/status${query({ refresh: refresh || undefined, background: background || undefined })}`,
      ),
    diff: (
      worktreeId: string,
      change: { path: string; original?: string | null; staged?: boolean; untracked?: boolean },
    ) =>
      request<FileDiff>(
        "GET",
        `/worktrees/${id(worktreeId)}/diff${query({
          path: change.path,
          original: change.original ?? undefined,
          staged: change.staged || undefined,
          untracked: change.untracked || undefined,
        })}`,
      ),
    history: (worktreeId: string, page: { start?: string; skip?: number; limit?: number } = {}) =>
      request<History>(
        "GET",
        `/worktrees/${id(worktreeId)}/history${query({ start: page.start, skip: page.skip, limit: page.limit })}`,
      ),
    branches: (repositoryId: string, background = false) =>
      request<BranchList>(
        "GET",
        `/repositories/${id(repositoryId)}/branches${query({ background: background || undefined })}`,
      ),
    createBranch: (repositoryId: string, name: string, start: string) =>
      request<unknown>("POST", `/repositories/${id(repositoryId)}/branches`, { name, start }),
    commit: (repositoryId: string, revision: string, options: { path?: string; patch?: boolean } = {}) =>
      request<CommitDetails>(
        "GET",
        `/repositories/${id(repositoryId)}/commits/${id(revision)}${query({
          path: options.path,
          patch: options.patch || undefined,
        })}`,
      ),
    compare: (
      repositoryId: string,
      input: { base: string; head: string; mode: CompareMode; path?: string; patch?: boolean },
    ) =>
      request<Comparison>(
        "GET",
        `/repositories/${id(repositoryId)}/compare${query({
          base: input.base,
          head: input.head,
          mode: input.mode,
          path: input.path,
          patch: input.patch || undefined,
        })}`,
      ),
    operation: (operationId: string) => request<GitOperation>("GET", `/git/operations/${id(operationId)}`),
  },

  directories: (path?: string) =>
    request<DirectoryListing>("GET", `/fs/directories${path ? `?path=${encodeURIComponent(path)}` : ""}`),
};
