import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

interface ErrorBoundaryProps {
  children: React.ReactNode;
  title?: string;
  body?: string;
  reloadLabel?: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error.message || 'Unexpected error.' };
  }

  componentDidCatch(error: Error) {
    console.error('FADY CHESS AI MAX ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-[#F5F7F9] dark:bg-[#0F1419] text-[#141B22] dark:text-[#E8EEF4]">
          <div className="max-w-md w-full bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-6 text-center">
            <h1 className="text-lg font-semibold mb-2">
              {this.props.title || 'Something went wrong'}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mb-3">
              {this.props.body || 'An unexpected interface error occurred. You can reload safely.'}
            </p>
            {this.state.message && (
              <p className="font-mono text-xs text-red-600 dark:text-red-400 mb-4 break-words">
                {this.state.message}
              </p>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-lg text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
            >
              {this.props.reloadLabel || 'Reload Application'}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
