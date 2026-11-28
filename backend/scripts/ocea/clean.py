# -*- coding: utf-8 -*-
"""
ocea/clean.py -- value cleaning helpers for OCEA clinical analysis.

No per-field mapping table: field_maps.json has been removed by design -- clinical
values are already standardized at the source (parsed sqlite / dsa_field_maps.json).
Only universal rules are applied here: NA-marker exclusion, boolean/gender synonyms,
whitespace collapse. group_key / is_numeric_field / _to_float are used by cli.py for
case/punctuation-insensitive grouping and numeric-field detection.

Usage (from within ocea.cli):
    from .clean import clean_value, group_key, is_numeric_field, _to_float
"""
import re

_PUNCT = re.compile(r'[^a-z0-9]+')
_NA = {'', 'na', 'n/a', '#n/a', 'nan', 'none', 'null', 'unknown', '-', '--',
       'not available', 'not available at this time', 'not reported', 'not collected',
       'not applicable', 'not evaluated', 'not specified', 'not documented', 'not done',
       'not known', 'not found in record', 'not performed', 'not tested', 'not assessed',
       'not assessable', 'not available/not reported', 'inconclusive', 'unavailable',
       'no record', 'no data available', 'no data', 'missing', 'none reported',
       'pending', 'abstraction_pending', 'abstraction pending', 'u', 'n/k',
       '[not available]', '[not applicable]', '[not evaluated]', '[unknown]',
       'unknown/not reported', 'unknown not reported', 'unknown/unknown'}
_BOOL = {'yes': 'Yes', 'no': 'No', 'y': 'Yes', 'n': 'No',
         'true': 'Yes', 'false': 'No', 'present': 'Yes', 'absent': 'No'}
_GENDER = {'m': 'Male', 'f': 'Female', 'male': 'Male', 'female': 'Female'}


def group_key(v):
    """Case/punctuation-insensitive grouping key (whitespace collapsed)."""
    s = str(v).strip().lower()
    s = _PUNCT.sub(' ', s)
    return ' '.join(s.split())


def _to_float(v):
    """Coerce a clinical value to float, tolerating unit/percent/format noise
    ('40%', '$1,000', '1,000', '50.0 ± 1.2'). Returns None when not numeric."""
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip()
    if not s:
        return None
    s = s.replace(',', '').replace('%', '').replace('$', '')
    s = s.split('±')[0]
    s = s.strip().strip('()[]{}"\'')
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


def is_numeric_field(values, threshold=0.95):
    if not values:
        return False
    num = sum(1 for v in values if _to_float(v) is not None)
    return num / len(values) >= threshold


def clean_value(v, feature=None):
    """Canonical value: NA-marker exclusion, boolean/gender synonyms, whitespace
    collapse. Values already standardized upstream are returned as-is."""
    s = str(v).strip().strip('"').strip()
    if not s:
        return None
    low = s.lower()
    gk = group_key(low)
    if low in _NA or (gk and gk in _NA):
        return None
    low2 = ' '.join(low.split())
    if feature and feature.upper() in ('GENDER', 'SEX', 'SEX_MALE_FEMALE') and low2 in _GENDER:
        return _GENDER[low2]
    if low2 in _BOOL:
        return _BOOL[low2]
    return ' '.join(s.split())
