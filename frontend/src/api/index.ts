/**
 * API client for the ClinOmicsScope analysis backend.
 *
 * Requests go to /api/analysis* on the same host; nginx proxies that prefix to
 * this service (port 8002). In `vite dev` the proxy in vite.config.ts does the
 * same, so no environment switch is needed.
 */
import axios from 'axios';

const api = axios.create({
  baseURL: '/api',
  timeout: 30000,
  headers: { 'Content-Type': 'application/json' },
});

export default api;

// ── OCEA Analysis (Omics-Clinical Enrichment Analysis) ──

export interface DatasetDetail {
  title?: string;
  description?: string;
  disease?: string;
  disease_state?: string;
  primary_site?: string;
  sample_count?: number;
  patient_count?: number;
  has_survival?: boolean;
  survival_endpoints?: string[];
  has_treatment?: boolean;
  institute?: string;
  study_type?: string;
  technology_type?: string;
  n_clinical?: number;
  clinical_features?: string;
}

export interface AnalysisDataset {
  id: string;
  hub: string;
  hub_label: string;
  source_label?: string;
  omics: string[];
  samples: number;
  detail?: DatasetDetail;
}

export interface ClinFeature {
  feature: string;
  ftype: string;
  top?: [string, number][];
}

export interface AnalysisJobStatus {
  job_id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  total?: number | null;
  /** completed analysis stages (0..total) while running */
  done?: number | null;
  progress: number;
  created_at: number;
  expires_at?: number | null;
  error?: string | null;
  /** 1-based wait position when queued; 0 = about to start; null otherwise */
  position?: number | null;
}

export interface OceaRow {
  gene: string;
  omics: string;
  clin: string;
  pval: number;
  fdr: number;
  or: number;
  or_ci: [number, number];
  detail: string;
  /** 'signature' = multi-gene score, 'gene' = one gene. Absent on legacy jobs. */
  level?: 'signature' | 'gene';
}

export interface GroupDiffEntry {
  clin: string;
  top_level?: string | null;
  groups: { group: string; box: Record<string, number>; n: number; values?: number[] }[];
  kw_pval: number;
  kw_stat: number;
}

export interface SurvivalEntry {
  gene: string;
  gene_label?: string;
  endpoint: string;
  omics: string;
  omics_desc?: string;
  high: { times: number[]; events: number[]; label: string };
  low: { times: number[]; events: number[]; label: string };
  logrank_p: number;
  hr?: number | null;
  hr_ci?: [number, number] | null;
}

export interface HeatmapEntry {
  clin: string;
  rows: { gene: string; gene_label?: string; groups: Record<string, number> }[];
}

export interface CorrCell {
  stat: number;
  p: number | null;
  kind: 'cramers_v' | 'spearman' | 'eta2';
}

export interface ProfilePoint {
  gene: string;
  gene_label?: string;
  mean: number;
  sem: number;
  n: number;
}

export interface ProfileGroup {
  group: string;
  n: number;
  points: ProfilePoint[];
}

export interface ProfileEntry {
  clin: string;
  groups: ProfileGroup[];
}

export interface ForestRow {
  var: string;
  label: string;
  kind: 'clin' | 'gene';
  ref: string;
  group: string;
  n1: number;
  n0: number;
  hr: number | null;
  hr_ci: [number, number] | null;
  p: number | null;
}

export interface ForestEntry {
  endpoint: string;
  rows: ForestRow[];
}

export interface MvCoxRow {
  var: string;
  label: string;
  kind: 'clin' | 'gene';
  hr: number | null;
  hr_ci: [number, number] | null;
  p: number | null;
}

export interface MvCoxEntry {
  endpoint: string;
  gene: string;
  gene_label: string;
  n: number;
  covs: string[];
  rows: MvCoxRow[];
}

export interface MutCoocPair {
  a: string;
  b: string;
  or: number;
  p: number;
  fdr: number;
  n_ab: number;
  n_a: number;
  n_b: number;
  n_00: number;
  direction: 'co-occur' | 'exclusive';
}

export interface MutCoocResult {
  genes: string[];
  n_patients: number;
  pairs: MutCoocPair[];
}

export interface GseaSet {
  id: string;
  db: string;
  name?: string;
  nes: number | null;
  p?: number | null;
  fdr: number | null;
  es: number | null;
  size: number;
  lead: string[];
  curve?: [number, number][];
  hits?: number[];
  rank_metric?: [number, number][];
}

