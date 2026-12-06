import { describe, expect, it } from "vitest";

import { change, list, session, status, worktree } from "../../test/git";
import { branchLabel, worktreeLabel } from "../../stores/git";
import { changedFiles, relativeTime, sectionChanges, trackingText, visiblePath } from "./format";
import { REMOVED_GROUP, groupByWorktree, worktreeOfSession } from "./tree";

describe("worktree model", () => {
  it("names worktrees and their checkout without ambiguity", () => {
    expect(worktreeLabel(worktree())).toBe("Main workspace");
    expect(worktreeLabel(worktree({ main: false, name: "feature-api" }))).toBe("feature-api");
    expect(branchLabel(worktree({ branch: null, detached: true, head: "0123456789abcdef" }))).toBe(
      "detached at 0123456",
    );
    expect(branchLabel(worktree({ branch: null, head: null }))).toBe("no commit yet");
  });
});

describe("project tree", () => {
  it("keeps a flat list when the project has one working tree", () => {
    const tree = groupByWorktree([session("a"), session("b", { worktree_id: null })], list([worktree()]));
    expect(tree.grouped).toBe(false);
    expect(tree.groups[0]?.sessions.map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("keeps a flat list until the working trees are known", () => {
    const sessions = [session("a", { worktree_id: "w-home" }), session("b", { worktree_id: "w-api" })];
    for (const unknown of [undefined, null]) {
      const tree = groupByWorktree(sessions, unknown);
      expect(tree.grouped).toBe(false);
      expect(tree.groups.map((group) => group.sessions.map((item) => item.id))).toEqual([["a", "b"]]);
    }
  });

  it("groups sessions under their working tree, home first, and keeps removed ones", () => {
    const api = worktree({
      id: "w-api",
      main: false,
      home: false,
      name: "api",
      branch: "feature/api",
      created_at: 3,
    });
    const ui = worktree({
      id: "w-ui",
      main: false,
      home: false,
      name: "ui",
      branch: "feature/ui",
      created_at: 2,
    });
    const tree = groupByWorktree(
      [
        session("in-api", { worktree_id: "w-api" }),
        session("legacy", { worktree_id: null }),
        session("gone", { worktree_id: "w-removed" }),
        session("home", { worktree_id: "w-home" }),
      ],
      list([api, ui, worktree()]),
    );
    expect(tree.grouped).toBe(true);
    expect(tree.groups.map((group) => [group.key, group.sessions.map((item) => item.id)])).toEqual([
      ["w-home", ["legacy", "home"]],
      ["w-ui", []],
      ["w-api", ["in-api"]],
      [REMOVED_GROUP, ["gone"]],
    ]);
  });

  it("finds the working tree of a session", () => {
    const api = worktree({ id: "w-api", home: false, main: false });
    const trees = list([worktree(), api]);
    expect(worktreeOfSession(session("a", { worktree_id: "w-api" }), trees)?.id).toBe("w-api");
    expect(worktreeOfSession(session("b", { worktree_id: null }), trees)?.id).toBe("w-home");
    expect(worktreeOfSession(session("c", { worktree_id: "w-x" }), trees)).toBeNull();
  });
});

describe("git status", () => {
  it("separates conflicts, staged, unstaged and untracked changes", () => {
    const sections = sectionChanges(
      status([
        change({ path: "both.txt", index: "M", worktree: "M", staged: true, unstaged: true }),
        change({ path: "new.txt", index: "A", staged: true }),
        change({ path: "gone.txt", worktree: "D", unstaged: true }),
        change({ path: "to.txt", original_path: "from.txt", kind: "renamed", index: "R", staged: true }),
        change({ path: "clash.txt", kind: "unmerged", index: "U", worktree: "U" }),
        change({ path: "scratch.txt", kind: "untracked", index: "?", worktree: "?" }),
        change({ path: "build.log", kind: "ignored", index: "!", worktree: "!" }),
      ]),
    );
    expect(sections.conflicts.map((item) => [item.change.path, item.letter])).toEqual([["clash.txt", "U"]]);
    expect(sections.staged.map((item) => [item.change.path, item.letter])).toEqual([
      ["both.txt", "M"],
      ["new.txt", "A"],
      ["to.txt", "R"],
    ]);
    expect(sections.unstaged.map((item) => [item.change.path, item.letter])).toEqual([
      ["both.txt", "M"],
      ["gone.txt", "D"],
    ]);
    expect(sections.untracked.map((item) => item.change.path)).toEqual(["scratch.txt"]);
    expect(changedFiles(status([change({ path: "a" }), change({ path: "b", kind: "ignored" })]))).toBe(1);
  });

  it("describes tracking from local refs only", () => {
    expect(trackingText(status([], { upstream: null }))).toBe("No upstream branch");
    expect(trackingText(status([], { upstream: "origin/main", ahead: 2, behind: 1 }))).toBe(
      "2 ahead, 1 behind origin/main (local refs)",
    );
    expect(trackingText(status([], { upstream: "origin/main", ahead: 0, behind: 0 }))).toBe(
      "Up to date with origin/main (local refs)",
    );
    expect(trackingText(status([], { detached: true, branch: null }))).toBeNull();
  });

  it("shows control characters in paths as escapes", () => {
    expect(visiblePath("a\nb\tc\u0001d")).toBe("a\\nb\\tc\\x01d");
    expect(visiblePath("plain/path.txt")).toBe("plain/path.txt");
  });

  it("formats ages", () => {
    const now = 1_000_000_000_000;
    expect(relativeTime(now / 1000 - 10, now)).toBe("just now");
    expect(relativeTime(now / 1000 - 600, now)).toBe("10 min ago");
    expect(relativeTime(now / 1000 - 7200, now)).toBe("2 h ago");
  });
});
