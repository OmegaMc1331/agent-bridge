import type { Project, Worktree, WorktreeList } from "../../api/types";
import { useApp } from "../../stores/app";
import { type GitTab, useGit } from "../../stores/git";
import { focusedGroup } from "../../stores/layout";

export interface GitTarget {
  project: Project | null;
  list: WorktreeList | null;
  worktree: Worktree | null;
}

function homeOf(list: WorktreeList | null | undefined): Worktree | null {
  return list?.worktrees.find((worktree) => worktree.home) ?? null;
}

function inList(
  list: WorktreeList | null | undefined,
  worktreeId: string | null | undefined,
): Worktree | null {
  if (!worktreeId) return null;
  return list?.worktrees.find((worktree) => worktree.id === worktreeId) ?? null;
}

export function focusedContext(): { projectId: string | null; worktreeId: string | null } {
  const app = useApp.getState();
  const id = focusedGroup(app.workspace.layout).active;
  const session = id ? app.sessions[id] : undefined;
  if (session) return { projectId: session.project_id, worktreeId: session.worktree_id };
  const selected = app.workspace.selected_project;
  if (selected && app.projects.some((project) => project.id === selected))
    return { projectId: selected, worktreeId: null };
  const first = [...app.projects].sort((a, b) => a.position - b.position)[0];
  return { projectId: first?.id ?? null, worktreeId: null };
}

export function resolveTarget(projectId: string | null, worktreeId: string | null): GitTarget {
  const app = useApp.getState();
  const project = projectId ? (app.projects.find((candidate) => candidate.id === projectId) ?? null) : null;
  if (!project) return { project: null, list: null, worktree: null };
  const list = useGit.getState().worktrees[project.id]?.data ?? null;
  return { project, list, worktree: inList(list, worktreeId) ?? homeOf(list) };
}

export function panelTarget(): GitTarget {
  const panel = useGit.getState().panel;
  const app = useApp.getState();
  if (panel.projectId && app.projects.some((project) => project.id === panel.projectId))
    return resolveTarget(panel.projectId, panel.worktreeId);
  const context = focusedContext();
  return resolveTarget(context.projectId, context.worktreeId);
}

export function commandTarget(): GitTarget {
  if (useGit.getState().panel.open) return panelTarget();
  const context = focusedContext();
  return resolveTarget(context.projectId, context.worktreeId);
}

export function openPanelFor(
  target: { tab?: GitTab; projectId?: string | null; worktreeId?: string | null } = {},
): void {
  const git = useGit.getState();
  if (target.projectId !== undefined) {
    git.openPanel(target);
    if (target.projectId && !git.worktrees[target.projectId]) void git.loadWorktrees(target.projectId);
    return;
  }
  const context = focusedContext();
  const keep =
    git.panel.projectId !== null &&
    useApp.getState().projects.some((project) => project.id === git.panel.projectId) &&
    (context.projectId === null || context.projectId === git.panel.projectId);
  const projectId = keep ? git.panel.projectId : context.projectId;
  git.openPanel({
    tab: target.tab,
    projectId,
    worktreeId: keep ? git.panel.worktreeId : context.worktreeId,
  });
  if (projectId && !git.worktrees[projectId]) void git.loadWorktrees(projectId);
}

export function usePanelTarget(): GitTarget {
  const panel = useGit((state) => state.panel);
  const projects = useApp((state) => state.projects);
  const layout = useApp((state) => state.workspace.layout);
  const sessions = useApp((state) => state.sessions);
  const selected = useApp((state) => state.workspace.selected_project);
  const lists = useGit((state) => state.worktrees);
  let projectId =
    panel.projectId && projects.some((project) => project.id === panel.projectId) ? panel.projectId : null;
  let worktreeId = projectId ? panel.worktreeId : null;
  if (!projectId) {
    const active = focusedGroup(layout).active;
    const session = active ? sessions[active] : undefined;
    projectId =
      session?.project_id ??
      (selected && projects.some((project) => project.id === selected) ? selected : null) ??
      [...projects].sort((a, b) => a.position - b.position)[0]?.id ??
      null;
    worktreeId = session?.worktree_id ?? null;
  }
  const project = projects.find((candidate) => candidate.id === projectId) ?? null;
  const list = project ? (lists[project.id]?.data ?? null) : null;
  return { project, list, worktree: inList(list, worktreeId) ?? homeOf(list) };
}
