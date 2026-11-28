import React, { useEffect } from 'react';
import { Row, Col, Typography, Divider, Card, Tag, Alert } from 'antd';
import { ApiOutlined, MedicineBoxOutlined } from '@ant-design/icons';

const { Title, Text, Paragraph } = Typography;

const preStyle: React.CSSProperties = {
  background: '#f5f5f5', padding: 12, borderRadius: 6,
  fontSize: 12, overflow: 'auto',
  fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
};

const METHOD_COLORS: Record<string, string> = {
  GET: 'green',
  POST: 'blue',
  DELETE: 'red',
  PUT: 'orange',
};

interface ParamDef {
  name: string;
  required?: boolean;
  desc: string;
}

interface EndpointProps {
  id: string;
  method: string;
  path: string;
  desc: string | React.ReactNode;
  params?: ParamDef[];
  requestExample?: string;
  responseExample?: string;
  notes?: React.ReactNode;
}

const CodeBlock: React.FC<{ title?: string; code: string }> = ({ title, code }) => (
  <div style={{ marginTop: 8 }}>
    {title && <Text strong style={{ fontSize: 13 }}>{title}</Text>}
    <pre style={preStyle}>{code}</pre>
  </div>
);

const EndpointCard: React.FC<EndpointProps> = ({ id, method, path, desc, params, requestExample, responseExample, notes }) => (
  <Card size="small" style={{ marginBottom: 16 }} id={id}>
    <Title level={5} style={{ marginBottom: 8 }}>
      <Tag color={METHOD_COLORS[method] || 'default'}>{method}</Tag>
      <Text code style={{ fontSize: 13 }}>{path}</Text>
    </Title>
    <Paragraph style={{ marginBottom: params ? 8 : 0, fontSize: 13 }}>{desc}</Paragraph>
    {params && (
      <table style={{ width: '100%', fontSize: 12.5, borderCollapse: 'collapse', marginBottom: 8 }}>
        <thead>
          <tr style={{ background: '#fafafa' }}>
            <th style={{ border: '1px solid #f0f0f0', padding: '6px 10px', textAlign: 'left', width: 220 }}>Parameter</th>
            <th style={{ border: '1px solid #f0f0f0', padding: '6px 10px', textAlign: 'left', width: 90 }}>Required</th>
            <th style={{ border: '1px solid #f0f0f0', padding: '6px 10px', textAlign: 'left' }}>Description</th>
          </tr>
        </thead>
        <tbody>
          {params.map(p => (
            <tr key={p.name}>
              <td style={{ border: '1px solid #f0f0f0', padding: '6px 10px' }}><Text code>{p.name}</Text></td>
              <td style={{ border: '1px solid #f0f0f0', padding: '6px 10px' }}>
                {p.required ? <Tag color="red" style={{ marginInlineEnd: 0 }}>required</Tag> : <Text type="secondary">optional</Text>}
              </td>
              <td style={{ border: '1px solid #f0f0f0', padding: '6px 10px' }}>{p.desc}</td>
            </tr>
          ))}
        </tbody>
      </table>
    )}
    {requestExample && <CodeBlock title="Request" code={requestExample} />}
    {responseExample && <CodeBlock title="Response" code={responseExample} />}
    {notes && <div style={{ fontSize: 12.5, color: '#595959', marginTop: 8 }}>{notes}</div>}
  </Card>
);

