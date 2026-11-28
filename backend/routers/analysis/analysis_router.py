"""
analysis_router.py -- clinical omics association analysis web API.

Endpoints:
  GET  /api/analysis/datasets                    dataset catalog (hub-grouped)
  GET  /api/analysis/datasets/{id}/genes?omics=  gene search (prefix; green/red check)
  GET  /api/analysis/datasets/{id}/clin          available clinical features
  POST /api/analysis/jobs                        submit an analysis (async, 202)
  GET  /api/analysis/jobs/{job_id}               poll status
  GET  /api/analysis/jobs/{job_id}/result        fetch result JSON

Job model mirrors export_jobs.py (in-memory registry, TTL, concurrency cap).
"""
import asyncio
import os
import re
import time
import uuid
from typing import Dict, List, Optional

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

from services.analysis import analysis_engine as ae
from services import gene_annotation as ga
from services.analysis.upload_ocea import build_upload_db, cleanup_expired_uploads, UPLOAD_OMICS, UPLOAD_DIR

router = APIRouter(prefix="/api/analysis", tags=["Analysis"])

MAX_GENES = 50
MAX_CLINS = 10
MAX_GENE_CLIN_PAIRS = 500  # genes × clins cap: a full 500-pair job runs ≈15s
MAX_QUEUE = 100             # FIFO wait-queue cap; beyond this reject with 429
MAX_CONCURRENT_JOBS = 4
JOB_TTL_SECONDS = 2 * 3600  # analysis results kept 2h
JOB_RUN_TIMEOUT_SECONDS = 20 * 60  # hard ceiling per job (run_ocea normally ≈15-90s)
NETWORK_MAX_SHELL = 3        # PPI expansion hops clamp (service contract: 1..3)
NETWORK_MAX_NODES = 5000     # node-cap clamp for the rendered network

# FIFO wait queue: jobs submitted while MAX_CONCURRENT_JOBS are already running
# wait here instead of failing with 503. Drained from _run_job's finally block.
_pending: "List[dict]" = []

_SAFE_GENE_RE = re.compile(r"^[A-Za-z0-9_.\-]+$")

OMICS_CHOICES = set(ae.OMICS_TYPES.keys())


def _dataset_catalog_exists(project_id: str) -> bool:
    """True when `project_id` resolves to an existing analysis sqlite (any hub or
    a live user upload). Unknown ids otherwise surface as opaque 500s deep in
    the engine — fail fast here with a 404 instead."""
    try:
        _, db_path = ae._db_path(project_id)
        return bool(db_path)
    except Exception:
        return False


class AnalysisJobRequest(BaseModel):
    dataset: str                      # project id, e.g. TCGA-BRCA / brca_metabric / GSE3494
    omics: str                        # Expr / Meth / CNA / MUT / Prot / Phospho / ...
    genes: List[str]                  # 1..50; >1 -> multi-gene average z-score
    clins: List[str]                  # clinical features (full field_meta set allowed)
    mode: str = "Independent"         # MUT mode


class UploadAnalysisRequest(BaseModel):
    """User-uploaded omics matrix + optional clinical table (JSON, not
    multipart — mirrors RecomTableInput). build_upload_db validates sizes and
    returns a user-facing error message on failure."""
    name: str = "My dataset"
    omics: str = "Expr"           # matrix-type bulk omics: Expr/Meth/CNA/Prot/Phospho/Acetyl/Glyco/Ubi
    transform: str = "log2x1"     # value transform applied at write time: log2x1 (raw/TPM -> log2(x+1)) | none (already log2 / z-score / beta / gistic)
    matrix_headers: List[str]     # [feature_col_label, sample_id, ...]
    matrix_rows: List[List[str]]  # cells; row[0] = feature (gene/probe), rest = values
    clin_headers: Optional[List[str]] = None   # [id_col_label, feature, ...]
    clin_rows: Optional[List[List[str]]] = None  # cells; row[0] = sample/patient id
    log2_normalized: bool = False     # legacy flag; kept for backward compat (transform wins)


class NetworkRequest(BaseModel):
    dataset: str                      # project id, e.g. TCGA-BRCA
    omics: str = "Expr"               # continuous omics layer for co-expression enrich
    genes: List[str]                  # seed genes (1..60)
    score: int = 400                  # STRING combined_score threshold
    shell: int = 1                    # PPI expansion hops (>=1 keeps direct links)
    cerna: bool = False               # include ceRNA (lncRNA sponge) layer
    enrich: bool = True               # attach in-dataset Spearman co-expression
    alpha: float = 0.5                # combined weight blend: alpha*STRING + (1-alpha)*|corr|
    expr_threshold: Optional[float] = None  # median omics cut-off for non-seed partners (None = per-omics default)
    filters: Optional[dict] = None          # optional toggles: kcore / seed_connected / pathway_coloc /
    max_nodes: int = 500                    # node cap for the rendered network (raise to export the full graph)
    clins: List[str] = []                   # clinical variables whose analysis per-gene associations boost edge weights
                                            # tf_coexp_min / string_channels[] / omnipath_filters[] /
                                            # corr_p_max


