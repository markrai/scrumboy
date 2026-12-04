param(
    [string]$BaselineARevision = 'd36b5393c78d7f82ec03048da34fb2aad55ace85',
    [string]$BaselineBRevision = '91f548e2cdea6123d58317403d51aba028be584e',
    [Parameter(Mandatory)]
    [string]$ExpandedAdmissionSnapshot,
    [Parameter(Mandatory)]
    [string]$CurrentSnapshot,
    [string]$OutputDirectory = '',
    [ValidateRange(2, 20)]
    [int]$StartupIterations = 5,
    [ValidateRange(5, 500)]
    [int]$LatencyIterations = 30,
    [ValidateRange(0, 600)]
    [int]$IdleWarmupSeconds = 30,
    [ValidateRange(60, 7200)]
    [int]$IdleObservationSeconds = 660,
    [ValidateRange(100, 10000)]
    [int]$SampleIntervalMilliseconds = 1000
)

$ErrorActionPreference = 'Stop'
$repositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$ExpandedAdmissionSnapshot = (Resolve-Path -LiteralPath $ExpandedAdmissionSnapshot).Path
$CurrentSnapshot = (Resolve-Path -LiteralPath $CurrentSnapshot).Path
foreach ($snapshot in @($ExpandedAdmissionSnapshot, $CurrentSnapshot)) {
    if (Test-Path -LiteralPath (Join-Path $snapshot 'internal\httpapi\web\node_modules')) {
        throw "source snapshot contains internal/httpapi/web/node_modules: $snapshot"
    }
}
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
    $OutputDirectory = Join-Path $repositoryRoot ('.tmp\attachment-footprint-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
}
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
$sourceRoot = Join-Path $OutputDirectory 'sources'
$binaryRoot = Join-Path $OutputDirectory 'bin'
$runtimeRoot = Join-Path $OutputDirectory 'runtime'
$logRoot = Join-Path $OutputDirectory 'logs'

