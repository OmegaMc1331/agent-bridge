import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, api } from "../api/client";
import type { GitOperation } from "../api/types";
import { list, status, worktree } from "../test/git";
import {
  handleGitEvent,
  isFinished,
  resetGit,
  retain,
  startOperation,
  useGit,
  waitForOperation,
} from "./git";

function operation(overrides: Partial<GitOperation> = {}): GitOperation {
  return {
    id: "op-1",
    kind: "create_worktree",
    project_id: "p-1",
    repository_id: "r-1",
    worktree_id: null,
    request: {},
    state: "running",
    error_code: null,
    error: null,
    created_at: 1,
    finished_at: null,
    ...overrides,
  };
}

beforeEach(() => {
  resetGit();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("git store loading", () => {
  it("runs one status read at a time and repeats once for callers that came in between", async () => {
    let release: () => void = () => undefined;
    const read = vi.spyOn(api.git, "status").mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve(status([]));
        }),
    );
    const first = useGit.getState().loadStatus("w-home");
    const second = useGit.getState().loadStatus("w-home", true);
    const third = useGit.getState().loadStatus("w-home");
    expect(read).toHaveBeenCalledTimes(1);
    expect(useGit.getState().statuses["w-home"]?.loading).toBe(true);
    release();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(read.mock.calls[1]).toEqual(["w-home", true, false]);
    release();
    await Promise.all([first, second, third]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(useGit.getState().statuses["w-home"]).toMatchObject({ loading: false, stale: false, error: null });
  });

  it("keeps the last good status and marks it out of date when a read fails", async () => {
    vi.spyOn(api.git, "status")
      .mockResolvedValueOnce(status([]))
      .mockRejectedValueOnce(new ApiError(503, "git_timeout", "Git did not answer in time."));
    await useGit.getState().loadStatus("w-home");
    await useGit.getState().loadStatus("w-home");
    const entry = useGit.getState().statuses["w-home"];
    expect(entry?.data?.branch).toBe("main");
    expect(entry?.stale).toBe(true);
    expect(entry?.error).toEqual({ code: "git_timeout", message: "Git did not answer in time." });
  });
});

describe("git events", () => {
  it("refreshes only the statuses someone is looking at and marks the others stale", async () => {
    vi.useFakeTimers();
    const read = vi.spyOn(api.git, "status").mockResolvedValue(status([]));
    useGit.setState({
      statuses: {
        watched: { data: status([]), loading: false, error: null, stale: false, at: 1 },
        hidden: { data: status([]), loading: false, error: null, stale: false, at: 1 },
      },
    });
    const release = retain("statuses", "watched");
    handleGitEvent({ type: "git_status_changed", worktree_id: "watched", project_id: "p-1" });
    handleGitEvent({ type: "git_status_changed", worktree_id: "watched", project_id: "p-1" });
    handleGitEvent({ type: "git_status_changed", worktree_id: "hidden", project_id: "p-1" });
    expect(useGit.getState().statuses.hidden?.stale).toBe(true);
    expect(useGit.getState().statuses.watched?.stale).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith("watched", false, true);
    expect(useGit.getState().revisions["worktree:watched"]).toBe(2);
    release();
  });

  it("reloads the working trees of a project when Git reports a change", async () => {
    vi.useFakeTimers();
    const read = vi.spyOn(api.git, "worktrees").mockResolvedValue(list([worktree()]));
    vi.spyOn(api.git, "branches").mockResolvedValue({
      repository_id: "r-1",
      references: [],
      truncated: false,
    });
    useGit.setState({
      worktrees: { "p-1": { data: list([]), loading: false, error: null, stale: false, at: 1 } },
    });
    handleGitEvent({ type: "worktree_created", worktree_id: "w-2", project_id: "p-1", repository_id: "r-1" });
    handleGitEvent({ type: "repository_updated", repository_id: "r-1" });
    await vi.advanceTimersByTimeAsync(200);
    expect(read).toHaveBeenCalledTimes(1);
    expect(useGit.getState().worktrees["p-1"]?.data?.worktrees).toHaveLength(1);
  });

  it("does not read working trees of projects nobody opened", async () => {
    vi.useFakeTimers();
    const read = vi.spyOn(api.git, "worktrees").mockResolvedValue(list([]));
    handleGitEvent({ type: "worktree_removed", worktree_id: "w-2", project_id: "p-9", repository_id: "r-9" });
    await vi.advanceTimersByTimeAsync(200);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("git operations", () => {
  it("finishes as soon as the daemon announces the result", async () => {
    vi.spyOn(api.git, "operation").mockResolvedValue(operation({ state: "succeeded", worktree_id: "w-new" }));
    vi.spyOn(api.git, "worktrees").mockResolvedValue(list([]));
    const waiting = waitForOperation(operation());
    handleGitEvent({
      type: "git_operation_finished",
      operation_id: "op-1",
      kind: "create_worktree",
      project_id: "p-1",
      repository_id: "r-1",
      worktree_id: "w-new",
    });
    const finished = await waiting;
    expect(finished.state).toBe("succeeded");
    expect(finished.worktree_id).toBe("w-new");
    expect(isFinished(finished.state)).toBe(true);
  });

  it("polls when no event arrives and reports failures with their code", async () => {
    vi.useFakeTimers();
    const poll = vi
      .spyOn(api.git, "operation")
      .mockResolvedValueOnce(operation())
      .mockResolvedValueOnce(
        operation({
          state: "failed",
          error_code: "branch_in_use",
          error: "feature/api is checked out elsewhere",
        }),
      );
    const waiting = waitForOperation(operation());
    await vi.advanceTimersByTimeAsync(5000);
    const finished = await waiting;
    expect(poll).toHaveBeenCalledTimes(2);
    expect(finished).toMatchObject({ state: "failed", error_code: "branch_in_use" });
  });

  it("retries a request that never reached the daemon with the same operation id", async () => {
    const ids: string[] = [];
    let calls = 0;
    const result = await startOperation(async (id) => {
      ids.push(id);
      calls += 1;
      if (calls === 1) throw new ApiError(0, "unreachable", "Agent Bridge is not reachable.");
      return operation({ id, state: "succeeded" });
    });
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.state).toBe("succeeded");
  });

  it("does not retry a request the daemon refused", async () => {
    const start = vi.fn(async () => {
      throw new ApiError(409, "repository_busy", "Another Git operation is running.");
    });
    await expect(startOperation(start)).rejects.toMatchObject({ code: "repository_busy" });
    expect(start).toHaveBeenCalledTimes(1);
  });
});

describe("git panel", () => {
  it("remembers the panel between visits", () => {
    useGit.getState().openPanel({ tab: "history", projectId: "p-1", worktreeId: "w-api" });
    useGit.getState().setWidth(100);
    const saved = JSON.parse(localStorage.getItem("agent-bridge.git-panel") ?? "{}") as Record<
      string,
      unknown
    >;
    expect(saved).toMatchObject({
      open: true,
      tab: "history",
      projectId: "p-1",
      worktreeId: "w-api",
      width: 320,
    });
    useGit.getState().closePanel();
    expect(useGit.getState().panel.open).toBe(false);
  });
});
