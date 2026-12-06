import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api/client";
import { DEFAULT_PREFERENCES, type Project } from "../../api/types";
import { useApp } from "../../stores/app";
import { resetSupervision, useSupervision } from "../../stores/supervision";
import { session } from "../../test/git";
import {
  accessibilityViolations,
  execution,
  notification,
  overview,
  row,
  rule,
  supervisionEvent,
} from "../../test/supervision";
import { SupervisionSettings } from "../settings/SupervisionSettings";
import { ActivityView } from "./ActivityView";
import { notificationArrived } from "./live";
import { NotificationButton, NotificationCenter } from "./NotificationCenter";
import { SupervisionView } from "./SupervisionView";

const PROJECT = { id: "p-1", name: "Sendroom" } as Project;

const builder = row({ session_id: "s-1", name: "Builder" });
const reviewer = row({
  session_id: "s-2",
  name: "Reviewer",
  activity: "idle",
  since_output_ms: 400_000,
  resources: {
    reading: "unavailable",
    cpu_percent: null,
    memory_bytes: null,
    processes: null,
    sampled_at: null,
    reason: "The processes of this session cannot be read.",
  },
  execution: execution({ id: "x-2", session_id: "s-2", started_at: 2_000 }),
});
const crashed = row({
  session_id: "s-3",
  name: "Deployer",
  status: "exited",
  activity: "ended",
  running_for_ms: null,
  execution: execution({
    id: "x-3",
    session_id: "s-3",
    state: "exited",
    stop_reason: "process_exit",
    exit_code: 3,
    ended_at: 5_000,
  }),
  resources: {
    reading: "disabled",
    cpu_percent: null,
    memory_bytes: null,
    processes: null,
    sampled_at: null,
    reason: null,
  },
});

beforeEach(() => {
  resetSupervision();
  useApp.setState({
    projects: [PROJECT],
    sessions: {
      "s-1": session("s-1", { name: "Builder" }),
      "s-2": session("s-2", { name: "Reviewer" }),
      "s-3": session("s-3", { name: "Deployer" }),
    },
    preferences: DEFAULT_PREFERENCES,
  });
  vi.spyOn(api.supervision, "overview").mockResolvedValue(overview([builder, reviewer, crashed]));
  vi.spyOn(api.supervision, "metrics").mockResolvedValue({
    session_id: "s-1",
    execution_id: "x-1",
    range: "5m",
    enabled: true,
    latest: null,
    reason: null,
    interval_ms: 2000,
    points: [
      { at: 1, cpu_percent: 10, memory_bytes: 1_000_000, processes: 2, reading: "measured" },
      { at: 2, cpu_percent: 30, memory_bytes: 2_000_000, processes: 2, reading: "measured" },
    ],
  });
  vi.spyOn(api.supervision, "executions").mockResolvedValue([
    execution({ number: 2 }),
    execution({ id: "x-0", number: 1, state: "exited", stop_reason: "restart", exit_code: 0, ended_at: 900 }),
  ]);
});

afterEach(() => vi.restoreAllMocks());

function names(): string[] {
  return screen
    .getAllByTestId("supervision-row")
    .map((item) => within(item).getAllByRole("cell")[0]?.textContent ?? "");
}

