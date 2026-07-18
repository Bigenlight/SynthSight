# Frontend Reference

The SYNTH·SIGHT browser tier: a single-page Vite + React 19 app that renders the
whole showcase site, runs pose tracking entirely on the visitor's own GPU, and
talks to exactly one same-origin API. This document is the map to
[`frontend/`](../frontend) — the stack, the design system, the shell, and each of
the three features (pose, chat, score).

For the API contract this tier consumes, see [BACKEND.md](BACKEND.md). For how the
three tiers fit together, see [ARCHITECTURE.md](ARCHITECTURE.md). For the scoring
rubric the score UI visualises, see [RUBRIC-V2.md](RUBRIC-V2.md).

---

## 1. Stack and exact versions

Everything below is pinned in [`frontend/package.json`](../frontend/package.json).
Runtime dependencies are exact-pinned (no caret) where the version is load-bearing.

| Concern | Package | Version |
| --- | --- | --- |
| UI runtime | `react`, `react-dom` | `19.2.7` |
| Build tool / dev server | `vite` | `^7.0.0` |
| React plugin | `@vitejs/plugin-react` | `5.2.0` |
| Type checker | `typescript` | `5.9.2` |
| Styling engine | `tailwindcss` + `@tailwindcss/vite` | `^4.1.0` |
| Pose inference | `@mediapipe/tasks-vision` | `0.10.35` |
| WebGL scene | `three` | `0.185.1` |
| React ↔ three bridge | `@react-three/fiber` | `9.6.1` |
| three helpers (`Line`, `Trail`) | `@react-three/drei` | `10.7.7` |
| Bloom / EffectComposer | `@react-three/postprocessing` | `3.0.4` |
| Scroll-driven animation | `gsap` + `@gsap/react` | `3.15.0` / `2.1.2` |
| Component enter/exit | `motion` (`motion/react`) | `12.42.2` |
| Smooth scrolling | `lenis` | `1.3.25` |
| State | `zustand` | `^5.0.0` |
| Fonts | `@fontsource-variable/inter`, `@fontsource-variable/space-grotesk` | `^5.2.0` |

**Node**: `>=20.19 || >=22.12` (from `engines`). The Docker frontend stage builds
on `node:22-alpine`.

### npm scripts

Only these four exist — do not invent others:

```jsonc
"dev":     "vite",                 // dev server on :5173 (strict port)
"build":   "tsc -b && vite build", // type-check gate, then bundle to dist/
"preview": "vite preview",
"vendor":  "node scripts/vendor-mediapipe.mjs" // fetch MediaPipe wasm + models
```

### Motion division of labour (locked)

Three animation systems coexist, each with a fixed job — see the header of
[`src/lib/motion.ts`](../frontend/src/lib/motion.ts):

- **Lenis** owns page scrolling.
- **GSAP ScrollTrigger** owns pinning and scroll-scrubbed tweens.
- **`motion`** (`motion/react`) owns component enter/exit and layout animation.
- **react-three-fiber** owns the two WebGL canvases.

---

## 2. Design system

The design language is *locked* by the build spec. Two files hold it:
[`src/styles/theme.css`](../frontend/src/styles/theme.css) (tokens) and
[`src/styles/global.css`](../frontend/src/styles/global.css) (base layer +
utilities). Both are Tailwind v4 — there is no `tailwind.config.js`; the theme is
declared in CSS via `@theme`.

### Palette (locked)

Declared as Tailwind v4 `@theme` colour tokens, consumed both as utility classes
(`bg-void`, `text-ink`, `border-line`, …) and as CSS vars.

| Token | Value | Class stem | Role |
| --- | --- | --- | --- |
| `--color-void` | `#0a0a0f` | `void` | Page background |
| `--color-surface` | `#121218` | `surface` | Raised panels |
| `--color-ink` | `#f5f5f7` | `ink` | Primary text |
| `--color-muted` | `#9a9aa8` | `muted` | Secondary text |
| `--color-accent` | `#7c5cff` | `accent` | Electric violet — primary |
| `--color-mint` | `#3ddc97` | `mint` | Mint — success/secondary |
| `--color-rose` | `#ff5c8a` | `rose` | Error/stop |
| `--color-line` | `rgba(255,255,255,0.08)` | `line` | Hairline borders |
| `--color-glass` | `rgba(255,255,255,0.04)` | `glass` | Glass fill |

The signature gradient `--gradient-hero: linear-gradient(90deg, #7c5cff 0%, #3ddc97 100%)`
(violet → mint) is used for metric-bar fills, the hero rule, and the v2 composite
number. The theme header says plainly: **do not add colours here; the palette is
locked.**

### Type scale (fluid, locked)

Variable fonts, vendored via `@fontsource-variable/*` and imported in `global.css`:

