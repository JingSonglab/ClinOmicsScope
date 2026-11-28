/**
 * ScRnaPanels.tsx -- additional scRNA panels for the analysis result card:
 *   - StackedComposition: per-sample cell-type composition as stacked bars,
 *     ordered by a clinical group so composition shifts between groups are
 *     visible (lineage level or one lineage's subtypes)
 *   - MarkerHeatmap: top marker genes per celltype_top x samples heatmap
 *     (sample-level mean log1p from gene_stats), samples annotated by a
 *     clinical group; gene labels are coloured by their cell type
 * Both follow the spatial-tab visual conventions (Okabe-Ito palette,
 * 13px titles, HelpTip = method/source, BioNote = biology, scheme picker).
 */
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Select, Space, Typography, Spin, Empty, Tooltip, message } from 'antd';
import { GenePicker, ChartTools } from './SpatialTab';
import { QuestionCircleOutlined } from '@ant-design/icons';
import ReactECharts from 'echarts-for-react';
import * as echarts from 'echarts';
import { schemeColor, schemeRamp } from '../../utils/colorSchemes';
import {
  fetchScRnaStacked, ScRnaStacked, ScRnaStackedSample,
  fetchScRnaMarkerHeatmap, ScRnaMarkerHeatmap,
  fetchScRnaViolin, ScRnaViolin, ScRnaViolinGroup,
} from '../../api';
import { BioNote } from './SpatialTab';

const { Text } = Typography;

const CT_PALETTE = ['#E69F00', '#56B4E9', '#009E73', '#F0E442', '#0072B2', '#D55E00',
  '#CC79A7', '#999999', '#661100', '#117733', '#66C2A5', '#FC8D62', '#8DA0CB',
  '#E78AC3', '#A6D854', '#FFD92F'];

const EXPR_RAMP: [string, string, string] = ['#f7fbff', '#9ecae1', '#08306b'];
const ECHARTS_FONT = "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";

/** Offscreen SVG export shared by the scRNA charts: renders the current
 *  option on a hidden svg-rendered instance and downloads it. */
export const exportSvgFromOption = (option: any, fileName: string, w: number, h: number) => {
  // echarts 6.x throws when option is null/undefined inside setOption —
  // no-op with a toast instead of letting a vacant plot break the export
  if (!option) {
    message.warning('Nothing to export — the plot is empty');
    return;
  }
  const div = document.createElement('div');
  div.style.cssText = `position:absolute;left:-99999px;top:0;width:${w}px;height:${h}px;`;
  document.body.appendChild(div);
  let inst: any = null;
  try {
    inst = echarts.init(div, null, { renderer: 'svg' });
    inst.setOption(option, { notMerge: true });
    const url = inst.getDataURL({ type: 'svg', backgroundColor: '#ffffff' });
    const a = document.createElement('a');
    a.href = url;
    a.download = `${fileName}.svg`;
    a.click();
  } catch {
    message.error('SVG export failed — this plot is very large, please use PNG instead');
  } finally {
    if (inst) inst.dispose();
    div.remove();
  }
};

/** Inline question-mark tooltip (same pattern as AnalysisPage.HelpTip). */
const HelpTip: React.FC<{ text: string }> = ({ text }) => (
  <Tooltip overlayStyle={{ maxWidth: 480 }} title={text}>
    <QuestionCircleOutlined style={{ fontSize: 12, color: '#8c8fa3', cursor: 'help', marginLeft: 4 }} />
  </Tooltip>
);

/** Fallback clinical columns (ccRCC-era schema) used only when the parent
 *  has no dataset-specific columns yet — with the Integrative_hub datasets
 *  the real columns are passed down via the `clinCols` prop instead. */
const FALLBACK_CLIN_COLS = ['sex', 'age', 'stage', 'T', 'N', 'M', 'ISUP_grade', 'necrosis',
  'sarcomatoid', 'region', 'region_sub', 'treatment', 'response',
  'pre_post_ICB', 'DNA_variation'];

