/**
 * SpatialTab.tsx -- slide-level spatial transcriptomics analysis for
 * Integrative_hub datasets (ccRCC_spatial). Shown as an extra tab inside the
 * analysis result card; datasets without slide structure get an explanation.
 *
 * Layout:
 *   - slide picker (one slide at a time, 4 plots stay in sync)
 *   - 2x2 square spatial plots: cell type / tumor–stroma interface / single
 *     gene / module signature (only the plots with data are drawn) — axis-free,
 *     spots scaled to fill the canvas, coloured by the shared palette
 *   - two statistics sections below the plots:
 *       2.1 sample-level cell composition vs clinical (scatter + OLS + 95% CI
 *           + Spearman rho/p). Cell types come from major_cell_type (covers
 *           every slide) or deconvolution fractions (subset) — the dropdown
 *           groups both and labels the slide coverage.
 *       2.2 per-sample two-cell-type composition correlation (scatter,
 *           coloured by a clinical variable, overall Spearman rho + fit)
 */
import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Select, Input, Tag, Button, Space, Typography, Alert, Spin, Empty,
  Row, Col, Divider, Card, message, Tooltip, Radio,
} from 'antd';
import { QuestionCircleOutlined, DownloadOutlined, BulbOutlined } from '@ant-design/icons';
import ReactECharts from 'echarts-for-react';
import * as echarts from 'echarts';
import { schemeColor, schemeRamp } from '../../utils/colorSchemes';
import { wrapWords } from '../../utils/analysisDisplay';
import {
  fetchSpatialSlides, fetchSpatialSlide, fetchSpatialModule, fetchSpatialBoundary, fetchSpatialLr, fetchSpatialMoran,
  fetchSpatialLrHeatmap, fetchSpatialLrClin,
  fetchSpatialComposition, fetchSpatialPairwise,
  SpatialSlide, SpatialSlideData, SpatialComposition, SpatialPairwise, SpatialLrPair, MoranGene,
  SpatialLrHeatmapPair, LrClinPair, SpatialCapabilities,
  searchAnalysisGenes,
} from '../../api';

const { Text, Title } = Typography;

// legacy ccRCC deconvolution cell-type fraction columns (cell_frac). The hub
// now hosts ten spatial datasets, each with its own cell_frac schema (different
// column sets, some without cell_frac at all); the real per-dataset column
// order comes from the /samples response and lands in the `fracCols` state.
// This constant only seeds the initial state before the slide list loads.
const FALLBACK_FRAC_COLS = ['B.cells', 'Endothelial.cells', 'Epithelial.cells', 'Fibroblasts',
  'Malignant', 'Mast.cells', 'Myeloid', 'Plasma.cells', 'SEM1_tumor_cells', 'TNK.cells'];
// human-readable names for frac columns, matching the backend's frac_display
// (also what major_cell_type was backfilled with on the annotation-less slides).
// Unknown names (CRC / escc / headneck / stomach columns) pass through as-is.
const FRAC_DISPLAY: Record<string, string> = {
  'B.cells': 'B cell', 'Endothelial.cells': 'Endothelial', 'Epithelial.cells': 'Epithelial',
  'Fibroblasts': 'Fibroblast', 'Myeloid': 'Myeloid', 'Plasma.cells': 'Plasma cell',
  'TNK.cells': 'T/NK cell', 'Mast.cells': 'Mast cell', 'Malignant': 'Malignant',
  'SEM1_tumor_cells': 'SEM1 tumor',
};

/** Cell-type proportion slices for one spot: only categories above 5% are
 *  kept individually, the rest merge into 'Other (<5%)'. Colours are the
 *  same fracCols-indexed palette used by the scatter (and its legend). */
const fracSlices = (fr: number[], fracCols: string[], scheme?: string): { pct: number; color: string; name: string }[] => {
  const data: { pct: number; color: string; name: string }[] = [];
  let other = 0;
  fr.forEach((v, i) => {
    const pct = Number(v) * 100;
    if (pct <= 5) { other += pct; return; }
    const col = fracCols[i] || '';
    data.push({
      pct: Math.round(pct * 10) / 10,
      color: schemeColor(scheme, i, CT_PALETTE[i % CT_PALETTE.length]),
      name: FRAC_DISPLAY[col] || col,
    });
  });
  if (other > 0) data.push({ pct: Math.round(other * 10) / 10, color: '#9e9e9e', name: 'Other (<5%)' });
  return data;
};

// hard cap for gene sets (signature / L–R / Moran inputs); kept in sync with
// the backend's per-request cost — more genes mean proportionally slower
// module-score / L–R computation
const MAX_SIG_GENES = 50;

// default semantic palette (Okabe-Ito extended) — used when the Default
// scheme is active; any picker scheme overrides it via schemeColor
const CT_PALETTE = ['#E69F00', '#56B4E9', '#009E73', '#F0E442', '#0072B2', '#D55E00',
  '#CC79A7', '#999999', '#661100', '#117733', '#66C2A5', '#FC8D62', '#8DA0CB'];

// continuous expression ramp (low -> high) when the Default scheme is active
const EXPR_RAMP: [string, string, string] = ['#f7fbff', '#9ecae1', '#08306b'];

// clinical variables usable in the 2.1 / 2.2 / 4 pickers. The legacy ccRCC
// whitelist changed into a per-dataset list derived from the slide clinical
// keys (minus bookkeeping identifiers, plus a >=2 distinct-value filter), so
// the pickers only offer columns that actually vary within the dataset.
// Export for reuse by the clinical option helpers.
const CLIN_IDENTIFIERS = new Set([
  'sample_id', 'dataset', 'patient', 'patient_id', 'donor', 'donor_id', 'gsm',
  'gsm_id', 'slide_id', 'n_units', 'n_cells', 'n_cells_after_filtering',
  'n_genes', 'mean_reads', 'mean_genes', 'source_clin', 'technology',
  'sample_prep', 'clinical_history',
]);

/**
 * Clinical columns selectable for a slide cohort: union of the per-slide
 * clinical keys minus bookkeeping identifiers, keeping only columns that can
 * actually be analysed — at least 4 annotated slides, two or more distinct
 * values, and no severely skewed distribution: for categorical columns every
 * group must contain at least 2 slides (a 1-sample group cannot correlate or
 * be compared meaningfully and would mislead); continuous columns just need
 * two distinct values. Returned alphabetically so the option order is stable.
 */
const clinicalColsOf = (slides: SpatialSlide[]): string[] => {
  const counts = new Map<string, Map<string, number>>();
  const nVal = new Map<string, number>();
  for (const s of slides) {
    for (const [k, v] of Object.entries(s.clinical || {})) {
      if (CLIN_IDENTIFIERS.has(k)) continue;
      const sv = String(v ?? '').trim();
      if (!sv) continue;
      if (!counts.has(k)) counts.set(k, new Map());
      counts.get(k)!.set(sv, (counts.get(k)!.get(sv) || 0) + 1);
      nVal.set(k, (nVal.get(k) || 0) + 1);
    }
  }
  const isNumeric = (m: Map<string, number>) =>
    [...m.keys()].every(v => !Number.isNaN(Number(v)));
  return [...counts.entries()]
    .filter(([k, m]) => {
      const n = nVal.get(k) || 0;
      if (n < 4) return false;                    // too few annotated slides
      if (m.size < 2) return false;               // constant column
      if (isNumeric(m)) return true;              // continuous: keep
      return Math.min(...m.values()) >= 2;        // categorical: no singleton group
    })
    .map(([k]) => k)
    .sort();
};

// tumor–stroma interface colours (ccRCC_analysis_src.R): blue = normal,
// orange = boundary, red = tumour
const BOUNDARY_COLORS: Record<string, string> = {
  'Normal cell-dominant': '#1f78b4',
  'Boundary': '#fdbb84',
  'Tumor cell-dominant': '#990000',
};
const BOUNDARY_ORDER = ['Normal cell-dominant', 'Boundary', 'Tumor cell-dominant'];

const ECHARTS_FONT = "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";

/** Spot size scales with the number of spots so small slides stay readable
 *  and huge ones do not turn into a solid blob. */
const spotSize = (n: number) => n <= 3000 ? 5 : n <= 8000 ? 3.6 : n <= 20000 ? 2.6 : 2;

/** Zoom-aware symbol size: while the inside dataZoom is zoomed in the spot
 *  pixel size grows together with the on-screen spacing (× 100/span, with no
 *  absolute cap — the MAX_ZOOM depth cap bounds the growth). Zooming in
 *  therefore behaves like a magnifier: the spots enlarge while the gap
 *  between them keeps the same relative share, instead of a sparse field of
 *  frozen dots with ever-widening empty bands. A small 0.9 factor keeps the
 *  spots slightly smaller than the spacing so zoomed-in dots never merge into
 *  a solid band on horizontally dense slides (e.g. Visium HD). */
const zoomedSpotSize = (base: number, spanPct: number) => {
  const factor = 100 / Math.max(1, spanPct);   // 1 at full extent, 6 at max zoom
  return base * factor * 0.9;
};

// ---- SVG export helpers (offscreen svg-rendered instance) ----
// A 100k+ spot slide rendered as real SVG <circle> nodes would produce a
// multi-MB file and stall the tab, so the export is sampled down while
// keeping the visual density (uniform stride) and rare categories
// (stratified per-cell-type sampling) intact.
const MAX_SVG_POINTS = 20000;

// >=4x zoom (<=25% data window) swaps the scatter dots for per-spot
// composition pies on the cell-type plot
const PIE_ZOOM_PCT = 25;
// hysteresis: pies switch back to dots only once the zoom drops well past the
// entry threshold — without it, wheel-zoom hovering at the 4x boundary would
// flip the series type (scatter <-> custom) on every tick and flicker
const PIE_EXIT_PCT = 38;
// max zoom-in depth: 6x (data window down to ~16.7%); deeper zoom would push
// the spot/px ratios past what the size scaling can follow and make panning
// impractical
const MAX_ZOOM = 6;

const uniformSample = (n: number, cap: number): number[] => {
  const step = Math.max(1, Math.ceil(n / cap));
  const idx: number[] = [];
  for (let i = 0; i < n; i += step) idx.push(i);
  return idx;
};

/** Stratified downsampling for categorical plots: sample each category
 *  proportionally so rare cell types stay visible in the exported SVG.
 *  Returns sorted indices so the export draws in the same z-order as the
 *  on-screen plot. */
const stratifiedSample = (n: number, cap: number, key: (i: number) => string): number[] => {
  const groups = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const k = key(i);
    let arr = groups.get(k);
    if (!arr) { arr = []; groups.set(k, arr); }
    arr.push(i);
  }
  const out: number[] = [];
  for (const arr of groups.values()) {
    const step = Math.max(1, Math.ceil(arr.length * groups.size / cap));
    for (let j = 0; j < arr.length; j += step) out.push(arr[j]);
  }
  out.sort((a, b) => a - b);
  return out;
};

/** Median nearest-neighbour distance over a bounded sample of spots — the
 *  grid/cell spacing in data coordinates. O(m·n) with m chosen so the total
 *  distance count stays ~2M (fast even for 100k-cell slides). */
const gridSpacing = (xs: number[], ys: number[]): number => {
  const n = xs.length;
  if (n < 2) return 1;
  const m = Math.max(40, Math.min(200, Math.floor(2e6 / n)));
  const dists: number[] = [];
  for (let i = 0; i < m; i++) {
    const xi = xs[i], yi = ys[i];
    let best = Infinity;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const dx = xi - xs[j], dy = yi - ys[j];
      const d2 = dx * dx + dy * dy;
      if (d2 < best) best = d2;
    }
    dists.push(Math.sqrt(best));
  }
  dists.sort((a, b) => a - b);
  return dists[Math.floor(dists.length / 2)] || 1;
};

/** Axis-free spatial scatter: spots scaled to fill the canvas (min/max =
 *  data range, no grid/axes), categorical colours or continuous ramp.
 *  The plotting area is square (aspect-ratio 1:1); the legend lives in its
 *  own band under the plot instead of eating into the drawing area.
 *  Mouse-wheel zooms in place (spot pixel size grows with the zoom so spots
 *  keep their size relative to the tissue). Numeric plots filter through
 *  their continuous legend (heatmap-style visualMap): drag the legend
 *  handles to keep only spots inside the range — the current lo/hi are shown
 *  under the plot. */