- `--font-display: 'Space Grotesk Variable'` — headings, wordmark, numerals.
- `--font-sans: 'Inter Variable'` — body.

Sizes are `clamp()`-based so they scale with viewport and are consumed as CSS vars
(`style={{ fontSize: 'var(--fs-h2)' }}`) or Tailwind arbitrary values
(`text-[length:var(--fs-body)]`):

| Var | Range |
| --- | --- |
| `--fs-hero` | `clamp(3rem, 2rem + 6vw, 8rem)` |
| `--fs-h2` | `clamp(2rem, 1.5rem + 2.5vw, 3.5rem)` |
| `--fs-h3` | `clamp(1.4rem, 1.2rem + 1vw, 2rem)` |
| `--fs-body` | `1rem` |
| `--fs-sm` | `0.875rem` |

### Motion curves (locked)

`theme.css` and [`src/lib/motion.ts`](../frontend/src/lib/motion.ts) mirror each
other — **keep the two in sync**. The single source of truth for JS-driven motion
is `lib/motion.ts`, which exports:

- `EASES` — bezier tuples for `motion` (`outExpo = [0.16,1,0.3,1]` for entrances,
  `inOutQuart = [0.76,0,0.24,1]` for reversible/scrubbed motion).
- `GSAP_EASES` — string eases GSAP evaluates natively (`enter: 'power3.out'`,
  `scrub: 'power2.inOut'`).
- `CSS_EASES` — the same beziers as CSS strings, for hand-written transitions.
- `DUR` — durations in **seconds**: `micro 0.2`, `panel 0.6`, `section 0.9`,
  `hero 1.6`.
- `fadeUp()`, `staggerChildren()`, `TRANSITION` — ready-made `motion` variants for
  the site's standard fade-up entrance.

The CSS side exposes the same as `--ease-out-expo`, `--ease-in-out-quart`, and
`--dur-*`.

### Base layer and utilities (`global.css`)

`global.css` is the **single CSS entry point** (imported once by `main.tsx`);
nothing else imports a stylesheet. It sets the dark base, thin scrollbars,
`:focus-visible` accent outlines, a `prefers-reduced-motion` reset, and three
Tailwind v4 `@utility` classes:

- `.glass` — the frosted surface: `rgba(255,255,255,0.04)` fill, hairline border,
  `backdrop-filter: blur(12px)`, `1rem` radius. **VRAM discipline**: never more than
  two blurred layers on screen at once; never nest glass panels.
- `.grain` — a static, tiled 64×64 base64 noise PNG at 5% opacity, `mix-blend-mode:
  overlay`, fixed over the whole page (`z-50`). Static only — never animated, never a
  shader. Mounted once as `<div className="grain" />` at the app root.
- `.content` — centred 1200px column with `1.5rem` inline padding.

### The `ui/` component kit

Shared, dependency-light components in
[`src/components/ui/`](../frontend/src/components/ui), re-exported from
[`ui/index.ts`](../frontend/src/components/ui/index.ts). This layer depends only on
React, `lib/motion`, and the stylesheets — never on `features/`.

| Component | File | Notes |
| --- | --- | --- |
| `GlassPanel` | [`GlassPanel.tsx`](../frontend/src/components/ui/GlassPanel.tsx) | `.glass` surface; optional `glow` adds a violet halo for the one focal panel. |
| `NeonButton` | [`NeonButton.tsx`](../frontend/src/components/ui/NeonButton.tsx) | The site's only button. `primary` (violet CTA) or `ghost`. Handles `disabled`. |
| `ScoreRing` | [`ScoreRing.tsx`](../frontend/src/components/ui/ScoreRing.tsx) | Pure-SVG 0–100 arc. Sweeps on mount via a CSS `stroke-dashoffset` transition — no per-frame cost. Clamps input. |
| `MetricBar` | [`MetricBar.tsx`](../frontend/src/components/ui/MetricBar.tsx) | One scoring row: label, value, gradient fill. Renders `N/A` + inert grey bar when `notApplicable`. |
| `Dropzone` | [`Dropzone.tsx`](../frontend/src/components/ui/Dropzone.tsx) | Click / drag / keyboard image intake. Validates against `accept`, shows a preview, reports rejects. Depth-counts drag enter/leave so the highlight is stable over nested children. |
| `SectionHeading` | [`SectionHeading.tsx`](../frontend/src/components/ui/SectionHeading.tsx) | Accent eyebrow + `--fs-h2` display title + optional muted deck. |

All are accessible: `ScoreRing`/`MetricBar` expose `role="img"`/`role="meter"` with
`aria-label`/`aria-valuenow`, `Dropzone` is a keyboard-operable `role="button"`.

---

## 3. The shell

