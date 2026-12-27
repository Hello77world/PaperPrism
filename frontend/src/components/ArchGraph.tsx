import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  getSmoothStepPath,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import dagre from 'dagre';
import {
  ArrowDownUp,
  ArrowLeftRight,
  Crosshair,
  Flame,
  FoldHorizontal,
  HelpCircle,
  ImageDown,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  MinusCircle,
  Play,
  PlusCircle,
  RefreshCw,
  Send,
  Settings2,
  Snowflake,
  Sparkles,
  Square,
  UnfoldHorizontal,
  Wand2,
  X,
} from 'lucide-react';
import type {
  ArchEdge,
  ArchNode,
  ArchitectureGraph,
  DiffTag,
  EdgeKind,
  InnovationItem,
  UsageStats,
} from '../types';
import { containsCjk, MathFormula, MathText, TensorShapeBadge } from './MathText';
import {
  buildArchitectureSvgString,
  downloadArchitecturePng,
  downloadArchitectureSvg,
  type ExportNodeRect,
  type ExportZoneRect,
} from '../lib/exportGraphImage';
import {
  DIAGRAM_MODE_LABELS,
  getEffectiveUiProfile,
  type DomainUiProfile,
} from '../lib/domainProfiles';

interface ArchGraphProps {
  graph: ArchitectureGraph | null;
  domain?: string | null;
  paperType?: string | null;
  innovations: InnovationItem[];
  highlightedNodeIds: string[];
  selectedNodeId: string | null;
  activeHighlightKey: string | null;
  onSelectNode: (nodeId: string | null) => void;
  onLocateNode: (node: ArchNode) => void;
  onSelectInnovation: (innovationId: string) => void;
  onEditGraph?: (instruction: string) => Promise<{ usage_stats?: UsageStats | null }>;
  onReviseGraph?: () => void;
  isStreaming: boolean;
  elapsedText?: string;
  stageMessage?: string;
  stoppedManually?: boolean;
  canResumePartial?: boolean;
  onResumeAnalysis?: () => void;
  onRestartAnalysis?: () => void;
  onOpenSettings?: () => void;
  isDark?: boolean;
}

type LayoutDirection = 'LR' | 'TB';
type EdgeRouteChannel = 'main' | 'top-arch' | 'bottom-arch';

interface BoxRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface MacroGroup {
  groupId: string;
  label: string;
  nodes: ArchNode[];
  nodeIds: Set<string>;
  novelCount: number;
  summaryText: string;
  inShape: string;
  outShape: string;
  dominantTag: DiffTag;
  paletteIndex: number;
}

interface ArchFlowNodeData extends Record<string, unknown> {
  archNode: ArchNode;
  direction: LayoutDirection;
  isHighlighted: boolean;
  isSelected: boolean;
  domainProfile: DomainUiProfile;
}

interface ZoneFlowNodeData extends Record<string, unknown> {
  groupId: string;
  label: string;
  subCount: number;
  tintClass: string;
  badgeClass: string;
  width: number;
  height: number;
  onCollapseGroup: (groupId: string) => void;
}

interface MacroSummaryNodeData extends Record<string, unknown> {
  group: MacroGroup;
  direction: LayoutDirection;
  domainProfile: DomainUiProfile;
  onExpandGroup: (groupId: string) => void;
}

interface AcademicEdgeData extends Record<string, unknown> {
  edgeLabel?: string;
  kind: EdgeKind;
  routeChannel: EdgeRouteChannel;
  archY?: number;
  labelX?: number;
  labelY?: number;
}

type ArchFlowNodeType = Node<ArchFlowNodeData, 'archNode'>;
type ZoneFlowNodeType = Node<ZoneFlowNodeData, 'zoneNode'>;
type MacroSummaryNodeType = Node<MacroSummaryNodeData, 'macroSummaryNode'>;
type CombinedFlowNode = ArchFlowNodeType | ZoneFlowNodeType | MacroSummaryNodeType;
type AcademicEdgeType = Edge<AcademicEdgeData, 'academicEdge'>;

const DIFF_TAG_STYLE: Record<
  DiffTag,
  {
    label: string;
    desc: string;
    topBar: string;
    badge: string;
    minimap: string;
  }
> = {
  proposed: {
    label: '本文新增',
    desc: '作者全新设计并提出的原创模块',
    topBar: 'bg-indigo-600 dark:bg-indigo-500',
    badge:
      'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border-indigo-200/80 dark:border-indigo-500/35',
    minimap: '#6366f1',
  },
  modified: {
    label: '改进已有',
    desc: '在经典或基线模块基础上进行了结构或公式改进',
    topBar: 'bg-amber-500',
    badge:
      'bg-amber-50 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-200/80 dark:border-amber-500/35',
    minimap: '#f59e0b',
  },
  backbone: {
    label: '沿用基线',
    desc: '直接复用现有标准组件，未做核心改动',
    topBar: 'bg-slate-400 dark:bg-slate-500',
    badge:
      'bg-slate-100 dark:bg-slate-700/80 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-600',
    minimap: '#64748b',
  },
  loss: {
    label: '损失目标',
    desc: '用于约束模型优化的训练损失或正则监督项',
    topBar: 'bg-rose-500',
    badge:
      'bg-rose-50 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 border-rose-200/80 dark:border-rose-500/35',
    minimap: '#f43f5e',
  },
  io: {
    label: '输入/输出',
    desc: '模型的数据输入、中间接口或最终预测输出',
    topBar: 'bg-teal-500',
    badge:
      'bg-teal-50 dark:bg-teal-500/20 text-teal-800 dark:text-teal-300 border-teal-200/80 dark:border-teal-500/35',
    minimap: '#14b8a6',
  },
};

const ZONE_PALETTES = [
  {
    tintClass:
      'bg-indigo-50/45 dark:bg-indigo-950/30 border-indigo-300/75 dark:border-indigo-500/40 hover:border-indigo-400 dark:hover:border-indigo-400/75',
    badgeClass:
      'bg-indigo-100/90 dark:bg-indigo-500/25 text-indigo-800 dark:text-indigo-200 border-indigo-200 dark:border-indigo-500/35',
    topBar: 'bg-indigo-500',
    tintFill: 'rgba(238, 242, 255, 0.55)',
    tintStroke: '#a5b4fc',
    badgeBg: '#e0e7ff',
    badgeText: '#3730a3',
  },
  {
    tintClass:
      'bg-teal-50/45 dark:bg-teal-950/25 border-teal-300/75 dark:border-teal-500/40 hover:border-teal-400 dark:hover:border-teal-400/75',
    badgeClass:
      'bg-teal-100/90 dark:bg-teal-500/25 text-teal-900 dark:text-teal-200 border-teal-200 dark:border-teal-500/35',
    topBar: 'bg-teal-500',
    tintFill: 'rgba(240, 253, 250, 0.55)',
    tintStroke: '#5eead4',
    badgeBg: '#ccfbf1',
    badgeText: '#115e59',
  },
  {
    tintClass:
      'bg-amber-50/45 dark:bg-amber-950/25 border-amber-300/75 dark:border-amber-500/40 hover:border-amber-400 dark:hover:border-amber-400/75',
    badgeClass:
      'bg-amber-100/90 dark:bg-amber-500/25 text-amber-900 dark:text-amber-200 border-amber-200 dark:border-amber-500/35',
    topBar: 'bg-amber-500',
    tintFill: 'rgba(255, 251, 235, 0.55)',
    tintStroke: '#fcd34d',
    badgeBg: '#fef3c7',
    badgeText: '#92400e',
  },
  {
    tintClass:
      'bg-rose-50/40 dark:bg-rose-950/25 border-rose-300/70 dark:border-rose-500/40 hover:border-rose-400 dark:hover:border-rose-400/75',
    badgeClass:
      'bg-rose-100/90 dark:bg-rose-500/25 text-rose-900 dark:text-rose-200 border-rose-200 dark:border-rose-500/35',
    topBar: 'bg-rose-500',
    tintFill: 'rgba(255, 241, 242, 0.55)',
    tintStroke: '#fda4af',
    badgeBg: '#ffe4e6',
    badgeText: '#9f1239',
  },
];

const EDGE_KIND_PRIORITY: Record<EdgeKind, number> = {
  loss: 4,
  skip: 3,
  cross: 2,
  flow: 1,
};

function compactFormulaPill(formulaRef: string | null | undefined): string | null {
  if (!formulaRef) return null;
  const trimmed = formulaRef.trim();
  if (!trimmed) return null;
  const eqMatch = trimmed.match(/^(Eq\.?\s*\(?\d+[a-z]?\)?(?:\s*[-–]\s*\(?\d+[a-z]?\)?)?)/i);
  if (eqMatch && eqMatch[1].length <= 14) return eqMatch[1];
  if (trimmed.length <= 14) return trimmed;
  return '含公式';
}

/**
 * Cleanly extract ONE concise, natural sentence for a macro summary block
 * (avoids raw "。；" concatenation).
 */
function buildCleanStageSummary(members: ArchNode[]): string {
  const preferred = members.filter(
    (m) => m.diff_tag === 'proposed' || m.diff_tag === 'modified'
  );
  const candidate = (preferred[0] ?? members[0])?.summary?.trim() || '';
  if (!candidate) {
    return `包含 ${members.map((m) => m.label).slice(0, 3).join('、')} 等核心模块`;
  }
  // Clean redundant double punctuation and pick first crisp sentence
  const cleaned = candidate.replace(/[。；;]+$/g, '').trim();
  const firstSentence = cleaned.split(/[。！？\n]/)[0]?.trim() || cleaned;
  return firstSentence.length > 68 ? `${firstSentence.slice(0, 66)}…` : firstSentence;
}

