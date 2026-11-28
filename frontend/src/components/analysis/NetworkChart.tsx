import React, { useEffect, useMemo, useRef, useState } from 'react';
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import cytoscapeSvg from 'cytoscape-svg';
import { toPng, toSvg } from 'html-to-image';
import { Button, Space, Select, InputNumber, Checkbox, Spin, Empty, Tooltip, message, Divider, Tag, Typography, Slider, Switch, Collapse, Popover, Segmented } from 'antd';
import { DownloadOutlined, ReloadOutlined, ExperimentOutlined, QuestionCircleOutlined, InfoCircleOutlined, CloseOutlined } from '@ant-design/icons';
import { NetworkData, NetworkNode, NetworkEdge, fetchAnalysisNetwork, AnalysisResult } from '../../api';
import { friendlyError } from '../../utils/apiError';
import { COLOR_SCHEMES, PICKER_SCHEMES, schemeColor } from '../../utils/colorSchemes';
import { triggerDownload, downloadBlob } from '../../utils/download';

const { Text } = Typography;

cytoscape.use(fcose);
cytoscape.use(cytoscapeSvg);

/** "?" help entry — every option explained in 4 parts:
 *  What (plain language) · How (the actual computation) · Pros · Cons. */
const HELP: Record<string, string> = {
  kcore: 'What: keep only the tightly connected core of the network by repeatedly removing genes that have very few connections (your own chosen genes are always kept).\nHow (method): k-core — repeatedly delete nodes whose degree (number of connections) is below k until every remaining node has degree ≥ k; k = 2 keeps the "at least 2 links" core.\nPros: a much smaller, cleaner network that highlights the hub genes.\nCons: may drop rare but biologically meaningful low-connectivity genes (e.g. regulators acting only in one tissue).',
  seed_connected: 'What: show only the part of the network that is connected to your chosen genes, hiding unrelated branches.\nHow (method): breadth-first search (BFS) from the seed genes; only nodes and edges reachable from the seeds are kept — if the seeds are not connected to each other the subgraph splits/shrinks.\nPros: focuses on your genes’ own neighbourhood.\nCons: if your seeds have no interactions at all, the network may shrink a lot; long-range partners only indirectly related to the seeds can be lost.',
  pathway_coloc: 'What: keep only partner genes that take part in the same biological pathway (KEGG / Reactome) as at least one of your chosen genes.\nHow (method): using the pathway membership table, compute the pathway intersection between each partner and the seed set; the partner is kept only if the intersection is non-empty.\nPros: the network collapses into functional modules with strong biological interpretability.\nCons: genuine cross-pathway interactions (crosstalk between two pathways) are filtered out.',
  tf_coexp_min: 'What: keep only transcription-factor → target regulation edges that are co-expressed in at least 2 cell types.\nHow (method): each TFtarget edge carries a list of co-expressing cell types (cells=…); the edge is kept only when that cell count is ≥ 2.\nPros: removes regulation pairs seen in a single cell line (likely coincidental).\nCons: rare but real regulatory pairs observed only in one cell type are dropped.',
  string_channels: 'What: require STRING interaction edges to carry a score in at least one selected evidence channel.\nHow (method): STRING’s combined_score is a weighted blend of several channels (experiments = wet-lab, database = transferred from other databases, textmining = co-mentioned in papers, coexpression = correlated expression); this filter keeps an edge only if its score in at least one selected channel is > 0.\nPros: keeps only the kinds of evidence you trust and removes pure text-mining / predicted links.\nCons: some real edges supported only by a single evidence type will be deleted.',
  omnipath_filters: 'What: require directed (OmniPath) regulation edges to pass quality checks.\nHow (method): consensus = several databases agree on the direction/effect (consensus_stimulation/inhibition non-empty); curated ≥ 2× = curation_effort ≥ 2 (manually annotated at least twice); ≥ 2 sources = the edge appears in at least two databases.\nPros: the activation/inhibition direction becomes much more reliable.\nCons: rare but real regulations reported by a single database are filtered out.',
  corr_p_max: 'What: show only seed–seed co-expression edges with p < 0.05.\nHow (method): for every seed pair, Spearman correlation and a two-sided p-value are computed (≥ 10 shared patients); p < 0.05 means the observed correlation is very unlikely to arise by chance.\nPros: removes statistically weak, noisy co-expression links.\nCons: in small cohorts almost no pair passes p < 0.05, so the co-expression layer may be emptied.',
  tissue: 'What: keep only partner genes that are actually expressed in the tissue your dataset comes from (e.g. breast for TCGA-BRCA, lung for TCGA-LUAD).\nHow (method): tissue expression is read from GTEx (TPM) or Human Protein Atlas (nTPM) reference data; a partner is kept only if its expression in that tissue is ≥ the threshold (default 1.0); the dataset → tissue mapping is inferred from the cancer type.\nPros: the network matches your tissue of interest and drops genes that are expressed elsewhere but not here.\nCons: genes with genuinely low expression in that tissue (but still functional) may be dropped — raise/lower the threshold to tune.',
};
const help = (key: string) => (
  <Tooltip title={<div style={{ whiteSpace: 'pre-line', maxWidth: 400 }}>{HELP[key]}</div>} mouseEnterDelay={0.1}>
    <span style={{ cursor: 'help', color: '#8c8fa3', marginLeft: 4 }}><QuestionCircleOutlined /></span>
  </Tooltip>
);

// ── visual encoding ────────────────────────────────────────────────────────

