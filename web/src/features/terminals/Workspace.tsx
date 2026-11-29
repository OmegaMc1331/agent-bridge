import {
  Columns2,
  Grid2x2,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Square,
  SquareTerminal,
  Trash2,
  X,
} from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useCallback, useRef, useState } from "react";

import { type Layout, type Session, isActive } from "../../api/types";
import { Button, IconButton } from "../../components/Button";
import { Menu } from "../../components/Menu";
import { useApp } from "../../stores/app";
import { openDialog } from "../../stores/dialogs";
import { sessionActions } from "../sessions/actions";
import { StatusBadge } from "../sessions/status";
import type { ConnectionState } from "./connection";
import { TerminalView } from "./TerminalView";

const LAYOUTS: { layout: Layout; label: string; icon: typeof Square }[] = [
  { layout: "single", label: "Single", icon: SquareTerminal },
  { layout: "split", label: "Split", icon: Columns2 },
  { layout: "quad", label: "Quad", icon: Grid2x2 },
];

export function Toolbar() {
  const layout = useApp((state) => state.workspace.layout);
  const setLayout = useApp((state) => state.setLayout);
  const focusedPane = useApp((state) => state.focusedPane);
  const sessionId = useApp((state) => state.workspace.panes[state.focusedPane] ?? null);
  const session = useApp((state) => (sessionId ? state.sessions[sessionId] : undefined));
  const project = useApp((state) =>
    session ? state.projects.find((candidate) => candidate.id === session.project_id) : undefined,
  );
  const selectedProject = useApp((state) => state.workspace.selected_project);

  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line px-3">
      <div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
        {session ? (
          <>
            <span className="truncate text-ink-faint">{project?.name ?? "Unknown project"}</span>
            <span className="text-ink-faint">/</span>
            <span className="truncate font-medium text-ink">{session.name}</span>
            <StatusBadge status={session.status} />
          </>
        ) : (
          <span className="text-ink-faint">Pane {focusedPane + 1} is empty</span>
        )}
      </div>
      <div
        role="radiogroup"
        aria-label="Layout"
        className="flex rounded-md border border-line-strong bg-canvas p-0.5"
      >
        {LAYOUTS.map(({ layout: value, label, icon: Icon }) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={layout === value}
            title={`${label} layout`}
            aria-label={`${label} layout`}
            onClick={() => setLayout(value)}
            className={`flex h-6.5 items-center gap-1.5 rounded px-2 text-xs transition-colors ${
              layout === value ? "bg-hover text-ink" : "text-ink-faint hover:text-ink"
            }`}
          >
            <Icon size={13} />
            <span className="hidden md:inline">{label}</span>
          </button>
        ))}
      </div>
      <Button
        variant="primary"
        size="sm"
        icon={<Plus size={14} />}
        onClick={() => openDialog({ kind: "new-session", projectId: session?.project_id ?? selectedProject })}
      >
        New session
      </Button>
    </header>
  );
}

