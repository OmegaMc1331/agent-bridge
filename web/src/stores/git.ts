import { create } from "zustand";

import { ApiError, api } from "../api/client";
import type {
  BranchList,
  GitOperation,
  OperationState,
  ServerEvent,
  Worktree,
  WorktreeList,
  WorktreeStatus,
} from "../api/types";

export type GitTab = "changes" | "branches" | "history" | "worktrees";

export interface Failure {
  code: string;
  message: string;
}

export interface Loadable<T> {
  data: T | null;
  loading: boolean;
  error: Failure | null;
  stale: boolean;
  at: number;
}

export interface PanelState {
  open: boolean;
  tab: GitTab;
  worktreeId: string | null;
  projectId: string | null;
  width: number;
}

interface GitState {
  panel: PanelState;
  worktrees: Record<string, Loadable<WorktreeList>>;
  statuses: Record<string, Loadable<WorktreeStatus>>;
  branches: Record<string, Loadable<BranchList>>;
  revisions: Record<string, number>;
  operations: Record<string, GitOperation>;
  collapsed: string[];

  openPanel(target?: { tab?: GitTab; projectId?: string | null; worktreeId?: string | null }): void;
  closePanel(): void;
  setTab(tab: GitTab): void;
  setWidth(width: number): void;
  showWorktree(projectId: string, worktreeId: string | null): void;
  toggleWorktree(worktreeId: string): void;
  loadWorktrees(projectId: string): Promise<void>;
  loadStatus(worktreeId: string, refresh?: boolean, background?: boolean): Promise<void>;
  loadBranches(repositoryId: string, background?: boolean): Promise<void>;
  recordOperation(operation: GitOperation): void;
  forgetProject(projectId: string): void;
}

export const PANEL_MIN = 320;
export const PANEL_DEFAULT = 420;
const STORAGE_KEY = "agent-bridge.git-panel";
const COLLAPSED_KEY = "agent-bridge.collapsed-worktrees";
const TABS: readonly GitTab[] = ["changes", "branches", "history", "worktrees"];

export function failureOf(error: unknown, fallback: string): Failure {
  if (error instanceof ApiError) return { code: error.code, message: error.message };
  return { code: "unknown", message: fallback };
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function restoredPanel(): PanelState {
  const fallback: PanelState = {
    open: false,
    tab: "changes",
    worktreeId: null,
    projectId: null,
    width: PANEL_DEFAULT,
  };
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const saved = JSON.parse(raw) as Partial<PanelState>;
    return {
      open: saved.open === true,
      tab: TABS.includes(saved.tab as GitTab) ? (saved.tab as GitTab) : "changes",
      worktreeId: typeof saved.worktreeId === "string" ? saved.worktreeId : null,
      projectId: typeof saved.projectId === "string" ? saved.projectId : null,
      width:
        typeof saved.width === "number" && Number.isFinite(saved.width)
          ? Math.max(PANEL_MIN, Math.round(saved.width))
          : PANEL_DEFAULT,
    };
  } catch {
    return fallback;
  }
}

