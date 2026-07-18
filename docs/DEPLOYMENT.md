# Deployment & Sharing

How to let other people reach a SYNTH·SIGHT stack that is running on your machine.

SYNTH·SIGHT is **local-first by design**. The whole point is that one RTX 3080 in
one room runs the vision-language model, the browser does pose tracking client-side,
and no frame leaves the machine unless a user deliberately asks the camera-aware chat
a question. Nothing here changes that. "Deployment" for this project means: keep the
local stack running, and optionally expose port `8000` to the internet through a
tunnel so a remote visitor's browser can reach it.

There is no cloud build, no container registry push, no Kubernetes. If you are looking
for "how do I run it at all," that is [SETUP.md](SETUP.md); this document assumes the
stack already comes up cleanly with [`start.ps1`](../start.ps1).

---

## 1. Local-only (the default)

The default and recommended posture. You run the stack, you use it on the same PC.

```powershell
cd C:\Users\tping\Documents\vibe_coding_test
.\start.ps1
```

`start.ps1` preflights Docker + the GPU, ensures the Qwen3-VL weights are in the
`llama-cache` volume, runs `docker compose up -d --build --wait`, and opens
<http://localhost:8000>. Full setup details, prerequisites, and dev mode live in
[SETUP.md](SETUP.md). The demo-day checklist lives in
[DEMO-RUNBOOK.md](DEMO-RUNBOOK.md).

Two things about local access that bite people:

- **Use `http://localhost:8000`, never a LAN IP.** `getUserMedia` (the webcam API the
  pose section depends on) requires a *secure context*. `localhost` counts as secure;
  `http://192.168.x.x:8000` does not, so the pose and camera-aware-chat features
  silently die on a plain-HTTP LAN address. If you want another device on your LAN to
  get the webcam features, you must front the stack with HTTPS — which is exactly what
  the Cloudflare tunnel below gives you for free.
- **The stack is two containers**, `synthsight-backend` (port `8000`) and
  `synthsight-llm` (port `8090`, debug only — the browser never touches it). See
  [docker-compose.yml](../docker-compose.yml). Only `8000` needs to be reachable by a
  visitor; keep `8090` closed to the outside world.

To stop: `docker compose down` (weights stay in the `llama-cache` volume; it is
declared `external: true`, so nothing you run here re-downloads the 6.2 GB model).

---

## 2. Free public sharing — Cloudflare Quick Tunnel

You can hand someone a working `https://` URL without buying a domain, opening a
router port, or creating any account. A Cloudflare **Quick Tunnel** dials *out* from
your PC to Cloudflare's edge and proxies an ephemeral hostname back to
`http://localhost:8000`.

### 2.1 Install `cloudflared`

```powershell
winget install --id Cloudflare.cloudflared
```

Reopen PowerShell afterward so `PATH` picks up the new binary, then confirm:

```powershell
cloudflared --version
```

(If you do not have winget, download the `cloudflared` Windows binary from
Cloudflare's releases page and put it on your `PATH`. No account is required for a
Quick Tunnel either way.)

### 2.2 Bring the local stack up first

The tunnel only forwards bytes; it does not start anything. Make sure the stack is
healthy before you expose it:

```powershell
.\start.ps1
.\scripts\smoke.ps1   # optional but recommended: 9 green checks = actually working
```

### 2.3 Start the tunnel

```powershell
cloudflared tunnel --url http://localhost:8000
```

`cloudflared` prints a banner with a line like:

```
+--------------------------------------------------------------------------------------------+
|  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |
|  https://random-words-1234.trycloudflare.com                                               |
+--------------------------------------------------------------------------------------------+
```

Share that `https://<random>.trycloudflare.com` URL. It proxies straight to your local
`:8000`, so a remote visitor gets the full site — hero, pose tracking, chat, and both
scoring engines — served over HTTPS (so their webcam works).

Leave the `cloudflared` window open for as long as you want the link to work. Closing
it (or Ctrl-C) tears the tunnel down instantly.

### 2.4 What must stay running

The tunnel is a straw, not a copy. For the public URL to work, **all of this has to
stay up on your PC**:

| Component | Why |
|---|---|
| Docker Desktop + both containers | they *are* the app and the GPU model |
| The `cloudflared` process | it *is* the tunnel |
| The PC itself (no sleep) | everything above lives here |

If the machine sleeps, Docker stops, or the `cloudflared` window closes, the link goes
dead. Consider disabling sleep for the duration (Windows Settings → System → Power).

---

## 3. Things you must tell your visitors (and yourself)

### The URL is ephemeral

