import {
  Activity,
  Bookmark,
  Columns2,
  Gauge,
  Command as CommandIcon,
  GitBranch,
  Grid2x2,
  Plus,
  SquareTerminal,
} from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
} from "react";

import type { GroupNode, LayoutNode, SplitNode } from "../../api/types";
import { Button, IconButton } from "../../components/Button";
import { usePageVisible } from "../../hooks/usePageVisible";
import { useApp } from "../../stores/app";
import { openDialog } from "../../stores/dialogs";
import { useGit } from "../../stores/git";
import { type View, useSupervision } from "../../stores/supervision";
import { NotificationButton } from "../supervision/NotificationCenter";
import { openPanelFor } from "../git/target";
import { holdResizes } from "./resizeGate";
import {
  MAX_RATIO,
  MIN_RATIO,
  type Preset,
  applyPreset,
  findGroup,
  focusedGroup,
  groupsOf,
  openSessions,
  setRatio,
  shapeOf,
} from "../../stores/layout";
import { formatBinding } from "../commands/keys";
import { bindingsFor, openPalette } from "../commands/registry";
import { StatusBadge } from "../sessions/status";
import { GroupView } from "./Group";
import { registry } from "./registry";

registry.setPreferenceSource(() => useApp.getState().preferences.terminal);
registry.setNoticeTarget((message) => useApp.getState().notify(message, "error"));

const PRESETS: { preset: Preset; label: string; icon: typeof SquareTerminal }[] = [
  { preset: "single", label: "Single", icon: SquareTerminal },
  { preset: "split", label: "Split", icon: Columns2 },
  { preset: "quad", label: "Quad", icon: Grid2x2 },
];

const VIEWS: { view: View; label: string; icon: typeof SquareTerminal }[] = [
  { view: "terminals", label: "Terminals", icon: SquareTerminal },
  { view: "supervision", label: "Supervision", icon: Gauge },
  { view: "activity", label: "Activity", icon: Activity },
];

