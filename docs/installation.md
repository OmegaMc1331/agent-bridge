# Installation

Agent Bridge is one native binary with the web interface built in. The installer downloads the latest stable release from [GitHub Releases](https://github.com/OmegaMc1331/agent-bridge/releases), checks it, and puts `agent-bridge` on your `PATH`. It needs no administrator rights, no Rust and no Node.js, and it does not start anything.

- [Supported systems](#supported-systems)
- [Quick install](#quick-install)
- [Options](#options)
- [Updating](#updating)
- [Going back to an earlier version](#going-back-to-an-earlier-version)
- [Uninstalling](#uninstalling)
- [Manual installation](#manual-installation)
- [Common errors](#common-errors)
- [Directories](#directories) and [PATH](#path)
- [Trust model](#trust-model)

<a id="requirements"></a>
## Supported systems

| System | Requirements | Archive |
|---|---|---|
| Windows x64 | Windows 10 version 1809 or later, or Windows 11; PowerShell 5.1 or 7 | `x86_64-pc-windows-msvc.zip` |
| Linux x64 | glibc 2.35 or later (Ubuntu 22.04, Debian 12, Fedora 36, RHEL 10) | `x86_64-unknown-linux-gnu.tar.gz` |
| Linux ARM64 | glibc 2.35 or later, 64-bit userland | `aarch64-unknown-linux-gnu.tar.gz` |
| macOS, Apple silicon | macOS 11 or later | `aarch64-apple-darwin.tar.gz` |
| macOS, Intel | macOS 11 or later | `x86_64-apple-darwin.tar.gz` |

There is no release for Windows on ARM64, 32-bit systems, other processors or musl distributions such as Alpine. The installer refuses them before downloading anything. [Building from source](platform-support.md#building-from-source) may work there.

You also need [Git](https://git-scm.com/) 2.36 or later for projects and working trees, and the agents you want to use, each installed with its own installer. On Linux and macOS, the installer itself uses `curl`, `tar`, `gzip` and `sha256sum` or `shasum`.

## Quick install

**Windows**, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 | iex
```

**Linux and macOS**:

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh
```

Open a new terminal, then run `agent-bridge`. [Getting started](getting-started.md) continues from there.

The installer compares the archive with the SHA-256 checksum of the same release, runs `agent-bridge --version` on the new binary before and after putting it in place, and puts the previous binary back if that fails. To read the script first, see [trust model](#trust-model).

## Options

On Linux and macOS, pass options after `sh -s --`. On Windows, `irm | iex` takes no parameters, so run the script as a block:

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh -s -- --install-dir "$HOME/bin"
```

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1))) -InstallDir 'D:\Tools\AgentBridge'
```

| `install.sh` | `install.ps1` | Environment variable | |
|---|---|---|---|
| `--version <version>` | `-Version <version>` | `AGENT_BRIDGE_INSTALL_VERSION` | Install this release, such as `v1.0.1`. Default: the latest stable release. |
| `--install-dir <dir>` | `-InstallDir <dir>` | `AGENT_BRIDGE_INSTALL_DIR` | Install into this absolute directory. |
| `--no-modify-path` | `-NoModifyPath` | `AGENT_BRIDGE_INSTALL_NO_MODIFY_PATH=1` | Leave `PATH` alone and print how to run Agent Bridge. |
| `--allow-downgrade` | `-AllowDowngrade` | `AGENT_BRIDGE_INSTALL_ALLOW_DOWNGRADE=1` | Allow an older version to replace a newer one. |
| `--non-interactive` | `-NonInteractive` | `AGENT_BRIDGE_INSTALL_NON_INTERACTIVE=1` | Never ask a question; refuse instead. |
| `--verbose` | `-Verbose` | `AGENT_BRIDGE_INSTALL_VERBOSE=1` | Print the requests and checks. |
| `--help` | `-Help` | | Show the options. |

Exit codes: `0` installed, updated or nothing to do; `1` failed, with the previous binary in place; `2` invalid option. Under `irm | iex` the code is in `$LASTEXITCODE`.

### Pre-releases

A pre-release, such as `v1.0.0-rc.4`, is installed only when you name it with `--version` (`-Version`). It counts as older than the stable release of the same number, so installing it over that release also needs `--allow-downgrade`. The installer never moves you from a stable release to a pre-release.

## Updating

1. Stop Agent Bridge. This ends your sessions; their last screens are kept.

   ```sh
   agent-bridge stop
   ```

2. Run the [installation command](#quick-install) again.

Projects, profiles, sessions, the workspace and your settings are kept. Nothing changes if the latest version is already installed. There is no automatic update.

### Upgrading from an earlier version

The steps are the same from every version. This is what you may notice; the changes of the rows above also apply.

| From | What changes |
|---|---|
| v1.0.0, v1.0.0-rc.4 | On Windows and Linux, `Ctrl+V` in a terminal pastes text instead of reaching the program. To send it to the program, see [copy and paste](keyboard-shortcuts.md#copy-and-paste). |
| v1.0.0-rc.3, rc.2 | Revoking a token takes effect at once and survives a restart. While another program locks the database, a request that must write answers `503 storage_busy`. |
| v1.0.0-rc.1, v0.5.1 | The [Antigravity](agent-profiles.md#antigravity) profile is added once. A window that stops responding for 30 seconds gives control of its terminals to a window on screen. |
| v0.5.0 | A program that reads events or notifications with a token limited to some projects must ask for [version 1.1](integration-api.md#version-11) of the integration API. |
| v0.4.0 and earlier | The first start copies the database (`agent-bridge.db.schema-<n>.<time>.backup`), then upgrades it to schema 5. See the notes for [v0.4.0](migration-v0.5.0.md), [v0.3.0](migration-v0.4.0.md), [v0.2.x](migration-v0.3.0.md) and [v0.1.0](migration-v0.2.0.md). |

### A running Agent Bridge

The installer never replaces a binary in use and never stops your sessions for you. If Agent Bridge runs from the install directory, it stops before downloading anything and asks you to run `agent-bridge stop`. It also finds one started with another port or another `AGENT_BRIDGE_HOME`.

### If something fails

A failed or interrupted update puts the previous binary back. If the installer is killed or the computer stops, the next installer or uninstaller finishes or undoes the replacement first. When it cannot tell which file is right, it changes nothing and points to [manual recovery](installer-transactions.md#manual-recovery).

## Going back to an earlier version

Stop Agent Bridge, then name the version and allow the downgrade:

```sh
agent-bridge stop
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh -s -- --version v1.0.0 --allow-downgrade
```

```powershell
agent-bridge stop
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1))) -Version v1.0.0 -AllowDowngrade
```

v0.5.0 and later open the data of v1.0.1 as it is, with nothing to restore. Check two things first:

- **Ctrl+V behavior.** If you chose *Send to terminal* in **Settings → Terminal**, choose *Paste text* again. Versions before v1.0.1 do not know this setting and would start with default preferences.
- **Pending revocations.** Before going back to v1.0.0-rc.3 or earlier, check that `revocations.pending` in the data folder is absent or empty. Those versions do not read it, so a token you revoked could work again ([compatibility policy](compatibility-policy.md#data)).

v0.4.0 and earlier cannot open this data. Restore the backup made by the upgrade, as the [migration notes](migration-v0.5.0.md) describe.

## Uninstalling

Stop Agent Bridge, then run:

```powershell
irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/uninstall.ps1 | iex   # Windows
```

```sh
curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/uninstall.sh | sh   # Linux and macOS
```

If you installed into another directory, name it: `| sh -s -- --install-dir "$HOME/bin"`, or set `$env:AGENT_BRIDGE_INSTALL_DIR` before the PowerShell command.

This removes the binary and the `PATH` entry the installer added. **Your data is kept**, and installing again picks it up. To delete it as well, delete the [data directory](#directories) yourself. Your Git repositories are never inside it. [Data management](data-management.md) lists everything Agent Bridge stores.

## Manual installation

1. Download the archive for your system and `SHA256SUMS` from the [latest release](https://github.com/OmegaMc1331/agent-bridge/releases/latest).
2. Check the archive:

   ```sh
   sha256sum -c SHA256SUMS --ignore-missing          # Linux
   shasum -a 256 -c SHA256SUMS --ignore-missing      # macOS
   ```

   ```powershell
   (Get-FileHash agent-bridge-v1.0.1-x86_64-pc-windows-msvc.zip -Algorithm SHA256).Hash   # Windows: compare with SHA256SUMS
   ```

3. Extract it and put `agent-bridge` (or `agent-bridge.exe`) in a directory on your `PATH`.

The binaries are not signed or notarized. For a file downloaded with a browser, Windows SmartScreen may ask for confirmation on the first run, and macOS quarantines it: run `xattr -d com.apple.quarantine agent-bridge` once you have checked the checksum. Files downloaded by the installer do not carry these marks.

## Common errors

| Message | What to do |
|---|---|
| `Agent Bridge is currently running.` | Run `agent-bridge stop`, which ends your sessions, then the installer again. |
| `... is currently running from ... (process N)` | Agent Bridge was started with another `AGENT_BRIDGE_HOME`. Stop it with that variable set, then try again. |
| `could not reach GitHub` or `api.github.com` | Check your connection. `curl` follows `https_proxy`; PowerShell uses the system's proxy settings. |
| `The GitHub API rate limit is reached; ...` | Not an error. The installer reads the release from github.com instead. |
| `release vX.Y.Z was not found.` | Check the version on the [release page](https://github.com/OmegaMc1331/agent-bridge/releases). |
| `the SHA-256 checksum of ... does not match` | The download is damaged or was altered. Nothing was installed. Try again later, and report it if it persists. |
| `... contains paths outside its folder` or `links or special files` | The archive is not one Agent Bridge publishes. Nothing was extracted. |
| `Agent Bridge needs glibc 2.35 or newer` | Use a newer distribution, or build from source. |
| `... is not writable` | Choose a directory you own with `--install-dir` (`-InstallDir`). |
| `... exists but does not report an Agent Bridge version.` | Another program has that name in the install directory. Remove it, or choose another directory. |
| `refusing to replace ... with the older ...` | Add `--allow-downgrade` (`-AllowDowngrade`) if you want the older version. |
| `another installer or uninstaller is working on ...` | Wait for it to finish, then try again. |
| `... was left by an installer or uninstaller that cannot be identified.` | If no installer runs, remove the lock with the command printed ([stale locks](installer-transactions.md#stale-locks)). |
| `an earlier operation in ... was interrupted and cannot be finished automatically` | Nothing was changed. Follow [manual recovery](installer-transactions.md#manual-recovery). |
| `could not move ... aside, it may be in use` | Another program, such as an antivirus, holds `agent-bridge.exe` open. The previous binary is in place; try again later. |
| `running scripts is disabled on this system` | Only when you run a downloaded script with `-File`: use `powershell -ExecutionPolicy Bypass -File install.ps1`. |

## Directories

| | Windows | Linux | macOS |
|---|---|---|---|
| Binary | `%LOCALAPPDATA%\AgentBridge\bin` | `~/.local/bin` | `~/.local/bin` |
| Data | `%LOCALAPPDATA%\AgentBridge` | `$XDG_DATA_HOME/agent-bridge`, by default `~/.local/share/agent-bridge` | `~/Library/Application Support/AgentBridge` |

`AGENT_BRIDGE_HOME` names another data directory. It holds the database, `daemon.json`, the logs and the database backups. The installer and uninstaller never read or change your data; Agent Bridge upgrades its own database when a new version starts.

## PATH

**Windows.** The installer adds its directory to your *user* `PATH`, never to the system one. Terminals that were already open must be reopened.

**Linux and macOS.** The installer appends one line, marked `# Added by the Agent Bridge installer`, to the startup files of your shell, and prints the command for the terminal you are in:

| Shell | File |
|---|---|
| bash | `~/.bashrc`, and `~/.bash_profile` if it exists or else `~/.profile` |
| zsh | `${ZDOTDIR:-~}/.zshrc` |
| fish | `~/.config/fish/conf.d/agent-bridge.fish` |
| other | `~/.profile` |

If your `PATH` finds another copy of `agent-bridge` first, the installer names both. Remove the other copy, or put the install directory first.

## Trust model

The installers are readable scripts. They download only from GitHub over HTTPS, and run nothing they download except Agent Bridge itself, for its version and status.

- **Checksum.** It proves that the archive is the complete file its release lists. It is not an independent signature: someone able to replace an archive could replace `SHA256SUMS` too.
- **Provenance.** With the GitHub CLI, `gh attestation verify <archive> --repo OmegaMc1331/agent-bridge` checks that this repository's release workflow built the file. The installers do not check it.
- **Signature.** There is none: the binaries are not code-signed for Windows or notarized for macOS.

To read the script before running it:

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

To be sure the script cannot change between reading and running it, put a commit hash in place of `main` in the address.

## Limitations

- An update replaces the binary in several recoverable steps, not atomically. [Installer transactions](installer-transactions.md) describes the steps, their guarantees and their limits.
- On Linux and macOS, if you installed into several directories, uninstall each one with `--install-dir`.
