import { create } from "zustand";

import { api } from "../api/client";
import type {
  AppNotification,
  EventFilters,
  NotificationRule,
  RuleInput,
  SupervisionEvent,
  SupervisionOverview,
  SupervisionRow,
} from "../api/types";
import { onSessionOpened, useApp } from "./app";

export type View = "terminals" | "supervision" | "activity";

export type StateFilter = "all" | "running" | "idle" | "attention" | "ended";

export type SortKey = "name" | "status" | "activity" | "cpu" | "memory" | "run";

export interface SessionSort {
  key: SortKey;
  descending: boolean;
}

// The timeline keeps a bounded window in memory; older events stay one
// "load older" away on the daemon.
export const MAX_TIMELINE = 2000;

export const NO_FILTERS: EventFilters = {
  categories: [],
  severities: [],
  sessionId: null,
  projectId: null,
  text: "",
};

export interface SupervisionState {
  view: View;
  overview: SupervisionOverview | null;
  overviewError: string | null;
  selected: string | null;
  sessionText: string;
  stateFilter: StateFilter;
  sort: SessionSort;
  metricsRefreshed: number;
  filters: EventFilters;
  events: SupervisionEvent[];
  // Whether the timeline was read from the daemon; live events only extend a
  // timeline that was.
  eventsLoaded: boolean;
  before: number | null;
  more: boolean;
  loadingEvents: boolean;
  eventsError: string | null;
  notifications: AppNotification[];
  notificationsBefore: number | null;
  moreNotifications: boolean;
  unread: number;
  centerOpen: boolean;
  rules: NotificationRule[];
  setView(view: View): void;
  select(sessionId: string | null): void;
  setSessionText(text: string): void;
  setStateFilter(filter: StateFilter): void;
  sortBy(key: SortKey): void;
  refreshMetrics(): void;
  loadOverview(): Promise<void>;
  setFilters(filters: Partial<EventFilters>): void;
  loadEvents(): Promise<void>;
  loadOlder(): Promise<void>;
  catchUp(): Promise<void>;
  receive(event: SupervisionEvent): void;
  setCenterOpen(open: boolean): void;
  loadNotifications(): Promise<void>;
  loadOlderNotifications(): Promise<void>;
  notificationCreated(notification: AppNotification): boolean;
  notificationsChanged(unread: number): void;
  markRead(notificationId: string, read?: boolean): Promise<void>;
  markAllRead(): Promise<void>;
  removeNotification(notificationId: string): Promise<void>;
  loadRules(): Promise<void>;
  saveRule(rule: RuleInput, ruleId?: string): Promise<void>;
  deleteRule(ruleId: string): Promise<void>;
  resetRules(): Promise<void>;
}

export function matches(event: SupervisionEvent, filters: EventFilters): boolean {
  if (filters.categories.length && !filters.categories.includes(event.category)) return false;
  if (filters.severities.length && !filters.severities.includes(event.severity)) return false;
  if (filters.sessionId && event.session_id !== filters.sessionId) return false;
  if (filters.projectId && event.project_id !== filters.projectId) return false;
  const text = filters.text.trim().toLowerCase();
  if (text) {
    const haystack = `${event.summary} ${event.subject ?? ""} ${event.kind}`.toLowerCase();
    if (!haystack.includes(text)) return false;
  }
  return true;
}

// Newest first, each sequence once: live events and pages read after a
// reconnection can overlap.
export function mergeEvents(current: SupervisionEvent[], incoming: SupervisionEvent[]): SupervisionEvent[] {
  if (!incoming.length) return current;
  const seen = new Set(current.map((event) => event.sequence));
  const added = incoming.filter((event) => {
    if (seen.has(event.sequence)) return false;
    seen.add(event.sequence);
    return true;
  });
  if (!added.length) return current;
  return [...current, ...added].sort((a, b) => b.sequence - a.sequence).slice(0, MAX_TIMELINE);
}

const STATUS_ORDER: Record<SupervisionRow["status"], number> = {
  running: 0,
  starting: 1,
  stopping: 2,
  failed: 3,
  interrupted: 4,
  exited: 5,
};

const ACTIVITY_ORDER: Record<SupervisionRow["activity"], number> = { active: 0, quiet: 1, idle: 2, ended: 3 };

export function needsAttention(row: SupervisionRow): boolean {
  if (row.unread || row.worktree_missing || row.status === "failed" || row.status === "interrupted")
    return true;
  const execution = row.execution;
  return (
    execution !== null &&
    execution.state === "exited" &&
    execution.stop_reason === "process_exit" &&
    (execution.exit_signal !== null || (execution.exit_code !== null && execution.exit_code !== 0))
  );
}

