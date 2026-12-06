import { CircleAlert, Download, Info, RefreshCw, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";

import { api } from "../../api/client";
import type { EventFilters, Severity, SupervisionEvent } from "../../api/types";
import { EVENT_CATEGORIES, SEVERITIES } from "../../api/types";
import { Button, IconButton } from "../../components/Button";
import { Callout } from "../../components/Field";
import { Menu } from "../../components/Menu";
import { useApp } from "../../stores/app";
import { useSupervision } from "../../stores/supervision";
import { selectClass } from "../settings/TerminalSettings";
import { CATEGORY_LABELS, KIND_LABELS, SEVERITY_LABELS, clock } from "./format";
import { openTerminal } from "./SupervisionView";

function SeverityIcon({ severity }: { severity: Severity }) {
  switch (severity) {
    case "error":
      return <CircleAlert size={13} className="text-danger" aria-label="Error" />;
    case "warning":
      return <TriangleAlert size={13} className="text-warn" aria-label="Warning" />;
    default:
      return <Info size={13} className="text-ink-faint" aria-label="Info" />;
  }
}

function toggle<T>(values: T[], value: T): T[] {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

export async function downloadEvents(filters: EventFilters, format: "json" | "csv"): Promise<void> {
  const blob = await api.supervision.exportEvents(filters, format);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `agent-bridge-events-${new Date().toISOString().slice(0, 10)}.${format}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Filters() {
  const filters = useSupervision((state) => state.filters);
  const setFilters = useSupervision((state) => state.setFilters);
  const sessions = useApp((state) => state.sessions);
  const [text, setText] = useState(filters.text);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (text !== useSupervision.getState().filters.text) setFilters({ text });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [text, setFilters]);
  const chip = (pressed: boolean) =>
    `h-6 rounded border px-2 text-[11px] ${
      pressed ? "border-accent/60 bg-accent/10 text-ink" : "border-line text-ink-faint hover:text-ink"
    }`;
  const report = (error: unknown) => useApp.getState().report(error, "Could not export the activity.");

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
      <div role="group" aria-label="Categories" className="flex flex-wrap gap-1">
        {EVENT_CATEGORIES.map((category) => (
          <button
            key={category}
            type="button"
            aria-pressed={filters.categories.includes(category)}
            className={chip(filters.categories.includes(category))}
            onClick={() => setFilters({ categories: toggle(filters.categories, category) })}
          >
            {CATEGORY_LABELS[category]}
          </button>
        ))}
      </div>
      <div role="group" aria-label="Severities" className="flex gap-1">
        {SEVERITIES.map((severity) => (
          <button
            key={severity}
            type="button"
            aria-pressed={filters.severities.includes(severity)}
            className={chip(filters.severities.includes(severity))}
            onClick={() => setFilters({ severities: toggle(filters.severities, severity) })}
          >
            {SEVERITY_LABELS[severity]}
          </button>
        ))}
      </div>
      <select
        aria-label="Session"
        className={`${selectClass} h-7 max-w-48 text-xs`}
        value={filters.sessionId ?? ""}
        onChange={(event) => setFilters({ sessionId: event.target.value || null })}
      >
        <option value="">All sessions</option>
        {Object.values(sessions).map((session) => (
          <option key={session.id} value={session.id}>
            {session.name}
          </option>
        ))}
        {filters.sessionId && !sessions[filters.sessionId] ? (
          <option value={filters.sessionId}>A deleted session</option>
        ) : null}
      </select>
      <input
        type="search"
        aria-label="Search the activity"
        placeholder="Search"
        value={text}
        onChange={(event) => setText(event.target.value)}
        className="h-7 w-44 rounded-md border border-line-strong bg-canvas px-2 text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-accent/40"
      />
      <div className="ml-auto flex items-center gap-1">
        <IconButton label="Refresh the activity" onClick={() => void useSupervision.getState().loadEvents()}>
          <RefreshCw size={13} />
        </IconButton>
        <Menu
          label="Export the activity"
          trigger={
            <span className="flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-ink-muted hover:bg-hover hover:text-ink">
              <Download size={13} /> Export
            </span>
          }
          items={[
            {
              label: "Export as JSON",
              onSelect: () => void downloadEvents(useSupervision.getState().filters, "json").catch(report),
            },
            {
              label: "Export as CSV",
              onSelect: () => void downloadEvents(useSupervision.getState().filters, "csv").catch(report),
            },
          ]}
        />
      </div>
    </div>
  );
}

function EventRow({ event }: { event: SupervisionEvent }) {
  const sessions = useApp((state) => state.sessions);
  const exists = event.session_id !== null && sessions[event.session_id] !== undefined;
  return (
    <li
      className="grid grid-cols-[5.5rem_1rem_7.5rem_minmax(0,10rem)_1fr] items-baseline gap-2 border-b border-line px-3 py-1 text-xs"
      data-testid="activity-event"
      data-sequence={event.sequence}
    >
      <time dateTime={new Date(event.occurred_at).toISOString()} className="tabular-nums text-ink-faint">
        {clock(event.occurred_at)}
      </time>
      <span className="self-center">
        <SeverityIcon severity={event.severity} />
      </span>
      <span className="truncate text-ink-muted">{KIND_LABELS[event.kind] ?? event.kind}</span>
      <span className="truncate text-ink">
        {exists && event.session_id ? (
          <button
            type="button"
            className="truncate text-left hover:underline"
            onClick={() => openTerminal(event.session_id as string)}
          >
            {event.subject ?? "Session"}
          </button>
        ) : (
          (event.subject ?? "—")
        )}
      </span>
      <span className="truncate text-ink-muted" title={event.summary}>
        {event.summary}
      </span>
    </li>
  );
}

export function ActivityView() {
  const events = useSupervision((state) => state.events);
  const more = useSupervision((state) => state.more);
  const loading = useSupervision((state) => state.loadingEvents);
  const error = useSupervision((state) => state.eventsError);
  const loadOlder = useSupervision((state) => state.loadOlder);

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="Activity" data-testid="activity-view">
      <Filters />
      {error ? (
        <div className="p-3">
          <Callout tone="error">{error}</Callout>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {events.length === 0 && !loading ? (
          <p className="p-6 text-sm text-ink-faint">Nothing recorded for these filters.</p>
        ) : (
          <ol aria-label="Recorded events, newest first" aria-busy={loading}>
            {events.map((event) => (
              <EventRow key={event.sequence} event={event} />
            ))}
          </ol>
        )}
        {more ? (
          <div className="flex justify-center p-3">
            <Button size="sm" variant="ghost" busy={loading} onClick={() => void loadOlder()}>
              Load older events
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
