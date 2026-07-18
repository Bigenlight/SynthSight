<#
.SYNOPSIS
    End-to-end integration smoke test for the SYNTH-SIGHT local showcase stack.

.DESCRIPTION
    Run this AFTER `docker compose up -d --wait` (or after .\start.ps1).

    Nine checks, printed in order as [PASS] / [FAIL] / [SKIP]:
      1. GPU passthrough        docker run --gpus all ... nvidia-smi  ->  "RTX 3080"
      2. LLM health             GET  http://localhost:8090/health           -> 200
      3. LLM vision round-trip  POST http://localhost:8090/v1/chat/completions with a
                                64x64 solid-red JPEG data URI -> answer contains "red"
      4. Backend health         GET  http://localhost:8000/api/health       -> llm='ready'
      5. Frontend served        GET  http://localhost:8000/                 -> HTML with 'root'
      6. Score v1               POST /api/score/v1  (multipart 'image')     -> 12 metrics + composite
      7. Score v2               POST /api/score/v2  (same image twice)      -> 4 axes, composite > 80
      8. Judge v1               POST /api/judge/v1  (image + metrics JSON)  -> critique + 5 int scores
      9. Chat SSE               POST /api/chat/stream                       -> 'event: token' + "hello"

    Every test image is synthesized in-process with System.Drawing. No binary fixtures are
    committed to the repo (see scripts/test-payloads/README.md).

    Exit code is 0 ONLY if all nine checks pass. Any FAIL or SKIP -> exit 1.

.PARAMETER LlmUrl
    Base URL of the llama.cpp container's published debug port. Default http://localhost:8090

.PARAMETER BackendUrl
    Base URL of the FastAPI backend. Default http://localhost:8000

.PARAMETER SkipGpuCheck
    Skip check 1 (pulls nvidia/cuda:12.6.0-base-ubuntu22.04 on first run, ~200MB).

.EXAMPLE
    .\scripts\smoke.ps1

