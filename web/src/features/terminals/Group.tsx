import {
  ArrowLeft,
  ArrowRight,
  Columns2,
  Download,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Rows2,
  Square,
  SquareSplitHorizontal,
  SquareSplitVertical,
  Trash2,
  X,
  XSquare,
} from "lucide-react";
import { type DragEvent, type KeyboardEvent, type MouseEvent, useRef, useState } from "react";

import { type GroupNode, type Session, isActive } from "../../api/types";
import { Button, IconButton } from "../../components/Button";
import { ContextMenu, type ContextMenuState, Menu, type MenuEntry } from "../../components/Menu";
import { useApp } from "../../stores/app";
import { openDialog } from "../../stores/dialogs";
import { draggedSession, startSessionDrag, useDrag } from "../../stores/drag";
import {
  type Side,
  closeGroup,
  closeOtherTabs,
  closeTab,
  focusGroup,
  groupOf,
  groupsOf,
  moveTab,
  moveTabToNewGroup,
  openSessions,
  splitGroup,
  toggleMaximize,
} from "../../stores/layout";
import { sessionActions } from "../sessions/actions";
import { STATUS_LABELS, StatusBadge, StatusDot } from "../sessions/status";
import { TerminalView } from "./TerminalView";

export interface GroupViewProps {
  group: GroupNode;
  index: number;
  count: number;
  focused: boolean;
  maximized: boolean;
  pageVisible: boolean;
}

export function GroupView({ group, index, count, focused, maximized, pageVisible }: GroupViewProps) {
  const session = useApp((state) => (group.active ? state.sessions[group.active] : undefined));
  const changeLayout = useApp((state) => state.changeLayout);
  const onFocus = () => changeLayout((layout) => focusGroup(layout, group.id));

  return (
    <section
      aria-label={`Group ${index + 1}${session ? `: ${session.name}` : ""}`}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-canvas"
      onMouseDown={onFocus}
      data-testid="group"
      data-group={group.id}
      data-focused={focused ? "true" : "false"}
    >
      <div
        className={`pointer-events-none absolute inset-0 z-20 border ${
          focused && count > 1 ? "border-accent/45" : "border-transparent"
        }`}
      />
      <GroupBar group={group} index={index} count={count} maximized={maximized} session={session} />
      <div className="relative flex min-h-0 flex-1 flex-col">
        {session ? (
          <TerminalView
            key={session.id}
            session={session}
            focused={focused}
            visible={pageVisible}
            onFocus={onFocus}
            onRestart={() => sessionActions.restart(session)}
            onDelete={() => sessionActions.remove(session)}
          />
        ) : (
          <EmptyGroup group={group} index={index} count={count} />
        )}
        <DropZones group={group} />
      </div>
    </section>
  );
}

function sessionMenu(session: Session): MenuEntry[] {
  const active = isActive(session.status);
  return [
    { label: "Rename", icon: <Pencil size={14} />, onSelect: () => sessionActions.rename(session) },
    { label: "Export output…", icon: <Download size={14} />, onSelect: () => sessionActions.export(session) },
    active
      ? { label: "Stop", icon: <Square size={13} />, onSelect: () => sessionActions.stop(session) }
      : { label: "Restart", icon: <RotateCcw size={14} />, onSelect: () => sessionActions.restart(session) },
    "separator",
    {
      label: "Delete",
      icon: <Trash2 size={14} />,
      danger: true,
      disabled: active,
      hint: active ? "Stop first" : undefined,
      onSelect: () => sessionActions.remove(session),
    },
  ];
}

interface GroupBarProps {
  group: GroupNode;
  index: number;
  count: number;
  maximized: boolean;
  session: Session | undefined;
}

