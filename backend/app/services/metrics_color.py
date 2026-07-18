"""Color and detail metrics for art scoring v1.

Six deterministic, CPU-only measures computed with numpy / OpenCV / scikit-image:

    color_harmony    Matsuda-Cohen-Or hue-template fit (i/V/L/I/Y)
    colorfulness     Hasler-Susstrunk colourfulness metric
    palette_entropy  Shannon entropy of a saturation-weighted hue histogram
    sharpness        Variance of the Laplacian (log-compressed)
    edge_density     Auto-Canny edge-pixel fraction
    local_detail     Mean local Shannon entropy over a disk(5) neighbourhood

Public surface is exactly one function::

    compute_color_detail_metrics(bgr) -> dict[str, dict]

keyed by the six metric names above, each value shaped
``{'raw': float, 'score': float (0-100), 'description': str, 'applicable': bool}``.

This module is a pure function library: no I/O, no FastAPI, no global mutable
state beyond immutable precomputed lookup tables. It is imported by
``app/routers/score_v1.py`` and by the LLM judge pipeline.
"""

from __future__ import annotations

import math
import sys
from typing import Dict, List, Sequence, Tuple

import cv2
import numpy as np
from skimage.filters.rank import entropy as rank_entropy
from skimage.morphology import disk
from skimage.util import img_as_ubyte

__all__ = ["compute_color_detail_metrics"]

# --------------------------------------------------------------------------- #
# Constants
# --------------------------------------------------------------------------- #

EPS = 1e-9

#: Canonical working resolution. Every metric except `sharpness` runs here so
#: that scores are comparable between a 400px thumbnail and a 6000px scan.
WORK_LONG_SIDE = 512

#: Sharpness needs real pixels; a 512px downscale destroys exactly the
#: high-frequency content the Laplacian is measuring.
SHARPNESS_LONG_SIDE = 1024

#: Below this mean saturation the hue channel is numerical noise: the hue of a
#: near-grey pixel is dominated by sensor/quantisation error, so any hue-based
#: metric would be measuring noise rather than the artist's colour choices.
MONOCHROME_SAT_THRESHOLD = 0.08

#: Matsuda harmonic hue templates, as lists of (center_offset_deg, width_deg).
#: Offsets are relative to the template's rotation alpha; widths are the full
#: angular extent of the sector.
#:
#: NOTE (RUBRIC-V2 §1): the wide templates T (180deg) and X (2 x 93.6 = 187.2deg,
#: 52% of the wheel) were DELETED. They covered essentially any real palette, so
#: the best-fit energy was ~0 for everything and the metric had a structural floor
#: of 88.5 (a solid blue rectangle scored 100 > Vermeer 99.9). The template set is
#: now exactly {i, V, L, I, Y} with sector definitions unchanged.
HUE_TEMPLATES: Dict[str, List[Tuple[float, float]]] = {
    "i": [(0.0, 18.0)],
    "V": [(0.0, 93.6)],
    "L": [(0.0, 18.0), (90.0, 93.6)],
    "I": [(0.0, 18.0), (180.0, 18.0)],
    "Y": [(0.0, 93.6), (180.0, 18.0)],
}

#: Human-readable names used in the harmony description (and therefore in the
#: judge prompt, which is why they are spelled out rather than bare letters).
TEMPLATE_NAMES: Dict[str, str] = {
    "i": "i (single narrow hue)",
    "V": "V (single wide hue)",
    "L": "L (dominant hue + orthogonal accent)",
    "I": "I (two narrow complementary hues)",
    "Y": "Y (wide hue + narrow complement)",
}

#: RETIRED (RUBRIC-V2 §1): the old normaliser was `E_worst = sum(H) * 90`, which
#: — together with the now-deleted wide templates — floored color_harmony at 88.5
#: and made it a near-constant offset instead of a discriminative signal. It is
#: replaced by the flat-histogram normaliser (see C_FLAT below): `e_worst =
#: total * C_FLAT`. MAX_MISMATCH_DEG is no longer part of the formula and is kept
#: only so nothing that references the name breaks; do NOT reintroduce it.
MAX_MISMATCH_DEG = 90.0  # unused; retained for name compatibility only

