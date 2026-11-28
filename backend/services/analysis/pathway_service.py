"""KEGG pathway mapping (pathview-style): which KEGG pathway(s) the analysed
genes fall into. Pathways with >= min_hits (default 5) hit genes are ranked by
significance (min gene FDR from the analysis result; falls back to hit count) and
the top `max_pathways` (default 3) are rendered as KGML-based SVG with hit
genes highlighted in red. KGML is served from a local pre-built cache
(Dataset_aggregated/Interactions/KEGG_kgml) — no runtime network dependency.
"""
import json
import math
import os
import re
import sqlite3
import statistics
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape as _xml_escape

from config import GENE_ANNO_DB_PATH, INTERACTIONS_DIR as _INTERACTIONS_DIR_PATH
INTERACTIONS = str(_INTERACTIONS_DIR_PATH)
GENE_ANNO = str(GENE_ANNO_DB_PATH)
KGML_DIR = os.path.join(INTERACTIONS, 'KEGG_kgml')
# Precomputed KGML->PNG alignment table (per-pathway W/H + affine transform),
# produced by the offline calibration script (precompute_align.py). Loaded once
# and cached for the process lifetime; missing entries fall back to 1:1.
ALIGN_PATH = os.path.join(KGML_DIR, 'align.json')

# KEGG compound C-numbers → display names (common signalling/metabolite
# molecules; entries without a mapping keep their C-number)
KEGG_COMPOUND_NAMES = {
    'C00001': 'H2O', 'C00002': 'ATP', 'C00003': 'NAD+', 'C00004': 'NADP+',
    'C00005': 'NADPH', 'C00007': 'O2', 'C00008': 'ADP', 'C00009': 'Pi',
    'C00010': 'CoA', 'C00011': 'CO2', 'C00013': 'PPi', 'C00019': 'S-Adenosyl-L-homocysteine',
    'C00020': 'AMP', 'C00021': 'S-Adenosyl-L-methionine', 'C00022': 'Pyruvate',
    'C00024': 'Acetyl-CoA', 'C00025': 'L-Glutamate', 'C00026': '2-Oxoglutarate',
    'C00027': 'H2O2', 'C00031': 'D-Glucose', 'C00033': 'Acetate', 'C00036': 'Oxaloacetate',
    'C00037': 'Glycine', 'C00040': 'L-Alanine', 'C00042': 'Succinate', 'C00044': 'GTP',
    'C00047': 'L-Lysine', 'C00049': 'L-Aspartate', 'C00051': 'Glutathione',
    'C00058': 'L-Histidine', 'C00059': 'L-Leucine', 'C00062': 'L-Arginine',
    'C00063': 'L-Asparagine', 'C00064': 'L-Glutamine', 'C00065': 'L-Serine',
    'C00070': 'L-Proline', 'C00073': 'L-Methionine', 'C00076': 'Ca2+',
    'C00077': 'L-Ornithine', 'C00078': 'L-Tryptophan', 'C00079': 'L-Phenylalanine',
    'C00082': 'L-Tyrosine', 'C00085': 'FAD', 'C00088': 'L-Isoleucine',
    'C00095': 'L-Threonine', 'C00097': 'L-Cysteine', 'C00118': 'D-Glyceraldehyde 3-phosphate',
    'C00122': 'Fumarate', 'C00147': 'Putrescine', 'C00158': 'Citrate',
    'C00165': 'DAG', 'C00186': 'L-Lactate', 'C00221': 'Glucose 6-phosphate',
    'C00267': 'alpha-D-Glucose', 'C00286': 'D-Fructose 6-phosphate', 'C00305': 'GDP',
    'C00575': 'cAMP', 'C00942': 'cGMP', 'C01245': 'IP3', 'C01330': 'Na+',
    'C05981': 'PIP2',
}

# Gene symbol / legend font size in the SVG coordinate space — both must match
GENE_FS = 12

# Default 5-step omics level ramp (low → high), used when no palette is
# requested: light orange = low, deep orange = high.
OMICS_RAMP = ['#FFF3E0', '#FFB74D', '#FF9800', '#F57C00', '#E65100']

