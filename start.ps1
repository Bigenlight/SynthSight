<#
.SYNOPSIS
    SYNTH·SIGHT - one command to bring the whole demo up.

.DESCRIPTION
    Preflights Docker + the GPU, makes sure the Qwen3-VL weights are in the
    llama-cache volume, builds and starts both containers, waits for healthchecks,
    and opens the browser.

    Windows PowerShell 5.1 compatible on purpose: no '&&' / '||' pipeline chains,
    no ternary operator, no null-coalescing. Do not "modernize" this file.

.PARAMETER Variant
    '8b' (default) = Qwen3-VL-8B-Instruct Q4_K_M - measured at 8348 MiB on this
                     RTX 3080, leaving ~1.7GB of headroom.
    '4b'           = Qwen3-VL-4B-Instruct Q4_K_M (~3.3GB) - the VRAM escape hatch.
                     Frees ~1.8GB if the browser's WebGL contends with the model.
    Also settable with $env:VLM_VARIANT.

.PARAMETER SkipBuild
    Reuse the existing backend image (skip 'docker compose build').

.PARAMETER NoBrowser
    Do not open http://localhost:8000 at the end.

.EXAMPLE
    .\start.ps1

.EXAMPLE
    .\start.ps1 -Variant 4b
#>

[CmdletBinding()]
param(
    [ValidateSet('8b', '4b')]
    [string] $Variant,

    [switch] $SkipBuild,

    [switch] $NoBrowser
)

$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot

# This file is saved UTF-8 *with BOM* - Windows PowerShell 5.1 decodes .ps1 as
# the ANSI codepage without one, which turns the middle dot in SYNTH·SIGHT into
# mojibake. Keep the BOM. This line makes the legacy console render it too.
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

# ---------------------------------------------------------------------------
# Console helpers
# ---------------------------------------------------------------------------
function Write-Step {
    param([string] $Message)
    Write-Host ''
    Write-Host ">> $Message" -ForegroundColor Magenta
}

function Write-Ok {
    param([string] $Message)
    Write-Host "  [ok] $Message" -ForegroundColor Green
}

function Write-Warn {
    param([string] $Message)
    Write-Host "  [!]  $Message" -ForegroundColor Yellow
}

function Write-Fail {
    param([string] $Message)
    Write-Host ''
    Write-Host "  [x] $Message" -ForegroundColor Red
}

function Stop-With {
    param([string] $Message, [string[]] $Hints)
    Write-Fail $Message
    if ($Hints) {
        Write-Host ''
        foreach ($hint in $Hints) {
            Write-Host "      $hint" -ForegroundColor Gray
        }
    }
    Write-Host ''
    exit 1
}

Write-Host ''
Write-Host '  SYNTH·SIGHT' -ForegroundColor White
Write-Host '  local vision-language showcase - everything runs on your own GPU' -ForegroundColor DarkGray

# ---------------------------------------------------------------------------
# Model variant
# ---------------------------------------------------------------------------
if (-not $Variant) {
    if ($env:VLM_VARIANT) {
        $Variant = $env:VLM_VARIANT.ToLower()
    }
    else {
        $Variant = '8b'
    }
}
if ($Variant -ne '8b' -and $Variant -ne '4b') {
    Stop-With "Unknown VLM variant '$Variant'." @("Use -Variant 8b (default) or -Variant 4b.")
}

$HF_ROOT = 'https://huggingface.co'

if ($Variant -eq '4b') {
    $ModelRepo    = 'Qwen/Qwen3-VL-4B-Instruct-GGUF'
    $ModelFile    = 'model-4b.gguf'
    $MmprojFile   = 'mmproj-4b.gguf'
    $ModelUrl     = "$HF_ROOT/$ModelRepo/resolve/main/Qwen3-VL-4B-Instruct-Q4_K_M.gguf"
    $MmprojUrl    = "$HF_ROOT/$ModelRepo/resolve/main/mmproj-Qwen3-VL-4B-Instruct-F16.gguf"
    $ApproxSize   = '~4.3GB'
    Write-Host ''
    Write-Warn 'Running the 4B VRAM escape hatch (untested-but-planned fallback).'
}
else {
    $ModelRepo    = 'Qwen/Qwen3-VL-8B-Instruct-GGUF'
    $ModelFile    = 'model.gguf'
    $MmprojFile   = 'mmproj.gguf'
    $ModelUrl     = "$HF_ROOT/$ModelRepo/resolve/main/Qwen3-VL-8B-Instruct-Q4_K_M.gguf"
    $MmprojUrl    = "$HF_ROOT/$ModelRepo/resolve/main/mmproj-Qwen3-VL-8B-Instruct-F16.gguf"
    $ApproxSize   = '~6.2GB'
}

