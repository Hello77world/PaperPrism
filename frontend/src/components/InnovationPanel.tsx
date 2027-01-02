import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpenCheck,
  ChevronDown,
  ChevronUp,
  FlaskConical,
  HelpCircle,
  Loader2,
  Maximize2,
  Sparkles,
  Table2,
  X,
} from 'lucide-react';
import type { EvidenceAnchor, InnovationItem, SurveyOverview } from '../types';
import { getEffectiveUiProfile, isSurveyPaperType } from '../lib/domainProfiles';
import { InnovationCard } from './innovation/InnovationCard';
import {
  computeInnovationStats,
  filterInnovations,
  type InnovationFilterKey,
} from './innovation/innovationUtils';
import { SurveyComparisonView } from './innovation/SurveyComparisonView';

interface InnovationPanelProps {
  innovations: InnovationItem[];
  domain?: string | null;
  paperType?: string | null;
  surveyOverview?: SurveyOverview | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
  selectedInnovationId: string | null;
  activeHighlightKey: string | null;
  activeNodeGroupKey: string | null;
  onLocateClaim: (item: InnovationItem) => void;
  onLocateAblation: (item: InnovationItem) => void;
  onHighlightNodes: (item: InnovationItem) => void;
  onLocateSurveyAnchor?: (
    anchor: EvidenceAnchor,
    familyName: string,
    familyId: string
  ) => void;
  onReviseInnovations?: () => void;
  onReviseSurveyOverview?: () => void;
  isStreaming: boolean;
}

