import React from 'react';
import { Typography, Card, Space } from 'antd';
import { Link } from 'react-router-dom';
import { ExperimentOutlined, FileTextOutlined } from '@ant-design/icons';
import { asset } from '../../site';

const { Title, Paragraph, Text } = Typography;

/**
 * Docs index for the analysis site.
 *
 * This site owns exactly one chapter — the analysis guide — so the index does not
 * pretend to be a multi-chapter hub: it offers the guide once, online, with its PDF
 * editions. Corpus documentation (parsing, standardisation, dataset browsing) is
 * MetaDataScope's, reachable from the top navigation.
 */
const DocsIndex: React.FC = () => (
  <div className="page-container" style={{ background: '#fff', minHeight: '80vh' }}>
    <Title level={2}>Documentation</Title>
    <Paragraph type="secondary" style={{ fontSize: 14, maxWidth: 860, marginBottom: 28 }}>
      One guide, covering the whole page: the cohorts behind it, the statistics each panel
      runs, the three-step wizard, and how to read every result tab.
    </Paragraph>

    <Card
      title={<Space><ExperimentOutlined /><span>Clinical Omics Association Analysis</span></Space>}
      style={{ maxWidth: 860 }}
    >
      <Paragraph style={{ fontSize: 13.5, marginBottom: 16 }}>
        What the 640 curated cohorts contain, which test each of the 15 result tabs runs,
        and what to look for when reading them — core statistics, survival, mechanisms,
        pathway enrichment, single-cell and spatial.
      </Paragraph>
      <Space direction="vertical" size={8}>
        <Link to="/docs/analysis" style={{ fontSize: 13.5 }}>Read the guide online →</Link>
        <a href={asset('docs/analysis-user-guide.pdf')} target="_blank" rel="noopener noreferrer">
          <FileTextOutlined /> PDF (English, 56 pages)
        </a>
        <a href={asset('docs/analysis-user-guide.zh-CN.pdf')} target="_blank" rel="noopener noreferrer">
          <FileTextOutlined /> PDF（简体中文，52 页）
        </a>
        <a href={asset('docs/upload-user-guide.pdf')} target="_blank" rel="noopener noreferrer">
          <FileTextOutlined /> Uploading your own data (PDF)
        </a>
      </Space>
    </Card>

    <Paragraph type="secondary" style={{ fontSize: 12.5, marginTop: 28, maxWidth: 860 }}>
      Every number in the guide is generated from the same index the server reads
      (167 unified metadata fields, 640 curated analysis cohorts, 37 integrative
      single-cell / spatial datasets), so the text and the dataset picker never drift.
    </Paragraph>
  </div>
);

export default DocsIndex;