function restoredCollapsed(): string[] {
  try {
    const raw = storage()?.getItem(COLLAPSED_KEY);
    const value: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function persist(key: string, value: unknown): void {
  try {
    storage()?.setItem(key, JSON.stringify(value));
  } catch {
    return;
  }
}

function empty<T>(): Loadable<T> {
  return { data: null, loading: false, error: null, stale: false, at: 0 };
}

const FINISHED: readonly OperationState[] = ["succeeded", "failed", "interrupted", "recovered"];

export function isFinished(state: OperationState): boolean {
  return FINISHED.includes(state);
}

interface Flight {
  running: Promise<void>;
  again: boolean;
  refresh: boolean;
  background: boolean;
}

const flights = new Map<string, Flight>();

function singleFlight(
  key: string,
  run: (refresh: boolean, background: boolean) => Promise<void>,
  refresh = false,
  background = false,
): Promise<void> {
  const current = flights.get(key);
  if (current) {
    current.background = current.again ? current.background && background : background;
    current.again = true;
    current.refresh ||= refresh;
    return current.running;
  }
  const flight: Flight = { running: Promise.resolve(), again: false, refresh: false, background: true };
  flight.running = (async () => {
    let wantRefresh = refresh;
    let automatic = background;
    try {
      for (;;) {
        await run(wantRefresh, automatic);
        if (!flight.again) break;
        wantRefresh = flight.refresh;
        automatic = flight.background;
        flight.again = false;
        flight.refresh = false;
        flight.background = true;
      }
    } finally {
      flights.delete(key);
    }
  })();
  flights.set(key, flight);
  return flight.running;
}

export const interest = {
  statuses: new Map<string, number>(),
  branches: new Map<string, number>(),
  worktrees: new Map<string, number>(),
};

export function retain(kind: keyof typeof interest, key: string): () => void {
  const map = interest[kind];
  map.set(key, (map.get(key) ?? 0) + 1);
  return () => {
    const count = (map.get(key) ?? 1) - 1;
    if (count <= 0) map.delete(key);
    else map.set(key, count);
  };
}

export const useGit = create<GitState>((set) => ({
  panel: restoredPanel(),
  worktrees: {},
  statuses: {},
  branches: {},
  revisions: {},
  operations: {},
  collapsed: restoredCollapsed(),

  openPanel: (target = {}) => {
    set((state) => {
      const panel: PanelState = {
        ...state.panel,
        open: true,
        tab: target.tab ?? state.panel.tab,
        projectId: target.projectId !== undefined ? target.projectId : state.panel.projectId,
        worktreeId: target.worktreeId !== undefined ? target.worktreeId : state.panel.worktreeId,
      };
      persist(STORAGE_KEY, panel);
      return { panel };
    });
  },

  closePanel: () =>
    set((state) => {
      const panel = { ...state.panel, open: false };
      persist(STORAGE_KEY, panel);
      return { panel };
    }),

  setTab: (tab) =>
    set((state) => {
      const panel = { ...state.panel, tab };
      persist(STORAGE_KEY, panel);
      return { panel };
    }),

  setWidth: (width) =>
    set((state) => {
      const panel = { ...state.panel, width: Math.max(PANEL_MIN, Math.round(width)) };
      persist(STORAGE_KEY, panel);
      return { panel };
    }),

  showWorktree: (projectId, worktreeId) =>
    set((state) => {
      const panel = { ...state.panel, projectId, worktreeId };
      persist(STORAGE_KEY, panel);
      return { panel };
    }),

  toggleWorktree: (worktreeId) =>
    set((state) => {
      const collapsed = state.collapsed.includes(worktreeId)
        ? state.collapsed.filter((id) => id !== worktreeId)
        : [...state.collapsed, worktreeId];
      persist(COLLAPSED_KEY, collapsed);
      return { collapsed };
    }),

  loadWorktrees: (projectId) =>
    singleFlight(`worktrees:${projectId}`, async () => {
      set((state) => ({
        worktrees: {
          ...state.worktrees,
          [projectId]: { ...(state.worktrees[projectId] ?? empty<WorktreeList>()), loading: true },
        },
      }));
      try {
        const data = await api.git.worktrees(projectId);
        set((state) => ({
          worktrees: {
            ...state.worktrees,
            [projectId]: { data, loading: false, error: null, stale: false, at: Date.now() },
          },
        }));
      } catch (error) {
        set((state) => ({
          worktrees: {
            ...state.worktrees,
            [projectId]: {
              ...(state.worktrees[projectId] ?? empty<WorktreeList>()),
              loading: false,
              stale: true,
              error: failureOf(error, "Could not read the working trees."),
            },
          },
        }));
      }
    }),

  loadStatus: (worktreeId, refresh = false, background = false) =>
    singleFlight(
      `status:${worktreeId}`,
      async (fresh, automatic) => {
        set((state) => ({
          statuses: {
            ...state.statuses,
            [worktreeId]: { ...(state.statuses[worktreeId] ?? empty<WorktreeStatus>()), loading: true },
          },
        }));
        try {
          const data = await api.git.status(worktreeId, fresh, automatic);
          set((state) => ({
            statuses: {
              ...state.statuses,
              [worktreeId]: { data, loading: false, error: null, stale: false, at: Date.now() },
            },
          }));
        } catch (error) {
          set((state) => ({
            statuses: {
              ...state.statuses,
              [worktreeId]: {
                ...(state.statuses[worktreeId] ?? empty<WorktreeStatus>()),
                loading: false,
                stale: true,
                error: failureOf(error, "Could not read the Git status."),
              },
            },
          }));
        }
      },
      refresh,
      background,
    ),

  loadBranches: (repositoryId, background = false) =>
    singleFlight(
      `branches:${repositoryId}`,
      async (_, automatic) => {
        set((state) => ({
          branches: {
            ...state.branches,
            [repositoryId]: { ...(state.branches[repositoryId] ?? empty<BranchList>()), loading: true },
          },
        }));
        try {
          const data = await api.git.branches(repositoryId, automatic);
          set((state) => ({
            branches: {
              ...state.branches,
              [repositoryId]: { data, loading: false, error: null, stale: false, at: Date.now() },
            },
          }));
        } catch (error) {
          set((state) => ({
            branches: {
              ...state.branches,
              [repositoryId]: {
                ...(state.branches[repositoryId] ?? empty<BranchList>()),
                loading: false,
                stale: true,
                error: failureOf(error, "Could not read the branches."),
              },
            },
          }));
        }
      },
      false,
      background,
    ),

  recordOperation: (operation) => {
    set((state) => ({ operations: { ...state.operations, [operation.id]: operation } }));
    if (isFinished(operation.state)) settle(operation);
  },

  forgetProject: (projectId) =>
    set((state) => {
      const { [projectId]: removed, ...worktrees } = state.worktrees;
      if (!removed) return state;
      return { worktrees };
    }),
}));

export function allWorktrees(): Worktree[] {
  return Object.values(useGit.getState().worktrees).flatMap((entry) => entry.data?.worktrees ?? []);
}

export function findWorktree(worktreeId: string | null | undefined): Worktree | undefined {
  if (!worktreeId) return undefined;
  return allWorktrees().find((worktree) => worktree.id === worktreeId);
}

export function worktreeLabel(worktree: Pick<Worktree, "main" | "name">): string {
  return worktree.main ? "Main workspace" : worktree.name;
}

export function branchLabel(worktree: Pick<Worktree, "branch" | "head" | "detached">): string {
  if (worktree.branch) return worktree.branch;
  if (worktree.head) return `detached at ${worktree.head.slice(0, 7)}`;
  return "no commit yet";
}

const waiters = new Map<string, ((operation: GitOperation) => void)[]>();

function settle(operation: GitOperation): void {
  const list = waiters.get(operation.id);
  if (!list) return;
  waiters.delete(operation.id);
  for (const resolve of list) resolve(operation);
}

const POLL_START = 300;
const POLL_MAX = 2000;

export function waitForOperation(operation: GitOperation): Promise<GitOperation> {
  useGit.getState().recordOperation(operation);
  if (isFinished(operation.state)) return Promise.resolve(operation);
  return new Promise((resolve) => {
    let done = false;
    const finish = (finished: GitOperation) => {
      if (done) return;
      done = true;
      resolve(finished);
    };
    const list = waiters.get(operation.id) ?? [];
    list.push(finish);
    waiters.set(operation.id, list);
    let delay = POLL_START;
    const poll = async () => {
      if (done) return;
      try {
        const current = await api.git.operation(operation.id);
        useGit.getState().recordOperation(current);
        if (isFinished(current.state)) {
          finish(current);
          return;
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          finish({ ...operation, state: "failed", error_code: "not_found", error: error.message });
          return;
        }
      }
      delay = Math.min(POLL_MAX, delay * 2);
      setTimeout(() => void poll(), delay);
    };
    setTimeout(() => void poll(), delay);
  });
}

export function newOperationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function startOperation(
  start: (operationId: string) => Promise<GitOperation>,
): Promise<GitOperation> {
  const operationId = newOperationId();
  let operation: GitOperation;
  try {
    operation = await start(operationId);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 0) throw error;
    operation = await start(operationId);
  }
  return waitForOperation(operation);
}

export class OperationFailed extends Error {
  readonly code: string;

  constructor(operation: GitOperation) {
    super(operation.error ?? "The Git operation did not complete.");
    this.name = "OperationFailed";
    this.code = operation.error_code ?? "failed";
  }
}

export function bump(key: string): void {
  useGit.setState((state) => ({ revisions: { ...state.revisions, [key]: (state.revisions[key] ?? 0) + 1 } }));
}

const COALESCE = 150;
const pending = new Map<string, ReturnType<typeof setTimeout>>();

function soon(key: string, run: () => void): void {
  if (pending.has(key)) return;
  pending.set(
    key,
    setTimeout(() => {
      pending.delete(key);
      run();
    }, COALESCE),
  );
}

function markStale<T>(entries: Record<string, Loadable<T>>, key: string): Record<string, Loadable<T>> {
  const entry = entries[key];
  if (!entry || entry.stale) return entries;
  return { ...entries, [key]: { ...entry, stale: true } };
}

export function invalidateStatus(worktreeId: string): void {
  useGit.setState((state) => ({ statuses: markStale(state.statuses, worktreeId) }));
  bump(`worktree:${worktreeId}`);
  if (interest.statuses.has(worktreeId))
    soon(`status:${worktreeId}`, () => void useGit.getState().loadStatus(worktreeId, false, true));
}

export function invalidateWorktrees(projectId: string): void {
  const state = useGit.getState();
  if (!state.worktrees[projectId]) return;
  useGit.setState((current) => ({ worktrees: markStale(current.worktrees, projectId) }));
  soon(`worktrees:${projectId}`, () => void useGit.getState().loadWorktrees(projectId));
}

export function invalidateRepository(repositoryId: string): void {
  bump(`repository:${repositoryId}`);
  useGit.setState((state) => ({ branches: markStale(state.branches, repositoryId) }));
  if (interest.branches.has(repositoryId))
    soon(`branches:${repositoryId}`, () => void useGit.getState().loadBranches(repositoryId, true));
  for (const [projectId, entry] of Object.entries(useGit.getState().worktrees)) {
    if (entry.data?.repository?.id === repositoryId) invalidateWorktrees(projectId);
  }
}

export function refreshVisible(): void {
  const state = useGit.getState();
  for (const worktreeId of interest.statuses.keys()) void state.loadStatus(worktreeId, true);
  for (const repositoryId of interest.branches.keys()) void state.loadBranches(repositoryId);
  for (const projectId of Object.keys(state.worktrees)) invalidateWorktrees(projectId);
}

export function handleGitEvent(event: ServerEvent): boolean {
  switch (event.type) {
    case "repository_updated":
      invalidateRepository(event.repository_id);
      return true;
    case "worktree_created":
    case "worktree_updated":
    case "worktree_removed":
      invalidateWorktrees(event.project_id);
      if (event.type !== "worktree_created") invalidateStatus(event.worktree_id);
      if (event.type !== "worktree_updated") invalidateRepository(event.repository_id);
      return true;
    case "git_status_changed":
      invalidateStatus(event.worktree_id);
      invalidateWorktrees(event.project_id);
      return true;
    case "git_operation_started":
    case "git_operation_finished":
    case "git_operation_failed": {
      const known = useGit.getState().operations[event.operation_id];
      if (event.type !== "git_operation_started") {
        void api.git
          .operation(event.operation_id)
          .then((operation) => useGit.getState().recordOperation(operation))
          .catch(() => {
            if (known)
              useGit.getState().recordOperation({
                ...known,
                state: event.type === "git_operation_failed" ? "failed" : "succeeded",
                error_code: event.type === "git_operation_failed" ? event.code : null,
              });
          });
        invalidateWorktrees(event.project_id);
        invalidateRepository(event.repository_id);
        if (event.worktree_id) invalidateStatus(event.worktree_id);
      }
      return true;
    }
    default:
      return false;
  }
}

export function resetGit(): void {
  for (const timer of pending.values()) clearTimeout(timer);
  pending.clear();
  flights.clear();
  waiters.clear();
  interest.statuses.clear();
  interest.branches.clear();
  interest.worktrees.clear();
  useGit.setState({
    worktrees: {},
    statuses: {},
    branches: {},
    revisions: {},
    operations: {},
  });
}
