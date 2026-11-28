# -*- coding: utf-8 -*-
"""
ocea/engine.py -- OCEA core algorithms (mirrors Perl CRE2PPM::ExploreOmicsChangeClinRelevance).

Per-cancer x per-omics(Expr/Meth/CNA/MUT) x per-clinical-feature -> 2x2 Fisher enrichment test.

Grouping rules (Divide2HighandLow):
  Expr/Meth: median split, High>=median, Low<median
  CNA: amp>=1, del<=-1, neutral merged into smaller group; skip if alteration rate <5%
  MUT: mutated=High, not=Low (independent/co-occurrence/mutual-exclusion); skip if rate <5%

Clinical grouping (ClinLevelsAssign):
  HASH rules: High matches regex, Low = complement of High (unknown excluded)
  Multilevel: one-vs-others
  Continuous: median split (TMB/Age)
  Survival: Cox regression (OS/DSS/PFI)
"""
from .stats import fisher_2x2, hypergeometric_pvalue, median_split, cox_univariate
from .clean import _to_float
import re

# HASH rules: High patterns, Low = complement of High
CLIN_RULES = {
    'pT':       {'High': ['T3', 'T4'], 'label': ('T1-2', 'T3-4')},
    'cT':       {'High': ['T3', 'T4'], 'label': ('cT1-2', 'cT3-4')},
    'pN':       {'High': ['N1', 'N2', 'N3', 'N4'], 'label': ('N0', 'N1+')},
    'cN':       {'High': ['N1', 'N2', 'N3', 'N4'], 'label': ('cN0', 'cN1+')},
    'pM':       {'High': ['M1'], 'label': ('M0', 'M1')},
    'cM':       {'High': ['M1'], 'label': ('cM0', 'cM1')},
    'pStage':   {'High': ['III', 'IV'], 'label': ('StageI-II', 'StageIII-IV')},
    'cStage':   {'High': ['III', 'IV'], 'label': ('cStageI-II', 'cStageIII-IV')},
    'mosaokaStage': {'High': ['III', 'IV'], 'label': ('MasaokaI-II', 'MasaokaIII-IV')},
    'Grade':    {'High': ['G3', 'G4', 'high'], 'low_is_word': True, 'label': ('G1-2', 'G3-4')},
    'Gender':   {'High': ['male', 'm'], 'Low': ['female', 'f'], 'word': True,
                 'label': ('Female', 'Male')},
    'BRCA.er_status':   {'High': ['pos'], 'Low': ['neg'], 'label': ('ER_neg', 'ER_pos')},
    'BRCA.pr_status':   {'High': ['pos'], 'Low': ['neg'], 'label': ('PR_neg', 'PR_pos')},
    'BRCA.her2_status': {'High': ['pos'], 'Low': ['neg'], 'label': ('HER2_neg', 'HER2_pos')},
    'margin_status':    {'High': ['positive'], 'Low': ['negative'], 'label': ('Margin_neg', 'Margin_pos')},
    'HNSC.HPVp16':      {'High': ['pos'], 'Low': ['neg']},
    'HNSC.HPVish':      {'High': ['pos'], 'Low': ['neg']},
    'HNSC.AmplificationEGFR': {'High': ['amplified'], 'Low': ['unamplified']},
    'LGG.MutantLDH1':   {'High': ['yes'], 'Low': ['no']},
    'PRAD.BiochemicalRecurrence': {'High': ['yes'], 'Low': ['no']},
    'COADREAD.MicrosatelliteInstability': {'High': ['yes'], 'Low': ['no']},
    # ── pan-cancer / immune-prognostic binary features ──
    # MSI_TYPE: MSI-H/High = High, MSS/MSI-L/stable = Low (immune-relevant)
    'MSI_TYPE':     {'High': ['msi-h', 'msi h', 'high', 'instable', 'unstable'],
                     'Low': ['mss', 'msi-l', 'low', 'stable', 'microsatellite stable'],
                     'label': ('MSS', 'MSI-H')},
    # FACETS_WGD: whole-genome doubling boolean (1/yes/true = High)
    'FACETS_WGD':   {'High': ['1', 'yes', 'true', 'present'], 'Low': ['0', 'no', 'false', 'absent'],
                     'label': ('NoWGD', 'WGD')},
    # HLA LOH: allele-specific HLA loss-of-heterozygosity (immune escape)
    # values seen: 'Loss'/'Unchanged' (FACETS) or 1/0
    'HLA_A1_LOH':   {'High': ['loss', '1', 'yes', 'true'], 'Low': ['unchanged', '0', 'no', 'false'], 'label': ('HLA-A1 noLOH', 'HLA-A1 LOH')},
    'HLA_A2_LOH':   {'High': ['loss', '1', 'yes', 'true'], 'Low': ['unchanged', '0', 'no', 'false'], 'label': ('HLA-A2 noLOH', 'HLA-A2 LOH')},
    'HLA_B1_LOH':   {'High': ['loss', '1', 'yes', 'true'], 'Low': ['unchanged', '0', 'no', 'false'], 'label': ('HLA-B1 noLOH', 'HLA-B1 LOH')},
    'HLA_B2_LOH':   {'High': ['loss', '1', 'yes', 'true'], 'Low': ['unchanged', '0', 'no', 'false'], 'label': ('HLA-B2 noLOH', 'HLA-B2 LOH')},
    'HLA_C1_LOH':   {'High': ['loss', '1', 'yes', 'true'], 'Low': ['unchanged', '0', 'no', 'false'], 'label': ('HLA-C1 noLOH', 'HLA-C1 LOH')},
    'HLA_C2_LOH':   {'High': ['loss', '1', 'yes', 'true'], 'Low': ['unchanged', '0', 'no', 'false'], 'label': ('HLA-C2 noLOH', 'HLA-C2 LOH')},
    # SMOKING_STATUS: ever/former/current = High, never = Low
    'SMOKING_STATUS': {'High': ['current', 'former', 'ever', 'smoker', 'yes'],
                       'Low': ['never', 'no', 'non-smoker', 'non smoker'],
                       'label': ('Never', 'Ever')},
    # vital_status: deceased = High (event), alive = Low
    'vital_status': {'High': ['deceased', 'dead', '1'], 'Low': ['alive', '0'],
                     'label': ('Alive', 'Deceased')},
    # Disease_State / Stage presence helpers handled via generic multilevel path.
}