function GroupBar({ group, index, count, maximized, session }: GroupBarProps) {
  const changeLayout = useApp((state) => state.changeLayout);
  const openSession = useApp((state) => state.openSession);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const indexAt = (event: DragEvent) => {
    const tabs = [...(listRef.current?.querySelectorAll<HTMLElement>("[role=tab]") ?? [])];
    const position = tabs.findIndex((tab) => {
      const rect = tab.getBoundingClientRect();
      return event.clientX < rect.left + rect.width / 2;
    });
    return position === -1 ? tabs.length : position;
  };

  return (
    <div className="flex h-8.5 shrink-0 items-stretch border-b border-line bg-surface">
      <div
        ref={listRef}
        role="tablist"
        aria-label={`Tabs of group ${index + 1}`}
        className="relative flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none]"
        onDragOver={(event) => {
          if (!draggedSession(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDropIndex(indexAt(event));
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropIndex(null);
        }}
        onDrop={(event) => {
          const id = draggedSession(event);
          setDropIndex(null);
          if (!id) return;
          event.preventDefault();
          const at = indexAt(event);
          useDrag.getState().end();
          if (!groupOf(useApp.getState().workspace.layout, id)) openSession(id, group.id);
          changeLayout((layout) => (groupOf(layout, id) ? moveTab(layout, id, group.id, at) : layout));
        }}
      >
        {group.tabs.map((id, position) => (
          <Tab
            key={id}
            sessionId={id}
            group={group}
            position={position}
            dropBefore={dropIndex === position}
            dropAfter={dropIndex === group.tabs.length && position === group.tabs.length - 1}
          />
        ))}
      </div>
      <div className="flex shrink-0 items-center gap-0.5 border-l border-line px-1">
        <IconButton
          label="Split right"
          onClick={(event) => {
            event.stopPropagation();
            changeLayout((layout) => splitGroup(layout, group.id, "horizontal"));
          }}
        >
          <SquareSplitHorizontal size={14} />
        </IconButton>
        <IconButton
          label="Split down"
          onClick={(event) => {
            event.stopPropagation();
            changeLayout((layout) => splitGroup(layout, group.id, "vertical"));
          }}
        >
          <SquareSplitVertical size={14} />
        </IconButton>
        {count > 1 ? (
          <IconButton
            label={maximized ? "Restore group" : "Maximize group"}
            onClick={(event) => {
              event.stopPropagation();
              changeLayout((layout) => toggleMaximize(layout, group.id));
            }}
          >
            {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </IconButton>
        ) : null}
        {session ? (
          <Menu label="Session actions" trigger={<MoreHorizontal size={14} />} items={sessionMenu(session)} />
        ) : null}
        {count > 1 ? (
          <IconButton
            label="Close group"
            title="Close group (its sessions keep running)"
            onClick={(event) => {
              event.stopPropagation();
              changeLayout((layout) => closeGroup(layout, group.id));
            }}
          >
            <X size={14} />
          </IconButton>
        ) : null}
      </div>
    </div>
  );
}

interface TabProps {
  sessionId: string;
  group: GroupNode;
  position: number;
  dropBefore: boolean;
  dropAfter: boolean;
}

function Tab({ sessionId, group, position, dropBefore, dropAfter }: TabProps) {
  const session = useApp((state) => state.sessions[sessionId]);
  const groupIds = useApp((state) =>
    groupsOf(state.workspace.layout.root)
      .map((node) => node.id)
      .join(" "),
  );
  const changeLayout = useApp((state) => state.changeLayout);
  const openSession = useApp((state) => state.openSession);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const active = group.active === sessionId;
  const name = session?.name ?? "Unknown session";
  const last = group.tabs.length - 1;

  const close = () => changeLayout((layout) => closeTab(layout, sessionId));
  const move = (to: number) => changeLayout((layout) => moveTab(layout, sessionId, group.id, to));
  const toNewGroup = (side: Side) => changeLayout((layout) => moveTabToNewGroup(layout, sessionId, side));

  const others = groupIds
    .split(" ")
    .map((id, index) => ({ id, index }))
    .filter(({ id }) => id !== group.id);
  const items: MenuEntry[] = [
    { label: "Close tab", icon: <X size={14} />, hint: "keeps running", onSelect: close },
    {
      label: "Close other tabs",
      icon: <XSquare size={14} />,
      disabled: group.tabs.length < 2,
      onSelect: () => changeLayout((layout) => closeOtherTabs(layout, sessionId)),
    },
    "separator",
    {
      label: "Move left",
      icon: <ArrowLeft size={14} />,
      disabled: position === 0,
      onSelect: () => move(position - 1),
    },
    {
      label: "Move right",
      icon: <ArrowRight size={14} />,
      disabled: position === last,
      onSelect: () => move(position + 2),
    },
    {
      label: "Move to new group on the right",
      icon: <Columns2 size={14} />,
      onSelect: () => toNewGroup("right"),
    },
    { label: "Move to new group below", icon: <Rows2 size={14} />, onSelect: () => toNewGroup("down") },
    ...others.map(({ id, index }) => ({
      label: `Move to group ${index + 1}`,
      icon: <ArrowRight size={14} />,
      onSelect: () => changeLayout((layout) => moveTab(layout, sessionId, id)),
    })),
    ...(session ? (["separator", ...sessionMenu(session)] as MenuEntry[]) : []),
  ];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const list = event.currentTarget.parentElement;
    const tabs = [...(list?.querySelectorAll<HTMLElement>("[role=tab]") ?? [])];
    const focusTab = (index: number) => {
      const next = group.tabs[index];
      if (!next) return;
      openSession(next, group.id);
      tabs[index]?.focus();
    };
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const delta = event.key === "ArrowLeft" ? -1 : 1;
      if (event.shiftKey) {
        const target = position + delta;
        if (target < 0 || target > last) return;
        move(delta < 0 ? target : target + 1);
        requestAnimationFrame(() =>
          list?.querySelector<HTMLElement>(`[role=tab][data-session="${CSS.escape(sessionId)}"]`)?.focus(),
        );
      } else {
        focusTab((position + delta + group.tabs.length) % group.tabs.length);
      }
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      focusTab(event.key === "Home" ? 0 : last);
    } else if (event.key === "Delete") {
      event.preventDefault();
      close();
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openSession(sessionId, group.id);
    }
  };

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const keyboard = event.clientX === 0 && event.clientY === 0;
    setMenu({
      x: keyboard ? rect.left : event.clientX,
      y: keyboard ? rect.bottom : event.clientY,
      returnFocus: event.currentTarget,
    });
  };

  return (
    <>
      <div
        role="tab"
        aria-selected={active}
        tabIndex={active ? 0 : -1}
        draggable
        title={
          session
            ? `${name} · ${session.launch_configuration.profile_name} · ${STATUS_LABELS[session.status]}`
            : name
        }
        data-testid="tab"
        data-session={sessionId}
        data-active={active ? "true" : "false"}
        onClick={() => openSession(sessionId, group.id)}
        onAuxClick={(event) => {
          if (event.button === 1) {
            event.preventDefault();
            close();
          }
        }}
        onMouseDown={(event) => {
          if (event.button === 1) event.preventDefault();
        }}
        onKeyDown={onKeyDown}
        onContextMenu={onContextMenu}
        onDragStart={(event) => startSessionDrag(event, sessionId)}
        onDragEnd={() => useDrag.getState().end()}
        className={`group/tab relative flex max-w-52 min-w-24 shrink-0 cursor-pointer select-none items-center gap-1.5 border-r border-line pl-2.5 pr-1 text-xs outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-accent ${
          active ? "bg-canvas text-ink" : "text-ink-muted hover:bg-hover/60 hover:text-ink"
        }`}
      >
        {active ? <span className="absolute inset-x-0 top-0 h-px bg-accent/70" aria-hidden="true" /> : null}
        {dropBefore ? (
          <span className="absolute inset-y-1 left-0 w-0.5 rounded bg-accent" aria-hidden="true" />
        ) : null}
        {dropAfter ? (
          <span className="absolute inset-y-1 right-0 w-0.5 rounded bg-accent" aria-hidden="true" />
        ) : null}
        {session ? <StatusDot status={session.status} /> : null}
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {session?.unread ? (
          <span
            className="size-1.5 shrink-0 rounded-full bg-info"
            role="img"
            aria-label="New output"
            title="New output since it was last on screen"
            data-testid="unread"
          />
        ) : null}
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Close tab ${name} (the session keeps running)`}
          title="Close tab (the session keeps running)"
          onClick={(event) => {
            event.stopPropagation();
            close();
          }}
          className={`flex size-5 shrink-0 items-center justify-center rounded text-ink-faint hover:bg-hover hover:text-ink ${
            active ? "" : "opacity-0 group-hover/tab:opacity-100"
          }`}
        >
          <X size={12} />
        </button>
      </div>
      {menu ? (
        <ContextMenu label={`${name} tab actions`} items={items} at={menu} onClose={() => setMenu(null)} />
      ) : null}
    </>
  );
}

function zoneAt(event: DragEvent<HTMLDivElement>): Side | "center" {
  const rect = event.currentTarget.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width;
  const y = (event.clientY - rect.top) / rect.height;
  const edges: [Side, number][] = [
    ["left", x],
    ["right", 1 - x],
    ["up", y],
    ["down", 1 - y],
  ];
  const [side, distance] = edges.reduce((best, edge) => (edge[1] < best[1] ? edge : best));
  return distance < 0.22 ? side : "center";
}

const ZONE_STYLE: Record<Side | "center", string> = {
  center: "inset-2",
  left: "inset-y-2 left-2 w-[calc(50%-0.5rem)]",
  right: "inset-y-2 right-2 w-[calc(50%-0.5rem)]",
  up: "inset-x-2 top-2 h-[calc(50%-0.5rem)]",
  down: "inset-x-2 bottom-2 h-[calc(50%-0.5rem)]",
};

function DropZones({ group }: { group: GroupNode }) {
  const dragging = useDrag((state) => state.session);
  const openSession = useApp((state) => state.openSession);
  const placeSession = useApp((state) => state.placeSession);
  const [zone, setZone] = useState<Side | "center" | null>(null);
  if (!dragging) return null;
  return (
    <div
      className="absolute inset-0 z-30"
      data-testid="drop-zones"
      onDragOver={(event) => {
        if (!draggedSession(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setZone(zoneAt(event));
      }}
      onDragLeave={() => setZone(null)}
      onDrop={(event) => {
        const id = draggedSession(event);
        const target = zoneAt(event);
        setZone(null);
        useDrag.getState().end();
        if (!id) return;
        event.preventDefault();
        if (target === "center") openSession(id, group.id);
        else placeSession(id, group.id, target);
      }}
    >
      {zone ? (
        <div
          className={`pointer-events-none absolute rounded-md border border-accent/60 bg-accent/10 ${ZONE_STYLE[zone]}`}
        />
      ) : null}
    </div>
  );
}

function EmptyGroup({ group, index, count }: { group: GroupNode; index: number; count: number }) {
  const sessions = useApp((state) => state.sessions);
  const layout = useApp((state) => state.workspace.layout);
  const recent = useApp((state) => state.workspace.recent_sessions);
  const openSession = useApp((state) => state.openSession);
  const changeLayout = useApp((state) => state.changeLayout);
  const selectedProject = useApp((state) => state.workspace.selected_project);
  const open = new Set(openSessions(layout));
  const rank = (session: Session) => {
    const position = recent.indexOf(session.id);
    return position === -1 ? recent.length : position;
  };
  const available = Object.values(sessions)
    .filter((session) => !open.has(session.id))
    .sort(
      (a, b) =>
        Number(isActive(b.status)) - Number(isActive(a.status)) ||
        rank(a) - rank(b) ||
        b.updated_at - a.updated_at,
    )
    .slice(0, 5);

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
      <div className="max-w-xs">
        <p className="text-sm font-medium text-ink">Nothing open in group {index + 1}</p>
        <p className="mt-1 text-xs leading-5 text-ink-faint">
          Pick a session from the sidebar, drag one here or start a new one. Sessions keep running when you
          close their tab.
        </p>
      </div>
      {available.length > 0 ? (
        <ul className="flex w-full max-w-xs flex-col gap-1">
          {available.map((session) => (
            <li key={session.id}>
              <button
                type="button"
                onClick={() => openSession(session.id, group.id)}
                className="flex w-full items-center gap-2 rounded-md border border-line bg-surface px-3 py-1.5 text-left text-xs hover:border-line-strong hover:bg-hover"
              >
                <span className="flex-1 truncate text-ink">{session.name}</span>
                <StatusBadge status={session.status} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex gap-2">
        <Button
          size="sm"
          icon={<Plus size={14} />}
          onClick={() => {
            changeLayout((current) => focusGroup(current, group.id));
            openDialog({ kind: "new-session", projectId: selectedProject });
          }}
        >
          New session
        </Button>
        {count > 1 ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => changeLayout((current) => closeGroup(current, group.id))}
          >
            Close group
          </Button>
        ) : null}
      </div>
    </div>
  );
}
