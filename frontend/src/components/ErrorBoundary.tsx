import React from 'react';
import { Result, Button } from 'antd';

interface Props {
  children: React.ReactNode;
}
interface State {
  error: Error | null;
}

/**
 * Global error boundary — catches render-phase errors anywhere in the app and
 * shows a recoverable error screen instead of a silent white page.
 */
class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ErrorBoundary]', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: '48px 24px', minHeight: '60vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f5f7fa' }}>
          <Result
            status="error"
            title="Something went wrong"
            subTitle={String(this.state.error?.message || this.state.error)}
            extra={[
              <Button type="primary" key="reload" onClick={() => window.location.reload()}>
                Reload page
              </Button>,
              <Button key="home" onClick={() => { window.location.href = '/clinomicscope/'; }}>
                Back to Home
              </Button>,
            ]}
          />
        </div>
      );
    }
    return this.props.children;
  }
}

export default ErrorBoundary;
