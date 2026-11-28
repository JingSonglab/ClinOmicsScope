"""Export the raw result figures of the /analysis page — figures only, no page chrome.

For every result tab we run a real analysis with the built-in examples and use
the page's own export buttons (the translucent SVG / PNG pair in the corner of
each chart) to save each figure on its own. Three kinds of figure are handled:

* every echarts box (`.echarts-for-react`) — SVG straight from echarts, PNG
  rasterised by the page at 3x
* the Network tab (cytoscape canvas) — its own PNG / SVG buttons
* the Pathview tab (server-rendered KEGG SVG, SVG button only) — the SVG comes
  from the page and the PNG is an element screenshot of that same SVG

Usage:
    venv/bin/python3 scripts/analysis_gallery/export_result_figures.py --only bulk
    venv/bin/python3 scripts/analysis_gallery/export_result_figures.py
"""
import argparse
import json
import re
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).parent
OUT = HERE / 'out'
DEFAULT_BASE = 'https://bioinforlab.org.cn/clinomicscope'
VIEWPORT = {'width': 1560, 'height': 1120}

RESULT_TABS = {
    'bulk': [('bubble', 'Bubble'), ('network', 'Network'), ('boxplot', 'Boxplot'), ('profile', 'Profile'),
             ('survival', 'Survival'), ('forest', 'Forest'), ('sankey', 'Sankey'), ('heatmap', 'Heatmap'),
             ('association', 'Association'), ('roc', 'ROC'), ('gsea', 'GSEA'), ('pathview', 'Pathview'),
             ('embedding', '3D Embedding')],
    'scrna': [('scrna', 'scRNA')],
    'spatial': [('spatial', 'Spatial')],
}
EXAMPLE_LABEL = {'bulk': 'TCGA-KIRC bulk', 'scrna': 'ccRCC scRNA (ICB)', 'spatial': 'ccRCC spatial'}

# Mark every figure in the active pane with data-gal="<n>" and describe it.
COLLECT_JS = """() => {
  const pane = document.querySelector('.ant-tabs-tabpane-active');
  if (!pane) return [];
  const out = [];
  const strip = (t) => (t || '')
      .replace(/\\bAbbr\\b|\\bPalette\\b|Biological interpretation|Color scheme|Download/gi, ' ')
      .replace(/\\s+/g, ' ').trim();
  // a figure usually sits under its own caption / heading; take the closest short
  // one (gene · endpoint, panel title) instead of the long interpretation prose
  const headOf = (el) => {
    let p = el.parentElement;
    for (let i = 0; i < 6 && p; i += 1) {
      const cand = [...p.querySelectorAll('strong, b, h1, h2, h3, h4, h5, .ant-card-head-title')]
        .map(n => strip(n.innerText))
        .filter(t => t && t.length <= 90 && !/^Biological interpretation/i.test(t));
      if (cand.length) return cand[0];
      p = p.parentElement;
    }
    return '';
  };
  const ctxOf = (el, fallback) => headOf(el) || fallback || '';
  const add = (el, kind, fallback) => {
    el.setAttribute('data-gal', String(out.length));
    out.push({
      kind,
      index: out.length,
      ctx: ctxOf(el, fallback),
      box: (() => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })(),
    });
  };
  const seen = new Set();
  // 1. echarts boxes
  pane.querySelectorAll('div.echarts-for-react').forEach(el => {
    if (seen.has(el)) return;
    seen.add(el);
    add(el, 'echarts', 'enrichment view');
  });
  // 2. cytoscape network canvas (Network tab)
  pane.querySelectorAll('canvas').forEach(el => {
    if (el.closest('div.echarts-for-react')) return;
    const holder = el.closest('div[style*="height"]') || el.parentElement;
    if (!holder || seen.has(holder)) return;
    seen.add(holder);
    add(holder, 'canvas', 'interaction network');
  });
  // 3. server-rendered KEGG pathway SVG (Pathview tab)
  pane.querySelectorAll('svg').forEach(el => {
    if (el.closest('div.echarts-for-react')) return;
    if (el.classList.contains('anticon') || el.closest('.anticon')) return;
    const r = el.getBoundingClientRect();
    if (r.width < 320 || r.height < 120) return;
    if (seen.has(el)) return;
    seen.add(el);
    add(el, 'svg', 'KEGG pathway map');
  });
  return out;
}"""