// ── colour schemes ─────────────────────────────────────────────────────────
// Flat palettes selectable from the canvas. Semantic roles (node function,
// edge evidence) take colours in a fixed order and wrap around when the
// palette is shorter than the number of roles. `default` keeps the original
// semantic colours.
const DCORR_COLOR = '#00b8d9';

// node roles: 0 oncogene, 1 tsg, 2 drug target, 3 immune, 4 other
const NODE_ROLE_IDX = (n: NetworkNode): number =>
  n.cancer_roles?.some(r => r.includes('oncogene')) ? 0
    : n.cancer_roles?.includes('tsg') ? 1
      : n.drug_targets?.length ? 2
        : n.immune?.length ? 3
          : 4;

// edge roles: 0 ceRNA, 1 inhibition, 2 activation, 3 string actions, 4 TF→target,
// 5 ligand→receptor, 6 other regulation, 7 PPI
const EDGE_ROLE_IDX = (e: NetworkEdge): number => {
  const p = e.present_in || '';
  if (p.includes('cerna')) return 0;
  const opEff = e.op_ab_effect || e.op_ba_effect;
  if (opEff && opEff !== 'unsigned') return opEff.includes('inhib') ? 1 : 2;
  if (e.string_actions) return 3;
  if (e.reg_types) {
    if (e.reg_types.includes('tfreg')) return 4;
    if (e.reg_types.includes('ligrec') || e.reg_types.includes('cellphone') || e.reg_types.includes('cellchat')) return 5;
    return 6;
  }
  return 7;
};

const nodeShape = (n: NetworkNode): string => {
  switch (n.nodetype) {
    case 'TF': return 'triangle';
    case 'Ligand': return 'diamond';
    case 'Receptor': return 'square';
    case 'miRNA': return 'diamond';
    case 'lncRNA': return 'hexagon';
    case 'Enzyme': case 'Transporter': return 'round-rectangle';
    default: return 'ellipse';
  }
};

const nodeFill = (n: NetworkNode, scheme?: string): string => {
  const def = n.cancer_roles?.some(r => r.includes('oncogene')) ? '#e74c3c'
    : n.cancer_roles?.includes('tsg') ? '#3498db'
      : n.drug_targets?.length ? '#f1c40f'
        : n.immune?.length ? '#2ecc71'
          : '#b8c6d4';
  return schemeColor(scheme, NODE_ROLE_IDX(n), def);
};

const edgeColor = (e: NetworkEdge, scheme?: string): string => {
  const p = e.present_in || '';
  let def: string;
  if (p.includes('cerna')) def = '#9b59b6';
  else {
    const opEff = e.op_ab_effect || e.op_ba_effect;
    if (opEff && opEff !== 'unsigned') def = opEff.includes('inhib') ? '#e74c3c' : '#27ae60';
    else if (e.string_actions) def = '#2ecc71';
    else if (e.reg_types) {
      if (e.reg_types.includes('tfreg')) def = '#e67e22';
      else if (e.reg_types.includes('ligrec') || e.reg_types.includes('cellphone') || e.reg_types.includes('cellchat')) def = '#3498db';
      else def = '#16a085';
    } else def = '#95a5a6';
  }
  return schemeColor(scheme, EDGE_ROLE_IDX(e), def);
};

const edgeStyle = (e: NetworkEdge) => {
  const dir = e.direction;
  const arrows: string[] = [];
  if (dir === 'a->b') arrows.push('target');
  else if (dir === 'b->a') arrows.push('source');
  else if (dir === 'both') arrows.push('source', 'target');
  const w = e.combined != null ? e.combined : ((parseFloat(e.string_score) || 0) / 1000);
  return {
    'line-style': (e.present_in || '').includes('cerna') ? 'dashed' : 'solid',
    'target-arrow-shape': arrows.includes('target') ? 'triangle' : 'none',
    'source-arrow-shape': arrows.includes('source') ? 'triangle' : 'none',
    width: 0.8 + Math.min(2.5, Math.max(0.3, w) * 2.5),
  };
};

// ── cytoscape canvas ───────────────────────────────────────────────────────

/** Compact colour-scheme picker (rainbow disc + dropdown) pinned left of the
 *  layout buttons. */
const NetworkColorPicker: React.FC<{ scheme: string; onChange: (s: string) => void }> = ({ scheme, onChange }) => (
  <Popover
    trigger="click" placement="bottomLeft"
    title={<span style={{ fontSize: 12 }}>Colour scheme</span>}
    content={
      <div style={{ width: 200 }}>
        {PICKER_SCHEMES.map(name => {
          const colors = COLOR_SCHEMES[name];
          return (
            <div key={name} onClick={() => onChange(name)}
              style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', padding: '3px 6px', borderRadius: 4, fontSize: 12,
                background: scheme === name ? 'rgba(22,119,255,0.12)' : 'transparent',
                border: scheme === name ? '1px solid #1677ff' : '1px solid transparent' }}>
              <span style={{ display: 'inline-flex', gap: 1, flexShrink: 0 }}>
                {colors.length
                  ? colors.slice(0, 10).map(c => <span key={c} style={{ width: 7, height: 10, background: c, display: 'inline-block' }} />)
                  : <span style={{ fontSize: 10, color: '#8c8fa3' }}>semantic</span>}
              </span>
              <span>{name}</span>
            </div>
          );
        })}
      </div>
    }
  >
    <span title="Colour scheme" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22 }}>
      <span style={{ display: 'inline-block', width: 14, height: 14, borderRadius: '50%',
        background: 'conic-gradient(#e74c3c, #f1c40f, #2ecc71, #3498db, #9b59b6, #e74c3c)',
        border: '1px solid #c8cdd6' }} />
    </span>
  </Popover>
);

