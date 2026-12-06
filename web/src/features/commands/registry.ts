import { useApp } from "../../stores/app";
import { openDialog, useDialogs } from "../../stores/dialogs";
import {
  type Preset,
  type Side,
  applyPreset,
  closeGroup,
  closeOtherTabs,
  closeTab,
  cycleGroup,
  cycleTab,
  focusGroup,
  focusedGroup,
  groupsOf,
  moveTab,
  moveTabToNewGroup,
  neighbour,
  resetSizes,
  shapeOf,
  splitGroup,
  toggleMaximize,
} from "../../stores/layout";
import { removable, forgettable } from "../git/actions";
import { focusWorktreePicker } from "../git/GitPanel";
import { commandTarget, openPanelFor } from "../git/target";
import { focusSidebarSearch } from "../projects/Sidebar";
import { type GitTab, useGit } from "../../stores/git";
import { useSupervision } from "../../stores/supervision";
import { downloadEvents } from "../supervision/ActivityView";
import { RUNS_ID, SESSION_FILTER_ID } from "../supervision/SupervisionView";
import { sessionActions } from "../sessions/actions";
import { registry as terminals } from "../terminals/registry";
import { useTerminalSearch } from "../terminals/search";
import { canonical } from "./keys";

export type Category =
  "General" | "Session" | "Tab" | "Group" | "Layout" | "Terminal" | "Git" | "Supervision";

export interface Command {
  id: string;
  title: string;
  category: Category;
  shortcut?: string;
  keywords?: string;
  run: () => void;
  disabled?: () => string | null;
}

const app = () => useApp.getState();
const layout = () => app().workspace.layout;
const focused = () => focusedGroup(layout());
const focusedSession = () => {
  const id = focused().active;
  return id ? app().sessions[id] : undefined;
};

const NO_SESSION = "No session is shown in the focused group.";
const ONE_GROUP = "The workspace has only one group.";

const needsSession = () => (focusedSession() ? null : NO_SESSION);
const needsGroups = () => (groupsOf(layout().root).length > 1 ? null : ONE_GROUP);

function withSession(run: (id: string) => void): () => void {
  return () => {
    const id = focused().active;
    if (id) run(id);
  };
}

const SIDES: Record<Side, { where: string; key: string }> = {
  left: { where: "on the left", key: "ArrowLeft" },
  right: { where: "on the right", key: "ArrowRight" },
  up: { where: "above", key: "ArrowUp" },
  down: { where: "below", key: "ArrowDown" },
};

function focusSide(side: Side): Command {
  const { where, key } = SIDES[side];
  return {
    id: `group.focus-${side}`,
    title: `Focus the group ${where}`,
    category: "Group",
    shortcut: `Mod+Alt+${key}`,
    run: () => {
      const target = neighbour(layout(), side);
      if (target) app().changeLayout((current) => focusGroup(current, target));
    },
    disabled: () => (neighbour(layout(), side) ? null : `There is no group ${where}.`),
  };
}

function preset(value: Preset, title: string, key: string): Command {
  return {
    id: `layout.${value}`,
    title: `${title} layout`,
    category: "Layout",
    shortcut: `Mod+Alt+${key}`,
    run: () => app().changeLayout((current) => applyPreset(current, value)),
    disabled: () => (shapeOf(layout()) === value ? `The ${title} layout is already in place.` : null),
  };
}

function gitUnavailable(): string | null {
  const status = app().status;
  if (!status?.git.available) return "Git was not found on this computer.";
  if (!status.git.worktrees)
    return `Git ${status.git.minimum_for_worktrees} or later is needed. This computer has ${status.git.version ?? "an older version"}.`;
  if (app().projects.length === 0) return "Add a project first.";
  return null;
}

function needsWorktree(
  check?: (worktree: NonNullable<ReturnType<typeof commandTarget>["worktree"]>) => string | null,
) {
  return () => {
    const blocked = gitUnavailable();
    if (blocked) return blocked;
    const target = commandTarget();
    if (!target.project) return "Select a project first.";
    if (!target.list) {
      void useGit.getState().loadWorktrees(target.project.id);
      return "Reading the working trees of the project…";
    }
    if (!target.worktree) return "This project has no working tree Agent Bridge can use.";
    return check ? check(target.worktree) : null;
  };
}

function withWorktree(
  run: (worktree: NonNullable<ReturnType<typeof commandTarget>["worktree"]>) => void,
): () => void {
  return () => {
    const worktree = commandTarget().worktree;
    if (worktree) run(worktree);
  };
}

