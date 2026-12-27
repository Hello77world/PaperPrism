import { useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Crosshair,
  Loader2,
  PlusCircle,
  Search,
  Send,
  Sigma,
  Sparkles,
  Undo2,
  Wand2,
  X,
} from 'lucide-react';
import type { GlossaryTerm, RevisionMode } from '../types';
import { normalizeErrorDiagnostic } from '../lib/api';
import { getDomainProfile } from '../lib/domainProfiles';
import { MathFormula, MathText } from './MathText';

interface TermDrawerProps {
  open: boolean;
  width: number;
  onClose: () => void;
  items: GlossaryTerm[];
  domain?: string | null;
  activeHighlightKey: string | null;
  onLocateTerm: (term: GlossaryTerm) => void;
  onClearHighlight: () => void;
  isStreaming: boolean;
  canRevise?: boolean;
  canUndo?: boolean;
  undoing?: boolean;
  onQuickSupplementTerms?: (
    termsToAdd?: string[]
  ) => Promise<{ change_summary?: string; addedCount?: number }>;
  onOpenRevision?: (mode?: RevisionMode) => void;
  onUndoRevision?: () => Promise<void>;
  onOpenSettings?: () => void;
}

export function TermDrawer({
  open,
  width,
  onClose,
  items,
  domain,
  activeHighlightKey,
  onLocateTerm,
  onClearHighlight,
  isStreaming,
  canRevise = false,
  canUndo = false,
  undoing = false,
  onQuickSupplementTerms,
  onOpenRevision,
  onUndoRevision,
  onOpenSettings,
}: TermDrawerProps) {
  const profile = getDomainProfile(domain);
  const [activeTab, setActiveTab] = useState<'paper_term' | 'symbol'>('paper_term');
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickTermsInput, setQuickTermsInput] = useState('');
  const [supplementing, setSupplementing] = useState(false);
  const [drawerNotice, setDrawerNotice] = useState<{
    type: 'ok' | 'err';
    text: string;
    needSettings?: boolean;
  } | null>(null);

  const termCount = useMemo(
    () => items.filter((i) => i.kind === 'paper_term').length,
    [items]
  );
  const symbolCount = useMemo(
    () => items.filter((i) => i.kind === 'symbol').length,
    [items]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (item.kind !== activeTab) return false;
      if (!q) return true;
      return (
        item.term.toLowerCase().includes(q) ||
        item.plain_meaning.toLowerCase().includes(q) ||
        item.context_meaning.toLowerCase().includes(q)
      );
    });
  }, [items, activeTab, query]);

  if (!open) return null;

  const handleClickItem = (item: GlossaryTerm) => {
    const termKey = `term:${item.id}`;
    if (expandedId === item.id) {
      setExpandedId(null);
      if (activeHighlightKey === termKey) {
        onClearHighlight();
      }
      return;
    }
    setExpandedId(item.id);
    if (activeHighlightKey !== termKey) {
      onLocateTerm(item);
    }
  };

  const handleQuickSupplement = async (termsToAdd?: string[]) => {
    if (!onQuickSupplementTerms || supplementing || undoing) return;
    setSupplementing(true);
    setDrawerNotice(null);
    try {
      const res = await onQuickSupplementTerms(termsToAdd);
      if (termsToAdd && termsToAdd.length > 0) {
        setQuickTermsInput('');
        setQuickAddOpen(false);
      }
      const summaryText =
        res.change_summary?.trim() ||
        (typeof res.addedCount === 'number' && res.addedCount > 0
          ? `已成功补漏 ${res.addedCount} 个术语/符号`
          : '术语表补漏完成');
      setDrawerNotice({ type: 'ok', text: summaryText });
    } catch (err) {
      const diag = normalizeErrorDiagnostic(err, { defaultTitle: 'AI 术语补漏失败' });
      setDrawerNotice({
        type: 'err',
        text: diag.message || diag.title,
        needSettings: diag.action === 'open_settings' || diag.code === 'missing_api_key',
      });
    } finally {
      setSupplementing(false);
    }
  };

  const handleSubmitQuickAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = quickTermsInput
      .split(/[,，、;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parsed.length === 0) return;
    void handleQuickSupplement(parsed);
  };

  return (
    <aside
      style={{ width: `${width}px` }}
      className="shrink-0 h-full bg-white dark:bg-slate-900 border-l border-paper-200 dark:border-slate-800 flex flex-col overflow-hidden z-10"
    >
      {/* Drawer Header */}
      <div className="px-3.5 py-2.5 border-b border-paper-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-paper-50/80 dark:bg-slate-900">
        <div className="flex items-center gap-1.5 min-w-0">
          <BookOpen className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
          <h3 className="text-xs font-semibold text-ink-900 dark:text-slate-100 truncate">
            {profile.glossary.drawerTitle}
          </h3>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {canRevise && !isStreaming && onOpenRevision && (
            <button
              type="button"
              onClick={() => onOpenRevision('revise')}
              disabled={supplementing || undoing}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-indigo-300 dark:hover:border-indigo-500/60 hover:text-indigo-700 dark:hover:text-indigo-300 text-[10.5px] font-medium text-ink-600 dark:text-slate-300 disabled:opacity-45 transition-colors"
              title="打开 AI 纠错弹窗修正术语或符号释义"
            >
              <Wand2 className="w-3 h-3" />
              <span>AI 纠错</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-ink-400 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-200/70 dark:hover:bg-slate-800"
            title="收起抽屉"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Quick Term Supplement & Fix Action Strip (Issue #1) */}
      {canRevise && !isStreaming && onQuickSupplementTerms && (
        <div className="px-2.5 py-2 border-b border-paper-200/80 dark:border-slate-800 bg-indigo-50/45 dark:bg-indigo-950/25 space-y-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleQuickSupplement([])}
              disabled={supplementing || undoing}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium shadow-sm disabled:opacity-55 transition-colors whitespace-nowrap"
              title="让 AI 扫描全文自动补漏遗漏的关键专业术语与数学符号（保留已有条目）"
            >
              {supplementing ? (
                <>
                  <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                  <span>补漏扫描中...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-3 h-3 shrink-0" />
                  <span>AI 补漏术语</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setQuickAddOpen((v) => !v)}
              disabled={supplementing || undoing}
              className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[11px] font-medium transition-colors whitespace-nowrap disabled:opacity-50 ${
                quickAddOpen
                  ? 'bg-indigo-100 dark:bg-indigo-500/25 border-indigo-300 dark:border-indigo-500/50 text-indigo-800 dark:text-indigo-200'
                  : 'bg-white dark:bg-slate-800 border-paper-200 dark:border-slate-700 text-ink-700 dark:text-slate-200 hover:border-indigo-300 dark:hover:border-indigo-500/50'
              }`}
              title="手动输入漏掉的术语名，由 AI 结合论文原文精准补齐解释与锚点"
            >
              <PlusCircle className="w-3 h-3 shrink-0" />
              <span>补充指定术语</span>
            </button>
          </div>

          {quickAddOpen && (
            <form onSubmit={handleSubmitQuickAdd} className="space-y-1.5">
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={quickTermsInput}
                  onChange={(e) => setQuickTermsInput(e.target.value)}
                  disabled={supplementing}
                  autoFocus
                  placeholder="输入术语名，如 KV Cache, RoPE..."
                  className="flex-1 min-w-0 rounded-lg border border-indigo-200 dark:border-indigo-500/40 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!quickTermsInput.trim() || supplementing}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium disabled:opacity-45 shrink-0 transition-colors"
                  title="补充输入的术语"
                >
                  <Send className="w-3 h-3" />
                  <span>补充</span>
                </button>
              </div>
              {onOpenRevision && (
                <div className="flex items-center justify-between text-[10px] text-ink-500 dark:text-slate-400 px-0.5">
                  <span>逗号分隔可一次补充多个术语</span>
                  <button
                    type="button"
                    onClick={() => onOpenRevision('supplement')}
                    className="text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                  >
                    高级纠错弹窗 →
                  </button>
                </div>
              )}
            </form>
          )}

          {drawerNotice && (
            <div
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] leading-snug flex items-start justify-between gap-1.5 ${
                drawerNotice.type === 'ok'
                  ? 'bg-emerald-50/90 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-500/35 text-emerald-900 dark:text-emerald-200'
                  : 'bg-rose-50/90 dark:bg-rose-950/50 border-rose-200 dark:border-rose-500/35 text-rose-800 dark:text-rose-200'
              }`}
            >
              <div className="flex items-start gap-1.5 min-w-0">
                {drawerNotice.type === 'ok' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0 space-y-1">
                  <p className="break-words">{drawerNotice.text}</p>
                  <div className="flex items-center gap-2 flex-wrap">
                    {drawerNotice.type === 'ok' && canUndo && onUndoRevision && (
                      <button
                        type="button"
                        disabled={undoing}
                        onClick={() => {
                          void onUndoRevision()
                            .then(() => setDrawerNotice(null))
                            .catch(() => {
                              // Error toast already shown by App.tsx
                            });
                        }}
                        className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-emerald-800 dark:text-emerald-300 hover:underline disabled:opacity-50"
                      >
                        <Undo2 className="w-2.5 h-2.5" />
                        <span>撤销本次补漏</span>
                      </button>
                    )}
                    {drawerNotice.needSettings && onOpenSettings && (
                      <button
                        type="button"
                        onClick={onOpenSettings}
                        className="text-[10.5px] font-semibold text-indigo-700 dark:text-indigo-300 hover:underline"
                      >
                        打开模型设置 →
                      </button>
                    )}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDrawerNotice(null)}
                className="p-0.5 rounded opacity-70 hover:opacity-100 shrink-0"
                aria-label="关闭提示"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Search Box */}
      <div className="p-2.5 border-b border-paper-100 dark:border-slate-800">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-ink-400 dark:text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索术语、符号或释义..."
            className="w-full rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 pl-8 pr-7 py-1.5 text-xs text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 focus:border-indigo-400 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-400 dark:text-slate-400 hover:text-ink-700 dark:hover:text-slate-200"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Dual Tabs */}
      <div className="grid grid-cols-2 p-1.5 gap-1 bg-paper-50 dark:bg-slate-900/90 border-b border-paper-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setActiveTab('paper_term')}
          className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium transition-all ${
            activeTab === 'paper_term'
              ? 'bg-white dark:bg-slate-800 text-ink-900 dark:text-slate-100 shadow-sm border border-paper-200 dark:border-slate-700'
              : 'text-ink-500 dark:text-slate-400 hover:text-ink-800 dark:hover:text-slate-200'
          }`}
        >
          <BookOpen className="w-3.5 h-3.5" />
          <span>关键术语</span>
          <span className="font-mono text-[10px] px-1.5 py-0.5 leading-none rounded-full bg-paper-100 dark:bg-slate-700 text-ink-600 dark:text-slate-300">
            {termCount}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('symbol')}
          className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium transition-all ${
            activeTab === 'symbol'
              ? 'bg-white dark:bg-slate-800 text-ink-900 dark:text-slate-100 shadow-sm border border-paper-200 dark:border-slate-700'
              : 'text-ink-500 dark:text-slate-400 hover:text-ink-800 dark:hover:text-slate-200'
          }`}
        >
          <Sigma className="w-3.5 h-3.5" />
          <span>{profile.glossary.symbolTabLabel}</span>
          <span className="font-mono text-[10px] px-1.5 py-0.5 leading-none rounded-full bg-paper-100 dark:bg-slate-700 text-ink-600 dark:text-slate-300">
            {symbolCount}
          </span>
        </button>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2 bg-paper-50/40 dark:bg-slate-950/60">
        {filtered.length === 0 ? (
          <div className="py-12 text-center text-xs text-ink-400 dark:text-slate-500 space-y-2">
            {isStreaming && items.length === 0 ? (
              <div className="flex flex-col items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400" />
                <span>Stage 1 正在提取去噪术语与符号...</span>
              </div>
            ) : (
              <p>{query ? '没有匹配的条目' : '该分类下暂无条目'}</p>
            )}
          </div>
        ) : (
          filtered.map((item) => {
            const isExpanded = expandedId === item.id;
            const isTermHighlighted = activeHighlightKey === `term:${item.id}`;

            return (
              <div
                key={item.id}
                className={`rounded-xl border transition-all overflow-hidden ${
                  isExpanded
                    ? 'bg-white dark:bg-slate-900 border-indigo-300 dark:border-indigo-500/60 shadow-sm ring-1 ring-indigo-500/15'
                    : 'bg-white/90 dark:bg-slate-900/75 border-paper-200 dark:border-slate-800 hover:border-paper-300 dark:hover:border-slate-700'
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleClickItem(item)}
                  className="w-full text-left px-3 py-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <div
                      className={`text-[13px] font-semibold leading-snug break-words ${
                        item.kind === 'symbol'
                          ? 'text-indigo-950 dark:text-indigo-200'
                          : 'text-ink-900 dark:text-slate-100'
                      }`}
                    >
                      {item.kind === 'symbol' ? (
                        <MathFormula expr={item.term} />
                      ) : (
                        <MathText text={item.term} />
                      )}
                    </div>
                    {!isExpanded && (
                      <p className="text-[11px] text-ink-500 dark:text-slate-400 truncate mt-0.5">
                        {item.context_meaning}
                      </p>
                    )}
                  </div>
                  <ChevronRight
                    className={`w-3.5 h-3.5 text-ink-400 dark:text-slate-500 shrink-0 transition-transform ${
                      isExpanded ? 'rotate-90 text-indigo-600 dark:text-indigo-400' : ''
                    }`}
                  />
                </button>

                {isExpanded && (
                  <div className="px-3 pb-3 pt-1.5 border-t border-paper-100 dark:border-slate-800 space-y-2 text-xs">
                    <div className="rounded-lg bg-paper-50 dark:bg-slate-800/75 border border-paper-200/70 dark:border-slate-700/70 px-2.5 py-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-400 dark:text-slate-400 block mb-0.5">
                        通俗含义
                      </span>
                      <p className="text-ink-700 dark:text-slate-300 leading-relaxed break-words">
                        <MathText text={item.plain_meaning} />
                      </p>
                    </div>

                    <div className="rounded-lg bg-indigo-50/55 dark:bg-indigo-500/15 border border-indigo-200/60 dark:border-indigo-500/30 px-2.5 py-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-indigo-700/80 dark:text-indigo-300 block mb-0.5">
                        本文语境作用
                      </span>
                      <p className="text-indigo-950 dark:text-indigo-100 leading-relaxed break-words">
                        <MathText text={item.context_meaning} />
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="font-mono text-[10px] text-ink-400 dark:text-slate-500 truncate">
                        首次定义：{item.first_anchor || 'N/A'}
                      </span>
                      <button
                        type="button"
                        onClick={() => onLocateTerm(item)}
                        title={isTermHighlighted ? '再次点击取消原文高亮' : '定位并高亮首次定义处'}
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-all shrink-0 ${
                          isTermHighlighted
                            ? 'bg-sky-600 text-white shadow-sm'
                            : 'bg-sky-50 dark:bg-sky-500/15 hover:bg-sky-100 dark:hover:bg-sky-500/25 text-sky-900 dark:text-sky-300'
                        }`}
                      >
                        {isTermHighlighted ? (
                          <>
                            <X className="w-3 h-3" />
                            <span>取消高亮</span>
                          </>
                        ) : (
                          <>
                            <Crosshair className="w-3 h-3" />
                            <span>定位原文</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