const NetworkCanvas: React.FC<{
  data: NetworkData;
  onSelect: (n: NetworkNode | null) => void;
  selected: NetworkNode | null;
  onClose: () => void;
  hasCerna: boolean;
  dcorrMin: number;
  clinSel: string | null;
  onDcorrMinChange: (n: number) => void;
  scheme: string;
  onSchemeChange: (s: string) => void;
}> = ({ data, onSelect, selected, onClose, hasCerna, dcorrMin, clinSel, onDcorrMinChange, scheme, onSchemeChange }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<cytoscape.Core | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState('fcose');

  const elements = useMemo(() => {
    const nodes = data.nodes.map(n => ({
      data: {
        id: n.id, label: n.label,
        shape: nodeShape(n), fill: nodeFill(n),
        seed: n.is_seed, degree: n.degree,
        fontColor: '#ffffff', outlineColor: nodeFill(n),
        raw: n,  // original node for live colour-scheme updates
      },
    }));
    const edges = data.edges.map(e => ({
      data: {
        id: `${e.source}__${e.target}`,
        source: e.source, target: e.target,
        color: edgeColor(e),
        ...edgeStyle(e),
        label: e.combined != null ? e.combined.toFixed(2) : '',
        raw: e,  // original edge for live colour-scheme updates
      },
    }));
    // clin-enriched edges: one EXTRA dashed edge per gene pair whose
    // differential co-expression (dcorr) passes the threshold — drawn parallel
    // to (and visually distinct from) the underlying interaction edge
    const dEdges: any[] = [];
    for (const e of data.edges) {
      if (e.dcorr == null || e.dcorr === 0 || Math.abs(e.dcorr) < dcorrMin) continue;
      dEdges.push({
        data: {
          id: `${e.source}__${e.target}__dcorr`,
          source: e.source, target: e.target,
          dcorr: e.dcorr,
          dcorrClin: e.dcorr_clin || '',
          label: `${e.dcorr >= 0 ? '+' : ''}${e.dcorr.toFixed(2)}`,
          // data-driven style so the generic edge style renders it correctly
          color: DCORR_COLOR,
          width: 1.2,
          lineStyle: 'dashed',
        },
      });
    }
    return [...nodes, ...edges, ...dEdges];
  }, [data, dcorrMin]);

  useEffect(() => {
    if (!containerRef.current) return;
    if (cyRef.current) {
      cyRef.current.destroy();
      cyRef.current = null;
    }
    const cy = cytoscape({
      container: containerRef.current,
      elements,
      style: [
        {
          selector: 'node',
          style: {
            'background-color': 'data(fill)',
            'background-opacity': 1,
            shape: 'data(shape)',
            label: 'data(label)',
            'font-size': 15,
            color: 'data(fontColor)',
            'font-weight': 700,
            'text-outline-color': 'data(outlineColor)',
            'text-outline-width': 1.5,
            'text-valign': 'center',
            'text-halign': 'center',
            'text-wrap': 'ellipsis',
            'text-max-width': '64px',
            // seed nodes keep a thin light-grey outline as an identity marker;
            // the selected state adds a blue rim, toggled by clicking the node
            'border-width': 'mapData(seed, 0, 1, 0, 1.5)',
            'border-color': '#000000',
            'border-opacity': 1,
            width: 'mapData(degree, 0, 40, 30, 75)',
            height: 'mapData(degree, 0, 40, 30, 75)',
          } as any,
        },
        {
          selector: 'node:selected',
          style: { 'border-width': 3, 'border-color': '#1677ff' } as any,
        },
        {
          selector: 'edge',
          style: {
            'line-color': 'data(color)',
            'target-arrow-color': 'data(color)',
            'source-arrow-color': 'data(color)',
            'arrow-scale': 1.2,
            // cytoscape draws arrowheads at the node boundary, where the node
            // fill hides them — push directed edges' endpoints outside the node
            // (only when they actually carry an arrow; undirected edges keep
            // touching the node so they do not visually disconnect)
            'target-distance-from-node': (el: any) => el.data('target-arrow-shape') !== 'none' ? 7 : 0,
            'source-distance-from-node': (el: any) => el.data('source-arrow-shape') !== 'none' ? 7 : 0,
            'curve-style': 'bezier',
            opacity: 0.8,
            'line-style': 'data(line-style)',
            'width': 'data(width)',
            'target-arrow-shape': 'data(target-arrow-shape)',
            'source-arrow-shape': 'data(source-arrow-shape)',
            'label': 'data(label)',
            'font-size': 7,
            'text-background-color': '#ffffff',
            'text-background-opacity': 0.7,
            'text-background-padding': 1,
          } as any,
        },
        {
          selector: 'edge[dcorr]',
          style: {
            'line-color': '#00b8d9', 'target-arrow-color': '#00b8d9', 'source-arrow-color': '#00b8d9',
            'line-style': 'dashed', 'curve-style': 'bezier', 'control-point-distance': 28,
            'target-arrow-shape': 'none', 'source-arrow-shape': 'none', 'arrow-scale': 0.7,
            width: 1.2, opacity: 1,
            label: 'data(label)', 'font-size': 9, color: '#00748f',
            'text-background-color': '#ffffff', 'text-background-opacity': 0.8, 'text-background-padding': 1,
          } as any,
        },
      ],
      layout: { name: 'fcose', animate: false, nodeRepulsion: 9000, idealEdgeLength: 70 } as any,
      wheelSensitivity: 0.25,
      minZoom: 0.05,
      maxZoom: 4,
      // handle selection manually so clicking an already-selected node
      // toggles it OFF (and back on) instead of sticking
      boxSelectionEnabled: false,
      selectionType: 'none' as any,
    });
    cy.on('tap', 'node', evt => {
      const el = evt.target;
      if (el.selected()) {
        el.unselect();
        onSelect(null);
      } else {
        el.select();
        onSelect(el.data().id ? data.nodes.find(n => n.id === el.id()) || null : null);
      }
    });
    cy.on('tap', evt => {
      if (evt.target === cy) {
        cy.elements().unselect();
        onSelect(null);
      }
    });
    cyRef.current = cy;
    return () => { if (cyRef.current) { cyRef.current.destroy(); cyRef.current = null; } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elements, dcorrMin]);

  // live colour-scheme switch: repaint existing elements WITHOUT re-running the
  // layout (rebuilding cytoscape would reset the fcose layout). Pale palettes
  // (CNS #4, CNS #11) switch the node label to black for readability.
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    const darkText = scheme === '#3' || scheme === '#5';  // pale palettes → black labels
    cy.nodes().forEach(el => {
      const n = el.data('raw');
      if (!n) return;
      const fill = nodeFill(n, scheme);
      el.data('fill', fill);
      el.data('fontColor', darkText ? '#000000' : '#ffffff');
      el.data('outlineColor', darkText ? '#ffffff' : fill);
    });
    cy.edges().forEach(el => {
      if (el.data('dcorr') != null) return;  // clinical (dcoexp) edges keep DCORR_COLOR
      const e = el.data('raw');
      if (e) el.data('color', edgeColor(e, scheme));
    });
    (cy.elements() as any).updateStyle();
  }, [scheme]);

  const changeLayout = (name: string) => {
    setLayout(name);
    const cy = cyRef.current;
    if (!cy) return;
    const base = { animate: false } as any;
    if (name === 'fcose') Object.assign(base, { nodeRepulsion: 9000, idealEdgeLength: 70 });
    cy.layout({ name, ...base }).run();
  };

  const exportPng = async () => {
    const panel = panelRef.current;
    if (!panel) return;
    try {
      const url = await toPng(panel, { backgroundColor: '#ffffff', pixelRatio: 2 });
      triggerDownload(url, `analysis-network-${data.project}.png`);
    } catch (e) {
      message.error(friendlyError(e, 'PNG export'));
    }
  };

  const exportSvg = async () => {
    const panel = panelRef.current;
    if (!panel) return;
    try {
      const url = await toSvg(panel, { backgroundColor: '#ffffff' });
      triggerDownload(url, `analysis-network-${data.project}.svg`);
    } catch (e) {
      message.error(friendlyError(e, 'SVG export'));
    }
  };

  const exportJson = async () => {
    try {
      // export the FULL network (no node cap), not the truncated view
      const full = await fetchAnalysisNetwork({
        dataset: data.project, omics: data.omics, genes: data.seed_genes,
        score: data.options.score, shell: data.options.shell,
        cerna: data.options.cerna, enrich: data.options.enrich,
        expr_threshold: data.options.expr_threshold,
        filters: data.filters, max_nodes: 100000,
      });
      const blob = new Blob([JSON.stringify(full, null, 2)], { type: 'application/json' });
      downloadBlob(blob, `analysis-network-${data.project}-full.json`);
    } catch (e) {
      message.error(friendlyError(e, 'Full-network export'));
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
        <Text strong style={{ fontSize: 13 }}>
          {data.project} · {data.n_nodes}{data.total_nodes > data.n_nodes ? ` of ${data.total_nodes}` : ''} nodes · {data.n_edges}{data.total_edges > data.n_edges ? ` of ${data.total_edges}` : ''} edges
          {data.truncated && (
            <Tooltip title="(capped at 500 nodes). Export the full network via the JSON button, or raise STRING confidence / enable advanced filters to reduce density.">
              <QuestionCircleOutlined style={{ fontSize: 12, color: '#8c8fa3', marginLeft: 6, cursor: 'help' }} />
            </Tooltip>
          )}
        </Text>
        <Space size={6}>
          <Button size="small" icon={<DownloadOutlined />} onClick={exportPng}>PNG</Button>
          <Button size="small" icon={<DownloadOutlined />} onClick={exportSvg}>SVG</Button>
          <Button size="small" icon={<DownloadOutlined />} onClick={exportJson}>JSON</Button>
        </Space>
      </div>
      {data.applied_filters && data.applied_filters.length > 0 && (
        <Popover
          title="Filters applied to this network"
          content={
            <ul style={{ margin: 0, paddingLeft: 16, fontSize: 12, lineHeight: 1.9, maxWidth: 380 }}>
              {data.applied_filters.map((f, i) => <li key={i}>{f}</li>)}
            </ul>
          }
        >
          <span style={{ fontSize: 12, color: '#8c8fa3', cursor: 'help', display: 'inline-flex', alignItems: 'center', gap: 4, marginBottom: 8 }}>
            <InfoCircleOutlined /> Default filtering applied ({data.applied_filters.length}) — hover for details
          </span>
        </Popover>
      )}
      {data.edges.some(e => e.dcorr != null && e.dcorr !== 0) && (
        <div style={{ fontSize: 12, color: '#8c8fa3', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ display: 'inline-block', width: 22, borderTop: '3px dashed #00b8d9' }} />
          <span>
            clinical-enriched (dcoexp) — differential co-expression between the clinical target group and the rest, |dcorr| ≥{' '}
            <InputNumber size="small" min={0} max={1} step={0.05} value={dcorrMin}
              onChange={v => onDcorrMinChange(v ?? 0.15)} style={{ width: 64, margin: '0 2px', fontSize: 12 }} />
            {' '}(variable: <b>{clinSel || '—'}</b>) —{' '}
            {data.edges.filter(e => e.dcorr != null && Math.abs(e.dcorr) >= dcorrMin).length} edge(s)
          </span>
        </div>
      )}
      <div ref={panelRef} style={{ display: 'flex', alignItems: 'stretch' }}>
        <div style={{ flex: 1, minWidth: 0, position: 'relative' }}>
          <div ref={containerRef} style={{ position: 'relative', width: '100%', height: 740, background: '#fff' }} />
          <div style={{ position: 'absolute', top: 8, left: 8, zIndex: 15, display: 'flex', alignItems: 'center', gap: 15 }}>
            <NetworkColorPicker scheme={scheme} onChange={onSchemeChange} />
            <div
              style={{ display: 'flex', gap: 2, opacity: 0.5,
                background: 'rgba(255,255,255,0.92)', border: '1px solid #d0d5dd', borderRadius: 6, padding: 2,
                transition: 'opacity 0.2s ease' }}
              onMouseEnter={e => { e.currentTarget.style.opacity = '1'; }}
              onMouseLeave={e => { e.currentTarget.style.opacity = '0.5'; }}
            >
              {['fcose', 'grid'].map(n => (
                <Button key={n} size="small" type={layout === n ? 'primary' : 'text'}
                  onClick={() => changeLayout(n)}
                  style={{ fontSize: 11, padding: '0 6px', height: 22, borderRadius: 4 }}>{n}</Button>
              ))}
            </div>
          </div>
          {selected && (
            <div style={{
              position: 'absolute', top: 44, left: 8, zIndex: 20, width: 250,
              background: 'rgba(255,255,255,0.94)', border: '1px solid #e8ecf1',
              borderRadius: 10, padding: 12, fontSize: 12, boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
              maxHeight: 420, overflow: 'auto', pointerEvents: 'auto',
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 14 }}>{selected.label}</span>
                <Button size="small" type="text" icon={<CloseOutlined />} onClick={onClose} aria-label="Close node details" />
              </div>
              <NodeDetail node={selected} seedGenes={data.seed_genes} />
            </div>
          )}
        </div>
        <div style={{ width: 1, flexShrink: 0, background: '#e8ecf1', height: 740 }} />
        <div style={{ width: 200, flexShrink: 0, height: 740, overflowY: 'auto', padding: '12px 0 12px 14px' }}>
          <NetworkLegend hasCerna={hasCerna} hasDcorr={(data.edges || []).some(e => e.dcorr != null && e.dcorr !== 0)} scheme={scheme} />
        </div>
      </div>
    </div>
  );
};

