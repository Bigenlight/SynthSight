# SYNTH·SIGHT — Demo Runbook

The pre-flight checklist for showing this thing to a human. Everything below runs on
localhost: one RTX 3080, two containers, no network dependency after the first setup.

> **The one-line version:** run `.\start.ps1` fifteen minutes early, run
> `.\scripts\smoke.ps1` until all nine checks are green, run `.\scripts\vram-report.ps1`
> **with the browser open on the pose section**, close Zoom/Teams/OBS, and open
> **http://localhost:8000** — never a LAN IP.

---

## T-15 min — bring the stack up

```powershell
cd C:\Users\tping\Documents\vibe_coding_test
.\start.ps1
```

`start.ps1` does the whole thing: preflight (`docker info`, `nvidia-smi`), creates the
`llama-cache` volume, curls the model files **if missing**, `docker compose up -d --build --wait`,
then opens the browser.

- [ ] **Start it 15 minutes early, not 2.** On a machine where `llama-cache` is already
      populated (which is the case here — `/models/model.gguf` 5.03 GB and
      `/models/mmproj.gguf` 1.16 GB are already in the volume), the download steps are
      instant and bring-up is ~1–3 min. On a **fresh** machine the first run pulls ~6.2 GB
      and takes 10–15 min. Never find this out during the demo.
- [ ] **Watch for `--wait` returning.** It blocks until both healthchecks pass. The `llm`
      service has `start_period: 180s` — the model needs to mmap and warm the CUDA context.
- [ ] If `start.ps1` reports a **404 on a model URL**, the HF filenames moved. List the repo
      at <https://huggingface.co/api/models/Qwen/Qwen3-VL-8B-Instruct-GGUF> and pick the
      `Q4_K_M` (expected 5,027,784,800 bytes) and `mmproj ... F16` (1,159,029,824 bytes)
      entries. Only bites on a fresh machine.

## T-10 min — smoke test

```powershell
.\scripts\smoke.ps1
```

Exit code 0 = demo-ready. Nine checks, in dependency order:

| # | Check | What it proves |
|---|---|---|
| 1 | GPU passthrough (`docker run --gpus all … nvidia-smi`) | WSL2 → CUDA works at all |
| 2 | `GET :8090/health` | llama.cpp is up and the model finished loading |
| 3 | **Vision round-trip** — 64×64 red JPEG → answer contains "red" | the entire `mtmd` multimodal path on `server-cuda` |
| 4 | `GET :8000/api/health` → `llm='ready'` | backend can reach the llm container |
| 5 | `GET :8000/` → HTML with `root` | the Vite build actually landed in the image |
| 6 | `POST /api/score/v1` | all 12 deterministic metrics present, composite 0–100 |
| 7 | `POST /api/score/v2` with the same image twice → composite > 80 | similarity pipeline isn't miswired |
| 8 | `POST /api/judge/v1` | VLM judge returns parseable JSON with five 0–5 scores |
| 9 | `POST /api/chat/stream` | SSE `event: token` lines arrive and say "hello" |

Test images are synthesized in-script with `System.Drawing` — no fixtures in git. See
[`scripts/test-payloads/README.md`](../scripts/test-payloads/README.md).

- [ ] **All nine green.** Check 3 is the one that matters most: it is the only thing that
      proves the GPU vision encoder works before you point a webcam at a room full of people.
- [ ] Check 2 fails with **503** → the model is still loading. Wait 60s, re-run.
- [ ] Check 4 says **`loading`** → same; **`unreachable`** → `docker compose ps`, the `llm`
      service is down or unhealthy.
- [ ] Check 5 fails → the frontend build stage didn't produce `dist`. `docker compose build backend`.
- [ ] Check 8 returns **502** (`judge_parse_failed`) → the model emitted non-JSON twice in a
      row. Rare; re-run. If it repeats, the judge still degrades gracefully in the UI —
      but expect to skip the "AI critic" beat.
- [ ] Skipping check 1 to avoid a 200 MB image pull: `.\scripts\smoke.ps1 -SkipGpuCheck`
      (but then checks 2–3 are your GPU proof, which is fine).

## T-5 min — the VRAM measurement that was never taken

