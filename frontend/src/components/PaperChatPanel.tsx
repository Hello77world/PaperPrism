import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  Check,
  ChevronDown,
  Clock,
  Coins,
  Copy,
  Crosshair,
  FileText,
  History,
  KeyRound,
  Loader2,
  MessageSquarePlus,
  MessageSquareText,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  ChatAnchor,
  ChatContextCoverage,
  ChatHistoryItem,
  ChatSessionItem,
  ChatSessionMessage,
  DomainId,
  ErrorDiagnostic,
  InteractionUsageStats,
  LlmSettings,
  UsageStats,
} from '../types';
import {
  chatWithPaper,
  deletePaperChatSession,
  generateSuggestedQuestions,
  listPaperChats,
  normalizeErrorDiagnostic,
} from '../lib/api';
import { getDomainProfile, resolveDomainId } from '../lib/domainProfiles';
import { isEffectiveVisionEnabled } from '../lib/settings';
import { MathText, stripLeakedBlockIds } from './MathText';
import { copyTextReliable } from './ContextMenu';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  anchors?: ChatAnchor[];
  suggestedFollowups?: string[];
  contextCoverage?: ChatContextCoverage | null;
  usage?: UsageStats | null;
  error?: ErrorDiagnostic | null;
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
  onLocateAnchor: (anchor: ChatAnchor) => void;
  onOpenSettings: () => void;
  onUsageUpdated?: (usage: InteractionUsageStats) => void;
  onSuggestedQuestionsUpdated?: (paperId: string, questions: string[]) => void;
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
    <div className="min-w-0 max-w-full text-[14px] leading-[1.8] tracking-[0.01em] text-ink-800 dark:text-slate-200 break-words">
      {blocks.map((b, i) => {
        if (b.type === 'spacer') {
          const prev = i > 0 ? blocks[i - 1] : null;
          const next = i + 1 < blocks.length ? blocks[i + 1] : null;
          // Only render subtle extra gap between consecutive paragraphs so headings/lists/tables don't double-pad
          if (prev?.type === 'para' && next?.type === 'para') {
            return <div key={i} className="h-1.5" />;
          }
          return null;
        }

        if (b.type === 'hr') {
          return <hr key={i} className="my-4 border-paper-200 dark:border-slate-800" />;
        }

        if (b.type === 'codeblock') {
          return <MarkdownCodeBlock key={i} lang={b.lang} code={b.text} />;
        }

        if (b.type === 'mathblock') {
          return (
            <div key={i} className="my-3.5 min-w-0 max-w-full overflow-x-auto py-0.5">
              <MathText text={b.text} disablePlainHeuristics className="block max-w-full" />
            </div>
          );
        }

        if (b.type === 'heading') {
          const cls =
            b.level <= 2
              ? 'text-[15.5px] font-semibold text-ink-900 dark:text-slate-100 mt-5 first:mt-0 mb-2 pb-1.5 border-b border-paper-200/80 dark:border-slate-800 leading-snug'
              : b.level === 3
                ? 'text-[14.5px] font-semibold text-ink-900 dark:text-slate-100 mt-4 first:mt-0 mb-1.5 leading-snug'
                : 'text-[13.5px] font-semibold text-ink-900 dark:text-slate-100 mt-3 first:mt-0 mb-1 leading-snug';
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
              className="my-3 pl-3.5 pr-3.5 py-2.5 rounded-r-xl border-l-[3px] border-indigo-400/80 dark:border-indigo-500/70 bg-indigo-50/45 dark:bg-indigo-500/10 text-[13.5px] leading-[1.75] text-ink-700 dark:text-slate-300 space-y-1.5"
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
              className="my-3.5 max-w-full overflow-x-auto rounded-xl border border-paper-200 dark:border-slate-700/90 bg-white dark:bg-slate-900/80 shadow-sm"
            >
              <table className="w-full border-collapse text-[13px] leading-[1.65]">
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
            <div key={i} className="my-2.5 space-y-1.5">
              {b.items.map((item, idx) => (
                <div
                  key={idx}
                  style={{ paddingLeft: `${item.indent * 18}px` }}
                  className="flex items-start gap-2.5 min-w-0 max-w-full"
                >
                  {item.kind === 'bullet' ? (
                    <span
                      className={`shrink-0 mt-[10px] ${
                        item.indent === 0
                          ? 'w-1.5 h-1.5 rounded-full bg-indigo-500/80 dark:bg-indigo-400/85'
                          : item.indent === 1
                            ? 'w-1.5 h-1.5 rounded-full border border-indigo-400 dark:border-indigo-400'
                            : 'w-1.5 h-1.5 rounded-[2px] bg-ink-400/75 dark:bg-slate-500'
                      }`}
                    />
                  ) : (
                    <span className="font-mono text-[12.5px] font-semibold text-indigo-600 dark:text-indigo-400 shrink-0 mt-[1px] min-w-[1.25rem]">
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
          <p key={i} className="my-2.5 first:mt-0 last:mb-0 min-w-0 max-w-full break-words">
            {renderInlineMarkdownWithMath(b.text, inlineCtx)}
          </p>
        );
      })}
    </div>
  );
}

export function PaperChatPanel({
  paperId,
  paperTitle: _paperTitle,
  pageCount: _pageCount,
  domain,
  suggestedQuestions,
  isAnalyzing = false,
  isActiveTab = true,
  settings,
  onLocateAnchor,
  onOpenSettings,
  onUsageUpdated,
  onSuggestedQuestionsUpdated,
}: PaperChatPanelProps) {
  const [sessions, setSessions] = useState<ChatSessionItem[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [historyMenuOpen, setHistoryMenuOpen] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [generatedQuestions, setGeneratedQuestions] = useState<string[]>([]);
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [questionsError, setQuestionsError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const questionsAbortRef = useRef<AbortController | null>(null);
  const autoFetchedPapersRef = useRef<Set<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const historyMenuRef = useRef<HTMLDivElement | null>(null);
  const msgSeqRef = useRef(0);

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
    setLoading(false);
    setHistoryMenuOpen(false);
    setGeneratedQuestions([]);
    setLoadingQuestions(false);
    setQuestionsError(null);
    void reloadSessions(null);
  }, [paperId, reloadSessions]);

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
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
  };

  const handleStartNewChat = () => {
    handleStop();
    setActiveSessionId(null);
    setMessages([]);
    setInput('');
    setHistoryMenuOpen(false);
    textareaRef.current?.focus();
  };

  const handleSelectSession = (session: ChatSessionItem) => {
    handleStop();
    setActiveSessionId(session.id);
    setMessages(mapSessionMessages(session.messages));
    setHistoryMenuOpen(false);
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

  const sendQuestion = async (rawQuestion: string) => {
    const question = rawQuestion.trim();
    if (!question || loading) return;

    const history: ChatHistoryItem[] = messages
      .filter((m) => !m.error && m.content.trim())
      .slice(-16)
      .map((m) => ({ role: m.role, content: m.content }));

    const userMsg: ChatMessage = {
      id: `u-${++msgSeqRef.current}`,
      role: 'user',
      content: question,
    };

    const targetSessionId = activeSessionId;
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await chatWithPaper(
        paperId,
        {
          question,
          history,
          session_id: targetSessionId,
          use_vision: isEffectiveVisionEnabled(settings),
        },
        settings,
        controller.signal
      );
      if (controller.signal.aborted) return;

      if (res.interaction_usage) {
        onUsageUpdated?.(res.interaction_usage);
      }

      const assistantMsg: ChatMessage = {
        id: `a-${++msgSeqRef.current}`,
        role: 'assistant',
        content: res.answer || '（模型未返回回答内容）',
        anchors: Array.isArray(res.anchors) ? res.anchors : [],
        suggestedFollowups: Array.isArray(res.suggested_followups)
          ? res.suggested_followups.filter((s) => Boolean(s?.trim()))
          : [],
        contextCoverage: res.context_coverage ?? null,
        usage: res.usage ?? null,
      };
      setMessages((prev) => [...prev, assistantMsg]);

      const resolvedSessionId = res.session_id || targetSessionId;
      if (resolvedSessionId) {
        setActiveSessionId(resolvedSessionId);
        // Refresh persisted session list silently so titles/timestamps/tokens stay in sync
        listPaperChats(paperId)
          .then((list) => setSessions(list))
          .catch(() => {});
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      const diag = normalizeErrorDiagnostic(err, { defaultTitle: '论文追问失败' });
      const errMsg: ChatMessage = {
        id: `e-${++msgSeqRef.current}`,
        role: 'assistant',
        content: '',
        error: diag,
      };
      setMessages((prev) => [...prev, errMsg]);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setLoading(false);
      }
    }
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
        className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden px-4 sm:px-6 py-5"
      >
        <div className="max-w-[78ch] mx-auto space-y-5">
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
                      onClick={() => void sendQuestion(q)}
                      className="w-full text-left px-4 py-3 rounded-xl border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-indigo-300 dark:hover:border-indigo-500/60 hover:bg-indigo-50/40 dark:hover:bg-indigo-500/10 text-[13px] text-ink-800 dark:text-slate-200 leading-relaxed transition-all flex items-start gap-2.5 shadow-sm disabled:opacity-50"
                    >
                      <span className="w-5 h-5 rounded-md bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 font-mono text-[10.5px] font-semibold flex items-center justify-center shrink-0 mt-0.5">
                        Q{idx + 1}
                      </span>
                      <span className="min-w-0 flex-1">{q}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="flex justify-end min-w-0 max-w-full">
                  <div className="max-w-[85%] min-w-0 overflow-hidden rounded-2xl rounded-tr-sm bg-ink-900 dark:bg-indigo-600 text-white px-4 py-2.5 text-[13.5px] leading-[1.68] shadow-sm whitespace-pre-wrap break-words">
                    {msg.content}
                  </div>
                </div>
              );
            }

            if (msg.error) {
              return (
                <div
                  key={msg.id}
                  className="min-w-0 max-w-full overflow-hidden rounded-xl border border-rose-200 dark:border-rose-500/35 bg-rose-50/85 dark:bg-rose-950/40 p-4 space-y-2 text-[13px] break-words"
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
                </div>
              );
            }

            return (
              <div
                key={msg.id}
                className="min-w-0 max-w-full overflow-hidden rounded-2xl rounded-tl-sm border border-paper-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 px-5 py-4 shadow-sm space-y-3.5"
              >
                <div className="flex items-center justify-between gap-2 min-w-0 pb-2 border-b border-paper-100/90 dark:border-slate-800/80">
                  <div className="flex items-center flex-wrap gap-1.5 min-w-0">
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-ink-500 dark:text-slate-400 shrink-0">
                      <Sparkles className="w-3.5 h-3.5 text-indigo-500/85 dark:text-indigo-400" />
                      <span>PaperLens 精读助手</span>
                    </span>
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
                </div>

                <RichMathMarkdown
                  content={msg.content}
                  anchors={msg.anchors}
                  onLocateAnchor={onLocateAnchor}
                />

                {/* Clickable Original PDF Anchor Citations */}
                {msg.anchors && msg.anchors.length > 0 && (
                  <div className="pt-2.5 border-t border-paper-100 dark:border-slate-800 space-y-1.5">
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
                          title={anchor.quote ? `${anchor.block_id}：${anchor.quote}` : anchor.block_id}
                          className="group inline-flex items-center gap-1.5 max-w-full px-2.5 py-1 rounded-lg bg-indigo-50/85 dark:bg-indigo-500/15 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 border border-indigo-200/80 dark:border-indigo-500/35 text-[11.5px] text-indigo-800 dark:text-indigo-200 transition-colors"
                        >
                          <span className="font-mono font-semibold shrink-0">
                            [p.{anchor.page}] 原文引用
                          </span>
                          {anchor.quote && (
                            <span className="text-[11px] text-indigo-700/80 dark:text-indigo-300/80 truncate max-w-[200px]">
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
                  <div className="pt-2.5 border-t border-paper-100 dark:border-slate-800 space-y-1.5">
                    <div className="text-[11px] font-medium text-ink-400 dark:text-slate-500">
                      推荐继续追问
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {msg.suggestedFollowups.map((follow, fIdx) => (
                        <button
                          key={fIdx}
                          type="button"
                          disabled={loading}
                          onClick={() => void sendQuestion(follow)}
                          className="text-left px-3 py-1.5 rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800/80 hover:border-indigo-300 dark:hover:border-indigo-500/50 hover:bg-indigo-50/50 dark:hover:bg-indigo-500/15 text-[12px] text-ink-700 dark:text-slate-300 transition-colors disabled:opacity-50"
                        >
                          {follow}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}

        {loading && (
          <div className="rounded-2xl rounded-tl-sm border border-paper-200/90 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 px-4 py-3.5 flex items-center gap-2.5 text-[13px] text-ink-600 dark:text-slate-300 shadow-sm">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span>正在结合论文全文与上下文生成回答…</span>
          </div>
        )}
        </div>
      </div>

      {/* Bottom Input Composer */}
      <div className="shrink-0 p-3 bg-white dark:bg-slate-900 border-t border-paper-200 dark:border-slate-800">
        <div className="max-w-[78ch] mx-auto flex items-end gap-2 rounded-2xl border border-paper-300 dark:border-slate-700 bg-paper-50/75 dark:bg-slate-800/80 px-3.5 py-2.5 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/15 focus-within:bg-white dark:focus-within:bg-slate-800 transition-all">
          <textarea
            ref={textareaRef}
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={loading}
            placeholder="就本文方法、公式、实验细节继续提问…（Enter 发送，Shift+Enter 换行）"
            className="flex-1 resize-none bg-transparent text-[13.5px] text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:outline-none leading-relaxed max-h-28"
          />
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
              disabled={!input.trim()}
              onClick={() => void sendQuestion(input)}
              className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-ink-900 dark:bg-indigo-600 hover:bg-ink-700 dark:hover:bg-indigo-500 text-paper-50 dark:text-white disabled:opacity-35 disabled:cursor-not-allowed shrink-0 transition-all shadow-sm active:scale-[0.97]"
              title="发送问题 (Enter)"
              aria-label="发送问题"
            >
              <ArrowUp className="w-4 h-4 stroke-[2.25]" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