function showGit(tab: GitTab): () => void {
  return () => {
    const target = commandTarget();
    openPanelFor({ tab, projectId: target.project?.id ?? null, worktreeId: target.worktree?.id ?? null });
  };
}

// The session a supervision command is about: the one selected in the
// supervision view, otherwise the one shown in the focused group.
function supervisedSession(): string | null {
  const supervision = useSupervision.getState();
  if (supervision.view === "supervision" && supervision.selected) return supervision.selected;
  return focused().active ?? null;
}

function showDetails(focusId?: string): void {
  const id = supervisedSession();
  if (!id) return;
  const supervision = useSupervision.getState();
  supervision.select(id);
  supervision.setView("supervision");
  if (focusId) requestAnimationFrame(() => document.getElementById(focusId)?.focus());
}

function supervisionCommands(): Command[] {
  const supervision = () => useSupervision.getState();
  const needsSupervisedSession = () => (supervisedSession() ? null : NO_SESSION);
  const exportAs = (format: "json" | "csv") => () =>
    void downloadEvents(supervision().filters, format).catch((error: unknown) =>
      app().report(error, "Could not export the activity."),
    );
  return [
    {
      id: "supervision.show",
      title: "Show supervision",
      category: "Supervision",
      shortcut: "Mod+Alt+O",
      keywords: "monitor agents overview cpu memory activity status dashboard",
      run: () => supervision().setView(supervision().view === "supervision" ? "terminals" : "supervision"),
    },
    {
      id: "supervision.details",
      title: "Show session details",
      category: "Supervision",
      keywords: "supervision cpu memory runs status inspect",
      run: () => showDetails(),
      disabled: needsSupervisedSession,
    },
    {
      id: "supervision.runs",
      title: "Show execution history",
      category: "Supervision",
      keywords: "runs executions exits restarts history",
      run: () => showDetails(RUNS_ID),
      disabled: needsSupervisedSession,
    },
    {
      id: "supervision.filter",
      title: "Filter sessions",
      category: "Supervision",
      keywords: "supervision search find narrow",
      run: () => {
        supervision().setView("supervision");
        requestAnimationFrame(() => document.getElementById(SESSION_FILTER_ID)?.focus());
      },
    },
    {
      id: "supervision.refresh",
      title: "Refresh resource metrics",
      category: "Supervision",
      keywords: "cpu memory reload update sample",
      run: () => supervision().refreshMetrics(),
    },
    {
      id: "supervision.activity",
      title: "Show activity",
      category: "Supervision",
      shortcut: "Mod+Alt+Y",
      keywords: "timeline events history journal",
      run: () => supervision().setView("activity"),
    },
    {
      id: "supervision.terminals",
      title: "Show terminals",
      category: "Supervision",
      keywords: "workspace sessions tabs",
      run: () => supervision().setView("terminals"),
    },
    {
      id: "notifications.open",
      title: "Show notifications",
      category: "Supervision",
      keywords: "alerts bell inbox",
      run: () => supervision().setCenterOpen(!supervision().centerOpen),
    },
    {
      id: "notifications.read-all",
      title: "Mark all notifications read",
      category: "Supervision",
      keywords: "clear alerts",
      run: () => void supervision().markAllRead(),
      disabled: () => (supervision().unread > 0 ? null : "There are no unread notifications."),
    },
    {
      id: "supervision.export-json",
      title: "Export activity as JSON",
      category: "Supervision",
      keywords: "download events timeline",
      run: exportAs("json"),
    },
    {
      id: "supervision.export-csv",
      title: "Export activity as CSV",
      category: "Supervision",
      keywords: "download events timeline spreadsheet",
      run: exportAs("csv"),
    },
    {
      id: "supervision.settings",
      title: "Open notification settings",
      category: "Supervision",
      keywords: "supervision rules notifications silence retention desktop",
      run: () => openDialog({ kind: "settings", tab: "supervision" }),
    },
  ];
}

