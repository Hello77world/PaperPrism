import { useMemo } from 'react';
import {
  ArrowDownRight,
  ArrowUpLeft,
  Crosshair,
  Flame,
  Snowflake,
  Sparkles,
  X,
} from 'lucide-react';
import type { ArchNode, InnovationItem } from '../../types';
import type { DomainUiProfile } from '../../lib/domainProfiles';
import { containsCjk, MathFormula, MathText, TensorShapeBadge } from '../MathText';
import { classifyFormulaRef, hasMeaningfulShape } from './formulaUtils';
import { DIFF_TAG_STYLE } from './styles';

interface NodeDetailDrawerProps {
  selectedNode: ArchNode;
  allNodes: ArchNode[];
  upstreamNodeIds: Set<string>;
  downstreamNodeIds: Set<string>;
  domainProfile: DomainUiProfile;
  relatedInnovations: InnovationItem[];
  isSelectedNodeLocated: boolean;
  isFullscreen: boolean;
  onClose: () => void;
  onSelectNode: (nodeId: string) => void;
  onLocateNode: (node: ArchNode) => void;
  onSelectInnovation: (innovationId: string) => void;
  onToggleFullscreen: () => void;
}

export function NodeDetailDrawer({
  selectedNode,
  allNodes,
  upstreamNodeIds,
  downstreamNodeIds,
  domainProfile,
  relatedInnovations,
  isSelectedNodeLocated,
  isFullscreen,
  onClose,
  onSelectNode,
  onLocateNode,
  onSelectInnovation,
  onToggleFullscreen,
}: NodeDetailDrawerProps) {
  const formulaRef = useMemo(
    () => classifyFormulaRef(selectedNode.formula_ref),
    [selectedNode.formula_ref]
  );

  const nodeMap = useMemo(() => {
    const map = new Map<string, ArchNode>();
    for (const n of allNodes) map.set(n.id, n);
    return map;
  }, [allNodes]);

  const upstreamNodes = useMemo(
    () =>
      Array.from(upstreamNodeIds)
        .map((id) => nodeMap.get(id))
        .filter((n): n is ArchNode => Boolean(n)),
    [upstreamNodeIds, nodeMap]
  );

  const downstreamNodes = useMemo(
    () =>
      Array.from(downstreamNodeIds)
        .map((id) => nodeMap.get(id))
        .filter((n): n is ArchNode => Boolean(n)),
    [downstreamNodeIds, nodeMap]
  );

  return (
    <div className="absolute top-3 right-3 z-20 w-[340px] max-w-[calc(100%-24px)] max-h-[calc(100%-24px)] flex flex-col rounded-2xl bg-white/[0.98] dark:bg-slate-900/[0.98] border border-paper-300 dark:border-slate-700 shadow-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-paper-200 dark:border-slate-800 flex items-start justify-between gap-2.5 bg-paper-50/85 dark:bg-slate-800/75">
        <div className="min-w-0 flex-1">
          <div className="flex items-center flex-wrap gap-1.5 mb-1.5">
            <span
              className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10.5px] font-semibold whitespace-nowrap shrink-0 ${
                DIFF_TAG_STYLE[selectedNode.diff_tag]?.badge ??
                'bg-slate-100 text-slate-700 border-slate-200'
              }`}
            >
              {domainProfile.graph.diffTags[selectedNode.diff_tag]?.label ??
                DIFF_TAG_STYLE[selectedNode.diff_tag]?.label ??
                selectedNode.diff_tag}
            </span>
            {selectedNode.group && (
              <span className="px-1.5 py-0.5 rounded-md bg-white dark:bg-slate-800 border border-paper-200 dark:border-slate-700 text-[10px] font-medium text-ink-600 dark:text-slate-300 truncate max-w-[155px]">
                {selectedNode.group}
              </span>
            )}
            {domainProfile.isAiCs && selectedNode.param_state === 'trainable' && (
              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-orange-50 dark:bg-orange-500/20 border border-orange-200 dark:border-orange-500/35 text-[10px] font-medium text-orange-700 dark:text-orange-300 whitespace-nowrap shrink-0">
                <Flame className="w-2.5 h-2.5" />
                可训练
              </span>
            )}
            {domainProfile.isAiCs && selectedNode.param_state === 'frozen' && (
              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-sky-50 dark:bg-sky-500/20 border border-sky-200 dark:border-sky-500/35 text-[10px] font-medium text-sky-700 dark:text-sky-300 whitespace-nowrap shrink-0">
                <Snowflake className="w-2.5 h-2.5" />
                冻结
              </span>
            )}
          </div>
          <h4 className="text-sm font-semibold text-ink-900 dark:text-slate-100 leading-snug break-words">
            <MathText text={selectedNode.label} />
          </h4>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-lg text-ink-400 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-200/70 dark:hover:bg-slate-700 shrink-0"
          aria-label="关闭节点详情"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="p-4 overflow-y-auto space-y-3.5 text-xs">
        {/* Upstream / Downstream Path Quick Navigation */}
        {(upstreamNodes.length > 0 || downstreamNodes.length > 0) && (
          <div className="rounded-xl bg-paper-50/90 dark:bg-slate-800/65 border border-paper-200/80 dark:border-slate-700/75 px-3 py-2.5 space-y-2">
            {upstreamNodes.length > 0 && (
              <div>
                <div className="flex items-center gap-1 text-[10px] font-semibold text-sky-700 dark:text-sky-300 mb-1">
                  <ArrowUpLeft className="w-3 h-3" />
                  <span>上游依赖 ({upstreamNodes.length})</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {upstreamNodes.slice(0, 5).map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => onSelectNode(n.id)}
                      className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-sky-200/80 dark:border-sky-500/35 text-[10.5px] text-ink-700 dark:text-slate-200 hover:border-sky-400 dark:hover:border-sky-400 transition-colors max-w-[140px] truncate"
                      title={n.label}
                    >
                      {n.label}
                    </button>
                  ))}
                  {upstreamNodes.length > 5 && (
                    <span className="text-[10px] text-ink-400 dark:text-slate-500 px-1 py-0.5">
                      +{upstreamNodes.length - 5}
                    </span>
                  )}
                </div>
              </div>
            )}
            {downstreamNodes.length > 0 && (
              <div>
                <div className="flex items-center gap-1 text-[10px] font-semibold text-teal-700 dark:text-teal-300 mb-1">
                  <ArrowDownRight className="w-3 h-3" />
                  <span>下游输出 ({downstreamNodes.length})</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {downstreamNodes.slice(0, 5).map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => onSelectNode(n.id)}
                      className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-teal-200/80 dark:border-teal-500/35 text-[10.5px] text-ink-700 dark:text-slate-200 hover:border-teal-400 dark:hover:border-teal-400 transition-colors max-w-[140px] truncate"
                      title={n.label}
                    >
                      {n.label}
                    </button>
                  ))}
                  {downstreamNodes.length > 5 && (
                    <span className="text-[10px] text-ink-400 dark:text-slate-500 px-1 py-0.5">
                      +{downstreamNodes.length - 5}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {formulaRef && (
          <div className="rounded-xl bg-indigo-50/55 dark:bg-indigo-500/15 border border-indigo-200/70 dark:border-indigo-500/30 px-3 py-2.5 overflow-x-auto">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-indigo-700/80 dark:text-indigo-300 mb-1">
              {formulaRef.title}
            </div>
            <div className="text-[12.5px] text-ink-900 dark:text-slate-100 leading-relaxed">
              {formulaRef.renderAsMath ? (
                <MathFormula expr={formulaRef.text} />
              ) : (
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded-md bg-white/90 dark:bg-slate-800/90 border border-indigo-200/75 dark:border-indigo-500/35 text-[12px] font-medium text-indigo-900 dark:text-indigo-200 ${
                    containsCjk(formulaRef.text) ? 'font-sans' : 'font-mono'
                  }`}
                >
                  {formulaRef.text}
                </span>
              )}
            </div>
          </div>
        )}

        {hasMeaningfulShape(selectedNode.in_shape, selectedNode.out_shape) && (
          <div className="rounded-xl bg-paper-50 dark:bg-slate-800/75 border border-paper-200 dark:border-slate-700/80 px-3 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-ink-400 dark:text-slate-400 mb-1">
              {domainProfile.graph.shapeStripTitle}
            </div>
            <TensorShapeBadge
              inShape={selectedNode.in_shape}
              outShape={selectedNode.out_shape}
            />
          </div>
        )}

        <div>
          <div className="text-[11px] font-semibold text-ink-700 dark:text-slate-300 mb-1">
            {domainProfile.isSurvey ? '分支要点' : '核心作用'}
          </div>
          <p className="text-ink-700 dark:text-slate-300 leading-relaxed break-words">
            <MathText text={selectedNode.summary} />
          </p>
        </div>

        {selectedNode.details && (
          <div>
            <div className="text-[11px] font-semibold text-ink-700 dark:text-slate-300 mb-1">
              {domainProfile.isSurvey ? '代表工作与细节说明' : '实现细节与公式推导'}
            </div>
            <p className="text-ink-600 dark:text-slate-300 leading-relaxed whitespace-pre-line break-words">
              <MathText text={selectedNode.details} />
            </p>
          </div>
        )}

        {relatedInnovations.length > 0 && (
          <div>
            <div className="text-[11px] font-semibold text-ink-700 dark:text-slate-300 mb-1.5 flex items-center gap-1">
              <Sparkles className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
              <span>{domainProfile.isSurvey ? '关联综述洞察' : '关联创新点'}</span>
            </div>
            <div className="space-y-1.5">
              {relatedInnovations.map((inn) => (
                <button
                  key={inn.id}
                  type="button"
                  onClick={() => {
                    if (isFullscreen) onToggleFullscreen();
                    onSelectInnovation(inn.id);
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg bg-indigo-50/70 dark:bg-indigo-500/15 hover:bg-indigo-100/80 dark:hover:bg-indigo-500/25 border border-indigo-200/70 dark:border-indigo-500/30 text-[11px] font-medium text-indigo-900 dark:text-indigo-200 transition-colors break-words"
                >
                  <MathText text={inn.title} />
                </button>
              ))}
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => {
            if (isFullscreen) onToggleFullscreen();
            onLocateNode(selectedNode);
          }}
          disabled={selectedNode.anchor_ids.length === 0 && !selectedNode.quote}
          title={isSelectedNodeLocated ? '再次点击取消原文高亮' : '定位并高亮左栏 PDF 原文'}
          className={`w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl font-medium text-xs transition-all disabled:opacity-45 disabled:cursor-not-allowed ${
            isSelectedNodeLocated
              ? 'bg-indigo-600 hover:bg-indigo-700 text-white ring-2 ring-indigo-400/40'
              : 'bg-ink-900 dark:bg-indigo-600 hover:bg-ink-700 dark:hover:bg-indigo-500 text-white'
          }`}
        >
          {isSelectedNodeLocated ? (
            <>
              <X className="w-3.5 h-3.5" />
              <span>已高亮原文（点击取消）</span>
            </>
          ) : (
            <>
              <Crosshair className="w-3.5 h-3.5" />
              <span>定位原文出处</span>
              {selectedNode.anchor_ids.length > 0 && (
                <span className="font-mono text-[10px] text-white/75">
                  ({selectedNode.anchor_ids.length})
                </span>
              )}
            </>
          )}
        </button>
      </div>
    </div>
  );
}
