# SYNTH·SIGHT — Architecture

> A vision-language playground — pose tracking, art scoring, and a VLM that sees you.
> **Running 100% locally on one RTX 3080.**

This document explains *why* SYNTH·SIGHT is built the way it is. The single hard
constraint — **10 GB of VRAM, almost all of it reserved for the vision-language
model** — drives nearly every architectural decision below: where each piece of
compute runs, why the browser does its own pose tracking, why the heavy CV/ML
math runs on the CPU, and why there is exactly one origin.

For the metric formulas and scoring internals see [RUBRIC-V2.md](RUBRIC-V2.md)
and [BACKEND.md](BACKEND.md). For the UI, state, and rendering layer see
[FRONTEND.md](FRONTEND.md). This doc stays at the system level.

---

## 1. The core constraint

Everything runs on one machine with one consumer GPU: an **RTX 3080 with 10240
MiB (≈10 GB) of VRAM**. That number is the budget the entire system is designed
around.

The VLM is the expensive, irreplaceable tenant. Loading Qwen3-VL-8B-Instruct
(Q4_K_M weights + the F16 multimodal projector) with the container's measured
flags occupies **8348 MiB** — see [docker-compose.yml](../docker-compose.yml),
where the `-c 4096`, `q8_0` KV cache and `--mtmd-batch-max-tokens 2048` values
are described as *measured, not guessed*. That leaves roughly **1.7 GB** for
everything else that wants the GPU — chiefly the Windows desktop compositor and
Chrome's WebGL context.

Three consequences follow directly, and they shape the whole design:

| Constraint | Consequence |
|---|---|
| The VLM owns ~8.3 GB of VRAM | Nothing else may claim significant GPU memory. |
| Pose tracking needs a GPU-class runtime | So it runs **in the visitor's browser** (WebGL/WASM), not on the host GPU. |
| Art scoring uses torch (LPIPS) + CLIP | So those run on **CPU wheels only** — the GPU is off-limits. |
| Only ~1.7 GB of host GPU headroom | The host browser's WebGL must fit in what the VLM leaves behind. |

This is the throughline. Read the rest of the doc as "given ~10 GB, all of it
spoken for by the VLM, where does each computation have to live?"

---

## 2. Three tiers, one machine

SYNTH·SIGHT is three tiers that happen to share a host. The split is not about
scaling across machines — it is about *keeping the GPU-bound tenant isolated* and
pushing every other kind of work to where free capacity exists (the visitor's
browser, or the host CPU).

```mermaid
flowchart TB
    subgraph browser["TIER 1 — Browser (the visitor's machine)"]
        direction TB
        ui["React 19 + TypeScript + Vite<br/>Tailwind v4 · GSAP · Lenis · WebGL hero"]
        pose["Pose tracking<br/>MediaPipe BlazePose (tasks-vision)<br/>33 landmarks · One-Euro smoothing<br/><b>runs in WebGL / WASM — frames never leave</b>"]
        overlay["Three.js skeleton + particle overlay<br/>react-three-fiber · postprocessing"]
        chat["Chat UI (SSE consumer)"]
        score["Art-scoring UI (drag-drop)"]
    end

    subgraph host["The one host — RTX 3080, ~10 GB VRAM"]
        direction TB
        subgraph backend["TIER 2 — FastAPI (python:3.12 container) — CPU"]
            static["Serves the built Vite bundle at /"]
            api["/api/* routes"]
            imgmath["All image mathematics (CPU):<br/>numpy · opencv-contrib · scikit-image<br/>torch (CPU) · lpips · open_clip ViT-B-32"]
            proxy["LLM proxy (SSE relay)"]
        end
        subgraph vlm["TIER 3 — llama.cpp server-cuda — GPU"]
            model["Qwen3-VL-8B-Instruct<br/>Q4_K_M + F16 mmproj<br/><b>~8.3 GB VRAM</b><br/>OpenAI-compatible /v1/chat/completions"]
        end
    end

    browser -->|"same-origin HTTPS/HTTP<br/>ONE origin, no CORS"| backend
    proxy -->|"internal: http://llm:8080<br/>base64 image_url"| model

    classDef gpu fill:#7c5cff22,stroke:#7c5cff;
    classDef cpu fill:#3ddc9722,stroke:#3ddc97;
    class vlm,model gpu;
    class backend,static,api,imgmath,proxy cpu;
```

