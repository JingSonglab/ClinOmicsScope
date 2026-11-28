#!/usr/bin/env python3
"""
ClinOmicsScope analysis API server.

Standalone home of the analysis engine: omics x clinical association analysis over
curated public cohorts plus user uploads. One process, one job registry, one
compute gate, port 8002.

Nothing on disk is duplicated. The engine reads the same read-only corpora as
MetaDataScope (data_hub/, Dataset_aggregated/) and shares the `mdscope_session`
cookie, so one browser stays one visitor across the two sites.
"""
import asyncio
import sys
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

# Ensure the service directory is importable as a top-level root
# (`config` and `services.*` / `routers.*` resolve from here).
sys.path.insert(0, str(Path(__file__).resolve().parent))

from config import SERVER_HOST, SERVER_PORT, HEAVY_SLOTS
from services.rate_limit import rate_limiter, client_ip
from services.analysis.analysis_history import analysis_history


# ── Startup warmup ──
# The expensive, query-independent caches are built once at startup. Their
# sources are static index-time files refreshed by a service restart, so no
# periodic re-warm is needed.
async def _warmup() -> None:
    loop = asyncio.get_event_loop()
    t0 = time.time()

    # 1. Dataset catalog — one sqlite per analysis-ready project across the
    #    six hubs (~20 s cold, 8 threads). Also fills the analysis detail cache.
    try:
        from services.analysis import analysis_engine
        n = len(await loop.run_in_executor(None, analysis_engine.list_datasets))
        print(f"  [OK] dataset catalog warmed ({n} datasets)", flush=True)
    except Exception as e:
        print(f"  [WARN] dataset catalog warmup failed: {e}", flush=True)

    # 2. Per-dataset axis labels (data-process catalog).
    try:
        from services.analysis import analysis_engine
        m = len(await loop.run_in_executor(None, analysis_engine._axis_label_map))
        print(f"  [OK] axis-label map warmed ({m} datasets)", flush=True)
    except Exception as e:
        print(f"  [WARN] axis-label warmup failed: {e}", flush=True)

    # 3. UMAP stack (umap-learn + numba JIT): importing umap and compiling its
    #    kernels takes ~15 s cold inside the first embedding request.
    try:
        import numpy as np
        import umap
        umap.UMAP(n_components=3, n_neighbors=5, min_dist=0.1, n_epochs=5,
                  random_state=0).fit_transform(np.random.default_rng(0).normal(size=(50, 8)))
        print("  [OK] UMAP kernels warmed", flush=True)
    except Exception as e:
        print(f"  [WARN] UMAP warmup failed: {e}", flush=True)

    print(f"  Warmup finished in {time.time() - t0:.1f}s", flush=True)


@asynccontextmanager
async def lifespan(app: FastAPI):
    print("=" * 60)
    print("  ClinOmicsScope Analysis API")
    print("=" * 60)

    analysis_history.initialize()
    print("  [OK] analysis history ready", flush=True)

    print(f"  Compute gate: {HEAVY_SLOTS} heavy slots", flush=True)
    print(f"  Server: http://{SERVER_HOST}:{SERVER_PORT}", flush=True)

    await _warmup()

    print("=" * 60)
    yield
    print("Server shutdown", flush=True)


# ── App ──
app = FastAPI(
    title="ClinOmicsScope",
    description="Omics x clinical association analysis: survival, group comparison, "
                "co-expression networks, pathway enrichment, single-cell and spatial panels.",
    version="1.0.0",
    lifespan=lifespan,
    # Only /api/ is proxied by nginx, so the schema lives under the same prefix.
    openapi_url="/api/analysis/openapi.json",
)

# ── CORS ──
# Dev ports differ from the corpus frontend's 5173 so both can run at once.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5174",
        "http://127.0.0.1:5174",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "https://bioinforlab.org.cn",
        "https://www.bioinforlab.org.cn",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── Middleware ──
@app.middleware("http")
async def rate_limit_middleware(request: Request, call_next):
    """Cap uploads and job submissions per IP (in-memory sliding window)."""
    ip = client_ip(request)
    allowed, limit, retry_after = rate_limiter.check(ip, request.method, request.url.path)
    if not allowed:
        return JSONResponse(
            status_code=429,
            content={"detail": f"Rate limit exceeded (max {limit} requests per minute)"},
            headers={"Retry-After": str(retry_after)},
        )
    return await call_next(request)


@app.middleware("http")
async def add_process_time_header(request: Request, call_next):
    start_time = time.time()
    response = await call_next(request)
    response.headers["X-Process-Time"] = str(round((time.time() - start_time) * 1000, 2))
    return response


# ── Routers ──
from routers.analysis.analysis_router import router as analysis_router
from routers.analysis.analysis_history_router import router as analysis_history_router

app.include_router(analysis_router)
app.include_router(analysis_history_router)


# ── Health ──
@app.get("/api/analysis/health")
async def health_check():
    """Liveness plus a snapshot of the compute gate (no data access)."""
    from services.analysis.compute_gate import gate_stats
    return {
        "status": "ok",
        "service": "clinomicscope",
        "version": "1.0.0",
        "gate": gate_stats(),
    }


@app.get("/")
async def root():
    return {
        "name": "ClinOmicsScope API",
        "version": "1.0.0",
        "openapi": "/api/analysis/openapi.json",
        "health": "/api/analysis/health",
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host=SERVER_HOST, port=SERVER_PORT, reload=False)
