import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { readMigratedStorageItem } from '../lib/settings';

const PDF_COLLAPSED_STORAGE_KEY = 'paperprism_pdf_collapsed';
const LEGACY_PDF_COLLAPSED_STORAGE_KEY = 'paperlens_pdf_collapsed';
const SUMMARY_COLLAPSED_STORAGE_KEY = 'paperprism_summary_collapsed';
const LEGACY_SUMMARY_COLLAPSED_STORAGE_KEY = 'paperlens_summary_collapsed';
const TERM_DRAWER_OPEN_STORAGE_KEY = 'paperprism_term_drawer_open';
const INNOVATION_COLLAPSED_STORAGE_KEY = 'paperprism_innovation_collapsed';

const LAYOUT_STORAGE_KEY = 'paperprism_pane_layout_v1';
const LEGACY_LAYOUT_STORAGE_KEY = 'paperlens_pane_layout_v1';
export const DEFAULT_PDF_WIDTH_PCT = 46;
export const DEFAULT_DRAWER_WIDTH_PX = 310;
export const DEFAULT_GRAPH_RATIO = 64;
export const DEFAULT_PDF_COLLAPSED = false;
export const DEFAULT_SUMMARY_COLLAPSED = true;
export const DEFAULT_TERM_DRAWER_OPEN = false;
export const DEFAULT_INNOVATION_COLLAPSED = true;

export const PANE_RESIZE_CLASS = 'pp-pane-resizing';
export const PANE_RESIZE_SPLITTER_ATTR = 'data-resizing-splitter';
export const PANE_RESIZE_END_EVENT = 'paperprism:pane-resize-end';

export type ActiveSplitter = 'pdf' | 'drawer' | 'graph' | null;

export function shouldOverlayTermDrawer(workbenchWidth: number, pdfCollapsed: boolean): boolean {
  if (workbenchWidth <= 0) return false;
  return pdfCollapsed ? workbenchWidth < 900 : workbenchWidth < 1240;
}

export function isPaneResizing(): boolean {
  return (
    typeof document !== 'undefined' &&
    document.documentElement.classList.contains(PANE_RESIZE_CLASS)
  );
}

export function clampPdfWidthPct(rawPct: number, containerWidth: number): number {
  let minPct = 22;
  let maxPct = 68;
  if (containerWidth > 0) {
    const computedMin = Math.max(22, (240 / containerWidth) * 100);
    const computedMax = Math.min(68, ((containerWidth - 280 - 6) / containerWidth) * 100);
    if (computedMax >= computedMin) {
      minPct = computedMin;
      maxPct = computedMax;
    }
  }
  return Number(Math.min(maxPct, Math.max(minPct, rawPct)).toFixed(2));
}

export function clampDrawerWidthPx(rawWidth: number, workbenchWidth: number): number {
  const maxPx =
    workbenchWidth > 0 ? Math.min(520, Math.max(240, workbenchWidth - 360)) : 520;
  return Math.round(Math.min(maxPx, Math.max(240, rawWidth)));
}

export function clampGraphRatioPct(rawRatio: number, containerHeight: number): number {
  let minPct = 35;
  let maxPct = 82;
  if (containerHeight > 0) {
    const computedMin = Math.max(28, (180 / containerHeight) * 100);
    const computedMax = Math.min(84, ((containerHeight - 88) / containerHeight) * 100);
    if (computedMax >= computedMin) {
      minPct = computedMin;
      maxPct = computedMax;
    }
  }
  return Number(Math.min(maxPct, Math.max(minPct, rawRatio)).toFixed(2));
}

function applyLayoutCssVars(
  el: HTMLElement | null,
  pdfWidthPct: number,
  drawerWidthPx: number,
  graphRatio: number
): void {
  if (!el) return;
  el.style.setProperty('--pp-pdf-width', `${pdfWidthPct}%`);
  el.style.setProperty('--pp-drawer-width', `${drawerWidthPx}px`);
  el.style.setProperty('--pp-graph-ratio', `${graphRatio}%`);
}

