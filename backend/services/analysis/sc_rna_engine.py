"""
sc_rna_engine.py -- single-cell RNA analysis for Integrative_hub datasets
(ccRCC_scRNA_ICB; datasets without cell-level structure are detected as
non-scRNA).

Schema notes (ccRCC_scRNA_ICB.sqlite):
  cells(cell_id, sample_id, barcode, n_counts, n_genes, percent_mt,
        percent_rb, celltype_top, celltype_sub, umap_1, umap_2)
  sub_umap(cell_id, lineage, sub_umap_1, sub_umap_2, celltype_sub)
        -- per-lineage re-clustered UMAP (one view per lineage, cell level)
  metacells(meta_id, x, y, n_cells, celltype_top, celltype_sub, cell_ids)
        -- meta-cell downsampling; SUM(n_cells) == total cells
  expr / meta_expr(gene, nnz, idx, val) -- sparse per-gene arrays, zstd
        compressed; expr.idx = cell_id and val = raw UMI count (int32),
        meta_expr.idx = meta_id and val = log1p-CPM float (float32 in
        ccRCC, float16 in the other six scRNA hubs)
  gene_stats(sample_id, gene, mean_log1p, sd_log1p)
  type_agg(sample_id, lineage, celltype_sub, n_cells) -- sums to samples.n_cells
  samples(sample_id, <clinical columns>)

Provided views (read-only, no db writes):
  - meta-cell UMAP overview: every meta-cell x/y + top/sub cell type
  - per-lineage sub-UMAP: re-clustered coords + celltype_sub (indexed),
    fetched only after a lineage is selected -- the left overview stays
    meta-cell level
  - numeric colouring: single-gene log1p expression or multi-gene module
    score (mean log1p over expressed genes), per meta-cell or per cell
  - 2.1 composition vs clinical: sample-level celltype_sub fraction vs a
    two-level clinical variable, Spearman rho + p + per-sample points
  - 2.2 composition by clinical group: per-sample celltype_sub fraction,
    box + jitter per clinical level

Clinical variables never colour the UMAPs; they only drive the composition
statistics section (second panel).
"""
import os
import sqlite3
import threading

import zstandard
import numpy as np
from typing import Dict, List, Optional, Tuple

from services.analysis import spatial_engine as se  # reuse _spearman / _ols_fit
from services.analysis.compute_gate import heavy

# Roots come from config (module may move into a subpackage).
from config import DATA_HUB_DIR, DATASET_AGG_DIR

PROJECT_ROOT = str(DATASET_AGG_DIR.parent)
DATA_HUB = str(DATA_HUB_DIR)

# samples columns usable as a clinical axis (deprecated fallback: the hub now
# hosts seven scRNA datasets with different samples schemas, so clinical
# columns are resolved per dataset via _clin_cols)
CLIN_COLS = ['sex', 'age', 'stage', 'T', 'N', 'M', 'ISUP_grade', 'necrosis',
             'sarcomatoid', 'region', 'region_sub', 'treatment', 'response',
             'pre_post_ICB', 'DNA_variation']

# samples columns treated as identifiers / derived counts, never offered as a
# clinical axis (patient/dataset metadata or constants)
_CLIN_EXCLUDE = {'sample_id', 'dataset', 'patient', 'patient_id', 'donor_id',
                 'gsm', 'n_cells', 'n_units', 'disease'}
_CLIN_CACHE: Dict[str, list] = {}


def _clin_cols(dataset: str) -> List[str]:
    """samples columns usable as a clinical axis for the composition stats:
    every non-identifier column (identifiers / derived counts / dataset
    constants excluded), in database order. Mirrors the old ccRCC CLIN_COLS
    contract, but reads the per-dataset schema so each Integrative_hub
    dataset offers its own meaningful columns (e.g. headneck 'hpv'/'site',
    stomach 'hpylori'/'smoking')."""
    cached = _CLIN_CACHE.get(dataset)
    if cached is not None:
        return cached
    con = _connect(dataset)
    try:
        out = [r[1] for r in con.execute('PRAGMA table_info(samples)')
               if r[1] not in _CLIN_EXCLUDE]
    finally:
        con.close()
    _CLIN_CACHE[dataset] = out
    return out


def _default_clin(dataset: str) -> str:
    """First usable clinical column of the dataset (seeds the marker heatmap
    when a requested / favourite column does not exist there)."""
    cols = _clin_cols(dataset)
    return cols[0] if cols else CLIN_COLS[0]

# ZstdDecompressor is not thread-safe; sync endpoints run in a worker-thread
# pool, so one shared instance could raise `Src size is incorrect` under
# concurrent cell-level requests. One decompressor per thread instead.
_DCTX_LOCAL = threading.local()


def _dctx() -> 'zstandard.ZstdDecompressor':
    ctx = getattr(_DCTX_LOCAL, 'dctx', None)
    if ctx is None:
        ctx = zstandard.ZstdDecompressor()
        _DCTX_LOCAL.dctx = ctx
    return ctx

# process-lifetime caches (static data, rebuilt on restart)
_META_CACHE: Dict[str, dict] = {}
_LINEAGE_CACHE: Dict[str, list] = {}
_SUB_UMAP_CACHE: Dict[str, dict] = {}
_FULL_UMAP_CACHE: Dict[str, dict] = {}


