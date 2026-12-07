import axe from "axe-core";

import type {
  AppNotification,
  Execution,
  NotificationRule,
  SupervisionEvent,
  SupervisionOverview,
  SupervisionRow,
} from "../api/types";

export function execution(overrides: Partial<Execution> = {}): Execution {
  return {
    id: "x-1",
    session_id: "s-1",
    number: 1,
    session_name: "Builder",
    project_id: "p-1",
    repository_id: null,
    worktree_id: null,
    worktree_path: null,
    branch: null,
    profile_id: "codex",
    profile_name: "Codex",
    program: "codex",
    process_id: 4242,
    state: "running",
    stop_reason: null,
    exit_code: null,
    exit_signal: null,
    error: null,
    started_at: 1_000,
    ended_at: null,
    ...overrides,
  };
}

export function row(overrides: Partial<SupervisionRow> = {}): SupervisionRow {
  const sessionId = overrides.session_id ?? "s-1";
  return {
    session_id: sessionId,
    name: "Builder",
    project_id: "p-1",
    repository_id: null,
    worktree_id: null,
    worktree_missing: false,
    status: "running",
    execution: execution({ session_id: sessionId }),
    activity: "active",
    last_output_at: 9_000,
    since_output_ms: 1_000,
    last_input_at: null,
    since_input_ms: null,
    running_for_ms: 60_000,
    unread: false,
    resources: {
      reading: "measured",
      cpu_percent: 12.5,
      memory_bytes: 64 * 1024 * 1024,
      processes: 3,
      sampled_at: 9_500,
      reason: null,
    },
    agent_state: "unknown",
    agent: null,
    ...overrides,
  };
}

export function overview(
  rows: SupervisionRow[],
  overrides: Partial<SupervisionOverview> = {},
): SupervisionOverview {
  return {
    sessions: rows,
    counts: {
      sessions: rows.length,
      running: rows.filter((item) => item.status === "running").length,
      active: rows.filter((item) => item.activity === "active").length,
      quiet: rows.filter((item) => item.activity === "quiet").length,
      idle: rows.filter((item) => item.activity === "idle").length,
      stopped: rows.filter((item) => item.status === "exited").length,
      failed: rows.filter((item) => item.status === "failed").length,
      unread: rows.filter((item) => item.unread).length,
    },
    unread_notifications: 0,
    silence_seconds: 300,
    sampling: { enabled: true, interval_ms: 2000, method: "job_object" },
    journal: {
      capacity: 4096,
      pending: 0,
      offered: 0,
      persisted: 0,
      dropped: 0,
      lost: 0,
      notifications: 0,
      deduplicated: 0,
      trimmed: 0,
    },
    checked_at: 10_000,
    ...overrides,
  };
}

export function supervisionEvent(
  sequence: number,
  overrides: Partial<SupervisionEvent> = {},
): SupervisionEvent {
  return {
    id: `e-${sequence}`,
    sequence,
    occurred_at: 1_000 + sequence,
    kind: "session_started",
    category: "process",
    source: "process",
    severity: "info",
    project_id: "p-1",
    repository_id: null,
    worktree_id: null,
    session_id: "s-1",
    execution_id: "x-1",
    subject: "Builder",
    summary: "Started codex (run 1)",
    payload: { type: "started", program: "codex", number: 1 },
    ...overrides,
  };
}

export function notification(id: string, overrides: Partial<AppNotification> = {}): AppNotification {
  return {
    id,
    event_id: `e-${id}`,
    event_sequence: 1,
    rule_id: "r-failed",
    kind: "session_exited",
    severity: "error",
    title: "Builder exited",
    body: "Exited with code 3",
    project_id: "p-1",
    worktree_id: null,
    session_id: "s-1",
    execution_id: "x-1",
    desktop: true,
    created_at: Date.now(),
    read_at: null,
    ...overrides,
  };
}

export function rule(id: string, overrides: Partial<NotificationRule> = {}): NotificationRule {
  return {
    id,
    name: "Unexpected exit",
    trigger: { type: "process_failed" },
    scope: { kind: "all", id: null },
    center: true,
    desktop: true,
    enabled: true,
    cooldown_seconds: 0,
    builtin: true,
    created_at: 1,
    updated_at: 1,
    ...overrides,
  };
}

// jsdom computes no layout or colors, so contrast is checked in the browser
// end-to-end tests; "region" is a whole-page rule.
export async function accessibilityViolations(container: Element): Promise<string[]> {
  const results = await axe.run(container, {
    rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
  });
  return results.violations.map(
    (violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
  );
}
