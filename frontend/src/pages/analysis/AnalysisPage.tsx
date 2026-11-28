import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { toPng } from 'html-to-image';
import { Link } from 'react-router-dom';
import {
  Card, Tabs, Input, Button, Select, Table, Tag, Space, Typography,
  Spin, Alert, Divider, Empty, message, Row, Col, Tooltip, Steps, Checkbox, Collapse,
  Modal, List, Popover, Progress, Radio, Upload,
} from 'antd';
import {
  SearchOutlined, CheckCircleTwoTone, CloseCircleTwoTone, LineChartOutlined,
  PlayCircleOutlined, ReloadOutlined, DatabaseOutlined, FunctionOutlined,
  MedicineBoxOutlined, BarChartOutlined, HeatMapOutlined, ClearOutlined,
  DownloadOutlined, DownOutlined, RightOutlined,
  HistoryOutlined, DeleteOutlined, QuestionCircleOutlined, BulbOutlined,
  ExperimentOutlined, UploadOutlined, InboxOutlined, CloudUploadOutlined,
  FileExcelOutlined, ThunderboltOutlined, BookOutlined,
} from '@ant-design/icons';
import ReactECharts from 'echarts-for-react';
import 'echarts-gl';   // registers scatter3D (canvas-only) — used by the 3D embedding tab
import {
  fetchAnalysisDatasets, searchAnalysisGenes, fetchAnalysisClin, fetchAnalysisOmicsInfo,
  fetchAnalysisPathways, fetchAnalysisKeggPathways, PathwayEntry,
  createAnalysisJob, getAnalysisJob, getAnalysisResult, textSearchDatasets,
  AnalysisDataset, ClinFeature, AnalysisResult, SurvivalEntry, OmicsInfoEntry,
  fetchAnalysisHistory, addAnalysisHistory, deleteAnalysisHistory, clearAnalysisHistory,
  AnalysisHistoryItem, CorrCell, ForestRow, SankeyData, TumorNormalData, RocCurve,
  geneAnnotQuery, GeneAnnotResult, OceaRow, MutCoocPair, MutCoocResult, GseaEntry, GseaSet,
  fetchGseaTick, fetchGseaContrasts, GseaContrast,
  fetchAnalysisEmbedding, EmbeddingResult, EmbeddingPoint,
  uploadAnalysisData, UploadAnalysisResult,
} from '../../api';
import {
  OMICS_FULL, omicsFull, clinDisplay, clinLevelDisplay, clinValueDisplay,
  ftypeDisplay, datasetDisplay, endpointDisplay, wrapWords,
} from '../../utils/analysisDisplay';
import { SOURCE_COLORS } from '../../utils/sourceNames';
import NetworkTab from '../../components/analysis/NetworkChart';
import SpatialTab from '../../components/analysis/SpatialTab';
import ScRnaTab from '../../components/analysis/ScRnaTab';
import AnalysisGallery from '../../components/analysis/AnalysisGallery';
import { errDetail, friendlyError } from '../../utils/apiError';
import { COLOR_SCHEMES, PICKER_SCHEMES, schemeColor, schemeRamp } from '../../utils/colorSchemes';
import { downloadBlob, triggerDownload } from '../../utils/download';

const { Text, Title, Paragraph } = Typography;
const { TextArea } = Input;

// echarts canvas text does not inherit CSS — force the same font as the page.
const ECHARTS_FONT = "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";

// Submission limits — keep in sync with backend/routers/analysis_router.py
// (MAX_GENES / MAX_CLINS / MAX_GENE_CLIN_PAIRS).
const MAX_GENES = 50;
const MAX_CLINS = 10;
const MAX_GENE_CLIN_PAIRS = 500;

// Upload limits — keep in sync with backend/services/upload_ocea.py.
const MAX_UPLOAD_GENES = 5000;
const MAX_UPLOAD_SAMPLES = 2000;
const MIN_UPLOAD_SAMPLES = 10;
const MAX_UPLOAD_FILE_MB = 5;
const UPLOAD_SURVIVAL_EP = ['OS', 'DSS', 'PFI'];   // feature names that flag survival analysis

// ── tiny CSV/TSV parser (state machine, zero deps — shared logic with RecomPage) ──
function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(c => c.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    if (row.some(c => c.trim() !== '')) rows.push(row);
  }
  return rows;
}

function detectDelimiter(text: string): string {
  const first = text.split('\n').find(l => l.trim() !== '') || '';
  const tab = (first.match(/\t/g) || []).length;
  const comma = (first.match(/,/g) || []).length;
  return tab > comma ? '\t' : ',';
}

// ── Step 1b: user data upload (NAR "option to analyse user data") ──

// Example upload extracted from TCGA-KIRC (100 genes x 400 samples, log2-scaled
// expression + stage/grade/OS clinical table). Served as static files so the
// bundle stays small; "Load example" fetches them, "Download" links directly.
// Example uploads — one per omics level (matrix + paired clinical table),
// served as static files so the bundle stays small. The omics picker decides
// which example "Load example" fetches, so the format always matches.
const EXAMPLE_BASE = '/clinomicscope/examples';
const EXAMPLE_FILES: Record<string, { matrix: string; clin: string; matrixName: string; clinName: string; quantType: string }> = {
  Expr: { matrix: `${EXAMPLE_BASE}/example_expression_matrix.csv`, clin: `${EXAMPLE_BASE}/example_clinical.csv`,
          matrixName: 'example_expression_matrix.csv', clinName: 'example_clinical.csv', quantType: 'log2' },
  Meth: { matrix: `${EXAMPLE_BASE}/example_methylation_matrix.csv`, clin: `${EXAMPLE_BASE}/example_clinical_methylation.csv`,
          matrixName: 'example_methylation_matrix.csv', clinName: 'example_clinical_methylation.csv', quantType: '' },
  CNA: { matrix: `${EXAMPLE_BASE}/example_cna_matrix.csv`, clin: `${EXAMPLE_BASE}/example_clinical_cna.csv`,
         matrixName: 'example_cna_matrix.csv', clinName: 'example_clinical_cna.csv', quantType: '' },
  Prot: { matrix: `${EXAMPLE_BASE}/example_protein_matrix.csv`, clin: `${EXAMPLE_BASE}/example_clinical_protein.csv`,
          matrixName: 'example_protein_matrix.csv', clinName: 'example_clinical_protein.csv', quantType: 'log2' },
};
const EXAMPLE_LABEL: Record<string, string> = {
  Expr: 'TCGA-KIRC expression — 100 genes × 400 samples',
  Meth: 'TCGA-KIRC methylation — 100 CpG probes × 400 samples',
  CNA: 'TCGA-KIRC copy number — 100 genes × 400 samples',
  Prot: 'PDC-LUAD proteomics — 100 proteins × 110 samples',
};
/** Reads a CSV/TSV file client-side (5 MB cap) and returns parsed rows or an error string. */
function readTableFile(file: File, label: string): Promise<{ rows: string[][]; name: string } | string> {
  return new Promise((resolve) => {
    if (file.size > MAX_UPLOAD_FILE_MB * 1024 * 1024) {
      resolve(`${label} too large (>${MAX_UPLOAD_FILE_MB}MB). Please trim the data before uploading.`);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? '');
      const rows = parseDelimited(text, detectDelimiter(text));
      if (rows.length < 2 || rows[0].length < 2) {
        resolve(`${label} must contain a header row plus at least one data row with 2+ columns.`);
        return;
      }
      if (rows[0].length > 200) {
        resolve(`${label} has too many columns (max 200).`);
        return;
      }
      resolve({ rows, name: file.name });
    };
    reader.onerror = () => resolve(`Could not read ${label} — please try again.`);
    reader.readAsText(file);
  });
}

/** Matrix-type bulk omics uploadable (mirrors backend UPLOAD_OMICS). MUT needs a
 *  long-table format and scRNA/spatial need dedicated structures — not offered. */
const UPLOAD_OMICS_OPTIONS = ['Expr', 'Meth', 'CNA', 'Prot', 'Phospho', 'Acetyl', 'Glyco', 'Ubi'];
const UPLOAD_LOG2_OK = new Set(['Expr', 'Prot', 'Phospho', 'Acetyl', 'Glyco', 'Ubi']);
// feature-unit label per omics (shown in the uploaded-dataset panel)
const UPLOAD_FEATURE_LABEL: Record<string, string> = {
  Expr: 'genes', Meth: 'probes', CNA: 'genes',
  Prot: 'proteins', Phospho: 'proteins', Acetyl: 'proteins', Glyco: 'proteins', Ubi: 'proteins',
};
// Quantification types are omics-specific — RNA-seq and proteomics have
// entirely different units. Expr: counts / length-normalized reads. Protein
// layers: MS intensity / LFQ / iBAQ. Meth (beta) and CNA (GISTIC) are fixed.
const UPLOAD_QUANT_EXPR = [
  { value: 'raw', label: 'Raw counts', transform: 'log2cpm', hint: 'RNA-seq integer counts — CPM-normalized per sample, then log2(x+1)' },
  { value: 'tpm', label: 'TPM / FPKM / RPKM', transform: 'log2x1', hint: 'length-normalized — log2(x+1) applied' },
  { value: 'log2', label: 'Already log2', transform: 'none', hint: 'e.g. log2(TPM+1) or RMA — stored as-is' },
  { value: 'zscore', label: 'Z-score / scaled', transform: 'none', hint: 'may be negative — stored as-is, negatives kept' },
];
const UPLOAD_QUANT_PROT = [
  { value: 'raw', label: 'Raw abundance (intensity)', transform: 'log2x1', hint: 'MS intensity — log2(x+1) applied' },
  { value: 'log2', label: 'Already log2 (LFQ / iBAQ)', transform: 'none', hint: 'log2 intensity, LFQ or iBAQ — stored as-is' },
  { value: 'zscore', label: 'Z-score / scaled', transform: 'none', hint: 'may be negative — stored as-is, negatives kept' },
];
const UPLOAD_QUANT_BY_OMICS: Record<string, typeof UPLOAD_QUANT_EXPR> = {
  Expr: UPLOAD_QUANT_EXPR,
  Prot: UPLOAD_QUANT_PROT, Phospho: UPLOAD_QUANT_PROT, Acetyl: UPLOAD_QUANT_PROT,
  Glyco: UPLOAD_QUANT_PROT, Ubi: UPLOAD_QUANT_PROT,
};
const UPLOAD_MATRIX_HINT: Record<string, string> = {
  Expr: 'first column = gene symbols, remaining columns = sample ids, cells = expression values',
  Meth: 'first column = CpG probe ids, remaining columns = sample ids, cells = beta values (0–1)',
  CNA: 'first column = gene symbols, remaining columns = sample ids, cells = GISTIC calls (−2…2) or log2 ratio',
  Prot: 'first column = gene symbols, remaining columns = sample ids, cells = protein abundance (intensity / LFQ / iBAQ; log2 or raw)',
  Phospho: 'first column = gene symbols, remaining columns = sample ids, cells = phospho abundance (intensity / log2)',
  Acetyl: 'first column = gene symbols, remaining columns = sample ids, cells = acetylation abundance (intensity / log2)',
  Glyco: 'first column = gene symbols, remaining columns = sample ids, cells = glycosylation abundance (intensity / log2)',
  Ubi: 'first column = gene symbols, remaining columns = sample ids, cells = ubiquitination abundance (log2 or raw)',
};

/** Step 1 tab: upload your own omics matrix + optional clinical table.
 *  Parses client-side, then POSTs to /api/analysis/upload which builds a
 *  private per-upload analysis sqlite (user_hub) — the synthetic dataset id then
 *  feeds the wizard like any catalog dataset. */
const UploadStep: React.FC<{
  onUploaded: (info: UploadAnalysisResult) => void;
  uploadedInfo?: UploadAnalysisResult | null;
  onCancel?: () => void;
}> = ({ onUploaded, uploadedInfo, onCancel }) => {
  const [matrix, setMatrix] = useState<{ rows: string[][]; name: string } | null>(null);
  const [clin, setClin] = useState<{ rows: string[][]; name: string } | null>(null);
  const [omics, setOmics] = useState('Expr');
  const [quantType, setQuantType] = useState('raw');   // raw|tpm|log2|zscore
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState('');

  const handleMatrix = async (file: File) => {
    const r = await readTableFile(file, 'Expression matrix');
    if (typeof r === 'string') { message.warning(r); return false; }
    const nCols = r.rows[0].length - 1;   // sample columns (minus the gene column)
    if (nCols > MAX_UPLOAD_SAMPLES) {
      message.warning(`Too many samples (max ${MAX_UPLOAD_SAMPLES}; got ${nCols}) — please trim the matrix.`);
      return false;
    }
    if (nCols < MIN_UPLOAD_SAMPLES) {
      message.warning(`Too few samples (min ${MIN_UPLOAD_SAMPLES}; got ${nCols}) — z-score signatures need at least 10 samples.`);
      return false;
    }
    if (r.rows.length - 1 > MAX_UPLOAD_GENES) {
      message.warning(`Too many genes (max ${MAX_UPLOAD_GENES}; got ${r.rows.length - 1}) — please trim the matrix.`);
      return false;
    }
    setMatrix(r); setError('');
    return false;   // never let antd upload the file itself
  };

  const handleClin = async (file: File) => {
    const r = await readTableFile(file, 'Clinical table');
    if (typeof r === 'string') { message.warning(r); return false; }
    if (r.rows.length - 1 > MAX_UPLOAD_SAMPLES) {
      message.warning(`Clinical table has too many rows (max ${MAX_UPLOAD_SAMPLES}).`);
      return false;
    }
    setClin(r); setError('');
    return false;
  };

  const submit = async () => {
    if (!matrix) { message.warning('Upload an omics matrix first (CSV/TSV).'); return; }
    setUploading(true); setError('');
    const quantOpts = UPLOAD_QUANT_BY_OMICS[omics] || UPLOAD_QUANT_EXPR;
    const transform = quantOpts.find(o => o.value === quantType)?.transform ?? 'log2x1';
    try {
      const info = await uploadAnalysisData({
        name: name.trim() || 'My dataset',
        omics,
        transform,
        matrix_headers: matrix.rows[0], matrix_rows: matrix.rows.slice(1),
        clin_headers: clin?.rows[0], clin_rows: clin?.rows.slice(1),
      });
      message.success(`Uploaded ${info.n_genes} features × ${info.n_samples} samples (${info.omics}) — dataset "${info.dataset}" ready.`);
      onUploaded(info);
    } catch (e: any) {
      setError(friendlyError(e, 'Upload'));
    } finally {
      setUploading(false);
    }
  };

  const loadExample = async () => {
    const ex = EXAMPLE_FILES[omics];
    if (!ex) { message.warning(`No example available for ${omics} — the example covers Expr / Meth / CNA / Prot.`); return; }
    try {
      const [m, c] = await Promise.all([
        fetch(ex.matrix).then(r => r.text()),
        fetch(ex.clin).then(r => r.text()),
      ]);
      const mRows = parseDelimited(m, ',');
      const cRows = parseDelimited(c, ',');
      if (mRows.length < 2 || cRows.length < 2 || cRows[0].length < 2) throw new Error('parse failed');
      setMatrix({ rows: mRows, name: ex.matrixName });
      setClin({ rows: cRows, name: ex.clinName });
      setQuantType(ex.quantType || 'raw');   // Meth/CNA have no quantification picker
      setName(`${omics} example`);
      setError('');
      message.info(`${EXAMPLE_LABEL[omics] || `${omics} example`} loaded — click "Upload & use this dataset".`);
    } catch {
      message.error('Could not load the example data — please try again.');
    }
  };

  const nGenes = matrix ? matrix.rows.length - 1 : 0;
  const nSamples = matrix ? matrix.rows[0].length - 1 : 0;
  const nClins = clin ? clin.rows[0].length - 1 : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Paragraph type="secondary" style={{ fontSize: 13, margin: 0, lineHeight: 1.8 }}>
        Run the full analysis pipeline on <Text strong>your own expression matrix</Text> plus a clinical table
        (<Text strong>suggested</Text> — the analysis tests your genes against its metadata columns, so without one there is
        nothing to associate with). Same statistics as the curated datasets. No registration needed; your data stays
        <Text strong> private</Text> (never indexed or listed) and is <Text strong>deleted automatically 2 hours</Text> after upload.
      </Paragraph>

      {/* File-format help sits at the top of the panel: the file layout, the limits and
          every error message are documented in a dedicated PDF (EN + 中文). */}
      <Space size={8} wrap style={{ marginTop: -8 }}>
        <BookOutlined style={{ color: '#8c8fa3' }} />
        <Text type="secondary" style={{ fontSize: 12 }}>
          File layout, limits and every error message:
        </Text>
        <Button
          size="small" icon={<DownloadOutlined />}
          onClick={() => window.open('/clinomicscope/docs/upload-user-guide.pdf', '_blank', 'noopener,noreferrer')}
        >
          Upload guide (PDF · EN)
        </Button>
        <Button
          size="small" icon={<DownloadOutlined />}
          onClick={() => window.open('/clinomicscope/docs/upload-user-guide.zh-CN.pdf', '_blank', 'noopener,noreferrer')}
        >
          Upload guide (PDF · 中文)
        </Button>
      </Space>

      {uploadedInfo && (
        <Alert type="success" showIcon style={{ fontSize: 13 }}
          message={`Uploaded — ${uploadedInfo.n_genes} features × ${uploadedInfo.n_samples} samples (${uploadedInfo.omics}) ready`}
          description={
            <span>
              Dataset "{uploadedInfo.dataset}" is active in steps 2–3. Spatial / scRNA / 3D Embedding result tabs are
              not available for uploaded data.
              {((uploadedInfo.skipped_rows ?? 0) > 0 || (uploadedInfo.clin_skipped ?? 0) > 0) && (
                <span style={{ display: 'block', marginTop: 4 }}>
                  <Text type="warning">
                    {(uploadedInfo.skipped_rows ?? 0) > 0
                      ? `${uploadedInfo.skipped_rows} matrix row(s) had no numeric values and were skipped. `
                      : ''}
                    {(uploadedInfo.clin_skipped ?? 0) > 0
                      ? `${uploadedInfo.clin_skipped} clinical row(s) with ids not matching the matrix were ignored.`
                      : ''}
                  </Text>
                </span>
              )}
            </span>
          }
        />
      )}

      {/* options first — the omics level decides the matrix format and which
          example is loaded, so they must be chosen before uploading */}
      <Space size={12} wrap>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          Omics level
          <Select
            size="middle" style={{ width: 150 }} value={omics} onChange={v => { setOmics(v); setQuantType('raw'); setMatrix(null); setClin(null); }}
            options={UPLOAD_OMICS_OPTIONS.map(o => ({ value: o, label: `${o} — ${(OMICS_FULL as Record<string, string>)[o] || o}` }))}
          />
        </span>
        {UPLOAD_LOG2_OK.has(omics) && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            Quantification
            <Select
              size="middle" style={{ width: 230 }} value={quantType} onChange={setQuantType}
              options={(UPLOAD_QUANT_BY_OMICS[omics] || UPLOAD_QUANT_EXPR).map(o => ({ value: o.value, label: o.label }))}
            />
          </span>
        )}
        <Input
          size="middle" placeholder="Dataset name (optional)" value={name}
          onChange={e => setName(e.target.value)} style={{ width: 200 }}
        />
        <Text type="secondary" style={{ fontSize: 12 }}>bulk level only (single-cell / spatial uploads are not supported)</Text>
      </Space>
      {UPLOAD_LOG2_OK.has(omics) && (
        <Text type="secondary" style={{ fontSize: 12, display: 'block', lineHeight: 1.6 }}>
          {(UPLOAD_QUANT_BY_OMICS[omics] || UPLOAD_QUANT_EXPR).find(o => o.value === quantType)?.hint} — the platform
          stores everything on the log2 scale and does not normalise further; for cross-sample comparability, normalise
          (e.g. TPM / quantile) before uploading.
        </Text>
      )}

      {/* example data — follows the selected omics level */}
      <div style={{ background: '#fafbfd', border: '1px solid #eef0f4', borderRadius: 10, padding: '10px 16px' }}>
        <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
          <Space>
            <ThunderboltOutlined style={{ color: '#f2b25c' }} />
            <Text strong style={{ fontSize: 13 }}>Example data</Text>
            <Text type="secondary" style={{ fontSize: 12 }}>{EXAMPLE_LABEL[omics] || `${omics} (no example yet)`}</Text>
          </Space>
          <Space size={8}>
            {EXAMPLE_FILES[omics] && (
              <>
                <Button size="small" icon={<DownloadOutlined />}><a href={EXAMPLE_FILES[omics].matrix} download style={{ color: 'inherit' }}>Download matrix CSV</a></Button>
                <Button size="small" icon={<DownloadOutlined />}><a href={EXAMPLE_FILES[omics].clin} download style={{ color: 'inherit' }}>Download clinical CSV</a></Button>
              </>
            )}
            <Button size="small" type="primary" icon={<ThunderboltOutlined />} style={{ background: '#1a5276' }} onClick={loadExample}>Load example</Button>
          </Space>
        </Space>

        <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 6, lineHeight: 1.6 }}>
          {EXAMPLE_LABEL[omics]
            ? `${EXAMPLE_LABEL[omics]} plus a clinical table (stage / grade / OS / OS.months). Load it with one click to see the pipeline end-to-end, or download to check the exact file format first.`
            : 'Examples are provided for Expr / Meth / CNA / Prot — switch the omics level above to load one.'}
        </Text>
      </div>

      <Row gutter={16}>
        <Col span={12}>
          <Upload.Dragger
            accept=".csv,.tsv,.txt" showUploadList={false} beforeUpload={handleMatrix}
            style={{ padding: '14px 8px', height: 150 }}
          >
            <p className="ant-upload-drag-icon" style={{ marginBottom: 6 }}><InboxOutlined /></p>
            <p className="ant-upload-text" style={{ fontSize: 13 }}>{omics} matrix <Text type="danger">*</Text></p>
            <p className="ant-upload-hint" style={{ fontSize: 12, lineHeight: 1.6 }}>
              {matrix
                ? <><Text strong>{matrix.name}</Text><br />{nGenes} features × {nSamples} samples</>
                : <>{UPLOAD_MATRIX_HINT[omics]}</>}
            </p>
          </Upload.Dragger>
        </Col>
        <Col span={12}>
          <Upload.Dragger
            accept=".csv,.tsv,.txt" showUploadList={false} beforeUpload={handleClin}
            style={{ padding: '14px 8px', height: 150 }}
          >
            <p className="ant-upload-drag-icon" style={{ marginBottom: 6 }}><FileExcelOutlined /></p>
            <p className="ant-upload-text" style={{ fontSize: 13 }}>Clinical table <Text strong style={{ color: '#1a5276' }}>(suggested)</Text></p>
            <p className="ant-upload-hint" style={{ fontSize: 12, lineHeight: 1.6 }}>
              {clin
                ? <><Text strong>{clin.name}</Text><br />{nClins} features</>
                : <>CSV/TSV — first column = sample ids (match the matrix),<br />remaining columns = features<br />(e.g. stage, grade, OS + OS.months)</>}
            </p>
          </Upload.Dragger>
        </Col>
      </Row>

      {/* complete format & limits info — everything the user needs to know about usage */}
      <div style={{ background: '#f7f9fc', border: '1px solid #e8edf4', borderRadius: 10, padding: '12px 16px' }}>
        <Space style={{ marginBottom: 6 }}>
          <QuestionCircleOutlined style={{ color: '#1a5276' }} />
          <Text strong style={{ fontSize: 13 }}>Format &amp; limits</Text>
        </Space>
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: '#4a5162', lineHeight: 1.9 }}>
          <li><Text strong>Delimiter:</Text> CSV or TSV — detected automatically.</li>
          <li><Text strong>Expression matrix:</Text> first column = HGNC gene symbols (case-insensitive), remaining columns = sample ids, cells = expression values. Raw counts / TPM are log2(x+1) automatically; tick the box above if your values are already log2-scaled.</li>
          <li><Text strong>Clinical table (suggested):</Text> first column = sample ids that must match the matrix (unmatched rows are ignored), remaining columns = features — stage, grade, treatment, survival endpoints, etc. Without it you cannot select metadata variables in step 3, and no analysis can run.</li>
          <li><Text strong>Survival analysis:</Text> add <Text code>OS</Text> + <Text code>OS.months</Text> (or <Text code>DSS</Text>/<Text code>DSS.months</Text>, <Text code>PFI</Text>/<Text code>PFS.months</Text>) to enable Kaplan-Meier + Cox regression.</li>
          <li><Text strong>Limits:</Text> {MAX_UPLOAD_GENES} genes × {MAX_UPLOAD_SAMPLES} samples, at least {MIN_UPLOAD_SAMPLES} samples, file ≤ {MAX_UPLOAD_FILE_MB}MB.</li>
          <li><Text strong>Privacy &amp; retention:</Text> your data is never indexed or listed; it is deleted automatically 2 hours after upload. Results stay accessible via the bookmarkable job link during that window.</li>
        </ul>
      </div>

      {error && <Alert type="error" showIcon message={error} style={{ fontSize: 13 }} />}

      <div style={{ borderTop: '1px solid #f0f0f0', paddingTop: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text type="secondary" style={{ fontSize: 12 }}>{matrix ? 'Ready to upload' : 'Upload an expression matrix to continue'}</Text>
        <Space>
          {onCancel && <Button onClick={onCancel}>Cancel</Button>}
          <Button
            size="middle" icon={<CloudUploadOutlined />} loading={uploading}
            onClick={submit} disabled={!matrix}
            className="home-cta-analyze"
            style={{
              height: 'auto', padding: '8px 22px', borderRadius: 8, fontSize: 14,
              background: 'linear-gradient(135deg, #f8d47a, #f2b25c)',
              border: 'none', color: '#5d3a00', fontWeight: 700,
              boxShadow: '0 4px 12px rgba(242,178,92,0.35)',
              transition: 'background 0.25s ease, box-shadow 0.25s ease, filter 0.25s ease',
            }}
          >
            Upload &amp; use this dataset
          </Button>
        </Space>
      </div>
    </div>
  );
};

// ── Step 1: dataset picker ──
/** Shown in result tabs that need catalog-side structures when the result comes
 *  from a user upload. Only Spatial / scRNA / 3D Embedding remain: they need
 *  dedicated sparse layouts or the precomputed embedding index. */
const UploadUnavailableNotice: React.FC = () => (
  <Alert type="info" showIcon style={{ maxWidth: 640, margin: '12px 0' }}
    message="Not available for uploaded data"
    description="This tab needs catalog-side structures that user uploads do not provide: Spatial and scRNA need the dedicated spot / cell layouts, and 3D Embedding relies on the precomputed embedding index." />
);
/** Compact hover card: high-value fields only (basic info, survival, treatment;
 *  clinical features are shown in box 3 after selecting the dataset, so they
 *  are not repeated here). */
const DatasetTip: React.FC<{ d: AnalysisDataset }> = ({ d }) => {
  const det = d.detail;
  return (
    <div style={{ maxWidth: 360, fontSize: 12, lineHeight: 1.7, textAlign: 'left' }}>
      <div><Text strong style={{ fontSize: 13 }}>{datasetDisplay(d.id)}</Text></div>
      <div>{d.source_label || d.hub_label} · {d.omics.map(omicsFull).join(' / ') || '—'}{det && det.patient_count ? ` · ${det.patient_count.toLocaleString()} patients` : ''}</div>
      {det && det.disease && (
        <div>{det.disease}{det.disease_state ? ` · ${det.disease_state}` : ''}{det.primary_site ? ` (${det.primary_site})` : ''}</div>
      )}
      {det && det.has_survival && (
        <div>
          {det.survival_endpoints && det.survival_endpoints.length > 0
            ? `Survival analysis: ${det.survival_endpoints.join(' · ')}`
            : 'Survival analysis: available'}
        </div>
      )}
      {det && det.has_treatment !== undefined && (
        <div>{det.has_treatment ? 'Treatment: available' : 'Treatment: not available'}</div>
      )}
    </div>
  );
};

const DatasetStep: React.FC<{ datasets: AnalysisDataset[]; value: string; onChange: (id: string) => void }> = ({
  datasets, value, onChange,
}) => {
  // smart free-text search (dedicated analysis keyword index) — applied on button click
  const [textQ, setTextQ] = useState('lung cancer with survival outcomes and immune checkpoint treatment');
  const [textHits, setTextHits] = useState<string[] | null>(null);
  const [textTotal, setTextTotal] = useState<number | null>(null);
  const [textLoading, setTextLoading] = useState(false);
  // per-hub collapse state; large hubs (> 20 datasets) start collapsed so the
  // dataset list stays navigable — small hubs (e.g. Integrative Hub) stay open
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const toggleHub = useCallback((k: string) =>
    setCollapsed(prev => ({ ...prev, [k]: !prev[k] })), []);

  const runTextSearch = async (t: string) => {
    const query = t.trim();
    if (!query) { setTextHits(null); setTextTotal(null); return; }
    setTextLoading(true);
    try {
      const r = await textSearchDatasets(query, 100);
      setTextHits(r.results.map(x => x.dataset_id));
      setTextTotal(r.total);
    } catch {
      setTextHits(null); setTextTotal(null);
    }
    setTextLoading(false);
  };

  // clear every filter/selection in this box and return to the unfiltered list
  const clearAll = () => {
    setTextQ('');
    setTextHits(null);
    setTextTotal(null);
    onChange('');
  };

  const filtered = useMemo(() => textHits
    ? textHits.map(id => datasets.find(d => d.id === id)).filter((d): d is AnalysisDataset => !!d)
    : datasets, [datasets, textHits]);

  // group by hub so datasets are browsed per hub instead of one flat list
  const groups = useMemo(() => {
    const byHub = new Map<string, AnalysisDataset[]>();
    for (const d of filtered) {
      const k = d.hub_label || 'Other';
      if (!byHub.has(k)) byHub.set(k, []);
      byHub.get(k)!.push(d);
    }
    return Array.from(byHub.entries());
  }, [filtered]);

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text strong style={{ fontSize: 12 }}>Describe your study</Text>
        <Tooltip title="Clear filters & selection">
          <Button type="text" size="small" icon={<ClearOutlined />}
            onClick={clearAll} style={{ color: '#8c8fa3', fontSize: 13 }} />
        </Tooltip>
      </div>
      <TextArea
        value={textQ}
        onChange={e => setTextQ(e.target.value)}
        onPressEnter={e => { e.preventDefault(); runTextSearch(textQ); }}
        placeholder="e.g. breast cancer with ER status, TMB and survival"
        autoSize={{ minRows: 3, maxRows: 8 }}
        style={{ fontSize: 12, marginTop: 4 }}
      />
      <Button type="primary" icon={<SearchOutlined />} loading={textLoading} size="small"
        onClick={() => runTextSearch(textQ)} style={{ marginTop: 6 }}>
        Search
      </Button>
      <Text type="secondary" style={{ fontSize: 11, display: 'block', margin: '4px 0 8px' }}>
        {textHits
          ? `${textTotal ?? textHits.length} dataset${(textTotal ?? textHits.length) === 1 ? '' : 's'} match.`
          : 'Click Search to filter datasets by your description.'}
      </Text>
      <div style={{ flex: 1, minHeight: 140, overflow: 'auto', border: '1px solid #f0f0f0', borderRadius: 8, padding: 10 }}>
        {groups.length > 1 && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 4 }}>
            <Button type="text" size="small" style={{ fontSize: 11, color: '#8c8fa3', padding: '0 4px' }}
              onClick={() => {
                const allOpen = groups.every(([k, its]) => !(collapsed[k] ?? its.length > 20));
                setCollapsed(Object.fromEntries(groups.map(([k, its]) => [k, allOpen])));
              }}>
              {groups.every(([k, its]) => !(collapsed[k] ?? its.length > 20)) ? 'Collapse all' : 'Expand all'}
            </Button>
          </div>
        )}
        {groups.map(([hubLabel, items]) => {
          const shown = items;
          if (!shown.length) return null;
          // after a semantic search, always expand so the hits are visible
          const isCollapsed = textHits ? false : (collapsed[hubLabel] ?? shown.length > 20);
          return (
            <div key={hubLabel} style={{ marginBottom: 4 }}>
              <div onClick={() => toggleHub(hubLabel)}
                style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, userSelect: 'none', padding: '3px 2px', borderRadius: 4 }}
                title={isCollapsed ? 'Click to expand' : 'Click to collapse'}>
                {isCollapsed
                  ? <RightOutlined style={{ fontSize: 10, color: '#8c8fa3' }} />
                  : <DownOutlined style={{ fontSize: 10, color: '#8c8fa3' }} />}
                <Text strong style={{ fontSize: 12, color: '#5a6170' }}>{hubLabel}</Text>
                <Text type="secondary" style={{ fontSize: 11 }}>{shown.length}</Text>
              </div>
              {!isCollapsed && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4, marginBottom: 4, paddingLeft: 2 }}>
                {shown.map(d => {
                  const c = SOURCE_COLORS[d.hub];
                  const bg = c?.bg || '#fff';
                  const tx = c?.text || '#333';
                  const selected = value === d.id;
                  return (
                    <Tooltip
                      key={`${d.hub || ''}:${d.id}`}
                      title={<DatasetTip d={d} />}
                    >
                      <div
                        onClick={() => onChange(d.id)}
                        style={{
                          display: 'inline-flex', alignItems: 'center',
                          padding: '2px 9px', borderRadius: 6, cursor: 'pointer',
                          fontSize: 12, lineHeight: '20px',
                          border: selected ? '1px solid #1677ff' : `1px solid ${tx}55`,
                          background: selected ? '#e6f4ff' : bg,
                          color: selected ? '#1677ff' : tx,
                          fontWeight: 600,
                          transition: 'all .15s',
                        }}
                      >
                        <span style={{ whiteSpace: 'normal', wordBreak: 'break-word', lineHeight: '18px' }}>{datasetDisplay(d.id)}</span>
                      </div>
                    </Tooltip>
                  );
                })}
                </div>
              )}
            </div>
          );
        })}
        {groups.length === 0 && <Empty description="No datasets match" style={{ padding: 24 }} />}
      </div>
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 6 }}>
        {filtered.length.toLocaleString()} / {datasets.length.toLocaleString()} datasets
        {value && <> · selected: <Text strong style={{ fontSize: 12 }}>{datasetDisplay(value)}</Text></>}
      </Text>
    </div>
  );
};

