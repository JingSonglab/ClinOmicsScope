# /clinomicscope/analysis result-figure gallery

The landing gallery on `/clinomicscope/analysis` shows the **figures** an OCEA run produces —
the charts themselves, exported from the live page (echarts SVG renderer, the
cytoscape network, the server-rendered KEGG maps), never screen captures of the
interface. Every figure is downloadable as PNG and SVG and opens full-size on
click.

## Pipeline

Run from the ClinOmicsScope repository root with the backend virtualenv (it needs
Playwright + Pillow, plus the analysis service on :8002):

```bash
V=venv/bin/python3

# 1. run three real analyses and export every figure of every result tab
$V scripts/analysis_gallery/export_result_figures.py            # or --only bulk
# 2. figures that need one click first (scRNA lineage UMAP) + spatial retries
$V scripts/analysis_gallery/export_extra_figures.py
# 3. drop stale files, re-rasterise PNGs that hold SVG payload, publish
$V scripts/analysis_gallery/fix_figures.py
$V scripts/analysis_gallery/publish_gallery.py
# 4. ship it
cd frontend && npm run build && rsync -a --delete dist/ /var/www/html/clinomicscope/
```

`export_result_figures.py` finishes even if a tab is slow: each tab is warmed
once, the tab's spinner is waited out, and the figure count must stay stable
before exporting. The index (`out/figures.json`) merges per example, so
`--only spatial` never wipes the bulk records.

## What gets exported, and how

| source | mechanism | formats |
| --- | --- | --- |
| echarts boxes (`div.echarts-for-react`) | the page's own `Export as SVG` / `Export as PNG` buttons (`EChartBox`) | SVG + PNG (PNG at 3x) |
| Network tab (cytoscape) | its `PNG` / `SVG` buttons | SVG + PNG |
| Pathview tab (KEGG) | the card's `SVG` button; PNG is rasterised here in a clean page | SVG + PNG |
| 3D embedding (WebGL) | `PNG` only — no vector form exists | PNG + an SVG *container* wrapped around the raster (built in the frontend) |

`fix_figures.py` exists because echarts' `getDataURL({type:'png'})` returns an
SVG data URL for some canvas charts, so the page can hand back SVG text under a
`.png` name; those files are re-rasterised with an isolated Chromium page.

## Published layout

`frontend/public/docs/analysis/gallery/`

```
<example>-<tab>-<nn>.webp   520-px thumbnail used by the grid
<example>-<tab>-<nn>.svg    vector original (the SVG download)
<example>-<tab>-<nn>.png    raster original, capped at 2x the figure width
gallery.json                manifest read by components/AnalysisGallery.tsx
```

Examples are `bulk` (TCGA-KIRC), `scrna` (ccRCC scRNA ICB) and `spatial`
(ccRCC spatial). Current set: 36 figures, ~16 MB. Adding a figure is automatic —
export, republish, rebuild; the component renders whatever the manifest lists, in
tab order, with no captions (only hover download buttons).
