# Agent Bridge installer for Windows.
# https://github.com/OmegaMc1331/agent-bridge (MIT License)
#
#   irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1))) -Help

[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingWriteHost', '', Justification = 'The installer reports its progress to the person running it.')]
param()

try {
    & {
        [CmdletBinding()]
        param(
            [string]$Version = $env:AGENT_BRIDGE_INSTALL_VERSION,
            [string]$InstallDir = $env:AGENT_BRIDGE_INSTALL_DIR,
            [switch]$NoModifyPath,
            [switch]$AllowDowngrade,
            [switch]$NonInteractive,
            [switch]$Help
        )

        Set-StrictMode -Version 3.0
        $ErrorActionPreference = 'Stop'
        $ProgressPreference = 'SilentlyContinue'

        $Repository = 'OmegaMc1331/agent-bridge'
        $SemVer = '\A(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?\z'
        $State = @{
            GitHub = 'https://github.com'
            Api = 'https://api.github.com'
            Scheme = 'https'
            RequestedVersion = $Version
            RequestedDir = $InstallDir
            NoModifyPath = $NoModifyPath.IsPresent
            AllowDowngrade = $AllowDowngrade.IsPresent
            NonInteractive = $NonInteractive.IsPresent
            Help = $Help.IsPresent
            Verbose = $false
            Explicit = $false
            Tag = $null
            Version = $null
            Folder = $null
            Asset = $null
            Dir = $null
            Binary = $null
            Installed = $null
            Backup = $null
            Staged = $null
            Swapping = $false
            Lock = $null
            CreatedDir = $false
            WorkDir = $null
            Client = $null
            RedirectClient = $null
            Protocols = $null
            LineOpen = $false
        }

        function Show-Usage {
            Write-Host @'
Install or update Agent Bridge on Windows.

Usage:
  irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 | iex
  & ([scriptblock]::Create((irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1))) [options]
  powershell -ExecutionPolicy Bypass -File install.ps1 [options]

Options:
  -Version <version>   Install this release, for example v0.2.1 (default: the latest stable release)
  -InstallDir <dir>    Install into this absolute directory (default: %LOCALAPPDATA%\AgentBridge\bin)
  -NoModifyPath        Do not add the directory to the user PATH
  -AllowDowngrade      Allow replacing a newer installed version with an older one
  -NonInteractive      Never ask a question
  -Verbose             Print diagnostic details
  -Help                Show this help

With irm | iex, set options in the environment first, for example:
  $env:AGENT_BRIDGE_INSTALL_VERSION = 'v0.2.1'; irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 | iex
Variables: AGENT_BRIDGE_INSTALL_VERSION, AGENT_BRIDGE_INSTALL_DIR, AGENT_BRIDGE_INSTALL_NO_MODIFY_PATH=1,
AGENT_BRIDGE_INSTALL_ALLOW_DOWNGRADE=1, AGENT_BRIDGE_INSTALL_NON_INTERACTIVE=1, AGENT_BRIDGE_INSTALL_VERBOSE=1.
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

        function Exit-Installer([string]$Message, [string[]]$Hint = @(), [int]$Code = 1) {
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

        function Test-EnvFlag([string]$Name) {
            $value = [Environment]::GetEnvironmentVariable($Name)
            if (-not $value -or $value -eq '0' -or $value -eq 'false') {
                return $false
            }
            if ($value -eq '1' -or $value -eq 'true') {
                return $true
            }
            Exit-Installer "$Name must be 1 or 0, not '$value'" -Code 2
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
            $State.NoModifyPath = (Test-EnvFlag 'AGENT_BRIDGE_INSTALL_NO_MODIFY_PATH') -or $State.NoModifyPath
            $State.AllowDowngrade = (Test-EnvFlag 'AGENT_BRIDGE_INSTALL_ALLOW_DOWNGRADE') -or $State.AllowDowngrade
            $State.NonInteractive = (Test-EnvFlag 'AGENT_BRIDGE_INSTALL_NON_INTERACTIVE') -or $State.NonInteractive
            $State.Verbose = (Test-EnvFlag 'AGENT_BRIDGE_INSTALL_VERBOSE') -or $VerbosePreference -eq 'Continue'

            $requested = $State.RequestedVersion
            if ($requested -and $requested -ne 'latest') {
                $plain = $requested -replace '\Av', ''
                if ($plain.Length -gt 64 -or $plain -cnotmatch $SemVer) {
                    Exit-Installer "'$requested' is not a version such as v0.2.1" -Code 2
                }
                $State.Explicit = $true
                $State.Tag = "v$plain"
            }

            $dir = $State.RequestedDir
            if (-not $dir) {
                if (-not $env:LOCALAPPDATA) {
                    Exit-Installer 'LOCALAPPDATA is not set; choose a directory with -InstallDir.' -Code 2
                }
                $dir = Join-Path $env:LOCALAPPDATA 'AgentBridge\bin'
            }
            if ($dir -notmatch '\A([A-Za-z]:\\|\\\\[^\\]+\\[^\\]+)' -or $dir.Contains(';') -or $dir.Contains('"')) {
                Exit-Installer "-InstallDir must be an absolute path such as C:\Tools\AgentBridge, without ';' or quotes, not '$dir'" -Code 2
            }
            try {
                $dir = [IO.Path]::GetFullPath($dir)
            } catch {
                Exit-Installer "-InstallDir '$dir' is not a valid path: $(Get-ErrorMessage $_.Exception)" -Code 2
            }
            if ($dir.Length -gt 3) {
                $dir = $dir.TrimEnd('\')
            }
            $State.Dir = $dir
            $State.Binary = Join-Path $dir 'agent-bridge.exe'
            $State.Staged = Join-Path $dir 'agent-bridge.exe.new'

            $server = $env:AGENT_BRIDGE_INSTALL_TEST_SERVER
            if ($server) {
                if ($server -cnotmatch '\Ahttp://(127\.0\.0\.1|localhost):[0-9]{1,5}\z') {
                    Exit-Installer 'AGENT_BRIDGE_INSTALL_TEST_SERVER must be http://127.0.0.1:<port>' -Code 2
                }
                $State.GitHub = $server
                $State.Api = "$server/api"
                $State.Scheme = 'http'
            }
        }

        function Get-Target {
            if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
                Exit-Installer 'install.ps1 installs Agent Bridge on Windows.' @(
                    'On Linux and macOS, run this instead:',
                    "  curl -fsSL https://raw.githubusercontent.com/$Repository/main/install.sh | sh")
            }
            $build = [Environment]::OSVersion.Version.Build
            if ($build -lt 17763) {
                Exit-Installer "Agent Bridge needs Windows 10 version 1809 (build 17763) or later; this is build $build."
            }
            $arch = $env:PROCESSOR_ARCHITEW6432
            if (-not $arch) {
                try {
                    $arch = (Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment' -Name PROCESSOR_ARCHITECTURE).PROCESSOR_ARCHITECTURE
                } catch {
                    $arch = $env:PROCESSOR_ARCHITECTURE
                }
            }
            switch ($arch) {
                'AMD64' { return @{ Target = 'x86_64-pc-windows-msvc'; Label = 'Windows x64' } }
                'ARM64' {
                    Exit-Installer 'Agent Bridge has no release for Windows on ARM64 yet.' @(
                        'Releases exist for Windows x64, Linux x64 and ARM64, and macOS.')
                }
                default {
                    Exit-Installer "Agent Bridge has no release for Windows on $arch." @(
                        'Releases exist for Windows x64, Linux x64 and ARM64, and macOS.')
                }
            }
        }

        function Initialize-Http {
            Add-Type -AssemblyName System.Net.Http
            $State.Protocols = [Net.ServicePointManager]::SecurityProtocol
            if ([int]$State.Protocols -ne 0 -and -not ([int]$State.Protocols -band 3072)) {
                [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]([int]$State.Protocols -bor 3072)
            }
            foreach ($follow in @($true, $false)) {
                $handler = New-Object System.Net.Http.HttpClientHandler
                $handler.AllowAutoRedirect = $follow
                $client = New-Object System.Net.Http.HttpClient -ArgumentList $handler
                $client.Timeout = [TimeSpan]::FromSeconds(60)
                [void]$client.DefaultRequestHeaders.UserAgent.TryParseAdd('agent-bridge-installer')
                if ($follow) { $State.Client = $client } else { $State.RedirectClient = $client }
            }
        }

        function Wait-Task($Task) {
            while (-not $Task.Wait(200)) { }
            $Task.Result
        }

        function Invoke-HttpGet([string]$Url, [switch]$Api, [switch]$NoRedirect) {
            $hostName = ([uri]$Url).Host
            $attempt = 0
            while ($true) {
                $attempt++
                $request = New-Object System.Net.Http.HttpRequestMessage -ArgumentList ([System.Net.Http.HttpMethod]::Get), $Url
                if ($Api) {
                    [void]$request.Headers.TryAddWithoutValidation('Accept', 'application/vnd.github+json')
                    [void]$request.Headers.TryAddWithoutValidation('X-GitHub-Api-Version', '2022-11-28')
                }
                $client = if ($NoRedirect) { $State.RedirectClient } else { $State.Client }
                $response = $null
                $failure = $null
                try {
                    $response = Wait-Task ($client.SendAsync($request, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead))
                } catch {
                    $failure = Get-ErrorMessage $_.Exception
                }
                $status = if ($response) { [int]$response.StatusCode } else { 0 }
                Write-Verbose "GET $Url (attempt $attempt): $(if ($response) { "HTTP $status" } else { $failure })"
                $retry = -not $response -or $status -eq 408 -or ($status -ge 500 -and $status -le 504)
                if (-not $retry -or $attempt -ge 3) {
                    break
                }
                if ($response) { $response.Dispose() }
                Start-Sleep -Seconds 1
            }
            if (-not $response) {
                Exit-Installer "could not reach ${hostName}: $failure"
            }
            if ($response.RequestMessage.RequestUri.Scheme -ne $State.Scheme) {
                $response.Dispose()
                Exit-Installer "the request to $hostName was redirected to an address that is not HTTPS; refusing to continue."
            }
            $response
        }

        function Get-Header($Response, [string]$Name) {
            $values = $null
            if ($Response.Headers.TryGetValues($Name, [ref]$values)) {
                return @($values)[0]
            }
            $null
        }

        function Read-Body($Response) {
            try {
                Wait-Task ($Response.Content.ReadAsStringAsync())
            } catch {
                Exit-Installer "could not read the answer from GitHub: $(Get-ErrorMessage $_.Exception)"
            }
        }

        function Save-Response($Response, [string]$Path, [string]$Name) {
            $expected = $Response.Content.Headers.ContentLength
            $source = $null
            $file = $null
            try {
                $source = Wait-Task ($Response.Content.ReadAsStreamAsync())
                $file = New-Object IO.FileStream -ArgumentList $Path, ([IO.FileMode]::CreateNew), ([IO.FileAccess]::Write), ([IO.FileShare]::None)
                $copy = $source.CopyToAsync($file)
                $deadline = [DateTime]::UtcNow.AddMinutes(10)
                while (-not $copy.Wait(200)) {
                    if ([DateTime]::UtcNow -gt $deadline) {
                        Exit-Installer "the download of $Name timed out."
                    }
                }
            } catch {
                if (Test-InstallerError $_) { throw }
                Exit-Installer "the download of $Name was interrupted: $(Get-ErrorMessage $_.Exception)"
            } finally {
                if ($file) { $file.Dispose() }
                if ($source) { $source.Dispose() }
                $Response.Dispose()
            }
            if ($null -ne $expected -and (Get-Item -LiteralPath $Path).Length -ne $expected) {
                Exit-Installer "the download of $Name was interrupted."
            }
        }

        function Test-RateLimited($Response, [int]$Status, [string]$Body) {
            if ($Status -eq 429) {
                return $true
            }
            $Status -eq 403 -and ((Get-Header $Response 'X-RateLimit-Remaining') -eq '0' -or $Body -match 'rate limit')
        }

        function Get-LatestTagFromWeb {
            $response = Invoke-HttpGet "$($State.GitHub)/$Repository/releases/latest" -NoRedirect
            try {
                $location = $response.Headers.Location
            } finally {
                $response.Dispose()
            }
            $prefix = "$($State.GitHub)/$Repository/releases/tag/"
            if (-not $location -or -not $location.IsAbsoluteUri -or -not $location.AbsoluteUri.StartsWith($prefix, [StringComparison]::Ordinal)) {
                Exit-Installer 'could not find the latest release of Agent Bridge on GitHub.'
            }
            $location.AbsoluteUri.Substring($prefix.Length)
        }

        function Resolve-Release($Platform) {
            if ($State.Explicit) {
                $url = "$($State.Api)/repos/$Repository/releases/tags/$($State.Tag)"
            } else {
                $url = "$($State.Api)/repos/$Repository/releases/latest"
            }
            $response = Invoke-HttpGet $url -Api
            $assets = $null
            try {
                $status = [int]$response.StatusCode
                $body = Read-Body $response
                if ($status -eq 200) {
                    try {
                        $release = $body | ConvertFrom-Json
                        $found = [string]$release.tag_name
                        $draft = [bool]$release.draft
                        $prerelease = [bool]$release.prerelease
                        $assets = @($release.assets | ForEach-Object { [string]$_.name })
                    } catch {
                        Exit-Installer 'GitHub sent an unexpected answer for the release.'
                    }
                    if ($draft) {
                        Exit-Installer 'GitHub returned a draft release.'
                    }
                    if ($State.Explicit) {
                        if ($found -cne $State.Tag) {
                            Exit-Installer "GitHub returned release '$found' when asked for $($State.Tag)."
                        }
                        if ($prerelease) {
                            Write-Line "Note: $($State.Tag) is a pre-release."
                        }
                    } else {
                        if ($prerelease) {
                            Exit-Installer 'the latest release on GitHub is marked as a pre-release.'
                        }
                        $State.Tag = $found
                    }
                } elseif ($status -eq 404) {
                    if ($State.Explicit) {
                        Exit-Installer "release $($State.Tag) was not found." @("See https://github.com/$Repository/releases for the available versions.")
                    }
                    Exit-Installer 'no stable release of Agent Bridge was found.'
                } elseif (Test-RateLimited -Response $response -Status $status -Body $body) {
                    Write-Line 'The GitHub API rate limit is reached; reading the release from github.com instead.'
                    if (-not $State.Explicit) {
                        $State.Tag = Get-LatestTagFromWeb
                    }
                } else {
                    Exit-Installer "GitHub answered HTTP $status when asked for the release."
                }
            } finally {
                $response.Dispose()
            }
            $plain = ([string]$State.Tag) -replace '\Av', ''
            if (-not ([string]$State.Tag).StartsWith('v') -or $plain.Length -gt 64 -or $plain -cnotmatch $SemVer) {
                Exit-Installer 'GitHub returned an unexpected release tag.'
            }
            $State.Version = $plain
            $State.Folder = "agent-bridge-$($State.Tag)-$($Platform.Target)"
            $State.Asset = "$($State.Folder).zip"
            if ($null -ne $assets) {
                if ($assets -cnotcontains $State.Asset) {
                    Exit-Installer "release $($State.Tag) has no archive for $($Platform.Label) ($($State.Asset))."
                }
                if ($assets -cnotcontains 'SHA256SUMS') {
                    Exit-Installer "release $($State.Tag) has no SHA256SUMS file; refusing to install without a checksum."
                }
            }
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
            if (-not $process.WaitForExit(60000)) {
                return [pscustomobject]@{ Code = -1; Output = ''; Error = 'it did not finish within 60 seconds' }
            }
            $process.WaitForExit()
            [pscustomobject]@{ Code = $process.ExitCode; Output = $stdout.Result.Trim(); Error = $stderr.Result.Trim() }
        }

        function Read-InstalledVersion {
            $binary = $State.Binary
            if (-not (Test-Path -LiteralPath $binary)) {
                return
            }
            $item = Get-Item -LiteralPath $binary -Force
            if ($item.PSIsContainer) {
                Exit-Installer "$binary exists and is not a file."
            }
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                Exit-Installer "$binary is a link." @('Remove it, or choose another directory with -InstallDir.')
            }
            $result = Invoke-Binary $binary '--version'
            if ($result.Output -cmatch '\Aagent-bridge (\S+)\z') {
                $reported = $Matches[1]
                if ($reported -cmatch $SemVer) {
                    $State.Installed = $reported
                    return
                }
            }
            Exit-Installer "$binary exists but does not report an Agent Bridge version." @(
                'Remove it, or choose another directory with -InstallDir.')
        }

        function Compare-SemVer([string]$Left, [string]$Right) {
            $leftParts = $Left -split '-', 2
            $rightParts = $Right -split '-', 2
            $leftCore = $leftParts[0].Split('.')
            $rightCore = $rightParts[0].Split('.')
            for ($i = 0; $i -lt 3; $i++) {
                $difference = ([long]$leftCore[$i]).CompareTo([long]$rightCore[$i])
                if ($difference -ne 0) {
                    return [Math]::Sign($difference)
                }
            }
            $leftPre = if ($leftParts.Count -gt 1) { $leftParts[1] } else { '' }
            $rightPre = if ($rightParts.Count -gt 1) { $rightParts[1] } else { '' }
            if (-not $leftPre -and -not $rightPre) { return 0 }
            if (-not $leftPre) { return 1 }
            if (-not $rightPre) { return -1 }
            $leftIds = $leftPre.Split('.')
            $rightIds = $rightPre.Split('.')
            for ($i = 0; $i -lt [Math]::Min($leftIds.Count, $rightIds.Count); $i++) {
                $a = $leftIds[$i]
                $b = $rightIds[$i]
                if ($a -ceq $b) {
                    continue
                }
                $aNumeric = $a -cmatch '\A[0-9]+\z'
                $bNumeric = $b -cmatch '\A[0-9]+\z'
                if ($aNumeric -and $bNumeric -and $a.Length -ne $b.Length) {
                    return [Math]::Sign($a.Length - $b.Length)
                }
                if ($aNumeric -and -not $bNumeric) { return -1 }
                if ($bNumeric -and -not $aNumeric) { return 1 }
                return [Math]::Sign([string]::CompareOrdinal($a, $b))
            }
            [Math]::Sign($leftIds.Count - $rightIds.Count)
        }

        function Confirm-Downgrade {
            Write-Line "Agent Bridge $($State.Installed) is installed in $($State.Dir); $($State.Version) is older."
            Write-Line 'An older version may not open data that a newer one has upgraded: database upgrades only go forward.'
            if ($State.AllowDowngrade) {
                return
            }
            if (-not $State.NonInteractive -and [Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
                $answer = ''
                try {
                    $answer = Read-Host "Install $($State.Version) anyway? [y/N]"
                } catch {
                    $answer = ''
                }
                if ($answer -match '\A\s*(y|yes)\s*\z') {
                    return
                }
                Write-Line 'Nothing was changed.'
                Exit-Installer ''
            }
            Exit-Installer "refusing to replace $($State.Installed) with the older $($State.Version) without confirmation." @(
                'Run the installer again with -AllowDowngrade to do it anyway.')
        }

        function Get-StopCommand {
            if (Test-PathEntry $env:Path $State.Dir) {
                return 'agent-bridge stop'
            }
            "& '$($State.Binary)' stop"
        }

        function Assert-NotRunning {
            $binary = $State.Binary
            if (-not (Test-Path -LiteralPath $binary -PathType Leaf)) {
                return
            }
            $stop = Get-StopCommand
            $status = Invoke-Binary $binary 'status --json'
            if ($status.Output -match '"running"\s*:\s*true') {
                Exit-Installer 'Agent Bridge is currently running.' @(
                    '', 'Stop your active sessions and run:', '', "  $stop", '', 'Then run the installer again.')
            }
            if ($status.Output -notmatch '"running"\s*:\s*false') {
                Exit-Installer "could not tell whether Agent Bridge is running: '$binary status' failed." @(
                    "If it is running, stop it with '$stop', then run the installer again.")
            }
            $full = [IO.Path]::GetFullPath($binary)
            $process = Get-Process -Name 'agent-bridge' -ErrorAction SilentlyContinue |
                Where-Object { $_.Path -and [string]::Equals([IO.Path]::GetFullPath($_.Path), $full, [StringComparison]::OrdinalIgnoreCase) } |
                Select-Object -First 1
            if ($process) {
                Exit-Installer "Agent Bridge is currently running from $binary (process $($process.Id))." @(
                    '', "Stop your active sessions and run '$stop' with the AGENT_BRIDGE_HOME it was",
                    'started with, then run the installer again.')
            }
        }

        function Lock-InstallDir {
            $dir = $State.Dir
            if (-not (Test-Path -LiteralPath $dir -PathType Container)) {
                try {
                    [void][IO.Directory]::CreateDirectory($dir)
                    $State.CreatedDir = $true
                } catch {
                    Exit-Installer "could not create ${dir}: $(Get-ErrorMessage $_.Exception)" @(
                        'Choose a directory you can write to with -InstallDir; the installer does not need administrator rights.')
                }
            }
            $path = Join-Path $dir '.agent-bridge-install.lock'
            try {
                $State.Lock = New-Object IO.FileStream -ArgumentList $path, ([IO.FileMode]::OpenOrCreate), ([IO.FileAccess]::ReadWrite), ([IO.FileShare]::None), 1, ([IO.FileOptions]::DeleteOnClose)
            } catch {
                $inner = $_.Exception
                while ($inner.InnerException) { $inner = $inner.InnerException }
                if ($inner -is [UnauthorizedAccessException]) {
                    Exit-Installer "$dir is not writable." @(
                        'Choose a directory you can write to with -InstallDir; the installer does not need administrator rights.')
                }
                Exit-Installer "another installation into $dir is in progress." @(
                    "If none is running, delete $path and try again.")
            }
            $backup = Join-Path $dir 'agent-bridge.exe.old'
            if (-not (Test-Path -LiteralPath $State.Binary) -and (Test-Path -LiteralPath $backup)) {
                [IO.File]::Move($backup, $State.Binary)
                Write-Line 'Restored agent-bridge.exe left by an interrupted installation.'
            }
            foreach ($leftover in @($State.Staged, $backup)) {
                if (Test-Path -LiteralPath $leftover) {
                    Remove-Item -LiteralPath $leftover -Force -ErrorAction SilentlyContinue
                }
            }
        }

        function Save-Asset([string]$Name) {
            $path = Join-Path $State.WorkDir $Name
            $response = Invoke-HttpGet "$($State.GitHub)/$Repository/releases/download/$($State.Tag)/$Name"
            $status = [int]$response.StatusCode
            if ($status -ne 200) {
                $response.Dispose()
                if ($status -eq 404) {
                    Exit-Installer "$Name was not found in release $($State.Tag)."
                }
                Exit-Installer "GitHub answered HTTP $status for $Name."
            }
            Save-Response -Response $response -Path $path -Name $Name
            $path
        }

        function Assert-Checksum([string]$Archive, [string]$Sums) {
            $asset = $State.Asset
            $found = @(foreach ($line in [IO.File]::ReadAllLines($Sums)) {
                    $fields = @($line.Trim() -split '\s+')
                    if ($fields.Count -eq 2 -and ($fields[1] -ceq $asset -or $fields[1] -ceq "*$asset")) {
                        $fields[0]
                    }
                })
            if ($found.Count -eq 0) {
                Exit-Installer "SHA256SUMS has no entry for $asset; refusing to install."
            }
            if ($found.Count -gt 1) {
                Exit-Installer "SHA256SUMS lists $asset more than once; refusing to install."
            }
            $expected = $found[0].ToLowerInvariant()
            if ($expected -cnotmatch '\A[0-9a-f]{64}\z') {
                Exit-Installer "the checksum for $asset in SHA256SUMS is malformed; refusing to install."
            }
            $actual = (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
            Write-Verbose "expected $expected"
            Write-Verbose "actual   $actual"
            if ($actual -cne $expected) {
                Exit-Installer "the SHA-256 checksum of $asset does not match SHA256SUMS; refusing to install." @(
                    'The download may be damaged or altered. Nothing was changed.')
            }
        }

        function Expand-Binary([string]$Archive) {
            foreach ($assembly in @('System.IO.Compression', 'System.IO.Compression.FileSystem')) {
                try {
                    Add-Type -AssemblyName $assembly
                } catch {
                    Write-Verbose "could not load ${assembly}: $($_.Exception.Message)"
                }
            }
            $asset = $State.Asset
            $wanted = "$($State.Folder)/agent-bridge.exe"
            $destination = Join-Path $State.WorkDir 'agent-bridge.exe'
            try {
                $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
            } catch {
                Exit-Installer "$asset is damaged and cannot be read."
            }
            try {
                $entry = $null
                foreach ($item in $zip.Entries) {
                    $name = $item.FullName.Replace('\', '/')
                    $inside = $name -ceq "$($State.Folder)/" -or $name.StartsWith("$($State.Folder)/", [StringComparison]::Ordinal)
                    if (-not $inside -or $name.Contains(':') -or $name -match '(\A|/)\.\.(/|\z)') {
                        Exit-Installer "$asset contains paths outside its folder; refusing to extract it."
                    }
                    if ($item.PSObject.Properties['ExternalAttributes'] -and ((($item.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000)) {
                        Exit-Installer "$asset contains links; refusing to extract it."
                    }
                    if ($name -ceq $wanted) {
                        if ($entry) {
                            Exit-Installer "$asset contains $wanted more than once; refusing to extract it."
                        }
                        $entry = $item
                    }
                }
                if (-not $entry) {
                    Exit-Installer "$asset does not contain $wanted."
                }
                try {
                    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destination, $false)
                } catch {
                    Exit-Installer "$asset is damaged and cannot be extracted."
                }
            } finally {
                $zip.Dispose()
            }
            $result = Invoke-Binary $destination '--version'
            if ($result.Output -cne "agent-bridge $($State.Version)") {
                $reported = if ($result.Output) { $result.Output } elseif ($result.Error) { $result.Error } else { 'nothing' }
                Exit-Installer "the downloaded agent-bridge.exe does not run on this system (it reported '$reported')."
            }
            $destination
        }

        function Restore-PreviousBinary {
            $State.Swapping = $false
            $binary = $State.Binary
            if ($State.Backup -and (Test-Path -LiteralPath $State.Backup)) {
                try {
                    if (Test-Path -LiteralPath $binary) {
                        Remove-Item -LiteralPath $binary -Force
                    }
                    [IO.File]::Move($State.Backup, $binary)
                    $State.Backup = $null
                } catch {
                    Write-Host "error: could not restore $binary; the previous binary is kept in $($State.Backup)" -ForegroundColor Red
                }
            } elseif (-not $State.Installed -and (Test-Path -LiteralPath $binary)) {
                Remove-Item -LiteralPath $binary -Force -ErrorAction SilentlyContinue
            }
        }

        function Install-Binary([string]$Candidate) {
            $binary = $State.Binary
            try {
                [IO.File]::Copy($Candidate, $State.Staged, $true)
            } catch {
                Exit-Installer "could not write to $($State.Dir): $(Get-ErrorMessage $_.Exception)"
            }
            if ($State.Installed) {
                $backup = Join-Path $State.Dir 'agent-bridge.exe.old'
                try {
                    [IO.File]::Move($binary, $backup)
                } catch {
                    Exit-Installer "could not move $binary aside, it may be in use: $(Get-ErrorMessage $_.Exception)" @(
                        'Nothing was changed.')
                }
                $State.Backup = $backup
            }
            $State.Swapping = $true
            try {
                [IO.File]::Move($State.Staged, $binary)
            } catch {
                Restore-PreviousBinary
                Exit-Installer "could not replace ${binary}: $(Get-ErrorMessage $_.Exception)" @(
                    'The previous version is unchanged.')
            }
            $result = Invoke-Binary $binary '--version'
            if ($result.Output -cne "agent-bridge $($State.Version)") {
                Restore-PreviousBinary
                if ($State.Installed) {
                    Exit-Installer "the installed agent-bridge.exe did not start; Agent Bridge $($State.Installed) was restored."
                }
                Exit-Installer 'the installed agent-bridge.exe did not start; it was removed.'
            }
            $State.Swapping = $false
            if ($State.Backup) {
                Remove-Item -LiteralPath $State.Backup -Force -ErrorAction SilentlyContinue
                $State.Backup = $null
            }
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

        function Add-InstallDirToPath {
            $dir = $State.Dir
            $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
            $current = ''
            $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
            $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
            if ($key) {
                try {
                    if ($key.GetValueNames() -contains 'Path') {
                        $current = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
                        $kind = $key.GetValueKind('Path')
                    }
                } finally {
                    $key.Close()
                }
            }
            if ((Test-PathEntry $current $dir) -or (Test-PathEntry $machine $dir)) {
                return 'present'
            }
            if ($State.NoModifyPath) {
                return 'manual'
            }
            $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
            try {
                if (-not $current) {
                    $updated = $dir
                } elseif ($current.EndsWith(';')) {
                    $updated = "$current$dir"
                } else {
                    $updated = "$current;$dir"
                }
                $key.SetValue('Path', $updated, $kind)
            } finally {
                $key.Close()
            }
            $receipt = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\AgentBridge\Installer')
            try {
                $entries = @($receipt.GetValue('PathEntries', [string[]]@()))
                if (-not ($entries | Where-Object { [string]::Equals($_, $dir, [StringComparison]::OrdinalIgnoreCase) })) {
                    $receipt.SetValue('PathEntries', [string[]]($entries + $dir), [Microsoft.Win32.RegistryValueKind]::MultiString)
                }
            } finally {
                $receipt.Close()
            }
            Send-EnvironmentChange
            'added'
        }

        function Sync-SessionPath {
            if (-not (Test-PathEntry $env:Path $State.Dir)) {
                if ($env:Path) {
                    $env:Path = "$($env:Path.TrimEnd(';'));$($State.Dir)"
                } else {
                    $env:Path = $State.Dir
                }
            }
            $found = Get-Command 'agent-bridge' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($found -and -not [string]::Equals($found.Path, $State.Binary, [StringComparison]::OrdinalIgnoreCase)) {
                Write-Line "Note: $($found.Path) comes before $($State.Binary) on PATH."
            }
        }

        function Invoke-PathConfiguration {
            $pathState = Add-InstallDirToPath
            switch ($pathState) {
                'added' {
                    Write-Step 'Updating PATH'
                    Complete-Step
                    Write-Line "  Added $($State.Dir) to your user PATH"
                    Sync-SessionPath
                }
                'present' { Sync-SessionPath }
            }
            $pathState
        }

        function Write-NextStep([string]$PathState) {
            Write-Line ''
            switch ($PathState) {
                'manual' {
                    Write-Line "$($State.Dir) is not on your PATH. Run Agent Bridge with:"
                    Write-Line "  & '$($State.Binary)'"
                    Write-Line 'or add the directory to PATH yourself.'
                }
                'added' {
                    Write-Line 'Run agent-bridge to get started. Terminals that were already open need to be reopened to find it.'
                }
                default {
                    Write-Line 'Run agent-bridge to get started.'
                }
            }
        }

        function Close-Installer {
            if ($State.Swapping) {
                Restore-PreviousBinary
            }
            if ($State.Staged -and (Test-Path -LiteralPath $State.Staged)) {
                Remove-Item -LiteralPath $State.Staged -Force -ErrorAction SilentlyContinue
            }
            if ($State.WorkDir -and (Test-Path -LiteralPath $State.WorkDir)) {
                Remove-Item -LiteralPath $State.WorkDir -Recurse -Force -ErrorAction SilentlyContinue
            }
            if ($State.Lock) {
                $State.Lock.Dispose()
                $State.Lock = $null
            }
            if ($State.CreatedDir -and (Test-Path -LiteralPath $State.Dir) -and -not (Get-ChildItem -LiteralPath $State.Dir -Force)) {
                Remove-Item -LiteralPath $State.Dir -Force -ErrorAction SilentlyContinue
            }
            foreach ($client in @($State.Client, $State.RedirectClient)) {
                if ($client) { $client.Dispose() }
            }
            if ($null -ne $State.Protocols) {
                [Net.ServicePointManager]::SecurityProtocol = $State.Protocols
            }
        }

        function Install-AgentBridge {
            if ($State.Help) {
                Show-Usage
                return
            }
            Resolve-Option
            if ($State.Verbose) {
                $VerbosePreference = 'Continue'
            }
            Write-Line 'Agent Bridge installer'
            Write-Line ''
            $platform = Get-Target
            Initialize-Http
            Lock-InstallDir
            Read-InstalledVersion
            Resolve-Release $platform
            Write-Line "Platform: $($platform.Label) ($($platform.Target))"
            Write-Line "Version: $($State.Version)"
            Write-Line ''

            $action = 'install'
            if ($State.Installed) {
                $order = Compare-SemVer $State.Installed $State.Version
                if ($order -eq 0) {
                    $action = 'none'
                } elseif ($order -lt 0) {
                    $action = 'update'
                } elseif (-not $State.Explicit) {
                    Write-Line "Agent Bridge $($State.Installed) is installed in $($State.Dir), newer than the latest stable release ($($State.Version))."
                    Write-Line 'Nothing was changed.'
                    return
                } else {
                    Confirm-Downgrade
                    $action = 'downgrade'
                }
            }

            if ($action -eq 'none') {
                Write-Line "Agent Bridge $($State.Version) is already installed in $($State.Dir)."
                $pathState = Invoke-PathConfiguration
                Write-NextStep $pathState
                return
            }

            Assert-NotRunning
            $State.WorkDir = Join-Path ([IO.Path]::GetTempPath()) ('agent-bridge-install-' + [Guid]::NewGuid().ToString('N'))
            [void][IO.Directory]::CreateDirectory($State.WorkDir)

            Write-Step "Downloading $($State.Asset)"
            $archive = Save-Asset $State.Asset
            $sums = Save-Asset 'SHA256SUMS'
            Complete-Step

            Write-Step 'Verifying SHA-256 checksum'
            Assert-Checksum $archive $sums
            Complete-Step

            Write-Step "Installing to $($State.Dir)"
            $candidate = Expand-Binary $archive
            Assert-NotRunning
            Install-Binary $candidate
            Complete-Step

            $pathState = Invoke-PathConfiguration
            Write-Line ''
            switch ($action) {
                'update' { Write-Line "Agent Bridge updated from $($State.Installed) to $($State.Version)." }
                'downgrade' { Write-Line "Agent Bridge $($State.Version) installed in place of $($State.Installed)." }
                default { Write-Line "Agent Bridge $($State.Version) installed successfully." }
            }
            Write-NextStep $pathState
        }

        $code = 0
        try {
            Install-AgentBridge
        } catch {
            if ($State.LineOpen) {
                Write-Host 'failed'
                $State.LineOpen = $false
            }
            if (Test-InstallerError $_) {
                if ($_.Exception.Message) {
                    Write-Host "error: $($_.Exception.Message)" -ForegroundColor Red
                }
                foreach ($line in $_.Exception.Data['Hint']) {
                    Write-Host $line
                }
                $code = $_.Exception.Data['Code']
            } else {
                Write-Host "error: $(Get-ErrorMessage $_.Exception)" -ForegroundColor Red
                $code = 1
            }
        } finally {
            Close-Installer
        }
        if ($PSCommandPath) {
            exit $code
        }
        $global:LASTEXITCODE = $code
    } @args
} catch [System.Management.Automation.ParameterBindingException] {
    Write-Host "error: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'Run the installer with -Help to see the options.'
    if ($PSCommandPath) {
        exit 2
    }
    $global:LASTEXITCODE = 2
}
