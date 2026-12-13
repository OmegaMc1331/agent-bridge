import {
  ChevronRight,
  GitBranch,
  GitCommitHorizontal,
  GitCompare,
  GitMerge,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Tag,
  TriangleAlert,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useState } from "react";

import { api } from "../../api/client";
import type { Branch, CompareMode, History, Project, Worktree, WorktreeList } from "../../api/types";
import { isActive } from "../../api/types";
import { Button, IconButton } from "../../components/Button";
import { Callout } from "../../components/Field";
import { Menu, type MenuEntry } from "../../components/Menu";
import { Spinner } from "../../components/Spinner";
import { useApp } from "../../stores/app";
import { openDialog } from "../../stores/dialogs";
import { type Failure, branchLabel, failureOf, useGit, worktreeLabel } from "../../stores/git";
import { worktreeActions } from "./actions";
import { Counts, type Detail } from "./Details";
import {
  type ChangeSection,
  SECTION_TITLES,
  type SectionedChange,
  changedFiles,
  letterName,
  letterTone,
  operationText,
  plural,
  relativeTime,
  sectionChanges,
  shortOid,
  splitPath,
  trackingText,
  visiblePath,
} from "./format";
import { useBranches, useWorktreeStatus } from "./hooks";
import { sessionsInWorktree } from "./GitDialogs";

const SECTION_ORDER: ChangeSection[] = ["conflicts", "staged", "unstaged", "untracked"];
const PAGE = 300;

export function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End")
    return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-row]")];
  if (items.length === 0) return;
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next =
    event.key === "ArrowDown"
      ? Math.min(items.length - 1, index + 1)
      : event.key === "ArrowUp"
        ? Math.max(0, index - 1)
        : event.key === "Home"
          ? 0
          : items.length - 1;
  event.preventDefault();
  items[next]?.focus();
}

function Heading({ children, count, action }: { children: ReactNode; count?: number; action?: ReactNode }) {
  return (
    <h3 className="flex items-center gap-1.5 px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-faint">
      <span className="flex-1">
        {children}
        {count !== undefined ? (
          <span className="ml-1.5 font-normal normal-case tracking-normal">{count.toLocaleString()}</span>
        ) : null}
      </span>
      {action}
    </h3>
  );
}

function ErrorLine({ error, onRetry }: { error: Failure; onRetry?: () => void }) {
  return (
    <div className="px-3 py-2">
      <Callout tone="error">
        {error.message}
        {onRetry ? (
          <>
            {" "}
            <button type="button" className="text-accent hover:underline" onClick={onRetry}>
              Try again
            </button>
          </>
        ) : null}
      </Callout>
    </div>
  );
}

function Freshness({
  at,
  stale,
  loading,
  error,
}: {
  at: number;
  stale: boolean;
  loading: boolean;
  error: Failure | null;
}) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 15_000);
    return () => clearInterval(timer);
  }, []);
  if (loading && at === 0) return <span>Reading…</span>;
  const age = at ? relativeTime(at / 1000) : "never";
  if (error && at)
    return (
      <span className="text-warn" title={error.message}>
        Out of date: last read {age}
      </span>
    );
  if (stale) return <span className="text-warn">Changed on disk, refreshing…</span>;
  return <span>Read {age}</span>;
}

