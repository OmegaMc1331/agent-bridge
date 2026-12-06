import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FolderGit2,
  FolderInput,
  FolderTree,
  GitBranch,
  GitFork,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Square,
  Star,
  StarOff,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { type DragEvent, type ReactNode, forwardRef, useEffect, useMemo, useRef, useState } from "react";

import { type Project, type Session, type Worktree, isActive } from "../../api/types";
import { IconButton } from "../../components/Button";
import { Menu, type MenuEntry } from "../../components/Menu";
import { useApp } from "../../stores/app";
import { openDialog } from "../../stores/dialogs";
import { startSessionDrag, useDrag } from "../../stores/drag";
import { branchLabel, useGit, worktreeLabel } from "../../stores/git";
import { focusedGroup, openSessions, visibleSessions } from "../../stores/layout";
import { worktreeActions } from "../git/actions";
import { useWorktreeList } from "../git/hooks";
import { openPanelFor } from "../git/target";
import { REMOVED_GROUP, type WorktreeGroup, groupByWorktree } from "../git/tree";
import { sessionActions } from "../sessions/actions";
import { STATUS_LABELS, StatusDot } from "../sessions/status";

const PROJECT_DRAG_TYPE = "application/x-agent-bridge-project";
const RECENT_SHOWN = 5;

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="#151920" stroke="#2a3039" />
      <path
        d="M8 11.5 13 16l-5 4.5"
        fill="none"
        stroke="#6fd3a0"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M16 21h8" stroke="#e4e7eb" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

function copyPath(path: string) {
  navigator.clipboard
    ?.writeText(path)
    .then(() => useApp.getState().notify("Path copied to the clipboard.", "success"))
    .catch(() => useApp.getState().notify(path, "info"));
}

export function moved<T>(items: T[], item: T, index: number): T[] {
  const from = items.indexOf(item);
  if (from === -1) return items;
  const rest = items.filter((candidate) => candidate !== item);
  const at = Math.max(0, Math.min(index > from ? index - 1 : index, rest.length));
  rest.splice(at, 0, item);
  return rest;
}

export function matches(query: string, ...values: string[]): boolean {
  const needle = query.trim().toLocaleLowerCase();
  return needle === "" || values.some((value) => value.toLocaleLowerCase().includes(needle));
}

export const SidebarSearch = forwardRef<
  HTMLInputElement,
  { value: string; onChange: (value: string) => void }
>(function SidebarSearch({ value, onChange }, ref) {
  return (
    <div className="relative mx-3 mb-1 mt-3">
      <Search
        size={13}
        className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-ink-faint"
      />
      <input
        ref={ref}
        type="search"
        aria-label="Search projects and sessions"
        placeholder="Search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.preventDefault();
            event.stopPropagation();
            onChange("");
          }
        }}
        className="h-7 w-full rounded-md border border-line bg-canvas pl-7 pr-7 text-xs text-ink placeholder:text-ink-faint focus:border-line-strong focus:outline-none focus:ring-2 focus:ring-accent/30 [&::-webkit-search-cancel-button]:hidden"
      />
      {value ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange("")}
          className="absolute right-1 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-ink-faint hover:text-ink"
        >
          <X size={12} />
        </button>
      ) : null}
    </div>
  );
});

let focusSearch: () => void = () => undefined;

export function focusSidebarSearch(): void {
  focusSearch();
}