def _db(dataset: str) -> str:
    return os.path.join(DATA_HUB, 'Integrative_hub', 'ocea_db', f'{dataset}.sqlite')


def _connect(dataset: str) -> sqlite3.Connection:
    path = _db(dataset)
    if not os.path.exists(path):
        raise FileNotFoundError(f'no Integrative_hub db for {dataset}')
    return sqlite3.connect(path)


def is_sc_rna(dataset: str) -> bool:
    """True when the dataset has cell-level scRNA structure (sub_umap table)."""
    try:
        con = _connect(dataset)
        try:
            tables = {r[0] for r in con.execute(
                "SELECT name FROM sqlite_master WHERE type='table'")}
            return 'sub_umap' in tables
        finally:
            con.close()
    except FileNotFoundError:
        return False


def _sparse_expr(con: sqlite3.Connection, table: str, gene: str
                 ) -> Dict[int, float]:
    """zstd sparse row -> {unit_id: value}. `table` is 'expr' (idx = cell_id,
    val = raw UMI count as int32) or 'meta_expr' (idx = meta_id, val = log1p-CPM
    float32/float16, returned as float)."""
    try:
        row = con.execute(
            f'SELECT nnz, idx, val FROM {table} WHERE gene = ? COLLATE NOCASE',
            (gene,)).fetchone()
    except sqlite3.OperationalError:
        return {}
    if not row:
        return {}
    idx_b, val_bytes = row[1], row[2]
    try:
        idx = np.frombuffer(_dctx().decompress(idx_b), dtype='<i4')
        if len(idx) == 0:
            return {}   # gene with no expressed cells in this table
        if table == 'meta_expr':
            val = _decode_meta_expr_val(_dctx().decompress(val_bytes), len(idx))
            return {int(i): float(v) for i, v in zip(idx, val)}
        val = np.frombuffer(_dctx().decompress(val_bytes), dtype='<i4')
        if len(val) != len(idx):
            return {}   # corrupt/truncated val blob: treat the gene as absent
        return {int(i): int(v) for i, v in zip(idx, val)}
    except (ValueError, zstandard.ZstdError):
        # empty/corrupt zstd blob (or a bad float/val length): degrade to an
        # absent gene instead of a 500, like _marker_scores' empty-row guard
        return {}


def _decode_meta_expr_val(val_bytes: bytes,
                          idx_len: int) -> np.ndarray:
    """Decode a zstd-decompressed meta_expr.val blob into float32 values.

    The val column is stored as log1p-CPM float per meta-cell, but the float
    width differs by dataset: ccRCC writes float32, the other six scRNA hubs
    write float16 (2 bytes per value, i.e. half of idx). The byte-length
    ratio vs len(idx) disambiguates without a per-dataset flag.
    """
    if idx_len <= 0:
        raise ValueError(f'meta_expr idx length {idx_len} must be positive')
    n = len(val_bytes) // idx_len
    if n == 0 or len(val_bytes) != n * idx_len:
        raise ValueError(f'meta_expr.val blob length {len(val_bytes)} is not a '
                         f'valid float multiple of idx length {idx_len}')
    if n <= 2:
        return np.frombuffer(val_bytes, dtype='<f2').astype(np.float32)
    return np.frombuffer(val_bytes, dtype='<f4')


def _unit_module(con: sqlite3.Connection, table: str, genes: List[str],
                 uid_filter: Optional[set] = None) -> Dict[int, float]:
    """Per-unit module score: mean expression over the gene set (only
    expressed genes contribute; 0.0 when none are expressed), Seurat-style.
    Same rule as spatial_engine.module_score. For `expr` (raw counts) the
    per-gene value is log1p(count); for `meta_expr` the stored value is
    already on the log1p scale and is averaged as-is."""
    scaled = table == 'meta_expr'
    per_gene = [d for g in genes if (d := _sparse_expr(con, table, g))]
    if not per_gene:
        return {}
    uids = set().union(*per_gene) if per_gene else set()
    if uid_filter is not None:
        uids &= uid_filter
    out = {}
    for uid in uids:
        if scaled:
            vals = [float(d[uid]) for d in per_gene if d.get(uid, 0) > 0]
        else:
            vals = [float(np.log1p(d[uid])) for d in per_gene if d.get(uid, 0) > 0]
        out[int(uid)] = float(np.mean(vals)) if vals else 0.0
    return out