function Assert-Within {
    param([string]$Root, [string]$Target, [string]$Label)
    $rootPath = [IO.Path]::GetFullPath($Root).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
    $targetPath = [IO.Path]::GetFullPath($Target)
    if ($targetPath -ne $rootPath -and -not $targetPath.StartsWith($rootPath + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw "$Label is outside $rootPath`: $targetPath"
    }
}

Assert-Within -Root $repositoryRoot -Target $OutputDirectory -Label 'qualification output'
New-Item -ItemType Directory -Force -Path $sourceRoot, $binaryRoot, $runtimeRoot, $logRoot | Out-Null

if (-not ('ScrumboyQualification.NativeMethods' -as [type])) {
    Add-Type @'
using System;
using System.Runtime.InteropServices;
namespace ScrumboyQualification {
    [StructLayout(LayoutKind.Sequential)]
    public struct IO_COUNTERS {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }
    public static class NativeMethods {
        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool GetProcessIoCounters(IntPtr processHandle, out IO_COUNTERS counters);
    }
}
'@
}

function Get-ProcessIO {
    param([Diagnostics.Process]$Process)
    $counters = New-Object ScrumboyQualification.IO_COUNTERS
    if (-not [ScrumboyQualification.NativeMethods]::GetProcessIoCounters($Process.Handle, [ref]$counters)) {
        throw "GetProcessIoCounters failed for process $($Process.Id)"
    }
    return $counters
}

function Get-Percentile {
    param([double[]]$Values, [double]$Percentile)
    if ($Values.Count -eq 0) { return $null }
    $ordered = @($Values | Sort-Object)
    $index = [Math]::Max(0, [Math]::Ceiling($Percentile * $ordered.Count) - 1)
    return [Math]::Round([double]$ordered[$index], 3)
}

function Get-Summary {
    param([double[]]$Values)
    return [ordered]@{
        median = Get-Percentile -Values $Values -Percentile 0.5
        p95 = Get-Percentile -Values $Values -Percentile 0.95
        mean = $(if ($Values.Count) { [Math]::Round(($Values | Measure-Object -Average).Average, 4) } else { $null })
        maximum = $(if ($Values.Count) { [Math]::Round(($Values | Measure-Object -Maximum).Maximum, 4) } else { $null })
        samples = $Values.Count
    }
}

function Get-FreePort {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    try { return ([Net.IPEndPoint]$listener.LocalEndpoint).Port } finally { $listener.Stop() }
}

function Start-QualifiedInstance {
    param(
        [string]$Binary,
        [string]$Name,
        [string]$DataDirectory,
        [int]$Port,
        [bool]$AttachmentsEnabled
    )
    Assert-Within -Root $OutputDirectory -Target $DataDirectory -Label 'instance data directory'
    New-Item -ItemType Directory -Force -Path $DataDirectory | Out-Null
    $instanceHome = Join-Path $DataDirectory 'home'
    $temp = Join-Path $DataDirectory 'tmp'
    New-Item -ItemType Directory -Force -Path $instanceHome, $temp | Out-Null
    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $Binary
    $psi.WorkingDirectory = $repositoryRoot
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.Environment.Clear()
    foreach ($key in @('PATH', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT')) {
        $value = [Environment]::GetEnvironmentVariable($key)
        if (-not [string]::IsNullOrWhiteSpace($value)) { $psi.Environment[$key] = $value }
    }
    $settings = [ordered]@{
        LANG = 'C'
        TZ = 'UTC'
        HOME = $instanceHome
        USERPROFILE = $instanceHome
        APPDATA = (Join-Path $instanceHome 'AppData\Roaming')
        LOCALAPPDATA = (Join-Path $instanceHome 'AppData\Local')
        TEMP = $temp
        TMP = $temp
        TMPDIR = $temp
        NO_PROXY = '127.0.0.1,localhost'
        SCRUMBOY_MODE = 'full'
        SCRUMBOY_MARKDOWN_NOTES_ENABLED = '1'
        SCRUMBOY_INLINE_IMAGES_ENABLED = '0'
        SCRUMBOY_ATTACHMENTS_ENABLED = $(if ($AttachmentsEnabled) { 'true' } else { 'false' })
        SCRUMBOY_ATTACHMENT_ALLOW_ALL_TYPES = 'false'
        DATA_DIR = $DataDirectory
        SQLITE_PATH = (Join-Path $DataDirectory 'app.db')
        BIND_ADDR = "127.0.0.1:$Port"
        SCRUMBOY_TLS_CERT = (Join-Path $DataDirectory 'no-cert')
        SCRUMBOY_TLS_KEY = (Join-Path $DataDirectory 'no-key')
    }
    foreach ($entry in $settings.GetEnumerator()) { $psi.Environment[$entry.Key] = [string]$entry.Value }
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $psi
    if (-not $process.Start()) { throw "failed to start $Name" }
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
    return [pscustomobject]@{
        Name = $Name
        Process = $process
        Url = "http://127.0.0.1:$Port"
        DataDirectory = $DataDirectory
        Stdout = $stdout
        Stderr = $stderr
        LogStem = Join-Path $logRoot $Name
    }
}

function Stop-QualifiedInstance {
    param($Instance)
    if ($null -eq $Instance) { return }
    $process = $Instance.Process
    if (-not $process.HasExited) {
        $process.Kill($true)
        if (-not $process.WaitForExit(10000)) { throw "process $($process.Id) did not stop" }
    }
    [IO.File]::WriteAllText($Instance.LogStem + '.stdout.log', $Instance.Stdout.GetAwaiter().GetResult())
    [IO.File]::WriteAllText($Instance.LogStem + '.stderr.log', $Instance.Stderr.GetAwaiter().GetResult())
    $process.Dispose()
}

function Wait-Ready {
    param($Instance, [int]$TimeoutMilliseconds = 120000)
    $client = [Net.Http.HttpClient]::new()
    $watch = [Diagnostics.Stopwatch]::StartNew()
    try {
        while ($watch.ElapsedMilliseconds -lt $TimeoutMilliseconds) {
            if ($Instance.Process.HasExited) { throw "$($Instance.Name) exited during startup" }
            try {
                $response = $client.GetAsync($Instance.Url + '/api/auth/status').GetAwaiter().GetResult()
                if ($response.IsSuccessStatusCode) {
                    $response.Dispose()
                    $watch.Stop()
                    return $watch.Elapsed.TotalMilliseconds
                }
                $response.Dispose()
            } catch {}
            Start-Sleep -Milliseconds 50
        }
        throw "timeout waiting for $($Instance.Url)"
    } finally {
        $client.Dispose()
    }
}

function New-SessionClient {
    param([string]$BaseUrl)
    $cookies = [Net.CookieContainer]::new()
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.CookieContainer = $cookies
    $client = [Net.Http.HttpClient]::new($handler)
    $client.BaseAddress = [Uri]$BaseUrl
    return [pscustomobject]@{ Client = $client; Handler = $handler }
}

function Invoke-Json {
    param($Session, [string]$Method, [string]$Path, $Body = $null)
    $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::new($Method), $Path)
    $request.Headers.TryAddWithoutValidation('X-Scrumboy', '1') | Out-Null
    if ($null -ne $Body) {
        $json = $Body | ConvertTo-Json -Depth 12 -Compress
        $request.Content = [Net.Http.StringContent]::new($json, [Text.Encoding]::UTF8, 'application/json')
    }
    try {
        $response = $Session.Client.SendAsync($request).GetAwaiter().GetResult()
        $raw = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        if (-not $response.IsSuccessStatusCode) { throw "$Method $Path returned $([int]$response.StatusCode): $raw" }
        if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
        return $raw | ConvertFrom-Json
    } finally {
        if ($null -ne $response) { $response.Dispose() }
        $request.Dispose()
    }
}

function Initialize-Workload {
    param($Session)
    Invoke-Json -Session $Session -Method POST -Path '/api/auth/bootstrap' -Body @{
        email = 'attachment-footprint@example.com'
        password = 'qualification-password-123'
        name = 'Attachment Footprint'
    } | Out-Null
    $project = Invoke-Json -Session $Session -Method POST -Path '/api/projects' -Body @{ name = 'Attachment Footprint Qualification' }
    for ($index = 1; $index -le 24; $index++) {
        Invoke-Json -Session $Session -Method POST -Path "/api/board/$($project.slug)/todos" -Body @{
            title = "Deterministic story $index"
            body = "Deterministic qualification body $index"
        } | Out-Null
    }
    return [string]$project.slug
}

function Measure-Latencies {
    param($Session, [string]$Slug)
    foreach ($discard in 1..5) {
        Invoke-Json -Session $Session -Method GET -Path "/api/board/$Slug" | Out-Null
        Invoke-Json -Session $Session -Method GET -Path "/api/board/$Slug/todos/1" | Out-Null
    }
    $board = @()
    $story = @()
    for ($index = 0; $index -lt $LatencyIterations; $index++) {
        $watch = [Diagnostics.Stopwatch]::StartNew()
        Invoke-Json -Session $Session -Method GET -Path "/api/board/$Slug" | Out-Null
        $watch.Stop()
        $board += $watch.Elapsed.TotalMilliseconds
        $watch.Restart()
        Invoke-Json -Session $Session -Method GET -Path "/api/board/$Slug/todos/1" | Out-Null
        $watch.Stop()
        $story += $watch.Elapsed.TotalMilliseconds
    }
    return [ordered]@{ boardMilliseconds = Get-Summary $board; storyMilliseconds = Get-Summary $story }
}

function Measure-FrontendTransfer {
    param($Session)
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $queue = [Collections.Generic.Queue[Uri]]::new()
    $queue.Enqueue([Uri]::new($Session.Client.BaseAddress, '/'))
    $resources = @()
    [int64]$coldBytes = 0
    while ($queue.Count -gt 0) {
        $uri = $queue.Dequeue()
        if (-not $seen.Add($uri.AbsoluteUri)) { continue }
        $response = $Session.Client.GetAsync($uri).GetAwaiter().GetResult()
        try {
            if (-not $response.IsSuccessStatusCode) { throw "frontend resource $uri returned $([int]$response.StatusCode)" }
            $bytes = $response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
            $coldBytes += $bytes.LongLength
            $entry = [ordered]@{
                uri = $uri.AbsoluteUri
                etag = $(if ($null -ne $response.Headers.ETag) { $response.Headers.ETag.ToString() } else { $null })
                modified = $(if ($null -ne $response.Content.Headers.LastModified) { $response.Content.Headers.LastModified.Value.ToString('R') } else { $null })
            }
            $resources += $entry
            $text = [Text.Encoding]::UTF8.GetString($bytes)
            if ($uri.AbsolutePath -eq '/') {
                foreach ($match in [regex]::Matches($text, '(?:src|href)=["'']([^"''#]+)["'']', 'IgnoreCase')) {
                    $reference = $match.Groups[1].Value
                    if ($reference.StartsWith('/') -and -not $reference.StartsWith('//')) { $queue.Enqueue([Uri]::new($uri, $reference)) }
                }
            }
            if ($uri.AbsolutePath.EndsWith('.js')) {
                foreach ($match in [regex]::Matches($text, '(?:from\s*|import\s*\(|import\s*)["'']([^"'']+\.js(?:\?[^"'']*)?)["'']')) {
                    $reference = $match.Groups[1].Value
                    if ($reference.StartsWith('.') -or $reference.StartsWith('/')) { $queue.Enqueue([Uri]::new($uri, $reference)) }
                }
            }
        } finally {
            $response.Dispose()
        }
    }
    [int64]$warmBytes = 0
    [int]$notModified = 0
    foreach ($resource in $resources) {
        $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Get, $resource.uri)
        if ($null -ne $resource.etag) { $request.Headers.TryAddWithoutValidation('If-None-Match', $resource.etag) | Out-Null }
        if ($null -ne $resource.modified) { $request.Headers.TryAddWithoutValidation('If-Modified-Since', $resource.modified) | Out-Null }
        $response = $Session.Client.SendAsync($request).GetAwaiter().GetResult()
        try {
            if ([int]$response.StatusCode -eq 304) { $notModified++; continue }
            if (-not $response.IsSuccessStatusCode) { throw "warm frontend resource $($resource.uri) returned $([int]$response.StatusCode)" }
            $warmBytes += ($response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()).LongLength
        } finally {
            $response.Dispose()
            $request.Dispose()
        }
    }
    return [ordered]@{
        resourceCount = $resources.Count
        coldBodyBytes = $coldBytes
        warmRevalidationBodyBytes = $warmBytes
        notModifiedResponses = $notModified
    }
}