// ── Step 2: omics + genes ──
const GeneCheck: React.FC<{ status: 'ok' | 'no' | 'idle'; gene: string }> = ({ status, gene }) => {
  if (status === 'ok') return <CheckCircleTwoTone twoToneColor="#52c41a" />;
  if (status === 'no') return <CloseCircleTwoTone twoToneColor="#ff4d4f" />;
  return <span style={{ color: '#bbb' }}>·</span>;
};

const OmicsStep: React.FC<{
  dataset: string; omics: string; onOmics: (o: string) => void;
  genes: string[]; onGenes: (g: string[]) => void;
  available?: string[];
}> = ({ dataset, omics, onOmics, genes, onGenes, available }) => {
  const [input, setInput] = useState('');
  const [check, setCheck] = useState<Record<string, 'ok' | 'no' | 'idle'>>({});
  const [checking, setChecking] = useState(false);
  const [probes, setProbes] = useState<{ probe: string; gene: string }[]>([]);
  const [probeLabels, setProbeLabels] = useState<Record<string, string>>({});
  const [omicsInfo, setOmicsInfo] = useState<Record<string, OmicsInfoEntry>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expectRef = useRef('');   // gene the latest search is for — drop stale responses
  const seqRef = useRef(0);       // monotonically growing search id — only the newest may clear the loading flag

  // 'Gene Not Found?' lookup modal (org.Hs.eg.db symbol / Entrez / alias conversion)
  const [annotOpen, setAnnotOpen] = useState(false);
  const [annotQ, setAnnotQ] = useState('');
  const [annotType, setAnnotType] = useState('symbol');
  const [annotResults, setAnnotResults] = useState<GeneAnnotResult[]>([]);
  const [annotLoading, setAnnotLoading] = useState(false);
  const annotSeq = useRef(0);

  const ANNOT_TYPES: { value: string; label: string; placeholder: string }[] = [
    { value: 'symbol', label: 'Symbol', placeholder: 'Symbol or alias (e.g. TP53, P53)' },
    { value: 'entrez', label: 'Entrez', placeholder: 'e.g. 7157, 672' },
    { value: 'ensembl', label: 'Ensembl', placeholder: 'e.g. ENSG00000141510, ENSG00000012048' },
    { value: 'ensembl_prot', label: 'ENSP', placeholder: 'e.g. ENSP00000286479, ENSP00000428416' },
    { value: 'ensembl_trans', label: 'ENST', placeholder: 'e.g. ENST00000286479, ENST00000520116' },
    { value: 'uniprot', label: 'UniProt', placeholder: 'e.g. P04637, P04626' },
    { value: 'refseq', label: 'RefSeq', placeholder: 'e.g. NM_000546, NM_004448' },
    { value: 'accession', label: 'GenBank', placeholder: 'e.g. AAA59988, AAA61211' },
    { value: 'ucsc', label: 'UCSC', placeholder: 'e.g. ENST00000269305.9, ENST00000359597.8' },
    { value: 'pfam', label: 'PFAM', placeholder: 'e.g. PF00870, PF07710' },
    { value: 'prosite', label: 'PROSITE', placeholder: 'e.g. PS00348, PS00477' },
  ];

  // debounced annotation search (400 ms, mirrors the gene-check debounce)
  useEffect(() => {
    const q = annotQ.trim();
    const seq = ++annotSeq.current;
    if (!q) { setAnnotResults([]); setAnnotLoading(false); return; }
    setAnnotLoading(true);
    const t = setTimeout(async () => {
      try {
        const r = await geneAnnotQuery(q, annotType, 20);
        if (annotSeq.current !== seq) return;   // stale response
        setAnnotResults(r.results || []);
      } catch {
        if (annotSeq.current === seq) setAnnotResults([]);
      } finally {
        if (annotSeq.current === seq) setAnnotLoading(false);
      }
    }, 400);
    return () => clearTimeout(t);
  }, [annotQ, annotType]);

  const isMeth = omics === 'Meth';

  // per-omics processing notes for the selected dataset (data-process catalog)
  useEffect(() => {
    let stale = false;
    if (!dataset) { setOmicsInfo({}); return; }
    fetchAnalysisOmicsInfo(dataset)
      .then(r => { if (!stale) setOmicsInfo(Object.fromEntries(r.omics.map(o => [o.omics, o]))); })
      .catch(() => { if (!stale) setOmicsInfo({}); });
    return () => { stale = true; };
  }, [dataset]);

  // omics options are filtered by what the selected dataset actually provides —
  // before a dataset is chosen (available is empty) show nothing rather than
  // every type, which would wrongly suggest everything is analyzable.
  const omicsOptions = useMemo(() => {
    const avail = available ?? [];
    return Object.entries(OMICS_FULL)
      .filter(([k]) => avail.includes(k))
      .map(([k, v]) => ({ value: k, label: `${k} — ${v}` }));
  }, [available]);

  // if the selected omics is not offered by the new dataset, fall back to the first available one
  useEffect(() => {
    const avail = available || [];
    if (avail.length && !avail.includes(omics)) onOmics(avail[0]);
  }, [available, omics, onOmics]);

  const verify = useCallback(async (g: string, force = false) => {
    if (!g) return;
    try {
      const r = await searchAnalysisGenes(dataset, omics, g, isMeth ? 100 : 1);
      // stale-response guard for the live input box — force (batch verify after
      // Add) bypasses it because those responses are expected out of order
      if (!force && expectRef.current !== g) return;
      if (isMeth) {
        setProbes(r.items || []);
        setProbeLabels(prev => {
          const next = { ...prev };
          for (const it of r.items || []) next[it.probe] = it.gene || it.probe;
          return next;
        });
      } else {
        setCheck(prev => ({ ...prev, [g]: r.genes.length > 0 ? 'ok' : 'no' }));
      }
    } catch {
      if (!force && expectRef.current !== g) return;
      if (isMeth) setProbes([]);
      else setCheck(prev => ({ ...prev, [g]: 'idle' }));
    }
  }, [dataset, omics, isMeth]);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    const g = input.trim();
    const seq = ++seqRef.current;
    expectRef.current = g;
    if (!g) { setProbes([]); return; }
    setChecking(true);
    // "Searching…" must stay visible until the NEWEST search's response lands —
    // a stale search's early return must not clear the flag while a newer search
    // is still in flight (that flashed "No probes" then the real results).
    timer.current = setTimeout(async () => {
      try {
        await verify(g);
      } finally {
        if (seqRef.current === seq) setChecking(false);
      }
    }, 400);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [input, verify]);

  const addGene = (g?: string) => {
    const raw = (g ?? input).trim();
    if (!raw) return;
    // TextArea accepts one gene per line (also space/comma/semicolon-separated):
    // split into individual symbols instead of treating the whole paste as one
    const items = raw.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
    if (!items.length) return;
    const fresh = items.filter(x => !genes.includes(x));
    if (!fresh.length) { message.info('Gene already in list'); return; }
    if (genes.length + fresh.length > MAX_GENES) {
      const room = MAX_GENES - genes.length;
      if (room <= 0) { message.warning(`Max ${MAX_GENES} genes`); return; }
      message.warning(`Max ${MAX_GENES} genes — only the first ${room} added`);
      onGenes([...genes, ...fresh.slice(0, room)]);
    } else {
      onGenes([...genes, ...fresh]);
    }
    // batch-check availability (found / not available) for every newly added
    // gene — the live input debounce only verifies the box content, not the list
    if (!isMeth) fresh.forEach(g => verify(g, true));
    setInput('');
  };

  // add a canonical symbol resolved by the 'Gene Not Found?' modal
  const addAnnotGene = (symbol: string) => {
    if (genes.includes(symbol)) { message.info('Gene already in list'); return; }
    if (genes.length >= MAX_GENES) { message.warning(`Max ${MAX_GENES} genes`); return; }
    verify(symbol);                       // green/red availability check against the dataset
    onGenes([...genes, symbol]);
    setAnnotOpen(false);
    setAnnotQ('');
    setAnnotResults([]);
    message.success(`${symbol} added to the gene list`);
  };

  const parsed = useMemo(() => genes.map(g => ({
    gene: g,
    status: isMeth ? 'ok' : (check[g] || 'idle'),
    label: isMeth && probeLabels[g] && probeLabels[g] !== g ? `${g} (${probeLabels[g]})` : g,
  })), [genes, check, isMeth, probeLabels]);

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Text strong>Omics type</Text>
      <Tooltip title="The omics data layer to analyze — only the types this dataset actually provides are listed">
        <Select
          style={{ width: '100%', marginTop: 4 }}
          value={omicsOptions.some(o => o.value === omics) ? omics : undefined}
          onChange={onOmics}
          placeholder="Select a dataset to see its supported omics types"
          popupMatchSelectWidth={false}
          options={omicsOptions}
        />
      </Tooltip>
      {omics && omicsInfo[omics] && (
        <div style={{ fontSize: 12, color: 'rgba(0, 0, 0, 0.65)', marginTop: 4, lineHeight: 1.6 }}>
          {omicsInfo[omics].description || 'No processing description available for this omics type.'}
          {(omicsInfo[omics].n_samples > 0 || omicsInfo[omics].n_features > 0) && (
            <span>
              {omicsInfo[omics].n_samples > 0 ? ` · ${omicsInfo[omics].n_samples.toLocaleString()} samples` : ''}
              {omicsInfo[omics].n_features > 0 ? ` · ${omicsInfo[omics].n_features.toLocaleString()} features` : ''}
            </span>
          )}
        </div>
      )}
      {omicsOptions.length > 0 && !omicsOptions.some(o => o.value === omics) && (
        <Text type="warning" style={{ fontSize: 12, marginTop: 2 }}>{omics} not available here</Text>
      )}
      {omicsOptions.length === 0 && (
        <Text type="secondary" style={{ fontSize: 12, marginTop: 2 }}>
          {available && available.length === 0 ? 'Select a dataset in step 1 to see the omics types it supports.' : 'This dataset has no analyzable omics data.'}
        </Text>
      )}
      <Text strong style={{ marginTop: 10 }}>{isMeth ? 'Gene → CpG probes' : 'Genes'}</Text>
      <Paragraph type="secondary" style={{ fontSize: 12, margin: '2px 0 8px' }}>
        {isMeth
          ? 'Methylation is probe-level: type a gene to list its CpG probes in this dataset, then click a probe to add it. Pasting a probe id (e.g. cg00000029) also works.'
          : genes.length === 1
            ? 'Single gene → direct omics grouping.'
            : genes.length > 1 ? 'Multiple genes → average z-score signature (median split High/Low).'
              : 'Type a gene to check availability.'}
      </Paragraph>
      {!isMeth && (
        <Paragraph type="secondary" style={{ fontSize: 12, margin: '0 0 8px' }}>
          <CheckCircleTwoTone twoToneColor="#52c41a" style={{ fontSize: 12, marginRight: 4 }} />
          found in this dataset
          <CloseCircleTwoTone twoToneColor="#ff4d4f" style={{ fontSize: 12, margin: '0 4px 0 10px' }} />
          not available.
        </Paragraph>
      )}
      {isMeth ? (
        <Input
          value={input}
          onChange={e => setInput(e.target.value)}
          placeholder="Type a gene to list its CpG probes (e.g. TP53)"
          allowClear
        />
      ) : (
        <Row gutter={2} align="stretch">
          <Col flex="auto">
            <TextArea
              rows={4} value={input}
              onChange={e => setInput(e.target.value)}
              onPressEnter={e => { e.preventDefault(); addGene(); }}
              placeholder={'TP53\nEGFR\nESR1\n…'}
            />
          </Col>
          <Col flex="none">
            <Tooltip title="Add the typed gene(s) to the list — one gene per line (max 50)">
              <Button onClick={() => addGene()} disabled={!input.trim() || checking}
                style={{ height: '100%' }}>Add</Button>
            </Tooltip>
          </Col>
          <Col flex="none">
            <div style={{ height: '100%', display: 'flex', alignItems: 'flex-end' }}>
              <Tooltip title="Gene not found in this dataset? Look it up by symbol / alias / Entrez / Ensembl / UniProt / RefSeq / GenBank / UCSC / PFAM / PROSITE and add the canonical symbol">
                <Button type="link" size="small"
                  style={{ padding: '0 4px', fontSize: 12, color: '#1a5276' }}
                  onClick={() => setAnnotOpen(true)}>
                  Gene Not Found?
                </Button>
              </Tooltip>
            </div>
          </Col>
        </Row>
      )}
      {isMeth && (
        <div style={{ textAlign: 'right', marginTop: 2 }}>
          <Tooltip title="Gene not found? Look it up by symbol / alias / other identifiers and add the canonical symbol">
            <Button type="link" size="small" style={{ padding: 0, fontSize: 12, color: '#1a5276' }}
              onClick={() => setAnnotOpen(true)}>
              Gene Not Found?
            </Button>
          </Tooltip>
        </div>
      )}
      {isMeth && input.trim() && (
        <div style={{ marginTop: 8, maxHeight: 110, overflow: 'auto', border: '1px solid #f0f0f0', borderRadius: 6, padding: '6px 8px', background: '#fafafa' }}>
          <Text type="secondary" style={{ fontSize: 11 }}>
            {checking ? 'Searching probes…' : probes.length
              ? `${probes.length} probe${probes.length > 1 ? 's' : ''} for “${input.trim()}” — click to add:`
              : `No probes for “${input.trim()}” in this dataset`}
          </Text>
          {probes.length > 0 && (
            <Space size={[6, 6]} wrap style={{ marginTop: 4 }}>
              {probes.map(p => (
                <Tag key={p.probe} style={{ cursor: 'pointer', margin: 0 }}
                  onClick={() => addGene(p.probe)}>
                  {p.probe}
                  {p.gene ? <span style={{ color: '#888' }}> · {p.gene}</span> : null}
                </Tag>
              ))}
            </Space>
          )}
        </div>
      )}
      {parsed.length > 0 && (
        <div style={{ marginTop: 12, maxHeight: 120, overflow: 'auto' }}>
          <Space size={[8, 8]} wrap>
            {parsed.map(p => (
              <Tag key={p.gene} closable onClose={() => onGenes(genes.filter(g => g !== p.gene))}
                style={{ fontSize: 13, padding: '3px 8px', maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                <GeneCheck status={p.status} gene={p.gene} /> {p.label}
              </Tag>
            ))}
          </Space>
        </div>
      )}

      {/* Gene lookup & conversion modal (org.Hs.eg.db) — resolve symbol/Entrez/alias
          to a canonical symbol and add it straight into the gene list */}
      <Modal
        open={annotOpen}
        onCancel={() => setAnnotOpen(false)}
        title={
          <Space>
            <QuestionCircleOutlined style={{ color: '#1a5276' }} />
            <Text strong style={{ fontSize: 15 }}>Gene Lookup &amp; Conversion</Text>
          </Space>
        }
        width={640}
        footer={
          <div style={{ textAlign: 'right' }}>
            <Button size="small" onClick={() => setAnnotOpen(false)}>Close</Button>
          </div>
        }
        bodyStyle={{ maxHeight: '60vh', overflowY: 'auto', padding: '8px 16px' }}
      >
        <Paragraph type="secondary" style={{ fontSize: 12, marginTop: 0 }}>
          Pick the ID type, then search — symbol also matches aliases (e.g. TP53 / P53), Entrez
          (7157), Ensembl (ENSG00000141510), UniProt (P04637), RefSeq (NM_000546), plus
          ENSP / ENST / GenBank / UCSC / PFAM / PROSITE. Canonical symbols can be added to
          the analysis with one click.
        </Paragraph>
        <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
          <Tooltip title="Identifier type to search — 'Symbol' also matches aliases (e.g. P53 → TP53)">
            <Select
              style={{ width: 130 }} value={annotType} onChange={setAnnotType}
              options={ANNOT_TYPES.map(t => ({ value: t.value, label: t.label }))}
            />
          </Tooltip>
          <Input
            prefix={<SearchOutlined />}
            placeholder={ANNOT_TYPES.find(t => t.value === annotType)?.placeholder || 'Search'}
            value={annotQ} onChange={e => setAnnotQ(e.target.value)} allowClear
          />
        </Space.Compact>
        {annotLoading ? (
          <div style={{ textAlign: 'center', padding: '30px 0' }}>
            <Spin />
            <div style={{ marginTop: 8, color: '#8c8fa3', fontSize: 13 }}>Searching…</div>
          </div>
        ) : annotQ.trim() && annotResults.length === 0 ? (
          <Empty description={`No gene found for “${annotQ.trim()}”`} />
        ) : (
          <List
            size="small"
            dataSource={annotResults}
            renderItem={(r: GeneAnnotResult) => (
              <List.Item
                actions={[
                  <Tooltip title="Add this canonical symbol to the gene list (availability is checked against the dataset)">
                    <Button key="add" size="small" type="primary"
                      style={{ background: '#1a5276', fontSize: 12 }}
                      onClick={() => addAnnotGene(r.symbol)}>Add</Button>
                  </Tooltip>,
                ]}
              >
                <div style={{ minWidth: 0 }}>
                  <Space size={8} wrap>
                    <Text strong style={{ fontSize: 13 }}>{r.symbol}</Text>
                    <Tag style={{ fontSize: 11, marginInlineEnd: 0 }}>Entrez {r.entrez}</Tag>
                  </Space>
                  {r.description && (
                    <div style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}>{r.description}</div>
                  )}
                  {r.aliases.length > 0 && (
                    <div style={{ marginTop: 4 }}>
                      {r.aliases.slice(0, 6).map(a => (
                        <Tag key={a} style={{ fontSize: 11, marginBottom: 2 }}>{a}</Tag>
                      ))}
                    </div>
                  )}
                </div>
              </List.Item>
            )}
          />
        )}
      </Modal>
    </div>
  );
};

// ── Step 3: clinical features ──
/** MSigDB collections offered in the pathway picker (key → readable name). */
const MSIGDB_COLLECTIONS: [string, string][] = [
  ['H:hallmark', 'Hallmark'],
  ['C1:positional', 'C1 positional'],
  ['C2:canonical:kegg', 'KEGG'],
  ['C2:canonical:reactome', 'Reactome'],
  ['C2:canonical:biocarta', 'BioCarta'],
  ['C2:canonical:pwid', 'PID'],
  ['C5:go:bp', 'GO biological process'],
  ['C5:go:cc', 'GO cellular component'],
  ['C5:go:mf', 'GO molecular function'],
];

/** 'HALLMARK_APOPTOSIS' → 'APOPTOSIS · HALLMARK' (readable single pathway label). */
const pathwayLabel = (f: string): string => {
  const m = f.match(/^([A-Za-z0-9]+)_(.*)$/);
  return m ? `${m[2].replace(/_/g, ' ')} · ${m[1]}` : f;
};

const ClinStep: React.FC<{
  dataset: string; features: ClinFeature[]; value: string[]; onChange: (v: string[]) => void;
  uploadMode?: boolean;
}> = ({ dataset, features, value, onChange, uploadMode }) => {
  const [q, setQ] = useState('');
  const [sigQ, setSigQ] = useState('');
  const [parQ, setParQ] = useState('');
  const [coll, setColl] = useState<string>('H:hallmark');
  const [pwItems, setPwItems] = useState<string[]>([]);
  const [pwTotal, setPwTotal] = useState(0);
  const [pwQ, setPwQ] = useState('');
  const [pwLoading, setPwLoading] = useState(false);

  const clins = useMemo(() => features.filter(f => f.ftype !== 'sigscore' && f.ftype !== 'paradigm'), [features]);
  const sigs = useMemo(() => features.filter(f => f.ftype === 'sigscore'), [features]);
  const pars = useMemo(() => features.filter(f => f.ftype === 'paradigm'), [features]);
  const clinsF = useMemo(() => clins.filter(f => !q || f.feature.toLowerCase().includes(q.toLowerCase())), [clins, q]);
  const sigsF = useMemo(() => sigs.filter(f => !sigQ || f.feature.toLowerCase().includes(sigQ.toLowerCase())), [sigs, sigQ]);
  const parsF = useMemo(() => pars.filter(f => !parQ || f.feature.toLowerCase().includes(parQ.toLowerCase())), [pars, parQ]);
  const pwF = useMemo(() => pwItems.filter(f => !pwQ || f.toLowerCase().includes(pwQ.toLowerCase())), [pwItems, pwQ]);

  // load pathway gene sets for the selected collection (single entries, no packing)
  useEffect(() => {
    if (!dataset || !coll) return;
    let alive = true;
    setPwLoading(true);
    fetchAnalysisPathways(dataset, coll, '', 500)
      .then(r => { if (alive) { setPwItems(r.items); setPwTotal(r.total); } })
      .catch(() => { if (alive) { setPwItems([]); setPwTotal(0); } })
      .finally(() => { if (alive) setPwLoading(false); });
    return () => { alive = false; };
  }, [dataset, coll]);

  const TRUNCATE = 300;
  const add = (f: string) => {
    if (!value.includes(f) && value.length >= MAX_CLINS) {
      message.warning(`Max ${MAX_CLINS} clinical features — remove one before adding another`);
      return;
    }
    onChange(value.includes(f) ? value.filter(v => v !== f) : [...value, f]);
  };

  const ftypeColor = (t: string) => t === 'survival' ? 'red' : t === 'continuous' ? 'geekblue' : t === 'boolean' ? 'purple' : t === 'sigscore' ? 'geekblue' : t === 'paradigm' ? 'purple' : t === 'msigdb' ? 'volcano' : 'green';
  const FTYPE_TIP: Record<string, string> = {
    survival: 'Survival endpoint — adds Cox regression + Kaplan-Meier curves',
    continuous: 'Continuous variable — split High/Low at the median',
    boolean: 'Binary yes/no variable',
    categorical: 'Categorical variable — one group per category',
    sigscore: 'Signature / score variable (e.g. purity, HRD, immune infiltration) — split High/Low at the median',
    paradigm: 'PARADIGM pathway-activity score — split High/Low at the median',
    msigdb: 'MSigDB ssGSEA pathway gene set — split High/Low at the median',
  };

  /** Renders a feature list with truncation + "type to search" hint. */
  const renderList = (list: ClinFeature[], trunc = TRUNCATE) => {
    const truncated = list.length > trunc;
    const shown = truncated ? list.slice(0, trunc) : list;
    return (
      <div style={{ maxHeight: 260, overflow: 'auto' }}>
        {shown.map((f, idx) => {
          const checked = value.includes(f.feature);
          return (
            <div key={f.feature} onClick={() => add(f.feature)}
              style={{
                display: 'flex', alignItems: 'flex-start', gap: 10, padding: '6px 12px', cursor: 'pointer',
                background: checked ? '#e6f4ff' : (idx % 2 === 1 ? '#eaf2ff' : undefined),
                borderBottom: '1px solid #f5f5f5',
              }}>
              <Checkbox checked={checked} className="clin-check" style={{ marginTop: 3, flexShrink: 0 }} />
              <Text style={{ minWidth: 0, whiteSpace: 'normal', wordBreak: 'break-word', display: 'inline-block', fontWeight: 500 }}>{f.ftype === 'msigdb' ? pathwayLabel(f.feature) : clinDisplay(f.feature)}</Text>
              <Tooltip title={FTYPE_TIP[f.ftype] || 'Feature type'}>
                <Tag color={ftypeColor(f.ftype)} style={{ marginInlineEnd: 0 }}>{ftypeDisplay(f.ftype)}</Tag>
              </Tooltip>
              {f.top && f.top.length > 0 && (
                <Text type="secondary" style={{
                  fontSize: 11, maxWidth: '45%', flexShrink: 0,
                  display: 'inline-block', whiteSpace: 'normal', wordBreak: 'break-word',
                }}
                  title={f.top.map(([v, c]) => `${clinValueDisplay(v, f.feature)} (${c})`).join(' · ')}>
                  {f.top.slice(0, 3).map(([v, c]) => `${clinValueDisplay(v, f.feature)} (${c})`).join(' · ')}
                  {f.top.length > 3 ? ' ...' : ''}
                </Text>
              )}
            </div>
          );
        })}
        {truncated && (
          <div style={{ padding: '10px 12px', fontSize: 12, color: '#8c8fa3', background: '#fafafa', borderTop: '1px solid #f0f0f0' }}>
            {list.length} features — showing the first {trunc}. Type in the search box to filter.
          </div>
        )}
        {shown.length === 0 && <Empty description="No features" style={{ padding: 24 }} />}
      </div>
    );
  };

  /** Pathway entries are plain strings; wrap them as ClinFeature for rendering. */
  const pwFeatures: ClinFeature[] = pwF.map(f => ({ feature: f, ftype: 'msigdb', top: [] }));

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <Text strong style={{ fontSize: 12 }}>Clinical / metadata features</Text>
        <Text type={value.length >= MAX_CLINS ? 'danger' : 'secondary'} style={{ fontSize: 12 }}>
          Selected: {value.length} / {MAX_CLINS}
        </Text>
      </div>
      <Input
        prefix={<SearchOutlined />} placeholder="Search clinical features (e.g. pStage, OS, ER, TMB)"
        value={q} onChange={e => setQ(e.target.value)} allowClear style={{ marginBottom: 12 }}
      />
      <div className="clin-list" style={{ flex: 1, minHeight: 180, overflow: 'auto', border: '1px solid #f0f0f0', borderRadius: 8 }}>
        <Collapse
          size="small"
          defaultActiveKey={['clin']}
          style={{ background: '#fff', borderRadius: 8 }}
          items={[
            {
              key: 'clin',
              label: <Text strong style={{ fontSize: 12.5 }}>Clinical / metadata fields ({clins.length})</Text>,
              children: renderList(clinsF),
            },
            ...(uploadMode ? [] : [
              {
                key: 'sig',
                label: <Text strong style={{ fontSize: 12.5 }}>Signature scores ({sigs.length + pars.length})</Text>,
                children: (
                  <div>
                    <div style={{ display: 'flex', gap: 8, marginBottom: 4 }}>
                      <Input
                        size="small" prefix={<SearchOutlined />} placeholder="Search signatures (e.g. HRD, purity, CIBERSORT)"
                        value={sigQ} onChange={e => setSigQ(e.target.value)} allowClear
                      />
                    </div>
                    <div style={{ fontSize: 11, color: '#8c8fa3', margin: '4px 0 6px' }}>
                      Curated &amp; immune scores ({sigs.length})
                    </div>
                    {renderList(sigsF)}
                    <Divider style={{ margin: '10px 0 4px' }} />
                    <div style={{ display: 'flex', gap: 8, marginBottom: 4 }}>
                      <Input
                        size="small" prefix={<SearchOutlined />} placeholder="Search PARADIGM pathways (e.g. TP53, apoptosis)"
                        value={parQ} onChange={e => setParQ(e.target.value)} allowClear
                      />
                    </div>
                    <div style={{ fontSize: 11, color: '#8c8fa3', margin: '4px 0 6px' }}>
                      PARADIGM pathway activity ({pars.length})
                    </div>
                    {renderList(parsF)}
                  </div>
                ),
              },
              {
                key: 'pw',
                label: (
                  <Text strong style={{ fontSize: 12.5 }}>
                    Pathway gene sets · MSigDB ssGSEA ({pwTotal})
                  </Text>
                ),
                children: (
                  <div>
                    <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                      <Select
                        size="small" style={{ width: 200 }} popupMatchSelectWidth={false}
                        value={coll} onChange={setColl}
                        options={MSIGDB_COLLECTIONS.map(([k, label]) => ({ value: k, label }))}
                      />
                      <Input
                        size="small" prefix={<SearchOutlined />} placeholder="Search gene sets (e.g. apop, immune)"
                        value={pwQ} onChange={e => setPwQ(e.target.value)} allowClear
                      />
                      {pwLoading && <Spin size="small" />}
                    </div>
                    {pwFeatures.length === 0 && !pwLoading && <Empty description="No gene sets in this collection" style={{ padding: 24 }} />}
                    {renderList(pwFeatures)}
                  </div>
                ),
              },
            ]),
          ]}
        />
      </div>
      <Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8 }}>
        {uploadMode
          ? `Features come from your uploaded clinical table. Selecting a survival endpoint (${UPLOAD_SURVIVAL_EP.join(' / ')}) adds Cox regression + Kaplan-Meier curves. Up to ${MAX_CLINS} per analysis.`
          : `All metadata variables present in this dataset are analyzable — staging, receptors, TMB, survival endpoints (OS/DSS/PFI), treatments, immune subtypes, signature scores, and individual MSigDB pathway gene sets. Up to ${MAX_CLINS} per analysis (genes × features capped at ${MAX_GENE_CLIN_PAIRS}).`}
      </Paragraph>
    </div>
  );
};

// ── Result visualizations (echarts) ──

/** Strip characters that are illegal or awkward in download file names. */
const safeFile = (s: string) => s.replace(/[^\w.-]+/g, '-');

/** Wrapper that adds SVG / PNG download buttons (top-right corner) to an
 *  echarts result chart — mirrors the homepage StatsCharts export UX.
 *  Charts render with the SVG renderer so a faithful vector export is always
 *  available; PNG is produced by rasterizing the SVG at 3× on a white
 *  background (analysis charts are light-themed). */
const EChartBox: React.FC<{
  option: any;
  height: number | string;
  width?: number | string;
  fileName: string;
  onEvents?: Record<string, (p: any) => void>;
  style?: React.CSSProperties;
  onReady?: (inst: any) => void;
  gl?: boolean;   // WebGL chart (scatter3D): canvas renderer + PNG-only export
}> = ({ option, height, width, fileName, onEvents, style, onReady, gl }) => {
  const chartRef = useRef<any>(null);
  const handleChartReady = useCallback((inst: any) => {
    chartRef.current = inst;
    onReady?.(inst);
  }, [onReady]);

  // echarts does not auto-resize when only the container height changes —
  // force a resize so a taller box actually re-lays-out the plot
  useEffect(() => {
    chartRef.current?.resize();
  }, [height, width]);

  const getData = useCallback((): string | null => {
    const inst = chartRef.current;
    if (!inst) return null;
    // gl (WebGL) charts never reach here — handleExportPNG captures the DOM
    // via html-to-image instead (getDataURL's GL-layer compositing can be empty).
    const dataUrl = inst.getDataURL({ type: 'svg' });
    const comma = dataUrl.indexOf(',');
    const raw = dataUrl.slice(comma + 1);
    let svgText = dataUrl.includes(';base64') ? atob(raw) : decodeURIComponent(raw);
    // white background for print / publication
    svgText = svgText.replace('<svg ', '<svg style="background:#ffffff" ');
    return svgText;
  }, []);

  const handleExportPNG = useCallback(() => {
    if (gl) {
      // WebGL (echarts-gl) charts: `getDataURL` composites the GL layer with
      // drawImage(webgl canvas), which produces an empty frame in some
      // environments. Capture the rendered DOM instead — html-to-image reads
      // the canvas via toDataURL, which works because echarts-gl creates its
      // GL context with preserveDrawingBuffer: true.
      const dom = chartRef.current?.getDom?.();
      if (!dom) { message.warning('Chart not ready yet'); return; }
      toPng(dom, { backgroundColor: '#ffffff', pixelRatio: 2 })
        .then((url) => triggerDownload(url, `${fileName}.png`))
        .catch((e) => { console.error('PNG export failed', e); message.error('PNG export failed — please try again'); });
      return;
    }
    const data = getData();
    if (data == null) return;
    const blob = new Blob([data], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const scale = 3;
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth * scale;
      canvas.height = img.naturalHeight * scale;
      const ctx = canvas.getContext('2d')!;
      ctx.scale(scale, scale);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, img.naturalWidth, img.naturalHeight);
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      const pngData = canvas.toDataURL('image/png');
      triggerDownload(pngData, `${fileName}.png`);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      console.error('PNG export failed — SVG rasterization error');
      message.error('PNG export failed — please try again');
    };
    img.src = url;
  }, [fileName, getData, gl]);

  const handleExportSVG = useCallback(() => {
    if (gl) { handleExportPNG(); return; }
    const svgText = getData();
    if (svgText == null) return;
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    downloadBlob(blob, `${fileName}.svg`);
  }, [fileName, getData, gl, handleExportPNG]);

  const btnBase: React.CSSProperties = {
    background: 'rgba(255,255,255,0.9)',
    border: '1px solid #d0d5dd',
    borderRadius: 4,
    color: '#555',
    cursor: 'pointer',
    fontSize: 11,
    padding: '1px 6px',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    lineHeight: '16px',
    height: 20,
    appearance: 'none',
    WebkitAppearance: 'none',
    boxShadow: '0 1px 2px rgba(0,0,0,0.08)',
    opacity: 0.4,
    transition: 'opacity 0.2s ease',
  };
  const btnHover = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.style.background = '#fff';
    e.currentTarget.style.color = '#1677ff';
    e.currentTarget.style.borderColor = '#1677ff';
    e.currentTarget.style.opacity = '1';
  };
  const btnLeave = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.style.background = 'rgba(255,255,255,0.9)';
    e.currentTarget.style.color = '#555';
    e.currentTarget.style.borderColor = '#d0d5dd';
    e.currentTarget.style.opacity = '0.4';
  };

  return (
    <div style={{ position: 'relative', ...style }}>
      <ReactECharts key={`${height}-${width}`} option={option} style={{ height, width }} notMerge
        opts={{ renderer: gl ? 'canvas' : 'svg', locale: 'EN' }} onChartReady={handleChartReady} onEvents={onEvents} />
      <div style={{ position: 'absolute', top: 4, right: 10, display: 'flex', gap: 4, zIndex: 10 }}>
        <button type="button" onClick={handleExportSVG} title={gl ? 'Export as PNG' : 'Export as SVG'} style={btnBase}
          onMouseEnter={btnHover} onMouseLeave={btnLeave}>
          <DownloadOutlined style={{ fontSize: 12 }} /> {gl ? 'PNG' : 'SVG'}
        </button>
        <button type="button" onClick={handleExportPNG} title="Export as PNG" style={btnBase}
          onMouseEnter={btnHover} onMouseLeave={btnLeave}>
          <DownloadOutlined style={{ fontSize: 12 }} /> PNG
        </button>
      </div>
    </div>
  );
};

/** Deterministic [0,1) hash from a string — keeps the cap-jitter stable across re-renders. */
const hash01 = (s: string) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h / 0xffffffff;
};