const SpatialScatter: React.FC<{
  xs: number[]; ys: number[]; values: (string | number)[];
  mode: 'cat' | 'num'; title: string;
  legend?: string[]; labels?: (string | number)[];
  scheme?: string;
  legendColors?: Map<string, string>;   // explicit legend-name -> colour map
                                        // (overrides the labels-based matching)
  frac?: number[][];   // per-spot deconvolution fractions (fracCols order) —
                       // enables the click-to-composition pie once zoomed in
  fracCols?: string[]; // deconvolution column order for this dataset (drives
                       // pie-slice names); defaults to the legacy ccRCC set
}> = ({ xs, ys, values, mode, title, legend, labels, scheme, legendColors, frac, fracCols = FALLBACK_FRAC_COLS }) => {
  // numeric-mode full extent: stable colour scale + legend bounds
  const ext = useMemo(() => {
    if (mode !== 'num' || !values.length) return null;
    // loop instead of Math.min(...arr): spreading 100k+ spots overflows the
    // call stack and crashes the component
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < values.length; i++) {
      const v = Number(values[i]);
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    if (mn === mx) { mn -= 1; mx += 1; }
    return { min: mn, max: mx };
  }, [values, mode]);
  // legend selection window (visualMap range); reset to full extent on data change
  const [vmRange, setVmRange] = useState<[number, number] | undefined>(undefined);
  useEffect(() => {
    if (ext) setVmRange([ext.min, ext.max]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ext?.min, ext?.max]);
  const lo = vmRange ? vmRange[0] : (ext?.min ?? 0);
  const hi = vmRange ? vmRange[1] : (ext?.max ?? 1);
  const chartRef = useRef<any>(null);
  // spot pixel size follows the rendered grid spacing: spots occupy ~80% of
  // the spacing so sparse slides (big pixel gaps) get bigger spots and dense
  // ones stay tidy — the plain count-based spotSize is only a fallback until
  // the container width is measured
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(0);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth));
    ro.observe(el);
    setBoxW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const baseSize = useMemo(() => {
    if (xs.length < 2 || !boxW) return spotSize(xs.length);
    const gap = gridSpacing(xs, ys);
    let xr = 0, yr = 0;
    for (let i = 0; i < xs.length; i++) {
      if (i === 0) { xr = xs[0]; yr = ys[0]; }
      xr = Math.max(xr, xs[i]); yr = Math.max(yr, ys[i]);
    }
    let xn = xr, yn = yr;
    for (let i = 0; i < xs.length; i++) { xn = Math.min(xn, xs[i]); yn = Math.min(yn, ys[i]); }
    const px = gap * boxW / Math.max(xr - xn, yr - yn, 1e-6);
    return Math.max(2, Math.min(14, px * 0.8));
  }, [xs, ys, boxW]);
  const baseSizeRef = useRef(baseSize);
  baseSizeRef.current = baseSize;
  // current symbolSize applied to the chart: follows the zoom (grows while
  // zoomed in) and resets only when the base size changes — keeps the zoomed
  // spot size across option rebuilds (e.g. dragging the visualMap filter),
  // which would otherwise silently shrink the spots back to the unzoomed size
  const symbolSizeRef = useRef(baseSize);
  const prevBaseRef = useRef(baseSize);
  if (prevBaseRef.current !== baseSize) {
    prevBaseRef.current = baseSize;
    symbolSizeRef.current = baseSize;
  }
  // live props mirrored into refs: the stable pie renderer and the datazoom
  // handler read these instead of re-binding closures on every render
  const xsRef = useRef(xs); xsRef.current = xs;
  const ysRef = useRef(ys); ysRef.current = ys;
  const fracRef = useRef(frac); fracRef.current = frac;
  const fracColsRef = useRef(fracCols); fracColsRef.current = fracCols;
  const schemeRef = useRef(scheme); schemeRef.current = scheme;
  const labelsRef = useRef(labels); labelsRef.current = labels;
  // current x/y dataZoom window (percent), tracked for the overview minimap
  type ViewBox = { sx0: number; sx1: number; sy0: number; sy1: number };
  const [viewBox, setViewBox] = useState<ViewBox>({ sx0: 0, sx1: 100, sy0: 0, sy1: 100 });
  const viewBoxRef = useRef(viewBox);
  viewBoxRef.current = viewBox;
  const MINI = 140;                 // overview minimap size (px)
  const dragRef = useRef<{ sx: number; sy: number; vb: ViewBox } | null>(null);
  const isZoomed = viewBox.sx0 > 0.5 || viewBox.sx1 < 99.5 || viewBox.sy0 > 0.5 || viewBox.sy1 < 99.5;
  // label -> colour map for the legend band under categorical plots
  const legendColor = useMemo(() => {
    const m = new Map<string, string>();
    // explicit caller-provided mapping (e.g. deconvolution FRAC_COLS names,
    // whose labels are the raw column names — the spot `labels` are the
    // major-type names and would never match them, leaving grey dots)
    if (legendColors) {
      for (const l of legend || []) {
        const c = legendColors.get(l);
        if (c) m.set(l, c);
      }
      return m;
    }
    if (mode === 'cat' && labels && legend) {
      for (let i = 0; i < labels.length && m.size < legend.length; i++) {
        const k = String(labels[i]);
        if (legend.includes(k) && !m.has(k)) m.set(k, String(values[i]));
      }
    }
    return m;
  }, [labels, values, legend, mode, legendColors]);
  // keep spots at a constant size relative to the tissue while zooming:
  // grow the pixel size with the inside-dataZoom span (capped at 6x), so
  // zooming in does NOT make the spots look smaller. Bound on chart ready
  // (NOT in a useEffect: on mount the chart instance does not exist yet and
  // a [baseSize]-keyed effect never re-runs, leaving the listener unbound).
  const onChartReady = (inst: any) => {
    chartRef.current = inst;
    const onZoom = (p: any) => {
      const batch = p?.batch;
      if (Array.isArray(batch)) {
        const vb = { ...viewBoxRef.current };
        for (const b of batch) {
          if (b.dataZoomId === 'dzx' && b.start != null && b.end != null) { vb.sx0 = b.start; vb.sx1 = b.end; }
          if (b.dataZoomId === 'dzy' && b.start != null && b.end != null) { vb.sy0 = b.start; vb.sy1 = b.end; }
        }
        viewBoxRef.current = vb;
        setViewBox(vb);
      }
      const xb = batch?.find((b: any) => b.dataZoomId === 'dzx');
      const span = xb && xb.end != null && xb.start != null ? xb.end - xb.start : null;
      if (span == null) return;
      symbolSizeRef.current = zoomedSpotSize(baseSizeRef.current, span);
      // composition pies are only implemented for plots that carry the
      // deconvolution fractions (Plot 1); the other spatial plots (interface,
      // single gene, signature) stay plain growing dots at any zoom depth.
      // Requires the dataset to actually HAVE deconvolution data: some
      // datasets have cell_frac columns but not for every slide (e.g. the
      // Liu2022 Slide-seq slides of ccRCC_spatial carry no deconvolution and
      // return an all-empty frac array), which would otherwise turn every
      // spot into a grey pie at >=4x zoom.
      const hasPies = !!fracRef.current?.some(fr => Array.isArray(fr) && fr.length > 0);
      // hysteresis around the entry threshold: enter pie mode at >=4x zoom
      // (span <= 25%), leave it again only once the zoom drops well past the
      // boundary (span > 38%). Without it, wheel-zoom hovering at the 4x
      // edge would toggle the series type (scatter <-> custom) on every
      // tick and cause an obviously flickering plot.
      const pm = hasPies && (pieModeRef.current
        ? span <= PIE_EXIT_PCT
        : span <= PIE_ZOOM_PCT);   // >=4x zoom: dots -> composition pies
      pieModeRef.current = pm;
      setPieMode(pm);
      try {
        if (pm) {
          // push only the visible-subset pie data as a merge update — no full
          // option rebuild on every zoom/pan tick (that was the flicker)
          const vb = viewBoxRef.current;
          const B = boundsRef.current;
          const x0 = B.x0 + (vb.sx0 / 100) * (B.x1 - B.x0);
          const x1 = B.x0 + (vb.sx1 / 100) * (B.x1 - B.x0);
          const y0 = B.y0 + (vb.sy0 / 100) * (B.y1 - B.y0);
          const y1 = B.y0 + (vb.sy1 / 100) * (B.y1 - B.y0);
          const xs = xsRef.current, ys = ysRef.current;
          const visible: number[] = [];
          for (let i = 0; i < xs.length; i++) {
            if (xs[i] >= x0 && xs[i] <= x1 && ys[i] >= y0 && ys[i] <= y1) visible.push(i);
          }
          visibleRef.current = visible;
          const labels = labelsRef.current;
          inst.setOption({
            series: [{
              type: 'custom',
              data: visible.map(i => ({
                value: [xs[i], ys[i]],
                name: labels ? String(labels[i]) : undefined,
              })),
            }],
          });
        } else {
          inst.setOption({ series: [{ symbolSize: symbolSizeRef.current }] });
        }
      } catch { /* never let a chart update break the page */ }
    };
    inst.off('datazoom', onZoom);   // idempotent re-bind
    inst.on('datazoom', onZoom);
  };

  // overview minimap: full-extent mini plot of all spots + draggable window,
  // coloured like the main plot (cell-type colours / expression ramp)
  const miniOption = useMemo(() => {
    const data = mode === 'cat'
      ? xs.map((x, i) => ({ value: [x, ys[i]], itemStyle: { color: String(values[i]) } }))
      : xs.map((x, i) => [x, ys[i], Number(values[i])]);
    const o: any = {
      animation: false,
      grid: { left: 0, right: 0, top: 0, bottom: 0 },
      xAxis: { type: 'value', show: false, min: 'dataMin', max: 'dataMax' },
      yAxis: { type: 'value', show: false, min: 'dataMin', max: 'dataMax' },
      series: [{
        type: 'scatter', data, symbolSize: 1.6,
        silent: true, tooltip: { show: false },
      }],
    };
    if (mode === 'num') {
      o.visualMap = {
        min: ext?.min ?? 0, max: ext?.max ?? 1,
        dimension: 2, seriesIndex: 0, show: false,
        inRange: { color: schemeRamp(scheme, EXPR_RAMP) },
      };
    }
    return o;
  }, [xs, ys, values, mode, ext, scheme]);

  const onFrameDown = (e: React.MouseEvent) => {
    e.preventDefault();
    dragRef.current = { sx: e.clientX, sy: e.clientY, vb: viewBoxRef.current };
    const onMove = (ev: MouseEvent) => {
      const d = dragRef.current;
      const inst = chartRef.current;
      if (!d || !inst) return;
      const dxPct = (ev.clientX - d.sx) / MINI * 100;
      const dyPct = (ev.clientY - d.sy) / MINI * 100;
      const spanX = d.vb.sx1 - d.vb.sx0;
      const spanY = d.vb.sy1 - d.vb.sy0;
      // screen down = data y decreases -> subtract dyPct
      const nx0 = Math.min(100 - spanX, Math.max(0, d.vb.sx0 + dxPct));
      const ny0 = Math.min(100 - spanY, Math.max(0, d.vb.sy0 - dyPct));
      inst.dispatchAction({ type: 'dataZoom', dataZoomId: 'dzx', start: nx0, end: nx0 + spanX });
      inst.dispatchAction({ type: 'dataZoom', dataZoomId: 'dzy', start: ny0, end: ny0 + spanY });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      dragRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // zoomed-in composition pies: at >=4x zoom (<=25% data window, see
  // PIE_ZOOM_PCT / PIE_EXIT_PCT) the plain spots are replaced by solid
  // per-spot pies showing the deconvolution breakdown — same >5% slicing
  // as the old click popup, rendered in place.
  const [pieMode, setPieMode] = useState(false);
  const pieModeRef = useRef(false);
  // FIXED plot extent: the axes are pinned to these numeric bounds (not
  // dataMin/dataMax) so pie mode's visible-subset series push cannot
  // re-collapse the axis range (dataZoom start/end are % of this extent, so
  // the zoom window keeps referring to the full spot set). The same extent
  // drives the onZoom visible-subset mapping below via boundsRef, keeping the
  // subset exactly equal to the data inside the window.
  const bounds = useMemo(() => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < xs.length; i++) {
      if (xs[i] < x0) x0 = xs[i];
      if (xs[i] > x1) x1 = xs[i];
      if (ys[i] < y0) y0 = ys[i];
      if (ys[i] > y1) y1 = ys[i];
    }
    if (!isFinite(x0)) { x0 = 0; x1 = 1; y0 = 0; y1 = 1; }
    // small pad (2% of the span) so edge pies are not clipped; the pad is
    // part of the extent the zoom window and the subset mapping refer to
    const pdx = (x1 - x0) * 0.02, pdy = (y1 - y0) * 0.02;
    return { x0: x0 - pdx, x1: x1 + pdx, y0: y0 - pdy, y1: y1 + pdy };
  }, [xs, ys]);
  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;
  // visible-subset indices, kept in sync by the datazoom handler
  const visibleRef = useRef<number[]>([]);
  // SVG-export index map (pie mode): when the offscreen export instance renders
  // its own data array (full or downsampled), params.dataIndex refers to THAT
  // array, not the on-screen visible subset — map it back to the raw spot index.
  const exportIdxRef = useRef<number[] | null>(null);
  // Stable pie renderer: reads everything through refs, so the datazoom
  // handler can push a fresh visible-subset data array as a merge update
  // without rebuilding the option (rebuilding per tick was the flicker).
  const pieRenderItem = useMemo(() => (params: any, api: any) => {
    const map = exportIdxRef.current;
    const orig = map ? map[params.dataIndex] : visibleRef.current[params.dataIndex];
    const xs = xsRef.current, ys = ysRef.current;
    const [px, py] = api.coord([xs[orig], ys[orig]]);
    const span = Math.max(1, viewBoxRef.current.sx1 - viewBoxRef.current.sx0);
    // Pie radius scales with the zoom like the scatter dots (which are
    // dotDiameter = baseSize x (100/span)), but the pie is the *diameter* of
    // that dot, not its radius — pies enter at 4x zoom with a 20px radius and
    // keep growing with every deeper notch of zoom, keeping the same relative
    // gap the dots have instead of spreading apart.
    const spotR = (baseSizeRef.current * (100 / span)) / 2 - 0.75;
    // safety clamp: radius is capped at the on-screen spacing minus a hair of
    // gap, so adjacent pies may touch and (when the 20px floor wins at 4x zoom
    // on very dense slides) overlap slightly — the floor keeps them readable
    // instead of shrinking to thumbnails; never smaller than 20px.
    const spacingPx = (baseSizeRef.current / 0.8) * (100 / span);
    const R = Math.min(spacingPx - 0.75, Math.max(20, spotR * 2));
    const slices = fracSlices(fracRef.current?.[orig] || [], fracColsRef.current, schemeRef.current);
    if (!slices.length) {
      return { type: 'circle', shape: { cx: px, cy: py, r: R }, style: { fill: '#ccc' } };
    }
    const children: any[] = [];
    let a0 = -Math.PI / 2;   // zrender sector: radians, 0 = 3 o'clock, clockwise
    const total = slices.reduce((s, x) => s + x.pct, 0) || 1;
    for (const s of slices) {
      const a1 = a0 + (s.pct / total) * Math.PI * 2;
      children.push({
        type: 'sector',
        shape: { cx: px, cy: py, r: R, r0: 0, startAngle: a0, endAngle: a1 },
        style: { fill: s.color, stroke: '#fff', lineWidth: 0.5 },
      });
      a0 = a1;
    }
    return { type: 'group', children };
  }, []);

  const option = useMemo(() => {
    const data: any[] = [];
    for (let i = 0; i < xs.length; i++) {
      data.push(mode === 'cat'
        ? {
            value: [xs[i], ys[i], values[i]],
            // per-point name lets the legend match the cell type / class
            name: labels ? String(labels[i]) : undefined,
            itemStyle: { color: values[i] as string },
          }
        : { value: [xs[i], ys[i], values[i] as number] });
    }
    const min = ext?.min ?? 0, max = ext?.max ?? 1;
    const o: any = {
      animation: false,
      grid: { left: 2, right: 2, top: 2, bottom: 2 },
      tooltip: pieMode ? {
        // custom-series data indices map to the visible subset, so the
        // scatter formatter below would mislabel spots — keep it off
        show: false,
      } : {
        trigger: 'item', confine: true,
        formatter: (p: any) => {
          const name = labels ? ` · ${labels[p.dataIndex]}` : '';
          const val = mode === 'cat' ? '' : `<br/>value = ${Number(p.value[2]).toFixed(3)}`;
          return `<b>${title}</b>${name}` + (mode === 'cat' ? '' : val);
        },
      },
      // axis-free: hide all axes/grid. The extent is FIXED to the full spot
      // set (bounds memo above): a dataMin/dataMax axis re-derives its range
      // from whatever series data is present, so pie mode's visible-subset
      // push would collapse the plotting area and re-apply the zoom window
      // against the shrunken extent (sudden ~5x zoom + compounding drift).
      xAxis: { type: 'value', show: false, min: bounds.x0, max: bounds.x1 },
      yAxis: { type: 'value', show: false, min: bounds.y0, max: bounds.y1 },
      // Two INDEPENDENT inside dataZooms (one per axis) — a single dataZoom
      // bound to both axes computes the wheel-zoom range from the first axis
      // only, so the y zoom is centred on the data middle instead of the
      // cursor and the plot looks stretched horizontally. With one dataZoom
      // per axis, each zooms around the cursor's projection on its own axis,
      // giving a uniform zoom-in/out on all four sides.
      // minSpan caps the zoom-in depth at MAX_ZOOM (6x, ~16.7% data window):
      // beyond that the spot size / panning trade-off degrades rapidly.
      dataZoom: [
        { type: 'inside', id: 'dzx', xAxisIndex: [0], zoomOnMouseWheel: true, moveOnMouseMove: true, minSpan: 100 / MAX_ZOOM },
        { type: 'inside', id: 'dzy', yAxisIndex: [0], zoomOnMouseWheel: true, moveOnMouseMove: true, minSpan: 100 / MAX_ZOOM },
      ],
      series: pieMode ? [{
        type: 'custom',
        // data is pushed incrementally by the datazoom handler (visible
        // subset only) — leaving it out here keeps the merge from replacing
        // it on every render
        renderItem: pieRenderItem,
        // solid pies replace the dots — no hover scaling on a multi-slice mark
        emphasis: { disabled: true },
      }] : [{
        type: 'scatter', data,
        symbolSize: symbolSizeRef.current,
        emphasis: { scale: 1.8 },
      }],
    };
    if (mode === 'num') {
      o.visualMap = {
        min, max,
        dimension: 2, seriesIndex: 0, orient: 'vertical', right: 8, bottom: 8,
        itemWidth: 12, itemHeight: 70, precision: 2,
        // heatmap-style filtering: drag the legend handles to keep only the
        // spots inside the selected range (filterMode defaults to 'filter')
        calculable: true, range: vmRange,
        // large grab target + clear hover feedback so the handles are easy
        // to catch and visibly thicken while dragging
        handleSize: 18,
        handleStyle: { color: '#fff', borderColor: '#8c8fa3', borderWidth: 2 },
        emphasis: { handleStyle: { borderColor: '#1677ff', borderWidth: 3 } },
        textStyle: { fontSize: 9 },
        inRange: { color: schemeRamp(scheme, EXPR_RAMP) },
      };
    }
    return o;
  }, [xs, ys, values, mode, title, legend, labels, scheme, lo, hi, vmRange, ext, baseSize, pieMode]);

  const fileName = `spatial-${title.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}`;
  // SVG export: the main chart is canvas-rendered (100k+ spots), so an
  // offscreen svg-rendered instance is built on demand — sampled down when
  // huge, reproducing the current zoom window (same view as the PNG export).
  const buildSvgExportOption = () => {
    const src = chartRef.current;
    if (!src) return null;
    const n = xs.length;
    const keep = n > MAX_SVG_POINTS
      ? (mode === 'cat' && labels
          ? stratifiedSample(n, MAX_SVG_POINTS, i => String(labels[i]))
          : uniformSample(n, MAX_SVG_POINTS))
      : null;
    const data: any[] = [];
    const pushPoint = (i: number) => {
      data.push(mode === 'cat'
        ? {
            value: [xs[i], ys[i], values[i]],
            name: labels ? String(labels[i]) : undefined,
            itemStyle: { color: String(values[i]) },
          }
        : { value: [xs[i], ys[i], values[i]] });
    };
    if (pieMode) {
      // Pie mode renders the on-screen visible subset through pieRenderItem,
      // whose params.dataIndex maps into visibleRef — the export array must be
      // the same subset (falling back to every spot when no zoom happened yet),
      // or every pie lands at a wrong/NaN position.
      const vis = visibleRef.current;
      const idx = vis.length ? vis : Array.from({ length: n }, (_, i) => i);
      exportIdxRef.current = idx;
      for (const i of idx) pushPoint(i);
    } else if (keep) { for (const i of keep) pushPoint(i); }
    else { for (let i = 0; i < n; i++) pushPoint(i); }
    // carry the on-screen zoom window over to the offscreen instance
    const vb = viewBoxRef.current;
    const dzx = { ...option.dataZoom[0], start: vb.sx0, end: vb.sx1 };
    const dzy = { ...option.dataZoom[1], start: vb.sy0, end: vb.sy1 };
    return {
      ...option,
      dataZoom: [dzx, dzy],
      series: [{ ...option.series[0], data, symbolSize: symbolSizeRef.current }],
    };
  };
  const doExportSvg = () => {
    const src = chartRef.current;
    if (!src) return;
    try {
      const opt = buildSvgExportOption();
      if (!opt) return;
      const w = Math.max(400, Math.round(src.getWidth() || 800));
      const h = Math.max(400, Math.round(src.getHeight() || 800));
      const div = document.createElement('div');
      div.style.cssText = `position:absolute;left:-99999px;top:0;width:${w}px;height:${h}px;`;
      document.body.appendChild(div);
      let inst: any = null;
      try {
        inst = echarts.init(div, null, { renderer: 'svg' });
        inst.setOption(opt, { notMerge: true });
        const url = inst.getDataURL({ type: 'svg', backgroundColor: '#ffffff' });
        const a = document.createElement('a');
        a.href = url;
        a.download = `${fileName}.svg`;
        a.click();
      } finally {
        if (inst) inst.dispose();
        div.remove();
      }
    } catch {
      message.error('SVG export failed — this plot is very large, please use PNG instead');
    } finally {
      exportIdxRef.current = null;
    }
  };

  return (
    <div style={{ position: 'relative' }}>
      <ChartTools getChart={() => chartRef.current}
        fileName={fileName}
        onExportSvg={doExportSvg} />
      {/* square plotting area — the canvas is driven by its width */}
      <div ref={boxRef} style={{ width: '100%', aspectRatio: '1 / 1' }}>
        <ReactECharts option={option} style={{ width: '100%', height: '100%' }}
          onChartReady={onChartReady}
          onEvents={mode === 'num' ? {
            // continuous visualMap drags dispatch selectDataRange → the
            // dataRangeSelected event (selectchanged only fires on series
            // select/unselect actions and never carries the [lo, hi] range)
            dataRangeSelected: (p: any) => {
              const sel = p?.selected;
              if (!Array.isArray(sel) || sel.length < 2) return;
              const l = Math.round(sel[0] * 5) / 5;   // snap to 0.2 steps
              const h = Math.round(sel[1] * 5) / 5;
              if (l < h) setVmRange([l, h]);
            },
          } : undefined}
          opts={{ locale: 'EN' }} />
      </div>
      {/* overview minimap (top-left) while zoomed: full extent + grey window */}
      {isZoomed && (
        <div style={{ position: 'absolute', top: 6, left: 6, width: MINI, height: MINI, background: '#fff', borderRadius: 4, boxShadow: '0 2px 10px rgba(0,0,0,0.18)', border: '1px solid #e6e6e6', overflow: 'hidden', zIndex: 6 }}>
          <ReactECharts option={miniOption} style={{ width: '100%', height: '100%' }} notMerge opts={{ locale: 'EN' }} />
          <div style={{
            position: 'absolute',
            left: `${viewBox.sx0}%`,
            top: `${100 - viewBox.sy1}%`,
            width: `${viewBox.sx1 - viewBox.sx0}%`,
            height: `${viewBox.sy1 - viewBox.sy0}%`,
            border: '3px solid #666',
            boxSizing: 'border-box',
            cursor: 'move',
            touchAction: 'none',
          }} onMouseDown={onFrameDown} />
        </div>
      )}
      {/* legend band under the plot (categorical) */}
      {mode === 'cat' && legend && legend.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 12px', marginTop: 8, justifyContent: 'center' }}>
          {legend.map(l => (
            <span key={l} style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4, lineHeight: '16px' }}>
              <span style={{ width: 10, height: 10, borderRadius: '50%', background: legendColor.get(l) || '#ddd', display: 'inline-block', flexShrink: 0 }} />
              {l}
            </span>
          ))}
        </div>
      )}
      {mode === 'num' && ext && (
        <div style={{ textAlign: 'right', fontSize: 11, color: '#8c8fa3', marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
          {lo.toFixed(2)} – {hi.toFixed(2)}
        </div>
      )}
    </div>
  );
};

