"""Application settings.

Deliberately dependency-free: plain ``os.environ`` reads into a frozen
dataclass. pydantic-settings is not installed and must not be added — this
module is imported by every router and by the parallel-written services, so it
stays trivial and import-cheap.

Canonical attribute names are UPPER_CASE (``settings.LLM_BASE_URL``,
``settings.FRONTEND_DIST``, ``settings.MAX_UPLOAD_BYTES``). Lower-case aliases
are provided as read-only properties purely so both spellings resolve.
"""

from __future__ import annotations

import os
from dataclasses import dataclass

_DEFAULT_LLM_BASE_URL = "http://llm:8080"
_DEFAULT_FRONTEND_DIST = "/app/static"
_DEFAULT_MAX_UPLOAD_BYTES = 20_000_000  # 20MB hard cap on every uploaded image


def _env_str(name: str, default: str) -> str:
    value = os.environ.get(name)
    if value is None:
        return default
    value = value.strip()
    if not value:
        return default
    return value


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        return int(raw.strip())
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    """Immutable runtime configuration, resolved once at import time."""

    #: Base URL of the llama.cpp OpenAI-compatible server.
    #: ``http://llm:8080`` inside compose; ``http://localhost:8090`` in dev mode.
    LLM_BASE_URL: str = _DEFAULT_LLM_BASE_URL

    #: Directory holding the built Vite bundle. Mounted at "/" if it exists.
    FRONTEND_DIST: str = _DEFAULT_FRONTEND_DIST

    #: Per-file upload ceiling. Readers stream in chunks and abort with 413
    #: as soon as the running byte count crosses this.
    MAX_UPLOAD_BYTES: int = _DEFAULT_MAX_UPLOAD_BYTES

    # --- lower-case aliases -------------------------------------------------
    @property
    def llm_base_url(self) -> str:
        return self.LLM_BASE_URL

    @property
    def frontend_dist(self) -> str:
        return self.FRONTEND_DIST

    @property
    def max_upload_bytes(self) -> int:
        return self.MAX_UPLOAD_BYTES


def _load() -> Settings:
    return Settings(
        # rstrip('/') so callers can safely do f"{settings.LLM_BASE_URL}/health".
        LLM_BASE_URL=_env_str("LLM_BASE_URL", _DEFAULT_LLM_BASE_URL).rstrip("/"),
        FRONTEND_DIST=_env_str("FRONTEND_DIST", _DEFAULT_FRONTEND_DIST),
        MAX_UPLOAD_BYTES=_env_int("MAX_UPLOAD_BYTES", _DEFAULT_MAX_UPLOAD_BYTES),
    )


#: The single shared settings instance. Import this, not the class.
settings: Settings = _load()
