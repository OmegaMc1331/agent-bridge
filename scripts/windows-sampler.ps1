# Samples a Windows machine while a qualification run goes on, one JSON line every few seconds, so
# that a slow answer can be set against what the machine was short of at that moment: processor
# (queue length, privileged and interrupt time), memory (available, committed, paging), each disk
# (latency, queue, idle time), the run's own processes (daemon, harness, fixture, Git), and every
# half minute the processes that used the most processor and disk, by name only. It stops when the
# stop file appears, then adds the System log's warnings and errors of the period.
#
# The counters are opened by their English names through .NET, which finds them whatever the
# language of Windows (Get-Counter only knows the localised names).
#
#   pwsh -NoProfile -File scripts/windows-sampler.ps1 -Out system.jsonl -StopFile stop [-Seconds 5]
param(
    [Parameter(Mandatory)] [string] $Out,
    [Parameter(Mandatory)] [string] $StopFile,
    [int] $Seconds = 5
)
$ErrorActionPreference = 'Stop'

function New-Counter($category, $counter, $instance = '') {
    $opened = New-Object System.Diagnostics.PerformanceCounter($category, $counter, $instance, $true)
    [void]$opened.NextValue()
    $opened
}

$counters = [ordered]@{
    processorPercent = New-Counter 'Processor' '% Processor Time' '_Total'
    privilegedPercent = New-Counter 'Processor' '% Privileged Time' '_Total'
    interruptPercent = New-Counter 'Processor' '% Interrupt Time' '_Total'
    processorQueue = New-Counter 'System' 'Processor Queue Length'
    contextSwitchesPerSecond = New-Counter 'System' 'Context Switches/sec'
    processes = New-Counter 'System' 'Processes'
    threads = New-Counter 'System' 'Threads'
    availableMiB = New-Counter 'Memory' 'Available MBytes'
    committedBytes = New-Counter 'Memory' 'Committed Bytes'
    commitLimitBytes = New-Counter 'Memory' 'Commit Limit'
    pagesPerSecond = New-Counter 'Memory' 'Pages/sec'
    pageReadsPerSecond = New-Counter 'Memory' 'Page Reads/sec'
    pagingFilePercent = New-Counter 'Paging File' '% Usage' '_Total'
}
$disks = [ordered]@{}
foreach ($disk in (New-Object System.Diagnostics.PerformanceCounterCategory('PhysicalDisk')).GetInstanceNames() | Sort-Object) {
    $disks[$disk] = [ordered]@{
        readSeconds = New-Counter 'PhysicalDisk' 'Avg. Disk sec/Read' $disk
        writeSeconds = New-Counter 'PhysicalDisk' 'Avg. Disk sec/Write' $disk
        queue = New-Counter 'PhysicalDisk' 'Current Disk Queue Length' $disk
        idlePercent = New-Counter 'PhysicalDisk' '% Idle Time' $disk
        writesPerSecond = New-Counter 'PhysicalDisk' 'Disk Writes/sec' $disk
    }
}
$ours = 'agent-bridge', 'node', 'bridge-fixture', 'git'

function Write-Line($line) {
    [IO.File]::AppendAllText($Out, (ConvertTo-Json $line -Compress -Depth 5) + "`n")
}

function Read-Value($counter) {
    [Math]::Round($counter.NextValue(), 4)
}

# Processor time of every process by id, to turn into a share of one processor between two samples.
function Read-Processes {
    $read = @{}
    foreach ($process in Get-Process) {
        try {
            $read[$process.Id] = [ordered]@{ name = $process.ProcessName; cpuMs = $process.TotalProcessorTime.TotalMilliseconds; handles = $process.HandleCount; privateBytes = $process.PrivateMemorySize64 }
        } catch {
            # A process that ended meanwhile, or one this account may not read.
        }
    }
    $read
}

function Read-Transfers {
    $read = @{}
    foreach ($process in Get-CimInstance Win32_Process -Property ProcessId, Name, ReadTransferCount, WriteTransferCount) {
        $read[[int]$process.ProcessId] = [ordered]@{ name = $process.Name; bytes = [double]$process.ReadTransferCount + [double]$process.WriteTransferCount }
    }
    $read
}

