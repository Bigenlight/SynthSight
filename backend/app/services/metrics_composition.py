"""Deterministic composition metrics for art scoring v1.

Six classical composition measures computed on numpy + opencv-contrib +
scikit-image + scipy:

    rule_of_thirds, golden_ratio, balance, symmetry, simplicity, fractal_dimension

Every metric returns ``{'raw': float, 'score': float (0-100),
'description': str, 'applicable': bool}``.  Scores are comparable across
resolutions because all metrics run on a canonical 512px-long-side working
copy.  A single spectral-residual saliency map is computed once and reused by
rule_of_thirds, golden_ratio and balance.

Pure function module: no I/O, no FastAPI imports.  Callable from the
/api/score/v1 router and from the LLM judge pipeline.
"""

from __future__ import annotations

import math
from typing import Any, Callable

import cv2
import numpy as np
from scipy import stats
from skimage.metrics import structural_similarity
from skimage.segmentation import felzenszwalb

__all__ = ["compute_composition_metrics"]

EPS = 1e-9
WORK_SIDE = 512
SYMMETRY_SIDE = 128  # long side of the blurred structural map symmetry runs on

# Rule-of-thirds power-point fractions.
THIRDS_FRACTIONS: tuple[tuple[float, float], ...] = (
    (1.0 / 3.0, 1.0 / 3.0),
    (2.0 / 3.0, 1.0 / 3.0),
    (1.0 / 3.0, 2.0 / 3.0),
    (2.0 / 3.0, 2.0 / 3.0),
)

# Saliency map standard deviation below which composition targeting is
# meaningless (flat / texture / abstract images).  Retained as one of the
# four degeneracy triggers (see _is_degenerate).
SALIENCY_DEGENERATE_STD = 0.05

# Degeneracy gate thresholds.
GRAY_STD_MIN = 8.0        # near-uniform frame
RAMP_RESIDUAL_MIN = 6.0   # smooth plane / gradient ramp (no structure)
CANNY_FRACTION_MIN = 0.0005  # nothing drawn (a single subject on plain ground
# sits near ~0.001, so this must stay below that; genuinely empty frames are
# already caught by the gray.std / plane-residual triggers above)
RAMP_SIDE = 64            # long side the plane fit runs on

# Shared marker (duplicated verbatim in score_v1.py, NOT imported across
# modules).  score_v1 keys its degenerate composite cap off this exact prefix.
DEGENERATE_DESCRIPTION_PREFIX = "featureless/degenerate image"
DEGENERATE_DESCRIPTION = (
    f"{DEGENERATE_DESCRIPTION_PREFIX} — no composition to evaluate; "
    "floor score applied"
)

BOX_SIZES: tuple[int, ...] = (2, 4, 8, 16, 32, 64)

# Fractal scoring plateau, re-centred on measured real art (corpus median
# D = 1.63, 10/11 works inside [1.4, 1.8]).  Full credit inside the band; a
# straight line (D≈1.0) → 20; a space-filling texture (D=1.9) → 50.
FRACTAL_BAND = (1.4, 1.8)  # full-credit plateau
FRACTAL_LO = 0.9           # zero credit at/below
FRACTAL_HI = 2.0           # zero credit at/above


# --------------------------------------------------------------------------- #
# helpers
# --------------------------------------------------------------------------- #
def _failed(exc: BaseException) -> dict[str, Any]:
    """Uniform degraded result for a single crashed metric."""
    return {
        "raw": 0.0,
        "score": 0.0,
        "description": f"metric failed: {type(exc).__name__}",
        "applicable": False,
    }


def _safe(fn: Callable[[], dict[str, Any]]) -> dict[str, Any]:
    try:
        result = fn()
    except Exception as exc:  # noqa: BLE001 - a metric must never 500 the request
        return _failed(exc)
    # NaN/inf hygiene: a non-finite number would break JSON serialization.
    raw = float(result.get("raw", 0.0))
    score = float(result.get("score", 0.0))
    if not math.isfinite(raw):
        raw = 0.0
    if not math.isfinite(score):
        score = 0.0
        result["applicable"] = False
    result["raw"] = raw
    result["score"] = float(np.clip(score, 0.0, 100.0))
    result["applicable"] = bool(result.get("applicable", True))
    result["description"] = str(result.get("description", ""))
    return result