#: Single-hue gate (RUBRIC-V2 §1): if >= 90% of the S*V-weighted hue mass falls
#: inside any 18deg-wide circular window, the palette is effectively one hue and
#: "harmony between hues" is undefined. Mirrors the mean_sat monochrome gate:
#: returns score 50.0 / applicable=False (the composite counts N/A as neutral 50
#: at full weight, so this can never inflate a solid colour to 100).
SINGLE_HUE_WINDOW_DEG = 18
SINGLE_HUE_MASS_FRACTION = 0.90

#: Rotation step for the template fit. 2 degrees == 180 rotations per template.
ROTATION_STEP_DEG = 2


def _circular_distance_profile(sectors: Sequence[Tuple[float, float]]) -> np.ndarray:
    """Angular distance from each of 360 hue bins to the nearest sector edge.

    Returns a float64 array of shape (360,) where entry ``theta`` is 0 if the
    hue ``theta`` falls inside any sector, else the circular angular distance
    (degrees) to the closest sector boundary. Computed for rotation alpha = 0;
    the profile for any other alpha is ``np.roll(profile, alpha)`` because
    ``d_alpha(theta) == d_0(theta - alpha)``.
    """
    thetas = np.arange(360, dtype=np.float64)
    best = np.full(360, np.inf, dtype=np.float64)
    for offset, width in sectors:
        # Signed circular difference in (-180, 180].
        delta = np.abs(((thetas - offset + 180.0) % 360.0) - 180.0)
        # Inside the sector -> 0; outside -> distance past the nearest edge.
        dist = np.maximum(0.0, delta - width / 2.0)
        best = np.minimum(best, dist)
    return best


#: Precomputed once at import: {template letter: (360,) distance profile}.
_TEMPLATE_PROFILES: Dict[str, np.ndarray] = {
    name: _circular_distance_profile(sectors) for name, sectors in HUE_TEMPLATES.items()
}

#: Flat-histogram normaliser (RUBRIC-V2 §1). For a FLAT hue histogram (uniform
#: mass on every bin — the maximally clashing palette), the best-fit energy per
#: unit of hue mass equals the mean of the best template's distance profile,
#: minimised over templates. For the reduced set {i, V, L, I, Y} this is template
#: Y (mean ~= 21.4deg), the widest remaining coverage. `e_worst = total * C_FLAT`
#: therefore rescales the old dead [88.5, 100] band onto ~[0, 100]: a flat /
#: clashing distribution -> raw ~= 0, a clean complementary split -> raw ~= 1.
C_FLAT: float = min(float(p.mean()) for p in _TEMPLATE_PROFILES.values())


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def _resize_long_side(img: np.ndarray, long_side: int, allow_upscale: bool = False) -> np.ndarray:
    """Resize so the longest side equals `long_side`, preserving aspect ratio.

    Uses INTER_AREA (the correct kernel for downscaling). When the image is
    already smaller than `long_side` it is returned untouched unless
    `allow_upscale` is set — upscaling invents detail, which would corrupt the
    very quantities these metrics measure.
    """
    h, w = img.shape[:2]
    if h == 0 or w == 0:
        raise ValueError("empty image")
    current = max(h, w)
    if current == long_side:
        return img
    if current < long_side and not allow_upscale:
        return img
    scale = long_side / float(current)
    new_w = max(1, int(round(w * scale)))
    new_h = max(1, int(round(h * scale)))
    interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_LINEAR
    return cv2.resize(img, (new_w, new_h), interpolation=interp)


def _auto_canny(gray: np.ndarray) -> np.ndarray:
    """Median-anchored Canny: lo = 0.67*median, hi = 1.33*median."""
    v = float(np.median(gray))
    lo = int(max(0, 0.67 * v))
    hi = int(min(255, 1.33 * v))
    if hi <= lo:
        hi = min(255, lo + 1)
    return cv2.Canny(gray, lo, hi)


def _failed(exc: BaseException) -> Dict[str, object]:
    """Uniform degraded result for a single metric that raised."""
    return {
        "raw": 0.0,
        "score": 0.0,
        "description": f"metric failed: {type(exc).__name__}",
        "applicable": False,
    }


def _finite(value: float, fallback: float = 0.0) -> float:
    """Collapse NaN/inf to a safe finite value (solid-colour images produce both)."""
    v = float(value)
    if not math.isfinite(v):
        return fallback
    return v


# --------------------------------------------------------------------------- #
# Metric 1 — color harmony (Matsuda / Cohen-Or hue templates)
# --------------------------------------------------------------------------- #


