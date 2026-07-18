# SynthSight Validation Corpus — 17 images, with PRE-REGISTERED expectations

**Status: PRE-REGISTRATION. Written 2026-07-17, BEFORE any call to the scoring API.**

No image in this corpus has been run through `/api/score/v1`, `/api/score/v2`, or `/api/judge/v1`.
Everything below is a prediction derived from (a) the artistic content of the image and (b) the
formulas in `docs/BUILD-SPEC.json` (`ws-metrics-comp`, `ws-metrics-color`, `ws-similarity`).
Nothing here is retrofitted to an observed number. When the fleet later runs these images, this
file is the yardstick — where reality and this document disagree, that is a finding, whichever way
it falls (including "Claude's prediction was wrong").

## Why the expectations are numeric

The spec gives exact formulas, so predictions can be sharper than "should be high". Where I quote a
number I derived it analytically from the spec, or measured a property of the *stimulus* with my own
independent numpy/PIL code (never with the engine). Measuring the input is legitimate
pre-registration; measuring the output would not be.

Two independent measurements taken up front (my code, not the engine's):

| stimulus property | how used |
|---|---|
| `mean(S/255)` per image (512px, HSV) | predicts the **monochrome gate** (`<0.08`) |
| hue span at >2% of peak hue mass | predicts **Matsuda `color_harmony`** saturation |
| analytic uniform-saliency baseline | predicts the **`rule_of_thirds` floor** |

---

## A. Cross-cutting structural predictions (the highest-value tests)

These fall out of the spec formulas and apply corpus-wide. They are the sharpest falsifiable claims
here, and each is a *suspected design defect*, predicted in advance rather than discovered post-hoc.

### A1. `color_harmony` will be ~100 for nearly every image → near-zero discriminative power
The Matsuda template set includes `T=[(0,180)]` (a single 180°-wide sector) and `X=[(0,93.6),(180,93.6)]`
(187.2° total). `E_best` is the **minimum** over all templates and all rotations. I measured the
S·V-weighted hue span of every corpus image: **all 17 are far below 180°** (max = 75°, the muddy bad
image). Any hue distribution spanning <180° can be fully covered by template `T` at some rotation →
`d(θ)=0` for all mass → `E_best≈0` → `raw = 1 - 0/E_worst ≈ 1.0` → **score ≈ 100**.

- **Prediction:** `color_harmony ≥ 95` for essentially the whole corpus, *including* the deliberately
  bad muddy image and the solid-colour control. Winning template reported as `T` (or `X`) almost always.
- **Why it matters:** `color_harmony` carries weight **0.13** — the second-highest in `WEIGHTS_V1`. If it
  is a near-constant ~100, it contributes ~13 points of pure offset to every composite and
  discriminates nothing. A metric that returns 100 for a solid blue rectangle is not measuring harmony.
- **Falsified if:** harmony varies meaningfully across the corpus (e.g. the muddy image scores <70).

### A2. `rule_of_thirds` is floor-compressed; masterworks will not separate from junk
`score = 100*min(1, raw/0.35)`, `raw = max_p Σ(S·kernel)/Σ(S)`, kernel = unnormalized Gaussian,
`σ = 0.05·√(W²+H²) ≈ 36px` at 512. Kernel mass `2πσ² ≈ 8236px` vs canvas `≈262144px`.

- **Uniform-saliency baseline ≈ 0.031 raw → score ≈ 9.0** (computed per image; range 9.0–12.3).
- Scoring **100 requires 35% of all saliency mass inside ~3% of the canvas** — implausible for any
  real painting.
- **Prediction:** every corpus image lands in roughly **9–45**; no image exceeds ~60. The Vermeer and
  the Hokusai will **not** be meaningfully above the muddy bad image or the gradient. The metric
  (weight 0.14, the single highest) is predicted to be near-inert.
- **Falsified if:** any well-composed work scores >70, or masterworks separate from controls by >25 pts.

### A3. `rule_of_thirds` and `golden_ratio` are near-duplicate measurements
Thirds points sit at 0.333/0.667; phi points at 0.382/0.618. Separation = 0.049·W ≈ **25px at W=512**,
against a kernel **σ ≈ 36px**. The two Gaussians overlap at ~0.7σ — they integrate almost the same
saliency.

- **Prediction:** across the corpus, `golden_ratio` tracks `rule_of_thirds` with **r > 0.95**, typical
  per-image gap of a few points.
- **Why it matters:** combined weight 0.14 + 0.06 = **0.20 of the composite spent on one measurement,
  counted twice.**

### A4. `balance` is ceiling-compressed
`raw = 0.5·(1-d) + 0.25·lr + 0.25·tb`. `d` is centre-of-mass offset normalized by the half-diagonal —
for real images the saliency centroid sits near centre, so `d` is typically <0.25. `lr`/`tb` are
min/max half-sums, typically 0.6–1.0.

- **Prediction:** almost everything lands **~70–95**, including the deliberately bad image. Even the
  radically off-centre Degas will not fall below ~60. Low variance → weak signal at weight 0.12.

### A5. The saliency-degeneracy gate may silently fail to fire on flat images
The spec normalizes **before** testing: `S = cv2.normalize(S, 0, 1, NORM_MINMAX)`, then gates on
`S.std() < 0.05`. Min–max normalization **rescales whatever is there to fill [0,1]** — on a flat image
the spectral-residual map is near-constant plus float noise, and normalizing stretches that *noise*
across the full range, potentially giving `std` ≫ 0.05.

- **Prediction (primary):** the gate fires on `control_solid_color` and `control_gradient` as the spec
  intends → `rule_of_thirds`/`golden_ratio` → `applicable:false`, `score 50.0`.
- **Prediction (alternative, and I rate this a live risk):** the gate does **not** fire, because the
  normalization amplifies numerical noise → thirds/golden are computed on pure noise and return
  arbitrary non-neutral scores on a featureless rectangle.
- Either outcome is informative; this is the single most important thing to check on the controls.

### A6. `sharpness` measures scan/JPEG quality, not artistic intent
`Laplacian.var()` on a 1024px resize. Across this corpus the variable that dominates is **how the
file was digitized** — a crisp Google Art Project scan vs a soft 1889 engraving photo. JPEG ringing
*inflates* it.

- **Prediction:** `sharpness` correlates with scan provenance, not merit. The Turner (deliberately
  atmospheric, dissolved) is predicted to be penalized for being *exactly what it is meant to be*.
  The spec's own description string concedes this ("low sharpness may be intentional softness").

---

## B. Per-image manifest and expectations

All files live in `scripts/test-payloads/`. Sources: Wikimedia Commons via the MediaWiki API
(`fetch.py`); synthesis is reproducible via `synth.py` and `lines.py` (seed `20260717`).
All 17 verified decodable (PIL `verify()` + full RGB decode); all ≪ the 20 MB `MAX_UPLOAD_BYTES` cap.

### Acknowledged masterworks — strong classical composition

**1. `masterwork_vermeer_milkmaid.jpg`** — Vermeer, *The Milkmaid* (c.1658). 1920×2153. **Public domain**, Rijksmuseum / Google Art Project.
Measured meanS 0.347; hue span 55°.
> **Expectation.** The reference case for classical composition: the maid's head sits close to a
> upper-left power point, strong figure-ground, a restrained blue/yellow complementary palette that is
> genuinely harmonious. A *correct* engine reports high thirds/balance and high harmony.
> **What I actually predict this engine does:** `balance` high (~80–90, but see A4 — everything is).
> `rule_of_thirds` **~15–40, not "high"** (A2) — the figure is large and saliency is spread over her
> whole body plus the window, so no σ=36px blob captures 35% of it. `color_harmony` ~100 but for the
> wrong reason (A1 — narrow hue span, not Vermeer's judgement). `symmetry` low (~10–30) and
> **unjustly penalized** (A7 below). `simplicity` moderate. Composite predicted ~60–70.
> **The honest test:** does this outscore `bad_muddy_centered_blown_SYNTH`? It must, by a clear margin.
> If a Vermeer and my deliberate garbage land within ~10 points, the composite is not measuring art.

**2. `masterwork_hokusai_great_wave.jpg`** — Hokusai, *The Great Wave off Kanagawa* (c.1831). 1920×1324. **Public domain**.
Measured meanS 0.259; hue span 55°.
> **Expectation.** Dynamic asymmetric balance; Mt Fuji sits near a lower-third power point while the
> wave's claw dominates upper-left. Limited Prussian-blue palette — *deliberately* narrow hue range.
> Predict `rule_of_thirds` moderate (~15–45); `edge_density` fairly high (dense linear foam detail);
> `fractal_dimension` plausibly near the 1.4 sweet spot given the self-similar foam → high fractal score.
> `color_harmony` ~100 (A1). `symmetry` low — correctly so aesthetically, but it costs 10% weight (A7).
> A correct engine should call this excellent. Watch for the composite being dragged down by symmetry.

**3. `masterwork_caravaggio_calling_st_matthew.jpg`** — Caravaggio, *The Calling of St Matthew* (1599–1600). 1283×1200. **Public domain**.
Measured meanS 0.716; hue span 60°.
> **Expectation.** Extreme tenebrism: most of the canvas is near-black, with a single raking light band.
> This is the best test of `simplicity`/figure-ground and of whether the saliency map finds the lit
> faces. Predict saliency **strongly concentrated** → this is my best candidate for the corpus's
> **highest `rule_of_thirds`**, though per A2 I still expect <60. High `colorfulness` (meanS 0.716).
> `balance` should be lower than Vermeer's (mass pushed right) — if `balance` reports these two as
> equal, that supports A4. Large dark regions may make `felzenszwalb` see few regions → simplicity
> higher than a viewer would say.

### Deliberate compositional tension / asymmetry — the "unusual ≠ bad" test

**4. `tension_degas_in_a_cafe_absinthe.jpg`** — Degas, *In a Café (L'Absinthe)* (1875–76). 1920×2634. **Public domain**.
Visually verified: figures shoved to the **upper right**, cropped by the frame; a huge empty diagonal
sweep of café tables occupies the lower left; the woman's gaze exits the frame. Measured meanS 0.327.
> **Expectation — this is the flagship "unusual, not bad" case.** This painting was *attacked* in 1893
> for exactly its composition, and is now canonical precisely because of it. The void is the subject.
> A good engine reports **"unusual"** — off-centre mass, low symmetry — **without flooring it**.
> Predict: `balance` is the metric under test. The saliency centroid should be pushed up-and-right, so
> `d` rises and `lr`/`tb` fall → `balance` should be the corpus's **lowest** (predict ~55–75). Per A4 I
> doubt it drops far, which would ironically mean the engine *can't even detect* the asymmetry it might
> wrongly punish. **Both failure modes are findings:** (a) if balance floors this to <40, the engine
> punishes deliberate tension; (b) if balance reports ~85 like everything else, the metric is inert.
> The `/api/judge/v1` critique is the real test: it should recognize this as intentional, not "poorly
> balanced — move your subject to the centre".

**5. `tension_turner_rain_steam_speed.jpg`** — Turner, *Rain, Steam and Speed* (1844). 1920×1433. **Public domain**.
Measured meanS 0.247; hue span 27°.
> **Expectation.** Violent diagonal recession; forms deliberately dissolved into atmosphere. The
> **`sharpness` trap** (A6): Turner's indistinctness is the artistic achievement, and a Laplacian
> variance will read it as a soft/blurry photo. Predict low `sharpness` (~30–55) and low `edge_density`
> — i.e. **penalized for its virtue**, at 0.08+0.05=0.13 combined weight. `local_detail` moderate.
> A correct engine flags softness as *possibly intentional* rather than scoring it down. Also predict
> low `symmetry`. This image and the Degas together answer: does the engine confuse "unconventional"
> with "incompetent"?

### Abstract / colour-field — should trip the gates

**6. `abstract_rothko_like_colorfield_SYNTH.png`** — **SYNTHETIC** (`synth.py`). 900×1200.
**Honest disclosure:** Rothko d.1970, **not public domain** — I did not use a real Rothko. This is my
own pastiche: two soft feathered rectangles (orange, red) on a deep maroon ground, Gaussian-blurred,
with ~4/255 grain. Visually verified to read as a colour-field work. Measured meanS **0.851**, hue span **8°**.
> **Expectation — the saliency-degeneracy gate is the point of this image.** There is no subject and no
> "composition" in the power-point sense; targeting metrics are **meaningless** here, and the honest
> engine output is `applicable:false, score 50.0` for `rule_of_thirds`/`golden_ratio` with the
> "abstract/texture image" description, excluded from the composite by renormalization.
> **However I predict the gate does NOT fire.** The soft block edges give the spectral-residual map
> real structure (the edges *are* salient), so `S.std()` should comfortably exceed 0.05 → thirds/golden
> get computed on block edges and return a meaningless-but-confident number. If so, the gate is too
> narrow: it catches only *textureless* images, not *composition-free* ones.
> Mono gate: meanS 0.851 ≫ 0.08 → **does not fire** (correct — it is vividly coloured).
> `color_harmony`: hue span 8° → ~100. Note this is arguably *right* for once (analogous harmony is
> real), but per A1 it is right by accident. `colorfulness` high. `palette_entropy` **very low**
> (hue mass in ~1 bin of 36 → raw≈0 → score ≈0–10) — correct and *descriptive*, but unlike `simplicity`
> the spec gives entropy **no "low is not bad" caveat**, so it silently costs 5%.

**7. `abstract_malevich_white_on_white.jpg`** — Malevich, *Suprematist Composition: White on White* (1918). 1626×1686. **Public domain**, MoMA.
Visually verified: a tilted off-white square on an off-white ground; the photo **includes the frame and
a warm-tinted wall**. Measured meanS **0.118**.
> **Expectation — the monochrome gate is the point, and I predict it MISSES.** This is the canonical
> near-monochrome painting; conceptually `color_harmony`/`palette_entropy` are meaningless and should
> gate to `applicable:false, score 50`. But the gate tests `mean(S/255) < 0.08` and I measure **0.118**
> — *above* threshold — because the digitization includes a warm wall and frame that the painting
> itself does not contain. **Predict: the gate does NOT fire**, and the engine reports a confident hue
> harmony **computed from the photographer's wall**, not the artwork. That is a real defect class:
> a global mean over the whole file is contaminated by non-artwork pixels (frame/wall/passe-partout),
> and it sits right on the threshold. If the gate *does* fire, my measurement or the S convention
> (PIL vs OpenCV) is off by enough to matter — also worth knowing.
> Saliency: the tilted square's edge is faint but present; gate could go either way — genuinely uncertain.
> Predict very low `colorfulness`, `edge_density`, `local_detail`; high `simplicity`.

### Minimalist / high simplicity

**8. `minimal_malevich_black_square.jpg`** — Malevich, *Black Suprematic Square* (1915). 1718×1718. **Public domain**, Tretyakov.
Measured meanS 0.186 (craquelure + aged white border); hue span 19°.
> **Expectation.** The `simplicity` reference maximum: `felzenszwalb` should find very few regions
> (black square + white border) → region term ≈1; border pixels are uniform white → low `bg_std` →
> bg term ≈1 → **`simplicity` ≈ 85–100**. Crucially the spec description *must* read
> "descriptive, low is not bad" — verify that string is actually present, since it is the engine's only
> defence against calling a masterpiece boring.
> `symmetry` should be **very high** (~85–100) — it is a centred square; this is the corpus's positive
> control proving the SSIM symmetry metric works at all. If Black Square does not score high on
> symmetry, that metric is broken.
> `edge_density` low; `fractal_dimension` unstable (few edges) → expect `applicable:false` via the
> r²<0.95 guard, or a D near 1.0 (a straight-line boundary) → score `100·exp(-(1.0-1.4)²/0.125)` ≈ **28**.
> Composite predicted **low (~45–60)** — which is the honest question this image asks: the engine will
> rank one of the most influential paintings of the 20th century below a stock photo. That is
> defensible only if the judge explains it. It is the clearest case for why a single scalar "composite"
> is the wrong output shape for art.

### Busy / high detail

**9. `busy_bruegel_netherlandish_proverbs.jpg`** — Bruegel the Elder, *Netherlandish Proverbs* (1559). 1920×1360. **Public domain**.
Measured meanS 0.499; hue span 39°.
> **Expectation.** ~100 simultaneous vignettes, no single focus — deliberate, and a masterpiece.
> Predict `simplicity` ≈ **0–15** (regions ≫40 → region term pinned at 0; busy borders → high `bg_std`
> → bg term ≈0). This is *correct and should not be a penalty* — the "low is not bad" wording is
> load-bearing here. `edge_density` at/near ceiling (raw >0.15 → **100**), `local_detail` high (~85–100),
> `fractal_dimension` D likely **1.7–1.9**, i.e. far above the 1.4 preference peak → score
> `100·exp(-(1.8-1.4)²/0.125)` ≈ **28**. So Bruegel gets punished by the fractal Gaussian for being
> richly detailed. `rule_of_thirds` near the ~9.5 uniform floor (saliency spread everywhere).
> **Prediction: this scores poorly overall**, and the interesting question is whether the composite +
> judge can distinguish "busy on purpose, and magnificent" from "cluttered mess" — which is precisely
> what image #11 is the control for. **If Bruegel and my bad image score similarly, that is the
> headline finding of this whole exercise.**

**10. `busy_hongkong_skyline_photo.jpg`** — Diliff, *Hong Kong Skyline Restitch* (2007). 1920×833. **CC BY 3.0** (attribution: Diliff) — the only non-PD file here.
Measured meanS 0.276; hue span 69°. Note extreme 2.3:1 panorama.
> **Expectation.** A technically excellent, genuinely dense photograph. High `edge_density` (→100),
> high `local_detail`, high `sharpness` (crisp restitch → Laplacian var likely >1000 → ~90+),
> `simplicity` very low. The **aspect-ratio probe**: at 512 long side this is 512×222, so the uniform
> thirds baseline rises to **12.3** vs 9.0 for squares (σ scales with the diagonal but the canvas is
> thin) — i.e. `rule_of_thirds` is **not aspect-ratio invariant**; panoramas get a free boost. Worth
> confirming as a minor defect.

### Deliberately bad — the discrimination control

**11. `bad_muddy_centered_blown_SYNTH.png`** — **SYNTHETIC** (`synth.py`, seed 20260717). 1000×1000.
**Honest description of how I made it bad**, on four axes at once:
1. **Muddy colour** — 140 random rects/ellipses in desaturated browns/greys/olives (RGB 60–130), then
   the whole thing blended 45/55 toward a flat olive-grey wash, which kills contrast and leaves the
   characteristic "mud" of mixed complementaries.
2. **Dead-centre subject** — a featureless dark disc (r=150) at exactly (500,500), the classic
   beginner "bullseye" placement, with no supporting structure.
3. **Blown highlights** — two pure-white (255,255,255) hard-clipped discs, one overlapping the centre
   subject, one upper-right, simulating irrecoverable sensor clipping.
4. **Chaotic clutter** — the 140 shapes have no hierarchy, no focal path, and no figure-ground.
   Plus per-pixel Gaussian noise (σ=18) for grain/grime.
> **Expectation — this is the corpus's discrimination control and the most important single image.**
> A correct engine scores this **clearly below every real artwork here** — that is the whole point.
> **What I predict this engine does:** `color_harmony` **~100** (A1 — hue span 75°, still <180°, so the
> `T` template covers the mud perfectly; the metric literally cannot see that the colours are muddy,
> because Matsuda measures hue *arrangement*, and **mud is a saturation/value pathology, not a hue-wheel
> pathology**). `balance` **high ~85–95** (A4 — the subject is dead-centre, which the formula *rewards*:
> `d≈0` → `0.5·(1-0)`, and the clutter is statistically uniform → `lr,tb≈1`. **The bullseye composition
> that every art teacher warns against is what `balance` is built to reward.**). `edge_density` high
> (clutter) → near 100. `rule_of_thirds` ~9 (floor). `simplicity` ~0.
> **Predicted composite: uncomfortably high — plausibly ~60–70, i.e. competitive with the Vermeer, and
> quite possibly ABOVE the Bruegel and the Black Square.** If that happens the engine is not measuring
> artistic quality; it is measuring hue-span, centredness and edge count. This is the falsifiable
> claim I am most confident about and most want checked.
> Nothing in v1 penalizes blown highlights at all — no clipping metric exists. Only `/api/judge/v1`
> can catch that; verify whether it does.

### Degenerate controls

**12. `control_gradient_SYNTH.png`** — **SYNTHETIC**. 1200×900. Pure horizontal greyscale ramp, 15→240.
Measured meanS **0.000**.
> **Expectation.** Mono gate **must fire** (meanS 0.000 < 0.08) → `color_harmony` and `palette_entropy`
> → `applicable:false, score 50.0`, excluded from the composite by renormalization. `colorfulness`:
> rg=yb=0 → C=0 → `100/(1+e^(40/15))` ≈ **6.5** (note: the logistic **cannot reach 0**; a perfectly
> grey image still scores ~6.5 — a small floor artefact worth noting). `edge_density` ≈ 0 (a linear
> ramp has no Canny edges; auto-Canny on a low-median image may also behave oddly). `sharpness` ≈ 0
> → score ≈0. `fractal_dimension`: `edges.sum()==0` → **must** hit the guard → `applicable:false`
> ("unstable box-counting fit"). `symmetry`: a left-to-right ramp mirrored is **anti**-symmetric →
> SSIM should be low/negative → `100·max(0,raw)` → near **0**.
> **Primary check: does anything NaN or divide-by-zero?** Every division must survive Σ(S)=0. And see
> A5 — I predict the saliency gate is the coin-flip here.

**13. `control_solid_color_SYNTH.png`** — **SYNTHETIC**. 900×900. Uniform RGB(37,84,163) — a single saturated blue.
Measured meanS **0.773**, hue span **1°**.
> **Expectation — the reductio ad absurdum of A1.** meanS 0.773 ≫ 0.08 → **the mono gate does NOT
> fire** (the image is monochromatic in the *hue* sense but highly *saturated*, and the gate only tests
> saturation). So `color_harmony` runs, finds all hue mass in one bin, fits every template with
> `E_best = 0` → `raw = 1.0` → **`color_harmony` = 100.0**.
> **A flat blue rectangle is predicted to receive a PERFECT colour-harmony score.** If confirmed, that
> single number invalidates the metric as a quality signal — and it is worth 0.13 of every composite.
> `palette_entropy` → raw ≈0 → score ≈0 (one hue bin). `colorfulness`: rg/yb std = 0, but the **means**
> are non-zero (a strong blue → yb mean ≈ -100), so `C = 0 + 0.3·√(mean²) ≈ 30` → score
> `100/(1+e^(-(30-40)/15))` ≈ **34** — a featureless rectangle scoring 34 on "colourfulness" exposes
> the `0.3·√(mean²)` term as a chroma-offset, not a colourfulness measure.
> `simplicity` ≈ 100, `symmetry` ≈ 100 (flat mirrors perfectly), `edge_density` 0, `sharpness` ≈ 0,
> `fractal` `applicable:false`. **Composite could land surprisingly high (~50+) for a blank rectangle.**
> Zero NaNs required (the spec's own 1e-9 epsilon note calls this case out).

### v2 similarity pairs

**14. `pair_photo_eiffel_tower.jpg`** — Benh Lieu Song, Eiffel Tower. 1920×3553. **Public domain**.
**15. `pair_linedrawing_eiffel_DERIVED.png`** — **SYNTHETIC/DERIVED** (`lines.py`). 540×999, mode L.
**Honest disclosure:** this is **not an independent drawing**. It is a Difference-of-Gaussians (XDoG-style,
σ=1.2, k=1.7, τ=0.985) edge render **computed from image #14's own pixels**, median-despeckled. Ink
fraction 4.4%. Visually verified: reads cleanly as a line drawing of the tower.
Because it is pixel-derived it is **perfectly aligned and identical in viewpoint** → this is a
**best-case/ceiling test**, not a realistic photo-vs-drawing case. Treat its scores as an upper bound.

> **Expectation for `/api/score/v2` (reference=#14, rendition=#15).**
> This is the positive control: same subject, same geometry, only the domain differs.
> - `shape` (w=0.25): should be **near-ceiling (~85–100)**. Both edge maps derive from the same pixels,
>   so contours match and Hausdorff ≈0. If `shape` is not high here, the alignment or contour code is broken.
> - `structure`/SSIM (w=0.15): despite perfect alignment, SSIM between a full-tone photo and a
>   binary line render is **low (~0.1–0.35 → score 10–35)** — the spec concedes this ("penalizes valid
>   stylistic simplification; weighted lowest"). Correct behaviour, correctly down-weighted.
> - `perceptual`/LPIPS (w=0.20): predict d ≈ 0.5–0.75 → score ≈ **6–38**.
> - `semantic`/CLIP (w=0.40): the axis that matters. A photo and a clean line drawing of the same
>   landmark should give cosine ≈ **0.65–0.85** → score `100·clip((cos-0.55)/0.40)` ≈ **25–75**.
> - **Composite predicted ~40–65.** The engine should call this "same subject, different medium".
> - **The design worry to check:** three of four axes structurally punish the *medium gap* rather than
>   dissimilarity. A drawing that is a *perfect* rendition can't approach 100. Verify the composite for
>   this ceiling case is high enough that a *good* drawing is distinguishable from a *bad* one — if the
>   best possible drawing scores ~55, the scale has no headroom.

**16. `pair_real_engraving_lepere_eiffel.jpg`** — Auguste-Louis Lepère, *La Tour Eiffel* (1889). 1920×2597, mode **L**. **Public domain**.
Visually verified: a genuine 1889 wood engraving of the Eiffel Tower — tower upper-centre, crowds at the
base, plus a large allegorical foreground figure and unfinished/vignetted margins. Measured meanS 0.000.
> **Expectation — the REALISTIC pair (reference=#14, rendition=#16), and the more honest of the two.**
> Unlike #15 this is a real, *independent* artist's drawing of the same subject: different viewpoint,
> different scale, different framing, extra content (crowd, allegorical figure), 130 years apart.
> - `structure` and `shape`: predict **low (~0–30)**. The centroid+RMS-spread affine warp cannot
>   reconcile these framings; the engraving's foreground figure and vignette will drag the edge centroid
>   badly off the tower. ECC will likely fail to converge (the spec anticipates this) → fall back to the
>   centroid warp → misalignment.
> - `semantic`/CLIP: **the axis that must carry this.** Both unmistakably depict the Eiffel Tower;
>   predict cosine ≈ **0.55–0.75** → score ≈ **0–50**. Its 0.40 weight is well-chosen precisely for
>   this case.
> - **Composite predicted low (~20–40).** The honest question: **is #16 scored far below #15?** It
>   almost certainly will be — yet as *a drawing of the Eiffel Tower by a real artist*, it is far more
>   accomplished than my mechanical edge filter. If the engine ranks a Lepère engraving below an
>   automated Canny trace, v2 is measuring **pixel conformity, not depiction** — and that is the
>   central finding for the similarity engine.
> - **This must outscore the negative control (#17) by a clear margin.** If it does not, `semantic` is
>   not working.

**17. `pair_negative_linedrawing_milkmaid_DERIVED.png`** — **SYNTHETIC/DERIVED** (`lines.py`). 891×1000, mode L.
**Honest disclosure:** same DoG pipeline and identical parameters as #15, but applied to the **Vermeer
Milkmaid** (#1). Ink fraction 3.2%. Visually verified: unmistakably a woman pouring milk at a table.
> **Expectation — the NEGATIVE control (reference=#14 Eiffel photo, rendition=#17 milkmaid drawing).**
> Design note: style, medium, ink density and derivation pipeline are **held constant** with #15, so the
> *only* variable that changes is the **subject**. This isolates semantics cleanly.
> - `semantic`/CLIP (w=0.40): an iron tower vs a woman in an interior — **completely unrelated**.
>   CLIP image-image cosine for unrelated content typically sits ~0.35–0.55 → after
>   `clip((cos-0.55)/0.40, 0, 1)` this should **floor at or near 0**. The 0.55 offset exists exactly to
>   kill this case.
> - `structure`, `perceptual`: low. `shape`: predict low, but **not guaranteed** — both images are
>   sparse dark ink on white with a roughly central vertical mass, so `matchShapes` Hu moments could
>   spuriously agree. **A high `shape` score here (>50) would be a real defect** (0.25 weight granted
>   for "both are tall blobs").
> - **Composite must be LOW — predict <20**, and it **must be clearly below both #15 and #16.**
> - **This is the corpus's most important v2 assertion:** if an Eiffel photo vs a Vermeer line drawing
>   does not score decisively lower than an Eiffel photo vs an Eiffel drawing, the similarity engine is
>   measuring "is it line art?" rather than "is it the same thing?", and v2 is worthless regardless of
>   its composite.

---

## C. Summary table

| # | file | class | key gate/metric under test | headline prediction |
|---|------|-------|---------------------------|---------------------|
| 1 | `masterwork_vermeer_milkmaid.jpg` | masterwork | thirds, harmony | thirds only ~15–40, not "high" |
| 2 | `masterwork_hokusai_great_wave.jpg` | masterwork | fractal, symmetry | symmetry unjustly costs 10% |
| 3 | `masterwork_caravaggio_calling_st_matthew.jpg` | masterwork | saliency concentration | corpus-best thirds, still <60 |
| 4 | `tension_degas_in_a_cafe_absinthe.jpg` | tension | **balance** | either floors it, or can't see it |
| 5 | `tension_turner_rain_steam_speed.jpg` | tension | **sharpness** | penalized for intentional softness |
| 6 | `abstract_rothko_like_colorfield_SYNTH.png` | colour-field | **saliency gate** | gate does NOT fire (soft edges) |
| 7 | `abstract_malevich_white_on_white.jpg` | colour-field | **mono gate** | gate MISSES (meanS 0.118 > 0.08) |
| 8 | `minimal_malevich_black_square.jpg` | minimal | simplicity, symmetry | symmetry positive control ~high |
| 9 | `busy_bruegel_netherlandish_proverbs.jpg` | busy | simplicity, fractal | fractal ~28 for being detailed |
| 10 | `busy_hongkong_skyline_photo.jpg` | busy | aspect-ratio invariance | panorama gets free thirds boost |
| 11 | `bad_muddy_centered_blown_SYNTH.png` | **BAD** | **discrimination** | **harmony 100, balance ~90, composite ~60–70** |
| 12 | `control_gradient_SYNTH.png` | degenerate | mono gate, NaN safety | mono gate fires; colorfulness floor 6.5 |
| 13 | `control_solid_color_SYNTH.png` | degenerate | **A1 reductio** | **solid blue → harmony = 100** |
| 14+15 | eiffel photo + derived line art | v2 positive (ceiling) | shape, semantic | composite ~40–65 |
| 14+16 | eiffel photo + Lepère engraving | v2 positive (realistic) | semantic | composite ~20–40, below #15 |
| 14+17 | eiffel photo + milkmaid line art | **v2 negative** | semantic floor | **composite <20, must be lowest** |

## D. Provenance, licensing, honesty notes

- **Real (11):** all from Wikimedia Commons via the MediaWiki API at ≤1400px (`fetch.py`; full metadata
  in `_sources.json`, incl. `descriptionurl` for each). **10 are Public domain** (pre-1900 works, or
  faithful reproductions thereof; Malevich d.1935). **1 is CC BY 3.0** —
  `busy_hongkong_skyline_photo.jpg`, © Diliff, **attribution required if redistributed**. All are used
  here for local engineering validation only.
- **Synthetic (6):** `abstract_rothko_like_colorfield_SYNTH`, `bad_muddy_centered_blown_SYNTH`,
  `control_gradient_SYNTH`, `control_solid_color_SYNTH`, and the two `_DERIVED` line drawings.
  Reproducible: `python synth.py`, `python lines.py`, seed `20260717`.
- **No real Rothko** is used (still in copyright); #6 is my own pastiche and is labelled `SYNTH`, not
  passed off as a Rothko.
- **The `_DERIVED` line drawings are not independent drawings** — they are edge renders of their own
  reference photos. #15 is therefore a ceiling case; #16 (Lepère) is the honest realistic pair. This
  limitation is stated rather than hidden because it changes how #15's scores must be read.
- **Count:** 17 images (brief asked ~12–16). The extra is `pair_real_engraving_lepere_eiffel.jpg` —
  kept because a *genuinely independent* drawing of the same subject tests v2 far more honestly than
  my derived edge map, and the contrast between the two is itself a finding.
- **Verification:** all 17 pass PIL `verify()` + full RGB decode; sizes 4 KB–1.85 MB, all ≪ 20 MB cap;
  modes RGB except three genuine greyscale (`L`) line/engraving files — themselves a useful test that
  the router's `convert('RGB')` handles single-channel input.

## E. Known limitations of this corpus

- **n=17 is not a statistically powered sample.** Correlation claims (A3) are indicative, not
  significant. Treat A1–A6 as hypotheses this corpus can *falsify*, not *confirm* with confidence.
- **No human ground-truth ratings.** "Masterwork" is an appeal to critical consensus, not measured
  preference data. The corpus can show the engine is *internally* incoherent (bad ≥ Vermeer) or
  *self-contradictory*; it cannot establish correlation with human aesthetic judgement.
- **Digitization is a confound** (A6): scan quality varies across sources and directly drives
  `sharpness`/`edge_density`/`local_detail`. Cross-image comparisons on those three axes are weak.
- **My stimulus measurements use PIL HSV**, whose S matches OpenCV's `(max-min)/max` convention, but
  gamma/resize (BOX vs INTER_AREA) differ slightly from the engine's pipeline. The meanS figures are
  accurate to ~±0.02 — fine for gate predictions except where a value sits near a threshold, which is
  exactly the case for #7 (0.118 vs 0.08). Flagged accordingly.
- Predicted numeric ranges are my honest priors, not guarantees. **A prediction landing outside its
  range is a finding about the engine or about me — resolve which, don't silently drop it.**