A Quick Tunnel hostname is **randomly assigned and changes every time you restart
`cloudflared`**. There is no way to keep the same `trycloudflare.com` address across
restarts — that is a paid/named-tunnel feature (see [§6](#6-paid-upgrade-paths)). Do
not print it on a slide; generate it live and paste it into chat.

### There is NO authentication by default

Anyone with the link can use your GPU. A Quick Tunnel is wide open — no password, no
allow-list. Treat the URL as a secret and only paste it where you trust the audience.

If you need a real gate, put **Cloudflare Access** in front of it (free tier):
Cloudflare's Zero Trust dashboard can require an email one-time-PIN or an identity
provider before the tunnel is reachable. That requires a (free) Cloudflare account and
a named tunnel rather than a Quick Tunnel, so it is a small step up in setup — but it
is the correct answer to "I want to share this but not with the whole internet."

### Privacy: where does a visitor's data actually go?

This is the honest, important part. The architecture splits cleanly:

- **Pose tracking runs entirely in the visitor's own browser.** MediaPipe BlazePose
  executes on their WebGL/WASM. Their webcam frames for *pose* never leave their
  machine and never reach your GPU. Even over the tunnel, the pose overlay is 100%
  client-side.
- **Chat and scoring compute run on your host GPU.** When a visitor drops an image
  into the art scorer or asks the AI critic, that image is uploaded to your backend
  and processed on your machine.
- **Camera-aware chat sends one frame to your host.** The chat feature "sees" by
  attaching the *current webcam frame* (a downscaled JPEG) plus the pose landmarks as
  text to each message — see [`backend/app/routers/chat.py`](../backend/app/routers/chat.py).
  So **the moment a remote visitor uses the camera-aware chat, a picture of them
  travels over the tunnel to your PC and into the local VLM.** It is not stored to
  disk, but it does reach your machine. Say this out loud to anyone you share the link
  with. It is the one place the "nothing leaves your machine" story becomes "nothing
  leaves *the host's* machine," and remote users deserve to know their frame lands on
  someone else's computer.

---

## 4. The single-GPU concurrency reality

There is exactly one RTX 3080, and the VLM is the only thing that can talk to it. That
caps how many people the public link can actually serve at once.

- **VLM calls serialize.** The art-critic judge holds an `asyncio.Semaphore(1)` in
  [`backend/app/routers/judge.py`](../backend/app/routers/judge.py) precisely because
  llama.cpp at `n_ctx=4096` cannot hold two multimodal generations at the same time —
  a second concurrent request measured as a 502/503. So judge requests **queue**: if
  three visitors hit "Ask the AI critic" together, they are served one after another,
  not in parallel.
- **The judge is slow.** A single judge turn is roughly **~10 seconds** (image encode
  on the GPU + generation). Serialized, that is the per-user cost stacking up. Chat
  token streaming is faster (~100 tok/s) but still shares the one model.
- **VRAM is already near the ceiling.** The 8B model sits at ~8.3 GB of the 10 GB
  card, leaving ~1.7 GB of headroom (measured). There is no room to run a second model
  instance for parallelism. See [`scripts/vram-report.ps1`](../scripts/vram-report.ps1)
  and [DEMO-RUNBOOK.md](DEMO-RUNBOOK.md) for the real numbers.

**Practical guidance:** a handful of people taking turns is completely fine — that is
the intended use (a demo, a small group, a link to a few friends). **A viral link is
not.** If dozens of people click at once, the judge/chat queue backs up and everyone
sees slow responses or the occasional `503 llm_unavailable`. This is a showcase of a
single local GPU, not a scalable service; share it accordingly.

---

## 5. Stopping and rotating the tunnel

- **Stop the tunnel (keep the stack):** Ctrl-C in the `cloudflared` window, or close
  it. The URL dies immediately; the local site still works on `localhost`.
- **Rotate to a fresh URL:** stop `cloudflared` and start it again. You get a new
  random `trycloudflare.com` hostname. This is the fastest way to "revoke" a link you
  over-shared — the old one stops resolving as soon as the old process ends.
- **Stop everything:**

  ```powershell
  # Ctrl-C the cloudflared window first, then:
  docker compose down
  ```

  `docker compose down` frees ~8.3 GB of VRAM immediately and leaves the model weights
  in the `llama-cache` volume for next time. Do **not** run `docker compose down -v` —
  that would try to delete the volume (it is `external`, so it is protected, but do not
  rely on that).

---

## 6. Paid upgrade paths

Only reach for these if the free path genuinely does not fit. None of them are needed
for the intended use.

- **A stable, named tunnel (needs a domain).** If you own a domain on Cloudflare, you
  can create a *named* tunnel with a **fixed** hostname (e.g. `demo.example.com`)
  instead of a random `trycloudflare.com` one, run it as a background service, and gate
  it with Cloudflare Access. This is the right move only if you are going to share the
  same address repeatedly. It costs a domain, not much else.
- **A cloud GPU.** You *could* run the whole stack on a rented cloud GPU so it survives
  your PC sleeping and scales past one card. **This defeats the entire premise of the
  project** — "RUNNING 100% LOCALLY ON ONE RTX 3080." If you need a hosted, multi-user
  service, this is a different project, not a deployment of this one. Mentioned only
  for completeness.

---

## Quick reference

```powershell
# 1. Bring the local stack up
.\start.ps1
.\scripts\smoke.ps1                          # verify: 9 green checks

# 2. Expose it (separate window; leave it open)
cloudflared tunnel --url http://localhost:8000
#   -> share the printed https://<random>.trycloudflare.com

# 3. Tear down
#   Ctrl-C the cloudflared window   (kills the public URL)
docker compose down                          # stops the stack, keeps the weights
```

| Fact | Value |
|---|---|
| Account needed for Quick Tunnel | none |
| Domain needed for Quick Tunnel | none |
| URL stability | ephemeral — new random host on every restart |
| Auth by default | none (add Cloudflare Access to gate it) |
| Pose tracking location | visitor's browser (never hits host GPU) |
| Chat/scoring location | host GPU |
| Camera-aware chat frame | uploaded to host, into the local VLM |
| Concurrency | VLM serializes; judge ~10 s each; a few users OK, a crowd is not |

**Related docs:** [SETUP.md](SETUP.md) · [DEMO-RUNBOOK.md](DEMO-RUNBOOK.md) ·
[DEVELOPMENT.md](DEVELOPMENT.md) · [RUBRIC-V2.md](RUBRIC-V2.md)
