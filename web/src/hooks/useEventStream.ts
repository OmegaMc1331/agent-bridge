import { useEffect } from "react";

import { EventStream } from "../api/events";
import { useApp } from "../stores/app";
import { handleGitEvent, refreshVisible } from "../stores/git";
import { useIntegrations } from "../stores/integrations";
import { registry } from "../features/terminals/registry";
import {
  handleSupervisionEvent,
  startSupervision,
  supervisionReconnected,
} from "../features/supervision/live";
import { workspaceAnnounced } from "./useWorkspaceSync";

const FOCUS_THROTTLE = 5000;

export function useEventStream(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let opened = false;
    const resync = () => {
      useApp
        .getState()
        .loadAll()
        .catch((error: unknown) => useApp.getState().report(error, "Could not refresh the workspace."));
      refreshVisible();
    };
    let lastFocus = 0;
    const onFocus = () => {
      if (document.visibilityState !== "visible" || Date.now() - lastFocus < FOCUS_THROTTLE) return;
      lastFocus = Date.now();
      refreshVisible();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    const stream = new EventStream({
      onOpen: () => {
        const app = useApp.getState();
        app.setConnected(true);
        if (app.phase.kind === "stopped") app.setPhase({ kind: "ready" });
        if (opened) {
          resync();
          supervisionReconnected();
          registry.retryWaiting();
        } else {
          startSupervision();
        }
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
          case "integrations_changed":
            if (useIntegrations.getState().loaded) {
              useIntegrations
                .getState()
                .refresh()
                .catch(() => undefined);
            }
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
          case "repository_updated":
          case "worktree_created":
          case "worktree_updated":
          case "worktree_removed":
          case "git_status_changed":
          case "git_operation_started":
          case "git_operation_finished":
          case "git_operation_failed":
            handleGitEvent(event);
            break;
          case "shutdown":
            app.setPhase({ kind: "stopped" });
            break;
          case "supervision_event":
          case "notification_created":
          case "notifications_changed":
          case "notification_rules_changed":
            handleSupervisionEvent(event);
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
    return () => {
      stream.stop();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [enabled]);
}
