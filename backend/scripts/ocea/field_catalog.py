# -*- coding: utf-8 -*-
"""build_field_catalog.py -- generate field_meta + _catalog.sqlite for any OCEA db directory.

Every OCEA per-project sqlite shares clin(patient, feature, value). This tool derives,
per project, a field catalog (feature -> type / n_samples / n_unique / top values) into a
`field_meta` table, and a cross-project `_catalog.sqlite` in the same directory.

This makes GDC / PDC / cBioPortal OCEA dbs uniformly browsable: pick a project -> read its
`field_meta` to list available clinical fields (incl. DSA) with type + distribution; the
catalog tells which projects each field belongs to.

Usage:
  python build_field_catalog.py --dir E:\\Database_Kidis\\gdc_hub\\ocea_db
  python build_field_catalog.py --dir <dir1> --dir <dir2> ...
"""
import os, sys, sqlite3, json, argparse
from collections import Counter

sys.stdout.reconfigure(encoding='utf-8')

SURVIVAL_FEATS = {'OS', 'DSS', 'PFI'}
TIME_FEATS = {'OS.months', 'DSS.months', 'PFS.months'}
FIELD_META_DDL = ('CREATE TABLE IF NOT EXISTS field_meta('
                  'feature TEXT PRIMARY KEY, ftype TEXT, '
                  'n_samples INTEGER, n_unique INTEGER, top_values TEXT)')
# v2: n_valid (patients with a non-NA value after cleaning) added for the
# clinical-variable picker — old tables are ALTERed in build_field_meta.
FIELD_META_DDL_V2 = ('ALTER TABLE field_meta ADD COLUMN n_valid INTEGER')
LAYER_STATS_DDL = ('CREATE TABLE IF NOT EXISTS layer_stats('
                   'dataset TEXT, layer TEXT, n_rows INTEGER, n_samples INTEGER, '
                   'max_valid INTEGER, analyzable INTEGER, '
                   'PRIMARY KEY(dataset, layer))')

# BLOB storage format per omics table (dtype, missing sentinel) — mirrors
# services/analysis_engine._OMICS_BLOB. A layer is analysable when at least one
# feature has >= MIN_VALID_SAMPLES non-missing samples (the multi-gene z-score
# floor). Offline check: computed once at catalog build time, stored in
# layer_stats, read by the runtime catalog scan (no runtime BLOB decoding).
_OMICS_BLOB = {
    'expr': ('<i4', -2147483648), 'methy': ('<i2', -32768), 'cna': ('<i2', -32768),
    'protein': ('<i2', -32768), 'phospho': ('<i2', -32768), 'acetyl': ('<i2', -32768),
    'glyco': ('<i2', -32768), 'ubi': ('<i2', -32768),
}
MIN_VALID_SAMPLES = 10

# value normalization for a more compact top-value distribution (keeps multilevel
# one-vs-others analysis from being split by trivial variants)
BOOL_MAP = {'yes': 'Yes', 'no': 'No', 'y': 'Yes', 'n': 'No',
            'true': 'Yes', 'false': 'No', 'present': 'Yes', 'absent': 'No'}
GENDER_MAP = {'m': 'Male', 'f': 'Female', 'male': 'Male', 'female': 'Female'}
NA_LOW = {'', 'na', 'n/a', '#n/a', 'nan', 'none', 'null', 'unknown', '-', '--',
          'not available', 'not reported', 'not collected', 'not applicable',
          'not evaluated', '[not available]', '[not applicable]', '[not evaluated]',
          '[unknown]'}


def norm_value(v):
    s = str(v).strip().strip('"').strip()
    low = s.lower().strip()
    if not s or low in NA_LOW:
        return None
    s2 = ' '.join(s.split())
    low2 = ' '.join(low.split())
    if low2 in GENDER_MAP:
        return GENDER_MAP[low2]
    if low2 in BOOL_MAP:
        return BOOL_MAP[low2]
    return s2


def _classify_ftype(values):
    """Field type for grouping suggestions: continuous / boolean / categorical."""
    uniq = set(values)
    n = len(uniq)
    if n <= 1:
        return 'categorical'
    num = 0
    for v in values:
        try:
            float(v)
            num += 1
        except (TypeError, ValueError):
            break
    if num == len(values):
        return 'continuous'
    if all(v in ('Yes', 'No') for v in values):
        return 'boolean'
    return 'categorical'


