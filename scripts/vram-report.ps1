<#
.SYNOPSIS
    Timestamped VRAM snapshot for the SYNTH-SIGHT stack, with a headroom verdict.

.DESCRIPTION
    The whole build is a 10GB VRAM balancing act: Qwen3-VL-8B Q4_K_M + mmproj F16 +
    4096-ctx q8_0 KV measures 8348 MiB with a real image turn in flight, leaving ~1704 MiB
    for the Windows compositor, Chrome's WebGL (three.js + one downsampled Bloom) and
    MediaPipe's WebGL delegate. This script tells you where you actually are.

    Reference measurements taken on THIS machine (RTX 3080, 10240 MiB, driver 595.95):
      idle, no containers ............ ~1560-1760 MiB used   (~8.5 GB free)
      VLM loaded, no turn ............  8212 MiB used        (~2.0 GB free)
      VLM after a 768px image turn ...  8348 MiB used        (~1.7 GB free)

    Verdict thresholds (on FREE memory):
      >= 800 MiB ... OK
      <  800 MiB ... WARN      -> escape hatch 1 (pose CPU delegate + lite model)
      <  400 MiB ... CRITICAL  -> escape hatch 1, then escape hatch 2 (Qwen3-VL-4B)

    The measurement that matters most is the one nobody took during research: run this
    WHILE Chrome is open on the pose section with the camera running AND a chat turn in
    flight. Use -Samples to catch the peak.

.PARAMETER Samples
    Number of snapshots to take. Default 1.

.PARAMETER IntervalSeconds
    Delay between snapshots when -Samples > 1. Default 2.

.EXAMPLE
    .\scripts\vram-report.ps1

.EXAMPLE
    # Watch the peak while you drive the demo in the browser for ~30s:
    .\scripts\vram-report.ps1 -Samples 15 -IntervalSeconds 2

.NOTES
    Windows PowerShell 5.1 compatible: no `&&` / `||` chains, no ternary.
    Exit codes: 0 = report produced, 1 = nvidia-smi unavailable.
