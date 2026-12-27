import { useMemo, useState } from 'react';
import { Clock, FileText, Search, Trash2, X } from 'lucide-react';
import type { PaperListItem } from '../types';
import { getDomainProfile, resolvePaperSourceDisplay } from '../lib/domainProfiles';

interface HistoryDrawerProps {
  open: boolean;
  onClose: () => void;
  papers: PaperListItem[];
  activePaperId: string | null;
  onSelectPaper: (paperId: string) => void;
  onDeletePaper: (paperId: string) => void;
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function HistoryDrawer({
  open,
  onClose,
  papers,
  activePaperId,
  onSelectPaper,
  onDeletePaper,
}: HistoryDrawerProps) {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return papers;
    return papers.filter((item) => {
      const domainLabel = getDomainProfile(item.domain).label.toLowerCase();
      return (
        (item.title || '').toLowerCase().includes(q) ||
        (item.filename || '').toLowerCase().includes(q) ||
        (item.arxiv_id || '').toLowerCase().includes(q) ||
        (item.source_id || '').toLowerCase().includes(q) ||
        domainLabel.includes(q)
      );
    });
  }, [papers, query]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex bg-ink-900/35 dark:bg-black/60 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-80 max-w-[85vw] h-full bg-paper-50 dark:bg-slate-900 border-r border-paper-200 dark:border-slate-800 shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3.5 bg-white dark:bg-slate-900 border-b border-paper-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-ink-900 dark:text-slate-100">本地论文库</h2>
            <p className="text-[11px] text-ink-500 dark:text-slate-400">
              已缓存的论文支持秒开与免重复消耗 Token
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-ink-400 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-100 dark:hover:bg-slate-800"
            aria-label="关闭历史抽屉"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search box */}
        <div className="p-2.5 bg-white/80 dark:bg-slate-900/80 border-b border-paper-200 dark:border-slate-800">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-ink-400 dark:text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索标题、文件名、DOI / arXiv、学科..."
              className="w-full rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 pl-8 pr-7 py-1.5 text-xs text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 focus:border-indigo-400 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-400 dark:text-slate-400 hover:text-ink-700 dark:hover:text-slate-200"
                aria-label="清空搜索"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {filtered.length === 0 ? (
            <div className="text-center py-12 text-xs text-ink-400 dark:text-slate-500">
              {query ? '没有匹配的论文' : '暂无历史论文记录'}
            </div>
          ) : (
            filtered.map((item) => {
              const isActive = item.id === activePaperId;
              const domainProfile = item.domain ? getDomainProfile(item.domain) : null;
              const source = resolvePaperSourceDisplay(item);
              return (
                <div
                  key={item.id}
                  onClick={() => {
                    onSelectPaper(item.id);
                    onClose();
                  }}
                  className={`group rounded-xl p-3 border cursor-pointer transition-all ${
                    isActive
                      ? 'bg-white dark:bg-slate-800 border-indigo-400 dark:border-indigo-500 shadow-sm ring-1 ring-indigo-400/20'
                      : 'bg-white/75 dark:bg-slate-800/55 border-paper-200 dark:border-slate-700/80 hover:bg-white dark:hover:bg-slate-800 hover:border-paper-300 dark:hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      <FileText
                        className={`w-4 h-4 shrink-0 mt-0.5 ${
                          isActive
                            ? 'text-indigo-600 dark:text-indigo-400'
                            : 'text-ink-400 dark:text-slate-500'
                        }`}
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-ink-900 dark:text-slate-100 line-clamp-2 leading-snug">
                          {item.title || item.filename}
                        </p>
                        <div className="flex items-center flex-wrap gap-1.5 mt-1.5 text-[10px] text-ink-500 dark:text-slate-400">
                          {domainProfile && (
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 leading-none rounded border font-medium ${domainProfile.badgeCls}`}
                            >
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{ backgroundColor: domainProfile.dotColor }}
                              />
                              {domainProfile.shortLabel}
                            </span>
                          )}
                          <span>{item.page_count} 页</span>
                          {source && (
                            <span className="font-mono px-1.5 py-0.5 leading-none rounded bg-paper-100 dark:bg-slate-700 text-ink-600 dark:text-slate-300 max-w-[130px] truncate">
                              {source.label}
                            </span>
                          )}
                          <span
                            className={`px-1.5 py-0.5 leading-none rounded-full ${
                              item.status === 'analyzed' || item.status === 'done'
                                ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : item.status === 'partial' || item.has_partial
                                  ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                                  : 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            {item.status === 'analyzed' || item.status === 'done'
                              ? '已解析'
                              : item.status === 'partial' || item.has_partial
                                ? '部分解析'
                                : '待解析'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 mt-1 text-[10px] text-ink-400 dark:text-slate-500">
                          <Clock className="w-3 h-3" />
                          <span>{formatDate(item.updated_at || item.created_at)}</span>
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeletePaper(item.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 p-1 rounded-md text-ink-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-all shrink-0"
                      title="删除论文"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