# ── overview / per-lineage views ──────────────────────────────────────
def meta_cells(dataset: str) -> dict:
    """Meta-cell UMAP overview: every meta-cell + top/sub cell type."""
    cached = _META_CACHE.get(dataset)
    if cached is not None:
        return cached
    con = _connect(dataset)
    try:
        lin_of = {cid: lin for cid, lin in con.execute(
            'SELECT cell_id, lineage FROM sub_umap')}
        # cell_ids is a build-time column of metacells; a dataset without it
        # (or with a corrupt/empty blob) reports no lineage instead of a 500
        mc_cols = [r[1] for r in con.execute('PRAGMA table_info(metacells)')]
        has_cell_ids = 'cell_ids' in mc_cols
        sel = ('meta_id, x, y, celltype_top, celltype_sub, n_cells'
               + (', cell_ids' if has_cell_ids else ''))
        rows = con.execute(f'SELECT {sel} FROM metacells ORDER BY meta_id').fetchall()
    finally:
        con.close()
    out = {'metacells': []}
    for r in rows:
        # majority lineage of the meta-cell's contained cells ({}-fallback for
        # corrupt/empty blobs keeps the view loadable)
        cnt: Dict[str, int] = {}
        if has_cell_ids and r[6]:
            try:
                cids = np.frombuffer(_dctx().decompress(r[6]), dtype='<i4')
            except (ValueError, zstandard.ZstdError):
                cids = np.empty(0, dtype='<i4')
            for c in cids:
                l = lin_of.get(int(c))
                if l:
                    cnt[l] = cnt.get(l, 0) + 1
        lin = max(cnt, key=cnt.get) if cnt else ''
        out['metacells'].append({
            'id': r[0], 'x': round(r[1], 3), 'y': round(r[2], 3),
            'celltype_top': r[3], 'celltype_sub': r[4], 'n_cells': r[5],
            'lineage': lin})
    _META_CACHE[dataset] = out
    return out


def lineages(dataset: str) -> list:
    """Lineages with cell counts + sub cell types (from sub_umap)."""
    cached = _LINEAGE_CACHE.get(dataset)
    if cached is not None:
        return cached
    con = _connect(dataset)
    try:
        rows = con.execute(
            'SELECT lineage, COUNT(*) FROM sub_umap GROUP BY lineage '
            'ORDER BY COUNT(*) DESC').fetchall()
        subs = {}
        for lineage, sub in con.execute(
                'SELECT DISTINCT lineage, celltype_sub FROM sub_umap'):
            subs.setdefault(lineage, []).append(sub)
    finally:
        con.close()
    out = [{'lineage': r[0], 'n_cells': r[1], 'n_sub': len(subs.get(r[0], [])),
            'subs': sorted(subs.get(r[0], []))} for r in rows]
    _LINEAGE_CACHE[dataset] = out
    return out


@heavy
def sub_umap(dataset: str, lineage: str) -> dict:
    """Per-lineage re-clustered UMAP: coords + celltype_sub as an index array
    (sub_names carries the labels) + cell_ids so per-cell value lookups stay
    aligned (cell ids are not contiguous across the full dataset)."""
    key = f'{dataset}::{lineage}'
    cached = _SUB_UMAP_CACHE.get(key)
    if cached is not None:
        return cached
    con = _connect(dataset)
    try:
        rows = con.execute(
            'SELECT cell_id, sub_umap_1, sub_umap_2, celltype_sub '
            'FROM sub_umap WHERE lineage = ? ORDER BY cell_id', (lineage,)).fetchall()
    finally:
        con.close()
    if not rows:
        cached = {'lineage': lineage, 'n_cells': 0, 'xs': [], 'ys': [],
                  'subs': [], 'sub_names': [], 'cell_ids': []}
        _SUB_UMAP_CACHE[key] = cached
        return cached
    subs_idx: Dict[str, int] = {}
    sub_names: List[str] = []
    subs: List[int] = []
    cell_ids: List[int] = []
    for cid, x, y, s in rows:
        if s not in subs_idx:
            subs_idx[s] = len(sub_names)
            sub_names.append(s)
        subs.append(subs_idx[s])
        cell_ids.append(cid)
    cached = {
        'lineage': lineage,
        'n_cells': len(rows),
        'xs': [round(r[1], 2) for r in rows],
        'ys': [round(r[2], 2) for r in rows],
        'subs': subs,
        'sub_names': sub_names,
        'cell_ids': cell_ids,
    }
    _SUB_UMAP_CACHE[key] = cached
    return cached


@heavy
def full_umap(dataset: str, lineage: str) -> dict:
    """The cells of one lineage projected onto the full-dataset UMAP
    (cells.umap_1/2) -- the same coordinate system as the meta-cell
    overview, so the two panels can be compared positionally. Same output
    shape as sub_umap (xs/ys/subs/sub_names/cell_ids) so the frontend
    renders either projection through the same code path. cell_ids are the
    same set as sub_umap (one row per cell in that lineage)."""
    key = f'{dataset}::{lineage}'
    cached = _FULL_UMAP_CACHE.get(key)
    if cached is not None:
        return cached
    con = _connect(dataset)
    try:
        rows = con.execute(
            'SELECT s.cell_id, c.umap_1, c.umap_2, s.celltype_sub '
            'FROM sub_umap s JOIN cells c USING (cell_id) '
            'WHERE s.lineage = ? ORDER BY s.cell_id', (lineage,)).fetchall()
    finally:
        con.close()
    if not rows:
        cached = {'lineage': lineage, 'n_cells': 0, 'xs': [], 'ys': [],
                  'subs': [], 'sub_names': [], 'cell_ids': []}
        _FULL_UMAP_CACHE[key] = cached
        return cached
    subs_idx: Dict[str, int] = {}
    sub_names: List[str] = []
    subs: List[int] = []
    cell_ids: List[int] = []
    for cid, x, y, s in rows:
        if s not in subs_idx:
            subs_idx[s] = len(sub_names)
            sub_names.append(s)
        subs.append(subs_idx[s])
        cell_ids.append(cid)
    cached = {
        'lineage': lineage,
        'n_cells': len(rows),
        'xs': [round(r[1], 2) for r in rows],
        'ys': [round(r[2], 2) for r in rows],
        'subs': subs,
        'sub_names': sub_names,
        'cell_ids': cell_ids,
    }
    _FULL_UMAP_CACHE[key] = cached
    return cached