function buildMacroGroups(graph: ArchitectureGraph): MacroGroup[] {
  const validIds = new Set(graph.nodes.map((n) => n.id));
  const validEdges = graph.edges.filter(
    (e) => validIds.has(e.source) && validIds.has(e.target) && e.source !== e.target
  );

  const hasExplicitGroup = graph.nodes.some((n) => Boolean((n.group || '').trim()));
  const orderedLabels: string[] = [];
  const buckets = new Map<string, ArchNode[]>();

  if (hasExplicitGroup) {
    for (const n of graph.nodes) {
      const label = (n.group || '').trim() || '核心处理模块';
      if (!buckets.has(label)) {
        buckets.set(label, []);
        orderedLabels.push(label);
      }
      buckets.get(label)!.push(n);
    }
  } else {
    const inDeg = new Map<string, number>();
    const adj = new Map<string, string[]>();
    for (const n of graph.nodes) {
      inDeg.set(n.id, 0);
      adj.set(n.id, []);
    }
    for (const e of validEdges) {
      adj.get(e.source)!.push(e.target);
      inDeg.set(e.target, (inDeg.get(e.target) ?? 0) + 1);
    }

    const depth = new Map<string, number>();
    const queue: string[] = [];
    for (const n of graph.nodes) {
      if ((inDeg.get(n.id) ?? 0) === 0) {
        depth.set(n.id, 0);
        queue.push(n.id);
      }
    }
    if (queue.length === 0 && graph.nodes.length > 0) {
      depth.set(graph.nodes[0].id, 0);
      queue.push(graph.nodes[0].id);
    }

    let head = 0;
    while (head < queue.length) {
      const u = queue[head++];
      const du = depth.get(u) ?? 0;
      for (const v of adj.get(u) ?? []) {
        if (!depth.has(v)) {
          depth.set(v, du + 1);
          queue.push(v);
        }
      }
    }

    const sorted = [...graph.nodes].sort((a, b) => (depth.get(a.id) ?? 0) - (depth.get(b.id) ?? 0));
    const stageNames =
      sorted.length <= 4
        ? ['输入与特征编码', '核心模块与输出']
        : ['输入与编码', '核心变换与交互', '融合输出与目标'];

    const chunkSize = Math.ceil(sorted.length / stageNames.length);
    stageNames.forEach((name, idx) => {
      const slice = sorted.slice(idx * chunkSize, (idx + 1) * chunkSize);
      if (slice.length > 0) {
        orderedLabels.push(name);
        buckets.set(name, slice);
      }
    });
  }

  return orderedLabels.map((label, idx) => {
    const members = buckets.get(label) ?? [];
    const novelNodes = members.filter(
      (m) => m.diff_tag === 'proposed' || m.diff_tag === 'modified'
    );

    const firstValidIn =
      members.find((m) => m.in_shape && m.in_shape !== 'N/A')?.in_shape ?? 'N/A';
    const lastValidOut =
      [...members].reverse().find((m) => m.out_shape && m.out_shape !== 'N/A')?.out_shape ?? 'N/A';

    let dominantTag: DiffTag = 'backbone';
    if (members.some((m) => m.diff_tag === 'proposed')) dominantTag = 'proposed';
    else if (members.some((m) => m.diff_tag === 'modified')) dominantTag = 'modified';
    else if (members.some((m) => m.diff_tag === 'loss')) dominantTag = 'loss';
    else if (members.some((m) => m.diff_tag === 'io')) dominantTag = 'io';

    return {
      groupId: `grp_${idx}`,
      label,
      nodes: members,
      nodeIds: new Set(members.map((m) => m.id)),
      novelCount: novelNodes.length,
      summaryText: buildCleanStageSummary(members),
      inShape: firstValidIn,
      outShape: lastValidOut,
      dominantTag,
      paletteIndex: idx,
    };
  });
}

/**
 * Expanded Macro Group Container:
 * Clicking the header bar or "收起为大块" button collapses the block back,
 * while clicking empty space near child cards won't accidentally collapse it.
 */
