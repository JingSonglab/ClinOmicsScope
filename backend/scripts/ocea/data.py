# -*- coding: utf-8 -*-
"""
ocea/data.py -- data access layer: one sqlite per cancer (gdc_hub/ocea_db/<project>.sqlite).

Values stored as scaled integers (x1000); read back by /1000.
Clinical (patient 12-char barcode), expression/methylation/scores (sample barcode),
mutation (12-char barcode).
"""
import os
import re
import json
import sqlite3
from collections import OrderedDict
import numpy as np

SCALE = 1000.0
MISSING16 = -32768         # methylation int16 sentinel
MISSING32 = -2147483648    # expression int32 sentinel
# (db_dir, project) -> {gene: {patient: value}} (GSEA full matrix)
# Full matrices are large (200-300 MB per TCGA-scale dataset), so the cache
# is a bounded LRU — maxsize entries, least-recently-used evicted; cache hits
# behave exactly as before, an evicted entry is simply recomputed on demand.
_EXPR_MATRIX_CACHE_MAX = 8
_EXPR_MATRIX_CACHE = OrderedDict()
# NOTE: keyed by (db_dir, project) — the same project id exists in several hubs
# (e.g. TARGET-AML in gdc_hub and GEOplus_hub); a project-only key would serve
# one hub's matrix for the other hub's requests.


def _expr_matrix_cache_get(ckey):
    cached = _EXPR_MATRIX_CACHE.get(ckey)
    if cached is not None:
        _EXPR_MATRIX_CACHE.move_to_end(ckey)   # LRU: refresh recency on hit
    return cached


def _expr_matrix_cache_put(ckey, out):
    _EXPR_MATRIX_CACHE[ckey] = out
    _EXPR_MATRIX_CACHE.move_to_end(ckey)
    while len(_EXPR_MATRIX_CACHE) > _EXPR_MATRIX_CACHE_MAX:
        _EXPR_MATRIX_CACHE.popitem(last=False)   # evict least-recently-used

# expr_raw_projects.json records which projects' SOURCE data is raw
# (raw TPM/RSEM/counts x1000) — a data-provenance fact, NOT a statement about
# the stored BLOB scale. GEOplus is RETIRED from read-time conversion (2026-08):
# every GEOplus project, including GSE40912, is log2(TPM+1) in the DB (build
# time + manual update), so no GEOplus project must be converted again.
# The JSON is kept as source-scale documentation only. Other hubs keep the
# mechanism (JSON-driven read-time log2 for raw-stored BLOBs).
_RAW_EXPR_CACHE = {}


def _needs_log2(db_dir, project):
    """Whether `project`'s expression BLOB needs log2(x+1) on read.

    GEOplus_hub is retired: its BLOBs are all log2(TPM+1) already, so it
    always returns False there. For other hubs, True only for projects listed
    in expr_raw_projects.json (source-data provenance) whose stored BLOB is
    still raw-scale — JSON-driven read-time conversion, db never modified.
    """
    if os.path.basename(os.path.dirname(db_dir)) == 'GEOplus_hub':
        return False
    cached = _RAW_EXPR_CACHE.get(db_dir)
    if cached is None:
        try:
            with open(os.path.join(db_dir, 'expr_raw_projects.json')) as f:
                cached = set(json.load(f))
        except Exception:
            cached = set()
        _RAW_EXPR_CACHE[db_dir] = cached
    return project in cached


def _is_sc_rna(con):
    """Integrative_hub scRNA/spatial schema: sample-level expression aggregates
    in `gene_stats` (sample_id, gene, mean_log1p, sd_log1p) and no bulk
    `expr_samples` table. These hubs store raw cell/spot matrices in a sparse
    (gene, nnz, idx, val) `expr` table the bulk engine cannot read, so all
    expression reads go through gene_stats instead."""
    try:
        tables = {r[0] for r in con.execute(
            "SELECT name FROM sqlite_master WHERE type='table'")}
        return 'gene_stats' in tables and 'expr_samples' not in tables
    except sqlite3.OperationalError:
        return False

