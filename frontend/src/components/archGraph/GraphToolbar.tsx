import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownUp,
  ArrowLeft,
  ArrowLeftRight,
  ChevronRight,
  FoldHorizontal,
  ImageDown,
  Info,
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
  const [legendOpen, setLegendOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const legendRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!exportMenuOpen && !legendOpen) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as globalThis.Node;
      if (exportMenuOpen && exportMenuRef.current && !exportMenuRef.current.contains(target)) {
        setExportMenuOpen(false);
      }
      if (legendOpen && legendRef.current && !legendRef.current.contains(target)) {
        setLegendOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setExportMenuOpen(false);
        setLegendOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [exportMenuOpen, legendOpen]);

  const flowColor = getEdgeStrokeColor('flow', isDark);
  const skipColor = getEdgeStrokeColor('skip', isDark);
  const crossColor = getEdgeStrokeColor('cross', isDark);
  const lossColor = getEdgeStrokeColor('loss', isDark);

  return (
    <>
      {/* Unified Slim Primary Toolbar (Legend folded into Popover to reclaim canvas height) */}
      <div className="shrink-0 px-3.5 py-2 bg-surface-panel/95 border-b border-line-subtle flex items-center justify-between gap-2 z-20 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-ink-900 truncate max-w-[220px]">
            {graph.diagram_title || domainProfile.graph.defaultTitle}
          </span>
          <span className="px-2 py-0.5 rounded-full bg-surface-subtle border border-line-subtle text-[10px] font-medium text-ink-600 shrink-0 whitespace-nowrap hidden sm:inline-flex">
            {DIAGRAM_MODE_LABELS[graph.diagram_mode] || graph.diagram_mode}
          </span>
          {selectedTraceSummary && onClearSelection && (
            <button
              type="button"
              onClick={onClearSelection}
              title="当前已开启上下游链路高亮，点击恢复全图"
              className="hidden md:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-accent-soft border border-accent-border text-[10px] font-medium text-accent-ink hover:bg-accent hover:text-accent-fg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span className="pp-tabular">
                链路聚焦 · 上游 {selectedTraceSummary.upstreamCount} / 下游{' '}
                {selectedTraceSummary.downstreamCount}
              </span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={allExpanded ? onCollapseAll : onExpandAll}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              allExpanded
                ? 'border-accent-border bg-accent-soft text-accent-ink hover:bg-accent hover:text-accent-fg'
                : 'border-transparent text-ink-600 hover:text-ink-900 hover:bg-surface-subtle'
            }`}
            title={
              allExpanded
                ? '将所有模块收起为宏观阶段总结大块'
                : '展开所有阶段块查看全部内部细分模块'
            }
          >
            {allExpanded ? (
              <>
                <FoldHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                <span>收起阶段</span>
              </>
            ) : (
              <>
                <UnfoldHorizontal className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                <span>全部展开</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => onToggleDirection(effectiveOuterDir)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-ink-600 hover:text-ink-900 hover:bg-surface-subtle transition-colors whitespace-nowrap cursor-pointer"
            title="切换横向(LR) / 纵向(TB)外层排布方向"
          >
            {effectiveOuterDir === 'LR' ? (
              <>
                <ArrowLeftRight className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                <span className="hidden md:inline">横向 LR</span>
              </>
            ) : (
              <>
                <ArrowDownUp className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                <span className="hidden md:inline">纵向 TB</span>
              </>
            )}
          </button>

          {/* Compact Legend Popover Button */}
          <div ref={legendRef} className="relative">
            <button
              type="button"
              onClick={() => setLegendOpen((v) => !v)}
              aria-expanded={legendOpen}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                legendOpen
                  ? 'bg-accent-soft text-accent-ink'
                  : 'text-ink-600 hover:text-ink-900 hover:bg-surface-subtle'
              }`}
              title="查看连线与节点语义图例"
            >
              <Info className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden md:inline">图例</span>
            </button>

            {legendOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-72 rounded-2xl bg-surface-elevated border border-line-strong shadow-popover p-3.5 z-30 space-y-3 text-[11px]">
                <div className="space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-ink-400">
                    连线语义
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-ink-700">
                    <span className="inline-flex items-center gap-1.5">
                      <svg width="20" height="8" viewBox="0 0 20 8" aria-hidden="true">
                        <line x1="0" y1="4" x2="20" y2="4" stroke={flowColor} strokeWidth="2.2" />
                      </svg>
                      {domainProfile.graph.edgeLegends.flow}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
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
                    <span className="inline-flex items-center gap-1.5">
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
                    <span className="inline-flex items-center gap-1.5">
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
                </div>

                <div className="pt-2.5 border-t border-line-subtle space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-ink-400">
                    节点属性
                  </div>
                  <div className="space-y-1">
                    {(['proposed', 'modified', 'io', 'backbone', 'loss'] as DiffTag[]).map((tag) => {
                      const semantic = domainProfile.graph.diffTags[tag];
                      return (
                        <div key={tag} className="flex items-start gap-2">
                          <span
                            className="w-2 h-2 rounded-full shrink-0 mt-1"
                            style={{ backgroundColor: DIFF_TAG_STYLE[tag].dotColor }}
                          />
                          <div className="min-w-0 leading-snug">
                            <span className="font-semibold text-ink-800">{semantic.label}</span>
                            <span className="text-ink-400"> — {semantic.desc}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div ref={exportMenuRef} className="relative">
            <button
              type="button"
              disabled={Boolean(exportingFormat)}
              onClick={() => setExportMenuOpen((v) => !v)}
              aria-expanded={exportMenuOpen}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-ink-600 hover:text-ink-900 hover:bg-surface-subtle disabled:opacity-55 transition-colors whitespace-nowrap cursor-pointer"
              title="导出高清矢量 SVG 或 2x PNG 图谱"
            >
              {exportingFormat ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" aria-hidden="true" />
              ) : (
                <ImageDown className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">
                {exportingFormat ? '导出中...' : '导出图'}
              </span>
            </button>
            {exportMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-40 rounded-xl bg-surface-elevated border border-line-strong shadow-popover p-1.5 z-30 text-xs space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    onExport('svg');
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-surface-subtle text-ink-800 font-medium cursor-pointer"
                >
                  导出矢量 SVG
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    onExport('png');
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-surface-subtle text-ink-800 font-medium cursor-pointer"
                >
                  导出高清 PNG (2x)
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleFullscreen}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-ink-600 hover:text-ink-900 hover:bg-surface-subtle transition-colors whitespace-nowrap cursor-pointer"
            title={isFullscreen ? '退出全屏 (Esc)' : '全屏大视野查看与交互架构图'}
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>退出全屏</span>
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">全屏</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Drill-down Breadcrumb */}
      {drilldownGroup && (
        <div className="shrink-0 px-3.5 py-1.5 bg-accent-soft border-b border-accent-border flex items-center justify-between gap-2 text-xs z-10">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={onExitDrilldown}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface-panel hover:bg-accent hover:text-accent-fg border border-accent-border text-accent-ink text-[11px] font-medium transition-colors shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-3 h-3" aria-hidden="true" />
              <span>返回总览</span>
            </button>
            <span className="text-ink-400 text-[11px] hidden sm:inline">
              全局总览
            </span>
            <ChevronRight className="w-3.5 h-3.5 text-ink-400 shrink-0 hidden sm:inline" aria-hidden="true" />
            <span className="font-semibold text-accent-ink truncate">
              {drilldownGroup.label}
            </span>
            <span className="font-mono pp-tabular text-[10.5px] text-accent-ink/80 shrink-0">
              ({drilldownGroup.nodes.length} 个子{domainProfile.graph.nodeUnitLabel})
            </span>
          </div>
          <span className="text-[10.5px] text-accent-ink/75 hidden md:inline shrink-0">
            独立子图钻取视图 · 按 Esc 返回
          </span>
        </div>
      )}

      {/* Stage Quick-Jump Navigation Strip */}
      {showStageNav && !drilldownGroup && macroGroups.length >= 2 && (
        <div className="shrink-0 px-3.5 py-1.5 bg-surface-panel/90 border-b border-line-subtle flex items-center gap-1.5 overflow-x-auto z-10">
          <span className="text-[10.5px] font-medium text-ink-400 shrink-0 whitespace-nowrap mr-0.5">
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
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10.5px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isExp
                    ? 'bg-accent-soft border-accent-border text-accent-ink'
                    : 'bg-surface-canvas border-line-subtle text-ink-600 hover:border-accent-border hover:text-accent-ink'
                }`}
              >
                <span className="font-mono pp-tabular text-[10px] opacity-75">{idx + 1}.</span>
                <span className="max-w-[140px] truncate">{grp.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