# Ramp colours valid for SVG colour attributes: hex (#rgb / #rrggbb / #rrggbbaa)
# or a small closed set of named CSS colours. Anything else (e.g. an injected
# attribute like `red" id="x`) is rejected.
_RAMP_COLOR_RE = re.compile(r'^#[0-9a-fA-F]{3,8}$')
_RAMP_COLOR_NAMES = frozenset({
    'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'brown',
    'black', 'white', 'grey', 'gray', 'cyan', 'magenta', 'teal', 'navy',
    'gold', 'maroon', 'olive', 'lime', 'silver', 'coral', 'salmon', 'tan',
    'khaki', 'indigo', 'violet', 'plum', 'orchid', 'tomato', 'wheat', 'ivory',
})


def _safe_ramp_color(c):
    """Ramp colour validated for SVG injection safety; None when invalid."""
    if not isinstance(c, str):
        return None
    v = c.strip()
    if _RAMP_COLOR_RE.match(v) or v.lower() in _RAMP_COLOR_NAMES:
        return v
    return None


def _escape(s):
    """Escape data-derived text for safe interpolation into SVG/XML."""
    return _xml_escape(str(s))


def _attr(s):
    """Escape a data-derived value for use inside a double-quoted XML attr."""
    return _escape(s).replace('"', '&quot;')


def _ramp_for(ramp):
    """Palette ramp for rendering: the caller-supplied 5-colour ramp when
    given, otherwise the default orange OMICS_RAMP (low → high). Invalid or
    SVG-injection-risky colours (not hex / not a known CSS colour name) are
    dropped, and the ramp is padded to exactly 5 steps so the legend and the
    gene fills always agree."""
    if ramp and len(ramp) >= 2:
        clean = [_safe_ramp_color(c) for c in ramp]
        r = [c for c in clean if c is not None]
        if len(r) >= 2:
            r = list(r[:5])
            while len(r) < 5:
                r.append(r[-1])
            return r
    return OMICS_RAMP


def _entrez_symbol():
    """entrez_id -> gene symbol (built lazily, cached)."""
    global _ES
    if _ES is not None:
        return _ES
    d = {}
    try:
        con = sqlite3.connect(f'file:{GENE_ANNO}?mode=ro', uri=True)
        for r in con.execute(
                'SELECT entrez_id, symbol FROM node_profile'
                ' WHERE entrez_id IS NOT NULL AND entrez_id != ""'):
            d[str(r[0])] = r[1]
        con.close()
    except Exception:
        pass
    _ES = d
    return d


_ES = None


def get_pathways(genes, fdr=None, min_hits=5, max_pathways=3, dataset=None, omics=None, ramp=None):
    """Pathways with >= min_hits hit genes, ranked by significance, top N.
    Returns [{pathway, title, hits, n_hits, significance, svg}]."""
    if not genes:
        return []
    try:
        con = sqlite3.connect(f'file:{GENE_ANNO}?mode=ro', uri=True)
        ph = ','.join('?' * len(genes))
        rows = con.execute(
            f"SELECT symbol, pathway_id, pathway_name FROM pathway"
            f" WHERE db='kegg' AND symbol IN ({ph})", list(genes)).fetchall()
        con.close()
    except Exception:
        return []
    from collections import defaultdict
    paths = defaultdict(lambda: {'hits': set(), 'title': ''})
    for sym, pid, title in rows:
        paths[pid]['hits'].add(sym)
        if not paths[pid]['title']:
            paths[pid]['title'] = title or pid
    cands = []
    for pid, d in paths.items():
        if len(d['hits']) < min_hits:
            continue
        fs = []
        if fdr:
            for g in d['hits']:
                v = fdr.get(g)
                if v is None:
                    continue
                try:
                    fs.append(float(v))
                except (TypeError, ValueError):
                    continue  # non-numeric fdr value: skip, never 500
        sig = min(fs) if fs else 1.0
        cands.append((pid, d['title'], sorted(d['hits']), sig))
    cands.sort(key=lambda x: (x[3], -len(x[2])))
    ramp_colors = _ramp_for(ramp)
    out = []
    for pid, title, hits, sig in cands[:max_pathways]:
        # colour EVERY pathway gene that has omics values in this dataset, not
        # only the hit genes — query the whole pathway's gene set
        all_genes = _pathway_genes(pid) or hits
        omics_vals = _omics_values(dataset, omics, all_genes) if dataset else {}
        svg = _render_svg(pid, hits, omics_vals, dataset, omics, ramp_colors)
        out.append({
            'pathway': pid, 'title': title, 'hits': hits,
            'n_hits': len(hits), 'significance': round(float(sig), 6), 'svg': svg,
        })
    return out