/** 3.1 — per-sample stacked composition (lineage or subtype level). */
export const StackedComposition: React.FC<{ dataset: string; scheme?: string; clinCols?: string[] }> =
  ({ dataset, scheme, clinCols }) => {
    const [res, setRes] = useState<ScRnaStacked | null>(null);
    const [loading, setLoading] = useState(false);
    const [err, setErr] = useState('');
    const [level, setLevel] = useState<'lineage' | 'sub'>('lineage');
    const [lineage, setLineage] = useState<string | undefined>(undefined);
    // dataset's clinical columns seed the very first axis; the reset effect
    // below re-seeds whenever the dataset's schema changes
    const [clin, setClin] = useState(clinCols?.[0] ?? FALLBACK_CLIN_COLS[0]);
    // cell type currently hovered in the main chart's legend — the group
    // chart highlights the matching stacked segment in sync
    const [hoverType, setHoverType] = useState<string | null>(null);
    const mainChartRef = useRef<any>(null);
    const groupChartRef = useRef<any>(null);

    const clinicalOptions = clinCols?.length ? clinCols : FALLBACK_CLIN_COLS;

    // keep the selected clinical axis valid when the dataset changes
    useEffect(() => {
      if (clinicalOptions.length && !clinicalOptions.includes(clin)) {
        setClin(clinicalOptions[0]);
      }
    }, [clinicalOptions, clin]);

    useEffect(() => {
      let stale = false;
      setLoading(true); setErr('');
      fetchScRnaStacked(dataset)
        .then(r => { if (!stale) setRes(r); })
        .catch(e => { if (!stale) setErr(e?.response?.data?.detail || 'failed to load'); })
        .finally(() => { if (!stale) setLoading(false); });
      return () => { stale = true; };
    }, [dataset]);

    // shared derivation for both charts: per-sample parts at the selected
    // level, clinical ordering, palette map and group bands
    const shared = useMemo(() => {
      if (!res) return null;
      const partsOf = (s: ScRnaStackedSample) =>
        level === 'lineage' ? s.lineage
          : lineage ? s.sub.filter(p => res.sub_lineage[p.name] === lineage) : s.sub;
      const clinVal = (sid: string) => String(res.clin[sid]?.[clin] ?? '').trim();
      const levels = Array.from(new Set(res.samples.map(s => clinVal(s.sample_id))));
      const order = levels.length > 1 ? levels : [];
      const sampleOrder = [...res.samples].sort((a, b) => {
        const ga = clinVal(a.sample_id);
        const gb = clinVal(b.sample_id);
        const ia = order.indexOf(ga); const ib = order.indexOf(gb);
        const oa = ia < 0 ? order.length : ia; const ob = ib < 0 ? order.length : ib;
        return oa - ob || (ga < gb ? -1 : ga > gb ? 1 : 0) || (a.sample_id < b.sample_id ? -1 : 1);
      });
      const names = Array.from(new Set(sampleOrder.flatMap(s => partsOf(s).map(p => p.name))));
      const cmap = new Map(names.map((n, i) => [n, schemeColor(scheme, i, CT_PALETTE[i % CT_PALETTE.length])]));
      // clinical-group bands over the ordered samples (x-axis annotation)
      const bands: { name: string; start: string; end: string; color: string }[] = [];
      {
        let i = 0;
        while (i < sampleOrder.length) {
          const g = clinVal(sampleOrder[i].sample_id);
          let j = i;
          while (j + 1 < sampleOrder.length && clinVal(sampleOrder[j + 1].sample_id) === g) j++;
          const gi = levels.indexOf(g);
          const ci = gi < 0 ? 0 : gi;
          bands.push({
            name: g || 'NA',
            start: sampleOrder[i].sample_id,
            end: sampleOrder[j].sample_id,
            color: schemeColor(scheme, ci, CT_PALETTE[ci % CT_PALETTE.length]),
          });
          i = j + 1;
        }
      }
      return { partsOf, clinVal, levels, sampleOrder, names, cmap, bands };
    }, [res, level, lineage, clin, scheme]);

    // per-sample stacked composition (main chart)
    const option = useMemo(() => {
      if (!shared) return null;
      const { partsOf, clinVal, sampleOrder, names, cmap, bands } = shared;
      const gColor = new Map(bands.map(b => [b.name, b.color]));
      return {
        animation: false,
        grid: { left: 46, right: 150, top: 20, bottom: 140 },
        legend: {
          type: 'scroll', orient: 'vertical', right: 6, top: 'middle',
          height: 320,
          itemWidth: 10, itemHeight: 10, itemGap: 8, pageIconSize: 10,
          textStyle: { fontSize: 12, color: '#000', fontFamily: ECHARTS_FONT },
          icon: 'rect', data: names,
        },
        tooltip: {
          trigger: 'item', confine: true,
          formatter: (p: any) => {
            const sid = sampleOrder[p.dataIndex].sample_id;
            const frac = Number(p.value);
            const g = clinVal(sid);
            return `<b>${p.seriesName}</b><br/>${sid} · ${g || 'NA'}<br/>${(frac * 100).toFixed(1)}% of cells`;
          },
        },
        xAxis: {
          type: 'category', data: sampleOrder.map(s => s.sample_id),
          name: 'sample', nameLocation: 'middle', nameGap: 132,
          nameTextStyle: { fontSize: 12, color: '#000' },
          // all 69 sample labels are shown: rotate 90 (vertical) so they never
          // overlap even at one label per ~13px category slot; the label colour
          // encodes the clinical group
          axisLabel: {
            fontSize: 9, interval: 0, rotate: 90, margin: 8,
            color: (value: string, index: number) =>
              gColor.get(clinVal(sampleOrder[index]?.sample_id ?? value) || 'NA') || '#000',
          },
          axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { show: false },
        },
        yAxis: {
          type: 'value', name: 'fraction of cells', nameLocation: 'middle', nameGap: 34,
          nameTextStyle: { fontSize: 12, rotate: 90, color: '#000' },
          axisLabel: { fontSize: 11, color: '#000', formatter: (v: number) => `${(v * 100).toFixed(0)}%` },
          axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { show: true },
          max: 1,
        },
        series: names.map(n => ({
          name: n, type: 'bar', stack: 'comp', barMaxWidth: 16,
          itemStyle: { color: cmap.get(n) },
          emphasis: { focus: 'series' },
          data: sampleOrder.map(s => {
            const p = partsOf(s).find(x => x.name === n);
            return p ? p.frac : 0;
          }),
        })),
      };
    }, [shared]);

    // composition pooled per clinical group (right-hand mini chart)
    const groupOption = useMemo(() => {
      if (!shared || !res) return null;
      const { partsOf, clinVal, levels, names, cmap } = shared;
      const groups = levels.length ? levels : ['NA'];
      const counts: Record<string, Record<string, number>> = {};
      const totals: Record<string, number> = {};
      for (const s of res.samples) {
        const g = clinVal(s.sample_id) || 'NA';
        for (const p of partsOf(s)) {
          const n = p.frac * s.total_cells;
          counts[g] = counts[g] || {};
          counts[g][p.name] = (counts[g][p.name] || 0) + n;
          totals[g] = (totals[g] || 0) + n;
        }
      }
      return {
        animation: false,
        grid: { left: 34, right: 8, top: 26, bottom: 34 },
        tooltip: {
          trigger: 'item', confine: true,
          formatter: (p: any) => `<b>${p.seriesName}</b><br/>${p.name}<br/>${(Number(p.value) * 100).toFixed(1)}% of cells`,
        },
        xAxis: {
          type: 'category', data: groups.map(g => g || 'NA'),
          name: 'group', nameLocation: 'middle', nameGap: 24,
          nameTextStyle: { fontSize: 11, color: '#000' },
          axisLabel: { fontSize: 11, color: '#000' },
          axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { show: false },
        },
        yAxis: {
          type: 'value', max: 1,
          axisLabel: { fontSize: 10, color: '#000', formatter: (v: number) => `${(v * 100).toFixed(0)}%` },
          axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { show: true },
        },
        series: names.map(n => ({
          name: n, type: 'bar', stack: 'g', barMaxWidth: 44,
          // mirror the main chart's legend hover: the hovered cell type stays
          // vivid, the others dim
          itemStyle: {
            color: cmap.get(n),
            opacity: hoverType && hoverType !== n ? 0.22 : 1,
          },
          emphasis: { focus: 'series' },
          data: groups.map(g => {
            const t = totals[g] || 1;
            return counts[g]?.[n] ? counts[g][n] / t : 0;
          }),
        })),
      };
    }, [shared, res, hoverType]);

    if (loading) return <div style={{ padding: 30, textAlign: 'center' }}><Spin /></div>;
    if (err) return <Text type="secondary" style={{ fontSize: 12 }}>{err}</Text>;
    if (!res) return <Empty description="No data" style={{ padding: 30 }} />;

    return (
      <div>
        <Space wrap size={8} style={{ marginBottom: 6 }}>
          <Text style={{ fontSize: 12 }}>Level</Text>
          <Select size="small" value={level} onChange={setLevel}
            options={[{ value: 'lineage', label: 'Lineage' }, { value: 'sub', label: 'Sub cell type' }]} />
          {level === 'sub' && (
            <>
              <Text style={{ fontSize: 12 }}>Lineage</Text>
              <Select size="small" style={{ minWidth: 140 }} value={lineage} onChange={setLineage}
                placeholder="All lineages" allowClear
                options={res.lineages.map(l => ({ value: l, label: l }))} />
            </>
          )}
          <Text style={{ fontSize: 12 }}>Order by clinical</Text>
          <Select size="small" style={{ width: 140 }} value={clin} onChange={setClin}
            options={clinicalOptions.map(c => ({ value: c, label: c }))} />
        </Space>
        {shared && shared.bands.length > 0 && (
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginBottom: 6 }}>
            <Text style={{ fontSize: 11, color: '#8c8fa3', lineHeight: '16px' }}>sample label colour:</Text>
            {shared.bands.map(b => (
              <span key={b.name} style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4, lineHeight: '16px', color: '#000' }}>
                <span style={{ width: 10, height: 10, borderRadius: 2, background: b.color, display: 'inline-block', flexShrink: 0 }} />
                {clin}: {b.name}
              </span>
            ))}
          </div>
        )}
        <div style={{ display: 'flex', gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0, position: 'relative' }}>
            <ChartTools getChart={() => mainChartRef.current} fileName="stacked-composition"
              onExportSvg={() => exportSvgFromOption(option, 'stacked-composition', 1100, 380)} />
            <ReactECharts option={option} style={{ width: '100%', height: 380 }}
              onChartReady={(inst: any) => { mainChartRef.current = inst; }}
              onEvents={{
                highlight: (p: any) => { if (p?.seriesName) setHoverType(p.seriesName); },
                downplay: (p: any) => setHoverType(t => (t === p?.seriesName ? null : t)),
              }}
              opts={{ locale: 'EN' }} notMerge />
          </div>
          <div style={{ width: 250, flexShrink: 0 }}>
            <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 2 }}>By clinical group</Text>
            <Text type="secondary" style={{ fontSize: 10, display: 'block', marginBottom: 4 }}>
              pooled across samples of each {clin} group
            </Text>
            <div style={{ position: 'relative' }}>
              <ChartTools getChart={() => groupChartRef.current} fileName="stacked-by-group"
                onExportSvg={() => exportSvgFromOption(groupOption, 'stacked-by-group', 300, 380)} />
              <ReactECharts option={groupOption} style={{ width: '100%', height: 380 }}
                onChartReady={(inst: any) => { groupChartRef.current = inst; }}
                opts={{ locale: 'EN' }} notMerge />
            </div>
          </div>
        </div>
        <BioNote text="Each bar is one sample; stacked segments show the fraction of cells in each lineage (or subtype). Bars are ordered by the clinical grouping, so composition shifts between groups (for example a larger exhausted-T-cell share in non-responders) are visible directly. The right-hand chart pools all samples of each clinical group into a single bar." />
      </div>
    );
  };

