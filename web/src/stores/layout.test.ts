import { describe, expect, it } from "vitest";

import { DEFAULT_WORKSPACE, type WorkspaceState } from "../api/types";
import {
  clearPane,
  normalizeWorkspace,
  openInPane,
  toggleCollapsed,
  withLayout,
  withoutSession,
} from "./layout";

const base = (patch: Partial<WorkspaceState> = {}): WorkspaceState => ({ ...DEFAULT_WORKSPACE, ...patch });

describe("workspace layout", () => {
  it("normalizes pane counts, duplicates, unknown sessions and sizes", () => {
    const state = normalizeWorkspace(
      base({
        layout: "split",
        panes: ["a", "a", "b"],
        maximized_pane: 3,
        pane_sizes: { split: 2, quad_columns: Number.NaN, quad_rows: 0.3 },
        selected_session: "gone",
      }),
      new Set(["a", "b"]),
    );
    expect(state.panes).toEqual(["a", null]);
    expect(state.maximized_pane).toBeNull();
    expect(state.pane_sizes).toEqual({ split: 0.85, quad_columns: 0.5, quad_rows: 0.3 });
    expect(state.selected_session).toBeNull();
  });

  it("keeps visible sessions when switching layouts", () => {
    const quad = withLayout(base({ layout: "single", panes: ["a"] }), "quad");
    expect(quad.panes).toEqual(["a", null, null, null]);
    const split = withLayout(base({ layout: "quad", panes: [null, "b", null, "d"] }), "split");
    expect(split.panes).toEqual(["d", "b"]);
    const single = withLayout(base({ layout: "quad", panes: [null, null, "c", null] }), "single");
    expect(single.panes).toEqual(["c"]);
  });

  it("opens a session in the focused pane or focuses the pane already showing it", () => {
    const state = base({ layout: "split", panes: ["a", null] });
    expect(openInPane(state, "b", 1)).toMatchObject({ pane: 1, workspace: { panes: ["a", "b"] } });
    expect(openInPane(state, "a", 1)).toMatchObject({ pane: 0, workspace: { panes: ["a", null] } });
    expect(openInPane(state, "c", 9)).toMatchObject({ pane: 0, workspace: { panes: ["c", null] } });
  });

  it("removes deleted sessions and cleared panes", () => {
    const state = base({ layout: "split", panes: ["a", "b"], selected_session: "b", maximized_pane: 1 });
    expect(withoutSession(state, "b")).toMatchObject({ panes: ["a", null], selected_session: null });
    expect(clearPane(state, 1)).toMatchObject({
      panes: ["a", null],
      selected_session: null,
      maximized_pane: null,
    });
    expect(clearPane(state, 7)).toBe(state);
  });

  it("toggles collapsed projects", () => {
    const collapsed = toggleCollapsed(base(), "p");
    expect(collapsed.collapsed_projects).toEqual(["p"]);
    expect(toggleCollapsed(collapsed, "p").collapsed_projects).toEqual([]);
  });
});
