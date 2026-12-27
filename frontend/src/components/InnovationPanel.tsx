import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpenCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Compass,
  Crosshair,
  FlaskConical,
  GitBranch,
  HelpCircle,
  Info,
  Layers,
  Loader2,
  Maximize2,
  Sparkles,
  Table2,
  Wand2,
  X,
} from 'lucide-react';
import type { EvidenceAnchor, InnovationItem, SurveyOverview } from '../types';
import {
  getEffectiveUiProfile,
  INNOVATION_CATEGORY_META,
  isSurveyPaperType,
  type DomainUiProfile,
} from '../lib/domainProfiles';
import { MathText } from './MathText';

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

function getFallbackVerificationReason(item: InnovationItem, profile: DomainUiProfile): string {
  if (item.status === 'verified') {
    return item.ablation_evidence
      ? profile.isSurvey
        ? `综述通过代表文献或横向对比表给出了支撑（${item.ablation_evidence.slice(0, 60)}${item.ablation_evidence.length > 60 ? '…' : ''}），可点击下方「${profile.innovation.locateEvidenceBtn}」核对。`
        : `论文给出了定量或独立对照证据（${item.ablation_evidence.slice(0, 60)}${item.ablation_evidence.length > 60 ? '…' : ''}），可点击下方「${profile.innovation.locateEvidenceBtn}」核对。`
      : profile.innovation.fallbackVerifiedDesc;
  }
  return profile.innovation.fallbackUnverifiedDesc;
}