/** Escape user/data text before embedding into an echarts HTML tooltip. */
const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

type FisherDetail = { kind: 'fisher'; omics: string; cl0: string; cl1: string; ll: number; lh: number; hl: number; hh: number; n: number };
type CoxDetail = { kind: 'cox'; nHigh: number; nLow: number };
/** Parse the `detail` string:
 *  Fisher rows: `{omics}Low_in_{cl0}:a;{omics}Low_in_{cl1}:b;{omics}High_in_{cl0}:c;{omics}High_in_{cl1}:d;N:n`
 *  Cox rows: `CoxHR;NHigh:x;NLow:y` */
const parseDetail = (detail: string): FisherDetail | CoxDetail | null => {
  if (detail.startsWith('CoxHR')) {
    const m = detail.match(/CoxHR;NHigh:(\d+);NLow:(\d+)/);
    return m ? { kind: 'cox', nHigh: Number(m[1]), nLow: Number(m[2]) } : null;
  }
  const toks = detail.split(';').filter(Boolean);
  let omics = '', cl0 = '', cl1 = '';
  const cnt: Record<string, number> = {};
  for (const t of toks) {
    const m = t.match(/^(.*?)(Low|High)_in_(.*?):(\d+)$/);
    if (!m) continue;
    omics = m[1];
    const grp = m[2], cl = m[3];
    if (!cl0) cl0 = cl;
    else if (cl !== cl0 && !cl1) cl1 = cl;
    cnt[`${grp}|${cl}`] = Number(m[4]);
  }
  if (!omics) return null;
  const cell = (g: string, c: string) => cnt[`${g}|${c}`] ?? 0;
  const nTok = toks.find(t => t.startsWith('N:'));
  const n = nTok ? Number(nTok.slice(2)) : cell('Low', cl0) + cell('Low', cl1) + cell('High', cl0) + cell('High', cl1);
  return { kind: 'fisher', omics, cl0, cl1, ll: cell('Low', cl0), lh: cell('Low', cl1), hl: cell('High', cl0), hh: cell('High', cl1), n };
};

/** g:Profiler gost-style bubble chart: one column per clinical feature on the x-axis,
 *  -log10(FDR) on the y-axis, bubble size encodes effect size (|log2 OR|, capped).
 *  Color: red = up / blue = down (deep when FDR<0.01, light when 0.01≤FDR<0.05);
 *  grey = not significant. `+`/`−` glyph inside significant bubbles shows the exact
 *  direction (which clinical level the High omics group is enriched in).
 *  Y axis capped at 10: -log10(FDR)>10 points are jittered just above the cap.
 *  X-axis columns are grouped by biology (stage/pathology, molecular markers,
 *  immune, treatment, patient traits, survival — mirrored from FilterModal's
 *  FIELD_GROUPS) instead of the raw submission order, with a gap between groups. */
const CLIN_GROUP_ORDER = ['Stage / Pathology', 'Molecular Markers', 'Immune',
  'Treatment', 'Patient Traits', 'Survival', 'Other'];
const CLIN_GROUP_RULES: [string, RegExp][] = [
  // order matters: first match wins (matched against the raw feature name)
  ['Survival', /^(os|dss|pfi|pfs|dfs|mfs|relapse|recurrence|progression)\b|(os|dss|pfi|pfs|dfs|mfs)\.?months/i],
  ['Treatment', /^therapy:|treatment|response|regimen|drug|chemo|radio|immunotherap|hormone|neoadjuvant|adjuvant/i],
  ['Molecular Markers', /(^|[._])er_?status|(^|[._])pr_?status|her2|tmb|msi|idh|egfr|hpv|pd-?l1|brca|hla|loh|wgd|subtype|mutat|amplif|microsatellite|receptor|ki-?67|p53/i],
  ['Immune', /immune|icb|immuno|til|infiltr|checkpoint|lymphocyte|t ?cell|b ?cell|cd8|cd4/i],
  ['Stage / Pathology', /\bstage\b|grade|margin|lymph|histolog|morphol|tumor\s?class|tumorsize|cancer_status|diag|residual|necrosis|\bp[tnm]\b|\bc[tnm]\b|invasion|metastas/i],
  ['Patient Traits', /age|gender|sex|race|ethnic|bmi|smok|alcohol|menopaus|height|weight|pregnan/i],
];
const clinGroupOf = (clin: string): string => {
  const c = String(clin || '');
  for (const [g, re] of CLIN_GROUP_RULES) if (re.test(c)) return g;
  return 'Other';
};

/** Multi-gene score rows carry `level: 'signature'`; legacy jobs have no
 *  `level` and mark the score with the gene label 'multi-gene z-score'. */
const isSignatureOceaRow = (r: { level?: string; gene: string }) =>
  r.level ? r.level === 'signature' : r.gene === 'multi-gene z-score';

const EnrichBubbleChart: React.FC<{ result: AnalysisResult; scheme?: string }> = ({ result, scheme }) => {
  const option = useMemo(() => {
    const rows = result.ocea || [];
    // x-axis columns grouped by biology (stage → molecular → immune → treatment
    // → patient → survival), with an empty column between groups as a divider
    const catsRaw = Array.from(new Set(rows.map(r => r.clin)));
    const gIdx = (c: string) => CLIN_GROUP_ORDER.indexOf(clinGroupOf(c));
    const sortedCats = [...catsRaw].sort((a, b) => gIdx(a) - gIdx(b) || a.localeCompare(b));
    const cats: string[] = [];
    let lastG: string | null = null;
    for (const c of sortedCats) {
      const g = clinGroupOf(c);
      if (g !== lastG) { cats.push(''); lastG = g; }
      cats.push(clinDisplay(c));
    }
    const colIndex = new Map<string, number>();
    cats.forEach((c, i) => { if (c) colIndex.set(c, i); });
    const yOf = (r: any) => {
      const yRaw = -Math.log10(Math.max(r.fdr, 1e-300));
      // cap at 10; capped points get a small deterministic upward jitter (10.08–10.55)
      return yRaw > 10 ? 10 + 0.08 + 0.47 * hash01(`${r.gene}|${r.clin}|${r.or}`) : yRaw;
    };
    // Overlap-aware deterministic x jitter: within each clinical column,
    // bubbles whose y positions are closer than OVERLAP_THR are fanned out
    // horizontally so dense bubbles stop hiding each other (offset stable
    // across re-renders). The multi-gene score keeps the column centre; per-gene
    // bubbles fan out around it, and a gene whose y coincides with the score is
    // pushed aside so the larger marker never hides it.
    const OVERLAP_THR = 0.85;
    const isSignatureRow = isSignatureOceaRow;
    const byCol = new Map<string, { y: number; idx: number }[]>();
    rows.forEach((r, idx) => {
      if (isSignatureRow(r)) return;
      const c = clinDisplay(r.clin);
      if (!byCol.has(c)) byCol.set(c, []);
      byCol.get(c)!.push({ y: yOf(r), idx });
    });
    // phantom entry for the score marker: it never moves, but makes nearby
    // per-gene bubbles fan out instead of hiding under it
    rows.forEach((r) => {
      if (!isSignatureRow(r)) return;
      const c = clinDisplay(r.clin);
      if (!byCol.has(c)) byCol.set(c, []);
      byCol.get(c)!.push({ y: yOf(r), idx: -1 });
    });
    const xOffsets = new Map<number, number>();
    for (const arr of byCol.values()) {
      const sorted = [...arr].sort((a, b) => a.y - b.y);
      let i = 0;
      while (i < sorted.length) {
        let j = i;
        while (j + 1 < sorted.length && sorted[j + 1].y - sorted[j].y < OVERLAP_THR) j++;
        const n = j - i + 1;
        if (n > 1) {
          // keep the fan inside its own category slot: total spread <= 0.9
          const spread = Math.min(0.26, 0.9 / (n - 1));
          sorted.slice(i, j + 1).forEach((it, k) => {
            if (it.idx >= 0) xOffsets.set(it.idx, (k - (n - 1) / 2) * spread);
          });
        }
        i = j + 1;
      }
    }
    // dense signatures (up to 50 genes) need smaller, lighter gene markers
    const geneCount = rows.filter(r => !isSignatureRow(r)).length;
    const geneScale = geneCount > 30 ? 0.6 : geneCount > 15 ? 0.8 : 1;
    const points = rows.map((r, idx) => {
      const l2 = Math.log2(Math.max(r.or, 1e-4));
      const sig = r.fdr < 0.05;
      const strong = r.fdr < 0.01;
      const up = l2 > 0;
      const yRaw = -Math.log10(Math.max(r.fdr, 1e-300));
      const capped = yRaw > 10;
      const y = yOf(r);
      const det = parseDetail(r.detail);
      const dirText = det && det.kind === 'fisher' ? clinLevelDisplay(up ? det.cl1 : det.cl0) : '';
      const omicsLabel = det && det.kind === 'fisher' ? det.omics : '';
      const signature = isSignatureRow(r);
      return {
        value: [(colIndex.get(clinDisplay(r.clin)) ?? 0) + (xOffsets.get(idx) ?? 0), y, Math.abs(l2)],
        gene: r.gene, clin: clinDisplay(r.clin), or: r.or, or_ci: r.or_ci, fdr: r.fdr, pval: r.pval,
        sig, strong, up, yRaw, capped, dir: up ? '+' : '−', dirText, omicsLabel, signature,
        // The score marker is deliberately bigger and outlined; gene markers
        // shrink for large signatures (up to 50 genes) so one column stays legible.
        symbolSize: signature
          ? Math.max(24, Math.min(34, 20 + Math.abs(l2) * 8))
          : Math.max(7, Math.min(18, (8 + Math.abs(l2) * 8) * geneScale)),
      };
    });
    const bubbleColor = (d: typeof points[number]) => !d.sig ? '#c0c4cc'
      : d.up ? (d.strong ? schemeColor(scheme, 0, '#d4380d') : '#ffa39e')
        : (d.strong ? schemeColor(scheme, 1, '#0958d9') : '#91caff');
    const withStyle = (d: typeof points[number]) => ({
      ...d,
      label: d.sig ? {
        show: true, formatter: d.dir, color: '#fff',
        fontSize: d.signature ? 13 : 11, fontWeight: 700,
        textShadowColor: 'rgba(0,0,0,.3)', textShadowBlur: 3,
      } : { show: false },
      itemStyle: {
        color: bubbleColor(d), opacity: d.signature ? 1 : (geneScale < 1 ? (d.sig ? 0.7 : 0.38) : (d.sig ? 0.8 : 0.5)),
        ...(d.signature ? { borderColor: '#1f1f1f', borderWidth: 2.5 } : {}),
      },
    });
    const genePoints = points.filter(p => !p.signature).map(withStyle);
    const signaturePoints = points.filter(p => p.signature).map(withStyle);
    return {
      textStyle: { fontFamily: ECHARTS_FONT },
      tooltip: {
        formatter: (p: any) => {
          const d = p.data;
          const dirLine = d.dirText
            ? `Direction: <b>${escHtml(d.omicsLabel || 'omics')} High</b> ↔ <b>${escHtml(d.dirText)}</b> (${d.dir === '+' ? 'OR&gt;1' : 'OR&lt;1'})<br/>`
            : '';
          const kind = d.signature ? 'multi-gene score' : 'single gene';
          const family = d.signature ? 'signature' : 'gene';
          return `<b>${d.gene}</b> <span style="color:#888">(${kind})</span> · ${d.clin}<br/>${dirLine}OR=${d.or} [${d.or_ci[0]}, ${d.or_ci[1]}] · FDR=${d.fdr} <span style="color:#888">(${family}-family BH)</span><br/>-log10(FDR)=${d.yRaw.toFixed(2)}${d.capped ? ' (capped)' : ''} · log2(OR)=${Math.log2(Math.max(d.or, 1e-4)).toFixed(2)}`;
        },
      },
      grid: { left: 64, right: 24, top: 16, bottom: 100 },
      xAxis: {
        type: 'category', data: cats, name: 'Clinical variables',
        nameLocation: 'middle', nameGap: 46, nameTextStyle: { fontSize: 13, color: '#000' },
        axisLabel: {
          interval: 0, rotate: 0, fontSize: 13, color: '#000',
          // horizontal labels, at most two words per line so long clinical
          // names wrap instead of being truncated
          formatter: (v: string) => wrapWords(v),
        },
        axisLine: { show: true, lineStyle: { color: '#000' }, onZero: false },
        axisTick: { alignWithLabel: true },
      },
      yAxis: {
        // min -1 puts the x-axis (y=0) one unit below the data so large
        // bubbles can dip below zero without crossing the axis
        type: 'value', name: '-log10(FDR)', min: -1, max: 10.6,
        nameLocation: 'middle', nameGap: 30, nameTextStyle: { fontSize: 13, rotate: 90, color: '#000' },
        axisLabel: { fontSize: 13, color: '#000' },
        axisLine: { show: true, lineStyle: { color: '#000' } },
        axisTick: { show: true, lineStyle: { color: '#000' } },
        splitLine: { lineStyle: { type: 'dashed', color: '#f0f0f0' } },
      },
      series: [
        {
          name: 'Single gene',
          type: 'scatter',
          data: genePoints,
          itemStyle: { borderColor: '#fff', borderWidth: 1, shadowBlur: 4, shadowColor: 'rgba(0,0,0,.10)' },
        },
        {
          name: 'Multi-gene score',
          type: 'scatter',
          data: signaturePoints,
          itemStyle: { borderColor: '#1f1f1f', borderWidth: 2.5, shadowBlur: 8, shadowColor: 'rgba(0,0,0,.18)' },
          markLine: {
            symbol: 'none', silent: true,
            lineStyle: { type: 'dashed', color: '#faad14', width: 1.5 },
            label: {
              formatter: 'FDR = 0.05', position: 'insideEndTop',
              color: '#d46b08', fontSize: 11, fontWeight: 600,
            },
            data: [{ yAxis: -Math.log10(0.05) }],
          },
        },
      ],
    };
  }, [result, scheme]);
  if (!result.ocea?.length) return <Empty description="No enrichment results" />;
  return (
    <div>
      <Space size={18} style={{ marginBottom: 4 }} wrap>
        <span style={{ fontSize: 12 }}>
          <span style={{ display: 'inline-block', width: 14, height: 14, borderRadius: '50%', border: '2.5px solid #1f1f1f', background: '#fff', marginRight: 5, verticalAlign: 'middle' }} />
          Multi-gene score (outlined)
        </span>
        <span style={{ fontSize: 12 }}>
          <span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: '#c0c4cc', marginRight: 5 }} />
          Single gene
        </span>
        <span style={{ fontSize: 12 }}>
          <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: schemeColor(scheme, 0, '#d4380d'), marginRight: 5 }} />
          Up · FDR&lt;0.01
        </span>
        <span style={{ fontSize: 12 }}>
          <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: '#ffa39e', marginRight: 5 }} />
          Up · 0.01–0.05
        </span>
        <span style={{ fontSize: 12 }}>
          <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: schemeColor(scheme, 1, '#0958d9'), marginRight: 5 }} />
          Down · FDR&lt;0.01
        </span>
        <span style={{ fontSize: 12 }}>
          <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: '#91caff', marginRight: 5 }} />
          Down · 0.01–0.05
        </span>
        <span style={{ fontSize: 12 }}>
          <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: '#c0c4cc', marginRight: 5 }} />
          Not significant
        </span>
        <Text type="secondary" style={{ fontSize: 12 }}>Bubble size = |log2(OR)|</Text>
      </Space>
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
        <b>+</b>/<b>−</b> inside bubble: the high group (e.g. expression-high / CNA amp — hover a bubble to see its exact group) is enriched in the <b>latter</b> (<b>+</b>, OR&gt;1) or <b>former</b> (<b>−</b>, OR&lt;1) clinical level of the 2×2 table ·
        dashed line: FDR = 0.05 · y capped at 10 (−log10(FDR)&gt;10 jittered above) ·
        per-gene and multi-gene markers use separate BH families (each FDR is corrected within its own set of tests)
      </Text>
      <EChartBox option={option} height={380} fileName="analysis-association-enrichment" />
    </div>
  );
};

/** Wrap long category labels onto multiple lines: break at word boundaries
 *  first (a whole word moves to the next line rather than being split); only
 *  when a single word itself is too long is it split, with a hyphen appended
 *  at the break (e.g. "adenocarcino-ma"). */
const wrapLabel = (s: string, n = 14) => {
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (w.length > n) {
      // flush current line, then hyphenate the over-long word
      if (cur) { lines.push(cur); cur = ''; }
      let rest = w;
      while (rest.length > n) {
        lines.push(rest.slice(0, n - 1) + '-');
        rest = rest.slice(n - 1);
      }
      cur = rest;   // final chunk starts the next line
      continue;
    }
    const cand = cur ? `${cur} ${w}` : w;
    if (cand.length <= n) {
      cur = cand;
    } else {
      if (cur) lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines.join('\n');
};

/** Colorblind-safe categorical palette (Okabe-Ito, journal-grade). */
const CNS_COLORS = ['#0072B2', '#E69F00', '#009E73', '#CC79A7', '#56B4E9', '#D55E00', '#F0E442', '#999999', '#882255', '#44AA99'];

/** 5-step ramp (low → high) sampled evenly from a palette scheme, for
 *  continuous omics scales (pathview gene fills). Undefined when the Default
 *  scheme is active — the frontend keeps the backend's built-in orange ramp. */
const paletteRamp5 = (scheme: string | undefined): string[] | undefined => {
  if (!scheme) return undefined;
  const pal = COLOR_SCHEMES[scheme];
  if (!pal || !pal.length) return undefined;
  const n = pal.length;
  return [0, 1, 2, 3, 4].map(i => pal[Math.min(n - 1, Math.round((i * (n - 1)) / 4))]);
};

/** The 5-step default omics ramp the backend renders into pathview SVGs —
 *  must match pathway_service.OMICS_RAMP. Palette switches are handled by
 *  swapping these hexes in place in the client, so no re-render is needed. */
const PATHVIEW_DEFAULT_RAMP = ['#FFF3E0', '#FFB74D', '#FF9800', '#F57C00', '#E65100'];

/** Swap a rendered pathview SVG from one 5-step ramp to another, in place.
 *  Placeholder-mediated so overlapping colours between the two ramps cannot
 *  corrupt each other during the swap. */
const swapSvgRamp = (svg: string, from: string[], to: string[]): string => {
  const tmp = from.map((_, i) => `__PVR${i}__`);
  let s = svg;
  from.forEach((c, i) => { s = s.split(c).join(tmp[i]); });
  to.forEach((c, i) => { s = s.split(tmp[i]).join(c); });
  return s;
};

const hexToRgba = (hex: string, alpha: number) => {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
};

/** Boxplot of omics values per clinical group + jittered scatter overlay of the raw
 *  values. Categorical features show one box per category (not a forced High/Low
 *  split); continuous features use High/Low median split. Each group gets its own
 *  color (CNS palette): filled box + same-hue translucent solid points. */
/** Tumor vs normal comparison — narrow side panel next to the group-difference
 *  boxplot (same visual style: box + jitter scatter, Mann-Whitney U p). */
const TumorNormalChart: React.FC<{ tn: TumorNormalData; omicsDesc?: string; scheme?: string }> = ({ tn, omicsDesc, scheme }) => {
  const option = useMemo(() => {
    // normal (control) on the left, tumor on the right; sample size on its own line
    const cats = [`Normal\n(n=${tn.n_normal})`, `Tumor\n(n=${tn.n_tumor})`];
    const boxes = [tn.normal, tn.tumor];
    const vals = [tn.normal_values || [], tn.tumor_values || []];
    const colors = [schemeColor(scheme, 0, CNS_COLORS[0]), schemeColor(scheme, 1, CNS_COLORS[1])];
    const series: any[] = [];
    series.push({
      name: 'box', type: 'boxplot',
      data: boxes.map((b, gi) => ({
        value: [b.lower_whisker, b.q1, b.median, b.q3, b.upper_whisker, b.outliers || []],
        itemStyle: { color: hexToRgba(colors[gi], 0.22), borderColor: colors[gi], borderWidth: 1.5 },
      })),
      tooltip: {
        formatter: (p: any) => {
          const gi = p.dataIndex;
          const b = boxes[gi];
          return `${cats[gi].replace(/\n/g, '<br/>')}<br/>median = ${b.median?.toFixed(3)} · IQR [${b.q1?.toFixed(3)}, ${b.q3?.toFixed(3)}]`;
        },
      },
    });
    boxes.forEach((b, gi) => {
      const pts: [number, number][] = [];
      (vals[gi] || []).forEach((v, vi) => {
        const j = (((vi * 2654435761 + gi * 40503) >>> 0) % 100000) / 100000;
        pts.push([gi + (j - 0.5) * 0.36, v]);
      });
      series.push({
        name: `pts-${gi}`, type: 'scatter', data: pts, symbolSize: 5.5,
        itemStyle: { color: hexToRgba(colors[gi], 0.5) },
        tooltip: { formatter: (p: any) => `${cats[Math.round(p.data[0])].replace(/\n/g, '<br/>')}<br/>value = ${p.data[1]}` },
      });
    });
    const pText = tn.p == null ? 'n/a' : (tn.p < 0.0001 ? tn.p.toExponential(2) : tn.p.toFixed(4));
    return {
      textStyle: { fontFamily: ECHARTS_FONT },
      grid: { left: 46, right: 10, top: 42, bottom: 34 },
      xAxis: {
        type: 'category', data: cats,
        axisLabel: { interval: 0, rotate: 0, fontSize: 12, color: '#000', formatter: (v: string) => wrapWords(v) },
        axisLine: { show: true, lineStyle: { color: '#000', width: 1.2 }, onZero: false },
        axisTick: { alignWithLabel: true },
        splitLine: { show: false },
      },
      yAxis: {
        type: 'value', name: omicsDesc || 'omics value', nameLocation: 'middle', nameGap: 26,
        nameTextStyle: { fontSize: 12, rotate: 90, color: '#000' },
        axisLabel: { fontSize: 12, color: '#000' },
        axisLine: { show: true, lineStyle: { color: '#000' } },
        splitLine: { lineStyle: { type: 'dashed', color: '#f0f0f0' } },
      },
      series,
      graphic: [{
        type: 'text', left: 'center', top: 4,
        style: { text: `Mann-Whitney p = ${pText}`, fill: '#000', fontSize: 12.5, fontFamily: ECHARTS_FONT },
      }],
    };
  }, [tn, omicsDesc, scheme]);
  return <EChartBox option={option} height={380} fileName="analysis-tumor-vs-normal" />;
};

const BoxChart: React.FC<{ result: AnalysisResult; scheme?: string }> = ({ result, scheme }) => {
  const [clin, setClin] = useState<string>('');
  const entries = result.group_diff || [];
  useEffect(() => { if (entries.length && !clin) setClin(entries[0].clin); }, [entries, clin]);
  // many groups (>10): fixed width, but the box height grows with the longest
  // rotated label — bottom space = label length * sin(60°) so nothing overlaps.
  // The label space is NOT capped: bottom = longest label height − 150px,
  // floored at 44px (the default bottom) so short labels can't collapse the
  // grid into a negative height.
  const layout = useMemo(() => {
    const e = entries.find(x => x.clin === clin);
    const many = !!e && e.groups.length > 10;
    if (!many) return { many: false, bottom: 44, height: 380 };
    const maxLen = Math.max(1, ...e!.groups.map(g => clinValueDisplay(g.group).length));
    // ~7px per char at 13px font; vertical projection of a 60°-rotated label ≈ len*0.87
    // − 150px, floored at 44px so the bottom never goes negative
    const bottom = Math.max(44, Math.ceil(maxLen * 7 * 0.87) - 150);
    // plot keeps a tall, fixed height (420px) — bottom = longest label − 150px,
    // uncapped (except the 44px floor), so the outer+inner boxes stay compact
    return { many: true, bottom, height: 36 + 420 + bottom };
  }, [entries, clin]);
  const option = useMemo(() => {
    const e = entries.find(x => x.clin === clin);
    if (!e) return null;
    const cats = e.groups.map(g => layout.many
      ? clinValueDisplay(g.group)
      : `${wrapLabel(clinValueDisplay(g.group), 14)}\n(n=${g.n})`);
    const series: any[] = [];
    // single boxplot series — data order = category order, so each box lands on
    // its own group; per-item itemStyle gives each group its own color.
    series.push({
      name: 'box', type: 'boxplot',
      data: e.groups.map((g, gi) => {
    const color = schemeColor(scheme, gi, CNS_COLORS[gi % CNS_COLORS.length]);
        const b = g.box;
        return {
          value: [b.lower_whisker, b.q1, b.median, b.q3, b.upper_whisker, b.outliers || []],
          itemStyle: { color: hexToRgba(color, 0.22), borderColor: color, borderWidth: 1.5 },
        };
      }),
    });
    e.groups.forEach((g, gi) => {
      const color = schemeColor(scheme, gi, CNS_COLORS[gi % CNS_COLORS.length]);
      // deterministic jittered scatter points per group, same-hue translucent solid points
      const pts: [number, number][] = [];
      (g.values || []).forEach((v, vi) => {
        const j = (((vi * 2654435761 + gi * 40503) >>> 0) % 100000) / 100000;
        pts.push([gi + (j - 0.5) * 0.36, v]);
      });
      series.push({
        name: `pts-${gi}`, type: 'scatter', data: pts, symbolSize: 5.5,
        itemStyle: { color: hexToRgba(color, 0.5) },
      });
    });
    return {
      textStyle: { fontFamily: ECHARTS_FONT },
      // top-level tooltip (same pattern as every other chart on the site): white
      // tip that shows the group label; defensive formatter in case dataIndex
      // is missing, so the tip can never silently fail
      tooltip: {
        trigger: 'item',
        backgroundColor: '#fff', borderColor: '#e5e5e5',
        borderWidth: 1, textStyle: { color: '#000' },
        formatter: (p: any) => {
          if (!p) return '';
          let gi = -1;
          if (p.seriesName === 'box') gi = p.dataIndex;
          else if (typeof p.seriesName === 'string' && p.seriesName.startsWith('pts-')) gi = Math.round(p.value?.[0] ?? -1);
          const name = (cats[gi] || '').replace(/\n/g, '<br/>');
          if (p.seriesName === 'box') {
            const b = e.groups[gi]?.box;
            if (!b) return name;
            return `${name}<br/>median = ${b.median?.toFixed(3)}<br/>Q1 = ${b.q1?.toFixed(3)}<br/>Q3 = ${b.q3?.toFixed(3)}`;
          }
          return `${name}<br/>value = ${p.value?.[1]}`;
        },
      },
      grid: { left: 62, right: 20, top: 36, bottom: layout.bottom },
      xAxis: {
        type: 'category', data: cats, name: clinDisplay(e.clin),
        nameLocation: 'middle', nameGap: 30, nameTextStyle: { fontSize: 13, color: '#000' },
        axisLabel: {
          interval: 0, rotate: layout.many ? 60 : 0,
          margin: 3, align: layout.many ? 'right' : 'center',
          fontSize: 13, color: '#000',
          // wrap at two words per line so long group names stay readable
          formatter: (v: string) => wrapWords(v),
        },
        axisLine: { show: true, lineStyle: { color: '#000', width: 1.2 }, onZero: false },
        axisTick: { alignWithLabel: true },
        splitLine: { show: false },
      },
      yAxis: {
        type: 'value', name: result.omics_desc || 'omics value', nameLocation: 'middle', nameGap: 30,
        nameTextStyle: { fontSize: 13, rotate: 90, color: '#000' },
        axisLabel: { fontSize: 13, color: '#000' },
        axisLine: { show: true, lineStyle: { color: '#000' } },
        splitLine: { lineStyle: { type: 'dashed', color: '#f0f0f0' } },
      },
      series,
      graphic: [{
        type: 'text', left: 'center', top: 6,
        style: { text: `${clinDisplay(e.clin)} — Kruskal-Wallis p = ${e.kw_pval ?? 'n/a'} (χ²=${e.kw_stat})`, fill: '#000', fontSize: 13, fontFamily: ECHARTS_FONT },
      }],
    };
  }, [entries, clin, result, scheme]);
  if (!entries.length) return <Empty description="Group-level difference not available (single-gene omics × categorical clinical)" />;
  const tn = result.tumor_normal;
  return (
    <div>
      {layout.many && (
        <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 4 }}>
          Many groups ({entries.find(x => x.clin === clin)?.groups.length ?? 0}) — plot height 420px · label space {layout.bottom}px (longest label − 150px, min 44px) · total {layout.height}px
        </div>
      )}
      <Tooltip title="Clinical variable to display — boxplot of omics values per group + Kruskal-Wallis p">
      <Select style={{ width: '100%', maxWidth: 360, marginBottom: 8 }} popupMatchSelectWidth={false} value={clin} onChange={setClin}
        options={entries.map(e => ({ value: e.clin, label: `${clinDisplay(e.clin)} (p=${e.kw_pval ?? 'n/a'})` }))} />
      </Tooltip>
      <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          {option && <EChartBox option={option} height={layout.height} fileName="analysis-group-diff" />}
        </div>
        {tn && (
          <div style={{ width: 236, flexShrink: 0 }}>
            <TumorNormalChart tn={tn} omicsDesc={result.omics_desc} scheme={scheme} />
          </div>
        )}
      </div>
    </div>
  );
};

/** KM curve: step function + Greenwood 95% CI band + censor ticks.
 *  Returns { pts, censors } where censors are {t, s} at censored time points. */
const kmCurve = (times: number[], events: number[]) => {
  const joined = times.map((t, i) => ({ t, e: events[i] })).sort((a, b) => a.t - b.t);
  const pts: { t: number; s: number; lo: number; hi: number }[] = [{ t: 0, s: 1, lo: 1, hi: 1 }];
  const censors: { t: number; s: number }[] = [];
  let surv = 1, varLog = 0, atRisk = joined.length, i = 0;
  while (i < joined.length) {
    const t = joined[i].t;
    let d = 0, cnt = 0;
    const from = i;
    while (i < joined.length && joined[i].t === t) {
      if (joined[i].e) d += 1;
      cnt += 1;
      i += 1;
    }
    if (d > 0) {
      // when the remaining at-risk patients all die at this time (atRisk == d)
      // the standard KM estimate drops to 0 — skipping the update would leave
      // the curve on a plateau above zero
      surv *= atRisk > d ? (atRisk - d) / atRisk : 0;
      if (atRisk > d) {
        varLog += d / (atRisk * (atRisk - d));
      }
    }
    const se = surv * Math.sqrt(varLog);
    pts.push({ t, s: surv, lo: Math.max(0, surv - 1.96 * se), hi: Math.min(1, surv + 1.96 * se) });
    for (let k = from; k < i; k++) {
      if (!joined[k].e) censors.push({ t, s: surv });
    }
    atRisk -= cnt;
  }
  return { pts, censors };
};

const OMICS_SHORT: Record<string, string> = {
  Expr: 'expression', Meth: 'methylation', CNA: 'copy-number alteration',
  MUT: 'mutation', Prot: 'protein', Phospho: 'phosphorylation',
  Acetyl: 'acetylation', Glyco: 'glycosylation', Ubi: 'ubiquitination',
};
const CONTINUOUS_OMICS = ['Expr', 'Meth', 'Prot', 'Phospho', 'Acetyl', 'Glyco', 'Ubi'];

const cutoffText = (e: SurvivalEntry): string => {
  // prefer the backend value/scale description (e.g. "cg02087342-TP53 DNA
  // methylation, Beta values"); fall back to a local construction
  const med = CONTINUOUS_OMICS.includes(e.omics) ? ' (median)' : '';
  if (e.omics_desc) {
    // omics_desc may already carry the split note (multi-gene z-score:
    // "... (median split)") — never append "(median)" a second time
    return `cut-off: ${e.omics_desc}${/median/i.test(e.omics_desc) ? '' : med}`;
  }
  const base = e.gene === 'multi-gene z-score' ? 'multi-gene z-score' : e.gene;
  const om = e.omics.startsWith('CNA') ? e.omics : (OMICS_SHORT[e.omics] || e.omics);
  return `cut-off: ${base} ${om}${med}`;
};

const KM_HI_COLOR = '#E69F00';   // Okabe-Ito orange — colorblind-safe pair with blue below
const KM_LO_COLOR = '#0072B2';   // Okabe-Ito blue

/** Nice axis/risk-table step: ~6 ticks across the range (multiples of 1/2/5×10^k). */
const niceStep = (max: number) => {
  const raw = max / 6;
  const mag = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1))));
  const norm = raw / mag;
  let s = 1;
  if (norm > 5) s = 10; else if (norm > 2) s = 5; else if (norm > 1) s = 2;
  return s * mag;
};

/** One square KM panel: curve + 95% CI (translucent group color) + censor ticks,
 *  at-risk rows aligned with the x-axis ticks below, and a stats box (bottom-left). */
