import { api } from "../../api/client";
import { type Session, isActive } from "../../api/types";
import { useApp } from "../../stores/app";
import { openDialog } from "../../stores/dialogs";

export async function stopSession(session: Session): Promise<void> {
  const app = useApp.getState();
  try {
    app.upsertSession(await api.sessions.stop(session.id));
  } catch (error) {
    app.report(error, "Could not stop the session.");
  }
}

export async function restartSession(session: Session): Promise<void> {
  const app = useApp.getState();
  try {
    const size = session.live ? { cols: session.live.cols, rows: session.live.rows } : undefined;
    const restarted = await api.sessions.restart(session.id, size);
    app.upsertSession(restarted);
    app.openSession(restarted.id);
    if (restarted.status === "failed")
      app.notify(restarted.error ?? "The agent could not be started.", "error");
  } catch (error) {
    app.report(error, "Could not restart the session.");
  }
}

export async function deleteSession(session: Session): Promise<void> {
  const app = useApp.getState();
  try {
    await api.sessions.remove(session.id);
    app.removeSession(session.id);
  } catch (error) {
    app.report(error, "Could not delete the session.");
  }
}

export const sessionActions = {
  rename: (session: Session) => openDialog({ kind: "rename-session", session }),
  export: (session: Session) => openDialog({ kind: "export-session", session }),
  stop: (session: Session) => {
    if (useApp.getState().preferences.confirm_before_stop) {
      openDialog({ kind: "stop-session", session, restart: false });
    } else {
      void stopSession(session);
    }
  },
  restart: (session: Session) => {
    if (isActive(session.status) && useApp.getState().preferences.confirm_before_stop) {
      openDialog({ kind: "stop-session", session, restart: true });
    } else {
      void restartSession(session);
    }
  },
  remove: (session: Session) => {
    if (isActive(session.status)) {
      useApp.getState().notify("Stop the session before deleting it.", "info");
      return;
    }
    openDialog({ kind: "delete-session", session });
  },
};
