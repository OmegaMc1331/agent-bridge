import type {
  EventCategory,
  EventKind,
  Execution,
  Reading,
  RuleTrigger,
  ScopeKind,
  Severity,
  TerminalActivity,
} from "../../api/types";

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60 ? `${seconds % 60} s` : ""}`.trim();
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${minutes % 60 ? `${minutes % 60} min` : ""}`.trim();
  return `${Math.floor(hours / 24)} d`;
}

export function ago(at: number | null | undefined, now = Date.now()): string {
  if (at === null || at === undefined) return "never";
  const ms = now - at;
  if (ms < 5000) return "just now";
  return `${duration(ms)} ago`;
}

export function clock(at: number): string {
  const date = new Date(at);
  const today = new Date();
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  if (date.toDateString() === today.toDateString()) return time;
  return `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}

export function bytes(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const mib = value / (1024 * 1024);
  if (mib < 1) return `${Math.round(value / 1024)} KiB`;
  if (mib < 1024) return `${mib < 10 ? mib.toFixed(1) : Math.round(mib)} MiB`;
  return `${(mib / 1024).toFixed(2)} GiB`;
}

export function cpu(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return `${value < 10 ? value.toFixed(1) : Math.round(value)}%`;
}

export const ACTIVITY_LABELS: Record<TerminalActivity, string> = {
  active: "Output now",
  quiet: "Quiet",
  idle: "No output",
  ended: "Not running",
};

export const READING_LABELS: Record<Reading, string> = {
  measured: "Measured",
  warming: "Measuring…",
  partial: "Partly readable",
  unavailable: "Unavailable",
  disabled: "Off",
};

export const CATEGORY_LABELS: Record<EventCategory, string> = {
  process: "Process",
  terminal: "Terminal",
  resources: "Resources",
  git: "Git",
  supervision: "Supervision",
};

export const SEVERITY_LABELS: Record<Severity, string> = {
  info: "Info",
  warning: "Warning",
  error: "Error",
};

export const KIND_LABELS: Record<EventKind, string> = {
  session_started: "Started",
  session_stopping: "Stopping",
  session_exited: "Exited",
  session_failed: "Failed to start",
  session_interrupted: "Interrupted",
  session_restarted: "Restarted",
  terminal_unread: "Unread output",
  terminal_idle: "No output",
  terminal_resumed: "Output resumed",
  cpu_threshold_exceeded: "CPU high",
  cpu_threshold_recovered: "CPU back to normal",
  memory_threshold_exceeded: "Memory high",
  memory_threshold_recovered: "Memory back to normal",
  git_status_changed: "Changes",
  git_head_changed: "HEAD moved",
  git_branch_changed: "Branch changed",
  worktree_created: "Working tree added",
  worktree_removed: "Working tree removed",
  worktree_missing: "Working tree missing",
  git_operation_failed: "Git operation failed",
  events_dropped: "Events dropped",
};

export function runResult(execution: Execution): string {
  switch (execution.state) {
    case "running":
      return "Running";
    case "failed":
      return execution.error ? `Could not start: ${execution.error}` : "Could not start";
    case "interrupted":
      return "Ended while Agent Bridge was stopped; no exit code";
    case "exited": {
      const ending = execution.exit_signal
        ? `signal ${execution.exit_signal}`
        : execution.exit_code !== null
          ? `code ${execution.exit_code}`
          : "no code";
      switch (execution.stop_reason) {
        case "user_stop":
          return `Stopped by you (${ending})`;
        case "restart":
          return `Restarted (${ending})`;
        case "daemon_shutdown":
          return `Stopped with Agent Bridge (${ending})`;
        default:
          return `Exited with ${ending}`;
      }
    }
  }
}

export function unexpected(execution: Execution): boolean {
  if (execution.state === "failed") return true;
  if (execution.state !== "exited" || execution.stop_reason !== "process_exit") return false;
  return execution.exit_signal !== null || (execution.exit_code !== null && execution.exit_code !== 0);
}

export const TRIGGER_LABELS: Record<RuleTrigger["type"], string> = {
  process_failed: "Unexpected exit or failed start",
  process_stopped: "Any end of a run",
  unread_output: "New output nobody is viewing",
  silence: "No output for the silence threshold",
  activity_resumed: "Output resumes after a silence",
  cpu_above: "CPU above a threshold",
  memory_above: "Memory above a threshold",
  git_changed: "Git changes in a working tree",
  git_operation_failed: "A Git operation failed",
  worktree_missing: "A working tree in use is missing",
};

export const SCOPE_LABELS: Record<ScopeKind, string> = {
  all: "Everywhere",
  project: "One project",
  worktree: "One working tree",
  profile: "One agent profile",
  session: "One session",
};

export function triggerText(trigger: RuleTrigger): string {
  switch (trigger.type) {
    case "cpu_above":
      return `CPU above ${trigger.percent}% for ${duration(trigger.seconds * 1000)}`;
    case "memory_above":
      return `Memory above ${trigger.mib} MiB for ${duration(trigger.seconds * 1000)}`;
    default:
      return TRIGGER_LABELS[trigger.type];
  }
}

export function silenceText(seconds: number): string {
  return seconds < 60 ? `${seconds} seconds` : `${seconds / 60} minute${seconds === 60 ? "" : "s"}`;
}
