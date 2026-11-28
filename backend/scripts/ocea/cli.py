# -*- coding: utf-8 -*-
"""
ocea/cli.py -- OCEA (Omics-Clinical Enrichment Analysis) command-line entry.

Usage:
  python -m ocea.cli --cancer BRCA --genes TP53,EGFR --omics Expr \\
      --clin pStage,Grade,Age,TMB,OS
  python -m ocea.cli --cancer TCGA-BRCA --genes TP53 --omics MUT \\
      --clin OS,pStage --mode Independent
  python -m ocea.cli --cancer BRCA --genes TP53 --omics Expr \\
      --clin HALLMARK_EPITHELIAL_MESENCHYMAL_TRANSITION   # exact MSigDB gene set
  python -m ocea.cli --cancer BRCA --genes TP53 --omics Expr \\
      --clin "H:hallmark"    # MSigDB collection nickname -> per-gene-set enrichment

Options:
  --cancer   cancer (legacy like BRCA or project_id like TCGA-BRCA)
  --genes    gene list (comma-separated; multi-gene MUT supports Co-occurrence/Mutual-exclusion)
  --omics    omics type: Expr / Meth / CNA / MUT
  --clin     clinical feature (comma-separated): pStage/Grade/pT/pN/pM/Gender/Age/Race/TMB/OS/
             DSS/PFI/ImmuneSubtype/HRD/purity/RNAss/therapy:XXX/BRCA.er_status/
             margin_status/lymph_positive/... or MSigDB collection nickname (H:hallmark etc.)
  --mode     mutation mode: Independent/Co-occurrence/Mutual-exclusion
  --db-dir   ocea_db directory (default gdc_hub/ocea_db)
  --sample-is-patient  treat each sample as its own individual (no sample->patient
                       normalization). Use for sample-level sources like cBioPortal.
  --out      output file (default stdout)

Statistics:
  - 2x2 enrichment: two-sided Fisher exact test (Pval) + OR + 95% CI
  - survival: univariate Cox HR + log-rank (Pval)
  - MSigDB collection expansion applies Benjamini-Hochberg FDR across the set (FDR column)
  - multilevel clinical (e.g. subtype) tests every level one-vs-others
"""
import os, sys, argparse
import re
sys.stdout.reconfigure(encoding='utf-8')

from .data import OCEAData, patient_of, is_normal_sample, LEGACY_TO_PROJECT
from .engine import (CLIN_RULES, CONTINUOUS_CLIN, SURVIVAL_ENDPOINTS,
                     group_omics_expr, group_omics_cna, group_omics_mut,
                     match_clin, rule_labels, classify_continuous, _median,
                     enrich_2x2, enrich_survival)
from .stats import bh_adjust
from .clean import clean_value, group_key, is_numeric_field, _to_float

# sample->patient normalization disabled by --sample-is-patient (sample-level sources)
SAMPLE_IS_PATIENT = False

# clinical feature name -> clin.feature alias in DB
FEATURE_ALIAS = {
    'pStage': 'stage', 'cStage': 'clinical_stage',
    'Grade': 'grade', 'Gender': 'gender', 'Age': 'age', 'Race': 'race',
}

# PDC proteomics omics type -> OCEAData accessor + DB table
PDC_OMICS = {
    'Prot': 'protein', 'Phospho': 'phospho', 'Acetyl': 'acetyl',
    'Glyco': 'glyco', 'Ubi': 'ubi',
}

# MSigDB collection nickname -> feature prefix (per-gene-set enrichment)
MSIGDB_COLLECTIONS = {
    'H:hallmark': 'HALLMARK_',
    'C1:positional': 'chr',
    'C2:canonical:kegg': 'KEGG_',
    'C2:canonical:reactome': 'REACTOME_',
    'C2:canonical:biocarta': 'BIOCARTA_',
    'C2:canonical:pwid': 'PID_',
    'C5:go:bp': 'GOBP_',
    'C5:go:cc': 'GOCC_',
    'C5:go:mf': 'GOMF_',
}


