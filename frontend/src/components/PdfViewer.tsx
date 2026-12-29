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
  Crosshair,
  Hand,
  Highlighter,
  KeyRound,
  Languages,
  Loader2,
  Maximize2,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  StickyNote,
  TextCursorInput,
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
  deoverlapVerticalLineRects,
  extractPdfSelection,
  findAllSearchMatchesInTextLayer,
  findQuoteRectsInTextLayer,
  normalizeSearchText,
  type NormalizedRect,
} from '../utils/pdfTextMatch';
import { copyTextReliable } from './ContextMenu';
import { RichMathMarkdown } from './PaperChatPanel';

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

interface QueuedRenderJob {
  pageNumber: number;
  run: (registerCancel: (fn: () => void) => void) => Promise<void>;
}

/**
 * Serialized, viewport-priority PDF HiDPI render scheduler.
 * Renders the page closest to the current viewport FIRST, one page at a time
 * (yielding an animation frame between pages), and immediately cancels any
 * in-flight offscreen render when a new GPU wheel-zoom gesture starts.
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
          if (dist < bestDist) {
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

        // Yield 1 animation frame between pages so user scroll/zoom stays responsive at 60fps
        await new Promise<void>((resolve) => {
          window.requestAnimationFrame(() => resolve());
        });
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
  badge: string;
  badgeActive: string;
}> = [
  {
    id: 'yellow',
    label: '黄色',
    swatch: 'bg-amber-300 border-amber-500',
    rectIdle: 'bg-amber-300/40 border-b border-amber-400/70',
    rectActive: 'bg-amber-300/60 ring-2 ring-amber-500/85 border-b border-amber-500',
    badge: 'bg-amber-400/95 text-amber-950 border-amber-500/80 hover:bg-amber-400',
    badgeActive: 'bg-amber-500 text-white border-amber-600 ring-2 ring-amber-300',
  },
  {
    id: 'green',
    label: '绿色',
    swatch: 'bg-emerald-300 border-emerald-500',
    rectIdle: 'bg-emerald-300/35 border-b border-emerald-500/65',
    rectActive: 'bg-emerald-300/55 ring-2 ring-emerald-500/85 border-b border-emerald-600',
    badge: 'bg-emerald-400/95 text-emerald-950 border-emerald-500/80 hover:bg-emerald-400',
    badgeActive: 'bg-emerald-600 text-white border-emerald-700 ring-2 ring-emerald-300',
  },
  {
    id: 'blue',
    label: '蓝色',
    swatch: 'bg-sky-300 border-sky-500',
    rectIdle: 'bg-sky-300/35 border-b border-sky-500/65',
    rectActive: 'bg-sky-300/55 ring-2 ring-sky-500/85 border-b border-sky-600',
    badge: 'bg-sky-400/95 text-sky-950 border-sky-500/80 hover:bg-sky-400',
    badgeActive: 'bg-sky-600 text-white border-sky-700 ring-2 ring-sky-300',
  },
  {
    id: 'pink',
    label: '粉色',
    swatch: 'bg-rose-300 border-rose-500',
    rectIdle: 'bg-rose-300/35 border-b border-rose-400/70',
    rectActive: 'bg-rose-300/55 ring-2 ring-rose-500/85 border-b border-rose-500',
    badge: 'bg-rose-400/95 text-rose-950 border-rose-500/80 hover:bg-rose-400',
    badgeActive: 'bg-rose-600 text-white border-rose-700 ring-2 ring-rose-300',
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

interface PdfPageCanvasProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  shouldRender: boolean;
  containerWidth: number;
  zoom: number;
  fitWidth: boolean;
  defaultAspectRatio: number;
  panMode: boolean;
  renderQueue: PdfRenderQueue;
  pageHighlights: PdfBlock[];
  focusedBlockId: string | null;
  highlightTargetPage: number | null;
  highlightTone: HighlightTone;
  highlightLabel?: string;
  highlightQuote?: string;
  pageAnnotations: PaperAnnotation[];
  activeAnnotationId: string | null;
  onSelectAnnotation?: (annotation: PaperAnnotation) => void;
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
  containerWidth,
  zoom,
  fitWidth,
  defaultAspectRatio,
  panMode,
  renderQueue,
  pageHighlights,
  focusedBlockId,
  highlightTargetPage,
  highlightTone,
  highlightLabel,
  highlightQuote,
  pageAnnotations,
  activeAnnotationId,
  onSelectAnnotation,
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
  const [renderedZoom, setRenderedZoom] = useState(zoom);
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

          const dpr = Math.min(window.devicePixelRatio || 1, 2);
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
          if (cancelled || unmounted) return;

          const visibleCanvas = canvasRef.current;
          if (visibleCanvas) {
            visibleCanvas.width = offscreen.width;
            visibleCanvas.height = offscreen.height;
            const vCtx = visibleCanvas.getContext('2d');
            if (vCtx) {
              vCtx.setTransform(1, 0, 0, 1, 0, 0);
              vCtx.drawImage(offscreen, 0, 0);
            }
            setRenderedZoom(zoom);
            setHasPainted(true);
            setRenderError(null);
          }

          const textContainer = textLayerRef.current;
          if (textContainer) {
            try {
              textContainer.innerHTML = '';
              textContainer.style.setProperty('--scale-factor', String(viewport.scale));
              const textContent = await page.getTextContent();
              if (cancelled || unmounted) return;

              textLayerInstance = new pdfjsLib.TextLayer({
                textContentSource: textContent,
                container: textContainer,
                viewport,
              });
              await textLayerInstance.render();
              if (!cancelled && !unmounted) {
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
  }, [pdfDoc, pageNumber, shouldRender, containerWidth, zoom, fitWidth, renderQueue, retryNonce]);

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

  const textLayerScaleRatio = renderedZoom > 0 ? zoom / renderedZoom : 1;

  return (
    <div
      ref={(el) => registerPageEl(pageNumber, el)}
      data-page-number={pageNumber}
      className="relative bg-white shadow-md shadow-ink-900/10 ring-1 ring-paper-300/80 rounded-sm shrink-0"
      style={{ width: `${displaySize.width}px`, height: `${displaySize.height}px` }}
    >
      {shouldRender ? (
        <>
          <canvas ref={canvasRef} className="block w-full h-full rounded-sm" />
          <div
            ref={textLayerRef}
            style={
              Math.abs(textLayerScaleRatio - 1) > 0.004
                ? { transform: `scale(${textLayerScaleRatio})`, transformOrigin: '0 0' }
                : undefined
            }
            className={`pdf-text-layer ${panMode ? 'pointer-events-none select-none' : ''}`}
          />
          {!hasPainted && !renderError && (
            <div className="pointer-events-none absolute inset-0 z-[6] flex items-center justify-center gap-1.5 text-[11px] font-mono text-ink-400 bg-white/80">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-500" />
              <span>正在渲染第 {pageNumber} 页...</span>
            </div>
          )}
          {renderError && (
            <div className="absolute inset-0 z-[22] flex flex-col items-center justify-center gap-2 p-4 bg-white/95 text-center">
              <AlertCircle className="w-5 h-5 text-rose-500" />
              <p className="text-xs font-medium text-ink-800">第 {pageNumber} 页渲染失败</p>
              <p className="text-[11px] text-ink-500 max-w-xs break-words">{renderError}</p>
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

      {/* Saved User Annotations Highlight Layer (sits above canvas & below TextLayer so text stays selectable) */}
      {pageAnnotations.length > 0 && (
        <div className="pointer-events-none absolute inset-0 z-[4]">
          {pageAnnotations.map((ann) => {
            if (!ann.rects || ann.rects.length === 0) return null;
            const style = ANNOTATION_STYLE_MAP[ann.color] ?? ANNOTATION_STYLE_MAP.yellow;
            const isActive = ann.id === activeAnnotationId;
            return ann.rects.map((r, rIdx) => (
              <div
                key={`ann-${ann.id}-${rIdx}`}
                ref={
                  rIdx === 0
                    ? (el) => registerAnnotationEl(ann.id, el)
                    : undefined
                }
                onClick={
                  panMode && onSelectAnnotation
                    ? (e) => {
                        e.stopPropagation();
                        onSelectAnnotation(ann);
                      }
                    : undefined
                }
                style={{
                  left: `${Math.max(0, Math.min(1, r.x)) * 100}%`,
                  top: `${Math.max(0, Math.min(1, r.y)) * 100}%`,
                  width: `${Math.max(0.005, Math.min(1, r.width)) * 100}%`,
                  height: `${Math.max(0.006, Math.min(1, r.height)) * 100}%`,
                }}
                title={ann.note.trim() ? `${ann.note.trim()}` : ann.quote || '已保存高亮'}
                className={`pdf-annotation-rect absolute rounded-[2px] transition-all ${
                  isActive ? style.rectActive : style.rectIdle
                } ${panMode && onSelectAnnotation ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none'}`}
              />
            ));
          })}
        </div>
      )}

      {/* Saved User Annotations Interactive Note & Page-Note Badges */}
      {pageAnnotations.length > 0 && (
        <div className="pointer-events-none absolute inset-0 z-[17]">
          {/* Inline note badges anchored to highlighted rects */}
          {pageAnnotations.map((ann) => {
            if (!ann.rects || ann.rects.length === 0) return null;
            const hasNote = ann.note.trim().length > 0;
            const isActive = ann.id === activeAnnotationId;
            if (!hasNote && !isActive) return null;
            const style = ANNOTATION_STYLE_MAP[ann.color] ?? ANNOTATION_STYLE_MAP.yellow;
            const firstRect = ann.rects[0];
            const rightPct = Math.min(97, (firstRect.x + firstRect.width) * 100);
            const topPct = Math.max(0.5, firstRect.y * 100 - 0.6);
            return (
              <button
                key={`ann-badge-${ann.id}`}
                type="button"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectAnnotation?.(ann);
                }}
                style={{
                  left: `calc(${rightPct}% + 2px)`,
                  top: `${topPct}%`,
                }}
                title={hasNote ? `笔记：${ann.note.trim()}` : ann.quote || '查看标注'}
                aria-label={hasNote ? `查看笔记：${ann.note.trim()}` : '查看高亮标注'}
                className={`pointer-events-auto absolute -translate-y-1/4 inline-flex items-center justify-center w-4 h-4 rounded-full border shadow-sm transition-transform hover:scale-110 ${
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
          {pageAnnotations.some((ann) => !ann.rects || ann.rects.length === 0) && (
            <div className="pointer-events-auto absolute top-2 left-2 flex flex-wrap items-center gap-1 max-w-[75%]">
              {pageAnnotations
                .filter((ann) => !ann.rects || ann.rects.length === 0)
                .map((ann) => {
                  const style = ANNOTATION_STYLE_MAP[ann.color] ?? ANNOTATION_STYLE_MAP.yellow;
                  const isActive = ann.id === activeAnnotationId;
                  const label =
                    ann.note.trim() || ann.quote.trim() || (ann.kind === 'bookmark' ? '页签' : '页级笔记');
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
                          onSelectAnnotation?.(ann);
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

export function PdfViewer({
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
  const explainAbortRef = useRef<AbortController | null>(null);
  const selectionToolbarRef = useRef<HTMLDivElement | null>(null);
  const isSelectingInPdfRef = useRef(false);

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
    loading: boolean;
    answer: string;
    error: ErrorDiagnostic | null;
    copied: boolean;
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

      pageElsRef.current.forEach((el, pNum) => {
        const r = el.getBoundingClientRect();
        if (clientY >= r.top && clientY <= r.bottom) {
          targetPageNum = pNum;
          targetEl = el;
          bestDist = 0;
          return;
        }
        const dist = Math.min(Math.abs(clientY - r.top), Math.abs(clientY - r.bottom));
        if (dist < bestDist) {
          bestDist = dist;
          targetPageNum = pNum;
          targetEl = el;
        }
      });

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

    const pageRect = pageEl.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const curScreenX = pageRect.left - containerRect.left + anchor.relX * pageRect.width;
    const curScreenY = pageRect.top - containerRect.top + anchor.relY * pageRect.height;

    container.scrollLeft = Math.max(0, container.scrollLeft + (curScreenX - anchor.screenOffsetX));
    container.scrollTop = Math.max(0, container.scrollTop + (curScreenY - anchor.screenOffsetY));
  }, [zoom, containerWidth, fitWidth]);

  // Clear GPU transform cleanly and commit final zoom to React state
  const commitGpuZoom = useCallback(() => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }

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

  // Reset explain card and selection toolbar when switching PDF
  useEffect(() => {
    explainAbortRef.current?.abort();
    explainAbortRef.current = null;
    setSelectionMenu(null);
    setExplainCard(null);
  }, [pdfUrl]);

  const runSelectionExplain = useCallback(
    async (selectedText: string, page: number | null, mode: ExplainSelectionMode) => {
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
        loading: true,
        answer: '',
        error: null,
        copied: false,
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
  const onSelectAnnotationRef = useRef(onSelectAnnotation);
  onSelectAnnotationRef.current = onSelectAnnotation;

  const capturePdfSelection = useCallback(
    (clickPoint?: { clientX: number; clientY: number }) => {
      if (interactionMode !== 'select') {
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
          // In select mode, a plain click inside a saved annotation rect still selects that annotation
          if (clickPoint && onSelectAnnotationRef.current && annotationsRef.current.length > 0) {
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
                  onSelectAnnotationRef.current(matched);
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
    [interactionMode]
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
      content.style.transform = `scale(${ratio})`;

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

      // Commit once ~220ms after wheel gesture settles
      if (commitTimerRef.current !== null) {
        window.clearTimeout(commitTimerRef.current);
      }
      commitTimerRef.current = window.setTimeout(() => {
        commitGpuZoom();
      }, 220);
    };

    container.addEventListener('wheel', onWheel, { passive: false });
    return () => container.removeEventListener('wheel', onWheel);
  }, [interactionMode, capturePageAnchorAt, commitGpuZoom, renderQueue]);

  const handleViewportMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (interactionMode === 'select' && e.button === 0) {
      isSelectingInPdfRef.current = true;
    }
    const allowPan =
      (interactionMode === 'pan' && e.button === 0) ||
      (interactionMode === 'select' && e.button === 1);
    if (!allowPan) return;

    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input')) return;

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
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width && width > 100) {
        const rounded = Math.floor(width);
        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          setContainerWidth((prev) => (Math.abs(prev - rounded) >= 4 ? rounded : prev));
        }, 70);
      }
    });
    observer.observe(el);
    setContainerWidth(Math.floor(el.clientWidth || 520));
    return () => {
      if (timer !== null) window.clearTimeout(timer);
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
    const addWindow = (p: number) => {
      for (let d = -2; d <= 2; d += 1) {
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
  }, [visiblePages, currentPage, targetHighlightPage, activeAnnotation, activeSearchHit, numPages]);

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
      className="relative h-full min-w-0 flex flex-col bg-paper-100/80 dark:bg-slate-950 overflow-hidden"
    >
      {/* PDF Toolbar */}
      <div className="h-10 shrink-0 px-3 bg-white/95 dark:bg-slate-900 border-b border-paper-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => jumpToPage(currentPage - 1)}
            disabled={currentPage <= 1 || numPages <= 0}
            className="p-1 rounded hover:bg-paper-100 dark:hover:bg-slate-800 disabled:opacity-35 text-ink-700 dark:text-slate-300"
            title="上一页"
            aria-label="上一页"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          {numPages > 0 ? (
            <div className="inline-flex items-center gap-1 px-0.5 font-mono text-[11px] text-ink-700 dark:text-slate-300">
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
                className="w-9 h-6 px-1 text-center font-mono text-[11px] rounded border border-paper-200 dark:border-slate-700 bg-paper-50/70 dark:bg-slate-800/80 text-ink-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/40 transition-colors"
              />
              <span className="text-ink-400 dark:text-slate-500 select-none">/</span>
              <span className="select-none">{numPages}</span>
            </div>
          ) : (
            <span className="font-mono text-[11px] text-ink-700 dark:text-slate-300 px-1.5">
              —
            </span>
          )}
          <button
            type="button"
            onClick={() => jumpToPage(currentPage + 1)}
            disabled={currentPage >= numPages || numPages <= 0}
            className="p-1 rounded hover:bg-paper-100 dark:hover:bg-slate-800 disabled:opacity-35 text-ink-700 dark:text-slate-300"
            title="下一页"
            aria-label="下一页"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1">
          {/* Pan/Zoom vs Select-Text Mode Switch */}
          <div
            className="inline-flex items-center rounded-md border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 p-0.5 mr-1"
            title={
              interactionMode === 'pan'
                ? '当前：手型模式（滚轮平滑缩放论文，左键拖拽平移）'
                : '当前：划词模式（滚轮翻页，左键划词复制，Ctrl+滚轮缩放，中键拖拽）'
            }
          >
            <button
              type="button"
              onClick={() => setInteractionMode('pan')}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] font-medium transition-colors ${
                interactionMode === 'pan'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-ink-600 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-700'
              }`}
              title="手型模式：滚轮缩放 + 左键拖拽平移"
            >
              <Hand className="w-3 h-3" />
              <span className="hidden xl:inline">拖拽缩放</span>
            </button>
            <button
              type="button"
              onClick={() => setInteractionMode('select')}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] font-medium transition-colors ${
                interactionMode === 'select'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-ink-600 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-700'
              }`}
              title="划词模式：左键划词复制 + 滚轮翻页（Ctrl+滚轮缩放）"
            >
              <TextCursorInput className="w-3 h-3" />
              <span className="hidden xl:inline">划词</span>
            </button>
          </div>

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
            className={`p-1 rounded transition-colors mr-1 ${
              searchOpen
                ? 'bg-indigo-100 dark:bg-indigo-500/25 text-indigo-700 dark:text-indigo-300'
                : 'hover:bg-paper-100 dark:hover:bg-slate-800 text-ink-600 dark:text-slate-300'
            }`}
            title="全文搜索 (Ctrl+F)"
          >
            <Search className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => applyButtonZoom(liveZoomRef.current - 0.15)}
            className="p-1 rounded hover:bg-paper-100 dark:hover:bg-slate-800 text-ink-700 dark:text-slate-300"
            title="缩小"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span
            ref={zoomLabelRef}
            className="font-mono text-[11px] text-ink-600 dark:text-slate-400 w-10 text-center"
          >
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => applyButtonZoom(liveZoomRef.current + 0.15)}
            className="p-1 rounded hover:bg-paper-100 dark:hover:bg-slate-800 text-ink-700 dark:text-slate-300"
            title="放大"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => applyButtonZoom(1, true)}
            className={`ml-1 inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] border transition-colors ${
              fitWidth && zoom === 1
                ? 'bg-paper-100 dark:bg-slate-800 border-paper-300 dark:border-slate-600 text-ink-900 dark:text-slate-100 font-medium'
                : 'bg-white dark:bg-slate-900 border-paper-200 dark:border-slate-700 text-ink-600 dark:text-slate-300 hover:bg-paper-50 dark:hover:bg-slate-800'
            }`}
            title="适应阅读栏宽度"
          >
            <Maximize2 className="w-3 h-3" />
            <span>适宽</span>
          </button>
        </div>
      </div>

      {/* In-Document Search Bar (Ctrl+F) */}
      {searchOpen && (
        <div className="shrink-0 bg-white dark:bg-slate-900 border-b border-paper-200 dark:border-slate-800 px-3 py-1.5 flex items-center gap-2 text-xs">
          <Search className="w-3.5 h-3.5 text-ink-400 dark:text-slate-500 shrink-0" />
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
            className="flex-1 min-w-0 bg-transparent text-xs text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:outline-none"
          />
          <span className="font-mono text-[11px] text-ink-500 dark:text-slate-400 shrink-0">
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

      {/* Scrollable PDF Pages */}
      <div
        ref={scrollContainerRef}
        data-paperlens-pdf-area="true"
        onScroll={handleScroll}
        onMouseDown={handleViewportMouseDown}
        onMouseUp={handleViewportMouseUp}
        className={`flex-1 overflow-auto py-5 ${
          interactionMode === 'pan'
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
                containerWidth={containerWidth}
                zoom={zoom}
                fitWidth={fitWidth}
                defaultAspectRatio={defaultAspectRatio}
                panMode={interactionMode === 'pan'}
                renderQueue={renderQueue}
                pageHighlights={highlightsByPage.get(pageNum) ?? EMPTY_HIGHLIGHTS}
                focusedBlockId={focusedBlock?.block_id ?? null}
                highlightTargetPage={targetHighlightPage}
                highlightTone={highlightTone}
                highlightLabel={activeHighlight?.label}
                highlightQuote={activeHighlight?.quote}
                pageAnnotations={annotationsByPage.get(pageNum) ?? EMPTY_ANNOTATIONS}
                activeAnnotationId={activeAnnotationId}
                onSelectAnnotation={onSelectAnnotation}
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
                    void runSelectionExplain(selectionMenu.text, selectionMenu.page, 'explain')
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
                    void runSelectionExplain(selectionMenu.text, selectionMenu.page, 'translate')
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
                    explainCard.mode === 'explain' ? 'translate' : 'explain'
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
                        explainCard.mode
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
        </div>
      )}
    </div>
  );
}
