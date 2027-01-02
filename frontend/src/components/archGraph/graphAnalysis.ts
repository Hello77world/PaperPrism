import type { ArchNode, ArchitectureGraph, DiffTag } from '../../types';
import { isMeaningfulShapeToken } from './formulaUtils';
import type { MacroGroup, PathTraceResult } from './types';

/**
 * Extract one concise, natural sentence for a macro summary block
 * (avoids raw "。；" concatenation).
 */
export function buildCleanStageSummary(members: ArchNode[]): string {
  const preferred = members.filter(
    (m) => m.diff_tag === 'proposed' || m.diff_tag === 'modified'
  );
  const candidate = (preferred[0] ?? members[0])?.summary?.trim() || '';
  if (!candidate) {
    return `包含 ${members.map((m) => m.label).slice(0, 3).join('、')} 等核心模块`;
  }
  const cleaned = candidate.replace(/[。；;]+$/g, '').trim();
  const firstSentence = cleaned.split(/[。！？\n]/)[0]?.trim() || cleaned;
  return firstSentence.length > 56 ? `${firstSentence.slice(0, 54)}…` : firstSentence;
}

export function buildMacroGroups(graph: ArchitectureGraph): MacroGroup[] {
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

    const sorted = [...graph.nodes].sort(
      (a, b) => (depth.get(a.id) ?? 0) - (depth.get(b.id) ?? 0)
    );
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
 * Traverse directed edges upstream (ancestors) and downstream (descendants) from `focusNodeId`.
 * Safely handles cycles and disconnected components so selecting any node highlights its full
 * causal/dataflow lineage while dimming unrelated branches.
 */
export function computeUpstreamDownstreamGraph(
  edges: ReadonlyArray<{ id: string; source: string; target: string }>,
  focusNodeId: string
): PathTraceResult {
  const outgoing = new Map<string, Array<{ id: string; target: string }>>();
  const incoming = new Map<string, Array<{ id: string; source: string }>>();

  for (const e of edges) {
    if (!outgoing.has(e.source)) outgoing.set(e.source, []);
    outgoing.get(e.source)!.push({ id: e.id, target: e.target });
    if (!incoming.has(e.target)) incoming.set(e.target, []);
    incoming.get(e.target)!.push({ id: e.id, source: e.source });
  }

  const upstreamNodeIds = new Set<string>();
  const upstreamEdgeIds = new Set<string>();
  const upQueue: string[] = [focusNodeId];
  const upVisited = new Set<string>([focusNodeId]);

  while (upQueue.length > 0) {
    const curr = upQueue.shift()!;
    for (const edge of incoming.get(curr) ?? []) {
      upstreamEdgeIds.add(edge.id);
      if (!upVisited.has(edge.source)) {
        upVisited.add(edge.source);
        upstreamNodeIds.add(edge.source);
        upQueue.push(edge.source);
      }
    }
  }

  const downstreamNodeIds = new Set<string>();
  const downstreamEdgeIds = new Set<string>();
  const downQueue: string[] = [focusNodeId];
  const downVisited = new Set<string>([focusNodeId]);

  while (downQueue.length > 0) {
    const curr = downQueue.shift()!;
    for (const edge of outgoing.get(curr) ?? []) {
      downstreamEdgeIds.add(edge.id);
      if (!downVisited.has(edge.target)) {
        downVisited.add(edge.target);
        downstreamNodeIds.add(edge.target);
        downQueue.push(edge.target);
      }
    }
  }

  const relatedNodeIds = new Set<string>([focusNodeId, ...upstreamNodeIds, ...downstreamNodeIds]);
  const relatedEdgeIds = new Set<string>([...upstreamEdgeIds, ...downstreamEdgeIds]);

  return {
    focusId: focusNodeId,
    upstreamNodeIds,
    downstreamNodeIds,
    relatedNodeIds,
    upstreamEdgeIds,
    downstreamEdgeIds,
    relatedEdgeIds,
  };
}
