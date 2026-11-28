"""Capture the two remaining control-level shots (gene lookup modal, result
toolbar strip) for the /analysis guide. Idempotent: overwrites only its own files.

Usage:
    venv/bin/python3 scripts/analysis_guide/capture_extras2.py
"""
import json
import re
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).parent
OUT = HERE / 'out'
URL = 'https://bioinforlab.org.cn/clinomicscope/analysis'
VIEWPORT = {'width': 1560, 'height': 1120}
shots = []


def main():
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--host-resolver-rules=MAP bioinforlab.org.cn 127.0.0.1'])
        ctx = b.new_context(ignore_https_errors=True, device_scale_factor=2, viewport=VIEWPORT)
        pg = ctx.new_page()
        pg.goto(URL, wait_until='domcontentloaded', timeout=90000)
        pg.wait_for_timeout(2500)
        for label in ('Accept', 'I agree', 'Got it'):
            loc = pg.get_by_role('button', name=re.compile(label, re.I))
            if loc.count():
                try:
                    loc.first.click(timeout=1500)
                    pg.wait_for_timeout(300)
                    break
                except Exception:
                    pass

        # 1. Gene Lookup & Conversion modal
        try:
            pg.get_by_role('button', name=re.compile('Gene Not Found')).first.click(timeout=8000)
            pg.wait_for_selector('.ant-modal:visible', timeout=10000)
            pg.wait_for_timeout(900)
            path = OUT / 'fig-22-gene-lookup.jpg'
            pg.locator('.ant-modal:visible').first.screenshot(path=str(path), type='jpeg', quality=92)
            shots.append({'file': 'fig-22-gene-lookup', 'chapter': 'Step 2 — gene lookup'})
            print(f'  shot fig-22-gene-lookup ({path.stat().st_size // 1024} KB)', flush=True)
            pg.keyboard.press('Escape')
            pg.wait_for_timeout(600)
        except Exception as e:
            print(f'  ! gene lookup: {e}', flush=True)

        # 2. result toolbar strip (tab bar + sorting + help), cropped to a band
        pg.get_by_role('button', name=re.compile('TCGA-KIRC bulk')).first.click()
        pg.wait_for_timeout(400)
        pg.get_by_role('button', name=re.compile('Run OCEA Analysis')).first.click()
        pg.wait_for_selector('.analysis-results-tabbar', timeout=600_000)
        pg.wait_for_timeout(3500)
        top = pg.evaluate("""() => {
            const el = document.querySelector('.analysis-results-tabbar');
            if (!el) return null;
            const y = el.getBoundingClientRect().top + window.scrollY;
            window.scrollTo(0, Math.max(0, y - 130));
            return y;
        }""")
        pg.wait_for_timeout(700)
        if top is not None:
            path = OUT / 'fig-23-result-toolbar.jpg'
            # clip uses page coordinates; after scrolling the visible band starts at scrollY
            scroll_y = pg.evaluate("window.scrollY")
            pg.screenshot(path=str(path), type='jpeg', quality=92,
                          clip={'x': 0, 'y': scroll_y, 'width': VIEWPORT['width'], 'height': 330})
            shots.append({'file': 'fig-23-result-toolbar', 'chapter': 'Results toolbar'})
            print(f'  shot fig-23-result-toolbar ({path.stat().st_size // 1024} KB)', flush=True)

        b.close()

    index_path = OUT / 'figures.json'
    merged = {i['file']: i for i in json.loads(index_path.read_text())} if index_path.exists() else {}
    for item in shots:
        merged[item['file']] = item
    index_path.write_text(json.dumps(sorted(merged.values(), key=lambda x: x['file']), indent=1))
    print(f'\n{len(shots)} shots updated')


if __name__ == '__main__':
    main()