export function Sidebar() {
  const projects = useApp((state) => state.projects);
  const sessions = useApp((state) => state.sessions);
  const status = useApp((state) => state.status);
  const connected = useApp((state) => state.connected);
  const workspace = useApp((state) => state.workspace);
  const reorderProjects = useApp((state) => state.reorderProjects);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    focusSearch = () => searchRef.current?.focus();
    return () => {
      focusSearch = () => undefined;
    };
  }, []);
  const searching = query.trim() !== "";

  const byProject = useMemo(() => {
    const groups = new Map<string, Session[]>();
    for (const session of Object.values(sessions)) {
      const list = groups.get(session.project_id) ?? [];
      list.push(session);
      groups.set(session.project_id, list);
    }
    for (const list of groups.values())
      list.sort((a, b) => a.position - b.position || a.created_at - b.created_at);
    return groups;
  }, [sessions]);

  const ordered = useMemo(
    () => [...projects].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name)),
    [projects],
  );
  const favorites = ordered.filter((project) => project.favorite);
  const others = ordered.filter((project) => !project.favorite);
  const current = focusedGroup(workspace.layout).active;
  const shown = new Set(visibleSessions(workspace.layout));
  const open = new Set(openSessions(workspace.layout));
  const recent = workspace.recent_sessions
    .map((id) => sessions[id])
    .filter((session): session is Session => session !== undefined)
    .slice(0, RECENT_SHOWN);
  const gitMissing = status !== null && !status.git.available;

  const filter = (project: Project) => {
    const list = byProject.get(project.id) ?? [];
    if (!searching || matches(query, project.name)) return { project, sessions: list };
    const hits = list.filter((session) =>
      matches(query, session.name, session.launch_configuration.profile_name),
    );
    return hits.length > 0 ? { project, sessions: hits } : null;
  };
  const sections = [
    { title: "Favorites", items: favorites, all: favorites },
    { title: "Projects", items: others, all: others },
  ]
    .map((section) => ({
      ...section,
      items: section.items
        .map(filter)
        .filter((item): item is { project: Project; sessions: Session[] } => item !== null),
    }))
    .filter(
      (section) =>
        section.items.length > 0 || (section.title === "Projects" && !searching && favorites.length === 0),
    );

  const reorderWithin = (section: Project[], project: Project, index: number) => {
    const next = moved(section, project, index);
    const ids = (project.favorite ? [...next, ...others] : [...favorites, ...next]).map((item) => item.id);
    void reorderProjects(ids);
  };

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-surface" aria-label="Projects">
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line px-3.5">
        <Logo />
        <span className="flex-1 text-[14px] font-semibold tracking-tight">Agent Bridge</span>
        <Menu
          label="Add project"
          trigger={<Plus size={15} />}
          items={[
            {
              label: "Import local repository",
              icon: <FolderInput size={14} />,
              onSelect: () => openDialog({ kind: "import-project" }),
              disabled: gitMissing,
            },
            {
              label: "Clone repository",
              icon: <FolderGit2 size={14} />,
              onSelect: () => openDialog({ kind: "clone-project" }),
              disabled: gitMissing,
            },
          ]}
        />
      </div>

      {projects.length > 0 ? <SidebarSearch ref={searchRef} value={query} onChange={setQuery} /> : null}

      {gitMissing ? (
        <div className="mx-3 my-2 rounded-md border border-warn/30 bg-warn/8 px-2.5 py-2 text-xs text-ink-muted">
          <span className="font-medium text-warn">Git was not found.</span> Install Git and restart Agent
          Bridge to import or clone projects.
        </div>
      ) : null}

      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" aria-label="Projects and sessions">
        {projects.length === 0 ? (
          <p className="px-2 py-3 text-xs leading-5 text-ink-faint">
            No projects yet. Import a Git repository from this computer or clone one to get started.
          </p>
        ) : null}
        {!searching && recent.length > 0 ? (
          <section aria-label="Recent sessions" className="mb-1">
            <SectionTitle icon={<Clock size={11} />}>Recent</SectionTitle>
            <ul className="flex flex-col">
              {recent.map((session) => (
                <RecentItem
                  key={session.id}
                  session={session}
                  project={projects.find((project) => project.id === session.project_id)}
                  selected={current === session.id}
                />
              ))}
            </ul>
          </section>
        ) : null}
        {searching && sections.every((section) => section.items.length === 0) ? (
          <p className="px-2 py-3 text-xs text-ink-faint" role="status">
            Nothing matches “{query.trim()}”.
          </p>
        ) : null}
        {sections.map((section) => (
          <section key={section.title} aria-label={section.title} className="mb-1">
            <SectionTitle icon={section.title === "Favorites" ? <Star size={11} /> : null}>
              {section.title}
            </SectionTitle>
            <ul className="flex flex-col gap-0.5">
              {section.items.map(({ project, sessions: list }) => (
                <ProjectItem
                  key={project.id}
                  project={project}
                  sessions={list}
                  total={byProject.get(project.id)?.length ?? 0}
                  collapsed={!searching && workspace.collapsed_projects.includes(project.id)}
                  searching={searching}
                  current={current}
                  shown={shown}
                  open={open}
                  index={section.all.indexOf(project)}
                  count={section.all.length}
                  onReorder={(index) => reorderWithin(section.all, project, index)}
                />
              ))}
            </ul>
          </section>
        ))}
      </nav>

      <div className="flex h-11 shrink-0 items-center gap-2 border-t border-line px-3">
        <span
          className={`size-2 rounded-full ${connected ? "bg-accent" : "animate-pulse bg-warn"}`}
          aria-hidden="true"
        />
        <span className="flex-1 truncate text-xs text-ink-faint" data-testid="connection-state">
          {connected ? `Connected${status ? ` · v${status.version}` : ""}` : "Reconnecting…"}
        </span>
        <IconButton label="Settings" onClick={() => openDialog({ kind: "settings", tab: "terminal" })}>
          <Settings size={15} />
        </IconButton>
      </div>
    </aside>
  );
}