# docker-compose.yml interpolates these; the defaults in that file are exactly
# the locked 8B filenames, so the 8b path changes nothing about the container.
$env:LLM_MODEL_FILE  = $ModelFile
$env:LLM_MMPROJ_FILE = $MmprojFile

# ---------------------------------------------------------------------------
# 1. Preflight - Docker
# ---------------------------------------------------------------------------
Write-Step 'Preflight: Docker'

$dockerCmd = Get-Command docker -ErrorAction SilentlyContinue
if (-not $dockerCmd) {
    Stop-With 'The `docker` command was not found.' @(
        'Install Docker Desktop: https://www.docker.com/products/docker-desktop/',
        'Then reopen PowerShell so PATH picks it up.'
    )
}

docker info 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) {
    Stop-With 'Docker is installed but the daemon is not responding.' @(
        'Start Docker Desktop and wait until the whale icon stops animating,',
        'then run .\start.ps1 again.',
        '',
        'If it is already running, check: Settings > General > "Use the WSL 2 based engine".'
    )
}
Write-Ok 'Docker daemon is up'

docker compose version 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) {
    Stop-With '`docker compose` (v2) is unavailable.' @(
        'This project needs Compose v2 for depends_on/service_healthy and --wait.',
        'Update Docker Desktop to a current release.'
    )
}
Write-Ok 'Compose v2 available'

# ---------------------------------------------------------------------------
# 2. Preflight - GPU
# ---------------------------------------------------------------------------
Write-Step 'Preflight: GPU'

$smiCmd = Get-Command nvidia-smi -ErrorAction SilentlyContinue
if (-not $smiCmd) {
    Stop-With 'nvidia-smi was not found on the host.' @(
        'This demo runs the VLM on the GPU (-ngl 99); there is no CPU fallback that is',
        'fast enough to be worth showing. Install/repair the NVIDIA driver, reboot,',
        'and try again.'
    )
}

$smi = & nvidia-smi --query-gpu=name,memory.total,memory.used,driver_version --format=csv,noheader 2>&1
if ($LASTEXITCODE -ne 0) {
    Stop-With 'nvidia-smi failed to query the GPU.' @(
        "Output: $smi",
        'Reinstall or repair the NVIDIA driver, then reboot.'
    )
}

$gpuLine = ($smi | Select-Object -First 1).ToString().Trim()
Write-Ok "GPU: $gpuLine"

# Parse free VRAM so we can warn BEFORE a 6GB load fails at the CUDA allocator.
$fields = $gpuLine -split ','
if ($fields.Count -ge 3) {
    $totalMiB = [int](($fields[1] -replace '[^0-9]', ''))
    $usedMiB  = [int](($fields[2] -replace '[^0-9]', ''))
    $freeMiB  = $totalMiB - $usedMiB

    Write-Host "       VRAM: $usedMiB MiB used / $totalMiB MiB total ($freeMiB MiB free)" -ForegroundColor DarkGray

    $needMiB = 6800
    if ($Variant -eq '4b') { $needMiB = 4600 }

    if ($freeMiB -lt $needMiB) {
        Write-Warn "Only $freeMiB MiB free; the $Variant model wants roughly $needMiB MiB."
        Write-Host '       Close GPU-hungry apps (games, other browsers, Stable Diffusion) first.' -ForegroundColor DarkGray
        if ($Variant -eq '8b') {
            Write-Host '       Or use the escape hatch:  .\start.ps1 -Variant 4b' -ForegroundColor DarkGray
        }
    }
}

# ---------------------------------------------------------------------------
# 3. Model weights in the llama-cache volume
# ---------------------------------------------------------------------------
Write-Step 'Model weights (docker volume: llama-cache)'

docker volume create llama-cache | Out-Null
if ($LASTEXITCODE -ne 0) {
    Stop-With 'Could not create the `llama-cache` docker volume.' @('Is the daemon still up?')
}
Write-Ok 'volume llama-cache ready'

