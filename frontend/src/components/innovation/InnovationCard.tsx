import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Compass,
  Crosshair,
  FlaskConical,
  GitBranch,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { InnovationItem } from '../../types';
import { INNOVATION_CATEGORY_META, type DomainUiProfile } from '../../lib/domainProfiles';
import { MathText } from '../MathText';
import {
  getFallbackVerificationReason,
  getInnovationLinkState,
  hasInnovationRisk,
} from './innovationUtils';

interface InnovationCardProps {
  item: InnovationItem;
  displayIndex: number;
  isSurvey: boolean;
  profile: DomainUiProfile;
  isExpanded: boolean;
  isSelected: boolean;
  activeHighlightKey: string | null;
  activeNodeGroupKey: string | null;
  registerRef: (el: HTMLDivElement | null) => void;
  onToggleExpand: () => void;
  onLocateClaim: (item: InnovationItem) => void;
  onLocateAblation: (item: InnovationItem) => void;
  onHighlightNodes: (item: InnovationItem) => void;
}

export function InnovationCard({
  item,
  displayIndex,
  isSurvey,
  profile,
  isExpanded,
  isSelected,
  activeHighlightKey,
  activeNodeGroupKey,
  registerRef,
  onToggleExpand,
  onLocateClaim,
  onLocateAblation,
  onHighlightNodes,
}: InnovationCardProps) {
  const isVerified = item.status === 'verified';
  const hasRisk = hasInnovationRisk(item);
  const { isClaimActive, isAblationActive, isNodesActive, hasAnyActiveLink } =
    getInnovationLinkState(item.id, activeHighlightKey, activeNodeGroupKey);

  const reasonText =
    item.verification_reason?.trim() || getFallbackVerificationReason(item, profile);
  const catMeta =
    item.category && INNOVATION_CATEGORY_META[item.category]
      ? INNOVATION_CATEGORY_META[item.category]
      : null;

  const cardFrameClass = hasAnyActiveLink
    ? 'border-accent ring-1 ring-accent/30 shadow-card'
    : isSelected || isExpanded
      ? 'border-accent-border shadow-card'
      : 'border-line-subtle hover:border-line-strong';

  return (
    <div
      ref={registerRef}
      className={`relative min-w-0 overflow-hidden rounded-xl border bg-surface-panel transition-all ${cardFrameClass}`}
    >
      {/* Active linkage accent strip */}
      {hasAnyActiveLink && (
        <div className="absolute inset-y-0 left-0 w-[3px] bg-accent" />
      )}

      {/* Calm, Scannable Summary Header Row */}
      <button
        type="button"
        onClick={onToggleExpand}
        className={`w-full min-h-[48px] px-3.5 py-2.5 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
          hasAnyActiveLink
            ? 'pl-4 bg-accent-soft/55 hover:bg-accent-soft/80'
            : 'hover:bg-surface-canvas/85'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <span className="font-mono pp-tabular text-[11px] font-semibold text-ink-400 shrink-0">
            {String(displayIndex + 1).padStart(2, '0')}
          </span>
          {catMeta && (
            <span className="text-[10.5px] font-medium text-ink-500 bg-surface-subtle px-1.5 py-0.5 rounded whitespace-nowrap shrink-0">
              {catMeta.label}
            </span>
          )}
          <span className="text-[13px] font-semibold text-ink-900 truncate min-w-0">
            <MathText text={item.title} />
          </span>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {hasAnyActiveLink && (
            <span className="hidden sm:inline-flex items-center gap-1 text-[10.5px] font-medium text-accent-ink whitespace-nowrap">
              <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />
              联动中
            </span>
          )}
          {hasRisk && !hasAnyActiveLink && (
            <span
              className="inline-flex items-center text-rose-500/80 dark:text-rose-400/85"
              title={isSurvey ? '含适用边界 / 瓶颈说明' : '含代价 / 局限风险提示'}
            >
              <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
            </span>
          )}
          <span
            className={`inline-flex items-center gap-1 text-[11px] font-medium whitespace-nowrap ${
              isVerified
                ? 'text-teal-700 dark:text-teal-300'
                : isSurvey
                  ? 'text-accent-ink'
                  : 'text-amber-700 dark:text-amber-300'
            }`}
          >
            {isVerified ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : isSurvey ? (
              <Compass className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>
              {isVerified
                ? profile.innovation.verifiedBadgeShort
                : profile.innovation.unverifiedBadgeShort}
            </span>
          </span>
          <ChevronRight
            className={`w-4 h-4 text-ink-400 transition-transform ${
              isExpanded ? 'rotate-90 text-accent' : ''
            }`}
            aria-hidden="true"
          />
        </div>
      </button>

      {/* Expanded Review Body: Generous Whitespace + Claim vs Evidence Contrast Blocks */}
      {isExpanded && (
        <div
          className={`px-4 pb-4 pt-3.5 border-t border-line-subtle space-y-3.5 ${
            hasAnyActiveLink ? 'pl-4.5' : ''
          }`}
        >
          {/* Side-by-side Claim vs Empirical / Ablation Evidence Contrast */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 text-[13px] min-w-0">
            {/* Left Block: Author Claim + Baseline Diff */}
            <div className="min-w-0 rounded-xl bg-surface-canvas/90 border border-line-subtle p-3.5 space-y-2.5 overflow-hidden">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold tracking-wide text-ink-700 dark:text-slate-200">
                  {isSurvey ? '综述核心洞察' : '作者声称'}
                </span>
                <span className="text-[10px] font-mono uppercase tracking-wider text-ink-400 dark:text-slate-500">
                  Claim
                </span>
              </div>
              <p className="text-ink-800 dark:text-slate-200 leading-[1.75] break-words">
                <MathText text={item.claim} disablePlainHeuristics />
              </p>

              {item.diff_from_baseline?.trim() && (
                <div className="pt-2.5 border-t border-paper-200/75 dark:border-slate-700/70 space-y-1">
                  <span className="text-[10.5px] font-medium text-ink-500 dark:text-slate-400 block">
                    {profile.innovation.diffLabel}
                  </span>
                  <p className="text-[12.5px] text-ink-700 dark:text-slate-300 leading-[1.7] break-words">
                    <MathText text={item.diff_from_baseline} disablePlainHeuristics />
                  </p>
                </div>
              )}
            </div>

            {/* Right Block: Empirical / Ablation Evidence + Verification Judgment */}
            <div
              className={`min-w-0 rounded-xl border p-3.5 space-y-2.5 overflow-hidden ${
                isVerified
                  ? 'bg-emerald-50/45 dark:bg-emerald-950/25 border-emerald-200/80 dark:border-emerald-500/30'
                  : isSurvey
                    ? 'bg-violet-50/45 dark:bg-violet-950/25 border-violet-200/80 dark:border-violet-500/30'
                    : 'bg-amber-50/55 dark:bg-amber-950/20 border-amber-200/85 dark:border-amber-500/30'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-[11px] font-semibold tracking-wide ${
                    isVerified
                      ? 'text-emerald-800 dark:text-emerald-200'
                      : isSurvey
                        ? 'text-violet-800 dark:text-violet-200'
                        : 'text-amber-900 dark:text-amber-200'
                  }`}
                >
                  {profile.innovation.evidenceLabel}
                </span>
                <span
                  className={`text-[10px] font-mono uppercase tracking-wider ${
                    isVerified
                      ? 'text-emerald-600/80 dark:text-emerald-400/80'
                      : isSurvey
                        ? 'text-violet-600/80 dark:text-violet-400/80'
                        : 'text-amber-700/80 dark:text-amber-400/80'
                  }`}
                >
                  Evidence
                </span>
              </div>

              <p
                className={`leading-[1.75] break-words ${
                  isVerified
                    ? 'text-emerald-950 dark:text-emerald-100'
                    : 'text-ink-800 dark:text-slate-200'
                }`}
              >
                {item.ablation_evidence?.trim() ? (
                  <MathText text={item.ablation_evidence} disablePlainHeuristics />
                ) : (
                  <span className="italic opacity-75">原文暂未给出独立定量消融证据</span>
                )}
              </p>

              <div
                className={`pt-2.5 border-t space-y-1 ${
                  isVerified
                    ? 'border-emerald-200/70 dark:border-emerald-500/25'
                    : isSurvey
                      ? 'border-violet-200/70 dark:border-violet-500/25'
                      : 'border-amber-200/70 dark:border-amber-500/25'
                }`}
              >
                <span
                  className={`text-[10.5px] font-medium block ${
                    isVerified
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : isSurvey
                        ? 'text-violet-700 dark:text-violet-300'
                        : 'text-amber-800 dark:text-amber-300'
                  }`}
                >
                  {isVerified
                    ? isSurvey
                      ? '文献支撑判定'
                      : '审稿核验依据'
                    : isSurvey
                      ? '开放方向说明'
                      : '待核验原因'}
                </span>
                <p className="text-[12.5px] text-ink-700 dark:text-slate-300 leading-[1.7] break-words">
                  <MathText text={reasonText} disablePlainHeuristics />
                </p>
              </div>
            </div>
          </div>

          {/* Calm Risk / Limitation Callout */}
          {hasRisk && item.limitations_or_cost && (
            <div className="min-w-0 rounded-xl px-3.5 py-2.5 bg-rose-50/40 dark:bg-rose-950/20 border border-rose-200/70 dark:border-rose-500/25 flex items-start gap-2.5 text-[12.5px] text-ink-800 dark:text-slate-200 leading-[1.75]">
              <ShieldAlert className="w-3.5 h-3.5 text-rose-500 dark:text-rose-400 shrink-0 mt-1" />
              <div className="min-w-0 break-words">
                <span className="font-semibold text-rose-900 dark:text-rose-200 mr-1">
                  {isSurvey ? '适用边界 / 现存瓶颈：' : '风险 / 代价提示：'}
                </span>
                <MathText text={item.limitations_or_cost} disablePlainHeuristics />
              </div>
            </div>
          )}

          {/* Linked Action Bar with Clear Active Sync Feedback */}
          <div className="flex items-center flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={() => onLocateClaim(item)}
              disabled={item.claim_anchors.length === 0 && !item.quote}
              aria-pressed={isClaimActive}
              title={isClaimActive ? '正在高亮原文出处，点击取消' : '一键定位并高亮左栏 PDF 原文'}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-medium border transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
                isClaimActive
                  ? 'bg-accent border-accent text-accent-fg shadow-card ring-2 ring-accent/30'
                  : 'bg-surface-panel border-line-subtle hover:border-accent-border hover:bg-accent-soft text-ink-700 hover:text-accent-ink'
              }`}
            >
              {isClaimActive ? (
                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
              ) : (
                <Crosshair className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
              )}
              <span>
                {isClaimActive
                  ? isSurvey
                    ? '已定位原文'
                    : '已定位声称'
                  : isSurvey
                    ? '定位原文论述'
                    : '定位声称出处'}
              </span>
              {isClaimActive && <X className="w-3 h-3 opacity-90" aria-hidden="true" />}
            </button>

            <button
              type="button"
              onClick={() => onLocateAblation(item)}
              disabled={item.ablation_anchors.length === 0}
              aria-pressed={isAblationActive}
              title={
                isAblationActive
                  ? '正在高亮实证证据，点击取消'
                  : profile.innovation.locateEvidenceTooltip
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-medium border transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
                isAblationActive
                  ? 'bg-teal-600 border-teal-600 text-white shadow-card ring-2 ring-teal-500/30'
                  : 'bg-surface-panel border-teal-200/80 dark:border-teal-500/30 hover:bg-teal-50 dark:hover:bg-teal-500/15 text-teal-800 dark:text-teal-300'
              }`}
            >
              {isAblationActive ? (
                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
              ) : (
                <FlaskConical className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" aria-hidden="true" />
              )}
              <span>
                {isAblationActive ? '已定位证据' : profile.innovation.locateEvidenceBtn}
              </span>
              {isAblationActive && <X className="w-3 h-3 opacity-90" aria-hidden="true" />}
            </button>

            <button
              type="button"
              onClick={() => onHighlightNodes(item)}
              disabled={item.related_node_ids.length === 0}
              aria-pressed={isNodesActive}
              title={
                isNodesActive
                  ? `正在高亮图谱${profile.graph.nodeUnitLabel}，点击取消`
                  : `在上方图谱中高亮关联${profile.graph.nodeUnitLabel}`
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-medium border transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
                isNodesActive
                  ? 'bg-accent border-accent text-accent-fg shadow-card ring-2 ring-accent/30'
                  : 'bg-surface-panel border-accent-border hover:bg-accent-soft text-accent-ink'
              }`}
            >
              {isNodesActive ? (
                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
              ) : (
                <GitBranch className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
              )}
              <span>
                {isNodesActive
                  ? `已高亮${profile.graph.nodeUnitLabel}`
                  : `高亮关联${profile.graph.nodeUnitLabel}`}
              </span>
              {item.related_node_ids.length > 0 && !isNodesActive && (
                <span className="font-mono pp-tabular text-[10px] opacity-75">
                  {item.related_node_ids.length}
                </span>
              )}
              {isNodesActive && <X className="w-3 h-3 opacity-90" aria-hidden="true" />}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
