import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { readMigratedStorageItem } from '../lib/settings';

const PDF_COLLAPSED_STORAGE_KEY = 'paperprism_pdf_collapsed';
const LEGACY_PDF_COLLAPSED_STORAGE_KEY = 'paperlens_pdf_collapsed';
const SUMMARY_COLLAPSED_STORAGE_KEY = 'paperprism_summary_collapsed';
const LEGACY_SUMMARY_COLLAPSED_STORAGE_KEY = 'paperlens_summary_collapsed';

const LAYOUT_STORAGE_KEY = 'paperprism_pane_layout_v1';
const LEGACY_LAYOUT_STORAGE_KEY = 'paperlens_pane_layout_v1';
const DEFAULT_PDF_WIDTH_PCT = 43;
const DEFAULT_DRAWER_WIDTH_PX = 310;
const DEFAULT_GRAPH_RATIO = 64;

export type ActiveSplitter = 'pdf' | 'drawer' | 'graph' | null;

function loadBoolPref(key: string, legacyKey: string, defaultVal = false): boolean {
  try {
    const raw = readMigratedStorageItem(key, legacyKey);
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

function loadLayoutPrefs(): { pdfWidthPct: number; drawerWidth: number } {
  try {
    const raw = readMigratedStorageItem(LAYOUT_STORAGE_KEY, LEGACY_LAYOUT_STORAGE_KEY);
    if (!raw) {
      return { pdfWidthPct: DEFAULT_PDF_WIDTH_PCT, drawerWidth: DEFAULT_DRAWER_WIDTH_PX };
    }
    const parsed = JSON.parse(raw) as { pdfWidthPct?: number; drawerWidth?: number };
    const pdfWidthPct =
      typeof parsed.pdfWidthPct === 'number'
        ? Math.min(68, Math.max(22, parsed.pdfWidthPct))
        : DEFAULT_PDF_WIDTH_PCT;
    const drawerWidth =
      typeof parsed.drawerWidth === 'number'
        ? Math.min(520, Math.max(240, parsed.drawerWidth))
        : DEFAULT_DRAWER_WIDTH_PX;
    return { pdfWidthPct, drawerWidth };
  } catch {
    return { pdfWidthPct: DEFAULT_PDF_WIDTH_PCT, drawerWidth: DEFAULT_DRAWER_WIDTH_PX };
  }
}

function saveLayoutPrefs(pdfWidthPct: number, drawerWidth: number): void {
  try {
    window.localStorage.setItem(
      LAYOUT_STORAGE_KEY,
      JSON.stringify({ pdfWidthPct, drawerWidth })
    );
  } catch {
    // Ignore storage errors
  }
}

export function useWorkbenchLayout() {
  const [pdfCollapsed, setPdfCollapsed] = useState<boolean>(() =>
    loadBoolPref(PDF_COLLAPSED_STORAGE_KEY, LEGACY_PDF_COLLAPSED_STORAGE_KEY, false)
  );
  const [summaryCollapsed, setSummaryCollapsed] = useState<boolean>(() =>
    loadBoolPref(SUMMARY_COLLAPSED_STORAGE_KEY, LEGACY_SUMMARY_COLLAPSED_STORAGE_KEY, false)
  );
  const [termDrawerOpen, setTermDrawerOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : true
  );
  const [innovationCollapsed, setInnovationCollapsed] = useState(false);
  const [graphRatio, setGraphRatio] = useState(DEFAULT_GRAPH_RATIO);

  const initialLayout = useMemo(() => loadLayoutPrefs(), []);
  const [pdfWidthPct, setPdfWidthPct] = useState<number>(initialLayout.pdfWidthPct);
  const [termDrawerWidth, setTermDrawerWidth] = useState<number>(initialLayout.drawerWidth);
  const [activeSplitter, setActiveSplitter] = useState<ActiveSplitter>(null);

  const pdfCollapsedRef = useRef(pdfCollapsed);
  pdfCollapsedRef.current = pdfCollapsed;
  const pdfWidthPctRef = useRef(pdfWidthPct);
  pdfWidthPctRef.current = pdfWidthPct;
  const termDrawerWidthRef = useRef(termDrawerWidth);
  termDrawerWidthRef.current = termDrawerWidth;
  const graphRatioRef = useRef(graphRatio);
  graphRatioRef.current = graphRatio;

  const mainColumnsRef = useRef<HTMLDivElement | null>(null);
  const rightColRef = useRef<HTMLDivElement | null>(null);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);

  // Persist pdfCollapsed (#8.2)
  useEffect(() => {
    saveBoolPref(PDF_COLLAPSED_STORAGE_KEY, pdfCollapsed);
  }, [pdfCollapsed]);

  // Clean up any active splitter drag listeners on unmount
  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      activeDragCleanupRef.current = null;
    };
  }, []);

  const handleChangeSummaryCollapsed = useCallback((next: boolean) => {
    setSummaryCollapsed(next);
    saveBoolPref(SUMMARY_COLLAPSED_STORAGE_KEY, next);
  }, []);

  const resetPdfWidth = useCallback(() => {
    setPdfWidthPct(DEFAULT_PDF_WIDTH_PCT);
    saveLayoutPrefs(DEFAULT_PDF_WIDTH_PCT, termDrawerWidthRef.current);
  }, []);

  const resetTermDrawerWidth = useCallback(() => {
    setTermDrawerWidth(DEFAULT_DRAWER_WIDTH_PX);
    saveLayoutPrefs(pdfWidthPctRef.current, DEFAULT_DRAWER_WIDTH_PX);
  }, []);

  const resetGraphRatio = useCallback(() => {
    setGraphRatio(DEFAULT_GRAPH_RATIO);
  }, []);

  const handlePdfSplitterMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const container = mainColumnsRef.current;
    if (!container) return;

    activeDragCleanupRef.current?.();

    const startX = e.clientX;
    const startPct = pdfWidthPctRef.current;
    const totalWidth = Math.max(container.getBoundingClientRect().width, 400);
    let latestPct = startPct;
    let rafId: number | null = null;

    setActiveSplitter('pdf');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaPct = ((moveEvent.clientX - startX) / totalWidth) * 100;
      latestPct = Number(Math.min(68, Math.max(22, startPct + deltaPct)).toFixed(2));
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          setPdfWidthPct(latestPct);
        });
      }
    };

    const cleanup = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      if (activeDragCleanupRef.current === cleanup) {
        activeDragCleanupRef.current = null;
      }
    };

    const onMouseUp = () => {
      cleanup();
      setPdfWidthPct(latestPct);
      saveLayoutPrefs(latestPct, termDrawerWidthRef.current);
      setActiveSplitter(null);
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }, []);

  const handleDrawerSplitterMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    activeDragCleanupRef.current?.();

    const startX = e.clientX;
    const startWidth = termDrawerWidthRef.current;
    let latestWidth = startWidth;
    let rafId: number | null = null;

    setActiveSplitter('drawer');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaPx = startX - moveEvent.clientX;
      latestWidth = Math.round(Math.min(520, Math.max(240, startWidth + deltaPx)));
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          setTermDrawerWidth(latestWidth);
        });
      }
    };

    const cleanup = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      if (activeDragCleanupRef.current === cleanup) {
        activeDragCleanupRef.current = null;
      }
    };

    const onMouseUp = () => {
      cleanup();
      setTermDrawerWidth(latestWidth);
      saveLayoutPrefs(pdfWidthPctRef.current, latestWidth);
      setActiveSplitter(null);
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }, []);

  const handleResizeMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const container = rightColRef.current;
    if (!container) return;

    activeDragCleanupRef.current?.();

    const startY = e.clientY;
    const startRatio = graphRatioRef.current;
    const rect = container.getBoundingClientRect();
    const totalHeight = Math.max(rect.height, 300);
    let latestRatio = startRatio;
    let rafId: number | null = null;

    setActiveSplitter('graph');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'row-resize';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaPct = ((moveEvent.clientY - startY) / totalHeight) * 100;
      latestRatio = Math.min(82, Math.max(35, startRatio + deltaPct));
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          setGraphRatio(latestRatio);
        });
      }
    };

    const cleanup = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      if (activeDragCleanupRef.current === cleanup) {
        activeDragCleanupRef.current = null;
      }
    };

    const onMouseUp = () => {
      cleanup();
      setGraphRatio(latestRatio);
      setActiveSplitter(null);
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }, []);

  return {
    pdfCollapsed,
    setPdfCollapsed,
    pdfCollapsedRef,
    summaryCollapsed,
    handleChangeSummaryCollapsed,
    termDrawerOpen,
    setTermDrawerOpen,
    innovationCollapsed,
    setInnovationCollapsed,
    graphRatio,
    pdfWidthPct,
    termDrawerWidth,
    activeSplitter,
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
