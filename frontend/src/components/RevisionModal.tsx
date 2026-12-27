import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  FileText,
  FlaskConical,
  GitBranch,
  Loader2,
  Plus,
  Send,
  Sparkles,
  Square,
  Table2,
  Undo2,
  Wand2,
  X,
} from 'lucide-react';
import type {
  ErrorDiagnostic,
  LlmSettings,
  RevisePaperRequest,
  RevisePaperResponse,
  RevisionMode,
  RevisionTarget,
} from '../types';
import { normalizeErrorDiagnostic } from '../lib/api';
import { getEffectiveUiProfile, isSurveyPaperType } from '../lib/domainProfiles';
import { formatProviderModelLabel } from '../lib/settings';
import { ErrorDiagnosticBanner } from './ErrorDiagnosticBanner';

interface RevisionModalProps {
  open: boolean;
  initialTarget: RevisionTarget;
  initialMode?: RevisionMode;
  initialInstruction?: string;
  paperTitle: string;
  domain?: string | null;
  paperType?: string | null;
  settings: LlmSettings;
  canUndo: boolean;
  revisionHistoryCount: number;
  undoing: boolean;
  suppressEscape?: boolean;
  onClose: () => void;
  onSubmitRevision: (
    req: RevisePaperRequest,
    signal: AbortSignal
  ) => Promise<RevisePaperResponse>;
  onUndoRevision: () => Promise<void>;
  onOpenSettings: () => void;
}

const TARGET_LABEL_MAP: Record<RevisionTarget, string> = {
  flow_graph: '流程图 / 架构图',
  terms: '关键术语',
  innovations: '创新与核验',
  summary: '速览摘要',
  survey_overview: '主流方法族对比表',
  auto: '智能定位',
};

const QUICK_PROMPTS: Record<RevisionTarget, string[]> = {
  flow_graph: [
    '修正节点连接顺序与箭头方向',
    '补充遗漏的核心模块或分支',
    '简化并合并冗余节点，让层次更清晰',
    '修正节点的创新标记（新增/改进/基线）',
  ],
  terms: [
    '扫描全文补漏所有遗漏的关键术语与缩写',
    '补齐文中重要数学符号与公式变量定义',
    '修正已有术语的通俗含义与本文语境作用',
  ],
  innovations: [
    '补充遗漏的核心创新点与对照实验证据',
    '重新核对各创新点的实证状态与具体指标',
    '修正与原文不符的创新声明或对比基线',
  ],
  summary: [
    '修正一句话总结，使其更准确概括论文贡献',
    '修正核心问题与核心方法描述偏差',
    '修正论文类型、学科归属或作者信息',
  ],
  survey_overview: [
    '补充遗漏的主流方法流派及代表性工作',
    '细化各方法族的核心优势、局限与适用场景',
    '补充综述总结的开放挑战与未来研究方向',
  ],
  auto: [
    '检查并同步修正流程图与创新点中的不一致之处',
    '根据上述反馈自动定位并修正所有受影响模块',
  ],
};

const SURVEY_QUICK_PROMPTS: Partial<Record<RevisionTarget, string[]>> = {
  flow_graph: [
    '补充遗漏的技术路线或分类分支',
    '优化研究范式的层级划分与演进脉络',
    '补充不同流派之间的融合或对比关联边',
    '修正节点的路线分类标签（经典/前沿/瓶颈）',
  ],
  innovations: [
    '补充遗漏的开放挑战与未来研究方向',
    '补齐主流流派横向对比洞察与代表文献依据',
    '补充文中核心评测基准与数据集全景总结',
  ],
  summary: [
    '修正综述一句话总结，更准确概括领域全景',
    '修正综述范围与分类框架描述',
    '修正论文类型或学科归属',
  ],
  auto: [
    '检查并同步更新分类图谱、洞察要点与方法族对比表',
    '根据上述反馈自动定位并修正所有受影响模块',
  ],
};

