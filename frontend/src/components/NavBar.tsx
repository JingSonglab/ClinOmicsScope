import React, { useEffect, useState } from 'react';
import { Layout, Menu } from 'antd';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  BookOutlined,
  ApiOutlined,
  LineChartOutlined,
  ExportOutlined,
} from '@ant-design/icons';
import { CORPUS_SITE_PATH } from '../site';

const { Header } = Layout;

/**
 * Top navigation for the analysis site: the wizard, its guide and the API.
 * The corpus pages (recommendation, dataset/sample browsing) live on the
 * sibling MetaDataScope site and are linked out, not rebuilt here.
 */
const NavBar: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const handleScroll = () => setScrolled(window.scrollY > 10);
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  const menuItems = [
    { key: '/analysis', icon: <LineChartOutlined />, label: 'Analysis' },
    { key: '/docs', icon: <BookOutlined />, label: 'Docs' },
    { key: '/api', icon: <ApiOutlined />, label: 'API' },
  ];

  // Highlight the top-level entry for any sub-route (/docs/analysis -> /docs).
  const firstSegment = '/' + (location.pathname.split('/')[1] ?? '');
  const selectedKey = menuItems.some((m) => m.key === firstSegment) ? firstSegment : '/analysis';

  return (
    <Header
      className="navbar"
      style={{
        display: 'flex',
        alignItems: 'center',
        padding: '0 24px',
        height: 56,
        position: 'sticky',
        top: 0,
        zIndex: 100,
        background: scrolled ? 'rgba(13, 33, 55, 0.92)' : '#0d2137',
        backdropFilter: scrolled ? 'blur(12px)' : 'none',
        WebkitBackdropFilter: scrolled ? 'blur(12px)' : 'none',
        borderBottom: scrolled ? '1px solid rgba(255,255,255,0.06)' : '1px solid transparent',
        transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
      }}
    >
      <div
        className="navbar-brand"
        onClick={() => navigate('/analysis')}
        style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', marginRight: 32 }}
      >
        <svg
          width="26" height="26" viewBox="0 0 24 24" fill="none"
          stroke="rgba(255,255,255,0.85)" strokeWidth="1.8"
          strokeLinecap="round" strokeLinejoin="round"
          style={{ verticalAlign: 'middle' }}
        >
          <path d="M3 20h18" />
          <path d="M6 20V10" />
          <path d="M11 20V5" />
          <path d="M16 20v-7" />
          <path d="M21 20v-4" />
        </svg>
        <div style={{ lineHeight: 1.15 }}>
          <div style={{ color: '#fff', fontSize: 15.5, fontWeight: 700, letterSpacing: 0.2 }}>
            ClinOmicsScope
          </div>
          <div style={{ color: 'rgba(255,255,255,0.5)', fontSize: 10.5 }}>
            Omics &times; Clinical Association Analysis
          </div>
        </div>
      </div>

      <Menu
        theme="dark"
        mode="horizontal"
        selectedKeys={[selectedKey]}
        items={menuItems}
        onClick={({ key }) => navigate(key)}
        style={{ flex: 1, minWidth: 0, background: 'transparent', borderBottom: 'none' }}
      />

      <a
        href={CORPUS_SITE_PATH}
        style={{
          color: 'rgba(255,255,255,0.72)', fontSize: 13, marginLeft: 16,
          whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 6,
        }}
      >
        MetaDataScope <ExportOutlined style={{ fontSize: 11 }} />
      </a>
    </Header>
  );
};

export default NavBar;
