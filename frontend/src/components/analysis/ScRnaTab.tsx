/**
 * ScRnaTab.tsx -- single-cell RNA analysis for Integrative_hub datasets
 * (default ccRCC_scRNA_ICB; the busy columns adapt to each dataset's own
 * clinical schema). Shown as an extra tab inside the analysis result card;
 * datasets without cell-level structure get an explanation.
 *
 * Layout (per design):
 *   - row 1: two UMAP panels side by side
 *       left  -- meta-cell overview (all cells downsampled); colour by
 *                cell type (top / sub), single-gene expression, or a
 *                multi-gene module signature
 *       right -- lineage sub-UMAP (re-clustered); shown only after a
 *                lineage is selected; same colouring modes
 *     (clinical variables never colour the UMAPs)
 *   - panel 2 (separate section): composition x clinical statistics
 *       2.1 sample-level celltype_sub fraction vs two-level clinical
 *           (scatter + OLS + 95% CI + Spearman rho/p)
 *       2.2 per-sample fraction by clinical group (box + jitter)
 *
 * Colours follow the per-tab palette from the AnalysisPage scheme picker:
 * discrete cell-type colours and the continuous expression ramp both switch
 * together, so every chart in the tab stays visually consistent.
 */
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Select, Space, Typography, Alert, Spin, Empty, Row, Col, Divider, Card, message, Tooltip, Switch,
} from 'antd';
import { QuestionCircleOutlined } from '@ant-design/icons';
import ReactECharts from 'echarts-for-react';
import * as echarts from 'echarts';
import { schemeColor, schemeRamp } from '../../utils/colorSchemes';
import { wrapWords } from '../../utils/analysisDisplay';
import {
  fetchScRnaMeta, fetchScRnaLineages, fetchScRnaSubUm,
  fetchScRnaFullUm,
  fetchScRnaMetaValues, fetchScRnaCellValues,
  fetchScRnaComposition, fetchScRnaCompositionGroup,
  fetchScRnaMetaQc, fetchScRnaStacked,
  ScRnaMetaCell, ScRnaLineage, ScRnaSubUm, ScRnaValues,
  ScRnaComposition, ScRnaCompositionGroup, ScRnaMetaQc,
} from '../../api';
import { SquareCard, GenePicker, SignaturePicker, ChartTools, BioNote } from './SpatialTab';
import { StackedComposition, MarkerHeatmap, GeneViolinPanel, exportSvgFromOption } from './ScRnaPanels';

const { Text, Title } = Typography;

// default semantic palette (Okabe-Ito extended) — used when the Default
// scheme is active; any picker scheme overrides it via schemeColor
const CT_PALETTE = ['#E69F00', '#56B4E9', '#009E73', '#F0E442', '#0072B2', '#D55E00',
  '#CC79A7', '#999999', '#661100', '#117733', '#66C2A5', '#FC8D62', '#8DA0CB'];

// continuous expression ramp (low -> high) when the Default scheme is active
const EXPR_RAMP: [string, string, string] = ['#f7fbff', '#9ecae1', '#08306b'];

const ECHARTS_FONT = "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";

/** Zoom-aware point size: grows by the inverse of the visible span (1x at
 *  full extent, up to MAX_ZOOM x) so zooming in magnifies the dots instead of
 *  stretching the axes — the same magnifier behaviour as the spatial tab. */
const MAX_ZOOM = 6;
const MINI = 140;                 // overview minimap size (px)
const MAX_SVG_POINTS = 20000;     // SVG export downsampling cap

const uniformSample = (n: number, cap: number): number[] => {
  const step = Math.max(1, Math.ceil(n / cap));
  const idx: number[] = [];
  for (let i = 0; i < n; i += step) idx.push(i);
  return idx;
};

/** Stratified downsampling for categorical plots: sample each category
 *  proportionally so rare subtypes stay visible in the exported SVG. */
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

/** UMAP scatter panel styled like the spatial tab: square axis-free plotting
 *  area, magnifier-style wheel zoom (two independent per-axis dataZooms plus
 *  a per-point size that grows with the zoom depth, capped at MAX_ZOOM), an
 *  overview minimap while zoomed, a legend band under categorical plots and
 *  PNG/SVG export. `values` are per-point colours (cat) or numbers (num);
 *  `labels` (optional) enrich the tooltip; `legendColors` pins the legend
 *  band colours when the labels don't carry the legend names verbatim.
 *  Large datasets render progressively (per-point colours survive; the
 *  ECharts `large` fast-path is avoided because it collapses every point to
 *  a single series colour and drops per-point symbolSize functions). */
