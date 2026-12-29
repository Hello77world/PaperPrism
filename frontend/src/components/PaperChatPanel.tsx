import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { MathText } from './MathText';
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

function renderInlineMarkdownWithMath(line: string) {
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  const parts: Array<{ kind: 'text' | 'bold' | 'code'; value: string }> = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > last) {
      parts.push({ kind: 'text', value: line.slice(last, m.index) });
    }
    const raw = m[0];
    if (raw.startsWith('**') && raw.endsWith('**')) {
      parts.push({ kind: 'bold', value: raw.slice(2, -2) });
    } else if (raw.startsWith('`') && raw.endsWith('`')) {
      parts.push({ kind: 'code', value: raw.slice(1, -1) });
    }
    last = m.index + raw.length;
  }
  if (last < line.length) {
    parts.push({ kind: 'text', value: line.slice(last) });
  }

  return parts.map((p, idx) => {
    if (p.kind === 'bold') {
      return (
        <strong key={idx} className="font-semibold text-ink-900 dark:text-slate-100">
          <MathText text={p.value} />
        </strong>
      );
    }
    if (p.kind === 'code') {
      return (
        <code
          key={idx}
          className="px-1 py-0.5 mx-0.5 rounded bg-paper-100 dark:bg-slate-800 border border-paper-200/80 dark:border-slate-700 font-mono text-[11px] text-indigo-700 dark:text-indigo-300 break-all"
        >
          {p.value}
        </code>
      );
    }
    return (
      <Fragment key={idx}>
        <MathText text={p.value} />
      </Fragment>
    );
  });
}