# ── numeric colouring (single gene / module signature) ────────────────
@heavy
def meta_values(dataset: str, genes: List[str], mode: str) -> dict:
    """Per-meta-cell colour values: mode='expr' -> {gene: {meta_id: log1p}},
    mode='module' -> {meta_id: score}."""
    con = _connect(dataset)
    try:
        if mode == 'module':
            scores = _unit_module(con, 'meta_expr', genes)
            return {'genes': genes, 'mode': mode, 'scores': scores}
        expr = {}
        for g in genes:
            d = _sparse_expr(con, 'meta_expr', g)
            if d:
                expr[g] = d  # already on the log1p expression scale
        return {'genes': genes, 'mode': mode, 'expr': expr}
    finally:
        con.close()


@heavy
def cell_values(dataset: str, lineage: str, genes: List[str], mode: str) -> dict:
    """Per-cell colour values inside one lineage (expr or module)."""
    con = _connect(dataset)
    try:
        uids = set(_SUB_UMAP_CACHE.get(f'{dataset}::{lineage}', {}).get('cell_ids', []))
        if not uids:
            uids = {r[0] for r in con.execute(
                'SELECT cell_id FROM sub_umap WHERE lineage = ?', (lineage,))}
        if mode == 'module':
            scores = _unit_module(con, 'expr', genes, uid_filter=uids)
            return {'lineage': lineage, 'genes': genes, 'mode': mode, 'scores': scores}
        expr = {}
        for g in genes:
            d = _sparse_expr(con, 'expr', g)
            d = {k: float(np.log1p(v)) for k, v in d.items() if k in uids}
            if d:
                expr[g] = d
        return {'lineage': lineage, 'genes': genes, 'mode': mode, 'expr': expr}
    finally:
        con.close()


# ── composition × clinical statistics (second panel) ──────────────────
def _sub_display_key(sub: str, lin: str, multi: set) -> str:
    """Display key of one (sub, lineage) cell population in type_agg rows.
    A sub name shared by several lineages must stay split per lineage (the
    stacked composition and the 2.1/2.2 endpoints key by this name), so the
    collided ones get a lineage suffix — otherwise one lineage's cells would
    be silently merged under the other's label."""
    return f'{sub} ({lin})' if sub in multi else sub


def _multi_lineage_subs(rows: List[Tuple[str, str, str, int]]) -> set:
    """sub names appearing under more than one lineage in type_agg rows
    (sample_id, lineage, celltype_sub, n_cells)."""
    lin_of_sub: Dict[str, set] = {}
    for _sid, lin, sub, _n in rows:
        lin_of_sub.setdefault(sub, set()).add(lin)
    return {s for s, lns in lin_of_sub.items() if len(lns) > 1}


def _fraction_by_sample(dataset: str) -> Tuple[Dict[str, Dict[str, float]], List[str]]:
    """Sample-level celltype_sub fraction (n_cells / sample total) from
    type_agg. Returns ({sample_id: {sub: frac}}, [sub...]). Sub names that
    exist in several lineages are keyed by their _sub_display_key so the
    names match composition_stacked's output."""
    con = _connect(dataset)
    try:
        rows = con.execute(
            'SELECT sample_id, lineage, celltype_sub, n_cells FROM type_agg').fetchall()
        totals = con.execute(
            'SELECT sample_id, SUM(n_cells) FROM type_agg GROUP BY sample_id').fetchall()
    finally:
        con.close()
    total = dict(totals)
    multi = _multi_lineage_subs(rows)
    fracs: Dict[str, Dict[str, float]] = {}
    subs: List[str] = []
    for sid, lin, sub, n in rows:
        t = total.get(sid, 0) or 1
        # accumulate: type_agg can list the same (sample, sub) across multiple
        # lineage rows — overwriting would silently drop counts; a collided
        # sub stays split per lineage via its display key
        d = fracs.setdefault(sid, {})
        key = _sub_display_key(sub, lin, multi)
        d[key] = d.get(key, 0.0) + n / t
        if key not in subs:
            subs.append(key)
    return fracs, sorted(subs)


