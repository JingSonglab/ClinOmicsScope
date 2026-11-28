#!/usr/bin/env python3
"""
MetaDataScope — OCEA Analysis template script

A minimal, dependency-free (Python standard library only) template for running
the OCEA omics × clinical enrichment analysis programmatically: browse the
dataset catalog, submit an asynchronous analysis job, poll its progress and
download the full result (15 modules: ocea, group_diff, survival, heatmap,
corr_clin, corr_gene, profile, forest, mcox, mut_cooc, gsea, sankey, roc, ...)
as JSON. Modify BASE_URL / the "EDIT ME" block to run your own analysis.

Endpoints demonstrated:
  - GET  /api/analysis/datasets                   (dataset catalog)
  - GET  /api/analysis/datasets/{id}/clin         (selectable clinical features)
  - POST /api/analysis/jobs                       (submit async analysis)
  - GET  /api/analysis/jobs/{id}                  (poll status / progress)
  - GET  /api/analysis/jobs/{id}/result           (full result JSON, done only)

Usage:
    python3 analysis_python_template.py
"""
import json
import sys
import time
import urllib.error
import urllib.request

BASE_URL = "https://bioinforlab.org.cn/api"

TIMEOUT = 120
POLL_INTERVAL = 3          # seconds between job-status polls

# ── EDIT ME: your analysis inputs ──────────────────────────────────
DATASET = "TCGA-KIRC"      # any dataset id from /api/analysis/datasets
OMICS = "Expr"             # Expr / Meth / CNA / MUT / Prot / Phospho / Acetyl / ...
GENES = ["VEGFA", "EGFR", "MET", "MTOR", "TP53", "CDKN2A"]
# CLINS must be exact field names as returned by
# /api/analysis/datasets/{DATASET}/clin (case-sensitive: 'grade', not 'Grade').
# Step 2 below prints the first few; the full list is in its response.
CLINS = ["grade", "gender", "stage", "age"]
MODE = "Independent"       # Independent / Co-occurrence / Mutual-exclusion (MUT only)
RESULT_FILE = "analysis_result.json"


# ── transport helpers ────────────────────────────────────────────────
def _request(req):
    """Send a request and return parsed JSON; turn HTTP errors into short messages."""
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", "replace")[:400]
        if exc.code == 429:
            wait = exc.headers.get("Retry-After", "a few")
            sys.exit(f"HTTP 429 — rate limited, retry in {wait} s.\n  {body}")
        sys.exit(f"HTTP {exc.code} from {req.full_url}\n  {body}")
    except urllib.error.URLError as exc:
        sys.exit(f"Cannot reach {BASE_URL}: {exc.reason}")


def _get(path: str):
    return _request(urllib.request.Request(BASE_URL + path, method="GET"))


def _post(path: str, payload: dict):
    data = json.dumps(payload).encode("utf-8")
    return _request(urllib.request.Request(
        BASE_URL + path, data=data, method="POST",
        headers={"Content-Type": "application/json"},
    ))


# ── steps ────────────────────────────────────────────────────────────
def step_catalog(keyword: str = ""):
    print("== 1. Dataset catalog ==")
    resp = _get("/analysis/datasets")
    datasets = resp.get("datasets", [])
    print(f"  {len(datasets)} datasets available")
    for d in datasets[:8]:
        print(f"    {d.get('id'):28s} | {str(d.get('title') or '')[:55]:55s} | "
              f"omics={','.join(d.get('omics') or [])}")
    if keyword:
        hit = next((d for d in datasets if keyword.lower() in str(d.get('id') or '').lower()), None)
        print(f"  keyword '{keyword}' -> {hit.get('id') if hit else 'no exact id match'}")
    return datasets


def step_clin_features(dataset: str):
    print(f"== 2. Clinical features of {dataset} ==")
    resp = _get(f"/analysis/datasets/{dataset}/clin")
    feats = resp.get("features", [])
    for f in feats[:6]:
        print(f"    {f.get('feature'):34s} | {f.get('ftype'):12s} | {f.get('top') or ''}")
    print(f"  ... {len(feats)} features total; put any of them in CLINS")
    return feats


def step_submit():
    print("== 3. Submit analysis job ==")
    payload = {"dataset": DATASET, "omics": OMICS, "genes": GENES,
               "clins": CLINS, "mode": MODE}
    job = _post("/analysis/jobs", payload)
    job_id = job["job_id"]
    print(f"  job_id = {job_id}  position = {job.get('position', 0)}")
    return job_id


def step_poll(job_id: str):
    print("== 4. Poll job status ==")
    while True:
        time.sleep(POLL_INTERVAL)
        st = _get(f"/analysis/jobs/{job_id}")
        status = st["status"]
        done, total = st.get("done", 0), st.get("total") or 0
        if status in ("done", "failed"):
            break
        if total:
            print(f"    {status:8s} {done}/{total} modules · {st.get('progress', 0)}%")
        else:
            print(f"    {status:8s} progress={st.get('progress', 0)}")
    if status == "failed":
        print(f"  FAILED: {st.get('error')}")
        sys.exit(1)
    print(f"  done ({total} modules)")
    return st


def step_result(job_id: str):
    print("== 5. Fetch result ==")
    res = _get(f"/analysis/jobs/{job_id}/result")
    with open(RESULT_FILE, "w") as fh:
        json.dump(res, fh, indent=2)
    print(f"  saved -> {RESULT_FILE}")
    print(f"  project={res.get('project')} hub={res.get('hub')} omics={res.get('omics')} "
          f"genes={len(res.get('genes') or [])} clins={len(res.get('clins') or [])}")
    print(f"  ocea associations : {len(res.get('ocea') or [])} rows")
    print(f"  group differences : {len(res.get('group_diff') or [])} variables")
    print(f"  survival panels   : {len(res.get('survival') or [])} endpoints")
    print(f"  forest (Cox) rows : {sum(len(e.get('rows') or []) for e in (res.get('forest') or []))}")
    print(f"  roc curves        : {len(res.get('roc') or [])}")
    sk = res.get('sankey') or {}
    print(f"  sankey            : {len(sk.get('clins') or [])} layers of {sk.get('selected')} selected variables")


if __name__ == "__main__":
    step_catalog()
    print()
    step_clin_features(DATASET)
    print()
    job_id = step_submit()
    print()
    step_poll(job_id)
    print()
    step_result(job_id)