function Get-ModelFile {
    param(
        [string] $FileName,
        [string] $Url,
        [string] $Label
    )

    # test -f first: this is a no-op on a machine that already has the weights.
    # -C - resumes a partial file; -f makes curl exit non-zero on an HTTP error
    # instead of cheerfully writing a 404 page into model.gguf.
    $shell = 'test -f /models/' + $FileName + ' && echo "__CACHED__" || curl -L -f --retry 5 --retry-delay 2 -C - -o /models/' + $FileName + ' "' + $Url + '"'

    Write-Host "  fetching $Label -> /models/$FileName" -ForegroundColor DarkGray

    $output = docker run --rm -v llama-cache:/models curlimages/curl:latest sh -c $shell 2>&1
    $code = $LASTEXITCODE

    if ($code -ne 0) {
        Write-Fail "Download of $Label failed (curl exit $code)."
        Write-Host ''
        Write-Host "      URL: $Url" -ForegroundColor Gray
        Write-Host ''
        Write-Host '      If this is a 404, the GGUF filenames on HuggingFace were renamed.' -ForegroundColor Gray
        Write-Host '      List the repo and pick the Q4_K_M and mmproj-F16 entries:' -ForegroundColor Gray
        Write-Host ''
        Write-Host "        curl -s $HF_ROOT/api/models/$ModelRepo | ConvertFrom-Json | Select -Expand siblings" -ForegroundColor Gray
        Write-Host ''
        Write-Host '      Expected sizes (8B): model 5,027,784,800 bytes, mmproj 1,159,029,824 bytes.' -ForegroundColor Gray
        Write-Host '      Then re-run this script with the corrected URL.' -ForegroundColor Gray
        Write-Host ''
        Write-Host "      Last output:`n$output" -ForegroundColor DarkGray
        Write-Host ''
        exit 1
    }

    if ($output -match '__CACHED__') {
        Write-Ok "$Label already in the volume - skipped"
    }
    else {
        Write-Ok "$Label downloaded"
    }
}

Write-Host "  first run downloads $ApproxSize and may take 10-15 min; later runs are instant." -ForegroundColor DarkGray

Get-ModelFile -FileName $ModelFile  -Url $ModelUrl  -Label "$Variant text weights (Q4_K_M)"
Get-ModelFile -FileName $MmprojFile -Url $MmprojUrl -Label "$Variant vision projector (mmproj F16)"

# ---------------------------------------------------------------------------
# 4. Build + start
# ---------------------------------------------------------------------------
Write-Step 'Starting the stack (docker compose up -d --wait)'
Write-Host '  The llm container loads ~6GB of weights before it reports healthy;' -ForegroundColor DarkGray
Write-Host '  the first build also compiles the frontend and bakes ~850MB of CV weights.' -ForegroundColor DarkGray
Write-Host '  Patience: up to a few minutes on a cold start.' -ForegroundColor DarkGray
Write-Host ''

if ($SkipBuild) {
    docker compose up -d --wait
}
else {
    docker compose up -d --build --wait
}

if ($LASTEXITCODE -ne 0) {
    Write-Fail 'docker compose up failed (or a healthcheck never went green).'
    Write-Host ''
    Write-Host '      Look at the logs - the llm container is the usual suspect:' -ForegroundColor Gray
    Write-Host '        docker compose logs llm --tail 80' -ForegroundColor Gray
    Write-Host '        docker compose logs backend --tail 80' -ForegroundColor Gray
    Write-Host ''
    Write-Host '      Common causes:' -ForegroundColor Gray
    Write-Host '        - GPU passthrough broken. Verify with:' -ForegroundColor Gray
    Write-Host '            docker run --rm --gpus all nvidia/cuda:12.6.0-base-ubuntu22.04 nvidia-smi' -ForegroundColor Gray
    Write-Host '        - Out of VRAM. Close other GPU apps, or:  .\start.ps1 -Variant 4b' -ForegroundColor Gray
    Write-Host '        - Port 8000 or 8090 already taken:' -ForegroundColor Gray
    Write-Host '            Get-NetTCPConnection -LocalPort 8000 -State Listen' -ForegroundColor Gray
    Write-Host ''
    exit 1
}

Write-Ok 'llm container healthy (model loaded on the GPU)'
Write-Ok 'backend container healthy (API + frontend bundle)'

# ---------------------------------------------------------------------------
# 5. Report + open
# ---------------------------------------------------------------------------
Write-Step 'Ready'

$post = & nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader 2>&1
if ($LASTEXITCODE -eq 0) {
    Write-Host "  VRAM now: $(($post | Select-Object -First 1).ToString().Trim())" -ForegroundColor DarkGray
}

Write-Host ''
Write-Host '  demo   http://localhost:8000' -ForegroundColor White
Write-Host '  llm    http://localhost:8090/health   (llama.cpp, debug only)' -ForegroundColor DarkGray
Write-Host '  api    http://localhost:8000/api/docs' -ForegroundColor DarkGray
Write-Host ''
Write-Host '  Use localhost - NOT a LAN IP. getUserMedia needs a secure context,' -ForegroundColor DarkGray
Write-Host '  so the webcam silently dies on http://192.168.x.x.' -ForegroundColor DarkGray
Write-Host ''
Write-Host '  stop:  docker compose down        (weights stay in the llama-cache volume)' -ForegroundColor DarkGray
Write-Host ''

if (-not $NoBrowser) {
    Start-Process 'http://localhost:8000'
}
