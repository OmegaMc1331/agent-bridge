import { useEffect } from "react";

import { api, authToken } from "../api/client";
import { useApp } from "../stores/app";
import { WorkspaceSync } from "../stores/sync";

const CONFLICT_NOTICE_INTERVAL = 10_000;

let active: WorkspaceSync | null = null;

export function workspaceAnnounced(revision: number): void {
  active?.announce(revision);
}

export function useWorkspaceSync(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let noticeAt = 0;
    const sync = new WorkspaceSync(
      {
        workspace: () => useApp.getState().workspace,
        edits: () => useApp.getState().localEdits,
        adopt: (workspace) => useApp.getState().adoptWorkspace(workspace),
        confirm: (revision) => useApp.getState().confirmWorkspace(revision),
        conflict: () => {
          const now = Date.now();
          if (now - noticeAt < CONFLICT_NOTICE_INTERVAL) return;
          noticeAt = now;
          useApp
            .getState()
            .notify("The workspace was changed in another window. This window now shows that version.");
        },
      },
      { get: api.workspace.get, put: api.workspace.put },
    );
    active = sync;
    let edits = useApp.getState().localEdits;
    const unsubscribe = useApp.subscribe((state) => {
      if (state.localEdits === edits) return;
      edits = state.localEdits;
      sync.changed();
    });
    const flush = () => {
      const workspace = sync.takePending();
      const token = authToken();
      if (!workspace || !token) return;
      void fetch("/api/v1/workspace", {
        method: "PUT",
        keepalive: true,
        credentials: "omit",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(workspace),
      }).catch(() => undefined);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      unsubscribe();
      void sync.flush().finally(() => sync.stop());
      if (active === sync) active = null;
    };
  }, [enabled]);
}