export interface GseaEntry {
  clin: string;
  n_high: number;
  n_low: number;
  group_a?: string | null;   // contrast level A (the "positive" group when set)
  group_b?: string | null;   // contrast level B
  dbs: string[];
  sets: GseaSet[];
}

export interface GseaContrast {
  clin: string;
  group_a: string;
  group_b: string;
  n_a: number;
  n_b: number;
}

export interface SankeyNode {
  name: string;
  clin: string;
  level: string;
}

export interface SankeyLink {
  source: string;
  target: string;
  value: number;
}

export interface SankeySkipped {
  clin: string;
  reason: string;
}

export interface SankeyData {
  clins: string[];
  nodes: SankeyNode[];
  links: SankeyLink[];
  /** total number of clinical variables the user selected (may exceed clins.length) */
  selected?: number;
  /** every selected-but-not-plotted variable with the reason it was excluded */
  skipped?: SankeySkipped[];
}

export interface BoxStats {
  min: number; q1: number; median: number; q3: number; max: number;
  lower_whisker: number; upper_whisker: number; outliers: number[];
}

export interface TumorNormalData {
  omics: string;
  tumor: BoxStats;
  normal: BoxStats;
  tumor_values: number[];
  normal_values: number[];
  n_tumor: number;
  n_normal: number;
  u: number | null;
  p: number | null;
}

export interface RocCurve {
  name?: string;
  clin?: string;
  groups?: string[];
  auc: number;
  n_pos: number;
  n_neg: number;
  fpr: number[];
  tpr: number[];
}

export interface NetworkNode {
  id: string; label: string; gene_type: string; nodetype: string;
  is_tf?: boolean; is_ligand?: boolean; is_receptor?: boolean;
  is_transporter?: boolean; is_secreted?: boolean; is_membrane?: boolean; is_disease?: boolean;
  mirbase?: string; lncrnadb?: string; subcellular?: string;
  families?: string; protein_roles?: string[];
  gene_ids?: string[]; actionable_level?: string; ec_numbers?: string;
  cancer_roles?: string[]; immune?: string[]; drug_targets?: string[]; tdl?: string;
  pathways?: string[]; go_terms?: string[]; cell_markers?: string[];
  degree: number; is_seed: boolean;
}

export interface NetworkEdge {
  source: string; target: string; direction: string;
  present_in: string; string_score: string; string_actions: string;
  op_ab_effect: string; op_ba_effect: string;
  reg_types: string; reg_detail: string;
  cerna_shared: string; cerna_p: string;
  corr: number | null; corr_p: number | null; corr_n: number | null;
  combined: number | null;
  dcorr?: number | null; dcorr_clin?: string; dcorr_detail?: string;
}

export interface NetworkData {
  project: string; omics: string; seed_genes: string[];
  n_nodes: number; n_edges: number; total_nodes: number; total_edges: number;
  truncated: boolean;
  applied_filters?: string[];
  filters?: Record<string, unknown>;
  options: { score: number; shell: number; cerna: boolean; enrich: boolean; alpha: number; expr_threshold: number | null; dataset_tissue?: string | null };
  nodes: NetworkNode[]; edges: NetworkEdge[];
}

export async function fetchAnalysisNetwork(body: {
  dataset: string; omics: string; genes: string[];
  score: number; shell: number; cerna: boolean; enrich: boolean;
  expr_threshold: number | null;
  filters?: Record<string, unknown>;
  max_nodes?: number;
  clins?: string[];
}): Promise<NetworkData> {
  const { data } = await api.post('/analysis/network', body);
  return data;
}

export interface PathwayEntry {
  pathway: string;       // hsa05200
  title: string;
  hits: string[];        // hit gene symbols
  n_hits: number;
  significance: number;  // min gene FDR (1.0 when unavailable)
  svg: string;           // KGML-based SVG with hit genes highlighted
}

export async function fetchAnalysisKeggPathways(body: {
  dataset: string; omics: string; genes: string[];
  fdr?: Record<string, number> | null;
  ramp?: string[];   // 5-colour palette ramp (low -> high); omitted = backend default
}): Promise<{ dataset: string; omics: string; pathways: PathwayEntry[] }> {
  // KEGG SVG rendering is slow server-side (up to ~30 s for 3 maps) — use a
  // dedicated, longer timeout than the 30 s default client-wide.
  const { data } = await api.post('/analysis/pathways', body, { timeout: 90000 });
  return data;
}

