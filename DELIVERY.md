# Agent Bridge v0.2.2 — Delivery report

Release: **Agent Bridge v0.2.2 — Installer Hardening**, built on v0.2.1 without changing the daemon, the terminal engine, the API or the interface. Only the four installer scripts, their tests, the workflows and the documentation changed; the Rust crates and the web package changed only their version number. After publication, one function of the daemon was fixed on `main` (`4ae95f5`) for a race that a daemon test exposed intermittently; it is not in the v0.2.2 binaries.

## Executive summary

v0.2.1 installed and updated Agent Bridge with one command, but its installers and uninstallers did not coordinate: an uninstaller could remove the binary and its backup during an update, `install.sh` decided before taking its lock, leftovers were deleted by name, and a binary that printed its version but failed was accepted. v0.2.2 makes every installer and uninstaller operation on a directory one journaled transaction under one lock:

- **One lock per install directory**, taken before anything is read, by the installers and the uninstallers alike, so different spellings of the directory meet at the same lock. On Linux and macOS it is held by whoever creates its owner file, an exclusive creation made by the shell: qualification showed that `mkdir`, the usual shell lock, is not exclusive on Ubuntu 25.10 and later (F-13). A lock is taken over only when its owner provably ended (process start time, machine, PID namespace, boot); otherwise it is reported and kept.
- **A journal** records each binary replacement (files, SHA-256 of the previous and new binaries, phase). Any interrupted installation, update or rollback is finished or undone by the next installer or uninstaller, under the lock. A file is removed only when the journal names it and its contents match.
- **Decisions are made under the lock**: the installed version, the version comparison and the running check are read after it is taken.
- **The binary is checked by exit code and output**, before, after staging and after the replacement.
- **`PATH` changes take turns** through a per-user lock (startup files) or a named mutex (the Windows user `PATH`).
- **Interruptions are tested for real**: `Ctrl+C` on Windows PowerShell 5.1 and PowerShell 7, `SIGINT`, `SIGTERM`, `SIGHUP` and `SIGKILL` on Linux and macOS, at every step.
- **Release provenance**: each archive and `SHA256SUMS` carries a GitHub build provenance attestation, verified after publication by the release workflow; the installers still require the SHA-256 check and need no GitHub CLI.
- **Native macOS Intel qualification**: the macOS Intel build runs on an Intel Mac runner before publication, and the installer suites run there.

