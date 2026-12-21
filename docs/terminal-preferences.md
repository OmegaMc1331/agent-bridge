# Terminal preferences

**Settings → Terminal** changes how every terminal looks and how much history Agent Bridge keeps. The preferences are stored by the daemon, so they are the same in every window and after a reload, and a change made in one window appears in the others at once. Two windows that change different settings at the same time do not overwrite each other: each change is sent as a patch of the fields it touches.

Changes apply to open terminals immediately. A change that alters the size of a character (font, font size, line height, letter spacing) resizes each visible terminal once, which the program in it sees as an ordinary window resize. No setting restarts a session.

![The Terminal section of the settings: theme, font family, font size, line height, letter spacing, cursor, scrollback, Ctrl+V behavior and stop confirmation](images/terminal-preferences.png)

| Setting | Values | Default |
|---|---|---|
| Theme | Agent Bridge Dark, Agent Bridge Light, One Dark, Nord, Tokyo Night, Monochrome | Agent Bridge Dark |
| Font family | A font installed on this computer; empty for the default monospace font | empty |
| Font size | 9–32 px in the menu (8–32 accepted by the API) | 13 |
| Line height | 1.0–2.0 | 1.2 |
| Letter spacing | −2 to 8 px | 0 |
| Cursor | Block, bar or underline; blinking or steady | Blinking block |
| Scrollback | 2,000, 5,000, 10,000 or 25,000 lines | 5,000 |
| Ctrl+V behavior (Windows and Linux) | Paste text, or Send to terminal: the program receives the key itself, as before v1.0.1 ([copy and paste](keyboard-shortcuts.md#copy-and-paste)) | Paste text |
| Confirm before stopping | Ask before stopping or restarting a running session | On |

*Reset terminal settings* restores the defaults for every setting in the table; it does not touch shortcuts.

The font family is a CSS font name and may contain only letters, digits, spaces and `, - _ . ' "`. If the font is not installed, the default font is used.

## Scrollback

The scrollback setting is the number of lines of history Agent Bridge keeps for each session. It is enforced by the daemon, and the browser uses the same number, so the history you scroll through while watching a session is the history you get back after switching tabs, reloading or opening the session in another window.

- The most recent 1,000 lines are kept with their colours and attributes in the daemon's terminal emulator. Older lines, up to the chosen number, are kept as compact encoded text that still carries colours and attributes.
- Independently of the line count, the encoded history of one session is limited to about 8 MiB. Very long lines therefore lower the number of lines actually kept.
- When the limit is reached, the oldest lines are dropped. **The scrollback is not a complete record of a session.** For a complete log, have the agent or the shell write one.
- Lowering the setting drops the lines beyond the new limit at once. Raising it lets history grow to the new limit from then on; lines dropped before cannot come back.
- More scrollback costs memory in the daemon (measured in [testing.md](testing.md#performance)) and makes restoring a terminal take longer, because the whole scrollback is sent to the browser when a terminal is shown for the first time or rebuilt.

Find in terminal and *Export output…* see exactly what is kept: a line that has left the scrollback cannot be found or exported.

## Programs that draw their own screen

Full-screen programs (Vim, less, htop, tmux, and the agents' own interfaces) draw on the alternate screen and keep their own history. The scrollback setting does not apply to them, and their screen is restored as they last drew it.

## Where preferences are stored

In the `preferences` table of the database (`GET` and `PATCH /api/v1/preferences`, see [terminal-protocol.md](terminal-protocol.md#rest-api)). The Ctrl+V setting is `terminal.ctrl_v` (`paste` or `send`), new in v1.0.1. v1.0.0 and earlier versions ignore stored preferences that hold a setting they do not know, so it is stored only when it is not the default: before going back to one of them, choose *Paste text* again, or that version starts with default preferences. v0.1.0 kept them inside the workspace document; the upgrade to v0.2.0 moves them, see [migration-v0.2.0.md](migration-v0.2.0.md).