# Find the export button for data-gal="idx" by title or visible text, then click.
CLICK_JS = """([idx, want]) => {
  const pane = document.querySelector('.ant-tabs-tabpane-active');
  if (!pane) return 'no-pane';
  const fig = pane.querySelector(`[data-gal="${idx}"]`);
  if (!fig) return 'no-figure';
  const norm = (s) => (s || '').trim().toUpperCase();
  let node = fig;
  for (let depth = 0; depth < 7 && node; depth += 1) {
    const btn = [...node.querySelectorAll('button')].find(b => {
      const t = norm(b.getAttribute('title'));
      const x = norm(b.innerText);
      return want === 'SVG' ? (t.includes('SVG') || x === 'SVG')
                            : (t.includes('PNG') || x === 'PNG');
    });
    if (btn) { btn.click(); return 'clicked'; }
    node = node.parentElement;
  }
  return 'no-button';
}"""


def dismiss_cookies(pg):
    for label in ('Accept', 'I agree', 'Got it'):
        loc = pg.get_by_role('button', name=re.compile(label, re.I))
        if loc.count():
            try:
                loc.first.click(timeout=1500)
                pg.wait_for_timeout(300)
                return
            except Exception:
                pass


def slug(text: str, limit: int = 34) -> str:
    s = re.sub(r'[^A-Za-z0-9]+', '-', text).strip('-').lower()
    return s[:limit] or 'fig'


SERIALIZE_SVG_JS = """(idx) => {
  const pane = document.querySelector('.ant-tabs-tabpane-active');
  if (!pane) return null;
  const fig = pane.querySelector(`[data-gal="${idx}"]`);
  if (!fig) return null;
  const svg = fig.tagName.toLowerCase() === 'svg' ? fig : fig.querySelector('svg');
  if (!svg) return null;
  const clone = svg.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  const r = svg.getBoundingClientRect();
  if (!clone.getAttribute('width')) clone.setAttribute('width', String(Math.round(r.width)));
  if (!clone.getAttribute('height')) clone.setAttribute('height', String(Math.round(r.height)));
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('x', '0'); bg.setAttribute('y', '0');
  bg.setAttribute('width', clone.getAttribute('width'));
  bg.setAttribute('height', clone.getAttribute('height'));
  bg.setAttribute('fill', '#ffffff');
  clone.insertBefore(bg, clone.firstChild);
  return clone.outerHTML;
}"""


def svg_to_png(context, svg_text: str, out_path: Path):
    """Rasterise a standalone SVG string to PNG with an isolated 1x page."""
    shot = context.new_page()
    try:
        shot.set_viewport_size({'width': 2000, 'height': 1500})
        shot.set_content(
            '<html><body style="margin:0;background:#fff">' + svg_text + '</body></html>',
            wait_until='load')
        el = shot.locator('svg').first
        el.screenshot(path=str(out_path), type='png')
    finally:
        shot.close()


SPINNING_JS = """() => !!document.querySelector('.ant-tabs-tabpane-active .ant-spin-spinning')"""


def wait_for_figures(pg, timeout: float = 150.0, min_wait: float = 6.0, settle: int = 3):
    """Charts mount asynchronously (KEGG, STRING, GSEA permutations, spatial/UMAP
    layers) — wait out the tab's spinner, then poll until the figure count is stable."""
    t0 = time.time()
    prev, stable, figs = -1, 0, []
    while time.time() - t0 < timeout:
        figs = pg.evaluate(COLLECT_JS)
        n = len(figs)
        busy = pg.evaluate(SPINNING_JS)
        elapsed = time.time() - t0
        if n == prev and n > 0 and not busy and elapsed >= min_wait:
            stable += 1
            if stable >= settle:
                return figs
        else:
            stable = 0
        prev = n
        pg.wait_for_timeout(1500)
    return figs


def grab_download(pg, idx: int, want: str, path: Path, timeout: int = 90_000) -> bool:
    try:
        with pg.expect_download(timeout=timeout) as info:
            res = pg.evaluate(CLICK_JS, [idx, want])
        if res != 'clicked':
            return False
        info.value.save_as(str(path))
        return path.exists() and path.stat().st_size > 500
    except Exception as e:
        print(f'      ! {want} download failed: {e}', flush=True)
        return False


SLOW_TABS = {'scrna': 240.0, 'spatial': 240.0, 'embedding': 180.0, 'gsea': 180.0, 'pathview': 180.0}


