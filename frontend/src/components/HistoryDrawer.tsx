import { useMemo, useRef, useState } from 'react';
import { Clock, FileText, FileUp, Folder, Loader2, Play, Search, Square, Trash2, X } from 'lucide-react';
import type { PaperAnalysisTaskState, PaperFolder, PaperListItem } from '../types';
import { getDomainProfile, resolvePaperSourceDisplay } from '../lib/domainProfiles';
import { formatElapsedTime } from './TopBar';

interface HistoryDrawerProps {
  open: boolean;
  onClose: () => void;
  papers: PaperListItem[];
  folders?: PaperFolder[];
  activePaperId: string | null;
  analysisTasksByPaperId?: Record<string, PaperAnalysisTaskState>;
  onSelectPaper: (paperId: string) => void;
  onDeletePaper: (paperId: string) => void;
  onStartAnalysis?: (paperId: string) => void;
  onStopAnalysis?: (paperId: string) => void;
  onUploadFiles?: (files: File[]) => void;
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
  folders = [],
  activePaperId,
  analysisTasksByPaperId,
  onSelectPaper,
  onDeletePaper,
  onStartAnalysis,
  onStopAnalysis,
  onUploadFiles,
}: HistoryDrawerProps) {
  const [query, setQuery] = useState('');
  const [folderFilter, setFolderFilter] = useState<'all' | 'unfiled' | string>('all');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const runningCount = useMemo(() => {
    let count = 0;
    const seen = new Set<string>();
    if (analysisTasksByPaperId) {
      for (const [id, task] of Object.entries(analysisTasksByPaperId)) {
        if (task?.running) {
          count += 1;
          seen.add(id);
        }
      }
    }
    for (const p of papers) {
      if (!seen.has(p.id) && p.active_stage) {
        count += 1;
      }
    }
    return count;
  }, [analysisTasksByPaperId, papers]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = papers.filter((item) => {
      if (folderFilter === 'unfiled') {
        if (item.folder_id) return false;
      } else if (folderFilter !== 'all') {
        if (item.folder_id !== folderFilter) return false;
      }
      if (!q) return true;
      const domainLabel = getDomainProfile(item.domain).label.toLowerCase();
      return (
        (item.title || '').toLowerCase().includes(q) ||
        (item.filename || '').toLowerCase().includes(q) ||
        (item.arxiv_id || '').toLowerCase().includes(q) ||
        (item.source_id || '').toLowerCase().includes(q) ||
        domainLabel.includes(q)
      );
    });
    // Float actively analyzing papers to the top for instant multi-paper visibility
    return [...list].sort((a, b) => {
      const aRun = Boolean(analysisTasksByPaperId?.[a.id]?.running || a.active_stage) ? 1 : 0;
      const bRun = Boolean(analysisTasksByPaperId?.[b.id]?.running || b.active_stage) ? 1 : 0;
      return bRun - aRun;
    });
  }, [papers, query, folderFilter, analysisTasksByPaperId]);

  const unfiledCount = useMemo(
    () => papers.filter((p) => !p.folder_id).length,
    [papers]
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex bg-ink-900/35 dark:bg-black/60 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-80 sm:w-[340px] max-w-[88vw] h-full bg-paper-50 dark:bg-slate-900 border-r border-paper-200 dark:border-slate-800 shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3.5 bg-white dark:bg-slate-900 border-b border-paper-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-ink-900 dark:text-slate-100">本地论文库</h2>
              {runningCount > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-500/20 border border-indigo-200/80 dark:border-indigo-500/40 text-[10.5px] font-semibold text-indigo-700 dark:text-indigo-200 shrink-0">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>{runningCount} 篇解析中</span>
                </span>
              )}
            </div>
            <p className="text-[11px] text-ink-500 dark:text-slate-400 mt-0.5">
              切换论文不会中断后台解析，支持多篇并发
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-ink-400 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-100 dark:hover:bg-slate-800 shrink-0"
            aria-label="关闭历史抽屉"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search box + Quick multi-PDF upload */}
        <div className="p-2.5 bg-white/80 dark:bg-slate-900/80 border-b border-paper-200 dark:border-slate-800 space-y-2">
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

          {folders.length > 0 && (
            <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
              <button
                type="button"
                onClick={() => setFolderFilter('all')}
                className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  folderFilter === 'all'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-paper-100 dark:bg-slate-800 text-ink-600 dark:text-slate-300 hover:bg-paper-200 dark:hover:bg-slate-700'
                }`}
              >
                全部 ({papers.length})
              </button>
              <button
                type="button"
                onClick={() => setFolderFilter('unfiled')}
                className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  folderFilter === 'unfiled'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-paper-100 dark:bg-slate-800 text-ink-600 dark:text-slate-300 hover:bg-paper-200 dark:hover:bg-slate-700'
                }`}
              >
                未分类 ({unfiledCount})
              </button>
              {folders.map((folder) => {
                const active = folderFilter === folder.id;
                const count = papers.filter((p) => p.folder_id === folder.id).length;
                return (
                  <button
                    key={folder.id}
                    type="button"
                    onClick={() => setFolderFilter(active ? 'all' : folder.id)}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                      active
                        ? 'bg-indigo-600 text-white'
                        : 'bg-paper-100 dark:bg-slate-800 text-ink-600 dark:text-slate-300 hover:bg-paper-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    <Folder className="w-2.5 h-2.5 shrink-0" />
                    <span className="max-w-[96px] truncate">{folder.name}</span>
                    <span className="font-mono text-[9.5px] opacity-80">{count}</span>
                  </button>
                );
              })}
            </div>
          )}

          {onUploadFiles && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="application/pdf,.pdf"
                className="hidden"
                onChange={(e) => {
                  const list = e.target.files ? Array.from(e.target.files) : [];
                  if (list.length > 0) {
                    onUploadFiles(list);
                    onClose();
                  }
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-dashed border-indigo-300 dark:border-indigo-500/45 bg-indigo-50/50 dark:bg-indigo-500/10 hover:bg-indigo-50 dark:hover:bg-indigo-500/20 text-[11.5px] font-medium text-indigo-700 dark:text-indigo-200 transition-colors"
              >
                <FileUp className="w-3.5 h-3.5" />
                <span>导入新 PDF 并并发解析（支持多选）</span>
              </button>
            </>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {filtered.length === 0 ? (
            <div className="text-center py-12 text-xs text-ink-400 dark:text-slate-500">
              {query ? '没有匹配的论文' : '暂无历史论文记录'}
            </div>
          ) : (
            filtered.map((item) => {
              const isActive = item.id === activePaperId;
              const task = analysisTasksByPaperId?.[item.id];
              const isRunning = Boolean(task?.running || item.active_stage);
              const progressVal =
                typeof task?.progress === 'number'
                  ? Math.round(task.progress)
                  : typeof item.active_progress === 'number'
                    ? Math.round(item.active_progress)
                    : undefined;
              const stageMsg = task?.message || item.active_message || '';
              const isAnalyzed = item.status === 'analyzed' || item.status === 'done';
              const isPartial = item.status === 'partial' || Boolean(item.has_partial);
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
                    isRunning
                      ? isActive
                        ? 'bg-indigo-50/70 dark:bg-indigo-950/45 border-indigo-400 dark:border-indigo-500 shadow-sm ring-1 ring-indigo-400/25'
                        : 'bg-indigo-50/45 dark:bg-indigo-950/25 border-indigo-200 dark:border-indigo-500/40 hover:border-indigo-400'
                      : isActive
                        ? 'bg-white dark:bg-slate-800 border-indigo-400 dark:border-indigo-500 shadow-sm ring-1 ring-indigo-400/20'
                        : 'bg-white/75 dark:bg-slate-800/55 border-paper-200 dark:border-slate-700/80 hover:bg-white dark:hover:bg-slate-800 hover:border-paper-300 dark:hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      {isRunning ? (
                        <Loader2 className="w-4 h-4 shrink-0 mt-0.5 text-indigo-600 dark:text-indigo-400 animate-spin" />
                      ) : (
                        <FileText
                          className={`w-4 h-4 shrink-0 mt-0.5 ${
                            isActive
                              ? 'text-indigo-600 dark:text-indigo-400'
                              : 'text-ink-400 dark:text-slate-500'
                          }`}
                        />
                      )}
                      <div className="min-w-0 flex-1">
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
                          {isRunning ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 leading-none rounded-full bg-indigo-100 dark:bg-indigo-500/25 text-indigo-700 dark:text-indigo-200 font-semibold">
                              <span>解析中</span>
                              {typeof progressVal === 'number' && (
                                <span className="font-mono">{progressVal}%</span>
                              )}
                            </span>
                          ) : (
                            <span
                              className={`px-1.5 py-0.5 leading-none rounded-full ${
                                isAnalyzed
                                  ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                  : isPartial
                                    ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                                    : 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300'
                              }`}
                            >
                              {isAnalyzed ? '已解析' : isPartial ? '部分解析' : '待解析'}
                            </span>
                          )}
                        </div>

                        {isRunning && (
                          <div className="mt-2 space-y-1">
                            <div className="h-1 w-full rounded-full bg-indigo-100 dark:bg-indigo-900/70 overflow-hidden">
                              <div
                                className="h-full bg-indigo-600 dark:bg-indigo-400 transition-all duration-300"
                                style={{
                                  width: `${Math.min(100, Math.max(8, progressVal ?? 15))}%`,
                                }}
                              />
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[10px] text-indigo-700/85 dark:text-indigo-300/90">
                              <span className="truncate">{stageMsg || '正在后台解析...'}</span>
                              {typeof task?.elapsedSec === 'number' && (
                                <span className="font-mono shrink-0">
                                  {formatElapsedTime(task.elapsedSec)}
                                </span>
                              )}
                            </div>
                          </div>
                        )}

                        {!isRunning && (
                          <div className="flex items-center gap-1 mt-1 text-[10px] text-ink-400 dark:text-slate-500">
                            <Clock className="w-3 h-3" />
                            <span>{formatDate(item.updated_at || item.created_at)}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-col items-end gap-1 shrink-0">
                      {isRunning && onStopAnalysis ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onStopAnalysis(item.id);
                          }}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-rose-50 dark:bg-rose-500/20 hover:bg-rose-100 dark:hover:bg-rose-500/30 border border-rose-200 dark:border-rose-500/40 text-[10px] font-semibold text-rose-700 dark:text-rose-200 transition-colors"
                          title="仅停止此论文的解析（不影响其他论文）"
                        >
                          <Square className="w-2.5 h-2.5 fill-current" />
                          <span>停止</span>
                        </button>
                      ) : !isAnalyzed && onStartAnalysis ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onStartAnalysis(item.id);
                          }}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-500/20 hover:bg-indigo-100 dark:hover:bg-indigo-500/30 border border-indigo-200 dark:border-indigo-500/40 text-[10px] font-semibold text-indigo-700 dark:text-indigo-200 transition-colors"
                          title={isPartial ? '后台续传解析此论文' : '后台启动并发解析此论文'}
                        >
                          <Play className="w-2.5 h-2.5 fill-current" />
                          <span>{isPartial ? '续传' : '解析'}</span>
                        </button>
                      ) : null}

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeletePaper(item.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-1 rounded-md text-ink-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-all"
                        title="删除论文"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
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
