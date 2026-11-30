import { Check, FolderOpen, Pencil, Save, Trash2, X } from "lucide-react";
import { type KeyboardEvent, useMemo, useState } from "react";

import { ApiError, api } from "../../api/client";
import type { SavedLayout } from "../../api/types";
import { Button, IconButton } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Callout } from "../../components/Field";
import { useApp } from "../../stores/app";
import { describeSummary, openSavedLayout, summarize } from "./apply";

const MAX_NAME = 80;

function sameName(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
}

function message(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

function keepEscape(event: KeyboardEvent<HTMLInputElement>, cancel: () => void): void {
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  cancel();
}

function LayoutRow({
  saved,
  known,
  onClose,
}: {
  saved: SavedLayout;
  known: ReadonlySet<string>;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<"view" | "rename" | "delete">("view");
  const [name, setName] = useState(saved.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const summary = describeSummary(summarize(saved.layout, known));

  const rename = async () => {
    if (name.trim() === "" || name.trim() === saved.name) {
      setMode("view");
      return;
    }
    setBusy(true);
    try {
      await api.layouts.update(saved.id, { name: name.trim() });
      await useApp.getState().refreshLayouts();
      setMode("view");
      setError(null);
    } catch (failure) {
      setError(message(failure, "The layout could not be renamed."));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api.layouts.remove(saved.id);
      await useApp.getState().refreshLayouts();
    } catch (failure) {
      setError(message(failure, "The layout could not be deleted."));
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-col gap-1 px-3 py-2" data-testid="saved-layout" data-layout-id={saved.id}>
      <div className="flex items-center gap-2">
        {mode === "rename" ? (
          <input
            autoFocus
            aria-label={`New name for ${saved.name}`}
            value={name}
            maxLength={MAX_NAME}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              keepEscape(event, () => {
                setName(saved.name);
                setMode("view");
              });
              if (event.key === "Enter") {
                event.preventDefault();
                void rename();
              }
            }}
            className="h-7 min-w-0 flex-1 rounded-md border border-line-strong bg-canvas px-2 text-sm text-ink focus:border-accent/60 focus:outline-none"
          />
        ) : (
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm text-ink">{saved.name}</p>
            <p className="truncate text-[11px] text-ink-faint">{summary}</p>
          </div>
        )}
        {mode === "view" ? (
          <>
            <Button
              size="sm"
              icon={<FolderOpen size={13} />}
              onClick={() => {
                openSavedLayout(saved);
                onClose();
              }}
            >
              Open
            </Button>
            <IconButton label={`Rename ${saved.name}`} onClick={() => setMode("rename")}>
              <Pencil size={13} />
            </IconButton>
            <IconButton label={`Delete ${saved.name}`} onClick={() => setMode("delete")}>
              <Trash2 size={13} />
            </IconButton>
          </>
        ) : mode === "rename" ? (
          <>
            <IconButton label="Save the name" disabled={busy} onClick={() => void rename()}>
              <Check size={13} />
            </IconButton>
            <IconButton
              label="Cancel renaming"
              onClick={() => {
                setName(saved.name);
                setMode("view");
              }}
            >
              <X size={13} />
            </IconButton>
          </>
        ) : (
          <>
            <span className="text-xs text-ink-muted">Delete this layout?</span>
            <Button size="sm" variant="danger" busy={busy} onClick={() => void remove()}>
              Delete
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setMode("view")}>
              Keep
            </Button>
          </>
        )}
      </div>
      {error ? <p className="text-xs text-danger">{error}</p> : null}
    </li>
  );
}

export function LayoutsDialog({ onClose }: { onClose: () => void }) {
  const layouts = useApp((state) => state.layouts);
  const sessions = useApp((state) => state.sessions);
  const known = useMemo(() => new Set(Object.keys(sessions)), [sessions]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replacing, setReplacing] = useState<SavedLayout | null>(null);
  const sorted = useMemo(
    () => [...layouts].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    [layouts],
  );

  const save = async (replace: SavedLayout | null) => {
    const trimmed = name.trim();
    if (trimmed === "") return;
    const existing = replace ?? layouts.find((layout) => sameName(layout.name, trimmed)) ?? null;
    if (existing && !replace) {
      setReplacing(existing);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const layout = useApp.getState().workspace.layout;
      if (existing) await api.layouts.update(existing.id, { layout });
      else await api.layouts.create(trimmed, layout);
      await useApp.getState().refreshLayouts();
      useApp
        .getState()
        .notify(existing ? `Replaced the layout “${existing.name}”.` : `Saved the layout “${trimmed}”.`);
      setName("");
      setReplacing(null);
    } catch (failure) {
      setError(message(failure, "The layout could not be saved."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Saved layouts"
      description="A layout remembers which sessions are open in which groups and tabs."
      onClose={onClose}
      onSubmit={() => void save(null)}
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <input
              autoFocus
              aria-label="Name for the current layout"
              placeholder="Name for the current layout"
              value={name}
              maxLength={MAX_NAME}
              onChange={(event) => {
                setName(event.target.value);
                setReplacing(null);
              }}
              className="h-8 min-w-0 flex-1 rounded-md border border-line-strong bg-canvas px-2.5 text-sm text-ink placeholder:text-ink-faint focus:border-accent/60 focus:outline-none"
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              icon={<Save size={13} />}
              busy={busy}
              disabled={name.trim() === ""}
            >
              Save current layout
            </Button>
          </div>
          {replacing ? (
            <Callout tone="warn" title={`Replace “${replacing.name}”?`}>
              <span className="flex flex-wrap items-center gap-2">
                A layout with this name exists. Replacing it keeps its name and stores the current arrangement
                instead.
                <Button size="sm" variant="danger" busy={busy} onClick={() => void save(replacing)}>
                  Replace
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setReplacing(null)}>
                  Cancel
                </Button>
              </span>
            </Callout>
          ) : null}
          {error ? <Callout tone="error">{error}</Callout> : null}
        </div>
        {sorted.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line-strong px-3 py-6 text-center text-sm text-ink-faint">
            No saved layouts yet.
          </p>
        ) : (
          <ul
            className="flex flex-col divide-y divide-line rounded-lg border border-line"
            aria-label="Saved layouts"
          >
            {sorted.map((saved) => (
              <LayoutRow key={saved.id} saved={saved} known={known} onClose={onClose} />
            ))}
          </ul>
        )}
        <p className="text-xs leading-5 text-ink-faint">
          Opening a layout only arranges tabs. It never starts, stops or restarts a session, and sessions that
          were deleted since are left out.
        </p>
      </div>
    </Dialog>
  );
}