const sections = [
  {
    id: 'overview', title: '1 Overview',
    children: [
      { id: 'ov-basics', title: 'Basics & Conventions' },
      { id: 'ov-workflow', title: 'Job Lifecycle' },
      { id: 'ov-limits', title: 'Rate Limits & Concurrency' },
    ],
  },
  {
    id: 'analysis', title: '2 Clinical Omics Association Analysis',
    children: [
      { id: 'analysis', title: 'Workflow Overview' },
      { id: 'analysis-datasets', title: 'GET /api/analysis/datasets' },
      { id: 'analysis-text-search', title: 'GET /api/analysis/datasets/text-search' },
      { id: 'analysis-genes', title: 'GET /api/analysis/datasets/{id}/genes' },
      { id: 'analysis-clin', title: 'GET /api/analysis/datasets/{id}/clin' },
      { id: 'analysis-omics-info', title: 'GET /api/analysis/datasets/{id}/omics-info' },
      { id: 'analysis-omics-types', title: 'GET /api/analysis/omics-types' },
      { id: 'analysis-gene-annot', title: 'GET /api/analysis/gene-annot' },
      { id: 'analysis-jobs', title: 'POST /api/analysis/jobs' },
      { id: 'analysis-jobs-poll', title: 'GET /api/analysis/jobs/{id}' },
      { id: 'analysis-jobs-result', title: 'GET /api/analysis/jobs/{id}/result' },
      { id: 'analysis-extensions', title: 'Extensions: Embedding / Spatial / scRNA' },
    ],
  },
];

