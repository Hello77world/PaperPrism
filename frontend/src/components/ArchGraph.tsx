import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from '@xyflow/react';
import { X } from 'lucide-react';
import type { ArchitectureGraph } from '../types';
import { DEFAULT_GRAPH_SETTINGS } from '../lib/settings';
import {
  buildArchitectureSvgString,
  downloadArchitecturePng,
  downloadArchitectureSvg,
} from '../lib/exportGraphImage';
import { getEffectiveUiProfile } from '../lib/domainProfiles';
import { isPaneResizing, PANE_RESIZE_END_EVENT } from '../hooks/useWorkbenchLayout';
import { AcademicEdge } from './archGraph/edges/AcademicEdge';
import { buildMacroGroups, computeUpstreamDownstreamGraph } from './archGraph/graphAnalysis';
import { GraphEmptyState } from './archGraph/GraphEmptyState';
import { GraphToolbar } from './archGraph/GraphToolbar';
import { layoutProgressiveGraph } from './archGraph/layout';
import { NodeDetailDrawer } from './archGraph/NodeDetailDrawer';
import { ArchNodeCard } from './archGraph/nodes/ArchNodeCard';
import { MacroSummaryCard } from './archGraph/nodes/MacroSummaryCard';
import { ZoneGroupCard } from './archGraph/nodes/ZoneGroupCard';
import type {
  AcademicEdgeType,
  ArchGraphProps,
  CombinedFlowNode,
  LayoutDirection,
  LayoutResult,
  MacroGroup,
  NodeTraceRole,
} from './archGraph/types';

const nodeTypes = {
  archNode: ArchNodeCard,
  zoneNode: ZoneGroupCard,
  macroSummaryNode: MacroSummaryCard,
};

const edgeTypes = {
  academicEdge: AcademicEdge,
};

interface ArchCanvasBodyProps extends ArchGraphProps {
  manualDirection: LayoutDirection | null;
  onToggleDirection: (currentEffectiveDir: LayoutDirection) => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  expandedGroupIds: Set<string>;
  onExpandGroup: (groupId: string) => void;
  onCollapseGroup: (groupId: string) => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  drilldownGroupId: string | null;
  onDrilldownGroup: (groupId: string) => void;
  onExitDrilldown: () => void;
  lastFocusedGroupId: string | null;
  focusTrigger: number;
  graphIdentity: string;
}

