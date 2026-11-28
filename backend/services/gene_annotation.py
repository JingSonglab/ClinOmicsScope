"""
gene_annotation.py -- human gene identifier lookup service.

Backed by the org.Hs.eg.db OrgDb SQLite export (Dataset_aggregated/org.Hs.eg.sqlite,
AnnotationDbi schema 2.1, Homo sapiens TAXID 9606, Entrez Gene 2026-Mar18). Used by
the Analysis page's "Gene Not Found?" modal: the user picks an ID type (symbol,
Entrez ID, alias, Ensembl, UniProt, or RefSeq) and we resolve it to the canonical
HUGO symbol + Entrez ID + aliases + description.

The connection is opened lazily and cached for the process lifetime (no warmup —
the 400 MB file is only touched on first lookup). All reads are read-only.
"""
import sqlite3
import threading
from typing import Dict, List

from config import GENE_ORGD_DB_PATH

# org.Hs.eg.db OrgDb export: the gene-annotation index, not the interaction graph
# in GENE_ANNO_DB_PATH (Interactions/regulation/gene_anno.sqlite).
DB_PATH = str(GENE_ORGD_DB_PATH)

_lock = threading.Lock()
_conn: "sqlite3.Connection | None" = None

# max aliases returned per gene (keeps the modal row compact)
MAX_ALIASES_PER_GENE = 10

# id_type -> (join FROM clause, column to match). Every table carries _id which
# links to gene_info/_id (symbol + description) and genes/_id (Entrez id).
ID_TYPES = {
    'symbol': {'from': 'gene_info gi JOIN genes g ON g._id = gi._id',
               'col': 'gi.symbol'},
    'entrez': {'from': 'gene_info gi JOIN genes g ON g._id = gi._id',
               'col': 'g.gene_id'},
    'ensembl': {'from': 'ensembl e JOIN gene_info gi ON gi._id = e._id '
                        'JOIN genes g ON g._id = gi._id',
                'col': 'e.ensembl_id'},
    'ensembl_prot': {'from': 'ensembl_prot ep JOIN gene_info gi ON gi._id = ep._id '
                             'JOIN genes g ON g._id = gi._id',
                     'col': 'ep.prot_id'},
    'ensembl_trans': {'from': 'ensembl_trans et JOIN gene_info gi ON gi._id = et._id '
                              'JOIN genes g ON g._id = gi._id',
                      'col': 'et.trans_id'},
    'uniprot': {'from': 'uniprot u JOIN gene_info gi ON gi._id = u._id '
                        'JOIN genes g ON g._id = gi._id',
                'col': 'u.uniprot_id'},
    'refseq': {'from': 'refseq r JOIN gene_info gi ON gi._id = r._id '
                       'JOIN genes g ON g._id = gi._id',
               'col': 'r.accession'},
    'accession': {'from': 'accessions ac JOIN gene_info gi ON gi._id = ac._id '
                          'JOIN genes g ON g._id = gi._id',
                  'col': 'ac.accession'},
    'ucsc': {'from': 'ucsc uc JOIN gene_info gi ON gi._id = uc._id '
                     'JOIN genes g ON g._id = gi._id',
             'col': 'uc.ucsc_id'},
    'pfam': {'from': 'pfam pf JOIN gene_info gi ON gi._id = pf._id '
                     'JOIN genes g ON g._id = gi._id',
             'col': 'pf.pfam_id'},
    'prosite': {'from': 'prosite ps JOIN gene_info gi ON gi._id = ps._id '
                        'JOIN genes g ON g._id = gi._id',
                'col': 'ps.prosite_id'},
}


def _get_conn() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        with _lock:
            if _conn is None:
                _conn = sqlite3.connect(f'file:{DB_PATH}?mode=ro', uri=True,
                                        check_same_thread=False)
    return _conn


def _entries(con, sql: str, args, limit: int) -> List[dict]:
    rows = con.execute(sql, args).fetchall()[:limit]
    if not rows:
        return []
    # batch alias fetch for the matched internal ids
    ids = [r[0] for r in rows]
    ph = ','.join('?' * len(ids))
    alias_map: Dict[int, List[str]] = {i: [] for i in ids}
    for _id, al in con.execute(
            f'SELECT _id, alias_symbol FROM alias WHERE _id IN ({ph}) ORDER BY alias_symbol',
            ids):
        if _id in alias_map and len(alias_map[_id]) < MAX_ALIASES_PER_GENE:
            alias_map[_id].append(al)
    out = []
    for _id, symbol, gene_name, gene_id in rows:
        out.append({
            'symbol': symbol,
            'entrez': gene_id,
            'description': gene_name or '',
            'aliases': alias_map.get(_id, []),
        })
    return out


def lookup(query: str, id_type: str = 'symbol', limit: int = 20) -> List[dict]:
    """Resolve a gene identifier of the given type to canonical entries.

    Exact match first, then prefix fallback (case-insensitive) so partial input
    still finds candidates. The 'symbol' type additionally falls back to the
    gene's alias list (alias exact match between symbol-exact and symbol-prefix):
      symbol exact -> alias exact -> symbol prefix.
    Returns a list of {symbol, entrez, description, aliases}; empty list when
    nothing matches or the id_type is unknown.
    """
    q = (query or '').strip()
    if not q:
        return []
    con = _get_conn()
    up = q.upper()

    if id_type == 'symbol':
        spec = ID_TYPES['symbol']
        sel = f'SELECT DISTINCT gi._id, gi.symbol, gi.gene_name, g.gene_id FROM {spec["from"]}'
        res = _entries(con, f'{sel} WHERE upper(gi.symbol) = upper(?) LIMIT ?',
                       (q, limit), limit)
        if res:
            return res
        # alias fallback: gene-symbol aliases resolve to the same canonical symbol
        sel_a = ('SELECT DISTINCT gi._id, gi.symbol, gi.gene_name, g.gene_id '
                 'FROM alias a JOIN gene_info gi ON gi._id = a._id '
                 'JOIN genes g ON g._id = gi._id')
        res = _entries(con, f'{sel_a} WHERE upper(a.alias_symbol) = upper(?) LIMIT ?',
                       (q, limit), limit)
        if res:
            return res
        return _entries(con, f'{sel} WHERE upper(gi.symbol) LIKE ? LIMIT ?',
                        (f'{up}%', limit), limit)

    spec = ID_TYPES.get(id_type)
    if spec is None:
        return []
    select = (f'SELECT DISTINCT gi._id, gi.symbol, gi.gene_name, g.gene_id '
              f'FROM {spec["from"]}')
    res = _entries(con, f'{select} WHERE upper({spec["col"]}) = upper(?) LIMIT ?',
                   (q, limit), limit)
    if res:
        return res
    return _entries(con, f'{select} WHERE upper({spec["col"]}) LIKE ? LIMIT ?',
                    (f'{up}%', limit), limit)
