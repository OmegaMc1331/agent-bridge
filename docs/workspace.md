# Workspace

The workspace shows your terminals, in groups of tabs that you arrange as you like.

**Nothing in the workspace starts or stops an agent.** Closing a tab or a group, changing the layout, reloading the page and closing the browser leave every agent running. Only **Stop**, **Restart** and **Delete** change a session, and they ask first when *Confirm before stopping* is on.

## Groups and tabs

- Each group has a row of tabs, one per session, and shows the active one. A session has at most one tab.
- A new session opens in the focused group. To open one that has no tab, select it in the sidebar.
- Closing a tab (its ✕, the middle mouse button or `Ctrl+Alt+W`) only removes it from the workspace.
- Right-click a tab to move it, or to rename, export, stop, restart or delete its session.
- There can be 8 groups, with 32 tabs each.

## Splitting and resizing

- **Split right** and **Split down** add an empty group beside or below the focused one.
- Drag a divider to resize. The terminals are resized once, when you release it.
- **Single**, **Split** and **Quad** rearrange the tabs into one, two or four groups, without closing any.
- **Maximize** (`Ctrl+Alt+M`) shows only the focused group until you restore it.

## Moving tabs

Drag a tab along its bar to reorder it, onto another group to move it there, or near the edge of a group to split that group. Sessions can also be dragged from the sidebar.

## Hidden terminals

A tab that is not shown keeps receiving output, so switching back to it is immediate. A window keeps up to 6 hidden terminals ready; older ones are rebuilt when you show them again, which takes a moment with a long scrollback.

## New output

A dot marks a session that printed something while no window showed it. Showing its terminal clears the dot.

## Several windows

Every window shows the same groups and tabs. If two windows change the workspace at the same time, the second change is refused, and that window loads the newer workspace and says so. Only one window at a time types into a session ([one controller](session-lifecycle.md#several-windows-one-controller)).

## Sidebar

- **Search** (`Ctrl+Alt+K`) filters projects by name, and sessions by name or agent.
- Star a project from its menu to keep it under **Favorites**. **Recent** lists the last five sessions you opened.
- Drag projects and sessions to reorder them.

## Command palette

`Ctrl+Shift+P` lists every command, open session and saved layout. Type to filter. A command that does not apply is shown disabled, with the reason. **Stop**, **Restart** and **Delete** ask for the same confirmation as their buttons.

![The command palette filtered to the split commands, each with its shortcut](images/command-palette.png)

## Finding text in a terminal

`Ctrl+Shift+F` searches the focused terminal, scrollback included. `Enter` and `Shift+Enter` move between matches.

![The search bar over a PowerShell terminal, with one match of “token” highlighted](images/terminal-search.png)

You can match case, whole words or a regular expression (`Alt+C`, `Alt+W`, `Alt+R`). The search stays in the page: nothing you type in it reaches the agent. Patterns are limited to 200 characters, and regular expressions that could take very long are refused.

## Exporting output

**Export output…**, in a tab's menu or the palette, saves a session's output as a file: plain text (`.txt`) or text with colours (`.ansi`), and the whole scrollback or only the screen.

The file starts at the oldest line still kept. Control sequences other than colours and styles are removed, so the file is safe to print in a terminal.

## Saved layouts

**Saved layouts**, in the toolbar, saves the arrangement of groups and tabs under a name. Opening a layout only rearranges tabs; sessions deleted since then are left out. You can keep 50 layouts.
