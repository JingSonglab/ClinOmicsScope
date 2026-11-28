"""
network_service.py -- multi-layer interaction network for the Analysis page.

Prior network: STRING PPI + STRING actions (directed) + OmniPath (directed
signed) + regulation edges (TF-target / ligand-receptor / cellphone / cellchat)
+ inferred ceRNA (lncRNA sponge -> mRNA), merged by query_string_network.query_all.

Node annotations: gene_anno.sqlite (nodetype / node_profile / cancer_role /
immune_gene / oncokb_actionable / drug_target / pharos / pathway / go_anno /
hpa_subcell / cell_marker) — a full functional profile per gene.

In-dataset enrichment: Spearman co-expression between seed genes (from the
dataset's omics layer) is attached to every seed-seed edge, and a combined
weight = alpha*STRING_norm + (1-alpha)*|corr| is computed.
"""
import os
import re
import sqlite3
import sys
import threading

import numpy as np

from config import INTERACTIONS_DIR as _INTERACTIONS_DIR_PATH
INTERACTIONS_DIR = str(_INTERACTIONS_DIR_PATH)
if INTERACTIONS_DIR not in sys.path:
    sys.path.insert(0, INTERACTIONS_DIR)
if os.path.join(INTERACTIONS_DIR, 'regulation') not in sys.path:
    sys.path.insert(0, os.path.join(INTERACTIONS_DIR, 'regulation'))

import query_string_network as qsn  # noqa: E402

from services.analysis.compute_gate import heavy
from config import GENE_ANNO_DB_PATH

GENE_ANNO_DB = str(GENE_ANNO_DB_PATH)

_lock = threading.Lock()
_gene_anno_cache = None  # symbol -> annotation dict (built once, process lifetime)


def _canonicalize(conn, genes, resolved, unmatched, ids):
    """Canonical STRING symbols for user-supplied gene strings.

    Every edge source (STRING via qsn, OmniPath, regulation, ceRNA) uses the
    canonical STRING preferred name (e.g. 'TP53'); raw user input like 'p53'
    never matches an edge, which silently drops seed co-expression columns and
    duplicates nodes. Resolution order: exact preferred_name/alias match
    (qsn.resolve_genes), then a case-insensitive pass (STRING keeps HGNC
    official case; COLLATE NOCASE is index-backed), then the raw token
    uppercased as last resort so unresolvable genes still show as nodes.
    Returns ({token: canonical_symbol}, merged STRING protein id list)."""
    canon = {}
    name_map = qsn._name_map(conn, ids)
    for t in genes:
        t = t.strip() if isinstance(t, str) else ''
        if not t:
            continue
        gids = resolved.get(t)
        if gids:
            canon[t] = name_map.get(gids[0], t) or t
        else:
            canon[t] = t
    extra_ids = []
    for t in unmatched:
        if t in canon:
            rows = conn.execute(
                'SELECT preferred_name FROM protein WHERE preferred_name=? COLLATE NOCASE',
                (t,)).fetchall()
            if rows:
                canon[t] = rows[0]['preferred_name']
                continue
            aids = [r['string_protein_id'] for r in conn.execute(
                'SELECT DISTINCT string_protein_id FROM alias WHERE alias=? COLLATE NOCASE',
                (t,)).fetchall()]
            if aids:
                extra_ids.extend(aids)
                enames = qsn._name_map(conn, aids)
                canon[t] = sorted(enames.values())[0] if enames else t.upper()
            else:
                canon[t] = t.upper()
    return canon, sorted(set(ids) | set(extra_ids))


# ── prior network ──────────────────────────────────────────────────────────