.NOTES
    Windows PowerShell 5.1 compatible: no `&&` / `||` chains, no ternary, no `-Form`
    (PS 5.1's Invoke-RestMethod has no -Form, so multipart uses System.Net.Http.HttpClient).
#>
[CmdletBinding()]
param(
    [string] $LlmUrl     = 'http://localhost:8090',
    [string] $BackendUrl = 'http://localhost:8000',
    [switch] $SkipGpuCheck
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Net.Http

# ---------------------------------------------------------------------------
# result table plumbing
# ---------------------------------------------------------------------------

$script:Results = New-Object System.Collections.ArrayList

function Add-Result {
    param(
        [int]    $Number,
        [string] $Name,
        [string] $Status,   # PASS | FAIL | SKIP
        [string] $Detail
    )
    $color = 'Yellow'
    if ($Status -eq 'PASS') { $color = 'Green' }
    if ($Status -eq 'FAIL') { $color = 'Red' }

    Write-Host ("  [{0}] " -f $Status) -ForegroundColor $color -NoNewline
    Write-Host ("{0}. {1}" -f $Number, $Name) -ForegroundColor White
    if ($Detail) {
        Write-Host ("         {0}" -f $Detail) -ForegroundColor DarkGray
    }

    $null = $script:Results.Add([pscustomobject]@{
        '#'      = $Number
        Check    = $Name
        Status   = $Status
        Detail   = $Detail
    })
}

function Format-Snippet {
    param([string] $Text, [int] $Max = 160)
    if ($null -eq $Text) { return '' }
    $flat = ($Text -replace '\s+', ' ').Trim()
    if ($flat.Length -le $Max) { return $flat }
    return $flat.Substring(0, $Max) + '...'
}

# Windows surfaces WebException messages in the OS display language, which is useless in a
# runbook. Prepend a deterministic English diagnosis and keep the localized text as context.
function Get-WebErrorDetail {
    param($ErrorRecord, [string] $Url)

    $raw = Format-Snippet $ErrorRecord.Exception.Message 160
    $ex  = $ErrorRecord.Exception

    $status = $null
    if ($ex -is [System.Net.WebException]) { $status = $ex.Status }
    $inner = $ex.InnerException
    if ($null -eq $status -and $inner -is [System.Net.WebException]) { $status = $inner.Status }

    if ($status -eq [System.Net.WebExceptionStatus]::ConnectFailure) {
        return ("cannot connect to {0} - nothing is listening. Is the stack up? Run .\start.ps1, or `docker compose ps` to check. [{1}]" -f $Url, $raw)
    }
    if ($status -eq [System.Net.WebExceptionStatus]::Timeout) {
        return ("timed out contacting {0} - the container is up but not answering (model still loading?). [{1}]" -f $Url, $raw)
    }

    $resp = $null
    if ($ex -is [System.Net.WebException]) { $resp = $ex.Response }
    if ($resp) {
        $code = [int]$resp.StatusCode
        if ($code -eq 503) {
            return ("HTTP 503 from {0} - up but still loading the model. Wait ~60s and re-run (start_period is 180s)." -f $Url)
        }
        return ("HTTP {0} from {1}. [{2}]" -f $code, $Url, $raw)
    }
    return $raw
}

# ---------------------------------------------------------------------------
# synthetic test payloads (System.Drawing -> JPEG bytes; nothing touches disk)
# ---------------------------------------------------------------------------

function New-JpegBytes {
    param([System.Drawing.Bitmap] $Bitmap, [int] $Quality = 90)

    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
             Where-Object { $_.MimeType -eq 'image/jpeg' } |
             Select-Object -First 1

    $encParams = New-Object System.Drawing.Imaging.EncoderParameters -ArgumentList 1
    $encParams.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter -ArgumentList `
        ([System.Drawing.Imaging.Encoder]::Quality, [int64]$Quality)

    $ms = New-Object System.IO.MemoryStream
    try {
        $Bitmap.Save($ms, $codec, $encParams)
        return $ms.ToArray()
    }
    finally {
        $ms.Dispose()
        $encParams.Dispose()
    }
}

# 64x64 solid red JPEG -> data URI. Validates the whole mtmd/vision path in one call.
function New-RedImageDataUri {
    $bmp = New-Object System.Drawing.Bitmap -ArgumentList 64, 64
    try {
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try {
            $g.Clear([System.Drawing.Color]::FromArgb(255, 220, 20, 20))
        }
        finally { $g.Dispose() }

        $bytes = New-JpegBytes -Bitmap $bmp -Quality 92
        return 'data:image/jpeg;base64,' + [Convert]::ToBase64String($bytes)
    }
    finally { $bmp.Dispose() }
}

# 512x512 gradient + circles: enough structure that every one of the 12 metrics has
# something real to chew on (saliency is non-degenerate, hue histogram is non-empty,
# Canny finds edges, felzenszwalb finds a handful of regions).
function New-TestArtworkBytes {
    $bmp = New-Object System.Drawing.Bitmap -ArgumentList 512, 512
    try {
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try {
            $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias

            $rect = New-Object System.Drawing.Rectangle -ArgumentList 0, 0, 512, 512
            $c1 = [System.Drawing.Color]::FromArgb(255, 18, 18, 40)
            $c2 = [System.Drawing.Color]::FromArgb(255, 124, 92, 255)
            $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush -ArgumentList `
                $rect, $c1, $c2, ([System.Drawing.Drawing2D.LinearGradientMode]::ForwardDiagonal)
            try { $g.FillRectangle($grad, $rect) } finally { $grad.Dispose() }

            # circles roughly on the rule-of-thirds power points
            $discs = @(
                @{ x = 171; y = 171; r = 74; c = [System.Drawing.Color]::FromArgb(255,  61, 220, 151) },
                @{ x = 341; y = 171; r = 46; c = [System.Drawing.Color]::FromArgb(255, 255,  92, 138) },
                @{ x = 171; y = 341; r = 34; c = [System.Drawing.Color]::FromArgb(255, 245, 245, 247) },
                @{ x = 341; y = 341; r = 58; c = [System.Drawing.Color]::FromArgb(255, 255, 196,  64) }
            )
            foreach ($d in $discs) {
                $brush = New-Object System.Drawing.SolidBrush -ArgumentList $d.c
                try {
                    $g.FillEllipse($brush, [int]($d.x - $d.r), [int]($d.y - $d.r), [int]($d.r * 2), [int]($d.r * 2))
                }
                finally { $brush.Dispose() }
            }

            # a few strokes so edge_density / local_detail are not near-zero
            $pen = New-Object System.Drawing.Pen -ArgumentList ([System.Drawing.Color]::FromArgb(255, 245, 245, 247)), 3
            try {
                $g.DrawLine($pen, 40, 470, 470, 40)
                $g.DrawLine($pen, 40, 40, 200, 250)
                $g.DrawRectangle($pen, 380, 400, 90, 70)
            }
            finally { $pen.Dispose() }
        }
        finally { $g.Dispose() }

        return New-JpegBytes -Bitmap $bmp -Quality 90
    }
    finally { $bmp.Dispose() }
}