function SectionTitle({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <h2 className="flex items-center gap-1.5 px-2 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-faint">
      {icon}
      {children}
    </h2>
  );
}

function UnreadDot({ unread }: { unread: boolean }) {
  if (!unread) return null;
  return (
    <span
      className="size-1.5 shrink-0 rounded-full bg-info"
      role="img"
      aria-label="New output"
      title="New output since it was last on screen"
      data-testid="unread"
    />
  );
}

function RecentItem({
  session,
  project,
  selected,
}: {
  session: Session;
  project?: Project;
  selected: boolean;
}) {
  const openSession = useApp((state) => state.openSession);
  return (
    <li>
      <button
        type="button"
        draggable
        onDragStart={(event) => startSessionDrag(event, session.id)}
        onDragEnd={() => useDrag.getState().end()}
        onClick={() => openSession(session.id)}
        title={`${session.name} · ${project?.name ?? ""} · ${STATUS_LABELS[session.status]}`}
        data-testid="recent-session"
        className={`flex h-7 w-full items-center gap-2 rounded-md px-2 text-left focus-visible:outline-2 focus-visible:outline-accent ${
          selected ? "bg-hover" : "hover:bg-hover/60"
        }`}
      >
        <StatusDot status={session.status} />
        <span className="min-w-0 truncate text-[13px] text-ink-muted">{session.name}</span>
        <UnreadDot unread={session.unread} />
        <span className="ml-auto min-w-0 shrink truncate pl-1 text-[11px] text-ink-faint">
          {project?.name}
        </span>
      </button>
    </li>
  );
}

interface ProjectItemProps {
  project: Project;
  sessions: Session[];
  total: number;
  collapsed: boolean;
  searching: boolean;
  current: string | null;
  shown: ReadonlySet<string>;
  open: ReadonlySet<string>;
  index: number;
  count: number;
  onReorder: (index: number) => void;
}

function RowActions({ tint, children }: { tint: string; children: ReactNode }) {
  return (
    <div className="absolute inset-y-0 right-0 flex rounded-r-md bg-surface opacity-0 group-hover:opacity-100 focus-within:opacity-100 has-aria-expanded:opacity-100">
      <div className={`flex items-center gap-0.5 rounded-r-md pl-1 pr-0.5 ${tint}`}>{children}</div>
    </div>
  );
}

