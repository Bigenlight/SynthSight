# SYNTH·SIGHT — Setup & Usage Guide

Everything below is for a **clean Windows 11 machine with an NVIDIA GPU**. SYNTH·SIGHT
runs a vision-language model in Docker on your GPU, does realtime pose tracking in the
browser, and grades images with two scoring engines — all on one machine, nothing in the
cloud by default.

There is one happy path: install the prerequisites, then run [`start.ps1`](../start.ps1).
If something breaks, the [Troubleshooting](#7-troubleshooting) table at the bottom is the
fast lane.

**Contents**

1. [Prerequisites](#1-prerequisites)
2. [First run (one command)](#2-first-run-one-command)
3. [Using the five features](#3-using-the-five-features)
4. [Developer mode (hot reload)](#4-developer-mode-hot-reload)
5. [Verifying the stack](#5-verifying-the-stack)
6. [Sharing it publicly](#6-sharing-it-publicly-optional)
7. [Troubleshooting](#7-troubleshooting)

---

## 1. Prerequisites

| What | Version / spec | How to check |
|------|----------------|--------------|
| **Windows** | Windows 11 | `winver` |
| **Docker Desktop** | current, with the **WSL 2 engine** + GPU passthrough | `docker info` |
| **Docker Compose** | v2 (bundled with current Docker Desktop) | `docker compose version` |
| **NVIDIA GPU** | ~10 GB VRAM (built and measured on an RTX 3080, 10240 MiB) + a recent driver | `nvidia-smi` |
| **Node.js** | `>=20.19` or `>=22.12` (dev mode only — the Docker build bundles its own Node) | `node --version` |
| **Free disk** | ~7 GB for the model weights, plus image layers | — |
| **Browser** | a current Chromium-based browser (**Chrome or Edge**) | `chrome://gpu` shows WebGL2 enabled |

> **Use Chrome or Edge to view the site.** The pose and camera features rely on WebGL2,
> `getUserMedia` (a secure context — `localhost` or an `https://` tunnel), and
> `requestVideoFrameCallback`. Chromium-based browsers support all three; Firefox and
> Safari may silently drop the camera or pose overlay.

> The version constraints above are not decorative. Node's range is pinned in
> [`frontend/package.json`](../frontend/package.json) (`engines`), and the backend Python
> pins live in [`backend/requirements.txt`](../backend/requirements.txt). Docker builds
> Node 22 and Python 3.12 inside the image, so **for the one-command path you only need
> Docker + an NVIDIA driver** — Node is a dev-mode requirement.

### Verify GPU passthrough into Docker

This is the single check most worth running before your first `start.ps1`. It proves the
NVIDIA Container Toolkit can hand your GPU to a container:

```powershell
docker run --rm --gpus all nvidia/cuda:12.6.0-base-ubuntu22.04 nvidia-smi
```

You should see your GPU listed (e.g. `NVIDIA GeForce RTX 3080`). If this fails, no amount
of retrying `start.ps1` will help — fix passthrough first (see
[Troubleshooting](#7-troubleshooting)). The first run pulls a ~200 MB CUDA base image.

> The compose file pins the VLM image to `ghcr.io/ggml-org/llama.cpp:server-cuda` (the
> CUDA-12 build). Do **not** switch it to `:server-cuda13` — that tag needs CUDA ≥ 13.3
> and hard-fails on older host drivers with `nvidia-container-cli: requirement error`.

---

## 2. First run (one command)

From the repo root, in PowerShell:

```powershell
.\start.ps1
```

That's it. [`start.ps1`](../start.ps1) is written to be **Windows PowerShell 5.1-safe**
(no `&&`, no ternary) and does the whole job:

1. **Preflight — Docker.** Confirms the `docker` command exists, the daemon answers
   (`docker info`), and Compose v2 is available (`docker compose version`). Friendly,
   specific errors if not.
2. **Preflight — GPU.** Runs `nvidia-smi`, prints your GPU, and parses free VRAM. If less
   than the model needs (~6800 MiB for 8B, ~4600 MiB for 4B) it **warns before** the CUDA
   allocator would fail mid-load, and suggests closing GPU apps or using `-Variant 4b`.
3. **Model weights.** Creates the external `llama-cache` Docker volume, then pulls the
   two GGUF files into it via a throwaway `curlimages/curl` container (resumable
   `curl -C -`, `-f` so an HTTP 404 never gets written into `model.gguf`). Already-cached
   weights are detected with `test -f` and skipped.
   - **First run downloads ~6.2 GB** (8B: `Qwen3-VL-8B-Instruct-Q4_K_M.gguf` +
     `mmproj-...-F16.gguf`) from HuggingFace and can take **10–15 minutes**. Later runs
     are instant — the weights live in the volume, which survives `docker compose down`.
4. **Build + start.** `docker compose up -d --build --wait`. The first build also compiles
   the Vite frontend and bakes ~850 MB of CV weights (LPIPS + CLIP) into the backend image.
   Compose waits for both healthchecks to go green. The `llm` container reports healthy
   only *after* ~6 GB of weights are resident on the GPU — allow a few minutes on a cold
   start (its healthcheck `start_period` is 180 s).
5. **Report + open.** Prints a post-load VRAM number and opens
   **http://localhost:8000** in your browser.

When it's done you have three URLs:

| URL | What |
|-----|------|
| **http://localhost:8000** | The demo (frontend + API, same origin) |
| http://localhost:8000/api/docs | FastAPI's interactive API docs |
| http://localhost:8090/health | llama.cpp health — **debug only**, the browser never touches it |

> **Always browse via `localhost`, never a LAN IP like `http://192.168.x.x`.** The webcam
> (`getUserMedia`) requires a secure context; on a plain-HTTP LAN address it silently
> dies. `localhost` counts as secure; a LAN IP does not.

To stop the stack (weights stay in the volume):

```powershell
docker compose down
```

### `start.ps1` flags

| Flag | Effect |
|------|--------|
| `-Variant 4b` | Use the **VRAM escape hatch**: `Qwen3-VL-4B-Instruct` Q4_K_M (~3.3 GB loaded), freeing ~1.8 GB if the browser's WebGL contends with the model. Downloads a separate ~4.3 GB weight set on first use. Also settable via `$env:VLM_VARIANT`. Default is `8b`. |
| `-SkipBuild` | Reuse the existing backend image — runs `docker compose up -d --wait` without `--build`. Use after the first successful build when only restarting. |
| `-NoBrowser` | Don't auto-open http://localhost:8000 at the end. |

Examples:

```powershell
.\start.ps1 -Variant 4b          # low-VRAM machines, or heavy browser WebGL load
.\start.ps1 -SkipBuild           # fast restart, no rebuild
.\start.ps1 -Variant 4b -NoBrowser
```

---

## 3. Using the five features

Open http://localhost:8000 and scroll — each feature is a full-height section.

### Feature 1 — the design

There's nothing to configure. The site is a dark, award-style single page: a WebGL hero,
glass panels, a `#7c5cff → #3ddc97` gradient, and GSAP + Lenis smooth-scroll motion. Just
scroll through it.

### Feature 2 — in-browser pose tracking (the `#pose` section)

1. Click **Start camera** and grant the browser's camera permission when prompted.
2. Once running you'll see your mirrored video with a Three.js skeleton overlay drawn from
   **33 MediaPipe BlazePose landmarks**, One-Euro smoothed. A chip shows live **fps** and
   `33 keypoints`.
3. Top-right is a **quality/compat toggle**:
   - **GPU · quality** — WebGL delegate, full landmark model (default).
   - **CPU · compat** — WASM delegate + the *lite* model. Slower, but **frees GPU
     memory** — flip to this if VRAM is tight (see [`vram-report.ps1`](#5-verifying-the-stack)).
4. **Stop camera** (bottom-right) releases the stream.

Pose runs **entirely in your browser** via WebGL/WASM. No video frame leaves the machine
for pose tracking.

### Feature 3 — the chatbot that sees you (the `#chat` section)

The chat is a local Qwen3-VL model that receives your webcam frame and pose with each
message.

1. Start the camera in the **pose** section first — the chat borrows that live stream.
   (If the camera is off, the chat shows *"start the camera in the section above to give it
   eyes."*)
2. Two toggle chips control what rides along with each message:
   - **send frame** — attaches one downscaled 768 px JPEG of the current webcam frame.
   - **send pose** — attaches your tracked skeleton as named keypoints plus a plain-English
     posture summary.
3. Type a question (or tap a suggestion like *"What am I doing right now?"*) and send.
   Tokens **stream** in live over Server-Sent Events.

> **Privacy note.** With **send frame** on, a downscaled webcam frame *is* sent to the
> local VLM container (over localhost, or to the host GPU if a remote visitor is using a
> tunnel — see [§6](#6-sharing-it-publicly-optional)). Pose tracking never leaves the
> browser; the chat frame does, but only as far as your own machine's model.

The first vision turn after a cold start is the slowest (the model is still warming). If
you see *"The local VLM is still warming up,"* wait ~1–3 minutes and retry.

### Feature 4 — art scoring v1 (the `#score` section)

1. **Drag-drop** (or click) an image into the dropzone — JPEG / PNG / WebP, up to 20 MB.
2. The backend computes **12 deterministic metrics** on the CPU in well under a second and
   shows a composite score ring plus a per-metric breakdown. Metrics that don't apply to
   the image (e.g. hue harmony on a monochrome piece) are dropped and the weights
   renormalise, so an image is never punished for a question that doesn't apply. A
   **degeneracy gate** floors featureless images (solid colour, gradient) to a low
   composite instead of letting them inflate.
3. Click **Ask the AI critic** to have the local VLM ("judge") write a grounded critique.
   It takes **about 10 seconds** — the model reads the image *and* all twelve metric
   readings before writing.

> **Honest limitation — how the judge works.** The critique is coupled to the math *by
> construction*: 4 of the 5 LLM dimensions are clamped to ±1 of metric-derived anchors, and
> the final score is a **0.65 metric / 0.35 LLM** blend. A large change in the metrics
> forces a large change in the verdict (a ~59-point metric lie moves the blended score
> ~55 points). This is deliberate — **the math drives the AI critique** — but it is
> bidirectional and mechanical: the judge is only as trustworthy as the metric table it is
> fed. It does **not** independently catch bad art. See
> [`RUBRIC-V2.md`](RUBRIC-V2.md) for the authoritative rubric.

### Feature 5 — art scoring v2 / compare (the `#compare` section)

1. Drop **two** images — a **reference** (e.g. a photo) and a **rendition** (e.g. a
   drawing of it).
2. The backend reports **4 similarity axes**: **structure** (SSIM), **perceptual**
   (LPIPS), **semantic** (CLIP cosine — the highest-weighted axis), and **shape** (edge
   distance-transform Chamfer + Hausdorff), plus a composite. A domain-gap alignment step
   corrects translation/scale before comparing.

---

## 4. Developer mode (hot reload)

Use this when you're editing the frontend or backend and want live reload. Instead of
baking everything into the backend image, you run **only the LLM in Docker** and run the
backend + frontend locally.

**Step 1 — start just the LLM container** (published on `:8090`):

```powershell
docker compose up -d llm
```

> The `llama-cache` volume must already hold the weights. If this is a fresh machine, run
> `.\start.ps1` once first (or at least let it complete the weight-download step) so the
> volume is populated.

**Step 2 — backend in a Python venv.** Python **3.12** is expected (the host's 3.13 still
has wheel gaps for the CV stack). `torch` **must** come from the CPU wheel index — a plain
`pip install torch` on the default index pulls multi-GB CUDA wheels that would fight the
VLM for VRAM:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements.txt --extra-index-url https://download.pytorch.org/whl/cpu

# point the local backend at the LLM container's published debug port,
# and run without a built frontend bundle (API-only mode):
$env:LLM_BASE_URL = "http://localhost:8090"
uvicorn app.main:app --port 8000 --app-dir backend
```

With no `FRONTEND_DIST` on disk, the backend logs a warning and serves **API only** — that's
expected; Vite serves the UI in the next step. (See
[`backend/app/main.py`](../backend/app/main.py) and
[`backend/app/config.py`](../backend/app/config.py).)

**Step 3 — frontend dev server** in a second terminal:

```powershell
npm install --prefix frontend
npm run dev --prefix frontend
```

Vite serves the app on **http://localhost:5173** (port is `strictPort`, so it never
silently falls back) and proxies `/api/*` to the backend on `:8000`. Browse via
`http://localhost:5173` — again, **localhost, not a LAN IP**, or the webcam dies.

npm scripts available in [`frontend/package.json`](../frontend/package.json): `dev`,
`build` (`tsc -b && vite build`), `preview`, and `vendor` (re-vendors the MediaPipe wasm +
`.task` models into `public/mediapipe`).

---

## 5. Verifying the stack

Two PowerShell scripts live in [`scripts/`](../scripts).

### `scripts\smoke.ps1` — end-to-end integration test

Run it **after** `.\start.ps1` (or `docker compose up -d --wait`):

```powershell
.\scripts\smoke.ps1
```

Nine checks, printed `[PASS]`/`[FAIL]`/`[SKIP]`, exit 0 only if all nine pass:

1. **GPU passthrough** — `docker run --gpus all … nvidia-smi` reports the GPU.
2. **LLM health** — `GET :8090/health` → 200.
3. **LLM vision round-trip** — posts a red JPEG and checks the answer contains "red"
   (proves the multimodal path actually works end to end).
4. **Backend health** — `GET :8000/api/health` returns `llm='ready'`.
5. **Frontend served** — `GET :8000/` returns HTML containing `root`.
6. **Score v1** — `POST /api/score/v1` returns all 12 metric keys + a composite.
7. **Score v2** — identical images score a composite > 80.
8. **Judge v1** — `POST /api/judge/v1` returns a critique + 5 integer scores.
9. **Chat SSE** — `POST /api/chat/stream` streams `event: token` lines.

All test images are synthesized in-process (no fixtures on disk). Flags: `-SkipGpuCheck`
(skips check 1's ~200 MB image pull), `-LlmUrl`, `-BackendUrl`.

### `scripts\vram-report.ps1` — VRAM headroom snapshot

The whole build is a ~10 GB VRAM balancing act. This prints used/free VRAM with an ASCII
gauge and a verdict:

```powershell
.\scripts\vram-report.ps1

# catch the peak while you drive the demo in the browser for ~30s:
.\scripts\vram-report.ps1 -Samples 15 -IntervalSeconds 2
```

Reference numbers measured on the reference RTX 3080: idle ~1.6 GB used; VLM loaded
~8212 MiB; VLM + one 768 px image turn ~8348 MiB (≈1704 MiB free). Verdict on **free**
memory: `≥ 800 MiB` OK, `< 800 MiB` WARN (flip pose to CPU), `< 400 MiB` CRITICAL (flip
pose to CPU, then switch to `Qwen3-VL-4B`). The measurement that matters most is one taken
**with the browser on the pose section, camera on, and a chat turn in flight** — the only
real concurrency test.

> On Windows the GPU runs in WDDM mode, so `nvidia-smi` can't attribute VRAM to a PID
> (and the containerized llama.cpp isn't a host PID). Per-process MiB shows `n/a`; the
> **Used total** is the trustworthy number.

---

## 6. Sharing it publicly (optional)

Local-only by default. To share it for free with no account or domain, use a **Cloudflare
Quick Tunnel**:

```powershell
cloudflared tunnel --url http://localhost:8000
```

It prints an `https://<random>.trycloudflare.com` URL that proxies to your local stack.

- Your PC and the stack must **stay running**; the URL **changes on every restart**.
- There's **no auth by default** — anyone with the link can use it. Cloudflare Access can
  gate it (also free) if you need to.
- Remote visitors use **their own webcam** — pose runs in *their* browser. Only chat and
  scoring compute hit your host GPU. **A remote visitor's webcam frame is sent to your host
  LLM** when they use the camera-aware chat — state that to anyone you share the link with.
- **Concurrency is limited.** One RTX 3080 and one llama.cpp process means chat/judge
  requests effectively serialize; a handful of simultaneous visitors will queue.

---

## 7. Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| **Webcam never turns on / permission never appears** | You're on a LAN IP or plain HTTP — an insecure context | Browse via **`http://localhost:8000`** (dev: `http://localhost:5173`). A public share must be **`https://`** (the tunnel already is). |
| **`start.ps1` warns "only N MiB free"** or the browser's WebGL glitches | VRAM pressure — the 8B model + browser WebGL exceed 10 GB | Close other GPU apps (games, other browsers, OBS, Stable Diffusion); flip the pose toggle to **CPU · compat**; or restart with **`.\start.ps1 -Variant 4b`**. Use `.\scripts\vram-report.ps1` to see where you are. |
| **`docker compose up` fails / a container never goes healthy** | Usually the `llm` container | `docker compose logs llm --tail 80` and `docker compose logs backend --tail 80`. Re-verify GPU passthrough: `docker run --rm --gpus all nvidia/cuda:12.6.0-base-ubuntu22.04 nvidia-smi`. |
| **"Docker is installed but the daemon is not responding"** | Docker Desktop not started | Start Docker Desktop, wait for the whale to stop animating, re-run. Confirm **Settings → General → "Use the WSL 2 based engine"** is on. |
| **`docker: command not found`** | Docker not installed / not on PATH | Install Docker Desktop, then reopen PowerShell so PATH refreshes. |
| **GPU passthrough smoke check fails** | NVIDIA Container Toolkit / driver / WSL2 GPU not wired up | Update the NVIDIA driver, ensure WSL2 GPU support, reboot, retry `docker run --rm --gpus all …`. There is no CPU fallback for the VLM. |
| **Model download fails with a 404** | The GGUF filenames on HuggingFace were renamed | `start.ps1` prints the repo-listing command and expected byte sizes; find the current Q4_K_M + mmproj-F16 files and re-run with the corrected URL. |
| **Port 8000 or 8090 already in use** | Another process holds the port | `Get-NetTCPConnection -LocalPort 8000 -State Listen` (or `8090`) to find the PID, then stop it. `:8090` is only the LLM debug port — the browser never needs it. |
| **Chat says "The local VLM is still warming up"** | Model still loading (cold start) or the `llm` container is down | Wait ~1–3 minutes after first start (6.2 GB has to land on the GPU), then retry. Check `docker compose ps` and `:8090/health`. |
| **`/api/health` shows `llm: loading` or `unreachable`** | `loading` = model warming; `unreachable` = llm container down or `LLM_BASE_URL` wrong | Wait for `loading`; for `unreachable`, check the llm container and (dev mode) that `LLM_BASE_URL=http://localhost:8090`. |
| **Judge returns HTTP 502 (`judge_parse_failed`)** | The model emitted non-JSON twice | Rare — just retry the request. |

For a fuller failure playbook and demo choreography, see
[`DEMO-RUNBOOK.md`](DEMO-RUNBOOK.md). The scoring rubric and judge coupling are documented
authoritatively in [`RUBRIC-V2.md`](RUBRIC-V2.md).
