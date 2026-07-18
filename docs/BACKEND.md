# SYNTH·SIGHT — Backend Reference

The backend is **Tier 2** of the three-tier stack: a single FastAPI application
(`python:3.12` container) that serves the built frontend bundle same-origin under
`/`, exposes the `/api/*` routes, owns **all** image mathematics (numpy, OpenCV,
scikit-image, torch on CPU), and proxies every byte of LLM traffic to the
llama.cpp VLM. The browser talks to exactly one origin, so there is **no CORS
middleware and no COOP/COEP headers** — on purpose.

For how the three tiers fit together see [ARCHITECTURE.md](ARCHITECTURE.md); for
the exact scoring formulas and the validation/repair story see
[RUBRIC-V2.md](RUBRIC-V2.md), which is authoritative for the rubric.

- Source root: [`backend/app/`](../backend/app)
- App version: `1.0.0` ([`backend/app/__init__.py`](../backend/app/__init__.py))
- Python: 3.12 (container base image)

---

## 1. Application layout

```
backend/app/
  __init__.py          __version__ = "1.0.0"; package docstring
  main.py              FastAPI app: router registration, /api/health, static mount
  config.py            frozen-dataclass settings from os.environ
  schemas.py           Pydantic wire models (the API contract)
  routers/
    chat.py            POST /api/chat/stream          (SSE)
    score_v1.py        POST /api/score/v1             (single image → 12 metrics)
    score_v2.py        POST /api/score/v2             (2 images → 4 axes)
    judge.py           POST /api/judge/v1, /api/judge/v2  (VLM art critic)
  services/
    llm_client.py      the ONLY module that talks to the VLM
    metrics_composition.py   6 composition metrics + degeneracy gate
    metrics_color.py         6 colour/detail metrics
    similarity.py            v2 4-axis engine (SSIM/LPIPS/CLIP/shape)
    judge.py                 anchor-clamp + blend + retry orchestration
    prompts.py               rubric-anchored prompt text + metric tables
```

### `main.py` — wiring order is load-bearing

[`backend/app/main.py`](../backend/app/main.py) builds the app in a strict
three-step order:

1. **Register every `/api/*` router.**
2. **Define `GET /api/health`.**
3. **Last**, mount the built frontend at `/`.

Step 3 must come last: a `StaticFiles` mount at the root swallows every path
below it, so any API route registered afterwards would be shadowed.

**Resilient router loop.** Routers are loaded by name from a tuple, each in its
own `try/except`:

```python
ROUTER_MODULES = ("chat", "score_v1", "score_v2", "judge")
```

Each module imports heavy CV/ML stacks at import time (torch, cv2, lpips,
open_clip). The loop attempts **all** of them, logging a full traceback for any
that fail, and then — if `failed` is non-empty — raises `RuntimeError` and
**refuses to start**. This is deliberate: a partially-wired API would pass the
container healthcheck (compose reports green) while answering `404` on the broken
endpoint mid-demo, with the real cause buried in container logs. Failing fast
with every broken router's traceback in one `docker compose up` is strictly
better. Common cause: a dependency missing from
[`backend/requirements.txt`](../backend/requirements.txt).

**Static mount.** `_mount_frontend()` mounts `StaticFiles(directory=dist,
html=True)` at `/` **only if the directory exists**. In the container `dist` is
`/app/static` (the baked Vite build), so `/` serves `index.html`. In dev mode
the directory is absent, the app logs a warning and runs **API-only** while Vite
serves the UI on `:5173` and proxies `/api` back here.

### `config.py` — settings

[`backend/app/config.py`](../backend/app/config.py) is intentionally
dependency-free: plain `os.environ` reads into a **frozen dataclass**
(`pydantic-settings` is deliberately *not* installed — this module is imported by
every router, so it stays import-cheap). A single shared instance `settings` is
resolved once at import.

| Setting | Env var | Default | Meaning |
|---|---|---|---|
| `LLM_BASE_URL` | `LLM_BASE_URL` | `http://llm:8080` | Base URL of the llama.cpp OpenAI-compatible server. `http://llm:8080` inside compose; `http://localhost:8090` in dev mode. Trailing `/` is stripped so callers can safely do `f"{settings.LLM_BASE_URL}/health"`. |
| `FRONTEND_DIST` | `FRONTEND_DIST` | `/app/static` | Directory of the built Vite bundle; mounted at `/` if it exists. |
| `MAX_UPLOAD_BYTES` | `MAX_UPLOAD_BYTES` | `20_000_000` (20 MB) | Hard per-file ceiling on every uploaded image. Readers stream in chunks and abort with **413** the moment the running byte count crosses it. |