def build_field_meta(db_path):
    """Create/refresh field_meta in one project sqlite. Returns n_features.
    v2: n_valid column — patients with a non-NA value after norm_value
    cleaning (the runtime clinical picker filters variables below the
    analysis floor, so a variable that is all-NA must not be offered)."""
    con = sqlite3.connect(db_path)
    con.execute(FIELD_META_DDL)
    con.execute('DELETE FROM field_meta')
    cols = {r[1] for r in con.execute('PRAGMA table_info(field_meta)')}
    if 'n_valid' not in cols:
        con.execute(FIELD_META_DDL_V2)
    try:
        feats = [r[0] for r in con.execute('SELECT DISTINCT feature FROM clin').fetchall()]
    except sqlite3.OperationalError:
        con.close()
        return 0
    rows = []
    for feat in feats:
        try:
            vals = [r[0] for r in con.execute(
                'SELECT DISTINCT value FROM clin WHERE feature=?', (feat,)).fetchall()]
            if not vals:
                continue
            n_sam = con.execute('SELECT COUNT(DISTINCT patient) FROM clin WHERE feature=?',
                                (feat,)).fetchone()[0]
            # n_valid = patients whose value survives norm_value (NA markers
            # like 'unknown' / 'n/a' do NOT count) — the runtime picker filter
            valid_pats = set()
            for p, v in con.execute(
                    'SELECT patient, value FROM clin WHERE feature=?', (feat,)).fetchall():
                if norm_value(v) is not None:
                    valid_pats.add(p)
            n_valid = len(valid_pats)
        except sqlite3.OperationalError:
            continue
        if feat in SURVIVAL_FEATS:
            ftype = 'survival'
        elif feat in TIME_FEATS:
            ftype = 'continuous'
        else:
            ftype = _classify_ftype(vals)
        allvals = [norm_value(v) for v, in con.execute(
            'SELECT value FROM clin WHERE feature=?', (feat,)).fetchall()]
        allvals = [v for v in allvals if v]
        top = Counter(allvals).most_common(8)
        rows.append((feat, ftype, n_sam, len(set(allvals)),
                     json.dumps(top, ensure_ascii=False), n_valid))
    con.executemany('INSERT INTO field_meta VALUES(?,?,?,?,?,?)', rows)
    con.commit()
    con.close()
    return len(rows)


def build_catalog(db_dir):
    """Cross-project catalog: feature -> projects + aggregate distribution."""
    agg = {}
    for f in sorted(os.listdir(db_dir)):
        if not f.endswith('.sqlite') or f == '_catalog.sqlite':
            continue
        proj = f[:-7]
        try:
            con = sqlite3.connect(os.path.join(db_dir, f))
            meta = con.execute(
                'SELECT feature, ftype, n_samples, top_values FROM field_meta').fetchall()
            con.close()
        except sqlite3.OperationalError:
            continue
        for feat, ftype, nsam, top in meta:
            e = agg.setdefault(feat, {'ftypes': [], 'projects': [], 'n_samples': 0,
                                      'top': Counter()})
            e['ftypes'].append(ftype)
            e['projects'].append(proj)
            e['n_samples'] += nsam
            if top:
                try:
                    for v, c in json.loads(top):
                        e['top'][v] += c
                except Exception:
                    pass
    if not agg:
        return 0
    path = os.path.join(db_dir, '_catalog.sqlite')
    if os.path.isfile(path):
        os.remove(path)
    con = sqlite3.connect(path)
    con.execute('CREATE TABLE field_catalog(feature TEXT PRIMARY KEY, ftype TEXT, '
                'n_projects INTEGER, n_samples_total INTEGER, projects TEXT, global_top TEXT)')
    rows = []
    for feat, e in sorted(agg.items()):
        ft = Counter(e['ftypes']).most_common(1)[0][0]
        rows.append((feat, ft, len(e['projects']), e['n_samples'],
                     json.dumps(sorted(e['projects']), ensure_ascii=False),
                     json.dumps(e['top'].most_common(8), ensure_ascii=False)))
    con.executemany('INSERT INTO field_catalog VALUES(?,?,?,?,?,?)', rows)
    con.commit()
    con.execute('CREATE INDEX IF NOT EXISTS idx_fc_f ON field_catalog(feature)')
    con.commit()
    con.close()
    return len(rows)


