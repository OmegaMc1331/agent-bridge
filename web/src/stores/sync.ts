import { ApiError } from "../api/client";
import type { Workspace } from "../api/types";

export interface SyncStore {
  workspace(): Workspace;
  edits(): number;
  adopt(workspace: Workspace): void;
  confirm(revision: number): void;
  conflict(): void;
}

export interface SyncApi {
  get(): Promise<Workspace>;
  put(workspace: Workspace): Promise<Workspace>;
}

export const SAVE_DELAY = 400;

export class WorkspaceSync {
  private readonly store: SyncStore;
  private readonly api: SyncApi;
  private readonly delay: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private saving = false;
  private unsent = false;
  private fetching = false;
  private again = false;
  private announced = 0;
  private stopped = false;
  private handedOver = -1;

  constructor(store: SyncStore, api: SyncApi, delay = SAVE_DELAY) {
    this.store = store;
    this.api = api;
    this.delay = delay;
  }

  get pending(): boolean {
    return this.timer !== null || this.saving;
  }

  changed(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.save();
    }, this.delay);
  }

  announce(revision: number): void {
    this.announced = Math.max(this.announced, revision);
    if (this.stopped || this.pending) return;
    if (revision > this.store.workspace().revision) void this.refetch();
  }

  takePending(): Workspace | null {
    const waiting = this.timer !== null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const edits = this.store.edits();
    if (!waiting && !((this.saving || this.unsent) && this.handedOver !== edits)) return null;
    this.handedOver = edits;
    return this.store.workspace();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      await this.save();
    }
  }

  private async save(): Promise<void> {
    if (this.saving) {
      this.again = true;
      return;
    }
    this.saving = true;
    const edits = this.store.edits();
    try {
      const saved = await this.api.put(this.store.workspace());
      this.unsent = false;
      if (this.store.edits() === edits && !this.timer) this.store.adopt(saved);
      else this.store.confirm(saved.revision);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        this.saving = false;
        this.again = false;
        this.unsent = false;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.store.conflict();
        await this.refetch();
        return;
      }
      // A save that never reached the daemon, as one cut off when the page is
      // left (Firefox cancels it before `pagehide`), is handed over then.
      this.unsent = true;
    } finally {
      this.saving = false;
    }
    if (this.again) {
      this.again = false;
      await this.save();
    } else if (!this.timer && this.announced > this.store.workspace().revision) {
      await this.refetch();
    }
  }

  private async refetch(): Promise<void> {
    if (this.fetching || this.stopped) return;
    this.fetching = true;
    const edits = this.store.edits();
    try {
      const workspace = await this.api.get();
      if (!this.stopped && !this.pending && this.store.edits() === edits) {
        this.store.adopt(workspace);
        this.unsent = false;
      }
    } catch {
      return;
    } finally {
      this.fetching = false;
    }
  }
}
