import { describe, expect, it } from "vitest";

import { DEFAULT_WORKSPACE, type Layout, type SavedLayout, type Session } from "../../api/types";
import { useApp } from "../../stores/app";
import { paletteItems } from "../commands/Palette";
import { describeSummary, openSavedLayout, summarize } from "./apply";

function session(id: string): Session {
  return {
    id,
    project_id: "project",
    agent_profile_id: "codex",
    name: id,
    launch_configuration: { profile_id: "codex", profile_name: "Codex", command: "codex", args: [], env: {} },
    cwd: "/work",
    repository_id: null,
    worktree_id: null,
    status: "running",
    error: null,
    started_at: 1,
    ended_at: null,
    exit_code: null,
    exit_signal: null,
    process_id: 1,
    position: 0,
    created_at: 1,
    updated_at: 1,
    live: null,
    unread: false,
  };
}

const layout: Layout = {
  root: {
    type: "split",
    id: "split-1",
    direction: "horizontal",
    ratio: 0.5,
    children: [
      { type: "group", id: "group-1", tabs: ["one", "gone"], active: "gone" },
      { type: "group", id: "group-2", tabs: ["two"], active: "two" },
    ],
  },
  focused_group: "group-2",
  maximized_group: null,
};

const saved: SavedLayout = { id: "saved", name: "Review", layout, created_at: 1, updated_at: 1 };

describe("saved layouts", () => {
  it("open without the sessions that were deleted and say so", () => {
    useApp.setState({
      sessions: { one: session("one"), two: session("two"), three: session("three") },
      workspace: { ...DEFAULT_WORKSPACE, layout: { ...DEFAULT_WORKSPACE.layout } },
      layouts: [saved],
      toasts: [],
    });
    const known = new Set(Object.keys(useApp.getState().sessions));
    expect(describeSummary(summarize(layout, known))).toBe("2 groups · 3 tabs · 1 no longer exists");

    const edits = useApp.getState().localEdits;
    openSavedLayout(saved);
    const state = useApp.getState();
    expect(state.localEdits).toBe(edits + 1);
    expect(state.workspace.layout.root).toEqual({
      ...layout.root,
      children: [
        { type: "group", id: "group-1", tabs: ["one"], active: "one" },
        { type: "group", id: "group-2", tabs: ["two"], active: "two" },
      ],
    });
    expect(state.workspace.layout.focused_group).toBe("group-2");
    expect(state.toasts.at(-1)?.message).toBe(
      "Opened the layout “Review”. 1 session in it was deleted and is left out.",
    );
    expect(Object.keys(state.sessions)).toEqual(["one", "two", "three"]);
  });

  it("are listed in the command palette", () => {
    const item = paletteItems().find((candidate) => candidate.id === "layout.open.saved");
    expect(item?.group).toBe("Open layout");
    expect(item?.detail).toBe("2 groups · 3 tabs · 1 no longer exists");
  });
});
