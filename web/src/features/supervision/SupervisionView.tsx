import { ArrowDown, ArrowUp, CircleAlert, History, SquareTerminal, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { api } from "../../api/client";
import type { Execution, MetricSample, SessionMetrics, SupervisionRow } from "../../api/types";
import { Button, IconButton } from "../../components/Button";
import { Callout } from "../../components/Field";
import { usePageVisible } from "../../hooks/usePageVisible";
import { useApp } from "../../stores/app";
import { useIntegrations } from "../../stores/integrations";
import { type SortKey, type StateFilter, useSupervision, visibleRows } from "../../stores/supervision";
import { StatusBadge } from "../sessions/status";
import { selectClass } from "../settings/TerminalSettings";
import {
  ACTIVITY_LABELS,
  AGENT_STATE_LABELS,
  READING_LABELS,
  agentProvenance,
  ago,
  bytes,
  clock,
  cpu,
  duration,
  runResult,
  silenceText,
  unexpected,
} from "./format";

const REFRESH = 2000;

export function usePolling(run: () => void, interval: number, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    run();
    const timer = window.setInterval(run, interval);
    return () => window.clearInterval(timer);
  }, [run, interval, enabled]);
}

// Opening a session shows its existing terminal; the terminals view follows.
export function openTerminal(sessionId: string): void {
  useApp.getState().openSession(sessionId);
}

export const SESSION_FILTER_ID = "supervision-session-filter";
export const RUNS_ID = "supervision-runs";

const STATE_FILTERS: { value: StateFilter; label: string }[] = [
  { value: "all", label: "All sessions" },
  { value: "running", label: "Running" },
  { value: "idle", label: "No recent output" },
  { value: "attention", label: "Needing attention" },
  { value: "ended", label: "Not running" },
];

function SessionFilters({ shown, total }: { shown: number; total: number }) {
  const text = useSupervision((state) => state.sessionText);
  const filter = useSupervision((state) => state.stateFilter);
  const setText = useSupervision((state) => state.setSessionText);
  const setFilter = useSupervision((state) => state.setStateFilter);
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5">
      <input
        id={SESSION_FILTER_ID}
        type="search"
        aria-label="Filter sessions"
        placeholder="Filter sessions"
        value={text}
        onChange={(event) => setText(event.target.value)}
        className="h-7 w-48 rounded-md border border-line-strong bg-canvas px-2 text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-accent/40"
      />
      <select
        aria-label="Show"
        className={`${selectClass} h-7 text-xs`}
        value={filter}
        onChange={(event) => setFilter(event.target.value as StateFilter)}
      >
        {STATE_FILTERS.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
      <span className="text-[11px] text-ink-faint" aria-live="polite">
        {shown === total ? `${total} sessions` : `${shown} of ${total} sessions`}
      </span>
    </div>
  );
}

function SortHeader({
  sortKey,
  children,
  align = "left",
}: {
  sortKey: SortKey;
  children: ReactNode;
  align?: "left" | "right";
}) {
  const sort = useSupervision((state) => state.sort);
  const sortBy = useSupervision((state) => state.sortBy);
  const active = sort.key === sortKey;
  const Arrow = sort.descending ? ArrowDown : ArrowUp;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.descending ? "descending" : "ascending") : "none"}
      className={`px-2 py-1 font-medium first:pl-3 ${align === "right" ? "text-right" : ""}`}
    >
      <button
        type="button"
        onClick={() => sortBy(sortKey)}
        className={`inline-flex items-center gap-1 rounded uppercase tracking-wide hover:text-ink ${active ? "text-ink-muted" : ""}`}
      >
        {children}
        {active ? <Arrow size={11} aria-hidden /> : null}
      </button>
    </th>
  );
}

function ActivityCell({ row }: { row: SupervisionRow }) {
  const tone =
    row.activity === "active"
      ? "text-accent"
      : row.activity === "idle"
        ? "text-warn"
        : row.activity === "quiet"
          ? "text-ink-muted"
          : "text-ink-faint";
  return (
    <span className={`flex flex-col leading-4 ${tone}`}>
      <span>{ACTIVITY_LABELS[row.activity]}</span>
      {row.since_output_ms !== null ? (
        <span className="text-[11px] text-ink-faint">last {duration(row.since_output_ms)} ago</span>
      ) : null}
    </span>
  );
}

