"""Thin async client for the local llama.cpp server (Qwen3-VL-8B-Instruct).

The upstream exposes an OpenAI-compatible ``POST /v1/chat/completions`` endpoint.
Images are always passed as base64 ``data:`` URIs inside nested content parts
(``{"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,..."}}``) --
llama.cpp's mtmd path does not fetch remote URLs.

This module is the ONLY place in the backend that talks to the VLM. Everything
else (chat router, judge router) goes through ``stream_chat`` / ``complete_chat``.
"""

from __future__ import annotations

import base64
import io
import json
import logging
from typing import Any, AsyncIterator, Optional

import httpx
from PIL import Image

from app.config import settings

logger = logging.getLogger(__name__)

# The llama.cpp server ignores "model" but the OpenAI schema wants it present.
MODEL_NAME = "qwen3-vl-8b"

_TIMEOUT = httpx.Timeout(connect=10.0, read=300.0, write=30.0, pool=10.0)

_client: Optional[httpx.AsyncClient] = None


class LlmUnavailableError(Exception):
    """Raised when the VLM container is unreachable, still loading, or timed out."""


def _get_client() -> httpx.AsyncClient:
    """Lazily create the shared AsyncClient bound to the current event loop."""
    global _client
    if _client is None or _client.is_closed:
        _client = httpx.AsyncClient(
            base_url=str(settings.LLM_BASE_URL).rstrip("/"),
            timeout=_TIMEOUT,
            limits=httpx.Limits(max_connections=8, max_keepalive_connections=4),
        )
    return _client


async def aclose() -> None:
    """Close the shared client (used on application shutdown, if wired)."""
    global _client
    if _client is not None and not _client.is_closed:
        await _client.aclose()
    _client = None


# --------------------------------------------------------------------------- #
# Message part helpers
# --------------------------------------------------------------------------- #


def text_part(text: str) -> dict:
    """An OpenAI-style text content part."""
    return {"type": "text", "text": text}


def image_part(data_uri: str) -> dict:
    """An OpenAI-style image content part. ``data_uri`` must be a base64 data URI."""
    return {"type": "image_url", "image_url": {"url": data_uri}}


def data_uri_from_bytes(raw: bytes, max_side: int = 768, quality: int = 85) -> str:
    """Decode arbitrary image bytes, downscale to ``max_side``, return a JPEG data URI.

    EXIF orientation is applied before resizing so phone photos are not sideways.
    """
    with Image.open(io.BytesIO(raw)) as im:
        try:
            from PIL import ImageOps

            im = ImageOps.exif_transpose(im)
        except Exception:  # pragma: no cover - EXIF is best-effort
            pass
        im = im.convert("RGB")
        w, h = im.size
        longest = max(w, h)
        if longest > max_side and longest > 0:
            scale = max_side / float(longest)
            new_size = (max(1, int(round(w * scale))), max(1, int(round(h * scale))))
            im = im.resize(new_size, Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=quality, optimize=True)

    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/jpeg;base64,{b64}"


# --------------------------------------------------------------------------- #
# Chat completion
# --------------------------------------------------------------------------- #


def _payload(
    messages: list[dict],
    *,
    stream: bool,
    temperature: float,
    max_tokens: int,
) -> dict[str, Any]:
    return {
        "model": MODEL_NAME,
        "messages": messages,
        "stream": stream,
        "temperature": temperature,
        "top_p": 0.9,
        "max_tokens": max_tokens,
    }


async def stream_chat(
    messages: list[dict],
    temperature: float = 0.7,
    max_tokens: int = 512,
) -> AsyncIterator[str]:
    """Stream assistant text deltas from the VLM.

    Yields plain text chunks. httpx exceptions (TimeoutException, ConnectError,
    HTTPStatusError) propagate to the caller, which maps them to SSE error events.
    Exiting the iterator early (client disconnect) closes the upstream response,
    which stops llama.cpp from burning GPU on an abandoned generation.
    """
    client = _get_client()
    payload = _payload(messages, stream=True, temperature=temperature, max_tokens=max_tokens)

    async with client.stream("POST", "/v1/chat/completions", json=payload) as resp:
        if resp.status_code >= 400:
            # Body must be read before it can be inspected on a streaming response.
            await resp.aread()
        resp.raise_for_status()

        async for line in resp.aiter_lines():
            if not line:
                continue
            line = line.strip()
            if not line or line.startswith(":"):
                continue
            if not line.startswith("data:"):
                continue
            data = line[len("data:") :].strip()
            if not data:
                continue
            if data == "[DONE]":
                break
            try:
                obj = json.loads(data)
            except json.JSONDecodeError:
                logger.warning("llm_client: undecodable SSE chunk: %r", data[:200])
                continue
            choices = obj.get("choices") or []
            if not choices:
                continue
            delta = choices[0].get("delta") or {}
            content = delta.get("content") or ""
            if content:
                yield content


async def complete_chat(
    messages: list[dict],
    temperature: float = 0.2,
    max_tokens: int = 700,
) -> tuple[str, Optional[str]]:
    """Non-streaming completion. Returns ``(assistant_text, finish_reason)``.

    ``finish_reason`` is the upstream OpenAI-style stop reason for the single
    choice ("stop", "length", ...) or ``None`` if the server omitted it. Callers
    use ``finish_reason == "length"`` to detect truncation (token runaway), which
    is a failure even when the truncated text happens to parse as JSON.

    Raises LlmUnavailableError on connect failure / timeout, and on a malformed
    or error response from the upstream.
    """
    client = _get_client()
    payload = _payload(messages, stream=False, temperature=temperature, max_tokens=max_tokens)

    try:
        resp = await client.post("/v1/chat/completions", json=payload)
        resp.raise_for_status()
        obj = resp.json()
    except httpx.TimeoutException as exc:
        raise LlmUnavailableError(f"VLM timed out: {exc}") from exc
    except httpx.ConnectError as exc:
        raise LlmUnavailableError(f"VLM unreachable at {settings.LLM_BASE_URL}: {exc}") from exc
    except httpx.HTTPStatusError as exc:
        body = exc.response.text[:500] if exc.response is not None else ""
        raise LlmUnavailableError(
            f"VLM returned HTTP {exc.response.status_code}: {body}"
        ) from exc
    except httpx.HTTPError as exc:
        raise LlmUnavailableError(f"VLM transport error: {exc}") from exc

    try:
        choice = obj["choices"][0]
        content = choice["message"]["content"] or ""
        finish_reason = choice.get("finish_reason")
        return content, finish_reason
    except (KeyError, IndexError, TypeError) as exc:
        raise LlmUnavailableError(f"VLM returned an unexpected payload: {obj!r}"[:500]) from exc