export function Workspace() {
  const workspace = useApp((state) => state.workspace);
  const setPaneSizes = useApp((state) => state.setPaneSizes);
  const containerRef = useRef<HTMLDivElement>(null);
  const { layout, panes, pane_sizes: sizes, maximized_pane: maximized } = workspace;

  const drag = useCallback(
    (axis: "split" | "quad_columns" | "quad_rows") => (event: ReactPointerEvent<HTMLDivElement>) => {
      const container = containerRef.current;
      if (!container) return;
      event.preventDefault();
      const handle = event.currentTarget;
      handle.setPointerCapture(event.pointerId);
      let frame = 0;
      const move = (moveEvent: PointerEvent) => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          const rect = container.getBoundingClientRect();
          const fraction =
            axis === "quad_rows"
              ? (moveEvent.clientY - rect.top) / rect.height
              : (moveEvent.clientX - rect.left) / rect.width;
          setPaneSizes({ [axis]: fraction });
        });
      };
      const up = () => {
        cancelAnimationFrame(frame);
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    },
    [setPaneSizes],
  );

  const columns =
    layout === "single"
      ? "1fr"
      : `${sizes[layout === "split" ? "split" : "quad_columns"]}fr 1px ${
          1 - sizes[layout === "split" ? "split" : "quad_columns"]
        }fr`;
  const rows = layout === "quad" ? `${sizes.quad_rows}fr 1px ${1 - sizes.quad_rows}fr` : "1fr";
  const area = (index: number) => {
    if (maximized === index) return "1 / 1 / -1 / -1";
    if (layout === "single") return "1 / 1";
    if (layout === "split") return `1 / ${index === 0 ? 1 : 3}`;
    return `${index < 2 ? 1 : 3} / ${index % 2 === 0 ? 1 : 3}`;
  };

  return (
    <div
      ref={containerRef}
      className="grid min-h-0 flex-1 bg-line"
      style={{ gridTemplateColumns: columns, gridTemplateRows: rows }}
      data-testid="workspace"
      data-layout={layout}
    >
      {panes.map((sessionId, index) => (
        <Pane
          key={index}
          index={index}
          sessionId={sessionId}
          hidden={maximized !== null && maximized !== index}
          gridArea={area(index)}
        />
      ))}
      {layout !== "single" && maximized === null ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize columns"
          onPointerDown={drag(layout === "split" ? "split" : "quad_columns")}
          className="relative z-10 cursor-col-resize bg-line before:absolute before:inset-y-0 before:-left-1 before:-right-1 hover:bg-accent/60"
          style={{ gridArea: "1 / 2 / -1 / 3" }}
        />
      ) : null}
      {layout === "quad" && maximized === null ? (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize rows"
          onPointerDown={drag("quad_rows")}
          className="relative z-10 cursor-row-resize bg-line before:absolute before:inset-x-0 before:-top-1 before:-bottom-1 hover:bg-accent/60"
          style={{ gridArea: "2 / 1 / 3 / -1" }}
        />
      ) : null}
    </div>
  );
}

interface PaneProps {
  index: number;
  sessionId: string | null;
  hidden: boolean;
  gridArea: string;
}

