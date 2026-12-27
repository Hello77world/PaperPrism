import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Crosshair,
  KeyRound,
  Loader2,
  MessageSquareText,
  Send,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  ChatAnchor,
  ChatHistoryItem,
  DomainId,
  ErrorDiagnostic,
  LlmSettings,
} from '../types';
import { chatWithPaper, normalizeErrorDiagnostic } from '../lib/api';
import { getDomainProfile, resolveDomainId } from '../lib/domainProfiles';
import { MathText } from './MathText';
import { copyTextReliable } from './ContextMenu';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  anchors?: ChatAnchor[];
  suggestedFollowups?: string[];
  error?: ErrorDiagnostic | null;
}

interface PaperChatPanelProps {
  paperId: string;
  paperTitle?: string;
  domain?: string | null;
  settings: LlmSettings;
  onLocateAnchor: (anchor: ChatAnchor) => void;
  onOpenSettings: () => void;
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

function renderInlineMarkdownWithMath(line: string) {
  // Parse **bold** and `code` segments while rendering prose/formulas with MathText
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
          className="px-1 py-0.5 mx-0.5 rounded bg-paper-100 dark:bg-slate-800 border border-paper-200/80 dark:border-slate-700 font-mono text-[11px] text-indigo-700 dark:text-indigo-300"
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
    const out: Array<{ type: 'heading' | 'bullet' | 'ordered' | 'para' | 'spacer'; text: string; num?: string }> = [];
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        out.push({ type: 'spacer', text: '' });
        continue;
      }
      const hMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
      if (hMatch) {
        out.push({ type: 'heading', text: hMatch[1] });
        continue;
      }
      const bMatch = trimmed.match(/^[-*•]\s+(.+)$/);
      if (bMatch) {
        out.push({ type: 'bullet', text: bMatch[1] });
        continue;
      }
      const oMatch = trimmed.match(/^(\d+[.)])\s+(.+)$/);
      if (oMatch) {
        out.push({ type: 'ordered', num: oMatch[1], text: oMatch[2] });
        continue;
      }
      out.push({ type: 'para', text: trimmed });
    }
    return out;
  }, [content]);

  return (
    <div className="space-y-1.5 text-[12.5px] leading-[1.68] text-ink-800 dark:text-slate-200 break-words">
      {blocks.map((b, i) => {
        if (b.type === 'spacer') return <div key={i} className="h-1" />;
        if (b.type === 'heading') {
          return (
            <div key={i} className="font-semibold text-[13px] text-ink-900 dark:text-slate-100 pt-1">
              {renderInlineMarkdownWithMath(b.text)}
            </div>
          );
        }
        if (b.type === 'bullet') {
          return (
            <div key={i} className="flex items-start gap-2 pl-1">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-500/80 shrink-0 mt-[8px]" />
              <div className="min-w-0 flex-1">{renderInlineMarkdownWithMath(b.text)}</div>
            </div>
          );
        }
        if (b.type === 'ordered') {
          return (
            <div key={i} className="flex items-start gap-1.5 pl-0.5">
              <span className="font-mono text-[11.5px] font-semibold text-indigo-600 dark:text-indigo-400 shrink-0 mt-[1px]">
                {b.num}
              </span>
              <div className="min-w-0 flex-1">{renderInlineMarkdownWithMath(b.text)}</div>
            </div>
          );
        }
        return <p key={i}>{renderInlineMarkdownWithMath(b.text)}</p>;
      })}
    </div>
  );
}

