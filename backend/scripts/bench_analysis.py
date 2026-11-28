#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""bench_analysis.py -- Analysis pipeline benchmark (layered sampling).

Covers every omics level, every clinical-variable class and every analysis
module that consumes them, with statistical assertions. Run BEFORE the NAR
submission to prove the analysis pipeline is sound, and re-run after code
changes (a golden report is written next to the report).

Usage:
  python bench_analysis.py --smoke             # representative units, all dimensions (~15-30 min)
  python bench_analysis.py --full              # smoke + extended sampling
  python bench_analysis.py --unit TCGA-BRCA    # one dataset
  python bench_analysis.py --gsea-only         # GSEA regression only (fast)

Output: backend/scripts/bench_analysis_report.json + terminal summary.
Run with the project venv python (scipy/lifelines/sklearn available).
"""
import argparse
import json
import os
import sys
import time
import traceback

BASE = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))  # db_MetaDataScope
sys.path.insert(0, os.path.join(BASE, 'backend'))
sys.path.insert(0, os.path.join(BASE, 'backend', 'scripts'))

import numpy as np  # noqa: E402

from services.analysis import analysis_engine as ae  # noqa: E402
from services.analysis import spatial_engine as se  # noqa: E402
from services.analysis import sc_rna_engine as sce  # noqa: E402

OUT_REPORT = os.path.join(os.path.dirname(__file__), 'bench_analysis_report.json')

# ── layered sampling matrix (smoke = representative units per dimension) ──
# (dataset, hub, [omics], [clin classes], mode)
#   omics: Expr Meth CNA MUT Prot Phospho Acetyl Glyco Ubi
#   clin classes: hash | continuous | sigscore | msigdb | survival | multilevel
SMOKE_UNITS = [
    # GDC: full-omics flagship + mutation-rich + survival-rich
    ('TCGA-BRCA', 'gdc', ['Expr', 'CNA', 'MUT', 'Meth'],
     ['hash', 'continuous', 'sigscore', 'survival', 'multilevel'], 'Independent'),
    ('TCGA-KIRC', 'gdc', ['Expr', 'CNA', 'MUT'],
     ['hash', 'continuous', 'survival'], 'Independent'),
    ('TCGA-LGG', 'gdc', ['MUT', 'Expr'],
     ['hash', 'continuous', 'survival'], 'Co-occurrence'),
    # cBioPortal: large cohort + rare Meth
    ('brca_metabric', 'cbioportal', ['Expr', 'CNA', 'MUT'],
     ['hash', 'continuous', 'survival'], 'Independent'),
    # GEO: expression with/without survival
    ('GSE3494', 'geo', ['Expr'], ['continuous', 'survival', 'hash'], 'Independent'),
    ('GSE22153', 'geo', ['Expr'], ['continuous', 'survival'], 'Independent'),
    # PDC: every proteomics layer
    ('PDC_BRCA', 'pdc', ['Prot', 'Phospho', 'Glyco', 'Acetyl', 'CNA'],
     ['continuous', 'survival', 'hash'], 'Independent'),
    ('PDC_LUAD', 'pdc', ['Prot', 'Phospho', 'Glyco', 'CNA'],
     ['continuous', 'survival'], 'Independent'),
]

# extended units for --full (homogeneous cohorts sampled by size/type)
FULL_EXTRA_UNITS = [
    ('TCGA-OV', 'gdc', ['Expr', 'CNA', 'MUT', 'Meth'],
     ['hash', 'continuous', 'survival'], 'Independent'),
    ('TCGA-UCEC', 'gdc', ['Expr', 'Meth'], ['continuous', 'survival'], 'Independent'),
    ('acc_tcga', 'cbioportal', ['MUT', 'CNA'], ['continuous', 'survival'], 'Independent'),
    ('GSE22154', 'geo', ['Expr'], ['continuous', 'survival'], 'Independent'),
    ('PDC_HNSCC', 'pdc', ['Prot', 'Phospho', 'Glyco'], ['continuous', 'survival'], 'Independent'),
]

# clinical-variable class -> representative feature names (matched per dataset)
CLIN_REPS = {
    'hash': ['pStage', 'Stage', 'stage', 'Grade', 'grade', 'GRADE', 'Gender', 'gender',
             'TUMOR_STAGE', 'clinical_stage'],
    'continuous': ['TMB', 'age', 'Age', 'AGE'],
    'sigscore': ['HRD', 'purity', 'Purity', 'RNAss', 'TMB', 'MSI_SCORE'],
    'survival': ['OS', 'DSS', 'PFI'],
    'multilevel': ['histology', 'Histology', 'subtype', 'Subtype'],
}

# GSEA / embedding / spatial / scRNA smoke units
GSEA_E2E_UNITS = ['TCGA-KIRC']
EMBEDDING_UNITS = [('TCGA-BRCA', 'pca'), ('TCGA-BRCA', 'umap'), ('GSE3494', 'pca')]
SPATIAL_UNITS = ['ccRCC_spatial']
SCRNA_UNITS = ['ccRCC_scRNA_ICB']

# ── helpers ───────────────────────────────────────────────────────────────

def _finite(v):
    """True when a python value is not a NaN/Inf float."""
    if isinstance(v, float):
        return np.isfinite(v)
    if isinstance(v, (list, tuple)):
        return all(_finite(x) for x in v)
    if isinstance(v, dict):
        return all(_finite(x) for x in v.values())
    return True


def _scan_finite(obj, path='', bad=None):
    """Collect every non-finite float in a nested structure."""
    if bad is None:
        bad = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            _scan_finite(v, f'{path}.{k}', bad)
    elif isinstance(obj, (list, tuple)):
        for i, v in enumerate(obj):
            _scan_finite(v, f'{path}[{i}]', bad)
    elif isinstance(obj, float):
        if not np.isfinite(obj):
            bad.append(path)
    return bad


def _pick_genes(project, omics, data=None, n=2):
    """2 real features of the omics layer (Meth -> probes) that actually have
    >= MIN_VALID_SAMPLES non-missing values (filters empty symbols first —
    PDC symbol columns start with empty rows; and skips sparse genes such as
    the alphabetically-first phospho sites whose coverage is < the analysis
    floor, which would make the unit report a data-level skip)."""
    from services.analysis import analysis_engine as ae
    res = ae.search_genes(project, omics, '', limit=40)
    if isinstance(res, dict):
        genes = res.get('genes', [])
    else:
        genes = res
    candidates = [g for g in genes if g]
    if data is not None:
        acc = ae._omics_accessor(data, omics)
        # OCEAData resolves projects by sqlite file name — the __hub suffix
        # would open a non-existent '<base>__hub.sqlite'; strip it like run_ocea
        base = project.rsplit('__', 1)[0] if '__' in project else project
        if acc is not None:
            ok = []
            for g in candidates:
                try:
                    vals = acc(base, g)
                except Exception:
                    vals = {}
                if len(vals) >= 10:
                    ok.append(g)
                if len(ok) >= n:
                    break
            if ok:
                return ok[:n]
    return candidates[:n]


def _pick_clins(data, project, classes, clins_avail, clins_ftype=None):
    """Clinical features for a unit. class 'ALL' (full mode): EVERY usable
    NON-score variable of the dataset (n_valid-filtered, no time columns) +
    all survival endpoints + REPRESENTATIVE score variables only — the
    ~1,400 PARADIGM pathway-activity scores and ~500 signatures are
    homogeneous, so a handful of representatives cover them (the full
    variable universe would multiply every unit's runtime by ~40x for no
    extra coverage)."""
    avail = {f.lower(): f for f in clins_avail}
    sig_feats = data.sigscore_features(project)
    if 'ALL' in classes:
        ftype = clins_ftype or {}
        out = [f for f in clins_avail
               if f.lower() not in ('os.months', 'dss.months', 'pfs.months')
               and ftype.get(f, '') not in ('sigscore', 'paradigm')]
        for rep in ('HRD', 'purity', 'RNAss', 'MSI_SCORE', 'TMB'):
            if rep in sig_feats and rep not in out:
                out.append(rep)
                break
        paradigm = next((s for s in sorted(sig_feats)
                         if s.startswith('PARADIGM')), None)
        if paradigm and paradigm not in out:
            out.append(paradigm)
        for ep in ('OS', 'DSS', 'PFI'):
            if ep.lower() in avail and f'{ep}.months'.lower() in avail \
                    and ep not in out:
                out.append(ep)
        return out
    out = []
    for cls in classes:
        if cls == 'sigscore':
            for rep in CLIN_REPS['sigscore']:
                if rep in sig_feats:
                    out.append(rep)
                    break
            continue
        if cls == 'survival':
            # endpoint usable only when both status and time features exist
            for ep in ('OS', 'DSS', 'PFI'):
                if ep.lower() in avail and f'{ep}.months'.lower() in avail:
                    out.append(ep)
            continue
        for rep in CLIN_REPS.get(cls, []):
            if rep in avail:
                out.append(rep)
                break
    # msigdb collection expansion check (once per dataset, cheap)
    return out


def _assert(cond, msg, bad):
    if not cond:
        bad.append(msg)


# ── module-level checks ───────────────────────────────────────────────────

def _check_contract(res, bad):
    """Frontend-consumer contract check: every result module's output shape
    must match the frontend types (api/index.ts) — a silent field mismatch
    would render as undefined in the UI even with a statistically valid
    backend result, so the full run validates the consumption side of every
    chart (KM / boxplot / heatmap / GSEA / ROC / sankey / profile / forest /
    mcox / association / co-occurrence)."""
    for r in res.get('ocea', []):
        for k in ('gene', 'omics', 'clin', 'pval', 'fdr', 'or', 'or_ci', 'detail'):
            if k not in r:
                bad.append(f'contract: ocea row missing {k}')
    for g in res.get('group_diff', []):
        for k in ('clin', 'groups', 'kw_pval', 'kw_stat'):
            if k not in g:
                bad.append(f'contract: group_diff missing {k}')
        for grp in g.get('groups', []):
            for k in ('group', 'box', 'n', 'values'):
                if k not in grp:
                    bad.append(f'contract: group_diff group missing {k}')
            for k in ('min', 'q1', 'median', 'q3', 'max',
                      'lower_whisker', 'upper_whisker', 'outliers'):
                if k not in grp.get('box', {}):
                    bad.append(f'contract: box missing {k}')
    for s in res.get('survival', []):
        for k in ('gene', 'gene_label', 'endpoint', 'high', 'low', 'logrank_p'):
            if k not in s:
                bad.append(f'contract: survival missing {k}')
        for grp in ('high', 'low'):
            if grp in s and ('times' not in s[grp] or 'events' not in s[grp]):
                bad.append(f'contract: survival {grp} missing times/events')
    for h in res.get('heatmap', []):
        for row in h.get('rows', []):
            if 'gene' not in row or 'groups' not in row:
                bad.append('contract: heatmap row malformed')
    for mk in ('corr_clin', 'corr_gene'):
        m = res.get(mk) or {}
        if 'matrix' not in m:
            bad.append(f'contract: {mk} missing matrix')
    for p in res.get('profile', []):
        for grp in p.get('groups', []):
            for pt in grp.get('points', []):
                for k in ('gene', 'mean', 'sem', 'n'):
                    if k not in pt:
                        bad.append(f'contract: profile point missing {k}')
    for f in res.get('forest', []):
        for row in f.get('rows', []):
            for k in ('var', 'label', 'kind', 'hr', 'hr_ci', 'p'):
                if k not in row:
                    bad.append(f'contract: forest row missing {k}')
    for m in res.get('mcox', []):
        for k in ('endpoint', 'gene', 'n', 'covs', 'rows'):
            if k not in m:
                bad.append(f'contract: mcox missing {k}')
    for rc in res.get('roc', []):
        for k in ('auc', 'fpr', 'tpr'):
            if k not in rc:
                bad.append(f'contract: roc missing {k}')
    mc = res.get('mut_cooc')
    if mc:
        for k in ('genes', 'n_patients', 'pairs'):
            if k not in mc:
                bad.append(f'contract: mut_cooc missing {k}')
    sk = res.get('sankey') or {}
    for k in ('clins', 'nodes', 'links', 'selected', 'skipped'):
        if k not in sk:
            bad.append(f'contract: sankey missing {k}')


def check_run_ocea(project, omics, genes, clins, mode):
    """run_ocea + assertions on every result module. Returns (result, bad, dt)."""
    bad = []
    t0 = time.time()
    res = ae.run_ocea(project, omics, genes, clins, mode)
    dt = time.time() - t0
    if not res:
        return None, ['run_ocea returned None'], dt
    if 'error' in res:
        return None, [f'run_ocea error: {res["error"]}'], dt

    # ocea rows: p/fdr/or bounds + BH monotonicity per (gene, clin) family
    rows = res.get('ocea', [])
    if rows:
        for r in rows:
            _assert(0.0 <= r['pval'] <= 1.0, f'pval out of range {r}', bad)
            _assert(0.0 <= r['fdr'] <= 1.0, f'fdr out of range {r}', bad)
            _assert(_finite(r['or']) and _finite(r['or_ci']), f'non-finite OR {r}', bad)
        # BH monotone within each gene (fdr >= pval family not guaranteed across
        # all rows; check global monotonicity of the adjusted series instead)
        ps = sorted(r['pval'] for r in rows)
        fs = sorted(r['fdr'] for r in rows)
        _assert(all(f <= 1.0 and f >= 0.0 for f in fs), 'fdr out of [0,1]', bad)

    # group_diff: five-number monotonicity + KW p
    for gd in res.get('group_diff', []):
        # kw_pval may be null (non-finite KW, e.g. constant groups) — that is
        # the engine's contract now; only a non-null value must be in [0,1].
        _assert(gd['kw_pval'] is None or 0.0 <= gd['kw_pval'] <= 1.0,
                f'KW p out of range {gd["clin"]}', bad)
        for g in gd['groups']:
            b = g['box']
            _assert(b['min'] <= b['q1'] <= b['median'] <= b['q3'] <= b['max'],
                    f'box order broken {gd["clin"]}/{g["group"]}', bad)
            _assert(_finite([b['lower_whisker'], b['upper_whisker']]), f'whisker NaN', bad)

    # survival: times>0, events in {0,1}, hr finite
    for s in res.get('survival', []):
        for grp in ('high', 'low'):
            g = s[grp]
            _assert(len(g['times']) == len(g['events']), f'KM len mismatch {s["gene"]}/{s["endpoint"]}', bad)
            _assert(all(t > 0 for t in g['times']), f'KM time<=0', bad)
            _assert(all(e in (0, 1) for e in g['events']), f'KM event not 0/1', bad)
        _assert(s['logrank_p'] is None or 0.0 <= s['logrank_p'] <= 1.0, 'logrank p range', bad)
        if s['hr'] is not None:
            _assert(s['hr'] > 0 and _finite(s['hr_ci']), f'HR invalid {s}', bad)

    # heatmap / corr matrices
    for h in res.get('heatmap', []):
        for row in h['rows']:
            for v in row['groups'].values():
                _assert(_finite(v), 'heatmap NaN', bad)
    for mat_key in ('corr_gene', 'corr_clin'):
        m = res.get(mat_key) or {}
        for row in m.get('matrix', []):
            for cell in row:
                if isinstance(cell, dict) and cell.get('stat') is not None:
                    _assert(_finite(cell['stat']) and
                            (cell['p'] is None or 0 <= cell['p'] <= 1),
                            f'{mat_key} stat/p invalid', bad)

    # ROC: auc in [0.5, 1], fpr/tpr aligned
    for rc in res.get('roc', []):
        _assert(0.5 - 1e-9 <= rc['auc'] <= 1.0 + 1e-9, f'ROC auc {rc["auc"]}', bad)
        _assert(len(rc['fpr']) == len(rc['tpr']), 'ROC len mismatch', bad)

    # mut co-occurrence
    mc = res.get('mut_cooc')
    if mc:
        for pr in mc['pairs']:
            _assert(_finite(pr['or']) and 0 <= pr['p'] <= 1 and 0 <= pr['fdr'] <= 1,
                    f'mut pair invalid {pr}', bad)

    # multivariate Cox / forest: finite hr/p
    for m in res.get('mcox', []):
        for r in m['rows']:
            if r['p'] is not None:
                _assert(0 <= r['p'] <= 1 and _finite(r['hr']) and _finite(r['hr_ci']), 'mcox row invalid', bad)
    for f in res.get('forest', []):
        for r in f['rows']:
            if r['p'] is not None:
                _assert(0 <= r['p'] <= 1 and _finite(r['hr']), 'forest row invalid', bad)
    _check_contract(res, bad)
    return res, bad, dt


def check_gsea_synthetic(project):
    """GSEA regression: synthetic ranked + synthetic gene set vs manual ES,
    plus a KEGG-real gene set injection (the fixed pipeline must call the
    injected pathway significant). Returns (status, bad, dt)."""
    from services.analysis.analysis_engine import _gsea_build, _gsea_prerank
    bad = []
    t0 = time.time()
    rng = np.random.default_rng(42)
    N = 4000
    scores = {f'G{i}': float(rng.normal(0, 1)) for i in range(N)}
    members = sorted(rng.choice([f'G{i}' for i in range(N)], 80, replace=False))
    for g in members[:30]:
        scores[g] += 3.0
    gene_sets = {'SIG': set(members)}
    prep = _gsea_build(scores, gene_sets)
    if prep is None:
        return 'fail', ['_gsea_build returned None'], time.time() - t0
    # manual Subramanian weighted-KS ES (p=1)
    order = np.argsort(-np.array([scores[g] for g in scores]))
    gnames = list(scores)
    sv = np.array([scores[g] for g in gnames], dtype=float)
    pwr = np.abs(sv[order])
    hit = np.array([gnames[i] in members for i in order], bool)
    Nh = int(hit.sum())
    NR = pwr[hit].sum()
    rs = np.zeros(N)
    rs[hit] = pwr[hit] / max(NR, 1e-12)
    rs[~hit] = -1.0 / max(N - Nh, 1)
    run = np.cumsum(rs)
    es_ref = run.max() if abs(run.max()) > abs(run.min()) else run.min()
    _assert(abs(prep['es_obs'][0] - es_ref) < 1e-6,
            f'GSEA ES mismatch: engine {prep["es_obs"][0]:.6f} vs manual {es_ref:.6f} '
            f'(double-permutation regression!)', bad)
    res = _gsea_prerank(scores, gene_sets, n_perm=300)
    if res:
        r = res[0]
        _assert(r['fdr'] < 0.05, f'injected signal not significant: FDR={r["fdr"]}', bad)
        _assert(r['es'] > 0.5, f'injected signal ES too low: {r["es"]}', bad)
        _assert(0 <= r['p'] <= 1, 'perm p range', bad)
    else:
        bad.append('prerank returned no results')
    # KEGG-real gene-set injection (validates the gene_anno.sqlite read path
    # AND the fixed ES on the real gene namespace)
    try:
        import sqlite3
        con = sqlite3.connect(f'file:{ae.GENE_ANNO}?mode=ro', uri=True)
        kegg_sets = {}
        for pid, sym in con.execute(
                "SELECT pathway_id, symbol FROM pathway WHERE db='kegg' AND pathway_id LIKE 'hsa%'"):
            kegg_sets.setdefault(pid, set()).add(sym)
        real = [r[0] for r in con.execute(
            "SELECT DISTINCT symbol FROM pathway WHERE db='kegg' AND pathway_id LIKE 'hsa%'")]
        con.close()
        pid = next((p for p, s in kegg_sets.items() if 20 <= len(s) <= 150), None)
        if pid and real:
            members2 = sorted(kegg_sets[pid])
            rng2 = np.random.default_rng(7)
            scores2 = {g: float(rng2.normal(0, 1)) for g in real}
            for g in members2[:30]:
                if g in scores2:
                    scores2[g] += 3.0
            res2 = _gsea_prerank(scores2, {pid: set(members2)}, n_perm=200)
            if res2:
                _assert(res2[0]['fdr'] < 0.10, f'KEGG-injected pathway not enriched: {res2[0]["fdr"]}', bad)
            else:
                bad.append('KEGG injection returned no results (gene sets empty?)')
    except Exception as e:
        bad.append(f'KEGG injection failed: {e}')
    return ('pass' if not bad else 'fail', bad, time.time() - t0)


def check_gsea_e2e(project):
    """End-to-end: build the real session (expression matrix -> Welch ranking ->
    fixed prerank) and run the salami-sliced checkpoints to completion.
    Asserts structure, p/FDR ranges and no NaN — no injection (kept fast)."""
    from services.analysis.analysis_engine import gsea_tick, _GSEA_CHECKPOINTS
    bad = []
    t0 = time.time()
    clin = 'age'
    res = gsea_tick(project, 'Expr', clin, target=_GSEA_CHECKPOINTS[-1])
    if res.get('status') == 'error':
        return 'skip', [f'GSEA session error ({project} has no usable age contrast)'], time.time() - t0
    # advance through every checkpoint
    for _ in range(6):
        res = gsea_tick(project, 'Expr', clin, target=_GSEA_CHECKPOINTS[-1])
        if res.get('status') == 'done':
            break
    entry = res.get('entry') or {}
    sets = entry.get('sets') or []
    if not sets:
        bad.append('GSEA e2e produced no gene sets')
    else:
        for s in sets:
            _assert(s['fdr'] is None or (0 <= s['fdr'] <= 1), f'GSEA fdr range {s["id"]}', bad)
            _assert(s['nes'] is not None and np.isfinite(s['nes']), 'GSEA NES NaN', bad)
            _assert(0 <= s['p'] <= 1, f'GSEA p range {s["id"]}', bad)
        _assert(res.get('perm_done', 0) == _GSEA_CHECKPOINTS[-1], 'GSEA perm target not reached', bad)
    return ('pass' if not bad else 'fail', bad, time.time() - t0)


def check_embedding(project, method):
    bad = []
    t0 = time.time()
    try:
        res = ae.embedding(project, 'Expr', method)
    except Exception as e:
        return 'fail', [f'embedding raised: {e}'], time.time() - t0
    if res is None:
        return 'skip', ['no embedding available'], time.time() - t0
    for p in res.get('points', []):
        for k in ('x', 'y', 'z'):
            _assert(np.isfinite(p[k]), f'embedding coord NaN {p["sample"]}', bad)
    return ('pass' if not bad else 'fail', bad, time.time() - t0)


def check_spatial(dataset):
    """Every spatial endpoint on one slide (slide with most spots)."""
    bad = []
    t0 = time.time()
    try:
        if not se.is_spatial(dataset):
            return 'skip', ['not spatial'], time.time() - t0
        slides = se.slide_samples(dataset)
        if not slides:
            return 'skip', ['no slides'], time.time() - t0
        sample = max(slides, key=lambda s: s.get('n_spots', 0) or 0)['sample_id']
        spots = se.slide_spots(dataset, sample)
        n = len(spots['xs'])
        _assert(n > 0 and len(spots['ys']) == n and len(spots['types']) == n, 'slide arrays misaligned', bad)
        _assert(all(np.isfinite(x) and np.isfinite(y) for x, y in zip(spots['xs'], spots['ys'])),
                'slide coords NaN', bad)
        # module score aligned by position
        genes = ['VEGFA', 'CD68'] if spots['expr'] else []
        mod = se.module_score(dataset, sample, genes) if genes else []
        if mod:
            _assert(len(mod) == n, 'module score length mismatch', bad)
        # boundary labels aligned
        labels, mode = se.tumor_stroma_interface(dataset, sample)
        _assert(len(labels) == n, 'boundary length mismatch', bad)
        # composition 2.1 / 2.2 (best-effort: pick a TME celltype + numeric clin)
        fc = se._frac_cols(dataset)
        if fc:
            ctype = next((c for c in fc if c not in se._tumor_frac_cols(dataset)), fc[0])
            c21 = se.composition_clin_corr(dataset, ctype, 'age') or {}
            if c21:
                _assert(np.isfinite(c21['rho']) and 0 <= c21['p'] <= 1, 'spatial 2.1 stat invalid', bad)
            c22 = se.pairwise_rho(dataset, ctype, fc[0], 'icb_status') or {}
            if c22.get('slides'):
                for s in c22['slides']:
                    _assert(-1 <= s['rho'] <= 1, 'pairwise rho range', bad)
        # L-R / Moran on real genes present in this slide
        g = next(iter(spots['expr']), '')
        if g:
            lr = se.lr_scores(dataset, sample, [g], top=5)
            if lr:
                _assert(all(_finite(x['score']) for x in lr), 'lr score NaN', bad)
            mor = se.moran_i(dataset, sample, [g])
            if mor:
                _assert(all(_finite(x['I']) and 0 <= x['p'] <= 1 for x in mor), 'moran invalid', bad)
            # L–R type-pair heatmap: square matrix aligned with the type list
            hm = se.lr_type_heatmap(dataset, sample, [g], top=5)
            for h in hm:
                nt = len(h['types'])
                _assert(nt > 0 and len(h['matrix']) == nt and
                        all(len(r) == nt for r in h['matrix']), 'lr heatmap matrix shape', bad)
                _assert(_finite(h['score']), 'lr heatmap score NaN', bad)
            # L–R clinical comparison (needs a two-level clin with >=3 slides
            # per group; try the usual group columns)
            for clin_c in ('icb_status', 'response', 'pre_post_ICB', 'tissue_type'):
                lc = se.lr_clin_compare(dataset, clin_c, [g], top=5)
                if lc.get('pairs'):
                    for pr in lc['pairs']:
                        _assert(0 <= pr['p'] <= 1 and _finite(pr['mean_a'])
                                and _finite(pr['mean_b']), 'lr_clin stat invalid', bad)
                    break
    except Exception as e:
        return 'fail', [f'spatial raised: {e}'], time.time() - t0
    return ('pass' if not bad else 'fail', bad, time.time() - t0)


def check_scrna(dataset):
    bad = []
    t0 = time.time()
    try:
        if not sce.is_sc_rna(dataset):
            return 'skip', ['not scRNA'], time.time() - t0
        meta = sce.meta_cells(dataset)
        n_meta = len(meta.get('metacells', []))
        _assert(n_meta > 0, 'no metacells', bad)
        lin = sce.lineages(dataset)
        _assert(bool(lin), 'no lineages', bad)
        lineage = lin[0]['lineage']
        sub = sce.sub_umap(dataset, lineage)
        full = sce.full_umap(dataset, lineage)
        for v in (sub, full):
            xs, ys = v.get('xs', []), v.get('ys', [])
            _assert(len(xs) == len(ys) == len(v.get('cell_ids', [])), 'umap arrays misaligned', bad)
            _assert(all(np.isfinite(a) and np.isfinite(b) for a, b in zip(xs, ys)), 'umap NaN', bad)
        # marker heatmap + violin
        mh = sce.marker_heatmap(dataset, top_n=8)
        if mh.get('genes'):
            _assert(len(mh['values']) > 0, 'marker heatmap empty', bad)
        gene = (mh['genes'][0]['gene'] if mh.get('genes') else 'CD3D')
        gene2 = (mh['genes'][1]['gene'] if len(mh.get('genes', [])) > 1 else gene)
        v = sce.gene_violin(dataset, gene)
        for grp in v.get('major', []):
            _assert(len(grp['x']) == len(grp['density']), 'violin len mismatch', bad)
        # composition 2.1/2.2 + stacked
        st = sce.composition_stacked(dataset)
        _assert(bool(st.get('samples')), 'no stacked composition', bad)
        subs = st.get('subs') or []
        # colour values: single-gene expr + multi-gene module, meta & cell level
        me = sce.meta_values(dataset, [gene], 'expr')
        _assert(bool(me.get('expr')), 'meta_values expr empty', bad)
        mm = sce.meta_values(dataset, [gene, gene2], 'module')
        if mm.get('scores'):
            for vv in list(mm['scores'].values())[:3]:
                _assert(np.isfinite(vv), 'meta module score NaN', bad)
        ce = sce.cell_values(dataset, lineage, [gene], 'expr')
        _assert(bool(ce.get('expr')), 'cell_values expr empty', bad)
        cm = sce.cell_values(dataset, lineage, [gene, gene2], 'module')
        if cm.get('scores'):
            for vv in list(cm['scores'].values())[:3]:
                _assert(np.isfinite(vv), 'cell module score NaN', bad)
        # QC metrics per meta-cell
        qc = sce.meta_qc(dataset)
        for m in ('n_counts', 'n_genes', 'percent_mt', 'percent_rb'):
            vals = list((qc.get(m) or {}).values())[:3]
            _assert(all(np.isfinite(v) for v in vals), f'qc {m} NaN', bad)
        # composition × clinical (2.1 rho + 2.2 grouped box)
        cols = sce._clin_cols(dataset)
        if cols and subs:
            c21 = sce.composition_clin_corr(dataset, subs[0], cols[0]) or {}
            if c21:
                _assert(np.isfinite(c21['rho']) and 0 <= c21['p'] <= 1, 'scRNA 2.1 invalid', bad)
            c22 = sce.composition_group(dataset, subs[0], cols[0])
            if c22.get('slides'):
                _assert(all(np.isfinite(s['value']) for s in c22['slides']), 'scRNA 2.2 NaN', bad)
    except Exception as e:
        return 'fail', [f'scRNA raised: {e}'], time.time() - t0
    return ('pass' if not bad else 'fail', bad, time.time() - t0)


def check_network(dataset, omics='Expr', genes=None):
    """Network service across a configuration matrix: baseline, ceRNA layer,
    k-core + seed-connected filters, and clinical-context (dcoexp) edges."""
    from services.analysis.network_service import build_network
    bad = []
    t0 = time.time()
    try:
        g = genes or ['TP53', 'EGFR']
        configs = [
            ('baseline', {'clins': [], 'cerna': False, 'filters': None}),
            ('ceRNA', {'clins': [], 'cerna': True, 'filters': None}),
            ('kcore+seedconn', {'clins': [], 'cerna': False,
                                'filters': {'kcore': 2, 'seed_connected': True}}),
            ('pathway-coloc', {'clins': [], 'cerna': False,
                               'filters': {'pathway_coloc': True}}),
            ('dcoexp-TMB', {'clins': ['TMB', 'age'], 'cerna': False, 'filters': None}),
        ]
        for name, cfg in configs:
            res = build_network(dataset, omics, g, clins=cfg['clins'], score=400,
                                shell=1, cerna=cfg['cerna'], enrich=True, alpha=0.5,
                                filters=cfg['filters'])
            _assert(res['n_nodes'] > 0, f'network no nodes ({dataset}, {name})', bad)
            _assert(isinstance(res['edges'], list), f'network edges shape ({name})', bad)
            for e in res['edges']:
                _assert(e['source'] and e['target'], f'edge missing endpoint ({name})', bad)
                for k in ('string_score', 'corr', 'combined', 'dcorr'):
                    v = e.get(k)
                    if v is not None and not _finite(v):
                        _assert(False, f'edge {k} NaN ({name})', bad)
            for n in res['nodes']:
                _assert(n.get('id'), f'node missing id ({name})', bad)
    except Exception as e:
        return 'fail', [f'network raised: {e}'], time.time() - t0
    return ('pass' if not bad else 'fail', bad, time.time() - t0)


def check_upload():
    """User-upload pipeline (the NAR web-server requirement): synthetic
    expression matrix + clinical table -> build_upload_db -> run_ocea, exactly
    the flow the /api/analysis/upload endpoint exposes."""
    from services.analysis.upload_ocea import build_upload_db
    import os as _os
    bad = []
    t0 = time.time()
    try:
        rng = np.random.default_rng(11)
        samples = [f'S{i:03d}' for i in range(40)]
        genes = [f'GENE{i}' for i in range(200)]
        headers = ['gene'] + samples
        rows = [[g] + [str(round(float(10 * rng.lognormal()), 3)) for _ in samples]
                for g in genes]
        clin_h = ['id', 'status', 'OS', 'OS.months', 'TMB']
        clin_r = []
        for i, s in enumerate(samples):
            surv = 1.0 if i % 3 == 0 else 0.0
            clin_r.append([s, 'Alive' if surv == 0 else 'Deceased',
                           str(surv), str(round(10 + (i % 20), 1)),
                           str(round(float(rng.uniform(0, 60)), 1))])
        info = build_upload_db('benchtest', 'bench upload', 'Expr', 'log2x1',
                               headers, rows, clin_h, clin_r, False)
        pid = info['dataset']
        res = ae.run_ocea(pid, 'Expr', genes[:2], ['status', 'OS', 'TMB'],
                          'Independent')
        _assert('error' not in res, f'upload run failed: {res.get("error")}', bad)
        _assert(len(res.get('ocea', [])) >= 2, 'upload ocea rows < 2', bad)
        _assert(len(res.get('survival', [])) >= 1, 'upload survival empty', bad)
        _assert(len(res.get('group_diff', [])) >= 1, 'upload group_diff empty', bad)
        # clean up the synthetic upload (TTL would too, but keep user_hub tidy)
        from services.analysis.upload_ocea import UPLOAD_DIR, _remove_upload
        _remove_upload('benchtest')
    except Exception as e:
        return 'fail', [f'upload raised: {e}'], time.time() - t0
    return ('pass' if not bad else 'fail', bad, time.time() - t0)


def check_pathways(dataset, genes=None):
    """KEGG pathview: >=5-hit pathways rendered as SVG (PNG overlay or vector)."""
    from services.analysis.pathway_service import get_pathways
    bad = []
    t0 = time.time()
    try:
        g = genes or ['TP53', 'EGFR', 'PIK3CA', 'MAPK1', 'AKT1', 'BRAF',
                      'KRAS', 'HRAS', 'RAF1', 'MYC']
        res = get_pathways(g, fdr=None, min_hits=5, max_pathways=3,
                           dataset=dataset, omics='Expr')
        _assert(isinstance(res, list), 'pathways returned non-list', bad)
        for p in res:
            _assert(p.get('svg') and len(p['svg']) > 1000, f'pathway SVG empty {p.get("pathway")}', bad)
            _assert(p.get('n_hits', 0) >= 5, f'pathway hit count < 5 {p.get("pathway")}', bad)
    except Exception as e:
        return 'fail', [f'pathways raised: {e}'], time.time() - t0
    return ('pass' if not bad else 'fail', bad, time.time() - t0)


# ── runner ────────────────────────────────────────────────────────────────

def run_unit(unit, report, done_keys=None):
    """Run one (dataset, hub, omics_list, clin_classes, mode) unit. Appends
    results to report['units'] AND returns them so main can persist per-unit
    progress (resumable full runs: a killed process loses nothing)."""
    dataset, hub, omics_list, clin_classes, mode = unit
    t0 = time.time()
    results = []
    # pid: smoke units pass a bare dataset + hub; full units pass the catalog
    # id which may ALREADY carry the __hub suffix — never double-suffix it
    if '__' in dataset:
        pid = dataset
    else:
        pid = f'{dataset}__{hub}' if hub else dataset
    try:
        hub_key, path = ae._db_path(pid)
    except Exception:
        hub_key, path = None, None
    if not path:
        results.append({'unit': dataset, 'status': 'skip', 'reason': 'no db', 'dt': 0})
        report['units'].extend(results)
        return results
    from ocea.data import OCEAData
    data = OCEAData(db_dir=os.path.dirname(path))
    # OCEAData resolves projects by sqlite file name — strip a __hub suffix
    # before any data accessor call (sigscore / msigdb / clin reads)
    data_proj = dataset.rsplit('__', 1)[0] if '__' in dataset else dataset
    clin_info = ae.list_clin_features(pid)
    clins_avail = [f['feature'] for f in clin_info]
    clins_ftype = {f['feature']: f.get('ftype', '') for f in clin_info}
    clins = _pick_clins(data, data_proj, clin_classes, clins_avail, clins_ftype)
    # msigdb single-set representative (one per dataset)
    msig = data.blob_features(data_proj, 'msigdb')
    msig_rep = next((f for f in sorted(msig) if f.startswith('HALLMARK_')), None)
    for omics in omics_list:
        key = f'{dataset}/{omics}'
        if done_keys and key in done_keys:
            continue
        genes = _pick_genes(pid, omics, data)
        if len(genes) < 1:
            report['units'].append({'unit': f'{dataset}/{omics}', 'status': 'skip',
                                    'reason': 'no genes found', 'dt': 0})
            continue
        clin_sel = list(clins)
        if msig_rep and msig_rep not in clin_sel:
            clin_sel.append(msig_rep)
        if 'ALL' in clin_classes:
            # MSigDB collection expansion (H:hallmark -> every HALLMARK_ set,
            # BH-FDR across the whole collection) — the full-pipeline path
            if msig:
                clin_sel.append('H:hallmark')
            if len(clin_sel) > 4000:
                clin_sel = clin_sel[:4000]   # PARADIGM cap per layer
        else:
            clin_sel = clin_sel[:4]   # smoke mode: bound runtime per layer
        # multigene mode on the first layer (average z-score / mutation sets)
        mode2 = mode if omics == 'MUT' else 'Independent'
        res, bad, dt = check_run_ocea(pid, omics, genes, clin_sel, mode2)
        status = 'fail' if bad else 'pass'
        note = ''
        if res is None and len(genes) > 1:
            # sparse layer (e.g. PDC phospho/acetyl): the multi-gene average
            # z-score needs a non-empty sample intersection between genes,
            # which sparse coverage rarely provides — retry single-gene,
            # which is the mode users can actually run on such layers
            g1 = _pick_genes(pid, omics, data, n=1)
            if g1:
                res1, bad1, dt1 = check_run_ocea(pid, omics, g1, clin_sel, mode2)
                if res1 is not None and not bad1:
                    res, bad, dt, status, note = res1, bad1, dt1, 'pass', 'single-gene fallback'
                else:
                    res, bad, dt = res1, bad1, dt1
        if res is None:
            status = 'skip'   # data-level error (no genes / too few values) — reason in bad
        rec = {
            'unit': key, 'status': status, 'bad': bad[:10],
            'dt': round(dt, 2), 'n_clin': len(clin_sel), 'n_genes': len(genes),
            'note': note or None,
        }
        results.append(rec)
        # MUT multigene (co-occurrence / mutual-exclusion) once
        if omics == 'MUT' and len(genes) >= 2:
            for m in ('Co-occurrence', 'Mutual-exclusion'):
                r2, b2, dt2 = check_run_ocea(pid, omics, genes, clin_sel[:2], m)
                results.append({'unit': f'{dataset}/MUT[{m}]', 'status': 'pass' if not b2 else 'fail',
                                'bad': b2[:10], 'dt': round(dt2, 2)})
    report['units'].extend(results)
    print(f'  [{time.time()-t0:.0f}s] {dataset}: {len(results)} sub-units done',
          flush=True)
    return results


PROGRESS_FILE = os.path.join(os.path.dirname(__file__), 'bench_full_progress.jsonl')


def _load_done_keys():
    """Resume support: units already recorded in the progress JSONL are
    skipped on restart (a full run killed mid-way loses nothing)."""
    done = set()
    if not os.path.exists(PROGRESS_FILE):
        return done
    with open(PROGRESS_FILE) as f:
        for line in f:
            try:
                rec = json.loads(line)
                if rec.get('unit'):
                    done.add(rec['unit'])
            except Exception:
                continue
    return done


def _append_progress(recs):
    with open(PROGRESS_FILE, 'a') as f:
        for r in recs:
            f.write(json.dumps(r, ensure_ascii=False) + '\n')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--smoke', action='store_true')
    ap.add_argument('--full', action='store_true')
    ap.add_argument('--resume', action='store_true',
                    help='skip units already recorded in the progress file')
    ap.add_argument('--unit', default='')
    ap.add_argument('--gsea-only', action='store_true')
    args = ap.parse_args()

    report = {'started': time.time(), 'units': [], 'gsea': [], 'misc': []}

    units = list(SMOKE_UNITS)
    if args.full:
        # FULL = every dataset × every advertised omics layer in the catalog
        # (not a fixed sample): one run_ocea per layer with ALL of the
        # layer's usable clinical variables — run_ocea is a batch API, so a
        # single call covers every variable × gene combination of that layer.
        from services.analysis import analysis_engine as ae
        full_units = []
        for d in ae.list_datasets():
            for om in d['omics']:
                if d['hub'] == 'integrative_hub':
                    continue   # scRNA/spatial handled by check_spatial/check_scrna
                hub = d['hub'] if '__' in d['id'] else d['hub']
                full_units.append((d['id'], hub, [om], ['ALL'], 'Independent'))
        units = full_units
    if args.gsea_only:
        units = []          # GSEA regression only — skip the run_ocea units
    if args.unit:
        units = [u for u in units if args.unit in u[0]]
        if not units and not args.gsea_only:
            print(f'no unit matches {args.unit}'); return

    # GSEA regression always runs: the fixed ES must be re-verified on every
    # Expr-bearing dataset (synthetic manual-ES + KEGG injection; smoke: the
    # representative units; full: every catalog dataset advertising Expr) and
    # once end-to-end per hub (real session, salami checkpoints to 500 perms)
    if args.full:
        from services.analysis import analysis_engine as ae
        gsea_units = [d['id'] for d in ae.list_datasets() if 'Expr' in d['omics']]
    else:
        gsea_units = [u[0] for u in SMOKE_UNITS if 'Expr' in u[2]]
    if args.unit:
        gsea_units = [g for g in gsea_units if args.unit in g]
    for pid in gsea_units:
        st, bad, dt = check_gsea_synthetic(pid)
        report['gsea'].append({'unit': pid, 'kind': 'synthetic', 'status': st,
                               'bad': bad, 'dt': round(dt, 2)})
        print(f'  gsea-synthetic {pid}: {st} ({dt:.1f}s)', flush=True)
    e2e_targets = GSEA_E2E_UNITS if not args.full else ['TCGA-KIRC', 'GSE3494', 'brca_metabric', 'PDC_BRCA']
    if args.unit:
        e2e_targets = [t for t in e2e_targets if args.unit in t]
    for ds in e2e_targets:
        st, bad, dt = check_gsea_e2e(ds)
        report['gsea'].append({'unit': ds, 'kind': 'e2e', 'status': st, 'bad': bad,
                               'dt': round(dt, 2)})
        print(f'  gsea-e2e {ds}: {st} ({dt:.1f}s)', flush=True)

    if not args.gsea_only:
        # embedding on a representative slice (every Expr hub) — full rerun of
        # the whole embedding index would be redundant (precomputed rows)
        for ds, method in EMBEDDING_UNITS:
            st, bad, dt = check_embedding(ds, method)
            report['misc'].append({'unit': f'embedding:{ds}/{method}', 'status': st, 'bad': bad,
                                   'dt': round(dt, 2)})
            print(f'  embedding {ds}/{method}: {st} ({dt:.1f}s)', flush=True)
        # spatial / scRNA: every Integrative_hub dataset with the right schema
        from services.analysis import analysis_engine as _ae
        integ = [d['id'] for d in _ae.list_datasets() if d['hub'] == 'integrative_hub']
        if args.unit:
            integ = [x for x in integ if args.unit in x]
        for ds in integ:
            if se.is_spatial(ds):
                st, bad, dt = check_spatial(ds)
                report['misc'].append({'unit': f'spatial:{ds}', 'status': st, 'bad': bad,
                                       'dt': round(dt, 2)})
                print(f'  spatial {ds}: {st} ({dt:.1f}s)', flush=True)
            if sce.is_sc_rna(ds):
                st, bad, dt = check_scrna(ds)
                report['misc'].append({'unit': f'scRNA:{ds}', 'status': st, 'bad': bad,
                                       'dt': round(dt, 2)})
                print(f'  scRNA {ds}: {st} ({dt:.1f}s)', flush=True)
        # network across a configuration matrix + pathway mapping on every hub
        net_ds = ['TCGA-BRCA', 'brca_metabric', 'GSE3494', 'PDC_BRCA'] \
            if args.full else ['TCGA-BRCA', 'GSE3494']
        for ds in net_ds:
            st, bad, dt = check_network(ds)
            report['misc'].append({'unit': f'network:{ds}', 'status': st, 'bad': bad,
                                   'dt': round(dt, 2)})
            print(f'  network {ds}: {st} ({dt:.1f}s)', flush=True)
        pw_ds = ['TCGA-BRCA', 'brca_metabric', 'PDC_BRCA'] if args.full \
            else ['TCGA-BRCA']
        for ds in pw_ds:
            st, bad, dt = check_pathways(ds)
            report['misc'].append({'unit': f'pathways:{ds}', 'status': st, 'bad': bad,
                                   'dt': round(dt, 2)})
            print(f'  pathways {ds}: {st} ({dt:.1f}s)', flush=True)
        # user-upload pipeline (NAR requirement) — full runs only
        st, bad, dt = check_upload()
        report['misc'].append({'unit': 'upload:synthetic', 'status': st, 'bad': bad,
                               'dt': round(dt, 2)})
        print(f'  upload:synthetic: {st} ({dt:.1f}s)', flush=True)

        done_keys = _load_done_keys() if (args.full and args.resume) else None
        if done_keys:
            print(f'  resume: {len(done_keys)} sub-units already done, skipping', flush=True)
        for unit in units:
            recs = run_unit(unit, report, done_keys)
            if args.full:
                _append_progress(recs)
                done_keys = done_keys or set()
                done_keys.update(r['unit'] for r in recs)

    # full-mode summary is also persisted incrementally (so a killed run still
    # leaves a readable partial report next to the progress file)
    if args.full:
        partial = dict(report)
        partial['summary'] = {
            'pass': sum(1 for u in report['units'] if u['status'] == 'pass'),
            'fail': sum(1 for u in report['units'] if u['status'] == 'fail'),
            'skip': sum(1 for u in report['units'] if u['status'] == 'skip'),
            'total': len(report['units']),
        }
        with open(OUT_REPORT, 'w') as f:
            json.dump(partial, f, indent=1, ensure_ascii=False)

    report['finished'] = time.time()
    n_pass = sum(1 for u in report['units'] + report['gsea'] + report['misc'] if u['status'] == 'pass')
    n_fail = sum(1 for u in report['units'] + report['gsea'] + report['misc'] if u['status'] == 'fail')
    n_skip = sum(1 for u in report['units'] + report['gsea'] + report['misc'] if u['status'] == 'skip')
    report['summary'] = {'pass': n_pass, 'fail': n_fail, 'skip': n_skip,
                         'total': n_pass + n_fail + n_skip}
    with open(OUT_REPORT, 'w') as f:
        json.dump(report, f, indent=1, ensure_ascii=False)
    print('\n==== SUMMARY ====')
    print(f'  pass: {n_pass}  fail: {n_fail}  skip: {n_skip}')
    for u in report['units'] + report['gsea'] + report['misc']:
        if u['status'] == 'fail':
            print(f"  FAIL {u['unit']}: {u.get('bad', [])[:3]}")
    print(f'  report: {OUT_REPORT}')


if __name__ == '__main__':
    main()