### Tier 1 — Browser (`frontend/`)

Vite + **React 19** + TypeScript. It does three GPU-flavoured things entirely on
the *visitor's* hardware:

- **Pose** via `@mediapipe/tasks-vision` `0.10.35` (BlazePose, 33 landmarks),
  One-Euro-smoothed.
- **Overlay** via `three` `0.185.1` / `@react-three/fiber` `9.6.1` /
  `@react-three/postprocessing` `3.0.4` (skeleton + particles + bloom).
- **Design/motion** via Tailwind v4 tokens, `gsap` `3.15.0`, `lenis` `1.3.25`,
  and a WebGL hero. State is `zustand`.

The browser talks to **exactly one same-origin API**. It never addresses the VLM
container directly. See [FRONTEND.md](FRONTEND.md).

### Tier 2 — Backend (`backend/app/`)

**FastAPI** in a `python:3.12` container. Two jobs:

1. **Serve the built frontend bundle same-origin** under `/` (mounted last, see
   [§5](#5-one-origin-no-cors)).
2. **Own all image mathematics** on the CPU and **proxy all LLM traffic**.

Pinned CV/ML stack (from [backend/requirements.txt](../backend/requirements.txt)):
`numpy` 2.5.1, `opencv-contrib-python-headless` 4.13.0.92 (contrib flavour is
required — the composition metrics use `cv2.saliency`), `scikit-image` 0.26.0,
`torch` 2.13.0 **CPU wheels only**, `lpips` 0.1.4, `open_clip_torch` 3.3.0
(ViT-B-32 for v2 semantic similarity). Web layer: `fastapi` 0.139.2, `uvicorn`
0.51.0, `httpx` 0.28.1, `sse-starlette` 3.4.5. See [BACKEND.md](BACKEND.md).

### Tier 3 — VLM (`llm` service)

`ghcr.io/ggml-org/llama.cpp:server-cuda` running **Qwen3-VL-8B-Instruct** on the
GPU (`-ngl 99`), exposing the OpenAI-compatible `/v1/chat/completions` with
base64 `image_url` parts. It is published on host port **8090** for debugging and
`scripts/smoke.ps1` only — *the browser never touches it*. The image tag pin
matters: `server-cuda` is the CUDA-12 build; `server-cuda13` hard-fails on this
host's driver (see the comment block in
[docker-compose.yml](../docker-compose.yml)).

---

## 3. Where each computation runs — and why

| Work | Runs on | Why not the host GPU? |
|---|---|---|
| Pose landmarks (BlazePose, 33 pts) | **Visitor's browser** (WebGL/WASM) | The host GPU is full (VLM). Pose is realtime per-frame — it belongs next to the camera, on the visitor's own hardware. Bonus: frames never leave their machine. |
| Skeleton/particle overlay (Three.js) | **Visitor's browser** (WebGL) | Same reason; it's presentation, and it's already where the pose data is. |
| 12-metric art scoring v1 (numpy/opencv/skimage) | **Host CPU** | Pure array math; fast enough on CPU and the GPU is reserved. |
| Similarity v2 — SSIM, **LPIPS**, **CLIP** cosine, Chamfer/Hausdorff | **Host CPU** | LPIPS and CLIP are torch models, but torch is installed from the **CPU index** on purpose — no VRAM to spare. |
| Chat generation + vision encode | **Host GPU (VLM)** | This is the one thing that genuinely needs the GPU, so it gets all of it. |

The rule is simple: **the GPU runs the VLM and nothing else.** Every other
compute-heavy piece is pushed to the visitor's browser (pose/overlay) or the host
CPU (all image math).

---

## 4. VRAM budget

Measured on the RTX 3080 (10240 MiB total):

```
┌──────────────────────────────────────────── 10240 MiB total ─────────┐
│ Qwen3-VL-8B  Q4_K_M + F16 mmproj  ~8348 MiB                           │▓▓▓▓▓▓▓▓
│ ── leaves ──►                     ~1892 MiB  desktop compositor       │░░
│                                              + Chrome WebGL (host)    │
└───────────────────────────────────────────────────────────────────────┘
```

The container flags in [docker-compose.yml](../docker-compose.yml) are tuned to
land at ~8.3 GB and **not one setting higher**: the comment records that raising
`-c` to 8192, or dropping the `q8_0` KV cache, measured at 9060 MiB used = 992
MiB free = *out of headroom*. `--no-mmproj-offload` is likewise banned — CPU
vision encode costs up to ~300 s per image.

### Two escape hatches when the ~1.7 GB is not enough

If the host browser's WebGL contends with the model (heavy hero + overlay + a
game in the background), you have two levers:

