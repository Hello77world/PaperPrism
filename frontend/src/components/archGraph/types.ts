import type { Edge, Node } from '@xyflow/react';
import type {
  ArchEdge,
  ArchNode,
  ArchitectureGraph,
  DiffTag,
  EdgeKind,
  GraphDisplaySettings,
  InnovationItem,
  UsageStats,
} from '../../types';
import type { ExportNodeRect, ExportZoneRect } from '../../lib/exportGraphImage';
import type { DomainUiProfile } from '../../lib/domainProfiles';

export interface ArchGraphProps {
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

export type LayoutDirection = 'LR' | 'TB';
export type EdgeRouteChannel = 'main' | 'top-arch' | 'bottom-arch' | 'corridor';
export type NodeTraceRole = 'none' | 'focus' | 'upstream' | 'downstream';
export type NodeRoleTier = 'primary' | 'auxiliary';

export interface BoxRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MacroGroup {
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

export interface PathTraceResult {
  focusId: string;
  upstreamNodeIds: Set<string>;
  downstreamNodeIds: Set<string>;
  relatedNodeIds: Set<string>;
  upstreamEdgeIds: Set<string>;
  downstreamEdgeIds: Set<string>;
  relatedEdgeIds: Set<string>;
}

export interface ArchFlowNodeData extends Record<string, unknown> {
  archNode: ArchNode;
  direction: LayoutDirection;
  isHighlighted: boolean;
  isSelected: boolean;
  isDimmed: boolean;
  traceRole: NodeTraceRole;
  compact: boolean;
  domainProfile: DomainUiProfile;
}

export interface ZoneFlowNodeData extends Record<string, unknown> {
  groupId: string;
  label: string;
  subCount: number;
  novelCount: number;
  tintClass: string;
  badgeClass: string;
  accentBarClass: string;
  width: number;
  height: number;
  isDimmed: boolean;
  enableDrilldown: boolean;
  onCollapseGroup: (groupId: string) => void;
  onDrilldownGroup: (groupId: string) => void;
}

export interface MacroSummaryNodeData extends Record<string, unknown> {
  group: MacroGroup;
  direction: LayoutDirection;
  compact: boolean;
  isDimmed: boolean;
  traceRole: NodeTraceRole;
  enableDrilldown: boolean;
  domainProfile: DomainUiProfile;
  onExpandGroup: (groupId: string) => void;
  onDrilldownGroup: (groupId: string) => void;
}

export interface AcademicEdgeData extends Record<string, unknown> {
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
  traceDirection?: 'none' | 'upstream' | 'downstream';
  onHoverEdge?: (edgeId: string | null) => void;
}

export type ArchFlowNodeType = Node<ArchFlowNodeData, 'archNode'>;
export type ZoneFlowNodeType = Node<ZoneFlowNodeData, 'zoneNode'>;
export type MacroSummaryNodeType = Node<MacroSummaryNodeData, 'macroSummaryNode'>;
export type CombinedFlowNode = ArchFlowNodeType | ZoneFlowNodeType | MacroSummaryNodeType;
export type AcademicEdgeType = Edge<AcademicEdgeData, 'academicEdge'>;

export interface LayoutResult {
  flowNodes: CombinedFlowNode[];
  flowEdges: AcademicEdgeType[];
  exportZones: ExportZoneRect[];
  exportNodes: ExportNodeRect[];
  exportEdges: ArchEdge[];
  boundsWidth: number;
  boundsHeight: number;
}