def _color_harmony(hue_deg: np.ndarray, sat: np.ndarray, val: np.ndarray) -> Dict[str, object]:
    """Best-fit Matsuda harmonic hue template.

    A 360-bin hue histogram is weighted per-pixel by (S/255)*(V/255) so that
    vivid, well-lit pixels dominate and dark or washed-out pixels — whose hue is
    perceptually irrelevant — barely register. Each of the seven templates is
    swept through every 2-degree rotation; the fit energy is

        E(T, alpha) = sum_theta H(theta) * d_T,alpha(theta)

    where d is the angular distance from hue theta to the nearest sector of the
    rotated template (0 inside a sector). The best (lowest-energy) template wins.
    """
    mean_sat = float(np.mean(sat)) / 255.0
    if mean_sat < MONOCHROME_SAT_THRESHOLD:
        return {
            "raw": 0.0,
            "score": 50.0,
            "description": "near-monochrome — hue harmony not applicable",
            "applicable": False,
        }

    weights = (sat.astype(np.float64) / 255.0) * (val.astype(np.float64) / 255.0)
    hist = np.bincount(hue_deg.ravel(), weights=weights.ravel(), minlength=360).astype(np.float64)

    total = float(hist.sum())
    if total < EPS:
        return {
            "raw": 0.0,
            "score": 50.0,
            "description": "near-monochrome — hue harmony not applicable",
            "applicable": False,
        }

    # --- Single-hue gate (RUBRIC-V2 §1) --------------------------------------
    # A solid / near-single-hue palette has no "relationship between hues" to
    # judge; without this, a rotation-swept template still fits it perfectly and
    # scores 100 (the solid-blue-beats-Vermeer bug). Compute the maximum S*V-
    # weighted hue mass inside any 18deg-wide circular window as a wrap-around
    # rolling sum: convolve the 360-bin histogram with a 19-tap box (18deg span,
    # inclusive of both edge bins) using 'wrap' mode so the window is circular.
    box = np.ones(SINGLE_HUE_WINDOW_DEG + 1, dtype=np.float64)
    pad = SINGLE_HUE_WINDOW_DEG  # >= kernel length, guarantees full wrap context
    padded = np.concatenate([hist[-pad:], hist, hist[:pad]])
    window_sums = np.convolve(padded, box, mode="same")[pad : pad + 360]
    max_window_mass = float(window_sums.max())
    window_fraction = max_window_mass / max(total, EPS)
    if window_fraction >= SINGLE_HUE_MASS_FRACTION:
        return {
            "raw": round(_finite(window_fraction, 0.0), 4),
            "score": 50.0,
            "description": "single-hue palette — hue harmony between hues is undefined",
            "applicable": False,
        }

    # Flat-histogram normaliser (RUBRIC-V2 §1): the best-fit energy of the SAME
    # reduced template set against a maximally clashing (flat) hue histogram.
    e_worst = total * C_FLAT

    best_energy = math.inf
    best_template = "i"
    best_alpha = 0
    for name, profile in _TEMPLATE_PROFILES.items():
        for alpha in range(0, 360, ROTATION_STEP_DEG):
            # d_alpha(theta) = d_0(theta - alpha)  =>  np.roll(profile, alpha).
            energy = float(np.dot(hist, np.roll(profile, alpha)))
            if energy < best_energy:
                best_energy = energy
                best_template = name
                best_alpha = alpha

    raw = 1.0 - best_energy / max(e_worst, EPS)
    raw = _finite(raw, 0.0)
    score = 100.0 * float(np.clip(raw, 0.0, 1.0))
    return {
        "raw": round(raw, 4),
        "score": round(score, 1),
        "description": (
            f"best-fit Matsuda hue-wheel template (i/V/L/I/Y) energy, normalised "
            f"against a flat (maximally clashing) hue histogram — template "
            f"{TEMPLATE_NAMES[best_template]} at {best_alpha}deg fits best; measures "
            f"hue relationships only, so it is blind to a deliberately clashing "
            f"palette used for shock value."
        ),
        "applicable": True,
    }


# --------------------------------------------------------------------------- #
# Metric 2 — colorfulness (Hasler & Susstrunk 2003)
# --------------------------------------------------------------------------- #


