# RUBRIC-V2 — Art-Scoring Rubric, Second Derivation (Engineering Contract)

Status: AUTHORITATIVE. Supersedes the aesthetic-criteria portions of BUILD-SPEC.json.
The response-shape contracts in BUILD-SPEC.json (key names, endpoint schemas, pinned
dependency versions) remain in force and are NOT touched by this document.

Why this exists: adversarial validation proved the v1 rubric was numerically faithful
but artistically meaningless — a uniform blue rectangle ranked #1 (62.0) above Vermeer
(56.4); the deliberately-bad control beat 8 real works; the LLM judge moved 0.8 pts
against a 52-pt falsified-metrics lie. This document re-derives the math so that the
numbers MEAN something, and so the re-validation's specific attacks now fail.

---

## 0. Global invariants (all engineers)

- HARD CONTRACT: `/api/score/v1` returns the same 12 metric keys, each
  `{raw, score, description, applicable}`, plus `composite` + `weights`.
  `/api/score/v2` returns the same 4 axes + composite. `/api/judge/v1|v2` return
  `{scores{}, critique, metric_commentary, llm_composite, blended_composite, confidence}`.
  Math, weights, descriptions, applicability logic MAY change. Key names and shapes MAY NOT.
- No new dependencies. No version changes. Windows host, python:3.12 container; do not
  rebuild the image (orchestrator rebuilds). Validate math with numpy/cv2 snippets via
  `docker exec synthsight-backend python -c ...` against synthetic arrays — the container
  holds OLD code until rebuild.
- File ownership (to avoid merge collisions):
  - fix-color      → `backend/app/services/metrics_color.py` ONLY
  - fix-comp       → `backend/app/services/metrics_composition.py` ONLY
  - fix-composite  → `backend/app/routers/score_v1.py` ONLY
  - fix-similarity → `backend/app/services/similarity.py` ONLY
  - fix-judge      → `backend/app/services/judge.py`, `backend/app/services/prompts.py`,
                     `backend/app/services/llm_client.py`, `backend/app/routers/judge.py`
  - fix-score-ui   → `frontend/src/features/score/ScoreV1Section.tsx`,
                     `frontend/src/features/score/CompareView.tsx`
                     (the v2 judge button physically lives in CompareView.tsx, which
                     ScoreV2Section.tsx wraps; ScoreV2Section itself needs no edit)
- Shared string constant (used by two modules, duplicated verbatim, not imported across):
  `DEGENERATE_DESCRIPTION_PREFIX = "featureless/degenerate image"`.

---

## 1. color_harmony (metrics_color.py)

### Diagnosis
Templates T (180°) and X (2×93.6° = 187.2°, 52% of the wheel) cover any real palette;
normalizer `E_worst = sum(H) * 90` gives a structural floor of 88.5. Result: range
98.4–100.0 across 13 images (std 0.5). Solid blue = 100.0 > Vermeer 99.9. Dead metric
carrying the highest color weight.

### New formula (all three levers pulled)
1. **Drop templates T and X.** `HUE_TEMPLATES` becomes exactly `{i, V, L, I, Y}` with
   the sector definitions unchanged. Update `TEMPLATE_NAMES` to match.
2. **Flat-histogram normalizer.** Replace `e_worst = total * MAX_MISMATCH_DEG` with the
   best-fit energy of the SAME (reduced) template set against a flat hue histogram:

   ```python
   # computed once at import, after _TEMPLATE_PROFILES is built from the 5 templates
   C_FLAT = min(float(p.mean()) for p in _TEMPLATE_PROFILES.values())   # ≈ 21.4 (template Y)
   ...
   e_worst = total * C_FLAT
   raw = 1.0 - best_energy / max(e_worst, EPS)
   score = 100.0 * clip(raw, 0, 1)
   ```

   This rescales the old dead band [88.5, 100] onto approximately [0, 100]: a flat
   (maximally clashing) hue distribution now scores ≈ 0, a clean complementary split
   still scores ≈ 100, a triadic palette lands mid-range (≈ 55–65 — Matsuda has no
   triadic template; acceptable). `MAX_MISMATCH_DEG` is retired (delete or leave unused
   with a comment; it must no longer be in the formula).
3. **Single-hue gate (kills solid-color 100).** Before the template sweep, compute the
   maximum S·V-weighted hue mass inside any 18°-wide window (rolling/circular sum over
   the 360-bin histogram — e.g. convolve with a 19-tap circular box). If that max
   ≥ 0.90 · total: return
   `{"raw": <window fraction>, "score": 50.0, "description": "single-hue palette — hue harmony between hues is undefined", "applicable": False}`.
   This mirrors the existing monochrome (mean_sat < 0.08) convention. Combined with the
   §3 renormalization fix, an N/A here contributes a neutral 50 at full weight and can
   never be inflated away.

