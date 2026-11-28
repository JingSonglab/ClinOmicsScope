"""
analysis_engine.py -- analysis (Omics-Clinical Enrichment Analysis) web service layer.

Wraps the analysis package (backend/scripts/ocea) into reusable functions for the
/analysis page, plus companion analyses for rich visualization (NAR submission):
  1. analysis enrichment: per gene x clinical feature 2x2 Fisher / Cox (reuses ocea engine)
  2. Multi-gene score: average z-score across selected genes (default when >1 gene)
  3. Group-level difference: omics values across clinical groups (boxplot + Kruskal-Wallis)
  4. Survival: Kaplan-Meier curves (High vs Low groups, log-rank p) for OS/DSS/PFI
  5. Heatmap: mean z-score of selected genes per clinical group

Data source: data_hub/{gdc_hub,cbioportal_hub,GEOplus_hub,pdc_hub}/ocea_db/*.sqlite
"""
import os
import sys
import json
import re
import time
import threading
import math
import sqlite3  # module-level: _read_layer_stats() reads *_catalog.sqlite
from concurrent.futures import ThreadPoolExecutor
from typing import Optional
import numpy as np

# Project-relative roots come from config so this module can be moved into a
# subpackage without breaking any data path.
from config import (
    BACKEND_SCRIPTS_DIR, DATA_HUB_DIR, DATASET_AGG_DIR, EMBEDDING_DB_PATH,
    GENE_ANNO_DB_PATH, OCEA_INDEX_DB_PATH, OCEA_PROCESS_DB_PATH,
)

PROJECT_ROOT = str(DATASET_AGG_DIR.parent)
GENE_ANNO = str(GENE_ANNO_DB_PATH)
SCRIPTS_DIR = str(BACKEND_SCRIPTS_DIR)
DATA_HUB = str(DATA_HUB_DIR)

if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

from ocea.data import OCEAData, patient_of, is_normal_sample  # noqa: E402
from ocea.cli import collect_omics, _run_one_clin, _canonical_clin, expand_msigdb  # noqa: E402
from ocea.engine import (  # noqa: E402
    group_omics_expr, group_omics_cna, classify_continuous,
    CONTINUOUS_CLIN, SURVIVAL_ENDPOINTS,
)
from ocea.clean import clean_value, group_key, is_numeric_field, _to_float  # noqa: E402
from ocea.stats import bh_adjust  # noqa: E402

from services.analysis.compute_gate import heavy

# hub name -> display label + ocea_db dir
HUBS = {
    'gdc': ('GDC / TCGA', os.path.join(DATA_HUB, 'gdc_hub', 'ocea_db')),
    'cbioportal': ('cBioPortal', os.path.join(DATA_HUB, 'cbioportal_hub', 'ocea_db')),
    'geo': ('GEO & ICI', os.path.join(DATA_HUB, 'GEOplus_hub', 'ocea_db')),
    'pdc': ('PDC Proteomics', os.path.join(DATA_HUB, 'pdc_hub', 'ocea_db')),
    # in-house ccRCC single-cell / spatial cohorts (Integrative_hub) — listed
    # in the dataset picker with clinical metadata; omics stay empty because
    # the analysis engine cannot read the sparse expr layout (see _scan_one_dataset)
    'integrative_hub': ('Integrative Hub', os.path.join(DATA_HUB, 'Integrative_hub', 'ocea_db')),
    # user uploads: private per-upload analysis sqlite built from uploaded data
    # (services/upload_ocea.py). Never listed in the dataset catalog (no
    # _catalog.sqlite here) and cleaned up after the job TTL — see upload_ocea.
    'user': ('User Upload', os.path.join(DATA_HUB, 'user_hub', 'ocea_db')),
}

# canonical clinical id -> database column/feature name (the clinical catalog
# stores these lowercase; the display names differ). Shared by every module
# that reads clinical values (group diff / corr / sankey / embedding).
_CLIN_FEAT_MAP = {'pStage': 'stage', 'cStage': 'clinical_stage', 'Stage': 'stage',
                  'Grade': 'grade', 'Gender': 'gender', 'Age': 'age', 'Race': 'race'}

# omics type -> display + data accessor name (in OCEAData) / whether in hub
OMICS_TYPES = {
    'Expr': ('mRNA expression', 'expression'),
    'Meth': ('DNA methylation', 'methylation'),
    'CNA': ('Copy-number alteration', 'cna'),
    'MUT': ('Somatic mutation', 'mutations'),
    'Prot': ('Protein (PDC)', 'protein'),
    'Phospho': ('Phosphorylation (PDC)', 'phospho'),
    'Acetyl': ('Acetylation (PDC)', 'acetyl'),
    'Glyco': ('Glycosylation (PDC)', 'glyco'),
    'Ubi': ('Ubiquitination (PDC)', 'ubi'),
}

SAMPLE_IS_PATIENT = False  # sample -> patient normalization (TCGA-style 12-char barcode)


def _sample_to_patient(mapping):
    """{sample: value} -> {patient: value}, excluding GDC normal samples.
    GDC normal samples (pat-N suffix / TCGA barcode 4th field >= 10) are kept
    in the DB but excluded from clinical-variable analyses, which are
    tumor-based by design. Values pass through unchanged (None dropped)."""
    out = {}
    for s, v in mapping.items():
        if v is None:
            continue
        if not SAMPLE_IS_PATIENT and is_normal_sample(s):
            continue
        p = s if SAMPLE_IS_PATIENT else patient_of(s)
        if p:
            out[p] = v
    return out

# per-hub: which omics tables a project may have
TABLE_OMICS = {
    'expr': 'Expr', 'methy': 'Meth', 'cna': 'CNA', 'mutation': 'MUT',
    'protein': 'Prot', 'phospho': 'Phospho', 'acetyl': 'Acetyl',
    'glyco': 'Glyco', 'ubi': 'Ubi',
}

# BLOB storage format per omics table (dtype, missing sentinel) — used by the
# layer-analyzability probe below. Mirrors data.py.
_OMICS_BLOB = {
    'expr': ('<i4', -2147483648), 'methy': ('<i2', -32768), 'cna': ('<i2', -32768),
    'protein': ('<i2', -32768), 'phospho': ('<i2', -32768), 'acetyl': ('<i2', -32768),
    'glyco': ('<i2', -32768), 'ubi': ('<i2', -32768),
}
# minimum non-missing samples for a feature to be analysable (matches the
# multi-gene z-score floor in multi_gene_zscore)
MIN_VALID_SAMPLES = 10
# minimum patients with a non-NA clinical value for the variable to be offered
# in the clinical picker (field_meta.n_valid, computed at catalog build time)
MIN_CLIN_VALID = 10


def _layer_analyzable(con, table):
    """True when the omics table carries at least one feature with >=
    MIN_VALID_SAMPLES non-missing samples — i.e. some gene the analysis pipeline
    can actually run on. A quick pass over the first 200 rows settles most
    real layers (every gene fully measured); only when those rows look empty
    is the full table decoded (sparse layers where only some genes carry
    signal, and the ~15 cBioPortal placeholder layers that would otherwise be
    advertised but fail on every gene)."""
    if table == 'mutation':
        return True   # long (patient, gene) table: any row is analysable
    spec = _OMICS_BLOB.get(table)
    if spec is None:
        return True
    dtype, missing = spec
    try:
        n = con.execute(f'SELECT count(*) FROM {table}').fetchone()[0]
        if n == 0:
            return False
        ns = con.execute(f'SELECT count(*) FROM {table}_samples').fetchone()[0]
    except Exception:
        return False
    if not ns:
        return False

    def _max_valid(limit=0, offset=0):
        q = f'SELECT vals FROM {table}'
        if limit:
            q += f' LIMIT {limit}' + (f' OFFSET {offset}' if offset else '')
        best = 0
        for (b,) in con.execute(q).fetchall():
            if not b:
                continue
            arr = np.frombuffer(b, dtype=dtype)
            if arr.size != ns:
                continue    # desynced BLOB — skip, not truncate
            best = max(best, int((arr != missing).sum()))
        return best

    if _max_valid(200) >= MIN_VALID_SAMPLES:
        return True
    # full scan to confirm: a layer is only hidden when NO feature anywhere
    # reaches the sample floor (PDC acetyl etc. pass here)
    return _max_valid() >= MIN_VALID_SAMPLES


def _split_id(project_id):
    """'TARGET-AML__geo' -> ('TARGET-AML', 'geo'); plain id -> (id, None)."""
    if project_id and '__' in project_id:
        base, hub = project_id.rsplit('__', 1)
        if hub in HUBS:
            return base, hub
    return project_id, None


_SAFE_PROJECT_RE = re.compile(r'^[A-Za-z0-9_.\-]+$')


def _db_path(project_id):
    """Find <project>.sqlite across hubs. Returns (hub_key, abs_path) or (None, None)."""
    base, hub_hint = _split_id(project_id)
    # project ids come from the URL / request body — reject anything that could
    # escape the db_dir (path separators / '..') before os.path.join.
    if not base or not _SAFE_PROJECT_RE.match(base):
        return None, None
    if hub_hint:
        _, db_dir = HUBS[hub_hint]
        p = os.path.join(db_dir, f'{base}.sqlite')
        if os.path.exists(p):
            return hub_hint, p
        return None, None
    for hub_key, (_, db_dir) in HUBS.items():
        p = os.path.join(db_dir, f'{base}.sqlite')
        if os.path.exists(p):
            return hub_key, p
    return None, None


GDC_PROJECT_PREFIXES = [
    ('TCGA-', 'TCGA'), ('CPTAC-', 'CPTAC'), ('TARGET-', 'TARGET'), ('APOLLO-', 'APOLLO'),
    ('MMRF-', 'MMRF'), ('CGCI-', 'CGCI'), ('CCG-', 'CCG'), ('FM-', 'FM'),
    ('NCICCR-', 'NCICCR'), ('CTSP-', 'CTSP'), ('HCMI-', 'HCMI'), ('WCDT-', 'WCDT'),
]


def _source_label(rid):
    """Precise project-source label for tooltips: CPTAC-3 is NOT TCGA even though it
    lives in the GDC hub — derive the real consortium from the project id prefix."""
    base = rid.split('__')[0]
    for prefix, label in GDC_PROJECT_PREFIXES:
        if base.startswith(prefix):
            return label
    return None


def _read_catalog():
    """Merge field_catalog from all hubs into {hub: {project: [feature...]}} plus global dataset list."""
    datasets = []   # {id, hub, hub_label, samples?, omics[]}
    field_idx = {}  # (hub, project) -> [(feature, ftype, top)]
    seen_projects = set()  # project names already claimed by an earlier hub
    for hub_key, (hub_label, db_dir) in HUBS.items():
        cat = os.path.join(db_dir, '_catalog.sqlite')
        if not os.path.exists(cat):
            continue
        import sqlite3
        con = sqlite3.connect(cat)
        try:
            rows = con.execute(
                'SELECT feature, ftype, n_projects, n_samples_total, projects, global_top FROM field_catalog'
            ).fetchall()
        except sqlite3.OperationalError:
            rows = []
        con.close()
        proj_fields = {}
        for feature, ftype, n_proj, n_samp, projects_json, top_json in rows:
            try:
                projects = json.loads(projects_json)
            except Exception:
                projects = []
            for proj in projects:
                proj_fields.setdefault(proj, []).append({'feature': feature, 'ftype': ftype})
        for proj, feats in proj_fields.items():
            # same project id may exist in several hubs (e.g. TARGET-AML in gdc & geo) —
            # disambiguate with a `__hub` suffix so the dataset list stays unique.
            rid = f'{proj}__{hub_key}' if proj in seen_projects else proj
            seen_projects.add(proj)
            datasets.append({'id': rid, 'hub': hub_key, 'hub_label': hub_label})
            field_idx[(hub_key, proj)] = feats
    return datasets, field_idx


# detail fields pulled from the dedicated analysis catalog (Dataset_aggregated/
# search_index_ocea.duckdb) to enrich dataset hover cards
OCEA_DETAIL_COLS = ['dataset_id', 'dataset_title', 'dataset_description', 'disease_primary',
                    'disease_state', 'primary_site', 'sample_count', 'patient_count',
                    'has_survival', 'institute', 'study_type', 'technology_type',
                    'n_clinical', 'clinical_features']
_OCEA_DETAILS_CACHE = None

# treatment detection over the clinical-feature list (e.g. 'therapy:Cisplatin',
# 'Chemotherapy', 'RADIATION_THERAPY', 'Response') — any hit marks the dataset
# as having treatment data (used for the dataset hover card).
_TREATMENT_RE = re.compile(
    r'treatment|therapy|drug|chemo|radio|immuno|response|regimen|hormone|radiation|treated|surgery|\btx\b',
    re.I)


def _has_treatment(clinical_features):
    if not clinical_features:
        return False
    return any(_TREATMENT_RE.search(f) for f in clinical_features.split(','))


# survival endpoint probe must mirror scripts/ocea/data.py:SurvivalData.survival
# (status feature such as 'OS' plus its time feature such as 'OS.months' —
# both have to appear in the clinical-feature list for the endpoint to exist).
_SURVIVAL_ENDPOINTS = [
    ('OS', 'OS.months'), ('DSS', 'DSS.months'), ('PFI', 'PFS.months')]


def _survival_endpoints(clinical_features):
    """Which survival endpoints (OS/DSS/PFI) this dataset actually provides,
    derived from the catalog's clinical-feature list."""
    feats = {f.strip().lower() for f in (clinical_features or '').split(',') if f.strip()}
    return [ep for ep, timef in _SURVIVAL_ENDPOINTS
            if ep.lower() in feats and timef.lower() in feats]


def _clean_disease_state(raw, disease, primary_site):
    """disease_state in the catalog is every patient's value joined with ';' —
    dedupe (case-insensitive), drop values that just repeat the disease or
    primary_site, and cap the list so hover cards stay short."""
    if not raw:
        return ''
    dlow = (disease or '').strip().lower()
    plow = (primary_site or '').strip().lower()
    seen, toks = set(), []
    for t in raw.split(';'):
        t = t.strip()
        tl = t.lower()
        if not t or tl == dlow or tl == plow or tl in seen:
            continue
        seen.add(tl)
        toks.append(t)
    MAX = 4
    if len(toks) > MAX:
        return '; '.join(toks[:MAX]) + f' (+{len(toks) - MAX} more)'
    return '; '.join(toks)


def _ocea_details():
    """{dataset_id: {title, description, disease, site, counts, ...}} from the analysis catalog."""
    global _OCEA_DETAILS_CACHE
    if _OCEA_DETAILS_CACHE is not None:
        return _OCEA_DETAILS_CACHE
    out = {}
    try:
        import duckdb
        con = duckdb.connect(OCEA_INDEX_DB, read_only=True)
        try:
            rows = con.execute(
                f'SELECT {", ".join(OCEA_DETAIL_COLS)} FROM dataset_index').fetchall()
        finally:
            con.close()
        for r in rows:
            (did, title, desc, disease, dstate, site, nsamp, npat,
             surv, inst, stype, ttype, nclin, clin) = r
            out[did] = {
                'title': title or '', 'description': desc or '',
                'disease': disease or '',
                'disease_state': _clean_disease_state(dstate, disease, site),
                'primary_site': site or '', 'sample_count': nsamp,
                'patient_count': npat,
                'has_survival': str(surv or '').strip().lower() in ('yes', 'true', '1'),
                'survival_endpoints': _survival_endpoints(clin),
                'institute': inst or '', 'study_type': stype or '',
                'technology_type': ttype or '', 'n_clinical': nclin,
                'clinical_features': clin or '',
                'has_treatment': _has_treatment(clin),
            }
    except Exception:
        pass
    _OCEA_DETAILS_CACHE = out
    return out


# data-process catalog: per-dataset × per-omics processing notes
# (Dataset_aggregated/ocea_data_process.sqlite — built alongside the analysis index).
OCEA_PROCESS_DB = str(OCEA_PROCESS_DB_PATH)


def omics_info(project_id):
    """Per-omics processing info (sample/feature counts + description) for one
    dataset, from the data-process catalog. `omics` keys are normalized to
    the display keys used by the frontend (expr -> Expr, methy -> Meth, ...)."""
    import sqlite3
    base, hub_hint = _split_id(project_id)
    # data-process catalog stores the hub as its directory name (gdc_hub,
    # cbioportal_hub, GEOplus_hub, pdc_hub) — derive it from HUBS, not from
    # the hub key ('geo' -> 'GEOplus_hub').
    hub_dir = os.path.basename(os.path.dirname(HUBS[hub_hint][1])) if hub_hint else None
    out = []
    try:
        con = sqlite3.connect(OCEA_PROCESS_DB)
        try:
            sql = 'SELECT omics, n_samples, n_features, description FROM omics WHERE dataset = ?'
            params = [base]
            if hub_dir:
                sql += ' AND hub = ?'
                params.append(hub_dir)
            rows = con.execute(sql, params).fetchall()
        finally:
            con.close()
        for om, ns, nf, desc in rows:
            out.append({
                'omics': TABLE_OMICS.get(om, om),
                'n_samples': ns,
                'n_features': nf,
                'description': desc or '',
            })
    except Exception:
        pass
    return {'project': base, 'omics': out}


def _count_samples(con, tables):
    """Sample count for a project: max over all sample-count tables.
    A table may exist but be empty (e.g. cBioPortal expr_samples with 0 rows
    while cna_samples holds the real samples), so don't stop at the first hit —
    return the largest non-zero count."""
    cands = []
    for t in ('expr_samples', 'samples'):
        if t in tables:
            cands.append(t)
    for t in tables:
        if t.endswith('_samples') and t not in cands:
            cands.append(t)
    best = 0
    for t in cands:
        try:
            n = con.execute(f'SELECT count(*) FROM {t}').fetchone()[0]
            best = max(best, int(n or 0))
        except Exception:
            pass
    if best == 0:
        # some hubs (cBioPortal) ship only mutation/clin rows with no populated
        # *_samples tables — fall back to distinct patients in `clin`.
        try:
            n = con.execute('SELECT COUNT(DISTINCT patient) FROM clin').fetchone()[0]
            best = max(best, int(n or 0))
        except Exception:
            pass
    return best


# ── dataset catalog (cached) ─────────────────────────────────────────────
# The catalog is static (built at index time), so the full per-project scan
# (~600 sqlite files across 4 hubs) is cached for the process lifetime instead
# of being rebuilt on every /analysis/datasets request. The first build runs
# the per-project scans in a thread pool to bound cold-start latency.
# Refresh happens implicitly: index rebuilds restart the service, and the
# startup warmup rebuilds this cache with the fresh data.
_LIST_DATASETS_MAX_WORKERS = 8
_LIST_DATASETS_CACHE: Optional[list] = None
_LIST_DATASETS_LOCK = threading.Lock()


