"""Refresh the /analysis guide figures so every screenshot shows real content.

Two problems this fixes:
  1. The wizard screenshots (step 1/2/3) were captured on an empty form — they now
     load a built-in example first, so the cards show a chosen dataset, genes and
     clinical variables.
  2. Result-tab screenshots were taken as full-page shots, which shrink the chart
     until it reads as "no result". Every tab now waits for a rendered panel
     (no spinner + real svg/canvas content) and Network/Spatial additionally get a
     panel close-up.

Usage:
    venv/bin/python3 scripts/analysis_guide/capture_refresh.py
"""
import json
import re
import time
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

HERE = Path(__file__).parent
OUT = HERE / 'out'
URL = 'https://bioinforlab.org.cn/clinomicscope/analysis'
VIEWPORT = {'width': 1560, 'height': 1120}

BULK_TABS = [('Bubble', 'fig-05-bulk-bubble'), ('Network', 'fig-06-bulk-network'),
             ('Boxplot', 'fig-07-bulk-boxplot'), ('Profile', 'fig-08-bulk-profile'),
             ('Survival', 'fig-09-bulk-survival'), ('Forest', 'fig-10-bulk-forest'),
             ('Sankey', 'fig-11-bulk-sankey'), ('Heatmap', 'fig-12-bulk-heatmap'),
             ('Association', 'fig-13-bulk-association'), ('ROC', 'fig-14-bulk-roc'),
             ('GSEA', 'fig-15-bulk-gsea'), ('Pathview', 'fig-16-bulk-pathview')]
shots = []


def save(path_tmp: Path, name: str, chapter: str, max_h: int = 1400):
    im = Image.open(path_tmp).convert('RGB')
    if im.width > 1800:
        im = im.resize((1800, round(im.height * 1800 / im.width)), Image.LANCZOS)
    if im.height > max_h:
        im = im.resize((round(im.width * max_h / im.height), max_h), Image.LANCZOS)
    dst = OUT / f'{name}.jpg'
    im.save(dst, 'JPEG', quality=88, optimize=True, progressive=True)
    shots.append({'file': name, 'chapter': chapter})
    print(f'   {name}: {im.size[0]}x{im.size[1]} {dst.stat().st_size // 1024} KB', flush=True)


def wait_rendered(pg, label, timeout=180):
    """Wait until the active pane has stopped spinning and actually draws something."""
    t0 = time.time()
    last = {}
    while time.time() - t0 < timeout:
        pg.wait_for_timeout(1500)
        last = pg.evaluate("""() => {
            const p = document.querySelector('.ant-tabs-tabpane-active');
            if (!p) return {err: 1};
            return {spin: p.querySelectorAll('.ant-spin-spinning').length,
                    svg: p.querySelectorAll('svg').length,
                    canvas: p.querySelectorAll('canvas').length,
                    chars: (p.innerText || '').length};
        }""")
        if last.get('spin') == 0 and (last.get('svg', 0) + last.get('canvas', 0)) >= 2 and last.get('chars', 0) > 300:
            break
    print(f'   [{label}] waited {time.time() - t0:.0f}s -> {last}', flush=True)
    return last


