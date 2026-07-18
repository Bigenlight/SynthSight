"""v2 similarity engine — photo (reference) vs drawing/render (rendition).

Four independent axes, all computed on the CPU:

    structure  (0.15)  SSIM on aligned grayscale
    perceptual (0.20)  LPIPS (AlexNet) perceptual distance, inverted
    semantic   (0.40)  CLIP ViT-B-32 embedding cosine
    shape      (0.25)  edge distance-transform Chamfer + Hausdorff on aligned edge maps

Hard rules honoured here (see docs/BUILD-SPEC.json -> spec.decisions):

* Torch stays on the CPU. Every one of the 10GB on the RTX 3080 belongs to the
  VLM container; LPIPS/CLIP must never allocate CUDA memory. We never call
  ``.cuda()``/``.to('cuda')`` and we never read torch.cuda.
* Alignment is performed **only** on Canny edge maps (centroid + RMS-spread
  affine, optionally refined with ECC MOTION_AFFINE on those same edge maps).
  Raw-pixel ECC/SIFT across the photo/drawing domain gap misaligns because the
  gradient statistics of a photograph and of a line drawing are not comparable.
* Every axis is individually try/excepted. A single axis blowing up degrades
  that axis to 0 with an error description and the composite renormalizes over
  the axes that survived — it never turns into a 500.

Executable smoke test::

    python -m app.services.similarity
"""

from __future__ import annotations

import math
import threading
from typing import Any, Dict, Optional, Tuple

import cv2
import numpy as np
from skimage.metrics import structural_similarity

__all__ = ["compute_similarity", "warmup", "WEIGHTS_V2"]

# ---------------------------------------------------------------------------
# Locked constants
# ---------------------------------------------------------------------------

WEIGHTS_V2: Dict[str, float] = {
    "structure": 0.15,
    "perceptual": 0.20,
    "semantic": 0.40,
    "shape": 0.25,
}

WORK_SIDE = 512          # canonical working size (longest side) for every axis
LPIPS_SIDE = 256         # LPIPS input square
EPS = 1e-9

# ---------------------------------------------------------------------------
# Model singletons (lazy, thread-safe, CPU-only)
# ---------------------------------------------------------------------------

_models: Dict[str, Any] = {}
_models_lock = threading.Lock()


def _load_models() -> Dict[str, Any]:
    """Create the LPIPS + CLIP singletons exactly once.

    Weights are baked into the Docker image at build time (TORCH_HOME=/opt/cache/torch,
    HF_HOME=/opt/cache/hf), so this touches the network on no normal run and costs
    ~1-3s the very first time it is called.
    """
    if "ready" in _models:
        return _models

    with _models_lock:
        if "ready" in _models:  # another thread won the race while we waited
            return _models

        # Imported lazily so that merely importing this module (which the router
        # does at app start-up) does not pay the torch import cost, and so that a
        # torch-stack problem degrades a single axis instead of killing the app.
        import lpips  # type: ignore
        import open_clip  # type: ignore
        import torch  # type: ignore

        torch.set_grad_enabled(False)
        # Keep the CPU threadpool modest: the VLM container and the browser both
        # want the machine to stay responsive while we score.
        try:
            torch.set_num_threads(max(1, min(4, torch.get_num_threads())))
        except Exception:  # pragma: no cover - purely a nicety
            pass

        lpips_model = lpips.LPIPS(net="alex")
        lpips_model.eval()

        clip_model, _, clip_preprocess = open_clip.create_model_and_transforms(
            "ViT-B-32", pretrained="laion2b_s34b_b79k"
        )
        clip_model.eval()

        _models["torch"] = torch
        _models["lpips"] = lpips_model
        _models["clip"] = clip_model
        _models["clip_preprocess"] = clip_preprocess
        _models["ready"] = True

    return _models


def warmup() -> None:
    """Idempotent model preload. Safe to call from any thread, any number of times."""
    _load_models()


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------


def _resize_long_side(bgr: np.ndarray, side: int) -> np.ndarray:
    """Resize so the longest side == ``side`` (aspect preserved)."""
    h, w = bgr.shape[:2]
    if h == 0 or w == 0:
        raise ValueError("empty image")
    longest = max(h, w)
    scale = side / float(longest)
    if abs(scale - 1.0) < 1e-6:
        return bgr.copy()
    new_w = max(1, int(round(w * scale)))
    new_h = max(1, int(round(h * scale)))
    interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_LINEAR
    return cv2.resize(bgr, (new_w, new_h), interpolation=interp)