def composition_clin_corr(dataset: str, celltype: str, clin: str) -> dict:
    """2.1: per-sample fraction of `celltype` vs a two-level `clin`,
    Spearman rho + p + per-sample points + OLS fit. {} when not computable."""
    fracs, subs = _fraction_by_sample(dataset)
    if celltype not in subs or clin not in _clin_cols(dataset):
        return {}
    con = _connect(dataset)
    try:
        clin_of = {r[0]: r[1] for r in con.execute(
            f'SELECT sample_id, "{clin}" FROM samples')}
    finally:
        con.close()
    levels = sorted({str(v).strip() for v in clin_of.values() if v})
    if len(levels) != 2:
        return {}
    xs, ys = [], []
    for sid, f in fracs.items():
        v = clin_of.get(sid)
        if v is None or str(v).strip() == '':
            continue
        s = str(v).strip()
        y = 1.0 if s == levels[1] else (0.0 if s == levels[0] else None)
        if y is None:
            continue
        xs.append(f.get(celltype, 0.0))
        ys.append(y)
    if len(xs) < 10:
        return {}
    rho, p = se._spearman(xs, ys)
    fit = se._ols_fit(xs, ys)
    return {
        'celltype': celltype, 'clin': clin,
        'points': [{'x': x, 'y': y} for x, y in zip(xs, ys)],
        'rho': round(rho, 4), 'p': round(p, 6), 'n': len(xs),
        'levels': levels, 'fit': fit,
    }


def composition_group(dataset: str, celltype: str, clin: str) -> dict:
    """2.2: per-sample fraction of `celltype` grouped by clinical level."""
    fracs, subs = _fraction_by_sample(dataset)
    if celltype not in subs or clin not in _clin_cols(dataset):
        return {}
    con = _connect(dataset)
    try:
        rows = con.execute(
            f'SELECT sample_id, "{clin}" FROM samples').fetchall()
    finally:
        con.close()
    slides = []
    for sid, v in rows:
        if v is None or str(v).strip() == '':
            continue
        slides.append({'sample_id': sid,
                       'value': round(fracs.get(sid, {}).get(celltype, 0.0), 6),
                       'group': str(v).strip()})
    if not slides:
        return {}
    return {'celltype': celltype, 'clin': clin, 'slides': slides}


# ── QC metrics per meta-cell ──────────────────────────────────────────
_META_QC_CACHE: Dict[str, dict] = {}
_QC_METRICS = ['n_counts', 'n_genes', 'percent_mt', 'percent_rb']


def meta_qc(dataset: str) -> dict:
    """Per-meta-cell QC metrics (mean of the contained cells): n_counts,
    n_genes, percent_mt, percent_rb. Keys are meta_id; cached per process."""
    cached = _META_QC_CACHE.get(dataset)
    if cached is not None:
        return cached
    con = _connect(dataset)
    try:
        qc = {r[0]: r[1:] for r in con.execute(
            'SELECT cell_id, n_counts, n_genes, percent_mt, percent_rb FROM cells')}
        # cell_ids is a build-time column of metacells; datasets missing it
        # (or any slide with a corrupt/empty blob) degrade to no QC rather
        # than a 500
        mc_cols = [r[1] for r in con.execute('PRAGMA table_info(metacells)')]
        meta_rows = (con.execute(
            'SELECT meta_id, cell_ids FROM metacells').fetchall()
            if 'cell_ids' in mc_cols else [])
    finally:
        con.close()
    out = {m: {} for m in _QC_METRICS}
    for mid, blob in meta_rows:
        try:
            cids = np.frombuffer(_dctx().decompress(blob), dtype='<i4')
        except (ValueError, zstandard.ZstdError):
            cids = np.empty(0, dtype='<i4')
        sums = [0.0] * 4
        cnt = [0] * 4
        for c in cids:
            q = qc.get(int(c))
            if q is None:
                continue
            for k in range(4):
                v = q[k]
                if v is not None:
                    sums[k] += v
                    cnt[k] += 1
        # per-metric denominator = the cells that actually carry the value:
        # the old len(cids) counted blob cells missing from the cells table
        # as implicit 0s, biasing every mean downward
        for k, m in enumerate(_QC_METRICS):
            out[m][int(mid)] = round(sums[k] / max(1, cnt[k]), 4)
    _META_QC_CACHE[dataset] = out
    return out


# ── sample composition (stacked) ──────────────────────────────────────
def composition_stacked(dataset: str) -> dict:
    """Per-sample cell-type composition at both levels (lineage and
    celltype_sub), from type_agg counts. Returns samples with fractions
    summing to 1 at each level. `clin` carries the dataset's own clinical
    columns (per-sample values), so the frontend can derive the available
    clinical axes from the response instead of a hardcoded list."""
    clin_cols = _clin_cols(dataset)
    con = _connect(dataset)
    try:
        rows = con.execute(
            'SELECT sample_id, lineage, celltype_sub, n_cells FROM type_agg').fetchall()
        clin_rows = con.execute(
            'SELECT sample_id, ' + ', '.join(f'"{c}"' for c in clin_cols) + ' FROM samples').fetchall()
    finally:
        con.close()
    clin = {r[0]: {c: (r[i + 1] if r[i + 1] is not None else '') for i, c in enumerate(clin_cols)}
            for r in clin_rows}
    sub_lineage: Dict[str, str] = {}
    totals: Dict[str, int] = {}
    for sid, _, _, n in rows:
        totals[sid] = totals.get(sid, 0) + n
    # a sub name shared by several lineages gets a lineage suffix so it stays
    # one entry per population (type_agg rows) instead of being merged under
    # a single label that sub_lineage maps to just one lineage
    multi = _multi_lineage_subs(rows)
    lin_frac: Dict[str, Dict[str, float]] = {}
    sub_frac: Dict[str, Dict[str, float]] = {}
    for sid, lin, sub, n in rows:
        key = _sub_display_key(sub, lin, multi)
        sub_lineage[key] = lin
        t = totals.get(sid, 0) or 1
        ld = lin_frac.setdefault(sid, {})
        ld[lin] = ld.get(lin, 0.0) + n / t
        sd = sub_frac.setdefault(sid, {})
        sd[key] = sd.get(key, 0.0) + n / t
    out = {'samples': [
        {'sample_id': sid,
         'total_cells': totals.get(sid, 0),
         'lineage': [{'name': k, 'frac': round(v, 6)} for k, v in sorted(lin_frac[sid].items())],
         'sub': [{'name': k, 'frac': round(v, 6)} for k, v in sorted(sub_frac[sid].items())]}
        for sid in sorted(totals)]}
    out['lineages'] = sorted({k for s in lin_frac.values() for k in s})
    out['subs'] = sorted({k for s in sub_frac.values() for k in s})
    out['sub_lineage'] = sub_lineage
    out['clin'] = clin
    return out


