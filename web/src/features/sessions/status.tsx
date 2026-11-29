import type { Session, SessionStatus } from "../../api/types";

export const STATUS_LABELS: Record<SessionStatus, string> = {
  starting: "Starting",
  running: "Running",
  stopping: "Stopping",
  exited: "Exited",
  failed: "Failed",
  interrupted: "Interrupted",
};

const DOT: Record<SessionStatus, string> = {
  starting: "bg-warn animate-pulse",
  running: "bg-accent",
  stopping: "bg-warn animate-pulse",
  exited: "bg-ink-faint",
  failed: "bg-danger",
  interrupted: "bg-orange",
};

const BADGE: Record<SessionStatus, string> = {
  starting: "text-warn bg-warn/10 border-warn/25",
  running: "text-accent bg-accent/10 border-accent/25",
  stopping: "text-warn bg-warn/10 border-warn/25",
  exited: "text-ink-muted bg-hover border-line-strong",
  failed: "text-danger bg-danger/10 border-danger/25",
  interrupted: "text-orange bg-orange/10 border-orange/25",
};

export function StatusDot({ status, className = "" }: { status: SessionStatus; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block size-2 shrink-0 rounded-full ${DOT[status]} ${className}`}
    />
  );
}

export function StatusBadge({ status }: { status: SessionStatus }) {
  return (
    <span
      className={`inline-flex h-5 items-center gap-1.5 rounded border px-1.5 text-[11px] font-medium ${BADGE[status]}`}
    >
      <StatusDot status={status} className="size-1.5" />
      {STATUS_LABELS[status]}
    </span>
  );
}

export function exitSummary(
  session: Pick<Session, "status" | "exit_code" | "exit_signal" | "error">,
): string {
  switch (session.status) {
    case "exited":
      if (session.exit_signal) return `Exited after signal ${session.exit_signal}`;
      if (session.exit_code !== null) return `Exited with code ${session.exit_code}`;
      return "Exited";
    case "failed":
      return session.error ?? "The agent could not be started.";
    case "interrupted":
      return session.error ?? "Agent Bridge stopped unexpectedly while this session was running.";
    default:
      return STATUS_LABELS[session.status];
  }
}