function ProjectItem({
  project,
  sessions,
  total,
  collapsed,
  searching,
  current,
  shown,
  open,
  index,
  count,
  onReorder,
}: ProjectItemProps) {
  const toggle = useApp((state) => state.toggleProject);
  const setFavorite = useApp((state) => state.setFavorite);
  const reorderSessions = useApp((state) => state.reorderSessions);
  const worktreesSupported = useApp((state) => state.status?.git.worktrees ?? false);
  const list = useWorktreeList(worktreesSupported && !collapsed && project.git.available ? project.id : null);
  const collapsedWorktrees = useGit((state) => state.collapsed);
  const toggleWorktree = useGit((state) => state.toggleWorktree);
  const tree = groupByWorktree(sessions, list.data);
  const groups = tree.groups.filter((group) => !searching || group.sessions.length > 0);
  const groupClosed = (group: WorktreeGroup) =>
    tree.grouped && !searching && collapsedWorktrees.includes(group.key);
  const order = tree.grouped ? tree.groups.flatMap((group) => group.sessions) : sessions;
  const shownSessions = tree.grouped
    ? groups.flatMap((group) => (groupClosed(group) ? [] : group.sessions))
    : sessions;
  const reorderTo = (id: string, visibleIndex: number) => {
    const ids = order.map((session) => session.id);
    const target = shownSessions[visibleIndex];
    const last = shownSessions[shownSessions.length - 1];
    const index = target ? ids.indexOf(target.id) : last ? ids.indexOf(last.id) + 1 : ids.length;
    void reorderSessions(project.id, moved(ids, id, index));
  };
  const [dropEdge, setDropEdge] = useState<"before" | "after" | null>(null);
  const [sessionDrop, setSessionDrop] = useState<number | null>(null);
  const problem = project.git.available ? null : project.git.error;
  const running = sessions.filter((session) => isActive(session.status)).length;
  const unread = collapsed && sessions.some((session) => session.unread);

  const projectDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(PROJECT_DRAG_TYPE) || searching) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
  };

  const draggedHere = () => {
    const id = useDrag.getState().session;
    return id !== null && sessions.some((session) => session.id === id) && !searching ? id : null;
  };

  const sessionIndexAt = (event: DragEvent<HTMLUListElement>) => {
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-testid=session-item]")];
    const position = items.findIndex((item) => {
      const rect = item.getBoundingClientRect();
      return event.clientY < rect.top + rect.height / 2;
    });
    return position === -1 ? items.length : position;
  };

  const menu: MenuEntry[] = [
    {
      label: "New session",
      icon: <Play size={14} />,
      onSelect: () => openDialog({ kind: "new-session", projectId: project.id }),
    },
    ...(worktreesSupported && project.git.available
      ? ([
          {
            label: "New working tree…",
            icon: <GitFork size={14} />,
            onSelect: () => openDialog({ kind: "create-worktree", projectId: project.id }),
          },
          {
            label: "Show in the Git panel",
            icon: <FolderTree size={14} />,
            onSelect: () => openPanelFor({ projectId: project.id, worktreeId: null }),
          },
        ] satisfies MenuEntry[])
      : []),
    {
      label: project.favorite ? "Remove from favorites" : "Add to favorites",
      icon: project.favorite ? <StarOff size={14} /> : <Star size={14} />,
      onSelect: () => void setFavorite(project.id, !project.favorite),
    },
    {
      label: "Move up",
      icon: <ArrowUp size={14} />,
      disabled: index <= 0,
      onSelect: () => onReorder(index - 1),
    },
    {
      label: "Move down",
      icon: <ArrowDown size={14} />,
      disabled: index >= count - 1,
      onSelect: () => onReorder(index + 2),
    },
    {
      label: "Rename",
      icon: <Pencil size={14} />,
      onSelect: () => openDialog({ kind: "rename-project", project }),
    },
    { label: "Copy path", icon: <Copy size={14} />, onSelect: () => copyPath(project.path) },
    "separator",
    {
      label: "Remove from Agent Bridge",
      icon: <Trash2 size={14} />,
      danger: true,
      onSelect: () => openDialog({ kind: "remove-project", project }),
    },
  ];

  return (
    <li data-testid="project-item" data-project={project.id}>
      <div
        className={`group relative flex h-8 items-center gap-1 rounded-md pl-1 pr-0.5 hover:bg-hover/70 ${
          dropEdge === "before"
            ? "before:absolute before:inset-x-1 before:-top-px before:h-0.5 before:rounded before:bg-accent"
            : dropEdge === "after"
              ? "after:absolute after:inset-x-1 after:-bottom-px after:h-0.5 after:rounded after:bg-accent"
              : ""
        }`}
        draggable={!searching}
        onDragStart={(event) => {
          if ((event.target as HTMLElement).closest("[data-testid=session-item]")) return;
          event.dataTransfer.setData(PROJECT_DRAG_TYPE, project.id);
          event.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(event) => {
          const edge = projectDrop(event);
          if (!edge) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDropEdge(edge);
        }}
        onDragLeave={() => setDropEdge(null)}
        onDrop={(event) => {
          const edge = projectDrop(event);
          setDropEdge(null);
          const id = event.dataTransfer.getData(PROJECT_DRAG_TYPE);
          if (!edge || !id || id === project.id) return;
          event.preventDefault();
          const source = useApp.getState().projects.find((candidate) => candidate.id === id);
          if (!source || source.favorite !== project.favorite) {
            useApp
              .getState()
              .notify(
                "Use “Add to favorites” or “Remove from favorites” to move a project between the lists.",
              );
            return;
          }
          const all = useApp
            .getState()
            .projects.filter((candidate) => candidate.favorite === project.favorite)
            .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
          const target = all.findIndex((candidate) => candidate.id === project.id);
          const next = moved(all, source, edge === "before" ? target : target + 1);
          const rest = useApp
            .getState()
            .projects.filter((candidate) => candidate.favorite !== project.favorite)
            .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
          const ids = (project.favorite ? [...next, ...rest] : [...rest, ...next]).map((item) => item.id);
          void useApp.getState().reorderProjects(ids);
        }}
      >
        <button
          type="button"
          onClick={() => toggle(project.id)}
          aria-expanded={!collapsed}
          disabled={searching}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded py-1 text-left focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-default"
          title={project.path}
        >
          <ChevronRight
            size={14}
            className={`shrink-0 text-ink-faint transition-transform ${collapsed ? "" : "rotate-90"}`}
          />
          <span className="truncate text-[13px] font-medium text-ink">{project.name}</span>
          {project.favorite ? <Star size={11} className="shrink-0 text-warn" aria-label="Favorite" /> : null}
          {running > 0 ? (
            <span className="ml-0.5 shrink-0 rounded bg-accent/12 px-1 text-[10px] font-semibold text-accent">
              {running}
            </span>
          ) : null}
        </button>
        <UnreadDot unread={unread} />
        {problem ? (
          <span title={problem} className="shrink-0 text-warn" aria-label={`Problem: ${problem}`}>
            <TriangleAlert size={13} />
          </span>
        ) : project.git.branch || project.git.head ? (
          <span
            className="flex max-w-20 shrink-0 items-center gap-1 truncate text-[11px] text-ink-faint"
            title={
              project.git.detached ? `Detached at ${project.git.head ?? ""}` : `Branch ${project.git.branch}`
            }
          >
            <GitBranch size={11} className="shrink-0" />
            <span className="truncate">{project.git.branch ?? project.git.head}</span>
          </span>
        ) : null}
        <RowActions tint="bg-hover/70">
          <IconButton
            label={`New session in ${project.name}`}
            onClick={() => openDialog({ kind: "new-session", projectId: project.id })}
          >
            <Plus size={14} />
          </IconButton>
          <Menu label={`${project.name} actions`} trigger={<MoreHorizontal size={14} />} items={menu} />
        </RowActions>
      </div>
      {collapsed ? null : (
        <ul
          className="mb-1 flex flex-col"
          onDragOver={(event) => {
            if (!draggedHere()) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setSessionDrop(sessionIndexAt(event));
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSessionDrop(null);
          }}
          onDrop={(event) => {
            const id = draggedHere();
            const at = sessionIndexAt(event);
            setSessionDrop(null);
            if (!id) return;
            event.preventDefault();
            useDrag.getState().end();
            reorderTo(id, at);
          }}
        >
          {sessions.length === 0 && !tree.grouped ? (
            <li className="py-1 pl-7 pr-2">
              <button
                type="button"
                onClick={() => openDialog({ kind: "new-session", projectId: project.id })}
                className="text-xs text-ink-faint hover:text-accent"
              >
                {total === 0 ? "Start a session" : "No matching sessions"}
              </button>
            </li>
          ) : (
            groups.map((group) => {
              const closed = groupClosed(group);
              const rows = closed
                ? []
                : group.sessions.map((session, position) => {
                    const visibleIndex = shownSessions.indexOf(session);
                    return (
                      <SessionItem
                        key={session.id}
                        session={session}
                        nested={tree.grouped}
                        selected={current === session.id}
                        visible={shown.has(session.id)}
                        open={open.has(session.id)}
                        dropBefore={sessionDrop === visibleIndex}
                        dropAfter={
                          sessionDrop === shownSessions.length && visibleIndex === shownSessions.length - 1
                        }
                        onMove={
                          searching
                            ? null
                            : (to) => {
                                const ids = order.map((item) => item.id);
                                const neighbour = to < position ? group.sessions[to] : group.sessions[to - 1];
                                if (!neighbour) return;
                                const index = ids.indexOf(neighbour.id) + (to < position ? 0 : 1);
                                void reorderSessions(project.id, moved(ids, session.id, index));
                              }
                        }
                        position={position}
                        count={group.sessions.length}
                      />
                    );
                  });
              if (!tree.grouped) return rows;
              return [
                <WorktreeRow
                  key={`worktree-${group.key}`}
                  group={group}
                  projectId={project.id}
                  collapsed={closed}
                  onToggle={() => toggleWorktree(group.key)}
                />,
                ...rows,
              ];
            })
          )}
        </ul>
      )}
    </li>
  );
}

