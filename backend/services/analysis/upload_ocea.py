"""
upload_ocea.py -- user-uploaded data -> analysis sqlite (private user_hub).

NAR Web Server requirement: a web server must not be a mere portal for static
data -- users must be able to upload and analyse their own data. This module
turns an uploaded expression matrix + clinical table into a per-upload analysis
sqlite under clinomicscope/data/uploads/ocea_db/ so the existing analysis engine
(OCEAData + run_ocea + every companion) runs unchanged on user data: the
engine only needs "a directory containing <project>.sqlite with the standard
schema", which this builder provides.

Design decisions:
  - Values are normalized to the log2 scale at write time: raw counts/TPM get
    log2(x+1) unless the client states the values are already log2, so the DB
    always stores log2 values x1000 int32 and data.py's read path is untouched
    (no expr_raw_projects.json dance, no cache invalidation).
  - Ephemeral by design: uploads live only in this repository's data/uploads
    directory (inside the read-only corpus tree they would have been a foreign
    write; the corpus stays untouched now).
    They are never scanned into the dataset catalog or any search index (the
    catalog scan only reads *_catalog.sqlite files, which user_hub does not
    ship), and the sqlite files are deleted UPLOAD_TTL_SECONDS after creation
    (same TTL as analysis jobs -- user data is not retained).
  - Limits: MAX_UPLOAD_GENES x MAX_UPLOAD_SAMPLES (memory guard, see
    memory policy: no high-memory tasks).
"""
import os
import re
import sys
import time
import json
import threading
import sqlite3

import numpy as np

from config import BACKEND_SCRIPTS_DIR, DATA_HUB_DIR, UPLOAD_OCEA_DIR

BACKEND_DIR = str(BACKEND_SCRIPTS_DIR.parent)
SCRIPTS_DIR = str(BACKEND_SCRIPTS_DIR)
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

from ocea.data import patient_of  # noqa: E402

PROJECT_ROOT = str(DATA_HUB_DIR.parent)
DATA_HUB = str(DATA_HUB_DIR)

USER_HUB_KEY = 'user'
UPLOAD_DIR = str(UPLOAD_OCEA_DIR)

# ── limits (memory guard: a 5000 x 2000 float matrix is ~80 MB peak) ──
MAX_UPLOAD_GENES = 5000
MAX_UPLOAD_SAMPLES = 2000
MIN_UPLOAD_SAMPLES = 10   # z-score signatures need >= 10 samples (engine hard floor)
MAX_UPLOAD_ROWS = 20000   # matrix + clin rows (hard body-size guard, server-side)
MAX_UPLOAD_CELLS = 12_000_000   # matrix cells (5000 x 2000 = 10M, +20% slack)
MAX_UPLOAD_TOTAL_CHARS = 60_000_000   # total text size of the body (~60MB), bounds JSON parse memory
MAX_CELL_LEN = 512        # single cell value length cap
UPLOAD_TTL_SECONDS = 2 * 3600   # same as analysis job TTL

SCALE = 1000.0
MISSING32 = -2147483648         # int32 missing sentinel (expression)
MISSING16 = -32768              # int16 missing sentinel (methy / cna / protein)

# per-omics upload target: (table, samples_table, key_col, dtype, scale, log2_applicable)
# Matrix-type omics only (bulk level) — MUT needs a long-table format and scRNA /
# spatial need dedicated sparse structures, both out of scope for uploads.
UPLOAD_OMICS = {
    'Expr':    ('expr',    'expr_samples',    'symbol',  '<i4', SCALE, True),
    'Meth':    ('methy',   'methy_samples',   'probe',   '<i2', SCALE, False),
    'CNA':     ('cna',     'cna_samples',     'symbol',  '<i2', 1.0,   False),
    'Prot':    ('protein', 'protein_samples', 'feature', '<i2', SCALE, True),
    'Phospho': ('phospho', 'phospho_samples', 'feature', '<i2', SCALE, True),
    'Acetyl':  ('acetyl',  'acetyl_samples',  'feature', '<i2', SCALE, True),
    'Glyco':   ('glyco',   'glyco_samples',   'feature', '<i2', SCALE, True),
    'Ubi':     ('ubi',     'ubi_samples',     'feature', '<i2', SCALE, True),
}

NA_SET = {'', 'NA', 'N/A', '#N/A', '[Not Available]', '[Not Applicable]',
          '[Not Evaluated]', '[Unknown]', 'Unknown', 'nan', 'NaN', 'None',
          'null', 'Not Available', '-'}
_NA_SET_LOWER = {x.lower() for x in NA_SET}

