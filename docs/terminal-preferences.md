# Terminal settings

**Settings → Terminal** changes how every terminal looks and how much history is kept. A change applies at once, in every window, and never restarts a session.

![The Terminal section of the settings: theme, font family, font size, line height, letter spacing, cursor, scrollback, Ctrl+V behavior and stop confirmation](images/terminal-preferences.png)

| Setting | Values | Default |
|---|---|---|
| Theme | Agent Bridge Dark, Agent Bridge Light, One Dark, Nord, Tokyo Night, Monochrome | Agent Bridge Dark |
| Font family | A font installed on this computer; empty for the default monospace font | empty |
| Font size | 9 to 32 px | 13 |
| Line height | 1.0 to 2.0 | 1.2 |
| Letter spacing | −2 to 8 px | 0 |
| Cursor | Block, bar or underline; blinking or steady | Blinking block |
| Scrollback | 2,000, 5,000, 10,000 or 25,000 lines | 5,000 |
| Ctrl+V behavior (Windows and Linux) | *Paste text*, or *Send to terminal* ([copy and paste](keyboard-shortcuts.md#copy-and-paste)) | Paste text |
| Confirm before stopping | Ask before stopping or restarting a running session | On |

**Reset terminal settings** restores these defaults. It does not touch your shortcuts.

<a id="programs-that-draw-their-own-screen"></a>
## Scrollback

The scrollback is the number of lines of history kept for each session. Search and export see exactly what is kept.

- When the limit is reached, the oldest lines are dropped. **The scrollback is not a complete record of a session.** For a full log, have the agent or the shell write one.
- The history of one session is also limited to about 8 MiB, so very long lines reduce the number of lines kept.
- Lowering the setting drops the extra lines at once. Raising it does not bring back lines already dropped.
- A longer scrollback uses more memory and takes longer to restore.

Full-screen programs such as Vim, less, tmux and the agents' own interfaces keep their own history. This setting does not apply to them.

## Where preferences are stored

Preferences are stored in the database ([REST API](terminal-protocol.md#rest-api)). Before going back to a version older than v1.0.1, choose *Paste text* again for **Ctrl+V behavior**: those versions do not know the setting and would start with default preferences.