def get_prior_network(genes, score=400, shell=1, dbnum=2, min_shared=2,
                      sig=0.05, partners='lncrna', cerna=False):
    """Multi-layer prior network for a gene set, assembled from:
      1) STRING links + actions + OmniPath (protein backbone, shell hops)
      2) regulation edges (TF-target / ligand-receptor / cellphone / cellchat)
      3) optional ceRNA layer (lncRNA sponge -> mRNA, default off — it can
         explode the network with thousands of partners)
    Returns (edges, syms). Missing STRING/OmniPath/regulation dependency
    tables degrade to a well-formed empty edge list (seed nodes still shown)
    instead of raising a 500."""
    if not genes:
        return [], []
    shell = _clamp(shell, 1, 1, 3)
    conn = conn_op = econn = None
    try:
        conn = qsn.connect(qsn.DEFAULT_DB)
        conn_op = qsn.connect(qsn.DEFAULT_OMNI_DB)
        econn = qsn.connect(qsn.DEFAULT_EDGES_DB)
        ids, resolved, unmatched = qsn.resolve_genes(conn, genes)
        canon, ids = _canonicalize(conn, genes, resolved, unmatched, ids)
        syms = sorted(set(canon.values()))
        gtypes = {s: _ann(s).get('gene_type', 'protein_coding') for s in syms}

        # 1) STRING + OmniPath backbone (query_both needs shell >= 1 for links)
        merged = {}
        for e in qsn.query_both(conn, conn_op, ids, syms, score, False, max(1, shell)):
            key = qsn._key(e['gene_a'], e['gene_b'])
            merged[key] = {
                k: e[k] for k in ('string_score', 'string_is_direct', 'string_actions',
                                  'string_action_score', 'op_ab_effect', 'op_ba_effect',
                                  'op_curation_effort', 'op_sources', 'op_n_sources',
                                  'act_dir', 'op_dir')}

        # 2) regulation edges (reg_edge view: ligrec / tfreg / cellphone; mite excluded)
        reg = {}
        for t in syms:
            for r in econn.execute(
                    'SELECT reg_type, node_a, node_b, detail FROM reg_edge'
                    " WHERE (node_a=? OR node_b=?) AND reg_type != 'mite'", (t, t)):
                a, b = qsn._key(r['node_a'], r['node_b'])
                d = reg.setdefault((a, b), {'types': set(), 'detail': [], 'dirs': set()})
                d['types'].add(r['reg_type'])
                d['dirs'].add('a->b' if (r['node_a'] == a and r['node_b'] == b) else 'b->a')
                if r['detail'] and r['detail'] not in d['detail']:
                    d['detail'].append(r['detail'])

        # 3) ceRNA layer (optional)
        cerna_edges = {}
        if cerna:
            from ceRNA_network import infer_ceRNA
            try:
                # infer_ceRNA returns a LIST of edge dicts ({node_a, node_b, ...})
                # — normalize to {(a, b): edge} so the merge below can set()-dedup
                for _e in infer_ceRNA(econn, syms, dbnum, min_shared, sig, 5000, partners, gtypes)[0]:
                    _a, _b = _e['node_a'], _e['node_b']
                    cerna_edges[(_a, _b) if _a <= _b else (_b, _a)] = _e
            except Exception:
                cerna_edges = {}

        # 4) merge + dedup by canonical gene pair
        result = []
        for (a, b) in sorted(set(merged) | set(reg) | set(cerna_edges)):
            m = merged.get((a, b), {})
            r = reg.get((a, b))
            c = cerna_edges.get((a, b))
            present = []
            if m.get('string_score') not in (None, ''):
                present.append('string')
            if m.get('string_actions'):
                present.append('string_actions')
            if m.get('op_n_sources'):
                present.append('omnipath')
            if r and r['types']:
                present.append('reg')
            if c:
                present.append('cerna')
            dirs = set()
            if m.get('act_dir'):
                dirs.update(x for x in m['act_dir'].split(';') if x)
            if m.get('op_dir'):
                dirs.update(x for x in m['op_dir'].split(';') if x)
            if r and r['dirs']:
                dirs.update(r['dirs'])
            if c and c.get('_dir', 'undirected') != 'undirected':
                dirs.add(c['_dir'])
            if 'a->b' in dirs and 'b->a' in dirs:
                direction = 'both'
            elif 'a->b' in dirs:
                direction = 'a->b'
            elif 'b->a' in dirs:
                direction = 'b->a'
            else:
                direction = 'undirected'
            result.append({
                'gene_a': a, 'gene_b': b, 'direction': direction,
                'present_in': ';'.join(present),
                'string_score': m.get('string_score', ''),
                'string_is_direct': m.get('string_is_direct', ''),
                'string_actions': m.get('string_actions', ''),
                'string_action_score': m.get('string_action_score', ''),
                'op_ab_effect': m.get('op_ab_effect', ''),
                'op_ba_effect': m.get('op_ba_effect', ''),
                'op_curation_effort': m.get('op_curation_effort', ''),
                'op_sources': m.get('op_sources', ''),
                'reg_types': ';'.join(sorted(r['types'])) if r else '',
                'reg_detail': '; '.join(r['detail'][:5]) if r and r['detail'] else '',
                'cerna_shared': (c.get('shared') if c else None) or '',
                'cerna_p': round(float(c.get('p', 1.0)), 6) if c else '',
                'cerna_mirs': (c.get('shared_mirs') or '') if c else '',
            })
        return result, syms
    except sqlite3.OperationalError:
        # expected dependency failure (STRING/OmniPath/regulation DB or table
        # missing) — return a well-formed empty result instead of a 500; the
        # seed genes still appear as nodes in the caller
        fallback = [str(g).strip().upper() for g in (genes or []) if str(g).strip()]
        return [], sorted(set(fallback))
    finally:
        for _c in (conn, conn_op, econn):
            if _c is not None:
                try:
                    _c.close()
                except Exception:
                    pass


# ── gene annotations (gene_anno.sqlite) ────────────────────────────────────

def _ann(symbol):
    """Annotation dict for one symbol (empty defaults when unknown)."""
    return _gene_anno().get(str(symbol).upper(), {})


def _gene_anno():
    """symbol -> annotation dict, loaded once per process."""
    global _gene_anno_cache
    if _gene_anno_cache is not None:
        return _gene_anno_cache
    with _lock:
        if _gene_anno_cache is not None:
            return _gene_anno_cache
        out = {}
        if not os.path.exists(GENE_ANNO_DB):
            _gene_anno_cache = out
            return out
        try:
            con = sqlite3.connect(f'file:{GENE_ANNO_DB}?mode=ro', uri=True)
            con.row_factory = sqlite3.Row
            try:
                for r in con.execute(
                        'SELECT symbol, gene_type, nodetype, is_tf, is_ligand, is_receptor,'
                        ' is_transporter, is_secreted, is_membrane, is_disease,'
                        ' mirbase, lncrnadb, subcellular_location, gene_families,'
                        ' is_kinase, is_enzyme, is_ion_channel, is_adhesion, is_ecm,'
                        ' entrez_id, ensembl_gene_id, uniprot_ids, ec_numbers, actionable_level FROM node_profile'):
                    d = {'symbol': r['symbol'], 'gene_type': r['gene_type'],
                         'nodetype': r['nodetype'], 'is_tf': bool(r['is_tf']),
                         'is_ligand': bool(r['is_ligand']), 'is_receptor': bool(r['is_receptor']),
                         'is_transporter': bool(r['is_transporter']),
                         'is_secreted': bool(r['is_secreted']), 'is_membrane': bool(r['is_membrane']),
                         'is_disease': bool(r['is_disease']), 'mirbase': r['mirbase'] or '',
                         'lncrnadb': r['lncrnadb'] or '', 'subcellular': r['subcellular_location'] or '',
                         'families': r['gene_families'] or '',
                         'entrez': r['entrez_id'] or '', 'ensembl': r['ensembl_gene_id'] or '',
                         'uniprot': r['uniprot_ids'] or '', 'ec_numbers': r['ec_numbers'] or '',
                         'actionable_level': r['actionable_level'] or '',
                         'roles': [], 'immune': [], 'pathways': [], 'go_terms': [],
                         'drug_targets': [], 'tdl': '', 'cell_markers': [],
                         'protein_roles': []}
                    for flag, label in ((r['is_kinase'], 'kinase'), (r['is_enzyme'], 'enzyme'),
                                        (r['is_ion_channel'], 'ion channel'),
                                        (r['is_adhesion'], 'adhesion protein'),
                                        (r['is_ecm'], 'extracellular matrix'),
                                        (r['is_transporter'], 'transporter'),
                                        (r['is_secreted'], 'secreted'), (r['is_membrane'], 'membrane')):
                        if flag:
                            d['protein_roles'].append(label)
                    out[r['symbol']] = d
                for r in con.execute('SELECT symbol, role FROM cancer_role'):
                    d = out.get(r['symbol'])
                    if d:
                        d['roles'].append(r['role'])
                for r in con.execute('SELECT symbol, category FROM immune_gene'):
                    d = out.get(r['symbol'])
                    if d:
                        d['immune'].append(r['category'])
                for r in con.execute(
                        'SELECT symbol, pathway_name FROM pathway '
                        "WHERE db IN ('kegg','reactome') AND pathway_name IS NOT NULL"):
                    d = out.get(r['symbol'])
                    if d and len(d['pathways']) < 8:
                        d['pathways'].append(r['pathway_name'])
                for r in con.execute(
                        'SELECT symbol, term FROM go_anno WHERE term IS NOT NULL'):
                    d = out.get(r['symbol'])
                    if d and len(d['go_terms']) < 8:
                        d['go_terms'].append(r['term'])
                for r in con.execute('SELECT DISTINCT symbol FROM oncokb_actionable'):
                    d = out.get(r['symbol'])
                    if d:
                        d['drug_targets'].append('OncoKB')
                for r in con.execute('SELECT DISTINCT symbol FROM drug_target'):
                    d = out.get(r['symbol'])
                    if d and 'OncoKB' not in d['drug_targets']:
                        d['drug_targets'].append('DGIdb')
                for r in con.execute('SELECT symbol, tdl FROM pharos'):
                    d = out.get(r['symbol'])
                    if d:
                        d['tdl'] = r['tdl']
                for r in con.execute(
                        'SELECT symbol, celltype, cancer_type FROM cell_marker'):
                    d = out.get(r['symbol'])
                    if d and len(d['cell_markers']) < 6:
                        d['cell_markers'].append(f"{r['celltype']} ({r['cancer_type'] or 'general'})")
            finally:
                con.close()
        except Exception:
            pass
        _gene_anno_cache = out
        return out


