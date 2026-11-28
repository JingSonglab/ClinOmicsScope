/**
 * analysisDisplay.ts — centralized display-label mapping.
 *
 * Internally, the backend/data use programmatic identifiers (lowercase, dotted
 * prefixes, abbreviations like `BRCA.her2_status`, `Expr`, `CNAamp`, `clinLow`)
 * that are cryptic to users. This module converts them to professional
 * biomedical display names; every user-visible label on the page goes through here.
 */

// ── omics type full names ──
export const OMICS_FULL: Record<string, string> = {
  Expr: 'mRNA expression',
  Meth: 'DNA methylation',
  CNA: 'Copy-number alteration',
  MUT: 'Somatic mutation',
  Prot: 'Protein expression (PDC)',
  Phospho: 'Phosphorylation (PDC)',
  Acetyl: 'Acetylation (PDC)',
  Glyco: 'Glycosylation (PDC)',
  Ubi: 'Ubiquitination (PDC)',
};

/** omics key → full name; composite labels in detail (e.g. 'CNA del') pass through. */
export const omicsFull = (key: string): string => OMICS_FULL[key] || key;

// ── clinical feature full names (curated) ──
export const CLIN_DISPLAY: Record<string, string> = {
  // staging / pathology
  pStage: 'Pathologic stage',
  cStage: 'Clinical stage',
  pT: 'Pathologic T (pT)',
  pN: 'Pathologic N (pN)',
  pM: 'Pathologic M (pM)',
  cT: 'Clinical T (cT)',
  cN: 'Clinical N (cN)',
  cM: 'Clinical M (cM)',
  Grade: 'Histologic grade',
  mosaokaStage: 'Masaoka stage',
  // survival endpoints
  OS: 'Overall survival (OS)',
  DSS: 'Disease-specific survival (DSS)',
  PFI: 'Progression-free interval (PFI)',
  PFS: 'Progression-free survival (PFS)',
  'OS.months': 'OS follow-up time (months)',
  'DSS.months': 'DSS follow-up time (months)',
  'PFS.months': 'PFS follow-up time (months)',
  // breast cancer (TCGA-BRCA)
  'BRCA.er_status': 'ER status',
  'BRCA.pr_status': 'PR status',
  'BRCA.her2_status': 'HER2 status',
  'BRCA.subtype': 'PAM50 subtype',
  // continuous / molecular features
  TMB: 'Tumor mutation burden (TMB)',
  TMB_all: 'Tumor mutation burden, all variants',
  TMB_NONSYNONYMOUS: 'Non-synonymous mutation burden',
  TMB_SCORE: 'TMB score',
  MUTATION_COUNT: 'Mutation count',
  MUTATION_LOAD: 'Mutation load',
  MSI_SCORE: 'MSI score',
  MSI_TYPE: 'Microsatellite instability (MSI)',
  FRACTION_GENOME_ALTERED: 'Fraction of genome altered',
  FGA: 'Fraction of genome altered (FGA)',
  TUMOR_PURITY: 'Tumor purity',
  FACETS_PURITY: 'Tumor purity (FACETS)',
  PURITY: 'Tumor purity',
  PURITY_ESTIMATE: 'Tumor purity (estimate)',
  PLOIDY: 'Ploidy',
  FACETS_PLOIDY: 'Ploidy (FACETS)',
  GLOH: 'Genome-wide loss of heterozygosity (gLOH)',
  GENOME_LOH: 'Genome-wide LOH',
  FACETS_WGD: 'Whole-genome doubling (WGD)',
  NLR: 'Neutrophil-to-lymphocyte ratio (NLR)',
  BMI: 'Body mass index (BMI)',
  Albumin: 'Serum albumin',
  Platelets: 'Platelet count',
  HGB: 'Hemoglobin (HGB)',
  FCNA: 'Fraction of copy-number altered genome (FCNA)',
  HED: 'Homozygous deletion count',
  MET_COUNT: 'Metastasis count',
  MET_SITE_COUNT: 'Metastatic site count',
  TUMOR_SIZE: 'Tumor size',
  'UCEC-UCS.TumorInvasionPercent': 'Tumor invasion (%)',
  Age: 'Age',
  // MSigDB pathway collections (ftype=msigdb; each expands to per-gene-set tests)
  'H:hallmark': 'MSigDB Hallmark gene sets',
  'C1:positional': 'MSigDB C1 positional gene sets',
  'C2:canonical:kegg': 'KEGG canonical pathways (MSigDB C2)',
  'C2:canonical:reactome': 'Reactome pathways (MSigDB C2)',
  'C2:canonical:biocarta': 'BioCarta pathways (MSigDB C2)',
  'C2:canonical:pwid': 'PID pathways (MSigDB C2)',
  'C5:go:bp': 'GO biological process (MSigDB C5)',
  'C5:go:cc': 'GO cellular component (MSigDB C5)',
  'C5:go:mf': 'GO molecular function (MSigDB C5)',
  age: 'Age at diagnosis',
  AGE_AT_DX: 'Age at diagnosis',
  AGE_AT_SURGERY: 'Age at surgery',
  AGE_AT_SEQUENCING: 'Age at sequencing',
  SmokingPackYears: 'Smoking pack-years',
  Pack_years: 'Pack-years',
  lymph_positive: 'Positive lymph nodes',
  lymph_examined: 'Lymph nodes examined',
  // demographic / clinical status
  Gender: 'Gender',
  gender: 'Gender',
  Race: 'Race',
  Ethnicity: 'Ethnicity',
  histology: 'Histology',
  TumorClass: 'Tumor class',
  cancer_status: 'Tumor status',
  margin_status: 'Margin status',
  menopause: 'Menopausal status',
  vital_status: 'Vital status',
  SMOKING_STATUS: 'Smoking status',
  // immune / genomic annotations
  'HNSC.HPVp16': 'HPV p16 status',
  'HNSC.HPVish': 'HPV status (ISH)',
  'HNSC.AmplificationEGFR': 'EGFR amplification',
  'LGG.MutantLDH1': 'IDH1 mutation (LGG)',
  'PRAD.BiochemicalRecurrence': 'Biochemical recurrence',
  'COADREAD.MicrosatelliteInstability': 'Microsatellite instability',
  HLA_A1_LOH: 'HLA-A1 loss of heterozygosity',
  HLA_A2_LOH: 'HLA-A2 loss of heterozygosity',
  HLA_B1_LOH: 'HLA-B1 loss of heterozygosity',
  HLA_B2_LOH: 'HLA-B2 loss of heterozygosity',
  HLA_C1_LOH: 'HLA-C1 loss of heterozygosity',
  HLA_C2_LOH: 'HLA-C2 loss of heterozygosity',
};

