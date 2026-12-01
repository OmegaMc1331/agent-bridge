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

        $State = @{
            RequestedDir = $InstallDir
            Help = $Help.IsPresent
            Dir = $null
            Binary = $null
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

        function Exit-Uninstaller([string]$Message, [string[]]$Hint = @(), [int]$Code = 1) {
            $exception = New-Object System.Exception $Message
            $exception.Data['AgentBridgeInstaller'] = $true
            $exception.Data['Hint'] = $Hint
            $exception.Data['Code'] = $Code
            throw $exception
        }

        function Get-ErrorMessage([Exception]$Exception) {
            while ($Exception.InnerException) {
                $Exception = $Exception.InnerException
            }
            $Exception.Message
        }

        function Test-SamePath([string]$Left, [string]$Right) {
            $a = [Environment]::ExpandEnvironmentVariables($Left.Trim()).TrimEnd('\')
            $b = [Environment]::ExpandEnvironmentVariables($Right.Trim()).TrimEnd('\')
            $a -and [string]::Equals($a, $b, [StringComparison]::OrdinalIgnoreCase)
        }

        function Resolve-Option {
            $dir = $State.RequestedDir
            $default = $null
            if ($env:LOCALAPPDATA) {
                $default = Join-Path $env:LOCALAPPDATA 'AgentBridge\bin'
            }
            if (-not $dir) {
                if (-not $default) {
                    Exit-Uninstaller 'LOCALAPPDATA is not set; choose a directory with -InstallDir.' -Code 2
                }
                $dir = $default
            }
            if ($dir -notmatch '\A([A-Za-z]:\\|\\\\[^\\]+\\[^\\]+)' -or $dir.Contains(';') -or $dir.Contains('"')) {
                Exit-Uninstaller "-InstallDir must be an absolute path without ';' or quotes, not '$dir'" -Code 2
            }
            try {
                $dir = [IO.Path]::GetFullPath($dir)
            } catch {
                Exit-Uninstaller "-InstallDir '$dir' is not a valid path: $(Get-ErrorMessage $_.Exception)" -Code 2
            }
            if ($dir.Length -gt 3) {
                $dir = $dir.TrimEnd('\')
            }
            $State.Dir = $dir
            $State.Binary = Join-Path $dir 'agent-bridge.exe'
            $State.Default = $default -and (Test-SamePath $dir $default)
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
                return [pscustomobject]@{ Code = -1; Output = '' }
            }
            $stdout = $process.StandardOutput.ReadToEndAsync()
            $null = $process.StandardError.ReadToEndAsync()
            if (-not $process.WaitForExit(60000)) {
                return [pscustomobject]@{ Code = -1; Output = '' }
            }
            $process.WaitForExit()
            [pscustomobject]@{ Code = $process.ExitCode; Output = $stdout.Result.Trim() }
        }

        function Get-StopCommand {
            foreach ($entry in ($env:Path -split ';')) {
                if (Test-SamePath $entry $State.Dir) {
                    return 'agent-bridge stop'
                }
            }
            "& '$($State.Binary)' stop"
        }

        function Assert-NotRunning {
            $binary = $State.Binary
            $stop = Get-StopCommand
            $status = Invoke-Binary $binary 'status --json'
            if ($status.Output -match '"running"\s*:\s*true') {
                Exit-Uninstaller 'Agent Bridge is currently running.' @(
                    '', 'Stop your active sessions and run:', '', "  $stop", '', 'Then run the uninstaller again.')
            }
            if ($status.Output -notmatch '"running"\s*:\s*false') {
                Exit-Uninstaller "could not tell whether Agent Bridge is running: '$binary status' failed." @(
                    "If it is running, stop it with '$stop', then run the uninstaller again.")
            }
            $full = [IO.Path]::GetFullPath($binary)
            $process = Get-Process -Name 'agent-bridge' -ErrorAction SilentlyContinue |
                Where-Object { $_.Path -and [string]::Equals([IO.Path]::GetFullPath($_.Path), $full, [StringComparison]::OrdinalIgnoreCase) } |
                Select-Object -First 1
            if ($process) {
                Exit-Uninstaller "Agent Bridge is currently running from $binary (process $($process.Id))." @(
                    '', "Stop your active sessions and run '$stop' with the AGENT_BRIDGE_HOME it was",
                    'started with, then run the uninstaller again.')
            }
        }

        function Uninstall-Binary {
            $binary = $State.Binary
            $item = Get-Item -LiteralPath $binary -Force
            if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                Exit-Uninstaller "$binary is not a regular file; not removing it."
            }
            $result = Invoke-Binary $binary '--version'
            if ($result.Output -cnotmatch '\Aagent-bridge (\S+)\z') {
                Exit-Uninstaller "$binary does not report an Agent Bridge version; not removing it."
            }
            $version = $Matches[1]
            Assert-NotRunning
            Write-Step "Removing $binary"
            try {
                Remove-Item -LiteralPath $binary -Force
            } catch {
                Exit-Uninstaller "could not remove ${binary}: $(Get-ErrorMessage $_.Exception)"
            }
            foreach ($leftover in @("$binary.new", "$binary.old")) {
                if (Test-Path -LiteralPath $leftover) {
                    Remove-Item -LiteralPath $leftover -Force -ErrorAction SilentlyContinue
                }
            }
            Complete-Step
            if ($State.Default -and -not (Get-ChildItem -LiteralPath $State.Dir -Force)) {
                Remove-Item -LiteralPath $State.Dir -Force -ErrorAction SilentlyContinue
            }
            $version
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

        function Unregister-PathEntry {
            $dir = $State.Dir
            $receipt = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\AgentBridge\Installer', $true)
            if (-not $receipt) {
                return $false
            }
            try {
                $entries = @($receipt.GetValue('PathEntries', [string[]]@()))
                $ours = @($entries | Where-Object { Test-SamePath $_ $dir })
                if ($ours.Count -eq 0) {
                    return $false
                }
                $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
                if ($key -and ($key.GetValueNames() -contains 'Path')) {
                    try {
                        $current = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
                        $kind = $key.GetValueKind('Path')
                        $kept = @($current -split ';' | Where-Object { -not (Test-SamePath $_ $dir) })
                        $updated = $kept -join ';'
                        if ($updated -ne $current) {
                            $key.SetValue('Path', $updated, $kind)
                        }
                    } finally {
                        $key.Close()
                    }
                }
                $remaining = @($entries | Where-Object { -not (Test-SamePath $_ $dir) })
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
            $env:Path = (@($env:Path -split ';' | Where-Object { -not (Test-SamePath $_ $dir) })) -join ';'
            Send-EnvironmentChange
            $true
        }

        function Get-DataDir {
            if ($env:AGENT_BRIDGE_HOME) {
                return $env:AGENT_BRIDGE_HOME
            }
            Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AgentBridge'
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
            if (Test-Path -LiteralPath $State.Binary) {
                $version = Uninstall-Binary
            } else {
                Write-Line "Agent Bridge is not installed in $($State.Dir)."
                $other = Get-Command 'agent-bridge' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($other) {
                    Write-Line "An agent-bridge is still at $($other.Path); to remove it, run the uninstaller with -InstallDir '$(Split-Path -Parent $other.Path)'."
                }
            }
            if (Unregister-PathEntry) {
                Write-Line "  Removed $($State.Dir) from your user PATH"
            }
            Write-Line ''
            if ($version) {
                Write-Line "Agent Bridge $version was uninstalled."
                Write-Line ''
            }
            Write-Line "Projects, sessions, settings and the database are kept in $(Get-DataDir)."
            Write-Line 'Delete that folder yourself if you no longer need them.'
        }

        $code = 0
        try {
            Uninstall-AgentBridge
        } catch {
            if ($State.LineOpen) {
                Write-Host 'failed'
            }
            if ($_.Exception.Data.Contains('AgentBridgeInstaller')) {
                Write-Host "error: $($_.Exception.Message)" -ForegroundColor Red
                foreach ($line in $_.Exception.Data['Hint']) {
                    Write-Host $line
                }
                $code = $_.Exception.Data['Code']
            } else {
                Write-Host "error: $(Get-ErrorMessage $_.Exception)" -ForegroundColor Red
                $code = 1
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
}
