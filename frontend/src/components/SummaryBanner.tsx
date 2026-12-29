import { useState } from 'react';
import {
  BookOpenCheck,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  PanelTopClose,
  PanelTopOpen,
  Sparkles,
  Wand2,
} from 'lucide-react';
import type { PaperListItem, PaperMeta } from '../types';
import { isSurveyPaperType, resolvePaperSourceDisplay } from '../lib/domainProfiles';
import { MathText } from './MathText';

interface SummaryBannerProps {
  meta: PaperMeta;
  paper?: PaperListItem | null;
  paperType?: string | null;
  hasSurveyOverview?: boolean;
  onGenerateSurveyOverview?: () => void;
  onReviseSummary?: () => void;
}

export function SummaryBanner({
  meta,
  paper,
  paperType,
  hasSurveyOverview = false,
  onGenerateSurveyOverview,
  onReviseSummary,
}: SummaryBannerProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const isSurvey = isSurveyPaperType(paperType ?? meta.paper_type ?? paper?.paper_type);

  const source = resolvePaperSourceDisplay({
    arxiv_id: meta.arxiv_id ?? paper?.arxiv_id,
    source_type: meta.source_type ?? paper?.source_type,
    source_id: meta.source_id ?? paper?.source_id,
    source_url: meta.source_url ?? paper?.source_url,
  });

  if (collapsed) {
    return (
      <section className="shrink-0 bg-white dark:bg-slate-900 border-b border-paper-200 dark:border-slate-800 px-4 py-1.5">
        <div className="border-l-[3px] border-indigo-500/85 pl-3 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            className="flex items-center gap-2 min-w-0 flex-1 text-left group"
            title="点击展开速览摘要"
          >
            <span className="text-[11px] font-semibold tracking-wide text-indigo-700 dark:text-indigo-400 shrink-0">
              速览摘要
            </span>
            {isSurvey && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-teal-50 dark:bg-teal-500/15 border border-teal-200/80 dark:border-teal-500/35 text-[10px] font-semibold text-teal-700 dark:text-teal-300 shrink-0">
                <BookOpenCheck className="w-2.5 h-2.5" />
                <span>综述精读</span>
              </span>
            )}
            <span className="text-xs text-ink-600 dark:text-slate-300 group-hover:text-ink-900 dark:group-hover:text-slate-100 truncate min-w-0 transition-colors">
              {meta.one_line_summary}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setCollapsed(false)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-indigo-700 dark:text-indigo-300 bg-indigo-50/70 dark:bg-indigo-500/15 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 transition-colors shrink-0"
            title="展开速览摘要"
          >
            <PanelTopOpen className="w-3 h-3" />
            <span>展开摘要</span>
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="shrink-0 bg-white dark:bg-slate-900 border-b border-paper-200 dark:border-slate-800 px-4 py-2.5">
      <div className="border-l-[3px] border-indigo-500/85 pl-3">
        {/* Compact Meta Header */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="text-[11px] font-semibold tracking-wide text-indigo-700 dark:text-indigo-400 shrink-0">
              速览摘要
            </span>
            {isSurvey && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-teal-50 dark:bg-teal-500/15 border border-teal-200/80 dark:border-teal-500/35 text-[10px] font-semibold text-teal-700 dark:text-teal-300 shrink-0">
                <BookOpenCheck className="w-2.5 h-2.5" />
                <span>综述精读</span>
              </span>
            )}
            {isSurvey && !hasSurveyOverview && onGenerateSurveyOverview && (
              <button
                type="button"
                onClick={onGenerateSurveyOverview}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-teal-600 hover:bg-teal-700 text-white text-[10.5px] font-medium shadow-sm transition-colors shrink-0"
                title="AI 单独生成主流方法族横向对比表与开放挑战，无需整篇重跑"
              >
                <Sparkles className="w-2.5 h-2.5 shrink-0" />
                <span>补生成方法族对比表</span>
              </button>
            )}
            {source &&
              (source.href ? (
                <a
                  href={source.href}
                  target="_blank"
                  rel="noreferrer"
                  title={source.href}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-paper-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-500/20 text-[10.5px] font-mono text-ink-600 dark:text-slate-300 hover:text-indigo-700 dark:hover:text-indigo-300 transition-colors shrink-0 max-w-[200px] truncate"
                >
                  <span className="truncate">{source.label}</span>
                  <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                </a>
              ) : (
                <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-paper-100 dark:bg-slate-800 text-[10.5px] font-mono text-ink-600 dark:text-slate-300 shrink-0 max-w-[200px] truncate">
                  {source.label}
                </span>
              ))}
            {meta.authors?.length > 0 && (
              <span
                className="text-[11px] text-ink-400 dark:text-slate-400 truncate min-w-0"
                title={meta.authors.join(', ')}
              >
                {meta.authors.slice(0, 4).join(', ')}
                {meta.authors.length > 4 ? ' et al.' : ''}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {onReviseSummary && (
              <button
                type="button"
                onClick={onReviseSummary}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-ink-500 dark:text-slate-400 hover:text-indigo-700 dark:hover:text-indigo-300 hover:bg-indigo-50/70 dark:hover:bg-indigo-500/15 transition-colors"
                title="AI 局部纠错：修正摘要总结、核心问题或方法描述"
              >
                <Wand2 className="w-3 h-3" />
                <span className="hidden sm:inline">AI 纠错</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-ink-500 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
            >
              <span>{expanded ? '收起详情' : isSurvey ? '综述范围与框架' : '问题与方法'}</span>
              {expanded ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-ink-500 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
              title="折叠速览摘要为单行条"
            >
              <PanelTopClose className="w-3 h-3" />
              <span className="hidden sm:inline">折叠</span>
            </button>
          </div>
        </div>

        {/* One-line Core Takeaway */}
        <p className="text-[14px] font-medium text-ink-900 dark:text-slate-100 mt-1 leading-[1.65] break-words">
          <MathText text={meta.one_line_summary} />
        </p>

        {/* Minimal Borderless Two-Column Problem & Method Strip */}
        {expanded && (
          <div className="mt-2.5 pt-2.5 border-t border-paper-100 dark:border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-0 md:divide-x md:divide-paper-200/80 dark:md:divide-slate-700/80 bg-paper-50/70 dark:bg-slate-800/60 rounded-lg px-3 py-2.5">
            <div className="md:pr-4 min-w-0">
              <div className="text-[11px] font-semibold tracking-wide text-amber-800/90 dark:text-amber-300 mb-1">
                {isSurvey ? '综述范围与核心问题' : '核心问题'}
              </div>
              <p className="text-xs text-ink-700 dark:text-slate-300 leading-relaxed break-words">
                <MathText text={meta.core_problem} />
              </p>
            </div>
            <div className="md:pl-4 min-w-0">
              <div className="text-[11px] font-semibold tracking-wide text-indigo-800/90 dark:text-indigo-300 mb-1">
                {isSurvey ? '分类框架与组织脉络' : '核心方法'}
              </div>
              <p className="text-xs text-ink-700 dark:text-slate-300 leading-relaxed break-words">
                <MathText text={meta.core_method} />
              </p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