export interface GseaTickResp {
  status: 'running' | 'done' | 'error';
  perm_done: number;
  perm_target: number;
  entry: GseaEntry | null;
}

/** Salami-sliced GSEA: each call advances one batch of permutations for one
 *  clinical contrast (first call: 10 perms, then 20 per call). Poll until
 *  status === 'done' — preliminary results are usable from the first call.
 *  group_a/group_b pin the two clinical levels compared (omitted = automatic
 *  High/Low pick). */
export async function fetchGseaTick(body: {
  project: string; omics: string; clin: string; target?: number;
  group_a?: string; group_b?: string;
}): Promise<GseaTickResp> {
  // longer than the 30 s client default: the first call builds the ranking
  // session and runs 10 full-library permutations (nginx allows 120 s here)
  const { data } = await api.post('/analysis/gsea/tick', body, { timeout: 100000 });
  return data;
}

/** Every selectable (clin, groupA, groupB) GSEA contrast for this dataset,
 *  with the patient counts per group (expression-matrix patients). */
export async function fetchGseaContrasts(body: {
  project: string; omics: string;
}): Promise<{ project: string; omics: string; contrasts: GseaContrast[] }> {
  // long request (pairwise contrast enumeration over the full expression
  // matrix took ~24 s on TCGA-KIRC) — the 30 s client default would abort it
  const { data } = await api.post('/analysis/gsea/contrasts', body, { timeout: 100000 });
  return data;
}

export interface EmbeddingPoint {
  sample: string;
  x: number;
  y: number;
  z: number;
  clin?: string | null;
}

export interface EmbeddingResult {
  method: 'pca' | 'umap';
  n_genes: number;
  n_samples: number;
  subsampled: boolean;
  explained_var: number[] | null;
  points: EmbeddingPoint[];
  clin?: string | null;
}

/** 3D sample embedding (PCA / UMAP) of the expression matrix, cached server
 *  side per (project, omics, method) — switching the clinical colouring never
 *  recomputes. Optional `clin` attaches labels to each point. */
export async function fetchAnalysisEmbedding(body: {
  project: string; omics: string; method: 'pca' | 'umap'; clin?: string | null;
}): Promise<EmbeddingResult> {
  const { data } = await api.post('/analysis/embedding', body);
  return data;
}

export interface AnalysisResult {
  project: string;
  hub: string;
  omics: string;
  genes: string[];
  clins: string[];
  mode: string;
  omics_desc?: string;
  ocea: OceaRow[];
  group_diff: GroupDiffEntry[];
  tumor_normal?: TumorNormalData | null;
  survival: SurvivalEntry[];
  heatmap: HeatmapEntry[];
  corr_clin?: { clins: string[]; matrix: (CorrCell | null)[][] };
  corr_gene?: { genes: string[]; gene_labels?: string[]; matrix: (number | null)[][]; p_matrix?: (number | null)[][] };
  profile?: ProfileEntry[];
  forest?: ForestEntry[];
  mcox?: MvCoxEntry[];
  mut_cooc?: MutCoocResult | null;
  gsea?: GseaEntry[];
  sankey?: SankeyData;
  roc?: RocCurve[];
}

export async function fetchAnalysisDatasets(): Promise<{ total: number; datasets: AnalysisDataset[] }> {
  const { data } = await api.get('/analysis/datasets');
  return data;
}

export interface TextSearchHit {
  dataset_id: string;
  score: number;
  title?: string;
  description?: string;
}

export async function textSearchDatasets(
  q: string,
  limit = 50
): Promise<{ query: string; total: number; results: TextSearchHit[] }> {
  const { data } = await api.get('/analysis/datasets/text-search', { params: { q, limit } });
  return data;
}

export async function searchAnalysisGenes(
  dataset: string,
  omics: string,
  q: string,
  limit = 30
): Promise<{ omics: string; genes: string[]; items?: { probe: string; gene: string }[] }> {
  const { data } = await api.get(`/analysis/datasets/${encodeURIComponent(dataset)}/genes`, {
    params: { omics, q, limit },
  });
  return data;
}

