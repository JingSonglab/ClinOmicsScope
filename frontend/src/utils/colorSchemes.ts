/** Shared colour palettes for every analysis chart (Network + Bubble / Boxplot /
 *  Survival / Profile / Forest / Sankey / Heatmap / Association / ROC).
 *  Each scheme is a flat palette; semantic roles pick colours in a fixed order
 *  and wrap around when the palette is shorter than the number of roles.
 *  `Default` keeps each chart's original semantic colours. */

export const COLOR_SCHEMES: Record<string, string[]> = {
  Default: [],
  '#1': ['#F27873', '#80C5A2', '#7DD2F6', '#FFD373', '#5F5F5E', '#B384BA', '#008A45', '#468BCA', '#D9C2DD'],
  '#2': ['#78a236', '#ee502c', '#f3878d', '#c87323', '#611912', '#c6519f', '#716db2', '#30499c', '#65c8cc', '#fad031'],
  '#3': ['#b3ffff', '#ffd8d9', '#fff2a2', '#95edf7', '#d9ffd8', '#fea8ff', '#fcffa1', '#03fd03', '#fe7f83', '#ffbf41'],
  '#4': ['#31123a', '#4454c4', '#4491fe', '#20c7e0', '#28efa3', '#7eff55', '#c1f235', '#f1ca39', '#fd922a', '#eb4f0e', '#be2002', '#790403'],
  '#5': ['#e41a1c', '#ff7f00', '#ffff33', '#4daf4a', '#bebada', '#377eb8', '#984ea3', '#80b1d3', '#bc80bd', '#f781bf', '#8dd3c7', '#ccebc5'],
  '#6': ['#d5695d', '#f5b041', '#f6da65', '#52be80', '#91dfd0', '#5dade2', '#a469bd', '#8a7067', '#ffbca7', '#484f98', '#ffff85'],
  '#7': ['#f69021', '#9c4499', '#682c90', '#c713be', '#ed3024', '#00e300', '#9dcb3b', '#ffec00', '#348071', '#0079b8', '#00adee', '#7bcfe1'],
  '#8': ['#176cdb', '#d62728', '#ff7f0e', '#508eda', '#7b42cd', '#d68789', '#74e44b', '#66458d', '#deb34c'],
  '#9': ['#5e4fa2', '#3287bd', '#65c2a5', '#abdca4', '#e6f598', '#ffffbf', '#fedf8c', '#fdae61', '#f56d43', '#d53e4f', '#9f0042'],
  '#10': ['#1b5ba4', '#e95217', '#f7ab56', '#269c39', '#8dc151', '#da000e', '#d0498a', '#d3d6e8', '#ed6b89', '#69348d', '#cfb0d3', '#8d180c'],
  '#11': ['#841f61', '#d357a0', '#f6bfd8', '#6c65ad', '#d2d0e8', '#acdfea', '#00b0b1', '#057996', '#7e2e91', '#16ab4b', '#f9a232', '#ee3332'],
  '#12': ['#e76e50', '#e18d64', '#e6b471', '#e4c57b', '#bcbc80', '#a5b47e', '#a5b47e', '#92af81', '#70a68b', '#4d9a8e', '#3a6f6f', '#334a55'],
  '#13': ['#000004', '#120d32', '#331068', '#5a167e', '#7d2482', '#a3307e', '#c83e73', '#e95562', '#f97c5d', '#fea873', '#fed395', '#fcfdbf'],
  '#14': ['#0052a2', '#eb7400', '#006b3f', '#c70008', '#805190', '#8e5640', '#d6779f', '#b9b453', '#0090c1', '#b2c0e0', '#ffbb74'],
  '#15': ['#362848', '#3e2d6d', '#3f4d7c', '#466a80', '#508380', '#609b79', '#7cae65', '#a6c050', '#e1d44e'],
  '#16': ['#543005', '#8c510a', '#bf812d', '#dfc27d', '#f6e8c3', '#f5f5f5', '#c7eae5', '#80cdc1', '#35978f', '#01665e', '#003c30'],
  '#17': ['#053061', '#2166ac', '#4393c3', '#92c5de', '#d1e5f0', '#f7f7f7', '#fddbc7', '#f4a582', '#d6604d', '#b2182b', '#67001f'],
};

/** The palettes offered in the per-chart colour picker (colour-blind friendly:
 *  ColorBrewer Set1/Paired-like #5/#11, Viridis-like #4/#13, Okabe-Ito-like #7,
 *  plus a few diverging sequential ramps). Default = original semantic colours. */
export const PICKER_SCHEMES = ['Default', '#1', '#2', '#4', '#5', '#7', '#8', '#11', '#13', '#16', '#17'];

/** Colour of a palette at a semantic role index; falls back to `def` when the
 *  Default scheme is active or the palette is empty. */
export const schemeColor = (scheme: string | undefined, roleIdx: number, def: string): string => {
  const pal = scheme ? COLOR_SCHEMES[scheme] : undefined;
  if (!pal || !pal.length) return def;
  return pal[roleIdx % pal.length];
};

/** 3-colour ramp (low→high) for continuous scales (heatmaps, visualMap). */
export const schemeRamp = (scheme: string | undefined, defs: [string, string, string]): [string, string, string] => {
  const pal = scheme ? COLOR_SCHEMES[scheme] : undefined;
  if (!pal || !pal.length) return defs;
  return [pal[0], pal[Math.floor(pal.length / 2)], pal[pal.length - 1]];
};
