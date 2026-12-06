import type { AppNotification, ServerEvent } from "../../api/types";
import { useApp } from "../../stores/app";
import { useSupervision } from "../../stores/supervision";
import { claimDesktopNotifications, showDesktop } from "./desktop";
import { anyTabInView, startPresence } from "./presence";
import { openFromNotification } from "./NotificationCenter";

export function startSupervision(): void {
  startPresence();
  claimDesktopNotifications();
  void useSupervision.getState().loadNotifications();
}

// Ids this tab has announced. A list read while the center is open can bring a
// notification before its own message arrives, so being in the list does not
// mean it was announced.
const announced = new Set<string>();
const ANNOUNCED_KEPT = 500;

// Every tab receives each notification once from the daemon. A toast shows it
// in every visible tab; a desktop notification, from one tab only, when no tab
// is in view as far as the tabs have told each other.
export function notificationArrived(notification: AppNotification): void {
  useSupervision.getState().notificationCreated(notification);
  if (announced.has(notification.id) || notification.read_at !== null) return;
  announced.add(notification.id);
  if (announced.size > ANNOUNCED_KEPT) {
    const oldest = announced.values().next().value;
    if (oldest !== undefined) announced.delete(oldest);
  }
  const shown = showDesktop(notification, {
    enabled: useApp.getState().preferences.supervision.desktop_notifications,
    anyTabInView: anyTabInView(),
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
