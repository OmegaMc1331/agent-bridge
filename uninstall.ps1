# Agent Bridge uninstaller for Windows.
# https://github.com/OmegaMc1331/agent-bridge (MIT License)
#
#   irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/uninstall.ps1 | iex

[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingWriteHost', '', Justification = 'The uninstaller reports its progress to the person running it.')]
param()

try {
    & {
        [CmdletBinding()]
        param(
            [string]$InstallDir = $env:AGENT_BRIDGE_INSTALL_DIR,
            [switch]$Help
        )

        Set-StrictMode -Version 3.0
        $ErrorActionPreference = 'Stop'

        $TransactionsDoc = 'https://github.com/OmegaMc1331/agent-bridge/blob/main/docs/installer-transactions.md'
        $State = @{
            Program = 'uninstaller'
            RequestedDir = $InstallDir
            Help = $Help.IsPresent
            Dir = $null
            Binary = $null
            Journal = $null
            Recovered = $null
            Lock = $null
            Default = $false
            LineOpen = $false
        }

        function Show-Usage {
            Write-Host @'
Remove Agent Bridge installed by install.ps1. Projects, sessions, settings and
the database are kept.

Usage:
  irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/uninstall.ps1 | iex
  powershell -ExecutionPolicy Bypass -File uninstall.ps1 [options]

Options:
  -InstallDir <dir>   Remove Agent Bridge from this directory (default: %LOCALAPPDATA%\AgentBridge\bin)
  -Help               Show this help

With irm | iex, set AGENT_BRIDGE_INSTALL_DIR to choose the directory.
'@
        }

        function Write-Line([string]$Text = '') {
            Write-Host $Text
        }

        function Write-Step([string]$Text) {
            Write-Host "$Text... " -NoNewline
            $State.LineOpen = $true
        }

        function Complete-Step([string]$Text = 'OK') {
            Write-Host $Text
            $State.LineOpen = $false
        }

        function Exit-WithError([string]$Message, [string[]]$Hint = @(), [int]$Code = 1) {
            $exception = New-Object System.Exception $Message
            $exception.Data['AgentBridgeInstaller'] = $true
            $exception.Data['Hint'] = $Hint
            $exception.Data['Code'] = $Code
            throw $exception
        }

        function Test-InstallerError($ErrorRecord) {
            $ErrorRecord.Exception.Data.Contains('AgentBridgeInstaller')
        }

        function Get-ErrorMessage([Exception]$Exception) {
            while ($Exception.InnerException) {
                $Exception = $Exception.InnerException
            }
            $Exception.Message
        }

        function Test-PathEntry([string]$List, [string]$Dir) {
            $wanted = $Dir.TrimEnd('\')
            foreach ($entry in ($List -split ';')) {
                $expanded = [Environment]::ExpandEnvironmentVariables($entry.Trim()).TrimEnd('\')
                if ($expanded -and [string]::Equals($expanded, $wanted, [StringComparison]::OrdinalIgnoreCase)) {
                    return $true
                }
            }
            $false
        }

        function Resolve-Option {
            $dir = $State.RequestedDir
            $default = $null
            if ($env:LOCALAPPDATA) {
                $default = Join-Path $env:LOCALAPPDATA 'AgentBridge\bin'
            }
            if (-not $dir) {
                if (-not $default) {
                    Exit-WithError 'LOCALAPPDATA is not set; choose a directory with -InstallDir.' -Code 2
                }
                $dir = $default
            }
            if ($dir -notmatch '\A([A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)' -or $dir.Contains(';') -or $dir.Contains('"')) {
                Exit-WithError "-InstallDir must be an absolute path without ';' or quotes, not '$dir'" -Code 2
            }
            try {
                $dir = [IO.Path]::GetFullPath($dir)
            } catch {
                Exit-WithError "-InstallDir '$dir' is not a valid path: $(Get-ErrorMessage $_.Exception)" -Code 2
            }
            if ($dir.Length -gt 3) {
                $dir = $dir.TrimEnd('\')
            }
            $State.Dir = $dir
            $State.Binary = Join-Path $dir 'agent-bridge.exe'
            $State.Journal = Join-Path $dir '.agent-bridge-install.journal'
            $State.Default = $default -and (Test-PathEntry $default $dir)
        }

        function Invoke-Binary([string]$Path, [string]$Arguments) {
            $info = New-Object Diagnostics.ProcessStartInfo
            $info.FileName = $Path
            $info.Arguments = $Arguments
            $info.UseShellExecute = $false
            $info.RedirectStandardOutput = $true
            $info.RedirectStandardError = $true
            $info.CreateNoWindow = $true
            try {
                $process = [Diagnostics.Process]::Start($info)
            } catch {
                return [pscustomobject]@{ Code = -1; Output = ''; Error = (Get-ErrorMessage $_.Exception) }
            }
            $stdout = $process.StandardOutput.ReadToEndAsync()
            $stderr = $process.StandardError.ReadToEndAsync()
            $deadline = [DateTime]::UtcNow.AddSeconds(60)
            while (-not $process.WaitForExit(200)) {
                if ([DateTime]::UtcNow -ge $deadline) {
                    return [pscustomobject]@{ Code = -1; Output = ''; Error = 'it did not finish within 60 seconds' }
                }
            }
            $process.WaitForExit()
            [pscustomobject]@{ Code = $process.ExitCode; Output = $stdout.Result.Trim(); Error = $stderr.Result.Trim() }
        }

        function Get-FileSha256([string]$Path) {
            if (-not $Path -or -not (Test-Path -LiteralPath $Path -PathType Leaf)) {
                return ''
            }
            try {
                (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
            } catch {
                ''
            }
        }

        function Test-Link([string]$Path) {
            $item = Get-Item -LiteralPath $Path -Force
            $item.PSIsContainer -or [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
        }

        function Invoke-WithRetry([scriptblock]$Action) {
            for ($attempt = 1; ; $attempt++) {
                try {
                    & $Action
                    return
                } catch {
                    if ($attempt -ge 10) {
                        throw
                    }
                    Start-Sleep -Milliseconds 200
                }
            }
        }

        function Lock-InstallDir {
            $path = Join-Path $State.Dir '.agent-bridge-install.lock'
            if ((Test-Path -LiteralPath $path) -and (Test-Link $path)) {
                Exit-WithError "$path is not a file; remove it and try again."
            }
            for ($attempt = 1; ; $attempt++) {
                try {
                    $State.Lock = New-Object IO.FileStream -ArgumentList $path, ([IO.FileMode]::OpenOrCreate), ([IO.FileAccess]::ReadWrite), ([IO.FileShare]::None), 1, ([IO.FileOptions]::DeleteOnClose)
                    return
                } catch {
                    $inner = $_.Exception
                    while ($inner.InnerException) { $inner = $inner.InnerException }
                    if ($inner -is [UnauthorizedAccessException] -and $attempt -lt 5) {
                        Start-Sleep -Milliseconds 200
                        continue
                    }
                    if ($inner -is [UnauthorizedAccessException]) {
                        Exit-WithError "$($State.Dir) is not writable." @(
                            "Choose a directory you can write to with -InstallDir; the $($State.Program) does not need administrator rights.")
                    }
                    Exit-WithError "another installer or uninstaller is working on $($State.Dir)." @('Wait for it to finish, then try again.')
                }
            }
        }

        function Unlock-InstallDir {
            if ($State.Lock) {
                $State.Lock.Dispose()
                $State.Lock = $null
            }
        }

        function Read-Journal {
            if (Test-Link $State.Journal) {
                return $null
            }
            $values = @{}
            foreach ($line in [IO.File]::ReadAllLines($State.Journal)) {
                $at = $line.IndexOf('=')
                if ($at -gt 0 -and -not $values.ContainsKey($line.Substring(0, $at))) {
                    $values[$line.Substring(0, $at)] = $line.Substring($at + 1)
                }
            }
            $hash = '\A[0-9a-f]{64}\z'
            if ($values['agent-bridge-install-journal'] -cne '1' -or $values['phase'] -cnotmatch '\A(prepared|committed)\z' -or
                $values['target_sha256'] -cnotmatch $hash -or $values['staged'] -cnotmatch '\Aagent-bridge\.exe\.new\.[0-9a-f]+\z') {
                return $null
            }
            if ($values['previous'] -ceq 'none') {
                if ($values['previous_sha256'] -or $values['backup']) {
                    return $null
                }
            } elseif ($values['previous_sha256'] -cnotmatch $hash -or $values['backup'] -cnotmatch '\Aagent-bridge\.exe\.old\.[0-9a-f]+\z') {
                return $null
            }
            $values
        }

        function Restore-LegacyBackup {
            $legacy = Join-Path $State.Dir 'agent-bridge.exe.old'
            if ((Test-Path -LiteralPath $State.Binary) -or -not (Test-Path -LiteralPath $legacy -PathType Leaf) -or (Test-Link $legacy)) {
                return
            }
            $result = Invoke-Binary $legacy '--version'
            if ($result.Code -eq 0 -and $result.Output -cmatch '\Aagent-bridge (\S+)\z') {
                $reported = $Matches[1]
                [IO.File]::Move($legacy, $State.Binary)
                $State.Recovered = $reported
            }
        }

        function Remove-Leftover([string]$Path) {
            if ($Path -and (Test-Path -LiteralPath $Path)) {
                try {
                    Invoke-WithRetry { [IO.File]::Delete($Path) }
                } catch {
                    Write-Line "Note: $Path could not be removed and was kept: $(Get-ErrorMessage $_.Exception)"
                }
            }
        }

        function Close-Journal([string[]]$Paths) {
            $kept = $false
            foreach ($path in $Paths) {
                Remove-Leftover $path
                if ($path -and (Test-Path -LiteralPath $path)) {
                    $kept = $true
                }
            }
            if (-not $kept) {
                Remove-Leftover $State.Journal
            }
        }

        function Repair-Transaction {
            $State.Recovered = $null
            Remove-Leftover "$($State.Journal).tmp"
            if (-not (Test-Path -LiteralPath $State.Journal)) {
                Restore-LegacyBackup
                return $null
            }
            $journal = Read-Journal
            if (-not $journal) {
                return "$($State.Journal) is damaged."
            }
            $binary = $State.Binary
            $staged = Join-Path $State.Dir $journal['staged']
            $backup = if ($journal['backup']) { Join-Path $State.Dir $journal['backup'] } else { $null }
            $current = ''
            if (Test-Path -LiteralPath $binary) {
                $current = if (Test-Link $binary) { 'unknown' } else { Get-FileSha256 $binary }
            }
            try {
                if ($journal['phase'] -ceq 'committed') {
                    if ($current -cne $journal['target_sha256']) {
                        return "$binary is not the version that was being installed."
                    }
                } elseif ($journal['previous'] -ceq 'none') {
                    if ($current -ceq $journal['target_sha256']) {
                        Invoke-WithRetry { [IO.File]::Delete($binary) }
                    } elseif ($current) {
                        return "$binary is not the version that was being installed."
                    }
                } elseif ($current -cne $journal['previous_sha256']) {
                    if ((Get-FileSha256 $backup) -cne $journal['previous_sha256'] -or ($current -and $current -cne $journal['target_sha256'])) {
                        return "neither $binary nor $backup is the version installed before ($($journal['previous']))."
                    }
                    if ($current) {
                        Invoke-WithRetry { [IO.File]::Delete($binary) }
                    }
                    Invoke-WithRetry { [IO.File]::Move($backup, $binary) }
                    $State.Recovered = $journal['previous']
                }
            } catch {
                return "could not put $binary back: $(Get-ErrorMessage $_.Exception)"
            }
            Close-Journal @($staged, $backup)
            $null
        }

        function Repair-InstallDir {
            $problem = Repair-Transaction
            if ($problem) {
                Exit-WithError "an earlier operation in $($State.Dir) was interrupted and cannot be finished automatically: $problem" @(
                    "Nothing was changed. See $TransactionsDoc#manual-recovery")
            }
            if ($State.Recovered) {
                Write-Line "Restored Agent Bridge $($State.Recovered), left by an interrupted installation."
            }
        }

        function Get-StopCommand {
            if (Test-PathEntry $env:Path $State.Dir) {
                return 'agent-bridge stop'
            }
            "& '$($State.Binary)' stop"
        }

        function Test-InUse([string]$Path) {
            for ($attempt = 1; $attempt -le 5; $attempt++) {
                try {
                    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
                    $stream.Dispose()
                    return $false
                } catch {
                    $inner = $_.Exception
                    while ($inner.InnerException) { $inner = $inner.InnerException }
                    if ($inner -is [IO.FileNotFoundException] -or -not ($inner -is [IO.IOException])) {
                        return $false
                    }
                    Start-Sleep -Milliseconds 200
                }
            }
            $true
        }

        function Assert-NotRunning {
            $binary = $State.Binary
            if (-not (Test-Path -LiteralPath $binary -PathType Leaf)) {
                return
            }
            $stop = Get-StopCommand
            $status = Invoke-Binary $binary 'status --json'
            if ($status.Output -match '"running"\s*:\s*true') {
                Exit-WithError 'Agent Bridge is currently running.' @(
                    '', 'Stop your active sessions and run:', '', "  $stop", '', "Then run the $($State.Program) again.")
            }
            if ($status.Output -notmatch '"running"\s*:\s*false') {
                Exit-WithError "could not tell whether Agent Bridge is running: '$binary status' failed." @(
                    "If it is running, stop it with '$stop', then run the $($State.Program) again.")
            }
            $full = [IO.Path]::GetFullPath($binary)
            $process = Get-Process -Name 'agent-bridge' -ErrorAction SilentlyContinue |
                Where-Object { $_.Path -and [string]::Equals([IO.Path]::GetFullPath($_.Path), $full, [StringComparison]::OrdinalIgnoreCase) } |
                Select-Object -First 1
            if ($process) {
                Exit-WithError "Agent Bridge is currently running from $binary (process $($process.Id))." @(
                    '', "Stop your active sessions and run '$stop' with the AGENT_BRIDGE_HOME it was",
                    "started with, then run the $($State.Program) again.")
            }
            if (Test-InUse $binary) {
                Exit-WithError "$binary is in use by another program." @(
                    "If Agent Bridge is running, stop your active sessions and run '$stop'.",
                    "Otherwise close the program that uses it, then run the $($State.Program) again.")
            }
        }

        function Enter-PathLock {
            $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
            $mutex = New-Object Threading.Mutex -ArgumentList $false, "Global\AgentBridgeInstaller-Path-$sid"
            try {
                if (-not $mutex.WaitOne(30000)) {
                    $mutex.Dispose()
                    return $null
                }
            } catch {
                $inner = $_.Exception
                while ($inner.InnerException) { $inner = $inner.InnerException }
                if (-not ($inner -is [Threading.AbandonedMutexException])) {
                    $mutex.Dispose()
                    return $null
                }
            }
            $mutex
        }

        function Exit-PathLock($Mutex) {
            $Mutex.ReleaseMutex()
            $Mutex.Dispose()
        }

        function Send-EnvironmentChange {
            try {
                if (-not ('AgentBridgeInstaller.Native' -as [type])) {
                    Add-Type -Namespace AgentBridgeInstaller -Name Native -MemberDefinition '[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'
                }
                $native = 'AgentBridgeInstaller.Native' -as [type]
                $result = [UIntPtr]::Zero
                [void]$native::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
            } catch {
                Write-Verbose "could not announce the PATH change: $($_.Exception.Message)"
            }
        }

        function Uninstall-Binary {
            $binary = $State.Binary
            $item = Get-Item -LiteralPath $binary -Force
            if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                Exit-WithError "$binary is not a regular file; not removing it."
            }
            $result = Invoke-Binary $binary '--version'
            if ($result.Code -ne 0 -or $result.Output -cnotmatch '\Aagent-bridge (\S+)\z') {
                Exit-WithError "$binary does not report an Agent Bridge version; not removing it."
            }
            $version = $Matches[1]
            Assert-NotRunning
            Write-Step "Removing $binary"
            try {
                Invoke-WithRetry { [IO.File]::Delete($binary) }
            } catch {
                Exit-WithError "could not remove ${binary}: $(Get-ErrorMessage $_.Exception)"
            }
            Complete-Step
            $version
        }

        function Write-Leftover {
            $patterns = @('agent-bridge.exe.new', 'agent-bridge.exe.old', 'agent-bridge.exe.new.*', 'agent-bridge.exe.old.*')
            foreach ($leftover in @(Get-ChildItem -LiteralPath $State.Dir -Force -File | Where-Object {
                        $name = $_.Name
                        @($patterns | Where-Object { $name -like $_ }).Count -gt 0
                    })) {
                Write-Line "Note: $($leftover.FullName) was left by an earlier installation and was kept; delete it if you do not need it."
            }
        }

        function Unregister-PathEntry {
            $dir = $State.Dir
            $receipt = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\AgentBridge\Installer', $true)
            if (-not $receipt) {
                return $false
            }
            try {
                $entries = @($receipt.GetValue('PathEntries', [string[]]@()))
                $ours = @($entries | Where-Object { Test-PathEntry $_ $dir })
                if ($ours.Count -eq 0) {
                    return $false
                }
                $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
                if ($key -and ($key.GetValueNames() -contains 'Path')) {
                    try {
                        $current = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
                        $kind = $key.GetValueKind('Path')
                        $kept = @($current -split ';' | Where-Object { -not (Test-PathEntry $_ $dir) })
                        $updated = $kept -join ';'
                        if ($updated -ne $current) {
                            $key.SetValue('Path', $updated, $kind)
                        }
                    } finally {
                        $key.Close()
                    }
                }
                $remaining = @($entries | Where-Object { -not (Test-PathEntry $_ $dir) })
                if ($remaining.Count -gt 0) {
                    $receipt.SetValue('PathEntries', [string[]]$remaining, [Microsoft.Win32.RegistryValueKind]::MultiString)
                } else {
                    $receipt.DeleteValue('PathEntries', $false)
                }
            } finally {
                $receipt.Close()
            }
            foreach ($name in @('Software\AgentBridge\Installer', 'Software\AgentBridge')) {
                $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($name)
                if ($key) {
                    $empty = $key.ValueCount -eq 0 -and $key.SubKeyCount -eq 0
                    $key.Close()
                    if ($empty) {
                        [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKey($name, $false)
                    }
                }
            }
            $env:Path = (@($env:Path -split ';' | Where-Object { -not (Test-PathEntry $_ $dir) })) -join ';'
            Send-EnvironmentChange
            $true
        }

        function Invoke-PathCleanup {
            $mutex = Enter-PathLock
            if (-not $mutex) {
                Write-Line 'Note: another installer or uninstaller kept the user PATH busy; it was not changed.'
                Write-Line "Remove $($State.Dir) from your user PATH yourself if it is there."
                return
            }
            try {
                if (Unregister-PathEntry) {
                    Write-Line "  Removed $($State.Dir) from your user PATH"
                }
            } catch {
                Write-Line "Note: the user PATH could not be updated: $(Get-ErrorMessage $_.Exception)"
                Write-Line "Remove $($State.Dir) from your user PATH yourself if it is there."
            } finally {
                Exit-PathLock $mutex
            }
        }

        function Get-DataDir {
            if ($env:AGENT_BRIDGE_HOME) {
                return $env:AGENT_BRIDGE_HOME
            }
            Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AgentBridge'
        }

        function Remove-EmptyDefaultDir {
            if (-not $State.Default -or -not (Test-Path -LiteralPath $State.Dir -PathType Container)) {
                return
            }
            try {
                [IO.Directory]::Delete($State.Dir, $false)
            } catch {
                Write-Verbose "kept $($State.Dir): $($_.Exception.Message)"
            }
        }

        function Uninstall-AgentBridge {
            if ($State.Help) {
                Show-Usage
                return
            }
            Resolve-Option
            Write-Line 'Agent Bridge uninstaller'
            Write-Line ''
            $version = $null
            if (Test-Path -LiteralPath $State.Dir -PathType Container) {
                Lock-InstallDir
                Repair-InstallDir
            }
            if (Test-Path -LiteralPath $State.Binary) {
                $version = Uninstall-Binary
            } else {
                Write-Line "Agent Bridge is not installed in $($State.Dir)."
                $other = Get-Command 'agent-bridge' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($other) {
                    Write-Line "An agent-bridge is still at $($other.Path); to remove it, run the uninstaller with -InstallDir '$(Split-Path -Parent $other.Path)'."
                }
            }
            if ($State.Lock) {
                Write-Leftover
            }
            Invoke-PathCleanup
            Unlock-InstallDir
            Remove-EmptyDefaultDir
            Write-Line ''
            if ($version) {
                Write-Line "Agent Bridge $version was uninstalled."
                Write-Line ''
            }
            Write-Line "Projects, sessions, settings and the database are kept in $(Get-DataDir)."
            Write-Line 'Delete that folder yourself if you no longer need them.'
        }

        $code = 0
        $settled = $false
        try {
            Uninstall-AgentBridge
            $settled = $true
        } catch {
            $settled = $true
            if ($State.LineOpen) {
                Write-Host 'failed'
                $State.LineOpen = $false
            }
            if (Test-InstallerError $_) {
                Write-Host "error: $($_.Exception.Message)" -ForegroundColor Red
                foreach ($line in $_.Exception.Data['Hint']) {
                    Write-Host $line
                }
                $code = $_.Exception.Data['Code']
            } else {
                Write-Host "error: $(Get-ErrorMessage $_.Exception)" -ForegroundColor Red
                $code = 1
            }
        } finally {
            Unlock-InstallDir
            if (-not $settled) {
                if ($State.LineOpen) {
                    Write-Host 'interrupted'
                    $State.LineOpen = $false
                }
                $global:LASTEXITCODE = 130
                if ($PSCommandPath) {
                    $script:AgentBridgeInterrupted = $true
                }
            }
        }
        if ($PSCommandPath) {
            exit $code
        }
        $global:LASTEXITCODE = $code
    } @args
} catch [System.Management.Automation.ParameterBindingException] {
    Write-Host "error: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'Run the uninstaller with -Help to see the options.'
    if ($PSCommandPath) {
        exit 2
    }
    $global:LASTEXITCODE = 2
} finally {
    if ($PSCommandPath -and $script:AgentBridgeInterrupted) {
        exit 130
    }
}