function ResourceCell({ value, row }: { value: string; row: SupervisionRow }) {
  const reading = row.resources.reading;
  if (reading === "measured" || reading === "partial") {
    return (
      <span className="tabular-nums" title={row.resources.reason ?? undefined}>
        {value}
        {reading === "partial" ? <span className="text-warn"> *</span> : null}
      </span>
    );
  }
  return (
    <span className="text-ink-faint" title={row.resources.reason ?? READING_LABELS[reading]}>
      {reading === "warming" && row.status === "running" ? "…" : "—"}
    </span>
  );
}

function Counts() {
  const overview = useSupervision((state) => state.overview);
  if (!overview) return null;
  const { counts, sampling, journal } = overview;
  const items: [string, number, string][] = [
    ["Running", counts.running, "text-ink"],
    ["Output now", counts.active, "text-accent"],
    ["Quiet", counts.quiet, "text-ink-muted"],
    ["No output", counts.idle, "text-warn"],
    ["Stopped", counts.stopped, "text-ink-faint"],
    ["Failed", counts.failed, "text-danger"],
    ["Unread", counts.unread, "text-info"],
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-3 py-2 text-xs">
      <dl className="flex flex-wrap gap-x-4 gap-y-1">
        {items.map(([label, value, tone]) => (
          <div key={label} className="flex items-baseline gap-1.5">
            <dt className="text-ink-faint">{label}</dt>
            <dd className={`tabular-nums font-medium ${tone}`} data-testid={`count-${label}`}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <span className="ml-auto text-ink-faint">
        No output after {silenceText(overview.silence_seconds)} ·{" "}
        {sampling.enabled
          ? `resources every ${Math.round(sampling.interval_ms / 1000)} s`
          : "resource sampling off"}
        {journal.dropped > 0 ? (
          <span className="text-warn"> · {journal.dropped} events dropped while busy</span>
        ) : null}
      </span>
    </div>
  );
}

function SessionTable({ rows }: { rows: SupervisionRow[] }) {
  const selected = useSupervision((state) => state.selected);
  const select = useSupervision((state) => state.select);
  const projects = useApp((state) => state.projects);
  const projectName = (id: string) =>
    projects.find((project) => project.id === id)?.name ?? "Unknown project";

  const onKey = (event: KeyboardEvent<HTMLTableRowElement>, row: SupervisionRow, index: number) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      select(row.session_id);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = rows[index + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) {
        select(next.session_id);
        document.getElementById(`supervision-row-${next.session_id}`)?.focus();
      }
    }
  };

  return (
    <table className="w-full border-collapse text-left text-xs" aria-label="Sessions under supervision">
      <thead className="sticky top-0 z-10 bg-surface text-[11px] uppercase tracking-wide text-ink-faint">
        <tr>
          <SortHeader sortKey="name">Session</SortHeader>
          <SortHeader sortKey="status">Process</SortHeader>
          <SortHeader sortKey="activity">Terminal</SortHeader>
          <SortHeader sortKey="cpu" align="right">
            CPU
          </SortHeader>
          <SortHeader sortKey="memory" align="right">
            Memory
          </SortHeader>
          <SortHeader sortKey="run">Run</SortHeader>
          <th scope="col" className="px-2 py-1 font-medium">
            Branch
          </th>
          <th scope="col" className="px-2 py-1 font-medium">
            Agent (reported)
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => {
          const execution = row.execution;
          const isSelected = row.session_id === selected;
          return (
            <tr
              key={row.session_id}
              id={`supervision-row-${row.session_id}`}
              tabIndex={0}
              aria-selected={isSelected}
              data-testid="supervision-row"
              onClick={() => select(row.session_id)}
              onKeyDown={(event) => onKey(event, row, index)}
              className={`cursor-pointer border-b border-line outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-accent ${
                isSelected ? "bg-hover" : "hover:bg-hover/60"
              }`}
            >
              <td className="max-w-56 px-3 py-1.5">
                <span className="flex items-center gap-1.5">
                  {row.unread ? (
                    <span
                      className="size-1.5 shrink-0 rounded-full bg-info"
                      role="img"
                      aria-label="Unread output"
                    />
                  ) : null}
                  <span className="truncate font-medium text-ink">{row.name}</span>
                </span>
                <span className="block truncate text-[11px] text-ink-faint">
                  {projectName(row.project_id)}
                </span>
              </td>
              <td className="px-2 py-1.5">
                <StatusBadge status={row.status} />
                {execution && unexpected(execution) ? (
                  <span className="mt-0.5 block text-[11px] text-danger">{runResult(execution)}</span>
                ) : null}
              </td>
              <td className="px-2 py-1.5">
                <ActivityCell row={row} />
              </td>
              <td className="px-2 py-1.5 text-right">
                <ResourceCell row={row} value={cpu(row.resources.cpu_percent)} />
              </td>
              <td className="px-2 py-1.5 text-right">
                <ResourceCell row={row} value={bytes(row.resources.memory_bytes)} />
              </td>
              <td className="px-2 py-1.5 tabular-nums text-ink-muted">
                {execution ? (
                  <>
                    #{execution.number}
                    <span className="block text-[11px] text-ink-faint">
                      {row.running_for_ms !== null ? duration(row.running_for_ms) : ago(execution.ended_at)}
                    </span>
                  </>
                ) : (
                  "—"
                )}
              </td>
              <td className="max-w-40 truncate px-2 py-1.5 font-mono text-[11px] text-ink-muted">
                {row.worktree_missing ? (
                  <span className="text-danger">folder missing</span>
                ) : (
                  (execution?.branch ?? "—")
                )}
              </td>
              <td className="px-2 py-1.5">
                <AgentCell row={row} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Sparkline({
  points,
  pick,
  label,
  format,
}: {
  points: MetricSample[];
  pick: (sample: MetricSample) => number | null;
  label: string;
  format: (value: number) => string;
}) {
  const values = points.map(pick);
  const known = values.filter((value): value is number => value !== null);
  const width = 280;
  const height = 48;
  if (known.length < 2) {
    return (
      <figure className="flex flex-col gap-1">
        <figcaption className="text-[11px] text-ink-faint">{label}</figcaption>
        <div className="flex h-12 items-center justify-center rounded border border-line text-[11px] text-ink-faint">
          Not enough samples yet
        </div>
      </figure>
    );
  }
  const peak = Math.max(...known);
  const max = peak > 0 ? peak : 1;
  const step = width / Math.max(values.length - 1, 1);
  let path = "";
  values.forEach((value, index) => {
    if (value === null) return;
    const x = index * step;
    const y = height - (value / max) * (height - 4) - 2;
    const previous = index > 0 ? values[index - 1] : null;
    path += `${previous === null || path === "" ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)} `;
  });
  const latest = known[known.length - 1] ?? 0;
  return (
    <figure className="flex flex-col gap-1">
      <figcaption className="flex justify-between text-[11px] text-ink-faint">
        <span>{label}</span>
        <span className="tabular-nums text-ink-muted">
          {format(latest)} now · peak {format(peak)}
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-12 w-full rounded border border-line"
        role="img"
        aria-label={`${label}: ${format(latest)} now, peak ${format(peak)}`}
        preserveAspectRatio="none"
      >
        <path
          d={path}
          fill="none"
          stroke="var(--color-accent)"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </figure>
  );
}

function Runs({ sessionId }: { sessionId: string }) {
  const [runs, setRuns] = useState<Execution[] | null>(null);
  const ended = useSupervision(
    (state) =>
      state.overview?.sessions.find((row) => row.session_id === sessionId)?.execution?.ended_at ?? null,
  );
  const refreshed = useSupervision((state) => state.metricsRefreshed);
  useEffect(() => {
    let cancelled = false;
    api.supervision
      .executions(sessionId)
      .then((found) => {
        if (!cancelled) setRuns(found);
      })
      .catch(() => {
        if (!cancelled) setRuns([]);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, ended, refreshed]);
  if (runs === null) return <p className="text-xs text-ink-faint">Reading runs…</p>;
  if (!runs.length) return <p className="text-xs text-ink-faint">No runs recorded yet.</p>;
  return (
    <table className="w-full text-left text-[11px]" aria-label="Runs of this session">
      <thead className="text-ink-faint">
        <tr>
          <th scope="col" className="py-1 pr-2 font-medium">
            Run
          </th>
          <th scope="col" className="py-1 pr-2 font-medium">
            Started
          </th>
          <th scope="col" className="py-1 pr-2 font-medium">
            Length
          </th>
          <th scope="col" className="py-1 font-medium">
            Result
          </th>
        </tr>
      </thead>
      <tbody>
        {runs.map((run) => (
          <tr key={run.id} className="border-t border-line align-top" data-testid="run-row">
            <td className="py-1 pr-2 tabular-nums text-ink-muted">#{run.number}</td>
            <td className="py-1 pr-2 text-ink-muted">{clock(run.started_at)}</td>
            <td className="py-1 pr-2 tabular-nums text-ink-muted">
              {run.ended_at !== null ? duration(run.ended_at - run.started_at) : "running"}
            </td>
            <td className={`py-1 ${unexpected(run) ? "text-danger" : "text-ink-muted"}`}>
              {runResult(run)}
              {run.branch ? <span className="block font-mono text-ink-faint">{run.branch}</span> : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Detail({ row }: { row: SupervisionRow }) {
  const select = useSupervision((state) => state.select);
  const setView = useSupervision((state) => state.setView);
  const setFilters = useSupervision((state) => state.setFilters);
  const [range, setRange] = useState<"5m" | "1h">("5m");
  const [metrics, setMetrics] = useState<SessionMetrics | null>(null);
  const pageVisible = usePageVisible();
  const refreshed = useSupervision((state) => state.metricsRefreshed);
  const running = row.status === "running";
  const load = useMemo(
    () => () => {
      api.supervision
        .metrics(row.session_id, range)
        .then(setMetrics)
        .catch(() => setMetrics(null));
    },
    [row.session_id, range],
  );
  const seen = useRef(refreshed);
  useEffect(() => {
    if (seen.current === refreshed) return;
    seen.current = refreshed;
    load();
  }, [refreshed, load]);
  usePolling(load, range === "5m" ? REFRESH : 10_000, pageVisible && running);
  const points = metrics?.points ?? [];

  return (
    <aside
      className="flex w-[22rem] shrink-0 flex-col gap-4 overflow-y-auto border-l border-line p-3"
      aria-label={`Details of ${row.name}`}
      data-testid="supervision-detail"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-ink">{row.name}</h2>
          <p className="text-[11px] text-ink-faint">
            {row.execution ? `${row.execution.profile_name} · ${row.execution.program}` : "No run recorded"}
          </p>
        </div>
        <IconButton label="Close the details" onClick={() => select(null)}>
          <X size={14} />
        </IconButton>
      </div>
      <div className="flex gap-2">
        <Button size="sm" icon={<SquareTerminal size={13} />} onClick={() => openTerminal(row.session_id)}>
          Open terminal
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={<History size={13} />}
          onClick={() => {
            setFilters({ sessionId: row.session_id });
            setView("activity");
          }}
        >
          Activity
        </Button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-ink-faint">Last output</dt>
        <dd className="text-ink-muted">{ago(row.last_output_at)}</dd>
        <dt className="text-ink-faint">Last input</dt>
        <dd className="text-ink-muted">{ago(row.last_input_at)}</dd>
        <dt className="text-ink-faint">Agent state</dt>
        <dd className="text-ink-muted">
          <AgentDetails row={row} />
        </dd>
        <dt className="text-ink-faint">Resources</dt>
        <dd className="text-ink-muted">
          {READING_LABELS[row.resources.reading]}
          {row.resources.processes !== null
            ? ` · ${row.resources.processes} ${row.resources.processes === 1 ? "process" : "processes"}`
            : ""}
        </dd>
      </dl>
      {row.resources.reason ? (
        <Callout tone="info">
          <span className="flex items-start gap-1.5 text-xs">
            <CircleAlert size={13} className="mt-0.5 shrink-0" />
            {row.resources.reason}
          </span>
        </Callout>
      ) : null}
      {running ? (
        <section className="flex flex-col gap-2" aria-label="Resource history">
          <div
            role="radiogroup"
            aria-label="History range"
            className="flex gap-1 self-start rounded border border-line p-0.5"
          >
            {(["5m", "1h"] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={range === value}
                onClick={() => setRange(value)}
                className={`rounded px-2 py-0.5 text-[11px] ${range === value ? "bg-hover text-ink" : "text-ink-faint hover:text-ink"}`}
              >
                {value === "5m" ? "5 minutes" : "1 hour"}
              </button>
            ))}
          </div>
          <Sparkline
            points={points}
            pick={(sample) => sample.cpu_percent}
            label="CPU (% of one core)"
            format={cpu}
          />
          <Sparkline
            points={points}
            pick={(sample) => sample.memory_bytes}
            label="Memory (resident)"
            format={bytes}
          />
        </section>
      ) : null}
      <section id={RUNS_ID} tabIndex={-1} className="flex flex-col gap-1.5 outline-none" aria-label="Runs">
        <h3 className="text-[11px] font-medium uppercase tracking-wide text-ink-faint">Runs</h3>
        <Runs sessionId={row.session_id} />
      </section>
    </aside>
  );
}

export function SupervisionView() {
  const overview = useSupervision((state) => state.overview);
  const error = useSupervision((state) => state.overviewError);
  const selected = useSupervision((state) => state.selected);
  const load = useSupervision((state) => state.loadOverview);
  const pageVisible = usePageVisible();
  usePolling(load, REFRESH, pageVisible);
  const text = useSupervision((state) => state.sessionText);
  const filter = useSupervision((state) => state.stateFilter);
  const sort = useSupervision((state) => state.sort);
  const all = useMemo(() => overview?.sessions ?? [], [overview]);
  const rows = useMemo(() => visibleRows(all, text, filter, sort), [all, text, filter, sort]);
  const row = all.find((candidate) => candidate.session_id === selected);

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="Supervision" data-testid="supervision-view">
      <Counts />
      <SessionFilters shown={rows.length} total={all.length} />
      {error ? (
        <div className="p-3">
          <Callout tone="error">{error}</Callout>
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-auto">
          {overview && all.length === 0 ? (
            <p className="p-6 text-sm text-ink-faint">No sessions yet. Start one to see it here.</p>
          ) : (
            <>
              <SessionTable rows={rows} />
              {overview && rows.length === 0 ? (
                <p className="p-6 text-sm text-ink-faint">No session matches these filters.</p>
              ) : null}
            </>
          )}
        </div>
        {row ? <Detail row={row} /> : null}
      </div>
    </section>
  );
}

function useAdapterName(): (id: string) => string {
  const integrations = useIntegrations((state) => state.integrations);
  const loaded = useIntegrations((state) => state.loaded);
  const refresh = useIntegrations((state) => state.refresh);
  useEffect(() => {
    if (!loaded) void refresh().catch(() => undefined);
  }, [loaded, refresh]);
  return (id) => integrations.find((item) => item.id === id)?.name ?? id;
}

const AGENT_TONES: Record<string, string> = {
  waiting_for_approval: "text-warn",
  waiting_for_input: "text-info",
  turn_failed: "text-danger",
  turn_running: "text-accent",
};

/** What the agent reports, marked as reported, never as observed. */
function AgentCell({ row }: { row: SupervisionRow }) {
  const adapterName = useAdapterName();
  const report = row.agent;
  if (!report) {
    return (
      <span className="text-ink-faint" title="No adapter reports what this agent is doing">
        Unknown
      </span>
    );
  }
  const stale = report.freshness === "stale";
  return (
    <span title={agentProvenance(report, adapterName(report.adapter))} data-testid="agent-state">
      <span className={stale ? "text-ink-faint" : (AGENT_TONES[report.state] ?? "text-ink-muted")}>
        {AGENT_STATE_LABELS[report.state]}
      </span>
      <span className="block text-[11px] text-ink-faint">
        {stale ? "no recent report" : `via ${adapterName(report.adapter)}`}
      </span>
    </span>
  );
}

function AgentDetails({ row }: { row: SupervisionRow }) {
  const adapterName = useAdapterName();
  const report = row.agent;
  if (!report) {
    return <>Unknown: no adapter reports what this agent is doing.</>;
  }
  return (
    <>
      <span className="text-ink">{AGENT_STATE_LABELS[report.state]}</span>
      {". "}
      {agentProvenance(report, adapterName(report.adapter))}
      {report.state === "waiting_for_approval" || report.state === "waiting_for_input"
        ? " Answer in the agent's terminal."
        : ""}
    </>
  );
}
