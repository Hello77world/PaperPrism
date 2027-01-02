import { Fragment, memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUp,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Coins,
  Copy,
  Crosshair,
  FileText,
  History,
  ImagePlus,
  KeyRound,
  Loader2,
  MessageSquarePlus,
  MessageSquareText,
  Pencil,
  RefreshCw,
  RotateCcw,
  Sparkles,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ChatAnchor,
  ChatContextCoverage,
  ChatHistoryItem,
  ChatImageInput,
  ChatSessionItem,
  ChatSessionMessage,
  DomainId,
  ErrorDiagnostic,
  InteractionUsageStats,
  LlmSettings,
  PaperAnnotationCreateRequest,
  UsageStats,
} from '../types';
import {
  chatWithPaperStream,
  deletePaperChatSession,
  generateSuggestedQuestions,
  listPaperChats,
  normalizeErrorDiagnostic,
} from '../lib/api';
import { getDomainProfile, resolveDomainId } from '../lib/domainProfiles';
import { inferModelSupportsVision, isEffectiveVisionEnabled } from '../lib/settings';
import { MathText, stripLeakedBlockIds } from './MathText';
import { copyTextReliable } from './ContextMenu';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  isStreaming?: boolean;
  stoppedByUser?: boolean;
  images?: ChatImageInput[];
  anchors?: ChatAnchor[];
  suggestedFollowups?: string[];
  contextCoverage?: ChatContextCoverage | null;
  usage?: UsageStats | null;
  visionFallbackReason?: string | null;
  error?: ErrorDiagnostic | null;
}

export interface PendingSnipImage {
  dataUrl: string;
  page: number;
  id: number;
}

interface AttachedChatImage {
  id: string;
  data_url: string;
  caption?: string;
}

const MAX_CHAT_IMAGES = 4;
const MAX_IMAGE_DIM = 1600;

async function compressImageFileToDataUrl(file: Blob): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法读取图片'));
      el.src = objectUrl;
    });
    const srcW = img.naturalWidth || img.width || 1;
    const srcH = img.naturalHeight || img.height || 1;
    const scale = Math.min(1, MAX_IMAGE_DIM / Math.max(srcW, srcH));
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 不可用');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dstW, dstH);
    ctx.drawImage(img, 0, 0, dstW, dstH);
    const pngUrl = canvas.toDataURL('image/png');
    if (pngUrl.length <= 1_100_000) {
      return pngUrl;
    }
    return canvas.toDataURL('image/jpeg', 0.86);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

interface PaperChatPanelProps {
  paperId: string;
  paperTitle?: string;
  pageCount?: number;
  domain?: string | null;
  suggestedQuestions?: string[] | null;
  isAnalyzing?: boolean;
  isActiveTab?: boolean;
  settings: LlmSettings;
  pendingSnipImage?: PendingSnipImage | null;
  onLocateAnchor: (anchor: ChatAnchor) => void;
  onOpenSettings: () => void;
  onSaveAsAnnotation?: (payload: PaperAnnotationCreateRequest) => Promise<void> | void;
  onUsageUpdated?: (usage: InteractionUsageStats) => void;
  onSuggestedQuestionsUpdated?: (paperId: string, questions: string[]) => void;
}

function extractPreferredPageFromMessage(msg: ChatMessage, pageCount?: number): number {
  let page: number | null = null;
  if (msg.anchors && msg.anchors.length > 0) {
    const valid = msg.anchors.find((a) => Number.isFinite(a.page) && a.page >= 1);
    if (valid) page = Math.floor(valid.page);
  }
  if (!page && msg.content) {
    const match = msg.content.match(/(?:\bP\.\s*(\d+)|第\s*(\d+)\s*页)/i);
    if (match) {
      const parsed = parseInt(match[1] || match[2], 10);
      if (Number.isFinite(parsed) && parsed >= 1) {
        page = parsed;
      }
    }
  }
  if (!page) return 1;
  const maxPage = typeof pageCount === 'number' && pageCount > 0 ? pageCount : 9999;
  return Math.max(1, Math.min(maxPage, page));
}

const DOMAIN_STARTER_QUESTIONS: Record<DomainId, string[]> = {
  ai_cs: [
    '本文核心模块相比基线模型究竟改了哪几处？复杂度和收益如何权衡？',
    '文中关键公式中的核心符号各自代表什么物理/数学含义？',
    '消融实验里哪一个改动对最终指标贡献最大？有哪些尚未验证的局限？',
  ],
  biomed: [
    '本文的实验组与对照组是如何设计的？样本量与纳入标准是什么？',
    '作者提出的核心分子通路或干预机制，有哪些统计学显著性证据支撑？',
    '该研究的临床转化价值与当前实验模型的局限性分别是什么？',
  ],
  phys_chem_mat: [
    '本文的新合成路径或调控机制相比传统体系有哪些本质改进？',
    '文中通过哪些关键表征手段（如原位测试/计算模拟）证实了核心机理？',
    '材料或体系在实际工况下的稳定性、可重复性及潜在局限是什么？',
  ],
  engineering: [
    '该工程系统的核心创新子系统是如何协同工作并形成闭环控制的？',
    '实测或仿真实验在关键性能指标（精度、时延、能耗）上提升了多少？',
    '该方案在极端工况或工程规模化落地时面临哪些约束与代价？',
  ],
  econ_social: [
    '本文的核心因果识别策略是什么？如何处理内生性与遗漏变量问题？',
    '基准回归与机制检验分别揭示了哪些传导渠道与异质性效应？',
    '文中做了哪些稳健性检验或安慰剂检验？结论的外推边界在哪里？',
  ],
  general: [
    '这篇论文最核心的研究问题、核心论点以及与既往研究的分歧是什么？',
    '作者用于支撑核心结论的最关键证据或案例分别在原文哪一页？',
    '这篇研究的方法论局限性以及值得继续追问的开放问题有哪些？',
  ],
};

function mapSessionMessages(raw: ChatSessionMessage[] | undefined): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((m, idx) => ({
    id: m.id || `m-${idx}`,
    role: m.role,
    content: m.content || '',
    reasoning: m.reasoning || undefined,
    isStreaming: false,
    stoppedByUser: false,
    images: Array.isArray(m.images) ? m.images : [],
    anchors: Array.isArray(m.anchors) ? m.anchors : [],
    suggestedFollowups: Array.isArray(m.suggested_followups) ? m.suggested_followups : [],
    contextCoverage: m.context_coverage ?? null,
    usage: m.usage ?? null,
    error: null,
  }));
}

function formatCoverageBadge(cov: ChatContextCoverage): { label: string; title: string } {
  const modeLabel =
    cov.mode === 'vision_pages'
      ? '视觉全文'
      : cov.mode === 'full_no_refs'
        ? '全文正文'
        : cov.mode === 'stratified_full_pages'
          ? '全页覆盖'
          : '全文';
  return {
    label: `${modeLabel} ${cov.covered_pages}/${cov.total_pages} 页`,
    title: `模型本次读取了论文 ${cov.covered_pages}/${cov.total_pages} 页（${cov.covered_blocks}/${cov.total_blocks} 个文本块，约 ${cov.total_chars.toLocaleString()} 字符）`,
  };
}

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

const INLINE_BLOCK_ID_ITEM_SRC = 'p\\d+_[bt]\\d+(?:\\s*\\|\\s*p\\.?\\s*\\d+)?';
const INLINE_BLOCK_ID_LIST_SRC = `${INLINE_BLOCK_ID_ITEM_SRC}(?:\\s*[,，、;；]\\s*${INLINE_BLOCK_ID_ITEM_SRC})*`;
const INLINE_BLOCK_ID_SINGLE_TAG_SRC = `(?:\\[\\s*${INLINE_BLOCK_ID_LIST_SRC}\\s*\\]|\\(\\s*${INLINE_BLOCK_ID_LIST_SRC}\\s*\\)|（\\s*${INLINE_BLOCK_ID_LIST_SRC}\\s*）|【\\s*${INLINE_BLOCK_ID_LIST_SRC}\\s*】|［\\s*${INLINE_BLOCK_ID_LIST_SRC}\\s*］)`;
const INLINE_BLOCK_ID_GROUP_RE = new RegExp(
  `(${INLINE_BLOCK_ID_SINGLE_TAG_SRC}(?:\\s*${INLINE_BLOCK_ID_SINGLE_TAG_SRC})*)`,
  'gi'
);
const PURE_BLOCK_ID_CODE_RE = new RegExp(
  `^(?:${INLINE_BLOCK_ID_SINGLE_TAG_SRC}|${INLINE_BLOCK_ID_LIST_SRC})$`,
  'i'
);
const SINGLE_BLOCK_ID_PARSE_RE = /p(\d+)_([bt])(\d+)/gi;

interface ParsedBlockCitation {
  blockId: string;
  page: number;
}

function parseBlockCitations(raw: string): ParsedBlockCitation[] {
  const results: ParsedBlockCitation[] = [];
  const seenIds = new Set<string>();
  SINGLE_BLOCK_ID_PARSE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SINGLE_BLOCK_ID_PARSE_RE.exec(raw)) !== null) {
    const page = Number.parseInt(match[1], 10);
    if (!Number.isFinite(page) || page < 1) continue;
    const blockId = `p${match[1]}_${match[2].toLowerCase()}${match[3]}`;
    if (seenIds.has(blockId)) continue;
    seenIds.add(blockId);
    results.push({ blockId, page });
  }
  return results;
}

interface InlineRenderContext {
  anchorById?: Map<string, ChatAnchor>;
  onLocateAnchor?: (anchor: ChatAnchor) => void;
}

function renderCitationChips(
  rawGroup: string,
  keyPrefix: string,
  ctx?: InlineRenderContext
) {
  if (!ctx?.onLocateAnchor) {
    return null;
  }
  const parsed = parseBlockCitations(rawGroup);
  if (parsed.length === 0) return null;

  // Deduplicate adjacent chips on the same page within one bracket group,
  // preferring an ID that exists in anchors[] so we keep its exact quote/bbox.
  const dedupedByPage: ParsedBlockCitation[] = [];
  const pageIndexMap = new Map<number, number>();
  for (const item of parsed) {
    const existingIdx = pageIndexMap.get(item.page);
    if (existingIdx === undefined) {
      pageIndexMap.set(item.page, dedupedByPage.length);
      dedupedByPage.push(item);
    } else if (
      !ctx.anchorById?.has(dedupedByPage[existingIdx].blockId) &&
      ctx.anchorById?.has(item.blockId)
    ) {
      dedupedByPage[existingIdx] = item;
    }
  }

  return dedupedByPage.map((chip, chipIdx) => {
    const matched = ctx.anchorById?.get(chip.blockId);
    const targetAnchor: ChatAnchor = matched ?? {
      block_id: chip.blockId,
      page: chip.page,
      quote: '',
    };
    const tooltip = matched?.quote
      ? `点击定位原文第 ${chip.page} 页：${matched.quote}`
      : `点击定位原文第 ${chip.page} 页`;
    return (
      <button
        key={`${keyPrefix}-${chip.blockId}-${chipIdx}`}
        type="button"
        onClick={() => ctx.onLocateAnchor?.(targetAnchor)}
        title={tooltip}
        className="inline-flex items-center align-baseline mx-0.5 px-1.5 py-0 rounded-md bg-indigo-50/90 dark:bg-indigo-500/20 hover:bg-indigo-100 dark:hover:bg-indigo-500/35 border border-indigo-200/80 dark:border-indigo-500/40 font-mono text-[10.5px] font-semibold leading-[1.45] text-indigo-700 dark:text-indigo-300 transition-colors cursor-pointer"
      >
        P.{chip.page}
      </button>
    );
  });
}