function WorktreeRow({
  group,
  projectId,
  collapsed,
  onToggle,
}: {
  group: WorktreeGroup;
  projectId: string;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const worktree: Worktree | null = group.worktree;
  const running = group.sessions.filter((session) => isActive(session.status)).length;
  const unread = collapsed && group.sessions.some((session) => session.unread);
  const label = worktree
    ? worktreeLabel(worktree)
    : group.key === REMOVED_GROUP
      ? "Removed working trees"
      : "Project folder";
  const problem =
    worktree && worktree.state !== "available"
      ? worktree.state === "missing"
        ? "The folder of this working tree is missing."
        : "Git does not list this working tree."
      : null;
  return (
    <li data-testid="worktree-item" data-worktree={group.key}>
      <div className="group relative flex h-7 items-center gap-1 rounded-md pl-4 pr-0.5 hover:bg-hover/60">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded py-0.5 text-left focus-visible:outline-2 focus-visible:outline-accent"
          title={worktree ? `${label} · ${branchLabel(worktree)}\n${worktree.path}` : label}
        >
          <ChevronRight
            size={12}
            className={`shrink-0 text-ink-faint transition-transform ${collapsed ? "" : "rotate-90"}`}
          />
          <span className={`truncate text-[12px] ${worktree ? "text-ink-muted" : "italic text-ink-faint"}`}>
            {label}
          </span>
          {worktree ? (
            <span className="flex min-w-0 shrink items-center gap-0.5 text-[11px] text-ink-faint">
              <GitBranch size={10} className="shrink-0" />
              <span className="truncate">{branchLabel(worktree)}</span>
            </span>
          ) : null}
          {running > 0 ? (
            <span className="ml-0.5 shrink-0 rounded bg-accent/12 px-1 text-[10px] font-semibold text-accent">
              {running}
            </span>
          ) : null}
        </button>
        <UnreadDot unread={unread} />
        {problem ? (
          <span title={problem} className="shrink-0 text-warn" aria-label={`Problem: ${problem}`}>
            <TriangleAlert size={12} />
          </span>
        ) : null}
        {worktree ? (
          <RowActions tint="bg-hover/60">
            <IconButton
              label={`New session in ${label}`}
              disabled={worktree.state !== "available"}
              onClick={() => openDialog({ kind: "new-session", projectId, worktreeId: worktree.id })}
            >
              <Plus size={13} />
            </IconButton>
            <Menu
              label={`${label} actions`}
              trigger={<MoreHorizontal size={14} />}
              items={worktreeActions(worktree)}
            />
          </RowActions>
        ) : null}
      </div>
      {!collapsed && group.sessions.length === 0 && worktree ? (
        <p className="py-0.5 pl-10 text-[11px] text-ink-faint">No sessions</p>
      ) : null}
    </li>
  );
}

interface SessionItemProps {
  nested?: boolean;
  session: Session;
  selected: boolean;
  visible: boolean;
  open: boolean;
  dropBefore: boolean;
  dropAfter: boolean;
  onMove: ((to: number) => void) | null;
  position: number;
  count: number;
}

function SessionItem({
  nested = false,
  session,
  selected,
  visible,
  open,
  dropBefore,
  dropAfter,
  onMove,
  position,
  count,
}: SessionItemProps) {
  const openSession = useApp((state) => state.openSession);
  const worktreesSupported = useApp((state) => state.status?.git.worktrees ?? false);
  const active = isActive(session.status);
  const items: MenuEntry[] = [
    { label: "Open", icon: <Play size={14} />, onSelect: () => openSession(session.id) },
    { label: "Rename", icon: <Pencil size={14} />, onSelect: () => sessionActions.rename(session) },
    { label: "Export output…", icon: <Download size={14} />, onSelect: () => sessionActions.export(session) },
    {
      label: "Move up",
      icon: <ArrowUp size={14} />,
      disabled: !onMove || position === 0,
      onSelect: () => onMove?.(position - 1),
    },
    {
      label: "Move down",
      icon: <ArrowDown size={14} />,
      disabled: !onMove || position >= count - 1,
      onSelect: () => onMove?.(position + 2),
    },
    active
      ? { label: "Stop", icon: <Square size={13} />, onSelect: () => sessionActions.stop(session) }
      : { label: "Restart", icon: <RotateCcw size={14} />, onSelect: () => sessionActions.restart(session) },
    ...(worktreesSupported
      ? ([
          {
            label: "Restart in a working tree…",
            icon: <GitFork size={14} />,
            disabled: active,
            hint: active ? "Stop first" : undefined,
            onSelect: () => openDialog({ kind: "restart-in-worktree", session }),
          },
        ] satisfies MenuEntry[])
      : []),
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
  return (
    <li className="relative">
      {dropBefore ? (
        <span className="absolute inset-x-6 -top-px h-0.5 rounded bg-accent" aria-hidden="true" />
      ) : null}
      {dropAfter ? (
        <span className="absolute inset-x-6 -bottom-px h-0.5 rounded bg-accent" aria-hidden="true" />
      ) : null}
      <div
        className={`group relative flex h-7.5 items-center gap-1 rounded-md ${nested ? "pl-9" : "pl-6"} pr-0.5 ${
          selected ? "bg-hover" : "hover:bg-hover/60"
        }`}
      >
        <button
          type="button"
          draggable
          onDragStart={(event) => {
            event.stopPropagation();
            startSessionDrag(event, session.id);
          }}
          onDragEnd={() => useDrag.getState().end()}
          onClick={() => openSession(session.id)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded py-1 text-left focus-visible:outline-2 focus-visible:outline-accent"
          title={`${session.name} · ${STATUS_LABELS[session.status]}`}
          aria-current={selected ? "true" : undefined}
          data-testid="session-item"
          data-session={session.id}
          data-status={session.status}
          data-open={open ? "true" : "false"}
        >
          <StatusDot status={session.status} />
          <span className={`truncate text-[13px] ${selected || visible ? "text-ink" : "text-ink-muted"}`}>
            {session.name}
          </span>
          <UnreadDot unread={session.unread} />
          <span className="ml-auto max-w-[45%] shrink-0 truncate pl-1 text-[11px] text-ink-faint">
            {session.launch_configuration.profile_name}
          </span>
        </button>
        <RowActions tint={selected ? "bg-hover" : "bg-hover/60"}>
          <Menu label={`${session.name} actions`} trigger={<MoreHorizontal size={14} />} items={items} />
        </RowActions>
      </div>
    </li>
  );
}
