import { create } from "zustand";

import { ApiError, api } from "../api/client";
import type {
  AgentProfile,
  DaemonStatus,
  Layout,
  Preferences,
  PreferencesPatch,
  Preset,
  Project,
  SavedLayout,
  Session,
  SupervisionPreferences,
  TerminalPreferences,
  Workspace,
} from "../api/types";
import {
  DEFAULT_GIT_PREFERENCES,
  DEFAULT_PREFERENCES,
  DEFAULT_SUPERVISION_PREFERENCES,
  DEFAULT_TERMINAL_PREFERENCES,
  DEFAULT_WORKSPACE,
} from "../api/types";
import {
  LayoutLimit,
  type Side,
  moveTabToNewGroup,
  openTab,
  recordRecent,
  toggleCollapsed,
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
  workspace: Workspace;
  localEdits: number;
  syncedEdits: number;
  preferences: Preferences;
  layouts: SavedLayout[];
  toasts: Toast[];

  setPhase(phase: Phase): void;
  setConnected(connected: boolean): void;
  loadAll(): Promise<void>;
  setProjectList(projects: Project[]): void;
  setProfileList(profiles: AgentProfile[]): void;
  refreshProjects(): Promise<void>;
  refreshProfiles(): Promise<void>;
  refreshStatus(): Promise<void>;
  refreshLayouts(): Promise<void>;
  upsertSession(session: Session): void;
  removeSession(id: string): void;
  setUnread(id: string, unread: boolean): void;
  adoptWorkspace(workspace: Workspace): void;
  confirmWorkspace(revision: number): void;
  changeWorkspace(change: (workspace: Workspace) => Workspace): void;
  changeLayout(change: (layout: Layout) => Layout): boolean;
  openSession(id: string, groupId?: string): void;
  placeSession(id: string, groupId: string, side: Side): void;
  toggleProject(projectId: string): void;
  selectProject(projectId: string | null): void;
  reorderProjects(ids: string[]): Promise<void>;
  reorderSessions(projectId: string, ids: string[]): Promise<void>;
  setFavorite(projectId: string, favorite: boolean): Promise<void>;
  setPreferences(preferences: Preferences): void;
  updatePreferences(patch: PreferencesPatch): Promise<void>;
  notify(message: string, tone?: Toast["tone"]): void;
  dismissToast(id: number): void;
  report(error: unknown, fallback: string): void;
}

let toastCounter = 0;

function sessionMap(sessions: Session[]): Record<string, Session> {
  return Object.fromEntries(sessions.map((session) => [session.id, session]));
}

function merged(preferences: Preferences, patch: PreferencesPatch): Preferences {
  const terminal = { ...(patch.terminal === null ? DEFAULT_TERMINAL_PREFERENCES : preferences.terminal) };
  for (const [key, value] of Object.entries(patch.terminal ?? {})) {
    const name = key as keyof TerminalPreferences;
    Object.assign(terminal, { [name]: value ?? DEFAULT_TERMINAL_PREFERENCES[name] });
  }
  const base = patch.shortcuts === null ? {} : preferences.shortcuts;
  const changes = Object.entries(patch.shortcuts ?? {});
  const shortcuts = Object.fromEntries(
    [
      ...Object.entries(base).filter(([action]) => !changes.some(([changed]) => changed === action)),
      ...changes,
    ].filter((entry): entry is [string, string] => entry[1] !== null),
  );
  const git =
    patch.git === null
      ? DEFAULT_GIT_PREFERENCES
      : {
          worktree_root:
            patch.git?.worktree_root === null
              ? DEFAULT_GIT_PREFERENCES.worktree_root
              : (patch.git?.worktree_root ?? preferences.git.worktree_root),
        };
  const supervision = {
    ...(patch.supervision === null
      ? DEFAULT_SUPERVISION_PREFERENCES
      : (preferences.supervision ?? DEFAULT_SUPERVISION_PREFERENCES)),
  };
  for (const [key, value] of Object.entries(patch.supervision ?? {})) {
    const name = key as keyof SupervisionPreferences;
    Object.assign(supervision, { [name]: value ?? DEFAULT_SUPERVISION_PREFERENCES[name] });
  }
  return {
    terminal,
    shortcuts,
    git,
    supervision,
    confirm_before_stop:
      patch.confirm_before_stop === null
        ? DEFAULT_PREFERENCES.confirm_before_stop
        : (patch.confirm_before_stop ?? preferences.confirm_before_stop),
  };
}

const openListeners = new Set<(sessionId: string) => void>();

// Lets other views follow a session being opened from anywhere.
export function onSessionOpened(listener: (sessionId: string) => void): () => void {
  openListeners.add(listener);
  return () => openListeners.delete(listener);
}

