import React from 'react';
import { Row, Col, Typography, Card, Tag, Space } from 'antd';
import { Link } from 'react-router-dom';
import { BookOutlined, ExperimentOutlined, FileTextOutlined } from '@ant-design/icons';
import { asset, CORPUS_SITE_PATH } from '../../site';

const { Title, Paragraph, Text } = Typography;

/**
 * Docs index for the analysis site. This site owns exactly one chapter — the
 * analysis guide — so the index is a hub: the guide itself, its PDF editions,
 * and links to the corpus chapters that stay on MetaDataScope.
 */
const DocsIndex: React.FC = () => (
  <div className="page-container" style={{ background: '#fff', minHeight: '80vh' }}>
    <Title level={2}>Documentation</Title>
    <Paragraph type="secondary" style={{ fontSize: 14, maxWidth: 860 }}>
      Two sites, two jobs. <Text strong>ClinOmicsScope</Text> (here) explains and runs the
      omics &times; clinical association analysis; <Text strong>MetaDataScope</Text> explains how the
      underlying corpus is parsed, standardised and searched.
    </Paragraph>

    <Row gutter={[24, 24]} style={{ marginTop: 24 }}>
      <Col xs={24} md={12}>
        <Card
          size="small"
          title={<Space><ExperimentOutlined /><span>Clinical Omics Association Analysis guide</span></Space>}
          extra={<Tag color="orange">This site</Tag>}
          style={{ height: '100%' }}
        >
          <Paragraph style={{ fontSize: 13.5 }}>
            The data behind the 640 cohorts, the statistics each panel runs, the three-step
            wizard, and how to read every result tab — core statistics, survival, mechanisms,
            pathway enrichment, single-cell and spatial.
          </Paragraph>
          <Space direction="vertical" size={4}>
            <Link to="/docs/analysis">Read the guide online →</Link>
            <a href={asset('docs/analysis-user-guide.pdf')} target="_blank" rel="noopener noreferrer">
              <FileTextOutlined /> PDF (English)
            </a>
            <a href={asset('docs/analysis-user-guide.zh-CN.pdf')} target="_blank" rel="noopener noreferrer">
              <FileTextOutlined /> PDF（简体中文）
            </a>
            <a href={asset('docs/upload-user-guide.pdf')} target="_blank" rel="noopener noreferrer">
              <FileTextOutlined /> Upload guide (PDF)
            </a>
          </Space>
        </Card>
      </Col>
      <Col xs={24} md={12}>
        <Card
          size="small"
          title={<Space><BookOutlined /><span>Corpus documentation</span></Space>}
          extra={<Tag>MetaDataScope</Tag>}
          style={{ height: '100%' }}
        >
          <Paragraph style={{ fontSize: 13.5 }}>
            The cohort metadata shown in the dataset picker is parsed and standardised by
            MetaDataScope, which also documents the field definitions and the recommendation
            engine that shares the same corpus.
          </Paragraph>
          <Space direction="vertical" size={4}>
            <a href={`${CORPUS_SITE_PATH}/docs/intro`}>Introduction & data coverage</a>
            <a href={`${CORPUS_SITE_PATH}/docs/recommendation`}>Metadata parsing & matching</a>
            <a href={`${CORPUS_SITE_PATH}/docs/datasets`}>Dataset browsing</a>
            <a href={`${CORPUS_SITE_PATH}/docs/faq`}>FAQ</a>
            <a href={`${CORPUS_SITE_PATH}/docs/about`}>About, license, privacy</a>
          </Space>
        </Card>
      </Col>
    </Row>

    <Paragraph type="secondary" style={{ fontSize: 12.5, marginTop: 24 }}>
      Every number in this guide is generated from the same index the server reads
      (167 unified metadata fields, 99 filter fields, 640 curated analysis cohorts,
      37 integrative single-cell / spatial datasets), so the text and the picker never drift.
    </Paragraph>
  </div>
);

export default DocsIndex;