/** 3.2 — marker genes (per celltype_top) x samples heatmap. */
export const MarkerHeatmap: React.FC<{ dataset: string; scheme?: string; clinCols?: string[] }> =
  ({ dataset, scheme, clinCols }) => {
    const [res, setRes] = useState<ScRnaMarkerHeatmap | null>(null);
    const [loading, setLoading] = useState(false);
    const [err, setErr] = useState('');
    const [topN, setTopN] = useState(8);
    const [clin, setClin] = useState(clinCols?.[0] ?? FALLBACK_CLIN_COLS[0]);
    const [vmRange, setVmRange] = useState<[number, number] | null>(null);
    const chartRef = useRef<any>(null);

    const clinicalOptions = clinCols?.length ? clinCols : FALLBACK_CLIN_COLS;

    // keep the selected clinical axis valid when the dataset changes
    useEffect(() => {
      if (clinicalOptions.length && !clinicalOptions.includes(clin)) {
        setClin(clinicalOptions[0]);
      }
    }, [clinicalOptions, clin]);

    useEffect(() => {
      let stale = false;
      setLoading(true); setErr(''); setRes(null);
      fetchScRnaMarkerHeatmap(dataset, topN, clin)
        .then(r => { if (!stale) setRes(r); })
        .catch(e => { if (!stale) setErr(e?.response?.data?.detail || 'not computable'); })
        .finally(() => { if (!stale) setLoading(false); });
      return () => { stale = true; };
    }, [dataset, topN, clin]);

    // initialise the draggable visualMap range from the data extent
    useEffect(() => {
      if (!res || !res.values.length) return;
      let mn = Infinity, mx = -Infinity;
      for (const v of res.values) { if (v[2] < mn) mn = v[2]; if (v[2] > mx) mx = v[2]; }
      if (mn === mx) { mn -= 1; mx += 1; }
      setVmRange([mn, mx]);
    }, [res]);

    // clinical groups -> colours (shared by the y-axis label colours and the
    // group legend row)
    const groupMeta = useMemo(() => {
      if (!res) return null;
      const groups = Array.from(new Set(res.samples.map(s => s.group || 'NA')));
      return {
        groups,
        gColor: new Map(groups.map((g, gi) => [g, schemeColor(scheme, gi, CT_PALETTE[gi % CT_PALETTE.length])])),
      };
    }, [res, scheme]);

    const option = useMemo(() => {
      if (!res || !res.genes.length || !res.values.length) return null;
      // celltype -> colour for the gene labels
      const types = Array.from(new Set(res.genes.map(g => g.celltype)));
      const cmap = new Map(types.map((t, i) => [t, schemeColor(scheme, i, CT_PALETTE[i % CT_PALETTE.length])]));
      const rich: Record<string, any> = {};
      for (const t of types) rich[t] = { color: cmap.get(t), fontWeight: 600 };
      const vs = res.values.map(v => v[2]);
      let min = Infinity, max = -Infinity;
      for (const v of vs) { if (v < min) min = v; if (v > max) max = v; }
      if (min === max) { min -= 1; max += 1; }
      // clinical-group bands over the ordered sample rows (y-axis annotation)
      const { groups, gColor } = groupMeta!;
      return {
        animation: false,
        grid: { left: 84, right: 110, top: 30, bottom: 96 },
        tooltip: {
          confine: true,
          formatter: (p: any) => {
            const g = res.genes[p.value[0]];
            const s = res.samples[p.value[1]];
            return `<b>${g.gene}</b> · ${g.celltype}<br/>${s.sample_id} · ${s.group}<br/>mean log1p = ${Number(p.value[2]).toFixed(3)}`;
          },
        },
        visualMap: {
          min, max,
          dimension: 2, seriesIndex: 0,
          orient: 'vertical', right: 8, top: 'center',
          itemWidth: 12, itemHeight: 90, precision: 2,
          textStyle: { fontSize: 9, color: '#000', fontFamily: ECHARTS_FONT },
          calculable: true, range: vmRange ?? [min, max],
          handleSize: 18,
          handleStyle: { color: '#fff', borderColor: '#8c8fa3', borderWidth: 2 },
          emphasis: { handleStyle: { borderColor: '#1677ff', borderWidth: 3 } },
          inRange: { color: schemeRamp(scheme, EXPR_RAMP) },
        },
        xAxis: {
          type: 'category', data: res.genes.map(g => g.gene),
          name: 'marker genes (by cell type)', nameLocation: 'middle', nameGap: 44,
          nameTextStyle: { fontSize: 12, color: '#000' },
          axisLabel: {
            fontSize: 9, color: '#000', interval: 0, rotate: 45, margin: 14,
            formatter: (v: string) => {
              const g = res.genes.find(x => x.gene === v);
              return g ? `{${g.celltype}|${v}}` : v;
            },
            rich,
          },
          axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { show: false },
        },
        yAxis: {
          type: 'category', data: res.samples.map(s => s.sample_id),
          name: `sample (coloured by ${clin})`, nameLocation: 'middle', nameGap: 50,
          nameTextStyle: { fontSize: 12, color: '#000' },
          // the sample label colour encodes the clinical group
          axisLabel: {
            fontSize: 9, interval: 0,
            color: (value: string, index: number) =>
              gColor.get(res.samples[index]?.group || 'NA') || '#000',
          },
          axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { show: false },
        },
        series: [{
          type: 'heatmap', data: res.values.map(v => [v[0], v[1], v[2]]),
          progressive: 2000, progressiveThreshold: 2000,
          // thin grey cell borders so individual marker x sample cells stay
          // distinguishable at a glance
          itemStyle: { borderColor: '#d9d9d9', borderWidth: 0.5 },
        }],
      };
    }, [res, scheme, groupMeta]);

    if (loading) return <div style={{ padding: 30, textAlign: 'center' }}><Spin /></div>;
    if (err) return <Text type="secondary" style={{ fontSize: 12 }}>{err}</Text>;
    if (!res) return <Empty description="No data" style={{ padding: 30 }} />;
    // a result with no marker genes (e.g. a single-cell-type dataset) would
    // otherwise pass a null option into ReactECharts (echarts 6 throws on
    // setOption(null)) — keep the charts and their export out of the tree
    if (!res.genes.length || !res.values.length)
      return <Empty description="No marker genes found for this dataset" style={{ padding: 30 }} />;

    return (
      <div>
        <Space wrap size={8} style={{ marginBottom: 6 }}>
          <Text style={{ fontSize: 12 }}>Markers / cell type</Text>
          <Select size="small" style={{ width: 110 }} value={topN} onChange={setTopN}
            options={[4, 6, 8, 10, 15].map(n => ({ value: n, label: `top ${n}` }))} />
          <Text style={{ fontSize: 12 }}>Sample order</Text>
          <Select size="small" style={{ width: 140 }} value={clin} onChange={setClin}
            options={clinicalOptions.map(c => ({ value: c, label: c }))} />
          <Text type="secondary" style={{ fontSize: 11 }}>
            {res.genes.length} genes × {res.samples.length} samples
          </Text>
        </Space>
        {groupMeta && (
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginBottom: 6 }}>
            <Text style={{ fontSize: 11, color: '#8c8fa3', lineHeight: '16px' }}>sample label colour:</Text>
            {groupMeta.groups.map(g => (
              <span key={g} style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4, lineHeight: '16px', color: '#000' }}>
                <span style={{ width: 10, height: 10, borderRadius: 2, background: groupMeta.gColor.get(g), display: 'inline-block', flexShrink: 0 }} />
                {clin}: {g}
              </span>
            ))}
          </div>
        )}
        <div style={{ position: 'relative' }}>
          <ChartTools getChart={() => chartRef.current} fileName="marker-heatmap"
            onExportSvg={() => exportSvgFromOption(option, 'marker-heatmap', 1100, Math.max(420, res.samples.length * 11))} />
          <ReactECharts option={option} style={{ width: '100%', height: Math.max(420, res.samples.length * 11) }}
            onChartReady={(inst: any) => { chartRef.current = inst; }}
            onEvents={{
              dataRangeSelected: (p: any) => {
                const sel = p?.selected;
                if (!Array.isArray(sel) || sel.length < 2) return;
                const l = Math.round(sel[0] * 100) / 100;
                const h = Math.round(sel[1] * 100) / 100;
                if (l < h) setVmRange([l, h]);
              },
            }}
            opts={{ locale: 'EN' }} notMerge />
        </div>
        <BioNote text="Columns are the top marker genes of each cell type (enriched vs the rest of the tumour), gene labels are coloured by their cell type; rows are samples ordered by the clinical group. A marker gene that lights up only in its own cell type's samples confirms the annotation; genes scattered across all samples are broadly expressed housekeeping-like genes." />
      </div>
    );
  };