def annotate_nodes(symbols):
    """symbol -> compact node payload for the API (drop empty fields)."""
    out = {}
    for s in symbols:
        a = _ann(s)
        payload = {
            'id': s,
            'label': s,
            'gene_type': a.get('gene_type', 'protein_coding'),
            'nodetype': a.get('nodetype', 'protein_coding'),
        }
        for k in ('is_tf', 'is_ligand', 'is_receptor', 'is_transporter',
                  'is_secreted', 'is_membrane', 'is_disease'):
            if a.get(k):
                payload[k] = True
        if a.get('mirbase'):
            payload['mirbase'] = a['mirbase']
        if a.get('lncrnadb'):
            payload['lncrnadb'] = a['lncrnadb']
        if a.get('families'):
            payload['families'] = a['families']
        ids = []
        if a.get('entrez'):
            ids.append(f"Entrez:{a['entrez']}")
        if a.get('ensembl'):
            ids.append(a['ensembl'])
        if a.get('uniprot'):
            ids.append(a['uniprot'])
        if ids:
            payload['gene_ids'] = ids
        if a.get('actionable_level'):
            payload['actionable_level'] = a['actionable_level']
        if a.get('ec_numbers'):
            payload['ec_numbers'] = a['ec_numbers']
        if a.get('protein_roles'):
            payload['protein_roles'] = a['protein_roles']
        if a.get('subcellular'):
            payload['subcellular'] = a['subcellular']
        if a.get('roles'):
            payload['cancer_roles'] = a['roles']
        if a.get('immune'):
            payload['immune'] = a['immune']
        if a.get('drug_targets'):
            payload['drug_targets'] = a['drug_targets']
        if a.get('tdl'):
            payload['tdl'] = a['tdl']
        if a.get('pathways'):
            payload['pathways'] = a['pathways']
        if a.get('go_terms'):
            payload['go_terms'] = a['go_terms']
        if a.get('cell_markers'):
            payload['cell_markers'] = a['cell_markers']
        out[s] = payload
    return out


# ── in-dataset enrichment (Spearman co-expression) ─────────────────────────

def _dataset_corr(project_id, omics, genes):
    """Pairwise Spearman correlations between seed genes in the dataset's omics
    layer (patient-level values). Returns {(a,b): corr} for pairs with >=10
    shared patients."""
    from services.analysis.analysis_engine import _omics_accessor, _split_id, patient_of, is_normal_sample
    base, _ = _split_id(project_id)
    accessor = _omics_accessor(_ocea_data(project_id), omics)
    if accessor is None:
        return {}
    vals = {}
    for g in genes:
        raw = accessor(base, g)
        if not raw:
            continue
        pv = {}
        for s, v in raw.items():
            if v is None or is_normal_sample(s):
                continue
            p = patient_of(s)
            if p and p not in pv:
                pv[p] = float(v)
        if len(pv) >= 10:
            vals[g] = pv
    from scipy import stats as sps
    out = {}
    syms = sorted(vals)
    pairs = []
    for i in range(len(syms)):
        for j in range(i + 1, len(syms)):
            a, b = syms[i], syms[j]
            shared = sorted(set(vals[a]) & set(vals[b]))
            if len(shared) < 10:
                continue
            rho, p = sps.spearmanr([vals[a][p] for p in shared],
                                   [vals[b][p] for p in shared])
            # degenerate pairs (constant values, no variance) yield NaN rho/p —
            # drop them so no NaN ever reaches the JSON response
            if np.isfinite(rho) and np.isfinite(p):
                pairs.append((a, b, float(rho), float(p), len(shared)))
    # BH-FDR across all tested pairs — the UI displays these p-values as
    # evidence, so a raw-p ranking would be multiple-testing noise
    if len(pairs) > 1:
        ps = np.array([p for _, _, _, p, _ in pairs], dtype=float)
        order = np.argsort(ps)
        adj = ps[order] * len(ps) / np.arange(1, len(ps) + 1)
        adj = np.minimum.accumulate(adj[::-1])[::-1]
        adj = np.minimum(adj, 1.0)
        fdrs = np.empty(len(ps))
        fdrs[order] = adj
        for (a, b, rho, p, n), f in zip(pairs, fdrs):
            out[(a, b)] = {'corr': round(rho, 4), 'p': round(p, 6),
                           'fdr': round(float(f), 6), 'n': n}
    else:
        for a, b, rho, p, n in pairs:
            out[(a, b)] = {'corr': round(rho, 4), 'p': round(p, 6),
                           'fdr': round(p, 6), 'n': n}
    return out


