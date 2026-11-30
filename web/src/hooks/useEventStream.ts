import { useEffect } from "react";

import { EventStream } from "../api/events";
import { useApp } from "../stores/app";
import { workspaceAnnounced } from "./useWorkspaceSync";

export function useEventStream(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let opened = false;
    const resync = () => {
      useApp
        .getState()
        .loadAll()
        .catch((error: unknown) => useApp.getState().report(error, "Could not refresh the workspace."));
    };
    const stream = new EventStream({
      onOpen: () => {
        const app = useApp.getState();
        app.setConnected(true);
        if (app.phase.kind === "stopped") app.setPhase({ kind: "ready" });
        if (opened) resync();
        opened = true;
      },
      onEvent: (event) => {
        const app = useApp.getState();
        switch (event.type) {
          case "session_updated":
            app.upsertSession(event.session);
            break;
          case "session_deleted":
            app.removeSession(event.id);
            break;
          case "session_activity":
            app.setUnread(event.id, event.unread);
            break;
          case "projects_changed":
            app.refreshProjects().catch(() => resync());
            break;
          case "profiles_changed":
            app.refreshProfiles().catch(() => resync());
            break;
          case "workspace_changed":
            workspaceAnnounced(event.revision);
            break;
          case "preferences_changed":
            app.setPreferences(event.preferences);
            break;
          case "layouts_changed":
            app.refreshLayouts().catch(() => resync());
            break;
          case "resync":
            resync();
            break;
          case "shutdown":
            app.setPhase({ kind: "stopped" });
            break;
          case "hello":
          case "pong":
            break;
        }
      },
      onClose: (shutdown) => {
        const app = useApp.getState();
        app.setConnected(false);
        if (shutdown) app.setPhase({ kind: "stopped" });
      },
    });
    stream.start();
    return () => stream.stop();
  }, [enabled]);
}
