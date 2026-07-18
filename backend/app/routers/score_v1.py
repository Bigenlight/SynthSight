"""POST /api/score/v1 — the 12-metric deterministic art-scoring endpoint.

Six composition metrics (app.services.metrics_composition) merged with six
colour/detail metrics (app.services.metrics_color), combined into a weighted
composite over the metrics that are actually applicable to the image.
"""

from __future__ import annotations

import io

import anyio.to_thread
import cv2
import numpy as np
from fastapi import APIRouter, File, HTTPException, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError

from app.config import settings
from app.schemas import ScoreV1Response
from app.services.metrics_color import compute_color_detail_metrics
from app.services.metrics_composition import compute_composition_metrics

router = APIRouter()

# Locked weights (sum = 1.0). Composition metrics first, then colour/detail.
WEIGHTS_V1: dict[str, float] = {
    "rule_of_thirds": 0.12,
    "golden_ratio": 0.04,
    "balance": 0.09,
    "symmetry": 0.05,
    "simplicity": 0.05,
    "fractal_dimension": 0.09,
    "color_harmony": 0.08,
    "colorfulness": 0.10,
    "palette_entropy": 0.05,
    "sharpness": 0.12,
    "edge_density": 0.09,
    "local_detail": 0.12,
}

_CHUNK = 1 << 20  # 1 MiB


async def read_upload_capped(upload: UploadFile, max_bytes: int) -> bytes:
    """Read an UploadFile in chunks, aborting with 413 past `max_bytes`."""
    buffer = bytearray()
    total = 0
    while True:
        chunk = await upload.read(_CHUNK)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=(
                    f"image exceeds the {max_bytes // 1_000_000}MB upload limit"
                ),
            )
        buffer.extend(chunk)
    if total == 0:
        raise HTTPException(status_code=422, detail="empty upload")
    return bytes(buffer)


def decode_to_bgr(raw: bytes) -> np.ndarray:
    """Decode image bytes to a BGR uint8 array, honouring EXIF orientation.

    Pillow first (cv2.imdecode silently ignores EXIF, which rotates every
    phone photo sideways).
    """
    try:
        with Image.open(io.BytesIO(raw)) as img:
            img = ImageOps.exif_transpose(img)
            rgb = img.convert("RGB")
            arr = np.array(rgb)
    except (
        UnidentifiedImageError,
        OSError,
        ValueError,
        Image.DecompressionBombError,
    ) as exc:
        raise HTTPException(
            status_code=422, detail="not a decodable image"
        ) from exc
    if arr.size == 0:
        raise HTTPException(status_code=422, detail="not a decodable image")
    return cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)


def score_image(bgr: np.ndarray) -> tuple[dict[str, dict], float]:
    """Run all 12 metrics and compute the full-weight weighted composite.

    Every metric always contributes its full weight. A not-applicable metric
    contributes a neutral 50 rather than being dropped-and-renormalized (which
    let a degenerate image redistribute weight onto whatever it happened to max
    out). A featureless/degenerate frame is additionally capped at 30.
    """
    metrics: dict[str, dict] = {
        **compute_composition_metrics(bgr),
        **compute_color_detail_metrics(bgr),
    }

    weighted = 0.0
    for key, weight in WEIGHTS_V1.items():
        entry = metrics.get(key)
        if entry and entry.get("applicable"):
            contribution = float(entry["score"])
        else:
            contribution = 50.0
        weighted += contribution * weight

    composite = round(weighted, 1)

    # Degenerate cap: the composition engineer marks a featureless frame with
    # this exact description prefix on rule_of_thirds. No featureless input may
    # beat any real artwork.
    rot = metrics.get("rule_of_thirds")
    if rot and str(rot.get("description", "")).startswith(
        "featureless/degenerate image"
    ):
        composite = min(composite, 30.0)

    return metrics, composite


@router.post("/api/score/v1", response_model=ScoreV1Response)
async def score_v1(image: UploadFile = File(...)) -> ScoreV1Response:
    raw = await read_upload_capped(image, settings.MAX_UPLOAD_BYTES)
    bgr = decode_to_bgr(raw)
    # CPU-bound (OpenCV/skimage): keep the event loop free.
    metrics, composite = await anyio.to_thread.run_sync(score_image, bgr)
    return ScoreV1Response(
        metrics=metrics, composite=composite, weights=WEIGHTS_V1
    )
