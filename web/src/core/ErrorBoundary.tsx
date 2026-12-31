import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface ErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
  asPageHeading?: boolean;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    error: null,
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('ErrorBoundary caught an error:', error, errorInfo);
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: null });
    this.props.onReset?.();
  };

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      const title = this.props.fallbackTitle ?? 'Đã xảy ra lỗi ngoài ý muốn';
      const Heading = this.props.asPageHeading ? 'h1' : 'h2';

      return (
        <div
          className="card error-boundary-card"
          role="alert"
          data-testid="error-boundary-fallback"
        >
          <Heading className="error-boundary-title">{title}</Heading>
          <p className="error-boundary-desc">
            Giao diện gặp sự cố tạm thời. Bạn có thể bấm <strong>Thử lại</strong> hoặc tải lại toàn bộ trang.
          </p>
          {this.state.error?.message && (
            <pre className="error-boundary-detail">{this.state.error.message}</pre>
          )}
          <div className="error-boundary-actions">
            <button
              type="button"
              className="btn btn-primary"
              data-testid="error-boundary-retry"
              onClick={this.handleRetry}
            >
              Thử lại
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              data-testid="error-boundary-reload"
              onClick={this.handleReload}
            >
              Tải lại trang
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