export default StackedComposition;

/** 1.3 — gene-expression violin plot across cell types. Each group renders a
 *  symmetric Gaussian-KDE violin (custom series) with the median bar; the
 *  x-axis label shows the group name + the fraction of cells expressing the
 *  gene, so the silent population stays visible. */
const ViolinChart: React.FC<{
  groups: ScRnaViolinGroup[]; scheme?: string;
  rotate?: boolean; height?: number; fileName?: string;
}> = ({ groups, scheme, rotate = false, height = 340, fileName = 'violin' }) => {
  const chartRef = useRef<any>(null);
  const names = groups.map(g => g.name);
  const colors = names.map((n, i) => schemeColor(scheme, i, CT_PALETTE[i % CT_PALETTE.length]));
  const option = useMemo(() => {
    const HALF_W = 20;   // max violin half-width in px
    const renderItem = (params: any, api: any) => {
      const idx = params.dataIndex;
      // ECharts custom series does not expose params.data — read the group
      // through the closure (groups is a useMemo dependency of this option)
      const g: ScRnaViolinGroup = groups[idx];
      const col = colors[idx % colors.length];
      const catPt = api.coord([idx, 0]);
      const maxD = Math.max(...g.density) || 1;
      const pts: any[] = [];
      for (let i = 0; i < g.x.length; i++) {
        const yPt = api.coord([idx, g.x[i]])[1];
        pts.push([catPt[0] - (g.density[i] / maxD) * HALF_W, yPt]);
      }
      for (let i = g.x.length - 1; i >= 0; i--) {
        const yPt = api.coord([idx, g.x[i]])[1];
        pts.push([catPt[0] + (g.density[i] / maxD) * HALF_W, yPt]);
      }
      pts.push(pts[0]);
      const medY = api.coord([idx, g.median])[1];
      return {
        type: 'group',
        children: [
          {
            type: 'polygon', shape: { points: pts },
            style: { fill: col, opacity: 0.5, stroke: col, lineWidth: 1 },
            silent: true,
          },
          {
            type: 'line',
            shape: { x1: catPt[0] - HALF_W * 0.75, y1: medY, x2: catPt[0] + HALF_W * 0.75, y2: medY },
            style: { stroke: col, lineWidth: 2 },
            silent: true,
          },
        ],
      };
    };
    return {
      animation: false,
      grid: { left: 46, right: 14, top: 20, bottom: rotate ? 96 : 40 },
      tooltip: {
        trigger: 'item', confine: true,
        formatter: (p: any) => {
          const g = p.data as ScRnaViolinGroup;
          return `<b>${g.name}</b><br/>median log1p = ${g.median}<br/>${g.n.toLocaleString()} / ${g.total.toLocaleString()} cells express (${g.expressed_pct}%)`;
        },
      },
      xAxis: {
        type: 'category', data: names,
        axisLabel: {
          fontSize: rotate ? 9 : 11, color: '#000',
          interval: 0, rotate: rotate ? 30 : 0,
          formatter: (v: string, i: number) => {
            const g = groups[i];
            return g ? `${g.name}\n${g.expressed_pct}%` : v;
          },
        },
        axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { show: false },
      },
      // explicit range: the y axis starts at 0 (log1p expression is >= 0;
      // the KDE curve's negative tail is a smoothing artefact and is clipped)
      yAxis: {
        type: 'value', name: 'log1p expr', nameLocation: 'middle', nameGap: 34,
        nameTextStyle: { fontSize: 12, rotate: 90, color: '#000' },
        axisLabel: { fontSize: 11, color: '#000' },
        axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { show: true },
        min: 0, max: groups.length ? Math.max(...groups.flatMap(g => g.x)) : 1,
      },
      series: [{
        type: 'custom', data: groups, renderItem,
      }],
    };
  }, [groups, names, colors, rotate]);

  return (
    <div style={{ position: 'relative' }}>
      <ChartTools getChart={() => chartRef.current} fileName={fileName}
        onExportSvg={() => exportSvgFromOption(option, fileName, 900, height)} />
      <ReactECharts option={option} style={{ width: '100%', height }}
        onChartReady={(inst: any) => { chartRef.current = inst; }}
        opts={{ locale: 'EN' }} notMerge />
    </div>
  );
};

