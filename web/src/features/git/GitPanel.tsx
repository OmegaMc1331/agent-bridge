import { FolderGit2, GitBranch, X } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";

import { IconButton } from "../../components/Button";
import { useApp } from "../../stores/app";
import { type GitTab, PANEL_DEFAULT, PANEL_MIN, branchLabel, useGit, worktreeLabel } from "../../stores/git";
import { focusedGroup } from "../../stores/layout";
import { holdResizes } from "../terminals/resizeGate";
import { CommitDetail, CompareDetail, type Detail, DiffDetail } from "./Details";
import { useWorktreeList } from "./hooks";
import { usePanelTarget } from "./target";
import { BranchesView, ChangesView, HistoryView, WorktreesView } from "./Views";

const TABS: { id: GitTab; label: string }[] = [
  { id: "changes", label: "Changes" },
  { id: "branches", label: "Branches" },
  { id: "history", label: "History" },
  { id: "worktrees", label: "Worktrees" },
];

const TERMINAL_MIN = 360;
const SIDEBAR = 256;
const KEY_STEP = 24;

let focusPicker: () => void = () => undefined;

export function focusWorktreePicker(): void {
  focusPicker();
}

function maxWidth(): number {
  return Math.max(
    PANEL_MIN,
    (typeof window === "undefined" ? 1600 : window.innerWidth) - SIDEBAR - TERMINAL_MIN,
  );
}

function ResizeHandle() {
  const width = useGit((state) => state.panel.width);
  const setWidth = useGit((state) => state.setWidth);
  const clamp = (value: number) => Math.min(maxWidth(), Math.max(PANEL_MIN, value));

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = width;
    const release = holdResizes();
    let frame = 0;
    const move = (moveEvent: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setWidth(clamp(startWidth + startX - moveEvent.clientX)));
    };
    const up = () => {
      cancelAnimationFrame(frame);
      release();
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      setWidth(clamp(width + (event.key === "ArrowLeft" ? KEY_STEP : -KEY_STEP)));
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setWidth(event.key === "Home" ? maxWidth() : PANEL_MIN);
    } else if (event.key === "Enter") {
      event.preventDefault();
      setWidth(clamp(PANEL_DEFAULT));
    }
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Resize the Git panel"
      aria-valuemin={PANEL_MIN}
      aria-valuemax={maxWidth()}
      aria-valuenow={Math.round(width)}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => setWidth(clamp(width > PANEL_DEFAULT + 40 ? PANEL_DEFAULT : maxWidth() * 0.6))}
      className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize outline-none before:absolute before:inset-y-0 before:left-[3px] before:w-px before:bg-transparent hover:before:bg-accent/60 focus-visible:before:bg-accent"
    />
  );
}

