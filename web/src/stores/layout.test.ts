import { describe, expect, it } from "vitest";

import type { GroupNode, Layout, LayoutNode } from "../api/types";
import { DEFAULT_WORKSPACE } from "../api/types";
import {
  LayoutLimit,
  MAX_GROUPS,
  MAX_TABS,
  applyPreset,
  closeGroup,
  closeTab,
  cycleTab,
  focusedGroup,
  groupOf,
  groupsOf,
  moveTab,
  moveTabToNewGroup,
  neighbour,
  openSessions,
  openTab,
  recordRecent,
  resetSizes,
  retainSessions,
  setRatio,
  shapeOf,
  splitGroup,
  toggleMaximize,
  visibleSessions,
  withoutSession,
} from "./layout";

const single = (tabs: string[] = []): Layout => ({
  root: { type: "group", id: "group-1", tabs, active: tabs[0] ?? null },
  focused_group: "group-1",
  maximized_group: null,
});

const group = (id: string, tabs: string[] = [], active = tabs[0] ?? null): GroupNode => ({
  type: "group",
  id,
  tabs,
  active,
});

function nth(layout: Layout, index: number): GroupNode {
  const found = groupsOf(layout.root)[index];
  if (!found) throw new Error(`no group ${index}`);
  return found;
}

function holder(layout: Layout, session: string): string {
  const found = groupOf(layout, session);
  if (!found) throw new Error(`${session} is not open`);
  return found.id;
}

function ids(node: LayoutNode): string[] {
  return node.type === "group" ? [node.id] : [node.id, ...ids(node.children[0]), ...ids(node.children[1])];
}

describe("tabs", () => {
  it("opens a session next to the active tab of the focused group and focuses it", () => {
    let layout = openTab(single(), "a");
    layout = openTab(layout, "b");
    layout = openTab(openTab(layout, "a"), "c");
    expect(focusedGroup(layout)).toMatchObject({ tabs: ["a", "c", "b"], active: "c" });
  });

  it("never shows one session in two tabs", () => {
    let layout = splitGroup(openTab(single(), "a"), "group-1", "horizontal");
    expect(layout.focused_group).toBe("group-2");
    layout = openTab(layout, "a");
    expect(layout.focused_group).toBe("group-1");
    expect(openSessions(layout)).toEqual(["a"]);
    layout = openTab(layout, "a", "group-2");
    expect(groupOf(layout, "a")?.id).toBe("group-2");
    expect(openSessions(layout)).toEqual(["a"]);
  });

  it("closing a tab activates its neighbour and keeps the group", () => {
    let layout = ["a", "b", "c"].reduce((current, id) => openTab(current, id), single());
    layout = closeTab(openTab(layout, "b"), "b");
    expect(focusedGroup(layout)).toMatchObject({ tabs: ["a", "c"], active: "c" });
    layout = closeTab(closeTab(layout, "c"), "a");
    expect(focusedGroup(layout)).toMatchObject({ tabs: [], active: null });
    expect(shapeOf(layout)).toBe("single");
  });

  it("reorders tabs within a group and moves them across groups", () => {
    let layout = ["a", "b", "c"].reduce((current, id) => openTab(current, id), single());
    layout = moveTab(layout, "a", "group-1", 3);
    expect(focusedGroup(layout).tabs).toEqual(["b", "c", "a"]);
    layout = moveTab(layout, "a", "group-1", 0);
    expect(focusedGroup(layout).tabs).toEqual(["a", "b", "c"]);
    layout = splitGroup(layout, "group-1", "vertical");
    layout = moveTab(layout, "b", "group-2");
    expect(groupsOf(layout.root).map((node) => node.tabs)).toEqual([["a", "c"], ["b"]]);
    expect(layout.focused_group).toBe("group-2");
  });

  it("cycles through the tabs of the focused group", () => {
    const layout = ["a", "b", "c"].reduce((current, id) => openTab(current, id), single());
    expect(focusedGroup(cycleTab(layout, 1)).active).toBe("a");
    expect(focusedGroup(cycleTab(layout, -1)).active).toBe("b");
  });

  it("refuses more tabs than a group holds", () => {
    let layout = single();
    for (let index = 0; index < MAX_TABS; index += 1) layout = openTab(layout, `s${index}`);
    expect(() => openTab(layout, "extra")).toThrow(LayoutLimit);
  });
});