def _probes_for_gene(dataset, gene):
    """CpG probes annotated to a gene in the project's methy table (the probe
    column keys the table; a CSV `gene` annotation column links probes to
    symbols). Falls back to the gene itself when the table has no annotation
    column (cBioPortal hubs store symbols directly in the probe column)."""
    try:
        from services.analysis.analysis_engine import _db_path
        _, path = _db_path(dataset)
        if not path:
            return []
        con = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
        try:
            cols = {r[1] for r in con.execute('PRAGMA table_info(methy)')}
            if 'gene' not in cols:
                return [gene]
            rows = con.execute(
                "SELECT probe FROM methy WHERE instr(',' || upper(gene) || ',', ',' || upper(?) || ',') > 0",
                (gene,)).fetchall()
            return [r[0] for r in rows]
        finally:
            con.close()
    except Exception:
        return []


def _omics_values(dataset, omics, genes):
    """Per-gene omics median in the dataset (colours every pathway gene that is
    detectable; genes with < 3 non-normal samples are left uncoloured).
    Meth: the value unit is the CpG probe — the gene's probes are resolved via
    the methy annotation column and their medians are averaged."""
    try:
        from services.analysis.analysis_engine import _db_path, _omics_accessor, _split_id, patient_of, is_normal_sample
        from ocea.data import OCEAData
        base, _ = _split_id(dataset)
        _, path = _db_path(base)
        if not path:
            return {}
        data = OCEAData(db_dir=os.path.dirname(path))
        acc = _omics_accessor(data, omics)
        if acc is None:
            return {}
        out = {}
        for g in genes:
            keys = _probes_for_gene(base, g) if omics == 'Meth' else [g]
            if not keys:
                continue
            medians = []
            for k in keys:
                raw = acc(base, k)
                if not raw:
                    continue
                vals = []
                for s, v in raw.items():
                    if v is None or is_normal_sample(s):
                        continue
                    p = patient_of(s)
                    if p:
                        vals.append(float(v))
                if len(vals) >= 3:
                    medians.append(statistics.median(vals))
            if medians:
                out[g] = float(statistics.mean(medians))
        return out
    except Exception:
        return {}


def _pathway_genes(pid):
    """All gene symbols of a KEGG pathway from the local annotation db."""
    try:
        con = sqlite3.connect(f'file:{GENE_ANNO}?mode=ro', uri=True)
        rows = con.execute(
            "SELECT symbol FROM pathway WHERE db='kegg' AND pathway_id=?",
            (pid,)).fetchall()
        con.close()
        return sorted({r[0] for r in rows})
    except Exception:
        return []


_OMICS_DISPLAY = {
    'Expr': 'Expression', 'Meth': 'Methy', 'CNA': 'CNV',
    'Prot': 'Protein', 'Phospho': 'Phosphorylation',
    'Acetyl': 'Acetylation', 'Glyco': 'Glycosylation', 'Ubi': 'Ubiquitination',
}


def _omics_title(dataset, omics):
    """Legend title with the value scale, e.g. 'Expression, log2(TPM+1)',
    'Methy, beta values', 'CNV, ASCAT call'. Uses the per-dataset axis label
    recorded at build time; falls back to the bare omics display name."""
    name = _OMICS_DISPLAY.get(omics, omics)
    if not dataset:
        return name
    try:
        from services.analysis.analysis_engine import _axis_label_map, _split_id
        hub = _split_id(dataset)[0]
        axis = _axis_label_map().get(hub, {}).get(omics, '')
    except Exception:
        axis = ''
    return f'{name}, {axis}' if axis else name


def _ramp_labels(vmin, vmax):
    """Value labels under ramp segments 1/3/5 (min/mid/max). Falls back to
    generic low/high when there is no data range to show."""
    if vmax <= vmin:
        return ('low', '', 'high')
    def fmt(v):
        return f'{round(float(v), 2):g}'
    return (fmt(vmin), fmt((vmin + vmax) / 2), fmt(vmax))