Composition lives in [`src/App.tsx`](../frontend/src/App.tsx). It registers the two
GSAP plugins **once** (`ScrollTrigger`, `SplitText` — all GSAP plugins are free as
of April 2025, no licence key), refreshes ScrollTrigger after fonts/async content
settle, and renders:

```text
<SmoothScroll>            ← Lenis, owns scrolling
  <Nav />                 ← fixed pill nav + live health dot
  <main>
    <Hero />              ← #hero  · WebGL background + split-text reveal
    <PoseSection />       ← #pose
    <ChatSection />       ← #chat
    <ScoreV1Section />    ← #score
    <ScoreV2Section />    ← #compare
  </main>
  <Footer />
  <div className="grain" />   ← static film-grain overlay
</SmoothScroll>
```

Section ids (`hero`, `pose`, `chat`, `score`, `compare`) are the scroll-nav
targets. Shell parts live in
[`src/components/shell/`](../frontend/src/components/shell).

### SmoothScroll (Lenis)

[`SmoothScroll.tsx`](../frontend/src/components/shell/SmoothScroll.tsx) owns page
scrolling with a single Lenis instance (`lerp: 0.1, autoRaf: false`). Instead of a
second rAF loop, **GSAP's ticker drives Lenis** (`lenis.raf(time * 1000)`) so
ScrollTrigger and Lenis stay on the exact same frame; `lagSmoothing(0)` is set while
mounted. The instance is held at module level so non-React code can scroll the page:

- `getLenis()` — the live instance or `null`.
- `scrollToSection(id)` — smooth-scrolls to an element id (1.2s), falling back to
  native `scrollIntoView` if Lenis has not mounted yet. Used by Nav, Footer, and the
  Hero scroll cue.

### Nav — the live health dot

[`Nav.tsx`](../frontend/src/components/shell/Nav.tsx) is a fixed, glass pill. Two
effects make it load-bearing:

1. **VLM health polling.** Calls `getHealth()` immediately, then every **10s**. The
   dot colour maps `HealthResponse.llm`: `ready → mint`, `loading → accent` (with a
   pinging halo), `unreachable → rose`, unknown → muted. This matters because the
   model container takes **1–3 minutes** to become healthy on a cold start.
2. **Scroll-spy.** An `IntersectionObserver` (`rootMargin: -45% 0 -45%`) highlights
   whichever section owns the middle of the viewport; the active link gets a shared
   `layoutId="nav-active-pill"` so `motion` slides the pill between links.

### Hero + WebGL background

[`Hero.tsx`](../frontend/src/components/shell/Hero.tsx) drives its animation with
`useGSAP` scoped to the section:

- **Split-text reveal.** The `SYNTH·SIGHT` wordmark is split into masked chars and
  revealed with a staggered `yPercent` tween — but only **after** the variable font
  has loaded (`document.fonts.ready`), otherwise the per-glyph metrics are measured
  against the fallback face and land wrong. The `<h1>` starts `visibility: hidden`.
- **Scroll parallax.** The hero content parallaxes out (`yPercent: -20`, fade) and
  the scroll cue fades earlier, both scrubbed by ScrollTrigger.

[`HeroBackground.tsx`](../frontend/src/components/shell/HeroBackground.tsx) is a
fullscreen fragment-shader field — three drifting radial blobs (violet, mint,
surface) over the void, warped by 4 octaves of value noise, with a vignette and a
soft bottom dissolve. It is deliberately austere on GPU:

- Exactly **one WebGL context**, `powerPreference: 'low-power'`, `antialias: false`,
  `dpr` capped at 1.5, **no postprocessing/bloom** (the pose overlay owns the only
  EffectComposer on the page).
- The render loop is hard-stopped (`frameloop="never"`) the instant the hero leaves
  the viewport (IntersectionObserver) or the tab is hidden (`visibilitychange`).
  `prefers-reduced-motion` still renders one frame (`frameloop="demand"`) but does
  not animate. Frame delta is clamped so a tab-restore does not teleport the noise.

### Footer

[`Footer.tsx`](../frontend/src/components/shell/Footer.tsx) — wordmark, the "Built by
Claude Code · Everything runs on localhost" line, a stack-badge row
(`Qwen3-VL-8B`, `MediaPipe`, `Three.js`), and the same section links.

---

## 4. Pose feature

Directory: [`src/features/pose/`](../frontend/src/features/pose). This is the most
intricate part of the tier. **Everything runs in the visitor's browser** via
WebGL/WASM — no frame leaves the machine for pose tracking.

### Data flow