def _resize_long_side(img: np.ndarray, side: int) -> np.ndarray:
    h, w = img.shape[:2]
    longest = max(h, w)
    if longest == side or longest == 0:
        return img.copy()
    scale = side / float(longest)
    new_w = max(1, int(round(w * scale)))
    new_h = max(1, int(round(h * scale)))
    # INTER_AREA is the mandated (and correct) filter for shrinking; it
    # degenerates to nearest-neighbour when enlarging, so tiny inputs are
    # enlarged with INTER_LINEAR instead.
    interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_LINEAR
    return cv2.resize(img, (new_w, new_h), interpolation=interp)


def _saliency_map(bgr: np.ndarray) -> np.ndarray | None:
    """Spectral-residual static saliency, normalized to [0, 1]."""
    detector = cv2.saliency.StaticSaliencySpectralResidual_create()
    ok, raw_map = detector.computeSaliency(bgr)
    if not ok or raw_map is None:
        return None
    sal = cv2.normalize(
        raw_map.astype("float32"), None, 0.0, 1.0, cv2.NORM_MINMAX
    )
    return np.nan_to_num(sal.astype(np.float32), nan=0.0, posinf=1.0, neginf=0.0)


def _auto_canny(gray: np.ndarray) -> np.ndarray:
    v = float(np.median(gray))
    lo = int(max(0, 0.67 * v))
    hi = int(min(255, 1.33 * v))
    if hi <= lo:
        hi = min(255, lo + 1)
    return cv2.Canny(gray, lo, hi)


def _plane_residual_std(gray: np.ndarray) -> float:
    """Std of the residual after a least-squares plane fit z = ax + by + c.

    A smooth gradient ramp (which has high saliency std and sails through the
    old gate) fits a plane almost perfectly, so the residual std collapses.
    """
    small = _resize_long_side(gray, RAMP_SIDE).astype(np.float64)
    h, w = small.shape[:2]
    if h * w < 3:
        return 0.0
    yy, xx = np.mgrid[0:h, 0:w]
    design = np.column_stack(
        [xx.ravel(), yy.ravel(), np.ones(h * w, dtype=np.float64)]
    )
    z = small.ravel()
    coef, _res, _rank, _sv = np.linalg.lstsq(design, z, rcond=None)
    residual = z - design @ coef
    return float(residual.std())


def _canny_edge_fraction(gray: np.ndarray) -> float:
    edges = _auto_canny(gray)
    if edges.size == 0:
        return 0.0
    return float((edges > 0).mean())


def _is_degenerate(gray: np.ndarray, sal: np.ndarray | None) -> bool:
    """A featureless/degenerate frame — ANY of the four triggers fires.

    Unlike the old sole ``sal.std() < 0.05`` trigger, this catches the smooth
    gradient ramp (corpus-highest saliency std 0.236) via the plane-residual
    test, and near-uniform / undrawn frames via std / Canny.
    """
    if float(gray.std()) < GRAY_STD_MIN:
        return True
    if _plane_residual_std(gray) < RAMP_RESIDUAL_MIN:
        return True
    if _canny_edge_fraction(gray) < CANNY_FRACTION_MIN:
        return True
    if sal is None or float(sal.std()) < SALIENCY_DEGENERATE_STD:
        return True
    return False


def _degenerate_metrics() -> dict[str, dict[str, Any]]:
    """All six composition metrics floored at 10 but APPLICABLE.

    applicable=True is the point: the 10s now COUNT in the composite (at full
    weight, per the §3 renormalization) and drag a featureless image DOWN,
    instead of being excluded-and-renormalized upward as the old gate did.
    """
    entry = {
        "raw": 0.0,
        "score": 10.0,
        "description": DEGENERATE_DESCRIPTION,
        "applicable": True,
    }
    return {
        key: dict(entry)
        for key in (
            "rule_of_thirds",
            "golden_ratio",
            "balance",
            "symmetry",
            "simplicity",
            "fractal_dimension",
        )
    }


