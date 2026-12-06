import type { AppNotification, ServerEvent } from "../../api/types";
import { useApp } from "../../stores/app";
import { useSupervision } from "../../stores/supervision";
import { claimDesktopNotifications, showDesktop } from "./desktop";
import { openFromNotification } from "./NotificationCenter";

export function startSupervision(): void {
  claimDesktopNotifications();
  void useSupervision.getState().loadNotifications();
}

// Every tab receives each notification once from the daemon. A toast shows it
// in a tab that is in view; a desktop notification, from one tab only, when
// none is.
export function notificationArrived(notification: AppNotification): void {
  if (!useSupervision.getState().notificationCreated(notification)) return;
  if (notification.read_at !== null) return;
  const inView = document.visibilityState === "visible" && document.hasFocus();
  const shown = showDesktop(notification, {
    enabled: useApp.getState().preferences.supervision.desktop_notifications,
    pageVisible: inView,
    onOpen: openFromNotification,
  });
  if (!shown && document.visibilityState === "visible") {
    useApp
      .getState()
      .notify(
        `${notification.title}: ${notification.body}`,
        notification.severity === "error" ? "error" : "info",
      );
  }
}

export function handleSupervisionEvent(event: ServerEvent): boolean {
  const supervision = useSupervision.getState();
  switch (event.type) {
    case "supervision_event":
      supervision.receive(event.event);
      return true;
    case "notification_created":
      notificationArrived(event.notification);
      return true;
    case "notifications_changed":
      supervision.notificationsChanged(event.unread);
      return true;
    case "notification_rules_changed":
      if (supervision.rules.length) void supervision.loadRules();
      return true;
    default:
      return false;
  }
}

export function supervisionReconnected(): void {
  const supervision = useSupervision.getState();
  void supervision.catchUp();
  void supervision.loadNotifications();
  if (supervision.view === "supervision") void supervision.loadOverview();
}
