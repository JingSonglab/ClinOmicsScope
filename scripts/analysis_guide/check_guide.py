"""Sanity-check the generated /analysis guide: figures inlined, no overflow, all chapters present."""
import argparse
from pathlib import Path

from playwright.sync_api import sync_playwright

REPO = Path(__file__).resolve().parents[2]
OUT = REPO / 'scripts' / 'analysis_guide' / 'out'
DOCS = REPO / 'frontend' / 'public' / 'docs'

_ap = argparse.ArgumentParser()
_ap.add_argument('--lang', default='en', choices=['en', 'zh-CN'])
_LANG = _ap.parse_args().lang
HTML = OUT / f'guide.analysis.{_LANG}.html'
PDF = DOCS / ('analysis-user-guide.pdf' if _LANG == 'en' else 'analysis-user-guide.zh-CN.pdf')

REQUIRED = {
    'en': [
        'What the Analysis page does', 'The dataset catalog', 'The page map',
        'choosing a dataset and an omics layer', 'genes, probes and multi-gene signatures',
        'clinical and metadata variables', 'Running the job',
        'Bubble — the enrichment overview', 'Network — interaction and co-expression',
        'Boxplot — group differences', 'Profile — gene trends across clinical levels',
        'Survival — Kaplan–Meier and Cox', 'Forest — hazard ratios with confidence intervals',
        'Sankey — how patients flow between groups', 'Heatmap — gene × group matrix',
        'Association — clinical and co-expression correlations',
        'ROC — discrimination of a binary endpoint', 'GSEA — pathway-level enrichment',
        'Pathview — KEGG pathway maps', 'Spatial — spot-level transcriptomics',
        'scRNA — cell-type composition', '3D Embedding — samples in PCA/UMAP space',
        'How one comparison is built', 'Every statistical test the page uses',
        'Clinical variables and derived scores', 'Limits, caveats and what the page cannot tell you',
        'Analysing your own data', 'Plain-language glossary', 'Questions people ask first',
        'One-page quick reference',
    ],
    'zh-CN': [
        '这个页面能回答什么问题', '数据集目录', '页面地图',
        '选数据集与 omics 层', '基因、探针与多基因签名', '临床与元数据变量', '运行：进度',
        'Bubble — 总览富集气泡图', 'Network — 互作与共表达网络', 'Boxplot — 组间差异',
        'Profile — 基因在临床各水平上的趋势', 'Survival — Kaplan–Meier 与 Cox', 'Forest — 风险比一览',
        'Sankey — 患者如何在分组间流动', 'Heatmap — 基因 × 分组矩阵', 'Association — 临床变量与共表达相关性',
        'ROC — 对一个二分类结局的判别能力', 'GSEA — 通路层面的富集', 'Pathview — KEGG 通路地图',
        'Spatial — 空间转录组', 'scRNA — 细胞类型组成', '3D Embedding — 样本的 PCA/UMAP 投影',
        '一次比较是怎么构造出来的', '页面用到的每一个统计检验', '临床变量与衍生评分',
        '局限：这个页面不能告诉你什么', '分析你自己的数据', '白话术语表',
        '新手最常问的问题', '一页速查',
    ],
}

with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page(viewport={'width': 794, 'height': 1000})   # A4 width at 96 dpi
    page.goto(HTML.as_uri(), wait_until='load')
    page.wait_for_timeout(1200)
    imgs = page.evaluate("""() => [...document.querySelectorAll('figure.fig img')].map(i => {
        const r = i.getBoundingClientRect();
        return {src: i.getAttribute('src'), w: Math.round(r.width), h: Math.round(r.height)};
    })""")
    text = page.locator('body').inner_text()
    overflow = page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
    missing_alt = page.locator('text=/missing figure/').count()
    toc_links = page.evaluate("""() => {
        const hrefs = [...document.querySelectorAll('.toc a')].map(a => a.getAttribute('href').slice(1));
        const ids = new Set([...document.querySelectorAll('[id]')].map(e => e.id));
        return {links: hrefs.length, dangling: hrefs.filter(h => !ids.has(h)).length};
    }""")
    b.close()

print(f'figures: {len(imgs)}')
for i, im in enumerate(imgs, 1):
    flag = '' if im['w'] > 100 and im['h'] > 20 else '  <-- suspicious'
    print(f'  fig{i}: {im["w"]}x{im["h"]} {im["src"]}{flag}')
print('horizontal overflow px:', overflow)
print('missing-figure placeholders:', missing_alt)
print('toc links:', toc_links)
missing = [r for r in REQUIRED[_LANG] if r not in text]
print('missing chapters:', missing if missing else 'none')
print('text chars:', len(text))
print('pdf size KB:', PDF.stat().st_size // 1024 if PDF.exists() else 'n/a')
