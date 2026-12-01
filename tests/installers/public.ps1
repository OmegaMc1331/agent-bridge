# Install the published release with the documented command, use it, and
# uninstall it. Runs on a clean CI machine after publication.
#
#   ./tests/installers/public.ps1 -Expected <version>

[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingInvokeExpression', '', Justification = 'Runs the documented one-line commands exactly as people do.')]
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Expected
)

Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'

$base = 'https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main'
$dir = Join-Path $env:LOCALAPPDATA 'AgentBridge\bin'
$binary = Join-Path $dir 'agent-bridge.exe'
$data = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AgentBridge'

function Assert-That([bool]$Condition, [string]$Message) {
    if (-not $Condition) {
        throw "public install check failed: $Message"
    }
}

function Test-UserPath {
    $entries = [Environment]::GetEnvironmentVariable('Path', 'User') -split ';'
    @($entries | Where-Object { $_.TrimEnd('\') -eq $dir }).Count
}

Invoke-RestMethod "$base/install.ps1" | Invoke-Expression
Assert-That ($LASTEXITCODE -eq 0) "the installer failed with code $LASTEXITCODE"
Assert-That (Test-Path -LiteralPath $binary) "$binary was not installed"
Assert-That ((Get-Command agent-bridge).Source -eq $binary) 'this session does not find agent-bridge on PATH'
Assert-That ((& agent-bridge --version) -eq "agent-bridge $Expected") "the installed version is not $Expected"
Assert-That ((Test-UserPath) -eq 1) 'the user PATH does not hold the install directory exactly once'

& agent-bridge start --port 47811
Assert-That ($LASTEXITCODE -eq 0) 'agent-bridge did not start'
Assert-That ((& agent-bridge status --json) -match '"running":true') 'agent-bridge is not running'
$again = Invoke-RestMethod "$base/install.ps1" | Invoke-Expression 6>&1 | Out-String
Assert-That ($again -match "Agent Bridge $([regex]::Escape($Expected)) is already installed") 'running the installer again did not report the installed version'
Assert-That ((Test-UserPath) -eq 1) 'running the installer again changed the user PATH'
Invoke-RestMethod "$base/uninstall.ps1" | Invoke-Expression
Assert-That ($LASTEXITCODE -eq 1) 'the uninstaller removed a running Agent Bridge'
Assert-That ((& agent-bridge status --json) -match '"running":true') 'the installers stopped agent-bridge'
& agent-bridge stop --yes

Invoke-RestMethod "$base/uninstall.ps1" | Invoke-Expression
Assert-That ($LASTEXITCODE -eq 0) "the uninstaller failed with code $LASTEXITCODE"
Assert-That (-not (Test-Path -LiteralPath $binary)) "the uninstaller left $binary"
Assert-That ((Test-UserPath) -eq 0) 'the uninstaller left the install directory on the user PATH'
Assert-That (Test-Path -LiteralPath (Join-Path $data 'agent-bridge.db')) 'the uninstaller did not keep the database'
Write-Output "The published installer and uninstaller work for Agent Bridge $Expected."