def _append_legend(svg, width, title, vmin, vmax, ramp=None):
    """Append the compact two-row legend to an SVG element list: row 1 =
    title + colour ramp + swatches ('Undetected' grey / 'hit' red); row 2 =
    min/mid/max values right under ramp segments 1/3/5. Font is GENE_FS —
    identical to the gene labels."""
    title = title or 'gene expression'
    fs = GENE_FS
    t_w = max(60, int(len(title) * fs * 0.58) + 4)
    seg_w = 28.0
    ramp_w = 5 * seg_w
    und_w = int(len('Undetected') * fs * 0.58) + 2
    hit_w = int(len('hit') * fs * 0.58) + 2
    LW = 12 + t_w + 8 + ramp_w + 10 + 20 + und_w + 6 + 20 + hit_w
    lx = max(8, width - LW - 8)
    ly = 6
    svg.append(f'<rect x="{lx}" y="{ly}" width="{LW}" height="36" rx="4" fill="#ffffff" fill-opacity="0.92" stroke="#d0d5dd"/>')
    x = lx + 10
    svg.append(f'<text x="{x}" y="{ly + 17}" font-size="{fs}" fill="#333">{_escape(title)}</text>')
    x += t_w
    ramp_x = x
    _RAMP = _ramp_for(ramp)
    for _i, _c in enumerate(_RAMP):
        svg.append(f'<rect x="{x + _i * seg_w:.1f}" y="{ly + 8}" width="{seg_w - 1:.1f}" height="12" fill="{_c}"/>')
    x += ramp_w + 10
    svg.append(f'<rect x="{x}" y="{ly + 8}" width="14" height="12" fill="#e2e6ec" stroke="#9aa3ad"/>')
    x += 20
    svg.append(f'<text x="{x}" y="{ly + 17}" font-size="{fs}" fill="#333">Undetected</text>')
    x += und_w + 6
    svg.append(f'<rect x="{x}" y="{ly + 8}" width="14" height="12" fill="#ffffff" fill-opacity="0.62" stroke="#7f2a1d" stroke-width="1.5"/>')
    x += 20
    svg.append(f'<text x="{x}" y="{ly + 17}" font-size="{fs}" fill="#333">hit</text>')
    y2 = ly + 32
    lo, mid, hi = _ramp_labels(vmin, vmax)
    svg.append(f'<text x="{ramp_x:.1f}" y="{y2}" font-size="{fs}" fill="#555">{lo}</text>')
    if mid:
        # centre of the 3rd ramp segment (2.5 * seg_w), not its left edge
        svg.append(f'<text x="{ramp_x + 2.5 * seg_w:.1f}" y="{y2}" font-size="{fs}" fill="#555" text-anchor="middle">{mid}</text>')
    svg.append(f'<text x="{ramp_x + 5 * seg_w:.1f}" y="{y2}" font-size="{fs}" fill="#555" text-anchor="end">{hi}</text>')


def _edge_point(cx, cy, w, h, tx, ty):
    """Point on a rectangle's edge along the direction to (tx, ty)."""
    dx, dy = tx - cx, ty - cy
    if dx == 0 and dy == 0:
        return cx, cy
    sx = (w / 2) / abs(dx) if dx else float('inf')
    sy = (h / 2) / abs(dy) if dy else float('inf')
    t = min(sx, sy, 1.0)
    return cx + dx * t, cy + dy * t


def _arrow(svg, sx, sy, ex, ey, value):
    """Direction marker at the edge end: triangle (activation/expression),
    T-bar (inhibition), dot (phosphorylation); otherwise no marker."""
    dx, dy = ex - sx, ey - sy
    L = math.hypot(dx, dy) or 1.0
    ux, uy = dx / L, dy / L
    px, py = -uy, ux
    if '&gt;' in value or '>' in value:
        tip = f'{ex:.1f},{ey:.1f}'
        b1 = f'{ex - ux * 8 + px * 4.5:.1f},{ey - uy * 8 + py * 4.5:.1f}'
        b2 = f'{ex - ux * 8 - px * 4.5:.1f},{ey - uy * 8 - py * 4.5:.1f}'
        svg.append(f'<polygon points="{tip} {b1} {b2}" fill="#6b7686" stroke="none"/>')
    elif '|' in value:
        svg.append(f'<line x1="{ex - ux * 7 + px * 4:.1f}" y1="{ey - uy * 7 + py * 4:.1f}" '
                   f'x2="{ex - ux * 7 - px * 4:.1f}" y2="{ey - uy * 7 - py * 4:.1f}" stroke="#6b7686" stroke-width="1.6"/>')
    elif '+' in value:
        svg.append(f'<circle cx="{ex:.1f}" cy="{ey:.1f}" r="2" fill="#6b7686"/>')


