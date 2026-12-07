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

## What export shares

Nothing in a profile is shared because it looks harmless: a value someone typed can be a secret in any form, short, without digits, with spaces, inside a URL or a sentence. So export never guesses what is secret (HARD-16).

- **Portable**, the default, writes the profile's name, the program's file name, the variable names with `null` values, and the adapter. No argument and no value leave the computer.
- **Custom** starts from the same file and adds only what you pick, field by field: each argument, each variable's value (or leave the variable out, name included), the program's folder, or leave the adapter out. Nothing is picked for you. The file is shown as it will be saved, and you confirm that you checked it before it is written (HARD-17).

There is no export of everything at once.

The program is written without its folder unless you pick it: on the other computer it is looked up through `PATH`, and the export says so, so you check which program it finds after importing.

What you see before saving is the file, byte for byte: the interface saves, and the command line writes, the `text` the daemon returns, the same for both modes (HARD-18).

![Exporting a profile: the portable file, with every value set to null and no argument, and a note for what was left out](images/profile-export.png)

From the command line:

```sh
agent-bridge profiles export reviewer -o reviewer.agent-profile.json
agent-bridge profiles export reviewer --custom --arg 1 --arg 2 --value EDITOR -o reviewer.agent-profile.json
```

`--arg` counts arguments from 1, `--value NAME` shares a value, `--omit NAME` leaves a variable out, `--program-path` keeps the program's folder and `--without-adapter` leaves the adapter out; they need `--custom`. A custom export prints the file on standard error and asks before writing it, unless `--yes` is given. Notes go to standard error.

## What import does

Settings → Agents → **Import**, or `agent-bridge profiles import <file>`:

1. The file is checked: format, names, lengths, characters, the adapter. Nothing is run, resolved through a shell or downloaded.
2. A preview shows the name, the program and where it was found on this computer (or that it was not), the arguments, the variable names (never their values), the values you must set yourself, the adapter, and warnings. An unknown adapter is dropped, with a warning.
3. You confirm. The profile is created **not reviewed**.

![Importing a profile: the name, the program and that it was not found on this computer, its arguments, the variable names, the value to fill in, no adapter, and the warnings, before anything is created](images/profile-import.png)

A profile that is not reviewed is marked in Settings → Agents and cannot start a session: the new-session dialog offers to review it, and the API answers `409 profile_not_verified`. **Review** shows exactly what the profile runs (the resolved program, arguments, variable names and adapter); **Allow this profile** marks it reviewed (EXT-31, HARD-19).

A review covers the profile as it was shown:

- The review sends the version of the profile it showed. If the profile changed in the meantime, in another window or from the command line, the review is refused with `409 profile_changed` and must be made again.
- Changing what an imported profile runs (its program, arguments, variables or adapter) after its review makes it unreviewed again. Renaming it does not.
- The preview says when the profile sets `PATH`, which decides which program runs, and when the program is a path inside the project folder (`tools/agent`): each session then runs the file found in its own project, which the project's content decides, so no single resolved program can be shown.

Agent Bridge does not sandbox the program a profile runs: the review is where you decide whether you trust it.

There are no import scripts, post-import steps or launch on import. Profiles you create in Agent Bridge, and every profile that existed before v0.5.0, are reviewed.

## API

| Request | Answer |
|---|---|
| `GET /api/v1/agents/{id}/export` | The portable export: `{ "mode": "portable", "profile": PortableProfile, "text": "…", "warnings": [...] }` |
| `POST /api/v1/agents/{id}/export` with `{ "mode": "custom", "selection": { "args": [0], "values": ["EDITOR"], "omit": [], "program_path": false, "without_adapter": false } }` | The custom export, same shape. `args` are positions from 0. A selection with `"mode": "portable"` is refused with `selection_needs_custom`; an argument, variable or choice the profile does not have with `unknown_argument`, `unknown_variable` or `conflicting_selection` |
| `POST /api/v1/agents/import/preview` with the file's JSON | The preview, without creating anything |
| `POST /api/v1/agents/import` with the file's JSON | The new profile, `verified: false` |
| `POST /api/v1/agents/{id}/verify` with `{ "updated_at": n }`, the profile's `updated_at` when it was reviewed | The profile, `verified: true`; `409 profile_changed` if it changed since |

`text` is the file exactly as it is saved. Before v0.5.1, export left out what looked secret and kept the rest; files written by v0.5.0 are still format 1 and import unchanged.

These are routes of the internal API used by the interface and the command line; integration tokens cannot use them.
