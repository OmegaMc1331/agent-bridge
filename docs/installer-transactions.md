# Installer transactions

How `install.sh`, `install.ps1`, `uninstall.sh` and `uninstall.ps1` change the install directory, what they guarantee when two of them run at once or when one is interrupted, and what they do not guarantee. This describes v0.2.2 and later; the [audit](v0.2.2-audit.md) lists what v0.2.1 did differently.

The install directory is `~/.local/bin` on Linux and macOS and `%LOCALAPPDATA%\AgentBridge\bin` on Windows, or the one given with `--install-dir` / `-InstallDir`. The installers never read or write the data directory (see [Data](#data)).

## Files in the install directory

| File | Meaning | Removed by |
|---|---|---|
| `agent-bridge`, `agent-bridge.exe` | The installed binary. | The uninstaller, only if it reports an Agent Bridge version. |
| `.agent-bridge-install.lock` | The lock of an installer or uninstaller at work: a directory with an `owner` file on Linux and macOS, a file held open on Windows. | Its owner when it finishes; see [stale locks](#stale-locks). |
| `.agent-bridge-install.journal` | The record of a binary replacement in progress (see [the transaction](#the-transaction)). | The operation that wrote it once it has finished, or the next installer or uninstaller once it has [recovered](#recovery) it. |
| `.agent-bridge-install.journal.tmp` | A journal being written; never read. | The next installer or uninstaller. |
| `.agent-bridge.new.<pid>`, `agent-bridge.exe.new.<id>` | The new binary, copied next to the old one before it replaces it. | The transaction or its recovery, when the journal names it. |
| `.agent-bridge.old.<pid>`, `agent-bridge.exe.old.<id>` | The backup of the previous binary. | The transaction once the new binary is validated, or its recovery, when the journal names it. |
| `.agent-bridge.old`, `agent-bridge.exe.old` | A backup left by an interrupted v0.2.1 installer. | Put back in place when the binary is missing and it reports an Agent Bridge version; otherwise kept. |

A file is removed only when the journal names it. The installers never remove a file because of its `.new` or `.old` suffix: the uninstaller lists the ones it does not know and keeps them.

## Locking model

Every operation on an install directory (installation, update, downgrade, reinstallation, uninstallation and recovery) first takes the lock of that directory, and only then reads what is installed and decides what to do. It keeps the lock until it has finished, including the `PATH` step. Two operations on the same directory therefore never overlap, whichever scripts they are:

| First operation | Second operation | Result |
|---|---|---|
| install | install | The second stops before reading anything. |
| install | uninstall | The uninstaller stops; it removes nothing. |
| update | update | The second stops before downloading. |
| update | uninstall | The uninstaller stops; the update's backup and journal are untouched. |
| uninstall | uninstall | The second stops. |
| recovery | install | The installer stops; the recovery finishes. |
| recovery | uninstall | The uninstaller stops; the recovery finishes. |

The second operation does not wait: it stops at once, changes nothing, and says

```text
error: another installer or uninstaller is working on ~/.local/bin.
Wait for it to finish, then try again.
```

The tests in `tests/installers/concurrency.test.mjs` hold the first operation at each step and check this, for every pair above (TC-01 to TC-10 in [testing](testing.md#installers)).

### Linux and macOS

The lock is a directory, `.agent-bridge-install.lock`, and whoever creates its `owner` file holds it. The file is created by the shell with `set -C` (no-clobber), which fails when the file exists, even when two processes try at the same instant. Creating the directory is not enough: the `mkdir` of uutils coreutils, the default on Ubuntu from 25.10, can report success to two processes that create the same directory at once. The `owner` file records:

```text
pid=12345
host=<uname -n> <PID namespace>
boot=<boot ID>
start=<start time of process 12345>
```

The record is written under a temporary name and renamed over the empty file just created, so the file is empty for a moment, then complete. An empty record counts as an owner that cannot be identified yet: the next installer tries again a second later, and finds it complete.

### Windows

The lock is the file `.agent-bridge-install.lock`, opened without sharing and with delete-on-close. While an installer holds it, no other process can open it. Windows closes the file when the process ends, however it ends (even `taskkill /F` or a crash), so a lock on Windows cannot outlive its owner. A file left behind (by a power failure, for example) is not open, and the next installer simply opens it.

### Different spellings of the same directory

The lock is inside the install directory, not in a list of paths. Every spelling of a directory leads to the same lock: `~/.local/bin`, `~/.local//bin/`, `~/.local/bin/.`, `~/x/../.local/bin`, a symbolic link to it, a bind mount; on Windows, other letter case, `/` or `\`, a trailing separator, `..`, a junction. The tests use a directory name with spaces and non-ASCII letters. A case-sensitive directory on Windows is a different directory for each spelling, so it has a lock for each.

### Stale locks

On Linux and macOS, an installer killed by `SIGKILL` or a power failure leaves its lock behind. The next installer takes it over only when it can prove that its owner no longer runs: the record is complete, names this machine, this PID namespace and the current boot, and process `pid` either does not exist or started at another time than recorded (its number was reused). To take it over, it creates the file `breaking` inside the lock with `set -C` (which only one process can do), checks that the owner file has not changed, and renames its own record over it, so the lock never stands without an owner and two installers cannot take over the same lock.

A process number alone never proves anything: a lock whose process exists and started at the recorded time is held, and a lock whose record is damaged, missing, from another machine (a shared or network directory), from another PID namespace (a container) or from before the last restart is **never removed**. The installer tries five times, one second apart, then stops (it does the same when an ended owner's lock still holds a `breaking` file, left by an installer killed while taking it over):

```text
error: ~/.local/bin/.agent-bridge-install.lock was left by an installer or uninstaller that cannot be identified.
If none is running, remove it with: rm -r '/home/you/.local/bin/.agent-bridge-install.lock'
Then try again.
```

After a power failure, this means removing the lock yourself once: two machines can share a directory and a host name, so a lock from before a restart could still belong to a running installer elsewhere.

A process's start time is known to the second on macOS (`ps -o lstart`) and to the clock tick, usually 10 ms, on Linux (`/proc`). A process number reused within that time after the owner started is not recognized: the lock counts as held and the installer stops, it is never taken over.

An installer or uninstaller removes a lock only when its record names that process. When the lock cannot be removed (the install directory became read-only during the run), the record stays, so the next run takes the lock over once that process has ended, instead of finding a lock it cannot identify.

A lock made by the v0.2.1 installer (a directory with a `pid` file) counts as held while that process runs, and as unidentified otherwise.

### The shared `PATH`

Installations into different directories share the startup files (Linux and macOS) and the user `PATH` (Windows). Changes to them take a second lock:

- Linux and macOS: `~/.agent-bridge-path.lock`, with the same owner record and the same rules;
- Windows: the named mutex `Global\AgentBridgeInstaller-Path-<your SID>`, which Windows releases when its owner ends.

An installer waits up to 30 seconds for it. If the lock is still held, or cannot be identified, the binary stays installed, the startup files or the user `PATH` are left as they were, and the installer says so and prints the line to add yourself. A `PATH` failure never undoes or fails the installation of the binary. On Windows, the value is read and written under the lock, keeping its type (`REG_EXPAND_SZ` stays expandable, `%VARIABLES%` stay unexpanded) and every other entry.

## The transaction

An update goes through these states. Until **Preparing**, nothing in the install directory has changed.

| State | What happens | If it fails |
|---|---|---|
| Idle | The lock is taken, an earlier interrupted operation is [recovered](#recovery), the installed version is read with `agent-bridge --version` (exit code 0 and a valid version, or it is not Agent Bridge). | Stops; nothing changed. |
| | The decision (install, update, already installed, newer installed, downgrade) is made from that state, and Agent Bridge must not be running. | Stops; nothing changed. |
| Downloaded | The archive and `SHA256SUMS` are downloaded into a new private temporary directory, outside the install directory. | Stops; the temporary directory is removed. |
| Verified | The SHA-256 of the archive must match its line in `SHA256SUMS`. The archive must hold one folder, no links, no special files and no path outside it; the binary must run and print exactly `agent-bridge <version>` with exit code 0. | Stops; nothing changed. |
| Preparing | The journal is written with phase `prepared`. | Stops; nothing changed. |
| Staged | The new binary is copied into the install directory under its temporary name, its SHA-256 checked, and run from there. | The transaction is rolled back. |
| BackupCreated | Linux and macOS: the old binary is copied to its backup name and checked; it stays in place. Windows: see Replacing. | Rolled back. |
| Replacing | Agent Bridge must still not be running. Linux and macOS: the new binary is renamed over the old one. Windows: the old binary is renamed to its backup name, then the new one to `agent-bridge.exe`. | Rolled back. |
| Validating | The installed binary must print exactly `agent-bridge <version>` with exit code 0 and have the SHA-256 of the verified one. | Rolled back: `the installed agent-bridge did not start; Agent Bridge 0.2.1 was restored.` |
| Committed | The journal is rewritten with phase `committed`; then the backup and the journal are removed. On Windows, a backup that cannot be deleted (an Agent Bridge started meanwhile runs from it) is kept with the journal, and the next run deletes both. | — |
| RollingBack | The installer runs the [recovery](#recovery) on its own transaction. | RecoveryRequired. |
| RecoveryRequired | The journal and the backup stay; the installer stops with `..., and the previous state could not be put back: ...` and a link to [manual recovery](#manual-recovery). The next installer or uninstaller retries the recovery first. | — |

A first installation is the same without backup. An uninstallation takes the lock, recovers an interrupted transaction, checks that the binary reports an Agent Bridge version and that Agent Bridge is not running, removes the binary, then its `PATH` entries.

### What is and is not atomic

- Linux and macOS: the replacement is one `rename` within one directory, so `agent-bridge` is always either the complete old binary or the complete new one. A program that starts Agent Bridge at that moment gets one or the other.
- Windows: a file that exists cannot be renamed over with a plain move, so the replacement is two renames. Between them, for the time of one rename, `agent-bridge.exe` does not exist. The journal makes that moment recoverable; it is not atomic.
- The transaction as a whole is several steps and is **not atomic**: it is journaled and recoverable instead. A crash can leave it between two states, and the next run finishes or undoes it.
- The journal is written under a temporary name and renamed over the old one (`mv -f`; `File.Replace` on Windows), so it is either the previous version or the next one, never half written.
- The installers do not flush the disk cache. After a power failure, the file system may hold an older state of the journal or of the files. Recovery never trusts names alone: it compares the SHA-256 of each file with the journal and refuses when they do not match.
- On a network file system, renames and directory creation may not be atomic, and the lock may not exclude another machine. The owner record then names another host, and the installer refuses rather than take over.

## Recovery

Every installer and uninstaller, once it holds the lock, looks for a journal before anything else.

| Journal | Installed binary | What it does |
|---|---|---|
| none | missing, and a v0.2.1 backup (`.agent-bridge.old`, `agent-bridge.exe.old`) reports an Agent Bridge version | Puts the backup back. |
| none | anything else | Nothing. Leftover `.new` or `.old` files are listed by the uninstaller and kept. |
| damaged, another format, or naming files outside the directory | — | Refuses; nothing changed. |
| `prepared`, first installation | the new binary | Removes it (the installation never finished). |
| `prepared`, first installation | missing | Nothing to undo. |
| `prepared`, update | the previous binary | Keeps it. |
| `prepared`, update | the new binary or missing, and the backup has the previous SHA-256 | Puts the backup back: `Restored Agent Bridge 0.2.1, left by an interrupted installation.` |
| `committed` | the new binary | Keeps it; the update had finished. |
| any | another file, or no usable backup | Refuses; nothing changed. |

Then it removes the temporary new binary, the backup and the journal named in the journal, and continues with what it was asked to do. A backup is removed only once the binary in place is the version the journal expects, so the only copy of the previous version is never deleted. When putting a backup back fails (a file held open by another program, a permission), the journal and the backup stay, and the next run tries again. The journal is likewise kept while a file it names cannot be deleted, so a leftover is never left without its role recorded.

A refusal looks like:

```text
error: an earlier operation in ~/.local/bin was interrupted and cannot be finished automatically: neither ... nor ... is the version installed before (0.2.0).
Nothing was changed. See https://github.com/OmegaMc1331/agent-bridge/blob/main/docs/installer-transactions.md#manual-recovery
```

`tests/installers/recovery.test.mjs` builds each of these states, and the twenty recovery scenarios of the v0.2.2 brief, and checks the files and their contents afterwards.

## Interruptions

| Interruption | Linux and macOS | Windows |
|---|---|---|
| `Ctrl+C`, `SIGINT`, `SIGTERM`, `SIGHUP`, closing the terminal | Caught: the transaction is rolled back, the temporary directory removed, the locks released. The exit code is 130 (`SIGINT`), 143 (`SIGTERM`) or 129 (`SIGHUP`). | `Ctrl+C` stops the script and runs its cleanup: the same. The exit code is 130 (or `$LASTEXITCODE` with `irm \| iex`). |
| `SIGKILL`, `taskkill /F`, `Stop-Process`, closing a PowerShell window, a crash, a power failure | Nothing runs. The lock and, during a transaction, the journal stay. The next run takes the lock over (or asks you to remove it, see [stale locks](#stale-locks)) and recovers. | Nothing runs. Windows releases the lock; the journal stays, and the next run recovers. |

With zsh 5.8 as `sh`, `exit` in a trap takes effect only when the shell function it interrupted returns, so the rest of that function still runs before the script stops; an error it reports because of the interruption is replaced by the signal's exit code. zsh 5.9 and the other shells stop at once.

Interrupting never loses the previous binary: until the replacement it is untouched, and from then on the journal names its backup and the recovery puts it back. A second interruption during a recovery leaves a state the next recovery finishes. `tests/installers/interrupt.test.mjs` interrupts real runs at each step (reading the release, downloading the archive, downloading the checksums, checking the binary, staging it, the last running check, validating the replaced binary) with `Ctrl+C` on Windows PowerShell 5.1 and PowerShell 7, with `SIGINT`, `SIGTERM` and `SIGHUP` on Linux and macOS, and by killing the process, then checks the binary, the backup, the lock, the temporary files, the data directory and a second run.

## A running Agent Bridge

The installers and uninstallers never stop Agent Bridge, never end a session, never interrupt an agent, never start or restart the daemon, and never touch the files of an agent. They check that Agent Bridge is not running from the install directory before downloading, and again just before the replacement (and, on Windows, that no process holds `agent-bridge.exe` open), and stop if it is:

```text
error: Agent Bridge is currently running.

Stop your active sessions and run:

  agent-bridge stop

Then run the installer again.
```

Agent Bridge itself does not know about the installer lock, so nothing prevents you from starting it during the few milliseconds between the last check and the replacement:

- on Linux and macOS, the process that starts keeps running the old binary, which the rename does not modify; the installer notices it afterwards and says `Note: Agent Bridge was started while it was being updated, and still runs 0.2.1.` Stop it and start it again to use the new version;
- on Windows, the rename succeeds too: Windows refuses to delete a running executable, not to rename it. The process keeps running from the backup `agent-bridge.exe.old.<id>`, and the installer gives the same note. The backup cannot be deleted while it runs, so the installer says `Note: ...agent-bridge.exe.old.<id> could not be removed and was kept` and keeps the journal that names it; the first installer or uninstaller run after Agent Bridge stopped deletes it. A program that holds `agent-bridge.exe` open without running it (an antivirus scan) can make the rename fail instead; the previous binary then stays (`could not move ... aside, it may be in use`).

This window remains in v0.2.2; it is not closed for any version.

## Data

The data directory (`%LOCALAPPDATA%\AgentBridge`, `~/.local/share/agent-bridge`, `~/Library/Application Support/AgentBridge`, or `AGENT_BRIDGE_HOME`) holds projects, agent profiles, sessions and their screens, the workspace, layouts and preferences. The installers and uninstallers never read, write, move or delete anything in it, in any state described here, including rollback and recovery. On Windows the install directory is inside it; they only ever touch the files listed [above](#files-in-the-install-directory). The upgrade tests from the published v0.2.0 and v0.2.1 record the files of the data directory with their content (except logs and the files of a running daemon) before each installer run and compare them afterwards, through an update, a reinstallation, a refused and an accepted downgrade, an uninstallation and a new installation, and read projects, profiles, sessions, layouts and preferences back through Agent Bridge.

## Older installers

The one-line commands always fetch the scripts from `main`, so they run the current version. A copy of a v0.2.1 script saved earlier behaves differently:

- the v0.2.1 `install.ps1` takes the same lock file, so it and the v0.2.2 scripts exclude each other;
- the v0.2.1 `install.sh` cannot create the lock while a v0.2.2 script holds it, and stops;
- the v0.2.1 uninstallers take no lock and write no journal: running one at the same time as a v0.2.2 installer is not protected;
- none of the v0.2.1 scripts recovers a v0.2.2 journal.

v0.2.0 had no installer.

## Manual recovery

Use this when an installer or uninstaller says that an earlier operation `cannot be finished automatically`, or that a lock `cannot be identified`. Nothing has been changed since that message.

1. Make sure no installer or uninstaller is running (`ps aux | grep -i install` on Linux and macOS, the Task Manager on Windows), and stop Agent Bridge if it runs (`agent-bridge stop`).
2. Look at the install directory and the journal:

   ```sh
   cd ~/.local/bin
   ls -la
   cat .agent-bridge-install.journal
   ```

   ```powershell
   Set-Location "$env:LOCALAPPDATA\AgentBridge\bin"
   Get-ChildItem -Force
   Get-Content .agent-bridge-install.journal
   ```

   The journal lists `previous` (the version installed before) with its `previous_sha256`, `target` (the version being installed) with its `target_sha256`, and the names of the `staged` and `backup` files.
3. Find which file is which:

   ```sh
   sha256sum agent-bridge .agent-bridge.new.* .agent-bridge.old.*      # shasum -a 256 on macOS
   ./.agent-bridge.old.12345 --version
   ```

   ```powershell
   Get-FileHash agent-bridge.exe, agent-bridge.exe.new.*, agent-bridge.exe.old.* -Algorithm SHA256
   & .\agent-bridge.exe.old.0123456789ab --version
   ```

4. Put the version you want as `agent-bridge` (`agent-bridge.exe`), for example the previous one:

   ```sh
   mv .agent-bridge.old.12345 agent-bridge
   ```

   ```powershell
   Move-Item agent-bridge.exe.old.0123456789ab agent-bridge.exe     # after moving or removing a damaged agent-bridge.exe
   ```

   If no file has a recorded SHA-256 or reports a version, remove the damaged ones and install again: your data is not in this directory.
5. Remove the journal, and the `.new` and `.old` files you no longer need:

   ```sh
   rm .agent-bridge-install.journal
   ```

6. If the message was about a lock and no installer or uninstaller runs, remove it: `rm -r ~/.local/bin/.agent-bridge-install.lock` (or `~/.agent-bridge-path.lock`). On Windows a lock file that is still in use cannot be deleted; one that can be deleted is not in use.
7. Run the installer again. It checks the version in place and updates it if needed.

## Verifying where an archive was built

From v0.2.2, each release archive and `SHA256SUMS` carry a GitHub build provenance attestation, made by the release workflow after the release candidate passed its tests. With the [GitHub CLI](https://cli.github.com/manual/gh_attestation_verify):

```sh
gh attestation verify agent-bridge-v0.2.2-x86_64-unknown-linux-gnu.tar.gz --repo OmegaMc1331/agent-bridge
```

It succeeds only if the file is byte for byte one that a workflow of this repository attested; add `--signer-workflow OmegaMc1331/agent-bridge/.github/workflows/release.yml` to require the release workflow. It is optional: the installers do not run it, so they do not need the GitHub CLI or an account, and they keep checking SHA-256. An attestation is not an Authenticode signature and not an Apple notarization: Windows SmartScreen and macOS Gatekeeper do not read it, and it does not protect against a compromised workflow or repository. Releases before v0.2.2 have no attestation.

## Limitations

- The transaction is journaled, not atomic; on Windows the binary is missing for the time of one rename.
- Nothing flushes the disk cache; after a power failure, recovery may refuse and ask for [manual recovery](#manual-recovery) rather than guess.
- After a restart, a lock left by a killed installer on Linux or macOS must be removed by hand; the installer says how.
- A lock on a directory shared between machines is not taken over, and network file systems may not make the lock exclusive between machines.
- The second operation on a directory stops instead of waiting; only the shared `PATH` lock is waited for (30 seconds).
- Agent Bridge can still be started in the moment between the last check and the replacement; see [A running Agent Bridge](#a-running-agent-bridge).
- The v0.2.1 uninstallers take no lock.
- Signals cannot be sent to Git Bash processes on Windows, so the Linux interruption tests run on Linux and macOS only.