def _png_size(path):
    """PNG pixel size from the IHDR chunk (no PIL dependency)."""
    try:
        with open(path, 'rb') as f:
            head = f.read(24)
        if head[:8] != b'\x89PNG\r\n\x1a\n':
            return None, None
        return int.from_bytes(head[16:20], 'big'), int.from_bytes(head[20:24], 'big')
    except Exception:
        return None, None


_ALIGN = None


def _align_table():
    """Precomputed KGML->PNG alignment: {pid: {W, H, sx, bx, sy, by}} loaded
    once from align.json and cached for the process lifetime. {} when the
    table is missing (rendering falls back to 1:1 KGML==pixel)."""
    global _ALIGN
    if _ALIGN is not None:
        return _ALIGN
    d = {}
    try:
        with open(ALIGN_PATH) as f:
            d = json.load(f).get('pathways', {})
    except Exception:
        pass
    _ALIGN = d
    return d


def _get_png(pid):
    """Path to a cached KEGG official pathway PNG (has membranes / all text &
    lines the KGML omits); downloads it on first use. None when unavailable.
    The download goes to a temp file in the same directory and is moved into
    place with os.replace, so concurrent requests can never observe (or leave
    behind) a half-written PNG."""
    p = os.path.join(KGML_DIR, f'{pid}.png')
    if os.path.exists(p) and os.path.getsize(p) > 1000:
        return p
    import urllib.request
    url = f'https://www.kegg.jp/kegg/pathway/{pid[:3]}/{pid}.png'
    tmp = f'{p}.tmp-{os.getpid()}'
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=15) as r:
            data = r.read()
        if data[:8] == b'\x89PNG\r\n\x1a\n':
            with open(tmp, 'wb') as f:
                f.write(data)
            os.replace(tmp, p)  # atomic: readers never see a partial file
            return p
    except Exception:
        pass
    finally:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass
    return None


def _text_color(hex_fill):
    """Black or white text colour by fill luminance (mid ramp colours need
    dark text, deep blue/red need white)."""
    try:
        h = hex_fill.lstrip('#')
        r, g, b = (int(h[i:i + 2], 16) for i in (0, 2, 4))
        lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
        return '#333333' if lum > 0.6 else '#ffffff'
    except Exception:
        return '#333333'


def _fit_font(label, w, base=GENE_FS):
    """Largest font size that fits the label inside a w-px wide box."""
    fs = base
    while fs > 5 and len(label) * fs * 0.55 > w - 4:
        fs -= 1
    return fs