function ZoneGroupCard({ data }: NodeProps<ZoneFlowNodeType>) {
  return (
    <div
      style={{ width: `${data.width}px`, height: `${data.height}px` }}
      className={`rounded-2xl border-[1.5px] border-dashed select-none relative transition-colors ${data.tintClass}`}
    >
      <div
        onClick={(e) => {
          e.stopPropagation();
          data.onCollapseGroup(data.groupId);
        }}
        title="点击标题栏收起为总结大块"
        className="absolute top-2.5 left-3 right-3 flex items-center justify-between gap-2 cursor-pointer"
      >
        <div
          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold tracking-wide shadow-sm ${data.badgeClass}`}
        >
          <span>{data.label}</span>
          <span className="font-mono text-[10px] opacity-75">({data.subCount})</span>
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            data.onCollapseGroup(data.groupId);
          }}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/95 dark:bg-slate-800/95 hover:bg-white dark:hover:bg-slate-700 border border-paper-300 dark:border-slate-600 text-[10.5px] font-medium text-ink-700 dark:text-slate-200 hover:text-indigo-700 dark:hover:text-indigo-300 shadow-sm transition-colors cursor-pointer"
          title="收起为宏观大块总结"
        >
          <MinusCircle className="w-3 h-3" />
          <span>收起为大块</span>
        </button>
      </div>
    </div>
  );
}

/**
 * Soft, refined Macro Summary Card (Item #8):
 * - Clean single-sentence summary + 2–3 minimal sub-module chips
 * - Smart sans/mono font selection for tensor shapes (never rigid monospace for Chinese!)
 * - Auxiliary top & bottom handles for clean overhead/underpass edge channels
 */
function MacroSummaryCard({ data }: NodeProps<MacroSummaryNodeType>) {
  const { group, direction, domainProfile, onExpandGroup } = data;
  const palette = ZONE_PALETTES[group.paletteIndex % ZONE_PALETTES.length];
  const hasShapes =
    (Boolean(group.inShape) && group.inShape !== 'N/A') ||
    (Boolean(group.outShape) && group.outShape !== 'N/A');
  const showShapeBox = hasShapes || domainProfile.isAiCs;
  const shapeHasCjk = containsCjk(group.inShape) || containsCjk(group.outShape);
  const visibleModules = group.nodes.slice(0, 3);
  const extraModules = group.nodes.length - visibleModules.length;

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        onExpandGroup(group.groupId);
      }}
      className="w-[278px] rounded-2xl bg-white dark:bg-slate-900 border border-paper-300/80 dark:border-slate-700/90 shadow-sm hover:shadow-lg hover:border-indigo-400 dark:hover:border-indigo-400 transition-all cursor-pointer overflow-hidden group"
    >
      {/* Main handles */}
      <Handle
        id="target-main"
        type="target"
        position={direction === 'LR' ? Position.Left : Position.Top}
        className="!w-2 !h-2 !bg-indigo-400 !border-white dark:!border-slate-900"
      />
      <Handle
        id="source-main"
        type="source"
        position={direction === 'LR' ? Position.Right : Position.Bottom}
        className="!w-2 !h-2 !bg-indigo-400 !border-white dark:!border-slate-900"
      />
      {/* Auxiliary overhead/underpass handles for non-crossing loss & skip arcs */}
      <Handle
        id="source-top"
        type="source"
        position={Position.Top}
        className="!w-1.5 !h-1.5 !opacity-0"
      />
      <Handle
        id="target-top"
        type="target"
        position={Position.Top}
        className="!w-1.5 !h-1.5 !opacity-0"
      />
      <Handle
        id="source-bottom"
        type="source"
        position={Position.Bottom}
        className="!w-1.5 !h-1.5 !opacity-0"
      />
      <Handle
        id="target-bottom"
        type="target"
        position={Position.Bottom}
        className="!w-1.5 !h-1.5 !opacity-0"
      />

      <div className={`h-1 w-full ${palette.topBar}`} />

      <div className="p-4 space-y-2.5">
        <div className="flex items-center flex-wrap gap-1.5">
          <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-[10.5px] font-medium text-slate-600 dark:text-slate-300">
            {group.nodes.length} 个子{domainProfile.graph.nodeUnitLabel}
          </span>
          {group.novelCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-500/20 border border-indigo-200/80 dark:border-indigo-500/35 text-[10.5px] font-medium text-indigo-700 dark:text-indigo-300">
              <Sparkles className="w-2.5 h-2.5" />
              {domainProfile.isSurvey
                ? `含 ${group.novelCount} 项前沿方向`
                : `含 ${group.novelCount} 项创新`}
            </span>
          )}
        </div>

        {/* Soft refined title */}
        <h3 className="text-[14.5px] font-semibold text-slate-800 dark:text-slate-100 leading-snug tracking-tight group-hover:text-indigo-600 dark:group-hover:text-indigo-300 transition-colors">
          {group.label}
        </h3>

        {/* Single calm summary sentence */}
        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-2 break-words">
          <MathText text={group.summaryText} />
        </p>

        {/* 2–3 minimal sub-module chips */}
        <div className="flex items-center flex-wrap gap-1">
          {visibleModules.map((m) => (
            <span
              key={m.id}
              className="px-1.5 py-0.5 rounded-md bg-paper-50 dark:bg-slate-800/90 border border-paper-200/80 dark:border-slate-700 text-[10px] text-slate-600 dark:text-slate-300 max-w-[125px] truncate"
              title={m.label}
            >
              {m.label}
            </span>
          ))}
          {extraModules > 0 && (
            <span className="text-[10px] text-slate-400 dark:text-slate-500 px-1">
              +{extraModules}
            </span>
          )}
        </div>

        {/* External Tensor / IO Flow (hidden for non-AI domains when both shapes are N/A) */}
        {showShapeBox && (
          <div
            className={`rounded-lg bg-slate-50/90 dark:bg-slate-800/75 border border-slate-200/75 dark:border-slate-700/80 px-2.5 py-1.5 text-slate-600 dark:text-slate-300 ${
              shapeHasCjk ? 'font-sans text-[11px]' : 'font-mono text-[10.5px]'
            }`}
          >
            {hasShapes ? (
              <div className="flex items-center flex-wrap gap-x-1 gap-y-0.5 leading-snug">
                <span className="break-words">{group.inShape}</span>
                <span className="text-slate-400 dark:text-slate-500">→</span>
                <span className="break-words font-medium text-slate-700 dark:text-slate-200">
                  {group.outShape}
                </span>
              </div>
            ) : (
              <span className="text-slate-400 dark:text-slate-500 font-sans text-[11px]">
                对外维度：N/A
              </span>
            )}
          </div>
        )}

        <div className="pt-2 border-t border-paper-100 dark:border-slate-800 flex items-center justify-between text-[11.5px] font-medium text-indigo-600 dark:text-indigo-400 group-hover:text-indigo-700 dark:group-hover:text-indigo-300">
          <span>点击展开细节</span>
          <PlusCircle className="w-4 h-4 transition-transform group-hover:scale-110" />
        </div>
      </div>
    </div>
  );
}

function ArchNodeCard({ data }: NodeProps<ArchFlowNodeType>) {
  const { archNode, direction, isHighlighted, isSelected, domainProfile } = data;
  const style = DIFF_TAG_STYLE[archNode.diff_tag] ?? DIFF_TAG_STYLE.backbone;
  const diffLabel = domainProfile.graph.diffTags[archNode.diff_tag]?.label ?? style.label;
  const formulaPill = compactFormulaPill(archNode.formula_ref);
  const hasShapes =
    (Boolean(archNode.in_shape) && archNode.in_shape !== 'N/A') ||
    (Boolean(archNode.out_shape) && archNode.out_shape !== 'N/A');
  const showShapeBox = hasShapes || domainProfile.isAiCs;
  const shapeHasCjk = containsCjk(archNode.in_shape) || containsCjk(archNode.out_shape);

  return (
    <div
      className={`w-[240px] rounded-xl bg-white dark:bg-slate-900 border overflow-hidden transition-all cursor-pointer ${
        isSelected
          ? 'border-indigo-500 ring-4 ring-indigo-500/25 shadow-lg scale-[1.02]'
          : isHighlighted
            ? 'border-amber-500 ring-4 ring-amber-400/40 shadow-lg scale-[1.02]'
            : 'border-paper-300/90 dark:border-slate-700/90 shadow-sm hover:shadow-md hover:border-indigo-300 dark:hover:border-indigo-400'
      }`}
    >
      <Handle
        id="target-main"
        type="target"
        position={direction === 'LR' ? Position.Left : Position.Top}
        className="!w-2 !h-2 !bg-slate-400 !border-white dark:!border-slate-900"
      />
      <Handle
        id="source-main"
        type="source"
        position={direction === 'LR' ? Position.Right : Position.Bottom}
        className="!w-2 !h-2 !bg-slate-400 !border-white dark:!border-slate-900"
      />
      <Handle
        id="source-top"
        type="source"
        position={Position.Top}
        className="!w-1.5 !h-1.5 !opacity-0"
      />
      <Handle
        id="target-top"
        type="target"
        position={Position.Top}
        className="!w-1.5 !h-1.5 !opacity-0"
      />
      <Handle
        id="source-bottom"
        type="source"
        position={Position.Bottom}
        className="!w-1.5 !h-1.5 !opacity-0"
      />
      <Handle
        id="target-bottom"
        type="target"
        position={Position.Bottom}
        className="!w-1.5 !h-1.5 !opacity-0"
      />

      <div className={`h-[3.5px] w-full ${style.topBar}`} />

      <div className="px-3 py-2.5 space-y-2">
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1 min-w-0">
            <span
              className={`inline-flex items-center px-1.5 py-0.5 rounded-md border text-[10px] font-semibold whitespace-nowrap shrink-0 ${style.badge}`}
            >
              {diffLabel}
            </span>
            {domainProfile.isAiCs && archNode.param_state === 'trainable' && (
              <span
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-orange-50 dark:bg-orange-500/20 border border-orange-200/80 dark:border-orange-500/35 text-[10px] font-medium text-orange-700 dark:text-orange-300 whitespace-nowrap shrink-0"
                title="可训练参数模块"
              >
                <Flame className="w-2.5 h-2.5" />
                可训练
              </span>
            )}
            {domainProfile.isAiCs && archNode.param_state === 'frozen' && (
              <span
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-sky-50 dark:bg-sky-500/20 border border-sky-200/80 dark:border-sky-500/35 text-[10px] font-medium text-sky-700 dark:text-sky-300 whitespace-nowrap shrink-0"
                title="冻结参数模块"
              >
                <Snowflake className="w-2.5 h-2.5" />
                冻结
              </span>
            )}
          </div>

          {formulaPill && (
            <span
              className="px-1.5 py-0.5 rounded-md bg-indigo-50/75 dark:bg-indigo-500/20 border border-indigo-200/70 dark:border-indigo-500/35 font-mono text-[10px] text-indigo-700 dark:text-indigo-300 whitespace-nowrap shrink-0"
              title={archNode.formula_ref ?? undefined}
            >
              {formulaPill}
            </span>
          )}
        </div>

        <div className="text-[13.5px] font-semibold text-slate-800 dark:text-slate-100 leading-[1.35] line-clamp-2 break-words min-h-[20px]">
          <MathText text={archNode.label} />
        </div>

        {showShapeBox && (
          <div
            className={`rounded-lg bg-slate-50/95 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/80 px-2 py-1 leading-snug text-slate-600 dark:text-slate-300 break-words ${
              shapeHasCjk ? 'font-sans text-[11px]' : 'font-mono text-[10.5px]'
            }`}
          >
            {hasShapes ? (
              <div className="flex items-center flex-wrap gap-x-1 gap-y-0.5">
                <span className="break-words">{archNode.in_shape || 'N/A'}</span>
                <span className="text-slate-400 dark:text-slate-500">→</span>
                <span className="break-words font-medium text-slate-800 dark:text-slate-200">
                  {archNode.out_shape || 'N/A'}
                </span>
              </div>
            ) : (
              <span className="text-slate-400 dark:text-slate-500 font-sans text-[10.5px]">
                Shape: N/A
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Estimate rendered label pill width based on character width (CJK ~11px, Latin ~7px).
 */
function estimatePillSize(label: string): { width: number; height: number } {
  let w = 18;
  for (const ch of label) {
    w += /[\u4e00-\u9fff]/.test(ch) ? 11.5 : 7.2;
  }
  return { width: Math.min(168, Math.max(48, Math.ceil(w))), height: 24 };
}

function rectsOverlap(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  b: BoxRect,
  margin: number
): boolean {
  return (
    ax + aw / 2 + margin > b.x &&
    ax - aw / 2 - margin < b.x + b.width &&
    ay + ah / 2 + margin > b.y &&
    ay - ah / 2 - margin < b.y + b.height
  );
}

/**
 * Unified edge-anchored label placement solver:
 * - Samples candidate anchor points strictly ON/adjacent to the edge's own path (max perp offset <= 24px)
 *   so labels NEVER float away into unrelated empty space.
 * - Tests EVERY candidate against BOTH visible node boxes AND already-placed sibling edge labels (8px gap),
 *   eliminating overlapping label piles (like Queries / Memory K/V).
 */
function pickEdgeAnchoredLabelPos(params: {
  label: string;
  routeChannel: EdgeRouteChannel;
  direction: LayoutDirection;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  archY?: number;
  occupiedNodes: BoxRect[];
  placedLabels: BoxRect[];
}): { x: number; y: number } {
  const { label, routeChannel, direction, sx, sy, tx, ty, archY, occupiedNodes, placedLabels } =
    params;
  const { width: pw, height: ph } = estimatePillSize(label);
  const candidates: { x: number; y: number }[] = [];

  if (routeChannel === 'top-arch' || routeChannel === 'bottom-arch') {
    const ay =
      typeof archY === 'number'
        ? archY
        : routeChannel === 'top-arch'
          ? Math.min(sy, ty) - 46
          : Math.max(sy, ty) + 46;
    const nudge = routeChannel === 'top-arch' ? -18 : 18;
    const fracs = [0.5, 0.36, 0.64, 0.26, 0.74];
    for (const t of fracs) {
      candidates.push({ x: sx + (tx - sx) * t, y: ay });
    }
    for (const t of [0.5, 0.35, 0.65]) {
      candidates.push({ x: sx + (tx - sx) * t, y: ay + nudge });
    }
  } else if (direction === 'LR') {
    const midX = (sx + tx) / 2;
    const midY = (sy + ty) / 2;
    // Candidates strictly along smoothstep segments:
    // midpoint, horizontal exit/entry segments, vertical middle segment, tiny +/-16px local nudges
    candidates.push(
      { x: midX, y: midY },
      { x: sx + (midX - sx) * 0.52, y: sy },
      { x: midX + (tx - midX) * 0.48, y: ty },
      { x: midX, y: sy + (ty - sy) * 0.28 },
      { x: midX, y: sy + (ty - sy) * 0.72 },
      { x: midX, y: midY - 18 },
      { x: midX, y: midY + 18 },
      { x: sx + (midX - sx) * 0.52, y: sy - 16 },
      { x: midX + (tx - midX) * 0.48, y: ty + 16 }
    );
  } else {
    const midX = (sx + tx) / 2;
    const midY = (sy + ty) / 2;
    candidates.push(
      { x: midX, y: midY },
      { x: sx, y: sy + (midY - sy) * 0.52 },
      { x: tx, y: midY + (ty - midY) * 0.48 },
      { x: sx + (tx - sx) * 0.32, y: midY },
      { x: sx + (tx - sx) * 0.68, y: midY },
      { x: midX, y: midY - 18 },
      { x: midX, y: midY + 18 }
    );
  }

  let best = candidates[0];
  let bestPenalty = Infinity;

  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    let penalty = i * 0.2; // Slight preference for earlier (more centered) candidates

    for (const nr of occupiedNodes) {
      if (rectsOverlap(c.x, c.y, pw, ph, nr, 6)) {
        penalty += 100;
      }
    }
    for (const lr of placedLabels) {
      if (rectsOverlap(c.x, c.y, pw, ph, lr, 8)) {
        penalty += 80;
      }
    }

    if (penalty < 1) {
      placedLabels.push({
        id: `lbl_${placedLabels.length}`,
        x: c.x - pw / 2,
        y: c.y - ph / 2,
        width: pw,
        height: ph,
      });
      return c;
    }

    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      best = c;
    }
  }

  placedLabels.push({
    id: `lbl_${placedLabels.length}`,
    x: best.x - pw / 2,
    y: best.y - ph / 2,
    width: pw,
    height: ph,
  });
  return best;
}

/**
 * Multi-channel AcademicEdge:
 * - `top-arch`: clean rounded overhead channel for `loss` edges (never crosses intermediate nodes)
 * - `bottom-arch`: clean rounded underpass channel for long-span `skip` edges
 * - `main`: smoothstep orthogonal routing for adjacent `flow` & `cross` edges
 * - Label coordinates are pre-solved globally in `layoutProgressiveGraph` so labels stay anchored
 *   to their own edge and never collide with nodes or sibling labels!
 */
function AcademicEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  data,
}: EdgeProps<AcademicEdgeType>) {
  const channel = data?.routeChannel ?? 'main';
  const kind = data?.kind ?? 'flow';
  const label = data?.edgeLabel?.trim();

  let edgePath = '';
  let fallbackX = (sourceX + targetX) / 2;
  let fallbackY = (sourceY + targetY) / 2;

  if (channel === 'top-arch' || channel === 'bottom-arch') {
    const archY =
      typeof data?.archY === 'number'
        ? data.archY
        : channel === 'top-arch'
          ? Math.min(sourceY, targetY) - 52
          : Math.max(sourceY, targetY) + 52;
    const dx = targetX - sourceX;
    const r = Math.min(
      18,
      Math.abs(dx) / 4,
      Math.abs(archY - sourceY) / 2,
      Math.abs(archY - targetY) / 2
    );
    const dirX = dx >= 0 ? 1 : -1;
    const dirY1 = archY < sourceY ? -1 : 1;
    const dirY2 = targetY > archY ? 1 : -1;

    if (r >= 4 && Math.abs(dx) > 20) {
      edgePath = [
        `M ${sourceX} ${sourceY}`,
        `L ${sourceX} ${archY - dirY1 * r}`,
        `Q ${sourceX} ${archY} ${sourceX + dirX * r} ${archY}`,
        `L ${targetX - dirX * r} ${archY}`,
        `Q ${targetX} ${archY} ${targetX} ${archY + dirY2 * r}`,
        `L ${targetX} ${targetY}`,
      ].join(' ');
    } else {
      edgePath = `M ${sourceX} ${sourceY} L ${sourceX} ${archY} L ${targetX} ${archY} L ${targetX} ${targetY}`;
    }

    fallbackX = (sourceX + targetX) / 2;
    fallbackY = archY;
  } else {
    const [path, lx, ly] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: 16,
    });
    edgePath = path;
    fallbackX = lx;
    fallbackY = ly;
  }

  const labelX = typeof data?.labelX === 'number' ? data.labelX : fallbackX;
  const labelY = typeof data?.labelY === 'number' ? data.labelY : fallbackY;

  const labelColor =
    kind === 'skip'
      ? 'text-indigo-700 dark:text-indigo-300 border-indigo-200/90 dark:border-indigo-500/40'
      : kind === 'loss'
        ? 'text-rose-700 dark:text-rose-300 border-rose-200/90 dark:border-rose-500/40'
        : kind === 'cross'
          ? 'text-teal-700 dark:text-teal-300 border-teal-200/90 dark:border-teal-500/40'
          : 'text-slate-600 dark:text-slate-300 border-slate-200/90 dark:border-slate-700';

  return (
    <>
      <BaseEdge id={id} path={edgePath} style={style} markerEnd={markerEnd} />
      {label && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'all',
              zIndex: 18,
            }}
            title={label}
            className={`nodrag nopan max-w-[168px] truncate px-2 py-0.5 rounded-full bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border shadow-sm font-sans text-[11px] font-medium leading-tight ${labelColor}`}
          >
            <MathText text={label} />
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = {
  archNode: ArchNodeCard,
  zoneNode: ZoneGroupCard,
  macroSummaryNode: MacroSummaryCard,
};

const edgeTypes = {
  academicEdge: AcademicEdge,
};

const NODE_WIDTH = 240;
const NODE_HEIGHT = 122;
const SUMMARY_WIDTH = 278;
const SUMMARY_HEIGHT = 236;

function buildEdgeVisual(kind: EdgeKind): {
  animated: boolean;
  style: React.CSSProperties;
  markerEnd: { type: MarkerType; color: string; width: number; height: number };
} {
  switch (kind) {
    case 'skip':
      return {
        animated: true,
        style: { stroke: '#6366f1', strokeWidth: 1.9, strokeDasharray: '6 4' },
        markerEnd: { type: MarkerType.ArrowClosed, color: '#6366f1', width: 15, height: 15 },
      };
    case 'loss':
      return {
        animated: false,
        style: { stroke: '#e11d48', strokeWidth: 1.9, strokeDasharray: '5 4' },
        markerEnd: { type: MarkerType.ArrowClosed, color: '#e11d48', width: 15, height: 15 },
      };
    case 'cross':
      return {
        animated: true,
        style: { stroke: '#0d9488', strokeWidth: 1.8, strokeDasharray: '4 3' },
        markerEnd: { type: MarkerType.ArrowClosed, color: '#0d9488', width: 15, height: 15 },
      };
    case 'flow':
    default:
      return {
        animated: false,
        style: { stroke: '#64748b', strokeWidth: 1.8 },
        markerEnd: { type: MarkerType.ArrowClosed, color: '#64748b', width: 15, height: 15 },
      };
  }
}

interface LayoutResult {
  flowNodes: CombinedFlowNode[];
  flowEdges: AcademicEdgeType[];
  exportZones: ExportZoneRect[];
  exportNodes: ExportNodeRect[];
  exportEdges: ArchEdge[];
}

function layoutProgressiveGraph(params: {
  graph: ArchitectureGraph;
  macroGroups: MacroGroup[];
  expandedGroupIds: Set<string>;
  direction: LayoutDirection;
  domainProfile: DomainUiProfile;
  onExpandGroup: (groupId: string) => void;
  onCollapseGroup: (groupId: string) => void;
}): LayoutResult {
  const {
    graph,
    macroGroups,
    expandedGroupIds,
    direction,
    domainProfile,
    onExpandGroup,
    onCollapseGroup,
  } = params;

  const validIds = new Set(graph.nodes.map((n) => n.id));
  const validEdges = graph.edges.filter(
    (e) => validIds.has(e.source) && validIds.has(e.target) && e.source !== e.target
  );

  const nodeToGroup = new Map<string, MacroGroup>();
  for (const g of macroGroups) {
    for (const n of g.nodes) nodeToGroup.set(n.id, g);
  }

  const PAD_X = 26;
  const PAD_TOP = 50;
  const PAD_BOTTOM = 28;

  const macroBoxes = new Map<
    string,
    {
      group: MacroGroup;
      expanded: boolean;
      width: number;
      height: number;
      localPositions: Map<string, { x: number; y: number }>;
    }
  >();

  for (const grp of macroGroups) {
    const isExpanded = expandedGroupIds.has(grp.groupId);
    if (!isExpanded) {
      macroBoxes.set(grp.groupId, {
        group: grp,
        expanded: false,
        width: SUMMARY_WIDTH,
        height: SUMMARY_HEIGHT,
        localPositions: new Map(),
      });
      continue;
    }

    const sub = new dagre.graphlib.Graph();
    sub.setDefaultEdgeLabel(() => ({}));
    sub.setGraph({
      rankdir: direction,
      nodesep: 46,
      ranksep: 122,
      edgesep: 26,
      marginx: 0,
      marginy: 0,
    });

    for (const m of grp.nodes) {
      sub.setNode(m.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
    }
    for (const e of validEdges) {
      if (grp.nodeIds.has(e.source) && grp.nodeIds.has(e.target)) {
        sub.setEdge(e.source, e.target);
      }
    }
    dagre.layout(sub);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const rawPos = new Map<string, { x: number; y: number }>();

    for (const m of grp.nodes) {
      const p = sub.node(m.id);
      const x = (p?.x ?? 0) - NODE_WIDTH / 2;
      const y = (p?.y ?? 0) - NODE_HEIGHT / 2;
      rawPos.set(m.id, { x, y });
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + NODE_WIDTH);
      maxY = Math.max(maxY, y + NODE_HEIGHT);
    }

    const localPositions = new Map<string, { x: number; y: number }>();
    for (const [id, p] of rawPos.entries()) {
      localPositions.set(id, {
        x: p.x - minX + PAD_X,
        y: p.y - minY + PAD_TOP,
      });
    }

    macroBoxes.set(grp.groupId, {
      group: grp,
      expanded: true,
      width: Math.max(NODE_WIDTH + PAD_X * 2, maxX - minX + PAD_X * 2),
      height: Math.max(NODE_HEIGHT + PAD_TOP + PAD_BOTTOM, maxY - minY + PAD_TOP + PAD_BOTTOM),
      localPositions,
    });
  }

  const macroDag = new dagre.graphlib.Graph();
  macroDag.setDefaultEdgeLabel(() => ({}));
  macroDag.setGraph({
    rankdir: direction,
    nodesep: 56,
    ranksep: 132,
    edgesep: 30,
    marginx: 28,
    marginy: 28,
  });

  for (const [gId, box] of macroBoxes.entries()) {
    macroDag.setNode(gId, { width: box.width, height: box.height });
  }

  const macroEdgePairs = new Set<string>();
  for (const e of validEdges) {
    const sg = nodeToGroup.get(e.source);
    const tg = nodeToGroup.get(e.target);
    if (sg && tg && sg.groupId !== tg.groupId) {
      const key = `${sg.groupId}->${tg.groupId}`;
      if (!macroEdgePairs.has(key)) {
        macroEdgePairs.add(key);
        macroDag.setEdge(sg.groupId, tg.groupId);
      }
    }
  }
  if (macroEdgePairs.size === 0 && macroGroups.length > 1) {
    for (let i = 0; i < macroGroups.length - 1; i += 1) {
      macroDag.setEdge(macroGroups[i].groupId, macroGroups[i + 1].groupId);
    }
  }

  dagre.layout(macroDag);

  const flowNodes: CombinedFlowNode[] = [];
  const exportZones: ExportZoneRect[] = [];
  const exportNodes: ExportNodeRect[] = [];
  const visibleNodeRects = new Map<string, BoxRect>();
  const allOccupiedRects: BoxRect[] = [];

  for (const grp of macroGroups) {
    const box = macroBoxes.get(grp.groupId)!;
    const mp = macroDag.node(grp.groupId);
    const originX = (mp?.x ?? 0) - box.width / 2;
    const originY = (mp?.y ?? 0) - box.height / 2;
    const palette = ZONE_PALETTES[grp.paletteIndex % ZONE_PALETTES.length];

    if (!box.expanded) {
      // Explicit numeric width/height/initialWidth/initialHeight fixes React Flow v12 MiniMap!
      flowNodes.push({
        id: grp.groupId,
        type: 'macroSummaryNode',
        position: { x: originX, y: originY },
        width: SUMMARY_WIDTH,
        height: SUMMARY_HEIGHT,
        initialWidth: SUMMARY_WIDTH,
        initialHeight: SUMMARY_HEIGHT,
        zIndex: 5,
        data: {
          group: grp,
          direction,
          domainProfile,
          onExpandGroup,
        },
      });

      const rect: BoxRect = {
        id: grp.groupId,
        x: originX,
        y: originY,
        width: SUMMARY_WIDTH,
        height: SUMMARY_HEIGHT,
      };
      visibleNodeRects.set(grp.groupId, rect);
      allOccupiedRects.push(rect);

      exportNodes.push({
        node: {
          id: grp.groupId,
          label: `${grp.label} (${grp.nodes.length} 模块)`,
          diff_tag: grp.dominantTag,
          in_shape: grp.inShape,
          out_shape: grp.outShape,
          summary: grp.summaryText,
          anchor_ids: [],
        },
        x: originX,
        y: originY,
        width: SUMMARY_WIDTH,
        height: SUMMARY_HEIGHT,
      });
    } else {
      flowNodes.push({
        id: `zone_${grp.groupId}`,
        type: 'zoneNode',
        position: { x: originX, y: originY },
        width: box.width,
        height: box.height,
        initialWidth: box.width,
        initialHeight: box.height,
        selectable: false,
        draggable: false,
        focusable: false,
        zIndex: -1,
        data: {
          groupId: grp.groupId,
          label: grp.label,
          subCount: grp.nodes.length,
          tintClass: palette.tintClass,
          badgeClass: palette.badgeClass,
          width: box.width,
          height: box.height,
          onCollapseGroup,
        },
      });

      exportZones.push({
        id: `zone_${grp.groupId}`,
        label: grp.label,
        x: originX,
        y: originY,
        width: box.width,
        height: box.height,
        tintFill: palette.tintFill,
        tintStroke: palette.tintStroke,
        badgeBg: palette.badgeBg,
        badgeText: palette.badgeText,
      });

      for (const archNode of grp.nodes) {
        const lp = box.localPositions.get(archNode.id) ?? { x: PAD_X, y: PAD_TOP };
        const nx = originX + lp.x;
        const ny = originY + lp.y;
        flowNodes.push({
          id: archNode.id,
          type: 'archNode',
          position: { x: nx, y: ny },
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
          initialWidth: NODE_WIDTH,
          initialHeight: NODE_HEIGHT,
          zIndex: 5,
          data: {
            archNode,
            direction,
            isHighlighted: false,
            isSelected: false,
            domainProfile,
          },
        });

        const rect: BoxRect = {
          id: archNode.id,
          x: nx,
          y: ny,
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
        };
        visibleNodeRects.set(archNode.id, rect);
        allOccupiedRects.push(rect);

        exportNodes.push({
          node: archNode,
          x: nx,
          y: ny,
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
        });
      }
    }
  }

  // Aggregate & deduplicate edges between visible endpoints
  const mergedEdgesMap = new Map<
    string,
    {
      source: string;
      target: string;
      kind: EdgeKind;
      labels: string[];
    }
  >();

  for (const e of validEdges) {
    const sg = nodeToGroup.get(e.source);
    const tg = nodeToGroup.get(e.target);
    if (!sg || !tg) continue;

    const srcVisible = expandedGroupIds.has(sg.groupId) ? e.source : sg.groupId;
    const dstVisible = expandedGroupIds.has(tg.groupId) ? e.target : tg.groupId;
    if (srcVisible === dstVisible) continue;

    const pairKey = `${srcVisible}->${dstVisible}`;
    const existing = mergedEdgesMap.get(pairKey);
    const lbl = e.label?.trim();

    if (!existing) {
      mergedEdgesMap.set(pairKey, {
        source: srcVisible,
        target: dstVisible,
        kind: e.kind,
        labels: lbl ? [lbl] : [],
      });
    } else {
      if (EDGE_KIND_PRIORITY[e.kind] > EDGE_KIND_PRIORITY[existing.kind]) {
        existing.kind = e.kind;
      }
      if (lbl && !existing.labels.includes(lbl)) {
        existing.labels.push(lbl);
      }
    }
  }

  // Assign non-intersecting routing channels for ALL edge kinds (flow/cross/skip/loss)
  // whenever direct corridor is obstructed by any intermediate node or expanded zone!
  const flowEdges: AcademicEdgeType[] = [];
  const exportEdges: ArchEdge[] = [];
  const placedLabelRects: BoxRect[] = [];
  const zoneObstacleRects: BoxRect[] = exportZones.map((z) => ({
    id: z.id,
    x: z.x,
    y: z.y,
    width: z.width,
    height: z.height,
  }));
  let eIdx = 0;
  let topArchCount = 0;
  let bottomArchCount = 0;

  for (const item of mergedEdgesMap.values()) {
    const combinedLabel = item.labels.slice(0, 2).join(' / ') || undefined;
    const visual = buildEdgeVisual(item.kind);
    const id = `ae_${eIdx++}_${item.source}_${item.target}`;

    const srcRect = visibleNodeRects.get(item.source);
    const dstRect = visibleNodeRects.get(item.target);

    let routeChannel: EdgeRouteChannel = 'main';
    let sourceHandle = 'source-main';
    let targetHandle = 'target-main';
    let archY: number | undefined;

    if (direction === 'LR' && srcRect && dstRect) {
      const srcRight = srcRect.x + srcRect.width;
      const dstLeft = dstRect.x;
      const backward = dstLeft < srcRect.x + 12;

      const spanMinX = backward ? Math.min(srcRect.x, dstRect.x) : Math.min(srcRight, dstLeft);
      const spanMaxX = backward
        ? Math.max(srcRight, dstRect.x + dstRect.width)
        : Math.max(srcRight, dstLeft);

      const srcMidY = srcRect.y + srcRect.height / 2;
      const dstMidY = dstRect.y + dstRect.height / 2;
      const corrMinY = Math.min(srcMidY, dstMidY) - 22;
      const corrMaxY = Math.max(srcMidY, dstMidY) + 22;

      // Check direct corridor against ALL other visible nodes with +14px safety margin
      const corridorObstacles = allOccupiedRects.filter((r) => {
        if (r.id === item.source || r.id === item.target) return false;
        const pad = 14;
        const xHit = r.x + r.width + pad > spanMinX && r.x - pad < spanMaxX;
        const yHit = r.y + r.height + pad > corrMinY && r.y - pad < corrMaxY;
        return xHit && yHit;
      });

      // Also collect all boxes (nodes + expanded zone containers) inside the horizontal span
      // so bypass lanes strictly clear every card & dashed container header
      const spanObstacles = [...allOccupiedRects, ...zoneObstacleRects].filter((r) => {
        if (r.id === item.source || r.id === item.target) return false;
        const fullMinX = Math.min(srcRect.x, dstRect.x);
        const fullMaxX = Math.max(srcRight, dstRect.x + dstRect.width);
        return r.x + r.width > fullMinX + 10 && r.x < fullMaxX - 10;
      });

      const horizontalJump = Math.abs(dstLeft - srcRight) > 170;
      const needsBypass =
        corridorObstacles.length > 0 ||
        backward ||
        item.kind === 'loss' ||
        (item.kind === 'skip' && horizontalJump);

      if (needsBypass) {
        const useTop =
          item.kind === 'loss'
            ? true
            : item.kind === 'skip'
              ? false
              : topArchCount <= bottomArchCount;

        if (useTop) {
          routeChannel = 'top-arch';
          sourceHandle = 'source-top';
          targetHandle = 'target-top';
          const minObstacleTop = Math.min(
            srcRect.y,
            dstRect.y,
            ...spanObstacles.map((r) => r.y)
          );
          archY = minObstacleTop - 36 - topArchCount * 32;
          topArchCount += 1;
        } else {
          routeChannel = 'bottom-arch';
          sourceHandle = 'source-bottom';
          targetHandle = 'target-bottom';
          const maxObstacleBottom = Math.max(
            srcRect.y + srcRect.height,
            dstRect.y + dstRect.height,
            ...spanObstacles.map((r) => r.y + r.height)
          );
          archY = maxObstacleBottom + 36 + bottomArchCount * 32;
          bottomArchCount += 1;
        }
      }
    }

    // Compute exact handle anchor coords & globally collision-free label position
    let labelX: number | undefined;
    let labelY: number | undefined;
    if (combinedLabel && srcRect && dstRect) {
      let sx = 0;
      let sy = 0;
      let tx = 0;
      let ty = 0;

      if (routeChannel === 'top-arch') {
        sx = srcRect.x + srcRect.width / 2;
        sy = srcRect.y;
        tx = dstRect.x + dstRect.width / 2;
        ty = dstRect.y;
      } else if (routeChannel === 'bottom-arch') {
        sx = srcRect.x + srcRect.width / 2;
        sy = srcRect.y + srcRect.height;
        tx = dstRect.x + dstRect.width / 2;
        ty = dstRect.y + dstRect.height;
      } else if (direction === 'LR') {
        sx = srcRect.x + srcRect.width;
        sy = srcRect.y + srcRect.height / 2;
        tx = dstRect.x;
        ty = dstRect.y + dstRect.height / 2;
      } else {
        sx = srcRect.x + srcRect.width / 2;
        sy = srcRect.y + srcRect.height;
        tx = dstRect.x + dstRect.width / 2;
        ty = dstRect.y;
      }

      const pos = pickEdgeAnchoredLabelPos({
        label: combinedLabel,
        routeChannel,
        direction,
        sx,
        sy,
        tx,
        ty,
        archY,
        occupiedNodes: allOccupiedRects,
        placedLabels: placedLabelRects,
      });
      labelX = pos.x;
      labelY = pos.y;
    }

    flowEdges.push({
      id,
      source: item.source,
      target: item.target,
      sourceHandle,
      targetHandle,
      type: 'academicEdge',
      animated: visual.animated,
      style: visual.style,
      markerEnd: visual.markerEnd,
      zIndex: 2,
      data: {
        edgeLabel: combinedLabel,
        kind: item.kind,
        routeChannel,
        archY,
        labelX,
        labelY,
      },
    });
    exportEdges.push({
      id,
      source: item.source,
      target: item.target,
      kind: item.kind,
      label: combinedLabel,
    });
  }

  return { flowNodes, flowEdges, exportZones, exportNodes, exportEdges };
}

interface ArchCanvasBodyProps extends ArchGraphProps {
  direction: LayoutDirection;
  onToggleDirection: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  expandedGroupIds: Set<string>;
  onExpandGroup: (groupId: string) => void;
  onCollapseGroup: (groupId: string) => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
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
  onEditGraph,
  onReviseGraph,
  isStreaming,
  elapsedText,
  stageMessage,
  stoppedManually = false,
  canResumePartial = false,
  onResumeAnalysis,
  onRestartAnalysis,
  onOpenSettings,
  isDark = false,
  direction,
  onToggleDirection,
  isFullscreen,
  onToggleFullscreen,
  expandedGroupIds,
  onExpandGroup,
  onCollapseGroup,
  onExpandAll,
  onCollapseAll,
  lastFocusedGroupId,
  focusTrigger,
  graphIdentity,
}: ArchCanvasBodyProps) {
  const { fitView } = useReactFlow();
  const domainProfile = useMemo(
    () =>
      getEffectiveUiProfile(
        domain,
        graph?.diagram_mode === 'survey_taxonomy' ? 'review_survey' : paperType
      ),
    [domain, graph?.diagram_mode, paperType]
  );

  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<'svg' | 'png' | null>(null);
  const [exportToast, setExportToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [tagHelpOpen, setTagHelpOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editInstruction, setEditInstruction] = useState('');
  const [editing, setEditing] = useState(false);
  const [editFeedback, setEditFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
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

  const macroGroups = useMemo(() => {
    if (!graph || graph.nodes.length === 0) return [];
    return buildMacroGroups(graph);
  }, [graph]);

  const highlightedSet = useMemo(() => new Set(highlightedNodeIds), [highlightedNodeIds]);

  const baseLayout = useMemo(() => {
    if (!graph || graph.nodes.length === 0) {
      return {
        flowNodes: [] as CombinedFlowNode[],
        flowEdges: [] as AcademicEdgeType[],
        exportZones: [] as ExportZoneRect[],
        exportNodes: [] as ExportNodeRect[],
        exportEdges: [] as ArchEdge[],
      };
    }
    return layoutProgressiveGraph({
      graph,
      macroGroups,
      expandedGroupIds,
      direction,
      domainProfile,
      onExpandGroup,
      onCollapseGroup,
    });
  }, [
    graph,
    macroGroups,
    expandedGroupIds,
    direction,
    domainProfile,
    onExpandGroup,
    onCollapseGroup,
  ]);

  const flowNodes = useMemo(() => {
    return baseLayout.flowNodes.map((node) => {
      if (node.type !== 'archNode') return node;
      const isHighlighted = highlightedSet.has(node.id);
      const isSelected = selectedNodeId === node.id;
      if (
        node.data.isHighlighted === isHighlighted &&
        node.data.isSelected === isSelected
      ) {
        return node;
      }
      return {
        ...node,
        data: {
          ...node.data,
          isHighlighted,
          isSelected,
        },
      };
    });
  }, [baseLayout.flowNodes, highlightedSet, selectedNodeId]);

  const { flowEdges, exportZones, exportNodes, exportEdges } = baseLayout;

  const flowNodesRef = useRef<CombinedFlowNode[]>([]);
  flowNodesRef.current = flowNodes;
  const macroGroupsRef = useRef<MacroGroup[]>([]);
  macroGroupsRef.current = macroGroups;
  const expandedGroupIdsRef = useRef<Set<string>>(expandedGroupIds);
  expandedGroupIdsRef.current = expandedGroupIds;
  const lastFocusedGroupIdRef = useRef<string | null>(lastFocusedGroupId);
  lastFocusedGroupIdRef.current = lastFocusedGroupId;

  useEffect(() => {
    if (flowNodesRef.current.length === 0) return;

    const timer = window.setTimeout(() => {
      const currentNodes = flowNodesRef.current;
      if (currentNodes.length === 0) return;
      const focusedId = lastFocusedGroupIdRef.current;
      const currentExpanded = expandedGroupIdsRef.current;
      if (focusedId && currentExpanded.has(focusedId)) {
        const grp = macroGroupsRef.current.find((g) => g.groupId === focusedId);
        if (grp) {
          const targetIds = new Set<string>([`zone_${grp.groupId}`, ...grp.nodeIds]);
          const targets = currentNodes.filter((n) => targetIds.has(n.id));
          if (targets.length > 0) {
            fitView({ nodes: targets, padding: 0.24, minZoom: 0.52, maxZoom: 1.15, duration: 420 });
            return;
          }
        }
      }
      fitView({ padding: 0.18, minZoom: 0.42, maxZoom: 1.12, duration: 360 });
    }, 65);

    return () => window.clearTimeout(timer);
  }, [focusTrigger, direction, isFullscreen, graphIdentity, fitView]);

  useEffect(() => {
    if (highlightedNodeIds.length === 0) return;
    const t = window.setTimeout(() => {
      const targets = flowNodesRef.current.filter(
        (n) => n.type === 'archNode' && highlightedNodeIds.includes(n.id)
      );
      if (targets.length === 0) return;
      fitView({ nodes: targets, padding: 0.36, duration: 400, maxZoom: 1.18 });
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

  const handleExport = async (format: 'svg' | 'png') => {
    if (!graph || exportingFormat) return;
    setExportMenuOpen(false);
    setExportingFormat(format);
    try {
      const svgStr = buildArchitectureSvgString({
        title: graph.diagram_title || domainProfile.graph.defaultTitle,
        direction,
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

  const handleSubmitEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onEditGraph || !editInstruction.trim() || editing) return;
    setEditing(true);
    setEditFeedback(null);
    try {
      const res = await onEditGraph(editInstruction.trim());
      setEditInstruction('');
      const tok = res.usage_stats?.total_tokens;
      setEditFeedback({
        type: 'ok',
        text: tok
          ? `已局部更新架构图（本次微调消耗 ${tok.toLocaleString()} tokens）`
          : '已局部更新架构图',
      });
    } catch (err) {
      setEditFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '微调架构图失败',
      });
    } finally {
      setEditing(false);
    }
  };

  if (!graph || graph.nodes.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center bg-paper-50/70 dark:bg-slate-950 text-center px-6">
        {isStreaming ? (
          <div className="space-y-3 max-w-md rounded-2xl border border-paper-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 px-6 py-5 shadow-sm">
            <Loader2 className="w-6 h-6 animate-spin text-indigo-600 dark:text-indigo-400 mx-auto" />
            <p className="text-sm font-semibold text-ink-900 dark:text-slate-100 leading-snug">
              {stageMessage || domainProfile.graph.loadingHeadline}
            </p>
            <p className="text-xs text-ink-500 dark:text-slate-400 leading-relaxed">
              {domainProfile.graph.loadingSubtext}
            </p>
            {elapsedText && (
              <p className="text-xs font-mono text-indigo-600 dark:text-indigo-300 font-medium">
                {elapsedText}
              </p>
            )}
          </div>
        ) : stoppedManually ? (
          <div className="space-y-3 max-w-md rounded-2xl border border-amber-200/80 dark:border-amber-500/30 bg-white/90 dark:bg-slate-900/90 px-6 py-5 shadow-sm">
            <div className="mx-auto w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400">
              <Square className="w-4 h-4 fill-current" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-semibold text-ink-900 dark:text-slate-100">
                解析已手动停止（未完成）
              </p>
              <p className="text-xs text-ink-500 dark:text-slate-400 leading-relaxed">
                {canResumePartial
                  ? '已保留同一模型生成的 Stage 1 速览与术语断点，你可以直接续跑剩余架构图与创新点解析，或切换模型重新解析。'
                  : '本次解析已在完成前中断。你可以先阅读左侧原文，或随时重新启动解析 / 切换更快的模型。'}
              </p>
            </div>
            <div className="flex items-center justify-center flex-wrap gap-2 pt-1">
              {canResumePartial && onResumeAnalysis && (
                <button
                  type="button"
                  onClick={onResumeAnalysis}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>继续完成解析</span>
                </button>
              )}
              {onRestartAnalysis && (
                <button
                  type="button"
                  onClick={onRestartAnalysis}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors ${
                    canResumePartial
                      ? 'border border-paper-300 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-800 dark:text-slate-200'
                      : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm'
                  }`}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>完全重新解析</span>
                </button>
              )}
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-700 dark:text-slate-300 text-xs font-medium transition-colors"
                >
                  <Settings2 className="w-3.5 h-3.5" />
                  <span>切换模型设置</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3 max-w-sm">
            <Layers className="w-7 h-7 text-ink-400 dark:text-slate-500 mx-auto" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-ink-700 dark:text-slate-300">
                {domainProfile.graph.emptyTitle}
              </p>
              <p className="text-xs text-ink-400 dark:text-slate-500">
                {canResumePartial
                  ? `该论文已保存 Stage 1 断点，可一键续跑生成完整${domainProfile.graph.sectionTitle}与证据链。`
                  : '你可以先浏览左侧 PDF 原文，或随时点击下方按钮开始 AI 结构化解析。'}
              </p>
            </div>
            {(onResumeAnalysis || onRestartAnalysis) && (
              <div className="flex items-center justify-center flex-wrap gap-2 pt-1">
                {canResumePartial && onResumeAnalysis && (
                  <button
                    type="button"
                    onClick={onResumeAnalysis}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>继续完成解析</span>
                  </button>
                )}
                {onRestartAnalysis && (
                  <button
                    type="button"
                    onClick={onRestartAnalysis}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-800 dark:text-slate-200 text-xs font-medium transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{canResumePartial ? '完全重新解析' : '开始 AI 解析'}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  const allCollapsed = expandedGroupIds.size === 0;
  const allExpanded = macroGroups.length > 0 && expandedGroupIds.size >= macroGroups.length;
  const isSelectedNodeLocated =
    Boolean(selectedNode) && activeHighlightKey === `node:${selectedNode?.id}`;

  return (
    <div className="relative h-full w-full flex flex-col bg-paper-50/60 dark:bg-slate-950 overflow-hidden">
      {/* Graph Header Toolbar */}
      <div className="shrink-0 px-3.5 py-2 bg-white/95 dark:bg-slate-900/95 border-b border-paper-200 dark:border-slate-800 flex items-center justify-between gap-2 z-20 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-ink-900 dark:text-slate-100 truncate max-w-[200px]">
            {graph.diagram_title || domainProfile.graph.defaultTitle}
          </span>
          <span className="px-2 py-0.5 rounded-full bg-paper-100 dark:bg-slate-800 border border-paper-200 dark:border-slate-700 text-[10px] font-medium text-ink-600 dark:text-slate-300 shrink-0 whitespace-nowrap hidden sm:inline-flex">
            {DIAGRAM_MODE_LABELS[graph.diagram_mode] || graph.diagram_mode}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
          {/* One-Click Macro Block Expand / Collapse Controls */}
          <div className="inline-flex items-center rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 p-0.5">
            <button
              type="button"
              onClick={onCollapseAll}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-all whitespace-nowrap ${
                allCollapsed
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-700'
              }`}
              title="将所有模块收起为宏观阶段总结大块"
            >
              <FoldHorizontal className="w-3 h-3" />
              <span>一键总结为大块</span>
            </button>
            <button
              type="button"
              onClick={onExpandAll}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-all whitespace-nowrap ${
                allExpanded
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-700'
              }`}
              title="展开所有阶段块查看全部内部细分模块"
            >
              <UnfoldHorizontal className="w-3 h-3" />
              <span>一键展开全部块</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onToggleDirection}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-[11px] font-medium text-ink-700 dark:text-slate-200 transition-colors whitespace-nowrap"
            title="切换横向(LR) / 纵向(TB)分阶段排布"
          >
            {direction === 'LR' ? (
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

          {onReviseGraph && (
            <button
              type="button"
              onClick={() => {
                if (isFullscreen) onToggleFullscreen();
                onReviseGraph();
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-indigo-200/80 dark:border-indigo-500/40 bg-indigo-50/75 dark:bg-indigo-500/15 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 text-indigo-700 dark:text-indigo-300 text-[11px] font-medium transition-colors whitespace-nowrap"
              title="打开 AI 局部纠错弹窗修正流程图错误（支持撤销，不重跑其他模块）"
            >
              <Wand2 className="w-3 h-3" />
              <span className="hidden lg:inline">AI 纠错</span>
            </button>
          )}

          {!onReviseGraph && onEditGraph && (
            <button
              type="button"
              onClick={() => setEditOpen((v) => !v)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors whitespace-nowrap ${
                editOpen
                  ? 'bg-indigo-600 border-indigo-600 text-white'
                  : 'border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-700 dark:text-slate-200'
              }`}
              title="通过自然语言指令局部微调当前架构图，无需整篇重跑"
            >
              <Wand2 className="w-3 h-3" />
              <span className="hidden lg:inline">微调</span>
            </button>
          )}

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
              <span className="hidden xl:inline">
                {exportingFormat ? '导出中...' : '导出图'}
              </span>
            </button>
            {exportMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-36 rounded-xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 shadow-lg py-1 z-30 text-xs">
                <button
                  type="button"
                  onClick={() => handleExport('svg')}
                  className="w-full text-left px-3 py-1.5 hover:bg-paper-100 dark:hover:bg-slate-800 text-ink-800 dark:text-slate-200 font-medium"
                >
                  导出矢量 SVG
                </button>
                <button
                  type="button"
                  onClick={() => handleExport('png')}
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
                <span className="hidden xl:inline">全屏</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Compact Secondary Legend Bar: 4 Edge Styles + Node Semantic Dots */}
      <div className="shrink-0 px-3.5 py-1.5 bg-paper-50/95 dark:bg-slate-900/75 border-b border-paper-200/80 dark:border-slate-800/90 flex items-center justify-between flex-wrap gap-x-4 gap-y-1 text-[10.5px] text-slate-600 dark:text-slate-400 z-10">
        <div className="flex items-center flex-wrap gap-x-3.5 gap-y-1">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <svg width="20" height="8" viewBox="0 0 20 8" aria-hidden="true">
              <line x1="0" y1="4" x2="20" y2="4" stroke="#64748b" strokeWidth="2" />
            </svg>
            {domainProfile.graph.edgeLegends.flow}
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <svg width="20" height="8" viewBox="0 0 20 8" aria-hidden="true">
              <line
                x1="0"
                y1="4"
                x2="20"
                y2="4"
                stroke="#6366f1"
                strokeWidth="2"
                strokeDasharray="4 3"
              />
            </svg>
            {domainProfile.graph.edgeLegends.skip}
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <svg width="20" height="8" viewBox="0 0 20 8" aria-hidden="true">
              <line
                x1="0"
                y1="4"
                x2="20"
                y2="4"
                stroke="#0d9488"
                strokeWidth="2"
                strokeDasharray="2.5 2.5"
              />
            </svg>
            {domainProfile.graph.edgeLegends.cross}
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <svg width="20" height="8" viewBox="0 0 20 8" aria-hidden="true">
              <line
                x1="0"
                y1="4"
                x2="20"
                y2="4"
                stroke="#e11d48"
                strokeWidth="2"
                strokeDasharray="4 3"
              />
            </svg>
            {domainProfile.graph.edgeLegends.loss}
          </span>
        </div>

        <div className="flex items-center gap-2.5 text-[10px]">
          <div className="hidden lg:flex items-center gap-2.5">
            {(['proposed', 'modified', 'backbone', 'loss', 'io'] as DiffTag[]).map((tag) => (
              <span key={tag} className="inline-flex items-center gap-1 whitespace-nowrap">
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: DIFF_TAG_STYLE[tag].minimap }}
                />
                {domainProfile.graph.diffTags[tag].label}
              </span>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setTagHelpOpen((v) => !v)}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium transition-colors whitespace-nowrap ${
              tagHelpOpen
                ? 'bg-indigo-100 dark:bg-indigo-500/25 text-indigo-800 dark:text-indigo-200'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-paper-200/70 dark:hover:bg-slate-800'
            }`}
            title="点击查看 5 类节点标记的含义说明"
          >
            <HelpCircle className="w-3 h-3" />
            <span>标记说明</span>
          </button>
        </div>
      </div>

      {/* Module Diff Tag Explanation Popover */}
      {tagHelpOpen && (
        <div className="shrink-0 bg-indigo-50/85 dark:bg-indigo-950/50 border-b border-indigo-200/80 dark:border-indigo-500/30 px-3.5 py-2.5 text-[11px] text-ink-800 dark:text-slate-200 z-10">
          <div className="flex items-start justify-between gap-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-x-4 gap-y-1.5 flex-1">
              {(['proposed', 'modified', 'backbone', 'loss', 'io'] as DiffTag[]).map((tag) => {
                const cfg = DIFF_TAG_STYLE[tag];
                const semantic = domainProfile.graph.diffTags[tag];
                return (
                  <div key={tag} className="flex items-baseline gap-1.5 leading-relaxed">
                    <span
                      className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-semibold whitespace-nowrap shrink-0 ${cfg.badge}`}
                    >
                      {semantic.label}
                    </span>
                    <span className="text-slate-600 dark:text-slate-300">{semantic.desc}</span>
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => setTagHelpOpen(false)}
              className="p-0.5 rounded text-ink-400 dark:text-slate-400 hover:text-ink-800 dark:hover:text-slate-100 shrink-0"
              aria-label="关闭标记说明"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Expandable Incremental Graph Refinement Bar */}
      {editOpen && onEditGraph && (
        <div className="shrink-0 bg-indigo-50/70 dark:bg-indigo-950/40 border-b border-indigo-200/80 dark:border-indigo-500/30 px-3.5 py-2 space-y-1.5 z-10">
          <form onSubmit={handleSubmitEdit} className="flex items-center gap-2">
            <Wand2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <input
              type="text"
              value={editInstruction}
              onChange={(e) => setEditInstruction(e.target.value)}
              disabled={editing}
              placeholder={domainProfile.graph.editPlaceholder}
              className="flex-1 min-w-0 rounded-lg border border-indigo-200 dark:border-indigo-500/40 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!editInstruction.trim() || editing}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium disabled:opacity-45 transition-colors shrink-0"
            >
              {editing ? (
                <>
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>微调中...</span>
                </>
              ) : (
                <>
                  <Send className="w-3 h-3" />
                  <span>局部更新</span>
                </>
              )}
            </button>
          </form>
          {editFeedback && (
            <div
              className={`text-[11px] flex items-center justify-between gap-2 ${
                editFeedback.type === 'ok'
                  ? 'text-emerald-800 dark:text-emerald-300'
                  : 'text-rose-700 dark:text-rose-300'
              }`}
            >
              <span>{editFeedback.text}</span>
              <button
                type="button"
                onClick={() => setEditFeedback(null)}
                className="opacity-70 hover:opacity-100"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* ReactFlow Canvas */}
      <div className="flex-1 relative">
        {/* Export Feedback Toast */}
        {exportToast && (
          <div
            className={`absolute top-3 left-1/2 -translate-x-1/2 z-30 max-w-[90%] inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border shadow-lg text-xs font-medium backdrop-blur-md ${
              exportToast.type === 'ok'
                ? 'bg-emerald-50/95 dark:bg-emerald-950/90 border-emerald-200 dark:border-emerald-500/40 text-emerald-900 dark:text-emerald-200'
                : 'bg-rose-50/95 dark:bg-rose-950/90 border-rose-200 dark:border-rose-500/40 text-rose-900 dark:text-rose-200'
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
          onNodeClick={(_e, node) => {
            if (node.type === 'archNode') {
              onSelectNode(node.id);
            }
          }}
          onPaneClick={() => onSelectNode(null)}
          fitView
          fitViewOptions={{ padding: 0.18, minZoom: 0.42, maxZoom: 1.12 }}
          minZoom={0.22}
          maxZoom={2.0}
          nodesDraggable={false}
          nodesConnectable={false}
          proOptions={{ hideAttribution: true }}
        >
          <Background color={isDark ? '#334155' : '#d6cec0'} gap={22} size={1.2} />
          <Controls showInteractive={false} position="bottom-left" />
          <MiniMap
            position="bottom-right"
            pannable
            zoomable
            offsetScale={3}
            nodeStrokeWidth={2}
            style={{ width: 200, height: 112 }}
            bgColor={isDark ? '#0f172a' : '#faf9f6'}
            maskColor={isDark ? 'rgba(15, 23, 42, 0.58)' : 'rgba(226, 232, 240, 0.52)'}
            maskStrokeColor={isDark ? '#818cf8' : '#4f46e5'}
            maskStrokeWidth={1.5}
            nodeColor={(n) => {
              if (n.type === 'zoneNode') {
                return isDark ? 'rgba(99, 102, 241, 0.24)' : 'rgba(99, 102, 241, 0.16)';
              }
              if (n.type === 'macroSummaryNode') return '#6366f1';
              const d = n.data as ArchFlowNodeData | undefined;
              const tag = d?.archNode?.diff_tag ?? 'backbone';
              return DIFF_TAG_STYLE[tag]?.minimap ?? '#64748b';
            }}
            nodeStrokeColor={(n) => {
              if (n.type === 'zoneNode') return '#818cf8';
              if (n.type === 'macroSummaryNode') return isDark ? '#c7d2fe' : '#3730a3';
              return isDark ? '#e2e8f0' : '#ffffff';
            }}
            className="hidden sm:block"
          />
        </ReactFlow>

        {/* Node Drill-down Floating Card */}
        {selectedNode && (
          <div className="absolute top-3 right-3 z-20 w-[336px] max-w-[calc(100%-24px)] max-h-[calc(100%-24px)] flex flex-col rounded-2xl bg-white/97 dark:bg-slate-900/97 backdrop-blur border border-paper-300 dark:border-slate-700 shadow-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-paper-200 dark:border-slate-800 flex items-start justify-between gap-2.5 bg-paper-50/85 dark:bg-slate-800/75">
              <div className="min-w-0 flex-1">
                <div className="flex items-center flex-wrap gap-1.5 mb-1">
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
                    <span className="px-1.5 py-0.5 rounded-md bg-white dark:bg-slate-800 border border-paper-200 dark:border-slate-700 text-[10px] font-medium text-ink-600 dark:text-slate-300 truncate max-w-[150px]">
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
                onClick={() => onSelectNode(null)}
                className="p-1 rounded-lg text-ink-400 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-200/70 dark:hover:bg-slate-700 shrink-0"
                aria-label="关闭节点详情"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-3 text-xs">
              {selectedNode.formula_ref && (
                <div className="rounded-xl bg-indigo-50/55 dark:bg-indigo-500/15 border border-indigo-200/70 dark:border-indigo-500/30 px-3 py-2.5 overflow-x-auto">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-indigo-700/80 dark:text-indigo-300 mb-1">
                    对应公式
                  </div>
                  <div className="text-[12.5px] text-ink-900 dark:text-slate-100 leading-relaxed">
                    <MathFormula expr={selectedNode.formula_ref} />
                  </div>
                </div>
              )}

              {(domainProfile.isAiCs ||
                (Boolean(selectedNode.in_shape) && selectedNode.in_shape !== 'N/A') ||
                (Boolean(selectedNode.out_shape) && selectedNode.out_shape !== 'N/A')) && (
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
                  {domainProfile.isSurvey ? '分支要点' : '模块作用'}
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
        )}
      </div>
    </div>
  );
}

export function ArchGraph(props: ArchGraphProps) {
  const [direction, setDirection] = useState<LayoutDirection>('LR');
  const [fullscreen, setFullscreen] = useState(false);

  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string>>(() => new Set());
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
    setLastFocusedGroupId(null);
    setFocusTrigger((v) => v + 1);
  }, [graphIdentity]);

  useEffect(() => {
    if (props.highlightedNodeIds.length === 0 || macroGroups.length === 0) return;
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
  }, [props.highlightedNodeIds, macroGroups]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreen]);

  const handleExpandGroup = useCallback((groupId: string) => {
    setExpandedGroupIds((prev) => {
      const next = new Set(prev);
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
    setExpandedGroupIds(new Set(macroGroups.map((g) => g.groupId)));
    setLastFocusedGroupId(null);
    setFocusTrigger((v) => v + 1);
  }, [macroGroups]);

  const handleCollapseAll = useCallback(() => {
    setExpandedGroupIds(new Set());
    setLastFocusedGroupId(null);
    props.onSelectNode(null);
    setFocusTrigger((v) => v + 1);
  }, [props.onSelectNode]);

  const toggleDirection = () => setDirection((d) => (d === 'LR' ? 'TB' : 'LR'));

  const sharedBodyProps = {
    ...props,
    direction,
    onToggleDirection: toggleDirection,
    expandedGroupIds,
    onExpandGroup: handleExpandGroup,
    onCollapseGroup: handleCollapseGroup,
    onExpandAll: handleExpandAll,
    onCollapseAll: handleCollapseAll,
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
}