def expand_msigdb(clin, msig_features):
    """MSigDB collection nickname -> matching-prefix feature list; otherwise as-is."""
    prefix = MSIGDB_COLLECTIONS.get(clin)
    if prefix is None:
        return [clin]
    return sorted(f for f in msig_features if f.startswith(prefix))

def resolve_cancer(cancer):
    c = cancer.upper()
    if c.startswith('TCGA-') or '-' in c:
        return c
    return LEGACY_TO_PROJECT.get(c, cancer)


def collect_omics(data, project, omics, genes, mode):
    """Return {gene_label: (omics_groups{sample:'High'/'Low'}, omics_label)}."""
    if omics in PDC_OMICS:
        out = {}
        for gene in genes:
            vals = getattr(data, PDC_OMICS[omics])(project, gene)
            if not vals:
                print(f'  [!] {gene} no {omics} data', file=sys.stderr)
                continue
            out[gene] = (group_omics_expr(vals), omics)
        return out
    if omics in ('Expr', 'Meth'):
        out = {}
        for gene in genes:
            vals = data.expression(project, gene) if omics == 'Expr' \
                else data.methylation(project, gene)
            if not vals:
                print(f'  [!] {gene} no {omics} data', file=sys.stderr)
                continue
            out[gene] = (group_omics_expr(vals), omics)
        return out
    if omics == 'MUT':
        # mutation table stores upper-case HUGO symbols — normalize here so the
        # membership test below matches (data.mutations also normalizes its query)
        genes = [g.strip().upper() for g in genes]
        muts = data.mutations(project, genes)
        all_pats = data.patients(project)
        label = '-'.join(genes)
        if mode == 'Co-occurrence':
            # all selected genes must be mutated (2+ genes; NOT just the
            # first two — silently dropping the rest would mis-label trios)
            mutated = {p for p, gs in muts.items() if all(g in gs for g in genes)}
        elif mode == 'Mutual-exclusion':
            mutated = {p for p, gs in muts.items()
                       if len(genes) >= 2 and sum(1 for g in genes if g in gs) == 1}
        else:  # Independent
            mutated = {p for p, gs in muts.items() if any(g in gs for g in genes)}
        return {label: (group_omics_mut(mutated, all_pats), 'MUT')}
    if omics == 'CNA':
        out = {}
        for gene in genes:
            vals = data.cna(project, gene)
            if not vals:
                print(f'  [!] {gene} no CNA data', file=sys.stderr)
                continue
            groups, label = group_omics_cna(vals)
            out[gene] = (groups, label)
        return out
    return {}