export function InnovationPanel({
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
  onReviseInnovations,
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
  const [surveySubTab, setSurveySubTab] = useState<'overview' | 'insights'>(() =>
    hasSurveyTableData ? 'overview' : 'insights'
  );
  const [tableModalOpen, setTableModalOpen] = useState(false);

  const listSig = innovations.map((i) => i.id).join(',');
  useEffect(() => {
    setExpandedIds(new Set());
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

  // Auto-expand & scroll when externally selected (e.g. clicking related insight from ArchGraph)
  useEffect(() => {
    if (!selectedInnovationId) return;
    if (isSurvey) {
      setSurveySubTab('insights');
    }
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
      }, 40);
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

  const toggleItem = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allExpanded = innovations.length > 0 && expandedIds.size >= innovations.length;

  const verifiedCount = innovations.filter((i) => i.status === 'verified').length;
  const unverifiedCount = innovations.length - verifiedCount;
  const familyCount = surveyOverview?.method_families?.length ?? 0;

  const renderMethodFamilyTable = (wideMode: boolean) => {
    if (!surveyOverview) return null;
    const families = surveyOverview.method_families ?? [];
    const challenges = surveyOverview.open_challenges ?? [];

    return (
      <div className="space-y-3">
        {/* Taxonomy Summary Callout */}
        {surveyOverview.taxonomy_summary?.trim() && (
          <div className="rounded-xl border border-teal-200/80 dark:border-teal-500/30 bg-teal-50/55 dark:bg-teal-950/30 px-3.5 py-2.5 text-xs text-teal-950 dark:text-teal-100 leading-relaxed">
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-teal-700 dark:text-teal-300">
                <Layers className="w-3 h-3" />
                <span>综述整体分类逻辑</span>
              </span>
              {!wideMode && (
                <div className="flex items-center gap-1 shrink-0">
                  {families.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setTableModalOpen(true)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-teal-200 dark:border-teal-500/40 bg-white/90 dark:bg-slate-900 hover:bg-teal-100/60 dark:hover:bg-slate-800 text-[10.5px] font-medium text-teal-800 dark:text-teal-200 transition-colors"
                      title="在宽屏弹窗中展开查看完整对比表"
                    >
                      <Maximize2 className="w-3 h-3" />
                      <span>宽屏查看</span>
                    </button>
                  )}
                  {onReviseSurveyOverview && !isStreaming && (
                    <button
                      type="button"
                      onClick={onReviseSurveyOverview}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-indigo-200 dark:border-indigo-500/40 bg-white/90 dark:bg-slate-900 hover:bg-indigo-50 dark:hover:bg-indigo-500/20 text-[10.5px] font-medium text-indigo-700 dark:text-indigo-300 transition-colors"
                      title="AI 局部纠错或补充方法族横向对比表"
                    >
                      <Wand2 className="w-3 h-3" />
                      <span>AI 纠错</span>
                    </button>
                  )}
                </div>
              )}
            </div>
            <p className="break-words">
              <MathText text={surveyOverview.taxonomy_summary} />
            </p>
          </div>
        )}

        {/* Action row when taxonomy_summary was empty */}
        {!surveyOverview.taxonomy_summary?.trim() && !wideMode && (
          <div className="flex items-center justify-end gap-1.5">
            {families.length > 0 && (
              <button
                type="button"
                onClick={() => setTableModalOpen(true)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-indigo-300 text-[10.5px] font-medium text-ink-600 dark:text-slate-300"
              >
                <Maximize2 className="w-3 h-3" />
                <span>宽屏查看</span>
              </button>
            )}
            {onReviseSurveyOverview && !isStreaming && (
              <button
                type="button"
                onClick={onReviseSurveyOverview}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-indigo-200 dark:border-indigo-500/40 bg-indigo-50/70 dark:bg-indigo-500/15 text-[10.5px] font-medium text-indigo-700 dark:text-indigo-300"
              >
                <Wand2 className="w-3 h-3" />
                <span>AI 纠错对比表</span>
              </button>
            )}
          </div>
        )}

        {/* Method Families Horizontal Comparison Table */}
        {families.length > 0 && (
          <div className="rounded-xl border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className={`w-full text-left border-collapse ${wideMode ? 'min-w-[820px]' : 'min-w-[680px]'}`}>
                <thead>
                  <tr className="border-b border-paper-200 dark:border-slate-800 bg-paper-50/95 dark:bg-slate-800/80 text-[11px] font-semibold text-ink-600 dark:text-slate-300">
                    <th className="py-2 px-3 w-[15%] whitespace-nowrap">方法流派</th>
                    <th className="py-2 px-3 w-[20%]">核心思路</th>
                    <th className="py-2 px-3 w-[18%]">代表工作</th>
                    <th className="py-2 px-3 w-[16%]">核心优势</th>
                    <th className="py-2 px-3 w-[16%]">主要局限</th>
                    <th className="py-2 px-3 w-[15%]">适用场景</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-paper-100 dark:divide-slate-800/90 text-[11.5px] align-top">
                  {families.map((fam, idx) => {
                    const famKeyId = fam.id || String(idx);
                    const anchorKey = fam.evidence_anchor
                      ? `survey-fam:${famKeyId}:${fam.evidence_anchor.block_id}`
                      : null;
                    const isLocated = Boolean(anchorKey && activeHighlightKey === anchorKey);
                    return (
                      <tr
                        key={famKeyId}
                        className="hover:bg-paper-50/70 dark:hover:bg-slate-800/45 transition-colors"
                      >
                        <td className="py-2.5 px-3 font-semibold text-ink-900 dark:text-slate-100">
                          <div className="space-y-1.5">
                            <div className="leading-snug break-words">
                              <MathText text={fam.family_name} />
                            </div>
                            {fam.evidence_anchor && onLocateSurveyAnchor && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (wideMode) setTableModalOpen(false);
                                  onLocateSurveyAnchor(
                                    fam.evidence_anchor!,
                                    fam.family_name,
                                    famKeyId
                                  );
                                }}
                                title={
                                  isLocated
                                    ? '再次点击取消高亮'
                                    : `定位至原文 P.${fam.evidence_anchor.page}`
                                }
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium transition-colors ${
                                  isLocated
                                    ? 'bg-indigo-600 text-white'
                                    : 'bg-indigo-50 dark:bg-indigo-500/15 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 text-indigo-700 dark:text-indigo-300'
                                }`}
                              >
                                <Crosshair className="w-2.5 h-2.5" />
                                <span>P.{fam.evidence_anchor.page}</span>
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-ink-700 dark:text-slate-300 leading-relaxed break-words">
                          <MathText text={fam.core_idea} />
                        </td>
                        <td className="py-2.5 px-3">
                          {fam.representative_works && fam.representative_works.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {fam.representative_works.map((work, wIdx) => (
                                <span
                                  key={`${fam.id}-w-${wIdx}`}
                                  className="inline-flex px-1.5 py-0.5 rounded-md bg-paper-100 dark:bg-slate-800 border border-paper-200/80 dark:border-slate-700 text-[10.5px] text-ink-700 dark:text-slate-300 leading-snug break-words"
                                >
                                  {work}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="text-ink-400 dark:text-slate-500">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-emerald-900 dark:text-emerald-200/95 leading-relaxed break-words">
                          <MathText text={fam.pros} />
                        </td>
                        <td className="py-2.5 px-3 text-amber-900 dark:text-amber-200/95 leading-relaxed break-words">
                          <MathText text={fam.cons} />
                        </td>
                        <td className="py-2.5 px-3 text-ink-700 dark:text-slate-300 leading-relaxed break-words">
                          <MathText text={fam.best_for} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Open Challenges & Future Directions */}
        {challenges.length > 0 && (
          <div className="rounded-xl border border-violet-200/80 dark:border-violet-500/30 bg-violet-50/45 dark:bg-violet-950/25 px-3.5 py-3 space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-violet-900 dark:text-violet-200">
              <Compass className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400 shrink-0" />
              <span>开放挑战与未来研究方向</span>
              <span className="font-mono text-[10px] text-violet-600/80 dark:text-violet-300/80">
                ({challenges.length})
              </span>
            </div>
            <ol className="space-y-1.5 text-xs text-ink-800 dark:text-slate-200">
              {challenges.map((ch, idx) => (
                <li key={idx} className="flex items-start gap-2 leading-relaxed">
                  <span className="font-mono text-[10.5px] font-semibold text-violet-600 dark:text-violet-400 mt-0.5 shrink-0">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <span className="break-words">
                    <MathText text={ch} />
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    );
  };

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
            ({innovations.length})
          </span>
          {verifiedCount > 0 && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-[10px] font-medium text-emerald-700 dark:text-emerald-300 whitespace-nowrap shrink-0">
              <CheckCircle2 className="w-2.5 h-2.5" />
              {verifiedCount} {profile.innovation.verifiedBadgeShort}
            </span>
          )}
          {unverifiedCount > 0 && (
            <span
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[10px] font-medium whitespace-nowrap shrink-0 ${
                isSurvey
                  ? 'bg-violet-50 dark:bg-violet-500/15 border-violet-200 dark:border-violet-500/30 text-violet-700 dark:text-violet-300'
                  : 'bg-amber-50 dark:bg-amber-500/15 border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-300'
              }`}
            >
              {isSurvey ? (
                <Compass className="w-2.5 h-2.5" />
              ) : (
                <AlertTriangle className="w-2.5 h-2.5" />
              )}
              {unverifiedCount} {profile.innovation.unverifiedBadgeShort}
            </span>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setHelpOpen((v) => !v);
            }}
            className={`hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium transition-colors whitespace-nowrap shrink-0 ${
              helpOpen
                ? 'bg-indigo-100 dark:bg-indigo-500/25 text-indigo-800 dark:text-indigo-200'
                : 'text-ink-400 dark:text-slate-400 hover:text-ink-700 dark:hover:text-slate-200 hover:bg-paper-200/70 dark:hover:bg-slate-800'
            }`}
            title={`点击查看「${profile.innovation.verifiedBadge} / ${profile.innovation.unverifiedBadge}」的判定含义`}
          >
            <HelpCircle className="w-3 h-3" />
            <span>{isSurvey ? '标签说明' : '什么是实证/待核验'}</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!isStreaming &&
            (isSurvey && surveySubTab === 'overview'
              ? onReviseSurveyOverview
              : onReviseInnovations) && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isSurvey && surveySubTab === 'overview' && onReviseSurveyOverview) {
                    onReviseSurveyOverview();
                  } else {
                    onReviseInnovations?.();
                  }
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-indigo-300 dark:hover:border-indigo-500/60 hover:text-indigo-700 dark:hover:text-indigo-300 text-[10.5px] font-medium text-ink-600 dark:text-slate-300 transition-colors whitespace-nowrap"
                title={
                  isSurvey && surveySubTab === 'overview'
                    ? 'AI 局部纠错：修正或补充主流方法族横向对比表与开放挑战'
                    : 'AI 局部纠错：修正内容描述、支撑状态或补充遗漏条目'
                }
              >
                <Wand2 className="w-3 h-3" />
                <span>AI 纠错</span>
              </button>
            )}
          {!collapsed &&
            (!isSurvey || surveySubTab === 'insights') &&
            innovations.length > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (allExpanded) {
                    setExpandedIds(new Set());
                  } else {
                    setExpandedIds(new Set(innovations.map((i) => i.id)));
                  }
                }}
                className="px-2 py-0.5 rounded-md border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-[10.5px] font-medium text-ink-600 dark:text-slate-300 transition-colors whitespace-nowrap"
              >
                {allExpanded ? '收起全部' : '展开全部'}
              </button>
            )}
          <button
            type="button"
            className="p-1 rounded text-ink-500 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 shrink-0"
            aria-label={collapsed ? '展开核验面板' : '折叠核验面板'}
          >
            {collapsed ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Survey Sub-Tab Switcher (主流方法族对比表 | 综述洞察要点) */}
      {!collapsed && isSurvey && (
        <div className="shrink-0 px-3 py-1.5 bg-white dark:bg-slate-900 border-b border-paper-200/80 dark:border-slate-800 flex items-center justify-between gap-2">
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
              <span>主流方法族对比表</span>
              {familyCount > 0 && (
                <span className="font-mono text-[10px] px-1.5 py-0 rounded-full bg-teal-50 dark:bg-teal-500/20 text-teal-700 dark:text-teal-300">
                  {familyCount}
                </span>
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
              <span className="font-mono text-[10px] px-1.5 py-0 rounded-full bg-paper-200/80 dark:bg-slate-800 text-ink-600 dark:text-slate-300">
                {innovations.length}
              </span>
            </button>
          </div>

          {surveySubTab === 'overview' && familyCount > 0 && (
            <button
              type="button"
              onClick={() => setTableModalOpen(true)}
              className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-medium text-ink-500 dark:text-slate-400 hover:text-teal-700 dark:hover:text-teal-300 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
              title="宽屏弹窗查看完整对比表"
            >
              <Maximize2 className="w-3 h-3" />
              <span>宽屏展开</span>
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
        <div className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden p-2.5 space-y-2 bg-paper-50/40 dark:bg-slate-950/65">
          {isSurvey && surveySubTab === 'overview' ? (
            hasSurveyTableData ? (
              renderMethodFamilyTable(false)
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
                <div className="rounded-xl border border-teal-200/90 dark:border-teal-500/35 bg-teal-50/75 dark:bg-teal-950/35 px-3 py-2 flex items-center justify-between gap-2 text-xs">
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
              {innovations.map((item, idx) => {
              const isVerified = item.status === 'verified';
              const isExpanded = expandedIds.has(item.id);
              const isSelected = item.id === selectedInnovationId;
              const isClaimActive = activeHighlightKey === `claim:${item.id}`;
              const isAblationActive = activeHighlightKey === `ablation:${item.id}`;
              const isNodesActive = activeNodeGroupKey === `inn-nodes:${item.id}`;
              const reasonText =
                item.verification_reason?.trim() || getFallbackVerificationReason(item, profile);
              const catMeta =
                item.category && INNOVATION_CATEGORY_META[item.category]
                  ? INNOVATION_CATEGORY_META[item.category]
                  : null;

              return (
                <div
                  key={item.id}
                  ref={(el) => {
                    if (el) itemRefs.current.set(item.id, el);
                    else itemRefs.current.delete(item.id);
                  }}
                  className={`min-w-0 overflow-hidden rounded-xl border bg-white dark:bg-slate-900 transition-all ${
                    isSelected || isExpanded
                      ? 'border-indigo-300 dark:border-indigo-500/60 shadow-sm'
                      : 'border-paper-200 dark:border-slate-800 hover:border-paper-300 dark:hover:border-slate-700'
                  }`}
                >
                  {/* Compact Collapsible Summary Row (~44px) */}
                  <button
                    type="button"
                    onClick={() => toggleItem(item.id)}
                    className="w-full min-h-[44px] px-3 py-2 flex items-center justify-between gap-2.5 text-left hover:bg-paper-50/80 dark:hover:bg-slate-800/60 transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <span className="font-mono text-[11px] font-semibold text-ink-400 dark:text-slate-500 shrink-0">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      {catMeta && (
                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-semibold whitespace-nowrap shrink-0 ${catMeta.cls}`}
                        >
                          {catMeta.label}
                        </span>
                      )}
                      <span className="text-[13px] font-semibold text-ink-900 dark:text-slate-100 truncate min-w-0">
                        <MathText text={item.title} />
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold border whitespace-nowrap ${
                          isVerified
                            ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/35'
                            : isSurvey
                              ? 'bg-violet-50 dark:bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-500/35'
                              : 'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-500/35'
                        }`}
                      >
                        {isVerified ? (
                          <>
                            <CheckCircle2 className="w-3 h-3" />
                            {profile.innovation.verifiedBadge}
                          </>
                        ) : isSurvey ? (
                          <>
                            <Compass className="w-3 h-3" />
                            {profile.innovation.unverifiedBadge}
                          </>
                        ) : (
                          <>
                            <AlertTriangle className="w-3 h-3" />
                            {profile.innovation.unverifiedBadge}
                          </>
                        )}
                      </span>
                      <ChevronRight
                        className={`w-4 h-4 text-ink-400 dark:text-slate-500 transition-transform ${
                          isExpanded ? 'rotate-90 text-indigo-600 dark:text-indigo-400' : ''
                        }`}
                      />
                    </div>
                  </button>

                  {/* Expanded Full Detail Body */}
                  {isExpanded && (
                    <div className="px-3.5 pb-3.5 pt-2.5 border-t border-paper-100 dark:border-slate-800 space-y-2.5">
                      {/* Verification / Support Reason Callout */}
                      <div
                        className={`min-w-0 rounded-lg px-2.5 py-2 border text-xs flex items-start gap-2 ${
                          isVerified
                            ? 'bg-emerald-50/40 dark:bg-emerald-500/10 border-emerald-200/60 dark:border-emerald-500/25 text-emerald-950 dark:text-emerald-200'
                            : isSurvey
                              ? 'bg-violet-50/75 dark:bg-violet-500/15 border-violet-200/80 dark:border-violet-500/35 text-violet-950 dark:text-violet-200'
                              : 'bg-amber-50/85 dark:bg-amber-500/15 border-amber-300/80 dark:border-amber-500/35 text-amber-950 dark:text-amber-200'
                        }`}
                      >
                        <Info
                          className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                            isVerified
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : isSurvey
                                ? 'text-violet-600 dark:text-violet-400'
                                : 'text-amber-600 dark:text-amber-400'
                          }`}
                        />
                        <div className="min-w-0 leading-relaxed break-words">
                          <span className="font-semibold">
                            {isVerified
                              ? isSurvey
                                ? '文献支撑说明：'
                                : '核验依据：'
                              : isSurvey
                                ? '开放方向说明：'
                                : '未验证原因：'}
                          </span>
                          <MathText text={reasonText} />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 text-xs min-w-0">
                        <div className="min-w-0 rounded-lg bg-paper-50 dark:bg-slate-800/70 px-2.5 py-2 border border-paper-200/60 dark:border-slate-700/70 overflow-hidden">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-400 dark:text-slate-400 block mb-0.5">
                            {isSurvey ? '核心洞察 / 综述结论' : '作者声称 (Claim)'}
                          </span>
                          <p className="text-ink-800 dark:text-slate-200 leading-relaxed break-words">
                            <MathText text={item.claim} />
                          </p>
                        </div>
                        <div className="min-w-0 rounded-lg bg-paper-50 dark:bg-slate-800/70 px-2.5 py-2 border border-paper-200/60 dark:border-slate-700/70 overflow-hidden">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-400 dark:text-slate-400 block mb-0.5">
                            {profile.innovation.diffLabel}
                          </span>
                          <p className="text-ink-800 dark:text-slate-200 leading-relaxed break-words">
                            <MathText text={item.diff_from_baseline} />
                          </p>
                        </div>
                      </div>

                      <div className="space-y-1.5 text-xs min-w-0">
                        <div
                          className={`min-w-0 rounded-lg px-2.5 py-2 border overflow-hidden ${
                            isVerified
                              ? 'bg-emerald-50/50 dark:bg-emerald-500/10 border-emerald-200/70 dark:border-emerald-500/25 text-emerald-950 dark:text-emerald-200'
                              : 'bg-stone-50 dark:bg-slate-800/60 border-paper-200 dark:border-slate-700/70 text-ink-700 dark:text-slate-300'
                          }`}
                        >
                          <span className="text-[10px] font-semibold uppercase tracking-wider opacity-75 block mb-0.5">
                            {profile.innovation.evidenceLabel}
                          </span>
                          <p className="leading-relaxed break-words">
                            <MathText text={item.ablation_evidence} />
                          </p>
                        </div>

                        {item.limitations_or_cost && (
                          <div className="min-w-0 rounded-lg px-2.5 py-1.5 bg-stone-50 dark:bg-slate-800/60 border border-stone-200/70 dark:border-slate-700/70 text-ink-600 dark:text-slate-300 break-words">
                            <span className="font-semibold text-ink-700 dark:text-slate-200">
                              {isSurvey ? '适用边界 / 现存瓶颈：' : '代价 / 局限：'}
                            </span>
                            <MathText text={item.limitations_or_cost} />
                          </div>
                        )}
                      </div>

                      {/* 3 Toggleable Linked Action Buttons */}
                      <div className="flex items-center flex-wrap gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() => onLocateClaim(item)}
                          disabled={item.claim_anchors.length === 0 && !item.quote}
                          title={isClaimActive ? '再次点击取消高亮' : '定位并高亮原文出处'}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
                            isClaimActive
                              ? 'bg-indigo-600 text-white shadow-sm ring-2 ring-indigo-400/40'
                              : 'bg-paper-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-500/20 hover:text-indigo-900 dark:hover:text-indigo-200 text-ink-700 dark:text-slate-300'
                          }`}
                        >
                          <Crosshair className="w-3 h-3" />
                          <span>{isSurvey ? '定位原文论述' : '定位声称出处'}</span>
                          {isClaimActive && <X className="w-3 h-3 ml-0.5 opacity-90" />}
                        </button>

                        <button
                          type="button"
                          onClick={() => onLocateAblation(item)}
                          disabled={item.ablation_anchors.length === 0}
                          title={
                            isAblationActive
                              ? '再次点击取消高亮'
                              : profile.innovation.locateEvidenceTooltip
                          }
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
                            isAblationActive
                              ? 'bg-emerald-600 text-white shadow-sm ring-2 ring-emerald-400/40'
                              : 'bg-emerald-50 dark:bg-emerald-500/15 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 text-emerald-800 dark:text-emerald-300'
                          }`}
                        >
                          <FlaskConical className="w-3 h-3" />
                          <span>{profile.innovation.locateEvidenceBtn}</span>
                          {isAblationActive && <X className="w-3 h-3 ml-0.5 opacity-90" />}
                        </button>

                        <button
                          type="button"
                          onClick={() => onHighlightNodes(item)}
                          disabled={item.related_node_ids.length === 0}
                          title={
                            isNodesActive
                              ? `再次点击取消${profile.graph.nodeUnitLabel}高亮`
                              : `在上方图谱中高亮关联${profile.graph.nodeUnitLabel}`
                          }
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
                            isNodesActive
                              ? 'bg-indigo-600 text-white shadow-sm ring-2 ring-indigo-400/40'
                              : 'bg-indigo-50 dark:bg-indigo-500/15 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 text-indigo-800 dark:text-indigo-300'
                          }`}
                        >
                          <GitBranch className="w-3 h-3" />
                          <span>高亮关联{profile.graph.nodeUnitLabel}</span>
                          {item.related_node_ids.length > 0 && !isNodesActive && (
                            <span className="font-mono text-[10px] opacity-75">
                              ({item.related_node_ids.length})
                            </span>
                          )}
                          {isNodesActive && <X className="w-3 h-3 ml-0.5 opacity-90" />}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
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

              <div className="flex items-center gap-2 shrink-0">
                {onReviseSurveyOverview && !isStreaming && (
                  <button
                    type="button"
                    onClick={() => {
                      setTableModalOpen(false);
                      onReviseSurveyOverview();
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-indigo-200 dark:border-indigo-500/40 bg-indigo-50/80 dark:bg-indigo-500/15 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 text-indigo-700 dark:text-indigo-300 text-xs font-medium transition-colors"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    <span>AI 纠错对比表</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setTableModalOpen(false)}
                  className="p-1.5 rounded-lg text-ink-400 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-200/70 dark:hover:bg-slate-800"
                  aria-label="关闭对比表弹窗"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 bg-paper-50/40 dark:bg-slate-950/60">
              {renderMethodFamilyTable(true)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