def _auto_canny(gray: np.ndarray) -> np.ndarray:
    """Median-anchored Canny: lo = 0.67*median, hi = 1.33*median."""
    v = float(np.median(gray))
    lo = int(max(0, 0.67 * v))
    hi = int(min(255, 1.33 * v))
    if hi <= lo:
        hi = min(255, lo + 1)
    return cv2.Canny(gray, lo, hi)


def _edge_stats(edges: np.ndarray) -> Optional[Tuple[float, float, float]]:
    """Return (centroid_x, centroid_y, rms_spread) of the edge foreground, or None."""
    ys, xs = np.nonzero(edges)
    if xs.size < 2:
        return None
    cx = float(xs.mean())
    cy = float(ys.mean())
    spread = float(np.sqrt(np.mean((xs - cx) ** 2 + (ys - cy) ** 2)))
    return cx, cy, spread


def _centroid_scale_warp(
    ref_edges: np.ndarray, rend_edges: np.ndarray
) -> np.ndarray:
    """2x3 affine mapping RENDITION pixel coords -> REFERENCE pixel coords.

    Translation aligns the two edge centroids, isotropic scale matches the two
    RMS spreads (clamped to [0.5, 2] so a degenerate edge map cannot explode the
    warp). Identity when either edge map is effectively empty.
    """
    a = _edge_stats(ref_edges)
    b = _edge_stats(rend_edges)
    if a is None or b is None:
        return np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]], dtype=np.float32)

    cx_ref, cy_ref, spread_ref = a
    cx_rend, cy_rend, spread_rend = b

    scale = spread_ref / max(spread_rend, EPS)
    scale = float(np.clip(scale, 0.5, 2.0))
    if not math.isfinite(scale) or scale <= 0.0:
        scale = 1.0

    return np.array(
        [
            [scale, 0.0, cx_ref - scale * cx_rend],
            [0.0, scale, cy_ref - scale * cy_rend],
        ],
        dtype=np.float32,
    )


def _refine_with_ecc(
    ref_edges: np.ndarray, rend_edges: np.ndarray, inv_warp: np.ndarray
) -> np.ndarray:
    """Optionally refine the REFERENCE->RENDITION warp with ECC on the edge maps.

    ``cv2.findTransformECC`` estimates the transform that maps *template* coords
    into *input* coords, which is exactly the ref->rend direction we hand it.
    ECC on binary edge maps frequently fails to converge; on cv2.error we simply
    keep the centroid/scale warp.
    """
    tmpl = ref_edges.astype(np.float32) / 255.0
    inp = rend_edges.astype(np.float32) / 255.0
    warp = np.array(inv_warp, dtype=np.float32).copy()
    criteria = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 50, 1e-4)
    try:
        try:
            _cc, warp = cv2.findTransformECC(
                tmpl, inp, warp, cv2.MOTION_AFFINE, criteria, None, 5
            )
        except TypeError:
            # Older signature without the inputMask/gaussFiltSize arguments.
            _cc, warp = cv2.findTransformECC(
                tmpl, inp, warp, cv2.MOTION_AFFINE, criteria
            )
    except Exception:
        # cv2.error subclasses Exception; ECC non-convergence on sparse binary edge
        # maps is the common case and is entirely expected -- keep the centroid warp.
        return np.array(inv_warp, dtype=np.float32)

    if warp is None or not np.all(np.isfinite(warp)):
        return np.array(inv_warp, dtype=np.float32)
    return warp.astype(np.float32)


def _bgr_to_pil(bgr: np.ndarray):
    from PIL import Image  # local import: Pillow is only needed for the CLIP path

    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    return Image.fromarray(rgb)


def _axis(raw: float, score: float, description: str) -> Dict[str, Any]:
    score = float(np.clip(score, 0.0, 100.0))
    if not math.isfinite(score):
        score = 0.0
    raw_f = float(raw)
    if not math.isfinite(raw_f):
        raw_f = 0.0
    return {
        "raw": round(raw_f, 6),
        "score": round(score, 1),
        "description": description,
    }


def _failed_axis(exc: BaseException, what: str) -> Dict[str, Any]:
    return {
        "raw": 0.0,
        "score": 0.0,
        "description": f"{what} failed: {type(exc).__name__} — axis excluded, "
        "composite renormalized over the surviving axes",
    }


# ---------------------------------------------------------------------------
# Axes
# ---------------------------------------------------------------------------


def _axis_structure(ref_gray: np.ndarray, aligned_gray: np.ndarray) -> Dict[str, Any]:
    ssim = float(
        structural_similarity(
            ref_gray,
            aligned_gray,
            data_range=255,
            gaussian_weights=True,
        )
    )
    return _axis(
        ssim,
        100.0 * max(0.0, ssim),
        "SSIM on aligned grayscale — penalizes valid stylistic simplification; "
        "weighted lowest",
    )