# continuous clinical features (median split)
CONTINUOUS_CLIN = ['TMB', 'TMB_all', 'Age', 'SmokingPackYears',
                   'lymph_positive', 'lymph_examined',
                   'UCEC-UCS.TumorInvasionPercent',
                   # ── pan-cancer / immune-prognostic continuous features ──
                   'MUTATION_COUNT', 'TMB_NONSYNONYMOUS', 'TMB_SCORE',
                   'FRACTION_GENOME_ALTERED', 'FGA',
                   'TUMOR_PURITY', 'FACETS_PURITY', 'PURITY', 'PURITY_ESTIMATE',
                   'MSI_SCORE',
                   'Age', 'AGE_AT_DX', 'AGE_AT_SURGERY', 'AGE_AT_SEQUENCING',
                   'NLR', 'BMI', 'Albumin', 'Platelets', 'HGB', 'FCNA', 'Pack_years',
                   'HED', 'MET_COUNT', 'MET_SITE_COUNT', 'PLOIDY', 'FACETS_PLOIDY',
                   'MUTATION_LOAD', 'TUMOR_SIZE', 'GLOH', 'GENOME_LOH']

# survival endpoints
SURVIVAL_ENDPOINTS = ['OS', 'DSS', 'PFI']


def _norm(v):
    if v is None:
        return None
    s = str(v).strip()
    if not s or s.lower() in ('na', 'nan', 'unknown', 'not available', 'not reported',
                              'not collected', 'n/a', '#n/a', '[not available]',
                              '[not applicable]', '[not evaluated]', '[unknown]'):
        return None
    return s


def rule_labels(rule):
    """CLIN_RULES entry -> (Low group display name, High group display name)."""
    return rule.get('label', ('clinLow', 'clinHigh'))


def _match_token(pat, sl, word=False):
    """Match pattern against the lowercased value. `word=True` requires whole-word
    boundaries (prevents 'male' matching inside 'female'); otherwise substring
    match. Patterns ending in a digit require next char non-digit (avoid 'T3'
    matching 'T30'), while a following letter is fine ('T3' matches 'T3a')."""
    p = pat.lower()
    if word:
        return re.search(rf'(?<![a-z0-9]){re.escape(p)}(?![a-z0-9])', sl) is not None
    if p not in sl:
        return False
    if p[-1].isdigit():
        i = sl.find(p) + len(p)
        if i < len(sl) and sl[i].isdigit():
            return False
    return True


def match_clin(value, rule):
    """HASH rule: match High -> High; otherwise (not unknown) Low (complement). Returns 'High'/'Low'/None."""
    s = _norm(value)
    if s is None:
        return None
    sl = s.lower()
    low = rule.get('Low')
    word = rule.get('word', False)
    for h in rule['High']:
        if _match_token(h, sl, word):
            return 'High'
    if low:
        for l in low:
            if _match_token(l, sl, word):
                return 'Low'
        return None
    return 'Low'