def main():
    ap = argparse.ArgumentParser(description='OCEA - Omics Clinical Enrichment Analysis')
    ap.add_argument('--cancer', required=True)
    ap.add_argument('--genes', required=True)
    ap.add_argument('--omics', required=True,
                    choices=['Expr', 'Meth', 'CNA', 'MUT', 'Prot', 'Phospho', 'Acetyl', 'Glyco', 'Ubi'])
    ap.add_argument('--clin', required=True)
    ap.add_argument('--mode', default='Independent',
                    choices=['Independent', 'Co-occurrence', 'Mutual-exclusion'])
    ap.add_argument('--db-dir', default='')
    ap.add_argument('--sample-is-patient', action='store_true',
                    help='each sample is its own individual (no sample->patient normalization)')
    ap.add_argument('--out', default='')
    args = ap.parse_args()

    global SAMPLE_IS_PATIENT
    SAMPLE_IS_PATIENT = args.sample_is_patient

    project = resolve_cancer(args.cancer)
    genes = [g.strip() for g in args.genes.split(',') if g.strip()]
    clins = [c.strip() for c in args.clin.split(',') if c.strip()]

    data = OCEAData(db_dir=args.db_dir or None)
    if project not in data.projects():
        print(f'[!] no database for cancer: {project}. available: {", ".join(sorted(data.projects()))}',
              file=sys.stderr)
        return 1
    print(f'# Cancer: {project}   db: {data.db_dir}', flush=True)

    omics_map = collect_omics(data, project, args.omics, genes, args.mode)
    if not omics_map:
        print('[!] no omics groups to analyze', file=sys.stderr)
        return 1

    sig_features = data.sigscore_features(project)
    msig_features = data.blob_features(project, 'msigdb')

    out = sys.stdout
    if args.out:
        out = open(args.out, 'w', encoding='utf-8')
    out.write('#OCEA: Omics-Clinical Enrichment Analysis\n')
    out.write('Gene\tCancer\tOmicschange\tClinEvent\tPval\tFDR\tOR\tORleft\tORright\tDetail\n')

    for gene, (omics_groups, omics_label) in omics_map.items():
        # omics sample -> patient (identity when --sample-is-patient).
        # GDC normal samples (pat-N suffix / TCGA barcode 4th field >= 10) are
        # kept in the DB but excluded from clinical-variable analyses, which
        # are tumor-based by design.
        omics_pat = {}
        for s, g in omics_groups.items():
            if g is None:
                continue
            if not SAMPLE_IS_PATIENT and is_normal_sample(s):
                continue
            p = s if SAMPLE_IS_PATIENT else patient_of(s)
            if p:
                omics_pat[p] = g

        for clin in clins:
            feats = expand_msigdb(clin, msig_features)
            rows = []          # [(feature, (pval, or_, or_ci, detail))]
            for real_clin in feats:
                for res in _run_one_clin(data, project, omics_label, real_clin,
                                         omics_pat, sig_features, msig_features):
                    rows.append((real_clin, res))
            # MSigDB collection expansion: BH FDR across the whole set
            fdr_of = None
            if len(rows) > 1 and MSIGDB_COLLECTIONS.get(clin):
                qs = bh_adjust([r[1][0] for r in rows])
                fdr_of = dict(zip([r[0] for r in rows], qs))
            for real_clin, (pval, or_, or_ci, detail) in rows:
                fdr = fdr_of.get(real_clin, pval) if fdr_of else pval
                out.write(f'{gene}\t{project}\t{omics_label}\t{real_clin}\t'
                          f'{pval:.4g}\t{fdr:.4g}\t{or_:.4g}\t{or_ci[0]:.4g}\t{or_ci[1]:.4g}\t{detail}\n')
                out.flush()
    if args.out:
        out.close()
    return 0


def _canonical_clin(name):
    """Normalize clinical feature to canonical case for dispatch (age->Age, os->OS, pstage->pStage...)."""
    lc = name.lower()
    if lc == 'pfs':                     # PFS == PFI (same progression-free survival endpoint)
        return 'PFI'
    for k in list(SURVIVAL_ENDPOINTS) + list(CLIN_RULES) + list(CONTINUOUS_CLIN) + list(FEATURE_ALIAS):
        if k.lower() == lc:
            return k
    return name


def _cutoff_labels(med):
    """Clinical continuous split labels that carry the actual cutoff value,
    so the reported 2x2 table / direction shows e.g. 'High (>= 0.35)' instead of
    a vague 'High'."""
    return (f'Low (<{med:.3g})', f'High (≥{med:.3g})')


def _bin_tnm_value(s):
    """Merge a fine-grained TNM/stage value into its clinically meaningful group:
    T1a/T1b -> T1; N1/N2/N3 -> N1+; M1a -> M1; Stage IA/IB -> Stage I.
    Returns the group label, or None when the value is not TNM/stage-shaped."""
    t = str(s).strip().lower()
    m = re.match(r'^(t)(\d)([a-z]?)$', t)
    if m:
        return f'T{int(m.group(2))}'
    m = re.match(r'^(n)(\d)([a-z]?)$', t)
    if m:
        return 'N1+' if int(m.group(2)) >= 1 else 'N0'
    m = re.match(r'^(m)(\d)([a-z]?)$', t)
    if m:
        return 'M1' if int(m.group(2)) >= 1 else 'M0'
    m = re.match(r'^(?:stage\s*)?([ivx]+)([a-z]?)$', t)
    if m and m.group(1) in ('i', 'ii', 'iii', 'iv'):
        return f'Stage {m.group(1).upper()}'
    return None


