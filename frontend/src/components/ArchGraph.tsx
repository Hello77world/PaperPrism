import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  ArrowLeft,
  ArrowLeftRight,
  ChevronRight,
  Crosshair,
  Flame,
  Focus,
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
  SlidersHorizontal,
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
  GraphDensity,
  GraphDisplaySettings,
  InnovationItem,
  UsageStats,
} from '../types';
import { DEFAULT_GRAPH_SETTINGS } from '../lib/settings';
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
  graphSettings?: GraphDisplaySettings;
  onOpenGraphSettings?: () => void;
  suppressEscape?: boolean;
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
type EdgeRouteChannel = 'main' | 'top-arch' | 'bottom-arch' | 'corridor';

function isMeaningfulShapeToken(v?: string | null): boolean {
  if (!v) return false;
  const t = v.trim().toLowerCase();
  return (
    Boolean(t) &&
    !['n/a', 'na', 'none', 'null', '-', '—', '无', '未知', 'undefined'].includes(t)
  );
}

function hasMeaningfulShape(inShape?: string | null, outShape?: string | null): boolean {
  return isMeaningfulShapeToken(inShape) || isMeaningfulShapeToken(outShape);
}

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
  compact: boolean;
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
  enableDrilldown: boolean;
  onCollapseGroup: (groupId: string) => void;
  onDrilldownGroup: (groupId: string) => void;
}

interface MacroSummaryNodeData extends Record<string, unknown> {
  group: MacroGroup;
  direction: LayoutDirection;
  compact: boolean;
  enableDrilldown: boolean;
  domainProfile: DomainUiProfile;
  onExpandGroup: (groupId: string) => void;
  onDrilldownGroup: (groupId: string) => void;
}

interface AcademicEdgeData extends Record<string, unknown> {
  edgeLabel?: string;
  tooltipText?: string;
  kind: EdgeKind;
  routeChannel: EdgeRouteChannel;
  archY?: number;
  stemSrcX?: number;
  stemDstX?: number;
  corridorY?: number;
  waypoints?: { x: number; y: number }[];
  labelX?: number;
  labelY?: number;
  labelMaxWidth?: number;
  hideLabelUntilHover?: boolean;
  isEmphasized?: boolean;
  isDimmed?: boolean;
  onHoverEdge?: (edgeId: string | null) => void;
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

type FormulaRefKind = 'formula' | 'equation_ref' | 'section' | 'location';

interface ClassifiedFormulaRef {
  kind: FormulaRefKind;
  title: string;
  text: string;
  renderAsMath: boolean;
  pillText: string;
}

const SECTION_REF_RE =
  /^(?:(?:Secs?\.?|Sections?|Ch(?:ap(?:ter)?)?\.?|App(?:endix|x)?\.?|§+|Part)\s*[A-Z0-9]+(?:\.[A-Za-z0-9]+)*(?:\s*[-–—~&,\/]\s*(?:(?:Secs?\.?|Sections?|§+)?\s*[A-Z0-9]+(?:\.[A-Za-z0-9]+)*))*|第\s*[一二三四五六七八九十百0-9]+(?:\.[0-9]+)*\s*[章节部分]|附录\s*[A-Z0-9一二三四五六七八九十]+)(?:\s*[\(（][^()（）]{1,24}[\)）])?$/i;

const LOCATION_REF_RE =
  /^(?:(?:Figs?\.?|Figures?|Tables?|Tabs?\.?|Alg(?:orithm|o)?\.?|Thm\.?|Theorems?|Lemmas?|Props?\.?|Propositions?|Defs?\.?|Definitions?|Listings?|Box|Pages?|P\.?)\s*[A-Z0-9]+(?:\.[A-Za-z0-9]+)*[a-z]?(?:\s*[-–—~&,\/]\s*(?:(?:Figs?\.?|Tables?|Tabs?\.?|Alg\.?|Secs?\.?|§+|P\.?)?\s*[A-Z0-9]+(?:\.[A-Za-z0-9]+)*[a-z]?))*|[图表]\s*[A-Z0-9]+(?:[-–.][A-Z0-9]+)*[a-z]?|(?:算法|定理|引理|命题|定义)\s*[A-Z0-9]+(?:\.[0-9]+)*)(?:\s*[\(（][^()（）]{1,24}[\)）])?$/i;

const PURE_EQ_REF_RE =
  /^(?:(?:Eqs?\.?|Equations?|Formulas?)\s*\(?[A-Z0-9]+(?:\.[0-9]+)*[a-z]?\)?(?:\s*[-–—~&,\/]\s*\(?[A-Z0-9]+(?:\.[0-9]+)*[a-z]?\)?)*|(?:公式|式)\s*\(?[0-9]+(?:\.[0-9]+)*[a-z]?\)?)$/i;

const HAS_MATH_SYNTAX_RE =
  /(\\[a-zA-Z]+|\$|[=≈≤≥≠∑∏∫∂∇∈∉⊂⊆∪∩∞→←↔⇒±×÷·⊙⊕⊗^_]|(?:\b(?:softmax|sigmoid|exp|log|min|max|arg\s*min|arg\s*max|sqrt|norm|kl)\s*\())/i;

function classifyFormulaRef(raw?: string | null): ClassifiedFormulaRef | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (['n/a', 'na', 'none', 'null', '-', '—', '无', 'undefined'].includes(lower)) {
    return null;
  }

  // 1. Equation prefix followed by an explicit formula body (e.g. "Eq. (2): L = ...")
  if (/^(?:Eqs?\.?|Equations?)\s*\(?[A-Z0-9]+(?:\.[0-9]+)*[a-z]?\)?\s*[:\-–]\s*.+/i.test(trimmed)) {
    const eqHead =
      trimmed.match(/^(Eqs?\.?\s*\(?[A-Z0-9]+(?:\.[0-9]+)*[a-z]?\)?)/i)?.[1] ?? '含公式';
    return {
      kind: 'formula',
      title: '对应公式',
      text: trimmed,
      renderAsMath: true,
      pillText: eqHead.length <= 14 ? eqHead : '含公式',
    };
  }

  // 2. Section / Chapter / Appendix reference (e.g. "Sec.2", "Sec. 2.1", "Section 3", "§2", "第2章")
  if (SECTION_REF_RE.test(trimmed) && !HAS_MATH_SYNTAX_RE.test(trimmed)) {
    const shortRef =
      trimmed.length <= 14
        ? trimmed
        : trimmed
            .match(
              /^(?:Secs?\.?|Sections?|§+|Ch\.?|App\.?|第\s*[0-9一二三四五六七八九十]+(?:\.[0-9]+)*\s*[章节])\s*[A-Z0-9.]*/i
            )?.[0]
            ?.trim() || '对应章节';
    return {
      kind: 'section',
      title: '对应章节',
      text: trimmed,
      renderAsMath: false,
      pillText: shortRef.length <= 14 ? shortRef : '对应章节',
    };
  }

  // 3. Figure / Table / Algorithm / Theorem / Page reference (e.g. "Algorithm 1", "Fig. 1", "Table 2")
  if (LOCATION_REF_RE.test(trimmed) && !HAS_MATH_SYNTAX_RE.test(trimmed)) {
    const shortRef =
      trimmed.length <= 14
        ? trimmed
        : trimmed
            .match(
              /^(?:Figs?\.?|Tables?|Tabs?\.?|Alg\.?|Algorithm|Thm\.?|图|表|算法)\s*[A-Z0-9.]+/i
            )?.[0]
            ?.trim() || '对应位置';
    return {
      kind: 'location',
      title: '对应位置',
      text: trimmed,
      renderAsMath: false,
      pillText: shortRef.length <= 14 ? shortRef : '对应位置',
    };
  }

  // 4. Pure equation reference without formula body (e.g. "Eq. (2)", "Equation 3", "式(1)")
  if (PURE_EQ_REF_RE.test(trimmed)) {
    return {
      kind: 'equation_ref',
      title: '对应公式',
      text: trimmed,
      renderAsMath: false,
      pillText: trimmed.length <= 14 ? trimmed : '含公式',
    };
  }

  // 5. Genuine mathematical expression (LaTeX, math operators, Greek letters, subscripts/superscripts)
  if (HAS_MATH_SYNTAX_RE.test(trimmed) || /[α-ωΓΔΘΛΞΠΣΦΨΩϵϕ]/.test(trimmed)) {
    return {
      kind: 'formula',
      title: '对应公式',
      text: trimmed,
      renderAsMath: true,
      pillText: trimmed.length <= 14 ? trimmed : '含公式',
    };
  }

  // 6. Compound or non-math location/section fallback (never render plain prose/refs as italic KaTeX)
  const looksLikeSection =
    /\b(?:sec(?:tion)?s?\.?|ch(?:apter)?\.?|app(?:endix)?\.?)\b|§|第\s*[0-9一二三四五六七八九十]+\s*[章节]/i.test(
      trimmed
    );
  return {
    kind: looksLikeSection ? 'section' : 'location',
    title: looksLikeSection ? '对应章节' : '对应位置',
    text: trimmed,
    renderAsMath: false,
    pillText: trimmed.length <= 14 ? trimmed : looksLikeSection ? '对应章节' : '对应位置',
  };
}

function compactFormulaPill(formulaRef: string | null | undefined): string | null {
  return classifyFormulaRef(formulaRef)?.pillText ?? null;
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
      members.find((m) => isMeaningfulShapeToken(m.in_shape))?.in_shape ?? '';
    const lastValidOut =
      [...members].reverse().find((m) => isMeaningfulShapeToken(m.out_shape))?.out_shape ?? '';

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
const ZoneGroupCard = memo(function ZoneGroupCard({ data }: NodeProps<ZoneFlowNodeType>) {
  const compactCollapse = data.enableDrilldown || data.width < 340;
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
        title={`点击标题栏收起「${data.label}」为总结大块`}
        className="absolute top-2.5 left-3 right-3 flex items-center justify-between gap-2 min-w-0 cursor-pointer"
      >
        <div
          title={data.label}
          className={`min-w-0 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold tracking-wide shadow-sm ${data.badgeClass}`}
        >
          <span className="truncate">{data.label}</span>
          <span className="font-mono text-[10px] opacity-75 shrink-0">({data.subCount})</span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {data.enableDrilldown && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                data.onDrilldownGroup(data.groupId);
              }}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50/95 dark:bg-indigo-500/25 hover:bg-indigo-100 dark:hover:bg-indigo-500/35 border border-indigo-200 dark:border-indigo-500/40 text-[10.5px] font-medium text-indigo-700 dark:text-indigo-200 shadow-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
              title="进入独立子图钻取视图"
            >
              <Focus className="w-3 h-3 shrink-0" />
              <span>钻取</span>
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              data.onCollapseGroup(data.groupId);
            }}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/95 dark:bg-slate-800/95 hover:bg-white dark:hover:bg-slate-700 border border-paper-300 dark:border-slate-600 text-[10.5px] font-medium text-ink-700 dark:text-slate-200 hover:text-indigo-700 dark:hover:text-indigo-300 shadow-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
            title="收起为宏观大块总结"
          >
            <MinusCircle className="w-3 h-3 shrink-0" />
            <span>{compactCollapse ? '收起' : '收起为大块'}</span>
          </button>
        </div>
      </div>
    </div>
  );
});

