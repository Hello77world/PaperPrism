import { memo } from 'react';
import type { NodeProps } from '@xyflow/react';
import { Focus, MinusCircle } from 'lucide-react';
import type { ZoneFlowNodeType } from '../types';

/**
 * Expanded Macro Group Container with generous inner breathing room,
 * subtle top accent bar, and clean stage header controls.
 */
export const ZoneGroupCard = memo(function ZoneGroupCard({ data }: NodeProps<ZoneFlowNodeType>) {
  const compactCollapse = data.enableDrilldown || data.width < 340;
  return (
    <div
      style={{ width: `${data.width}px`, height: `${data.height}px` }}
      className={`rounded-2xl border-[1.5px] border-dashed select-none relative overflow-hidden transition-all duration-200 ${data.tintClass} ${
        data.isDimmed ? 'opacity-40' : 'opacity-100'
      }`}
    >
      <div className={`absolute top-0 inset-x-0 h-[2px] opacity-65 ${data.accentBarClass}`} />

      <div
        onClick={(e) => {
          e.stopPropagation();
          data.onCollapseGroup(data.groupId);
        }}
        title={`点击标题栏收起「${data.label}」为阶段总结`}
        className="absolute top-3 left-3.5 right-3.5 flex items-center justify-between gap-2 min-w-0 cursor-pointer"
      >
        <div
          title={data.label}
          className={`min-w-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-semibold tracking-wide shadow-sm ${data.badgeClass}`}
        >
          <span className="truncate">{data.label}</span>
          <span className="font-mono text-[10px] opacity-70 shrink-0">{data.subCount}</span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {data.enableDrilldown && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                data.onDrilldownGroup(data.groupId);
              }}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50/95 dark:bg-indigo-500/25 hover:bg-indigo-100 dark:hover:bg-indigo-500/35 border border-indigo-200/90 dark:border-indigo-500/40 text-[10.5px] font-medium text-indigo-700 dark:text-indigo-200 shadow-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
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
            title="收起为阶段总结"
          >
            <MinusCircle className="w-3 h-3 shrink-0" />
            <span>{compactCollapse ? '收起' : '收起阶段'}</span>
          </button>
        </div>
      </div>
    </div>
  );
});