function gitCommands(): Command[] {
  return [
    {
      id: "git.panel",
      title: "Show or hide the Git panel",
      category: "Git",
      shortcut: "Mod+Alt+G",
      keywords: "git changes diff branches history worktrees",
      run: () => (useGit.getState().panel.open ? useGit.getState().closePanel() : openPanelFor()),
      disabled: gitUnavailable,
    },
    {
      id: "git.show-changes",
      title: "Show changes",
      category: "Git",
      keywords: "git status diff modified staged",
      run: showGit("changes"),
      disabled: needsWorktree(),
    },
    {
      id: "git.show-history",
      title: "Show history",
      category: "Git",
      keywords: "git log commits",
      run: showGit("history"),
      disabled: needsWorktree(),
    },
    {
      id: "git.compare",
      title: "Compare branches",
      category: "Git",
      keywords: "git diff branch compare ahead behind",
      run: showGit("branches"),
      disabled: needsWorktree(),
    },
    {
      id: "git.switch-view",
      title: "Switch worktree view",
      category: "Git",
      keywords: "git working tree panel choose",
      run: () => {
        openPanelFor({ tab: useGit.getState().panel.tab });
        setTimeout(() => focusWorktreePicker(), 0);
      },
      disabled: gitUnavailable,
    },
    {
      id: "git.refresh",
      title: "Refresh Git status",
      category: "Git",
      keywords: "git reload status",
      run: withWorktree((worktree) => {
        void useGit.getState().loadStatus(worktree.id, true);
        void useGit.getState().loadWorktrees(worktree.project_id);
        app().notify(`Refreshing ${worktree.branch ?? worktree.name}.`);
      }),
      disabled: needsWorktree((worktree) =>
        worktree.state === "available" ? null : "This working tree is not available.",
      ),
    },
    {
      id: "git.create-worktree",
      title: "Create worktree",
      category: "Git",
      keywords: "git working tree new branch",
      run: withWorktree((worktree) =>
        openDialog({ kind: "create-worktree", projectId: worktree.project_id }),
      ),
      disabled: needsWorktree(),
    },
    {
      id: "git.import-worktree",
      title: "Import worktree",
      category: "Git",
      keywords: "git working tree existing track",
      run: withWorktree((worktree) =>
        openDialog({ kind: "import-worktree", projectId: worktree.project_id }),
      ),
      disabled: needsWorktree(),
    },
    {
      id: "git.new-session",
      title: "New session in worktree",
      category: "Git",
      keywords: "git agent start working tree",
      run: withWorktree((worktree) =>
        openDialog({ kind: "new-session", projectId: worktree.project_id, worktreeId: worktree.id }),
      ),
      disabled: needsWorktree((worktree) =>
        worktree.state === "available" ? null : "This working tree is not available.",
      ),
    },
    {
      id: "git.create-branch",
      title: "Create branch",
      category: "Git",
      keywords: "git new branch",
      run: withWorktree((worktree) =>
        openDialog({
          kind: "create-branch",
          projectId: worktree.project_id,
          repositoryId: worktree.repository_id,
          start: worktree.branch ?? worktree.head ?? "HEAD",
        }),
      ),
      disabled: needsWorktree(),
    },
    {
      id: "git.switch-branch",
      title: "Switch branch",
      category: "Git",
      keywords: "git checkout switch",
      run: withWorktree((worktree) => openDialog({ kind: "switch-branch", worktree })),
      disabled: needsWorktree((worktree) =>
        worktree.state === "available" ? null : "This working tree is not available.",
      ),
    },
    {
      id: "git.remove-worktree",
      title: "Remove managed worktree",
      category: "Git",
      keywords: "git delete working tree",
      run: withWorktree((worktree) => openDialog({ kind: "remove-worktree", worktree })),
      disabled: needsWorktree(removable),
    },
    {
      id: "git.forget-worktree",
      title: "Forget imported worktree",
      category: "Git",
      keywords: "git untrack working tree",
      run: withWorktree((worktree) => openDialog({ kind: "forget-worktree", worktree })),
      disabled: needsWorktree(forgettable),
    },
  ];
}