/** Inline question-mark tooltip (same pattern as AnalysisPage.HelpTip). */
const HelpTip: React.FC<{ text: string }> = ({ text }) => (
  <Tooltip overlayStyle={{ maxWidth: 480 }} title={text}>
    <QuestionCircleOutlined style={{ fontSize: 12, color: '#8c8fa3', cursor: 'help', marginLeft: 4 }} />
  </Tooltip>
);

/** Biological-interpretation note under a chart, visually distinct from the
 *  method question mark (bulb icon, soft amber panel). */
export const BioNote: React.FC<{ text: string }> = ({ text }) => (
  <div style={{
    display: 'flex', gap: 6, marginTop: 6,
    fontSize: 11.5, color: '#5c4400', lineHeight: 1.5,
    background: '#fffbe6', border: '1px solid #ffe58f', borderRadius: 6,
    padding: '5px 9px',
  }}>
    <BulbOutlined style={{ flexShrink: 0, marginTop: 2, color: '#d48806' }} />
    <span>{text}</span>
  </div>
);

/** Per-chart export toolbar: PNG / SVG buttons pinned to the chart's top-right
 *  corner, translucent so they never hide the plot (full opacity on hover). */
export const ChartTools: React.FC<{
  getChart: () => any;
  fileName: string;
  style?: React.CSSProperties;
  exportSvg?: boolean;   // false hides the SVG button entirely
  onExportSvg?: () => void;   // custom SVG export (e.g. offscreen svg-rendered
                              // instance) — used when the chart itself is
                              // canvas-rendered and can't produce SVG directly
}> = ({ getChart, fileName, style, exportSvg = true, onExportSvg }) => {
  const [err, setErr] = useState('');
  const doExport = (fmt: 'png' | 'svg') => {
    setErr('');
    try {
      if (fmt === 'svg' && onExportSvg) { onExportSvg(); return; }
      const inst = getChart();
      if (!inst) { setErr('Chart not ready'); return; }
      const url = inst.getDataURL({
        type: fmt, pixelRatio: 2, backgroundColor: '#ffffff',
      });
      const a = document.createElement('a');
      a.href = url;
      a.download = `${fileName}.${fmt}`;
      a.click();
    } catch {
      setErr('SVG export needs the SVG renderer — this large spatial plot exports PNG only');
    }
  };
  return (
    <div
      style={{
        position: 'absolute', top: 6, right: 6, zIndex: 8,
        display: 'flex', gap: 4, alignItems: 'center',
        opacity: 0.4, transition: 'opacity 0.2s ease', ...style,
      }}
      onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; }}
      onMouseLeave={(e) => { e.currentTarget.style.opacity = '0.4'; }}
    >
      <Button size="small" icon={<DownloadOutlined />} onClick={() => doExport('png')}>PNG</Button>
      {exportSvg && <Button size="small" icon={<DownloadOutlined />} onClick={() => doExport('svg')}>SVG</Button>}
      {err && <Text type="warning" style={{ fontSize: 11, background: '#fff', padding: '0 4px', borderRadius: 3 }}>{err}</Text>}
    </div>
  );
};