# cancer name normalization: legacy abbreviation (CDR type) already split by project_id,
# only aliases needed here
LEGACY_TO_PROJECT = {
    'BRCA': 'TCGA-BRCA', 'LUAD': 'TCGA-LUAD', 'LUSC': 'TCGA-LUSC',
    'GBM': 'TCGA-GBM', 'OV': 'TCGA-OV', 'KIRC': 'TCGA-KIRC',
    'KIRP': 'TCGA-KIRP', 'LIHC': 'TCGA-LIHC', 'HNSC': 'TCGA-HNSC',
    'LGG': 'TCGA-LGG', 'THCA': 'TCGA-THCA', 'PRAD': 'TCGA-PRAD',
    'SKCM': 'TCGA-SKCM', 'COAD': 'TCGA-COAD', 'READ': 'TCGA-READ',
    'STAD': 'TCGA-STAD', 'BLCA': 'TCGA-BLCA', 'UCEC': 'TCGA-UCEC',
    'CESC': 'TCGA-CESC', 'PAAD': 'TCGA-PAAD', 'PCPG': 'TCGA-PCPG',
    'ESCA': 'TCGA-ESCA', 'SARC': 'TCGA-SARC', 'TGCT': 'TCGA-TGCT',
    'LAML': 'TCGA-LAML', 'DLBC': 'TCGA-DLBC', 'KICH': 'TCGA-KICH',
    'ACC': 'TCGA-ACC', 'MESO': 'TCGA-MESO', 'UVM': 'TCGA-UVM',
    'UCS': 'TCGA-UCS', 'THYM': 'TCGA-THYM', 'CHOL': 'TCGA-CHOL',
}


