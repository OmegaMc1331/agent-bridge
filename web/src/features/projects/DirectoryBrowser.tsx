import { ArrowUp, Folder, FolderGit2, House } from "lucide-react";
import { useEffect, useState } from "react";

import { ApiError, api } from "../../api/client";
import type { DirectoryListing } from "../../api/types";
import { IconButton } from "../../components/Button";
import { Spinner } from "../../components/Spinner";

export interface DirectoryBrowserProps {
  initialPath?: string;
  onNavigate: (listing: DirectoryListing) => void;
  onChooseRepository?: (path: string) => void;
}

export function DirectoryBrowser({ initialPath, onNavigate, onChooseRepository }: DirectoryBrowserProps) {
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [typed, setTyped] = useState("");
  const [target, setTarget] = useState<{ path: string | undefined }>({ path: initialPath });

  useEffect(() => {
    let cancelled = false;
    api.directories(target.path).then(
      (next) => {
        if (cancelled) return;
        setListing(next);
        setTyped(next.path);
        setError(null);
        setLoading(false);
        onNavigate(next);
      },
      (failure: unknown) => {
        if (cancelled) return;
        setError(failure instanceof ApiError ? failure.message : "Could not read this folder.");
        setLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [target, onNavigate]);

  const load = (path: string | undefined) => {
    setLoading(true);
    setTarget({ path });
  };

  return (
    <div className="flex flex-col overflow-hidden rounded-lg border border-line-strong bg-canvas">
      <div className="flex items-center gap-1 border-b border-line p-1.5">
        <IconButton
          label="Parent folder"
          disabled={!listing?.parent || loading}
          onClick={() => listing?.parent && load(listing.parent)}
        >
          <ArrowUp size={14} />
        </IconButton>
        <IconButton label="Home folder" disabled={loading} onClick={() => load(listing?.home)}>
          <House size={14} />
        </IconButton>
        <input
          aria-label="Folder path"
          value={typed}
          spellCheck={false}
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              load(typed);
            }
          }}
          className="h-7 min-w-0 flex-1 rounded border border-transparent bg-transparent px-2 font-mono text-xs text-ink focus:border-line-strong focus:outline-none"
        />
        {listing && listing.roots.length > 1 ? (
          <select
            aria-label="Drive"
            value={
              listing.roots.find((root) => listing.path.toLowerCase().startsWith(root.toLowerCase())) ?? ""
            }
            onChange={(event) => load(event.target.value)}
            className="h-7 rounded border border-line-strong bg-raised px-1.5 text-xs text-ink"
          >
            {listing.roots.map((root) => (
              <option key={root} value={root}>
                {root}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      <div className="relative h-64 overflow-y-auto" aria-busy={loading}>
        {error ? (
          <p className="p-3 text-xs text-danger" role="alert">
            {error}
          </p>
        ) : null}
        {loading && !listing ? (
          <div className="flex h-full items-center justify-center text-ink-faint">
            <Spinner />
          </div>
        ) : null}
        {listing && listing.entries.length === 0 && !error ? (
          <p className="p-3 text-xs text-ink-faint">This folder has no subfolders.</p>
        ) : null}
        <ul className={loading ? "opacity-60" : ""}>
          {listing?.entries.map((entry) => (
            <li key={entry.path} className="group flex items-center">
              <button
                type="button"
                onClick={() => load(entry.path)}
                className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-hover focus-visible:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              >
                {entry.repository ? (
                  <FolderGit2 size={15} className="shrink-0 text-accent" />
                ) : (
                  <Folder size={15} className="shrink-0 text-ink-faint" />
                )}
                <span className="truncate text-ink">{entry.name}</span>
                {entry.repository ? (
                  <span className="shrink-0 rounded bg-accent/12 px-1.5 text-[10px] font-medium text-accent">
                    Git
                  </span>
                ) : null}
              </button>
              {entry.repository && onChooseRepository ? (
                <button
                  type="button"
                  onClick={() => onChooseRepository(entry.path)}
                  className="mr-2 shrink-0 rounded px-2 py-0.5 text-xs text-accent opacity-0 hover:bg-accent/10 focus-visible:opacity-100 group-hover:opacity-100"
                >
                  Import
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {listing?.truncated ? (
          <p className="px-3 py-2 text-xs text-ink-faint">
            Only the first folders are shown. Type a path to go further.
          </p>
        ) : null}
      </div>
    </div>
  );
}
