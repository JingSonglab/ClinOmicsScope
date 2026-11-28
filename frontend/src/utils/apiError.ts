/** Convert an axios error into a human-readable message, including FastAPI 422
 *  validation-error detail arrays ([{type, loc, msg, input}]). */
export const errDetail = (e: any): string => {
  const d = e?.response?.data?.detail;
  if (Array.isArray(d)) {
    return d.map((x: any) => {
      const loc = Array.isArray(x?.loc) ? x.loc.join('.') : 'request';
      return `${loc}: ${x?.msg ?? ''}`;
    }).join('; ');
  }
  if (typeof d === 'string') return d;
  return e?.message || 'Request failed';
};

/** Common backend messages → plain-language equivalents (substring match). */
const HUMANIZE: [RegExp, string][] = [
  [/genes required/i, 'Please add at least one gene.'],
  [/too many genes/i, 'Too many genes — please remove some and retry.'],
  [/no database for/i, 'No data found for this dataset.'],
  [/no omics groups to analyze/i, 'No analyzable omics data for these genes in this dataset.'],
  [/genes not found or too few values/i, 'Genes not found, or too few measurements in this dataset.'],
  [/no longer available|job.*not found/i, 'The analysis job is no longer available (the server may have restarted) — please submit it again.'],
  [/dataset required/i, 'Please select a dataset.'],
  [/omics required/i, 'Please select an omics layer.'],
  [/clinical.*required|clins.*required/i, 'Please select at least one clinical variable.'],
  [/field required/i, 'A required field is missing.'],
  [/failed to load datasets/i, 'The dataset catalog could not be loaded — check your connection and retry.'],
];

const humanizeBackend = (s: string): string => {
  for (const [re, rep] of HUMANIZE) if (re.test(s)) return rep;
  return s;
};

/** Error message that names the failing operation (source) and the backend
 *  endpoint, with the backend detail translated to plain language. */
export const friendlyError = (e: any, context: string): string => {
  const status = e?.response?.status;
  const url = (e?.config?.url || '').toString().split('?')[0];
  const src = `${context}${url ? ` · ${url}` : ''}`;
  const d = e?.response?.data?.detail;
  let detail: string;
  if (Array.isArray(d)) {
    detail = d.map((x: any) => {
      const loc = Array.isArray(x?.loc) ? x.loc.slice(1).join('.') : 'request';
      return `${loc}: ${x?.msg ?? ''}`;
    }).join('; ');
  } else if (typeof d === 'string') {
    detail = d;
  } else if (status && status >= 500) {
    detail = 'Internal server error — please try again later.';
  } else if (!e?.response) {
    detail = 'Connection failed — check your network and retry.';
  } else if (e?.message) {
    detail = e.message;
  } else {
    detail = 'Request failed.';
  }
  return `${src}: ${humanizeBackend(detail)}`;
};
