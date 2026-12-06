import { useEffect, useRef, useState } from "react";

import { usePageVisible } from "../../hooks/usePageVisible";
import { type Failure, type Loadable, failureOf, retain, useGit } from "../../stores/git";
import type { BranchList, WorktreeList, WorktreeStatus } from "../../api/types";

const STATUS_PERIOD = 30_000;
const STATUS_FRESH_FOR = 10_000;
const STATUS_PERIOD_MAX = 300_000;

function idle<T>(): Loadable<T> {
  return { data: null, loading: false, error: null, stale: false, at: 0 };
}

export function useWorktreeList(projectId: string | null | undefined): Loadable<WorktreeList> {
  const entry = useGit((state) => (projectId ? state.worktrees[projectId] : undefined));
  const needed = projectId && (!entry || (entry.stale && !entry.loading && !entry.error));
  useEffect(() => {
    if (!projectId) return;
    return retain("worktrees", projectId);
  }, [projectId]);
  useEffect(() => {
    if (projectId && needed) void useGit.getState().loadWorktrees(projectId);
  }, [projectId, needed]);
  return entry ?? idle<WorktreeList>();
}

export function useWorktreeStatus(worktreeId: string | null | undefined): Loadable<WorktreeStatus> {
  const entry = useGit((state) => (worktreeId ? state.statuses[worktreeId] : undefined));
  const visible = usePageVisible();
  const needed = worktreeId && (!entry || (entry.stale && !entry.loading && !entry.error));
  const failing = entry?.error !== null && entry?.error !== undefined;
  useEffect(() => {
    if (!worktreeId) return;
    return retain("statuses", worktreeId);
  }, [worktreeId]);
  useEffect(() => {
    if (worktreeId && needed) void useGit.getState().loadStatus(worktreeId);
  }, [worktreeId, needed]);
  useEffect(() => {
    if (!worktreeId) return;
    const shown = useGit.getState().statuses[worktreeId];
    if (shown?.data && !shown.loading && Date.now() - shown.at > STATUS_FRESH_FOR)
      void useGit.getState().loadStatus(worktreeId);
  }, [worktreeId]);
  useEffect(() => {
    if (!worktreeId || !visible) return;
    let delay = failing ? STATUS_PERIOD * 2 : STATUS_PERIOD;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      void useGit
        .getState()
        .loadStatus(worktreeId)
        .then(() => {
          const error = useGit.getState().statuses[worktreeId]?.error;
          delay = error ? Math.min(STATUS_PERIOD_MAX, delay * 2) : STATUS_PERIOD;
          timer = setTimeout(tick, delay);
        });
    };
    timer = setTimeout(tick, delay);
    return () => clearTimeout(timer);
  }, [worktreeId, visible, failing]);
  return entry ?? idle<WorktreeStatus>();
}

export function useBranches(repositoryId: string | null | undefined): Loadable<BranchList> {
  const entry = useGit((state) => (repositoryId ? state.branches[repositoryId] : undefined));
  const needed = repositoryId && (!entry || (entry.stale && !entry.loading && !entry.error));
  useEffect(() => {
    if (!repositoryId) return;
    return retain("branches", repositoryId);
  }, [repositoryId]);
  useEffect(() => {
    if (repositoryId && needed) void useGit.getState().loadBranches(repositoryId);
  }, [repositoryId, needed]);
  return entry ?? idle<BranchList>();
}

interface Loaded<T> {
  identity: string;
  request: string;
  data: T | null;
  error: Failure | null;
}

export function useLoad<T>(
  load: () => Promise<T>,
  identity: unknown[],
  refresh = 0,
): { data: T | null; error: Failure | null; loading: boolean; reload: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded<T> | null>(null);
  const loader = useRef(load);
  const id = JSON.stringify(identity);
  const request = `${id}#${refresh}#${attempt}`;
  useEffect(() => {
    loader.current = load;
  });
  useEffect(() => {
    let cancelled = false;
    loader.current().then(
      (data) => {
        if (!cancelled) setLoaded({ identity: id, request, data, error: null });
      },
      (failure: unknown) => {
        if (cancelled) return;
        setLoaded((previous) => ({
          identity: id,
          request,
          data: previous?.identity === id ? previous.data : null,
          error: failureOf(failure, "Git could not read this."),
        }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [id, request]);
  const same = loaded?.identity === id;
  return {
    data: same ? loaded.data : null,
    error: same ? loaded.error : null,
    loading: loaded?.request !== request,
    reload: () => setAttempt((value) => value + 1),
  };
}
