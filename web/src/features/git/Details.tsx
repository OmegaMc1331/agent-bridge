import { ArrowLeft, Copy, GitCommitHorizontal, GitMerge, RefreshCw } from "lucide-react";
import { type ReactNode, useState } from "react";

import { api } from "../../api/client";
import type {
  Change,
  Commit,
  CommitDetails,
  CompareMode,
  Comparison,
  FileChange,
  FileDiff,
} from "../../api/types";
import { IconButton } from "../../components/Button";
import { Callout } from "../../components/Field";
import { Spinner } from "../../components/Spinner";
import { useGit } from "../../stores/git";
import { copyText } from "./actions";
import { DiffViewer } from "./DiffViewer";
import { useLoad } from "./hooks";
import {
  absoluteTime,
  fileChangeLetter,
  letterName,
  letterTone,
  plural,
  relativeTime,
  shortOid,
  splitPath,
  visiblePath,
} from "./format";

export type Detail =
  | { kind: "diff"; worktreeId: string; change: Change; staged: boolean; untracked: boolean; letter: string }
  | { kind: "commit"; repositoryId: string; oid: string }
  | { kind: "compare"; repositoryId: string; base: string; head: string; mode: CompareMode };

export function DetailHeader({
  onBack,
  title,
  children,
  actions,
}: {
  onBack: () => void;
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-1.5 border-b border-line px-2 py-2">
      <IconButton label="Back" onClick={onBack}>
        <ArrowLeft size={14} />
      </IconButton>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-1">
        <div className="min-w-0 text-[13px] font-medium text-ink">{title}</div>
        {children}
      </div>
      {actions}
    </div>
  );
}

function Loading({ text = "Reading…" }: { text?: string }) {
  return (
    <p className="flex items-center gap-2 px-3 py-3 text-xs text-ink-faint" role="status">
      <Spinner size={12} /> {text}
    </p>
  );
}

export function DiffDetail({
  detail,
  onBack,
}: {
  detail: Extract<Detail, { kind: "diff" }>;
  onBack: () => void;
}) {
  const revision = useGit((state) => state.revisions[`worktree:${detail.worktreeId}`] ?? 0);
  const { change, staged, untracked } = detail;
  const result = useLoad<FileDiff>(
    () =>
      api.git.diff(detail.worktreeId, {
        path: change.path,
        original: change.original_path,
        staged,
        untracked,
      }),
    [detail.worktreeId, change.path, change.original_path, staged, untracked],
    revision,
  );
  const path = change.original_path && staged ? `${change.original_path} → ${change.path}` : change.path;
  const where = untracked
    ? "Untracked file"
    : staged
      ? "Staged changes (index against HEAD)"
      : "Unstaged changes (working tree against index)";
  return (
    <div className="flex min-h-0 flex-col" data-testid="diff-detail">
      <DetailHeader
        onBack={onBack}
        title={
          <span className="flex min-w-0 items-center gap-2">
            <span
              className={`font-mono text-xs ${letterTone(detail.letter)}`}
              title={letterName(detail.letter)}
            >
              {detail.letter}
            </span>
            <span className="truncate font-mono text-[12px]" title={visiblePath(path)}>
              {visiblePath(path)}
            </span>
          </span>
        }
        actions={
          <IconButton label="Reload the diff" onClick={result.reload}>
            <RefreshCw size={13} className={result.loading ? "animate-spin" : ""} />
          </IconButton>
        }
      >
        <span className="text-[11px] text-ink-faint">{where}</span>
      </DetailHeader>
      {result.error ? (
        <div className="p-3">
          <Callout tone="error">{result.error.message}</Callout>
        </div>
      ) : result.data ? (
        <DiffViewer
          patch={result.data.patch}
          file={result.data.file}
          emptyText={
            change.kind === "unmerged"
              ? "Git shows no textual difference for this conflict."
              : "No differences on this side."
          }
          showFileHeaders={false}
        />
      ) : (
        <Loading text="Reading the diff…" />
      )}
    </div>
  );
}