1. **The 4B variant.** `.\start.ps1 -Variant 4b` swaps in
   **Qwen3-VL-4B-Instruct** Q4_K_M (~3.3 GB), freeing roughly **1.8 GB**. Same
   API, same everything else — only the weights change. (Also settable via
   `$env:VLM_VARIANT`.) See [start.ps1](../start.ps1).
2. **The pose delegate toggle.** MediaPipe can run its BlazePose graph on the
   **GPU** delegate (fast, uses WebGL) or the **CPU/WASM** delegate (slower, no
   GPU memory). Dropping pose to the CPU delegate removes the browser's biggest
   GPU claim on the host when you are demoing locally. See
   [FRONTEND.md](FRONTEND.md).

`start.ps1` even preflights this: it parses `nvidia-smi` free VRAM and warns
*before* a load that would fail at the CUDA allocator, pointing you at
`-Variant 4b` when headroom is thin.

---

## 5. One origin, no CORS

The browser talks to **one origin** — the backend on `:8000`. FastAPI both
serves the built Vite bundle (mounted at `/`) and answers `/api/*`. Because the
bundle and the API share an origin, there is **no `CORSMiddleware` and no
COOP/COEP headers anywhere** — this is called out explicitly in
[backend/app/main.py](../backend/app/main.py).

Wiring order is load-bearing (from `main.py`):

1. Register every `/api/*` router.
2. Define `GET /api/health`.
3. **Last**, mount `StaticFiles(directory=FRONTEND_DIST, html=True)` at `/`.

A `StaticFiles` mount at the root swallows every path below it, so it *must* be
registered after all API routes or `/api/*` would 404. Router imports are also
**fatal-on-failure**: the heavy CV/ML modules import at module load, and a broken
import kills startup with a traceback rather than serving an app that returns 404
mid-demo.

The VLM lives at the internal compose address `http://llm:8080` (env
`LLM_BASE_URL`); the backend is the *only* component that speaks to it. Keeping
one origin means: no preflight requests, no credential/SSE CORS friction, and the
model container never needs to be network-reachable by the browser.

Dev mode is the one exception: Vite serves the app on `:5173` and proxies `/api`
to the backend; when `FRONTEND_DIST` doesn't exist, the backend logs "API only"
and skips the mount.

---

## 6. Data flow & privacy

Two very different privacy stories, by design:

- **Pose never leaves the browser.** MediaPipe runs on the visitor's WebGL/WASM.
  No webcam frame is transmitted for pose tracking — landmarks are computed
  locally and rendered locally.
- **A webcam frame reaches the host only on a camera-aware *chat* turn.** When
  the visitor sends a chat message with the camera on, the browser captures the
  current frame, downscales it to a JPEG data URI (max side **768 px**, quality
  85 — see `data_uri_from_bytes` in
  [backend/app/services/llm_client.py](../backend/app/services/llm_client.py)),
  and sends it *plus* a compact pose-as-text block to the backend, which forwards
  both to the local VLM. That frame is processed on the host GPU and not stored.

**Remote sharing note.** SYNTH·SIGHT is local-only by default, but can be shared
over a **Cloudflare Quick Tunnel** (`cloudflared tunnel --url
http://localhost:8000` — no account, ephemeral `*.trycloudflare.com` URL). When
shared, remote visitors' **pose still runs in their own browser** (nothing
leaves their machine for pose), but a camera-aware chat turn *does* send that
visitor's downscaled frame to your host GPU. State this in any public demo. The
tunnel has **no auth by default** (Cloudflare Access can gate it, free) and the
URL changes on every restart.