```mermaid
flowchart TD
  cam["getUserMedia<br/>(1280×720 ideal)"] --> vid["&lt;video&gt; (mirrored, in poseStore)"]
  vid --> rvfc["requestVideoFrameCallback loop<br/>(usePoseTracker.tick)"]
  rvfc --> lm["PoseLandmarker.detectForVideo<br/>(MediaPipe tasks-vision)"]
  lm --> euro["OneEuroBank<br/>99 filters (33 lm × x/y/z)"]
  euro --> chan["module-level pose channel<br/>setLatestPose() — ~30Hz, NOT React state"]
  chan --> overlay["SkeletonOverlay<br/>(r3f useFrame reads getLatestPose)"]
  chan --> cap["capture.ts → JPEG frame"]
  chan --> sum["poseSummary.ts → English + keypoints"]
  cap --> chat["chat turn"]
  sum --> chat
  euro -.fps ~1Hz.-> store["zustand poseStore<br/>(status, fps, delegate, videoEl)"]
```

### `usePoseStore` — the two-channel state split

[`poseStore.ts`](../frontend/src/features/pose/poseStore.ts) deliberately separates
two rates:

- **Human-speed state** lives in a zustand store: `status`
  (`idle | starting | running | denied | error`), `errorMsg`, `delegate`
  (`GPU | CPU`), `fps`, and `videoEl` (the live `<video>` registered by
  `PoseSection`).
- **Frame-rate data** lives in a **plain module variable** (`latestPose`), read/written
  through `getLatestPose()` / `setLatestPose()`. Pose results arrive at ~30Hz; pushing
  them through React state would re-render the section 30×/s. The r3f loop and the
  capture/summary helpers read this channel synchronously instead.

A `PoseFrame` holds smoothed `landmarks` (normalized to the frame, x/y in `[0,1]`,
origin top-left, y-down), `worldLandmarks` (metres, hip-centred), and a
`performance.now()` timestamp `t`.

### `usePoseTracker` — the lifecycle

[`usePoseTracker.ts`](../frontend/src/features/pose/usePoseTracker.ts) owns the
webcam stream, the `PoseLandmarker`, and the inference loop. It returns
`{ start, stop }`.

- **WASM fileset** is resolved once (`FilesetResolver.forVisionTasks('/mediapipe/wasm')`),
  memoised in a module promise. The `~10MB` fileset is delegate-independent.
- **`start()`**: guards against double-start → `getUserMedia({ video: { width/height/
  frameRate: ideal } })` (`ideal` only, never `exact`, which throws
  `OverconstrainedError` on most webcams) → attaches the stream to the store's
  `videoEl`, plays it, waits for `loadeddata` → creates the landmarker for the current
  delegate → resets filters and starts `tick()`. Camera failures are classified by
  `DOMException.name` into friendly messages (`NotAllowedError` → "Camera denied…",
  `NotReadableError` → "Camera is in use by another app…", etc.).
- **The loop (`tick`)** prefers **`requestVideoFrameCallback`** (so the skeleton is
  never a frame behind the picture), falling back to `requestAnimationFrame` where
  rVFC is absent. `detectForVideo` demands strictly-increasing timestamps, so `tick`
  monotonically bumps them. A single dropped inference (e.g. mid-delegate-swap) is
  swallowed so the loop survives. FPS is counted over a rolling ~1s window and pushed
  to the store.
- **Smoothing** — a `OneEuroBank` of **99** One-Euro filters (33 landmarks × x/y/z).
  Visibility is *not* smoothed (it is a confidence gate, not a coordinate).
- **`stop()`** tears down cleanly: stops the loop, closes the landmarker, stops all
  media tracks, nulls `srcObject`, clears the pose channel and fps, and sets status
  back to `idle`.

### GPU ↔ CPU delegate swap

The store's `delegate` toggles between two MediaPipe delegates, driven by the UI
segmented control in `PoseSection`:

| Delegate | Model | Path |
| --- | --- | --- |
| `GPU` (quality, default) | `pose_landmarker_full.task` | WebGL delegate, full model |
| `CPU` (compat) | `pose_landmarker_lite.task` | WASM delegate, lite model — frees GPU VRAM |

A `useEffect` on `delegate` **hot-swaps the landmarker in place** while the loop
keeps running: it builds the new landmarker, atomically replaces the ref, resets the
timestamp guard and filters, then closes the old one — with a `cancelled` guard so a
rapid double-toggle cannot leak an instance. The CPU path is the VRAM escape hatch
that pairs with the model's `-Variant 4b` server option.

### One-Euro filter

[`oneEuro.ts`](../frontend/src/features/pose/oneEuro.ts) is a self-contained
implementation of the Casiez/Roussel/Vogel One-Euro filter (CHI 2012): an adaptive
low-pass whose cutoff rises with signal speed — kills jitter when still, stops
lagging when moving. Spec-locked pose params: `freq 30, mincutoff 0.7, beta 0.4,
dcutoff 1.0`. The working frequency is re-derived from the actual timestamp deltas
(clamped to `[1, 240]`Hz so a stalled tab cannot blow it up). `OneEuroBank` wraps one
filter per scalar channel.