// ── legend (right side rail) ───────────────────────────────────────────────

/** Node symbol glyphs exactly matching the cytoscape shapes. */
const nodeShapeGlyph = (shape: string, fill: string): React.ReactNode => {
  const base: React.CSSProperties = {
    display: 'inline-block', width: 18, height: 18, textAlign: 'center',
    lineHeight: '16px', marginRight: 6, verticalAlign: 'middle', fontSize: 13,
    fontWeight: 800, color: fill,
  };
  switch (shape) {
    case 'triangle': return <span style={{ ...base, lineHeight: '19px' }}>▲</span>;
    case 'star': return <span style={{ ...base, lineHeight: '20px' }}>✦</span>;
    case 'diamond': return <span style={{ ...base }}>◆</span>;
    case 'square': return <span style={{ ...base, border: `2px solid ${fill}`, background: 'rgba(0,0,0,0.04)', lineHeight: '14px' }}>□</span>;
    case 'hexagon': return <span style={{ ...base }}>⬡</span>;
    case 'round-rectangle': return <span style={{ ...base, border: `2px solid ${fill}`, borderRadius: 3, background: 'rgba(0,0,0,0.04)', lineHeight: '12px' }}>▭</span>;
    default: return <span style={{ ...base, borderRadius: '50%', border: `2px solid ${fill}`, background: 'rgba(0,0,0,0.04)', lineHeight: '14px' }}>●</span>;
  }
};

