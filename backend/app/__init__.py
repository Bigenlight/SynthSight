"""SYNTH·SIGHT backend.

A single FastAPI application that owns every non-GPU computation in the stack:

* ``app.routers.chat``     — SSE proxy to the local llama.cpp VLM
* ``app.routers.score_v1`` — 12-metric deterministic art scoring
* ``app.routers.score_v2`` — 4-axis reference/rendition similarity
* ``app.routers.judge``    — rubric-anchored VLM art critic

It also serves the built Vite bundle from ``settings.FRONTEND_DIST`` so the
browser talks to exactly one origin (no CORS, no COOP/COEP).
"""

__version__ = "1.0.0"
