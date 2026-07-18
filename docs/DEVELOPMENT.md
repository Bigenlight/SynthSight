# Development — how it was built, and how to change it

Two halves. First, the **build story**: SYNTH·SIGHT was written end-to-end by a
multi-agent Claude Code pipeline, and — more interestingly — its scoring engine was
caught cheating by an adversarial validation fleet, torn down, and rebuilt. That arc is
worth documenting because the *current* rubric ([RUBRIC-V2.md](RUBRIC-V2.md)) only
makes sense as the answer to a specific, measured failure. Second, the **how-to-extend**
notes: adding a metric, tuning the judge, swapping the model, and where the checks live.

If you want the runtime shape of the system rather than its history, read
[ARCHITECTURE.md](ARCHITECTURE.md) and [BACKEND.md](BACKEND.md) first.

---

## Part 1 — How it was built

### 1.1 The multi-agent pipeline

The repository was produced by a staged Claude Code agent pipeline, not by one model in
one pass:

```mermaid
flowchart LR
    A[Fable<br/>plans] --> B[Sonnet fleet<br/>researches]
    B --> C[Opus fleet<br/>builds 12 disjoint workstreams]
    C --> D[Sonnet<br/>reviews]
    D --> E{gate}
    E -->|pass| F[merge]
    E -->|fail| C
```

- **Fable** wrote the plan and the top-level judgment calls (the shape of the tiers,
  the API contracts, what each workstream owned). The frozen plan lives in
  [BUILD-SPEC.json](BUILD-SPEC.json).
- **A Sonnet fleet** did the research spikes — measuring VRAM, pinning the correct
  llama.cpp image tag, checking library behaviours.