const ApiPage: React.FC = () => {
  useEffect(() => {
    const hash = window.location.hash.replace('#', '');
    if (hash) {
      setTimeout(() => {
        const el = document.getElementById(hash);
        if (el) {
          const top = el.getBoundingClientRect().top + window.scrollY - 80;
          window.scrollTo({ top, behavior: 'smooth' });
        }
      }, 100);
    }
  }, []);

  const scrollTo = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      const top = el.getBoundingClientRect().top + window.scrollY - 80;
      window.scrollTo({ top, behavior: 'smooth' });
    }
  };

  return (
    <div className="page-container api-page" style={{ background: '#fff', minHeight: '80vh' }}>
      <style>{`.api-page code { font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif !important; }`}</style>
      <Row>
        <Col xs={24} md={6}>
          <div style={{ position: 'sticky', top: 80, maxHeight: 'calc(100vh - 104px)', overflowY: 'auto', paddingRight: 16, paddingBottom: 16 }}>
            <Title level={5} style={{ marginBottom: 16 }}>📘 Contents</Title>
            <div style={{ fontSize: 13, lineHeight: 2 }}>
              {sections.map(s => (
                <div key={s.id}>
                  <a href={`#${s.id}`} style={{ color: '#000', fontWeight: 600, textDecoration: 'none', display: 'block', padding: '2px 0' }}
                    onClick={(e) => { e.preventDefault(); scrollTo(s.id); }}>
                    {s.title}
                  </a>
                  {s.children?.map(c => (
                    <a key={c.id} href={`#${c.id}`} style={{ color: '#555', textDecoration: 'none', display: 'block', padding: '1px 0 1px 20px', fontSize: 12 }}
                      onClick={(e) => { e.preventDefault(); scrollTo(c.id); }}>
                      {c.title}
                    </a>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </Col>
        <Col xs={24} md={18}>
          <div style={{ paddingLeft: 24, borderLeft: '1px solid #f0f2f5' }}>
            <Title level={2} style={{ marginBottom: 8 }}><ApiOutlined style={{ marginRight: 8 }} />ClinOmicsScope API Reference</Title>
            <Text type="secondary" style={{ fontSize: 14, display: 'block', marginBottom: 16 }}>
              Programmatic access to the <Text strong>analysis engine</Text>: <Text strong>640 curated cohorts</Text> across
              GDC, cBioPortal, GEO, PDC and the integrative single-cell / spatial hub, with omics &times; clinical
              association analysis. All endpoints return JSON. Public API — no API key required.
            </Text>

            <Alert
              type="warning"
              showIcon
              icon={<MedicineBoxOutlined />}
              style={{ marginBottom: 24, borderRadius: 10, border: '1px solid #f2b25c', background: '#fff7e6' }}
              message={<Text strong style={{ fontSize: 14 }}>Clinical Omics Association Analysis</Text>}
              description={
                <Text style={{ fontSize: 13 }}>
                  Pick one of 640 curated datasets, choose omics features and clinical / metadata variables, and run an
                  asynchronous analysis job (Fisher / Kruskal-Wallis / Cox / log-rank with FDR control) — see{' '}
                  <a href="#analysis" onClick={(e) => { e.preventDefault(); scrollTo('analysis'); }} style={{ color: '#d46b08', fontWeight: 600 }}>Section 2 Analysis</a>.
                </Text>
              }
            />

            {/* ── 1. Overview ── */}
            <Title level={3} id="overview" style={{ marginTop: 8 }}>1 Overview</Title>

            <Card size="small" style={{ marginBottom: 16 }} id="ov-basics">
              <Title level={5}>Basics &amp; Conventions</Title>
              <ul style={{ fontSize: 13, lineHeight: 2 }}>
                <li><Text strong>Base URL</Text>: <Text code>https://bioinforlab.org.cn/api/analysis</Text> (all paths below are relative to the host)</li>
                <li><Text strong>Template scripts</Text>:
                  <a href="/clinomicscope/analysis_python_template.py" download style={{ color: '#1677ff' }}> analysis_python_template.py</a> (Python, standard library only) ·
                  <a href="/clinomicscope/analysis_template.R" download style={{ color: '#1677ff' }}> analysis_template.R</a> (httr + jsonlite) —
                  dependency-free scripts that walk the whole workflow (catalog → inputs → submit → poll → save the result JSON).
                </li>
                <li><Text strong>No accounts</Text>: the API is open. Analysis history is keyed by a <Text code>mdscope_session</Text> cookie, shared with MetaDataScope, so a browser session keeps its own runs.</li>
                <li><Text strong>OpenAPI</Text>: <a href="/api/analysis/openapi.json" target="_blank" rel="noopener noreferrer">/api/analysis/openapi.json</a> (OpenAPI 3.0, machine-readable).</li>
                <li><Text strong>Errors</Text>: JSON <Text code>{'{"detail": "..."}'}</Text> with a matching HTTP status (404 unknown dataset / job expired, 422 unavailable embedding or unsupported omics, 429 queue full or rate limited).</li>
                <li><Text strong>Headers</Text>: every response carries <Text code>X-Process-Time</Text> in milliseconds.</li>
              </ul>
            </Card>

            <Card size="small" style={{ marginBottom: 16 }} id="ov-workflow">
              <Title level={5}>Job Lifecycle</Title>
              <ol style={{ fontSize: 13, lineHeight: 2, marginBottom: 0 }}>
                <li><Text code>POST /api/analysis/jobs</Text> → <Text code>202</Text> with a <Text code>job_id</Text> (queued; up to 4 run concurrently, then a FIFO wait queue of 100).</li>
                <li><Text code>GET /api/analysis/jobs/&#123;id&#125;</Text> → <Text code>queued</Text> · <Text code>running</Text> (with <Text code>done</Text>/<Text code>total</Text> stages) · <Text code>done</Text> · <Text code>failed</Text>.</li>
                <li><Text code>GET /api/analysis/jobs/&#123;id&#125;/result</Text> → the full result JSON (409 while running).</li>
                <li>Results live <Text strong>2 hours</Text> (<Text code>expires_at</Text>); a job is hard-capped at <Text strong>20 minutes</Text>.</li>
              </ol>
            </Card>

            <Card size="small" style={{ marginBottom: 16 }} id="ov-limits">
              <Title level={5}>Rate Limits &amp; Concurrency</Title>
              <ul style={{ fontSize: 13, lineHeight: 2, marginBottom: 0 }}>
                <li><Text code>POST /api/analysis/jobs</Text> and <Text code>POST /api/analysis/upload</Text>: <Text strong>10 requests/minute per IP</Text>; the <Text code>Retry-After</Text> header gives the wait in seconds.</li>
                <li>Heavy compute runs behind a process-wide gate (2 concurrent slots), so a burst of expensive panels degrades to waiting rather than to an overloaded box.</li>
                <li>Per-job caps: 50 genes × 10 clinical variables, 500 gene×clin pairs, 5,000 network nodes.</li>
              </ul>
            </Card>

            <Divider />

            {/* ── 2. Clinical Omics Association Analysis ── */}
            <Title level={3} id="analysis">2 Clinical Omics Association Analysis <Text type="secondary" style={{ fontSize: 14 }}>/api/analysis</Text></Title>

            <Card size="small" style={{ marginBottom: 16 }} id="analysis-overview">
              <Title level={5}>Workflow Overview</Title>
              <Paragraph style={{ fontSize: 13, marginBottom: 8 }}>
                The clinical–omics association analysis API tests how omics features associate with clinical or metadata
                variables within one of <Text strong>640 curated datasets</Text>. The workflow is a three-step, fully
                asynchronous pipeline:
              </Paragraph>
              <ol style={{ fontSize: 13, lineHeight: 2 }}>
                <li><Text strong>Pick a dataset</Text> — <Text code>GET /api/analysis/datasets</Text> lists the catalog (GDC / cBioPortal / GEO / PDC, multi-omic); <Text code>…/text-search</Text> filters it by a free-text description.</li>
                <li><Text strong>Choose inputs</Text> — <Text code>…/datasets/&#123;id&#125;/genes</Text> (prefix search, availability check), <Text code>…/datasets/&#123;id&#125;/clin</Text> (available clinical features), <Text code>…/datasets/&#123;id&#125;/omics-info</Text> (per-omics sample/feature counts).</li>
                <li><Text strong>Run &amp; fetch</Text> — <Text code>POST /api/analysis/jobs</Text> returns a <Text code>job_id</Text>; poll <Text code>GET …/jobs/&#123;id&#125;</Text> until <Text code>done</Text>, then <Text code>GET …/jobs/&#123;id&#125;/result</Text>.</li>
              </ol>
              <Paragraph style={{ fontSize: 13, marginBottom: 0 }}>
                A result contains up to <Text strong>9 analysis modules</Text>: <Text code>ocea</Text> (enrichment), <Text code>group_diff</Text> (boxplot stats), <Text code>survival</Text> (KM + Cox), <Text code>heatmap</Text>,
                <Text code>corr_clin</Text> / <Text code>corr_gene</Text> (association matrices), <Text code>profile</Text>, <Text code>forest</Text> (Cox forest plot) and <Text code>sankey</Text> (patient flow).
                Want to script it? Download the <a href="/clinomicscope/analysis_python_template.py" download style={{ color: '#1677ff' }}>analysis_python_template.py</a> (Python) or <a href="/clinomicscope/analysis_template.R" download style={{ color: '#1677ff' }}>analysis_template.R</a> (R) —
                dependency-free scripts that walk the whole workflow (catalog → inputs → submit → poll → save the result JSON).
              </Paragraph>
            </Card>

            <EndpointCard
              id="analysis-datasets"
              method="GET"
              path="/api/analysis/datasets"
              desc={<>The curated curated dataset catalog (640 datasets), hub-grouped, with the available omics layers and sample counts. Served from a process-lifetime cache.</>}
              responseExample={`{
  "total": 620,
  "datasets": [
    {
      "id": "TCGA-BRCA", "hub": "gdc", "hub_label": "GDC / TCGA",
      "source_label": "TCGA", "omics": ["CNA", "Expr", "MUT", "Meth"],
      "samples": 1214,
      "detail": { "title": "TCGA-BRCA - Breast Invasive Carcinoma [Breast] | Cancer", "..." : "..." }
    }
  ]
}`}
            />

            <EndpointCard
              id="analysis-text-search"
              method="GET"
              path="/api/analysis/datasets/text-search"
              desc={<>Free-text keyword search over the dedicated analysis catalog (its own index — not the main search API). Used by the Analysis page's dataset picker to auto-filter candidates from a natural-language description.</>}
              params={[
                { name: 'q', desc: 'Free-text query (default "")' },
                { name: 'limit', desc: 'Max results (default 50, max 100)' },
              ]}
              requestExample={`GET /api/analysis/datasets/text-search?q=triple-negative breast cancer&limit=10`}
              responseExample={`{
  "query": "triple-negative breast cancer",
  "total": 4,
  "results": [ { "id": "TCGA-BRCA", "hub": "gdc", "hub_label": "GDC / TCGA", "samples": 1214, "detail": {...} } ]
}`}
            />

            <EndpointCard
              id="analysis-genes"
              method="GET"
              path="/api/analysis/datasets/{project_id}/genes"
              desc={<>Search genes/features by prefix in the project's omics table — the "gene not found?" availability check. Methylation returns probes with their mapped gene symbols.</>}
              params={[
                { name: 'project_id', required: true, desc: 'Path — dataset id, e.g. TCGA-BRCA, brca_metabric, GSE3494' },
                { name: 'omics', desc: 'Omics layer (default "Expr") — one of the keys from GET /api/analysis/omics-types' },
                { name: 'q', desc: 'Search prefix (default "")' },
                { name: 'limit', desc: 'Max results (default 30, max 100)' },
              ]}
              requestExample={`GET /api/analysis/datasets/TCGA-BRCA/genes?omics=Expr&q=TP53&limit=10`}
              responseExample={`{ "omics": "Expr", "genes": ["TP53", "TP53AIP1", "TP53BP1"] }`}
              notes={<>400 if <Text code>omics</Text> is not a supported type. For <Text code>Meth</Text> the response is <Text code>&#123;"genes": [probes…], "items": [&#123;"probe", "gene"&#125;…]&#125;</Text>.</>}
            />

            <EndpointCard
              id="analysis-clin"
              method="GET"
              path="/api/analysis/datasets/{project_id}/clin"
              desc={<>The clinical / metadata features available for a dataset (from its field catalog), each with a feature type and top values.</>}
              params={[
                { name: 'project_id', required: true, desc: 'Path — dataset id' },
              ]}
              responseExample={`{
  "project": "TCGA-BRCA",
  "features": [
    { "feature": "pStage", "ftype": "categorical", "top_values": [["Stage I", 82], ["Stage II", 345]] },
    { "feature": "OS_Months", "ftype": "continuous", "top_values": [] }
  ]
}`}
            />

            <EndpointCard
              id="analysis-omics-info"
              method="GET"
              path="/api/analysis/datasets/{project_id}/omics-info"
              desc={<>Per-omics processing information (sample / feature counts + description) for a dataset, from the data-process catalog — used to show what each omics layer offers before choosing genes.</>}
              params={[
                { name: 'project_id', required: true, desc: 'Path — dataset id' },
              ]}
              responseExample={`{
  "Expr": { "samples": 1214, "features": 20501, "description": "HTSeq - FPKM ..." },
  "Meth": { "samples": 893, "features": 485577, "description": "Illumina Human Methylation 450 ..." }
}`}
            />

            <EndpointCard
              id="analysis-omics-types"
              method="GET"
              path="/api/analysis/omics-types"
              desc={<>Supported omics types with display labels.</>}
              responseExample={`{
  "types": [
    { "key": "Expr", "label": "Expression" },
    { "key": "Meth", "label": "Methylation" },
    { "key": "CNA", "label": "Copy-number alteration" },
    { "key": "MUT", "label": "Mutation" },
    { "key": "Prot", "label": "Proteomics" },
    { "key": "Phospho", "label": "Phosphorylation" }
  ]
}`}
            />

            <EndpointCard
              id="analysis-gene-annot"
              method="GET"
              path="/api/analysis/gene-annot"
              desc={<>Human gene lookup &amp; conversion (symbol / Entrez / alias / Ensembl / UniProt / RefSeq) backed by org.Hs.eg.db — powers the Analysis page's "Gene Not Found?" modal. Returns the canonical symbol for each hit.</>}
              params={[
                { name: 'q', desc: 'Query string (default "")' },
                { name: 'id_type', desc: 'Input identifier type: symbol (default) | entrez | alias | ensembl | uniprot | refseq' },
                { name: 'limit', desc: 'Max results (default 20, max 50)' },
              ]}
              requestExample={`GET /api/analysis/gene-annot?q=p53&id_type=alias&limit=5`}
              responseExample={`{
  "query": "p53",
  "results": [ { "symbol": "TP53", "id_type": "alias", "matches": 1, "description": "tumor protein p53" } ]
}`}
              notes={<>400 if <Text code>id_type</Text> is unknown.</>}
            />

            <EndpointCard
              id="analysis-jobs"
              method="POST"
              path="/api/analysis/jobs"
              desc={<>Submit an analysis. Returns a <Text code>job_id</Text> immediately (<Text code>202</Text>); poll until <Text code>done</Text> then fetch the result. Single gene → direct High/Low grouping; 2+ genes → average z-score signature (median split).</>}
              params={[
                { name: 'dataset', required: true, desc: 'Dataset id, e.g. TCGA-BRCA, brca_metabric, GSE3494 (from GET /api/analysis/datasets)' },
                { name: 'omics', required: true, desc: 'Omics type key (Expr / Meth / CNA / MUT / Prot / Phospho / …)' },
                { name: 'genes', required: true, desc: 'Gene symbols / probes — 1 to 100' },
                { name: 'clins', required: true, desc: 'Clinical features — 1 to 20 (from GET …/clin)' },
                { name: 'mode', desc: 'MUT-mode test: Independent (default) | Co-occurrence | Mutual-exclusion' },
              ]}
              requestExample={`POST /api/analysis/jobs
{
  "dataset": "TCGA-BRCA",
  "omics": "Expr",
  "genes": ["TP53", "ERBB2", "ESR1"],
  "clins": ["pStage", "ER_Status", "OS_Months"],
  "mode": "Independent"
}

→ 202 {
  "job_id": "9f3a…", "status": "queued",
  "poll_url": "/api/analysis/jobs/9f3a…", "position": 0
}`}
              notes={
                <>
                  <ul style={{ fontSize: 12.5, lineHeight: 2, paddingLeft: 18, marginBottom: 0 }}>
                    <li><Text strong>Limits</Text> — ≤ 50 genes, ≤ 10 clinical features, ≤ 500 gene × clinical combinations; otherwise 400.</li>
                    <li><Text strong>Queue</Text> — at most 4 jobs run concurrently; further jobs wait FIFO (≤ 100 queued, beyond that 429).</li>
                    <li><Text strong>TTL</Text> — results are kept 2 hours, then 404 on poll/fetch.</li>
                    <li>Including a survival endpoint (OS / DSS / PFI) in <Text code>clins</Text> adds Cox regression + Kaplan-Meier to the result.</li>
                  </ul>
                </>
              }
            />

            <EndpointCard
              id="analysis-jobs-poll"
              method="GET"
              path="/api/analysis/jobs/{job_id}"
              desc={<>Poll the status of an analysis job. <Text code>position</Text> is non-null while queued; <Text code>total</Text> is the enrichment row count once done.</>}
              responseExample={`GET /api/analysis/jobs/9f3a…

{
  "job_id": "9f3a…",
  "status": "done",
  "total": 27,
  "progress": 100,
  "created_at": 1785986697,
  "expires_at": 1785993897,
  "error": null,
  "position": null
}`}
              notes={<>404 if the job expired (TTL 2 h) or never existed. Poll every 2–5 s; a 1,000-pair job takes ~30 s.</>}
            />

            <EndpointCard
              id="analysis-jobs-result"
              method="GET"
              path="/api/analysis/jobs/{job_id}/result"
              desc={<>Fetch the analysis result JSON (only when <Text code>status=done</Text>): the 9 modules — <Text code>ocea</Text> (enrichment rows with Fisher/Cox stats), <Text code>group_diff</Text>, <Text code>survival</Text>, <Text code>heatmap</Text>, <Text code>corr_clin</Text>, <Text code>corr_gene</Text>, <Text code>profile</Text>, <Text code>forest</Text>, <Text code>sankey</Text>.</>}
              responseExample={`{
  "project": "TCGA-BRCA",
  "omics": "Expr",
  "genes": ["TP53", "ERBB2", "ESR1"],
  "clins": ["pStage", "ER_Status", "OS_Months"],
  "ocea": [
    { "gene": "ERBB2", "omics": "Expr", "clin": "ER_Status",
      "pval": 3.2e-09, "fdr": 2.9e-08, "or": 5.41,
      "or_ci": [3.7, 8.1], "detail": "ExprLow_in_ER-:…;N:982" }
  ],
  "group_diff": [ { "clin": "pStage", "kw_pval": 0.0012, "kw_stat": 16.3, "groups": [...] } ],
  "survival": [ { "gene": "TP53", "endpoint": "OS", "hr": 1.62, "hr_ci": [1.2, 2.2], "logrank_p": 0.0031, "high": {...}, "low": {...} } ],
  "heatmap": [...], "corr_clin": {...}, "corr_gene": {...},
  "profile": [...], "forest": [...], "sankey": {...}
}`}
              notes={<>409 if the job is not <Text code>done</Text> (or failed — then poll returns <Text code>error</Text>).</>}
            />

            <Card size="small" style={{ marginBottom: 16 }} id="analysis-extensions">
              <Title level={5}>Extensions — 3D Embedding, Spatial &amp; Single-cell</Title>
              <Paragraph style={{ fontSize: 13, marginBottom: 8 }}>
                Three interactive analysis modules complement the jobs API above. They serve data directly
                (no job queue) and apply only to datasets that actually carry the underlying omics layer:
                Expr for embedding, slide-level spatial data for <Text code>/spatial</Text>, and cell-level
                single-cell data for <Text code>/sc_rna</Text> (both latter are Integrative Hub datasets).
              </Paragraph>
              <ul style={{ fontSize: 13, lineHeight: 2 }}>
                <li><Text strong>3D Embedding</Text> — <Text code>POST /api/analysis/embedding</Text> with <Text code>project</Text>, <Text code>omics</Text> (<Text code>expr</Text> only), <Text code>method</Text> (<Text code>pca</Text> | <Text code>umap</Text>), and an optional <Text code>clin</Text> label for colouring. Computed from the top ~2,000 most variable genes (z-scored); every sample is kept (no subsampling — precomputed offline) and cached server-side per (project, omics, method), so switching the clinical colouring never recomputes. 422 when no embedding is available.</li>
                <li><Text strong>spatial/&#123;dataset&#125;</Text> — slide-level spatial transcriptomics (Integrative Hub). Endpoints: <Text code>GET …/samples</Text> (slide list + clinical metadata), <Text code>…/slide?sample=…&amp;genes=…</Text> (spot coordinates + per-gene UMI), <Text code>…/boundary?sample=…&amp;thr=0.4</Text> (tumour / boundary / normal per-spot labels), <Text code>…/lr</Text> (ligand–receptor communication scores per slide), <Text code>…/lr_heatmap</Text> (cell-type-pair L–R heatmap), <Text code>…/lr_clin?clin=…</Text> (L–R across slides vs a two-level clinical variable, Mann–Whitney U), <Text code>…/moran</Text> (spatial autocorrelation, permutation p), <Text code>…/module</Text> (per-spot module score), <Text code>…/composition</Text> (cell-type fraction × clinical correlation), and <Text code>…/pairwise</Text> (per-slide Spearman rho between two TME types).</li>
                <li><Text strong>sc_rna/&#123;dataset&#125;</Text> — cell-level single-cell data (Integrative Hub). Endpoints: <Text code>GET …/meta</Text> (meta-cell UMAP + cell types), <Text code>…/lineages</Text> (lineage counts for the sub-UMAP picker), <Text code>…/sub_umap?lineage=…</Text> (per-lineage re-clustered UMAP), <Text code>…/full_umap?lineage=…</Text> (lineage cells on the full-dataset UMAP), <Text code>…/meta_values?genes=…&amp;mode=expr|module</Text> and <Text code>…/cell_values</Text> (per-meta-cell / per-cell colour values), <Text code>…/composition?celltype=…&amp;clin=…</Text> (cell fraction vs two-level clinical, Spearman) and <Text code>…/composition_group</Text> (box + jitter by clinical group), <Text code>…/composition_stacked</Text> (per-sample composition for stacked bars), <Text code>…/meta_qc</Text> (QC metrics, n_counts / n_genes / percent_mt / percent_rb), <Text code>…/marker_heatmap</Text> (top marker genes × sample mean expression), and <Text code>…/violin?gene=…</Text> (per-cell-type expression density).</li>
              </ul>
            </Card>

            <Divider />
            <div style={{ height: 40 }} />
          </div>
        </Col>
      </Row>
    </div>
  );
};

export default ApiPage;