function setGlobalResizingState(splitter: ActiveSplitter): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (splitter) {
    root.classList.add(PANE_RESIZE_CLASS);
    root.setAttribute(PANE_RESIZE_SPLITTER_ATTR, splitter);
  } else {
    root.classList.remove(PANE_RESIZE_CLASS);
    root.removeAttribute(PANE_RESIZE_SPLITTER_ATTR);
  }
}

function emitPaneResizeEnd(splitter: Exclude<ActiveSplitter, null>): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(PANE_RESIZE_END_EVENT, { detail: { splitter } }));
}

function loadBoolPref(key: string, legacyKey?: string, defaultVal = false): boolean {
  try {
    const raw = legacyKey
      ? readMigratedStorageItem(key, legacyKey)
      : window.localStorage.getItem(key);
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // Ignore storage errors
  }
  return defaultVal;
}

function saveBoolPref(key: string, val: boolean): void {
  try {
    window.localStorage.setItem(key, val ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}

export interface SavedLayoutPrefs {
  pdfWidthPct: number;
  drawerWidth: number;
  graphRatio: number;
}

export function parseLayoutPrefs(raw: string | null): SavedLayoutPrefs {
  const defaults: SavedLayoutPrefs = {
    pdfWidthPct: DEFAULT_PDF_WIDTH_PCT,
    drawerWidth: DEFAULT_DRAWER_WIDTH_PX,
    graphRatio: DEFAULT_GRAPH_RATIO,
  };
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as {
      pdfWidthPct?: number;
      drawerWidth?: number;
      graphRatio?: number;
    };
    const pdfWidthPct =
      typeof parsed.pdfWidthPct === 'number' && Number.isFinite(parsed.pdfWidthPct)
        ? Math.min(68, Math.max(22, parsed.pdfWidthPct))
        : DEFAULT_PDF_WIDTH_PCT;
    const drawerWidth =
      typeof parsed.drawerWidth === 'number' && Number.isFinite(parsed.drawerWidth)
        ? Math.min(520, Math.max(240, parsed.drawerWidth))
        : DEFAULT_DRAWER_WIDTH_PX;
    const graphRatio =
      typeof parsed.graphRatio === 'number' && Number.isFinite(parsed.graphRatio)
        ? Math.min(84, Math.max(28, parsed.graphRatio))
        : DEFAULT_GRAPH_RATIO;
    return { pdfWidthPct, drawerWidth, graphRatio };
  } catch {
    return defaults;
  }
}

function loadLayoutPrefs(): SavedLayoutPrefs {
  try {
    const raw = readMigratedStorageItem(LAYOUT_STORAGE_KEY, LEGACY_LAYOUT_STORAGE_KEY);
    return parseLayoutPrefs(raw);
  } catch {
    return {
      pdfWidthPct: DEFAULT_PDF_WIDTH_PCT,
      drawerWidth: DEFAULT_DRAWER_WIDTH_PX,
      graphRatio: DEFAULT_GRAPH_RATIO,
    };
  }
}

function saveLayoutPrefs(pdfWidthPct: number, drawerWidth: number, graphRatio: number): void {
  try {
    window.localStorage.setItem(
      LAYOUT_STORAGE_KEY,
      JSON.stringify({ pdfWidthPct, drawerWidth, graphRatio })
    );
  } catch {
    // Ignore storage errors
  }
}

export function useWorkbenchLayout() {
  const [pdfCollapsed, setPdfCollapsed] = useState<boolean>(() =>
    loadBoolPref(PDF_COLLAPSED_STORAGE_KEY, LEGACY_PDF_COLLAPSED_STORAGE_KEY, DEFAULT_PDF_COLLAPSED)
  );
  const [summaryCollapsed, setSummaryCollapsed] = useState<boolean>(() =>
    loadBoolPref(
      SUMMARY_COLLAPSED_STORAGE_KEY,
      LEGACY_SUMMARY_COLLAPSED_STORAGE_KEY,
      DEFAULT_SUMMARY_COLLAPSED
    )
  );
  const [termDrawerOpen, setTermDrawerOpenState] = useState<boolean>(() =>
    loadBoolPref(TERM_DRAWER_OPEN_STORAGE_KEY, undefined, DEFAULT_TERM_DRAWER_OPEN)
  );
  const [innovationCollapsed, setInnovationCollapsedState] = useState<boolean>(() =>
    loadBoolPref(INNOVATION_COLLAPSED_STORAGE_KEY, undefined, DEFAULT_INNOVATION_COLLAPSED)
  );

  const initialLayout = useMemo(() => loadLayoutPrefs(), []);
  const [graphRatio, setGraphRatio] = useState<number>(initialLayout.graphRatio);
  const [pdfWidthPct, setPdfWidthPct] = useState<number>(initialLayout.pdfWidthPct);
  const [termDrawerWidth, setTermDrawerWidth] = useState<number>(initialLayout.drawerWidth);
  const [workbenchWidth, setWorkbenchWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440
  );

  const pdfCollapsedRef = useRef(pdfCollapsed);
  pdfCollapsedRef.current = pdfCollapsed;
  const pdfWidthPctRef = useRef(pdfWidthPct);
  pdfWidthPctRef.current = pdfWidthPct;
  const termDrawerWidthRef = useRef(termDrawerWidth);
  termDrawerWidthRef.current = termDrawerWidth;
  const graphRatioRef = useRef(graphRatio);
  graphRatioRef.current = graphRatio;

  const workbenchRef = useRef<HTMLDivElement | null>(null);
  const workbenchObserverRef = useRef<ResizeObserver | null>(null);
  const mainColumnsRef = useRef<HTMLDivElement | null>(null);
  const rightColRef = useRef<HTMLDivElement | null>(null);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);

  const setWorkbenchEl = useCallback((el: HTMLDivElement | null) => {
    if (workbenchObserverRef.current) {
      workbenchObserverRef.current.disconnect();
      workbenchObserverRef.current = null;
    }
    workbenchRef.current = el;
    if (el) {
      applyLayoutCssVars(
        el,
        pdfWidthPctRef.current,
        termDrawerWidthRef.current,
        graphRatioRef.current
      );
      const initialW = Math.round(el.getBoundingClientRect().width);
      if (initialW > 0) {
        setWorkbenchWidth((prev) => (prev === initialW ? prev : initialW));
      }
      if (typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver((entries) => {
          const entry = entries[0];
          if (!entry) return;
          const nextW = Math.round(entry.contentRect.width);
          if (nextW > 0) {
            setWorkbenchWidth((prev) => (prev === nextW ? prev : nextW));
          }
        });
        observer.observe(el);
        workbenchObserverRef.current = observer;
      }
    }
  }, []);

  // Keep CSS custom properties synchronized when React state changes (e.g. double-click reset)
  useEffect(() => {
    if (isPaneResizing()) return;
    applyLayoutCssVars(workbenchRef.current, pdfWidthPct, termDrawerWidth, graphRatio);
  }, [pdfWidthPct, termDrawerWidth, graphRatio]);

  // Persist pdfCollapsed (#8.2)
  useEffect(() => {
    saveBoolPref(PDF_COLLAPSED_STORAGE_KEY, pdfCollapsed);
  }, [pdfCollapsed]);

  // Clean up any active splitter drag listeners & resize observer on unmount
  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      activeDragCleanupRef.current = null;
      workbenchObserverRef.current?.disconnect();
      workbenchObserverRef.current = null;
    };
  }, []);

  const handleChangeSummaryCollapsed = useCallback((next: boolean) => {
    setSummaryCollapsed(next);
    saveBoolPref(SUMMARY_COLLAPSED_STORAGE_KEY, next);
  }, []);

  const setTermDrawerOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback((next) => {
    setTermDrawerOpenState((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      saveBoolPref(TERM_DRAWER_OPEN_STORAGE_KEY, resolved);
      return resolved;
    });
  }, []);

  const setInnovationCollapsed: React.Dispatch<React.SetStateAction<boolean>> = useCallback(
    (next) => {
      setInnovationCollapsedState((prev) => {
        const resolved = typeof next === 'function' ? next(prev) : next;
        saveBoolPref(INNOVATION_COLLAPSED_STORAGE_KEY, resolved);
        return resolved;
      });
    },
    []
  );

  const termDrawerOverlay = useMemo(
    () => shouldOverlayTermDrawer(workbenchWidth, pdfCollapsed),
    [workbenchWidth, pdfCollapsed]
  );

  const resetPdfWidth = useCallback(() => {
    pdfWidthPctRef.current = DEFAULT_PDF_WIDTH_PCT;
    workbenchRef.current?.style.setProperty('--pp-pdf-width', `${DEFAULT_PDF_WIDTH_PCT}%`);
    setPdfWidthPct(DEFAULT_PDF_WIDTH_PCT);
    saveLayoutPrefs(DEFAULT_PDF_WIDTH_PCT, termDrawerWidthRef.current, graphRatioRef.current);
    emitPaneResizeEnd('pdf');
  }, []);

  const resetTermDrawerWidth = useCallback(() => {
    termDrawerWidthRef.current = DEFAULT_DRAWER_WIDTH_PX;
    workbenchRef.current?.style.setProperty('--pp-drawer-width', `${DEFAULT_DRAWER_WIDTH_PX}px`);
    setTermDrawerWidth(DEFAULT_DRAWER_WIDTH_PX);
    saveLayoutPrefs(pdfWidthPctRef.current, DEFAULT_DRAWER_WIDTH_PX, graphRatioRef.current);
    emitPaneResizeEnd('drawer');
  }, []);

  const resetGraphRatio = useCallback(() => {
    graphRatioRef.current = DEFAULT_GRAPH_RATIO;
    workbenchRef.current?.style.setProperty('--pp-graph-ratio', `${DEFAULT_GRAPH_RATIO}%`);
    setGraphRatio(DEFAULT_GRAPH_RATIO);
    saveLayoutPrefs(pdfWidthPctRef.current, termDrawerWidthRef.current, DEFAULT_GRAPH_RATIO);
    emitPaneResizeEnd('graph');
  }, []);

  const handlePdfSplitterMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const container = mainColumnsRef.current;
    const workbenchEl = workbenchRef.current;
    if (!container || !workbenchEl) return;

    activeDragCleanupRef.current?.();

    const startX = e.clientX;
    const totalWidth = Math.max(container.getBoundingClientRect().width, 400);
    const startPct = clampPdfWidthPct(pdfWidthPctRef.current, totalWidth);
    let latestPct = startPct;
    let rafId: number | null = null;

    setGlobalResizingState('pdf');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaPct = ((moveEvent.clientX - startX) / totalWidth) * 100;
      const nextPct = clampPdfWidthPct(startPct + deltaPct, totalWidth);
      if (nextPct === latestPct) return;
      latestPct = nextPct;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          pdfWidthPctRef.current = latestPct;
          workbenchEl.style.setProperty('--pp-pdf-width', `${latestPct}%`);
        });
      }
    };

    const cleanup = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      setGlobalResizingState(null);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('blur', onMouseUp);
      if (activeDragCleanupRef.current === cleanup) {
        activeDragCleanupRef.current = null;
      }
    };

    const onMouseUp = () => {
      cleanup();
      pdfWidthPctRef.current = latestPct;
      workbenchEl.style.setProperty('--pp-pdf-width', `${latestPct}%`);
      setPdfWidthPct(latestPct);
      saveLayoutPrefs(latestPct, termDrawerWidthRef.current, graphRatioRef.current);
      emitPaneResizeEnd('pdf');
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('blur', onMouseUp);
  }, []);

  const handleDrawerSplitterMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const workbenchEl = workbenchRef.current;
    if (!workbenchEl) return;

    activeDragCleanupRef.current?.();

    const startX = e.clientX;
    const workbenchWidth = workbenchEl.getBoundingClientRect().width;
    const startWidth = clampDrawerWidthPx(termDrawerWidthRef.current, workbenchWidth);
    let latestWidth = startWidth;
    let rafId: number | null = null;

    setGlobalResizingState('drawer');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaPx = startX - moveEvent.clientX;
      const nextWidth = clampDrawerWidthPx(startWidth + deltaPx, workbenchWidth);
      if (nextWidth === latestWidth) return;
      latestWidth = nextWidth;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          termDrawerWidthRef.current = latestWidth;
          workbenchEl.style.setProperty('--pp-drawer-width', `${latestWidth}px`);
        });
      }
    };

    const cleanup = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      setGlobalResizingState(null);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('blur', onMouseUp);
      if (activeDragCleanupRef.current === cleanup) {
        activeDragCleanupRef.current = null;
      }
    };

    const onMouseUp = () => {
      cleanup();
      termDrawerWidthRef.current = latestWidth;
      workbenchEl.style.setProperty('--pp-drawer-width', `${latestWidth}px`);
      setTermDrawerWidth(latestWidth);
      saveLayoutPrefs(pdfWidthPctRef.current, latestWidth, graphRatioRef.current);
      emitPaneResizeEnd('drawer');
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('blur', onMouseUp);
  }, []);

  const handleResizeMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const container = rightColRef.current;
    const workbenchEl = workbenchRef.current;
    if (!container || !workbenchEl) return;

    activeDragCleanupRef.current?.();

    const startY = e.clientY;
    const rect = container.getBoundingClientRect();
    const totalHeight = Math.max(rect.height, 300);
    const startRatio = clampGraphRatioPct(graphRatioRef.current, totalHeight);
    let latestRatio = startRatio;
    let rafId: number | null = null;

    setGlobalResizingState('graph');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'row-resize';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaPct = ((moveEvent.clientY - startY) / totalHeight) * 100;
      const nextRatio = clampGraphRatioPct(startRatio + deltaPct, totalHeight);
      if (nextRatio === latestRatio) return;
      latestRatio = nextRatio;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          graphRatioRef.current = latestRatio;
          workbenchEl.style.setProperty('--pp-graph-ratio', `${latestRatio}%`);
        });
      }
    };

    const cleanup = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      setGlobalResizingState(null);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('blur', onMouseUp);
      if (activeDragCleanupRef.current === cleanup) {
        activeDragCleanupRef.current = null;
      }
    };

    const onMouseUp = () => {
      cleanup();
      graphRatioRef.current = latestRatio;
      workbenchEl.style.setProperty('--pp-graph-ratio', `${latestRatio}%`);
      setGraphRatio(latestRatio);
      saveLayoutPrefs(pdfWidthPctRef.current, termDrawerWidthRef.current, latestRatio);
      emitPaneResizeEnd('graph');
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('blur', onMouseUp);
  }, []);

  return {
    pdfCollapsed,
    setPdfCollapsed,
    pdfCollapsedRef,
    summaryCollapsed,
    handleChangeSummaryCollapsed,
    termDrawerOpen,
    setTermDrawerOpen,
    termDrawerOverlay,
    innovationCollapsed,
    setInnovationCollapsed,
    graphRatio,
    pdfWidthPct,
    termDrawerWidth,
    setWorkbenchEl,
    mainColumnsRef,
    rightColRef,
    handlePdfSplitterMouseDown,
    handleDrawerSplitterMouseDown,
    handleResizeMouseDown,
    resetPdfWidth,
    resetTermDrawerWidth,
    resetGraphRatio,
  };
}