### Weight
New weight 0.08 (was 0.13). The weight lives in `WEIGHTS_V1` in `score_v1.py` and is
edited by fix-composite, NOT by fix-color.

### Acceptance
- Uniform-random-noise image (flat hue histogram): score ≤ 15.
- Solid blue rectangle: score = 50.0, applicable = false (NOT 100).
- Red|cyan complementary split fixture: score ≥ 90, winning template I.
- Range across the 13-image validation corpus: std ≥ 8 (was 0.5).

---

## 2. Composition metrics (metrics_composition.py)

### 2.1 symmetry — structural, not textural
Current raw-pixel SSIM of mirrored halves: symmetric square = 99.3 → 17.8 after
invisible zero-mean grain; hard-left blob = 99.6. Both failure modes are fixed:

1. `G = cv2.GaussianBlur(gray512, ksize=(0,0), sigmaX=0.02 * max(H, W))` (σ ≈ 10 px —
   grain is annihilated), then resize G to long side 128 (INTER_AREA).
2. `s_struct`: exactly the current best-of-axes mirrored-half SSIM (win_size 7,
   data_range 255), but computed on the blurred/downsampled G. Clamp at 0.
3. `s_mass` (defeats the flat-vs-flat SSIM blindness that let the hard-left blob score
   99.6): on the same G, build the deviation field `A = |G - mean(G)|`. For the axis
   chosen in step 2, split A into the two halves (mirror one), and
   `s_mass = 1 - |sum(A_half1) - sum(A_half2)| / (sum(A_half1) + sum(A_half2) + EPS)`.
4. `raw = s_struct * s_mass`; `score = 100 * raw`. Keep the too-small-image N/A guard.
   New description: "reflective symmetry of the blurred luminance structure (SSIM of
   mirrored halves × mass parity) — texture/grain invisible by construction".

Acceptance: mirror-symmetric square + zero-mean grain ≥ 85; blob shoved hard-left ≤ 40;
mirrored-noise fixture still beats plain noise.

### 2.2 fractal_dimension — re-center on real art
The box-counting estimator is good (~1.5% err, R² ≥ 0.998) — DO NOT touch `_box_count`,
`BOX_SIZES`, the regression, or the R² ≥ 0.95 applicability guard. Only the scoring
curve changes. Replace the Gaussian at D=1.4 with an asymmetric plateau anchored on the
measured real-art band (corpus median D = 1.63, 10/11 works in ≈[1.4, 1.8]):

```python
FRACTAL_BAND = (1.4, 1.8)   # full credit
FRACTAL_LO   = 0.9          # zero credit at/below
FRACTAL_HI   = 2.0          # zero credit at/above
if   D < 1.4: score = 100.0 * max(0.0, (D - 0.9) / 0.5)
elif D > 1.8: score = 100.0 * max(0.0, (2.0 - D) / 0.2)
else:         score = 100.0
```

Checks: D=1.63 → 100; single straight line (D≈1.0) → 20 (was 25.5, beating Caravaggio's
20.4 — now Caravaggio/Bruegel at D≈1.84 score ≈ 75–80 and the line loses); D=1.9 → 50.
Update the description to name the [1.4, 1.8] band. Delete FRACTAL_PEAK/FRACTAL_SIGMA.

