import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../api/client";
import { execution, notification, overview, row, supervisionEvent } from "../test/supervision";
import { useApp } from "./app";
import {
  MAX_TIMELINE,
  NO_FILTERS,
  matches,
  mergeEvents,
  needsAttention,
  resetSupervision,
  useSupervision,
  visibleRows,
} from "./supervision";

beforeEach(() => resetSupervision());
afterEach(() => vi.restoreAllMocks());

describe("the timeline", () => {
  it("keeps each sequence once, newest first", () => {
    const merged = mergeEvents(
      [supervisionEvent(5), supervisionEvent(3)],
      [supervisionEvent(4), supervisionEvent(5), supervisionEvent(6)],
    );
    expect(merged.map((event) => event.sequence)).toEqual([6, 5, 4, 3]);
  });

  it("returns the same list when nothing is new", () => {
    const current = [supervisionEvent(2)];
    expect(mergeEvents(current, [supervisionEvent(2)])).toBe(current);
  });

  it("keeps a bounded window", () => {
    const many = Array.from({ length: MAX_TIMELINE + 50 }, (_, index) => supervisionEvent(index + 1));
    const merged = mergeEvents([], many);
    expect(merged).toHaveLength(MAX_TIMELINE);
    expect(merged[0]?.sequence).toBe(MAX_TIMELINE + 50);
  });

  it("filters live events like the daemon filters pages", () => {
    const failed = supervisionEvent(1, {
      kind: "session_exited",
      severity: "error",
      summary: "Exited with code 3",
    });
    expect(matches(failed, NO_FILTERS)).toBe(true);
    expect(matches(failed, { ...NO_FILTERS, categories: ["git"] })).toBe(false);
    expect(matches(failed, { ...NO_FILTERS, severities: ["error"] })).toBe(true);
    expect(matches(failed, { ...NO_FILTERS, sessionId: "s-2" })).toBe(false);
    expect(matches(failed, { ...NO_FILTERS, text: "CODE 3" })).toBe(true);
    expect(matches(failed, { ...NO_FILTERS, text: "branch" })).toBe(false);
  });

  it("appends a live event only when it matches the filters", () => {
    useSupervision.setState({ eventsLoaded: true, filters: { ...NO_FILTERS, categories: ["git"] } });
    useSupervision.getState().receive(supervisionEvent(1));
    expect(useSupervision.getState().events).toHaveLength(0);
    useSupervision.getState().receive(supervisionEvent(2, { category: "git", kind: "git_status_changed" }));
    expect(useSupervision.getState().events.map((event) => event.sequence)).toEqual([2]);
  });

  it("reads the whole timeline when the view first opens, even after live events", async () => {
    useSupervision.getState().receive(supervisionEvent(7));
    expect(useSupervision.getState().events).toEqual([]);
    const read = vi.spyOn(api.supervision, "events").mockResolvedValue({
      events: [supervisionEvent(7), supervisionEvent(6), supervisionEvent(5)],
      before: 5,
      after: 7,
      more: false,
      latest: 7,
    });
    useSupervision.getState().setView("activity");
    await vi.waitFor(() => expect(useSupervision.getState().eventsLoaded).toBe(true));
    expect(read).toHaveBeenCalledOnce();
    expect(useSupervision.getState().events.map((event) => event.sequence)).toEqual([7, 6, 5]);
    useSupervision.getState().receive(supervisionEvent(8));
    expect(useSupervision.getState().events.map((event) => event.sequence)).toEqual([8, 7, 6, 5]);
    vi.spyOn(api.supervision, "overview").mockRejectedValue(new Error("not needed"));
    useSupervision.getState().setView("supervision");
    useSupervision.getState().setView("activity");
    expect(read).toHaveBeenCalledOnce();
  });

  it("reads what was missed after a reconnection without duplicates", async () => {
    useSupervision.setState({ eventsLoaded: true, events: [supervisionEvent(10), supervisionEvent(9)] });
    const read = vi
      .spyOn(api.supervision, "events")
      .mockResolvedValueOnce({
        events: [supervisionEvent(10), supervisionEvent(11), supervisionEvent(12)],
        before: 10,
        after: 12,
        more: true,
        latest: 13,
      })
      .mockResolvedValueOnce({
        events: [supervisionEvent(13)],
        before: 13,
        after: 13,
        more: false,
        latest: 13,
      });
    await useSupervision.getState().catchUp();
    expect(read).toHaveBeenNthCalledWith(1, NO_FILTERS, { after: 10 }, 500);
    expect(read).toHaveBeenNthCalledWith(2, NO_FILTERS, { after: 12 }, 500);
    expect(useSupervision.getState().events.map((event) => event.sequence)).toEqual([13, 12, 11, 10, 9]);
  });

  it("loads older pages below the newest ones", async () => {
    useSupervision.setState({ events: [supervisionEvent(20)], before: 20, more: true });
    vi.spyOn(api.supervision, "events").mockResolvedValue({
      events: [supervisionEvent(19), supervisionEvent(18)],
      before: 18,
      after: 19,
      more: false,
      latest: 20,
    });
    await useSupervision.getState().loadOlder();
    const state = useSupervision.getState();
    expect(state.events.map((event) => event.sequence)).toEqual([20, 19, 18]);
    expect(state.more).toBe(false);
    expect(state.before).toBe(18);
  });

  it("ignores a page answered after newer filters", async () => {
    let answer: (page: Awaited<ReturnType<typeof api.supervision.events>>) => void = () => undefined;
    vi.spyOn(api.supervision, "events")
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockResolvedValueOnce({ events: [supervisionEvent(2)], before: 2, after: 2, more: false, latest: 2 });
    const first = useSupervision.getState().loadEvents();
    await useSupervision.getState().loadEvents();
    answer({ events: [supervisionEvent(1)], before: 1, after: 1, more: false, latest: 1 });
    await first;
    expect(useSupervision.getState().events.map((event) => event.sequence)).toEqual([2]);
  });
});

