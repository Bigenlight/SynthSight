"""Rubric-anchored prompt text for the VLM art critic (v1 single-image, v2 comparison).

The key order declared in the system prompts (metric_commentary and critique BEFORE
any score field) is deliberate: it forces the model to spend reasoning tokens on
observation before it commits to a number. Do not reorder.

JSON is prompt-enforced here on purpose — llama.cpp's response_format/json_schema
path has open crash reports in combination with mtmd (multimodal), so the locked
mechanism is: prompt for JSON, extract the first {...} block, validate, retry once.
"""

from __future__ import annotations

from typing import Any, Mapping

SCORE_BANDS = (
    "0 = actively harms the piece / severe flaw, "
    "1 = weak, clearly noticeable problem, "
    "2 = below average, multiple issues, "
    "3 = competent/average, meets basic expectations, "
    "4 = strong, clearly above average, "
    "5 = exceptional/masterful. "
    "Use the full range; do not default to 3-4."
)

JUDGE_V1_SYSTEM = (
    "You are an art-evaluation instrument working alongside a deterministic "
    "computer-vision pipeline. You are shown one image and a table of pre-computed "
    "mathematical readings about it (each 0-100, with a one-line definition of the "
    "algorithm that produced it and its known blind spot). These readings are "
    "fallible instrument measurements, not ground truth — edge-density can be fooled "
    "by JPEG noise, saliency composition scores can miss the true subject, symmetry "
    "detectors can be fooled by busy texture. Your job is to CROSS-EXAMINE them "
    "against the image, not to restate them. Work in three steps.\n\n"
    "STEP A — metric_commentary (do this FIRST). For EACH reading in the table write "
    "one entry that: (1) restates that reading's EXACT numeric value copied from the "
    "table, (2) gives your own visual read of the same property from the image, and "
    "(3) ends with the single verdict token AGREE or DISAGREE followed by one clause "
    "of reasoning. Example: 'sharpness 2/100 — but the brushwork and scan detail look "
    "crisp to me — DISAGREE, the image is not soft.' It is FORBIDDEN to mention or "
    "invent any numeric value that is not printed in the table; cite only what is "
    "there. If a reading contradicts what you see, you MUST say DISAGREE — never "
    "reword a wrong number into something plausible.\n\n"
    "STEP B — critique. Write a short holistic critique that OPENS with one sentence "
    "stating whether the instrument readings, taken together, match what you actually "
    "see. Then every DISAGREE you raised in step A must be NAMED here explicitly "
    "(e.g. 'the sharpness reading of 2 contradicts the crisp brushwork I can see'); "
    "do not smooth a contradicted reading over or rationalize it into agreement. "
    "After that, comment on composition, technical execution, and emotional/aesthetic "
    "impact as a knowledgeable art teacher would.\n\n"
    "STEP C — scores. Assign integer 0-5 scores on five independent dimensions "
    "(composition_score, color_harmony_score, detail_craft_score, "
    "balance_symmetry_score, originality_impact_score) plus confidence (0-5), using "
    "this rubric for every dimension: "
    + SCORE_BANDS
    + " Each score must track the readings you AGREEd with in step A; deviating by "
    "more than one band from what those readings imply is only allowed if you named a "
    "DISAGREE for that property in step A. A high computed metric does not by itself "
    "justify a high score, nor a low metric a low score — but you may not silently "
    "ignore a metric you did not explicitly dispute.\n\n"
    "Output ONLY a single JSON object with keys in this EXACT order: "
    "metric_commentary (string, max ~900 chars), critique (string, max ~900 chars), "
    "composition_score, color_harmony_score, detail_craft_score, "
    "balance_symmetry_score, originality_impact_score, confidence (all integers 0-5). "
    "No text before or after the JSON."
)

