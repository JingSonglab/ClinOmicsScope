"""Capture screenshots for the /analysis user guide.

Drives the live Analysis page through the three built-in examples (bulk TCGA,
scRNA, spatial), runs each analysis, and captures one viewport screenshot per
result tab plus the wizard steps and the upload panel. Screenshots are written
to scripts/analysis_guide/out/ as fig-NN-<slug>.jpg and indexed in figures.json.

Usage:
    venv/bin/python3 scripts/analysis_guide/capture_analysis.py [--base URL] [--only landing|bulk|scrna|spatial]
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
SCALE = 2

RESULT_TABS = [
    ('bubble', 'Bubble'), ('network', 'Network'), ('boxplot', 'Boxplot'), ('profile', 'Profile'),
    ('survival', 'Survival'), ('forest', 'Forest'), ('sankey', 'Sankey'), ('heatmap', 'Heatmap'),
    ('association', 'Association'), ('roc', 'ROC'), ('gsea', 'GSEA'), ('pathview', 'Pathview'),
    ('spatial', 'Spatial'), ('scrna', 'scRNA'), ('embedding', '3D Embedding'),
]

EXAMPLES = {
    'bulk': ('TCGA-KIRC bulk', ['bubble', 'network', 'boxplot', 'profile', 'survival', 'forest',
                                'sankey', 'heatmap', 'association', 'roc', 'gsea', 'pathview']),
    'scrna': ('ccRCC scRNA (ICB)', ['scrna', 'embedding']),
    'spatial': ('ccRCC spatial', ['spatial']),
}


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


def shoot_viewport(pg, name, shots, tab_label, example):
    path = OUT / f'{name}.jpg'
    try:
        pg.screenshot(path=str(path), type='jpeg', quality=90)
    except Exception as e:
        print(f'  ! shot {name} failed: {e}', flush=True)
        return
    shots.append({'file': name, 'tab': tab_label, 'example': example})
    print(f'  shot {name} ({path.stat().st_size // 1024} KB)', flush=True)


def shoot_element(pg, name, locator, shots, tab_label, example):
    path = OUT / f'{name}.jpg'
    try:
        locator.scroll_into_view_if_needed(timeout=8000)
        pg.wait_for_timeout(400)
        locator.screenshot(path=str(path), type='jpeg', quality=92)
    except Exception as e:
        print(f'  ! {name}: {e}', flush=True)
        return
    shots.append({'file': name, 'tab': tab_label, 'example': example})
    print(f'  shot {name} ({path.stat().st_size // 1024} KB)', flush=True)


def run_example(pg, key, shots):
    label, wanted = EXAMPLES[key]
    pg.get_by_role('button', name=re.compile(re.escape(label))).first.click()
    pg.wait_for_timeout(400)
    pg.get_by_role('button', name=re.compile('Run OCEA Analysis')).first.click()
    print(f'  running {label} …', flush=True)
    t0 = time.time()
    try:
        # the results area mounts its own tab bar (custom renderTabBar)
        pg.wait_for_selector('.analysis-results-tabbar', timeout=600_000)
    except Exception as e:
        print(f'  ! results never appeared for {label}: {e}', flush=True)
        return
    print(f'  results ready after {time.time() - t0:.0f}s', flush=True)
    pg.wait_for_timeout(3000)

    base = {'bulk': 5, 'scrna': 5, 'spatial': 5}[key]
    n = 0
    for tab_key, tab_label in RESULT_TABS:
        if tab_key not in wanted:
            continue
        tab = pg.locator(f'.analysis-results-tab:has-text("{tab_label}")').first
        if not tab.count():
            print(f'  ! tab missing: {tab_label}', flush=True)
            continue
        try:
            tab.scroll_into_view_if_needed(timeout=10_000)
            tab.click(timeout=20_000)
        except Exception as e:
            print(f'  ! click {tab_label} failed: {e}', flush=True)
            continue
        pg.wait_for_timeout(3000)
        # align the tab content to the top of the viewport, then shoot the viewport
        try:
            pg.evaluate("""() => {
                const el = document.querySelector('.analysis-results-tabbar') ||
                           document.querySelector('.ant-tabs-content-holder');
                if (!el) return;
                window.scrollBy(0, el.getBoundingClientRect().top - 10);
            }""")
            pg.wait_for_timeout(500)
        except Exception:
            pass
        n += 1
        shoot_viewport(pg, f'fig-{base + n:02d}-{key}-{tab_key}', shots, tab_label, label)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', default=DEFAULT_BASE)
    ap.add_argument('--only', default='', help='landing|bulk|scrna|spatial (comma separated)')
    args = ap.parse_args()
    OUT.mkdir(exist_ok=True)
    only = {s.strip() for s in args.only.split(',') if s.strip()}
    shots = []

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--host-resolver-rules=MAP bioinforlab.org.cn 127.0.0.1'])
        ctx = browser.new_context(ignore_https_errors=True, device_scale_factor=SCALE, viewport=VIEWPORT)
        pg = ctx.new_page()
        pg.goto(f'{args.base}/analysis', wait_until='domcontentloaded')
        pg.wait_for_timeout(2500)
        dismiss_cookies(pg)

        if not only or 'landing' in only:
            shoot_viewport(pg, 'fig-01-landing', shots, 'Overview', '-')
            for name, text, label in (('fig-02-dataset', '1. Dataset', 'Step 1'),
                                      ('fig-03-genes', '2. Omics', 'Step 2'),
                                      ('fig-04-clinical', '3. Clinical', 'Step 3')):
                card = pg.locator('.ant-card').filter(has_text=text).first
                if card.count():
                    shoot_element(pg, name, card, shots, label, '-')

        for key in ('bulk', 'scrna', 'spatial'):
            if only and key not in only:
                continue
            run_example(pg, key, shots)
            pg.wait_for_timeout(500)

        browser.close()

    # merge with any earlier partial run so `--only bulk` / `--only scrna` runs
    # accumulate instead of overwriting each other's index
    index_path = OUT / 'figures.json'
    merged = {}
    if index_path.exists():
        try:
            for item in json.loads(index_path.read_text()):
                merged[item['file']] = item
        except Exception:
            merged = {}
    for item in shots:
        merged[item['file']] = item
    index_path.write_text(json.dumps(sorted(merged.values(), key=lambda x: x['file']), indent=1))
    print(f'\n{len(shots)} screenshots -> {OUT}')


if __name__ == '__main__':
    main()