---

## 7. Camera-aware chat — request lifecycle

The signature flow: the browser turns "what am I doing right now?" into a frame +
pose payload, the backend assembles a multimodal prompt, the VLM streams tokens,
and the backend relays them as Server-Sent Events.

```mermaid
sequenceDiagram
    participant Cam as Webcam / MediaPipe<br/>(browser)
    participant UI as Chat UI (browser)
    participant BE as FastAPI backend<br/>/api/chat/stream
    participant VLM as llama.cpp VLM<br/>/v1/chat/completions

    Note over Cam,UI: pose landmarks computed locally (WebGL/WASM)<br/>frames never leave for pose
    UI->>UI: capture current frame → JPEG data URI (≤768px)<br/>+ collect pose landmarks + summary
    UI->>BE: POST /api/chat/stream (JSON)<br/>{ message, history, image_base64, pose }

    BE->>BE: _validate() — non-empty, ≤4000 chars,<br/>image must be a data:image URI
    BE->>BE: _build_messages():<br/>system prompt + last 6 history turns<br/>+ pose rendered as compact TEXT block<br/>+ image attached to CURRENT turn only
    BE->>VLM: POST /v1/chat/completions (stream=true)<br/>nested content parts: text + image_url(base64)

    loop token deltas
        VLM-->>BE: SSE data: {choices[0].delta.content}
        BE-->>UI: SSE event: token {delta}
        Note over UI: append to bubble as it arrives
    end
    VLM-->>BE: data: [DONE]
    BE-->>UI: SSE event: done {ok:true}

    Note over BE,UI: on client disconnect, BE exits the upstream stream →<br/>llama.cpp stops burning GPU on an abandoned generation
```

Design details worth knowing (all in
[backend/app/routers/chat.py](../backend/app/routers/chat.py) and
[llm_client.py](../backend/app/services/llm_client.py)):

- **Pose goes as text, not pixels.** The pose payload is rendered into a compact
  `LIVE POSE DATA …` block (a curated 9 joints — shoulders, elbows, wrists, hips,
  nose — as normalized `x,y`). Pixels are expensive; text is nearly free.
- **Context discipline.** llama.cpp runs at `-c 4096` and each 768 px frame costs
  ~590 prompt tokens, so history is trimmed to the last **6** messages and the
  **image is only ever attached to the current turn** — never re-sent from
  history.
- **Streaming + cancellation.** `EventSourceResponse` emits `token` events then
  `done` (or `error`: `llm_timeout` / `llm_unreachable` / `llm_error`). If the
  browser disconnects mid-stream, the generator returns, which closes the
  upstream `httpx` stream and stops the GPU generation.

---

## 8. Endpoint families — high-level lifecycle

All app traffic is same-origin on `:8000`. Formulas and rubric live in
[BACKEND.md](BACKEND.md) / [RUBRIC-V2.md](RUBRIC-V2.md); this is just the shape of
each request.

### `GET /api/health`
Liveness of the backend plus readiness of the VLM behind it. Probes
`{LLM_BASE_URL}/health` with a 2 s timeout and returns
`{status, llm: ready | loading | unreachable}`. The nav polls it every 10 s, so a
hung probe must never stall the UI.

### `POST /api/score/v1` — deterministic 12-metric scoring
Multipart single `image` → decode (Pillow + EXIF transpose → numpy BGR) → run 12
metrics on the **CPU worker thread** → weighted composite. A **degeneracy gate**
floors featureless images (solid colour / gradient) to a capped composite (≤30)
so a blank rectangle can't out-rank real art. Returns
`{metrics{raw,score,description,applicable}, composite, weights}`. Router:
[score_v1.py](../backend/app/routers/score_v1.py).

