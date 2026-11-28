"""Publish the exported result figures for the /analysis landing gallery.

Takes scripts/analysis_gallery/out/figures.json (produced by
export_result_figures.py) and writes a web-ready set under
frontend/public/docs/analysis/gallery/ (this repo):

    <example>-<tab>-<nn>.webp   thumbnail for the grid (760 px wide)
    <example>-<tab>-<nn>.svg    vector original, offered as the SVG download
    <example>-<tab>-<nn>.png    raster original (3x), offered as the PNG download
    gallery.json                manifest the React component reads

Usage:
    venv/bin/python3 scripts/analysis_gallery/publish_gallery.py
"""
import json
import shutil
from pathlib import Path

from PIL import Image

HERE = Path(__file__).parent
OUT = HERE / 'out'
PUB = Path(__file__).resolve().parents[2] / 'frontend/public/docs/analysis/gallery'
THUMB_W = 520


def main():
    idx = json.loads((OUT / 'figures.json').read_text())
    PUB.mkdir(parents=True, exist_ok=True)
    # the previous gallery held whole-page screenshots — drop them
    for old in PUB.glob('*'):
        if old.is_file():
            old.unlink()

    items = []
    for rec in idx:
        stem = f"{rec['example']}-{rec['tab']}-{rec['n']:02d}"
        entry = {
            'id': stem,
            'example': rec['example'],
            'tab': rec['tab'],
            'tabLabel': rec['tabLabel'],
            'label': (rec['ctx'] or rec['tabLabel']).strip(),
            'w': rec['box']['w'],
            'h': rec['box']['h'],
            'thumb': None, 'svg': None, 'png': None,
        }
        if rec['png']:
            src = OUT / rec['png']
            dst = PUB / f'{stem}.png'
            im = Image.open(src).convert('RGB')
            # the page exports PNG at 3x; cap it at 2x the figure's CSS width so the
            # download stays print-quality without shipping 3000-px bitmaps
            cap = max(rec['box']['w'] * 2, 900)
            if im.width > cap:
                im = im.resize((cap, round(im.height * cap / im.width)), Image.LANCZOS)
            im.save(dst, 'PNG', optimize=True)
            entry['png'] = dst.name
            if im.width > THUMB_W:
                im = im.resize((THUMB_W, round(im.height * THUMB_W / im.width)), Image.LANCZOS)
            thumb = PUB / f'{stem}.webp'
            im.save(thumb, 'WEBP', quality=80, method=5)
            entry['thumb'] = thumb.name
        if rec['svg']:
            src = OUT / rec['svg']
            dst = PUB / f'{stem}.svg'
            shutil.copyfile(src, dst)
            entry['svg'] = dst.name
        items.append(entry)

    (PUB / 'gallery.json').write_text(json.dumps({'items': items}, indent=1))
    total = sum(f.stat().st_size for f in PUB.glob('*') if f.is_file())
    print(f'{len(items)} figures published -> {PUB}')
    print(f'   {len(list(PUB.glob("*.webp")))} thumbs, {len(list(PUB.glob("*.svg")))} svg, '
          f'{len(list(PUB.glob("*.png")))} png, {total / 1048576:.1f} MB total')


if __name__ == '__main__':
    main()