# ── marker genes (per celltype_top) + sample x gene heatmap matrix ────
_MARKER_CACHE: Dict[str, dict] = {}   # dataset -> {type: [(gene, score, p, fdr)...]}
# per type: the enrichment-gate survivors that actually get the rank-sum test
# (bounds the inferential step — a few hundred candidates per type, not the
# whole genome)
_MARKER_CAND_CAP = 400


def _marker_scores(dataset: str) -> Dict[str, list]:
    """Per-celltype_top marker scores with an inferential test.

    Enrichment gate first (log2 ratio of the type's mean meta-cell
    expression to the rest of the dataset, meta-cell level, log1p scale);
    the top candidate genes per type then get a one-sided Wilcoxon rank-sum
    test (type vs rest, alternative='greater' — the direction is
    pre-specified by the enrichment gate, not picked from the data) and a
    Benjamini-Hochberg FDR correction within the type. The panel therefore
    reports an adjusted significance, not just a descriptive fold-change.
    Computed once per process (84M sparse values, numpy vectorised)."""
    cached = _MARKER_CACHE.get(dataset)
    if cached is not None:
        return cached
    con = _connect(dataset)
    try:
        meta_type = {r[0]: r[1] for r in con.execute(
            'SELECT meta_id, celltype_top FROM metacells')}
        genes = con.execute('SELECT gene, idx, val FROM meta_expr').fetchall()
    finally:
        con.close()
    types = sorted({t for t in meta_type.values() if t})
    type_idx = {t: i for i, t in enumerate(types)}
    n_meta = len(meta_type)
    # meta_id 1..max continuous; type_arr stores type_idx+1 so the empty
    # meta_id-0 slot stays at index 0 and [1:] maps cleanly to types 0..7.
    # Sized from the dataset's own meta_id range (the old hardcoded 11623
    # only matched ccRCC — other datasets have up to ~17k meta-cells).
    type_arr = np.zeros(max(meta_type) + 1, dtype=np.int64)
    for mid, t in meta_type.items():
        if t in type_idx:
            type_arr[mid] = type_idx[t] + 1
    ntype = np.bincount(type_arr, minlength=len(types) + 1)[1:]  # per type meta count
    scores: Dict[str, list] = {t: [] for t in types}
    for gene, idx_b, val_b in genes:
        idx = np.frombuffer(_dctx().decompress(idx_b), dtype='<i4')
        if len(idx) == 0:
            continue
        val = _decode_meta_expr_val(_dctx().decompress(val_b), len(idx))
        ti = type_arr[idx]
        ts = np.bincount(ti, weights=val, minlength=len(types) + 1)[1:]
        tcnt = np.bincount(ti, minlength=len(types) + 1)[1:]
        total_expr = float(ts.sum())
        if total_expr < 1e-3:
            continue   # effectively unexpressed gene
        for i, t in enumerate(types):
            # expression-rate gate, bounded for rare types: a type with only
            # 3 meta-cells needs >=3, not the impossible >=5
            need = min(ntype[i], max(5, int(ntype[i] * 0.1 + 0.999)))
            if tcnt[i] < need:
                continue
            tmean = ts[i] / tcnt[i]              # mean level among expressing
            bg_expr = total_expr - ts[i]
            bg_cnt = int(tcnt.sum()) - int(tcnt[i])
            if bg_cnt == 0:
                # gene expressed ONLY in this type — the most specific marker
                # possible; the +1e-3 floor keeps the ratio finite
                bg_mean = 0.0
            else:
                bg_mean = bg_expr / bg_cnt
                if bg_mean <= 0:
                    continue
            ratio = (tmean + 1e-3) / (bg_mean + 1e-3)
            if ratio <= 1.0:
                continue                         # only enriched genes
            scores[t].append((gene, float(np.log2(ratio))))
    # inferential step: Wilcoxon rank-sum (type vs rest, pre-specified
    # 'greater' direction) + BH-FDR within each type, then order by FDR
    import warnings
    from scipy import stats as sps
    from ocea.stats import bh_adjust
    genes_by = {g: (ib, vb) for g, ib, vb in genes}   # reuse the in-memory rows
    for t in types:
        cands = scores[t]
        if not cands:
            continue
        cands.sort(key=lambda x: x[1], reverse=True)
        cands = cands[:_MARKER_CAND_CAP]
        i = type_idx[t]
        nt = int(ntype[i])
        nrest = n_meta - nt
        out = []
        with warnings.catch_warnings():
            warnings.simplefilter('ignore')   # ties are expected (sparse zeros)
            for gene, sc in cands:
                idx_b, val_b = genes_by[gene]
                idx = np.frombuffer(_dctx().decompress(idx_b), dtype='<i4')
                val = _decode_meta_expr_val(_dctx().decompress(val_b), len(idx))
                ti = type_arr[idx]
                m_t = ti == (i + 1)   # type_arr stores type_idx+1 (slot 0 = empty meta_id-0)
                a = val[m_t]
                b = val[~m_t]
                # sparse table stores only expressed meta-cells — pad the
                # non-expressed meta-cells with 0 so the test compares the
                # FULL meta-cell populations (including non-expressors)
                if len(a) < nt:
                    a = np.concatenate([a, np.zeros(nt - len(a), dtype=a.dtype)])
                if len(b) < nrest:
                    b = np.concatenate([b, np.zeros(nrest - len(b), dtype=b.dtype)])
                if len(a) < 3 or len(b) < 3:
                    continue
                p = float(sps.mannwhitneyu(a, b, alternative='greater').pvalue)
                out.append((gene, sc, p))
        if not out:
            scores[t] = []
            continue
        fdrs = bh_adjust([x[2] for x in out])
        scores[t] = [(g, sc, p, round(f, 6)) for (g, sc, p), f in zip(out, fdrs)]
        scores[t].sort(key=lambda x: (x[3], -x[1]))
    _MARKER_CACHE[dataset] = scores
    return scores