### `SkeletonOverlay` — the Three.js layer

[`SkeletonOverlay.tsx`](../frontend/src/features/pose/SkeletonOverlay.tsx) is a
transparent r3f `<Canvas>` composited over the mirrored `<video>`. It reads
`getLatestPose()` in `useFrame` (never props) and projects landmarks into stage
pixels via an **orthographic camera mapped 1:1 to container pixels** (`OrthoRig`).
It renders:

- **Bones** — one drei `<Line>` per `POSE_CONNECTION_PAIRS` entry, positions rewritten
  each frame; a bone hides when either endpoint's visibility is below `0.5`, and its
  opacity tracks confidence.
- **Joints** — a single `InstancedMesh` of 33 spheres (violet-mint, colour pushed past
  1.0 so Bloom treats them as light sources; scaled to zero when below the gate).
- **Wrist trails** — two drei `<Trail>` ribbons following invisible anchors on the
  wrists, mounted only once both anchors actually sit on the wrists (otherwise the
  first frame whips a ribbon across the stage).
- **Bloom** — one `EffectComposer` + `Bloom` (`luminanceThreshold: 1`). **This is the
  only EffectComposer on the entire page** — the VRAM budget leaves ~1.7GB beside the
  VLM, so a second bloom pass anywhere else is not affordable.

The overlay handles `object-fit: cover` cropping math, re-reads intrinsic video size
on `resize` (cameras can renegotiate resolution mid-stream), and applies **one**
mirror flip that matches the CSS `scaleX(-1)` on the `<video>`. It unmounts entirely
when the camera is off and stops rendering (`frameloop="never"`) when scrolled out of
view.

`connections.ts` defines the canonical BlazePose topology: `LANDMARK_NAMES` (33
anatomical names), `POSE_CONNECTION_PAIRS` (the bone list), `LANDMARK_INDEX`
(name→index), and `LANDMARK_COUNT`.

### Feeding the chat: `capture.ts` and `poseSummary.ts`

Both are pull-based, one-shot — invoked at chat send time, never streaming:

- **`captureFrameDataUri(maxSide = 768, quality = 0.8)`**
  ([`capture.ts`](../frontend/src/features/pose/capture.ts)) grabs the *current*
  webcam frame from the store's `videoEl`, downscales the long edge to 768px
  (`createImageBitmap` + `OffscreenCanvas`, with a `<canvas>` fallback), and returns a
  `data:image/jpeg;base64,…` URI or `null` if no live stream. 768px ≈ 590 prompt
  tokens against the VLM's 4096-token context; a full 1280×720 frame would blow the
  budget.