- **An Opus fleet** implemented **12 disjoint-file workstreams** in parallel. Disjoint
  is the key word: each agent owned a non-overlapping set of files so the parallel
  writes never collided. That ownership discipline is still a project convention (see
  [§2.6](#26-project-conventions)).
- **Sonnet reviewed**, and a **gate** decided merge-or-iterate.

This is why the codebase reads consistently despite its breadth: the boundaries between
modules are real ownership boundaries, and the API contracts between them were fixed up
front.

### 1.2 The adversarial validation — and what it found

A separate **validation fleet** did not trust the build. It assembled a real corpus of
artwork — Vermeer, Hokusai, Caravaggio, plus deliberate controls (a solid colour swatch,
a gradient ramp, a blank rectangle) — and **pre-registered its expectations** before
scoring: masterworks should land near the top, featureless controls near the bottom, and
the AI critic's scores should move when its input metrics move.

The original engine failed both tests, hard:

- **The composite could not discriminate.** A **blank rectangle ranked #1** — the
  featureless control beat the Vermeer. The original weighting let a degenerate image
  redistribute weight onto whatever property it happened to max out, so "nothing" scored
  as "everything."
- **The judge ignored its own metrics.** The AI critic was *supposed* to ground its
  critique in the computed numbers, but when the validators fed it a falsified metric
  table, the LLM's score barely moved — a ~52-point metric lie shifted the LLM score by
  **0.8 points**. The prompt said "use the metrics"; the model rationalised around them.

Both are documented, reproduced failures, not hypotheticals.

### 1.3 The repair

A **repair fleet** re-derived the rubric from scratch — that is what
[RUBRIC-V2.md](RUBRIC-V2.md) is, and it is now the **authoritative source of truth** for
all scoring behaviour. The two structural fixes:

1. **A degeneracy gate.** Featureless frames (solid colour, gradient ramp) are detected
   and their composite is *floored* instead of allowed to inflate. In
   [`backend/app/routers/score_v1.py`](../backend/app/routers/score_v1.py) a not-applicable
   metric now contributes a neutral `50` at full weight (rather than being dropped and
   its weight redistributed), and a frame the composition engine tags as
   `"featureless/degenerate image"` is hard-capped at `30`. No featureless input can beat
   a real artwork.
2. **Arithmetic metric coupling for the judge.** The prompt was made necessary-but-not-
   sufficient; the *guarantee* is now Python-side. Four of the five LLM dimensions are
   clamped to a ±1 band around metric-derived anchors, and the displayed score is a blend
   of `0.65 × metrics + 0.35 × LLM`. See [§2.2](#22-tune-the-judge) for the mechanics.

### 1.4 The re-validation proof

The repair fleet re-ran the same pre-registered corpus. The fixes held:

| Pre-registered expectation | Original | Repaired |
|---|---|---|
| Blank rectangle rank | **#1** (worst possible) | **last** |
| Masterworks (Vermeer/Hokusai/Caravaggio) | scattered | **top third** |
| Judge score movement on a metric lie | ~0.8 pts on a 52-pt lie | **~55 pts** on a ~59-pt lie |

That last row is the one that matters: the judge now demonstrably tracks its input. A
large metric change *forces* a large score change, by construction.

### 1.5 The honest limitation — state this plainly

The coupling that fixes the judge is **bidirectional and mechanical**. Because 4 of 5
dimensions are clamped to metric anchors and the blend is 65% metric, the judge is only
ever **as trustworthy as the metric table it is fed**. It does **not** independently
"catch" bad art — if the deterministic metrics are wrong about an image, the judge will
be dragged wrong along with them.

> Frame it as **"the math drives the AI critique,"** never as **"the AI independently
> judges quality."** The correct one-liner is: *a deterministic CV pipeline scores the
> image, and the VLM writes a critique that is arithmetically bound to those scores.*
> One dimension per side (`originality_impact` for v1, `overall_likeness` for v2) is
> left unclamped as a genuinely visual-only opinion — everything else is anchored.

---

## Part 2 — How to change it

### 2.1 Add a scoring metric (v1)

The v1 scorer is 12 metrics; adding a 13th touches exactly three things and must not
break the response contract.

1. **Implement the metric** in the right service module:
   - composition metrics → [`backend/app/services/metrics_composition.py`](../backend/app/services/metrics_composition.py)
   - colour/detail metrics → [`backend/app/services/metrics_color.py`](../backend/app/services/metrics_color.py)

   A metric must return the locked per-metric shape:
   `{raw, score (0–100), description, applicable}`. `applicable=False` is how a metric
   opts out on an image it cannot meaningfully judge — it then contributes a neutral 50,
   it is **not** dropped. If your metric can detect a featureless frame, follow the
   existing convention and set the `rule_of_thirds` description prefix
   `"featureless/degenerate image"` so the degeneracy cap in `score_v1.py` fires.

2. **Add its weight** to the `WEIGHTS_V1` vector in
   [`backend/app/routers/score_v1.py`](../backend/app/routers/score_v1.py). **The weights
   must sum to 1.0** — the current 12 already do. Re-normalise all of them when you add
   one; do not just append a weight and leave the sum at 1.08.

3. **Keep the response contract.** The endpoint returns
   `ScoreV1Response(metrics, composite, weights)`. A new metric key flows into `metrics`
   and `weights` automatically, but the *frontend and the judge read these by key*, so
   coordinate: if the judge should factor your metric in, add its key to the relevant
   `V1_ANCHOR_MAP` group in [`backend/app/services/judge.py`](../backend/app/services/judge.py)
   and to `_V1_ORDER` in [`backend/app/services/prompts.py`](../backend/app/services/prompts.py)
   so it appears in the instrument table shown to the model.

4. **Update [RUBRIC-V2.md](RUBRIC-V2.md).** It is the source of truth. A metric that
   exists in code but not in the rubric is a bug in the rubric.

The same shape applies to the v2 axes (structure / perceptual / semantic / shape) in
[`backend/app/services/similarity.py`](../backend/app/services/similarity.py), driven by
[`backend/app/routers/score_v2.py`](../backend/app/routers/score_v2.py).

### 2.2 Tune the judge

Everything about the critic lives in two files, and every *number* it emits is computed
in Python — the model only produces integer 0–5 dimension scores plus a confidence.

- **Prompt wording / rubric bands** → [`backend/app/services/prompts.py`](../backend/app/services/prompts.py).
  `JUDGE_V1_SYSTEM` / `JUDGE_V2_SYSTEM` enforce the three-step
  `metric_commentary → critique → scores` structure and the `SCORE_BANDS` definitions.
  The key **order** (commentary before scores) is deliberate: it makes the model observe
  before it commits to a number. Do not reorder the keys. JSON is *prompt*-enforced, not
  grammar-enforced, on purpose — llama.cpp's `response_format`/`json_schema` path has
  open crash reports when combined with `mtmd` multimodal input.

- **Anchor map + blend** → [`backend/app/services/judge.py`](../backend/app/services/judge.py).
  This is where the coupling guarantee lives:
  - `V1_ANCHOR_MAP` / `V2_ANCHOR_MAP` map each clamped LLM dimension to the metrics that
    anchor it. `anchor = mean(mapped metric scores) / 20`, and the LLM's 0–5 score is
    clamped to `[round(anchor)-1, round(anchor)+1]`. A dimension left *out* of the map is
    unclamped (visual-only).
  - `_llm_composite = mean(clamped scores) × 20`.
  - `_blend = round(0.65 × metrics_composite + 0.35 × llm_composite, 1)`.

  To make the critique more or less metric-bound, change the blend ratio or widen/narrow
  the clamp band — but **re-run the metric-lie test** afterward (§2.4/§2.6): the whole
  point of RUBRIC-V2 is that a big metric change forces a big score change, and a loose
  clamp reopens the original bug.

- **Robustness knobs** in `judge.py`: `JUDGE_TEMPERATURE` (0.0, greedy first attempt),
  `JUDGE_RETRY_TEMPERATURE` (0.6, decorrelated retry), token budgets, and the
  `extract_json → validate → retry-once` parse recovery. A `finish_reason == "length"`
  truncation is treated as a failure even if the truncated text parses — that was the
  ~20% degenerate-image token-runaway 502.

### 2.3 Change the model / variant

The model is pinned in two coordinated places:

- **Which weights** — [`start.ps1`](../start.ps1). It selects the GGUF repo/filenames per
  `-Variant` (`8b` default, `4b` escape hatch), downloads them into the `llama-cache`
  docker volume if missing, and exports `LLM_MODEL_FILE` / `LLM_MMPROJ_FILE`.
  - `.\start.ps1` → Qwen3-VL-8B-Instruct Q4_K_M + F16 mmproj (~8.3 GB VRAM).
  - `.\start.ps1 -Variant 4b` → Qwen3-VL-4B-Instruct Q4_K_M (~3.3 GB) — frees ~1.8 GB
    when the browser's WebGL contends with the model. Also settable via
    `$env:VLM_VARIANT`.

- **How it is served** — [`docker-compose.yml`](../docker-compose.yml). The `llm` service
  runs `ghcr.io/ggml-org/llama.cpp:server-cuda` with **measured** flags: `-c 4096`,
  `q8_0` KV cache, `-ngl 99`, `--mtmd-batch-max-tokens 2048`. These are not guesses —
  raising `-c` to 8192 or dropping the quantised KV cache measured as out-of-headroom on
  the 3080. The comments in that file explain each constraint. **Do not** switch to the
  `server-cuda13` tag; it hard-fails on this host's driver.

To point at a different model entirely, add a variant branch in `start.ps1` (repo URLs +
local filenames) and confirm it fits the VRAM budget with
[`scripts/vram-report.ps1`](../scripts/vram-report.ps1). The backend proxies whatever
OpenAI-compatible `/v1/chat/completions` the container exposes, so the app code usually
does not change.

### 2.4 Where the tests and checks live

There is no pytest suite; verification is scripts + in-module self-tests.

- **[`scripts/smoke.ps1`](../scripts/smoke.ps1)** — the integration gate. Nine checks in
  dependency order, from GPU passthrough → LLM health → the **vision round-trip** (a
  64×64 red JPEG must come back described as "red") → backend health → frontend served →
  score v1/v2 → judge v1 → chat SSE. Exit code `0` only if all nine pass. Run it after
  every stack change. Test images are synthesised in-process with `System.Drawing`; no
  binary fixtures are committed.

- **[`scripts/vram-report.ps1`](../scripts/vram-report.ps1)** — timestamped VRAM
  snapshot with a headroom verdict against the measured reference points (8348 MiB with
  an image turn → ~1704 MiB free). Run it with the browser open on the pose section and a
  chat turn in flight — that concurrent number is the real budget.

- **In-module self-tests.** The metric modules have `if __name__ == "__main__"` blocks
  that assert their own invariants — finiteness, `0 ≤ score ≤ 100`, the degeneracy floor
  (a gradient ramp must trip the gate and floor `balance` to 10), and the fractal-score
  plateau points. Run them directly, e.g.:

  ```powershell
  docker compose exec backend python -m app.services.metrics_composition
  docker compose exec backend python -m app.services.metrics_color
  docker compose exec backend python -m app.services.similarity
  ```

  A green run prints `all composition smoke tests passed` (and equivalents). These are
  the fastest way to know you did not break a metric's contract while editing it.

### 2.5 The corpus / adversarial payloads

The validation corpus and its generators live under
[`scripts/test-payloads/`](../scripts/test-payloads/) — `CORPUS.md` describes the
pre-registered expectations, `synth.py` generates the synthetic controls, and `fetch.py`
pulls the real artworks. This is the harness that caught the original bug; re-run it
after any scoring change to confirm the discrimination and metric-lie properties still
hold (blank rectangle last, masterworks top third, judge moves ~55 pts on a lie).

### 2.6 Project conventions

- **Disjoint file ownership.** Each workstream/agent owns a non-overlapping file set;
  parallel edits never touch the same file. Preserve this when extending — pick a module
  to own a change rather than sprinkling it.
- **Stable API contracts.** The `/api/*` request/response schemas
  ([`backend/app/schemas.py`](../backend/app/schemas.py)) are the seam between the three
  tiers. The frontend, the judge, and the smoke test all read responses by key — change
  a contract deliberately, in one place, and update every reader.
- **RUBRIC-V2 is the scoring source of truth.** [RUBRIC-V2.md](RUBRIC-V2.md) is
  authoritative for weights, the degeneracy gate, the anchor map, and the blend. Code and
  rubric must agree; if they diverge, the rubric wins and the code is the bug.
- **PowerShell 5.1-safe scripts.** `start.ps1`, `smoke.ps1`, and `vram-report.ps1` avoid
  `&&`/`||` pipeline chains, ternaries, and null-coalescing on purpose. Do not
  "modernise" them.

---

**Related docs:** [RUBRIC-V2.md](RUBRIC-V2.md) · [ARCHITECTURE.md](ARCHITECTURE.md) ·
[BACKEND.md](BACKEND.md) · [DEPLOYMENT.md](DEPLOYMENT.md) ·
[DEMO-RUNBOOK.md](DEMO-RUNBOOK.md) · [BUILD-SPEC.json](BUILD-SPEC.json)
