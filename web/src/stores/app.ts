import { create } from "zustand";

import { ApiError, api } from "../api/client";
import type {
  AgentProfile,
  DaemonStatus,
  Layout,
  PaneSizes,
  Preferences,
  Preset,
  Project,
  Session,
  WorkspaceState,
} from "../api/types";
import { DEFAULT_WORKSPACE } from "../api/types";
import {
  clearPane,
  normalizeWorkspace,
  openInPane,
  toggleCollapsed,
  withLayout,
  withoutSession,
} from "./layout";

export type Phase =
  | { kind: "booting" }
  | { kind: "signed_out"; reason: "no_token" | "expired_link" | "revoked" }
  | { kind: "unreachable"; message: string }
  | { kind: "stopped" }
  | { kind: "ready" };

export interface Toast {
  id: number;
  tone: "info" | "error" | "success";
  message: string;
}

interface AppState {
  phase: Phase;
  connected: boolean;
  status: DaemonStatus | null;
  projects: Project[];
  profiles: AgentProfile[];
  presets: Preset[];
  sessions: Record<string, Session>;
  workspace: WorkspaceState;
  workspaceRevision: number;
  focusedPane: number;
  toasts: Toast[];

  setPhase(phase: Phase): void;
  setConnected(connected: boolean): void;
  loadAll(): Promise<void>;
  setProjectList(projects: Project[]): void;
  setProfileList(profiles: AgentProfile[]): void;
  refreshProjects(): Promise<void>;
  refreshProfiles(): Promise<void>;
  refreshStatus(): Promise<void>;
  upsertSession(session: Session): void;
  removeSession(id: string): void;
  openSession(id: string): void;
  focusPane(pane: number): void;
  setLayout(layout: Layout): void;
  closePane(pane: number): void;
  toggleMaximize(pane: number): void;
  setPaneSizes(sizes: Partial<PaneSizes>): void;
  toggleProject(projectId: string): void;
  selectProject(projectId: string | null): void;
  setPreferences(preferences: Partial<Preferences>): void;
  notify(message: string, tone?: Toast["tone"]): void;
  dismissToast(id: number): void;
  report(error: unknown, fallback: string): void;
}

let toastCounter = 0;

function sessionMap(sessions: Session[]): Record<string, Session> {
  return Object.fromEntries(sessions.map((session) => [session.id, session]));
}

export const useApp = create<AppState>((set, get) => {
  const changeWorkspace = (change: (workspace: WorkspaceState) => WorkspaceState) =>
    set((state) => ({
      workspace: change(state.workspace),
      workspaceRevision: state.workspaceRevision + 1,
    }));

  return {
    phase: { kind: "booting" },
    connected: false,
    status: null,
    projects: [],
    profiles: [],
    presets: [],
    sessions: {},
    workspace: DEFAULT_WORKSPACE,
    workspaceRevision: 0,
    focusedPane: 0,
    toasts: [],

    setPhase: (phase) => set({ phase }),
    setConnected: (connected) => set({ connected }),

    loadAll: async () => {
      const [status, projects, profiles, presets, sessions, workspace] = await Promise.all([
        api.status(),
        api.projects.list(),
        api.agents.list(),
        api.agents.presets(),
        api.sessions.list(),
        api.workspace.get(),
      ]);
      const ids = new Set(sessions.map((session) => session.id));
      const normalized = normalizeWorkspace(workspace, ids);
      set((state) => ({
        status,
        projects,
        profiles,
        presets,
        sessions: sessionMap(sessions),
        workspace: normalized,
        focusedPane: Math.min(state.focusedPane, normalized.panes.length - 1),
      }));
    },

    setProjectList: (projects) => set({ projects }),
    setProfileList: (profiles) => set({ profiles }),

    refreshProjects: async () => {
      const projects = await api.projects.list();
      set({ projects });
    },

    refreshProfiles: async () => {
      const profiles = await api.agents.list();
      set({ profiles });
    },

    refreshStatus: async () => {
      const status = await api.status();
      set({ status });
    },

    upsertSession: (session) => set((state) => ({ sessions: { ...state.sessions, [session.id]: session } })),

    removeSession: (id) => {
      const { [id]: removed, ...rest } = get().sessions;
      if (!removed) return;
      set({ sessions: rest });
      if (get().workspace.panes.includes(id) || get().workspace.selected_session === id) {
        changeWorkspace((workspace) => withoutSession(workspace, id));
      }
    },

    openSession: (id) => {
      const { workspace, pane } = openInPane(get().workspace, id, get().focusedPane);
      const session = get().sessions[id];
      set((state) => ({
        workspace: { ...workspace, selected_project: session?.project_id ?? workspace.selected_project },
        workspaceRevision: state.workspaceRevision + 1,
        focusedPane: pane,
      }));
    },

    focusPane: (pane) => {
      const id = get().workspace.panes[pane] ?? null;
      set({ focusedPane: pane });
      if (id && get().workspace.selected_session !== id) {
        changeWorkspace((workspace) => ({ ...workspace, selected_session: id }));
      }
    },

    setLayout: (layout) => {
      changeWorkspace((workspace) => withLayout(workspace, layout));
      set((state) => ({ focusedPane: Math.min(state.focusedPane, state.workspace.panes.length - 1) }));
    },

    closePane: (pane) => changeWorkspace((workspace) => clearPane(workspace, pane)),

    toggleMaximize: (pane) =>
      changeWorkspace((workspace) => ({
        ...workspace,
        maximized_pane: workspace.maximized_pane === pane ? null : pane,
      })),

    setPaneSizes: (sizes) =>
      changeWorkspace((workspace) =>
        normalizeWorkspace({ ...workspace, pane_sizes: { ...workspace.pane_sizes, ...sizes } }),
      ),

    toggleProject: (projectId) => changeWorkspace((workspace) => toggleCollapsed(workspace, projectId)),

    selectProject: (projectId) =>
      changeWorkspace((workspace) => ({ ...workspace, selected_project: projectId })),

    setPreferences: (preferences) =>
      changeWorkspace((workspace) => ({
        ...workspace,
        preferences: { ...workspace.preferences, ...preferences },
      })),

    notify: (message, tone = "info") => {
      const id = ++toastCounter;
      set((state) => ({ toasts: [...state.toasts.slice(-3), { id, tone, message }] }));
      setTimeout(() => get().dismissToast(id), tone === "error" ? 8000 : 4000);
    },

    dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),

    report: (error, fallback) => {
      const message = error instanceof ApiError ? error.message : fallback;
      get().notify(message, "error");
    },
  };
});
