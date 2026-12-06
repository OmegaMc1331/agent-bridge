import type { AppNotification } from "../../api/types";

export type Permission = "granted" | "denied" | "default" | "unsupported";

export function permission(): Permission {
  if (typeof window === "undefined" || !("Notification" in window) || !window.isSecureContext) {
    return "unsupported";
  }
  return Notification.permission;
}

export async function requestPermission(): Promise<Permission> {
  if (permission() === "unsupported") return "unsupported";
  try {
    return await Notification.requestPermission();
  } catch {
    return permission();
  }
}

// Only one tab shows desktop notifications: the one holding this lock. When it
// closes, another tab takes the lock. Each notification also carries its id as
// a tag, so a browser without locks replaces a repeat instead of adding one.
const LOCK = "agent-bridge-desktop-notifications";
let leader = false;
let claimed = false;

export function claimDesktopNotifications(): void {
  if (claimed) return;
  claimed = true;
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks) {
    leader = true;
    return;
  }
  void locks.request(LOCK, () => {
    leader = true;
    return new Promise<void>(() => undefined);
  });
}

export function isDesktopLeader(): boolean {
  return leader;
}

export function resetForTests(): void {
  leader = false;
  claimed = false;
}

export interface DesktopOptions {
  enabled: boolean;
  // Whether a tab of Agent Bridge, this one or another, is in view.
  anyTabInView: boolean;
  onOpen: (notification: AppNotification) => void;
}

// A desktop notification is shown only when the user asked for them, the
// browser allows them, the rule asked for one and no tab of Agent Bridge is in
// view; otherwise the notification center and a toast are enough.
export function shouldShowDesktop(notification: AppNotification, options: DesktopOptions): boolean {
  return (
    options.enabled &&
    notification.desktop &&
    !options.anyTabInView &&
    permission() === "granted" &&
    isDesktopLeader()
  );
}

export function showDesktop(notification: AppNotification, options: DesktopOptions): boolean {
  if (!shouldShowDesktop(notification, options)) return false;
  try {
    const shown = new Notification(notification.title, {
      body: notification.body,
      tag: notification.id,
    });
    shown.onclick = () => {
      window.focus();
      options.onOpen(notification);
      shown.close();
    };
    return true;
  } catch {
    return false;
  }
}
