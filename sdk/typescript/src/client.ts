import type {
  Capabilities,
  EventPage,
  Execution,
  Info,
  Metrics,
  NotificationPage,
  Project,
  Receipt,
  Repository,
  Session,
  SupervisionEvent,
  Worktree,
  WorktreeStatus,
} from "./models.js";
import { Subscription } from "./stream.js";

export const API_MAJOR = 1;
/** The version of the integration API this client asks for. */
export const API_VERSION = "1.1";
export const SDK_VERSION = "1.0.0-rc.1";
const PREFIX = "/api/integrations/v1";
const DEFAULT_TIMEOUT_MS = 10_000;

export type ErrorKind =
  | "invalid_url"
  | "invalid_input"
  | "unavailable"
  | "timeout"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "rejected"
  | "server"
  | "protocol"
  | "incompatible"
  | "aborted";

/** A failure of the client. The message never holds the token. */
export class AgentBridgeError extends Error {
  readonly kind: ErrorKind;
  readonly status: number | undefined;
  readonly code: string | undefined;
  /** For `rate_limited`: seconds to wait before trying again. */
  readonly retryAfter: number | undefined;

  constructor(
    kind: ErrorKind,
    message: string,
    details: { status?: number; code?: string; retryAfter?: number } = {},
  ) {
    super(message);
    this.name = "AgentBridgeError";
    this.kind = kind;
    this.status = details.status;
    this.code = details.code;
    this.retryAfter = details.retryAfter;
  }
}

export interface ClientOptions {
  /** Such as `http://127.0.0.1:7432`: only loopback `http` addresses. */
  baseUrl: string;
  /** An integration token, or the adapter credential of a run. */
  token: string;
  /** How long a request may take; 10 seconds by default. */
  timeoutMs?: number;
}

export interface EventFilter {
  projectId?: string;
  worktreeId?: string;
  sessionId?: string;
  executionId?: string;
  categories?: string[];
  severities?: string[];
  kinds?: string[];
}

/** Where a page of events starts: the newest, or before or after an event id. */
export type Cursor =
  | { latest: true }
  | { before: string }
  | { after: string };

export interface SessionFilter {
  projectId?: string;
  worktreeId?: string;
  status?: string;
}

export interface NotificationFilter {
  /** Only notifications older than the one with this id. */
  before?: string;
  limit?: number;
  unreadOnly?: boolean;
  sessionId?: string;
  severities?: string[];
}

export interface RequestOptions {
  signal?: AbortSignal;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

function loopback(base: string): string {
  let url: URL;
  try {
    url = new URL(base.trim());
  } catch {
    throw new AgentBridgeError("invalid_url", "the address is not a URL");
  }
  if (url.protocol !== "http:") {
    throw new AgentBridgeError("invalid_url", "use an http:// address on this computer");
  }
  if (!LOOPBACK.has(url.hostname)) {
    throw new AgentBridgeError(
      "invalid_url",
      "the integration API answers only on this computer (127.0.0.1, localhost or [::1])",
    );
  }
  if (url.port === "") {
    throw new AgentBridgeError("invalid_url", "give the address with its port");
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new AgentBridgeError("invalid_url", "give the address without a path, query or credentials");
  }
  return `http://${url.host}`;
}

export function filterQuery(filter: EventFilter): [string, string][] {
  const query: [string, string][] = [];
  const add = (name: string, value: string | undefined) => {
    if (value !== undefined) query.push([name, value]);
  };
  add("project_id", filter.projectId);
  add("worktree_id", filter.worktreeId);
  add("session_id", filter.sessionId);
  add("execution_id", filter.executionId);
  if (filter.categories?.length) query.push(["category", filter.categories.join(",")]);
  if (filter.severities?.length) query.push(["severity", filter.severities.join(",")]);
  if (filter.kinds?.length) query.push(["kind", filter.kinds.join(",")]);
  return query;
}

export function queryString(query: [string, string][]): string {
  if (query.length === 0) return "";
  return `?${new URLSearchParams(query).toString()}`;
}

async function failure(response: Response): Promise<AgentBridgeError> {
  let code = "unknown";
  let message = `HTTP ${response.status}`;
  try {
    const body = (await response.json()) as { error?: { code?: unknown; message?: unknown } };
    if (typeof body.error?.code === "string") code = body.error.code;
    if (typeof body.error?.message === "string") message = body.error.message;
  } catch {
    // Not JSON: keep the status.
  }
  const retry = Number.parseInt(response.headers.get("retry-after") ?? "", 10);
  const details = {
    status: response.status,
    code,
    ...(Number.isFinite(retry) ? { retryAfter: retry } : {}),
  };
  const kind: ErrorKind =
    response.status === 401
      ? "unauthorized"
      : response.status === 403
        ? "forbidden"
        : response.status === 404
          ? "not_found"
          : response.status === 429
            ? "rate_limited"
            : response.status >= 500
              ? "server"
              : "rejected";
  return new AgentBridgeError(kind, `${message} (${code})`, details);
}

export function transportError(error: unknown, timedOut: boolean): AgentBridgeError {
  if (error instanceof AgentBridgeError) return error;
  if (timedOut) return new AgentBridgeError("timeout", "Agent Bridge did not answer in time");
  const name = (error as { name?: string } | null)?.name;
  if (name === "AbortError") return new AgentBridgeError("aborted", "the request was cancelled");
  if (name === "TimeoutError") return new AgentBridgeError("timeout", "Agent Bridge did not answer in time");
  return new AgentBridgeError("unavailable", "Agent Bridge is not reachable at this address");
}

/**
 * A client for the integration API of Agent Bridge, version 1. It keeps
 * nothing between runs and never writes the token anywhere.
 */
export class AgentBridgeClient {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly #token: string;