const PLACEHOLDER_BY_TARGET: Record<RevisionTarget, string> = {
  flow_graph:
    '请描述流程图中的错误或调整需求，例如：Cross-Attention 的箭头方向画反了，且漏掉了门控残差分支，请修正连接并补充该模块…',
  terms:
    '可选：描述漏掉的术语或解释有误的地方，例如：补充论文第 3 节提到的 KV Cache 与 RoPE，并修正注意力缩放因子的含义…',
  innovations:
    '请描述创新点或核验状态中的错误，例如：第 2 条创新点在 Table 3 有独立消融实验（提升 +1.8%），应标记为有消融实证…',
  summary:
    '请描述摘要或元数据中的偏差，例如：核心方法部分漏掉了两阶段蒸馏训练，请补充并精简一句话总结…',
  survey_overview:
    '请描述主流方法族横向对比表或开放挑战的修改需求，例如：补充基于状态空间模型（Mamba/SSM）的方法流派，并完善代表工作与适用场景…',
  auto:
    '直接描述你在任意位置发现的解析错误，AI 将自动判断并局部修正受影响的模块（其余未涉及模块保持不变）…',
};

const SURVEY_PLACEHOLDER_BY_TARGET: Partial<Record<RevisionTarget, string>> = {
  flow_graph:
    '请描述分类图谱中的遗漏或偏差，例如：缺少第 4 节提到的混合推理路线分支，请补充到分类图谱并与经典范式建立演进连线…',
  innovations:
    '请描述综述洞察或开放挑战中的遗漏，例如：补充第 6 节关于长上下文幻觉与评测基准偏差的开放挑战…',
  summary:
    '请描述综述摘要或分类框架的偏差，例如：本文是按「数据-模型-推理」三维度组织的综述，请修正分类框架描述…',
};