export function PaperChatPanel({
  paperId,
  paperTitle,
  domain,
  settings,
  onLocateAnchor,
  onOpenSettings,
}: PaperChatPanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const msgSeqRef = useRef(0);

  const domainId = resolveDomainId(domain);
  const domainProfile = getDomainProfile(domainId);
  const starterQuestions = DOMAIN_STARTER_QUESTIONS[domainId] ?? DOMAIN_STARTER_QUESTIONS.general;

  // Reset conversation when switching papers
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setMessages([]);
    setInput('');
    setLoading(false);
  }, [paperId]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

  const sendQuestion = async (rawQuestion: string) => {
    const question = rawQuestion.trim();
    if (!question || loading) return;

    const history: ChatHistoryItem[] = messages
      .filter((m) => !m.error && m.content.trim())
      .slice(-10)
      .map((m) => ({ role: m.role, content: m.content }));

    const userMsg: ChatMessage = {
      id: `u-${++msgSeqRef.current}`,
      role: 'user',
      content: question,
    };

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await chatWithPaper(
        paperId,
        { question, history },
        settings,
        controller.signal
      );
      if (controller.signal.aborted) return;

      const assistantMsg: ChatMessage = {
        id: `a-${++msgSeqRef.current}`,
        role: 'assistant',
        content: res.answer || '（模型未返回回答内容）',
        anchors: Array.isArray(res.anchors) ? res.anchors : [],
        suggestedFollowups: Array.isArray(res.suggested_followups)
          ? res.suggested_followups.filter((s) => Boolean(s?.trim()))
          : [],
      };
      setMessages((prev) => [...prev, assistantMsg]);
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

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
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
      {/* Compact Header Strip */}
      <div className="shrink-0 px-4 py-2 bg-white/95 dark:bg-slate-900/95 border-b border-paper-200 dark:border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <MessageSquareText className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
          <span className="text-xs font-semibold text-ink-900 dark:text-slate-100 truncate">
            原文锚点追问
          </span>
          <span
            className={`hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-full border text-[10px] font-medium shrink-0 ${domainProfile.badgeCls}`}
          >
            {domainProfile.shortLabel}
          </span>
        </div>

        {messages.length > 0 && (
          <button
            type="button"
            onClick={() => {
              handleStop();
              setMessages([]);
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-ink-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors shrink-0"
            title="清空当前对话记录"
          >
            <Trash2 className="w-3 h-3" />
            <span>清空对话</span>
          </button>
        )}
      </div>

      {/* Chat Messages Area */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {messages.length === 0 ? (
          <div className="max-w-xl mx-auto pt-4 space-y-4">
            <div className="rounded-2xl border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-2">
              <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200/70 dark:border-indigo-500/30 text-[11px] font-medium text-indigo-700 dark:text-indigo-300">
                <Sparkles className="w-3 h-3" />
                <span>基于原文全文检索 + 精准页码坐标回跳</span>
              </div>
              <h3 className="text-sm font-semibold text-ink-900 dark:text-slate-100">
                针对当前论文深入追问细节、公式与实验证据
              </h3>
              <p className="text-xs text-ink-500 dark:text-slate-400 leading-relaxed">
                系统会自动检索{paperTitle ? `《${paperTitle.slice(0, 48)}${paperTitle.length > 48 ? '…' : ''}》` : '本文'}的高相关原文段落作答，并在回答下方附上可点击的{' '}
                <span className="font-mono text-indigo-600 dark:text-indigo-400">[p.X] 原文引用</span>{' '}
                徽章，点击立即定位高亮左侧 PDF。
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-[11px] font-semibold text-ink-500 dark:text-slate-400 px-1">
                {domainProfile.shortLabel} · 一键提问示例
              </div>
              <div className="space-y-2">
                {starterQuestions.map((q, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => void sendQuestion(q)}
                    className="w-full text-left px-3.5 py-2.5 rounded-xl border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-indigo-300 dark:hover:border-indigo-500/60 hover:bg-indigo-50/40 dark:hover:bg-indigo-500/10 text-xs text-ink-800 dark:text-slate-200 leading-relaxed transition-all flex items-start gap-2.5 shadow-sm"
                  >
                    <span className="w-5 h-5 rounded-md bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 font-mono text-[10.5px] font-semibold flex items-center justify-center shrink-0 mt-0.5">
                      Q{idx + 1}
                    </span>
                    <span className="min-w-0 flex-1">{q}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-ink-900 dark:bg-indigo-600 text-white px-3.5 py-2.5 text-xs leading-relaxed shadow-sm whitespace-pre-wrap break-words">
                    {msg.content}
                  </div>
                </div>
              );
            }

            if (msg.error) {
              return (
                <div
                  key={msg.id}
                  className="rounded-xl border border-rose-200 dark:border-rose-500/35 bg-rose-50/85 dark:bg-rose-950/40 p-3.5 space-y-2 text-xs"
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
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-medium transition-colors"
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
                className="rounded-2xl rounded-tl-sm border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>PaperLens 精读助手</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopy(msg.id, msg.content)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] text-ink-500 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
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
          <div className="rounded-2xl rounded-tl-sm border border-indigo-200/80 dark:border-indigo-500/30 bg-indigo-50/60 dark:bg-indigo-500/10 px-4 py-3 flex items-center justify-between gap-3 text-xs text-indigo-800 dark:text-indigo-200">
            <div className="flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span>正在检索原文相关段落并结合上下文生成回答...</span>
            </div>
            <button
              type="button"
              onClick={handleStop}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-500/20 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 text-[11px] font-medium hover:bg-rose-100 dark:hover:bg-rose-500/30 transition-colors shrink-0"
            >
              <Square className="w-2.5 h-2.5 fill-current" />
              <span>停止</span>
            </button>
          </div>
        )}
      </div>

      {/* Bottom Input Composer */}
      <div className="shrink-0 p-3 bg-white dark:bg-slate-900 border-t border-paper-200 dark:border-slate-800">
        <div className="flex items-end gap-2 rounded-xl border border-paper-300 dark:border-slate-700 bg-paper-50/70 dark:bg-slate-800/80 px-3 py-2 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/20 focus-within:bg-white dark:focus-within:bg-slate-800 transition-all">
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
              className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-rose-600 hover:bg-rose-700 text-white shrink-0 transition-colors"
              title="停止生成"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              disabled={!input.trim()}
              onClick={() => void sendQuestion(input)}
              className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-40 disabled:cursor-not-allowed shrink-0 transition-colors"
              title="发送问题 (Enter)"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
