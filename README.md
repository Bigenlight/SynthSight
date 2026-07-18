# SYNTH·SIGHT

**A vision-language playground — pose tracking, art scoring, and a VLM that sees you.**
**Running 100% locally on one RTX 3080.**

SYNTH·SIGHT is a single-page showcase site where every intelligent thing on the page
runs on your own hardware. Your browser tracks your body in realtime, a local
vision-language model reads the webcam frame you send it and talks back, and two
image-scoring engines grade art with real mathematics. There is no cloud API, no
account, and no per-token bill: a llama.cpp container serves
[Qwen3-VL-8B-Instruct](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF) on the
GPU (~8.3 GB VRAM), a FastAPI backend owns all the image math, and a Vite/React
frontend does pose tracking entirely in-browser. One machine, three tiers, one command
to bring it up.

It was built end-to-end with [Claude Code](https://claude.com/claude-code) as a
technical showcase — including an adversarial validation pass that caught a broken
scoring rubric and a repair pass that fixed it. See [How it was built](#how-it-was-built).

---

## Features

1. **Award-site design.** Dark theme, a `#7c5cff → #3ddc97` gradient signature, glass
   panels, a WebGL hero, and scroll/motion choreography via GSAP + Lenis. Built to look
   like a design-award submission, not a demo.

2. **In-browser pose tracking.** [MediaPipe BlazePose](https://ai.google.dev/edge/mediapipe)
   (33 landmarks, One-Euro smoothed) drives a Three.js skeleton + particle overlay.
   It runs entirely in the visitor's browser on WebGL/WASM — **no webcam frame ever
   leaves the machine for pose.**

3. **A VLM chatbot that actually sees you.** Every chat message carries the current
   webcam frame (downscaled JPEG) *and* the pose landmarks as text, so the model reads
   your body as data instead of guessing. Responses stream token-by-token over SSE.

4. **Art scoring v1 (one image).** Drag-drop an image → 12 mathematical metrics
   (composition + colour/detail) → a weighted composite → an optional local-VLM
   art-critic ("the judge") that grounds its critique in those exact metric readings.
   A degeneracy gate floors featureless inputs so a blank rectangle can't win.

5. **Art scoring v2 (two images).** Give it a reference and a rendition (e.g. a photo
   and a drawing of it) → a 4-axis similarity score (structure / perceptual / semantic /
   shape), with domain-gap alignment correcting translation and scale before comparing.

---

## See it in 60 seconds

**Prereqs (one line):** Windows 11 · Docker Desktop (WSL2 + GPU passthrough) · an NVIDIA
GPU with ~10 GB VRAM · ~7 GB free disk for the model. (Node 20.19+/22.12+ only if you
want dev mode.)

```powershell
# from the repo root, in PowerShell
.\start.ps1
```

That's it. [`start.ps1`](start.ps1) preflights Docker and the GPU, downloads the
Qwen3-VL weights into the `llama-cache` Docker volume (first run only — ~6 GB, 10–15 min),
runs `docker compose up -d --build --wait`, and opens the site when both containers are
healthy:

```
http://localhost:8000
```

Use **localhost**, not a LAN IP — the webcam APIs need a secure context and silently
die on `http://192.168.x.x`.

Tight on VRAM? Use the escape hatch — the 4B model frees ~1.8 GB:

```powershell
.\start.ps1 -Variant 4b
```

Stop the stack with `docker compose down` (your downloaded weights stay in the volume).
For the full walkthrough, troubleshooting, and dev mode, see **[docs/SETUP.md](docs/SETUP.md)**.

---

## Architecture at a glance

Three tiers, all on one machine. The browser talks to exactly **one same-origin API**
(`:8000`); the backend proxies every LLM call, so there is no CORS and no frame goes
anywhere the backend didn't send it.

```mermaid
flowchart LR
    subgraph T1["Tier 1 - Browser (visitor's machine)"]
        UI["React 19 + Vite<br/>Tailwind v4 - GSAP - Lenis"]
        POSE["MediaPipe BlazePose<br/>+ Three.js overlay<br/>(pose stays local)"]
    end
    subgraph T2["Tier 2 - Backend (python:3.12 container, :8000)"]
        API["FastAPI<br/>serves the built bundle + /api/*<br/>owns ALL image math<br/>numpy - opencv - scikit-image<br/>torch(CPU) - lpips - open_clip"]
    end
    subgraph T3["Tier 3 - VLM (GPU container, :8090 internal)"]
        LLM["llama.cpp server-cuda<br/>Qwen3-VL-8B-Instruct<br/>Q4_K_M + F16 mmproj<br/>~8.3 GB VRAM"]
    end
    UI -->|"same-origin /api/*"| API
    POSE -.->|"landmarks + JPEG frame"| API
    API -->|"OpenAI-compatible /v1 (SSE proxy)"| LLM
```

- **Tier 1 — Browser.** Vite + React 19 + TypeScript. Pose (`@mediapipe/tasks-vision`),
  overlay (`three` / `@react-three/fiber` / `@react-three/postprocessing`), motion (GSAP,
  Lenis), state (zustand).
- **Tier 2 — Backend.** FastAPI serves the built frontend bundle same-origin under `/`
  and answers `/api/*`. It owns every pixel of image mathematics on the CPU
  (torch is CPU-only here — the GPU is reserved for the VLM) and proxies all LLM traffic,
  including SSE streaming.
- **Tier 3 — VLM.** A llama.cpp `server-cuda` container runs Qwen3-VL-8B-Instruct on the
  GPU with an OpenAI-compatible `/v1/chat/completions` endpoint that accepts base64
  images. Measured at 8348 MiB on a 10 GB RTX 3080, leaving ~1.7 GB for the browser's
  WebGL.

Full deep-dive with data flows and the exact VRAM budget: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

---

## API surface

All routes are same-origin on the backend at `:8000`. Interactive docs live at
[`/api/docs`](http://localhost:8000/api/docs) while the stack is running.

| Method | Endpoint | What it does |
|--------|----------|--------------|
| `GET`  | `/api/health` | Liveness of the backend + readiness of the VLM (`ready` / `loading` / `unreachable`). |
| `POST` | `/api/score/v1` | Multipart image → 12 metrics `{raw, score, description, applicable}` + `composite` + `weights`. |
| `POST` | `/api/score/v2` | Multipart `reference` + `rendition` → 4 axes + `composite`. |
| `POST` | `/api/judge/v1` | Image + metrics (form field) → `{scores, critique, metric_commentary, llm_composite, blended_composite, confidence}`. |
| `POST` | `/api/judge/v2` | Two images + metrics → same judge response shape. |
| `POST` | `/api/chat/stream` | SSE stream of `token` events, then `done` (or `error`). |

The VLM container is published on `:8090` for debugging only
([`scripts/smoke.ps1`](scripts/smoke.ps1) talks to it directly) — the browser never
touches it.

See **[docs/BACKEND.md](docs/BACKEND.md)** for request/response schemas and the scoring
services.

---

## Repo map

```text
vibe_coding_test/
├─ start.ps1                     # one-command launcher (PowerShell 5.1-safe)
├─ docker-compose.yml            # two services: llm (GPU) + backend (:8000)
├─ docker/backend.Dockerfile     # builds the frontend, bakes the CPU CV/ML stack
├─ backend/
│  ├─ requirements.txt           # LOCKED pins (torch CPU wheels, opencv-contrib, lpips, open_clip)
│  └─ app/
│     ├─ main.py                 # FastAPI: routers, /api/health, then mounts the bundle at /
│     ├─ config.py schemas.py    # settings + response models
│     ├─ routers/                # chat - score_v1 - score_v2 - judge
│     └─ services/               # llm_client - metrics_composition - metrics_color
│                                #   - similarity - judge - prompts  (all image math)
├─ frontend/
│  ├─ package.json vite.config.ts
│  ├─ scripts/vendor-mediapipe.mjs   # vendors the MediaPipe WASM/model assets
│  └─ src/
│     ├─ App.tsx main.tsx
│     ├─ lib/{api,motion}.ts     # same-origin API client + GSAP/Lenis helpers
│     ├─ components/{ui,shell}/  # glass panels, buttons, nav, hero, footer
│     └─ features/{pose,chat,score}/  # the three interactive features
├─ scripts/
│  ├─ smoke.ps1  vram-report.ps1
│  └─ test-payloads/             # CORPUS.md + synth.py/fetch.py (validation fixtures)
└─ docs/                         # you are here → README; deeper docs below
```

---

## Docs index

| Doc | What's in it |
|-----|--------------|
| [docs/SETUP.md](docs/SETUP.md) | Full install, prereqs, first-run, dev mode, troubleshooting. |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | The three tiers, data flows, VRAM budget, why same-origin. |
| [docs/BACKEND.md](docs/BACKEND.md) | FastAPI routes, response schemas, and the scoring services. |
| [docs/FRONTEND.md](docs/FRONTEND.md) | React app structure, pose pipeline, chat/scoring UI. |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Local-only by default; free public sharing via a Cloudflare Quick Tunnel. |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | How it was built: the multi-agent Claude Code pipeline + validation arc. |
| [docs/RUBRIC-V2.md](docs/RUBRIC-V2.md) | **Authoritative** scoring rubric — the repaired v1/v2 metrics, weights, and judge coupling. |
| [docs/DEMO-RUNBOOK.md](docs/DEMO-RUNBOOK.md) | Running a live demo: what to click, what to expect, failure recovery. |

---

## How it was built

SYNTH·SIGHT was built by a multi-agent [Claude Code](https://claude.com/claude-code)
pipeline: a planning agent decomposed the work, a research fleet resolved exact
dependency versions and APIs, a build fleet implemented 12 disjoint workstreams in
parallel, and a review agent gated the result.

Then an **adversarial validation fleet** scored a real corpus (Vermeer, Hokusai,
Caravaggio, plus deliberate controls) against pre-registered expectations — and found
the *original* rubric couldn't discriminate art: a blank rectangle ranked #1 and the
LLM judge ignored its own metrics. A repair fleet re-derived the rubric
([docs/RUBRIC-V2.md](docs/RUBRIC-V2.md)) and rebuilt the engine; re-validation proved
the fixes (blank rectangle now ranks last, masterworks land in the top third, and the
judge moves ~55 points when its metric table is falsified by ~59). That genuine
build → break → repair arc is documented in **[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)**.

---

## Tech stack

**Frontend** — React 19.2 · TypeScript 5.9 · Vite 7 · Tailwind CSS v4 ·
`@mediapipe/tasks-vision` 0.10.35 · three 0.185 · @react-three/fiber 9 ·
@react-three/postprocessing 3 · GSAP 3.15 · Lenis 1.3 · zustand 5

**Backend** — FastAPI 0.139 · Uvicorn 0.51 · Pydantic 2.13 · httpx 0.28 ·
numpy 2.5 · opencv-contrib-python-headless 4.13 · scikit-image 0.26 ·
torch 2.13 (CPU) · lpips 0.1.4 · open_clip_torch 3.3 (ViT-B-32) · sse-starlette 3.4

**VLM** — llama.cpp `server-cuda` · Qwen3-VL-8B-Instruct (Q4_K_M + F16 mmproj),
4B variant available

**Infra** — Docker Compose v2 · CUDA 12 · Windows 11 + WSL2

Exact pins live in [`frontend/package.json`](frontend/package.json) and
[`backend/requirements.txt`](backend/requirements.txt) — both deliberately locked.

---

## Limitations & honesty

This is a showcase, and it's honest about its edges:

- **Single GPU, single VLM.** One llama.cpp instance serves the whole site. Judge calls
  are serialized (an `asyncio.Semaphore(1)` in front of the VLM) so concurrent requests
  queue rather than fail — good for correctness, but heavy VLM use is one-at-a-time.
- **The judge is only as good as its metrics.** By construction, 4 of the judge's 5
  scored dimensions are Python-side clamped to ±1 band of metric-derived anchors, and the
  final score is a fixed **0.65 metric / 0.35 LLM** blend. This makes the coupling
  *provable* — the math genuinely drives the AI critique, and a large metric change forces
  a large score change. But the coupling is mechanical and bidirectional: **the judge does
  not independently catch bad art.** Feed it a wrong metric table and it will faithfully
  critique the wrong numbers. Read it as "the math drives the AI critique," never as "the
  AI independently judges quality."
- **Judge latency is real.** Expect ~10 s for a v1 critique and ~10–15 s for a v2
  comparison — Qwen3-VL-8B reads the image(s) *and* the full metric table before writing.
- **Local-first, secure-context bound.** Use `http://localhost:8000`; the webcam won't
  work over a plain LAN IP.
- **Public sharing is ephemeral and unauthenticated by default.** The optional Cloudflare
  Quick Tunnel prints a random `*.trycloudflare.com` URL that changes on every restart,
  requires your PC and the stack to stay up, and has no auth unless you add Cloudflare
  Access. Note also that when a remote visitor uses the camera-aware chat, *their* webcam
  frame is sent to *your* host GPU. Details and the privacy note in
  [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

---

Built with [Claude Code](https://claude.com/claude-code). Runs on your GPU, not ours.
