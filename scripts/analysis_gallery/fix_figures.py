"""Clean and repair the exported figures before publishing.

Two jobs:
  1. drop files left over from earlier runs (the figure names carry the caption,
     so they change when the export script improves)
  2. repair PNGs that are really SVG payloads — echarts' `getDataURL({type:'png'})`
     returns an SVG data URL for some canvas charts, so the page's PNG button can
     hand back SVG text under a .png name. Those are rasterised here with an
     isolated Chromium page.

Usage:
    venv/bin/python3 scripts/analysis_gallery/fix_figures.py
"""
import json
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).parent
OUT = HERE / 'out'
PNG_MAGIC = b'\x89PNG\r\n\x1a\n'


def rasterise(context, svg_text: str, out_path: Path, scale: int = 2):
    page = context.new_page()
    try:
        page.set_viewport_size({'width': 2200, 'height': 1600})
        page.set_content(
            '<html><body style="margin:0;background:#fff">' + svg_text + '</body></html>',
            wait_until='load')
        page.locator('svg').first.screenshot(path=str(out_path), type='png', scale='device')
    finally:
        page.close()


def main():
    idx = json.loads((OUT / 'figures.json').read_text())
    keep = set()
    for rec in idx:
        for key in ('svg', 'png'):
            if rec.get(key):
                keep.add(rec[key])

    removed = 0
    for f in OUT.rglob('*'):
        if f.is_file() and f.name != 'figures.json':
            rel = str(f.relative_to(OUT))
            if rel not in keep:
                f.unlink()
                removed += 1
    print(f'removed {removed} stale file(s)')

    broken = [r for r in idx if r.get('png') and (OUT / r['png']).read_bytes()[:8] != PNG_MAGIC]
    print(f'{len(broken)} PNG(s) hold SVG payload: {[r["png"].rsplit("/", 1)[-1] for r in broken]}')
    if broken:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            ctx = browser.new_context(device_scale_factor=2)
            for rec in broken:
                png_path = OUT / rec['png']
                svg_text = png_path.read_text(errors='ignore')
                rasterise(ctx, svg_text, png_path)
                print(f'   repaired {rec["png"]} -> {png_path.stat().st_size // 1024} KB')
            browser.close()

    (OUT / 'figures.json').write_text(json.dumps(idx, indent=1))


if __name__ == '__main__':
    main()
