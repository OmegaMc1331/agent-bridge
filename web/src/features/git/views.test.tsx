import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, api } from "../../api/client";
import type { Commit, DaemonStatus, GitOperation, Project } from "../../api/types";
import { useApp } from "../../stores/app";
import { useDialogs } from "../../stores/dialogs";
import { resetGit, useGit } from "../../stores/git";
import { change, list, session, status, worktree } from "../../test/git";
import { commands } from "../commands/registry";
import { DiffViewer } from "./DiffViewer";
import { CreateWorktreeDialog, RemoveWorktreeDialog, SwitchBranchDialog } from "./GitDialogs";
import { BranchesView, ChangesView, HistoryView } from "./Views";

const PROJECT: Project = {
  id: "p-1",
  name: "Sendroom",
  path: "/work/repo",
  remote_url: null,
  position: 0,
  favorite: false,
  created_at: 1,
  updated_at: 1,
  repository_id: "r-1",
  git: {
    available: true,
    root: "/work/repo",
    branch: "main",
    head: "a".repeat(40),
    detached: false,
    linked_worktree: false,
    error_code: null,
    error: null,
  },
};

function daemonStatus(worktrees = true): DaemonStatus {
  return {
    version: "0.3.0",
    pid: 1,
    port: 1,
    url: "http://127.0.0.1:1",
    started_at: 1,
    data_dir: "/data",
    log_dir: "/logs",
    os: "windows",
    arch: "x86_64",
    git: {
      available: true,
      version: worktrees ? "2.55.0" : "2.30.0",
      worktrees,
      minimum_for_worktrees: "2.36.0",
      processes: 0,
    },
    sessions: { active: 0, total: 0 },
  };
}

function commit(index: number, overrides: Partial<Commit> = {}): Commit {
  const oid = index.toString(16).padStart(40, "0");
  return {
    oid,
    short: oid.slice(0, 7),
    parents: [(index + 1).toString(16).padStart(40, "0")],
    author_name: "Ada",
    author_email: "ada@example.invalid",
    authored_at: 1_700_000_000,
    committer_name: "Ada",
    committed_at: 1_700_000_000,
    subject: `step ${index}`,
    body: "",
    ...overrides,
  };
}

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
  useDialogs.setState({ stack: [] });
  useApp.setState({ projects: [PROJECT], sessions: {}, status: daemonStatus(), toasts: [] });
});

describe("changes panel", () => {
  it("lists changes by section with counts and opens the matching diff", async () => {
    vi.spyOn(api.git, "status").mockResolvedValue(
      status([
        change({ path: "src/api/auth.ts", index: "A", staged: true, added: 12, deleted: 0 }),
        change({ path: "src/api/routes.ts", worktree: "M", unstaged: true, added: 3, deleted: 1 }),
        change({ path: "scratch.txt", kind: "untracked", index: "?", worktree: "?" }),
      ]),
    );
    const onOpen = vi.fn();
    render(<ChangesView worktree={worktree()} onOpen={onOpen} />);
    expect(await screen.findByText("3 files changed · No upstream branch")).toBeInTheDocument();
    const staged = screen.getByRole("region", { name: "Staged" });
    const unstaged = screen.getByRole("region", { name: "Unstaged" });
    expect(within(staged).getByText("auth.ts")).toBeInTheDocument();
    expect(within(unstaged).getByText("+3")).toBeInTheDocument();
    expect(within(unstaged).getByText("−1")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Untracked" })).toHaveTextContent("scratch.txt");
    fireEvent.click(within(staged).getByRole("button", { name: /auth\.ts/ }));
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "diff", staged: true, untracked: false, letter: "A" }),
    );
  });

  it("moves between files with the arrow keys", async () => {
    vi.spyOn(api.git, "status").mockResolvedValue(
      status([
        change({ path: "a.txt", worktree: "M", unstaged: true }),
        change({ path: "b.txt", worktree: "M", unstaged: true }),
      ]),
    );
    render(<ChangesView worktree={worktree()} onOpen={() => undefined} />);
    const first = await screen.findByRole("button", { name: /a\.txt/ });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(screen.getByRole("button", { name: /b\.txt/ })).toHaveFocus();
    fireEvent.keyDown(document.activeElement as Element, { key: "Home" });
    expect(first).toHaveFocus();
  });

  it("says when the status could not be read and offers to try again", async () => {
    const read = vi
      .spyOn(api.git, "status")
      .mockRejectedValueOnce(new ApiError(503, "git_timeout", "Git did not answer in time."))
      .mockResolvedValueOnce(status([]));
    render(<ChangesView worktree={worktree()} onOpen={() => undefined} />);
    expect(await screen.findByText(/Git did not answer in time/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("The working tree is clean.")).toBeInTheDocument();
    expect(read).toHaveBeenLastCalledWith("w-home", true, false);
  });

  it("marks an out-of-date status and reports operations in progress", async () => {
    vi.spyOn(api.git, "status").mockResolvedValue(status([], { operations: ["merge"] }));
    render(<ChangesView worktree={worktree()} onOpen={() => undefined} />);
    expect(await screen.findByText(/A merge is in progress/)).toBeInTheDocument();
    act(() => {
      useGit.setState((state) => ({
        statuses: {
          ...state.statuses,
          "w-home": {
            data: state.statuses["w-home"]?.data ?? null,
            error: null,
            at: 1,
            stale: true,
            loading: true,
          },
        },
      }));
    });
    expect(screen.getByText("Changed on disk, refreshing…")).toBeInTheDocument();
  });

  it("explains a missing working tree instead of reading it", () => {
    const read = vi.spyOn(api.git, "status");
    render(
      <ChangesView
        worktree={worktree({ state: "missing", home: false, main: false })}
        onOpen={() => undefined}
      />,
    );
    expect(screen.getByText("The folder of this working tree is missing.")).toBeInTheDocument();
    expect(screen.getByText(/Nothing was deleted/)).toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
  });
});