/**
 * Soft, refined Macro Summary Card (Item #8):
 * - Clean single-sentence summary + 2–3 minimal sub-module chips
 * - Smart sans/mono font selection for tensor shapes (never rigid monospace for Chinese!)
 * - Auxiliary top & bottom handles for clean overhead/underpass edge channels
 */
const MacroSummaryCard = memo(function MacroSummaryCard({
  data,
}: NodeProps<MacroSummaryNodeType>) {
  const { group, direction, compact, enableDrilldown, domainProfile, onExpandGroup, onDrilldownGroup } =
    data;
  const clickTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
      }
    };
  }, []);

  const palette = ZONE_PALETTES[group.paletteIndex % ZONE_PALETTES.length];
  const showShapeBox = hasMeaningfulShape(group.inShape, group.outShape);
  const shapeHasCjk = containsCjk(group.inShape) || containsCjk(group.outShape);
  const visibleModules = group.nodes.slice(0, 3);
  const extraModules = group.nodes.length - visibleModules.length;

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        if (!enableDrilldown) {
          onExpandGroup(group.groupId);
          return;
        }
        if (clickTimerRef.current !== null) {
          window.clearTimeout(clickTimerRef.current);
        }
        clickTimerRef.current = window.setTimeout(() => {
          clickTimerRef.current = null;
          onExpandGroup(group.groupId);
        }, 210);
      }}
      onDoubleClick={(e) => {
        if (!enableDrilldown) return;
        e.stopPropagation();
        if (clickTimerRef.current !== null) {
          window.clearTimeout(clickTimerRef.current);
          clickTimerRef.current = null;
        }
        onDrilldownGroup(group.groupId);
      }}
      className="w-[278px] rounded-2xl bg-white dark:bg-slate-900 border border-paper-300/80 dark:border-slate-700/90 shadow-sm hover:shadow-md hover:border-indigo-400 dark:hover:border-indigo-400 transition-colors cursor-pointer overflow-hidden group"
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

      <div className={compact ? 'p-3 space-y-2' : 'p-3.5 space-y-2.5'}>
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

        {/* External Tensor / IO Flow (only shown when meaningful shape data exists) */}
        {showShapeBox && (
          <div
            className={`rounded-lg bg-slate-50/90 dark:bg-slate-800/75 border border-slate-200/75 dark:border-slate-700/80 px-2.5 py-1.5 text-slate-600 dark:text-slate-300 ${
              shapeHasCjk ? 'font-sans text-[11px]' : 'font-mono text-[10.5px]'
            }`}
          >
            <div className="flex items-center flex-wrap gap-x-1 gap-y-0.5 leading-snug">
              <span className="break-words">{group.inShape || '—'}</span>
              <span className="text-slate-400 dark:text-slate-500">→</span>
              <span className="break-words font-medium text-slate-700 dark:text-slate-200">
                {group.outShape || '—'}
              </span>
            </div>
          </div>
        )}

        <div
          className={`${
            compact ? 'pt-1.5' : 'pt-2'
          } border-t border-paper-100 dark:border-slate-800 flex items-center justify-between gap-2 text-[11.5px] font-medium text-indigo-600 dark:text-indigo-400 group-hover:text-indigo-700 dark:group-hover:text-indigo-300`}
        >
          <span>{enableDrilldown ? '单击展开 · 双击钻取' : '点击展开细节'}</span>
          <div className="flex items-center gap-1.5">
            {enableDrilldown && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDrilldownGroup(group.groupId);
                }}
                className="p-0.5 rounded hover:bg-indigo-50 dark:hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300"
                title="进入独立子图钻取视图"
              >
                <Focus className="w-3.5 h-3.5" />
              </button>
            )}
            <PlusCircle className="w-4 h-4 transition-transform group-hover:scale-110" />
          </div>
        </div>
      </div>
    </div>
  );
});

