import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownUp,
  ArrowLeft,
  ArrowLeftRight,
  ChevronRight,
  FoldHorizontal,
  ImageDown,
  Loader2,
  Maximize2,
  Minimize2,
  UnfoldHorizontal,
} from 'lucide-react';
import type { ArchitectureGraph, DiffTag } from '../../types';
import { DIAGRAM_MODE_LABELS, type DomainUiProfile } from '../../lib/domainProfiles';
import { DIFF_TAG_STYLE, getEdgeStrokeColor } from './styles';
import type { LayoutDirection, MacroGroup } from './types';

interface GraphToolbarProps {
  graph: ArchitectureGraph;
  domainProfile: DomainUiProfile;
  effectiveOuterDir: LayoutDirection;
  allExpanded: boolean;
  isFullscreen: boolean;
  isDark: boolean;
  exportingFormat: 'svg' | 'png' | null;
  drilldownGroup: MacroGroup | null;
  showStageNav: boolean;
  macroGroups: MacroGroup[];
  expandedGroupIds: Set<string>;
  selectedTraceSummary?: { upstreamCount: number; downstreamCount: number } | null;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  onToggleDirection: (dir: LayoutDirection) => void;
  onExport: (format: 'svg' | 'png') => void;
  onToggleFullscreen: () => void;
  onExitDrilldown: () => void;
  onJumpToStage: (groupId: string) => void;
  onClearSelection?: () => void;
}