const KmPanel: React.FC<{ entry: SurvivalEntry; scheme?: string }> = ({ entry: e, scheme }) => {
  const panel = useMemo(() => {
    const hi = kmCurve(e.high.times, e.high.events);
    const lo = kmCurve(e.low.times, e.low.events);
    const hiColor = schemeColor(scheme, 0, KM_HI_COLOR);
    const loColor = schemeColor(scheme, 1, KM_LO_COLOR);
    const tMax = Math.max(0, ...e.high.times, ...e.low.times);
    const step = niceStep(tMax);
    const ticks: number[] = [];
    for (let t = 0; t <= tMax; t += step) ticks.push(t);
    // axis max must cover the true last follow-up time — ticks stop at the last
    // step multiple (e.g. 60 when tMax=67.3), and clamping the axis to that would
    // clip the final survival step / CI band (ECharts line clip defaults on)
    const xMax = Math.max(ticks[ticks.length - 1] || 0, tMax);
    const atRisk = (times: number[]) => ticks.map(t => times.filter(x => x >= t).length);
    const hiRisk = atRisk(e.high.times);
    const loRisk = atRisk(e.low.times);
    const hiRiskMap = new Map(ticks.map((t, i) => [t, hiRisk[i]]));
    const loRiskMap = new Map(ticks.map((t, i) => [t, loRisk[i]]));
    const hrText = e.hr == null ? 'n/a' : e.hr.toFixed(2);
    const ciText = e.hr_ci ? `${e.hr_ci[0].toFixed(2)}–${e.hr_ci[1].toFixed(2)}` : 'n/a';
    const pRaw = e.logrank_p;
    const pText = pRaw == null ? 'n/a' : (pRaw < 0.0001 ? pRaw.toExponential(2) : pRaw.toFixed(4));
    // 95% CI band: baseline = lo (stacked first), delta = hi-lo stacked on top —
    // the filled area then spans [lo, hi] around the survival curve.
    const ciBand = (pts: { t: number; s: number; lo: number; hi: number }[], color: string, stackId: string) => [
      { type: 'line' as const, step: 'end' as const, showSymbol: false, data: pts.map(p => [p.t, p.lo]),
        lineStyle: { opacity: 0 }, stack: stackId, tooltip: { show: false }, silent: true, z: 1 },
      { type: 'line' as const, step: 'end' as const, showSymbol: false, data: pts.map(p => [p.t, Math.max(0, p.hi - p.lo)]),
        lineStyle: { opacity: 0 }, stack: stackId, areaStyle: { color }, tooltip: { show: false }, silent: true, z: 1 },
    ];
    const censorSeries = (name: string, censors: { t: number; s: number }[], color: string) => ({
      name, type: 'scatter' as const, data: censors.map(c => [c.t, c.s]),
      symbol: 'rect', symbolSize: [1.5, 9], itemStyle: { color }, z: 4,
      tooltip: { show: false }, silent: true,
    });
    const option = {
      textStyle: { fontFamily: ECHARTS_FONT },
      animation: false,
      tooltip: {
        trigger: 'axis' as const,
        formatter: (params: any[]) => params
          .filter((p: any) => p.seriesName === 'High' || p.seriesName === 'Low')
          .map((p: any) => `${p.marker}${p.seriesName}: ${(p.value[1] * 100).toFixed(1)}%`)
          .join('<br/>'),
      },
      grid: [
        { left: 62, right: 16, top: 14, bottom: 92 },
        { left: 62, right: 16, bottom: 4, height: 50 },
      ],
      xAxis: [
        {
          type: 'value', name: 'Months', nameLocation: 'middle', nameGap: 30,
          nameTextStyle: { fontSize: 13, rotate: 0, color: '#000' },
          axisLabel: { fontSize: 13, color: '#000', formatter: (v: number) => String(Math.round(v)) },
          min: 0, max: xMax, interval: step,
          axisLine: { show: true, lineStyle: { color: '#000' } },
          splitLine: { lineStyle: { type: 'dashed', color: '#f0f0f0' } },
        },
        {
          type: 'value', gridIndex: 1, min: 0, max: xMax, interval: step,
          axisLabel: { show: false }, axisTick: { show: false }, axisLine: { show: false },
          splitLine: { show: false },
        },
      ],
      yAxis: [
        {
          type: 'value', name: endpointDisplay(e.endpoint).split(' (')[0], min: 0, max: 1,
          nameLocation: 'middle', nameGap: 30,
          nameTextStyle: { fontSize: 13, rotate: 90, color: '#000' },
          axisLabel: { fontSize: 13, color: '#000', formatter: (v: number) => v.toFixed(1) },
          axisLine: { show: true, lineStyle: { color: '#000' } },
          splitLine: { lineStyle: { type: 'dashed', color: '#f0f0f0' } },
        },
        {
          type: 'category', gridIndex: 1, data: ['Low', 'High'],
          axisLabel: { show: false }, axisTick: { show: false },
          axisLine: { show: false }, splitLine: { show: false },
        },
      ],
      series: [
        { name: 'High', type: 'line', step: 'end', showSymbol: false, data: hi.pts.map(p => [p.t, p.s]),
          lineStyle: { color: hiColor, width: 2 }, z: 3 },
        ...ciBand(hi.pts, 'rgba(230,159,0,.15)', 'ci-hi'),
        { name: 'Low', type: 'line', step: 'end', showSymbol: false, data: lo.pts.map(p => [p.t, p.s]),
          lineStyle: { color: loColor, width: 2 }, z: 3 },
        ...ciBand(lo.pts, 'rgba(0,114,178,.15)', 'ci-lo'),
        censorSeries('censor-hi', hi.censors, hiColor),
        censorSeries('censor-lo', lo.censors, loColor),
        // at-risk rows aligned with the main x-axis ticks (shared min/max/interval)
        {
          name: 'risk-hi', type: 'scatter', xAxisIndex: 1, yAxisIndex: 1,
          data: ticks.map(t => [t, 1]), symbolSize: 0,
          label: { show: true, formatter: (p: any) => String(hiRiskMap.get(p.value[0]) ?? ''), fontSize: 13, color: '#000', position: 'center', offset: [-2, 0] },
          tooltip: { show: false }, silent: true,
        },
        {
          name: 'risk-lo', type: 'scatter', xAxisIndex: 1, yAxisIndex: 1,
          data: ticks.map(t => [t, 0]), symbolSize: 0,
          label: { show: true, formatter: (p: any) => String(loRiskMap.get(p.value[0]) ?? ''), fontSize: 13, color: '#000', position: 'center', offset: [-2, 0] },
          tooltip: { show: false }, silent: true,
        },
      ],
      // annotations above the x-axis (inside the plot, bottom-left): group legend,
      // log-rank P, Cox HR, cut-off — all black text except the group color dots;
      // High/Low at-risk row labels (group-colored, shifted down 2px to center on the rows).
      graphic: [
        { type: 'text', left: 62, bottom: 42, style: { text: 'No. at risk', fontSize: 13, fontFamily: ECHARTS_FONT, fill: '#000', textAlign: 'left' } },
        { type: 'text', left: 24, bottom: 31, style: { text: 'High', fontSize: 13, fontFamily: ECHARTS_FONT, fill: hiColor } },
        { type: 'text', left: 24, bottom: 6, style: { text: 'Low', fontSize: 13, fontFamily: ECHARTS_FONT, fill: loColor } },
        { type: 'text', left: 67, bottom: 176, style: { text: '● High', fontSize: 13, fontFamily: ECHARTS_FONT, fill: hiColor } },
        { type: 'text', left: 131, bottom: 176, style: { text: '● Low', fontSize: 13, fontFamily: ECHARTS_FONT, fill: loColor } },
        { type: 'text', left: 67, bottom: 150, style: { text: `Log-rank P = ${pText}`, fontSize: 13, fontFamily: ECHARTS_FONT, fill: '#000' } },
        { type: 'text', left: 67, bottom: 124, style: { text: `HR (High vs Low) = ${hrText} (95% CI ${ciText})`, fontSize: 13, fontFamily: ECHARTS_FONT, fill: '#000' } },
        { type: 'text', left: 67, bottom: 98, style: { text: cutoffText(e), fontSize: 13, fontFamily: ECHARTS_FONT, fill: '#000' } },
      ],
    };
    return { option };
  }, [e, scheme]);

  return (
    <div style={{
      border: '1px solid #e2e6ed', borderRadius: 10, padding: '8px 10px',
      aspectRatio: '1 / 1', display: 'flex', flexDirection: 'column',
      background: '#fff', minWidth: 0,
    }}>
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8, marginBottom: 2 }}>
        <Text strong style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {e.gene_label || e.gene} · {endpointDisplay(e.endpoint)}
        </Text>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <EChartBox option={panel.option} height="100%" width="100%" style={{ height: '100%' }}
          fileName={`analysis-km-${safeFile(e.gene_label || e.gene)}-${safeFile(e.endpoint)}`} />
      </div>
    </div>
  );
};

/** Kaplan-Meier: one square panel per gene × survival endpoint, 2 per row. */
const KmChart: React.FC<{ result: AnalysisResult; scheme?: string }> = ({ result, scheme }) => {
  const entries = result.survival || [];
  if (!entries.length) {
    return <Empty description="Survival analysis not available (this dataset has no survival data or too few samples)" />;
  }
  return (
    <div>
      <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8, paddingRight: 100 }}>
        All survival endpoints available in this dataset are analyzed automatically (OS / DSS / PFI).
        Each panel shows the Kaplan-Meier curves with 95% CI (translucent band), censoring ticks,
        at-risk numbers aligned with the x-axis ticks (interval auto-scaled to the follow-up range),
        and the log-rank P / Cox HR / cut-off summary.
      </Paragraph>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 16 }}>
        {entries.map(e => <KmPanel key={`${e.gene}|${e.endpoint}`} entry={e} scheme={scheme} />)}
      </div>
    </div>
  );
};

/** Heatmap: mean z-score per gene per clinical group */
const HeatmapChart: React.FC<{ result: AnalysisResult; scheme?: string }> = ({ result, scheme }) => {
  const [clin, setClin] = useState<string>('');
  const [vmRange, setVmRange] = useState<[number, number] | undefined>(undefined);
  const entries = result.heatmap || [];
  useEffect(() => { if (entries.length && !clin) setClin(entries[0].clin); }, [entries, clin]);
  const option = useMemo(() => {
    const e = entries.find(x => x.clin === clin);
    if (!e || !e.rows.length) return null;
    const genes = e.rows.map(r => r.gene_label || r.gene);
    const rawGroups = Array.from(new Set(e.rows.flatMap(r => Object.keys(r.groups))));
    const groups = rawGroups.map(g => clinValueDisplay(g));
    const data = e.rows.map(r => rawGroups.map(g => r.groups[g] ?? null));
    return {
      textStyle: { fontFamily: ECHARTS_FONT },
      tooltip: {
        position: 'top',
        formatter: (p: any) => {
          const v = p.value?.[2];
          return `${genes[p.data[1]]} · ${groups[p.data[0]]}<br/>mean z = ${v == null ? 'n/a' : Number(v).toFixed(3)}`;
        },
      },
      grid: { left: 80, right: 68, top: 10, bottom: 60 },
      xAxis: {
        type: 'category', data: groups, name: 'Clinical variables',
        nameLocation: 'middle', nameGap: 26, nameTextStyle: { fontSize: 13, color: '#000' },
        axisLabel: { fontSize: 13, color: '#000', formatter: (v: string) => wrapWords(v) }, axisLine: { show: true, lineStyle: { color: '#000', width: 1.2 }, onZero: false },
      },
      yAxis: {
        type: 'category', data: genes, name: 'Features',
        nameLocation: 'middle', nameGap: 24, nameTextStyle: { fontSize: 13, rotate: 90, color: '#000' },
        axisLabel: { fontSize: 13, color: '#000' }, axisLine: { show: true, lineStyle: { color: '#000' } },
      },
      visualMap: { min: -1, max: 1, calculable: true, orient: 'vertical', right: 4, top: 8, align: 'left',
        itemWidth: 12, itemHeight: 140, precision: 1, range: vmRange, text: ['1', '-1'],
        inRange: { color: schemeRamp(scheme, ['#0072B2', '#f7f7f7', '#E69F00']) } },
      series: [{
        type: 'heatmap', data: data.map((row, i) => row.map((v, j) => v == null ? [j, i, null] : [j, i, v])).flat(),
        label: { show: false }, emphasis: { itemStyle: { borderColor: '#333', borderWidth: 1 } },
      }],
    };
  }, [entries, clin, vmRange, scheme]);
  if (!entries.length) return <Empty description="Heatmap requires ≥2 genes and a categorical clinical feature" />;
  return (
    <div>
      <Tooltip title="Clinical variable to display — mean z-score heatmap per group">
      <Select style={{ width: '100%', maxWidth: 360, marginBottom: 8 }} popupMatchSelectWidth={false} value={clin} onChange={setClin}
        options={entries.map(e => ({ value: e.clin, label: clinDisplay(e.clin) }))} />
      </Tooltip>
      {option && <EChartBox option={option} height={Math.max(320, entries[0]?.rows?.length * 40 + 120)} fileName="analysis-heatmap"
        onEvents={{ selectchanged: (p: any) => { const r = snapVm(p); if (r) setVmRange(r); } }} />}
    </div>
  );
};

/** Render the `detail` string as a compact 2x2 contingency table
 *  (Fisher rows) or a one-line summary (Cox rows). */
const DetailCell: React.FC<{ detail: string }> = ({ detail }) => {
  const d = parseDetail(detail);
  if (!d) return <Text style={{ fontSize: 12 }}>{detail}</Text>;
  if (d.kind === 'cox') {
    return (
      <Space direction="vertical" size={0} style={{ fontSize: 12 }}>
        <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>Cox HR</Tag>
        <Text type="secondary">nHigh = {d.nHigh} · nLow = {d.nLow}</Text>
      </Space>
    );
  }
  const thStyle: React.CSSProperties = { border: '1px solid #e5e5e5', padding: '1px 7px', fontWeight: 600, textAlign: 'center', background: '#fafafa' };
  const tdStyle: React.CSSProperties = { border: '1px solid #e5e5e5', padding: '1px 7px', textAlign: 'center' };
  // CNA rows name the actual alteration class (amp / del) instead of a vague
  // 'CNA amp High' — the High row is the dominant class, Low is the rest.
  const isCna = d.omics.startsWith('CNA ');
  const hiRow = isCna ? d.omics : `${d.omics} High`;
  const loRow = isCna ? 'CNA others' : `${d.omics} Low`;
  return (
    <Space direction="vertical" size={2} style={{ fontSize: 12 }}>
      <table style={{ borderCollapse: 'collapse', fontSize: 12 }}>
        <thead>
          <tr>
            <th style={thStyle}></th>
            <th style={thStyle}>{clinLevelDisplay(d.cl0) || 'Low'}</th>
            <th style={thStyle}>{clinLevelDisplay(d.cl1) || 'High'}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th style={thStyle}>{loRow}</th>
            <td style={tdStyle}>{d.ll}</td>
            <td style={tdStyle}>{d.lh}</td>
          </tr>
          <tr>
            <th style={thStyle}>{hiRow}</th>
            <td style={tdStyle}>{d.hl}</td>
            <td style={tdStyle}>{d.hh}</td>
          </tr>
        </tbody>
      </table>
      <Text type="secondary" style={{ fontSize: 11 }}>N = {d.n}</Text>
    </Space>
  );
};

// ── Clin-clin association matrix (companion A) ──
const CORR_KIND: Record<string, string> = {
  cramers_v: 'Cramér\'s V', spearman: 'Spearman ρ', eta2: 'η² (eta-squared)',
};
const sigStars = (p: number | null) => (p == null ? '' : p < 0.0001 ? '****' : p < 0.001 ? '***' : p < 0.01 ? '**' : p < 0.05 ? '*' : '');

const ClinCorrChart: React.FC<{ clins: string[]; matrix: (CorrCell | null)[][]; scheme?: string }> = ({ clins, matrix, scheme }) => {
  const [vmRange, setVmRange] = useState<[number, number] | undefined>(undefined);
  const option = useMemo(() => {
    if (!clins.length) return null;
    // single-line labels (professional names); the x-axis always has a
    // scrollbar (slider + wheel) so labels are never cut off, truncate the
    // y-axis labels instead of wrapping them
    const names = clins.map(c => clinDisplay(c));
    return {
      textStyle: { fontFamily: ECHARTS_FONT },
      tooltip: {
        position: 'top',
        formatter: (p: any) => {
          const c = matrix[p.data[1]]?.[p.data[0]] ?? null;
          if (!c) return `${names[p.data[0]]} vs ${names[p.data[1]]}<br/><i>not computable (constant values, too few shared patients, or a singular table)</i>`;
          return `${names[p.data[0]]} vs ${names[p.data[1]]}<br/>${CORR_KIND[c.kind]} = ${c.stat}${c.p != null ? `<br/>P = ${c.p} ${sigStars(c.p)}` : ''}`;
        },
      },
      grid: { left: 150, right: 68, top: 10, bottom: 92 },
      xAxis: {
        type: 'category', data: names, name: 'Clinical variables',
        nameLocation: 'middle', nameGap: 46, nameTextStyle: { fontSize: 13, color: '#000' },
        axisLabel: { interval: 0, fontSize: 13, color: '#000', formatter: (v: string) => wrapWords(v) },
        axisLine: { show: true, lineStyle: { color: '#000', width: 1.2 }, onZero: false }, axisTick: { alignWithLabel: true },
      },
      yAxis: {
        type: 'category', data: names, name: 'Clinical variables',
        nameLocation: 'middle', nameGap: 52, nameTextStyle: { fontSize: 13, rotate: 90, color: '#000' },
        axisLabel: { interval: 0, fontSize: 13, color: '#000', width: 140, overflow: 'truncate' },
        axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { alignWithLabel: true },
      },
      visualMap: { min: 0, max: 1, calculable: true, orient: 'vertical', right: 4, top: 8, align: 'left',
        itemWidth: 12, itemHeight: 140, precision: 1, range: vmRange, text: ['1', '0'],
        inRange: { color: schemeRamp(scheme, ['#ffffd9', '#fdae61', '#d7301f']) } },
      dataZoom: [
        { type: 'slider', xAxisIndex: 0, height: 16, bottom: 8, start: 0, end: 100 },
        { type: 'inside', xAxisIndex: 0 },
      ],
      series: [{
        type: 'heatmap',
        data: clins.flatMap((_, i) => clins.map((_, j) => {
          const c = matrix[i]?.[j] ?? null;
          return [j, i, c ? Math.abs(c.stat) : null];
        })),
        label: {
          show: true, fontSize: 11, color: '#000', lineHeight: 13,
          formatter: (p: any) => {
            const c = matrix[p.data[1]]?.[p.data[0]] ?? null;
            // significance stars on their own line under the statistic
            return c ? `${String(c.stat)}\n${sigStars(c.p)}` : '';
          },
        },
        itemStyle: { borderColor: '#fff', borderWidth: 1 },
        emphasis: { itemStyle: { borderColor: '#333', borderWidth: 1 } },
      }],
    };
  }, [clins, matrix, vmRange, scheme]);
  if (!option) return <Empty description="Requires ≥2 clinical variables" style={{ padding: 24 }} />;
  return <EChartBox option={option} height={Math.max(280, clins.length * 40 + 100)} fileName="analysis-clin-associations"
    onEvents={{ selectchanged: (p: any) => { const r = snapVm(p); if (r) setVmRange(r); } }} />;
};

// ── Gene-gene co-expression matrix (companion B) ──
const CoExprChart: React.FC<{ genes: string[]; labels: string[]; matrix: (number | null)[][]; pMatrix?: (number | null)[][]; scheme?: string }> = ({ genes, labels, matrix, pMatrix, scheme }) => {
  const [vmRange, setVmRange] = useState<[number, number] | undefined>(undefined);
  const option = useMemo(() => {
    if (genes.length < 2) return null;
    const show = labels.length === genes.length ? labels : genes;
    // single-line feature labels; the x-axis always has a scrollbar (slider +
    // wheel) so labels are never cut off
    const names = show;
    return {
      textStyle: { fontFamily: ECHARTS_FONT },
      tooltip: {
        position: 'top',
        formatter: (p: any) => {
          const v = matrix[p.data[1]]?.[p.data[0]];
          const pv = pMatrix?.[p.data[1]]?.[p.data[0]];
          return `${show[p.data[1]]} vs ${show[p.data[0]]}<br/>Spearman ρ = ${v == null ? 'n/a' : v.toFixed(3)}${pv != null ? `<br/>P = ${pv.toExponential(2)} ${sigStars(pv)}` : ''}`;
        },
      },
      grid: { left: 140, right: 68, top: 10, bottom: 92 },
      xAxis: {
        type: 'category', data: names, name: 'Features',
        nameLocation: 'middle', nameGap: 46, nameTextStyle: { fontSize: 13, color: '#000' },
        axisLabel: { interval: 0, fontSize: 13, color: '#000', formatter: (v: string) => wrapWords(v) },
        axisLine: { show: true, lineStyle: { color: '#000', width: 1.2 }, onZero: false }, axisTick: { alignWithLabel: true },
      },
      yAxis: {
        type: 'category', data: names, name: 'Features',
        nameLocation: 'middle', nameGap: 52, nameTextStyle: { fontSize: 13, rotate: 90, color: '#000' },
        axisLabel: { interval: 0, fontSize: 13, color: '#000', width: 130, overflow: 'truncate' },
        axisLine: { show: true, lineStyle: { color: '#000' } }, axisTick: { alignWithLabel: true },
      },
      visualMap: { min: -1, max: 1, calculable: true, orient: 'vertical', right: 4, top: 8, align: 'left',
        itemWidth: 12, itemHeight: 140, precision: 1, range: vmRange, text: ['1', '-1'],
        inRange: { color: schemeRamp(scheme, ['#0072B2', '#f7f7f7', '#E69F00']) } },
      dataZoom: [
        { type: 'slider', xAxisIndex: 0, height: 16, bottom: 8, start: 0, end: 100 },
        { type: 'inside', xAxisIndex: 0 },
      ],
      series: [{
        type: 'heatmap',
        data: genes.flatMap((_, i) => genes.map((_, j) => [j, i, matrix[i]?.[j] ?? null])),
        label: {
          show: true, fontSize: 10, color: '#000', lineHeight: 12,
          formatter: (p: any) => {
            const v = matrix[p.data[1]]?.[p.data[0]];
            const pv = pMatrix?.[p.data[1]]?.[p.data[0]];
            // significance stars on their own line under the rho value
            return v == null ? '' : `${v.toFixed(2)}\n${pv != null ? sigStars(pv) : ''}`;
          },
        },
        itemStyle: { borderColor: '#fff', borderWidth: 1 },
        emphasis: { itemStyle: { borderColor: '#333', borderWidth: 1 } },
      }],
    };
  }, [genes, labels, matrix, vmRange, scheme]);
  if (!option) return <Empty description="Requires ≥2 genes with usable data" style={{ padding: 24 }} />;
  return <EChartBox option={option} height={Math.max(280, genes.length * 42 + 100)} fileName="analysis-gene-coexpression"
    onEvents={{ selectchanged: (p: any) => { const r = snapVm(p); if (r) setVmRange(r); } }} />;
};

/** Associations tab: clin-clin + gene-gene correlation matrices. */
const MutCoocChart: React.FC<{ data: MutCoocResult }> = ({ data }) => {
  const genes = data.genes;
  const pairMap = useMemo(() => {
    const m: Record<string, MutCoocPair> = {};
    for (const pr of data.pairs) m[`${pr.a}\u0000${pr.b}`] = pr;
    return m;
  }, [data]);

  const heat = useMemo(() => {
    let maxMag = 1;
    const cells: [number, number, number][] = [];
    for (let i = 0; i < genes.length; i++) {
      for (let j = 0; j < genes.length; j++) {
        if (i === j) { cells.push([j, i, 0]); continue; }
        const a = genes[i], b = genes[j];
        const pr = pairMap[`${a}\u0000${b}`] || pairMap[`${b}\u0000${a}`];
        if (!pr) { cells.push([j, i, 0]); continue; }
        const mag = Math.min(8, -Math.log10(Math.max(pr.fdr, 1e-9)));
        cells.push([j, i, pr.direction === 'exclusive' ? mag : -mag]);
        maxMag = Math.max(maxMag, mag);
      }
    }
    const option = {
      textStyle: { fontFamily: ECHARTS_FONT },
      tooltip: {
        position: 'top' as const,
        formatter: (p: any) => {
          const i = p.value[1], j = p.value[0];
          if (i === j) return '';
          const a = genes[i], b = genes[j];
          const pr = pairMap[`${a}\u0000${b}`] || pairMap[`${b}\u0000${a}`];
          if (!pr) return `${a} × ${b}<br/>not tested`;
          return `<b>${a} × ${b}</b> — ${pr.direction === 'exclusive' ? 'mutually exclusive' : 'co-occurring'}<br/>` +
            `OR = ${pr.or} · P = ${pr.p.toExponential(2)} · FDR = ${pr.fdr.toExponential(2)}<br/>` +
            `n(A+B+) = ${pr.n_ab} · n(A+B−) = ${pr.n_a} · n(A−B+) = ${pr.n_b} · n(A−B−) = ${pr.n_00}`;
        },
      },
      grid: { left: 60, right: 24, top: 20, bottom: 72 },
      xAxis: { type: 'category', data: genes, axisLabel: { interval: 0, fontSize: 11, rotate: 45, color: '#000', formatter: (v: string) => wrapWords(v) }, splitArea: { show: true } },
      yAxis: { type: 'category', data: genes, axisLabel: { interval: 0, fontSize: 11, color: '#000' }, splitArea: { show: true } },
      visualMap: {
        min: -maxMag, max: maxMag, calculable: false, orient: 'horizontal', left: 'center', bottom: 4,
        inRange: { color: ['#0072B2', '#ffffff', '#D55E00'] },
        text: ['co-occur', 'exclusive'],
        textStyle: { fontSize: 11, color: '#000' },
      },
      series: [{
        type: 'heatmap', data: cells,
        itemStyle: { borderColor: '#fff', borderWidth: 1 },
        emphasis: { itemStyle: { borderColor: '#333', borderWidth: 1 } },
      }],
    };
    return option;
  }, [genes, pairMap]);

  return (
    <div>
      <EChartBox option={heat} height={Math.max(300, genes.length * 40 + 110)} fileName="analysis-mut-cooccurrence" />
      <Table
        size="small" style={{ marginTop: 12 }}
        dataSource={[...data.pairs].sort((x, y) => x.fdr - y.fdr)}
        rowKey={p => `${p.a}-${p.b}`}
        pagination={false}
        columns={[
          { title: 'Gene pair', key: 'pair', render: (_: unknown, r: MutCoocPair) => <Text strong>{r.a} × {r.b}</Text> },
          { title: 'Direction', dataIndex: 'direction', width: 110, render: (d: string) => d === 'exclusive' ? <Tag color="red">exclusive</Tag> : <Tag color="blue">co-occur</Tag> },
          { title: 'OR', dataIndex: 'or', width: 90, align: 'right', sorter: (x: MutCoocPair, y: MutCoocPair) => x.or - y.or },
          { title: 'P', dataIndex: 'p', width: 100, align: 'right', render: (v: number) => v.toExponential(2), sorter: (x: MutCoocPair, y: MutCoocPair) => x.p - y.p },
          { title: 'FDR', dataIndex: 'fdr', width: 100, align: 'right', render: (v: number) => v.toExponential(2), sorter: (x: MutCoocPair, y: MutCoocPair) => x.fdr - y.fdr },
          { title: 'A+B+', dataIndex: 'n_ab', width: 64, align: 'right' },
          { title: 'A+B−', dataIndex: 'n_a', width: 64, align: 'right' },
          { title: 'A−B+', dataIndex: 'n_b', width: 64, align: 'right' },
          { title: 'A−B−', dataIndex: 'n_00', width: 64, align: 'right' },
        ]}
      />
    </div>
  );
};

/** Associations tab: clin-clin + gene-gene correlation matrices. */
const AssociationsChart: React.FC<{ result: AnalysisResult; scheme?: string }> = ({ result, scheme }) => {
  // mut_cooc is an object for MUT jobs, null/[] otherwise (legacy jobs) — only
  // treat it as data when it actually carries pairs.
  const mutCooc = (result.mut_cooc?.pairs?.length || 0) > 0 ? result.mut_cooc! : null;
  return (
  <div>
    <Text strong style={{ fontSize: 13, display: 'block', marginBottom: 6 }}>Clinical variable associations</Text>
    <ClinCorrChart clins={result.corr_clin?.clins || []} matrix={result.corr_clin?.matrix || []} scheme={scheme} />
    <Divider />
    <Text strong style={{ fontSize: 13, display: 'block', marginBottom: 6 }}>Gene co-expression (Spearman, hierarchical clustering)</Text>
    <CoExprChart genes={result.corr_gene?.genes || []} labels={result.corr_gene?.gene_labels || []} matrix={result.corr_gene?.matrix || []} pMatrix={result.corr_gene?.p_matrix} scheme={scheme} />
    {mutCooc && (
      <>
        <Divider />
        <Text strong style={{ fontSize: 13, display: 'block', marginBottom: 6 }}>Mutation co-occurrence / mutual exclusivity</Text>
        <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
          Fisher exact on patient-level 2×2 tables (both mutated / A only / B only / neither), BH-FDR across gene pairs.
          Red = mutually exclusive (OR &lt; 1), blue = co-occurring (OR &gt; 1); colour intensity = −log10 FDR across {mutCooc.n_patients} mutated patients.
        </Paragraph>
        <MutCoocChart data={mutCooc} />
      </>
    )}
    {result.omics === 'MUT' && !mutCooc && (
      <>
        <Divider />
        <Text strong style={{ fontSize: 13, display: 'block', marginBottom: 6 }}>Mutation co-occurrence / mutual exclusivity</Text>
        <Empty
          description={result.genes.length < 2
            ? 'Requires ≥ 2 genes — co-occurrence / exclusivity is tested between gene pairs (add more genes in Step 2)'
            : 'No gene pair was testable — none of the selected genes are mutated in this cohort, or every pair had too few events'}
          style={{ padding: 24 }}
        />
      </>
    )}
  </div>
  );
};

// ── Gene profile plot (companion E) ──

/** Roman numeral → integer (I..X, case-insensitive), else null. */
const romanVal = (s: string): number | null => {
  const map: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
  const t = s.trim().toLowerCase();
  if (!/^[ivx]+$/.test(t)) return null;
  return map[t] ?? null;
};

/** Order rank for a clinical level, so the profile x-axis follows a natural
 *  order: numeric values first (also "21-30" ranges and letter-led values
 *  like "T2" / "Grade 3"), then roman numerals (I < II < III, incl. word +
 *  roman suffix like "Stage II"), then Low < High; anything else keeps the
 *  original (insertion) order via its index tiebreak. */
const levelOrderVal = (s: string, idx: number): [number, number] => {
  const t = s.trim();
  // pure number or number-led value ("3", "-2.5", "21-30")
  const m = t.match(/^[+-]?\d+(?:\.\d+)?/);
  if (m) return [0, parseFloat(m[0])];
  // letter(s) followed by a number ("T2", "Grade 3", "G1") → use the trailing number
  const mn = t.match(/(\d+(?:\.\d+)?)\s*$/);
  if (mn) return [0, parseFloat(mn[1])];
  // roman numeral, standalone or word + roman suffix ("II", "Stage II");
  // require a non-letter char before it so e.g. "Avi" is not misread as "VI"
  const rm = t.match(/(?:^|[^a-z])([ivx]+)$/i);
  if (rm) {
    const r = romanVal(rm[1]);
    if (r != null) return [0, r];
  }
  if (/^low$/i.test(t)) return [1, 0];
  if (/^high$/i.test(t)) return [1, 1];
  return [2, idx];
};

/** Gene profile: mean z-score of each selected gene across the clinical
 *  variable's levels — one line per gene, x-axis = levels in natural order
 *  (numeric / roman / Low<High), so the shape of each gene's expression
 *  across ordered levels is directly comparable. */
const ProfileChart: React.FC<{ result: AnalysisResult; scheme?: string }> = ({ result, scheme }) => {
  const entries = result.profile || [];
  const [clin, setClin] = useState('');
  useEffect(() => { if (entries.length && !clin) setClin(entries[0].clin); }, [entries, clin]);
  const option = useMemo(() => {
    const e = entries.find(x => x.clin === clin);
    if (!e || !e.groups.length) return null;
    // natural order of levels on the x-axis
    const groups = e.groups
      .map((g, i) => ({ g, i }))
      .sort((a, b) => {
        const ka = levelOrderVal(clinValueDisplay(a.g.group), a.i);
        const kb = levelOrderVal(clinValueDisplay(b.g.group), b.i);
        return ka[0] - kb[0] || ka[1] - kb[1] || a.i - b.i;
      })
      .map(x => x.g);
    // one line per gene (order: first group's points, then any genes unique to later groups)
    const genes: string[] = [];
    const labels: Record<string, string> = {};
    for (const g of groups) {
      for (const p of g.points) {
        if (!genes.includes(p.gene)) {
          genes.push(p.gene);
          labels[p.gene] = p.gene_label || p.gene;
        }
      }
    }
    const levels = groups.map(g => clinValueDisplay(g.group));
    return {
      textStyle: { fontFamily: ECHARTS_FONT },
      tooltip: {
        trigger: 'item',
        formatter: (p: any) => {
          const d = p.data as { value?: number; sem?: number; n?: number } | null;
          return `${clinDisplay(e.clin)} · ${p.name}<br/>${p.seriesName}: mean z = ${d?.value?.toFixed(3) ?? 'n/a'} ± ${d?.sem?.toFixed(3) ?? 'n/a'} (n=${d?.n ?? 'n/a'})`;
        },
      },
      legend: { top: 0, type: 'scroll', textStyle: { fontSize: 13 }, data: genes.map(g => labels[g]) },
      grid: { left: 60, right: 20, top: 36, bottom: 44 },
      xAxis: {
        type: 'category', data: levels, name: clinDisplay(e.clin),
        nameLocation: 'middle', nameGap: 30, nameTextStyle: { fontSize: 13, color: '#000' },
        axisLabel: { interval: 0, rotate: 0, fontSize: 13, color: '#000', formatter: (v: string) => wrapWords(v) },
        axisLine: { show: true, lineStyle: { color: '#000', width: 1.2 }, onZero: false }, axisTick: { alignWithLabel: true },
      },
      yAxis: {
        type: 'value', name: 'mean z-score',
        nameLocation: 'middle', nameGap: 34, nameTextStyle: { fontSize: 13, rotate: 90, color: '#000' },
        axisLabel: { fontSize: 13, color: '#000' },
        axisLine: { show: true, lineStyle: { color: '#000' } },
        splitLine: { lineStyle: { type: 'dashed', color: '#f0f0f0' } },
      },
      series: [
        ...genes.map((gene, gi) => ({
          name: labels[gene],
          type: 'line' as const,
          data: groups.map(g => {
            const p = g.points.find(pt => pt.gene === gene);
            return p ? { value: p.mean, sem: p.sem, n: p.n } : null;
          }),
          symbol: 'circle', symbolSize: 6,
          lineStyle: { width: 2, color: schemeColor(scheme, gi, CNS_COLORS[gi % CNS_COLORS.length]) },
          itemStyle: { color: schemeColor(scheme, gi, CNS_COLORS[gi % CNS_COLORS.length]) },
        })),
        // ±SEM whiskers per point (ECharts has no native error-bar type): one
        // custom series per gene, drawn above its line, same colour. The
        // tooltip reports mean ± SEM too, so the figure itself carries the
        // uncertainty the panel promises.
        ...genes.map((gene, gi) => ({
          name: `sem-${gene}`,
          type: 'custom' as const,
          silent: true,
          z: 3,
          tooltip: { show: false },
          encode: { x: 0, y: 1 },
          data: groups.map((g, ci) => {
            const p = g.points.find(pt => pt.gene === gene);
            return p ? [ci, p.mean, p.sem] : null;
          }),
          renderItem: (params: any, api: any) => {
            const cat = api.value(0);
            const mean = api.value(1);
            const sem = api.value(2);
            if (mean == null || sem == null) return null;
            const color = schemeColor(scheme, gi, CNS_COLORS[gi % CNS_COLORS.length]);
            const [x, y] = api.coord([cat, mean]);
            const [, yLo] = api.coord([cat, mean - sem]);
            const [, yHi] = api.coord([cat, mean + sem]);
            return {
              type: 'group',
              children: [
                { type: 'line', shape: { x1: x, y1: yLo, x2: x, y2: yHi }, style: { stroke: color, lineWidth: 1 } },
                { type: 'line', shape: { x1: x - 3.5, y1: yLo, x2: x + 3.5, y2: yLo }, style: { stroke: color, lineWidth: 1 } },
                { type: 'line', shape: { x1: x - 3.5, y1: yHi, x2: x + 3.5, y2: yHi }, style: { stroke: color, lineWidth: 1 } },
              ],
            };
          },
        })),
      ],
    };
  }, [entries, clin, scheme]);
  if (!entries.length) {
    return <Empty description="Profile requires ≥2 genes and a clinical variable with ≥2 groups" style={{ padding: 24 }} />;
  }
  return (
    <div>
      <Tooltip title="Clinical variable to display — mean z-score of each gene across the variable's levels (one line per gene)">
      <Select style={{ width: '100%', maxWidth: 360, marginBottom: 8 }} popupMatchSelectWidth={false}
        value={clin} onChange={setClin}
        options={entries.map(e => ({ value: e.clin, label: clinDisplay(e.clin) }))} />
      </Tooltip>
      {option && <EChartBox option={option} height={380} fileName="analysis-gene-profile" />}
    </div>
  );
};