def _colorfulness(bgr: np.ndarray) -> Dict[str, object]:
    """Hasler-Susstrunk colourfulness on opponent channels.

        rg = R - G
        yb = 0.5*(R + G) - B
        C  = sqrt(std(rg)^2 + std(yb)^2) + 0.3 * sqrt(mean(rg)^2 + mean(yb)^2)

    Mapped to 0-100 by a logistic centred at C = 40 (the "moderately colourful"
    rung of the original perceptual scale) with a 15-unit slope.
    """
    b = bgr[:, :, 0].astype(np.float64)
    g = bgr[:, :, 1].astype(np.float64)
    r = bgr[:, :, 2].astype(np.float64)

    rg = r - g
    yb = 0.5 * (r + g) - b

    std_root = math.sqrt(float(rg.std()) ** 2 + float(yb.std()) ** 2)
    mean_root = math.sqrt(float(rg.mean()) ** 2 + float(yb.mean()) ** 2)
    c = std_root + 0.3 * mean_root
    c = _finite(c, 0.0)

    # Logistic, written to avoid exp() overflow at extreme C.
    z = (c - 40.0) / 15.0
    if z >= 0:
        score = 100.0 / (1.0 + math.exp(-z))
    else:
        e = math.exp(z)
        score = 100.0 * e / (1.0 + e)

    return {
        "raw": round(c, 4),
        "score": round(score, 1),
        "description": (
            "Hasler-Susstrunk colourfulness on the rg/yb opponent channels — "
            "rewards chromatic variety and saturation, but a restrained, "
            "intentionally muted palette scores low without being worse art."
        ),
        "applicable": True,
    }


# --------------------------------------------------------------------------- #
# Metric 3 — palette entropy
# --------------------------------------------------------------------------- #