_ocea_data_cache = {}
_ocea_data_lock = threading.Lock()


def _ocea_data(project_id):
    """Cached OCEAData handle (db_dir derived from the project path)."""
    from services.analysis.analysis_engine import _db_path
    with _ocea_data_lock:
        if project_id in _ocea_data_cache:
            return _ocea_data_cache[project_id]
        from ocea.data import OCEAData
        hub, path = _db_path(project_id)
        if not path:
            return None
        d = OCEAData(db_dir=os.path.dirname(path))
        _ocea_data_cache[project_id] = d
        return d


def _score_num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def _to_float(v, default=None):
    """Cast to float; non-numeric input (incl. None) falls back to default."""
    if v is None:
        return default
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def _clamp(v, default, lo, hi):
    """Coerce to int and clamp into [lo, hi]; non-numeric -> default."""
    try:
        n = int(v)
    except (TypeError, ValueError):
        n = default
    return max(lo, min(n, hi))


# ── clinical-context edge evidence (differential co-expression) ────────────
# Aligns with enrich_network.py's dcoexp mode: for every clinical variable the
# patients are split into an X group (target level) and a not-X group, and each
# edge reports the difference of the two within-group co-expressions:
#   dcorr(a,b) = corr_X(a,b) - corr_notX(a,b)
# It is an independent evidence column on the edge — it does NOT change the
# combined weight (the network structure stays prior x co-expression).
# Survival endpoints have no natural cross-sectional X/not-X split and are
# skipped; continuous variables are split at their median.

_DCORR_MIN_N = 10  # min shared patients per group to compute a pair


def _spearman_pair(va, vb, patients):
    shared = sorted(set(va) & set(vb) & set(patients))
    if len(shared) < _DCORR_MIN_N:
        return None
    from scipy import stats as sps
    rho, _ = sps.spearmanr([va[p] for p in shared], [vb[p] for p in shared])
    if np.isnan(rho):
        return None
    return float(rho)


