import { useEffect } from "react";

import { api, authToken } from "../api/client";
import { useApp } from "../stores/app";

const DELAY = 400;

export function useWorkspaceSync(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let revision = useApp.getState().workspaceRevision;
    const save = () => {
      timer = null;
      api.workspace.put(useApp.getState().workspace).catch(() => undefined);
    };
    const unsubscribe = useApp.subscribe((state) => {
      if (state.workspaceRevision === revision) return;
      revision = state.workspaceRevision;
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, DELAY);
    });
    const flush = () => {
      if (!timer) return;
      clearTimeout(timer);
      timer = null;
      const token = authToken();
      if (!token) return;
      void fetch("/api/v1/workspace", {
        method: "PUT",
        keepalive: true,
        credentials: "omit",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(useApp.getState().workspace),
      }).catch(() => undefined);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      unsubscribe();
      if (timer) save();
    };
  }, [enabled]);
}
