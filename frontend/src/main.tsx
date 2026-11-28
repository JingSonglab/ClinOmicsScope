import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { ConfigProvider, App as AntApp } from 'antd';
import enUS from 'antd/locale/en_US';
import ErrorBoundary from './components/ErrorBoundary';
import App from './App';
import './styles/global.css';

// Same design tokens as MetaDataScope so the two sites read as one platform:
// GDC-inspired navy chrome, Inter throughout, one border radius scale.
const theme = {
  token: {
    colorPrimary: '#1a5276',
    colorLink: '#2980b9',
    colorInfo: '#1a5276',
    colorSuccess: '#27ae60',
    colorWarning: '#f39c12',
    colorError: '#e74c3c',
    colorBgLayout: '#f0f2f5',
    colorBgContainer: '#ffffff',
    colorBorder: '#e2e6ed',
    colorText: '#1a1a2e',
    colorTextSecondary: '#5a6170',
    borderRadius: 8,
    borderRadiusLG: 12,
    fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    fontSize: 14,
    controlHeight: 36,
    boxShadow: '0 1px 3px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.04)',
    boxShadowSecondary: '0 4px 12px rgba(0,0,0,0.08), 0 2px 4px rgba(0,0,0,0.04)',
  },
  components: {
    Layout: {
      headerBg: '#0d2137',
      headerHeight: 56,
      bodyBg: '#f0f2f5',
    },
    Menu: {
      darkItemBg: '#0d2137',
      darkItemColor: 'rgba(255,255,255,0.7)',
      darkItemSelectedBg: '#1a5276',
      darkItemHoverBg: 'rgba(255,255,255,0.08)',
      itemBorderRadius: 8,
    },
    Card: {
      actionsBg: '#f8f9fb',
      colorBorderSecondary: '#e2e6ed',
    },
    Table: {
      headerBg: '#f8f9fb',
      headerColor: '#5a6170',
      rowHoverBg: '#f0f7ff',
      borderColor: '#e2e6ed',
    },
    Button: {
      primaryShadow: '0 2px 6px rgba(26,82,118,0.25)',
    },
    Tag: {
      defaultBg: '#f0f2f5',
      defaultColor: '#5a6170',
    },
    Badge: {
      dotSize: 8,
    },
  },
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <ConfigProvider theme={theme} locale={enUS}>
        <AntApp>
          <BrowserRouter basename="/clinomicscope">
            <App />
          </BrowserRouter>
        </AntApp>
      </ConfigProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