**Result.** v0.2.2 was qualified on `b9a4513` (CI run [47450560851](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47450560851) and the qualification jobs of release run [47453659885](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47453659885), all green), tagged, and published on 2026-12-05 with five archives, `SHA256SUMS` and their attestations. One check after publication failed: on `macos-15-intel` the published uninstaller left a `PATH` line, because the installer, run a second time with its output piped into `grep -q`, had left its startup-file lock behind (F-15, caused by how bash 3.2 handles a failed write). The archives are not affected. The scripts that the one-line commands download from `main` were fixed in `949c585`; the failed check, run again against them, passed, and the published check, now run with `~/.local/bin` removed from `PATH` on every runner, passed on all five (run [47458759863](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47458759863)). Every critical criterion is PASS; the decision is in [GO/NO-GO](#gono-go).

## Baseline

| Item | Value |
|---|---|
| v0.2.0 | `a5e4d27` |
| v0.2.1 | `cb79942` (release run [46673673094](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46673673094)) |
| `main` at the start | `c78179f` (CI run [46691231072](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46691231072), green) |
| Scripts audited | `install.sh`, `uninstall.sh`, `install.ps1`, `uninstall.ps1` at `c78179f` |
| Work branch | `v0.2.2`, from `c78179f`; `6063f8b` (the daemon test fix made after v0.2.1) is part of its history |

The v0.2.2 test suites were also run against the `c78179f` scripts (`INSTALLER_SCRIPT_DIR`) to tell real faults from test mistakes; see [docs/v0.2.2-audit.md](docs/v0.2.2-audit.md).

## Findings

The brief listed F-01 to F-07; the audit added F-08 to F-12, qualification found F-13 and F-14, and the checks after publication found F-15. Each was reproduced, confirmed by reading the code, or refuted before it was fixed.

| ID | Finding | Reproduction | Root cause | Fix | Evidence | Limitations |
|---|---|---|---|---|---|---|
| F-01 | Install and uninstall at the same time | **Reproduced** on both systems: an uninstaller run during a v0.2.1 update removed the binary and its backup; the update then reported success with no binary left | Only the installers took a lock; the uninstallers deleted `.old`/`.new` whatever their state | One lock for every operation, inside the install directory, taken before anything is read; the uninstallers recover under it | TC-02, TC-03, TC-10 (the baseline fails TC-02) | A copy of the v0.2.1 uninstaller kept by a user still takes no lock |
| F-02 | `install.sh` decides before its lock | **Reproduced** for `install.sh` (a silent downgrade 0.3.0 → 0.2.1 reported as an update); **refuted** for `install.ps1` (it locked first) | Version read, compared and running check made before the lock | Lock, recover, then read and decide; running check under the lock | TC-04 (the baseline `install.sh` fails it) | Release metadata is still read before the lock; the decision is made after, from state read under it |
| F-03 | Interrupted Windows installation not fully recoverable | **Confirmed by code**; the consequence reproduced through F-04 | The backup was restored only when the binary was missing, unchecked, and otherwise deleted | Journaled transaction; `Ctrl+C` and forced termination tested at every step on PS 5.1 and PS 7 | `interrupt.test.mjs`, R05–R08, R11, R20 | — |
| F-04 | `.old`/`.new` deleted without knowing their role | **Reproduced** on both systems: the only working copy deleted, a failing binary installed and reported as installed | Leftovers identified by name and removed on every run | Removal only when the journal names the file and the binary in place has the expected SHA-256; a v0.2.1 backup is put back only when the binary is missing and the backup reports a version; anything else is kept and listed | R13, R14 | Files that neither the journal nor a v0.2.1 layout explain are kept, so they may need removing by hand |
| F-05 | No provenance for release archives | **Confirmed** (absent) | — | `actions/attest-build-provenance` in the publish job (after qualification), `id-token: write` and `attestations: write` for that job only; a job verifies every asset with `gh attestation verify` after publication | Each of the five archives and `SHA256SUMS` has a GitHub build provenance attestation (SLSA v1), created by the publish job of release run [47453659885](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47453659885), verified after publication by its job "Verify the published archives and their provenance" and locally with `gh attestation verify` (signer workflow `release.yml@refs/tags/v0.2.2`, source commit `b9a4513`). | An attestation says where and how an archive was built; it is not a code signature or a notarization |
| F-06 | macOS Intel binary never run | **Confirmed** | Cross-compiled with `smoke: false`, selection tested only by simulation | The release runs it on `macos-15-intel` (checked to be x86-64 and not translated), with the installer suites; CI builds it natively there | Release run [47453659885](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47453659885): "Run the macOS Intel build on an Intel Mac" passed on `macos-15-intel` (`uname -m` is `x86_64`, not translated, Intel Core i7-8700B) and "Installers on x86_64-apple-darwin" passed (every installer suite with each shell, the real v0.2.0 and v0.2.1 Intel archives). CI run [47450560851](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47450560851) built the binary natively there and ran the installer suites: 113 passed, 0 failed, 10 skipped with each shell. | GitHub's Intel runners are virtual machines on Intel hardware; no physical Mac was used |
| F-07 | Four scripts share logic without a check | **Confirmed** | Standalone scripts by design | `contract.test.mjs` requires the shared functions of each pair to be identical, checks names and the documentation link in all four, and that none sources a file or needs a toolchain | `contract.test.mjs` | No generator: `uninstall.sh` and `install.sh` stay hand-maintained, checked by the contract test |
| F-08 | A binary that exits with an error is accepted | **Reproduced** on both systems | Only the output was checked | Exit code 0 and the exact `agent-bridge <version>` line, at each check | R09 (the baseline fails it) | — |
| F-09 | Lock owner judged by `kill -0` alone | **Confirmed by code** | A process number is not an identity (`EPERM`, reuse) | Owner record with start time, machine, PID namespace and boot; only a provably ended owner is taken over | TC-07, TC-08 | Start times are known to the second on macOS and to the clock tick on Linux: a number reused within that time keeps the lock held (the installer refuses, never takes over) |
| F-10 | Concurrent `PATH` changes can lose an update | **Confirmed by code**; not reproduced | Read-modify-write without coordination | Per-user lock for startup files, named mutex for the user `PATH` | TC-06 | — |
| F-11 | Interrupted PowerShell installer exits 0 | **Reproduced** | PowerShell drops an `exit` from a `finally` while stopping a `[CmdletBinding()]` script | The interruption is recorded and the outermost `finally` exits 130 | Interruption suite (the baseline: `0 !== 130`) | Through `irm \| iex`, `$LASTEXITCODE` is set to 130 instead, checked by reading the code |
| F-12 | Duplicate or mistyped release metadata | **Theoretical**; fails safe with the real API | First match taken; `[bool]"false"` is true | Each key required once with its type | `installers.test.mjs` metadata tests | — |
| F-13 | `mkdir` is not exclusive on Ubuntu 25.10 and later | **Reproduced** on the `ubuntu-26.04` runner: two `mkdir d` at once both succeeded in 149 of 400 tries (uutils coreutils 0.10.0), none of 400 with GNU coreutils or on macOS; TC-01 alone failed 132 of 200 times with bash and 57 with dash, with colliding transactions (a damaged journal, a backup that could not be put back) | The lock relied on the `mkdir` utility, whose uutils implementation checks for the directory and then creates it | The lock is held by whoever creates its `owner` file with `set -C` (`O_EXCL`, made by the shell); a takeover uses a `set -C` marker and renames its record | TC-01 alone 200 times per shell (dash, bash, ksh, BusyBox, zsh) on Ubuntu 26.04: 0 failures | v0.2.1 has the same fault; a v0.2.1 installer still uses `mkdir` alone |
| F-14 | With zsh 5.8 as `sh`, an interruption can end with an unrelated error and exit code 1 | **Reproduced** in the release workflow on Ubuntu 22.04 (zsh 5.8.1): `SIGINT` while reading the release, during the last running check, or while the uninstaller checks the binary ended with `could not reach GitHub` / `could not tell whether Agent Bridge is running` and exit 1 instead of 130 (all three in two release runs); zsh 5.9 and the other shells passed | A trace and small scripts on Ubuntu 22.04 and 24.04: the trap runs in the shell itself, and in zsh 5.8 its `exit 130`, when it interrupts a function, takes effect only when that function returns; the rest of the function called `die`, whose `exit 1` replaced the pending 130 | The traps call `on_signal`, which records the status before exiting; `die` exits with a recorded status instead of reporting an error | The three tests on Ubuntu 22.04 x64 and ARM64 in the release qualification | With zsh 5.8, the rest of the interrupted function still runs before the script stops; v0.2.1 has the same code |
| F-15 | A startup-file lock left behind when the installer's output is no longer read | **Reproduced** after publication: the published check on `macos-15-intel` failed, then the lock was left on every traced `macos-15-intel` and `macos-latest` runner, its record starting with "Updating PATH... " | With `SIGPIPE` ignored, a failed `printf` in bash 3.2 (macOS `/bin/sh`) keeps its text and writes it with the shell's next output, here the lock record, so `drop_lock` no longer found `pid=<its process>` and left the lock | The output helpers check each write; after a failed one, standard output goes to `/dev/null` (`949c585`) | A new test (output read only up to the first line, `SIGPIPE` ignored) fails with the v0.2.2 scripts and passes in every shell; the published check passed on the five runners with the startup files changed (run [47458759863](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47458759863)) | The v0.2.2 archives do not contain the scripts; the tag keeps the unfixed scripts, `main` has the fix |

## Transaction model

Full description: [docs/installer-transactions.md](docs/installer-transactions.md).

| State | What happens | On failure |
|---|---|---|
| Idle | Lock taken; an earlier interrupted operation recovered; installed version read (exit code 0 and a valid version); decision made; Agent Bridge must not run | Stops; nothing changed |
| Downloaded | Archive and `SHA256SUMS` downloaded into a private temporary directory | Stops; temporary directory removed |
| Verified | SHA-256 must match; archive layout checked; the binary must print `agent-bridge <version>` with exit code 0 | Stops; nothing changed |
| Preparing | Journal written, phase `prepared` | Stops; nothing changed |
| Staged | New binary copied next to the old one, its SHA-256 checked, run from there | Rolled back |
| BackupCreated | Linux and macOS: old binary copied to its backup name and checked | Rolled back |
| Replacing | Running check again; one `rename` on Linux and macOS, two on Windows | Rolled back |
| Validating | Installed binary: exact output, exit code 0, expected SHA-256 | Rolled back, previous binary restored |
| Committed | Journal phase `committed`; backup then journal removed (a Windows backup still running is kept with the journal for the next run) | — |
| RollingBack | Recovery of its own transaction | RecoveryRequired |
| RecoveryRequired | Journal and backup kept; message with a link to manual recovery; the next run retries first | — |

Atomicity is claimed only where it exists: the Linux and macOS replacement is one `rename`, the journal is replaced by `rename`; the Windows replacement is two renames, and the transaction as a whole is journaled and recoverable, **not atomic**. No disk flush is made; recovery compares SHA-256 values and refuses when they do not match the journal.

The daemon race: Agent Bridge does not take the installer lock, so it can be started between the last running check and the replacement. The installers never stop or restart it. A start during preparation makes the update stop and restore the previous binary; a start after the last check keeps running the previous version, and the installer says so and prints the stop command. Closing the window would need the daemon to take the lock, a change v0.2.2 does not make, so the window remains, also when updating from older versions.

## Concurrency, recovery and interruption results

Each test holds a real installer or uninstaller at a chosen step with stub binaries that wait on a barrier file, then starts the competing operation. They ran in CI and the release workflow on every platform in [Platform qualification](#platform-qualification), with each POSIX shell on Linux and macOS.

| ID | Scenario | Result |
|---|---|---|
| TC-01 | install against install; two updates started together | PASS: the second stops before reading anything and the directory is unchanged; two updates started together end with one complete installation. Before the F-13 fix this failed on Ubuntu 26.04 (see below); after it, the test run alone 200 times with each of dash, bash, ksh, BusyBox `sh` and zsh on Ubuntu 26.04 failed 0 times (run [46759957229](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46759957229)), against 132 of 200 with bash and 57 of 200 with dash before. |
| TC-02 | install against uninstall; uninstall against uninstall | PASS: the uninstaller stops with the installation staged or replaced and changes no file; the second uninstaller stops |
| TC-03 | update against uninstall | PASS: the backup is byte for byte unchanged; the update finishes |
| TC-04 | stale decision | PASS: the installed version is read again under the lock; an explicit older version asks again; an installer that has read the version keeps the lock until it acts |
| TC-05 | path aliases | PASS: `//`, `/./`, `/../`, a symbolic link, and on Windows letter case, `/`, a trailing `\`, `..`, a junction, all meet the same lock (directory named `Agent Bridge ünïcødé`) |
| TC-06 | shared `PATH` | PASS: every line of `.bashrc` and, on Windows in CI, every entry of the user `PATH` survives two installations and an uninstallation |
| TC-07 | stale lock | PASS: a lock of an ended process, or of a reused process number, is taken over; a Windows lock file left behind does not block |
| TC-08 | unknown owner | PASS: a held lock is never removed; damaged, foreign, recordless and startup-file locks of unknown owner are reported and kept; a v0.2.1 lock is respected while its process runs |
| TC-09 | daemon start race | PASS: a start during preparation stops the update and restores the binary; a start after the last check is reported, not stopped; on Windows the backup still running is kept with the journal and removed by the next run |
| TC-10 | recovery against uninstall and install | PASS: an uninstaller or installer during a recovery stops without touching the only copy; an uninstaller after a killed installer recovers first, then uninstalls |

| ID | Recovery scenario | Result |
|---|---|---|
| R01–R04 | Interrupted before or during the download, after it, after the checksum | PASS (`interrupt.test.mjs`: nothing changed, temporary directory removed) |
| R05 | After staging | PASS: undone, then done again |
| R06 | After the backup | PASS: previous binary kept or restored |
| R07 | During the replacement | PASS: backup put back |
| R08 | After the replacement | PASS: restored before validation; kept once committed; a first installation removed |
| R09 | Validation fails | PASS: a binary that prints its version but exits with an error is never installed |
| R10 | The restore fails | PASS: the backup is kept with its journal (read-only directory; held open on Windows); the next run restores it |
| R11 | Interrupted during rollback | PASS: the rollback is finished |
| R12 | Interrupted installation found by the uninstaller | PASS: recovered first, then uninstalled |
| R13 | Unexpected files | PASS: kept and listed; an unfinished journal file is discarded |
| R14 | The backup is the only good copy | PASS: restored; kept when the binary is damaged; nothing changed when files or journal do not match |
| R15 | Stale lock | PASS (TC-07, TC-08) |
| R16 | Permissions | PASS: the uninstaller refuses a directory it cannot write and keeps the binary |
| R17 | Full disk | PASS on Linux (2 MB tmpfs in CI): the previous binary stays |
| R18 | Binary held open on Windows | PASS: not replaced, not removed |
| R19 | `PATH` cannot be changed | PASS: the binary stays installed; the installer says what to add |
| R20 | Interrupted twice | PASS: the next run finishes the recovery |

Interruptions (`interrupt.test.mjs`) at each of seven steps (reading the release, downloading the archive, downloading the checksums, checking the binary, staging, the last running check, validating the replaced binary) and during the uninstaller's check:

| Interruption | Where | Result |
|---|---|---|
| `Ctrl+C` | Windows PowerShell 5.1 and PowerShell 7 (real console, `windows-latest`) | PASS: previous installation untouched, exit code 130, nothing left behind, next run succeeds |
| `SIGINT`, `SIGTERM`, `SIGHUP` | Linux x64, Linux ARM64, macOS Apple silicon, macOS Intel, every shell | PASS: same, exit codes 130, 143, 129 |
| Forced termination (`SIGKILL`, `Stop-Process`) | All of the above | PASS: binary, backup and journal as expected for the step; the next run recovers; no lock left that blocks it |

## Acceptance criteria

Criteria are quoted from the brief. All are critical except AC-22 and AC-23. Test names refer to `tests/installers/`.

| ID | Criterion | Status | Evidence |
|---|---|---|---|
| AC-01 | Installers and uninstallers use a common exclusive locking contract. | PASS | All four scripts take `.agent-bridge-install.lock` in the install directory before reading anything; `contract.test.mjs` requires the lock, journal and recovery functions of `install.sh`/`uninstall.sh` and of `install.ps1`/`uninstall.ps1` to be identical and the names and documentation link to agree. Exclusivity: an `O_EXCL` owner file on Linux and macOS (F-13), a file opened without sharing on Windows. TC-01 run alone 200 times with each of five shells on Ubuntu 26.04: 0 failures (run [46759957229](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46759957229)). |
| AC-02 | Concurrent installation and uninstallation cannot corrupt the installation. | PASS | TC-02 holds an installation at each step and starts an uninstaller: it is refused and no file changes; TC-01 for two installations. Before the F-13 fix, two installations started together on Ubuntu 26.04 could both proceed (see F-13); the fixed lock passed TC-01 1,000 times out of 1,000 there (200 per shell). |
| AC-03 | Concurrent update and uninstallation cannot destroy a transaction backup. | PASS | TC-03 (backup byte-identical while an uninstaller is refused), TC-10 (an uninstaller during a recovery never touches the only copy). |
| AC-04 | Installation decisions are based on state revalidated under the lock. | PASS | TC-04, three tests: version read again under the lock, explicit older version asks again, the lock kept from reading to acting. The baseline `install.sh` fails it. |
| AC-05 | Path aliases cannot bypass installation locking. | PASS | TC-05 on Linux, macOS and Windows (spellings listed above, directory name with spaces and non-ASCII letters). |
| AC-06 | Stale locks are recovered safely without removing active locks. | PASS | TC-07 (ended owner, reused process number, Windows lock file left), TC-08 (held lock never removed; damaged, foreign, recordless, unknown startup-file locks reported and kept; v0.2.1 lock respected). Takeover renames a record under an exclusive `breaking` marker; the lock is never left without an owner. |
| AC-07 | Failed binary replacement preserves a recoverable previous binary. | PASS | R07, R08, R09 (failing binary rolled back), R10, R17 (full disk), R18 (held open on Windows). |
| AC-08 | Interrupted installation transactions can be recovered safely. | PASS | R05–R08, R11, R12, R20 and the forced-termination tests at every step on every platform: the next installer or uninstaller recovers under the lock. |
| AC-09 | Failed rollback does not destroy the remaining recovery backup. | PASS | R10 (restore blocked by a read-only directory or, on Windows, by another program: backup and journal kept, next run restores), R14 (backup kept when the files do not match the journal). |
| AC-10 | Windows PowerShell 5.1 interruption scenarios are tested. | PASS | Real `Ctrl+C` in a console at seven steps and in the uninstaller, plus forced termination at each step, on `windows-latest` with Windows PowerShell 5.1 (CI and release workflow). |
| AC-11 | PowerShell 7 interruption scenarios are tested. | PASS | The same tests with PowerShell 7. |
| AC-12 | Unix interruption and recovery scenarios are tested. | PASS | `SIGINT`, `SIGTERM`, `SIGHUP` and `SIGKILL` at each step, then a second run, on Linux x64 (Ubuntu 26.04 in CI, 22.04 in the release), Linux ARM64 (Ubuntu 24.04 in CI, 22.04 in the release), macOS Apple silicon and macOS Intel, with each shell. The release runners' zsh 5.8 exposed F-14 (exit code 1 after `SIGINT`), fixed in `f0dac74`. |
| AC-13 | Installers never silently stop or kill Agent Bridge sessions. | PASS | The scripts contain no call that stops, kills or restarts Agent Bridge; "never replaces or stops a running Agent Bridge" (the real binary running: installer and uninstaller refuse, the daemon still answers); TC-09. |
| AC-14 | Daemon startup races are mitigated and remaining limitations are documented. | PASS | Two running checks, the second just before the replacement; TC-09 (three tests); the remaining window is documented in docs/installer-transactions.md and docs/v0.2.2-audit.md, including updates from older versions. The daemon was not changed. |
| AC-15 | User data remains intact during installation, update, rollback and uninstall. | PASS | `upgrade.test.mjs` fingerprints the data directory of real v0.2.0 and v0.2.1 installations through update, reinstallation, downgrade and uninstallation; the interruption tests compare it after each interruption. The scripts never open it. |
| AC-16 | Concurrent PATH modifications do not lose existing user entries. | PASS | TC-06: startup files on Linux and macOS; the real user `PATH` on Windows in CI (`INSTALLER_TEST_USER_PATH=1`), unexpanded entries and the value kind kept. |
| AC-17 | SHA-256 verification remains mandatory. | PASS | "refuses a checksum that does not match", "refuses a missing, duplicated or malformed checksum"; no option skips the check. |
| AC-18 | Unsafe archive entries and invalid metadata are rejected safely. | PASS | Archive tests (absolute paths, `..`, symbolic and hard links, special files, missing binary) and metadata tests (duplicated or mistyped `tag_name`, `draft`, `prerelease`; invalid SemVer). |
| AC-19 | Real upgrades from v0.2.0 and v0.2.1 are tested. | PASS | `upgrade.test.mjs` with the published v0.2.0 and v0.2.1 archives updated to the candidate, then reinstalled, implicitly downgraded (refused), explicitly downgraded and uninstalled, on Windows (PS 5.1 and 7), Linux x64, Linux ARM64, macOS Apple silicon and macOS Intel. Passed in CI run [47450560851](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47450560851) and in the qualification jobs of release run [47453659885](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47453659885). |
| AC-20 | The public one-line installation commands remain functional. | PASS | After publication, release run [47453659885](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47453659885) ran the documented commands (`curl -fsSL .../install.sh | sh`, `irm .../install.ps1 | iex` and the uninstallers) on `windows-latest` (Windows PowerShell 5.1 and PowerShell 7), `ubuntu-latest`, `ubuntu-24.04-arm`, `macos-latest` and `macos-15-intel`. The check on `macos-15-intel` failed (F-15). The fix (`949c585`) is on `main`, where the commands download the scripts from; that job, run again (attempt 2), passed. With `~/.local/bin` removed from `PATH`, so that the startup files are changed and restored, the check passed on all five runners (run [47458759863](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47458759863)). Locally on Windows 11, `irm | iex` with Windows PowerShell 5.1 into a scratch directory passed install, checksum, version, second run and uninstall, leaving the user `PATH` and the registry unchanged. |
| AC-21 | All valid product regression suites pass. | PASS | See [Regression results](#regression-results). Every suite passed on the released commit. After publication, one daemon test failed intermittently, because of a race in the daemon present since v0.2.1. It was fixed on `main` in `4ae95f5` and shown by 240 runs under load (34 failures before the fix, 0 after); CI on the fix: every Rust suite passed. Two other jobs failed intermittently, unrelated to the changes made after publication and with causes not found: an end-to-end test on Windows, first seen before v0.2.1, and the test stub on macOS, since fixed in `b5a459b` (see [Regression results](#regression-results)). |
| AC-22 | Native macOS Intel qualification is completed or accurately documented as unavailable. | PASS | Release run [47453659885](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47453659885): "Run the macOS Intel build on an Intel Mac" passed on `macos-15-intel` (`uname -m` is `x86_64`, not translated, Intel Core i7-8700B) and "Installers on x86_64-apple-darwin" passed (every installer suite with each shell, the real v0.2.0 and v0.2.1 Intel archives). CI run [47450560851](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47450560851) built the binary natively there and ran the installer suites: 113 passed, 0 failed, 10 skipped with each shell. |
| AC-23 | Artifact provenance attestations are implemented or their blocker is documented. | PASS | Each of the five archives and `SHA256SUMS` has a GitHub build provenance attestation (SLSA v1), created by the publish job of release run [47453659885](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47453659885), verified after publication by its job "Verify the published archives and their provenance" and locally with `gh attestation verify` (signer workflow `release.yml@refs/tags/v0.2.2`, source commit `b9a4513`). |
| AC-24 | Installer scripts remain autonomous and require no build toolchain. | PASS | "the scripts run on their own, without other scripts or a build toolchain" (`contract.test.mjs`): no sourcing, no Python, Node.js, Rust or Cargo; `uninstall.sh` duplicates the shared functions instead of loading them. |
| AC-25 | All new commits comply with the requested Git attribution rules. | PASS | See [Git audit](#git-audit). |
| AC-26 | Release artifacts, checksums and public installation commands are verified. | PASS | See [Release](#release). |
| AC-27 | Documentation accurately describes transactional guarantees and limitations. | PASS | docs/installer-transactions.md (states, journal, what is and is not atomic, locks, recovery, manual recovery, daemon race), docs/v0.2.2-audit.md, docs/installation.md, docs/security.md, docs/testing.md, docs/platform-support.md, README and CHANGELOG; the false `mkdir` claim found during qualification was corrected, and the zsh 5.8 behaviour (F-14) is described with its remaining limit. |

## Platform qualification

*Native* means run on a processor of that architecture; *emulated* means run through Rosetta; *simulated* means the installer is made to believe it runs on another system (replaced `uname`, `sysctl`), without running the binary; *cross-compiled* means built on another architecture.

| Platform | Binary | Installer qualification |
|---|---|---|
| Windows x64 (`windows-latest`) | Built and run natively | Windows PowerShell 5.1 and PowerShell 7: every suite, real `Ctrl+C`, the real user `PATH`, real v0.2.0 and v0.2.1 upgrades. `install.sh` under Git Bash with Linux simulated. |
| Linux x64 (`ubuntu-latest`, Ubuntu 26.04, uutils coreutils, zsh 5.9; release: `ubuntu-22.04`, zsh 5.8) | Built and run natively | `sh` (dash), bash, ksh, BusyBox `sh`, zsh in `sh` mode; signals; full disk on a 2 MB tmpfs; real upgrades. |
| Linux ARM64 (`ubuntu-24.04-arm` in CI, `ubuntu-22.04-arm` in the release, GNU coreutils) | Built and run natively | Same shells and tests. |
| macOS Apple silicon (`macos-latest`) | Built and run natively | `/bin/sh`, bash, dash, ksh, zsh in `sh` mode; real upgrades; and `install.sh` run by a `/bin/sh` emulated under Rosetta, which must still choose the Apple silicon archive (the stand-in release offers only that one). |
| macOS Intel (`macos-15-intel`) | Release build cross-compiled on Apple silicon and run natively on the Intel runner (checked: `uname -m` is `x86_64`, `sysctl.proc_translated` is not 1, the processor brand is Intel); CI also builds it natively there | Every installer suite natively, with the Intel candidate and the real v0.2.0 and v0.2.1 Intel archives; after publication, the published release was installed and uninstalled there with the one-line commands (the first check failed on F-15; it passed after the fix). |

The Rust and end-to-end suites run on Windows, Linux x64 and macOS Apple silicon; they were not run on Linux ARM64 or macOS Intel. Real-agent runs and performance figures remain Windows-only, as in v0.2.1. GitHub's macOS Intel runners are virtual machines on Intel hardware; no physical Intel Mac was used.

## Regression results

On `b9a4513`, the released commit: CI run [47450560851](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47450560851), 20 jobs, all passed, plus the qualification jobs of release run [47453659885](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47453659885). The fix made after publication (`949c585`) changed only the two shell scripts, their tests and the documentation; CI run [47458429858](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47458429858) on it: every job passed except `Rust (ubuntu-latest)`, where the daemon test `output_missed_by_hidden_views_stays_unread_until_seen` timed out (a race in the daemon present since v0.2.1, fixed in `4ae95f5`; see [Regression results](#regression-results)); the installer jobs passed with the new F-15 test: 115 passed, 0 failed, 9 skipped per shell on Linux x64 and ARM64, 114 passed, 0 failed, 10 skipped per shell on macOS Apple silicon and Intel (35 under Rosetta), and on Windows 92 passed, 0 failed, 18 skipped with each PowerShell and 70 passed, 0 failed, 54 skipped under Git Bash.

| Suite | Result |
|---|---|
| Rust (`cargo fmt --check`, `cargo clippy -D warnings`, `cargo test --workspace --locked`) | Passed on Windows, Linux x64 and macOS Apple silicon: 163, 153 and 152 tests passed, 0 failed |
| PTY (`bridge-pty`, real pseudo-terminals) | Included above: passed on Windows (ConPTY), Linux and macOS |
| Security (`bridge-daemon`: DNS rebinding, origins, CORS, path traversal, loopback only, token handling, secrets kept out of logs) | Included above: passed on the three systems |
| Minimum Rust version (`cargo check`) | Passed with Rust 1.94.1 |
| Frontend (`npm run lint`, `typecheck`, `format:check`, Vitest, `build`) | Passed: lint, typecheck, format check, Vitest (69 tests in 13 files), build |
| End-to-end (Playwright, interface check with a real shell, clone check) | Passed on Windows, Linux and macOS: 88 Playwright tests on each, with the interface and clone checks |
| Terminal fidelity | 9 PASS, 0 FAIL |
| Installer lint (ShellCheck, PSScriptAnalyzer) | Passed |
| Installers | Linux x64 (Ubuntu 26.04) and Linux ARM64: 114 passed, 0 failed, 9 skipped with each of `sh` (dash), bash, ksh, BusyBox `sh` and zsh. macOS Apple silicon and macOS Intel: 113 passed, 0 failed, 10 skipped with each of `/bin/sh`, dash, bash, ksh and zsh, plus 34 passed under Rosetta on Apple silicon. Windows: Windows PowerShell 5.1 and PowerShell 7 92 passed, 0 failed, 17 skipped each; Git Bash 70 passed, 0 failed, 53 skipped. On `949c585`, which adds the F-15 test, one test more passed per shell on Linux and macOS, and it was skipped on Windows (CI run [47458429858](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47458429858)). |

Local runs on the development machine (Windows 11): the installer suites with Windows PowerShell 5.1 (84 passed, 0 failed, 25 skipped as Unix-only or CI-only) and with dash under Git Bash (70 passed, 0 failed, 53 skipped), then the contract, concurrency and recovery suites again after each fix. `cargo clippy` and `cargo test` were started locally but stopped by the system for lack of memory; they were not restarted, and the Rust results above come from CI. Once, a local Git Bash run stopped for 180 seconds at "Updating PATH..." in R05 or R08; seven traced runs did not reproduce it and no CI run showed it. The harness now prints the process tree of a run that does not finish, so a recurrence can be diagnosed. TC-09 "started after the last check", slow under Git Bash in CI (66.6 s and 62 s), took 7 to 13 s locally with bash and with dash.

Two test-fixture faults were found during qualification and fixed in `2ff15d7`; neither changed the installers. The Unix stub binary waited at a barrier in a loop of foreground `sleep 0.05`; under bash 3.2, the `/bin/sh` of macOS, such a loop survived `SIGINT` 3 times in 300, so the interrupted installer waited for it until the 180 s timeout, whereas the real binary ends on `SIGINT`. The stub now traps `SIGINT`, ends by it and waits with `wait`. And a barrier timeout now prints the processes still running.

After publication, `Rust (ubuntu-latest)` failed on `949c585`, a commit that changed no Rust code: `output_missed_by_hidden_views_stays_unread_until_seen` timed out waiting for the first `session_activity` event of a new session. The cause is in the daemon, unchanged since v0.2.1. The task that turns the unread state into events took the state it first saw as already announced, so when the session printed before the task ran, the change to unread was never announced. Run 240 times on a runner with every processor busy (run [47459759460](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47459759460)), the test failed 34 times with that code and never with the fix (`4ae95f5`, one function in `crates/bridge-daemon/src/sessions.rs`). The failed job was not re-run. The v0.2.2 binaries contain the race; the fix is on `main` for the next release.

CI on `4ae95f5` (run [47460795256](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47460795256)) passed every Rust suite, the daemon test included, and showed two other intermittent failures. Neither job was re-run. In `End-to-end (windows-latest)`, whose cause was not found, the Chromium test "a reload in the middle of heavy output restores what the scrollback keeps" timed out after 60 s, and the daemon's own screen then showed line 65,914 of the 100,000-line burst; the same test passed in Firefox in 4.5 s in that job. The same symptom (line 68,988) appeared on 2026-12-01 in CI run [46569616088](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46569616088), at `7c2a55a`, before v0.2.1. In `Installers (macos-latest)`, the test "SIGINT while staging the new binary leaves the previous installation as it was" with `/bin/sh` reached the 180 s run timeout. The process list showed the installer waiting for the stub binary it was running, and the stub still in its pause loop, so the stub had not ended on `SIGINT`. The real binary ends on it, and the installer correctly waits for a binary it runs. The same happened on `main` after this report was first committed: in CI run [47470267738](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47470267738) (`df8016d`), the ksh test "SIGINT while the last running check..." timed out on `macos-15-intel`, with the stub run by `/bin/sh` still in its loop. The cause is in the stub. It marked its barrier with `mv` and trapped `SIGINT` only afterwards. A test sends `SIGINT` as soon as the barrier appears, often while `mv` is exiting, and bash 3.2 carries on after `SIGINT` when the command it waits for exits normally. `2ff15d7` had fixed the same effect in the stub's sleep loop, not at the `mv`. Measured on both macOS runners with a Node.js driver (run [47473305650](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47473305650)), `SIGINT` sent as soon as the barrier appeared was missed 351 times in 400 (Intel) and 265 in 400 (Apple silicon) with the old order. With the trap set before the `mv`, it was missed once in 820, in the first ten trials on Intel. With the harness's own 25 ms polling, the old order missed it 5 times in 600, the new one never in 600. `b5a459b` sets the trap first.

## Upgrade verification

`tests/installers/upgrade.test.mjs` uses the published v0.2.0 and v0.2.1 archives (downloaded and checked against their release's `SHA256SUMS` by `scripts/fetch-release.sh`) and the v0.2.2 candidate built by the same run:

| Scenario | Result |
|---|---|
| Fresh installation of the candidate, start and stop | PASS ("installs the release candidate, which starts and stops") |
| v0.2.0 installed and started, a project, profile, session, layout and preferences created through its API, stopped, updated to the candidate | PASS: "updated from 0.2.0 to 0.2.2", the data directory byte-identical, the candidate starts and returns the same projects, profiles, sessions, layouts and preferences |
| v0.2.1 updated to the candidate, the same checks | PASS |
| The candidate run again | PASS: "Agent Bridge 0.2.2 is already installed", the binary unchanged |
| Implicit downgrade to v0.2.1 | PASS: refused ("refusing to replace 0.2.2 with the older 0.2.1"), the binary unchanged |
| Explicit downgrade (`--allow-downgrade`, `-AllowDowngrade`) | PASS: database warning, v0.2.1 installed and reporting its version; updated again afterwards |
| Uninstallation, then reinstallation | PASS: binary removed, data directory kept, reinstalled candidate starts on it |

These ran on Windows (PS 5.1 and 7), Linux x64, Linux ARM64, macOS Apple silicon and macOS Intel in CI and in the release qualification. After publication, the published v0.2.2 itself was installed and uninstalled with the one-line commands on the five release runners (see [Release](#release)).

## Security and provenance

- SHA-256 verification is unchanged and mandatory: no option skips it, a missing, duplicated, malformed or mismatched line is refused (`installers.test.mjs`).
- Archive checks are unchanged: one folder, no links, no special files, no path outside it; release metadata now requires each key once with its type (F-12).
- TLS settings are unchanged; the installers still use only GitHub addresses built from the release tag.
- Provenance: Each of the five archives and `SHA256SUMS` has a GitHub build provenance attestation (SLSA v1), created by the publish job of release run [47453659885](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47453659885), verified after publication by its job "Verify the published archives and their provenance" and locally with `gh attestation verify` (signer workflow `release.yml@refs/tags/v0.2.2`, source commit `b9a4513`). The attestations are documented in docs/security.md and docs/installation.md as build provenance, not as Authenticode signing or Apple notarization; no key or secret was added to the repository; users do not need the GitHub CLI to install.
- No telemetry, no `eval` or `Invoke-Expression` of downloaded content; the installers never read or change the data directory, agent configurations or other programs' files.

## Git audit

Commits after `c78179f`, all with the repository's configured identity `OmegaMc1331 <104301205+OmegaMc1331@users.noreply.github.com>` as author and committer; the identity and the Git configuration were not changed:

| Commit | Change |
|---|---|
| `ee41445` | Serialize and journal installer operations: one lock for the four scripts, the journal, recovery, revalidation under the lock, exit-code checks, `PATH` turn-taking, exit 130 after `Ctrl+C`, strict metadata. |
| `bda2bd1` | Qualify concurrent installer operations: the split suites (`concurrency`, `recovery`, `interrupt`, `upgrade`, `contract`), barriers in the stub binaries, the stand-in server's holds. |
| `723267b` | Run every installer suite on each release platform: Linux ARM64 and macOS Intel in CI, the small file system, Rosetta, the real v0.2.0 and v0.2.1 archives. |
| `d700b48` | Add release provenance attestations: the attestation step, the Intel Mac job, the provenance verification job. |
| `22e4dbe` | Document installer transactions. |
| `2e6cdb8` | Record the v0.2.2 installer audit. |
| `b3ec210` | Prepare v0.2.2 release: version 0.2.2, changelog. |
| `56bebff` | Recognize ended lock owners in every shell (ksh and zsh print "no such process" in lower case; a lock is released only by its owner and keeps its record when it cannot be removed); approved verbs for two PowerShell helpers. |
| `94eb03e` | Test fixes found by CI: process start-time resolution in TC-07, the temporary directory of a killed installer in TC-10, both installers' output in TC-01. |
| `924f50c` | Claim installer locks with an exclusive file creation (F-13). |
| `dde3a3f` | Document the exclusive lock claim. |
| `cd38894` | List ksh among the macOS test shells (documentation). |
| `f0dac74` | Exit with the signal's code after an interruption under zsh 5.8 (F-14). |
| `2ff15d7` | Make the test stub end on SIGINT and report stuck barriers: the macOS `/bin/sh` race in the stub, the process list when a barrier is never reached, longer barriers under Git Bash. |
| `b9a4513` | Date the v0.2.2 release (CHANGELOG only). |
| `949c585` | Keep failed output writes out of lock records (F-15, found after publication): the output helpers send standard output to `/dev/null` after a failed write; a test with the output no longer read. |
| `0fce991` | Run the published check with `~/.local/bin` off `PATH`, so that it changes and restores the startup files on every runner; the `SIGPIPE` condition of F-15 stated in the changelog and audit. |
| `4ae95f5` | Announce a new session's first unread output: the daemon's activity task compared the first unread state with a read start instead of taking it as announced (an intermittent daemon test failure, see [Regression results](#regression-results)). |
| `df8016d` | Report the v0.2.2 delivery (this file, first version). |
| `b5a459b` | Trap `SIGINT` in the test stub before its barrier is reached (the macOS stub hang). |
| this commit | Bring the delivery report up to date (the stub fix and the CI on `main`). |

- No co-author trailer, "generated by" line or AI attribution in any commit message (`git log --format='%(trailers)' c78179f..` is empty, and no message mentions an assistant or a generator).
- No secret, token, e-mail address or local path added (`git diff c78179f..` searched for token formats, key headers, the user's paths and addresses).
- Up to the release (`b9a4513`), the Rust sources, the web interface and the daemon are unchanged; only the version numbers in `Cargo.toml`, `Cargo.lock`, `web/package.json` and `web/package-lock.json` changed. After it, `4ae95f5` changed one function of the daemon (`crates/bridge-daemon/src/sessions.rs`) to fix the race behind an intermittent test.
- No force push, no history rewrite; `main` moved forward only. No existing tag or release was moved or deleted, and no published asset was replaced; one job of the release run was re-run after the F-15 fix.
- Seven throwaway branches, `stress-tc01`, `stress-tc01-b`, `signal-exp`, `pathlock-exp`, `public-check-exp`, `daemon-race-exp` and `stub-sigint-exp`, carried extra workflows on top of the work branch. They ran TC-01 hundreds of times and compared `mkdir` with `set -C` (F-13). They traced zsh 5.8 traps, counted sleep loops surviving `SIGINT` on macOS and sampled the Windows runner (F-14 and the test fixes). After publication, they traced the lock left behind and tried its fix and the updated published check (F-15), and they ran the intermittent daemon test 240 times with and without its fix. They were deleted after use; nothing from them was merged.

CI history on the work branch. Each failure was investigated before anything changed. Jobs were re-run twice, never to get a pass without a change: once when no runner was acquired, and once after the F-15 fix.

| Run | Commit | Result |
|---|---|---|
| [46743592699](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46743592699) | `b3ec210` | Rust, web, fidelity, end-to-end (Linux, Windows), all release binaries including native macOS Intel, and the Windows installer job passed. Failed: the installer lint (PSScriptAnalyzer `PSUseShouldProcessForStateChangingFunctions` on two helpers) and the Linux and macOS installer jobs: ksh and zsh print "no such process" in lower case, so an ended owner was taken for an unknown one; a lock that could not be removed (read-only directory) lost its record; TC-07 started the reusing process within the start-time resolution; TC-10 expected a killed installer to clean its temporary directory; one TC-01 failure with bash. `End-to-end (macos-latest)` got no runner. Fixed in `56bebff` and `94eb03e`. |
| [46743600875](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46743600875) | `b3ec210` | Release dry run: the same Unix installer failures; the Intel Mac job and the Windows installers passed. |
| [46754049812](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46754049812) | `94eb03e` | Everything passed except TC-01 on Ubuntu 26.04 with bash, BusyBox and zsh; the installer jobs passed natively on `macos-15-intel`, on Linux ARM64 and on Windows. `Installers (macos-latest)` was cancelled when the next run started. |
| [46754053964](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46754053964) | `94eb03e` | Release dry run: the macOS arm64 build got no runner ("The job was not acquired by Runner of type hosted even after multiple attempts"); nothing after it ran. |
| [46756178767](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46756178767), [46757472713](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46757472713), [46757959818](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46757959818) | `stress-tc01` | TC-01 alone 200 times: 132 failures with bash, 57 with dash; a traced failure showing both installers creating the lock; `mkdir` against `set -C` on three runners (F-13). |
| [46759957229](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46759957229) | `stress-tc01-b` (`dde3a3f` plus the stress workflow) | TC-01 alone 200 times with each of dash, bash, ksh, BusyBox `sh` and zsh on Ubuntu 26.04: 0 failures. |
| [46759956607](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46759956607) | `dde3a3f` | Rust, web, fidelity, lint, end-to-end (Linux, Windows) and the Linux installer jobs (Ubuntu 26.04, ARM64) passed. Failed: under Git Bash on Windows, TC-09 waited 60 s for a barrier the installer reached later (the same test took 66.6 s in run 46743592699); on `macos-latest`, `/bin/sh` stopped at the 180 s run timeout in "SIGINT while the last running check..." with the stub binary still in its wait loop. `End-to-end (macos-latest)` was cancelled for lack of a runner. Both investigated below; fixed in `2ff15d7`. |
| [46762847494](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46762847494) | `cd38894` | Release dry run: builds and the Intel Mac job passed; on Linux x64 and ARM64 (Ubuntu 22.04, zsh 5.8) three `SIGINT` tests with zsh ended with exit 1 instead of 130, as in the first dry run (F-14). |
| [46765360122](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46765360122), [46765716524](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46765716524), [46769145633](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46769145633), [46769505130](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46769505130) | `signal-exp` | zsh 5.8 against 5.9: traces of the interrupted uninstaller and small scripts. The trap runs in the shell itself; in zsh 5.8 its `exit` waits for the interrupted function to return. A first fix based on `ZSH_SUBSHELL` was wrong (the variable stays 0 there) and was replaced. |
| [46767764180](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46767764180) | `signal-exp` | `/bin/sh` (bash 3.2) on `macos-latest` and `macos-15-intel`: a loop of foreground `sleep 0.05` kept running after `SIGINT` to its process group 3 times in 300 on each; with a trap and `sleep & wait`, 0 in 300. The full installer suites on Ubuntu 22.04 with the first (wrong) zsh fix: everything passed except two zsh `SIGINT` tests. |
| [46768150741](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46768150741) | `signal-exp` | The Git Bash concurrency suite on `windows-latest` sampled every 3 s (Defender real-time protection is off on the runner): every test took 2 to 11 s apart from the 30 s TC-08 wait, TC-09 4.4 s. |
| [46770462777](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46770462777) | `2ff15d7` | Attempt 1: every job passed except `Release binary (macos-latest)`, cancelled because no macOS arm64 runner was acquired ("The job was not acquired by Runner of type hosted even after multiple attempts"), so the installer jobs were skipped. Attempt 2 re-ran only those jobs: all passed, on Ubuntu 26.04, Linux ARM64, macOS Apple silicon, macOS Intel and Windows (Git Bash 70 passed, Windows PowerShell 5.1 and PowerShell 7 92 passed each, 0 failed). |
| [46770469432](https://github.com/OmegaMc1331/agent-bridge/actions/runs/46770469432) | `2ff15d7` | Release dry run: every build, the Intel Mac job and the installer jobs on the five targets passed, including zsh 5.8 on Ubuntu 22.04 x64 and ARM64; publication skipped (not a tag). |
| [47450560851](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47450560851) | `b9a4513` | 20 jobs, all passed (counts in [Regression results](#regression-results)). |
| [47453659885](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47453659885) | tag `v0.2.2` (`b9a4513`) | Release. Attempt 1: web, the five builds, the Intel Mac job, the installer qualification on the five targets, publication, provenance verification and four published checks passed; the published check on `macos-15-intel` failed (F-15). Attempt 2 re-ran only that job after the fix in `949c585`: passed (job [145477960926](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47453659885/job/145477960926)). |
| [47457271812](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47457271812) | `pathlock-exp` | F-15 traced on two `macos-15-intel` runners and one `macos-latest` runner, `~/.local/bin` removed from `PATH`: after the second installation, piped into `grep -q`, the startup-file lock was left with "Updating PATH... " inside its record, every time. |
| [47457793454](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47457793454) | `pathlock-exp` | The new test failed with the v0.2.2 scripts on Ubuntu, `macos-latest` and `macos-15-intel`, and passed with the fix in every shell there. The public sequence step failed because the experiment's own step ran under `-e` and stopped at the refused uninstallation (a mistake in the experiment, not in the installer). |
| [47458089078](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47458089078) | `pathlock-exp` | The public sequence with the fixed scripts on `macos-latest` and `macos-15-intel`: no lock and no `PATH` line left. |
| [47458429858](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47458429858) | `949c585` | every job passed except `Rust (ubuntu-latest)`, where the daemon test `output_missed_by_hidden_views_stays_unread_until_seen` timed out (a race in the daemon present since v0.2.1, fixed in `4ae95f5`; see [Regression results](#regression-results)); the installer jobs passed with the new F-15 test: 115 passed, 0 failed, 9 skipped per shell on Linux x64 and ARM64, 114 passed, 0 failed, 10 skipped per shell on macOS Apple silicon and Intel (35 under Rosetta), and on Windows 92 passed, 0 failed, 18 skipped with each PowerShell and 70 passed, 0 failed, 54 skipped under Git Bash. |
| [47458759863](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47458759863) | `public-check-exp` | The updated `public.sh` (and `public.ps1`) against the published v0.2.2 and the fixed scripts on `main`, on the five release runners: all passed, the startup files changed and restored on Linux and macOS. |
| [47459759460](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47459759460) | `daemon-race-exp` | `output_missed_by_hidden_views_stays_unread_until_seen` run 240 times, four at a time, on a runner with every processor busy: 34 timeouts with the daemon of `949c585`, 0 with the fix; with the fix, `cargo fmt --check`, Clippy and the whole `bridge-daemon` and `bridge-core` suites passed. |
| [47460795256](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47460795256) | `4ae95f5` (dispatched on the work branch) | Every Rust suite passed, including the daemon test that had failed on `949c585`, as did the web, fidelity, lint, MSRV and release binary jobs, end-to-end on Linux and macOS, and the installer jobs on Linux x64, Linux ARM64, macOS Intel and Windows. Two jobs failed intermittently and were not re-run. In `End-to-end (windows-latest)`, the Chromium burst-reload test timed out, a failure first seen on 2026-12-01. In `Installers (macos-latest)`, the test stub missed `SIGINT` under `/bin/sh` in one interruption test. Both are described in [Regression results](#regression-results). |
| [47463993177](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47463993177), [47465988329](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47465988329), [47469146643](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47469146643) | `stub-sigint-exp` | An attempt to measure the stub's `SIGINT` handling on both macOS runners with a Python driver. Inconclusive: in the driver's children, `/bin/sh` almost never ended on `SIGINT`, whichever order the stub used, even with `SIGINT` set to its default action and unblocked, unlike under the Node.js harness. The runs were cancelled and no conclusion was drawn from them. |
| [47470267738](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47470267738) | `df8016d` (`main`) | Every job passed, including `End-to-end (windows-latest)`, except `Installers (macos-15-intel)`: with ksh, "SIGINT while the last running check before the replacement..." reached the 180 s timeout with the stub still in its loop (the stub fault described in [Regression results](#regression-results)). Not re-run. |
| [47473305650](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47473305650) | `stub-sigint-exp` | The same measurement with a Node.js driver, as the harness uses. Old order: 351 and 265 misses in 400 (Intel, Apple silicon); trap first: 1 miss in 410 on Intel (in the first 10 trials), 0 in 410 on Apple silicon; with 25 ms polling, 5 misses in 600 with the old order, 0 in 600 with the trap first. |

## Release

| Item | Value |
|---|---|
| Tag | `v0.2.2`, annotated, "Agent Bridge v0.2.2 — Installer Hardening", on `b9a4513`, the qualified commit |
| Release | <https://github.com/OmegaMc1331/agent-bridge/releases/tag/v0.2.2>, published 2026-12-05 00:45:57 UTC, not a draft or prerelease, marked latest |
| Workflow | release run [47453659885](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47453659885) |

| Asset | Bytes | SHA-256 |
|---|---|---|
| `agent-bridge-v0.2.2-aarch64-apple-darwin.tar.gz` | 3702400 | `e50ebc580b088dda1604aa508a71d6a73ac7859b0bcb1250bd7afedf192f2146` |
| `agent-bridge-v0.2.2-aarch64-unknown-linux-gnu.tar.gz` | 3873668 | `93879f5993445bace642920b5b27f3454cc566640db909a027355f760a8cabda` |
| `agent-bridge-v0.2.2-x86_64-apple-darwin.tar.gz` | 3917385 | `c2f2ae7a3baf5a6ba316e12630b3f89f8daa269f622a9070c72ff3378693059e` |
| `agent-bridge-v0.2.2-x86_64-pc-windows-msvc.zip` | 3988441 | `048cdd9a8431e0c1960cdf011fcc3527d0ee283b3a795e94169d019e91a31e6b` |
| `agent-bridge-v0.2.2-x86_64-unknown-linux-gnu.tar.gz` | 4061151 | `5dbc091f7aa1ceaeaa0005b98746af5883e3dd4c4c44c3dfb4c2d82d5e42ca60` |
| `SHA256SUMS` | 577 | `db41dd919a5d2cb2d78b73841ec7bca56ffae6492e2ee14699550dc467c7f7cb` |

Verified after publication, from a clean folder:

- `sha256sum -c SHA256SUMS`: the five archives OK; `SHA256SUMS` has five lines.
- Each archive holds one folder with `agent-bridge` (`agent-bridge.exe` on Windows), `CHANGELOG.md`, `LICENSE` and `README.md`.
- `gh attestation verify --repo OmegaMc1331/agent-bridge`: the five archives and `SHA256SUMS` verified (SLSA v1 provenance, `release.yml@refs/tags/v0.2.2`, commit `b9a4513`).
- At publication, the four scripts on `main` were identical to the tag. Since `949c585`, `install.sh` and `uninstall.sh` on `main` differ from the tag by the F-15 fix; `install.ps1` and `uninstall.ps1` are unchanged.

Published checks (the one-line commands, from `main`):

| Runner | Release run, attempt 1 | After the F-15 fix |
|---|---|---|
| `windows-latest`, Windows PowerShell 5.1 and PowerShell 7 | Passed | Passed (run [47458759863](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47458759863)) |
| `ubuntu-latest` | Passed (`~/.local/bin` already on `PATH`) | Passed with the startup files changed and restored (run [47458759863](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47458759863)) |
| `ubuntu-24.04-arm` | Passed (`~/.local/bin` already on `PATH`) | Passed with the startup files changed and restored (run [47458759863](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47458759863)) |
| `macos-latest` | Passed (`~/.local/bin` already on `PATH`) | Passed with the startup files changed and restored (run [47458759863](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47458759863)) |
| `macos-15-intel` | **Failed**: the uninstaller left a `PATH` line in `~/.bashrc` (F-15) | Attempt 2 of the release run: passed (job [145477960926](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47453659885/job/145477960926)); run [47458759863](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47458759863): passed |

F-15 is described in [docs/v0.2.2-audit.md](docs/v0.2.2-audit.md#f-15-a-lock-left-behind-when-the-output-is-no-longer-read). It needs a macOS `/bin/sh` (bash 3.2), output that nobody reads any more and `SIGPIPE` ignored. The installer still installed the binary, but left `~/.agent-bridge-path.lock`. The next uninstaller then refused to change the startup files and printed the command to remove the lock. Nothing was deleted, and no data was at risk. The archives, the tag and the release were not changed; the fix reached users through the scripts on `main`.

## Known limitations

- **Daemon start race.** Agent Bridge can still be started between the last running check and the replacement; the installer reports it and never stops it. Closing the window needs the daemon to take the lock (not done in v0.2.2).
- **Older scripts.** A v0.2.1 installer or uninstaller, or a copy of one, still takes no lock (uninstaller) or a `mkdir`-only lock (installer), so it does not exclude a v0.2.2 operation reliably. The one-line commands always fetch the current scripts.
- **Not atomic as a whole.** The transaction is journaled and recoverable, not atomic; the Windows replacement is two renames; no disk flush is made.
- **Start-time resolution.** A process number reused within one second (macOS) or one clock tick (Linux) of the recorded owner's start is not recognized: the lock is kept and the installer stops.
- **Stuck markers.** An installer killed in the few milliseconds of a takeover can leave a `breaking` file; the next installer then reports a lock it cannot take over and prints the command to remove it.
- **Network file systems.** Exclusive creation and renames may not hold there; a lock from another host is refused, not taken over.
- **Platforms.** Linux ARM64 and macOS Intel run the installer suites and start-up checks, not the Rust or end-to-end suites. GitHub's Intel macOS runners are virtual machines; no physical Mac was used.
- **Provenance is not signing.** Binaries are still not Authenticode-signed or notarized.
- **zsh 5.8.** An interrupted installer under zsh 5.8 still runs the rest of the shell function it was in before it stops with the signal's exit code (F-14); the cleanup then runs as for any interruption.
- **Git Bash on the Windows runners.** Under Git Bash on `windows-latest`, random installer tests paused for 20 to 95 seconds in three CI runs, at different tests each time; the same tests take 4 to 13 s locally and in a sampled CI run, and the cause was not found. The barriers wait 150 s there instead of 60 s, and a barrier that is never reached lists the processes still running. `install.sh` under Git Bash is a test configuration, not a supported installation path.
- **Session activity race in the v0.2.2 binaries.** A client that relies on the event stream can show a new session as read until its next change, when the session prints before the daemon starts watching it; the session's state in the API usually shows it unread. Fixed on `main` (`4ae95f5`), not released.
- **Intermittent end-to-end failure on Windows.** In Chromium, the burst of the reload test was seen twice still unfinished after 60 s on `windows-latest` (2026-12-01 and after the v0.2.2 release); the cause was not found.
- **Stub on macOS.** The test stub run by `/bin/sh` (bash 3.2) missed `SIGINT` at a barrier, so an interruption test waited for its 180 s timeout. The cause was found and fixed in `b5a459b`, but one miss in 820 trials remained with the fix, unexplained. The installers are not involved.
- **Pinned scripts.** The scripts at the `v0.2.2` tag do not have the F-15 fix; the documented commands use `main`.
- **Local diagnostics.** One unexplained 180-second stall of a local Git Bash run (R05 or R08) was not reproduced; the harness now prints the process tree when a run does not finish.

## GO/NO-GO

**GO, and the release stays as published.** When the tag was made, every critical criterion was PASS on the qualified commit `b9a4513` (CI run [47450560851](https://github.com/OmegaMc1331/agent-bridge/actions/runs/47450560851) and the qualification jobs of the release workflow), and AC-22 and AC-23 were PASS too.

The checks of the published release found F-15. It is in the installer scripts, which the archives do not contain, so it was fixed on `main` (`949c585`), where the one-line commands download them from. The published checks then passed on all five runners, this time changing and restoring the startup files.

The work after publication also found:

- a race in the daemon, present since v0.2.1, fixed on `main` (`4ae95f5`) and not in the v0.2.2 binaries;
- an intermittent end-to-end failure on Windows whose cause was not found, and a fault of the test stub on macOS, found and fixed in `b5a459b` (see [Known limitations](#known-limitations)).

No tag was moved and no release or asset was changed.

Left to decide: whether to publish a v0.2.3 for the daemon fix (the installer fix already reaches users through `main`), and whether to investigate the Windows end-to-end stall further.