Lower-case aliases (`settings.llm_base_url`, etc.) are read-only properties so
both spellings resolve; the canonical names are `UPPER_CASE`.

### `schemas.py` — the wire contract

[`backend/app/schemas.py`](../backend/app/schemas.py) holds the Pydantic response
models, mirrored 1:1 by TypeScript interfaces in `frontend/src/lib/api.ts`. Field
names and the ordering of the `JudgeScores*` models are **load-bearing** and must
not change (the judge prompt declares its JSON keys in this exact order —
commentary before scores forces the model to reason before committing to a
number).

| Model | Used by | Key fields |
|---|---|---|
| `ChatMessage` | chat history | `role`, `content` (plain text only — images are never replayed from history) |
| `PosePayload` | chat | `landmarks: List[Dict]`, `summary: str` |
| `ChatStreamRequest` | `POST /api/chat/stream` | `message`, `history`, `image_base64` (full `data:image/...` URI), `pose` |
| `MetricResult` | v1 | `raw`, `score` (0-100), `description`, `applicable` |
| `ScoreV1Response` | `POST /api/score/v1` | `metrics: Dict[str, MetricResult]`, `composite`, `weights` |
| `JudgeScoresV1` | judge v1 | five 0-5 ints: `composition`, `color_harmony`, `detail_craft`, `balance_symmetry`, `originality_impact` |
| `JudgeV1Response` | `POST /api/judge/v1` | `metric_commentary`, `critique`, `scores`, `confidence`, `llm_composite`, `blended_composite` |
| `AxisResult` | v2 | `raw`, `score`, `description` (no `applicable` — an axis is always reported) |
| `ScoreV2Response` | `POST /api/score/v2` | `axes: Dict[str, AxisResult]`, `composite`, `weights` |
| `JudgeScoresV2` | judge v2 | five 0-5 ints: `subject_fidelity`, `proportion_accuracy`, `color_tonal_fidelity`, `detail_translation`, `overall_likeness` |
| `JudgeV2Response` | `POST /api/judge/v2` | same shape as `JudgeV1Response` |
| `HealthResponse` | `GET /api/health` | `status`, `llm` (`ready` / `loading` / `unreachable`) |

