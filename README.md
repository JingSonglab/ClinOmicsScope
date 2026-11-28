# ClinOmicsScope

Omics × clinical association analysis. The analysis half of the BioInforLab
platform; **MetaDataScope** (`../db_MetaDataScope/`) is the corpus half.

One screen, three steps: pick a curated cohort → choose omics features and clinical
variables → read 15 result modules (survival, group comparison, co-expression
network, pathway enrichment, single-cell and spatial panels). 640 curated cohorts
across GDC, cBioPortal, GEO, PDC and an integrative single-cell / spatial hub, plus
user uploads.

| | |
|---|---|
| Site | `https://bioinforlab.org.cn/clinomicscope/` |
| API | `/api/analysis*` → this service on port 8002 |
| Sibling site | `https://bioinforlab.org.cn/metadatascope/` (corpus) |
| Guide | `docs/` in the app, plus `frontend/public/docs/analysis-user-guide*.pdf` |

## Layout

```
backend/              FastAPI service (port 8002)
  main.py             routers, analysis-only warmup, /api/analysis/health
  config.py           DATA_ROOT (corpus, read-only) + this repo's own data/
  services/analysis/  engine: analysis, spatial, scRNA, network, pathway,
                      upload, history, compute gate
  services/           session cookie, gene annotation, rate limit
  routers/analysis/   /api/analysis/*, /api/analysis-history/*
  scripts/ocea/       reference engine implementation + bench
frontend/             React SPA (vite, base /clinomicscope/)
  src/pages/analysis/AnalysisPage.tsx    wizard + 15 result modules
  src/pages/docs/DocsAnalysis.tsx        guide
  src/components/analysis/               charts, spatial / scRNA / network panels
  public/                                example figures, gallery, PDFs, fonts
scripts/              offline tooling (guide renderer, figure gallery exporter)
deployments/          systemd unit + nginx locations (staged, not enabled)
docs/                 architecture notes
```

## The corpus is shared, and read-only

`data_hub/` (~112 GB) and `Dataset_aggregated/` (~12 GB) are built by the corpus
pipeline in `db_MetaDataScope/` and **read here, never written**. `config.DATA_ROOT`
defaults to the sibling checkout:

```
WebPlatformProject/
├── db_MetaDataScope/     corpus: data_hub/, Dataset_aggregated/, its own backend+frontend
└── clinomicscope/        this repo
```

Override with `CLINOMICS_DATA_ROOT=/path/to/db_MetaDataScope` when the corpus lives
elsewhere. Nothing in this repo duplicates corpus data.

This repo's own runtime state lives in `data/` (git-ignored): `app_data.sqlite`
(analysis history) and `uploads/` (user-uploaded cohorts, 2 h TTL).

## Run locally

```bash
python3 -m venv venv && ./venv/bin/pip install -r backend/requirements.txt

cd backend && ../venv/bin/python3 -m uvicorn main:app --port 8002
cd frontend && npm install && npm run dev      # http://localhost:5174/clinomicscope/
```

`npm run build && npx vite preview --port 4174` serves the production build under the
real base path with the same API proxy — use it before deploying.

## Deploy

Live since 2026-11-28: `/clinomicscope/` and `/api/analysis*` are served by this
service, `bioinforlab-clinomicscope.service` manages it on port 8002.

- **systemd**: `deployments/bioinforlab-clinomicscope.service` → copied to
  `/etc/systemd/system/`, `systemctl enable --now bioinforlab-clinomicscope`.
- **nginx**: the locations live in the parent workspace's single site config
  (`../deployments/nginx-bioinforlab.org.cn.conf`) — `/api/analysis*` proxies to
  :8002, `/clinomicscope/` serves `frontend/dist` from `/var/www/html/clinomicscope/`.
  One site config, not a per-service fragment, so the two sites cannot drift.
- **frontend**: `npm run build && rsync -a --delete dist/ /var/www/html/clinomicscope/`.

Both frontends must be published together: the corpus build forwards
`/metadatascope/analysis` to `/clinomicscope/analysis`.

## Notes on the split

- `HEAVY_SLOTS=2` (default in `config.py`): the compute gate is per process and both
  services share one box, so the budget is split rather than doubled.
- The session cookie is `mdscope_session`, the same one MetaDataScope issues, so a
  browser keeps one identity across both sites — but each service writes only its own
  sqlite.
- This repository is standalone: it has **its own git history** and is ignored by the
  parent workspace repo. If the parent is backed up to a remote, this repo needs its
  own remote too, otherwise analysis code has no backup.

## License

[Creative Commons Attribution 4.0 International (CC BY 4.0)](LICENSE) — see
[LICENSE](LICENSE) for the full legal code, or
<https://creativecommons.org/licenses/by/4.0/> for the human-readable summary.

You are free to share and adapt the material, including commercially, as long as you
give appropriate credit, link to the license, and indicate whether changes were made.

Please cite it as:

> ClinOmicsScope (2026). Omics × Clinical Association Analysis.
> https://github.com/JingSonglab/ClinOmicsScope · CC BY 4.0

The corpus this service only reads (`../db_MetaDataScope/`) is distributed under its own
terms; this repository contains the analysis code alone.
