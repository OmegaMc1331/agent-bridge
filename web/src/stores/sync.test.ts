import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../api/client";
import type { Workspace } from "../api/types";
import { DEFAULT_WORKSPACE } from "../api/types";
import { type SyncApi, type SyncStore, WorkspaceSync } from "./sync";

class Server implements SyncApi {
  current: Workspace = { ...DEFAULT_WORKSPACE, revision: 0 };
  puts = 0;
  gets = 0;

  async get(): Promise<Workspace> {
    this.gets += 1;
    return this.current;
  }

  async put(workspace: Workspace): Promise<Workspace> {
    this.puts += 1;
    if (workspace.revision !== this.current.revision) {
      throw new ApiError(409, "workspace_conflict", "the workspace was changed in another window");
    }
    this.current = { ...workspace, revision: workspace.revision + 1 };
    return this.current;
  }

  external(change: Partial<Workspace>): number {
    this.current = { ...this.current, ...change, revision: this.current.revision + 1 };
    return this.current.revision;
  }
}

class Store implements SyncStore {
  state: Workspace = { ...DEFAULT_WORKSPACE };
  count = 0;
  conflicts = 0;

  workspace = () => this.state;
  edits = () => this.count;
  adopt = (workspace: Workspace) => {
    this.state = workspace;
  };
  confirm = (revision: number) => {
    this.state = { ...this.state, revision };
  };
  conflict = () => {
    this.conflicts += 1;
  };

  edit(change: Partial<Workspace>, sync: WorkspaceSync) {
    this.state = { ...this.state, ...change };
    this.count += 1;
    sync.changed();
  }
}

describe("workspace sync", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves bursts of changes once and follows the server revision", async () => {
    const server = new Server();
    const store = new Store();
    const sync = new WorkspaceSync(store, server, 100);
    store.edit({ selected_project: "a" }, sync);
    store.edit({ selected_project: "b" }, sync);
    await vi.advanceTimersByTimeAsync(150);
    expect(server.puts).toBe(1);
    expect(store.state.revision).toBe(1);
    expect(server.current.selected_project).toBe("b");
    sync.announce(1);
    await vi.advanceTimersByTimeAsync(10);
    expect(server.gets).toBe(0);
  });

  it("loads a newer workspace announced by another window", async () => {
    const server = new Server();
    const store = new Store();
    const sync = new WorkspaceSync(store, server, 100);
    sync.announce(server.external({ selected_project: "other" }));
    await vi.advanceTimersByTimeAsync(10);
    expect(store.state.selected_project).toBe("other");
    expect(store.state.revision).toBe(1);
  });

  it("refuses to overwrite a newer workspace and reports the conflict", async () => {
    const server = new Server();
    const store = new Store();
    const sync = new WorkspaceSync(store, server, 100);
    server.external({ selected_project: "newer" });
    store.edit({ selected_project: "older" }, sync);
    await vi.advanceTimersByTimeAsync(150);
    expect(server.current.selected_project).toBe("newer");
    expect(store.conflicts).toBe(1);
    expect(store.state).toEqual(server.current);
    store.edit({ selected_project: "after" }, sync);
    await vi.advanceTimersByTimeAsync(150);
    expect(server.current).toMatchObject({ selected_project: "after", revision: 2 });
  });

  it("keeps edits made while a save is in flight", async () => {
    const server = new Server();
    const store = new Store();
    let release: () => void = () => undefined;
    const slow: SyncApi = {
      get: () => server.get(),
      put: (workspace) =>
        new Promise((resolve, reject) => {
          release = () => void server.put(workspace).then(resolve, reject);
        }),
    };
    const sync = new WorkspaceSync(store, slow, 100);
    store.edit({ selected_project: "first" }, sync);
    await vi.advanceTimersByTimeAsync(150);
    store.edit({ selected_project: "second" }, sync);
    release();
    await vi.advanceTimersByTimeAsync(10);
    expect(store.state).toMatchObject({ selected_project: "second", revision: 1 });
    await vi.advanceTimersByTimeAsync(150);
    release();
    await vi.advanceTimersByTimeAsync(10);
    expect(server.current).toMatchObject({ selected_project: "second", revision: 2 });
    expect(store.conflicts).toBe(0);
  });

  it("hands over a pending change when the page is left", () => {
    const server = new Server();
    const store = new Store();
    const sync = new WorkspaceSync(store, server, 100);
    expect(sync.takePending()).toBeNull();
    store.edit({ selected_project: "leaving" }, sync);
    expect(sync.takePending()).toMatchObject({ selected_project: "leaving" });
    expect(sync.takePending()).toBeNull();
  });

  it("hands over a change whose save is still being sent when the page is left", async () => {
    const server = new Server();
    const store = new Store();
    const stuck: SyncApi = { get: () => server.get(), put: () => new Promise(() => undefined) };
    const sync = new WorkspaceSync(store, stuck, 100);
    store.edit({ selected_project: "in flight" }, sync);
    await vi.advanceTimersByTimeAsync(150);
    expect(sync.pending).toBe(true);
    expect(sync.takePending()).toMatchObject({ selected_project: "in flight", revision: 0 });
    expect(sync.takePending()).toBeNull();
  });

  it("hands over a change whose save was cut off when the page is left", async () => {
    const server = new Server();
    const store = new Store();
    let cut = true;
    const leaving: SyncApi = {
      get: () => server.get(),
      put: (workspace) => (cut ? Promise.reject(new TypeError("NetworkError")) : server.put(workspace)),
    };
    const sync = new WorkspaceSync(store, leaving, 100);
    store.edit({ selected_project: "cut off" }, sync);
    await vi.advanceTimersByTimeAsync(150);
    expect(sync.pending).toBe(false);
    expect(sync.takePending()).toMatchObject({ selected_project: "cut off", revision: 0 });
    expect(sync.takePending()).toBeNull();

    cut = false;
    store.edit({ selected_project: "sent" }, sync);
    await vi.advanceTimersByTimeAsync(150);
    expect(server.current).toMatchObject({ selected_project: "sent", revision: 1 });
    expect(sync.takePending()).toBeNull();
  });
});