# survival endpoint probe mirrors scripts/ocea/data.py:OCEAData.survival
_SURVIVAL_PAIRS = [('OS', 'OS.months'), ('DSS', 'DSS.months'), ('PFI', 'PFS.months')]

# ── upload registry (in-memory; sqlite files are the only persisted state) ──
_uploads: dict = {}
_uploads_lock = threading.Lock()


def _is_user_dataset(project_id):
    """'u<hex>__user' -> True (uploaded dataset id)."""
    return bool(project_id) and '__' in project_id and project_id.rsplit('__', 1)[1] == USER_HUB_KEY


def _upload_dir():
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    return UPLOAD_DIR


def _clean(v):
    if v is None:
        return None
    s = str(v).strip().strip('"').strip()
    return None if s.lower() in _NA_SET_LOWER else s


def _parse_float(v):
    """Cell value -> float or None (non-numeric / NA / weird formats)."""
    s = _clean(v)
    if s is None:
        return None
    # quoted thousands separators ("1,234.5") — strip commas before parsing
    if ',' in s:
        s2 = s.replace(',', '')
        try:
            return float(s2)
        except (TypeError, ValueError):
            pass
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


def _encode_values(values, dtype, scale, missing, do_log2, cpm_totals=None):
    """[float|None] -> quantized BLOB bytes for the omics' dtype/scale.
    cpm_totals: per-column (per-sample) total counts; when given, each value is
    depth-normalized to CPM (v / total * 1e6) first — raw RNA-seq counts are
    not comparable across samples without this (sequencing-depth artifact).
    do_log2: values then get log2(x+1) (negative raw values -> missing)."""
    arr = np.full(len(values), missing, dtype=dtype)
    for i, v in enumerate(values):
        if v is None or not np.isfinite(v):
            continue
        if cpm_totals is not None:
            total = cpm_totals[i]
            if total <= 0:
                continue
            v = v / total * 1e6
        if do_log2:
            if v < 0:
                continue
            v = np.log2(v + 1.0)
        if not np.isfinite(v):
            continue
        q = int(round(v * scale))
        if dtype == '<i4':
            q = max(missing + 1, min(q, 2147483647))
        else:
            q = max(missing + 1, min(q, 32767))
        arr[i] = q
    return arr.tobytes()


def _clean_symbol(s):
    s = str(s or '').strip().strip('"').strip()
    if not s or s in ('?', '-'):
        return None
    # drop control characters / separators that would poison the DB key or
    # downstream SQL (commas/semicolons break CSV round-trips, quotes break labels)
    if any(ord(ch) < 32 or ch in ',;"' for ch in s):
        return None
    return s


