# -*- coding: utf-8 -*-
"""
ocea/stats.py -- statistical tests (mirrors Perl AttendFunctions / CRE2PPM stats).

Implements:
  - fisher_2x2_one_sided: one-sided Fisher exact test (direction from OR), returns p, OR, OR_ci
  - hypergeometric_pvalue: hypergeometric p-value (combinations)
  - bh_adjust: Benjamini-Hochberg FDR correction
  - median_split: median split
  - cox_survival: univariate/multivariate Cox (lifelines)
"""
import numpy as np
import math
from scipy import stats as scipy_stats


def fisher_2x2(table, one_sided=False):
    """
    Fisher exact test on 2x2 table [[a,b],[c,d]].
    a = omicsLow & clinLow, b = omicsLow & clinHigh
    c = omicsHigh & clinLow, d = omicsHigh & clinHigh
    Returns (pval, or_, or_ci, n_total)
    Two-sided by default. The one_sided branch is retained for backwards
    compatibility ONLY — its "direction from OR" behaviour is post-hoc and
    would systematically under-estimate p (a p-hacking pattern); never call
    it unless the direction was fixed before looking at the data.
    """
    a, b = table[0]
    c, d = table[1]
    # OR: Haldane-Anscombe 0.5 correction whenever ANY cell is zero — the CI
    # (log method) always adds 0.5, so the point estimate must use the same
    # convention or OR=0 lands outside its own interval
    if a == 0 or b == 0 or c == 0 or d == 0:
        or_ = ((a + 0.5) * (d + 0.5)) / ((b + 0.5) * (c + 0.5))
    else:
        or_ = (a * d) / (b * c)

    if one_sided:
        # one-sided: direction from OR (only valid when direction pre-specified)
        if or_ >= 1:
            pval = scipy_stats.fisher_exact(table, alternative='greater')[1]
        else:
            pval = scipy_stats.fisher_exact(table, alternative='less')[1]
    else:
        pval = scipy_stats.fisher_exact(table, alternative='two-sided')[1]

    # confidence interval (log method, 0.5 correction)
    try:
        or_ci = _or_confidence_interval(a, b, c, d)
    except Exception:
        or_ci = (float('nan'), float('nan'))

    n_total = a + b + c + d
    return pval, or_, or_ci, n_total


def _or_confidence_interval(a, b, c, d, alpha=0.05):
    """OR 95% confidence interval (log method, 0.5 correction against zero)."""
    la, lb, lc, ld = a + 0.5, b + 0.5, c + 0.5, d + 0.5
    log_or = math.log((la * ld) / (lb * lc))
    se = math.sqrt(1 / la + 1 / lb + 1 / lc + 1 / ld)
    z = scipy_stats.norm.ppf(1 - alpha / 2)
    return (math.exp(log_or - z * se), math.exp(log_or + z * se))


def hypergeometric_pvalue(k, n, N, M):
    """
    Hypergeometric p-value: P = C(k,N)*C(n-k,M-N)/C(n,M)
    k = overlap count, n = input gene count, N = pathway gene count, M = background gene count
    Returns probability of observing >= k overlaps (upper tail).
    """
    # use scipy hypergeom.sf (upper tail, strict greater)
    rv = scipy_stats.hypergeom(M, N, n)
    # sf(k-1) = P(X >= k)
    return rv.sf(k - 1)


def bh_adjust(pvals):
    """Benjamini-Hochberg FDR correction. Input p-value list, returns adjusted list."""
    pvals = np.asarray(pvals, dtype=float)
    n = len(pvals)
    if n == 0:
        return []
    order = np.argsort(pvals)
    ranked = pvals[order]
    # monotone BH
    adjusted = ranked * n / np.arange(1, n + 1)
    # enforce monotonicity
    adjusted = np.minimum.accumulate(adjusted[::-1])[::-1]
    adjusted = np.minimum(adjusted, 1.0)
    out = np.empty(n)
    out[order] = adjusted
    return out.tolist()


def median_split(values):
    """Return High/Low labels per value (None for missing). High = value >= median."""
    vals = [v for v in values if v is not None and not math.isnan(v)]
    if not vals:
        return [None] * len(values)
    med = float(np.median(vals))
    out = []
    for v in values:
        if v is None or (isinstance(v, float) and math.isnan(v)):
            out.append(None)
        else:
            out.append('High' if v >= med else 'Low')
    return out


def cox_univariate(times, events, groups):
    """
    Univariate Cox: groups are High/Low (or continuous values).
    Returns (p_logrank, hazard_ratio, hr_ci, n_high, n_low).
    """
    try:
        from lifelines import CoxPHFitter
        import pandas as pd
    except ImportError:
        raise RuntimeError('survival analysis requires lifelines/pandas')

    if groups[0] is not None and isinstance(groups[0], str):
        # binary groups
        g = np.array([1 if x == 'High' else 0 for x in groups])
        df = pd.DataFrame({'T': times, 'E': events, 'grp': g})
    else:
        g = np.array(groups, dtype=float)
        df = pd.DataFrame({'T': times, 'E': events, 'grp': g})

    df = df[(df['T'] > 0) & df['T'].notna()]
    if len(df) < 10:
        return float('nan'), float('nan'), (float('nan'), float('nan')), 0, 0

    try:
        cph = CoxPHFitter()
        cph.fit(df, duration_col='T', event_col='E')
        hr = float(np.exp(cph.params_['grp']))
        ci = cph.confidence_intervals_.loc['grp']
        hr_ci = (float(np.exp(ci['95% lower-bound'])), float(np.exp(ci['95% upper-bound'])))
        # log-rank p
        from lifelines.statistics import logrank_test
        mask = df['grp'] > 0
        if mask.sum() > 0 and (~mask).sum() > 0:
            lr = logrank_test(df.loc[mask, 'T'], df.loc[~mask, 'T'],
                              df.loc[mask, 'E'], df.loc[~mask, 'E'])
            p = lr.p_value
        else:
            p = float('nan')
        return p, hr, hr_ci, int(mask.sum()), int((~mask).sum())
    except Exception:
        return float('nan'), float('nan'), (float('nan'), float('nan')), 0, 0
