import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Home, RotateCcw } from 'lucide-react';

export interface ErrorBoundaryProps {
  children: ReactNode;
  mode?: 'panel' | 'fullscreen';
  title?: string;
  resetKey?: string | number | null;
  onReset?: () => void;
  onGoHome?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  retryNonce: number;
}

export function formatBoundaryErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim().slice(0, 320);
  }
  if (typeof error === 'string' && error.trim()) {
    return error.trim().slice(0, 320);
  }
  return '发生未知的界面渲染异常';
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    retryNonce: 0,
  };

  public static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: formatBoundaryErrorMessage(error),
    };
  }

  public componentDidCatch(error: Error, info: ErrorInfo): void {
    const label = this.props.title || (this.props.mode === 'fullscreen' ? '应用根视图' : '工作台面板');
    console.error(`[ErrorBoundary:${label}]`, error, info.componentStack);
  }

  public componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState((prev) => ({
        hasError: false,
        errorMessage: '',
        retryNonce: prev.retryNonce + 1,
      }));
    }
  }

  private handleRetry = (): void => {
    this.setState((prev) => ({
      hasError: false,
      errorMessage: '',
      retryNonce: prev.retryNonce + 1,
    }));
    this.props.onReset?.();
  };

  private handleGoHome = (): void => {
    this.setState((prev) => ({
      hasError: false,
      errorMessage: '',
      retryNonce: prev.retryNonce + 1,
    }));
    if (this.props.onGoHome) {
      this.props.onGoHome();
      return;
    }
    if (typeof window !== 'undefined') {
      if (window.location.pathname !== '/' || window.location.search || window.location.hash) {
        window.location.assign('/');
      } else {
        window.location.reload();
      }
    }
  };

  public render(): ReactNode {
    if (!this.state.hasError) {
      return <Fragment key={this.state.retryNonce}>{this.props.children}</Fragment>;
    }

    const isFullscreen = this.props.mode === 'fullscreen';
    const panelTitle = this.props.title || (isFullscreen ? 'PaperPrism 工作台' : '当前面板');

    return (
      <div
        role="alert"
        className={
          isFullscreen
            ? 'min-h-screen w-full flex items-center justify-center p-6 bg-paper-50 dark:bg-slate-950 text-ink-900 dark:text-slate-100'
            : 'h-full w-full flex items-center justify-center p-4 bg-paper-50/85 dark:bg-slate-950/90 text-ink-900 dark:text-slate-100 overflow-auto'
        }
      >
        <div
          className={
            isFullscreen
              ? 'w-full max-w-lg rounded-2xl border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl p-7'
              : 'w-full max-w-md rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-900 shadow-sm p-5'
          }
        >
          <div className="flex items-start gap-3">
            <div
              className={
                isFullscreen
                  ? 'shrink-0 w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 flex items-center justify-center text-rose-600 dark:text-rose-400'
                  : 'shrink-0 w-8 h-8 rounded-lg bg-rose-50 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 flex items-center justify-center text-rose-600 dark:text-rose-400'
              }
            >
              <AlertTriangle className={isFullscreen ? 'w-5 h-5' : 'w-4 h-4'} />
            </div>

            <div className="min-w-0 flex-1">
              <h2
                className={
                  isFullscreen
                    ? 'text-base font-semibold text-ink-900 dark:text-slate-100'
                    : 'text-sm font-semibold text-ink-900 dark:text-slate-100'
                }
              >
                {panelTitle}渲染异常
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-ink-600 dark:text-slate-400">
                {isFullscreen
                  ? '应用界面遇到了未预期的渲染错误。您已保存的论文与解析记录不会丢失，可尝试重试或返回首页恢复。'
                  : '该面板发生意外错误，已被局部隔离，不会影响其余工作台视图或已保存数据。'}
              </p>

              {this.state.errorMessage && (
                <div className="mt-3 rounded-lg border border-paper-200/90 dark:border-slate-800 bg-paper-50 dark:bg-slate-950/70 px-3 py-2 font-mono text-[11px] leading-relaxed text-ink-600 dark:text-slate-300 break-words">
                  {this.state.errorMessage}
                </div>
              )}

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={this.handleRetry}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 text-white shadow-sm transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>重试</span>
                </button>
                <button
                  type="button"
                  onClick={this.handleGoHome}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-700 dark:text-slate-200 transition-colors"
                >
                  <Home className="w-3.5 h-3.5" />
                  <span>返回首页</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