/** Known abbreviations → canonical forms (used by the fallback tokenizer). */
const TOKEN_DISPLAY: Record<string, string> = {
  er: 'ER', pr: 'PR', her2: 'HER2', her: 'HER', egfr: 'EGFR', hpv: 'HPV',
  tmb: 'TMB', hrd: 'HRD', msi: 'MSI', wgd: 'WGD', hla: 'HLA', loh: 'LOH',
  nlr: 'NLR', bmi: 'BMI', hgb: 'HGB', fga: 'FGA', fcna: 'FCNA', gloH: 'gLOH',
  os: 'OS', dss: 'DSS', pfi: 'PFI', pfs: 'PFS', t: 'T', n: 'N', m: 'M',
  rna: 'RNA', mrna: 'mRNA', dna: 'DNA', cna: 'CNA', pdc: 'PDC',
  idh1: 'IDH1', p16: 'p16', p53: 'p53',
  mss: 'MSS', msiH: 'MSI-H', msiL: 'MSI-L',
  purity: 'purity', purity_estimate: 'purity (estimate)',
};
/** Words kept lowercase (not title-cased in fallback labels). */
const LOWER_KEEP = new Set(['of', 'the', 'at', 'in', 'and', 'or', 'status', 'months', 'percent', 'vs']);

/**
 * Professional clinical-feature name. Uses the curated table first; otherwise
 * strips the `DATASET.` dotted prefix, splits on `_`/`.`/spaces, normalizes
 * known abbreviations, and title-cases the remaining tokens.
 * e.g. `BRCA.her2_status` → `HER2 status`; `UCEC-UCS.TumorInvasionPercent` → `Tumor Invasion Percent`.
 */