export async function fetchAnalysisClin(dataset: string): Promise<{ project: string; features: ClinFeature[] }> {
  const { data } = await api.get(`/analysis/datasets/${encodeURIComponent(dataset)}/clin`);
  return data;
}

export async function fetchAnalysisPathways(
  dataset: string, collection: string, q = '', limit = 500,
): Promise<{ project: string; collection: string; query: string; total: number; items: string[] }> {
  const { data } = await api.get(`/analysis/datasets/${encodeURIComponent(dataset)}/pathways`, {
    params: { collection, q, limit },
  });
  return data;
}

export interface OmicsInfoEntry {
  omics: string;
  n_samples: number;
  n_features: number;
  description: string;
}

export interface GeneAnnotResult {
  symbol: string;
  entrez: string;
  description: string;
  aliases: string[];
}

export async function geneAnnotQuery(
  q: string,
  idType: string = 'symbol',
  limit = 20
): Promise<{ query: string; results: GeneAnnotResult[] }> {
  const { data } = await api.get('/analysis/gene-annot', {
    params: { q, id_type: idType, limit },
  });
  return data;
}

export async function fetchAnalysisOmicsInfo(
  dataset: string
): Promise<{ project: string; omics: OmicsInfoEntry[] }> {
  const { data } = await api.get(`/analysis/datasets/${encodeURIComponent(dataset)}/omics-info`);
  return data;
}

export async function createAnalysisJob(payload: {
  dataset: string;
  omics: string;
  genes: string[];
  clins: string[];
  mode?: string;
}): Promise<{ job_id: string; status: string; poll_url: string; position?: number }> {
  const { data } = await api.post('/analysis/jobs', payload);
  return data;
}

/** Result of POST /api/analysis/upload — the synthetic dataset id ('<upload_id>__user')
 *  is accepted by createAnalysisJob exactly like a catalog dataset. */
export interface UploadAnalysisResult {
  upload_id: string;
  dataset: string;
  name: string;
  omics: string;
  transform?: string;    // 'log2x1' | 'none' — value transform applied at write time
  n_genes: number;
  n_samples: number;
  clins: string[];
  has_survival: boolean;
  skipped_rows?: number;   // matrix rows without numeric values (dropped)
  clin_skipped?: number;   // clinical rows whose id did not match the matrix
}

export async function uploadAnalysisData(payload: {
  name?: string;
  omics?: string;
  transform?: string;   // 'log2x1' (raw/TPM -> log2(x+1)) | 'none' (already log2 / z-score / beta / gistic)
  matrix_headers: string[];
  matrix_rows: string[][];
  clin_headers?: string[];
  clin_rows?: string[][];
  log2_normalized?: boolean;
}): Promise<UploadAnalysisResult> {
  const { data } = await api.post('/analysis/upload', payload);
  return data;
}

export async function getAnalysisJob(jobId: string): Promise<AnalysisJobStatus> {
  const { data } = await api.get(`/analysis/jobs/${jobId}`);
  return data;
}

export async function getAnalysisResult(jobId: string): Promise<AnalysisResult> {
  const { data } = await api.get(`/analysis/jobs/${jobId}/result`);
  return data;
}

export interface AnalysisHistoryItem {
  id: number;
  dataset: string;
  omics: string;
  genes: string[];
  clins: string[];
  created_at: string;
}

export async function fetchAnalysisHistory(
  limit = 50,
  offset = 0
): Promise<{ total: number; items: AnalysisHistoryItem[] }> {
  const { data } = await api.get('/analysis-history', { params: { limit, offset } });
  return data;
}

export async function addAnalysisHistory(payload: {
  dataset: string;
  omics: string;
  genes: string[];
  clins: string[];
}): Promise<{ status: string }> {
  const { data } = await api.post('/analysis-history', payload);
  return data;
}

export async function deleteAnalysisHistory(id: number): Promise<{ status: string }> {
  const { data } = await api.delete(`/analysis-history/${id}`);
  return data;
}

export async function clearAnalysisHistory(): Promise<{ status: string; deleted: number }> {
  const { data } = await api.delete('/analysis-history');
  return data;
}

// ── Single-cell RNA (Integrative_hub) ───────────────────────────────────
export interface ScRnaMetaCell {
  id: number;
  x: number;
  y: number;
  celltype_top: string;
  celltype_sub: string;
  n_cells: number;
  lineage: string;      // majority lineage of the contained cells (for cross-panel highlight)
}

