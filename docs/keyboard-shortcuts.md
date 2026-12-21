# Keyboard shortcuts

Shortcuts are written for Windows and Linux. On macOS, read `Cmd` for `Ctrl` and `Option` for `Alt`, except in [copy and paste](#copy-and-paste).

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
| `Ctrl+Alt+O` | Show supervision, or go back to the terminals |
| `Ctrl+Alt+Y` | Show activity |

Every command is also in the command palette. In the find bar, `Enter` and `Shift+Enter` go to the next and previous match, `Alt+C`, `Alt+W` and `Alt+R` toggle case, whole words and regular expressions, and `Escape` closes it.

## Copy and paste

| System | Paste | Copy the selection |
|---|---|---|
| Windows, Linux | `Ctrl+V` or `Ctrl+Shift+V` | `Ctrl+Shift+C` |
| macOS | `Cmd+V` | `Cmd+C` |

- The text goes once to the terminal that has the focus. Agent Bridge never presses Enter for you. Agents receive several lines as one paste; a plain shell receives the line breaks of the text itself, as in any terminal.
- Nothing is pasted in a view-only terminal, or in one that is reconnecting or has ended. The page says so, as it does when the clipboard has no text.
- Without a selection, `Ctrl+Shift+C` goes to the program.
- WebKit browsers on Windows and Linux do not always paste on `Ctrl+Shift+V`. Use `Ctrl+V` there.

**To send `Ctrl+V` to the program**, for example to give an agent an image or to use it in Vim, choose **Settings → Terminal → Ctrl+V behavior → Send to terminal**. The program then receives the control character `^V` (0x16), as it did until v1.0.0, and `Ctrl+Shift+V` still pastes text. *Paste text* never pastes an image. On macOS, `Ctrl+V` always goes to the program, and the setting is not shown.

## Keys that stay with the terminal

When a terminal has the focus, every key that is not listed above goes to the program:

- `Ctrl+C`, `Ctrl+D`, `Ctrl+Z`, `Ctrl+R` and every other `Ctrl+letter`, except `Ctrl+V` as described above;
- `Alt+letter`, `Escape`, `Tab`, the arrows, `Home`, `End`, `Page Up`, `Page Down` and the function keys;
- text typed with `AltGr`, such as `@` or `{`, which is never taken for a `Ctrl+Alt` shortcut.

## Changing shortcuts

In **Settings → Shortcuts**, select a command and press the new combination. You can also remove a shortcut, or give one to a command that has none.

![The Shortcuts section of the settings, with a warning that Firefox uses Ctrl+Shift+P for a private window](images/keyboard-shortcuts.png)

- Combinations that terminal programs need are refused: use two modifiers such as `Ctrl+Alt` or `Ctrl+Shift`, a function key, or `Cmd` on macOS. The copy and paste keys cannot be assigned.
- Combinations that the browser usually keeps, such as `Ctrl+Shift+T`, are accepted with a warning. They may never reach the page.
- If two commands share a combination, both are marked, and the key runs the one listed first.

Shortcuts are the same in every window.

## Dialogs

A form opens on its first field. A confirmation that cannot be undone opens on **Cancel**. `Tab` stays inside the dialog, and `Escape` closes it, except while it is saving. The focus then returns to the control that opened it. Shortcuts do not run while a dialog is open.

## Known limitations

- **Firefox** opens a private window on `Ctrl+Shift+P`. Use the **Show all commands** button in the toolbar, or assign another shortcut.
- Some combinations never reach a page. They differ between browsers and systems.
