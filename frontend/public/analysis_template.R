# MetaDataScope — OCEA Analysis template script (R)
#
# Walks the full OCEA (Omics × Clinical Enrichment Analysis) workflow: browse
# the dataset catalog, pick clinical features, submit an asynchronous analysis
# job, poll its progress and download the full result JSON. Depends on three
# common packages: httr (HTTP), jsonlite (JSON) and rlang.
#   install.packages(c("httr", "jsonlite", "rlang"))
#
# Endpoints demonstrated:
#   - GET  /api/analysis/datasets                   (dataset catalog)
#   - GET  /api/analysis/datasets/{id}/clin         (selectable clinical features)
#   - POST /api/analysis/jobs                       (submit async analysis)
#   - GET  /api/analysis/jobs/{id}                  (poll status / progress)
#   - GET  /api/analysis/jobs/{id}/result           (full result JSON, done only)
#
# Python equivalent lives next to this file: analysis_python_template.py
#
# Usage:
#   Rscript analysis_template.R

library(httr)
library(jsonlite)
library(rlang)

BASE_URL <- "https://bioinforlab.org.cn/api"
POLL_INTERVAL <- 3   # seconds between job-status polls

# ── EDIT ME: your analysis inputs ──────────────────────────────────
DATASET <- "TCGA-KIRC"      # any dataset id from /api/analysis/datasets
OMICS <- "Expr"             # Expr / Meth / CNA / MUT / Prot / Phospho / Acetyl / ...
GENES <- c("VEGFA", "EGFR", "MET", "MTOR", "TP53", "CDKN2A")
# CLINS must be exact field names as returned by
# /api/analysis/datasets/{DATASET}/clin (case-sensitive: 'grade', not 'Grade').
# Step 2 below prints the first few; the full list is in its response.
CLINS <- c("grade", "gender", "stage", "age")
MODE <- "Independent"       # Independent / Co-occurrence / Mutual-exclusion (MUT only)
RESULT_FILE <- "analysis_result.json"

api_get <- function(path) {
  resp <- GET(paste0(BASE_URL, path), timeout(120))
  check_http(resp, path)
  fromJSON(content(resp, "text", encoding = "UTF-8"), simplifyVector = FALSE)
}

check_http <- function(resp, path = "") {
  code <- status_code(resp)
  if (code < 400) return(invisible(NULL))
  body <- substr(content(resp, "text", encoding = "UTF-8"), 1, 400)
  if (code == 429) {
    stop(sprintf("HTTP 429 — rate limited (retry after %s s)\n  %s",
                 headers(resp)[["retry-after"]] %||% "a few", body), call. = FALSE)
  }
  stop(sprintf("HTTP %s from %s\n  %s", code, path, body), call. = FALSE)
}

api_post <- function(path, payload) {
  resp <- POST(
    paste0(BASE_URL, path),
    body = payload,
    encode = "json",
    timeout(120)
  )
  check_http(resp, path)
  fromJSON(content(resp, "text", encoding = "UTF-8"), simplifyVector = FALSE)
}

# ── 1. Dataset catalog ─────────────────────────────────────────────
step_catalog <- function(keyword = "") {
  cat("== 1. Dataset catalog ==\n")
  resp <- api_get("/analysis/datasets")
  datasets <- resp$datasets
  cat(sprintf("  %s datasets available\n", length(datasets)))
  for (d in head(datasets, 8)) {
    cat(sprintf("    %-28s | omics=%s\n",
                d$id, paste(unlist(d$omics), collapse = ",")))
  }
  if (nzchar(keyword)) {
    ids <- vapply(datasets, function(d) d$id %||% "", character(1))
    hit <- grep(keyword, ids, ignore.case = TRUE, value = TRUE)[1]
    cat(sprintf("  keyword '%s' -> %s\n", keyword, hit %||% "no exact id match"))
  }
  invisible(datasets)
}

# ── 2. Clinical features ───────────────────────────────────────────
step_clin_features <- function(dataset = DATASET) {
  cat(sprintf("== 2. Clinical features of %s ==\n", dataset))
  resp <- api_get(sprintf("/analysis/datasets/%s/clin", dataset))
  feats <- resp$features
  for (f in head(feats, 6)) {
    cat(sprintf("    %-34s | %s\n", f$feature, f$ftype))
  }
  cat(sprintf("  ... %s features total; put any of them in CLINS\n", length(feats)))
  invisible(feats)
}

# ── 3. Submit analysis job ─────────────────────────────────────────
step_submit <- function() {
  cat("== 3. Submit analysis job ==\n")
  payload <- list(
    dataset = DATASET, omics = OMICS,
    genes = as.list(GENES), clins = as.list(CLINS), mode = MODE
  )
  job <- api_post("/analysis/jobs", payload)
  job_id <- job$job_id
  cat(sprintf("  job_id = %s  position = %s\n", job_id, job$position %||% 0))
  job_id
}

# ── 4. Poll job status ─────────────────────────────────────────────
step_poll <- function(job_id) {
  cat("== 4. Poll job status ==\n")
  repeat {
    Sys.sleep(POLL_INTERVAL)
    st <- api_get(sprintf("/analysis/jobs/%s", job_id))
    status <- st$status
    done <- st$done %||% 0
    total <- st$total %||% 0
    if (status %in% c("done", "failed")) break
    if (total > 0) {
      cat(sprintf("    %-8s %s/%s modules · %s%%\n", status, done, total, st$progress))
    } else {
      cat(sprintf("    %-8s progress=%s\n", status, st$progress))
    }
  }
  if (status == "failed") {
    cat(sprintf("  FAILED: %s\n", st$error))
    quit(status = 1)
  }
  cat(sprintf("  done (%s modules)\n", total))
  invisible(st)
}

# ── 5. Fetch result ────────────────────────────────────────────────
step_result <- function(job_id) {
  cat("== 5. Fetch result ==\n")
  res <- api_get(sprintf("/analysis/jobs/%s/result", job_id))
  writeLines(toJSON(res, auto_unbox = TRUE, pretty = TRUE), RESULT_FILE)
  cat(sprintf("  saved -> %s\n", RESULT_FILE))
  cat(sprintf("  project=%s hub=%s omics=%s genes=%s clins=%s\n",
              res$project, res$hub, res$omics,
              length(res$genes %||% list()), length(res$clins %||% list())))
  cat(sprintf("  ocea associations : %s rows\n", length(res$ocea %||% list())))
  cat(sprintf("  group differences : %s variables\n", length(res$group_diff %||% list())))
  cat(sprintf("  survival panels   : %s endpoints\n", length(res$survival %||% list())))
  forest_rows <- sum(vapply(res$forest %||% list(), function(e) length(e$rows %||% list()), integer(1)))
  cat(sprintf("  forest (Cox) rows : %s\n", forest_rows))
  cat(sprintf("  roc curves        : %s\n", length(res$roc %||% list())))
  sk <- res$sankey %||% list()
  cat(sprintf("  sankey            : %s layers of %s selected variables\n",
              length(sk$clins %||% list()), sk$selected %||% 0))
}

# ── main ─────────────────────────────────────────────────────────────
step_catalog()
cat("\n")
step_clin_features()
cat("\n")
job_id <- step_submit()
cat("\n")
step_poll(job_id)
cat("\n")
step_result(job_id)
