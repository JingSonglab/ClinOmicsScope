"""
spatial_engine.py -- spatial transcriptomics analysis for Integrative_hub
datasets (ccRCC_spatial slide-level data; scRNA datasets report no spatial
structure and are detected as non-spatial).

Schema notes (ccRCC_spatial.sqlite):
  units(unit_id, sample_id, x, y, major_cell_type, cell_type_raw, n_counts,
        n_genes, is_tissue, barcode)          -- one row per spot
  cell_frac(unit_id, <10 cell-type fractions>) -- spot deconvolution
  expr(gene, nnz, idx, val)                    -- sparse: idx = int32 unit_id,
                                                 val = int32 UMI count
  gene_stats(sample_id, gene, mean_log1p, sd_log1p) -- sample-level aggregates
  samples(sample_id, <clinical columns>)       -- slide-level clinical metadata

Provided views:
  - slide browsing: per-slide spots (coords + major cell type) with optional
    per-gene UMI expression and multi-gene module score (mean log1p UMI)
  - 2.1 composition vs clinical: sample-aggregated cell-type fraction against a
    numeric/binary clinical variable, Spearman rho + p + per-sample points
  - 2.2 pairwise composition rho: per-slide spot-level Spearman between two
    cell-type fractions (or a module score), one rho per slide, then grouped
    by a clinical variable for box+jitter display
"""
import math
import os
import sqlite3
import threading
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from typing import Any, Dict, List, Optional, Tuple

from services.analysis.compute_gate import heavy

# Roots come from config (module may move into a subpackage).
from config import DATA_HUB_DIR, DATASET_AGG_DIR

PROJECT_ROOT = str(DATASET_AGG_DIR.parent)
DATA_HUB = str(DATA_HUB_DIR)

# spot-level cell-type fraction columns (cell_frac), in canonical order.
# These are ccRCC-specific: the hub now hosts ten spatial datasets, each with
# its own cell_frac schema (different column sets — and some datasets with no
# cell_frac at all — see _frac_cols). This list is kept as the fallback order
# used when a dataset has no deconvolution, so old call sites keep working.
FRAC_COLS = ['B.cells', 'Endothelial.cells', 'Epithelial.cells', 'Fibroblasts',
             'Malignant', 'Mast.cells', 'Myeloid', 'Plasma.cells',
             'SEM1_tumor_cells', 'TNK.cells']

# tumour compartments excluded from TME composition (see ccRCC_analysis_src.R
# "13.4": adjusted TME fraction = type / (total - STcascade.cell - malignant)).
# Retained for the ccRCC case; new datasets resolve their tumour compartment
# per dataset (_tumor_frac_cols).
TME_FRAC_EXCLUDE = {'Malignant', 'SEM1_tumor_cells'}
TME_MAJOR_EXCLUDE = {'Tumor'}

# clinical columns usable as a numeric/binary axis for 2.1 (legacy ccRCC
# defaults — new datasets are auto-detected numerically by value type)
NUMERIC_CLIN = {'age', 'bmi', 'tumor_grade', 'tumor_size_mm'}
# clinical columns usable as a group axis for 2.2 (legacy ccRCC defaults)
GROUP_CLIN = ['icb_status', 'tissue_type', 'sample_type', 'icb_agent',
              'clinical_stage', 'pT_stage', 'sex', 'smoking_status']

# ── ligand–receptor reference (regulation edges sqlite) ──────────────────
# regulation_edges.sqlite holds the full L–R reference: ligrec_pair
# (PairsLigRec) ∪ cellphone_pair (CellPhoneDB, is_ppi=0) ∪
# cellchat_interaction (CellChat) — all three integrated by the build step.
_LR_DB = os.path.join(PROJECT_ROOT, 'Dataset_aggregated', 'Interactions',
                      'regulation', 'regulation_edges.sqlite')
import threading

import zstandard

# ZstdDecompressor instances are NOT thread-safe. FastAPI runs sync endpoints
# in a worker-thread pool, so a single shared instance intermittently failed
# with `ZstdError: Src size is incorrect` when two slide requests (e.g. Moran +
# L-R) decompressed concurrently. Keep one decompressor per thread.
_DCTX_LOCAL = threading.local()


def _dctx() -> 'zstandard.ZstdDecompressor':
    ctx = getattr(_DCTX_LOCAL, 'dctx', None)
    if ctx is None:
        ctx = zstandard.ZstdDecompressor()
        _DCTX_LOCAL.dctx = ctx
    return ctx

# ── process-lifetime caches for static data ──────────────────────────────
# Index-time facts (L–R reference, slide clinical table, cell-type
# vocabularies, sample-aggregated fractions) never change at runtime, so they
# are computed once per process and rebuilt on restart — matching the backend
# cache policy (see sc_rna_engine, filters, analysis_engine). Every returned
# object is treated as read-only by all callers.
_LR_PAIRS_CACHE: Optional[List[Tuple[str, str]]] = None
_SLIDE_SAMPLES_CACHE: Dict[str, List[dict]] = {}
# Widest genes of a dataset (highest nnz), used to test whether a slide has any
# per-spot expression at all. A slide can exist in `units`/`gene_stats` while its
# expression matrix was never written to `expr` (headneck_HNSCC_spatial ships 18
# Visium slides like this); every spot-level view then renders as a flat zero map,
# which reads as "nothing is expressed" instead of "no data". Two probe genes keep
# the test cheap (idx holds at most one entry per spot) and biased towards
# "has data" so a real slide is never reported as empty by mistake.
_EXPR_PROBE_CACHE: Dict[str, List['np.ndarray']] = {}
# Per-slide spatial context cache: adjacency (pair index array), unit ids,
# per-gene expression, Moran's I permutation table and the slide's dominant
# cell types. All of these are slide-static, so building them once and
# sharing them across lr_scores / lr_type_heatmap / moran_i turns the three
# endpoints into near-repeats on the same slide. LRU on (dataset, sample)
# with a small cap so a huge slide (perms alone is ~330 MB int32 on escc)
# is evicted as soon as the user browses another slide.
_SLIDE_CTX_CACHE: OrderedDict[Tuple[str, str], Dict[str, Any]] = OrderedDict()
_SLIDE_CTX_MAX = 2
# tumour–stroma interface labels per slide (thr=0.4 default, the only thr
# the L–R module uses; the router's /boundary may pass other thresholds and
# is covered by the same key).
_TSI_CACHE: Dict[Tuple[str, str, float], Tuple[List[str], str]] = {}
# Moran's I permutation tables are the largest per-slide object (n_perm ×
# n_spots int32 — ~330 MB at 199 perms on the 546k-spot colonrectal slide), so
# they deliberately do NOT live in the slide ctx: two cached slides would pin
# ~0.7 GB. A single-slot LRU keeps only the most recent slide's table
# resident (~1 slide of perms at peak), and regeneration is deterministic
# (fixed rng seed 7), so an eviction never changes the reported p-values.
_PERMS_CACHE: OrderedDict[Tuple[str, str], np.ndarray] = OrderedDict()
# Global gate for the Moran permutation run. Each run spawns a small thread
# pool and holds a n_perm × n_spots int32 permutation table, so unbounded
# concurrency multiplies both CPU (8 cores saturated at 3 simultaneous
# slides) and RSS (one table per concurrent run). Two runs may proceed at
# once; further requests queue here instead of piling threads and tables up.
_MORAN_SEM = threading.Semaphore(2)
_MORAN_NTHR = 3      # worker threads per run (keeps a run at ~3 cores)
_MORAN_NCHUNK = 4    # flat (gene, perm-chunk) tasks — balances genes of very different s2
_MAJOR_TYPES_CACHE: Dict[str, List[str]] = {}
_RAW_TYPES_CACHE: Dict[str, List[str]] = {}
_COMP_BY_SAMPLE_CACHE: Dict[str, Dict[str, Dict[str, float]]] = {}
_COMP_MAJOR_CACHE: Dict[str, Dict[str, Dict[str, float]]] = {}
_COMP_RAW_CACHE: Dict[str, Dict[str, Dict[str, float]]] = {}

# ── per-dataset deconvolution / tumour-compartment facts ─────────────────
# The hub used to be a single ccRCC dataset; it now hosts ten spatial
# datasets, each with its own cell_frac schema (different column sets, some
# datasets without cell_frac at all) and its own tumour compartment. The
# deconvolution columns are therefore read per dataset (PRAGMA table_info),
# and the tumour compartment is resolved from a per-dataset table with a
# name-pattern fallback so future datasets degrade gracefully instead of
# crashing.
_FRAC_COLS_CACHE: Dict[str, List[str]] = {}
_TABLE_CACHE: Dict[str, frozenset] = {}

# cell_frac columns treated as the tumour compartment, keyed by dataset.
# Datasets NOT listed here fall back to a name-pattern rule (column names
# containing 'malignant' or 'tumor').
_FRAC_TUMOR_OVERRIDE: Dict[str, List[str]] = {
    'ccRCC_spatial': ['Malignant', 'SEM1_tumor_cells'],
    # escc stores BOTH the fine and the coarse tumour column, and they are
    # numerically identical (Malignant == ESCCmalignant on every row); listing
    # both would double-count the tumour fraction (score up to 2x, rebase
    # denominator 1-2x could go negative, boundary thr=0.4 silently becomes
    # 0.2). Keep only the fine-grained column.
    'escc_spatial': ['ESCCmalignant'],
}

# cell_frac columns that are NOT TME even though they are not tumour columns —
# same double-storage mechanism as above: the coarse tumour duplicate that the
# override dropped would otherwise leak into the TME set and be shown / rebased
# as a TME cell type.
_FRAC_TME_EXCLUDE: Dict[str, set] = {
    'escc_spatial': {'Malignant'},
}

