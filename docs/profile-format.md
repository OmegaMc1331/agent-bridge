# Portable profiles

An [agent profile](agent-profiles.md) can be written to a file and imported on another computer. This page describes the file and its API. How to export, import and review a profile is in [sharing profiles](agent-profiles.md#sharing-profiles).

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
| `program` | A program name found through `PATH`, or a path. |
| `args` | At most 64 arguments of at most 4,096 characters each. |
| `environment` | Variables set for the agent. `null` means that whoever imports the file must set the value. |
| `adapter` | The [adapter](agent-integrations.md) that observes the profile's sessions, or `null`. |

Any other field is refused. The file is UTF-8 JSON, at most 1 MiB, and works on every system where the program exists.

## What export shares

Export never guesses what is secret: any value someone typed can be one.

- **Portable** writes the name, the program without its folder, the variable names with `null` values, and the adapter.
- **Custom** adds only the arguments, values and program folder that you name, and can leave a variable or the adapter out.

```sh
agent-bridge profiles export reviewer --custom --arg 1 --arg 2 --value EDITOR -o reviewer.agent-profile.json
```

`--arg` counts from 1. `--omit NAME` leaves a variable out, `--program-path` keeps the program's folder, and `--without-adapter` leaves the adapter out. These options need `--custom`, which prints the file on standard error and asks before writing it, unless you add `--yes`. The interface saves, and the command line writes, exactly the `text` the daemon returns.

## What import does

1. The file is checked: format, names, lengths, characters and adapter. Nothing is run or downloaded. An unknown adapter is dropped, with a warning.
2. The preview shows what the profile would run, and warns when it sets `PATH` or runs a program from inside the project folder.
3. Once confirmed, the profile is created **not reviewed**. It cannot start a session: the API answers `409 profile_not_verified`.

A review covers the profile as it was shown. If the profile changed since, the review is refused with `409 profile_changed`. Changing the program, arguments, variables or adapter of an imported profile makes it unreviewed again; renaming it does not. Profiles created in Agent Bridge are reviewed.

## API

| Request | Answer |
|---|---|
| `GET /api/v1/agents/{id}/export` | The portable export: `{ "mode": "portable", "profile": PortableProfile, "text": "…", "warnings": [...] }` |
| `POST /api/v1/agents/{id}/export` with `{ "mode": "custom", "selection": { "args": [0], "values": ["EDITOR"], "omit": [], "program_path": false, "without_adapter": false } }` | The custom export, same shape. `args` are positions from 0. Errors: `selection_needs_custom`, `unknown_argument`, `unknown_variable`, `conflicting_selection`. |
| `POST /api/v1/agents/import/preview` with the file's JSON | The preview, without creating anything |
| `POST /api/v1/agents/import` with the file's JSON | The new profile, `verified: false` |
| `POST /api/v1/agents/{id}/verify` with `{ "updated_at": n }`, the profile's `updated_at` when it was reviewed | The profile, `verified: true`, or `409 profile_changed` |

Integration tokens cannot use these routes.
