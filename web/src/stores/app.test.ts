import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "../api/client";
import { DEFAULT_WORKSPACE, type Workspace } from "../api/types";
import { useApp } from "./app";

function daemonHas(workspace: Workspace) {
  vi.spyOn(api, "status").mockResolvedValue({} as never);
  vi.spyOn(api.projects, "list").mockResolvedValue([]);
  vi.spyOn(api.agents, "list").mockResolvedValue([]);
  vi.spyOn(api.agents, "presets").mockResolvedValue([]);
  vi.spyOn(api.sessions, "list").mockResolvedValue([]);
  vi.spyOn(api.workspace, "get").mockResolvedValue(workspace);
  vi.spyOn(api.preferences, "get").mockResolvedValue(useApp.getState().preferences);
  vi.spyOn(api.layouts, "list").mockResolvedValue([]);
}

describe("app store", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps a workspace change the daemon does not have yet when everything is loaded again", async () => {
    useApp.setState({ workspace: { ...DEFAULT_WORKSPACE, revision: 3 }, localEdits: 0, syncedEdits: 0 });
    daemonHas({ ...DEFAULT_WORKSPACE, revision: 3, selected_project: "daemon" });
    await useApp.getState().loadAll();
    expect(useApp.getState().workspace).toMatchObject({ selected_project: "daemon", revision: 3 });

    useApp.getState().changeWorkspace((workspace) => ({ ...workspace, selected_project: "local" }));
    await useApp.getState().loadAll();
    expect(useApp.getState().workspace).toMatchObject({ selected_project: "local", revision: 3 });

    useApp.getState().adoptWorkspace({ ...useApp.getState().workspace, revision: 4 });
    await useApp.getState().loadAll();
    expect(useApp.getState().workspace).toMatchObject({ selected_project: "local", revision: 4 });

    daemonHas({ ...DEFAULT_WORKSPACE, revision: 5, selected_project: "another window" });
    await useApp.getState().loadAll();
    expect(useApp.getState().workspace).toMatchObject({ selected_project: "another window", revision: 5 });
  });
});