const edgeLine = (color: string, dashed = false): React.ReactNode => (
  <span style={{
    display: 'inline-block', width: 26, height: 0, verticalAlign: 'middle', marginRight: 6,
    borderTop: `2px ${dashed ? 'dashed' : 'solid'} ${color}`,
  }} />
);

const dot = (color: string): React.ReactNode => (
  <span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: '50%', background: color, marginRight: 6, verticalAlign: 'middle' }} />
);

const NetworkLegend: React.FC<{ hasCerna: boolean; hasDcorr: boolean; scheme: string }> = ({ hasCerna, hasDcorr, scheme }) => {
  const ncol = (i: number, def: string) => schemeColor(scheme, i, def);
  const ecol = (i: number, def: string) => schemeColor(scheme, i, def);
  return (
  <div style={{ fontSize: 12.5, color: '#333', lineHeight: 2 }}>
    <div style={{ fontWeight: 700 }}>Nodes</div>
    <div style={{ fontSize: 11, color: '#8c8fa3', margin: '-2px 0 4px' }}>(shape = type)</div>
    <div>{nodeShapeGlyph('triangle', '#b8c6d4')}TF</div>
    <div>{nodeShapeGlyph('square', '#b8c6d4')}Receptor</div>
    <div>{nodeShapeGlyph('diamond', '#b8c6d4')}Ligand</div>
    {hasCerna && <div>{nodeShapeGlyph('hexagon', '#b8c6d4')}lncRNA</div>}
    {hasCerna && <div>{nodeShapeGlyph('star', '#b8c6d4')}miRNA</div>}
    <div>{nodeShapeGlyph('ellipse', '#b8c6d4')}Other</div>
    <div style={{ fontWeight: 700, margin: '8px 0 2px' }}>Node color</div>
    <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 4 }}>(function)</div>
    <div>{dot(ncol(0, '#e74c3c'))}oncogene</div>
    <div>{dot(ncol(1, '#3498db'))}tumor suppressor</div>
    <div>{dot(ncol(2, '#f1c40f'))}drug target</div>
    <div>{dot(ncol(3, '#2ecc71'))}immune gene</div>
    <div>{dot(ncol(4, '#b8c6d4'))}other</div>
    <div style={{ fontWeight: 700, margin: '10px 0 0' }}>Edges</div>
    <div style={{ fontSize: 11, color: '#8c8fa3', margin: '-2px 0 4px' }}>(line = evidence)</div>
    <div>{edgeLine(ecol(7, '#95a5a6'))}PPI (STRING)</div>
    <div>{edgeLine(ecol(2, '#27ae60'))}activation</div>
    <div>{edgeLine(ecol(1, '#e74c3c'))}inhibition</div>
    <div>{edgeLine(ecol(4, '#e67e22'))}TF → target</div>
    <div>{edgeLine(ecol(5, '#3498db'))}ligand → receptor</div>
    {hasCerna && <div>{edgeLine(ecol(0, '#9b59b6'), true)}ceRNA</div>}
    {hasDcorr && <div>{edgeLine(DCORR_COLOR, true)}clinical-enriched (differential coexp)</div>}
    <div style={{ marginTop: 8, color: '#6b7280', fontSize: 12.5, lineHeight: 1.7 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center' }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#b8c6d4', display: 'inline-block' }} />
          <span style={{ width: 12, height: 12, borderRadius: '50%', background: '#b8c6d4', display: 'inline-block', marginLeft: 2 }} />
          <span style={{ width: 16, height: 16, borderRadius: '50%', background: '#b8c6d4', display: 'inline-block', marginLeft: 2 }} />
        </span>
        Node size = connections
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ fontSize: 13, lineHeight: 1 }}>→</span> arrow = direction
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center' }}>
          <span style={{ width: 18, height: 1, background: '#555', display: 'inline-block' }} />
          <span style={{ width: 18, height: 2.5, background: '#555', display: 'inline-block', marginLeft: 2 }} />
          <span style={{ width: 18, height: 4, background: '#555', display: 'inline-block', marginLeft: 2 }} />
        </span>
        line width = strength
      </div>
    </div>
  </div>
  );
};

