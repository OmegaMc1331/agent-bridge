import { Copy, FileDiff, FolderSearch, GitBranch, History, Play, Trash2, Unlink } from "lucide-react";

import type { Worktree } from "../../api/types";
import type { MenuEntry } from "../../components/Menu";
import { useApp } from "../../stores/app";
import { openDialog } from "../../stores/dialogs";
import { openPanelFor } from "./target";

export function copyText(text: string, what = "Path"): void {
  navigator.clipboard
    ?.writeText(text)
    .then(() => useApp.getState().notify(`${what} copied to the clipboard.`, "success"))
    .catch(() => useApp.getState().notify(text, "info"));
}

export function removable(worktree: Worktree): string | null {
  if (worktree.main) return "The main working tree cannot be removed.";
  if (worktree.home) return "This folder is the project itself.";
  if (worktree.origin !== "managed")
    return "Only working trees created by Agent Bridge can be removed. Forget it instead.";
  return null;
}

export function forgettable(worktree: Worktree): string | null {
  if (worktree.home) return "This folder is the project itself.";
  if (worktree.origin === "managed" && worktree.state === "available")
    return "Created by Agent Bridge: remove it instead.";
  return null;
}

export function worktreeActions(worktree: Worktree): MenuEntry[] {
  const available = worktree.state === "available";
  const remove = removable(worktree);
  const forget = forgettable(worktree);
  const entries: MenuEntry[] = [
    {
      label: "New session here",
      icon: <Play size={14} />,
      disabled: !available,
      hint: available ? undefined : "Unavailable",
      onSelect: () =>
        openDialog({ kind: "new-session", projectId: worktree.project_id, worktreeId: worktree.id }),
    },
    {
      label: "Show changes",
      icon: <FileDiff size={14} />,
      onSelect: () =>
        openPanelFor({ tab: "changes", projectId: worktree.project_id, worktreeId: worktree.id }),
    },
    {
      label: "Show history",
      icon: <History size={14} />,
      onSelect: () =>
        openPanelFor({ tab: "history", projectId: worktree.project_id, worktreeId: worktree.id }),
    },
    {
      label: "Switch branch…",
      icon: <GitBranch size={14} />,
      disabled: !available,
      onSelect: () => openDialog({ kind: "switch-branch", worktree }),
    },
    { label: "Copy path", icon: <Copy size={14} />, onSelect: () => copyText(worktree.path) },
  ];
  if (worktree.state === "missing" || worktree.state === "unlisted" || worktree.moved_to)
    entries.push({
      label: "Locate…",
      icon: <FolderSearch size={14} />,
      onSelect: () => openDialog({ kind: "relocate-worktree", worktree }),
    });
  if (!worktree.home) {
    entries.push("separator");
    if (!forget)
      entries.push({
        label: "Forget…",
        icon: <Unlink size={14} />,
        onSelect: () => openDialog({ kind: "forget-worktree", worktree }),
      });
    if (!remove)
      entries.push({
        label: "Remove…",
        icon: <Trash2 size={14} />,
        danger: true,
        onSelect: () => openDialog({ kind: "remove-worktree", worktree }),
      });
  }
  return entries;
}
