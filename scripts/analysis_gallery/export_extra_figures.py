"""Export the /analysis result figures that only appear after one click.

Two views sit behind a control: the scRNA lineage UMAP needs a lineage to be
selected, and the spatial 2.1 / 2.2 panels can land in a "Retry" state. This
script drives those two clicks and then exports every figure of the tab exactly
like export_result_figures.py, replacing that example's records in the index.

Usage:
    venv/bin/python3 scripts/analysis_gallery/export_extra_figures.py
"""
import json
import re
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).parent))
from export_result_figures import (  # noqa: E402
    DEFAULT_BASE, OUT, VIEWPORT, dismiss_cookies, export_tab, wait_for_figures,
)

BASE = DEFAULT_BASE


def open_example(pg, label: str):
    pg.goto(f'{BASE}/analysis', wait_until='domcontentloaded')
    pg.wait_for_timeout(2500)
    dismiss_cookies(pg)
    pg.get_by_role('button', name=re.compile(re.escape(label))).first.click()
    pg.wait_for_timeout(500)
    pg.get_by_role('button', name=re.compile('Run OCEA Analysis')).first.click()
    pg.wait_for_selector('.analysis-results-tabbar', timeout=900_000)
    pg.wait_for_timeout(3000)


def pick_first_option(pg, scroller_sel: str, combo_index: int = 0) -> bool:
    """Open the nth Select inside `scroller_sel` and choose its first option."""
    combo = pg.locator(scroller_sel).first
    if not combo.count():
        return False
    sel = combo.locator('.ant-select').nth(combo_index)
    if not sel.count():
        return False
    sel.scroll_into_view_if_needed(timeout=8000)
    sel.click()
    pg.wait_for_timeout(800)
    opt = pg.locator('.ant-select-dropdown:visible .ant-select-item-option').first
    if not opt.count():
        pg.keyboard.press('Escape')
        return False
    label = opt.inner_text()
    opt.click()
    pg.wait_for_timeout(2500)
    print(f'  picked option: {label}', flush=True)
    return True


def main():
    index = []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--host-resolver-rules=MAP bioinforlab.org.cn 127.0.0.1'])
        ctx = browser.new_context(ignore_https_errors=True, accept_downloads=True, viewport=VIEWPORT)
        pg = ctx.new_page()

        # ── scRNA: select a lineage so the 1.2 re-clustered UMAP renders ──
        print('[scrna] lineage UMAP', flush=True)
        open_example(pg, 'ccRCC scRNA (ICB)')
        pg.locator('.analysis-results-tab:has-text("scRNA")').first.click()
        pg.wait_for_timeout(8000)
        pick_first_option(pg, '.ant-tabs-tabpane-active', 2)   # 1.2 card's lineage select
        pg.wait_for_timeout(6000)
        wait_for_figures(pg, timeout=120.0, min_wait=8.0)
        export_tab(pg, 'scrna', 'scrna', 'scRNA', index)

        # ── spatial: retry the panels that failed to load, then export ──
        print('[spatial] retrying empty panels', flush=True)
        open_example(pg, 'ccRCC spatial')
        pg.locator('.analysis-results-tab:has-text("Spatial")').first.click()
        for _ in range(6):
            pg.wait_for_timeout(7000)
            retry = pg.locator('.ant-tabs-tabpane-active button:has-text("Retry")')
            if not retry.count():
                break
            try:
                retry.first.scroll_into_view_if_needed(timeout=5000)
                retry.first.click(timeout=5000)
                print('  clicked Retry', flush=True)
            except Exception:
                break
        pg.wait_for_timeout(6000)
        wait_for_figures(pg, timeout=200.0, min_wait=10.0)
        export_tab(pg, 'spatial', 'spatial', 'Spatial', index)
        browser.close()

    idx_path = OUT / 'figures.json'
    old = json.loads(idx_path.read_text()) if idx_path.exists() else []
    touched = {r['example'] for r in index}
    merged = [r for r in old if r['example'] not in touched] + index
    merged.sort(key=lambda r: (['bulk', 'scrna', 'spatial'].index(r['example']), r['tab'], r['n']))
    idx_path.write_text(json.dumps(merged, indent=1))
    print(f'\n{len(merged)} figures in the index ({sorted(touched)} refreshed)')


if __name__ == '__main__':
    main()