describe("the supervision view", () => {
  it("lists every session with what is known and nothing invented", async () => {
    const { container } = render(<SupervisionView />);
    await waitFor(() => expect(screen.getAllByTestId("supervision-row")).toHaveLength(3));
    const unmeasured = screen
      .getAllByTestId("supervision-row")
      .find((item) => item.textContent?.includes("Reviewer")) as HTMLElement;
    expect(within(unmeasured).queryByText("0%")).toBeNull();
    expect(within(unmeasured).getAllByText("—").length).toBeGreaterThanOrEqual(2);
    expect(within(unmeasured).getByText("No output")).toBeInTheDocument();
    expect(screen.getByText("Exited with code 3")).toBeInTheDocument();
    expect(screen.getAllByText("Unknown")).toHaveLength(3);
    expect(await accessibilityViolations(container)).toEqual([]);
  });

  it("sorts by a column and filters by name and state", async () => {
    const user = userEvent.setup();
    render(<SupervisionView />);
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(names()[0]).toContain("Builder");
    await user.click(screen.getByRole("button", { name: "CPU" }));
    expect(screen.getByRole("columnheader", { name: "CPU" })).toHaveAttribute("aria-sort", "descending");
    expect(names().at(-1)).not.toContain("Builder");
    await user.type(screen.getByRole("searchbox", { name: "Filter sessions" }), "rev");
    expect(names()).toHaveLength(1);
    expect(screen.getByText("1 of 3 sessions")).toBeInTheDocument();
    await user.clear(screen.getByRole("searchbox", { name: "Filter sessions" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Show" }), "attention");
    expect(names()).toEqual([expect.stringContaining("Deployer")]);
  });

  it("opens the details of a session from the keyboard", async () => {
    const user = userEvent.setup();
    const { container } = render(<SupervisionView />);
    await waitFor(() => expect(names()).toHaveLength(3));
    const first = screen.getAllByTestId("supervision-row")[0] as HTMLElement;
    first.focus();
    await user.keyboard("{ArrowDown}");
    expect(useSupervision.getState().selected).toBe("s-3");
    await user.keyboard("{ArrowUp}{Enter}");
    const detail = await screen.findByTestId("supervision-detail");
    expect(within(detail).getByText(/no integration reports what this agent is doing/)).toBeInTheDocument();
    await waitFor(() => expect(within(detail).getAllByTestId("run-row")).toHaveLength(2));
    expect(within(detail).getByText("Restarted (code 0)")).toBeInTheDocument();
    expect(within(detail).getByRole("img", { name: /CPU \(% of one core\): 30%/ })).toBeInTheDocument();
    expect(await accessibilityViolations(container)).toEqual([]);
  });

  it("opens the existing terminal without creating a session", async () => {
    const user = userEvent.setup();
    const create = vi.spyOn(api.sessions, "create");
    const open = vi.spyOn(useApp.getState(), "openSession").mockImplementation(() => undefined);
    useSupervision.setState({ view: "supervision", selected: "s-1" });
    render(<SupervisionView />);
    await user.click(await screen.findByRole("button", { name: "Open terminal" }));
    expect(open).toHaveBeenCalledWith("s-1");
    expect(create).not.toHaveBeenCalled();
  });
});

describe("the activity view", () => {
  beforeEach(() => {
    vi.spyOn(api.supervision, "events").mockResolvedValue({
      events: [
        supervisionEvent(3, { kind: "session_exited", severity: "error", summary: "Exited with code 3" }),
        supervisionEvent(2, {
          kind: "git_status_changed",
          category: "git",
          session_id: null,
          execution_id: null,
          subject: "feature-a",
          summary: "2 changed files",
        }),
      ],
      before: 2,
      after: 3,
      more: true,
      latest: 3,
    });
  });

  it("shows events newest first and pages older ones", async () => {
    const user = userEvent.setup();
    const { container } = render(<ActivityView />);
    await act(() => useSupervision.getState().loadEvents());
    expect(screen.getAllByTestId("activity-event").map((item) => item.dataset.sequence)).toEqual(["3", "2"]);
    expect(screen.getByRole("button", { name: "Builder" })).toBeInTheDocument();
    expect(screen.getByText("feature-a").tagName).not.toBe("BUTTON");
    vi.mocked(api.supervision.events).mockResolvedValueOnce({
      events: [supervisionEvent(1)],
      before: 1,
      after: 1,
      more: false,
      latest: 3,
    });
    await user.click(screen.getByRole("button", { name: "Load older events" }));
    await waitFor(() => expect(screen.getAllByTestId("activity-event")).toHaveLength(3));
    expect(screen.queryByRole("button", { name: "Load older events" })).toBeNull();
    expect(await accessibilityViolations(container)).toEqual([]);
  });

  it("asks the daemon again when a filter changes", async () => {
    const user = userEvent.setup();
    render(<ActivityView />);
    await act(() => useSupervision.getState().loadEvents());
    await user.click(screen.getByRole("button", { name: "Git" }));
    expect(screen.getByRole("button", { name: "Git" })).toHaveAttribute("aria-pressed", "true");
    expect(api.supervision.events).toHaveBeenLastCalledWith(expect.objectContaining({ categories: ["git"] }));
  });

  it("names a deleted session without linking to it", async () => {
    useApp.setState({ sessions: {} });
    render(<ActivityView />);
    await act(() => useSupervision.getState().loadEvents());
    expect(screen.queryByRole("button", { name: "Builder" })).toBeNull();
    expect(screen.getByText("Builder")).toBeInTheDocument();
  });
});

describe("notifications", () => {
  beforeEach(() => {
    vi.spyOn(api.notifications, "list").mockResolvedValue({
      notifications: [
        notification("n-2", { read_at: null }),
        notification("n-1", { read_at: 5, severity: "info", title: "Reviewer is quiet" }),
      ],
      unread: 1,
      before: null,
      more: false,
    });
  });

  it("shows the unread count on the bell and lists notifications", async () => {
    const user = userEvent.setup();
    useSupervision.setState({ unread: 1 });
    const { container } = render(
      <>
        <NotificationButton />
        <NotificationCenter />
      </>,
    );
    expect(screen.getByTestId("unread-notifications")).toHaveTextContent("1");
    await user.click(screen.getByRole("button", { name: "Notifications, 1 unread" }));
    const center = await screen.findByRole("dialog", { name: "Notifications" });
    await waitFor(() => expect(within(center).getAllByTestId("notification")).toHaveLength(2));
    expect(within(center).getAllByTestId("notification")[0]).toHaveAttribute("data-unread", "true");
    expect(await accessibilityViolations(container)).toEqual([]);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens the session of a notification and marks it read", async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(useApp.getState(), "openSession").mockImplementation(() => undefined);
    const read = vi
      .spyOn(api.notifications, "read")
      .mockImplementation(async (id) => notification(id, { read_at: 9 }));
    useSupervision.getState().setCenterOpen(true);
    render(<NotificationCenter />);
    await user.click(await screen.findByRole("button", { name: /Builder exited/ }));
    expect(open).toHaveBeenCalledWith("s-1");
    expect(read).toHaveBeenCalledWith("n-2", true);
    expect(useSupervision.getState().centerOpen).toBe(false);
  });

  it("explains a refused permission and keeps the list working", async () => {
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("Notification", { permission: "denied", requestPermission: vi.fn() });
    useApp.setState({
      preferences: {
        ...DEFAULT_PREFERENCES,
        supervision: { ...DEFAULT_PREFERENCES.supervision, desktop_notifications: true },
      },
    });
    useSupervision.getState().setCenterOpen(true);
    render(<NotificationCenter />);
    expect(await screen.findByTestId("desktop-status")).toHaveTextContent("blocks notifications");
    await waitFor(() => expect(screen.getAllByTestId("notification")).toHaveLength(2));
    vi.unstubAllGlobals();
  });

  it("shows a toast for a notification arriving in a visible tab", () => {
    const notify = vi.spyOn(useApp.getState(), "notify");
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    notificationArrived(notification("n-9"));
    notificationArrived(notification("n-9"));
    expect(notify).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith("Builder exited: Exited with code 3", "error");
    expect(useSupervision.getState().unread).toBe(1);
  });

  it("announces a notification that a list read brought before its own message", () => {
    const notify = vi.spyOn(useApp.getState(), "notify");
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    // The center was open: a reload after another change already listed it.
    useSupervision.setState({ notifications: [notification("n-10")], unread: 1 });
    notificationArrived(notification("n-10"));
    notificationArrived(notification("n-10"));
    expect(notify).toHaveBeenCalledOnce();
    expect(useSupervision.getState().notifications).toHaveLength(1);
    expect(useSupervision.getState().unread).toBe(1);
  });
});

describe("supervision settings", () => {
  beforeEach(() => {
    vi.spyOn(api.rules, "list").mockResolvedValue([
      rule("r-1"),
      rule("r-2", {
        name: "Busy",
        builtin: false,
        trigger: { type: "cpu_above", percent: 150, seconds: 30 },
        desktop: false,
      }),
    ]);
  });

  it("lists the rules and only lets custom ones be deleted", async () => {
    const { container } = render(<SupervisionSettings />);
    await waitFor(() => expect(screen.getAllByTestId("rule")).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "Delete the rule Unexpected exit" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete the rule Busy" })).toBeInTheDocument();
    expect(screen.getByText("CPU above 150% for 30 s · Everywhere")).toBeInTheDocument();
    expect(await accessibilityViolations(container)).toEqual([]);
  });

  it("saves the silence threshold", async () => {
    const user = userEvent.setup();
    const update = vi.spyOn(useApp.getState(), "updatePreferences").mockResolvedValue();
    render(<SupervisionSettings />);
    await user.selectOptions(screen.getByRole("combobox", { name: "Silence threshold" }), "60");
    expect(update).toHaveBeenCalledWith({ supervision: { silence_seconds: 60 } });
  });

  it("adds a rule scoped to one session", async () => {
    const user = userEvent.setup();
    const create = vi.spyOn(api.rules, "create").mockResolvedValue(rule("r-3", { builtin: false }));
    render(<SupervisionSettings />);
    await user.click(screen.getByRole("button", { name: "Add" }));
    const form = screen.getByRole("form", { name: "New notification rule" });
    await user.selectOptions(within(form).getByRole("combobox", { name: "When" }), "silence");
    await user.selectOptions(within(form).getByRole("combobox", { name: "Applies to" }), "session");
    await user.selectOptions(within(form).getByRole("combobox", { name: "One session" }), "s-2");
    // The settings dialog is a form already; a nested one would reload the page.
    expect(document.querySelector("form")).toBeNull();
    await user.click(within(form).getByRole("button", { name: "Add rule" }));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      trigger: { type: "silence" },
      scope: { kind: "session", id: "s-2" },
      center: true,
      enabled: true,
    });
  });
});