export interface ScRnaLineage {
  lineage: string;
  n_cells: number;
  n_sub: number;
  subs: string[];
}

export interface ScRnaSubUm {
  lineage: string;
  n_cells: number;
  xs: number[];
  ys: number[];
  subs: number[];          // index into sub_names
  sub_names: string[];
  cell_ids: number[];      // aligned with xs/ys/subs for value lookups
}

export interface ScRnaValues {
  dataset: string;
  lineage?: string;
  genes: string[];
  mode: 'expr' | 'module';
  expr?: Record<string, Record<number, number>>; // gene -> {unit_id: log1p}
  scores?: Record<number, number>;               // unit_id -> module score
}

export interface ScRnaComposition {
  celltype: string;
  clin: string;
  points: { x: number; y: number }[];
  rho: number;
  p: number;
  n: number;
  levels: string[] | null;
  fit: { x: number; y: number; lo: number; hi: number }[];
}

export interface ScRnaCompositionGroup {
  celltype: string;
  clin: string;
  slides: { sample_id: string; value: number; group: string | null }[];
}

export async function fetchScRnaMeta(
  dataset: string
): Promise<{ dataset: string; metacells: ScRnaMetaCell[] }> {
  const { data } = await api.get(`/analysis/sc_rna/${encodeURIComponent(dataset)}/meta`);
  return data;
}

export async function fetchScRnaLineages(
  dataset: string
): Promise<{ dataset: string; lineages: ScRnaLineage[] }> {
  const { data } = await api.get(`/analysis/sc_rna/${encodeURIComponent(dataset)}/lineages`);
  return data;
}

export async function fetchScRnaSubUm(
  dataset: string,
  lineage: string
): Promise<ScRnaSubUm> {
  const { data } = await api.get(`/analysis/sc_rna/${encodeURIComponent(dataset)}/sub_umap`, {
    params: { lineage },
  });
  return data;
}

export async function fetchScRnaFullUm(
  dataset: string,
  lineage: string
): Promise<ScRnaSubUm> {
  const { data } = await api.get(`/analysis/sc_rna/${encodeURIComponent(dataset)}/full_umap`, {
    params: { lineage },
  });
  return data;
}

export async function fetchScRnaMetaValues(
  dataset: string,
  genes: string[],
  mode: 'expr' | 'module'
): Promise<ScRnaValues> {
  const { data } = await api.get(`/analysis/sc_rna/${encodeURIComponent(dataset)}/meta_values`, {
    params: { genes: genes.join(','), mode },
  });
  return data;
}

export async function fetchScRnaCellValues(
  dataset: string,
  lineage: string,
  genes: string[],
  mode: 'expr' | 'module'
): Promise<ScRnaValues> {
  const { data } = await api.get(`/analysis/sc_rna/${encodeURIComponent(dataset)}/cell_values`, {
    params: { lineage, genes: genes.join(','), mode },
  });
  return data;
}

export async function fetchScRnaComposition(
  dataset: string,
  celltype: string,
  clin: string
): Promise<ScRnaComposition> {
  const { data } = await api.get(`/analysis/sc_rna/${encodeURIComponent(dataset)}/composition`, {
    params: { celltype, clin },
  });
  return data;
}

export async function fetchScRnaCompositionGroup(
  dataset: string,
  celltype: string,
  clin: string
): Promise<ScRnaCompositionGroup> {
  const { data } = await api.get(`/analysis/sc_rna/${encodeURIComponent(dataset)}/composition_group`, {
    params: { celltype, clin },
  });
  return data;
}

// ── per-meta-cell QC metrics for UMAP colouring ────────────────────────
export interface ScRnaMetaQc {
  dataset: string;
  metrics: {
    n_counts: Record<number, number>;
    n_genes: Record<number, number>;
    percent_mt: Record<number, number>;
    percent_rb: Record<number, number>;
  };
}

export async function fetchScRnaMetaQc(
  dataset: string
): Promise<ScRnaMetaQc> {
  const { data } = await api.get(`/analysis/sc_rna/${encodeURIComponent(dataset)}/meta_qc`);
  return data;
}

// ── per-sample stacked composition ─────────────────────────────────────
export interface ScRnaStackedSample {
  sample_id: string;
  total_cells: number;
  lineage: { name: string; frac: number }[];
  sub: { name: string; frac: number }[];
}