function Measure-Idle {
    param($Instance, [string]$Configuration)
    if ($IdleWarmupSeconds -gt 0) { Start-Sleep -Seconds $IdleWarmupSeconds }
    $process = $Instance.Process
    $process.Refresh()
    $ioStart = Get-ProcessIO $process
    $lastCPU = $process.TotalProcessorTime.TotalSeconds
    $lastTime = [DateTime]::UtcNow
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $samples = @()
    while ($watch.Elapsed.TotalSeconds -lt $IdleObservationSeconds) {
        Start-Sleep -Milliseconds $SampleIntervalMilliseconds
        if ($process.HasExited) { throw "$Configuration exited during idle qualification" }
        $process.Refresh()
        $now = [DateTime]::UtcNow
        $cpu = $process.TotalProcessorTime.TotalSeconds
        $elapsed = ($now - $lastTime).TotalSeconds
        $cpuPercent = if ($elapsed -gt 0) { (($cpu - $lastCPU) / $elapsed) * 100.0 } else { 0.0 }
        $samples += [pscustomobject]@{
            Configuration = $Configuration
            ElapsedSeconds = [Math]::Round($watch.Elapsed.TotalSeconds, 3)
            ProcessUptimeSeconds = [Math]::Round(($now - $process.StartTime.ToUniversalTime()).TotalSeconds, 3)
            CpuPercentOneCore = [Math]::Round($cpuPercent, 4)
            WorkingSetMiB = [Math]::Round($process.WorkingSet64 / 1MB, 4)
            PrivateMiB = [Math]::Round($process.PrivateMemorySize64 / 1MB, 4)
            Threads = $process.Threads.Count
            Handles = $process.HandleCount
        }
        $lastCPU = $cpu
        $lastTime = $now
    }
    $process.Refresh()
    $ioEnd = Get-ProcessIO $process
    $steady = @($samples | Where-Object { $_.ProcessUptimeSeconds -lt 50 -or ($_.ProcessUptimeSeconds -gt 80 -and $_.ProcessUptimeSeconds -lt 580) -or $_.ProcessUptimeSeconds -gt 630 })
    $reconcile = @($samples | Where-Object { $_.ProcessUptimeSeconds -ge 50 -and $_.ProcessUptimeSeconds -le 80 })
    $sweep = @($samples | Where-Object { $_.ProcessUptimeSeconds -ge 580 -and $_.ProcessUptimeSeconds -le 630 })
    return [pscustomobject]@{
        Samples = $samples
        Summary = [ordered]@{
            all = Get-IdleWindowSummary $samples
            steadyState = Get-IdleWindowSummary $steady
            assetReconcileWindow = Get-IdleWindowSummary $reconcile
            assetAndAttachmentOrphanSweepWindow = Get-IdleWindowSummary $sweep
            diskActivity = [ordered]@{
                readBytes = [uint64]($ioEnd.ReadTransferCount - $ioStart.ReadTransferCount)
                writeBytes = [uint64]($ioEnd.WriteTransferCount - $ioStart.WriteTransferCount)
                readOperations = [uint64]($ioEnd.ReadOperationCount - $ioStart.ReadOperationCount)
                writeOperations = [uint64]($ioEnd.WriteOperationCount - $ioStart.WriteOperationCount)
            }
            goHeapAndGoroutines = 'unavailable without adding a production diagnostic surface'
        }
    }
}

