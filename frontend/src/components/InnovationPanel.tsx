import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Crosshair,
  FlaskConical,
  GitBranch,
  HelpCircle,
  Info,
  Loader2,
  Wand2,
  X,
} from 'lucide-react';
import type { InnovationItem } from '../types';
import { getDomainProfile, type DomainUiProfile } from '../lib/domainProfiles';
import { MathText } from './MathText';

interface InnovationPanelProps {
  innovations: InnovationItem[];
  domain?: string | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
  selectedInnovationId: string | null;
  activeHighlightKey: string | null;
  activeNodeGroupKey: string | null;
  onLocateClaim: (item: InnovationItem) => void;
  onLocateAblation: (item: InnovationItem) => void;
  onHighlightNodes: (item: InnovationItem) => void;
  onReviseInnovations?: () => void;
  isStreaming: boolean;
}

function getFallbackVerificationReason(item: InnovationItem, profile: DomainUiProfile): string {
  if (item.status === 'verified') {
    return item.ablation_evidence
      ? `论文给出了定量或独立对照证据（${item.ablation_evidence.slice(0, 60)}${item.ablation_evidence.length > 60 ? '…' : ''}），可点击下方「${profile.innovation.locateEvidenceBtn}」核对。`
      : profile.innovation.fallbackVerifiedDesc;
  }
  return profile.innovation.fallbackUnverifiedDesc;
}

export function InnovationPanel({
  innovations,
  domain,
  collapsed,
  onToggleCollapse,
  selectedInnovationId,
  activeHighlightKey,
  activeNodeGroupKey,
  onLocateClaim,
  onLocateAblation,
  onHighlightNodes,
  onReviseInnovations,
  isStreaming,
}: InnovationPanelProps) {
  const profile = getDomainProfile(domain);
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [helpOpen, setHelpOpen] = useState(false);
  // Default: ALL innovation items collapsed into compact single-line rows!
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const listSig = innovations.map((i) => i.id).join(',');
  useEffect(() => {
    setExpandedIds(new Set());
  }, [listSig]);

  // Auto-expand & scroll when externally selected (e.g. clicking related innovation from ArchGraph)
  useEffect(() => {
    if (!selectedInnovationId) return;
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
  }, [selectedInnovationId, collapsed]);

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

  return (
    <div className="h-full min-w-0 flex flex-col bg-white dark:bg-slate-900 overflow-hidden relative">
      {/* Header */}
      <div
        onClick={onToggleCollapse}
        className="h-10 shrink-0 px-3.5 bg-paper-50/90 dark:bg-slate-900 border-b border-paper-200 dark:border-slate-800 flex items-center justify-between gap-2 cursor-pointer hover:bg-paper-100/70 dark:hover:bg-slate-800/70 transition-colors select-none"
      >
        <div className="flex items-center gap-2 min-w-0">
          <FlaskConical className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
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
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-[10px] font-medium text-amber-800 dark:text-amber-300 whitespace-nowrap shrink-0">
              <AlertTriangle className="w-2.5 h-2.5" />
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
            <span>什么是实证/待核验</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onReviseInnovations && !isStreaming && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onReviseInnovations();
              }}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-indigo-300 dark:hover:border-indigo-500/60 hover:text-indigo-700 dark:hover:text-indigo-300 text-[10.5px] font-medium text-ink-600 dark:text-slate-300 transition-colors whitespace-nowrap"
              title="AI 局部纠错：修正创新点描述、核验状态或补充遗漏创新点"
            >
              <Wand2 className="w-3 h-3" />
              <span>AI 纠错</span>
            </button>
          )}
          {!collapsed && innovations.length > 0 && (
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
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-100/90 dark:bg-amber-500/25 text-amber-900 dark:text-amber-200 font-semibold text-[10.5px] mr-1.5">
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
          {innovations.length === 0 ? (
            <div className="h-full flex items-center justify-center py-6 text-xs text-ink-400 dark:text-slate-500 gap-2">
              {isStreaming ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400" />
                  <span>{profile.innovation.streamingMsg}</span>
                </>
              ) : (
                <span>暂无创新点 / 核验数据</span>
              )}
            </div>
          ) : (
            innovations.map((item, idx) => {
              const isVerified = item.status === 'verified';
              const isExpanded = expandedIds.has(item.id);
              const isSelected = item.id === selectedInnovationId;
              const isClaimActive = activeHighlightKey === `claim:${item.id}`;
              const isAblationActive = activeHighlightKey === `ablation:${item.id}`;
              const isNodesActive = activeNodeGroupKey === `inn-nodes:${item.id}`;
              const reasonText =
                item.verification_reason?.trim() || getFallbackVerificationReason(item, profile);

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
                      <span className="text-[13px] font-semibold text-ink-900 dark:text-slate-100 truncate min-w-0">
                        <MathText text={item.title} />
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold border whitespace-nowrap ${
                          isVerified
                            ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/35'
                            : 'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-500/35'
                        }`}
                      >
                        {isVerified ? (
                          <>
                            <CheckCircle2 className="w-3 h-3" />
                            {profile.innovation.verifiedBadge}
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
                      {/* Verification Reason Callout */}
                      <div
                        className={`min-w-0 rounded-lg px-2.5 py-2 border text-xs flex items-start gap-2 ${
                          isVerified
                            ? 'bg-emerald-50/40 dark:bg-emerald-500/10 border-emerald-200/60 dark:border-emerald-500/25 text-emerald-950 dark:text-emerald-200'
                            : 'bg-amber-50/85 dark:bg-amber-500/15 border-amber-300/80 dark:border-amber-500/35 text-amber-950 dark:text-amber-200'
                        }`}
                      >
                        <Info
                          className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                            isVerified
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        />
                        <div className="min-w-0 leading-relaxed break-words">
                          <span className="font-semibold">
                            {isVerified ? '核验依据：' : '未验证原因：'}
                          </span>
                          <MathText text={reasonText} />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 text-xs min-w-0">
                        <div className="min-w-0 rounded-lg bg-paper-50 dark:bg-slate-800/70 px-2.5 py-2 border border-paper-200/60 dark:border-slate-700/70 overflow-hidden">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-400 dark:text-slate-400 block mb-0.5">
                            作者声称 (Claim)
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
                              代价 / 局限：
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
                          title={isClaimActive ? '再次点击取消高亮' : '定位并高亮作者声称原文'}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
                            isClaimActive
                              ? 'bg-indigo-600 text-white shadow-sm ring-2 ring-indigo-400/40'
                              : 'bg-paper-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-500/20 hover:text-indigo-900 dark:hover:text-indigo-200 text-ink-700 dark:text-slate-300'
                          }`}
                        >
                          <Crosshair className="w-3 h-3" />
                          <span>定位声称出处</span>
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
            })
          )}
        </div>
      )}
    </div>
  );
}