function renderTextSegmentWithCitations(
  text: string,
  keyPrefix: string,
  ctx?: InlineRenderContext
) {
  if (!ctx?.onLocateAnchor) {
    const cleaned = stripLeakedBlockIds(text);
    return cleaned ? <MathText text={cleaned} disablePlainHeuristics /> : null;
  }

  INLINE_BLOCK_ID_GROUP_RE.lastIndex = 0;
  if (!INLINE_BLOCK_ID_GROUP_RE.test(text)) {
    return <MathText text={text} disablePlainHeuristics />;
  }

  const nodes: ReactNode[] = [];
  let last = 0;
  let seq = 0;
  INLINE_BLOCK_ID_GROUP_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_BLOCK_ID_GROUP_RE.exec(text)) !== null) {
    if (m.index > last) {
      const before = text.slice(last, m.index).replace(/[ \t]+$/, '');
      if (before) {
        nodes.push(
          <Fragment key={`${keyPrefix}-t-${seq++}`}>
            <MathText text={before} disablePlainHeuristics />
          </Fragment>
        );
      }
    }
    const chips = renderCitationChips(m[1], `${keyPrefix}-c-${seq++}`, ctx);
    if (chips) {
      nodes.push(<Fragment key={`${keyPrefix}-cg-${seq++}`}>{chips}</Fragment>);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) {
    const tail = text.slice(last);
    if (tail) {
      nodes.push(
        <Fragment key={`${keyPrefix}-t-${seq++}`}>
          <MathText text={tail} disablePlainHeuristics />
        </Fragment>
      );
    }
  }
  return nodes;
}

interface ProtectedSpan {
  kind: 'code' | 'math';
  value: string;
}

const PLACEHOLDER_RE = /\uE000([CM])(\d+)\uE001/g;

function protectAtomicSpans(input: string): { text: string; spans: ProtectedSpan[] } {
  const spans: ProtectedSpan[] = [];
  let out = '';
  let i = 0;
  const n = input.length;

  while (i < n) {
    // 1. Escaped dollar sign \$ -> leave literal for MathText
    if (input[i] === '\\' && i + 1 < n && input[i + 1] === '$') {
      out += '\\$';
      i += 2;
      continue;
    }

    // 2. Inline code `...`
    if (input[i] === '`') {
      const closeIdx = input.indexOf('`', i + 1);
      if (closeIdx > i + 1) {
        const idx = spans.length;
        spans.push({ kind: 'code', value: input.slice(i + 1, closeIdx) });
        out += `\uE000C${idx}\uE001`;
        i = closeIdx + 1;
        continue;
      }
    }

    // 3. Display math $$...$$
    if (input[i] === '$' && i + 1 < n && input[i + 1] === '$') {
      const closeIdx = input.indexOf('$$', i + 2);
      if (closeIdx > i + 2) {
        const idx = spans.length;
        spans.push({ kind: 'math', value: input.slice(i, closeIdx + 2) });
        out += `\uE000M${idx}\uE001`;
        i = closeIdx + 2;
        continue;
      }
    }

    // 4. Display math \[...\]
    if (input[i] === '\\' && i + 1 < n && input[i + 1] === '[') {
      const closeIdx = input.indexOf('\\]', i + 2);
      if (closeIdx > i + 2) {
        const idx = spans.length;
        spans.push({ kind: 'math', value: input.slice(i, closeIdx + 2) });
        out += `\uE000M${idx}\uE001`;
        i = closeIdx + 2;
        continue;
      }
    }

    // 5. Inline math \(...\)
    if (input[i] === '\\' && i + 1 < n && input[i + 1] === '(') {
      const closeIdx = input.indexOf('\\)', i + 2);
      if (closeIdx > i + 2) {
        const idx = spans.length;
        spans.push({ kind: 'math', value: input.slice(i, closeIdx + 2) });
        out += `\uE000M${idx}\uE001`;
        i = closeIdx + 2;
        continue;
      }
    }

    // 6. Inline math $...$ (avoid currency like "$5 and $10")
    if (input[i] === '$' && i + 1 < n && !/\s/.test(input[i + 1]) && input[i + 1] !== '$') {
      let j = i + 1;
      let found = -1;
      while (j < n) {
        if (input[j] === '\\') {
          j += 2;
          continue;
        }
        if (input[j] === '$') {
          const prevChar = input[j - 1];
          const nextChar = j + 1 < n ? input[j + 1] : '';
          if (!/\s/.test(prevChar) && !/[0-9]/.test(nextChar)) {
            found = j;
          }
          break;
        }
        j += 1;
      }
      if (found > i + 1) {
        const inner = input.slice(i + 1, found);
        const looksLikeCurrency =
          /^\d[\d,.]*\s+/.test(inner) && !/[\\^_=<>+\-*/(){}[\]]/.test(inner);
        if (!looksLikeCurrency) {
          const idx = spans.length;
          spans.push({ kind: 'math', value: input.slice(i, found + 1) });
          out += `\uE000M${idx}\uE001`;
          i = found + 1;
          continue;
        }
      }
    }

    out += input[i];
    i += 1;
  }

  return { text: out, spans };
}

function expandProtectedSegment(
  segment: string,
  spans: ProtectedSpan[],
  keyPrefix: string,
  ctx?: InlineRenderContext
): ReactNode {
  if (!segment) return null;
  PLACEHOLDER_RE.lastIndex = 0;
  if (!PLACEHOLDER_RE.test(segment)) {
    return renderTextSegmentWithCitations(segment, keyPrefix, ctx);
  }

  const nodes: ReactNode[] = [];
  let last = 0;
  let seq = 0;
  PLACEHOLDER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PLACEHOLDER_RE.exec(segment)) !== null) {
    if (m.index > last) {
      const plain = segment.slice(last, m.index);
      if (plain) {
        nodes.push(
          <Fragment key={`${keyPrefix}-p-${seq++}`}>
            {renderTextSegmentWithCitations(plain, `${keyPrefix}-pt-${seq}`, ctx)}
          </Fragment>
        );
      }
    }
    const spanIdx = Number.parseInt(m[2], 10);
    const span = spans[spanIdx];
    if (span) {
      if (span.kind === 'code') {
        if (PURE_BLOCK_ID_CODE_RE.test(span.value.trim())) {
          nodes.push(
            <Fragment key={`${keyPrefix}-cc-${seq++}`}>
              {renderCitationChips(span.value, `${keyPrefix}-code-c-${seq}`, ctx)}
            </Fragment>
          );
        } else {
          nodes.push(
            <code
              key={`${keyPrefix}-c-${seq++}`}
              className="px-1.5 py-0.5 mx-0.5 rounded-md bg-paper-100/95 dark:bg-slate-800/90 border border-paper-200/80 dark:border-slate-700 font-mono text-[12.5px] text-indigo-700 dark:text-indigo-300 break-words"
            >
              {span.value}
            </code>
          );
        }
      } else {
        nodes.push(
          <Fragment key={`${keyPrefix}-m-${seq++}`}>
            <MathText text={span.value} disablePlainHeuristics />
          </Fragment>
        );
      }
    }
    last = m.index + m[0].length;
  }
  if (last < segment.length) {
    const tail = segment.slice(last);
    if (tail) {
      nodes.push(
        <Fragment key={`${keyPrefix}-p-${seq++}`}>
          {renderTextSegmentWithCitations(tail, `${keyPrefix}-pt-${seq}`, ctx)}
        </Fragment>
      );
    }
  }
  return nodes;
}

const INLINE_MD_RE =
  /(\*\*[^*]+?\*\*|~~[^~]+?~~|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*))/g;

function renderFormattedProtected(
  text: string,
  spans: ProtectedSpan[],
  keyPrefix: string,
  ctx?: InlineRenderContext,
  depth = 0
): ReactNode {
  if (!text) return null;
  if (depth > 3) {
    return expandProtectedSegment(text, spans, keyPrefix, ctx);
  }
  const nodes: ReactNode[] = [];
  let last = 0;
  let seq = 0;
  const re = new RegExp(INLINE_MD_RE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) {
      nodes.push(
        <Fragment key={`${keyPrefix}-s-${seq++}`}>
          {expandProtectedSegment(text.slice(last, m.index), spans, `${keyPrefix}-e-${seq}`, ctx)}
        </Fragment>
      );
    }
    const raw = m[0];
    if (raw.startsWith('**') && raw.endsWith('**')) {
      nodes.push(
        <strong
          key={`${keyPrefix}-b-${seq++}`}
          className="font-semibold text-ink-900 dark:text-slate-100"
        >
          {renderFormattedProtected(
            raw.slice(2, -2),
            spans,
            `${keyPrefix}-bi-${seq}`,
            ctx,
            depth + 1
          )}
        </strong>
      );
    } else if (raw.startsWith('~~') && raw.endsWith('~~')) {
      nodes.push(
        <del
          key={`${keyPrefix}-d-${seq++}`}
          className="line-through text-ink-500 dark:text-slate-400"
        >
          {renderFormattedProtected(
            raw.slice(2, -2),
            spans,
            `${keyPrefix}-di-${seq}`,
            ctx,
            depth + 1
          )}
        </del>
      );
    } else if (m[2] && m[3]) {
      nodes.push(
        <a
          key={`${keyPrefix}-a-${seq++}`}
          href={m[3]}
          target="_blank"
          rel="noreferrer"
          className="text-indigo-700 dark:text-indigo-300 underline decoration-indigo-300 dark:decoration-indigo-500/60 underline-offset-2 hover:text-indigo-900 dark:hover:text-indigo-200 transition-colors"
        >
          {renderFormattedProtected(m[2], spans, `${keyPrefix}-ai-${seq}`, ctx, depth + 1)}
        </a>
      );
    } else if (m[4]) {
      nodes.push(
        <em
          key={`${keyPrefix}-em-${seq++}`}
          className="italic text-ink-800 dark:text-slate-200"
        >
          {renderFormattedProtected(m[4], spans, `${keyPrefix}-emi-${seq}`, ctx, depth + 1)}
        </em>
      );
    }
    last = m.index + raw.length;
  }
  if (last < text.length) {
    nodes.push(
      <Fragment key={`${keyPrefix}-s-${seq++}`}>
        {expandProtectedSegment(text.slice(last), spans, `${keyPrefix}-e-${seq}`, ctx)}
      </Fragment>
    );
  }
  return nodes;
}