def _axis_perceptual(ref_bgr512: np.ndarray, aligned_bgr: np.ndarray) -> Dict[str, Any]:
    m = _load_models()
    torch = m["torch"]

    def to_tensor(bgr: np.ndarray):
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        rgb = cv2.resize(rgb, (LPIPS_SIDE, LPIPS_SIDE), interpolation=cv2.INTER_AREA)
        arr = rgb.astype(np.float32) / 255.0
        arr = arr * 2.0 - 1.0  # LPIPS expects [-1, 1]
        t = torch.from_numpy(arr).permute(2, 0, 1).unsqueeze(0).contiguous()
        return t

    with torch.no_grad():
        d = float(m["lpips"](to_tensor(ref_bgr512), to_tensor(aligned_bgr)).item())

    return _axis(
        d,
        100.0 * max(0.0, 1.0 - d / 0.8),
        "LPIPS (AlexNet) perceptual distance, inverted — sensitive to color-only "
        "differences a viewer would forgive",
    )


def _axis_semantic(ref_bgr: np.ndarray, rend_bgr: np.ndarray) -> Dict[str, Any]:
    """CLIP cosine on the UNALIGNED originals — alignment would only add artifacts
    to an axis that is deliberately geometry-agnostic."""
    m = _load_models()
    torch = m["torch"]
    preprocess = m["clip_preprocess"]
    model = m["clip"]

    a = preprocess(_bgr_to_pil(ref_bgr)).unsqueeze(0)
    b = preprocess(_bgr_to_pil(rend_bgr)).unsqueeze(0)

    with torch.no_grad():
        fa = model.encode_image(a).float()
        fb = model.encode_image(b).float()
        fa = fa / fa.norm(dim=-1, keepdim=True).clamp_min(EPS)
        fb = fb / fb.norm(dim=-1, keepdim=True).clamp_min(EPS)
        cos = float((fa @ fb.T).item())

    score = 100.0 * float(np.clip((cos - 0.55) / 0.40, 0.0, 1.0))
    return _axis(
        cos,
        score,
        "CLIP ViT-B-32 embedding cosine — does the drawing depict the same subject, "
        "robust to style",
    )


def _axis_shape(
    ref_edges: np.ndarray, aligned_edges: np.ndarray, diag: float
) -> Dict[str, Any]:
    """Silhouette match via edge distance transforms — exact and deterministic.

    The distance transform of the *inverted* edge map gives, at every pixel, the
    Euclidean distance to the nearest edge. Sampling it at the OTHER map's edge
    pixels yields the exact directed distances, so the symmetric Hausdorff is the
    max of the two directed maxima and the Chamfer term is the mean of the two
    directed means — no contour extraction, no point subsampling, no RNG.
    """
    if np.count_nonzero(ref_edges) == 0 or np.count_nonzero(aligned_edges) == 0:
        return _axis(
            0.0,
            0.0,
            "silhouette match via edge distance transforms — no edge pixels in one "
            "of the images to measure a distance against",
        )

    dt_ref = cv2.distanceTransform(cv2.bitwise_not(ref_edges), cv2.DIST_L2, 3)
    dt_rend = cv2.distanceTransform(cv2.bitwise_not(aligned_edges), cv2.DIST_L2, 3)

    d_ab = dt_rend[ref_edges > 0]      # ref -> rendition nearest-edge distances
    d_ba = dt_ref[aligned_edges > 0]   # rendition -> ref nearest-edge distances

    chamfer = 0.5 * (float(d_ab.mean()) + float(d_ba.mean()))   # robust mean
    hausdorff = max(float(d_ab.max()), float(d_ba.max()))       # exact sym. Hausdorff

    c_norm = chamfer / max(diag, EPS)
    h_norm = hausdorff / max(diag, EPS)
    chamfer_score = 100.0 * max(0.0, 1.0 - c_norm / 0.05)   # mean offset 5% of diag -> 0
    hausdorff_score = 100.0 * max(0.0, 1.0 - 4.0 * h_norm)  # preserves old Hausdorff scale
    score = 0.6 * chamfer_score + 0.4 * hausdorff_score

    return _axis(
        c_norm,
        score,
        "silhouette match via edge distance transforms — mean (Chamfer) and "
        "worst-case (Hausdorff) distance between aligned edge maps, exact and "
        "deterministic",
    )


# ---------------------------------------------------------------------------
# Public entry point
# ---------------------------------------------------------------------------


