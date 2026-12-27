import { useEffect } from 'react';
import { AlertTriangle, FileText, Loader2, Trash2, X } from 'lucide-react';
import type { PaperListItem } from '../types';
import { getDomainProfile, resolvePaperSourceDisplay } from '../lib/domainProfiles';

interface DeletePaperModalProps {
  paper: PaperListItem | null;
  isActivePaper?: boolean;
  deleting: boolean;
  errorMessage?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

function getStatusText(item: PaperListItem): string {
  if (item.status === 'analyzed' || item.status === 'done') return '已解析';
  if (item.status === 'partial' || item.has_partial) return '部分解析';
  return '待解析';
}

export function DeletePaperModal({
  paper,
  isActivePaper = false,
  deleting,
  errorMessage,
  onCancel,
  onConfirm,
}: DeletePaperModalProps) {
  useEffect(() => {
    if (!paper) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleting) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paper, deleting, onCancel]);

  if (!paper) return null;

  const displayTitle = paper.title || paper.filename;
  const domainProfile = paper.domain ? getDomainProfile(paper.domain) : null;
  const source = resolvePaperSourceDisplay(paper);
  const subtitle = source?.label || (paper.title && paper.filename ? paper.filename : '');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/45 dark:bg-black/70 backdrop-blur-[2px] p-4"
      onClick={() => {
        if (!deleting) onCancel();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-paper-modal-title"
    >
      <div
        className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 pt-5 pb-3 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/35 flex items-center justify-center text-rose-600 dark:text-rose-400 shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3
                id="delete-paper-modal-title"
                className="text-sm font-semibold text-ink-900 dark:text-slate-100"
              >
                确认删除这篇论文？
              </h3>
              <p className="text-xs text-ink-500 dark:text-slate-400 mt-1 leading-relaxed">
                删除后不可恢复，该论文的
                <span className="font-medium text-ink-700 dark:text-slate-200">
                  全部解析结果（方法图谱、创新核验、术语表）与所有追问对话历史
                </span>
                将被永久清除。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={deleting}
            className="p-1 rounded-lg text-ink-400 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
            aria-label="关闭确认弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Target Paper Summary Card */}
        <div className="px-5 pb-4 space-y-3">
          <div className="rounded-xl bg-paper-50 dark:bg-slate-800/80 border border-paper-200 dark:border-slate-700 px-3.5 py-3 space-y-2">
            <div className="flex items-start gap-2.5 min-w-0">
              <FileText className="w-4 h-4 text-ink-400 dark:text-slate-400 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                <p
                  className="text-xs font-semibold text-ink-900 dark:text-slate-100 leading-snug line-clamp-2 break-words"
                  title={displayTitle}
                >
                  {displayTitle}
                </p>
                {subtitle && (
                  <p
                    className="text-[11px] font-mono text-ink-400 dark:text-slate-500 truncate mt-0.5"
                    title={subtitle}
                  >
                    {subtitle}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center flex-wrap gap-1.5 pt-1 border-t border-paper-200/70 dark:border-slate-700/80 text-[10.5px]">
              {domainProfile && (
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-medium ${domainProfile.badgeCls}`}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: domainProfile.dotColor }}
                  />
                  {domainProfile.shortLabel}
                </span>
              )}
              <span className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 text-ink-600 dark:text-slate-300">
                {getStatusText(paper)}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 font-mono text-ink-500 dark:text-slate-400">
                {paper.page_count} 页
              </span>
              {isActivePaper && (
                <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-500/15 border border-amber-200/80 dark:border-amber-500/35 text-amber-800 dark:text-amber-300 font-medium">
                  当前打开中 · 删除后将返回首页
                </span>
              )}
            </div>
          </div>

          {errorMessage && (
            <div className="rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 px-3 py-2 text-xs text-rose-700 dark:text-rose-200 leading-relaxed">
              删除失败：{errorMessage}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 bg-paper-50/80 dark:bg-slate-900/90 border-t border-paper-200 dark:border-slate-800 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={deleting}
            autoFocus
            className="px-3.5 py-1.5 rounded-xl text-xs font-medium border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-700 dark:text-slate-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={deleting}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-700 dark:bg-rose-600 dark:hover:bg-rose-500 text-white shadow-sm disabled:opacity-60 disabled:cursor-not-allowed transition-colors"
          >
            {deleting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>正在删除...</span>
              </>
            ) : (
              <>
                <Trash2 className="w-3.5 h-3.5" />
                <span>确认删除</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
