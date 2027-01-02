import { MarkerType } from '@xyflow/react';
import type { CSSProperties } from 'react';
import type { DiffTag, EdgeKind } from '../../types';
import type { NodeRoleTier } from './types';

export interface DiffTagVisualStyle {
  label: string;
  desc: string;
  tier: NodeRoleTier;
  accentBar: string;
  cardSurface: string;
  badge: string;
  dotColor: string;
}

/**
 * Visual hierarchy distinguishing Main Pipeline / Novel Core modules (`proposed`, `modified`, `io`)
 * from calmer Baseline (`backbone`) and Auxiliary Supervisory (`loss`) modules.
 * Harmonized to PaperPrism's Scholarly Cobalt + Warm Archival / Warm Obsidian palette.
 */
export const DIFF_TAG_STYLE: Record<DiffTag, DiffTagVisualStyle> = {
  proposed: {
    label: '本文新增',
    desc: '作者全新设计并提出的原创模块',
    tier: 'primary',
    accentBar: 'bg-accent',
    cardSurface:
      'bg-surface-panel border-accent-border shadow-card',
    badge:
      'bg-accent-soft text-accent-ink border-accent-border',
    dotColor: '#1d4ed8',
  },
  modified: {
    label: '改进已有',
    desc: '在经典或基线模块基础上进行了结构或公式改进',
    tier: 'primary',
    accentBar: 'bg-amber-600 dark:bg-amber-400',
    cardSurface:
      'bg-surface-panel border-amber-200/95 dark:border-amber-500/40 shadow-card',
    badge:
      'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-200 border-amber-200/80 dark:border-amber-500/35',
    dotColor: '#b45309',
  },
  io: {
    label: '输入/输出',
    desc: '模型的数据输入、中间接口或最终预测输出',
    tier: 'primary',
    accentBar: 'bg-teal-600 dark:bg-teal-400',
    cardSurface:
      'bg-surface-panel border-teal-200/90 dark:border-teal-500/40 shadow-card',
    badge:
      'bg-teal-50 dark:bg-teal-500/15 text-teal-800 dark:text-teal-200 border-teal-200/80 dark:border-teal-500/35',
    dotColor: '#0f766e',
  },
  backbone: {
    label: '沿用基线',
    desc: '直接复用现有标准组件，未做核心改动',
    tier: 'auxiliary',
    accentBar: 'bg-ink-400',
    cardSurface:
      'bg-surface-canvas/90 border-line-strong/85',
    badge:
      'bg-surface-subtle text-ink-600 border-line-subtle',
    dotColor: '#64748b',
  },
  loss: {
    label: '损失目标',
    desc: '用于约束模型优化的训练损失或正则监督项',
    tier: 'auxiliary',
    accentBar: 'bg-rose-600 dark:bg-rose-400',
    cardSurface:
      'bg-rose-50/35 dark:bg-rose-950/20 border-dashed border-rose-300/85 dark:border-rose-500/45',
    badge:
      'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-200 border-rose-200/80 dark:border-rose-500/35',
    dotColor: '#be123c',
  },
};

export function getNodeRoleTier(tag: DiffTag): NodeRoleTier {
  return DIFF_TAG_STYLE[tag]?.tier ?? 'auxiliary';
}

export const ZONE_PALETTES = [
  {
    tintClass:
      'bg-blue-50/35 dark:bg-blue-950/20 border-blue-300/70 dark:border-blue-500/35 hover:border-blue-400/90 dark:hover:border-blue-400/65',
    badgeClass:
      'bg-surface-panel/95 text-accent-ink border-accent-border',
    accentBarClass: 'bg-accent',
    tintFill: 'rgba(239, 244, 255, 0.5)',
    tintStroke: '#93c5fd',
    badgeBg: '#eff4ff',
    badgeText: '#1e40af',
  },
  {
    tintClass:
      'bg-teal-50/35 dark:bg-teal-950/20 border-teal-300/70 dark:border-teal-500/35 hover:border-teal-400/90 dark:hover:border-teal-400/65',
    badgeClass:
      'bg-surface-panel/95 text-teal-900 dark:text-teal-200 border-teal-200/90 dark:border-teal-500/40',
    accentBarClass: 'bg-teal-600 dark:bg-teal-400',
    tintFill: 'rgba(240, 253, 250, 0.5)',
    tintStroke: '#5eead4',
    badgeBg: '#f0fdfa',
    badgeText: '#115e59',
  },
  {
    tintClass:
      'bg-amber-50/35 dark:bg-amber-950/20 border-amber-300/70 dark:border-amber-500/35 hover:border-amber-400/90 dark:hover:border-amber-400/65',
    badgeClass:
      'bg-surface-panel/95 text-amber-900 dark:text-amber-200 border-amber-200/90 dark:border-amber-500/40',
    accentBarClass: 'bg-amber-600 dark:bg-amber-400',
    tintFill: 'rgba(255, 251, 235, 0.5)',
    tintStroke: '#fcd34d',
    badgeBg: '#fffbeb',
    badgeText: '#92400e',
  },
  {
    tintClass:
      'bg-rose-50/30 dark:bg-rose-950/20 border-rose-300/65 dark:border-rose-500/35 hover:border-rose-400/90 dark:hover:border-rose-400/65',
    badgeClass:
      'bg-surface-panel/95 text-rose-900 dark:text-rose-200 border-rose-200/90 dark:border-rose-500/40',
    accentBarClass: 'bg-rose-600 dark:bg-rose-400',
    tintFill: 'rgba(255, 241, 242, 0.45)',
    tintStroke: '#fda4af',
    badgeBg: '#fff1f2',
    badgeText: '#9f1239',
  },
];

export const EDGE_KIND_PRIORITY: Record<EdgeKind, number> = {
  loss: 4,
  skip: 3,
  cross: 2,
  flow: 1,
};

export function getEdgeStrokeColor(kind: EdgeKind, isDark: boolean): string {
  switch (kind) {
    case 'skip':
      return isDark ? '#60a5fa' : '#2563eb';
    case 'loss':
      return isDark ? '#fb7185' : '#be123c';
    case 'cross':
      return isDark ? '#2dd4bf' : '#0f766e';
    case 'flow':
    default:
      return isDark ? '#94a3b8' : '#4e5560';
  }
}

export function buildEdgeVisual(
  kind: EdgeKind,
  isDark = false
): {
  animated: boolean;
  style: CSSProperties;
  markerEnd: { type: MarkerType; color: string; width: number; height: number };
} {
  const color = getEdgeStrokeColor(kind, isDark);
  switch (kind) {
    case 'skip':
      return {
        animated: false,
        style: { stroke: color, strokeWidth: 1.75, strokeDasharray: '6 4', opacity: 0.8 },
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
      };
    case 'loss':
      return {
        animated: false,
        style: { stroke: color, strokeWidth: 1.65, strokeDasharray: '4 4', opacity: 0.78 },
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
      };
    case 'cross':
      return {
        animated: false,
        style: { stroke: color, strokeWidth: 1.75, strokeDasharray: '3 3', opacity: 0.8 },
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
      };
    case 'flow':
    default:
      return {
        animated: false,
        style: { stroke: color, strokeWidth: 2.2, opacity: 0.92 },
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 17, height: 17 },
      };
  }
}