describe("the session table", () => {
  const builder = row({ session_id: "a", name: "Builder" });
  const idle = row({ session_id: "b", name: "Reviewer", activity: "idle" });
  const unknown = row({
    session_id: "c",
    name: "Archivist",
    resources: {
      reading: "unavailable",
      cpu_percent: null,
      memory_bytes: null,
      processes: null,
      sampled_at: null,
      reason: "Not readable",
    },
  });
  const failed = row({
    session_id: "d",
    name: "Deployer",
    status: "exited",
    activity: "ended",
    execution: execution({ state: "exited", stop_reason: "process_exit", exit_code: 3, ended_at: 5_000 }),
    resources: { ...builder.resources, cpu_percent: 99 },
  });
  const all = [builder, idle, unknown, failed];

  it("sorts unmeasured sessions last in both directions", () => {
    const descending = visibleRows(all, "", "all", { key: "cpu", descending: true });
    expect(descending.map((item) => item.name)).toEqual(["Deployer", "Builder", "Reviewer", "Archivist"]);
    const ascending = visibleRows(all, "", "all", { key: "cpu", descending: false });
    expect(ascending.at(-1)?.name).toBe("Archivist");
  });

  it("sorts by name by default", () => {
    expect(visibleRows(all, "", "all", { key: "name", descending: false }).map((item) => item.name)).toEqual([
      "Archivist",
      "Builder",
      "Deployer",
      "Reviewer",
    ]);
  });

  it("filters by text and by state", () => {
    expect(visibleRows(all, "review", "all", { key: "name", descending: false })).toEqual([idle]);
    expect(visibleRows(all, "", "idle", { key: "name", descending: false })).toEqual([idle]);
    expect(visibleRows(all, "", "attention", { key: "name", descending: false })).toEqual([failed]);
    expect(visibleRows(all, "", "ended", { key: "name", descending: false })).toEqual([failed]);
  });

  it("does not treat a stop by the user as needing attention", () => {
    const stopped = row({
      status: "exited",
      execution: execution({ state: "exited", stop_reason: "user_stop", exit_code: 1 }),
    });
    expect(needsAttention(stopped)).toBe(false);
    expect(needsAttention(failed)).toBe(true);
    expect(needsAttention(row({ unread: true }))).toBe(true);
  });

  it("starts a measurement column with the largest value", () => {
    useSupervision.getState().sortBy("memory");
    expect(useSupervision.getState().sort).toEqual({ key: "memory", descending: true });
    useSupervision.getState().sortBy("memory");
    expect(useSupervision.getState().sort.descending).toBe(false);
    useSupervision.getState().sortBy("name");
    expect(useSupervision.getState().sort).toEqual({ key: "name", descending: false });
  });
});

describe("notifications", () => {
  it("counts a notification once however many times it arrives", () => {
    const first = notification("n-1");
    expect(useSupervision.getState().notificationCreated(first)).toBe(true);
    expect(useSupervision.getState().notificationCreated(first)).toBe(false);
    expect(useSupervision.getState().unread).toBe(1);
    expect(useSupervision.getState().notifications).toHaveLength(1);
  });

  it("marks everything read", async () => {
    useSupervision.setState({ notifications: [notification("n-1"), notification("n-2")], unread: 2 });
    const readAll = vi.spyOn(api.notifications, "readAll").mockResolvedValue({ count: 2 });
    await useSupervision.getState().markAllRead();
    expect(readAll).toHaveBeenCalledOnce();
    expect(useSupervision.getState().unread).toBe(0);
    expect(useSupervision.getState().notifications.every((item) => item.read_at !== null)).toBe(true);
  });

  it("follows the unread count announced by the daemon", () => {
    useSupervision.getState().notificationsChanged(7);
    expect(useSupervision.getState().unread).toBe(7);
  });
});

describe("views", () => {
  it("shows the terminals when a session is opened from anywhere", () => {
    useSupervision.setState({ view: "activity" });
    useApp.getState().openSession("s-missing");
    expect(useSupervision.getState().view).toBe("terminals");
  });

  it("reads the overview when supervision is shown", async () => {
    const read = vi.spyOn(api.supervision, "overview").mockResolvedValue({
      ...overview([row()]),
      unread_notifications: 4,
    });
    useSupervision.getState().setView("supervision");
    await vi.waitFor(() => expect(useSupervision.getState().overview).not.toBeNull());
    expect(read).toHaveBeenCalled();
    expect(useSupervision.getState().unread).toBe(4);
  });
});
