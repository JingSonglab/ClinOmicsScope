"""Capture close-up screenshots of the four most-used result tabs.

The full-page shots in the guide show the whole screen (navigation, wizard,
filters, chart), which is honest but small on A4. These close-ups frame only the
active result pane, so the chart itself gets the full page width.

Usage:
    venv/bin/python3 scripts/analysis_guide/capture_closeups.py
"""
import json
import re
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

HERE = Path(__file__).parent
OUT = HERE / 'out'
URL = 'https://bioinforlab.org.cn/clinomicscope/analysis'
TABS = [('Bubble', 'fig-24-bubble-closeup'), ('Boxplot', 'fig-25-boxplot-closeup'),
        ('Survival', 'fig-26-survival-closeup'), ('GSEA', 'fig-27-gsea-closeup')]


def main():
    shots = []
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
        pg.get_by_role('button', name=re.compile('TCGA-KIRC bulk')).first.click()
        pg.wait_for_timeout(400)
        pg.get_by_role('button', name=re.compile('Run OCEA Analysis')).first.click()
        pg.wait_for_selector('.analysis-results-tabbar', timeout=600_000)
        pg.wait_for_timeout(3000)

        for tab, name in TABS:
            try:
                pg.locator(f'.analysis-results-tab:has-text("{tab}")').first.click(timeout=20000)
                pg.wait_for_timeout(2800)
                pane = pg.locator('.ant-tabs-tabpane-active').first
                pane.scroll_into_view_if_needed(timeout=8000)
                pg.wait_for_timeout(500)
                tmp = OUT / f'.{name}-raw.jpg'
                pane.screenshot(path=str(tmp), type='jpeg', quality=92)
                im = Image.open(tmp).convert('RGB')
                if im.width > 1800:
                    im = im.resize((1800, round(im.height * 1800 / im.width)), Image.LANCZOS)
                im.save(OUT / f'{name}.jpg', 'JPEG', quality=88, optimize=True, progressive=True)
                tmp.unlink(missing_ok=True)
                size = (OUT / f'{name}.jpg').stat().st_size // 1024
                print(f'  {name}: {im.size[0]}x{im.size[1]}  {size} KB', flush=True)
                shots.append({'file': name, 'chapter': f'{tab} close-up'})
            except Exception as e:
                print(f'  ! {name}: {e}', flush=True)

        b.close()

    index_path = OUT / 'figures.json'
    merged = {i['file']: i for i in json.loads(index_path.read_text())} if index_path.exists() else {}
    for item in shots:
        merged[item['file']] = item
    index_path.write_text(json.dumps(sorted(merged.values(), key=lambda x: x['file']), indent=1))
    print(f'\n{len(shots)} close-ups -> {OUT}')


if __name__ == '__main__':
    main()
