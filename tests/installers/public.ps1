# Install the published release with the documented command, use it, and
# uninstall it. Runs on a clean CI machine after publication.
#
#   ./tests/installers/public.ps1 -Expected <version> [-Stable <latest stable version>] [-Previous <earlier pre-release>]
#
# For a pre-release, -Stable is the latest stable release: the documented
# command must install it, the pre-release is installed over it only when asked
# for by version, keeping the data, and going back to the stable release takes
# -AllowDowngrade and opens the same data. With -Previous (1.0.0-rc.1), that
# pre-release is installed by version over the stable release first and used,
# the expected one is installed over it, and the Antigravity profile, which
# 1.0.0-rc.2 adds to existing installations, must be there afterwards, also once
# back on the stable release.

[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingInvokeExpression', '', Justification = 'Runs the documented one-line commands exactly as people do.')]
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Expected,
    [string]$Stable = '',
    [string]$Previous = ''
)

Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'

$base = 'https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main'
$dir = Join-Path $env:LOCALAPPDATA 'AgentBridge\bin'
$binary = Join-Path $dir 'agent-bridge.exe'
$data = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AgentBridge'
# Out-String wraps at the console's width (120 on the hosted runners), which split
# "newer than the latest stable release (...)" across two lines.
$width = 4096

function Assert-That([bool]$Condition, [string]$Message) {
    if (-not $Condition) {
        throw "public install check failed: $Message"
    }
}

function Test-UserPath {
    $entries = [Environment]::GetEnvironmentVariable('Path', 'User') -split ';'
    @($entries | Where-Object { $_.TrimEnd('\') -eq $dir }).Count
}

if (-not $Stable) { $Stable = $Expected }
$candidate = $Expected -ne $Stable

# The options are written out as in the documented commands. Splatted from a
# hashtable, a switch arrives as -AllowDowngrade:$true, and Windows PowerShell 5.1
# hands its value on through the installer's @args as a separate positional
# argument, which the installer rejects.
function Install-Version([string]$Version, [switch]$AllowDowngrade) {
    $installer = [scriptblock]::Create((Invoke-RestMethod "$base/install.ps1"))
    if ($AllowDowngrade) {
        & $installer -Version $Version -AllowDowngrade 6>&1 | Out-String -Width $width
    } else {
        & $installer -Version $Version 6>&1 | Out-String -Width $width
    }
}

Invoke-RestMethod "$base/install.ps1" | Invoke-Expression
Assert-That ($LASTEXITCODE -eq 0) "the installer failed with code $LASTEXITCODE"
Assert-That (Test-Path -LiteralPath $binary) "$binary was not installed"
Assert-That ((Get-Command agent-bridge).Source -eq $binary) 'this session does not find agent-bridge on PATH'
if ($candidate) {
    Assert-That ((& agent-bridge --version) -eq "agent-bridge $Stable") "the documented command did not install the stable $Stable"
    & agent-bridge start --port 47811
    & agent-bridge stop --yes
    Assert-That (Test-Path -LiteralPath (Join-Path $data 'agent-bridge.db')) 'the stable release wrote no database'
    if ($Previous) {
        $earlier = Install-Version $Previous
        Assert-That ((& agent-bridge --version) -eq "agent-bridge $Previous") "installing $Previous by version failed:`n$earlier"
        & agent-bridge start --port 47811
        & agent-bridge stop --yes
    }
    Assert-That ((Install-Version $Expected) -match 'is a pre-release') "the installer did not say $Expected is a pre-release"
    $default = Invoke-RestMethod "$base/install.ps1" | Invoke-Expression 6>&1 | Out-String -Width $width
    Assert-That ($default -match "newer than the latest stable release \($([regex]::Escape($Stable))\)") "the documented command did not leave $Expected alone:`n$default"
}
Assert-That ((& agent-bridge --version) -eq "agent-bridge $Expected") "the installed version is not $Expected"
Assert-That ((Test-UserPath) -eq 1) 'the user PATH does not hold the install directory exactly once'

& agent-bridge start --port 47811
Assert-That ($LASTEXITCODE -eq 0) 'agent-bridge did not start'
Assert-That ((& agent-bridge status --json) -match '"running":true') 'agent-bridge is not running'
if ($Previous) {
    & agent-bridge profiles export antigravity | Out-Null
    Assert-That ($LASTEXITCODE -eq 0) "Antigravity was not added on the way from $Previous"
}
if ($candidate) {
    $again = Install-Version $Expected
} else {
    $again = Invoke-RestMethod "$base/install.ps1" | Invoke-Expression 6>&1 | Out-String -Width $width
}
Assert-That ($again -match "Agent Bridge $([regex]::Escape($Expected)) is already installed") "running the installer again did not report the installed version:`n$again"
Assert-That ((Test-UserPath) -eq 1) 'running the installer again changed the user PATH'
Invoke-RestMethod "$base/uninstall.ps1" | Invoke-Expression
Assert-That ($LASTEXITCODE -eq 1) 'the uninstaller removed a running Agent Bridge'
Assert-That ((& agent-bridge status --json) -match '"running":true') 'the installers stopped agent-bridge'
& agent-bridge stop --yes

if ($candidate) {
    $back = Install-Version $Stable -AllowDowngrade
    Assert-That ((& agent-bridge --version) -eq "agent-bridge $Stable") "going back did not install ${Stable}:`n$back"
    & agent-bridge start --port 47811
    Assert-That ((& agent-bridge status --json) -match '"running":true') "$Stable did not start on the data $Expected used"
    if ($Previous) {
        & agent-bridge profiles export antigravity | Out-Null
        Assert-That ($LASTEXITCODE -eq 0) "$Stable lost the Antigravity profile"
    }
    & agent-bridge stop --yes
}

Invoke-RestMethod "$base/uninstall.ps1" | Invoke-Expression
Assert-That ($LASTEXITCODE -eq 0) "the uninstaller failed with code $LASTEXITCODE"
Assert-That (-not (Test-Path -LiteralPath $binary)) "the uninstaller left $binary"
Assert-That ((Test-UserPath) -eq 0) 'the uninstaller left the install directory on the user PATH'
Assert-That (Test-Path -LiteralPath (Join-Path $data 'agent-bridge.db')) 'the uninstaller did not keep the database'
Write-Output "The published installer and uninstaller work for Agent Bridge $Expected."
