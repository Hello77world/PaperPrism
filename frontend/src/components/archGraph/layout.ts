import { getSmoothStepPath, Position } from '@xyflow/react';
import dagre from 'dagre';
import type {
  ArchEdge,
  ArchNode,
  ArchitectureGraph,
  EdgeKind,
  GraphDensity,
} from '../../types';
import type { ExportNodeRect, ExportZoneRect } from '../../lib/exportGraphImage';
import type { DomainUiProfile } from '../../lib/domainProfiles';
import { extractOneLineRole } from './formulaUtils';
import { buildEdgeVisual, EDGE_KIND_PRIORITY, ZONE_PALETTES } from './styles';
import type {
  AcademicEdgeType,
  BoxRect,
  CombinedFlowNode,
  EdgeRouteChannel,
  LayoutDirection,
  LayoutResult,
  MacroGroup,
} from './types';

export const NODE_WIDTH = 248;
export const SUMMARY_WIDTH = 282;

export function estimatePillSize(
  label: string,
  maxWidth = 148
): { width: number; height: number } {
  let w = 28;
  for (const ch of label) {
    w += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 12.5 : 8;
  }
  return { width: Math.min(maxWidth, Math.max(52, Math.ceil(w))), height: 26 };
}

export function rectsOverlap(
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
export function findClearStemX(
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
export function buildRoundedOrthogonalPath(
  pts: { x: number; y: number }[],
  maxRadius = 14
): string {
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

export function pickEdgeAnchoredLabelPos(params: {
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
 * Low-density node card height: title + 1-line core role (formulas & full details on hover/drawer).
 */
export function computeArchNodeHeight(node: ArchNode, density: GraphDensity): number {
  const hasRole = extractOneLineRole(node.summary).length > 0;
  if (!hasRole) {
    return density === 'compact' ? 78 : density === 'comfortable' ? 92 : 84;
  }
  return density === 'compact' ? 98 : density === 'comfortable' ? 114 : 106;
}

export function computeSummaryHeight(grp: MacroGroup, density: GraphDensity): number {
  const hasChips = grp.nodes.length > 0;
  if (!hasChips) {
    return density === 'compact' ? 156 : density === 'comfortable' ? 176 : 166;
  }
  return density === 'compact' ? 178 : density === 'comfortable' ? 202 : 190;
}

/**
 * Generous breathing room inside expanded group containers and between macro stages.
 */
export function computeLayoutSpacing(density: GraphDensity, visibleCount: number) {
  if (density === 'compact') {
    return {
      nodesep: 34,
      ranksep: 78,
      macroNodesep: 44,
      macroRanksep: 102,
      padX: 26,
      padTop: 68,
      padBottom: 26,
    };
  }
  if (density === 'comfortable') {
    return {
      nodesep: 52,
      ranksep: 118,
      macroNodesep: 64,
      macroRanksep: 142,
      padX: 34,
      padTop: 80,
      padBottom: 34,
    };
  }
  const t = Math.min(1, Math.max(0, (visibleCount - 4) / 8));
  return {
    nodesep: Math.round(46 - t * 10),
    ranksep: Math.round(106 - t * 22),
    macroNodesep: Math.round(54 - t * 10),
    macroRanksep: Math.round(128 - t * 22),
    padX: Math.round(30 - t * 4),
    padTop: 74,
    padBottom: Math.round(30 - t * 4),
  };
}

export function layoutProgressiveGraph(params: {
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
  isDark?: boolean;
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
    isDark = false,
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
      const colGap = spacing.nodesep + 8;
      const rowGap = Math.max(28, Math.round(spacing.ranksep * 0.48));
      const rows = Math.ceil(grp.nodes.length / cols);
      let cursorY = 0;
      for (let r = 0; r < rows; r += 1) {
        let rowMaxH = 0;
        for (let c = 0; c < cols; c += 1) {
          const m = grp.nodes[r * cols + c];
          if (!m) continue;
          const mh = nodeHeightMap.get(m.id) ?? 104;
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
        edgesep: 24,
        marginx: 0,
        marginy: 0,
      });

      for (const m of grp.nodes) {
        sub.setNode(m.id, { width: NODE_WIDTH, height: nodeHeightMap.get(m.id) ?? 104 });
      }
      for (const e of internalEdges) {
        sub.setEdge(e.source, e.target);
      }
      dagre.layout(sub);

      for (const m of grp.nodes) {
        const p = sub.node(m.id);
        const mh = nodeHeightMap.get(m.id) ?? 104;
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
    const minZoneW = Math.max(NODE_WIDTH + spacing.padX * 2, enableDrilldown ? 336 : 308);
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
        104 + spacing.padTop + spacing.padBottom,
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
    edgesep: 28,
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

  const macroOrigins = new Map<string, { x: number; y: number }>();
  for (const grp of macroGroups) {
    const box = macroBoxes.get(grp.groupId)!;
    const mp = macroDag.node(grp.groupId);
    const ox = (mp?.x ?? 0) - box.width / 2;
    const oy = (mp?.y ?? 0) - box.height / 2;
    macroOrigins.set(grp.groupId, { x: ox, y: oy });
  }

  // Canonical slot order independent of expandedGroupIds so expanding/collapsing stays in place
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
    canonicalDag.setNode(grp.groupId, { width: SUMMARY_WIDTH, height: 190 });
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
    const oy = (cp?.y ?? 0) - 95;
    canonicalOrigins.set(grp.groupId, { x: ox, y: oy });
    canonMinX = Math.min(canonMinX, ox);
    canonMinY = Math.min(canonMinY, oy);
    canonMaxX = Math.max(canonMaxX, ox + SUMMARY_WIDTH);
    canonMaxY = Math.max(canonMaxY, oy + 190);
  }
  const canonDagAR = Math.max(1, canonMaxX - canonMinX) / Math.max(1, canonMaxY - canonMinY);
  const shouldWrapMacro =
    autoWrap && macroGroups.length >= 4 && (canonDagAR > 2.45 || canonDagAR < 0.4);

  const wrappedRowBounds: { top: number; bottom: number }[] = [];
  const groupRowIndex = new Map<string, number>();

  if (shouldWrapMacro) {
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
    const colGap = Math.max(122, Math.round(spacing.macroRanksep * 0.96));
    const rowGap = Math.max(102, Math.round(spacing.macroRanksep * 0.92));

    let curY = 28;
    for (let r = 0; r < rows; r += 1) {
      let curX = 28;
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
          isDimmed: false,
          traceRole: 'none',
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
          novelCount: grp.novelCount,
          tintClass: palette.tintClass,
          badgeClass: palette.badgeClass,
          accentBarClass: palette.accentBarClass,
          width: box.width,
          height: box.height,
          isDimmed: false,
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
        const lp = box.localPositions.get(archNode.id) ?? {
          x: spacing.padX,
          y: spacing.padTop,
        };
        const nx = originX + lp.x;
        const ny = originY + lp.y;
        const nh = nodeHeightMap.get(archNode.id) ?? 104;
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
            isDimmed: false,
            traceRole: 'none',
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
      height: 46,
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
    const visual = buildEdgeVisual(item.kind, isDark);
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
            archY = minObstacleTop - 36 - topArchCount * 28;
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
            archY = maxObstacleBottom + 36 + bottomArchCount * 28;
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

    if (
      routeChannel === 'main' &&
      srcRect &&
      dstRect &&
      dstZone &&
      srcGroup?.groupId !== dstGroup?.groupId
    ) {
      const srcDir = nodeHandleDirMap.get(item.source) ?? outerDirection;
      const dstDir = nodeHandleDirMap.get(item.target) ?? outerDirection;
      if (dstDir === 'TB' && dstRect.y - dstZone.y <= 96) {
        const sx = srcDir === 'LR' ? srcRect.x + srcRect.width : srcRect.x + srcRect.width / 2;
        const sy = srcDir === 'LR' ? srcRect.y + srcRect.height / 2 : srcRect.y + srcRect.height;
        const tx = dstRect.x + dstRect.width / 2;
        const ty = dstRect.y;
        const headerBottom = dstZone.y + 46;

        if (sy <= headerBottom + 12 || (srcDir === 'LR' && sy < ty)) {
          const lane = zoneEntryLaneCounts.get(dstZone.id) ?? 0;
          zoneEntryLaneCounts.set(dstZone.id, lane + 1);
          const approachY = Math.min(ty - 12, Math.max(headerBottom + 6, ty - 16 - lane * 4));
          const fromLeft = srcRect.x + srcRect.width <= dstZone.x + 8;
          const fromRight = srcRect.x >= dstZone.x + dstZone.width - 8;

          let gutterX: number;
          if (fromLeft) {
            const gapMid = (srcRect.x + srcRect.width + dstZone.x) / 2;
            gutterX = Math.min(
              dstZone.x - 14 - lane * 10,
              Math.max(srcRect.x + srcRect.width + 14, gapMid)
            );
          } else if (fromRight) {
            const gapMid = (dstZone.x + dstZone.width + srcRect.x) / 2;
            gutterX = Math.max(
              dstZone.x + dstZone.width + 14 + lane * 10,
              Math.min(srcRect.x - 14, gapMid)
            );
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
        labelMaxWidth = Math.max(
          76,
          Math.min(156, Math.abs((stemDstX ?? tx) - (stemSrcX ?? sx)) - 16)
        );
      } else if (routeChannel === 'bottom-arch') {
        sx = srcRect.x + srcRect.width / 2;
        sy = srcRect.y + srcRect.height;
        tx = dstRect.x + dstRect.width / 2;
        ty = dstRect.y + dstRect.height;
        labelMaxWidth = Math.max(
          76,
          Math.min(156, Math.abs((stemDstX ?? tx) - (stemSrcX ?? sx)) - 16)
        );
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
          srcDir === 'LR' && dstDir === 'LR'
            ? Math.abs(tx - sx)
            : Math.max(Math.abs(tx - sx), 120);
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
      zIndex: item.kind === 'flow' ? 3 : 2,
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