def _render_svg_png(pid, hits, omics_vals, png_path, title=None, ramp=None):
    """KEGG official PNG background (membranes, all lines & labels included).
    Every gene box is re-drawn with an (almost) opaque fill that covers the
    PNG's own gene label and re-printed with its gene symbol on top; every
    pathway gene with omics values in this dataset is tinted by its level.
    Falls back to the pure-vector renderer when the PNG is missing."""
    hit_set = set(hits)
    align = _align_table().get(pid)
    if align:
        png_w, png_h = int(align['W']), int(align['H'])
        sx, bx = float(align.get('sx', 1.0)), float(align.get('bx', 0.0))
        sy, by = float(align.get('sy', 1.0)), float(align.get('by', 0.0))
    else:
        # fallback (no calibration entry): 1:1 KGML==pixel, size from the PNG
        png_w, png_h = _png_size(png_path)
        sx = sy = 1.0
        bx = by = 0.0
    if not png_w or not png_h:
        png_w, png_h = 1187, 815
    try:
        root = ET.parse(os.path.join(KGML_DIR, f'{pid}.kgml')).getroot()
    except Exception:
        root = None
    ez = _entrez_symbol()
    # KGML graphics (x, y) is the gene-box CENTRE in PNG pixels (calibrated
    # 1:1: sx=sy=1, by=-0.5); convert to the box's top-left corner for <rect>.
    genes = []   # {x, y, w, h, syms}
    if root is not None:
        for en in root.iter('entry'):
            gr = en.find('graphics')
            if gr is None or gr.get('x') is None:
                continue
            try:
                x = float(gr.get('x')); y = float(gr.get('y'))
                w = float(gr.get('width') or gr.get('w') or 46)
                h = float(gr.get('height') or gr.get('h') or 17)
            except (TypeError, ValueError):
                continue
            if (en.get('type') or '') == 'gene':
                name = en.get('name') or ''
                # KGML lists several Entrez ids space-separated
                # ('hsa:3706 hsa:3707 hsa:80271') — keep every one of them
                entrezs = [n.split(':')[-1] for n in name.replace(';', ' ').split() if ':' in n]
                syms = [ez.get(e) for e in entrezs if ez.get(e)]
                genes.append({'x': x, 'y': y, 'w': max(w, 6), 'h': max(h, 6), 'syms': syms})

    vals = [v for v in omics_vals.values() if v is not None]
    _RAMP = _ramp_for(ramp)
    vmin, vmax = (min(vals), max(vals)) if vals else (0.0, 1.0)

    def level_fill(v):
        if vmax <= vmin:
            return _RAMP[2]
        t = (v - vmin) / (vmax - vmin)
        seg = t * (len(_RAMP) - 1)
        return _RAMP[min(int(round(seg)), len(_RAMP) - 1)]

    svg = [f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
           f'width="{png_w}" height="{png_h}" viewBox="0 0 {png_w} {png_h}" font-family="Inter, Arial, sans-serif" font-size="11">']
    import base64
    with open(png_path, 'rb') as f:
        b64 = base64.b64encode(f.read()).decode()
    svg.append(f'<image href="data:image/png;base64,{b64}" x="0" y="0" width="{png_w}" height="{png_h}"/>')
    for g in genes:
        hit = next((s for s in g['syms'] if s in hit_set), None)
        v = next((omics_vals.get(s) for s in g['syms']
                  if omics_vals.get(s) is not None), None)
        if v is not None:
            fill = level_fill(v)
            stroke = '#7f2a1d' if hit else '#9aa3ad'
            sw = 3 if hit else 1
        else:
            # gene without an omics value: grey box, but a hit gene still gets
            # the bold red outline so it is visible even without expression data
            fill = '#e2e6ec'
            stroke = '#7f2a1d' if hit else '#9aa3ad'
            sw = 3 if hit else 1
        gx = sx * g['x'] + bx - g['w'] / 2
        gy = sy * g['y'] + by - g['h'] / 2
        # near-opaque fill hides the PNG's own gene label; symbol re-printed on top
        # hit genes carry data-hit="1" so the frontend can toggle the highlight
        dhit = ' data-hit="1"' if hit else ''
        svg.append(f'<rect x="{gx:.1f}" y="{gy:.1f}" width="{g["w"]:.1f}" height="{g["h"]:.1f}" '
                   f'rx="3" fill="{fill}" fill-opacity="0.95" stroke="{stroke}" stroke-width="{sw}"{dhit}/>')
        if g['syms']:
            label = hit if hit else g['syms'][0]
            fs = _fit_font(label, g['w'])
            max_chars = max(2, int((g['w'] - 4) / (fs * 0.55)))
            if len(label) > max_chars:
                label = label[:max_chars - 1] + '\u2026'
            fc = _text_color(fill)
            svg.append(f'<text x="{gx + g["w"] / 2:.1f}" y="{gy + g["h"] / 2 + 3:.1f}" text-anchor="middle" '
                       f'font-size="{fs}" font-weight="600" fill="{fc}">{_escape(label)}</text>')
    # legend: two compact rows, top-right — same style in both renderers
    _append_legend(svg, png_w, title, vmin, vmax, ramp)
    svg.append('</svg>')
    return ''.join(svg)