@router.post("/network")
async def network_analysis(req: NetworkRequest):
    """Multi-layer interaction network for the selected genes, enriched with
    in-dataset co-expression. Prior layers: STRING PPI/actions + OmniPath +
    regulation (TF-target / ligand-receptor / cellphone / cellchat) + optional
    ceRNA. Nodes are annotated from gene_anno.sqlite (nodetype / TF / ligand /
    receptor / cancer role / immune / drug target / pathways / GO / ...)."""
    if not req.genes:
        raise HTTPException(status_code=400, detail="genes required")
    if len(req.genes) > 60:
        raise HTTPException(status_code=400, detail="too many genes for network analysis (max 60)")
    if not _dataset_catalog_exists(req.dataset):
        raise HTTPException(status_code=404, detail=f"Dataset not found: {req.dataset}")
    try:
        from services.analysis import network_service as ns
        # build_network is CPU/sqlite-bound (STRING matches + co-expression
        # over the omics matrix) — run it off the event loop. Clamp shell /
        # max_nodes so oversized input cannot blow the service up.
        shell = max(1, min(req.shell, NETWORK_MAX_SHELL))
        max_nodes = max(1, min(req.max_nodes, NETWORK_MAX_NODES))
        return await asyncio.to_thread(
            ns.build_network, req.dataset, req.omics, req.genes,
            clins=req.clins or [], score=req.score, shell=shell, cerna=req.cerna,
            enrich=req.enrich, alpha=req.alpha, expr_threshold=req.expr_threshold,
            filters=req.filters, max_nodes=max_nodes,
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


class PathwayRequest(BaseModel):
    dataset: str
    omics: str = "Expr"
    genes: List[str]
    fdr: Optional[Dict[str, float]] = None   # gene -> min FDR from the analysis result
    ramp: Optional[List[str]] = None         # 5-colour palette ramp (low -> high), None = default


@router.post("/pathways")
async def pathway_analysis(req: PathwayRequest):
    """KEGG pathway mapping (pathview-style). Pathways with >= 5 hit genes are
    ranked by significance (min gene FDR) and the top 3 are rendered as
    KGML-based SVG with hit genes highlighted."""
    if not req.genes:
        raise HTTPException(status_code=400, detail="genes required")
    if not _dataset_catalog_exists(req.dataset):
        raise HTTPException(status_code=404, detail=f"Dataset not found: {req.dataset}")
    try:
        from services.analysis import pathway_service as ps
        # get_pathways runs KEGG-database lookups + SVG rendering — keep it
        # off the event loop so other endpoints (job polling) stay responsive.
        res = await asyncio.to_thread(
            ps.get_pathways, req.genes, fdr=req.fdr,
            dataset=req.dataset, omics=req.omics, ramp=req.ramp,
        )
        return {"dataset": req.dataset, "omics": req.omics, "pathways": res}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


class JobRegistry:
    def __init__(self) -> None:
        self._jobs: Dict[str, dict] = {}
        self._running = 0

    def create(self, job_id: str, job: dict) -> None:
        self._jobs[job_id] = job

    def get(self, job_id: str) -> Optional[dict]:
        self._cleanup()
        job = self._jobs.get(job_id)
        if job is None:
            return None
        if job["status"] in ("done", "failed") and job.get("expires_at", 0) < time.time():
            self._drop(job_id)
            return None
        return job

    def _drop(self, job_id: str) -> None:
        job = self._jobs.pop(job_id, None)
        if job:
            job["result"] = None

    def _cleanup(self) -> None:
        now = time.time()
        stale = [jid for jid, j in self._jobs.items()
                 if j["status"] in ("done", "failed") and j.get("expires_at", 0) < now]
        for jid in stale:
            self._drop(jid)

    def can_start(self) -> bool:
        return self._running < MAX_CONCURRENT_JOBS

    def inc(self) -> None:
        self._running += 1

    def dec(self) -> None:
        self._running = max(0, self._running - 1)


registry = JobRegistry()


# ── data endpoints ───────────────────────────────────────────────────────

@router.get("/datasets")
async def list_datasets():
    """All datasets across hubs with available omics and sample counts."""
    try:
        return {"total": len(ae.list_datasets()), "datasets": ae.list_datasets()}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/compute-gate")
async def compute_gate_status():
    """Diagnostics: how many heavy analyses are running vs queued on the
    global compute gate (services/compute_gate.py). Read-only; used to verify
    that a burst of heavy requests queues instead of saturating every core."""
    from services.analysis.compute_gate import gate_stats
    return gate_stats()


@router.get("/datasets/text-search")
async def text_search_datasets(q: str = "", limit: int = 50):
    """Free-text keyword search over the dedicated analysis catalog (own index, not the
    main search API). Used only by the Analysis page's dataset picker to auto-filter
    candidate datasets from a natural-language description."""
    if not q.strip():
        return {"query": q, "total": 0, "results": []}
    try:
        res = ae.text_search_datasets(q, min(limit, 100))
        return {"query": q, "total": len(res), "results": res}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/datasets/{project_id}/genes")
async def search_genes(project_id: str, omics: str = "Expr", q: str = "", limit: int = 30):
    """Search genes/features by prefix in the project's omics table.
    Frontend: found -> green check; not found -> red cross."""
    if omics not in OMICS_CHOICES:
        raise HTTPException(status_code=400, detail=f"unknown omics: {omics}")
    if not _dataset_catalog_exists(project_id):
        raise HTTPException(status_code=404, detail=f"Dataset not found: {project_id}")
    try:
        res = ae.search_genes(project_id, omics, q, min(limit, 100))
        if isinstance(res, dict):
            # Meth returns {"genes": [probe...], "items": [{probe, gene}...]}
            return {"omics": omics, **res}
        return {"omics": omics, "genes": res}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/datasets/{project_id}/clin")
async def list_clin(project_id: str):
    """Available clinical features for a dataset (from field_catalog)."""
    if not _dataset_catalog_exists(project_id):
        raise HTTPException(status_code=404, detail=f"Dataset not found: {project_id}")
    try:
        return {"project": project_id, "features": ae.list_clin_features(project_id)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/datasets/{project_id}/pathways")
async def list_pathways(project_id: str, collection: str = "", q: str = "", limit: int = 300):
    """MSigDB ssGSEA pathway gene sets of a dataset within one collection
    ('H:hallmark' or a raw prefix like 'HALLMARK'), filtered by substring q.
    Lets the Analysis page offer individual pathway entries instead of
    whole collections."""
    if not collection:
        raise HTTPException(status_code=400, detail="collection is required (e.g. H:hallmark, KEGG_)")
    if not _dataset_catalog_exists(project_id):
        raise HTTPException(status_code=404, detail=f"Dataset not found: {project_id}")
    try:
        items = ae.list_pathways(project_id, collection, q, min(limit, 1000))
        return {"project": project_id, "collection": collection, "query": q, "total": len(items), "items": items}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/datasets/{project_id}/omics-info")
async def omics_info(project_id: str):
    """Per-omics processing info (sample/feature counts + description) for a
    dataset, from the data-process catalog."""
    if not _dataset_catalog_exists(project_id):
        raise HTTPException(status_code=404, detail=f"Dataset not found: {project_id}")
    try:
        return ae.omics_info(project_id)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/omics-types")
async def omics_types():
    """Supported omics types with display labels."""
    return {"types": [{"key": k, "label": v[0]} for k, v in ae.OMICS_TYPES.items()]}


@router.post("/upload", status_code=201)
async def upload_analysis_data(req: UploadAnalysisRequest, request: Request, response: Response):
    """Upload a user expression matrix (+ optional clinical table) and build a
    private per-upload analysis sqlite in user_hub. Returns the upload summary incl.
    the synthetic dataset id ('<upload_id>__user') that analysis jobs accept like
    any catalog dataset. User data is never indexed; files expire with the job
    TTL (cleanup_expired_uploads runs lazily on every upload / job request)."""
    # Rate limiting for this endpoint is handled by the global middleware
    # (POST /api/analysis/upload rule) — do not re-check here, it would count
    # every request twice.
    cleanup_expired_uploads()
    upload_id = uuid.uuid4().hex
    try:
        # build_upload_db is CPU/sqlite-bound (parsing + log2 + BLOB encode) —
        # run it off the event loop so a large matrix cannot block job polling.
        info = await asyncio.to_thread(
            build_upload_db,
            upload_id, req.name, req.omics, req.transform,
            req.matrix_headers, req.matrix_rows,
            req.clin_headers, req.clin_rows,
            req.log2_normalized,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return info


@router.get("/gene-annot")
async def gene_annot(q: str = "", id_type: str = "symbol", limit: int = 20):
    """Human gene lookup & conversion (symbol / Entrez / alias / Ensembl / UniProt /
    RefSeq) backed by org.Hs.eg.db — powers the Analysis page's 'Gene Not Found?' modal."""
    if id_type not in ga.ID_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"unknown id_type: {id_type} (choose from {', '.join(sorted(ga.ID_TYPES))})",
        )
    if not q.strip():
        return {"query": q.strip(), "results": []}
    try:
        return {"query": q.strip(), "results": ga.lookup(q, id_type, min(limit, 50))}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ── async job endpoints ──────────────────────────────────────────────────

def _drain_queue() -> None:
    """Start queued jobs as soon as concurrency frees up (FIFO)."""
    while _pending and registry.can_start():
        job = _pending.pop(0)
        registry.inc()
        asyncio.get_event_loop().create_task(_run_job(job))


async def _run_job(job: dict):
    try:
        req = job["req"]
        job["status"] = "running"
        # stage-based progress: run_ocea reports completed analysis modules via
        # the progress_fn callback (15 stages — one per result module), polled
        # by the frontend progress bar
        job["total"] = 15
        job["done"] = 0

        def progress_fn(done: int, total: int):
            job["total"] = total
            job["done"] = done
            job["progress"] = int(done / total * 100)

        result = await asyncio.wait_for(
            asyncio.to_thread(
                ae.run_ocea, req.dataset, req.omics, req.genes, req.clins, req.mode, progress_fn
            ),
            timeout=JOB_RUN_TIMEOUT_SECONDS,
        )
        if "error" in result:
            job["status"] = "failed"
            job["error"] = result["error"]
        else:
            job["status"] = "done"
            job["result"] = result
            # A job can legitimately finish with empty core panels when the
            # chosen clins have too few samples per group. Log it so a
            # "done but nothing shown" report can be traced to its inputs
            # instead of being an unexplained empty page.
            if not (result.get("ocea") or result.get("group_diff")):
                print(f"[Analysis] job {job['job_id']} {req.dataset}/{req.omics} finished with "
                      f"empty core panels (genes={len(req.genes)}, clins={len(req.clins)})",
                      flush=True)
        job["progress"] = 100
        job["done"] = job["total"]
        job["expires_at"] = time.time() + JOB_TTL_SECONDS
    except (asyncio.TimeoutError, TimeoutError) as e:
        # wait_for cancelled the coroutine after the budget ran out. The
        # underlying executor thread may still finish in the background, but
        # its result is discarded — the registry stays consistent (dec below).
        job["status"] = "failed"
        job["error"] = (f"Analysis exceeded the {JOB_RUN_TIMEOUT_SECONDS // 60}-minute "
                        "time budget and was cancelled")
        job["expires_at"] = time.time() + JOB_TTL_SECONDS
        print(f"[Analysis] job {job['job_id']} timed out after {JOB_RUN_TIMEOUT_SECONDS}s")
    except Exception as e:
        job["status"] = "failed"
        job["error"] = str(e)
        job["expires_at"] = time.time() + JOB_TTL_SECONDS
        print(f"[Analysis] job {job['job_id']} failed: {e}")
    finally:
        registry.dec()
        _drain_queue()


@router.post("/jobs", status_code=202)
async def create_analysis_job(req: AnalysisJobRequest):
    """Submit an analysis. Returns {job_id} immediately; poll until done."""
    cleanup_expired_uploads()   # lazy sweep: uploaded sqlite files outlive job TTL by design
    if req.omics not in OMICS_CHOICES:
        raise HTTPException(status_code=400, detail=f"unknown omics: {req.omics}")
    # uploaded datasets: the requested omics must match the matrix that was
    # actually uploaded (a user may only submit an Expr upload, but a crafted
    # API call could ask for Meth and silently get "no data" — fail early and
    # explain instead)
    base_id, hub_hint = ae._split_id(req.dataset)
    if hub_hint == 'user':
        import sqlite3
        upath = os.path.join(UPLOAD_DIR, f'{base_id}.sqlite')
        if not os.path.exists(upath):
            raise HTTPException(
                status_code=400,
                detail='This uploaded dataset has expired (data is deleted 2 hours after upload). Please re-upload it.',
            )
        table = UPLOAD_OMICS.get(req.omics, ('',))[0]
        try:
            con = sqlite3.connect(upath)
            ok = bool(con.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone())
            con.close()
        except Exception:
            ok = False
        if not ok:
            raise HTTPException(
                status_code=400,
                detail=f'This uploaded dataset does not contain {req.omics} data — it was uploaded with a different '
                       'omics level. Re-upload the correct matrix or switch the omics type.',
            )
    elif not _dataset_catalog_exists(req.dataset):
        # fail fast on a misspelled dataset id: instead of running a full job
        # that completes 'done' with empty panels, reject at submit time
        raise HTTPException(status_code=404,
                            detail=f'Dataset not found: {req.dataset}. It may have expired — re-select it in the dataset picker.')
    genes = [g.strip() for g in req.genes if g.strip() and _SAFE_GENE_RE.match(g.strip())]
    if not genes:
        raise HTTPException(status_code=400, detail="No valid genes provided")
    if len(genes) > MAX_GENES:
        raise HTTPException(status_code=400, detail=f"Too many genes (max {MAX_GENES})")
    clins = [c.strip() for c in req.clins if c.strip()]
    if not clins:
        raise HTTPException(status_code=400, detail="No clinical features provided")
    if len(clins) > MAX_CLINS:
        raise HTTPException(status_code=400, detail=f"Too many clinical features (max {MAX_CLINS})")
    if len(genes) * len(clins) > MAX_GENE_CLIN_PAIRS:
        raise HTTPException(
            status_code=400,
            detail=f"Too many gene × clinical combinations (max {MAX_GENE_CLIN_PAIRS}; got {len(genes)} genes × {len(clins)} features)",
        )
    if hub_hint != 'user':
        # validate the clinical features against the dataset's field_catalog;
        # a typo here would otherwise run all 15 analysis stages and come back
        # 'done' with every result panel empty
        catalog = await asyncio.to_thread(ae.list_clin_features, req.dataset)
        available = {f['feature'] for f in catalog}
        missing = [c for c in clins if c not in available]
        if missing:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown clinical feature(s): {', '.join(missing[:8])} — choose from this dataset's clinical feature list",
            )
    if req.mode not in ("Independent", "Co-occurrence", "Mutual-exclusion"):
        raise HTTPException(status_code=400, detail="unknown mode")

    job_id = uuid.uuid4().hex
    job = {
        "job_id": job_id,
        "status": "queued",
        "total": None,
        "done": 0,
        "progress": 0,
        "created_at": time.time(),
        "expires_at": None,
        "error": None,
        "result": None,
        "req": req,
    }
    if not registry.can_start() and len(_pending) >= MAX_QUEUE:
        raise HTTPException(
            status_code=429,
            detail=f"Analysis queue is full ({MAX_QUEUE} jobs waiting); try again in a few minutes",
        )
    registry.create(job_id, job)
    if registry.can_start():
        registry.inc()
        asyncio.get_event_loop().create_task(_run_job(job))
        return {"job_id": job_id, "status": "queued", "poll_url": f"/api/analysis/jobs/{job_id}", "position": 0}
    _pending.append(job)
    return {"job_id": job_id, "status": "queued", "poll_url": f"/api/analysis/jobs/{job_id}", "position": len(_pending)}


@router.get("/jobs/{job_id}")
async def get_analysis_job(job_id: str):
    """Poll job status."""
    cleanup_expired_uploads()
    job = registry.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found or expired")
    return {
        "job_id": job["job_id"],
        "status": job["status"],
        "total": job["total"],
        "done": job.get("done", 0),
        "progress": job["progress"],
        "created_at": job["created_at"],
        "expires_at": job.get("expires_at"),
        "error": job.get("error"),
        "position": next((i + 1 for i, j in enumerate(_pending) if j["job_id"] == job_id), 0)
        if job["status"] == "queued" else None,
    }


@router.get("/jobs/{job_id}/result")
async def get_analysis_result(job_id: str):
    """Fetch the analysis result JSON (only when done)."""
    job = registry.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found or expired")
    if job["status"] != "done":
        raise HTTPException(status_code=409, detail=f"Job status is {job['status']}, not done")
    return job["result"]


class GseaTickRequest(BaseModel):
    project: str
    omics: str = "Expr"
    clin: str
    target: int = 300
    group_a: Optional[str] = None   # explicit contrast level A (auto High/Low when omitted)
    group_b: Optional[str] = None   # explicit contrast level B


@router.post("/gsea/tick")
async def gsea_tick(req: GseaTickRequest):
    """Salami-sliced GSEA: one call advances one batch of permutations for a
    single clinical contrast (first call: 10 perms ~2s, then 20 per call until
    `target`). The interface can render the preliminary results immediately and
    poll until status == 'done'. group_a/group_b pin the two clinical levels
    compared (default: automatic High/Low pick). Only Expr omics is supported
    today."""
    if req.omics not in OMICS_CHOICES:
        raise HTTPException(status_code=400, detail=f"unknown omics: {req.omics}")
    if not req.clin.strip():
        raise HTTPException(status_code=400, detail="No clinical feature provided")
    target = max(10, min(req.target or 300, 1000))
    res = await asyncio.to_thread(ae.gsea_tick, req.project, req.omics, req.clin.strip(),
                                  target, req.group_a, req.group_b)
    if res.get("status") == "error":
        raise HTTPException(status_code=422, detail="GSEA cannot run for this dataset / clinical variable")
    return res


class GseaContrastsRequest(BaseModel):
    project: str
    omics: str = "Expr"


@router.post("/gsea/contrasts")
async def gsea_contrasts(req: GseaContrastsRequest):
    """Every selectable (clin, groupA, groupB) contrast for GSEA on this
    dataset: pairwise level combinations for categorical variables (2 levels ->
    1, 3 -> 3, ...), single High vs Low for numeric ones, each with the patient
    counts in the expression matrix."""
    if req.omics not in OMICS_CHOICES:
        raise HTTPException(status_code=400, detail=f"unknown omics: {req.omics}")
    contrasts = await asyncio.to_thread(ae.gsea_contrasts, req.project, req.omics)
    return {"project": req.project, "omics": req.omics, "contrasts": contrasts}


class EmbeddingRequest(BaseModel):
    project: str
    omics: str = "Expr"
    method: str = "pca"                 # pca | umap
    clin: Optional[str] = None          # clinical feature to colour samples by


@router.post("/embedding")
async def embedding(req: EmbeddingRequest):
    """3D sample embedding (PCA / UMAP) of the expression matrix — top-2000
    most variable genes (z-scored), every sample kept (precomputed offline,
    no subsampling), optional clinical labels attached for colouring. Cached
    per (project, omics, method), so switching the clinical colouring never
    recomputes. Expr omics only."""
    if req.method not in ('pca', 'umap'):
        raise HTTPException(status_code=400, detail="method must be 'pca' or 'umap'")
    if req.omics not in OMICS_CHOICES:
        raise HTTPException(status_code=400, detail=f"unknown omics: {req.omics}")
    try:
        res = await asyncio.to_thread(ae.embedding, req.project, req.omics,
                                      req.method, req.clin)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if res is None:
        raise HTTPException(status_code=422, detail="Embedding unavailable for this dataset / omics layer")
    return res


# ── Spatial transcriptomics (Integrative_hub slide data) ───────────────
from services.analysis import spatial_engine as se


@router.get("/spatial/{dataset}/samples")
async def spatial_samples(dataset: str):
    """Slide (sample) list with clinical metadata for a spatial dataset.
    404 when the dataset has no slide-level spatial structure."""
    if not se.is_spatial(dataset):
        raise HTTPException(status_code=404,
                            detail="No spatial (slide-level) data for this dataset")
    def _payload():
        return {"dataset": dataset, "slides": se.slide_samples(dataset),
                "major_types": se.major_types(dataset),
                "raw_types": se.raw_types(dataset),
                "deconv_slides": len(se.composition_by_sample(dataset)),
                "frac_cols": se._frac_cols(dataset),
                "caps": se.spatial_caps(dataset)}
    return await asyncio.to_thread(_payload)


@router.get("/spatial/{dataset}/slide")
async def spatial_slide(dataset: str, sample: str, genes: Optional[str] = None):
    """One slide: spot coords + major cell type (+ per-gene UMI when genes are
    given as a comma-separated list)."""
    if not se.is_spatial(dataset):
        raise HTTPException(status_code=404,
                            detail="No spatial (slide-level) data for this dataset")
    gl = [g.strip() for g in (genes or '').split(',') if g.strip()]
    spots = await asyncio.to_thread(se.slide_spots, dataset, sample, gl or None)
    if not spots.get('xs'):
        # Unknown slide id (or a slide whose units were never imported): an
        # empty 200 would let the UI draw a blank tissue map with no reason.
        raise HTTPException(status_code=404,
                            detail=f"Slide {sample} not found in {dataset}")
    return {"dataset": dataset, "sample": sample, **spots}


@router.get("/spatial/{dataset}/boundary")
async def spatial_boundary(dataset: str, sample: str, thr: float = 0.4):
    """Tumor–stroma interface per spot (three classes: Tumor cell-dominant /
    Boundary / Normal cell-dominant), following ccRCC_analysis_src.R: tumour
    score = Malignant + SEM1_tumor_cells (deconvolution), > thr (default 0.4)
    = tumour; Boundary = normal spot adjacent to a tumour spot. Labels align
    with the /slide response (ORDER BY unit_id)."""
    if not se.is_spatial(dataset):
        raise HTTPException(status_code=404,
                            detail="No spatial (slide-level) data for this dataset")
    labels, mode = await asyncio.to_thread(
        se.tumor_stroma_interface, dataset, sample, thr)
    return {"dataset": dataset, "sample": sample, "thr": thr, "mode": mode, "labels": labels}


@router.get("/spatial/{dataset}/lr")
async def spatial_lr(dataset: str, sample: str, genes: str, top: int = 20):
    """Cell–cell communication (ligand–receptor) scores on one slide: for the
    given genes (as ligand or receptor), every matching L–R pair is scored as
    Σ over adjacent spot pairs of ligand(i)·receptor(j), both directions,
    averaged per adjacent pair. L–R reference: PairsLigRec ∪ OmniPath
    ligand→receptor (OmniPath.sqlite lr_pairs)."""
    if not se.is_spatial(dataset):
        raise HTTPException(status_code=404,
                            detail="No spatial (slide-level) data for this dataset")
    gl = [g.strip() for g in genes.split(',') if g.strip()]
    if not gl:
        raise HTTPException(status_code=400, detail="genes required")
    pairs = await asyncio.to_thread(se.lr_scores, dataset, sample, gl, max(1, min(100, top)))
    return {"dataset": dataset, "sample": sample, "genes": gl, "pairs": pairs}


@router.get("/spatial/{dataset}/moran")
async def spatial_moran(dataset: str, sample: str, genes: str):
    """Spatial autocorrelation (Moran's I) per gene on one slide, using the
    unit_adj adjacency as the spatial weight; p from a permutation test."""
    if not se.is_spatial(dataset):
        raise HTTPException(status_code=404,
                            detail="No spatial (slide-level) data for this dataset")
    gl = [g.strip() for g in genes.split(',') if g.strip()]
    if not gl:
        raise HTTPException(status_code=400, detail="genes required")
    moran = await asyncio.to_thread(se.moran_i, dataset, sample, gl)
    return {"dataset": dataset, "sample": sample, "moran": moran}


@router.get("/spatial/{dataset}/lr_heatmap")
async def spatial_lr_heatmap(dataset: str, sample: str, genes: str, top: int = 10):
    """Cell-type pair heatmap for L–R communication on one slide: score
    decomposed by sender spot's major cell type × receiver spot's major cell
    type (both directions), top pairs by score."""
    if not se.is_spatial(dataset):
        raise HTTPException(status_code=404,
                            detail="No spatial (slide-level) data for this dataset")
    gl = [g.strip() for g in genes.split(',') if g.strip()]
    if not gl:
        raise HTTPException(status_code=400, detail="genes required")
    pairs = await asyncio.to_thread(se.lr_type_heatmap, dataset, sample, gl, max(1, min(30, top)))
    return {"dataset": dataset, "sample": sample, "pairs": pairs}


@router.get("/spatial/{dataset}/lr_clin")
async def spatial_lr_clin(dataset: str, clin: str, genes: str, top: int = 20):
    """L–R communication across slides compared between the two clinical
    groups of `clin` (numeric -> median split): per-slide per-adjacent-pair
    scores, Mann-Whitney U per L–R pair, sorted by p."""
    if not se.is_spatial(dataset):
        raise HTTPException(status_code=404,
                            detail="No spatial (slide-level) data for this dataset")
    gl = [g.strip() for g in genes.split(',') if g.strip()]
    if not gl:
        raise HTTPException(status_code=400, detail="genes required")
    res = await asyncio.to_thread(se.lr_clin_compare, dataset, clin, gl, max(1, min(100, top)))
    # frontend SpatialTab expects the dataset key at the top level (contract:
    # {dataset, sample?, clin, levels, pairs}); lr_clin_compare scopes to slides.
    return {"dataset": dataset, **res}


@router.get("/spatial/{dataset}/module")
async def spatial_module(dataset: str, sample: str, genes: str):
    """Per-spot module score (mean log1p UMI) over a comma-separated gene set."""
    if not se.is_spatial(dataset):
        raise HTTPException(status_code=404,
                            detail="No spatial (slide-level) data for this dataset")
    gl = [g.strip() for g in genes.split(',') if g.strip()]
    if not gl:
        raise HTTPException(status_code=400, detail="genes required")
    scores = await asyncio.to_thread(se.module_score, dataset, sample, gl)
    return {"dataset": dataset, "sample": sample, "genes": gl, "scores": scores}


@router.get("/spatial/{dataset}/composition")
async def spatial_composition(dataset: str, celltype: str, clin: str):
    """2.1: sample-aggregated cell-type fraction vs a numeric/binary clinical
    variable — Spearman rho + p + per-sample points."""
    if not se.is_spatial(dataset):
        raise HTTPException(status_code=404,
                            detail="No spatial (slide-level) data for this dataset")
    res = await asyncio.to_thread(se.composition_clin_corr, dataset, celltype, clin)
    if not res:
        raise HTTPException(
            status_code=422,
            detail="Composition × clinical correlation not computable "
                   "(check celltype / clinical variable; numeric or two-level "
                   "clinical values are required)")
    return res


@router.get("/spatial/{dataset}/pairwise")
async def spatial_pairwise(dataset: str, ct_a: str, ct_b: str,
                           group: Optional[str] = None):
    """2.2: per-slide spot-level Spearman rho between two TME cell-type
    fractions (tumour-excluded, ccRCC_analysis_src.R "13.4"), one rho per
    slide, grouped by a clinical variable when given."""
    if not se.is_spatial(dataset):
        raise HTTPException(status_code=404,
                            detail="No spatial (slide-level) data for this dataset")
    res = await asyncio.to_thread(se.pairwise_rho, dataset, ct_a, ct_b, group)
    if not res.get('slides'):
        raise HTTPException(status_code=422,
                            detail="Pairwise rho not computable (check celltype columns)")
    return res


# ── Single-cell RNA (Integrative_hub cell-level data) ─────────────────
from services.analysis import sc_rna_engine as sce


def _require_sc_rna(dataset: str):
    if not sce.is_sc_rna(dataset):
        raise HTTPException(status_code=404,
                            detail="No scRNA (cell-level) data for this dataset")


@router.get("/sc_rna/{dataset}/meta")
async def sc_rna_meta(dataset: str):
    """Meta-cell UMAP overview: every meta-cell + top/sub cell type."""
    _require_sc_rna(dataset)
    res = await asyncio.to_thread(sce.meta_cells, dataset)
    return {"dataset": dataset, **res}


@router.get("/sc_rna/{dataset}/lineages")
async def sc_rna_lineages(dataset: str):
    """Lineages with cell counts + sub cell types (for the sub-UMAP picker)."""
    _require_sc_rna(dataset)
    lineages = await asyncio.to_thread(sce.lineages, dataset)
    return {"dataset": dataset, "lineages": lineages}


@router.get("/sc_rna/{dataset}/sub_umap")
async def sc_rna_sub_umap(dataset: str, lineage: str):
    """Per-lineage re-clustered UMAP: coords + celltype_sub (indexed)."""
    _require_sc_rna(dataset)
    res = await asyncio.to_thread(sce.sub_umap, dataset, lineage)
    return {"dataset": dataset, **res}


@router.get("/sc_rna/{dataset}/full_umap")
async def sc_rna_full_umap(dataset: str, lineage: str):
    """Lineage cells projected onto the full-dataset UMAP (cells.umap_1/2),
    i.e. the same coordinates as the meta-cell overview."""
    _require_sc_rna(dataset)
    res = await asyncio.to_thread(sce.full_umap, dataset, lineage)
    return {"dataset": dataset, **res}


@router.get("/sc_rna/{dataset}/meta_values")
async def sc_rna_meta_values(dataset: str, genes: str, mode: str = 'expr'):
    """Per-meta-cell colour values: single-gene log1p (mode='expr') or
    multi-gene module score (mode='module')."""
    _require_sc_rna(dataset)
    if mode not in ('expr', 'module'):
        raise HTTPException(status_code=400, detail="mode must be 'expr' or 'module'")
    gl = [g.strip() for g in genes.split(',') if g.strip()]
    if not gl:
        raise HTTPException(status_code=400, detail="genes required")
    res = await asyncio.to_thread(sce.meta_values, dataset, gl, mode)
    return {"dataset": dataset, **res}


@router.get("/sc_rna/{dataset}/cell_values")
async def sc_rna_cell_values(dataset: str, lineage: str, genes: str, mode: str = 'expr'):
    """Per-cell colour values inside one lineage (expr or module)."""
    _require_sc_rna(dataset)
    if mode not in ('expr', 'module'):
        raise HTTPException(status_code=400, detail="mode must be 'expr' or 'module'")
    gl = [g.strip() for g in genes.split(',') if g.strip()]
    if not gl:
        raise HTTPException(status_code=400, detail="genes required")
    res = await asyncio.to_thread(sce.cell_values, dataset, lineage, gl, mode)
    return {"dataset": dataset, **res}


@router.get("/sc_rna/{dataset}/composition")
async def sc_rna_composition(dataset: str, celltype: str, clin: str):
    """2.1: sample-level celltype_sub fraction vs a two-level clinical
    variable — Spearman rho + p + per-sample points."""
    _require_sc_rna(dataset)
    res = await asyncio.to_thread(sce.composition_clin_corr, dataset, celltype, clin)
    if not res:
        raise HTTPException(
            status_code=422,
            detail="Composition × clinical correlation not computable "
                   "(check celltype / clinical variable; two-level clinical "
                   "values are required)")
    return res


@router.get("/sc_rna/{dataset}/composition_group")
async def sc_rna_composition_group(dataset: str, celltype: str, clin: str):
    """2.2: per-sample celltype_sub fraction grouped by clinical level
    (box + jitter)."""
    _require_sc_rna(dataset)
    res = await asyncio.to_thread(sce.composition_group, dataset, celltype, clin)
    if not res.get('slides'):
        raise HTTPException(
            status_code=422,
            detail="Composition by clinical group not computable "
                   "(check celltype / clinical variable)")
    return res


@router.get("/sc_rna/{dataset}/meta_qc")
async def sc_rna_meta_qc(dataset: str):
    """Per-meta-cell QC metrics (n_counts / n_genes / percent_mt /
    percent_rb, means of the contained cells) for UMAP colouring."""
    _require_sc_rna(dataset)
    metrics = await asyncio.to_thread(sce.meta_qc, dataset)
    return {"dataset": dataset, "metrics": metrics}


@router.get("/sc_rna/{dataset}/composition_stacked")
async def sc_rna_composition_stacked(dataset: str):
    """Per-sample cell-type composition at both levels (lineage and
    celltype_sub) for stacked-bar views."""
    _require_sc_rna(dataset)
    res = await asyncio.to_thread(sce.composition_stacked, dataset)
    return {"dataset": dataset, **res}


@router.get("/sc_rna/{dataset}/marker_heatmap")
async def sc_rna_marker_heatmap(dataset: str, top_n: int = 8, clin: str = 'pre_post_ICB'):
    """Top marker genes per celltype_top + their sample-level mean log1p
    expression matrix (gene_stats), samples annotated with the clin group."""
    _require_sc_rna(dataset)
    res = await asyncio.to_thread(sce.marker_heatmap, dataset, max(1, min(30, top_n)), clin)
    return {"dataset": dataset, **res}


@router.get("/sc_rna/{dataset}/violin")
async def sc_rna_violin(dataset: str, gene: str):
    """Per-cell-type log1p-expression density curves (violin shapes) for a
    gene, at the major and sub cell-type level."""
    _require_sc_rna(dataset)
    res = await asyncio.to_thread(sce.gene_violin, dataset, gene)
    return {"dataset": dataset, **res}
