import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  AlertCircle,
  Bookmark,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Crop,
  Crosshair,
  ExternalLink,
  Hand,
  Highlighter,
  KeyRound,
  Languages,
  Loader2,
  Maximize2,
  Moon,
  Pencil,
  PlusCircle,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  StickyNote,
  Sun,
  TextCursorInput,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  ActiveHighlight,
  AnnotationColor,
  AnnotationKind,
  AnnotationRect,
  ErrorDiagnostic,
  ExplainSelectionMode,
  InteractionUsageStats,
  LlmSettings,
  PaperAnnotation,
  PdfBlock,
} from '../types';
import { explainPaperSelection, normalizeErrorDiagnostic } from '../lib/api';
import {
  deoverlapPageAnnotationRects,
  deoverlapVerticalLineRects,
  extractPdfSelection,
  findAllSearchMatchesInTextLayer,
  findQuoteRectsInTextLayer,
  normalizeSearchText,
  type NormalizedRect,
} from '../utils/pdfTextMatch';
import { copyTextReliable } from './ContextMenu';
import { RichMathMarkdown } from './PaperChatPanel';
import { getPdfNightModeButtonMeta } from './pdf/pdfToolbarMeta';
import { isPaneResizing, PANE_RESIZE_END_EVENT } from '../hooks/useWorkbenchLayout';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface ExternalPdfExplainRequest {
  text: string;
  page: number | null;
  mode: ExplainSelectionMode;
  triggerId: number;
}

export interface CreatePdfAnnotationPayload {
  page: number;
  quote: string;
  note: string;
  color: AnnotationColor;
  kind: AnnotationKind;
  rects: AnnotationRect[];
}

interface PdfViewerProps {
  paperId?: string;
  pdfUrl: string;
  blocks: Record<string, PdfBlock>;
  activeHighlight: ActiveHighlight | null;
  onClearHighlight: () => void;
  llmSettings?: LlmSettings;
  externalExplainRequest?: ExternalPdfExplainRequest | null;
  onOpenSettings?: () => void;
  onUsageUpdated?: (usage: InteractionUsageStats) => void;
  annotations?: PaperAnnotation[];
  activeAnnotationId?: string | null;
  onCreateAnnotation?: (payload: CreatePdfAnnotationPayload) => Promise<void> | void;
  onSelectAnnotation?: (annotation: PaperAnnotation) => void;
  onUpdateAnnotation?: (
    id: string,
    patch: { note?: string; color?: AnnotationColor }
  ) => Promise<void> | void;
  onDeleteAnnotation?: (id: string) => Promise<void> | void;
  showNoteIcons?: boolean;
  onToggleNoteIcons?: (show: boolean) => void;
  nightMode?: boolean;
  onToggleNightMode?: (enabled: boolean) => void;
  onAddTerm?: (term: string) => Promise<{ change_summary?: string; addedCount?: number } | void> | void;
  onSnipToChat?: (payload: { dataUrl: string; page: number }) => void;
  initialPage?: number;
  onCurrentPageChange?: (page: number) => void;
}

interface SearchHit {
  page: number;
  indexInPage: number;
}

interface PageZoomAnchor {
  pageNum: number;
  relX: number;
  relY: number;
  screenOffsetX: number;
  screenOffsetY: number;
}

const MAX_CANVAS_SIDE_PX = 3072;
const MAX_CANVAS_PIXELS = 6_000_000;

/**
 * Constrain HiDPI render scale so high-zoom PDF pages never allocate massive
 * GPU textures (e.g., 25MP at 300% zoom) that cause raster/upload stalls in WebView2.
 */
function computeEffectiveRenderDpr(
  viewportWidth: number,
  viewportHeight: number,
  rawDeviceDpr: number
): number {
  const baseDpr = Math.min(Math.max(rawDeviceDpr || 1, 1), 2);
  const safeW = Math.max(viewportWidth, 1);
  const safeH = Math.max(viewportHeight, 1);
  const maxDprBySide = MAX_CANVAS_SIDE_PX / Math.max(safeW, safeH);
  const maxDprByArea = Math.sqrt(MAX_CANVAS_PIXELS / (safeW * safeH));
  return Math.max(0.75, Math.min(baseDpr, maxDprBySide, maxDprByArea));
}

interface QueuedRenderJob {
  pageNumber: number;
  urgent: boolean;
  run: (registerCancel: (fn: () => void) => void) => Promise<void>;
}

/**
 * Serialized, viewport-priority PDF HiDPI render scheduler.
 * Renders currently visible (urgent) pages FIRST with 1-frame yields, then
 * staggers offscreen buffer pages via idle/timeout yields, and immediately cancels
 * any in-flight render when a new GPU wheel-zoom gesture starts.
 */
class PdfRenderQueue {
  private jobs = new Map<number, QueuedRenderJob>();
  private running = false;
  private paused = false;
  private activeJob: QueuedRenderJob | null = null;
  private activeCancel: (() => void) | null = null;
  private getAnchorPage: () => number;

  constructor(getAnchorPage: () => number) {
    this.getAnchorPage = getAnchorPage;
  }

  enqueue(job: QueuedRenderJob) {
    if (this.activeJob?.pageNumber === job.pageNumber && this.activeCancel) {
      const cancel = this.activeCancel;
      this.activeCancel = null;
      this.activeJob = null;
      cancel();
    }
    this.jobs.set(job.pageNumber, job);
    this.kick();
  }

  remove(pageNumber: number) {
    this.jobs.delete(pageNumber);
    if (this.activeJob?.pageNumber === pageNumber && this.activeCancel) {
      const cancel = this.activeCancel;
      this.activeCancel = null;
      this.activeJob = null;
      cancel();
    }
  }

  pauseAndCancelActive() {
    this.paused = true;
    if (this.activeJob) {
      const interrupted = this.activeJob;
      const cancel = this.activeCancel;
      this.activeJob = null;
      this.activeCancel = null;
      if (cancel) cancel();
      // Keep interrupted job pending so if user returns to same zoom it still finishes cleanly
      if (!this.jobs.has(interrupted.pageNumber)) {
        this.jobs.set(interrupted.pageNumber, interrupted);
      }
    }
  }

  resume() {
    this.paused = false;
    this.kick();
  }

  clearAll() {
    this.paused = false;
    this.jobs.clear();
    this.activeJob = null;
    if (this.activeCancel) {
      const cancel = this.activeCancel;
      this.activeCancel = null;
      cancel();
    }
  }

  private kick() {
    if (this.running || this.paused || this.jobs.size === 0) return;
    this.running = true;
    void this.pump();
  }

  private async pump() {
    try {
      while (!this.paused && this.jobs.size > 0) {
        const anchor = this.getAnchorPage();
        let bestJob: QueuedRenderJob | null = null;
        let bestDist = Infinity;

        for (const job of this.jobs.values()) {
          const dist = Math.abs(job.pageNumber - anchor);
          if (
            !bestJob ||
            (job.urgent && !bestJob.urgent) ||
            (job.urgent === bestJob.urgent && dist < bestDist)
          ) {
            bestDist = dist;
            bestJob = job;
          }
        }

        if (!bestJob) break;
        this.jobs.delete(bestJob.pageNumber);
        this.activeJob = bestJob;
        let localCancel: (() => void) | null = null;

        try {
          await bestJob.run((fn) => {
            localCancel = fn;
            if (this.activeJob === bestJob) {
              this.activeCancel = fn;
            }
          });
        } catch {
          // Individual render cancellations/errors handled inside job
        } finally {
          if (this.activeJob === bestJob) {
            this.activeJob = null;
          }
          if (this.activeCancel === localCancel) {
            this.activeCancel = null;
          }
        }

        if (this.paused) break;

        // Visible pages yield 1 animation frame; offscreen buffer pages stagger gently so main thread stays responsive
        const nextHasUrgent = Array.from(this.jobs.values()).some((j) => j.urgent);
        if (nextHasUrgent) {
          await new Promise<void>((resolve) => {
            window.requestAnimationFrame(() => resolve());
          });
        } else if (this.jobs.size > 0) {
          await new Promise<void>((resolve) => {
            window.setTimeout(() => resolve(), 40);
          });
        }
      }
    } finally {
      this.running = false;
      if (!this.paused && this.jobs.size > 0) {
        this.kick();
      }
    }
  }
}

type HighlightTone = 'indigo' | 'mint' | 'sky';

function getHighlightTone(highlightKey?: string): HighlightTone {
  if (!highlightKey) return 'indigo';
  if (highlightKey.startsWith('ablation:')) return 'mint';
  if (highlightKey.startsWith('term:')) return 'sky';
  return 'indigo';
}

const TONE_STYLES: Record<
  HighlightTone,
  {
    stripBg: string;
    stripBorder: string;
    stripText: string;
    stripIcon: string;
    blockFocused: string;
    blockFocusedSubtle: string;
    blockSecondary: string;
    underlineFocused: string;
    underlineSecondary: string;
    lineTintFocused: string;
    lineTintSecondary: string;
  }
> = {
  indigo: {
    stripBg: 'bg-amber-50/90 dark:bg-amber-950/50',
    stripBorder: 'border-amber-200/85 dark:border-amber-500/35',
    stripText: 'text-amber-950 dark:text-amber-200',
    stripIcon: 'text-amber-600 dark:text-amber-400',
    blockFocused: 'bg-amber-300/[0.06] border-b-[2.5px] border-b-amber-400/95',
    blockFocusedSubtle: 'bg-amber-300/[0.05] border border-amber-300/35',
    blockSecondary: 'bg-amber-300/[0.04] border-b-2 border-b-amber-300/75',
    underlineFocused: 'bg-amber-400/95 shadow-[0_1px_2px_rgba(245,158,11,0.35)]',
    underlineSecondary: 'bg-amber-300/70',
    lineTintFocused: 'bg-transparent',
    lineTintSecondary: 'bg-transparent',
  },
  mint: {
    stripBg: 'bg-emerald-50/90 dark:bg-emerald-950/60',
    stripBorder: 'border-emerald-200/80 dark:border-emerald-500/35',
    stripText: 'text-emerald-950 dark:text-emerald-200',
    stripIcon: 'text-emerald-600 dark:text-emerald-400',
    blockFocused: 'bg-amber-300/[0.06] border-b-[2.5px] border-b-amber-400/95',
    blockFocusedSubtle: 'bg-emerald-400/[0.04] border border-emerald-300/35',
    blockSecondary: 'bg-amber-300/[0.04] border-b-2 border-b-amber-300/70',
    underlineFocused: 'bg-amber-400/95 shadow-[0_1px_2px_rgba(245,158,11,0.35)]',
    underlineSecondary: 'bg-amber-300/70',
    lineTintFocused: 'bg-transparent',
    lineTintSecondary: 'bg-transparent',
  },
  sky: {
    stripBg: 'bg-sky-50/90 dark:bg-sky-950/60',
    stripBorder: 'border-sky-200/80 dark:border-sky-500/35',
    stripText: 'text-sky-950 dark:text-sky-200',
    stripIcon: 'text-sky-600 dark:text-sky-400',
    blockFocused: 'bg-amber-300/[0.06] border-b-[2.5px] border-b-amber-400/95',
    blockFocusedSubtle: 'bg-sky-400/[0.04] border border-sky-300/35',
    blockSecondary: 'bg-amber-300/[0.04] border-b-2 border-b-amber-300/70',
    underlineFocused: 'bg-amber-400/95 shadow-[0_1px_2px_rgba(245,158,11,0.35)]',
    underlineSecondary: 'bg-amber-300/70',
    lineTintFocused: 'bg-transparent',
    lineTintSecondary: 'bg-transparent',
  },
};

const ANNOTATION_COLORS: Array<{
  id: AnnotationColor;
  label: string;
  swatch: string;
  rectIdle: string;
  rectActive: string;
  fillIdle: string;
  fillActive: string;
  badge: string;
  badgeActive: string;
}> = [
  {
    id: 'yellow',
    label: '黄色',
    swatch: 'bg-yellow-300 border-amber-400',
    rectIdle: 'bg-yellow-300/25',
    rectActive: 'bg-yellow-300/40',
    fillIdle: 'rgba(253, 224, 71, 0.28)',
    fillActive: 'rgba(253, 224, 71, 0.42)',
    badge:
      'bg-amber-100/95 text-amber-800 border-amber-300/90 hover:bg-amber-200 dark:bg-amber-500/25 dark:text-amber-200 dark:border-amber-400/50',
    badgeActive: 'bg-amber-500 text-white border-amber-600 ring-2 ring-amber-300/80',
  },
  {
    id: 'green',
    label: '绿色',
    swatch: 'bg-emerald-300 border-emerald-500',
    rectIdle: 'bg-emerald-300/25',
    rectActive: 'bg-emerald-300/40',
    fillIdle: 'rgba(110, 231, 183, 0.26)',
    fillActive: 'rgba(110, 231, 183, 0.40)',
    badge:
      'bg-emerald-100/95 text-emerald-800 border-emerald-300/90 hover:bg-emerald-200 dark:bg-emerald-500/25 dark:text-emerald-200 dark:border-emerald-400/50',
    badgeActive: 'bg-emerald-600 text-white border-emerald-700 ring-2 ring-emerald-300/80',
  },
  {
    id: 'blue',
    label: '蓝色',
    swatch: 'bg-sky-300 border-sky-500',
    rectIdle: 'bg-sky-300/25',
    rectActive: 'bg-sky-300/40',
    fillIdle: 'rgba(125, 211, 252, 0.26)',
    fillActive: 'rgba(125, 211, 252, 0.40)',
    badge:
      'bg-sky-100/95 text-sky-800 border-sky-300/90 hover:bg-sky-200 dark:bg-sky-500/25 dark:text-sky-200 dark:border-sky-400/50',
    badgeActive: 'bg-sky-600 text-white border-sky-700 ring-2 ring-sky-300/80',
  },
  {
    id: 'pink',
    label: '粉色',
    swatch: 'bg-rose-300 border-rose-500',
    rectIdle: 'bg-rose-300/25',
    rectActive: 'bg-rose-300/40',
    fillIdle: 'rgba(253, 164, 175, 0.26)',
    fillActive: 'rgba(253, 164, 175, 0.40)',
    badge:
      'bg-rose-100/95 text-rose-800 border-rose-300/90 hover:bg-rose-200 dark:bg-rose-500/25 dark:text-rose-200 dark:border-rose-400/50',
    badgeActive: 'bg-rose-600 text-white border-rose-700 ring-2 ring-rose-300/80',
  },
];

const ANNOTATION_STYLE_MAP: Record<AnnotationColor, (typeof ANNOTATION_COLORS)[number]> = {
  yellow: ANNOTATION_COLORS[0],
  green: ANNOTATION_COLORS[1],
  blue: ANNOTATION_COLORS[2],
  pink: ANNOTATION_COLORS[3],
};