# major_cell_type labels counted as tumour when a dataset has no deconvolution
# tumour signal (the boundary's 'major' mode). Datasets whose epithelial label
# mixes normal and tumour cells (e.g. colon) are intentionally absent, so the
# boundary stays honest instead of over-calling every epithelial spot.
_MAJOR_TUMOR_OVERRIDE: Dict[str, set] = {
    'ccRCC_spatial': {'Tumor'},
    'colonrectal_mus_spatial': {'Epithelial_Tumor'},
    'escc_spatial': {'Malignant'},
    'headneck_HNSCC_spatial': {'Epithelial'},
    'headneck_NPC_spatial': {'Epithelial'},
    'headneck_OPSCC_spatial': {'Epithelial'},
    'headneck_OSCC_spatial': {'Epithelial'},
}


def _tables(dataset: str) -> frozenset:
    """Table names of one Integrative_hub dataset (cached per process — the
    schema is static after the build step)."""
    cached = _TABLE_CACHE.get(dataset)
    if cached is not None:
        return cached
    try:
        con = _connect(dataset)
        try:
            cached = frozenset(r[0] for r in con.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"))
        finally:
            con.close()
    except FileNotFoundError:
        cached = frozenset()
    _TABLE_CACHE[dataset] = cached
    return cached


def has_table(dataset: str, table: str) -> bool:
    return table in _tables(dataset)


def _frac_cols(dataset: str) -> List[str]:
    """cell_frac column names of one dataset, database order (unit_id
    excluded). [] when the dataset has no deconvolution table."""
    cached = _FRAC_COLS_CACHE.get(dataset)
    if cached is not None:
        return cached
    out: List[str] = []
    if 'cell_frac' in _tables(dataset):
        con = _connect(dataset)
        try:
            out = [r[1] for r in con.execute('PRAGMA table_info(cell_frac)')
                   if r[1] != 'unit_id']
        finally:
            con.close()
    _FRAC_COLS_CACHE[dataset] = out
    return out


def _tumor_frac_cols(dataset: str) -> List[str]:
    """cell_frac columns treated as the tumour compartment (excluded from the
    TME re-base, used by the boundary). Falls back to the name-pattern rule
    for datasets without an explicit override."""
    if dataset in _FRAC_TUMOR_OVERRIDE:
        cols = _frac_cols(dataset)
        return [c for c in _FRAC_TUMOR_OVERRIDE[dataset] if c in cols]
    return [c for c in _frac_cols(dataset)
            if 'malignant' in c.lower() or 'tumor' in c.lower()]


def _tme_frac_cols(dataset: str) -> List[str]:
    """cell_frac columns treated as the TME compartment: every frac column
    minus the tumour columns minus explicit TME exclusions (coarse tumour
    duplicates such as escc's 'Malignant' must not be shown/rebased as TME)."""
    tcols = set(_tumor_frac_cols(dataset))
    excl = _FRAC_TME_EXCLUDE.get(dataset, set())
    return [c for c in _frac_cols(dataset) if c not in tcols and c not in excl]


def _tumor_major_labels(dataset: str) -> set:
    """major_cell_type labels treated as tumour in the boundary's major mode
    for datasets without deconvolution tumour signal."""
    override = _MAJOR_TUMOR_OVERRIDE.get(dataset)
    if override is not None:
        return set(override)
    return TME_MAJOR_EXCLUDE | {
        str(m).strip() for m in major_types(dataset)
        if 'malignant' in str(m).lower() or 'tumor' in str(m).lower()}


def spatial_caps(dataset: str) -> dict:
    """Which spatial modules a dataset supports: deconvolution fractions,
    spatial adjacency (needed for L–R / Moran's I) and per-spot UMAP.
    Returned in /samples so the frontend can hide unsupported panels."""
    fc = _frac_cols(dataset)
    return {'deconv': bool(fc),
            'adjacency': has_table(dataset, 'unit_adj'),
            'umap': has_table(dataset, 'unit_umap')}


def is_float(s: str) -> bool:
    """True when a string parses as a number (numeric clinical auto-detect)."""
    try:
        float(s)
        return True
    except (TypeError, ValueError):
        return False


def _frac_display_name(col: str) -> str:
    """Map a cell_frac column name to a labelling-style name (so deconvolution
    and major-cell-type axes merge cleanly), keeping unknown names intact."""
    return {'B.cells': 'B cell', 'Endothelial.cells': 'Endothelial',
            'Epithelial.cells': 'Epithelial', 'Fibroblasts': 'Fibroblast',
            'Myeloid': 'Myeloid', 'Plasma.cells': 'Plasma cell',
            'TNK.cells': 'T/NK cell', 'Mast.cells': 'Mast cell',
            'Malignant': 'Malignant', 'SEM1_tumor_cells': 'SEM1 tumor',
            'ESCCmalignant': 'ESCC malignant',
            'Epithelial_Tumor': 'Epithelial tumor'}.get(col, col)


def _decompress_int32(blob: bytes) -> 'np.ndarray':
    """int32 array from a BLOB; zstd-compressed since the 2026 schema refresh,
    plain int32 on older builds (detected by the zstd magic prefix)."""
    if blob[:4] == b'\x28\xb5\x2f\xfd':
        return np.frombuffer(_dctx().decompress(blob), dtype='<i4')
    return np.frombuffer(blob, dtype='<i4')


def _decode_nbs(blob: bytes) -> 'np.ndarray':
    """unit_adj.nbs neighbour list: zstd-compressed <i4 unit_ids (same
    encoding as expr idx/val since the 2026 schema refresh)."""
    return _decompress_int32(blob)


# SQLite caps bound parameters at 999 per statement. Slides built without
# unit_adj previously returned early; now that adjacency exists for every
# spatial dataset, large slides (e.g. escc, 400k+ spots) need batched IN.
_IN_BATCH = 500


def _fetch_column_in(con: sqlite3.Connection, table: str, columns: List[str],
                     uids: List[int]) -> List[Tuple]:
    """SELECT the given `columns` FROM `table` WHERE unit_id IN uids, running
    the IN clause in chunks of _IN_BATCH so huge slides never exceed SQLite's
    per-statement variable limit. Preserves no particular row order."""
    select_sql = ', '.join(columns)
    out: List[Tuple] = []
    for start in range(0, len(uids), _IN_BATCH):
        chunk = uids[start:start + _IN_BATCH]
        marks = ','.join('?' * len(chunk))
        out.extend(con.execute(
            f'SELECT {select_sql} FROM {table} '
            f'WHERE unit_id IN ({marks})', chunk).fetchall())
    return out


def _fetch_nbs_rows(con: sqlite3.Connection, uids: List[int]) -> List[Tuple[int, bytes]]:
    """unit_adj rows (unit_id, nbs) for a slide, batched by _IN_BATCH."""
    if not uids:
        return []
    return _fetch_column_in(con, 'unit_adj', ['unit_id', 'nbs'], uids)  # type: ignore


def _align_expr(uids: List[int], idx: np.ndarray, val: np.ndarray) -> np.ndarray:
    """Sparse (idx, val) int32 arrays -> dense expression aligned with `uids`
    (0 for spots without the gene). Shared by every per-slide caller; assumes
    both uids and idx are sorted (units ORDER BY unit_id, expr idx order)."""
    pos = np.searchsorted(uids, idx)
    valid = pos < len(uids)
    pos = pos[valid]
    ok = np.asarray(uids)[pos] == idx[valid]
    arr = np.zeros(len(uids), dtype=np.float32)
    arr[pos[ok]] = val[valid][ok]
    return arr


def lr_pairs() -> List[Tuple[str, str]]:
    """All ligand→receptor pairs from the regulation edges sqlite:
    PairsLigRec (ligrec_pair) ∪ CellPhoneDB (cellphone_pair, L–R only) ∪
    CellChat (cellchat_interaction), deduped. Gene symbols only (complex
    names are dropped at scoring time when they do not match expression).
    Cached for the process lifetime (the reference is static)."""
    global _LR_PAIRS_CACHE
    if _LR_PAIRS_CACHE is not None:
        return _LR_PAIRS_CACHE
    con = sqlite3.connect(f'file:{_LR_DB}?mode=ro', uri=True)
    try:
        seen: set = set()
        out: List[Tuple[str, str]] = []
        for l, r in con.execute('SELECT ligand, receptor FROM ligrec_pair'):
            if (l, r) not in seen:
                seen.add((l, r)); out.append((l, r))
        for a, b in con.execute(
                'SELECT gene_a, gene_b FROM cellphone_pair WHERE is_ppi = 0'):
            if (a, b) not in seen:
                seen.add((a, b)); out.append((a, b))
        for l, r in con.execute(
                'SELECT ligand, receptor FROM cellchat_interaction'):
            if l and r and (l, r) not in seen:
                seen.add((l, r)); out.append((l, r))
    finally:
        con.close()
    _LR_PAIRS_CACHE = out
    return out


@heavy
def lr_scores(dataset: str, sample: str, genes: List[str],
              top: Optional[int] = 20) -> List[dict]:
    """Cell–cell communication (L–R) scores on one slide for the given genes
    (as ligand or receptor): for every matching L–R pair,
      score = Σ_{adjacent spot pairs (i,j)} ligand_expr(i) · receptor_expr(j)
    summed over both directions (sender→receiver and receiver→sender),
    averaged per adjacent pair. Returns [{ligand, receptor, score, norm}]
    sorted by score desc, top `top`."""
    if not genes:
        return []
    want = {g.strip().upper() for g in genes if g and g.strip()}
    rel = [(l, r) for l, r in lr_pairs() if l in want or r in want]
    if not rel:
        return []
    syms = sorted({s for p in rel for s in p})
    # Shared per-slide context (adjacency + aligned expr) rebuilt once per
    # (dataset, sample) and reused by the other spatial endpoints → the pair
    # build (~3s on a 400k-spot slide) and expr alignment are paid once.
    ctx = _slide_ctx_cached(dataset, sample, syms)
    if ctx is None:
        return []
    A = ctx['A']
    expr = ctx['expr']
    n_pairs = len(A)
    # sender-class decomposition: tumour / normal / boundary (from the
    # tumour–stroma interface) — shows whether a pair fires mainly from
    # tumour, stroma or at the interface
    labels, _ = tumor_stroma_interface(dataset, sample)
    cls_of = {'Tumor cell-dominant': 'Tumor', 'Boundary': 'Boundary',
              'Normal cell-dominant': 'Normal'}
    sender_cls = np.array([cls_of.get(l, 'Normal') for l in labels]) if labels else None
    out = []
    for lig, rec in rel:
        # expr keys are upper-cased symbols — the L-R reference keeps HGNC case
        lv = expr.get(lig.upper())
        rv = expr.get(rec.upper())
        if lv is None or rv is None:
            continue
        d1 = lv[A[:, 0]] * rv[A[:, 1]]   # ligand at i → receptor at j
        d2 = lv[A[:, 1]] * rv[A[:, 0]]   # ligand at j → receptor at i
        tot = float(d1.sum() + d2.sum())
        # A pair whose score is exactly 0 carries no information (both partners
        # are unexpressed on this slide — e.g. a gene that only exists on
        # another slide of the dataset, or a gene outside a panel). Returning
        # it would paint an all-zero bar chart with no hint that nothing was
        # measurable, so drop it here exactly like lr_type_heatmap does; the
        # frontend then shows its "No L–R pairs for these genes" empty state.
        if tot <= 0:
            continue
        sender: Dict[str, float] = {}
        if sender_cls is not None:
            ci = sender_cls[A[:, 0]]
            cj = sender_cls[A[:, 1]]
            for c in ('Tumor', 'Boundary', 'Normal'):
                sender[c] = round(float(d1[ci == c].sum() + d2[cj == c].sum()), 3)
        out.append({'ligand': lig, 'receptor': rec,
                    'score': round(tot, 3), 'norm': round(tot / n_pairs, 5),
                    'sender': sender})
    out.sort(key=lambda x: -x['score'])
    return out[:top]


def _db(dataset: str) -> str:
    return os.path.join(DATA_HUB, 'Integrative_hub', 'ocea_db', f'{dataset}.sqlite')


def _build_pairs_vec(uids: List[int],
                     nbs_rows: List[Tuple[int, bytes]]) -> Optional[np.ndarray]:
    """Adjacent-pair index array from decoded nbs lists, fully vectorised:
    each (unit_id, nbs-blob) is expanded into (i, j) index pairs via
    searchsorted, then deduped with np.unique. ~1.3s on a 400k-spot slide vs
    ~2.7s for the serial build. Validated: identical (i, j) edge set to the
    serial loop."""
    if not nbs_rows:
        return None
    pos = {u: i for i, u in enumerate(uids)}
    keep_rows = [(u, b) for u, b in nbs_rows if u in pos]
    if not keep_rows:
        return None
    srcs = [pos[u] for u, _ in keep_rows]
    nbs = [_decode_nbs(b) for _, b in keep_rows]
    if not any(n.size for n in nbs):
        return None
    send = np.repeat(np.array(srcs, dtype=np.int64), [n.size for n in nbs])
    recv = np.concatenate(nbs).astype(np.int64, copy=False)
    uarr = np.array(uids, dtype=np.int64)
    ri = np.searchsorted(uarr, recv)
    ok = (ri < len(uarr)) & (uarr[np.minimum(ri, len(uarr) - 1)] == recv)
    i, j = send[ok], ri[ok]
    ij = np.unique(np.column_stack((i, j)), axis=0)
    lo = ij[:, 0] < ij[:, 1]
    if not lo.any():
        return None
    return ij[lo]


def _slide_ctx_cached(dataset: str, sample: str,
                      syms: List[str]) -> Optional[Dict[str, Any]]:
    """Shared per-slide context: uids, the adjacent-pair index array A (m, 2)
    and {SYMBOL: expression aligned with the slide's unit order} for the
    requested genes. Rebuilt once per (dataset, sample); None when the slide
    has no adjacency. Expr is accumulated across callers (genes already seen
    are not re-fetched/re-aligned), so a 400k-spot slide pays the vectorised
    pair build once and per-new-gene expr alignment only."""
    if not has_table(dataset, 'unit_adj'):
        return None
    key = (dataset, sample)
    ctx = _SLIDE_CTX_CACHE.get(key)
    if ctx is None:
        con = _connect(dataset)
        try:
            uids = [r[0] for r in con.execute(
                'SELECT unit_id FROM units WHERE sample_id = ? ORDER BY unit_id',
                (sample,)).fetchall()]
            if not uids:
                return None
            nbs_rows = _fetch_nbs_rows(con, uids)
        finally:
            con.close()
        A = _build_pairs_vec(uids, nbs_rows)
        if A is None:
            return None
        ctx = {'uids': uids, 'A': A, 'expr': {}}
        _SLIDE_CTX_CACHE[key] = ctx
        _SLIDE_CTX_CACHE.move_to_end(key)
        while len(_SLIDE_CTX_CACHE) > _SLIDE_CTX_MAX:
            _SLIDE_CTX_CACHE.popitem(last=False)
    else:
        _SLIDE_CTX_CACHE.move_to_end(key)
    # fill in expression arrays for symbols not yet aligned on this slide
    expr = ctx['expr']
    missing = [s.upper() for s in syms if s.upper() not in expr]
    if missing:
        con = _connect(dataset)
        try:
            for sym in missing:
                row = con.execute(
                    'SELECT idx, val FROM expr WHERE gene = ? COLLATE NOCASE',
                    (sym,)).fetchone()
                if not row:
                    continue
                idx = _decompress_int32(row[0])
                val = _decompress_int32(row[1])
                expr[sym.upper()] = _align_expr(ctx['uids'], idx, val)
        finally:
            con.close()
    # cap per-gene arrays (1.6 MB float32 each on a 400k-spot slide) so a
    # long session browsing many gene sets can't grow the cached ctx without
    # bound; drop oldest-first when over the cap. NEVER evict genes needed by
    # the current request: the caller reads expr right after this call, so
    # evicting a just-loaded gene would silently zero its L–R/Moran stats (a
    # single request may legitimately ask for > 64 genes, e.g. a 70-gene L–R
    # set, and the old cap dropped its first genes before they were read).
    if len(expr) > 64:
        keep = {s.upper() for s in syms}
        for k in list(expr):
            if len(expr) <= 64:
                break
            if k not in keep:
                del expr[k]
    return ctx


def _slide_ctx(dataset: str, sample: str,
               syms: List[str]) -> Optional[Tuple[np.ndarray, Dict[str, np.ndarray]]]:
    """Shared per-slide L–R context: (A = adjacent-pair index array (m, 2),
    expr = {SYMBOL: expression aligned with the slide's unit order}) for the
    requested genes. None when the slide has no adjacency."""
    ctx = _slide_ctx_cached(dataset, sample, syms)
    if ctx is None:
        return None
    return ctx['A'], ctx['expr']


def _slide_dominant_types(dataset: str, sample: str,
                          uids: List[int]) -> List[str]:
    """Per-spot dominant cell type (aligned with uids ORDER BY unit_id):
    dominant cell_frac column where deconvolution exists, else the unit's
    major_cell_type (or 'Unknown'). Frac column names are mapped to the
    major-style label so the two sources merge cleanly on one axis
    (e.g. 'B.cells' and major 'B cell' become one 'B cell'). The
    cell_frac + JOIN read is the heatmap's I/O bottleneck (25M floats on a
    400k-spot slide), so the result is cached on the shared slide context —
    heatmap calls on the same slide then skip the fetch entirely."""
    ctx_key = (dataset, sample)
    ctx = _SLIDE_CTX_CACHE.get(ctx_key)
    if ctx is not None and 'majors' in ctx:
        return ctx['majors']
    frac_cols = _frac_cols(dataset)
    con = _connect(dataset)
    try:
        major_rows = [r[0] for r in con.execute(
            'SELECT major_cell_type FROM units WHERE sample_id = ? ORDER BY unit_id',
            (sample,)).fetchall()]
        frac_rows = []
        if frac_cols:
            # JOIN keeps only spots with a deconvolution row — map back to
            # full spot positions via searchsorted below
            sel = ', '.join(f'c."{c}"' for c in frac_cols)
            frac_rows = con.execute(
                f'SELECT c.unit_id, {sel} FROM cell_frac c JOIN units u '
                'ON c.unit_id = u.unit_id WHERE u.sample_id = ? '
                'ORDER BY u.unit_id', (sample,)).fetchall()
    finally:
        con.close()
    majors = [str(m or '').strip() or 'Unknown' for m in major_rows]
    if frac_rows:
        uids_arr = np.array(uids, dtype=np.int64)
        frac_uids = np.array([r[0] for r in frac_rows], dtype=np.int64)
        # vectorised dominant frac column (numpy argmax) + positional map
        mat = np.array([[float(v) if v is not None else 0.0 for v in r[1:]]
                        for r in frac_rows], dtype=np.float64)
        dominant = np.argmax(mat, axis=1) if mat.size else np.array([], dtype=np.int64)
        pos = np.searchsorted(uids_arr, frac_uids)
        # major label wins; deconvolution argmax is only the fallback for
        # spots without a major label — identical to slide_spots() so the
        # tissue view and the L–R heatmap never disagree on a spot's type
        for i in range(len(dominant)):
            p = int(pos[i])
            if p < len(uids) and uids_arr[p] == frac_uids[i] \
                    and (not majors[p] or majors[p] == 'Unknown'):
                majors[p] = _frac_display_name(frac_cols[int(dominant[i])])
    if ctx is not None:
        ctx['majors'] = majors
    return majors


@heavy
def lr_type_heatmap(dataset: str, sample: str, genes: List[str],
                    top: Optional[int] = 10) -> List[dict]:
    """Cell-type pair heatmap for L–R communication on one slide: for every
    L–R pair involving `genes`, the score is decomposed by sender spot's
    major cell type × receiver spot's major cell type (both directions
    accumulated). Returns [{ligand, receptor, score, types, matrix}] sorted
    by score desc, top `top`."""
    if not genes:
        return []
    want = {g.strip().upper() for g in genes if g and g.strip()}
    rel = [(l, r) for l, r in lr_pairs() if l in want or r in want]
    if not rel:
        return []
    syms = sorted({s for p in rel for s in p})
    ctx = _slide_ctx_cached(dataset, sample, syms)
    if ctx is None:
        return []
    A = ctx['A']
    expr = ctx['expr']
    uids = ctx['uids']
    majors = _slide_dominant_types(dataset, sample, uids)
    types = sorted({m for m in majors})
    t_idx = {t: i for i, t in enumerate(types)}
    ti = np.array([t_idx.get(m, 0) for m in majors], dtype=np.int64)
    n_t = len(types)
    ia = A[:, 0]
    ib = A[:, 1]
    out: List[dict] = []
    for lig, rec in rel:
        lv = expr.get(lig.upper())
        rv = expr.get(rec.upper())
        if lv is None or rv is None:
            continue
        d1 = lv[ia] * rv[ib]
        d2 = lv[ib] * rv[ia]
        tot = float(d1.sum() + d2.sum())
        if tot <= 0:
            continue
        # bincount on flat (nt*nt) indices replaces np.add.at — 30× faster,
        # outputs rounded-identical (validated on escc gene pairs)
        idx1 = ti[A[:, 0]] * n_t + ti[A[:, 1]]
        idx2 = ti[A[:, 1]] * n_t + ti[A[:, 0]]
        bc = np.bincount(idx1, weights=d1, minlength=n_t * n_t)
        bc = bc + np.bincount(idx2, weights=d2, minlength=n_t * n_t)
        mat = bc.reshape(n_t, n_t)
        out.append({'ligand': lig, 'receptor': rec, 'score': round(tot, 3),
                    'types': types,
                    'matrix': [[round(float(v), 3) for v in row] for row in mat]})
    out.sort(key=lambda x: -x['score'])
    return out[:top]


@heavy
def lr_clin_compare(dataset: str, clin: str, genes: List[str],
                    top: Optional[int] = 20) -> dict:
    """L–R communication across slides, compared between the two clinical
    groups of `clin` (numeric -> median split High/Low): for every L–R pair
    involving `genes`, each slide's per-adjacent-pair score is computed and
    the two groups are compared with Mann-Whitney U. Returns
    {clin, levels, pairs: [{ligand, receptor, n_a, n_b, mean_a, mean_b, p}]}
    sorted by p."""
    if not genes:
        return {'clin': clin, 'levels': [], 'pairs': []}
    # Datasets without adjacency (unit_adj) have no per-slide communication
    # graph to compare across clinical groups.
    if not has_table(dataset, 'unit_adj'):
        return {'clin': clin, 'levels': [], 'pairs': []}
    samples = slide_samples(dataset)
    raw = {s['sample_id']: str(s['clinical'].get(clin, '')).strip()
           for s in samples}
    raw = {k: v for k, v in raw.items() if v}
    if len(raw) < 6:
        return {'clin': clin, 'levels': [], 'pairs': []}
    numeric = all(is_float(v) for v in raw.values())
    if numeric:
        grp: Dict[str, str] = {}
        for k, v in raw.items():
            f = float(v)
            grp[k] = f
        if len(grp) < 6:
            return {'clin': clin, 'levels': [], 'pairs': []}
        med = sorted(grp.values())[len(grp) // 2]
        grp = {k: ('High' if v >= med else 'Low') for k, v in grp.items()}
        levels = ['Low', 'High']
    else:
        levels = sorted(set(raw.values()))
        if len(levels) != 2:
            return {'clin': clin, 'levels': [], 'pairs': []}
        grp = dict(raw)
    sid_a = [k for k, g in grp.items() if g == levels[0]]
    sid_b = [k for k, g in grp.items() if g == levels[1]]
    if len(sid_a) < 3 or len(sid_b) < 3:
        return {'clin': clin, 'levels': [], 'pairs': []}
    want = {g.strip().upper() for g in genes if g and g.strip()}
    rel = [(l, r) for l, r in lr_pairs() if l in want or r in want]
    if not rel:
        return {'clin': clin, 'levels': [], 'pairs': []}
    syms = sorted({s for p in rel for s in p})
    all_sids = sid_a + sid_b
    # per-slide adjacency (one pass over the slides)
    con = _connect(dataset)
    slide_adj: Dict[str, np.ndarray] = {}
    slide_uids: Dict[str, List[int]] = {}
    for sid in all_sids:
        uids = [r[0] for r in con.execute(
            'SELECT unit_id FROM units WHERE sample_id = ? ORDER BY unit_id',
            (sid,)).fetchall()]
        if not uids:
            continue
        nbs = _fetch_nbs_rows(con, uids)
        pos = {u: i for i, u in enumerate(uids)}
        pairs: List[Tuple[int, int]] = []
        for uid, blob in nbs:
            i = pos.get(uid)
            if i is None:
                continue
            for nb in _decode_nbs(blob):
                j = pos.get(int(nb))
                if j is not None and i < j:
                    pairs.append((i, j))
        if pairs:
            slide_adj[sid] = np.array(pairs, dtype=np.int64)
            slide_uids[sid] = uids
    # decode each gene ONCE across the whole dataset, then align per slide
    gene_full: Dict[str, Tuple[np.ndarray, np.ndarray]] = {}
    for sym in syms:
        row = con.execute(
            'SELECT idx, val FROM expr WHERE gene = ? COLLATE NOCASE',
            (sym,)).fetchone()
        if row:
            gene_full[sym] = (_decompress_int32(row[0]), _decompress_int32(row[1]))
    con.close()
    slide_expr: Dict[str, Dict[str, np.ndarray]] = {}
    for sid, uids in slide_uids.items():
        d: Dict[str, np.ndarray] = {}
        for sym, (idx, val) in gene_full.items():
            d[sym] = _align_expr(uids, idx, val)
        slide_expr[sid] = d
    sid_a_set = set(sid_a)
    from scipy.stats import mannwhitneyu
    out: List[dict] = []
    for lig, rec in rel:
        sa: List[float] = []
        sb: List[float] = []
        for sid in all_sids:
            A = slide_adj.get(sid)
            d = slide_expr.get(sid)
            if A is None or d is None:
                continue
            lv = d.get(lig)
            rv = d.get(rec)
            if lv is None or rv is None:
                continue
            tot = float((lv[A[:, 0]] * rv[A[:, 1]]).sum()
                        + (lv[A[:, 1]] * rv[A[:, 0]]).sum())
            score = tot / len(A)
            (sa if sid in sid_a_set else sb).append(score)
        if len(sa) < 3 or len(sb) < 3:
            continue
        try:
            _, p = mannwhitneyu(sa, sb)
        except Exception:
            p = 1.0
        if not math.isfinite(float(p)):
            p = 1.0
        mean_a = sum(sa) / len(sa)
        mean_b = sum(sb) / len(sb)
        if not math.isfinite(float(mean_a)):
            mean_a = 0.0
        if not math.isfinite(float(mean_b)):
            mean_b = 0.0
        out.append({'ligand': lig, 'receptor': rec,
                    'n_a': len(sa), 'n_b': len(sb),
                    'mean_a': round(mean_a, 5),
                    'mean_b': round(mean_b, 5),
                    'p': round(float(p), 6)})
    # BH-FDR across the tested L–R pairs (dozens to hundreds of simultaneous
    # Mann-Whitney tests; the UI sorts/ranks these, so a raw-p ranking would
    # be multiple-testing noise). Monotone BH, same as the rest of the site.
    if len(out) > 1:
        ps = np.array([x['p'] for x in out], dtype=float)
        order = np.argsort(ps)
        adj = ps[order] * len(ps) / np.arange(1, len(ps) + 1)
        adj = np.minimum.accumulate(adj[::-1])[::-1]
        adj = np.minimum(adj, 1.0)
        fdrs = np.empty(len(ps))
        fdrs[order] = adj
        for x, f in zip(out, fdrs):
            x['fdr'] = round(float(f), 6)
    else:
        for x in out:
            x['fdr'] = x['p']
    out.sort(key=lambda x: x['fdr'])
    return {'clin': clin, 'levels': levels, 'pairs': out[:top]}


def moran_i(dataset: str, sample: str, genes: List[str],
            n_perm: int = 199) -> List[dict]:
    """Spatial autocorrelation (Moran's I) per gene on one slide, using the
    unit_adj adjacency as the spatial weight (row-standardisation not needed
    for the binary symmetric case): I > 0 = clustered, ~0 = random,
    < 0 = dispersed. p from a permutation test (shuffled spot labels),
    one-sided upper tail (positive autocorrelation): (cnt+1)/(n_perm+1),
    so with the default 199 permutations the minimum reportable p is 0.005
    (the same number of shuffles the UI help text documents). The
    permutation matrix (int32, ~330 MB on a 546k-spot slide) is built once
    per slide and shared across genes; the perm loops are split into flat
    (gene, perm-chunk) tasks run over a small thread pool — chunking beats
    whole-gene parallelism because it balances load across genes of very
    different s2 (each perm loop stays serial — vectorising the loop is
    slower and a large gather would OOM). Concurrent runs are gated by
    _MORAN_SEM (at most two, _MORAN_NTHR threads each) so a burst of slide
    views queues instead of saturating every core and pinning one
    permutation table per request."""
    _NTHR = _MORAN_NTHR
    _NCHUNK = _MORAN_NCHUNK
    if not genes:
        return []
    syms = [g.strip().upper() for g in genes if g and g.strip()]
    ctx = _slide_ctx_cached(dataset, sample, syms)
    if ctx is None:
        return []
    A = ctx['A']
    uids = ctx['uids']
    expr = ctx['expr']
    m = len(A)          # adjacent pairs
    n = len(uids)       # spots
    out: List[dict] = []

    def _obs(gene: str, arr: np.ndarray) -> Optional[float]:
        """Observed Moran's I; cheap (one pass over pairs), done serially.
        None for flat (zero-variance) genes."""
        xm = arr - arr.mean()
        s2 = float((xm ** 2).sum())
        if s2 <= 0:
            return None
        return n * float((xm[A[:, 0]] * xm[A[:, 1]]).sum()) / (m * s2)

    jobs: List[tuple] = []
    for g in genes:
        arr = expr.get(g.upper())
        if arr is None:
            continue
        I_obs = _obs(g.upper(), arr)
        if I_obs is not None:
            jobs.append((g.upper(), arr, I_obs))
    if not jobs:
        return []

    # The permutation table plus the perm loops are the whole cost of this
    # endpoint (CPU + one int32 table per run). Gate them through _MORAN_SEM
    # so concurrent slide views queue here — a burst then costs bounded
    # threads/tables instead of one thread pool and one table per request.
    with _MORAN_SEM:
        perms = _PERMS_CACHE.get((dataset, sample))
        if perms is None or perms.shape[0] != n_perm or perms.shape[1] != n:
            rng = np.random.default_rng(7)
            p = np.empty((n_perm, n), dtype=np.int32)  # int32 halves the memory
            for k in range(n_perm):
                p[k] = rng.permutation(n).astype(np.int32)
            perms = np.ascontiguousarray(p)
            # single-slot LRU (see _PERMS_CACHE): only the most recent slide's
            # table stays resident; a regenerated table is value-identical
            # because the rng seed is fixed, so p-values are unchanged
            _PERMS_CACHE[(dataset, sample)] = perms
        _PERMS_CACHE.move_to_end((dataset, sample))
        while len(_PERMS_CACHE) > 1:
            _PERMS_CACHE.popitem(last=False)

        def _chunk_cnt(gene: str, I_obs: float, arr: np.ndarray,
                       start: int, stop: int) -> int:
            """Permutation count for one (gene, perm) slice. `cnt` is additive
            across slices, so a gene's total is just the sum of its slices."""
            cnt = 0
            for k in range(start, stop):
                pm = arr[perms[k]] - arr[perms[k]].mean()
                s2p = float((pm ** 2).sum())
                if s2p <= 0:
                    continue
                if n * float((pm[A[:, 0]] * pm[A[:, 1]]).sum()) / (m * s2p) >= I_obs:
                    cnt += 1
            return cnt

        if len(jobs) == 1:
            gene, arr, I_obs = jobs[0]
            cnt = _chunk_cnt(gene, I_obs, arr, 0, n_perm)
            out.append({'gene': gene, 'I': round(I_obs, 4),
                        'p': round((cnt + 1) / (n_perm + 1), 4), 'n_spots': n})
        elif jobs:
            step = max(1, math.ceil(n_perm / _NCHUNK))
            tasks = []
            for gene, arr, I_obs in jobs:
                for st in range(0, n_perm, step):
                    tasks.append((gene, I_obs, arr, st, min(st + step, n_perm)))
            by_gene = {gene: idx for idx, (gene, _, _) in enumerate(jobs)}
            counts = [0] * len(jobs)
            with ThreadPoolExecutor(max_workers=_NTHR) as ex:
                for (gene, _I_obs, _arr, _st, _sp), c in zip(
                        tasks, ex.map(lambda t_: _chunk_cnt(*t_), tasks)):
                    counts[by_gene[gene]] += c
            for (gene, _arr, I_obs), c in zip(jobs, counts):
                out.append({'gene': gene, 'I': round(I_obs, 4),
                            'p': round((c + 1) / (n_perm + 1), 4), 'n_spots': n})
        out.sort(key=lambda x: -x['I'])
    return out


def _connect(dataset: str) -> sqlite3.Connection:
    path = _db(dataset)
    if not os.path.exists(path):
        raise FileNotFoundError(f'no Integrative_hub db for {dataset}')
    return sqlite3.connect(path)


def is_spatial(dataset: str) -> bool:
    """True when the dataset has slide-level spatial structure (units table)."""
    try:
        con = _connect(dataset)
        try:
            tables = {r[0] for r in con.execute(
                "SELECT name FROM sqlite_master WHERE type='table'")}
            return 'units' in tables
        finally:
            con.close()
    except FileNotFoundError:
        return False


def _decode_expr_rows(con: sqlite3.Connection, genes: List[str],
                      uid_filter: Optional[set] = None) -> Dict[str, Dict[int, int]]:
    """Sparse expr rows -> {gene: {unit_id: umi}}. idx/val are int32 arrays
    (zstd-compressed since the 2026 schema refresh; plain int32 on older
    builds — both handled); idx is the 1-based units.unit_id. When uid_filter
    is given, only spots in that set are returned."""
    out = {}
    for gene in genes:
        try:
            row = con.execute(
                'SELECT nnz, idx, val FROM expr WHERE gene = ? COLLATE NOCASE',
                (gene,)).fetchone()
        except sqlite3.OperationalError:
            row = None
        if not row:
            out[gene] = {}
            continue
        _, idx_blob, val_blob = row
        idx = _decompress_int32(idx_blob)
        val = _decompress_int32(val_blob)
        if uid_filter is None:
            out[gene] = {int(i): int(v) for i, v in zip(idx, val)}
        else:
            out[gene] = {int(i): int(v) for i, v in zip(idx, val)
                         if int(i) in uid_filter}
    return out


def _expr_probe_idx(dataset: str, con: sqlite3.Connection) -> List['np.ndarray']:
    """Per-spot index arrays of the dataset's two widest genes (highest nnz).

    On targeted platforms (Xenium / CosMx / GeoMx) the widest genes are panel
    members, so a panel slide still registers as "has expression"; on whole
    transcriptome slides they are housekeeping genes. At most one entry per spot,
    so the arrays stay small even on 4M-spot datasets."""
    arrays = _EXPR_PROBE_CACHE.get(dataset)
    if arrays is not None:
        return arrays
    arrays = []
    try:
        genes = [r[0] for r in con.execute(
            'SELECT gene FROM expr ORDER BY nnz DESC LIMIT 2')]
        for gene in genes:
            row = con.execute('SELECT idx FROM expr WHERE gene = ?', (gene,)).fetchone()
            if row:
                arrays.append(_decompress_int32(row[0]))
    except sqlite3.OperationalError:
        arrays = []
    _EXPR_PROBE_CACHE[dataset] = arrays
    return arrays


def _range_has_entries(arrays: List['np.ndarray'], lo: int, hi: int) -> bool:
    """True when any probe gene has at least one spot inside [lo, hi]."""
    for arr in arrays:
        if arr is None or len(arr) == 0:
            continue
        window = arr[(arr >= lo) & (arr <= hi)]
        if window.size:
            return True
    return False


_GENE_IDX_CACHE: Dict[str, Dict[str, 'np.ndarray']] = {}


def _gene_idx_cached(dataset: str, con: sqlite3.Connection, gene: str) -> Optional['np.ndarray']:
    """Per-spot index array for one gene, cached per dataset (small LRU-ish cap)."""
    cache = _GENE_IDX_CACHE.setdefault(dataset, {})
    if gene in cache:
        return cache[gene]
    try:
        row = con.execute('SELECT idx FROM expr WHERE gene = ? COLLATE NOCASE', (gene,)).fetchone()
    except sqlite3.OperationalError:
        row = None
    arr = _decompress_int32(row[0]) if row else None
    if len(cache) > 512:
        cache.clear()
    cache[gene] = arr
    return arr


def _slide_has_expr(dataset: str, con: sqlite3.Connection, sample: str,
                    lo: int, hi: int) -> bool:
    """Does this slide carry any per-spot expression at all?

    Cheap test first: the dataset's two widest genes cover the slide's unit-id
    range. That misses slides from targeted platforms whose panel excludes those
    genes, so a negative answer is confirmed against the slide's own strongest
    genes from `gene_stats` (a slide whose top genes have no `expr` rows really
    has no expression matrix)."""
    if _range_has_entries(_expr_probe_idx(dataset, con), lo, hi):
        return True
    try:
        top = [r[0] for r in con.execute(
            'SELECT gene FROM gene_stats WHERE sample_id = ? '
            'ORDER BY mean_log1p DESC LIMIT 3', (sample,))]
    except sqlite3.OperationalError:
        return True          # no gene_stats table: cannot judge, assume data exists
    for gene in top:
        arr = _gene_idx_cached(dataset, con, gene)
        if arr is not None and len(arr):
            window = arr[(arr >= lo) & (arr <= hi)]
            if window.size:
                return True
    # no per-spot entries for any of the slide's own strongest genes:
    # the expression matrix was never written for this slide
    return False


def slide_samples(dataset: str) -> List[dict]:
    """Slide (sample) list with clinical metadata for the picker + stats.
    Cached per dataset (static index-time data)."""
    cached = _SLIDE_SAMPLES_CACHE.get(dataset)
    if cached is not None:
        return cached
    con = _connect(dataset)
    try:
        cols = [r[1] for r in con.execute('PRAGMA table_info(samples)')]
        rows = con.execute('SELECT * FROM samples').fetchall()
    finally:
        con.close()
    out = []
    for r in rows:
        d = dict(zip(cols, r))
        sid = d.pop('sample_id')
        # NOTE: per-spot expression coverage is resolved per slide in
        # slide_spots() (`has_expr`), not for the whole list: confirming it for
        # every slide of a 100-slide dataset costs seconds of blob decoding,
        # while the frontend only needs the answer for the slide it displays.
        out.append({'sample_id': sid, 'clinical': d})
    _SLIDE_SAMPLES_CACHE[dataset] = out
    return out


@heavy
def slide_spots(dataset: str, sample: str, genes: Optional[List[str]] = None) -> dict:
    """One slide: spot coords + major cell type + optional per-gene UMI."""
    con = _connect(dataset)
    frac_cols = _frac_cols(dataset)
    try:
        # units schema varies across hub datasets: cell_type_raw only exists
        # on high-resolution platforms (Visium HD / Xenium / CosMx) and is
        # resolved per dataset so other schemas degrade to an empty 'raw'
        # list instead of a 500 (same PRAGMA pattern as _frac_cols)
        unit_cols = [r[1] for r in con.execute('PRAGMA table_info(units)')]
        has_raw = 'cell_type_raw' in unit_cols
        sel = ('unit_id, x, y, major_cell_type, is_tissue'
               + (', cell_type_raw' if has_raw else ''))
        rows = con.execute(
            f'SELECT {sel} FROM units '
            'WHERE sample_id = ? ORDER BY unit_id', (sample,)).fetchall()
        uids = [r[0] for r in rows]
        frac = {}
        expr = {}
        if rows and frac_cols:
            frac_rows = _fetch_column_in(
                con, 'cell_frac', ['unit_id'] + [f'"{c}"' for c in frac_cols], uids)
            frac = {r[0]: [float(v) if v is not None else 0.0 for v in r[1:]]
                    for r in frac_rows}
        # per-gene UMI expression is independent of deconvolution: datasets
        # without a cell_frac table still carry an expr table, so no-deconv
        # slides must return real values (not all-zero expression)
        if rows and genes:
            expr = _decode_expr_rows(con, genes, uid_filter=set(uids))
        # does this slide carry any per-spot expression at all? (some slides
        # exist in units/gene_stats while expr was never written for them)
        has_expr = True
        if uids:
            has_expr = _slide_has_expr(dataset, con, sample, uids[0], uids[-1])
    finally:
        con.close()
    # per-spot dominant cell-type label. Real annotations win; slides whose
    # major_cell_type column is empty (GSM5924xxx / HG / LG / pHG series)
    # fall back to the dominant deconvolution fraction so plot 1 still shows
    # a coloured tissue map instead of one flat colour — same merge as the
    # L–R type-pair heatmap, with 'Unknown' only for spots with neither.
    types_out = []
    for r in rows:
        major = str(r[3] or '').strip()
        if major:
            types_out.append(major)
            continue
        fr = frac.get(r[0])
        if fr and max(fr) > 0:
            col = frac_cols[max(range(len(fr)), key=lambda k: fr[k])]
            types_out.append(_frac_display_name(col))
        else:
            types_out.append('Unknown')
    return {
        'xs': [r[1] for r in rows],
        'ys': [r[2] for r in rows],
        'types': types_out,
        'is_tissue': [r[4] for r in rows],
        # False when the slide has no per-spot expression rows at all (its
        # expression matrix was never written into `expr`): every expression
        # view is empty for a reason the frontend must explain rather than
        # draw as an all-zero map
        'has_expr': has_expr,
        # per-spot arrays aligned with xs (ORDER BY unit_id) — unit ids are
        # global across datasets and do NOT restart at 1 per slide, so the
        # frontend indexes by position, never by unit_id. Datasets without a
        # cell_frac table return an empty array (no deconvolution at all)
        # instead of one empty array per spot.
        'frac': [frac.get(uid, []) for uid in uids] if rows and frac_cols else [],
        'frac_cols': frac_cols if rows else [],
        # per-spot original/source annotation (cell_type_raw) — populated for
        # high-resolution platforms (Visium HD / Xenium / CosMx) that carry
        # their own annotation but no deconvolution; empty elsewhere.
        'raw': [str(r[5] or '').strip() for r in rows]
               if rows and has_raw else [],
        'expr': {g: [expr.get(g, {}).get(uid, 0) for uid in uids] for g in (genes or [])}
                if rows else {},
    }


@heavy
def module_score(dataset: str, sample: str, genes: List[str]) -> List[float]:
    """Per-spot module score: mean log1p(UMI) over the gene set (Seurat-style
    simplification; spots where every gene is 0 score 0). Returns one score
    per spot, aligned with the slide's unit order (ORDER BY unit_id) — the
    frontend indexes by position. Vectorised: one dense (n_genes, n_spots)
    array, mean over the expressed entries only (was a Python per-spot loop)."""
    con = _connect(dataset)
    try:
        uids = [r[0] for r in con.execute(
            'SELECT unit_id FROM units WHERE sample_id = ? ORDER BY unit_id',
            (sample,)).fetchall()]
        rows = []
        for g in genes:
            row = con.execute(
                'SELECT idx, val FROM expr WHERE gene = ? COLLATE NOCASE',
                (g,)).fetchone()
            if row:
                rows.append((g, _decompress_int32(row[0]), _decompress_int32(row[1])))
    finally:
        con.close()
    if not uids:
        return []
    if not rows:
        return []
    M = np.stack([_align_expr(uids, idx, val) for _, idx, val in rows])
    pos = M > 0
    sums = np.where(pos, np.log1p(M), 0.0).sum(axis=0)
    counts = pos.sum(axis=0)
    score = np.where(counts > 0, sums / np.maximum(counts, 1), 0.0)
    # Nothing measurable on this slide -> empty list, not a flat all-zero map.
    # A dataset can hold a gene name whose expression only covers other slides
    # (see headneck_OSCC_spatial), and a panel gene can be absent altogether;
    # returning zeros there would look like "this signature is off everywhere"
    # instead of "no data on this slide" (the frontend renders its empty state).
    if not float(score.max()) > 0:
        return []
    return [float(v) for v in score]


@heavy
def tumor_stroma_interface(dataset: str, sample: str, thr: float = 0.4) -> Tuple[List[str], str]:
    """Tumor–stroma interface per spot, following ccRCC_analysis_src.R:
      tumour score, per spot:
        deconvolution available -> Malignant + SEM1_tumor_cells (frac)
        otherwise (pucks without cell_frac) -> treat the spot as 100% of its
          major cell type: major_cell_type 'Tumor' scores 1, everything else 0
      Tumour cell-dominant  when tumour score > thr (default 0.4)
      Normal cell-dominant  when tumour score < thr
      Boundary      = a normal spot adjacent (Euclidean distance < 2 grid
                      units, grid unit = median nearest-neighbour spacing)
                      to at least one tumour spot
    Returns (labels aligned with slide_spots() ORDER BY unit_id, mode) where
    mode = 'frac' when any spot has deconvolution, else 'major' (threshold is
    meaningless for the major-only mode: scores are exactly 0/1)."""
    key = (dataset, sample, round(float(thr), 4))
    cached = _TSI_CACHE.get(key)
    if cached is not None:
        return cached
    rows = None
    tcols = _tumor_frac_cols(dataset)
    if tcols:
        # LEFT JOIN must stay LEFT: spots without a deconvolution row keep
        # their major-cell-type fallback (as in the ccRCC-only original)
        con = _connect(dataset)
        try:
            sel = ', '.join(f'c."{c}"' for c in tcols)
            rows = con.execute(
                f'SELECT u.unit_id, u.x, u.y, u.major_cell_type, {sel} '
                'FROM units u LEFT JOIN cell_frac c ON u.unit_id = c.unit_id '
                'WHERE u.sample_id = ? ORDER BY u.unit_id', (sample,)).fetchall()
        finally:
            con.close()
    if rows is None:
        con = _connect(dataset)
        try:
            rows = con.execute(
                'SELECT unit_id, x, y, major_cell_type, NULL '
                'FROM units WHERE sample_id = ? ORDER BY unit_id',
                (sample,)).fetchall()
        finally:
            con.close()
    if not rows:
        out = [], 'major'
        _TSI_CACHE[key] = out
        return out
    n = len(rows)
    xs = np.array([r[1] for r in rows], dtype=float)
    ys = np.array([r[2] for r in rows], dtype=float)
    # tumour score per spot: deconvolution where present; spots without a
    # cell_frac row (or datasets without a tumour column at all) are treated
    # as 100% of their major cell type (tumour label = 1)
    has_frac = np.array([r[4] is not None for r in rows], dtype=bool)
    frac_ts = np.array([sum(float(v) if v is not None else 0.0 for v in r[4:])
                        for r in rows], dtype=float)
    tset = _tumor_major_labels(dataset)
    major_ts = np.array([1.0 if str(r[3] or '').strip() in tset else 0.0
                         for r in rows], dtype=float)
    tumor = np.where(has_frac, frac_ts, major_ts)
    mode = 'frac' if bool(has_frac.any()) else 'major'
    is_mal = tumor > thr
    is_norm = tumor < thr
    # adjacency threshold: 2 grid units, grid unit = median nearest-neighbour
    # spacing (R: pdist on integer col/row < 2 -> orthogonal + diagonal
    # neighbours, 1 and ~1.73 grid units; 1.8 keeps both, excludes distance-2)
    # Vectorised (high-resolution friendly): a single C-level query_pairs call
    # returns every adjacent pair, then np.logical_or.at marks the normal end
    # of each tumour–normal pair. The old per-spot query_ball_point Python
    # loop was the bottleneck at ~10^6 spots (seconds -> ~0.1s).
    from scipy.spatial import cKDTree
    coords = np.c_[xs, ys]
    tree = cKDTree(coords)
    # grid unit = median nearest-neighbour spacing. Degenerate slides (a
    # single spot, or all spots coincident giving a 0 spacing) have no grid
    # scale: skip the pair search instead of deriving a NaN/inf tolerance
    # (the k=2 tree query itself raises on a one-spot slide).
    tol = 0.0
    if n > 1:
        d, _ = tree.query(coords, k=2)
        med = float(np.median(d[:, 1]))
        if med > 0 and math.isfinite(med):
            tol = 1.8 * med
    boundary = np.zeros(n, dtype=bool)
    if tol > 0:
        pairs = tree.query_pairs(tol, output_type='ndarray')  # (m, 2), i < j
        if pairs.size:
            a, b = pairs[:, 0], pairs[:, 1]
            # strict semantics (as in the R script): only a spot strictly below
            # the threshold is a candidate Boundary — a pair is mixed only when
            # one end is tumour (> thr) and the other strictly normal (< thr)
            m1 = is_mal[a] & is_norm[b]   # (tumour, normal)
            m2 = is_norm[a] & is_mal[b]   # (normal, tumour)
            normal_end = np.concatenate([b[m1], a[m2]])
            np.logical_or.at(boundary, normal_end, True)
    out = []
    for i in range(n):
        if boundary[i]:
            out.append('Boundary')
        elif is_mal[i]:
            out.append('Tumor cell-dominant')
        else:
            out.append('Normal cell-dominant')
    _TSI_CACHE[key] = (out, mode)
    return out, mode


def _clinical_value(sample_row: dict, clin: str) -> Optional[float]:
    """Numeric encoding for a clinical value: raw float for NUMERIC_CLIN,
    0/1 for the two dominant levels of any other column."""
    v = sample_row.get(clin)
    if v is None or str(v).strip() == '':
        return None
    s = str(v).strip()
    if clin in NUMERIC_CLIN:
        try:
            return float(s)
        except ValueError:
            return None
    return None  # categorical handled by caller via _binary_encode


def raw_types(dataset: str) -> List[str]:
    """Fine-grained cell_type_raw labels, most abundant first. Single-char
    labels ('e','c','d') and empty/unknown values are noise and dropped.
    Cached per dataset (static)."""
    cached = _RAW_TYPES_CACHE.get(dataset)
    if cached is not None:
        return cached
    con = _connect(dataset)
    try:
        unit_cols = [r[1] for r in con.execute('PRAGMA table_info(units)')]
        if 'cell_type_raw' not in unit_cols:
            rows = []
        else:
            rows = con.execute(
                "SELECT cell_type_raw, COUNT(*) FROM units "
                "WHERE cell_type_raw IS NOT NULL AND TRIM(cell_type_raw) != '' "
                "GROUP BY cell_type_raw ORDER BY COUNT(*) DESC").fetchall()
    finally:
        con.close()
    out = []
    for lab, _ in rows:
        s = lab.strip()
        if len(s) <= 1:
            continue
        if s.lower() in ('unknown', 'na', 'nan', 'none'):
            continue
        out.append(s)
    _RAW_TYPES_CACHE[dataset] = out
    return out


def composition_raw_by_sample(dataset: str) -> Dict[str, Dict[str, float]]:
    """Sample-level fraction per fine-grained cell_type_raw label (spot count
    / sample total, tumour labels kept as-is — no exclusion). Cached per
    dataset (static)."""
    cached = _COMP_RAW_CACHE.get(dataset)
    if cached is not None:
        return cached
    con = _connect(dataset)
    try:
        unit_cols = [r[1] for r in con.execute('PRAGMA table_info(units)')]
        if 'cell_type_raw' not in unit_cols:
            rows = []
        else:
            rows = con.execute(
                'SELECT sample_id, cell_type_raw, COUNT(*) FROM units '
                'GROUP BY sample_id, cell_type_raw').fetchall()
    finally:
        con.close()
    tot: Dict[str, int] = {}
    for sid, _, n in rows:
        tot[sid] = tot.get(sid, 0) + n
    agg: Dict[str, Dict[str, float]] = {}
    for sid, lab, n in rows:
        s = (lab or '').strip()
        if not s or len(s) <= 1 or s.lower() in ('unknown', 'na', 'nan', 'none'):
            continue
        agg.setdefault(sid, {})[s] = n / (tot.get(sid, 0) or 1)
    _COMP_RAW_CACHE[dataset] = agg
    return agg


def composition_by_sample(dataset: str) -> Dict[str, Dict[str, float]]:
    """Sample-aggregated deconvolution fraction from cell_frac: tumour cells
    (Malignant / SEM1_tumor_cells for ccRCC — the tumour columns are
    dataset-specific, see _tumor_frac_cols) keep their raw fraction; TME
    cells are re-based to the non-tumour total (frac / (row sum - tumour))
    per spot, then averaged per sample. NOTE the two statistics use their own
    denominators on purpose: tumour = mean raw fraction over ALL spots of the
    slide; TME = mean re-based fraction over spots that have a positive
    non-tumour total. They are not additive within a slide and are never
    plotted on the same axis. Only covers slides with deconvolution; {} for
    datasets without a cell_frac table. Cached per dataset (static)."""
    cached = _COMP_BY_SAMPLE_CACHE.get(dataset)
    if cached is not None:
        return cached
    frac_cols = _frac_cols(dataset)
    if not frac_cols:
        _COMP_BY_SAMPLE_CACHE[dataset] = {}
        return {}
    tcols = _tumor_frac_cols(dataset)
    tme_cols = _tme_frac_cols(dataset)  # canonical TME order (excl. duplicates)
    t_idx = {c: i for i, c in enumerate(frac_cols)}
    con = _connect(dataset)
    try:
        frac_cols_sql = ', '.join(f'c."{c}"' for c in frac_cols)
        rows = con.execute(
            f'SELECT u.sample_id, {frac_cols_sql} '
            f'FROM cell_frac c JOIN units u ON u.unit_id = c.unit_id').fetchall()
    finally:
        con.close()
    agg: Dict[str, Dict[str, float]] = {}
    cnt_tme: Dict[str, int] = {}
    cnt_all: Dict[str, int] = {}
    for r in rows:
        sid = r[0]
        vals = [float(v) if v is not None else 0.0 for v in r[1:]]
        cnt_all[sid] = cnt_all.get(sid, 0) + 1
        e = agg.setdefault(sid, {})
        # Rebase to the real non-tumour total: row-sum minus the tumour
        # columns (ccRCC_analysis_src.R "13.4"). A hardcoded 1.0 - tumour
        # denominator silently assumes every spot's fractions sum to 1,
        # which RCTD-style weights do not guarantee (ccRCC row sums span
        # ~0.5-1.5): the TME fractions would be systematically inflated.
        tsum = sum(vals[t_idx[c]] for c in tcols)
        denom = sum(vals) - tsum
        for col in tcols:
            e[col] = e.get(col, 0.0) + vals[t_idx[col]]
        if denom > 1e-9:
            for col in tme_cols:
                e[col] = e.get(col, 0.0) + vals[t_idx[col]] / denom
            cnt_tme[sid] = cnt_tme.get(sid, 0) + 1
    for sid, e in agg.items():
        for col in tme_cols:
            e[col] = round(e[col] / max(1, cnt_tme.get(sid, 0)), 6)
        for col in tcols:
            e[col] = round(e[col] / max(1, cnt_all.get(sid, 0)), 6)
    _COMP_BY_SAMPLE_CACHE[dataset] = agg
    return agg


def major_types(dataset: str) -> List[str]:
    """Major cell-type labels from units (covers every slide), most abundant
    first; empty annotations and the tumour compartment are excluded.
    Cached per dataset (static)."""
    cached = _MAJOR_TYPES_CACHE.get(dataset)
    if cached is not None:
        return cached
    con = _connect(dataset)
    try:
        rows = con.execute(
            "SELECT major_cell_type, COUNT(*) FROM units "
            "WHERE major_cell_type IS NOT NULL AND TRIM(major_cell_type) != '' "
            "GROUP BY major_cell_type ORDER BY COUNT(*) DESC").fetchall()
    finally:
        con.close()
    out = [r[0] for r in rows if r[0] not in TME_MAJOR_EXCLUDE]
    _MAJOR_TYPES_CACHE[dataset] = out
    return out


def composition_major_by_sample(dataset: str) -> Dict[str, Dict[str, float]]:
    """Sample-level TME major-cell-type fraction from units counts, tumour-
    excluded: type / (total spots - tumour spots). Covers every slide.

    Resolution rule: the higher-resolution `cell_type_raw` annotation is
    preferred — every spot with a raw label contributes to its major type
    (raw sub-labels aggregate up by summation), and spots without a raw label
    fall back to `major_cell_type` directly. Equivalent to grouping by
    major_cell_type while the two columns agree (as they do today), but keeps
    spots that only carry a raw label from being dropped.

    Cached per dataset (static)."""
    cached = _COMP_MAJOR_CACHE.get(dataset)
    if cached is not None:
        return cached
    con = _connect(dataset)
    try:
        unit_cols = [r[1] for r in con.execute('PRAGMA table_info(units)')]
        if 'cell_type_raw' in unit_cols:
            rows = con.execute(
                'SELECT sample_id, major_cell_type, cell_type_raw, COUNT(*) '
                'FROM units GROUP BY sample_id, major_cell_type, cell_type_raw').fetchall()
        else:
            # platform without a raw annotation: aggregate on major only (the
            # empty-raw fallback keeps the majority-vote mapping inert)
            rows = con.execute(
                'SELECT sample_id, major_cell_type, NULL, COUNT(*) '
                'FROM units GROUP BY sample_id, major_cell_type').fetchall()
    finally:
        con.close()
    # raw -> major mapping by majority vote over co-occurring (raw, major)
    # pairs. Today the two columns always agree; the mapping only matters if
    # future data has spots with a raw label but an empty major column.
    votes: Dict[str, Dict[str, int]] = {}
    for sid, major, raw, n in rows:
        m = str(major or '').strip()
        r = str(raw or '').strip()
        if m and r:
            d = votes.setdefault(r, {})
            d[m] = d.get(m, 0) + n
    sub_to_major = {r: max(c, key=c.get) for r, c in votes.items()}
    # aggregate per sample: raw label wins (mapped up to its major), empty raw
    # falls back to the major column
    tot: Dict[str, int] = {}
    tum: Dict[str, int] = {}
    eff: Dict[str, Dict[str, int]] = {}
    for sid, major, raw, n in rows:
        m = str(major or '').strip()
        r = str(raw or '').strip()
        label = (sub_to_major.get(r) or m) if r else m
        tot[sid] = tot.get(sid, 0) + n  # every spot counts toward the denominator
        if not label:
            continue  # unannotated spot: no type to attribute
        if label in TME_MAJOR_EXCLUDE:
            tum[sid] = tum.get(sid, 0) + n
        else:
            e = eff.setdefault(sid, {})
            e[label] = e.get(label, 0) + n
    out: Dict[str, Dict[str, float]] = {}
    for sid, counts in eff.items():
        denom = (tot.get(sid, 0) or 1) - tum.get(sid, 0)
        if denom <= 0:
            continue
        out[sid] = {t: n / denom for t, n in counts.items()}
    _COMP_MAJOR_CACHE[dataset] = out
    return out


@heavy
def composition_clin_corr(dataset: str, celltype: str, clin: str) -> dict:
    """2.1: per-sample fraction of `celltype` vs numeric/binary `clin`,
    Spearman rho + p + points. `celltype` is either a major cell type
    (covers every slide) or a deconvolution FRAC_COLS name (subset of
    slides). `coverage` reports how many slides the fraction is based on.
    Returns {} when not computable."""
    fracs, source = _composition_source(dataset, celltype)
    if not fracs:
        return {}
    samples = {s['sample_id']: s['clinical'] for s in slide_samples(dataset)}
    # numeric columns are detected from the data itself (the old hardcoded
    # NUMERIC_CLIN list only matched the ccRCC schema); anything else is
    # encoded 0/1 over its two dominant levels
    numeric = bool(fracs) and all(
        is_float(str(samples.get(s, {}).get(clin, '')).strip())
        for s in fracs if samples.get(s, {}).get(clin))
    # levels for binary encoding of `clin`
    vals = [str(samples.get(s, {}).get(clin, '')).strip()
            for s in fracs if samples.get(s, {}).get(clin)]
    levels = sorted(set(v for v in vals if v))
    xs, ys = [], []
    for sid, f in fracs.items():
        clin_raw = samples.get(sid, {}).get(clin)
        if clin_raw is None or str(clin_raw).strip() == '':
            continue
        s = str(clin_raw).strip()
        if numeric:
            y = float(s)
        else:
            if len(levels) != 2:
                continue
            y = 1.0 if s == levels[1] else (0.0 if s == levels[0] else None)
            if y is None:
                continue
        xs.append(f.get(celltype, 0.0))
        ys.append(y)
    if len(xs) < 10:
        return {}
    rho, p = _spearman(xs, ys)
    fit = _ols_fit(xs, ys)
    return {
        'celltype': celltype, 'clin': clin, 'source': source,
        'coverage': len(fracs),
        'points': [{'x': x, 'y': y} for x, y in zip(xs, ys)],
        'rho': round(rho, 4), 'p': round(p, 6), 'n': len(xs),
        'levels': levels if len(levels) == 2 else None,
        'fit': fit,
    }


def _composition_source(dataset: str, celltype: str):
    """({sample_id: {celltype: TME frac}}, source) for a celltype label:
    FRAC_COLS names resolve to deconvolution (cell_frac, subset of slides),
    major cell types use units counts (all slides, tumour excluded).
    Deconvolution is checked first: 'Myeloid' exists in both sets and must
    mean deconvolution, not the identically-named major type. ({}, None) when
    unknown."""
    mtypes = set(major_types(dataset))
    if celltype in _frac_cols(dataset) \
            and celltype not in _FRAC_TME_EXCLUDE.get(dataset, set()):
        return composition_by_sample(dataset), 'deconv'
    if celltype in mtypes:
        return composition_major_by_sample(dataset), 'major'
    if celltype in raw_types(dataset):
        return composition_raw_by_sample(dataset), 'raw'
    return {}, None


def _ols_fit(xs: List[float], ys: List[float]) -> List[dict]:
    """OLS fit line with 95% CI, sampled across the x range (for scatter plot).
    Returns [{x, y, lo, hi}] or [] when the fit degenerates."""
    from scipy.stats import linregress, t
    try:
        res = linregress(xs, ys)
    except Exception:
        return []
    n = len(xs)
    if n < 3 or not np.isfinite(res.slope):
        return []
    xs_sorted = sorted(xs)
    lo_x, hi_x = xs_sorted[0], xs_sorted[-1]
    span = hi_x - lo_x
    if span <= 0:
        return []
    xs_hat = [lo_x + span * i / 49 for i in range(50)]
    x_mean = float(np.mean(xs))
    sxx = float(sum((x - x_mean) ** 2 for x in xs))
    tcrit = t.ppf(0.975, n - 2)
    se_reg = res.stderr  # slope std error
    out = []
    for x in xs_hat:
        y = res.intercept + res.slope * x
        # standard error of the MEAN prediction at x: sigma*sqrt(1/n + (x-xbar)^2/Sxx).
        # res.stderr is the SLOPE SE (sigma/sqrt(Sxx)) — using it directly makes
        # the band 3-10x too narrow (and wrong-shaped) at x=xbar.
        se_pred = se_reg * (sxx / n + (x - x_mean) ** 2) ** 0.5
        out.append({'x': float(round(x, 4)), 'y': float(round(y, 4)),
                    'lo': float(round(y - tcrit * se_pred, 4)),
                    'hi': float(round(y + tcrit * se_pred, 4))})
    return out


@heavy
def pairwise_rho(dataset: str, ct_a: str, ct_b: str,
                 group: Optional[str] = None) -> dict:
    """2.2: per-slide spot-level Spearman rho between two TME cell-type
    fractions, one rho per slide, grouped by a clinical variable when given.
    Follows ccRCC_analysis_src.R "13.4": each spot's fractions are re-based
    to the non-tumour total (frac / (1 - tumour)) before correlating. The
    tumour columns are dataset-specific (see _tumor_frac_cols); datasets
    without deconvolution return {}."""
    frac_cols = _frac_cols(dataset)
    if not frac_cols or ct_a not in frac_cols or ct_b not in frac_cols:
        return {}
    tcols = _tumor_frac_cols(dataset)
    t_idx = {c: i for i, c in enumerate(frac_cols)}
    tme_set = set(_tme_frac_cols(dataset))
    a_is_tme = ct_a in tme_set
    b_is_tme = ct_b in tme_set
    sel = ', '.join(f'c."{c}"' for c in frac_cols)
    con = _connect(dataset)
    try:
        rows = con.execute(
            f'SELECT u.sample_id, {sel} '
            f'FROM cell_frac c JOIN units u ON u.unit_id = c.unit_id '
            f'WHERE c."{ct_a}" IS NOT NULL AND c."{ct_b}" IS NOT NULL').fetchall()
    finally:
        con.close()
    # tumour columns use their raw fraction; TME columns are re-based to the
    # non-tumour total per spot (no-op when the dataset has no tumour column)
    by_sample: Dict[str, Tuple[List[float], List[float]]] = {}
    for row in rows:
        sid = row[0]
        vals = [float(v) if v is not None else 0.0 for v in row[1:]]
        # real non-tumour total per spot (R "13.4"): row sum minus tumour
        # columns — not 1.0 - tumour, which assumes row sums of 1
        tsum = sum(vals[t_idx[c]] for c in tcols)
        denom = sum(vals) - tsum
        if a_is_tme or b_is_tme:
            if denom <= 0:
                continue   # a TME column needs a positive non-tumour total
            av = (vals[t_idx[ct_a]] / denom) if a_is_tme else vals[t_idx[ct_a]]
            bv = (vals[t_idx[ct_b]] / denom) if b_is_tme else vals[t_idx[ct_b]]
        else:
            av, bv = vals[t_idx[ct_a]], vals[t_idx[ct_b]]  # both tumour: raw
        e = by_sample.setdefault(sid, ([], []))
        e[0].append(av)
        e[1].append(bv)
    samples = {s['sample_id']: s['clinical'] for s in slide_samples(dataset)}
    slides = []
    for sid, (av, bv) in by_sample.items():
        if len(av) < 5:
            continue
        rho, _ = _spearman(av, bv)
        g = None
        if group:
            g = samples.get(sid, {}).get(group) or None
        slides.append({'sample_id': sid, 'rho': round(rho, 4),
                       'n_spots': len(av), 'group': g})
    return {'ct_a': ct_a, 'ct_b': ct_b, 'group': group,
            'coverage': len(slides), 'slides': slides}


def _spearman(x: List[float], y: List[float]) -> Tuple[float, float]:
    """Spearman rho + two-sided p (scipy)."""
    from scipy.stats import spearmanr
    rho, p = spearmanr(x, y)
    if rho is None or np.isnan(rho):
        return 0.0, 1.0
    return float(rho), float(p)
