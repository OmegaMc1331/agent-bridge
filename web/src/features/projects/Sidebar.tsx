import {
  ChevronRight,
  Copy,
  FolderGit2,
  FolderInput,
  GitBranch,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Settings,
  Square,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useMemo } from "react";

import { type Project, type Session, isActive } from "../../api/types";
import { IconButton } from "../../components/Button";
import { Menu } from "../../components/Menu";
import { useApp } from "../../stores/app";
import { openDialog } from "../../stores/dialogs";
import { sessionActions } from "../sessions/actions";
import { STATUS_LABELS, StatusDot } from "../sessions/status";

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

export function Sidebar() {
  const projects = useApp((state) => state.projects);
  const sessions = useApp((state) => state.sessions);
  const status = useApp((state) => state.status);
  const connected = useApp((state) => state.connected);
  const workspace = useApp((state) => state.workspace);

  const byProject = useMemo(() => {
    const groups = new Map<string, Session[]>();
    for (const session of Object.values(sessions)) {
      const list = groups.get(session.project_id) ?? [];
      list.push(session);
      groups.set(session.project_id, list);
    }
    for (const list of groups.values()) list.sort((a, b) => a.created_at - b.created_at);
    return groups;
  }, [sessions]);

  const sortedProjects = useMemo(
    () => [...projects].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
    [projects],
  );
  const gitMissing = status !== null && !status.git.available;

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-surface" aria-label="Projects">
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line px-3.5">
        <Logo />
        <span className="text-[14px] font-semibold tracking-tight">Agent Bridge</span>
      </div>

      <div className="flex items-center justify-between px-3.5 pb-1 pt-3">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-faint">Projects</h2>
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

      {gitMissing ? (
        <div className="mx-3 mb-2 rounded-md border border-warn/30 bg-warn/8 px-2.5 py-2 text-xs text-ink-muted">
          <span className="font-medium text-warn">Git was not found.</span> Install Git and restart Agent
          Bridge to import or clone projects.
        </div>
      ) : null}

      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {sortedProjects.length === 0 ? (
          <p className="px-2 py-3 text-xs leading-5 text-ink-faint">
            No projects yet. Import a Git repository from this computer or clone one to get started.
          </p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {sortedProjects.map((project) => (
              <ProjectItem
                key={project.id}
                project={project}
                sessions={byProject.get(project.id) ?? []}
                collapsed={workspace.collapsed_projects.includes(project.id)}
                selectedSession={workspace.selected_session}
                visibleSessions={workspace.panes}
              />
            ))}
          </ul>
        )}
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

interface ProjectItemProps {
  project: Project;
  sessions: Session[];
  collapsed: boolean;
  selectedSession: string | null;
  visibleSessions: (string | null)[];
}

function ProjectItem({ project, sessions, collapsed, selectedSession, visibleSessions }: ProjectItemProps) {
  const toggle = useApp((state) => state.toggleProject);
  const problem = project.git.available ? null : project.git.error;
  const running = sessions.filter((session) => isActive(session.status)).length;

  return (
    <li>
      <div className="group flex h-8 items-center gap-1 rounded-md pl-1 pr-0.5 hover:bg-hover/70">
        <button
          type="button"
          onClick={() => toggle(project.id)}
          aria-expanded={!collapsed}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded py-1 text-left focus-visible:outline-2 focus-visible:outline-accent"
          title={project.path}
        >
          <ChevronRight
            size={14}
            className={`shrink-0 text-ink-faint transition-transform ${collapsed ? "" : "rotate-90"}`}
          />
          <span className="truncate text-[13px] font-medium text-ink">{project.name}</span>
          {running > 0 ? (
            <span className="ml-0.5 shrink-0 rounded bg-accent/12 px-1 text-[10px] font-semibold text-accent">
              {running}
            </span>
          ) : null}
        </button>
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
        <IconButton
          label={`New session in ${project.name}`}
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          onClick={() => openDialog({ kind: "new-session", projectId: project.id })}
        >
          <Plus size={14} />
        </IconButton>
        <Menu
          label={`${project.name} actions`}
          trigger={<MoreHorizontal size={14} />}
          triggerClassName="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
          items={[
            {
              label: "New session",
              icon: <Play size={14} />,
              onSelect: () => openDialog({ kind: "new-session", projectId: project.id }),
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
          ]}
        />
      </div>
      {collapsed ? null : (
        <ul className="mb-1 flex flex-col">
          {sessions.length === 0 ? (
            <li className="py-1 pl-7 pr-2">
              <button
                type="button"
                onClick={() => openDialog({ kind: "new-session", projectId: project.id })}
                className="text-xs text-ink-faint hover:text-accent"
              >
                Start a session
              </button>
            </li>
          ) : (
            sessions.map((session) => (
              <SessionItem
                key={session.id}
                session={session}
                selected={selectedSession === session.id}
                visible={visibleSessions.includes(session.id)}
              />
            ))
          )}
        </ul>
      )}
    </li>
  );
}

function SessionItem({
  session,
  selected,
  visible,
}: {
  session: Session;
  selected: boolean;
  visible: boolean;
}) {
  const openSession = useApp((state) => state.openSession);
  const active = isActive(session.status);
  return (
    <li>
      <div
        className={`group flex h-7.5 items-center gap-1 rounded-md pl-6 pr-0.5 ${
          selected ? "bg-hover" : "hover:bg-hover/60"
        }`}
      >
        <button
          type="button"
          onClick={() => openSession(session.id)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded py-1 text-left focus-visible:outline-2 focus-visible:outline-accent"
          title={`${session.name} · ${STATUS_LABELS[session.status]}`}
          aria-current={selected ? "true" : undefined}
          data-testid="session-item"
          data-status={session.status}
        >
          <StatusDot status={session.status} />
          <span className={`truncate text-[13px] ${selected || visible ? "text-ink" : "text-ink-muted"}`}>
            {session.name}
          </span>
          <span className="ml-auto shrink-0 truncate pl-1 text-[11px] text-ink-faint">
            {session.launch_configuration.profile_name}
          </span>
        </button>
        <Menu
          label={`${session.name} actions`}
          trigger={<MoreHorizontal size={14} />}
          triggerClassName="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
          items={[
            { label: "Open", icon: <Play size={14} />, onSelect: () => openSession(session.id) },
            { label: "Rename", icon: <Pencil size={14} />, onSelect: () => sessionActions.rename(session) },
            active
              ? { label: "Stop", icon: <Square size={13} />, onSelect: () => sessionActions.stop(session) }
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
              disabled: active,
              hint: active ? "Stop first" : undefined,
              onSelect: () => sessionActions.remove(session),
            },
          ]}
        />
      </div>
    </li>
  );
}