def compute_similarity(ref_bgr: np.ndarray, rend_bgr: np.ndarray) -> Dict[str, Any]:
    """Score how faithfully ``rend_bgr`` (drawing/render) reproduces ``ref_bgr`` (photo).

    Returns ``{'axes': {name: {'raw','score','description'}}, 'composite': float,
    'weights': WEIGHTS_V2}``. Never raises for image-content reasons: a failing
    axis is reported at score 0 and dropped from the composite's weighted mean.
    """
    axes: Dict[str, Dict[str, Any]] = {}
    failed: set = set()

    # (0) canonical working size --------------------------------------------------
    ref512 = _resize_long_side(ref_bgr, WORK_SIDE)
    rend512 = _resize_long_side(rend_bgr, WORK_SIDE)
    h_ref, w_ref = ref512.shape[:2]
    diag = math.sqrt(float(w_ref) ** 2 + float(h_ref) ** 2)

    ref_gray = cv2.cvtColor(ref512, cv2.COLOR_BGR2GRAY)
    rend_gray = cv2.cvtColor(rend512, cv2.COLOR_BGR2GRAY)

    # (1) alignment — EDGE MAPS ONLY ----------------------------------------------
    ref_edges = _auto_canny(ref_gray)
    rend_edges = _auto_canny(rend_gray)

    try:
        fwd = _centroid_scale_warp(ref_edges, rend_edges)  # rend coords -> ref coords
        inv = cv2.invertAffineTransform(fwd).astype(np.float32)  # ref -> rend
        inv = _refine_with_ecc(ref_edges, rend_edges, inv)
        flags = cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP
        aligned_bgr = cv2.warpAffine(
            rend512, inv, (w_ref, h_ref), flags=flags, borderMode=cv2.BORDER_REPLICATE
        )
        aligned_gray = cv2.warpAffine(
            rend_gray, inv, (w_ref, h_ref), flags=flags, borderMode=cv2.BORDER_REPLICATE
        )
        # The aligned edge map is re-derived from the aligned GRAY, never by warping
        # the binary edge map: resampling a 1px-thin Canny ring shatters it into
        # disconnected fragments, which collapses the largest external contour to a
        # shard and sends the Hu moments to garbage (measured: hu[0] 0.159 -> 94.8).
        aligned_edges = _auto_canny(aligned_gray)
    except Exception:
        # Alignment is a best-effort stage; fall back to a plain resize into the
        # reference frame so the axes below still have something coherent to chew on.
        aligned_bgr = cv2.resize(rend512, (w_ref, h_ref), interpolation=cv2.INTER_AREA)
        aligned_gray = cv2.cvtColor(aligned_bgr, cv2.COLOR_BGR2GRAY)
        aligned_edges = _auto_canny(aligned_gray)

    # (2) structure ---------------------------------------------------------------
    try:
        axes["structure"] = _axis_structure(ref_gray, aligned_gray)
    except Exception as exc:
        axes["structure"] = _failed_axis(exc, "SSIM structure axis")
        failed.add("structure")

    # (3) perceptual --------------------------------------------------------------
    try:
        axes["perceptual"] = _axis_perceptual(ref512, aligned_bgr)
    except Exception as exc:
        axes["perceptual"] = _failed_axis(exc, "LPIPS perceptual axis")
        failed.add("perceptual")

    # (4) semantic ----------------------------------------------------------------
    try:
        axes["semantic"] = _axis_semantic(ref_bgr, rend_bgr)
    except Exception as exc:
        axes["semantic"] = _failed_axis(exc, "CLIP semantic axis")
        failed.add("semantic")

    # (5) shape -------------------------------------------------------------------
    try:
        axes["shape"] = _axis_shape(ref_edges, aligned_edges, diag)
    except Exception as exc:
        axes["shape"] = _failed_axis(exc, "shape axis")
        failed.add("shape")

    # (6) composite over the surviving axes ---------------------------------------
    total_w = sum(w for k, w in WEIGHTS_V2.items() if k not in failed)
    if total_w <= EPS:
        composite = 0.0
    else:
        composite = (
            sum(axes[k]["score"] * w for k, w in WEIGHTS_V2.items() if k not in failed)
            / total_w
        )

    return {
        "axes": axes,
        "composite": round(float(composite), 1),
        "weights": dict(WEIGHTS_V2),
    }


# ---------------------------------------------------------------------------
# Smoke test
# ---------------------------------------------------------------------------


