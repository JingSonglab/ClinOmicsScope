/**
 * Source name mapping — canonical display names for all data sources.
 * Internal keys (e.g. 'geo', 'gdc') are mapped to proper display names.
 */
export const SOURCE_DISPLAY_NAMES: Record<string, string> = {
  geo: 'NCBI GEO',
  gdc: 'GDC Portal',
  sra: 'NCBI SRA',
  arrayexpress: 'ArrayExpress',
  cellxgene: 'CELLxGENE',
  mendeley: 'Mendeley',
  singlecellportal: 'Single Cell Portal',
  pride: 'PRIDE',
  metabolights: 'MetaboLights',
  cnsa: 'CNSA',
  stomicsdb: 'STOmicsDB',
  proteomicsdb: 'ProteomicsDB',
  pdc: 'PDC',
  cbioportal: 'cBioPortal',
  integrative_hub: 'Integrative Hub',
};

/** Color scheme for source badges — consistent across the app */
export const SOURCE_COLORS: Record<string, { bg: string; text: string }> = {
  geo: { bg: '#e8f5e9', text: '#2e7d32' },
  gdc: { bg: '#e3f2fd', text: '#1565c0' },
  sra: { bg: '#fff3e0', text: '#e65100' },
  arrayexpress: { bg: '#f3e5f5', text: '#7b1fa2' },
  cellxgene: { bg: '#e0f7fa', text: '#00838f' },
  mendeley: { bg: '#fce4ec', text: '#c62828' },
  singlecellportal: { bg: '#ede7f6', text: '#4a148c' },
  pride: { bg: '#ffebee', text: '#b71c1c' },
  metabolights: { bg: '#e0f2f1', text: '#00695c' },
  cnsa: { bg: '#fff8e1', text: '#f57f17' },
  stomicsdb: { bg: '#eceff1', text: '#37474f' },
  proteomicsdb: { bg: '#fbe9e7', text: '#d84315' },
  pdc: { bg: '#e8eaf6', text: '#283593' },
  cbioportal: { bg: '#fce4ec', text: '#880e4f' },
  integrative_hub: { bg: '#f1f8e9', text: '#33691e' },
};

/** Get the display name for a source key */
export function getSourceDisplayName(key: string): string {
  return SOURCE_DISPLAY_NAMES[key] || key.toUpperCase();
}

/** External page URL for each data source's original entry */
/** Full display names for source badges */
export const SOURCE_FULL_NAMES: Record<string, string> = {
  geo: 'Gene Expression Omnibus',
  gdc: 'Genomic Data Commons',
  sra: 'Sequence Read Archive',
  arrayexpress: 'ArrayExpress',
  cellxgene: 'CELLxGENE',
  mendeley: 'Mendeley Data',
  singlecellportal: 'Single Cell Portal',
  pride: 'PRIDE Archive',
  metabolights: 'MetaboLights',
  cnsa: 'China National Sequence Archive',
  stomicsdb: 'STOmicsDB',
  proteomicsdb: 'ProteomicsDB',
  pdc: 'Proteome Data Commons',
  cbioportal: 'cBioPortal for Cancer Genomics',
};

/** Get the full display name for a source key (for badges) */
export function getSourceFullName(key: string): string {
  return SOURCE_FULL_NAMES[key] || SOURCE_DISPLAY_NAMES[key] || key.toUpperCase();
}

export const SOURCE_URL_PATTERNS: Record<string, string> = {
  geo: 'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc={id}',
  gdc: 'https://portal.gdc.cancer.gov/projects/{id}',
  sra: 'https://www.ncbi.nlm.nih.gov/sra/{id}',
  arrayexpress: 'https://www.ebi.ac.uk/biostudies/arrayexpress/studies/{id}',
  cellxgene: 'https://cellxgene.cziscience.com/collections/{id}',
  mendeley: 'https://data.mendeley.com/datasets/{id}',
  singlecellportal: 'https://singlecell.broadinstitute.org/single_cell/study/{id}',
  pride: 'https://www.ebi.ac.uk/pride/archive/projects/{id}',
  metabolights: 'https://www.ebi.ac.uk/metabolights/{id}',
  cnsa: 'https://ngdc.cncb.ac.cn/search/?q={id}',
  stomicsdb: 'https://db.cngb.org/stomics/{id}',
  proteomicsdb: 'https://www.proteomicsdb.org/proteomicsdb/#projects/{id}',
  pdc: 'https://pdc.cancer.gov/',
  cbioportal: 'https://www.cbioportal.org/',
};

/** Build the external source page URL for a dataset */
export function getSourceUrl(source: string, datasetId: string): string | null {
  const pattern = SOURCE_URL_PATTERNS[source.toLowerCase()];
  if (!pattern) return null;
  return pattern.replace('{id}', datasetId);
}
