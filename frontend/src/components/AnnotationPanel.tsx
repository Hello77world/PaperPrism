import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  Crosshair,
  Highlighter,
  Loader2,
  Pencil,
  Plus,
  Search,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AnnotationColor,
  AnnotationKind,
  PaperAnnotation,
  PaperAnnotationCreateRequest,
  PaperAnnotationUpdateRequest,
} from '../types';

interface AnnotationPanelProps {
  annotations: PaperAnnotation[];
  loading?: boolean;
  pageCount?: number;
  activeAnnotationId: string | null;
  onSelectAnnotation: (annotation: PaperAnnotation) => void;
  onCreateAnnotation: (payload: PaperAnnotationCreateRequest) => Promise<void>;
  onUpdateAnnotation: (
    annotationId: string,
    payload: PaperAnnotationUpdateRequest
  ) => Promise<void>;
  onDeleteAnnotation: (annotationId: string) => Promise<void>;
}

const COLOR_META: Record<
  AnnotationColor,
  {
    label: string;
    dot: string;
    borderLeft: string;
    quoteBg: string;
    ring: string;
  }
> = {
  yellow: {
    label: '重点',
    dot: 'bg-amber-400',
    borderLeft: 'border-l-amber-400',
    quoteBg: 'bg-amber-50/75 dark:bg-amber-500/10 border-amber-200/80 dark:border-amber-500/30',
    ring: 'ring-amber-400/50',
  },
  green: {
    label: '启发',
    dot: 'bg-emerald-400',
    borderLeft: 'border-l-emerald-400',
    quoteBg:
      'bg-emerald-50/75 dark:bg-emerald-500/10 border-emerald-200/80 dark:border-emerald-500/30',
    ring: 'ring-emerald-400/50',
  },
  blue: {
    label: '方法',
    dot: 'bg-sky-400',
    borderLeft: 'border-l-sky-400',
    quoteBg: 'bg-sky-50/75 dark:bg-sky-500/10 border-sky-200/80 dark:border-sky-500/30',
    ring: 'ring-sky-400/50',
  },
  pink: {
    label: '疑问',
    dot: 'bg-rose-400',
    borderLeft: 'border-l-rose-400',
    quoteBg: 'bg-rose-50/75 dark:bg-rose-500/10 border-rose-200/80 dark:border-rose-500/30',
    ring: 'ring-rose-400/50',
  },
};

const COLOR_LIST: AnnotationColor[] = ['yellow', 'green', 'blue', 'pink'];

function getKindMeta(kind: AnnotationKind): { label: string; Icon: typeof Highlighter } {
  if (kind === 'highlight') {
    return { label: '划词高亮', Icon: Highlighter };
  }
  if (kind === 'bookmark') {
    return { label: '页签', Icon: Bookmark };
  }
  return { label: '笔记', Icon: StickyNote };
}

function formatAnnotationTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export const AnnotationPanel = memo(function AnnotationPanel({
  annotations,
  loading = false,
  pageCount,
  activeAnnotationId,
  onSelectAnnotation,
  onCreateAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
}: AnnotationPanelProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [colorFilter, setColorFilter] = useState<AnnotationColor | 'all'>('all');

  // Create standalone page note form state
  const [createOpen, setCreateOpen] = useState(false);
  const [newPageInput, setNewPageInput] = useState('1');
  const [newColor, setNewColor] = useState<AnnotationColor>('yellow');
  const [newNoteText, setNewNoteText] = useState('');
  const [creating, setCreating] = useState(false);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editNoteText, setEditNoteText] = useState('');
  const [editColor, setEditColor] = useState<AnnotationColor>('yellow');
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const maxPage = typeof pageCount === 'number' && pageCount > 0 ? pageCount : 9999;

  // Scroll selected annotation card into view when activated (e.g. clicked from PDF)
  useEffect(() => {
    if (!activeAnnotationId) return;
    const el = cardRefs.current.get(activeAnnotationId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [activeAnnotationId]);

  const filteredAnnotations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return annotations
      .filter((ann) => {
        if (colorFilter !== 'all' && ann.color !== colorFilter) return false;
        if (!q) return true;
        return (
          ann.quote.toLowerCase().includes(q) ||
          ann.note.toLowerCase().includes(q) ||
          `p.${ann.page}`.includes(q) ||
          `第${ann.page}页`.includes(q)
        );
      })
      .sort((a, b) => {
        if (a.page !== b.page) return a.page - b.page;
        return a.created_at.localeCompare(b.created_at);
      });
  }, [annotations, colorFilter, searchQuery]);

  const groupedByPage = useMemo(() => {
    const groups: Array<{ page: number; items: PaperAnnotation[] }> = [];
    for (const ann of filteredAnnotations) {
      const last = groups[groups.length - 1];
      if (last && last.page === ann.page) {
        last.items.push(ann);
      } else {
        groups.push({ page: ann.page, items: [ann] });
      }
    }
    return groups;
  }, [filteredAnnotations]);

  const handleSubmitCreate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const note = newNoteText.trim();
    if (!note || creating) return;
    const parsedPage = Number.parseInt(newPageInput, 10);
    const page = Number.isFinite(parsedPage)
      ? Math.min(maxPage, Math.max(1, parsedPage))
      : 1;
    setCreating(true);
    try {
      await onCreateAnnotation({
        page,
        quote: '',
        note,
        color: newColor,
        kind: 'note',
        rects: [],
      });
      setNewNoteText('');
      setCreateOpen(false);
    } catch {
      // Error toast handled by parent
    } finally {
      setCreating(false);
    }
  };

  const handleStartEdit = (ann: PaperAnnotation, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingId(ann.id);
    setEditNoteText(ann.note || '');
    setEditColor(ann.color || 'yellow');
  };

  const handleCancelEdit = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    setEditingId(null);
    setEditNoteText('');
  };

  const handleSaveEdit = async (ann: PaperAnnotation, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (savingEdit) return;
    setSavingEdit(true);
    try {
      await onUpdateAnnotation(ann.id, {
        note: editNoteText.trim(),
        color: editColor,
      });
      setEditingId(null);
    } catch {
      // Error toast handled by parent
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async (annotationId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (deletingId) return;
    setDeletingId(annotationId);
    try {
      await onDeleteAnnotation(annotationId);
      if (editingId === annotationId) {
        setEditingId(null);
      }
    } catch {
      // Error toast handled by parent
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="h-full flex flex-col bg-paper-50/70 dark:bg-slate-950 overflow-hidden">
      {/* Compact Header Controls: Search + Color Filter + New Page Note */}
      <div className="shrink-0 px-3.5 py-2.5 bg-white/95 dark:bg-slate-900/95 border-b border-paper-200 dark:border-slate-800 space-y-2">
        <div className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 text-ink-400 dark:text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索批注、摘录或页码..."
              className="w-full rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 pl-8 pr-7 py-1 text-xs text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 focus:border-indigo-400 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-400 dark:text-slate-400 hover:text-ink-700 dark:hover:text-slate-200"
                aria-label="清空搜索"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setCreateOpen((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors shrink-0 ${
              createOpen
                ? 'bg-paper-100 dark:bg-slate-800 text-ink-700 dark:text-slate-200 border border-paper-300 dark:border-slate-600'
                : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm'
            }`}
          >
            {createOpen ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            <span>{createOpen ? '收起' : '新建笔记'}</span>
          </button>
        </div>

        {/* Minimal Color Filter Bar */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setColorFilter('all')}
              className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium transition-colors ${
                colorFilter === 'all'
                  ? 'bg-ink-900 dark:bg-indigo-500 text-white'
                  : 'bg-paper-100 dark:bg-slate-800 text-ink-600 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-200'
              }`}
            >
              全部 ({annotations.length})
            </button>
            {COLOR_LIST.map((color) => {
              const active = colorFilter === color;
              const count = annotations.filter((a) => a.color === color).length;
              return (
                <button
                  key={color}
                  type="button"
                  onClick={() => setColorFilter((prev) => (prev === color ? 'all' : color))}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium border transition-colors ${
                    active
                      ? 'bg-white dark:bg-slate-800 border-indigo-400 dark:border-indigo-400 text-ink-900 dark:text-slate-100 shadow-sm'
                      : 'bg-paper-50 dark:bg-slate-800/60 border-paper-200/80 dark:border-slate-700 text-ink-600 dark:text-slate-400 hover:border-paper-300 dark:hover:border-slate-600'
                  }`}
                  title={`筛选${COLOR_META[color].label}批注`}
                >
                  <span className={`w-2 h-2 rounded-full ${COLOR_META[color].dot}`} />
                  <span>{COLOR_META[color].label}</span>
                  {count > 0 && <span className="font-mono text-[10px] opacity-75">{count}</span>}
                </button>
              );
            })}
          </div>
        </div>

        {/* Inline Standalone Page Note Composer */}
        {createOpen && (
          <form
            onSubmit={(e) => void handleSubmitCreate(e)}
            className="rounded-xl border border-indigo-200/90 dark:border-indigo-500/35 bg-indigo-50/40 dark:bg-indigo-950/25 p-2.5 space-y-2"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-700 dark:text-slate-300">
                <span>关联页码</span>
                <input
                  type="number"
                  min={1}
                  max={maxPage}
                  value={newPageInput}
                  onChange={(e) => setNewPageInput(e.target.value)}
                  className="w-16 rounded-md border border-paper-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2 py-0.5 text-xs font-mono text-ink-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
                {typeof pageCount === 'number' && pageCount > 0 && (
                  <span className="text-[10.5px] text-ink-400 dark:text-slate-500 font-mono">
                    / {pageCount}
                  </span>
                )}
              </label>

              <div className="flex items-center gap-1.5">
                {COLOR_LIST.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setNewColor(c)}
                    title={COLOR_META[c].label}
                    aria-label={COLOR_META[c].label}
                    className={`w-4 h-4 rounded-full ${COLOR_META[c].dot} transition-transform ${
                      newColor === c
                        ? 'ring-2 ring-offset-1 ring-ink-700 dark:ring-slate-200 dark:ring-offset-slate-900 scale-110'
                        : 'opacity-70 hover:opacity-100'
                    }`}
                  />
                ))}
              </div>
            </div>

            <textarea
              rows={3}
              value={newNoteText}
              onChange={(e) => setNewNoteText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void handleSubmitCreate();
                }
              }}
              autoFocus
              disabled={creating}
              placeholder="记录本页要点、个人思考或疑问…（Ctrl+Enter 快速保存）"
              className="w-full resize-none rounded-lg border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none leading-relaxed"
            />

            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setCreateOpen(false);
                  setNewNoteText('');
                }}
                disabled={creating}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-ink-600 dark:text-slate-400 hover:bg-paper-200/70 dark:hover:bg-slate-800 transition-colors"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!newNoteText.trim() || creating}
                className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium shadow-sm disabled:opacity-45 transition-colors"
              >
                {creating ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Check className="w-3 h-3" />
                )}
                <span>保存笔记</span>
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Annotation List Grouped by Page */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-4">
        {loading && annotations.length === 0 ? (
          <div className="h-full flex items-center justify-center gap-2 text-xs text-ink-400 dark:text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-500" />
            <span>正在加载论文批注与笔记...</span>
          </div>
        ) : groupedByPage.length === 0 ? (
          <div className="py-12 px-4 text-center space-y-2.5">
            <div className="mx-auto w-10 h-10 rounded-xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 flex items-center justify-center text-indigo-500 shadow-sm">
              <StickyNote className="w-5 h-5" />
            </div>
            <p className="text-xs font-medium text-ink-700 dark:text-slate-300">
              {annotations.length === 0 ? '暂无批注与阅读笔记' : '没有符合当前筛选条件的批注'}
            </p>
            <p className="text-[11px] text-ink-400 dark:text-slate-500 leading-relaxed max-w-xs mx-auto">
              {annotations.length === 0
                ? '可在左侧 PDF 划词后点击「高亮 / 记笔记」，或点击上方「新建笔记」直接记录页面心得。'
                : '试试清空搜索关键词或切换颜色筛选。'}
            </p>
          </div>
        ) : (
          groupedByPage.map((group) => (
            <div key={group.page} className="space-y-2">
              <div className="flex items-center gap-2 px-0.5">
                <span className="font-mono text-[10.5px] font-semibold text-ink-600 dark:text-slate-300 bg-paper-200/75 dark:bg-slate-800 px-2 py-0.5 rounded-md">
                  第 {group.page} 页
                </span>
                <span className="text-[10.5px] text-ink-400 dark:text-slate-500">
                  {group.items.length} 条
                </span>
                <div className="flex-1 h-px bg-paper-200/80 dark:bg-slate-800" />
              </div>

              <div className="space-y-2">
                {group.items.map((ann) => {
                  const colorStyle = COLOR_META[ann.color] ?? COLOR_META.yellow;
                  const { label: kindLabel, Icon: KindIcon } = getKindMeta(ann.kind);
                  const isActive = ann.id === activeAnnotationId;
                  const isEditing = ann.id === editingId;
                  const isDeleting = ann.id === deletingId;

                  return (
                    <div
                      key={ann.id}
                      ref={(node) => {
                        if (node) cardRefs.current.set(ann.id, node);
                        else cardRefs.current.delete(ann.id);
                      }}
                      onClick={() => {
                        if (!isEditing) {
                          onSelectAnnotation(ann);
                        }
                      }}
                      className={`group rounded-xl border border-l-[3px] ${colorStyle.borderLeft} bg-white dark:bg-slate-900 px-3 py-2.5 shadow-sm transition-all ${
                        isEditing ? '' : 'cursor-pointer'
                      } ${
                        isActive
                          ? `border-indigo-400 dark:border-indigo-500 ring-2 ${colorStyle.ring}`
                          : 'border-paper-200 dark:border-slate-800 hover:border-indigo-300/80 dark:hover:border-slate-700'
                      }`}
                    >
                      {/* Card Header */}
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${colorStyle.dot}`} />
                          <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-ink-600 dark:text-slate-300 shrink-0">
                            <KindIcon className="w-3 h-3 opacity-75" />
                            <span>{kindLabel}</span>
                          </span>
                          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-paper-100 dark:bg-slate-800 text-ink-600 dark:text-slate-400 shrink-0">
                            P.{ann.page}
                          </span>
                          {ann.updated_at && (
                            <span className="text-[10px] text-ink-400 dark:text-slate-500 truncate">
                              {formatAnnotationTime(ann.updated_at)}
                            </span>
                          )}
                        </div>

                        {!isEditing && (
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectAnnotation(ann);
                              }}
                              className="p-1 rounded-md text-ink-400 dark:text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 transition-colors"
                              title="跳转到 PDF 对应位置"
                            >
                              <Crosshair className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => handleStartEdit(ann, e)}
                              className="p-1 rounded-md text-ink-400 dark:text-slate-500 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
                              title="编辑批注"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={(e) => void handleDelete(ann.id, e)}
                              className="p-1 rounded-md text-ink-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors disabled:opacity-45"
                              title="删除批注"
                            >
                              {isDeleting ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Quoted Text Snippet */}
                      {ann.quote && (
                        <blockquote
                          className={`rounded-lg border px-2.5 py-1.5 text-[11.5px] leading-relaxed text-ink-700 dark:text-slate-300 break-words mb-1.5 ${colorStyle.quoteBg}`}
                        >
                          “{ann.quote}”
                        </blockquote>
                      )}

                      {/* Note Body or Inline Editor */}
                      {isEditing ? (
                        <div
                          className="space-y-2 pt-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10.5px] text-ink-500 dark:text-slate-400">
                              颜色：
                            </span>
                            {COLOR_LIST.map((c) => (
                              <button
                                key={c}
                                type="button"
                                onClick={() => setEditColor(c)}
                                title={COLOR_META[c].label}
                                className={`w-4 h-4 rounded-full ${COLOR_META[c].dot} transition-transform ${
                                  editColor === c
                                    ? 'ring-2 ring-offset-1 ring-ink-700 dark:ring-slate-200 dark:ring-offset-slate-900 scale-110'
                                    : 'opacity-70 hover:opacity-100'
                                }`}
                              />
                            ))}
                          </div>
                          <textarea
                            rows={3}
                            value={editNoteText}
                            onChange={(e) => setEditNoteText(e.target.value)}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                e.preventDefault();
                                void handleSaveEdit(ann);
                              } else if (e.key === 'Escape') {
                                handleCancelEdit();
                              }
                            }}
                            autoFocus
                            disabled={savingEdit}
                            placeholder="补充或修改笔记内容..."
                            className="w-full resize-none rounded-lg border border-indigo-300 dark:border-indigo-500/50 bg-paper-50/50 dark:bg-slate-800 px-2.5 py-1.5 text-xs text-ink-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-500 focus:outline-none leading-relaxed"
                          />
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={handleCancelEdit}
                              disabled={savingEdit}
                              className="px-2 py-1 rounded-md text-[11px] font-medium text-ink-600 dark:text-slate-400 hover:bg-paper-100 dark:hover:bg-slate-800"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={savingEdit}
                              onClick={(e) => void handleSaveEdit(ann, e)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium disabled:opacity-45"
                            >
                              {savingEdit ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Check className="w-3 h-3" />
                              )}
                              <span>保存</span>
                            </button>
                          </div>
                        </div>
                      ) : ann.note ? (
                        <p className="text-xs text-ink-800 dark:text-slate-200 leading-relaxed whitespace-pre-wrap break-words">
                          {ann.note}
                        </p>
                      ) : (
                        <p className="text-[11px] italic text-ink-400 dark:text-slate-500">
                          纯高亮标记（点击右侧编辑图标可补充笔记）
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
});