function renderInlineMarkdownWithMath(line: string, ctx?: InlineRenderContext) {
  const effectiveLine = ctx?.onLocateAnchor ? line : stripLeakedBlockIds(line);
  const { text: protectedText, spans } = protectAtomicSpans(effectiveLine);
  return renderFormattedProtected(protectedText, spans, 'inl', ctx, 0);
}

const LATEX_ENV_BEGIN_RE =
  /^\\begin\{(equation\*?|align\*?|aligned|gather\*?|cases|dcases|matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|split|eqnarray\*?)\}/;

type TableAlign = 'left' | 'center' | 'right';

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  let inMath = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length) {
      if (trimmed[i + 1] === '|') {
        cur += '|';
        i += 1;
        continue;
      }
      cur += ch + trimmed[i + 1];
      i += 1;
      continue;
    }
    if (ch === '`' && !inMath) {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === '$' && !inCode) {
      inMath = !inMath;
      cur += ch;
      continue;
    }
    if (ch === '|' && !inCode && !inMath) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return false;
  return cells.every((c) => /^:?-{3,}:?$/.test(c.trim()));
}

function parseTableAlignments(sepLine: string): TableAlign[] {
  return splitTableRow(sepLine).map((cell) => {
    const c = cell.trim();
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

function countLeadingSpaces(rawLine: string): number {
  let count = 0;
  for (let i = 0; i < rawLine.length; i += 1) {
    if (rawLine[i] === ' ') count += 1;
    else if (rawLine[i] === '\t') count += 2;
    else break;
  }
  return count;
}

function MarkdownCodeBlock({ lang, code }: { lang?: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopyCode = async () => {
    const ok = await copyTextReliable(code);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <div className="my-3.5 max-w-full overflow-hidden rounded-xl border border-paper-200 dark:border-slate-700/90 bg-paper-100/75 dark:bg-slate-800/80">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-paper-200/55 dark:bg-slate-800 border-b border-paper-200/80 dark:border-slate-700/80 text-[11px]">
        <span className="font-mono font-medium text-ink-500 dark:text-slate-400 lowercase">
          {lang || 'code'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopyCode()}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] text-ink-500 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-200/70 dark:hover:bg-slate-700 transition-colors"
          title="复制代码"
        >
          {copied ? (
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
      </div>
      <pre className="max-w-full overflow-x-auto px-4 py-3 font-mono text-[12.5px] leading-[1.65] text-ink-800 dark:text-slate-200">
        <code>{code}</code>
      </pre>
    </div>
  );
}

type MarkdownBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'para'; text: string }
  | { type: 'spacer' }
  | { type: 'hr' }
  | { type: 'codeblock'; lang?: string; text: string }
  | { type: 'mathblock'; text: string }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'table'; headers: string[]; alignments: TableAlign[]; rows: string[][] }
  | {
      type: 'list';
      items: Array<{ kind: 'bullet' | 'ordered'; indent: number; num?: string; text: string }>;
    };

export interface RichMathMarkdownProps {
  content: string;
  anchors?: ChatAnchor[];
  onLocateAnchor?: (anchor: ChatAnchor) => void;
}

export function RichMathMarkdown({
  content,
  anchors,
  onLocateAnchor,
}: RichMathMarkdownProps) {
  const inlineCtx = useMemo<InlineRenderContext>(() => {
    if (!onLocateAnchor) return {};
    const anchorById = new Map<string, ChatAnchor>();
    if (Array.isArray(anchors)) {
      for (const a of anchors) {
        if (a && a.block_id && !anchorById.has(a.block_id)) {
          anchorById.set(a.block_id, a);
        }
      }
    }
    return { anchorById, onLocateAnchor };
  }, [anchors, onLocateAnchor]);

  const blocks = useMemo<MarkdownBlock[]>(() => {
    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const out: MarkdownBlock[] = [];
    let i = 0;

    while (i < lines.length) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();

      // 1. Fenced code blocks ```lang ... ```
      if (trimmed.startsWith('```')) {
        const lang = trimmed.slice(3).trim() || undefined;
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        out.push({ type: 'codeblock', lang, text: codeLines.join('\n') });
        continue;
      }

      // 2. Multi-line display math blocks ($$ on its own line ... $$)
      if (trimmed === '$$') {
        const mathLines: string[] = [];
        i += 1;
        while (i < lines.length && lines[i].trim() !== '$$') {
          mathLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        const body = mathLines.join('\n').trim();
        if (body) {
          out.push({ type: 'mathblock', text: `$$${body}$$` });
        }
        continue;
      }

      // 3. Single-line display math $$...$$ or \[...\]
      if (
        (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) ||
        (trimmed.startsWith('\\[') && trimmed.endsWith('\\]') && trimmed.length > 4)
      ) {
        const inner = trimmed.startsWith('\\[')
          ? `$$${trimmed.slice(2, -2).trim()}$$`
          : trimmed;
        out.push({ type: 'mathblock', text: inner });
        i += 1;
        continue;
      }

      // 4. Multi-line \[ ... \] display math
      if (trimmed === '\\[') {
        const mathLines: string[] = [];
        i += 1;
        while (i < lines.length && lines[i].trim() !== '\\]') {
          mathLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        const body = mathLines.join('\n').trim();
        if (body) {
          out.push({ type: 'mathblock', text: `$$${body}$$` });
        }
        continue;
      }

      // 5. Standalone LaTeX math environment \begin{align|equation|cases|...}...\end{...}
      const envMatch = trimmed.match(LATEX_ENV_BEGIN_RE);
      if (envMatch) {
        const envName = envMatch[1];
        const endToken = `\\end{${envName}}`;
        if (trimmed.includes(endToken)) {
          out.push({ type: 'mathblock', text: `$$${trimmed}$$` });
          i += 1;
          continue;
        }
        const envLines = [rawLine];
        i += 1;
        while (i < lines.length) {
          envLines.push(lines[i]);
          if (lines[i].includes(endToken)) {
            i += 1;
            break;
          }
          i += 1;
        }
        out.push({ type: 'mathblock', text: `$$${envLines.join('\n').trim()}$$` });
        continue;
      }

      // 6. Blank line (collapse consecutive blank lines)
      if (!trimmed) {
        if (out.length > 0 && out[out.length - 1].type !== 'spacer') {
          out.push({ type: 'spacer' });
        }
        i += 1;
        continue;
      }

      // 7. Horizontal rule --- / *** / ___
      if (/^([-*_])\1{2,}$/.test(trimmed.replace(/\s+/g, ''))) {
        out.push({ type: 'hr' });
        i += 1;
        continue;
      }

      // 8. Headings # .. ####
      const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        out.push({ type: 'heading', level: hMatch[1].length, text: hMatch[2].trim() });
        i += 1;
        continue;
      }

      // 9. Markdown Table (header row + separator row)
      if (
        trimmed.includes('|') &&
        i + 1 < lines.length &&
        isTableSeparatorLine(lines[i + 1])
      ) {
        const headers = splitTableRow(trimmed);
        const alignments = parseTableAlignments(lines[i + 1]);
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length) {
          const rowTrimmed = lines[i].trim();
          if (!rowTrimmed || !rowTrimmed.includes('|')) break;
          rows.push(splitTableRow(rowTrimmed));
          i += 1;
        }
        out.push({ type: 'table', headers, alignments, rows });
        continue;
      }

      // 10. Blockquotes > ...
      if (/^>\s?/.test(trimmed)) {
        const qLines: string[] = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          qLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i += 1;
        }
        out.push({ type: 'blockquote', lines: qLines });
        continue;
      }

      // 11. Nested Bullet & Ordered Lists (group consecutive list items)
      const bulletMatch = rawLine.match(/^(\s*)[-*•]\s+(.+)$/);
      const orderedMatch = rawLine.match(/^(\s*)(\d+[.)])\s+(.+)$/);
      if (bulletMatch || orderedMatch) {
        const items: Array<{
          kind: 'bullet' | 'ordered';
          indent: number;
          num?: string;
          text: string;
        }> = [];
        while (i < lines.length) {
          const curRaw = lines[i];
          const bm = curRaw.match(/^(\s*)[-*•]\s+(.+)$/);
          if (bm) {
            items.push({
              kind: 'bullet',
              indent: Math.min(3, Math.floor(countLeadingSpaces(curRaw) / 2)),
              text: bm[2].trim(),
            });
            i += 1;
            continue;
          }
          const om = curRaw.match(/^(\s*)(\d+[.)])\s+(.+)$/);
          if (om) {
            items.push({
              kind: 'ordered',
              indent: Math.min(3, Math.floor(countLeadingSpaces(curRaw) / 2)),
              num: om[2],
              text: om[3].trim(),
            });
            i += 1;
            continue;
          }
          break;
        }
        out.push({ type: 'list', items });
        continue;
      }

      // 12. Standard paragraph line
      out.push({ type: 'para', text: trimmed });
      i += 1;
    }

    // Trim trailing spacer
    while (out.length > 0 && out[out.length - 1].type === 'spacer') {
      out.pop();
    }
    return out;
  }, [content]);

  return (
    <div className="pp-prose min-w-0 max-w-full tracking-[0.01em] text-ink-800 dark:text-slate-200 break-words">
      {blocks.map((b, i) => {
        if (b.type === 'spacer') {
          const prev = i > 0 ? blocks[i - 1] : null;
          const next = i + 1 < blocks.length ? blocks[i + 1] : null;
          // Only render subtle extra gap between consecutive paragraphs so headings/lists/tables don't double-pad
          if (prev?.type === 'para' && next?.type === 'para') {
            return <div key={i} className="pp-prose-spacer" />;
          }
          return null;
        }

        if (b.type === 'hr') {
          return <hr key={i} className="pp-prose-block border-paper-200 dark:border-slate-800" />;
        }

        if (b.type === 'codeblock') {
          return <MarkdownCodeBlock key={i} lang={b.lang} code={b.text} />;
        }

        if (b.type === 'mathblock') {
          return (
            <div key={i} className="pp-prose-block min-w-0 max-w-full overflow-x-auto py-0.5">
              <MathText text={b.text} disablePlainHeuristics className="block max-w-full" />
            </div>
          );
        }

        if (b.type === 'heading') {
          const cls =
            b.level <= 2
              ? 'text-[1.12em] font-semibold text-ink-900 dark:text-slate-100 mt-[1.1em] first:mt-0 mb-[0.45em] pb-1.5 border-b border-paper-200/80 dark:border-slate-800 leading-snug'
              : b.level === 3
                ? 'text-[1.05em] font-semibold text-ink-900 dark:text-slate-100 mt-[0.9em] first:mt-0 mb-[0.35em] leading-snug'
                : 'text-[0.98em] font-semibold text-ink-900 dark:text-slate-100 mt-[0.75em] first:mt-0 mb-[0.25em] leading-snug';
          return (
            <div key={i} className={`min-w-0 max-w-full break-words ${cls}`}>
              {renderInlineMarkdownWithMath(b.text, inlineCtx)}
            </div>
          );
        }

        if (b.type === 'blockquote') {
          return (
            <blockquote
              key={i}
              className="pp-prose-block pl-3.5 pr-3.5 py-2 rounded-r-xl border-l-[3px] border-indigo-400/80 dark:border-indigo-500/70 bg-indigo-50/45 dark:bg-indigo-500/10 text-[0.96em] leading-[var(--pp-analysis-lh-tight,1.68)] text-ink-700 dark:text-slate-300 space-y-1"
            >
              {b.lines.map((qLine, qIdx) =>
                qLine.trim() ? (
                  <p key={qIdx} className="min-w-0 break-words">
                    {renderInlineMarkdownWithMath(qLine, inlineCtx)}
                  </p>
                ) : (
                  <div key={qIdx} className="h-1" />
                )
              )}
            </blockquote>
          );
        }

        if (b.type === 'table') {
          const colCount = Math.max(
            b.headers.length,
            ...b.rows.map((r) => r.length)
          );
          const alignCls = (idx: number) => {
            const a = b.alignments[idx];
            if (a === 'center') return 'text-center';
            if (a === 'right') return 'text-right';
            return 'text-left';
          };
          return (
            <div
              key={i}
              className="pp-prose-block max-w-full overflow-x-auto rounded-xl border border-paper-200 dark:border-slate-700/90 bg-white dark:bg-slate-900/80 shadow-sm"
            >
              <table className="pp-prose-table w-full border-collapse">
                <thead>
                  <tr className="bg-paper-100/85 dark:bg-slate-800/90 border-b border-paper-200 dark:border-slate-700">
                    {Array.from({ length: colCount }).map((_, cIdx) => (
                      <th
                        key={cIdx}
                        className={`px-3.5 py-2 font-semibold text-ink-900 dark:text-slate-100 whitespace-nowrap ${alignCls(cIdx)}`}
                      >
                        {renderInlineMarkdownWithMath(b.headers[cIdx] ?? '', inlineCtx)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-paper-100 dark:divide-slate-800/90">
                  {b.rows.map((row, rIdx) => (
                    <tr
                      key={rIdx}
                      className={
                        rIdx % 2 === 1
                          ? 'bg-paper-50/55 dark:bg-slate-800/35'
                          : 'bg-transparent'
                      }
                    >
                      {Array.from({ length: colCount }).map((_, cIdx) => (
                        <td
                          key={cIdx}
                          className={`px-3.5 py-2 text-ink-800 dark:text-slate-200 align-top ${alignCls(cIdx)}`}
                        >
                          {renderInlineMarkdownWithMath(row[cIdx] ?? '', inlineCtx)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        if (b.type === 'list') {
          return (
            <div key={i} className="pp-prose-list">
              {b.items.map((item, idx) => (
                <div
                  key={idx}
                  style={{ paddingLeft: `${item.indent * 18}px` }}
                  className="flex items-start gap-2 min-w-0 max-w-full"
                >
                  {item.kind === 'bullet' ? (
                    <span
                      className={`shrink-0 mt-[0.58em] ${
                        item.indent === 0
                          ? 'w-1.5 h-1.5 rounded-full bg-indigo-500/80 dark:bg-indigo-400/85'
                          : item.indent === 1
                            ? 'w-1.5 h-1.5 rounded-full border border-indigo-400 dark:border-indigo-400'
                            : 'w-1.5 h-1.5 rounded-[2px] bg-ink-400/75 dark:bg-slate-500'
                      }`}
                    />
                  ) : (
                    <span className="font-mono text-[0.9em] font-semibold text-indigo-600 dark:text-indigo-400 shrink-0 mt-[0.06em] min-w-[1.25rem]">
                      {item.num}
                    </span>
                  )}
                  <div className="min-w-0 flex-1 max-w-full break-words">
                    {renderInlineMarkdownWithMath(item.text, inlineCtx)}
                  </div>
                </div>
              ))}
            </div>
          );
        }

        return (
          <p key={i} className="pp-prose-para min-w-0 max-w-full break-words">
            {renderInlineMarkdownWithMath(b.text, inlineCtx)}
          </p>
        );
      })}
    </div>
  );
}

export const PaperChatPanel = memo(function PaperChatPanel({
  paperId,
  paperTitle: _paperTitle,
  pageCount,
  domain,
  suggestedQuestions,
  isAnalyzing = false,
  isActiveTab = true,
  settings,
  pendingSnipImage = null,
  onLocateAnchor,
  onOpenSettings,
  onSaveAsAnnotation,
  onUsageUpdated,
  onSuggestedQuestionsUpdated,
}: PaperChatPanelProps) {
  const [sessions, setSessions] = useState<ChatSessionItem[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [historyMenuOpen, setHistoryMenuOpen] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [attachedImages, setAttachedImages] = useState<AttachedChatImage[]>([]);
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savingNoteId, setSavingNoteId] = useState<string | null>(null);
  const [savedNotePageMap, setSavedNotePageMap] = useState<Record<string, number>>({});
  const [reasoningExpandedMap, setReasoningExpandedMap] = useState<Record<string, boolean>>({});
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');

  const [generatedQuestions, setGeneratedQuestions] = useState<string[]>([]);
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [questionsError, setQuestionsError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const questionsAbortRef = useRef<AbortController | null>(null);
  const autoFetchedPapersRef = useRef<Set<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const historyMenuRef = useRef<HTMLDivElement | null>(null);
  const lastConsumedSnipIdRef = useRef<number | null>(null);
  const msgSeqRef = useRef(0);
  const imgSeqRef = useRef(0);

  const visionSupport = useMemo(
    () => inferModelSupportsVision(settings.provider, settings.model),
    [settings.provider, settings.model]
  );
  const visionExplicitlyUnsupported = visionSupport === false;
  const imageSendBlocked = attachedImages.length > 0 && visionExplicitlyUnsupported;

  // Auto-grow composer textarea smoothly between 44px and 144px
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(144, Math.max(44, el.scrollHeight))}px`;
  }, [input]);

  const domainId = resolveDomainId(domain);
  const domainProfile = getDomainProfile(domainId);
  const propQuestions = useMemo(
    () =>
      Array.isArray(suggestedQuestions)
        ? suggestedQuestions.map((q) => String(q ?? '').trim()).filter(Boolean)
        : [],
    [suggestedQuestions]
  );
  const paperQuestions = generatedQuestions.length > 0 ? generatedQuestions : propQuestions;
  const hasPaperSpecificQuestions = paperQuestions.length > 0;
  const starterQuestions = hasPaperSpecificQuestions
    ? paperQuestions
    : DOMAIN_STARTER_QUESTIONS[domainId] ?? DOMAIN_STARTER_QUESTIONS.general;

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId]
  );

  // Close session history dropdown on outside click
  useEffect(() => {
    if (!historyMenuOpen) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (historyMenuRef.current && !historyMenuRef.current.contains(e.target as Node)) {
        setHistoryMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [historyMenuOpen]);

  const reloadSessions = useCallback(
    async (preferredSessionId?: string | null) => {
      setLoadingSessions(true);
      try {
        const list = await listPaperChats(paperId);
        setSessions(list);
        if (preferredSessionId) {
          const matched = list.find((s) => s.id === preferredSessionId);
          if (matched) {
            setActiveSessionId(matched.id);
            setMessages(mapSessionMessages(matched.messages));
            return;
          }
        }
        if (list.length > 0) {
          setActiveSessionId(list[0].id);
          setMessages(mapSessionMessages(list[0].messages));
        } else {
          setActiveSessionId(null);
          setMessages([]);
        }
      } catch {
        // Keep clean draft state if initial fetch fails
        setSessions([]);
        setActiveSessionId(null);
        setMessages([]);
      } finally {
        setLoadingSessions(false);
      }
    },
    [paperId]
  );

  const fetchSuggestedQuestions = useCallback(
    async (force: boolean) => {
      questionsAbortRef.current?.abort();
      const controller = new AbortController();
      questionsAbortRef.current = controller;
      setLoadingQuestions(true);
      setQuestionsError(null);
      try {
        const res = await generateSuggestedQuestions(paperId, settings, {
          force,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const cleaned = Array.isArray(res.suggested_questions)
          ? res.suggested_questions.map((q) => String(q ?? '').trim()).filter(Boolean)
          : [];
        if (cleaned.length > 0) {
          setGeneratedQuestions(cleaned);
          onSuggestedQuestionsUpdated?.(paperId, cleaned);
        } else {
          setQuestionsError('暂未生成有效追问，已使用学科示例');
        }
        if (res.interaction_usage) {
          onUsageUpdated?.(res.interaction_usage);
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        const diag = normalizeErrorDiagnostic(err, { defaultTitle: '生成推荐追问失败' });
        setQuestionsError(diag.message || diag.title || '生成失败');
      } finally {
        if (questionsAbortRef.current === controller) {
          questionsAbortRef.current = null;
          setLoadingQuestions(false);
        }
      }
    },
    [paperId, settings, onSuggestedQuestionsUpdated, onUsageUpdated]
  );

  // Load persisted sessions when switching papers
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    questionsAbortRef.current?.abort();
    questionsAbortRef.current = null;
    setInput('');
    setAttachedImages([]);
    setPreviewImageUrl(null);
    setLoading(false);
    setElapsedSeconds(0);
    setHistoryMenuOpen(false);
    setReasoningExpandedMap({});
    setEditingMsgId(null);
    setEditingText('');
    setGeneratedQuestions([]);
    setLoadingQuestions(false);
    setQuestionsError(null);
    shouldAutoScrollRef.current = true;
    void reloadSessions(null);
  }, [paperId, reloadSessions]);

  // Live 1s elapsed timer while waiting for AI chat reply (#8.4)
  useEffect(() => {
    if (!loading) {
      setElapsedSeconds(0);
      return;
    }
    const startedAt = Date.now();
    setElapsedSeconds(0);
    const id = window.setInterval(() => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => window.clearInterval(id);
  }, [loading]);

  // Consume incoming PDF region snip image once per unique id (#8.1)
  useEffect(() => {
    if (!pendingSnipImage) return;
    if (lastConsumedSnipIdRef.current === pendingSnipImage.id) return;
    lastConsumedSnipIdRef.current = pendingSnipImage.id;
    setAttachedImages((prev) => {
      const nextItem: AttachedChatImage = {
        id: `snip-${++imgSeqRef.current}`,
        data_url: pendingSnipImage.dataUrl,
        caption: `P.${pendingSnipImage.page} 截图`,
      };
      if (prev.length >= MAX_CHAT_IMAGES) {
        return [...prev.slice(1), nextItem];
      }
      return [...prev, nextItem];
    });
    window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 40);
  }, [pendingSnipImage]);

  // Close image preview lightbox on Escape
  useEffect(() => {
    if (!previewImageUrl) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewImageUrl(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewImageUrl]);

  // Auto-generate paper-specific starter questions on demand for legacy papers when chat tab is opened
  useEffect(() => {
    if (!isActiveTab || isAnalyzing || loadingSessions) return;
    if (messages.length > 0 || hasPaperSpecificQuestions || loadingQuestions) return;
    if (autoFetchedPapersRef.current.has(paperId)) return;
    autoFetchedPapersRef.current.add(paperId);
    void fetchSuggestedQuestions(false);
  }, [
    isActiveTab,
    isAnalyzing,
    loadingSessions,
    messages.length,
    hasPaperSpecificQuestions,
    loadingQuestions,
    paperId,
    fetchSuggestedQuestions,
  ]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      questionsAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !shouldAutoScrollRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

  const handleScrollMessages = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    shouldAutoScrollRef.current = distanceFromBottom <= 80;
  };

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setMessages((prev) =>
      prev.map((m) =>
        m.isStreaming
          ? {
              ...m,
              isStreaming: false,
              stoppedByUser: true,
            }
          : m
      )
    );
  };

  const handleStartNewChat = () => {
    handleStop();
    setActiveSessionId(null);
    setMessages([]);
    setInput('');
    setEditingMsgId(null);
    setEditingText('');
    setReasoningExpandedMap({});
    setHistoryMenuOpen(false);
    shouldAutoScrollRef.current = true;
    textareaRef.current?.focus();
  };

  const handleSelectSession = (session: ChatSessionItem) => {
    handleStop();
    setActiveSessionId(session.id);
    setMessages(mapSessionMessages(session.messages));
    setEditingMsgId(null);
    setEditingText('');
    setReasoningExpandedMap({});
    setHistoryMenuOpen(false);
    shouldAutoScrollRef.current = true;
  };

  const handleDeleteSession = async (sessionId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await deletePaperChatSession(paperId, sessionId);
      setSessions((prev) => {
        const next = prev.filter((s) => s.id !== sessionId);
        if (activeSessionId === sessionId) {
          if (next.length > 0) {
            setActiveSessionId(next[0].id);
            setMessages(mapSessionMessages(next[0].messages));
          } else {
            setActiveSessionId(null);
            setMessages([]);
          }
        }
        return next;
      });
    } catch {
      // Ignore transient delete error
    }
  };

  const appendImageBlobs = useCallback(async (blobs: Blob[]) => {
    const valid = blobs.filter((b) => b.type.startsWith('image/'));
    if (valid.length === 0) return;
    const compressed: AttachedChatImage[] = [];
    for (const blob of valid.slice(0, MAX_CHAT_IMAGES)) {
      try {
        const data_url = await compressImageFileToDataUrl(blob);
        compressed.push({
          id: `img-${++imgSeqRef.current}`,
          data_url,
          caption: blob instanceof File && blob.name ? blob.name.slice(0, 28) : '粘贴图片',
        });
      } catch {
        // Skip unreadable image
      }
    }
    if (compressed.length === 0) return;
    setAttachedImages((prev) => [...prev, ...compressed].slice(0, MAX_CHAT_IMAGES));
  }, []);

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = e.clipboardData?.items;
      if (!items || items.length === 0) return;
      const imageFiles: Blob[] = [];
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        void appendImageBlobs(imageFiles);
      }
    },
    [appendImageBlobs]
  );

  const runChatTurn = async (params: {
    question: string;
    imagesToSend: ChatImageInput[];
    baseMessages: ChatMessage[];
    ignoreSessionHistory?: boolean;
  }) => {
    const { question, imagesToSend, baseMessages, ignoreSessionHistory = false } = params;
    if (!question || loading) return;
    if (imagesToSend.length > 0 && visionExplicitlyUnsupported) return;

    // Single-turn image send passes use_vision: true for this request only without mutating global settings.useVision
    const effectiveUseVision =
      imagesToSend.length > 0 ? true : isEffectiveVisionEnabled(settings);

    const history: ChatHistoryItem[] = baseMessages
      .filter((m) => !m.error && m.content.trim())
      .slice(-16)
      .map((m) => ({ role: m.role, content: m.content }));

    const userMsg: ChatMessage = {
      id: `u-${++msgSeqRef.current}`,
      role: 'user',
      content: question,
      images: imagesToSend,
    };
    const assistantId = `a-${++msgSeqRef.current}`;
    const placeholderAssistantMsg: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      reasoning: '',
      isStreaming: true,
      stoppedByUser: false,
      anchors: [],
      suggestedFollowups: [],
    };

    const targetSessionId = activeSessionId;
    shouldAutoScrollRef.current = true;
    setEditingMsgId(null);
    setEditingText('');
    setMessages([...baseMessages, userMsg, placeholderAssistantMsg]);
    setLoading(true);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await chatWithPaperStream(
        paperId,
        {
          question,
          history,
          session_id: targetSessionId,
          ignore_session_history: ignoreSessionHistory,
          use_vision: effectiveUseVision,
          images: imagesToSend,
        },
        settings,
        {
          onReasoning: (text) => {
            if (controller.signal.aborted) return;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      reasoning: `${m.reasoning || ''}${text}`,
                    }
                  : m
              )
            );
          },
          onDelta: (text) => {
            if (controller.signal.aborted) return;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: `${m.content}${text}`,
                    }
                  : m
              )
            );
          },
          onDone: (res) => {
            if (controller.signal.aborted) return;
            if (res.interaction_usage) {
              onUsageUpdated?.(res.interaction_usage);
            }

            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: res.answer || m.content || '（模型未返回回答内容）',
                      reasoning: res.reasoning ?? (m.reasoning?.trim() ? m.reasoning : undefined),
                      isStreaming: false,
                      stoppedByUser: false,
                      anchors: Array.isArray(res.anchors) ? res.anchors : [],
                      suggestedFollowups: Array.isArray(res.suggested_followups)
                        ? res.suggested_followups.filter((s) => Boolean(s?.trim()))
                        : [],
                      contextCoverage: res.context_coverage ?? null,
                      usage: res.usage ?? null,
                      visionFallbackReason: res.vision_fallback_reason ?? null,
                      error: null,
                    }
                  : m
              )
            );

            const resolvedSessionId = res.session_id || targetSessionId;
            if (resolvedSessionId) {
              setActiveSessionId(resolvedSessionId);
              // Refresh persisted session list silently so titles/timestamps/tokens stay in sync
              listPaperChats(paperId)
                .then((list) => setSessions(list))
                .catch(() => {});
            }
          },
          onError: (diag) => {
            if (controller.signal.aborted) return;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      isStreaming: false,
                      error: diag,
                    }
                  : m
              )
            );
          },
        },
        controller.signal
      );
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      const diag = normalizeErrorDiagnostic(err, { defaultTitle: '论文追问失败' });
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                isStreaming: false,
                error: diag,
              }
            : m
        )
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setLoading(false);
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId && m.isStreaming ? { ...m, isStreaming: false } : m))
        );
      }
    }
  };

  const sendQuestion = async (
    rawQuestion: string,
    options?: { ignoreAttachedImages?: boolean }
  ) => {
    const imagesToSend: ChatImageInput[] = options?.ignoreAttachedImages
      ? []
      : attachedImages.map((img) => ({
          data_url: img.data_url,
          caption: img.caption || '',
        }));
    const trimmed = rawQuestion.trim();
    const question =
      trimmed || (imagesToSend.length > 0 ? '请结合论文全文解释所附图片的内容与关键细节。' : '');
    if (!question || loading) return;
    if (imagesToSend.length > 0 && visionExplicitlyUnsupported) return;

    setInput('');
    if (!options?.ignoreAttachedImages) {
      setAttachedImages([]);
    }
    await runChatTurn({
      question,
      imagesToSend,
      baseMessages: messages,
    });
  };

  const lastUserIndex = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === 'user') return i;
    }
    return -1;
  }, [messages]);

  const lastAssistantIndex = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === 'assistant') return i;
    }
    return -1;
  }, [messages]);

  const handleRegenerateLast = () => {
    if (loading || lastUserIndex < 0) return;
    const targetUser = messages[lastUserIndex];
    const baseMessages = messages.slice(0, lastUserIndex);
    const imagesToSend = Array.isArray(targetUser.images) ? targetUser.images : [];
    if (imagesToSend.length > 0 && visionExplicitlyUnsupported) return;
    void runChatTurn({
      question: targetUser.content,
      imagesToSend,
      baseMessages,
      ignoreSessionHistory: baseMessages.length === 0,
    });
  };

  const handleStartEditLastUser = () => {
    if (loading || lastUserIndex < 0) return;
    const targetUser = messages[lastUserIndex];
    setEditingMsgId(targetUser.id);
    setEditingText(targetUser.content);
    window.setTimeout(() => {
      const el = editTextareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }, 20);
  };

  const handleCancelEditLastUser = () => {
    setEditingMsgId(null);
    setEditingText('');
  };

  const handleSubmitEditLastUser = () => {
    if (loading || lastUserIndex < 0) return;
    const targetUser = messages[lastUserIndex];
    const imagesToSend = Array.isArray(targetUser.images) ? targetUser.images : [];
    const trimmed = editingText.trim();
    const question =
      trimmed || (imagesToSend.length > 0 ? '请结合论文全文解释所附图片的内容与关键细节。' : '');
    if (!question) return;
    if (imagesToSend.length > 0 && visionExplicitlyUnsupported) return;
    const baseMessages = messages.slice(0, lastUserIndex);
    void runChatTurn({
      question,
      imagesToSend,
      baseMessages,
      ignoreSessionHistory: baseMessages.length === 0,
    });
  };

  const toggleReasoningExpanded = (msgId: string, currentlyExpanded: boolean) => {
    setReasoningExpandedMap((prev) => ({
      ...prev,
      [msgId]: !currentlyExpanded,
    }));
  };

  const handleCopy = async (id: string, text: string) => {
    const ok = await copyTextReliable(stripLeakedBlockIds(text));
    if (ok) {
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 1800);
    }
  };

  const handleSaveMessageAsAnnotation = async (msg: ChatMessage, msgIdx: number) => {
    if (!onSaveAsAnnotation || savingNoteId === msg.id) return;
    const cleanNote = stripLeakedBlockIds(msg.content).trim();
    if (!cleanNote) return;

    const targetPage = extractPreferredPageFromMessage(msg, pageCount);
    const firstQuotedAnchor = msg.anchors?.find((a) => a.quote && a.quote.trim());
    let quote = firstQuotedAnchor?.quote?.trim().slice(0, 240) ?? '';
    if (!quote) {
      for (let k = msgIdx - 1; k >= 0; k -= 1) {
        if (messages[k]?.role === 'user' && messages[k].content.trim()) {
          quote = `追问：${messages[k].content.trim().slice(0, 140)}`;
          break;
        }
      }
    }

    setSavingNoteId(msg.id);
    try {
      await onSaveAsAnnotation({
        page: targetPage,
        quote,
        note: cleanNote,
        color: 'blue',
        kind: 'note',
        rects: [],
      });
      setSavedNotePageMap((prev) => ({ ...prev, [msg.id]: targetPage }));
      window.setTimeout(() => {
        setSavedNotePageMap((prev) => {
          if (!(msg.id in prev)) return prev;
          const next = { ...prev };
          delete next[msg.id];
          return next;
        });
      }, 2200);
    } catch {
      // Error toast is already surfaced by parent handler
    } finally {
      setSavingNoteId((cur) => (cur === msg.id ? null : cur));
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendQuestion(input);
    }
  };

  return (
    <div className="h-full flex flex-col bg-paper-50/70 dark:bg-slate-950 overflow-hidden">
      {/* Compact Session Switcher & New Chat Header */}
      <div className="shrink-0 px-3.5 py-2 bg-white/95 dark:bg-slate-900/95 border-b border-paper-200 dark:border-slate-800 flex items-center justify-between gap-2">
        <div ref={historyMenuRef} className="relative min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setHistoryMenuOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 max-w-full px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors ${
              historyMenuOpen
                ? 'bg-indigo-50 dark:bg-indigo-500/20 border-indigo-300 dark:border-indigo-500/40 text-indigo-900 dark:text-indigo-200'
                : 'bg-paper-50 dark:bg-slate-800/80 border-paper-200 dark:border-slate-700 text-ink-800 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-800'
            }`}
            title="切换过往追问对话"
          >
            <History className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span className="truncate max-w-[200px] sm:max-w-[260px]">
              {activeSession ? activeSession.title : '新对话'}
            </span>
            {sessions.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-paper-200/80 dark:bg-slate-700 text-[10px] font-mono text-ink-600 dark:text-slate-300 leading-none shrink-0">
                {sessions.length}
              </span>
            )}
            <ChevronDown className="w-3 h-3 opacity-70 shrink-0" />
          </button>

          {historyMenuOpen && (
            <div className="absolute left-0 top-full mt-1.5 w-80 max-w-[90vw] rounded-xl bg-white dark:bg-slate-900 border border-paper-300 dark:border-slate-700 shadow-xl z-40 overflow-hidden">
              <div className="px-3 py-2 border-b border-paper-100 dark:border-slate-800 flex items-center justify-between">
                <span className="text-[11px] font-semibold text-ink-700 dark:text-slate-200">
                  本文过往对话（{sessions.length}）
                </span>
                <button
                  type="button"
                  onClick={handleStartNewChat}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300"
                >
                  <MessageSquarePlus className="w-3 h-3" />
                  <span>新建对话</span>
                </button>
              </div>

              <div className="max-h-72 overflow-y-auto p-1.5 space-y-1">
                {loadingSessions ? (
                  <div className="py-6 flex items-center justify-center gap-1.5 text-xs text-ink-400 dark:text-slate-500">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>加载过往对话...</span>
                  </div>
                ) : sessions.length === 0 ? (
                  <div className="py-6 px-3 text-center text-[11.5px] text-ink-400 dark:text-slate-500">
                    暂无历史对话记录，发出第一个问题后将自动保存。
                  </div>
                ) : (
                  sessions.map((sess) => {
                    const isActive = sess.id === activeSessionId;
                    const turns = Math.max(1, Math.ceil(sess.message_count / 2));
                    return (
                      <div
                        key={sess.id}
                        onClick={() => handleSelectSession(sess)}
                        className={`group flex items-start justify-between gap-2 px-2.5 py-2 rounded-lg cursor-pointer transition-colors ${
                          isActive
                            ? 'bg-indigo-50/90 dark:bg-indigo-500/20 border border-indigo-200/80 dark:border-indigo-500/35'
                            : 'hover:bg-paper-100 dark:hover:bg-slate-800 border border-transparent'
                        }`}
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-1.5">
                            <MessageSquareText
                              className={`w-3.5 h-3.5 shrink-0 ${
                                isActive
                                  ? 'text-indigo-600 dark:text-indigo-300'
                                  : 'text-ink-400 dark:text-slate-500'
                              }`}
                            />
                            <span className="text-xs font-medium text-ink-900 dark:text-slate-100 truncate">
                              {sess.title}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-[10.5px] text-ink-400 dark:text-slate-500 pl-5">
                            <span>{turns} 轮</span>
                            {sess.total_tokens > 0 && (
                              <span className="inline-flex items-center gap-0.5 font-mono text-amber-700/90 dark:text-amber-400/90">
                                <Coins className="w-2.5 h-2.5" />
                                {formatCompactTokens(sess.total_tokens)}
                              </span>
                            )}
                            <span className="inline-flex items-center gap-0.5 ml-auto">
                              <Clock className="w-2.5 h-2.5" />
                              {formatShortTime(sess.updated_at)}
                            </span>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => void handleDeleteSession(sess.id, e)}
                          className="p-1 rounded-md text-ink-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 opacity-0 group-hover:opacity-100 transition-all shrink-0"
                          title="删除该对话"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleStartNewChat}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-xs font-medium text-ink-700 dark:text-slate-200 transition-colors shrink-0"
            title="开启新对话（原有对话自动保留在历史列表中）"
          >
            <MessageSquarePlus className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            <span>新建对话</span>
          </button>
        </div>
      </div>

      {/* Chat Messages Area */}
      <div
        ref={scrollRef}
        onScroll={handleScrollMessages}
        className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden px-4 sm:px-6 py-5"
      >
        <div className="pp-chat-stream max-w-[78ch] mx-auto">
        {loadingSessions && messages.length === 0 ? (
          <div className="py-20 flex items-center justify-center gap-2 text-xs text-ink-400 dark:text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-500" />
            <span>正在加载过往对话记录...</span>
          </div>
        ) : messages.length === 0 ? (
          <div className="max-w-xl mx-auto pt-2 space-y-3">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 px-1">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-ink-600 dark:text-slate-300 min-w-0">
                  <Sparkles className="w-3 h-3 text-indigo-500 shrink-0" />
                  <span className="truncate">
                    {loadingQuestions && !hasPaperSpecificQuestions
                      ? '正在结合本文内容生成推荐追问…'
                      : hasPaperSpecificQuestions
                        ? '结合本文内容 · 推荐追问'
                        : isAnalyzing
                          ? '论文解析中 · 完成后将自动生成本文专属追问'
                          : `${domainProfile.shortLabel} · 通用追问示例`}
                  </span>
                </div>

                {!isAnalyzing && (
                  <button
                    type="button"
                    disabled={loadingQuestions || loading}
                    onClick={() =>
                      void fetchSuggestedQuestions(
                        hasPaperSpecificQuestions || Boolean(questionsError)
                      )
                    }
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 disabled:opacity-50 transition-colors shrink-0"
                    title={
                      hasPaperSpecificQuestions
                        ? '结合本文重新生成一批推荐追问'
                        : '调用当前模型结合本文内容生成专属追问'
                    }
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${loadingQuestions ? 'animate-spin' : ''}`}
                    />
                    <span>{hasPaperSpecificQuestions ? '换一批' : '生成本文追问'}</span>
                  </button>
                )}
              </div>

              {questionsError && !hasPaperSpecificQuestions && !loadingQuestions && (
                <div className="px-1 text-[10.5px] text-ink-400 dark:text-slate-500">
                  暂未能自动生成本文专属追问，已展示{domainProfile.shortLabel}通用示例（配置有效 API Key 后可点击右侧生成）。
                </div>
              )}

              {loadingQuestions && !hasPaperSpecificQuestions ? (
                <div className="space-y-2" aria-label="正在生成推荐追问">
                  {[0, 1, 2].map((idx) => (
                    <div
                      key={idx}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-2.5 shadow-sm animate-pulse"
                    >
                      <span className="w-5 h-5 rounded-md bg-indigo-100/80 dark:bg-indigo-500/20 shrink-0" />
                      <div className="flex-1 space-y-1.5">
                        <div className="h-3 rounded bg-paper-200/80 dark:bg-slate-800 w-4/5" />
                        <div className="h-2.5 rounded bg-paper-100 dark:bg-slate-800/70 w-2/5" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {starterQuestions.map((q, idx) => (
                    <button
                      key={`${hasPaperSpecificQuestions ? 'paper' : 'domain'}-${idx}`}
                      type="button"
                      disabled={loading}
                      onClick={() => void sendQuestion(q, { ignoreAttachedImages: true })}
                      className="w-full text-left px-4 py-3 rounded-xl border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-indigo-300 dark:hover:border-indigo-500/60 hover:bg-indigo-50/40 dark:hover:bg-indigo-500/10 text-[13px] text-ink-800 dark:text-slate-200 leading-[1.65] transition-all flex items-start gap-2.5 shadow-sm disabled:opacity-50"
                    >
                      <span className="w-5 h-5 rounded-md bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 font-mono text-[10.5px] font-semibold flex items-center justify-center shrink-0 mt-0.5">
                        Q{idx + 1}
                      </span>
                      <span className="min-w-0 flex-1 break-words">
                        <MathText text={q} disablePlainHeuristics />
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          messages.map((msg, msgIdx) => {
            if (msg.role === 'user') {
              const isLastUser = msgIdx === lastUserIndex;
              const isEditingThis = editingMsgId === msg.id;

              if (isEditingThis) {
                return (
                  <div key={msg.id} className="flex justify-end min-w-0 max-w-full">
                    <div className="w-full max-w-[90%] rounded-2xl border border-indigo-300 dark:border-indigo-500/60 bg-white dark:bg-slate-900 p-3 shadow-md space-y-2.5">
                      {msg.images && msg.images.length > 0 && (
                        <div className="flex items-center flex-wrap gap-1.5">
                          {msg.images.map((img, iIdx) => (
                            <button
                              key={iIdx}
                              type="button"
                              onClick={() => setPreviewImageUrl(img.data_url)}
                              className="relative rounded-lg overflow-hidden border border-paper-300 dark:border-slate-700"
                              title={img.caption || '点击查看大图'}
                            >
                              <img
                                src={img.data_url}
                                alt={img.caption || `附图 ${iIdx + 1}`}
                                className="h-14 max-w-[120px] object-cover"
                              />
                            </button>
                          ))}
                        </div>
                      )}
                      <textarea
                        ref={editTextareaRef}
                        rows={3}
                        value={editingText}
                        onChange={(e) => setEditingText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            handleCancelEditLastUser();
                          } else if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleSubmitEditLastUser();
                          }
                        }}
                        className="w-full resize-none rounded-xl border border-paper-200 dark:border-slate-700 bg-paper-50/70 dark:bg-slate-800/80 px-3 py-2 text-[13.5px] leading-[1.6] text-ink-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15"
                        placeholder="修改提问内容…"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-ink-400 dark:text-slate-500">
                          Enter 保存并重发 · Esc 取消
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={handleCancelEditLastUser}
                            className="px-2.5 py-1 rounded-lg border border-paper-200 dark:border-slate-700 text-xs font-medium text-ink-600 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={
                              loading ||
                              (!editingText.trim() && !(msg.images && msg.images.length > 0))
                            }
                            onClick={handleSubmitEditLastUser}
                            className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-ink-900 dark:bg-indigo-600 hover:bg-ink-700 dark:hover:bg-indigo-500 text-white text-xs font-medium disabled:opacity-40 transition-colors"
                          >
                            <ArrowUp className="w-3 h-3" />
                            <span>保存并重发</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              }

              return (
                <div key={msg.id} className="group flex flex-col items-end min-w-0 max-w-full gap-1">
                  <div className="max-w-[85%] min-w-0 overflow-hidden rounded-2xl rounded-tr-sm bg-ink-900 dark:bg-indigo-600 text-white px-4 py-2.5 text-[13.5px] leading-[1.68] shadow-sm space-y-2">
                    {msg.images && msg.images.length > 0 && (
                      <div className="flex items-center flex-wrap gap-1.5">
                        {msg.images.map((img, iIdx) => (
                          <button
                            key={iIdx}
                            type="button"
                            onClick={() => setPreviewImageUrl(img.data_url)}
                            className="group relative rounded-lg overflow-hidden border border-white/25 bg-black/20 hover:border-white/60 transition-colors"
                            title={img.caption ? `${img.caption}（点击查看大图）` : '点击查看大图'}
                          >
                            <img
                              src={img.data_url}
                              alt={img.caption || `附图 ${iIdx + 1}`}
                              className="h-16 max-w-[140px] object-cover"
                            />
                            {img.caption && (
                              <span className="absolute bottom-0 inset-x-0 bg-black/60 text-[9.5px] text-white/95 px-1.5 py-0.5 truncate text-left">
                                {img.caption}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                    {msg.content && (
                      <div className="whitespace-pre-wrap break-words">{msg.content}</div>
                    )}
                  </div>
                  {isLastUser && !loading && (
                    <button
                      type="button"
                      onClick={handleStartEditLastUser}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] text-ink-400 dark:text-slate-500 hover:text-indigo-700 dark:hover:text-indigo-300 hover:bg-paper-100 dark:hover:bg-slate-800/90 transition-colors"
                      title="编辑上一条提问并重新发送"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>编辑并重发</span>
                    </button>
                  )}
                </div>
              );
            }

            const isLastAssistant = msgIdx === lastAssistantIndex;
            const hasContent = Boolean(msg.content && msg.content.trim());
            const hasReasoning = Boolean(msg.reasoning && msg.reasoning.trim());

            if (msg.error && !hasContent && !hasReasoning) {
              return (
                <div
                  key={msg.id}
                  className="min-w-0 max-w-full overflow-hidden rounded-xl border border-rose-200 dark:border-rose-500/35 bg-rose-50/85 dark:bg-rose-950/40 p-4 space-y-2.5 text-[13px] break-words"
                >
                  <div className="flex items-start gap-2 text-rose-800 dark:text-rose-200">
                    <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="font-semibold">{msg.error.title}</div>
                      <p className="text-rose-700 dark:text-rose-300 leading-relaxed">
                        {msg.error.message}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center flex-wrap gap-2">
                    {msg.error.action === 'open_settings' && (
                      <button
                        type="button"
                        onClick={onOpenSettings}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-ink-900 dark:bg-indigo-600 hover:bg-ink-700 dark:hover:bg-indigo-500 text-white text-[11px] font-medium transition-colors"
                      >
                        <KeyRound className="w-3 h-3" />
                        <span>打开模型设置</span>
                      </button>
                    )}
                    {isLastAssistant && !loading && (
                      <button
                        type="button"
                        onClick={handleRegenerateLast}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-rose-300 dark:border-rose-500/45 bg-white/90 dark:bg-slate-900/80 hover:bg-rose-100/70 dark:hover:bg-rose-500/20 text-rose-800 dark:text-rose-200 text-[11px] font-medium transition-colors"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>重新生成</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            }

            const isReasoningAutoExpanded = Boolean(msg.isStreaming && !hasContent);
            const isReasoningExpanded =
              msg.id in reasoningExpandedMap
                ? reasoningExpandedMap[msg.id]
                : isReasoningAutoExpanded;

            return (
              <div
                key={msg.id}
                className="pp-chat-bubble min-w-0 max-w-full overflow-hidden rounded-2xl rounded-tl-sm border border-paper-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-3"
              >
                <div className="flex items-center justify-between gap-2 min-w-0 pb-2 border-b border-paper-100/90 dark:border-slate-800/80">
                  <div className="flex items-center flex-wrap gap-1.5 min-w-0">
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-ink-500 dark:text-slate-400 shrink-0">
                      <img
                        src="/logo.png"
                        alt="PaperPrism"
                        className="w-4 h-4 rounded object-contain shrink-0"
                      />
                      <span>PaperPrism 精读助手</span>
                    </span>
                    {msg.isStreaming && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-500/15 text-[10.5px] font-medium text-indigo-700 dark:text-indigo-300 shrink-0">
                        <Loader2 className="w-2.5 h-2.5 animate-spin" />
                        <span>
                          {hasContent
                            ? '正在流式生成'
                            : hasReasoning
                              ? '正在深度思考'
                              : '正在检索全文'}
                        </span>
                        <span className="font-mono tabular-nums opacity-80">
                          {elapsedSeconds}s
                        </span>
                      </span>
                    )}
                    {msg.stoppedByUser && !msg.isStreaming && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-50 dark:bg-amber-500/15 border border-amber-200/80 dark:border-amber-500/30 text-[10px] font-medium text-amber-800 dark:text-amber-300 shrink-0">
                        已停止生成
                      </span>
                    )}
                    {msg.contextCoverage && msg.contextCoverage.total_pages > 0 && (() => {
                      const badge = formatCoverageBadge(msg.contextCoverage);
                      return (
                        <span
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-paper-100/80 dark:bg-slate-800/90 text-[10px] font-medium text-ink-500 dark:text-slate-400 shrink-0"
                          title={badge.title}
                        >
                          <FileText className="w-2.5 h-2.5 text-emerald-600/80 dark:text-emerald-400/80 shrink-0" />
                          <span>{badge.label}</span>
                        </span>
                      );
                    })()}
                    {msg.usage && msg.usage.total_tokens > 0 && (
                      <span
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-paper-100/80 dark:bg-slate-800/90 text-[10px] font-mono text-ink-400 dark:text-slate-500 shrink-0"
                        title={`输入 ${msg.usage.prompt_tokens.toLocaleString()} · 输出 ${msg.usage.completion_tokens.toLocaleString()} · 总计 ${msg.usage.total_tokens.toLocaleString()} tokens`}
                      >
                        <Coins className="w-2.5 h-2.5 text-amber-600/70 dark:text-amber-400/70" />
                        <span>{formatCompactTokens(msg.usage.total_tokens)} tok</span>
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {isLastAssistant && !loading && (
                      <button
                        type="button"
                        onClick={handleRegenerateLast}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] text-ink-400 dark:text-slate-500 hover:text-indigo-700 dark:hover:text-indigo-300 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors shrink-0"
                        title="重新生成本次回答"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>重新生成</span>
                      </button>
                    )}
                    {hasContent && !msg.isStreaming && onSaveAsAnnotation && (() => {
                      const targetPage = extractPreferredPageFromMessage(msg, pageCount);
                      const isSaving = savingNoteId === msg.id;
                      const savedPage = savedNotePageMap[msg.id];
                      return (
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={() => void handleSaveMessageAsAnnotation(msg, msgIdx)}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] transition-colors shrink-0 disabled:opacity-50 ${
                            savedPage
                              ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-50/80 dark:bg-emerald-500/15'
                              : 'text-ink-400 dark:text-slate-500 hover:text-amber-700 dark:hover:text-amber-300 hover:bg-amber-50/80 dark:hover:bg-amber-500/15'
                          }`}
                          title={`存为第 ${targetPage} 页批注笔记（自动提取引用页码）`}
                        >
                          {isSaving ? (
                            <>
                              <Loader2 className="w-3 h-3 animate-spin" />
                              <span>保存中</span>
                            </>
                          ) : savedPage ? (
                            <>
                              <Check className="w-3 h-3" />
                              <span>已存 P.{savedPage}</span>
                            </>
                          ) : (
                            <>
                              <StickyNote className="w-3 h-3" />
                              <span>存为批注</span>
                            </>
                          )}
                        </button>
                      );
                    })()}
                    {hasContent && (
                      <button
                        type="button"
                        onClick={() => void handleCopy(msg.id, msg.content)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] text-ink-400 dark:text-slate-500 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors shrink-0"
                        title="复制回答"
                      >
                        {copiedId === msg.id ? (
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
                  </div>
                </div>

                {/* Collapsible Thinking / Reasoning Block */}
                {hasReasoning && (
                  <div className="rounded-xl border border-indigo-200/75 dark:border-indigo-500/25 bg-indigo-50/45 dark:bg-indigo-950/25 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => toggleReasoningExpanded(msg.id, isReasoningExpanded)}
                      className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-xs font-medium text-indigo-800 dark:text-indigo-200 hover:bg-indigo-100/50 dark:hover:bg-indigo-500/15 transition-colors"
                      aria-expanded={isReasoningExpanded}
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0">
                        <Brain
                          className={`w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0 ${
                            msg.isStreaming && !hasContent ? 'animate-pulse' : ''
                          }`}
                        />
                        <span className="truncate">
                          {msg.isStreaming && !hasContent ? '正在思考过程…' : '思考过程'}
                        </span>
                        <span className="text-[10.5px] font-normal text-indigo-600/80 dark:text-indigo-300/75 shrink-0">
                          {msg.usage?.reasoning_tokens
                            ? `${formatCompactTokens(msg.usage.reasoning_tokens)} tok`
                            : `${(msg.reasoning || '').trim().length} 字`}
                        </span>
                      </span>
                      {isReasoningExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                      )}
                    </button>
                    {isReasoningExpanded && (
                      <div className="px-3.5 pb-3 pt-0.5">
                        <div className="pl-3 border-l-2 border-indigo-300/70 dark:border-indigo-500/40 text-xs leading-[1.7] text-ink-600 dark:text-slate-400 whitespace-pre-wrap break-words max-h-72 overflow-y-auto">
                          {msg.reasoning}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {msg.visionFallbackReason && (
                  <div className="rounded-xl border border-amber-200/90 dark:border-amber-500/35 bg-amber-50/85 dark:bg-amber-950/35 px-3 py-2 flex items-start gap-2 text-xs text-amber-900 dark:text-amber-200">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">{msg.visionFallbackReason}</span>
                  </div>
                )}

                {hasContent ? (
                  <div className="min-w-0 max-w-full">
                    <RichMathMarkdown
                      content={msg.content}
                      anchors={msg.anchors}
                      onLocateAnchor={onLocateAnchor}
                    />
                    {msg.isStreaming && (
                      <span
                        className="inline-block w-1.5 h-4 ml-1 align-middle rounded-sm bg-indigo-500/80 dark:bg-indigo-400/80 animate-pulse"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                ) : msg.isStreaming ? (
                  <div className="flex items-center gap-2 text-[13px] text-ink-500 dark:text-slate-400 py-1">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <span>
                      {hasReasoning ? '思考中，即将输出正文回答…' : '正在深度思考与检索全文…'}
                    </span>
                  </div>
                ) : msg.stoppedByUser ? (
                  <div className="text-xs text-ink-400 dark:text-slate-500 py-0.5">
                    已在正文生成前停止，可点击右上角「重新生成」重试。
                  </div>
                ) : null}

                {msg.error && (hasContent || hasReasoning) && (
                  <div className="rounded-xl border border-rose-200 dark:border-rose-500/35 bg-rose-50/80 dark:bg-rose-950/40 p-3 space-y-2 text-xs">
                    <div className="flex items-start gap-2 text-rose-800 dark:text-rose-200">
                      <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="font-semibold">{msg.error.title}</div>
                        <p className="text-rose-700 dark:text-rose-300 leading-relaxed">
                          {msg.error.message}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {msg.error.action === 'open_settings' && (
                        <button
                          type="button"
                          onClick={onOpenSettings}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-ink-900 dark:bg-indigo-600 text-white text-[11px] font-medium"
                        >
                          <KeyRound className="w-3 h-3" />
                          <span>打开模型设置</span>
                        </button>
                      )}
                      {isLastAssistant && !loading && (
                        <button
                          type="button"
                          onClick={handleRegenerateLast}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-rose-300 dark:border-rose-500/45 bg-white dark:bg-slate-900 text-rose-800 dark:text-rose-200 text-[11px] font-medium"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>重新生成</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Clickable Original PDF Anchor Citations */}
                {msg.anchors && msg.anchors.length > 0 && (
                  <div className="pt-2.5 border-t border-paper-100 dark:border-slate-800 space-y-2">
                    <div className="text-[11px] font-medium text-ink-500 dark:text-slate-400 flex items-center gap-1">
                      <Crosshair className="w-3 h-3 text-indigo-500" />
                      <span>原文引用锚点（点击立即定位左侧 PDF）</span>
                    </div>
                    <div className="flex items-center flex-wrap gap-1.5">
                      {msg.anchors.map((anchor, idx) => (
                        <button
                          key={`${anchor.block_id}-${idx}`}
                          type="button"
                          onClick={() => onLocateAnchor(anchor)}
                          title={anchor.quote ? `第 ${anchor.page} 页：${anchor.quote}` : `定位至第 ${anchor.page} 页`}
                          className="group inline-flex items-center gap-1.5 max-w-full px-2.5 py-1 rounded-lg bg-indigo-50/85 dark:bg-indigo-500/15 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 border border-indigo-200/80 dark:border-indigo-500/35 text-[12.5px] text-indigo-800 dark:text-indigo-200 transition-colors"
                        >
                          <span className="font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded bg-indigo-100/90 dark:bg-indigo-500/30 text-indigo-700 dark:text-indigo-200 shrink-0">
                            P.{anchor.page}
                          </span>
                          {anchor.quote && (
                            <span className="text-[12.5px] text-ink-700 dark:text-slate-200 truncate max-w-[260px]">
                              {anchor.quote}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Recommended Follow-up Questions */}
                {msg.suggestedFollowups && msg.suggestedFollowups.length > 0 && (
                  <div className="pt-2.5 border-t border-paper-100 dark:border-slate-800 space-y-2">
                    <div className="text-[11px] font-medium text-ink-400 dark:text-slate-500">
                      推荐继续追问
                    </div>
                    <div className="flex flex-col gap-1.5">
                      {msg.suggestedFollowups.map((follow, fIdx) => (
                        <button
                          key={fIdx}
                          type="button"
                          disabled={loading}
                          onClick={() => void sendQuestion(follow, { ignoreAttachedImages: true })}
                          className="text-left px-3.5 py-2.5 rounded-xl border border-paper-200 dark:border-slate-700/90 bg-paper-50/80 dark:bg-slate-800/80 hover:border-indigo-300 dark:hover:border-indigo-500/50 hover:bg-indigo-50/50 dark:hover:bg-indigo-500/15 text-[13px] leading-[1.65] text-ink-800 dark:text-slate-200 transition-colors disabled:opacity-50 break-words"
                        >
                          <MathText text={follow} disablePlainHeuristics />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
        </div>
      </div>

      {/* Bottom Input Composer (Multimodal Image Paste / Upload / Snip + Non-Vision Warning) */}
      <div className="shrink-0 p-3 bg-white dark:bg-slate-900 border-t border-paper-200 dark:border-slate-800">
        <div className="max-w-[78ch] mx-auto space-y-2">
          {/* Non-Vision Model Warning Banner */}
          {imageSendBlocked && (
            <div className="rounded-xl border border-amber-300/90 dark:border-amber-500/45 bg-amber-50/95 dark:bg-amber-950/50 px-3 py-2 flex items-center justify-between flex-wrap gap-2 text-xs text-amber-950 dark:text-amber-200">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span className="leading-snug">
                  当前模型（<code className="font-mono font-semibold">{settings.model || settings.provider}</code>）不支持图片识别，请切换至支持视觉的模型（如 Gemini / DeepSeek V4.1 Flash）
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold transition-colors"
                >
                  <KeyRound className="w-3 h-3" />
                  <span>切换模型</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAttachedImages([])}
                  className="px-2 py-1 rounded-lg border border-amber-300 dark:border-amber-500/40 text-[11px] font-medium text-amber-900 dark:text-amber-200 hover:bg-amber-100/80 dark:hover:bg-amber-500/20 transition-colors"
                >
                  移除图片
                </button>
              </div>
            </div>
          )}

          {/* Attached Images Thumbnail Strip */}
          {attachedImages.length > 0 && (
            <div className="flex items-center flex-wrap gap-2 px-1">
              {attachedImages.map((img) => (
                <div
                  key={img.id}
                  className="group relative rounded-xl border border-paper-300 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 p-1 shadow-sm"
                >
                  <button
                    type="button"
                    onClick={() => setPreviewImageUrl(img.data_url)}
                    className="block rounded-lg overflow-hidden"
                    title={img.caption ? `${img.caption}（点击预览）` : '点击预览图片'}
                  >
                    <img
                      src={img.data_url}
                      alt={img.caption || '待发送图片'}
                      className="w-14 h-14 object-cover"
                    />
                  </button>
                  {img.caption && (
                    <div className="mt-0.5 max-w-[56px] truncate text-[9.5px] text-center text-ink-500 dark:text-slate-400">
                      {img.caption}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setAttachedImages((prev) => prev.filter((item) => item.id !== img.id))
                    }
                    className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-ink-900 dark:bg-slate-700 text-white hover:bg-rose-600 flex items-center justify-center shadow transition-colors"
                    title="移除图片"
                    aria-label="移除图片"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Two-Tier Unified Antigravity-Style Input Card */}
          <div className="rounded-2xl border border-paper-300 dark:border-slate-700 bg-paper-50/75 dark:bg-slate-800/80 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/15 focus-within:bg-white dark:focus-within:bg-slate-800 transition-all overflow-hidden">
            <input
              ref={imageInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              className="hidden"
              onChange={(e) => {
                const files = e.target.files ? Array.from(e.target.files) : [];
                if (files.length > 0) {
                  void appendImageBlobs(files);
                }
                e.target.value = '';
              }}
            />

            {/* Top Tier: Full-Width Auto-Growing Textarea */}
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={handleKeyDown}
              disabled={loading}
              placeholder="就本文方法、公式、实验细节提问，或直接 Ctrl+V 粘贴公式/图表截图…"
              className="w-full block resize-none bg-transparent px-3.5 pt-3 pb-1.5 min-h-[44px] max-h-36 text-[13.5px] leading-[1.6] text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:outline-none"
            />

            {/* Bottom Action Bar: Aligned Left Tools + Right Send/Stop */}
            <div className="px-2.5 pb-2 pt-1 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  disabled={loading || attachedImages.length >= MAX_CHAT_IMAGES}
                  onClick={() => imageInputRef.current?.click()}
                  className={`inline-flex items-center justify-center w-8 h-8 rounded-lg border transition-colors shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${
                    visionExplicitlyUnsupported
                      ? 'border-amber-300/80 dark:border-amber-500/40 bg-amber-50/70 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-100/80'
                      : 'border-transparent hover:border-paper-200 dark:hover:border-slate-700 bg-transparent hover:bg-paper-100/90 dark:hover:bg-slate-700/80 text-ink-500 dark:text-slate-400 hover:text-indigo-700 dark:hover:text-indigo-300'
                  }`}
                  title={
                    visionExplicitlyUnsupported
                      ? '当前模型不支持图片识别，如需发图请先切换至视觉模型（如 Gemini / DeepSeek V4.1 Flash）'
                      : `上传图片或 Ctrl+V 粘贴截图（最多 ${MAX_CHAT_IMAGES} 张，也可用左侧 PDF「截图提问」）`
                  }
                  aria-label="上传图片"
                >
                  <ImagePlus className="w-4 h-4" />
                </button>
                <span className="text-[11px] text-ink-400 dark:text-slate-500 truncate select-none">
                  {attachedImages.length > 0
                    ? `已附加 ${attachedImages.length}/${MAX_CHAT_IMAGES} 张图片`
                    : 'Enter 发送 · Shift+Enter 换行'}
                </span>
              </div>

              {loading ? (
                <button
                  type="button"
                  onClick={handleStop}
                  className="group inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-ink-900 dark:bg-slate-100 hover:bg-ink-700 dark:hover:bg-white text-paper-50 dark:text-slate-900 text-[11px] font-medium shadow-sm transition-all shrink-0 active:scale-[0.97]"
                  title="停止生成"
                  aria-label="停止生成"
                >
                  <span className="relative flex items-center justify-center w-2.5 h-2.5">
                    <span className="w-2 h-2 rounded-[2px] bg-current" />
                  </span>
                  <span>停止</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={(!input.trim() && attachedImages.length === 0) || imageSendBlocked}
                  onClick={() => void sendQuestion(input)}
                  className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-ink-900 dark:bg-indigo-600 hover:bg-ink-700 dark:hover:bg-indigo-500 text-paper-50 dark:text-white disabled:opacity-35 disabled:cursor-not-allowed shrink-0 transition-all shadow-sm active:scale-[0.97]"
                  title={
                    imageSendBlocked
                      ? '当前模型不支持图片识别，请切换模型或移除图片'
                      : '发送问题 (Enter)'
                  }
                  aria-label="发送问题"
                >
                  <ArrowUp className="w-4 h-4 stroke-[2.25]" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Image Preview Lightbox Modal */}
      {previewImageUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-6"
          onClick={() => setPreviewImageUrl(null)}
        >
          <div
            className="relative max-w-[90vw] max-h-[88vh] flex flex-col items-end gap-2"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setPreviewImageUrl(null)}
              className="p-1.5 rounded-full bg-white/15 hover:bg-white/25 text-white transition-colors"
              aria-label="关闭图片预览"
            >
              <X className="w-4 h-4" />
            </button>
            <img
              src={previewImageUrl}
              alt="图片预览"
              className="max-w-[88vw] max-h-[82vh] rounded-xl shadow-2xl border border-white/15 bg-white object-contain"
            />
          </div>
        </div>
      )}
    </div>
  );
});