class OCEAData:
    def __init__(self, db_dir=None):
        if db_dir:
            self.db_dir = db_dir
        else:
            self.db_dir = os.path.join(
                os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'ocea_db')

    # connection
    # ─────────────────────────────
    def _con(self, project):
        if not project.endswith('.sqlite'):
            project = project + '.sqlite'
        return sqlite3.connect(os.path.join(self.db_dir, project))

    def projects(self):
        return [f[:-7] for f in os.listdir(self.db_dir) if f.endswith('.sqlite')]

    # omics: BLOB wide rows, aligned by samples table
    # ─────────────────────────────
    def _blob_values(self, con, table, key_col, key, samples_table, dtype, missing,
                     scale=SCALE):
        # missing table (e.g. PDC has no 'expr' / GDC has no 'protein') -> empty
        # Case-insensitive key match (COLLATE NOCASE): DB keys keep the HGNC official
        # mixed-case form (e.g. C10orf105), so queries must not depend on case. Requires
        # a NOCASE index (idx_<table>_nocase, see data_hub/add_nocase_indexes.py) to stay
        # index-backed; without it this degrades to a full scan.
        try:
            row = con.execute(
                f'SELECT vals FROM {table} WHERE {key_col} = ? COLLATE NOCASE',
                (key,)).fetchone()
            sams = [r[0] for r in con.execute(
                f'SELECT sample FROM {samples_table} ORDER BY idx').fetchall()]
        except sqlite3.OperationalError:
            return {}
        if row is None or not sams:
            return {}
        arr = np.frombuffer(row[0], dtype=dtype)
        if len(arr) != len(sams):
            # corrupted/desynced BLOB (rebuilt table without rebuilding the blob)
            return {}
        return {s: v / scale for s, v in zip(sams, arr) if v != missing}

    def expression(self, project, gene):
        """{sample_barcode: expression value}. gene is SYMBOL; the match is
        case-insensitive (COLLATE NOCASE) because DB keys keep the HGNC official
        mixed-case form (e.g. C10orf105) while search APIs match case-insensitively.
        Read-time per-project scale conversion (databases are never modified):
        projects listed in <db_dir>/expr_raw_projects.json (raw TPM/RSEM/counts x1000)
        are converted to log2(x+1); everything else is already log2-scaled.

        scRNA/spatial hubs (Integrative_hub) have no expr_samples table: sample-
        level aggregates come from gene_stats (mean_log1p, already log-scaled,
        returned as-is)."""
        gene = gene.strip().upper()
        con = self._con(project)
        try:
            if _is_sc_rna(con):
                return {s: float(v) for s, v in con.execute(
                    'SELECT sample_id, mean_log1p FROM gene_stats '
                    'WHERE gene = ? COLLATE NOCASE', (gene,)).fetchall()}
            vals = self._blob_values(con, 'expr', 'symbol', gene, 'expr_samples',
                                     '<i4', MISSING32)
        finally:
            con.close()
        if not vals:
            return {}
        if _needs_log2(self.db_dir, project):
            return {s: float(np.log2(v + 1.0)) for s, v in vals.items()}
        return vals

    def expression_matrix(self, project):
        """Full expression matrix {gene: {patient: value}} for GSEA — reads every
        row of the expr table in one pass (blob -> int32 -> float, missing sentinel
        dropped, raw projects log2(x+1) converted), mapped to patients, cached for
        the process lifetime."""
        ckey = (self.db_dir, project)
        cached = _expr_matrix_cache_get(ckey)
        if cached is not None:
            return cached
        con = self._con(project)
        try:
            if _is_sc_rna(con):
                # scRNA/spatial: sample-level aggregates, one row per
                # (sample_id, gene) — build {gene: {sample: mean_log1p}}.
                out = {}
                for sid, sym, mean in con.execute(
                        'SELECT sample_id, gene, mean_log1p FROM gene_stats'):
                    out.setdefault(sym, {})[sid] = float(mean)
                _expr_matrix_cache_put(ckey, out)
                return out
            sams = [r[0] for r in con.execute('SELECT sample FROM expr_samples ORDER BY idx')]
            rows = con.execute('SELECT symbol, vals FROM expr').fetchall()
        except sqlite3.OperationalError:
            _expr_matrix_cache_put(ckey, {})
            return {}
        finally:
            con.close()
        needs = _needs_log2(self.db_dir, project)
        # precompute patient ids once (patient_of per sample); the per-gene
        # blob decode below is fully vectorized (mask + numpy float conversion
        # + dict(zip)) — measured ~18x faster than the old per-element loop on
        # TCGA-KIRC (28 s -> 1.6 s for the full 20k-gene matrix)
        pat_of = [patient_of(s) for s in sams]
        pat_arr = np.array(pat_of, dtype=object)
        # GDC normal aliquots (pat-N suffix / TCGA 4th field >= 10) are
        # excluded: the clinical analyses drop them, and a same-patient
        # normal must not override the tumor value in the fold-to-patient
        # step (barcode order puts '11' normals after '01' tumors, so a
        # naive zip would leave the NORMAL expression in the matrix).
        norm_mask = np.array([is_normal_sample(s) for s in sams], dtype=bool)
        out = {}
        for sym, blob in rows:
            arr = np.frombuffer(blob, dtype='<i4')
            m = (arr != MISSING32) & (pat_arr != '') & ~norm_mask
            if not m.any():
                continue
            f = arr[m].astype(np.float64) / SCALE
            if needs:
                f = np.log2(f + 1.0)
            d = dict(zip(pat_arr[m].tolist(), f.tolist()))
            if d:
                out[sym] = d
        _expr_matrix_cache_put(ckey, out)
        return out

    def methylation(self, project, probe):
        """{sample_barcode: beta}. probe is cg..."""
        con = self._con(project)
        try:
            return self._blob_values(con, 'methy', 'probe', probe, 'methy_samples',
                                     '<i2', MISSING16)
        finally:
            con.close()

    def cna(self, project, gene):
        """{sample_barcode: gistic_call}. gene is SYMBOL (GDC) or feature (PDC)."""
        con = self._con(project)
        try:
            # GDC/cBioPortal cna uses 'symbol' as key and stores GISTIC-like
            # calls x1 (-2..2); PDC cna stores CNV log2 ratio scaled x1000
            # (build_pdc_pancan.py multiplies by SCALE=1000) — detect via schema
            # and divide by the matching scale, or PDC values come back 1000x.
            key_col = 'symbol'
            scale = 1.0
            try:
                cols = {r[1] for r in con.execute('PRAGMA table_info(cna)')}
                if 'feature' in cols:
                    scale = 1000.0          # PDC CNV log2 ratio
                    if 'symbol' not in cols:
                        key_col = 'feature'
            except sqlite3.OperationalError:
                pass
            if key_col == 'symbol':
                gene = gene.strip().upper()
            return self._blob_values(con, 'cna', key_col, gene, 'cna_samples',
                                     '<i2', MISSING16, scale=scale)
        finally:
            con.close()

    def msigdb(self, project, feature):
        """{sample_barcode: MSigDB ssGSEA score}. feature is gene set name (stored x10000)."""
        con = self._con(project)
        try:
            return self._blob_values(con, 'msigdb', 'feature', feature, 'msigdb_samples',
                                     '<i2', MISSING16, scale=10000.0)
        finally:
            con.close()

    def blob_features(self, project, table):
        """All feature names of a BLOB table (e.g. msigdb). Empty if table absent."""
        con = self._con(project)
        try:
            return {r[0] for r in con.execute(
                f'SELECT DISTINCT feature FROM {table}').fetchall()}
        except sqlite3.OperationalError:
            return set()
        finally:
            con.close()

    # PDC proteomics: BLOB int16 x1000, aligned by <table>_samples
    # ─────────────────────────────
    def _pdc_omics(self, project, table, feature):
        """Proteomics-layer values for one feature. PDC tables carry BOTH a
        `feature` column (RefSeq accession / peptide|gene|ensg / peptide-site
        key) and a `symbol` column (gene symbol); the whole pipeline searches
        and analyses by gene SYMBOL, so the lookup key column must be detected
        from the schema — hardcoding 'feature' silently returns {} for every
        gene queried by symbol (PDC hub analyses were dead on arrival)."""
        con = self._con(project)
        try:
            key_col = 'feature'
            try:
                cols = {r[1] for r in con.execute(f'PRAGMA table_info({table})')}
                if 'symbol' in cols:
                    key_col = 'symbol'
            except sqlite3.OperationalError:
                pass
            return self._blob_values(con, table, key_col, feature,
                                     f'{table}_samples', '<i2', MISSING16)
        finally:
            con.close()

    def protein(self, project, feature):
        return self._pdc_omics(project, 'protein', feature)

    def phospho(self, project, feature):
        return self._pdc_omics(project, 'phospho', feature)

    def acetyl(self, project, feature):
        return self._pdc_omics(project, 'acetyl', feature)

    def glyco(self, project, feature):
        return self._pdc_omics(project, 'glyco', feature)

    def ubi(self, project, feature):
        return self._pdc_omics(project, 'ubi', feature)

    def pdc_cna(self, project, gene):
        """PDC CNA (CNV log2 ratio stored x1000). Key column detected from the
        schema (symbol when present — the pipeline queries by gene symbol)."""
        con = self._con(project)
        try:
            key_col = 'feature'
            try:
                cols = {r[1] for r in con.execute('PRAGMA table_info(cna)')}
                if 'symbol' in cols:
                    key_col = 'symbol'
            except sqlite3.OperationalError:
                pass
            return self._blob_values(con, 'cna', key_col, gene, 'cna_samples',
                                     '<i2', MISSING16, scale=1000.0)
        finally:
            con.close()

    def sigscore(self, project, feature):
        """{sample(12-char): score}. feature like 'purity'/'HRD'/'RNAss'."""
        con = self._con(project)
        rows = con.execute(
            'SELECT sample, value FROM sigscore WHERE feature = ?', (feature,)).fetchall()
        con.close()
        return {s: v / SCALE for s, v in rows}

    # mutation: patient -> gene set
    # ─────────────────────────────
    def mutations(self, project, genes=None):
        con = self._con(project)
        if genes:
            genes = [g.strip().upper() for g in genes]
            marks = ','.join('?' * len(genes))
            q = con.execute(
                f'SELECT DISTINCT patient, gene FROM mutation WHERE gene IN ({marks})',
                list(genes)).fetchall()
        else:
            q = con.execute('SELECT DISTINCT patient, gene FROM mutation').fetchall()
        con.close()
        out = {}
        for patient, gene in q:
            out.setdefault(patient, set()).add(gene)
        return out

    # clinical: patient -> value
    # ─────────────────────────────
    def clinical_values(self, project, feature):
        con = self._con(project)
        rows = con.execute(
            'SELECT patient, value FROM clin WHERE feature = ?', (feature,)).fetchall()
        con.close()
        return {p: v for p, v in rows}

    def clinical_features(self, project):
        con = self._con(project)
        rows = [r[0] for r in con.execute('SELECT DISTINCT feature FROM clin').fetchall()]
        con.close()
        return rows

    def patients(self, project):
        """All patients (12-char barcode) of this cancer: clin U mutation."""
        con = self._con(project)
        rows = con.execute(
            'SELECT DISTINCT patient FROM clin '
            'UNION SELECT DISTINCT patient FROM mutation').fetchall()
        con.close()
        return {r[0] for r in rows}

    def sigscore_features(self, project):
        con = self._con(project)
        try:
            rows = [r[0] for r in con.execute(
                'SELECT DISTINCT feature FROM sigscore').fetchall()]
        except sqlite3.OperationalError:
            return set()
        finally:
            con.close()
        return set(rows)

    # survival: patient -> (months, event)
    # ─────────────────────────────
    SURV_TIME = {'OS': 'OS.months', 'DSS': 'DSS.months', 'PFI': 'PFS.months'}

    def survival(self, project, endpoint):
        """endpoint: OS/DSS/PFI. Status + time (in months, direct)."""
        time_feat = self.SURV_TIME.get(endpoint)
        if not time_feat:
            return {}
        status = self.clinical_values(project, endpoint)
        times = self.clinical_values(project, time_feat)
        out = {}
        for pat, st in status.items():
            t = times.get(pat)
            if t is None:
                continue
            try:
                months = float(t)
            except Exception:
                continue
            if months <= 0:
                continue
            if endpoint == 'OS':
                sl = str(st).strip().lower()
                ev = 1 if ('deceased' in sl or sl == 'dead' or sl in ('1', 'yes')) else 0
            elif endpoint == 'DSS':
                sl = str(st).strip().lower().replace(' ', '').replace('_', '')
                # event = died OF the disease. Exact matches only: the naive
                # ('dead' in sl and 'tumor' in sl) also fires on
                # 'deadwithouttumor', which must be censored, not an event.
                ev = 1 if ('deceasedwithtumor' in sl or 'deadwithtumor' in sl
                           or sl in ('1', 'yes')) else 0
            elif endpoint == 'PFI':
                sl = str(st).strip().lower()
                # 'no progression' / 'not progressed' / 'progression-free'
                # are NOT events — check the negative forms first
                if ('no' in sl or 'not' in sl or 'free' in sl or 'without' in sl) \
                        and ('progress' in sl or 'recur' in sl):
                    ev = 0
                else:
                    ev = 1 if ('progressed' in sl or 'progression' in sl
                               or sl in ('1', 'yes')) else 0
            else:
                ev = 0
            out[pat] = (months, ev)
        return out