describe("diff viewer", () => {
  const patch = (text: string, overrides = {}) => ({
    text,
    bytes: text.length,
    lines: text.split("\n").length,
    truncated: false,
    binary: false,
    ...overrides,
  });

  it("renders file content as text, never as markup", () => {
    const text = [
      "diff --git a/x.html b/x.html",
      "--- a/x.html",
      "+++ b/x.html",
      "@@ -1 +1 @@",
      "-<b>old</b>",
      '+<img src=x onerror="alert(1)">',
    ].join("\n");
    const { container } = render(<DiffViewer patch={patch(text)} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(screen.getByText('<img src=x onerror="alert(1)">')).toBeInTheDocument();
  });

  it("never presents a truncated or binary diff as complete", () => {
    const { rerender } = render(
      <DiffViewer patch={patch("diff --git a/a b/a\n@@ -1 +1 @@\n-a\n+b", { truncated: true })} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(/This diff is incomplete/);
    rerender(<DiffViewer patch={patch("", { binary: true })} />);
    expect(screen.getByText("Binary file. No text diff is shown.")).toBeInTheDocument();
  });

  it("switches between unified and side by side layouts", async () => {
    const user = userEvent.setup();
    render(<DiffViewer patch={patch("diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-left\n+right")} />);
    const viewer = screen.getByTestId("diff-viewer");
    expect(viewer).toHaveAttribute("data-mode", "unified");
    await user.click(screen.getByRole("radio", { name: /Side by side/ }));
    expect(viewer).toHaveAttribute("data-mode", "split");
    expect(screen.getByRole("table", { name: "Diff lines side by side" })).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /Unified/ }));
  });

  it("does not follow symbolic links of untracked files", () => {
    render(
      <DiffViewer file={{ text: "", bytes: 0, truncated: false, binary: false, link: "../../etc/passwd" }} />,
    );
    expect(screen.getByText(/Its target is not read/)).toBeInTheDocument();
  });
});

describe("history panel", () => {
  it("pages through history from the commit it started at", async () => {
    const head = commit(1);
    const first = Array.from({ length: 100 }, (_, index) => commit(index + 1));
    const read = vi
      .spyOn(api.git, "history")
      .mockResolvedValueOnce({
        head: head.oid,
        branch: "main",
        start: head.oid,
        commits: first,
        more: true,
        shallow: false,
        refs: { [head.oid]: [{ name: "main", kind: "branch" }] },
      })
      .mockResolvedValueOnce({
        head: head.oid,
        branch: "main",
        start: head.oid,
        commits: [commit(101, { parents: [] }), commit(102, { parents: ["a", "b"], subject: "Merge topic" })],
        more: false,
        shallow: true,
        refs: {},
      });
    render(<HistoryView worktree={worktree()} onOpen={() => undefined} />);
    expect(await screen.findByText("step 1")).toBeInTheDocument();
    expect(screen.getByText("HEAD")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Load 100 more" }));
    expect(await screen.findByText("Merge topic")).toBeInTheDocument();
    expect(read).toHaveBeenLastCalledWith("w-home", { start: head.oid, skip: 100, limit: 100 });
    expect(screen.getByText("root")).toBeInTheDocument();
    expect(screen.getByLabelText("Merge commit")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Load 100 more/ })).toBeNull();
  });
});

