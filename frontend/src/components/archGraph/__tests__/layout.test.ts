import { describe, expect, it } from 'vitest';
import type { ArchitectureGraph } from '../../../types';
import { getEffectiveUiProfile } from '../../../lib/domainProfiles';
import { buildArchitectureSvgString } from '../../../lib/exportGraphImage';
import { classifyFormulaRef, extractOneLineRole } from '../formulaUtils';
import { buildMacroGroups, computeUpstreamDownstreamGraph } from '../graphAnalysis';
import { layoutProgressiveGraph } from '../layout';
import { buildEdgeVisual, getNodeRoleTier } from '../styles';

function createSampleGraph(): ArchitectureGraph {
  return {
    diagram_title: 'Sparse Attention Pipeline',
    diagram_mode: 'network_architecture',
    nodes: [
      {
        id: 'n_in',
        label: 'Token Embeddings',
        diff_tag: 'io',
        in_shape: '[B, L]',
        out_shape: '[B, L, D]',
        summary: '将输入词元映射为连续隐状态向量。并附加位置编码信息。',
        anchor_ids: ['b1'],
        group: '输入与编码',
      },
      {
        id: 'n_router',
        label: 'Adaptive Router Gate',
        diff_tag: 'proposed',
        in_shape: '[B, L, D]',
        out_shape: '[B, K, D]',
        formula_ref: 'Eq. (1): g_t = sigmoid(W_r h_t)',
        summary: '基于语义显著性动态筛选全局 Top-k 关键锚点。',
        anchor_ids: ['b2'],
        group: '核心注意力模块',
      },
      {
        id: 'n_local',
        label: 'Local Window Attention',
        diff_tag: 'backbone',
        in_shape: '[B, L, D]',
        out_shape: '[B, L, D]',
        summary: '保留局部滑窗内的邻近句法依赖。',
        anchor_ids: ['b3'],
        group: '核心注意力模块',
      },
      {
        id: 'n_merge',
        label: 'Gated Fusion Output',
        diff_tag: 'modified',
        in_shape: '[B, L, D]',
        out_shape: '[B, L, V]',
        summary: '按头自适应融合全局稀疏与局部窗口表示。',
        anchor_ids: ['b4'],
        group: '融合与目标',
      },
      {
        id: 'n_loss',
        label: 'Auxiliary Load Balance Loss',
        diff_tag: 'loss',
        in_shape: 'N/A',
        out_shape: 'scalar',
        formula_ref: 'Sec. 3.2',
        summary: '约束路由门控选择分布均衡。',
        anchor_ids: ['b5'],
        group: '融合与目标',
      },
    ],
    edges: [
      { id: 'e1', source: 'n_in', target: 'n_router', kind: 'flow', label: 'hidden' },
      { id: 'e2', source: 'n_in', target: 'n_local', kind: 'flow' },
      { id: 'e3', source: 'n_router', target: 'n_merge', kind: 'flow', label: 'top-k' },
      { id: 'e4', source: 'n_local', target: 'n_merge', kind: 'skip', label: 'local' },
      { id: 'e5', source: 'n_router', target: 'n_loss', kind: 'loss', label: 'gate logits' },
    ],
  };
}

describe('ArchGraph formulaUtils & styles', () => {
  it('extracts a clean one-line role description from multi-sentence summaries', () => {
    expect(extractOneLineRole('将输入词元映射为连续隐状态向量。并附加位置编码信息。')).toBe(
      '将输入词元映射为连续隐状态向量'
    );
    expect(extractOneLineRole('')).toBe('');
  });

  it('classifies formulas vs section refs accurately', () => {
    const eq = classifyFormulaRef('Eq. (1): g_t = sigmoid(W_r h_t)');
    expect(eq?.kind).toBe('formula');
    expect(eq?.renderAsMath).toBe(true);

    const sec = classifyFormulaRef('Sec. 3.2');
    expect(sec?.kind).toBe('section');
    expect(sec?.renderAsMath).toBe(false);

    expect(classifyFormulaRef('N/A')).toBeNull();
  });

  it('separates primary flow tiers from auxiliary modules and adapts edges to dark mode', () => {
    expect(getNodeRoleTier('proposed')).toBe('primary');
    expect(getNodeRoleTier('modified')).toBe('primary');
    expect(getNodeRoleTier('backbone')).toBe('auxiliary');
    expect(getNodeRoleTier('loss')).toBe('auxiliary');

    const lightFlow = buildEdgeVisual('flow', false);
    const darkFlow = buildEdgeVisual('flow', true);
    expect(lightFlow.style.stroke).not.toBe(darkFlow.style.stroke);
    expect(Number(lightFlow.style.strokeWidth)).toBeGreaterThan(
      Number(buildEdgeVisual('loss', false).style.strokeWidth)
    );
  });
});