def list_datasets():
    """All datasets across hubs with available omics, sample counts and detail fields.

    Cached for the process lifetime; the underlying scan opens every per-project
    sqlite in data_hub (expensive), so we never re-run it per request.
    """
    global _LIST_DATASETS_CACHE
    if _LIST_DATASETS_CACHE is not None:
        return _LIST_DATASETS_CACHE
    with _LIST_DATASETS_LOCK:
        if _LIST_DATASETS_CACHE is not None:
            return _LIST_DATASETS_CACHE
        _LIST_DATASETS_CACHE = _build_datasets()
        return _LIST_DATASETS_CACHE


def _build_datasets() -> list:
    """Full catalog scan: merge field_catalog, enrich with ocea details, then
    probe every project sqlite (in parallel) for available omics + sample count.
    Layer analyzability comes from the catalog-build-time layer_stats table
    (full BLOB decode, done offline); catalogs built before that table existed
    fall back to the runtime BLOB probe (_layer_analyzable)."""
    datasets, _ = _read_catalog()
    details = _ocea_details()
    layer_stats = _read_layer_stats()
    with ThreadPoolExecutor(max_workers=_LIST_DATASETS_MAX_WORKERS) as ex:
        out = list(ex.map(
            lambda ds: _scan_one_dataset(ds, details, layer_stats), datasets))
    return out


def _read_layer_stats():
    """{hub: {(dataset, layer): analyzable}} from every hub's _catalog.sqlite
    layer_stats table (catalog-build-time analyzability, full BLOB decode)."""
    out = {}
    for hub_key, (_, db_dir) in HUBS.items():
        cat = os.path.join(db_dir, '_catalog.sqlite')
        if not os.path.exists(cat):
            continue
        try:
            con = sqlite3.connect(f'file:{cat}?mode=ro', uri=True)
            try:
                rows = con.execute(
                    'SELECT dataset, layer, analyzable FROM layer_stats').fetchall()
            except sqlite3.OperationalError:
                rows = []
            finally:
                con.close()
        except Exception:
            continue
        out[hub_key] = {(d, l): bool(a) for d, l, a in rows}
    return out