const ArchNodeCard = memo(function ArchNodeCard({ data }: NodeProps<ArchFlowNodeType>) {
  const { archNode, direction, isHighlighted, isSelected, compact, domainProfile } = data;
  const style = DIFF_TAG_STYLE[archNode.diff_tag] ?? DIFF_TAG_STYLE.backbone;
  const diffLabel = domainProfile.graph.diffTags[archNode.diff_tag]?.label ?? style.label;
  const formulaPill = compactFormulaPill(archNode.formula_ref);
  const showShapeBox = hasMeaningfulShape(archNode.in_shape, archNode.out_shape);
  const shapeHasCjk = containsCjk(archNode.in_shape) || containsCjk(archNode.out_shape);

  return (
    <div
      className={`w-[240px] rounded-xl bg-white dark:bg-slate-900 border overflow-hidden transition-colors cursor-pointer ${
        isSelected
          ? 'border-indigo-500 ring-4 ring-indigo-500/25 shadow-lg'
          : isHighlighted
            ? 'border-amber-500 ring-4 ring-amber-400/40 shadow-lg'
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

      <div className={compact ? 'px-2.5 py-2 space-y-1.5' : 'px-3 py-2.5 space-y-2'}>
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
            <div className="flex items-center flex-wrap gap-x-1 gap-y-0.5">
              <span className="break-words">{archNode.in_shape || '—'}</span>
              <span className="text-slate-400 dark:text-slate-500">→</span>
              <span className="break-words font-medium text-slate-800 dark:text-slate-200">
                {archNode.out_shape || '—'}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
function estimatePillSize(label: string, maxWidth = 148): { width: number; height: number } {
  let w = 28;
  for (const ch of label) {
    w += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 12.5 : 8;
  }
  return { width: Math.min(maxWidth, Math.max(52, Math.ceil(w))), height: 26 };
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
 * Find a clear vertical gutter X near `origX` if the vertical line from `yFrom` to `yTo`
 * intersects any other node card (prevents vertical arch stems from piercing stacked cards).
 */
function findClearStemX(
  origX: number,
  yFrom: number,
  yTo: number,
  excludeIds: Set<string>,
  obstacles: BoxRect[],
  staggerOffset: number
): number {
  const minY = Math.min(yFrom, yTo) + 4;
  const maxY = Math.max(yFrom, yTo) - 4;
  if (maxY <= minY) return origX;

  const hits = obstacles.filter(
    (r) =>
      !excludeIds.has(r.id) &&
      origX >= r.x - 10 &&
      origX <= r.x + r.width + 10 &&
      r.y + r.height > minY &&
      r.y < maxY
  );
  if (hits.length === 0) return origX;

  const leftEdge = Math.min(...hits.map((r) => r.x)) - 18 - staggerOffset;
  const rightEdge = Math.max(...hits.map((r) => r.x + r.width)) + 18 + staggerOffset;
  return Math.abs(origX - leftEdge) <= Math.abs(rightEdge - origX) ? leftEdge : rightEdge;
}

/**
 * Build rounded polyline SVG path from an array of orthogonal waypoints.
 */
function buildRoundedOrthogonalPath(pts: { x: number; y: number }[], maxRadius = 14): string {
  const clean: { x: number; y: number }[] = [];
  for (const p of pts) {
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1) {
      clean.push(p);
    }
  }
  if (clean.length < 2) return '';
  if (clean.length === 2) {
    return `M ${clean[0].x} ${clean[0].y} L ${clean[1].x} ${clean[1].y}`;
  }
  const cmds: string[] = [`M ${clean[0].x} ${clean[0].y}`];
  for (let i = 1; i < clean.length - 1; i += 1) {
    const prev = clean[i - 1];
    const curr = clean[i];
    const next = clean[i + 1];
    const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    const r = Math.min(maxRadius, d1 / 2.2, d2 / 2.2);
    if (r >= 3) {
      const p1x = curr.x - ((curr.x - prev.x) / d1) * r;
      const p1y = curr.y - ((curr.y - prev.y) / d1) * r;
      const p2x = curr.x + ((next.x - curr.x) / d2) * r;
      const p2y = curr.y + ((next.y - curr.y) / d2) * r;
      cmds.push(`L ${p1x} ${p1y}`, `Q ${curr.x} ${curr.y} ${p2x} ${p2y}`);
    } else {
      cmds.push(`L ${curr.x} ${curr.y}`);
    }
  }
  const last = clean[clean.length - 1];
  cmds.push(`L ${last.x} ${last.y}`);
  return cmds.join(' ');
}

/**
 * Unified strictly-on-path label placement solver:
 * - Samples candidate points strictly ON the edge's actual rendered path segments.
 * - Tests EVERY candidate against ALL visible node boxes (8px margin) AND sibling labels (8px margin).
 * - Returns `hideUntilHover: true` when no collision-free position exists, ensuring pills NEVER cover card text.
 */
function pickEdgeAnchoredLabelPos(params: {
  label: string;
  maxWidth: number;
  routeChannel: EdgeRouteChannel;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  archY?: number;
  stemSrcX?: number;
  stemDstX?: number;
  corridorY?: number;
  waypoints?: { x: number; y: number }[];
  smoothLabelX?: number;
  smoothLabelY?: number;
  occupiedNodes: BoxRect[];
  placedLabels: BoxRect[];
}): { x: number; y: number; hideUntilHover: boolean } {
  const {
    label,
    maxWidth,
    routeChannel,
    sx,
    sy,
    tx,
    ty,
    archY,
    stemSrcX,
    stemDstX,
    corridorY,
    waypoints,
    smoothLabelX,
    smoothLabelY,
    occupiedNodes,
    placedLabels,
  } = params;
  const { width: pw, height: ph } = estimatePillSize(label, maxWidth);
  const candidates: { x: number; y: number }[] = [];

  if (waypoints && waypoints.length >= 2) {
    // Sample along every segment of custom orthogonal waypoints, prioritizing longer open segments
    const segs: {
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      len: number;
      isHoriz: boolean;
    }[] = [];
    for (let i = 0; i < waypoints.length - 1; i += 1) {
      const a = waypoints[i];
      const b = waypoints[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len >= 22) {
        segs.push({
          x1: a.x,
          y1: a.y,
          x2: b.x,
          y2: b.y,
          len,
          isHoriz: Math.abs(b.y - a.y) < 2,
        });
      }
    }
    // Prefer middle/longer segments (inter-group gutter & clear horizontal legs)
    segs.sort((a, b) => b.len - a.len);
    for (const seg of segs) {
      for (const t of [0.5, 0.35, 0.65, 0.25, 0.75]) {
        const px = seg.x1 + (seg.x2 - seg.x1) * t;
        const py = seg.y1 + (seg.y2 - seg.y1) * t;
        if (seg.isHoriz) {
          candidates.push({ x: px, y: py - 15 }, { x: px, y: py + 15 }, { x: px, y: py });
        } else {
          candidates.push({ x: px, y: py }, { x: px - 14, y: py }, { x: px + 14, y: py });
        }
      }
    }
  } else if (routeChannel === 'top-arch' || routeChannel === 'bottom-arch') {
    const x1 = typeof stemSrcX === 'number' ? stemSrcX : sx;
    const x2 = typeof stemDstX === 'number' ? stemDstX : tx;
    const ay =
      typeof archY === 'number'
        ? archY
        : routeChannel === 'top-arch'
          ? Math.min(sy, ty) - 44
          : Math.max(sy, ty) + 44;
    const primaryDy = routeChannel === 'top-arch' ? -16 : 16;
    const secondaryDy = -primaryDy;
    for (const t of [0.5, 0.32, 0.68, 0.2, 0.8, 0.14, 0.86]) {
      candidates.push({ x: x1 + (x2 - x1) * t, y: ay });
    }
    for (const t of [0.5, 0.32, 0.68, 0.2, 0.8]) {
      candidates.push({ x: x1 + (x2 - x1) * t, y: ay + primaryDy });
      candidates.push({ x: x1 + (x2 - x1) * t, y: ay + secondaryDy });
    }
  } else if (routeChannel === 'corridor') {
    const cy = typeof corridorY === 'number' ? corridorY : (sy + ty) / 2;
    for (const t of [0.5, 0.32, 0.68, 0.2, 0.8, 0.14, 0.86]) {
      candidates.push({ x: sx + (tx - sx) * t, y: cy });
    }
    for (const t of [0.5, 0.32, 0.68, 0.2, 0.8]) {
      candidates.push({ x: sx + (tx - sx) * t, y: cy - 16 });
      candidates.push({ x: sx + (tx - sx) * t, y: cy + 16 });
    }
  } else {
    const lx = typeof smoothLabelX === 'number' ? smoothLabelX : (sx + tx) / 2;
    const ly = typeof smoothLabelY === 'number' ? smoothLabelY : (sy + ty) / 2;
    const isHorizontalMain = Math.abs(sy - ty) < 14;
    if (isHorizontalMain) {
      const midX = (sx + tx) / 2;
      const lineY = (sy + ty) / 2;
      candidates.push(
        { x: midX, y: lineY - 16 },
        { x: midX, y: lineY + 16 },
        { x: sx + (tx - sx) * 0.35, y: lineY - 16 },
        { x: sx + (tx - sx) * 0.65, y: lineY - 16 },
        { x: sx + (tx - sx) * 0.35, y: lineY + 16 },
        { x: sx + (tx - sx) * 0.65, y: lineY + 16 },
        { x: midX, y: lineY - 22 },
        { x: midX, y: lineY + 22 }
      );
    } else {
      const midX = (sx + tx) / 2;
      const midY = (sy + ty) / 2;
      candidates.push(
        { x: lx, y: ly - 16 },
        { x: lx, y: ly + 16 },
        { x: lx, y: ly },
        { x: midX, y: midY },
        { x: (sx + lx) / 2, y: sy - 16 },
        { x: (sx + lx) / 2, y: sy + 16 },
        { x: lx, y: (sy + ty) / 2 },
        { x: lx, y: sy + (ty - sy) * 0.3 },
        { x: lx, y: sy + (ty - sy) * 0.7 },
        { x: (lx + tx) / 2, y: ty - 16 },
        { x: (lx + tx) / 2, y: ty + 16 }
      );
    }
  }

  if (candidates.length === 0) {
    candidates.push({ x: (sx + tx) / 2, y: (sy + ty) / 2 });
  }

  let best = candidates[0];
  let bestPenalty = Infinity;
  let bestHitsNode = true;

  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    let penalty = i * 0.25;
    let hitsNode = false;

    for (const nr of occupiedNodes) {
      if (rectsOverlap(c.x, c.y, pw, ph, nr, 9)) {
        penalty += 200;
        hitsNode = true;
      }
    }
    for (const lr of placedLabels) {
      if (rectsOverlap(c.x, c.y, pw, ph, lr, 12)) {
        penalty += 90;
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
      return { x: c.x, y: c.y, hideUntilHover: false };
    }

    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      best = c;
      bestHitsNode = hitsNode;
    }
  }

  // Hide pill until hover whenever EVERY candidate overlaps a node/header OR an already-placed pill
  const hasConflict = bestHitsNode || bestPenalty >= 80;
  if (!hasConflict) {
    placedLabels.push({
      id: `lbl_${placedLabels.length}`,
      x: best.x - pw / 2,
      y: best.y - ph / 2,
      width: pw,
      height: ph,
    });
  }
  return { x: best.x, y: best.y, hideUntilHover: hasConflict };
}

/**
 * Multi-channel AcademicEdge with obstacle-free stems, inter-row corridors,
 * strictly on-path labels, and interactive hover/select spotlighting.
 */
const AcademicEdge = memo(function AcademicEdge({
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
  const tooltip = data?.tooltipText || label || undefined;
  const isEmphasized = Boolean(data?.isEmphasized);
  const isDimmed = Boolean(data?.isDimmed);
  const hideLabelUntilHover = Boolean(data?.hideLabelUntilHover);
  const labelMaxWidth = data?.labelMaxWidth ?? 148;
  const onHoverEdge = data?.onHoverEdge;

  let edgePath = '';
  let fallbackX = (sourceX + targetX) / 2;
  let fallbackY = (sourceY + targetY) / 2;

  if (data?.waypoints && data.waypoints.length >= 2) {
    const pts = data.waypoints.map((p, idx, arr) => {
      if (idx === 0) return { x: sourceX, y: sourceY };
      if (idx === arr.length - 1) return { x: targetX, y: targetY };
      return p;
    });
    edgePath = buildRoundedOrthogonalPath(pts, 14);
    const midIdx = Math.floor(pts.length / 2);
    fallbackX = (pts[midIdx - 1].x + pts[midIdx].x) / 2;
    fallbackY = (pts[midIdx - 1].y + pts[midIdx].y) / 2;
  } else if (channel === 'top-arch' || channel === 'bottom-arch') {
    const archY =
      typeof data?.archY === 'number'
        ? data.archY
        : channel === 'top-arch'
          ? Math.min(sourceY, targetY) - 48
          : Math.max(sourceY, targetY) + 48;
    const stemSrcX = typeof data?.stemSrcX === 'number' ? data.stemSrcX : sourceX;
    const stemDstX = typeof data?.stemDstX === 'number' ? data.stemDstX : targetX;
    const dirY = channel === 'top-arch' ? -1 : 1;

    const pts: { x: number; y: number }[] = [{ x: sourceX, y: sourceY }];
    if (Math.abs(stemSrcX - sourceX) > 4) {
      const exitY = sourceY + dirY * 14;
      pts.push({ x: sourceX, y: exitY }, { x: stemSrcX, y: exitY });
    }
    pts.push({ x: stemSrcX, y: archY }, { x: stemDstX, y: archY });
    if (Math.abs(stemDstX - targetX) > 4) {
      const entryY = targetY + dirY * 14;
      pts.push({ x: stemDstX, y: entryY }, { x: targetX, y: entryY });
    }
    pts.push({ x: targetX, y: targetY });

    edgePath = buildRoundedOrthogonalPath(pts, 14);
    fallbackX = (stemSrcX + stemDstX) / 2;
    fallbackY = archY;
  } else if (channel === 'corridor') {
    const cy = typeof data?.corridorY === 'number' ? data.corridorY : (sourceY + targetY) / 2;
    const pts = [
      { x: sourceX, y: sourceY },
      { x: sourceX, y: cy },
      { x: targetX, y: cy },
      { x: targetX, y: targetY },
    ];
    edgePath = buildRoundedOrthogonalPath(pts, 14);
    fallbackX = (sourceX + targetX) / 2;
    fallbackY = cy;
  } else {
    const [path, lx, ly] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: 14,
      offset: 18,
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

  const showLabelPill = Boolean(label) && (!hideLabelUntilHover || isEmphasized);

  return (
    <>
      <BaseEdge id={id} path={edgePath} style={style} markerEnd={markerEnd} interactionWidth={18} />
      {tooltip && (
        <path
          d={edgePath}
          fill="none"
          stroke="transparent"
          strokeWidth={16}
          className="react-flow__edge-interaction"
          onMouseEnter={() => onHoverEdge?.(id)}
          onMouseLeave={() => onHoverEdge?.(null)}
        >
          <title>{tooltip}</title>
        </path>
      )}
      {showLabelPill && label && (
        <EdgeLabelRenderer>
          <div
            onMouseEnter={() => onHoverEdge?.(id)}
            onMouseLeave={() => onHoverEdge?.(null)}
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              maxWidth: isEmphasized ? '220px' : `${labelMaxWidth}px`,
              pointerEvents: 'all',
              zIndex: isEmphasized ? 30 : 18,
              opacity: isDimmed ? 0.14 : 1,
            }}
            title={tooltip}
            className={`rf-edge-label nodrag nopan truncate px-2 py-0.5 rounded-full bg-white/95 dark:bg-slate-900/95 border shadow-sm font-sans text-[10.5px] font-medium leading-tight transition-opacity ${labelColor} ${
              isEmphasized ? 'ring-2 ring-indigo-400/50 shadow-md' : ''
            }`}
          >
            <MathText text={label} />
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

const nodeTypes = {
  archNode: ArchNodeCard,
  zoneNode: ZoneGroupCard,
  macroSummaryNode: MacroSummaryCard,
};

const edgeTypes = {
  academicEdge: AcademicEdge,
};

const NODE_WIDTH = 240;
const SUMMARY_WIDTH = 278;

function computeArchNodeHeight(
  node: ArchNode,
  density: GraphDensity
): number {
  if (!hasMeaningfulShape(node.in_shape, node.out_shape)) {
    return density === 'compact' ? 82 : density === 'comfortable' ? 94 : 88;
  }
  return density === 'compact' ? 110 : density === 'comfortable' ? 124 : 116;
}

function computeSummaryHeight(
  grp: MacroGroup,
  density: GraphDensity
): number {
  if (!hasMeaningfulShape(grp.inShape, grp.outShape)) {
    return density === 'compact' ? 174 : density === 'comfortable' ? 196 : 186;
  }
  return density === 'compact' ? 206 : density === 'comfortable' ? 232 : 218;
}

function computeLayoutSpacing(density: GraphDensity, visibleCount: number) {
  if (density === 'compact') {
    return {
      nodesep: 30,
      ranksep: 72,
      macroNodesep: 38,
      macroRanksep: 96,
      padX: 22,
      padTop: 64,
      padBottom: 22,
    };
  }
  if (density === 'comfortable') {
    return {
      nodesep: 46,
      ranksep: 110,
      macroNodesep: 56,
      macroRanksep: 132,
      padX: 26,
      padTop: 74,
      padBottom: 26,
    };
  }
  // 'auto': tighten smoothly as visible node count increases while keeping room for edge labels & group headers
  const t = Math.min(1, Math.max(0, (visibleCount - 4) / 8));
  return {
    nodesep: Math.round(40 - t * 10),
    ranksep: Math.round(98 - t * 22),
    macroNodesep: Math.round(48 - t * 10),
    macroRanksep: Math.round(120 - t * 22),
    padX: Math.round(24 - t * 2),
    padTop: 70,
    padBottom: Math.round(24 - t * 2),
  };
}

function buildEdgeVisual(kind: EdgeKind): {
  animated: boolean;
  style: React.CSSProperties;
  markerEnd: { type: MarkerType; color: string; width: number; height: number };
} {
  switch (kind) {
    case 'skip':
      return {
        animated: true,
        style: { stroke: '#6366f1', strokeWidth: 1.9, strokeDasharray: '6 4', opacity: 0.72 },
        markerEnd: { type: MarkerType.ArrowClosed, color: '#6366f1', width: 17, height: 17 },
      };
    case 'loss':
      return {
        animated: false,
        style: { stroke: '#e11d48', strokeWidth: 1.9, strokeDasharray: '5 4', opacity: 0.72 },
        markerEnd: { type: MarkerType.ArrowClosed, color: '#e11d48', width: 17, height: 17 },
      };
    case 'cross':
      return {
        animated: true,
        style: { stroke: '#0d9488', strokeWidth: 1.8, strokeDasharray: '4 3', opacity: 0.74 },
        markerEnd: { type: MarkerType.ArrowClosed, color: '#0d9488', width: 17, height: 17 },
      };
    case 'flow':
    default:
      return {
        animated: false,
        style: { stroke: '#64748b', strokeWidth: 1.9, opacity: 0.88 },
        markerEnd: { type: MarkerType.ArrowClosed, color: '#64748b', width: 17, height: 17 },
      };
  }
}

interface LayoutResult {
  flowNodes: CombinedFlowNode[];
  flowEdges: AcademicEdgeType[];
  exportZones: ExportZoneRect[];
  exportNodes: ExportNodeRect[];
  exportEdges: ArchEdge[];
  boundsWidth: number;
  boundsHeight: number;
}

function layoutProgressiveGraph(params: {
  graph: ArchitectureGraph;
  macroGroups: MacroGroup[];
  expandedGroupIds: Set<string>;
  outerDirection: LayoutDirection;
  innerDirection: LayoutDirection;
  autoWrap: boolean;
  density: GraphDensity;
  canvasRatio: number;
  enableDrilldown: boolean;
  domainProfile: DomainUiProfile;
  onExpandGroup: (groupId: string) => void;
  onCollapseGroup: (groupId: string) => void;
  onDrilldownGroup: (groupId: string) => void;
  onHoverEdge?: (edgeId: string | null) => void;
}): LayoutResult {
  const {
    graph,
    macroGroups,
    expandedGroupIds,
    outerDirection,
    innerDirection,
    autoWrap,
    density,
    canvasRatio,
    enableDrilldown,
    domainProfile,
    onExpandGroup,
    onCollapseGroup,
    onDrilldownGroup,
    onHoverEdge,
  } = params;

  const validIds = new Set(graph.nodes.map((n) => n.id));
  const validEdges = graph.edges.filter(
    (e) => validIds.has(e.source) && validIds.has(e.target) && e.source !== e.target
  );

  const nodeToGroup = new Map<string, MacroGroup>();
  for (const g of macroGroups) {
    for (const n of g.nodes) nodeToGroup.set(n.id, g);
  }

  let visibleCount = 0;
  for (const g of macroGroups) {
    visibleCount += expandedGroupIds.has(g.groupId) ? g.nodes.length : 1;
  }
  const spacing = computeLayoutSpacing(density, visibleCount);
  const isCompact = density === 'compact';

  const nodeHeightMap = new Map<string, number>();
  for (const n of graph.nodes) {
    nodeHeightMap.set(n.id, computeArchNodeHeight(n, density));
  }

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
        height: computeSummaryHeight(grp, density),
        localPositions: new Map(),
      });
      continue;
    }

    const internalEdges = validEdges.filter(
      (e) => grp.nodeIds.has(e.source) && grp.nodeIds.has(e.target)
    );

    // Wide fanout / parallel siblings packing (e.g. survey multi-branch groups)
    const shouldGridPack =
      autoWrap &&
      grp.nodes.length >= 4 &&
      internalEdges.length < Math.ceil(grp.nodes.length * 0.55);

    const rawPos = new Map<string, { x: number; y: number }>();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    if (shouldGridPack) {
      const cols = 2;
      const colGap = spacing.nodesep + 6;
      const rowGap = Math.max(24, Math.round(spacing.ranksep * 0.48));
      const rows = Math.ceil(grp.nodes.length / cols);
      let cursorY = 0;
      for (let r = 0; r < rows; r += 1) {
        let rowMaxH = 0;
        for (let c = 0; c < cols; c += 1) {
          const m = grp.nodes[r * cols + c];
          if (!m) continue;
          const mh = nodeHeightMap.get(m.id) ?? 96;
          const x = c * (NODE_WIDTH + colGap);
          const y = cursorY;
          rawPos.set(m.id, { x, y });
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x + NODE_WIDTH);
          maxY = Math.max(maxY, y + mh);
          rowMaxH = Math.max(rowMaxH, mh);
        }
        cursorY += rowMaxH + rowGap;
      }
    } else {
      const sub = new dagre.graphlib.Graph();
      sub.setDefaultEdgeLabel(() => ({}));
      sub.setGraph({
        rankdir: innerDirection,
        nodesep: spacing.nodesep,
        ranksep: spacing.ranksep,
        edgesep: 22,
        marginx: 0,
        marginy: 0,
      });

      for (const m of grp.nodes) {
        sub.setNode(m.id, { width: NODE_WIDTH, height: nodeHeightMap.get(m.id) ?? 96 });
      }
      for (const e of internalEdges) {
        sub.setEdge(e.source, e.target);
      }
      dagre.layout(sub);

      for (const m of grp.nodes) {
        const p = sub.node(m.id);
        const mh = nodeHeightMap.get(m.id) ?? 96;
        const x = (p?.x ?? 0) - NODE_WIDTH / 2;
        const y = (p?.y ?? 0) - mh / 2;
        rawPos.set(m.id, { x, y });
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + NODE_WIDTH);
        maxY = Math.max(maxY, y + mh);
      }
    }

    const contentW = Math.max(NODE_WIDTH, maxX - minX);
    const minZoneW = Math.max(NODE_WIDTH + spacing.padX * 2, enableDrilldown ? 324 : 296);
    const zoneW = Math.max(minZoneW, contentW + spacing.padX * 2);
    const extraLeftPad = Math.round((zoneW - contentW) / 2);

    const localPositions = new Map<string, { x: number; y: number }>();
    for (const [id, p] of rawPos.entries()) {
      localPositions.set(id, {
        x: p.x - minX + extraLeftPad,
        y: p.y - minY + spacing.padTop,
      });
    }

    macroBoxes.set(grp.groupId, {
      group: grp,
      expanded: true,
      width: zoneW,
      height: Math.max(
        96 + spacing.padTop + spacing.padBottom,
        maxY - minY + spacing.padTop + spacing.padBottom
      ),
      localPositions,
    });
  }

  const macroDag = new dagre.graphlib.Graph();
  macroDag.setDefaultEdgeLabel(() => ({}));
  macroDag.setGraph({
    rankdir: outerDirection,
    nodesep: spacing.macroNodesep,
    ranksep: spacing.macroRanksep,
    edgesep: 26,
    marginx: 24,
    marginy: 24,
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

  const macroOrigins = new Map<string, { x: number; y: number }>();
  for (const grp of macroGroups) {
    const box = macroBoxes.get(grp.groupId)!;
    const mp = macroDag.node(grp.groupId);
    const ox = (mp?.x ?? 0) - box.width / 2;
    const oy = (mp?.y ?? 0) - box.height / 2;
    macroOrigins.set(grp.groupId, { x: ox, y: oy });
  }

  // Compute canonical collapsed macro-group order & aspect ratio INDEPENDENT of expandedGroupIds
  // so expanding/collapsing any group in autoWrap expands strictly IN PLACE without swapping rows!
  const canonicalDag = new dagre.graphlib.Graph();
  canonicalDag.setDefaultEdgeLabel(() => ({}));
  canonicalDag.setGraph({
    rankdir: outerDirection,
    nodesep: 48,
    ranksep: 120,
    edgesep: 26,
    marginx: 24,
    marginy: 24,
  });
  for (const grp of macroGroups) {
    canonicalDag.setNode(grp.groupId, { width: SUMMARY_WIDTH, height: 200 });
  }
  for (const pair of macroEdgePairs) {
    const [srcG, dstG] = pair.split('->');
    if (srcG && dstG) canonicalDag.setEdge(srcG, dstG);
  }
  if (macroEdgePairs.size === 0 && macroGroups.length > 1) {
    for (let i = 0; i < macroGroups.length - 1; i += 1) {
      canonicalDag.setEdge(macroGroups[i].groupId, macroGroups[i + 1].groupId);
    }
  }
  dagre.layout(canonicalDag);

  const canonicalOrigins = new Map<string, { x: number; y: number }>();
  let canonMinX = Infinity;
  let canonMinY = Infinity;
  let canonMaxX = -Infinity;
  let canonMaxY = -Infinity;
  for (const grp of macroGroups) {
    const cp = canonicalDag.node(grp.groupId);
    const ox = (cp?.x ?? 0) - SUMMARY_WIDTH / 2;
    const oy = (cp?.y ?? 0) - 100;
    canonicalOrigins.set(grp.groupId, { x: ox, y: oy });
    canonMinX = Math.min(canonMinX, ox);
    canonMinY = Math.min(canonMinY, oy);
    canonMaxX = Math.max(canonMaxX, ox + SUMMARY_WIDTH);
    canonMaxY = Math.max(canonMaxY, oy + 200);
  }
  const canonDagAR = Math.max(1, canonMaxX - canonMinX) / Math.max(1, canonMaxY - canonMinY);
  const shouldWrapMacro =
    autoWrap &&
    macroGroups.length >= 4 &&
    (canonDagAR > 2.45 || canonDagAR < 0.4);

  const wrappedRowBounds: { top: number; bottom: number }[] = [];
  const groupRowIndex = new Map<string, number>();

  if (shouldWrapMacro) {
    // Deterministic canonical slot order independent of expandedGroupIds
    const groupIndexMap = new Map<string, number>(
      macroGroups.map((g, idx) => [g.groupId, idx])
    );
    const orderedMacroGroups = [...macroGroups].sort((a, b) => {
      const pa = canonicalOrigins.get(a.groupId)!;
      const pb = canonicalOrigins.get(b.groupId)!;
      const primary = outerDirection === 'LR' ? pa.x - pb.x : pa.y - pb.y;
      if (Math.abs(primary) > 1) return primary;
      const secondary = outerDirection === 'LR' ? pa.y - pb.y : pa.x - pb.x;
      if (Math.abs(secondary) > 1) return secondary;
      return (groupIndexMap.get(a.groupId) ?? 0) - (groupIndexMap.get(b.groupId) ?? 0);
    });
    const cols = orderedMacroGroups.length >= 5 && canvasRatio >= 1.35 ? 3 : 2;
    const rows = Math.ceil(orderedMacroGroups.length / cols);
    const colGap = Math.max(116, Math.round(spacing.macroRanksep * 0.96));
    const rowGap = Math.max(96, Math.round(spacing.macroRanksep * 0.92));

    let curY = 24;
    for (let r = 0; r < rows; r += 1) {
      let curX = 24;
      let rowMaxH = 0;
      for (let c = 0; c < cols; c += 1) {
        const grp = orderedMacroGroups[r * cols + c];
        if (!grp) continue;
        const box = macroBoxes.get(grp.groupId)!;
        macroOrigins.set(grp.groupId, { x: curX, y: curY });
        groupRowIndex.set(grp.groupId, r);
        curX += box.width + colGap;
        rowMaxH = Math.max(rowMaxH, box.height);
      }
      wrappedRowBounds.push({ top: curY, bottom: curY + rowMaxH });
      curY += rowMaxH + rowGap;
    }
  }

  const flowNodes: CombinedFlowNode[] = [];
  const exportZones: ExportZoneRect[] = [];
  const exportNodes: ExportNodeRect[] = [];
  const visibleNodeRects = new Map<string, BoxRect>();
  const visibleNodeLabels = new Map<string, string>();
  const visibleNodeRowMap = new Map<string, number>();
  const nodeHandleDirMap = new Map<string, LayoutDirection>();
  const allOccupiedRects: BoxRect[] = [];
  let totalMinX = Infinity;
  let totalMinY = Infinity;
  let totalMaxX = -Infinity;
  let totalMaxY = -Infinity;

  for (const grp of macroGroups) {
    const box = macroBoxes.get(grp.groupId)!;
    const origin = macroOrigins.get(grp.groupId) ?? { x: 0, y: 0 };
    const originX = origin.x;
    const originY = origin.y;
    const palette = ZONE_PALETTES[grp.paletteIndex % ZONE_PALETTES.length];
    totalMinX = Math.min(totalMinX, originX);
    totalMinY = Math.min(totalMinY, originY);
    totalMaxX = Math.max(totalMaxX, originX + box.width);
    totalMaxY = Math.max(totalMaxY, originY + box.height);

    if (!box.expanded) {
      // Explicit numeric width/height/initialWidth/initialHeight fixes React Flow v12 MiniMap!
      flowNodes.push({
        id: grp.groupId,
        type: 'macroSummaryNode',
        position: { x: originX, y: originY },
        width: box.width,
        height: box.height,
        initialWidth: box.width,
        initialHeight: box.height,
        zIndex: 5,
        data: {
          group: grp,
          direction: outerDirection,
          compact: isCompact,
          enableDrilldown,
          domainProfile,
          onExpandGroup,
          onDrilldownGroup,
        },
      });

      const rect: BoxRect = {
        id: grp.groupId,
        x: originX,
        y: originY,
        width: box.width,
        height: box.height,
      };
      visibleNodeRects.set(grp.groupId, rect);
      visibleNodeLabels.set(grp.groupId, grp.label);
      if (groupRowIndex.has(grp.groupId)) {
        visibleNodeRowMap.set(grp.groupId, groupRowIndex.get(grp.groupId)!);
      }
      nodeHandleDirMap.set(grp.groupId, outerDirection);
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
        width: box.width,
        height: box.height,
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
          enableDrilldown,
          onCollapseGroup,
          onDrilldownGroup,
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
        const lp = box.localPositions.get(archNode.id) ?? { x: spacing.padX, y: spacing.padTop };
        const nx = originX + lp.x;
        const ny = originY + lp.y;
        const nh = nodeHeightMap.get(archNode.id) ?? 96;
        flowNodes.push({
          id: archNode.id,
          type: 'archNode',
          position: { x: nx, y: ny },
          width: NODE_WIDTH,
          height: nh,
          initialWidth: NODE_WIDTH,
          initialHeight: nh,
          zIndex: 5,
          data: {
            archNode,
            direction: innerDirection,
            isHighlighted: false,
            isSelected: false,
            compact: isCompact,
            domainProfile,
          },
        });

        const rect: BoxRect = {
          id: archNode.id,
          x: nx,
          y: ny,
          width: NODE_WIDTH,
          height: nh,
        };
        visibleNodeRects.set(archNode.id, rect);
        visibleNodeLabels.set(archNode.id, archNode.label);
        if (groupRowIndex.has(grp.groupId)) {
          visibleNodeRowMap.set(archNode.id, groupRowIndex.get(grp.groupId)!);
        }
        nodeHandleDirMap.set(archNode.id, innerDirection);
        allOccupiedRects.push(rect);

        exportNodes.push({
          node: archNode,
          x: nx,
          y: ny,
          width: NODE_WIDTH,
          height: nh,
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
  const zoneByGroupId = new Map<string, ExportZoneRect>();
  const zoneHeaderObstacleRects: BoxRect[] = exportZones.map((z) => {
    zoneByGroupId.set(z.id.replace(/^zone_/, ''), z);
    return {
      id: `${z.id}_header`,
      x: z.x,
      y: z.y,
      width: z.width,
      height: 44,
    };
  });
  const labelObstacleRects: BoxRect[] = [...allOccupiedRects, ...zoneHeaderObstacleRects];
  let eIdx = 0;
  let topArchCount = 0;
  let bottomArchCount = 0;
  const corridorLaneCounts = new Map<number, number>();
  const zoneEntryLaneCounts = new Map<string, number>();

  for (const item of mergedEdgesMap.values()) {
    const combinedLabel = item.labels.slice(0, 2).join(' / ') || undefined;
    const visual = buildEdgeVisual(item.kind);
    const id = `ae_${eIdx++}_${item.source}_${item.target}`;

    const srcRect = visibleNodeRects.get(item.source);
    const dstRect = visibleNodeRects.get(item.target);
    const srcName = visibleNodeLabels.get(item.source) || item.source;
    const dstName = visibleNodeLabels.get(item.target) || item.target;
    const tooltipText = combinedLabel
      ? `${srcName} → ${dstName}：${combinedLabel}`
      : `${srcName} → ${dstName}`;

    let routeChannel: EdgeRouteChannel = 'main';
    let sourceHandle = 'source-main';
    let targetHandle = 'target-main';
    let archY: number | undefined;
    let stemSrcX: number | undefined;
    let stemDstX: number | undefined;
    let corridorY: number | undefined;
    let customWaypoints: { x: number; y: number }[] | undefined;

    const srcRow = visibleNodeRowMap.get(item.source);
    const dstRow = visibleNodeRowMap.get(item.target);
    const isCrossRowWrapped =
      shouldWrapMacro &&
      typeof srcRow === 'number' &&
      typeof dstRow === 'number' &&
      srcRow !== dstRow;

    const srcGroup = nodeToGroup.get(item.source);
    const dstGroup = nodeToGroup.get(item.target);
    const srcZone = srcGroup ? zoneByGroupId.get(srcGroup.groupId) : undefined;
    const dstZone = dstGroup ? zoneByGroupId.get(dstGroup.groupId) : undefined;

    if (isCrossRowWrapped && srcRect && dstRect) {
      // Clean inter-row corridor routing so cross-row edges & labels never cut across cards!
      const upperRow = Math.min(srcRow, dstRow);
      const upperBound = wrappedRowBounds[upperRow];
      const lowerBound = wrappedRowBounds[upperRow + 1];
      const laneIdx = corridorLaneCounts.get(upperRow) ?? 0;
      corridorLaneCounts.set(upperRow, laneIdx + 1);

      const gapMid =
        upperBound && lowerBound
          ? (upperBound.bottom + lowerBound.top) / 2
          : (srcRect.y + srcRect.height + dstRect.y) / 2;
      const offsetDir = laneIdx % 2 === 0 ? 1 : -1;
      const offsetMag = Math.ceil(laneIdx / 2) * 20;
      let nextCorridorY = gapMid + offsetDir * offsetMag;
      if (upperBound && lowerBound && lowerBound.top - upperBound.bottom >= 32) {
        nextCorridorY = Math.min(
          lowerBound.top - 14,
          Math.max(upperBound.bottom + 14, nextCorridorY)
        );
      }
      corridorY = nextCorridorY;

      routeChannel = 'corridor';
      if (srcRow < dstRow) {
        sourceHandle = 'source-bottom';
        targetHandle = 'target-top';
      } else {
        sourceHandle = 'source-top';
        targetHandle = 'target-bottom';
      }
    } else if (srcRect && dstRect) {
      const srcDir = nodeHandleDirMap.get(item.source) ?? outerDirection;
      const dstDir = nodeHandleDirMap.get(item.target) ?? outerDirection;
      const isHorizontalFlow = outerDirection === 'LR' && (srcDir === 'LR' || dstDir === 'LR');

      if (isHorizontalFlow || (!shouldWrapMacro && outerDirection === 'LR')) {
        const srcRight = srcRect.x + srcRect.width;
        const dstLeft = dstRect.x;
        const backward = dstLeft < srcRect.x + 12;

        const spanMinX = backward ? Math.min(srcRect.x, dstRect.x) : Math.min(srcRight, dstLeft);
        const spanMaxX = backward
          ? Math.max(srcRight, dstRect.x + dstRect.width)
          : Math.max(srcRight, dstLeft);

        const srcMidY = srcRect.y + srcRect.height / 2;
        const dstMidY = dstRect.y + dstRect.height / 2;
        const corrMinY = Math.min(srcMidY, dstMidY) - 20;
        const corrMaxY = Math.max(srcMidY, dstMidY) + 20;

        const corridorObstacles = allOccupiedRects.filter((r) => {
          if (r.id === item.source || r.id === item.target) return false;
          const pad = 12;
          const xHit = r.x + r.width + pad > spanMinX && r.x - pad < spanMaxX;
          const yHit = r.y + r.height + pad > corrMinY && r.y - pad < corrMaxY;
          return xHit && yHit;
        });

        const spanObstacles = [...allOccupiedRects, ...zoneObstacleRects].filter((r) => {
          if (r.id === item.source || r.id === item.target) return false;
          const fullMinX = Math.min(srcRect.x, dstRect.x);
          const fullMaxX = Math.max(srcRight, dstRect.x + dstRect.width);
          return r.x + r.width > fullMinX + 10 && r.x < fullMaxX - 10;
        });

        const horizontalJump = Math.abs(dstLeft - srcRight) > 190;
        const sameGroupInternal =
          srcGroup?.groupId !== undefined && srcGroup?.groupId === dstGroup?.groupId;

        const needsBypass =
          !sameGroupInternal &&
          (corridorObstacles.length > 0 ||
            backward ||
            (item.kind === 'loss' && (horizontalJump || corridorObstacles.length > 0)) ||
            (item.kind === 'skip' && horizontalJump));

        if (needsBypass) {
          const useTop =
            item.kind === 'loss'
              ? true
              : item.kind === 'skip'
                ? false
                : topArchCount <= bottomArchCount;

          const excludeIds = new Set<string>([item.source, item.target]);

          if (useTop) {
            routeChannel = 'top-arch';
            sourceHandle = 'source-top';
            targetHandle = 'target-top';
            const minObstacleTop = Math.min(
              srcRect.y,
              dstRect.y,
              ...(srcZone ? [srcZone.y] : []),
              ...(dstZone ? [dstZone.y] : []),
              ...spanObstacles.map((r) => r.y)
            );
            archY = minObstacleTop - 34 - topArchCount * 28;
            stemSrcX = findClearStemX(
              srcRect.x + srcRect.width / 2,
              srcRect.y,
              archY,
              excludeIds,
              allOccupiedRects,
              topArchCount * 8
            );
            stemDstX = findClearStemX(
              dstRect.x + dstRect.width / 2,
              dstRect.y,
              archY,
              excludeIds,
              allOccupiedRects,
              topArchCount * 8
            );
            topArchCount += 1;
          } else {
            routeChannel = 'bottom-arch';
            sourceHandle = 'source-bottom';
            targetHandle = 'target-bottom';
            const maxObstacleBottom = Math.max(
              srcRect.y + srcRect.height,
              dstRect.y + dstRect.height,
              ...(srcZone ? [srcZone.y + srcZone.height] : []),
              ...(dstZone ? [dstZone.y + dstZone.height] : []),
              ...spanObstacles.map((r) => r.y + r.height)
            );
            archY = maxObstacleBottom + 34 + bottomArchCount * 28;
            stemSrcX = findClearStemX(
              srcRect.x + srcRect.width / 2,
              srcRect.y + srcRect.height,
              archY,
              excludeIds,
              allOccupiedRects,
              bottomArchCount * 8
            );
            stemDstX = findClearStemX(
              dstRect.x + dstRect.width / 2,
              dstRect.y + dstRect.height,
              archY,
              excludeIds,
              allOccupiedRects,
              bottomArchCount * 8
            );
            bottomArchCount += 1;
          }
        }
      }
    }

    // Cross-group 'main' edge entering top handle of a node near an expanded zone header:
    // route cleanly along the inter-group gutter and enter BELOW the group header strip (Issue #11)
    if (
      routeChannel === 'main' &&
      srcRect &&
      dstRect &&
      dstZone &&
      srcGroup?.groupId !== dstGroup?.groupId
    ) {
      const srcDir = nodeHandleDirMap.get(item.source) ?? outerDirection;
      const dstDir = nodeHandleDirMap.get(item.target) ?? outerDirection;
      if (dstDir === 'TB' && dstRect.y - dstZone.y <= 92) {
        const sx = srcDir === 'LR' ? srcRect.x + srcRect.width : srcRect.x + srcRect.width / 2;
        const sy = srcDir === 'LR' ? srcRect.y + srcRect.height / 2 : srcRect.y + srcRect.height;
        const tx = dstRect.x + dstRect.width / 2;
        const ty = dstRect.y;
        const headerBottom = dstZone.y + 44;

        // If smoothstep would slice through or skim the header strip, detour via clear gutter below header
        if (sy <= headerBottom + 12 || (srcDir === 'LR' && sy < ty)) {
          const lane = zoneEntryLaneCounts.get(dstZone.id) ?? 0;
          zoneEntryLaneCounts.set(dstZone.id, lane + 1);
          const approachY = Math.min(ty - 12, Math.max(headerBottom + 6, ty - 16 - lane * 4));
          const fromLeft = srcRect.x + srcRect.width <= dstZone.x + 8;
          const fromRight = srcRect.x >= dstZone.x + dstZone.width - 8;

          let gutterX: number;
          if (fromLeft) {
            const gapMid = (srcRect.x + srcRect.width + dstZone.x) / 2;
            gutterX = Math.min(dstZone.x - 14 - lane * 10, Math.max(srcRect.x + srcRect.width + 14, gapMid));
          } else if (fromRight) {
            const gapMid = (dstZone.x + dstZone.width + srcRect.x) / 2;
            gutterX = Math.max(dstZone.x + dstZone.width + 14 + lane * 10, Math.min(srcRect.x - 14, gapMid));
          } else {
            const leftDist = Math.abs(sx - (dstZone.x - 16));
            const rightDist = Math.abs(sx - (dstZone.x + dstZone.width + 16));
            gutterX =
              leftDist <= rightDist
                ? dstZone.x - 16 - lane * 10
                : dstZone.x + dstZone.width + 16 + lane * 10;
          }

          if (srcDir === 'LR') {
            if (fromRight) {
              const exitX = sx + 16;
              customWaypoints = [
                { x: sx, y: sy },
                { x: exitX, y: sy },
                { x: exitX, y: Math.min(dstZone.y - 16, sy) },
                { x: gutterX, y: Math.min(dstZone.y - 16, sy) },
                { x: gutterX, y: approachY },
                { x: tx, y: approachY },
                { x: tx, y: ty },
              ];
            } else {
              customWaypoints = [
                { x: sx, y: sy },
                { x: gutterX, y: sy },
                { x: gutterX, y: approachY },
                { x: tx, y: approachY },
                { x: tx, y: ty },
              ];
            }
          } else {
            const exitY = sy + 16;
            customWaypoints = [
              { x: sx, y: sy },
              { x: sx, y: exitY },
              { x: gutterX, y: exitY },
              { x: gutterX, y: approachY },
              { x: tx, y: approachY },
              { x: tx, y: ty },
            ];
          }
        }
      }
    }

    // Compute exact handle anchor coords & strictly on-path collision-free label position
    let labelX: number | undefined;
    let labelY: number | undefined;
    let labelMaxWidth = 148;
    let hideLabelUntilHover = false;

    if (combinedLabel && srcRect && dstRect) {
      const srcDir = nodeHandleDirMap.get(item.source) ?? outerDirection;
      const dstDir = nodeHandleDirMap.get(item.target) ?? outerDirection;
      let sx = 0;
      let sy = 0;
      let tx = 0;
      let ty = 0;
      let smoothLabelX: number | undefined;
      let smoothLabelY: number | undefined;

      if (routeChannel === 'top-arch') {
        sx = srcRect.x + srcRect.width / 2;
        sy = srcRect.y;
        tx = dstRect.x + dstRect.width / 2;
        ty = dstRect.y;
        labelMaxWidth = Math.max(76, Math.min(156, Math.abs((stemDstX ?? tx) - (stemSrcX ?? sx)) - 16));
      } else if (routeChannel === 'bottom-arch') {
        sx = srcRect.x + srcRect.width / 2;
        sy = srcRect.y + srcRect.height;
        tx = dstRect.x + dstRect.width / 2;
        ty = dstRect.y + dstRect.height;
        labelMaxWidth = Math.max(76, Math.min(156, Math.abs((stemDstX ?? tx) - (stemSrcX ?? sx)) - 16));
      } else if (routeChannel === 'corridor') {
        sx = srcRect.x + srcRect.width / 2;
        sy = sourceHandle === 'source-bottom' ? srcRect.y + srcRect.height : srcRect.y;
        tx = dstRect.x + dstRect.width / 2;
        ty = targetHandle === 'target-top' ? dstRect.y : dstRect.y + dstRect.height;
        labelMaxWidth = Math.max(84, Math.min(156, Math.abs(tx - sx) + 40));
      } else {
        sx = srcDir === 'LR' ? srcRect.x + srcRect.width : srcRect.x + srcRect.width / 2;
        sy = srcDir === 'LR' ? srcRect.y + srcRect.height / 2 : srcRect.y + srcRect.height;
        tx = dstDir === 'LR' ? dstRect.x : dstRect.x + dstRect.width / 2;
        ty = dstDir === 'LR' ? dstRect.y + dstRect.height / 2 : dstRect.y;
        const [, lx, ly] = getSmoothStepPath({
          sourceX: sx,
          sourceY: sy,
          sourcePosition: srcDir === 'LR' ? Position.Right : Position.Bottom,
          targetX: tx,
          targetY: ty,
          targetPosition: dstDir === 'LR' ? Position.Left : Position.Top,
          borderRadius: 14,
          offset: 18,
        });
        smoothLabelX = lx;
        smoothLabelY = ly;
        const corridorGap =
          srcDir === 'LR' && dstDir === 'LR' ? Math.abs(tx - sx) : Math.max(Math.abs(tx - sx), 120);
        labelMaxWidth = Math.max(64, Math.min(148, corridorGap - 16));
      }

      const pos = pickEdgeAnchoredLabelPos({
        label: combinedLabel,
        maxWidth: labelMaxWidth,
        routeChannel,
        sx,
        sy,
        tx,
        ty,
        archY,
        stemSrcX,
        stemDstX,
        corridorY,
        waypoints: customWaypoints,
        smoothLabelX,
        smoothLabelY,
        occupiedNodes: labelObstacleRects,
        placedLabels: placedLabelRects,
      });
      labelX = pos.x;
      labelY = pos.y;
      hideLabelUntilHover = pos.hideUntilHover;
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
        tooltipText,
        kind: item.kind,
        routeChannel,
        archY,
        stemSrcX,
        stemDstX,
        corridorY,
        waypoints: customWaypoints,
        labelX,
        labelY,
        labelMaxWidth,
        hideLabelUntilHover,
        onHoverEdge,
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

  return {
    flowNodes,
    flowEdges,
    exportZones,
    exportNodes,
    exportEdges,
    boundsWidth: Number.isFinite(totalMaxX - totalMinX) ? Math.max(1, totalMaxX - totalMinX) : 1,
    boundsHeight: Number.isFinite(totalMaxY - totalMinY) ? Math.max(1, totalMaxY - totalMinY) : 1,
  };
}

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
  onEditGraph,
  onReviseGraph,
  graphSettings,
  onOpenGraphSettings,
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

  // Measure canvas container aspect ratio (debounced & quantized so layout never thrashes)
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
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => updateRatio(rect.width, rect.height), 140);
    });
    ro.observe(el);
    const initRect = el.getBoundingClientRect();
    updateRatio(initRect.width, initRect.height);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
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

  const drilldownGroup = useMemo(
    () => (drilldownGroupId ? macroGroups.find((g) => g.groupId === drilldownGroupId) ?? null : null),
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
      return { baseLayout: emptyLayout, effectiveOuterDir: (manualDirection ?? 'LR') as LayoutDirection };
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

    // 'auto': compare LR+innerTB vs TB+innerLR bounding-box aspect ratio against container canvasRatio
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
    onExpandGroup,
    onCollapseGroup,
    onDrilldownGroup,
    handleHoverEdge,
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

  const { exportZones, exportNodes, exportEdges } = baseLayout;

  // Lightweight interactive edge spotlighting (zero Dagre relayout, zero-clone fast path when idle!)
  const flowEdges = useMemo(() => {
    const spotlightNodeId = hoveredNodeId ?? selectedNodeId;
    const hasSpotlight = Boolean(hoveredEdgeId || spotlightNodeId);
    if (!hasSpotlight) {
      return baseLayout.flowEdges;
    }
    return baseLayout.flowEdges.map((edge) => {
      const isEmphasized = hoveredEdgeId
        ? edge.id === hoveredEdgeId
        : Boolean(
            spotlightNodeId &&
              (edge.source === spotlightNodeId || edge.target === spotlightNodeId)
          );
      const isDimmed = !isEmphasized;
      const baseStyle = edge.style ?? {};
      const nextStyle: React.CSSProperties = isEmphasized
        ? { ...baseStyle, strokeWidth: 2.9, opacity: 1 }
        : { ...baseStyle, opacity: 0.14 };

      return {
        ...edge,
        zIndex: isEmphasized ? 14 : 2,
        style: nextStyle,
        data: {
          ...edge.data!,
          isEmphasized,
          isDimmed,
          onHoverEdge: handleHoverEdge,
        },
      };
    });
  }, [baseLayout.flowEdges, hoveredNodeId, selectedNodeId, hoveredEdgeId, handleHoverEdge]);
  const autoFitMinZoom = effectiveSettings.minReadableZoom ? 0.55 : 0.35;

  const fitViewOptionsMemo = useMemo(
    () => ({ padding: 0.18, minZoom: autoFitMinZoom, maxZoom: 1.12 }),
    [autoFitMinZoom]
  );
  const proOptionsMemo = useMemo(() => ({ hideAttribution: true }), []);
  const miniMapStyleMemo = useMemo(() => ({ width: 200, height: 112 }), []);

  const handleFlowNodeClick = useCallback(
    (_e: React.MouseEvent, node: CombinedFlowNode) => {
      if (node.type === 'archNode') {
        onSelectNode(node.id);
      }
    },
    [onSelectNode]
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

  const miniMapNodeColor = useCallback(
    (n: Node) => {
      if (n.type === 'zoneNode') {
        return isDark ? 'rgba(99, 102, 241, 0.24)' : 'rgba(99, 102, 241, 0.16)';
      }
      if (n.type === 'macroSummaryNode') return '#6366f1';
      const d = n.data as ArchFlowNodeData | undefined;
      const tag = d?.archNode?.diff_tag ?? 'backbone';
      return DIFF_TAG_STYLE[tag]?.minimap ?? '#64748b';
    },
    [isDark]
  );
  const miniMapNodeStrokeColor = useCallback(
    (n: Node) => {
      if (n.type === 'zoneNode') return '#818cf8';
      if (n.type === 'macroSummaryNode') return isDark ? '#c7d2fe' : '#3730a3';
      return isDark ? '#e2e8f0' : '#ffffff';
    },
    [isDark]
  );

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
  const selectedNodeFormulaRef = useMemo(
    () => classifyFormulaRef(selectedNode?.formula_ref),
    [selectedNode?.formula_ref]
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

          {onOpenGraphSettings && (
            <button
              type="button"
              onClick={onOpenGraphSettings}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-[11px] font-medium text-ink-700 dark:text-slate-200 transition-colors whitespace-nowrap"
              title="打开流程图排版策略、密度与展开偏好设置"
            >
              <SlidersHorizontal className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
              <span className="hidden xl:inline">图谱设置</span>
            </button>
          )}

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

      {/* Drill-down Breadcrumb Bar (Item 5B) */}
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

      {/* Stage Quick-Jump Navigation Strip (Item 4C) */}
      {effectiveSettings.showStageNav && !drilldownGroup && macroGroups.length >= 2 && (
        <div className="shrink-0 px-3.5 py-1.5 bg-white/85 dark:bg-slate-900/85 border-b border-paper-200/75 dark:border-slate-800 flex items-center gap-1.5 overflow-x-auto z-10">
          <span className="text-[10.5px] font-medium text-ink-400 dark:text-slate-500 shrink-0 whitespace-nowrap mr-0.5">
            阶段跳转:
          </span>
          {macroGroups.map((grp, idx) => {
            const isExp = expandedGroupIds.has(grp.groupId);
            return (
              <button
                key={grp.groupId}
                type="button"
                onClick={() => handleJumpToStage(grp.groupId)}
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

      {/* ReactFlow Canvas */}
      <div ref={canvasWrapRef} className="flex-1 relative">
        {/* Export Feedback Toast */}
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
          <Background color={isDark ? '#334155' : '#d6cec0'} gap={22} size={1.2} />
          <Controls showInteractive={false} position="bottom-left" />
          <MiniMap
            position="bottom-right"
            pannable
            zoomable
            offsetScale={3}
            nodeStrokeWidth={2}
            style={miniMapStyleMemo}
            bgColor={isDark ? '#0f172a' : '#faf9f6'}
            maskColor={isDark ? 'rgba(15, 23, 42, 0.58)' : 'rgba(226, 232, 240, 0.52)'}
            maskStrokeColor={isDark ? '#818cf8' : '#4f46e5'}
            maskStrokeWidth={1.5}
            nodeColor={miniMapNodeColor}
            nodeStrokeColor={miniMapNodeStrokeColor}
            className="hidden sm:block"
          />
        </ReactFlow>

        {/* Node Drill-down Floating Card */}
        {selectedNode && (
          <div className="absolute top-3 right-3 z-20 w-[336px] max-w-[calc(100%-24px)] max-h-[calc(100%-24px)] flex flex-col rounded-2xl bg-white/[0.98] dark:bg-slate-900/[0.98] border border-paper-300 dark:border-slate-700 shadow-xl overflow-hidden">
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
              {selectedNodeFormulaRef && (
                <div className="rounded-xl bg-indigo-50/55 dark:bg-indigo-500/15 border border-indigo-200/70 dark:border-indigo-500/30 px-3 py-2.5 overflow-x-auto">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-indigo-700/80 dark:text-indigo-300 mb-1">
                    {selectedNodeFormulaRef.title}
                  </div>
                  <div className="text-[12.5px] text-ink-900 dark:text-slate-100 leading-relaxed">
                    {selectedNodeFormulaRef.renderAsMath ? (
                      <MathFormula expr={selectedNodeFormulaRef.text} />
                    ) : (
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md bg-white/90 dark:bg-slate-800/90 border border-indigo-200/75 dark:border-indigo-500/35 text-[12px] font-medium text-indigo-900 dark:text-indigo-200 ${
                          containsCjk(selectedNodeFormulaRef.text) ? 'font-sans' : 'font-mono'
                        }`}
                      >
                        {selectedNodeFormulaRef.text}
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

  // Clear drill-down mode if the setting is turned OFF
  useEffect(() => {
    if (!effectiveSettings.doubleClickDrilldown && drilldownGroupId) {
      setDrilldownGroupId(null);
      setFocusTrigger((v) => v + 1);
    }
  }, [effectiveSettings.doubleClickDrilldown, drilldownGroupId]);

  // Clear manual direction override when switching back to 'auto' layout strategy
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

  const handleCollapseAll = useCallback(() => {
    setDrilldownGroupId(null);
    setExpandedGroupIds(new Set());
    setLastFocusedGroupId(null);
    props.onSelectNode(null);
    setFocusTrigger((v) => v + 1);
  }, [props.onSelectNode]);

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
