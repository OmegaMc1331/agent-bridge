# Agent Bridge v0.2.1 — Delivery report

Release: **Agent Bridge v0.2.1 — Installation & Distribution**, built on v0.2.0 without changing its daemon, terminal engine or interface.

## Summary

v0.2.1 makes Agent Bridge installable with one command and no build tools:

```powershell
irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 | iex
```

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh
```

The installers pick the archive for the system from the latest stable GitHub release (or a version you name), verify it against that release's `SHA256SUMS`, check its contents and run the new binary before installing it into a user directory, keep the previous binary until the new one has started, and add the directory to `PATH` once. They update by being run again, never downgrade without an explicit request, refuse to touch a running Agent Bridge, and never read or change user data. Two uninstallers remove only what the installers created.

At the tag, the Rust crates are unchanged apart from the version number (a daemon test was fixed on `main` afterwards). The only interface change since v0.2.0 is the workspace save fix made on `main` after that release (see the changelog).

**Result:** v0.2.1 is published at <https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.2.1> and the one-line commands install it. 19 criteria pass and 2 are partial, none of them critical: AC-03 (the macOS Intel archive and Rosetta were only selected, never run) and AC-15 (Ctrl+C cleanup is not tested on Windows). No integrity, binary replacement, data or running-daemon criterion failed. The first tag run stopped before publishing because of a fault in the new release workflow; with the user's approval the unpublished `v0.2.1` tag was moved to the fixed commit (see [Release](#release)).

## Architecture

| Piece | Role |
|---|---|
| `install.sh` | POSIX `sh` installer for Linux and macOS (dash, bash, ksh, BusyBox, zsh in `sh` mode). Needs `curl`, `tar`, `gzip` and `sha256sum` or `shasum`. |
| `install.ps1` | Windows installer for Windows PowerShell 5.1 and PowerShell 7, runnable through `irm \| iex`, as a script block with parameters, or as a file. Uses .NET `HttpClient` with the system proxy, and `System.IO.Compression` for the zip. |
| `uninstall.sh`, `uninstall.ps1` | Remove the binary, leftovers of an interrupted installation and the `PATH` change the installer recorded; keep the data directory. |
| `scripts/package-release.sh` | Builds a release archive (one folder with the binary, `README.md`, `CHANGELOG.md`, `LICENSE`). Used by the release workflow and by CI to package the candidate, so CI tests archives of the published layout. |
| `scripts/fetch-release.sh` | Downloads and verifies a published release archive (CI uses v0.2.0 for the update tests). |
| `tests/installers/` | A local GitHub stand-in (`server.mjs`), archive writers (`archives.mjs`), stub binaries and real-release loading (`fixtures.mjs`), the harness (`harness.mjs`), the 40 tests (`installers.test.mjs`), the multi-shell runner (`run.sh`) and the post-publication checks (`public.sh`, `public.ps1`). |

Installation flow (both installers):

1. Validate every option (SemVer version, absolute directory, flag values) before any network access.
2. Detect the system and processor: `uname`, `sysctl` (Rosetta), `sw_vers`, glibc through `getconf`/`ldd`; on Windows `PROCESSOR_ARCHITEW6432`, the registry, then `PROCESSOR_ARCHITECTURE`. Refuse Windows on ARM64 and 32-bit Windows, musl, glibc older than 2.35, macOS older than 11 and other systems, before downloading anything.
3. Read `releases/latest` (or `releases/tags/<tag>`) from `api.github.com`. Drafts and pre-releases are never chosen as latest. On a rate limit (403 with `x-ratelimit-remaining: 0`, or 429) fall back to the `github.com/.../releases/latest` redirect. The tag is checked against SemVer; the archive name is built from the tag and the target, never taken from the response.
4. Compare with the installed version (`agent-bridge --version`) by SemVer precedence: same version → nothing to do; newer installed → refuse unless `--allow-downgrade` is given or the user answers yes at the prompt (never without a terminal).
5. Refuse while Agent Bridge runs (`agent-bridge status --json` with the user's `AGENT_BRIDGE_HOME`, plus a process check for the installed binary).
6. Take a lock file in the install directory (a stale lock whose process no longer exists is taken over).
7. Download `SHA256SUMS` and the archive from `github.com/OmegaMc1331/agent-bridge/releases/download/<tag>/` over HTTPS (TLS 1.2+, `--proto =https`, no redirect to HTTP) into a private temporary directory.
8. Require exactly one well-formed line for the archive in `SHA256SUMS`, and a matching SHA-256.
9. List the archive; refuse absolute paths, `..`, links, special files, entries outside the expected folder, or a missing binary; extract only the binary.
10. Run the extracted binary's `--version` and require the expected version.
11. Copy it next to the installed binary under a temporary name, move the old binary to a backup, move the new one in place, run `--version` on it; on failure put the backup back. Remove the backup and the lock.
12. Add the directory to `PATH` if needed (Windows: user `PATH` in `HKCU\Environment`, value kind kept, `WM_SETTINGCHANGE` broadcast, entry recorded under `HKCU\Software\AgentBridge\Installer`; Unix: one marked line in the startup file of the user's shell), print how to start, and exit.

## Commands and options

| `install.sh` | `install.ps1` | Environment variable |
|---|---|---|
| `--version <v>` | `-Version <v>` | `AGENT_BRIDGE_INSTALL_VERSION` |
| `--install-dir <dir>` | `-InstallDir <dir>` | `AGENT_BRIDGE_INSTALL_DIR` |
| `--no-modify-path` | `-NoModifyPath` | `AGENT_BRIDGE_INSTALL_NO_MODIFY_PATH=1` |
| `--allow-downgrade` | `-AllowDowngrade` | `AGENT_BRIDGE_INSTALL_ALLOW_DOWNGRADE=1` |
| `--non-interactive` | `-NonInteractive` | `AGENT_BRIDGE_INSTALL_NON_INTERACTIVE=1` |
| `--verbose` | `-Verbose` | `AGENT_BRIDGE_INSTALL_VERBOSE=1` |
| `--help` | `-Help` | |

Exit codes: `0` installed, updated or nothing to do; `1` failure (nothing changed, or the previous binary was put back); `2` invalid option; `130`/`143`/`129` interrupted (`install.sh`). Under `irm | iex`, `install.ps1` sets `$LASTEXITCODE` instead of exiting, so the PowerShell window stays open.

Uninstall:

```powershell
irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/uninstall.ps1 | iex
```

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/uninstall.sh | sh
```

