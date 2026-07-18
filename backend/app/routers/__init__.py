"""API routers.

Each module in this package exposes a module-level ``router: APIRouter`` whose
routes carry their FULL path (``/api/...``) — ``app.main`` includes them without
a prefix.

* ``chat``     — POST /api/chat/stream          (SSE)
* ``score_v1`` — POST /api/score/v1             (multipart: image)
* ``score_v2`` — POST /api/score/v2             (multipart: reference, rendition)
* ``judge``    — POST /api/judge/v1, /api/judge/v2

Nothing is imported here on purpose: these modules are written by separate
workstreams and pull in heavy, slow dependencies (torch, open_clip). ``main``
imports them explicitly and reports any that fail to load.
"""