function FileList({
  files,
  truncated,
  onSelect,
  selected,
}: {
  files: FileChange[];
  truncated: boolean;
  onSelect: (file: FileChange) => void;
  selected: string | null;
}) {
  const [shown, setShown] = useState(300);
  return (
    <div className="flex flex-col">
      <ul aria-label="Changed files" className="flex flex-col py-1">
        {files.slice(0, shown).map((file) => {
          const letter = fileChangeLetter(file);
          const { directory, name } = splitPath(file.path);
          return (
            <li key={`${file.original_path ?? ""}\u0000${file.path}`}>
              <button
                type="button"
                aria-current={selected === file.path ? "true" : undefined}
                onClick={() => onSelect(file)}
                className={`flex w-full items-center gap-2 px-3 py-0.5 text-left text-[12px] hover:bg-hover/60 ${
                  selected === file.path ? "bg-hover" : ""
                }`}
                title={visiblePath(file.original_path ? `${file.original_path} → ${file.path}` : file.path)}
              >
                <span
                  className={`w-3 shrink-0 font-mono ${letterTone(letter)}`}
                  aria-label={letterName(letter)}
                >
                  {letter}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  <span className="text-ink">{visiblePath(name)}</span>
                  {directory ? <span className="ml-1.5 text-ink-faint">{visiblePath(directory)}</span> : null}
                </span>
                <Counts added={file.added} deleted={file.deleted} binary={file.binary} />
              </button>
            </li>
          );
        })}
      </ul>
      {files.length > shown ? (
        <button
          type="button"
          onClick={() => setShown((value) => value + 1000)}
          className="mx-3 mb-2 self-start text-xs text-ink-faint hover:text-ink"
        >
          Show {Math.min(1000, files.length - shown).toLocaleString()} more files
        </button>
      ) : null}
      {truncated ? (
        <p className="px-3 pb-2 text-[11px] text-warn">
          The file list is incomplete: Git reported more files than are shown.
        </p>
      ) : null}
    </div>
  );
}

export function Counts({
  added,
  deleted,
  binary,
}: {
  added: number | null;
  deleted: number | null;
  binary: boolean;
}) {
  if (binary) return <span className="shrink-0 text-[11px] text-ink-faint">binary</span>;
  if (added === null && deleted === null) return null;
  return (
    <span className="shrink-0 font-mono text-[11px]">
      {added ? <span className="text-accent">+{added}</span> : null}
      {added && deleted ? " " : null}
      {deleted ? <span className="text-danger">−{deleted}</span> : null}
    </span>
  );
}

