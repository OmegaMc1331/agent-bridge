# Workspace

The workspace is the right-hand side of the window: terminal groups, their tabs, and the layout that arranges them. This page describes how it behaves. Keys are listed in [keyboard-shortcuts.md](keyboard-shortcuts.md), terminal settings in [terminal-preferences.md](terminal-preferences.md).

A rule holds everywhere below: **nothing in the workspace starts, stops or restarts a process.** Closing a tab, closing a group, changing the layout, opening a saved layout, reloading the page and closing the browser leave every agent running. Only the explicit session actions (Stop, Restart, Delete) change a process, and they ask first when *Confirm before stopping* is on.

## Groups and tabs

- The workspace is made of **groups**. Each group has a row of **tabs**, one per session, and shows the terminal of its active tab.
- A session has at most one tab. Opening a session that already has a tab (from the sidebar, the command palette or a saved layout) switches to that tab.
- A new session opens in the focused group.
- **Closing a tab** (its ✕, the middle mouse button, or `Ctrl+Alt+W`) only removes it from the workspace. The session keeps running and stays in the sidebar; open it again to get its tab back.
- **Closing a group** closes its tabs the same way and gives its space to its neighbour. Closing the only group empties it.
- A tab's context menu (right click) has *Close tab*, *Close other tabs*, *Move left*, *Move right*, *Move to new group on the right*, *Move to new group below* and *Move to group N*, followed by the session's own actions: *Rename*, *Export output…*, *Stop* or *Restart*, and *Delete*. The same session actions are in the *Session actions* menu (…) of the tab bar and in the sidebar.
- Limits: 8 groups, 32 tabs per group.

## Splitting and resizing

- *Split right* places a new, empty group beside the focused one; *Split down* places it below. Splits nest, so any arrangement of up to 8 groups is possible.
- Drag a divider to resize. The share of each side stays between 10 % and 90 %. Terminals are resized once, when you release the divider, not continuously while you drag.
- *Reset group sizes* makes every split even again.
- The **Single**, **Split** and **Quad** buttons are presets. They rearrange the tabs into one, two or four groups. They never close a tab: with fewer groups, the tabs of the removed groups move into the remaining ones.
- **Maximize** (`Ctrl+Alt+M` or the button in a group's tab bar) shows only the focused group until you restore it. The other groups keep their tabs and are not resized.

## Moving tabs

- Drag a tab along the tab bar to reorder it, or with `Ctrl+Alt+Shift+Page Up` / `Page Down`.
- Drag a tab onto another group's tab bar or into the middle of its terminal to move it there.
- Drop it near an edge of a group (the left, right, top or bottom fifth) to split that group and place the tab in a new group on that side.
- Sessions can also be dragged from the sidebar into a group.

Moving a tab does not restart anything. The terminal keeps its scrollback; its size changes if the new group has another size.

## Hidden terminals

A terminal whose tab is open but not shown (an inactive tab, or a group hidden by maximize) stays alive in the page and keeps receiving output, so switching back is immediate and keeps the scroll position and selection. To bound memory, at most 6 hidden terminals are kept per window; beyond that, the least recently shown ones are released and rebuilt from the daemon's snapshot the next time they are shown.

Only the view that controls a session sets its size, and only while it is on screen. Switching tabs and restoring a maximized group send no resize; a terminal that is shown at a new size is resized once.

## New output

When a session produces output while no window shows it, a dot appears next to it in the sidebar and on its tab. Showing the terminal in any window clears it.

The daemon decides this from output positions, not the interface. Each terminal view tells the daemon whether it is on screen; output delivered while at least one view of the session is on screen counts as seen. A view is reported as hidden only after it has stayed hidden for 300 ms, so a terminal that is briefly remounted (for example when the layout changes) is not mistaken for a hidden one.

## Several windows

The workspace is stored by the daemon and shared by every window that is signed in: open a second window and it shows the same groups and tabs. Every saved change carries the revision it was based on. When two windows change the workspace at the same time, the daemon accepts the first change and refuses the second with `409 Conflict`; the refused window loads the newer workspace and says so ("The workspace was changed in another window"). An older window never silently overwrites a newer workspace.

Each session still has a single **controller**, the view whose keyboard input and size reach the agent. Other views of the session are view-only: they show the same output, and typing in them shows a reminder instead of sending keys. *Take control* moves control to that view. A view that is on screen takes control from a controller that is hidden, or whose page has stopped responding for 30 seconds ([liveness](terminal-protocol.md#liveness)).

## Sidebar

- **Search** (`Ctrl+Alt+K`) filters projects by name and sessions by name or agent. A project whose name matches shows all its sessions.
- **Favorites**: star a project from its menu to keep it in a *Favorites* section at the top.
- **Recent**: the five sessions you opened most recently, newest first.
- **Order**: drag projects and sessions to reorder them. The order is saved by the daemon and is the same in every window.
- Collapsed projects stay collapsed after a reload.

## Command palette

`Ctrl+Shift+P` (or the *Show all commands* button in the toolbar) opens a list of every command, open session and saved layout. Type to filter it: titles are matched first, then categories, project names and agent names. The order is deterministic. For the same query and the same data the results are always the same, with sessions ranked by how recently they were opened, then by name. The palette does not learn from what you pick.

Commands that do not apply right now are listed but disabled, with the reason. Destructive commands (*Stop*, *Restart*, *Delete*) open the same confirmation as their buttons; the palette and the shortcuts never skip it.

## Finding text in a terminal

`Ctrl+Shift+F` with a terminal focused opens a search bar over it. It searches the scrollback and the screen held by that terminal in the browser, highlights every match and moves between them with `Enter` / `Shift+Enter`.

![The search bar over a PowerShell terminal, with one match of “token” highlighted](images/terminal-search.png)

- Options: case sensitive, whole word, regular expression (`Alt+C`, `Alt+W`, `Alt+R` in the search field).
- The search runs in the page. The text you search for is never sent to the daemon or to the agent.
- Patterns are limited to 200 characters. Regular expressions with back-references, or with a repeated group that itself repeats or has alternatives (the shapes that can take exponential time), are refused before they run.
- It only finds what the terminal still holds; see [scrollback](terminal-preferences.md#scrollback).

## Exporting output

*Export output…* (tab menu, session actions or command palette) saves what Agent Bridge holds for one session as a file:

- **Plain text** (`.txt`), or **text with colours** (`.ansi`), which keeps only colour and style codes. Cursor movements, titles, hyperlinks and every other control sequence are removed, so the file can be viewed with `cat` or `less -R` without side effects.
- **Everything kept** (the scrollback and the screen) or **only the screen**.

The daemon renders the file from its own terminal state; the browser then offers it as a download, and nothing is written until you confirm. The file name is the session name and the time, for example `review-2026-11-30-1412.txt`. If older output had already left the scrollback, the file starts at the oldest line still kept and the interface says so. Exporting does not change the session or its history, and covers only the session you chose.

## Saved layouts

The *Saved layouts* dialog (toolbar) saves the current arrangement of groups and tabs under a name, and opens, renames or deletes saved layouts. Saved layouts also appear in the command palette under *Open layout*.

- Names are unique, ignoring case; saving under an existing name asks before replacing it. At most 50 layouts.
- **Opening a layout only rearranges tabs.** It never starts, stops or restarts a session. Sessions that were deleted since the layout was saved are left out, and the interface says how many.
- A layout is saved by the daemon, so every window sees the same list.