export function UnavailableWorktree({ worktree }: { worktree: Worktree }) {
  const text =
    worktree.state === "missing"
      ? "The folder of this working tree is missing."
      : worktree.state === "unlisted"
        ? "Git no longer lists this working tree."
        : "The state of this working tree is unknown.";
  return (
    <div className="flex flex-col gap-2 px-3 py-3">
      <Callout tone="warn" title={text}>
        {worktree.moved_to ? (
          <>
            Git records it at <span className="break-all font-mono text-ink">{worktree.moved_to}</span>.{" "}
          </>
        ) : null}
        Sessions that ran here keep their history. Nothing was deleted.
      </Callout>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => openDialog({ kind: "relocate-worktree", worktree })}>
          Locate…
        </Button>
        {!worktree.home ? (
          <Button size="sm" onClick={() => openDialog({ kind: "forget-worktree", worktree })}>
            Forget…
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function ChangesView({ worktree, onOpen }: { worktree: Worktree; onOpen: (detail: Detail) => void }) {
  const status = useWorktreeStatus(worktree.state === "available" ? worktree.id : null);
  const [limits, setLimits] = useState<Record<ChangeSection, number>>({
    conflicts: PAGE,
    staged: PAGE,
    unstaged: PAGE,
    untracked: PAGE,
  });
  const sections = useMemo(() => (status.data ? sectionChanges(status.data) : null), [status.data]);
  if (worktree.state !== "available") return <UnavailableWorktree worktree={worktree} />;
  const data = status.data;
  const refresh = () => void useGit.getState().loadStatus(worktree.id, true);
  const open = (item: SectionedChange) =>
    onOpen({
      kind: "diff",
      worktreeId: worktree.id,
      change: item.change,
      staged: item.section === "staged",
      untracked: item.section === "untracked",
      letter: item.letter,
    });
  const files = data ? changedFiles(data) : 0;
  return (
    <div className="flex flex-col pb-3" data-testid="changes-view">
      <div className="flex items-start gap-2 border-b border-line px-3 py-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
            <GitBranch size={13} className="shrink-0 text-ink-faint" />
            <span className="truncate" data-testid="changes-branch">
              {data ? (data.branch ?? `detached at ${shortOid(data.oid)}`) : branchLabel(worktree)}
            </span>
          </span>
          {data ? (
            <span className="text-[11px] text-ink-faint" data-testid="changes-summary">
              {files === 0 ? "No changes" : `${plural(files, "file")} changed`}
              {trackingText(data) ? ` · ${trackingText(data)}` : ""}
            </span>
          ) : null}
          <span className="text-[11px] text-ink-faint">
            <Freshness at={status.at} stale={status.stale} loading={status.loading} error={status.error} />
          </span>
        </div>
        <IconButton label="Refresh Git status" onClick={refresh}>
          <RefreshCw size={13} className={status.loading ? "animate-spin" : ""} />
        </IconButton>
      </div>
      {status.error && !data ? <ErrorLine error={status.error} onRetry={refresh} /> : null}
      {data?.operations.map((operation) => (
        <div key={operation} className="px-3 pt-2">
          <Callout tone="warn">{operationText(operation)} Finish or abort it in a terminal.</Callout>
        </div>
      ))}
      {data?.unreadable ? (
        <p className="px-3 pt-2 text-[11px] text-warn">
          {plural(data.unreadable, "entry", "entries")} could not be read and are not listed.
        </p>
      ) : null}
      {data?.truncated ? (
        <p className="px-3 pt-2 text-[11px] text-warn">
          The list is incomplete: Git reported more changes than Agent Bridge reads at once.
        </p>
      ) : null}
      {data && files === 0 && !status.error ? (
        <p className="px-3 py-4 text-xs text-ink-faint">The working tree is clean.</p>
      ) : null}
      {sections && data
        ? SECTION_ORDER.map((section) => {
            const items = sections[section];
            if (items.length === 0) return null;
            const shown = items.slice(0, limits[section]);
            return (
              <section key={section} aria-label={SECTION_TITLES[section]} data-section={section}>
                <Heading count={items.length}>{SECTION_TITLES[section]}</Heading>
                <ul onKeyDown={moveFocus}>
                  {shown.map((item) => (
                    <ChangeRow key={item.key} item={item} onOpen={() => open(item)} />
                  ))}
                </ul>
                {items.length > shown.length ? (
                  <button
                    type="button"
                    className="px-3 py-1 text-xs text-ink-faint hover:text-ink"
                    onClick={() =>
                      setLimits((current) => ({ ...current, [section]: current[section] + 1000 }))
                    }
                  >
                    Show {Math.min(1000, items.length - shown.length).toLocaleString()} more
                  </button>
                ) : null}
              </section>
            );
          })
        : null}
    </div>
  );
}

function ChangeRow({ item, onOpen }: { item: SectionedChange; onOpen: () => void }) {
  const { change } = item;
  const { directory, name } = splitPath(change.path);
  const renamed = change.original_path && item.section === "staged";
  return (
    <li>
      <button
        type="button"
        data-row
        data-path={change.path}
        onClick={onOpen}
        title={visiblePath(renamed ? `${change.original_path} → ${change.path}` : change.path)}
        className="flex w-full items-center gap-2 px-3 py-0.5 text-left text-[12px] hover:bg-hover/60 focus-visible:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <span
          className={`w-3 shrink-0 font-mono ${letterTone(item.letter)}`}
          aria-label={letterName(item.letter)}
        >
          {item.letter}
        </span>
        <span className="min-w-0 flex-1 truncate">
          <span className="text-ink">{visiblePath(name)}</span>
          {directory ? <span className="ml-1.5 text-ink-faint">{visiblePath(directory)}</span> : null}
          {renamed ? (
            <span className="ml-1.5 text-ink-faint">from {visiblePath(change.original_path ?? "")}</span>
          ) : null}
        </span>
        {change.submodule ? <span className="shrink-0 text-[10px] text-ink-faint">submodule</span> : null}
        {item.section === "unstaged" || item.section === "untracked" || item.section === "conflicts" ? (
          <Counts added={change.added} deleted={change.deleted} binary={change.binary} />
        ) : null}
      </button>
    </li>
  );
}

const HISTORY_PAGE = 100;

export function HistoryView({ worktree, onOpen }: { worktree: Worktree; onOpen: (detail: Detail) => void }) {
  const [loaded, setLoaded] = useState<{
    worktreeId: string;
    request: string;
    history: History | null;
  } | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const status = useGit((state) => state.statuses[worktree.id]?.data);
  const available = worktree.state === "available";
  const request = `${worktree.id}#${attempt}`;
  const history = loaded?.worktreeId === worktree.id ? loaded.history : null;
  const loading = available && loaded?.request !== request;
  const setHistory = (change: (current: History | null) => History | null) =>
    setLoaded((current) => (current ? { ...current, history: change(current.history) } : current));

  useEffect(() => {
    if (!available) return;
    let cancelled = false;
    const [worktreeId] = request.split("#");
    api.git.history(worktreeId ?? "", { limit: HISTORY_PAGE }).then(
      (page) => {
        if (cancelled) return;
        setLoaded({ worktreeId: worktreeId ?? "", request, history: page });
        setError(null);
      },
      (failure: unknown) => {
        if (cancelled) return;
        setLoaded((current) => ({
          worktreeId: worktreeId ?? "",
          request,
          history: current !== null && current.worktreeId === worktreeId ? current.history : null,
        }));
        setError(failureOf(failure, "Could not read the history."));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [request, available]);

  if (!available) return <UnavailableWorktree worktree={worktree} />;

  const loadMore = async () => {
    if (!history?.start) return;
    setMore(true);
    try {
      const page = await api.git.history(worktree.id, {
        start: history.start,
        skip: history.commits.length,
        limit: HISTORY_PAGE,
      });
      setHistory((current) =>
        current
          ? {
              ...current,
              commits: [...current.commits, ...page.commits],
              more: page.more,
              refs: { ...current.refs, ...page.refs },
            }
          : page,
      );
    } catch (failure) {
      setError(failureOf(failure, "Could not read more history."));
    } finally {
      setMore(false);
    }
  };

  const moved = history && status?.oid && history.head && status.oid !== history.head;
  return (
    <div className="flex flex-col pb-3" data-testid="history-view">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-[11px] text-ink-faint">
        <span className="flex-1">
          {history ? (
            <>
              {history.branch ? `Local history of ${history.branch}` : "Local history from the detached HEAD"}
              {history.commits.length > 0 ? ` · ${plural(history.commits.length, "commit")} loaded` : ""}
            </>
          ) : (
            "Reading the history…"
          )}
        </span>
        <IconButton label="Reload the history" onClick={() => setAttempt((value) => value + 1)}>
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
        </IconButton>
      </div>
      {moved ? (
        <button
          type="button"
          onClick={() => setAttempt((value) => value + 1)}
          className="mx-3 mt-2 rounded-md border border-info/30 bg-info/8 px-2 py-1 text-left text-xs text-info"
        >
          HEAD moved since this list was read. Reload.
        </button>
      ) : null}
      {history?.shallow ? (
        <p className="px-3 pt-2 text-[11px] text-warn">
          This is a shallow clone: older commits are not available locally and are not listed.
        </p>
      ) : null}
      {error ? <ErrorLine error={error} onRetry={() => setAttempt((value) => value + 1)} /> : null}
      {history && history.commits.length === 0 && !error ? (
        <p className="px-3 py-4 text-xs text-ink-faint">No commits yet.</p>
      ) : null}
      {history ? (
        <ol aria-label="Commits" onKeyDown={moveFocus} className="py-1">
          {history.commits.map((commit) => {
            const labels = history.refs[commit.oid] ?? [];
            const head = commit.oid === history.head;
            return (
              <li key={commit.oid}>
                <button
                  type="button"
                  data-row
                  data-oid={commit.oid}
                  onClick={() =>
                    onOpen({ kind: "commit", repositoryId: worktree.repository_id, oid: commit.oid })
                  }
                  className="flex w-full flex-col gap-0.5 px-3 py-1 text-left hover:bg-hover/60 focus-visible:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                >
                  <span className="flex min-w-0 items-center gap-1.5 text-[12px]">
                    {commit.parents.length > 1 ? (
                      <GitMerge size={12} className="shrink-0 text-ink-faint" aria-label="Merge commit" />
                    ) : (
                      <GitCommitHorizontal size={12} className="shrink-0 text-ink-faint" aria-hidden="true" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-ink">{commit.subject}</span>
                  </span>
                  <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 pl-[18px] text-[11px] text-ink-faint">
                    <span className="font-mono">{commit.short}</span>
                    {head ? (
                      <span className="rounded bg-accent/12 px-1 text-[10px] font-semibold text-accent">
                        HEAD
                      </span>
                    ) : null}
                    {labels.map((label) => (
                      <span key={label.name} className="flex items-center gap-0.5 text-info">
                        {label.kind === "tag" ? <Tag size={10} /> : <GitBranch size={10} />}
                        {label.name}
                      </span>
                    ))}
                    {commit.parents.length === 0 ? <span>root</span> : null}
                    <span className="truncate">{commit.author_name}</span>
                    <span>{relativeTime(commit.committed_at)}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      ) : null}
      {history?.more ? (
        <div className="px-3">
          <Button size="sm" busy={more} onClick={() => void loadMore()}>
            Load {HISTORY_PAGE} more
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function BranchesView({
  project,
  worktree,
  list,
  onOpen,
}: {
  project: Project;
  worktree: Worktree | null;
  list: WorktreeList | null;
  onOpen: (detail: Detail) => void;
}) {
  const repositoryId = list?.repository?.id ?? worktree?.repository_id ?? null;
  const branches = useBranches(repositoryId);
  const [showRemote, setShowRemote] = useState(false);
  const [showTags, setShowTags] = useState(false);
  const references = branches.data?.references ?? [];
  const local = references.filter((reference) => reference.kind === "branch");
  const remote = references.filter((reference) => reference.kind === "remote");
  const tags = references.filter((reference) => reference.kind === "tag");
  const current = worktree?.branch ?? null;
  const [typedBase, setBase] = useState<string | null>(null);
  const [typedHead, setHead] = useState<string | null>(null);
  const [mode, setMode] = useState<CompareMode>("merge_base");
  const preferred =
    local.find((reference) => ["main", "master", "trunk"].includes(reference.short)) ?? local[0];
  const base = typedBase ?? preferred?.short ?? "";
  const head = typedHead ?? current ?? "";

  if (!repositoryId)
    return (
      <p className="px-3 py-4 text-xs text-ink-faint">The repository of this project is not available.</p>
    );

  const worktrees = list?.worktrees ?? [];
  const where = (reference: Branch) => worktrees.find((candidate) => candidate.id === reference.worktree_id);

  const menu = (reference: Branch): MenuEntry[] => {
    const holder = where(reference);
    const checkedOut = reference.worktree !== null || reference.worktree_id !== null;
    return [
      {
        label: `Compare with ${current ?? "HEAD"}`,
        icon: <GitCompare size={14} />,
        disabled: reference.short === current,
        onSelect: () =>
          onOpen({
            kind: "compare",
            repositoryId,
            base: current ?? worktree?.head ?? "HEAD",
            head: reference.short,
            mode: "merge_base",
          }),
      },
      {
        label: "New working tree from this branch…",
        icon: <Plus size={14} />,
        disabled: reference.kind !== "branch" || checkedOut,
        hint: checkedOut ? "Checked out" : undefined,
        onSelect: () =>
          openDialog({
            kind: "create-worktree",
            projectId: project.id,
            mode: "existing_branch",
            branch: reference.short,
          }),
      },
      {
        label: "New branch from here…",
        icon: <GitBranch size={14} />,
        onSelect: () =>
          openDialog({ kind: "create-branch", projectId: project.id, repositoryId, start: reference.short }),
      },
      {
        label: worktree ? `Switch ${worktreeLabel(worktree)} to it…` : "Switch a working tree to it…",
        icon: <GitBranch size={14} />,
        disabled: !worktree || reference.kind !== "branch" || checkedOut,
        hint: holder ? `In ${worktreeLabel(holder)}` : checkedOut ? "Checked out" : undefined,
        onSelect: () => worktree && openDialog({ kind: "switch-branch", worktree, branch: reference.short }),
      },
    ];
  };

  const row = (reference: Branch) => {
    const holder = where(reference);
    return (
      <li
        key={reference.name}
        className="group relative flex items-center gap-2 px-3 py-1 hover:bg-hover/60"
        data-branch={reference.short}
      >
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5 text-[12px]">
            <span
              className={`truncate ${reference.short === current ? "font-medium text-accent" : "text-ink"}`}
            >
              {reference.short}
            </span>
            {holder || reference.worktree ? (
              <span className="shrink-0 truncate text-[11px] text-ink-faint">
                in {holder ? worktreeLabel(holder) : visiblePath(reference.worktree ?? "")}
              </span>
            ) : null}
          </span>
          <span className="flex min-w-0 gap-1.5 text-[11px] text-ink-faint">
            <span className="font-mono">{shortOid(reference.oid)}</span>
            <span className="truncate">{reference.subject}</span>
            {reference.date ? <span className="shrink-0">{relativeTime(reference.date)}</span> : null}
          </span>
        </div>
        <Menu
          label={`${reference.short} actions`}
          trigger={<MoreHorizontal size={14} />}
          items={menu(reference)}
        />
      </li>
    );
  };

  const toggle = (open: boolean, set: (value: boolean) => void, label: string, count: number) => (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => set(!open)}
      className="flex w-full items-center gap-1 px-3 pb-1 pt-3 text-left text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-faint hover:text-ink"
    >
      <ChevronRight size={12} className={open ? "rotate-90" : ""} />
      {label}
      <span className="ml-1 font-normal normal-case tracking-normal">{count.toLocaleString()}</span>
    </button>
  );

  return (
    <div className="flex flex-col pb-3" data-testid="branches-view">
      <form
        className="flex flex-col gap-2 border-b border-line px-3 py-2.5"
        aria-label="Compare branches"
        onSubmit={(event) => {
          event.preventDefault();
          if (base.trim() && head.trim())
            onOpen({ kind: "compare", repositoryId, base: base.trim(), head: head.trim(), mode });
        }}
      >
        <div className="flex items-center gap-1.5">
          <input
            aria-label="Base reference"
            list="git-references"
            value={base}
            onChange={(event) => setBase(event.target.value)}
            className="h-7 min-w-0 flex-1 rounded-md border border-line-strong bg-canvas px-2 font-mono text-[12px] text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
          />
          <span className="text-xs text-ink-faint">{mode === "merge_base" ? "..." : ".."}</span>
          <input
            aria-label="Compared reference"
            list="git-references"
            value={head}
            onChange={(event) => setHead(event.target.value)}
            className="h-7 min-w-0 flex-1 rounded-md border border-line-strong bg-canvas px-2 font-mono text-[12px] text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
          />
          <datalist id="git-references">
            {references.map((reference) => (
              <option key={reference.name} value={reference.short} />
            ))}
          </datalist>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-ink-muted">
          <label className="flex items-center gap-1">
            <input
              type="radio"
              name="compare-mode"
              checked={mode === "merge_base"}
              onChange={() => setMode("merge_base")}
              className="accent-[var(--color-accent)]"
            />
            Since common ancestor
          </label>
          <label className="flex items-center gap-1">
            <input
              type="radio"
              name="compare-mode"
              checked={mode === "direct"}
              onChange={() => setMode("direct")}
              className="accent-[var(--color-accent)]"
            />
            Direct
          </label>
          <span className="flex-1" />
          <Button
            type="submit"
            size="sm"
            icon={<GitCompare size={13} />}
            disabled={!base.trim() || !head.trim()}
          >
            Compare
          </Button>
        </div>
      </form>
      <Heading
        count={local.length}
        action={
          <span className="flex gap-0.5 normal-case tracking-normal">
            <IconButton
              label="Create branch"
              onClick={() =>
                openDialog({
                  kind: "create-branch",
                  projectId: project.id,
                  repositoryId,
                  start: worktree?.branch ?? worktree?.head ?? "HEAD",
                })
              }
            >
              <Plus size={13} />
            </IconButton>
            <IconButton
              label="Refresh branches"
              onClick={() => void useGit.getState().loadBranches(repositoryId)}
            >
              <RefreshCw size={12} className={branches.loading ? "animate-spin" : ""} />
            </IconButton>
          </span>
        }
      >
        Local branches
      </Heading>
      {branches.error ? (
        <ErrorLine error={branches.error} onRetry={() => void useGit.getState().loadBranches(repositoryId)} />
      ) : null}
      {branches.loading && !branches.data ? (
        <p className="flex items-center gap-2 px-3 py-2 text-xs text-ink-faint">
          <Spinner size={12} /> Reading branches…
        </p>
      ) : null}
      <ul aria-label="Local branches">{local.map(row)}</ul>
      {branches.data && local.length === 0 ? (
        <p className="px-3 text-xs text-ink-faint">No local branches.</p>
      ) : null}
      {remote.length > 0 ? (
        <>
          {toggle(showRemote, setShowRemote, "Remote-tracking branches", remote.length)}
          {showRemote ? (
            <>
              <p className="px-3 pb-1 text-[11px] text-ink-faint">
                As last fetched. Agent Bridge never fetches.
              </p>
              <ul aria-label="Remote-tracking branches">{remote.map(row)}</ul>
            </>
          ) : null}
        </>
      ) : null}
      {tags.length > 0 ? (
        <>
          {toggle(showTags, setShowTags, "Tags", tags.length)}
          {showTags ? <ul aria-label="Tags">{tags.map(row)}</ul> : null}
        </>
      ) : null}
      {branches.data?.truncated ? (
        <p className="px-3 pt-2 text-[11px] text-warn">Only the first references are listed.</p>
      ) : null}
    </div>
  );
}

export function WorktreesView({
  project,
  list,
  loading,
  error,
  shown,
  onShow,
}: {
  project: Project;
  list: WorktreeList | null;
  loading: boolean;
  error: Failure | null;
  shown: Worktree | null;
  onShow: (worktree: Worktree) => void;
}) {
  const sessions = useApp((state) => state.sessions);
  const operations = useGit((state) => state.operations);
  const running = Object.values(operations).filter(
    (operation) =>
      operation.project_id === project.id &&
      operation.kind === "create_worktree" &&
      operation.state === "running",
  );
  const discovered = (list?.discovered ?? []).filter(
    (entry) => !list?.worktrees.some((worktree) => worktree.path === entry.path),
  );
  const reload = () => void useGit.getState().loadWorktrees(project.id);

  return (
    <div className="flex flex-col pb-3" data-testid="worktrees-view">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span
          className="min-w-0 flex-1 truncate text-[11px] text-ink-faint"
          title={list?.repository?.common_dir}
        >
          {list?.repository ? `Repository ${list.repository.common_dir}` : loading ? "Reading…" : ""}
          {list?.repository?.shallow ? " · shallow" : ""}
        </span>
        <Button
          size="sm"
          icon={<Plus size={13} />}
          disabled={!list?.repository}
          onClick={() => openDialog({ kind: "create-worktree", projectId: project.id })}
        >
          New working tree
        </Button>
        <IconButton label="Refresh working trees" onClick={reload}>
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
        </IconButton>
      </div>
      {error ? <ErrorLine error={error} onRetry={reload} /> : null}
      {list?.error ? (
        <ErrorLine error={{ code: list.error_code ?? "error", message: list.error }} onRetry={reload} />
      ) : null}
      <ul aria-label="Working trees" onKeyDown={moveFocus} className="py-1">
        {(list?.worktrees ?? []).map((worktree) => {
          const here = sessionsInWorktree(sessions, worktree);
          const active = here.filter((session) => isActive(session.status)).length;
          const selected = shown?.id === worktree.id;
          return (
            <li
              key={worktree.id}
              data-worktree={worktree.id}
              className={`group relative flex items-start gap-1 px-1.5 py-1 ${selected ? "bg-hover" : "hover:bg-hover/60"}`}
            >
              <button
                type="button"
                data-row
                aria-current={selected ? "true" : undefined}
                onClick={() => onShow(worktree)}
                className="flex min-w-0 flex-1 flex-col gap-0.5 rounded px-1.5 text-left focus-visible:outline-2 focus-visible:outline-accent"
              >
                <span className="flex min-w-0 items-center gap-1.5 text-[12px]">
                  <span className="truncate font-medium text-ink">{worktreeLabel(worktree)}</span>
                  <span className="flex min-w-0 items-center gap-1 text-[11px] text-ink-faint">
                    <GitBranch size={10} className="shrink-0" />
                    <span className="truncate">{branchLabel(worktree)}</span>
                  </span>
                </span>
                <span className="truncate font-mono text-[10px] text-ink-faint" title={worktree.path}>
                  {worktree.path}
                </span>
                <span className="flex flex-wrap gap-x-2 text-[11px] text-ink-faint">
                  <span>{worktree.origin === "managed" ? "Created here" : "Imported"}</span>
                  {here.length > 0 ? (
                    <span>
                      {plural(here.length, "session")}
                      {active > 0 ? `, ${active} running` : ""}
                    </span>
                  ) : null}
                  {worktree.state !== "available" ? (
                    <span className="flex items-center gap-0.5 text-warn">
                      <TriangleAlert size={10} />
                      {worktree.state === "missing"
                        ? "Missing"
                        : worktree.state === "unlisted"
                          ? "Not listed by Git"
                          : "Unknown"}
                    </span>
                  ) : null}
                  {worktree.locked !== null ? (
                    <span className="text-warn">Locked{worktree.locked ? `: ${worktree.locked}` : ""}</span>
                  ) : null}
                  {worktree.prunable !== null ? <span className="text-warn">Prunable</span> : null}
                </span>
              </button>
              <Menu
                label={`${worktreeLabel(worktree)} actions`}
                trigger={<MoreHorizontal size={14} />}
                items={worktreeActions(worktree)}
              />
            </li>
          );
        })}
        {running.map((operation) => {
          const request = operation.request as { branch?: string | null; path?: string } | null;
          return (
            <li
              key={operation.id}
              className="flex items-center gap-2 px-3 py-1 text-[12px] text-ink-muted"
              role="status"
            >
              <Spinner size={12} />
              Creating {request?.branch ?? "a working tree"}…
            </li>
          );
        })}
      </ul>
      {discovered.length > 0 ? (
        <>
          <Heading count={discovered.length}>Not tracked</Heading>
          <ul aria-label="Working trees not tracked">
            {discovered.map((entry) => (
              <li key={entry.path} className="flex items-center gap-2 px-3 py-1">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[12px] text-ink-muted">
                    {entry.branch ?? `detached at ${shortOid(entry.head)}`}
                    {entry.main ? " · main working tree" : ""}
                  </span>
                  <span className="truncate font-mono text-[10px] text-ink-faint" title={entry.path}>
                    {entry.path}
                  </span>
                  {entry.project_id ? (
                    <span className="text-[11px] text-ink-faint">Imported as another project</span>
                  ) : !entry.exists ? (
                    <span className="text-[11px] text-warn">Folder missing</span>
                  ) : null}
                </span>
                {entry.exists && entry.project_id === null ? (
                  <Button
                    size="sm"
                    onClick={() =>
                      openDialog({ kind: "import-worktree", projectId: project.id, path: entry.path })
                    }
                  >
                    Import
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {list && list.unreadable > 0 ? (
        <p className="px-3 pt-2 text-[11px] text-warn">
          {plural(list.unreadable, "entry", "entries")} listed by Git could not be read.
        </p>
      ) : null}
    </div>
  );
}