def _synthetic_photo(size: int = 512) -> np.ndarray:
    """A 'photographic' circle: soft radial gradient subject on a shaded backdrop.

    The backdrop stays well below the subject's rim brightness at every row, so the
    silhouette is genuinely detectable all the way round — otherwise the fixture,
    not the engine, is what fails the shape/structure assertion below.
    """
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    cx = cy = size / 2.0
    r = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
    radius = size * 0.3

    backdrop = 30.0 + 40.0 * (yy / size)          # 30 -> 70, always dark
    subject = 255.0 - 90.0 * np.clip(r / radius, 0.0, 1.0)  # 255 core -> 165 rim
    mask = np.clip((radius - r) / 3.0 + 0.5, 0.0, 1.0)  # anti-aliased disc
    lum = backdrop * (1.0 - mask) + subject * mask

    bgr = np.stack(
        [lum * 0.75, lum * 0.85, lum], axis=-1
    )  # a warm, photo-ish cast (BGR)
    rng = np.random.default_rng(7)
    bgr = bgr + rng.normal(0.0, 2.0, bgr.shape)  # sensor noise
    return np.clip(bgr, 0, 255).astype(np.uint8)


def _synthetic_drawing(size: int = 512) -> np.ndarray:
    """A 'line drawing' of the same circle: white paper, black outline, no shading."""
    img = np.full((size, size, 3), 250, dtype=np.uint8)
    cv2.circle(
        img,
        (size // 2, size // 2),
        int(size * 0.3),
        (20, 20, 20),
        thickness=3,
        lineType=cv2.LINE_AA,
    )
    return img


def _main() -> None:
    import json
    import time

    # ASCII-only console output: this module is also run by hand in dev mode on the
    # Windows host, whose console codec (cp949/cp1252) cannot encode em-dashes.
    # The axis descriptions keep their em-dashes -- they go out as JSON, not stdout.
    print("similarity.py smoke test - CPU only\n" + "=" * 60)

    t0 = time.time()
    warmup()
    print(f"[warmup] LPIPS + CLIP loaded in {time.time() - t0:.2f}s")

    photo = _synthetic_photo()
    drawing = _synthetic_drawing()

    # --- case 1: photo vs line drawing of the same circle ---------------------
    t0 = time.time()
    res = compute_similarity(photo, drawing)
    print(f"\n[case 1] photo circle vs drawn circle  ({time.time() - t0:.2f}s)")
    print(json.dumps(res, indent=2))

    shape_s = res["axes"]["shape"]["score"]
    struct_s = res["axes"]["structure"]["score"]
    assert shape_s > struct_s, (
        f"expected shape ({shape_s}) > structure ({struct_s}): the silhouette matches "
        "even though SSIM is destroyed by the domain gap"
    )
    print(f"  OK  shape {shape_s} > structure {struct_s}")

    for name in ("structure", "perceptual", "semantic", "shape"):
        ax = res["axes"][name]
        assert 0.0 <= ax["score"] <= 100.0, f"{name} score out of range"
        assert math.isfinite(ax["raw"]), f"{name} raw not finite"
        assert "failed:" not in ax["description"], f"{name} degraded: {ax['description']}"
    assert 0.0 <= res["composite"] <= 100.0
    assert abs(sum(res["weights"].values()) - 1.0) < 1e-9
    print("  OK  all four axes healthy, composite in range, weights sum to 1.0")

    # --- case 2: identical images must score near-perfect ---------------------
    t0 = time.time()
    same = compute_similarity(photo, photo.copy())
    print(f"\n[case 2] identical images  ({time.time() - t0:.2f}s)")
    print(json.dumps(same, indent=2))
    same_shape = same["axes"]["shape"]["score"]
    assert same_shape == 100.0, (
        f"identical images must give an EXACT shape score of 100.0 (DT distances "
        f"are all zero, no RNG), got {same_shape}"
    )
    assert same["composite"] > 95.0, (
        f"identical images must score > 95, got {same['composite']}"
    )
    print(f"  OK  shape {same_shape} == 100.0 exactly, composite {same['composite']} > 95")

    # --- case 3: degenerate input (solid color, zero edges) must not crash ----
    flat_a = np.full((300, 400, 3), 128, dtype=np.uint8)
    flat_b = np.full((256, 256, 3), 130, dtype=np.uint8)
    deg = compute_similarity(flat_a, flat_b)
    print("\n[case 3] solid-color images (no edges at all)")
    print(json.dumps(deg["axes"]["shape"], indent=2))
    assert math.isfinite(deg["composite"])
    assert deg["axes"]["shape"]["score"] == 0.0
    print("  OK  no crash, no NaN, shape correctly reports no dominant contour")

    print("\n" + "=" * 60 + "\nALL SMOKE CHECKS PASSED")


if __name__ == "__main__":
    _main()