export function GitPanel() {
  const panel = useGit((state) => state.panel);
  const setTab = useGit((state) => state.setTab);
  const closePanel = useGit((state) => state.closePanel);
  const showWorktree = useGit((state) => state.showWorktree);
  const projects = useApp((state) => state.projects);
  const target = usePanelTarget();
  const list = useWorktreeList(target.project?.id ?? null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [trail, setTrail] = useState<Detail[]>([]);
  const pickerRef = useRef<HTMLSelectElement>(null);
  const focusedSession = useApp((state) => {
    const id = focusedGroup(state.workspace.layout).active;
    return id ? state.sessions[id] : undefined;
  });
  const worktree = target.worktree;
  const width = Math.min(panel.width, maxWidth());

  useEffect(() => {
    focusPicker = () => pickerRef.current?.focus();
    return () => {
      focusPicker = () => undefined;
    };
  }, []);

  const scope = `${target.project?.id ?? ""}:${worktree?.id ?? ""}:${panel.tab}`;
  const [shownScope, setShownScope] = useState(scope);
  if (shownScope !== scope) {
    setShownScope(scope);
    setDetail(null);
    setTrail([]);
  }

  const open = (next: Detail) => {
    if (detail) setTrail((current) => [...current, detail]);
    setDetail(next);
  };
  const back = () => {
    setDetail(trail[trail.length - 1] ?? null);
    setTrail((current) => current.slice(0, -1));
  };

  const focusedWorktreeId = focusedSession?.worktree_id ?? null;
  const focusedElsewhere =
    focusedSession &&
    target.project &&
    (focusedSession.project_id !== target.project.id ||
      (focusedWorktreeId !== null && worktree !== null && focusedWorktreeId !== worktree.id) ||
      (focusedWorktreeId === null && worktree !== null && !worktree.home));

  const ordered = [...projects].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  const lists = useGit((state) => state.worktrees);
  const pickerValue = target.project ? (worktree ? `w:${worktree.id}` : `p:${target.project.id}`) : "";

  return (
    <aside
      className="relative flex shrink-0 flex-col border-l border-line bg-surface"
      style={{ width }}
      aria-label="Git"
      data-testid="git-panel"
      data-worktree={worktree?.id ?? ""}
    >
      <ResizeHandle />
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line pl-3 pr-1.5">
        <FolderGit2 size={14} className="shrink-0 text-ink-faint" />
        <select
          ref={pickerRef}
          aria-label="Working tree shown in the Git panel"
          value={pickerValue}
          onChange={(event) => {
            const value = event.target.value;
            if (value.startsWith("p:")) showWorktree(value.slice(2), null);
            else {
              const id = value.slice(2);
              const owner = Object.values(lists).find((entry) =>
                entry.data?.worktrees.some((item) => item.id === id),
              );
              if (owner?.data) showWorktree(owner.data.project_id, id);
            }
          }}
          className="h-7 min-w-0 flex-1 truncate rounded-md border border-transparent bg-transparent px-1 text-[13px] font-medium text-ink hover:border-line-strong focus:border-line-strong focus:outline-none focus:ring-2 focus:ring-accent/30"
        >
          {ordered.map((project) => {
            const worktrees = lists[project.id]?.data?.worktrees ?? [];
            if (worktrees.length === 0)
              return (
                <option key={project.id} value={`p:${project.id}`}>
                  {project.name}
                </option>
              );
            return (
              <optgroup key={project.id} label={project.name}>
                {worktrees.map((item) => (
                  <option key={item.id} value={`w:${item.id}`}>
                    {project.name} · {worktreeLabel(item)} — {branchLabel(item)}
                  </option>
                ))}
              </optgroup>
            );
          })}
        </select>
        <IconButton label="Close the Git panel" onClick={closePanel}>
          <X size={14} />
        </IconButton>
      </header>
      {target.project ? (
        <div
          className="flex flex-col gap-0.5 border-b border-line px-3 py-1.5"
          data-testid="git-panel-context"
        >
          <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-ink-muted">
            <span className="truncate">{target.project.name}</span>
            <span className="text-ink-faint">/</span>
            <span className="truncate text-ink">{worktree ? worktreeLabel(worktree) : "…"}</span>
            {worktree ? (
              <span className="flex min-w-0 items-center gap-0.5 text-ink-faint">
                <GitBranch size={10} className="shrink-0" />
                <span className="truncate">{branchLabel(worktree)}</span>
              </span>
            ) : null}
          </span>
          {worktree ? (
            <span className="truncate font-mono text-[10px] text-ink-faint" title={worktree.path}>
              {worktree.path}
            </span>
          ) : null}
          {focusedElsewhere ? (
            <button
              type="button"
              className="self-start text-[11px] text-info hover:underline"
              onClick={() => showWorktree(focusedSession.project_id, focusedSession.worktree_id)}
            >
              Show the working tree of {focusedSession.name}
            </button>
          ) : null}
        </div>
      ) : null}
      <div role="tablist" aria-label="Git views" className="flex shrink-0 gap-0.5 border-b border-line px-2">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`git-tab-${tab.id}`}
            aria-selected={panel.tab === tab.id}
            aria-controls="git-tab-panel"
            tabIndex={panel.tab === tab.id ? 0 : -1}
            onClick={() => setTab(tab.id)}
            onKeyDown={(event) => {
              const index = TABS.findIndex((item) => item.id === panel.tab);
              if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                event.preventDefault();
                const next = TABS[(index + (event.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
                if (!next) return;
                setTab(next.id);
                document.getElementById(`git-tab-${next.id}`)?.focus();
              }
            }}
            className={`-mb-px border-b-2 px-2 py-1.5 text-xs ${
              panel.tab === tab.id
                ? "border-accent text-ink"
                : "border-transparent text-ink-faint hover:text-ink"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        id="git-tab-panel"
        role="tabpanel"
        aria-labelledby={`git-tab-${panel.tab}`}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {!target.project ? (
          <p className="px-3 py-4 text-xs text-ink-faint">Add a project to see its Git state.</p>
        ) : detail?.kind === "diff" ? (
          <DiffDetail detail={detail} onBack={back} />
        ) : detail?.kind === "commit" ? (
          <CommitDetail detail={detail} onBack={back} onOpen={open} />
        ) : detail?.kind === "compare" ? (
          <CompareDetail detail={detail} onBack={back} onOpen={open} />
        ) : panel.tab === "worktrees" ? (
          <WorktreesView
            project={target.project}
            list={list.data}
            loading={list.loading}
            error={list.error}
            shown={worktree}
            onShow={(item) => showWorktree(item.project_id, item.id)}
          />
        ) : panel.tab === "branches" ? (
          <BranchesView project={target.project} worktree={worktree} list={list.data} onOpen={open} />
        ) : list.error && !list.data ? (
          <p className="px-3 py-4 text-xs text-danger" role="alert">
            {list.error.message}
          </p>
        ) : list.data?.error && !worktree ? (
          <p className="px-3 py-4 text-xs text-warn" role="alert">
            {list.data.error}
          </p>
        ) : !worktree ? (
          <p className="px-3 py-4 text-xs text-ink-faint">Reading the working trees…</p>
        ) : panel.tab === "changes" ? (
          <ChangesView worktree={worktree} onOpen={open} />
        ) : (
          <HistoryView worktree={worktree} onOpen={open} />
        )}
      </div>
    </aside>
  );
}