def patient_of(sample):
    """Sample id -> patient id.
    TCGA barcode -> 12-char patient barcode (sample[:12]).
    GDC normal samples built with the '-N' suffix (pat-N) -> strip it first.
    PDC sample: C3L.00081 / C3L.00081.T / C3L-02665.T -> case_submitter (C3L-00081 / C3L-02665);
    C01CO005 / X01BR001 -> case_submitter (01CO005 / 01BR001, drop leading C/X).
    """
    if not sample:
        return sample
    s = str(sample)
    if s.endswith('-N'):
        s = s[:-2]
    m = re.match(r'^(C3[LN])[.-](\d+)(?:[.-](?:T|N|P|M))?$', s)
    if m:
        return f'{m.group(1)}-{m.group(2)}'
    m2 = re.match(r'^[CX](\d{2}[A-Z]{2}\d{3,})$', s)
    if m2:
        return m2.group(1)
    # TARGET aliquot barcodes are longer than 12 chars: patient = TARGET-XX-XXXXXXX
    # (e.g. 'TARGET-51-PAEALX' or 'TARGET-51-PAEALX-01A-01R')
    m3 = re.match(r'^(TARGET-\d{2}-[A-Z0-9]+)', s)
    if m3:
        return m3.group(1)
    # TCGA aliquot barcode -> 12-char patient barcode; any other id is already
    # patient-level (GEO CEL ids, CGGA, CMI 'ASCProject_...', short ids) and
    # must NOT be truncated.
    if s.startswith('TCGA') and len(s) > 12:
        return s[:12]
    return s


def is_normal_sample(sample):
    """Whether a GDC sample id is a normal (non-tumor) aliquot.
    Non-TCGA project builds mark normal samples with the '-N' suffix; TCGA
    aliquot barcodes encode it in the 4th field ('01' = tumor, '11' = Solid
    Tissue Normal, '10' = Blood Derived Normal, ...)."""
    s = str(sample or '')
    if s.endswith('-N'):
        return True
    if len(s) >= 15 and s.startswith('TCGA'):
        try:
            return int(s[13:15]) >= 10
        except Exception:
            return False
    return False
