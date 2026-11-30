import { create } from "zustand";

import type { AgentProfile, Preset, Project, Session } from "../api/types";

export type SettingsTab = "terminal" | "shortcuts" | "agents" | "about";

export type DialogRequest =
  | { kind: "import-project" }
  | { kind: "clone-project" }
  | { kind: "new-session"; projectId: string | null }
  | { kind: "rename-project"; project: Project }
  | { kind: "remove-project"; project: Project }
  | { kind: "rename-session"; session: Session }
  | { kind: "stop-session"; session: Session; restart: boolean }
  | { kind: "delete-session"; session: Session }
  | { kind: "export-session"; session: Session }
  | { kind: "settings"; tab: SettingsTab }
  | { kind: "edit-profile"; profile: AgentProfile | null; preset: Preset | null }
  | { kind: "delete-profile"; profile: AgentProfile }
  | { kind: "palette" }
  | { kind: "layouts" };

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
