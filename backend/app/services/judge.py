"""VLM art-critic judge: rubric-anchored prompting, JSON extraction, one retry.

The judge is deliberately NOT allowed to emit the number the UI displays: the model
produces five integer 0-5 dimension scores plus a confidence. Each mapped dimension's
score is then anchor-clamped to a +/-1 band around the deterministic metrics feeding
it (V1/V2_ANCHOR_MAP) so a falsified metric table cannot leave the LLM opinion inert;
this module derives llm_composite (mean of the CLAMPED scores * 20) and
blended_composite (0.65 * metrics_composite + 0.35 * llm_composite). Every arithmetic
step happens here, in Python.

JSON is prompt-enforced (see prompts.py) rather than grammar-enforced, because
llama.cpp's json_schema/response_format path has open crash reports when combined
with mtmd multimodal input. The safety net is extract_json + validate + retry-once
with the parse error fed back to the model.
"""

from __future__ import annotations

import json
import logging
from typing import Any, Mapping

from app.schemas import (
    JudgeScoresV1,
    JudgeScoresV2,
    JudgeV1Response,
    JudgeV2Response,
    ScoreV1Response,
    ScoreV2Response,
)
from app.services.llm_client import (
    LlmUnavailableError,  # re-exported for routers; raised by complete_chat
    complete_chat,
    data_uri_from_bytes,
    image_part,
    text_part,
)
from app.services.prompts import (
    JUDGE_V1_SYSTEM,
    JUDGE_V2_SYSTEM,
    metrics_table_v1,
    metrics_table_v2,
)

log = logging.getLogger(__name__)

MAX_TEXT_CHARS = 1200
# Determinism: greedy first attempt (RUBRIC-V2 §5.4). A correlated greedy retry
# re-fails identically, so the single retry decorrelates (higher temperature).
JUDGE_TEMPERATURE = 0.0
JUDGE_RETRY_TEMPERATURE = 0.6
JUDGE_MAX_TOKENS = 700
JUDGE_RETRY_MAX_TOKENS = 900

V1_MAX_SIDE = 768
V2_MAX_SIDE = 640  # two images must fit a 4096-token context
JPEG_QUALITY = 85

# LLM field name -> schema field name.
V1_SCORE_FIELDS = {
    "composition_score": "composition",
    "color_harmony_score": "color_harmony",
    "detail_craft_score": "detail_craft",
    "balance_symmetry_score": "balance_symmetry",
    "originality_impact_score": "originality_impact",
}

V2_SCORE_FIELDS = {
    "subject_fidelity_score": "subject_fidelity",
    "proportion_accuracy_score": "proportion_accuracy",
    "color_tonal_fidelity_score": "color_tonal_fidelity",
    "detail_translation_score": "detail_translation",
    "overall_likeness_score": "overall_likeness",
}

# --------------------------------------------------------------------------- #
# Provable metric coupling: Python-side anchor clamp (RUBRIC-V2 §5.1).
#
# The prompt alone could not stop the model from rationalizing falsified metrics
# (a 52-pt metric lie moved the LLM score 0.8 pts). The guarantee is therefore
# arithmetic: each mapped dimension's 0-5 score is clamped to a +/-1 band around
# the mean of the deterministic metrics feeding it. A dimension is excluded from
# clamping (genuinely visual-only) by leaving it out of the map.
# --------------------------------------------------------------------------- #
V1_ANCHOR_MAP: Mapping[str, list[str]] = {
    "composition": ["rule_of_thirds", "golden_ratio", "balance"],
    "color_harmony": ["color_harmony", "colorfulness", "palette_entropy"],
    "detail_craft": ["sharpness", "edge_density", "local_detail", "fractal_dimension"],
    "balance_symmetry": ["balance", "symmetry"],
    # "originality_impact": unclamped — genuinely visual-only.
}

V2_ANCHOR_MAP: Mapping[str, list[str]] = {
    "subject_fidelity": ["semantic"],
    "proportion_accuracy": ["shape", "structure"],
    "color_tonal_fidelity": ["perceptual"],
    "detail_translation": ["perceptual", "structure"],
    # "overall_likeness": unclamped.
}

# Neutral substitute for a metric that is missing or flagged not-applicable.
_NEUTRAL_METRIC_SCORE = 50.0


class JudgeParseError(Exception):
    """The model failed to produce a valid JSON verdict, even after one retry."""


def extract_json(text: str) -> dict:
    """Return the first complete top-level JSON object found in `text`.

    Scans for the first '{' and walks forward tracking brace depth while respecting
    JSON string literals and backslash escapes, so braces inside the critique text
    do not terminate the scan early. Raises ValueError if no balanced object parses.
    """
    if not isinstance(text, str) or not text.strip():
        raise ValueError("empty model response")

    start = text.find("{")
    while start != -1:
        depth = 0
        in_string = False
        escaped = False
        for i in range(start, len(text)):
            ch = text[i]
            if in_string:
                if escaped:
                    escaped = False
                elif ch == "\\":
                    escaped = True
                elif ch == '"':
                    in_string = False
                continue
            if ch == '"':
                in_string = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    candidate = text[start : i + 1]
                    try:
                        parsed = json.loads(candidate)
                    except json.JSONDecodeError as exc:
                        raise ValueError(
                            f"first JSON object is malformed: {exc.msg} "
                            f"(line {exc.lineno}, col {exc.colno})"
                        ) from exc
                    if not isinstance(parsed, dict):
                        raise ValueError("top-level JSON value is not an object")
                    return parsed
        # Unbalanced from this '{' — try the next one.
        start = text.find("{", start + 1)

    raise ValueError("no JSON object found in model response")