const UmScatter: React.FC<{
  xs: number[]; ys: number[]; values: (string | number)[];
  mode: 'cat' | 'num'; title: string;
  legend?: string[]; legendColors?: Map<string, string>;
  symbolSize?: number | ((idx: number) => number);
  opacity?: number; labels?: (string | number)[];
  scheme?: string;
}> = ({ xs, ys, values, mode, title, legend, legendColors,
  symbolSize = 1.6, opacity = 1, labels, scheme }) => {
  const chartRef = useRef<any>(null);
  // current x/y dataZoom window (percent), tracked for the overview minimap
  type ViewBox = { sx0: number; sx1: number; sy0: number; sy1: number };
  const [viewBox, setViewBox] = useState<ViewBox>({ sx0: 0, sx1: 100, sy0: 0, sy1: 100 });
  const viewBoxRef = useRef(viewBox);
  viewBoxRef.current = viewBox;
  const factorRef = useRef(1);   // zoom depth (1..MAX_ZOOM) applied to symbolSize
  const isZoomed = viewBox.sx0 > 0.5 || viewBox.sx1 < 99.5 || viewBox.sy0 > 0.5 || viewBox.sy1 < 99.5;
  const dragRef = useRef<{ sx: number; sy: number; vb: ViewBox } | null>(null);

  // live props mirrored into refs so the stable datazoom handler reads fresh
  // values instead of re-binding closures on every render
  const symbolSizeRef = useRef(symbolSize); symbolSizeRef.current = symbolSize;
  const labelsRef = useRef(labels); labelsRef.current = labels;

  /** Range of a numeric array without spreading 100k+ elements (Math.min on
   *  a huge argument list overflows the engine's call stack). */
  const numRange = (arr: (string | number)[]) => {
    let min = Infinity, max = -Infinity;
    for (const v of arr) {
      const n = Number(v);
      if (n < min) min = n;
      if (n > max) max = n;
    }
    return { min, max };
  };

  const sizeOf = useCallback((factor: number, i: number): number => {
    const base = typeof symbolSizeRef.current === 'function'
      ? (symbolSizeRef.current as (i: number) => number)(i)
      : symbolSizeRef.current as number;
    return base * factor;
  }, []);

  // label -> colour map for the legend band under categorical plots
  const legendColor = useMemo(() => {
    const m = new Map<string, string>();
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

  // magnifier zoom: grow the point size with the inside-dataZoom span (capped
  // at MAX_ZOOM) so zooming in magnifies the dots rather than stretching the
  // axes. Bound on chart ready (NOT in a useEffect: on mount the chart
  // instance does not exist yet and a [xs]-keyed effect never re-runs,
  // leaving the listener unbound).
  const onChartReady = useCallback((inst: any) => {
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
      factorRef.current = Math.min(MAX_ZOOM, 100 / Math.max(1, span));
      try {
        inst.setOption({ series: [{ symbolSize: (v: any, p: any) => sizeOf(factorRef.current, p.dataIndex) }] });
      } catch { /* never let a chart update break the page */ }
    };
    inst.off('datazoom', onZoom);   // idempotent re-bind
    inst.on('datazoom', onZoom);
  }, [sizeOf]);

  const option = useMemo(() => {
    const data = xs.map((x, i) => mode === 'cat'
      ? { value: [x, ys[i], values[i]], itemStyle: { color: values[i] as string } }
      : { value: [x, ys[i], values[i] as number] });
    let min = 0, max = 1;
    if (mode === 'num') {
      ({ min, max } = numRange(values));
      if (min === max) { min -= 1; max += 1; }  // visualMap needs a non-zero span
    }
    const o: any = {
      animation: false,
      grid: { left: 2, right: 2, top: 2, bottom: 2 },
      tooltip: {
        trigger: 'item', confine: true,
        formatter: (p: any) => {
          const name = labelsRef.current ? ` · ${labelsRef.current[p.dataIndex]}` : '';
          const val = mode === 'cat' ? '' : `<br/>value = ${Number(p.value[2]).toFixed(3)}`;
          return `<b>${title}</b>${name}${val}`;
        },
      },
      // axis-free: hide all axes/grid, pin the range to the data so the
      // outermost points touch the canvas edges.
      xAxis: { type: 'value', show: false, min: 'dataMin', max: 'dataMax' },
      yAxis: { type: 'value', show: false, min: 'dataMin', max: 'dataMax' },
      // Two INDEPENDENT inside dataZooms (one per axis) — a single dataZoom
      // bound to both axes computes the wheel-zoom range from the first axis
      // only, so the y zoom is centred on the data middle instead of the
      // cursor and the plot looks stretched horizontally. minSpan caps the
      // zoom-in depth at MAX_ZOOM (~16.7% data window).
      dataZoom: [
        { type: 'inside', id: 'dzx', xAxisIndex: [0], zoomOnMouseWheel: true, moveOnMouseMove: true, minSpan: 100 / MAX_ZOOM },
        { type: 'inside', id: 'dzy', yAxisIndex: [0], zoomOnMouseWheel: true, moveOnMouseMove: true, minSpan: 100 / MAX_ZOOM },
      ],
      series: [{
        type: 'scatter', data,
        symbolSize: (v: any, p: any) => sizeOf(factorRef.current, p.dataIndex),
        itemStyle: { opacity },
        // the `large` fast-path collapses every point to one series colour
        // and drops per-point symbolSize; progressive rendering keeps the
        // per-point colours (subtype identity) while staying smooth on
        // 100k+ cells.
        large: false, largeThreshold: 2000,
        progressive: 3000, progressiveThreshold: 3000,
        emphasis: { scale: 1.6 },
      }],
    };
    if (mode === 'num') {
      o.visualMap = {
        min, max,
        dimension: 2, seriesIndex: 0, orient: 'vertical', right: 8, bottom: 8,
        itemWidth: 12, itemHeight: 70, precision: 2,
        textStyle: { fontSize: 9 },
        inRange: { color: schemeRamp(scheme, EXPR_RAMP) },
      };
    }
    return o;
  }, [xs, ys, values, mode, title, scheme, sizeOf]);

  // overview minimap: full-extent mini plot of all points + draggable window.
  // Downsampled (uniform stride) so a 194k-cell lineage stays smooth.
  const miniOption = useMemo(() => {
    const keep = uniformSample(xs.length, Math.min(20000, MAX_SVG_POINTS));
    const data = mode === 'cat'
      ? keep.map(i => ({ value: [xs[i], ys[i]], itemStyle: { color: String(values[i]) } }))
      : keep.map(i => [xs[i], ys[i], Number(values[i])]);
    const o: any = {
      animation: false,
      grid: { left: 0, right: 0, top: 0, bottom: 0 },
      xAxis: { type: 'value', show: false, min: 'dataMin', max: 'dataMax' },
      yAxis: { type: 'value', show: false, min: 'dataMin', max: 'dataMax' },
      series: [{
        type: 'scatter', data, symbolSize: 1.6,
        silent: true, tooltip: { show: false },
        progressive: 3000, progressiveThreshold: 3000,
      }],
    };
    if (mode === 'num') {
      const { min, max } = numRange(values);
      o.visualMap = {
        min: min === max ? min - 1 : min, max: min === max ? max + 1 : max,
        dimension: 2, seriesIndex: 0, show: false,
        inRange: { color: schemeRamp(scheme, EXPR_RAMP) },
      };
    }
    return o;
  }, [xs, ys, values, mode, scheme]);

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

  const fileName = `umap-${title.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}`;
  // SVG export via an offscreen svg-rendered instance, downsampled when huge,
  // reproducing the current zoom window (same view as the PNG export).
  const doExportSvg = () => {
    const src = chartRef.current;
    if (!src) return;
    try {
      const n = xs.length;
      const keep = n > MAX_SVG_POINTS
        ? (mode === 'cat' && labels
            ? stratifiedSample(n, MAX_SVG_POINTS, i => String(labels[i]))
            : uniformSample(n, MAX_SVG_POINTS))
        : null;
      const data: any[] = [];
      const pushPoint = (i: number) => {
        data.push(mode === 'cat'
          ? { value: [xs[i], ys[i], values[i]], itemStyle: { color: String(values[i]) } }
          : { value: [xs[i], ys[i], values[i]] });
      };
      if (keep) { for (const i of keep) pushPoint(i); }
      else { for (let i = 0; i < n; i++) pushPoint(i); }
      const vb = viewBoxRef.current;
      const dzx = { ...option.dataZoom[0], start: vb.sx0, end: vb.sx1 };
      const dzy = { ...option.dataZoom[1], start: vb.sy0, end: vb.sy1 };
      // keep the per-point size function when the data is NOT downsampled
      // (the left meta-cell overview: < MAX_SVG_POINTS, index mapping safe);
      // fall back to a flat base size for the downsampled export.
      const baseSize = typeof symbolSize === 'number' ? symbolSize : 1.6;
      const expSymbolSize = (keep || typeof symbolSize !== 'function')
        ? baseSize * factorRef.current
        : (v: any, p: any) => sizeOf(factorRef.current, p.dataIndex);
      const w = Math.max(400, Math.round(src.getWidth() || 800));
      const h = Math.max(400, Math.round(src.getHeight() || 800));
      const div = document.createElement('div');
      div.style.cssText = `position:absolute;left:-99999px;top:0;width:${w}px;height:${h}px;`;
      document.body.appendChild(div);
      let inst: any = null;
      try {
        inst = echarts.init(div, null, { renderer: 'svg' });
        inst.setOption({
          ...option,
          dataZoom: [dzx, dzy],
          series: [{ ...option.series[0], data, symbolSize: expSymbolSize }],
        }, { notMerge: true });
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
    }
  };

  return (
    <div style={{ position: 'relative' }}>
      <ChartTools getChart={() => chartRef.current} fileName={fileName} onExportSvg={doExportSvg} />
      {/* square plotting area — the canvas is driven by its width */}
      <div style={{ width: '100%', aspectRatio: '1 / 1' }}>
        <ReactECharts option={option} style={{ width: '100%', height: '100%' }}
          onChartReady={onChartReady} opts={{ locale: 'EN' }} />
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
      {mode === 'num' && (
        <div style={{ textAlign: 'right', fontSize: 11, color: '#8c8fa3', marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
          {(() => { const { min, max } = numRange(values); return `${min.toFixed(2)} – ${max.toFixed(2)}`; })()}
        </div>
      )}
    </div>
  );
};

/** Non-scRNA explanation card (bulk / spatial datasets). */
const NonScRna: React.FC<{ dataset: string }> = ({ dataset }) => (
  <div style={{ padding: '12px 4px' }}>
    <Alert
      type="info" showIcon
      message="This dataset has no single-cell (cell-level) transcriptomics data"
      description={
        <span>
          <Text code>{dataset}</Text> is a bulk / spatial dataset — scRNA analysis needs
          cell-level structure: per-cell UMAP coordinates, cell-type annotations and
          sparse expression. Only Integrative Hub single-cell datasets (e.g.{' '}
          <Text code>ccRCC_scRNA_ICB</Text>) support this tab.
        </span>
      }
    />
  </div>
);

/** Inline question-mark tooltip (same pattern as AnalysisPage.HelpTip). */
const HelpTip: React.FC<{ text: string }> = ({ text }) => (
  <Tooltip title={text}>
    <QuestionCircleOutlined style={{ fontSize: 12, color: '#8c8fa3', cursor: 'help', marginLeft: 4 }} />
  </Tooltip>
);

type ColorMode = 'celltype' | 'gene' | 'sig' | 'qc';

// QC metrics available as a meta-cell colouring mode (means of the cells
// aggregated into each meta-cell)
const QC_METRICS = ['n_counts', 'n_genes', 'percent_mt', 'percent_rb'];
const QC_LABELS: Record<string, string> = {
  n_counts: 'UMI counts', n_genes: 'Genes detected',
  percent_mt: '% mitochondrial', percent_rb: '% ribosomal',
};

/** Categorical palette map for a list of names (per-tab scheme-aware). */
const palOf = (scheme: string | undefined, names: string[]) => {
  const m = new Map<string, string>();
  names.forEach((n, i) => m.set(n, schemeColor(scheme, i, CT_PALETTE[i % CT_PALETTE.length])));
  return m;
};

/** Left panel: meta-cell UMAP overview. All left-side state is local, so the
 *  right panel's changes never touch it; the only external input besides
 *  dataset/scheme is `highlightLineage` (driven by the right panel's lineage
 *  picker, gated by the local Link switch). Scatter props are memoised so an
 *  unrelated re-render (e.g. the loading spinner) does not rebuild the chart. */
const MetaCellPanel: React.FC<{
  dataset: string; scheme?: string;
  metaCells: ScRnaMetaCell[]; qcData: ScRnaMetaQc | null;
  highlightLineage?: string;
  onGeneChange?: (g: string) => void;
}> = React.memo(({ dataset, scheme, metaCells, qcData, highlightLineage, onGeneChange }) => {
  const [modeL, setModeL] = useState<ColorMode>('celltype');
  const [ctLevelL, setCtLevelL] = useState<'top' | 'sub'>('top');
  const [geneL, setGeneL] = useState('');
  const [sigL, setSigL] = useState<string[]>([]);
  const [valsL, setValsL] = useState<ScRnaValues | null>(null);
  const [loadingL, setLoadingL] = useState(false);
  const [qcMetric, setQcMetric] = useState('n_counts');
  const [linkOn, setLinkOn] = useState(true);   // highlight the right panel's lineage

  // report the selected gene upward so panel 1.3 can follow it
  useEffect(() => { onGeneChange?.(geneL); }, [geneL, onGeneChange]);

  // ── numeric values (gene / signature) ──
  useEffect(() => {
    if (modeL === 'celltype') { setValsL(null); return; }
    const genes = modeL === 'gene' ? (geneL ? [geneL] : []) : sigL;
    if (!genes.length) { setValsL(null); return; }
    let stale = false;
    setLoadingL(true); setValsL(null);
    fetchScRnaMetaValues(dataset, genes, modeL === 'gene' ? 'expr' : 'module')
      .then(r => { if (!stale) setValsL(r); })
      .catch(() => { if (!stale) message.error('Failed to load meta-cell values'); })
      .finally(() => { if (!stale) setLoadingL(false); });
    return () => { stale = true; };
  }, [dataset, modeL, geneL, sigL.join('|')]);

  const topNames = useMemo(() => Array.from(new Set(metaCells.map(m => m.celltype_top))), [metaCells]);
  const subNames = useMemo(() => Array.from(new Set(metaCells.map(m => m.celltype_sub))), [metaCells]);
  const colorOf = useCallback(
    (map: Map<string, string>, k: string) => map.get(k) || '#ddd', []);

  const linking = linkOn && !!highlightLineage;
  const leftValues = useMemo(() => {
    if (modeL === 'celltype') {
      const names = ctLevelL === 'top' ? topNames : subNames;
      const m = palOf(scheme, names);
      const hl = linking ? highlightLineage : undefined;
      return {
        values: metaCells.map(c => (hl && c.lineage !== hl)
          ? '#f0f0f0'
          : colorOf(m, ctLevelL === 'top' ? c.celltype_top : c.celltype_sub)),
        legend: names, legendColors: m, num: false,
      };
    }
    if (!valsL) return { values: [] as string[], legend: [] as string[], legendColors: undefined, num: false };
    if (modeL === 'gene' && valsL.expr) {
      const g = Object.keys(valsL.expr).find(k => k.toUpperCase() === geneL.toUpperCase());
      if (!g) return { values: [] as string[], legend: [] as string[], legendColors: undefined, num: false };
      const d = valsL.expr[g];
      return { values: metaCells.map(m => d[m.id] ?? 0), legend: [], legendColors: undefined, num: true };
    }
    if (modeL === 'sig' && valsL.scores) {
      return { values: metaCells.map(m => valsL.scores![m.id] ?? 0), legend: [], legendColors: undefined, num: true };
    }
    if (modeL === 'qc' && qcData) {
      const d = (qcData.metrics as Record<string, Record<number, number>>)[qcMetric] || {};
      return { values: metaCells.map(m => d[m.id] ?? 0), legend: [], legendColors: undefined, num: true };
    }
    return { values: [] as string[], legend: [] as string[], legendColors: undefined, num: false };
  }, [modeL, ctLevelL, topNames, subNames, colorOf, metaCells, valsL, geneL, qcData, qcMetric, linking, highlightLineage, scheme]);

  // stable scatter props: unrelated internal re-renders never rebuild the chart
  const scatterXs = useMemo(() => metaCells.map(m => m.x), [metaCells]);
  const scatterYs = useMemo(() => metaCells.map(m => m.y), [metaCells]);
  const scatterLabels = useMemo(() => metaCells.map(m => `${m.celltype_sub} · ${m.n_cells} cells`), [metaCells]);
  const scatterSize = useCallback(
    (i: number) => 1 + Math.min(2.6, Math.sqrt(metaCells[i].n_cells) * 0.42), [metaCells]);

  const totalCells = metaCells.reduce((s, m) => s + m.n_cells, 0);
  return (
    <SquareCard title={<span>1.1 — Meta-cell UMAP Overview <HelpTip text="Method: transcriptionally similar cells are aggregated into meta-cells; one dot per meta-cell, dot size scales with the number of cells. Switch colour between cell type, a single gene (log1p expression), a multi-gene module signature or a QC metric. Source: the single-cell transcriptomics database of the Integrative Hub." /></span>}>
      <Space wrap size={8} style={{ marginBottom: 6 }}>
        <Space size={4} style={{ whiteSpace: 'nowrap' }}>
          <Text style={{ fontSize: 12 }}>Colour by</Text>
          <Select size="small" style={{ minWidth: 145 }} value={modeL} onChange={setModeL}
            options={[
              { value: 'celltype', label: 'Cell type' },
              { value: 'gene', label: 'Gene expression' },
              { value: 'sig', label: 'Signature (module)' },
              { value: 'qc', label: 'QC metric' },
            ]} />
        </Space>
        {modeL === 'celltype' && (
          <Select size="small" value={ctLevelL} onChange={setCtLevelL}
            options={[{ value: 'top', label: 'Top cell type' }, { value: 'sub', label: 'Sub cell type' }]} />
        )}
        {modeL === 'gene' && (
          <div style={{ width: 180 }}><GenePicker dataset={dataset} value={geneL} onChange={setGeneL} placeholder="e.g. VHL" /></div>
        )}
        {modeL === 'sig' && (
          <div style={{ width: 260 }}><SignaturePicker dataset={dataset} genes={sigL} onChange={setSigL} /></div>
        )}
        {modeL === 'qc' && (
          <Select size="small" value={qcMetric} onChange={setQcMetric}
            options={QC_METRICS.map(m => ({ value: m, label: QC_LABELS[m] }))} />
        )}
        <Space size={4} style={{ whiteSpace: 'nowrap' }}>
          <Switch size="small" checked={linkOn} onChange={setLinkOn} />
          <Text style={{ fontSize: 11, color: '#8c8fa3' }}>link to right lineage</Text>
        </Space>
        {loadingL && <Spin size="small" />}
      </Space>
      {metaCells.length > 0 && leftValues.values.length > 0 ? (
        <UmScatter xs={scatterXs} ys={scatterYs}
          values={leftValues.values as (string | number)[]}
          mode={leftValues.num ? 'num' : 'cat'}
          title={modeL === 'celltype' ? 'Cell type' : modeL === 'gene' ? geneL
            : modeL === 'sig' ? 'Module score' : QC_LABELS[qcMetric]}
          legend={leftValues.legend}
          legendColors={leftValues.legendColors}
          labels={scatterLabels}
          symbolSize={scatterSize}
          scheme={scheme} />
      ) : (
        <Empty description={modeL === 'celltype' ? 'No meta-cells' : modeL === 'gene' ? 'Type a gene symbol to colour meta-cells by its expression' : modeL === 'sig' ? 'Add ≥ 2 genes to compute a per-meta-cell module score' : 'QC data not available'} style={{ padding: 40 }} />
      )}
      <BioNote text="Each dot aggregates transcriptionally similar cells (size = cell count); coherent same-colour clusters are real cell-type domains. Meaningful genes form coherent expression patches; noise-like random colouring suggests the gene has no clear cell-type preference." />
      <Text type="secondary" style={{ fontSize: 11 }}>
        {metaCells.length.toLocaleString()} meta-cells covering {totalCells.toLocaleString()} cells — magnifier zoom with the mouse wheel, drag to pan
        {linking && <> · highlighting <Text strong style={{ color: schemeColor(scheme, 0, '#1677ff') }}>{highlightLineage}</Text></>}
      </Text>
    </SquareCard>
  );
});

/** Right panel: lineage UMAP (re-clustered or full-dataset projection). The
 *  selected lineage is lifted to the parent (`value`/`onChange`) so the left
 *  panel can highlight it; every other right-side state is local. */
const LineagePanel: React.FC<{
  dataset: string; scheme?: string;
  lineages: ScRnaLineage[];
  value?: string; onChange: (v?: string) => void;
  onGeneChange?: (g: string) => void;
}> = React.memo(({ dataset, scheme, lineages, value: lineage, onChange: setLineage, onGeneChange }) => {
  const [proj, setProj] = useState<'re' | 'full'>('re'); // re-clustered vs full-dataset UMAP
  const [subCache, setSubCache] = useState<Record<string, ScRnaSubUm>>({});
  const [fullCache, setFullCache] = useState<Record<string, ScRnaSubUm>>({});
  const [subData, setSubData] = useState<ScRnaSubUm | null>(null);
  const [modeR, setModeR] = useState<ColorMode>('celltype');
  const [geneR, setGeneR] = useState('');
  const [sigR, setSigR] = useState<string[]>([]);
  const [valsR, setValsR] = useState<ScRnaValues | null>(null);
  const [loadingR, setLoadingR] = useState(false);

  // report the selected gene upward so panel 1.3 can follow it
  useEffect(() => { onGeneChange?.(geneR); }, [geneR, onGeneChange]);

  // caches are read through refs so the load effect does not re-run on every
  // cache write (keyed on dataset+lineage+proj only); reset when the dataset
  // changes so a re-selected lineage name never serves another dataset's coords
  const subCacheRef = useRef(subCache); subCacheRef.current = subCache;
  const fullCacheRef = useRef(fullCache); fullCacheRef.current = fullCache;
  const prevDataset = useRef(dataset);
  useEffect(() => {
    if (prevDataset.current !== dataset) {
      prevDataset.current = dataset;
      setSubCache({}); setFullCache({}); setSubData(null); setValsR(null);
    }
  }, [dataset]);

  // ── UMAP coords on lineage/projection change (cached per mode) ──
  useEffect(() => {
    if (!lineage) { setSubData(null); return; }
    const cache = proj === 're' ? subCacheRef.current : fullCacheRef.current;
    if (cache[lineage]) { setSubData(cache[lineage]); return; }
    let stale = false;
    setLoadingR(true);
    const req = proj === 're'
      ? fetchScRnaSubUm(dataset, lineage)
      : fetchScRnaFullUm(dataset, lineage);
    req.then(r => {
        if (stale) return;
        if (proj === 're') setSubCache(prev => ({ ...prev, [lineage]: r }));
        else setFullCache(prev => ({ ...prev, [lineage]: r }));
        setSubData(r);
      })
      .catch(() => { if (!stale) message.error('Failed to load sub-UMAP'); })
      .finally(() => { if (!stale) setLoadingR(false); });
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- caches read via refs
  }, [dataset, lineage, proj]);

  // ── numeric values (gene / signature) ──
  useEffect(() => {
    if (!lineage || modeR === 'celltype') { setValsR(null); return; }
    const genes = modeR === 'gene' ? (geneR ? [geneR] : []) : sigR;
    if (!genes.length) { setValsR(null); return; }
    let stale = false;
    setLoadingR(true); setValsR(null);
    fetchScRnaCellValues(dataset, lineage, genes, modeR === 'gene' ? 'expr' : 'module')
      .then(r => { if (!stale) setValsR(r); })
      .catch(() => { if (!stale) message.error('Failed to load cell values'); })
      .finally(() => { if (!stale) setLoadingR(false); });
    return () => { stale = true; };
  }, [dataset, lineage, modeR, geneR, sigR.join('|')]);

  const colorOf = useCallback(
    (map: Map<string, string>, k: string) => map.get(k) || '#ddd', []);

  const rightValues = useMemo(() => {
    if (!subData) return { values: [] as string[], legend: [] as string[], num: false };
    if (modeR === 'celltype') {
      const names = subData.sub_names;
      const m = palOf(scheme, names);
      return {
        values: subData.subs.map(s => colorOf(m, names[s] ?? '')),
        legend: names, num: false,
      };
    }
    if (!valsR) return { values: [] as string[], legend: [] as string[], num: false };
    if (modeR === 'gene' && valsR.expr) {
      const g = Object.keys(valsR.expr).find(k => k.toUpperCase() === geneR.toUpperCase());
      if (!g) return { values: [] as string[], legend: [] as string[], num: false };
      const d = valsR.expr[g];
      return { values: subData.cell_ids.map(id => d[id] ?? 0), legend: [], num: true };
    }
    if (modeR === 'sig' && valsR.scores) {
      return { values: subData.cell_ids.map(id => valsR.scores![id] ?? 0), legend: [], num: true };
    }
    return { values: [] as string[], legend: [] as string[], num: false };
  }, [subData, modeR, valsR, geneR, colorOf, scheme]);

  // stable scatter props so unrelated re-renders never rebuild the chart
  const scatterXs = useMemo(() => subData?.xs ?? [], [subData]);
  const scatterYs = useMemo(() => subData?.ys ?? [], [subData]);
  const scatterLabels = useMemo(
    () => subData ? subData.subs.map(s => subData.sub_names[s] ?? '') : [], [subData]);

  return (
    <SquareCard title={<span>1.2 — Lineage UMAP <HelpTip text="Two projections of one lineage's cells. Method: Re-clustered UMAP projects every cell of the lineage separately (e.g. all T cells) in a fresh UMAP, resolving subtypes hidden in the overview; Full-dataset UMAP places the same cells on the global UMAP, sharing the coordinate system of the left meta-cell overview so the two panels can be compared positionally. Source: the single-cell transcriptomics database of the Integrative Hub. Clinical variables are intentionally not offered as colours — the readout here is purely transcriptional." /></span>}>
      <Space wrap size={8} style={{ marginBottom: 6 }}>
        <Space size={4} style={{ whiteSpace: 'nowrap' }}>
          <Text style={{ fontSize: 12 }}>Lineage</Text>
          <Select size="small" style={{ minWidth: 150 }} showSearch optionFilterProp="label"
            placeholder="Select a lineage" allowClear
            value={lineage} onChange={setLineage}
            options={lineages.map(l => ({
              value: l.lineage,
              label: `${l.lineage} · ${l.n_cells.toLocaleString()} cells · ${l.n_sub} subtypes`,
            }))} />
        </Space>
        <Space size={4} style={{ whiteSpace: 'nowrap' }}>
          <Text style={{ fontSize: 12 }}>Projection</Text>
          <Select size="small" value={proj} onChange={setProj}
            options={[
              { value: 're', label: 'Re-clustered UMAP' },
              { value: 'full', label: 'Full-dataset UMAP' },
            ]} />
        </Space>
        {subData && (
          <>
            <Space size={4} style={{ whiteSpace: 'nowrap' }}>
              <Text style={{ fontSize: 12 }}>Colour by</Text>
              <Select size="small" value={modeR} onChange={setModeR}
                options={[
                  { value: 'celltype', label: 'Cell type' },
                  { value: 'gene', label: 'Gene expression' },
                  { value: 'sig', label: 'Signature (module)' },
                ]} />
            </Space>
            {modeR === 'gene' && (
              <div style={{ width: 180 }}><GenePicker dataset={dataset} value={geneR} onChange={setGeneR} placeholder="e.g. CD8A" /></div>
            )}
            {modeR === 'sig' && (
              <div style={{ width: 260 }}><SignaturePicker dataset={dataset} genes={sigR} onChange={setSigR} /></div>
            )}
          </>
        )}
        {loadingR && <Spin size="small" />}
      </Space>
      {subData && rightValues.values.length > 0 ? (
        <UmScatter xs={scatterXs} ys={scatterYs}
          values={rightValues.values as (string | number)[]}
          mode={rightValues.num ? 'num' : 'cat'}
          title={modeR === 'celltype' ? 'Sub cell type' : modeR === 'gene' ? geneR : 'Module score'}
          legend={rightValues.legend}
          labels={scatterLabels}
          symbolSize={subData.n_cells > 60000 ? 2 : 3}
          opacity={0.55}
          scheme={scheme} />
      ) : (
        <Empty description={lineage ? 'Loading UMAP…' : 'Select a lineage to view its cells — re-clustered or on the full-dataset UMAP, each cell plotted individually'} style={{ padding: 40 }} />
      )}
      {subData && (
        <BioNote text="Subtype colours reveal the lineage's internal structure (e.g. exhausted vs effector T cells separate into distinct branches). The full-dataset projection shows where these cells sit within the whole tumour ecosystem." />
      )}
      {subData && (
        <Text type="secondary" style={{ fontSize: 11 }}>
          {subData.n_cells.toLocaleString()} cells · {subData.sub_names.length} subtypes · {proj === 're' ? 're-clustered UMAP' : 'full-dataset UMAP (same coordinates as the meta-cell overview)'} — magnifier zoom with the mouse wheel, drag to pan
        </Text>
      )}
    </SquareCard>
  );
});

export const ScRnaTab: React.FC<{ dataset: string; scheme?: string }> = ({ dataset, scheme }) => {
  const [status, setStatus] = useState<'loading' | 'ready' | 'nonscrna' | 'error'>('loading');
  const [err, setErr] = useState('');
  const [metaCells, setMetaCells] = useState<ScRnaMetaCell[]>([]);
  const [qcData, setQcData] = useState<ScRnaMetaQc | null>(null);
  const [lineages, setLineages] = useState<ScRnaLineage[]>([]);
  // the one cross-panel state: the right panel's selected lineage drives the
  // left panel's highlight; nothing else is shared
  const [lineage, setLineage] = useState<string | undefined>(undefined);

  // panel-2 statistics (local to the parent, 2.1/2.2 sub-panels); the
  // clinical axes and the default cell type are reseeded to the dataset's
  // own values on every dataset switch (seeded only once `status` is ready,
  // so these stays together with the options)
  const [statCt, setStatCt] = useState('CXCL13+ CD8 Tex');
  const [statClin, setStatClin] = useState('');
  const [grpCt, setGrpCt] = useState('CXCL13+ CD8 Tex');
  const [grpClin, setGrpClin] = useState('');
  // dataset-specific clinical columns (options for every clinical axis in the
  // tab, incl. the 3.1/3.2 panels via props); derived from composition_stacked
  const [clinCols, setClinCols] = useState<string[]>([]);

  // genes selected in 1.1 / 1.2 (reported up by the panels) drive panel 1.3;
  // they do NOT re-render the memoised panels themselves
  const [geneL, setGeneL] = useState('');
  const [geneR, setGeneR] = useState('');

  // ── bootstrap: meta-cells + QC + lineages + clinical columns once per
  //    dataset (also detects non-scRNA datasets via the 404) ──
  useEffect(() => {
    let stale = false;
    setStatus('loading');
    setMetaCells([]); setLineages([]); setQcData(null); setLineage(undefined);
    setClinCols([]);
    Promise.all([
      fetchScRnaMeta(dataset).then(r => r.metacells),
      fetchScRnaLineages(dataset).then(r => r.lineages),
      fetchScRnaMetaQc(dataset).catch(() => null),
      fetchScRnaStacked(dataset).catch(() => null),
    ])
      .then(([mc, lg, qc, st]) => {
        if (stale) return;
        setMetaCells(mc); setLineages(lg); setQcData(qc);
        // clinical axes = the dataset's own samples columns, in DB order,
        // filtered to columns that can actually be analysed (>= 4 annotated
        // samples, >= 2 distinct values, and no skewed distribution: every
        // categorical group needs >= 2 samples; continuous columns just need
        // two distinct values) so skewed variables are hidden instead of
        // offered with a misleading single-sample group
        const cols: string[] = [];
        if (st?.samples.length && st.clin) {
          const first = st.samples[0].sample_id;
          cols.push(...Object.keys(st.clin[first] ?? {}));
        }
        const usable = cols.filter(c => {
          const cnt = new Map<string, number>();
          let n = 0;
          for (const s of st!.samples) {
            const v = st!.clin[s.sample_id]?.[c];
            const t = v == null ? '' : String(v).trim();
            if (!t) continue;
            cnt.set(t, (cnt.get(t) || 0) + 1);
            n++;
          }
          if (n < 4 || cnt.size < 2) return false;
          const numeric = [...cnt.keys()].every(v => !Number.isNaN(Number(v)));
          if (numeric) return true;
          return Math.min(...cnt.values()) >= 2;
        });
        setClinCols(usable);
        if (usable.length > 0) {
          const twoLevel = usable.filter(c => {
            const seen = new Set<string>();
            for (const s of st!.samples) {
              const v = st!.clin[s.sample_id]?.[c];
              const t = v == null ? '' : String(v).trim();
              if (t) seen.add(t);
              if (seen.size > 2) break;
            }
            return seen.size === 2;
          });
          const seed = twoLevel[0] ?? cols[0];
          setStatClin(seed); setGrpClin(seed);
        } else {
          setStatClin(''); setGrpClin('');
        }
        // keep the default cell type on one that actually exists here
        // ('CXCL13+ CD8 Tex' is ccRCC-specific)
        const subs = Array.from(new Set((lg ?? []).flatMap(l => l.subs)));
        if (subs.length > 0) {
          const ct = subs.includes(statCt) ? statCt : subs.sort()[0];
          setStatCt(ct); setGrpCt(ct);
        }
        setStatus('ready');
      })
      .catch(e => {
        if (stale) return;
        if (e?.response?.status === 404) setStatus('nonscrna');
        else { setStatus('error'); setErr(String(e?.message || e)); }
      });
    return () => { stale = true; };
  }, [dataset]);

  if (status === 'loading') return <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>;
  if (status === 'error') return <Alert type="error" message="scRNA analysis unavailable" description={err} />;
  if (status === 'nonscrna') return <NonScRna dataset={dataset} />;

  const allSubs = Array.from(new Set(lineages.flatMap(l => l.subs))).sort();

  return (
    <div>
      {/* ── row 1: two UMAP panels (stretch so both cards share one height) ── */}
      <Row gutter={[12, 12]} align="stretch">
        <Col span={12}>
          <MetaCellPanel dataset={dataset} scheme={scheme} metaCells={metaCells}
            qcData={qcData} highlightLineage={lineage} onGeneChange={setGeneL} />
        </Col>
        <Col span={12}>
          <LineagePanel dataset={dataset} scheme={scheme} lineages={lineages}
            value={lineage} onChange={setLineage} onGeneChange={setGeneR} />
        </Col>
      </Row>

      {/* ── 1.3: gene expression by cell type (violin) — follows the gene
             picked in 1.1 / 1.2; hidden when neither picked a gene ── */}
      {(geneL || geneR) && (
        <Row gutter={[12, 12]} style={{ marginTop: 12 }}>
          <Col span={24}>
            <Card size="small" title={<span style={{ fontSize: 13 }}>1.3 — Gene expression by cell type (violin) <HelpTip text="Method: each cell type's log1p expression levels among its expressing cells are summarised as a Gaussian-KDE density curve (violin); the horizontal bar is the median and the x-axis label shows the % of the group's cells that express the gene. Follows the gene selected in 1.1 / 1.2; sub cell types are shown for the lineage selected in 1.2. Source: the single-cell transcriptomics database of the Integrative Hub." /></span>}>
              <GeneViolinPanel dataset={dataset} scheme={scheme}
                geneL={geneL} geneR={geneR} lineage={lineage} />
            </Card>
          </Col>
        </Row>
      )}

      {/* ── panel 2: composition x clinical statistics ── */}
      <Divider />
      <Title level={5} style={{ fontSize: 14 }}>Composition × Clinical Statistics</Title>

      {/* 2.1 + 2.2 side by side (stack on narrow screens) */}
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={12}>
          <Card size="small" style={{ height: '100%' }} title={<span style={{ fontSize: 13 }}>2.1 — Sample-level cell-type fraction vs clinical (Spearman) <HelpTip text="Method: each sample's cell-type fraction (computed from per-sample cell-type counts) is plotted against a two-level clinical variable; the Spearman rank correlation rho and its p-value quantify the association. The line is a linear-fit approximation for visual trend only (with 95% CI) — with a binary clinical variable it is a linear-probability fit, not a logistic model. P-values are unadjusted single-test values (exploratory, not multiple-testing corrected). Source: the single-cell transcriptomics database of the Integrative Hub." /></span>}>
            <Space wrap size={8} style={{ marginBottom: 6 }}>
              <Text style={{ fontSize: 12 }}>Cell type</Text>
              <Select size="small" showSearch optionFilterProp="label" style={{ width: 220 }} popupMatchSelectWidth={false} value={statCt} onChange={setStatCt}
                options={allSubs.map(c => ({ value: c, label: c }))} />
              <Text style={{ fontSize: 12 }}>Clinical</Text>
              <Select size="small" style={{ width: 150 }} value={statClin} onChange={setStatClin}
                options={clinCols.map(c => ({ value: c, label: c }))} />
            </Space>
            <CompositionStat dataset={dataset} celltype={statCt} clin={statClin} scheme={scheme} />
            <BioNote text="Asks whether a cell type's abundance tracks a clinical variable (e.g. more exhausted T cells in non-responders would suggest a checkpoint-driven T-cell fate)." />
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card size="small" style={{ height: '100%' }} title={<span style={{ fontSize: 13 }}>2.2 — Cell-type fraction by clinical group (box + jitter) <HelpTip text="Method: each sample's cell-type fraction is grouped by a clinical variable and shown as a boxplot (median / quartiles / whiskers) with one jittered dot per sample. Source: the single-cell transcriptomics database of the Integrative Hub." /></span>}>
            <Space wrap size={8} style={{ marginBottom: 6 }}>
              <Text style={{ fontSize: 12 }}>Cell type</Text>
              <Select size="small" showSearch optionFilterProp="label" style={{ width: 220 }} popupMatchSelectWidth={false} value={grpCt} onChange={setGrpCt}
                options={allSubs.map(c => ({ value: c, label: c }))} />
              <Text style={{ fontSize: 12 }}>Clinical</Text>
              <Select size="small" style={{ width: 150 }} value={grpClin} onChange={setGrpClin}
                options={clinCols.map(c => ({ value: c, label: c }))} />
            </Space>
            <GroupChart dataset={dataset} celltype={grpCt} clin={grpClin} scheme={scheme} />
            <BioNote text="Shows whether a cell type's abundance shifts between clinical groups (e.g. higher CD8 effector fraction in responders would support an immune-active tumour phenotype)." />
          </Card>
        </Col>
      </Row>

      {/* ── panel 3: composition overview + marker genes ── */}
      <Divider />
      <Title level={5} style={{ fontSize: 14 }}>Cell Composition & Marker Expression</Title>

      <Row gutter={[12, 12]}>
        <Col span={24}>
          <Card size="small" title={<span style={{ fontSize: 13 }}>3.1 — Sample cell-type composition (stacked) <HelpTip text="Method: each sample's cell-type fraction (per-sample cell-type counts) is drawn as one stacked bar; switch between the lineage level (7 classes) and one lineage's subtypes, and re-order the samples by a clinical variable. Source: the single-cell transcriptomics database of the Integrative Hub." /></span>}>
            <StackedComposition dataset={dataset} scheme={scheme} clinCols={clinCols} />
          </Card>
        </Col>
      </Row>
      <Row gutter={[12, 12]} style={{ marginTop: 12 }}>
        <Col span={24}>
          <Card size="small" title={<span style={{ fontSize: 13 }}>3.2 — Marker genes × samples (heatmap) <HelpTip text="Method: for each cell type the top marker genes are found by meta-cell-level enrichment (mean log1p of the type vs the rest of the dataset, requiring ≥10% of the type's meta-cells to express the gene), then tested with a one-sided Wilcoxon rank-sum (type vs rest, direction pre-specified by the enrichment gate) and Benjamini-Hochberg FDR within the type — the panel ranks by adjusted significance. Each column is a marker gene (coloured by its cell type) and each row is a sample's mean log1p expression over ALL its cells (non-expressing cells count as 0), so the heatmap's colour scale differs from the enrichment fold-change used for ranking — a rare-cell-type marker can rank high yet look dim on the heatmap. Samples ordered by a clinical group. Source: the single-cell transcriptomics database of the Integrative Hub." /></span>}>
            <MarkerHeatmap dataset={dataset} scheme={scheme} clinCols={clinCols} />
          </Card>
        </Col>
      </Row>
    </div>
  );
};

/** 2.1: scatter + OLS fit + 95% CI + rho/p legend (first quadrant). */
const CompositionStat: React.FC<{ dataset: string; celltype: string; clin: string; scheme?: string }> =
  ({ dataset, celltype, clin, scheme }) => {
    const [res, setRes] = useState<ScRnaComposition | null>(null);
    const [loading, setLoading] = useState(false);
    const [err, setErr] = useState('');
    const chartRef = useRef<any>(null);

    useEffect(() => {
      let stale = false;
      setLoading(true); setErr(''); setRes(null);
      fetchScRnaComposition(dataset, celltype, clin)
        .then(r => { if (!stale) setRes(r); })
        .catch(e => { if (!stale) setErr(e?.response?.data?.detail || 'not computable'); })
        .finally(() => { if (!stale) setLoading(false); });
      return () => { stale = true; };
    }, [dataset, celltype, clin]);

    if (loading) return <div style={{ padding: 30, textAlign: 'center' }}><Spin /></div>;
    if (err) return <Text type="secondary" style={{ fontSize: 12 }}>{err}</Text>;
    if (!res) return <Empty description="No data" style={{ padding: 30 }} />;

    const fitC = schemeColor(scheme, 0, '#1677ff');
    const ptC = schemeColor(scheme, 1, '#333');
    const option = {
      animation: false,
      grid: { left: 54, right: 16, top: 34, bottom: 40 },
      legend: { show: false },
      tooltip: { trigger: 'item', confine: true, formatter: (p: any) => `${celltype} fraction = ${Number(p.value[0]).toFixed(4)}<br/>${clin} = ${Number(p.value[1]).toFixed(2)}` },
      xAxis: { type: 'value', name: `${celltype} fraction`, nameLocation: 'middle', nameGap: 30, nameTextStyle: { fontSize: 13, color: '#000' }, axisLabel: { fontSize: 12, color: '#000' }, axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { show: true } },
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
          name: 'samples', type: 'scatter',
          data: res.points.map(p => [p.x, p.y]),
          symbolSize: 7, itemStyle: { color: ptC, opacity: 0.9 }, z: 3,
        },
      ],
      graphic: [
        {
          type: 'group', left: 10, top: 6, z: 10,
          children: [
            { type: 'text', style: { text: `Spearman ρ = ${res.rho}`, fontSize: 13, fill: '#000', fontFamily: ECHARTS_FONT, fontWeight: 600 } },
            { type: 'text', style: { text: `p = ${res.p < 0.0001 ? res.p.toExponential(2) : res.p.toFixed(4)} · n = ${res.n}`, fontSize: 12, fill: '#000', y: 17, fontFamily: ECHARTS_FONT } },
          ],
        },
      ],
    };
    return (
      <div style={{ position: 'relative' }}>
        <ChartTools getChart={() => chartRef.current} fileName="scrna-composition-clin"
          onExportSvg={() => exportSvgFromOption(option, 'scrna-composition-clin', 800, 320)} />
        <ReactECharts option={option} style={{ width: '100%', height: 320 }}
          onChartReady={(inst: any) => { chartRef.current = inst; }}
          opts={{ locale: 'EN' }} notMerge />
      </div>
    );
  };

/** 2.2: per-sample fraction by clinical group, box + jitter (each group gets
 *  its own palette colour; the default palette is the Okabe-Ito blue). */
const GroupChart: React.FC<{ dataset: string; celltype: string; clin: string; scheme?: string }> =
  ({ dataset, celltype, clin, scheme }) => {
    const [res, setRes] = useState<ScRnaCompositionGroup | null>(null);
    const [loading, setLoading] = useState(false);
    const [err, setErr] = useState('');
    const chartRef = useRef<any>(null);

    useEffect(() => {
      let stale = false;
      setLoading(true); setErr(''); setRes(null);
      fetchScRnaCompositionGroup(dataset, celltype, clin)
        .then(r => { if (!stale) setRes(r); })
        .catch(e => { if (!stale) setErr(e?.response?.data?.detail || 'not computable'); })
        .finally(() => { if (!stale) setLoading(false); });
      return () => { stale = true; };
    }, [dataset, celltype, clin]);

    if (loading) return <div style={{ padding: 30, textAlign: 'center' }}><Spin /></div>;
    if (err) return <Text type="secondary" style={{ fontSize: 12 }}>{err}</Text>;
    if (!res || !res.slides.length) return <Empty description="No data" style={{ padding: 30 }} />;

    const levels = Array.from(new Set(res.slides.map(s => s.group || 'NA')));
    const cats = levels.map(l => ({
      name: l,
      data: res.slides.filter(s => (s.group || 'NA') === l).map(s => s.value).filter((v): v is number => typeof v === 'number' && Number.isFinite(v)),
    }));
    const jitter: any[] = [];
    cats.forEach((c, ci) => c.data.forEach(v => {
      jitter.push({ value: [ci, v], itemStyle: { color: schemeColor(scheme, ci, CT_PALETTE[ci % CT_PALETTE.length]), opacity: 0.85 } });
    }));

    const option = {
      animation: false,
      grid: { left: 54, right: 16, top: 30, bottom: 40 },
      tooltip: { trigger: 'item', confine: true, formatter: (p: any) => `${p.seriesName}: ${Number(p.value[1]).toFixed(4)}` },
      xAxis: { type: 'category', data: cats.map(c => c.name), name: clin, nameLocation: 'middle', nameGap: 30, nameTextStyle: { fontSize: 13, color: '#000' }, axisLabel: { fontSize: 12, color: '#000', formatter: (v: string) => wrapWords(v) }, axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { alignWithLabel: true } },
      yAxis: { type: 'value', name: `${celltype} fraction`, nameLocation: 'middle', nameGap: 40, nameTextStyle: { fontSize: 13, rotate: 90, color: '#000' }, axisLabel: { fontSize: 12, color: '#000' }, axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { show: true } },
      series: [
        {
          name: 'box', type: 'boxplot',
          // a box from fewer than 5 samples is statistically meaningless —
          // keep the slot for axis alignment but draw nothing (an explicit
          // null entry crashes the echarts boxplot layout), and let the
          // jitter carry that group on its own
          data: cats.map((c, ci) => (c.data.length >= 5 ? {
            value: c.data,
            itemStyle: { color: schemeColor(scheme, ci, '#fff'), borderColor: schemeColor(scheme, ci, '#1677ff'), borderWidth: 1.6 },
          } : [])),
          z: 1,
        },
        { name: 'sample fraction', type: 'scatter', data: jitter, symbolSize: 7, z: 3 },
      ],
    };
    return (
      <div>
        <div style={{ position: 'relative' }}>
          <ChartTools getChart={() => chartRef.current} fileName="scrna-composition-group"
            onExportSvg={() => exportSvgFromOption(option, 'scrna-composition-group', 800, 320)} />
          <ReactECharts option={option} style={{ width: '100%', height: 320 }}
            onChartReady={(inst: any) => { chartRef.current = inst; }}
            opts={{ locale: 'EN' }} notMerge />
        </div>
        <Text type="secondary" style={{ fontSize: 11 }}>
          Each dot = one sample's {celltype} fraction; box = distribution within each {clin} group.
        </Text>
      </div>
    );
  };

export default ScRnaTab;