function CommitMeta({ commit, onOpen }: { commit: Commit; onOpen?: (oid: string) => void }) {
  const body = commit.body.trim();
  return (
    <div className="flex flex-col gap-2 border-b border-line px-3 py-2.5">
      <p className="whitespace-pre-wrap break-words text-[13px] font-medium text-ink">{commit.subject}</p>
      {body ? (
        <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-4 text-ink-muted">
          {body}
        </p>
      ) : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[11px]">
        <dt className="text-ink-faint">Commit</dt>
        <dd className="flex items-center gap-1 font-mono text-ink-muted">
          <span className="truncate">{commit.oid}</span>
          <button
            type="button"
            aria-label="Copy the commit hash"
            className="shrink-0 text-ink-faint hover:text-ink"
            onClick={() => copyText(commit.oid, "Commit hash")}
          >
            <Copy size={11} />
          </button>
        </dd>
        <dt className="text-ink-faint">Author</dt>
        <dd className="truncate text-ink-muted">
          {commit.author_name} <span className="text-ink-faint">&lt;{commit.author_email}&gt;</span>
        </dd>
        <dt className="text-ink-faint">Date</dt>
        <dd className="text-ink-muted" title={absoluteTime(commit.authored_at)}>
          {absoluteTime(commit.authored_at)}
        </dd>
        {commit.committer_name !== commit.author_name || commit.committed_at !== commit.authored_at ? (
          <>
            <dt className="text-ink-faint">Committed</dt>
            <dd className="text-ink-muted">
              {commit.committer_name}, {relativeTime(commit.committed_at)}
            </dd>
          </>
        ) : null}
        <dt className="text-ink-faint">{commit.parents.length === 1 ? "Parent" : "Parents"}</dt>
        <dd className="flex flex-wrap gap-1.5 font-mono text-ink-muted">
          {commit.parents.length === 0 ? (
            <span className="font-sans">None: this is a root commit.</span>
          ) : (
            commit.parents.map((parent) =>
              onOpen ? (
                <button
                  key={parent}
                  type="button"
                  className="text-info hover:underline"
                  onClick={() => onOpen(parent)}
                >
                  {shortOid(parent)}
                </button>
              ) : (
                <span key={parent}>{shortOid(parent)}</span>
              ),
            )
          )}
        </dd>
      </dl>
    </div>
  );
}

export function CommitDetail({
  detail,
  onBack,
  onOpen,
}: {
  detail: Extract<Detail, { kind: "commit" }>;
  onBack: () => void;
  onOpen: (detail: Detail) => void;
}) {
  const result = useLoad<CommitDetails>(
    () => api.git.commit(detail.repositoryId, detail.oid),
    [detail.repositoryId, detail.oid],
  );
  const [file, setFile] = useState<FileChange | null>(null);
  const [whole, setWhole] = useState(false);
  const patch = useLoad<CommitDetails | null>(
    () =>
      file || whole
        ? api.git.commit(detail.repositoryId, detail.oid, { path: file?.path, patch: true })
        : Promise.resolve(null),
    [detail.repositoryId, detail.oid, file?.path, whole],
  );
  const commit = result.data?.commit;
  return (
    <div className="flex min-h-0 flex-col" data-testid="commit-detail">
      <DetailHeader
        onBack={onBack}
        title={
          <span className="flex items-center gap-1.5">
            {commit && commit.parents.length > 1 ? <GitMerge size={13} /> : <GitCommitHorizontal size={13} />}
            <span className="font-mono">{shortOid(detail.oid)}</span>
          </span>
        }
      />
      {result.error ? (
        <div className="p-3">
          <Callout tone="error">{result.error.message}</Callout>
        </div>
      ) : !result.data || !commit ? (
        <Loading />
      ) : (
        <>
          <CommitMeta
            commit={commit}
            onOpen={(oid) => onOpen({ kind: "commit", repositoryId: detail.repositoryId, oid })}
          />
          <div className="flex items-center gap-2 px-3 pt-2 text-[11px] text-ink-faint">
            <span className="flex-1">
              {plural(result.data.files.length, "file")} changed
              {commit.parents.length > 1
                ? `, compared with the first parent ${shortOid(commit.parents[0])}`
                : ""}
              {commit.parents.length === 0 ? ", compared with an empty tree" : ""}
            </span>
            <button
              type="button"
              className="text-ink-faint hover:text-ink"
              onClick={() => {
                setFile(null);
                setWhole(true);
              }}
            >
              Show all changes
            </button>
          </div>
          <FileList
            files={result.data.files}
            truncated={result.data.truncated}
            selected={file?.path ?? null}
            onSelect={(next) => {
              setWhole(false);
              setFile(next);
            }}
          />
          {file || whole ? (
            patch.error ? (
              <div className="p-3">
                <Callout tone="error">{patch.error.message}</Callout>
              </div>
            ) : patch.data?.patch ? (
              <div className="border-t border-line">
                <DiffViewer patch={patch.data.patch} showFileHeaders={whole} />
              </div>
            ) : (
              <Loading text="Reading the diff…" />
            )
          ) : null}
        </>
      )}
    </div>
  );
}

function CommitRows({
  commits,
  more,
  label,
  onOpen,
}: {
  commits: Commit[];
  more: boolean;
  label: string;
  onOpen: (oid: string) => void;
}) {
  if (commits.length === 0) return null;
  return (
    <section aria-label={label} className="border-b border-line py-1">
      <h4 className="px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-faint">
        {label}
      </h4>
      <ul>
        {commits.map((commit) => (
          <li key={commit.oid}>
            <button
              type="button"
              onClick={() => onOpen(commit.oid)}
              className="flex w-full items-center gap-2 px-3 py-0.5 text-left text-[12px] hover:bg-hover/60"
            >
              <span className="shrink-0 font-mono text-[11px] text-ink-faint">{commit.short}</span>
              <span className="min-w-0 flex-1 truncate text-ink">{commit.subject}</span>
              <span className="shrink-0 text-[11px] text-ink-faint">{relativeTime(commit.committed_at)}</span>
            </button>
          </li>
        ))}
      </ul>
      {more ? (
        <p className="px-3 py-0.5 text-[11px] text-ink-faint">Only the first {commits.length} are listed.</p>
      ) : null}
    </section>
  );
}

export function CompareDetail({
  detail,
  onBack,
  onOpen,
}: {
  detail: Extract<Detail, { kind: "compare" }>;
  onBack: () => void;
  onOpen: (detail: Detail) => void;
}) {
  const revision = useGit((state) => state.revisions[`repository:${detail.repositoryId}`] ?? 0);
  const input = { base: detail.base, head: detail.head, mode: detail.mode };
  const result = useLoad<Comparison>(
    () => api.git.compare(detail.repositoryId, input),
    [detail.repositoryId, detail.base, detail.head, detail.mode],
    revision,
  );
  const [file, setFile] = useState<FileChange | null>(null);
  const [whole, setWhole] = useState(false);
  const patch = useLoad<Comparison | null>(
    () =>
      file || whole
        ? api.git.compare(detail.repositoryId, { ...input, path: file?.path, patch: true })
        : Promise.resolve(null),
    [detail.repositoryId, detail.base, detail.head, detail.mode, file?.path, whole],
    revision,
  );
  const data = result.data;
  const openCommit = (oid: string) => onOpen({ kind: "commit", repositoryId: detail.repositoryId, oid });
  return (
    <div className="flex min-h-0 flex-col" data-testid="compare-detail">
      <DetailHeader
        onBack={onBack}
        title={
          <span className="flex min-w-0 items-center gap-1.5 font-mono text-[12px]">
            <span className="truncate">{detail.base}</span>
            <span className="text-ink-faint">{detail.mode === "merge_base" ? "..." : ".."}</span>
            <span className="truncate">{detail.head}</span>
          </span>
        }
        actions={
          <IconButton label="Compare again" onClick={result.reload}>
            <RefreshCw size={13} className={result.loading ? "animate-spin" : ""} />
          </IconButton>
        }
      >
        <span className="text-[11px] leading-4 text-ink-faint">
          {detail.mode === "merge_base"
            ? `Changes on ${detail.head} since it diverged from ${detail.base} (three dots).`
            : `Direct difference between the two trees (two dots), including changes made on ${detail.base}.`}{" "}
          Uncommitted changes are not included. This is not a merge preview.
        </span>
      </DetailHeader>
      {result.error ? (
        <div className="p-3">
          <Callout tone="error">{result.error.message}</Callout>
        </div>
      ) : !data ? (
        <Loading text="Comparing…" />
      ) : (
        <>
          <dl
            className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 border-b border-line px-3 py-2 text-[11px]"
            data-testid="compare-summary"
          >
            <dt className="text-ink-faint">{detail.head}</dt>
            <dd className="text-ink-muted">
              {plural(data.ahead, "commit")} ahead, {plural(data.behind, "commit")} behind {detail.base}{" "}
              (local refs)
            </dd>
            <dt className="text-ink-faint">Common ancestor</dt>
            <dd className="font-mono text-ink-muted">
              {data.merge_base ? (
                <button
                  type="button"
                  className="text-info hover:underline"
                  onClick={() => openCommit(data.merge_base ?? "")}
                >
                  {shortOid(data.merge_base)}
                </button>
              ) : (
                <span className="font-sans">None: the two histories share no commit.</span>
              )}
            </dd>
          </dl>
          <CommitRows
            commits={data.head_only}
            more={data.head_only_more}
            label={`Only on ${detail.head}`}
            onOpen={openCommit}
          />
          <CommitRows
            commits={data.base_only}
            more={data.base_only_more}
            label={`Only on ${detail.base}`}
            onOpen={openCommit}
          />
          <div className="flex items-center gap-2 px-3 pt-2 text-[11px] text-ink-faint">
            <span className="flex-1">{plural(data.files.length, "file")} differ</span>
            {data.files.length > 0 ? (
              <button
                type="button"
                className="hover:text-ink"
                onClick={() => {
                  setFile(null);
                  setWhole(true);
                }}
              >
                Show the whole diff
              </button>
            ) : null}
          </div>
          <FileList
            files={data.files}
            truncated={data.truncated}
            selected={file?.path ?? null}
            onSelect={(next) => {
              setWhole(false);
              setFile(next);
            }}
          />
          {file || whole ? (
            patch.error ? (
              <div className="p-3">
                <Callout tone="error">{patch.error.message}</Callout>
              </div>
            ) : patch.data?.patch ? (
              <div className="border-t border-line">
                <DiffViewer patch={patch.data.patch} showFileHeaders={whole} />
              </div>
            ) : (
              <Loading text="Reading the diff…" />
            )
          ) : null}
        </>
      )}
    </div>
  );
}