// ── Forest plot (companion C): univariate Cox HR per variable ──
const forestRowLabel = (r: ForestRow): string => {
  if (r.kind === 'clin') {
    if (r.ref === 'rest') return `${clinDisplay(r.var)}: ${clinValueDisplay(r.group)} vs rest`;
    return `${clinDisplay(r.var)}: ${clinValueDisplay(r.group)} vs ${clinValueDisplay(r.ref)}`;
  }
  return `${r.label} High vs Low`;
};

// shared log-axis window for forest plots: swept from the actual HR/CI range of
// the rows (with a minimum span so a tight CI around HR=1 keeps the reference
// line in context), falling back to the legacy 0.03–30 window when unusable
const forestAxisBounds = (rows: Array<{ hr: number | null; hr_ci: [number, number] | null }>): [number, number] => {
  const valid = rows.filter(r => r.hr != null && r.hr_ci != null);
  if (!valid.length) return [0.03, 30];
  const lo = Math.min(...valid.map(r => r.hr_ci![0]));
  const hi = Math.max(...valid.map(r => r.hr_ci![1]));
  if (!isFinite(lo) || !isFinite(hi) || lo <= 0 || hi <= 0) return [0.03, 30];
  const MIN_FACTOR = 10;
  const mid = Math.sqrt(lo * hi);
  const half = Math.pow(Math.max(hi / lo, MIN_FACTOR), 0.5) * 1.12;
  return [mid / half, mid * half];
};