def _clin_two_groups(data, project_id, clin):
    """Patient sets (X, notX) for a clinical variable; (None, None) when no
    meaningful binary split exists (survival endpoints, unknown features)."""
    try:
        from ocea.engine import CLIN_RULES, CONTINUOUS_CLIN, SURVIVAL_ENDPOINTS, match_clin
        from ocea.cli import FEATURE_ALIAS
        from services.analysis.analysis_engine import _split_id
    except Exception:
        return None, None
    base, _ = _split_id(project_id)
    if clin in SURVIVAL_ENDPOINTS:
        return None, None
    feat = FEATURE_ALIAS.get(clin, clin)
    vals = data.clinical_values(base, feat)
    if not vals:
        return None, None
    if clin in CONTINUOUS_CLIN:
        nums = sorted(float(v) for v in vals.values() if v is not None)
        if len(nums) < _DCORR_MIN_N * 2:
            return None, None
        med = nums[len(nums) // 2]
        x = {p for p, v in vals.items() if v is not None and float(v) >= med}
        nx = {p for p, v in vals.items() if v is not None and float(v) < med}
        return (x, nx) if x and nx else (None, None)
    rule = CLIN_RULES.get(clin)
    if not rule:
        return None, None
    x, nx = set(), set()
    for p, v in vals.items():
        g = match_clin(v, rule)
        if g == 'High':
            x.add(p)
        elif g == 'Low':
            nx.add(p)
    return (x, nx) if x and nx else (None, None)


def _clin_dcorr(project_id, omics, pairs, clins):
    """{(a,b): {dcorr, clin, detail}} — per (sorted) gene pair, the largest
    |dcorr| across clinical variables; detail lists every variable's value."""
    if not clins or not pairs:
        return {}
    data = _ocea_data(project_id)
    if data is None:
        return {}
    from services.analysis.analysis_engine import _omics_accessor, _split_id, patient_of, is_normal_sample
    base, _ = _split_id(project_id)
    accessor = _omics_accessor(data, omics)
    if accessor is None:
        return {}
    gset = sorted({g for p in pairs for g in p})
    vals = {}
    for g in gset:
        raw = accessor(base, g)
        if not raw:
            continue
        pv = {}
        for s, v in raw.items():
            if v is None or is_normal_sample(s):
                continue
            p = patient_of(s)
            if p and p not in pv:
                pv[p] = float(v)
        if len(pv) >= _DCORR_MIN_N:
            vals[g] = pv
    if not vals:
        return {}
    groups = {}
    for c in clins:
        x, nx = _clin_two_groups(data, project_id, c)
        if x and nx:
            groups[c] = (x, nx)
    if not groups:
        return {}
    out = {}
    for (a, b) in pairs:
        key = (a, b) if a <= b else (b, a)
        va, vb = vals.get(key[0]), vals.get(key[1])
        if va is None or vb is None:
            continue
        best = None
        detail = []
        for c, (xs, nxs) in groups.items():
            dx = _spearman_pair(va, vb, xs)
            dn = _spearman_pair(va, vb, nxs)
            if dx is None or dn is None:
                continue
            d = dx - dn
            detail.append(f'{c}:{d:.3f}')
            if best is None or abs(d) > abs(best[0]):
                best = (d, c)
        if best:
            out[key] = {'dcorr': round(best[0], 4), 'clin': best[1],
                        'detail': '; '.join(detail)}
    return out


# ── optional filters (all toggleable from the frontend) ────────────────────

def _tfreg_cell_count(detail):
    """Number of co-expressing cell types encoded in a tfreg edge's detail
    ('cells=A;B;C' -> 3). 0 when not parseable."""
    m = re.search(r'cells=([^;]+(?:;[^;]+)*)', detail or '')
    if not m:
        return 0
    return len([c for c in m.group(1).split(';') if c.strip()])


def _string_channel_map(symbols):
    """(gene_a, gene_b) -> set of STRING evidence channels with score>0.
    Batched symbol->id resolution (no per-gene round trips)."""
    conn = qsn.connect(qsn.DEFAULT_DB)
    try:
        syms = list(symbols)
        ph = ','.join('?' * len(syms))
        # batch resolve: preferred_name first, alias fallback
        ids = set()
        if syms:
            rows = conn.execute(
                f'SELECT string_protein_id FROM protein WHERE preferred_name IN ({ph})',
                syms).fetchall()
            ids.update(r[0] for r in rows)
            aliases = conn.execute(
                f'SELECT DISTINCT string_protein_id FROM alias WHERE alias IN ({ph})',
                syms).fetchall()
            ids.update(r[0] for r in aliases)
        if not ids:
            return {}
        ids = sorted(ids)
        ph2 = ','.join('?' * len(ids))
        ch = ['experiments', 'database', 'textmining', 'coexpression',
              'neighborhood', 'fusion', 'cooccurence', 'homology']
        # links stores each undirected pair in BOTH directions, so filtering on
        # protein1 alone covers every edge and uses the column index.
        rows = conn.execute(
            f'SELECT protein1, protein2, {",".join(ch)} FROM links'
            f' WHERE protein1 IN ({ph2})', ids).fetchall()
        names = qsn._name_map(conn, ids)
        out = {}
        for r in rows:
            a, b = names.get(r['protein1']), names.get(r['protein2'])
            if not a or not b:
                continue
            key = qsn._key(a, b)
            chans = {c for c in ch if r[c] > 0}
            if key not in out:
                out[key] = set()
            out[key] |= chans
        return out
    finally:
        conn.close()


def _omnipath_ok_map(symbols, omni_min):
    """(gene_a, gene_b) -> True when the edge passes the selected OmniPath
    filters (consensus direction / curation_effort>=2 / >=2 sources)."""
    conn = qsn.connect(qsn.DEFAULT_OMNI_DB)
    try:
        rows = qsn.query_omnipath_full(conn, list(symbols))
    finally:
        conn.close()
    ok = {}
    for r in rows:
        a, b = r['source_symbol'], r['target_symbol']
        key = qsn._key(a, b)
        if 'consensus' in omni_min:
            if not (r.get('consensus_stimulation') or r.get('consensus_inhibition')):
                continue
        if 'curation2' in omni_min and (r.get('curation_effort') or 0) < 2:
            continue
        if 'sources2' in omni_min:
            n_src = len([x for x in (r.get('sources') or '').split(';') if x])
            if n_src < 2:
                continue
        ok[key] = True
    return ok


def _seed_connected(edges, seeds):
    """Subgraph reachable from the seed set (undirected BFS)."""
    adj = {}
    for e in edges:
        adj.setdefault(e['gene_a'], set()).add(e['gene_b'])
        adj.setdefault(e['gene_b'], set()).add(e['gene_a'])
    seen = set(seeds)
    stack = list(seeds)
    while stack:
        n = stack.pop()
        for m in adj.get(n, ()):
            if m not in seen:
                seen.add(m)
                stack.append(m)
    return [e for e in edges if e['gene_a'] in seen and e['gene_b'] in seen], seen


def _kcore(edges, k, keep):
    """k-core pruning; nodes in `keep` (seeds) are never removed."""
    edges = list(edges)
    while True:
        deg = {}
        for e in edges:
            deg[e['gene_a']] = deg.get(e['gene_a'], 0) + 1
            deg[e['gene_b']] = deg.get(e['gene_b'], 0) + 1
        drop = {n for n, d in deg.items() if d < k and n not in keep}
        if not drop:
            return edges
        edges = [e for e in edges if e['gene_a'] not in drop and e['gene_b'] not in drop]


# ── tissue-specific filtering (GTEx / HPA reference baselines) ──────────────
# dataset -> GTEx tissue name used for tissue-level expression baselines.
TCGA_TISSUE = {
    'TCGA-BRCA': 'Breast_Mammary_Tissue', 'TCGA-LUAD': 'Lung', 'TCGA-LUSC': 'Lung',
    'TCGA-COAD': 'Colon_Sigmoid', 'TCGA-READ': 'Colon_Sigmoid', 'TCGA-UCEC': 'Uterus',
    'TCGA-CESC': 'Cervix_Uteri', 'TCGA-OV': 'Ovary', 'TCGA-PRAD': 'Prostate',
    'TCGA-HNSC': 'Minor_Salivary_Gland', 'TCGA-KIRC': 'Kidney_Cortex', 'TCGA-KIRP': 'Kidney_Cortex',
    'TCGA-LIHC': 'Liver', 'TCGA-PAAD': 'Pancreas', 'TCGA-STAD': 'Stomach',
    'TCGA-ESCA': 'Esophagus_Mucosa', 'TCGA-THYM': 'Spleen', 'TCGA-LGG': 'Brain_Cerebellum',
    'TCGA-GBM': 'Brain_Cerebellum', 'TCGA-SKCM': 'Skin_Sun_Exposed_Lower_leg',
    'TCGA-SARC': 'Muscle_Skeletal', 'TCGA-THCA': 'Thyroid', 'TCGA-ACC': 'Adrenal_Gland',
    'TCGA-BLCA': 'Bladder', 'TCGA-UVM': 'Eye', 'TCGA-MESO': 'Lung', 'TCGA-CHOL': 'Liver',
    'TCGA-DLBC': 'Spleen', 'TCGA-PCPG': 'Adrenal_Gland', 'TCGA-TGCT': 'Testis',
}


def _dataset_tissue(dataset):
    """GTEx tissue name for a dataset, or None when unmapped."""
    return TCGA_TISSUE.get(dataset)


def _tissue_partners(symbols, tissue, min_val, db='gtex'):
    """Symbols with tissue-level expression >= min_val (GTEx tpm or HPA ntpm)."""
    if not os.path.exists(GENE_ANNO_DB) or not tissue:
        return set()
    table = 'gtex_tissue' if db == 'gtex' else 'hpa_tissue'
    col = 'tpm' if db == 'gtex' else 'ntpm'
    try:
        con = sqlite3.connect(f'file:{GENE_ANNO_DB}?mode=ro', uri=True)
        try:
            ph = ','.join('?' * len(symbols))
            rows = con.execute(
                f'SELECT symbol FROM {table} WHERE tissue = ? AND {col} >= ?'
                f' AND symbol IN ({ph})', [tissue, min_val] + list(symbols)).fetchall()
            return {r[0] for r in rows}
        finally:
            con.close()
    except Exception:
        return set()


def _apply_filters(prior, syms, project_id, omics, filters):
    """Apply the optional, user-toggleable filters to the prior edge list.
    Returns (edges, kept_nodes). Seeds (syms) are always preserved."""
    edges = list(prior)
    f = filters or {}
    seed_set = set(syms)
    kept_nodes = {g for e in edges for g in (e['gene_a'], e['gene_b'])} | seed_set

    # 1) STRING evidence channels (edge must have a score in >=1 selected channel)
    channels = f.get('string_channels') or []
    if channels:
        # only the nodes involved in STRING edges need channel lookup
        str_edges = [e for e in edges if e.get('string_score') not in (None, '')]
        str_nodes = {g for e in str_edges for g in (e['gene_a'], e['gene_b'])}
        cmap = _string_channel_map(str_nodes) if str_nodes else {}
        want = set(channels)
        edges = [e for e in edges
                 if not (e.get('string_score') not in (None, ''))
                 or (cmap.get(qsn._key(e['gene_a'], e['gene_b']), set()) & want)]

    # 2) OmniPath consensus / curation / sources filters
    omni_min = f.get('omnipath_filters') or []
    if omni_min:
        omni_syms = {g for e in edges for g in (e['gene_a'], e['gene_b'])}
        omap = _omnipath_ok_map(omni_syms, omni_min)
        edges = [e for e in edges
                 if 'omnipath' not in (e.get('present_in') or '')
                 or omap.get(qsn._key(e['gene_a'], e['gene_b']))]

    # 3) TF-target co-expression evidence (cells count >= threshold)
    tf_min = f.get('tf_coexp_min') or 0
    if tf_min > 0:
        edges = [e for e in edges
                 if 'tfreg' not in (e.get('reg_types') or '')
                 or _tfreg_cell_count(e.get('reg_detail')) >= tf_min]

    # 4) pathway co-localization: partner shares >=1 KEGG/Reactome pathway with a seed
    if f.get('pathway_coloc'):
        ann = _gene_anno()
        seed_paths = set()
        for s in seed_set:
            seed_paths |= set(ann.get(s, {}).get('pathways', []))
        edges = [e for e in edges
                 if e['gene_a'] in seed_set or e['gene_b'] in seed_set
                 or (set(ann.get(e['gene_a'], {}).get('pathways', [])) & seed_paths)
                 or (set(ann.get(e['gene_b'], {}).get('pathways', [])) & seed_paths)]

    # 5) seed-connected subgraph (BFS from seeds)
    if f.get('seed_connected'):
        edges, kept_nodes = _seed_connected(edges, seed_set)

    # 6) k-core (seeds protected)
    kc = f.get('kcore') or 0
    if kc > 1:
        edges = _kcore(edges, kc, seed_set)

    # (corr_p_max filter moved to build_network: corr is computed AFTER this
    #  function runs, so filtering here would never see any corr_p value)
    # 8) tissue-specific expression baseline (GTEx/HPA): every non-seed node
    #    (including seed neighbours) must be expressed in the dataset's tissue
    tissue = f.get('tissue')
    if tissue:
        if tissue == 'auto':
            tissue = _dataset_tissue(project_id)
        if tissue:
            tmin = _to_float(f.get('tissue_min'), 1.0)
            tdb = f.get('tissue_db', 'gtex')
            partners = {g for e in edges for g in (e['gene_a'], e['gene_b'])} - seed_set
            ok = _tissue_partners(partners, tissue, tmin, tdb)
            edges = [e for e in edges
                     if (e['gene_a'] in seed_set or e['gene_a'] in ok)
                     and (e['gene_b'] in seed_set or e['gene_b'] in ok)]

    return edges, {g for e in edges for g in (e['gene_a'], e['gene_b'])} | seed_set


# Median-value "expressed" cut-offs per omics layer, used to filter prior-network
# partners that the dataset does not actually measure/express.
#   Expr: log2(TPM+1) > 3.0  => TPM > 7 (bulk expressed-gene cut-off; the
#   earlier comment ">1 => TPM > 1" did not match the 3.0 value)
#   PDC proteomics: log2 ratio > 0.1
# Meth/CNA/MUT have no expression concept (450K probes cover all genes; CNA/MUT
# are alteration calls) — they are NOT filtered by expression.
EXPR_THRESHOLDS = {
    'Expr': 3.0,
    'Prot': 0.1, 'Phospho': 0.1, 'Acetyl': 0.1, 'Glyco': 0.1, 'Ubi': 0.1,
}


def _median_omics(project_id, omics, symbols):
    """Median omics value per symbol (patient-level, normals excluded).
    Returns None when this dataset has no <omics>_samples table for the layer
    (e.g. Integrative_hub scRNA/spatial stores bulk expression in gene_stats
    with no expr_samples) — the caller then skips the expression baseline
    filter instead of dropping every partner. Empty dict when the layer is not
    quantitative (Meth/CNA/MUT). Batched: one shared connection + cached
    sample table + vectorized log2, so hundreds of partner genes are scored in
    a few seconds instead of one query each."""
    if omics not in EXPR_THRESHOLDS:
        return {}
    from services.analysis.analysis_engine import _db_path, _split_id
    hub, path = _db_path(project_id)
    if not path:
        return {}
    base, _ = _split_id(project_id)
    from ocea.data import _needs_log2, is_normal_sample
    data = _ocea_data(project_id)
    if data is None:
        return {}
    con = data._con(base)
    try:
        # cached sample table (idx-ordered) + per-sample normal flag
        key = (project_id, omics)
        if key not in _median_cache:
            try:
                # sample-table name: Prot -> protein_samples (same mapping as
                # the data table below — 'prot_samples' does not exist)
                stbl = ('expr' if omics == 'Expr'
                        else ('protein' if omics == 'Prot' else omics.lower()))
                sams = [r[0] for r in con.execute(
                    f'SELECT sample FROM {stbl}_samples ORDER BY idx').fetchall()]
            except sqlite3.OperationalError:
                # layer unavailable (scRNA/spatial schema has no bulk samples
                # table) -> skip the expression baseline filter entirely
                return None
            _median_cache[key] = (sams, [is_normal_sample(s) for s in sams])
        sams, norm_flags = _median_cache[key]
        norm_mask = np.array(norm_flags, dtype=bool)
        needs_log2 = _needs_log2(data.db_dir, project_id)
        table = 'expr' if omics == 'Expr' else ('protein' if omics == 'Prot' else omics.lower())
        key_col = 'symbol' if omics == 'Expr' else 'feature'
        missing = -2147483648 if omics == 'Expr' else -32768
        out = {}
        symbols = list(symbols)
        # batched fetch: one IN (...) query instead of one SELECT per gene
        ph = ','.join('?' * len(symbols))
        try:
            rows = con.execute(
                f'SELECT {key_col}, vals FROM {table} WHERE {key_col} COLLATE NOCASE IN ({ph})',
                symbols).fetchall()
        except sqlite3.OperationalError:
            # omics table missing (e.g. PDC db queried with omics=Expr) ->
            # nothing to filter against
            return None
        for g, blob in rows:
            arr = np.frombuffer(blob, dtype='<i4' if omics == 'Expr' else '<i2')
            if arr.size != len(norm_mask):
                continue   # desynced BLOB — skip rather than silently truncate
            valid = (arr != missing) & ~norm_mask
            vals = arr[valid]
            if vals.size < 3:
                continue
            # BLOBs store values x1000 (expr/protein) — compare on the real
            # scale against EXPR_THRESHOLDS, or every gene passes the filter
            vals = vals.astype(np.float64) / 1000.0
            if needs_log2:
                vals = np.log2(vals + 1.0)
            out[g] = float(np.median(vals))
        return out
    finally:
        try:
            con.close()
        except Exception:
            pass


_median_cache = {}


# ── combined API ───────────────────────────────────────────────────────────

@heavy
def build_network(project_id, omics, genes, clins=None,
                  score=400, shell=1, dbnum=2, min_shared=2,
                  cerna=False, enrich=True, alpha=0.5, max_nodes=500,
                  expr_threshold=None, filters=None):
    """Full network payload for the Analysis page:
      nodes: seed genes + prior-network partners, each annotated from gene_anno
      edges: prior edges (STRING/OmniPath/regulation/ceRNA) + in-dataset corr
    Non-seed partners are filtered by the dataset's measured omics level
    (median > per-omics expression threshold) so only genes the dataset
    actually expresses stay in the network; optional user filters
    (k-core / seed-connected / pathway co-localization / STRING evidence
    channels / OmniPath consensus / TF-target co-expression / corr p) are
    then applied on top.
    """
    prior, syms = get_prior_network(genes, score=score, shell=shell,
                                    dbnum=dbnum, min_shared=min_shared, cerna=cerna)
    # defensive clamps (router already clamps; guard other callers too so an
    # oversized request can never balloon memory here)
    shell = _clamp(shell, 1, 1, 3)
    max_nodes = _clamp(max_nodes, 500, 1, 5000)

    # collect all nodes
    node_syms = set(syms)
    for e in prior:
        node_syms.add(e['gene_a'])
        node_syms.add(e['gene_b'])

    # expression-level filter for non-seed partners (per-omics threshold);
    # skipped when the dataset has no omics table for this layer (scRNA/spatial
    # hubs store expression in gene_stats, no expr_samples)
    th = expr_threshold if expr_threshold is not None else EXPR_THRESHOLDS.get(omics)
    expr_baseline = False
    if th is not None:
        seed_set0 = set(syms)
        partners = node_syms - seed_set0
        med = _median_omics(project_id, omics, list(partners))
        if med is not None:
            expr_baseline = True
            node_syms = seed_set0 | {g for g in partners if med.get(g, -1) > th}
            prior = [e for e in prior if e['gene_a'] in node_syms and e['gene_b'] in node_syms]

    # optional user filters (k-core / seed-connected / pathway / channels / ...)
    if filters:
        prior, node_syms = _apply_filters(prior, syms, project_id, omics, filters)

    # hard cap: prioritize seeds + their edges, then prune the rest
    total_nodes = len(node_syms)
    total_edges = len(prior)
    truncated = False
    if len(node_syms) > max_nodes:
        truncated = True
        keep = set(syms)
        # keep partners sorted by strongest edge weight
        by_score = []
        for e in prior:
            for n in (e['gene_a'], e['gene_b']):
                if n not in keep:
                    by_score.append((_score_num(e.get('string_score')), n))
        by_score.sort(reverse=True)
        for _, n in by_score:
            if len(keep) >= max_nodes:
                break
            keep.add(n)
        node_syms = keep
        prior = [e for e in prior if e['gene_a'] in keep and e['gene_b'] in keep]

    node_ann = annotate_nodes(sorted(node_syms))

    # clinical-context edge evidence: differential co-expression between the
    # clinical target group and the rest (enrich_network.py dcoexp mode) — an
    # independent column on every edge, does NOT change the combined weight
    clin_dcorr = _clin_dcorr(project_id, omics,
                             [(e['gene_a'], e['gene_b']) for e in prior],
                             clins or []) if clins else {}

    # seed set for co-expression (only seeds have omics data)
    seed_set = set(syms)
    corr = _dataset_corr(project_id, omics, list(seed_set)) if enrich else {}

    edges = []
    seen = set()
    for e in prior:
        a, b = e['gene_a'], e['gene_b']
        key = (a, b) if a <= b else (b, a)
        if key in seen:
            continue
        seen.add(key)
        ss = _score_num(e.get('string_score'))
        c = corr.get(key if key[0] in seed_set and key[1] in seed_set else (key[1], key[0]))
        combined = None
        if c is not None:
            combined = round(alpha * min(ss / 1000.0, 1.0) + (1 - alpha) * abs(c['corr']), 4)
        dc = clin_dcorr.get(key)
        edge = {
            'source': a, 'target': b,
            'direction': e.get('direction', 'undirected'),
            'present_in': e.get('present_in', ''),
            'string_score': e.get('string_score', ''),
            'string_actions': e.get('string_actions', ''),
            'op_ab_effect': e.get('op_ab_effect', ''),
            'op_ba_effect': e.get('op_ba_effect', ''),
            'reg_types': e.get('reg_types', ''),
            'reg_detail': e.get('reg_detail', ''),
            'cerna_shared': e.get('cerna_shared', ''),
            'cerna_p': e.get('cerna_p', ''),
            'corr': c['corr'] if c else None,
            'corr_p': c['p'] if c else None,
            'corr_fdr': c['fdr'] if c else None,
            'corr_n': c['n'] if c else None,
            'combined': combined,
            'dcorr': dc['dcorr'] if dc else None,
            'dcorr_clin': dc['clin'] if dc else None,
            'dcorr_detail': dc['detail'] if dc else '',
        }
        edges.append(edge)

    # in-dataset co-expression significance on seed–seed edges — applied here,
    # AFTER corr was computed (filtering earlier would never see any corr_p)
    pmax = _to_float((filters or {}).get('corr_p_max'))
    if pmax is not None:
        edges = [e for e in edges
                 if e.get('corr_p') is None or e['corr_p'] < pmax]

    # degree for node sizing
    degree = {}
    for e in edges:
        degree[e['source']] = degree.get(e['source'], 0) + 1
        degree[e['target']] = degree.get(e['target'], 0) + 1
    nodes = []
    for s in sorted(node_syms):
        n = node_ann[s]
        n['degree'] = degree.get(s, 0)
        n['is_seed'] = s in seed_set
        nodes.append(n)

    # human-readable summary of every filter that was actually applied
    unit = 'log2(TPM+1)' if omics == 'Expr' else ('log2 ratio' if omics in EXPR_THRESHOLDS else 'value')
    applied = [f'STRING confidence ≥ {score} — interaction confidence score from the STRING database (range 0–1000; the higher the score, the more reliable the evidence that the two proteins interact).']
    if shell == 1:
        applied.append(f'Neighbourhood depth: 1 — include only genes directly connected to your chosen genes in the interaction network (one hop: genes that share an interaction edge — STRING / OmniPath / regulation — with at least one chosen gene); no further expansion. Here "directly connected" means adjacent in the interaction graph, not necessarily a direct physical protein–protein contact.')
    else:
        applied.append(f'Neighbourhood depth: {shell} — include genes directly connected to your chosen genes (one hop in the interaction graph), plus their partners {shell - 1} more hop(s) outward in the interaction network. "Directly connected" means graph adjacency, not necessarily direct physical protein–protein contact.')
    if expr_baseline:
        applied.append(f'Dataset expression baseline: a partner gene is kept only if its median expression in this dataset is ≥ {th} ({unit}, where Expr values are log2(TPM+1)) — genes the dataset does not really express are excluded.')
    if enrich:
        applied.append(f'Co-expression weighting: for every pair of your chosen genes, the Spearman correlation in this dataset is computed and blended 50% with the STRING confidence to form the edge strength (α = {alpha}).')
    if clins:
        applied.append(f'Clinical-context evidence (dcoexp): for every clinical variable, patients are split into the target group and the rest, and each edge carries dcorr = co-expression in the target group − co-expression in the rest (differential co-expression, enrich_network-style). dcorr is an independent evidence column — it does not change the combined weight. Clinical variables: {", ".join(clins)}.')
    if filters:
        if filters.get('kcore'):
            applied.append(f'k-core: keep only nodes with degree ≥ {filters["kcore"]}')
        if filters.get('seed_connected'):
            applied.append('seed-connected subgraph only (BFS from seeds)')
        if filters.get('pathway_coloc'):
            applied.append('partners must share ≥ 1 KEGG/Reactome pathway with a seed')
        if filters.get('tf_coexp_min'):
            applied.append(f'TF–target edges need co-expression in ≥ {filters["tf_coexp_min"]} cell types')
        if filters.get('string_channels'):
            applied.append('STRING edges must have a score in ≥ 1 channel: ' + ', '.join(filters['string_channels']))
        if filters.get('omnipath_filters'):
            applied.append('OmniPath edges must pass: ' + ', '.join(filters['omnipath_filters']))
        if filters.get('corr_p_max') is not None and pmax is not None:
            applied.append(f'seed–seed co-expression filter: for every pair of your chosen genes, the Spearman rank correlation (ρ, range −1..1) is computed on the patients that have omics values for both genes (≥ 10 shared patients); only pairs with a two-sided p < {pmax} are kept. ρ measures monotonic association — p < {pmax} flags co-expression patterns unlikely to arise by chance. There is no separate |ρ| threshold: |ρ| enters the edge strength through the combined weight α·STRING + (1−α)·|ρ|.')
        if filters.get('tissue') == 'auto' and _dataset_tissue(project_id):
            applied.append(f'tissue baseline: {_dataset_tissue(project_id)} (GTEx tpm ≥ {_to_float(filters.get("tissue_min"), 1.0)})')

    return {
        'project': project_id,
        'omics': omics,
        'seed_genes': sorted(seed_set),
        'n_nodes': len(nodes),
        'n_edges': len(edges),
        'total_nodes': total_nodes,
        'total_edges': total_edges,
        'truncated': truncated,
        'applied_filters': applied,
        'filters': filters or {},
        'options': {'score': score, 'shell': shell, 'cerna': cerna, 'enrich': enrich,
                    'alpha': alpha, 'expr_threshold': th,
                    'dataset_tissue': _dataset_tissue(project_id)},
        'nodes': nodes,
        'edges': edges,
    }
