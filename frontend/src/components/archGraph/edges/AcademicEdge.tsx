import { memo } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  type EdgeProps,
} from '@xyflow/react';
import { MathText } from '../../MathText';
import { buildRoundedOrthogonalPath } from '../layout';
import type { AcademicEdgeType } from '../types';

/**
 * Multi-channel AcademicEdge with obstacle-free routing,
 * theme-aware high-contrast styling, and upstream/downstream spotlighting.
 */
export const AcademicEdge = memo(function AcademicEdge({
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
  const traceDirection = data?.traceDirection ?? 'none';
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
    traceDirection === 'upstream'
      ? 'text-sky-700 dark:text-sky-200 border-sky-300 dark:border-sky-500/60'
      : traceDirection === 'downstream'
        ? 'text-teal-700 dark:text-teal-200 border-teal-300 dark:border-teal-500/60'
        : kind === 'skip'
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
              opacity: isDimmed ? 0.12 : 1,
            }}
            title={tooltip}
            className={`rf-edge-label nodrag nopan truncate px-2 py-0.5 rounded-full bg-white/95 dark:bg-slate-900/95 border shadow-sm font-sans text-[10.5px] font-medium leading-tight transition-opacity ${labelColor} ${
              isEmphasized ? 'ring-2 ring-indigo-400/45 shadow-md' : ''
            }`}
          >
            <MathText text={label} />
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});