export const useApp = create<AppState>((set, get) => ({
  phase: { kind: "booting" },
  connected: false,
  status: null,
  projects: [],
  profiles: [],
  presets: [],
  sessions: {},
  workspace: DEFAULT_WORKSPACE,
  localEdits: 0,
  syncedEdits: 0,
  preferences: DEFAULT_PREFERENCES,
  layouts: [],
  toasts: [],

  setPhase: (phase) => set({ phase }),
  setConnected: (connected) => set({ connected }),

  loadAll: async () => {
    const [status, projects, profiles, presets, sessions, workspace, preferences, layouts] =
      await Promise.all([
        api.status(),
        api.projects.list(),
        api.agents.list(),
        api.agents.presets(),
        api.sessions.list(),
        api.workspace.get(),
        api.preferences.get(),
        api.layouts.list(),
      ]);
    set((state) => ({
      status,
      projects,
      profiles,
      presets,
      sessions: sessionMap(sessions),
      // A change the daemon does not have yet stays, its save follows or reports
      // a conflict, and so does a workspace saved after this one was read.
      workspace:
        state.localEdits === state.syncedEdits && workspace.revision >= state.workspace.revision
          ? workspace
          : state.workspace,
      preferences,
      layouts,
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

  refreshLayouts: async () => {
    const layouts = await api.layouts.list();
    set({ layouts });
  },

  upsertSession: (session) => set((state) => ({ sessions: { ...state.sessions, [session.id]: session } })),

  removeSession: (id) => {
    const { [id]: removed, ...rest } = get().sessions;
    if (!removed) return;
    set({ sessions: rest });
    get().changeWorkspace((workspace) => withoutSession(workspace, id));
  },

  setUnread: (id, unread) => {
    const session = get().sessions[id];
    if (!session || session.unread === unread) return;
    set((state) => ({ sessions: { ...state.sessions, [id]: { ...session, unread } } }));
  },

  adoptWorkspace: (workspace) => set((state) => ({ workspace, syncedEdits: state.localEdits })),

  confirmWorkspace: (revision) =>
    set((state) => ({
      workspace: { ...state.workspace, revision: Math.max(revision, state.workspace.revision) },
    })),

  changeWorkspace: (change) => {
    const current = get().workspace;
    const next = change(current);
    if (next === current) return;
    set((state) => ({ workspace: next, localEdits: state.localEdits + 1 }));
  },

  changeLayout: (change) => {
    try {
      get().changeWorkspace((workspace) => {
        const layout = change(workspace.layout);
        return layout === workspace.layout ? workspace : { ...workspace, layout };
      });
      return true;
    } catch (error) {
      if (error instanceof LayoutLimit) {
        get().notify(error.message, "error");
        return false;
      }
      throw error;
    }
  },

  openSession: (id, groupId) => {
    const session = get().sessions[id];
    for (const listener of openListeners) listener(id);
    try {
      get().changeWorkspace((workspace) => ({
        ...workspace,
        layout: openTab(workspace.layout, id, groupId),
        recent_sessions: recordRecent(workspace.recent_sessions, id),
        selected_project: session?.project_id ?? workspace.selected_project,
      }));
    } catch (error) {
      if (error instanceof LayoutLimit) get().notify(error.message, "error");
      else throw error;
    }
  },

  placeSession: (id, groupId, side) => {
    const session = get().sessions[id];
    try {
      get().changeWorkspace((workspace) => ({
        ...workspace,
        layout: moveTabToNewGroup(workspace.layout, id, side, groupId),
        recent_sessions: recordRecent(workspace.recent_sessions, id),
        selected_project: session?.project_id ?? workspace.selected_project,
      }));
    } catch (error) {
      if (error instanceof LayoutLimit) get().notify(error.message, "error");
      else throw error;
    }
  },

  toggleProject: (projectId) => get().changeWorkspace((workspace) => toggleCollapsed(workspace, projectId)),

  selectProject: (projectId) =>
    get().changeWorkspace((workspace) =>
      workspace.selected_project === projectId ? workspace : { ...workspace, selected_project: projectId },
    ),

  reorderProjects: async (ids) => {
    const before = get().projects;
    const position = new Map(ids.map((id, index) => [id, index]));
    set({
      projects: before.map((project) => ({
        ...project,
        position: position.get(project.id) ?? project.position,
      })),
    });
    try {
      await api.projects.reorder(ids);
    } catch (error) {
      set({ projects: before });
      get().report(error, "Could not save the new project order.");
    }
  },

  reorderSessions: async (projectId, ids) => {
    const before = get().sessions;
    const position = new Map(ids.map((id, index) => [id, index]));
    set({
      sessions: Object.fromEntries(
        Object.entries(before).map(([id, session]) => [
          id,
          { ...session, position: position.get(id) ?? session.position },
        ]),
      ),
    });
    try {
      const sessions = await api.sessions.reorder(projectId, ids);
      set((state) => ({ sessions: { ...state.sessions, ...sessionMap(sessions) } }));
    } catch (error) {
      set({ sessions: before });
      get().report(error, "Could not save the new session order.");
    }
  },

  setFavorite: async (projectId, favorite) => {
    const before = get().projects;
    set({
      projects: before.map((project) => (project.id === projectId ? { ...project, favorite } : project)),
    });
    try {
      const project = await api.projects.setFavorite(projectId, favorite);
      set((state) => ({
        projects: state.projects.map((candidate) => (candidate.id === project.id ? project : candidate)),
      }));
    } catch (error) {
      set({ projects: before });
      get().report(error, "Could not update the project.");
    }
  },

  setPreferences: (preferences) => set({ preferences }),

  updatePreferences: async (patch) => {
    set((state) => ({ preferences: merged(state.preferences, patch) }));
    try {
      set({ preferences: await api.preferences.patch(patch) });
    } catch (error) {
      get().report(error, "Could not save the settings.");
      api.preferences
        .get()
        .then((preferences) => set({ preferences }))
        .catch(() => undefined);
    }
  },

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
}));
