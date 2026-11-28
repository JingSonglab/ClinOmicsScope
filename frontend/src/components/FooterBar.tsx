import React from 'react';
import { Row, Col, Space } from 'antd';
import { GithubOutlined, MailOutlined } from '@ant-design/icons';
import { asset, CORPUS_SITE_PATH } from '../site';

/**
 * Site footer: what this service analyses, where the cohorts come from, and the
 * links that must not dead-end (the guide PDFs and the API page).
 */
const FooterBar: React.FC = () => (
  <footer className="md-footer">
    <Row gutter={[48, 32]}>
      <Col xs={24} sm={8}>
        <h4 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <svg
            width="26" height="26" viewBox="0 0 24 24" fill="none"
            stroke="rgba(255,255,255,0.8)" strokeWidth="1.8"
            strokeLinecap="round" strokeLinejoin="round"
            style={{ verticalAlign: 'middle' }}
          >
            <path d="M3 20h18" />
            <path d="M6 20V10" />
            <path d="M11 20V5" />
            <path d="M16 20v-7" />
            <path d="M21 20v-4" />
          </svg>
          ClinOmicsScope
        </h4>
        <p style={{ fontSize: '0.82rem', lineHeight: 1.7, color: 'rgba(255,255,255,0.55)' }}>
          Omics &times; clinical association analysis. Pick one of 640 curated cohorts, choose
          genes and clinical variables, and get survival, group comparison, co-expression,
          pathway enrichment, single-cell and spatial results in one run.
        </p>
      </Col>
      <Col xs={24} sm={8}>
        <h4>Cohort Sources</h4>
        <a href="https://portal.gdc.cancer.gov/" target="_blank" rel="noopener noreferrer">GDC &mdash; Genomic Data Commons</a>
        <a href="https://www.cbioportal.org/" target="_blank" rel="noopener noreferrer">cBioPortal for Cancer Genomics</a>
        <a href="https://www.ncbi.nlm.nih.gov/geo/" target="_blank" rel="noopener noreferrer">GEO &mdash; Gene Expression Omnibus</a>
        <a href="https://pdc.cancer.gov/" target="_blank" rel="noopener noreferrer">PDC &mdash; Proteome Data Commons</a>
        <a href="https://www.ebi.ac.uk/pride/archive/" target="_blank" rel="noopener noreferrer">PRIDE &mdash; Proteomics Identifications</a>
        <a href="https://cellxgene.cziscience.com/" target="_blank" rel="noopener noreferrer">CELLxGENE</a>
        <a href="https://www.10xgenomics.com/" target="_blank" rel="noopener noreferrer">10x Genomics &mdash; Visium spatial</a>
      </Col>
      <Col xs={24} sm={8}>
        <h4>Resources</h4>
        <a href={asset('docs/analysis-user-guide.pdf')} target="_blank" rel="noopener noreferrer">Analysis Guide (PDF)</a>
        <a href={asset('docs/analysis-user-guide.zh-CN.pdf')} target="_blank" rel="noopener noreferrer">分析指南（中文 PDF）</a>
        <a href={asset('docs/upload-user-guide.pdf')} target="_blank" rel="noopener noreferrer">Upload Guide (PDF)</a>
        <a href="/clinomicscope/api">API Documentation</a>
        <a href={CORPUS_SITE_PATH}>MetaDataScope &mdash; corpus parsing &amp; matching</a>
        <Space style={{ marginTop: 16 }} size={12}>
          <a href="https://github.com/" target="_blank" rel="noopener noreferrer" style={{ display: 'inline-block', margin: 0 }}>
            <GithubOutlined style={{ fontSize: 20 }} />
          </a>
          <a href="mailto:kakaluote707@sina.com" style={{ display: 'inline-block', margin: 0 }}>
            <MailOutlined style={{ fontSize: 20 }} />
          </a>
        </Space>
      </Col>
    </Row>
    <div className="footer-bottom" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
      <Space split={<span style={{ color: 'rgba(255,255,255,0.15)' }}>|</span>} size={16} wrap>
        <span>&copy; 2026 ClinOmicsScope</span>
        <a href={`${CORPUS_SITE_PATH}/docs/about#about-license`}>License: CC BY-SA 4.0</a>
        <a href={`${CORPUS_SITE_PATH}/docs/about#about-privacy`}>Privacy Policy</a>
        <a href={`${CORPUS_SITE_PATH}/docs/about#about-disclaimer`}>Disclaimer</a>
      </Space>
      <a
        href="http://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer"
        style={{ color: 'rgba(255,255,255,0.4)', fontSize: '0.78rem', textDecoration: 'none' }}
      >
        渝ICP备2026007017号-2
      </a>
    </div>
  </footer>
);

export default FooterBar;
