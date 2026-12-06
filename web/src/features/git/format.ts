import type { Change, FileChange, GitOperationInProgress, WorktreeStatus } from "../../api/types";

export type ChangeSection = "conflicts" | "staged" | "unstaged" | "untracked";

export interface SectionedChange {
  key: string;
  section: ChangeSection;
  change: Change;
  letter: string;
}

export const SECTION_TITLES: Record<ChangeSection, string> = {
  conflicts: "Conflicts",
  staged: "Staged",
  unstaged: "Unstaged",
  untracked: "Untracked",
};

const LETTER_NAMES: Record<string, string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
  R: "Renamed",
  C: "Copied",
  T: "Type changed",
  U: "Conflict",
  "?": "Untracked",
  "!": "Ignored",
};

export function letterName(letter: string): string {
  return LETTER_NAMES[letter] ?? "Changed";
}

export function letterTone(letter: string): string {
  switch (letter) {
    case "A":
    case "?":
      return "text-accent";
    case "D":
      return "text-danger";
    case "U":
      return "text-orange";
    case "R":
    case "C":
      return "text-info";
    default:
      return "text-warn";
  }
}

function sideLetter(change: Change, side: "index" | "worktree"): string {
  if (change.kind === "renamed" && side === "index") return "R";
  if (change.kind === "copied" && side === "index") return "C";
  const letter = side === "index" ? change.index : change.worktree;
  return letter === "." ? "M" : letter;
}

export function sectionChanges(status: WorktreeStatus): Record<ChangeSection, SectionedChange[]> {
  const sections: Record<ChangeSection, SectionedChange[]> = {
    conflicts: [],
    staged: [],
    unstaged: [],
    untracked: [],
  };
  for (const change of status.entries) {
    if (change.kind === "ignored") continue;
    if (change.kind === "unmerged") {
      sections.conflicts.push({ key: `c:${change.path}`, section: "conflicts", change, letter: "U" });
    } else if (change.kind === "untracked") {
      sections.untracked.push({ key: `u:${change.path}`, section: "untracked", change, letter: "?" });
    } else {
      if (change.staged)
        sections.staged.push({
          key: `s:${change.path}`,
          section: "staged",
          change,
          letter: sideLetter(change, "index"),
        });
      if (change.unstaged)
        sections.unstaged.push({
          key: `w:${change.path}`,
          section: "unstaged",
          change,
          letter: sideLetter(change, "worktree"),
        });
    }
  }
  return sections;
}

export function changedFiles(status: WorktreeStatus): number {
  return new Set(status.entries.filter((entry) => entry.kind !== "ignored").map((entry) => entry.path)).size;
}

export function splitPath(path: string): { directory: string; name: string } {
  const index = path.lastIndexOf("/");
  if (index === -1) return { directory: "", name: path };
  return { directory: path.slice(0, index + 1), name: path.slice(index + 1) };
}

export function visiblePath(path: string): string {
  let shown = "";
  for (const character of path) {
    const code = character.charCodeAt(0);
    if (code >= 0x20 && code !== 0x7f) shown += character;
    else if (character === "\n") shown += "\\n";
    else if (character === "\t") shown += "\\t";
    else shown += `\\x${code.toString(16).padStart(2, "0")}`;
  }
  return shown;
}

export function fileChangeLetter(change: FileChange): string {
  return change.status === "?" ? "?" : change.status.toUpperCase();
}

const OPERATION_NAMES: Record<GitOperationInProgress, string> = {
  merge: "A merge",
  rebase: "A rebase",
  am: "Applying patches",
  "cherry-pick": "A cherry-pick",
  revert: "A revert",
  bisect: "A bisect",
};

export function operationText(operation: GitOperationInProgress): string {
  return `${OPERATION_NAMES[operation]} is in progress.`;
}

export function shortOid(oid: string | null | undefined): string {
  return oid ? oid.slice(0, 7) : "";
}

export function relativeTime(seconds: number, now = Date.now()): string {
  const delta = Math.round(now / 1000 - seconds);
  if (delta < 45) return "just now";
  const minutes = Math.round(delta / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} d ago`;
  return new Date(seconds * 1000).toLocaleDateString();
}

export function absoluteTime(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString();
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

export function trackingText(status: WorktreeStatus): string | null {
  if (status.detached) return null;
  if (!status.upstream) return "No upstream branch";
  const ahead = status.ahead ?? 0;
  const behind = status.behind ?? 0;
  if (ahead === 0 && behind === 0) return `Up to date with ${status.upstream} (local refs)`;
  const parts = [ahead > 0 ? `${ahead} ahead` : null, behind > 0 ? `${behind} behind` : null].filter(Boolean);
  return `${parts.join(", ")} ${status.upstream} (local refs)`;
}