describe("branches panel", () => {
  it("shows where branches are checked out and compares from a common ancestor", async () => {
    const api_ = worktree({ id: "w-api", home: false, main: false, name: "api", branch: "feature/api" });
    vi.spyOn(api.git, "branches").mockResolvedValue({
      repository_id: "r-1",
      truncated: false,
      references: [
        {
          name: "refs/heads/main",
          short: "main",
          kind: "branch",
          oid: "1".repeat(40),
          upstream: null,
          date: 1,
          subject: "init",
          worktree: "/work/repo",
          worktree_id: "w-home",
        },
        {
          name: "refs/heads/feature/api",
          short: "feature/api",
          kind: "branch",
          oid: "2".repeat(40),
          upstream: null,
          date: 1,
          subject: "api",
          worktree: "/work/repo.worktrees/api",
          worktree_id: "w-api",
        },
        {
          name: "refs/remotes/origin/main",
          short: "origin/main",
          kind: "remote",
          oid: "1".repeat(40),
          upstream: null,
          date: 1,
          subject: "init",
          worktree: null,
          worktree_id: null,
        },
      ],
    });
    const onOpen = vi.fn();
    render(
      <BranchesView project={PROJECT} worktree={api_} list={list([worktree(), api_])} onOpen={onOpen} />,
    );
    expect(await screen.findByText("in Main workspace")).toBeInTheDocument();
    expect(screen.getByText("in api")).toBeInTheDocument();
    expect(screen.getByLabelText("Base reference")).toHaveValue("main");
    expect(screen.getByLabelText("Compared reference")).toHaveValue("feature/api");
    fireEvent.click(screen.getByRole("button", { name: /Compare$/ }));
    expect(onOpen).toHaveBeenCalledWith({
      kind: "compare",
      repositoryId: "r-1",
      base: "main",
      head: "feature/api",
      mode: "merge_base",
    });
    fireEvent.click(screen.getByLabelText("Direct"));
    fireEvent.click(screen.getByRole("button", { name: /Compare$/ }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "direct" }));
    expect(screen.queryByText("origin/main")).toBeNull();
  });
});

