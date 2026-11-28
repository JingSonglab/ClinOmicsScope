/**
 * Site-level constants.
 *
 * The site is mounted under /clinomicscope/ on the shared host, so every asset
 * URL goes through `asset()` instead of hard-coding the prefix. MetaDataScope
 * keeps the corpus pages (recommendation, dataset/sample browsing) and is
 * linked as a sibling site, not duplicated here.
 */

/** SPA basename, without a trailing slash ('' when served from the root). */
export const SITE_BASE = import.meta.env.BASE_URL.replace(/\/$/, '');

/** Absolute URL for a file under public/. */
export const asset = (path: string): string =>
  `${SITE_BASE}/${path.replace(/^\//, '')}`;

/** Canonical in-app route prefix. */
export const ANALYSIS_PATH = '/analysis';
export const DOCS_ANALYSIS_PATH = '/docs/analysis';

/** The corpus site this one is paired with. */
export const CORPUS_SITE_PATH = '/metadatascope';
