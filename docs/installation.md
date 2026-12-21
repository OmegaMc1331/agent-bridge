# Installation

Agent Bridge is one native binary with the web interface built in. Installing it needs no Rust, no Node.js and no clone of the repository: the installers download the release archive for your system from [GitHub Releases](https://github.com/OmegaMc1331/agent-bridge/releases), check it, and put `agent-bridge` in a directory on your `PATH`.

- [Supported systems](#supported-systems)
- [Quick install](#quick-install)
- [Options](#options)
- [Directories](#directories)
- [PATH](#path)
- [Updating](#updating)
- [Pre-releases](#pre-releases)
- [Going back to an earlier version](#going-back-to-an-earlier-version)
- [Uninstalling](#uninstalling)
- [Manual installation](#manual-installation)
- [Common errors](#common-errors)
- [Trust model](#trust-model)
- [Limitations](#limitations)

## Supported systems

| System | Archive | Requirements |
|---|---|---|
| Windows x64 | `x86_64-pc-windows-msvc.zip` | Windows 10 version 1809 (build 17763) or later, or Windows 11. Windows PowerShell 5.1 or PowerShell 7. |
| Linux x64 | `x86_64-unknown-linux-gnu.tar.gz` | glibc 2.35 or newer (Ubuntu 22.04, Debian 12, Fedora 36, RHEL 10 and later). |
| Linux ARM64 | `aarch64-unknown-linux-gnu.tar.gz` | glibc 2.35 or newer, 64-bit userland. |
| macOS, Apple silicon | `aarch64-apple-darwin.tar.gz` | macOS 11 Big Sur or later. |
| macOS, Intel | `x86_64-apple-darwin.tar.gz` | macOS 11 Big Sur or later. |

The installers pick the archive from the system they run on and refuse anything else before downloading:

- Windows on ARM64 and 32-bit Windows have no release yet.
- Linux on other processors (32-bit ARM, RISC-V and so on), a 32-bit userland on a 64-bit processor, and distributions based on musl (Alpine) have no release. Building from source may work there; see [platform support](platform-support.md#building-from-source).
- On a Mac with Apple silicon, an installer started under Rosetta still installs the Apple silicon build.

`install.sh` needs `curl`, `tar`, `gzip` and `sha256sum` (Linux) or `shasum` (macOS), which most systems have. Projects also need [Git](https://git-scm.com/), and each agent is installed with its own installer.

## Quick install

**Windows** (PowerShell):

```powershell
irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 | iex
```

**Linux and macOS**:

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh
```

Then open a new terminal and run:

```sh
agent-bridge
```

The installer prints what it does:

```text
Agent Bridge installer

Platform: Windows x64 (x86_64-pc-windows-msvc)
Version: 0.3.0

Downloading agent-bridge-v0.3.0-x86_64-pc-windows-msvc.zip... OK
Verifying SHA-256 checksum... OK
Installing to C:\Users\you\AppData\Local\AgentBridge\bin... OK
Updating PATH... OK
  Added C:\Users\you\AppData\Local\AgentBridge\bin to your user PATH

Agent Bridge 0.3.0 installed successfully.

Run agent-bridge to get started.
```

It never starts Agent Bridge itself, never asks for administrator rights or `sudo`, and changes nothing outside the install directory, your user `PATH` (Windows) or your shell startup files (Linux and macOS).

What the installer does, in order:

1. Detects the system and processor and refuses an unsupported one.
2. Asks the GitHub API for the latest stable release (drafts and pre-releases are skipped), or for the one you name, and checks that it has an archive for your system and a `SHA256SUMS` file.
3. Stops if the same version is already installed, or a newer one (see [Updating](#updating)).
4. Stops if Agent Bridge is running from the install directory (see [A running Agent Bridge](#a-running-agent-bridge)).
5. Downloads the archive and `SHA256SUMS` of that exact release over HTTPS into a private temporary directory.
6. Computes the SHA-256 of the archive and compares it with its line in `SHA256SUMS`.
7. Lists the archive and refuses absolute paths, `..`, links, special files, or an archive without its `agent-bridge` binary; then extracts only the binary.
8. Runs `agent-bridge --version` from the temporary directory and checks that it reports the expected version.
9. Copies the new binary next to the old one, keeps a backup of the old one, swaps them, and runs `--version` on the installed binary. If that fails the previous binary is put back.
10. Adds the directory to `PATH` if it is not there, removes the temporary files and prints how to start.

## Options

**Linux and macOS**: pass options after `sh -s --`:

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh -s -- --version v0.3.0
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh -s -- --install-dir "$HOME/bin"
```

**Windows**: `irm | iex` cannot pass parameters, so either set environment variables first:

```powershell
$env:AGENT_BRIDGE_INSTALL_VERSION = 'v0.3.0'
irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 | iex
```

or run the downloaded script as a script block with parameters:

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1))) -Version v0.3.0 -InstallDir 'D:\Tools\AgentBridge'
```

| `install.sh` | `install.ps1` | Environment variable | |
|---|---|---|---|
| `--version <version>` | `-Version <version>` | `AGENT_BRIDGE_INSTALL_VERSION` | Install this release, `v0.3.0` or `0.3.0`. Default: the latest stable release. |
| `--install-dir <dir>` | `-InstallDir <dir>` | `AGENT_BRIDGE_INSTALL_DIR` | Install into this absolute directory. |
| `--no-modify-path` | `-NoModifyPath` | `AGENT_BRIDGE_INSTALL_NO_MODIFY_PATH=1` | Leave `PATH` alone and print how to run Agent Bridge. |
| `--allow-downgrade` | `-AllowDowngrade` | `AGENT_BRIDGE_INSTALL_ALLOW_DOWNGRADE=1` | Allow replacing a newer installed version with the older one you asked for. |
| `--non-interactive` | `-NonInteractive` | `AGENT_BRIDGE_INSTALL_NON_INTERACTIVE=1` | Never ask a question; refuse instead. |
| `--verbose` | `-Verbose` | `AGENT_BRIDGE_INSTALL_VERBOSE=1` | Print the requests and checks as they happen. |
| `--help` | `-Help` | | Show the options. |

Every option is checked before anything is downloaded: a version must be a SemVer version, a directory must be an absolute path (on Windows without `;` or `"`), and a flag variable must be `1`, `true`, `0`, `false` or empty. The installers only download from `github.com` and `api.github.com` for the `OmegaMc1331/agent-bridge` repository; no option sets another address.

Exit codes: `0` installed, updated or nothing to do; `1` failed (nothing was changed, or the previous binary was put back); `2` invalid option. Under `irm | iex` the installer cannot exit without closing your PowerShell window, so it sets `$LASTEXITCODE` instead.

## Directories

| | Windows | Linux | macOS |
|---|---|---|---|
| Binary | `%LOCALAPPDATA%\AgentBridge\bin\agent-bridge.exe` | `~/.local/bin/agent-bridge` | `~/.local/bin/agent-bridge` |
| Data | `%LOCALAPPDATA%\AgentBridge` | `$XDG_DATA_HOME/agent-bridge`, by default `~/.local/share/agent-bridge` | `~/Library/Application Support/AgentBridge` |

The data directory, or `AGENT_BRIDGE_HOME` when it is set, holds the database (projects, profiles, sessions, their saved screens, the workspace, saved layouts and preferences), `daemon.json`, the logs and the database backups. The installers and uninstallers never write, move or delete anything in it, never read it, and never run a database upgrade: Agent Bridge upgrades its own database when the new version starts, after copying it (see [migration](migration-v0.2.0.md)).

On Windows the binary lives in a `bin` folder inside the data folder; Agent Bridge only ever touches its own files there, so the two never mix.

While it works, an installer or uninstaller creates and then removes, in the install directory: `.agent-bridge-install.lock` (a lock against two operations on the directory at once), `.agent-bridge-install.journal` (the record of a replacement in progress), the new binary under a temporary name (`.agent-bridge.new.<pid>`, `agent-bridge.exe.new.<id>`) and a backup of the old one (`.agent-bridge.old.<pid>`, `agent-bridge.exe.old.<id>`). [Installer transactions](installer-transactions.md) describes each of them.

## PATH

**Windows.** The installer adds the directory to your *user* `PATH` (`HKEY_CURRENT_USER\Environment`), once, keeping the other entries and the type of the value as they were, and tells running programs that the environment changed. It never touches the system `PATH`. The PowerShell window you installed from can use `agent-bridge` right away; other windows that were already open need to be reopened. It records that it added the entry under `HKEY_CURRENT_USER\Software\AgentBridge\Installer`, so the uninstaller removes only an entry it added. Installers and uninstallers working at the same time take turns on the user `PATH` (a named mutex), so no entry is lost.

**Which `agent-bridge` runs.** After installing, the installer checks which `agent-bridge` your `PATH` finds first. If it is another copy, it prints a note naming both; remove the other copy or put the install directory first. A `PATH` that could not be changed never undoes the installation: the installer prints the line to add yourself.

**Linux and macOS.** A script piped to `sh` runs in a separate process: it cannot change the `PATH` of the terminal you typed the command in. So when the directory is not on your `PATH`, the installer adds one line, marked `# Added by the Agent Bridge installer`, to the startup files of your shell (from `$SHELL`), and prints the command for the current terminal:

| Shell | File | Line |
|---|---|---|
| bash | `~/.bashrc`, and `~/.bash_profile` if it exists or else `~/.profile` | `case ":${PATH}:" in *:'/home/you/.local/bin':*) ;; *) PATH='/home/you/.local/bin':"${PATH}"; export PATH ;; esac # Added by the Agent Bridge installer` |
| zsh | `${ZDOTDIR:-~}/.zshrc` | the same line |
| fish | `~/.config/fish/conf.d/agent-bridge.fish` | `if not contains -- '/home/you/.local/bin' $PATH; set -gx PATH '/home/you/.local/bin' $PATH; end # Added by the Agent Bridge installer` |
| other | `~/.profile` | the same line as bash |

The line is appended at the end of the file (a file that is a symbolic link is written through the link, keeping the file's permissions), never duplicated, and adds the directory only once even when the file is read several times. Installers and uninstallers working on different directories at the same time take turns on the startup files (`~/.agent-bridge-path.lock`), so no line is lost. Nothing is written when the directory is already on `PATH`, or with `--no-modify-path`; in that case the installer prints the command that puts the directory on `PATH` in the current terminal, for you to add to your startup file if you want:

```sh
export PATH='/home/you/.local/bin':"$PATH"    # bash, zsh, sh
set -gx PATH '/home/you/.local/bin' $PATH     # fish
```

## Updating

Run the same command again. The installer compares versions by [SemVer](https://semver.org/):

- **Same version installed**: nothing is downloaded or changed (`Agent Bridge 0.3.0 is already installed.`).
- **Older version installed**: it is replaced (`Agent Bridge updated from 0.2.3 to 0.3.0.`).
- **Newer version installed** than the latest release (a pre-release, for example): nothing is changed.
- **You ask for an older version** with `--version`: the installer says that a newer version is installed and that an older one may not open data a newer one has upgraded, then asks for confirmation. Without a terminal to ask in, or with `--non-interactive`, it refuses unless you also pass `--allow-downgrade`. Your data is not restored to an older state; see [going back to v0.2.x](migration-v0.3.0.md#going-back-to-v02x) for how that works.

An update keeps everything in the data directory, and the installer never opens or migrates the database. Updating from v0.2.x to v0.3.0 replaces the binary only; the first start of v0.3.0 backs up the database, upgrades it to schema 3 and links projects and sessions to their Git working tree ([migration](migration-v0.3.0.md)).

### A running Agent Bridge

The installer does not replace a binary that is in use, and does not stop Agent Bridge for you: stopping it ends every session. When Agent Bridge is running from the install directory, it stops before downloading anything:

```text
error: Agent Bridge is currently running.

Stop your active sessions and run:

  agent-bridge stop

Then run the installer again.
```

It finds a running Agent Bridge in two ways: it asks the installed binary (`agent-bridge status --json`, which reads `daemon.json` from your data directory or `AGENT_BRIDGE_HOME`, so another port is found too), and it looks for a process running the installed binary (`/proc` on Linux, `lsof` on macOS, the process list on Windows), which also finds one started with another `AGENT_BRIDGE_HOME`. If the status cannot be read, the installer refuses rather than guess. Both checks run again just before the binary is replaced. Updating a running Agent Bridge without stopping its sessions is not possible. If Agent Bridge is started during the update itself, see [A running Agent Bridge](installer-transactions.md#a-running-agent-bridge).

### If something fails

Until the new binary is copied into the install directory, a failure changes nothing there. From then on, the replacement is journaled: if the new binary does not start, or the installer fails or is interrupted (`Ctrl+C`), the previous binary is put back and the temporary files are removed. If the installer is killed or the computer stops, the next installer or uninstaller finishes or undoes the interrupted replacement before anything else (`Restored Agent Bridge 0.2.1, left by an interrupted installation.`). When it cannot tell which file is the right one, it changes nothing and points to [manual recovery](installer-transactions.md#manual-recovery).

Only one installer or uninstaller works on a directory at a time; a second one stops with `another installer or uninstaller is working on ...`. A lock left by a killed installer is released by Windows, and taken over on Linux and macOS when its process is provably gone. See [Installer transactions](installer-transactions.md) for the guarantees and their limits.

## Pre-releases

A pre-release, such as `v1.0.0-rc.4`, is installed only when you name it. Without `--version` the installers take the latest stable release, and they never move you from a stable release to a pre-release by themselves. A pre-release is published on GitHub as a pre-release and is never marked as the latest release.

To install one, name it:

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh -s -- --version v1.0.0-rc.4
```

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1))) -Version v1.0.0-rc.4
```

The installer says `Note: v1.0.0-rc.4 is a pre-release.` If the GitHub API's limit of requests without an account is reached, it says so, reads the release from github.com instead, and installs the version you named without that note. Stop Agent Bridge first (`agent-bridge stop`). A release candidate of a version already released, such as v1.0.0-rc.4 once v1.0.0 is out, is older than that version: installing it over v1.0.0 needs `--allow-downgrade`, and running the installer again without `--version` updates it to the latest stable release.

## Going back to an earlier version

Stop Agent Bridge, then name the version and allow the downgrade. For v0.5.1:

```sh
agent-bridge stop
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh -s -- --version v0.5.1 --allow-downgrade
```

```powershell
agent-bridge stop
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1))) -Version v0.5.1 -AllowDowngrade
```

v1.0.1 keeps the database schema of v0.5.0, v0.5.1, the v1.0.0 release candidates and v1.0.0, so these versions open the data v1.0.1 used, as it is: nothing to restore. If you changed **Settings → Terminal → Ctrl+V behavior**, choose *Paste text* again before going back: earlier versions do not know that setting and would start with default preferences. Before going back to v1.0.0-rc.3 or an earlier version, check that `revocations.pending` in the data folder is absent or empty: those versions do not read it ([compatibility policy](compatibility-policy.md#data)). The release workflow checks after each publication that the documented command installs the latest stable release on every system. The upgrades workflow updates each earlier release to the new one, then goes back, on the same data.

## Uninstalling

**Windows**:

```powershell
irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/uninstall.ps1 | iex
```

**Linux and macOS**:

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/uninstall.sh | sh
```

If you installed into another directory, pass it: `| sh -s -- --install-dir "$HOME/bin"`, or `$env:AGENT_BRIDGE_INSTALL_DIR = 'D:\Tools\AgentBridge'` before the PowerShell command (or `-InstallDir` with the script block form).

The uninstaller:

- refuses while Agent Bridge is running from that directory, the same way the installer does, and while an installer works on it;
- finishes or undoes an interrupted update first, so it never removes the backup of a version that is being put back;
- removes the `agent-bridge` binary only if it reports an Agent Bridge version; it lists temporary files it did not create and keeps them;
- removes the `PATH` line it added from your startup files (Linux and macOS), or the user `PATH` entry the installer recorded adding (Windows), and nothing else;
- removes `%LOCALAPPDATA%\AgentBridge\bin` on Windows only when it is the default directory and is empty; it never deletes a directory recursively;
- **keeps your data**: projects, sessions, saved screens, the workspace, layouts, preferences, logs and backups stay in the data directory, and installing again picks them up;
- can be run again: once Agent Bridge is removed, it reports that nothing is installed and succeeds.

To delete your data as well, stop Agent Bridge, uninstall it, and delete the data directory listed under [Directories](#directories) yourself. The Git repositories of your projects are never inside it and are never touched. [Data management](data-management.md) lists what the data directory holds, what else Agent Bridge leaves on your computer, and how to remove deleted data without removing everything.

## Manual installation

1. Download the archive for your system and `SHA256SUMS` from the [release page](https://github.com/OmegaMc1331/agent-bridge/releases/latest).
2. Check the archive:

   ```sh
   sha256sum -c SHA256SUMS --ignore-missing          # Linux
   shasum -a 256 -c SHA256SUMS --ignore-missing      # macOS
   ```

   ```powershell
   (Get-FileHash agent-bridge-v0.3.0-x86_64-pc-windows-msvc.zip -Algorithm SHA256).Hash   # Windows: compare with SHA256SUMS
   ```

3. Extract it and put `agent-bridge` (or `agent-bridge.exe`) in a directory on your `PATH`.

The archives contain one folder, `agent-bridge-<version>-<target>`, with the binary, `README.md`, `LICENSE` and `CHANGELOG.md`.

A browser marks downloaded files: Windows SmartScreen may ask for confirmation on the first run, and macOS quarantines the file (`xattr -d com.apple.quarantine agent-bridge` after checking the checksum). The installers download with `curl` and .NET, which do not add these marks; they do not change any Gatekeeper, SmartScreen or Windows Defender setting, and Defender still scans the file.

## Common errors

| Message | What to do |
|---|---|
| `Agent Bridge is currently running.` | Run `agent-bridge stop` (this ends your sessions), then the installer again. |
| `... is currently running from ... (process N)` | Agent Bridge was started with another `AGENT_BRIDGE_HOME`. Stop it with that variable set, then try again. |
| `could not reach GitHub` / `could not reach api.github.com` | Check your connection. `curl` follows `https_proxy`; PowerShell uses the system proxy settings. |
| `The GitHub API rate limit is reached; reading the release from github.com instead.` | Not an error: the API allows 60 requests an hour per address without an account, and the installer then reads the latest release from github.com. With `--version` it goes straight to the download. |
| `release vX.Y.Z was not found.` | Check the version on the [release page](https://github.com/OmegaMc1331/agent-bridge/releases). |
| `the SHA-256 checksum of ... does not match SHA256SUMS; refusing to install.` | The download is damaged or was altered. Try again later; if it persists, report it. Nothing was installed. |
| `... contains paths outside its folder` / `links or special files` | The archive is not one Agent Bridge publishes. Nothing was extracted. |
| `Agent Bridge needs glibc 2.35 or newer` | Use a newer distribution, or build from source. |
| `... is not writable` | Choose a directory you own with `--install-dir` / `-InstallDir`. The installers never use `sudo` or ask for administrator rights. |
| `... exists but does not report an Agent Bridge version.` | Another program has that name in the install directory. Remove it yourself or choose another directory. |
| `refusing to replace 0.2.2 with the older 0.2.1 without confirmation.` | Add `--allow-downgrade` / `-AllowDowngrade` if you really want the older version. |
| `another installer or uninstaller is working on ...` | Wait for it to finish, then try again. |
| `... was left by an installer or uninstaller that cannot be identified.` | If no installer runs, remove the lock with the command printed. See [stale locks](installer-transactions.md#stale-locks). |
| `an earlier operation in ... was interrupted and cannot be finished automatically` | Nothing was changed. Follow [manual recovery](installer-transactions.md#manual-recovery). |
| `could not move ... aside, it may be in use` | Another program holds `agent-bridge.exe` open (Agent Bridge, an antivirus scan). The previous binary is in place; try again later. |
| Windows: `running scripts is disabled on this system` | Only for `-File`: run `powershell -ExecutionPolicy Bypass -File install.ps1`, which changes the policy for that process only. `irm | iex` is not affected. |

## Trust model

The installers are short, readable scripts with no compiled parts. They download only from GitHub over HTTPS (TLS 1.2 or newer, certificates checked; there is no option to turn that off), refuse a redirect to a plain HTTP address, never run anything they download except the Agent Bridge binary's `--version` and `status --json`, and send nothing anywhere except the GitHub requests.

**What the checksum proves.** `SHA256SUMS` is produced by the release workflow from the archives it built, and published in the same release. Comparing with it proves that the archive is complete and is the one that release lists for your system. It is not an independent signature: someone able to replace the archives of a release could replace `SHA256SUMS` too. The binaries are not code-signed (Windows) or notarized (macOS).

**Provenance.** From v0.2.2, the archives and `SHA256SUMS` also carry a GitHub build provenance attestation. If you have the GitHub CLI, `gh attestation verify <archive> --repo OmegaMc1331/agent-bridge` checks that the file was built by this repository's workflow; see [verifying where an archive was built](installer-transactions.md#verifying-where-an-archive-was-built). The installers do not need it and keep checking SHA-256.

To check before running anything:

```sh
curl -fsSL -o install.sh https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh
less install.sh
sh install.sh
```

```powershell
irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 -OutFile install.ps1
notepad install.ps1
powershell -ExecutionPolicy Bypass -File install.ps1
```

To make sure the script cannot change between the time you read it and the time you run it, use the address of a specific commit instead of `main`:

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/<commit>/install.sh | sh
```

## Limitations

- No Windows on ARM64 build and no musl (Alpine) build.
- Binaries are not signed or notarized, and checksums come from the same release as the archives. Provenance attestations are optional to check and are not signatures.
- An update replaces the binary in several journaled steps, not atomically; see [Installer transactions](installer-transactions.md#limitations).
- Updating requires stopping Agent Bridge and its sessions first.
- The installers do not update Agent Bridge automatically; run the command again to update.
- On Linux and macOS, only one install directory is tracked: if you install into several, uninstall each with `--install-dir`.