export const clinDisplay = (feature: string): string => {
  if (!feature) return feature;
  if (CLIN_DISPLAY[feature]) return CLIN_DISPLAY[feature];
  if (feature.startsWith('therapy:')) return `Treatment response (${feature.slice('therapy:'.length)})`;
  let name = feature;
  // strip `DATASET.`-style dotted prefix (internal convention, meaningless to users)
  name = name.replace(/^[A-Za-z0-9_-]+\./, '');
  // split camelCase tokens (e.g. TumorInvasionPercent) before `_`/`.`/space splitting
  name = name.replace(/([a-z])([A-Z])/g, '$1 $2');
  const toks = name.split(/[_.\s]+/).filter(Boolean);
  if (!toks.length) return feature;
  return toks
    .map(t => {
      const lower = t.toLowerCase();
      if (TOKEN_DISPLAY[lower] !== undefined) return TOKEN_DISPLAY[lower];
      if (LOWER_KEEP.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
};

/** Professional clinical group names in the 2x2 table / direction text (detail cl0/cl1). */
const LEVEL_DISPLAY: Record<string, string> = {
  clinLow: 'Low', clinHigh: 'High',
  ER_pos: 'ER+', ER_neg: 'ER−', PR_pos: 'PR+', PR_neg: 'PR−',
  HER2_pos: 'HER2+', HER2_neg: 'HER2−',
  Margin_pos: 'Margin positive', Margin_neg: 'Margin negative',
  NoWGD: 'No WGD', WGD: 'WGD',
  'T1-2': 'T1–2', 'T3-4': 'T3–4',
  'cT1-2': 'cT1–2', 'cT3-4': 'cT3–4',
  'N0': 'N0', 'N1+': 'N1+',
  'cN0': 'cN0', 'cN1+': 'cN1+',
  'M0': 'M0', 'M1': 'M1', 'cM0': 'cM0', 'cM1': 'cM1',
  'StageI-II': 'Stage I–II', 'StageIII-IV': 'Stage III–IV',
  'cStageI-II': 'cStage I–II', 'cStageIII-IV': 'cStage III–IV',
  'MasaokaI-II': 'Masaoka I–II', 'MasaokaIII-IV': 'Masaoka III–IV',
  'G1-2': 'G1–2', 'G3-4': 'G3–4',
  Female: 'Female', Male: 'Male',
  Never: 'Never smoker', Ever: 'Ever smoker',
  Alive: 'Alive', Deceased: 'Deceased',
  MSS: 'MSS (stable)', 'MSI-H': 'MSI-H (high)',
  'HLA-A1 noLOH': 'HLA-A1 no LOH', 'HLA-A1 LOH': 'HLA-A1 LOH',
  'HLA-A2 noLOH': 'HLA-A2 no LOH', 'HLA-A2 LOH': 'HLA-A2 LOH',
  'HLA-B1 noLOH': 'HLA-B1 no LOH', 'HLA-B1 LOH': 'HLA-B1 LOH',
  'HLA-B2 noLOH': 'HLA-B2 no LOH', 'HLA-B2 LOH': 'HLA-B2 LOH',
  'HLA-C1 noLOH': 'HLA-C1 no LOH', 'HLA-C1 LOH': 'HLA-C1 LOH',
  'HLA-C2 noLOH': 'HLA-C2 no LOH', 'HLA-C2 LOH': 'HLA-C2 LOH',
};

export const clinLevelDisplay = (v: string): string => clinValueDisplay(v);

/** ── Clinical feature VALUE display normalization ──────────────────────────
 *   Data-side values are often lowercase/abbreviated (`pos`/`neg`/`white`/`pT4`)
 *   and look unprofessional rendered raw. This is the centralized display layer;
 *   layered rules, most specific first:
 *    1. curated exact table (LEVEL_DISPLAY, internal group names like ER_pos → ER+)
 *    2. receptor-status feature context (ER/PR/HER2 status → Positive/Negative/Equivocal)
 *    3. generic boolean/status values (pos/neg/yes/no/equivocal/unknown …)
 *    4. proper-noun protection (values already containing capitals, e.g. cfDNA/pT4/ER+/MSS, kept as-is)
 *    5. lowercase abbreviation specialization (er+ → ER+, her2 → HER2 …)
 *    6. title case (each word capitalized, connecting words kept lowercase)
 */
const RECEPTOR_VALUES: Record<string, string> = {
  pos: 'Positive', neg: 'Negative', positive: 'Positive', negative: 'Negative',
  equivocal: 'Equivocal',
  'test value reported': 'Test value reported',
  'copy number reported': 'Copy number reported',
  'not tested': 'Not tested',
};

const BOOLEAN_VALUES: Record<string, string> = {
  pos: 'Positive', neg: 'Negative', positive: 'Positive', negative: 'Negative',
  yes: 'Yes', no: 'No', y: 'Yes', n: 'No', na: 'N/A',
  equivocal: 'Equivocal', unknown: 'Unknown', 'not reported': 'Not reported',
  'not available': 'Not available', none: 'None', missing: 'Missing',
};

/** Whether the feature is an ER/PR/HER2 receptor status (values shown in IHC-report style). */
const isReceptorStatus = (feature?: string): boolean => {
  if (!feature) return false;
  const f = feature.toLowerCase().replace(/^[a-z0-9_-]+\./, '');   // strip the `DATASET.` prefix
  return /(er|pr|her2)[_. -]?status|(er|pr|her2)[_. -]?(pos|neg|ihc|fisher|positive|negative)/.test(f);
};

/** HLA allele id → standard nomenclature: hla_a_01_01_01_01 → HLA-A*01:01:01:01 */
const formatHla = (v: string): string | null => {
  const m = /^hla_([abc])_(\d+(?:_\d+)*)$/.exec(v);
  if (!m) return null;
  return `HLA-${m[1].toUpperCase()}*${m[2].split('_').join(':')}`;
};

export const clinValueDisplay = (v: string, feature?: string): string => {
  if (!v) return v;
  // 1) curated exact table (internal group names / labels)
  if (LEVEL_DISPLAY[v]) return LEVEL_DISPLAY[v];
  const lower = v.toLowerCase();
  // 2) receptor-status feature context
  if (isReceptorStatus(feature) && RECEPTOR_VALUES[lower]) return RECEPTOR_VALUES[lower];
  // 3) generic boolean/status values
  if (BOOLEAN_VALUES[lower]) return BOOLEAN_VALUES[lower];
  // 4) proper-noun protection: values already containing capitals (cfDNA / pT4 / ER+ / MSS / Alive …) stay as-is
  if (v !== lower) return v;
  // 4.5) HLA alleles (lowercase ids, e.g. hla_a_01_01_01_01)
  const hla = formatHla(lower);
  if (hla) return hla;
  // 5) lowercase abbreviation specialization (er+ → ER+, her2 → HER2 …)
  const core = lower.replace(/[^a-z0-9]/g, '');
  if (core.length >= 2 && core.length <= 5 && TOKEN_DISPLAY[core]) {
    return TOKEN_DISPLAY[core] + lower.slice(core.length);
  }
  // 6) title case
  return lower.split(/\s+/).filter(Boolean)
    .map(t => (LOWER_KEEP.has(t) ? t : t.charAt(0).toUpperCase() + t.slice(1)))
    .join(' ');
};

/** ftype → professional tag label */
export const ftypeDisplay = (t: string): string => {
  const map: Record<string, string> = {
    categorical: 'Categorical', continuous: 'Continuous',
    boolean: 'Boolean', survival: 'Survival', numeric: 'Continuous',
    sigscore: 'Signature score', msigdb: 'Pathway set',
    paradigm: 'PARADIGM',
  };
  return map[t] || t.charAt(0).toUpperCase() + t.slice(1);
};

/** dataset id → user-visible name (strips the internal `__hub` disambiguation suffix) */
export const datasetDisplay = (id: string): string => {
  const i = id.indexOf('__');
  return i > 0 ? id.slice(0, i) : id;
};

/** survival endpoint full name */
export const endpointDisplay = (ep: string): string => CLIN_DISPLAY[ep] || ep;

/** Split a label into lines of at most `max` words each (whole words kept; a
 *  single over-long word stays on its own line). Used by category-axis labels
 *  so long names like "Pathologic stage: Stage IV" wrap at 2 words per line
 *  instead of being truncated or rotated. */
export const wrapWords = (s: string, max = 2): string => {
  const words = String(s ?? '').split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const lines: string[] = [];
  for (let i = 0; i < words.length; i += max) lines.push(words.slice(i, i + max).join(' '));
  return lines.join('\n');
};