def _bin_tnm_stage(vals_c, feat):
    """Apply TNM/stage value merging to a categorical feature's values.

    Only triggers when (a) the feature name looks like a stage/TNM field and
    (b) at least one value actually changes (immune-cell fields like
    T_CELLS_CD8 never match because their values are not 'T1'/'N2' shaped).
    Returns {patient: merged_value} or None when nothing applies.
    """
    f = (feat or '').lower()
    is_stage_like = ('stage' in f or 'tnm' in f
                     or re.search(r'(^|[^a-z])[tnm](_?stage)?([^a-z]|$)', f) is not None)
    if not is_stage_like:
        return None
    out = {}
    changed = False
    for p, v in vals_c.items():
        b = _bin_tnm_value(v)
        if b is None:
            out[p] = v
        else:
            out[p] = b
            if b != v:
                changed = True
    return out if changed else None


def _run_one_clin(data, project, omics, clin, omics_pat, sig_features, msig_features):
    """Return list of result rows [(pval, or_, or_ci, detail)]; [] if no result."""
    clin = _canonical_clin(clin)
    # survival
    if clin in SURVIVAL_ENDPOINTS:
        surv = data.survival(project, clin)
        times, events, groups = [], [], []
        for p, g in omics_pat.items():
            sv = surv.get(p)
            if sv:
                times.append(sv[0]); events.append(sv[1]); groups.append(g)
        res = enrich_survival(times, events, groups)
        if res is None:
            return []
        return [(res['pval'], res['or'], res['or_ci'], res['detail'])]

    # treatment response (therapy:XXX): response(CR/PR)=High, non-response(SD/PD)=Low
    if clin.startswith('therapy:'):
        vals = data.clinical_values(project, clin)
        clin_groups = {}
        for p, v in vals.items():
            s = str(v).lower()
            if any(k in s for k in ('complete', 'partial')):
                clin_groups[p] = 'High'
            elif any(k in s for k in ('stable', 'progressive')):
                clin_groups[p] = 'Low'
        res = enrich_2x2(omics_pat, clin_groups, omics,
                         clin_labels=('Non-responder (SD/PD)', 'Responder (CR/PR)'))
        return [] if res is None else [(res['pval'], res['or'], res['or_ci'], res['detail'])]

    feat = FEATURE_ALIAS.get(clin, clin)

    # continuous (TMB/Age)
    if clin in CONTINUOUS_CLIN:
        vals = data.clinical_values(project, feat)
        nums = [x for x in (_to_float(v) for v in vals.values()) if x is not None]
        if not nums:
            return []
        med = _median(nums)
        clin_groups = classify_continuous(vals, cutoff=med)
        res = enrich_2x2(omics_pat, clin_groups, omics, clin_labels=_cutoff_labels(med))
        return [] if res is None else [(res['pval'], res['or'], res['or_ci'], res['detail'])]

    # HASH rules
    if clin in CLIN_RULES:
        rule = CLIN_RULES[clin]
        vals = data.clinical_values(project, feat)
        clin_groups = {p: match_clin(v, rule) for p, v in vals.items()}
        clin_groups = {p: g for p, g in clin_groups.items() if g}
        res = enrich_2x2(omics_pat, clin_groups, omics, clin_labels=rule_labels(rule))
        return [] if res is None else [(res['pval'], res['or'], res['or_ci'], res['detail'])]

    # sigscore numeric score: median split
    if clin in sig_features:
        vals = data.sigscore(project, clin)
        vals_pat = {}
        for s, v in vals.items():
            if not SAMPLE_IS_PATIENT and is_normal_sample(s):
                continue
            p = s if SAMPLE_IS_PATIENT else patient_of(s)
            if p:
                vals_pat[p] = v
        nums = [x for x in (_to_float(v) for v in vals_pat.values()) if x is not None]
        if not nums:
            return []
        med = _median(nums)
        clin_groups = classify_continuous(vals_pat, cutoff=med)
        res = enrich_2x2(omics_pat, clin_groups, omics, clin_labels=_cutoff_labels(med))
        return [] if res is None else [(res['pval'], res['or'], res['or_ci'], res['detail'])]

    # msigdb BLOB numeric score (MSigDB ssGSEA): median split
    if clin in msig_features:
        vals = data.msigdb(project, clin)
        vals_pat = {}
        for s, v in vals.items():
            if not SAMPLE_IS_PATIENT and is_normal_sample(s):
                continue
            p = s if SAMPLE_IS_PATIENT else patient_of(s)
            if p:
                vals_pat[p] = v
        nums = [x for x in (_to_float(v) for v in vals_pat.values()) if x is not None]
        if not nums:
            return []
        med = _median(nums)
        clin_groups = classify_continuous(vals_pat, cutoff=med)
        res = enrich_2x2(omics_pat, clin_groups, omics, clin_labels=_cutoff_labels(med))
        return [] if res is None else [(res['pval'], res['or'], res['or_ci'], res['detail'])]

    # other: multilevel clinical feature -> every level one-vs-others.
    # Values are fully standardized by clean_value (hand dictionaries -> deterministic
    # rules -> identity); group_key then collapses case/punctuation deterministically.
    # No typo guessing: every value has exactly one canonical form.
    vals = data.clinical_values(project, feat)
    vals_c = {}
    for p, v in vals.items():
        cv = clean_value(v, feat)
        if cv is None:
            continue
        vals_c[p] = cv
    if not vals_c:
        print(f'  [#] {clin}: no clinical data', file=sys.stderr)
        return []
    # numeric field -> continuous median split
    if is_numeric_field(list(vals_c.values())):
        vals_num = {p: f for p, c in vals_c.items() if (f := _to_float(c)) is not None}
        med = _median(sorted(vals_num.values()))
        clin_groups = classify_continuous(vals_num, cutoff=med)
        res = enrich_2x2(omics_pat, clin_groups, omics, clin_labels=_cutoff_labels(med))
        return [] if res is None else [(res['pval'], res['or'], res['or_ci'], res['detail'])]
    # TNM / stage value merging (T1a/T1b -> T1, N1/N2 -> N1+, Stage IA -> Stage I)
    # so fine-grained sub-stages collapse into clinically meaningful groups
    # instead of each raw level getting its own one-vs-rest row.
    binned = _bin_tnm_stage(vals_c, feat)
    if binned is not None:
        vals_c = binned
    # categorical field -> group by canonical key (case/punctuation-insensitive)
    by_key = {}
    for p, cv in vals_c.items():
        by_key.setdefault(group_key(cv), set()).add(p)
    keys = sorted(by_key)
    # 2-level features: the complement is the OTHER named category (e.g.
    # Gender -> Male vs Female), so the 2x2 table can name it explicitly.
    # Multi-level features: one-vs-rest -> complement shown as 'Other'.
    two_sided = len(keys) == 2
    out = []
    for k in keys:
        grp = by_key[k]
        display = next(cv for p, cv in vals_c.items() if p in grp)
        clin_groups = {p: ('High' if p in grp else 'Low') for p in vals_c}
        if two_sided:
            # binary feature: the mirrored direction is the SAME 2x2 table
            # (identical Fisher p, reciprocal OR) — one row is enough and keeps
            # the global BH-FDR correction honest (no duplicated p-values).
            if k != keys[0]:
                continue
            other = next(kk for kk in keys if kk != k)
            other_display = next(cv for p, cv in vals_c.items() if p in by_key[other])
            labels = (other_display, display)
        else:
            labels = ('Other', display)
        res = enrich_2x2(omics_pat, clin_groups, omics, clin_labels=labels)
        if res is None:
            continue
        out.append((res['pval'], res['or'], res['or_ci'], res['detail']))
    return out


def _norm_lv(v):
    s = str(v).strip()
    if not s or s.lower() in ('na', 'unknown', 'n/a', '#n/a', '[not available]',
                              '[not applicable]', '[unknown]'):
        return None
    return s


if __name__ == '__main__':
    sys.exit(main())
