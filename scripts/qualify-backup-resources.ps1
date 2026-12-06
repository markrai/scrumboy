param(
    [ValidateSet('All', 'Metadata', 'Aggregate', 'DefaultBudget')]
    [string]$Workload = 'All',

    [ValidateRange(1, 2)]
    [int]$ConcurrentSlots = 2,

    [ValidateRange(2048, 1048576)]
    [int]$TargetHostMemoryMiB = 4096,

    [ValidateRange(512, 1048576)]
    [int]$ReservedMemoryMiB = 2048
)

$ErrorActionPreference = 'Stop'

if ($ReservedMemoryMiB -ge $TargetHostMemoryMiB) {
    throw 'ReservedMemoryMiB must be smaller than TargetHostMemoryMiB.'
}

$repositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$qualificationRoot = Join-Path ([IO.Path]::GetTempPath()) ('scrumboy-backup-qualification-' + [Guid]::NewGuid().ToString('N'))
$testBinary = Join-Path $qualificationRoot 'backuparchive.test.exe'
$processBudgetBytes = [int64]($TargetHostMemoryMiB - $ReservedMemoryMiB) * 1MB

$workloads = [ordered]@{
    Metadata = '^BenchmarkOpenArchiveEntryMetadata/entries_500000$'
    Aggregate = '^BenchmarkValidateScrumboyArchive/aggregate_100000_attachments$'
    DefaultBudget = '^BenchmarkValidateScrumboyArchive/project_default_1gib$'
}

if ($Workload -eq 'All') {
    $selectedWorkloads = @($workloads.Keys)
} else {
    $selectedWorkloads = @($Workload)
}

function Invoke-QualificationWorkload {
    param(
        [Parameter(Mandatory)]
        [string]$Name,

        [Parameter(Mandatory)]
        [string]$BenchmarkPattern
    )

    $processes = @()
    $stopwatch = [Diagnostics.Stopwatch]::StartNew()
    try {
        for ($slot = 1; $slot -le $ConcurrentSlots; $slot++) {
            $stdout = Join-Path $qualificationRoot ("{0}-{1}.stdout.log" -f $Name, $slot)
            $stderr = Join-Path $qualificationRoot ("{0}-{1}.stderr.log" -f $Name, $slot)
            $arguments = @(
                '-test.run=^$'
                "-test.bench=$BenchmarkPattern"
                '-test.benchmem'
                '-test.benchtime=1x'
                '-test.count=1'
            )
            $processes += Start-Process -FilePath $testBinary -ArgumentList $arguments -PassThru `
                -RedirectStandardOutput $stdout -RedirectStandardError $stderr -WindowStyle Hidden
        }

        [int64]$peakCombinedWorkingSet = 0
        $peakWorkingSetByProcess = @{}
        foreach ($process in $processes) {
            $peakWorkingSetByProcess[$process.Id] = [int64]0
        }
        while ($processes.Where({ -not $_.HasExited }).Count -gt 0) {
            [int64]$combinedWorkingSet = 0
            foreach ($process in $processes) {
                if (-not $process.HasExited) {
                    try {
                        $process.Refresh()
                        $combinedWorkingSet += $process.WorkingSet64
                        if ($process.PeakWorkingSet64 -gt $peakWorkingSetByProcess[$process.Id]) {
                            $peakWorkingSetByProcess[$process.Id] = $process.PeakWorkingSet64
                        }
                    } catch {
                        # A process may exit between HasExited and Refresh. Exit status is checked below.
                    }
                }
            }
            if ($combinedWorkingSet -gt $peakCombinedWorkingSet) {
                $peakCombinedWorkingSet = $combinedWorkingSet
            }
            Start-Sleep -Milliseconds 100
        }

        foreach ($process in $processes) {
            $process.WaitForExit()
            try {
                $process.Refresh()
                if ($process.PeakWorkingSet64 -gt $peakWorkingSetByProcess[$process.Id]) {
                    $peakWorkingSetByProcess[$process.Id] = $process.PeakWorkingSet64
                }
            } catch {
                # The sampled peak remains available when an exited process cannot be refreshed.
            }
        }
        $stopwatch.Stop()

        foreach ($slot in 1..$ConcurrentSlots) {
            $stdout = Join-Path $qualificationRoot ("{0}-{1}.stdout.log" -f $Name, $slot)
            $stderr = Join-Path $qualificationRoot ("{0}-{1}.stderr.log" -f $Name, $slot)
            Write-Host "--- $Name slot $slot stdout ---"
            Get-Content -LiteralPath $stdout
            if ((Get-Item -LiteralPath $stderr).Length -gt 0) {
                Write-Host "--- $Name slot $slot stderr ---"
                Get-Content -LiteralPath $stderr
            }
        }

        $failed = @($processes.Where({ $_.ExitCode -ne 0 }))
        [int64]$sumIndividualPeakWorkingSets = 0
        foreach ($peak in $peakWorkingSetByProcess.Values) {
            $sumIndividualPeakWorkingSets += $peak
        }
        $qualificationPeak = [Math]::Max($peakCombinedWorkingSet, $sumIndividualPeakWorkingSets)
        $sampledPeakMiB = [Math]::Round($peakCombinedWorkingSet / 1MB, 2)
        $conservativePeakMiB = [Math]::Round($sumIndividualPeakWorkingSets / 1MB, 2)
        $budgetMiB = [Math]::Round($processBudgetBytes / 1MB, 2)
        [pscustomobject]@{
            Workload = $Name
            ConcurrentSlots = $ConcurrentSlots
            ElapsedSeconds = [Math]::Round($stopwatch.Elapsed.TotalSeconds, 2)
            SampledPeakCombinedWorkingSetMiB = $sampledPeakMiB
            SumOfIndividualPeakWorkingSetsMiB = $conservativePeakMiB
            TargetProcessBudgetMiB = $budgetMiB
            WithinTargetBudget = $qualificationPeak -le $processBudgetBytes
            ExitCodes = ($processes.ExitCode -join ',')
        } | Format-List

        if ($failed.Count -ne 0) {
            throw "$Name failed in $($failed.Count) qualification process(es)."
        }
        if ($qualificationPeak -gt $processBudgetBytes) {
            throw "$Name used a conservative $conservativePeakMiB MiB across both slots, exceeding the $budgetMiB MiB process budget for the modeled host."
        }
    } finally {
        foreach ($process in $processes) {
            if (-not $process.HasExited) {
                $process.Kill($true)
            }
            $process.Dispose()
        }
    }
}

New-Item -ItemType Directory -Path $qualificationRoot | Out-Null
try {
    Push-Location $repositoryRoot
    try {
        & go test -c -o $testBinary ./internal/backuparchive
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to compile backuparchive qualification binary (exit $LASTEXITCODE)."
        }
        foreach ($name in $selectedWorkloads) {
            Invoke-QualificationWorkload -Name $name -BenchmarkPattern $workloads[$name]
        }
    } finally {
        Pop-Location
    }
} finally {
    if (Test-Path -LiteralPath $qualificationRoot) {
        Remove-Item -LiteralPath $qualificationRoot -Recurse -Force
    }
}