$startedAt = Get-Date
$defender = try {
    $status = Get-MpComputerStatus
    [ordered]@{ realTimeProtection = $status.RealTimeProtectionEnabled; onAccessProtection = $status.OnAccessProtectionEnabled; runningMode = "$($status.AMRunningMode)" }
} catch { "unavailable: $($_.Exception.Message)" }
Write-Line ([ordered]@{ kind = 'start'; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); processors = [Environment]::ProcessorCount; disks = @($disks.Keys); defender = $defender })

$clock = [Diagnostics.Stopwatch]::StartNew()
$previous = $null
$before = Read-Processes
$transfersBefore = Read-Transfers
$transfersAt = 0
$round = 0
Start-Sleep -Seconds $Seconds
while (-not (Test-Path $StopFile)) {
    $began = $clock.ElapsedMilliseconds
    $line = [ordered]@{
        kind = 'sample'
        at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        # Time since the previous sample began: well above the period, this sampler did not run either.
        sinceMs = if ($null -eq $previous) { $null } else { $began - $previous }
    }
    $interval = if ($null -eq $previous) { $Seconds * 1000 } else { $began - $previous }
    $previous = $began
    try {
        $machine = [ordered]@{}
        foreach ($name in $counters.Keys) { $machine[$name] = Read-Value $counters[$name] }
        $line.machine = $machine
        $line.disks = [ordered]@{}
        foreach ($disk in $disks.Keys) {
            $values = [ordered]@{}
            foreach ($name in $disks[$disk].Keys) { $values[$name] = Read-Value $disks[$disk][$name] }
            $line.disks[$disk] = $values
        }
        $after = Read-Processes
        $shares = foreach ($id in $after.Keys) {
            if ($before.ContainsKey($id) -and $before[$id].name -eq $after[$id].name) {
                [pscustomobject]@{ name = $after[$id].name; percent = [Math]::Round(100 * ($after[$id].cpuMs - $before[$id].cpuMs) / $interval, 1); handles = $after[$id].handles; privateBytes = $after[$id].privateBytes }
            }
        }
        $line.run = [ordered]@{}
        foreach ($name in $ours) {
            $mine = @($shares | Where-Object { $_.name -eq $name })
            $line.run[$name] = [ordered]@{
                count = $mine.Count
                percent = [Math]::Round((($mine | Measure-Object -Property percent -Sum).Sum + 0), 1)
                handles = [int](($mine | Measure-Object -Property handles -Sum).Sum + 0)
                privateBytes = [double](($mine | Measure-Object -Property privateBytes -Sum).Sum + 0)
            }
        }
        $before = $after
        if ($round % [Math]::Max(1, [int](30 / $Seconds)) -eq 0) {
            $line.topProcessor = @($shares | Sort-Object percent -Descending | Select-Object -First 6 | ForEach-Object { [ordered]@{ name = $_.name; percent = $_.percent } })
            $transfers = Read-Transfers
            $seconds = ($clock.ElapsedMilliseconds - $transfersAt) / 1000
            $transfersAt = $clock.ElapsedMilliseconds
            $rates = foreach ($id in $transfers.Keys) {
                if ($transfersBefore.ContainsKey($id)) { [pscustomobject]@{ name = $transfers[$id].name; bytesPerSecond = [Math]::Round(($transfers[$id].bytes - $transfersBefore[$id].bytes) / $seconds) } }
            }
            $line.topDisk = @($rates | Sort-Object bytesPerSecond -Descending | Select-Object -First 4)
            $transfersBefore = $transfers
        }
    } catch {
        $line.error = $_.Exception.Message
    }
    $line.tookMs = $clock.ElapsedMilliseconds - $began
    Write-Line $line
    $round++
    $left = $Seconds * 1000 - ($clock.ElapsedMilliseconds - $began)
    if ($left -gt 0) { Start-Sleep -Milliseconds $left }
}

$events = try {
    @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Level = 1, 2, 3; StartTime = $startedAt } -MaxEvents 300 -ErrorAction Stop |
            ForEach-Object { [ordered]@{ at = $_.TimeCreated.ToUniversalTime().ToString('o'); level = $_.Level; provider = $_.ProviderName; id = $_.Id } })
} catch { @() }
Write-Line ([ordered]@{ kind = 'end'; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); systemLog = @($events) })