### 2.3 golden_ratio — distinct signal, small weight
r = 0.90 with rule_of_thirds and a dead-center bullseye got 35.9 (3.9× thirds),
cancelling balance. Keep the key, change the measurement to phi-LINE alignment with an
explicit center penalty (distinct from thirds' power-POINT mass):

1. Four phi lines: x = 0.382W, x = 0.618W, y = 0.382H, y = 0.618H on the saliency map.
2. Band mass: for each line, weight `w(d) = exp(-d² / (2σ²))`, σ = 0.04 · min(W, H),
   d = perpendicular pixel distance to the line. `raw_line = max over the 4 lines of
   sum(sal * w) / sum(sal)`.
3. Center penalty: `c = sum(sal * g_c) / sum(sal)` with g_c a Gaussian at (W/2, H/2),
   σ_c = 0.10 · min(W, H). `adjusted = max(0.0, raw_line - c)`.
4. `score = 100 * min(1.0, adjusted / 0.30)`; `raw = adjusted`.
   Description: "saliency alignment with the phi division lines of the frame, penalized
   for dead-center placement — complements (does not duplicate) rule_of_thirds".

rule_of_thirds keeps its current math unchanged (it works: thirds pt → 100, center → 9).
Weight drops to 0.04 (edited by fix-composite in score_v1.py).

Acceptance: dead-center bullseye ≤ 15 (was 35.9); subject centered on a phi line ≥ 60;
|corr(golden, thirds)| over the validation corpus < 0.7 (was 0.90).

### 2.4 Degeneracy gate — inverted failure mode
The old gate (`sal.std() < 0.05` → applicable=false → renormalize) INFLATED degenerate
images (blue rectangle → #1) and missed the gradient (saliency std 0.236, highest in
corpus). New gate:

**Trigger — degenerate if ANY of:**
1. `float(gray512.std()) < 8.0` (near-uniform frame), OR
2. **ramp test** (catches the gradient): least-squares fit a plane `z = ax + by + c` to
   gray512 downsampled to long side 64; if the residual std < 6.0 the frame is a smooth
   ramp with no structure, OR
3. auto-Canny edge fraction of gray512 < 0.002 (nothing drawn), OR
4. saliency map unavailable OR `sal.std() < 0.05` (old trigger, retained).

**Effect — LOW, not excluded:** all SIX composition metrics return
`score = 10.0, applicable = True` (raw = the cheaply-computed underlying raw, else 0.0),
description beginning EXACTLY with `"featureless/degenerate image"` (the
DEGENERATE_DESCRIPTION_PREFIX marker; score_v1 keys its composite cap off it), e.g.
"featureless/degenerate image — no composition to evaluate; floor score applied".
This includes `balance` (delete the switch-to-luminance fallback) and `simplicity`
(a blank frame is not "elegantly simple" — without this, simplicity=100 rewards blank).
`applicable=True` is the point: the 10s now COUNT in the composite and drag it down;
nothing gets renormalized upward.

Acceptance: all three composition-free probes (blank rectangle, gradient ramp, near-flat
texture) trigger the gate; the gradient no longer sails through; blank rectangle's six
composition scores are 10.0 with applicable=true.

---

## 3. Composite (routers/score_v1.py)

### 3.1 New weight vector (sum = 1.00 exactly)

| metric            | old  | new  | why |
|-------------------|------|------|-----|
| rule_of_thirds    | 0.14 | 0.12 | works in isolation; slight trim |
| golden_ratio      | 0.06 | 0.04 | now distinct but young; keep small |
| balance           | 0.12 | 0.09 | fine, but rewards centering — cap influence |
| symmetry          | 0.10 | 0.05 | rebuilt; descriptive more than evaluative |
| simplicity        | 0.08 | 0.05 | descriptive |
| fractal_dimension | 0.05 | 0.09 | now aligned with real art; discriminative |
| color_harmony     | 0.13 | 0.08 | fixed but freshly calibrated |
| colorfulness      | 0.09 | 0.10 | well-calibrated (validated) |
| palette_entropy   | 0.05 | 0.05 | unchanged |
| sharpness         | 0.08 | 0.12 | strongest validated discriminator |
| edge_density      | 0.05 | 0.09 | content-richness signal |
| local_detail      | 0.05 | 0.12 | content-richness signal |

### 3.2 Renormalization rule — N/A can never inflate
Delete drop-and-renormalize. New rule in `score_image`:

```python
composite = sum(w * (m[k]["score"] if m[k]["applicable"] else 50.0)
                for k, w in WEIGHTS_V1.items())
```

Every metric always contributes its FULL weight; a not-applicable metric contributes a
neutral 50. Gating a metric out can therefore only pull a score toward 50, never
redistribute weight onto whatever a degenerate image happens to max out.

### 3.3 Degenerate composite cap
If `metrics["rule_of_thirds"]["description"].startswith("featureless/degenerate image")`
(the §2.4 marker): `composite = min(composite, 30.0)`. Deterministic guarantee that no
featureless input can beat any real artwork.

### 3.4 DecompressionBomb → 422 (DoS fix)
In `decode_to_bgr`, the except tuple becomes
`(UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError)`.
(A 1.22MB 20000×20000 PNG passes the 20MB cap, then explodes to 178.9MP → currently 500.)

### 3.5 Targets (re-validation will run these)
- Blank/uniform rectangle: composite ≤ 30 (predicted ≈ 20 under this rubric). Gradient
  ramp: ≤ 30. Both BELOW every real artwork in the 17-image corpus.
- Three masterworks (Vermeer, Caravaggio, Bruegel): top third of the ranking.
- Deliberately-bad control: bottom third.
- Spread across the 16 non-gradient images: sd of composites ≥ 8 (was 4.6).

---

## 4. Similarity v2 shape axis (services/similarity.py)

### Diagnosis
(a) Shared-RNG subsampling: `default_rng(0)` consumed sequentially for both point sets →
an image loses 26.5 shape pts against an identical copy of itself. (b) Hu half:
`cv2.matchShapes` on largest external contours returns 0.0000 for 100% of non-identical
pairs — a delta function contributing a constant 50.

### Decision: drop BOTH the RNG subsampling and the Hu half
Replace with distance-transform geometry — exact, deterministic, no sampling, no RNG:

```python
# edges are the existing ref_edges / aligned_edges uint8 Canny maps
dt_ref  = cv2.distanceTransform(cv2.bitwise_not(ref_edges),     cv2.DIST_L2, 3)
dt_rend = cv2.distanceTransform(cv2.bitwise_not(aligned_edges), cv2.DIST_L2, 3)
# directed distances of every edge pixel to the other map's nearest edge pixel
d_ab = dt_rend[ref_edges > 0]      # ref → rendition
d_ba = dt_ref[aligned_edges > 0]   # rendition → ref
chamfer   = 0.5 * (float(d_ab.mean()) + float(d_ba.mean()))     # robust mean
hausdorff = max(float(d_ab.max()),  float(d_ba.max()))          # EXACT sym. Hausdorff
c_norm = chamfer   / max(diag, EPS)
h_norm = hausdorff / max(diag, EPS)
chamfer_score   = 100.0 * max(0.0, 1.0 - c_norm / 0.05)   # mean offset 5% of diag → 0
hausdorff_score = 100.0 * max(0.0, 1.0 - 4.0 * h_norm)    # keeps old Hausdorff scale
score = 0.6 * chamfer_score + 0.4 * hausdorff_score
raw   = c_norm
```

- Keep the existing empty-edge-map guard (either side has zero edge pixels → score 0
  with the "no dominant contour / no edge pixels" description).
- Delete `_largest_contour`, `_subsample_points`, `HAUSDORFF_MAX_POINTS`, the
  `directed_hausdorff` import, and the matchShapes call.
- New description: "silhouette match via edge distance transforms — mean (Chamfer) and
  worst-case (Hausdorff) distance between aligned edge maps, exact and deterministic".
- Axis key `shape`, response shape, and `WEIGHTS_V2` are unchanged.

Acceptance: identical image pair → shape score = 100.0 exactly (was 73.5); v2 identity
composite > 95; photo-vs-drawing smoke case still has shape > structure; solid-color
degenerate case still returns shape 0 without crashing.

---

## 5. Judge (judge.py, prompts.py, llm_client.py, routers/judge.py)

### Diagnosis
Same Vermeer bytes with metrics falsified 56.4 → 4.2 moved the judge 0.8 pts; it QUOTED
and rationalized the fake numbers. The 50/50 blend averages an inert image-only opinion
with the metric composite. Ops: concurrent judge calls 502/503 (KV overflow at
n_ctx=4096); ~20% of degenerate-image calls hit correlated parse-fail retries.

### 5.1 Provable metric coupling — Python-side anchor clamp (the load-bearing fix)
Prompting alone cannot be "provable"; the guarantee is arithmetic. Define the
dimension→metric mapping (v1):

```python
V1_ANCHOR_MAP = {
  "composition":      ["rule_of_thirds", "golden_ratio", "balance"],
  "color_harmony":    ["color_harmony", "colorfulness", "palette_entropy"],
  "detail_craft":     ["sharpness", "edge_density", "local_detail", "fractal_dimension"],
  "balance_symmetry": ["balance", "symmetry"],
  # "originality_impact": unclamped — genuinely visual-only
}
```

For each mapped dimension: `anchor = mean(score of the mapped metrics, applicable or
not, using 50.0 for non-applicable) / 20.0` (a 0–5 float). After parsing the LLM's
integer score, clamp it to `[max(0, round(anchor) - 1), min(5, round(anchor) + 1)]`.
`confidence` and `originality_impact` are never clamped. v2 equivalent
(`V2_ANCHOR_MAP`): subject_fidelity←[semantic], proportion_accuracy←[shape, structure],
color_tonal_fidelity←[perceptual], detail_translation←[perceptual, structure],
overall_likeness←unclamped. `llm_composite` = mean of the CLAMPED scores × 20.

### 5.2 Blend
`_blend` becomes `round(0.65 * metrics_composite + 0.35 * llm_composite, 1)`.
Guarantee: a 50-pt metric swing moves blended_composite by ≥ 32.5 from the metric term
alone; with the anchor clamp dragging llm_composite the same direction, expected total
movement ≥ 40. (Old scheme measured: 0.4.)

### 5.3 Prompt strategy (both JUDGE_V1_SYSTEM and JUDGE_V2_SYSTEM rewritten)
- Step A (metric_commentary): for EACH reading, restate its exact value from the table,
  then the model's own visual read, then the verdict token `AGREE` or `DISAGREE` with
  one clause of reasoning. It is FORBIDDEN to mention a metric value not present in the
  table or to invent numbers.
- Step B (critique): holistic critique that must OPEN with a one-sentence statement of
  whether the instrument readings, taken together, match what the model sees; any
  DISAGREE from step A must be named here, not smoothed over ("the sharpness reading of
  2 contradicts the crisp brushwork I can see" — never rationalize a reading to fit).
- Step C (scores): each score must be consistent with step A: if the model AGREEd with
  the metrics feeding a dimension, the score must track them; a deviation of more than
  one band requires a DISAGREE in step A naming that metric.
- Keep the JSON-only output contract, same keys, same order (commentary before scores).

### 5.4 Determinism + decorrelated retry (kills the ~20% parse-fail)
- `JUDGE_TEMPERATURE = 0.0` for the first attempt.
- `complete_chat` in llm_client.py additionally surfaces `finish_reason` (return a
  `(text, finish_reason)` tuple or small dataclass; internal API — callers updated).
- In `_ask_and_parse`: treat `finish_reason == "length"` as a failure even if JSON
  happens to parse (truncation = token runaway). On ANY first-attempt failure, retry
  ONCE at `temperature = 0.6` (decorrelated — a greedy loop re-fails identically),
  `max_tokens = 900`, appending both the parse error AND "Be terse. Output only the
  JSON object." Then `JudgeParseError` as today.

### 5.5 Serialization (kills concurrent-503)
`routers/judge.py`: module-level `_JUDGE_SEMAPHORE = asyncio.Semaphore(1)`; wrap the
`await judge_v1(...)` / `await judge_v2(...)` calls (only the VLM call section, after
upload validation) in `async with _JUDGE_SEMAPHORE:`. No concurrent VLM calls ever
reach llama.cpp at n_ctx=4096; concurrent HTTP requests queue instead of 502/503.

### 5.6 Acceptance (the re-validation's exact attack)
- Falsified-metrics A/B on the same image bytes: |Δblended_composite| ≥ 25 required
  (arithmetic guarantees ≥ 32.5 · Δmetric/50); critique/commentary must contain
  explicit DISAGREE flags on the contradicted readings, not rationalizations.
- 3 concurrent judge calls: all return 200 (serialized), zero 502/503.
- 20 degenerate-image judge calls: parse-fail rate < 5% (was ~20%).

---

## 6. Score UI (ScoreV1Section.tsx, CompareView.tsx)

- Honest latency expectation: JudgePendingPanel notes become
  - v1: "The AI critic takes about 10 seconds — Qwen3-VL-8B reads the image and all
    twelve instrument readings before it writes a verdict."
  - v2 (CompareView): "Comparing two images takes 10–15 seconds — both frames plus the
    similarity table are read before the verdict."
- Concurrency guard: in both files, add `const judgeInFlightRef = useRef(false)`;
  `askCritic` returns early if `judgeInFlightRef.current` is true, sets it true before
  the call, clears it in `finally`. Additionally pass `disabled={judgePending}` to the
  "Ask the AI critic" / "Ask again" NeonButtons (if NeonButton forwards button props;
  if it does not, the ref guard alone is sufficient — do NOT modify NeonButton).
- No other UI changes. ScoreV2Section.tsx itself requires no edit.

---

## 7. Re-validation gate summary (what "done" means)

| # | Test | Requirement |
|---|------|-------------|
| 1 | Blank rectangle composite | ≤ 30 and below all 11 real works |
| 2 | Gradient ramp | gate fires; composite ≤ 30 |
| 3 | Masterworks (Vermeer/Caravaggio/Bruegel) | top third of 17-image ranking |
| 4 | Bad control | bottom third |
| 5 | color_harmony corpus std | ≥ 8; noise ≤ 15; solid color = 50/N-A |
| 6 | symmetry grain probe | symmetric+grain ≥ 85; hard-left blob ≤ 40 |
| 7 | fractal | D=1.63 → 100; line → 20; noise-density trick no longer beats real works |
| 8 | v2 identity | shape = 100.0; composite > 95 |
| 9 | judge A/B falsified metrics | |Δblended| ≥ 25 with explicit DISAGREE flags |
| 10 | judge concurrency N=3 | all 200, serialized |
| 11 | 20000×20000 PNG on /score/v1 | 422, not 500 |
