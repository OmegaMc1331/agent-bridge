import type { Session, Worktree, WorktreeList } from "../../api/types";

export interface WorktreeGroup {
  key: string;
  worktree: Worktree | null;
  sessions: Session[];
}

export interface SessionTree {
  grouped: boolean;
  groups: WorktreeGroup[];
}

export const REMOVED_GROUP = "removed";

export function groupByWorktree(sessions: Session[], list: WorktreeList | null | undefined): SessionTree {
  if (!list) return { grouped: false, groups: [{ key: "home", worktree: null, sessions }] };
  const worktrees = list.worktrees;
  const home = worktrees.find((worktree) => worktree.home) ?? null;
  const known = new Map(worktrees.map((worktree) => [worktree.id, worktree]));
  const orphans = sessions.filter(
    (session) => session.worktree_id !== null && !known.has(session.worktree_id),
  );
  if (worktrees.length <= 1 && orphans.length === 0) {
    return { grouped: false, groups: [{ key: home?.id ?? "home", worktree: home, sessions }] };
  }
  const ordered = [...worktrees].sort(
    (a, b) =>
      Number(b.home) - Number(a.home) ||
      Number(b.main) - Number(a.main) ||
      a.created_at - b.created_at ||
      a.path.localeCompare(b.path),
  );
  const groups: WorktreeGroup[] = ordered.map((worktree) => ({
    key: worktree.id,
    worktree,
    sessions: sessions.filter(
      (session) => session.worktree_id === worktree.id || (worktree.home && session.worktree_id === null),
    ),
  }));
  if (!home) {
    const unplaced = sessions.filter((session) => session.worktree_id === null);
    if (unplaced.length > 0) groups.unshift({ key: "home", worktree: null, sessions: unplaced });
  }
  if (orphans.length > 0) groups.push({ key: REMOVED_GROUP, worktree: null, sessions: orphans });
  return { grouped: true, groups };
}

export function worktreeOfSession(session: Session, list: WorktreeList | null | undefined): Worktree | null {
  const worktrees = list?.worktrees ?? [];
  if (session.worktree_id) return worktrees.find((worktree) => worktree.id === session.worktree_id) ?? null;
  return worktrees.find((worktree) => worktree.home) ?? null;
}