export function commands(): Command[] {
  return [
    {
      id: "palette.open",
      title: "Show all commands",
      category: "General",
      shortcut: "Mod+Shift+P",
      keywords: "command palette",
      run: () => openPalette(),
    },
    {
      id: "sidebar.search",
      title: "Search projects and sessions",
      category: "General",
      shortcut: "Mod+Alt+K",
      keywords: "find filter sidebar",
      run: () => focusSidebarSearch(),
    },
    {
      id: "settings.open",
      title: "Open settings",
      category: "General",
      keywords: "preferences options",
      run: () => openDialog({ kind: "settings", tab: "terminal" }),
    },
    {
      id: "settings.shortcuts",
      title: "Customize keyboard shortcuts",
      category: "General",
      keywords: "keybindings keys",
      run: () => openDialog({ kind: "settings", tab: "shortcuts" }),
    },
    {
      id: "session.new",
      title: "New session",
      category: "Session",
      shortcut: "Mod+Alt+N",
      keywords: "start agent",
      run: () =>
        openDialog({
          kind: "new-session",
          projectId: focusedSession()?.project_id ?? app().workspace.selected_project,
        }),
      disabled: () => (app().projects.length > 0 ? null : "Import or clone a project first."),
    },
    {
      id: "session.rename",
      title: "Rename session",
      category: "Session",
      run: () => {
        const session = focusedSession();
        if (session) sessionActions.rename(session);
      },
      disabled: needsSession,
    },
    {
      id: "session.stop",
      title: "Stop session",
      category: "Session",
      keywords: "end kill",
      run: () => {
        const session = focusedSession();
        if (session) sessionActions.stop(session);
      },
      disabled: () => {
        const session = focusedSession();
        if (!session) return NO_SESSION;
        return ["starting", "running"].includes(session.status) ? null : "The session is not running.";
      },
    },
    {
      id: "session.restart",
      title: "Restart session",
      category: "Session",
      run: () => {
        const session = focusedSession();
        if (session) sessionActions.restart(session);
      },
      disabled: () => {
        const session = focusedSession();
        if (!session) return NO_SESSION;
        return session.status === "stopping" ? "The session is stopping." : null;
      },
    },
    {
      id: "session.delete",
      title: "Delete session",
      category: "Session",
      run: () => {
        const session = focusedSession();
        if (session) sessionActions.remove(session);
      },
      disabled: () => {
        const session = focusedSession();
        if (!session) return NO_SESSION;
        return ["starting", "running", "stopping"].includes(session.status)
          ? "Stop the session first."
          : null;
      },
    },
    {
      id: "terminal.focus",
      title: "Focus the terminal",
      category: "Terminal",
      run: () => {
        const id = focused().active;
        if (id) terminals.get(id)?.focus();
      },
      disabled: needsSession,
    },
    {
      id: "terminal.search",
      title: "Find in terminal",
      category: "Terminal",
      shortcut: "Mod+Shift+F",
      keywords: "search scrollback history",
      run: withSession((id) => useTerminalSearch.getState().open(id)),
      disabled: needsSession,
    },
    {
      id: "terminal.export",
      title: "Export terminal output",
      category: "Terminal",
      keywords: "save download text ansi",
      run: () => {
        const session = focusedSession();
        if (session) sessionActions.export(session);
      },
      disabled: needsSession,
    },
    {
      id: "tab.close",
      title: "Close tab (the session keeps running)",
      category: "Tab",
      shortcut: "Mod+Alt+W",
      run: withSession((id) => app().changeLayout((current) => closeTab(current, id))),
      disabled: needsSession,
    },
    {
      id: "tab.close-others",
      title: "Close other tabs in this group",
      category: "Tab",
      run: withSession((id) => app().changeLayout((current) => closeOtherTabs(current, id))),
      disabled: () => (focused().tabs.length > 1 ? null : "The group has no other tabs."),
    },
    {
      id: "tab.next",
      title: "Next tab",
      category: "Tab",
      shortcut: "Mod+Alt+PageDown",
      run: () => {
        app().changeLayout((current) => cycleTab(current, 1));
        const id = focused().active;
        if (id) app().openSession(id);
      },
      disabled: () => (focused().tabs.length > 1 ? null : "The group has only one tab."),
    },
    {
      id: "tab.previous",
      title: "Previous tab",
      category: "Tab",
      shortcut: "Mod+Alt+PageUp",
      run: () => {
        app().changeLayout((current) => cycleTab(current, -1));
        const id = focused().active;
        if (id) app().openSession(id);
      },
      disabled: () => (focused().tabs.length > 1 ? null : "The group has only one tab."),
    },
    {
      id: "tab.move-left",
      title: "Move tab left",
      category: "Tab",
      shortcut: "Mod+Alt+Shift+PageUp",
      run: withSession((id) => {
        const group = focused();
        const index = group.tabs.indexOf(id);
        if (index > 0) app().changeLayout((current) => moveTab(current, id, group.id, index - 1));
      }),
      disabled: () => {
        const group = focused();
        return group.active && group.tabs.indexOf(group.active) > 0 ? null : "The tab is already first.";
      },
    },
    {
      id: "tab.move-right",
      title: "Move tab right",
      category: "Tab",
      shortcut: "Mod+Alt+Shift+PageDown",
      run: withSession((id) => {
        const group = focused();
        const index = group.tabs.indexOf(id);
        if (index < group.tabs.length - 1)
          app().changeLayout((current) => moveTab(current, id, group.id, index + 2));
      }),
      disabled: () => {
        const group = focused();
        return group.active && group.tabs.indexOf(group.active) < group.tabs.length - 1
          ? null
          : "The tab is already last.";
      },
    },
    {
      id: "tab.move-new-group-right",
      title: "Move tab to a new group on the right",
      category: "Tab",
      run: withSession((id) => app().changeLayout((current) => moveTabToNewGroup(current, id, "right"))),
      disabled: needsSession,
    },
    {
      id: "tab.move-new-group-down",
      title: "Move tab to a new group below",
      category: "Tab",
      run: withSession((id) => app().changeLayout((current) => moveTabToNewGroup(current, id, "down"))),
      disabled: needsSession,
    },
    {
      id: "group.split-right",
      title: "Split right",
      category: "Group",
      shortcut: "Mod+Alt+S",
      run: () => app().changeLayout((current) => splitGroup(current, focused().id, "horizontal")),
    },
    {
      id: "group.split-down",
      title: "Split down",
      category: "Group",
      shortcut: "Mod+Alt+Shift+S",
      run: () => app().changeLayout((current) => splitGroup(current, focused().id, "vertical")),
    },
    {
      id: "group.maximize",
      title: "Maximize or restore the focused group",
      category: "Group",
      shortcut: "Mod+Alt+M",
      keywords: "zoom",
      run: () => app().changeLayout((current) => toggleMaximize(current, focused().id)),
      disabled: needsGroups,
    },
    {
      id: "group.close",
      title: "Close group (its sessions keep running)",
      category: "Group",
      shortcut: "Mod+Alt+Shift+W",
      run: () => app().changeLayout((current) => closeGroup(current, focused().id)),
      disabled: needsGroups,
    },
    {
      id: "group.focus-next",
      title: "Focus the next group",
      category: "Group",
      run: () => app().changeLayout((current) => cycleGroup(current, 1)),
      disabled: needsGroups,
    },
    {
      id: "group.focus-previous",
      title: "Focus the previous group",
      category: "Group",
      run: () => app().changeLayout((current) => cycleGroup(current, -1)),
      disabled: needsGroups,
    },
    focusSide("left"),
    focusSide("right"),
    focusSide("up"),
    focusSide("down"),
    preset("single", "Single", "1"),
    preset("split", "Split", "2"),
    preset("quad", "Quad", "3"),
    {
      id: "layout.save",
      title: "Save the current layout",
      category: "Layout",
      keywords: "saved layouts bookmark",
      run: () => openDialog({ kind: "layouts" }),
    },
    {
      id: "layout.manage",
      title: "Open, rename or delete saved layouts",
      category: "Layout",
      keywords: "saved layouts bookmark",
      run: () => openDialog({ kind: "layouts" }),
    },
    {
      id: "layout.reset-sizes",
      title: "Reset group sizes",
      category: "Layout",
      keywords: "equalize restore",
      run: () => app().changeLayout((current) => resetSizes(current)),
      disabled: () => (layout().root.type === "split" || layout().maximized_group ? null : ONE_GROUP),
    },
    ...gitCommands(),
    ...supervisionCommands(),
  ];
}

export function bindingsFor(
  overrides: Record<string, string>,
  list: Command[] = commands(),
): Map<string, string> {
  const bindings = new Map<string, string>();
  for (const command of list) {
    const override = overrides[command.id];
    const binding = override ?? command.shortcut ?? "";
    if (binding) bindings.set(command.id, canonical(binding));
  }
  return bindings;
}

export function conflicts(bindings: Map<string, string>): Map<string, string[]> {
  const byBinding = new Map<string, string[]>();
  for (const [id, binding] of bindings) byBinding.set(binding, [...(byBinding.get(binding) ?? []), id]);
  return new Map([...byBinding].filter(([, ids]) => ids.length > 1));
}

export function openPalette(): void {
  const dialogs = useDialogs.getState();
  const open = dialogs.stack.find((dialog) => dialog.kind === "palette");
  if (open) dialogs.close(open.key);
  else openDialog({ kind: "palette" });
}