export interface ScRnaStacked {
  dataset: string;
  samples: ScRnaStackedSample[];
  lineages: string[];
  subs: string[];
  sub_lineage: Record<string, string>;              // subtype -> lineage
  clin: Record<string, Record<string, string | number | null>>;  // sample -> clinical values
}

export async function fetchScRnaStacked(
  dataset: string
): Promise<ScRnaStacked> {
  const { data } = await api.get(`/analysis/sc_rna/${encodeURIComponent(dataset)}/composition_stacked`);
  return data;
}

// ── marker-gene x sample heatmap ───────────────────────────────────────
export interface ScRnaMarkerHeatmap {
  dataset: string;
  clin: string;
  genes: { gene: string; celltype: string }[];
  samples: { sample_id: string; group: string }[];
  values: [number, number, number][];   // [gene_idx, sample_idx, mean_log1p]
}

export async function fetchScRnaMarkerHeatmap(
  dataset: string,
  topN: number,
  clin: string
): Promise<ScRnaMarkerHeatmap> {
  const { data } = await api.get(`/analysis/sc_rna/${encodeURIComponent(dataset)}/marker_heatmap`, {
    params: { top_n: topN, clin },
  });
  return data;
}

// ── gene expression violin per cell type ──────────────────────────────
export interface ScRnaViolinGroup {
  name: string;
  lineage?: string;
  x: number[];
  density: number[];
  n: number;              // cells expressing the gene in this group
  total: number;          // all cells of the group
  expressed_pct: number;
  median: number;
  q1: number;
  q3: number;
}

export interface ScRnaViolin {
  dataset: string;
  gene: string;
  major: ScRnaViolinGroup[];
  sub: ScRnaViolinGroup[];
}

export async function fetchScRnaViolin(
  dataset: string,
  gene: string
): Promise<ScRnaViolin> {
  const { data } = await api.get(`/analysis/sc_rna/${encodeURIComponent(dataset)}/violin`, {
    params: { gene },
  });
  return data;
}

// ── Spatial transcriptomics (Integrative_hub) ────────────────────────────
export interface SpatialSlide {
  sample_id: string;
  clinical: Record<string, string | number | null>;
}

export interface SpatialCapabilities {
  deconv: boolean;     // dataset has cell_frac deconvolution columns
  adjacency: boolean;  // dataset has unit_adj (L–R / Moran's I enabled)
  umap: boolean;       // dataset has per-spot unit_umap
}

export interface SpatialSampleResponse {
  dataset: string;
  slides: SpatialSlide[];
  major_types: string[];
  raw_types: string[];
  deconv_slides: number;
  frac_cols: string[];         // per-dataset deconvolution column order
  caps: SpatialCapabilities;
}

export interface SpatialSlideData {
  dataset: string;
  sample: string;
  xs: number[];
  ys: number[];
  types: string[];
  is_tissue: number[];
  frac: number[][];                           // per-spot cell-type fractions, aligned with xs
  frac_cols: string[];                        // names matching frac columns, order of frac
  raw?: string[];                             // per-spot original/source annotation (cell_type_raw), aligned with xs
  expr: Record<string, number[]>;             // gene -> per-spot UMI values, aligned with xs
  has_expr?: boolean;                         // false when the slide carries no per-spot expression rows at all
}

export async function fetchSpatialSlides(
  dataset: string
): Promise<SpatialSampleResponse> {
  const { data } = await api.get(`/analysis/spatial/${encodeURIComponent(dataset)}/samples`);
  return data;
}

export async function fetchSpatialSlide(
  dataset: string,
  sample: string,
  genes?: string[]
): Promise<SpatialSlideData> {
  const { data } = await api.get(`/analysis/spatial/${encodeURIComponent(dataset)}/slide`, {
    params: { sample, genes: genes?.join(',') },
  });
  return data;
}

export async function fetchSpatialModule(
  dataset: string,
  sample: string,
  genes: string[]
): Promise<{ dataset: string; sample: string; genes: string[]; scores: number[] }> {
  const { data } = await api.get(`/analysis/spatial/${encodeURIComponent(dataset)}/module`, {
    params: { sample, genes: genes.join(',') },
  });
  return data;
}

