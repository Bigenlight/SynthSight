"""HTTP surface for the VLM art critic.

POST /api/judge/v1  — multipart: file 'image', form string 'metrics' (ScoreV1Response JSON)
POST /api/judge/v2  — multipart: files 'reference' + 'rendition', form string 'metrics'
                      (ScoreV2Response JSON)

Failure mapping (contract):
  LLM down / timing out      -> 503 {'detail': 'llm_unavailable'}
  Model output unparseable   -> 502 {'detail': 'judge_parse_failed'}  (after one retry)
  Upload over the size cap   -> 413 {'detail': 'file too large ...'}
  Bad 'metrics' JSON / image -> 422
"""

from __future__ import annotations

import asyncio
import io
import json
import logging

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from PIL import Image
from pydantic import ValidationError

from app.config import settings
from app.schemas import JudgeV1Response, JudgeV2Response, ScoreV1Response, ScoreV2Response
from app.services.judge import JudgeParseError, judge_v1, judge_v2
from app.services.llm_client import LlmUnavailableError

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/judge", tags=["judge"])

_CHUNK = 1 << 20  # 1 MiB

# RUBRIC-V2 §5.5: llama.cpp at n_ctx=4096 cannot hold two multimodal generations
# concurrently (measured: N=2 -> 502/503). Serialize only the VLM call so that
# concurrent HTTP requests queue instead of overflowing the KV cache.
_JUDGE_SEMAPHORE = asyncio.Semaphore(1)


async def _read_capped(upload: UploadFile, field: str) -> bytes:
    """Read an UploadFile in chunks, aborting with 413 once the cap is exceeded."""
    limit = int(getattr(settings, "MAX_UPLOAD_BYTES", 20_000_000))
    buf = bytearray()
    while True:
        chunk = await upload.read(_CHUNK)
        if not chunk:
            break
        buf.extend(chunk)
        if len(buf) > limit:
            raise HTTPException(
                status_code=413,
                detail=f"'{field}' is larger than the {limit // 1_000_000}MB upload limit",
            )
    if not buf:
        raise HTTPException(status_code=422, detail=f"'{field}' is empty")
    return bytes(buf)


def _validate_image(raw: bytes, field: str) -> None:
    """Confirm the bytes decode as an image; the ORIGINAL bytes are what we forward."""
    try:
        with Image.open(io.BytesIO(raw)) as im:
            im.verify()
    except Exception as exc:  # Pillow raises a wide family of errors here
        log.info("judge: undecodable upload in field %r (%s)", field, exc)
        raise HTTPException(
            status_code=422, detail=f"'{field}' is not a decodable image"
        ) from exc


def _parse_metrics(raw: str, model: type, field: str = "metrics"):
    """Parse the 'metrics' form field into the given Pydantic response model."""
    try:
        payload = json.loads(raw)
    except (TypeError, json.JSONDecodeError) as exc:
        raise HTTPException(
            status_code=422, detail=f"'{field}' is not valid JSON"
        ) from exc
    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=422, detail=f"'{field}' must be a JSON object"
        )
    try:
        return model.model_validate(payload)
    except ValidationError as exc:
        raise HTTPException(
            status_code=422,
            detail=f"'{field}' does not match {model.__name__}: {exc.errors()[0].get('msg', 'invalid')}",
        ) from exc


def _map_llm_errors(exc: Exception) -> HTTPException:
    if isinstance(exc, LlmUnavailableError):
        log.warning("judge: LLM unavailable (%s)", exc)
        return HTTPException(status_code=503, detail="llm_unavailable")
    if isinstance(exc, JudgeParseError):
        log.error("judge: model output unparseable after retry (%s)", exc)
        return HTTPException(status_code=502, detail="judge_parse_failed")
    return HTTPException(status_code=502, detail="judge_failed")


@router.post("/v1", response_model=JudgeV1Response)
async def judge_v1_endpoint(
    image: UploadFile = File(..., description="The artwork to critique"),
    metrics: str = Form(..., description="JSON of the ScoreV1Response for this image"),
) -> JudgeV1Response:
    parsed_metrics = _parse_metrics(metrics, ScoreV1Response)
    raw = await _read_capped(image, "image")
    _validate_image(raw, "image")
    try:
        async with _JUDGE_SEMAPHORE:
            return await judge_v1(raw, parsed_metrics)
    except (LlmUnavailableError, JudgeParseError) as exc:
        raise _map_llm_errors(exc) from exc
    except HTTPException:
        raise
    except Exception as exc:
        log.exception("judge/v1 failed unexpectedly")
        raise HTTPException(status_code=502, detail="judge_failed") from exc


@router.post("/v2", response_model=JudgeV2Response)
async def judge_v2_endpoint(
    reference: UploadFile = File(..., description="The reference photo (Image A)"),
    rendition: UploadFile = File(..., description="The rendition/drawing (Image B)"),
    metrics: str = Form(..., description="JSON of the ScoreV2Response for this pair"),
) -> JudgeV2Response:
    parsed_metrics = _parse_metrics(metrics, ScoreV2Response)
    reference_bytes = await _read_capped(reference, "reference")
    _validate_image(reference_bytes, "reference")
    rendition_bytes = await _read_capped(rendition, "rendition")
    _validate_image(rendition_bytes, "rendition")
    try:
        async with _JUDGE_SEMAPHORE:
            return await judge_v2(reference_bytes, rendition_bytes, parsed_metrics)
    except (LlmUnavailableError, JudgeParseError) as exc:
        raise _map_llm_errors(exc) from exc
    except HTTPException:
        raise
    except Exception as exc:
        log.exception("judge/v2 failed unexpectedly")
        raise HTTPException(status_code=502, detail="judge_failed") from exc