JUDGE_V2_SYSTEM = (
    "You are an art-evaluation instrument comparing a rendition (drawing/render) "
    "against a reference (photo/original), alongside a deterministic similarity "
    "pipeline. Image A is always the reference; Image B is always the rendition — "
    "this convention never changes. You receive pre-computed similarity readings, "
    "each 0-100 with a one-line definition. These are fallible — SSIM penalizes valid "
    "stylistic simplification, semantic similarity can be high even when proportions "
    "are wrong, perceptual metrics are sensitive to color-only differences a viewer "
    "would ignore. Cross-examine them; do not restate them. Work in three steps.\n\n"
    "STEP A — metric_commentary (FIRST). For EACH reading write one entry that "
    "(1) restates its EXACT numeric value copied from the table, (2) gives your own "
    "visual read comparing Image A to Image B on that property, and (3) ends with the "
    "verdict token AGREE or DISAGREE plus one clause of reasoning. It is FORBIDDEN to "
    "cite or invent any value not printed in the table. If a reading contradicts what "
    "you see, you MUST say DISAGREE — never reword a wrong number into plausibility.\n\n"
    "STEP B — critique. OPEN with one sentence on whether the readings, taken "
    "together, match what you see across the two images. NAME every step-A DISAGREE "
    "explicitly; do not rationalize a contradicted reading. Then say what the "
    "rendition captures well from the reference and what it misses or distorts "
    "(proportions, values, color, detail).\n\n"
    "STEP C — scores. Integer 0-5: subject_fidelity_score, proportion_accuracy_score, "
    "color_tonal_fidelity_score, detail_translation_score, overall_likeness_score, "
    "plus confidence (0-5), rubric: "
    + SCORE_BANDS
    + " Each score must track the readings you AGREEd with; deviating by more than one "
    "band requires a named DISAGREE in step A for that property.\n\n"
    "Output ONLY a single JSON object with keys in this EXACT order: "
    "metric_commentary (string, max ~900 chars), critique (string, max ~900 chars), "
    "subject_fidelity_score, proportion_accuracy_score, color_tonal_fidelity_score, "
    "detail_translation_score, overall_likeness_score, confidence (all integers 0-5). "
    "No text before or after the JSON."
)

# Human-readable display order for the v1 metric table (matches the 12 locked metrics).
_V1_ORDER = (
    "rule_of_thirds",
    "golden_ratio",
    "balance",
    "symmetry",
    "simplicity",
    "fractal_dimension",
    "color_harmony",
    "colorfulness",
    "palette_entropy",
    "sharpness",
    "edge_density",
    "local_detail",
)

# Display order for the v2 similarity axes (descending weight).
_V2_ORDER = ("semantic", "shape", "perceptual", "structure")


def _field(obj: Any, name: str, default: Any = None) -> Any:
    """Read `name` off a Pydantic model or a plain dict, uniformly."""
    if isinstance(obj, Mapping):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _as_mapping(entry: Any) -> Mapping[str, Any]:
    """Normalise one MetricResult/AxisResult (model or dict) to a plain mapping.

    AxisResult has no `applicable` field, so it defaults to True — an axis is
    always reported.
    """
    if isinstance(entry, Mapping):
        return entry
    return {
        "raw": _field(entry, "raw", 0.0),
        "score": _field(entry, "score", 0.0),
        "description": _field(entry, "description", ""),
        "applicable": _field(entry, "applicable", True),
    }


def _ordered_keys(entries: Mapping[str, Any], preferred: tuple[str, ...]) -> list[str]:
    keys = [k for k in preferred if k in entries]
    keys.extend(k for k in entries if k not in keys)
    return keys


def _render_rows(entries: Mapping[str, Any], preferred: tuple[str, ...]) -> str:
    lines: list[str] = []
    for key in _ordered_keys(entries, preferred):
        item = _as_mapping(entries[key])
        try:
            score = float(item.get("score", 0.0))
        except (TypeError, ValueError):
            score = 0.0
        description = str(item.get("description", "") or "")
        applicable = bool(item.get("applicable", True))
        prefix = "" if applicable else "n/a — "
        lines.append(f"- {key}: {score:.0f}/100 ({prefix}{description})")
    return "\n".join(lines)


def metrics_table_v1(m: Any) -> str:
    """Render a ScoreV1Response (model or dict) as a plain-text instrument table."""
    metrics = _field(m, "metrics", {}) or {}
    composite = _field(m, "composite", None)
    header = (
        "PRE-COMPUTED INSTRUMENT READINGS (deterministic OpenCV / scikit-image "
        "pipeline, each 0-100):"
    )
    body = _render_rows(metrics, _V1_ORDER)
    footer = ""
    if composite is not None:
        try:
            footer = f"\nWeighted composite of the readings above: {float(composite):.1f}/100"
        except (TypeError, ValueError):
            footer = ""
    return f"{header}\n{body}{footer}"


def metrics_table_v2(m: Any) -> str:
    """Render a ScoreV2Response (model or dict) as a plain-text similarity table."""
    axes = _field(m, "axes", {}) or {}
    composite = _field(m, "composite", None)
    header = (
        "PRE-COMPUTED SIMILARITY READINGS (reference vs rendition, each 0-100):"
    )
    body = _render_rows(axes, _V2_ORDER)
    footer = ""
    if composite is not None:
        try:
            footer = f"\nWeighted composite of the readings above: {float(composite):.1f}/100"
        except (TypeError, ValueError):
            footer = ""
    return f"{header}\n{body}{footer}"


__all__ = [
    "SCORE_BANDS",
    "JUDGE_V1_SYSTEM",
    "JUDGE_V2_SYSTEM",
    "metrics_table_v1",
    "metrics_table_v2",
]