  constructor(options: ClientOptions) {
    const token = options.token?.trim() ?? "";
    if (token === "" || /[\s\u0000-\u001f\u007f]/.test(token)) {
      throw new AgentBridgeError("invalid_input", "the token is empty or malformed");
    }
    this.baseUrl = loopback(options.baseUrl);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#token = token;
  }

  /** Reads `AGENT_BRIDGE_URL` and `AGENT_BRIDGE_TOKEN`. */
  static fromEnvironment(env: Record<string, string | undefined> = process.env): AgentBridgeClient {
    const baseUrl = env.AGENT_BRIDGE_URL;
    const token = env.AGENT_BRIDGE_TOKEN;
    if (!baseUrl) throw new AgentBridgeError("invalid_input", "AGENT_BRIDGE_URL is not set");
    if (!token) throw new AgentBridgeError("invalid_input", "AGENT_BRIDGE_TOKEN is not set");
    return new AgentBridgeClient({ baseUrl, token });
  }

  /** @internal */
  headers(accept: string): Record<string, string> {
    return {
      Authorization: `Bearer ${this.#token}`,
      Accept: accept,
      "Agent-Bridge-API-Version": API_VERSION,
    };
  }

  /** @internal */
  url(path: string, query: [string, string][] = []): string {
    return `${this.baseUrl}${PREFIX}${path}${queryString(query)}`;
  }

  toJSON(): { baseUrl: string; timeoutMs: number } {
    return { baseUrl: this.baseUrl, timeoutMs: this.timeoutMs };
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `AgentBridgeClient { baseUrl: '${this.baseUrl}', token: <hidden> }`;
  }

  /** @internal */
  async request<T>(
    method: "GET" | "POST",
    path: string,
    query: [string, string][],
    body: unknown,
    options: RequestOptions = {},
  ): Promise<T> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await fetch(this.url(path, query), {
        method,
        headers:
          body === undefined
            ? this.headers("application/json")
            : { ...this.headers("application/json"), "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal,
      });
    } catch (error) {
      throw transportError(error, timeout.aborted);
    }
    if (!response.ok) throw await failure(response);
    if (!(response.headers.get("content-type") ?? "").startsWith("application/json")) {
      throw new AgentBridgeError("protocol", "the answer is not JSON");
    }
    try {
      return (await response.json()) as T;
    } catch (error) {
      throw transportError(error, timeout.aborted);
    }
  }