export function GraphToolbar({
  graph,
  domainProfile,
  effectiveOuterDir,
  allExpanded,
  isFullscreen,
  isDark,
  exportingFormat,
  drilldownGroup,
  showStageNav,
  macroGroups,
  expandedGroupIds,
  selectedTraceSummary,
  onExpandAll,
  onCollapseAll,
  onToggleDirection,
  onExport,
  onToggleFullscreen,
  onExitDrilldown,
  onJumpToStage,
  onClearSelection,
}: GraphToolbarProps) {
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as globalThis.Node)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [exportMenuOpen]);

  const flowColor = getEdgeStrokeColor('flow', isDark);
  const skipColor = getEdgeStrokeColor('skip', isDark);
  const crossColor = getEdgeStrokeColor('cross', isDark);
  const lossColor = getEdgeStrokeColor('loss', isDark);

  return (
    <>
      {/* Primary Toolbar */}
      <div className="shrink-0 px-3.5 py-2 bg-white/95 dark:bg-slate-900/95 border-b border-paper-200 dark:border-slate-800 flex items-center justify-between gap-2 z-20 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-ink-900 dark:text-slate-100 truncate max-w-[210px]">
            {graph.diagram_title || domainProfile.graph.defaultTitle}
          </span>
          <span className="px-2 py-0.5 rounded-full bg-paper-100 dark:bg-slate-800 border border-paper-200 dark:border-slate-700 text-[10px] font-medium text-ink-600 dark:text-slate-300 shrink-0 whitespace-nowrap hidden sm:inline-flex">
            {DIAGRAM_MODE_LABELS[graph.diagram_mode] || graph.diagram_mode}
          </span>
          {selectedTraceSummary && onClearSelection && (
            <button
              type="button"
              onClick={onClearSelection}
              title="当前已开启上下游链路高亮，点击恢复全图"
              className="hidden md:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-500/20 border border-indigo-200/80 dark:border-indigo-500/40 text-[10px] font-medium text-indigo-700 dark:text-indigo-200 hover:bg-indigo-100 dark:hover:bg-indigo-500/30 transition-colors whitespace-nowrap shrink-0"
            >
              <span>
                链路聚焦 · 上游 {selectedTraceSummary.upstreamCount} / 下游{' '}
                {selectedTraceSummary.downstreamCount}
              </span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={allExpanded ? onCollapseAll : onExpandAll}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors whitespace-nowrap ${
              allExpanded
                ? 'border-indigo-300 dark:border-indigo-500/50 bg-indigo-50/90 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-200 hover:bg-indigo-100 dark:hover:bg-indigo-500/30'
                : 'border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 text-ink-700 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-700'
            }`}
            title={
              allExpanded
                ? '将所有模块收起为宏观阶段总结大块'
                : '展开所有阶段块查看全部内部细分模块'
            }
          >
            {allExpanded ? (
              <>
                <FoldHorizontal className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                <span>收起阶段</span>
              </>
            ) : (
              <>
                <UnfoldHorizontal className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                <span>全部展开</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => onToggleDirection(effectiveOuterDir)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-[11px] font-medium text-ink-700 dark:text-slate-200 transition-colors whitespace-nowrap"
            title="切换横向(LR) / 纵向(TB)外层排布方向"
          >
            {effectiveOuterDir === 'LR' ? (
              <>
                <ArrowLeftRight className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                <span className="hidden md:inline">横向 LR</span>
              </>
            ) : (
              <>
                <ArrowDownUp className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                <span className="hidden md:inline">纵向 TB</span>
              </>
            )}
          </button>

          <div ref={exportMenuRef} className="relative">
            <button
              type="button"
              disabled={Boolean(exportingFormat)}
              onClick={() => setExportMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-[11px] font-medium text-ink-700 dark:text-slate-200 disabled:opacity-55 transition-colors whitespace-nowrap"
              title="导出高清矢量 SVG 或 2x PNG 图谱"
            >
              {exportingFormat ? (
                <Loader2 className="w-3 h-3 animate-spin text-indigo-600 dark:text-indigo-400" />
              ) : (
                <ImageDown className="w-3 h-3" />
              )}
              <span className="hidden sm:inline">
                {exportingFormat ? '导出中...' : '导出图'}
              </span>
            </button>
            {exportMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-36 rounded-xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 shadow-lg py-1 z-30 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    onExport('svg');
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-paper-100 dark:hover:bg-slate-800 text-ink-800 dark:text-slate-200 font-medium"
                >
                  导出矢量 SVG
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    onExport('png');
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-paper-100 dark:hover:bg-slate-800 text-ink-800 dark:text-slate-200 font-medium"
                >
                  导出高清 PNG (2x)
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleFullscreen}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-[11px] font-medium text-ink-700 dark:text-slate-200 transition-colors whitespace-nowrap"
            title={isFullscreen ? '退出全屏 (Esc)' : '全屏大视野查看与交互架构图'}
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="w-3 h-3" />
                <span>退出全屏</span>
              </>
            ) : (
              <>
                <Maximize2 className="w-3 h-3" />
                <span className="hidden sm:inline">全屏</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Compact Secondary Legend Bar */}
      <div className="shrink-0 px-3.5 py-1.5 bg-paper-50/95 dark:bg-slate-900/75 border-b border-paper-200/80 dark:border-slate-800/90 flex items-center justify-between flex-wrap gap-x-4 gap-y-1 text-[10.5px] text-ink-500 dark:text-slate-400 z-10">
        <div className="flex items-center flex-wrap gap-x-3.5 gap-y-1">
          <span
            className="inline-flex items-center gap-1.5 whitespace-nowrap cursor-help"
            title={`${domainProfile.graph.edgeLegends.flow}：模块之间的主干数据或逻辑传递`}
          >
            <svg width="20" height="8" viewBox="0 0 20 8" aria-hidden="true">
              <line x1="0" y1="4" x2="20" y2="4" stroke={flowColor} strokeWidth="2.2" />
            </svg>
            {domainProfile.graph.edgeLegends.flow}
          </span>
          <span
            className="inline-flex items-center gap-1.5 whitespace-nowrap cursor-help"
            title={`${domainProfile.graph.edgeLegends.skip}：跨层残差、跳跃连接或反馈回路`}
          >
            <svg width="20" height="8" viewBox="0 0 20 8" aria-hidden="true">
              <line
                x1="0"
                y1="4"
                x2="20"
                y2="4"
                stroke={skipColor}
                strokeWidth="1.8"
                strokeDasharray="4 3"
              />
            </svg>
            {domainProfile.graph.edgeLegends.skip}
          </span>
          <span
            className="inline-flex items-center gap-1.5 whitespace-nowrap cursor-help"
            title={`${domainProfile.graph.edgeLegends.cross}：跨分支交互、条件引导或特征融合`}
          >
            <svg width="20" height="8" viewBox="0 0 20 8" aria-hidden="true">
              <line
                x1="0"
                y1="4"
                x2="20"
                y2="4"
                stroke={crossColor}
                strokeWidth="1.8"
                strokeDasharray="2.5 2.5"
              />
            </svg>
            {domainProfile.graph.edgeLegends.cross}
          </span>
          <span
            className="inline-flex items-center gap-1.5 whitespace-nowrap cursor-help"
            title={`${domainProfile.graph.edgeLegends.loss}：监督约束、优化目标或评估指标链路`}
          >
            <svg width="20" height="8" viewBox="0 0 20 8" aria-hidden="true">
              <line
                x1="0"
                y1="4"
                x2="20"
                y2="4"
                stroke={lossColor}
                strokeWidth="1.8"
                strokeDasharray="3.5 3.5"
              />
            </svg>
            {domainProfile.graph.edgeLegends.loss}
          </span>
        </div>

        <div className="flex items-center flex-wrap gap-2.5 text-[10px]">
          {(['proposed', 'modified', 'io', 'backbone', 'loss'] as DiffTag[]).map((tag) => {
            const semantic = domainProfile.graph.diffTags[tag];
            return (
              <span
                key={tag}
                title={`${semantic.label}：${semantic.desc}`}
                className="inline-flex items-center gap-1 whitespace-nowrap cursor-help hover:text-ink-900 dark:hover:text-slate-200 transition-colors"
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: DIFF_TAG_STYLE[tag].dotColor }}
                />
                <span className="border-b border-dotted border-slate-400/60 dark:border-slate-500/60">
                  {semantic.label}
                </span>
              </span>
            );
          })}
        </div>
      </div>

      {/* Drill-down Breadcrumb */}
      {drilldownGroup && (
        <div className="shrink-0 px-3.5 py-1.5 bg-indigo-50/90 dark:bg-indigo-950/55 border-b border-indigo-200/80 dark:border-indigo-500/35 flex items-center justify-between gap-2 text-xs z-10">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={onExitDrilldown}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 hover:bg-indigo-100/70 dark:hover:bg-slate-700 border border-indigo-200 dark:border-indigo-500/40 text-indigo-700 dark:text-indigo-200 text-[11px] font-medium transition-colors shrink-0"
            >
              <ArrowLeft className="w-3 h-3" />
              <span>返回总览</span>
            </button>
            <span className="text-ink-400 dark:text-slate-500 text-[11px] hidden sm:inline">
              全局总览
            </span>
            <ChevronRight className="w-3.5 h-3.5 text-ink-400 dark:text-slate-500 shrink-0 hidden sm:inline" />
            <span className="font-semibold text-indigo-950 dark:text-indigo-100 truncate">
              {drilldownGroup.label}
            </span>
            <span className="font-mono text-[10.5px] text-indigo-700/80 dark:text-indigo-300/80 shrink-0">
              ({drilldownGroup.nodes.length} 个子{domainProfile.graph.nodeUnitLabel})
            </span>
          </div>
          <span className="text-[10.5px] text-indigo-700/75 dark:text-indigo-300/75 hidden md:inline shrink-0">
            独立子图钻取视图 · 按 Esc 返回
          </span>
        </div>
      )}

      {/* Stage Quick-Jump Navigation Strip */}
      {showStageNav && !drilldownGroup && macroGroups.length >= 2 && (
        <div className="shrink-0 px-3.5 py-1.5 bg-white/85 dark:bg-slate-900/85 border-b border-paper-200/75 dark:border-slate-800 flex items-center gap-1.5 overflow-x-auto z-10">
          <span className="text-[10.5px] font-medium text-ink-400 dark:text-slate-500 shrink-0 whitespace-nowrap mr-0.5">
            阶段定位:
          </span>
          {macroGroups.map((grp, idx) => {
            const isExp = expandedGroupIds.has(grp.groupId);
            return (
              <button
                key={grp.groupId}
                type="button"
                onClick={() => onJumpToStage(grp.groupId)}
                title={`点击定位到「${grp.label}」（${grp.nodes.length} 个子${domainProfile.graph.nodeUnitLabel}）`}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10.5px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  isExp
                    ? 'bg-indigo-50 dark:bg-indigo-500/20 border-indigo-300 dark:border-indigo-500/50 text-indigo-800 dark:text-indigo-200'
                    : 'bg-paper-50 dark:bg-slate-800/80 border-paper-200 dark:border-slate-700 text-ink-600 dark:text-slate-300 hover:border-indigo-300 dark:hover:border-indigo-500/50 hover:text-indigo-700 dark:hover:text-indigo-300'
                }`}
              >
                <span className="font-mono text-[10px] opacity-75">{idx + 1}.</span>
                <span className="max-w-[140px] truncate">{grp.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