const NonSpatial: React.FC<{ dataset: string }> = ({ dataset }) => (
  <div style={{ padding: '12px 4px' }}>
    <Alert
      type="info" showIcon
      message="This dataset has no spatial (slide-level) transcriptomics data"
      description={
        <span>
          <Text code>{dataset}</Text> is a bulk / single-cell dataset — spatial analysis needs slide
          structure: spot coordinates, cell-type deconvolution and spot-level expression.
          Only Integrative Hub spatial datasets (e.g. <Text code>ccRCC_spatial</Text>) support this tab.
        </span>
      }
    />
  </div>
);

export const SpatialTab: React.FC<{ dataset: string; scheme?: string; genes?: string[] }> =
  ({ dataset, scheme, genes: genesProp = [] }) => {
  const [status, setStatus] = useState<'loading' | 'ready' | 'nonspatial' | 'error'>('loading');
  const [err, setErr] = useState('');
  const [slides, setSlides] = useState<SpatialSlide[]>([]);
  const [fracCols, setFracCols] = useState<string[]>(FALLBACK_FRAC_COLS);
  const [caps, setCaps] = useState<SpatialCapabilities>({ deconv: false, adjacency: true, umap: true });
  const [clinCols, setClinCols] = useState<string[]>([]);
  const [majorTypes, setMajorTypes] = useState<string[]>([]);
  const [rawTypes, setRawTypes] = useState<string[]>([]);
  const [deconvSlides, setDeconvSlides] = useState(0);
  const [sample, setSample] = useState('');
  const [slideData, setSlideData] = useState<SpatialSlideData | null>(null);
  const [loadingSlide, setLoadingSlide] = useState(false);
  const [boundary, setBoundary] = useState<string[]>([]);
  const [bdyThr, setBdyThr] = useState(0.4);
  const [bdyMode, setBdyMode] = useState<'frac' | 'major'>('frac');

  // plot configs — the single-gene plot defaults to the first user-selected
  // gene and the signature plot to the full user gene set (any size ≥1,
  // capped at 50); both follow the parent's gene list whenever a new
  // analysis is submitted
  const [typeMode, setTypeMode] = useState<'major' | 'frac' | 'raw'>('major');
  const [gene, setGene] = useState(genesProp[0] ?? '');
  const [sigGenes, setSigGenes] = useState<string[]>(
    genesProp.length ? genesProp.slice(0, MAX_SIG_GENES) : []);
  const [sigScore, setSigScore] = useState<number[] | null>(null);

  const geneKey = genesProp.join('|');
  useEffect(() => {
    setGene(genesProp[0] ?? '');
    setSigGenes(genesProp.length ? genesProp.slice(0, MAX_SIG_GENES) : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geneKey]);

  // 2.1 / 2.2 configs (TME cell types, tumour excluded)
  const [compCt, setCompCt] = useState('Myeloid');
  const [compClin, setCompClin] = useState('icb_status');
  const [pwA, setPwA] = useState('Myeloid');
  const [pwB, setPwB] = useState('TNK.cells');
  const [pwGroup, setPwGroup] = useState('tissue_type');

  // cell–cell communication (L–R)
  const [lrGenes, setLrGenes] = useState<string[]>(['SPP1', 'VEGFA', 'MIF', 'CXCL12']);
  const [lrPairs, setLrPairs] = useState<SpatialLrPair[]>([]);
  const [lrLoading, setLrLoading] = useState(false);
  const [lrErr, setLrErr] = useState('');
  const [lrView, setLrView] = useState<'sender' | 'heatmap'>('sender');
  const [hmPairs, setHmPairs] = useState<SpatialLrHeatmapPair[]>([]);
  const [hmSel, setHmSel] = useState<string>('');
  const [hmLoading, setHmLoading] = useState(false);
  const [hmErr, setHmErr] = useState('');

  // L–R by clinical group (across slides)
  const [lrClinVar, setLrClinVar] = useState('icb_status');
  const [lrClinGenes, setLrClinGenes] = useState<string[]>(['SPP1', 'VEGFA', 'MIF', 'CXCL12']);
  const [lrClinPairs, setLrClinPairs] = useState<LrClinPair[]>([]);
  const [lrClinLevels, setLrClinLevels] = useState<string[]>([]);
  const [lrClinLoading, setLrClinLoading] = useState(false);

  // spatial autocorrelation (Moran's I)
  const [moranGenes, setMoranGenes] = useState<string[]>(['VHL', 'TP53', 'ACTB', 'CD8A']);
  const [moran, setMoran] = useState<MoranGene[]>([]);
  const [moranLoading, setMoranLoading] = useState(false);

  // ── load slide list once per dataset ──
  useEffect(() => {
    let stale = false;
    setStatus('loading');
    setSample(''); setSlideData(null);
    fetchSpatialSlides(dataset)
      .then(r => {
        if (stale) return;
        if (r.slides.length === 0) { setStatus('nonspatial'); return; }
        setSlides(r.slides);
        setMajorTypes(r.major_types || []);
        setRawTypes(r.raw_types || []);
        setDeconvSlides(r.deconv_slides || 0);
        // per-dataset deconvolution columns / module capabilities / clinical
        // options — the numeric/group pickers below derive from these
        const fc = r.frac_cols || [];
        setFracCols(fc);
        setCaps(r.caps || { deconv: false, adjacency: false, umap: false });
        const cc = clinicalColsOf(r.slides);
        setClinCols(cc);
        // dataset has no deconvolution fractions: stay on the major-type
        // colour plot (the frac scatter would be flat / the pie empty)
        if (!fc.length) setTypeMode('major');
        // 2.1 default cell type: prefer a major type, fall back to the first
        // deconvolution column when the dataset has no annotation axis
        if (r.major_types?.length && !r.major_types.includes(compCt)) {
          setCompCt(r.major_types[0]);
        }
        if (fc.length) {
          const a = fc.includes(pwA) ? pwA : fc[0];
          const b = fc.find(c => c !== a) || fc[0];
          if (a !== pwA) setPwA(a);
          if (b !== pwB) setPwB(b);
        } else {
          if (pwA) setPwA('');
          if (pwB) setPwB('');
        }
        // clinical pickers: keep the previous choice when it is still valid
        // for this dataset, otherwise snap to the first available column
        if (cc.length) {
          if (!cc.includes(compClin)) setCompClin(cc[0]);
          if (!cc.includes(pwGroup)) setPwGroup(cc[0]);
          if (!cc.includes(lrClinVar)) setLrClinVar(cc[0]);
        }
        setSample(r.slides[0].sample_id);
        setStatus('ready');
      })
      .catch(e => {
        if (stale) return;
        if (e?.response?.status === 404) setStatus('nonspatial');
        else { setStatus('error'); setErr(String(e?.message || e)); }
      });
    return () => { stale = true; };
  }, [dataset]);

  // clear all per-slide results whenever the slide changes (NOT on gene edits),
  // so the plots never show the previous slide's data under the new name
  const prevSample = useRef(sample);
  useEffect(() => {
    if (prevSample.current !== sample) {
      prevSample.current = sample;
      setSlideData(null); setBoundary([]); setSigScore(null);
      setLrPairs([]); setMoran([]); setHmPairs([]); setLrErr('');
    }
  }, [sample]);

  // ── load slide data (coords + types + frac + single-gene expression) ──
  // NOTE: the slide request only carries the single-gene expr; the signature
  // score is fetched independently below, so editing the gene set must NOT
  // re-download the whole slide (that previously blanked the signature plot).
  const needGenes = useMemo(() => (gene ? [gene] : []), [gene]);

  useEffect(() => {
    if (!sample || status !== 'ready') return;
    let stale = false;
    setLoadingSlide(true);
    fetchSpatialSlide(dataset, sample, needGenes.length ? needGenes : undefined)
      .then(r => { if (!stale) setSlideData(r); })
      .catch(() => { if (!stale) message.error('Failed to load slide data'); })
      .finally(() => { if (!stale) setLoadingSlide(false); });
    return () => { stale = true; };
  }, [dataset, sample, status, needGenes.join('|')]);
  // after a slide loads, drop a colour mode that this slide cannot serve
  // (e.g. Deconvolution on a high-resolution slide without cell_frac, or
  // Cell type (raw) on a Visium slide whose raw annotation is empty)
  useEffect(() => {
    if (!slideData) return;
    const hasFrac = (slideData.frac || []).some(f => Array.isArray(f) && f.length > 0);
    const hasRaw = (slideData.raw || []).some(v => v && v.trim());
    setTypeMode(prev =>
      (prev === 'frac' && !hasFrac) || (prev === 'raw' && !hasRaw) ? 'major' : prev);
  }, [slideData]);



  // ── tumor–stroma interface (boundary) labels, aligned with slide xs ──
  useEffect(() => {
    if (!sample || status !== 'ready') return;
    let stale = false;
    fetchSpatialBoundary(dataset, sample, bdyThr)
      .then(r => { if (!stale) { setBoundary(r.labels || []); setBdyMode(r.mode === 'major' ? 'major' : 'frac'); } })
      .catch(() => { if (!stale) setBoundary([]); });
    return () => { stale = true; };
  }, [dataset, sample, status, bdyThr]);

  // ── module score for the signature plot (any gene set, 1..50 genes) ──
  useEffect(() => {
    if (!sample || sigGenes.length === 0) return;
    let stale = false;
    setSigScore(null);
    fetchSpatialModule(dataset, sample, sigGenes)
      // an empty score array means nothing was measurable on this slide (gene
      // absent, or its expression only covers other slides of the dataset) —
      // keep null so the panel shows its empty state instead of a flat zero map
      .then(r => { if (!stale) setSigScore(r.scores && r.scores.length ? r.scores : null); })
      .catch(() => { if (!stale) setSigScore(null); });
    return () => { stale = true; };
  }, [dataset, sample, sigGenes.join('|')]);

  // ── cell–cell communication (L–R) scores for the current slide ──
  useEffect(() => {
    if (!sample || status !== 'ready' || lrGenes.length === 0 || !caps.adjacency) return;
    let stale = false;
    setLrLoading(true); setLrErr('');
    fetchSpatialLr(dataset, sample, lrGenes, 20)
      .then(r => { if (!stale) setLrPairs(r.pairs || []); })
      .catch(() => { if (!stale) { setLrPairs([]); setLrErr('L–R computation failed'); } })
      .finally(() => { if (!stale) setLrLoading(false); });
    return () => { stale = true; };
  }, [dataset, sample, status, lrGenes.join('|'), caps.adjacency]);

  // ── Moran's I (spatial autocorrelation) for the current slide ──
  useEffect(() => {
    if (!sample || status !== 'ready' || moranGenes.length === 0 || !caps.adjacency) return;
    let stale = false;
    setMoranLoading(true);
    fetchSpatialMoran(dataset, sample, moranGenes)
      .then(r => { if (!stale) setMoran(r.moran || []); })
      .catch(() => { if (!stale) setMoran([]); })
      .finally(() => { if (!stale) setMoranLoading(false); });
    return () => { stale = true; };
  }, [dataset, sample, status, moranGenes.join('|'), caps.adjacency]);

  // ── L–R type-pair heatmap (only when the heatmap view is active) ──
  useEffect(() => {
    if (!sample || status !== 'ready' || lrGenes.length === 0 || lrView !== 'heatmap' || !caps.adjacency) return;
    let stale = false;
    setHmLoading(true);
    fetchSpatialLrHeatmap(dataset, sample, lrGenes, 10)
      .then(r => { if (!stale) {
        setHmPairs(r.pairs || []); setHmErr('');
        // keep the selected pair valid: reuse it when it is still in the new
        // result, otherwise fall back to the top-scoring pair
        setHmSel(prev => {
          const key = (p: SpatialLrHeatmapPair) => `${p.ligand}\u0000${p.receptor}`;
          return (prev && (r.pairs || []).some(p => key(p) === prev))
            ? prev : (r.pairs?.[0] ? key(r.pairs[0]) : '');
        });
      } })
      .catch(() => { if (!stale) { setHmPairs([]); setHmErr('Type-pair heatmap computation failed'); } })
      .finally(() => { if (!stale) setHmLoading(false); });
    return () => { stale = true; };
  }, [dataset, sample, status, lrGenes.join('|'), lrView, caps.adjacency]);

  // ── L–R across slides, compared between two clinical groups ──
  useEffect(() => {
    if (status !== 'ready' || lrClinGenes.length === 0 || !caps.adjacency) return;
    let stale = false;
    setLrClinLoading(true);
    fetchSpatialLrClin(dataset, lrClinVar, lrClinGenes, 20)
      .then(r => { if (!stale) { setLrClinPairs(r.pairs || []); setLrClinLevels(r.levels || []); } })
      .catch(() => { if (!stale) { setLrClinPairs([]); setLrClinLevels([]); } })
      .finally(() => { if (!stale) setLrClinLoading(false); });
    return () => { stale = true; };
  }, [dataset, status, lrClinVar, lrClinGenes.join('|'), caps.adjacency]);

  // ── derived arrays for plotting ──
  const colorByType = useMemo(() => {
    if (!slideData) return { colors: [], legend: [] as string[] };
    const types = slideData.types;
    const uniq = Array.from(new Set(types));
    const map = new Map<string, string>();
    uniq.forEach((t, i) => map.set(t, schemeColor(scheme, i, CT_PALETTE[i % CT_PALETTE.length])));
    return { colors: types.map(t => map.get(t) || '#ddd'), legend: uniq };
  }, [slideData, scheme]);

  const colorByFrac = useMemo(() => {
    if (!slideData) return { colors: [] as string[], legend: [] as string[], legendColors: new Map<string, string>() };
    const frac = slideData.frac;
    const types = slideData.types;
    const colors: string[] = [];
    const present = new Set<string>();
    for (let i = 0; i < slideData.xs.length; i++) {
      const fr = frac[i];   // per-spot fractions, aligned with xs order
      let dom = types[i];
      if (fr && fr.length) {
        const mx = Math.max(...fr);   // ≤62 entries — safe to spread
        // only the dominant fraction when the spot actually has signal;
        // an all-zero row (no deconvolution) falls back to the major type,
        // otherwise it would wrongly colour as the first frac column
        if (mx > 0) dom = fracCols[fr.indexOf(mx)] || dom;
      }
      const ci = fracCols.indexOf(dom) >= 0 ? fracCols.indexOf(dom) : 0;
      colors.push(schemeColor(scheme, ci, CT_PALETTE[ci % CT_PALETTE.length]));
      if (fracCols.includes(dom)) present.add(dom);
    }
    // legend only lists the fractions that actually occur on this slide, with
    // the same fracCols-indexed colours as the spots (the legend band can't
    // derive them from `labels` — those are major-type names, not column names)
    const legend = fracCols.filter(c => present.has(c));
    const legendColors = new Map<string, string>();
    for (const c of legend) {
      const ci = fracCols.indexOf(c);
      legendColors.set(c, schemeColor(scheme, ci, CT_PALETTE[ci % CT_PALETTE.length]));
    }
    return { colors, legend, legendColors };
  }, [slideData, scheme, fracCols]);
  const colorByRaw = useMemo(() => {
    if (!slideData) return { colors: [] as string[], legend: [] as string[], legendColors: new Map<string, string>() };
    const raw = slideData.raw || [];
    const uniq = Array.from(new Set(raw.filter(v => v && v.trim())));
    const legendColors = new Map<string, string>();
    uniq.forEach((t, i) => legendColors.set(t, schemeColor(scheme, i, CT_PALETTE[i % CT_PALETTE.length])));
    return {
      colors: raw.map(t => (t && t.trim() && legendColors.get(t)) || '#ddd'),
      legend: uniq,
      legendColors,
    };
  }, [slideData, scheme]);


  const exprValues = useMemo(() => {
    if (!slideData || !gene) return null;
    const g = Object.keys(slideData.expr || {}).find(k => k.toUpperCase() === gene.toUpperCase());
    if (!g) return null;
    const m = slideData.expr[g];
    return slideData.xs.map((_, i) => {
      const v = m[i] || 0;   // per-spot values aligned with xs order
      return v > 0 ? Math.log1p(v) : 0;
    });
  }, [slideData, gene]);

  // The slide exists but its expression matrix was never loaded into this
  // dataset (headneck_HNSCC_spatial ships 18 such Visium slides). Drawing an
  // all-zero map would read as "nothing is expressed" — say it instead.
  const noSlideExpr = slideData?.has_expr === false;
  const geneHasNoExpr = !noSlideExpr && !!exprValues && exprValues.every(v => v === 0);

  const boundaryColors = useMemo(() => {
    if (!boundary.length) return { colors: [] as string[], legend: [] as string[] };
    return {
      colors: boundary.map(l => BOUNDARY_COLORS[l] || '#ddd'),
      legend: BOUNDARY_ORDER.slice(),
    };
  }, [boundary]);

  const sigValues = useMemo(() => {
    if (!sigScore) return null;
    return slideData ? slideData.xs.map((_, i) => sigScore[i] ?? 0) : null;
  }, [sigScore, slideData]);

  if (status === 'loading') return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (status === 'error') return <Alert type="error" message="Spatial analysis unavailable" description={err} />;
  if (status === 'nonspatial') return <NonSpatial dataset={dataset} />;

  const clinOf = (sid: string, k: string) => slides.find(s => s.sample_id === sid)?.clinical?.[k];

  // Deconvolution options for 2.1/2.2: ALL cell_frac columns are selectable —
  // tumour cells (Malignant / SEM1_tumor_cells / ...) use their raw fraction,
  // TME cells are re-based to the non-tumour total in the backend (see
  // ccRCC_analysis_src.R "13.4"). Names shared with the major types (e.g.
  // 'Myeloid') stay with the deconvolution group only — the backend resolves
  // frac_cols names to cell_frac first, so a shared name always means
  // deconvolution, never the identically-named major type. Datasets without
  // cell_frac (colonrectal_mus / headneck_OPSCC) simply have no deconvolution
  // group: composition falls back to the major-type source.
  const tmeFracCols = fracCols;
  const majorNoConflict = majorTypes.filter(c => !fracCols.includes(c));
  const rawNoConflict = rawTypes.filter(c => !majorTypes.includes(c) && !fracCols.includes(c));
  const ctOptions = [
    { label: `TME · major cell types (${majorNoConflict.length}, all ${slides.length} slides)`, options: majorNoConflict.map(c => ({ value: c, label: c })) },
    ...(fracCols.length ? [{ label: `Deconvolution (${tmeFracCols.length}, ${deconvSlides} slides)`, options: tmeFracCols.map(c => ({ value: c, label: c })) }] : []),
    { label: `Raw cell type (${rawNoConflict.length})`, options: rawNoConflict.map(c => ({ value: c, label: c })) },
  ];
  // 2.2: per-spot co-localisation uses deconvolution fractions (cell_frac),
  // so A and B offer all deconvolution cell types incl. tumour; B cannot equal A.
  const tmeDeconvCols = tmeFracCols;
  const pwGrouped = (exclude: string) => [{
    label: `Deconvolution (${tmeDeconvCols.length})`,
    options: tmeDeconvCols.filter(c => c !== exclude).map(c => ({ value: c, label: c })),
  }];
  const pwAOptions = pwGrouped('');
  const pwBOptions = pwGrouped(pwA);
  const changePwA = (v: string) => {
    setPwA(v);
    if (pwB === v || pwB === pwA) setPwB(tmeDeconvCols.find(c => c !== v) || '');
  };

  return (
    <div>
      <Space wrap style={{ marginBottom: 10 }}>
        <Text strong style={{ fontSize: 13 }}>Slide</Text>
        <Select
          size="small" style={{ minWidth: 300 }} showSearch optionFilterProp="label" popupMatchSelectWidth={false}
          value={sample} onChange={setSample}
          options={slides.map(s => {
            const tech = typeof s.clinical?.technology === 'string' ? s.clinical.technology : '';
            // short form: drop the parenthetical detail (e.g. "CosMx SMI (NanoString, FFPE)" -> "CosMx SMI")
            const i = tech.indexOf('(');
            const techShort = (i >= 0 ? tech.slice(0, i) : tech).trim() || tech;
            return {
              value: s.sample_id,
              label: `${techShort ? `(${techShort}) ` : ''}${s.sample_id}${s.clinical?.icb_status ? ` · ${s.clinical.icb_status}` : ''}`,
            };
          })}
        />
        <Text type="secondary" style={{ fontSize: 12 }}>
          {slideData ? `${slideData.xs.length.toLocaleString()} spots` : ''}
          {clinOf(sample, 'tissue_type') ? ` · ${clinOf(sample, 'tissue_type')}` : ''}
        </Text>
        {loadingSlide && <Spin size="small" />}
      </Space>

      <Row gutter={[12, 12]}>
        {/* Plot 1 — cell type */}
        <Col span={12}>
          <SquareCard title={<span>1.1 — Cell Type <HelpTip text="Method: each spot is coloured by its cell-type annotation (major cell type, or the dominant deconvolution fraction). Zooming in past 4× turns the dots into per-spot composition pies. Source: per-spot cell-type annotations of the tissue section. The legend band below lists the classes." /></span>}>
            <Space size={8} style={{ marginBottom: 6 }}>
              <Text style={{ fontSize: 12 }}>Colour by</Text>
              <Select size="small" value={typeMode} onChange={setTypeMode}
                options={[
                  { value: 'major', label: 'Major cell type' },
                  ...(slideData && (slideData.frac || []).some(f => Array.isArray(f) && f.length > 0)
                    ? [{ value: 'frac', label: 'Deconvolution (dominant)' }] : []),
                  ...(slideData && (slideData.raw || []).some(v => v && v.trim())
                    ? [{ value: 'raw', label: 'Cell type (raw)' }] : []),
                ]} />
            </Space>
            {slideData && (
              <SpatialScatter key={sample} xs={slideData.xs} ys={slideData.ys}
                values={typeMode === 'frac' ? colorByFrac.colors : typeMode === 'raw' ? colorByRaw.colors : colorByType.colors}
                mode="cat" title="Cell type"
                legend={typeMode === 'frac' ? colorByFrac.legend : typeMode === 'raw' ? colorByRaw.legend : colorByType.legend}
                legendColors={typeMode === 'frac' ? colorByFrac.legendColors : typeMode === 'raw' ? colorByRaw.legendColors : undefined}
                labels={slideData.types}
                scheme={scheme}
                frac={typeMode === 'raw' ? undefined : slideData.frac}
                fracCols={fracCols} />
            )}
          
        <BioNote text="Cell-type colours reveal the tissue architecture: tumour regions, stroma and immune infiltrates. Coherent same-colour patches are real spatial domains; a salt-and-pepper mix suggests a homogeneous region or coarse annotation." />
      </SquareCard>
        </Col>

        {/* Plot 2 — tumor–stroma interface */}
        <Col span={12}>
          <SquareCard title={<span>1.2 — Tumor / Stroma Interface <HelpTip text="Method: spots are classified as tumour / normal / boundary using a tumour score — the deconvolution cancer-cell fraction (Malignant + SEM1 tumour cells), or 0/1 from the tumour cell-type annotation when a slide has no deconvolution. A normal spot adjacent to a tumour spot is called a boundary spot. Source: per-spot cell-type annotations." /></span>}>
            <Space size={6} style={{ marginBottom: 6 }}>
              {bdyMode === 'frac' ? (<>
                <Text style={{ fontSize: 12 }}>tumor_score &gt;</Text>
                <Select size="small" style={{ width: 70 }} value={bdyThr} onChange={setBdyThr}
                  options={[0.3, 0.4, 0.5, 0.6].map(v => ({ value: v, label: String(v) }))} />
                <HelpTip text={"tumor_score = the spot-level deconvolution cancer-cell fraction (Malignant + SEM1 tumour cells). Spots above the threshold are labelled Tumour cell-dominant, below it Normal; a Normal spot adjacent to a tumour spot becomes Boundary. Lower (0.4) is more sensitive: it catches infiltrating edges where tumour makes up 40–50% of the spot, but the tumour mask gets larger and noisier. Higher (0.5) enforces 'tumour majority': a cleaner Normal set and more reliable boundaries, but may miss low-fraction infiltrating edges. Default 0.4."} />
              </>) : (
                <Text type="secondary" style={{ fontSize: 12 }}>based on major cell type (no deconvolution on this slide)</Text>
              )}
            </Space>
            {slideData && boundaryColors.colors.length
              && boundary.some(l => l === 'Tumor cell-dominant' || l === 'Boundary') ? (
              <SpatialScatter xs={slideData.xs} ys={slideData.ys} values={boundaryColors.colors}
                mode="cat" title="Interface" legend={boundaryColors.legend}
                labels={boundary}
                scheme={scheme} />
            ) : (
              <Empty description="No tumour deconvolution coverage on this slide" style={{ padding: 40 }} />
            )}
          
        <BioNote text="The tumour-stroma interface is where invasion, immune infiltration and cell-cell crosstalk concentrate. Boundary spots are the most interactive." />
      </SquareCard>
        </Col>

        {/* Plot 3 — single gene expression */}
        <Col span={12}>
          <SquareCard title={<span>1.3 — Single Gene Expression <HelpTip text="Method: each spot's value is log(1 + UMI count) of the selected gene; the colour legend (visualMap) filters which spots are drawn. Source: per-spot gene expression measured on the tissue section." /></span>}>
            <GenePicker value={gene} dataset={dataset} onChange={setGene} placeholder="e.g. VHL" />
            {noSlideExpr ? (
              <Empty description="No per-spot expression data for this slide — its expression matrix was not loaded into this dataset, so only coordinates, cell types and composition are available" style={{ padding: 40 }} />
            ) : slideData && exprValues && !geneHasNoExpr ? (
              <SpatialScatter xs={slideData.xs} ys={slideData.ys} values={exprValues}
                mode="num" title={`${gene} (log1p UMI)`}
                labels={slideData.types}
                scheme={scheme} />
            ) : slideData && geneHasNoExpr ? (
              <Empty description={`No expression for ${gene} on this slide`} style={{ padding: 40 }} />
            ) : (
              <Empty description="Type a gene symbol to colour spots by its expression" style={{ padding: 40 }} />
            )}
          
        <BioNote text="Meaningful genes form coherent expression patches (e.g. a tumour core or an immune infiltrate band); noise-like random colouring suggests the gene has no clear spatial preference." />
      </SquareCard>
        </Col>

        {/* Plot 4 — multi-gene signature */}
        <Col span={12}>
          <SquareCard title={<span>1.4 — Signature (module score) <HelpTip text="Method: each spot's value is the mean of log(1 + UMI) across the selected genes (a module score, 1-50 genes); the colour legend filters which spots are drawn. Source: per-spot gene expression." /></span>}>
            <SignaturePicker dataset={dataset} genes={sigGenes} onChange={setSigGenes} />
            {noSlideExpr ? (
              <Empty description="No per-spot expression data for this slide — signature scores cannot be computed" style={{ padding: 40 }} />
            ) : slideData && sigValues ? (
              <SpatialScatter xs={slideData.xs} ys={slideData.ys} values={sigValues}
                mode="num" title="Module score (mean log1p UMI)"
                labels={slideData.types}
                scheme={scheme} />
            ) : (
              <Empty description={sigGenes.length
                ? 'No expression for these genes on this slide'
                : 'Add genes (1–50) to compute a per-spot module score'} style={{ padding: 40 }} />
            )}
          
        <BioNote text="High-scoring contiguous regions mark functional domains of the tissue where the programme is co-activated (proliferation, hypoxia, immune response, ...)." />
      </SquareCard>
        </Col>
      </Row>

      <Divider />
      <Title level={5} style={{ fontSize: 14 }}>Composition Statistics</Title>

      {/* 2.1 + 2.2 side by side (stack on narrow screens) */}
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={12}>
          <Card size="small" style={{ height: '100%' }} title={<span style={{ fontSize: 13 }}>2.1 — TME cell-type fraction vs clinical (Spearman, tumour-excluded) <HelpTip text="Method: for each slide the cell-type fraction is plotted against a clinical variable; the Spearman rank correlation rho and its p-value quantify the association (line = linear fit with 95% CI; with a binary clinical variable this is a linear-probability approximation, and p-values are unadjusted single-test values). Major cell types are counted over non-tumour spots; deconvolution TME fractions are re-scaled to the non-tumour total and deconvolution tumour fractions are used as measured — the two statistics have their own denominators and are not additive. P-values are exploratory, not multiple-testing corrected." /></span>}>
            <Space wrap size={8} style={{ marginBottom: 6 }}>
              <Text style={{ fontSize: 12 }}>Cell type</Text>
              <Select size="small" showSearch optionFilterProp="label" style={{ width: 180 }} popupMatchSelectWidth={false} value={compCt} onChange={setCompCt}
                options={ctOptions} />
              <Text style={{ fontSize: 12 }}>Clinical</Text>
              <Select size="small" style={{ width: 150 }} value={compClin} onChange={setCompClin}
                options={clinCols.map(c => ({ value: c, label: c }))} />
            </Space>
            <CompositionChart dataset={dataset} celltype={compCt} clin={compClin} scheme={scheme} />
            <BioNote text="Asks whether a cell type's abundance tracks a clinical variable (e.g. more myeloid cells in treated patients would suggest therapy-driven myeloid infiltration)." />
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card size="small" style={{ height: '100%' }} title={<span style={{ fontSize: 13 }}>2.2 — Per-slide spot-level co-localisation <HelpTip text="Method: within each slide, the two deconvolution cell-type fractions (tumour-excluded, TME fractions re-based to the non-tumour total) are correlated across spots — Spearman rho, one value per slide. The slides are then grouped by a clinical variable and shown as box + jitter." /></span>}>
            {fracCols.length ? (
              <>
                <Space wrap size={8} style={{ marginBottom: 6 }}>
                  <Text style={{ fontSize: 12 }}>Cell type A</Text>
                  <Select size="small" showSearch optionFilterProp="label" style={{ width: 170 }} value={pwA} onChange={changePwA}
                    options={pwAOptions} />
                  <Text style={{ fontSize: 12 }}>Cell type B</Text>
                  <Select size="small" showSearch optionFilterProp="label" style={{ width: 170 }} value={pwB} onChange={setPwB}
                    options={pwBOptions} />
                  <Text style={{ fontSize: 12 }}>Clinical group</Text>
                  <Select size="small" style={{ width: 150 }} value={pwGroup} onChange={setPwGroup}
                    options={clinCols.map(c => ({ value: c, label: c }))} />
                </Space>
                <PairwiseChart dataset={dataset} ctA={pwA} ctB={pwB} clin={pwGroup} scheme={scheme} />
              </>
            ) : (
              <Alert type="info" showIcon style={{ marginBottom: 8 }}
                message="No deconvolution data"
                description="This dataset has no per-spot cell-type fractions (cell_frac), which spot-level co-localisation needs. Composition vs clinical (2.1) still works through the major-cell-type source." />
            )}
            <BioNote text="Asks whether two cell types co-localise within a slide and whether that co-localisation differs between clinical groups (e.g. tumour-myeloid neighbourhoods forming under treatment)." />
          </Card>
        </Col>
      </Row>

      {/* 3 — cell–cell communication (ligand–receptor) */}
      <Card size="small" style={{ marginTop: 12 }} title={<span style={{ fontSize: 13 }}>3 — Cell–Cell Communication (L–R) <HelpTip text="Method: a ligand-receptor pair is scored by summing ligand x receptor co-expression over neighbouring spots (both directions), normalised per neighbour pair. This is a DESCRIPTIVE score: it is not normalised for the genes' overall expression level and carries no statistical test, so high scores can simply reflect highly expressed genes — use it to rank candidate interactions on a slide, not as significance. 'By sender class' splits the score by the sender spot's tissue class; 'Type-pair heatmap' splits it by sender x receiver cell type (row-normalised share). Source: ligand-receptor reference from public interaction databases (PairsLigRec, CellPhoneDB, CellChat) applied to the slide's expression." /></span>}>
        {!caps.adjacency ? (
          <Alert type="info" showIcon style={{ marginBottom: 8 }}
            message="Spatial adjacency unavailable"
            description="This dataset has no per-spot adjacency graph (unit_adj), which cell–cell communication needs to sum ligand × receptor co-expression over neighbouring spot pairs. Only datasets with adjacency support this panel." />
        ) : (
          <>
            <Space wrap size={8} style={{ marginBottom: 6 }}>
              <Text style={{ fontSize: 12 }}>Genes</Text>
              <div style={{ width: 340 }}><SignaturePicker dataset={dataset} genes={lrGenes} onChange={setLrGenes} /></div>
              <Radio.Group size="small" value={lrView} onChange={e => setLrView(e.target.value)}>
                <Radio.Button value="sender">By sender class</Radio.Button>
                <Radio.Button value="heatmap">Type-pair heatmap</Radio.Button>
              </Radio.Group>
              <Text type="secondary" style={{ fontSize: 11 }}>
                score = Σ over adjacent spot pairs of ligand × receptor co-expression, both directions, per adjacent pair · L–R reference: public interaction databases (PairsLigRec ∪ CellPhoneDB ∪ CellChat)
              </Text>
            </Space>
            {lrView === 'sender' ? (
              noSlideExpr ? <Empty description="No per-spot expression data for this slide — L–R scores cannot be computed" style={{ padding: 24 }} />
                : lrLoading ? <div style={{ padding: 30, textAlign: 'center' }}><Spin /></div>
                : lrErr ? <Text type="secondary" style={{ fontSize: 12 }}>{lrErr}</Text>
                : lrPairs.length ? <LrChart pairs={lrPairs} />
                : <Empty description="No L–R pairs for these genes — add ligands/receptors to explore" style={{ padding: 24 }} />
            ) : (
              noSlideExpr ? <Empty description="No per-spot expression data for this slide — L–R scores cannot be computed" style={{ padding: 24 }} />
                : hmLoading ? <div style={{ padding: 30, textAlign: 'center' }}><Spin /></div>
                : hmPairs.length ? <LrHeatmap pairs={hmPairs} value={hmSel} onChange={setHmSel} scheme={scheme} />
                : hmErr ? <Text type="secondary" style={{ fontSize: 12 }}>{hmErr}</Text>
                : <Empty description="No type-pair heatmap data for these genes" style={{ padding: 24 }} />
            )}
          </>
        )}
      
        <BioNote text="Shows which signalling pairs are active and from which tissue / cell types they originate. For example, tumour-secreted SPP1 received by neighbouring myeloid or endothelial cells drives immune suppression or angiogenesis." />
      </Card>

      {/* 4 — L–R by clinical group (across slides) — same family as 3 */}
      <Card size="small" style={{ marginTop: 12 }} title={<span style={{ fontSize: 13 }}>4 — L–R by Clinical Group <HelpTip text="Method: for every slide the same per-neighbour-pair L-R score is computed; slides are split by a clinical variable and the two groups are compared with a Mann-Whitney U test (numeric variables split at the median into High/Low)." /></span>}>
        {!caps.adjacency ? (
          <Alert type="info" showIcon
            message="Spatial adjacency unavailable"
            description="Comparing L–R activity across clinical groups needs the per-spot adjacency graph (unit_adj); this dataset does not include one." />
        ) : (
          <>
            <Space wrap size={8} style={{ marginBottom: 6 }}>
              <Text style={{ fontSize: 12 }}>Clinical</Text>
              <Select size="small" style={{ width: 140 }} value={lrClinVar} onChange={setLrClinVar}
                options={clinCols.map(c => ({ value: c, label: c }))} />
              <Text style={{ fontSize: 12 }}>Genes</Text>
              <div style={{ width: 340 }}><SignaturePicker dataset={dataset} genes={lrClinGenes} onChange={setLrClinGenes} /></div>
            </Space>
            {lrClinLoading ? <div style={{ padding: 30, textAlign: 'center' }}><Spin /></div>
              : lrClinPairs.length && lrClinLevels.length ? <LrClinChart pairs={lrClinPairs} levels={lrClinLevels} />
              : <Empty description="No L–R pairs or the clinical variable has no two groups with enough slides" style={{ padding: 24 }} />}
          </>
        )}
      
        <BioNote text="Whether cell-cell communication activity differs between clinical groups (e.g. stronger SPP1/CD44 signalling after ICB treatment suggests treatment-induced immunosuppressive crosstalk)." />
      </Card>

      {/* 5 — spatial autocorrelation (Moran's I) */}
      <Card size="small" style={{ marginTop: 12 }} title={<span style={{ fontSize: 13 }}>5 — Spatial Autocorrelation (Moran's I) <HelpTip text="Method: Moran's I measures how strongly the gene's expression is spatially clustered across neighbouring spots (I > 0 clustered, ~0 random, < 0 dispersed); the p-value comes from 199 random spatial shuffles of the expression values." /></span>}>
        {!caps.adjacency ? (
          <Alert type="info" showIcon
            message="Spatial adjacency unavailable"
            description="Moran's I measures clustering against the per-spot adjacency graph (unit_adj); this dataset does not include one." />
        ) : (
          <>
            <Space wrap size={8} style={{ marginBottom: 6 }}>
              <Text style={{ fontSize: 12 }}>Genes</Text>
              <div style={{ width: 340 }}><SignaturePicker dataset={dataset} genes={moranGenes} onChange={setMoranGenes} /></div>
            </Space>
            {moranLoading ? <div style={{ padding: 30, textAlign: 'center' }}><Spin /></div>
              : noSlideExpr ? <Empty description="No per-spot expression data for this slide — Moran's I cannot be computed" style={{ padding: 24 }} />
              : moran.length ? <MoranChart moran={moran} />
              : <Empty description="No expression for these genes on this slide" style={{ padding: 24 }} />}
          </>
        )}
      
        <BioNote text="A gene with significant positive I marks a discrete spatial compartment (tumour core, immune band); a gene near zero is spatially unstructured." />
      </Card>
    </div>
  );
};

// ── helpers ────────────────────────────────────────────────────────────

/** L–R communication scores as a horizontal stacked bar chart: each pair's
 *  score is decomposed by sender class (tumour / boundary / normal), so the
 *  bar shows whether the pair fires mainly from tumour, stroma or the
 *  interface. */
const LrChart: React.FC<{ pairs: SpatialLrPair[] }> = ({ pairs }) => {
  const chartRef = useRef<any>(null);
  const option = useMemo(() => {
    const names = pairs.map(p => `${p.ligand} → ${p.receptor}`);
    const val = (p: SpatialLrPair, c: string) => p.sender?.[c] ?? 0;
    return {
      animation: false,
      grid: { left: 96, right: 28, top: 26, bottom: 36 },
      tooltip: {
        trigger: 'axis', confine: true,
        formatter: (ps: any) => {
          const items = Array.isArray(ps) ? ps : [ps];
          const idx = items[0]?.dataIndex ?? 0;
          const pair = pairs[idx];
          if (!pair) return '';
          return `${pair.ligand} → ${pair.receptor}<br/>` +
            items.map((it: any) => `${it.marker}${it.seriesName}: ${Number(it.value).toLocaleString()}`).join('<br/>') +
            `<br/>total = ${pair.score.toLocaleString()} · per adjacent pair = ${pair.norm.toFixed(4)}`;
        },
      },
      legend: { data: ['Tumor', 'Boundary', 'Normal'], top: 0, textStyle: { fontSize: 10 } },
      xAxis: {
        type: 'value', name: 'L–R score (Σ ligand·receptor over adjacent pairs)',
        nameLocation: 'middle', nameGap: 26, nameTextStyle: { fontSize: 12 },
        axisLabel: { fontSize: 12, color: '#000' },
      },
      yAxis: { type: 'category', data: names, inverse: true, axisLabel: { fontSize: 12, color: '#000' } },
      series: [
        { name: 'Tumor', type: 'bar', stack: 's', data: pairs.map(p => val(p, 'Tumor')), itemStyle: { color: '#990000' }, barMaxWidth: 14 },
        { name: 'Boundary', type: 'bar', stack: 's', data: pairs.map(p => val(p, 'Boundary')), itemStyle: { color: '#fdbb84' }, barMaxWidth: 14 },
        { name: 'Normal', type: 'bar', stack: 's', data: pairs.map(p => val(p, 'Normal')), itemStyle: { color: '#1f78b4' }, barMaxWidth: 14 },
      ],
    };
  }, [pairs]);
  return (
    <div style={{ position: 'relative' }}>
      <ChartTools getChart={() => chartRef.current} fileName="spatial-lr-communication" />
      <ReactECharts option={option} style={{ width: '100%', height: Math.max(200, pairs.length * 22 + 60) }}
        onChartReady={(i) => { chartRef.current = i; }}
        opts={{ renderer: 'svg', locale: 'EN' }} notMerge />
      <Text type="secondary" style={{ fontSize: 11 }}>
        Each bar is one ligand→receptor pair, stacked by sender spot class (tumour / boundary / normal — from the tumour–stroma interface); the L–R reference is public interaction databases (PairsLigRec ∪ CellPhoneDB ∪ CellChat).
      </Text>
    </div>
  );
};

/** L–R type-pair heatmap: score of one pair decomposed by sender × receiver
 *  major cell type. */
const LrHeatmap: React.FC<{ pairs: SpatialLrHeatmapPair[]; value: string; onChange: (v: string) => void; scheme?: string }> =
  ({ pairs, value, onChange, scheme }) => {
    const chartRef = useRef<any>(null);
    const sel = pairs.find(p => `${p.ligand}\u0000${p.receptor}` === value) || pairs[0];
    // row-normalised share: colour = fraction of each sender type's signal
    // that each receiver type gets. This removes the bias from type sizes /
    // expression totals (types with many spots would otherwise dominate the
    // raw sums), so cells are comparable across receiver columns; the raw
    // score stays in the tooltip.
    const norm = useMemo(() => {
      if (!sel) return null;
      return sel.matrix.map(row => {
        const s = row.reduce((a, b) => a + b, 0);
        return s > 0 ? row.map(v => v / s) : row.map(() => 0);
      });
    }, [sel]);
    const option = useMemo(() => {
      if (!sel || !norm) return null;
      const types = sel.types;
      const data = types.flatMap((_, i) => types.map((_, j) => [j, i, norm[i][j]]));
      return {
        animation: false,
        grid: { left: 160, right: 20, top: 10, bottom: 140 },
        tooltip: {
          position: 'top', confine: true,
          formatter: (p: any) => {
            const i = p.value[1], j = p.value[0];
            return `${types[i]} → ${types[j]}<br/>share of sender signal = ${(norm[i][j] * 100).toFixed(1)}%<br/>raw score = ${sel.matrix[i][j].toLocaleString()}`;
          },
        },
        xAxis: {
          type: 'category', data: types, name: 'receiver', nameLocation: 'middle', nameGap: 90,
          axisLabel: { fontSize: 10, rotate: 45, interval: 0, formatter: (v: string) => wrapWords(v) },
          nameTextStyle: { fontSize: 12 },
        },
        yAxis: {
          type: 'category', data: types, name: 'sender', nameLocation: 'middle', nameGap: 60,
          axisLabel: { fontSize: 10, width: 110, overflow: 'break' },
          nameTextStyle: { fontSize: 12 },
        },
        visualMap: {
          min: 0, max: 1,
          orient: 'vertical', right: 0, top: 8, itemWidth: 10, itemHeight: 90, precision: 2,
          textStyle: { fontSize: 9 }, inRange: { color: schemeRamp(scheme, EXPR_RAMP) },
        },
        series: [{ type: 'heatmap', data, itemStyle: { borderColor: '#fff', borderWidth: 1 } }],
      };
    }, [sel, norm, scheme]);
    if (!sel || !option) return <Empty description="No type-pair heatmap data" style={{ padding: 24 }} />;
    return (
      <div style={{ position: 'relative' }}>
        <ChartTools getChart={() => chartRef.current} fileName="spatial-lr-type-heatmap" />
        <Space size={8} style={{ marginBottom: 4 }}>
          <Text style={{ fontSize: 12 }}>L–R pair</Text>
          <Select size="small" style={{ width: 260 }} value={`${sel.ligand}\u0000${sel.receptor}`} onChange={onChange}
            options={pairs.map(p => ({ value: `${p.ligand}\u0000${p.receptor}`, label: `${p.ligand} → ${p.receptor} (${p.score.toLocaleString()})` }))} />
        </Space>
        <ReactECharts option={option} style={{ width: '100%', height: 420 }}
          onChartReady={(i) => { chartRef.current = i; }}
          opts={{ renderer: 'svg', locale: 'EN' }} notMerge />
        <Text type="secondary" style={{ fontSize: 11 }}>
          Colour = share of each sender type's signal per receiver type (row-normalised, 0–1; raw scores in the tooltip) — normalisation removes type-size bias so columns are comparable.
        </Text>
      </div>
    );
  };

/** L–R communication compared between two clinical groups (per-slide mean
 *  per-adjacent-pair score, Mann-Whitney U p), sorted by p. */
const LrClinChart: React.FC<{ pairs: LrClinPair[]; levels: string[] }> = ({ pairs, levels }) => {
  const chartRef = useRef<any>(null);
  const lA = levels[0] ?? 'Group A';
  const lB = levels[1] ?? 'Group B';
  const option = useMemo(() => {
    const names = pairs.map(p => `${p.ligand} → ${p.receptor}`);
    return {
      animation: false,
      grid: { left: 96, right: 64, top: 26, bottom: 36 },
      tooltip: {
        trigger: 'axis', confine: true,
        formatter: (ps: any) => {
          const items = Array.isArray(ps) ? ps : [ps];
          const p = pairs[items[0]?.dataIndex ?? 0];
          return p ? `${p.ligand} → ${p.receptor}<br/>`
            + items.map((it: any) => `${it.marker}${it.seriesName}: ${Number(it.value).toFixed(4)}`).join('<br/>')
            + `<br/>Mann-Whitney U p = ${p.p} (FDR = ${p.fdr})` : '';
        },
      },
      legend: { data: [lA, lB], top: 0, textStyle: { fontSize: 10 } },
      xAxis: { type: 'value', name: 'L–R score (per adjacent pair)', nameLocation: 'middle', nameGap: 24, nameTextStyle: { fontSize: 12 }, axisLabel: { fontSize: 12, color: '#000' } },
      yAxis: { type: 'category', data: names, inverse: true, axisLabel: { fontSize: 12, color: '#000' } },
      series: [
        { name: lA, type: 'bar', data: pairs.map(p => p.mean_a), itemStyle: { color: '#1f78b4' }, barMaxWidth: 10 },
        { name: lB, type: 'bar', data: pairs.map(p => p.mean_b), itemStyle: { color: '#fdae61' }, barMaxWidth: 10 },
      ],
    };
  }, [pairs, levels]);
  return (
    <div style={{ position: 'relative' }}>
      <ChartTools getChart={() => chartRef.current} fileName="spatial-lr-clinical" />
      <ReactECharts option={option} style={{ width: '100%', height: Math.max(200, pairs.length * 24 + 60) }}
        onChartReady={(i) => { chartRef.current = i; }}
        opts={{ renderer: 'svg', locale: 'EN' }} notMerge />
      <Text type="secondary" style={{ fontSize: 11 }}>
        Per-slide per-adjacent-pair L–R score, mean per clinical group; pairs sorted by BH-FDR (most significant first).
      </Text>
    </div>
  );
};

/** Moran's I (spatial autocorrelation) per gene — horizontal bar, significant
 *  positive = spatially clustered expression. */
const MoranChart: React.FC<{ moran: MoranGene[] }> = ({ moran }) => {
  const chartRef = useRef<any>(null);
  const option = useMemo(() => {
    const genes = moran.map(m => m.gene);
    return {
      animation: false,
      grid: { left: 70, right: 40, top: 10, bottom: 30 },
      tooltip: {
        trigger: 'axis', confine: true,
        formatter: (ps: any) => {
          const p = Array.isArray(ps) ? ps[0] : ps;
          const m = moran[p?.dataIndex ?? 0];
          return m ? `${m.gene}<br/>Moran's I = ${m.I}<br/>p = ${m.p} (${m.p < 0.05 ? 'significant' : 'n.s.'}) · n = ${m.n_spots} spots` : '';
        },
      },
      xAxis: { type: 'value', name: "Moran's I", nameLocation: 'middle', nameGap: 24, nameTextStyle: { fontSize: 12 }, axisLabel: { fontSize: 12, color: '#000' } },
      yAxis: { type: 'category', data: genes, inverse: true, axisLabel: { fontSize: 12, color: '#000' } },
      series: [{
        type: 'bar', data: moran.map(m => m.I),
        barMaxWidth: 14,
        itemStyle: { color: (p: any) => (moran[p.dataIndex]?.p ?? 1) < 0.05 ? '#d4380d' : '#bfbfbf' },
        markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#8c8fa3' }, data: [{ xAxis: 0 }], label: { show: false } },
        label: { show: true, position: 'right', fontSize: 10, color: '#666', formatter: (p: any) => `p=${(moran[p.dataIndex]?.p ?? 1).toFixed(3)}` },
      }],
    };
  }, [moran]);
  return (
    <div style={{ position: 'relative' }}>
      <ChartTools getChart={() => chartRef.current} fileName="spatial-moran" />
      <ReactECharts option={option} style={{ width: '100%', height: Math.max(160, moran.length * 24 + 50) }}
        onChartReady={(i) => { chartRef.current = i; }}
        opts={{ renderer: 'svg', locale: 'EN' }} notMerge />
      <Text type="secondary" style={{ fontSize: 11 }}>
        Moran's I over neighbouring-spot adjacency: I &gt; 0 = spatially clustered (red if p&lt;0.05), ≈0 = random, &lt;0 = dispersed. p from 499 spatial permutations (one-sided upper tail; minimum reportable p = 0.002).
      </Text>
    </div>
  );
};

export const SquareCard: React.FC<{ title: React.ReactNode; children: React.ReactNode }> = ({ title, children }) => (
  <div style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: 10, height: '100%' }}>
    <Text strong style={{ fontSize: 13, display: 'block', marginBottom: 4 }}>{title}</Text>
    {children}
  </div>
);

export const GenePicker: React.FC<{ dataset: string; value: string; onChange: (g: string) => void; placeholder?: string }> =
  ({ dataset, value, onChange, placeholder }) => {
    const [opts, setOpts] = useState<{ value: string }[]>([]);
    // debounce the live search (each keystroke used to fire a request) and
    // drop stale responses so only the newest query's results are applied
    const debounceRef = useRef<number>(0);
    const seqRef = useRef(0);
    useEffect(() => () => window.clearTimeout(debounceRef.current), []);
    const onSearch = (q: string) => {
      window.clearTimeout(debounceRef.current);
      const seq = ++seqRef.current;
      debounceRef.current = window.setTimeout(async () => {
        if (!q) return;
        try {
          const r = await searchAnalysisGenes(dataset, 'Expr', q, 15);
          if (seq === seqRef.current) setOpts(r.genes.map(g => ({ value: g })));
        } catch { if (seq === seqRef.current) setOpts([]); }
      }, 300);
    };
    return (
      <Select size="small" showSearch allowClear style={{ width: '100%', marginBottom: 6 }}
        value={value || undefined} placeholder={placeholder}
        onSearch={onSearch} onSelect={(v: string) => onChange(v)}
        onClear={() => onChange('')} filterOption={false}
        options={opts} notFoundContent={null} />
    );
  };

export const SignaturePicker: React.FC<{ dataset: string; genes: string[]; onChange: (g: string[]) => void }> =
  ({ dataset, genes, onChange }) => {
    const [input, setInput] = useState('');
    const add = async () => {
      const g = input.trim();
      if (!g) return;
      if (genes.includes(g)) { setInput(''); return; }
      if (genes.length >= MAX_SIG_GENES) {
        message.warning(`Max ${MAX_SIG_GENES} genes — remove one before adding another`);
        return;
      }
      try {
        const r = await searchAnalysisGenes(dataset, 'Expr', g, 1);
        const hit = r.genes[0];
        onChange([...genes, hit || g]);
      } catch { onChange([...genes, g]); }
      setInput('');
    };
    return (
      <div style={{ marginBottom: 6 }}>
        <Space.Compact style={{ width: '100%' }}>
          <Input size="small" value={input} placeholder="gene symbol, Enter to add"
            onChange={e => setInput(e.target.value)}
            onPressEnter={e => { e.preventDefault(); add(); }} />
          <Button size="small" onClick={add}>Add</Button>
        </Space.Compact>
        <Space size={4} wrap style={{ marginTop: 4 }}>
          {genes.map(g => (
            <Tag key={g} closable onClose={() => onChange(genes.filter(x => x !== g))} style={{ fontSize: 11 }}>{g}</Tag>
          ))}
        </Space>
      </div>
    );
  };

/** 2.1: scatter + OLS fit + 95% CI + rho/p legend (first quadrant). */
const CompositionChart: React.FC<{ dataset: string; celltype: string; clin: string; scheme?: string }> =
  ({ dataset, celltype, clin, scheme }) => {
    const [res, setRes] = useState<SpatialComposition | null>(null);
    const [loading, setLoading] = useState(false);
    const [err, setErr] = useState('');
    const [tick, setTick] = useState(0);   // retry counter
    const chartRef = useRef<any>(null);

    useEffect(() => {
      let stale = false;
      setLoading(true); setErr(''); setRes(null);
      fetchSpatialComposition(dataset, celltype, clin)
        .then(r => { if (!stale) setRes(r); })
        .catch(e => { if (!stale) setErr(e?.response?.data?.detail || 'not computable'); })
        .finally(() => { if (!stale) setLoading(false); });
      return () => { stale = true; };
    }, [dataset, celltype, clin, tick]);

    if (loading) return <div style={{ padding: 30, textAlign: 'center' }}><Spin /></div>;
    if (err) return (
      <div style={{ padding: 16 }}>
        <Text type="secondary" style={{ fontSize: 12 }}>{err}</Text>
        <div style={{ marginTop: 8 }}>
          <Button size="small" onClick={() => setTick(t => t + 1)}>Retry</Button>
        </div>
      </div>
    );
    if (!res) return <Empty description="No data" style={{ padding: 30 }} />;

    const fitC = schemeColor(scheme, 0, '#1677ff');
    const ptC = schemeColor(scheme, 1, '#333');
    const option = {
      animation: false,
      grid: { left: 54, right: 16, top: 72, bottom: 40 },
      legend: { show: false },
      tooltip: { trigger: 'item', confine: true, formatter: (p: any) => `${celltype} fraction = ${Number(p.value[0]).toFixed(4)}<br/>${clin} = ${Number(p.value[1]).toFixed(2)}` },
      xAxis: { type: 'value', name: `${celltype.length > 24 ? celltype.slice(0, 22) + '\n' + celltype.slice(22, 46) + (celltype.length > 46 ? '…' : '') : celltype} fraction`, nameLocation: 'middle', nameGap: 44, nameTextStyle: { fontSize: 13, color: '#000', lineHeight: 16 }, axisLabel: { fontSize: 12, color: '#000' }, axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { show: true } },
      yAxis: { type: 'value', name: clin, nameLocation: 'middle', nameGap: 34, nameTextStyle: { fontSize: 13, rotate: 90, color: '#000' }, axisLabel: { fontSize: 12, color: '#000' }, axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { show: true } },
      series: [
        {
          name: 'CI', type: 'line', data: res.fit.map(p => [p.x, p.lo]), silent: true,
          lineStyle: { opacity: 0 }, symbol: 'none', stack: 'ci', z: 1,
        },
        {
          name: 'CI-band', type: 'line', data: res.fit.map(p => [p.x, p.hi - p.lo]), silent: true,
          lineStyle: { opacity: 0 }, symbol: 'none', stack: 'ci', areaStyle: { color: fitC, opacity: 0.16 }, z: 1,
        },
        {
          name: 'OLS fit', type: 'line', data: res.fit.map(p => [p.x, p.y]),
          lineStyle: { color: fitC, width: 1.5, type: 'dashed' }, symbol: 'none', z: 2,
        },
        {
          name: 'slides', type: 'scatter',
          data: res.points.map(p => [p.x, p.y]),
          symbolSize: 7, itemStyle: { color: ptC, opacity: 0.9 }, z: 3,
        },
      ],
      graphic: [
        {
          type: 'group', left: 10, top: 6, z: 10,
          children: [
            { type: 'text', style: { text: `Spearman ρ = ${res.rho}`, fontSize: 13, fill: '#000', fontFamily: ECHARTS_FONT, fontWeight: 600 } },
            { type: 'text', style: { text: `p = ${res.p < 0.0001 ? res.p.toExponential(2) : res.p.toFixed(4)} · n = ${res.n}${res.coverage ? ` · TME fractions, ${res.coverage} slides (${res.source === 'deconv' ? 'deconvolution' : 'major cell type'})` : ''}`, fontSize: 12, fill: '#000', y: 17, fontFamily: ECHARTS_FONT } },
          ],
        },
      ],
    };
    return (
      <div style={{ position: 'relative' }}>
        <ChartTools getChart={() => chartRef.current} fileName={`spatial-2-1-${celltype.replace(/[^A-Za-z0-9]+/g, '-')}`} />
        <ReactECharts option={option} style={{ width: '100%', height: 350 }}
          onChartReady={(i) => { chartRef.current = i; }}
          opts={{ renderer: 'svg', locale: 'EN' }} notMerge />
      </div>
    );
  };

/** Conventional ordering for clinical levels so the x-axis reads low →
 *  high / control → treated (everything else falls back to numeric or
 *  alphabetical order). */
const CLIN_LEVEL_ORDER: Record<string, string[]> = {
  icb_status: ['Naive', 'Treated'],
  pre_post_ICB: ['Pre', 'Post'],
  sample_type: ['Primary', 'Metastasis'],
  clinical_stage: ['I', 'II', 'III', 'IV'],
  pT_stage: ['pT1', 'pT2', 'pT3', 'pT4'],
  response: ['CR', 'PR', 'SD', 'PD'],
  smoking_status: ['Never', 'Former', 'Current'],
  sex: ['Female', 'Male'],
};
const sortClinLevels = (clin: string, levels: string[]): string[] => {
  const custom = CLIN_LEVEL_ORDER[clin];
  if (custom) {
    const rank = new Map(custom.map((l, i) => [l, i]));
    return [...levels].sort((a, b) =>
      (rank.get(a) ?? 1e9) - (rank.get(b) ?? 1e9));
  }
  const num = (s: string) => (s.trim() === '' || Number.isNaN(Number(s)) ? null : Number(s));
  const na = num(levels[0]);
  if (levels.every(l => num(l) !== null)) {
    return [...levels].sort((a, b) => (num(a) as number) - (num(b) as number));
  }
  return [...levels].sort((a, b) => a.localeCompare(b));
};

/** 2.2: per-slide spot-level co-localisation Spearman ρ (tumour-excluded),
 *  box + jitter grouped by a clinical variable. Slides without the clinical
 *  value are excluded (no NA group); groups are ordered conventionally. */
const PairwiseChart: React.FC<{ dataset: string; ctA: string; ctB: string; clin: string; scheme?: string }> =
  ({ dataset, ctA, ctB, clin, scheme }) => {
    const [res, setRes] = useState<SpatialPairwise | null>(null);
    const [loading, setLoading] = useState(false);
    const [err, setErr] = useState('');
    const [tick, setTick] = useState(0);   // retry counter
    const chartRef = useRef<any>(null);

    useEffect(() => {
      let stale = false;
      setLoading(true); setErr(''); setRes(null);
      fetchSpatialPairwise(dataset, ctA, ctB, clin)
        .then(r => { if (!stale) setRes(r); })
        .catch(e => { if (!stale) setErr(e?.response?.data?.detail || 'not computable'); })
        .finally(() => { if (!stale) setLoading(false); });
      return () => { stale = true; };
    }, [dataset, ctA, ctB, clin, tick]);

    if (loading) return <div style={{ padding: 30, textAlign: 'center' }}><Spin /></div>;
    if (err) return (
      <div style={{ padding: 16 }}>
        <Text type="secondary" style={{ fontSize: 12 }}>{err}</Text>
        <div style={{ marginTop: 8 }}>
          <Button size="small" onClick={() => setTick(t => t + 1)}>Retry</Button>
        </div>
      </div>
    );
    if (!res || !res.slides.length) return <Empty description="No data" style={{ padding: 30 }} />;

    // slides without the clinical value are dropped (no NA group)
    const withGroup = res.slides.filter(s => s.group);
    const levels = sortClinLevels(clin, Array.from(new Set(withGroup.map(s => s.group as string))));
    if (levels.length < 2) return <Empty description="No slides with two clinical groups for this variable" style={{ padding: 30 }} />;
    const cats = levels.map(l => ({
      name: l,
      data: withGroup.filter(s => s.group === l).map(s => s.rho),
    }));
    const jitter: any[] = [];
    cats.forEach((c, ci) => {
      withGroup.filter(s => s.group === c.name).forEach(s => {
        jitter.push({
          value: [ci, s.rho],
          itemStyle: { color: schemeColor(scheme, ci, CT_PALETTE[ci % CT_PALETTE.length]), opacity: 0.85 },
          sampleId: s.sample_id, nSpots: s.n_spots,
        });
      });
    });

    const option = {
      animation: false,
      grid: { left: 54, right: 16, top: 30, bottom: 44 },
      tooltip: {
        trigger: 'item', confine: true,
        formatter: (p: any) => {
          const base = `${p.seriesName}: ${Number(p.value[1]).toFixed(3)}`;
          return p.data?.nSpots
            ? `${base}<br/>Spearman ρ of ${ctA} × ${ctB} across ${p.data.nSpots.toLocaleString()} spots${p.data.sampleId ? ` · ${p.data.sampleId}` : ''}`
            : base;
        },
      },
      xAxis: { type: 'category', data: cats.map(c => c.name), name: clin, nameLocation: 'middle', nameGap: 32, nameTextStyle: { fontSize: 13, color: '#000' }, axisLabel: { fontSize: 12, color: '#000', formatter: (v: string) => wrapWords(v) }, axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { alignWithLabel: true } },
      yAxis: { type: 'value', name: `Spearman ρ (${ctA} × ${ctB})`, nameLocation: 'middle', nameGap: 44, nameTextStyle: { fontSize: 13, rotate: 90, color: '#000' }, axisLabel: { fontSize: 12, color: '#000' }, axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { show: true } },
      series: [
        {
          name: 'box', type: 'boxplot',
          // a box from fewer than 5 slides is statistically meaningless —
          // keep the slot for axis alignment but draw nothing (an explicit
          // null entry crashes the echarts boxplot layout), and let the
          // jitter carry that group on its own
          data: cats.map((c, ci) => (c.data.length >= 5 ? {
            value: c.data,
            itemStyle: { color: schemeColor(scheme, ci, '#fff'), borderColor: schemeColor(scheme, ci, '#1677ff'), borderWidth: 1.6 },
          } : [])),
          z: 1,
        },
        { name: 'slide ρ', type: 'scatter', data: jitter, symbolSize: 7, z: 3 },
      ],
    };
    return (
      <div style={{ position: 'relative' }}>
        <ChartTools getChart={() => chartRef.current} fileName={`spatial-2-2-${ctA.replace(/[^A-Za-z0-9]+/g, '-')}-${ctB.replace(/[^A-Za-z0-9]+/g, '-')}`} />
        <ReactECharts option={option} style={{ width: '100%', height: 350 }}
          onChartReady={(i) => { chartRef.current = i; }}
          opts={{ renderer: 'svg', locale: 'EN' }} notMerge />
        <Text type="secondary" style={{ fontSize: 11 }}>
          Each dot = one slide's spot-level Spearman ρ between {ctA} and {ctB} (tumour-excluded TME deconvolution fractions, re-based to the non-tumour total); box = distribution within each {clin} group.
          {res.coverage ? ` ${withGroup.length} of ${res.coverage} deconvolution slides have ${clin} data (slides without it are excluded).` : ''}
        </Text>
      </div>
    );
  };

export default SpatialTab;