function Pane({ index, sessionId, hidden, gridArea }: PaneProps) {
  const session = useApp((state) => (sessionId ? state.sessions[sessionId] : undefined));
  const focused = useApp((state) => state.focusedPane === index);
  const layout = useApp((state) => state.workspace.layout);
  const maximized = useApp((state) => state.workspace.maximized_pane === index);
  const preferences = useApp((state) => state.workspace.preferences);
  const focusPane = useApp((state) => state.focusPane);
  const closePane = useApp((state) => state.closePane);
  const toggleMaximize = useApp((state) => state.toggleMaximize);
  const [connection, setConnection] = useState<ConnectionState | null>(null);
  const onFocus = useCallback(() => focusPane(index), [focusPane, index]);

  return (
    <section
      aria-label={session ? `Terminal: ${session.name}` : `Empty pane ${index + 1}`}
      className={`relative flex min-h-0 min-w-0 flex-col bg-canvas ${hidden ? "hidden" : ""}`}
      style={{ gridArea }}
      onMouseDown={onFocus}
      data-testid="pane"
      data-pane={index}
      data-focused={focused ? "true" : "false"}
    >
      <div
        className={`pointer-events-none absolute inset-0 z-20 border ${
          focused && layout !== "single" ? "border-accent/45" : "border-transparent"
        }`}
      />
      <header className="flex h-8 shrink-0 items-center gap-2 border-b border-line bg-surface pl-3 pr-1 text-xs">
        {session ? (
          <PaneTitle session={session} viewOnly={connection?.phase === "live" && !connection.controller} />
        ) : (
          <span className="flex-1 text-ink-faint">Empty</span>
        )}
        {layout !== "single" ? (
          <IconButton
            label={maximized ? "Restore pane" : "Maximize pane"}
            onClick={(event) => {
              event.stopPropagation();
              toggleMaximize(index);
            }}
          >
            {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </IconButton>
        ) : null}
        {session ? (
          <>
            <Menu
              label="Session actions"
              trigger={<MoreHorizontal size={14} />}
              items={[
                {
                  label: "Rename",
                  icon: <Pencil size={14} />,
                  onSelect: () => sessionActions.rename(session),
                },
                isActive(session.status)
                  ? {
                      label: "Stop",
                      icon: <Square size={13} />,
                      onSelect: () => sessionActions.stop(session),
                    }
                  : {
                      label: "Restart",
                      icon: <RotateCcw size={14} />,
                      onSelect: () => sessionActions.restart(session),
                    },
                "separator",
                {
                  label: "Delete",
                  icon: <Trash2 size={14} />,
                  danger: true,
                  disabled: isActive(session.status),
                  hint: isActive(session.status) ? "Stop first" : undefined,
                  onSelect: () => sessionActions.remove(session),
                },
              ]}
            />
            <IconButton
              label="Close pane (the session keeps running)"
              onClick={(event) => {
                event.stopPropagation();
                closePane(index);
              }}
            >
              <X size={14} />
            </IconButton>
          </>
        ) : null}
      </header>
      {session ? (
        <TerminalView
          key={session.id}
          session={session}
          preferences={preferences}
          focused={focused}
          visible={!hidden}
          onFocus={onFocus}
          onState={setConnection}
          onRestart={() => sessionActions.restart(session)}
          onDelete={() => sessionActions.remove(session)}
        />
      ) : (
        <EmptyPane index={index} />
      )}
    </section>
  );
}

function PaneTitle({ session, viewOnly }: { session: Session; viewOnly: boolean }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <span className="truncate font-medium text-ink">{session.name}</span>
      <span className="truncate text-ink-faint">{session.launch_configuration.profile_name}</span>
      {session.status !== "running" ? <StatusBadge status={session.status} /> : null}
      {viewOnly ? (
        <span className="rounded border border-info/30 bg-info/10 px-1.5 text-[11px] text-info">
          View only
        </span>
      ) : null}
    </div>
  );
}

function EmptyPane({ index }: { index: number }) {
  const sessions = useApp((state) => state.sessions);
  const panes = useApp((state) => state.workspace.panes);
  const focusPane = useApp((state) => state.focusPane);
  const openSession = useApp((state) => state.openSession);
  const selectedProject = useApp((state) => state.workspace.selected_project);
  const available = Object.values(sessions)
    .filter((session) => !panes.includes(session.id))
    .sort((a, b) => Number(isActive(b.status)) - Number(isActive(a.status)) || b.updated_at - a.updated_at)
    .slice(0, 5);

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
      <div className="max-w-xs">
        <p className="text-sm font-medium text-ink">Nothing in this pane</p>
        <p className="mt-1 text-xs leading-5 text-ink-faint">
          Pick a session from the sidebar or start a new one. Sessions keep running when you close a pane.
        </p>
      </div>
      {available.length > 0 ? (
        <ul className="flex w-full max-w-xs flex-col gap-1">
          {available.map((session) => (
            <li key={session.id}>
              <button
                type="button"
                onClick={() => {
                  focusPane(index);
                  openSession(session.id);
                }}
                className="flex w-full items-center gap-2 rounded-md border border-line bg-surface px-3 py-1.5 text-left text-xs hover:border-line-strong hover:bg-hover"
              >
                <span className="flex-1 truncate text-ink">{session.name}</span>
                <StatusBadge status={session.status} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <Button
        size="sm"
        icon={<Plus size={14} />}
        onClick={() => {
          focusPane(index);
          openDialog({ kind: "new-session", projectId: selectedProject });
        }}
      >
        New session
      </Button>
    </div>
  );
}
