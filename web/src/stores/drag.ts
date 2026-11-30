import type { DragEvent } from "react";
import { create } from "zustand";

export const SESSION_DRAG_TYPE = "application/x-agent-bridge-session";

interface DragState {
  session: string | null;
  start(session: string): void;
  end(): void;
}

export const useDrag = create<DragState>((set) => ({
  session: null,
  start: (session) => set({ session }),
  end: () => set({ session: null }),
}));

export function startSessionDrag(event: DragEvent, session: string): void {
  event.dataTransfer.setData(SESSION_DRAG_TYPE, session);
  event.dataTransfer.effectAllowed = "move";
  useDrag.getState().start(session);
}

export function draggedSession(event: DragEvent): string | null {
  if (!event.dataTransfer.types.includes(SESSION_DRAG_TYPE)) return null;
  return useDrag.getState().session;
}