def _coerce_score(payload: Mapping[str, Any], llm_key: str) -> int:
    if llm_key not in payload:
        raise ValueError(f"missing required key '{llm_key}'")
    value = payload[llm_key]
    if isinstance(value, bool):
        raise ValueError(f"'{llm_key}' must be an integer 0-5, got a boolean")
    if isinstance(value, str):
        stripped = value.strip()
        try:
            value = float(stripped)
        except ValueError as exc:
            raise ValueError(
                f"'{llm_key}' must be an integer 0-5, got the string {value!r}"
            ) from exc
    if not isinstance(value, (int, float)):
        raise ValueError(f"'{llm_key}' must be an integer 0-5, got {type(value).__name__}")
    ivalue = int(round(float(value)))
    return max(0, min(5, ivalue))


def _coerce_text(payload: Mapping[str, Any], key: str) -> str:
    value = payload.get(key, "")
    if value is None:
        value = ""
    if not isinstance(value, str):
        value = json.dumps(value, ensure_ascii=False)
    value = value.strip()
    if not value:
        raise ValueError(f"'{key}' is missing or empty")
    return value[:MAX_TEXT_CHARS]


def _validate(payload: Mapping[str, Any], fields: Mapping[str, str]) -> dict:
    """Validate a raw judge dict → {'metric_commentary','critique','scores','confidence'}."""
    metric_commentary = _coerce_text(payload, "metric_commentary")
    critique = _coerce_text(payload, "critique")
    scores = {schema_key: _coerce_score(payload, llm_key) for llm_key, schema_key in fields.items()}
    confidence = (
        _coerce_score(payload, "confidence") if "confidence" in payload else 3
    )
    return {
        "metric_commentary": metric_commentary,
        "critique": critique,
        "scores": scores,
        "confidence": confidence,
    }


def _attr(entry: Any, name: str, default: Any) -> Any:
    """Read ``name`` off a Pydantic model or a plain mapping, uniformly."""
    if isinstance(entry, Mapping):
        return entry.get(name, default)
    return getattr(entry, name, default)


def _metric_score(entry: Any) -> float:
    """Score of one metric/axis, substituting 50.0 when non-applicable/missing.

    v1 MetricResult carries an ``applicable`` flag; v2 AxisResult has none (an
    axis is always reported), so a missing flag is treated as applicable.
    """
    if entry is None:
        return _NEUTRAL_METRIC_SCORE
    if not bool(_attr(entry, "applicable", True)):
        return _NEUTRAL_METRIC_SCORE
    try:
        return float(_attr(entry, "score", _NEUTRAL_METRIC_SCORE))
    except (TypeError, ValueError):
        return _NEUTRAL_METRIC_SCORE


def _anchors(
    entries: Mapping[str, Any], anchor_map: Mapping[str, list[str]]
) -> dict[str, float]:
    """dimension -> anchor (0-5 float) = mean(mapped metric scores)/20."""
    anchors: dict[str, float] = {}
    for dimension, metric_keys in anchor_map.items():
        vals = [_metric_score(entries.get(metric_key)) for metric_key in metric_keys]
        mean_score = sum(vals) / len(vals) if vals else _NEUTRAL_METRIC_SCORE
        anchors[dimension] = mean_score / 20.0
    return anchors


def _clamp_to_anchors(
    scores: Mapping[str, int], anchors: Mapping[str, float]
) -> dict[str, int]:
    """Clamp each mapped dimension to [round(anchor)-1, round(anchor)+1] in 0..5.

    Dimensions absent from ``anchors`` (originality_impact / overall_likeness)
    pass through unchanged — they are genuinely visual-only.
    """
    clamped: dict[str, int] = {}
    for dimension, value in scores.items():
        if dimension in anchors:
            centre = int(round(anchors[dimension]))
            lo = max(0, centre - 1)
            hi = min(5, centre + 1)
            clamped[dimension] = max(lo, min(hi, int(value)))
        else:
            clamped[dimension] = int(value)
    return clamped


def _llm_composite(scores: Mapping[str, int]) -> float:
    return round(sum(scores.values()) / len(scores) * 20.0, 1)


def _blend(metrics_composite: float, llm_composite: float) -> float:
    # RUBRIC-V2 §5.2: metric-weighted blend. A 50-pt metric swing moves the
    # blended composite by >= 32.5 from the metric term alone; the anchor clamp
    # drags llm_composite the same direction, so total A/B movement is >= 40.
    return round(0.65 * float(metrics_composite) + 0.35 * float(llm_composite), 1)