# ---------------------------------------------------------------------------
# HTTP helpers (HttpClient: PS 5.1 has no Invoke-RestMethod -Form)
# ---------------------------------------------------------------------------

function New-HttpClient {
    param([int] $TimeoutSeconds = 120)
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.AllowAutoRedirect = $true
    $client = New-Object System.Net.Http.HttpClient -ArgumentList $handler
    $client.Timeout = [TimeSpan]::FromSeconds($TimeoutSeconds)
    return $client
}

function Invoke-JsonPost {
    param(
        [string] $Uri,
        [string] $JsonBody,
        [int]    $TimeoutSeconds = 120
    )
    $client = New-HttpClient -TimeoutSeconds $TimeoutSeconds
    try {
        $content = New-Object System.Net.Http.StringContent -ArgumentList `
            $JsonBody, ([System.Text.Encoding]::UTF8), 'application/json'
        try {
            $resp = $client.PostAsync($Uri, $content).GetAwaiter().GetResult()
            $body = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            return [pscustomobject]@{ Status = [int]$resp.StatusCode; Body = $body }
        }
        finally { $content.Dispose() }
    }
    finally { $client.Dispose() }
}

# .NET Framework's MultipartFormDataContent.Add(content, name, fileName) writes an
# RFC-7578-violating header: `name=image` UNQUOTED, plus a `filename*=utf-8''...`
# extended parameter. Verified on the wire on this machine. Rather than bet the demo on
# python-multipart tolerating that, we set Content-Disposition ourselves with quoted
# values and then call Add(content) - AddInternal only synthesizes a header when one is
# absent, so ours survives untouched.
function Set-FormDisposition {
    param(
        [System.Net.Http.HttpContent] $Content,
        [string] $FieldName,
        [string] $FileName
    )
    $cd = New-Object System.Net.Http.Headers.ContentDispositionHeaderValue -ArgumentList 'form-data'
    $cd.Name = '"' + $FieldName + '"'
    if ($FileName) { $cd.FileName = '"' + $FileName + '"' }
    $Content.Headers.ContentDisposition = $cd
}

function Add-FilePart {
    param(
        [System.Net.Http.MultipartFormDataContent] $Form,
        [byte[]] $Bytes,
        [string] $FieldName,
        [string] $FileName
    )
    $part = New-Object System.Net.Http.ByteArrayContent -ArgumentList @(, $Bytes)
    $part.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse('image/jpeg')
    Set-FormDisposition -Content $part -FieldName $FieldName -FileName $FileName
    $Form.Add($part)
}

function Invoke-MultipartPost {
    param(
        [string]    $Uri,
        [hashtable] $Files,       # fieldName -> byte[]
        [hashtable] $Fields,      # fieldName -> string
        [int]       $TimeoutSeconds = 120
    )
    $client = New-HttpClient -TimeoutSeconds $TimeoutSeconds
    $form = New-Object System.Net.Http.MultipartFormDataContent
    try {
        foreach ($k in $Files.Keys) {
            Add-FilePart -Form $form -Bytes $Files[$k] -FieldName $k -FileName ("{0}.jpg" -f $k)
        }
        if ($Fields) {
            foreach ($k in $Fields.Keys) {
                $sc = New-Object System.Net.Http.StringContent -ArgumentList `
                    ([string]$Fields[$k]), ([System.Text.Encoding]::UTF8), 'text/plain'
                Set-FormDisposition -Content $sc -FieldName $k -FileName $null
                $form.Add($sc)
            }
        }
        $resp = $client.PostAsync($Uri, $form).GetAwaiter().GetResult()
        $body = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        return [pscustomobject]@{ Status = [int]$resp.StatusCode; Body = $body }
    }
    finally {
        $form.Dispose()
        $client.Dispose()
    }
}

