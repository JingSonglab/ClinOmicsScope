"""Capture the control-level screenshots for the /analysis guide (and the
upload guide): the upload panel, the gene lookup popup, the dataset picker
dropdown and the result toolbar.

Run after capture_analysis.py; the index in out/figures.json is merged.

Usage:
    venv/bin/python3 scripts/analysis_guide/capture_extras.py
"""
import json
import re
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).parent
OUT = HERE / 'out'
URL = 'https://bioinforlab.org.cn/clinomicscope/analysis'
VIEWPORT = {'width': 1560, 'height': 1120}
SCALE = 2
shots = []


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


def shoot_element(pg, name, locator, chapter):
    path = OUT / f'{name}.jpg'
    try:
        locator.scroll_into_view_if_needed(timeout=8000)
        pg.wait_for_timeout(500)
        locator.screenshot(path=str(path), type='jpeg', quality=92)
    except Exception as e:
        print(f'  ! {name}: {e}', flush=True)
        return
    shots.append({'file': name, 'chapter': chapter})
    print(f'  shot {name} ({path.stat().st_size // 1024} KB)', flush=True)


def main():
    OUT.mkdir(exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--host-resolver-rules=MAP bioinforlab.org.cn 127.0.0.1'])
        ctx = browser.new_context(ignore_https_errors=True, device_scale_factor=SCALE, viewport=VIEWPORT)
        pg = ctx.new_page()
        pg.goto(URL, wait_until='domcontentloaded', timeout=90000)
        pg.wait_for_timeout(2500)
        dismiss_cookies(pg)

        # 1. dataset search: type a query and frame the resulting list
        try:
            search = pg.locator('input[type="search"]').first
            search.click(timeout=8000)
            pg.keyboard.type('KIRC', delay=60)
            pg.wait_for_timeout(1800)
            card1 = pg.locator('.ant-card').filter(has_text='1. Dataset').first
            if card1.count():
                shoot_element(pg, 'fig-20-step1-search', card1, 'Step 1 — dataset search')
            for _ in range(6):
                pg.keyboard.press('Backspace')
            pg.wait_for_timeout(600)
        except Exception as e:
            print(f'  ! dataset search shot skipped: {e}', flush=True)

        # 2. upload panel (matrix + clinical table, example loader, format hints)
        pg.get_by_role('button', name=re.compile('Upload Data')).first.click()
        pg.wait_for_timeout(1200)
        # the upload panel is an antd Modal (780x945) — '.ant-card' only matched the
        # wizard card behind it, which is why an earlier capture showed a fragment
        modal = pg.locator('.ant-modal:visible').first
        if modal.count():
            modal.wait_for(state='visible', timeout=8000)
            shoot_element(pg, 'fig-21-upload-panel', modal, 'Upload')
        cancel = pg.get_by_role('button', name=re.compile('^Cancel$'))
        if cancel.count():
            cancel.first.click()
            pg.wait_for_timeout(600)

        # 3. Gene Not Found? popup
        gnf = pg.get_by_role('button', name=re.compile('Gene Not Found'))
        if gnf.count():
            gnf.first.click()
            pg.wait_for_timeout(1200)
            modal = pg.locator('.ant-modal').first
            if modal.count():
                shoot_element(pg, 'fig-22-gene-lookup', modal, 'Step 2 — gene lookup')
            pg.keyboard.press('Escape')
            pg.wait_for_timeout(600)

        # 4. run an example, then shoot the result toolbar + one chart's own tools
        pg.get_by_role('button', name=re.compile('TCGA-KIRC bulk')).first.click()
        pg.wait_for_timeout(400)
        pg.get_by_role('button', name=re.compile('Run OCEA Analysis')).first.click()
        pg.wait_for_selector('.analysis-results-tabbar', timeout=600_000)
        pg.wait_for_timeout(3500)
        bar = pg.locator('.analysis-results-tabbar').first
        # include the surrounding toolbar (sorting select + export hint) by framing its parent card head
        host = pg.locator('.analysis-results-tabbar').first.locator('xpath=ancestor::div[contains(@class,"ant-card")][1]')
        target = host if host.count() else bar
        pg.evaluate("""() => {
            const el = document.querySelector('.analysis-results-tabbar');
            if (el) window.scrollBy(0, el.getBoundingClientRect().top - 12);
        }""")
        pg.wait_for_timeout(600)
        pg.screenshot(path=str(OUT / 'fig-23-result-toolbar.jpg'), type='jpeg', quality=92)
        shots.append({'file': 'fig-23-result-toolbar', 'chapter': 'Results toolbar'})
        print('  shot fig-23-result-toolbar', flush=True)

        # 5. a single chart with its top-right export buttons + help icon
        chart_card = pg.locator('.ant-tabs-tabpane-active .ant-card').first
        if chart_card.count():
            shoot_element(pg, 'fig-24-chart-tools', chart_card, 'Chart tools')

        browser.close()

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
    print(f'\n{len(shots)} extra screenshots -> {OUT}')


if __name__ == '__main__':
    main()
