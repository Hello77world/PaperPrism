import { memo, useEffect, useRef } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Focus, PlusCircle, Sparkles } from 'lucide-react';
import { MathText } from '../../MathText';
import { ZONE_PALETTES } from '../styles';
import type { MacroSummaryNodeType } from '../types';

/**
 * Refined Macro Stage Summary Card:
 * - Calm hierarchy: stage title + single-sentence role + minimal sub-module chips.
 * - Clean breathing room & subtle dimming when outside an active trace.
 */
export const MacroSummaryCard = memo(function MacroSummaryCard({
  data,
}: NodeProps<MacroSummaryNodeType>) {
  const {
    group,
    direction,
    compact,
    isDimmed,
    traceRole,
    enableDrilldown,
    domainProfile,
    onExpandGroup,
    onDrilldownGroup,
  } = data;
  const clickTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
      }
    };
  }, []);

  const palette = ZONE_PALETTES[group.paletteIndex % ZONE_PALETTES.length];
  const visibleModules = group.nodes.slice(0, 3);
  const extraModules = group.nodes.length - visibleModules.length;

  const traceRingClass =
    traceRole === 'upstream'
      ? 'border-sky-400 dark:border-sky-400/80 ring-2 ring-sky-400/25 shadow-md'
      : traceRole === 'downstream'
        ? 'border-teal-400 dark:border-teal-400/80 ring-2 ring-teal-400/25 shadow-md'
        : 'border-paper-300/85 dark:border-slate-700/90 hover:border-indigo-400 dark:hover:border-indigo-400 shadow-sm hover:shadow-md';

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
      className={`w-[282px] rounded-2xl bg-white dark:bg-slate-900 border transition-all duration-200 cursor-pointer overflow-hidden group ${traceRingClass} ${
        isDimmed ? 'opacity-25 saturate-50' : 'opacity-100'
      }`}
    >
      <Handle
        id="target-main"
        type="target"
        position={direction === 'LR' ? Position.Left : Position.Top}
        className="!w-2 !h-2 !bg-indigo-400 dark:!bg-indigo-400 !border-white dark:!border-slate-900"
      />
      <Handle
        id="source-main"
        type="source"
        position={direction === 'LR' ? Position.Right : Position.Bottom}
        className="!w-2 !h-2 !bg-indigo-400 dark:!bg-indigo-400 !border-white dark:!border-slate-900"
      />
      <Handle id="source-top" type="source" position={Position.Top} className="!w-1.5 !h-1.5 !opacity-0" />
      <Handle id="target-top" type="target" position={Position.Top} className="!w-1.5 !h-1.5 !opacity-0" />
      <Handle id="source-bottom" type="source" position={Position.Bottom} className="!w-1.5 !h-1.5 !opacity-0" />
      <Handle id="target-bottom" type="target" position={Position.Bottom} className="!w-1.5 !h-1.5 !opacity-0" />

      <div className={`h-1 w-full ${palette.accentBarClass}`} />

      <div className={compact ? 'p-3.5 space-y-2' : 'p-4 space-y-2.5'}>
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center flex-wrap gap-1.5">
            <span className="px-2 py-0.5 rounded-full bg-paper-100 dark:bg-slate-800 text-[10.5px] font-medium text-ink-600 dark:text-slate-300">
              {group.nodes.length} 个{domainProfile.graph.nodeUnitLabel}
            </span>
            {group.novelCount > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-500/20 text-[10.5px] font-medium text-indigo-700 dark:text-indigo-200">
                <Sparkles className="w-2.5 h-2.5" />
                {domainProfile.isSurvey ? `${group.novelCount} 前沿` : `${group.novelCount} 创新`}
              </span>
            )}
          </div>
          {traceRole === 'upstream' && (
            <span className="px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-500/20 text-sky-700 dark:text-sky-200 text-[9.5px] font-semibold">
              上游
            </span>
          )}
          {traceRole === 'downstream' && (
            <span className="px-1.5 py-0.5 rounded bg-teal-50 dark:bg-teal-500/20 text-teal-700 dark:text-teal-200 text-[9.5px] font-semibold">
              下游
            </span>
          )}
        </div>

        <h3 className="text-[14.5px] font-semibold text-ink-900 dark:text-slate-100 leading-snug tracking-tight group-hover:text-indigo-600 dark:group-hover:text-indigo-300 transition-colors">
          {group.label}
        </h3>

        <p className="text-xs text-ink-500 dark:text-slate-400 leading-relaxed line-clamp-2 break-words">
          <MathText text={group.summaryText} />
        </p>

        <div className="flex items-center flex-wrap gap-1 pt-0.5">
          {visibleModules.map((m) => (
            <span
              key={m.id}
              className="px-1.5 py-0.5 rounded-md bg-paper-50 dark:bg-slate-800/90 border border-paper-200/80 dark:border-slate-700 text-[10px] text-ink-600 dark:text-slate-300 max-w-[126px] truncate"
              title={m.label}
            >
              {m.label}
            </span>
          ))}
          {extraModules > 0 && (
            <span className="text-[10px] text-ink-400 dark:text-slate-500 px-1">
              +{extraModules}
            </span>
          )}
        </div>

        <div className="pt-2 border-t border-paper-100 dark:border-slate-800 flex items-center justify-between gap-2 text-[11px] font-medium text-indigo-600 dark:text-indigo-400 group-hover:text-indigo-700 dark:group-hover:text-indigo-300">
          <span>{enableDrilldown ? '单击展开 · 双击钻取' : '点击展开内部流程'}</span>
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
            <PlusCircle className="w-3.5 h-3.5 transition-transform group-hover:scale-110" />
          </div>
        </div>
      </div>
    </div>
  );
});
