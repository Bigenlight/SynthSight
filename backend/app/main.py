"""FastAPI entrypoint.

Wiring order matters and is load-bearing:

1. include every ``/api/*`` router
2. define ``GET /api/health``
3. LAST, mount the built frontend at "/" — a StaticFiles mount at the root
   swallows everything below it, so it must be registered after all API routes.

There is no CORSMiddleware and there are no COOP/COEP headers, on purpose: the
bundle is served same-origin, and MediaPipe's PoseLandmarker does not need
cross-origin isolation.
"""

from __future__ import annotations

import logging
import os

import httpx
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from app import __version__
from app.config import settings
from app.schemas import HealthResponse

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
)
log = logging.getLogger("synthsight")

app = FastAPI(
    title="SYNTH·SIGHT",
    version=__version__,
    summary="Local vision-language showcase: pose, art scoring, and a VLM that sees you.",
    docs_url="/api/docs",
    redoc_url=None,
    openapi_url="/api/openapi.json",
)


# ---------------------------------------------------------------------------
# 1. Routers
# ---------------------------------------------------------------------------
# Each router module owns its full "/api/..." paths, so no prefix is applied.
#
# A router that fails to import is FATAL: the process refuses to start. This is
# deliberate. These modules import heavy third-party CV/ML stacks at module level
# (torch, cv2, lpips, open_clip); if one of those imports breaks, the only two
# options are "die now with the traceback" or "serve an app whose /api/score/v1
# returns 404". The second is far worse: the container passes its healthcheck,
# compose reports green, and the failure surfaces mid-demo as an inscrutable 404
# from the browser with the real cause buried in container logs nobody is reading.
#
# Every module is attempted before raising, so one run of `docker compose up`
# reports *all* broken routers with full tracebacks rather than one per rebuild.
ROUTER_MODULES = ("chat", "score_v1", "score_v2", "judge")


def _register_routers() -> None:
    from importlib import import_module

    failed: list[str] = []
    for name in ROUTER_MODULES:
        try:
            module = import_module(f"app.routers.{name}")
            app.include_router(module.router)
            log.info("router loaded: app.routers.%s", name)
        except Exception:  # noqa: BLE001 - logged with traceback, then re-raised below
            log.exception("ROUTER FAILED TO LOAD: app.routers.%s", name)
            failed.append(name)

    if failed:
        raise RuntimeError(
            "Refusing to start: {n} router(s) failed to import ({names}). "
            "Their tracebacks are above. A partially-wired API would answer 404 on "
            "those endpoints while still reporting healthy, so this is fatal by "
            "design. Common causes: a dependency missing from backend/requirements.txt, "
            "or a syntax/import error in the router module itself.".format(
                n=len(failed), names=", ".join(failed)
            )
        )


_register_routers()


# ---------------------------------------------------------------------------
# 2. Health
# ---------------------------------------------------------------------------
@app.get("/api/health", response_model=HealthResponse, tags=["system"])
async def health() -> HealthResponse:
    """Liveness of this process plus readiness of the VLM behind it.

    The 2s timeout is intentional: the nav polls this every 10s and a hung
    probe must never stall the UI. llama.cpp answers /health with 200 once the
    model is loaded and 503 while it is still loading.
    """
    llm_state = "unreachable"
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.get(f"{settings.LLM_BASE_URL}/health")
        if response.status_code == 200:
            llm_state = "ready"
        elif response.status_code == 503:
            llm_state = "loading"
        else:
            log.warning("llm /health returned unexpected %s", response.status_code)
            llm_state = "unreachable"
    except Exception as exc:  # connect refused, DNS, timeout -> container not up
        log.debug("llm /health unreachable: %s", exc)
        llm_state = "unreachable"

    return HealthResponse(status="ok", llm=llm_state)


# ---------------------------------------------------------------------------
# 3. Frontend (must be last)
# ---------------------------------------------------------------------------
def _mount_frontend() -> None:
    dist = settings.FRONTEND_DIST
    if os.path.isdir(dist):
        # html=True serves index.html for "/" and for directory-ish paths.
        app.mount("/", StaticFiles(directory=dist, html=True), name="frontend")
        log.info("serving frontend bundle from %s", dist)
    else:
        # Expected in dev mode: vite serves the app on :5173 and proxies /api here.
        log.warning(
            "FRONTEND_DIST=%s does not exist — API only. "
            "(Dev mode: run `npm run dev --prefix frontend` and use http://localhost:5173)",
            dist,
        )


_mount_frontend()