describe('computeUpstreamDownstreamGraph', () => {
  it('traces full upstream ancestors and downstream descendants while excluding unrelated branches', () => {
    const edges = [
      { id: 'e1', source: 'a', target: 'b' },
      { id: 'e2', source: 'b', target: 'c' },
      { id: 'e3', source: 'c', target: 'd' },
      { id: 'e4', source: 'x', target: 'y' }, // disconnected branch
    ];

    const trace = computeUpstreamDownstreamGraph(edges, 'c');
    expect(Array.from(trace.upstreamNodeIds).sort()).toEqual(['a', 'b']);
    expect(Array.from(trace.downstreamNodeIds)).toEqual(['d']);
    expect(trace.relatedNodeIds.has('x')).toBe(false);
    expect(trace.relatedNodeIds.has('y')).toBe(false);
    expect(Array.from(trace.upstreamEdgeIds).sort()).toEqual(['e1', 'e2']);
    expect(Array.from(trace.downstreamEdgeIds)).toEqual(['e3']);
  });

  it('handles feedback cycles without infinite loops', () => {
    const edges = [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n3' },
      { id: 'e3', source: 'n3', target: 'n1' },
    ];
    const trace = computeUpstreamDownstreamGraph(edges, 'n2');
    expect(trace.upstreamNodeIds.has('n1')).toBe(true);
    expect(trace.downstreamNodeIds.has('n3')).toBe(true);
    expect(trace.relatedNodeIds.size).toBe(3);
  });
});

describe('buildMacroGroups & layoutProgressiveGraph', () => {
  it('groups nodes by explicit group labels and computes collapsed and expanded layouts', () => {
    const graph = createSampleGraph();
    const groups = buildMacroGroups(graph);
    expect(groups.map((g) => g.label)).toEqual(['输入与编码', '核心注意力模块', '融合与目标']);
    expect(groups[1].novelCount).toBe(1);

    const profile = getEffectiveUiProfile('ai_cs', 'architecture');
    const noop = () => {};

    const collapsed = layoutProgressiveGraph({
      graph,
      macroGroups: groups,
      expandedGroupIds: new Set(),
      outerDirection: 'LR',
      innerDirection: 'TB',
      autoWrap: true,
      density: 'auto',
      canvasRatio: 1.5,
      enableDrilldown: true,
      domainProfile: profile,
      onExpandGroup: noop,
      onCollapseGroup: noop,
      onDrilldownGroup: noop,
    });
    expect(collapsed.flowNodes.filter((n) => n.type === 'macroSummaryNode')).toHaveLength(3);
    expect(collapsed.flowEdges.length).toBeGreaterThanOrEqual(2);

    const allExpanded = layoutProgressiveGraph({
      graph,
      macroGroups: groups,
      expandedGroupIds: new Set(groups.map((g) => g.groupId)),
      outerDirection: 'LR',
      innerDirection: 'TB',
      autoWrap: true,
      density: 'comfortable',
      canvasRatio: 1.5,
      enableDrilldown: true,
      domainProfile: profile,
      isDark: true,
      onExpandGroup: noop,
      onCollapseGroup: noop,
      onDrilldownGroup: noop,
    });

    const archNodes = allExpanded.flowNodes.filter((n) => n.type === 'archNode');
    const zones = allExpanded.flowNodes.filter((n) => n.type === 'zoneNode');
    expect(archNodes).toHaveLength(5);
    expect(zones).toHaveLength(3);
    expect(allExpanded.boundsWidth).toBeGreaterThan(300);
    expect(allExpanded.boundsHeight).toBeGreaterThan(150);

    // Ensure exported SVG contains title, nodes, and legend
    const svg = buildArchitectureSvgString({
      title: graph.diagram_title,
      direction: 'LR',
      zones: allExpanded.exportZones,
      nodes: allExpanded.exportNodes,
      edges: allExpanded.exportEdges,
      domain: 'ai_cs',
    });
    expect(svg).toContain('<svg');
    expect(svg).toContain('Sparse Attention Pipeline');
    expect(svg).toContain('Adaptive Router Gate');
  });
});