def build_upload_db(upload_id, name, omics, transform, matrix_headers, matrix_rows,
                    clin_headers=None, clin_rows=None, log2_normalized=False):
    """Write <upload_id>.sqlite under user_hub and register it.

    omics: one of UPLOAD_OMICS (Expr / Meth / CNA / Prot / Phospho / Acetyl /
           Glyco / Ubi) — matrix-type bulk omics only. The matching <table> and
           <table>_samples rows are created with the engine's dtype/scale so
           OCEAData reads it identically to a curated dataset.

    transform: 'log2x1' (raw counts / TPM get log2(x+1) at write time) or
           'none' (values are already log2, or z-score / scaled / beta / gistic
           where log2 is not applicable — negative values are kept).

    matrix: headers[0] = feature column label (gene / probe / feature),
            headers[1:] = sample ids; rows are feature-aligned cells
            (first cell = symbol, rest = values).
    clin:   headers[0] = sample/patient id column, headers[1:] = feature names;
            rows are cells with the first cell = sample id (must match matrix
            sample ids). Patient ids are derived via patient_of (TCGA barcodes
            truncated to 12 chars; any other id is already patient-level).
    Returns a dict {upload_id, dataset, name, omics, n_genes, n_samples, clins,
    has_survival} or raises ValueError with a user-facing message.
    """
    if omics not in UPLOAD_OMICS:
        raise ValueError(f'unsupported omics for upload: {omics}')
    table, samples_table, key_col, dtype, scale, log2_ok = UPLOAD_OMICS[omics]
    # transform: 'log2cpm' (raw counts -> per-sample CPM -> log2(x+1)),
    # 'log2x1' (already depth-normalized values like TPM -> log2(x+1)), or
    # 'none' (already log2 / z-score / beta / gistic — stored as-is).
    # CPM is RNA-seq-only (counts have no meaning in proteomics); protein
    # layers fall back to log2x1 for raw intensities.
    if transform not in ('log2cpm', 'log2x1', 'none'):
        transform = 'log2x1' if log2_ok else 'none'
    if transform == 'log2cpm' and omics != 'Expr':
        transform = 'log2x1'
    # resolve the transform to what is actually executed, so the returned
    # `transform` field reflects reality (CNA/Meth never log2; legacy
    # log2_normalized=True turns log2 off but keeps CPM for raw counts)
    if not log2_ok:
        transform = 'none'
    if log2_normalized and transform in ('log2cpm', 'log2x1'):
        transform = 'none'   # legacy flag: values already log2 — store as-is
    do_log2 = log2_ok and transform in ('log2cpm', 'log2x1')
    if not matrix_headers or len(matrix_headers) < 2:
        raise ValueError('Expression matrix needs a gene column plus at least one sample column')
    if not matrix_rows:
        raise ValueError('Expression matrix has no data rows')
    # server-side hard guards — the client-side caps are UX, not a security
    # boundary: bound body size / memory before any parsing starts.
    if len(matrix_headers) + len(clin_headers or []) > MAX_UPLOAD_SAMPLES + 2:
        raise ValueError(f'Too many columns (max {MAX_UPLOAD_SAMPLES + 2})')
    if len(matrix_rows) + len(clin_rows or []) > MAX_UPLOAD_ROWS:
        raise ValueError(f'Too many data rows (max {MAX_UPLOAD_ROWS})')
    if len(matrix_headers) * len(matrix_rows) > MAX_UPLOAD_CELLS:
        raise ValueError(f'Expression matrix too large (max {MAX_UPLOAD_CELLS} cells)')
    # total body-size guard (the cell cap alone is not enough: 12M cells x 512
    # chars would still be a multi-GB JSON body)
    total_chars = sum(len(c) for r in matrix_rows for c in r) + \
        sum(len(c) for r in (clin_rows or []) for c in r)
    if total_chars > MAX_UPLOAD_TOTAL_CHARS:
        raise ValueError(f'Upload too large ({total_chars // 1024 // 1024}MB of text) — please trim the data')
    for r in matrix_rows:
        if len(r) > len(matrix_headers):
            raise ValueError('Expression matrix has rows wider than the header')
    for cell in (c for r in (matrix_rows + (clin_rows or [])) for c in r):
        if len(cell) > MAX_CELL_LEN:
            raise ValueError(f'Cell value longer than {MAX_CELL_LEN} characters is not allowed')

    samples = []
    seen_s = set()
    for h in matrix_headers[1:]:
        s = _clean(h)
        if s is None or s.lower() in seen_s:
            continue
        seen_s.add(s.lower())
        samples.append(s)
    if len(samples) > MAX_UPLOAD_SAMPLES:
        raise ValueError(f'Too many samples (max {MAX_UPLOAD_SAMPLES}; got {len(samples)})')
    if len(samples) < MIN_UPLOAD_SAMPLES:
        raise ValueError(
            f'Too few samples (min {MIN_UPLOAD_SAMPLES}; got {len(samples)}) — '
            'z-score signatures need at least 10 samples to be stable')
    if not samples:
        raise ValueError('Expression matrix has no valid sample columns')

    # parse features + numeric rows
    genes = []
    mat = []          # per-feature float list aligned to `samples`
    seen_g = set()
    skipped_rows = 0  # rows with no numeric values (reported back to the user)
    ncols = len(matrix_headers)
    for row in matrix_rows:
        if not row:
            continue
        sym = _clean_symbol(row[0])
        if sym is None or sym.lower() in seen_g:
            continue
        seen_g.add(sym.lower())
        vals = []
        ok = 0
        for i, s in enumerate(samples):
            col = i + 1
            v = _parse_float(row[col]) if col < len(row) else None
            vals.append(v)
            if v is not None:
                ok += 1
        if ok == 0:
            skipped_rows += 1
            continue
        genes.append(sym)
        mat.append(vals)
        if len(genes) >= MAX_UPLOAD_GENES:
            break
    if not genes:
        raise ValueError('No numeric data rows found (check the matrix format)')

    # clinical table
    clins = []
    clin_rows_parsed = []
    clin_skipped = 0   # clin rows whose id does not match the matrix
    if clin_headers and len(clin_headers) >= 2:
        feat_cols = []
        seen_f = set()
        for h in clin_headers[1:]:
            f = _clean(h)
            if f is None or f.lower() in seen_f:
                continue
            seen_f.add(f.lower())
            feat_cols.append(f)
        sample_set = {s.lower() for s in samples}
        for row in (clin_rows or []):
            if not row or _clean(row[0]) is None:
                continue
            sid = _clean(row[0])
            if sid is None or sid.lower() not in sample_set:
                clin_skipped += 1
                continue          # ignore rows whose id is not in the matrix
            pat = patient_of(sid)
            for j, f in enumerate(feat_cols):
                col = j + 1
                v = _clean(row[col]) if col < len(row) else None
                if v is None:
                    continue
                clin_rows_parsed.append((pat, f, v))
        clins = feat_cols
    if len(clin_rows_parsed) > 1_000_000:    # defensive cap (2000 rows x 500 cols)
        raise ValueError('Clinical table is too large')

    # write sqlite (idempotent: a prior upload with the same id is replaced)
    d = _upload_dir()
    path = os.path.join(d, f'{upload_id}.sqlite')
    if os.path.exists(path):
        try:
            os.remove(path)
        except OSError:
            pass
    missing = MISSING32 if dtype == '<i4' else MISSING16
    # raw counts: depth-normalize per sample (CPM) before log2 — otherwise the
    # sequencing depth dominates every cross-sample statistic
    cpm_totals = None
    if transform == 'log2cpm':
        cpm_totals = [0.0] * len(samples)
        for vals in mat:
            for j, v in enumerate(vals):
                if v is not None and v >= 0:
                    cpm_totals[j] += v
    con = sqlite3.connect(path)
    try:
        con.executescript(f'''
            CREATE TABLE IF NOT EXISTS {table}({key_col} TEXT PRIMARY KEY, vals BLOB);
            CREATE TABLE IF NOT EXISTS {samples_table}(sample TEXT PRIMARY KEY, idx INTEGER);
            CREATE TABLE IF NOT EXISTS clin(patient TEXT, feature TEXT, value TEXT);
        ''')
        con.execute(f'CREATE INDEX IF NOT EXISTS idx_clin_p ON clin(patient)')
        con.execute(f'CREATE INDEX IF NOT EXISTS idx_clin_f ON clin(feature)')
        con.executemany(f'INSERT INTO {samples_table} VALUES(?,?)',
                        [(s, i) for i, s in enumerate(samples)])
        rows = [(g, _encode_values(vals, dtype, scale, missing, do_log2, cpm_totals))
                for g, vals in zip(genes, mat)]
        con.executemany(f'INSERT OR REPLACE INTO {table} VALUES(?,?)', rows)
        if clin_rows_parsed:
            con.executemany('INSERT INTO clin VALUES(?,?,?)', clin_rows_parsed)
        con.commit()
    finally:
        con.close()

    feat_set = {f.lower() for f in clins}
    has_survival = any(ep.lower() in feat_set and t.lower() in feat_set
                       for ep, t in _SURVIVAL_PAIRS)

    with _uploads_lock:
        _uploads[upload_id] = {
            'path': path, 'created_at': time.time(), 'name': name or upload_id,
        }
    return {
        'upload_id': upload_id,
        'dataset': f'{upload_id}__{USER_HUB_KEY}',
        'name': name or upload_id,
        'omics': omics,
        'transform': transform,
        'n_genes': len(genes),
        'n_samples': len(samples),
        'clins': clins,
        'has_survival': has_survival,
        'skipped_rows': skipped_rows,   # matrix rows without numeric values
        'clin_skipped': clin_skipped,   # clinical rows whose id did not match the matrix
    }


