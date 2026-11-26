import React from 'react';

export interface ErrorBoundaryProps {
  scope: 'app' | 'module';
  scopeLabel?: string;
  resetKey?: string | number;
  onBackToSafeModule?: () => void;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  errorStack: string;
  componentStack: string;
  copied: boolean;
}

const INITIAL_STATE: ErrorBoundaryState = {
  hasError: false,
  errorMessage: '',
  errorStack: '',
  componentStack: '',
  copied: false
};

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = INITIAL_STATE;
  private copyTimer: number | null = null;

  componentWillUnmount(): void {
    if (this.copyTimer !== null) {
      window.clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error?.message || String(error) || '未知界面渲染异常',
      errorStack: error?.stack || ''
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    const compStack = errorInfo?.componentStack || '';
    this.setState({ componentStack: compStack });

    const source = `ErrorBoundary:${this.props.scopeLabel || this.props.scope}`;
    // eslint-disable-next-line no-console
    console.error(`[DramaCut ${source}]`, error, compStack);
    try {
      window.dramacut?.reportRendererError?.({
        source,
        message: error?.message || String(error),
        stack: error?.stack,
        componentStack: compStack
      });
    } catch {
      // ignore IPC failure while handling crash
    }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState(INITIAL_STATE);
    }
  }

  private handleRetry = (): void => {
    this.setState(INITIAL_STATE);
  };

  private handleBackToSafe = (): void => {
    this.setState(INITIAL_STATE);
    this.props.onBackToSafeModule?.();
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  private handleCopy = async (): Promise<void> => {
    const text = [
      `模块: ${this.props.scopeLabel || this.props.scope}`,
      `错误: ${this.state.errorMessage}`,
      this.state.errorStack ? `\nStack:\n${this.state.errorStack}` : '',
      this.state.componentStack ? `\nComponentStack:${this.state.componentStack}` : ''
    ]
      .filter(Boolean)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      this.setState({ copied: true });
      if (this.copyTimer !== null) window.clearTimeout(this.copyTimer);
      this.copyTimer = window.setTimeout(() => {
        this.copyTimer = null;
        this.setState({ copied: false });
      }, 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isAppScope = this.props.scope === 'app';
    const title = isAppScope
      ? '界面渲染遇到意外错误'
      : `「${this.props.scopeLabel || '当前模块'}」渲染遇到意外错误`;

    return (
      <div
        style={{
          flex: 1,
          width: isAppScope ? '100vw' : '100%',
          height: isAppScope ? '100vh' : '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          background: 'var(--window-bg)',
          color: 'var(--text-primary)',
          overflow: 'auto'
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: 560,
            background: 'var(--panel)',
            border: '1px solid var(--border)',
            borderRadius: 12,
            padding: 22,
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.16)',
            display: 'flex',
            flexDirection: 'column',
            gap: 14
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 9,
                background: 'color-mix(in srgb, var(--danger) 14%, transparent)',
                color: 'var(--danger)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 700,
                fontSize: 16,
                flexShrink: 0
              }}
            >
              !
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 700 }}>{title}</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                已阻止整窗空白并将报错记录到本地日志，项目数据不会丢失。
              </div>
            </div>
          </div>

          <div
            style={{
              padding: '10px 12px',
              borderRadius: 8,
              background: 'var(--card)',
              border: '1px solid var(--border)',
              fontSize: 12,
              color: 'var(--danger)',
              wordBreak: 'break-word',
              userSelect: 'text'
            }}
          >
            {this.state.errorMessage}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button className="dc-btn dc-btn-primary" onClick={this.handleRetry}>
              尝试恢复当前页面
            </button>
            {!isAppScope && this.props.onBackToSafeModule && (
              <button className="dc-btn" onClick={this.handleBackToSafe}>
                返回混剪台
              </button>
            )}
            <button className="dc-btn" onClick={this.handleReload}>
              重新加载窗口
            </button>
            <button className="dc-btn" onClick={() => void this.handleCopy()}>
              {this.state.copied ? '已复制错误信息' : '复制错误信息'}
            </button>
          </div>

          {(this.state.errorStack || this.state.componentStack) && (
            <details style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              <summary style={{ cursor: 'pointer', marginBottom: 6 }}>查看详细堆栈信息</summary>
              <pre
                style={{
                  margin: 0,
                  padding: 10,
                  borderRadius: 8,
                  background: 'var(--card)',
                  border: '1px solid var(--border)',
                  maxHeight: 200,
                  overflow: 'auto',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all',
                  fontSize: 10.5,
                  lineHeight: 1.45,
                  userSelect: 'text'
                }}
              >
                {[this.state.errorStack, this.state.componentStack].filter(Boolean).join('\n\n')}
              </pre>
            </details>
          )}
        </div>
      </div>
    );
  }
}