def _median(vals):
    vals = sorted(vals)
    n = len(vals)
    if n % 2:
        return vals[n // 2]
    return (vals[n // 2 - 1] + vals[n // 2]) / 2


def classify_continuous(values, cutoff=None):
    """Continuous: >=cutoff or own median -> High. values: {pat: value}."""
    vals = [x for x in (_to_float(v) for v in values.values()) if x is not None]
    if not vals:
        return {}
    med = cutoff if cutoff is not None else _median(vals)
    out = {}
    for p, v in values.items():
        x = _to_float(v)
        if x is not None:
            out[p] = 'High' if x >= med else 'Low'
    return out


# omics grouping
# ───────────────────────────────────────────────────────────────
def group_omics_expr(values):
    """Expression/methylation: median split. values: {sample: value} -> {sample: 'High'/'Low'}"""
    labels = median_split(list(values.values()))
    return dict(zip(values.keys(), labels))


def group_omics_cna(values):
    """
    CNA: dominant altered class (amp or del) is High, rest (incl neutral) is Low;
    skip if alteration rate <5% (returns ({}, label)).
    Returns (groups, label) - label 'CNA amp' (amp-dominant) or 'CNA del' (del-dominant).
    values: {sample: gistic_call(float)}
    """
    amp = {s for s, v in values.items() if v >= 1}
    dele = {s for s, v in values.items() if v <= -1}
    neutral = {s for s, v in values.items() if -1 < v < 1}
    if (len(amp) + len(dele)) / max(1, len(values)) < 0.05:
        return {}, 'CNA'
    if len(amp) >= len(dele):
        high, low, label = amp, (dele | neutral), 'CNA amp'
    else:
        high, low, label = dele, (amp | neutral), 'CNA del'
    out = {}
    for s in values:
        out[s] = 'High' if s in high else ('Low' if s in low else None)
    return {s: g for s, g in out.items() if g}, label


def group_omics_mut(mutated_patients, all_patients):
    """Mutation: mutated=High. mutated_patients is the qualifying patient set."""
    return {p: ('High' if p in mutated_patients else 'Low') for p in all_patients}


# 2x2 enrichment
# ───────────────────────────────────────────────────────────────
def build_2x2(omics_groups, clin_groups):
    """[[omicsLow&clinLow, omicsLow&clinHigh],[omicsHigh&clinLow, omicsHigh&clinHigh]]"""
    table = [[0, 0], [0, 0]]
    n = 0
    for s, om in omics_groups.items():
        cl = clin_groups.get(s)
        if cl is None:
            continue
        row = 0 if om == 'Low' else 1
        col = 0 if cl == 'Low' else 1
        table[row][col] += 1
        n += 1
    return table, n


def _report_info(table, omics, clin_labels=('clinLow', 'clinHigh')):
    """Info string of Perl ReportInfoAndPvals."""
    cl0, cl1 = clin_labels
    return (f'{omics}Low_in_{cl0}:{table[0][0]};{omics}Low_in_{cl1}:{table[0][1]};'
            f'{omics}High_in_{cl0}:{table[1][0]};{omics}High_in_{cl1}:{table[1][1]};'
            f'N:{sum(sum(r) for r in table)}')


def _hypergeom(table):
    """Perl-style hypergeometric p (by OR direction), informational only."""
    a = table[1][1]   # omicsHigh & clinHigh
    b = table[0][1]   # omicsLow & clinHigh
    c = table[1][0]   # omicsHigh & clinLow
    d = table[0][0]   # omicsLow & clinLow
    M = a + b + c + d
    n = a + b
    if a > 0 and (a * d) > (b * c):   # OR>1
        N = table[0][0] + table[0][1]
        return hypergeometric_pvalue(a, n, N, M)
    elif c > 0 and (a * d) < (b * c):  # OR<1
        N = table[0][0] + table[1][0]
        return hypergeometric_pvalue(c, n, N, M)
    return 1.0


def enrich_2x2(omics_groups, clin_groups, omics='Expr', clin_labels=('clinLow', 'clinHigh')):
    """2x2 Fisher enrichment (two-sided p). Returns dict or None (any row zero / too few samples)."""
    table, n = build_2x2(omics_groups, clin_groups)
    r0 = table[0][0] + table[0][1]
    r1 = table[1][0] + table[1][1]
    if n < 4 or r0 == 0 or r1 == 0:
        return None
    pval, or_, or_ci, ntot = fisher_2x2(table, one_sided=False)
    return {'pval': pval, 'or': or_, 'or_ci': or_ci, 'table': table,
            'detail': _report_info(table, omics, clin_labels)}


def enrich_survival(times, events, groups):
    """Survival: Cox/log-rank. Returns dict or None."""
    if len(times) < 10 or not any(events):
        return None
    p, hr, hr_ci, nh, nl = cox_univariate(times, events, groups)
    return {'pval': p, 'or': hr, 'or_ci': hr_ci, 'detail': f'CoxHR;NHigh:{nh};NLow:{nl}'}