describe("worktree dialogs", () => {
  beforeEach(() => {
    vi.spyOn(api.git, "worktrees").mockResolvedValue(list([worktree()]));
    vi.spyOn(api.git, "branches").mockResolvedValue({
      repository_id: "r-1",
      references: [],
      truncated: false,
    });
  });

  it("shows the planned folder and reports a branch that already exists on the branch field", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const plan = vi
      .spyOn(api.git, "plan")
      .mockRejectedValueOnce(new ApiError(409, "branch_exists", "a branch named main already exists"))
      .mockResolvedValue({
        path: "/work/repo.worktrees/feature-api",
        default_path: true,
        mode: "new_branch",
        branch: "feature/api",
        start: "main",
        start_oid: "a".repeat(40),
      });
    const create = vi.spyOn(api.git, "create").mockResolvedValue(operation());
    vi.spyOn(api.git, "operation").mockResolvedValue(operation({ state: "succeeded", worktree_id: "w-new" }));
    const onClose = vi.fn();
    render(<CreateWorktreeDialog projectId="p-1" onClose={onClose} />);
    const name = await screen.findByLabelText("Branch name");
    fireEvent.change(name, { target: { value: "main" } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(await screen.findByText("a branch named main already exists")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create working tree" })).toBeDisabled();
    fireEvent.change(name, { target: { value: "feature/api" } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(await screen.findByText("/work/repo.worktrees/feature-api")).toBeInTheDocument();
    expect(plan).toHaveBeenLastCalledWith("p-1", {
      mode: "new_branch",
      branch: "feature/api",
      start: "main",
    });
    fireEvent.click(screen.getByRole("button", { name: "Create working tree" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(create).toHaveBeenCalledWith(
      "p-1",
      expect.objectContaining({
        mode: "new_branch",
        branch: "feature/api",
        start: "a".repeat(40),
        path: "/work/repo.worktrees/feature-api",
      }),
    );
    expect(create.mock.calls[0]?.[1].operation_id).toMatch(/^[0-9a-f-]{36}$/);
    vi.useRealTimers();
  });

  it("lists what prevents a removal and never removes without explicit confirmation", async () => {
    const managed = worktree({
      id: "w-api",
      home: false,
      main: false,
      origin: "managed",
      name: "api",
      branch: "feature/api",
    });
    vi.spyOn(api.git, "removal").mockResolvedValueOnce({
      worktree_id: "w-api",
      path: managed.path,
      origin: "managed",
      branch: "feature/api",
      head: "b".repeat(40),
      allowed: false,
      forgettable: false,
      blockers: [
        { code: "active_sessions", message: "A session is running in this working tree." },
        { code: "untracked_files", message: "It has 2 untracked files." },
      ],
    });
    const remove = vi.spyOn(api.git, "remove");
    render(<RemoveWorktreeDialog worktree={managed} onClose={() => undefined} />);
    const blockers = await screen.findByTestId("removal-blockers");
    expect(
      within(blockers)
        .getAllByRole("listitem")
        .map((item) => item.dataset.code),
    ).toEqual(["active_sessions", "untracked_files"]);
    expect(screen.getByRole("button", { name: "Remove folder" })).toBeDisabled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("asks for confirmation before removing a clean managed working tree and keeps its branch", async () => {
    const managed = worktree({
      id: "w-api",
      home: false,
      main: false,
      origin: "managed",
      name: "api",
      branch: "feature/api",
    });
    vi.spyOn(api.git, "removal").mockResolvedValue({
      worktree_id: "w-api",
      path: managed.path,
      origin: "managed",
      branch: "feature/api",
      head: "b".repeat(40),
      allowed: true,
      forgettable: false,
      blockers: [],
    });
    const remove = vi.spyOn(api.git, "remove").mockResolvedValue(operation({ kind: "remove_worktree" }));
    vi.spyOn(api.git, "operation").mockResolvedValue(
      operation({ kind: "remove_worktree", state: "succeeded" }),
    );
    const onClose = vi.fn();
    render(<RemoveWorktreeDialog worktree={managed} onClose={onClose} />);
    const button = await screen.findByRole("button", { name: "Remove folder" });
    expect(screen.getByText(/is kept/)).toBeInTheDocument();
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Delete this folder"));
    fireEvent.click(button);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(remove).toHaveBeenCalledWith(
      "w-api",
      expect.objectContaining({ path: managed.path, head: "b".repeat(40) }),
    );
  });

  it("refuses to switch the branch of a working tree with a running session", async () => {
    vi.spyOn(api.git, "status").mockResolvedValue(status([]));
    useApp.setState({ sessions: { s: session("s", { status: "running" }) } });
    render(<SwitchBranchDialog worktree={worktree()} onClose={() => undefined} />);
    expect(await screen.findByText(/A session is running in this working tree/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Switch" })).toBeDisabled();
  });
});

describe("git commands", () => {
  const byId = (id: string) => {
    const found = commands().find((command) => command.id === id);
    if (!found) throw new Error(`no command ${id}`);
    return found;
  };

  it("are listed in the palette and explain why they are unavailable", () => {
    const ids = commands()
      .filter((command) => command.category === "Git")
      .map((command) => command.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "git.create-worktree",
        "git.import-worktree",
        "git.switch-view",
        "git.new-session",
        "git.create-branch",
        "git.switch-branch",
        "git.refresh",
        "git.show-changes",
        "git.show-history",
        "git.compare",
        "git.remove-worktree",
        "git.forget-worktree",
      ]),
    );
    useApp.setState({ status: daemonStatus(false) });
    expect(byId("git.create-worktree").disabled?.()).toMatch(/Git 2\.36\.0 or later is needed/);
  });

  it("open a confirmation instead of removing or forgetting directly", () => {
    vi.spyOn(api.git, "worktrees").mockResolvedValue(list([]));
    const managed = worktree({ id: "w-api", home: false, main: false, origin: "managed", name: "api" });
    useGit.setState({
      worktrees: {
        "p-1": { data: list([worktree(), managed]), loading: false, error: null, stale: false, at: 1 },
      },
    });
    useGit.getState().openPanel({ projectId: "p-1", worktreeId: "w-home" });
    expect(byId("git.remove-worktree").disabled?.()).toMatch(/main working tree/);
    useGit.getState().showWorktree("p-1", "w-api");
    expect(byId("git.remove-worktree").disabled?.()).toBeNull();
    expect(byId("git.forget-worktree").disabled?.()).toMatch(/remove it instead/);
    const remove = vi.spyOn(api.git, "remove");
    byId("git.remove-worktree").run();
    expect(useDialogs.getState().stack.map((dialog) => dialog.kind)).toEqual(["remove-worktree"]);
    expect(remove).not.toHaveBeenCalled();
  });
});