export const InnovationPanel = memo(function InnovationPanel({
  innovations,
  domain,
  paperType,
  surveyOverview,
  collapsed,
  onToggleCollapse,
  selectedInnovationId,
  activeHighlightKey,
  activeNodeGroupKey,
  onLocateClaim,
  onLocateAblation,
  onHighlightNodes,
  onLocateSurveyAnchor,
  onReviseSurveyOverview,
  isStreaming,
}: InnovationPanelProps) {
  const isSurvey = isSurveyPaperType(paperType);
  const profile = useMemo(
    () => getEffectiveUiProfile(domain, paperType),
    [domain, paperType]
  );

  const hasSurveyTableData = Boolean(
    surveyOverview &&
      (surveyOverview.method_families.length > 0 ||
        surveyOverview.open_challenges.length > 0 ||
        surveyOverview.taxonomy_summary?.trim())
  );

  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [helpOpen, setHelpOpen] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [activeFilter, setActiveFilter] = useState<InnovationFilterKey>('all');
  const [surveySubTab, setSurveySubTab] = useState<'overview' | 'insights'>(() =>
    hasSurveyTableData ? 'overview' : 'insights'
  );
  const [tableModalOpen, setTableModalOpen] = useState(false);

  const listSig = innovations.map((i) => i.id).join(',');
  useEffect(() => {
    setExpandedIds(new Set());
    setActiveFilter('all');
  }, [listSig]);

  // Switch default sub-tab cleanly when survey_overview arrives, paper switches, or Survey Mode toggles ON
  const prevIsSurveyRef = useRef(isSurvey);
  const surveySig = surveyOverview
    ? `${surveyOverview.taxonomy_summary.slice(0, 24)}:${surveyOverview.method_families.length}`
    : '';
  useEffect(() => {
    const justEnabledSurvey = isSurvey && !prevIsSurveyRef.current;
    prevIsSurveyRef.current = isSurvey;

    if (hasSurveyTableData || justEnabledSurvey) {
      setSurveySubTab('overview');
    } else if (!isSurvey) {
      setSurveySubTab('insights');
    }
  }, [surveySig, hasSurveyTableData, isSurvey]);

  // Auto-expand, unfilter if hidden, & scroll when externally selected (e.g. from ArchGraph)
  useEffect(() => {
    if (!selectedInnovationId) return;
    if (isSurvey) {
      setSurveySubTab('insights');
    }
    setActiveFilter('all');
    setExpandedIds((prev) => {
      if (prev.has(selectedInnovationId)) return prev;
      const next = new Set(prev);
      next.add(selectedInnovationId);
      return next;
    });
    if (!collapsed) {
      const t = window.setTimeout(() => {
        const el = itemRefs.current.get(selectedInnovationId);
        el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 45);
      return () => window.clearTimeout(t);
    }
  }, [selectedInnovationId, collapsed, isSurvey]);

  // Close expanded comparison table modal on Esc
  useEffect(() => {
    if (!tableModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setTableModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tableModalOpen]);

  const stats = useMemo(() => computeInnovationStats(innovations), [innovations]);
  const filteredInnovations = useMemo(
    () => filterInnovations(innovations, activeFilter),
    [innovations, activeFilter]
  );

  const toggleItem = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleFilter = (key: InnovationFilterKey) => {
    setActiveFilter((prev) => (prev === key && key !== 'all' ? 'all' : key));
  };

  const allExpanded =
    filteredInnovations.length > 0 &&
    filteredInnovations.every((i) => expandedIds.has(i.id));
  const familyCount = surveyOverview?.method_families?.length ?? 0;
  const showingInsightsList = !isSurvey || surveySubTab === 'insights';

  return (
    <div className="h-full min-w-0 flex flex-col bg-white dark:bg-slate-900 overflow-hidden relative">
      {/* Header */}
      <div
        onClick={onToggleCollapse}
        className="h-10 shrink-0 px-3.5 bg-paper-50/90 dark:bg-slate-900 border-b border-paper-200 dark:border-slate-800 flex items-center justify-between gap-2 cursor-pointer hover:bg-paper-100/70 dark:hover:bg-slate-800/70 transition-colors select-none"
      >
        <div className="flex items-center gap-2 min-w-0">
          {isSurvey ? (
            <BookOpenCheck className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
          ) : (
            <FlaskConical className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
          )}
          <span className="text-xs font-semibold text-ink-900 dark:text-slate-100 truncate">
            {profile.innovation.panelTitle}
          </span>
          <span className="text-[11px] font-mono text-ink-400 dark:text-slate-500 shrink-0">
            {stats.total}
          </span>

          {collapsed && isSurvey && familyCount > 0 && (
            <span className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-teal-50 dark:bg-teal-500/15 border border-teal-200/80 dark:border-teal-500/30 text-[10.5px] font-medium text-teal-700 dark:text-teal-300 shrink-0">
              <span>方法族对比表</span>
              <span className="font-mono">{familyCount}</span>
            </span>
          )}

          {collapsed && !isSurvey && stats.total > 0 && (
            <span className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-paper-100/90 dark:bg-slate-800 text-[10.5px] text-ink-500 dark:text-slate-400 shrink-0">
              <span>
                {profile.innovation.verifiedBadge} {stats.verified}/{stats.total}
              </span>
            </span>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setHelpOpen((v) => !v);
            }}
            className={`inline-flex items-center justify-center p-1 rounded-md transition-colors shrink-0 ${
              helpOpen
                ? 'bg-indigo-100 dark:bg-indigo-500/25 text-indigo-800 dark:text-indigo-200'
                : 'text-ink-400 dark:text-slate-400 hover:text-ink-700 dark:hover:text-slate-200 hover:bg-paper-200/70 dark:hover:bg-slate-800'
            }`}
            title={`查看「${profile.innovation.verifiedBadge} / ${profile.innovation.unverifiedBadge}」的判定含义`}
            aria-label={`查看「${profile.innovation.verifiedBadge} / ${profile.innovation.unverifiedBadge}」的判定含义`}
          >
            <HelpCircle className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!collapsed && showingInsightsList && filteredInnovations.length > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (allExpanded) {
                  setExpandedIds(new Set());
                } else {
                  setExpandedIds(new Set(filteredInnovations.map((i) => i.id)));
                }
              }}
              className="px-2 py-0.5 rounded-md border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-[10.5px] font-medium text-ink-600 dark:text-slate-300 transition-colors whitespace-nowrap"
            >
              {allExpanded ? '收起全部' : '展开全部'}
            </button>
          )}
          <button
            type="button"
            className={
              collapsed
                ? 'inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-indigo-700 dark:text-indigo-300 bg-indigo-50/75 dark:bg-indigo-500/15 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 transition-colors shrink-0'
                : 'p-1 rounded text-ink-500 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 shrink-0'
            }
            aria-label={collapsed ? '展开核验面板' : '折叠核验面板'}
          >
            {collapsed ? (
              <>
                <ChevronUp className="w-3.5 h-3.5" />
                <span>展开</span>
              </>
            ) : (
              <ChevronDown className="w-4 h-4" />
            )}
          </button>
        </div>
      </div>

      {/* Survey Sub-Tab Switcher (主流方法族对比表 | 综述洞察要点) */}
      {!collapsed && isSurvey && (
        <div className="shrink-0 px-3.5 py-1.5 bg-white dark:bg-slate-900 border-b border-paper-200/80 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="inline-flex items-center rounded-lg bg-paper-100/90 dark:bg-slate-800/90 p-0.5 border border-paper-200/80 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setSurveySubTab('overview')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium transition-all ${
                surveySubTab === 'overview'
                  ? 'bg-white dark:bg-slate-700 text-teal-700 dark:text-teal-200 shadow-sm'
                  : 'text-ink-600 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100'
              }`}
            >
              <Table2 className="w-3 h-3" />
              <span>方法族对比表</span>
              {familyCount > 0 && (
                <span className="font-mono text-[10px] opacity-75">{familyCount}</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setSurveySubTab('insights')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium transition-all ${
                surveySubTab === 'insights'
                  ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-200 shadow-sm'
                  : 'text-ink-600 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100'
              }`}
            >
              <Sparkles className="w-3 h-3" />
              <span>综述洞察要点</span>
              <span className="font-mono text-[10px] opacity-75">{stats.total}</span>
            </button>
          </div>

          {surveySubTab === 'overview' && familyCount > 0 && (
            <button
              type="button"
              onClick={() => setTableModalOpen(true)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-medium text-ink-500 dark:text-slate-400 hover:text-teal-700 dark:hover:text-teal-300 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              title="宽屏弹窗查看完整对比表"
            >
              <Maximize2 className="w-3 h-3" />
              <span className="hidden sm:inline">宽屏</span>
            </button>
          )}
        </div>
      )}

      {/* Restrained Review Overview Summary & Clickable Filter Bar */}
      {!collapsed && showingInsightsList && stats.total > 0 && (
        <div
          role="toolbar"
          aria-label="核验状态筛选"
          className="shrink-0 px-3.5 py-2 bg-white dark:bg-slate-900 border-b border-paper-200/75 dark:border-slate-800 flex items-center justify-between gap-2 flex-wrap"
        >
          <div className="flex items-center flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => handleToggleFilter('all')}
              aria-pressed={activeFilter === 'all'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap ${
                activeFilter === 'all'
                  ? 'bg-ink-900 dark:bg-slate-100 text-white dark:text-slate-900 shadow-sm'
                  : 'bg-paper-100/85 dark:bg-slate-800/80 text-ink-600 dark:text-slate-300 hover:bg-paper-200/75 dark:hover:bg-slate-700'
              }`}
            >
              <span>全部</span>
              <span className="font-mono text-[10.5px] opacity-80">{stats.total}</span>
            </button>

            <button
              type="button"
              onClick={() => handleToggleFilter('verified')}
              aria-pressed={activeFilter === 'verified'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap ${
                activeFilter === 'verified'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-paper-50 dark:bg-slate-800/60 border border-paper-200/80 dark:border-slate-700/80 text-ink-700 dark:text-slate-300 hover:border-emerald-300 dark:hover:border-emerald-500/45'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  activeFilter === 'verified' ? 'bg-white' : 'bg-emerald-500'
                }`}
              />
              <span>{profile.innovation.verifiedBadgeShort}</span>
              <span className="font-mono text-[10.5px] opacity-80">{stats.verified}</span>
            </button>

            <button
              type="button"
              onClick={() => handleToggleFilter('unverified')}
              aria-pressed={activeFilter === 'unverified'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap ${
                activeFilter === 'unverified'
                  ? isSurvey
                    ? 'bg-violet-600 text-white shadow-sm'
                    : 'bg-amber-600 text-white shadow-sm'
                  : 'bg-paper-50 dark:bg-slate-800/60 border border-paper-200/80 dark:border-slate-700/80 text-ink-700 dark:text-slate-300 hover:border-amber-300 dark:hover:border-amber-500/45'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  activeFilter === 'unverified'
                    ? 'bg-white'
                    : isSurvey
                      ? 'bg-violet-500'
                      : 'bg-amber-500'
                }`}
              />
              <span>{isSurvey ? profile.innovation.unverifiedBadgeShort : '待核验'}</span>
              <span className="font-mono text-[10.5px] opacity-80">{stats.unverified}</span>
            </button>

            <button
              type="button"
              onClick={() => handleToggleFilter('risk')}
              aria-pressed={activeFilter === 'risk'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap ${
                activeFilter === 'risk'
                  ? 'bg-rose-600 text-white shadow-sm'
                  : 'bg-paper-50 dark:bg-slate-800/60 border border-paper-200/80 dark:border-slate-700/80 text-ink-700 dark:text-slate-300 hover:border-rose-300 dark:hover:border-rose-500/45'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  activeFilter === 'risk' ? 'bg-white' : 'bg-rose-500'
                }`}
              />
              <span>{isSurvey ? '边界/瓶颈' : '风险提示'}</span>
              <span className="font-mono text-[10.5px] opacity-80">{stats.risk}</span>
            </button>
          </div>

          {activeFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setActiveFilter('all')}
              className="text-[10.5px] text-ink-400 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-300 transition-colors whitespace-nowrap"
            >
              重置筛选
            </button>
          )}
        </div>
      )}

      {/* Inline Explanation Popover */}
      {helpOpen && (
        <div
          className="shrink-0 bg-indigo-50/85 dark:bg-indigo-950/50 border-b border-indigo-200/80 dark:border-indigo-500/30 px-3.5 py-2.5 text-[11.5px] text-ink-800 dark:text-slate-200 space-y-1.5 relative"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1 leading-relaxed">
              <p>
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-100/90 dark:bg-emerald-500/25 text-emerald-800 dark:text-emerald-200 font-semibold text-[10.5px] mr-1.5">
                  {profile.innovation.verifiedBadge}
                </span>
                {profile.innovation.verifiedHelpDesc}
              </p>
              <p>
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full font-semibold text-[10.5px] mr-1.5 ${
                    isSurvey
                      ? 'bg-violet-100/90 dark:bg-violet-500/25 text-violet-900 dark:text-violet-200'
                      : 'bg-amber-100/90 dark:bg-amber-500/25 text-amber-900 dark:text-amber-200'
                  }`}
                >
                  {profile.innovation.unverifiedBadge}
                </span>
                {profile.innovation.unverifiedHelpDesc}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setHelpOpen(false)}
              className="p-0.5 rounded text-ink-400 dark:text-slate-400 hover:text-ink-800 dark:hover:text-slate-100 shrink-0"
              aria-label="关闭说明"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Content */}
      {!collapsed && (
        <div className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden p-3 space-y-2.5 bg-paper-50/45 dark:bg-slate-950/65">
          {isSurvey && surveySubTab === 'overview' ? (
            hasSurveyTableData && surveyOverview ? (
              <SurveyComparisonView
                surveyOverview={surveyOverview}
                wideMode={false}
                activeHighlightKey={activeHighlightKey}
                onLocateSurveyAnchor={onLocateSurveyAnchor}
              />
            ) : (
              <div className="h-full flex flex-col items-center justify-center py-8 px-4 text-center space-y-2.5">
                {isStreaming ? (
                  <div className="flex items-center gap-2 text-xs text-ink-400 dark:text-slate-500">
                    <Loader2 className="w-4 h-4 animate-spin text-teal-600 dark:text-teal-400" />
                    <span>正在提取主流方法族横向对比表与开放挑战...</span>
                  </div>
                ) : (
                  <>
                    <Table2 className="w-6 h-6 text-ink-300 dark:text-slate-600" />
                    <div className="space-y-1 max-w-sm">
                      <p className="text-xs font-medium text-ink-700 dark:text-slate-300">
                        该历史缓存综述尚未生成「主流方法族横向对比表」
                      </p>
                      <p className="text-[11px] text-ink-400 dark:text-slate-500 leading-relaxed">
                        无需整篇重新解析，点击下方按钮即可由 AI 单独补生成主流方法族对比表与开放挑战。
                      </p>
                    </div>
                    {onReviseSurveyOverview && (
                      <button
                        type="button"
                        onClick={onReviseSurveyOverview}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-medium shadow-sm transition-colors"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>AI 补生成方法族对比表</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            )
          ) : innovations.length === 0 ? (
            <div className="h-full flex items-center justify-center py-6 text-xs text-ink-400 dark:text-slate-500 gap-2">
              {isStreaming ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400" />
                  <span>{profile.innovation.streamingMsg}</span>
                </>
              ) : (
                <span>{isSurvey ? '暂无综述洞察数据' : '暂无创新点 / 核验数据'}</span>
              )}
            </div>
          ) : (
            <>
              {isSurvey && !hasSurveyTableData && !isStreaming && onReviseSurveyOverview && (
                <div className="rounded-xl border border-teal-200/90 dark:border-teal-500/35 bg-teal-50/75 dark:bg-teal-950/35 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0 text-teal-950 dark:text-teal-100">
                    <Table2 className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                    <span className="truncate">
                      尚未生成「主流方法族横向对比表」，可一键 AI 补生成
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={onReviseSurveyOverview}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-medium shadow-sm transition-colors shrink-0 whitespace-nowrap"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>AI 补生成对比表</span>
                  </button>
                </div>
              )}

              {filteredInnovations.length === 0 ? (
                <div className="rounded-xl border border-dashed border-paper-300 dark:border-slate-700 bg-white/70 dark:bg-slate-900/50 py-8 px-4 text-center space-y-2">
                  <p className="text-xs text-ink-500 dark:text-slate-400">
                    当前筛选条件下暂无条目
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveFilter('all')}
                    className="inline-flex items-center px-2.5 py-1 rounded-lg bg-paper-100 dark:bg-slate-800 hover:bg-paper-200 dark:hover:bg-slate-700 text-[11px] font-medium text-ink-700 dark:text-slate-200 transition-colors"
                  >
                    显示全部 ({stats.total})
                  </button>
                </div>
              ) : (
                filteredInnovations.map((item) => {
                  const originalIdx = innovations.findIndex((i) => i.id === item.id);
                  return (
                    <InnovationCard
                      key={item.id}
                      item={item}
                      displayIndex={originalIdx >= 0 ? originalIdx : 0}
                      isSurvey={isSurvey}
                      profile={profile}
                      isExpanded={expandedIds.has(item.id)}
                      isSelected={item.id === selectedInnovationId}
                      activeHighlightKey={activeHighlightKey}
                      activeNodeGroupKey={activeNodeGroupKey}
                      registerRef={(el) => {
                        if (el) itemRefs.current.set(item.id, el);
                        else itemRefs.current.delete(item.id);
                      }}
                      onToggleExpand={() => toggleItem(item.id)}
                      onLocateClaim={onLocateClaim}
                      onLocateAblation={onLocateAblation}
                      onHighlightNodes={onHighlightNodes}
                    />
                  );
                })
              )}
            </>
          )}
        </div>
      )}

      {/* Full-Width Expanded Survey Comparison Table Modal */}
      {tableModalOpen && surveyOverview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/50 dark:bg-black/75 backdrop-blur-[2px] p-3 sm:p-6"
          onClick={() => setTableModalOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="survey-table-modal-title"
        >
          <div
            className="w-full max-w-6xl max-h-[88vh] flex flex-col rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 px-5 py-3.5 border-b border-paper-200 dark:border-slate-800 bg-paper-50/90 dark:bg-slate-900 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Table2 className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                <h3
                  id="survey-table-modal-title"
                  className="text-sm font-semibold text-ink-900 dark:text-slate-100 truncate"
                >
                  主流方法族横向对比表 & 开放挑战
                </h3>
                {familyCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-teal-50 dark:bg-teal-500/20 border border-teal-200/80 dark:border-teal-500/35 text-[10.5px] font-mono text-teal-700 dark:text-teal-300 shrink-0">
                    {familyCount} 个流派
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => setTableModalOpen(false)}
                className="p-1.5 rounded-lg text-ink-400 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-200/70 dark:hover:bg-slate-800"
                aria-label="关闭对比表弹窗"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 bg-paper-50/40 dark:bg-slate-950/60">
              <SurveyComparisonView
                surveyOverview={surveyOverview}
                wideMode={true}
                activeHighlightKey={activeHighlightKey}
                onLocateSurveyAnchor={onLocateSurveyAnchor}
                onCloseWideModal={() => setTableModalOpen(false)}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