def _scan_one_dataset(ds: dict, details: dict, layer_stats: dict = None) -> dict:
    """Open one project sqlite and collect advertised omics types + sample count."""
    import sqlite3
    hub, rid = ds['hub'], ds['id']
    base, _ = _split_id(rid)
    path = HUBS[hub][1] and os.path.join(HUBS[hub][1], f'{base}.sqlite')
    omics = []
    n_samples = 0
    try:
        con = sqlite3.connect(path)
        tables = [t[0] for t in con.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
        ls = (layer_stats or {}).get(hub, {})
        for t in tables:
            om = TABLE_OMICS.get(t)
            if om:
                # only advertise an omics type when its table actually has
                # analysable data — many projects ship empty placeholder
                # tables (e.g. cBioPortal expr/cna, PDC ubi/acetyl) or
                # near-empty ones (rows present but every BLOB missing),
                # which would make the UI offer analyses that cannot produce
                # any result. Catalog-build-time layer_stats wins; catalogs
                # without it fall back to a runtime BLOB probe.
                try:
                    known = ls.get((base, t))
                    if known is False:
                        continue
                    if known is None and not _layer_analyzable(con, t):
                        continue
                except Exception:
                    continue
                omics.append(om)
        # Integrative_hub (in-house scRNA/spatial): the sparse expr table has
        # no symbol column the bulk engine can read, but gene_stats carries
        # sample-level aggregates (sample_id, gene, mean_log1p) — advertise
        # Expr only when that is populated; no other omics tables exist.
        if hub == 'integrative_hub':
            if 'gene_stats' in tables:
                try:
                    has_expr = con.execute(
                        'SELECT count(*) FROM gene_stats').fetchone()[0] > 0
                except Exception:
                    has_expr = False
                omics = ['Expr'] if has_expr else []
            else:
                omics = []
        n_samples = _count_samples(con, tables)
        con.close()
    except Exception:
        pass
    detail = details.get(base) or {}
    return {
        'id': rid, 'hub': hub, 'hub_label': ds['hub_label'],
        'source_label': _source_label(rid) or ds['hub_label'],
        'omics': sorted(set(omics)), 'samples': n_samples,
        'detail': detail,
    }


def list_clin_features(project_id):
    """Clinical features for a dataset, with per-project top values.

    Top values come from the project's own field_meta table. The catalog's
    global_top aggregates every project that shares the feature (e.g.
    'histology' exists across all TCGA projects), which makes TCGA-BRCA's
    histology wrongly show AML/ALL values — so global_top is only a fallback.
    field_meta carries the same feature set and is authoritative per-project.

    Score-type variables are merged in explicitly: signature scores
    (sigscore table, e.g. purity / HRD / RNAss) live outside field_meta and
    would otherwise be invisible to the clinical picker. MSigDB pathway
    entries are not returned here — they are fetched per collection via
    GET /api/analysis/datasets/{id}/pathways so users pick individual
    ssGSEA / pathway gene sets instead of whole collections.

    Variables with fewer than MIN_CLIN_VALID patients carrying a non-NA value
    (field_meta.n_valid, computed at catalog build time) are filtered out —
    they cannot produce a meaningful test and would only fail at run time.
    """
    import sqlite3
    hub, path = _db_path(project_id)
    if not path:
        return []
    # per-project feature metadata: feature -> (ftype, top, n_valid)
    meta = {}
    try:
        con = sqlite3.connect(path)
        try:
            cols = {r[1] for r in con.execute('PRAGMA table_info(field_meta)')}
            sel = ('SELECT feature, ftype, top_values'
                   + (', n_valid' if 'n_valid' in cols else ', NULL'))
            for f, t, top_json, n_valid in con.execute(
                    f'{sel} FROM field_meta').fetchall():
                meta[f] = (t, _parse_top(t, top_json),
                           None if n_valid is None else int(n_valid))
        finally:
            con.close()
    except Exception:
        pass
    if meta:
        # Features that cannot produce a meaningful test are hidden from the
        # clinical picker (they would otherwise be selectable and only yield
        # NaN statistics at run time):
        #  - constant columns (single distinct value): correlation / KW /
        #    group-diff are undefined.
        #  - survival endpoints with zero events (fully censored cohort):
        #    Cox / logrank are undefined.
        const_feats = set()
        try:
            con = sqlite3.connect(path)
            try:
                const_feats = {r[0] for r in con.execute(
                    'SELECT feature FROM clin GROUP BY feature '
                    'HAVING COUNT(DISTINCT value) <= 1').fetchall()}
            finally:
                con.close()
        except Exception:
            pass
        zero_event = set()
        base_id, _ = _split_id(project_id)
        try:
            data = OCEAData(db_dir=os.path.dirname(path))
            for f, (t, _, _) in meta.items():
                if t != 'survival':
                    continue
                try:
                    surv = data.survival(base_id, f)
                except Exception:
                    continue
                if surv and not any(ev == 1 for _, ev in surv.values()):
                    zero_event.add(f)
        except Exception:
            pass
        feats = [{'feature': f, 'ftype': t, 'top': top, 'n_valid': nv}
                 for f, (t, top, nv) in sorted(meta.items())
                 if (nv is None or nv >= MIN_CLIN_VALID)
                 and f not in const_feats and f not in zero_event]
    else:
        # fallback: catalog feature list — no top values here (per-project tops are
        # only in field_meta; the catalog's global_top aggregates other projects'
        # values and must never leak into a single dataset's picker).
        base, _ = _split_id(project_id)
        cat = os.path.join(HUBS[hub][1], '_catalog.sqlite')
        if os.path.exists(cat):
            try:
                con = sqlite3.connect(cat)
                rows = con.execute(
                    'SELECT feature, ftype FROM field_catalog WHERE projects LIKE ?',
                    (f'%"{base}"%',)).fetchall()
                con.close()
                if rows:
                    feats = [{'feature': f, 'ftype': t, 'top': [], 'n_valid': None}
                             for f, t in rows]
                else:
                    feats = _distinct_clin_features(path)
            except Exception:
                feats = _distinct_clin_features(path)
        else:
            feats = _distinct_clin_features(path)
    feats += _score_features(project_id, path)
    return feats


def _distinct_clin_features(path):
    """Last-resort: distinct feature names from the clin table."""
    import sqlite3
    try:
        con = sqlite3.connect(path)
        try:
            feats = [r[0] for r in con.execute(
                'SELECT DISTINCT feature FROM clin').fetchall()]
        finally:
            con.close()
    except Exception:
        feats = []
    return [{'feature': f, 'ftype': 'categorical', 'top': [], 'n_valid': None}
            for f in feats]


def _score_features(project_id, path):
    """Signature scores (sigscore table) — score-type variables kept outside
    field_meta. MSigDB pathway entries are served per collection by
    list_pathways() so the picker stays lightweight. The ~1,400 PARADIGM
    pathway-activity scores ('PARADIGM:...') are tagged with a distinct ftype
    so the UI can keep them separate from curated/immune signature scores."""
    out = []
    try:
        data = OCEAData(db_dir=os.path.dirname(path))
        for f in sorted(data.sigscore_features(project_id)):
            is_paradigm = f.upper().startswith('PARADIGM')
            out.append({'feature': f,
                        'ftype': 'paradigm' if is_paradigm else 'sigscore',
                        'top': []})
    except Exception:
        pass
    return out


def list_pathways(project_id, collection, q="", limit=300):
    """MSigDB ssGSEA gene-set names of a dataset within one collection
    (MSIGDB_COLLECTIONS key like 'H:hallmark' or a raw prefix like 'HALLMARK'),
    filtered by substring q, sorted alphabetically, capped at limit."""
    from ocea.cli import MSIGDB_COLLECTIONS
    hub, path = _db_path(project_id)
    if not path:
        return []
    try:
        data = OCEAData(db_dir=os.path.dirname(path))
        feats = data.blob_features(project_id, 'msigdb')
    except Exception:
        return []
    prefix = MSIGDB_COLLECTIONS.get(collection) or collection
    if not prefix:
        return []
    out = sorted(f for f in feats if f.startswith(prefix)
                 and (not q or q.lower() in f.lower()))
    return out[:max(1, limit)]


def _parse_top(ftype, top_json):
    try:
        return json.loads(top_json)
    except Exception:
        return []


def search_genes(project_id, omics, prefix, limit=30):
    """Search genes/features by prefix in the project's omics table.

    Returns a list of symbols — except for Meth, where the unit is the CpG probe
    (`cg...`): the methy table keys rows by `probe` and (when present) carries a
    `gene` annotation column (CSV, e.g. 'AC009093.11,ATP2A1'). Meth searches map a
    gene symbol to its probes, so the return value is:
      {"genes": [probe...], "items": [{"probe": p, "gene": g}...]}
    Some hubs (cBioPortal) store gene symbols directly in the `probe` column and
    have no `gene` column — those fall back to a plain probe/symbol prefix match.
    """
    import sqlite3
    hub, path = _db_path(project_id)
    if not path:
        return []
    table = 'expr'
    key_col = 'symbol'
    if omics == 'Meth':
        table = 'methy'
    elif omics == 'CNA':
        table = 'cna'
    elif omics == 'MUT':
        table = 'mutation'
        key_col = 'gene'
    elif omics in ('Prot', 'Phospho', 'Acetyl', 'Glyco', 'Ubi'):
        table = 'protein' if omics == 'Prot' else omics.lower()
    try:
        con = sqlite3.connect(path)
        # scRNA/spatial hubs (Integrative_hub): expression keys live in the
        # gene_stats column `gene`, not in the sparse expr table (gene, nnz,
        # idx, val) — point the Expr search at gene_stats.
        if omics == 'Expr':
            tabs = {r[0] for r in con.execute(
                "SELECT name FROM sqlite_master WHERE type='table'")}
            if 'gene_stats' in tabs:
                ecols = {r[1] for r in con.execute('PRAGMA table_info(expr)')}
                if 'symbol' not in ecols:
                    table, key_col = 'gene_stats', 'gene'
        cols = {r[1] for r in con.execute(f'PRAGMA table_info({table})')}
        if 'feature' in cols and 'symbol' not in cols:
            key_col = 'feature'
        q = prefix.strip()
        # LIKE wildcards in the user input (\, %, _) must be escaped so a
        # literal '%' cannot broaden the search into a full-table listing —
        # ESCAPE '\' makes backslash the escape character inside the pattern
        ql = q.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
        if omics == 'Meth':
            # Meth: key is the probe; resolve gene symbol -> probes via the gene
            # annotation column when it exists, else match the probe column directly.
            if 'gene' in cols:
                if q:
                    # CSV-exact gene match (',TP53,' in ',TP53AIP1,TP53,') so TP53
                    # does not hit TP53BP1 etc.; probe prefix match as a fallback
                    # for users pasting a probe id directly.
                    sql = ('SELECT probe, gene FROM methy '
                           "WHERE instr(',' || upper(gene) || ',', ',' || upper(?) || ',') > 0 "
                           'OR probe LIKE (? || \'%\') ESCAPE \'\\\' ORDER BY gene, probe LIMIT ?')
                    rows = con.execute(sql, (q, ql, limit)).fetchall()
                else:
                    sql = 'SELECT probe, gene FROM methy ORDER BY probe LIMIT ?'
                    rows = con.execute(sql, (limit,)).fetchall()
            else:
                if q:
                    sql = 'SELECT DISTINCT probe FROM methy WHERE probe LIKE ? ESCAPE \'\\\' ORDER BY probe LIMIT ?'
                    rows = con.execute(sql, (f'{ql}%', limit)).fetchall()
                else:
                    sql = 'SELECT DISTINCT probe FROM methy ORDER BY probe LIMIT ?'
                    rows = con.execute(sql, (limit,)).fetchall()
            con.close()
            genes = []
            items = []
            seen = set()
            for r in rows:
                probe = r[0]
                if probe in seen:
                    continue
                seen.add(probe)
                gene = r[1] if len(r) > 1 and r[1] else ''
                genes.append(probe)
                items.append({'probe': probe, 'gene': gene})
            return {'genes': genes, 'items': items}
        # non-Meth: symbol/feature tables
        if q:
            if hub == 'pdc':
                # PDC proteomics features are RefSeq accessions (NP_xxx) or peptide|gene|ensg —
                # substring match so gene symbols inside glyco features are findable
                sql = f'SELECT DISTINCT {key_col} FROM {table} WHERE {key_col} LIKE ? ESCAPE \'\\\' ORDER BY {key_col} LIMIT ?'
                rows = con.execute(sql, (f'%{ql}%', limit)).fetchall()
            else:
                sql = f'SELECT DISTINCT {key_col} FROM {table} WHERE {key_col} LIKE ? ESCAPE \'\\\' ORDER BY {key_col} LIMIT ?'
                rows = con.execute(sql, (f'{ql}%', limit)).fetchall()
        else:
            sql = f'SELECT DISTINCT {key_col} FROM {table} ORDER BY {key_col} LIMIT ?'
            rows = con.execute(sql, (limit,)).fetchall()
        con.close()
        return [r[0] for r in rows]
    except Exception:
        return []


def gene_exists(project_id, omics, gene):
    return len(search_genes(project_id, omics, gene, limit=1)) > 0


# ────────────────────────────────────────────────────────────
# Free-text dataset search over the dedicated analysis catalog
# (Dataset_aggregated/search_index_ocea.duckdb — a separate index from the
#  main search engine; only the 603 analysis datasets live here).
# ────────────────────────────────────────────────────────────
OCEA_INDEX_DB = str(OCEA_INDEX_DB_PATH)

# field -> keyword-match weight (description/title matter most)
OCEA_SEARCH_FIELDS = [
    ('dataset_description', 3.0),
    ('dataset_title', 2.0),
    ('disease_primary', 2.0),
    ('primary_site', 1.5),
    ('omics', 1.0),
    ('clinical_features', 1.0),
    ('program', 1.0),
    ('study_type', 1.0),
]


def text_search_datasets(q, limit=50):
    """Rank analysis datasets by free-text keyword match against their metadata.
    Returns [{dataset_id, score, title, description}] ordered by score desc."""
    import re
    import duckdb
    terms = [t for t in re.split(r'[,;/\s]+', (q or '').lower()) if len(t) >= 2]
    if not terms or not os.path.exists(OCEA_INDEX_DB):
        return []
    cols = ', '.join(f for f, _ in OCEA_SEARCH_FIELDS)
    try:
        con = duckdb.connect(OCEA_INDEX_DB, read_only=True)
        try:
            rows = con.execute(
                f'SELECT dataset_id, {cols} FROM dataset_index').fetchall()
        finally:
            con.close()
    except Exception:
        return []
    weights = [w for _, w in OCEA_SEARCH_FIELDS]
    hits = []
    for r in rows:
        did = r[0]
        score = 0.0
        for term in terms:
            for f, w in zip(r[1:], weights):
                if f and term in str(f).lower():
                    score += w
        if score > 0:
            hits.append({'dataset_id': did, 'score': round(score, 2),
                         'title': r[1], 'description': r[2]})
    hits.sort(key=lambda x: (-x['score'], x['dataset_id']))
    return hits[:limit]


# ────────────────────────────────────────────────────────────
# analysis core run
# ────────────────────────────────────────────────────────────
def _omics_accessor(data, omics):
    if omics == 'Expr':
        return data.expression
    if omics == 'Prot':
        return data.protein   # accessor method is 'protein', not 'prot'
    if omics in ('Phospho', 'Acetyl', 'Glyco', 'Ubi'):
        return getattr(data, omics.lower())
    if omics == 'Meth':
        return data.methylation
    if omics == 'CNA':
        return data.cna
    return None


def multi_gene_zscore(data, project, omics, genes):
    """Average z-score across genes per sample (multi-gene mode).
    Returns {sample: z} — z standardized per gene across samples, then averaged."""
    accessor = _omics_accessor(data, omics)
    if accessor is None:
        return {}
    per_gene = {}
    for g in genes:
        vals = accessor(project, g)
        if not vals:
            continue
        arr = np.array([float(v) for v in vals.values() if v is not None], dtype=float)
        if len(arr) < 10:
            continue
        mu, sd = arr.mean(), arr.std()
        if sd < 1e-9:
            continue
        per_gene[g] = {s: (float(v) - mu) / sd for s, v in vals.items()
                       if v is not None and not np.isnan(float(v))}
    if not per_gene:
        return {}
    # Intersect samples present in all genes.
    # Iteration order must be explicit: a bare `for s in common` walks the set in
    # hash order, which Python randomises per process (PYTHONHASHSEED). That
    # changes the float summation order inside np.mean, which moves samples that
    # sit on the median-split boundary into the other group — the same job then
    # returns a different p-value after a service restart. Sorting makes the score
    # independent of the process.
    sample_sets = [set(m) for m in per_gene.values()]
    common = set.intersection(*sample_sets) if sample_sets else set()
    if not common:
        return {}
    score = {}
    for s in sorted(common):
        score[s] = float(np.mean([per_gene[g][s] for g in per_gene]))
    return score


# cached per-dataset axis labels from the data-process catalog:
# {dataset: {omics_key: axis_label}}
_AXIS_LABEL_CACHE = None


def _axis_label_map():
    """{dataset: {omics display key: axis_label}} — per-dataset value-scale label
    recorded at build time (e.g. 'log2(TPM+1)', 'ASCAT call', 'beta (methylation)'),
    accurate per hub where the generic per-omics description is not (CNA calls
    differ: GISTIC vs ASCAT vs MSK-IMPACT; expression scales differ too)."""
    global _AXIS_LABEL_CACHE
    if _AXIS_LABEL_CACHE is not None:
        return _AXIS_LABEL_CACHE
    m = {}
    try:
        import sqlite3
        con = sqlite3.connect(OCEA_PROCESS_DB)
        try:
            rows = con.execute(
                'SELECT hub, dataset, omics, axis_label FROM omics').fetchall()
        finally:
            con.close()
        # TABLE_OMICS is already table-name -> display key ('expr' -> 'Expr', 'methy' -> 'Meth' ...)
        for _hub, ds, om, axis in rows:
            m.setdefault(ds, {})[TABLE_OMICS.get(om, om)] = axis or ''
    except Exception:
        pass
    _AXIS_LABEL_CACHE = m
    return m


def _omics_desc(project_id, omics, genes):
    """Human-readable description of the omics values plotted (gene/probe, value
    type, scale) — used as the y-axis label of the group-diff boxplot and the
    cut-off note of the survival panels. Prefers the per-dataset axis label from
    the data-process catalog; falls back to a generic per-omics description."""
    g = genes[0] if genes else ''
    if g == 'multi-gene z-score' or len(genes) != 1:
        return 'multi-gene average z-score (median split)'
    axis = _axis_label_map().get(_split_id(project_id)[0], {}).get(omics, '')
    if axis:
        if omics == 'Meth':
            gl = _probe_gene(project_id, g)
            gene_part = f'{g}-{gl}' if gl else g
        else:
            gene_part = g
        return f'{gene_part} · {axis}'
    # fallback: generic per-omics description
    if omics == 'Meth':
        gl = _probe_gene(project_id, g)
        gene_part = f'{g}-{gl}' if gl else g
        return f'{gene_part} DNA methylation, Beta values'
    if omics == 'Expr':
        # NOT a uniform TPM: hubs mix RNA-seq (TPM/RSEM/counts), Affymetrix
        # microarray and Nanostring; the only scale analysis guarantees at read time
        # is log2 (raw projects get log2(x+1)). Do not claim a specific method.
        return f'{g} mRNA expression (log2)'
    if omics == 'CNA':
        return f'{g} Copy-number alteration, GISTIC calls'
    if omics in ('Prot', 'Phospho', 'Acetyl', 'Glyco', 'Ubi'):
        name = {'Prot': 'Protein abundance', 'Phospho': 'Phosphorylation',
                'Acetyl': 'Acetylation', 'Glyco': 'Glycosylation',
                'Ubi': 'Ubiquitination'}[omics]
        return f'{g} {name}, log2 ratio'
    return g


def run_ocea(project_id, omics, genes, clins, mode='Independent', progress_fn=None):
    """Run analysis + companions. Returns dict with:
      - ocea: enrichment rows (gene x clin)
      - group_diff: per clin group omics distributions (boxplot)
      - survival: KM data for survival endpoints
      - heatmap: mean z-score per gene per clin group

    progress_fn(done, total) is invoked between analysis stages so long-running
    jobs can report how many modules are complete (drives the UI progress bar).
    """
    import sqlite3
    hub, path = _db_path(project_id)
    if not path:
        return {'error': f'no database for {project_id}'}
    base_id, _ = _split_id(project_id)
    data = OCEAData(db_dir=os.path.dirname(path))
    # OCEAData resolves projects by sqlite file name: use the base id (the
    # __hub suffix only disambiguates the db directory, which _db_path already
    # resolved). Without this, '__user' / '__geo' ids open empty files and
    # every lookup silently returns {}.
    project_id = base_id

    # 15 stage-based progress points across the whole suite — one per result
    # module (the frontend progress bar reports "X of 15 analysis modules")
    _STAGES = 15
    def _step(done: int) -> None:
        if progress_fn:
            progress_fn(done, _STAGES)

    # omics grouping: single gene -> direct; multi-gene continuous layers ->
    # average z-score then median split. MUT and CNA have no continuous value
    # (accessors return None -> z-score empty), so multi-gene runs must use
    # collect_omics, which handles mutation sets and amp/del calls properly.
    omics_groups_map = {}
    # Individual-gene analysis rows shown next to a multi-gene signature score:
    # the signature averages genes that can be negatively correlated (e.g. VHL
    # vs HIF targets in ccRCC), so users need the per-gene evidence in the same
    # bubble view. Populated only for continuous multi-gene runs (MUT collapses
    # its genes into one mutation-set label, CNA already yields one group/gene).
    gene_level_map = {}
    if len(genes) == 1 or omics in ('MUT', 'CNA'):
        omics_groups_map = collect_omics(data, project_id, omics, genes, mode)
    else:
        zscore = multi_gene_zscore(data, project_id, omics, genes)
        if zscore:
            omics_groups_map = {'multi-gene z-score': (classify_continuous(zscore), omics)}
            gene_level_map = collect_omics(data, project_id, omics, genes, mode)

    if not omics_groups_map:
        return {'error': 'no omics groups to analyze (genes not found or too few values)'}

    sig_features = data.sigscore_features(project_id)
    msig_features = data.blob_features(project_id, 'msigdb')

    # sample -> patient (GDC normal samples excluded, tumor-based analysis)
    omics_by_gene = {}
    for gene, (groups, label) in omics_groups_map.items():
        omics_by_gene[gene] = (_sample_to_patient(groups), label)
    _step(1)

    # analysis rows carry a `level` tag: 'signature' for the multi-gene score,
    # 'gene' for an individual gene. Each level is BH-corrected within its own
    # family (the signature asks one question, the per-gene rows ask N), so
    # adding gene rows never inflates the signature's q-values.
    ocea_groups = [(gene, omics_pat, omics_label,
                    'signature' if gene == 'multi-gene z-score' else 'gene')
                   for gene, (omics_pat, omics_label) in omics_by_gene.items()]
    for gene, (groups, label) in gene_level_map.items():
        ocea_groups.append((gene, _sample_to_patient(groups), label, 'gene'))

    # expand_msigdb scans the whole MSigDB feature list per call — cache per
    # clinical variable so per-gene rows stay cheap for large signatures.
    feats_by_clin = {c: expand_msigdb(c, msig_features) for c in clins}

    ocea_rows = []
    for gene, omics_pat, omics_label, level in ocea_groups:
        for clin in clins:
            for real_clin in feats_by_clin[clin]:
                for res in _run_one_clin(data, project_id, omics_label, real_clin,
                                         omics_pat, sig_features, msig_features):
                    ocea_rows.append((gene, omics_label, real_clin, res, level))
    # Drop rows whose statistics are not finite (Cox on a zero-event group,
    # Fisher CI overflow, degenerate 2x2 tables): NaN p-values must not enter
    # the global FDR correction nor the results table.
    ocea_rows = [r for r in ocea_rows
                 if r[3][0] is not None and math.isfinite(r[3][0])
                 and r[3][1] is not None and math.isfinite(r[3][1])
                 and r[3][2] is not None
                 and all(x is not None and math.isfinite(x) for x in r[3][2])]

    def _bh_map(rows):
        """Benjamini-Hochberg q-values for one family of tests.

        Multilevel categorical clins (PAM50 / Gleason / stage ...) emit ONE
        ROW PER LEVEL from _run_one_clin, all sharing the same (gene,
        real_clin) pair — a dict keyed on that pair is last-wins and would
        stamp every level row with the LAST level's BH-q. Key on (gene,
        real_clin, pval) so each row receives the BH-q of ITS OWN p-value
        (equal p-values get equal q under BH; binary features emit a single
        row per key and are unchanged).
        """
        if len(rows) <= 1:
            return None
        qs = bh_adjust([r[3][0] for r in rows])
        return {(r[0], r[2], r[3][0]): q for r, q in zip(rows, qs)}

    fdr_maps = {
        'signature': _bh_map([r for r in ocea_rows if r[4] == 'signature']),
        'gene': _bh_map([r for r in ocea_rows if r[4] == 'gene']),
    }
    ocea_out = []
    for gene, omics_label, real_clin, (pval, or_, or_ci, detail), level in ocea_rows:
        fdr_of = fdr_maps[level]
        fdr = fdr_of.get((gene, real_clin, pval), pval) if fdr_of else pval
        ocea_out.append({
            'gene': gene, 'omics': omics_label, 'clin': real_clin,
            'pval': round(float(pval), 6), 'fdr': round(float(fdr), 6),
            'or': round(float(or_), 4), 'or_ci': [round(float(or_ci[0]), 4), round(float(or_ci[1]), 4)],
            'detail': detail, 'level': level,
        })

    # companions
    _step(2)  # analysis enrichment done
    group_diff = _group_diff(data, project_id, omics, genes, clins)
    _step(3)
    tumor_normal = _tumor_normal(data, project_id, omics, genes)
    _step(4)
    survival = _survival_km(data, project_id, omics_by_gene, clins)
    _step(5)
    heatmap = _heatmap(data, project_id, omics, genes, clins)
    _step(6)
    # new analysis companions
    corr_clin = _clin_correlation(data, project_id, clins, sig_features, msig_features) if len(clins) >= 2 else {'clins': [], 'matrix': []}
    _step(7)
    corr_gene = _gene_correlation(data, project_id, omics, genes) if len(genes) >= 2 else {'genes': [], 'matrix': []}
    _step(8)
    profile = _profile_plot(data, project_id, omics, genes, clins) if len(genes) >= 2 else []
    _step(9)
    forest = _forest_plot(data, project_id, omics_by_gene, clins)
    _step(10)
    mcox = _multivariate_cox(data, project_id, omics_by_gene, clins) if clins else []
    _step(11)
    # mut_cooc is an object ({genes, n_patients, pairs}) or null. Non-MUT
    # omics must return null (not []) so the result keeps the same shape the
    # frontend and the API contract (MutCoocResult | null) expect.
    mut_cooc = _mut_cooccurrence(data, project_id, genes) if omics == 'MUT' else None
    _step(12)
    # GSEA is computed lazily on demand (salami-sliced permutations via
    # POST /api/analysis/gsea/tick) so the main job returns without waiting
    # for the slow permutation step — the results interface opens immediately.
    gsea = []
    sankey = _sankey(data, project_id, clins, sig_features, msig_features)
    _step(13)
    roc = _roc_analysis(data, project_id, omics, genes, clins)
    _step(14)
    _step(15)  # suite complete

    return {
        'project': project_id, 'hub': hub, 'omics': omics, 'genes': genes,
        'clins': clins, 'mode': mode,
        'omics_desc': _omics_desc(project_id, omics, genes),
        'ocea': ocea_out,
        'group_diff': group_diff,
        'tumor_normal': tumor_normal,
        'survival': survival,
        'heatmap': heatmap,
        'corr_clin': corr_clin,
        'corr_gene': corr_gene,
        'profile': profile,
        'forest': forest,
        'mcox': mcox,
        'mut_cooc': mut_cooc,
        'gsea': gsea,
        'sankey': sankey,
        'roc': roc,
    }


def collapse_level(feature, level):
    """Merge fine-grained clinical levels into clinically meaningful compact
    groups for companion analyses (boxplot / heatmap / ROC / sankey):
      stage IA/IB/IIA/IIB → Stage I/II/III/IV
      T1a/T1b → T1 · N1a → N1 · M0/M1 (letters dropped)
      grade 1A/1B/3 → G1/G2/G3
      smoking never/ever → Never/Ever
    Returns the collapsed label, or None when the feature is not collapsible
    (the caller then keeps the original level)."""
    f = str(feature).lower()
    s = str(level).lower()
    if f in ('stage', 'pstage', 'cstage', 'clinical_stage', 'tumor_stage',
             'ajcc_clinical_stage', 'mosaokastage', 'pathologic_stage'):
        # stage iia / IIA / stage 2 → Stage II (letter suffix allowed after roman)
        m = re.search(r'\b([ivx]{1,3})[a-z]?\b', s)
        if m:
            return f'Stage {m.group(1).upper()}'
        m = re.search(r'\b(\d)\b', s)
        if m:
            return f'Stage {m.group(1)}'
        return None
    if f in ('t_stage', 'pt', 'ct', 'primary_tumor_stage', 'pathologic_t'):
        m = re.search(r't(\d+)', s)
        if m:
            return f'T{m.group(1)}'
        return None
    if f in ('n_stage', 'pn', 'cn', 'regional_lymph_node_stage', 'pathologic_n'):
        m = re.search(r'n(\d+)', s)
        if m:
            return f'N{m.group(1)}'
        return None
    if f in ('m_stage', 'pm', 'cm', 'distant_metastasis_stage', 'pathologic_m'):
        m = re.search(r'm(\d+)', s)
        if m:
            return f'M{m.group(1)}'
        return None
    if f == 'grade':
        # G3 / 3 / grade 3 → G3
        m = re.search(r'\b(?:g)?(\d)\b', s)
        if m:
            return f'G{m.group(1)}'
        return None
    if f in ('smoking_status', 'smokinghistory', 'smoking'):
        if any(k in s for k in ('never', 'non-smoker', 'non smoker', 'no')):
            return 'Never'
        if any(k in s for k in ('current', 'former', 'ever', 'smoker', 'yes')):
            return 'Ever'
        return None
    return None


def _clin_grouping(data, project, clin, msig_features, sig_features):
    """Group patients for a clinical feature (boxplot/heatmap companions).

    - continuous / numeric-score features (TMB, sigscore, msigdb, numeric fields)
      -> median split 'High'/'Low'
    - therapy:XXX -> response (CR/PR) 'High' vs non-response (SD/PD) 'Low'
    - categorical features (CLIN_RULES / generic multilevel) -> ONE GROUP PER CATEGORY
      (no forced High/Low split), group label = normalized category value.
    Returns {patient: group_label} or None."""
    clin = _canonical_clin(clin)
    if clin in SURVIVAL_ENDPOINTS:
        return None  # survival handled separately
    if clin.startswith('therapy:'):
        vals = data.clinical_values(project, clin)
        groups = {}
        for p, v in vals.items():
            s = str(v).lower()
            if any(k in s for k in ('complete', 'partial')):
                groups[p] = 'High'
            elif any(k in s for k in ('stable', 'progressive')):
                groups[p] = 'Low'
        return groups or None
    feat = _CLIN_FEAT_MAP.get(clin, clin)
    if clin in CONTINUOUS_CLIN:
        return classify_continuous(data.clinical_values(project, feat)) or None
    if clin in sig_features:
        vals = data.sigscore(project, clin)
        vals_pat = _sample_to_patient(vals)
        return classify_continuous(vals_pat) or None
    if clin in msig_features:
        vals = data.msigdb(project, clin)
        vals_pat = _sample_to_patient(vals)
        return classify_continuous(vals_pat) or None
    # categorical: one group per category
    vals = data.clinical_values(project, feat)
    vals_c = {}
    for p, v in vals.items():
        cv = clean_value(v, feat)
        if cv is not None:
            vals_c[p] = cv
    if not vals_c:
        return None
    if is_numeric_field(list(vals_c.values())):
        vals_num = {p: f for p, c in vals_c.items() if (f := _to_float(c)) is not None}
        return classify_continuous(vals_num) or None
    by_key = {}
    for p, cv in vals_c.items():
        collapsed = collapse_level(feat, cv)
        key = group_key(collapsed if collapsed is not None else cv)
        by_key.setdefault(key, set()).add(p)
    if len(by_key) < 2:
        return None
    return {p: k for k, ps in by_key.items() for p in ps}


def _sample_values(values, cap=400):
    """Down-sample raw omics values (deterministic step sampling) for the scatter overlay."""
    a = [round(float(x), 4) for x in values]
    if len(a) > cap:
        step = len(a) / cap
        a = [a[int(i * step)] for i in range(cap)]
    return a


def _tumor_normal(data, project_id, omics, genes):
    """Tumor vs normal omics comparison — continuous omics layers only
    (Expr / Meth / Proteomics; CNA and MUT are categorical and excluded).
    Returns box stats + sampled jitter values for both groups and a
    Mann-Whitney U p-value, or None when the dataset has no normal samples
    (or fewer than 3 per group)."""
    if omics in ('CNA', 'MUT'):
        return None
    accessor = _omics_accessor(data, omics)
    if accessor is None:
        return None
    if len(genes) == 1:
        vals = accessor(project_id, genes[0])
    else:
        vals = multi_gene_zscore(data, project_id, omics, genes)
    if not vals:
        return None
    tumor, normal = {}, {}
    for s, v in vals.items():
        if v is None:
            continue
        (normal if is_normal_sample(s) else tumor)[s] = float(v)
    if len(tumor) < 3 or len(normal) < 3:
        return None
    tn = list(tumor.values())
    nn = list(normal.values())
    u = p = None
    try:
        from scipy import stats as sps
        u, p = sps.mannwhitneyu(tn, nn, alternative='two-sided')
        u, p = float(u), float(p)
    except Exception:
        pass
    return {
        'omics': omics,
        'tumor': _box_stats(tn),
        'normal': _box_stats(nn),
        'tumor_values': _sample_values(tn),
        'normal_values': _sample_values(nn),
        'n_tumor': len(tn),
        'n_normal': len(nn),
        'u': u, 'p': p,
    }


def _roc_analysis(data, project_id, omics, genes, clins):
    """ROC curves (FPR/TPR + AUC) for every binary comparison of the omics
    layer: each selected clinical variable that splits into exactly two
    groups, plus tumor vs normal when normal samples exist.
    Continuous omics layers only (Expr / Meth / proteomics); the score is the
    patient-level omics value (single gene) or average z-score (multi-gene).
    AUC is orientation-independent, curves follow score-high → positive."""
    if omics in ('CNA', 'MUT'):
        return []
    accessor = _omics_accessor(data, omics)
    if accessor is None:
        return []
    if len(genes) == 1:
        vals = accessor(project_id, genes[0])
    else:
        vals = multi_gene_zscore(data, project_id, omics, genes)
    if not vals:
        return []

    from sklearn.metrics import roc_curve, roc_auc_score

    # patient-level scores, keeping sample type (tumor vs normal) per patient
    pscore = {}
    ptype = {}
    for s, v in vals.items():
        if v is None:
            continue
        p = patient_of(s)
        if not p or p in pscore:
            continue
        pscore[p] = float(v)
        ptype[p] = 'normal' if is_normal_sample(s) else 'tumor'

    def _build(labels, pos, neg):
        """ROC for pos vs neg groups. Returns curve dict or None."""
        y_true, y_score = [], []
        for p, g in labels.items():
            if p in pscore:
                y_true.append(1 if g == pos else 0)
                y_score.append(pscore[p])
        if len(y_true) < 10 or len(set(y_true)) < 2:
            return None
        fpr, tpr, _ = roc_curve(y_true, y_score)
        auc = roc_auc_score(y_true, y_score)
        if len(fpr) > 200:
            idx = np.linspace(0, len(fpr) - 1, 200).astype(int)
            fpr, tpr = fpr[idx], tpr[idx]
        return {
            'auc': round(float(auc), 4),
            'n_pos': int(sum(1 for v in y_true if v == 1)),
            'n_neg': int(sum(1 for v in y_true if v == 0)),
            'fpr': [round(float(x), 4) for x in fpr],
            'tpr': [round(float(x), 4) for x in tpr],
        }

    def _curve(labels, g_a, g_b):
        """Try g_b as the positive group; if the AUC ends up below 0.5 the
        discrimination direction is reversed, so swap the groups — the curve is
        always presented above the diagonal (AUC ≥ 0.5). Returns
        (curve, pos_group, neg_group)."""
        c = _build(labels, g_b, g_a)
        if c is None:
            return None, None, None
        if c['auc'] < 0.5:
            c2 = _build(labels, g_a, g_b)
            if c2 is not None:
                return c2, g_a, g_b
        return c, g_b, g_a

    out = []
    # tumor vs normal (when the dataset has normal samples)
    tn = _tumor_normal(data, project_id, omics, genes)
    if tn:
        labels = {p: t for p, t in ptype.items() if t in ('tumor', 'normal')}
        c, pos, neg = _curve(labels, 'normal', 'tumor')
        if c:
            c['name'] = f'{pos.capitalize()} vs {neg.capitalize()}'
            out.append(c)
    # clinical variables: binary → single curve; 3-5 groups → one-vs-rest per category
    sig_features = data.sigscore_features(project_id)
    msig_features = data.blob_features(project_id, 'msigdb')
    for clin in clins:
        grouping = _clin_grouping(data, project_id, clin, msig_features, sig_features)
        if not grouping:
            continue
        if isinstance(grouping, tuple):
            grouping, _ = grouping
        groups = sorted(set(grouping.values()))
        if len(groups) < 2:
            continue
        if len(groups) == 2:
            c, pos, neg = _curve(grouping, groups[0], groups[1])
            if c:
                c['clin'] = clin
                c['groups'] = [neg, pos]
                out.append(c)
        elif len(groups) <= 5:
            # one-vs-rest: each category vs the rest, requiring n >= 15 for that
            # category itself (the rest side is normally the majority)
            for g in groups:
                cnt = sum(1 for v in grouping.values() if v == g)
                if cnt < 15:
                    continue
                lab = {p: ('pos' if v == g else 'neg') for p, v in grouping.items()}
                c = _build(lab, 'pos', 'neg')
                if c is None:
                    continue
                flipped = c['auc'] < 0.5
                if flipped:
                    c2 = _build({p: ('neg' if v == 'pos' else 'pos') for p, v in lab.items()}, 'pos', 'neg')
                    if c2 is not None:
                        c = c2
                c['clin'] = clin
                c['groups'] = [g if flipped else 'others', 'others' if flipped else g]
                out.append(c)
    return out


# Group labels whose semantics put them on the "control / low-level" side of a
# boxplot (drawn on the left) versus the "progression / high-level" side (right).
# Numeric / roman-numeral grade-stage levels (G1..G4, I..IV, Stage I..) sort by
# their value so low levels come first. Everything else falls back to alphabetical.
_GROUP_LEFT = re.compile(
    r'^(low|control|normal|primary|naive|untreated|pre|negative|no|healthy|wild|wt|'
    r'early|baseline|benign|non-|non|responder|cr|complete)$', re.I)
_GROUP_RIGHT = re.compile(
    r'^(high|metastasis|metastatic|tumor|tumour|treated|post|positive|yes|progressive|'
    r'advanced|late|malignant|pd|progression|non-?responder)$', re.I)


def _group_sort_key(g):
    """Semantic ordering for boxplot group categories: low/control on the left,
    high/progression on the right, grade/stage levels by numeric value."""
    s = str(g).strip().lower()
    m = re.match(r'^(stage\s*)?(g?\d+|[ivx]+)$', s)
    if m:
        tok = m.group(2)
        if tok.startswith('g') or tok.isdigit():
            return (0, int(tok[1:]) if tok.startswith('g') else int(tok))
        roman = {'i': 1, 'ii': 2, 'iii': 3, 'iv': 4, 'v': 5, 'vi': 6}
        return (0, roman.get(tok, 9))
    if _GROUP_LEFT.match(s):
        return (1, s)
    if _GROUP_RIGHT.match(s):
        return (2, s)
    return (3, s)


def _group_diff(data, project, omics, genes, clins):
    """Per clin feature: omics values per group (all categories for categorical features,
    High/Low median split for continuous ones) for boxplot + scatter overlay + KW p.
    Single gene -> raw omics values; multi gene -> average z-score signature values."""
    from scipy import stats as sps
    accessor = _omics_accessor(data, omics)
    if accessor is None:
        return []
    if len(genes) == 1:
        vals = accessor(project, genes[0])
    else:
        vals = multi_gene_zscore(data, project, omics, genes)
    if not vals:
        return []
    sig_features = data.sigscore_features(project)
    msig_features = data.blob_features(project, 'msigdb')
    out = []
    for clin in clins:
        grouping = _clin_grouping(data, project, clin, msig_features, sig_features)
        if not grouping:
            continue
        groups = {}
        top_display = None
        if isinstance(grouping, tuple):
            grouping, top_display = grouping
        for p, v in _sample_to_patient(vals).items():
            g = grouping.get(p)
            if g:
                groups.setdefault(g, []).append(float(v))
        # drop tiny groups (<5) so a stray rare category does not block the whole
        # plot (e.g. ER status with 2 'equivocal' samples would otherwise skip)
        groups = {g: v for g, v in groups.items() if len(v) >= 5}
        if len(groups) < 2:
            continue
        kw = sps.kruskal(*groups.values())
        out.append({
            'clin': clin, 'top_level': top_display,
            'groups': [{'group': g, 'box': _box_stats(v), 'n': len(v), 'values': _sample_values(v)}
                       for g, v in sorted(groups.items(), key=lambda kv: _group_sort_key(kv[0]))],
            # Kruskal-Wallis on constant/near-constant groups yields NaN p
            # (e.g. all values identical after a median split) — surface it as
            # null so the frontend can render 'n/a' instead of 'NaN'.
            'kw_pval': None if not math.isfinite(kw.pvalue) else round(float(kw.pvalue), 6),
            # Kruskal on all-identical group values (e.g. a CNA gene with no
            # alterations split by a categorical clin) yields (nan, nan) — guard
            # the statistic exactly like the p-value, or json.dumps with
            # allow_nan=False 500s the whole job result endpoint.
            'kw_stat': None if not math.isfinite(kw.statistic) else round(float(kw.statistic), 4),
        })
    return out


def _box_stats(values):
    """Boxplot summary stats (min/q1/median/q3/max + whiskers + sampled outliers)."""
    a = np.array(sorted(float(v) for v in values), dtype=float)
    if len(a) == 0:
        return {}
    q1, med, q3 = np.percentile(a, [25, 50, 75])
    iqr = q3 - q1
    lo = q1 - 1.5 * iqr
    hi = q3 + 1.5 * iqr
    inliers = a[(a >= lo) & (a <= hi)]
    outliers = a[(a < lo) | (a > hi)]
    # cap outlier payload (boxplot whiskers still cover all inliers)
    if len(outliers) > 200:
        step = len(outliers) / 200
        outliers = outliers[:: int(np.ceil(step))][:200]
    return {
        'min': round(float(a.min()), 4), 'q1': round(float(q1), 4),
        'median': round(float(med), 4), 'q3': round(float(q3), 4),
        'max': round(float(a.max()), 4),
        'lower_whisker': round(float(inliers.min()), 4) if len(inliers) else round(float(lo), 4),
        'upper_whisker': round(float(inliers.max()), 4) if len(inliers) else round(float(hi), 4),
        'outliers': [round(float(x), 4) for x in outliers],
    }


def _probe_gene(project_id, probe):
    """Resolve a CpG probe to its gene symbol(s) via the methy table's gene column."""
    import sqlite3
    hub, path = _db_path(project_id)
    if not path:
        return ''
    try:
        con = sqlite3.connect(path)
        try:
            row = con.execute('SELECT gene FROM methy WHERE probe = ?', (probe,)).fetchone()
        finally:
            con.close()
        if row and row[0]:
            g = str(row[0]).split(',')[0].strip()
            return g if g and g != 'NA' else ''
    except Exception:
        pass
    return ''


def _probe_label(project, omics, g):
    """'cg06587969' + Meth -> 'cg06587969-TP53' (probe-gene); other omics -> the id itself."""
    if omics == 'Meth' and g.startswith('cg'):
        gl = _probe_gene(project, g)
        return f'{g}-{gl}' if gl else g
    return g


def _clin_correlation(data, project, clins, sig_features, msig_features):
    """Pairwise association matrix between the selected clinical variables:
    Cramér's V (categorical x categorical), Spearman rho (continuous x
    continuous), eta-squared (categorical x continuous). Returns
    {'clins': [...], 'matrix': n x n of {stat, p, kind}|None} — None where the
    pair has too few shared patients or is not computable (survival endpoints,
    therapy responses, sigscore/msigdb features are skipped)."""
    from math import sqrt
    from collections import Counter
    from scipy.stats import spearmanr, chi2_contingency, f_oneway
    vals, kinds = {}, {}
    for c in clins:
        cc = _canonical_clin(c)
        if cc in SURVIVAL_ENDPOINTS or cc.startswith('therapy:'):
            continue
        if cc in sig_features or cc in msig_features:
            continue
        feat = _CLIN_FEAT_MAP.get(cc, cc)
        raw = data.clinical_values(project, feat)
        cleaned = {}
        for p, v in raw.items():
            cv = clean_value(v, feat)
            if cv is not None:
                cleaned[p] = cv
        if len(cleaned) < 20:
            continue
        kinds[c] = 'cont' if is_numeric_field(list(cleaned.values())) else 'cat'
        vals[c] = cleaned
    names = [c for c in clins if c in vals]
    n = len(names)
    if n < 2:
        return {'clins': [], 'matrix': []}
    mat = [[None] * n for _ in range(n)]
    for i in range(n):
        for j in range(i + 1, n):
            a, b = vals[names[i]], vals[names[j]]
            common = [p for p in a if p in b]
            if len(common) < 20:
                continue
            ka, kb = kinds[names[i]], kinds[names[j]]
            stat = p = kind = None
            try:
                if ka == 'cont' and kb == 'cont':
                    xf = [float(a[p]) for p in common]
                    yf = [float(b[p]) for p in common]
                    rho, pv = spearmanr(xf, yf)
                    stat, p, kind = float(rho), float(pv), 'spearman'
                elif ka == 'cat' and kb == 'cat':
                    tbl = Counter((str(a[p]), str(b[p])) for p in common)
                    rows = sorted({r for r, _ in tbl})
                    cols = sorted({c2 for _, c2 in tbl})
                    table = [[tbl.get((r, c2), 0) for c2 in cols] for r in rows]
                    chi2, pv, _, _ = chi2_contingency(table)
                    n_tot = len(common)
                    v = sqrt(chi2 / (n_tot * min(len(rows) - 1, len(cols) - 1))) if n_tot else 0.0
                    stat, p, kind = float(v), float(pv), 'cramers_v'
                else:
                    cont = a if ka == 'cont' else b
                    cat = b if ka == 'cont' else a
                    gmap = {}
                    for p in common:
                        gmap.setdefault(str(cat[p]), []).append(float(cont[p]))
                    groups = [g for g in gmap.values() if len(g) >= 2]
                    if len(groups) < 2:
                        continue
                    grand = float(np.mean([x for g in groups for x in g]))
                    ss_between = sum(len(g) * (float(np.mean(g)) - grand) ** 2 for g in groups)
                    ss_total = sum((x - grand) ** 2 for g in groups for x in g)
                    if ss_total <= 0:
                        continue
                    eta2 = ss_between / ss_total
                    _, pv = f_oneway(*groups)
                    stat, p, kind = float(eta2), float(pv), 'eta2'
            except Exception:
                stat = p = kind = None
            # spearmanr on a constant column yields NaN stat/p instead of an
            # exception — treat any non-finite statistic as "not computable"
            # so NaN never leaks into the result matrix (frontend renders
            # None cells with an explanatory tooltip).
            if stat is not None and math.isfinite(stat) \
                    and (p is None or math.isfinite(p)):
                cell = {'stat': round(stat, 4), 'p': None if p is None else round(float(p), 6), 'kind': kind}
                mat[i][j] = mat[j][i] = cell
    return {'clins': names, 'matrix': mat}


def _gene_correlation(data, project, omics, genes):
    """Pairwise Spearman correlation matrix of the selected genes' omics values,
    reordered by average-linkage hierarchical clustering (rows and columns).
    Returns {'genes': [...ordered...], 'matrix': n x n} or empty when <2 genes
    with usable data."""
    from scipy.stats import spearmanr
    accessor = _omics_accessor(data, omics)
    if accessor is None or len(genes) < 2:
        return {'genes': [], 'matrix': []}
    gvals = {}
    for g in genes:
        vals = accessor(project, g)
        if len(vals) >= 10:
            gvals[g] = vals
    if len(gvals) < 2:
        return {'genes': [], 'matrix': []}
    names = list(gvals)
    n = len(names)
    mat = [[None] * n for _ in range(n)]
    pmat = [[None] * n for _ in range(n)]
    for i in range(n):
        mat[i][i] = 1.0
        pmat[i][i] = 0.0
        for j in range(i + 1, n):
            common = [s for s in gvals[names[i]] if s in gvals[names[j]]]
            if len(common) < 10:
                continue   # keep None: pairs with no shared patients must not
                           # look perfectly correlated (distance 0) in clustering
            xi = [float(gvals[names[i]][s]) for s in common]
            xj = [float(gvals[names[j]][s]) for s in common]
            rho, pv = spearmanr(xi, xj)
            # spearmanr on a zero-variance gene (unaltered CNA, unexpressed
            # gene) yields NaN stat/p — keep the _clin_correlation convention:
            # non-finite cells stay None so no NaN ever reaches the JSON matrix
            # (the linkage below already maps None to maximal distance; the
            # diagonal 1.0/0.0 is set above and stays untouched).
            if rho is not None and pv is not None \
                    and math.isfinite(rho) and math.isfinite(pv):
                mat[i][j] = mat[j][i] = round(float(rho), 4)
                pmat[i][j] = pmat[j][i] = round(float(pv), 6)
    order = list(range(n))
    try:
        from scipy.cluster.hierarchy import linkage, leaves_list
        from scipy.spatial.distance import squareform
        # pairs without data (None) get distance 1.0 (maximal) so they are not
        # merged as perfect correlates; diagonal = 0
        dist = [[0.0 if i == j else (1.0 if mat[i][j] is None else 1.0 - abs(mat[i][j]))
                 for j in range(n)] for i in range(n)]
        z = linkage(squareform(dist, checks=False), method='average')
        order = leaves_list(z).tolist()
    except Exception:
        pass
    return {'genes': [names[i] for i in order],
            'gene_labels': [_probe_label(project, omics, names[i]) for i in order],
            'matrix': [[mat[i][j] for j in order] for i in order],
            'p_matrix': [[pmat[i][j] for j in order] for i in order]}


def _profile_plot(data, project, omics, genes, clins):
    """Per-gene mean z-score (+/- SEM) per clinical group — a line profile
    across the selected genes for each group. Returns
    [{clin, groups: [{group, n, points: [{gene, gene_label, mean, sem, n}]}]}]."""
    from math import sqrt
    accessor = _omics_accessor(data, omics)
    if accessor is None or len(genes) < 2:
        return []
    zmap = {}
    for g in genes:
        vals = accessor(project, g)
        arr = np.array([float(v) for v in vals.values() if v is not None], dtype=float)
        if len(arr) < 10 or arr.std() < 1e-9:
            continue
        mu, sd = arr.mean(), arr.std()
        zmap[g] = {s: (float(v) - mu) / sd for s, v in vals.items() if v is not None}
    if not zmap:
        return []
    sig_features = data.sigscore_features(project)
    msig_features = data.blob_features(project, 'msigdb')
    out = []
    for clin in clins:
        grouping = _clin_grouping(data, project, clin, msig_features, sig_features)
        if not grouping:
            continue
        if isinstance(grouping, tuple):
            grouping, _ = grouping
        pat_samples = {}
        for p, s in _sample_to_patient({s: s for s in list(zmap.values())[0]}).items():
            pat_samples.setdefault(p, s)
        gdata = {}
        for p, gl in grouping.items():
            s = pat_samples.get(p)
            if not s:
                continue
            for g in zmap:
                if s in zmap[g]:
                    gdata.setdefault(gl, {}).setdefault(g, []).append(zmap[g][s])
        series = []
        for gl, per_gene in gdata.items():
            pts = []
            for g in genes:
                if g not in zmap:
                    continue
                arr = per_gene.get(g, [])
                if len(arr) >= 3:
                    a = np.array(arr)
                    pts.append({
                        'gene': g, 'gene_label': _probe_label(project, omics, g),
                        'mean': round(float(a.mean()), 4),
                        'sem': round(float(a.std(ddof=1) / sqrt(len(a))), 4) if len(a) > 1 else 0.0,
                        'n': len(a),
                    })
            if pts:
                series.append({'group': gl, 'n': sum(len(v) for v in per_gene.values()), 'points': pts})
        if series:
            out.append({'clin': clin, 'groups': series})
    return out


def _survival_km(data, project, omics_by_gene, clins):
    """KM survival curves per gene x survival endpoint (OS/DSS/PFI).

    Every survival endpoint the dataset actually provides is analyzed —
    regardless of which clinical features the user selected — so the Survival
    tab shows all available endpoints by default."""
    from ocea.stats import cox_univariate
    out = []
    # probe which survival endpoints this dataset actually has (OS, DSS, PFI)
    endpoints = []
    for ep in SURVIVAL_ENDPOINTS:
        try:
            surv = data.survival(project, ep)
            # skip endpoints with zero events (fully censored cohort): Cox/logrank
            # are undefined there and the tab would only show NaN statistics.
            if surv and any(ev == 1 for _, ev in surv.values()):
                endpoints.append(ep)
        except Exception:
            pass
    if not endpoints:
        return out
    for gene, (omics_pat, omics_label) in omics_by_gene.items():
        # for methylation the "gene" is a CpG probe — resolve its gene symbol
        # so the panel title can show e.g. "cg02087342-TP53"
        gene_label = gene
        if omics_label == 'Meth' and gene.startswith('cg'):
            gl = _probe_gene(project, gene)
            if gl:
                gene_label = f'{gene}-{gl}'
        for ep in endpoints:
            surv = data.survival(project, ep)
            high_t, high_e, low_t, low_e = [], [], [], []
            for p, g in omics_pat.items():
                sv = surv.get(p)
                if not sv:
                    continue
                if g == 'High':
                    high_t.append(sv[0]); high_e.append(sv[1])
                elif g == 'Low':
                    low_t.append(sv[0]); low_e.append(sv[1])
            if len(high_t) < 10 or len(low_t) < 10:
                continue
            p_logrank = _logrank(high_t, high_e, low_t, low_e)
            # Cox hazard ratio, High vs Low
            hr, hr_ci = float('nan'), (float('nan'), float('nan'))
            try:
                _, hr, hr_ci, _, _ = cox_univariate(
                    high_t + low_t, high_e + low_e,
                    ['High'] * len(high_t) + ['Low'] * len(low_t))
            except Exception:
                pass
            # zero events in one arm -> Cox HR is a perfect-separation artifact
            # (huge or ~0); surface as null so the frontend renders 'n/a'.
            if sum(high_e) == 0 or sum(low_e) == 0:
                hr, hr_ci = float('nan'), (float('nan'), float('nan'))
            omics_type = 'CNA' if omics_label.startswith('CNA') else omics_label
            out.append({
                'gene': gene, 'gene_label': gene_label, 'endpoint': ep, 'omics': omics_label,
                'omics_desc': _omics_desc(project, omics_type, [gene]),
                'high': {'times': high_t, 'events': high_e, 'label': 'High'},
                'low': {'times': low_t, 'events': low_e, 'label': 'Low'},
                'logrank_p': None if not math.isfinite(p_logrank) else round(p_logrank, 6),
                # HR <= 0 means a degenerate Cox fit (e.g. zero events in one
                # arm) — surface as null so the frontend renders 'n/a'.
                'hr': None if not math.isfinite(hr) or hr <= 0 else round(float(hr), 4),
                'hr_ci': None if not (math.isfinite(hr_ci[0]) and math.isfinite(hr_ci[1])) else
                          [round(float(hr_ci[0]), 4), round(float(hr_ci[1]), 4)],
            })
    return out


def _forest_plot(data, project, omics_by_gene, clins):
    """Univariate Cox hazard-ratio forest data: one row per clinical variable
    (binary groups; multi-level variables use one-vs-rest) and one row per gene
    group (High vs Low), for every survival endpoint the dataset provides.
    Returns [{endpoint, rows: [{var, label, hr, hr_ci, p, n1, n0, kind}]}]."""
    from ocea.stats import cox_univariate
    endpoints = []
    for ep in SURVIVAL_ENDPOINTS:
        try:
            surv = data.survival(project, ep)
            # skip endpoints with zero events (fully censored cohort): Cox/logrank
            # are undefined there and the tab would only show NaN statistics.
            if surv and any(ev == 1 for _, ev in surv.values()):
                endpoints.append(ep)
        except Exception:
            pass
    if not endpoints:
        return []
    sig_features = data.sigscore_features(project)
    msig_features = data.blob_features(project, 'msigdb')
    out = []
    for ep in endpoints:
        surv = data.survival(project, ep)
        rows = []
        # clinical variables
        for clin in clins:
            grouping = _clin_grouping(data, project, clin, msig_features, sig_features)
            if not grouping:
                continue
            if isinstance(grouping, tuple):
                grouping, _ = grouping
            groups = {}
            for p, g in grouping.items():
                sv = surv.get(p)
                if sv:
                    groups.setdefault(g, []).append(sv)
            if len(groups) < 2:
                continue
            keys = sorted(groups, key=lambda k: -len(groups[k]))
            if len(keys) == 2:
                # binary: concrete positive category vs reference
                hi_k, _, _ = _pick_treatment_groups(grouping)
                if hi_k is None or hi_k not in groups:
                    hi_k = keys[0]
                lo_k = next(k for k in keys if k != hi_k)
                ts = [s[0] for s in groups[hi_k]] + [s[0] for s in groups[lo_k]]
                es = [s[1] for s in groups[hi_k]] + [s[1] for s in groups[lo_k]]
                # cox_univariate encodes strings as High=1 / else 0 — use the
                # High/Low labels (like the multi-level branch), not the raw
                # category names, or every sample would be coded 0 (no variance)
                gr = ['High'] * len(groups[hi_k]) + ['Low'] * len(groups[lo_k])
                rows.append({'var': clin, 'label': clin, 'kind': 'clin',
                             'ref': lo_k, 'group': hi_k,
                             'n1': len(groups[hi_k]), 'n0': len(groups[lo_k]),
                             'times': ts, 'events': es, 'groups': gr})
            else:
                # multi-level: one-vs-rest per level (largest levels first, cap 6)
                for k in keys[:6]:
                    rest_keys = [x for x in keys if x != k]
                    if not rest_keys:
                        continue
                    ts = [s[0] for s in groups[k]] + [s[0] for rk in rest_keys for s in groups[rk]]
                    es = [s[1] for s in groups[k]] + [s[1] for rk in rest_keys for s in groups[rk]]
                    gr = ['High'] * len(groups[k]) + ['Low'] * sum(len(groups[rk]) for rk in rest_keys)
                    rows.append({'var': clin, 'label': f'{clin} ({k})', 'kind': 'clin',
                                 'ref': f'rest', 'group': k,
                                 'n1': len(groups[k]), 'n0': sum(len(groups[rk]) for rk in rest_keys),
                                 'times': ts, 'events': es, 'groups': gr})
        # gene groups (High vs Low)
        for gene, (omics_pat, omics_label) in omics_by_gene.items():
            hi_t, hi_e, lo_t, lo_e = [], [], [], []
            for p, g in omics_pat.items():
                sv = surv.get(p)
                if not sv:
                    continue
                if g == 'High':
                    hi_t.append(sv[0]); hi_e.append(sv[1])
                elif g == 'Low':
                    lo_t.append(sv[0]); lo_e.append(sv[1])
            if len(hi_t) < 10 or len(lo_t) < 10:
                continue
            label = _probe_label(project, omics_label, gene) if omics_label == 'Meth' and gene.startswith('cg') else gene
            rows.append({'var': f'gene:{gene}', 'label': f'{label} ({omics_label})', 'kind': 'gene',
                         'ref': 'Low', 'group': 'High',
                         'n1': len(hi_t), 'n0': len(lo_t),
                         'times': hi_t + lo_t, 'events': hi_e + lo_e,
                         'groups': ['High'] * len(hi_t) + ['Low'] * len(lo_t)})
        # run Cox per row
        for r in rows:
            ev, gr = r.get('events', []), r.get('groups', [])
            hi_ev = [e for e, g in zip(ev, gr) if g == 'High']
            lo_ev = [e for e, g in zip(ev, gr) if g == 'Low']
            # zero events in one arm -> perfect-separation artifact; show as n/a
            if (hi_ev and not any(hi_ev)) or (lo_ev and not any(lo_ev)):
                r['p'] = r['hr'] = r['hr_ci'] = None
                r.pop('times', None); r.pop('events', None); r.pop('groups', None)
                continue
            try:
                p, hr, hr_ci, _, _ = cox_univariate(r['times'], r['events'], r['groups'])
                r['p'] = None if not math.isfinite(p) else round(float(p), 6)
                r['hr'] = None if not math.isfinite(hr) else round(float(hr), 4)
                r['hr_ci'] = None if not (math.isfinite(hr_ci[0]) and math.isfinite(hr_ci[1])) else [round(float(hr_ci[0]), 4), round(float(hr_ci[1]), 4)]
            except Exception:
                r['p'] = r['hr'] = r['hr_ci'] = None
            r.pop('times', None); r.pop('events', None); r.pop('groups', None)
        if rows:
            out.append({'endpoint': ep, 'rows': rows})
    return out


def _multivariate_cox(data, project, omics_by_gene, clins):
    """Multivariate Cox regression (Forest tab companion) — for every gene ×
    survival endpoint, one Cox model with the gene's High/Low group plus the
    selected clinical variables as covariates. Covariates use the same High/Low
    encoding as the univariate forest (continuous / score features -> median
    split; multi-level categorical -> largest group vs rest). Pure Python
    (lifelines), no R runtime. Returns
    [{endpoint, gene, gene_label, n, covs, rows: [{var, label, kind, hr, hr_ci, p}]}]."""
    endpoints = []
    for ep in SURVIVAL_ENDPOINTS:
        try:
            surv = data.survival(project, ep)
            # skip endpoints with zero events (fully censored cohort): Cox/logrank
            # are undefined there and the tab would only show NaN statistics.
            if surv and any(ev == 1 for _, ev in surv.values()):
                endpoints.append(ep)
        except Exception:
            pass
    if not endpoints:
        return []
    sig_features = data.sigscore_features(project)
    msig_features = data.blob_features(project, 'msigdb')
    # per clinical variable: patient -> 0/1 encoding (High vs Low / largest vs rest)
    covs = []   # [(clin, label, {patient: 0|1})]
    for clin in clins:
        grouping = _clin_grouping(data, project, clin, msig_features, sig_features)
        if not grouping:
            continue
        if isinstance(grouping, tuple):
            grouping, _ = grouping
        hi_k, hi, lo = _pick_treatment_groups(grouping)
        if hi is None or lo is None:
            continue
        enc = {p: (1 if p in hi else 0) for p, g in grouping.items()}
        ones = len(hi)
        if ones == 0 or ones == len(enc):
            continue   # no variability -> useless covariate
        if hi_k == 'High':
            label = f'{clin} (High vs Low)'
        else:
            label = f'{clin} ({hi_k} vs rest)'
        covs.append((clin, label, enc))
    if not covs:
        return []
    out = []
    for ep in endpoints:
        surv = data.survival(project, ep)
        for gene, (omics_pat, omics_label) in omics_by_gene.items():
            # patient rows: survival + gene group + every covariate value
            rows_pts = []
            for p, g in omics_pat.items():
                if g not in ('High', 'Low'):
                    continue
                sv = surv.get(p)
                if not sv:
                    continue
                row = {'T': sv[0], 'E': sv[1], 'gene_g': 1 if g == 'High' else 0}
                ok = True
                for _clin, _label, enc in covs:
                    v = enc.get(p)
                    if v is None:
                        ok = False
                        break
                    row[_clin] = v
                if ok:
                    rows_pts.append(row)
            if len(rows_pts) < 10:
                continue
            n1 = sum(1 for r in rows_pts if r['gene_g'] == 1)
            n0 = sum(1 for r in rows_pts if r['gene_g'] == 0)
            if n1 < 5 or n0 < 5:
                continue
            try:
                from lifelines import CoxPHFitter
                import pandas as pd
                df = pd.DataFrame(rows_pts)
                # drop covariates with no variability within the fitted rows
                keep = ['T', 'E', 'gene_g']
                for c, _l, _e in covs:
                    if c in df.columns and df[c].nunique() > 1:
                        keep.append(c)
                df = df[keep].dropna()
                if len(df) < 10:
                    continue
                cph = CoxPHFitter()
                cph.fit(df, duration_col='T', event_col='E')
                params = cph.params_
                ci = cph.confidence_intervals_
                pvals = cph.summary['p']
                rows = []
                for var in keep[2:]:
                    b = float(params[var])
                    lo, up = float(ci.loc[var, '95% lower-bound']), float(ci.loc[var, '95% upper-bound'])
                    p = float(pvals[var])
                    el, eu = math.exp(lo), math.exp(up)
                    kind = 'gene' if var == 'gene_g' else 'clin'
                    if kind == 'gene':
                        label = f'{_probe_label(project, omics_label, gene) if omics_label == "Meth" and gene.startswith("cg") else gene} ({omics_label})'
                    else:
                        label = next((l for c, l, _e in covs if c == var), var)
                    rows.append({'var': var, 'label': label, 'kind': kind,
                                 'hr': None if not math.isfinite(b) or not math.isfinite(math.exp(b)) else round(float(math.exp(b)), 4),
                                 'hr_ci': None if not (math.isfinite(el) and math.isfinite(eu)) else [round(el, 4), round(eu, 4)],
                                 'p': None if not math.isfinite(p) else round(float(p), 6)})
                if rows:
                    out.append({'endpoint': ep, 'gene': gene,
                                'gene_label': _probe_label(project, omics_label, gene) if omics_label == 'Meth' and gene.startswith('cg') else gene,
                                'n': len(df),
                                'covs': [label for _c, label, _e in covs],
                                'rows': rows})
            except Exception:
                continue
    return out


def _sankey(data, project, clins, sig_features, msig_features):
    """Patient-flow Sankey across the selected clinical variables.

    Inclusion rules (surfaced to the user in the tab's explanation):
      * only the first MAX_LAYERS variables in the user's selection order are
        considered — later selections never appear, so selecting 10 variables
        does NOT mean 10 layers;
      * a considered variable is skipped when it is a survival endpoint /
        treatment variable, is already used as a signature/pathway feature,
        has < 20 patients with non-NA values, is a continuous numeric
        variable, or collapses to fewer than 2 / more than 12 distinct groups;
      * the diagram needs >= 2 surviving categorical layers.

    Returns {clins, nodes, links, selected, skipped} where
      clins    - the included layers (subset of the first MAX_LAYERS),
      selected - the total number of variables the user selected,
      skipped  - [{clin, reason}] for every non-included variable, so the UI
                 can say exactly which variables were plotted and why the
                 rest were not;
    node/link names are internal '{clin}::{level}' keys the frontend maps to
    display labels."""
    from collections import Counter
    max_layers = 4
    skipped = []
    layers = []
    for i, c in enumerate(clins):
        cc = _canonical_clin(c)
        if i >= max_layers:
            skipped.append({'clin': c, 'reason': f'only the first {max_layers} selected variables are considered, in your selection order'})
            continue
        if cc in SURVIVAL_ENDPOINTS:
            skipped.append({'clin': c, 'reason': 'survival endpoint (already analysed on the Survival tab)'})
            continue
        if cc.startswith('therapy:'):
            skipped.append({'clin': c, 'reason': 'treatment variable'})
            continue
        if cc in sig_features or cc in msig_features:
            skipped.append({'clin': c, 'reason': 'already used as a signature / pathway feature'})
            continue
        feat = _CLIN_FEAT_MAP.get(cc, cc)
        vals = {}
        for p, v in data.clinical_values(project, feat).items():
            cv = clean_value(v, feat)
            if cv is not None:
                vals[p] = cv
        if len(vals) < 20:
            skipped.append({'clin': c, 'reason': f'fewer than 20 patients with non-NA values ({len(vals)})'})
            continue
        if is_numeric_field(list(vals.values())):
            skipped.append({'clin': c, 'reason': 'continuous numeric variable — Sankey needs categorical levels'})
            continue
        by_key = {}
        for p, cv in vals.items():
            by_key.setdefault(group_key(cv), set()).add(p)
        if len(by_key) < 2:
            skipped.append({'clin': c, 'reason': 'only one distinct group — nothing to flow between'})
            continue
        if len(by_key) > 12:
            skipped.append({'clin': c, 'reason': f'{len(by_key)} distinct groups — too fragmented (cap 12)'})
            continue
        layers.append((c, {p: k for k, ps in by_key.items() for p in ps}))
    if len(layers) < 2:
        return {'clins': [], 'nodes': [], 'links': [], 'selected': len(clins), 'skipped': skipped}
    nodes, links = [], []
    for clin, mapping in layers:
        for k in sorted({v for v in mapping.values()}):
            nodes.append({'name': f'{clin}::{k}', 'clin': clin, 'level': k})
    for li in range(len(layers) - 1):
        c1, m1 = layers[li]
        c2, m2 = layers[li + 1]
        flow = Counter((m1[p], m2[p]) for p in m1 if p in m2)
        for (k1, k2), n in flow.items():
            links.append({'source': f'{c1}::{k1}', 'target': f'{c2}::{k2}', 'value': n})
    return {'clins': [c for c, _ in layers], 'nodes': nodes, 'links': links,
            'selected': len(clins), 'skipped': skipped}


def _logrank(t1, e1, t2, e2):
    """Simple two-group log-rank test (chi-square)."""
    from scipy import stats as sps
    times = sorted(set(t1 + t2))
    # use standard formula: O - E over unique event times
    num, den = 0.0, 0.0
    for t in times:
        n1 = sum(1 for x in t1 if x >= t)
        n2 = sum(1 for x in t2 if x >= t)
        d1 = sum(1 for i, x in enumerate(t1) if x == t and e1[i])
        d2 = sum(1 for i, x in enumerate(t2) if x == t and e2[i])
        n = n1 + n2
        d = d1 + d2
        if n <= 1 or d == 0:
            continue
        exp1 = n1 * d / n
        v = n1 * n2 * d * (n - d) / (n * n * (n - 1)) if n > 1 else 0
        num += (d1 - exp1)
        den += v
    if den <= 0:
        return 1.0
    chi2 = num * num / den
    p = float(sps.chi2.sf(chi2, 1))
    return p


def _heatmap(data, project, omics, genes, clins):
    """Mean z-score per gene per clin group (High/Low of each clin feature)."""
    accessor = _omics_accessor(data, omics)
    if accessor is None or len(genes) < 2:
        return []
    sig_features = data.sigscore_features(project)
    msig_features = data.blob_features(project, 'msigdb')
    # z-score each gene across samples
    zmap = {}
    for g in genes:
        vals = accessor(project, g)
        if not vals:
            continue
        arr = np.array([float(v) for v in vals.values() if v is not None], dtype=float)
        if len(arr) < 10 or arr.std() < 1e-9:
            continue
        mu, sd = arr.mean(), arr.std()
        zmap[g] = {s: (float(v) - mu) / sd for s, v in vals.items() if v is not None}
    if not zmap:
        return []
    out = []
    for clin in clins:
        grouping = _clin_grouping(data, project, clin, msig_features, sig_features)
        if not grouping:
            continue
        if isinstance(grouping, tuple):
            grouping, _ = grouping
        # patient -> sample mapping for heatmap cells (use first sample of patient)
        pat_samples = {}
        for p, s in _sample_to_patient({s: s for s in list(zmap.values())[0]}).items():
            pat_samples.setdefault(p, s)
        rows = []
        for g in genes:
            if g not in zmap:
                continue
            cell = {}
            for p, sample in pat_samples.items():
                gl = grouping.get(p)
                if gl and sample in zmap[g]:
                    cell.setdefault(gl, []).append(zmap[g][sample])
            rows.append({'gene': g, 'gene_label': _probe_label(project, omics, g), 'groups': {
                gl: round(float(np.mean(v)), 4) for gl, v in cell.items() if len(v) >= 3
            }})
        out.append({'clin': clin, 'rows': rows})
    return out


def _mut_cooccurrence(data, project, genes):
    """Pairwise mutation co-occurrence / mutual exclusivity (MUT only): for
    every gene pair a 2x2 patient table (both / A only / B only / neither),
    Fisher exact (two-sided) P, Haldane-corrected OR (no inf), BH-FDR across
    pairs. Direction: OR < 1 -> 'exclusive', OR > 1 -> 'co-occur'.
    Returns {genes, n_patients, pairs:[{a,b,or,p,fdr,n_ab,n_a,n_b,n_00,direction}]}
    or None when < 2 genes / no mutation data."""
    from scipy import stats as sps
    from ocea.stats import bh_adjust
    genes_u = [g for g in genes if g]
    if len(genes_u) < 2:
        return None
    mut = data.mutations(project, genes_u)
    if not mut:
        return None
    # the 2x2 'neither' cell needs the FULL cohort size, not just carriers of
    # the queried genes — otherwise wild-type patients vanish from n_00 and
    # co-occurrence is systematically inflated (fake-positive pairs)
    n_pat = len(data.patients(project))
    if n_pat <= 0:
        return None
    gset = {g: {p for p, gs in mut.items() if g in gs} for g in genes_u}
    pairs = []
    for i in range(len(genes_u)):
        for j in range(i + 1, len(genes_u)):
            a, b = genes_u[i], genes_u[j]
            sa, sb = gset[a], gset[b]
            n_ab = len(sa & sb)
            n_a = len(sa - sb)
            n_b = len(sb - sa)
            n_00 = max(0, n_pat - len(sa | sb))
            # a gene never mutated in this cohort carries no signal
            if n_ab + n_a == 0 or n_ab + n_b == 0:
                continue
            try:
                _, p = sps.fisher_exact([[n_ab, n_a], [n_b, n_00]], alternative='two-sided')
            except Exception:
                continue
            # Haldane-Anscombe +0.5 correction keeps OR finite with zero cells
            or_ = ((n_ab + 0.5) * (n_00 + 0.5)) / ((n_a + 0.5) * (n_b + 0.5))
            pairs.append({'a': a, 'b': b, 'or': round(float(or_), 4),
                          'p': round(float(p), 6),
                          'n_ab': n_ab, 'n_a': n_a, 'n_b': n_b, 'n_00': n_00})
    if not pairs:
        return None
    fdr = bh_adjust([pr['p'] for pr in pairs])
    for pr, f in zip(pairs, fdr):
        pr['fdr'] = round(float(f), 6)
        pr['direction'] = 'exclusive' if pr['or'] < 1 else 'co-occur'
    pairs.sort(key=lambda r: (r['fdr'] if r['fdr'] == r['fdr'] else 1.0))
    return {'genes': genes_u, 'n_patients': n_pat, 'pairs': pairs}


# gene_anno pathway-library keys -> display names (GSEA gene-set sources)
GSEA_DB_NAMES = {
    'kegg': 'KEGG', 'reactome': 'Reactome', 'wikipathways': 'WikiPathways',
    'pid': 'PID', 'biocarta': 'BioCarta', 'smpdb': 'SMPDB',
    'humancyc': 'HumanCyc', 'netpath': 'NetPath',
}


# "negative / reference" category markers — a GSEA contrast should use a
# concrete positive category as the treatment group, not a "not xxx" /
# negative / wild-type / normal reference level (which carries no mechanistic
# meaning). Markers are matched case-insensitively.
_NEG_CAT_MARKERS = ('not ', 'non-', 'negative', 'absent', 'none', 'no-',
                    'no ', 'normal', 'wild', 'unmut', 'neg', 'free')


def _is_negative_cat(v):
    """True when a clinical category level is a negative / reference state
    (e.g. 'ER-', 'Negative', 'not stage I', 'WT', 'normal', 'no mutation',
    'no' (therapy), and the N0/M0/R0 medical codes)."""
    s = str(v).strip().lower()
    s = s.rstrip('-')          # 'ER-' -> 'er'
    if not s:
        return False
    if s in ('neg', 'no', 'wt', 'wildtype', 'm0', 'n0', 'r0', 'neutral'):
        return True
    return any(m in s for m in _NEG_CAT_MARKERS)


_MID_CAT_MARKERS = ('equi', 'intermediate', 'borderline', 'indeterminate',
                    'unknown', 'unspecified', 'reported', 'pending', 'other',
                    'n/a', ' na', 'null', 'nan', 'not done', 'not tested',
                    'not available', 'not determined', 'mx', 'nx', 'rx', 'undef',
                    'tx', 'gx')


def _is_mid_cat(v):
    """True when a clinical category level is an indeterminate / reporting /
    unclassified state that carries no biology as a contrast group
    (equivocal, unknown, 'copy number reported', 'test value reported', ...)."""
    s = str(v).strip().lower()
    s = s.rstrip('-')
    if not s:
        return False
    if s in ('nc', 'na'):
        return True
    return any(m in s for m in _MID_CAT_MARKERS)


def _pick_treatment_groups(grouping):
    """Pick treatment (hi) vs reference (lo) patient sets for any binary
    clinical contrast (GSEA, Cox covariates, KM, ...). High/Low (numeric
    median split) win when present; otherwise the largest concrete positive
    category — skipping 'not xxx' / negative / wild-type / normal reference
    levels — is the treatment group vs the rest. Falls back to the plain
    largest level when every level is a negative state.
    Returns (hi_level, hi_set, lo_set); hi_level is the group label used for
    display (e.g. 'with tumor' or 'High')."""
    from collections import Counter
    cnt = Counter(grouping.values())
    if len(cnt) < 2:
        return None, None, None
    if 'High' in cnt and 'Low' in cnt:
        hi = {p for p, g in grouping.items() if g == 'High'}
        lo = {p for p, g in grouping.items() if g == 'Low'}
        return 'High', hi, lo
    pos = [k for k in cnt if not _is_negative_cat(k)]
    pool = pos if pos else list(cnt)
    hi_k = max(pool, key=lambda k: cnt[k])
    hi = {p for p, g in grouping.items() if g == hi_k}
    lo = {p for p, g in grouping.items() if g != hi_k}
    return hi_k, hi, lo


def _gsea(data, project, omics, clins, dbs=('kegg',),
          permutation_num=300, seed=42):
    """Gene Set Enrichment Analysis per selected clinical variable (High vs Low
    patients), continuous omics layers only (Expr today; the rank metric is the
    Welch t-statistic of each gene between the two groups). Gene sets come from
    the local gene_anno pathway tables; enrichment is computed with the
    vectorized numpy prerank (_gsea_prerank, permutation-based FDR). Returns
    [{clin, n_high, n_low, dbs, sets: [{id, db, nes, fdr, es, size, lead}]}]."""
    if omics not in ('Expr', 'Meth', 'Prot', 'Phospho', 'Acetyl', 'Glyco', 'Ubi'):
        return []
    if not clins:
        return []
    if omics == 'Expr':
        mat = data.expression_matrix(project)
    else:
        return []   # expression matrix only for now (Meth needs probe->gene)
    if not mat:
        return []
    # gene sets from gene_anno.sqlite (pathway_id -> gene symbols)
    import sqlite3
    gs = {}
    gs_names = {}
    try:
        con = sqlite3.connect(f'file:{GENE_ANNO}?mode=ro', uri=True)
        for db in dbs:
            for pid, sym, pname in con.execute(
                    "SELECT pathway_id, symbol, pathway_name FROM pathway WHERE db=?", (db,)):
                term = f'{db}:{pid}'
                gs.setdefault(term, set()).add(sym)
                gs_names.setdefault(term, pname or term)
        con.close()
    except Exception:
        return []
    gs = {k: sorted(v) for k, v in gs.items() if 5 <= len(v) <= 500}
    if not gs:
        return []
    sig_features = data.sigscore_features(project)
    msig_features = data.blob_features(project, 'msigdb')
    import numpy as np
    from collections import Counter
    # patient-ordered gene × patient matrix, built once and reused across clins
    all_pat = sorted({p for vals in mat.values() for p in vals})
    pat_idx = {p: i for i, p in enumerate(all_pat)}
    gnames = list(mat.keys())
    G = np.full((len(gnames), len(all_pat)), np.nan, dtype=np.float32)
    for i, g in enumerate(gnames):
        for p, v in mat[g].items():
            G[i, pat_idx[p]] = v

    def gsea_one(clin):
        grouping = _clin_grouping(data, project, clin, msig_features, sig_features)
        if not grouping:
            return None
        if isinstance(grouping, tuple):
            grouping, _ = grouping
        _, hi, lo = _pick_treatment_groups(grouping)
        if hi is None or lo is None:
            return None
        hi_mask = np.array([p in hi for p in all_pat], dtype=bool)
        lo_mask = np.array([p in lo for p in all_pat], dtype=bool)
        nh = int(hi_mask.sum())
        nl = int(lo_mask.sum())
        if nh < 5 or nl < 5:
            return None
        # vectorized Welch t across all genes at once
        h = G[:, hi_mask]
        l = G[:, lo_mask]
        h_mean = np.nanmean(h, axis=1)
        l_mean = np.nanmean(l, axis=1)
        h_var = np.nanvar(h, axis=1, ddof=1)
        l_var = np.nanvar(l, axis=1, ddof=1)
        # Welch SE must use the per-gene effective sample sizes (nanvar skips
        # missing values), not the raw group sizes — otherwise genes with many
        # missing patients get an under-estimated SE and an inflated |t|
        nh_eff = np.sum(~np.isnan(h), axis=1).astype(float)
        nl_eff = np.sum(~np.isnan(l), axis=1).astype(float)
        denom = np.sqrt(np.divide(h_var, nh_eff, out=np.full_like(h_var, np.nan), where=nh_eff > 0) +
                        np.divide(l_var, nl_eff, out=np.full_like(l_var, np.nan), where=nl_eff > 0))
        with np.errstate(divide='ignore', invalid='ignore'):
            t = (h_mean - l_mean) / denom
        ok = np.isfinite(t) & np.isfinite(denom) & (denom > 0)
        rnk = [(gnames[i], float(t[i])) for i in np.where(ok)[0]]
        rnk.sort(key=lambda x: -x[1])
        if len(rnk) < 50:
            return None
        try:
            results = _gsea_prerank(dict(rnk), gs, n_perm=permutation_num, names=gs_names)
        except Exception:
            return None
        sets = [{
            'id': r['term'], 'db': r['term'].split(':')[0],
            'name': r.get('name') or r['term'],
            'nes': r['nes'], 'p': r.get('p'), 'fdr': r['fdr'], 'es': r['es'],
            'size': r['size'], 'lead': r['leading'],
            'curve': r.get('curve'), 'hits': r.get('hits'),
            'rank_metric': r.get('rank_metric'),
        } for r in results]
        sets.sort(key=lambda s: (s['fdr'] if s['fdr'] is not None else 1.0))
        return {'clin': clin, 'n_high': nh, 'n_low': nl,
                'dbs': [GSEA_DB_NAMES.get(d, d) for d in dbs],
                'sets': sets[:200]}

    workers = min(4, len(clins))
    out = []
    if workers <= 1:
        for clin in clins:
            r = gsea_one(clin)
            if r:
                out.append(r)
    else:
        with ThreadPoolExecutor(max_workers=workers) as ex:
            for r in ex.map(gsea_one, clins):
                if r:
                    out.append(r)
    return out


# ────────────────────────────────────────────────────────────
# GSEA (gene-set enrichment, omics × clin)
# ────────────────────────────────────────────────────────────
# Demographic / physiology covariates that carry no disease meaning are
# excluded from the clinical-driver GSEA (driver B).
_GSEA_CLIN_SKIP = ('age', 'gender', 'sex', 'race', 'ethnicity', 'bmi', 'weight',
                   'height', 'smok', 'alcohol', 'family history', 'menopaus',
                   'karnofsky', 'ecog',
                   # dataset-intrinsic attributes (not clinical variables):
                   # data source / technology / sample prep / donor / batch
                   # would produce meaningless one-vs-rest contrasts
                   'dataset', 'technology', 'sample_prep', 'donor', 'source',
                   'barcode', 'orig.ident', 'batch', 'slide')


@heavy
def gsea_contrasts(project, omics='Expr', min_n=5, max_levels=8):
    """All selectable (clin, groupA, groupB) contrasts for GSEA on this dataset.

    Categorical variables are triaged semantically: negative / reference
    states (neg, WT, normal, not X) and indeterminate / reporting states
    (equivocal, unknown, 'value reported') never lead a contrast. A single
    positive class with a negative counterpart yields the clean pairwise
    'pos vs neg' (intermediate samples excluded from both groups); several
    positive classes (PAM50-like) yield one-vs-rest per positive class.
    Continuous / numeric-score variables contribute their single High vs Low
    median split; variables with more than max_levels categories fall back to
    the largest positive category vs the rest (legacy behaviour). Counts are
    expression-matrix columns (what GSEA actually ranks): the shared
    expression_matrix (bulk expr BLOBs or scRNA/spatial gene_stats) is
    patient-keyed, so one patient = one ranked column.
    Returns [{clin, group_a, group_b, n_a, n_b}] sorted by (clin, n desc)."""
    import numpy as np  # noqa: F401
    from collections import Counter
    if omics != 'Expr':
        return []
    try:
        hub, path = _db_path(project)
        if not path:
            return []
        base, _ = _split_id(project)
        data = OCEAData(db_dir=os.path.dirname(path))
        # OCEAData resolves projects by sqlite file name — use the base id so a
        # '__hub' suffix cannot open a non-existent '<base>__hub.sqlite'
        # (mirrors run_ocea). Same matrix the running GSEA ranks.
        mat = data.expression_matrix(base)
        if not mat:
            return []
        from ocea.data import patient_of  # noqa: F401
        # expression-matrix column ids (patients; multi-sample patients
        # collapse to one column — identical to the GSEA ranking matrix)
        sam_pat = sorted({p for vals in mat.values() for p in vals})
        clins = data.clinical_features(base) or []
        sig_features = data.sigscore_features(base)
        msig_features = data.blob_features(base, 'msigdb')
    except Exception:
        return []
    out = []
    for clin in clins:
        cl = clin.lower()
        if any(k in cl for k in _GSEA_CLIN_SKIP):
            continue
        try:
            # use the base id (see matrix above): a '__hub'-suffixed id would
            # make OCEAData OPEN '<base>__hub.sqlite' and silently kill the
            # clinical grouping
            grouping = _clin_grouping(data, base, clin, msig_features, sig_features)
        except Exception:
            grouping = None
        if not grouping:
            continue
        if isinstance(grouping, tuple):
            grouping, _ = grouping
        cnt = Counter(g for s in sam_pat for g in [grouping.get(s)] if g is not None)
        levels = sorted(cnt)
        if len(levels) < 2:
            continue
        # numeric median split / therapy response: single High vs Low
        if set(levels) <= {'High', 'Low'}:
            if cnt['High'] >= min_n and cnt['Low'] >= min_n:
                out.append({'clin': clin, 'group_a': 'High', 'group_b': 'Low',
                            'n_a': cnt['High'], 'n_b': cnt['Low']})
            continue
        # numeric-encoded categorical levels (Gleason 6-10, IHC score 0-3,
        # tumour number 1-3, ...): a median High/Low split is far more
        # meaningful than N one-vs-rest options for an ordered scale. Non
        # numeric levels (unk, 'testing performed', ...) are ignored.
        num_levels = [k for k in levels if _to_float(k) is not None]
        if len(num_levels) >= 3 and len(num_levels) >= len(levels) / 2:
            try:
                raw = data.clinical_values(base, _canonical_clin(clin)) or {}
                vals = {p: f for p, v in raw.items() if (f := _to_float(v)) is not None}
                if len(vals) >= 10:
                    g2 = classify_continuous(vals)
                    if g2:
                        cnt2 = Counter(g for s in sam_pat for g in [g2.get(s)] if g is not None)
                        if cnt2['High'] >= min_n and cnt2['Low'] >= min_n:
                            out.append({'clin': clin, 'group_a': 'High', 'group_b': 'Low',
                                        'n_a': cnt2['High'], 'n_b': cnt2['Low']})
                            continue
            except Exception:
                pass
        if len(levels) <= max_levels:
            # semantic triage of the levels: negative / reference states and
            # indeterminate / reporting states (equivocal, unknown, 'value
            # reported', ...) never lead a contrast — they are not biology.
            neg_lv = [k for k in levels if _is_negative_cat(k)]
            mid_lv = [k for k in levels if _is_mid_cat(k)]
            # only positive classes with enough samples can lead a contrast
            pos_lv = [k for k in levels if k not in neg_lv and k not in mid_lv
                      and cnt[k] >= min_n]
            if not pos_lv:
                # only negative / indeterminate states — nothing meaningful
                continue
            if len(pos_lv) == 1 and neg_lv:
                # one clear positive class vs its negative counterpart, e.g.
                # ER status 'pos vs neg' (equivocal / unknown samples are
                # excluded — they sit in neither group)
                pos = pos_lv[0]
                neg = max(neg_lv, key=lambda k: cnt[k])
                na, nb = cnt[pos], cnt[neg]
                if na >= min_n and nb >= min_n:
                    out.append({'clin': clin, 'group_a': pos, 'group_b': neg,
                                'n_a': na, 'n_b': nb})
            elif len(pos_lv) == 2 and not neg_lv:
                # binary positive-only variable (alive/deceased,
                # primary/recurrent): a single contrast with the larger group
                # first — the two reversed one-vs-rest options add noise
                a, b = sorted(pos_lv, key=lambda k: -cnt[k])
                na, nb = cnt[a], cnt[b]
                if na >= min_n and nb >= min_n:
                    out.append({'clin': clin, 'group_a': a, 'group_b': b,
                                'n_a': na, 'n_b': nb})
            else:
                # several positive classes (PAM50-like subtypes): one-vs-rest
                # per positive class; negative / indeterminate levels count
                # into "the rest" but never lead a contrast themselves
                total = sum(cnt.values())
                for a in pos_lv:
                    na = cnt[a]
                    nb = total - na
                    if na < min_n or nb < min_n:
                        continue
                    out.append({'clin': clin, 'group_a': a, 'group_b': f'not {a}',
                                'n_a': na, 'n_b': nb})
        else:
            # too many levels for one-vs-rest listing: largest positive vs rest
            hi_k, hi, lo = _pick_treatment_groups(grouping)
            if hi is None or lo is None:
                continue
            n_hi = cnt.get(hi_k, 0)
            n_lo = sum(v for k, v in cnt.items() if k != hi_k)
            if n_hi >= min_n and n_lo >= min_n:
                out.append({'clin': clin, 'group_a': hi_k, 'group_b': f'not {hi_k}',
                            'n_a': n_hi, 'n_b': n_lo})
    out.sort(key=lambda c: (c['clin'], -(c['n_a'] + c['n_b'])))
    return out


def _expression_matrix(data, project):
    """Full gene × sample expression matrix {symbol: np.array(float)} plus the
    ordered sample list. Batch sqlite read (~0.1s for 20k genes). Applies the
    same scale / log2(x+1) rules as OCEAData.expression()."""
    import sqlite3
    import numpy as np
    from ocea.data import is_normal_sample, MISSING32
    _, path = _db_path(project)
    if not path:
        return None, []
    con = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    try:
        sams_all = [r[0] for r in con.execute('SELECT sample FROM expr_samples ORDER BY idx').fetchall()]
        rows = con.execute('SELECT symbol, vals FROM expr').fetchall()
    except sqlite3.OperationalError:
        con.close()
        return None, []
    con.close()
    if not rows or not sams_all:
        return None, []
    # GDC normal aliquots excluded — same rule as every clinical analysis
    # (a normal sample is not a tumor cohort member; the embedding/GSEA
    # matrix must not mix them in)
    keep_mask = np.array([not is_normal_sample(s) for s in sams_all], dtype=bool)
    sams = [s for s, k in zip(sams_all, keep_mask) if k]
    n_s_all = len(sams_all)
    from ocea.data import _needs_log2
    needs_log2 = _needs_log2(os.path.dirname(path), project)
    n_s = len(sams)
    missing_scaled = MISSING32 / 1000.0   # -2147483.648 (sentinel after /1000)
    mat = {}
    for sym, blob in rows:
        arr = np.frombuffer(blob, dtype='<i4').astype(np.float64) / 1000.0
        if arr.size != n_s_all:
            continue              # desync guard against the FULL sample list
        arr = arr[keep_mask]
        # missing sentinel -> NaN (not a real value): the old code left
        # -2147483.648 in the matrix, which would dominate the PCA variance
        arr = np.where(arr == missing_scaled, np.nan, arr)
        if needs_log2:
            arr = np.log2(arr + 1.0)
        mat[sym] = arr
    return mat, sams


# ────────────────────────────────────────────────────────────
# 3D sample embedding (PCA / UMAP)
# ────────────────────────────────────────────────────────────
_EMB_CACHE = {}              # key -> (created_at, result); result excludes clin
_EMB_LOCKS = {}              # key -> per-key Lock (one computation per key)
_EMB_META_LOCK = threading.Lock()
_EMB_SEM = threading.Semaphore(2)   # at most 2 concurrent computations
_EMB_TTL = 30 * 60           # seconds without access -> dropped

# Parameter version of the embedding pipeline. Precomputed rows in
# Dataset_aggregated/embedding_index.sqlite (build_embeddings.py) carry this
# JSON as their key — bumping any value here invalidates every stored row and
# forces a rebuild (missing entries fall back to live computation).
_EMB_PARAMS = {'max_genes': 2000, 'pca_dims': 50, 'n_epochs': 200}
_EMB_DB = str(EMBEDDING_DB_PATH)


def _embedding_params_key():
    import json
    return json.dumps(_EMB_PARAMS, sort_keys=True)


def _embedding_from_db(key):
    """Precomputed embedding row (build_embeddings.py) -> base result, or None
    when no usable row exists. Only NON-subsampled rows are accepted — the
    offline build keeps every sample (no subsampling), so a subsampled legacy
    row would silently drop points. Current-params rows win; any other
    full-sample legacy row is equivalent. Read-only, sub-millisecond."""
    import json
    import sqlite3
    try:
        con = sqlite3.connect(f'file:{_EMB_DB}?mode=ro', uri=True)
        try:
            rows = con.execute(
                'SELECT params, n_genes, n_samples, subsampled, explained_var, points'
                ' FROM embeddings WHERE project=? AND omics=? AND method=?',
                (key[0], key[1], key[2])).fetchall()
        finally:
            con.close()
    except Exception:
        return None
    if not rows:
        return None
    cur = _embedding_params_key()
    row = next((r for r in rows if r[0] == cur and not r[3]), None)
    if row is None:
        # any other full-sample legacy row is equivalent to a fresh build
        row = next((r for r in rows if not r[3]), None)
    if row is None:
        return None
    return {
        'method': key[2],
        'n_genes': row[1], 'n_samples': row[2],
        'subsampled': bool(row[3]),
        'explained_var': json.loads(row[4]) if row[4] else None,
        'points': json.loads(row[5]),
    }


def _embedding_evict(now):
    stale = [k for k, (ts, _) in _EMB_CACHE.items() if now - ts > _EMB_TTL]
    for k in stale:
        del _EMB_CACHE[k]
    for k in list(_EMB_LOCKS):
        if k not in _EMB_CACHE:
            del _EMB_LOCKS[k]


def _compute_embedding(project, omics, method, max_genes=2000):
    """3D sample embedding (PCA / UMAP) of the expression matrix. Genes are
    reduced to the top-`max_genes` most variable. Every sample is kept — the
    embedding is precomputed offline (build_embeddings.py) and served from
    disk, so subsampling to protect request latency is unnecessary. Expr omics
    only (probe layers need probe->gene mapping). Returns the base result
    (no clinical labels)."""
    import numpy as np
    if omics != 'Expr':
        return None
    hub, path = _db_path(project)
    if not path:
        return None
    data = OCEAData(db_dir=os.path.dirname(path))
    mat, sams = _expression_matrix(data, project)
    if not mat or not sams:
        return None
    gnames = list(mat.keys())
    G = np.stack([mat[g] for g in gnames], axis=0).astype(np.float32)
    # 3D PCA needs >=3 samples (n_components=3); tiny cohorts have no
    # meaningful embedding — fail cleanly instead of a sklearn ValueError
    if G.shape[1] < 3 or len(gnames) < 3:
        return None
    # top-variance genes (standard practice: global structure is captured by
    # the most variable features; keeps PCA/UMAP fast and stable)
    var = np.nanvar(G, axis=1)
    top = np.argsort(var)[-max_genes:]
    G = G[top].copy()
    # impute missing values with the per-gene mean; genes that are NaN
    # everywhere (no valid value at all) collapse to 0 — PCA/UMAP cannot take
    # NaN, and a fully-missing gene contributes no signal anyway
    idx = np.where(np.isnan(G))
    if idx[0].size:
        gmean = np.nanmean(G, axis=1, keepdims=True)
        G[idx] = np.take(gmean, idx[0])
    G = np.nan_to_num(G, nan=0.0)
    # no subsampling: precomputed offline, every sample is shown
    subsampled = False
    # z-score every gene (PCA convention; UMAP is invariant-ish but benefits)
    mu = G.mean(axis=1, keepdims=True)
    sd = G.std(axis=1, keepdims=True)
    sd[sd < 1e-9] = 1.0
    G = (G - mu) / sd
    if method == 'umap':
        try:
            import umap
        except Exception:
            return None
        from sklearn.decomposition import PCA
        # pre-reduce to 50 PCs before UMAP: the kNN search in 2000 raw dims is
        # the bottleneck (benchmarked: 17.5s -> 2.1s on 1214 samples), and 50
        # smooth dims usually give a cleaner layout — standard practice.
        # Tiny cohorts (< 50 samples) cap the component count at n-1.
        n_pca = min(50, G.shape[1] - 1)
        p50 = PCA(n_components=n_pca, svd_solver='randomized', random_state=42)
        X50 = p50.fit_transform(G.T)
        # n_epochs 500->200 halves the optimisation cost with negligible
        # layout change for an exploratory scatter. No random_state: UMAP then
        # parallelises kNN across all cores (~8x faster); the layout is stable
        # enough across runs for an exploratory scatter. Tiny cohorts (< 16
        # samples) fall back to a random initialisation (the default spectral
        # init requires k < N and crashes on 2-5 sample datasets).
        n_s = G.shape[1]
        umap_kw = dict(n_components=3, n_neighbors=min(15, max(2, n_s - 1)),
                       min_dist=0.1, n_epochs=200)
        if n_s <= 20:
            umap_kw['init'] = 'random'
        emb = umap.UMAP(**umap_kw).fit_transform(X50)
        explained = None
    else:
        from sklearn.decomposition import PCA
        p = PCA(n_components=3, svd_solver='randomized', random_state=42)
        emb = p.fit_transform(G.T)
        explained = [float(v) for v in p.explained_variance_ratio_]
    emb = np.nan_to_num(np.asarray(emb, dtype=np.float64), nan=0.0)
    return {
        'method': method, 'n_genes': int(G.shape[0]),
        'n_samples': int(G.shape[1]), 'subsampled': subsampled,
        'explained_var': explained,
        'points': [{'sample': s, 'x': float(emb[i, 0]), 'y': float(emb[i, 1]),
                    'z': float(emb[i, 2])} for i, s in enumerate(sams)],
    }


def embedding(project, omics='Expr', method='pca', clin=None,
              max_genes=2000):
    """3D sample embedding with a process-lifetime TTL cache. The embedding
    itself never depends on `clin` (colouring is a frontend concern), so
    switching clinical variables never recomputes — only the clinical labels
    are re-attached per request. Returns {method, n_genes, n_samples,
    subsampled, explained_var, points:[{sample,x,y,z}], clin?} or None."""
    import time
    key = (project, omics, method)
    now = time.time()
    with _EMB_META_LOCK:
        _embedding_evict(now)
        entry = _EMB_CACHE.get(key)
        if entry is not None:
            entry[1]['cached_at'] = now
            base = entry[1]
        else:
            base = None
    if base is None:
        with _EMB_LOCKS.setdefault(key, threading.Lock()):
            with _EMB_META_LOCK:
                entry = _EMB_CACHE.get(key)
                if entry is not None:
                    entry[1]['cached_at'] = now
                    base = entry[1]
            if base is None:
                # precomputed row first (build_embeddings.py) — no live compute
                base = _embedding_from_db(key)
            if base is None:
                with _EMB_SEM:
                    base = _compute_embedding(project, omics, method,
                                              max_genes)
                if base is not None:
                    with _EMB_META_LOCK:
                        _EMB_CACHE[key] = (time.time(), base)
    if base is None:
        return None
    if not clin:
        return base
    # resolve the dataset ONCE and validate the requested clinical variable
    # against its catalog BEFORE labelling — an unknown variable must surface
    # as a clear error (the router turns ValueError into HTTP 400) instead of
    # a silently all-grey embedding. Where-possible failures (project gone,
    # catalog unreadable) still fall back to the unlabelled embedding.
    try:
        hub, path = _db_path(project)
        if not path:
            return base
        data = OCEAData(db_dir=os.path.dirname(path))
        base_id, _ = _split_id(project)
        cc = _canonical_clin(clin)
        feat = _CLIN_FEAT_MAP.get(cc, cc)
        known = {str(f).lower() for f in (data.clinical_features(base_id) or [])}
        known |= {str(f).lower() for f in (data.sigscore_features(base_id) or [])}
        known |= {str(f).lower() for f in (data.blob_features(base_id, 'msigdb') or [])}
    except Exception:
        return base
    if str(feat).lower() not in known:
        raise ValueError(f"unknown clinical variable for project {project}: {clin}")
    # attach clinical labels per sample (label never invalidates the embedding)
    try:
        out = dict(base)
        pts = [dict(p) for p in base['points']]
        # use the base id — a '__hub' suffix only disambiguates the db
        # DIRECTORY, but OCEAData resolves projects by sqlite FILE name, so
        # the raw id would OPEN a phantom '<base>__hub.sqlite' and silently
        # drop every clinical value (mirrors run_ocea / gsea_contrasts)
        vals = data.clinical_values(base_id, feat) or {}
        # continuous variables (TMB, age, purity, ...) carry one unique value
        # per sample, which would paint every dot a different colour and leave
        # the rest grey — split them at the median into High/Low instead, the
        # same convention every other analysis tab uses for continuous features
        if vals and is_numeric_field(list(vals.values())):
            groups = classify_continuous(vals)
            for pt in pts:
                p = pt['sample'] if SAMPLE_IS_PATIENT else patient_of(pt['sample'])
                g = groups.get(p)
                pt['clin'] = None if g is None else str(g)
        else:
            for pt in pts:
                p = pt['sample'] if SAMPLE_IS_PATIENT else patient_of(pt['sample'])
                v = vals.get(p)
                pt['clin'] = None if v is None else str(v)
        out['points'] = pts
        out['clin'] = clin
        return out
    except Exception:
        return base


def _gsea_build(ranked, gene_sets, names=None):
    """Prepare the fixed ranking and per-set hit masks once (Subramanian 2005
    weighted-KS prerank). Returns a prep dict consumed by _gsea_null_batch
    (permutation null) and _gsea_results (finalize); None if unusable.
    `names` maps each gene-set term to a human-readable pathway name (falls
    back to the term itself)."""
    import numpy as np
    genes = list(ranked.keys())
    if len(genes) < 100:
        return None
    scores = np.array([ranked[g] for g in genes], dtype=np.float64)
    order = np.argsort(-scores)
    genes_s = [genes[i] for i in order]
    # Hit masks are indexed by ORIGINAL gene order (idx_of over `genes`, not
    # `genes_s`): es_for() then re-orders them by `cols` (order for the observed
    # ES, a random permutation of order for the null). Indexing by genes_s here
    # double-permutes the mask (M[:, order] would map each hit to a wrong rank)
    # and silently corrupts every ES/NES/p/FDR of the salami-sliced GSEA.
    idx_of = {g: i for i, g in enumerate(genes)}
    n = len(genes_s)
    terms, masks, sizes, names_l = [], [], [], []
    for term, members in gene_sets.items():
        hit = np.array([idx_of[g] for g in members if g in idx_of], dtype=np.int64)
        if len(hit) < 3:
            continue
        m = np.zeros(n, dtype=np.float32)
        m[hit] = 1.0
        terms.append(term)
        masks.append(m)
        sizes.append(len(hit))
        names_l.append((names or {}).get(term) or term)
    if not terms:
        return None
    M = np.stack(masks)                    # n_sets x n
    nr_all = n - np.array(sizes)           # non-hit count per set
    sv_sorted = scores[order]              # fixed sorted scores (never permuted)
    pwr_sorted = np.abs(sv_sorted)         # fixed per-gene weight (was recomputed per permutation)

    def es_for(cols, sv, sel=None):
        pwr = pwr_sorted
        Ms = M[sel] if sel is not None else M  # n_sel x n
        mord = Ms[:, cols]                 # set positions along the ranking
        hit_w = mord * pwr
        tot = hit_w.sum(axis=1)
        nrs = nr_all[sel] if sel is not None else nr_all
        rs = np.where(mord > 0, hit_w / np.maximum(tot[:, None], 1e-12),
                      -1.0 / np.maximum(nrs, 1)[:, None])
        run = np.cumsum(rs, axis=1)
        pos = run.max(axis=1)
        neg = run.min(axis=1)
        return np.where(np.abs(pos) > np.abs(neg), pos, neg)

    es_obs = es_for(order, sv_sorted)
    return {'M': M, 'order': order, 'scores': scores, 'genes_s': genes_s,
            'terms': terms, 'sizes': sizes, 'nr_all': nr_all, 'n': n,
            'es_obs': es_obs, 'sv_sorted': sv_sorted, 'es_for': es_for,
            'names': names_l}


def _gsea_null_batch(prep, n_perm, rng, sel=None):
    """Run n_perm gene-set permutations; returns an (n_perm x n_sel) matrix of
    null enrichment scores (random per-set positions along the FIXED ranking,
    i.e. gene -> score links broken). `sel` restricts the work to the given set
    indices — later refinement stages only re-permute candidate gene sets."""
    import numpy as np
    es_for = prep['es_for']
    if sel is None:
        sel = np.arange(len(prep['terms']))
    null = np.empty((n_perm, len(sel)), dtype=np.float32)
    for k in range(n_perm):
        null[k] = es_for(rng.permutation(prep['order']), prep['sv_sorted'], sel)
    return null


def _gsea_norm_p(prep, null, counts=None):
    """Two-sided permutation P per gene set, honouring per-set effective
    permutation counts (sets refined later use more of the null rows)."""
    import numpy as np
    es_obs = prep['es_obs']
    n_sets = len(prep['terms'])
    n_perm_total = null.shape[0]
    perm_p = np.empty(n_sets, dtype=np.float64)
    for i in range(n_sets):
        n_p = counts[i] if counts is not None else n_perm_total
        col = null[:n_p, i]
        perm_p[i] = (1 + (np.abs(col) >= abs(es_obs[i])).sum()) / (n_p + 1)
    return perm_p


def _gsea_results(prep, null, counts=None, curve_points=200):
    """NES / FDR / leading edge from the observed ES and the (cumulative) null.
    The null may grow between calls, so results refine as more permutations are
    accumulated (salami-sliced GSEA)."""
    import numpy as np
    es_obs = prep['es_obs']
    terms = prep['terms']
    sizes = prep['sizes']
    n = prep['n']
    genes_s = prep['genes_s']
    n_perm = null.shape[0]
    null_abs_mean = np.empty(len(terms), dtype=np.float64)
    for i in range(len(terms)):
        n_p = counts[i] if counts is not None else n_perm
        null_abs_mean[i] = np.abs(null[:n_p, i]).mean()
    nes = es_obs / np.maximum(null_abs_mean, 1e-12)
    # two-sided permutation P + BH-FDR
    perm_p = _gsea_norm_p(prep, null, counts)
    from ocea.stats import bh_adjust
    fdr = np.array(bh_adjust(list(perm_p)), dtype=np.float64)
    # leading-edge genes (rank before the ES peak)
    scores_sorted = prep['scores'][prep['order']]
    pwr_sorted = np.abs(scores_sorted) ** 1.0
    M = prep['M']
    out = []
    for i in range(len(terms)):
        direction = 'up' if es_obs[i] > 0 else 'down'
        mord = M[i][prep['order']].astype(bool)
        hit_w = pwr_sorted * mord
        tot = hit_w.sum()
        rs = np.cumsum(np.where(mord, hit_w / max(tot, 1e-12), -1.0 / max(n - sizes[i], 1)))
        peak = int(rs.argmax()) if es_obs[i] > 0 else int(rs.argmin())
        leading = [genes_s[j] for j in range(peak + 1) if mord[j]][:20]
        res = {'term': terms[i], 'name': prep['names'][i], 'size': int(sizes[i]),
               'es': round(float(es_obs[i]), 5),
               'nes': round(float(nes[i]), 4),
               'p': round(float(perm_p[i]), 6),
               'fdr': round(float(fdr[i]), 6),
               'direction': direction,
               'leading': leading}
        # running-sum curve, downsampled — attached to the top-NES sets so the
        # frontend classic-GSEA panel can draw it for every visible bar
        step = max(1, n // curve_points)
        xs = [round(float(j) / n, 4) for j in range(0, n, step)]
        ys = [round(float(rs[j]), 5) for j in range(0, n, step)]
        res['curve'] = [[x, y] for x, y in zip(xs, ys)]
        # fgsea-style panel extras: hit-gene positions along the ranking and
        # the per-gene rank metric (both normalized to 0..1 on the x axis)
        res['hits'] = [round(float(j) / n, 4) for j in np.where(mord)[0]]
        res['rank_metric'] = [[round(float(j) / n, 4),
                               round(float(scores_sorted[j]), 5)]
                              for j in range(0, n, step)]
        out.append(res)
    out.sort(key=lambda r: -r['nes'])
    # keep the running-sum panel data (curve / hits / rank_metric) for the top
    # |NES| sets of BOTH directions: negative-NES sets sit at the tail of the
    # NES-descending order and would otherwise lose their curves entirely, so
    # the frontend bar plot (top-N positives + top-N negatives) always has a
    # running-ES panel to draw
    keep = set(range(min(60, len(out)))) | {len(out) - 1 - i for i in range(min(60, len(out)))}
    for i, r in enumerate(out):
        if i not in keep:
            r.pop('curve', None)
            r.pop('hits', None)
            r.pop('rank_metric', None)
    return out


def _gsea_prerank(ranked, gene_sets, n_perm=300, curve_points=200, names=None):
    """Classic prerank GSEA (Subramanian 2005) — one-shot wrapper over the
    incremental pieces (_gsea_build / _gsea_null_batch / _gsea_results)."""
    import numpy as np
    prep = _gsea_build(ranked, gene_sets, names=names)
    if prep is None:
        return []
    rng = np.random.default_rng(42)
    null = _gsea_null_batch(prep, n_perm, rng)
    return _gsea_results(prep, null, curve_points=curve_points)


# ────────────────────────────────────────────────────────────
# Incremental GSEA sessions — salami-sliced permutations driven by client
# polls. The first call builds the session and computes a quick 10-permutation
# pass (~2 s); each later poll appends 20 more permutations until the target is
# reached. FDRs refine as the null grows; the results interface is never
# blocked waiting for a full permutation run.
# ────────────────────────────────────────────────────────────
import threading as _gsea_threading

# Salami-sliced checkpoints: 10/50 permutations over ALL KEGG gene sets, then
# 100 permutations over norm-P<0.25 candidates, then 500 over norm-P<0.10 sets.
# Only the surviving candidate sets pay for the deep-permutation step.
_GSEA_CHECKPOINTS = (10, 50, 100, 500)
_GSEA_CAND_P = 0.25   # norm-P gate for the 100-perm refinement stage
_GSEA_SIG_P = 0.10    # norm-P gate for the final 500-perm stage (covers the grey zone)
_GSEA_SESSION_TTL = 30 * 60  # seconds without activity -> dropped


class _GseaSession:
    __slots__ = ('key', 'prep', 'null', 'perm_done', 'stage', 'counts', 'norm_p',
                 'rng', 'n_high', 'n_low', 'dbs', 'last_tick', 'group_a', 'group_b')

    def __init__(self, key, prep, rng, n_high, n_low, dbs, group_a=None, group_b=None):
        import numpy as np
        self.key = key
        self.prep = prep
        self.null = np.full((_GSEA_CHECKPOINTS[-1], len(prep['terms'])), np.nan, dtype=np.float32)
        self.perm_done = 0
        self.stage = 0                       # next checkpoint index into _GSEA_CHECKPOINTS
        self.counts = np.zeros(len(prep['terms']), dtype=np.int32)
        self.norm_p = np.ones(len(prep['terms']), dtype=np.float64)
        self.rng = rng
        self.n_high = n_high
        self.n_low = n_low
        self.dbs = dbs
        self.last_tick = 0.0
        self.group_a = group_a
        self.group_b = group_b


_gsea_sessions = {}
_gsea_lock = _gsea_threading.Lock()


def _gsea_session_build(project, omics, clin, group_a=None, group_b=None,
                        target=None):
    """Get or create the incremental session for one (project, omics, clin)
    contrast. group_a/group_b pin the two clinical levels compared (High vs Low
    when omitted — legacy automatic selection). `target` pins the requested
    permutation depth so a new depth can never reuse a shallower session.
    Creation is slow (expression matrix + ranking) and happens once; it runs
    outside the lock so concurrent polls do not serialize on it."""
    import sqlite3
    import time
    import numpy as np
    from collections import Counter
    key = (project, omics, clin, group_a, group_b, target)
    now = time.time()
    with _gsea_lock:
        stale = [k for k, s in _gsea_sessions.items() if now - s.last_tick > _GSEA_SESSION_TTL]
        for k in stale:
            del _gsea_sessions[k]
        s = _gsea_sessions.get(key)
        if s is not None:
            s.last_tick = now
            return s
    try:
        hub, path = _db_path(project)
        if not path:
            return None
        base, _ = _split_id(project)
        data = OCEAData(db_dir=os.path.dirname(path))
        # use base id (see gsea_contrasts) — '__hub'-suffixed ids would open an
        # empty '<base>__hub.sqlite' and silently return {}
        mat = data.expression_matrix(base)
        if not mat:
            return None
        gs = {}
        gs_names = {}
        con = sqlite3.connect(f'file:{GENE_ANNO}?mode=ro', uri=True)
        for pid, sym, pname in con.execute(
                "SELECT pathway_id, symbol, pathway_name FROM pathway WHERE db='kegg'"):
            term = f'kegg:{pid}'
            gs.setdefault(term, set()).add(sym)
            gs_names.setdefault(term, pname or term)
        con.close()
        gs = {k: sorted(v) for k, v in gs.items() if 5 <= len(v) <= 500}
        if not gs:
            return None
        sig_features = data.sigscore_features(base)
        msig_features = data.blob_features(base, 'msigdb')
        grouping = _clin_grouping(data, base, clin, msig_features, sig_features)
        if not grouping:
            return None
        if isinstance(grouping, tuple):
            grouping, _ = grouping
        if group_a is not None and group_b is not None:
            if group_b == f'not {group_a}':
                # one-vs-rest contrast: group B is everything that is not A
                hi = {p for p, g in grouping.items() if g == group_a}
                lo = {p for p, g in grouping.items() if g != group_a}
            else:
                # explicit pair of named levels
                hi = {p for p, g in grouping.items() if g == group_a}
                lo = {p for p, g in grouping.items() if g == group_b}
        else:
            _, hi, lo = _pick_treatment_groups(grouping)
        if hi is None or lo is None:
            return None
        from ocea.data import patient_of  # noqa: F401
        # expression-matrix column ids (patients; multi-sample patients
        # collapse to one column — identical to the GSEA ranking matrix)
        sam_pat = sorted({p for vals in mat.values() for p in vals})
        hi_mask = np.array([p in hi for p in sam_pat], dtype=bool)
        lo_mask = np.array([p in lo for p in sam_pat], dtype=bool)
        nh = int(hi_mask.sum())
        nl = int(lo_mask.sum())
        if nh < 5 or nl < 5:
            return None
        gnames = list(mat.keys())
        pat_idx = {p: i for i, p in enumerate(sam_pat)}
        G = np.full((len(gnames), len(sam_pat)), np.nan, dtype=np.float32)
        # vectorized scatter (fromiter per gene) — ~2x faster than the nested
        # assignment loop and produces an identical matrix
        for i, g in enumerate(gnames):
            d = mat[g]
            if not d:
                continue
            idx = np.fromiter((pat_idx[p] for p in d), dtype=np.int64, count=len(d))
            vals = np.fromiter(d.values(), dtype=np.float32, count=len(d))
            G[i, idx] = vals
        h = G[:, hi_mask]
        l = G[:, lo_mask]
        h_mean = np.nanmean(h, axis=1)
        l_mean = np.nanmean(l, axis=1)
        h_var = np.nanvar(h, axis=1, ddof=1)
        l_var = np.nanvar(l, axis=1, ddof=1)
        # Welch SE must use the per-gene effective sample sizes (nanvar skips
        # missing values), not the raw group sizes — otherwise genes with many
        # missing patients get an under-estimated SE and an inflated |t|
        nh_eff = np.sum(~np.isnan(h), axis=1).astype(float)
        nl_eff = np.sum(~np.isnan(l), axis=1).astype(float)
        denom = np.sqrt(np.divide(h_var, nh_eff, out=np.full_like(h_var, np.nan), where=nh_eff > 0) +
                        np.divide(l_var, nl_eff, out=np.full_like(l_var, np.nan), where=nl_eff > 0))
        with np.errstate(divide='ignore', invalid='ignore'):
            t = (h_mean - l_mean) / denom
        ok = np.isfinite(t) & np.isfinite(denom) & (denom > 0)
        rnk = [(gnames[i], float(t[i])) for i in np.where(ok)[0]]
        rnk.sort(key=lambda x: -x[1])
        if len(rnk) < 50:
            return None
        prep = _gsea_build(dict(rnk), gs, names=gs_names)
        if prep is None:
            return None
        # deterministic seed: Python's hash() is salted per process, so the
        # permutations would differ across restarts; derive the seed from the
        # key itself so every rerun of the same contrast is reproducible
        import hashlib
        seed = 42 + int(hashlib.md5(str(key).encode('utf-8')).hexdigest()[:8], 16) % 100000
        rng = np.random.default_rng(seed)
        sess = _GseaSession(key, prep, rng, nh, nl, [GSEA_DB_NAMES['kegg']],
                            group_a, group_b)
        with _gsea_lock:
            _gsea_sessions[key] = sess
        return sess
    except Exception:
        return None


def _gsea_target_cap(target, max_perm=_GSEA_CHECKPOINTS[-1]):
    """Effective permutation limit for a requested `target`: snapped UP to the
    next checkpoint boundary (keeps the fixed 500-row null array sliceable)
    and clamped at the final checkpoint. None -> the real maximum."""
    if target is None:
        return max_perm
    eff = int(target)
    for cp in _GSEA_CHECKPOINTS:
        if cp >= eff:
            return cp
    return max_perm


@heavy
def gsea_tick(project, omics, clin, target=None, group_a=None, group_b=None):
    """One client poll advances the salami-sliced GSEA to the next checkpoint:
    10 -> 50 -> 100 -> 500 permutations. The first 10/50 runs cover ALL KEGG
    gene sets (~3 s / ~10 s); the 100-permutation stage is restricted to gene
    sets with norm P < 0.25, and the final 500-permutation stage to norm
    P < 0.05 sets only — so the deep permutation cost is paid by a handful of
    candidate sets, not the whole library. `target` limits how deep the
    checkpoints may go (snapped up to the next boundary); responses report the
    effective `perm_target` against it. Returns a snapshot
    {status: running|done, perm_done, perm_target, entry}."""
    import time
    import numpy as np
    sess = _gsea_session_build(project, omics, clin, group_a, group_b, target)
    if sess is None:
        return {'status': 'error', 'perm_done': 0,
                'perm_target': _gsea_target_cap(target), 'entry': None}
    with _gsea_lock:
        st = sess.stage
        sess.last_tick = time.time()
        if st < len(_GSEA_CHECKPOINTS):
            target_cp = _GSEA_CHECKPOINTS[st]
            if target_cp > _gsea_target_cap(target):
                # requested depth was reached at an earlier checkpoint boundary
                # — report done instead of running deeper permutations than
                # the caller asked for (perm_done >= perm_target holds)
                sess.stage = len(_GSEA_CHECKPOINTS)
            else:
                sel = _gsea_active_sets(sess, st)
                if sel is None or len(sel) == 0:
                    # nothing left to refine -> skip remaining checkpoints
                    sess.stage = len(_GSEA_CHECKPOINTS)
                else:
                    batch = target_cp - sess.perm_done
                    new = _gsea_null_batch(sess.prep, batch, sess.rng, sel)
                    sess.null[sess.perm_done:target_cp, sel] = new
                    sess.counts[sel] = target_cp
                    sess.perm_done = target_cp
                    sess.stage = st + 1
                    sess.norm_p = _gsea_norm_p(sess.prep, sess.null, sess.counts)
    entry = _gsea_entry(sess)
    return {'status': 'done' if sess.stage >= len(_GSEA_CHECKPOINTS) else 'running',
            'perm_done': sess.perm_done, 'perm_target': _gsea_target_cap(target),
            'entry': entry}


def _gsea_active_sets(sess, stage):
    """Gene sets to permute in the next checkpoint:
    stage 0/1 (->10 / ->50): all KEGG sets;
    stage 2 (->100): sets with norm P < 0.25 at 50 permutations;
    stage 3 (->500): sets with norm P < 0.10 at 100 permutations."""
    import numpy as np
    if stage <= 1:
        return np.arange(len(sess.prep['terms']))
    base = 50 if stage == 2 else 100
    thr = _GSEA_CAND_P if stage == 2 else _GSEA_SIG_P
    cand = np.where(sess.counts >= base)[0]
    return cand[sess.norm_p[cand] < thr]


def _gsea_entry(sess):
    """Finalized per-clin result snapshot (mirrors one item of `_gsea` output)."""
    results = _gsea_results(sess.prep, sess.null, counts=sess.counts)
    sets = [{
        'id': r['term'], 'db': r['term'].split(':')[0],
        'name': r.get('name') or r['term'],
        'nes': r['nes'], 'p': r.get('p'), 'fdr': r['fdr'], 'es': r['es'],
        'size': r['size'], 'lead': r['leading'],
        'curve': r.get('curve'), 'hits': r.get('hits'),
        'rank_metric': r.get('rank_metric'),
    } for r in results]
    sets.sort(key=lambda s: (s['fdr'] if s['fdr'] is not None else 1.0))
    return {'clin': sess.key[2], 'n_high': sess.n_high, 'n_low': sess.n_low,
            'group_a': sess.group_a, 'group_b': sess.group_b,
            'dbs': sess.dbs, 'sets': sets[:200]}


def _gsea_analysis(data, project, omics, genes, omics_by_gene, clins):
    """GSEA (omics × clin) — full-gene ranking by signal-to-noise between the
    High/Low groups of a driver, weighted-KS enrichment on KEGG hsa pathways.
    Driver A: the analysed gene group; Driver B: meaningful disease-related
    clinical variables (demographics excluded). Expr omics only.
    Returns {drivers: [{name, kind, n_patients, results}]} or None."""
    import sqlite3
    import numpy as np
    if omics != 'Expr':
        return None
    # KEGG hsa pathway gene sets (gene symbol -> pathways)
    sets = {}
    names = {}
    try:
        con = sqlite3.connect(f'file:{GENE_ANNO}?mode=ro', uri=True)
        for sym, pid, pname in con.execute(
                "SELECT symbol, pathway_id, pathway_name FROM pathway"
                " WHERE db='kegg' AND pathway_id LIKE 'hsa%'").fetchall():
            sets.setdefault(pid, set()).add(sym)
            names.setdefault(pid, pname or pid)
        con.close()
    except Exception:
        return None
    gene_sets = {pid: sorted(syms) for pid, syms in sets.items() if len(syms) >= 5}
    if not gene_sets:
        return None
    mat, sams = _expression_matrix(data, project)
    if not mat or not sams:
        return None
    from ocea.stats import bh_adjust  # noqa: F401  (import check; used inside)

    def s2n_rank(group_pat):
        """{gene: signal-to-noise (High vs Low patient groups)}."""
        hi = [p for p, g in group_pat.items() if g == 'High']
        lo = [p for p, g in group_pat.items() if g == 'Low']
        if len(hi) < 5 or len(lo) < 5:
            return None
        from ocea.data import patient_of
        hi_i = set(hi)
        lo_i = set(lo)
        sam_pat = [s if SAMPLE_IS_PATIENT else patient_of(s) for s in sams]
        hi_mask = np.array([1 if sp in hi_i else 0 for sp in sam_pat], dtype=bool)
        lo_mask = np.array([1 if sp in lo_i else 0 for sp in sam_pat], dtype=bool)
        if hi_mask.sum() < 5 or lo_mask.sum() < 5:
            return None
        ranked = {}
        for sym, arr in mat.items():
            h = arr[hi_mask]
            l = arr[lo_mask]
            h = h[np.isfinite(h)]
            l = l[np.isfinite(l)]
            if len(h) < 5 or len(l) < 5:
                continue
            mh, sh = h.mean(), h.std()
            ml, sl = l.mean(), l.std()
            if (sh + sl) < 1e-9:
                continue
            ranked[sym] = (mh - ml) / (sh + sl)
        return ranked

    drivers = []
    # Driver A: analysed gene group
    for gene, (omics_pat, omics_label) in omics_by_gene.items():
        ranked = s2n_rank(omics_pat)
        if not ranked:
            continue
        results = _gsea_prerank(ranked, gene_sets, names=names)
        if results:
            drivers.append({'name': f'{gene} ({omics_label})', 'kind': 'gene',
                            'n_patients': len(omics_pat), 'results': results})
    # Driver B: meaningful clinical variables (disease-related, not demographics)
    sig_features = data.sigscore_features(project)
    msig_features = data.blob_features(project, 'msigdb')
    for clin in clins:
        cl = clin.lower()
        if any(k in cl for k in _GSEA_CLIN_SKIP):
            continue
        grouping = _clin_grouping(data, project, clin, msig_features, sig_features)
        if not grouping:
            continue
        if isinstance(grouping, tuple):
            grouping, _ = grouping
        # only binary High/Low-ish drivers make a clean S2N
        vals_set = set(grouping.values())
        if len(vals_set) < 2:
            continue
        hi_k, hi, lo = _pick_treatment_groups(grouping)
        if hi is None or lo is None:
            continue
        g2 = {p: ('High' if p in hi else 'Low') for p, g in grouping.items()}
        ranked = s2n_rank(g2)
        if not ranked:
            continue
        results = _gsea_prerank(ranked, gene_sets, names=names)
        if results:
            drivers.append({'name': f'{clin} ({hi_k} vs rest)', 'kind': 'clin',
                            'n_patients': len(grouping), 'results': results})
    return {'drivers': drivers} if drivers else None