const FIELD_HELP: Record<string, string> = {
  type: 'What kind of molecule this gene codes for — transcription factor (controls other genes), ligand (signals between cells), receptor (receives signals), miRNA (small regulatory RNA), lncRNA (long non-coding RNA).',
  families: 'The protein family this gene belongs to (genes in the same family often have similar functions).',
  protein_roles: 'Extra molecular roles: kinase (adds phosphate groups), enzyme, ion channel, transporter, membrane/secreted protein…',
  cancer_roles: 'Known role in cancer: oncogene (helps cancer grow), tumor suppressor (protects against cancer). Source: OncoKB + COSMIC Cancer Gene Census.',
  immune: 'Immune-related categories, e.g. cytokines, chemokines, interferons. Source: ImmPort.',
  drug_targets: 'This gene is targeted by known drugs. Source: OncoKB actionable variants + drug-target databases.',
  tdl: 'Target Development Level — how well studied this gene is as a drug target. Source: Pharos (IDG).',
  subcellular: 'Where the protein is found inside the cell (nucleus, membrane, cytoplasm…). Source: Human Protein Atlas.',
  cell_markers: 'Cell types / cancers where this gene is used as a marker. Source: cell-marker databases.',
  pathways: 'Biological pathways (KEGG / Reactome) this gene participates in.',
  go_terms: 'Gene Ontology terms describing the gene’s function, process and location.',
  gene_ids: 'Database identifiers for this gene — Entrez (NCBI gene ID), Ensembl gene ID and UniProt protein ID(s).',
  actionable_level: 'OncoKB actionable level — how strong the clinical actionability evidence is for variants of this gene (1 = FDA-recognized … 4 = biological evidence).',
  ec_numbers: 'Enzyme Commission (EC) number — the official classification of this gene product as an enzyme.',
};

