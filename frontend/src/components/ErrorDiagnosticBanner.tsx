import { AlertTriangle, FileUp, Lightbulb, RefreshCw, Settings2, X } from 'lucide-react';
import type { ErrorDiagnostic } from '../types';

interface ErrorDiagnosticBannerProps {
  diagnostic: ErrorDiagnostic;
  onDismiss?: () => void;
  onOpenSettings?: () => void;
  onRetry?: () => void;
  onUploadLocal?: () => void;
  compact?: boolean;
}

export function ErrorDiagnosticBanner({
  diagnostic,
  onDismiss,
  onOpenSettings,
  onRetry,
  onUploadLocal,
  compact = false,
}: ErrorDiagnosticBannerProps) {
  const showSettingsBtn =
    Boolean(onOpenSettings) &&
    (diagnostic.action === 'open_settings' ||
      diagnostic.code === 'missing_api_key' ||
      diagnostic.code === 'auth_failed' ||
      diagnostic.code === 'insufficient_balance' ||
      diagnostic.code === 'pdf_empty_text');

  const showRetryBtn =
    Boolean(onRetry) && (diagnostic.action === 'retry' || diagnostic.retryable !== false);

  const showUploadBtn =
    Boolean(onUploadLocal) &&
    (diagnostic.action === 'upload_local' || diagnostic.code === 'arxiv_download_failed');

  return (
    <div
      className={`rounded-xl border border-rose-200/90 dark:border-rose-500/35 bg-rose-50/90 dark:bg-rose-950/45 text-rose-950 dark:text-rose-100 shadow-sm ${
        compact ? 'px-3.5 py-2.5' : 'px-4 py-3.5'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <div className="w-7 h-7 rounded-lg bg-rose-100 dark:bg-rose-500/20 border border-rose-200 dark:border-rose-500/30 flex items-center justify-center text-rose-600 dark:text-rose-300 shrink-0 mt-0.5">
            <AlertTriangle className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center flex-wrap gap-2">
              <h4 className="text-xs sm:text-[13px] font-semibold text-rose-950 dark:text-rose-100">
                {diagnostic.title}
              </h4>
              {diagnostic.code && (
                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-rose-100/90 dark:bg-rose-500/20 border border-rose-200/80 dark:border-rose-500/30 text-rose-700 dark:text-rose-300">
                  {diagnostic.code}
                </span>
              )}
            </div>
            <p className="text-xs text-rose-900/90 dark:text-rose-200/90 mt-1 leading-relaxed break-words">
              {diagnostic.message}
            </p>
          </div>
        </div>

        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="p-1 rounded-lg text-rose-400 hover:text-rose-800 dark:hover:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-500/20 transition-colors shrink-0"
            aria-label="关闭错误提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {(diagnostic.causes.length > 0 || diagnostic.solutions.length > 0) && (
        <div className="mt-2.5 pt-2.5 border-t border-rose-200/70 dark:border-rose-500/25 grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[11.5px]">
          {diagnostic.causes.length > 0 && (
            <div className="rounded-lg bg-white/75 dark:bg-slate-900/65 border border-rose-200/60 dark:border-rose-500/25 px-3 py-2">
              <div className="font-semibold text-rose-900 dark:text-rose-200 mb-1">可能原因</div>
              <ul className="list-disc pl-4 space-y-0.5 text-rose-900/85 dark:text-slate-300 leading-relaxed">
                {diagnostic.causes.map((c, idx) => (
                  <li key={idx}>{c}</li>
                ))}
              </ul>
            </div>
          )}

          {diagnostic.solutions.length > 0 && (
            <div className="rounded-lg bg-white/85 dark:bg-slate-900/75 border border-emerald-200/70 dark:border-emerald-500/30 px-3 py-2">
              <div className="font-semibold text-emerald-900 dark:text-emerald-300 mb-1 flex items-center gap-1">
                <Lightbulb className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>建议解决方案</span>
              </div>
              <ul className="list-disc pl-4 space-y-0.5 text-ink-800 dark:text-slate-300 leading-relaxed">
                {diagnostic.solutions.map((s, idx) => (
                  <li key={idx}>{s}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {(showSettingsBtn || showRetryBtn || showUploadBtn) && (
        <div className="mt-2.5 flex items-center flex-wrap gap-2">
          {showSettingsBtn && onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-ink-900 dark:bg-indigo-600 hover:bg-ink-700 dark:hover:bg-indigo-500 text-white text-xs font-medium transition-colors"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>打开模型设置</span>
            </button>
          )}
          {showRetryBtn && onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-xs font-medium transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>重试</span>
            </button>
          )}
          {showUploadBtn && onUploadLocal && (
            <button
              type="button"
              onClick={onUploadLocal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-rose-200 dark:border-rose-500/35 hover:bg-rose-100/70 dark:hover:bg-slate-700 text-rose-900 dark:text-rose-200 text-xs font-medium transition-colors"
            >
              <FileUp className="w-3.5 h-3.5" />
              <span>改用本地 PDF 拖入</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
