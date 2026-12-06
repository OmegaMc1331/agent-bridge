import { useState } from "react";

import { Button } from "../../components/Button";
import { Code } from "../../components/Field";
import { useApp } from "../../stores/app";
import { Row } from "./TerminalSettings";

export function absolutePath(value: string): boolean {
  return value.startsWith("/") || value.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(value);
}

export function GitSettings() {
  const status = useApp((state) => state.status);
  const root = useApp((state) => state.preferences.git.worktree_root);
  const updatePreferences = useApp((state) => state.updatePreferences);
  const [draft, setDraft] = useState(root);
  const trimmed = draft.trim();
  const invalid = trimmed !== "" && !absolutePath(trimmed);
  const changed = trimmed !== root;

  return (
    <div className="flex flex-col" data-testid="git-settings">
      <Row
        label="Git"
        hint={
          status?.git.available
            ? status.git.worktrees
              ? "Working trees, branches, changes and history are available."
              : `Working trees need Git ${status.git.minimum_for_worktrees} or later.`
            : "Git was not found on this computer."
        }
      >
        <span className="shrink-0 font-mono text-xs text-ink-muted">
          {status?.git.version ?? "not found"}
        </span>
      </Row>
      <div className="flex flex-col gap-2 py-3">
        <label htmlFor="worktree-root" className="text-sm text-ink">
          Folder for new working trees
        </label>
        <p className="text-xs leading-5 text-ink-faint">
          Empty: next to each repository, in <Code>&lt;repository&gt;.worktrees</Code>. Otherwise an absolute
          path; each repository gets its own subfolder. Existing working trees are never moved.
        </p>
        <div className="flex gap-2">
          <input
            id="worktree-root"
            value={draft}
            spellCheck={false}
            autoComplete="off"
            maxLength={1024}
            aria-invalid={invalid}
            placeholder="Next to each repository"
            onChange={(event) => setDraft(event.target.value)}
            className={`h-8 min-w-0 flex-1 rounded-md border bg-canvas px-2.5 font-mono text-[13px] text-ink focus:outline-none focus:ring-2 focus:ring-accent/40 ${
              invalid ? "border-danger/60" : "border-line-strong"
            }`}
          />
          <Button
            size="sm"
            disabled={!changed || invalid}
            onClick={() => void updatePreferences({ git: { worktree_root: trimmed } })}
          >
            Save
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={root === "" && draft === ""}
            onClick={() => {
              setDraft("");
              void updatePreferences({ git: null });
            }}
          >
            Reset
          </Button>
        </div>
        {invalid ? (
          <p className="text-xs text-danger" role="alert">
            Use an absolute path.
          </p>
        ) : null}
      </div>
    </div>
  );
}