/** 1.3 panel: follows the gene(s) picked in 1.1 / 1.2 (no local options).
 *  Each gene gets one row: violin across major cell types + across the sub
 *  cell types of the lineage selected in 1.2 (when one is selected). */
export const GeneViolinPanel: React.FC<{
  dataset: string; scheme?: string;
  geneL: string; geneR: string; lineage?: string;
}> = ({ dataset, scheme, geneL, geneR, lineage }) => {
  const genes = useMemo(
    () => Array.from(new Set([geneL, geneR].filter(g => g.trim()))),
    [geneL, geneR]);
  if (!genes.length) return null;
  return (
    <div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {genes.map(g => (
          <GeneViolinRow key={g} dataset={dataset} scheme={scheme} gene={g} lineage={lineage} />
        ))}
      </div>
      <BioNote text="Each violin is the density of expression levels (log1p) among the cells of a cell type that express the gene; the horizontal bar marks the median and the x-axis shows the % of the group's cells expressing it. A cell type with a high, tight violin and a high % is a true producer of the gene — e.g. CD8A in T cells." />
    </div>
  );
};

/** One gene's row: major-cell-type violin + subtype violin (subtypes of the
 *  lineage selected in 1.2). */
const GeneViolinRow: React.FC<{ dataset: string; scheme?: string; gene: string; lineage?: string }> =
  ({ dataset, scheme, gene, lineage }) => {
    const [res, setRes] = useState<ScRnaViolin | null>(null);
    const [loading, setLoading] = useState(false);
    const [err, setErr] = useState('');

    useEffect(() => {
      let stale = false;
      setLoading(true); setErr(''); setRes(null);
      fetchScRnaViolin(dataset, gene)
        .then(r => { if (!stale) setRes(r); })
        .catch(e => { if (!stale) setErr(e?.response?.data?.detail || 'not computable'); })
        .finally(() => { if (!stale) setLoading(false); });
      return () => { stale = true; };
    }, [dataset, gene]);

    const subGroups = useMemo(
      () => (res?.sub ?? []).filter(s => s.lineage === lineage), [res, lineage]);

    if (loading) return <div style={{ padding: 20, textAlign: 'center' }}><Spin size="small" /></div>;
    if (err) return <Text type="secondary" style={{ fontSize: 12 }}>{err}</Text>;
    if (!res) return null;

    return (
      <div>
        <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>{gene}</Text>
        <div style={{ display: 'flex', gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>By major cell type</Text>
            {res.major.length ? (
              <ViolinChart groups={res.major} scheme={scheme} />
            ) : (
              <Empty description="No cell type expresses this gene" style={{ padding: 20 }} />
            )}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
              By sub cell type{lineage ? ` · ${lineage}` : ''}
            </Text>
            {subGroups.length ? (
              <ViolinChart groups={subGroups} scheme={scheme} rotate />
            ) : (
              <Empty description={lineage ? `No subtype of ${lineage} expresses this gene` : 'Select a lineage in 1.2 to see its subtypes'} style={{ padding: 20 }} />
            )}
          </div>
        </div>
      </div>
    );
  };
