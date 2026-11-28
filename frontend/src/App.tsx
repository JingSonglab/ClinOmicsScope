import React, { Suspense, lazy } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Layout, FloatButton, Spin } from 'antd';
import NavBar from './components/NavBar';
import FooterBar from './components/FooterBar';

const { Content } = Layout;

// The analysis page is by far the heaviest route (charts + echarts-gl + graph
// canvas), so it is code-split: the guide and API pages open without it.
const AnalysisPage = lazy(() => import('./pages/analysis/AnalysisPage'));
const DocsAnalysis = lazy(() => import('./pages/docs/DocsAnalysis'));
const DocsIndex = lazy(() => import('./pages/docs/DocsIndex'));
const ApiPage = lazy(() => import('./pages/ApiPage'));

const RouteLoading: React.FC = () => (
  <div style={{ padding: '120px 0', textAlign: 'center' }}>
    <Spin size="large" tip="Loading…" />
  </div>
);

const App: React.FC = () => {
  const location = useLocation();

  return (
    <Layout style={{ minHeight: '100vh', background: '#f5f7fa' }}>
      <NavBar />
      <Content>
        <Suspense fallback={<RouteLoading />}>
          <Routes>
            {/* The wizard is the landing page: there is nothing else to show first. */}
            <Route path="/" element={<Navigate to="/analysis" replace />} />
            <Route path="/analysis" element={<AnalysisPage />} />
            <Route path="/docs" element={<DocsIndex />} />
            <Route path="/docs/analysis" element={<DocsAnalysis />} />
            <Route path="/api" element={<ApiPage />} />
            <Route path="*" element={<Navigate to="/analysis" replace />} />
          </Routes>
        </Suspense>
      </Content>
      <FloatButton.BackTop
        visibilityHeight={400}
        style={{ right: 24, bottom: 80 }}
      />
      <FooterBar />
    </Layout>
  );
};

export default App;