function ViewSwitch() {
  const view = useSupervision((state) => state.view);
  const setView = useSupervision((state) => state.setView);
  return (
    <div
      role="radiogroup"
      aria-label="View"
      className="flex rounded-md border border-line-strong bg-canvas p-0.5"
    >
      {VIEWS.map(({ view: value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={view === value}
          aria-label={label}
          title={label}
          onClick={() => setView(value)}
          className={`flex h-6.5 items-center gap-1.5 rounded px-2 text-xs transition-colors ${
            view === value ? "bg-hover text-ink" : "text-ink-faint hover:text-ink"
          }`}
        >
          <Icon size={13} />
          <span className="hidden lg:inline">{label}</span>
        </button>
      ))}
    </div>
  );
}

export function Toolbar() {
  const view = useSupervision((state) => state.view);
  const shape = useApp((state) => shapeOf(state.workspace.layout));
  const changeLayout = useApp((state) => state.changeLayout);
  const groupIndex = useApp((state) => {
    const layout = state.workspace.layout;
    return groupsOf(layout.root).findIndex((group) => group.id === focusedGroup(layout).id);
  });
  const sessionId = useApp((state) => focusedGroup(state.workspace.layout).active);
  const session = useApp((state) => (sessionId ? state.sessions[sessionId] : undefined));
  const project = useApp((state) =>
    session ? state.projects.find((candidate) => candidate.id === session.project_id) : undefined,
  );
  const selectedProject = useApp((state) => state.workspace.selected_project);
  const paletteHint = useApp((state) =>
    formatBinding(bindingsFor(state.preferences.shortcuts).get("palette.open") ?? ""),
  );
  const gitHint = useApp((state) =>
    formatBinding(bindingsFor(state.preferences.shortcuts).get("git.panel") ?? ""),
  );
  const worktrees = useApp((state) => state.status?.git.worktrees ?? false);
  const gitOpen = useGit((state) => state.panel.open);

  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line px-3">
      <ViewSwitch />
      <div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
        {view === "supervision" ? (
          <span className="font-medium text-ink">Supervision</span>
        ) : view === "activity" ? (
          <span className="font-medium text-ink">Activity</span>
        ) : session ? (
          <>
            <span className="truncate text-ink-faint">{project?.name ?? "Unknown project"}</span>
            <span className="text-ink-faint">/</span>
            <span className="truncate font-medium text-ink">{session.name}</span>
            <StatusBadge status={session.status} />
          </>
        ) : (
          <span className="text-ink-faint">Group {groupIndex + 1} is empty</span>
        )}
      </div>
      {view === "terminals" ? (
        <div
          role="radiogroup"
          aria-label="Layout"
          className="flex rounded-md border border-line-strong bg-canvas p-0.5"
        >
          {PRESETS.map(({ preset, label, icon: Icon }) => (
            <button
              key={preset}
              type="button"
              role="radio"
              aria-checked={shape === preset}
              title={`${label} layout`}
              aria-label={`${label} layout`}
              onClick={() => changeLayout((layout) => applyPreset(layout, preset))}
              className={`flex h-6.5 items-center gap-1.5 rounded px-2 text-xs transition-colors ${
                shape === preset ? "bg-hover text-ink" : "text-ink-faint hover:text-ink"
              }`}
            >
              <Icon size={13} />
              <span className="hidden md:inline">{label}</span>
            </button>
          ))}
        </div>
      ) : null}
      {view === "terminals" ? (
        <IconButton label="Saved layouts" onClick={() => openDialog({ kind: "layouts" })}>
          <Bookmark size={14} />
        </IconButton>
      ) : null}
      <NotificationButton />
      {worktrees ? (
        <IconButton
          label={`${gitOpen ? "Hide" : "Show"} the Git panel${gitHint ? ` (${gitHint})` : ""}`}
          aria-pressed={gitOpen}
          onClick={() => (gitOpen ? useGit.getState().closePanel() : openPanelFor())}
        >
          <GitBranch size={14} className={gitOpen ? "text-accent" : undefined} />
        </IconButton>
      ) : null}
      <IconButton
        label={`Show all commands${paletteHint ? ` (${paletteHint})` : ""}`}
        onClick={() => openPalette()}
      >
        <CommandIcon size={14} />
      </IconButton>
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

export function Workspace({ shown = true }: { shown?: boolean }) {
  const layout = useApp((state) => state.workspace.layout);
  const terminal = useApp((state) => state.preferences.terminal);
  const pageVisible = usePageVisible() && shown;
  const open = useMemo(() => openSessions(layout).join(" "), [layout]);

  useEffect(() => {
    registry.applyPreferences(terminal);
  }, [terminal]);

  useEffect(() => {
    registry.retain(new Set(open ? open.split(" ") : []));
  }, [open]);

  useEffect(() => () => registry.disposeAll(), []);

  const groups = groupsOf(layout.root);
  const focused = focusedGroup(layout).id;
  const maximized = findGroup(layout, layout.maximized_group);
  const context = { count: groups.length, focused, maximized: maximized?.id ?? null, pageVisible, groups };

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 bg-line"
      data-testid="workspace"
      data-layout={shapeOf(layout)}
    >
      {maximized ? (
        <GroupView
          key={maximized.id}
          group={maximized}
          index={groups.indexOf(maximized)}
          count={groups.length}
          focused
          maximized
          pageVisible={pageVisible}
        />
      ) : (
        <NodeView node={layout.root} context={context} />
      )}
    </div>
  );
}

interface NodeContext {
  count: number;
  focused: string;
  maximized: string | null;
  pageVisible: boolean;
  groups: GroupNode[];
}

function NodeView({ node, context }: { node: LayoutNode; context: NodeContext }) {
  if (node.type === "split") return <SplitView split={node} context={context} />;
  return (
    <GroupView
      group={node}
      index={context.groups.indexOf(node)}
      count={context.count}
      focused={context.focused === node.id}
      maximized={context.maximized === node.id}
      pageVisible={context.pageVisible}
    />
  );
}

function SplitView({ split, context }: { split: SplitNode; context: NodeContext }) {
  const ref = useRef<HTMLDivElement>(null);
  const horizontal = split.direction === "horizontal";
  const [first, second] = split.children;
  return (
    <div
      ref={ref}
      className={`flex min-h-0 min-w-0 flex-1 ${horizontal ? "flex-row" : "flex-col"}`}
      data-split={split.id}
    >
      <div className="flex min-h-0 min-w-0" style={{ flex: `${split.ratio} 1 0px` }}>
        <NodeView key={first.id} node={first} context={context} />
      </div>
      <Splitter split={split} container={ref} />
      <div className="flex min-h-0 min-w-0" style={{ flex: `${1 - split.ratio} 1 0px` }}>
        <NodeView key={second.id} node={second} context={context} />
      </div>
    </div>
  );
}

const KEY_STEP = 0.02;

function Splitter({ split, container }: { split: SplitNode; container: RefObject<HTMLDivElement | null> }) {
  const changeLayout = useApp((state) => state.changeLayout);
  const horizontal = split.direction === "horizontal";
  const resize = (ratio: number) => changeLayout((layout) => setRatio(layout, split.id, ratio));

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const element = container.current;
    if (!element || event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const release = holdResizes();
    let frame = 0;
    const move = (moveEvent: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = element.getBoundingClientRect();
        resize(
          horizontal
            ? (moveEvent.clientX - rect.left) / rect.width
            : (moveEvent.clientY - rect.top) / rect.height,
        );
      });
    };
    const up = () => {
      cancelAnimationFrame(frame);
      release();
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const smaller = horizontal ? "ArrowLeft" : "ArrowUp";
    const larger = horizontal ? "ArrowRight" : "ArrowDown";
    if (event.key === smaller || event.key === larger) {
      event.preventDefault();
      resize(split.ratio + (event.key === larger ? KEY_STEP : -KEY_STEP));
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      resize(event.key === "Home" ? MIN_RATIO : MAX_RATIO);
    } else if (event.key === "Enter") {
      event.preventDefault();
      resize(0.5);
    }
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={horizontal ? "vertical" : "horizontal"}
      aria-label={horizontal ? "Resize columns" : "Resize rows"}
      aria-valuemin={MIN_RATIO * 100}
      aria-valuemax={MAX_RATIO * 100}
      aria-valuenow={Math.round(split.ratio * 100)}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => resize(0.5)}
      className={`relative z-10 shrink-0 bg-line outline-none hover:bg-accent/60 focus-visible:bg-accent ${
        horizontal
          ? "w-px cursor-col-resize before:absolute before:inset-y-0 before:-left-1 before:-right-1"
          : "h-px cursor-row-resize before:absolute before:inset-x-0 before:-top-1 before:-bottom-1"
      }`}
    />
  );
}
