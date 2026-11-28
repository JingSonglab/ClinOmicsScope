"""
ClinOmicsScope analysis backend -- configuration.

This service is the standalone home of the analysis (omics x clinical association)
analysis engine. It lives in its own repository (`WebPlatformProject/clinomicscope/`,
a sibling of `db_MetaDataScope/`), runs as its own process on port 8002, and keeps
its own runtime data.

What it does **not** own is the corpus. `data_hub/` (112 GB) and
`Dataset_aggregated/` (12 GB) are produced by the corpus build in MetaDataScope and
are read here strictly read-only through DATA_ROOT. Nothing is copied: two views on
one set of files.

Every path is resolved from an explicit root instead of walking up from `__file__`,
so the package layout can change without silently breaking data access.
"""
import os
from pathlib import Path

# ── This repository (clinomicscope/) ──
PROJECT_ROOT = Path(__file__).resolve().parent.parent

# ── Corpus root: the sibling MetaDataScope checkout (read-only) ──
# Defaults to ../db_MetaDataScope next to this repository; override with
# CLINOMICS_DATA_ROOT when the corpus lives elsewhere (staging copies, tests).
DEFAULT_DATA_ROOT = PROJECT_ROOT.parent / "db_MetaDataScope"
DATA_ROOT = Path(os.environ.get("CLINOMICS_DATA_ROOT", str(DEFAULT_DATA_ROOT)))

# ── Shared read-only corpus ──
# data_hub/ holds one sqlite per analysis-ready project (~600 files across the
# gdc / cbioportal / GEOplus / pdc / Integrative / user hubs).
DATA_HUB_DIR = DATA_ROOT / "data_hub"
DATASET_AGG_DIR = DATA_ROOT / "Dataset_aggregated"
INTERACTIONS_DIR = DATASET_AGG_DIR / "Interactions"
GENE_ANNO_DB_PATH = INTERACTIONS_DIR / "regulation" / "gene_anno.sqlite"

# Analysis-side indices, built offline next to the corpus indices.
OCEA_INDEX_DB_PATH = DATASET_AGG_DIR / "search_index_ocea.duckdb"
OCEA_PROCESS_DB_PATH = DATASET_AGG_DIR / "ocea_data_process.sqlite"
EMBEDDING_DB_PATH = DATASET_AGG_DIR / "embedding_index.sqlite"

# The gene-annotation OrgDb export backing the "Gene not found?" modal.
GENE_ORGD_DB_PATH = DATASET_AGG_DIR / "org.Hs.eg.sqlite"

# ── Own runtime data (clinomicscope/data/, git-ignored) ──
DATA_DIR = PROJECT_ROOT / "data"

# User uploads become their own throwaway project with a 2 h TTL. They used to be
# written into the shared data_hub; they now stay inside this repository's data dir
# so the corpus tree stays untouched by this service.
UPLOAD_OCEA_DIR = Path(os.environ.get(
    "UPLOAD_OCEA_DIR",
    str(DATA_DIR / "uploads" / "ocea_db"),
))

# Analysis history. Same `mdscope_session` cookie as MetaDataScope (so one browser
# is one visitor across both sites), but its own sqlite file: the two services no
# longer write into each other's database.
APP_DATA_DB = Path(os.environ.get(
    "APP_DATA_DB",
    str(DATA_DIR / "app_data.sqlite"),
))

# ── analysis reference implementation ──
# upload_ocea imports `ocea.*` from here.
BACKEND_SCRIPTS_DIR = Path(__file__).resolve().parent / "scripts"

# ── Server ──
SERVER_HOST = os.environ.get("HOST", "0.0.0.0")
SERVER_PORT = int(os.environ.get("PORT", 8002))
DEBUG = os.environ.get("DEBUG", "false").lower() == "true"

# ── Job limits ──
# Analysis jobs are CPU-bound and each one owns a core. The corpus backend keeps
# its own gate; the box hosts both, so the global budget is split rather than
# doubled.
HEAVY_SLOTS = int(os.environ.get("HEAVY_SLOTS", 2))