export function RichMathMarkdown({ content }: { content: string }) {
  const blocks = useMemo(() => {
    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const out: Array<{
      type: 'heading' | 'bullet' | 'ordered' | 'para' | 'spacer' | 'codeblock' | 'mathblock';
      text: string;
      num?: string;
    }> = [];
    let i = 0;
    while (i < lines.length) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();

      // Fenced code blocks ```...```
      if (trimmed.startsWith('```')) {
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1; // skip closing ```
        out.push({ type: 'codeblock', text: codeLines.join('\n') });
        continue;
      }

      // Multi-line display math blocks ($$ on its own line ... $$)
      if (trimmed === '$$') {
        const mathLines: string[] = [];
        i += 1;
        while (i < lines.length && lines[i].trim() !== '$$') {
          mathLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1; // skip closing $$
        const body = mathLines.join('\n').trim();
        if (body) {
          out.push({ type: 'mathblock', text: `$$${body}$$` });
        }
        continue;
      }

      // Single-line display math block $$...$$ or \[...\]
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

      // Multi-line \[ ... \] display math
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

      if (!trimmed) {
        out.push({ type: 'spacer', text: '' });
        i += 1;
        continue;
      }
      const hMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
      if (hMatch) {
        out.push({ type: 'heading', text: hMatch[1] });
        i += 1;
        continue;
      }
      const bMatch = trimmed.match(/^[-*•]\s+(.+)$/);
      if (bMatch) {
        out.push({ type: 'bullet', text: bMatch[1] });
        i += 1;
        continue;
      }
      const oMatch = trimmed.match(/^(\d+[.)])\s+(.+)$/);
      if (oMatch) {
        out.push({ type: 'ordered', num: oMatch[1], text: oMatch[2] });
        i += 1;
        continue;
      }
      out.push({ type: 'para', text: trimmed });
      i += 1;
    }
    return out;
  }, [content]);

  return (
    <div className="min-w-0 max-w-full overflow-hidden space-y-1.5 text-[12.5px] leading-[1.68] text-ink-800 dark:text-slate-200 break-words">
      {blocks.map((b, i) => {
        if (b.type === 'spacer') return <div key={i} className="h-1" />;
        if (b.type === 'codeblock') {
          return (
            <pre
              key={i}
              className="max-w-full overflow-x-auto rounded-lg bg-paper-100/90 dark:bg-slate-800/90 border border-paper-200/80 dark:border-slate-700 px-3 py-2 font-mono text-[11px] leading-relaxed text-ink-800 dark:text-slate-200"
            >
              <code>{b.text}</code>
            </pre>
          );
        }
        if (b.type === 'mathblock') {
          return (
            <div key={i} className="min-w-0 max-w-full overflow-x-auto overflow-y-hidden">
              <MathText text={b.text} className="block max-w-full" />
            </div>
          );
        }
        if (b.type === 'heading') {
          return (
            <div
              key={i}
              className="min-w-0 max-w-full font-semibold text-[13px] text-ink-900 dark:text-slate-100 pt-1 break-words"
            >
              {renderInlineMarkdownWithMath(b.text)}
            </div>
          );
        }
        if (b.type === 'bullet') {
          return (
            <div key={i} className="flex items-start gap-2 pl-1 min-w-0 max-w-full">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-500/80 shrink-0 mt-[8px]" />
              <div className="min-w-0 flex-1 max-w-full overflow-hidden break-words">
                {renderInlineMarkdownWithMath(b.text)}
              </div>
            </div>
          );
        }
        if (b.type === 'ordered') {
          return (
            <div key={i} className="flex items-start gap-1.5 pl-0.5 min-w-0 max-w-full">
              <span className="font-mono text-[11.5px] font-semibold text-indigo-600 dark:text-indigo-400 shrink-0 mt-[1px]">
                {b.num}
              </span>
              <div className="min-w-0 flex-1 max-w-full overflow-hidden break-words">
                {renderInlineMarkdownWithMath(b.text)}
              </div>
            </div>
          );
        }
        return (
          <p key={i} className="min-w-0 max-w-full break-words">
            {renderInlineMarkdownWithMath(b.text)}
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
    const ok = await copyTextReliable(text);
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
        className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden px-4 py-4 space-y-4"
      >
        {loadingSessions && messages.length === 0 ? (
          <div className="h-full flex items-center justify-center gap-2 text-xs text-ink-400 dark:text-slate-500">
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
                <div className="space-y-2">
                  {starterQuestions.map((q, idx) => (
                    <button
                      key={`${hasPaperSpecificQuestions ? 'paper' : 'domain'}-${idx}`}
                      type="button"
                      disabled={loading}
                      onClick={() => void sendQuestion(q)}
                      className="w-full text-left px-3.5 py-2.5 rounded-xl border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-indigo-300 dark:hover:border-indigo-500/60 hover:bg-indigo-50/40 dark:hover:bg-indigo-500/10 text-xs text-ink-800 dark:text-slate-200 leading-relaxed transition-all flex items-start gap-2.5 shadow-sm disabled:opacity-50"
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
                  <div className="max-w-[85%] min-w-0 overflow-hidden rounded-2xl rounded-tr-sm bg-ink-900 dark:bg-indigo-600 text-white px-3.5 py-2.5 text-xs leading-relaxed shadow-sm whitespace-pre-wrap break-words">
                    {msg.content}
                  </div>
                </div>
              );
            }

            if (msg.error) {
              return (
                <div
                  key={msg.id}
                  className="min-w-0 max-w-full overflow-hidden rounded-xl border border-rose-200 dark:border-rose-500/35 bg-rose-50/85 dark:bg-rose-950/40 p-3.5 space-y-2 text-xs break-words"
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
                className="min-w-0 max-w-full overflow-hidden rounded-2xl rounded-tl-sm border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm space-y-3"
              >
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center flex-wrap gap-1.5 min-w-0">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 shrink-0">
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>PaperLens 精读助手</span>
                    </span>
                    {msg.contextCoverage && msg.contextCoverage.total_pages > 0 && (() => {
                      const badge = formatCoverageBadge(msg.contextCoverage);
                      return (
                        <span
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-50/90 dark:bg-emerald-500/15 border border-emerald-200/70 dark:border-emerald-500/30 text-[10px] font-medium text-emerald-700 dark:text-emerald-300 shrink-0"
                          title={badge.title}
                        >
                          <FileText className="w-2.5 h-2.5 shrink-0" />
                          <span>{badge.label}</span>
                        </span>
                      );
                    })()}
                    {msg.usage && msg.usage.total_tokens > 0 && (
                      <span
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-paper-100/90 dark:bg-slate-800 text-[10px] font-mono text-ink-500 dark:text-slate-400 shrink-0"
                        title={`输入 ${msg.usage.prompt_tokens.toLocaleString()} · 输出 ${msg.usage.completion_tokens.toLocaleString()} · 总计 ${msg.usage.total_tokens.toLocaleString()} tokens`}
                      >
                        <Coins className="w-2.5 h-2.5 text-amber-600/80 dark:text-amber-400/80" />
                        <span>{formatCompactTokens(msg.usage.total_tokens)} tok</span>
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy(msg.id, msg.content)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] text-ink-500 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors shrink-0"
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

                <RichMathMarkdown content={msg.content} />

                {/* Clickable Original PDF Anchor Citations */}
                {msg.anchors && msg.anchors.length > 0 && (
                  <div className="pt-2 border-t border-paper-100 dark:border-slate-800 space-y-1.5">
                    <div className="text-[10.5px] font-semibold text-ink-500 dark:text-slate-400 flex items-center gap-1">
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
                          className="group inline-flex items-center gap-1.5 max-w-full px-2 py-1 rounded-lg bg-indigo-50/90 dark:bg-indigo-500/15 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 border border-indigo-200/80 dark:border-indigo-500/35 text-[11px] text-indigo-800 dark:text-indigo-200 transition-colors"
                        >
                          <span className="font-mono font-semibold shrink-0">
                            [p.{anchor.page}] 原文引用
                          </span>
                          {anchor.quote && (
                            <span className="text-[10.5px] text-indigo-700/80 dark:text-indigo-300/80 truncate max-w-[180px]">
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
                  <div className="pt-2 border-t border-paper-100 dark:border-slate-800 space-y-1.5">
                    <div className="text-[10.5px] font-medium text-ink-400 dark:text-slate-500">
                      推荐继续追问
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {msg.suggestedFollowups.map((follow, fIdx) => (
                        <button
                          key={fIdx}
                          type="button"
                          disabled={loading}
                          onClick={() => void sendQuestion(follow)}
                          className="text-left px-2.5 py-1 rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800/80 hover:border-indigo-300 dark:hover:border-indigo-500/50 hover:bg-indigo-50/50 dark:hover:bg-indigo-500/15 text-[11px] text-ink-700 dark:text-slate-300 transition-colors disabled:opacity-50"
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
          <div className="rounded-2xl rounded-tl-sm border border-paper-200/90 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 px-4 py-3 flex items-center gap-2.5 text-xs text-ink-600 dark:text-slate-300 shadow-sm">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span>正在结合论文全文与上下文生成回答…</span>
          </div>
        )}
      </div>

      {/* Bottom Input Composer */}
      <div className="shrink-0 p-3 bg-white dark:bg-slate-900 border-t border-paper-200 dark:border-slate-800">
        <div className="flex items-end gap-2 rounded-2xl border border-paper-300 dark:border-slate-700 bg-paper-50/75 dark:bg-slate-800/80 px-3 py-2 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/15 focus-within:bg-white dark:focus-within:bg-slate-800 transition-all">
          <textarea
            ref={textareaRef}
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={loading}
            placeholder="就本文方法、公式、实验细节继续提问…（Enter 发送，Shift+Enter 换行）"
            className="flex-1 resize-none bg-transparent text-xs text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:outline-none leading-relaxed max-h-28"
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