describe("groups", () => {
  it("splits a group, moves a tab into a new group and closes groups without losing the rest", () => {
    let layout = ["a", "b"].reduce((current, id) => openTab(current, id), single());
    layout = moveTabToNewGroup(layout, "b", "right");
    expect(shapeOf(layout)).toBe("split");
    expect(groupsOf(layout.root).map((node) => node.tabs)).toEqual([["a"], ["b"]]);
    layout = moveTabToNewGroup(openTab(layout, "a"), "a", "up");
    expect(shapeOf(layout)).toBe("custom");
    expect(new Set(ids(layout.root)).size).toBe(ids(layout.root).length);
    layout = closeGroup(layout, holder(layout, "a"));
    expect(openSessions(layout)).toEqual(["b"]);
    layout = closeGroup(layout, holder(layout, "b"));
    expect(layout.root).toMatchObject({ type: "group", tabs: [] });
  });

  it("refuses more than the maximum number of groups", () => {
    let layout = single();
    for (let index = 1; index < MAX_GROUPS; index += 1) {
      layout = splitGroup(layout, focusedGroup(layout).id, index % 2 ? "horizontal" : "vertical");
    }
    expect(groupsOf(layout.root)).toHaveLength(MAX_GROUPS);
    expect(() => splitGroup(layout, focusedGroup(layout).id, "horizontal")).toThrow(LayoutLimit);
  });

  it("maximizes one group, restores it and resets sizes", () => {
    let layout = splitGroup(openTab(single(), "a"), "group-1", "horizontal");
    layout = openTab(layout, "b");
    layout = setRatio(layout, layout.root.id, 0.95);
    expect(layout.root.type === "split" && layout.root.ratio).toBe(0.9);
    layout = toggleMaximize(layout, "group-1");
    expect(visibleSessions(layout)).toEqual(["a"]);
    layout = openTab(layout, "b");
    expect(layout.maximized_group).toBe("group-2");
    layout = resetSizes(layout);
    expect(layout.maximized_group).toBeNull();
    expect(layout.root.type === "split" && layout.root.ratio).toBe(0.5);
    expect(visibleSessions(layout)).toEqual(["a", "b"]);
  });

  it("finds the neighbouring group in each direction", () => {
    const layout = applyPreset(single(), "quad");
    const [topLeft, topRight, bottomLeft] = groupsOf(layout.root).map((node) => node.id);
    expect(neighbour(layout, "right")).toBe(topRight);
    expect(neighbour(layout, "down")).toBe(bottomLeft);
    expect(neighbour(layout, "left")).toBeNull();
    expect(neighbour({ ...layout, focused_group: topRight ?? null }, "left")).toBe(topLeft);
  });
});

describe("presets", () => {
  it("builds the three presets without closing tabs", () => {
    let layout = ["a", "b"].reduce((current, id) => openTab(current, id), single());
    layout = applyPreset(layout, "quad");
    expect(shapeOf(layout)).toBe("quad");
    expect(groupsOf(layout.root)).toHaveLength(4);
    layout = openTab(layout, "c", nth(layout, 3).id);
    layout = openTab(layout, "d", nth(layout, 1).id);
    layout = applyPreset(layout, "split");
    expect(groupsOf(layout.root).map((node) => node.tabs)).toEqual([
      ["a", "b"],
      ["d", "c"],
    ]);
    layout = applyPreset(layout, "single");
    expect(groupsOf(layout.root).map((node) => node.tabs)).toEqual([["a", "b", "d", "c"]]);
    expect(new Set(ids(layout.root)).size).toBe(ids(layout.root).length);
  });

  it("keeps a preset that is already in place and refuses an overfull merge", () => {
    const layout = applyPreset(single(["a"]), "split");
    expect(applyPreset(layout, "split")).toBe(layout);
    let full = applyPreset(single(), "split");
    for (let index = 0; index < MAX_TABS; index += 1) full = openTab(full, `l${index}`, "group-1");
    full = openTab(full, "r", nth(full, 1).id);
    expect(() => applyPreset(full, "single")).toThrow(LayoutLimit);
  });

  it("keeps the focus on the group that held it", () => {
    let layout = applyPreset(single(["a"]), "quad");
    const last = nth(layout, 3).id;
    layout = openTab({ ...layout, focused_group: last }, "b");
    layout = applyPreset(layout, "split");
    expect(focusedGroup(layout).tabs).toContain("b");
  });
});

describe("workspace state", () => {
  it("drops unknown and duplicated sessions and repairs focus", () => {
    const layout: Layout = {
      root: {
        type: "split",
        id: "split-1",
        direction: "horizontal",
        ratio: 0.5,
        children: [group("left", ["a", "gone", "b"], "gone"), group("right", ["a"])],
      },
      focused_group: "missing",
      maximized_group: "missing",
    };
    const repaired = retainSessions(layout, new Set(["a", "b"]));
    expect(groupsOf(repaired.root).map((node) => [node.tabs, node.active])).toEqual([
      [["a", "b"], "a"],
      [[], null],
    ]);
    expect(repaired.focused_group).toBe("left");
    expect(repaired.maximized_group).toBeNull();
    expect(retainSessions(repaired, new Set(["a", "b"]))).toBe(repaired);
  });

  it("keeps a short list of recent sessions and forgets deleted ones", () => {
    let recent: string[] = [];
    for (let index = 0; index < 20; index += 1) recent = recordRecent(recent, `s${index % 15}`);
    expect(recent).toHaveLength(12);
    expect(recent[0]).toBe("s4");
    expect(recordRecent(recent, "s4")).toBe(recent);
    const workspace = { ...DEFAULT_WORKSPACE, layout: openTab(single(), "s4"), recent_sessions: recent };
    const without = withoutSession(workspace, "s4");
    expect(openSessions(without.layout)).toEqual([]);
    expect(without.recent_sessions).not.toContain("s4");
  });
});