def export_tab(pg, example: str, tab_key: str, tab_label: str, index: list):
    tab = pg.locator(f'.analysis-results-tab:has-text("{tab_label}")').first
    if not tab.count():
        print(f'  ! tab missing: {tab_label}', flush=True)
        return
    tab.scroll_into_view_if_needed(timeout=10_000)
    tab.click(timeout=20_000)
    pg.wait_for_timeout(2000)
    figs = wait_for_figures(pg, timeout=SLOW_TABS.get(tab_key, 150.0),
                            min_wait=10.0 if tab_key in SLOW_TABS else 5.0)
    print(f'  {tab_label}: {len(figs)} figure(s)', flush=True)
    tab_dir = OUT / example / tab_key
    tab_dir.mkdir(parents=True, exist_ok=True)
    for n, fig in enumerate(figs, start=1):
        stem = f'{n:02d}-{slug(fig["ctx"])}'
        rec = {'example': example, 'tab': tab_key, 'tabLabel': tab_label, 'n': n,
               'kind': fig['kind'], 'ctx': fig['ctx'], 'box': fig['box'], 'svg': None, 'png': None}
        svg_path, png_path = tab_dir / f'{stem}.svg', tab_dir / f'{stem}.png'
        if grab_download(pg, fig['index'], 'SVG', svg_path, timeout=35_000):
            rec['svg'] = str(svg_path.relative_to(OUT))
        else:
            # fall back to the live echarts <svg> node (svg-renderer charts only)
            try:
                markup = pg.evaluate(SERIALIZE_SVG_JS, fig['index'])
                if markup:
                    svg_path.write_text(markup)
                    rec['svg'] = str(svg_path.relative_to(OUT))
                    print('      (svg taken from the DOM)', flush=True)
            except Exception as e:
                print(f'      ! svg fallback failed: {e}', flush=True)
        if fig['kind'] == 'svg':
            # Pathview ships SVG only — rasterise the exported SVG in a clean page
            # (the live node sits inside a max-height scroll box, so it cannot be
            # element-screenshotted directly)
            if rec['svg']:
                try:
                    svg_to_png(pg.context, (OUT / rec['svg']).read_text(), png_path)
                    rec['png'] = str(png_path.relative_to(OUT))
                except Exception as e:
                    print(f'      ! svg->png failed: {e}', flush=True)
        elif grab_download(pg, fig['index'], 'PNG', png_path):
            rec['png'] = str(png_path.relative_to(OUT))
        print(f'    {n:02d} {fig["kind"]:7s} {fig["box"]["w"]}x{fig["box"]["h"]} '
              f'svg={bool(rec["svg"])} png={bool(rec["png"])}  {fig["ctx"][:56]}', flush=True)
        index.append(rec)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', default=DEFAULT_BASE)
    ap.add_argument('--only', default='', help='bulk|scrna|spatial (comma separated)')
    args = ap.parse_args()
    OUT.mkdir(exist_ok=True)
    only = [s.strip() for s in args.only.split(',') if s.strip()] or ['bulk', 'scrna', 'spatial']
    index = []

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--host-resolver-rules=MAP bioinforlab.org.cn 127.0.0.1'])
        ctx = browser.new_context(ignore_https_errors=True, accept_downloads=True, viewport=VIEWPORT)
        pg = ctx.new_page()
        for example in only:
            label = EXAMPLE_LABEL[example]
            pg.goto(f'{args.base}/analysis', wait_until='domcontentloaded')
            pg.wait_for_timeout(2500)
            dismiss_cookies(pg)
            pg.get_by_role('button', name=re.compile(re.escape(label))).first.click()
            pg.wait_for_timeout(500)
            pg.get_by_role('button', name=re.compile('Run OCEA Analysis')).first.click()
            print(f'[{example}] running {label} …', flush=True)
            t0 = time.time()
            pg.wait_for_selector('.analysis-results-tabbar', timeout=900_000)
            print(f'[{example}] results after {time.time() - t0:.0f}s', flush=True)
            pg.wait_for_timeout(3000)
            tabs = RESULT_TABS[example]
            for tab_key, tab_label in tabs:
                # first pass only warms the caches (KEGG / STRING / UMAP / spots)
                tab = pg.locator(f'.analysis-results-tab:has-text("{tab_label}")').first
                if tab.count():
                    try:
                        tab.scroll_into_view_if_needed(timeout=8_000)
                        tab.click(timeout=15_000)
                        pg.wait_for_timeout(2500)
                    except Exception:
                        pass
            for tab_key, tab_label in tabs:
                export_tab(pg, example, tab_key, tab_label, index)
        browser.close()

    idx_path = OUT / 'figures.json'
    # keep figures from examples this run did not touch (`--only spatial` must not
    # wipe the bulk records)
    merge_from = []
    if idx_path.exists():
        try:
            merge_from = [r for r in json.loads(idx_path.read_text()) if r['example'] not in only]
        except Exception:
            merge_from = []
    merged = merge_from + index
    merged.sort(key=lambda r: (['bulk', 'scrna', 'spatial'].index(r['example']), r['tab'], r['n']))
    idx_path.write_text(json.dumps(merged, indent=1))
    index = merged
    print(f'\n{len(index)} figures -> {OUT}  (index: {idx_path.name})')


if __name__ == '__main__':
    main()
