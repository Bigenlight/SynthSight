"""Domain services — pure computation, no FastAPI, no request objects.

* ``llm_client``          — httpx client for the local llama.cpp OpenAI API
* ``metrics_composition`` — saliency / thirds / balance / symmetry / simplicity / fractal
* ``metrics_color``       — Matsuda harmony / colorfulness / entropy / sharpness / edges / detail
* ``similarity``          — SSIM / LPIPS / CLIP / Hu+Hausdorff shape
* ``judge`` + ``prompts`` — the rubric-anchored VLM art critic

Deliberately empty of imports: every submodule is optional at import time and
several of them cost seconds to load (torch, open_clip). Import the submodule
you need directly.
"""