const NodeDetail: React.FC<{ node: NetworkNode; seedGenes: string[] }> = ({ node }) => {
  const row = (k: string, v: React.ReactNode, helpKey: string) => (
    <div style={{ marginBottom: 6 }}>
      <span style={{ color: '#8c8fa3' }}>{k}: </span>
      <Tooltip title={FIELD_HELP[helpKey] || FIELD_HELP.type} mouseEnterDelay={0.1}>
        <span style={{ cursor: 'help', color: '#8c8fa3', fontSize: 11 }}><QuestionCircleOutlined /></span>
      </Tooltip>
      <div style={{
        marginLeft: 4, display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical',
        overflow: 'hidden', wordBreak: 'break-word',
      }}>{v}</div>
    </div>
  );
  return (
    <div>
      {row('Type', node.nodetype, 'type')}
      {node.families && row('Family', node.families, 'families')}
      {node.protein_roles && row('Protein role', node.protein_roles.join(', '), 'protein_roles')}
      {node.cancer_roles && row('Cancer role', node.cancer_roles.join(', '), 'cancer_roles')}
      {node.immune && row('Immune', node.immune.slice(0, 3).join(', '), 'immune')}
      {node.drug_targets && row('Drug target', node.drug_targets.join(', '), 'drug_targets')}
      {node.tdl && row('Drug-development level', node.tdl, 'tdl')}
      {node.subcellular && row('Location in cell', node.subcellular, 'subcellular')}
      {node.cell_markers && row('Cell markers', node.cell_markers.join('; '), 'cell_markers')}
      {node.pathways && row('Pathways', <span>{node.pathways.slice(0, 4).join('; ')}{node.pathways.length > 4 ? ' …' : ''}</span>, 'pathways')}
      {node.go_terms && row('GO terms', <span>{node.go_terms.slice(0, 3).join('; ')}{node.go_terms.length > 3 ? ' …' : ''}</span>, 'go_terms')}
      {node.gene_ids && row('Gene IDs', node.gene_ids.join(' · '), 'gene_ids')}
      {node.actionable_level && row('Actionable level', node.actionable_level, 'actionable_level')}
      {node.ec_numbers && row('EC number', node.ec_numbers, 'ec_numbers')}
    </div>
  );
};

