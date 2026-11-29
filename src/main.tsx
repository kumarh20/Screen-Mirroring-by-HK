import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected rendering error.',
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error captured and displayed cleanly in fallback card
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-dvh bg-[#F5F7FA] text-slate-900 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-[20px] p-6 shadow-[0_4px_24px_rgba(15,23,42,0.06)] text-center space-y-3">
            <h1 className="text-[19px] font-bold text-slate-900">Unable to load Screen Mirror</h1>
            <p className="text-[14px] text-[#64748B] leading-relaxed">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-2 min-h-[44px] px-5 rounded-xl bg-[#3B82F6] text-white text-[14px] font-semibold"
            >
              Reload Page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  );
}