@heavy
def marker_heatmap(dataset: str, top_n: int = 8,
                   clin: Optional[str] = None) -> dict:
    """Top marker genes per celltype_top (by meta-cell-level enrichment) and
    their sample-level mean log1p expression (gene_stats) as a heatmap
    matrix, samples annotated with the `clin` group. `clin` defaults to the
    dataset's first clinical column (pre_post_ICB only exists on ccRCC)
    and falls back to it when the requested column is not in the dataset."""
    if not clin or clin not in _clin_cols(dataset):
        clin = _default_clin(dataset)
    top_n = max(2, min(20, top_n))
    scores = _marker_scores(dataset)
    # dedup across types by the HIGHEST enrichment score — a gene belongs to
    # the type where it is most specific (first-come slicing would starve
    # later types of their top markers)
    all_sc = [(t, gene, sc) for t in sorted(scores) for gene, sc, _p, _f in scores[t]]
    all_sc.sort(key=lambda x: -x[2])
    best: Dict[str, tuple] = {}
    for t, gene, sc in all_sc:
        if gene not in best:
            best[gene] = (t, sc)
    by_type: Dict[str, list] = {}
    for gene, (t, sc) in best.items():
        by_type.setdefault(t, []).append((gene, sc))
    rows: List[dict] = []
    seen = set()
    for t in sorted(by_type):
        for gene, _ in by_type[t][:top_n]:
            if gene in seen:
                continue
            seen.add(gene)
            rows.append({'gene': gene, 'celltype': t})
    if not rows:
        return {'genes': [], 'samples': [], 'values': []}
    con = _connect(dataset)
    try:
        vals = {r[0]: r[1] for r in con.execute(
            'SELECT sample_id, "' + clin + '" FROM samples')}
        gs = con.execute(
            'SELECT sample_id, gene, mean_log1p FROM gene_stats').fetchall()
    finally:
        con.close()
    samples = sorted({s for s, _ in vals.items() if s})
    # group annotation (sorted groups, stable order)
    groups = sorted({str(vals[s]).strip() for s in samples if vals.get(s)})
    sample_order = sorted(samples, key=lambda s: (
        groups.index(str(vals[s]).strip()) if str(vals[s]).strip() in groups else len(groups),
        s))
    gene_idx = {r['gene']: i for i, r in enumerate(rows)}
    sample_idx = {s: i for i, s in enumerate(sample_order)}
    mat = np.zeros((len(rows), len(samples)), dtype=np.float64)
    for sid, gene, m in gs:
        i = gene_idx.get(gene)
        j = sample_idx.get(sid)
        if i is not None and j is not None and m is not None:
            mat[i, j] = m
    return {
        'clin': clin,
        'genes': rows,
        'samples': [{'sample_id': s, 'group': str(vals[s]).strip()} for s in sample_order],
        'values': [[int(i), int(j), round(float(mat[i, j]), 4)]
                   for i in range(mat.shape[0]) for j in range(mat.shape[1])],
    }


# ── gene expression violin per cell type ──────────────────────────────
_VIOLIN_CACHE: Dict[str, dict] = {}


