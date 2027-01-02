import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Flame, Snowflake } from 'lucide-react';
import { formatPlainMathForTooltip, MathText } from '../../MathText';
import {
  compactFormulaPill,
  extractOneLineRole,
  hasMeaningfulShape,
} from '../formulaUtils';
import { DIFF_TAG_STYLE, getNodeRoleTier } from '../styles';
import type { ArchFlowNodeType } from '../types';

/**
 * Low-density Architecture Node Card:
 * - Default view shows ONLY: semantic tag + primary title + one-line core role.
 * - Formulas, tensor shapes, and derivations are revealed on hover tooltip & detail drawer.
 * - Visually differentiates primary pipeline modules from calmer baseline / auxiliary loss modules.
 * - Supports upstream/downstream path tracing & smooth fade-out for unrelated nodes.
 */
export const ArchNodeCard = memo(function ArchNodeCard({ data }: NodeProps<ArchFlowNodeType>) {
  const {
    archNode,
    direction,
    isHighlighted,
    isSelected,
    isDimmed,
    traceRole,
    compact,
    domainProfile,
  } = data;

  const style = DIFF_TAG_STYLE[archNode.diff_tag] ?? DIFF_TAG_STYLE.backbone;
  const tier = getNodeRoleTier(archNode.diff_tag);
  const diffLabel = domainProfile.graph.diffTags[archNode.diff_tag]?.label ?? style.label;
  const formulaPill = compactFormulaPill(archNode.formula_ref);
  const oneLineRole = extractOneLineRole(archNode.summary, 46);
  const hasShapes = hasMeaningfulShape(archNode.in_shape, archNode.out_shape);

  const hoverDetails = [
    archNode.summary?.trim() ? formatPlainMathForTooltip(archNode.summary.trim()) : null,
    hasShapes
      ? `维度: ${formatPlainMathForTooltip(archNode.in_shape || '—')} → ${formatPlainMathForTooltip(archNode.out_shape || '—')}`
      : null,
    archNode.formula_ref?.trim()
      ? `公式/定位: ${formatPlainMathForTooltip(archNode.formula_ref.trim())}`
      : null,
  ]
    .filter(Boolean)
    .join('\n');

  const ringClass = isSelected
    ? 'border-accent ring-[3px] ring-accent/25 shadow-card-hover'
    : isHighlighted
      ? 'border-amber-500 dark:border-amber-400 ring-[3px] ring-amber-400/35 shadow-card-hover'
      : traceRole === 'upstream'
        ? 'border-sky-400 dark:border-sky-400/80 ring-2 ring-sky-400/25 shadow-md'
        : traceRole === 'downstream'
          ? 'border-teal-400 dark:border-teal-400/80 ring-2 ring-teal-400/25 shadow-md'
          : `${style.cardSurface} hover:shadow-card-hover hover:border-accent-border`;

  return (
    <div
      title={hoverDetails || archNode.label}
      className={`group relative w-[248px] rounded-xl border overflow-hidden transition-all duration-200 cursor-pointer ${ringClass} ${
        isDimmed ? 'opacity-25 saturate-50' : 'opacity-100'
      }`}
    >
      {/* Main flow handles */}
      <Handle
        id="target-main"
        type="target"
        position={direction === 'LR' ? Position.Left : Position.Top}
        className="!w-2 !h-2 !bg-slate-400 dark:!bg-slate-500 !border-white dark:!border-slate-900"
      />
      <Handle
        id="source-main"
        type="source"
        position={direction === 'LR' ? Position.Right : Position.Bottom}
        className="!w-2 !h-2 !bg-slate-400 dark:!bg-slate-500 !border-white dark:!border-slate-900"
      />
      {/* Auxiliary overhead / underpass handles for clean arch channels */}
      <Handle id="source-top" type="source" position={Position.Top} className="!w-1.5 !h-1.5 !opacity-0" />
      <Handle id="target-top" type="target" position={Position.Top} className="!w-1.5 !h-1.5 !opacity-0" />
      <Handle id="source-bottom" type="source" position={Position.Bottom} className="!w-1.5 !h-1.5 !opacity-0" />
      <Handle id="target-bottom" type="target" position={Position.Bottom} className="!w-1.5 !h-1.5 !opacity-0" />

      {/* Left visual hierarchy accent bar: thicker on primary pipeline, finer on auxiliary */}
      <div
        className={`absolute inset-y-0 left-0 ${tier === 'primary' ? 'w-[4px]' : 'w-[2.5px]'} ${style.accentBar}`}
      />

      <div className={compact ? 'pl-3.5 pr-3 py-2 space-y-1' : 'pl-4 pr-3.5 py-2.5 space-y-1.5'}>
        {/* Restrained metadata header */}
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`inline-flex items-center px-1.5 py-0.5 rounded-md border text-[10px] font-medium whitespace-nowrap shrink-0 ${style.badge}`}
            >
              {diffLabel}
            </span>
            {domainProfile.isAiCs && archNode.param_state === 'trainable' && (
              <span
                className="inline-flex items-center justify-center w-4 h-4 rounded bg-orange-50 dark:bg-orange-500/20 text-orange-600 dark:text-orange-300 shrink-0"
                title="可训练参数模块"
              >
                <Flame className="w-2.5 h-2.5" />
              </span>
            )}
            {domainProfile.isAiCs && archNode.param_state === 'frozen' && (
              <span
                className="inline-flex items-center justify-center w-4 h-4 rounded bg-sky-50 dark:bg-sky-500/20 text-sky-600 dark:text-sky-300 shrink-0"
                title="冻结参数模块"
              >
                <Snowflake className="w-2.5 h-2.5" />
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {traceRole === 'upstream' && (
              <span className="px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-500/20 text-sky-700 dark:text-sky-200 text-[9.5px] font-semibold whitespace-nowrap">
                上游
              </span>
            )}
            {traceRole === 'downstream' && (
              <span className="px-1.5 py-0.5 rounded bg-teal-50 dark:bg-teal-500/20 text-teal-700 dark:text-teal-200 text-[9.5px] font-semibold whitespace-nowrap">
                下游
              </span>
            )}
            {formulaPill && traceRole === 'none' && (
              <span
                className="px-1.5 py-0.5 rounded bg-surface-subtle text-ink-500 font-mono text-[9.5px] whitespace-nowrap"
                title={archNode.formula_ref ?? undefined}
              >
                fx
              </span>
            )}
          </div>
        </div>

        {/* Primary Title */}
        <div
          className={`text-[13.5px] leading-[1.38] line-clamp-2 break-words ${
            tier === 'primary'
              ? 'font-semibold text-ink-900'
              : 'font-medium text-ink-800'
          }`}
        >
          <MathText text={archNode.label} />
        </div>

        {/* Single-line core role summary */}
        {oneLineRole && (
          <p className="text-[11.5px] leading-snug text-ink-500 line-clamp-1 break-words">
            <MathText text={oneLineRole} />
          </p>
        )}
      </div>
    </div>
  );
});