## Directories

| | Windows | Linux | macOS |
|---|---|---|---|
| Binary | `%LOCALAPPDATA%\AgentBridge\bin\agent-bridge.exe` | `~/.local/bin/agent-bridge` | `~/.local/bin/agent-bridge` |
| Data (never touched by the scripts) | `%LOCALAPPDATA%\AgentBridge` | `~/.local/share/agent-bridge` | `~/Library/Application Support/AgentBridge` |
| `PATH` | user `PATH` | `~/.bashrc`, `~/.bash_profile`, `~/.zshrc`, `~/.config/fish/conf.d/agent-bridge.fish` or `~/.profile`, by shell | same |

Temporary files during an installation: a private directory under the system temporary directory (removed on exit, and after Ctrl+C, which is tested on Linux and macOS), and in the install directory `.agent-bridge-install.lock`, the new binary under a temporary name and the backup of the old one (removed at the end).

## Acceptance criteria

The v0.2.1 brief's AC-01 to AC-21 table could not be recovered word for word when this report was written, so the criteria below restate them from the brief's requirements, in the brief's order. "Executed" means a test ran and passed on the named system; "implemented" means the code exists but was not run there.

Criteria about integrity, binary replacement, user data and a running daemon are marked **critical**: a failure there blocks a stable release. Test names refer to `tests/installers/installers.test.mjs`.

