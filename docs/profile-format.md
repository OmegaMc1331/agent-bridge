# Portable agent profiles

An [agent profile](agent-profiles.md) can be written to a file and imported on another computer, or by someone else. The file says what to run, with which arguments and variables, and which adapter observes it. It is never a script: importing it runs nothing, and an imported profile cannot start a session until you have reviewed it.

## Format, version 1

```json
{
  "format_version": 1,
  "name": "Claude Code (reviewer)",
  "program": "claude",
  "args": ["--model", "opus"],
  "environment": {
    "CLAUDE_CODE_MAX_OUTPUT_TOKENS": "16000",
    "ANTHROPIC_API_KEY": null
  },
  "adapter": "claude-code"
}
```

| Field | Meaning |
|---|---|
| `format_version` | `1`. Another version is refused with `unsupported_profile_format`. |
| `name` | The profile's name, 1 to 80 characters. |
| `program` | The program to run: a name found through `PATH` (`claude`) or a path. |
| `args` | Its arguments, at most 64 of at most 4,096 characters each. |
| `environment` | Variables set for the agent. `null` means the value was left out on export and must be set by whoever imports the file. |
| `adapter` | The [adapter](agent-integrations.md) that observes the profile's sessions, or `null`. |

Any other field is refused. The file is UTF-8 JSON, at most 1 MiB. Its usual name is `<profile>.agent-profile.json`. The same file works on Windows, Linux and macOS as long as the program exists there.

## What export leaves out

Export is made to share: by default it leaves out what is usually secret or personal, and says what it left out (EXT-30).

- **Variables** whose name contains `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `CREDENTIAL`, `AUTH`, `COOKIE`, `SESSION`, `PRIVATE` or `CERT` keep their name with a `null` value; the check errs on the side of leaving out, so `MAX_THINKING_TOKENS` is left out too. So do variables whose value looks like a key (24 or more letters and digits with no other structure) or holds a path in your user folder.
- **Arguments** that look like a secret option (`--api-key=…`, or `--token` followed by its value), that look like a key, or that hold a path in your user folder are removed, with a warning saying which.
- **The program**, if its path is in your user folder, is replaced by its file name, to be found through `PATH` on import.

![Exporting a profile: the file's contents, with ANTHROPIC_API_KEY and MAX_THINKING_TOKENS set to null and a warning for each](images/profile-export.png)

The warnings are shown before you save the file (Settings → Agents → Export, or on standard error by `agent-bridge profiles export`). The checks are a safety net, not a guarantee: a secret in an argument with no recognisable form is not detected. Read the file before you share it.

## What import does

Settings → Agents → **Import**, or `agent-bridge profiles import <file>`:

1. The file is checked: format, names, lengths, characters, the adapter. Nothing is run, resolved through a shell or downloaded.
2. A preview shows the name, the program and where it was found on this computer (or that it was not), the arguments, the variable names (never their values), the values you must set yourself, the adapter, and warnings. An unknown adapter is dropped, with a warning.
3. You confirm. The profile is created **not reviewed**.

![Importing a profile: the name, the program and that it was not found on this computer, its arguments, the variable names, the value to fill in, no adapter, and the warnings, before anything is created](images/profile-import.png)

A profile that is not reviewed is marked in Settings → Agents and cannot start a session: the new-session dialog offers to review it, and the API answers `409 profile_not_verified`. **Review** shows exactly what the profile runs (the resolved program, arguments, variable names and adapter); **Allow this profile** marks it reviewed. Editing a reviewed profile keeps it reviewed: you made the change yourself (EXT-31).

There are no import scripts, post-import steps or launch on import. Profiles you create in Agent Bridge, and every profile that existed before v0.5.0, are reviewed.

## API

| Request | Answer |
|---|---|
| `GET /api/v1/agents/{id}/export` | `{ "profile": PortableProfile, "warnings": [...] }` |
| `POST /api/v1/agents/import/preview` with the file's JSON | The preview, without creating anything |
| `POST /api/v1/agents/import` with the file's JSON | The new profile, `verified: false` |
| `POST /api/v1/agents/{id}/verify` | The profile, `verified: true` |

These are routes of the internal API used by the interface and the command line; integration tokens cannot use them.