const NetworkTab: React.FC<{ result: AnalysisResult }> = ({ result }) => {
  const [score, setScore] = useState(400);
  const [shell, setShell] = useState(1);
  const [dcorrMin, setDcorrMin] = useState(0.15);
  const [colorScheme, setColorScheme] = useState('Default');
  // ceRNA layer is opt-in: Compute ceRNA must be on and the network re-run;
  // the generated network then shows ceRNA edges directly (no separate view toggle)
  const [cerna, setCerna] = useState(false);
  const [enrich, setEnrich] = useState(true);
  const [kcore, setKcore] = useState(0);
  const [seedConn, setSeedConn] = useState(false);
  const [pathColoc, setPathColoc] = useState(false);
  const [tfMin, setTfMin] = useState(false);
  const [stringCh, setStringCh] = useState<string[]>([]);
  const [omniMin, setOmniMin] = useState<string[]>([]);
  const [corrP, setCorrP] = useState(true);
  const [tissue, setTissue] = useState(false);
  const [tissueMin, setTissueMin] = useState(1.0);
  const [net, setNet] = useState<NetworkData | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<NetworkNode | null>(null);
  // clinical variables that are significant in the OCEA bubble chart (FDR < 0.05)
  // — only ONE is used for the dcoexp edge layer, to keep the signal clean
  const clinOptions = useMemo(() => {
    const best = new Map<string, number>();
    for (const r of result.ocea || []) {
      if (r.fdr == null || r.fdr >= 0.05) continue;
      if (!best.has(r.clin) || r.fdr < best.get(r.clin)!) best.set(r.clin, r.fdr);
    }
    return Array.from(best.entries()).sort((a, b) => a[1] - b[1])
      .map(([c, fdr]) => ({ value: c, label: `${c} (FDR ${fdr.toExponential(1)})` }));
  }, [result]);
  const [clinSel, setClinSel] = useState<string | null>(null);
  useEffect(() => {
    if (clinSel == null && clinOptions.length) setClinSel(clinOptions[0].value);
  }, [clinOptions, clinSel]);

  const generate = async () => {
    setLoading(true);
    setSelected(null);
    try {
      const filters: Record<string, unknown> = {};
      if (kcore > 1) filters.kcore = kcore;
      if (seedConn) filters.seed_connected = true;
      if (pathColoc) filters.pathway_coloc = true;
      if (tfMin) filters.tf_coexp_min = 2;
      if (stringCh.length) filters.string_channels = stringCh;
      if (omniMin.length) filters.omnipath_filters = omniMin;
      if (corrP) filters.corr_p_max = 0.05;
      if (tissue) { filters.tissue = 'auto'; filters.tissue_min = tissueMin; }
      const d = await fetchAnalysisNetwork({
        dataset: result.project, omics: result.omics, genes: result.genes,
        score, shell, cerna, enrich, expr_threshold: null, filters,
        clins: clinSel ? [clinSel] : [],
      });
      setNet(d);
    } catch (e: any) {
      message.error(friendlyError(e, 'Network generation'));
    } finally {
      setLoading(false);
    }
  };

  // auto-regenerate only when the analysis inputs change (project/omics/genes)
  // and when the dcoexp clinical variable changes (dcorr must be recomputed);
  // option toggles (score/shell/cerna/enrich/kcore/...) wait for Re-run so the
  // user can adjust several at once
  useEffect(() => { generate(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [result.project, result.omics, JSON.stringify(result.genes), clinSel]);

  // stable reference — clicking a node must NOT rebuild the cytoscape layout
  const displayData = useMemo(() => {
    if (!net) return null;
    return net;
  }, [net]);

  return (
    <div>
      <Collapse
        size="small" ghost
        style={{ marginBottom: 10, maxWidth: 1100 }}
        items={[{
          key: 'filters',
          label: <Text strong style={{ fontSize: 12.5 }}>Advanced filters</Text>,
          children: (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(250px, 1fr))', gap: '10px 26px', fontSize: 12, alignItems: 'center' }}>
              <span style={{ whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 4 }}>
                Clin-enriched edges (dcoexp)
                <Tooltip title="Pick ONE clinical variable that is significant in the OCEA bubble chart (FDR < 0.05). Each gene pair then gets an extra dashed edge whose weight is the differential co-expression between the clinical target group and the rest (dcorr = corr_target − corr_rest). Only this variable is used, so the signal stays clean.">
                  <span style={{ cursor: 'help', color: '#8c8fa3' }}><QuestionCircleOutlined /></span>
                </Tooltip>
                <Select size="small" className="clin-sel" popupClassName="clin-sel-dropdown"
                  style={{ minWidth: 152, flex: 1, fontSize: 12 }} popupMatchSelectWidth={false}
                  value={clinSel} onChange={v => setClinSel(v as string)} placeholder="Select significant clinical variable"
                  options={clinOptions} />
              </span>
              <span style={{ whiteSpace: 'nowrap' }}>STRING confidence <Segmented size="small" style={{ fontSize: 12 }}
                options={[400, 600, 700, 800, 1000].map(v => ({ label: `≥${v}`, value: v }))}
                value={score} onChange={v => setScore(v as number)} /></span>
              <span style={{ whiteSpace: 'nowrap' }}>Network depth <Segmented size="small" style={{ fontSize: 12 }}
                options={[{ label: '1', value: 1 }, { label: '2', value: 2 }]}
                value={shell} onChange={v => setShell(v as number)} /></span>
              <span style={{ whiteSpace: 'nowrap' }}>Co-expression (Spearman)<Switch size="small" checked={enrich} onChange={setEnrich} style={{ marginLeft: 6 }} /></span>
              <span style={{ whiteSpace: 'nowrap' }}>Compute ceRNA<Switch size="small" checked={cerna} onChange={setCerna} style={{ marginLeft: 6 }} /></span>
              <span style={{ whiteSpace: 'nowrap' }}>K-core{help('kcore')} <Segmented size="small" style={{ fontSize: 12 }}
                options={[{ label: 'off', value: 0 }, { label: '2', value: 2 }]} value={kcore} onChange={v => setKcore(v as number)} /></span>
              <span style={{ whiteSpace: 'nowrap' }}>Seed-connected{help('seed_connected')}<Switch size="small" checked={seedConn} onChange={setSeedConn} style={{ marginLeft: 6 }} /></span>
              <span style={{ whiteSpace: 'nowrap' }}>Shared pathways{help('pathway_coloc')}<Switch size="small" checked={pathColoc} onChange={setPathColoc} style={{ marginLeft: 6 }} /></span>
              <span style={{ whiteSpace: 'nowrap' }}>TF co-expression ≥ 2 cell types{help('tf_coexp_min')}<Switch size="small" checked={tfMin} onChange={setTfMin} style={{ marginLeft: 6 }} /></span>
              <span style={{ whiteSpace: 'nowrap' }}>Co-expression p &lt; 0.05{help('corr_p_max')}<Switch size="small" checked={corrP} onChange={setCorrP} style={{ marginLeft: 6 }} /></span>
              <span style={{ whiteSpace: 'nowrap' }}>Tissue baseline expression (GTEx){help('tissue')}{tissue && <InputNumber size="small" min={0} max={20} step={0.5} value={tissueMin} onChange={v => setTissueMin(v ?? 1)} style={{ width: 60, marginLeft: 4, fontSize: 12 }} />}<Switch size="small" checked={tissue} onChange={setTissue} style={{ marginLeft: 6 }} /></span>
              <div style={{ gridColumn: '1 / -1' }}>
                <span style={{ whiteSpace: 'nowrap' }}>STRING evidence channels{help('string_channels')}</span>
                <Checkbox.Group value={stringCh} onChange={v => setStringCh(v as string[])} style={{ marginLeft: 8, fontSize: 12 }}
                  options={[
                    { value: 'experiments', label: 'experiments (wet-lab)' },
                    { value: 'database', label: 'database' },
                    { value: 'textmining', label: 'textmining (literature)' },
                    { value: 'coexpression', label: 'coexpression' },
                  ]} />
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <span style={{ whiteSpace: 'nowrap' }}>OmniPath quality{help('omnipath_filters')}</span>
                <Checkbox.Group value={omniMin} onChange={v => setOmniMin(v as string[])} style={{ marginLeft: 8, fontSize: 12 }}
                  options={[
                    { value: 'consensus', label: 'multi-database consensus' },
                    { value: 'curation2', label: 'curated ≥ 2×' },
                    { value: 'sources2', label: '≥ 2 sources' },
                  ]} />
              </div>
              <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-start' }}>
                <Button size="small" type="primary" onClick={generate} loading={loading}>Re-run</Button>
              </div>
            </div>
          ),
        }]}
      />

      {displayData ? (
        <NetworkCanvas
          data={displayData}
          onSelect={setSelected}
          selected={selected}
          onClose={() => setSelected(null)}
          hasCerna={(displayData.edges || []).some(e => (e.present_in || '').includes('cerna'))}
          dcorrMin={dcorrMin}
          clinSel={clinSel}
          onDcorrMinChange={setDcorrMin}
          scheme={colorScheme}
          onSchemeChange={setColorScheme}
        />
      ) : (
        <div style={{ minHeight: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {loading ? <Spin tip="Building interaction network…" /> : <Empty description="Click Re-run to build the interaction network" />}
        </div>
      )}
    </div>
  );
};

export default NetworkTab;
