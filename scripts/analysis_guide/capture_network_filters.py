"""Capture the expanded "Advanced filters" panel of the Network tab.

The guide documents every advanced parameter in a reference table; this figure
shows where those controls actually live (3-column grid, defaults, Re-run
button). Only the antd Collapse element is captured, so the figure is legible on
A4 instead of being squeezed into a full-page screenshot.

Usage:
    venv/bin/python3 scripts/analysis_guide/capture_network_filters.py
"""
import re
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

HERE = Path(__file__).parent
OUT = HERE / 'out'
URL = 'https://bioinforlab.org.cn/clinomicscope/analysis'
NAME = 'fig-30-network-advanced'


def main() -> None:
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--host-resolver-rules=MAP bioinforlab.org.cn 127.0.0.1'])
        ctx = b.new_context(ignore_https_errors=True, device_scale_factor=2,
                            viewport={'width': 1560, 'height': 1120})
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
        # the example button fills all three wizard steps with a working job
        pg.get_by_role('button', name=re.compile('TCGA-KIRC bulk')).first.click()
        pg.wait_for_timeout(400)
        pg.get_by_role('button', name=re.compile('Run OCEA Analysis')).first.click()
        pg.wait_for_selector('.analysis-results-tabbar', timeout=600_000)
        pg.wait_for_timeout(3000)

        pg.locator('.analysis-results-tab:has-text("Network")').first.click(timeout=20000)
        # the canvas needs the first /api/analysis/network response (~5 s)
        pg.wait_for_timeout(7000)
        pane = pg.locator('.ant-tabs-tabpane-active').first
        pane.scroll_into_view_if_needed(timeout=8000)

        header = pane.locator('.ant-collapse-header:has-text("Advanced filters")').first
        header.click(timeout=10000)
        pg.wait_for_timeout(900)

        box = pane.locator('.ant-collapse').first
        tmp = OUT / f'.{NAME}-raw.jpg'
        box.screenshot(path=str(tmp), type='jpeg', quality=94)
        im = Image.open(tmp).convert('RGB')
        if im.width > 1700:
            im = im.resize((1700, round(im.height * 1700 / im.width)), Image.LANCZOS)
        im.save(OUT / f'{NAME}.jpg', 'JPEG', quality=86, optimize=True, progressive=True)
        print(f'{NAME}.jpg  {im.width}x{im.height}')
        b.close()


if __name__ == '__main__':
    main()