#>
[CmdletBinding()]
param(
    [ValidateRange(1, 3600)] [int] $Samples         = 1,
    [ValidateRange(1, 60)]   [int] $IntervalSeconds = 2
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$WARN_MIB     = 800
$CRITICAL_MIB = 400

# ---------------------------------------------------------------------------

function Test-NvidiaSmi {
    $cmd = Get-Command nvidia-smi -ErrorAction SilentlyContinue
    if ($cmd) { return $true }
    # Standard Windows driver location, in case it is not on PATH.
    $fallback = Join-Path $env:SystemDrive 'Windows\System32\nvidia-smi.exe'
    if (Test-Path $fallback) { return $true }
    return $false
}

function Get-MiB {
    param([string] $Csv)   # e.g. "8348 MiB"
    if ([string]::IsNullOrWhiteSpace($Csv)) { return -1 }
    $t = $Csv.Trim() -replace '\s*MiB\s*$', ''
    $n = 0
    if ([int]::TryParse($t, [ref]$n)) { return $n }
    return -1
}

function Get-GpuMemory {
    $line = (& nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader 2>&1 | Out-String).Trim()
    if ([string]::IsNullOrWhiteSpace($line)) { return $null }
    $first = ($line -split "`n")[0]
    $parts = $first -split ','
    if ($parts.Count -lt 2) { return $null }
    $used  = Get-MiB $parts[0]
    $total = Get-MiB $parts[1]
    if ($used -lt 0 -or $total -lt 0) { return $null }
    return [pscustomobject]@{ UsedMiB = $used; TotalMiB = $total; FreeMiB = ($total - $used) }
}

function Get-GpuProcesses {
    # NOTE: on Windows the GPU runs in WDDM mode, where nvidia-smi cannot attribute memory
    # to a PID - used_memory comes back as "[N/A]" for every row. We surface that honestly
    # rather than printing a fake number; the Used total above is the trustworthy figure.
    $rows = New-Object System.Collections.ArrayList
    $out = (& nvidia-smi --query-compute-apps=pid,used_memory --format=csv,noheader 2>&1 | Out-String)
    foreach ($line in ($out -split "`n")) {
        $t = $line.Trim()
        if ($t.Length -eq 0) { continue }
        if ($t -match '(?i)^no running|not supported.*process') { continue }
        $parts = $t -split ','
        if ($parts.Count -lt 2) { continue }

        $pid_ = 0
        if (-not [int]::TryParse($parts[0].Trim(), [ref]$pid_)) { continue }
        $mem = Get-MiB $parts[1]

        $memText = 'n/a'
        if ($mem -ge 0) { $memText = [string]$mem }

        $name = 'unknown'
        $proc = Get-Process -Id $pid_ -ErrorAction SilentlyContinue
        if ($proc) { $name = $proc.ProcessName }

        $null = $rows.Add([pscustomobject]@{
            PID        = $pid_
            Process    = $name
            'Used MiB' = $memText
            SortKey    = $mem
        })
    }
    return $rows
}

function Write-Snapshot {
    param([int] $Index, [int] $Of)

    $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    $mem = Get-GpuMemory
    if ($null -eq $mem) {
        Write-Host ("  [{0}] nvidia-smi returned no parseable memory line." -f $stamp) -ForegroundColor Red
        return $null
    }

    $header = "  GPU MEMORY  $stamp"
    if ($Of -gt 1) { $header = "  GPU MEMORY  $stamp   (sample $Index/$Of)" }
    Write-Host ''
    Write-Host $header -ForegroundColor Cyan

    $pct = [math]::Round(100.0 * $mem.UsedMiB / [math]::Max($mem.TotalMiB, 1), 1)

    # a small ASCII gauge, 40 cells
    $cells = [int][math]::Round(40.0 * $mem.UsedMiB / [math]::Max($mem.TotalMiB, 1))
    if ($cells -gt 40) { $cells = 40 }
    if ($cells -lt 0)  { $cells = 0 }
    $bar = ('#' * $cells) + ('.' * (40 - $cells))

    $barColor = 'Green'
    if ($mem.FreeMiB -lt $WARN_MIB)     { $barColor = 'Yellow' }
    if ($mem.FreeMiB -lt $CRITICAL_MIB) { $barColor = 'Red' }

    $table = @(
        [pscustomobject]@{ Field = 'Used';  MiB = $mem.UsedMiB;  GiB = [math]::Round($mem.UsedMiB / 1024.0, 2) }
        [pscustomobject]@{ Field = 'Free';  MiB = $mem.FreeMiB;  GiB = [math]::Round($mem.FreeMiB / 1024.0, 2) }
        [pscustomobject]@{ Field = 'Total'; MiB = $mem.TotalMiB; GiB = [math]::Round($mem.TotalMiB / 1024.0, 2) }
    )
    $table | Format-Table -AutoSize | Out-String | Write-Host

    Write-Host ("  [{0}] {1}% used" -f $bar, $pct) -ForegroundColor $barColor

    $procs = Get-GpuProcesses
    Write-Host ''
    Write-Host ("  GPU PROCESSES ({0} attached)" -f $procs.Count) -ForegroundColor Cyan
    if ($procs.Count -eq 0) {
        Write-Host '    (none reported - containerized llama.cpp is inside WSL2 and does not appear' -ForegroundColor DarkGray
        Write-Host '     as a host PID; trust the Used total above.)' -ForegroundColor DarkGray
    }
    else {
        $withMem = @($procs | Where-Object { $_.SortKey -ge 0 })
        if ($withMem.Count -eq 0) {
            # WDDM: no per-PID attribution available. Show the biggest offenders by identity
            # only, so you can still spot "Zoom is open" / "three Chromes are open".
            $procs |
                Sort-Object Process |
                Select-Object -First 12 -Property PID, Process, 'Used MiB' |
                Format-Table -AutoSize | Out-String | Write-Host
            if ($procs.Count -gt 12) {
                Write-Host ("    ... and {0} more." -f ($procs.Count - 12)) -ForegroundColor DarkGray
            }
            Write-Host '    Per-process MiB is "n/a": Windows runs the GPU in WDDM mode, where nvidia-smi' -ForegroundColor DarkGray
            Write-Host '    cannot attribute memory to a PID. The Used total above is the real number.' -ForegroundColor DarkGray
            Write-Host '    This list is still useful: spot camera/GPU hogs (Zoom, Teams, OBS, extra Chromes)' -ForegroundColor DarkGray
            Write-Host '    and close them before demoing.' -ForegroundColor DarkGray
        }
        else {
            $withMem |
                Sort-Object -Property SortKey -Descending |
                Select-Object -Property PID, Process, 'Used MiB' |
                Format-Table -AutoSize | Out-String | Write-Host
        }
    }

    return $mem
}

function Write-Verdict {
    param([int] $FreeMiB, [int] $UsedMiB)

    Write-Host '  VERDICT' -ForegroundColor Cyan

    # Where are we relative to the measured reference points?
    $state = 'unrecognized state'
    if ($UsedMiB -lt 2600)                          { $state = 'idle-ish (~1.6GB baseline: compositor + Docker Desktop, VLM NOT loaded)' }
    if ($UsedMiB -ge 2600 -and $UsedMiB -lt 7600)   { $state = 'partially loaded (VLM still mapping weights, or a non-VLM app is on the GPU)' }
    if ($UsedMiB -ge 7600 -and $UsedMiB -le 8700)   { $state = 'VLM loaded, matches the measured 8212-8348 MiB reference' }
    if ($UsedMiB -gt 8700)                          { $state = 'above the measured VLM reference - browser WebGL / MediaPipe are also resident' }
    Write-Host ("    State:     {0}" -f $state) -ForegroundColor Gray
    Write-Host  '    Reference: idle ~1.6GB | VLM loaded 8212 MiB | VLM + one 768px image turn 8348 MiB (free 1704 MiB)' -ForegroundColor DarkGray

    if ($FreeMiB -lt $CRITICAL_MIB) {
        Write-Host ("    CRITICAL:  only {0} MiB free (< {1}). WebGL context loss is imminent." -f $FreeMiB, $CRITICAL_MIB) -ForegroundColor Red
        Write-Host '               Escape hatch 1: flip the pose section quality/compat toggle to CPU' -ForegroundColor Red
        Write-Host '                               (CPU delegate + pose_landmarker_lite.task frees the MediaPipe WebGL footprint).' -ForegroundColor Red
        Write-Host '               Escape hatch 2: swap the VLM to Qwen3-VL-4B-Instruct Q4_K_M (~3.3GB, frees ~1.8GB)' -ForegroundColor Red
        Write-Host '                               per the README - then docker compose up -d --wait.' -ForegroundColor Red
        Write-Host '               Also: close every other browser tab and any GPU app (games, OBS, Photoshop).' -ForegroundColor Red
        return
    }
    if ($FreeMiB -lt $WARN_MIB) {
        Write-Host ("    WARN:      {0} MiB free (< {1}). Demo will probably survive, but there is no slack." -f $FreeMiB, $WARN_MIB) -ForegroundColor Yellow
        Write-Host '               Pre-emptive fix: flip the pose section quality/compat toggle to CPU (escape hatch 1).' -ForegroundColor Yellow
        Write-Host '               If it drops under 400 MiB, go to Qwen3-VL-4B (escape hatch 2).' -ForegroundColor Yellow
        return
    }
    Write-Host ("    OK:        {0} MiB free (>= {1}). Headroom is fine." -f $FreeMiB, $WARN_MIB) -ForegroundColor Green
}

# ---------------------------------------------------------------------------

Write-Host ''
Write-Host '  SYNTH-SIGHT VRAM report' -ForegroundColor Cyan
Write-Host '  --------------------------------------------------------------' -ForegroundColor DarkGray

if (-not (Test-NvidiaSmi)) {
    Write-Host '  nvidia-smi was not found on PATH.' -ForegroundColor Red
    Write-Host '  Install/repair the NVIDIA driver, or add C:\Windows\System32 to PATH.' -ForegroundColor DarkGray
    Write-Host ''
    exit 1
}

$minFree = [int]::MaxValue
$maxUsed = 0
$samplesTaken = 0

for ($i = 1; $i -le $Samples; $i++) {
    $mem = Write-Snapshot -Index $i -Of $Samples
    if ($null -ne $mem) {
        $samplesTaken++
        if ($mem.FreeMiB -lt $minFree) { $minFree = $mem.FreeMiB }
        if ($mem.UsedMiB -gt $maxUsed) { $maxUsed = $mem.UsedMiB }
    }
    if ($i -lt $Samples) { Start-Sleep -Seconds $IntervalSeconds }
}

if ($samplesTaken -eq 0) {
    Write-Host ''
    Write-Host '  nvidia-smi produced no usable output.' -ForegroundColor Red
    Write-Host ''
    exit 1
}

Write-Host ''
if ($Samples -gt 1) {
    Write-Host ("  PEAK over {0} samples: {1} MiB used / {2} MiB free (worst case)" -f $samplesTaken, $maxUsed, $minFree) -ForegroundColor White
    Write-Host ''
}

Write-Verdict -FreeMiB $minFree -UsedMiB $maxUsed

Write-Host ''
Write-Host '  Record the free-VRAM number from a run taken WITH the browser on the pose section' -ForegroundColor DarkGray
Write-Host '  and a chat turn in flight into docs\DEMO-RUNBOOK.md - that concurrent measurement' -ForegroundColor DarkGray
Write-Host '  is the single biggest unknown in this build.' -ForegroundColor DarkGray
Write-Host ''
exit 0