| ID | Criterion | Status | Evidence |
|---|---|---|---|
| AC-01 | One command installs Agent Bridge on Windows (Windows PowerShell 5.1 and PowerShell 7) without Rust, Node.js, a clone or administrator rights, and `agent-bridge` works afterwards | PASS | "installs the latest release with a verified checksum", "works through irm \| iex and a script block", "installs the release candidate, which starts and stops" on PS 5.1 and 7 in CI and the release workflow; after publication, `tests/installers/public.ps1` ran `irm \| iex` from the Raw URL against the published release on `windows-latest` under Windows PowerShell 5.1 and PowerShell 7 (installed 0.2.1, `agent-bridge` found in the same session, started, second run reported it installed, uninstaller refused while running, stopped, uninstalled, database kept, user `PATH` restored), and the same commands were run on the development machine with a scratch directory and no `PATH` change |
| AC-02 | One command installs Agent Bridge on Linux and macOS with any POSIX `sh`, and `agent-bridge` works afterwards | PASS | The same tests with dash, bash, ksh, BusyBox and zsh on Linux, and with `sh`, dash, bash, ksh and zsh on macOS; after publication, `tests/installers/public.sh` ran `curl \| sh` from the Raw URL against the published release on Ubuntu 26.04 x64, Ubuntu 24.04 ARM64 and macOS 26 on Apple silicon (installed 0.2.1, found by a new interactive shell, started, second run reported it installed, uninstaller refused while running, stopped, uninstalled, database kept, no startup-file line left) |
| AC-03 | The five release targets are detected, including Rosetta | PARTIAL | "selects the archive for each supported platform" (all five targets and Rosetta, simulated `uname`, `sysctl`, `getconf`, `ldd`, `sw_vers`); installed and run for real on Windows x64, Linux x64, Linux ARM64 (release workflow) and macOS Apple silicon. **macOS Intel and Rosetta: selection only, never run on that hardware.** |
| AC-04 | Unsupported systems are refused with a clear message before anything is downloaded; no Windows ARM64 | PASS | "refuses unsupported systems before downloading anything" (no request reaches the server), "refuses Windows on ARM64 and 32-bit Windows". The glibc and macOS minimums are in docs/installation.md and docs/platform-support.md. |
| AC-05 | The latest stable release is used (no draft or pre-release), or the exact version asked for; archive and `SHA256SUMS` come from that release; no version written into the scripts; no binary from `main` | PASS | "installs a specific version, with or without the v prefix", "skips drafts and pre-releases unless a pre-release is asked for", "reports a release that does not exist", "reads pretty-printed release metadata" (a release body containing decoy `tag_name`, `draft` and asset names is not misread). Download addresses are built from the release tag only. |
| AC-06 | HTTP errors, rate limits and interrupted downloads are reported; TLS is always verified and cannot be turned off | PASS | "reports HTTP errors from the API and the downloads", "falls back to github.com when the API rate limit is reached", "reports an interrupted download". TLS: by construction (`curl --proto =https --proto-redir =https --tlsv1.2`, .NET `HttpClient` with default certificate checks, no option touching either) and the post-publication runs over real HTTPS; no test uses an invalid certificate. The only non-HTTPS address accepted is the test server variable, limited to `127.0.0.1`/`localhost`. |
| AC-07 | SHA-256 verification is mandatory; a missing, ambiguous, malformed or mismatched checksum is refused (**critical**) | PASS | "refuses a checksum that does not match", "refuses a missing, duplicated or malformed checksum"; nothing is installed in each case (`assertNothingInstalled`). There is no option to skip the check. |
| AC-08 | A damaged archive, dangerous paths, links, a missing binary or a binary that does not run are refused (**critical**) | PASS | "refuses a damaged archive even when its checksum matches", "refuses archives with paths outside their folder, links or no binary" (absolute paths, `..`, symbolic and hard links, missing binary), "refuses a binary that does not run on this system". |
| AC-09 | Windows: `%LOCALAPPDATA%\AgentBridge\bin`, user `PATH` only and without duplicates, current session updated, no administrator rights, no execution policy, Defender or SmartScreen change | PASS | "adds the directory to the user PATH once and removes it on uninstall" (CI, PS 5.1 and 7: the directory added once, the value kind `REG_EXPAND_SZ` and unexpanded entries kept, a second installation changes nothing, the uninstaller removes only its own entry and keeps one it did not add); the current session's `PATH` is checked by the post-publication script, which runs `agent-bridge` in the same PowerShell session right after `irm \| iex`; "refuses a directory it cannot write to, without asking for administrator rights". Nothing in the scripts calls `Set-ExecutionPolicy`, `Start-Process -Verb RunAs`, Defender or SmartScreen settings. |
| AC-10 | Linux and macOS: `~/.local/bin` by default, `PATH` set up once per shell (bash, zsh, fish, `sh`) or the exact command printed, honest about the parent shell, no `sudo` | PASS | "adds the directory to PATH once, in the startup file of the user's shell" (a login shell then finds `agent-bridge`), "uses the startup file of zsh, fish or a POSIX shell", "updates a startup file through its symbolic link", "leaves startup files alone when PATH already has the directory or when asked to". A shell script cannot change the shell that runs it, so the installer says so and prints the `export PATH=…` command (`set -gx PATH …` for fish) for the current terminal. No `sudo` in the scripts. |
| AC-11 | Options for version, directory, no `PATH` change, non-interactive, verbose and help; validated; no injection; no arbitrary URL | PASS | "prints help and rejects invalid options" (exit 2, no request made), "installs into a directory named …" (spaces, non-ASCII), "works through irm \| iex and a script block" (environment variables and parameters). No option takes a URL. |
| AC-12 | Updates: same version does nothing, an older one is updated, a newer one is never downgraded implicitly; an explicit downgrade warns and needs authorization; SemVer comparison | PASS | "does not reinstall the version that is already installed" (no archive downloaded), "updates an older installation", "never downgrades without an explicit request and confirmation" (refused without a terminal, accepted with `--allow-downgrade`, warning about the database); SemVer precedence including pre-releases in both scripts. |
| AC-13 | A running Agent Bridge is detected and never stopped, killed or replaced; the exact message is printed (**critical**) | PASS | "never replaces or stops a running Agent Bridge" (the real v0.2.1 binary running: installer and uninstaller refuse with "Agent Bridge is currently running. / Stop your active sessions and run: / agent-bridge stop / Then run the installer again.", the daemon still answers afterwards, the binary unchanged; the stop command is printed as `agent-bridge stop` when the directory is on `PATH`, otherwise with the binary's full path), "finds a running Agent Bridge started with another AGENT_BRIDGE_HOME and port" (found through the process list). |
| AC-14 | Replacement is transactional: backup, atomic swap, check, rollback of the binary only (**critical**) | PASS | "puts the previous binary back when the new one fails after replacing it" (the old binary is back and runs, exit 1), "refuses to overwrite a file that is not Agent Bridge", "installs into a custom directory next to other programs" (other files untouched). |
| AC-15 | Concurrent installations are locked out; an interruption leaves nothing behind | PARTIAL | "refuses a second installation into the same directory at the same time", "takes over a lock left by an installer that no longer runs", "cleans up when the installer is interrupted" (SIGINT to the process group during the download: exit 130, no binary, no lock, no temporary file). **On Windows, cleanup after Ctrl+C relies on `try/finally` and was not tested**; the lock was tested there. |
| AC-16 | User data is kept across an update; the scripts never migrate the database (**critical**) | PASS | "updates the published v0.2.0 and keeps every piece of user data": real v0.2.0 started, a preference changed through its API, update to the v0.2.1 candidate, every data file byte-identical, v0.2.1 starts on it and reads the preference back. Passed on Windows (PS 5.1, PS 7), Linux and macOS. The scripts never open the data directory. |
| AC-17 | The uninstaller removes only what the installer created, keeps data, refuses while Agent Bridge runs, and never deletes a custom directory recursively | PASS | "uninstalls, keeps user data and can install again", "installs into a custom directory next to other programs" (uninstall removes only `agent-bridge`), "refuses to overwrite a file that is not Agent Bridge" (the uninstaller refuses it too), the user `PATH` and startup-file tests (only the marked entries removed), and the two running-daemon tests. |
| AC-18 | No telemetry, no secrets in output, nothing downloaded is evaluated, readable scripts; download-inspect-run and commit pinning documented; no signing claim | PASS | Code review of the four scripts (requests go only to GitHub; no `eval`/`Invoke-Expression`; metadata parsed, never executed); docs/installation.md "Trust model" and docs/security.md "Installers" state that checksums are not signatures and that the binaries are not signed or notarized. |
| AC-19 | Every scenario of the brief is tested, on real Windows PowerShell 5.1 and PowerShell 7 and several POSIX shells; ShellCheck and PSScriptAnalyzer pass without arbitrarily disabled rules; local fixtures kept apart from real downloads | PASS | See [Test results](#test-results). Two analyzer rules are suppressed, each with a justification next to it: `PSAvoidUsingWriteHost` in the installer and uninstaller ("reports its progress to the person running it") and `PSAvoidUsingInvokeExpression` in `tests/installers/public.ps1` ("runs the documented one-line commands exactly as people do"). Fixture releases are produced in memory by `fixtures.mjs` and served on `127.0.0.1`; real archives are read only from `INSTALLER_CANDIDATE_DIR` and `INSTALLER_PREVIOUS_DIR`. |
| AC-20 | CI runs the installer tests and keeps the v0.2.0 suites; the release workflow tests the candidate before publishing and the published release afterwards; no credentials | PASS | CI: `installer-lint` and `installers` jobs next to every v0.2.0 job (run 46627012826). Release: run [46673673094](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46673673094) on the tag: five builds with a start-and-stop check of four of them, installer qualification of the built archives on Windows x64, Ubuntu 22.04 x64, Ubuntu 22.04 ARM64 and macOS 26 before the publish job, then the post-publication installs on Windows (PS 5.1 and 7), Linux x64, Linux ARM64 and macOS on Apple silicon. Tests use no token; the post-publication jobs download anonymously. |
| AC-21 | v0.2.1 is published with its five archives and `SHA256SUMS`; the public commands install v0.2.1; English documentation; commits carry only the user's identity | PASS | Release published by the workflow on 2026-12-01 at 15:22 UTC, not a draft or pre-release, with the five archives and `SHA256SUMS` (all five verified after download, see [Release](#release)). `api.github.com/.../releases/latest` returns `v0.2.1`, and the installers run from the Raw URLs installed 0.2.1 (Windows (PS 5.1 and 7), Linux x64, Linux ARM64 and macOS on Apple silicon in the workflow, Windows 11 locally). Documentation is in English. Every commit since v0.2.0 has the configured identity and no trailer (see [Git audit](#git-audit)). |

## Test results

CI run [46627012826](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46627012826) on `fa43a78`: all 16 jobs passed. The tagged commit `cb79942` differs from `fa43a78` only in the release workflow (see [Release](#release)). Attempt 2 only re-ran `End-to-end (macos-latest)`, which GitHub had cancelled before it started ("The job was not acquired by Runner of type hosted even after multiple attempts"); it passed.

| Suite | Result |
|---|---|
| Rust (`cargo test --workspace --locked`) | Windows 163, Linux 153, macOS 152 passed, 0 failed (platform-specific tests differ) |
| Minimum Rust version | passed |
| Web unit, lint, type check, format, build | 69 passed; all clean |
| Playwright end-to-end, Chromium/Edge and Firefox | 88 passed on Windows, Linux and macOS |
| Terminal fidelity | 9/9 recordings reconstructed faithfully |
| Release binaries | built and checked on Windows, Linux and macOS, then packaged with `scripts/package-release.sh` as release candidates |
| Installer lint | ShellCheck 0.10 (`install.sh`, `uninstall.sh`, test scripts) and PSScriptAnalyzer 1.25.0 (all `.ps1`, every rule, severity Information and above): no findings |
| Installers, Linux x64 (Ubuntu 24.04) | 37 passed, 3 skipped, 0 failed with each of `sh` (dash), bash, ksh, BusyBox `sh` and `zsh --emulate sh` |
| Installers, macOS on Apple silicon (macOS 26) | 37 passed, 3 skipped, 0 failed with each of `sh`, dash, bash, ksh and `zsh --emulate sh` |
| Installers, Windows x64 (Windows Server 2025) | `install.ps1` on Windows PowerShell 5.1: 32 passed, 8 skipped; on PowerShell 7: 32 passed, 8 skipped; `install.sh` under Git for Windows with dash, Linux simulated: 30 passed, 10 skipped |

Skipped tests are those that do not apply: on Linux and macOS the three `install.ps1`-only tests; on Windows with `install.ps1` the eight `install.sh`-only tests (startup files, symbolic links, platform matrix, stale lock, interruption by signal); under Git for Windows also the PowerShell, real-binary and user `PATH` tests, which the PowerShell runs cover. The four real-binary tests (candidate start and stop, update of the published v0.2.0 with data kept, running daemon, daemon with another `AGENT_BRIDGE_HOME` and port) ran on all three systems.

The 40 installer tests (`tests/installers/installers.test.mjs`) cover: latest release with verified checksum; help and invalid options (an unknown option, versions that are not SemVer or carry shell metacharacters, a relative directory, a bad flag value, a non-loopback test-server address), refused before any request; a named version with or without `v`; a missing release; drafts and pre-releases; the same version (no download of the archive); an update; a refused and an explicit downgrade; a wrong, missing, duplicated or malformed checksum; a damaged archive with a matching checksum; archives with absolute paths, `..`, links or no binary; a binary that does not run; HTTP 500 from the API, 502 from an archive and 404 for `SHA256SUMS`; an interrupted download; the rate-limit fallback (403 with no remaining requests); pretty-printed metadata; directories with spaces and with non-ASCII characters; a custom directory shared with other programs (only Agent Bridge's file touched); rollback when the installed binary fails; refusing to overwrite another program; a read-only directory without asking for administrator rights; a concurrent installation; a stale lock; Ctrl+C (SIGINT to the process group) leaving nothing behind; archive selection for the five targets and Rosetta; unsupported systems (Windows ARM64 and x86, Linux riscv64 and armv7l, a 32-bit userland on ARM64, glibc 2.31, musl, macOS 10.15, FreeBSD, and Git Bash pointed to `install.ps1`), all refused before any request; `irm | iex` and script-block use; the user `PATH` on Windows added once, broadcast and removed by the uninstaller; startup files per shell (bash, zsh, fish, `sh`), through a symbolic link, and left alone when not needed or with `--no-modify-path`; uninstall keeping data and reinstalling; and the four real-binary tests above.

Local runs on the development machine (Windows 11 Home build 26200, Intel Core i5-12500H) with the v0.2.1 Windows candidate and the published v0.2.0:

| Suite | Result |
|---|---|
| `install.ps1`, Windows PowerShell 5.1.26100 | 31 passed, 9 skipped (the user `PATH` test is skipped locally so as not to change the machine's `PATH`; it ran in CI) |
| `install.sh` with dash under Git for Windows | 30 passed, 10 skipped |
| PSScriptAnalyzer 1.25.0, ShellCheck 0.10 | no findings |

These local runs were made before the last two test-only commits (`247601f`, `fa43a78`); after them the four real-binary tests were run again locally and passed. PowerShell 7 is not installed on that machine; it was tested in CI only.

## Platform results

| Platform | Archive | Installer tested at run time | How |
|---|---|---|---|
| Windows x64 | `x86_64-pc-windows-msvc.zip` | **Yes** | CI (`windows-latest`, PS 5.1 and 7), the release workflow before publication, the published release with `irm \| iex` after publication, and locally on Windows 11 (PS 5.1) |
| Windows ARM64, 32-bit Windows | none | Refusal tested | simulated processor; refused before any download |
| Linux x64 | `x86_64-unknown-linux-gnu.tar.gz` | **Yes** | CI (Ubuntu 24.04, five shells), the release workflow on Ubuntu 22.04 (glibc 2.35, the documented minimum), the published release with `curl \| sh` after publication |
| Linux ARM64 | `aarch64-unknown-linux-gnu.tar.gz` | **Yes** (release workflow) | the release workflow's installer job on `ubuntu-22.04-arm` and the post-publication job on `ubuntu-24.04-arm`; not in CI on every change |
| macOS Apple silicon | `aarch64-apple-darwin.tar.gz` | **Yes** | CI (macOS 26, five shells), the release workflow before publication, the published release after publication |
| macOS Intel | `x86_64-apple-darwin.tar.gz` | **No** | archive selection only, with a simulated `uname`/`sysctl`; the binary is cross-compiled and was never run on an Intel Mac |
| macOS under Rosetta | `aarch64-apple-darwin.tar.gz` | Selection only | simulated `sysctl.proc_translated=1`; picks the native Apple silicon archive |
| musl, glibc < 2.35, macOS < 11, FreeBSD, other processors | none | Refusal tested | simulated; refused before any download |

## Migration and update

- **From v0.2.0 (manual install) to v0.2.1:** stop Agent Bridge (`agent-bridge stop`) and run the one-line command. A v0.2.0 binary already in the install directory (for example `~/.local/bin/agent-bridge`) is recognised and updated. A manual copy elsewhere is left alone: remove it, or install over it with `--install-dir`. On Windows the installer prints a note when another `agent-bridge` comes first on `PATH`; on Linux and macOS, `command -v agent-bridge` shows which one runs.
- **Database:** v0.2.1 has no new migration; the v0.2.0 database is used as it is. The installers never open, copy or upgrade it. CI installs the published v0.2.0, starts it, changes a preference through its API and stops it, then updates to the candidate: the database and every other data file are byte-identical afterwards (logs and the daemon's runtime files excluded), and v0.2.1 starts on the same data and reads the preference back.
- **From v0.1.0:** run the command; v0.2.1 upgrades the v0.1.0 database itself on first start, after a full backup, as v0.2.0 does ([migration](docs/migration-v0.2.0.md)).
- **Going back:** `--version v0.2.0 --allow-downgrade` reinstalls the v0.2.0 binary. Its database is unchanged between v0.2.0 and v0.2.1, so v0.2.0 opens it. The scripts never restore an older database.

## Security

- Downloads only from `api.github.com` and `github.com` for `OmegaMc1331/agent-bridge`; no option sets a URL or host. TLS 1.2 or newer with certificate checks; HTTPS only, including redirects. No option weakens TLS or skips the checksum.
- The checksum proves integrity against the same release's `SHA256SUMS`, not authenticity: the binaries are not signed or notarized, and the documentation says so.
- Nothing downloaded is evaluated: release metadata is parsed with fixed patterns (`install.sh`) or `ConvertFrom-Json` (`install.ps1`), and only the Agent Bridge binary is run (`--version`, `status --json`).
- No telemetry; the only requests are to GitHub, with the user agent `agent-bridge-installer`. Verbose output shows URLs, HTTP statuses and paths; there are no secrets to show (no token is used or read).
- No administrator rights, `sudo`, system directory, system `PATH`, execution policy, Defender, SmartScreen or Gatekeeper change.
- [docs/security.md](docs/security.md#installers) and [docs/installation.md](docs/installation.md#trust-model) document the trust model, downloading and reading the script before running it, and pinning the script to a commit.

## Rollback

- **During an installation:** if the installed binary does not start after the swap, the backup is moved back and the installer exits with `1` ("did not start; Agent Bridge X was restored"). Tested by installing a release whose binary fails only at its installed path.
- **After a release:** `install.sh --version v0.2.0 --allow-downgrade` / `-Version v0.2.0 -AllowDowngrade`. The release itself can be withdrawn by marking it as a pre-release or deleting it on GitHub; the installers then pick the previous stable release.

## Known limitations

- No Windows on ARM64 build, no 32-bit Windows, no musl (Alpine) build; Linux needs glibc 2.35 or newer.
- macOS on Intel: the archive is built (cross-compiled) and selected by `install.sh`, but no installer or binary test runs on an Intel Mac; GitHub's Intel macOS runners were not used.
- Binaries are not signed or notarized; `SHA256SUMS` comes from the same release as the archives.
- An update requires stopping Agent Bridge and its sessions.
- On Linux and macOS, `PATH` changes apply to new terminals; the installer prints the command for the current one.
- On Linux and macOS, only one install directory is tracked: a second one is uninstalled with `--install-dir`.

## Git audit

Commits between `v0.2.0` (`a5e4d27`) and `v0.2.1` (`cb79942`), all by the repository's configured identity `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>` as author and committer; the identity and the Git configuration were not changed:

| Commit | Change |
|---|---|
| `1f15d25`, `7c2a55a`, `e555b93`, `db4b3d2` | Made on `main` after v0.2.0 and described in its report: a scenario test fix, the v0.2.0 report, the workspace save fix (now in the v0.2.1 changelog) and the report update. |
| `14e1eea` | Add cross-platform installation scripts (`install.sh`, `install.ps1`). |
| `f9cdb0e` | Add uninstall scripts. |
| `9b80b28` | Test installers in CI: the local GitHub stand-in, the 40 tests, the multi-shell runner, the post-publication scripts, the CI and release workflow jobs, `scripts/package-release.sh` and `scripts/fetch-release.sh`. |
| `98f5dbc` | Document quick installation: README, docs/installation.md, platform support, security, testing. |
| `b2a90da` | Prepare v0.2.1 release: version 0.2.1 in Cargo and the web package, changelog. |
| `df1affc` | Fix found by CI: in `install.ps1` the PATH step's local `$state` hid `$State` (PowerShell names ignore case), so adding the directory to the user `PATH` failed after the binary was installed. |
| `7ffc7ef` | Test fixes found by CI: permissions restored before the sandbox is removed, the interruption sent to the process group, sandboxes under their long path (Windows 8.3 names made the rollback test's stub miss its trigger), PowerShell 7 run even when 5.1 fails. |
| `247601f` | Test fix: the stand-in server held a download after 1024 bytes, more than the test archives, so the interruption came too late. |
| `fa43a78` | Test fix: the real-binary tests take a free port from the system instead of a random one. |
| `cb79942` | Release workflow fix: the Windows archive is uploaded by its relative path. |

After the tag, on `main`: `6063f8b` makes a daemon test wait for the event socket's `hello` before creating a session (a race found by CI on `cb79942`, see below), and this report.

- No co-author trailer, "generated by" line or AI attribution in any of these commits, the tag message or the release notes (`git log --format='%(trailers)' v0.2.0..main` is empty). The pre-v0.2.0 history is unchanged, including the v0.1.0 commits with trailers described in the v0.2.0 report.
- No secret, token, personal path or e-mail address added since v0.2.0 (`git diff v0.2.0..main` searched for token formats, key headers and local paths).
- `main` only moved forward; nothing was force-pushed to it. `v0.1.0` and `v0.2.0` are unchanged.
- **The `v0.2.1` tag was moved once.** It was first created on `fa43a78` (tag object `77d5a6f`). Its release run, [46630892309](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46630892309), failed at the upload of the Windows archive, so nothing was published: no release, no assets. Because a tag run uses the workflow file of the tagged commit, a re-run would have failed the same way. The user was asked and chose to move the tag: after a dry run of the fixed workflow on `main` passed ([46631643860](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46631643860): five builds and the installer jobs on all four runners), the remote tag was deleted and recreated, annotated, on `cb79942` (tag object `58baf02`).

CI history during the work (each failure was investigated before anything was changed):

| Run | Commit | Result |
|---|---|---|
| [46619930692](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46619930692) | `b2a90da` | Every v0.2.0 job passed; the installer jobs failed: the `$state` bug (`df1affc`), and the test faults fixed in `7ffc7ef`. |
| [46623927376](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46623927376) | `7ffc7ef` | Windows passed; Linux and macOS failed only the interruption test (`247601f`). |
| [46625901975](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46625901975) | `247601f` | Linux failed one real-binary test on a port already in use (`fa43a78`); the rest was cancelled by the next push. |
| [46627012826](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46627012826) | `fa43a78` | All 16 jobs passed (macOS end-to-end re-run once: no runner was available). |
| [46631637396](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46631637396) | `cb79942` | All passed except `output_missed_by_hidden_views_stays_unread_until_seen` on Linux: the test created a session before the daemon had subscribed the new event socket, so the session's first event could be missed. The daemon subscribes before sending `hello`; the test now waits for it (`6063f8b`, after the tag; the daemon code is unchanged). |
| [46675493426](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46675493426) | `6063f8b` | 15 of 16 jobs passed, including Rust on Linux with the fix; the Linux end-to-end job was re-run once after its Playwright system packages failed to download from the Ubuntu mirror. `Installers (macos-latest)` was not given a runner in three attempts; the installer code is unchanged since `fa43a78`, where that job passed, and the release workflow ran the installers on macOS. |

## Release

- **Release:** [Agent Bridge v0.2.1 — Installation & Distribution](https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.2.1), published by the release workflow on 2026-12-01 at 15:22 UTC; not a draft, not a pre-release. `GET /repos/OmegaMc1331/agent-bridge/releases/latest` returns `v0.2.1`.
- **Tag:** `v0.2.1`, annotated, subject "Agent Bridge v0.2.1 — Installation & Distribution", tagger `OmegaMc1331`, on `cb79942`.
- **Release workflow:** run [46673673094](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46673673094). Attempt 1: web interface, five builds and the Linux and Windows installer jobs passed; the macOS installer job was cancelled by GitHub before it started ("The job was not acquired by Runner of type hosted even after multiple attempts"), so publishing was skipped. Attempt 2 re-ran it: it passed, the release was published, and the post-publication installs passed on Windows, Linux x64 and Linux ARM64; the macOS one was again not given a runner. Attempts 3 and 4 re-ran it and were again not given a runner; attempt 5 ran it and it passed.
- **Release notes:** the workflow's extract of the changelog was replaced with notes that start with the install commands and add upgrade steps and known limitations, with links pinned to the tag; the changelog text and the checksums are unchanged.

| Archive | Bytes | SHA-256 |
|---|---|---|
| `agent-bridge-v0.2.1-aarch64-apple-darwin.tar.gz` | 3,699,881 | `5beaffafe10dd351fe553736bf20b1024fbec41f050339862f8982c3f0720ff3` |
| `agent-bridge-v0.2.1-aarch64-unknown-linux-gnu.tar.gz` | 3,873,021 | `c67da9bab93047f267d8551632a550d00d36506d6fb50015a511bd44f1bd0a8a` |
| `agent-bridge-v0.2.1-x86_64-apple-darwin.tar.gz` | 3,914,910 | `a1ef51d376d4682bdb28747a4f22c582e8dddc00c08f47fd8237dbce84bc2882` |
| `agent-bridge-v0.2.1-x86_64-pc-windows-msvc.zip` | 3,986,180 | `3f0de148c5285b845fbf77cd505c16e04b3ae75ae702cf651e5a5a0d4ff8269a` |
| `agent-bridge-v0.2.1-x86_64-unknown-linux-gnu.tar.gz` | 4,055,874 | `ff1f7e8d6ce31bef8d8428d2e4bc4a2826c3bd90fec519e05bb53fc6898a25a4` |

Checks made after publication on the development machine:

1. All six assets downloaded with `gh release download v0.2.1` into a new, empty folder; `sha256sum -c SHA256SUMS`: OK for all five archives.
2. Contents listed: each archive holds one folder with the binary (`agent-bridge`, or `agent-bridge.exe` in the zip), `README.md`, `CHANGELOG.md` and `LICENSE`; the Unix binaries are executable.
3. The four scripts at `https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/` answer 200 and are byte-identical to the tagged files.
4. `irm .../install.ps1 | iex` in a new Windows PowerShell 5.1 process, with `AGENT_BRIDGE_INSTALL_DIR` and `AGENT_BRIDGE_HOME` in a scratch folder and `AGENT_BRIDGE_INSTALL_NO_MODIFY_PATH=1`: installed 0.2.1 (exit 0, archive verified), `--version` printed `agent-bridge 0.2.1`, `start` and `status --json` worked, a second run printed "Agent Bridge 0.2.1 is already installed", `uninstall.ps1` refused while it ran (exit 1, still running afterwards), `stop`, then `uninstall.ps1` removed the binary and kept the database (exit 0). The user `PATH` and the installer's registry key were unchanged; no process was left.
5. `curl .../install.sh | sh` under Git Bash on the same machine refused with "Agent Bridge has no release for MINGW64_NT-10.0-26200 x86_64" and printed the PowerShell command, before any download.

```
5beaffafe10dd351fe553736bf20b1024fbec41f050339862f8982c3f0720ff3  agent-bridge-v0.2.1-aarch64-apple-darwin.tar.gz
c67da9bab93047f267d8551632a550d00d36506d6fb50015a511bd44f1bd0a8a  agent-bridge-v0.2.1-aarch64-unknown-linux-gnu.tar.gz
a1ef51d376d4682bdb28747a4f22c582e8dddc00c08f47fd8237dbce84bc2882  agent-bridge-v0.2.1-x86_64-apple-darwin.tar.gz
3f0de148c5285b845fbf77cd505c16e04b3ae75ae702cf651e5a5a0d4ff8269a  agent-bridge-v0.2.1-x86_64-pc-windows-msvc.zip
ff1f7e8d6ce31bef8d8428d2e4bc4a2826c3bd90fec519e05bb53fc6898a25a4  agent-bridge-v0.2.1-x86_64-unknown-linux-gnu.tar.gz
```

## Next version

- **Run the installers on an Intel Mac** (a `macos-15-intel` runner in the release workflow) and add Windows on ARM64 and musl builds.
- **Sign the Windows binaries and notarize the macOS ones**, and publish a signature for `SHA256SUMS` independent of the release.
- **Test Ctrl+C during a Windows installation.**
- **Run the Linux ARM64 installer job on every change**, not only at release time.
- **Keep daemon logs as CI artifacts**, to diagnose intermittent failures such as the event race fixed after the tag and the new-output flag seen once in v0.2.0's scenario.