def build_layer_stats(db_dir):
    """Per-dataset per-omics-layer analyzability, computed ONCE at catalog
    build time (offline, full BLOB decode — no runtime cost). Writes
    `layer_stats` into <db_dir>/_catalog.sqlite:
      layer  - omics table name (expr / methy / cna / protein / ...)
      n_rows - rows in the table
      n_samples - rows in the matching <layer>_samples table
      max_valid - highest non-missing sample count across decoded features
      analyzable - max_valid >= MIN_VALID_SAMPLES (or long-table mutation)
    The runtime dataset scan reads this table instead of decoding BLOBs
    (services/analysis_engine._scan_one_dataset falls back to decoding only
    for catalogs built before this table existed)."""
    import numpy as np
    path = os.path.join(db_dir, '_catalog.sqlite')
    con = sqlite3.connect(path)
    con.execute(LAYER_STATS_DDL)
    con.execute('DELETE FROM layer_stats')
    rows = []
    for f in sorted(os.listdir(db_dir)):
        if not f.endswith('.sqlite') or f == '_catalog.sqlite':
            continue
        proj = f[:-7]
        try:
            pcon = sqlite3.connect(os.path.join(db_dir, f))
            tables = {r[0] for r in pcon.execute(
                "SELECT name FROM sqlite_master WHERE type='table'")}
        except sqlite3.OperationalError:
            continue
        for layer, (dtype, missing) in _OMICS_BLOB.items():
            if layer not in tables or f'{layer}_samples' not in tables:
                continue
            try:
                n_rows = pcon.execute(f'SELECT count(*) FROM {layer}').fetchone()[0]
                n_sams = pcon.execute(
                    f'SELECT count(*) FROM {layer}_samples').fetchone()[0]
            except sqlite3.OperationalError:
                continue
            if not n_rows or not n_sams:
                continue
            max_valid = 0
            for (b,) in pcon.execute(f'SELECT vals FROM {layer}').fetchall():
                if not b:
                    continue
                arr = np.frombuffer(b, dtype=dtype)
                if arr.size != n_sams:
                    continue
                v = int((arr != missing).sum())
                if v > max_valid:
                    max_valid = v
                    if max_valid >= MIN_VALID_SAMPLES:
                        break   # analyzable — no need to scan the rest
            rows.append((proj, layer, n_rows, n_sams, max_valid,
                         1 if max_valid >= MIN_VALID_SAMPLES else 0))
        # long-table layers (mutation): any row is analyzable
        if 'mutation' in tables:
            try:
                n_rows = pcon.execute('SELECT count(*) FROM mutation').fetchone()[0]
            except sqlite3.OperationalError:
                n_rows = 0
            rows.append((proj, 'mutation', n_rows, 0, 0,
                         1 if n_rows > 0 else 0))
        pcon.close()
    con.executemany('INSERT OR REPLACE INTO layer_stats VALUES(?,?,?,?,?,?)', rows)
    con.commit()
    con.close()
    return len(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dir', action='append', required=True,
                    help='ocea_db directory to annotate (repeatable)')
    args = ap.parse_args()
    for db_dir in args.dir:
        if not os.path.isdir(db_dir):
            print(f'[!] no dir: {db_dir}')
            continue
        n_db = n_feat = 0
        for f in sorted(os.listdir(db_dir)):
            if not f.endswith('.sqlite') or f == '_catalog.sqlite':
                continue
            n = build_field_meta(os.path.join(db_dir, f))
            n_db += 1
            n_feat += n
        n_cat = build_catalog(db_dir)
        n_ls = build_layer_stats(db_dir)
        print(f'{db_dir}: {n_db} projects, {n_feat} field rows, '
              f'catalog {n_cat} features, {n_ls} layer rows '
              f'-> {os.path.join(db_dir, "_catalog.sqlite")}')


if __name__ == '__main__':
    main()