function ArchGraphInner({
  graph,
  domain,
  paperType,
  innovations,
  highlightedNodeIds,
  selectedNodeId,
  activeHighlightKey,
  onSelectNode,
  onLocateNode,
  onSelectInnovation,
  graphSettings,
  isStreaming,
  elapsedText,
  stageMessage,
  stoppedManually = false,
  canResumePartial = false,
  onResumeAnalysis,
  onRestartAnalysis,
  onOpenSettings,
  isDark = false,
  manualDirection,
  onToggleDirection,
  isFullscreen,
  onToggleFullscreen,
  expandedGroupIds,
  onExpandGroup,
  onCollapseGroup,
  onExpandAll,
  onCollapseAll,
  drilldownGroupId,
  onDrilldownGroup,
  onExitDrilldown,
  lastFocusedGroupId,
  focusTrigger,
  graphIdentity,
}: ArchCanvasBodyProps) {
  const { fitView } = useReactFlow();
  const effectiveSettings = graphSettings ?? DEFAULT_GRAPH_SETTINGS;
  const domainProfile = useMemo(
    () => getEffectiveUiProfile(domain, paperType),
    [domain, paperType]
  );

  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const [canvasRatio, setCanvasRatio] = useState<number>(1.5);

  useEffect(() => {
    const el = canvasWrapRef.current;
    if (!el) return;
    let timer: number | null = null;
    const updateRatio = (w: number, h: number) => {
      if (w < 80 || h < 80) return;
      const raw = w / h;
      const quantized = raw >= 1.35 ? 1.65 : raw <= 0.85 ? 0.68 : 1.1;
      setCanvasRatio((prev) => (Math.abs(prev - quantized) >= 0.05 ? quantized : prev));
    };
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      if (isPaneResizing()) {
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
        return;
      }
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        updateRatio(rect.width, rect.height);
      }, 140);
    });
    const handlePaneResizeEnd = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      const nextRect = el.getBoundingClientRect();
      updateRatio(nextRect.width, nextRect.height);
    };
    ro.observe(el);
    window.addEventListener(PANE_RESIZE_END_EVENT, handlePaneResizeEnd);
    const initRect = el.getBoundingClientRect();
    updateRatio(initRect.width, initRect.height);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener(PANE_RESIZE_END_EVENT, handlePaneResizeEnd);
      ro.disconnect();
    };
  }, []);

  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const isInteractingRef = useRef(false);
  const handleHoverEdge = useCallback((edgeId: string | null) => {
    if (isInteractingRef.current) return;
    setHoveredEdgeId((prev) => (prev === edgeId ? prev : edgeId));
  }, []);
  const handleMoveStart = useCallback(() => {
    isInteractingRef.current = true;
    canvasWrapRef.current?.classList.add('rf-interacting');
  }, []);
  const handleMoveEnd = useCallback(() => {
    isInteractingRef.current = false;
    canvasWrapRef.current?.classList.remove('rf-interacting');
  }, []);

  const [exportingFormat, setExportingFormat] = useState<'svg' | 'png' | null>(null);
  const [exportToast, setExportToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );
  const exportToastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (exportToastTimerRef.current) {
        window.clearTimeout(exportToastTimerRef.current);
      }
    };
  }, []);

  const showExportToast = useCallback((type: 'ok' | 'err', text: string) => {
    setExportToast({ type, text });
    if (exportToastTimerRef.current) {
      window.clearTimeout(exportToastTimerRef.current);
    }
    exportToastTimerRef.current = window.setTimeout(() => {
      setExportToast(null);
      exportToastTimerRef.current = null;
    }, 4500);
  }, []);

  const macroGroups = useMemo(() => {
    if (!graph || graph.nodes.length === 0) return [];
    return buildMacroGroups(graph);
  }, [graph]);

  const drilldownGroup = useMemo(
    () =>
      drilldownGroupId
        ? macroGroups.find((g) => g.groupId === drilldownGroupId) ?? null
        : null,
    [drilldownGroupId, macroGroups]
  );

  const highlightedSet = useMemo(() => new Set(highlightedNodeIds), [highlightedNodeIds]);

  const { baseLayout, effectiveOuterDir } = useMemo(() => {
    const emptyLayout: LayoutResult = {
      flowNodes: [],
      flowEdges: [],
      exportZones: [],
      exportNodes: [],
      exportEdges: [],
      boundsWidth: 1,
      boundsHeight: 1,
    };
    if (!graph || graph.nodes.length === 0) {
      return {
        baseLayout: emptyLayout,
        effectiveOuterDir: (manualDirection ?? 'LR') as LayoutDirection,
      };
    }

    const activeGraph: ArchitectureGraph = drilldownGroup
      ? {
          ...graph,
          nodes: drilldownGroup.nodes,
          edges: graph.edges.filter(
            (e) => drilldownGroup.nodeIds.has(e.source) && drilldownGroup.nodeIds.has(e.target)
          ),
        }
      : graph;

    const activeGroups = drilldownGroup ? [drilldownGroup] : macroGroups;
    const activeExpanded = drilldownGroup
      ? new Set<string>([drilldownGroup.groupId])
      : expandedGroupIds;

    const runCandidate = (outerDir: LayoutDirection, innerDir: LayoutDirection) =>
      layoutProgressiveGraph({
        graph: activeGraph,
        macroGroups: activeGroups,
        expandedGroupIds: activeExpanded,
        outerDirection: outerDir,
        innerDirection: innerDir,
        autoWrap: effectiveSettings.autoWrap,
        density: effectiveSettings.density,
        canvasRatio,
        enableDrilldown: effectiveSettings.doubleClickDrilldown && !drilldownGroup,
        domainProfile,
        isDark,
        onExpandGroup,
        onCollapseGroup,
        onDrilldownGroup,
        onHoverEdge: handleHoverEdge,
      });

    if (effectiveSettings.layoutStrategy === 'classic') {
      const dir = manualDirection ?? 'LR';
      return { baseLayout: runCandidate(dir, dir), effectiveOuterDir: dir };
    }

    if (effectiveSettings.layoutStrategy === 'orthogonal' || manualDirection !== null) {
      const outerDir = manualDirection ?? 'LR';
      const innerDir: LayoutDirection = outerDir === 'LR' ? 'TB' : 'LR';
      return { baseLayout: runCandidate(outerDir, innerDir), effectiveOuterDir: outerDir };
    }

    const candLR = runCandidate('LR', 'TB');
    const candTB = runCandidate('TB', 'LR');
    const errLR = Math.abs(Math.log(candLR.boundsWidth / candLR.boundsHeight / canvasRatio));
    const errTB = Math.abs(Math.log(candTB.boundsWidth / candTB.boundsHeight / canvasRatio));
    if (errTB + 0.12 < errLR) {
      return { baseLayout: candTB, effectiveOuterDir: 'TB' as LayoutDirection };
    }
    return { baseLayout: candLR, effectiveOuterDir: 'LR' as LayoutDirection };
  }, [
    graph,
    macroGroups,
    drilldownGroup,
    expandedGroupIds,
    manualDirection,
    effectiveSettings.layoutStrategy,
    effectiveSettings.autoWrap,
    effectiveSettings.density,
    effectiveSettings.doubleClickDrilldown,
    canvasRatio,
    domainProfile,
    isDark,
    onExpandGroup,
    onCollapseGroup,
    onDrilldownGroup,
    handleHoverEdge,
  ]);

  // Full upstream & downstream lineage trace when a node is selected (for both visible layout and raw graph)
  const visiblePathTrace = useMemo(() => {
    if (!selectedNodeId) return null;
    const isVisible = baseLayout.flowNodes.some((n) => n.id === selectedNodeId);
    if (!isVisible) return null;
    return computeUpstreamDownstreamGraph(baseLayout.flowEdges, selectedNodeId);
  }, [selectedNodeId, baseLayout.flowNodes, baseLayout.flowEdges]);

  const rawPathTrace = useMemo(() => {
    if (!selectedNodeId || !graph) return null;
    return computeUpstreamDownstreamGraph(graph.edges, selectedNodeId);
  }, [selectedNodeId, graph]);

  // Map expanded zones to whether they contain any node on the active path trace
  const activeZoneIds = useMemo(() => {
    if (!visiblePathTrace) return null;
    const ids = new Set<string>();
    for (const grp of macroGroups) {
      for (const nid of grp.nodeIds) {
        if (visiblePathTrace.relatedNodeIds.has(nid)) {
          ids.add(`zone_${grp.groupId}`);
          break;
        }
      }
    }
    return ids;
  }, [visiblePathTrace, macroGroups]);

  const flowNodes = useMemo(() => {
    return baseLayout.flowNodes.map((node) => {
      if (node.type === 'archNode') {
        const isHighlighted = highlightedSet.has(node.id);
        const isSelected = selectedNodeId === node.id;
        let traceRole: NodeTraceRole = 'none';
        let isDimmed = false;

        if (visiblePathTrace) {
          if (node.id === visiblePathTrace.focusId) traceRole = 'focus';
          else if (visiblePathTrace.upstreamNodeIds.has(node.id)) traceRole = 'upstream';
          else if (visiblePathTrace.downstreamNodeIds.has(node.id)) traceRole = 'downstream';
          else if (!isHighlighted) isDimmed = true;
        }

        if (
          node.data.isHighlighted === isHighlighted &&
          node.data.isSelected === isSelected &&
          node.data.isDimmed === isDimmed &&
          node.data.traceRole === traceRole
        ) {
          return node;
        }
        return {
          ...node,
          data: {
            ...node.data,
            isHighlighted,
            isSelected,
            isDimmed,
            traceRole,
          },
        };
      }

      if (node.type === 'macroSummaryNode') {
        let traceRole: NodeTraceRole = 'none';
        let isDimmed = false;
        if (visiblePathTrace) {
          if (visiblePathTrace.upstreamNodeIds.has(node.id)) traceRole = 'upstream';
          else if (visiblePathTrace.downstreamNodeIds.has(node.id)) traceRole = 'downstream';
          else if (node.id !== visiblePathTrace.focusId) isDimmed = true;
        }
        if (node.data.isDimmed === isDimmed && node.data.traceRole === traceRole) {
          return node;
        }
        return {
          ...node,
          data: {
            ...node.data,
            isDimmed,
            traceRole,
          },
        };
      }

      if (node.type === 'zoneNode') {
        const isDimmed = Boolean(activeZoneIds && !activeZoneIds.has(node.id));
        if (node.data.isDimmed === isDimmed) return node;
        return {
          ...node,
          data: {
            ...node.data,
            isDimmed,
          },
        };
      }

      return node;
    });
  }, [baseLayout.flowNodes, highlightedSet, selectedNodeId, visiblePathTrace, activeZoneIds]);

  const { exportZones, exportNodes, exportEdges } = baseLayout;

  // Path-trace edge highlighting (selected node traces full upstream/downstream; hover spotlights direct incident edges)
  const flowEdges = useMemo(() => {
    const hasPathTrace = Boolean(visiblePathTrace);
    const hasHoverSpotlight = Boolean(hoveredEdgeId || (!hasPathTrace && hoveredNodeId));
    if (!hasPathTrace && !hasHoverSpotlight) {
      return baseLayout.flowEdges;
    }

    return baseLayout.flowEdges.map((edge) => {
      let isEmphasized = false;
      let traceDirection: 'none' | 'upstream' | 'downstream' = 'none';

      if (hoveredEdgeId) {
        isEmphasized = edge.id === hoveredEdgeId;
      } else if (visiblePathTrace) {
        if (visiblePathTrace.upstreamEdgeIds.has(edge.id)) {
          isEmphasized = true;
          traceDirection = 'upstream';
        } else if (visiblePathTrace.downstreamEdgeIds.has(edge.id)) {
          isEmphasized = true;
          traceDirection = 'downstream';
        }
      } else if (hoveredNodeId) {
        isEmphasized = edge.source === hoveredNodeId || edge.target === hoveredNodeId;
      }

      const isDimmed = !isEmphasized;
      const baseStyle = edge.style ?? {};
      const traceStroke =
        traceDirection === 'upstream'
          ? isDark
            ? '#38bdf8'
            : '#0284c7'
          : traceDirection === 'downstream'
            ? isDark
              ? '#2dd4bf'
              : '#0d9488'
            : baseStyle.stroke;

      const nextStyle: React.CSSProperties = isEmphasized
        ? { ...baseStyle, stroke: traceStroke, strokeWidth: 2.8, opacity: 1 }
        : { ...baseStyle, opacity: 0.12 };

      const nextMarkerEnd =
        isEmphasized &&
        edge.markerEnd &&
        typeof edge.markerEnd === 'object' &&
        typeof traceStroke === 'string'
          ? { ...edge.markerEnd, color: traceStroke }
          : edge.markerEnd;

      return {
        ...edge,
        zIndex: isEmphasized ? 14 : 2,
        style: nextStyle,
        markerEnd: nextMarkerEnd,
        data: {
          ...edge.data!,
          isEmphasized,
          isDimmed,
          traceDirection,
          onHoverEdge: handleHoverEdge,
        },
      };
    });
  }, [
    baseLayout.flowEdges,
    visiblePathTrace,
    hoveredNodeId,
    hoveredEdgeId,
    isDark,
    handleHoverEdge,
  ]);

  const autoFitMinZoom = effectiveSettings.minReadableZoom ? 0.55 : 0.35;
  const fitViewOptionsMemo = useMemo(
    () => ({ padding: 0.18, minZoom: autoFitMinZoom, maxZoom: 1.12 }),
    [autoFitMinZoom]
  );
  const proOptionsMemo = useMemo(() => ({ hideAttribution: true }), []);

  const handleFlowNodeClick = useCallback(
    (_e: React.MouseEvent, node: CombinedFlowNode) => {
      if (node.type === 'archNode') {
        onSelectNode(selectedNodeId === node.id ? null : node.id);
      }
    },
    [onSelectNode, selectedNodeId]
  );
  const handleFlowNodeMouseEnter = useCallback((_e: React.MouseEvent, node: CombinedFlowNode) => {
    if (isInteractingRef.current) return;
    if (node.type === 'archNode' || node.type === 'macroSummaryNode') {
      setHoveredNodeId((prev) => (prev === node.id ? prev : node.id));
    }
  }, []);
  const handleFlowNodeMouseLeave = useCallback(() => {
    if (isInteractingRef.current) return;
    setHoveredNodeId((prev) => (prev === null ? prev : null));
  }, []);
  const handleFlowEdgeMouseEnter = useCallback((_e: React.MouseEvent, edge: AcademicEdgeType) => {
    if (isInteractingRef.current) return;
    setHoveredEdgeId((prev) => (prev === edge.id ? prev : edge.id));
  }, []);
  const handleFlowEdgeMouseLeave = useCallback(() => {
    if (isInteractingRef.current) return;
    setHoveredEdgeId((prev) => (prev === null ? prev : null));
  }, []);
  const handleFlowPaneClick = useCallback(() => {
    onSelectNode(null);
  }, [onSelectNode]);

  const flowNodesRef = useRef<CombinedFlowNode[]>([]);
  flowNodesRef.current = flowNodes;
  const macroGroupsRef = useRef<MacroGroup[]>([]);
  macroGroupsRef.current = macroGroups;
  const expandedGroupIdsRef = useRef<Set<string>>(expandedGroupIds);
  expandedGroupIdsRef.current = expandedGroupIds;
  const lastFocusedGroupIdRef = useRef<string | null>(lastFocusedGroupId);
  lastFocusedGroupIdRef.current = lastFocusedGroupId;
  const autoFitMinZoomRef = useRef<number>(autoFitMinZoom);
  autoFitMinZoomRef.current = autoFitMinZoom;

  const handleJumpToStage = useCallback(
    (groupId: string) => {
      const currentNodes = flowNodesRef.current;
      const grp = macroGroupsRef.current.find((g) => g.groupId === groupId);
      if (!grp || currentNodes.length === 0) return;
      const isExp = expandedGroupIdsRef.current.has(groupId);
      const targetIds = isExp
        ? new Set<string>([`zone_${groupId}`, ...grp.nodeIds])
        : new Set<string>([groupId]);
      const targets = currentNodes.filter((n) => targetIds.has(n.id));
      if (targets.length > 0) {
        fitView({
          nodes: targets,
          padding: 0.24,
          minZoom: autoFitMinZoomRef.current,
          maxZoom: 1.15,
          duration: 380,
        });
      }
    },
    [fitView]
  );

  useEffect(() => {
    if (flowNodesRef.current.length === 0) return;

    const timer = window.setTimeout(() => {
      const currentNodes = flowNodesRef.current;
      if (currentNodes.length === 0) return;
      const minZ = autoFitMinZoomRef.current;
      const focusedId = lastFocusedGroupIdRef.current;
      const currentExpanded = expandedGroupIdsRef.current;
      if (focusedId && currentExpanded.has(focusedId)) {
        const grp = macroGroupsRef.current.find((g) => g.groupId === focusedId);
        if (grp) {
          const targetIds = new Set<string>([`zone_${grp.groupId}`, ...grp.nodeIds]);
          const targets = currentNodes.filter((n) => targetIds.has(n.id));
          if (targets.length > 0) {
            fitView({ nodes: targets, padding: 0.24, minZoom: minZ, maxZoom: 1.15, duration: 420 });
            return;
          }
        }
      }
      fitView({ padding: 0.18, minZoom: minZ, maxZoom: 1.12, duration: 360 });
    }, 65);

    return () => window.clearTimeout(timer);
  }, [focusTrigger, effectiveOuterDir, isFullscreen, graphIdentity, drilldownGroupId, fitView]);

  useEffect(() => {
    if (highlightedNodeIds.length === 0) return;
    const t = window.setTimeout(() => {
      const targets = flowNodesRef.current.filter(
        (n) => n.type === 'archNode' && highlightedNodeIds.includes(n.id)
      );
      if (targets.length === 0) return;
      fitView({
        nodes: targets,
        padding: 0.36,
        minZoom: autoFitMinZoomRef.current,
        duration: 400,
        maxZoom: 1.18,
      });
    }, 90);
    return () => window.clearTimeout(t);
  }, [highlightedNodeIds, fitView]);

  const selectedNode = useMemo(
    () => graph?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph, selectedNodeId]
  );

  const relatedInnovations = useMemo(() => {
    if (!selectedNode) return [];
    return innovations.filter((inn) => inn.related_node_ids.includes(selectedNode.id));
  }, [innovations, selectedNode]);

  const handleSelectNodeAndReveal = useCallback(
    (nodeId: string) => {
      const grp = macroGroupsRef.current.find((g) => g.nodeIds.has(nodeId));
      if (grp && !expandedGroupIdsRef.current.has(grp.groupId)) {
        onExpandGroup(grp.groupId);
      }
      onSelectNode(nodeId);
    },
    [onExpandGroup, onSelectNode]
  );

  const handleExport = async (format: 'svg' | 'png') => {
    if (!graph || exportingFormat) return;
    setExportingFormat(format);
    try {
      const svgStr = buildArchitectureSvgString({
        title: graph.diagram_title || domainProfile.graph.defaultTitle,
        direction: effectiveOuterDir,
        zones: exportZones,
        nodes: exportNodes,
        edges: exportEdges,
        domain: domainProfile.id,
      });
      if (!svgStr) {
        showExportToast('err', '当前图谱暂无可导出的节点');
        return;
      }
      const res =
        format === 'svg'
          ? await downloadArchitectureSvg(svgStr, graph.diagram_title || 'diagram')
          : await downloadArchitecturePng(svgStr, graph.diagram_title || 'diagram');
      if (res.cancelled) return;
      if (res.saved) {
        const fmtLabel = format === 'svg' ? 'SVG 矢量图' : '高清 PNG (2x)';
        showExportToast(
          'ok',
          res.path ? `已保存 ${fmtLabel}：${res.path}` : `已导出 ${fmtLabel}`
        );
      } else {
        showExportToast('err', '未能保存导出文件，请重试');
      }
    } catch (err) {
      showExportToast(
        'err',
        `导出 ${format.toUpperCase()} 失败：${err instanceof Error ? err.message : '未知错误'}`
      );
    } finally {
      setExportingFormat(null);
    }
  };

  if (!graph || graph.nodes.length === 0) {
    return (
      <GraphEmptyState
        domainProfile={domainProfile}
        isStreaming={isStreaming}
        elapsedText={elapsedText}
        stageMessage={stageMessage}
        stoppedManually={stoppedManually}
        canResumePartial={canResumePartial}
        onResumeAnalysis={onResumeAnalysis}
        onRestartAnalysis={onRestartAnalysis}
        onOpenSettings={onOpenSettings}
      />
    );
  }

  const allExpanded = macroGroups.length > 0 && expandedGroupIds.size >= macroGroups.length;
  const isSelectedNodeLocated =
    Boolean(selectedNode) && activeHighlightKey === `node:${selectedNode?.id}`;

  return (
    <div className="relative h-full w-full flex flex-col bg-paper-50/60 dark:bg-slate-950 overflow-hidden">
      <GraphToolbar
        graph={graph}
        domainProfile={domainProfile}
        effectiveOuterDir={effectiveOuterDir}
        allExpanded={allExpanded}
        isFullscreen={isFullscreen}
        isDark={isDark}
        exportingFormat={exportingFormat}
        drilldownGroup={drilldownGroup}
        showStageNav={effectiveSettings.showStageNav}
        macroGroups={macroGroups}
        expandedGroupIds={expandedGroupIds}
        selectedTraceSummary={
          rawPathTrace
            ? {
                upstreamCount: rawPathTrace.upstreamNodeIds.size,
                downstreamCount: rawPathTrace.downstreamNodeIds.size,
              }
            : null
        }
        onExpandAll={onExpandAll}
        onCollapseAll={onCollapseAll}
        onToggleDirection={onToggleDirection}
        onExport={handleExport}
        onToggleFullscreen={onToggleFullscreen}
        onExitDrilldown={onExitDrilldown}
        onJumpToStage={handleJumpToStage}
        onClearSelection={() => onSelectNode(null)}
      />

      <div ref={canvasWrapRef} className="flex-1 relative">
        {exportToast && (
          <div
            className={`absolute top-3 left-1/2 -translate-x-1/2 z-30 max-w-[90%] inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border shadow-lg text-xs font-medium ${
              exportToast.type === 'ok'
                ? 'bg-emerald-50/95 dark:bg-emerald-950/95 border-emerald-200 dark:border-emerald-500/40 text-emerald-900 dark:text-emerald-200'
                : 'bg-rose-50/95 dark:bg-rose-950/95 border-rose-200 dark:border-rose-500/40 text-rose-900 dark:text-rose-200'
            }`}
          >
            <span className="truncate">{exportToast.text}</span>
            <button
              type="button"
              onClick={() => setExportToast(null)}
              className="p-0.5 rounded opacity-70 hover:opacity-100 shrink-0"
              aria-label="关闭导出提示"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodeClick={handleFlowNodeClick}
          onNodeMouseEnter={handleFlowNodeMouseEnter}
          onNodeMouseLeave={handleFlowNodeMouseLeave}
          onEdgeMouseEnter={handleFlowEdgeMouseEnter}
          onEdgeMouseLeave={handleFlowEdgeMouseLeave}
          onPaneClick={handleFlowPaneClick}
          onMoveStart={handleMoveStart}
          onMoveEnd={handleMoveEnd}
          fitView
          fitViewOptions={fitViewOptionsMemo}
          minZoom={0.22}
          maxZoom={2.0}
          nodesDraggable={false}
          nodesConnectable={false}
          proOptions={proOptionsMemo}
        >
          <Background color={isDark ? '#334155' : '#d6cec0'} gap={24} size={1.1} />
          <Controls showInteractive={false} position="bottom-left" />
        </ReactFlow>

        {selectedNode && (
          <NodeDetailDrawer
            selectedNode={selectedNode}
            allNodes={graph.nodes}
            upstreamNodeIds={rawPathTrace?.upstreamNodeIds ?? new Set()}
            downstreamNodeIds={rawPathTrace?.downstreamNodeIds ?? new Set()}
            domainProfile={domainProfile}
            relatedInnovations={relatedInnovations}
            isSelectedNodeLocated={isSelectedNodeLocated}
            isFullscreen={isFullscreen}
            onClose={() => onSelectNode(null)}
            onSelectNode={handleSelectNodeAndReveal}
            onLocateNode={onLocateNode}
            onSelectInnovation={onSelectInnovation}
            onToggleFullscreen={onToggleFullscreen}
          />
        )}
      </div>
    </div>
  );
}

export const ArchGraph = memo(function ArchGraph(props: ArchGraphProps) {
  const effectiveSettings = props.graphSettings ?? DEFAULT_GRAPH_SETTINGS;
  const [manualDirection, setManualDirection] = useState<LayoutDirection | null>(null);
  const [fullscreen, setFullscreen] = useState(false);

  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string>>(() => new Set());
  const [drilldownGroupId, setDrilldownGroupId] = useState<string | null>(null);
  const [lastFocusedGroupId, setLastFocusedGroupId] = useState<string | null>(null);
  const [focusTrigger, setFocusTrigger] = useState(0);

  const graphIdentity = useMemo(() => {
    if (!props.graph) return '';
    return `${props.graph.diagram_title}::${props.graph.nodes.map((n) => n.id).join(',')}`;
  }, [props.graph]);

  const macroGroups = useMemo(() => {
    if (!props.graph || props.graph.nodes.length === 0) return [];
    return buildMacroGroups(props.graph);
  }, [props.graph]);

  useEffect(() => {
    setExpandedGroupIds(new Set());
    setDrilldownGroupId(null);
    setLastFocusedGroupId(null);
    setFocusTrigger((v) => v + 1);
  }, [graphIdentity]);

  useEffect(() => {
    if (!effectiveSettings.doubleClickDrilldown && drilldownGroupId) {
      setDrilldownGroupId(null);
      setFocusTrigger((v) => v + 1);
    }
  }, [effectiveSettings.doubleClickDrilldown, drilldownGroupId]);

  useEffect(() => {
    if (effectiveSettings.layoutStrategy === 'auto') {
      setManualDirection(null);
    }
  }, [effectiveSettings.layoutStrategy]);

  useEffect(() => {
    if (props.highlightedNodeIds.length === 0 || macroGroups.length === 0) return;
    if (drilldownGroupId) {
      setDrilldownGroupId(null);
    }
    const needed = new Set<string>();
    for (const grp of macroGroups) {
      if (props.highlightedNodeIds.some((nid) => grp.nodeIds.has(nid))) {
        needed.add(grp.groupId);
      }
    }
    if (needed.size === 0) return;
    setExpandedGroupIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      needed.forEach((id) => {
        if (!next.has(id)) {
          next.add(id);
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [props.highlightedNodeIds, macroGroups, drilldownGroupId]);

  useEffect(() => {
    if ((!fullscreen && !drilldownGroupId) || props.suppressEscape) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (drilldownGroupId) {
          setDrilldownGroupId(null);
          setFocusTrigger((v) => v + 1);
        } else if (fullscreen) {
          setFullscreen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreen, drilldownGroupId, props.suppressEscape]);

  const focusExpandRef = useRef(effectiveSettings.focusExpandMode);
  focusExpandRef.current = effectiveSettings.focusExpandMode;

  const handleExpandGroup = useCallback((groupId: string) => {
    setExpandedGroupIds((prev) => {
      const next = focusExpandRef.current ? new Set<string>() : new Set(prev);
      next.add(groupId);
      return next;
    });
    setLastFocusedGroupId(groupId);
    setFocusTrigger((v) => v + 1);
  }, []);

  const handleCollapseGroup = useCallback((groupId: string) => {
    setExpandedGroupIds((prev) => {
      const next = new Set(prev);
      next.delete(groupId);
      return next;
    });
    setLastFocusedGroupId(null);
    setFocusTrigger((v) => v + 1);
  }, []);

  const handleExpandAll = useCallback(() => {
    setDrilldownGroupId(null);
    setExpandedGroupIds(new Set(macroGroups.map((g) => g.groupId)));
    setLastFocusedGroupId(null);
    setFocusTrigger((v) => v + 1);
  }, [macroGroups]);

  const onSelectNode = props.onSelectNode;
  const handleCollapseAll = useCallback(() => {
    setDrilldownGroupId(null);
    setExpandedGroupIds(new Set());
    setLastFocusedGroupId(null);
    onSelectNode(null);
    setFocusTrigger((v) => v + 1);
  }, [onSelectNode]);

  const handleDrilldownGroup = useCallback((groupId: string) => {
    setDrilldownGroupId(groupId);
    setLastFocusedGroupId(null);
    setFocusTrigger((v) => v + 1);
  }, []);

  const handleExitDrilldown = useCallback(() => {
    setDrilldownGroupId(null);
    setLastFocusedGroupId(null);
    setFocusTrigger((v) => v + 1);
  }, []);

  const toggleDirection = useCallback((currentEffectiveDir: LayoutDirection) => {
    setManualDirection(currentEffectiveDir === 'LR' ? 'TB' : 'LR');
  }, []);

  const sharedBodyProps = {
    ...props,
    manualDirection,
    onToggleDirection: toggleDirection,
    expandedGroupIds,
    onExpandGroup: handleExpandGroup,
    onCollapseGroup: handleCollapseGroup,
    onExpandAll: handleExpandAll,
    onCollapseAll: handleCollapseAll,
    drilldownGroupId,
    onDrilldownGroup: handleDrilldownGroup,
    onExitDrilldown: handleExitDrilldown,
    lastFocusedGroupId,
    focusTrigger,
    graphIdentity,
  };

  if (fullscreen) {
    return (
      <>
        <div className="h-full flex items-center justify-center bg-paper-50 dark:bg-slate-950 text-xs text-ink-400 dark:text-slate-500">
          架构图正在全屏模式中展示（按 Esc 退出）
        </div>
        <div className="fixed inset-0 z-50 bg-ink-900/55 dark:bg-black/75 backdrop-blur-sm p-3 sm:p-5 flex flex-col">
          <div className="flex-1 rounded-2xl overflow-hidden shadow-2xl border border-paper-300 dark:border-slate-700 bg-paper-50 dark:bg-slate-950">
            <ReactFlowProvider>
              <ArchGraphInner
                {...sharedBodyProps}
                isFullscreen={true}
                onToggleFullscreen={() => setFullscreen(false)}
              />
            </ReactFlowProvider>
          </div>
        </div>
      </>
    );
  }

  return (
    <ReactFlowProvider>
      <ArchGraphInner
        {...sharedBodyProps}
        isFullscreen={false}
        onToggleFullscreen={() => setFullscreen(true)}
      />
    </ReactFlowProvider>
  );
});
