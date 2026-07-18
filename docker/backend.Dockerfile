# syntax=docker/dockerfile:1
#
# Multi-stage: node builds the Vite bundle, python serves it alongside the API.
# Build context is the repo ROOT (see docker-compose.yml).

# =============================================================================
# Stage 1 — build the frontend.
# =============================================================================
FROM node:22-alpine AS frontend-build

WORKDIR /build

# Copy manifests first so the dependency layer caches independently of source.
# The `*` on the lockfile makes it optional: a fresh clone that has never run
# `npm install --prefix frontend` still builds (npm install path below).
COPY frontend/package.json frontend/package-lock.json* ./

# `npm ci` is the reproducible path. The fallback covers the one known failure
# mode: a lockfile generated on Windows that is missing a linux-musl optional
# rollup/esbuild binary (npm/cli#4828) — in that case resolve fresh rather than
# fail the whole demo build.
RUN if [ -f package-lock.json ]; then \
      npm ci --no-audit --no-fund || npm install --no-audit --no-fund; \
    else \
      npm install --no-audit --no-fund; \
    fi

COPY frontend/ ./

# Vendors @mediapipe/tasks-vision/wasm/* and downloads the two pose_landmarker
# .task models into public/mediapipe so the demo runs offline after this build.
RUN node scripts/vendor-mediapipe.mjs

# tsc -b && vite build  ->  /build/dist
RUN npm run build

# =============================================================================
# Stage 2 — FastAPI runtime that also serves the bundle.
# Python 3.12 deliberately: the host's 3.13 still has wheel gaps for the CV stack.
# =============================================================================
FROM python:3.12-slim-bookworm AS runtime

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    # Weight caches for LPIPS (torch hub) and open_clip (huggingface). These are
    # baked below so the container never hits the network at request time.
    TORCH_HOME=/opt/cache/torch \
    HF_HOME=/opt/cache/hf

# libgl1 + libglib2.0-0 : opencv runtime deps (even the headless wheel needs them)
# libgomp1              : OpenMP runtime for opencv / scikit-image / torch
# curl                  : the compose healthcheck shells out to it
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libgl1 \
      libglib2.0-0 \
      libgomp1 \
      curl \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY backend/requirements.txt /app/requirements.txt

# torch MUST come from the CPU index. A plain `pip install torch` on linux pulls
# the default CUDA wheel (multi-GB) and would then try to allocate VRAM at
# inference time — every byte of the 10GB belongs to the VLM.
RUN pip install --no-cache-dir -r /app/requirements.txt \
      --extra-index-url https://download.pytorch.org/whl/cpu

# Bake ~850MB of CV weights into a cached layer: LPIPS(alex) + CLIP ViT-B-32.
# Without this the first /api/score/v2 call would block on a cold download.
RUN python -c "\
import lpips, open_clip;\
lpips.LPIPS(net='alex');\
open_clip.create_model_and_transforms('ViT-B-32', pretrained='laion2b_s34b_b79k');\
print('baked: lpips(alex) + open_clip ViT-B-32/laion2b_s34b_b79k')"

COPY backend/app /app/app
COPY --from=frontend-build /build/dist /app/static

ENV FRONTEND_DIST=/app/static \
    LLM_BASE_URL=http://llm:8080

EXPOSE 8000

# Single worker on purpose: the CPU-bound scoring endpoints are plain `def`
# handlers dispatched to anyio's threadpool, and the torch models are process-
# local singletons — extra workers would just duplicate ~850MB of weights in RAM.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
