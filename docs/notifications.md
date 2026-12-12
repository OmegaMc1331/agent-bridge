# Notifications

Notifications tell you about [supervision events](supervision-events.md) you may want to act on: an agent that exited with an error, output in a session nobody is looking at, a working tree that disappeared. They are created by the daemon from **rules**, kept in the database, and shown in three places:

- the **notification center**, opened with the bell in the toolbar (or **Show notifications** in the command palette), which lists them newest first with their unread state;
- a **toast** at the bottom of a window that is in view when a notification arrives;
- a **desktop notification** from the browser, if you turned them on and no Agent Bridge window is in view.

![The notification center open over the Activity view: seven unread notifications, an exit with code 3 marked as a warning and new output in six sessions, with desktop notifications off and a Turn on button](images/notifications.png)

A notification has a title (the session or working tree name), a sentence (the event's summary), a severity, the ids of what it is about, and its read state. Selecting it in the center, in a toast's window or on the desktop opens the session's existing terminal (never a new session) and marks it read. A notification about something that no longer exists opens the Activity view instead.

Rules **only create notifications**. They never stop, restart, answer or type into a session, and never run anything.

## Rules

**Settings → Supervision → Notification rules** lists the rules. Each rule has:

![The notification rules in the Supervision settings: ten of the eleven built-in rules, four of them on with desktop notifications, and the CPU and memory thresholds with their values](images/notification-rules.png)

| Field | Meaning |
|---|---|
| Trigger | What event it reacts to (below). |
| Scope | Everywhere, one project, one working tree, one agent profile, or one session. |
| Center | Whether it adds to the notification center. |
| Desktop | Whether it also asks for a desktop notification. |
| Enabled | Rules can be turned off without being deleted. |
| Cooldown | At most one notification per rule and per session (or working tree) during this time, 0 to 24 hours. |

| Trigger | Reacts to |
|---|---|
| Unexpected exit or failed start | `session_failed`, and `session_exited` when the user did not ask for the stop and the process ended with a signal or a code other than 0. |
| Any end of a run | Every `session_exited`. |
| New output nobody is viewing | `terminal_unread`. |
| No output for the silence threshold | `terminal_idle`. |
| Output resumes after a silence | `terminal_resumed`. |
| CPU above a threshold | The rule's own `cpu_threshold_exceeded`: a percentage of one processor (1 to 6,400) held for 2 seconds to 1 hour. |
| Memory above a threshold | The rule's own `memory_threshold_exceeded`: MiB (1 to 1,048,576) held for 2 seconds to 1 hour. |
| Git changes in a working tree | `git_status_changed`, `git_head_changed`, `git_branch_changed`. |
| A Git operation failed | `git_operation_failed`. |
| A working tree in use is missing | `worktree_missing`. |

The defaults, created once in a new or upgraded database:

| Rule | On | Desktop | Cooldown |
|---|---|---|---|
| Unexpected exit or failed start | yes | yes | none |
| New output in a session nobody is viewing | yes | yes | 60 seconds |
| A working tree in use is missing | yes | yes | none |
| A Git operation failed | yes | yes | none |
| No output for the silence threshold | no | no | none |
| CPU above 200% for 30 seconds | no | no | 5 minutes |
| Memory above 2048 MiB for 30 seconds | no | no | 5 minutes |

Built-in rules can be edited and turned off but not deleted, and keep their trigger type; **Restore defaults** puts them back as they were and keeps the rules you added. At most 64 rules exist.

## One notification per event

Only the daemon creates notifications, after the event is written, so the number of open windows or tabs changes nothing. When several rules match one event, one notification is created, from the first matching rule; it asks for a desktop notification if any matching rule does. The notification's key is its event, and the database refuses a second notification with the same key, so an event replayed after a reconnection or a restart never notifies twice.

The center shows the unread count on the bell. Marking read, unread, all read, or deleting is saved in the daemon and announced to every window (`notifications_changed`). Viewing a session's terminal marks its unread-output notifications read.

## Desktop notifications

Desktop notifications use the browser's Notification API, on the page's own origin (`http://localhost:<port>` counts as a secure context). Nothing goes through a remote service.

- They are off by default. Turning them on in the settings, or with **Turn on** in the notification center, asks the browser for permission.
- The center says which state applies: the browser cannot show them here (`unsupported`), it was not asked yet, it refused (allow them again in the site settings), or they are on. In every state the notification center keeps working.
- A desktop notification is shown only when the notification asks for one, desktop notifications are on, the browser allows them, and the page is hidden or not focused. A window in view shows a toast instead.
- With several tabs open, one tab shows them: the tab holding a Web Lock named `agent-bridge-desktop-notifications`. When it closes, another takes the lock. A browser without Web Locks may show one per tab; each carries the notification's id as its tag, so the system replaces a repeat instead of stacking it.
- They carry the title and the summary only, which is what a lock screen may show. Neither holds terminal content.

## API

| Method and path | Purpose |
|---|---|
| `GET /api/v1/notifications?before=&limit=` | A page, newest first, with `unread` and `more`. `limit` up to 200. |
| `POST /api/v1/notifications/{id}/read?read=true\|false` | Mark one read or unread. |
| `POST /api/v1/notifications/read` | Mark all read. |
| `DELETE /api/v1/notifications/{id}` | Delete one. |
| `GET /api/v1/notification-rules` | The rules. |
| `POST /api/v1/notification-rules` | Add a rule (validated as above). |
| `PUT /api/v1/notification-rules/{id}` | Change a rule. |
| `DELETE /api/v1/notification-rules/{id}` | Delete a rule you added; built-in rules answer `409`. |
| `POST /api/v1/notification-rules/reset` | Restore the defaults. |

The event stream announces `notification_created`, `notifications_changed` (with the unread count) and `notification_rules_changed`.

## Retention

Notifications follow the retention setting of events (30 days by default) and at most 5,000 are kept; the oldest go first. Deleting a notification does not delete its event.
