import React, { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Row, Col, Typography, Divider } from 'antd';

const { Title, Text } = Typography;

/** Doc section definitions — left sidebar TOC data source. */
export interface DocSection {
  id: string;
  path: string;
  title: string;
  /** Sub-anchors of the current section (in-page scrolling) */
  subs?: { id: string; title: string }[];
}

/**
 * The analysis guide is the only chapter this site owns. The corpus-side
 * chapters (introduction, parsing & matching, dataset browsing, FAQ, about)
 * stay on MetaDataScope and are linked from the docs index.
 */
export const DOC_SECTIONS: DocSection[] = [
  {
    id: 'analysis',
    path: '/docs/analysis',
    title: 'Clinical Omics Association Analysis',
    subs: [
      { id: 'an-overview', title: 'Overview & Data Sources' },
      { id: 'an-datasets', title: 'Datasets & Data Processing' },
      { id: 'an-logic', title: 'Core Logic' },
      { id: 'an-stats', title: 'Statistical Methods' },
      { id: 'an-variables', title: 'Clinical Variables & Scores' },
      { id: 'an-workflow', title: 'Three-Step Wizard' },
      { id: 'an-results', title: 'Understanding Results' },
      { id: 'an-res-core', title: 'Results · Core Statistics' },
      { id: 'an-res-survival', title: 'Results · Survival & Prognosis' },
      { id: 'an-res-mech', title: 'Results · Mechanisms & Interactions' },
      { id: 'an-res-pathway', title: 'Results · Pathway Enrichment' },
      { id: 'an-res-sc', title: 'Results · Single-Cell & Spatial' },
      { id: 'an-res-struct', title: 'Results · Structure & Flow' },
      { id: 'an-limits', title: 'Limits & Notes' },
    ],
  },
];

const scrollToAnchor = (id: string) => {
  const el = document.getElementById(id);
  if (el) {
    const top = el.getBoundingClientRect().top + window.scrollY - 80;
    window.scrollTo({ top, behavior: 'smooth' });
  }
};

interface DocLayoutProps {
  /** Current section id (matches DOC_SECTIONS) */
  sectionId: string;
  /** Section title (big heading on the right) */
  title: string;
  /** Section subtitle description */
  subtitle?: string;
  children: React.ReactNode;
}

/**
 * Guide layout: sticky left TOC (sub-anchor scrolling for the current section),
 * content on the right. Does not open new tabs.
 */
const DocLayout: React.FC<DocLayoutProps> = ({ sectionId, title, subtitle, children }) => {
  const location = useLocation();
  const navigate = useNavigate();

  const current = DOC_SECTIONS.find((s) => s.id === sectionId);

  // Scroll to the sub-anchor on page load / hash change
  useEffect(() => {
    const hash = window.location.hash.replace('#', '');
    if (hash) {
      setTimeout(() => scrollToAnchor(hash), 100);
    } else {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [location.pathname, location.hash]);

  return (
    <div className="page-container" style={{ background: '#fff', minHeight: '80vh' }}>
      <Row>
        <Col xs={24} md={6}>
          <div style={{ position: 'sticky', top: 80, maxHeight: 'calc(100vh - 104px)', overflowY: 'auto', paddingRight: 16, paddingBottom: 16 }}>
            <Title level={5} style={{ marginBottom: 16 }}>📖 Contents</Title>
            <div style={{ fontSize: 13, lineHeight: 2 }}>
              <a
                href={`#${DOC_SECTIONS[0].path}`}
                onClick={(e) => { e.preventDefault(); navigate(DOC_SECTIONS[0].path); }}
                style={{ color: '#1677ff', fontWeight: 700, textDecoration: 'none', display: 'block', padding: '2px 0' }}
              >
                {DOC_SECTIONS[0].title}
              </a>
              {current?.subs?.map((c) => (
                <a
                  key={c.id}
                  href={`#${c.id}`}
                  onClick={(e) => { e.preventDefault(); scrollToAnchor(c.id); }}
                  style={{ color: '#555', textDecoration: 'none', display: 'block', padding: '1px 0 1px 20px', fontSize: 12 }}
                >
                  {c.title}
                </a>
              ))}
            </div>
            <Divider style={{ margin: '12px 0' }} />
            <a
              href="/docs"
              onClick={(e) => { e.preventDefault(); navigate('/docs'); }}
              style={{ color: '#8c8fa3', textDecoration: 'none', fontSize: 12.5, display: 'block' }}
            >
              ← Back to Docs Index
            </a>
          </div>
        </Col>
        <Col xs={24} md={18}>
          <div style={{ paddingLeft: 24, borderLeft: '1px solid #f0f2f5' }}>
            <Title level={2} style={{ marginBottom: 8 }}>{title.replace(/^\d+ /, '')}</Title>
            {subtitle && (
              <Text type="secondary" style={{ fontSize: 14, display: 'block', marginBottom: 24 }}>
                {subtitle}
              </Text>
            )}
            {children}
            <Divider />
            <div style={{ paddingBottom: 24 }} />
          </div>
        </Col>
      </Row>
    </div>
  );
};

export default DocLayout;