export function visibleRows(
  rows: SupervisionRow[],
  text: string,
  filter: StateFilter,
  sort: SessionSort,
): SupervisionRow[] {
  const needle = text.trim().toLowerCase();
  const kept = rows.filter((row) => {
    if (needle) {
      const haystack =
        `${row.name} ${row.execution?.profile_name ?? ""} ${row.execution?.branch ?? ""}`.toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    switch (filter) {
      case "running":
        return row.status === "running";
      case "idle":
        return row.activity === "idle";
      case "attention":
        return needsAttention(row);
      case "ended":
        return row.status !== "running" && row.status !== "starting" && row.status !== "stopping";
      default:
        return true;
    }
  });
  const compare = (a: SupervisionRow, b: SupervisionRow): number => {
    switch (sort.key) {
      case "status":
        return STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
      case "activity":
        return ACTIVITY_ORDER[a.activity] - ACTIVITY_ORDER[b.activity];
      case "run":
        return (a.execution?.started_at ?? 0) - (b.execution?.started_at ?? 0);
      default:
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    }
  };
  return [...kept].sort((a, b) => {
    if (sort.key === "cpu" || sort.key === "memory") {
      const left = sort.key === "cpu" ? a.resources.cpu_percent : a.resources.memory_bytes;
      const right = sort.key === "cpu" ? b.resources.cpu_percent : b.resources.memory_bytes;
      // Unknown measurements sort last whichever the direction.
      if (left === null || right === null) {
        if (left !== right) return left === null ? 1 : -1;
        return a.name.localeCompare(b.name);
      }
      return sort.descending ? right - left : left - right;
    }
    const order = compare(a, b) || a.name.localeCompare(b.name);
    return sort.descending ? -order : order;
  });
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : "The request failed.";
}

let eventsRequest = 0;

type Data = Pick<
  SupervisionState,
  | "view"
  | "overview"
  | "overviewError"
  | "selected"
  | "sessionText"
  | "stateFilter"
  | "sort"
  | "metricsRefreshed"
  | "filters"
  | "events"
  | "eventsLoaded"
  | "before"
  | "more"
  | "loadingEvents"
  | "eventsError"
  | "notifications"
  | "notificationsBefore"
  | "moreNotifications"
  | "unread"
  | "centerOpen"
  | "rules"
>;

const INITIAL: Data = {
  view: "terminals",
  overview: null,
  overviewError: null,
  selected: null,
  sessionText: "",
  stateFilter: "all",
  sort: { key: "name", descending: false },
  metricsRefreshed: 0,
  filters: NO_FILTERS,
  events: [],
  eventsLoaded: false,
  before: null,
  more: false,
  loadingEvents: false,
  eventsError: null,
  notifications: [],
  notificationsBefore: null,
  moreNotifications: false,
  unread: 0,
  centerOpen: false,
  rules: [],
};

export const useSupervision = create<SupervisionState>((set, get) => ({
  ...INITIAL,

  setView: (view) => {
    set({ view });
    if (view === "supervision") void get().loadOverview();
    if (view === "activity" && !get().eventsLoaded) void get().loadEvents();
  },

  select: (selected) => set({ selected }),

  setSessionText: (sessionText) => set({ sessionText }),

  setStateFilter: (stateFilter) => set({ stateFilter }),

  sortBy: (key) =>
    set((state) => ({
      sort: {
        key,
        descending: state.sort.key === key ? !state.sort.descending : key === "cpu" || key === "memory",
      },
    })),

  refreshMetrics: () => {
    set((state) => ({ metricsRefreshed: state.metricsRefreshed + 1 }));
    void get().loadOverview();
  },

  loadOverview: async () => {
    try {
      const overview = await api.supervision.overview();
      set({ overview, overviewError: null, unread: overview.unread_notifications });
    } catch (error) {
      set({ overviewError: message(error) });
    }
  },

  setFilters: (filters) => {
    set((state) => ({ filters: { ...state.filters, ...filters } }));
    void get().loadEvents();
  },

  loadEvents: async () => {
    const request = ++eventsRequest;
    set({ loadingEvents: true, eventsError: null });
    try {
      const page = await api.supervision.events(get().filters);
      if (request !== eventsRequest) return;
      set({
        events: page.events,
        eventsLoaded: true,
        before: page.before,
        more: page.more,
        loadingEvents: false,
      });
    } catch (error) {
      if (request === eventsRequest) set({ loadingEvents: false, eventsError: message(error) });
    }
  },

  loadOlder: async () => {
    const { before, loadingEvents, filters } = get();
    if (before === null || loadingEvents) return;
    const request = ++eventsRequest;
    set({ loadingEvents: true });
    try {
      const page = await api.supervision.events(filters, { before });
      if (request !== eventsRequest) return;
      set((state) => ({
        events: mergeEvents(state.events, page.events),
        before: page.before ?? state.before,
        more: page.more,
        loadingEvents: false,
      }));
    } catch (error) {
      if (request === eventsRequest) set({ loadingEvents: false, eventsError: message(error) });
    }
  },

  // After a reconnection, reads what was recorded since the newest event shown.
  catchUp: async () => {
    const newest = get().events[0]?.sequence;
    if (!get().eventsLoaded || newest === undefined) {
      if (get().view === "activity") await get().loadEvents();
      return;
    }
    try {
      let after = newest;
      for (let page = 0; page < 10; page += 1) {
        const found = await api.supervision.events(get().filters, { after }, 500);
        set((state) => ({ events: mergeEvents(state.events, found.events) }));
        if (!found.more || found.after === null) break;
        after = found.after;
      }
    } catch (error) {
      set({ eventsError: message(error) });
    }
  },

  receive: (event) => {
    if (!get().eventsLoaded || !matches(event, get().filters)) return;
    set((state) => ({ events: mergeEvents(state.events, [event]) }));
  },

  setCenterOpen: (centerOpen) => {
    set({ centerOpen });
    if (centerOpen) void get().loadNotifications();
  },

  loadNotifications: async () => {
    try {
      const page = await api.notifications.list();
      set({
        notifications: page.notifications,
        unread: page.unread,
        notificationsBefore: page.before,
        moreNotifications: page.more,
      });
    } catch (error) {
      useApp.getState().report(error, "Could not read the notifications.");
    }
  },

  loadOlderNotifications: async () => {
    const before = get().notificationsBefore;
    if (before === null) return;
    try {
      const page = await api.notifications.list(before);
      set((state) => {
        const known = new Set(state.notifications.map((item) => item.id));
        return {
          notifications: [
            ...state.notifications,
            ...page.notifications.filter((item) => !known.has(item.id)),
          ],
          notificationsBefore: page.before,
          moreNotifications: page.more,
          unread: page.unread,
        };
      });
    } catch (error) {
      useApp.getState().report(error, "Could not read the notifications.");
    }
  },

  // Returns whether the notification is new to this page.
  notificationCreated: (notification) => {
    if (get().notifications.some((item) => item.id === notification.id)) return false;
    set((state) => ({
      notifications: [notification, ...state.notifications],
      unread: state.unread + (notification.read_at === null ? 1 : 0),
    }));
    return true;
  },

  notificationsChanged: (unread) => {
    set({ unread });
    if (get().centerOpen) void get().loadNotifications();
  },

  markRead: async (notificationId, read = true) => {
    try {
      const updated = await api.notifications.read(notificationId, read);
      set((state) => ({
        notifications: state.notifications.map((item) => (item.id === notificationId ? updated : item)),
      }));
    } catch (error) {
      useApp.getState().report(error, "Could not update the notification.");
    }
  },

  markAllRead: async () => {
    try {
      await api.notifications.readAll();
      const now = Date.now();
      set((state) => ({
        unread: 0,
        notifications: state.notifications.map((item) => ({ ...item, read_at: item.read_at ?? now })),
      }));
    } catch (error) {
      useApp.getState().report(error, "Could not mark the notifications read.");
    }
  },

  removeNotification: async (notificationId) => {
    try {
      await api.notifications.remove(notificationId);
      set((state) => ({ notifications: state.notifications.filter((item) => item.id !== notificationId) }));
    } catch (error) {
      useApp.getState().report(error, "Could not delete the notification.");
    }
  },

  loadRules: async () => {
    try {
      set({ rules: await api.rules.list() });
    } catch (error) {
      useApp.getState().report(error, "Could not read the notification rules.");
    }
  },

  saveRule: async (rule, ruleId) => {
    if (ruleId) await api.rules.update(ruleId, rule);
    else await api.rules.create(rule);
    await get().loadRules();
  },

  deleteRule: async (ruleId) => {
    await api.rules.remove(ruleId);
    await get().loadRules();
  },

  resetRules: async () => {
    set({ rules: await api.rules.reset() });
  },
}));

onSessionOpened(() => {
  if (useSupervision.getState().view !== "terminals") useSupervision.getState().setView("terminals");
});

export function resetSupervision(): void {
  eventsRequest = 0;
  useSupervision.setState(INITIAL);
}