function Get-IdleWindowSummary {
    param([object[]]$Samples)
    return [ordered]@{
        cpuPercentOneCore = Get-Summary @($Samples | ForEach-Object { [double]$_.CpuPercentOneCore })
        workingSetMiB = Get-Summary @($Samples | ForEach-Object { [double]$_.WorkingSetMiB })
        privateMiB = Get-Summary @($Samples | ForEach-Object { [double]$_.PrivateMiB })
        threads = Get-Summary @($Samples | ForEach-Object { [double]$_.Threads })
        handles = Get-Summary @($Samples | ForEach-Object { [double]$_.Handles })
    }
}

function Build-Binary {
    param([string]$Source, [string]$Name)
    $binary = Join-Path $binaryRoot ($Name + '.exe')
    Push-Location $Source
    try {
        & go build -trimpath -o $binary ./cmd/scrumboy
        if ($LASTEXITCODE -ne 0) { throw "go build failed for $Name" }
    } finally {
        Pop-Location
    }
    return [pscustomobject]@{ Path = $binary; SizeBytes = (Get-Item -LiteralPath $binary).Length }
}

$worktrees = @()
$allSamples = @()
$results = @()
try {
    foreach ($baseline in @(
        @{ Name = 'A'; Revision = $BaselineARevision },
        @{ Name = 'B'; Revision = $BaselineBRevision }
    )) {
        $source = Join-Path $sourceRoot $baseline.Name
        & git -C $repositoryRoot worktree add --detach $source $baseline.Revision
        if ($LASTEXITCODE -ne 0) { throw "failed to create worktree $($baseline.Name)" }
        $worktrees += $source
    }
    $builds = [ordered]@{
        A = Build-Binary -Source (Join-Path $sourceRoot 'A') -Name 'A-pre-attachments'
        B = Build-Binary -Source (Join-Path $sourceRoot 'B') -Name 'B-attachment-foundation'
        C = Build-Binary -Source $ExpandedAdmissionSnapshot -Name 'C-expanded-admission'
        Current = Build-Binary -Source $CurrentSnapshot -Name 'current-master-switch'
    }
    foreach ($worktree in $worktrees) {
        Assert-Within -Root $sourceRoot -Target $worktree -Label 'temporary worktree'
        & git -C $repositoryRoot worktree remove --force $worktree
        if ($LASTEXITCODE -ne 0) { throw "failed to remove worktree $worktree" }
    }
    $worktrees = @()

    $configurations = @(
        @{ Name = 'A'; Binary = $builds.A; AttachmentsEnabled = $true; Revision = $BaselineARevision },
        @{ Name = 'B'; Binary = $builds.B; AttachmentsEnabled = $true; Revision = $BaselineBRevision },
        @{ Name = 'C'; Binary = $builds.C; AttachmentsEnabled = $true; Revision = 'expanded-admission snapshot' },
        @{ Name = 'D'; Binary = $builds.Current; AttachmentsEnabled = $true; Revision = 'current snapshot, master enabled' },
        @{ Name = 'E'; Binary = $builds.Current; AttachmentsEnabled = $false; Revision = 'current snapshot, master disabled' }
    )
    foreach ($configuration in $configurations) {
        Write-Host "Qualifying $($configuration.Name)"
        $cold = @()
        $warm = @()
        for ($iteration = 1; $iteration -le $StartupIterations; $iteration++) {
            $data = Join-Path $runtimeRoot "$($configuration.Name)-startup-$iteration"
            $port = Get-FreePort
            $instance = Start-QualifiedInstance -Binary $configuration.Binary.Path -Name "$($configuration.Name)-cold-$iteration" -DataDirectory $data -Port $port -AttachmentsEnabled $configuration.AttachmentsEnabled
            try { $cold += Wait-Ready $instance } finally { Stop-QualifiedInstance $instance }
            $instance = Start-QualifiedInstance -Binary $configuration.Binary.Path -Name "$($configuration.Name)-warm-$iteration" -DataDirectory $data -Port $port -AttachmentsEnabled $configuration.AttachmentsEnabled
            try { $warm += Wait-Ready $instance } finally { Stop-QualifiedInstance $instance }
        }
        $data = Join-Path $runtimeRoot "$($configuration.Name)-measurement"
        $port = Get-FreePort
        $instance = Start-QualifiedInstance -Binary $configuration.Binary.Path -Name "$($configuration.Name)-measurement" -DataDirectory $data -Port $port -AttachmentsEnabled $configuration.AttachmentsEnabled
        try {
            $null = Wait-Ready $instance
            $session = New-SessionClient $instance.Url
            try {
                $slug = Initialize-Workload $session
                $frontend = Measure-FrontendTransfer $session
                $latencies = Measure-Latencies $session $slug
                $idle = Measure-Idle $instance $configuration.Name
                $allSamples += $idle.Samples
                $results += [pscustomobject][ordered]@{
                    configuration = $configuration.Name
                    revision = $configuration.Revision
                    attachmentsEnabled = $configuration.AttachmentsEnabled
                    binarySizeBytes = $configuration.Binary.SizeBytes
                    coldStartupMilliseconds = Get-Summary $cold
                    warmStartupMilliseconds = Get-Summary $warm
                    frontendTransfer = $frontend
                    latency = $latencies
                    idle = $idle.Summary
                }
            } finally {
                $session.Client.Dispose()
                $session.Handler.Dispose()
            }
        } finally {
            Stop-QualifiedInstance $instance
        }
    }
    $metadata = [ordered]@{
        measuredAtUtc = [DateTime]::UtcNow.ToString('o')
        repositoryRoot = $repositoryRoot
        expandedAdmissionSnapshot = $ExpandedAdmissionSnapshot
        currentSnapshot = $CurrentSnapshot
        goVersion = (& go version)
        operatingSystem = [Environment]::OSVersion.VersionString
        logicalProcessors = [Environment]::ProcessorCount
        startupIterations = $StartupIterations
        latencyIterations = $LatencyIterations
        idleWarmupSeconds = $IdleWarmupSeconds
        idleObservationSeconds = $IdleObservationSeconds
        sampleIntervalMilliseconds = $SampleIntervalMilliseconds
    }
    [pscustomobject]@{ metadata = $metadata; results = $results } | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath (Join-Path $OutputDirectory 'results.json') -Encoding UTF8
    $allSamples | Export-Csv -LiteralPath (Join-Path $OutputDirectory 'samples.csv') -NoTypeInformation -Encoding UTF8
    $results | Select-Object configuration, attachmentsEnabled, binarySizeBytes,
        @{n='ColdStartupMedianMs';e={$_.coldStartupMilliseconds.median}},
        @{n='WarmStartupMedianMs';e={$_.warmStartupMilliseconds.median}},
        @{n='IdleCpuMedian';e={$_.idle.steadyState.cpuPercentOneCore.median}},
        @{n='IdleCpuP95';e={$_.idle.steadyState.cpuPercentOneCore.p95}},
        @{n='WorkingSetMedianMiB';e={$_.idle.steadyState.workingSetMiB.median}},
        @{n='PrivateMedianMiB';e={$_.idle.steadyState.privateMiB.median}},
        @{n='BoardMedianMs';e={$_.latency.boardMilliseconds.median}},
        @{n='StoryMedianMs';e={$_.latency.storyMilliseconds.median}} |
        Export-Csv -LiteralPath (Join-Path $OutputDirectory 'summary.csv') -NoTypeInformation -Encoding UTF8
    Write-Host "Qualification results: $(Join-Path $OutputDirectory 'results.json')"
} finally {
    foreach ($worktree in $worktrees) {
        if (Test-Path -LiteralPath $worktree) {
            Assert-Within -Root $sourceRoot -Target $worktree -Label 'temporary worktree cleanup'
            & git -C $repositoryRoot worktree remove --force $worktree
        }
    }
}