const ForestChart: React.FC<{ result: AnalysisResult; scheme?: string }> = ({ result, scheme }) => {
  const entries = result.forest || [];
  const mcox = result.mcox || [];
  const mEp = useMemo(() => Array.from(new Set(mcox.map(m => m.endpoint))), [mcox]);
  const [ep, setEp] = useState('');
  useEffect(() => { if (entries.length && !ep) setEp(entries[0].endpoint); }, [entries, ep]);
  const option = useMemo(() => {
    const e = entries.find(x => x.endpoint === ep);
    if (!e || !e.rows.length) return null;
    const rows = e.rows.filter(r => r.hr != null && r.hr_ci != null);
    if (!rows.length) return null;
    const dataBounds = forestAxisBounds(rows);
    const labels = rows.map(forestRowLabel);
    const yIdx = (i: number) => rows.length - 1 - i;   // first row on top
    return {
      textStyle: { fontFamily: ECHARTS_FONT },
      tooltip: {
        trigger: 'item',
        formatter: (p: any) => {
          const r = rows[p.dataIndex];
          return `${labels[p.dataIndex]}<br/>HR = ${r.hr?.toFixed(3)} [${r.hr_ci?.[0].toFixed(3)}, ${r.hr_ci?.[1].toFixed(3)}] · P = ${r.p?.toExponential(2) ?? 'n/a'}<br/>n = ${r.n1} vs ${r.n0}`;
        },
      },
      grid: { left: 10, right: 150, top: 16, bottom: 44 },
      xAxis: {
        type: 'log', name: 'Hazard ratio (log scale)',
        nameLocation: 'middle', nameGap: 30, nameTextStyle: { fontSize: 13, color: '#000' },
        axisLabel: { fontSize: 13, color: '#000' },
        axisLine: { show: true, lineStyle: { color: '#000', width: 1.2 }, onZero: false },
        splitLine: { lineStyle: { type: 'dashed', color: '#f0f0f0' } },
        min: dataBounds[0], max: dataBounds[1],
      },
      yAxis: {
        type: 'category', data: labels,
        axisLabel: { interval: 0, fontSize: 13, color: '#000', width: 300, overflow: 'truncate' },
        axisLine: { show: false }, axisTick: { show: false },
      },
      series: [
        // 95% CI whiskers — one line series per row so each stays a separate segment
        ...rows.map((r, i) => ({
          type: 'line' as const,
          data: [[r.hr_ci![0], yIdx(i)], [r.hr_ci![1], yIdx(i)]],
          lineStyle: { width: 2, color: r.p != null && r.p < 0.05 ? schemeColor(scheme, 0, '#E69F00') : schemeColor(scheme, 1, '#0072B2') },
          symbol: 'none', silent: true, z: 1,
        })),
        {
          type: 'scatter',
          data: rows.map((r, i) => [r.hr, yIdx(i)]),
          symbolSize: 9,
          itemStyle: { color: (p: any) => rows[p.dataIndex].p != null && rows[p.dataIndex].p! < 0.05 ? '#E69F00' : '#0072B2' },
          markLine: {
            silent: true, symbol: 'none',
            lineStyle: { type: 'dashed', color: '#999' },
            label: { show: false },
            data: [{ xAxis: 1 }],
          },
          z: 2,
        },
      ],
    };
  }, [entries, ep, scheme]);
  if (!entries.length && !mcox.length) {
    return <Empty description="Forest plot requires a survival endpoint and ≥1 variable" style={{ padding: 24 }} />;
  }
  return (
    <div>
      <Tooltip title="Survival endpoint for the Kaplan-Meier curves (OS / DSS / PFI)">
      <Select style={{ width: '100%', maxWidth: 240, marginBottom: 8 }} popupMatchSelectWidth={false}
        value={ep} onChange={setEp}
        options={entries.map(e => ({ value: e.endpoint, label: endpointDisplay(e.endpoint) }))} />
      </Tooltip>
      {option && <EChartBox option={option} height={Math.max(240, (option.series.length - 1) * 30 + 90)} fileName="analysis-forest" />}
      {mcox.length === 0 && entries.length > 0 && (
        <Paragraph type="secondary" style={{ fontSize: 12, marginTop: 10, marginBottom: 0 }}>
          <Text strong style={{ color: '#8c8fa3' }}>Multivariate Cox (adjusted)</Text> is not shown — it needs at least one
          usable clinical covariate. Select clinical variables in Step 3 (with variation across patients) to see each
          gene's hazard ratio adjusted for them.
        </Paragraph>
      )}
      {mcox.length > 0 && (
        <>
          <Divider style={{ margin: '20px 0 10px' }} />
          <Text strong style={{ fontSize: 13 }}>Multivariate Cox (adjusted)</Text>
          <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 10 }}>
            Each gene's High/Low group is tested in one Cox model together with the selected clinical variables
            (continuous → median-split High/Low; multi-level categorical → largest group vs rest), so its hazard ratio
            is adjusted for the others. Computed in-process with lifelines — no external R runtime.
          </Paragraph>
          {mEp.map(epk => {
            const models = mcox.filter(m => m.endpoint === epk);
            if (!models.length) return null;
            return (
              <div key={epk} style={{ marginBottom: 14 }}>
                <Text strong style={{ fontSize: 12.5, color: '#555' }}>{endpointDisplay(epk)}</Text>
                {models.map(m => {
                  const rows = m.rows.filter(r => r.hr != null && r.hr_ci != null);
                  if (!rows.length) return null;
                  const mvBounds = forestAxisBounds(rows);
                  const labels = rows.map(r => r.label);
                  const mvOpt = {
                    textStyle: { fontFamily: ECHARTS_FONT },
                    tooltip: {
                      trigger: 'item' as const,
                      formatter: (p: any) => {
                        const r = rows[p.dataIndex];
                        return `${labels[p.dataIndex]}<br/>HR = ${r.hr?.toFixed(3)} [${r.hr_ci?.[0].toFixed(3)}, ${r.hr_ci?.[1].toFixed(3)}] · P = ${r.p?.toExponential(2) ?? 'n/a'}`;
                      },
                    },
                    grid: { left: 10, right: 150, top: 8, bottom: 30 },
                    xAxis: {
                      type: 'log', name: 'Hazard ratio', nameLocation: 'middle', nameGap: 24,
                      nameTextStyle: { fontSize: 11, color: '#000' },
                      axisLabel: { fontSize: 11, color: '#000' },
                      axisLine: { show: true, lineStyle: { color: '#000', width: 1.1 }, onZero: false },
                      splitLine: { lineStyle: { type: 'dashed', color: '#f0f0f0' } },
                      min: mvBounds[0], max: mvBounds[1],
                    },
                    yAxis: {
                      type: 'category', data: labels,
                      axisLabel: { interval: 0, fontSize: 11, color: '#000', width: 260, overflow: 'truncate' },
                      axisLine: { show: false }, axisTick: { show: false },
                    },
                    series: [
                      ...rows.map((r, i) => ({
                        type: 'line' as const,
                        data: [[r.hr_ci![0], rows.length - 1 - i], [r.hr_ci![1], rows.length - 1 - i]],
                        lineStyle: { width: 2, color: r.p != null && r.p < 0.05 ? '#E69F00' : '#0072B2' },
                        symbol: 'none', silent: true, z: 1,
                      })),
                      {
                        type: 'scatter', data: rows.map((r, i) => [r.hr, rows.length - 1 - i]), symbolSize: 8,
                        itemStyle: { color: (p: any) => rows[p.dataIndex].p != null && rows[p.dataIndex].p! < 0.05 ? '#E69F00' : '#0072B2' },
                        markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#999' }, label: { show: false }, data: [{ xAxis: 1 }] },
                        z: 2,
                      },
                    ],
                  };
                  return (
                    <div key={m.gene} style={{ margin: '6px 0 12px' }}>
                      <Text style={{ fontSize: 12 }}>
                        <Text strong>{m.gene_label}</Text> · n = {m.n} · adjusted for {m.covs.join(', ')}
                      </Text>
                      <EChartBox option={mvOpt} height={Math.max(150, rows.length * 30 + 55)} fileName={`analysis-multivar-cox-${epk}-${m.gene}`} />
                    </div>
                  );
                })}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
};

// ── Sankey patient-flow (companion F) ──
const SankeyChart: React.FC<{ data?: SankeyData; scheme?: string }> = ({ data, scheme }) => {
  // display labels shared by the chart option and the canvas-width estimate
  const labelMap: Record<string, string> = {};
  for (const n of data?.nodes || []) labelMap[n.name] = `${clinDisplay(n.clin)}: ${clinValueDisplay(n.level)}`;
  const option = useMemo(() => {
    const nodes = data?.nodes || [];
    const links = data?.links || [];
    if (!nodes.length) return null;
    // one Okabe-Ito color per variable layer, so nodes of the same variable share a hue
    const clinColor: Record<string, string> = {};
    (data?.clins || []).forEach((c, i) => { clinColor[c] = schemeColor(scheme, i, CNS_COLORS[i % CNS_COLORS.length]); });
    return {
      textStyle: { fontFamily: ECHARTS_FONT },
      tooltip: {
        trigger: 'item', triggerOn: 'mousemove',
        formatter: (p: any) => p.dataType === 'edge'
          ? `${p.data.source} → ${p.data.target}<br/>N = ${p.data.value}`
          : `${p.name}<br/>N = ${p.value}`,
      },
      series: [{
        type: 'sankey',
        left: 20, right: 160, top: 16, bottom: 16,
        nodeWidth: 14, nodeGap: 14,
        data: nodes.map(n => ({ name: labelMap[n.name], itemStyle: { color: clinColor[n.clin] || '#999999' } })),
        links: links.map(l => ({ source: labelMap[l.source], target: labelMap[l.target], value: l.value })),
        label: { fontSize: 13, color: '#000' },
        lineStyle: { color: 'gradient', opacity: 0.45 },
        emphasis: { focus: 'adjacency' },
      }],
    };
  }, [data, scheme]);
  if (!option) return <Empty description="Sankey requires ≥2 categorical clinical variables" style={{ padding: 24 }} />;
  // wide canvas + horizontal scrollbar so long right-hand labels are never cut off
  const layers = Math.max(1, data?.clins?.length || 1);
  const maxLabelLen = (data?.nodes || []).reduce((m, n) => Math.max(m, labelMap[n.name]?.length || 0), 12);
  const chartWidth = Math.max(760, layers * 200 + maxLabelLen * 8 + 80);
  return (
    <div style={{ overflowX: 'auto' }}>
      <EChartBox option={option} height={420} width={chartWidth} fileName="analysis-sankey" />
    </div>
  );
};

/** Sankey inclusion/exclusion diagnosis: the tab explains exactly which of the
 *  user's selected variables were plotted (a subset — first 4 in selection
 *  order, categorical, ≥ 20 patients, 2–12 groups) and why the rest were not. */
const SankeyEligibility: React.FC<{ data: SankeyData }> = ({ data }) => {
  const included = data.clins || [];
  const skipped = data.skipped || [];
  const total = data.selected ?? included.length + skipped.length;
  if (!included.length && !skipped.length) return null;
  return (
    <div style={{ marginTop: 8, fontSize: 13, lineHeight: 1.9 }}>
      <Text strong style={{ fontSize: 13 }}>Which variables are plotted:</Text>
      <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
        <li>
          <Text strong>{included.length} of {total}</Text> selected variable{total !== 1 ? 's' : ''} plotted
          {included.length ? ` — ${included.map(clinDisplay).join(' / ')}` : ''}.
          {included.length > 1 ? ' Layer order follows your selection order.' : ''}
        </li>
        {skipped.length > 0 && (
          <li>
            <Text strong>Not included:</Text>{' '}
            {skipped.map((s, i) => (
              <span key={`${s.clin}-${i}`}>
                {i > 0 && ' · '}
                <Text code>{clinDisplay(s.clin)}</Text> — {s.reason}
              </span>
            ))}
          </li>
        )}
      </ul>
    </div>
  );
};

/** ROC curves: one curve per binary comparison (tumor vs normal + each
 *  two-group clinical variable), AUC shown in a custom HTML legend to the right
 *  of the square plot; clicking a legend entry toggles its curve. */
const RocChart: React.FC<{ curves: RocCurve[]; clins?: string[]; scheme?: string }> = ({ curves, clins, scheme }) => {
  const instRef = useRef<any>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  const legendItems = useMemo(() => {
    const items: { name: string; color: string }[] = [];
    // chance reference first (top row)
    items.push({ name: 'Chance (AUC=0.5)', color: '#999' });
    curves.forEach((c, i) => {
      const label = c.name
        ? c.name
        : `${clinDisplay(c.clin || '')}: ${clinValueDisplay(c.groups?.[1] || '')} vs ${clinValueDisplay(c.groups?.[0] || '')}`;
      items.push({ name: `${label} (AUC=${c.auc.toFixed(3)}, n=${c.n_pos + c.n_neg})`, color: schemeColor(scheme, i, CNS_COLORS[i % CNS_COLORS.length]) });
    });
    return items;
  }, [curves, scheme]);

  const toggle = (name: string) => {
    setHidden(prev => {
      const n = new Set(prev);
      if (n.has(name)) n.delete(name); else n.add(name);
      return n;
    });
    instRef.current?.dispatchAction({ type: 'legendToggleSelect', name });
  };

  const option = useMemo(() => {
    const series: any[] = [];
    curves.forEach((c, i) => {
      const color = schemeColor(scheme, i, CNS_COLORS[i % CNS_COLORS.length]);
      const label = c.name
        ? c.name
        : `${clinDisplay(c.clin || '')}: ${clinValueDisplay(c.groups?.[1] || '')} vs ${clinValueDisplay(c.groups?.[0] || '')}`;
      series.push({
        name: `${label} (AUC=${c.auc.toFixed(3)}, n=${c.n_pos + c.n_neg})`,
        type: 'line',
        data: c.fpr.map((f, j) => [f, c.tpr[j]]),
        showSymbol: false,
        lineStyle: { width: 2, color },
        itemStyle: { color },
        emphasis: { lineStyle: { width: 3 } },
      });
    });
    return {
      textStyle: { fontFamily: ECHARTS_FONT },
      animationDuration: 1000,
      tooltip: {
        trigger: 'item',
        formatter: (p: any) => `${p.seriesName}<br/>FPR = ${p.data[0].toFixed(3)} · TPR = ${p.data[1].toFixed(3)}`,
      },
      legend: { show: false },
      grid: { left: 56, right: 20, top: 24, bottom: 40 },
      xAxis: {
        type: 'value', name: 'False positive rate', min: 0, max: 1,
        nameLocation: 'middle', nameGap: 30, nameTextStyle: { fontSize: 13, color: '#000' },
        axisLabel: { fontSize: 13, color: '#000' },
        axisLine: { show: true, lineStyle: { color: '#000', width: 1.2 }, onZero: false },
        splitLine: { lineStyle: { type: 'dashed', color: '#f0f0f0' } },
      },
      yAxis: {
        type: 'value', name: 'True positive rate', min: 0, max: 1,
        nameLocation: 'middle', nameGap: 34, nameTextStyle: { fontSize: 13, rotate: 90, color: '#000' },
        axisLabel: { fontSize: 13, color: '#000' },
        axisLine: { show: true, lineStyle: { color: '#000' } },
        splitLine: { lineStyle: { type: 'dashed', color: '#f0f0f0' } },
      },
      series: [
        // dashed y = x reference line first so its legend entry sits on the top row
        {
          name: 'Chance (AUC=0.5)',
          type: 'line',
          data: [[0, 0], [1, 1]],
          showSymbol: false,
          lineStyle: { type: 'dashed', width: 1.2, color: '#999' },
          tooltip: { show: false },
          z: 0,
        },
        ...series,
      ],
    };
  }, [curves, scheme]);

  if (!curves.length) return <Empty description="ROC not available — requires a continuous omics layer and at least one binary comparison (tumor vs normal or a two-group clinical variable)" />;
  const skipped = (clins || []).filter(c => !curves.some(cc => cc.clin === c));
  return (
    <div>
      <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
        ROC curves evaluate how well the omics value (single-gene value or multi-gene average z-score) discriminates
        each binary group pair; AUC = 1 perfect, 0.5 = chance. Curves are oriented so they lie above the diagonal
        (AUC ≥ 0.5; the group order in the legend reflects the positive direction). Only variables with exactly two
        groups produce a curve. Click a legend entry to show / hide its curve.
      </Paragraph>
      {skipped.length > 0 && (
        <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
          Skipped (not binary / no two-group data): {skipped.map((c, i) => <Text code key={c}>{clinDisplay(c)}{i < skipped.length - 1 ? ', ' : ''}</Text>)}
        </Paragraph>
      )}
      <div style={{ display: 'flex', gap: 18, alignItems: 'flex-start' }}>
        <div style={{ flex: '1 1 auto', maxWidth: 560, aspectRatio: '1 / 1', minWidth: 0 }}>
          <EChartBox option={option} height="100%" width="100%" style={{ height: '100%' }}
            fileName="analysis-roc" onReady={inst => { instRef.current = inst; }} />
        </div>
        <div style={{ flexShrink: 0, width: 240, paddingTop: 4 }}>
          {legendItems.map(item => {
            const off = hidden.has(item.name);
            return (
              <div key={item.name} onClick={() => toggle(item.name)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 7, padding: '4px 6px', cursor: 'pointer',
                  fontSize: 12, lineHeight: 1.4, borderRadius: 6, color: '#333',
                  opacity: off ? 0.35 : 1, textDecoration: off ? 'line-through' : 'none',
                  background: off ? '#fafafa' : undefined,
                }}>
                <span style={{ flexShrink: 0, width: 14, height: 8, borderRadius: 2, background: item.color, display: 'inline-block' }} />
                <span style={{ minWidth: 0, wordBreak: 'break-word' }}>{item.name}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

/** Extract a user-facing GSEA error from a failed request. 4xx business
 *  errors carry the real reason in the response detail (e.g. "GSEA cannot run
 *  for this dataset / clinical variable") — surfacing that instead of the
 *  generic "server did not respond" so the user knows a retry won't help. */
const gseaErrMsg = (e: any): string => {
  const status = e?.response?.status;
  const detail = e?.response?.data?.detail;
  if (status >= 400 && status < 500 && typeof detail === 'string' && detail) return detail;
  if (e?.code === 'ECONNABORTED') return 'The GSEA request timed out — the dataset may be large; please retry.';
  return 'The GSEA server did not respond — please retry.';
};

/** KEGG pathway mapping (pathview-style): top pathways with >= 5 hit genes,
 *  ranked by significance, each rendered as KGML-based SVG (hit genes red). */
const GseaChart: React.FC<{ result: AnalysisResult; scheme?: string }> = ({ result, scheme }) => {  // Legacy jobs ship `result.gsea` fully computed — show it directly; new jobs
  // return an empty array and GSEA is computed on demand with salami-sliced
  // permutations (first poll ~10 perms, then 20 per poll until 300).
  const cached = result.gsea || [];
  // semantic colours from the selected palette: positive NES = up in the High
  // group (orange by default), negative = up in Low (blue by default).
  // Index 0 = High/positive in every panel (KM High, ROC, association up),
  // so a non-default palette keeps the same semantics across tabs.
  const posC = schemeColor(scheme, 0, '#E69F00');
  const negC = schemeColor(scheme, 1, '#0072B2');
  const cachedClin = (c: string) => cached.find(d => d.clin === c) || null;
  const candidates = cached.length
    ? cached.map(d => d.clin)
    : (result.clins || []).filter(c => !/^(age|gender|sex|race|ethnicity|bmi|weight|height|smok|alcohol)/i.test(c));
  const [contrasts, setContrasts] = useState<GseaContrast[]>([]);
  const [contrastsLoaded, setContrastsLoaded] = useState(false);
  // flat option key "clin\u0000groupA\u0000groupB" so the whole contrast (not
  // just the variable) is selectable; legacy cached entries use bare clin keys
  const cKey = (c: { clin: string; group_a?: string; group_b?: string }) =>
    `${c.clin}\u0000${c.group_a ?? ''}\u0000${c.group_b ?? ''}`;
  const [selKey, setSelKey] = useState<string>('');
  const [entry, setEntry] = useState<GseaEntry | null>(cached.length ? cachedClin(candidates[0] || '') : null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<{ done: number; target: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selId, setSelId] = useState<string>('');
  const hasCached = cached.length > 0;

  // pull the selectable contrast list once per dataset (pairwise level combos);
  // legacy jobs keep their precomputed per-clin entries instead
  useEffect(() => {
    if (hasCached) return;
    let alive = true;
    setContrasts([]);
    setSelKey('');
    fetchGseaContrasts({ project: result.project, omics: result.omics })
      .then(r => {
        if (!alive) return;
        setContrasts(r.contrasts);
        setContrastsLoaded(true);
        if (r.contrasts.length) setSelKey(cKey(r.contrasts[0]));
      })
      .catch((e) => { if (alive) { setContrastsLoaded(true); setError(gseaErrMsg(e)); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result.project, result.omics, hasCached]);

  // parse the selected contrast out of the flat option key
  const sel = useMemo(() => {
    if (!selKey) return null;
    const [clin, ga, gb] = selKey.split('\u0000');
    return { clin, group_a: ga || undefined, group_b: gb || undefined };
  }, [selKey]);

  useEffect(() => {
    if (!sel || !sel.clin) return;
    const hit = cachedClin(sel.clin);
    if (hit) { setEntry(hit); setLoading(false); setProgress(null); setError(null); return; }
    if (result.omics !== 'Expr') { setEntry(null); setLoading(false); setError(null); return; }
    let alive = true;
    let cancelled = false;
    let timer = 0;
    setLoading(true); setError(null); setProgress(null); setEntry(null);
    const tick = async () => {
      try {
        const r = await fetchGseaTick({
          project: result.project, omics: result.omics, clin: sel.clin,
          group_a: sel.group_a, group_b: sel.group_b,
        });
        if (!alive) return;
        setProgress({ done: r.perm_done, target: r.perm_target });
        if (r.entry && r.entry.sets.length) setEntry(r.entry);
        if (r.status === 'done') { setLoading(false); return; }
        if (r.status === 'error') { setError('GSEA cannot run for this dataset / clinical variable.'); setLoading(false); return; }
        if (!cancelled) timer = window.setTimeout(tick, 900);
      } catch (e) {
        if (alive) { setError(gseaErrMsg(e)); setLoading(false); }
      }
    };
    tick();
    return () => { alive = false; cancelled = true; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selKey, result.project, result.omics]);

  // display options: every contrast with its two levels and group sizes
  const clinOptions = useMemo(() => {
    if (hasCached) {
      return candidates.map(c => ({
        value: c, label: `${clinDisplay(c)} — High (${cachedClin(c)!.n_high}) vs Low (${cachedClin(c)!.n_low})`,
      }));
    }
    return contrasts.map(c => ({
      value: cKey(c),
      label: `${clinDisplay(c.clin)} — ${c.group_a} vs ${c.group_b} (n=${c.n_a} vs ${c.n_b})`,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contrasts, hasCached, candidates, cached]);
  // names of the two compared groups for the copy (fall back to High/Low)
  const gA = sel?.group_a || (entry?.group_a) || 'High';
  const gB = sel?.group_b || (entry?.group_b) || 'Low';

  const barSets = useMemo(() => {
    if (!entry) return [];
    // classic fgsea layout: top |NES| positives (High-enriched) on top (NES desc),
    // top |NES| negatives (Low-enriched) at the bottom (NES asc) — 15 each (30
    // total) so the negatives always show even when positive sets dominate
    const pos = entry.sets.filter(s => s.nes != null && s.nes >= 0)
      .sort((a, b) => (b.nes! - a.nes!));
    const neg = entry.sets.filter(s => s.nes != null && s.nes < 0)
      .sort((a, b) => (a.nes! - b.nes!));
    return [...pos.slice(0, 15), ...neg.slice(0, 15)];
  }, [entry]);

  // human-readable pathway name (falls back to the hsa id without the db prefix);
  // the " - Homo sapiens (human)" species suffix is stripped everywhere it appears
  const gseaName = (s: GseaSet) =>
    (s.name || s.id.replace(/^[a-z]+:/, '')).replace(/\s*-\s*Homo sapiens \(human\)\s*/gi, '').trim();
  // short form (same as gseaName — the species suffix removal is built in)
  const gseaShort = (s: GseaSet) => gseaName(s);
  const gseaId = (s: GseaSet) => s.id.replace(/^[a-z]+:/, '');
  // plain (non-exponential) P/FDR formatting — values here are rarely tiny
  const fmtP = (v: number | null | undefined) => {
    if (v == null) return 'n/a';
    return v < 0.0001 ? '<0.0001' : v.toFixed(4);
  };

  const option = useMemo(() => {
    if (!barSets.length) return null;
    return {
      textStyle: { fontFamily: ECHARTS_FONT },
      tooltip: {
        trigger: 'item', confine: true,
        formatter: (p: any) => {
          const s = barSets[p.dataIndex];
          // leading-edge genes: backend caps at 20 — show all of them, and only
          // add an ellipsis when there really are more than 20
          const lead = s.lead || [];
          const leadTxt = `${lead.slice(0, 20).join(', ')}${lead.length > 20 ? '…' : ''}`;
          return `<b>${gseaName(s)}</b> <span style="color:#888">(${gseaId(s)})</span><br/>NES = ${s.nes} · P = ${fmtP(s.p)} · FDR = ${fmtP(s.fdr)} · size = ${s.size} genes<br/>${leadTxt}`;
        },
      },
      // clean native layout: pathway names sit on the category axis (auto
      // width, wrap at 200px, full name never truncated) — the bars get all
      // remaining width. No manual label margins, no forced overflow.
      grid: { left: 'auto', right: 44, top: 10, bottom: 30 },
      xAxis: {
        type: 'value', name: 'NES', nameLocation: 'middle', nameGap: 24,
        nameTextStyle: { fontSize: 13, color: '#000' },
        axisLabel: { fontSize: 13, color: '#000' },
        axisLine: { show: true, lineStyle: { color: '#000', width: 1.1 } },
        splitLine: { lineStyle: { type: 'dashed', color: '#f0f0f0' } },
      },
      yAxis: {
        type: 'category', inverse: true, data: barSets.map(gseaShort),
        // names wrap inside a 300px budget (complete name, never truncated);
        // grid left auto-sizes to the widest wrapped line
        axisLabel: {
          fontSize: 13, color: '#000', width: 300, overflow: 'break',
          lineHeight: 14, margin: 10,
        },
        axisLine: { show: false }, axisTick: { show: false },
      },
      series: [{
        type: 'bar', barWidth: 20,
        // per-bar styling: significant -> posC/negC, otherwise grey; rounded
        // cap on the extending end (right for positive, left for negative)
        data: barSets.map(s => ({
          value: s.nes,
          itemStyle: {
            // colour by FDR (what the panel tells users to quote); a bar that
            // is nominally P<0.05 but not FDR-significant stays grey
            color: (s.fdr != null && s.fdr < 0.05)
              ? (s.nes! >= 0 ? posC : negC)
              : 'rgba(150,150,150,0.45)',
            borderRadius: (s.nes ?? 0) >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4],
          },
        })),
        // P value at the extending end of each bar — default vertical anchor
        // (as before centring) plus a 3px vertical nudge
        label: {
          show: true, fontSize: 13, color: '#000', distance: 4, offset: [0, 3],
          position: (p: any) => ((barSets[p.dataIndex]?.nes ?? 0) >= 0 ? 'right' : 'left'),
          formatter: (p: any) => {
            const s = barSets[p.dataIndex];
            return s.p != null ? `P = ${fmtP(s.p)}` : '';
          },
        },
      }],
    };
  }, [barSets, posC, negC]);

  // classic GSEA running-sum panel: click a bar to switch; default = leftmost bar
  const activeSet = useMemo(() => {
    if (!entry) return null;
    return entry.sets.find(s => s.id === (selId || barSets[0]?.id)) || entry.sets[0] || null;
  }, [entry, selId, barSets]);

  const curveOption = useMemo(() => {
    if (!activeSet || !activeSet.curve || !activeSet.curve.length) return null;
    const c = activeSet.curve;
    let peak = 0;
    for (let i = 1; i < c.length; i++) if (Math.abs(c[i][1]) > Math.abs(c[peak][1])) peak = i;
    // fgsea-style panel: ES running-sum curve (top), hit-gene positions (middle),
    // per-gene rank metric distribution (bottom) — all sharing the 0..1 rank axis.
    // hits rendered as bars with value 1 on a 0..1 y-axis so each tick stretches
    // to the full (10%) barcode-panel height instead of a fixed pixel symbol
    const hits = (activeSet.hits || []).map(x => [x, 1]);
    // bar on a value axis needs plain [x, y] pairs (object form is not a coord)
    // Display clip: near-constant, barely-expressed genes (ncRNA/pseudogenes)
    // get Welch-t values in the hundreds (group variance ~0) — a numerical
    // artifact, not biology. Clipping keeps the axis readable; the backend
    // GSEA ranking is untouched.
    const RM_CLIP = 30;
    const rmRaw = activeSet.rank_metric || [];
    const nClipped = rmRaw.filter(p => Math.abs(p[1]) > RM_CLIP).length;
    const rm = rmRaw.map(p => [p[0], Math.max(-RM_CLIP, Math.min(RM_CLIP, p[1]))]);
    const rmColor = (v: number) => v >= 0 ? posC : negC;
    // rank-metric axis: the y values are raw Welch-t statistics, so the range
    // varies widely between datasets (e.g. ±5 to ±40). A fixed tick interval
    // crowds the labels on wide ranges — derive it from the actual data so
    // ~6-7 ticks are shown (floor 5), and snap min/max to the interval so
    // tick values are round numbers instead of e.g. -12.3 / -7.3 / ...
    let rmMin = Infinity, rmMax = -Infinity;
    for (const p of rm) {
      if (p[1] < rmMin) rmMin = p[1];
      if (p[1] > rmMax) rmMax = p[1];
    }
    let rmIv = 5, rmLo = -5, rmHi = 5;
    if (rm.length && isFinite(rmMin) && isFinite(rmMax)) {
      if (rmMin === rmMax) { rmMin -= 1; rmMax += 1; }
      rmIv = Math.max(5, Math.ceil((rmMax - rmMin) / 6 / 5) * 5);
      rmLo = Math.floor(rmMin / rmIv) * rmIv;
      rmHi = Math.ceil(rmMax / rmIv) * rmIv;
    }
    // when anything is clipped, extend the axis to the clip bounds so the
    // truncated bars stay visible at the edge instead of being cut off
    if (nClipped > 0) {
      rmLo = -RM_CLIP;
      rmHi = RM_CLIP;
      rmIv = Math.max(5, Math.ceil((rmHi - rmLo) / 6 / 5) * 5);
    }
    const axisX = (gridIndex: number, showLine: boolean, name?: string, showLabel = true) => ({
      type: 'value' as const, gridIndex, min: 0, max: 1,
      name: name ?? '', nameLocation: 'middle' as const, nameGap: 20,
      nameTextStyle: { fontSize: 11, color: '#000' },
      axisLabel: showLabel ? { fontSize: 10, color: '#000' } : { show: false },
      axisLine: { show: showLine },
      splitLine: { lineStyle: { type: 'dashed' as const, color: '#f0f0f0' } },
    });
    const axisY = (gridIndex: number, name: string, opts: Record<string, unknown> = {}) => ({
      type: 'value' as const, gridIndex, name, nameLocation: 'middle' as const, nameGap: 30,
      nameTextStyle: { fontSize: 11, color: '#000' },
      axisLabel: { fontSize: 10, color: '#000' },
      splitLine: { lineStyle: { type: 'dashed' as const, color: '#f0f0f0' } },
      ...opts,
    });
    return {
      textStyle: { fontFamily: ECHARTS_FONT },
      title: {
        // two centered lines: pathway name (id) on top, NES/P/FDR stats below
        text: `${gseaShort(activeSet)} (${gseaId(activeSet)})`,
        subtext: `NES = ${activeSet.nes} · P = ${fmtP(activeSet.p)} · FDR = ${fmtP(activeSet.fdr)}`,
        left: 'center', top: 0,
        itemGap: 5,  // line gap between title rows, halved from the default 10
        textStyle: { fontSize: 13, color: '#000' },
        subtextStyle: { fontSize: 12, color: '#000' },
      },
      // panel layout: grid0 top 60 (plot top ≈59, title ends ≈40 → ~19px gap);
      // grid1 (barcode) left 59, top 63% + height 7% → bottom = 70%; grid2 top
      // 72% keeps a 2% gap from the barcode
      grid: [
        { left: 52, right: 16, top: 60, height: '49%' },
        { left: 59, right: 16, top: '63%', height: '7%' },
        { left: 56, right: 16, top: '72%', height: '20%' },
      ],
      xAxis: [
        axisX(0, false, undefined, false),
        // barcode panel: no x-axis decoration at all (no splitLine, no ticks,
        // no axis line/labels) — verified clean via SVG SSR, only the hit bars
        { ...axisX(1, false, undefined, false), splitLine: { show: false }, axisTick: { show: false } },
        axisX(2, false, 'Gene Rank'),
      ],
      yAxis: [
        axisY(0, 'Running ES', {
          axisLabel: { fontSize: 9, color: '#000', formatter: (v: number) => v.toFixed(2) },
        }),
        axisY(1, 'Hits', {
          nameGap: 40,  // "Hits" label, 10px further left than default 30
          min: 0, max: 1,
          axisLabel: { show: false }, axisTick: { show: false },
          axisLine: { show: false }, splitLine: { show: false },
        }),
        axisY(2, nClipped > 0 ? 'Rank Metric (y clipped ±30)' : 'Rank Metric', {
          min: rmLo, max: rmHi, interval: rmIv,
          axisLabel: { fontSize: 9, color: '#000', formatter: (v: number) => v.toFixed(1) },
        }),
      ],
      series: [
        {
          type: 'line', xAxisIndex: 0, yAxisIndex: 0,
          data: c.map(p => [p[0], p[1]]), symbol: 'none',
          lineStyle: { color: '#1a5276', width: 2 },
          areaStyle: { color: 'rgba(26,82,118,0.10)' },
          markLine: {
            silent: true, symbol: 'none',
            lineStyle: { type: 'dashed', color: posC, width: 1.2 },
            label: { show: false },
            data: [{ xAxis: c[peak][0] }],
          },
          markPoint: {
            silent: true, symbol: 'pin', symbolSize: 30,
            itemStyle: { color: posC },
            label: { show: true, fontSize: 9, color: '#000', formatter: () => `ES=${activeSet!.es}` },
            // place the ES label to the RIGHT of the summit line, nudged ±10px in
            // the Y direction (positive summit +10px up, negative summit −10px
            // down — ECharts offset dy is positive downward) so it never sits on
            // top of the curve or the dashed summit line
            data: [{
              coord: [c[peak][0], c[peak][1]],
              label: { position: 'right', offset: [0, (activeSet!.es ?? 0) >= 0 ? -10 : 10] },
            }],
          },
        },
        {
          // barcode: one 1px bar per hit gene, stretching full panel height
          type: 'bar', xAxisIndex: 1, yAxisIndex: 1,
          data: hits, barWidth: 1, silent: true,
          itemStyle: { color: '#222831' },
          tooltip: { show: false },
        },
        {
          type: 'bar', xAxisIndex: 2, yAxisIndex: 2,
          data: rm, barWidth: 1, silent: true,
          itemStyle: { color: (p: any) => rmColor(p.value[1]) },
          tooltip: { show: false },
        },
      ],
    };
  }, [activeSet, posC]);

  if (error) return <Alert type="error" showIcon message="GSEA failed" description={error} />;

  // non-Expr results without cached GSEA data have no continuous ranking —
  // say so before the contrast-loading spinner so they do not stall on a
  // misleading "building" state
  if (result.omics !== 'Expr' && !cached.length) {
    return <Empty description="GSEA needs a continuous omics layer (e.g. expression) and at least one clinical variable with two or more groups" style={{ padding: 24 }} />;
  }

  if (!clinOptions.length) {
    if (!hasCached && !contrastsLoaded) {
      return (
        <div style={{ minHeight: 200, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
          <Spin size="large" />
          <Text type="secondary" style={{ fontSize: 13 }}>
            Building the list of clinical contrasts — this first step can take 20–30&nbsp;s on large datasets…
          </Text>
        </div>
      );
    }
    return <Empty description="GSEA needs a continuous omics layer (e.g. expression) and at least one clinical variable with two or more groups" style={{ padding: 24 }} />;
  }

  return (
    <div>
      <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
        Every gene is ranked by its omics difference between the two clinical groups (Welch t), then
        <Text code>gene-set enrichment</Text> tests which KEGG gene sets are enriched at the top (up in <Text strong>{gA}</Text>) or bottom (up in <Text strong>{gB}</Text>) of
        the ranking. Permutations accumulate in the background — the plot appears after the first ~10 permutations and
        FDRs keep refining up to 500. Positive NES = enriched in the
        <Text strong>{gA}</Text> group (orange), negative = in the <Text strong>{gB}</Text> group (blue); grey bars are not significant (nominal P ≥ 0.05).
      </Paragraph>
      <Tooltip title="Clinical contrast to run — one level vs all the others (2 levels → 1 contrast, 3 → 3, 4 → 4, ...)">
        <Select style={{ width: '100%', maxWidth: 420, marginBottom: 8 }} popupMatchSelectWidth={false}
          showSearch optionFilterProp="label"
          value={selKey || clinOptions[0]?.value} onChange={v => setSelKey(v)}
          options={clinOptions} />
      </Tooltip>
      {loading && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10, padding: '7px 12px', background: '#f6f8fa', borderRadius: 8 }}>
          <Spin size="small" />
          <Progress
            percent={progress ? Math.round((progress.done / Math.max(1, progress.target)) * 100) : 0}
            size="small" showInfo={false} style={{ width: 180, flexShrink: 0 }}
            strokeColor="#1a5276" status={progress ? 'normal' : 'active'}
          />
          <Text type="secondary" style={{ fontSize: 12 }}>
            {entry && entry.sets.length
              ? `Preliminary GSEA shown — refining with more permutations (${progress?.done ?? 10} / ${progress?.target ?? 500})…`
              : `Running GSEA permutations (${progress?.done ?? 10} / ${progress?.target ?? 500})…`}
          </Text>
        </div>
      )}
      {option && (
        <EChartBox option={option} height={Math.max(320, barSets.length * 28 + 70)} width="100%" fileName="analysis-gsea"
          onEvents={{ click: (p: any) => { const s = barSets[p.dataIndex]; if (s) setSelId(s.id); } }} />
      )}
      {curveOption && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 16 }}>
          <div style={{ width: '100%', maxWidth: 460, aspectRatio: '1 / 1', border: '1px solid #e8ecf1', borderRadius: 10, padding: 10, background: '#fff' }}>
            <EChartBox option={curveOption} height="100%" width="100%" style={{ height: '100%' }} fileName={`analysis-gsea-running-${activeSet!.id.replace(/[^a-zA-Z0-9]+/g, '-')}`} />
          </div>
        </div>
      )}
      {barSets.length > 0 && (
        <Paragraph type="secondary" style={{ fontSize: 11.5, marginTop: 8, marginBottom: 0 }}>
          Classic GSEA running-enrichment curve for the selected gene set — click any bar to switch (peak pin = max |ES|).
        </Paragraph>
      )}
      {entry && entry.sets.length > 0 && (
        <Table
          size="small" style={{ marginTop: 12 }}
          dataSource={(entry.sets || []).filter(s => s.nes != null).sort((a, b) => (a.fdr ?? 1) - (b.fdr ?? 1))}
          rowKey={s => s.id}
          pagination={{ pageSize: 10, showSizeChanger: false, showTotal: (t) => `${t} gene sets` }}
          columns={[
            { title: 'Gene set', dataIndex: 'name', render: (_, r: GseaSet) => (
              <div style={{ lineHeight: 1.4 }}>
                <Text strong>{gseaName(r)}</Text>
                <div><Text code style={{ fontSize: 11, color: '#8a94a3' }}>{gseaId(r)}</Text></div>
              </div>
            ), sorter: (a: GseaSet, b: GseaSet) => gseaName(a).localeCompare(gseaName(b)) },
            { title: 'DB', dataIndex: 'db', width: 110, render: (v: string) => <Tag>{v.toUpperCase()}</Tag> },
            { title: 'NES', dataIndex: 'nes', width: 90, align: 'right', render: (v: number) => <Text type={v > 0 ? undefined : 'secondary'}>{v.toFixed(3)}</Text>, sorter: (a, b) => (a.nes ?? 0) - (b.nes ?? 0) },
            { title: 'norm P', dataIndex: 'p', width: 90, align: 'right', render: (v: number | null | undefined) => v != null ? <Text type={v < 0.05 ? 'danger' : undefined}>{fmtP(v)}</Text> : 'n/a', sorter: (a, b) => (a.p ?? 1) - (b.p ?? 1) },
            { title: 'FDR', dataIndex: 'fdr', width: 100, align: 'right', render: (v: number | null) => v != null ? <Text type={v < 0.05 ? 'danger' : undefined}>{fmtP(v)}</Text> : 'n/a', sorter: (a, b) => (a.fdr ?? 1) - (b.fdr ?? 1) },
            { title: 'Size', dataIndex: 'size', width: 70, align: 'right' },
            { title: 'Leading edge', dataIndex: 'lead', render: (v: string[]) => <Text type="secondary" style={{ fontSize: 12 }}>{(v || []).slice(0, 8).join(' · ')}{(v || []).length > 8 ? ' …' : ''}</Text> },
          ]}
        />
      )}
    </div>
  );
};

const PathwayChart: React.FC<{ result: AnalysisResult; scheme?: string }> = ({ result, scheme }) => {
  const [paths, setPaths] = useState<PathwayEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const svgRefs = useRef<(HTMLDivElement | null)[]>([]);
  // per-pathway "Highlight hit" toggle (default on)
  const [hlOn, setHlOn] = useState<Record<number, boolean>>({});
  // which ramp is currently baked into the rendered SVGs (starts at default)
  const rampRef = useRef<string[]>(PATHVIEW_DEFAULT_RAMP);
  // latest scheme, so a fetch that resolves after a palette switch repaints
  // to the CURRENT palette (not the one captured when the request was sent)
  const schemeRef = useRef<string | undefined>(scheme);
  useEffect(() => { schemeRef.current = scheme; }, [scheme]);

  const toggleHl = (i: number, on: boolean) => {
    setHlOn(prev => ({ ...prev, [i]: on }));
    const el = svgRefs.current[i];
    if (!el) return;
    // hit gene boxes carry data-hit="1"; toggle the red highlight in place
    el.querySelectorAll<SVGRectElement>('rect[data-hit="1"]').forEach(r => {
      r.setAttribute('stroke', on ? '#7f2a1d' : '#9aa3ad');
      r.setAttribute('stroke-width', on ? '3' : '1');
    });
  };

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setPaths(null);
    setError(null);
    rampRef.current = PATHVIEW_DEFAULT_RAMP;
    // gene -> min FDR across clinical variables, for significance ranking
    const fdr: Record<string, number> = {};
    for (const row of result.ocea || []) {
      const f = row.fdr;
      if (f == null) continue;
      if (fdr[row.gene] == null || f < fdr[row.gene]) fdr[row.gene] = f;
    }
    // no ramp in the request: the backend always renders the default orange
    // ramp and the client swaps the hexes in place for the selected palette —
    // switching palettes therefore never triggers a re-render
    fetchAnalysisKeggPathways({
      dataset: result.project, omics: result.omics, genes: result.genes,
      fdr: Object.keys(fdr).length ? fdr : null,
    })
      .then(r => {
        if (!alive) return;
        const to = paletteRamp5(schemeRef.current);
        if (to) r.pathways.forEach(p => { p.svg = swapSvgRamp(p.svg, PATHVIEW_DEFAULT_RAMP, to); });
        rampRef.current = to || PATHVIEW_DEFAULT_RAMP;
        setPaths(r.pathways);
      })
      .catch(() => { if (alive) setError('The pathway server did not respond — please retry the analysis.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [result.project, result.omics, JSON.stringify(result.genes), JSON.stringify(result.ocea || [])]);

  // palette switch: repaint the already-rendered SVGs in place, no server call
  useEffect(() => {
    if (!paths) return;
    const to = paletteRamp5(scheme) || PATHVIEW_DEFAULT_RAMP;
    const from = rampRef.current;
    const same = from.length === to.length && from.every((c, i) => c === to[i]);
    if (same) return;
    setPaths(prev => prev ? prev.map(p => ({ ...p, svg: swapSvgRamp(p.svg, from, to) })) : prev);
    rampRef.current = to;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheme, paths]);

  if (loading) return <div style={{ minHeight: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Spin tip="Mapping genes onto KEGG pathways…" /></div>;
  if (error) return <Alert type="error" showIcon message="Failed to load KEGG pathways" description={error} />;
  if (!paths || !paths.length) {
    return <Empty description="No KEGG pathway with ≥5 of your analysed genes — add more genes or try a different gene set (a pathway needs at least 5 of your genes)" />;
  }
  return (
    <div>
      <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 10 }}>
        KEGG pathways with at least 5 of your genes (top {paths.length} by significance = smallest gene FDR). Every pathway gene detected in this dataset is coloured by its <b>{OMICS_FULL[result.omics] || result.omics}</b> level on a 5-step ramp — pale = low, deep = high (default: light to deep orange); the min / mid / max values under the colour ramp are this dataset's actual range. Grey = not detected in this dataset (no omics value). Hit genes are outlined in red — toggle with "Highlight hit". Arrows show activation / inhibition directions. One section per pathway.
      </Paragraph>
      {paths.map((pw, i) => (
        <div key={pw.pathway} style={{ border: '1px solid #e8ecf1', borderRadius: 10, padding: 14, marginBottom: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
            <Text strong style={{ fontSize: 13.5 }}>
              {i + 1}. {pw.title.replace(/ - Homo sapiens \(human\)$/, '')}
              <Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>
                <a href={`https://www.kegg.jp/pathway/${pw.pathway}`} target="_blank" rel="noreferrer">{pw.pathway}</a>
              </Text>
            </Text>
            <Space size={10}>
              <Tag color="red">{pw.n_hits} hit gene{pw.n_hits > 1 ? 's' : ''}</Tag>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {pw.hits.join(', ')}
              </Text>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {pw.significance < 1 ? `min FDR = ${pw.significance.toExponential(2)}` : ''}
              </Text>
              <Tooltip title="Download this pathway as SVG">
                <Button size="small" icon={<DownloadOutlined />} onClick={() => {
                  const blob = new Blob([pw.svg], { type: 'image/svg+xml;charset=utf-8' });
                  downloadBlob(blob, `kegg-${pw.pathway}.svg`);
                }}>SVG</Button>
              </Tooltip>
            </Space>
          </div>
          {pw.svg ? (
            <div style={{ position: 'relative', overflowX: 'auto', maxHeight: 560, overflowY: 'auto', border: '1px solid #f0f2f5', borderRadius: 8, background: '#fff' }}>
              <div style={{ position: 'absolute', top: 8, left: 8, zIndex: 5, background: 'rgba(255,255,255,0.92)', border: '1px solid #e8ecf1', borderRadius: 6, padding: '2px 8px' }}>
                <Tooltip title="Outline your analysed genes with a red border">
                  <Checkbox checked={hlOn[i] !== false} onChange={e => toggleHl(i, e.target.checked)}>Highlight hit</Checkbox>
                </Tooltip>
              </div>
              <div ref={el => { svgRefs.current[i] = el; }} dangerouslySetInnerHTML={{ __html: pw.svg }} />
            </div>
          ) : (
            <Text type="secondary">Pathway image temporarily unavailable.</Text>
          )}
        </div>
      ))}
    </div>
  );
};

/** 3D sample embedding (PCA / UMAP) — one point per expression sample,
 *  coloured by the selected clinical feature. The embedding is cached
 *  server-side per (dataset, omics, method); switching the colouring or the
 *  palette never recomputes. WebGL chart (canvas renderer, PNG-only export). */
const EmbeddingChart: React.FC<{ result: AnalysisResult; scheme?: string }> = ({ result, scheme }) => {
  const [method, setMethod] = useState<'pca' | 'umap'>('pca');
  const [clin, setClin] = useState<string>('');
  const [data, setData] = useState<EmbeddingResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (result.omics !== 'Expr') { setData(null); setError(null); return; }
    // Integrative Hub libraries store expression in the sparse gene_stats
    // layout (served by the cell-browser platform); the bulk embedding engine
    // cannot read them, so show a clear "not available" state instead of
    // failing the request (the backend answers 422 for those datasets).
    if (result.hub === 'integrative_hub') { setData(null); setError('__unavailable__'); return; }
    let alive = true;
    setLoading(true);
    setError(null);
    fetchAnalysisEmbedding({ project: result.project, omics: result.omics, method, clin: clin || undefined })
      .then(r => { if (alive) setData(r); })
      .catch((e) => {
        if (!alive) return;
        setData(null);
        if (e?.response?.status === 422) {
          setError('__unavailable__');
        } else {
          setError('The embedding server did not respond — please retry.');
        }
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [result.project, result.omics, result.hub, method, clin]);

  // clinical level -> colour (scheme-aware); overflow beyond 24 levels folds
  // into a grey "Other" swatch so the legend never explodes
  const colorMap = useMemo(() => {
    if (!data || !data.clin) return null;
    const levels = Array.from(new Set((data.points || []).map(p => p.clin).filter((v): v is string => !!v)));
    const m: Record<string, string> = {};
    levels.slice(0, 24).forEach((lv, i) => { m[lv] = schemeColor(scheme, i, CNS_COLORS[i % CNS_COLORS.length]); });
    if (levels.length > 24) m['Other'] = '#999999';
    return m;
  }, [data, scheme]);

  // legend swatches with per-level counts; samples without a value for the
  // selected clinical feature fall into a grey "not annotated" group
  const legendLevels = useMemo(() => {
    if (!colorMap || !data) return [];
    const counts: Record<string, number> = {};
    (data.points || []).forEach(p => { const k = p.clin ?? 'not annotated'; counts[k] = (counts[k] || 0) + 1; });
    return Object.entries(counts);
  }, [colorMap, data]);

  const option = useMemo(() => {
    if (!data || !data.points.length) return null;
    const pts = data.points;
    const cm = colorMap;
    const axis = (name: string) => ({
      name, nameTextStyle: { fontSize: 13, color: '#000' },
      axisLabel: { fontSize: 11, color: '#666' },
      axisLine: { lineStyle: { color: '#c9ced6' } },
      splitLine: { lineStyle: { color: '#eef0f4' } },
    });
    const dim = (i: number) => data.method === 'pca'
      ? `PC${i + 1}${data.explained_var && data.explained_var[i] != null ? ` (${(data.explained_var[i] * 100).toFixed(1)}%)` : ''}`
      : `UMAP${i + 1}`;
    const title = `${data.method === 'pca' ? 'PCA' : 'UMAP'} 3D — ${data.n_samples} samples × top ${data.n_genes} variable genes${data.subsampled ? ' (subsampled)' : ''}${data.clin ? ` · coloured by ${clinDisplay(data.clin)}` : ''}`;
    return {
      textStyle: { fontFamily: ECHARTS_FONT },
      backgroundColor: '#fff',
      title: { text: title, left: 'center', top: 4, textStyle: { fontSize: 13, color: '#000', fontWeight: 600 } },
      tooltip: {
        backgroundColor: '#fff', borderColor: '#d9dee5', borderWidth: 1,
        textStyle: { color: '#000', fontSize: 12 },
        extraCssText: 'box-shadow: 0 2px 10px rgba(0,0,0,0.12); border-radius: 6px;',
        formatter: (p: any) => {
          const pt = pts[p.dataIndex];
          if (!pt) return '';
          const cv = pt.clin ? escHtml(String(pt.clin)) : 'n/a';
          return `<b>${escHtml(pt.sample)}</b><br/>${escHtml(clinDisplay(data.clin || ''))}: ${cv}`;
        },
      },
      xAxis3D: axis(dim(0)),
      yAxis3D: axis(dim(1)),
      zAxis3D: axis(dim(2)),
      grid3D: {
        boxWidth: 160, boxDepth: 160, boxHeight: 140,
        boxBorderColor: '#e2e6ec',
        axisPointer: { show: false },
        viewControl: { distance: 240, alpha: 25, beta: 20, autoRotate: false, zoomSensitivity: 1.1 },
        light: { main: { intensity: 1.0 }, ambient: { intensity: 0.55 } },
      },
      series: [{
        type: 'scatter3D',
        data: pts.map(p => ({
          value: [p.x, p.y, p.z],
          itemStyle: cm && p.clin
            ? { color: cm[p.clin] || cm['Other'], opacity: 0.8 }
            : { color: CNS_COLORS[0], opacity: 0.8 },
        })),
        symbolSize: 8,
        emphasis: { itemStyle: { borderColor: '#000', borderWidth: 1, opacity: 1 }, label: { show: false } },
      }],
    };
  }, [data, colorMap]);

  if (result.omics !== 'Expr') {
    return <Empty description="3D embedding needs a continuous omics layer (e.g. expression)" style={{ padding: 24 }} />;
  }
  if (error === '__unavailable__') {
    return (
      <Empty
        description={
          <span>
            3D Embedding is not available for Integrative Hub single-cell / spatial datasets — their expression is
            served by the cell-browser platform. Use the <Text strong>scRNA</Text> / <Text strong>Spatial</Text> tabs
            instead.
          </span>
        }
        style={{ padding: 24 }}
      />
    );
  }
  if (error) return <Alert type="error" showIcon message="Failed to load the embedding" description={error} />;

  return (
    <div>
      <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
        One point per expression sample projected into 3D (all samples — no subsampling). PCA is fast and linear
        (good for global structure, axis labels show explained variance); UMAP separates subgroups better. Both are
        computed once per dataset and cached, so they appear instantly on later views. Colours follow the selected
        clinical feature — switch it or the palette any time without recomputation. Based on the top 2000 most
        variable genes.
      </Paragraph>
      <Space size={12} style={{ marginBottom: 8 }} wrap>
        <Radio.Group value={method} onChange={e => setMethod(e.target.value)} optionType="button" buttonStyle="solid" size="small"
          options={[{ label: 'PCA', value: 'pca' }, { label: 'UMAP', value: 'umap' }]} />
        <Tooltip title="Clinical feature to colour the samples by — switching never recomputes the embedding">
          <Select style={{ width: 260 }} popupMatchSelectWidth={false} size="small" allowClear placeholder="Colour by clinical feature"
            value={clin || undefined} onChange={v => setClin(v || '')}
            options={(result.clins || []).map(c => ({ value: c, label: clinDisplay(c) }))} />
        </Tooltip>
        <Text type="secondary" style={{ fontSize: 11.5 }}>
          Drag to rotate · scroll to zoom · right-drag to pan
        </Text>
      </Space>
      {loading && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8, padding: '7px 12px', background: '#f6f8fa', borderRadius: 8 }}>
          <Spin size="small" />
          <Text type="secondary" style={{ fontSize: 12 }}>
            {method === 'umap' ? 'Computing UMAP…' : 'Computing PCA…'}
          </Text>
        </div>
      )}
      {option && (
        <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <EChartBox option={option} height={580} gl fileName={`analysis-3d-${method}`} />
          </div>
          {legendLevels.length > 0 && (
            <div style={{ width: 150, flexShrink: 0, maxHeight: 580, overflowY: 'auto' }}>
              <Text strong style={{ fontSize: 12, color: '#000', display: 'block', marginBottom: 8 }}>
                {clinDisplay(data?.clin || '')}
              </Text>
              {legendLevels.map(([lv, n]) => (
                <div key={lv} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 0', fontSize: 12, color: '#333', lineHeight: 1.4 }}>
                  <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', flexShrink: 0, background: lv === 'not annotated' ? '#bbb' : (colorMap![lv] || colorMap!['Other'] || '#999') }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={lv}>{lv}</span>
                  <Text type="secondary" style={{ marginLeft: 'auto', flexShrink: 0 }}>({n})</Text>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ── Main page: 3-step wizard + async job + results ──

/** Abbreviations surfaced by each analysis box — the "Abbr" hover tip explains
 *  every abbreviation the box can display, one per line. */
const ABBR_DEFS: Record<string, [string, string][]> = {
  ocea: [
    ['P', 'P-value'],
    ['FDR', 'False Discovery Rate'],
    ['OR', 'Odds Ratio'],
    ['HR', 'Hazard Ratio'],
    ['CI', 'Confidence Interval'],
    ['log2', 'Logarithm base 2'],
    ['N', 'Number of samples'],
    ['OS', 'Overall Survival'],
    ['DSS', 'Disease-Specific Survival'],
    ['PFI', 'Progression-Free Interval'],
    ['PFS', 'Progression-Free Survival'],
    ['TMB', 'Tumor Mutation Burden'],
    ['MSI', 'Microsatellite Instability'],
  ],
  diff: [
    ['KW', 'Kruskal-Wallis test'],
    ['χ²', 'Chi-squared statistic'],
    ['IQR', 'Interquartile Range'],
    ['N', 'Number of samples'],
    ['z-score', 'Standardized score'],
  ],
  survival: [
    ['OS', 'Overall Survival'],
    ['DSS', 'Disease-Specific Survival'],
    ['PFI', 'Progression-Free Interval'],
    ['PFS', 'Progression-Free Survival'],
    ['KM', 'Kaplan-Meier'],
    ['CI', 'Confidence Interval'],
    ['HR', 'Hazard Ratio'],
    ['log-rank', 'Log-rank test'],
    ['N', 'Number of samples'],
  ],
  heatmap: [
    ['z', 'Standardized score (z-score)'],
    ['mean z', 'Mean standardized score'],
  ],
  associations: [
    ['Cramér\'s V', 'Categorical-categorical association (0-1)'],
    ['η²', 'Eta-squared: categorical-continuous association (0-1)'],
    ['ρ', 'Spearman rank correlation'],
    ['P', 'P-value'],
    ['*', 'P < 0.05 · ** P < 0.01 · *** P < 0.001'],
    ['OR', 'Odds ratio (Haldane-corrected) — <1 mutually exclusive, >1 co-occurring'],
    ['FDR', 'False Discovery Rate (Benjamini-Hochberg across gene pairs)'],
  ],
  profile: [
    ['z-score', 'Standardized score'],
    ['SEM', 'Standard Error of the Mean'],
    ['N', 'Number of samples'],
  ],
  forest: [
    ['HR', 'Hazard Ratio'],
    ['CI', 'Confidence Interval'],
    ['P', 'P-value'],
    ['vs rest', 'One-vs-rest comparison (multi-level variable)'],
    ['N', 'Number of samples'],
  ],
  sankey: [
    ['node', 'A variable level (e.g. stage IIA)'],
    ['link', 'Patient flow between levels'],
    ['N', 'Number of patients'],
  ],
  roc: [
    ['ROC', 'Receiver operating characteristic curve (FPR vs TPR across thresholds)'],
    ['AUC', 'Area under the ROC curve — 1 = perfect discrimination, 0.5 = chance'],
    ['FPR / TPR', 'False / true positive rate'],
  ],
  network: [
    ['Seed', 'The gene(s) you selected for analysis'],
    ['PPI', 'Protein-protein interaction (STRING)'],
    ['TF', 'Transcription factor (triangle node)'],
    ['ceRNA', 'lncRNA sponge competing for shared miRNAs (dashed edge)'],
  ],
  pathway: [
    ['KEGG', 'Kyoto Encyclopedia of Genes and Genomes — canonical pathway diagrams'],
    ['Hit gene', 'One of your analysed genes located in this pathway (red outline; toggle with "Highlight hit")'],
    ['Undetected', 'Grey box — no omics value for this gene in the dataset'],
    ['FDR', 'False-discovery rate — significance of the gene from the enrichment results'],
  ],
  gsea: [
    ['GSEA', 'Gene Set Enrichment Analysis — ranks all genes by their omics difference between two clinical groups, then tests whether a pathway\'s genes cluster at the top or bottom of the ranking'],
    ['NES', 'Normalized Enrichment Score — positive: enriched in the first group (e.g. TNBC), negative: in the second (not TNBC)'],
    ['ES', 'Enrichment Score (weighted Kolmogorov-Smirnov statistic)'],
    ['FDR', 'False Discovery Rate across gene sets (permutation-based)'],
    ['Leading edge', 'The genes of a gene set that drive the enrichment signal'],
  ],
  embedding: [
    ['PCA', 'Principal Component Analysis — linear projection; good for global structure (axis labels show explained variance)'],
    ['UMAP', 'Uniform Manifold Approximation — nonlinear; separates subgroups better; computed once per dataset and cached'],
    ['Colour by', 'Clinical feature attached to each sample point — switching colour / palette never recomputes the embedding'],
  ],
  sc_rna: [
    ['UMAP', 'Uniform Manifold Approximation — 2D projection of the single-cell transcriptome; one dot per meta-cell (left) or per cell (right sub-UMAP)'],
    ['Meta-cell', 'Transcriptomically similar cells aggregated into one point — the overview draws one dot per meta-cell, covering every profiled cell'],
    ['Sub-UMAP', 'Per-lineage re-clustered UMAP (every cell of one lineage projected separately) — shown only after selecting a lineage'],
    ['Module score', 'Mean expression of a multi-gene signature per cell — highlights the cells whose programme matches the signature'],
    ['log1p', 'Log(1 + expression) — compresses wide count ranges so low and high expression stay readable on one scale'],
    ['ρ', 'Spearman rank correlation between the cell-type fraction and a two-level clinical variable'],
    ['Box / jitter', 'Distribution of per-sample fractions inside each clinical group (box = quartiles, dots = individual samples)'],
  ],
  spatial: [
    ['Spot', 'One spatially-resolved capture point (Visium / CosMx etc.); each plot draws every spot of one slide, axis-free and scaled to the canvas'],
    ['Major cell type', 'Per-spot annotation of the tissue section (covers every slide) — the 2.1 cell-type options'],
    ['Deconvolution', 'Per-spot deconvolution cell-type fractions — finer-grained, but only present on a subset of slides (shown in the dropdown label)'],
    ['Module score', 'Mean log1p expression of a multi-gene signature per spot'],
    ['log1p UMI', 'Log(1 + UMI) expression per spot, where UMI = unique-molecule count of a gene (transcript abundance)'],
    ['TME', 'Tumour micro-environment — the non-tumour cell types'],
    ['L–R', 'Ligand–receptor — a signalling pair whose co-expression over neighbouring spots scores cell–cell communication'],
    ['ρ', 'Spearman rank correlation — 2.1 across samples, 2.2 per slide between two cell-type fractions'],
  ],
};

/** Hover "Abbr" label pinned to the top-right corner of an analysis box.
 *  antd Tooltips have a dark background — all text inside must be white. */
const AbbrTip: React.FC<{ defs: [string, string][] }> = ({ defs }) => (
  <Tooltip
    overlayStyle={{ maxWidth: 520 }}
    title={
      <div style={{ textAlign: 'left', color: '#fff', maxWidth: 500 }}>
        {defs.map(([a, f]) => (
          <div key={a} style={{ fontSize: 12, lineHeight: 1.8, color: '#fff' }}>
            <Text strong style={{ color: '#fff' }}>{a}</Text> — <span style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{f}</span>
          </div>
        ))}
      </div>
    }
  >
    <span style={{ position: 'absolute', top: 4, right: 8, cursor: 'help', color: '#8c8fa3', fontSize: 12, zIndex: 5 }}>
      Abbr <QuestionCircleOutlined style={{ fontSize: 12 }} />
    </span>
  </Tooltip>
);

/** Inline question-mark tooltip for titles & buttons (same pattern as RecomPage). */
const HelpTip: React.FC<{ text: string }> = ({ text }) => (
  <Tooltip title={text}>
    <QuestionCircleOutlined style={{ fontSize: 12, color: '#8c8fa3', cursor: 'help', marginLeft: 4 }} />
  </Tooltip>
);

/** Per-chart colour-scheme switcher: a small rainbow disc pinned at the top-right
 *  (left of the Abbr tip). Only affects the current analysis chart. */
const ChartColorPicker: React.FC<{ scheme: string; onChange: (s: string) => void }> = ({ scheme, onChange }) => (
  <Popover
    trigger="click" placement="bottomRight"
    title={<span style={{ fontSize: 12 }}>Colour scheme (this chart)</span>}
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
    <span style={{ position: 'absolute', top: 4, right: 78, cursor: 'pointer', zIndex: 5,
      display: 'inline-flex', alignItems: 'center', gap: 3, color: '#8c8fa3', fontSize: 12 }}>
      <span title="Colour scheme"
        style={{ display: 'inline-block', width: 14, height: 14, borderRadius: '50%',
          background: 'conic-gradient(#e74c3c, #f1c40f, #2ecc71, #3498db, #9b59b6, #e74c3c)',
          border: '1px solid #c8cdd6' }} />
      Palette
    </span>
  </Popover>
);

// ── Result interpretation (biological meaning per analysis tab) ──
/** Static per-tab interpretation: what the analysis asks and what a significant
 *  result means biologically. Shown as a collapsible panel above each chart. */
// result tab key -> docs anchor (docs/DocsAnalysis.tsx). Every result panel
// links to its full methods & interpretation section so users can read exactly
// how the analysis was computed (and reproduce it on their own data).
const TAB_DOCS_ANCHOR: Record<string, string> = {
  ocea: 'an-tab-bubble', network: 'an-tab-network', diff: 'an-tab-boxplot',
  profile: 'an-tab-profile', survival: 'an-tab-survival', forest: 'an-tab-forest',
  sankey: 'an-tab-sankey', heatmap: 'an-tab-heatmap', associations: 'an-tab-association',
  roc: 'an-tab-roc', gsea: 'an-tab-gsea', pathway: 'an-tab-pathview',
  spatial: 'an-tab-spatial', sc_rna: 'an-tab-scrna', embedding: 'an-tab-embedding',
};

const TAB_INTERPRETATION: Record<string, { title: string; text: string }> = {
  ocea: {
    title: 'Biological interpretation',
    text: 'Tests whether your gene (or signature) is differentially distributed across clinical groups: OR>1 means the omics-high group is enriched in the second clinical category, and FDR<0.05 marks significant associations. A significant hit suggests the gene or process may be involved in that clinical phenotype — e.g. higher expression in advanced-stage tumors hints at a role in progression or metastasis.',
  },
  diff: {
    title: 'Biological interpretation',
    text: 'Compares omics values between clinical groups (Kruskal-Wallis test). A significant p means the feature varies with the phenotype (e.g. higher expression in ER+ vs ER− tumors could point to hormone-driven regulation of that gene).',
  },
  survival: {
    title: 'Biological interpretation',
    text: 'Follows High vs Low omics groups over time (Kaplan-Meier + Cox). HR>1 with log-rank p<0.05 means the high group experiences the event sooner, so the signature may mark an aggressive subtype; the gap in median survival quantifies its clinical impact.',
  },
  heatmap: {
    title: 'Biological interpretation',
    text: 'Mean z-score of each gene per clinical group. Genes with similar color patterns show coordinated regulation and may belong to the same pathway or regulatory program; strong contrasts across groups suggest phenotype-linked biology.',
  },
  associations: {
    title: 'Biological interpretation',
    text: 'Pairwise correlations among clinical variables and genes: co-expressed genes may share pathways or regulatory programs; correlated clinical variables may confound each other — useful for picking non-redundant covariates in downstream models. For Mutation analyses, a co-occurrence / mutual-exclusivity panel tests every gene pair on 2×2 patient tables (Fisher exact + BH-FDR): mutually exclusive pairs (red) usually sit in the same pathway where a single hit suffices, co-occurring pairs (blue) may act synergistically.',
  },
  profile: {
    title: 'Biological interpretation',
    text: 'Per-gene z-score trajectories across clinical groups. Genes moving in the same direction as the overall signature are its main drivers; genes diverging from it may act independently or oppositely.',
  },
  forest: {
    title: 'Biological interpretation',
    text: 'Cox hazard ratios: HR>1 marks a risk factor, HR<1 a protective one; a confidence interval crossing 1 means the effect is not significant. The upper panel shows univariate HRs per variable; the "Multivariate Cox (adjusted)" panel below fits one model per gene together with the selected clinical variables, so each gene\'s HR is corrected for the others. A gene that stays significant after adjustment is an independent prognostic factor.',
  },
  sankey: {
    title: 'Biological interpretation',
    text: 'Patient-flow across sequential clinical categories shows how phenotypes co-occur (how stage, subtype and response combine in the cohort), which gives the dominant clinical trajectories. Not every selected variable can form a flow layer: only the first 4 categorical variables in your Step-3 selection order are considered, and each is kept only if it has ≥ 20 patients with non-NA values and 2–12 distinct groups — survival endpoints, treatment variables, continuous numeric variables and variables already used as signature features are skipped. The "Which variables are plotted" list below shows exactly what was included and why the rest were not.',
  },
  roc: {
    title: 'Biological interpretation',
    text: 'ROC curves quantify how well the omics value separates two groups. AUC ≥ 0.7 indicates a strong discriminative marker; near 0.5 means the omics feature carries little group information. Curves above the dashed diagonal outperform chance.',
  },
  network: {
    title: 'Biological interpretation',
    text: 'The network combines prior interaction knowledge (STRING PPI, directed OmniPath, curated TF-target and ligand-receptor regulation, ceRNA) with in-dataset co-expression (for omics expression), so edge weight reflects both literature support and your cohort-specific evidence. Node shape encodes molecular identity (TF / ligand / receptor / enzyme / etc.); node color marks oncogenes, tumor suppressors, drug targets and immune genes etc. If a clinical variable is selected under Clin-enriched edges (dcoexp), teal dashed edges are added showing differential co-expression (dcorr = co-expression in the clinical target group − co-expression in the rest): a large |dcorr| means the gene pair is co-expressed in one group but not the other, pointing to context-dependent regulation (a pair co-expressed only in MSI-H tumors may mark a microsatellite-instability-specific module).',
  },
  pathway: {
    title: 'Biological interpretation',
    text: 'KEGG pathway mapping (pathview-style) shows where your analysed genes sit in canonical signalling/metabolic pathways. Pathways with ≥ 5 hit genes are ranked by the smallest gene FDR and the top 3 are drawn; every pathway gene with omics values in this dataset is coloured by its level on a 5-step ramp (pale = low, deep = high, with the actual min / mid / max values under the legend ramp), grey = not detected in this dataset, hit genes are outlined in red (toggleable with "Highlight hit"), arrows show activation / inhibition directions.',
  },
  gsea: {
    title: 'Biological interpretation',
    text: 'GSEA ranks every gene by its omics difference between two clinical groups (each option is one biology-meaningful contrast: a clear positive class vs its negative counterpart, e.g. ER "pos vs neg" — equivocal/unknown samples excluded; or one subtype vs all the others, e.g. TNBC vs not TNBC) and asks which pathways are enriched at the top (up in the first group) or bottom (up in the second) of the ranking. A positive NES means the pathway\'s genes are coordinately higher in the first group; FDR < 0.05 marks significant pathway-level differences. GSEA is more sensitive than single-gene tests because weak but coordinated changes across a pathway accumulate.',
  },
  embedding: {
    title: 'Biological interpretation',
    text: 'Each dot is one expression sample projected into 3D. PCA (linear) shows the dominant global axes of variation: samples that cluster together are transcriptionally similar. UMAP (nonlinear) typically resolves finer subgroups. Colouring by a clinical feature (e.g. subtype) reveals whether transcriptional groups correspond to biology: clean separation means the signature stratifies the cohort, overlap means the feature is transcriptionally weak. Both embeddings are computed once per dataset and cached — changing the colour, palette, or camera never recomputes.',
  },
  sc_rna: {
    title: 'Biological interpretation',
    text: 'Each dot is one cell (right sub-UMAP) or a meta-cell aggregate (left overview). Cells that cluster together are transcriptionally similar, so cluster position already encodes cell identity. Colouring by cell type shows how the annotated subtypes partition the transcriptome, while colouring by a single gene or a multi-gene signature shows where that programme is active (high = deep blue). The composition panel below asks whether a cell-type fraction differs by a clinical variable: ρ and the group boxes quantify, e.g., whether an immune subtype expands in post-ICB or treatment-naive samples. Clinical variables are intentionally kept out of the UMAPs — the readout of the plots is purely transcriptional.',
  },
  spatial: {
    title: 'Biological interpretation',
    text: "Each plot draws every spot of one tissue slide in its physical position (axis-free, scaled to the canvas). Cell-type colouring reveals the tissue architecture — tumour regions, stroma, immune infiltrates and their spatial arrangement. Colouring by a gene or signature shows where that programme is active in space. The statistics below quantify the biology: 2.1 tests whether a cell type's abundance correlates with a clinical variable across samples (major cell types cover every slide; deconvolution fractions cover a smaller subset, labelled in the dropdown), and 2.2 asks whether two cell types co-occur within a slide (per-spot Spearman ρ) and how that co-occurrence differs between clinical groups.",
  },
};

/** Dynamic one-line 'key finding' per tab, computed from the live result. */
const buildSummary = (result: AnalysisResult | null): Record<string, string> => {
  const out: Record<string, string> = {};
  if (!result) return out;

  const o = result.ocea || [];
  if (o.length) {
    // Score and per-gene rows are BH-corrected in separate families, so report
    // them separately instead of pooling every row into one "significant" count.
    const scoreRows = o.filter(isSignatureOceaRow);
    const geneRows = o.filter(r => !isSignatureOceaRow(r));
    const parts: string[] = [];
    if (scoreRows.length) {
      const hits = scoreRows.filter(r => r.fdr < 0.05);
      if (hits.length) {
        const top = [...hits].sort((a, b) => a.fdr - b.fdr)[0];
        parts.push(`multi-gene score: ${hits.length}/${scoreRows.length} significant (FDR<0.05; strongest ${clinDisplay(top.clin)}, OR=${top.or}, FDR=${top.fdr.toFixed(4)})`);
      } else {
        const best = [...scoreRows].sort((a, b) => a.fdr - b.fdr)[0];
        parts.push(`multi-gene score: 0/${scoreRows.length} at FDR<0.05 (best ${clinDisplay(best.clin)}, FDR=${best.fdr.toFixed(3)})`);
      }
    }
    if (geneRows.length) {
      const hits = geneRows.filter(r => r.fdr < 0.05);
      const nGenes = new Set(geneRows.map(r => r.gene)).size;
      if (hits.length) {
        const top = [...hits].sort((a, b) => a.fdr - b.fdr)[0];
        parts.push(`${hits.length} single-gene association${hits.length > 1 ? 's' : ''} across ${nGenes} gene${nGenes > 1 ? 's' : ''} (strongest ${top.gene} × ${clinDisplay(top.clin)}, OR=${top.or}, FDR=${top.fdr.toFixed(4)})`);
      } else {
        parts.push(`no single-gene association at FDR<0.05 (${geneRows.length} gene × clinical tests)`);
      }
    }
    if (parts.length) out.ocea = parts.join(' · ');
  }

  const gd = result.group_diff || [];
  if (gd.length) {
    const sig = gd.filter(e => e.kw_pval != null && e.kw_pval < 0.05);
    out.diff = sig.length
      ? `${sig.length}/${gd.length} clinical variable${gd.length > 1 ? 's' : ''} show significant group differences (KW p<0.05) — most significant: ${clinDisplay(sig[0].clin)} (p=${sig[0].kw_pval.toExponential(2)})`
      : `No significant group differences (KW p<0.05) across ${gd.length} variable${gd.length > 1 ? 's' : ''}`;
  }

  const sv = result.survival || [];
  if (sv.length) {
    const sorted = [...sv].sort((a, b) => (a.logrank_p ?? 1) - (b.logrank_p ?? 1))[0];
    const hrTxt = sorted.hr != null ? `, HR=${sorted.hr}` : '';
    const lpTxt = sorted.logrank_p == null ? 'n/a' : sorted.logrank_p.toExponential(2);
    out.survival = `${sv.length} survival panel${sv.length > 1 ? 's' : ''} — most significant: ${endpointDisplay(sorted.endpoint)} (log-rank p=${lpTxt}${hrTxt})`;
  }

  const hm = result.heatmap || [];
  if (hm.length) {
    out.heatmap = `${hm.length} clinical variable${hm.length > 1 ? 's' : ''} × ${hm[0]?.rows?.length || 0} gene${hm[0]?.rows?.length !== 1 ? 's' : ''} heatmap`;
  }

  const cc = result.corr_clin;
  const cg = result.corr_gene;
  const parts: string[] = [];
  if (cc && (cc.clins?.length || 0) >= 2) parts.push(`clinical correlation over ${cc.clins.length} variables`);
  if (cg && (cg.genes?.length || 0) >= 2) parts.push(`co-expression over ${cg.genes.length} genes`);
  const mc = result.mut_cooc;
  if (mc && (mc.pairs?.length || 0) > 0) {
    const sig = mc.pairs.filter(p => p.fdr < 0.05).length;
    parts.push(`${mc.pairs.length} mutation pair${mc.pairs.length > 1 ? 's' : ''} tested, ${sig} significant (FDR<0.05)`);
  }
  if (parts.length) out.associations = parts.join('; ');

  const gs = result.gsea || [];
  if (gs.length) {
    const nSig = gs.reduce((s, e) => s + e.sets.filter(x => x.fdr != null && x.fdr < 0.05).length, 0);
    out.gsea = `${gs.length} clinical variable${gs.length > 1 ? 's' : ''}, ${nSig} enriched gene sets (FDR<0.05)`;
  }

  const pr = result.profile || [];
  if (pr.length) {
    const nGenes = pr[0]?.groups?.[0]?.points?.length || 0;
    out.profile = `${pr.length} clinical variable${pr.length > 1 ? 's' : ''} × ${nGenes} gene${nGenes !== 1 ? 's' : ''} profile`;
  }

  const fr = result.forest || [];
  if (fr.length) {
    const nRows = fr.reduce((s, e) => s + (e.rows?.length || 0), 0);
    const mc = result.mcox?.length || 0;
    out.forest = `${fr.length} endpoint${fr.length > 1 ? 's' : ''}, ${nRows} hazard-ratio row${nRows !== 1 ? 's' : ''} (Cox univariate)${mc ? ` + ${mc} multivariate model${mc > 1 ? 's' : ''} (adjusted)` : ''}`;
  }

  const sk = result.sankey;
  if (sk) {
    const included = sk.clins?.length || 0;
    const skip = sk.skipped || [];
    const total = sk.selected ?? included + skip.length;
    if (included === 0) {
      out.sankey = skip.length
        ? `Sankey not drawn — ${skip.map(s => `${clinDisplay(s.clin)} (${s.reason})`).join('; ')}`
        : 'Sankey not drawn — needs ≥ 2 categorical clinical variables';
    } else {
      let msg = `${included} of ${total} selected variable${total !== 1 ? 's' : ''} plotted — ${sk.nodes.length} nodes, ${sk.links?.length || 0} flows`;
      if (skip.length) msg += `; skipped: ${skip.map(s => `${clinDisplay(s.clin)} (${s.reason})`).join(', ')}`;
      out.sankey = msg;
    }
  }

  const rc = result.roc || [];
  if (rc.length) {
    const best = [...rc].sort((a, b) => b.auc - a.auc)[0];
    const label = best.name || `${clinDisplay(best.clin || '')} (${(best.groups || []).join(' vs ')})`;
    out.roc = `${rc.length} binary comparison${rc.length > 1 ? 's' : ''} — best discrimination: ${label} (AUC=${best.auc.toFixed(3)})`;
  }
  return out;
};

/** Snap an ECharts visualMap selection to a 0.1 grid (drag-to-filter step). */
const snapVm = (p: any): [number, number] | undefined => {
  const sel = p?.selected;
  if (!Array.isArray(sel) || sel.length < 2) return undefined;
  return [Math.round(sel[0] * 10) / 10, Math.round(sel[1] * 10) / 10];
};

/** Collapsible biological interpretation + always-visible dynamic key finding. */
/**
 * Representative example per tab: a real screenshot/export of that plot type
 * plus a one-line caption with the actual numbers, so a first-time user sees
 * what the chart looks like and how to read it before running their own job.
 * Sources: real runs (TCGA-KIRC 9-gene signature job / ccRCC_scRNA_ICB /
 * ccRCC_spatial), exported through the in-page SVG/PNG buttons.
 */
const TAB_EXAMPLES: Record<string, { src: string; caption: string }> = {
  ocea: {
    src: '/clinomicscope/examples/bubble-multi.svg',
    caption: 'TCGA-KIRC, 9-gene signature (VEGFA·CA9·HIF1A·SLC2A1·PDCD1·CD274·VHL·EPAS1·EGFR) × grade / stage / OS. How to read: x = clinical variables grouped by biology (Stage → Markers → Immune → Treatment → Patient → Survival), y = −log10(FDR) (higher = more significant, dashed line = FDR 0.05), bubble size = |log2 OR| (effect size), colour = direction (red OR>1, blue OR<1) and significance (dark = FDR<0.01, light = 0.01–0.05, grey = n.s.), +/− = direction. Strongest hit here: signature × OS, OR = 0.71 (FDR = 0.026) — read the 2×2 counts before quoting any result.',
  },
  diff: {
    src: '/clinomicscope/examples/analysis-group-diff.svg',
    caption: 'TCGA-KIRC, 9-gene signature × grade (Kruskal-Wallis P = 0.0012). How to read: box = median / IQR / whiskers, dots = every patient value jittered sideways (always check the dots, not just the box: they show the real distribution and sample size); the p-value above compares all groups at once. The side panel (when present) tests tumor vs normal with Mann-Whitney — a different question from the clinical-group test.',
  },
  profile: {
    src: '/clinomicscope/examples/analysis-gene-profile.svg',
    caption: 'TCGA-KIRC, 9-gene signature × grade. How to read: one line per gene, y = mean z-score (0 = cohort average, so genes are comparable), x = levels in natural order (I<II<III, 1<2<3). Each point carries a ± SEM whisker (uncertainty of the mean, not patient spread) and its tooltip reports the exact ± SEM and n. A monotone rise/fall is a dose-response hint; flat genes are independent of the phenotype.',
  },
  heatmap: {
    src: '/clinomicscope/examples/analysis-heatmap.svg',
    caption: 'TCGA-KIRC, 9-gene signature × grade. How to read: rows = genes, columns = groups, cell = mean z-score (blue = down, white = average, orange = up; axis fixed at −1…+1). A block of genes with the same group pattern = coordinated regulation; drag the right-hand legend to filter cells (snaps to 0.1 steps). Unlike the Association tab, rows are NOT clustered — this matrix is deliberately readable.',
  },
  survival: {
    src: '/clinomicscope/examples/analysis-km-multi-gene-z-score-OS.svg',
    caption: 'TCGA-KIRC, 9-gene signature × OS. How to read: orange = High group, blue = Low; the curves step down at events, the translucent bands are 95% CI (Greenwood), ticks = censored patients, the at-risk rows below show how many patients remain at each time point (a significant curve with 3 patients left is not what it looks like). Stats box: Log-rank P = 0.026, HR = 0.71 (0.53–0.96) — HR<1 means High survives longer; the cut-off line states exactly how the groups were split.',
  },
  forest: {
    src: '/clinomicscope/examples/analysis-forest.svg',
    caption: 'TCGA-KIRC, OS univariate Cox. How to read: one row per variable, point = HR on a log scale, whiskers = 95% CI, dashed line = HR 1 (null; a whisker crossing it is not significant), orange = P<0.05. Grade g4: HR = 3.59 (2.62–4.93, P<0.001) — the dominant risk factor. The multivariate panel below fits each gene together with your selected covariates: a gene that stays significant after adjustment is an independent prognostic factor; one that loses significance was explained by the others.',
  },
  sankey: {
    src: '/clinomicscope/examples/analysis-sankey.svg',
    caption: 'TCGA-KIRC patient flow across the first four categorical clinical variables (in your selection order, ≥ 20 patients per level). How to read: node = one clinical level, ribbon width ∝ patient count; thick parallel ribbons = dominant clinical trajectories, an absent link = a combination that does not exist in the cohort. Scroll horizontally if the canvas is wider than the tab.',
  },
  associations: {
    src: '/clinomicscope/examples/analysis-clin-associations.svg',
    caption: 'TCGA-KIRC clinical-variable association matrix. How to read: each cell is one pair of variables — Cramér\'s V (categorical×categorical), Spearman ρ (continuous×continuous), η² (categorical×continuous), significance stars included; strong blocks = redundant variables (use this before choosing Forest covariates). The section below it is the gene co-expression matrix (Spearman, hierarchically clustered so correlated genes form visible blocks); on the Mutation layer a co-occurrence / mutual-exclusivity heatmap (red = mutually exclusive, blue = co-occurring) plus its OR/P/FDR table appears.',
  },
  roc: {
    src: '/clinomicscope/examples/analysis-roc.svg',
    caption: 'TCGA-KIRC: single-gene discrimination curves (one per binary comparison, incl. tumor vs normal). How to read: x = false positive rate, y = true positive rate, dashed diagonal = chance (AUC 0.5); the strongest curve here reaches AUC = 0.857 (tumor vs normal, n = 495/38). Click a legend entry to hide its curve; variables that are not binary are listed as "Skipped". Discrimination ≠ causation — read ROC with Survival/Forest before claiming biomarker value.',
  },
  gsea: {
    src: '/clinomicscope/examples/analysis-gsea.svg',
    caption: 'TCGA-KIRC, contrast grade g4 vs not g4 (n = 76 vs 454, KEGG, 500 permutations; the bar panel shows the top 15 positive and top 15 negative NES sets of up to 200 returned). How to read: orange bars = enriched in grade 4 (positive NES), blue = in the rest, grey = not significant; the P at each bar is nominal, FDR is what you quote. Top: cytokine-cytokine receptor interaction NES = +2.04 (FDR ≈ 0.047); bottom: fatty acid degradation NES = −2.01. Click a bar for the running-sum curve — its peak pin marks the leading edge (the genes driving the enrichment).',
  },
  pathway: {
    src: '/clinomicscope/examples/kegg-hsa05200.svg',
    caption: 'TCGA-KIRC, 9-gene signature: KEGG "Pathways in cancer" (hsa05200). How to read: every pathway gene with an omics value is coloured on a 5-step ramp (blue = low … red = high, relative to THIS dataset\'s min/mid/max printed in the legend), grey = not detected, red outline = your hit genes (toggleable via "Highlight hit"), arrows = activation/inhibition direction. A red-outlined hit at the end of an activation arrow is exactly the mechanism read you want.',
  },
  network: {
    src: '/clinomicscope/examples/analysis-network-TCGA-KIRC.svg',
    caption: 'TCGA-KIRC, 9-gene signature network (500 of 2,661 nodes · 1,404 of 4,617 edges — capped at 500 nodes; export JSON for the full graph). How to read: node shape = molecular type (TF / ligand / receptor…), node colour = annotation (oncogene / suppressor / drug target…), size = degree; solid edges = STRING PPI / co-expression, dashed = ceRNA, arrows = directed regulation. Pick a clinical variable in Clin-enriched edges to add teal dashed edges = pairs whose co-expression differs between the clinical groups (context-dependent regulation).',
  },
  sc_rna: {
    src: '/clinomicscope/examples/umap-cell-type.svg',
    caption: 'ccRCC_scRNA_ICB: meta-cell UMAP overview. How to read: one dot per meta-cell (size = cell count), cells clustering together are transcriptionally similar — cluster position IS identity; colour by cell type (shown), a gene, a module signature, or a QC metric via the "Colour by" dropdown. The 1.2 panel re-embeds one lineage (re-clustered or on the full-dataset coordinates) to resolve subtypes; 2.x quantify cell-type fraction vs clinical variables; 3.2 shows each cell type\'s marker genes.',
  },
  spatial: {
    src: '/clinomicscope/examples/spatial-cell-type.svg',
    caption: 'ccRCC_spatial, slide GSM7974884 (Visium, 1,659 spots): 1.1 Cell Type. How to read: each spot at its physical position, coloured by its dominant cell type — the tissue architecture (tumour regions, stroma, immune infiltrates) is the picture. Scroll to zoom (dots become composition pies past ~4×), drag to pan, minimap while zoomed; 1.2 shows tumour/normal/boundary, 3 L–R scores communication (VEGFA→ITGB1 here, mostly emitted from tumour spots), 5 Moran\'s I quantifies spatial clustering (CA9: I = 0.144, P = 0.005).',
  },
  embedding: {
    src: '/clinomicscope/examples/analysis-3d-pca.png',
    caption: 'TCGA-KIRC expression samples in 3D (PCA, PNG export — WebGL renders PNG only). How to read: one dot per sample (no subsampling), cluster together = transcriptionally similar; axis labels show each PC\'s explained variance; colour by a clinical feature (dropdown) to ask whether transcriptional groups match biology: clean separation = the feature stratifies the cohort, overlap = transcriptionally weak. Drag to rotate, scroll to zoom, right-drag to pan; the embedding is cached per (dataset, omics, method).',
  },
};

/** Per-tab "does this tab already have real result data?" — when yes, the
 *  example screenshot is hidden (the real chart is right below); when the tab
 *  has no data yet (e.g. survival endpoint not selected), the example stays as
 *  a "what this chart looks like" placeholder. Tabs without a static field
 *  (pathway / network / scRNA / spatial / embedding) render on demand and are
 *  treated as having results once the results card is shown. */
const TAB_HAS_RESULT: Record<string, (r: AnalysisResult) => boolean> = {
  ocea: (r) => !!r.ocea?.length,
  diff: (r) => !!r.group_diff?.length,
  profile: (r) => !!r.profile?.length,
  heatmap: (r) => !!r.heatmap?.length,
  survival: (r) => !!r.survival?.length,
  forest: (r) => !!r.forest?.length,
  sankey: (r) => (r.sankey?.clins?.length || 0) >= 2,
  associations: (r) => !!(r.corr_clin || r.corr_gene || r.mut_cooc),
  roc: (r) => !!r.roc?.length,
  gsea: (r) => !!r.gsea?.length,
  // On-demand tabs: infer whether a real result is shown from the data each
  // tab actually renders (no static result field to check).
  network: (r) => !!(r.corr_clin || r.corr_gene || r.mut_cooc),
  pathway: (r) => r.genes.length >= 5 && ['Expr', 'Meth', 'CNA'].includes(r.omics),
  sc_rna: (r) => r.hub === 'integrative_hub',
  spatial: (r) => r.hub === 'integrative_hub',
  embedding: (r) => r.omics === 'Expr' && r.hub !== 'integrative_hub',
};

/** Pill-style tab bar for the results card. Replaces antd's default tab bar so
 *  the 15 tabs wrap onto multiple lines instead of collapsing into the "more"
 *  dropdown when they exceed the card width. Active tab is highlighted in the
 *  site theme colour. */
const ResultsTabBar: React.FC<any> = (props) => {
  const panes: any[] = Array.isArray(props.panes) ? props.panes : [];
  const { activeKey, onChange, onTabClick } = props;
  return (
    <div className="analysis-results-tabbar" role="tablist">
      {panes.map((p: any) => (
        <a
          key={p.key}
          role="tab"
          aria-selected={activeKey === p.key}
          className={`analysis-results-tab${activeKey === p.key ? ' active' : ''}`}
          onClick={(e) => { e.preventDefault(); onTabClick?.(p.key, e); onChange?.(p.key); }}
        >
          {p.props?.tab}
        </a>
      ))}
    </div>
  );
};

const TabInterpretation: React.FC<{ tabKey: string; summary?: string; result?: AnalysisResult | null }> = ({ tabKey, summary, result }) => {  const info = TAB_INTERPRETATION[tabKey];
  const example = TAB_EXAMPLES[tabKey];
  if (!info) return null;
  const hasResult = result ? !!TAB_HAS_RESULT[tabKey]?.(result) : false;
  const showExample = !!example && !hasResult;

  return (
    <div style={{ marginBottom: 12 }}>
      <Collapse
        size="small" ghost defaultActiveKey={['int']}
        items={[{
          key: 'int',
          label: <Text strong style={{ fontSize: 13 }}><BulbOutlined style={{ color: '#1a5276', marginRight: 6 }} />{info.title}</Text>,
          children: (
            <div>
              <Text style={{ fontSize: 13, color: 'rgba(0, 0, 0, 0.75)' }}>{info.text}</Text>
              {TAB_DOCS_ANCHOR[tabKey] && (
                <div style={{ marginTop: 10, textAlign: 'right' }}>
                  <a href={`/clinomicscope/docs/analysis#${TAB_DOCS_ANCHOR[tabKey]}`} target="_blank" rel="noreferrer"
                    style={{ fontSize: 12, color: '#1a5276', textDecoration: 'underline', textUnderlineOffset: 3 }}>
                    <BookOutlined style={{ marginRight: 4 }} />Full methods &amp; interpretation — docs
                  </a>
                </div>
              )}
              {tabKey === 'sankey' && result?.sankey && <SankeyEligibility data={result.sankey} />}
              {showExample && (
                <div style={{ marginTop: 10 }}>
                  <div style={{ textAlign: 'center' }}>
                    <div style={{
                      display: 'inline-block', background: '#fff7e6', border: '1px solid #ffd591',
                      color: '#d46b08', fontSize: 12, fontWeight: 700, padding: '4px 14px',
                      borderRadius: 8, marginBottom: 6, lineHeight: 1.4,
                    }}>
                      <ExperimentOutlined style={{ marginRight: 6 }} />Example — what this chart looks like
                    </div>
                  </div>
                  <div style={{ textAlign: 'center' }}>
                    <img
                      src={example.src}
                      alt={`${info.title} example`}
                      style={{ width: '100%', maxWidth: 460, display: 'inline-block', border: '1px solid #e2e6ed', borderRadius: 8, background: '#fff', verticalAlign: 'top' }}
                    />
                  </div>
                  <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 4, lineHeight: 1.6 }}>
                    {example.caption}
                  </Text>
                </div>
              )}
            </div>
          ),
        }]}
      />
      {summary && (
        <Alert type="success" showIcon style={{ marginTop: 4 }}
          message={<Text style={{ fontSize: 13 }}>{summary}</Text>} />
      )}
    </div>
  );
};

const AnalysisPage: React.FC = () => {
  const [datasets, setDatasets] = useState<AnalysisDataset[]>([]);
  const [features, setFeatures] = useState<ClinFeature[]>([]);
  const [dataset, setDataset] = useState('');
  const [omics, setOmics] = useState('Expr');
  const [genes, setGenes] = useState<string[]>([]);
  const [clins, setClins] = useState<string[]>([]);
  const [loadingDs, setLoadingDs] = useState(true);
  const [dsError, setDsError] = useState(false);
  // user-uploaded dataset (NAR: analyse user data). When set, the wizard runs
  // on the synthetic '<upload_id>__user' dataset instead of a catalog one.
  const [uploadInfo, setUploadInfo] = useState<UploadAnalysisResult | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const isUploadMode = !!uploadInfo;

  // load the curated dataset catalog — retryable on transient failure
  const loadDatasets = useCallback(async () => {
    setLoadingDs(true); setDsError(false);
    try {
      const d = await fetchAnalysisDatasets();
      if (!d || !Array.isArray(d.datasets)) throw new Error('Unexpected datasets response');
      setDatasets(d.datasets);
    } catch {
      setDsError(true);
    } finally {
      setLoadingDs(false);
    }
  }, []);

  // omics types the selected dataset actually provides (drives the omics dropdown)
  const availOmics = useMemo(() => {
    // uploaded data carries only the omics matrix the user provided
    if (isUploadMode) return uploadInfo ? [uploadInfo.omics] : [];
    const ds = datasets.find(d => d.id === dataset);
    return (ds?.omics || []).filter(o => OMICS_FULL[o]);
  }, [datasets, dataset, isUploadMode]);

  // job state
  const [jobId, setJobId] = useState('');
  const [jobStatus, setJobStatus] = useState<'queued' | 'running' | 'done' | 'failed' | ''>('');
  const [queuePos, setQueuePos] = useState<number | null>(null);
  const [jobDone, setJobDone] = useState(0);
  const [jobTotal, setJobTotal] = useState(15);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [error, setError] = useState('');

  // results of a user-uploaded job carry hub='user' (run_ocea returns the base
  // id without the __user suffix). Tabs that need catalog-side data are shown
  // with a notice instead of silently failing.
  const isUploadResult = !!result && result.hub === 'user';
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // guards the Run button across the async gap before the queued state re-renders,
  // so a double-click cannot create two jobs
  const submittingRef = useRef(false);
  // per-tab dynamic key findings, recomputed whenever a new result lands
  const summaries = useMemo(() => buildSummary(result), [result]);

  // analysis history (cookie-scoped, mirrors the search-history feature)
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<AnalysisHistoryItem[]>([]);
  // per-analysis-chart colour scheme (Network has its own in-canvas picker,
  // Pathview is server-rendered SVG)
  const [tabSchemes, setTabSchemes] = useState<Record<string, string>>({});
  const setTabScheme = useCallback((tab: string) => (s: string) =>
    setTabSchemes(prev => ({ ...prev, [tab]: s })), []);
  const [historyLoading, setHistoryLoading] = useState(false);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const resp = await fetchAnalysisHistory(50, 0);
      setHistoryItems(resp.items || []);
    } catch (e: any) {
      message.error(friendlyError(e, 'Analysis history'));
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const applyHistory = (item: AnalysisHistoryItem) => {
    // stop any live poll before re-filling the wizard — its done/failed branch
    // would otherwise overwrite the freshly cleared state with old job data
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    // uploaded datasets are ephemeral (2h TTL, private) — a history entry for
    // one is not restorable without the original files
    if (item.dataset.endsWith('__user')) {
      message.warning('This history entry used uploaded data that has expired. Please re-upload your matrix and clinical table.');
      return;
    }
    setDataset(item.dataset);
    setGenes(item.genes);
    setClins(item.clins);
    setOmics(item.omics);
    setHistoryOpen(false);
  };

  const deleteHistoryEntry = async (id: number) => {
    try {
      await deleteAnalysisHistory(id);
      setHistoryItems(prev => prev.filter(i => i.id !== id));
    } catch (e: any) {
      message.error(friendlyError(e, 'Analysis history'));
    }
  };

  const clearHistoryAll = async () => {
    try {
      await clearAnalysisHistory();
      setHistoryItems([]);
    } catch (e: any) {
      message.error(friendlyError(e, 'Analysis history'));
    }
  };

  // table sorting is delegated to antd (per-column sorter functions on the
  // raw dataSource) — controlled sortOrder + external pre-sorting caused a
  // state-machine conflict where clicking a second column did nothing.

  useEffect(() => {
    loadDatasets();
  }, [loadDatasets]);

  // load clinical features when dataset changes
  useEffect(() => {
    if (!dataset) { setFeatures([]); return; }
    if (isUploadMode && uploadInfo) {
      // uploaded data: features come from the upload response (the user hub
      // has no field_catalog); survival endpoints flag Cox + KM availability
      setFeatures(uploadInfo.clins.map(f => ({
        feature: f,
        ftype: UPLOAD_SURVIVAL_EP.includes(f) ? 'survival' : 'categorical',
        top: [],
      })));
      return;
    }
    fetchAnalysisClin(dataset)
      .then(r => setFeatures(Array.isArray(r?.features) ? r.features : []))
      .catch(() => setFeatures([]));
  }, [dataset, isUploadMode, uploadInfo]);

  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

  const runAnalysis = async () => {
    if (submittingRef.current) return;
    // stop any live poll before re-running — its done/failed branch would
    // otherwise overwrite the freshly cleared state with old job data
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    if (!dataset) { message.warning('Select a dataset first'); return; }
    if (!genes.length) { message.warning('Add at least one gene'); return; }
    if (!clins.length) { message.warning('Select at least one clinical feature'); return; }
    if (genes.length * clins.length > MAX_GENE_CLIN_PAIRS) {
      message.warning(
        `${genes.length} genes × ${clins.length} clinical features = ${genes.length * clins.length}, ` +
        `exceeding the ${MAX_GENE_CLIN_PAIRS} combination limit — reduce genes or clinical features`
      );
      return;
    }
    setError(''); setResult(null); setJobStatus('queued'); setQueuePos(null); setJobDone(0); setJobTotal(15);
    submittingRef.current = true;
    try {
      const { job_id, position } = await createAnalysisJob({ dataset, omics, genes, clins });
      setJobId(job_id);
      setQueuePos(position ?? null);
      // record the run in analysis history (best-effort, never blocks the job).
      // Uploaded datasets are ephemeral (deleted after 2h) — their runs cannot
      // be re-applied later, so they are deliberately not written to history.
      if (!isUploadMode) {
        addAnalysisHistory({ dataset, omics, genes, clins }).catch(() => { /* ignore */ });
      }
      // bookmarkable result link: write the job id into the URL so the page can
      // be refreshed / shared and the job state + result recovered later
      window.history.replaceState(null, '', `/clinomicscope/analysis?job=${encodeURIComponent(job_id)}`);
      startPolling(job_id);
    } catch (e: any) {
      setError(friendlyError(e, 'Analysis submission'));
      setJobStatus('failed');
    } finally {
      submittingRef.current = false;
    }
  };

  // poll a job (status + result) every 2s until done/failed/vanished
  const startPolling = useCallback((job_id: string) => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      try {
        const st = await getAnalysisJob(job_id);
        setJobStatus(st.status);
        setQueuePos(st.position ?? null);
        setJobDone(st.done ?? 0);
        setJobTotal(st.total ?? 15);
        if (st.status === 'done') {
          if (pollRef.current) clearInterval(pollRef.current);
          // fetch the finished result with a few retries — a large payload can
          // outlast the axios timeout or hit a transient 5xx right after the job
          // flips to done; on persistent failure surface an error instead of
          // leaving the UI stuck in "running"
          let r: AnalysisResult | null = null;
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              r = await getAnalysisResult(job_id);
              break;
            } catch (e: any) {
              if (e?.response?.status === 404) throw e;  // job gone — handled below
              if (attempt < 2) await new Promise(res => setTimeout(res, 1500));
            }
          }
          if (r) {
            setResult(r);
          } else {
            setJobStatus('failed');
            setQueuePos(null);
            setError('Failed to load analysis results, please refresh or rerun.');
          }
        } else if (st.status === 'failed') {
          if (pollRef.current) clearInterval(pollRef.current);
          setError(st.error || 'Analysis failed');
        }
      } catch (e: any) {
        // job vanished (e.g. server restart cleared the in-memory registry) —
        // stop polling and tell the user instead of spinning forever
        if (e?.response?.status === 404) {
          if (pollRef.current) clearInterval(pollRef.current);
          setJobStatus('failed');
          setQueuePos(null);
          setError('This analysis job is no longer available (the server restarted). Please submit it again.');
        }
        /* other errors are transient — keep polling */
      }
    }, 2000);
  }, []);

  // restore a running/finished job from a bookmarkable ?job= URL on load
  useEffect(() => {
    const jid = new URLSearchParams(window.location.search).get('job');
    if (jid) {
      setJobId(jid);
      setJobStatus('queued');
      startPolling(jid);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // one-click examples: a bulk TCGA cohort, an Integrative Hub scRNA cohort and
  // an Integrative Hub spatial cohort — each fills the three-step wizard with a
  // dataset, genes and real clinical variables of that dataset
  const EXAMPLES = [
    {
      label: 'TCGA-KIRC bulk — 9-gene signature × grade / stage / OS',
      dataset: 'TCGA-KIRC', omics: 'Expr',
      genes: ['VEGFA', 'CA9', 'HIF1A', 'SLC2A1', 'PDCD1', 'CD274', 'VHL', 'EPAS1', 'EGFR'],
      clins: ['grade', 'stage', 'OS'],
    },
    {
      label: 'ccRCC scRNA (ICB) — VHL / CA9 / HIF1A × response / pre_post_ICB',
      dataset: 'ccRCC_scRNA_ICB', omics: 'Expr',
      genes: ['VHL', 'CA9', 'HIF1A', 'EPAS1', 'PDCD1', 'CD274'],
      clins: ['response', 'pre_post_ICB', 'ISUP_grade'],
    },
    {
      label: 'ccRCC spatial — VHL / CA9 / HIF1A × icb_status / sample_type',
      dataset: 'ccRCC_spatial', omics: 'Expr',
      genes: ['VHL', 'CA9', 'HIF1A', 'EPAS1', 'PDCD1', 'CD274'],
      clins: ['icb_status', 'sample_type', 'pT_stage'],
    },
  ];
  const loadExample = (e: { dataset: string; omics: string; genes: string[]; clins: string[]; label: string }) => {
    // stop any live poll before re-filling the wizard — its done/failed branch
    // would otherwise overwrite the freshly cleared state with old job data
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    setUploadInfo(null);   // examples always use catalog datasets
    setDataset(e.dataset);
    setOmics(e.omics);
    setGenes(e.genes);
    setClins(e.clins);
    setResult(null); setError(''); setJobStatus('');
    message.info(`Example loaded — ${e.label}. Click “Run Analysis”.`);
  };

  const reset = () => {
    if (pollRef.current) clearInterval(pollRef.current);
    setJobId(''); setJobStatus(''); setResult(null); setError('');
    // drop the job id from the URL so a new run starts clean
    window.history.replaceState(null, '', '/clinomicscope/analysis');
  };

  return (
    <div className="page-container" style={{ background: '#fff', minHeight: '80vh', padding: '24px 32px 48px' }}>
      <Title level={3} style={{ marginBottom: 4 }}>
        <LineChartOutlined style={{ marginRight: 10 }} />
        Clinical Omics Association Analysis
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 8, fontSize: 14 }}>
        Clinical omics association analysis — a series of analyses investigate how omics features (expression /
        methylation / copy number alterations / mutation / proteomics / post-transcriptional modifications)
        associate with clinical or metadata variables (TNM staging, metastatic sites, tumor mutation burdens,
        survival endpoints (OS / DSS / PFI), chemo / radio / targeted / immune treatments and responses, immune
        infiltrations / signature scores, survival status, MSigDB / PARADIGM pathway activity, etc.) across{' '}
        <Text strong>640</Text> bulk-level or single-cell / spatial-level datasets (updating). The current
        Integrative Hub unifies single-cell RNA-seq (scRNA) and spatial transcriptomics across five cancer
        projects (ccRCC, CRC, ESCC, head &amp; neck, gastric) into <Text strong>37 integrative datasets</Text>
        (15 scRNA + 22 spatial) holding <Text strong>4.49 million single cells</Text> and
        <Text strong>22.2 million spatial spots</Text>. For detail
        Methods, see <Link to="/docs/analysis" style={{ textDecoration: 'underline' }}>documentation</Link>.
      </Text>

      {/* User guides: same two PDF editions + docs link as the /recom hero */}
      <Space size={8} wrap style={{ marginBottom: 16 }}>
        <Button
          size="small" icon={<DownloadOutlined />}
          onClick={() => window.open('/clinomicscope/docs/analysis-user-guide.pdf', '_blank', 'noopener,noreferrer')}
        >
          User guide (PDF · EN)
        </Button>
        <Button
          size="small" icon={<DownloadOutlined />}
          onClick={() => window.open('/clinomicscope/docs/analysis-user-guide.zh-CN.pdf', '_blank', 'noopener,noreferrer')}
        >
          User guide (PDF · 中文)
        </Button>
        <Button
          size="small" type="link" icon={<BookOutlined />} style={{ fontSize: 12 }}
          onClick={() => window.open('/clinomicscope/docs/analysis', '_blank', 'noopener,noreferrer')}
        >
          Full methods &amp; interpretation — docs
        </Button>
      </Space>
      {/* How to use is collapsed by default — the gallery below carries the first
          impression, and the instructions stay one click away */}
      <Collapse
        className="analysis-howto"
        ghost
        expandIconPosition="start"
        items={[{
          key: 'howto',
          label: <Text strong style={{ fontSize: 13 }}>How to use</Text>,
          children: (
        <Paragraph type="secondary" style={{ fontSize: 13, margin: '2px 0 0', lineHeight: 1.9 }}>
          <Text strong style={{ fontSize: 13 }}>1. Pick a dataset</Text> — browse or search by dataset id /
          cancer type (e.g. TCGA-BRCA, GSE3494) in step 1; filter by hub if needed. Each dataset card shows the
          omics types it actually provides and its sample count.<br/>
          <Text strong style={{ fontSize: 13 }}>2. Choose an omics type & add genes</Text> — the dropdown only
          lists the omics types this dataset supports. Type a gene to check availability (green = found,
          red = not available). For DNA methylation, type a gene to list its CpG probes, then click the probes
          to add them (max {MAX_GENES} genes / probes).<br/>
          <Text type="warning" style={{ fontSize: 13 }}>
            <Text strong style={{ fontSize: 13 }}>Note:</Text> Add 2 or more genes / probes / sites / hybrid for
            signature analysis.
          </Text><br/>
          <Text strong style={{ fontSize: 13 }}>3. Select clinical / metadata variables</Text> — tick any
          variables present in this dataset: staging, receptors, TMB, survival endpoints (OS / DSS / PFI),
          immune subtypes, pathway activity, etc. (up to {MAX_CLINS} per analysis). Selecting a survival
          endpoint adds Cox regression + Kaplan-Meier curves to the results.<br/>
          <Text strong style={{ fontSize: 13 }}>4. Run the analysis</Text> — click “Run Analysis”.<br/>
          Results are computed asynchronously and appear below in fifteen tabs: enrichment bubble,
          interaction network, group-difference boxplot, gene profile, survival (KM + Cox), forest
          plot, patient-flow Sankey, heatmap, associations (clinical &amp; co-expression correlations),
          ROC curves, GSEA enrichment, KEGG pathway maps (pathview), spatial transcriptomics,
          single-cell (scRNA) composition, and 3D embedding.
        </Paragraph>
          ),
        }]}
        style={{ marginBottom: 12 }}
      />

      {/* gallery replaces the space the instructions used to occupy */}
      <AnalysisGallery />

      {/* the example buttons carry long labels; they must wrap on narrow screens
          instead of forcing the page to 674px and scrolling sideways */}
      <Space wrap size={[10, 6]} style={{ marginBottom: 14, maxWidth: '100%' }}>
        {EXAMPLES.map(e => (
          <Button
            key={e.dataset} icon={<ExperimentOutlined />} className="example-try-btn"
            onClick={() => loadExample(e)}
            style={{ maxWidth: '100%', whiteSpace: 'normal', height: 'auto', lineHeight: 1.45,
                     textAlign: 'left', padding: '5px 10px' }}
          >
            Try an example — {e.label}
          </Button>
        ))}
      </Space>

      <Steps
        size="small" style={{ marginBottom: 20, maxWidth: 720 }}
        items={[
          { title: <Tooltip title="Pick the dataset to analyze"><span>Dataset</span></Tooltip>, icon: <DatabaseOutlined />, status: dataset ? 'finish' : 'wait' },
          { title: <Tooltip title="Choose omics type and add genes"><span>Omics & Genes</span></Tooltip>, icon: <FunctionOutlined />, status: genes.length ? 'finish' : 'wait' },
          { title: <Tooltip title="Select clinical / metadata variables"><span>Clinical</span></Tooltip>, icon: <MedicineBoxOutlined />, status: clins.length ? 'finish' : 'wait' },
          {
            title: <Tooltip title="Run the analysis — results appear in 15 tabs below"><span>Run</span></Tooltip>, icon: <PlayCircleOutlined />,
            status: jobStatus === 'failed' ? 'error'
              : jobStatus === 'done' ? 'finish'
              : jobStatus ? 'process' : 'wait',
          },
        ]}
      />

      <div className="analysis-wizard-grid">
        <Card
          size="small" title={
            <Space style={{ width: '100%', justifyContent: 'space-between' }}>
              <Space><DatabaseOutlined style={{ color: dataset ? '#1677ff' : '#8c8fa3' }} /> 1. Dataset <HelpTip text={`Browse or search the curated dataset catalog (${datasets.length || '…'} datasets across GDC / cBioPortal / GEO / PDC / Integrative Hub) and pick the one to analyze.`} /></Space>
              <Space size={6} style={{ alignItems: 'center' }}>
                <Text style={{ fontSize: 12, color: '#8c8fa3', fontWeight: 600, letterSpacing: 0.5 }}>OR</Text>
                <Tooltip title="Run the analysis on your own expression matrix (private, deleted after 2 hours)">
                  <Button
                    size="small"
                    className="home-cta-analyze analysis-upload-btn"
                    onClick={() => setUploadOpen(true)}
                    style={{
                      padding: '4px 10px', borderRadius: 8, fontSize: 12,
                      background: 'linear-gradient(135deg, #f8d47a, #f2b25c)',
                      border: 'none', color: '#5d3a00', fontWeight: 700,
                      boxShadow: '0 3px 8px rgba(242,178,92,0.35)',
                      transition: 'background 0.25s ease, box-shadow 0.25s ease, filter 0.25s ease',
                    }}
                  >
                    Upload Data
                  </Button>
                </Tooltip>
              </Space>
            </Space>
          }
          style={{ height: 490, display: 'flex', flexDirection: 'column' }}
          bodyStyle={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
        >
          {loadingDs ? <Spin /> : dsError ? (
            <div style={{ textAlign: 'center', padding: '48px 16px' }}>
              <Alert type="error" showIcon message="Failed to load datasets"
                description="The dataset catalog could not be fetched. Check your connection and retry."
                style={{ marginBottom: 12, textAlign: 'left' }} />
              <Tooltip title="Retry loading the dataset catalog">
                <Button icon={<ReloadOutlined />} onClick={loadDatasets}>Retry</Button>
              </Tooltip>
            </div>
          ) : isUploadMode && uploadInfo ? (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <Space>
                  <CloudUploadOutlined style={{ color: '#1a5276', fontSize: 15 }} />
                  <Text strong style={{ fontSize: 13 }}>Your uploaded dataset</Text>
                </Space>
                <Tag color="gold" style={{ margin: 0 }}>User upload</Tag>
              </div>
              <div style={{ fontSize: 15, fontWeight: 700, color: '#1f2733', lineHeight: 1.45, wordBreak: 'break-word' }}>
                {uploadInfo.name}
              </div>
              <Space size={[8, 8]} wrap>
                <Tag color="blue">{uploadInfo.n_genes.toLocaleString()} {UPLOAD_FEATURE_LABEL[uploadInfo.omics] || 'features'}</Tag>
                <Tag color="blue">{uploadInfo.n_samples.toLocaleString()} samples</Tag>
                <Tag color="blue">{uploadInfo.clins.length} clinical features</Tag>
                {uploadInfo.has_survival && <Tag color="red">survival</Tag>}
              </Space>
              {uploadInfo.clins.length > 0 && (
                <div style={{ fontSize: 12, lineHeight: 1.9 }}>
                  <Text type="secondary">Features:</Text>{' '}
                  {uploadInfo.clins.slice(0, 12).map(c => (
                    <Tag key={c} style={{ fontSize: 11, marginInlineEnd: 4 }}>{clinDisplay(c)}</Tag>
                  ))}
                  {uploadInfo.clins.length > 12 && (
                    <Text type="secondary" style={{ fontSize: 11 }}>+{uploadInfo.clins.length - 12} more</Text>
                  )}
                </div>
              )}
              <Text type="secondary" style={{ fontSize: 12, lineHeight: 1.7 }}>
                Omics: <Text strong>{uploadInfo.omics}</Text> · bulk level · private, auto-deleted ~2h after upload
              </Text>
              <div style={{ flex: 1 }} />
              <div>
                <Button size="small" type="text" icon={<DatabaseOutlined />}
                  style={{ fontSize: 12, color: '#1a5276', padding: 0 }}
                  onClick={() => { setUploadInfo(null); setDataset(''); setGenes([]); setClins([]); }}>
                  Switch to catalog
                </Button>
              </div>
            </div>
          ) : (
            <DatasetStep datasets={datasets} value={dataset} onChange={d => {
              setDataset(d); setGenes([]); setClins([]);
              const ds = datasets.find(x => x.id === d);
              const avail = (ds?.omics || []).filter(o => OMICS_FULL[o]);
              if (avail.length) setOmics(prev => avail.includes(prev) ? prev : avail[0]);
            }} />
          )}
        </Card>
        <Card
          size="small" title={<Space><FunctionOutlined style={{ color: genes.length ? '#1677ff' : '#8c8fa3' }} /> 2. Omics & Genes <HelpTip text="Choose the omics layer (expression / methylation / CNA / mutation / proteomics) and add the genes to analyze. Single gene → direct grouping; 2+ genes → average z-score signature (median split High/Low)." /></Space>}
          style={{ height: 490, display: 'flex', flexDirection: 'column' }}
          bodyStyle={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
        >
          <OmicsStep dataset={dataset} omics={omics} onOmics={setOmics}
            genes={genes} onGenes={setGenes} available={availOmics} />
        </Card>
        <Card
          size="small" title={<Space><MedicineBoxOutlined style={{ color: clins.length ? '#1677ff' : '#8c8fa3' }} /> 3. Clinical / Metadata <HelpTip text="Select the clinical or metadata variables to test against the omics signature (up to 10). Selecting a survival endpoint (OS / DSS / PFI) adds Cox regression + Kaplan-Meier curves." /></Space>}
          style={{ height: 490, display: 'flex', flexDirection: 'column' }}
          bodyStyle={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
        >
          <ClinStep dataset={dataset} features={features} value={clins} onChange={setClins} uploadMode={isUploadMode} />
        </Card>
      </div>

      {/* User data upload modal — roomy, Gene-Not-Found-style entry from the
          Step-1 title ("or upload") so the dataset card keeps its full height */}
      <Modal
        open={uploadOpen}
        onCancel={() => setUploadOpen(false)}
        title={
          <div>
            <Space>
              <UploadOutlined style={{ color: '#1a5276' }} />
              <Text strong style={{ fontSize: 15 }}>Upload your own data</Text>
            </Space>
            <div style={{ fontSize: 12, color: '#8c8fa3', fontWeight: 400, marginTop: 2 }}>
              Run analysis on your expression matrix (CSV/TSV) plus an optional clinical table
            </div>
          </div>
        }
        width={780}
        footer={null}
        bodyStyle={{ maxHeight: '74vh', overflowY: 'auto', padding: '18px 24px 20px' }}
      >
        <UploadStep
          uploadedInfo={uploadInfo}
          onCancel={() => setUploadOpen(false)}
          onUploaded={info => {
            setUploadInfo(info);
            setDataset(info.dataset);
            setGenes([]); setClins([]);
            setOmics(info.omics);   // uploads carry the omics matrix the user provided
            setUploadOpen(false);
            message.info('Uploaded dataset selected — continue with steps 2 and 3.');
          }}
        />
      </Modal>

      <div style={{ textAlign: 'center', margin: '8px 0 24px' }}>
        <Tooltip title="View your past analyses and re-apply any of them to the wizard">
          <Button type="link" icon={<HistoryOutlined />}
            onClick={() => { setHistoryOpen(true); loadHistory(); }}
            style={{ fontSize: 13, color: '#1a5276', fontWeight: 500, marginRight: 12 }}>
            History
          </Button>
        </Tooltip>
        <Tooltip title="Submit the analysis — computed asynchronously (usually within a minute); results appear in 15 tabs below">
          <Button type="primary" size="large" icon={<PlayCircleOutlined />}
            onClick={runAnalysis} loading={jobStatus === 'queued' || jobStatus === 'running'}
            disabled={!dataset || !genes.length || !clins.length}>
            Run Analysis
          </Button>
        </Tooltip>
        {/* progress / queue feedback on its own row below the buttons
            (replaces the old inline "Analyzing…" next to the Run button) */}
        {(jobStatus === 'queued' || jobStatus === 'running') && (
          <div style={{ marginTop: 14, textAlign: 'center' }}>
            {jobStatus === 'queued' && queuePos != null && queuePos > 0 ? (
              <Text type="secondary" style={{ fontSize: 13 }}>
                <Spin size="small" /> Queued… <Text strong>#{queuePos}</Text> in line
              </Text>
            ) : (
              <div style={{ maxWidth: 480, margin: '0 auto' }}>
                <Progress
                  percent={Math.min(100, Math.round((jobDone / Math.max(jobTotal, 1)) * 100))}
                  size="small" className="analysis-progress"
                  strokeColor="#1a5276" status="active"
                />
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 4 }}>
                  {Math.min(jobDone, jobTotal)} of {jobTotal} analysis modules complete…
                </Text>
              </div>
            )}
          </div>
        )}
        {jobStatus === 'done' && (
          <Tooltip title="Clear the current results and start a fresh analysis">
            <Button style={{ marginLeft: 12 }} onClick={reset} icon={<ReloadOutlined />}>New Analysis</Button>
          </Tooltip>
        )}
        {error && <Alert type="error" showIcon message={error} style={{ marginTop: 12, maxWidth: 640, margin: '12px auto 0' }} />}
      </div>

      {/* Analysis history modal — apply re-fills the three wizard boxes */}
      <Modal
        open={historyOpen}
        onCancel={() => setHistoryOpen(false)}
        title={
          <Space>
            <HistoryOutlined style={{ color: '#1a5276' }} />
            <Text strong style={{ fontSize: 15 }}>Analysis History</Text>
          </Space>
        }
        width={680}
        footer={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Tooltip title="Delete all of your analysis history entries">
              <Button size="small" type="text" danger onClick={clearHistoryAll} disabled={historyItems.length === 0}>
                Clear All
              </Button>
            </Tooltip>
            <Button size="small" onClick={() => setHistoryOpen(false)}>
              Close
            </Button>
          </div>
        }
        bodyStyle={{ maxHeight: '60vh', overflowY: 'auto', padding: '8px 16px' }}
      >
        {historyLoading ? (
          <div style={{ textAlign: 'center', padding: '40px 0' }}>
            <Spin />
            <div style={{ marginTop: 12, color: '#8c8fa3', fontSize: 13 }}>Loading analysis history...</div>
          </div>
        ) : historyItems.length === 0 ? (
          <Empty description="No analysis history yet — run an analysis and it will appear here" />
        ) : (
          <List
            size="small"
            dataSource={historyItems}
            renderItem={(item) => (
              <List.Item
                actions={[
                  <Tooltip title="Re-fill the three wizard boxes with this analysis">
                    <Button
                      key="apply" size="small" type="primary"
                      style={{ background: '#1a5276', fontSize: 12 }}
                      onClick={() => applyHistory(item)}
                    >
                      Apply
                    </Button>
                  </Tooltip>,
                  <Tooltip title="Delete this history entry">
                    <Button
                      key="del" size="small" type="text"
                      icon={<DeleteOutlined />}
                      onClick={() => deleteHistoryEntry(item.id)}
                    />
                  </Tooltip>,
                ]}
              >
                <List.Item.Meta
                  title={
                    <Space size={6} wrap>
                      <Text strong style={{ cursor: 'pointer', fontSize: 13 }} onClick={() => applyHistory(item)}>
                        {datasetDisplay(item.dataset)}
                      </Text>
                      <Tag color="blue" style={{ fontSize: 11, margin: 0 }}>{omicsFull(item.omics)}</Tag>
                      <Tag style={{ fontSize: 11, margin: 0 }}>{item.genes.length} genes</Tag>
                      <Tag style={{ fontSize: 11, margin: 0 }}>{item.clins.length} clins</Tag>
                    </Space>
                  }
                  description={
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      {new Date(item.created_at).toLocaleString()}
                    </Text>
                  }
                />
              </List.Item>
            )}
          />
        )}
      </Modal>

      {result && (
        <Card size="small" title={
          <Space>
            <BarChartOutlined /> Results — {isUploadResult && uploadInfo ? uploadInfo.name : datasetDisplay(result.project)} · {OMICS_FULL[result.omics] || result.omics}
            <Tag>{result.genes.length === 1 ? result.genes[0] : `${result.genes.length} genes (z-score)`}</Tag>
            {result.clins.map(c => <Tag key={c} color="blue">{clinDisplay(c)}</Tag>)}
          </Space>
        }>
          <Tabs
            renderTabBar={(props) => <ResultsTabBar {...props} />}
            items={[
              {
                key: 'ocea', label: 'Bubble',
                children: (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.ocea} />
                    <ChartColorPicker scheme={tabSchemes.ocea || 'Default'} onChange={setTabScheme('ocea')} />
                    <TabInterpretation tabKey="ocea" summary={summaries.ocea} result={result} />
                    <EnrichBubbleChart result={result} scheme={tabSchemes.ocea} />
                    <Divider />
                    <Table
                      size="small" rowKey={(r) => `${r.level || 'gene'}|${r.gene}|${r.omics}|${r.clin}|${r.detail}`}
                      dataSource={[...(result?.ocea || [])].sort((a, b) => {
                        // score rows first, then by FDR within each family
                        const la = isSignatureOceaRow(a) ? 0 : 1;
                        const lb = isSignatureOceaRow(b) ? 0 : 1;
                        return la - lb || a.fdr - b.fdr;
                      })} pagination={{
                        pageSize: 10, showSizeChanger: false, showQuickJumper: false,
                        hideOnSinglePage: false, showTotal: (t) => `${t} rows`,
                      }}
                      columns={[
                        {
                          key: 'gene', title: <Tooltip title="Gene symbol / probe, or the multi-gene signature score">Gene</Tooltip>, dataIndex: 'gene', width: 190,
                          render: (v: string, r: OceaRow) => isSignatureOceaRow(r)
                            ? <Tag color="geekblue">multi-gene score</Tag>
                            : v,
                          sorter: (a: OceaRow, b: OceaRow) => a.gene.localeCompare(b.gene),
                        },
                        { title: <Tooltip title="Omics layer (expression / methylation / CNA / mutation / protein)">Omics</Tooltip>, dataIndex: 'omics', width: 110, render: (v: string) => omicsFull(v) },
                        { key: 'clin', title: <Tooltip title="Clinical variable tested against the omics group">Clinical</Tooltip>, dataIndex: 'clin', width: 180, render: (v: string) => clinDisplay(v), sorter: (a: OceaRow, b: OceaRow) => a.clin.localeCompare(b.clin) },
                        { key: 'pval', title: <Tooltip title="P-value — Fisher exact test (categorical) or Cox likelihood ratio (survival)">P</Tooltip>, dataIndex: 'pval', width: 90, render: v => <Text type={v < 0.05 ? 'danger' : undefined}>{v.toExponential(2)}</Text>, sorter: (a: OceaRow, b: OceaRow) => a.pval - b.pval },
                        { key: 'fdr', title: <Tooltip title="Benjamini-Hochberg FDR within its own test family — per-gene rows and the multi-gene score are corrected separately">FDR</Tooltip>, dataIndex: 'fdr', width: 90, render: v => <Text type={v < 0.05 ? 'danger' : undefined}>{v.toExponential(2)}</Text>, sorter: (a: OceaRow, b: OceaRow) => a.fdr - b.fdr },
                        { title: <Tooltip title="Odds ratio (Fisher) or hazard ratio (Cox) with 95% confidence interval">OR / HR</Tooltip>, dataIndex: 'or', width: 90, render: (v, r) => <Text>{v} [{r.or_ci[0]}, {r.or_ci[1]}]</Text> },
                        { title: <Tooltip title="Hover for the 2×2 contingency table (Fisher) or Cox summary">2x2 table</Tooltip>, dataIndex: 'detail', width: 240, render: (v: string) => <DetailCell detail={v} /> },
                      ]}
                    />
                  </div>
                ),
              },
              {
                key: 'network', label: 'Network',
                children: (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.network} />
                    <TabInterpretation tabKey="network" summary={summaries.network} result={result} />
                    <NetworkTab result={result} />
                  </div>
                ),
              },
              {
                key: 'diff', label: 'Boxplot',
                children: (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.diff} />
                    <ChartColorPicker scheme={tabSchemes.diff || 'Default'} onChange={setTabScheme('diff')} />
                    <TabInterpretation tabKey="diff" summary={summaries.diff} result={result} />
                    <BoxChart result={result} scheme={tabSchemes.diff} />
                  </div>
                ),
              },
              {
                key: 'profile', label: 'Profile',
                children: (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.profile} />
                    <ChartColorPicker scheme={tabSchemes.profile || 'Default'} onChange={setTabScheme('profile')} />
                    <TabInterpretation tabKey="profile" summary={summaries.profile} result={result} />
                    <ProfileChart result={result} scheme={tabSchemes.profile} />
                  </div>
                ),
              },
              {
                key: 'survival', label: 'Survival',
                children: (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.survival} />
                    <ChartColorPicker scheme={tabSchemes.survival || 'Default'} onChange={setTabScheme('survival')} />
                    <TabInterpretation tabKey="survival" summary={summaries.survival} result={result} />
                    <KmChart result={result} scheme={tabSchemes.survival} />
                  </div>
                ),
              },
              {
                key: 'forest', label: 'Forest',
                children: (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.forest} />
                    <ChartColorPicker scheme={tabSchemes.forest || 'Default'} onChange={setTabScheme('forest')} />
                    <TabInterpretation tabKey="forest" summary={summaries.forest} result={result} />
                    <ForestChart result={result} scheme={tabSchemes.forest} />
                  </div>
                ),
              },
              {
                key: 'sankey', label: 'Sankey',
                children: (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.sankey} />
                    <ChartColorPicker scheme={tabSchemes.sankey || 'Default'} onChange={setTabScheme('sankey')} />
                    <TabInterpretation tabKey="sankey" summary={summaries.sankey} result={result} />
                    <SankeyChart data={result.sankey} scheme={tabSchemes.sankey} />
                  </div>
                ),
              },
              {
                key: 'heatmap', label: 'Heatmap',
                children: (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.heatmap} />
                    <ChartColorPicker scheme={tabSchemes.heatmap || 'Default'} onChange={setTabScheme('heatmap')} />
                    <TabInterpretation tabKey="heatmap" summary={summaries.heatmap} result={result} />
                    <HeatmapChart result={result} scheme={tabSchemes.heatmap} />
                  </div>
                ),
              },
              {
                key: 'associations', label: 'Association',
                children: (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.associations} />
                    <ChartColorPicker scheme={tabSchemes.associations || 'Default'} onChange={setTabScheme('associations')} />
                    <TabInterpretation tabKey="associations" summary={summaries.associations} result={result} />
                    <AssociationsChart result={result} scheme={tabSchemes.associations} />
                  </div>
                ),
              },
              {
                key: 'roc', label: 'ROC',
                children: (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.roc} />
                    <ChartColorPicker scheme={tabSchemes.roc || 'Default'} onChange={setTabScheme('roc')} />
                    <TabInterpretation tabKey="roc" summary={summaries.roc} result={result} />
                    <RocChart curves={result.roc || []} clins={result.clins} scheme={tabSchemes.roc} />
                  </div>
                ),
              },
              {
                key: 'gsea', label: 'GSEA',
                children: (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.gsea} />
                    <ChartColorPicker scheme={tabSchemes.gsea || 'Default'} onChange={setTabScheme('gsea')} />
                    <TabInterpretation tabKey="gsea" summary={summaries.gsea} result={result} />
                    <GseaChart result={result} scheme={tabSchemes.gsea} />
                  </div>
                ),
              },
              {
                key: 'pathway', label: 'Pathview',
                children: (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.pathway} />
                    <ChartColorPicker scheme={tabSchemes.pathway || 'Default'} onChange={setTabScheme('pathway')} />
                    <TabInterpretation tabKey="pathway" summary={summaries.pathway} result={result} />
                    <PathwayChart result={result} scheme={tabSchemes.pathway} />
                  </div>
                ),
              },
              {
                key: 'spatial', label: 'Spatial',
                children: isUploadResult ? <UploadUnavailableNotice /> : (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.spatial} />
                    <ChartColorPicker scheme={tabSchemes.spatial || 'Default'} onChange={setTabScheme('spatial')} />
                    <TabInterpretation tabKey="spatial" result={result} />
                    <SpatialTab dataset={result.project} scheme={tabSchemes.spatial} genes={genes} />
                  </div>
                ),
              },
              {
                key: 'sc_rna', label: 'scRNA',
                children: isUploadResult ? <UploadUnavailableNotice /> : (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.sc_rna} />
                    <ChartColorPicker scheme={tabSchemes.sc_rna || 'Default'} onChange={setTabScheme('sc_rna')} />
                    <TabInterpretation tabKey="sc_rna" result={result} />
                    <ScRnaTab dataset={result.project} scheme={tabSchemes.sc_rna} />
                  </div>
                ),
              },
              {
                key: 'embedding', label: '3D Embedding',
                children: isUploadResult ? <UploadUnavailableNotice /> : (
                  <div style={{ position: 'relative' }}>
                    <AbbrTip defs={ABBR_DEFS.embedding} />
                    <ChartColorPicker scheme={tabSchemes.embedding || 'Default'} onChange={setTabScheme('embedding')} />
                    <TabInterpretation tabKey="embedding" summary={summaries.embedding} result={result} />
                    <EmbeddingChart result={result} scheme={tabSchemes.embedding} />
                  </div>
                ),
              },
            ]}
          />
        </Card>
      )}
    </div>
  );
};

export default AnalysisPage;
