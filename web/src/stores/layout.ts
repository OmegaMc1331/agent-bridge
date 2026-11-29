import type { Layout, WorkspaceState } from "../api/types";
import { DEFAULT_WORKSPACE } from "../api/types";

export function paneCount(layout: Layout): number {
  return layout === "single" ? 1 : layout === "split" ? 2 : 4;
}

const clampFraction = (value: number) =>
  Number.isFinite(value) ? Math.min(0.85, Math.max(0.15, value)) : 0.5;

export function normalizeWorkspace(state: WorkspaceState, sessionIds?: ReadonlySet<string>): WorkspaceState {
  const layout: Layout = ["single", "split", "quad"].includes(state.layout) ? state.layout : "single";
  const count = paneCount(layout);
  const seen = new Set<string>();
  const panes = Array.from({ length: count }, (_, index) => {
    const id = state.panes[index] ?? null;
    if (!id || seen.has(id) || (sessionIds && !sessionIds.has(id))) return null;
    seen.add(id);
    return id;
  });
  const selected =
    state.selected_session && (!sessionIds || sessionIds.has(state.selected_session))
      ? state.selected_session
      : null;
  return {
    ...DEFAULT_WORKSPACE,
    ...state,
    layout,
    panes,
    selected_session: selected,
    maximized_pane:
      state.maximized_pane !== null && state.maximized_pane < count && layout !== "single"
        ? state.maximized_pane
        : null,
    pane_sizes: {
      split: clampFraction(state.pane_sizes?.split ?? 0.5),
      quad_columns: clampFraction(state.pane_sizes?.quad_columns ?? 0.5),
      quad_rows: clampFraction(state.pane_sizes?.quad_rows ?? 0.5),
    },
    preferences: { ...DEFAULT_WORKSPACE.preferences, ...state.preferences },
    collapsed_projects: state.collapsed_projects ?? [],
  };
}

export function withLayout(state: WorkspaceState, layout: Layout): WorkspaceState {
  const count = paneCount(layout);
  const visible = state.panes.filter((pane): pane is string => pane !== null);
  const panes: (string | null)[] = Array.from({ length: count }, (_, index) => state.panes[index] ?? null);
  for (const id of visible) {
    if (panes.includes(id)) continue;
    const free = panes.indexOf(null);
    if (free === -1) break;
    panes[free] = id;
  }
  return normalizeWorkspace({ ...state, layout, panes, maximized_pane: null });
}

export function openInPane(
  state: WorkspaceState,
  sessionId: string,
  focusedPane: number,
): { workspace: WorkspaceState; pane: number } {
  const existing = state.panes.indexOf(sessionId);
  if (existing !== -1) {
    return {
      workspace: {
        ...state,
        selected_session: sessionId,
        maximized_pane: state.maximized_pane === null ? null : existing,
      },
      pane: existing,
    };
  }
  const count = state.panes.length;
  const target = focusedPane >= 0 && focusedPane < count ? focusedPane : 0;
  const panes = [...state.panes];
  panes[target] = sessionId;
  return {
    workspace: {
      ...state,
      panes,
      selected_session: sessionId,
      maximized_pane: state.maximized_pane === null ? null : target,
    },
    pane: target,
  };
}

export function withoutSession(state: WorkspaceState, sessionId: string): WorkspaceState {
  if (!state.panes.includes(sessionId) && state.selected_session !== sessionId) return state;
  return {
    ...state,
    panes: state.panes.map((pane) => (pane === sessionId ? null : pane)),
    selected_session: state.selected_session === sessionId ? null : state.selected_session,
  };
}

export function clearPane(state: WorkspaceState, pane: number): WorkspaceState {
  if (pane < 0 || pane >= state.panes.length) return state;
  const panes = [...state.panes];
  const removed = panes[pane];
  panes[pane] = null;
  return {
    ...state,
    panes,
    selected_session: removed && state.selected_session === removed ? null : state.selected_session,
    maximized_pane: state.maximized_pane === pane ? null : state.maximized_pane,
  };
}

export function toggleCollapsed(state: WorkspaceState, projectId: string): WorkspaceState {
  const collapsed = state.collapsed_projects.includes(projectId)
    ? state.collapsed_projects.filter((id) => id !== projectId)
    : [...state.collapsed_projects, projectId];
  return { ...state, collapsed_projects: collapsed };
}