def _retry_prompt(err: str) -> str:
    return (
        f"Your previous reply was not a single valid JSON object (error: {err}). "
        "Reply again with ONLY the JSON object, nothing else. "
        "Be terse. Output only the JSON object."
    )


async def _ask_and_parse(messages: list[dict], fields: Mapping[str, str]) -> dict:
    """Call the VLM, parse+validate, and on any failure retry exactly once.

    A ``finish_reason == "length"`` truncation is treated as a failure even when
    the truncated text parses (token runaway — the ~20% degenerate-image 502).
    The retry is decorrelated (higher temperature, larger token budget) because a
    greedy retry of a greedy first attempt re-fails identically.
    """
    raw, finish_reason = await complete_chat(
        messages, temperature=JUDGE_TEMPERATURE, max_tokens=JUDGE_MAX_TOKENS
    )
    try:
        if finish_reason == "length":
            raise ValueError(
                "model output was truncated (finish_reason=length) — token runaway"
            )
        return _validate(extract_json(raw), fields)
    except (ValueError, TypeError) as exc:
        # `exc` is unbound after the except block, so keep the message explicitly.
        first_error_msg = str(exc) or exc.__class__.__name__
        log.warning("judge: first parse failed (%s); retrying once", first_error_msg)

    retry_messages = messages + [
        {"role": "assistant", "content": raw if isinstance(raw, str) else ""},
        {"role": "user", "content": _retry_prompt(first_error_msg)},
    ]
    retry_raw, retry_finish = await complete_chat(
        retry_messages,
        temperature=JUDGE_RETRY_TEMPERATURE,
        max_tokens=JUDGE_RETRY_MAX_TOKENS,
    )
    try:
        if retry_finish == "length":
            raise ValueError(
                "retry output was truncated again (finish_reason=length)"
            )
        return _validate(extract_json(retry_raw), fields)
    except (ValueError, TypeError) as second_err:
        log.error(
            "judge: retry parse failed (%s); raw head=%r",
            second_err,
            (retry_raw or "")[:300],
        )
        raise JudgeParseError(str(second_err)) from second_err


async def judge_v1(image_bytes: bytes, metrics: ScoreV1Response) -> JudgeV1Response:
    """Critique a single artwork against the 12 deterministic readings."""
    data_uri = data_uri_from_bytes(image_bytes, max_side=V1_MAX_SIDE, quality=JPEG_QUALITY)
    table = metrics_table_v1(metrics)
    messages = [
        {"role": "system", "content": JUDGE_V1_SYSTEM},
        {
            "role": "user",
            "content": [
                text_part(f"{table}\n\nScore this artwork."),
                image_part(data_uri),
            ],
        },
    ]
    verdict = await _ask_and_parse(messages, V1_SCORE_FIELDS)
    anchors = _anchors(metrics.metrics, V1_ANCHOR_MAP)
    clamped = _clamp_to_anchors(verdict["scores"], anchors)
    scores = JudgeScoresV1(**clamped)
    llm_composite = _llm_composite(clamped)
    return JudgeV1Response(
        metric_commentary=verdict["metric_commentary"],
        critique=verdict["critique"],
        scores=scores,
        confidence=verdict["confidence"],
        llm_composite=llm_composite,
        blended_composite=_blend(metrics.composite, llm_composite),
    )


async def judge_v2(
    reference_bytes: bytes, rendition_bytes: bytes, metrics: ScoreV2Response
) -> JudgeV2Response:
    """Critique a rendition against its reference, against the 4 similarity axes.

    Image A (reference) is always sent before Image B (rendition) — the prompt's
    A/B convention depends on this ordering and never changes.
    """
    reference_uri = data_uri_from_bytes(
        reference_bytes, max_side=V2_MAX_SIDE, quality=JPEG_QUALITY
    )
    rendition_uri = data_uri_from_bytes(
        rendition_bytes, max_side=V2_MAX_SIDE, quality=JPEG_QUALITY
    )
    table = metrics_table_v2(metrics)
    messages = [
        {"role": "system", "content": JUDGE_V2_SYSTEM},
        {
            "role": "user",
            "content": [
                text_part(
                    f"{table}\n\nImage A = reference, Image B = rendition. Compare them."
                ),
                image_part(reference_uri),
                image_part(rendition_uri),
            ],
        },
    ]
    verdict = await _ask_and_parse(messages, V2_SCORE_FIELDS)
    anchors = _anchors(metrics.axes, V2_ANCHOR_MAP)
    clamped = _clamp_to_anchors(verdict["scores"], anchors)
    scores = JudgeScoresV2(**clamped)
    llm_composite = _llm_composite(clamped)
    return JudgeV2Response(
        metric_commentary=verdict["metric_commentary"],
        critique=verdict["critique"],
        scores=scores,
        confidence=verdict["confidence"],
        llm_composite=llm_composite,
        blended_composite=_blend(metrics.composite, llm_composite),
    )


__all__ = [
    "JudgeParseError",
    "LlmUnavailableError",
    "extract_json",
    "judge_v1",
    "judge_v2",
]