  #get<T>(path: string, query: [string, string][] = [], options?: RequestOptions): Promise<T> {
    return this.request<T>("GET", path, query, undefined, options);
  }

  info(options?: RequestOptions): Promise<Info> {
    return this.#get("/info", [], options);
  }

  /** Fails with `incompatible` when Agent Bridge speaks another major version. */
  async checkCompatible(options?: RequestOptions): Promise<Info> {
    const info = await this.info(options);
    if (Number.parseInt(info.api_version.split(".")[0] ?? "", 10) !== API_MAJOR) {
      throw new AgentBridgeError(
        "incompatible",
        `Agent Bridge speaks integration API ${info.api_version}; this client speaks ${API_MAJOR}.x`,
      );
    }
    return info;
  }

  capabilities(options?: RequestOptions): Promise<Capabilities> {
    return this.#get("/capabilities", [], options);
  }

  async projects(options?: RequestOptions): Promise<Project[]> {
    return (await this.#get<{ items: Project[] }>("/projects", [], options)).items;
  }

  project(id: string, options?: RequestOptions): Promise<Project> {
    return this.#get(`/projects/${encodeURIComponent(id)}`, [], options);
  }

  async repositories(options?: RequestOptions): Promise<Repository[]> {
    return (await this.#get<{ items: Repository[] }>("/repositories", [], options)).items;
  }

  repository(id: string, options?: RequestOptions): Promise<Repository> {
    return this.#get(`/repositories/${encodeURIComponent(id)}`, [], options);
  }

  async worktrees(filter: { projectId?: string } = {}, options?: RequestOptions): Promise<Worktree[]> {
    const query: [string, string][] = filter.projectId ? [["project_id", filter.projectId]] : [];
    return (await this.#get<{ items: Worktree[] }>("/worktrees", query, options)).items;
  }

  worktree(id: string, options?: RequestOptions): Promise<Worktree> {
    return this.#get(`/worktrees/${encodeURIComponent(id)}`, [], options);
  }

  worktreeStatus(id: string, options?: RequestOptions): Promise<WorktreeStatus> {
    return this.#get(`/worktrees/${encodeURIComponent(id)}/status`, [], options);
  }

  async sessions(filter: SessionFilter = {}, options?: RequestOptions): Promise<Session[]> {
    const query: [string, string][] = [];
    if (filter.projectId) query.push(["project_id", filter.projectId]);
    if (filter.worktreeId) query.push(["worktree_id", filter.worktreeId]);
    if (filter.status) query.push(["status", filter.status]);
    return (await this.#get<{ items: Session[] }>("/sessions", query, options)).items;
  }

  session(id: string, options?: RequestOptions): Promise<Session> {
    return this.#get(`/sessions/${encodeURIComponent(id)}`, [], options);
  }

  async executions(id: string, limit?: number, options?: RequestOptions): Promise<Execution[]> {
    const query: [string, string][] = limit === undefined ? [] : [["limit", String(limit)]];
    const path = `/sessions/${encodeURIComponent(id)}/executions`;
    return (await this.#get<{ items: Execution[] }>(path, query, options)).items;
  }

  metrics(id: string, range: "5m" | "1h" = "5m", options?: RequestOptions): Promise<Metrics> {
    return this.#get(`/sessions/${encodeURIComponent(id)}/metrics`, [["range", range]], options);
  }

  /** One page of events; `limit` defaults to 100 and is at most 500. */
  events(
    filter: EventFilter = {},
    cursor: Cursor = { latest: true },
    limit?: number,
    options?: RequestOptions,
  ): Promise<EventPage> {
    const query = filterQuery(filter);
    if ("before" in cursor) query.push(["before_id", cursor.before]);
    if ("after" in cursor) query.push(["after_id", cursor.after]);
    if (limit !== undefined) query.push(["limit", String(limit)]);
    return this.#get("/events", query, options);
  }

  /** Every event newer than the event `after`, oldest first, page after page. */
  async *eventsAfter(
    filter: EventFilter,
    after: string,
    options?: RequestOptions,
  ): AsyncGenerator<SupervisionEvent, void, undefined> {
    let cursor = after;
    for (;;) {
      const page = await this.events(filter, { after: cursor }, 500, options);
      for (const event of page.events) {
        cursor = event.id;
        yield event;
      }
      if (!page.more || page.events.length === 0) return;
    }
  }

  notifications(filter: NotificationFilter = {}, options?: RequestOptions): Promise<NotificationPage> {
    const query: [string, string][] = [];
    if (filter.before !== undefined) query.push(["before_id", filter.before]);
    if (filter.limit !== undefined) query.push(["limit", String(filter.limit)]);
    if (filter.unreadOnly) query.push(["unread", "true"]);
    if (filter.sessionId) query.push(["session_id", filter.sessionId]);
    if (filter.severities?.length) query.push(["severity", filter.severities.join(",")]);
    return this.#get("/notifications", query, options);
  }

  /**
   * Follows events as they happen, after the event `after` (or from now). The
   * subscription never reconnects by itself: call `reconnect()` after an
   * error to resume after the last event received.
   */
  async subscribe(
    filter: EventFilter = {},
    options: { after?: string; signal?: AbortSignal } = {},
  ): Promise<Subscription> {
    const subscription = new Subscription(this, filter, options.after, options.signal);
    await subscription.reconnect();
    return subscription;
  }

  /** @internal */
  postAgentEvent(body: unknown, options?: RequestOptions): Promise<Receipt> {
    return this.request<Receipt>("POST", "/agent-events", [], body, options);
  }
}