def _kde_curve(vals: np.ndarray, n_points: int = 64):
    """Gaussian-KDE density curve (histogram-accelerated, fast for 100k+
    points without scipy): returns (xs, density) or None for tiny groups."""
    n = len(vals)
    if n < 5:
        return None
    std = float(vals.std())
    iqr = float(np.percentile(vals, 75) - np.percentile(vals, 25))
    bw = 0.9 * min(std, iqr / 1.34) * (n ** -0.2)
    bw = max(bw, 1e-3)
    lo, hi = float(vals.min()) - 4 * bw, float(vals.max()) + 4 * bw
    xs = np.linspace(lo, hi, n_points)
    hist, edges = np.histogram(vals, bins=256, range=(lo, hi))
    centers = (edges[:-1] + edges[1:]) / 2
    d = (xs[:, None] - centers[None, :]) / bw
    density = np.dot(np.exp(-0.5 * d * d), hist) / (n * bw * np.sqrt(2 * np.pi))
    return xs, density


@heavy
def gene_violin(dataset: str, gene: str) -> dict:
    """Per-group log1p-expression density curves (violin shapes) for the
    gene across major cell types and sub cell types. Density is computed over
    the cells that express the gene; expressed% is reported per group so the
    silent fraction stays visible. Cached per gene."""
    key = f'{dataset}::{gene.upper()}'
    cached = _VIOLIN_CACHE.get(key)
    if cached is not None:
        return cached
    con = _connect(dataset)
    try:
        ct = {r[0]: (r[1], r[2]) for r in con.execute(
            'SELECT cell_id, celltype_top, celltype_sub FROM cells')}
        row = con.execute(
            'SELECT idx, val FROM expr WHERE gene = ? COLLATE NOCASE', (gene,)).fetchone()
    finally:
        con.close()
    if not row:
        out = {'gene': gene, 'major': [], 'sub': []}
        _VIOLIN_CACHE[key] = out
        return out
    try:
        idx = np.frombuffer(_dctx().decompress(row[0]), dtype='<i4')
        val = np.frombuffer(_dctx().decompress(row[1]), dtype='<i4').astype(np.float64)
    except (ValueError, zstandard.ZstdError):
        idx = np.empty(0, dtype='<i4')
        val = np.empty(0, dtype=np.float64)
    if len(idx) == 0 or len(val) != len(idx):
        # empty/corrupt expr blob (or an idx/val length mismatch): nothing to
        # plot — same response shape as a gene without expression rows
        out = {'gene': gene, 'major': [], 'sub': []}
        _VIOLIN_CACHE[key] = out
        return out
    logv = np.log1p(val)
    maxid = max(int(idx.max()), max(ct) if ct else 0)
    top_names = sorted({t for t, _ in ct.values() if t})
    sub_names = sorted({s for _, s in ct.values() if s})
    top_idx = {t: i for i, t in enumerate(top_names)}
    sub_idx = {s: i for i, s in enumerate(sub_names)}
    top_arr = np.full(maxid + 1, -1, dtype=np.int16)
    sub_arr = np.full(maxid + 1, -1, dtype=np.int32)
    top_total = np.zeros(len(top_names), dtype=np.int64)
    sub_lineage = {}
    for cid, (t, s) in ct.items():
        if t in top_idx:
            top_arr[cid] = top_idx[t]
            top_total[top_idx[t]] += 1
        if s in sub_idx:
            sub_arr[cid] = sub_idx[s]
            sub_lineage[s] = t
    sub_total = {s: 0 for s in sub_names}
    for cid, (t, s) in ct.items():
        if s in sub_total:
            sub_total[s] += 1
    gi = top_arr[idx]
    major = []
    for i, t in enumerate(top_names):
        v = logv[gi == i]
        if len(v) == 0:
            continue
        k = _kde_curve(v)
        if k is None:
            continue
        xs, dens = k
        major.append({
            'name': t, 'x': [round(float(x), 4) for x in xs],
            'density': [round(float(d), 6) for d in dens],
            'n': int(len(v)), 'total': int(top_total[i]),
            'expressed_pct': round(100.0 * len(v) / top_total[i], 1),
            'median': round(float(np.median(v)), 4),
            'q1': round(float(np.percentile(v, 25)), 4),
            'q3': round(float(np.percentile(v, 75)), 4),
        })
    gs = sub_arr[idx]
    sub = []
    for i, s in enumerate(sub_names):
        v = logv[gs == i]
        if len(v) == 0:
            continue
        k = _kde_curve(v)
        if k is None:
            continue
        xs, dens = k
        sub.append({
            'name': s, 'lineage': sub_lineage.get(s, ''),
            'x': [round(float(x), 4) for x in xs],
            'density': [round(float(d), 6) for d in dens],
            'n': int(len(v)), 'total': int(sub_total.get(s, 0)),
            'expressed_pct': round(100.0 * len(v) / max(1, sub_total.get(s, 0)), 1),
            'median': round(float(np.median(v)), 4),
            'q1': round(float(np.percentile(v, 25)), 4),
            'q3': round(float(np.percentile(v, 75)), 4),
        })
    out = {'gene': gene, 'major': major, 'sub': sub}
    _VIOLIN_CACHE[key] = out
    return out
