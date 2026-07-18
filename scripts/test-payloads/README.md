# test-payloads

**This directory contains no binaries, and it never will.**

Every image the smoke test sends to the stack is synthesized at runtime, in-process, by
`scripts/smoke.ps1` using `System.Drawing` (GDI+, part of the .NET Framework — nothing to
install). Bytes are produced straight into a `MemoryStream` and posted from memory; nothing
is written to disk and nothing is committed to git.

Why: fixture JPEGs bloat the repo, rot silently, and turn a "does the pipeline work" test
into a "did someone re-encode the fixture" test. Deterministic generators are ~40 lines and
are readable in the same file as the assertion that consumes them.

---

## The two generated payloads

### 1. `New-RedImageDataUri` — 64×64 solid red JPEG, as a `data:` URI

| | |
|---|---|
| **Used by** | smoke check 3 — LLM vision round-trip |
| **Sent to** | `POST http://localhost:8090/v1/chat/completions` |
| **Shape** | OpenAI-compatible nested content parts: a `{"type":"text"}` part asking *"What color is this image? Answer with one word."* plus a `{"type":"image_url","image_url":{"url":"data:image/jpeg;base64,..."}}` part |
| **Passes if** | the reply contains `red` (case-insensitive) |

How it is built:

```powershell
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap -ArgumentList 64, 64
$g   = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::FromArgb(255, 220, 20, 20))   # unambiguous red
# ... save to a MemoryStream with the JPEG encoder at quality 92 ...
$uri = 'data:image/jpeg;base64,' + [Convert]::ToBase64String($ms.ToArray())
```

Colour is `#DC1414` rather than pure `#FF0000`: JPEG chroma subsampling smears saturated
primaries, and a hair off pure red survives the round-trip while still being unmistakably
"red" to a VLM.

This is the single most valuable check in the suite. It exercises the *entire* GPU
multimodal path in one request — Docker GPU passthrough → `ghcr.io/ggml-org/llama.cpp:server-cuda`
→ `mmproj-Qwen3-VL-8B-Instruct-F16.gguf` vision encoder on the GPU → `Qwen3-VL-8B-Instruct-Q4_K_M`
decode → OpenAI-compatible JSON out. If this passes, `mtmd` works on this image/driver
combination and every downstream vision feature (chat frames, both judges) has a floor
under it. Images are **always** base64 data URIs — the server is never asked to fetch a
remote URL.

### 2. `New-TestArtworkBytes` — 512×512 synthetic "artwork" JPEG

| | |
|---|---|
| **Used by** | smoke checks 6 (`/api/score/v1`), 7 (`/api/score/v2`), 8 (`/api/judge/v1`) |
| **Sent as** | multipart field `image`; and as **both** `reference` and `rendition` for v2 |
| **Passes if** | v1 returns all 12 metric keys and a composite in 0–100; v2 returns 4 axes with composite > 80; judge v1 returns a non-empty critique and five integer 0–5 scores |

Composition, in order:

1. A diagonal `LinearGradientBrush` from `#121828` to `#7C5CFF` filling the frame.
2. Four filled circles of different radii, placed near the rule-of-thirds power points
   (171/341 px ≈ ⅓/⅔ of 512), coloured mint `#3DDC97`, rose `#FF5C8A`, ink `#F5F5F7`
   and amber `#FFC440`.
3. Three white 3px strokes — two diagonals and a rectangle outline.

Each element is there to keep a specific metric out of its degenerate branch:

| Element | Keeps alive |
|---|---|
| Gradient + varied discs | spectral-residual saliency `S.std() >= 0.05`, so `rule_of_thirds` / `golden_ratio` stay `applicable:true` instead of tripping the uniform-saliency gate |
| Four distinct hues at real saturation | `mean(S/255) >= 0.08`, so `color_harmony` and `palette_entropy` stay applicable instead of returning the near-monochrome N/A |
| Off-centre disc sizes | `balance` and `symmetry` return interior values rather than pinned 0/100 |
| Hard circle and rectangle borders | Canny finds edges → `edge_density`, `fractal_dimension` box-counting gets a stable fit, `local_detail` rank-entropy is non-zero |
| ~9 flat regions | `felzenszwalb` returns a sane label count for `simplicity` |
| JPEG quality 90, sharp edges | Laplacian variance is meaningfully > 0 for `sharpness` |

**The v2 invariant.** Check 7 posts these exact same bytes as *both* `reference` and
`rendition`. Identical inputs must score near-perfect: SSIM ≈ 1, LPIPS ≈ 0, CLIP cosine ≈ 1,
and the shape axis matches a contour against itself. The threshold is `composite > 80`
rather than `> 99` because the alignment stage (edge-centroid + scale, optional ECC refine)
runs regardless and can nudge things by a hair. If this check fails, an axis is broken or
the alignment warp is being applied wrong — it is the cheapest possible detector for a
silently miswired similarity pipeline.

**The judge chain.** Check 8 feeds check 6's *verbatim* `ScoreV1Response` JSON body back in
as the `metrics` form field. That is exactly what the browser does (`postJudgeV1(image, metrics)`),
so it validates the round-trip serialization contract between `/api/score/v1` and
`/api/judge/v1`, not just each endpoint alone.

---

## Multipart on PowerShell 5.1

Windows PowerShell 5.1's `Invoke-RestMethod` has no `-Form` parameter (that arrived in
PowerShell 6). `smoke.ps1` therefore builds multipart bodies with
`System.Net.Http.MultipartFormDataContent` directly:

```powershell
Add-Type -AssemblyName System.Net.Http
$form = New-Object System.Net.Http.MultipartFormDataContent
$part = New-Object System.Net.Http.ByteArrayContent -ArgumentList @(, $bytes)   # @(,...) stops unrolling
$part.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse('image/jpeg')
$form.Add($part, 'image', 'image.jpg')
$resp = $client.PostAsync($uri, $form).GetAwaiter().GetResult()
```

Two gotchas worth remembering if you extend the suite:

- `New-Object ByteArrayContent -ArgumentList @(, $bytes)` — the leading comma wraps the
  byte array in an outer array so PowerShell passes it as one argument instead of
  splatting 60,000 bytes as 60,000 constructor arguments.
- `.GetAwaiter().GetResult()` rather than `.Result` — it unwraps `AggregateException`, so a
  connection failure surfaces as a readable message instead of a nested exception dump.

## Adding a payload

Add a `New-<Thing>Bytes` function next to the existing two in `smoke.ps1`, return
`byte[]`, and document it in the table above. Do not commit an image file. If you ever
genuinely need a real photograph (e.g. to eyeball judge quality by hand), keep it outside
the repo and pass it by path — the automated suite must stay fixture-free so it runs on a
fresh clone with nothing but Docker and a GPU.
