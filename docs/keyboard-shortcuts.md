# Keyboard shortcuts

Shortcuts are written for Windows and Linux. On macOS, `Ctrl` in an application shortcut is `Cmd` and `Alt` is `Option`.

Every shortcut can be changed or removed in **Settings → Shortcuts**, and every command is also in the command palette, so nothing depends on a key combination.

## Defaults

| Shortcut | Command |
|---|---|
| `Ctrl+Shift+P` | Show all commands (command palette) |
| `Ctrl+Alt+K` | Search projects and sessions |
| `Ctrl+Alt+N` | New session |
| `Ctrl+Shift+F` | Find in terminal |
| `Ctrl+Alt+W` | Close tab (the session keeps running) |
| `Ctrl+Alt+Page Down` / `Page Up` | Next / previous tab |
| `Ctrl+Alt+Shift+Page Up` / `Page Down` | Move tab left / right |
| `Ctrl+Alt+S` | Split right |
| `Ctrl+Alt+Shift+S` | Split down |
| `Ctrl+Alt+M` | Maximize or restore the focused group |
| `Ctrl+Alt+Shift+W` | Close group (its sessions keep running) |
| `Ctrl+Alt+←` `→` `↑` `↓` | Focus the group on that side |
| `Ctrl+Alt+1` / `2` / `3` | Single / Split / Quad layout |
| `Ctrl+Alt+G` | Show or hide the Git panel |
| `Ctrl+Alt+O` | Show supervision (again: back to the terminals) |
| `Ctrl+Alt+Y` | Show activity |

Commands without a default shortcut (rename, stop, restart, delete, export, saved layouts, focus next or previous group, reset group sizes, settings, close other tabs, move a tab to a new group, and the Git commands: show changes, show history, compare branches, switch worktree view, refresh Git status, create, import, remove or forget a worktree, new session in worktree, create or switch a branch; and the supervision commands: show terminals, show session details, show execution history, filter sessions, refresh resource metrics, show notifications, mark all notifications read, export activity as JSON or CSV, open notification settings) can be given one in the settings.

The supervision shortcuts avoid combinations that browsers keep on macOS: `Cmd+Option+U` shows the page source in Chrome and Safari, and `Cmd+Option+B` opens Chrome's bookmarks.

In the find bar: `Enter` and `Shift+Enter` go to the next and previous match, `Alt+C`, `Alt+W` and `Alt+R` toggle case sensitivity, whole words and regular expressions, and `Escape` closes it.

## Keys that stay with the terminal

When a terminal has the focus, every key that is not an application shortcut goes to the program in it. The defaults are chosen so that terminal programs keep the keys they rely on:

- `Ctrl+C`, `Ctrl+D`, `Ctrl+Z`, `Ctrl+R`, `Ctrl+L` and every other `Ctrl+letter`, every `Ctrl+Shift+letter` other than `Ctrl+Shift+P` and `Ctrl+Shift+F`, and `Alt+letter` (word movement in shells and in Codex, Claude Code, OpenCode and Gemini CLI) reach the program.
- `Escape`, `Tab`, `Shift+Tab`, the arrows, `Home`, `End`, `Page Up`, `Page Down` and the function keys reach the program.
- Text typed with `AltGr` (for example `@`, `{` or `\` on many European layouts) is never taken for a `Ctrl+Alt` shortcut.
- `Ctrl+Shift+C` copies the selection and `Ctrl+Shift+V` pastes, as in most terminal emulators; neither can be assigned to a command. Without a selection, `Ctrl+Shift+C` goes to the program.

The end-to-end tests check that `Ctrl+C`, `Ctrl+R` and `Alt+B` reach a program unchanged while the terminal has the focus, and that the palette and search shortcuts work from the same place without sending anything to it.

## Dialogs

Every dialog follows the same keyboard contract (HARD-26):

- **Where it opens.** A form opens on its first field. A confirmation that cannot be undone (delete, remove, revoke, stop) opens on **Cancel**. A dialog with nothing to fill in opens on its title, so a screen reader starts with what it is about. A dialog that chooses a field itself (the name of a new session, for example) opens there.
- **Tab and Shift+Tab** go round the dialog's controls and stay inside it, including from the title.
- **Escape** closes the dialog, except while it is saving. In a dialog opened from another one, Escape closes only the one in front.
- **When it closes**, the focus goes back to the control that opened it, unless the dialog handed it on, as the new-session dialog does to the new terminal.
- **Errors** are announced as alerts where they appear; the focus stays where it was, so what was typed is kept.

Application shortcuts do not run while a dialog is open. The dialogs are checked with axe in the unit and end-to-end tests, in Chromium and Firefox; this is not a claim of conformance to a WCAG level.

## Changing shortcuts

In **Settings → Shortcuts**, select a command and press the new combination.

![The Shortcuts section of the settings, with a warning that Firefox uses Ctrl+Shift+P for a private window](images/keyboard-shortcuts.png)

The settings refuse combinations that would take keys from terminal programs:

- a combination with a single modifier (`Ctrl+X`, `Alt+X`, `Shift+X`) or with only `Alt+Shift`; use two modifiers, such as `Ctrl+Alt` or `Ctrl+Shift`, a function key, or `Cmd` on macOS;
- `Ctrl+Shift+C` and `Ctrl+Shift+V`.

They accept, with a warning, combinations that the browser usually keeps for itself, such as `Ctrl+Shift+T`, `Ctrl+Shift+N`, `Ctrl+Shift+W`, `Ctrl+Shift+Tab`, `Ctrl+Shift+I`, `Cmd+T`, `Cmd+W`, `Cmd+Q`, `Cmd+Shift+N`, `Cmd+Option+I`, `J`, `C`, `U`, `B` and `L` on macOS, and `Ctrl+Shift+P` in Firefox. (Before v0.4.0 the macOS combinations with `Shift` or `Option` were not recognised, because they were compared in a different modifier order.) Such a shortcut may never reach the page. (Single-modifier combinations the browser keeps, such as `Ctrl+T` or `Ctrl+Tab`, are already refused by the first rule.)

If two commands end up with the same combination, both are marked *Also assigned to …* and the key runs the one listed first until you change one of them. Shortcuts are stored with the other preferences, so they are the same in every window.

## Known limitations

- **Firefox** opens a private window on `Ctrl+Shift+P` before the page sees the key, so the palette's default shortcut does not work there. Use the *Show all commands* button, or assign another combination in the settings.
- Browsers handle a few combinations themselves and never pass them to a page, whatever the settings say. They differ between browsers and systems.
- Shortcuts are not available while a dialog is open, except the palette shortcut, which closes the palette.