> **Note.** The `JudgeV1Response` docstring in `schemas.py` still describes a
> `0.5/0.5` blend; the *actual* blend performed in
> [`services/judge.py`](../backend/app/services/judge.py) is **`0.65` metric /
> `0.35` LLM** (see [§6](#6-the-judge-vlm-art-critic)). The code is authoritative.

Interactive OpenAPI docs are served at **`/api/docs`** (`openapi_url=/api/openapi.json`); ReDoc is disabled.

---

## 2. Endpoints

All routes are same-origin on the backend port **`:8000`**. The VLM container
port `:8090` is internal/debug only — never called by the browser.

| Method | Path | Body | Success | Notable errors |
|---|---|---|---|---|
| `GET`  | `/api/health` | — | `200` `HealthResponse` | never errors (LLM probe is swallowed) |
| `POST` | `/api/score/v1` | multipart `image` | `200` `ScoreV1Response` | `413`, `422` |
| `POST` | `/api/score/v2` | multipart `reference`, `rendition` | `200` `ScoreV2Response` | `413`, `422` |
| `POST` | `/api/judge/v1` | multipart `image` + form `metrics` | `200` `JudgeV1Response` | `413`, `422`, `502`, `503` |
| `POST` | `/api/judge/v2` | multipart `reference`, `rendition` + form `metrics` | `200` `JudgeV2Response` | `413`, `422`, `502`, `503` |
| `POST` | `/api/chat/stream` | JSON `ChatStreamRequest` | `200` `text/event-stream` | `422`; errors are streamed as SSE `error` events, not HTTP codes |

### Shared upload discipline

Every image endpoint reads the `UploadFile` **in 1 MiB chunks**, aborting with
**413** the instant the running total exceeds `MAX_UPLOAD_BYTES` (never buffering
an unbounded upload), and treats an empty upload as **422**.

Decoding is **Pillow-first**: `Image.open()` → `ImageOps.exif_transpose()` →
`convert("RGB")` → numpy → `cv2.cvtColor(..., COLOR_RGB2BGR)`. Pillow is used
first because `cv2.imdecode` silently ignores EXIF orientation, which rotates
every phone photo sideways and destroys the geometric metrics/axes. The decode
`except` clause explicitly catches **`Image.DecompressionBombError`** alongside
`UnidentifiedImageError / OSError / ValueError` and maps all of them to **422**
(`"not a decodable image"`) — a decompression-bomb image (a small file that
expands to a huge canvas) is rejected as undecodable rather than being allowed to
exhaust memory. The judge endpoints validate with `Image.verify()` instead
(they forward the **original** bytes to the VLM, not a re-encode).

### `GET /api/health`

Liveness of this process plus readiness of the VLM behind it. It probes
`{LLM_BASE_URL}/health` with a **2-second timeout** (the nav polls this every
10 s; a hung probe must never stall the UI). llama.cpp answers its `/health` with
`200` once the model is loaded and `503` while still loading; any connect
error/timeout maps to `unreachable`. This endpoint itself always returns `200`.

```json
{ "status": "ok", "llm": "ready" }   // llm ∈ {ready, loading, unreachable}
```

```bash
curl -s http://localhost:8000/api/health
```

### `POST /api/score/v1`

Multipart upload of a single field `image`. Runs the 12 deterministic metrics
(see [§4](#4-scoring-engine-v1--12-metrics)) on a worker thread
(`anyio.to_thread.run_sync`, because the metrics are CPU-bound and the event loop
is also proxying SSE chat tokens) and returns the metric table, composite, and
weight vector.

```bash
curl -s -X POST http://localhost:8000/api/score/v1 \
  -F "image=@painting.jpg"
```

```json
{
  "metrics": {
    "rule_of_thirds": { "raw": 0.31, "score": 88.6, "description": "saliency mass concentration …", "applicable": true },
    "…": {}
  },
  "composite": 62.4,
  "weights": { "rule_of_thirds": 0.12, "golden_ratio": 0.04, "…": 0.12 }
}
```

### `POST /api/score/v2`

Multipart with **two** file fields: `reference` (the photo/original) and
`rendition` (the drawing/render of it). Runs the 4-axis similarity engine
(see [§5](#5-similarity-engine-v2--4-axes)) on a worker thread.

```bash
curl -s -X POST http://localhost:8000/api/score/v2 \
  -F "reference=@photo.jpg" \
  -F "rendition=@drawing.png"
```

```json
{
  "axes": {
    "semantic":   { "raw": 0.81, "score": 65.0, "description": "CLIP ViT-B-32 embedding cosine …" },
    "shape":      { "raw": 0.02, "score": 74.3, "description": "silhouette match via edge distance transforms …" },
    "perceptual": { "raw": 0.34, "score": 57.5, "description": "LPIPS (AlexNet) perceptual distance, inverted …" },
    "structure":  { "raw": 0.22, "score": 22.0, "description": "SSIM on aligned grayscale …" }
  },
  "composite": 58.9,
  "weights": { "structure": 0.15, "perceptual": 0.20, "semantic": 0.40, "shape": 0.25 }
}
```

### `POST /api/judge/v1` and `POST /api/judge/v2`

The VLM art critic. **Both** take the image(s) as multipart files **plus a form
field `metrics`** carrying the JSON of the corresponding `ScoreV1Response` /
`ScoreV2Response` (the frontend scores first, then passes that table into the
judge). The judge grounds its critique in those readings; see
[§6](#6-the-judge-vlm-art-critic).

The `metrics` field is `json.loads`-parsed and `model_validate`-d against the
matching response model; bad JSON, a non-object, or a schema mismatch is **422**.

`v1` — file `image`, form `metrics` (a `ScoreV1Response`):

```bash
# Score first, capture the JSON, then judge with it.
curl -s -X POST http://localhost:8000/api/score/v1 -F "image=@painting.jpg" > v1.json

curl -s -X POST http://localhost:8000/api/judge/v1 \
  -F "image=@painting.jpg" \
  -F "metrics=<v1.json"
```

`v2` — files `reference` + `rendition`, form `metrics` (a `ScoreV2Response`):

```bash
curl -s -X POST http://localhost:8000/api/score/v2 \
  -F "reference=@photo.jpg" -F "rendition=@drawing.png" > v2.json

curl -s -X POST http://localhost:8000/api/judge/v2 \
  -F "reference=@photo.jpg" \
  -F "rendition=@drawing.png" \
  -F "metrics=<v2.json"
```

Response (both versions share the shape):

```json
{
  "metric_commentary": "rule_of_thirds 89/100 — the subject does sit on the left third — AGREE …",
  "critique": "The instrument readings broadly match what I see …",
  "scores": { "composition": 4, "color_harmony": 3, "detail_craft": 4, "balance_symmetry": 3, "originality_impact": 4 },
  "confidence": 4,
  "llm_composite": 72.0,
  "blended_composite": 65.8
}
```

**Judge error mapping** (from [`routers/judge.py`](../backend/app/routers/judge.py)):

| Condition | Code | Detail |
|---|---|---|
| VLM unreachable / still loading / timed out (`LlmUnavailableError`) | `503` | `llm_unavailable` |
| Model output unparseable **after one retry** (`JudgeParseError`) | `502` | `judge_parse_failed` |
| Any other unexpected judge failure | `502` | `judge_failed` |
| Upload over the size cap | `413` | `'<field>' is larger than the 20MB upload limit` |
| Bad `metrics` JSON / undecodable image / empty upload | `422` | field-specific message |

### `POST /api/chat/stream`

JSON body `ChatStreamRequest`; responds with an **SSE stream**
(`text/event-stream`, `EventSourceResponse` from `sse-starlette`). See
[§3](#3-chat-sse-proxy).

```bash
curl -N -X POST http://localhost:8000/api/chat/stream \
  -H "Content-Type: application/json" \
  -d '{"message":"What am I doing with my arms?","pose":{"summary":"arms raised","landmarks":[]}}'
```

```
event: token
data: {"delta": "You've"}

event: token
data: {"delta": " got"}

event: done
data: {"ok": true}
```

Validation (all **422**): empty `message`; `message` longer than **4000** chars;
`image_base64` present but not beginning with `data:image`.

---

## 3. Chat SSE proxy

[`routers/chat.py`](../backend/app/routers/chat.py) assembles the prompt and
streams token deltas back as SSE. The browser never talks to the model container
directly.

**Message assembly (`_build_messages`):**

- A fixed **system prompt** establishes the "resident intelligence that can
  genuinely see" persona and forbids pretending to see when no frame is attached.
- **History discipline:** only the last **6** messages (`HISTORY_LIMIT`) are
  replayed, as **plain strings** — images are **never re-sent** from history.
  llama.cpp runs at `-c 4096` and each 768 px frame costs ~590 prompt tokens, so
  the frame is attached only to the **current** turn.
- **Pose as text (`_pose_block`):** the live MediaPipe payload is rendered as a
  compact text block — the `summary`, plus a curated subset of joints
  (`POSE_JOINTS`: nose, shoulders, elbows, wrists, hips) as `name=(x,y)`
  normalized coordinates. Face/hand/foot landmarks are dropped as token noise.
  Non-finite coordinates (`NaN`/`inf`, which parse fine as floats) are filtered
  out before they reach the model.
- The current turn is a multi-part content array: `text_part(...)` (pose block +
  message) plus, if present, one `image_part(...)` for the current frame.

**Streaming (`chat_stream`):** wraps `stream_chat(...)` at `temperature=0.7,
max_tokens=512`. Each upstream delta is emitted as an `event: token` with
`{"delta": ...}`, followed by a terminal `event: done`. On the way it checks
`request.is_disconnected()` — if the browser closes the tab, the generator
returns, which exits `stream_chat`'s `async with client.stream(...)` context and
**closes the upstream connection**, stopping llama.cpp from burning GPU on an
abandoned generation. The response sets `ping=15` (SSE keep-alive) and
`X-Accel-Buffering: no` / `Cache-Control: no-cache`.

**Error events** (streamed, not HTTP codes, because the response has already
begun): `llm_timeout` (`httpx.TimeoutException`), `llm_unreachable`
(`ConnectError` / `LlmUnavailableError`), `llm_error` (anything else).

---

## 4. Scoring engine v1 — 12 metrics

The composite is assembled in [`routers/score_v1.py`](../backend/app/routers/score_v1.py)
from two service modules. Each metric returns
`{raw, score (0-100), description, applicable}`. **This section names what each
metric measures and its rough weight; the exact formulas and their repaired
constants live in [RUBRIC-V2.md](RUBRIC-V2.md).**

All metrics run on a canonical 512 px-long-side working copy so scores are
resolution-independent (sharpness is the exception — it needs real pixels and
runs at 1024 px). Every metric is individually guarded: a metric that raises
degrades to `score 0, applicable=False` rather than 500-ing the request, and
NaN/inf are scrubbed to finite values.

### Composition metrics — [`metrics_composition.py`](../backend/app/services/metrics_composition.py)

A single spectral-residual saliency map (`cv2.saliency`, from
**opencv-contrib**) is computed once and reused by three metrics.

| Metric | Weight | Measures (one line) |
|---|---|---|
| `rule_of_thirds` | **0.12** | Saliency-mass concentration at the nearest rule-of-thirds power point. |
| `golden_ratio` | 0.04 | Saliency alignment with the four φ division *lines*, penalized for dead-centre placement (complements, not duplicates, thirds). |
| `balance` | 0.09 | Visual balance from the saliency centre-of-mass plus left/right and top/bottom mass parity (off-centre scores lower by design). |
| `symmetry` | 0.05 | Reflective symmetry of the blurred luminance structure: mirrored-half SSIM × mass parity — texture/grain invisible by construction. |
| `simplicity` | 0.05 | Figure-ground isolation: Felzenszwalb region count + background colour spread (descriptive; low is not "bad"). |
| `fractal_dimension` | 0.09 | Minkowski box-counting dimension of the Canny edge map, scored against a real-art complexity band `[1.4, 1.8]`. |

### Colour/detail metrics — [`metrics_color.py`](../backend/app/services/metrics_color.py)

| Metric | Weight | Measures (one line) |
|---|---|---|
| `color_harmony` | 0.08 | Best-fit Matsuda hue-wheel template (`i/V/L/I/Y`) energy, normalised against a flat (maximally clashing) histogram. |
| `colorfulness` | **0.10** | Hasler–Süsstrunk colourfulness on the rg/yb opponent channels, logistic-mapped. |
| `palette_entropy` | 0.05 | Shannon entropy of a 36-bin saturation-weighted hue histogram (palette breadth, not taste). |
| `sharpness` | **0.12** | Variance of the Laplacian at 1024 px, log-compressed. |
| `edge_density` | 0.09 | Auto-Canny edge-pixel fraction (median-anchored thresholds). |
| `local_detail` | **0.12** | Mean local Shannon entropy over a `disk(5)` neighbourhood. |

Weights are locked in `WEIGHTS_V1` and sum to **1.0**.

### Composite: neutral-50, full-weight, and the degeneracy gate

`score_image()` computes the composite as a **full-weight** weighted sum, *not* a
renormalized mean of the applicable subset:

- Every metric always contributes its full weight.
- A **not-applicable** metric contributes a **neutral 50** rather than being
  dropped and having its weight redistributed. (Dropping-and-renormalizing was
  the original bug: a degenerate image could redistribute weight onto whatever
  single metric it happened to max out and inflate its composite.)

The three hue-based colour metrics return `applicable=False, score=50` on a
near-monochrome or single-hue palette (a **single-hue gate** — a solid blue
rectangle used to fit a rotation-swept template perfectly and score 100; it now
lands at neutral 50).

**Degeneracy gate** (in `metrics_composition.py`, `_is_degenerate`): a
featureless/degenerate frame — near-uniform grey, a smooth gradient ramp, an
undrawn frame, or a flat saliency field — fires if **any** of four triggers
trips (`gray.std`, plane-residual std, Canny edge fraction, saliency std). When
it fires, **all six** composition metrics are returned floored at **score 10 but
`applicable=True`**, so the 10s *count* at full weight and drag the image down
instead of being excluded-and-renormalized upward. As a belt-and-braces final
cap, `score_v1.py` detects the degenerate marker (the `rule_of_thirds`
description starting with `"featureless/degenerate image"`) and caps the whole
composite at **30** — **no featureless input may beat any real artwork**. This is
the fix that put the blank rectangle *last* in re-validation (it originally
ranked #1).

---

## 5. Similarity engine v2 — 4 axes

[`services/similarity.py`](../backend/app/services/similarity.py) scores how
faithfully a `rendition` (drawing/render) reproduces a `reference` (photo). Four
independent axes, all on the **CPU** (the RTX 3080 belongs entirely to the VLM —
the code never calls `.cuda()` / `.to('cuda')` and never reads `torch.cuda`).
LPIPS and CLIP models are lazy, thread-safe singletons; their weights are baked
into the image at build time (`TORCH_HOME` / `HF_HOME`), so scoring touches no
network.

| Axis | Weight | What it is |
|---|---|---|
| `semantic` | **0.40** | CLIP ViT-B-32 embedding cosine (`laion2b_s34b_b79k`) — "does the drawing depict the same subject", robust to style. Computed on the **unaligned** originals (geometry-agnostic by design). Highest weight. |
| `shape` | 0.25 | Silhouette match via edge distance transforms (see below). |
| `perceptual` | 0.20 | LPIPS (AlexNet) perceptual distance on aligned images, inverted to a score. |
| `structure` | 0.15 | SSIM on aligned grayscale — penalizes valid stylistic simplification, so it is weighted lowest. |

**Domain-gap alignment.** A photograph and a line drawing have incomparable
pixel/gradient statistics, so raw-pixel ECC/SIFT alignment misaligns across the
domain gap. Alignment is therefore done on **Canny edge maps only**: a
centroid + RMS-spread affine warp (isotropic scale clamped to `[0.5, 2.0]`)
maps rendition coords into the reference frame, optionally refined by
`cv2.findTransformECC(MOTION_AFFINE)` on those same edge maps. ECC frequently
fails to converge on sparse binary edges; on `cv2.error` the centroid/scale warp
is kept. The aligned edge map is **re-derived from the aligned gray**, never by
warping the binary ring (resampling a 1 px Canny ring shatters it into
fragments).

**Distance-transform shape axis** (`_axis_shape`). The distance transform of the
*inverted* edge map gives, at every pixel, the Euclidean distance to the nearest
edge. Sampling `dt_rend` at the reference's edge pixels and `dt_ref` at the
rendition's edge pixels yields the exact directed distances, so:

- **Chamfer** = mean of the two directed means (robust term),
- **Hausdorff** = max of the two directed maxima (worst-case term),

both normalised by the image diagonal, then `score = 0.6·chamfer + 0.4·hausdorff`.
No contour extraction, no point subsampling, **no RNG** — identical images score
an exact `100.0`.

**Composite** is a weighted mean over the surviving axes: each axis is
individually try/excepted, and an axis that blows up is reported at `score 0` and
**excluded**, with the composite renormalized over the axes that survived (never
a 500). Weights (`WEIGHTS_V2`) sum to **1.0**.

---

## 6. The judge (VLM art critic)

[`services/judge.py`](../backend/app/services/judge.py) +
[`services/prompts.py`](../backend/app/services/prompts.py) +
[`routers/judge.py`](../backend/app/routers/judge.py).

### Prompt strategy

The system prompts (`JUDGE_V1_SYSTEM` / `JUDGE_V2_SYSTEM`) frame the model as an
**instrument that cross-examines** the deterministic readings, in three steps:

1. **`metric_commentary` (first).** For *each* reading: restate its exact printed
   value, give an independent visual read, and end with `AGREE`/`DISAGREE`. It is
   forbidden to cite any number not printed in the table.
2. **`critique`.** Open by stating whether the readings, as a whole, match what is
   seen; every `DISAGREE` must be named explicitly.
3. **`scores`.** Five integer 0-5 dimensions plus `confidence`, using an explicit
   0-5 band rubric (`SCORE_BANDS`), told to use the full range.

Commentary and critique are declared **before** the score keys so the model
spends reasoning tokens on observation before committing to numbers. JSON is
**prompt-enforced, not grammar-enforced**: llama.cpp's `response_format`/
`json_schema` path has open crash reports when combined with `mtmd` multimodal
input, so the mechanism is *prompt for JSON → extract the first balanced `{...}`
→ validate → retry once*. `extract_json` walks brace depth while respecting
string literals and escapes, so braces inside the critique text don't terminate
the scan early. The metric table is rendered by `prompts.py` (`metrics_table_v1`/
`v2`), which prints each reading as `key: NN/100 (description)` with an `n/a —`
prefix for non-applicable metrics.

### The anchor clamp — provable metric coupling

The prompt alone could not stop the model rationalizing a falsified table (in the
original build a 52-pt metric lie moved the LLM score 0.8 pts). The guarantee is
therefore **arithmetic, in Python**:

- Each mapped judge dimension has an **anchor** = mean of the deterministic
  metric scores feeding it, divided by 20 (onto the 0-5 scale). The maps:

  ```
  V1_ANCHOR_MAP:
    composition       ← rule_of_thirds, golden_ratio, balance
    color_harmony     ← color_harmony, colorfulness, palette_entropy
    detail_craft      ← sharpness, edge_density, local_detail, fractal_dimension
    balance_symmetry  ← balance, symmetry
    originality_impact← (unclamped — genuinely visual-only)

  V2_ANCHOR_MAP:
    subject_fidelity     ← semantic
    proportion_accuracy  ← shape, structure
    color_tonal_fidelity ← perceptual
    detail_translation   ← perceptual, structure
    overall_likeness     ← (unclamped)
  ```

- `_clamp_to_anchors` clamps each mapped dimension's 0-5 score to
  `[round(anchor)-1, round(anchor)+1]` (a **±1 band**). Non-applicable/missing
  metrics substitute a neutral **50** when computing the anchor. Dimensions
  absent from the map (`originality_impact`, `overall_likeness`) pass through
  unchanged.

So **4 of the 5** dimensions are hard-bounded within ±1 band of what the math
implies: a large metric change forces a large score change.

### The blend

```
llm_composite     = mean(clamped 0-5 scores) × 20        # 0-100
blended_composite = 0.65 · metrics_composite + 0.35 · llm_composite
```

A ~50-pt metric swing moves the blended composite ≥ 32.5 from the metric term
alone; the anchor clamp drags `llm_composite` the same way, so total movement is
larger still. This was validated: a **~59-pt metric lie moves the blended score
~55 pts** — the fix that made the judge actually track its inputs. (The stale
`schemas.py` docstring still says 0.5/0.5; the code's `0.65/0.35` is correct.)

### Serialization and the decorrelated retry

- **`asyncio.Semaphore(1)`** (`_JUDGE_SEMAPHORE` in `routers/judge.py`)
  serializes the VLM call: llama.cpp at `n_ctx=4096` cannot hold two multimodal
  generations concurrently (measured: two-in-flight → 502/503), so concurrent
  HTTP requests **queue** instead of overflowing the KV cache. This is a real
  single-GPU concurrency limit: judges run one at a time, and each takes on the
  order of ~10 s.
- **Decorrelated retry** (`_ask_and_parse`): the first attempt is greedy
  (`temperature=0.0`). A greedy retry of a greedy attempt re-fails identically,
  so the single retry is decorrelated — higher temperature (`0.6`) and a larger
  token budget (`900`). A `finish_reason == "length"` truncation counts as a
  failure even when the truncated text happens to parse (token runaway). If the
  retry also fails, `JudgeParseError` → **502 `judge_parse_failed`**.

### Honest limitation — state this plainly

The coupling is **bidirectional and mechanical**: the judge is only as
trustworthy as the metric table it is fed. Because 4 of 5 dimensions are clamped
to metric-derived anchors and the blend is 65% metric, a wrong metric table
produces a wrongly-confident critique — the judge does **not** independently
"catch" bad art. Frame this accurately: **the math drives the AI critique**, not
"the AI independently judges quality." Its value is a fluent, grounded
*explanation* of the deterministic scores, not a second opinion.

---

## 7. LLM client — the single VLM chokepoint

[`services/llm_client.py`](../backend/app/services/llm_client.py) is the **only**
module that talks to the VLM. Everything else (chat, judge) goes through it.

- **Endpoint:** the upstream is OpenAI-compatible `POST /v1/chat/completions` on
  `settings.LLM_BASE_URL`. Images are always passed as base64 `data:` URIs inside
  nested content parts (`{"type":"image_url","image_url":{"url":"data:image/jpeg;base64,…"}}`)
  because llama.cpp's `mtmd` path does not fetch remote URLs. `MODEL_NAME` is sent
  as `"qwen3-vl-8b"` (llama.cpp ignores it but the schema wants it present).
- **Shared client:** one lazily-created `httpx.AsyncClient` bound to the event
  loop, with a `Timeout(connect=10, read=300, write=30, pool=10)` and a small
  connection-limit pool.
- **`stream_chat(...)`** (used by chat): opens `client.stream(...)`, raises on
  `>=400`, and parses the SSE `data:` lines, yielding the `choices[0].delta.content`
  text chunks and stopping at `[DONE]`. Undecodable chunks are skipped, not fatal.
  Exiting the iterator early closes the upstream response (see [§3](#3-chat-sse-proxy)).
- **`complete_chat(...)`** (used by the judge): non-streaming; returns
  `(assistant_text, finish_reason)`. Callers use `finish_reason == "length"` to
  detect truncation. Connect failure, timeout, and any non-2xx/malformed response
  are wrapped as **`LlmUnavailableError`** (which the judge router maps to 503,
  and the chat router to an `llm_unreachable` SSE event).
- **`data_uri_from_bytes(...)`**: decodes arbitrary image bytes, applies EXIF
  orientation, downscales to a `max_side` long edge, and re-encodes JPEG — used by
  the judge to fit V1 images to 768 px and the two V2 images to 640 px each
  (two images must share the 4096-token context).

---

## 8. Dependencies (locked pins)

From [`backend/requirements.txt`](../backend/requirements.txt) — **locked**;
every version was resolved and measured during research and must not be bumped or
substituted.

### Web layer

| Package | Version | Notes |
|---|---|---|
| `fastapi` | `0.139.2` | the app framework |
| `uvicorn[standard]` | `0.51.0` | ASGI server |
| `pydantic` | `2.13.4` | wire models |
| `python-multipart` | `0.0.32` | multipart form parsing (image uploads + the `metrics` field) |
| `sse-starlette` | `3.4.5` | `EventSourceResponse` for chat streaming |
| `httpx` | `0.28.1` | async client to the VLM — deliberately **not** the fresh `httpx2` rename ("too fresh to bet a demo on") |

### Image mathematics (CPU)

| Package | Version | Notes |
|---|---|---|
| `numpy` | `2.5.1` | array backbone |
| `opencv-contrib-python-headless` | `4.13.0.92` | **contrib is required** — the composition metrics use `cv2.saliency.StaticSaliencySpectralResidual`, which lives only in the contrib build. **Never** install `opencv-python-headless` alongside it (the two collide in the `cv2` namespace). Not 5.0.x. |
| `scikit-image` | `0.26.0` | SSIM, Felzenszwalb, rank entropy |
| `scipy` | `>=1.15,<2.0` | least-squares plane fit, `linregress` |
| `Pillow` | `>=11.0` | EXIF-correct decode, JPEG re-encode, decompression-bomb guard |

### Torch metrics (CPU only)

| Package | Version | Notes |
|---|---|---|
| `torch` | `2.13.0` | **must** be installed from the CPU wheel index (`--extra-index-url https://download.pytorch.org/whl/cpu`) — the GPU is reserved for the VLM, so torch must never allocate CUDA memory |
| `lpips` | `0.1.4` | perceptual axis (AlexNet) in v2 |
| `open_clip_torch` | `3.3.0` | CLIP ViT-B-32 for the v2 semantic axis |

Install (mirrors the Dockerfile and dev instructions):

```bash
pip install -r backend/requirements.txt \
  --extra-index-url https://download.pytorch.org/whl/cpu
```

---

## See also

- [ARCHITECTURE.md](ARCHITECTURE.md) — the three-tier system and how the browser,
  backend, and VLM interact.
- [RUBRIC-V2.md](RUBRIC-V2.md) — authoritative scoring rubric: exact formulas, the
  adversarial-validation failure, and the repair.
- Source: [`backend/app/`](../backend/app) · run the stack with
  [`start.ps1`](../start.ps1).