- **`buildPoseSummary()`**
  ([`poseSummary.ts`](../frontend/src/features/pose/poseSummary.ts)) serialises the
  latest pose (returns `null` if none, or if it is >1s stale) into named keypoints
  plus a short English posture description ("One person visible, centered. Left arm
  raised, right arm down. Standing upright, leaning right, facing the camera."). A
  joint below `0.5` visibility is treated as unobserved. **x is mirrored (`1 - x`)** so
  coordinates match the mirrored preview the user sees; `left_/right_` names stay
  anatomical. Handing the model a sentence is far more reliable than hoping it infers
  skeleton state from a JPEG, at a handful of tokens.

### PoseSection UI

[`PoseSection.tsx`](../frontend/src/features/pose/PoseSection.tsx) registers the
`<video>` into the store (via `setVideoEl`, so `capture.ts` and the overlay can reach
it without prop-drilling), renders the mirrored video + overlay, and swaps between
idle / starting / denied-error / live states. Live chrome: fps + "33 keypoints"
chips, the GPU/CPU segmented control, and a rose "Stop camera" button.

---

## 5. Chat feature

Directory: [`src/features/chat/`](../frontend/src/features/chat). A camera-aware,
SSE-streaming chat against the local VLM.

### `useChat` — transcript + streaming lifecycle

[`useChat.ts`](../frontend/src/features/chat/useChat.ts) owns the transcript, the
per-turn context capture, and the SSE stream. Key behaviours:

- **Per-turn context (captured at send time, never continuously).** When the camera
  is live and the toggles are on, one turn attaches: `image_base64` (from
  `captureFrameDataUri(768, 0.8)`) and `pose` (from `buildPoseSummary()`). Both are
  guarded in try/catch and degrade to `null`. Options `includeFrame` / `includePose`
  default to `true`; `cameraLive` mirrors `poseStore.status === 'running'`.
- **rAF-batched token flush.** Tokens arrive at 100+ tok/s. Committing each delta to
  React state would thrash the reconciler, so deltas accumulate in `bufferRef` and are
  flushed to the streaming assistant message **at most once per animation frame**.
- **History.** The hook sends the full local transcript (error bubbles and empty
  messages filtered out) as `history`; the backend trims to the last 6 turns.
- **Cancel / retry.** `cancel()` aborts the `AbortController`, which releases the SSE
  reader and stops the GPU generating for the abandoned turn; a cancelled turn keeps
  any tokens that already landed and drops the bubble if empty. `retryLast()` drops the
  failed turn (assistant error bubble + its user message) and resends the last prompt.
- **Errors.** Transport error codes (`llm_unreachable`, `llm_timeout`, `llm_error`)
  become human copy in the failed assistant bubble and surface a dismissible retry
  notice.

### SSE consumption — `streamChat` (`lib/api.ts`)

The SSE parsing lives in `streamChat` in
[`lib/api.ts`](../frontend/src/lib/api.ts), consumed by `useChat`. It `POST`s to
`/api/chat/stream` with `Accept: text/event-stream`, then hand-parses the byte stream
(`ReadableStream` reader + `TextDecoder`, line-buffered). It handles the
`sse-starlette` wire format:

```text
event: token\ndata: {"delta":"..."}\n\n
event: done\ndata: {"ok":true}\n\n
event: error\ndata: {"error":"llm_timeout|llm_unreachable|llm_error"}\n\n
: ping                                   ← comment keepalive (ping=15), ignored
```

`streamChat` **never throws** — every outcome (tokens, done, error, abort,
server-closed-mid-stream) is reported through the `{ onToken, onDone, onError }`
handlers, so callers wire it straight into UI state. A malformed token frame is
skipped rather than killing an otherwise-good stream. On finish it cancels the reader
to tear down the underlying connection.

### Chat UI

- [`ChatSection.tsx`](../frontend/src/features/chat/ChatSection.tsx) — the glass
  panel, the two context toggle chips (`send frame`, `send pose`), the warm-up/error
  notice with a Retry button, and a hint to start the camera when it is off.
- [`ChatMessages.tsx`](../frontend/src/features/chat/ChatMessages.tsx) — the scroll
  log (`role="log"`, `aria-live="polite"`), a blinking caret on the streaming message,
  suggestion chips in the empty state, an "👁 saw your camera" badge on assistant turns
  that had a frame, and sticky-follow that only auto-scrolls while the user is pinned
  to the bottom (plus a "Jump to latest" button when not).
- [`ChatInput.tsx`](../frontend/src/features/chat/ChatInput.tsx) — auto-growing
  textarea (clamped to 4 lines), Enter-to-send / Shift+Enter-for-newline (IME-safe),
  and a Send button that becomes a rose "Stop" button while streaming.

---

## 6. Score feature

Directory: [`src/features/score/`](../frontend/src/features/score). Two independent
sections plus the shared judge UI. Both push all image math to the backend and
visualise the response; see [BACKEND.md](BACKEND.md) and [RUBRIC-V2.md](RUBRIC-V2.md)
for the algorithms and weights.

### v1 — single-image scoring (`#score`)

[`ScoreV1Section.tsx`](../frontend/src/features/score/ScoreV1Section.tsx): drop one
artwork → `postScoreV1` → 12 metrics + composite. Behaviour:

- **Client-side gate** before spending a request: rejects non-images and files over
  20MB (`MAX_UPLOAD_BYTES`, mirroring the backend limit).
- **Auto-score on accept**, with a monotonic `requestIdRef` so a stale response from a
  superseded upload is dropped. Preview blob URLs are created/revoked carefully.
- [`ScoreBreakdown.tsx`](../frontend/src/features/score/ScoreBreakdown.tsx) renders
  the 12 `MetricBar`s in fixed order, grouped into **Composition** (rule_of_thirds,
  golden_ratio, balance, symmetry, simplicity, fractal_dimension) and **Color &
  Detail** (color_harmony, colorfulness, palette_entropy, sharpness, edge_density,
  local_detail), each bar carrying the backend's own `raw`, `weight`, and
  `description`. Any unrecognised metric key still renders under "Other" rather than
  vanishing. Non-applicable metrics render as inert `N/A` bars. `ScoreBreakdownSkeleton`
  is the shimmer loading state.

### v2 — comparison (`#compare`)

[`ScoreV2Section.tsx`](../frontend/src/features/score/ScoreV2Section.tsx) wraps
[`CompareView.tsx`](../frontend/src/features/score/CompareView.tsx): two dropzones
(**A = reference photo**, **B = rendition**), **auto-submitted the moment both slots
fill** → `postScoreV2` → four axes. Each axis is a `ScoreRing` with its algorithm and
raw reading:

| Axis | Algorithm label (UI) | Weight | Colour |
| --- | --- | --- | --- |
| Structure | SSIM | 0.15 | violet |
| Perceptual | LPIPS · AlexNet | 0.20 | violet |
| Semantic | CLIP ViT-B-32 | **0.40** | mint (highest weight) |
| Shape | Chamfer + Hausdorff (edge distance transform) | 0.25 | violet |

`FALLBACK_WEIGHTS` are shown only if the response omits `weights`. The weighted
composite is rendered as the big gradient number; each axis's honest caveat comes from
its `description` field.

### The AI critic — `JudgePanel`

[`JudgePanel.tsx`](../frontend/src/features/score/JudgePanel.tsx) is shared by both
sections. The critic is **opt-in** — the user clicks "Ask the AI critic", which calls
`postJudgeV1(file, result)` / `postJudgeV2(reference, rendition, result)`, sending the
image(s) **plus the metric table** so the VLM argues with the numbers rather than
guessing.

- **~10s spinner + in-flight guard.** The judge round-trips through an 8B VLM; the UI
  shows `JudgePendingPanel` ("The critic is looking…", ~10s / ~10–15s for v2) and a
  `judgeInFlightRef` blocks concurrent requests. The "Ask" button is disabled while
  pending.
- **What it renders.** A blended-composite `ScoreRing`, the five rubric dimensions as
  0–5 dot scales, a confidence dot scale, the holistic `critique` as a blockquote, and
  — collapsed one click away — `metric_commentary` ("How it argued with the
  instruments"). The panel notes that the model never emits the displayed number: it
  scores five dimensions 0–5 and **the backend does the arithmetic** (blending the
  metric composite with the LLM composite).
- **Honest limitation** (state this in any user-facing writeup): the coupling between
  metrics and the critique is **mechanical and bidirectional** — most LLM dimensions
  are Python-clamped to metric-derived anchors and the final score is a fixed blend of
  metric and LLM composites, so *the math drives the AI critique*. The judge does not
  independently "catch" bad art; it is only as trustworthy as the metric table it is
  fed. See [RUBRIC-V2.md](RUBRIC-V2.md) and [BACKEND.md](BACKEND.md) for the exact
  blend weight and anchor logic.
- `JudgeErrorPanel` distinguishes a warming-up VLM (`503`/unreachable) from a genuine
  JSON-parse failure (the backend already retried once internally).

---

## 7. The `lib/api.ts` contract

[`lib/api.ts`](../frontend/src/lib/api.ts) is the **single** client for the backend.
Every request path is relative to `'/api'` — **no absolute origins, ever** — which is
what lets the same file work unchanged in both modes:

- **demo**: `http://localhost:8000` — FastAPI serves the built bundle same-origin.
- **dev**: `http://localhost:5173` — Vite proxies `/api` → `:8000` (see
  [`vite.config.ts`](../frontend/vite.config.ts)).

> Always browse via `localhost` / `127.0.0.1`. A LAN IP is an *insecure context* and
> `getUserMedia` (the webcam) silently dies. Vite uses `strictPort: true` on 5173 so a
> silent fallback to another port can never desync the proxy assumption.

Every TypeScript interface here mirrors a Pydantic model in `backend/app/schemas.py`.
The helpers:

| Function | Method · path | Request | Response type |
| --- | --- | --- | --- |
| `getHealth()` | `GET /api/health` | — | `HealthResponse` (`{ status, llm }`) |
| `streamChat(req, handlers, signal?)` | `POST /api/chat/stream` (SSE) | `ChatStreamRequest` | via `{ onToken, onDone, onError }` |
| `postScoreV1(image)` | `POST /api/score/v1` | multipart `image` | `ScoreV1Response` |
| `postJudgeV1(image, metrics)` | `POST /api/judge/v1` | multipart `image` + `metrics` (JSON) | `JudgeV1Response` |
| `postScoreV2(reference, rendition)` | `POST /api/score/v2` | multipart `reference`, `rendition` | `ScoreV2Response` |
| `postJudgeV2(reference, rendition, metrics)` | `POST /api/judge/v2` | multipart pair + `metrics` (JSON) | `JudgeV2Response` |

Notes that matter when working against this file:

- **Never set `Content-Type` on `FormData`** — the browser must add the multipart
  boundary itself. `postForm` relies on this.
- FastAPI errors (`{"detail": …}`, including pydantic validation arrays) are unpacked
  into a human string by `serverDetail`.
- Aborts are treated as a user action (the Stop button), not a failure.
- `ChatStreamRequest.image_base64` is a full data URI already downscaled to 768px;
  `pose` is the `PosePayload` (`{ landmarks, summary }`).

---

## 8. Build and serve

### Two run modes

- **Demo (one command).** [`start.ps1`](../start.ps1) preflights Docker + GPU, ensures
  weights, runs `docker compose up -d --build --wait`, and opens
  `http://localhost:8000`. FastAPI serves the built bundle same-origin under `/`.
- **Dev.** `docker compose up -d llm`, then local `uvicorn` (:8000) + `vite` (:5173);
  Vite proxies `/api` to the backend.

### How the bundle is built and baked into the backend image

The build is a two-stage Docker build
([`docker/backend.Dockerfile`](../docker/backend.Dockerfile)), context = repo root:

1. **`frontend-build` (node:22-alpine).** `npm ci` (falling back to `npm install` if a
   Windows-generated lockfile is missing a linux-musl rollup/esbuild binary) → **runs
   `node scripts/vendor-mediapipe.mjs`** → `npm run build` (`tsc -b && vite build`) →
   `/build/dist`.
2. **`runtime` (python:3.12-slim).** Copies `--from=frontend-build /build/dist` →
   `/app/static`, and sets `FRONTEND_DIST=/app/static`. FastAPI serves that directory
   same-origin.

`vite.config.ts` sets `outDir: 'dist'`, disables sourcemaps (halving the layer for no
demo value), and raises `chunkSizeWarningLimit` to 1600 because three + r3f + drei +
postprocessing legitimately exceed the 500kB default.

### The `vendor-mediapipe.mjs` asset step

[`frontend/scripts/vendor-mediapipe.mjs`](../frontend/scripts/vendor-mediapipe.mjs)
(also `npm run vendor`) populates `frontend/public/mediapipe`, which Vite copies
verbatim into `dist`:

```text
public/mediapipe/wasm/*                     ← node_modules/@mediapipe/tasks-vision/wasm
public/mediapipe/pose_landmarker_full.task  ← GPU delegate (~9.4MB)
public/mediapipe/pose_landmarker_lite.task  ← CPU delegate (~5.8MB)
```

Vendoring makes pose tracking **offline-capable and same-origin**: without it,
`FilesetResolver` defaults to a jsDelivr CDN, so the demo would need internet, be at
the mercy of CDN CORS headers, and stall on a cold cache in front of an audience. The
script pins expected byte sizes to catch a truncated or substituted asset early, and
wipes the wasm dir first so a stale runtime cannot mix with a new one. Output is
gitignored (~15MB of regenerable binary). It is zero-dependency Node ESM (Node ≥
20.19). If pose fails to load with a "run `npm run vendor`" message, this step did not
run.

### `tsconfig.json` notes

`tsc -b` is a **type-check gate** for `vite build` (`noEmit: true`; Vite emits).
`skipLibCheck` is on (three/drei/postprocessing ship huge `.d.ts` graphs), and
`noUnusedLocals`/`noUnusedParameters` are deliberately **off** so a stray unused
import can never fail the demo build — real type errors still do. `src/vite-env.d.ts`
also structurally declares `requestVideoFrameCallback`, which the pose tracker depends
on but TypeScript's `lib.dom` does not yet ship.

---

## 9. Tailwind v4 footgun: no dynamic class names

Tailwind v4 generates CSS by **scanning source for complete, literal class strings**.
A class assembled at runtime is never seen by the scanner and its CSS is never
emitted. This will bite you:

```tsx
// ✗ BROKEN — `bg-${color}` is never a literal string in the source
<span className={`bg-${status}`} />

// ✓ CORRECT — full literals; the scanner sees every branch (see Nav.tsx StatusDot)
const color =
  status === 'ready' ? 'bg-mint'
  : status === 'loading' ? 'bg-accent'
  : status === 'unreachable' ? 'bg-rose'
  : 'bg-muted';
<span className={color} />
```

The codebase follows this rule everywhere the class depends on state — e.g. the Nav
health dot, the pose delegate toggle, and the judge dot scales all branch to complete
literal strings. For values that are genuinely dynamic (a computed width %, an
arbitrary colour), use inline `style` or Tailwind arbitrary-value syntax with a
literal (`text-[length:var(--fs-body)]`), not an interpolated utility name. When a
new colour or size is needed, add a **token** in `theme.css` — do not hand-roll a
one-off class name.

---

## Facts worth keeping consistent across docs

- The judge blend is done **backend-side** and is a fixed metric/LLM mix; the exact
  ratio and anchor-clamp logic are authoritative in the backend, not the frontend.
  (Note: `JudgePanel.tsx` UI copy says "blended 50/50" — the authoritative blend
  weight lives in the backend/[RUBRIC-V2.md](RUBRIC-V2.md); if these disagree, trust
  the backend.)
- Health is polled every 10s; the VLM cold-start is 1–3 minutes.
- Pose runs 100% in-browser; only chat frames and score uploads reach the host GPU.
- The 768px chat frame ≈ 590 tokens against a 4096-token context.
