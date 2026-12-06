import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { notification } from "../../test/supervision";
import {
  claimDesktopNotifications,
  isDesktopLeader,
  permission,
  requestPermission,
  resetForTests,
  shouldShowDesktop,
  showDesktop,
} from "./desktop";

class FakeNotification {
  static permission: NotificationPermission = "default";
  static requestPermission = vi.fn(async () => FakeNotification.permission);
  static shown: FakeNotification[] = [];
  onclick: (() => void) | null = null;
  closed = false;
  constructor(
    public title: string,
    public options: NotificationOptions,
  ) {
    FakeNotification.shown.push(this);
  }
  close() {
    this.closed = true;
  }
}

function install(state: NotificationPermission, secure = true) {
  FakeNotification.permission = state;
  FakeNotification.shown = [];
  vi.stubGlobal("Notification", FakeNotification);
  vi.stubGlobal("isSecureContext", secure);
}

beforeEach(() => resetForTests());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const hidden = { enabled: true, anyTabInView: false, onOpen: () => undefined };

describe("desktop notification permission", () => {
  it("is unsupported without the API or outside a secure context", () => {
    vi.stubGlobal("Notification", undefined);
    Reflect.deleteProperty(window, "Notification");
    expect(permission()).toBe("unsupported");
    install("granted", false);
    expect(permission()).toBe("unsupported");
  });

  it("reports what the browser decided", async () => {
    install("denied");
    expect(permission()).toBe("denied");
    install("default");
    FakeNotification.requestPermission.mockResolvedValueOnce("granted");
    expect(await requestPermission()).toBe("granted");
  });

  it("does not ask when the browser cannot show them", async () => {
    install("default", false);
    FakeNotification.requestPermission.mockClear();
    expect(await requestPermission()).toBe("unsupported");
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
  });
});

describe("showing a desktop notification", () => {
  it("needs the preference, the rule, permission and a page out of view", () => {
    install("granted");
    claimDesktopNotifications();
    const item = notification("n-1");
    expect(shouldShowDesktop(item, hidden)).toBe(true);
    expect(shouldShowDesktop(item, { ...hidden, enabled: false })).toBe(false);
    expect(shouldShowDesktop(item, { ...hidden, anyTabInView: true })).toBe(false);
    expect(shouldShowDesktop({ ...item, desktop: false }, hidden)).toBe(false);
    install("denied");
    expect(shouldShowDesktop(item, hidden)).toBe(false);
  });

  it("is shown by one tab only", async () => {
    install("granted");
    let grant: () => void = () => undefined;
    const request = vi.fn((_name: string, callback: () => Promise<void>) => {
      grant = () => void callback();
      return new Promise<void>(() => undefined);
    });
    vi.stubGlobal("navigator", { ...navigator, locks: { request } });
    claimDesktopNotifications();
    claimDesktopNotifications();
    expect(request).toHaveBeenCalledOnce();
    expect(isDesktopLeader()).toBe(false);
    expect(showDesktop(notification("n-1"), hidden)).toBe(false);
    grant();
    await Promise.resolve();
    expect(isDesktopLeader()).toBe(true);
  });

  it("tags the notification with its id and opens it on click", () => {
    install("granted");
    claimDesktopNotifications();
    const focus = vi.spyOn(window, "focus").mockImplementation(() => undefined);
    const onOpen = vi.fn();
    const item = notification("n-7", { title: "Builder exited", body: "Exited with code 3" });
    expect(showDesktop(item, { ...hidden, onOpen })).toBe(true);
    const shown = FakeNotification.shown[0];
    expect(shown?.title).toBe("Builder exited");
    expect(shown?.options).toEqual({ body: "Exited with code 3", tag: "n-7" });
    shown?.onclick?.();
    expect(focus).toHaveBeenCalled();
    expect(onOpen).toHaveBeenCalledWith(item);
    expect(shown?.closed).toBe(true);
  });
});
