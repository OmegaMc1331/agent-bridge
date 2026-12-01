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
        $TransactionsDoc = 'https://github.com/OmegaMc1331/agent-bridge/blob/main/docs/installer-transactions.md'
        $SemVer = '\A(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})(-(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(\.(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?\z'
        $State = @{
            Program = 'installer'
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
            Journal = $null
            Installed = $null
            Staged = $null
            Backup = $null
            PreviousSha = ''
            TargetSha = ''
            Transaction = $false
            Recovered = $null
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
  -Version <version>   Install this release, for example v0.2.2 (default: the latest stable release)
  -InstallDir <dir>    Install into this absolute directory (default: %LOCALAPPDATA%\AgentBridge\bin)
  -NoModifyPath        Do not add the directory to the user PATH
  -AllowDowngrade      Allow replacing a newer installed version with an older one
  -NonInteractive      Never ask a question
  -Verbose             Print diagnostic details
  -Help                Show this help

With irm | iex, set options in the environment first, for example:
  $env:AGENT_BRIDGE_INSTALL_VERSION = 'v0.2.2'; irm https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.ps1 | iex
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

        function Test-EnvFlag([string]$Name) {
            $value = [Environment]::GetEnvironmentVariable($Name)
            if (-not $value -or $value -eq '0' -or $value -eq 'false') {
                return $false
            }
            if ($value -eq '1' -or $value -eq 'true') {
                return $true
            }
            Exit-WithError "$Name must be 1 or 0, not '$value'" -Code 2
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
                    Exit-WithError "'$requested' is not a version such as v0.2.2" -Code 2
                }
                $State.Explicit = $true
                $State.Tag = "v$plain"
            }

            $dir = $State.RequestedDir
            if (-not $dir) {
                if (-not $env:LOCALAPPDATA) {
                    Exit-WithError 'LOCALAPPDATA is not set; choose a directory with -InstallDir.' -Code 2
                }
                $dir = Join-Path $env:LOCALAPPDATA 'AgentBridge\bin'
            }
            if ($dir -notmatch '\A([A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)' -or $dir.Contains(';') -or $dir.Contains('"')) {
                Exit-WithError "-InstallDir must be an absolute path such as C:\Tools\AgentBridge, without ';' or quotes, not '$dir'" -Code 2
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

            $server = $env:AGENT_BRIDGE_INSTALL_TEST_SERVER
            if ($server) {
                if ($server -cnotmatch '\Ahttp://(127\.0\.0\.1|localhost):[0-9]{1,5}\z') {
                    Exit-WithError 'AGENT_BRIDGE_INSTALL_TEST_SERVER must be http://127.0.0.1:<port>' -Code 2
                }
                $State.GitHub = $server
                $State.Api = "$server/api"
                $State.Scheme = 'http'
            }
        }

        function Get-Target {
            if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
                Exit-WithError 'install.ps1 installs Agent Bridge on Windows.' @(
                    'On Linux and macOS, run this instead:',
                    "  curl -fsSL https://raw.githubusercontent.com/$Repository/main/install.sh | sh")
            }
            $build = [Environment]::OSVersion.Version.Build
            if ($build -lt 17763) {
                Exit-WithError "Agent Bridge needs Windows 10 version 1809 (build 17763) or later; this is build $build."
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
                    Exit-WithError 'Agent Bridge has no release for Windows on ARM64 yet.' @(
                        'Releases exist for Windows x64, Linux x64 and ARM64, and macOS.')
                }
                default {
                    Exit-WithError "Agent Bridge has no release for Windows on $arch." @(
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
                Exit-WithError "could not reach ${hostName}: $failure"
            }
            if ($response.RequestMessage.RequestUri.Scheme -ne $State.Scheme) {
                $response.Dispose()
                Exit-WithError "the request to $hostName was redirected to an address that is not HTTPS; refusing to continue."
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
                Exit-WithError "could not read the answer from GitHub: $(Get-ErrorMessage $_.Exception)"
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
                        Exit-WithError "the download of $Name timed out."
                    }
                }
            } catch {
                if (Test-InstallerError $_) { throw }
                Exit-WithError "the download of $Name was interrupted: $(Get-ErrorMessage $_.Exception)"
            } finally {
                if ($file) { $file.Dispose() }
                if ($source) { $source.Dispose() }
                $Response.Dispose()
            }
            if ($null -ne $expected -and (Get-Item -LiteralPath $Path).Length -ne $expected) {
                Exit-WithError "the download of $Name was interrupted."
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
                Exit-WithError 'could not find the latest release of Agent Bridge on GitHub.'
            }
            $location.AbsoluteUri.Substring($prefix.Length)
        }

        function Read-ReleaseJson([string]$Body) {
            foreach ($key in @('tag_name', 'draft', 'prerelease')) {
                if ([regex]::Matches($Body, "`"$key`"\s*:").Count -ne 1) {
                    throw "the answer does not hold exactly one $key"
                }
            }
            $release = $Body | ConvertFrom-Json
            if (-not ($release.tag_name -is [string]) -or -not ($release.draft -is [bool]) -or -not ($release.prerelease -is [bool])) {
                throw 'the answer has fields of the wrong type'
            }
            $release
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
                        $release = Read-ReleaseJson $body
                        $found = $release.tag_name
                        $draft = $release.draft
                        $prerelease = $release.prerelease
                        $assets = @($release.assets | ForEach-Object { [string]$_.name })
                    } catch {
                        Exit-WithError 'GitHub sent an unexpected answer for the release.'
                    }
                    if ($draft) {
                        Exit-WithError 'GitHub returned a draft release.'
                    }
                    if ($State.Explicit) {
                        if ($found -cne $State.Tag) {
                            Exit-WithError "GitHub returned release '$found' when asked for $($State.Tag)."
                        }
                        if ($prerelease) {
                            Write-Line "Note: $($State.Tag) is a pre-release."
                        }
                    } else {
                        if ($prerelease) {
                            Exit-WithError 'the latest release on GitHub is marked as a pre-release.'
                        }
                        $State.Tag = $found
                    }
                } elseif ($status -eq 404) {
                    if ($State.Explicit) {
                        Exit-WithError "release $($State.Tag) was not found." @("See https://github.com/$Repository/releases for the available versions.")
                    }
                    Exit-WithError 'no stable release of Agent Bridge was found.'
                } elseif (Test-RateLimited -Response $response -Status $status -Body $body) {
                    Write-Line 'The GitHub API rate limit is reached; reading the release from github.com instead.'
                    if (-not $State.Explicit) {
                        $State.Tag = Get-LatestTagFromWeb
                    }
                } else {
                    Exit-WithError "GitHub answered HTTP $status when asked for the release."
                }
            } finally {
                $response.Dispose()
            }
            $plain = ([string]$State.Tag) -replace '\Av', ''
            if (-not ([string]$State.Tag).StartsWith('v') -or $plain.Length -gt 64 -or $plain -cnotmatch $SemVer) {
                Exit-WithError 'GitHub returned an unexpected release tag.'
            }
            $State.Version = $plain
            $State.Folder = "agent-bridge-$($State.Tag)-$($Platform.Target)"
            $State.Asset = "$($State.Folder).zip"
            if ($null -ne $assets) {
                if ($assets -cnotcontains $State.Asset) {
                    Exit-WithError "release $($State.Tag) has no archive for $($Platform.Label) ($($State.Asset))."
                }
                if ($assets -cnotcontains 'SHA256SUMS') {
                    Exit-WithError "release $($State.Tag) has no SHA256SUMS file; refusing to install without a checksum."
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

        function Read-InstalledVersion {
            $binary = $State.Binary
            if (-not (Test-Path -LiteralPath $binary)) {
                return
            }
            $item = Get-Item -LiteralPath $binary -Force
            if ($item.PSIsContainer) {
                Exit-WithError "$binary exists and is not a file."
            }
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                Exit-WithError "$binary is a link." @('Remove it, or choose another directory with -InstallDir.')
            }
            $result = Invoke-Binary $binary '--version'
            if ($result.Code -eq 0 -and $result.Output -cmatch '\Aagent-bridge (\S+)\z') {
                $reported = $Matches[1]
                if ($reported -cmatch $SemVer) {
                    $State.Installed = $reported
                    return
                }
            }
            Exit-WithError "$binary exists but does not report an Agent Bridge version." @(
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
                Exit-WithError ''
            }
            Exit-WithError "refusing to replace $($State.Installed) with the older $($State.Version) without confirmation." @(
                'Run the installer again with -AllowDowngrade to do it anyway.')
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

        function Open-InstallDir {
            $dir = $State.Dir
            if (-not (Test-Path -LiteralPath $dir -PathType Container)) {
                try {
                    [void][IO.Directory]::CreateDirectory($dir)
                    $State.CreatedDir = $true
                } catch {
                    Exit-WithError "could not create ${dir}: $(Get-ErrorMessage $_.Exception)" @(
                        'Choose a directory you can write to with -InstallDir; the installer does not need administrator rights.')
                }
            }
            $item = Get-Item -LiteralPath $dir -Force
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                $linked = @($item.Target) -join ', '
                Write-Line "Install directory: $dir, which links to $linked"
            }
        }

        function Save-Asset([string]$Name) {
            $path = Join-Path $State.WorkDir $Name
            $response = Invoke-HttpGet "$($State.GitHub)/$Repository/releases/download/$($State.Tag)/$Name"
            $status = [int]$response.StatusCode
            if ($status -ne 200) {
                $response.Dispose()
                if ($status -eq 404) {
                    Exit-WithError "$Name was not found in release $($State.Tag)."
                }
                Exit-WithError "GitHub answered HTTP $status for $Name."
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
                Exit-WithError "SHA256SUMS has no entry for $asset; refusing to install."
            }
            if ($found.Count -gt 1) {
                Exit-WithError "SHA256SUMS lists $asset more than once; refusing to install."
            }
            $expected = $found[0].ToLowerInvariant()
            if ($expected -cnotmatch '\A[0-9a-f]{64}\z') {
                Exit-WithError "the checksum for $asset in SHA256SUMS is malformed; refusing to install."
            }
            $actual = (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
            Write-Verbose "expected $expected"
            Write-Verbose "actual   $actual"
            if ($actual -cne $expected) {
                Exit-WithError "the SHA-256 checksum of $asset does not match SHA256SUMS; refusing to install." @(
                    'The download may be damaged or altered. Nothing was changed.')
            }
        }

        function Test-Reported($Result) {
            $Result.Code -eq 0 -and $Result.Output -ceq "agent-bridge $($State.Version)"
        }

        function Get-Reported($Result) {
            if ($Result.Output) { return $Result.Output }
            if ($Result.Error) { return $Result.Error }
            if ($Result.Code -ne 0) { return "exit code $($Result.Code)" }
            'nothing'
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
                Exit-WithError "$asset is damaged and cannot be read."
            }
            try {
                $entry = $null
                foreach ($item in $zip.Entries) {
                    $name = $item.FullName.Replace('\', '/')
                    $inside = $name -ceq "$($State.Folder)/" -or $name.StartsWith("$($State.Folder)/", [StringComparison]::Ordinal)
                    if (-not $inside -or $name.Contains(':') -or $name -match '(\A|/)\.\.(/|\z)') {
                        Exit-WithError "$asset contains paths outside its folder; refusing to extract it."
                    }
                    if ($item.PSObject.Properties['ExternalAttributes'] -and ((($item.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000)) {
                        Exit-WithError "$asset contains links; refusing to extract it."
                    }
                    if ($name -ceq $wanted) {
                        if ($entry) {
                            Exit-WithError "$asset contains $wanted more than once; refusing to extract it."
                        }
                        $entry = $item
                    }
                }
                if (-not $entry) {
                    Exit-WithError "$asset does not contain $wanted."
                }
                try {
                    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destination, $false)
                } catch {
                    Exit-WithError "$asset is damaged and cannot be extracted."
                }
            } finally {
                $zip.Dispose()
            }
            $result = Invoke-Binary $destination '--version'
            if (-not (Test-Reported $result)) {
                Exit-WithError "the downloaded agent-bridge.exe does not run on this system (it reported '$(Get-Reported $result)')."
            }
            $destination
        }

        function Write-Journal([string]$Phase) {
            $previous = if ($State.Installed) { $State.Installed } else { 'none' }
            $backupName = if ($State.Backup) { Split-Path -Leaf $State.Backup } else { '' }
            $text = "agent-bridge-install-journal=1`nphase=$Phase`nprevious=$previous`nprevious_sha256=$($State.PreviousSha)`n" +
                "target=$($State.Version)`ntarget_sha256=$($State.TargetSha)`nstaged=$(Split-Path -Leaf $State.Staged)`nbackup=$backupName`n"
            $temp = "$($State.Journal).tmp"
            [IO.File]::WriteAllText($temp, $text)
            if (Test-Path -LiteralPath $State.Journal) {
                [IO.File]::Replace($temp, $State.Journal, [NullString]::Value)
            } else {
                [IO.File]::Move($temp, $State.Journal)
            }
        }

        function Undo-Transaction([string]$Message, [string]$Outcome = 'nothing was changed.') {
            $State.Transaction = $false
            $problem = Repair-Transaction
            if ($problem) {
                Exit-WithError "$Message, and the previous state could not be put back: $problem" @(
                    "Run the installer again to finish restoring it. See $TransactionsDoc#manual-recovery")
            }
            Exit-WithError "$Message; $Outcome"
        }

        function Copy-NewFile([string]$Source, [string]$Destination) {
            $reader = [IO.File]::OpenRead($Source)
            try {
                $writer = New-Object IO.FileStream -ArgumentList $Destination, ([IO.FileMode]::CreateNew), ([IO.FileAccess]::Write), ([IO.FileShare]::None)
                try {
                    $reader.CopyTo($writer)
                } finally {
                    $writer.Dispose()
                }
            } finally {
                $reader.Dispose()
            }
        }

        function Install-Binary([string]$Candidate) {
            $binary = $State.Binary
            $suffix = [Guid]::NewGuid().ToString('N').Substring(0, 12)
            $State.Staged = Join-Path $State.Dir "agent-bridge.exe.new.$suffix"
            if ($State.Installed) {
                $State.Backup = Join-Path $State.Dir "agent-bridge.exe.old.$suffix"
                $State.PreviousSha = Get-FileSha256 $binary
            }
            $State.TargetSha = Get-FileSha256 $Candidate
            try {
                Write-Journal 'prepared'
            } catch {
                Remove-Leftover "$($State.Journal).tmp"
                Exit-WithError "could not write to $($State.Dir); nothing was changed: $(Get-ErrorMessage $_.Exception)"
            }
            $State.Transaction = $true
            try {
                Copy-NewFile $Candidate $State.Staged
            } catch {
                Undo-Transaction "could not write the new agent-bridge.exe to $($State.Dir): $(Get-ErrorMessage $_.Exception)"
            }
            if ((Get-FileSha256 $State.Staged) -cne $State.TargetSha) {
                Undo-Transaction "could not write the new agent-bridge.exe to $($State.Dir)"
            }
            $staged = Invoke-Binary $State.Staged '--version'
            if (-not (Test-Reported $staged)) {
                Undo-Transaction "the new agent-bridge.exe does not run from $($State.Dir) (it reported '$(Get-Reported $staged)')"
            }
            Assert-NotRunning
            if ($State.Installed) {
                try {
                    Invoke-WithRetry { [IO.File]::Move($binary, $State.Backup) }
                } catch {
                    Undo-Transaction "could not move $binary aside, it may be in use: $(Get-ErrorMessage $_.Exception)"
                }
            }
            try {
                Invoke-WithRetry { [IO.File]::Move($State.Staged, $binary) }
            } catch {
                Undo-Transaction "could not replace ${binary}: $(Get-ErrorMessage $_.Exception)"
            }
            $result = Invoke-Binary $binary '--version'
            if (-not (Test-Reported $result) -or (Get-FileSha256 $binary) -cne $State.TargetSha) {
                if ($State.Installed) {
                    Undo-Transaction 'the installed agent-bridge.exe did not start' "Agent Bridge $($State.Installed) was restored."
                }
                Undo-Transaction 'the installed agent-bridge.exe did not start' 'it was removed.'
            }
            try {
                Write-Journal 'committed'
            } catch {
                Undo-Transaction "could not record the new agent-bridge.exe in $($State.Dir)"
            }
            $State.Transaction = $false
            Close-Journal @($State.Backup)
        }

        function Test-StartedMeanwhile {
            $status = Invoke-Binary $State.Binary 'status --json'
            $status.Output -match '"running"\s*:\s*true' -and $status.Output -notmatch ('"version"\s*:\s*"' + [regex]::Escape($State.Version) + '"')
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
        }

        function Write-PathShadow {
            $found = Get-Command 'agent-bridge' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($found -and -not [string]::Equals([IO.Path]::GetFullPath($found.Path), $State.Binary, [StringComparison]::OrdinalIgnoreCase)) {
                Write-Line "Note: 'agent-bridge' runs $($found.Path), not $($State.Binary), because it comes first on PATH."
            }
        }

        function Invoke-PathConfiguration {
            $mutex = $null
            if (-not $State.NoModifyPath) {
                $mutex = Enter-PathLock
                if (-not $mutex) {
                    Write-Line 'Note: another installer or uninstaller kept the user PATH busy; it was not changed.'
                    $State.NoModifyPath = $true
                }
            }
            try {
                $pathState = Add-InstallDirToPath
            } catch {
                Write-Line "Note: the user PATH could not be updated: $(Get-ErrorMessage $_.Exception)"
                $pathState = 'manual'
            } finally {
                if ($mutex) {
                    Exit-PathLock $mutex
                }
            }
            switch ($pathState) {
                'added' {
                    Write-Step 'Updating PATH'
                    Complete-Step
                    Write-Line "  Added $($State.Dir) to your user PATH"
                    Sync-SessionPath
                }
                'present' { Sync-SessionPath }
            }
            Write-PathShadow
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
            if ($State.Transaction) {
                $State.Transaction = $false
                $problem = Repair-Transaction
                if ($problem) {
                    Write-Host "error: the interrupted installation could not be undone: $problem" -ForegroundColor Red
                    Write-Host "Run the installer again to finish it. See $TransactionsDoc#manual-recovery"
                }
            }
            if ($State.WorkDir -and (Test-Path -LiteralPath $State.WorkDir)) {
                try {
                    Invoke-WithRetry { Remove-Item -LiteralPath $State.WorkDir -Recurse -Force -ErrorAction Stop }
                } catch {
                    Write-Line "Note: $($State.WorkDir) could not be removed: $(Get-ErrorMessage $_.Exception)"
                }
            }
            Unlock-InstallDir
            if ($State.CreatedDir) {
                try {
                    [IO.Directory]::Delete($State.Dir, $false)
                } catch {
                    Write-Verbose "kept $($State.Dir): $($_.Exception.Message)"
                }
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
            Resolve-Release $platform
            Write-Line "Platform: $($platform.Label) ($($platform.Target))"
            Write-Line "Version: $($State.Version)"
            Write-Line ''

            Open-InstallDir
            Lock-InstallDir
            Repair-InstallDir
            Read-InstalledVersion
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
            Install-Binary $candidate
            Complete-Step

            $pathState = Invoke-PathConfiguration
            Write-Line ''
            switch ($action) {
                'update' { Write-Line "Agent Bridge updated from $($State.Installed) to $($State.Version)." }
                'downgrade' { Write-Line "Agent Bridge $($State.Version) installed in place of $($State.Installed)." }
                default { Write-Line "Agent Bridge $($State.Version) installed successfully." }
            }
            if ($State.Installed -and (Test-StartedMeanwhile)) {
                Write-Line ''
                Write-Line "Note: Agent Bridge was started while it was being updated, and still runs $($State.Installed)."
                Write-Line "Run '$(Get-StopCommand)' when your sessions allow it, then start it again to use $($State.Version)."
            }
            Write-NextStep $pathState
        }

        $code = 0
        $settled = $false
        try {
            Install-AgentBridge
            $settled = $true
        } catch {
            $settled = $true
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
            if (-not $settled) {
                if ($State.LineOpen) {
                    Write-Host 'interrupted'
                    $State.LineOpen = $false
                }
                Close-Installer
                $global:LASTEXITCODE = 130
                if ($PSCommandPath) {
                    $script:AgentBridgeInterrupted = $true
                }
            } else {
                Close-Installer
            }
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
} finally {
    if ($PSCommandPath -and $script:AgentBridgeInterrupted) {
        exit 130
    }
}