function parseTermInputList(raw: string): string[] {
  return raw
    .split(/[,，、;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function RevisionModal({
  open,
  initialTarget,
  initialMode,
  initialInstruction,
  paperTitle,
  domain,
  paperType,
  settings,
  canUndo,
  revisionHistoryCount,
  undoing,
  suppressEscape = false,
  onClose,
  onSubmitRevision,
  onUndoRevision,
  onOpenSettings,
}: RevisionModalProps) {
  const isSurvey = isSurveyPaperType(paperType);
  const domainProfile = useMemo(
    () => getEffectiveUiProfile(domain, paperType),
    [domain, paperType]
  );
  const [target, setTarget] = useState<RevisionTarget>(initialTarget);
  const [mode, setMode] = useState<RevisionMode>(
    initialMode ?? (initialTarget === 'terms' ? 'supplement' : 'revise')
  );
  const [instruction, setInstruction] = useState('');
  const [termChips, setTermChips] = useState<string[]>([]);
  const [termDraft, setTermDraft] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorDiag, setErrorDiag] = useState<ErrorDiagnostic | null>(null);
  const [lastResult, setLastResult] = useState<RevisePaperResponse | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const lastRequestRef = useRef<RevisePaperRequest | null>(null);

  // Sync initial target/mode/instruction whenever modal opens
  useEffect(() => {
    if (!open) return;
    setTarget(initialTarget);
    setMode(initialMode ?? (initialTarget === 'terms' ? 'supplement' : 'revise'));
    setInstruction(initialInstruction ?? '');
    setTermChips([]);
    setTermDraft('');
    setErrorDiag(null);
    setLastResult(null);
  }, [open, initialTarget, initialMode, initialInstruction]);

  // Abort any in-flight request on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  // Esc to close when idle (suppressed while another modal like SettingsModal is stacked above)
  useEffect(() => {
    if (!open || suppressEscape) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting && !undoing) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, suppressEscape, submitting, undoing, onClose]);

  const effectiveTermsToAdd = useMemo(() => {
    if (target !== 'terms') return [];
    const merged = [...termChips, ...parseTermInputList(termDraft)];
    const seen = new Set<string>();
    const unique: string[] = [];
    for (const t of merged) {
      const key = t.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(t);
      }
    }
    return unique;
  }, [target, termChips, termDraft]);

  if (!open) return null;

  const targetTabs: {
    id: RevisionTarget;
    label: string;
    icon: typeof GitBranch;
  }[] = [
    {
      id: 'flow_graph',
      label: isSurvey ? '分类图谱' : domainProfile.graph.sectionTitle.slice(0, 6) || '方法图谱',
      icon: GitBranch,
    },
    { id: 'terms', label: '关键术语', icon: BookOpen },
    { id: 'innovations', label: isSurvey ? '综述洞察' : '创新与核验', icon: FlaskConical },
    ...(isSurvey
      ? [{ id: 'survey_overview' as RevisionTarget, label: '方法族对比表', icon: Table2 }]
      : []),
    { id: 'summary', label: '速览摘要', icon: FileText },
    { id: 'auto', label: '智能定位', icon: Sparkles },
  ];

  const activeQuickPrompts =
    (isSurvey ? SURVEY_QUICK_PROMPTS[target] : undefined) ?? QUICK_PROMPTS[target];
  const activePlaceholder =
    (isSurvey ? SURVEY_PLACEHOLDER_BY_TARGET[target] : undefined) ??
    PLACEHOLDER_BY_TARGET[target];

  const handleAddTermDraft = () => {
    const items = parseTermInputList(termDraft);
    if (items.length === 0) return;
    setTermChips((prev) => {
      const existing = new Set(prev.map((x) => x.toLowerCase()));
      const next = [...prev];
      for (const item of items) {
        if (!existing.has(item.toLowerCase())) {
          existing.add(item.toLowerCase());
          next.push(item);
        }
      }
      return next;
    });
    setTermDraft('');
  };

  const handleRemoveTermChip = (termToRemove: string) => {
    setTermChips((prev) => prev.filter((t) => t !== termToRemove));
  };

  const canSubmit =
    !submitting &&
    !undoing &&
    (target === 'terms'
      ? mode === 'supplement' ||
        effectiveTermsToAdd.length > 0 ||
        Boolean(instruction.trim())
      : Boolean(instruction.trim()));

  const executeRequest = async (req: RevisePaperRequest) => {
    if (submitting || undoing) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    lastRequestRef.current = req;

    setSubmitting(true);
    setErrorDiag(null);
    try {
      const res = await onSubmitRevision(req, controller.signal);
      if (controller.signal.aborted) return;
      setLastResult(res);
      setInstruction('');
      setTermChips([]);
      setTermDraft('');
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      setErrorDiag(normalizeErrorDiagnostic(err, { defaultTitle: 'AI 局部纠错失败' }));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setSubmitting(false);
      }
    }
  };

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canSubmit) return;
    const req: RevisePaperRequest = {
      target,
      mode: target === 'terms' ? mode : 'revise',
      instruction: instruction.trim(),
      terms_to_add: target === 'terms' ? effectiveTermsToAdd : [],
      language: 'zh',
    };
    void executeRequest(req);
  };

  const handleOneClickScanTerms = () => {
    const req: RevisePaperRequest = {
      target: 'terms',
      mode: 'supplement',
      instruction: '',
      terms_to_add: effectiveTermsToAdd,
      language: 'zh',
    };
    void executeRequest(req);
  };

  const handleCancelRequest = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setSubmitting(false);
  };

  const handleUndoClick = async () => {
    if (!canUndo || undoing || submitting) return;
    setErrorDiag(null);
    try {
      await onUndoRevision();
      setLastResult(null);
    } catch (err) {
      setErrorDiag(normalizeErrorDiagnostic(err, { defaultTitle: '撤销上次修正失败' }));
    }
  };

  const submitButtonLabel = (() => {
    if (target === 'terms') {
      if (effectiveTermsToAdd.length > 0 && !instruction.trim()) {
        return `补充 ${effectiveTermsToAdd.length} 个指定术语`;
      }
      if (mode === 'supplement' && !instruction.trim()) {
        return '一键扫描全文补漏术语';
      }
      return mode === 'supplement' ? '执行术语补漏' : '执行术语纠错';
    }
    return '应用 AI 局部修正';
  })();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/45 dark:bg-black/70 backdrop-blur-[2px] p-3 sm:p-4"
      onClick={() => {
        if (!submitting && !undoing) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="revision-modal-title"
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 px-5 py-3.5 border-b border-paper-200 dark:border-slate-800 bg-paper-50/85 dark:bg-slate-900 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-indigo-50 dark:bg-indigo-500/20 border border-indigo-200/80 dark:border-indigo-500/35 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
              <Wand2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="revision-modal-title"
                className="text-sm font-semibold text-ink-900 dark:text-slate-100 leading-tight"
              >
                AI 局部纠错与术语补漏
              </h2>
              <p
                className="text-[11px] text-ink-500 dark:text-slate-400 truncate mt-0.5"
                title={paperTitle}
              >
                仅更新选定模块，保留其余解析结果与对话记录 · {formatProviderModelLabel(settings)}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={submitting || undoing}
            className="p-1.5 rounded-lg text-ink-400 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-200/70 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
            aria-label="关闭纠错弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Target Module Selector */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-semibold uppercase tracking-wider text-ink-500 dark:text-slate-400">
              选择需要修正的模块
            </label>
            <div
              className={`grid grid-cols-2 gap-1.5 ${
                targetTabs.length >= 6 ? 'sm:grid-cols-3' : 'sm:grid-cols-5'
              }`}
            >
              {targetTabs.map((tab) => {
                const Icon = tab.icon;
                const active = target === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    disabled={submitting || undoing}
                    onClick={() => {
                      setTarget(tab.id);
                      if (tab.id === 'terms') {
                        setMode('supplement');
                      } else {
                        setMode('revise');
                      }
                      setErrorDiag(null);
                    }}
                    className={`flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-xl border text-xs font-medium transition-all disabled:opacity-50 ${
                      active
                        ? 'bg-indigo-50 dark:bg-indigo-500/20 border-indigo-400 dark:border-indigo-500 text-indigo-800 dark:text-indigo-200 shadow-sm'
                        : 'bg-paper-50/70 dark:bg-slate-800/70 border-paper-200 dark:border-slate-700 text-ink-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 hover:border-paper-300 dark:hover:border-slate-600'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Terms-Specific Controls: Mode Switcher + Specific Terms Input + One-Click Scan */}
          {target === 'terms' && (
            <div className="rounded-xl border border-indigo-200/70 dark:border-indigo-500/30 bg-indigo-50/40 dark:bg-indigo-950/25 p-3.5 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="inline-flex items-center rounded-lg bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 p-0.5">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setMode('supplement')}
                    className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors ${
                      mode === 'supplement'
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-ink-600 dark:text-slate-300 hover:text-ink-900 dark:hover:text-white'
                    }`}
                  >
                    补漏模式（保留已有术语）
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setMode('revise')}
                    className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors ${
                      mode === 'revise'
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-ink-600 dark:text-slate-300 hover:text-ink-900 dark:hover:text-white'
                    }`}
                  >
                    自由纠错（增删改释义）
                  </button>
                </div>

                <button
                  type="button"
                  disabled={submitting || undoing}
                  onClick={handleOneClickScanTerms}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11.5px] font-medium shadow-sm disabled:opacity-50 transition-colors"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>一键扫描全文补漏</span>
                </button>
              </div>

              {/* Specific terms to add */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-medium text-ink-700 dark:text-slate-300 block">
                  指定遗漏的术语 / 符号名称（可选，逗号或回车分隔）
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={termDraft}
                    onChange={(e) => setTermDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
                        e.preventDefault();
                        handleAddTermDraft();
                      }
                    }}
                    disabled={submitting}
                    placeholder="例如：KV Cache, RoPE, GQA, FlashAttention"
                    className="flex-1 min-w-0 rounded-lg border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                  <button
                    type="button"
                    disabled={!termDraft.trim() || submitting}
                    onClick={handleAddTermDraft}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-indigo-300 dark:border-indigo-500/50 bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-xs font-medium disabled:opacity-40 transition-colors shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>加入</span>
                  </button>
                </div>

                {termChips.length > 0 && (
                  <div className="flex items-center flex-wrap gap-1.5 pt-1">
                    {termChips.map((chip) => (
                      <span
                        key={chip}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white dark:bg-slate-800 border border-indigo-200 dark:border-indigo-500/40 text-[11px] font-medium text-indigo-800 dark:text-indigo-200"
                      >
                        <span>{chip}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveTermChip(chip)}
                          disabled={submitting}
                          className="text-indigo-400 hover:text-rose-500 transition-colors"
                          aria-label={`移除 ${chip}`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Quick Prompt Chips */}
          <div className="space-y-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-500 dark:text-slate-400 block">
              常用纠错指令快捷填入
            </span>
            <div className="flex items-center flex-wrap gap-1.5">
              {activeQuickPrompts.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  disabled={submitting || undoing}
                  onClick={() =>
                    setInstruction((prev) =>
                      prev.trim() ? `${prev.trim()}；${chip}` : chip
                    )
                  }
                  className="px-2.5 py-1 rounded-full border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800/80 hover:border-indigo-300 dark:hover:border-indigo-500/60 hover:bg-indigo-50/70 dark:hover:bg-indigo-500/15 text-[11px] text-ink-700 dark:text-slate-300 hover:text-indigo-800 dark:hover:text-indigo-200 transition-colors disabled:opacity-45"
                >
                  + {chip}
                </button>
              ))}
            </div>
          </div>

          {/* Feedback / Instruction Textarea */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="revision-instruction-input"
                className="text-[11px] font-semibold uppercase tracking-wider text-ink-500 dark:text-slate-400"
              >
                {target === 'terms' && mode === 'supplement'
                  ? '补充说明（可选）'
                  : '指出错误或修正要求'}
              </label>
              <span className="text-[10.5px] font-mono text-ink-400 dark:text-slate-500">
                {instruction.length} / 3000
              </span>
            </div>
            <textarea
              id="revision-instruction-input"
              rows={4}
              maxLength={3000}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && canSubmit) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              disabled={submitting}
              placeholder={activePlaceholder}
              className="w-full rounded-xl border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800/90 px-3.5 py-2.5 text-xs text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 leading-relaxed focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 resize-y min-h-[96px]"
            />
            <p className="text-[10.5px] text-ink-400 dark:text-slate-500">
              提示：按 <kbd className="px-1 py-0.5 rounded bg-paper-100 dark:bg-slate-800 border border-paper-200 dark:border-slate-700 font-mono text-[10px]">Ctrl + Enter</kbd> 快速提交；如对修改不满意，可随时一键撤销。
            </p>
          </div>

          {/* Running Progress Indicator */}
          {submitting && (
            <div className="rounded-xl border border-indigo-200 dark:border-indigo-500/35 bg-indigo-50/85 dark:bg-indigo-950/50 px-3.5 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0 text-xs text-indigo-900 dark:text-indigo-100">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400 shrink-0" />
                <div className="min-w-0">
                  <p className="font-semibold">
                    正在对「{TARGET_LABEL_MAP[target]}」执行 AI 局部修正...
                  </p>
                  <p className="text-[11px] text-indigo-700/85 dark:text-indigo-300/85 mt-0.5">
                    正在对照论文原文精准更新目标模块，不会重置其余面板与追问记录
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCancelRequest}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-500/20 hover:bg-rose-100 dark:hover:bg-rose-500/30 border border-rose-200 dark:border-rose-500/40 text-rose-700 dark:text-rose-200 text-[11px] font-semibold shrink-0 transition-colors"
              >
                <Square className="w-2.5 h-2.5 fill-current" />
                <span>取消</span>
              </button>
            </div>
          )}

          {/* Error Diagnostic Banner */}
          {errorDiag && (
            <ErrorDiagnosticBanner
              compact
              diagnostic={errorDiag}
              onDismiss={() => setErrorDiag(null)}
              onOpenSettings={onOpenSettings}
              onRetry={
                lastRequestRef.current
                  ? () => {
                      if (lastRequestRef.current) {
                        void executeRequest(lastRequestRef.current);
                      }
                    }
                  : undefined
              }
            />
          )}

          {/* Last Revision Change Summary Card */}
          {lastResult && !submitting && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-500/35 bg-emerald-50/80 dark:bg-emerald-950/40 px-4 py-3 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span>局部修正已完成并自动保存</span>
                </div>
                {lastResult.usage_stats && lastResult.usage_stats.total_tokens > 0 && (
                  <span className="font-mono text-[10.5px] text-emerald-700 dark:text-emerald-300 shrink-0">
                    本次消耗 {lastResult.usage_stats.total_tokens.toLocaleString()} tokens
                  </span>
                )}
              </div>

              <p className="text-xs text-emerald-950 dark:text-emerald-100 leading-relaxed break-words">
                {lastResult.change_summary || '已按要求更新选定模块内容。'}
              </p>

              <div className="flex items-center justify-between flex-wrap gap-2 pt-1">
                <div className="flex items-center flex-wrap gap-1">
                  {lastResult.revised_targets.map((rt) => (
                    <span
                      key={rt}
                      className="px-2 py-0.5 rounded-full bg-white/85 dark:bg-slate-900/70 border border-emerald-200 dark:border-emerald-500/30 text-[10.5px] font-medium text-emerald-800 dark:text-emerald-200"
                    >
                      已更新：{TARGET_LABEL_MAP[rt] ?? rt}
                    </span>
                  ))}
                </div>

                {canUndo && (
                  <button
                    type="button"
                    disabled={undoing}
                    onClick={handleUndoClick}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-300 dark:border-emerald-500/40 bg-white dark:bg-slate-900 hover:bg-emerald-100/60 dark:hover:bg-slate-800 text-emerald-800 dark:text-emerald-200 text-[11px] font-medium transition-colors disabled:opacity-50"
                  >
                    {undoing ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Undo2 className="w-3 h-3" />
                    )}
                    <span>撤销本次修正</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </form>

        {/* Footer */}
        <div className="shrink-0 px-5 py-3.5 bg-paper-50/85 dark:bg-slate-900 border-t border-paper-200 dark:border-slate-800 flex items-center justify-between gap-2 flex-wrap">
          <div>
            {canUndo && (
              <button
                type="button"
                disabled={submitting || undoing}
                onClick={handleUndoClick}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-700 dark:text-slate-200 disabled:opacity-45 transition-colors"
                title="恢复到上一次 AI 局部修正前的状态"
              >
                {undoing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Undo2 className="w-3.5 h-3.5" />
                )}
                <span>
                  撤销上次修正
                  {revisionHistoryCount > 0 ? ` (${revisionHistoryCount})` : ''}
                </span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting || undoing}
              className="px-3.5 py-1.5 rounded-xl text-xs font-medium text-ink-700 dark:text-slate-300 hover:bg-paper-200/70 dark:hover:bg-slate-800 disabled:opacity-45 transition-colors"
            >
              {lastResult ? '完成并返回' : '取消'}
            </button>
            <button
              type="button"
              onClick={() => handleSubmit()}
              disabled={!canSubmit}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>正在修正...</span>
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5" />
                  <span>{submitButtonLabel}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