def _remove_upload(upload_id):
    info = _uploads.pop(upload_id, None)
    if info:
        try:
            os.remove(info['path'])
        except OSError:
            pass


def cleanup_expired_uploads(now=None):
    """Delete uploads older than TTL (called lazily on each upload request).
    Two sources are swept: the in-memory registry (this process) and orphan
    *.sqlite files left by a previous process restart (matched by file mtime),
    so uploaded user data is never retained beyond the TTL even across restarts.
    Returns the number of expired uploads removed."""
    now = now if now is not None else time.time()
    removed = 0
    stale = []
    with _uploads_lock:
        for uid, info in _uploads.items():
            if now - info['created_at'] > UPLOAD_TTL_SECONDS:
                stale.append(uid)
        for uid in stale:
            _uploads.pop(uid, None)
    for uid in stale:
        try:
            os.remove(os.path.join(_upload_dir(), f'{uid}.sqlite'))
            removed += 1
        except OSError:
            pass
    # orphan sweep: sqlite files not tracked by the registry (previous process)
    try:
        for fn in os.listdir(UPLOAD_DIR):
            if not fn.endswith('.sqlite'):
                continue
            p = os.path.join(UPLOAD_DIR, fn)
            try:
                if now - os.path.getmtime(p) > UPLOAD_TTL_SECONDS:
                    os.remove(p)
                    removed += 1
            except OSError:
                pass
    except OSError:
        pass
    return removed
