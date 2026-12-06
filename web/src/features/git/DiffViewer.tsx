import { ChevronDown, ChevronRight, Columns2, Rows3 } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";

import type { FileContent, Patch } from "../../api/types";
import {
  type DiffLine,
  type FileSection,
  type Hunk,
  displayPath,
  foldContext,
  linesOfFile,
  parsePatch,
  sideBySide,
} from "./diff";
import { visiblePath } from "./format";

export type DiffMode = "unified" | "split";

const SPLIT_MIN_WIDTH = 640;
const ROW_BUDGET = 2000;

let preferredMode: DiffMode = "unified";

function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

export function DiffModeToggle({
  mode,
  onChange,
  splitAvailable,
}: {
  mode: DiffMode;
  onChange: (mode: DiffMode) => void;
  splitAvailable: boolean;
}) {
  const options: { value: DiffMode; label: string; icon: ReactNode }[] = [
    { value: "unified", label: "Unified", icon: <Rows3 size={12} /> },
    { value: "split", label: "Side by side", icon: <Columns2 size={12} /> },
  ];
  return (
    <div
      role="radiogroup"
      aria-label="Diff layout"
      className="flex rounded-md border border-line-strong p-0.5"
    >
      {options.map((option) => {
        const disabled = option.value === "split" && !splitAvailable;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={mode === option.value}
            disabled={disabled}
            title={disabled ? "Widen the panel to compare side by side" : option.label}
            onClick={() => onChange(option.value)}
            className={`flex h-5.5 items-center gap-1 rounded px-1.5 text-[11px] disabled:cursor-not-allowed disabled:opacity-40 ${
              mode === option.value ? "bg-hover text-ink" : "text-ink-faint hover:text-ink"
            }`}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export interface DiffViewerProps {
  patch?: Patch | null;
  file?: FileContent | null;
  emptyText?: string;
  showFileHeaders?: boolean;
}

export function DiffViewer({ patch, file, emptyText = "No differences.", showFileHeaders }: DiffViewerProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [mode, setMode] = useState<DiffMode>(preferredMode);
  const [budget, setBudget] = useState(ROW_BUDGET);
  const files = useMemo(() => (patch && !patch.binary ? parsePatch(patch.text) : []), [patch]);
  const fileLines = useMemo(
    () => (file && !file.binary && file.link === null ? linesOfFile(file.text) : null),
    [file],
  );
  const splitAvailable = width === 0 || width >= SPLIT_MIN_WIDTH;
  const combined = files.some((section) => section.combined);
  const effective: DiffMode =
    mode === "split" && splitAvailable && !combined && !fileLines ? "split" : "unified";
  const choose = (next: DiffMode) => {
    preferredMode = next;
    setMode(next);
  };
  const total = fileLines
    ? fileLines.length
    : files.reduce(
        (sum, section) => sum + section.hunks.reduce((count, hunk) => count + hunk.lines.length + 1, 0),
        0,
      );

  let notice: ReactNode = null;
  if (patch?.truncated || file?.truncated)
    notice = (
      <p className="border-b border-warn/30 bg-warn/8 px-3 py-1.5 text-xs text-warn" role="status">
        This diff is incomplete: it was cut at the size limit ({(patch?.lines ?? 0).toLocaleString()} lines,{" "}
        {formatBytes(patch?.bytes ?? file?.bytes ?? 0)} shown).
      </p>
    );

  let body: ReactNode;
  if (file?.link !== null && file?.link !== undefined) {
    body = (
      <p className="px-3 py-3 text-xs text-ink-muted">
        Symbolic link to <span className="font-mono text-ink">{visiblePath(file.link)}</span>. Its target is
        not read.
      </p>
    );
  } else if (patch?.binary || file?.binary) {
    body = <p className="px-3 py-3 text-xs text-ink-muted">Binary file. No text diff is shown.</p>;
  } else if (fileLines) {
    body =
      fileLines.length === 0 ? (
        <p className="px-3 py-3 text-xs text-ink-muted">Empty file.</p>
      ) : (
        <UnifiedLines lines={fileLines.slice(0, budget)} />
      );
  } else if (files.length === 0) {
    body = <p className="px-3 py-3 text-xs text-ink-muted">{emptyText}</p>;
  } else {
    let remaining = budget;
    body = files.map((section, index) => {
      const shown = remaining;
      remaining -= section.hunks.reduce((count, hunk) => count + hunk.lines.length + 1, 0);
      if (shown <= 0) return null;
      return (
        <FileView
          key={index}
          section={section}
          mode={effective}
          budget={shown}
          header={showFileHeaders ?? files.length > 1}
        />
      );
    });
  }

  return (
    <div ref={ref} className="flex min-w-0 flex-col" data-testid="diff-viewer" data-mode={effective}>
      <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="flex-1 text-[11px] text-ink-faint">
          {mode === "split" && effective === "unified" && (combined || fileLines)
            ? "Shown unified: this content has no two sides."
            : mode === "split" && !splitAvailable
              ? "Widen the panel to compare side by side."
              : null}
        </span>
        <DiffModeToggle mode={effective} onChange={choose} splitAvailable={splitAvailable} />
      </div>
      {notice}
      <div className="min-w-0 overflow-x-auto font-mono text-[12px] leading-[18px]">{body}</div>
      {total > budget ? (
        <button
          type="button"
          onClick={() => setBudget((value) => value + ROW_BUDGET)}
          className="m-2 self-start rounded-md border border-line-strong px-2 py-1 text-xs text-ink-muted hover:text-ink"
        >
          Show {Math.min(ROW_BUDGET, total - budget).toLocaleString()} more lines (
          {(total - budget).toLocaleString()} not shown)
        </button>
      ) : null}
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

const STATUS_TEXT: Record<FileSection["status"], string> = {
  added: "Added",
  deleted: "Deleted",
  renamed: "Renamed",
  copied: "Copied",
  modified: "Modified",
};

function FileView({
  section,
  mode,
  budget,
  header,
}: {
  section: FileSection;
  mode: DiffMode;
  budget: number;
  header: boolean;
}) {
  let remaining = budget;
  return (
    <section className="border-b border-line last:border-b-0" aria-label={displayPath(section)}>
      {header ? (
        <h4 className="sticky left-0 flex items-center gap-2 bg-raised px-3 py-1 font-sans text-xs">
          <span className="text-ink-faint">{STATUS_TEXT[section.status]}</span>
          <span className="truncate text-ink">{visiblePath(displayPath(section))}</span>
        </h4>
      ) : null}
      {section.similarity !== null || section.modeChange ? (
        <p className="px-3 py-1 font-sans text-[11px] text-ink-faint">
          {section.similarity !== null ? `${section.similarity}% similar. ` : ""}
          {section.modeChange ? `Mode ${section.modeChange}.` : ""}
        </p>
      ) : null}
      {section.binary ? (
        <p className="px-3 py-2 font-sans text-xs text-ink-muted">Binary file. No text diff is shown.</p>
      ) : section.hunks.length === 0 ? (
        <p className="px-3 py-2 font-sans text-xs text-ink-muted">
          {section.status === "renamed" ? "Renamed without content changes." : "No content changes."}
        </p>
      ) : (
        section.hunks.map((hunk, index) => {
          const shown = remaining;
          remaining -= hunk.lines.length + 1;
          if (shown <= 0) return null;
          const previous = section.hunks[index - 1];
          const gap = previous ? hunk.newStart - (previous.newStart + previous.newLines) : hunk.newStart - 1;
          return (
            <HunkView key={index} hunk={hunk} mode={mode} budget={shown} gap={hunk.combined ? 0 : gap} />
          );
        })
      )}
    </section>
  );
}

function HunkView({ hunk, mode, budget, gap }: { hunk: Hunk; mode: DiffMode; budget: number; gap: number }) {
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set());
  const lines = hunk.lines.slice(0, Math.max(0, budget - 1));
  const segments = foldContext(lines, expanded);
  return (
    <div>
      {gap > 0 ? (
        <div className="bg-canvas px-3 py-0.5 font-sans text-[11px] text-ink-faint">
          {gap.toLocaleString()} unchanged {gap === 1 ? "line" : "lines"} not shown
        </div>
      ) : null}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-1 bg-info/6 px-2 py-0.5 text-left text-info/80 hover:bg-info/10"
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span className="truncate whitespace-pre">{hunk.header}</span>
      </button>
      {open
        ? segments.map((segment) =>
            segment.kind === "fold" ? (
              <button
                key={`f${segment.start}`}
                type="button"
                onClick={() => setExpanded((current) => new Set([...current, segment.start]))}
                className="block w-full bg-canvas px-3 py-0.5 text-left font-sans text-[11px] text-ink-faint hover:text-ink"
              >
                Show {segment.lines.length} unchanged lines
              </button>
            ) : mode === "split" ? (
              <SplitLines key={`l${segment.start}`} lines={segment.lines} />
            ) : (
              <UnifiedLines key={`l${segment.start}`} lines={segment.lines} />
            ),
          )
        : null}
    </div>
  );
}

const ROW_TONES: Record<DiffLine["kind"], string> = {
  context: "",
  add: "bg-accent/8",
  delete: "bg-danger/8",
  note: "text-ink-faint italic",
};

const SIGNS: Record<DiffLine["kind"], string> = { context: " ", add: "+", delete: "-", note: "\\" };

function LineNumber({ value }: { value: number | null }) {
  return (
    <span className="w-11 shrink-0 select-none pr-2 text-right text-ink-faint/70" aria-hidden="true">
      {value ?? ""}
    </span>
  );
}

function UnifiedLines({ lines }: { lines: DiffLine[] }) {
  return (
    <div role="table" aria-label="Diff lines">
      {lines.map((line, index) => (
        <div
          key={index}
          role="row"
          data-kind={line.kind}
          className={`flex min-w-max ${ROW_TONES[line.kind]}`}
        >
          <LineNumber value={line.old} />
          <LineNumber value={line.new} />
          <span
            className={`w-4 shrink-0 select-none ${line.kind === "add" ? "text-accent" : line.kind === "delete" ? "text-danger" : "text-ink-faint"}`}
            aria-label={line.kind === "context" ? undefined : line.kind}
          >
            {SIGNS[line.kind]}
          </span>
          <span className="whitespace-pre pr-4 text-ink">{line.text}</span>
        </div>
      ))}
    </div>
  );
}

function Side({ line, side }: { line: DiffLine | null; side: "left" | "right" }) {
  if (!line) return <div className="min-w-0 flex-1 bg-canvas/60" />;
  const tone = line.kind === "context" ? "" : ROW_TONES[line.kind];
  return (
    <div className={`flex min-w-0 flex-1 overflow-hidden ${tone}`} data-kind={line.kind}>
      <LineNumber value={side === "left" ? line.old : line.new} />
      <span className="truncate whitespace-pre pr-2 text-ink" title={line.text}>
        {line.text}
      </span>
    </div>
  );
}

function SplitLines({ lines }: { lines: DiffLine[] }) {
  const rows = sideBySide(lines);
  return (
    <div role="table" aria-label="Diff lines side by side">
      {rows.map((row, index) => (
        <div key={index} role="row" className="flex divide-x divide-line">
          <Side line={row.left} side="left" />
          <Side line={row.right} side="right" />
        </div>
      ))}
    </div>
  );
}