# ---------------------------------------------------------------------------
# banner
# ---------------------------------------------------------------------------

Write-Host ''
Write-Host '  SYNTH-SIGHT integration smoke test' -ForegroundColor Cyan
Write-Host ('  {0}   llm={1}   backend={2}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $LlmUrl, $BackendUrl) -ForegroundColor DarkGray
Write-Host ''

# ---------------------------------------------------------------------------
# 1. GPU passthrough
# ---------------------------------------------------------------------------

if ($SkipGpuCheck) {
    Add-Result 1 'GPU passthrough (docker --gpus all)' 'SKIP' '-SkipGpuCheck was passed'
}
else {
    try {
        $gpuOut = & docker run --rm --gpus all nvidia/cuda:12.6.0-base-ubuntu22.04 nvidia-smi 2>&1 | Out-String
        if ($gpuOut -match 'RTX 3080') {
            $line = ($gpuOut -split "`n" | Where-Object { $_ -match 'RTX 3080' } | Select-Object -First 1)
            Add-Result 1 'GPU passthrough (docker --gpus all)' 'PASS' (Format-Snippet $line)
        }
        else {
            Add-Result 1 'GPU passthrough (docker --gpus all)' 'FAIL' `
                ("nvidia-smi in a container did not report 'RTX 3080'. Output: " + (Format-Snippet $gpuOut 300))
        }
    }
    catch {
        Add-Result 1 'GPU passthrough (docker --gpus all)' 'FAIL' `
            ("docker run failed: " + (Format-Snippet $_.Exception.Message))
    }
}

# ---------------------------------------------------------------------------
# 2. LLM health
# ---------------------------------------------------------------------------

$llmHealthy = $false
try {
    $r = Invoke-WebRequest -Uri ("{0}/health" -f $LlmUrl) -UseBasicParsing -TimeoutSec 10
    if ([int]$r.StatusCode -eq 200) {
        $llmHealthy = $true
        Add-Result 2 'LLM health (llama.cpp :8090/health)' 'PASS' ('HTTP 200 ' + (Format-Snippet $r.Content 80))
    }
    else {
        Add-Result 2 'LLM health (llama.cpp :8090/health)' 'FAIL' ("HTTP {0}" -f [int]$r.StatusCode)
    }
}
catch {
    Add-Result 2 'LLM health (llama.cpp :8090/health)' 'FAIL' (Get-WebErrorDetail $_ ("{0}/health" -f $LlmUrl))
}

# ---------------------------------------------------------------------------
# 3. LLM vision round-trip (retires the "does mtmd work on server-cuda" risk)
# ---------------------------------------------------------------------------

if (-not $llmHealthy) {
    Add-Result 3 'LLM vision round-trip (red JPEG -> "red")' 'SKIP' 'check 2 failed'
}
else {
    try {
        $redUri = New-RedImageDataUri
        $payload = @{
            model      = 'qwen3-vl-8b'
            max_tokens = 50
            temperature = 0.1
            messages   = @(
                @{
                    role    = 'user'
                    content = @(
                        @{ type = 'text'; text = 'What color is this image? Answer with one word.' },
                        @{ type = 'image_url'; image_url = @{ url = $redUri } }
                    )
                }
            )
        } | ConvertTo-Json -Depth 10 -Compress

        $resp = Invoke-JsonPost -Uri ("{0}/v1/chat/completions" -f $LlmUrl) -JsonBody $payload -TimeoutSeconds 180
        if ($resp.Status -ne 200) {
            Add-Result 3 'LLM vision round-trip (red JPEG -> "red")' 'FAIL' `
                ("HTTP {0}: {1}" -f $resp.Status, (Format-Snippet $resp.Body 240))
        }
        else {
            $json = $resp.Body | ConvertFrom-Json
            $answer = $json.choices[0].message.content
            if ($answer -match '(?i)red') {
                Add-Result 3 'LLM vision round-trip (red JPEG -> "red")' 'PASS' ('answered: ' + (Format-Snippet $answer 80))
            }
            else {
                Add-Result 3 'LLM vision round-trip (red JPEG -> "red")' 'FAIL' `
                    ("multimodal path replied without 'red': " + (Format-Snippet $answer 160))
            }
        }
    }
    catch {
        Add-Result 3 'LLM vision round-trip (red JPEG -> "red")' 'FAIL' (Format-Snippet $_.Exception.Message 240)
    }
}

# ---------------------------------------------------------------------------
# 4. Backend health
# ---------------------------------------------------------------------------

$backendUp = $false
try {
    $r = Invoke-WebRequest -Uri ("{0}/api/health" -f $BackendUrl) -UseBasicParsing -TimeoutSec 15
    $h = $r.Content | ConvertFrom-Json
    if ($h.llm -eq 'ready') {
        $backendUp = $true
        Add-Result 4 'Backend health (/api/health llm=ready)' 'PASS' ("status={0} llm={1}" -f $h.status, $h.llm)
    }
    else {
        Add-Result 4 'Backend health (/api/health llm=ready)' 'FAIL' `
            ("llm='{0}' (expected 'ready'). 'loading' = model still warming; 'unreachable' = llm container down or LLM_BASE_URL wrong." -f $h.llm)
    }
}
catch {
    Add-Result 4 'Backend health (/api/health llm=ready)' 'FAIL' (Get-WebErrorDetail $_ ("{0}/api/health" -f $BackendUrl))
}

# ---------------------------------------------------------------------------
# 5. Frontend served same-origin
# ---------------------------------------------------------------------------

try {
    $r = Invoke-WebRequest -Uri ("{0}/" -f $BackendUrl) -UseBasicParsing -TimeoutSec 15
    if ([int]$r.StatusCode -eq 200 -and $r.Content -match 'root') {
        Add-Result 5 'Frontend served (GET / -> HTML with #root)' 'PASS' ("{0} bytes of HTML" -f $r.Content.Length)
    }
    else {
        Add-Result 5 'Frontend served (GET / -> HTML with #root)' 'FAIL' `
            ("HTTP {0}, no 'root' in body - did the Vite build stage run? (docker compose build backend)" -f [int]$r.StatusCode)
    }
}
catch {
    Add-Result 5 'Frontend served (GET / -> HTML with #root)' 'FAIL' (Get-WebErrorDetail $_ ("{0}/" -f $BackendUrl))
}

# ---------------------------------------------------------------------------
# 6. Score v1
# ---------------------------------------------------------------------------

$REQUIRED_METRICS = @(
    'rule_of_thirds', 'golden_ratio', 'balance', 'symmetry', 'simplicity', 'fractal_dimension',
    'color_harmony', 'colorfulness', 'palette_entropy', 'sharpness', 'edge_density', 'local_detail'
)

$scoreV1Body = $null
$artBytes = $null

if (-not $backendUp) {
    Add-Result 6 'Score v1 (/api/score/v1 -> 12 metrics)' 'SKIP' 'check 4 failed'
}
else {
    try {
        $artBytes = New-TestArtworkBytes
        $resp = Invoke-MultipartPost -Uri ("{0}/api/score/v1" -f $BackendUrl) `
                                     -Files @{ image = $artBytes } -Fields @{} -TimeoutSeconds 60
        if ($resp.Status -ne 200) {
            Add-Result 6 'Score v1 (/api/score/v1 -> 12 metrics)' 'FAIL' `
                ("HTTP {0}: {1}" -f $resp.Status, (Format-Snippet $resp.Body 240))
        }
        else {
            $v1 = $resp.Body | ConvertFrom-Json
            $present = @($v1.metrics.PSObject.Properties.Name)
            $missing = @($REQUIRED_METRICS | Where-Object { $present -notcontains $_ })
            $composite = [double]$v1.composite
            $hasThirds = ($present -contains 'rule_of_thirds')
            $compositeOk = ($composite -ge 0 -and $composite -le 100)

            if ($missing.Count -eq 0 -and $hasThirds -and $compositeOk) {
                $scoreV1Body = $resp.Body
                Add-Result 6 'Score v1 (/api/score/v1 -> 12 metrics)' 'PASS' `
                    ("composite={0} rule_of_thirds={1} (12/12 metric keys present)" -f $composite, $v1.metrics.rule_of_thirds.score)
            }
            else {
                $why = @()
                if ($missing.Count -gt 0) { $why += ('missing metric keys: ' + ($missing -join ', ')) }
                if (-not $compositeOk)    { $why += ("composite {0} outside 0-100" -f $composite) }
                Add-Result 6 'Score v1 (/api/score/v1 -> 12 metrics)' 'FAIL' ($why -join ' | ')
            }
        }
    }
    catch {
        Add-Result 6 'Score v1 (/api/score/v1 -> 12 metrics)' 'FAIL' (Format-Snippet $_.Exception.Message 240)
    }
}

# ---------------------------------------------------------------------------
# 7. Score v2 - identical images must score near-perfect
# ---------------------------------------------------------------------------

$REQUIRED_AXES = @('structure', 'perceptual', 'semantic', 'shape')

if (-not $backendUp -or $null -eq $artBytes) {
    Add-Result 7 'Score v2 (identical images -> composite > 80)' 'SKIP' 'backend/test image unavailable'
}
else {
    try {
        $resp = Invoke-MultipartPost -Uri ("{0}/api/score/v2" -f $BackendUrl) `
                                     -Files @{ reference = $artBytes; rendition = $artBytes } `
                                     -Fields @{} -TimeoutSeconds 120
        if ($resp.Status -ne 200) {
            Add-Result 7 'Score v2 (identical images -> composite > 80)' 'FAIL' `
                ("HTTP {0}: {1}" -f $resp.Status, (Format-Snippet $resp.Body 240))
        }
        else {
            $v2 = $resp.Body | ConvertFrom-Json
            $axes = @($v2.axes.PSObject.Properties.Name)
            $missingAxes = @($REQUIRED_AXES | Where-Object { $axes -notcontains $_ })
            $composite2 = [double]$v2.composite

            if ($missingAxes.Count -eq 0 -and $composite2 -gt 80) {
                Add-Result 7 'Score v2 (identical images -> composite > 80)' 'PASS' `
                    ("composite={0} structure={1} perceptual={2} semantic={3} shape={4}" -f `
                        $composite2, $v2.axes.structure.score, $v2.axes.perceptual.score, `
                        $v2.axes.semantic.score, $v2.axes.shape.score)
            }
            else {
                $why = @()
                if ($missingAxes.Count -gt 0) { $why += ('missing axes: ' + ($missingAxes -join ', ')) }
                if ($composite2 -le 80) {
                    $why += ("composite {0} <= 80 on IDENTICAL images - alignment or an axis is broken" -f $composite2)
                }
                Add-Result 7 'Score v2 (identical images -> composite > 80)' 'FAIL' ($why -join ' | ')
            }
        }
    }
    catch {
        Add-Result 7 'Score v2 (identical images -> composite > 80)' 'FAIL' (Format-Snippet $_.Exception.Message 240)
    }
}

# ---------------------------------------------------------------------------
# 8. Judge v1 (VLM prefill + decode; allow 90s)
# ---------------------------------------------------------------------------

$JUDGE_V1_SCORE_KEYS = @('composition', 'color_harmony', 'detail_craft', 'balance_symmetry', 'originality_impact')

if ($null -eq $scoreV1Body -or $null -eq $artBytes) {
    Add-Result 8 'Judge v1 (/api/judge/v1 -> critique + 5 scores)' 'SKIP' 'check 6 did not produce a metrics payload'
}
else {
    try {
        $resp = Invoke-MultipartPost -Uri ("{0}/api/judge/v1" -f $BackendUrl) `
                                     -Files @{ image = $artBytes } `
                                     -Fields @{ metrics = $scoreV1Body } -TimeoutSeconds 90
        if ($resp.Status -ne 200) {
            $hint = ''
            if ($resp.Status -eq 502) { $hint = ' (judge_parse_failed - the model emitted non-JSON twice; re-run, it is rare)' }
            if ($resp.Status -eq 503) { $hint = ' (llm_unavailable - the llm container is down or still loading)' }
            Add-Result 8 'Judge v1 (/api/judge/v1 -> critique + 5 scores)' 'FAIL' `
                ("HTTP {0}{1}: {2}" -f $resp.Status, $hint, (Format-Snippet $resp.Body 200))
        }
        else {
            $j = $resp.Body | ConvertFrom-Json
            $problems = New-Object System.Collections.ArrayList

            if ([string]::IsNullOrWhiteSpace($j.critique)) { $null = $problems.Add('critique is empty') }

            $scoreNames = @($j.scores.PSObject.Properties.Name)
            foreach ($k in $JUDGE_V1_SCORE_KEYS) {
                if ($scoreNames -notcontains $k) {
                    $null = $problems.Add("missing score '$k'")
                    continue
                }
                $v = $j.scores.$k
                $isInt = ($v -is [int]) -or ($v -is [long]) -or (($v -is [double]) -and ($v -eq [math]::Floor($v)))
                if (-not $isInt) { $null = $problems.Add("score '$k' is not an integer ($v)") }
                elseif ([int]$v -lt 0 -or [int]$v -gt 5) { $null = $problems.Add("score '$k' = $v outside 0-5") }
            }

            if ($problems.Count -eq 0) {
                $scoreStr = ($JUDGE_V1_SCORE_KEYS | ForEach-Object { "{0}={1}" -f $_, $j.scores.$_ }) -join ' '
                Add-Result 8 'Judge v1 (/api/judge/v1 -> critique + 5 scores)' 'PASS' `
                    ("{0} | llm_composite={1} blended={2} | critique: {3}" -f `
                        $scoreStr, $j.llm_composite, $j.blended_composite, (Format-Snippet $j.critique 70))
            }
            else {
                Add-Result 8 'Judge v1 (/api/judge/v1 -> critique + 5 scores)' 'FAIL' (($problems.ToArray()) -join ' | ')
            }
        }
    }
    catch {
        Add-Result 8 'Judge v1 (/api/judge/v1 -> critique + 5 scores)' 'FAIL' (Format-Snippet $_.Exception.Message 240)
    }
}

# ---------------------------------------------------------------------------
# 9. Chat SSE
# ---------------------------------------------------------------------------

if (-not $backendUp) {
    Add-Result 9 'Chat SSE (/api/chat/stream -> token events)' 'SKIP' 'check 4 failed'
}
else {
    $client = $null
    $reader = $null
    try {
        $body = @{
            message      = 'Say exactly: hello world'
            history      = @()
            image_base64 = $null
            pose         = $null
        } | ConvertTo-Json -Depth 5 -Compress

        $client = New-HttpClient -TimeoutSeconds 90
        $req = New-Object System.Net.Http.HttpRequestMessage -ArgumentList `
            ([System.Net.Http.HttpMethod]::Post), ("{0}/api/chat/stream" -f $BackendUrl)
        $req.Content = New-Object System.Net.Http.StringContent -ArgumentList `
            $body, ([System.Text.Encoding]::UTF8), 'application/json'
        $req.Headers.Accept.Add(
            (New-Object System.Net.Http.Headers.MediaTypeWithQualityHeaderValue -ArgumentList 'text/event-stream'))

        $resp = $client.SendAsync($req, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()

        if ([int]$resp.StatusCode -ne 200) {
            $errBody = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            Add-Result 9 'Chat SSE (/api/chat/stream -> token events)' 'FAIL' `
                ("HTTP {0}: {1}" -f [int]$resp.StatusCode, (Format-Snippet $errBody 240))
        }
        else {
            $stream = $resp.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
            $reader = New-Object System.IO.StreamReader -ArgumentList $stream

            $sawTokenEvent = $false
            $sawDoneEvent  = $false
            $sseError      = $null
            $currentEvent  = ''
            $text          = New-Object System.Text.StringBuilder
            $deadline      = (Get-Date).AddSeconds(75)

            while ($true) {
                if ((Get-Date) -gt $deadline) { break }
                $line = $reader.ReadLine()
                if ($null -eq $line) { break }

                if ($line.StartsWith(':')) { continue }             # SSE ping comment
                if ($line.Trim().Length -eq 0) { continue }

                if ($line.StartsWith('event:')) {
                    $currentEvent = $line.Substring(6).Trim()
                    if ($currentEvent -eq 'token') { $sawTokenEvent = $true }
                    continue
                }
                if ($line.StartsWith('data:')) {
                    $data = $line.Substring(5).Trim()
                    if ($currentEvent -eq 'token') {
                        try { $null = $text.Append(($data | ConvertFrom-Json).delta) } catch { }
                    }
                    elseif ($currentEvent -eq 'error') {
                        try { $sseError = ($data | ConvertFrom-Json).error } catch { $sseError = $data }
                        break
                    }
                    elseif ($currentEvent -eq 'done') {
                        $sawDoneEvent = $true
                        break
                    }
                }
            }

            $full = $text.ToString()
            if ($sseError) {
                Add-Result 9 'Chat SSE (/api/chat/stream -> token events)' 'FAIL' `
                    ("server sent an SSE error event: {0}" -f $sseError)
            }
            elseif ($sawTokenEvent -and $full -match '(?i)hello') {
                $doneNote = 'done event received'
                if (-not $sawDoneEvent) { $doneNote = 'no done event before deadline' }
                Add-Result 9 'Chat SSE (/api/chat/stream -> token events)' 'PASS' `
                    ("{0} chars streamed, {1} | reply: {2}" -f $full.Length, $doneNote, (Format-Snippet $full 70))
            }
            elseif (-not $sawTokenEvent) {
                Add-Result 9 'Chat SSE (/api/chat/stream -> token events)' 'FAIL' `
                    'no "event: token" lines arrived within 75s'
            }
            else {
                Add-Result 9 'Chat SSE (/api/chat/stream -> token events)' 'FAIL' `
                    ("tokens streamed but no 'hello' in the reply: " + (Format-Snippet $full 160))
            }
        }
    }
    catch {
        Add-Result 9 'Chat SSE (/api/chat/stream -> token events)' 'FAIL' (Format-Snippet $_.Exception.Message 240)
    }
    finally {
        if ($reader) { $reader.Dispose() }
        if ($client) { $client.Dispose() }
    }
}

# ---------------------------------------------------------------------------
# summary table + exit code
# ---------------------------------------------------------------------------

Write-Host ''
Write-Host '  ------------------------------------------------------------------' -ForegroundColor DarkGray
$script:Results | Format-Table -AutoSize -Property '#', Check, Status | Out-String | Write-Host

$passed  = @($script:Results | Where-Object { $_.Status -eq 'PASS' }).Count
$failed  = @($script:Results | Where-Object { $_.Status -eq 'FAIL' }).Count
$skipped = @($script:Results | Where-Object { $_.Status -eq 'SKIP' }).Count
$total   = $script:Results.Count

Write-Host ("  {0}/{1} passed, {2} failed, {3} skipped" -f $passed, $total, $failed, $skipped) -ForegroundColor White

if ($passed -eq $total) {
    Write-Host '  SMOKE TEST PASSED - the stack is demo-ready.' -ForegroundColor Green
    Write-Host '  Next: .\scripts\vram-report.ps1 with the browser open on the pose section.' -ForegroundColor DarkGray
    Write-Host ''
    exit 0
}

Write-Host '  SMOKE TEST FAILED' -ForegroundColor Red
Write-Host '  Triage: docker compose ps ; docker compose logs llm --tail 50 ; docker compose logs backend --tail 50' -ForegroundColor DarkGray
Write-Host '  See docs\DEMO-RUNBOOK.md for the failure playbook.' -ForegroundColor DarkGray
Write-Host ''
exit 1
