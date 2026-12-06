import { Bell, BellOff, Check, CircleAlert, Info, Trash2, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { AppNotification } from "../../api/types";
import { Button, IconButton } from "../../components/Button";
import { useApp } from "../../stores/app";
import { useSupervision } from "../../stores/supervision";
import { type Permission, permission, requestPermission } from "./desktop";
import { ago } from "./format";
import { openTerminal } from "./SupervisionView";

export function openFromNotification(notification: AppNotification): void {
  if (notification.read_at === null) void useSupervision.getState().markRead(notification.id);
  useSupervision.getState().setCenterOpen(false);
  if (notification.session_id && useApp.getState().sessions[notification.session_id]) {
    openTerminal(notification.session_id);
  } else {
    useSupervision.getState().setView("activity");
  }
}

export function NotificationButton() {
  const unread = useSupervision((state) => state.unread);
  const open = useSupervision((state) => state.centerOpen);
  const setOpen = useSupervision((state) => state.setCenterOpen);
  return (
    <IconButton
      label={unread ? `Notifications, ${unread} unread` : "Notifications"}
      aria-pressed={open}
      aria-haspopup="dialog"
      onClick={() => setOpen(!open)}
    >
      <span className="relative">
        <Bell size={14} className={open ? "text-accent" : undefined} />
        {unread ? (
          <span
            className="absolute -right-2 -top-1.5 min-w-3.5 rounded-full bg-info px-1 text-center text-[9px] font-semibold leading-3.5 text-canvas"
            data-testid="unread-notifications"
          >
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </span>
    </IconButton>
  );
}

function DesktopStatus() {
  const enabled = useApp((state) => state.preferences.supervision.desktop_notifications);
  const updatePreferences = useApp((state) => state.updatePreferences);
  const [state, setState] = useState<Permission>(permission());
  if (state === "unsupported") {
    return (
      <p className="text-[11px] text-ink-faint" data-testid="desktop-status">
        This browser cannot show desktop notifications here; they stay in this list.
      </p>
    );
  }
  if (!enabled) {
    return (
      <p className="flex items-center gap-2 text-[11px] text-ink-faint" data-testid="desktop-status">
        <BellOff size={12} /> Desktop notifications are off.
        <button
          type="button"
          className="text-accent hover:underline"
          onClick={() => {
            void requestPermission().then((granted) => {
              setState(granted);
              if (granted === "granted")
                void updatePreferences({ supervision: { desktop_notifications: true } });
            });
          }}
        >
          Turn on
        </button>
      </p>
    );
  }
  if (state === "denied") {
    return (
      <p className="text-[11px] text-warn" data-testid="desktop-status">
        The browser blocks notifications from this page. Allow them in the site settings to see them outside
        this tab; they stay in this list meanwhile.
      </p>
    );
  }
  if (state === "default") {
    return (
      <p className="flex items-center gap-2 text-[11px] text-ink-faint" data-testid="desktop-status">
        The browser has not been asked yet.
        <button
          type="button"
          className="text-accent hover:underline"
          onClick={() => void requestPermission().then(setState)}
        >
          Allow desktop notifications
        </button>
      </p>
    );
  }
  return (
    <p className="text-[11px] text-ink-faint" data-testid="desktop-status">
      Desktop notifications appear when this tab is not in view.
    </p>
  );
}

function Icon({ notification }: { notification: AppNotification }) {
  if (notification.severity === "error") return <CircleAlert size={14} className="text-danger" />;
  if (notification.severity === "warning") return <TriangleAlert size={14} className="text-warn" />;
  return <Info size={14} className="text-info" />;
}

export function NotificationCenter() {
  const open = useSupervision((state) => state.centerOpen);
  const notifications = useSupervision((state) => state.notifications);
  const unread = useSupervision((state) => state.unread);
  const more = useSupervision((state) => state.moreNotifications);
  const setOpen = useSupervision((state) => state.setCenterOpen);
  const markRead = useSupervision((state) => state.markRead);
  const markAllRead = useSupervision((state) => state.markAllRead);
  const remove = useSupervision((state) => state.removeNotification);
  const loadOlder = useSupervision((state) => state.loadOlderNotifications);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;
  return (
    <div
      ref={panel}
      role="dialog"
      aria-label="Notifications"
      tabIndex={-1}
      className="fixed right-3 top-14 z-50 flex max-h-[min(36rem,calc(100vh-5rem))] w-[min(26rem,calc(100vw-1.5rem))] flex-col rounded-lg border border-line-strong bg-raised shadow-2xl shadow-black/40 outline-none"
      data-testid="notification-center"
    >
      <header className="flex items-center gap-2 border-b border-line px-3 py-2">
        <h2 className="text-sm font-semibold text-ink">Notifications</h2>
        <span className="text-xs text-ink-faint">{unread} unread</span>
        <div className="ml-auto flex items-center gap-1">
          <Button size="sm" variant="ghost" disabled={unread === 0} onClick={() => void markAllRead()}>
            Mark all read
          </Button>
          <IconButton label="Close the notifications" onClick={() => setOpen(false)}>
            <X size={14} />
          </IconButton>
        </div>
      </header>
      <div className="border-b border-line px-3 py-1.5">
        <DesktopStatus />
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto" aria-label="Notifications, newest first">
        {notifications.length === 0 ? (
          <li className="p-6 text-center text-sm text-ink-faint">Nothing to report.</li>
        ) : null}
        {notifications.map((notification) => (
          <li
            key={notification.id}
            className={`group flex gap-2.5 border-b border-line px-3 py-2 ${notification.read_at === null ? "bg-info/5" : ""}`}
            data-testid="notification"
            data-unread={notification.read_at === null}
          >
            <span className="mt-0.5">
              <Icon notification={notification} />
            </span>
            <button
              type="button"
              className="min-w-0 flex-1 text-left"
              onClick={() => openFromNotification(notification)}
            >
              <span className="flex items-baseline gap-2">
                <span
                  className={`truncate text-xs ${notification.read_at === null ? "font-semibold text-ink" : "text-ink-muted"}`}
                >
                  {notification.title}
                </span>
                <span className="ml-auto shrink-0 text-[11px] text-ink-faint">
                  {ago(notification.created_at)}
                </span>
              </span>
              <span className="block text-xs leading-5 text-ink-muted">{notification.body}</span>
            </button>
            <span className="flex shrink-0 flex-col gap-0.5 opacity-70 group-hover:opacity-100">
              <IconButton
                label={notification.read_at === null ? "Mark read" : "Mark unread"}
                onClick={() => void markRead(notification.id, notification.read_at === null)}
              >
                <Check size={12} />
              </IconButton>
              <IconButton label="Delete the notification" onClick={() => void remove(notification.id)}>
                <Trash2 size={12} />
              </IconButton>
            </span>
          </li>
        ))}
        {more ? (
          <li className="flex justify-center p-2">
            <Button size="sm" variant="ghost" onClick={() => void loadOlder()}>
              Load older
            </Button>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