### `POST /api/score/v2` — 4-axis similarity
Multipart `reference` + `rendition` → decode both → `compute_similarity` on the
CPU thread → four axes: **structure** (SSIM), **perceptual** (LPIPS),
**semantic** (CLIP cosine, highest weight), **shape** (edge distance-transform
Chamfer + Hausdorff), with domain-gap alignment correcting translation/scale
first. Returns `{axes, composite, weights}`. Router:
[score_v2.py](../backend/app/routers/score_v2.py).

### `POST /api/judge/v1` and `/api/judge/v2` — the VLM art critic
Multipart image(s) **+ a `metrics` form field** carrying the JSON from the
matching `score` call. The judge sends the image(s) + a rubric-anchored prompt to
the VLM, extracts JSON (one retry on parse failure), then **couples the LLM
output to the math by construction** — see below. Returns `{scores, critique,
metric_commentary, llm_composite, blended_composite, confidence}`. Errors map
cleanly: LLM down → **503** `llm_unavailable`; unparseable model output → **502**
`judge_parse_failed`; oversized upload → **413**; bad `metrics`/image → **422**.
Router: [judge.py](../backend/app/routers/judge.py).

### `POST /api/chat/stream` — camera-aware chat (SSE)
Covered in [§7](#7-camera-aware-chat--request-lifecycle).

---

## 9. How the judge couples to the math (and its honest limit)

This is worth stating precisely because it is easy to overclaim. The judge does
**not** independently decide whether art is good. It is mechanically bound to the
deterministic metric table it is handed
([backend/app/services/judge.py](../backend/app/services/judge.py)):

- **4 of the 5 LLM dimensions are Python-side anchor-clamped** to a ±1 band
  around metric-derived anchors (`_clamp_to_anchors`); the anchor for each
  dimension is the mean of its mapped metric scores. Only genuinely
  visual-only dimensions (e.g. `originality_impact`, `overall_likeness`) are left
  unclamped.
- **The composite is a fixed blend:** `0.65 * metrics_composite + 0.35 *
  llm_composite` (`_blend`). A large metric change *forces* a large score change
  — validated: a ~59-pt metric lie moves the blended score ~55 pts.

**Honest limitation, state it plainly:** the coupling is *bidirectional and
mechanical*. The judge is only as trustworthy as the metric table it is fed; it
does not independently "catch" bad art. Frame it as **"the math drives the AI
critique,"** never as "the AI independently judges quality." This is a deliberate
repair — the original rubric let the judge ignore its metrics and let a blank
rectangle rank #1; the current design ([RUBRIC-V2.md](RUBRIC-V2.md) is
authoritative) makes that impossible.

---

## 10. Concurrency & known limits

- **Single-GPU serialization.** llama.cpp at `n_ctx=4096` cannot hold two
  multimodal generations at once (measured: N=2 → 502/503). The judge router
  guards the VLM call with an `asyncio.Semaphore(1)` so concurrent requests
  **queue** instead of overflowing the KV cache. Practically: the VLM is a
  one-at-a-time resource on this host.
- **Judge latency.** A judge round-trip is ~10 s (vision encode + a full
  generation), so the UI must show progress, not hang.
- **CPU math off the event loop.** v1/v2 scoring is CPU-bound (OpenCV, SSIM,
  LPIPS, CLIP, Hausdorff) and runs in an `anyio` worker thread so it never blocks
  the event loop that is simultaneously relaying SSE chat tokens.
- **Ephemeral tunnel.** The Cloudflare Quick Tunnel URL changes on every restart
  and has no auth by default; the PC and stack must stay up for remote visitors.
- **`localhost` only for the webcam.** `getUserMedia` needs a secure context, so
  the camera silently dies on a bare `http://192.168.x.x` LAN IP — use
  `http://localhost:8000` (or the HTTPS tunnel).

---

## See also

- [BACKEND.md](BACKEND.md) — router internals, services, metric implementations.
- [FRONTEND.md](FRONTEND.md) — React app, pose pipeline, overlay, state, motion.
- [RUBRIC-V2.md](RUBRIC-V2.md) — authoritative scoring rubric (the repaired one).
- [DEMO-RUNBOOK.md](DEMO-RUNBOOK.md) — running and demoing the stack.
- [start.ps1](../start.ps1) · [docker-compose.yml](../docker-compose.yml) — the
  one-command bring-up and the container topology.