This is **the single biggest unknown in the build**. Research measured the VLM alone at
8348 MiB with an image turn in flight → 1704 MiB free. It never measured that *concurrently*
with Chrome running the pose section (three.js + Bloom + MediaPipe's WebGL delegate).
Do it now, not on stage.

1. Open **http://localhost:8000**, scroll to the **pose** section, click **start camera**,
   wait for the skeleton to render.
2. Scroll to **chat**, send a message so a turn is in flight.
3. In another window:

```powershell
.\scripts\vram-report.ps1 -Samples 15 -IntervalSeconds 2
```

The script prints a used/free/total table, a gauge, per-process compute apps, and a verdict
against the measured reference points.

| Free VRAM | Verdict | Action |
|---|---|---|
| ≥ 800 MiB | OK | proceed |
| < 800 MiB | **WARN** | flip escape hatch 1 pre-emptively |
| < 400 MiB | **CRITICAL** | escape hatch 1, then 2 |

**Record the number here after every demo run:**

| Date | Condition | Used MiB | Free MiB | Notes |
|---|---|---|---|---|
| 2026-07-17 | Research baseline, idle, no containers | ~1560–1760 | ~8.5 GB | measured during research |
| 2026-07-17 | **Idle baseline with a normal desktop open** | **2519** | **7721** | **measured by `vram-report.ps1` — see warning below** |
| 2026-07-17 | VLM only, no browser (research) | 8212 | 2028 | measured |
| 2026-07-17 | VLM + one 768px image turn (research) | 8348 | 1704 | measured |
| _____ | VLM + browser on pose + chat turn | _____ | _____ | ← **fill this in, it is the real number** |

> ### ⚠️ The baseline is not free — read this before you trust the 1704 MiB figure
>
> The research baseline of ~1.6 GB was measured on a **quiet** desktop. A `vram-report.ps1`
> run on 2026-07-17 with an ordinary working set open (Chrome ×2, VS Code, Slack, Discord,
> **Zoom**, Docker Desktop, a wallpaper engine, Edge WebViews — 30 GPU-attached processes)
> measured **2519 MiB idle: ~900 MiB above the research baseline.**
>
> That ~900 MiB comes straight out of the 1704 MiB the demo was budgeted to have. Loading
> the VLM on top of *this* desktop lands around **9.1 GB used / ~1.1 GB free** — inside
> WARN territory *before* Chrome allocates a single WebGL context for three.js or MediaPipe.
>
> **So the "close everything" step below is not hygiene, it is the VRAM budget.** Closing
> Zoom/Discord/Slack/Code and the spare Chromes is what buys back the headroom the measured
> numbers assume. Re-run `vram-report.ps1` **after** closing them and confirm idle is near
> ~1.6 GB before you bring the stack up.

Also open **chrome://gpu** in a spare tab once and confirm no "context lost" entries.

### Escape hatch 1 — pose CPU delegate (frees the MediaPipe WebGL footprint, ~100–300 MB)

In the pose section, flip the **quality / compat** chip from **GPU** to **CPU**. It swaps
`pose_landmarker_full.task` for `pose_landmarker_lite.task` and moves inference off WebGL.
Costs some tracking accuracy and fps; costs zero downtime. Do this first, always.

### Escape hatch 2 — Qwen3-VL-4B (frees ~1.8 GB)

Swap the VLM to `Qwen3-VL-4B-Instruct-GGUF` Q4_K_M (~3.3 GB) per the README, then
`docker compose up -d --wait`. Same server flags. Costs ~60s of downtime plus a download
on a fresh machine. This is the parachute, not the plan.

---

## T-2 min — the physical world

- [ ] **Close Zoom, Teams, OBS, Discord, and any other camera app.** Two reasons, both fatal:
      they seize the webcam exclusively (`getUserMedia` throws `NotReadableError` and the pose
      section shows *"Camera is in use by another app — close it and retry"*), **and** they hold
      VRAM you have budgeted to the model — measured at ~900 MiB on this machine. This is the
      #1 live-demo failure and it is 100% preventable.
- [ ] **Close Slack, VS Code, wallpaper engines and spare Chrome windows too.** They don't
      touch the camera, but they are GPU clients. See the baseline warning above.
- [ ] **Re-run `.\scripts\vram-report.ps1` after closing things.** Idle should read ~1.6 GB.
      If it still reads ~2.5 GB, something big is still attached — the process list in the
      report names them.
- [ ] **Use `http://localhost:8000`.** Not `http://192.168.x.x:8000`, not the machine's
      hostname. A LAN IP is an **insecure origin**: `getUserMedia` is unavailable and the
      entire pose half of the demo silently dies. If you are screen-sharing, share the
      window — do not have a viewer "just open it on their laptop".
- [ ] **One browser tab only.** Every extra tab with a WebGL context eats into the ~1.7 GB
      of headroom. Close the vram-report window's browser tabs, close chrome://gpu.
- [ ] **Grant camera permission before the audience is watching.** The first `getUserMedia`
      shows a permission prompt; click Allow once so it is remembered.
- [ ] Have **one photo and one drawing of the same subject** ready on the desktop for the
      Compare section. A phone photo of a mug + a sketch of a mug is perfect. Both < 20 MB.
- [ ] Have **one artwork image** ready for the Score section.
- [ ] Set the browser zoom to 100% and go fullscreen (F11). Kill notifications.

---

## The run of show (~6 minutes)

1. **Hero** (20s) — let the shader gradient and the SplitText headline land. Say the line:
   *"Everything on this page is running on one GPU in this room. No API keys, no cloud."*
2. **Pose** (90s) — start camera. Wave. The skeleton tracks at 30fps with wrist light
   trails. Point out: 33 keypoints, in-browser WASM/WebGL, zero VRAM taken from the model,
   frames never leave the machine.
3. **Chat** (2 min) — the money shot. Ask **"What am I doing right now?"** while striking a
   pose. It sees the frame *and* receives the tracked skeleton as text. Then
   **"Describe my pose like a sports commentator."** Note the `👁 saw your camera` chip and
   the ~105 tok/s stream.
4. **Score** (90s) — drop an artwork. Twelve classical metrics resolve in milliseconds.
   Then **"Ask the AI critic"** and open *"How it argued with the instruments"* — the model
   disagreeing with a metric ("the edge-density reading is inflated by grain here") is the
   wow moment. The composite is computed by the backend; the model never emits the number.
5. **Compare** (60s) — photo + drawing. Four axes: structure, perceptual, semantic, shape.
   Point at the semantic ring: CLIP recognizes the same subject across the style gap that
   destroys SSIM.

---

## If it breaks on stage

| Symptom | Cause | Fix |
|---|---|---|
| Chat stalls, no tokens | llm container wedged or OOM | `docker compose logs llm --tail 50` |
| Chat stalls, still no idea | — | `docker compose restart llm` — **~30–60s**, weights stay in the volume and re-mmap fast |
| Everything freezes for ~5s, then "WebGL context lost" | Windows **TDR**: a >5s GPU stall makes Windows reset the driver | **Reload the tab.** Then flip pose to CPU delegate. This is the VRAM ceiling talking |
| Skeleton frozen, video live | MediaPipe WebGL delegate memory growth (long sessions) | Flip the quality/compat chip to CPU — it is wired, not decorative |
| "Camera denied" | permission | Camera icon in the address bar → Allow → reload |
| "No webcam detected" | unplugged / disabled | Windows Settings → Privacy → Camera |
| "Camera is in use by another app" | Zoom/Teams/OBS | Close it, click retry |
| Chat panel: "The local VLM is still warming up" | container not healthy yet | Wait ~1–3 min; `.\scripts\smoke.ps1` check 2 |
| Critic panel: "The critic choked on its own JSON" | judge parse failed twice | Click retry. Move on if it repeats |
| Port 8000 or 8090 already taken | something else is bound | `netstat -ano \| findstr :8000`, kill it, or edit the port mapping in `docker-compose.yml` |
| Score endpoints 413 | image > 20 MB | Use a smaller file |
| Score endpoints 422 | not a decodable image | HEIC won't decode — export to JPEG |
| Sideways phone photo scores oddly | it shouldn't — EXIF transpose runs first | If it does, re-export the image |

**Nuclear option (~2 min):**

```powershell
docker compose down
docker compose up -d --wait
.\scripts\smoke.ps1
```

The `llama-cache` volume is `external: true` — `docker compose down` never touches it, so
you never re-download 6.2 GB. Do **not** run `docker compose down -v` unless you want to
spend 15 minutes re-fetching the model.

---

## Post-demo

- [ ] `docker compose down` (frees ~8.3 GB of VRAM immediately).
- [ ] Fill in the concurrent VRAM row in the table above.
- [ ] Note anything the critic said that landed well — the good lines are demo material.
