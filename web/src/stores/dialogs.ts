import { create } from "zustand";

import type { AgentProfile, CreateMode, Preset, Project, Session, Worktree } from "../api/types";

export type SettingsTab =
  "terminal" | "shortcuts" | "agents" | "integrations" | "tokens" | "git" | "supervision" | "about";

export type DialogRequest =
  | { kind: "import-project" }
  | { kind: "clone-project" }
  | { kind: "new-session"; projectId: string | null; worktreeId?: string | null }
  | { kind: "rename-project"; project: Project }
  | { kind: "remove-project"; project: Project }
  | { kind: "rename-session"; session: Session }
  | { kind: "stop-session"; session: Session; restart: boolean }
  | { kind: "delete-session"; session: Session }
  | { kind: "export-session"; session: Session }
  | { kind: "settings"; tab: SettingsTab }
  | { kind: "edit-profile"; profile: AgentProfile | null; preset: Preset | null }
  | { kind: "delete-profile"; profile: AgentProfile }
  | { kind: "export-profile"; profile: AgentProfile }
  | { kind: "import-profile" }
  | { kind: "review-profile"; profile: AgentProfile }
  | { kind: "palette" }
  | { kind: "layouts" }
  | {
      kind: "create-worktree";
      projectId: string;
      mode?: CreateMode;
      branch?: string;
      start?: string;
      thenSession?: boolean;
    }
  | { kind: "import-worktree"; projectId: string; path?: string }
  | { kind: "remove-worktree"; worktree: Worktree }
  | { kind: "forget-worktree"; worktree: Worktree }
  | { kind: "switch-branch"; worktree: Worktree; branch?: string }
  | { kind: "create-branch"; projectId: string; repositoryId: string; start?: string }
  | { kind: "relocate-worktree"; worktree: Worktree }
  | { kind: "restart-in-worktree"; session: Session };

export type OpenDialog = DialogRequest & { key: number };

interface DialogState {
  stack: OpenDialog[];
  open(request: DialogRequest): void;
  close(key: number): void;
  closeAll(): void;
}

let counter = 0;

export const useDialogs = create<DialogState>((set) => ({
  stack: [],
  open: (request) => set((state) => ({ stack: [...state.stack, { ...request, key: ++counter }] })),
  close: (key) => set((state) => ({ stack: state.stack.filter((dialog) => dialog.key !== key) })),
  closeAll: () => set({ stack: [] }),
}));

export const openDialog = (request: DialogRequest) => useDialogs.getState().open(request);