def _palette_entropy(hue_deg: np.ndarray, sat: np.ndarray) -> Dict[str, object]:
    """Shannon entropy of a 36-bin (10-degree) saturation-weighted hue histogram.

    Normalised by log2(36), the entropy of a perfectly flat hue distribution.
    """
    mean_sat = float(np.mean(sat)) / 255.0
    if mean_sat < MONOCHROME_SAT_THRESHOLD:
        return {
            "raw": 0.0,
            "score": 50.0,
            "description": "near-monochrome — hue distribution not applicable",
            "applicable": False,
        }

    weights = sat.astype(np.float64) / 255.0
    bins = (hue_deg // 10).astype(np.int64)
    hist = np.bincount(bins.ravel(), weights=weights.ravel(), minlength=36).astype(np.float64)

    total = float(hist.sum())
    if total < EPS:
        return {
            "raw": 0.0,
            "score": 50.0,
            "description": "near-monochrome — hue distribution not applicable",
            "applicable": False,
        }

    p = hist / total
    nz = p[p > 0.0]  # 0*log2(0) := 0
    raw = float(-np.sum(nz * np.log2(nz)))
    raw = _finite(raw, 0.0)
    score = 100.0 * raw / math.log2(36.0)

    return {
        "raw": round(raw, 4),
        "score": round(float(np.clip(score, 0.0, 100.0)), 1),
        "description": (
            "Shannon entropy of a 36-bin saturation-weighted hue histogram "
            f"(max {math.log2(36.0):.2f} bits) — measures palette breadth, not "
            "palette taste: a chaotic rainbow scores the same as a rich one."
        ),
        "applicable": True,
    }


# --------------------------------------------------------------------------- #
# Metric 4 — sharpness
# --------------------------------------------------------------------------- #


def _sharpness(bgr_original: np.ndarray) -> Dict[str, object]:
    """Variance of the Laplacian on a 1024-long-side copy of the ORIGINAL.

    Log-compressed: L ~ 10 -> ~32, L ~ 100 -> ~61, L ~ 1000 -> ~91.
    """
    work = _resize_long_side(bgr_original, SHARPNESS_LONG_SIDE)
    gray = cv2.cvtColor(work, cv2.COLOR_BGR2GRAY)
    lap_var = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    lap_var = max(0.0, _finite(lap_var, 0.0))

    score = 100.0 * min(1.0, math.log10(lap_var + 1.0) / 3.3)

    return {
        "raw": round(lap_var, 4),
        "score": round(score, 1),
        "description": (
            "variance of the Laplacian at 1024px (log-compressed) — "
            "low sharpness may be intentional softness, atmospheric haze or "
            "shallow depth of field rather than a mistake; see AI critic."
        ),
        "applicable": True,
    }


# --------------------------------------------------------------------------- #
# Metric 5 — edge density
# --------------------------------------------------------------------------- #


def _edge_density(gray: np.ndarray) -> Dict[str, object]:
    """Fraction of pixels that survive an auto-Canny edge detector.

    Saturates at 0.15 — an image where 15% of pixels are edges is already dense.
    """
    edges = _auto_canny(gray)
    raw = float(edges.mean()) / 255.0
    raw = _finite(raw, 0.0)
    score = 100.0 * min(1.0, raw / 0.15)

    return {
        "raw": round(raw, 4),
        "score": round(score, 1),
        "description": (
            "Canny edge-pixel fraction (median-anchored thresholds) — "
            "can be inflated by JPEG noise, film grain or canvas texture, "
            "which read as edges without carrying any drawn structure."
        ),
        "applicable": True,
    }


# --------------------------------------------------------------------------- #
# Metric 6 — local detail
# --------------------------------------------------------------------------- #


def _local_detail(gray: np.ndarray) -> Dict[str, object]:
    """Mean local Shannon entropy over a disk(5) neighbourhood.

    A disk(5) footprint covers ~81 pixels, so the information ceiling is
    log2(81) ~ 6.34 bits; 6.5 is used as the saturation point.
    """
    ent = rank_entropy(img_as_ubyte(gray), footprint=disk(5))
    raw = _finite(float(ent.mean()), 0.0)
    score = 100.0 * min(1.0, max(0.0, raw) / 6.5)

    return {
        "raw": round(raw, 4),
        "score": round(score, 1),
        "description": (
            "mean local Shannon entropy in a disk(5) neighbourhood — "
            "measures how much fine texture fills the frame; it cannot tell "
            "rendered detail from sensor noise, and rewards busy over resolved."
        ),
        "applicable": True,
    }


# --------------------------------------------------------------------------- #
# Public entry point
# --------------------------------------------------------------------------- #


def compute_color_detail_metrics(bgr: "np.ndarray") -> Dict[str, dict]:
    """Compute the six colour/detail metrics for a BGR uint8 image.

    Args:
        bgr: HxWx3 uint8 array in OpenCV BGR order (as produced by the router's
            PIL decode -> RGB -> cv2.cvtColor(..., COLOR_RGB2BGR) path).

    Returns:
        A dict with EXACTLY the keys ``color_harmony``, ``colorfulness``,
        ``palette_entropy``, ``sharpness``, ``edge_density``, ``local_detail``,
        each mapping to ``{'raw', 'score', 'description', 'applicable'}``.

    Never raises: each metric is individually guarded, and a metric that fails
    degrades to score 0 / applicable False rather than taking down the request.
    """
    results: Dict[str, dict] = {}

    # --- shared preprocessing, itself guarded so a malformed array degrades
    #     all six metrics rather than raising out of the service layer. -------
    try:
        img = np.asarray(bgr)
        if img.ndim == 2:
            img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
        elif img.ndim == 3 and img.shape[2] == 4:
            img = cv2.cvtColor(img, cv2.COLOR_BGRA2BGR)
        if img.ndim != 3 or img.shape[2] != 3:
            raise ValueError(f"expected HxWx3 BGR image, got shape {img.shape}")
        if img.dtype != np.uint8:
            img = np.clip(img, 0, 255).astype(np.uint8)
        img = np.ascontiguousarray(img)

        work = _resize_long_side(img, WORK_LONG_SIDE)
        gray = cv2.cvtColor(work, cv2.COLOR_BGR2GRAY)
        hsv = cv2.cvtColor(work, cv2.COLOR_BGR2HSV)
        # OpenCV packs hue into [0,180) for uint8; *2 restores degrees [0,360).
        hue_deg = (hsv[:, :, 0].astype(np.int32) * 2) % 360
        sat = hsv[:, :, 1]
        val = hsv[:, :, 2]
    except Exception as exc:  # noqa: BLE001 - degrade, never 500
        return {
            key: _failed(exc)
            for key in (
                "color_harmony",
                "colorfulness",
                "palette_entropy",
                "sharpness",
                "edge_density",
                "local_detail",
            )
        }

    try:
        results["color_harmony"] = _color_harmony(hue_deg, sat, val)
    except Exception as exc:  # noqa: BLE001
        results["color_harmony"] = _failed(exc)

    try:
        results["colorfulness"] = _colorfulness(work)
    except Exception as exc:  # noqa: BLE001
        results["colorfulness"] = _failed(exc)

    try:
        results["palette_entropy"] = _palette_entropy(hue_deg, sat)
    except Exception as exc:  # noqa: BLE001
        results["palette_entropy"] = _failed(exc)

    try:
        results["sharpness"] = _sharpness(img)
    except Exception as exc:  # noqa: BLE001
        results["sharpness"] = _failed(exc)

    try:
        results["edge_density"] = _edge_density(gray)
    except Exception as exc:  # noqa: BLE001
        results["edge_density"] = _failed(exc)

    try:
        results["local_detail"] = _local_detail(gray)
    except Exception as exc:  # noqa: BLE001
        results["local_detail"] = _failed(exc)

    return results


# --------------------------------------------------------------------------- #
# Smoke test:  python -m app.services.metrics_color
# --------------------------------------------------------------------------- #


def _print_block(title: str, res: Dict[str, dict]) -> None:
    print(f"\n=== {title} ===")
    for key in (
        "color_harmony",
        "colorfulness",
        "palette_entropy",
        "sharpness",
        "edge_density",
        "local_detail",
    ):
        m = res[key]
        flag = "" if m["applicable"] else "  [N/A]"
        print(f"  {key:<16} raw={m['raw']:>12.4f}  score={m['score']:>6.1f}{flag}")
        print(f"                   {m['description']}")


def _main() -> None:
    # Descriptions contain em-dashes; a legacy Windows console (cp949/cp1252)
    # would raise UnicodeEncodeError while printing them. Docker's stdout is
    # already UTF-8, so this only matters when smoke-testing on the host.
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001 - best effort; never block the smoke test
        pass

    failures: List[str] = []

    def check(cond: bool, msg: str) -> None:
        if cond:
            print(f"  PASS  {msg}")
        else:
            print(f"  FAIL  {msg}")
            failures.append(msg)

    # ---- fixtures (computed up front so cross-image checks can compare) ---- #
    grey = np.full((600, 800, 3), 128, dtype=np.uint8)
    rng = np.random.default_rng(1234)
    noise = rng.integers(0, 256, size=(600, 800, 3), dtype=np.uint8)
    comp = np.zeros((600, 800, 3), dtype=np.uint8)
    comp[:, :400] = (0, 0, 255)  # BGR pure red   -> hue 0deg
    comp[:, 400:] = (255, 255, 0)  # BGR pure cyan -> hue 180deg
    solid = np.zeros((600, 800, 3), dtype=np.uint8)
    solid[:, :] = (255, 0, 0)  # BGR pure blue -> single saturated hue

    r_grey = compute_color_detail_metrics(grey)
    r_noise = compute_color_detail_metrics(noise)
    r_comp = compute_color_detail_metrics(comp)
    r_solid = compute_color_detail_metrics(solid)

    # ---- 1. solid grey ---------------------------------------------------- #
    _print_block("solid grey 128", r_grey)
    print("  checks:")
    check(not r_grey["color_harmony"]["applicable"], "solid grey: color_harmony N/A")
    check(r_grey["color_harmony"]["score"] == 50.0, "solid grey: color_harmony neutral 50")
    check(not r_grey["palette_entropy"]["applicable"], "solid grey: palette_entropy N/A")
    check(r_grey["sharpness"]["score"] < 1.0, "solid grey: sharpness ~= 0")
    check(r_grey["edge_density"]["raw"] == 0.0, "solid grey: no edges")
    check(r_grey["local_detail"]["raw"] < 0.01, "solid grey: local_detail ~= 0")
    check(
        all(
            m["description"] and not m["description"].startswith("metric failed")
            for m in r_grey.values()
        ),
        "solid grey: no metric raised",
    )
    check(
        all(math.isfinite(m["raw"]) and math.isfinite(m["score"]) for m in r_grey.values()),
        "solid grey: no NaN/inf",
    )

    # ---- 2. uniform random noise ------------------------------------------ #
    _print_block("uniform RGB noise", r_noise)
    print("  checks:")
    check(r_noise["edge_density"]["score"] > 70.0, "noise: edge_density high")
    check(r_noise["sharpness"]["score"] > 80.0, "noise: sharpness high")
    check(r_noise["local_detail"]["score"] > 70.0, "noise: local_detail high")
    check(r_noise["color_harmony"]["applicable"], "noise: color_harmony applicable")
    # RUBRIC-V2 §1: a flat (maximally clashing) hue histogram must now score LOW.
    # The flat-histogram normaliser (e_worst = total * C_FLAT) puts uniform noise
    # at raw ~= 0, and it must rank strictly below a genuinely harmonic palette.
    check(
        r_noise["color_harmony"]["score"] <= 15.0,
        "noise: color_harmony low (<= 15) under the flat-histogram normaliser",
    )
    check(
        r_noise["color_harmony"]["score"] < r_comp["color_harmony"]["score"],
        "noise: color_harmony still ranks below a harmonic two-hue palette",
    )
    check(r_noise["palette_entropy"]["score"] > 90.0, "noise: palette_entropy near-max")

    # ---- 3. two complementary hues (red / cyan) --------------------------- #
    _print_block("red | cyan complementary split", r_comp)
    print("  checks:")
    check(r_comp["color_harmony"]["applicable"], "complementary: color_harmony applicable")
    check(r_comp["color_harmony"]["score"] >= 90.0, "complementary: color_harmony >= 90")
    # The winning letter is embedded in the description as "... template <L> (...".
    # Match on that exact frame: the bare letters also appear in the "(i/V/L/I/Y)"
    # menu earlier in the same string, so a naive substring test would false-pass.
    win = r_comp["color_harmony"]["description"]
    won = next((L for L in HUE_TEMPLATES if f" template {L} (" in win), "?")
    check(won == "I", f"complementary: template I wins (got template {won})")
    check(r_comp["colorfulness"]["score"] > 90.0, "complementary: colorfulness high")
    check(r_comp["edge_density"]["raw"] < 0.02, "complementary: only the seam is an edge")

    # ---- 3b. solid saturated colour (single-hue gate) --------------------- #
    _print_block("solid blue", r_solid)
    print("  checks:")
    check(
        not r_solid["color_harmony"]["applicable"],
        "solid blue: color_harmony N/A (single-hue gate)",
    )
    check(
        r_solid["color_harmony"]["score"] == 50.0,
        "solid blue: color_harmony neutral 50 (NOT 100)",
    )
    check(
        r_solid["color_harmony"]["description"].startswith("single-hue palette"),
        "solid blue: single-hue description",
    )

    # ---- 4. contract shape ------------------------------------------------ #
    print("\n=== contract ===")
    expected = {
        "color_harmony",
        "colorfulness",
        "palette_entropy",
        "sharpness",
        "edge_density",
        "local_detail",
    }
    for label, res in (("grey", r_grey), ("noise", r_noise), ("comp", r_comp), ("solid", r_solid)):
        check(set(res.keys()) == expected, f"{label}: exactly the 6 contract keys")
        check(
            all(
                set(m.keys()) == {"raw", "score", "description", "applicable"}
                and isinstance(m["raw"], float)
                and isinstance(m["score"], float)
                and isinstance(m["description"], str)
                and isinstance(m["applicable"], bool)
                and 0.0 <= m["score"] <= 100.0
                for m in res.values()
            ),
            f"{label}: every value matches MetricResult shape and 0-100 range",
        )

    # ---- 5. degenerate inputs must not raise ------------------------------ #
    print("\n=== degenerate inputs ===")
    for label, arr in (
        ("1x1 pixel", np.full((1, 1, 3), 200, dtype=np.uint8)),
        ("grayscale 2-D", np.full((64, 64), 90, dtype=np.uint8)),
        ("BGRA 4-channel", np.full((64, 64, 4), 77, dtype=np.uint8)),
        ("float64 input", np.full((64, 64, 3), 12.5, dtype=np.float64)),
        ("tall 1xN strip", np.full((1, 300, 3), 44, dtype=np.uint8)),
    ):
        try:
            res = compute_color_detail_metrics(arr)
            ok = set(res.keys()) == expected and all(
                math.isfinite(m["raw"]) and math.isfinite(m["score"]) for m in res.values()
            )
            check(ok, f"{label}: returns finite 6-key result")
        except Exception as exc:  # noqa: BLE001
            check(False, f"{label}: raised {type(exc).__name__}: {exc}")

    print("\n" + "-" * 60)
    if failures:
        print(f"{len(failures)} CHECK(S) FAILED:")
        for f in failures:
            print(f"  - {f}")
        raise SystemExit(1)
    print("ALL CHECKS PASSED")


if __name__ == "__main__":
    _main()
