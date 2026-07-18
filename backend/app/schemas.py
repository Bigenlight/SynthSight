"""Pydantic wire models — the API contract.

These are mirrored 1:1 by TypeScript interfaces in ``frontend/src/lib/api.ts``.
Both sides are consumed by workstreams written in parallel: do not rename a
field, do not reorder ``JudgeScores*`` (the judge prompt declares its JSON keys
in this exact order and that ordering is load-bearing — commentary before
scores forces the model to reason before it commits to a number).
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field

__all__ = [
    "ChatMessage",
    "PosePayload",
    "ChatStreamRequest",
    "MetricResult",
    "ScoreV1Response",
    "JudgeScoresV1",
    "JudgeV1Response",
    "AxisResult",
    "ScoreV2Response",
    "JudgeScoresV2",
    "JudgeV2Response",
    "HealthResponse",
]


# ---------------------------------------------------------------------------
# Chat
# ---------------------------------------------------------------------------
class ChatMessage(BaseModel):
    """One turn of conversation history. Content is always plain text — image
    parts are never replayed from history (each 768px frame costs ~590 tokens
    against a 4096 context)."""

    role: str
    content: str


class PosePayload(BaseModel):
    """Live MediaPipe pose, serialized as text for the VLM.

    ``landmarks`` entries carry the 33 canonical BlazePose names plus normalized
    x/y/z and visibility, e.g.
    ``{"name": "left_wrist", "x": 0.41, "y": 0.28, "z": -0.12, "visibility": 0.97}``.
    Coordinates are in the mirrored (user-facing) frame.
    """

    landmarks: List[Dict[str, Any]] = Field(default_factory=list)
    summary: str = ""


class ChatStreamRequest(BaseModel):
    """Body of ``POST /api/chat/stream``.

    ``image_base64`` is a full data URI (``data:image/jpeg;base64,...``), already
    downscaled to a 768px long side by the browser — never a remote URL.
    """

    message: str
    history: List[ChatMessage] = Field(default_factory=list)
    image_base64: Optional[str] = None
    pose: Optional[PosePayload] = None


# ---------------------------------------------------------------------------
# Scoring v1 — 12 deterministic metrics
# ---------------------------------------------------------------------------
class MetricResult(BaseModel):
    """One deterministic metric.

    ``raw``        — the algorithm's native output (unbounded, metric-specific).
    ``score``      — 0-100, comparable across metrics.
    ``description``— one crisp sentence naming the algorithm and its blind spot.
                     User-facing AND serialized into the judge prompt.
    ``applicable`` — False when the metric is meaningless for this image (e.g.
                     hue harmony on a near-monochrome piece). Non-applicable
                     metrics are excluded from the composite by weight
                     renormalization.
    """

    raw: float
    score: float
    description: str
    applicable: bool = True


class ScoreV1Response(BaseModel):
    """Response of ``POST /api/score/v1``.

    ``composite`` is the weighted mean of the *applicable* metric scores with
    the weights renormalized over that surviving subset.
    """

    metrics: Dict[str, MetricResult]
    composite: float
    weights: Dict[str, float]


class JudgeScoresV1(BaseModel):
    """Five independent 0-5 dimensions from the VLM critic."""

    composition: int
    color_harmony: int
    detail_craft: int
    balance_symmetry: int
    originality_impact: int


class JudgeV1Response(BaseModel):
    """Response of ``POST /api/judge/v1``.

    ``llm_composite``     = mean(five scores) * 20, on 0-100.
    ``blended_composite`` = 0.5 * deterministic composite + 0.5 * llm_composite.
    The model never emits a displayed number — the backend computes both.
    """

    metric_commentary: str
    critique: str
    scores: JudgeScoresV1
    confidence: int
    llm_composite: float
    blended_composite: float


# ---------------------------------------------------------------------------
# Scoring v2 — 4-axis reference/rendition similarity
# ---------------------------------------------------------------------------
class AxisResult(BaseModel):
    """One similarity axis (structure | perceptual | semantic | shape)."""

    raw: float
    score: float
    description: str


class ScoreV2Response(BaseModel):
    """Response of ``POST /api/score/v2``. Weights: semantic .40, shape .25,
    perceptual .20, structure .15."""

    axes: Dict[str, AxisResult]
    composite: float
    weights: Dict[str, float]


class JudgeScoresV2(BaseModel):
    """Five 0-5 comparison dimensions. Image A is always the reference, image B
    is always the rendition — that convention never changes."""

    subject_fidelity: int
    proportion_accuracy: int
    color_tonal_fidelity: int
    detail_translation: int
    overall_likeness: int


class JudgeV2Response(BaseModel):
    """Response of ``POST /api/judge/v2``."""

    metric_commentary: str
    critique: str
    scores: JudgeScoresV2
    confidence: int
    llm_composite: float
    blended_composite: float


# ---------------------------------------------------------------------------
# Health
# ---------------------------------------------------------------------------
class HealthResponse(BaseModel):
    """Response of ``GET /api/health``.

    ``llm`` is 'ready' (llama.cpp answered 200), 'loading' (503 — weights still
    mmapping / CUDA context warming) or 'unreachable' (container down).
    """

    status: str = "ok"
    llm: str = "unreachable"