def main():
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--host-resolver-rules=MAP bioinforlab.org.cn 127.0.0.1'])
        ctx = b.new_context(ignore_https_errors=True, device_scale_factor=2, viewport=VIEWPORT)
        pg = ctx.new_page()
        pg.goto(URL, wait_until='domcontentloaded', timeout=90000)
        pg.wait_for_timeout(2400)
        for label in ('Accept', 'I agree', 'Got it'):
            loc = pg.get_by_role('button', name=re.compile(label, re.I))
            if loc.count():
                try:
                    loc.first.click(timeout=1500)
                    pg.wait_for_timeout(300)
                    break
                except Exception:
                    pass

        # ── 1. wizard steps, captured AFTER an example fills the form ──
        pg.get_by_role('button', name=re.compile('TCGA-KIRC bulk')).first.click()
        pg.wait_for_timeout(2500)
        for key, name, chapter in (('1. Dataset', 'fig-02-dataset', 'Step 1 — dataset'),
                                   ('2. Omics', 'fig-03-genes', 'Step 2 — genes'),
                                   ('3. Clinical', 'fig-04-clinical', 'Step 3 — clinical')):
            card = pg.locator('.ant-card').filter(has_text=key).first
            card.scroll_into_view_if_needed(timeout=8000)
            pg.wait_for_timeout(600)
            tmp = Path(f'/tmp/{name}.jpg')
            card.screenshot(path=str(tmp), type='jpeg', quality=92)
            save(tmp, name, chapter, max_h=1100)

        # ── 2. every bulk result tab, waiting for a rendered panel ──
        pg.get_by_role('button', name=re.compile('Run OCEA Analysis')).first.click()
        pg.wait_for_selector('.analysis-results-tabbar', timeout=600_000)
        pg.wait_for_timeout(3000)
        for tab, name in BULK_TABS:
            pg.locator(f'.analysis-results-tab:has-text("{tab}")').first.click()
            wait_rendered(pg, tab)
            pg.evaluate("""() => { const el = document.querySelector('.analysis-results-tabbar');
                if (el) window.scrollBy(0, el.getBoundingClientRect().top - 10); }""")
            pg.wait_for_timeout(600)
            tmp = Path(f'/tmp/{name}.jpg')
            pg.screenshot(path=str(tmp), type='jpeg', quality=90)
            save(tmp, name, f'Bulk · {tab}', max_h=1292)
            if tab in ('Network', 'Spatial'):
                pane = pg.locator('.ant-tabs-tabpane-active').first
                pane.screenshot(path=str(tmp), type='jpeg', quality=92)
                save(tmp, f'fig-2{8 if tab == "Network" else 9}-{tab.lower()}-closeup',
                     f'{tab} close-up', max_h=1000)

        # ── 3. spatial + scRNA from their own examples ──
        for example, tab, name, extra in (('ccRCC spatial', 'Spatial', 'fig-19-spatial-tab', True),
                                          ('ccRCC scRNA (ICB)', 'scRNA', 'fig-17-scrna-tab', False)):
            pg.get_by_role('button', name=re.compile(re.escape(example))).first.click()
            pg.wait_for_timeout(600)
            pg.get_by_role('button', name=re.compile('Run OCEA Analysis')).first.click()
            pg.wait_for_selector('.analysis-results-tabbar', timeout=600_000)
            pg.wait_for_timeout(4000)
            pg.locator(f'.analysis-results-tab:has-text("{tab}")').first.click()
            wait_rendered(pg, tab, timeout=240)
            pg.evaluate("""() => { const el = document.querySelector('.analysis-results-tabbar');
                if (el) window.scrollBy(0, el.getBoundingClientRect().top - 10); }""")
            pg.wait_for_timeout(800)
            tmp = Path(f'/tmp/{name}.jpg')
            pg.screenshot(path=str(tmp), type='jpeg', quality=90)
            save(tmp, name, f'{tab} tab', max_h=1292)
            if extra:
                pane = pg.locator('.ant-tabs-tabpane-active').first
                pane.screenshot(path=str(tmp), type='jpeg', quality=92)
                save(tmp, 'fig-29-spatial-closeup', 'Spatial close-up', max_h=1000)

        b.close()

    index_path = OUT / 'figures.json'
    merged = {i['file']: i for i in json.loads(index_path.read_text())} if index_path.exists() else {}
    for item in shots:
        merged[item['file']] = item
    index_path.write_text(json.dumps(sorted(merged.values(), key=lambda x: x['file']), indent=1))
    print(f'\n{len(shots)} figures refreshed')


if __name__ == '__main__':
    main()