def _render_svg(pid, hits, omics_vals=None, dataset=None, omics=None, ramp=None):
    """KGML -> SVG: gene boxes (rounded corners) coloured by the dataset's omics
    level (deep = high, pale = low, shade by magnitude), pathway relations drawn
    as lines with direction markers (activation arrow, inhibition T-bar),
    compounds / maps kept as background shapes. Returns '' when the KGML cache
    is missing."""
    omics_vals = omics_vals or {}
    hit_set = set(hits)
    # prefer the official KEGG PNG (membranes + every line/label the KGML omits)
    # with an omics-coloured overlay; falls back to pure vector SVG
    title = _omics_title(dataset, omics)
    _png = _get_png(pid)
    if _png:
        return _render_svg_png(pid, hits, omics_vals, _png, title, ramp)
    path = os.path.join(KGML_DIR, f'{pid}.kgml')
    if not os.path.exists(path):
        return ''
    try:
        root = ET.parse(path).getroot()
    except Exception:
        return ''
    ez = _entrez_symbol()
    xs, ys = [], []
    rects = {}   # entry id -> rect
    order = []
    for en in root.iter('entry'):
        gr = en.find('graphics')
        if gr is None or gr.get('x') is None:
            continue
        try:
            x = float(gr.get('x'))
            y = float(gr.get('y'))
            # KGML uses width/height attributes (older files used w/h)
            w = float(gr.get('width') or gr.get('w') or 46)
            h = float(gr.get('height') or gr.get('h') or 17)
        except (TypeError, ValueError):
            continue
        xs.append(x)
        ys.append(y)
        eid = en.get('id')
        typ = en.get('type') or ''
        r = {'id': eid, 'x': x, 'y': y, 'w': max(w, 6), 'h': max(h, 6), 'kind': typ, 'label': ''}
        if typ == 'gene':
            name = en.get('name') or ''
            # KGML lists several Entrez ids space-separated
            # ('hsa:3706 hsa:3707 hsa:80271') — keep every one of them
            entrezs = [n.split(':')[-1] for n in name.replace(';', ' ').split() if ':' in n]
            syms = [ez.get(e) for e in entrezs if ez.get(e)]
            r['syms'] = syms
            r['label'] = ';'.join(syms[:4]) if syms else (entrezs[0] if entrezs else '')
        elif typ == 'map':
            # pathway background: transparent frame, title text outside the box
            r['label'] = (gr.get('name') or '').replace('TITLE:', '').strip()
        elif typ in ('compound', 'reaction', 'ortholog'):
            # compounds (Ca2+, ATP, …) carry a name shown inside the shape;
            # C-numbers are translated to their common display name
            raw = (gr.get('name') or '').split(';')[0].strip()
            r['label'] = KEGG_COMPOUND_NAMES.get(raw, raw)
        elif typ == 'group':
            # complexes / membrane placeholders have no display name ("undefined")
            r['label'] = ''
        rects[eid] = r
        order.append(eid)
    if not rects:
        return ''
    # draw non-gene shapes first so gene boxes always sit on top
    order.sort(key=lambda eid: 0 if rects[eid]['kind'] == 'gene' else 1)
    rels = []
    for rel in root.iter('relation'):
        e1, e2 = rel.get('entry1'), rel.get('entry2')
        if e1 not in rects or e2 not in rects:
            continue
        # one relation can carry several subtypes (e.g. activation + binding) —
        # draw each as its own edge instead of dropping all but the first
        sts = rel.findall('subtype')
        if not sts:
            rels.append((e1, e2, '---', ''))
        for st in sts:
            rels.append((e1, e2, st.get('value') or '---', st.get('name') or ''))
    W = int(max(xs)) + 80
    H = int(max(ys)) + 60
    svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" font-family="Inter, Arial, sans-serif" font-size="11">',
           f'<rect width="{W}" height="{H}" fill="#ffffff"/>']

    # absolute-level gradient (pale → deep, 5 steps) over the omics values
    vals = [v for v in omics_vals.values() if v is not None]
    _RAMP = _ramp_for(ramp)
    vmin = min(vals) if vals else 0.0
    vmax = max(vals) if vals else 1.0

    def level_fill(v):
        """Discrete step of the gradient for an absolute omics level."""
        if vmax <= vmin:
            return _RAMP[2]
        t = (v - vmin) / (vmax - vmin)
        seg = t * (len(_RAMP) - 1)
        return _RAMP[min(int(round(seg)), len(_RAMP) - 1)]

    # edges first so the boxes cover the line ends
    for e1, e2, arrow, sname in rels:
        r1, r2 = rects[e1], rects[e2]
        x1, y1 = r1['x'] + r1['w'] / 2, r1['y'] + r1['h'] / 2
        x2, y2 = r2['x'] + r2['w'] / 2, r2['y'] + r2['h'] / 2
        sx, sy = _edge_point(x1, y1, r1['w'], r1['h'], x2, y2)
        ex, ey = _edge_point(x2, y2, r2['w'], r2['h'], x1, y1)
        # dashed for indirect (..&gt;), dotted for missing interaction (-/-)
        dash = ' stroke-dasharray="4 3"' if '..' in arrow else (' stroke-dasharray="1 3"' if '/' in arrow else '')
        svg.append(f'<line x1="{sx:.1f}" y1="{sy:.1f}" x2="{ex:.1f}" y2="{ey:.1f}" stroke="#8894a6" stroke-width="1.3"{dash}/>')
        _arrow(svg, sx, sy, ex, ey, arrow)
        # post-translational marker: label the edge with +p
        if '+' in arrow or sname == 'phosphorylation':
            svg.append(f'<text x="{(sx + ex) / 2:.1f}" y="{(sy + ey) / 2 - 3:.1f}" text-anchor="middle" font-size="9" fill="#8a6d00">+p</text>')

    for eid in order:
        r = rects[eid]
        kind = r['kind']
        rx = '3'
        dash = ''
        if kind == 'gene':
            hit = next((s for s in (r.get('syms') or []) if s in hit_set), None)
            v = next((omics_vals.get(s) for s in (r.get('syms') or [])
                      if omics_vals.get(s) is not None), None)
            if v is not None:
                fill = level_fill(v)
                stroke, sw, fw, fc = '#8a94a6', 1.2, 700, '#333333'
            else:
                # no omics value (hit or not) — uniform grey
                fill, stroke, sw, fw, fc = '#e2e6ec', '#b6bec9', 1, 500, '#4a5462'
        elif kind == 'compound':
            fill, stroke, sw, fw, fc = '#fdf3d8', '#d4b96a', 1, 400, '#7a6a2f'
            rx = '50%'   # KEGG compounds are small circles
        elif kind == 'map':
            fill, stroke, sw, fw, fc = 'none', '#c9d4e3', 1, 500, '#5a6b80'
            dash = ' stroke-dasharray="5 3"'
        elif kind == 'group':
            fill, stroke, sw, fw, fc = 'none', '#c9d4e3', 1, 400, '#5a6b80'
            dash = ' stroke-dasharray="5 3"'
        else:
            fill, stroke, sw, fw, fc = '#eef6f5', '#6fc3ba', 1, 400, '#2f6b63'
        svg.append(f'<rect x="{r["x"]:.1f}" y="{r["y"]:.1f}" width="{r["w"]:.1f}" height="{r["h"]:.1f}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{dash}/>')
        if r['label']:
            if kind == 'map':
                # title text above the transparent frame, never overlapping it
                svg.append(f'<text x="{r["x"] + r["w"] / 2:.1f}" y="{r["y"] - 6:.1f}" text-anchor="middle" font-weight="{fw}" fill="{fc}">{_escape(r["label"])}</text>')
            elif kind in ('compound', 'reaction', 'ortholog'):
                # small name inside the shape (Ca2+, ATP, …)
                svg.append(f'<text x="{r["x"] + r["w"] / 2:.1f}" y="{r["y"] + r["h"] / 2 + 3:.1f}" text-anchor="middle" font-size="9" fill="{fc}">{_escape(r["label"])}</text>')
            else:
                svg.append(f'<text x="{r["x"] + r["w"] / 2:.1f}" y="{r["y"] + r["h"] / 2 + 4:.1f}" text-anchor="middle" font-weight="{fw}" fill="{fc}">{_escape(r["label"])}</text>')

    # legend: two compact rows, top-right — same style as the PNG overlay
    _append_legend(svg, W, title, vmin, vmax, ramp)
    svg.append('</svg>')
    return ''.join(svg)
