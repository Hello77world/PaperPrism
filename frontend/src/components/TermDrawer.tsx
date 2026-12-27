import { useMemo, useState } from 'react';
import {
  BookOpen,
  ChevronRight,
  Crosshair,
  Loader2,
  Search,
  Sigma,
  X,
} from 'lucide-react';
import type { GlossaryTerm } from '../types';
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
}: TermDrawerProps) {
  const profile = getDomainProfile(domain);
  const [activeTab, setActiveTab] = useState<'paper_term' | 'symbol'>('paper_term');
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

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

  return (
    <aside
      style={{ width: `${width}px` }}
      className="shrink-0 h-full bg-white dark:bg-slate-900 border-l border-paper-200 dark:border-slate-800 flex flex-col overflow-hidden z-10"
    >
      {/* Drawer Header */}
      <div className="px-3.5 py-2.5 border-b border-paper-200 dark:border-slate-800 flex items-center justify-between bg-paper-50/80 dark:bg-slate-900">
        <div className="flex items-center gap-1.5">
          <BookOpen className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
          <h3 className="text-xs font-semibold text-ink-900 dark:text-slate-100">
            {profile.glossary.drawerTitle}
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-lg text-ink-400 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-200/70 dark:hover:bg-slate-800"
          title="收起抽屉"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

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
