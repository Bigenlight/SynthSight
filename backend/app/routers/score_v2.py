"""POST /api/score/v2 — reference (photo) vs rendition (drawing) similarity.

Multipart with two file fields: ``reference`` and ``rendition``.

Upload discipline (locked in spec.decisions):
* 20MB chunked-read cap per file -> 413 (never buffer an unbounded upload).
* Pillow decode + ImageOps.exif_transpose FIRST, then hand numpy BGR to OpenCV —
  cv2.imdecode ignores EXIF orientation, which silently rotates phone photos and
  destroys every geometric axis.
* Undecodable bytes -> 422.
* The scoring itself is CPU-bound (SSIM + LPIPS + CLIP + Hausdorff), so it runs
  in the anyio worker thread rather than blocking the event loop that is also
  proxying SSE chat tokens from the VLM.
"""

from __future__ import annotations

import io

import anyio.to_thread
import cv2
import numpy as np
from fastapi import APIRouter, File, HTTPException, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError

from app.config import settings
from app.schemas import ScoreV2Response
from app.services.similarity import compute_similarity

router = APIRouter(prefix="/api", tags=["score"])

CHUNK_SIZE = 1024 * 1024  # 1MB


async def _read_capped(upload: UploadFile, field: str) -> bytes:
    """Read an UploadFile in chunks, aborting with 413 the moment it exceeds the cap."""
    limit = settings.MAX_UPLOAD_BYTES
    buf = io.BytesIO()
    total = 0
    while True:
        chunk = await upload.read(CHUNK_SIZE)
        if not chunk:
            break
        total += len(chunk)
        if total > limit:
            raise HTTPException(
                status_code=413,
                detail=f"'{field}' exceeds the {limit // 1_000_000}MB upload limit",
            )
        buf.write(chunk)
    if total == 0:
        raise HTTPException(status_code=422, detail=f"'{field}' is empty")
    return buf.getvalue()


def _decode_bgr(raw: bytes, field: str) -> np.ndarray:
    """Bytes -> EXIF-corrected RGB -> numpy BGR. 422 on anything undecodable."""
    try:
        with Image.open(io.BytesIO(raw)) as im:
            im = ImageOps.exif_transpose(im)
            rgb = im.convert("RGB")
            arr = np.array(rgb)
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        raise HTTPException(
            status_code=422, detail=f"'{field}' is not a decodable image"
        )
    if arr.ndim != 3 or arr.shape[0] < 2 or arr.shape[1] < 2:
        raise HTTPException(
            status_code=422, detail=f"'{field}' is not a decodable image"
        )
    return cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)


@router.post("/score/v2", response_model=ScoreV2Response)
async def score_v2(
    reference: UploadFile = File(..., description="The photo / original"),
    rendition: UploadFile = File(..., description="The drawing / render of it"),
) -> ScoreV2Response:
    ref_raw = await _read_capped(reference, "reference")
    rend_raw = await _read_capped(rendition, "rendition")

    ref_bgr = _decode_bgr(ref_raw, "reference")
    rend_bgr = _decode_bgr(rend_raw, "rendition")

    result = await anyio.to_thread.run_sync(compute_similarity, ref_bgr, rend_bgr)

    return ScoreV2Response(
        axes=result["axes"],
        composite=result["composite"],
        weights=result["weights"],
    )