/** Cell–cell communication (ligand–receptor) scores on one slide. */
export interface SpatialLrPair {
  ligand: string;
  receptor: string;
  score: number;
  norm: number;
  sender?: Record<string, number>;   // score decomposed by sender class
}
export async function fetchSpatialLr(
  dataset: string,
  sample: string,
  genes: string[],
  top = 20
): Promise<{ dataset: string; sample: string; genes: string[]; pairs: SpatialLrPair[] }> {
  const { data } = await api.get(`/analysis/spatial/${encodeURIComponent(dataset)}/lr`, {
    params: { sample, genes: genes.join(','), top },
  });
  return data;
}

/** L–R type-pair heatmap on one slide: score decomposed by sender × receiver
 *  major cell type. */
export interface SpatialLrHeatmapPair {
  ligand: string;
  receptor: string;
  score: number;
  types: string[];
  matrix: number[][];
}
export async function fetchSpatialLrHeatmap(
  dataset: string,
  sample: string,
  genes: string[],
  top = 10
): Promise<{ dataset: string; sample: string; pairs: SpatialLrHeatmapPair[] }> {
  const { data } = await api.get(`/analysis/spatial/${encodeURIComponent(dataset)}/lr_heatmap`, {
    params: { sample, genes: genes.join(','), top },
  });
  return data;
}

/** L–R communication compared between two clinical groups across slides. */
export interface LrClinPair {
  ligand: string;
  receptor: string;
  n_a: number;
  n_b: number;
  mean_a: number;
  mean_b: number;
  p: number;
  fdr: number;
}
export async function fetchSpatialLrClin(
  dataset: string,
  clin: string,
  genes: string[],
  top = 20
): Promise<{ dataset: string; sample?: string; clin: string; levels: string[]; pairs: LrClinPair[] }> {
  const { data } = await api.get(`/analysis/spatial/${encodeURIComponent(dataset)}/lr_clin`, {
    params: { clin, genes: genes.join(','), top },
  });
  return data;
}

/** Moran's I (spatial autocorrelation) per gene on one slide. */
export interface MoranGene {
  gene: string;
  I: number;
  p: number;
  n_spots: number;
}
export async function fetchSpatialMoran(
  dataset: string,
  sample: string,
  genes: string[]
): Promise<{ dataset: string; sample: string; moran: MoranGene[] }> {
  const { data } = await api.get(`/analysis/spatial/${encodeURIComponent(dataset)}/moran`, {
    params: { sample, genes: genes.join(',') },
  });
  return data;
}

/** Tumor–stroma interface per spot (Tumor cell-dominant / Boundary /
 *  Normal cell-dominant), aligned with the /slide response. mode = 'frac'
 *  (deconvolution tumour score, threshold adjustable) or 'major' (spots
 *  scored 0/1 from major cell type — threshold meaningless). */
export async function fetchSpatialBoundary(
  dataset: string,
  sample: string,
  thr = 0.4
): Promise<{ dataset: string; sample: string; thr: number; mode: string; labels: string[] }> {
  const { data } = await api.get(`/analysis/spatial/${encodeURIComponent(dataset)}/boundary`, {
    params: { sample, thr },
  });
  return data;
}

export interface SpatialComposition {
  celltype: string;
  clin: string;
  source?: 'major' | 'deconv';
  coverage?: number;
  points: { x: number; y: number }[];
  rho: number;
  p: number;
  n: number;
  levels: string[] | null;
  fit: { x: number; y: number; lo: number; hi: number }[];
}

export async function fetchSpatialComposition(
  dataset: string,
  celltype: string,
  clin: string
): Promise<SpatialComposition> {
  const { data } = await api.get(`/analysis/spatial/${encodeURIComponent(dataset)}/composition`, {
    params: { celltype, clin },
  });
  return data;
}

export interface SpatialPairwise {
  ct_a: string;
  ct_b: string;
  group: string | null;
  coverage?: number;
  slides: { sample_id: string; rho: number; n_spots: number; group: string | null }[];
}

export async function fetchSpatialPairwise(
  dataset: string,
  ctA: string,
  ctB: string,
  clin?: string
): Promise<SpatialPairwise> {
  const { data } = await api.get(`/analysis/spatial/${encodeURIComponent(dataset)}/pairwise`, {
    params: { ct_a: ctA, ct_b: ctB, group: clin },
  });
  return data;
}