const EMPTY_HIGHLIGHTS: PdfBlock[] = [];
const EMPTY_ANNOTATIONS: PaperAnnotation[] = [];
const COMPLETE_SENTENCE_END_RE = /[。！？.!?…][”’"'）)\]】》」』]*$/;

function isLegacySingleLineFragment(block: PdfBlock): boolean {
  if (block.type !== 'text') return false;
  if (block.line_bboxes && block.line_bboxes.length > 1) return false;
  const h = block.bbox[3] - block.bbox[1];
  return h > 0 && h < 0.036 && block.text.trim().length >= 8;
}

function shouldExpandLegacyQuote(
  block: PdfBlock | null,
  quote: string,
  highlightTone: HighlightTone
): boolean {
  // Never expand single glossary terms/symbols (sky tone)
  if (highlightTone === 'sky') return false;
  const trimmed = quote.trim();
  if (trimmed.length < 10) return false;
  if (block && isLegacySingleLineFragment(block)) {
    const blockCompact = normalizeSearchText(block.text).replace(/\s+/g, '');
    const quoteCompact = normalizeSearchText(trimmed).replace(/\s+/g, '');
    // Legacy block whose text was cut mid-sentence, or quote copied directly from a 1-line legacy block
    const blockIncomplete = !COMPLETE_SENTENCE_END_RE.test(block.text.trim());
    const quoteMatchesBlock =
      quoteCompact.length >= 8 &&
      (blockCompact.startsWith(quoteCompact.slice(0, 14)) || quoteCompact.startsWith(blockCompact.slice(0, 14)));
    if (blockIncomplete || quoteMatchesBlock) {
      return true;
    }
  }
  return false;
}

function getBlockLineRects(block: PdfBlock): NormalizedRect[] {
  if (!block.line_bboxes || block.line_bboxes.length === 0) return [];
  const out: NormalizedRect[] = [];
  for (const lb of block.line_bboxes) {
    if (!Array.isArray(lb) || lb.length !== 4) continue;
    const x0 = Math.max(0, Math.min(1, Number(lb[0])));
    const y0 = Math.max(0, Math.min(1, Number(lb[1])));
    const x1 = Math.max(0, Math.min(1, Number(lb[2])));
    const y1 = Math.max(0, Math.min(1, Number(lb[3])));
    const width = Math.max(x1 - x0, 0.01);
    const height = Math.max(y1 - y0, 0.006);
    out.push({ left: x0, top: y0, width, height });
  }
  return deoverlapVerticalLineRects(out);
}

interface SnipDraftBox {
  page: number;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

interface PdfPageCanvasProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  shouldRender: boolean;
  isVisiblePage: boolean;
  containerWidth: number;
  zoom: number;
  fitWidth: boolean;
  defaultAspectRatio: number;
  panMode: boolean;
  snipMode: boolean;
  snipBox: { x: number; y: number; width: number; height: number } | null;
  renderQueue: PdfRenderQueue;
  textContentCache: Map<number, Awaited<ReturnType<pdfjsLib.PDFPageProxy['getTextContent']>>>;
  pageHighlights: PdfBlock[];
  focusedBlockId: string | null;
  highlightTargetPage: number | null;
  highlightTone: HighlightTone;
  highlightLabel?: string;
  highlightQuote?: string;
  pageAnnotations: PaperAnnotation[];
  activeAnnotationId: string | null;
  showNoteIcons: boolean;
  nightMode: boolean;
  onOpenAnnotationPopover: (
    annotation: PaperAnnotation,
    anchorPoint: { clientX: number; clientY: number }
  ) => void;
  searchQuery: string;
  activeSearchHitIndexInPage: number | null;
  onClearHighlight: () => void;
  registerHighlightEl: (blockId: string, el: HTMLDivElement | null) => void;
  registerAnnotationEl: (annotationId: string, el: HTMLDivElement | null) => void;
  registerPageEl: (pageNumber: number, el: HTMLDivElement | null) => void;
}

const PdfPageCanvas = memo(function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  shouldRender,
  isVisiblePage,
  containerWidth,
  zoom,
  fitWidth,
  defaultAspectRatio,
  panMode,
  snipMode,
  snipBox,
  renderQueue,
  textContentCache,
  pageHighlights,
  focusedBlockId,
  highlightTargetPage,
  highlightTone,
  highlightLabel,
  highlightQuote,
  pageAnnotations,
  activeAnnotationId,
  showNoteIcons,
  nightMode,
  onOpenAnnotationPopover,
  searchQuery,
  activeSearchHitIndexInPage,
  onClearHighlight,
  registerHighlightEl,
  registerAnnotationEl,
  registerPageEl,
}: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);

  const [baseDims, setBaseDims] = useState<{ width: number; height: number } | null>(null);
  const [textLayerZoom, setTextLayerZoom] = useState(zoom);
  const textLayerZoomRef = useRef(zoom);
  textLayerZoomRef.current = textLayerZoom;
  const textLayerScaleRef = useRef<number>(0);
  const panModeRef = useRef(panMode);
  panModeRef.current = panMode;
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;
  const highlightQuoteRef = useRef(highlightQuote);
  highlightQuoteRef.current = highlightQuote;
  const isVisiblePageRef = useRef(isVisiblePage);
  isVisiblePageRef.current = isVisiblePage;
  const [hasPainted, setHasPainted] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [textLayerVersion, setTextLayerVersion] = useState(0);
  const [phraseRects, setPhraseRects] = useState<NormalizedRect[]>([]);
  const [searchMatchRects, setSearchMatchRects] = useState<NormalizedRect[][]>([]);

  const toneStyle = TONE_STYLES[highlightTone];

  const displaySize = useMemo(() => {
    const availableWidth = Math.max(containerWidth - 32, 260);
    if (baseDims) {
      const targetScale = fitWidth
        ? (availableWidth / baseDims.width) * zoom
        : 1.15 * zoom;
      const clampedScale = Math.min(Math.max(targetScale, 0.4), 3.6);
      return {
        width: Math.round(baseDims.width * clampedScale),
        height: Math.round(baseDims.height * clampedScale),
      };
    }
    const w = Math.min(Math.max(availableWidth * (fitWidth ? zoom : 0.9 * zoom), 240), 2200);
    return {
      width: Math.round(w),
      height: Math.round(w * defaultAspectRatio),
    };
  }, [baseDims, containerWidth, zoom, fitWidth, defaultAspectRatio]);

  // Queue double-buffered HiDPI offscreen render in viewport-priority serial order
  useEffect(() => {
    if (!shouldRender) {
      renderQueue.remove(pageNumber);
      if (textLayerRef.current) {
        textLayerRef.current.innerHTML = '';
      }
      setHasPainted(false);
      setRenderError(null);
      setPhraseRects([]);
      setSearchMatchRects([]);
      return;
    }

    let unmounted = false;
    setRenderError(null);

    renderQueue.enqueue({
      pageNumber,
      urgent: isVisiblePageRef.current,
      run: async (registerCancel) => {
        if (unmounted) return;
        let cancelled = false;
        let renderTask: pdfjsLib.RenderTask | null = null;
        let textLayerInstance: pdfjsLib.TextLayer | null = null;

        registerCancel(() => {
          cancelled = true;
          if (renderTask) {
            try {
              renderTask.cancel();
            } catch {
              // Ignore cancel error
            }
          }
          if (textLayerInstance) {
            try {
              textLayerInstance.cancel();
            } catch {
              // Ignore cancel error
            }
          }
        });

        try {
          const page = await pdfDoc.getPage(pageNumber);
          if (cancelled || unmounted) return;

          const baseViewport = page.getViewport({ scale: 1 });
          setBaseDims((prev) =>
            prev &&
            Math.abs(prev.width - baseViewport.width) < 0.5 &&
            Math.abs(prev.height - baseViewport.height) < 0.5
              ? prev
              : { width: baseViewport.width, height: baseViewport.height }
          );

          const availableWidth = Math.max(containerWidth - 32, 260);
          const targetScale = fitWidth
            ? (availableWidth / baseViewport.width) * zoom
            : 1.15 * zoom;

          const clampedScale = Math.min(Math.max(targetScale, 0.4), 3.6);
          const viewport = page.getViewport({ scale: clampedScale });

          const dpr = computeEffectiveRenderDpr(
            viewport.width,
            viewport.height,
            window.devicePixelRatio || 1
          );
          const offscreen = document.createElement('canvas');
          offscreen.width = Math.max(1, Math.floor(viewport.width * dpr));
          offscreen.height = Math.max(1, Math.floor(viewport.height * dpr));
          const offCtx = offscreen.getContext('2d');
          if (!offCtx) {
            throw new Error('无法获取 Canvas 2D 渲染上下文');
          }

          renderTask = page.render({
            canvasContext: offCtx,
            viewport,
            transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
          });
          await renderTask.promise;
          if (cancelled || unmounted) {
            offscreen.width = 0;
            offscreen.height = 0;
            return;
          }

          const visibleCanvas = canvasRef.current;
          if (visibleCanvas) {
            visibleCanvas.width = offscreen.width;
            visibleCanvas.height = offscreen.height;
            const vCtx = visibleCanvas.getContext('2d');
            if (vCtx) {
              vCtx.setTransform(1, 0, 0, 1, 0, 0);
              vCtx.drawImage(offscreen, 0, 0);
            }
            setHasPainted(true);
            setRenderError(null);
          }
          // Release offscreen backing texture immediately to avoid GPU memory spikes
          offscreen.width = 0;
          offscreen.height = 0;

          const textContainer = textLayerRef.current;
          const needsImmediateTextLayer =
            Boolean(textContainer) &&
            (textContainer!.childElementCount === 0 ||
              !panModeRef.current ||
              Boolean(searchQueryRef.current.trim()) ||
              Boolean(highlightQuoteRef.current?.trim()));

          if (textContainer && needsImmediateTextLayer) {
            // Yield 1 animation frame so the crisp canvas paints to screen before DOM TextLayer rebuild
            await new Promise<void>((resolve) => {
              window.requestAnimationFrame(() => resolve());
            });
            if (cancelled || unmounted) return;
            try {
              textContainer.innerHTML = '';
              textContainer.style.setProperty('--scale-factor', String(viewport.scale));
              let textContent = textContentCache.get(pageNumber);
              if (!textContent) {
                textContent = await page.getTextContent();
                if (cancelled || unmounted) return;
                textContentCache.set(pageNumber, textContent);
              }

              textLayerInstance = new pdfjsLib.TextLayer({
                textContentSource: textContent,
                container: textContainer,
                viewport,
              });
              await textLayerInstance.render();
              if (!cancelled && !unmounted) {
                textLayerScaleRef.current = clampedScale;
                setTextLayerZoom(zoom);
                setTextLayerVersion((v) => v + 1);
              }
            } catch (textErr) {
              if (
                !cancelled &&
                !unmounted &&
                !(
                  textErr &&
                  typeof textErr === 'object' &&
                  'name' in textErr &&
                  ((textErr as { name: string }).name === 'RenderingCancelledException' ||
                    (textErr as { name: string }).name === 'AbortException')
                )
              ) {
                console.warn(`[PdfViewer] TextLayer render failed on page ${pageNumber}:`, textErr);
              }
            }
          }
        } catch (err) {
          if (
            cancelled ||
            unmounted ||
            (err &&
              typeof err === 'object' &&
              'name' in err &&
              ((err as { name: string }).name === 'RenderingCancelledException' ||
                (err as { name: string }).name === 'AbortException'))
          ) {
            return;
          }
          console.error(`[PdfViewer] Failed to render page ${pageNumber}:`, err);
          if (!unmounted) {
            setRenderError(err instanceof Error ? err.message : 'PDF 页面渲染失败');
          }
        }
      },
    });

    return () => {
      unmounted = true;
      renderQueue.remove(pageNumber);
    };
  }, [pdfDoc, pageNumber, shouldRender, containerWidth, zoom, fitWidth, renderQueue, retryNonce, textContentCache]);

  // Synchronize TextLayer to exact current zoom whenever user switches to select mode or searches/highlights
  useEffect(() => {
    if (!shouldRender || !hasPainted) return;
    const needsExactTextLayer =
      !panMode || Boolean(searchQuery.trim()) || Boolean(highlightQuote?.trim());
    if (!needsExactTextLayer) return;
    if (Math.abs(textLayerZoomRef.current - zoom) < 0.002 && (textLayerRef.current?.childElementCount ?? 0) > 0) {
      return;
    }

    let cancelled = false;
    let textLayerInstance: pdfjsLib.TextLayer | null = null;
    void (async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const baseViewport = page.getViewport({ scale: 1 });
        const availableWidth = Math.max(containerWidth - 32, 260);
        const targetScale = fitWidth
          ? (availableWidth / baseViewport.width) * zoom
          : 1.15 * zoom;
        const clampedScale = Math.min(Math.max(targetScale, 0.4), 3.6);
        if (Math.abs(textLayerScaleRef.current - clampedScale) < 0.002 && (textLayerRef.current?.childElementCount ?? 0) > 0) {
          setTextLayerZoom(zoom);
          return;
        }
        const viewport = page.getViewport({ scale: clampedScale });
        const textContainer = textLayerRef.current;
        if (!textContainer || cancelled) return;
        let textContent = textContentCache.get(pageNumber);
        if (!textContent) {
          textContent = await page.getTextContent();
          if (cancelled) return;
          textContentCache.set(pageNumber, textContent);
        }
        textContainer.innerHTML = '';
        textContainer.style.setProperty('--scale-factor', String(viewport.scale));
        textLayerInstance = new pdfjsLib.TextLayer({
          textContentSource: textContent,
          container: textContainer,
          viewport,
        });
        await textLayerInstance.render();
        if (!cancelled) {
          textLayerScaleRef.current = clampedScale;
          setTextLayerZoom(zoom);
          setTextLayerVersion((v) => v + 1);
        }
      } catch {
        // Ignore cancellation errors during rapid mode/zoom switches
      }
    })();

    return () => {
      cancelled = true;
      try {
        textLayerInstance?.cancel();
      } catch {
        // Ignore
      }
    };
  }, [shouldRender, hasPainted, panMode, searchQuery, highlightQuote, zoom, fitWidth, containerWidth, pdfDoc, pageNumber, textContentCache]);

  const focusedBlockOnPage = useMemo(
    () => (focusedBlockId ? pageHighlights.find((b) => b.block_id === focusedBlockId) ?? null : null),
    [pageHighlights, focusedBlockId]
  );

  useEffect(() => {
    const el = textLayerRef.current;
    if (!shouldRender || !el) {
      setPhraseRects([]);
      return;
    }

    const isPageOnlyQuoteTarget =
      !focusedBlockOnPage &&
      !focusedBlockId &&
      highlightTargetPage === pageNumber &&
      Boolean(highlightQuote?.trim());

    if (!focusedBlockOnPage && !isPageOnlyQuoteTarget) {
      setPhraseRects([]);
      return;
    }

    const explicitQuote = highlightQuote?.trim() ?? '';
    const isLegacyFrag = focusedBlockOnPage ? isLegacySingleLineFragment(focusedBlockOnPage) : false;
    const effectiveQuote = explicitQuote || (isLegacyFrag ? focusedBlockOnPage?.text.trim() ?? '' : '');
    if (!effectiveQuote) {
      setPhraseRects([]);
      return;
    }

    const expandIncomplete = shouldExpandLegacyQuote(
      focusedBlockOnPage,
      effectiveQuote,
      highlightTone
    );

    const rects = findQuoteRectsInTextLayer(el, effectiveQuote, {
      preferredBbox: focusedBlockOnPage?.bbox,
      expandIncompleteSentence: expandIncomplete,
    });
    setPhraseRects(rects);
  }, [
    shouldRender,
    highlightQuote,
    focusedBlockId,
    focusedBlockOnPage,
    highlightTargetPage,
    pageNumber,
    highlightTone,
    textLayerVersion,
  ]);

  useEffect(() => {
    const el = textLayerRef.current;
    if (!shouldRender || !el || !searchQuery.trim()) {
      setSearchMatchRects([]);
      return;
    }
    setSearchMatchRects(findAllSearchMatchesInTextLayer(el, searchQuery));
  }, [shouldRender, searchQuery, textLayerVersion]);

  const focusedBadgeAnchor = useMemo(() => {
    let rects: NormalizedRect[] = [];
    if (phraseRects.length > 0) {
      rects = phraseRects;
    } else if (focusedBlockOnPage) {
      const lineRects = getBlockLineRects(focusedBlockOnPage);
      if (lineRects.length > 0) {
        rects = lineRects;
      } else {
        const [x0, y0, x1, y1] = focusedBlockOnPage.bbox;
        rects = [
          {
            left: Math.max(0, Math.min(1, x0)),
            top: Math.max(0, Math.min(1, y0)),
            width: Math.max(Math.min(1, x1) - Math.max(0, x0), 0.02),
            height: Math.max(Math.min(1, y1) - Math.max(0, y0), 0.015),
          },
        ];
      }
    }
    if (rects.length === 0) return null;

    let minTop = 1;
    let minLeft = 1;
    let maxRight = 0;
    for (const r of rects) {
      if (r.top < minTop) minTop = r.top;
      if (r.left < minLeft) minLeft = r.left;
      const rr = r.left + r.width;
      if (rr > maxRight) maxRight = rr;
    }

    const centerX = 0.5 * (minLeft + maxRight);
    const side: 'left' | 'right' = maxRight <= 0.54 && centerX < 0.48 ? 'left' : 'right';
    const fullText = focusedBlockOnPage
      ? `${highlightLabel ? `${highlightLabel} · ` : ''}${focusedBlockOnPage.block_id}`
      : highlightLabel || `P.${pageNumber}`;
    const shortText = focusedBlockOnPage
      ? `P.${pageNumber} · ${focusedBlockOnPage.block_id}`
      : `P.${pageNumber}`;

    return {
      topPct: Math.max(1, Math.min(82, minTop * 100)),
      side,
      fullText,
      shortText,
    };
  }, [phraseRects, focusedBlockOnPage, highlightLabel, pageNumber]);

  const outerGutterPx = Math.max(0, (containerWidth - displaySize.width) / 2);
  const useOuterGutterPill = outerGutterPx >= 152;

  const textLayerScaleRatio = textLayerZoom > 0 ? zoom / textLayerZoom : 1;

  return (
    <div
      ref={(el) => registerPageEl(pageNumber, el)}
      data-page-number={pageNumber}
      className={`relative shadow-md rounded-sm shrink-0 ring-1 transition-colors ${
        nightMode
          ? 'bg-[#1b1f27] shadow-black/35 ring-slate-700/85'
          : 'bg-white shadow-ink-900/10 ring-paper-300/80'
      }`}
      style={{ width: `${displaySize.width}px`, height: `${displaySize.height}px` }}
    >
      {shouldRender ? (
        <>
          <canvas
            ref={canvasRef}
            className="block w-full h-full rounded-sm transition-[filter] duration-200"
            style={
              nightMode
                ? { filter: 'invert(0.88) hue-rotate(180deg) brightness(0.95) contrast(0.92)' }
                : undefined
            }
          />
          <div
            ref={textLayerRef}
            style={
              Math.abs(textLayerScaleRatio - 1) > 0.004
                ? { transform: `scale(${textLayerScaleRatio})`, transformOrigin: '0 0' }
                : undefined
            }
            className={`pdf-text-layer ${nightMode ? 'pdf-text-layer-night' : ''} ${
              panMode ? 'pointer-events-none select-none' : ''
            }`}
          />
          {!hasPainted && !renderError && (
            <div
              className={`pointer-events-none absolute inset-0 z-[6] flex items-center justify-center gap-1.5 text-[11px] font-mono ${
                nightMode
                  ? 'text-slate-400 bg-[#1b1f27]/85'
                  : 'text-ink-400 bg-white/80'
              }`}
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-500" />
              <span>正在渲染第 {pageNumber} 页...</span>
            </div>
          )}
          {renderError && (
            <div
              className={`absolute inset-0 z-[22] flex flex-col items-center justify-center gap-2 p-4 text-center ${
                nightMode ? 'bg-slate-900/95' : 'bg-white/95 dark:bg-slate-900/95'
              }`}
            >
              <AlertCircle className="w-5 h-5 text-rose-500" />
              <p
                className={`text-xs font-medium ${
                  nightMode ? 'text-slate-100' : 'text-ink-800 dark:text-slate-100'
                }`}
              >
                第 {pageNumber} 页渲染失败
              </p>
              <p
                className={`text-[11px] max-w-xs break-words ${
                  nightMode ? 'text-slate-400' : 'text-ink-500 dark:text-slate-400'
                }`}
              >
                {renderError}
              </p>
              <button
                type="button"
                onClick={() => setRetryNonce((n) => n + 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium"
              >
                <RefreshCw className="w-3 h-3" />
                <span>重新渲染本页</span>
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="w-full h-full flex items-center justify-center text-[11px] font-mono text-ink-400 bg-paper-50/60 dark:bg-slate-900">
          第 {pageNumber} 页（滚动至此自动渲染）
        </div>
      )}

      {/* Page number watermark pill */}
      <div className="pointer-events-none absolute top-2 right-2 z-10 px-2 py-0.5 rounded bg-ink-900/50 text-white text-[10px] font-mono">
        P.{pageNumber}
      </div>

      {/* Saved User Annotations Highlight Layer (de-overlapped & soft translucent tint below TextLayer) */}
      {pageAnnotations.length > 0 && (() => {
        const cleanRectsByAnn = deoverlapPageAnnotationRects(pageAnnotations);
        // Compute non-overlapping outer-margin note icon slots (never covering PDF body text)
        const marginIcons: Array<{
          ann: PaperAnnotation;
          side: 'left' | 'right';
          topPct: number;
          hasNote: boolean;
        }> = [];
        if (showNoteIcons) {
          const leftUsedTops: number[] = [];
          const rightUsedTops: number[] = [];
          const withRects = pageAnnotations
            .map((ann) => ({ ann, rects: cleanRectsByAnn.get(ann.id) ?? [] }))
            .filter((item) => item.rects.length > 0)
            .sort((a, b) => a.rects[0].y - b.rects[0].y);

          for (const { ann, rects } of withRects) {
            const hasNote = ann.note.trim().length > 0;
            const isActive = ann.id === activeAnnotationId;
            if (!hasNote && !isActive) continue;
            const first = rects[0];
            const centerX = first.x + first.width * 0.5;
            const side: 'left' | 'right' =
              centerX < 0.48 && first.x + first.width <= 0.56 ? 'left' : 'right';
            const used = side === 'left' ? leftUsedTops : rightUsedTops;
            let topPct = Math.max(1.2, Math.min(95, first.y * 100));
            for (const prevTop of used) {
              if (Math.abs(topPct - prevTop) < 2.6) {
                topPct = Math.min(96, prevTop + 2.6);
              }
            }
            used.push(topPct);
            marginIcons.push({ ann, side, topPct, hasNote });
          }
        }
        const placeOutsidePage = outerGutterPx >= 28;

        return (
          <>
            <div className="pointer-events-none absolute inset-0 z-[4]">
              {pageAnnotations.map((ann) => {
                const rects = cleanRectsByAnn.get(ann.id) ?? [];
                if (rects.length === 0) return null;
                const style = ANNOTATION_STYLE_MAP[ann.color] ?? ANNOTATION_STYLE_MAP.yellow;
                const isActive = ann.id === activeAnnotationId;
                return rects.map((r, rIdx) => (
                  <div
                    key={`ann-${ann.id}-${rIdx}`}
                    ref={
                      rIdx === 0
                        ? (el) => registerAnnotationEl(ann.id, el)
                        : undefined
                    }
                    onClick={
                      panMode && !snipMode
                        ? (e) => {
                            e.stopPropagation();
                            onOpenAnnotationPopover(ann, {
                              clientX: e.clientX,
                              clientY: e.clientY,
                            });
                          }
                        : undefined
                    }
                    style={{
                      left: `${Math.max(0, Math.min(1, r.x)) * 100}%`,
                      top: `${Math.max(0, Math.min(1, r.y)) * 100}%`,
                      width: `${Math.max(0.005, Math.min(1, r.width)) * 100}%`,
                      height: `${Math.max(0.0055, Math.min(1, r.height)) * 100}%`,
                      backgroundColor: isActive ? style.fillActive : style.fillIdle,
                      mixBlendMode: nightMode ? 'screen' : 'multiply',
                    }}
                    title={ann.note.trim() ? ann.note.trim() : ann.quote || '已保存高亮'}
                    className={`pdf-annotation-rect absolute rounded-[2px] transition-colors ${
                      isActive ? style.rectActive : style.rectIdle
                    } ${panMode && !snipMode ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none'}`}
                  />
                ));
              })}
            </div>

            {/* Outer-Margin Note Icons & Standalone Page-Level Notes */}
            <div className="pointer-events-none absolute inset-0 z-[17]">
              {marginIcons.map(({ ann, side, topPct, hasNote }) => {
                const style = ANNOTATION_STYLE_MAP[ann.color] ?? ANNOTATION_STYLE_MAP.yellow;
                const isActive = ann.id === activeAnnotationId;
                return (
                  <button
                    key={`ann-badge-${ann.id}`}
                    type="button"
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      const rect = e.currentTarget.getBoundingClientRect();
                      onOpenAnnotationPopover(ann, {
                        clientX: side === 'left' ? rect.right + 6 : rect.left - 6,
                        clientY: rect.top + rect.height / 2,
                      });
                    }}
                    style={{
                      top: `${topPct}%`,
                      ...(side === 'left'
                        ? { left: placeOutsidePage ? '-24px' : '3px' }
                        : { right: placeOutsidePage ? '-24px' : '3px' }),
                    }}
                    title={hasNote ? `笔记：${ann.note.trim()}` : ann.quote || '查看高亮标注'}
                    aria-label={hasNote ? `查看或编辑笔记：${ann.note.trim()}` : '查看高亮标注'}
                    className={`pointer-events-auto absolute inline-flex items-center justify-center w-[18px] h-[18px] rounded-md border shadow-sm opacity-85 hover:opacity-100 hover:scale-110 transition-all ${
                      isActive ? style.badgeActive : style.badge
                    }`}
                  >
                    {hasNote ? (
                      <StickyNote className="w-2.5 h-2.5" />
                    ) : (
                      <Highlighter className="w-2.5 h-2.5" />
                    )}
                  </button>
                );
              })}

              {/* Standalone page-level notes / bookmarks (annotations without rects) */}
              {showNoteIcons &&
                pageAnnotations.some((ann) => !ann.rects || ann.rects.length === 0) && (
                  <div className="pointer-events-auto absolute top-2 left-2 flex flex-wrap items-center gap-1 max-w-[75%]">
                    {pageAnnotations
                      .filter((ann) => !ann.rects || ann.rects.length === 0)
                      .map((ann) => {
                        const style = ANNOTATION_STYLE_MAP[ann.color] ?? ANNOTATION_STYLE_MAP.yellow;
                        const isActive = ann.id === activeAnnotationId;
                        const label =
                          ann.note.trim() ||
                          ann.quote.trim() ||
                          (ann.kind === 'bookmark' ? '页签' : '页级笔记');
                        return (
                          <div
                            key={`ann-page-${ann.id}`}
                            ref={(el) => registerAnnotationEl(ann.id, el)}
                          >
                            <button
                              type="button"
                              onMouseDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                onOpenAnnotationPopover(ann, {
                                  clientX: rect.left + rect.width / 2,
                                  clientY: rect.bottom + 6,
                                });
                              }}
                              title={label}
                              className={`inline-flex items-center gap-1 max-w-[180px] px-1.5 py-0.5 rounded-full border text-[10px] font-medium shadow-sm transition-all ${
                                isActive ? style.badgeActive : style.badge
                              }`}
                            >
                              {ann.kind === 'bookmark' ? (
                                <Bookmark className="w-2.5 h-2.5 shrink-0" />
                              ) : (
                                <StickyNote className="w-2.5 h-2.5 shrink-0" />
                              )}
                              <span className="truncate">{label}</span>
                            </button>
                          </div>
                        );
                      })}
                  </div>
                )}
            </div>
          </>
        );
      })()}

      {/* Region Snip Marquee Overlay */}
      {snipBox && snipBox.width >= 2 && snipBox.height >= 2 && (
        <div className="pointer-events-none absolute inset-0 z-[25] overflow-hidden rounded-sm">
          <div
            style={{
              left: `${snipBox.x}px`,
              top: `${snipBox.y}px`,
              width: `${snipBox.width}px`,
              height: `${snipBox.height}px`,
              boxShadow: '0 0 0 9999px rgba(15, 23, 42, 0.22)',
            }}
            className="absolute border-2 border-indigo-500 bg-indigo-500/10 rounded-[2px]"
          >
            <span className="absolute -top-5 left-0 px-1.5 py-0.5 rounded bg-indigo-600 text-white font-mono text-[10px] whitespace-nowrap shadow">
              {Math.round(snipBox.width)} × {Math.round(snipBox.height)}
            </span>
          </div>
        </div>
      )}

      {/* Search Matches Overlay */}
      {searchMatchRects.length > 0 && (
        <div className="pointer-events-none absolute inset-0 z-[12]">
          {searchMatchRects.map((rects, hitIdx) => {
            const isActiveHit = activeSearchHitIndexInPage === hitIdx;
            return rects.map((r, rIdx) => (
              <div
                key={`s-${hitIdx}-${rIdx}`}
                style={{
                  left: `${r.left * 100}%`,
                  top: `${r.top * 100}%`,
                  width: `${r.width * 100}%`,
                  height: `${r.height * 100}%`,
                }}
                className={`absolute rounded-[3px] ${
                  isActiveHit
                    ? 'bg-indigo-500/35 ring-1 ring-indigo-600'
                    : 'bg-amber-300/40'
                }`}
              />
            ));
          })}
        </div>
      )}

      {/* Phrase-level Precise Multi-Line Quote Underline Overlay (clean yellow underline only) */}
      {phraseRects.length > 0 && (
        <div className="pointer-events-none absolute inset-0 z-[19]">
          {phraseRects.map((r, idx) => {
            const isFirst = idx === 0;
            return (
              <div
                key={`q-${idx}`}
                ref={
                  isFirst
                    ? (el) => registerHighlightEl(focusedBlockOnPage?.block_id ?? '__quote__', el)
                    : undefined
                }
                style={{
                  left: `${r.left * 100}%`,
                  top: `${r.top * 100}%`,
                  width: `${r.width * 100}%`,
                  height: `${r.height * 100}%`,
                }}
                className={`absolute transition-opacity ${toneStyle.lineTintFocused}`}
              >
                <div
                  className={`absolute left-0 right-0 bottom-0 h-[2.5px] rounded-full ${toneStyle.underlineFocused}`}
                />
              </div>
            );
          })}
        </div>
      )}

      {/* Normalized Block / Per-Line BBox Underline Overlay Layer (clean yellow underline only) */}
      <div className="pointer-events-none absolute inset-0 z-[18]">
        {pageHighlights.map((block) => {
          const isFocused = block.block_id === focusedBlockId;
          // When precise multi-line phraseRects are active for the focused block,
          // let phraseRects serve as the crisp underline without a mismatched outer box
          if (isFocused && phraseRects.length > 0) {
            return null;
          }

          const lineRects = getBlockLineRects(block);
          if (lineRects.length > 0) {
            return (
              <div key={block.block_id} className="contents">
                {lineRects.map((lr, lIdx) => {
                  const isFirst = lIdx === 0;
                  return (
                    <div
                      key={`${block.block_id}-l${lIdx}`}
                      ref={isFirst ? (el) => registerHighlightEl(block.block_id, el) : undefined}
                      style={{
                        left: `${lr.left * 100}%`,
                        top: `${lr.top * 100}%`,
                        width: `${lr.width * 100}%`,
                        height: `${lr.height * 100}%`,
                      }}
                      className={`absolute transition-all ${
                        isFocused
                          ? `${toneStyle.lineTintFocused} z-20`
                          : `${toneStyle.lineTintSecondary} z-10`
                      }`}
                    >
                      <div
                        className={`absolute left-0 right-0 bottom-0 rounded-full ${
                          isFocused
                            ? `h-[2.5px] ${toneStyle.underlineFocused}`
                            : `h-[2px] ${toneStyle.underlineSecondary}`
                        }`}
                      />
                    </div>
                  );
                })}
              </div>
            );
          }

          const [x0, y0, x1, y1] = block.bbox;
          const left = Math.max(0, Math.min(1, x0)) * 100;
          const top = Math.max(0, Math.min(1, y0)) * 100;
          const width = Math.max(Math.min(1, x1) - Math.max(0, x0), 0.02) * 100;
          const height = Math.max(Math.min(1, y1) - Math.max(0, y0), 0.015) * 100;

          return (
            <div
              key={block.block_id}
              ref={(el) => registerHighlightEl(block.block_id, el)}
              style={{
                left: `calc(${left}% - 2px)`,
                top: `calc(${top}% - 1px)`,
                width: `calc(${width}% + 4px)`,
                height: `calc(${height}% + 2px)`,
              }}
              className={`absolute rounded-[3px] transition-all ${
                isFocused ? `${toneStyle.blockFocused} z-20` : `${toneStyle.blockSecondary} z-10`
              }`}
            />
          );
        })}
      </div>

      {/* Side-Margin Citation Badge (never occludes PDF body text) */}
      {focusedBadgeAnchor && (
        <div
          style={
            useOuterGutterPill
              ? {
                  top: `${focusedBadgeAnchor.topPct}%`,
                  ...(focusedBadgeAnchor.side === 'right'
                    ? { left: 'calc(100% + 8px)' }
                    : { right: 'calc(100% + 8px)' }),
                }
              : {
                  top: `${focusedBadgeAnchor.topPct}%`,
                  ...(focusedBadgeAnchor.side === 'right'
                    ? { right: '3px' }
                    : { left: '3px' }),
                }
          }
          title={focusedBadgeAnchor.fullText}
          className="pointer-events-auto absolute z-[21]"
        >
          {useOuterGutterPill ? (
            <div className="inline-flex items-center gap-1 max-w-[144px] pl-2 pr-1 py-0.5 rounded-full bg-slate-800/90 text-white text-[10px] font-medium shadow-md whitespace-nowrap">
              <span className="truncate">{focusedBadgeAnchor.fullText}</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onClearHighlight();
                }}
                className="p-0.5 rounded-full hover:bg-white/20 transition-colors shrink-0"
                title="取消原文高亮"
                aria-label="取消原文高亮"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-1 w-[22px] py-1.5 px-0.5 rounded-md bg-slate-800/88 text-white shadow-md select-none">
              <span
                style={{ writingMode: 'vertical-rl' }}
                className="text-[9.5px] leading-none font-medium tracking-wide max-h-[112px] overflow-hidden text-ellipsis whitespace-nowrap"
              >
                {focusedBadgeAnchor.shortText}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onClearHighlight();
                }}
                className="p-0.5 rounded-full hover:bg-white/20 transition-colors shrink-0"
                title="取消原文高亮"
                aria-label="取消原文高亮"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

function findFallbackBlocksByQuote(
  quote: string | undefined,
  blocks: Record<string, PdfBlock>,
  preferredPage?: number
): PdfBlock[] {
  if (!quote || quote.trim().length < 6) return [];
  const normalizedQuote = normalizeSearchText(quote);
  const compactQuote = normalizedQuote.replace(/\s+/g, '');
  if (compactQuote.length < 4) return [];

  const allBlocks = Object.values(blocks);
  const orderedBlocks = preferredPage
    ? [
        ...allBlocks.filter((b) => b.page === preferredPage),
        ...allBlocks.filter((b) => b.page !== preferredPage),
      ]
    : allBlocks;

  const snippet = compactQuote.slice(0, 36);
  const exact = orderedBlocks.filter((b) =>
    normalizeSearchText(b.text).replace(/\s+/g, '').includes(snippet)
  );
  if (exact.length > 0) return exact.slice(0, 2);

  // Legacy multi-line quote spanning consecutive single-line blocks on the same page
  const byPage = new Map<number, PdfBlock[]>();
  for (const b of orderedBlocks) {
    const arr = byPage.get(b.page) ?? [];
    arr.push(b);
    byPage.set(b.page, arr);
  }
  for (const pageBlks of byPage.values()) {
    for (let i = 0; i < pageBlks.length; i += 1) {
      let combined = normalizeSearchText(pageBlks[i].text).replace(/\s+/g, '');
      const span: PdfBlock[] = [pageBlks[i]];
      for (let j = i + 1; j < Math.min(pageBlks.length, i + 5); j += 1) {
        combined += normalizeSearchText(pageBlks[j].text).replace(/\s+/g, '');
        span.push(pageBlks[j]);
        if (combined.includes(snippet)) {
          return span;
        }
      }
    }
  }

  const tokens = normalizedQuote
    .split(/[^a-z0-9\u4e00-\u9fa5]+/i)
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  if (tokens.length === 0) return [];

  let best: PdfBlock | null = null;
  let bestScore = 0;
  for (const b of orderedBlocks) {
    const lower = normalizeSearchText(b.text);
    let score = 0;
    for (const tok of tokens) {
      if (lower.includes(tok)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = b;
    }
  }
  return best && bestScore >= Math.min(2, tokens.length) ? [best] : [];
}

export const PdfViewer = memo(function PdfViewer({
  paperId,
  pdfUrl,
  blocks,
  activeHighlight,
  onClearHighlight,
  llmSettings,
  externalExplainRequest,
  onOpenSettings,
  onUsageUpdated,
  annotations = EMPTY_ANNOTATIONS,
  activeAnnotationId = null,
  onCreateAnnotation,
  onSelectAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  showNoteIcons: controlledShowNoteIcons,
  onToggleNoteIcons,
  nightMode: controlledNightMode,
  onToggleNightMode,
  onAddTerm,
  onSnipToChat,
  initialPage,
  onCurrentPageChange,
}: PdfViewerProps) {
  const viewerRootRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pagesContentRef = useRef<HTMLDivElement | null>(null);
  const zoomLabelRef = useRef<HTMLSpanElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const pageInputRef = useRef<HTMLInputElement | null>(null);
  const highlightElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const annotationElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const pageTextCacheRef = useRef<Map<number, string>>(new Map());
  const pageTextContentCacheRef = useRef<
    Map<number, Awaited<ReturnType<pdfjsLib.PDFPageProxy['getTextContent']>>>
  >(new Map());
  const explainAbortRef = useRef<AbortController | null>(null);
  const selectionToolbarRef = useRef<HTMLDivElement | null>(null);
  const quickPopoverRef = useRef<HTMLDivElement | null>(null);
  const isSelectingInPdfRef = useRef(false);
  const appliedInitialPageForPdfRef = useRef<string | null>(null);

  const [internalShowNoteIcons, setInternalShowNoteIcons] = useState(true);
  const effectiveShowNoteIcons = controlledShowNoteIcons ?? internalShowNoteIcons;
  const handleToggleNoteIcons = useCallback(() => {
    const next = !effectiveShowNoteIcons;
    if (controlledShowNoteIcons === undefined) {
      setInternalShowNoteIcons(next);
    }
    onToggleNoteIcons?.(next);
  }, [controlledShowNoteIcons, effectiveShowNoteIcons, onToggleNoteIcons]);

  const [internalNightMode, setInternalNightMode] = useState(false);
  const effectiveNightMode = controlledNightMode ?? internalNightMode;
  const handleToggleNightMode = useCallback(() => {
    const next = !effectiveNightMode;
    if (controlledNightMode === undefined) {
      setInternalNightMode(next);
    }
    onToggleNightMode?.(next);
  }, [controlledNightMode, effectiveNightMode, onToggleNightMode]);

  const [snipMode, setSnipMode] = useState(false);
  const [snipDraft, setSnipDraft] = useState<SnipDraftBox | null>(null);

  const [quickPopover, setQuickPopover] = useState<{
    annotationId: string;
    left: number;
    top: number;
    editing: boolean;
    noteDraft: string;
    colorDraft: AnnotationColor;
    saving: boolean;
    deleting: boolean;
    error: string | null;
  } | null>(null);

  const [selectionMenu, setSelectionMenu] = useState<{
    text: string;
    page: number | null;
    rects: AnnotationRect[];
    left: number;
    top: number;
    copied: boolean;
    annotating: boolean;
    noteDraft: string;
    saving: boolean;
    saveError: string | null;
  } | null>(null);
  const [annotationColor, setAnnotationColor] = useState<AnnotationColor>('yellow');
  const [pageInputValue, setPageInputValue] = useState('1');
  const [pageInputFocused, setPageInputFocused] = useState(false);

  const [explainCard, setExplainCard] = useState<{
    open: boolean;
    mode: ExplainSelectionMode;
    selectedText: string;
    page: number | null;
    rects: AnnotationRect[];
    loading: boolean;
    answer: string;
    error: ErrorDiagnostic | null;
    copied: boolean;
    savingNote: boolean;
    savedNote: boolean;
    saveNoteError: string | null;
    addingTerm: boolean;
    addedTerm: boolean;
    addTermError: string | null;
  } | null>(null);

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [defaultAspectRatio, setDefaultAspectRatio] = useState(1.294);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState(520);
  const [zoom, setZoom] = useState(1);
  const [fitWidth, setFitWidth] = useState(true);
  const [currentPage, setCurrentPage] = useState(1);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => new Set([1, 2]));
  const [focusedAnchorIdx, setFocusedAnchorIdx] = useState(0);

  // Default: hand pan + wheel zoom mode; one-click switch to text-select mode
  const [interactionMode, setInteractionMode] = useState<'pan' | 'select'>('pan');
  const [isPanning, setIsPanning] = useState(false);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const liveZoomRef = useRef(zoom);
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const visiblePagesRef = useRef(visiblePages);
  visiblePagesRef.current = visiblePages;

  // GPU-composited zero-reflow wheel zoom state (strictly refs -> 0 React renders during gesture!)
  const isGpuZoomingRef = useRef(false);
  const gpuAnchorRef = useRef<PageZoomAnchor | null>(null);
  const pendingCommitAnchorRef = useRef<PageZoomAnchor | null>(null);
  const commitTimerRef = useRef<number | null>(null);

  const renderQueueRef = useRef<PdfRenderQueue | null>(null);
  if (!renderQueueRef.current) {
    renderQueueRef.current = new PdfRenderQueue(() => currentPageRef.current);
  }
  const renderQueue = renderQueueRef.current;

  const panStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    startScrollLeft: number;
    startScrollTop: number;
  }>({ active: false, startX: 0, startY: 0, startScrollLeft: 0, startScrollTop: 0 });

  // Keep toolbar zoom label synchronized whenever committed zoom updates
  useEffect(() => {
    liveZoomRef.current = zoom;
    if (zoomLabelRef.current) {
      zoomLabelRef.current.textContent = `${Math.round(zoom * 100)}%`;
    }
  }, [zoom]);

  // Continuous horizontal padding eliminates centering jump when page width crosses viewport width
  const basePageWidth = Math.max(containerWidth - 32, 260);
  const horizontalPad = Math.max(16, Math.round((containerWidth - basePageWidth * zoom) / 2));

  // Capture exact normalized anchor inside the page under a given viewport point (clientX, clientY)
  const capturePageAnchorAt = useCallback(
    (clientX: number, clientY: number): PageZoomAnchor | null => {
      const container = scrollContainerRef.current;
      if (!container) return null;
      const containerRect = container.getBoundingClientRect();

      let targetPageNum = currentPageRef.current;
      let targetEl: HTMLDivElement | null = null;
      let bestDist = Infinity;

      const probePage = (pNum: number, el: HTMLDivElement) => {
        const r = el.getBoundingClientRect();
        if (clientY >= r.top && clientY <= r.bottom) {
          targetPageNum = pNum;
          targetEl = el;
          bestDist = 0;
          return true;
        }
        const dist = Math.min(Math.abs(clientY - r.top), Math.abs(clientY - r.bottom));
        if (dist < bestDist) {
          bestDist = dist;
          targetPageNum = pNum;
          targetEl = el;
        }
        return false;
      };

      // Probe currently visible pages + currentPage first to avoid scanning every page in long PDFs
      const candidatePages = new Set<number>(visiblePagesRef.current);
      candidatePages.add(currentPageRef.current);
      let foundDirectHit = false;
      for (const pNum of candidatePages) {
        const el = pageElsRef.current.get(pNum);
        if (el && probePage(pNum, el)) {
          foundDirectHit = true;
          break;
        }
      }
      if (!foundDirectHit && !targetEl) {
        pageElsRef.current.forEach((el, pNum) => {
          if (bestDist === 0) return;
          probePage(pNum, el);
        });
      }

      if (!targetEl) return null;
      const pageRect = (targetEl as HTMLDivElement).getBoundingClientRect();
      return {
        pageNum: targetPageNum,
        relX: (clientX - pageRect.left) / Math.max(pageRect.width, 1),
        relY: (clientY - pageRect.top) / Math.max(pageRect.height, 1),
        screenOffsetX: clientX - containerRect.left,
        screenOffsetY: clientY - containerRect.top,
      };
    },
    []
  );

  // Synchronously align scroll position right after committed zoom updates BEFORE browser paint
  useLayoutEffect(() => {
    const anchor = pendingCommitAnchorRef.current;
    const container = scrollContainerRef.current;
    if (!anchor || !container) return;
    pendingCommitAnchorRef.current = null;

    const pageEl = pageElsRef.current.get(anchor.pageNum);
    if (!pageEl) return;

    // Batch all layout reads BEFORE writes to prevent interleaved forced sync reflow
    const pageRect = pageEl.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const prevScrollLeft = container.scrollLeft;
    const prevScrollTop = container.scrollTop;
    const curScreenX = pageRect.left - containerRect.left + anchor.relX * pageRect.width;
    const curScreenY = pageRect.top - containerRect.top + anchor.relY * pageRect.height;

    const nextScrollLeft = Math.max(0, prevScrollLeft + (curScreenX - anchor.screenOffsetX));
    const nextScrollTop = Math.max(0, prevScrollTop + (curScreenY - anchor.screenOffsetY));
    container.scrollLeft = nextScrollLeft;
    container.scrollTop = nextScrollTop;
  }, [zoom, containerWidth, fitWidth]);

  // Clear GPU transform cleanly and commit final zoom to React state
  const commitGpuZoom = useCallback(() => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }

    scrollContainerRef.current?.classList.remove('pp-pdf-zooming');
    const content = pagesContentRef.current;
    if (content) {
      content.style.transform = '';
      content.style.transformOrigin = '';
      content.style.willChange = '';
      content.style.pointerEvents = '';
    }

    isGpuZoomingRef.current = false;
    const finalZoom = Number(Math.min(3.0, Math.max(0.5, liveZoomRef.current)).toFixed(3));
    const anchor = gpuAnchorRef.current;
    gpuAnchorRef.current = null;

    if (Math.abs(finalZoom - zoomRef.current) >= 0.002) {
      pendingCommitAnchorRef.current = anchor;
      zoomRef.current = finalZoom;
      setZoom(finalZoom);
      renderQueue.resume();
    } else {
      if (zoomLabelRef.current) {
        zoomLabelRef.current.textContent = `${Math.round(zoomRef.current * 100)}%`;
      }
      renderQueue.resume();
    }
  }, [renderQueue]);

  // Immediate button zoom (+, -, fit width) centered on viewport
  const applyButtonZoom = useCallback(
    (nextZoomRaw: number, nextFitWidth?: boolean) => {
      if (commitTimerRef.current !== null) {
        window.clearTimeout(commitTimerRef.current);
        commitTimerRef.current = null;
      }
      scrollContainerRef.current?.classList.remove('pp-pdf-zooming');
      const content = pagesContentRef.current;
      if (content && isGpuZoomingRef.current) {
        content.style.transform = '';
        content.style.transformOrigin = '';
        content.style.willChange = '';
        content.style.pointerEvents = '';
      }
      isGpuZoomingRef.current = false;
      gpuAnchorRef.current = null;

      const nextZoom = Number(Math.min(3.0, Math.max(0.5, nextZoomRaw)).toFixed(3));
      const container = scrollContainerRef.current;
      if (container) {
        const rect = container.getBoundingClientRect();
        pendingCommitAnchorRef.current = capturePageAnchorAt(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2
        );
      }

      liveZoomRef.current = nextZoom;
      zoomRef.current = nextZoom;
      if (zoomLabelRef.current) {
        zoomLabelRef.current.textContent = `${Math.round(nextZoom * 100)}%`;
      }
      if (typeof nextFitWidth === 'boolean') {
        setFitWidth(nextFitWidth);
      }
      setZoom(nextZoom);
      renderQueue.resume();
    },
    [capturePageAnchorAt, renderQueue]
  );

  useEffect(() => {
    return () => {
      if (commitTimerRef.current !== null) {
        window.clearTimeout(commitTimerRef.current);
      }
      explainAbortRef.current?.abort();
      renderQueue.clearAll();
    };
  }, [renderQueue]);

  // Reset explain card, textContent cache and selection toolbar when switching PDF
  useEffect(() => {
    explainAbortRef.current?.abort();
    explainAbortRef.current = null;
    pageTextContentCacheRef.current.clear();
    setSelectionMenu(null);
    setExplainCard(null);
  }, [pdfUrl]);

  const runSelectionExplain = useCallback(
    async (
      selectedText: string,
      page: number | null,
      mode: ExplainSelectionMode,
      rects: AnnotationRect[] = []
    ) => {
      const trimmed = selectedText.trim();
      if (trimmed.length < 2 || !paperId || !llmSettings) return;

      explainAbortRef.current?.abort();
      const controller = new AbortController();
      explainAbortRef.current = controller;

      setSelectionMenu(null);
      setExplainCard({
        open: true,
        mode,
        selectedText: trimmed,
        page,
        rects,
        loading: true,
        answer: '',
        error: null,
        copied: false,
        savingNote: false,
        savedNote: false,
        saveNoteError: null,
        addingTerm: false,
        addedTerm: false,
        addTermError: null,
      });

      try {
        const res = await explainPaperSelection(
          paperId,
          { selected_text: trimmed, page, mode },
          llmSettings,
          controller.signal
        );
        if (controller.signal.aborted) return;
        if (res.interaction_usage) {
          onUsageUpdated?.(res.interaction_usage);
        }
        setExplainCard((prev) =>
          prev
            ? {
                ...prev,
                loading: false,
                answer: res.answer || '（模型未返回结果）',
                error: null,
              }
            : null
        );
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        const diag = normalizeErrorDiagnostic(err, {
          defaultTitle: mode === 'translate' ? '划词精准翻译失败' : '划词结合本文解释失败',
        });
        setExplainCard((prev) =>
          prev
            ? {
                ...prev,
                loading: false,
                error: diag,
              }
            : null
        );
      } finally {
        if (explainAbortRef.current === controller) {
          explainAbortRef.current = null;
        }
      }
    },
    [paperId, llmSettings, onUsageUpdated]
  );

  // Triggered externally from global right-click ContextMenu
  useEffect(() => {
    if (!externalExplainRequest) return;
    void runSelectionExplain(
      externalExplainRequest.text,
      externalExplainRequest.page,
      externalExplainRequest.mode
    );
  }, [externalExplainRequest, runSelectionExplain]);

  const handleCloseExplainCard = useCallback(() => {
    explainAbortRef.current?.abort();
    explainAbortRef.current = null;
    setExplainCard(null);
  }, []);

  const handleCancelExplain = useCallback(() => {
    explainAbortRef.current?.abort();
    explainAbortRef.current = null;
    setExplainCard((prev) =>
      prev
        ? {
            ...prev,
            loading: false,
            error: prev.answer
              ? null
              : {
                  code: 'cancelled',
                  title: '已取消请求',
                  message: '你可以点击重试，或关闭此浮卡继续阅读。',
                  causes: [],
                  solutions: [],
                  retryable: true,
                  action: 'retry',
                },
          }
        : null
    );
  }, []);

  // Sync editable page jump input with currentPage when user is not actively typing
  useEffect(() => {
    if (!pageInputFocused) {
      setPageInputValue(String(currentPage));
    }
  }, [currentPage, pageInputFocused]);

  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const onUpdateAnnotationRef = useRef(onUpdateAnnotation);
  onUpdateAnnotationRef.current = onUpdateAnnotation;

  const openAnnotationPopover = useCallback(
    (ann: PaperAnnotation, anchorPoint: { clientX: number; clientY: number }) => {
      const root = viewerRootRef.current;
      if (!root) return;
      const rootRect = root.getBoundingClientRect();
      const popWidth = 288;
      const popHeight = 230;
      const rawLeft = anchorPoint.clientX - rootRect.left;
      const rawTop = anchorPoint.clientY - rootRect.top;
      const left = Math.min(
        Math.max(12, rawLeft > rootRect.width * 0.55 ? rawLeft - popWidth - 8 : rawLeft + 8),
        Math.max(12, rootRect.width - popWidth - 12)
      );
      const top = Math.min(
        Math.max(48, rawTop - 24),
        Math.max(48, rootRect.height - popHeight - 12)
      );
      setSelectionMenu(null);
      setQuickPopover({
        annotationId: ann.id,
        left,
        top,
        editing: !ann.note.trim() && Boolean(onUpdateAnnotationRef.current),
        noteDraft: ann.note,
        colorDraft: ann.color,
        saving: false,
        deleting: false,
        error: null,
      });
    },
    []
  );

  // Close quick popover on outside click, Esc, or if annotation was deleted
  useEffect(() => {
    if (!quickPopover) return;
    if (!annotations.some((a) => a.id === quickPopover.annotationId)) {
      setQuickPopover(null);
      return;
    }
    const onMouseDownOutside = (e: MouseEvent) => {
      if (quickPopoverRef.current?.contains(e.target as Node)) return;
      setQuickPopover(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setQuickPopover(null);
    };
    window.addEventListener('mousedown', onMouseDownOutside, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDownOutside, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [quickPopover, annotations]);

  // Cancel region snip mode on Esc
  useEffect(() => {
    if (!snipMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSnipMode(false);
        setSnipDraft(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [snipMode]);

  const capturePdfSelection = useCallback(
    (clickPoint?: { clientX: number; clientY: number }) => {
      if (snipMode || interactionMode !== 'select') {
        setSelectionMenu(null);
        return;
      }

      window.setTimeout(() => {
        const container = scrollContainerRef.current;
        const root = viewerRootRef.current;
        if (!container || !root) return;

        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
          setSelectionMenu(null);
          // In select mode, a plain click inside a saved annotation rect opens its quick popover
          if (clickPoint && annotationsRef.current.length > 0) {
            const hitEl = document.elementFromPoint(clickPoint.clientX, clickPoint.clientY);
            const hitPageEl =
              hitEl instanceof HTMLElement
                ? (hitEl.closest('[data-page-number]') as HTMLElement | null)
                : null;
            const hitPageNum = hitPageEl?.dataset.pageNumber
              ? Number.parseInt(hitPageEl.dataset.pageNumber, 10)
              : NaN;
            if (hitPageEl && Number.isFinite(hitPageNum)) {
              const pRect = hitPageEl.getBoundingClientRect();
              if (pRect.width > 0 && pRect.height > 0) {
                const rx = (clickPoint.clientX - pRect.left) / pRect.width;
                const ry = (clickPoint.clientY - pRect.top) / pRect.height;
                const matched = annotationsRef.current.find(
                  (ann) =>
                    ann.page === hitPageNum &&
                    ann.rects.some(
                      (r) =>
                        rx >= r.x - 0.004 &&
                        rx <= r.x + r.width + 0.004 &&
                        ry >= r.y - 0.004 &&
                        ry <= r.y + r.height + 0.004
                    )
                );
                if (matched) {
                  openAnnotationPopover(matched, clickPoint);
                }
              }
            }
          }
          return;
        }

        const range = sel.getRangeAt(0);
        const startNode = range.startContainer;
        const startEl =
          startNode instanceof HTMLElement ? startNode : startNode.parentElement;
        if (!startEl || !container.contains(startEl)) {
          setSelectionMenu(null);
          return;
        }

        const pageEl = startEl.closest('[data-page-number]') as HTMLElement | null;
        const pageNum = pageEl?.dataset.pageNumber
          ? Number.parseInt(pageEl.dataset.pageNumber, 10)
          : currentPageRef.current;
        const textLayerEl = pageEl?.querySelector('.pdf-text-layer') as HTMLElement | null;

        let text = '';
        let rects: AnnotationRect[] = [];
        let anchorRect: DOMRect | null = null;

        if (pageEl && textLayerEl) {
          const extracted = extractPdfSelection(sel, pageEl, textLayerEl, {
            syncLiveSelection: true,
          });
          if (extracted) {
            text = extracted.text;
            rects = extracted.rects;
            anchorRect = extracted.boundingRect;
          }
        }

        if (!text) {
          text = sel.toString().replace(/\s+/g, ' ').trim();
          anchorRect = range.getBoundingClientRect();
        }

        if (text.length < 2) {
          setSelectionMenu(null);
          return;
        }

        const rootRect = root.getBoundingClientRect();
        if (!anchorRect || (anchorRect.width === 0 && anchorRect.height === 0)) {
          setSelectionMenu(null);
          return;
        }

        const rawLeft = anchorRect.left - rootRect.left + anchorRect.width / 2;
        const clampedLeft = Math.min(Math.max(rawLeft, 148), Math.max(148, rootRect.width - 148));
        const preferTop = anchorRect.top - rootRect.top - 44;
        const top = preferTop >= 48 ? preferTop : anchorRect.bottom - rootRect.top + 8;

        setSelectionMenu({
          text,
          page: Number.isFinite(pageNum) ? pageNum : null,
          rects,
          left: clampedLeft,
          top: Math.min(Math.max(top, 46), Math.max(46, rootRect.height - 56)),
          copied: false,
          annotating: false,
          noteDraft: '',
          saving: false,
          saveError: null,
        });
      }, 20);
    },
    [interactionMode, snipMode, openAnnotationPopover]
  );

  const handleViewportMouseUp = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      isSelectingInPdfRef.current = false;
      capturePdfSelection({ clientX: e.clientX, clientY: e.clientY });
    },
    [capturePdfSelection]
  );

  // Also handle drags that start inside the PDF pane and release outside the scroll container
  useEffect(() => {
    const onWindowMouseUp = (e: MouseEvent) => {
      if (!isSelectingInPdfRef.current) return;
      isSelectingInPdfRef.current = false;
      const container = scrollContainerRef.current;
      if (container && container.contains(e.target as Node)) return;
      capturePdfSelection({ clientX: e.clientX, clientY: e.clientY });
    };
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => window.removeEventListener('mouseup', onWindowMouseUp);
  }, [capturePdfSelection]);

  const handleSaveSelectionAnnotation = useCallback(
    async (kind: AnnotationKind, noteText: string) => {
      if (!selectionMenu || !onCreateAnnotation) return;
      const targetPage = selectionMenu.page ?? currentPageRef.current;
      if (!targetPage || targetPage < 1) return;

      setSelectionMenu((prev) => (prev ? { ...prev, saving: true, saveError: null } : null));
      try {
        await onCreateAnnotation({
          page: targetPage,
          quote: selectionMenu.text,
          note: noteText.trim(),
          color: annotationColor,
          kind,
          rects: selectionMenu.rects,
        });
        try {
          window.getSelection()?.removeAllRanges();
        } catch {
          // Ignore selection clear errors
        }
        setSelectionMenu(null);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '保存标注失败，请重试';
        setSelectionMenu((prev) => (prev ? { ...prev, saving: false, saveError: msg } : null));
      }
    },
    [selectionMenu, onCreateAnnotation, annotationColor]
  );

  useEffect(() => {
    if (!selectionMenu) return;
    const onMouseDownOutside = (e: MouseEvent) => {
      if (selectionToolbarRef.current?.contains(e.target as Node)) return;
      setSelectionMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectionMenu(null);
    };
    window.addEventListener('mousedown', onMouseDownOutside, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDownOutside, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [selectionMenu]);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [activeHitIdx, setActiveHitIdx] = useState(0);
  const [searching, setSearching] = useState(false);

  const highlightTone = getHighlightTone(activeHighlight?.highlightKey);
  const toneStyle = TONE_STYLES[highlightTone];

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        window.setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }, 20);
      } else if (e.key === 'Escape' && searchOpen) {
        setSearchOpen(false);
        setSearchQuery('');
        setSearchHits([]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [searchOpen]);

  // 60fps GPU-composited wheel zoom: ZERO React setState / ZERO layout reflow during scrolling!
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    let rafPending = false;
    let accumulatedDelta = 0;

    const flushGpuTransform = () => {
      rafPending = false;
      const delta = accumulatedDelta;
      accumulatedDelta = 0;
      if (Math.abs(delta) < 0.001) return;

      const content = pagesContentRef.current;
      if (!content) return;

      const clampedStep = Math.max(-2.5, Math.min(2.5, delta / 120));
      const factor = Math.pow(1.08, -clampedStep);
      const nextLive = Math.min(3.0, Math.max(0.5, liveZoomRef.current * factor));
      liveZoomRef.current = nextLive;

      const ratio = nextLive / Math.max(zoomRef.current, 0.1);
      content.style.transform = `translate3d(0, 0, 0) scale(${ratio})`;

      if (zoomLabelRef.current) {
        zoomLabelRef.current.textContent = `${Math.round(nextLive * 100)}%`;
      }
    };

    const onWheel = (e: WheelEvent) => {
      const shouldZoom = interactionMode === 'pan' || e.ctrlKey || e.metaKey;
      if (!shouldZoom) return;

      const content = pagesContentRef.current;
      if (!content) return;

      e.preventDefault();

      // Begin GPU gesture once (capture exact transform-origin & page anchor at identity scale)
      if (!isGpuZoomingRef.current) {
        isGpuZoomingRef.current = true;
        renderQueue.pauseAndCancelActive();
        container.classList.add('pp-pdf-zooming');

        const contentRect = content.getBoundingClientRect();
        const originX = e.clientX - contentRect.left;
        const originY = e.clientY - contentRect.top;

        gpuAnchorRef.current = capturePageAnchorAt(e.clientX, e.clientY);
        liveZoomRef.current = zoomRef.current;

        content.style.willChange = 'transform';
        content.style.pointerEvents = 'none';
        content.style.transformOrigin = `${originX}px ${originY}px`;
      }

      accumulatedDelta += e.deltaY;
      if (!rafPending) {
        rafPending = true;
        window.requestAnimationFrame(flushGpuTransform);
      }

      // Commit once ~240ms after wheel gesture settles
      if (commitTimerRef.current !== null) {
        window.clearTimeout(commitTimerRef.current);
      }
      commitTimerRef.current = window.setTimeout(() => {
        commitGpuZoom();
      }, 240);
    };

    container.addEventListener('wheel', onWheel, { passive: false });
    return () => container.removeEventListener('wheel', onWheel);
  }, [interactionMode, capturePageAnchorAt, commitGpuZoom, renderQueue]);

  const handleViewportMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, textarea')) return;

    // Region Snip mode: drag a box on any rendered PDF page canvas to send cropped image to Paper Chat
    if (snipMode && e.button === 0 && onSnipToChat) {
      const pageEl = target?.closest('[data-page-number]') as HTMLElement | null;
      const pageNum = pageEl?.dataset.pageNumber
        ? Number.parseInt(pageEl.dataset.pageNumber, 10)
        : NaN;
      if (!pageEl || !Number.isFinite(pageNum)) return;

      if (isGpuZoomingRef.current) {
        commitGpuZoom();
      }

      e.preventDefault();
      const pageRect = pageEl.getBoundingClientRect();
      const clampX = (cx: number) => Math.max(0, Math.min(pageRect.width, cx - pageRect.left));
      const clampY = (cy: number) => Math.max(0, Math.min(pageRect.height, cy - pageRect.top));
      const startX = clampX(e.clientX);
      const startY = clampY(e.clientY);
      let latestX = startX;
      let latestY = startY;

      setSnipDraft({ page: pageNum, startX, startY, curX: startX, curY: startY });

      const onMove = (me: MouseEvent) => {
        const liveRect = pageEl.getBoundingClientRect();
        latestX = Math.max(0, Math.min(liveRect.width, me.clientX - liveRect.left));
        latestY = Math.max(0, Math.min(liveRect.height, me.clientY - liveRect.top));
        setSnipDraft({ page: pageNum, startX, startY, curX: latestX, curY: latestY });
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);

        const x = Math.min(startX, latestX);
        const y = Math.min(startY, latestY);
        const w = Math.abs(latestX - startX);
        const h = Math.abs(latestY - startY);
        setSnipDraft(null);

        if (w < 16 || h < 16) return;

        const srcCanvas = pageEl.querySelector('canvas') as HTMLCanvasElement | null;
        const liveRect = pageEl.getBoundingClientRect();
        if (!srcCanvas || srcCanvas.width <= 0 || srcCanvas.height <= 0 || liveRect.width <= 0 || liveRect.height <= 0) {
          return;
        }

        const scaleX = srcCanvas.width / liveRect.width;
        const scaleY = srcCanvas.height / liveRect.height;
        const sx = Math.max(0, Math.floor(x * scaleX));
        const sy = Math.max(0, Math.floor(y * scaleY));
        const sw = Math.max(1, Math.min(srcCanvas.width - sx, Math.ceil(w * scaleX)));
        const sh = Math.max(1, Math.min(srcCanvas.height - sy, Math.ceil(h * scaleY)));

        const maxSide = 1600;
        const downscale = Math.max(sw, sh) > maxSide ? maxSide / Math.max(sw, sh) : 1;
        const outW = Math.max(1, Math.round(sw * downscale));
        const outH = Math.max(1, Math.round(sh * downscale));

        const off = document.createElement('canvas');
        off.width = outW;
        off.height = outH;
        const ctx = off.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, outW, outH);
        ctx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

        let dataUrl = off.toDataURL('image/png');
        if (dataUrl.length > 1_500_000) {
          dataUrl = off.toDataURL('image/jpeg', 0.9);
        }

        setSnipMode(false);
        onSnipToChat({ dataUrl, page: pageNum });
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      return;
    }

    if (interactionMode === 'select' && e.button === 0) {
      isSelectingInPdfRef.current = true;
    }
    const allowPan =
      (interactionMode === 'pan' && e.button === 0) ||
      (interactionMode === 'select' && e.button === 1);
    if (!allowPan) return;

    // If user starts panning while a GPU zoom hasn't committed yet, commit first so coordinates match
    if (isGpuZoomingRef.current) {
      commitGpuZoom();
    }

    const container = scrollContainerRef.current;
    if (!container) return;

    e.preventDefault();
    panStateRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      startScrollLeft: container.scrollLeft,
      startScrollTop: container.scrollTop,
    };
    setIsPanning(true);

    const onMouseMove = (moveEvent: MouseEvent) => {
      if (!panStateRef.current.active) return;
      const dx = moveEvent.clientX - panStateRef.current.startX;
      const dy = moveEvent.clientY - panStateRef.current.startY;
      container.scrollLeft = panStateRef.current.startScrollLeft - dx;
      container.scrollTop = panStateRef.current.startScrollTop - dy;
    };

    const onMouseUp = () => {
      panStateRef.current.active = false;
      setIsPanning(false);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    let timer: number | null = null;
    let pendingWidth: number | null = null;

    const commitWidth = (rounded: number) => {
      if (rounded <= 100) return;
      setContainerWidth((prev) => (Math.abs(prev - rounded) >= 4 ? rounded : prev));
    };

    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width && width > 100) {
        const rounded = Math.floor(width);
        if (isPaneResizing()) {
          pendingWidth = rounded;
          if (timer !== null) {
            window.clearTimeout(timer);
            timer = null;
          }
          return;
        }
        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          timer = null;
          commitWidth(rounded);
        }, 70);
      }
    });

    const handlePaneResizeEnd = (evt: Event) => {
      const splitter = (evt as CustomEvent<{ splitter?: string }>).detail?.splitter;
      if (splitter === 'graph') return;
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      const next = pendingWidth ?? Math.floor(el.clientWidth || 0);
      pendingWidth = null;
      commitWidth(next);
    };

    observer.observe(el);
    window.addEventListener(PANE_RESIZE_END_EVENT, handlePaneResizeEnd);
    setContainerWidth(Math.floor(el.clientWidth || 520));
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener(PANE_RESIZE_END_EVENT, handlePaneResizeEnd);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
    isGpuZoomingRef.current = false;
    gpuAnchorRef.current = null;
    pendingCommitAnchorRef.current = null;
    if (pagesContentRef.current) {
      pagesContentRef.current.style.transform = '';
      pagesContentRef.current.style.transformOrigin = '';
      pagesContentRef.current.style.willChange = '';
      pagesContentRef.current.style.pointerEvents = '';
    }
    renderQueue.clearAll();
    setLoading(true);
    setError(null);
    setPdfDoc(null);
    setNumPages(0);
    setCurrentPage(1);
    setVisiblePages(new Set([1, 2]));
    setSearchHits([]);
    setActiveHitIdx(0);
    setQuickPopover(null);
    setSnipMode(false);
    setSnipDraft(null);
    appliedInitialPageForPdfRef.current = null;
    pageTextCacheRef.current.clear();

    const loadingTask = pdfjsLib.getDocument({
      url: pdfUrl,
      withCredentials: false,
      cMapUrl: '/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/',
    });

    loadingTask.promise
      .then(async (doc) => {
        if (cancelled) {
          doc.destroy();
          return;
        }
        try {
          const firstPage = await doc.getPage(1);
          const vp = firstPage.getViewport({ scale: 1 });
          if (!cancelled && vp.width > 0 && vp.height > 0) {
            setDefaultAspectRatio(vp.height / vp.width);
          }
        } catch {
          // Keep default ratio
        }
        if (cancelled) {
          doc.destroy();
          return;
        }
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'PDF 加载失败');
        setLoading(false);
      });

    return () => {
      cancelled = true;
      loadingTask.destroy();
    };
  }, [pdfUrl, renderQueue]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || numPages === 0) return;

    const io = new IntersectionObserver(
      (entries) => {
        // Ignore visibility churn while GPU transform scaling is active
        if (isGpuZoomingRef.current) return;
        setVisiblePages((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const entry of entries) {
            const pAttr = (entry.target as HTMLElement).dataset.pageNumber;
            const pNum = pAttr ? Number(pAttr) : NaN;
            if (Number.isNaN(pNum)) continue;
            if (entry.isIntersecting) {
              if (!next.has(pNum)) {
                next.add(pNum);
                changed = true;
              }
            } else if (next.has(pNum)) {
              next.delete(pNum);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      {
        root: container,
        rootMargin: '420px 0px 420px 0px',
        threshold: 0.01,
      }
    );

    pageElsRef.current.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [numPages, pdfDoc]);

  useEffect(() => {
    if (!pdfDoc || !searchOpen) return;
    const normQuery = normalizeSearchText(searchQuery);
    if (!normQuery) {
      setSearchHits([]);
      setActiveHitIdx(0);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      const hits: SearchHit[] = [];
      for (let p = 1; p <= pdfDoc.numPages; p += 1) {
        if (cancelled) return;
        let pageNormText = pageTextCacheRef.current.get(p);
        if (pageNormText === undefined) {
          try {
            const page = await pdfDoc.getPage(p);
            const tc = await page.getTextContent();
            const rawStr = tc.items
              .map((it) => ('str' in it ? it.str : ''))
              .join(' ');
            pageNormText = normalizeSearchText(rawStr);
            pageTextCacheRef.current.set(p, pageNormText);
          } catch {
            pageNormText = '';
          }
        }
        let pos = 0;
        let idxInPage = 0;
        while (pos < pageNormText.length) {
          const found = pageNormText.indexOf(normQuery, pos);
          if (found === -1) break;
          hits.push({ page: p, indexInPage: idxInPage });
          idxInPage += 1;
          pos = found + Math.max(1, normQuery.length);
          if (idxInPage >= 40) break;
        }
      }
      if (!cancelled) {
        setSearchHits(hits);
        setActiveHitIdx(0);
        setSearching(false);
      }
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pdfDoc, searchQuery, searchOpen]);

  const activeSearchHit =
    searchHits.length > 0 ? searchHits[Math.min(activeHitIdx, searchHits.length - 1)] : null;

  useEffect(() => {
    if (!activeSearchHit) return;
    setCurrentPage(activeSearchHit.page);
    const pageEl = pageElsRef.current.get(activeSearchHit.page);
    pageEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [activeSearchHit]);

  const resolvedHighlights = useMemo<PdfBlock[]>(() => {
    if (!activeHighlight) return [];
    const seen = new Set<string>();
    const matched: PdfBlock[] = [];
    for (const id of activeHighlight.anchorIds) {
      if (!id || seen.has(id)) continue;
      const b = blocks[id];
      if (b) {
        seen.add(id);
        matched.push(b);
      }
    }
    if (matched.length > 0) return matched;
    return findFallbackBlocksByQuote(activeHighlight.quote, blocks, activeHighlight.page);
  }, [activeHighlight, blocks]);

  useEffect(() => {
    setFocusedAnchorIdx(0);
  }, [activeHighlight?.triggerId]);

  const focusedBlock =
    resolvedHighlights.length > 0
      ? resolvedHighlights[Math.min(focusedAnchorIdx, resolvedHighlights.length - 1)]
      : null;

  const targetHighlightPage = focusedBlock?.page ?? activeHighlight?.page ?? null;

  useEffect(() => {
    if (!targetHighlightPage || !pdfDoc) return;
    setCurrentPage(targetHighlightPage);

    const scrollNow = () => {
      const targetKey = focusedBlock?.block_id ?? '__quote__';
      const el = highlightElsRef.current.get(targetKey);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        return;
      }
      const pageEl = pageElsRef.current.get(targetHighlightPage);
      if (pageEl) {
        pageEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    };

    const timer = window.setTimeout(scrollNow, 110);
    return () => window.clearTimeout(timer);
  }, [focusedBlock, targetHighlightPage, activeHighlight?.triggerId, pdfDoc]);

  const registerHighlightEl = useCallback((blockId: string, el: HTMLDivElement | null) => {
    if (el) {
      highlightElsRef.current.set(blockId, el);
    } else {
      highlightElsRef.current.delete(blockId);
    }
  }, []);

  const registerAnnotationEl = useCallback((annotationId: string, el: HTMLDivElement | null) => {
    if (el) {
      annotationElsRef.current.set(annotationId, el);
    } else {
      annotationElsRef.current.delete(annotationId);
    }
  }, []);

  const registerPageEl = useCallback((pageNum: number, el: HTMLDivElement | null) => {
    if (el) {
      pageElsRef.current.set(pageNum, el);
    } else {
      pageElsRef.current.delete(pageNum);
    }
  }, []);

  // Restore per-paper initialPage once after PDF loads (unless an external jump target overrides)
  useEffect(() => {
    if (!pdfDoc || numPages <= 0) return;
    if (appliedInitialPageForPdfRef.current === pdfUrl) return;
    appliedInitialPageForPdfRef.current = pdfUrl;

    if (initialPage && initialPage > 1 && !activeHighlight && !activeAnnotationId) {
      const clamped = Math.max(1, Math.min(numPages, Math.floor(initialPage)));
      setCurrentPage(clamped);
      setPageInputValue(String(clamped));
      const timer = window.setTimeout(() => {
        pageElsRef.current.get(clamped)?.scrollIntoView({ behavior: 'auto', block: 'start' });
      }, 90);
      return () => window.clearTimeout(timer);
    }
  }, [pdfDoc, numPages, pdfUrl, initialPage, activeHighlight, activeAnnotationId]);

  // Persist currentPage changes back to parent only after initialPage restore has run
  useEffect(() => {
    if (!pdfDoc || numPages <= 0) return;
    if (appliedInitialPageForPdfRef.current !== pdfUrl) return;
    onCurrentPageChange?.(currentPage);
  }, [currentPage, pdfDoc, numPages, pdfUrl, onCurrentPageChange]);

  const activeAnnotation = useMemo(
    () =>
      activeAnnotationId
        ? annotations.find((ann) => ann.id === activeAnnotationId) ?? null
        : null,
    [annotations, activeAnnotationId]
  );

  // Smoothly scroll to the active saved annotation whenever activeAnnotationId changes
  useEffect(() => {
    if (!activeAnnotation || !pdfDoc) return;
    setCurrentPage(activeAnnotation.page);

    const scrollNow = () => {
      const annEl = annotationElsRef.current.get(activeAnnotation.id);
      if (annEl) {
        annEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        return;
      }
      const pageEl = pageElsRef.current.get(activeAnnotation.page);
      if (pageEl) {
        pageEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    };

    const timer = window.setTimeout(scrollNow, 90);
    return () => window.clearTimeout(timer);
  }, [activeAnnotation, pdfDoc]);

  const jumpToPage = useCallback(
    (pageNum: number) => {
      const clamped = Math.max(1, Math.min(numPages || 1, pageNum));
      setCurrentPage(clamped);
      setPageInputValue(String(clamped));
      const pageEl = pageElsRef.current.get(clamped);
      pageEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    [numPages]
  );

  const commitPageInput = useCallback(() => {
    setPageInputFocused(false);
    if (numPages <= 0) {
      setPageInputValue('1');
      return;
    }
    const parsed = Number.parseInt(pageInputValue.trim(), 10);
    if (!Number.isFinite(parsed)) {
      setPageInputValue(String(currentPageRef.current));
      return;
    }
    const clamped = Math.max(1, Math.min(numPages, parsed));
    setPageInputValue(String(clamped));
    if (clamped !== currentPageRef.current) {
      jumpToPage(clamped);
    } else {
      const pageEl = pageElsRef.current.get(clamped);
      pageEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [numPages, pageInputValue, jumpToPage]);

  const handleScroll = () => {
    if (selectionMenu && !selectionMenu.annotating) {
      setSelectionMenu(null);
    }
    if (isGpuZoomingRef.current) return;
    const container = scrollContainerRef.current;
    if (!container || numPages === 0) return;
    const midY = container.getBoundingClientRect().top + container.clientHeight * 0.35;
    let closestPage = currentPageRef.current;
    let bestDist = Infinity;
    pageElsRef.current.forEach((el, pNum) => {
      const rect = el.getBoundingClientRect();
      if (rect.top <= midY && rect.bottom >= midY) {
        closestPage = pNum;
        bestDist = 0;
        return;
      }
      const dist = Math.min(Math.abs(rect.top - midY), Math.abs(rect.bottom - midY));
      if (dist < bestDist) {
        bestDist = dist;
        closestPage = pNum;
      }
    });
    if (closestPage !== currentPageRef.current) {
      setCurrentPage(closestPage);
    }
  };

  const renderedPageSet = useMemo(() => {
    const set = new Set<number>();
    // Narrow offscreen buffer at high zoom to avoid rendering excess large HiDPI canvases
    const radius = zoom >= 1.75 ? 1 : 2;
    const addWindow = (p: number) => {
      for (let d = -radius; d <= radius; d += 1) {
        const target = p + d;
        if (target >= 1 && target <= numPages) set.add(target);
      }
    };
    visiblePages.forEach(addWindow);
    addWindow(currentPage);
    if (targetHighlightPage) addWindow(targetHighlightPage);
    if (activeAnnotation) addWindow(activeAnnotation.page);
    if (activeSearchHit) addWindow(activeSearchHit.page);
    return set;
  }, [visiblePages, currentPage, targetHighlightPage, activeAnnotation, activeSearchHit, numPages, zoom]);

  const highlightsByPage = useMemo(() => {
    const map = new Map<number, PdfBlock[]>();
    for (const block of resolvedHighlights) {
      const arr = map.get(block.page) ?? [];
      arr.push(block);
      map.set(block.page, arr);
    }
    return map;
  }, [resolvedHighlights]);

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, PaperAnnotation[]>();
    for (const ann of annotations) {
      const arr = map.get(ann.page) ?? [];
      arr.push(ann);
      map.set(ann.page, arr);
    }
    return map;
  }, [annotations]);

  return (
    <div
      ref={viewerRootRef}
      className="relative h-full min-w-0 flex flex-col bg-surface-canvas overflow-hidden"
    >
      {/* PDF Toolbar — Grouped Controls (Page Nav | Modes | View & Zoom) */}
      <div className="h-10 shrink-0 px-3 bg-surface-panel border-b border-line-subtle flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => jumpToPage(currentPage - 1)}
            disabled={currentPage <= 1 || numPages <= 0}
            className="p-1 rounded-md hover:bg-surface-subtle disabled:opacity-35 text-ink-700 transition-colors cursor-pointer"
            title="上一页"
            aria-label="上一页"
          >
            <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          {numPages > 0 ? (
            <div className="inline-flex items-center gap-1 px-0.5 font-mono pp-tabular text-[11px] text-ink-700">
              <input
                ref={pageInputRef}
                type="text"
                inputMode="numeric"
                aria-label="当前页码（输入页码回车跳转）"
                title="输入页码后按回车或点击空白处跳转"
                value={pageInputValue}
                onFocus={(e) => {
                  setPageInputFocused(true);
                  e.currentTarget.select();
                }}
                onChange={(e) => {
                  const digitsOnly = e.target.value.replace(/[^\d]/g, '');
                  setPageInputValue(digitsOnly);
                }}
                onBlur={commitPageInput}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitPageInput();
                    e.currentTarget.blur();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setPageInputValue(String(currentPage));
                    setPageInputFocused(false);
                    e.currentTarget.blur();
                  }
                }}
                className="w-9 h-6 px-1 text-center font-mono pp-tabular text-[11px] rounded-md border border-line-subtle bg-surface-subtle/75 text-ink-900 focus:bg-surface-panel focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent/40 transition-colors"
              />
              <span className="text-ink-400 select-none">/</span>
              <span className="select-none">{numPages}</span>
            </div>
          ) : (
            <span className="font-mono text-[11px] text-ink-700 px-1.5">
              —
            </span>
          )}
          <button
            type="button"
            onClick={() => jumpToPage(currentPage + 1)}
            disabled={currentPage >= numPages || numPages <= 0}
            className="p-1 rounded-md hover:bg-surface-subtle disabled:opacity-35 text-ink-700 transition-colors cursor-pointer"
            title="下一页"
            aria-label="下一页"
          >
            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex items-center gap-1">
          {/* Single-button Pan/Zoom <-> Select-Text Mode Toggle */}
          <button
            type="button"
            onClick={() => {
              setSnipMode(false);
              setSnipDraft(null);
              setInteractionMode((prev) => (prev === 'pan' ? 'select' : 'pan'));
            }}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              !snipMode && interactionMode === 'select'
                ? 'bg-accent border-accent text-accent-fg shadow-card hover:bg-accent-hover'
                : 'border-line-subtle bg-surface-subtle/60 text-ink-700 hover:bg-surface-subtle hover:text-ink-900'
            }`}
            title={
              interactionMode === 'pan'
                ? '当前：拖拽缩放模式（左键平移、滚轮缩放）· 点击切换为划词模式'
                : '当前：划词模式（左键划词/高亮/翻译、滚轮翻页、Ctrl+滚轮缩放）· 点击切换为拖拽模式'
            }
            aria-label={
              interactionMode === 'pan' ? '切换为划词模式' : '切换为拖拽缩放模式'
            }
          >
            {interactionMode === 'select' ? (
              <>
                <TextCursorInput className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>划词</span>
              </>
            ) : (
              <>
                <Hand className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>拖拽</span>
              </>
            )}
          </button>

          {/* Region Snip -> AI Chat Button */}
          {onSnipToChat && (
            <button
              type="button"
              onClick={() => {
                setSelectionMenu(null);
                setQuickPopover(null);
                setSnipDraft(null);
                setSnipMode((v) => !v);
              }}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                snipMode
                  ? 'bg-accent border-accent text-accent-fg shadow-card hover:bg-accent-hover'
                  : 'border-line-subtle bg-surface-subtle/60 text-ink-700 hover:bg-surface-subtle hover:text-ink-900'
              }`}
              title={
                snipMode
                  ? '正在框选截图（拖拽框选图表/公式发给 AI 追问，按 Esc 取消）'
                  : '截图提问：拖拽框选 PDF 图表/公式直接发送到论文追问'
              }
              aria-label="截图提问"
            >
              <Crop className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden xl:inline">{snipMode ? '框选中' : '截图提问'}</span>
            </button>
          )}

          <div className="h-4 w-px bg-line-subtle mx-0.5 shrink-0" aria-hidden="true" />

          {/* Toggle PDF Night Reading / Soft Invert Filter */}
          {(() => {
            const nightMeta = getPdfNightModeButtonMeta(effectiveNightMode);
            return (
              <button
                type="button"
                onClick={handleToggleNightMode}
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  effectiveNightMode
                    ? 'bg-accent-soft text-accent-ink ring-1 ring-accent-border'
                    : 'text-ink-600 hover:bg-surface-subtle hover:text-ink-900'
                }`}
                title={nightMeta.title}
                aria-label={nightMeta.ariaLabel}
                aria-pressed={nightMeta.ariaPressed}
              >
                {nightMeta.icon === 'moon' ? (
                  <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </button>
            );
          })()}

          {/* Toggle PDF Outer-Margin Note Icons */}
          <button
            type="button"
            onClick={handleToggleNoteIcons}
            className={`p-1.5 rounded-md transition-colors cursor-pointer ${
              effectiveShowNoteIcons
                ? 'text-amber-600 dark:text-amber-400 hover:bg-amber-500/10'
                : 'text-ink-400 hover:bg-surface-subtle'
            }`}
            title={
              effectiveShowNoteIcons
                ? '隐藏 PDF 页边笔记图标（高亮仍保留）'
                : '显示 PDF 页边笔记图标'
            }
            aria-label={effectiveShowNoteIcons ? '隐藏 PDF 页边笔记图标' : '显示 PDF 页边笔记图标'}
          >
            <StickyNote className="w-3.5 h-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => {
              setSearchOpen((v) => {
                const next = !v;
                if (next) {
                  window.setTimeout(() => searchInputRef.current?.focus(), 20);
                } else {
                  setSearchQuery('');
                  setSearchHits([]);
                }
                return next;
              });
            }}
            className={`p-1.5 rounded-md transition-colors cursor-pointer ${
              searchOpen
                ? 'bg-accent-soft text-accent-ink'
                : 'hover:bg-surface-subtle text-ink-600 hover:text-ink-900'
            }`}
            title="全文搜索 (Ctrl+F)"
            aria-label="全文搜索"
          >
            <Search className="w-3.5 h-3.5" aria-hidden="true" />
          </button>

          <div className="h-4 w-px bg-line-subtle mx-0.5 shrink-0" aria-hidden="true" />

          <button
            type="button"
            onClick={() => applyButtonZoom(liveZoomRef.current - 0.15)}
            className="p-1 rounded-md hover:bg-surface-subtle text-ink-700 transition-colors cursor-pointer"
            title="缩小"
            aria-label="缩小"
          >
            <ZoomOut className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <span
            ref={zoomLabelRef}
            className="font-mono pp-tabular text-[11px] text-ink-600 w-10 text-center"
          >
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => applyButtonZoom(liveZoomRef.current + 0.15)}
            className="p-1 rounded-md hover:bg-surface-subtle text-ink-700 transition-colors cursor-pointer"
            title="放大"
            aria-label="放大"
          >
            <ZoomIn className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => applyButtonZoom(1, true)}
            className={`ml-0.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] border transition-colors cursor-pointer ${
              fitWidth && zoom === 1
                ? 'bg-accent-soft border-accent-border text-accent-ink font-medium'
                : 'bg-surface-panel border-line-subtle text-ink-600 hover:bg-surface-subtle hover:text-ink-900'
            }`}
            title="适应阅读栏宽度"
          >
            <Maximize2 className="w-3 h-3" aria-hidden="true" />
            <span>适宽</span>
          </button>
        </div>
      </div>

      {/* In-Document Search Bar (Ctrl+F) */}
      {searchOpen && (
        <div className="shrink-0 bg-surface-panel border-b border-line-subtle px-3 py-1.5 flex items-center gap-2 text-xs">
          <Search className="w-3.5 h-3.5 text-ink-400 shrink-0" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && searchHits.length > 0) {
                e.preventDefault();
                setActiveHitIdx((i) =>
                  e.shiftKey
                    ? i <= 0
                      ? searchHits.length - 1
                      : i - 1
                    : (i + 1) % searchHits.length
                );
              }
            }}
            placeholder="在 PDF 全文中搜索关键词（Enter 下一个，Esc 关闭）"
            aria-label="在 PDF 全文中搜索关键词"
            className="flex-1 min-w-0 bg-transparent text-xs text-ink-900 placeholder:text-ink-400 focus:outline-none"
          />
          <span className="font-mono pp-tabular text-[11px] text-ink-500 shrink-0">
            {searching
              ? '检索中...'
              : searchQuery.trim()
                ? searchHits.length > 0
                  ? `${activeHitIdx + 1}/${searchHits.length}`
                  : '0/0'
                : ''}
          </span>
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              disabled={searchHits.length === 0}
              onClick={() =>
                setActiveHitIdx((i) => (i <= 0 ? searchHits.length - 1 : i - 1))
              }
              className="p-0.5 rounded hover:bg-paper-100 dark:hover:bg-slate-800 disabled:opacity-35 text-ink-700 dark:text-slate-300"
              title="上一个匹配"
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={searchHits.length === 0}
              onClick={() =>
                setActiveHitIdx((i) => (i + 1) % searchHits.length)
              }
              className="p-0.5 rounded hover:bg-paper-100 dark:hover:bg-slate-800 disabled:opacity-35 text-ink-700 dark:text-slate-300"
              title="下一个匹配"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setSearchOpen(false);
                setSearchQuery('');
                setSearchHits([]);
              }}
              className="p-0.5 rounded hover:bg-paper-100 dark:hover:bg-slate-800 text-ink-500 dark:text-slate-400 ml-0.5"
              title="关闭搜索"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Active Highlight Info Strip */}
      {activeHighlight && (
        <div
          className={`shrink-0 ${toneStyle.stripBg} border-b ${toneStyle.stripBorder} px-3 py-1.5 flex items-center justify-between gap-2 text-xs`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Crosshair className={`w-3.5 h-3.5 ${toneStyle.stripIcon} shrink-0`} />
            <div className={`min-w-0 truncate ${toneStyle.stripText}`}>
              <span className="font-semibold">
                {activeHighlight.label || '原文溯源高亮'}
              </span>
              {focusedBlock ? (
                <span className="ml-1.5 font-mono text-[11px] opacity-75">
                  P.{focusedBlock.page} · {focusedBlock.block_id}
                </span>
              ) : targetHighlightPage ? (
                <span className="ml-1.5 font-mono text-[11px] opacity-75">
                  P.{targetHighlightPage}
                  {activeHighlight.quote ? ` · “${activeHighlight.quote.slice(0, 32)}...”` : ''}
                </span>
              ) : (
                <span className="ml-1.5 text-[11px] opacity-75">
                  （未命中坐标块{activeHighlight.quote ? `：“${activeHighlight.quote.slice(0, 36)}...”` : ''}）
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {resolvedHighlights.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    setFocusedAnchorIdx((i) =>
                      i <= 0 ? resolvedHighlights.length - 1 : i - 1
                    )
                  }
                  className={`p-0.5 rounded hover:bg-black/10 ${toneStyle.stripText}`}
                  title="上一处出处"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className={`font-mono text-[11px] px-1 ${toneStyle.stripText}`}>
                  {focusedAnchorIdx + 1}/{resolvedHighlights.length}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setFocusedAnchorIdx((i) => (i + 1) % resolvedHighlights.length)
                  }
                  className={`p-0.5 rounded hover:bg-black/10 ${toneStyle.stripText}`}
                  title="下一处出处"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClearHighlight}
              className={`p-0.5 rounded hover:bg-black/10 ml-1 ${toneStyle.stripText}`}
              title="取消高亮"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Region Snip Hint Strip */}
      {snipMode && (
        <div className="shrink-0 bg-indigo-50/95 dark:bg-indigo-950/70 border-b border-indigo-200/80 dark:border-indigo-500/35 px-3 py-1.5 flex items-center justify-between gap-2 text-xs text-indigo-900 dark:text-indigo-200">
          <div className="flex items-center gap-1.5 min-w-0">
            <Crop className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span className="truncate">
              在 PDF 页面上拖拽框选图表、表格或公式，松手后直接发送到「论文追问」
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setSnipMode(false);
              setSnipDraft(null);
            }}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/90 dark:bg-slate-800 border border-indigo-200 dark:border-indigo-500/40 text-[11px] font-medium text-indigo-700 dark:text-indigo-200 hover:bg-indigo-100/70 dark:hover:bg-slate-700 shrink-0"
          >
            <X className="w-3 h-3" />
            <span>退出 (Esc)</span>
          </button>
        </div>
      )}

      {/* Scrollable PDF Pages */}
      <div
        ref={scrollContainerRef}
        data-paperprism-pdf-area="true"
        onScroll={handleScroll}
        onMouseDown={handleViewportMouseDown}
        onMouseUp={handleViewportMouseUp}
        className={`flex-1 overflow-auto py-5 ${
          snipMode
            ? 'cursor-crosshair select-none'
            : interactionMode === 'pan'
              ? isPanning
                ? 'cursor-grabbing select-none'
                : 'cursor-grab select-none'
              : ''
        }`}
      >
        {loading && (
          <div className="h-full flex flex-col items-center justify-center gap-2 text-ink-500 text-xs py-20">
            <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
            <span>正在渲染论文 PDF...</span>
          </div>
        )}

        {error && (
          <div className="mx-auto max-w-sm rounded-xl bg-rose-50 border border-rose-200 p-4 text-xs text-rose-800 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">无法加载 PDF 原文</p>
              <p className="mt-1 text-rose-700">{error}</p>
            </div>
          </div>
        )}

        {!loading && !error && pdfDoc && (
          <div
            ref={pagesContentRef}
            style={{ paddingLeft: `${horizontalPad}px`, paddingRight: `${horizontalPad}px` }}
            className="w-fit min-w-full flex flex-col items-start space-y-5"
          >
            {Array.from({ length: numPages }, (_, idx) => idx + 1).map((pageNum) => (
              <PdfPageCanvas
                key={`${pdfUrl}-p${pageNum}`}
                pdfDoc={pdfDoc}
                pageNumber={pageNum}
                shouldRender={renderedPageSet.has(pageNum)}
                isVisiblePage={visiblePages.has(pageNum) || pageNum === currentPage}
                containerWidth={containerWidth}
                zoom={zoom}
                fitWidth={fitWidth}
                defaultAspectRatio={defaultAspectRatio}
                panMode={interactionMode === 'pan' || snipMode}
                snipMode={snipMode}
                snipBox={
                  snipDraft && snipDraft.page === pageNum
                    ? {
                        x: Math.min(snipDraft.startX, snipDraft.curX),
                        y: Math.min(snipDraft.startY, snipDraft.curY),
                        width: Math.abs(snipDraft.curX - snipDraft.startX),
                        height: Math.abs(snipDraft.curY - snipDraft.startY),
                      }
                    : null
                }
                renderQueue={renderQueue}
                textContentCache={pageTextContentCacheRef.current}
                pageHighlights={highlightsByPage.get(pageNum) ?? EMPTY_HIGHLIGHTS}
                focusedBlockId={focusedBlock?.block_id ?? null}
                highlightTargetPage={targetHighlightPage}
                highlightTone={highlightTone}
                highlightLabel={activeHighlight?.label}
                highlightQuote={activeHighlight?.quote}
                pageAnnotations={annotationsByPage.get(pageNum) ?? EMPTY_ANNOTATIONS}
                activeAnnotationId={activeAnnotationId}
                showNoteIcons={effectiveShowNoteIcons}
                nightMode={effectiveNightMode}
                onOpenAnnotationPopover={openAnnotationPopover}
                searchQuery={searchOpen ? searchQuery : ''}
                activeSearchHitIndexInPage={
                  activeSearchHit && activeSearchHit.page === pageNum
                    ? activeSearchHit.indexInPage
                    : null
                }
                onClearHighlight={onClearHighlight}
                registerHighlightEl={registerHighlightEl}
                registerAnnotationEl={registerAnnotationEl}
                registerPageEl={registerPageEl}
              />
            ))}
          </div>
        )}
      </div>

      {/* Margin Note Quick-Preview / Quick-Edit Popover */}
      {quickPopover && (() => {
        const ann = annotations.find((a) => a.id === quickPopover.annotationId);
        if (!ann) return null;
        const colorCfg = ANNOTATION_STYLE_MAP[quickPopover.colorDraft] ?? ANNOTATION_STYLE_MAP.yellow;
        return (
          <div
            ref={quickPopoverRef}
            style={{
              left: `${quickPopover.left}px`,
              top: `${quickPopover.top}px`,
            }}
            className="absolute z-40 w-[288px] max-w-[calc(100%-24px)] rounded-xl border border-paper-300/95 dark:border-slate-700 bg-white/98 dark:bg-slate-900/98 backdrop-blur-md shadow-2xl shadow-ink-900/20 dark:shadow-black/60 overflow-hidden text-xs"
          >
            {/* Header */}
            <div className="px-3 py-2 border-b border-paper-200/80 dark:border-slate-800 bg-paper-50/85 dark:bg-slate-800/70 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className={`w-2.5 h-2.5 rounded-full border shrink-0 ${colorCfg.swatch}`} />
                <span className="font-mono text-[10.5px] font-semibold text-ink-600 dark:text-slate-300">
                  P.{ann.page}
                </span>
                <span className="text-[11px] font-medium text-ink-500 dark:text-slate-400 truncate">
                  {ann.note.trim() ? '批注笔记' : ann.kind === 'bookmark' ? '页签' : '高亮摘录'}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {onSelectAnnotation && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuickPopover(null);
                      onSelectAnnotation(ann);
                    }}
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-500/20 transition-colors"
                    title="跳转到右侧批注笔记栏查看"
                  >
                    <span>在笔记栏查看</span>
                    <ExternalLink className="w-2.5 h-2.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setQuickPopover(null)}
                  className="p-0.5 rounded text-ink-400 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-200/70 dark:hover:bg-slate-700"
                  aria-label="关闭笔记浮窗"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="p-3 space-y-2.5">
              {ann.quote.trim() && (
                <blockquote className="pl-2.5 border-l-2 border-amber-400/80 text-[11.5px] text-ink-500 dark:text-slate-400 italic leading-relaxed line-clamp-3 break-words">
                  “{ann.quote.trim()}”
                </blockquote>
              )}

              {quickPopover.editing && onUpdateAnnotation ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10.5px] text-ink-500 dark:text-slate-400">颜色</span>
                    {ANNOTATION_COLORS.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        disabled={quickPopover.saving}
                        onClick={() =>
                          setQuickPopover((prev) => (prev ? { ...prev, colorDraft: c.id } : null))
                        }
                        title={c.label}
                        aria-label={`切换为${c.label}`}
                        className={`w-4 h-4 rounded-full border transition-transform ${c.swatch} ${
                          quickPopover.colorDraft === c.id
                            ? 'ring-2 ring-offset-1 ring-ink-700 dark:ring-slate-200 dark:ring-offset-slate-900 scale-110'
                            : 'opacity-75 hover:opacity-100'
                        }`}
                      />
                    ))}
                  </div>
                  <textarea
                    rows={3}
                    autoFocus
                    disabled={quickPopover.saving}
                    value={quickPopover.noteDraft}
                    onChange={(e) =>
                      setQuickPopover((prev) =>
                        prev ? { ...prev, noteDraft: e.target.value, error: null } : null
                      )
                    }
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                        e.preventDefault();
                        const nextNote = quickPopover.noteDraft.trim();
                        const nextColor = quickPopover.colorDraft;
                        setQuickPopover((prev) => (prev ? { ...prev, saving: true, error: null } : null));
                        Promise.resolve(
                          onUpdateAnnotation(ann.id, { note: nextNote, color: nextColor })
                        )
                          .then(() => {
                            setQuickPopover((prev) =>
                              prev ? { ...prev, saving: false, editing: false } : null
                            );
                          })
                          .catch((err) => {
                            setQuickPopover((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    saving: false,
                                    error: err instanceof Error ? err.message : '保存失败',
                                  }
                                : null
                            );
                          });
                      }
                    }}
                    placeholder="添加或编辑笔记（Ctrl+Enter 保存）..."
                    className="w-full rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50/70 dark:bg-slate-800/80 px-2.5 py-1.5 text-[12px] text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/35 resize-none"
                  />
                  {quickPopover.error && (
                    <p className="text-[11px] text-rose-600 dark:text-rose-400">{quickPopover.error}</p>
                  )}
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={quickPopover.saving}
                      onClick={() =>
                        setQuickPopover((prev) =>
                          prev
                            ? {
                                ...prev,
                                editing: false,
                                noteDraft: ann.note,
                                colorDraft: ann.color,
                                error: null,
                              }
                            : null
                        )
                      }
                      className="px-2 py-1 rounded-md text-[11px] text-ink-500 dark:text-slate-400 hover:bg-paper-100 dark:hover:bg-slate-800"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={quickPopover.saving}
                      onClick={() => {
                        const nextNote = quickPopover.noteDraft.trim();
                        const nextColor = quickPopover.colorDraft;
                        setQuickPopover((prev) => (prev ? { ...prev, saving: true, error: null } : null));
                        Promise.resolve(
                          onUpdateAnnotation(ann.id, { note: nextNote, color: nextColor })
                        )
                          .then(() => {
                            setQuickPopover((prev) =>
                              prev ? { ...prev, saving: false, editing: false } : null
                            );
                          })
                          .catch((err) => {
                            setQuickPopover((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    saving: false,
                                    error: err instanceof Error ? err.message : '保存失败',
                                  }
                                : null
                            );
                          });
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium disabled:opacity-50"
                    >
                      {quickPopover.saving && <Loader2 className="w-3 h-3 animate-spin" />}
                      <span>保存</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {ann.note.trim() ? (
                    <p className="text-[12.5px] leading-[1.65] text-ink-800 dark:text-slate-200 whitespace-pre-wrap break-words max-h-40 overflow-y-auto">
                      {ann.note.trim()}
                    </p>
                  ) : (
                    <p className="text-[11.5px] text-ink-400 dark:text-slate-500">
                      暂无笔记内容，点击下方可补充批注。
                    </p>
                  )}

                  {quickPopover.error && (
                    <p className="text-[11px] text-rose-600 dark:text-rose-400">{quickPopover.error}</p>
                  )}

                  <div className="pt-1.5 border-t border-paper-100 dark:border-slate-800 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1">
                      {onUpdateAnnotation &&
                        ANNOTATION_COLORS.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            disabled={quickPopover.saving || quickPopover.deleting}
                            onClick={() => {
                              if (c.id === ann.color) return;
                              setQuickPopover((prev) =>
                                prev ? { ...prev, colorDraft: c.id, saving: true, error: null } : null
                              );
                              Promise.resolve(onUpdateAnnotation(ann.id, { color: c.id }))
                                .then(() => {
                                  setQuickPopover((prev) =>
                                    prev ? { ...prev, saving: false } : null
                                  );
                                })
                                .catch((err) => {
                                  setQuickPopover((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          colorDraft: ann.color,
                                          saving: false,
                                          error: err instanceof Error ? err.message : '更新颜色失败',
                                        }
                                      : null
                                  );
                                });
                            }}
                            title={`切换为${c.label}`}
                            className={`w-3.5 h-3.5 rounded-full border transition-transform ${c.swatch} ${
                              ann.color === c.id
                                ? 'ring-2 ring-offset-1 ring-ink-700 dark:ring-slate-200 dark:ring-offset-slate-900 scale-110'
                                : 'opacity-70 hover:opacity-100'
                            }`}
                          />
                        ))}
                    </div>

                    <div className="flex items-center gap-1">
                      {onUpdateAnnotation && (
                        <button
                          type="button"
                          disabled={quickPopover.deleting}
                          onClick={() =>
                            setQuickPopover((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    editing: true,
                                    noteDraft: ann.note,
                                    colorDraft: ann.color,
                                    error: null,
                                  }
                                : null
                            )
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-ink-700 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>编辑</span>
                        </button>
                      )}
                      {onDeleteAnnotation && (
                        <button
                          type="button"
                          disabled={quickPopover.deleting}
                          onClick={() => {
                            setQuickPopover((prev) =>
                              prev ? { ...prev, deleting: true, error: null } : null
                            );
                            Promise.resolve(onDeleteAnnotation(ann.id))
                              .then(() => setQuickPopover(null))
                              .catch((err) => {
                                setQuickPopover((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        deleting: false,
                                        error: err instanceof Error ? err.message : '删除失败',
                                      }
                                    : null
                                );
                              });
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors disabled:opacity-50"
                        >
                          {quickPopover.deleting ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Trash2 className="w-3 h-3" />
                          )}
                          <span>删除</span>
                        </button>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        );
      })()}

      {/* Floating Selection Mini-Toolbar & Inline Highlight/Note Composer */}
      {selectionMenu && (
        <div
          ref={selectionToolbarRef}
          style={{
            left: `${selectionMenu.left}px`,
            top: `${selectionMenu.top}px`,
            transform: 'translateX(-50%)',
          }}
          className="absolute z-40 rounded-xl border border-paper-300/90 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-xl shadow-ink-900/15 dark:shadow-black/50 p-1 text-[11.5px]"
        >
          <div className="inline-flex items-center gap-0.5 select-none">
            {paperId && llmSettings && (
              <>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    void runSelectionExplain(
                      selectionMenu.text,
                      selectionMenu.page,
                      'explain',
                      selectionMenu.rects
                    )
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-500/20 transition-colors whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span>结合本文解释</span>
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    void runSelectionExplain(
                      selectionMenu.text,
                      selectionMenu.page,
                      'translate',
                      selectionMenu.rects
                    )
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 transition-colors whitespace-nowrap"
                >
                  <Languages className="w-3.5 h-3.5 shrink-0" />
                  <span>精准翻译</span>
                </button>
                <div className="w-px h-4 bg-paper-200 dark:bg-slate-700 mx-0.5" />
              </>
            )}

            {onCreateAnnotation && (
              <>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    setSelectionMenu((prev) => {
                      if (!prev) return null;
                      const nextOpen = !prev.annotating;
                      const rootH = viewerRootRef.current?.clientHeight ?? 600;
                      const rootW = viewerRootRef.current?.clientWidth ?? 520;
                      return {
                        ...prev,
                        annotating: nextOpen,
                        saveError: null,
                        left: nextOpen
                          ? Math.min(Math.max(prev.left, 162), Math.max(162, rootW - 162))
                          : prev.left,
                        top: nextOpen
                          ? Math.min(prev.top, Math.max(46, rootH - 210))
                          : prev.top,
                      };
                    })
                  }
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg font-medium transition-colors whitespace-nowrap ${
                    selectionMenu.annotating
                      ? 'bg-amber-100 dark:bg-amber-500/25 text-amber-900 dark:text-amber-200'
                      : 'text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-500/15'
                  }`}
                  title="高亮选中片段或记录批注笔记"
                >
                  <Highlighter className="w-3.5 h-3.5 shrink-0" />
                  <span>高亮 / 笔记</span>
                </button>
                <div className="w-px h-4 bg-paper-200 dark:bg-slate-700 mx-0.5" />
              </>
            )}

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={async () => {
                const ok = await copyTextReliable(selectionMenu.text);
                if (ok) {
                  setSelectionMenu((prev) => (prev ? { ...prev, copied: true } : null));
                  window.setTimeout(() => setSelectionMenu(null), 700);
                }
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-ink-700 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              {selectionMenu.copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="text-emerald-600 dark:text-emerald-400">已复制</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>复制</span>
                </>
              )}
            </button>
          </div>

          {selectionMenu.annotating && onCreateAnnotation && (
            <div className="mt-1.5 pt-2 px-1.5 pb-1 border-t border-paper-200 dark:border-slate-700/80 w-[300px] max-w-[calc(100vw-32px)] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-[10.5px] text-ink-500 dark:text-slate-400">颜色</span>
                  {ANNOTATION_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      disabled={selectionMenu.saving}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setAnnotationColor(c.id)}
                      title={c.label}
                      aria-label={`选择${c.label}高亮`}
                      className={`w-4 h-4 rounded-full border transition-transform ${c.swatch} ${
                        annotationColor === c.id
                          ? 'ring-2 ring-offset-1 ring-ink-700 dark:ring-slate-200 dark:ring-offset-slate-900 scale-110'
                          : 'opacity-75 hover:opacity-100'
                      }`}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  disabled={selectionMenu.saving}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void handleSaveSelectionAnnotation('highlight', '')}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-300/80 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/15 hover:bg-amber-100 dark:hover:bg-amber-500/25 text-[10.5px] font-medium text-amber-800 dark:text-amber-200 disabled:opacity-50 transition-colors"
                >
                  <Highlighter className="w-3 h-3" />
                  <span>仅高亮</span>
                </button>
              </div>

              <textarea
                rows={2}
                value={selectionMenu.noteDraft}
                disabled={selectionMenu.saving}
                autoFocus
                onChange={(e) =>
                  setSelectionMenu((prev) =>
                    prev ? { ...prev, noteDraft: e.target.value, saveError: null } : null
                  )
                }
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    e.preventDefault();
                    const note = selectionMenu.noteDraft.trim();
                    void handleSaveSelectionAnnotation(note ? 'note' : 'highlight', note);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setSelectionMenu(null);
                  }
                }}
                placeholder="写下你的理解或批注（可选，Ctrl+Enter 保存）..."
                className="w-full rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50/70 dark:bg-slate-800/80 px-2 py-1.5 text-[11px] text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/35 resize-none"
              />

              {selectionMenu.saveError && (
                <p className="text-[10.5px] text-rose-600 dark:text-rose-400">
                  {selectionMenu.saveError}
                </p>
              )}

              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-ink-400 dark:text-slate-500 truncate">
                  {selectionMenu.page ? `P.${selectionMenu.page}` : ''} · “{selectionMenu.text.slice(0, 22)}
                  {selectionMenu.text.length > 22 ? '…' : ''}”
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={selectionMenu.saving}
                    onClick={() => setSelectionMenu(null)}
                    className="px-2 py-0.5 rounded-md text-[10.5px] text-ink-500 dark:text-slate-400 hover:bg-paper-100 dark:hover:bg-slate-800"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={selectionMenu.saving}
                    onClick={() => {
                      const note = selectionMenu.noteDraft.trim();
                      void handleSaveSelectionAnnotation(note ? 'note' : 'highlight', note);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[10.5px] font-medium disabled:opacity-50 transition-colors"
                  >
                    {selectionMenu.saving ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <StickyNote className="w-3 h-3" />
                    )}
                    <span>{selectionMenu.noteDraft.trim() ? '保存笔记' : '保存高亮'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Floating Explain / Translate Result Card (corner-anchored, non-blocking) */}
      {explainCard?.open && (
        <div className="absolute right-3 top-12 z-40 w-[min(420px,calc(100%-24px))] max-h-[60%] rounded-2xl border border-paper-300/90 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-2xl shadow-ink-900/20 dark:shadow-black/60 flex flex-col overflow-hidden">
          {/* Card Header */}
          <div className="shrink-0 px-3.5 py-2.5 border-b border-paper-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-paper-50/80 dark:bg-slate-900">
            <div className="flex items-center gap-1.5 min-w-0">
              {explainCard.mode === 'translate' ? (
                <Languages className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
              )}
              <span className="text-xs font-semibold text-ink-900 dark:text-slate-100 truncate">
                {explainCard.mode === 'translate' ? '划词精准翻译' : '结合本文即时解释'}
              </span>
              {explainCard.page && (
                <span className="px-1.5 py-0.5 rounded bg-paper-200/70 dark:bg-slate-800 font-mono text-[10px] text-ink-600 dark:text-slate-400 shrink-0">
                  P.{explainCard.page}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                disabled={explainCard.loading}
                onClick={() =>
                  void runSelectionExplain(
                    explainCard.selectedText,
                    explainCard.page,
                    explainCard.mode === 'explain' ? 'translate' : 'explain',
                    explainCard.rects
                  )
                }
                className="px-2 py-0.5 rounded-md border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-[10.5px] font-medium text-ink-700 dark:text-slate-300 disabled:opacity-45 transition-colors"
                title="切换解释/翻译模式"
              >
                {explainCard.mode === 'explain' ? '切至翻译' : '切至解释'}
              </button>

              {explainCard.answer && !explainCard.loading && (
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyTextReliable(explainCard.answer);
                    if (ok) {
                      setExplainCard((prev) => (prev ? { ...prev, copied: true } : null));
                      window.setTimeout(() => {
                        setExplainCard((prev) => (prev ? { ...prev, copied: false } : null));
                      }, 1600);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-[10.5px] text-ink-700 dark:text-slate-300 transition-colors"
                  title="复制结果"
                >
                  {explainCard.copied ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                      <span className="text-emerald-600 dark:text-emerald-400">已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>复制</span>
                    </>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={handleCloseExplainCard}
                className="p-1 rounded-md text-ink-400 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
                title="关闭浮卡"
                aria-label="关闭解释浮卡"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Selected Excerpt Strip */}
          <div className="shrink-0 px-3.5 py-2 bg-paper-50/60 dark:bg-slate-800/60 border-b border-paper-100 dark:border-slate-800 text-[11px] text-ink-500 dark:text-slate-400 italic line-clamp-2">
            “{explainCard.selectedText}”
          </div>

          {/* Result Body */}
          <div className="flex-1 overflow-y-auto px-3.5 py-3">
            {explainCard.loading ? (
              <div className="flex items-center justify-between gap-2 py-3 text-xs text-indigo-700 dark:text-indigo-300">
                <div className="flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>
                    {explainCard.mode === 'translate'
                      ? '正在结合学术语境精准翻译...'
                      : '正在结合本文上下文解析选中内容...'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleCancelExplain}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-500/20 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 text-[11px] font-medium hover:bg-rose-100 dark:hover:bg-rose-500/30 transition-colors shrink-0"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  <span>取消</span>
                </button>
              </div>
            ) : explainCard.error ? (
              <div className="space-y-2.5 text-xs">
                <div className="flex items-start gap-2 text-rose-700 dark:text-rose-300">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-semibold">{explainCard.error.title}</div>
                    <p className="text-[11.5px] opacity-90">{explainCard.error.message}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {explainCard.error.action === 'open_settings' && onOpenSettings && (
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium"
                    >
                      <KeyRound className="w-3 h-3" />
                      <span>配置 API Key</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void runSelectionExplain(
                        explainCard.selectedText,
                        explainCard.page,
                        explainCard.mode,
                        explainCard.rects
                      )
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-700 dark:text-slate-200 text-[11px] font-medium"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>重试</span>
                  </button>
                </div>
              </div>
            ) : (
              <RichMathMarkdown content={explainCard.answer} />
            )}
          </div>

          {/* Quick Close-Loop Action Footer: Save as Annotation / Add to Glossary */}
          {!explainCard.loading && (onCreateAnnotation || onAddTerm) && (
            <div className="shrink-0 px-3.5 py-2 border-t border-paper-200 dark:border-slate-800 bg-paper-50/85 dark:bg-slate-900/95 space-y-1.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {onCreateAnnotation && explainCard.answer && !explainCard.error && (
                    <button
                      type="button"
                      disabled={explainCard.savingNote}
                      onClick={async () => {
                        const snapshot = explainCard;
                        setExplainCard((prev) =>
                          prev
                            ? { ...prev, savingNote: true, saveNoteError: null }
                            : null
                        );
                        try {
                          await onCreateAnnotation({
                            page: Math.max(1, snapshot.page ?? currentPage),
                            quote: snapshot.selectedText,
                            note: snapshot.answer.trim(),
                            color: annotationColor,
                            kind: snapshot.rects.length > 0 ? 'highlight' : 'note',
                            rects: snapshot.rects,
                          });
                          setExplainCard((prev) =>
                            prev && prev.selectedText === snapshot.selectedText
                              ? { ...prev, savingNote: false, savedNote: true, saveNoteError: null }
                              : prev
                          );
                        } catch (err) {
                          const diag = normalizeErrorDiagnostic(err, {
                            defaultTitle: '存为批注失败',
                          });
                          setExplainCard((prev) =>
                            prev && prev.selectedText === snapshot.selectedText
                              ? {
                                  ...prev,
                                  savingNote: false,
                                  saveNoteError: diag.message || diag.title,
                                }
                              : prev
                          );
                        }
                      }}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors disabled:opacity-50 ${
                        explainCard.savedNote
                          ? 'bg-emerald-50 dark:bg-emerald-500/20 border-emerald-300 dark:border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                          : 'bg-white dark:bg-slate-800 border-paper-300 dark:border-slate-700 text-ink-800 dark:text-slate-200 hover:bg-amber-50 dark:hover:bg-amber-500/15 hover:border-amber-300 dark:hover:border-amber-500/40 hover:text-amber-800 dark:hover:text-amber-200'
                      }`}
                      title={`将划词原文与当前${explainCard.mode === 'translate' ? '翻译' : '解释'}存为第 ${explainCard.page ?? currentPage} 页批注`}
                    >
                      {explainCard.savingNote ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>保存中…</span>
                        </>
                      ) : explainCard.savedNote ? (
                        <>
                          <Check className="w-3 h-3" />
                          <span>已存批注</span>
                        </>
                      ) : (
                        <>
                          <StickyNote className="w-3 h-3" />
                          <span>存为批注</span>
                        </>
                      )}
                    </button>
                  )}

                  {onAddTerm && explainCard.selectedText.trim() && (
                    <button
                      type="button"
                      disabled={explainCard.addingTerm}
                      onClick={async () => {
                        const snapshotText = explainCard.selectedText.trim();
                        setExplainCard((prev) =>
                          prev
                            ? { ...prev, addingTerm: true, addTermError: null }
                            : null
                        );
                        try {
                          await onAddTerm(snapshotText.slice(0, 120));
                          setExplainCard((prev) =>
                            prev && prev.selectedText.trim() === snapshotText
                              ? { ...prev, addingTerm: false, addedTerm: true, addTermError: null }
                              : prev
                          );
                        } catch (err) {
                          const diag = normalizeErrorDiagnostic(err, {
                            defaultTitle: '加入术语失败',
                          });
                          setExplainCard((prev) =>
                            prev && prev.selectedText.trim() === snapshotText
                              ? {
                                  ...prev,
                                  addingTerm: false,
                                  addTermError: diag.message || diag.title,
                                }
                              : prev
                          );
                        }
                      }}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors disabled:opacity-50 ${
                        explainCard.addedTerm
                          ? 'bg-emerald-50 dark:bg-emerald-500/20 border-emerald-300 dark:border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                          : 'bg-white dark:bg-slate-800 border-paper-300 dark:border-slate-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-500/20 hover:border-indigo-300 dark:hover:border-indigo-500/45'
                      }`}
                      title={
                        explainCard.selectedText.trim().length > 120
                          ? '将截取前 120 个字符加入术语与符号抽屉（建议选中核心术语词组）'
                          : '将该词条通过 AI 补漏加入右侧术语与符号抽屉'
                      }
                    >
                      {explainCard.addingTerm ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>加入中…</span>
                        </>
                      ) : explainCard.addedTerm ? (
                        <>
                          <Check className="w-3 h-3" />
                          <span>已加术语</span>
                        </>
                      ) : (
                        <>
                          <PlusCircle className="w-3 h-3" />
                          <span>加入术语</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
                <span className="text-[10px] font-mono text-ink-400 dark:text-slate-500 shrink-0">
                  {explainCard.page ? `P.${explainCard.page}` : `P.${currentPage}`}
                </span>
              </div>

              {(explainCard.saveNoteError || explainCard.addTermError) && (
                <p className="text-[10.5px] text-rose-600 dark:text-rose-400 leading-snug break-words">
                  {explainCard.saveNoteError || explainCard.addTermError}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
