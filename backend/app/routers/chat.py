"""SSE chat proxy: browser <-> FastAPI <-> local llama.cpp VLM.

The browser never talks to the model container directly. This router assembles the
prompt (system + trimmed history + current turn with optional pose text and one
webcam frame) and streams token deltas back as Server-Sent Events.

Context discipline: llama.cpp runs with -c 4096 and each 768px frame costs roughly
590 prompt tokens, so history is trimmed to the last 6 messages and images are only
ever attached to the CURRENT turn -- never re-sent from history.
"""

from __future__ import annotations

import json
import logging
import math
from typing import Any, AsyncIterator

import httpx
from fastapi import APIRouter, HTTPException, Request
from sse_starlette.sse import EventSourceResponse

from app.config import settings
from app.schemas import ChatStreamRequest, PosePayload
from app.services.llm_client import (
    LlmUnavailableError,
    image_part,
    stream_chat,
    text_part,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/chat", tags=["chat"])

SYSTEM_PROMPT = (
    "You are SYNTH·SIGHT, the resident intelligence of a local AI showcase running "
    "entirely on the user's own GPU. You can genuinely see: when a webcam frame is "
    "attached, describe and reason about what is actually visible. When live "
    "pose-tracking data is attached, treat it as reliable measurements of the user's "
    "body position and weave it naturally into your answers. Be sharp, warm, and a "
    "little playful. Keep answers concise (2-6 sentences) unless asked for depth. "
    "Never pretend to see something when no frame was provided."
)

# Only these joints are worth the tokens; the face/hand/foot detail is noise for the VLM.
POSE_JOINTS: tuple[str, ...] = (
    "nose",
    "left_shoulder",
    "right_shoulder",
    "left_elbow",
    "right_elbow",
    "left_wrist",
    "right_wrist",
    "left_hip",
    "right_hip",
)

HISTORY_LIMIT = 6
MAX_MESSAGE_CHARS = 4000

_VALID_ROLES = ("user", "assistant")


def _pose_block(pose: PosePayload) -> str:
    """Render the pose payload as a compact text block (far cheaper than pixels)."""
    by_name: dict[str, dict[str, Any]] = {}
    for lm in pose.landmarks or []:
        if not isinstance(lm, dict):
            continue
        name = lm.get("name")
        if isinstance(name, str):
            by_name[name] = lm

    joints: list[str] = []
    for name in POSE_JOINTS:
        lm = by_name.get(name)
        if lm is None:
            continue
        try:
            x = float(lm.get("x", 0.0))
            y = float(lm.get("y", 0.0))
        except (TypeError, ValueError):
            continue
        # float('nan')/float('inf') parse successfully -- never hand those to the model.
        if not (math.isfinite(x) and math.isfinite(y)):
            continue
        joints.append(f"{name}=({round(x, 2):.2f},{round(y, 2):.2f})")

    summary = (pose.summary or "").strip() or "No posture summary available."
    block = "LIVE POSE DATA (from browser-side MediaPipe tracking):\n" + summary
    if joints:
        block += (
            "\nKey joints (x,y normalized, mirrored to user's view): "
            + ", ".join(joints)
        )
    return block


def _build_messages(req: ChatStreamRequest) -> list[dict]:
    messages: list[dict] = [{"role": "system", "content": SYSTEM_PROMPT}]

    # History: last N turns only, plain strings, no images ever re-sent.
    history = list(req.history or [])[-HISTORY_LIMIT:]
    for msg in history:
        role = msg.role if msg.role in _VALID_ROLES else "user"
        content = (msg.content or "").strip()
        if not content:
            continue
        messages.append({"role": role, "content": content})

    text = req.message.strip()
    if req.pose is not None:
        text = f"{_pose_block(req.pose)}\n\n{text}"

    parts: list[dict] = [text_part(text)]
    if req.image_base64:
        parts.append(image_part(req.image_base64))

    messages.append({"role": "user", "content": parts})
    return messages


def _validate(req: ChatStreamRequest) -> None:
    if not req.message or not req.message.strip():
        raise HTTPException(status_code=422, detail="message must not be empty")
    if len(req.message) > MAX_MESSAGE_CHARS:
        raise HTTPException(
            status_code=422,
            detail=f"message too long (max {MAX_MESSAGE_CHARS} characters)",
        )
    if req.image_base64 is not None and not req.image_base64.startswith("data:image"):
        raise HTTPException(
            status_code=422,
            detail="image_base64 must be a base64 data URI beginning with 'data:image'",
        )


def _event(name: str, payload: dict) -> dict:
    return {"event": name, "data": json.dumps(payload, ensure_ascii=False)}


@router.post("/stream")
async def chat_stream(req: ChatStreamRequest, request: Request) -> EventSourceResponse:
    """Stream a VLM turn as SSE: 'token' events, then 'done' (or 'error')."""
    _validate(req)
    messages = _build_messages(req)

    async def gen() -> AsyncIterator[dict]:
        try:
            async for delta in stream_chat(messages, temperature=0.7, max_tokens=512):
                if await request.is_disconnected():
                    # Leaving the loop exits stream_chat's `async with client.stream`,
                    # which closes the upstream connection and stops the generation.
                    logger.info("chat: client disconnected, aborting upstream stream")
                    return
                yield _event("token", {"delta": delta})
            yield _event("done", {"ok": True})
        except httpx.TimeoutException:
            logger.warning("chat: VLM timed out at %s", settings.LLM_BASE_URL)
            yield _event("error", {"error": "llm_timeout"})
        except (httpx.ConnectError, LlmUnavailableError):
            logger.warning("chat: VLM unreachable at %s", settings.LLM_BASE_URL)
            yield _event("error", {"error": "llm_unreachable"})
        except Exception:
            logger.exception("chat: unexpected failure while streaming from the VLM")
            yield _event("error", {"error": "llm_error"})

    return EventSourceResponse(
        gen(),
        ping=15,
        headers={"X-Accel-Buffering": "no", "Cache-Control": "no-cache"},
    )
