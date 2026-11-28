"""Render the /analysis user guide template into the downloadable PDF.

Screenshots live in out/ as JPEG (captured by capture_analysis.py); the template
references them with <img data-fig="fig-NN-slug">, which this script rewrites to
the real file name. The contents list gets internal jump links via the shared
link_toc() helper (same implementation as the /recom guide).

Output:
  frontend/public/docs/analysis-user-guide.pdf
  frontend/public/docs/analysis-user-guide.zh-CN.pdf

Usage:
    venv/bin/python3 scripts/analysis_guide/build_pdf.py --lang en
"""
import argparse
import re
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).parent
OUT = HERE / 'out'
REPO = HERE.parent.parent
DOCS = REPO / 'frontend' / 'public' / 'docs'

from guide_common import link_toc  # noqa: E402

# one guide per document; each has an English and a Chinese template
DOCUMENTS = {
    'analysis': {
        'templates': {'en': 'guide.analysis.html.tmpl', 'zh-CN': 'guide.analysis.zh-CN.html.tmpl'},
        'pdfs': {'en': 'analysis-user-guide.pdf', 'zh-CN': 'analysis-user-guide.zh-CN.pdf'},
        'headers': {'en': 'ClinOmicsScope — Analysis page user guide',
                    'zh-CN': '分析页面使用手册（中文版）'},
        'footer': 'bioinforlab.org.cn/clinomicscope/analysis',
    },
    'upload': {
        'templates': {'en': 'guide.upload.html.tmpl', 'zh-CN': 'guide.upload.zh-CN.html.tmpl'},
        'pdfs': {'en': 'upload-user-guide.pdf', 'zh-CN': 'upload-user-guide.zh-CN.pdf'},
        'headers': {'en': 'ClinOmicsScope — Uploading your own data',
                    'zh-CN': '上传你自己的数据（中文版）'},
        'footer': 'bioinforlab.org.cn/clinomicscope/analysis',
    },
}

LANGS = {
    'en': {
        'template': 'guide.analysis.html.tmpl',
        'pdf': 'analysis-user-guide.pdf',
        'font': 'Arial,sans-serif',
        'header': 'ClinOmicsScope — Analysis page user guide',
        'footer_left': 'bioinforlab.org.cn/clinomicscope/analysis',
    },
    'zh-CN': {
        'template': 'guide.analysis.zh-CN.html.tmpl',
        'pdf': 'analysis-user-guide.zh-CN.pdf',
        'font': 'Arial,"WenQuanYi Zen Hei","Noto Sans CJK SC",sans-serif',
        'header': '分析页面使用手册（中文版）',
        'footer_left': 'bioinforlab.org.cn/clinomicscope/analysis',
    },
}


def inline_figures(html: str) -> str:
    """Point every <img data-fig="..."> at the captured JPEG (same folder)."""
    missing = []

    def repl(match: re.Match) -> str:
        tag, name = match.group(0), match.group(1)
        path = OUT / f'{name}.jpg'
        if not path.exists():
            missing.append(name)
            return '<p class="muted">[missing figure %s]</p>' % name
        # keep an explicit class (e.g. class="tall" for portrait panels) on the
        # rewritten tag — dropping it silently changed the printed size
        cls = re.search(r'class="([^"]*)"', tag)
        cls_attr = f' class="{cls.group(1)}"' if cls else ''
        return f'<img{cls_attr} src="{name}.jpg" alt="{name}">'

    # the template may carry attributes (class, alt) before or after data-fig
    out = re.sub(r'<img[^>]*data-fig="([^"]+)"[^>]*>', repl, html)
    if missing:
        print('  figures missing:', ', '.join(missing))
    return out


def script_is_latin(cfg: dict) -> bool:
    """True for the Latin-script editions (the ones whose header text is English)."""
    return cfg['header'].isascii()


def chrome(cfg: dict) -> tuple[str, str]:
    """Return (header_html, footer_html) for the printed page chrome.

    A hairline rule separates the running head/foot from the text so the top of
    every page reads as a deliberate band rather than grey text floating in the
    margin. Chromium draws these inside the page margins.
    """
    # Running header/footer: a hairline rule separates the chrome from the text, so the
    # top of every page reads as a deliberate band instead of grey text floating in the margin.
    brand_span = (
        '<span style="font-weight:700;color:#33506b;letter-spacing:.3px;">ClinOmicsScope</span>'
        if script_is_latin(cfg) else '<span></span>'
    )
    header = (
        f'<div style="width:100%;padding:0 13mm;font-family:{cfg["font"]};font-size:7.2pt;color:#7b8a99;">'
        '<div style="display:flex;justify-content:space-between;align-items:baseline;'
        'padding-bottom:4px;border-bottom:0.5pt solid #dbe4ee;">'
        # The Latin brand goes on Latin-script editions only: sharing a header line
        # with CJK text makes Chromium space every Latin glyph apart, so the Chinese
        # editions carry the Chinese title alone and the footer URL carries the name.
        + brand_span
        + f'<span>{cfg["header"]}</span>'
        '</div></div>'
    )
    footer = (
        f'<div style="width:100%;padding:0 13mm;font-family:{cfg["font"]};font-size:7.2pt;color:#94a3b8;">'
        '<div style="display:flex;justify-content:space-between;padding-top:4px;'
        'border-top:0.5pt solid #dbe4ee;">'
        f'<span>{cfg["footer_left"]}</span>'
        '<span><span class="pageNumber"></span> / <span class="totalPages"></span></span>'
        '</div></div>'
    )
    return header, footer


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--lang', default='en', choices=['en', 'zh-CN'])
    ap.add_argument('--doc', default='analysis', choices=sorted(DOCUMENTS))
    args = ap.parse_args()
    doc = DOCUMENTS[args.doc]
    cfg = {
        'template': doc['templates'][args.lang],
        'pdf': doc['pdfs'][args.lang],
        'font': 'Arial,sans-serif' if args.lang == 'en' else '"WenQuanYi Zen Hei","Noto Sans CJK SC",sans-serif',
        'header': doc['headers'][args.lang],
        'footer_left': doc['footer'],
    }
    template = HERE / cfg['template']
    if not template.exists():
        raise SystemExit(f'missing template: {template}')
    out_pdf = DOCS / cfg['pdf']
    header, footer = chrome(cfg)
    footer = (
        f'<div style="width:100%;padding:0 13mm;font-family:{cfg["font"]};font-size:7.2pt;color:#94a3b8;">'
        '<div style="display:flex;justify-content:space-between;padding-top:4px;'
        'border-top:0.5pt solid #dbe4ee;">'
        f'<span>{cfg["footer_left"]}</span>'
        '<span><span class="pageNumber"></span> / <span class="totalPages"></span></span>'
        '</div></div>'
    )

    html = template.read_text()
    html = inline_figures(html)
    html = link_toc(html)
    tmp = OUT / f'guide.{args.doc}.{args.lang}.html'
    OUT.mkdir(exist_ok=True)
    tmp.write_text(html)

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.goto(tmp.as_uri(), wait_until='load')
        page.wait_for_timeout(1200)
        page.pdf(
            path=str(out_pdf),
            format='A4',
            print_background=True,
            display_header_footer=True,
            header_template=header,
            footer_template=footer,
            outline=True,      # reader bookmarks (needs tagged=True to take effect)
            tagged=True,
            margin={'top': '18mm', 'bottom': '17mm', 'left': '13mm', 'right': '13mm'},
        )
        browser.close()
    print(f'{out_pdf} ({out_pdf.stat().st_size / 1024:.0f} KB)')


if __name__ == '__main__':
    main()