def _gaussian_weight(
    xx: np.ndarray, yy: np.ndarray, cx: float, cy: float, sigma: float
) -> np.ndarray:
    d2 = (xx - cx) ** 2 + (yy - cy) ** 2
    return np.exp(-d2 / (2.0 * sigma * sigma + EPS)).astype(np.float32)


def _power_point_mass(
    sal: np.ndarray, fractions: tuple[tuple[float, float], ...]
) -> float:
    """Max fraction of saliency mass captured by a Gaussian at a power point."""
    h, w = sal.shape[:2]
    sigma = 0.05 * math.sqrt(float(w) ** 2 + float(h) ** 2)
    total = float(sal.sum())
    if total <= EPS:
        return 0.0
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    best = 0.0
    for fx, fy in fractions:
        kernel = _gaussian_weight(xx, yy, fx * w, fy * h, sigma)
        mass = float((sal * kernel).sum()) / (total + EPS)
        best = max(best, mass)
    return best


def _box_count(binary: np.ndarray, box: int) -> int:
    """Number of `box`x`box` cells containing at least one set pixel."""
    h, w = binary.shape[:2]
    pad_h = (-h) % box
    pad_w = (-w) % box
    padded = np.pad(binary, ((0, pad_h), (0, pad_w)), mode="constant")
    ph, pw = padded.shape
    blocks = padded.reshape(ph // box, box, pw // box, box)
    return int(blocks.any(axis=(1, 3)).sum())


# --------------------------------------------------------------------------- #
# metrics
# --------------------------------------------------------------------------- #
def _metric_rule_of_thirds(sal: np.ndarray) -> dict[str, Any]:
    raw = _power_point_mass(sal, THIRDS_FRACTIONS)
    return {
        "raw": raw,
        "score": 100.0 * min(1.0, raw / 0.35),
        "description": (
            "saliency mass concentration at the nearest rule-of-thirds power "
            "point (spectral-residual saliency)"
        ),
        "applicable": True,
    }


def _metric_golden_ratio(sal: np.ndarray) -> dict[str, Any]:
    """Phi-LINE alignment with an explicit dead-center penalty.

    Distinct from rule_of_thirds' power-POINT mass: it measures alignment of
    salient content with the four phi division lines and subtracts credit for
    dead-center placement, so it no longer duplicates thirds (r was 0.90) nor
    rewards a centered bullseye (which used to score 35.9).
    """
    h, w = sal.shape[:2]
    total = float(sal.sum())
    if total <= EPS:
        return {
            "raw": 0.0,
            "score": 0.0,
            "description": (
                "saliency alignment with the phi division lines of the frame, "
                "penalized for dead-center placement — complements (does not "
                "duplicate) rule_of_thirds"
            ),
            "applicable": True,
        }

    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    sigma = 0.04 * float(min(w, h))
    two_sig2 = 2.0 * sigma * sigma + EPS

    raw_line = 0.0
    for pos in (0.382 * w, 0.618 * w):
        d = np.abs(xx - pos)
        weight = np.exp(-(d * d) / two_sig2)
        raw_line = max(raw_line, float((sal * weight).sum()) / (total + EPS))
    for pos in (0.382 * h, 0.618 * h):
        d = np.abs(yy - pos)
        weight = np.exp(-(d * d) / two_sig2)
        raw_line = max(raw_line, float((sal * weight).sum()) / (total + EPS))

    # Tight enough that only a genuinely dead-centre subject is penalized; a
    # subject on a phi line but at mid-height (0.12*w off the centre point) must
    # keep its phi-line credit rather than have a wide centre bell eat it.
    sigma_c = 0.05 * float(min(w, h))
    g_c = np.exp(
        -(((xx - w / 2.0) ** 2 + (yy - h / 2.0) ** 2)) / (2.0 * sigma_c * sigma_c + EPS)
    )
    center = float((sal * g_c).sum()) / (total + EPS)

    adjusted = max(0.0, raw_line - center)
    return {
        "raw": adjusted,
        "score": 100.0 * min(1.0, adjusted / 0.30),
        "description": (
            "saliency alignment with the phi division lines of the frame, "
            "penalized for dead-center placement — complements (does not "
            "duplicate) rule_of_thirds"
        ),
        "applicable": True,
    }


def _metric_balance(sal: np.ndarray) -> dict[str, Any]:
    field = sal
    h, w = field.shape[:2]
    total = float(field.sum())
    if total <= EPS:
        # Undefined mass; treat as centered.  (A truly blank frame is caught by
        # the degeneracy gate before this metric ever runs.)
        cx, cy = w / 2.0, h / 2.0
        lr = tb = 1.0
    else:
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        cx = float((field * xx).sum()) / (total + EPS)
        cy = float((field * yy).sum()) / (total + EPS)
        left = float(field[:, : w // 2].sum())
        right = float(field[:, w // 2 :].sum())
        top = float(field[: h // 2, :].sum())
        bottom = float(field[h // 2 :, :].sum())
        lr = min(left, right) / (max(left, right) + EPS)
        tb = min(top, bottom) / (max(top, bottom) + EPS)

    dx = (cx - w / 2.0) / (w / 2.0 + EPS)
    dy = (cy - h / 2.0) / (h / 2.0 + EPS)
    d = math.sqrt(dx * dx + dy * dy) / math.sqrt(2.0)
    d = min(1.0, max(0.0, d))
    raw = 0.5 * (1.0 - d) + 0.25 * lr + 0.25 * tb
    return {
        "raw": raw,
        "score": 100.0 * raw,
        "description": (
            "visual balance from the spectral-residual saliency center of mass "
            "plus left/right and top/bottom mass parity — deliberate off-centre "
            "compositions score lower by design"
        ),
        "applicable": True,
    }


def _metric_symmetry(gray: np.ndarray) -> dict[str, Any]:
    """Structural reflective symmetry — texture/grain invisible by construction.

    Blurs the luminance to annihilate grain, downsamples to a structural map,
    then combines best-of-axes mirrored-half SSIM (s_struct) with a mass-parity
    term (s_mass) that defeats the flat-vs-flat SSIM blindness that let a
    hard-left blob score 99.6.
    """
    H, W = gray.shape[:2]
    sigma_blur = 0.02 * float(max(H, W))
    blurred = cv2.GaussianBlur(gray, (0, 0), sigmaX=sigma_blur)
    G = _resize_long_side(blurred, SYMMETRY_SIDE).astype(np.float32)
    h, w = G.shape[:2]

    half_w = w // 2
    half_h = h // 2
    vertical = -1.0
    horizontal = -1.0

    if half_w >= 7 and h >= 7:
        left = G[:, :half_w]
        right = G[:, w - half_w :]
        vertical = float(
            structural_similarity(
                left, cv2.flip(right, 1), data_range=255, win_size=7
            )
        )
    if half_h >= 7 and w >= 7:
        top = G[:half_h, :]
        bottom = G[h - half_h :, :]
        horizontal = float(
            structural_similarity(
                top, cv2.flip(bottom, 0), data_range=255, win_size=7
            )
        )

    if vertical < -0.5 and horizontal < -0.5:
        return {
            "raw": 0.0,
            "score": 0.0,
            "description": "image too small for a windowed symmetry comparison",
            "applicable": False,
        }

    use_vertical = vertical >= horizontal
    s_struct = max(0.0, vertical if use_vertical else horizontal)

    # Mass parity of the winning axis on the deviation field: immune to the
    # flat-region SSIM inflation because it sums structure, not area.
    A = np.abs(G - float(G.mean()))
    if use_vertical:
        m1 = float(A[:, :half_w].sum())
        m2 = float(A[:, w - half_w :].sum())
        axis = "vertical (mirror)"
    else:
        m1 = float(A[:half_h, :].sum())
        m2 = float(A[h - half_h :, :].sum())
        axis = "horizontal"
    s_mass = 1.0 - abs(m1 - m2) / (m1 + m2 + EPS)

    raw = s_struct * s_mass
    return {
        "raw": raw,
        "score": 100.0 * raw,
        "description": (
            "reflective symmetry of the blurred luminance structure (SSIM of "
            f"mirrored halves × mass parity about the {axis} axis) — "
            "texture/grain invisible by construction"
        ),
        "applicable": True,
    }


def _metric_simplicity(rgb: np.ndarray) -> dict[str, Any]:
    rgb_float = rgb.astype(np.float64) / 255.0
    labels = felzenszwalb(rgb_float, scale=100, sigma=0.8, min_size=50)
    n_regions = int(np.unique(labels).size)
    region_term = 1.0 - min(1.0, n_regions / 40.0)

    border_labels = np.unique(
        np.concatenate(
            [
                labels[0, :].ravel(),
                labels[-1, :].ravel(),
                labels[:, 0].ravel(),
                labels[:, -1].ravel(),
            ]
        )
    )
    bg_mask = np.isin(labels, border_labels)
    bg_pixels = rgb[bg_mask]
    if bg_pixels.size == 0:
        bg_std = 0.0
    else:
        bg_std = float(np.mean(bg_pixels.astype(np.float64).std(axis=0)))
    bg_term = 1.0 - min(1.0, bg_std / 64.0)

    raw = 0.5 * (region_term + bg_term)
    return {
        "raw": raw,
        "score": 100.0 * raw,
        "description": (
            "simplicity / figure-ground isolation — descriptive, low is not bad: "
            f"{n_regions} Felzenszwalb regions and a background colour spread of "
            f"{bg_std:.1f}/255 (a busy, textured field scores low even when the "
            "work is excellent)"
        ),
        "applicable": True,
    }


def _metric_fractal_dimension(gray: np.ndarray) -> dict[str, Any]:
    edges = _auto_canny(gray)
    if int(edges.sum()) == 0:
        return {
            "raw": 0.0,
            "score": 0.0,
            "description": (
                "unstable box-counting fit — low confidence (no edges detected)"
            ),
            "applicable": False,
        }

    binary = edges > 0
    xs: list[float] = []
    ys: list[float] = []
    for box in BOX_SIZES:
        if box > min(binary.shape[:2]):
            continue
        count = _box_count(binary, box)
        xs.append(math.log(1.0 / box))
        ys.append(math.log(max(count, 1)))

    if len(xs) < 3 or float(np.std(ys)) <= EPS:
        return {
            "raw": 0.0,
            "score": 0.0,
            "description": "unstable box-counting fit — low confidence",
            "applicable": False,
        }

    fit = stats.linregress(np.asarray(xs), np.asarray(ys))
    dimension = float(fit.slope)
    r_value = float(fit.rvalue)
    r2 = r_value * r_value if math.isfinite(r_value) else 0.0

    # Asymmetric plateau anchored on measured real art (band [1.4, 1.8]).
    lo_band, hi_band = FRACTAL_BAND
    if dimension < lo_band:
        score = 100.0 * max(0.0, (dimension - FRACTAL_LO) / (lo_band - FRACTAL_LO))
    elif dimension > hi_band:
        score = 100.0 * max(0.0, (FRACTAL_HI - dimension) / (FRACTAL_HI - hi_band))
    else:
        score = 100.0

    applicable = r2 >= 0.95
    if not applicable:
        return {
            "raw": dimension,
            "score": score,
            "description": "unstable box-counting fit — low confidence",
            "applicable": False,
        }
    return {
        "raw": dimension,
        "score": score,
        "description": (
            f"Minkowski box-counting dimension of the Canny edge map (D={dimension:.2f}, "
            f"fit R²={r2:.3f}); scored against the real-art [1.4, 1.8] complexity "
            "band (corpus median D≈1.63)"
        ),
        "applicable": True,
    }


# --------------------------------------------------------------------------- #
# public API
# --------------------------------------------------------------------------- #
def compute_composition_metrics(bgr: np.ndarray) -> dict[str, dict]:
    """Compute the six composition metrics for a BGR uint8 image.

    Returns a dict keyed by rule_of_thirds, golden_ratio, balance, symmetry,
    simplicity, fractal_dimension.  Never raises: an individual metric failure
    degrades to a zero-score, not-applicable entry.
    """
    try:
        img = np.asarray(bgr)
        if img.ndim == 2:
            img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
        elif img.ndim == 3 and img.shape[2] == 4:
            img = cv2.cvtColor(img, cv2.COLOR_BGRA2BGR)
        if img.dtype != np.uint8:
            img = np.clip(img, 0, 255).astype(np.uint8)
        work = _resize_long_side(img, WORK_SIDE)
        gray = cv2.cvtColor(work, cv2.COLOR_BGR2GRAY)
        rgb = cv2.cvtColor(work, cv2.COLOR_BGR2RGB)
    except Exception as exc:  # noqa: BLE001 - unusable input, degrade everything
        return {
            key: _failed(exc)
            for key in (
                "rule_of_thirds",
                "golden_ratio",
                "balance",
                "symmetry",
                "simplicity",
                "fractal_dimension",
            )
        }

    # One saliency map, reused by three metrics.
    try:
        sal = _saliency_map(work)
    except Exception:  # noqa: BLE001 - cv2.saliency unavailable/failed
        sal = None

    # Inverted degeneracy gate: a featureless/degenerate frame is scored LOW
    # (10, applicable) — NOT excluded-and-renormalized (which inflated it).
    if _is_degenerate(gray, sal):
        return _degenerate_metrics()

    assert sal is not None  # _is_degenerate guarantees a usable map past here

    return {
        "rule_of_thirds": _safe(lambda: _metric_rule_of_thirds(sal)),
        "golden_ratio": _safe(lambda: _metric_golden_ratio(sal)),
        "balance": _safe(lambda: _metric_balance(sal)),
        "symmetry": _safe(lambda: _metric_symmetry(gray)),
        "simplicity": _safe(lambda: _metric_simplicity(rgb)),
        "fractal_dimension": _safe(lambda: _metric_fractal_dimension(gray)),
    }


# --------------------------------------------------------------------------- #
# smoke test:  python -m app.services.metrics_composition
# --------------------------------------------------------------------------- #
def _print_metrics(title: str, metrics: dict[str, dict]) -> None:
    print(f"\n=== {title} ===")
    for key, value in metrics.items():
        flag = "" if value["applicable"] else "  [N/A]"
        print(
            f"  {key:<18} raw={value['raw']:9.4f}  score={value['score']:6.2f}{flag}"
        )
        print(f"      {value['description']}")
        assert math.isfinite(value["raw"]), f"{key} raw not finite"
        assert math.isfinite(value["score"]), f"{key} score not finite"
        assert 0.0 <= value["score"] <= 100.0, f"{key} score out of range"


def _main() -> None:
    rng = np.random.default_rng(7)

    # --- degeneracy gate: blank rectangle triggers the gate (score 10, applicable) ---
    solid = np.full((600, 900, 3), 128, dtype=np.uint8)
    solid_metrics = compute_composition_metrics(solid)
    _print_metrics("solid gray 900x600 (degenerate)", solid_metrics)
    for key, value in solid_metrics.items():
        assert value["applicable"] is True, f"{key} should stay applicable when degenerate"
        assert value["score"] == 10.0, f"{key} degenerate score should be 10.0"
        assert value["description"].startswith(
            DEGENERATE_DESCRIPTION_PREFIX
        ), f"{key} must carry the degenerate marker prefix"

    # --- degeneracy gate: synthetic gradient ramp (highest saliency std) must fire ---
    ramp_1d = np.linspace(0, 255, 900, dtype=np.uint8)
    ramp = np.repeat(ramp_1d[np.newaxis, :], 600, axis=0)
    ramp = cv2.cvtColor(ramp, cv2.COLOR_GRAY2BGR)
    ramp_metrics = compute_composition_metrics(ramp)
    _print_metrics("synthetic gradient ramp (degenerate)", ramp_metrics)
    assert ramp_metrics["rule_of_thirds"]["description"].startswith(
        DEGENERATE_DESCRIPTION_PREFIX
    ), "gradient ramp must trigger the degeneracy gate"
    assert ramp_metrics["balance"]["score"] == 10.0, "ramp balance must be floored at 10"

    # --- symmetry: mirror-symmetric square + invisible zero-mean grain stays high ---
    square = np.full((512, 512), 128, dtype=np.uint8)
    cv2.rectangle(square, (150, 150), (361, 361), 200, -1)
    grain = (rng.standard_normal((512, 512)) * 3.0).astype(np.float32)
    square_grain = np.clip(square.astype(np.float32) + grain, 0, 255).astype(np.uint8)
    square_grain = cv2.cvtColor(square_grain, cv2.COLOR_GRAY2BGR)
    sg_metrics = compute_composition_metrics(square_grain)
    _print_metrics("symmetric square + zero-mean grain", sg_metrics)
    assert (
        sg_metrics["symmetry"]["score"] >= 85.0
    ), "symmetric square + grain must score >= 85 (grain must be invisible)"

    # --- symmetry: a blob shoved into a corner (maximally asymmetric) scores low ---
    blob = np.full((512, 512, 3), 30, dtype=np.uint8)
    cv2.circle(blob, (110, 110), 110, (220, 220, 220), -1)
    blob_metrics = compute_composition_metrics(blob)
    _print_metrics("hard-corner asymmetric blob", blob_metrics)
    assert (
        blob_metrics["symmetry"]["score"] <= 40.0
    ), "maximally asymmetric blob must score <= 40 on symmetry"

    # --- symmetry: mirrored noise still beats plain noise ---
    mirror = rng.integers(0, 256, size=(400, 200, 3), dtype=np.uint8)
    mirrored = np.concatenate([mirror, cv2.flip(mirror, 1)], axis=1)
    mirror_metrics = compute_composition_metrics(mirrored)
    _print_metrics("mirror-symmetric noise", mirror_metrics)
    noise = rng.integers(0, 256, size=(480, 640, 3), dtype=np.uint8)
    noise_metrics = compute_composition_metrics(noise)
    _print_metrics("uniform random noise", noise_metrics)
    assert (
        mirror_metrics["symmetry"]["score"] > noise_metrics["symmetry"]["score"]
    ), "mirrored image should out-score random noise on symmetry"

    # --- golden_ratio: a bright subject on a phi line beats a dead-center bullseye ---
    phi_line = np.full((512, 512, 3), 18, dtype=np.uint8)
    cv2.circle(phi_line, (int(0.382 * 512), 256), 40, (240, 230, 220), -1)
    phi_metrics = compute_composition_metrics(phi_line)
    _print_metrics("subject on a phi line", phi_metrics)
    center = np.full((512, 512, 3), 18, dtype=np.uint8)
    cv2.circle(center, (256, 256), 40, (240, 230, 220), -1)
    center_metrics = compute_composition_metrics(center)
    _print_metrics("dead-center bullseye", center_metrics)
    assert (
        center_metrics["golden_ratio"]["score"] <= 15.0
    ), "dead-center bullseye golden_ratio must score <= 15"
    assert (
        phi_metrics["golden_ratio"]["score"] >= 60.0
    ), "phi-line subject golden_ratio must score >= 60"

    # --- fractal plateau anchor values ---
    def _fractal_score(d: float) -> float:
        lo_band, hi_band = FRACTAL_BAND
        if d < lo_band:
            return 100.0 * max(0.0, (d - FRACTAL_LO) / (lo_band - FRACTAL_LO))
        if d > hi_band:
            return 100.0 * max(0.0, (FRACTAL_HI - d) / (FRACTAL_HI - hi_band))
        return 100.0

    assert abs(_fractal_score(1.63) - 100.0) < 1e-6, "D=1.63 must plateau at 100"
    assert abs(_fractal_score(1.0) - 20.0) < 1e-6, "straight line D≈1.0 must score 20"
    assert abs(_fractal_score(1.9) - 50.0) < 1e-6, "D=1.9 must score 50"

    print("\nall composition smoke tests passed")


if __name__ == "__main__":
    _main()
