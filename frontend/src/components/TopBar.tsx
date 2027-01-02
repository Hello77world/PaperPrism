import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  Coins,
  Download,
  FileText,
  Library,
  Loader2,
  Quote,
  RefreshCw,
  ScanEye,
  Settings2,
  Sparkles,
  Square,
  Star,
  Wand2,
} from 'lucide-react';
import type {
  ActualSpentInfo,
  AnalysisStageState,
  InteractionUsageStats,
  LlmSettings,
  PaperAnalysisResult,
  PaperListItem,
  UsageStats,
} from '../types';
import { getDomainProfile } from '../lib/domainProfiles';
import {
  formatProviderModelLabel,
  formatReasoningEffortLabel,
  PROVIDER_PRESETS,
} from '../lib/settings';
import type { ThemeMode } from '../lib/theme';
import { ThemeToggle } from './ThemeToggle';

interface TopBarProps {
  paper: PaperListItem | null;
  analysis: PaperAnalysisResult | null;
  interactionUsage?: InteractionUsageStats | null;
  domain?: string | null;
  actualSpent?: ActualSpentInfo | null;
  partialMetaTitle?: string;
  stageState: AnalysisStageState;
  termCount: number;
  termDrawerOpen: boolean;
  onToggleTermDrawer: () => void;
  backgroundRunningCount?: number;
  runningTasksCount?: number;
  onGoHome: () => void;
  onOpenHistory: () => void;
  onReanalyze: () => void;
  onOpenRevision?: () => void;
  onStopAnalysis: () => void;
  onExportMarkdown: () => void;
  onCopyBibTeX?: () => Promise<boolean> | boolean | void;
  onToggleFavorite?: () => void;
  onOpenSettings: () => void;
  onOpenUsageSettings?: () => void;
  hasUpdateAvailable?: boolean;
  settings: LlmSettings;
  themeMode: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
}

export function formatElapsedTime(seconds?: number): string {
  const s = Math.max(0, Math.floor(seconds ?? 0));
  if (s >= 60) {
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return `已用 ${mins}m ${rem}s`;
  }
  return `已用 ${s}s`;
}

function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatEffortZh(val?: string | null): string {
  if (!val) return '未记录';
  return formatReasoningEffortLabel(val);
}

function formatCurrencySymbol(currency: string): string {
  const c = currency.toUpperCase();
  if (c === 'CNY' || c === 'RMB') return '¥';
  if (c === 'USD') return '$';
  if (c === 'EUR') return '€';
  return `${c} `;
}

function formatCompactUsagePill(
  stats: UsageStats | null,
  interaction?: InteractionUsageStats | null
): string {
  const combinedTotal = (stats?.total_tokens ?? 0) + (interaction?.total_tokens ?? 0);
  const isDemo = Boolean(stats && (stats.total_tokens === 0 || stats.pricing_note.includes('内置示例')));
  if (combinedTotal === 0) {
    return isDemo ? '示例' : '0';
  }
  return formatTokenCount(combinedTotal);
}

export function TopBar({
  paper,
  analysis,
  interactionUsage,
  domain,
  actualSpent,
  partialMetaTitle,
  stageState,
  termCount,
  termDrawerOpen,
  onToggleTermDrawer,
  backgroundRunningCount,
  runningTasksCount,
  onGoHome,
  onOpenHistory,
  onReanalyze,
  onOpenRevision,
  onStopAnalysis,
  onExportMarkdown,
  onCopyBibTeX,
  onToggleFavorite,
  onOpenSettings,
  onOpenUsageSettings,
  hasUpdateAvailable = false,
  settings,
  themeMode,
  onChangeTheme,
}: TopBarProps) {
  const [usageOpen, setUsageOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [bibtexCopied, setBibtexCopied] = useState(false);
  const usageRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!usageOpen && !exportMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as globalThis.Node;
      if (usageOpen && usageRef.current && !usageRef.current.contains(target)) {
        setUsageOpen(false);
      }
      if (exportMenuOpen && exportMenuRef.current && !exportMenuRef.current.contains(target)) {
        setExportMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setUsageOpen(false);
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [usageOpen, exportMenuOpen]);

  const domainProfile = getDomainProfile(domain ?? analysis?.paper_meta.domain ?? paper?.domain);
  const displayTitle =
    analysis?.paper_meta.title || partialMetaTitle || paper?.title || paper?.filename || '';

  const providerPreset = PROVIDER_PRESETS[settings.provider];
  const usageStats = analysis?.usage_stats ?? null;
  const hasInteractionUsage = Boolean(
    interactionUsage && (interactionUsage.calls > 0 || interactionUsage.total_tokens > 0)
  );
  const combinedTotalTokens =
    (usageStats?.total_tokens ?? 0) + (interactionUsage?.total_tokens ?? 0);
  const showUsagePill = Boolean((usageStats || hasInteractionUsage) && !stageState.running);

  const interactionBreakdownLabel = (() => {
    if (!interactionUsage || interactionUsage.calls <= 0) return '';
    const parts: string[] = [];
    if (interactionUsage.chat_calls > 0) parts.push(`追问 ${interactionUsage.chat_calls}`);
    if (interactionUsage.explain_calls > 0) parts.push(`划词 ${interactionUsage.explain_calls}`);
    if (interactionUsage.graph_edit_calls > 0) parts.push(`微调 ${interactionUsage.graph_edit_calls}`);
    if ((interactionUsage.revision_calls ?? 0) > 0) {
      parts.push(`纠错 ${interactionUsage.revision_calls}`);
    }
    return parts.join(' · ') || `${interactionUsage.calls} 次`;
  })();

  const isReasoningDegraded = Boolean(
    usageStats &&
      (usageStats.actual_reasoning_effort === 'fallback_default' ||
        (usageStats.requested_reasoning_effort &&
          usageStats.actual_reasoning_effort &&
          usageStats.actual_reasoning_effort !== usageStats.requested_reasoning_effort))
  );

  const badgeRunningCount =
    typeof backgroundRunningCount === 'number' && backgroundRunningCount > 0
      ? backgroundRunningCount
      : typeof runningTasksCount === 'number' && runningTasksCount > (stageState.running ? 1 : 0)
        ? runningTasksCount - (stageState.running ? 1 : 0)
        : 0;
  const totalRunningTasks =
    typeof runningTasksCount === 'number' && runningTasksCount > 0
      ? runningTasksCount
      : badgeRunningCount + (stageState.running ? 1 : 0);

  return (
    <header className="h-12 shrink-0 bg-surface-panel/95 backdrop-blur border-b border-line-subtle px-3 flex items-center justify-between gap-2.5 z-30">
      {/* Left: Core Navigation, Favorite, Title & Live Analysis Progress */}
      <div className="flex items-center gap-1.5 min-w-0 flex-1">
        <button
          type="button"
          onClick={onGoHome}
          className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium text-ink-600 hover:bg-surface-subtle hover:text-ink-900 transition-colors shrink-0 cursor-pointer"
          title="返回 PaperPrism 首页"
        >
          <img
            src="/logo.png"
            alt="PaperPrism"
            className="w-5 h-5 rounded-md object-contain shrink-0"
          />
          <span className={stageState.running ? 'hidden xl:inline' : 'hidden sm:inline'}>首页</span>
        </button>

        <button
          type="button"
          onClick={onOpenHistory}
          className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium text-ink-600 hover:bg-surface-subtle hover:text-ink-900 transition-colors shrink-0 cursor-pointer"
          title={
            badgeRunningCount > 0
              ? `切换历史论文（后台另有 ${badgeRunningCount} 篇正在解析，共 ${totalRunningTasks} 篇并行解析中）`
              : '切换历史论文'
          }
        >
          <Library className="w-3.5 h-3.5" aria-hidden="true" />
          <span className={stageState.running ? 'hidden xl:inline' : 'hidden md:inline'}>文库</span>
          {badgeRunningCount > 0 && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-accent-soft border border-accent-border text-accent-ink text-[10px] font-mono pp-tabular font-semibold leading-none shrink-0">
              <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" aria-hidden="true" />
              <span>{badgeRunningCount}</span>
            </span>
          )}
        </button>

        <div className="h-4 w-px bg-line-subtle mx-1 shrink-0" aria-hidden="true" />

        {paper && onToggleFavorite && (
          <button
            type="button"
            onClick={onToggleFavorite}
            className={`p-1.5 rounded-lg transition-colors shrink-0 cursor-pointer ${
              paper.is_favorite
                ? 'text-amber-500 hover:bg-amber-500/10'
                : 'text-ink-400 hover:text-amber-500 hover:bg-surface-subtle'
            }`}
            title={paper.is_favorite ? '取消收藏' : '收藏论文'}
            aria-label={paper.is_favorite ? '取消收藏' : '收藏论文'}
          >
            <Star className={`w-3.5 h-3.5 ${paper.is_favorite ? 'fill-current' : ''}`} aria-hidden="true" />
          </button>
        )}

        <h1
          className="text-[14.5px] font-semibold text-ink-900 truncate font-serif tracking-[-0.01em] min-w-0 shrink"
          title={displayTitle}
        >
          {displayTitle}
        </h1>

        {paper?.is_scanned && !stageState.running && (
          <span
            className="hidden lg:inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10.5px] font-medium whitespace-nowrap shrink-0 bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-200/80 dark:border-sky-500/35"
            title="该 PDF 为扫描图像版，支持视觉直读模式解析"
          >
            <ScanEye className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>扫描版</span>
          </span>
        )}

        {/* Live SSE stage + Elapsed Time + Stop Button */}
        {stageState.running && (
          <div className="flex items-center gap-1.5 min-w-0 shrink ml-1">
            <div
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-accent-soft border border-accent-border text-accent-ink text-xs min-w-0 max-w-full overflow-hidden"
              title={stageState.message || '正在流式解析...'}
              aria-live="polite"
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin text-accent shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate max-w-[180px] xl:max-w-[260px]">
                {stageState.message || '正在流式解析...'}
              </span>
              {typeof stageState.progress === 'number' && (
                <span className="font-mono pp-tabular text-[11px] font-semibold shrink-0">
                  {Math.round(stageState.progress)}%
                </span>
              )}
              <span className="hidden xl:inline font-mono pp-tabular text-[11px] opacity-80 border-l border-accent-border pl-1.5 whitespace-nowrap shrink-0">
                {formatElapsedTime(stageState.elapsedSec)}
              </span>
            </div>

            <button
              type="button"
              onClick={onStopAnalysis}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title="立即中断本次 AI 解析"
            >
              <Square className="w-3 h-3 fill-current" aria-hidden="true" />
              <span className="hidden sm:inline">停止解析</span>
            </button>
          </div>
        )}
      </div>

      {/* Right: Streamlined Paper Actions, Compact Token Pill, Single Theme Toggle & Settings */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onReanalyze}
          disabled={stageState.running || !paper}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-ink-600 hover:text-ink-900 hover:bg-surface-subtle disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
          title="使用当前模型强制重新解析"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${stageState.running ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span className={stageState.running ? 'hidden 2xl:inline' : 'hidden lg:inline'}>
            重析
          </span>
        </button>

        {onOpenRevision && analysis && !stageState.running && (
          <button
            type="button"
            onClick={onOpenRevision}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-accent-border bg-accent-soft text-accent-ink hover:bg-accent hover:text-accent-fg hover:border-accent transition-colors cursor-pointer"
            title="AI 局部纠错与术语补漏（只修正指定模块，无需整篇重跑）"
          >
            <Wand2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden lg:inline">AI 纠错</span>
          </button>
        )}

        {/* Merged Export Dropdown (Markdown + BibTeX) */}
        <div ref={exportMenuRef} className="relative">
          <button
            type="button"
            disabled={!paper}
            onClick={() => setExportMenuOpen((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer ${
              exportMenuOpen || bibtexCopied
                ? 'bg-accent-soft text-accent-ink'
                : 'text-ink-600 hover:text-ink-900 hover:bg-surface-subtle'
            }`}
            title="导出 Markdown 笔记或复制 BibTeX 引用"
            aria-expanded={exportMenuOpen}
            aria-haspopup="menu"
          >
            {bibtexCopied ? (
              <Check className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" aria-hidden="true" />
            ) : (
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span className={stageState.running ? 'hidden 2xl:inline' : 'hidden lg:inline'}>
              {bibtexCopied ? '已复制' : '导出'}
            </span>
            <ChevronDown className="w-3 h-3 opacity-65" aria-hidden="true" />
          </button>

          {exportMenuOpen && (
            <div
              role="menu"
              className="absolute right-0 top-full mt-1.5 w-48 rounded-xl bg-surface-elevated border border-line-strong shadow-popover p-1.5 z-40 space-y-0.5"
            >
              <button
                type="button"
                role="menuitem"
                disabled={!analysis}
                onClick={() => {
                  setExportMenuOpen(false);
                  onExportMarkdown();
                }}
                className="w-full text-left px-2.5 py-2 rounded-lg text-xs font-medium text-ink-800 hover:bg-surface-subtle disabled:opacity-45 disabled:cursor-not-allowed flex items-center gap-2 transition-colors cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                <span>导出 Markdown 笔记</span>
              </button>

              {onCopyBibTeX && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={!paper}
                  onClick={async () => {
                    setExportMenuOpen(false);
                    const ok = await onCopyBibTeX();
                    if (ok !== false) {
                      setBibtexCopied(true);
                      window.setTimeout(() => setBibtexCopied(false), 1800);
                    }
                  }}
                  className="w-full text-left px-2.5 py-2 rounded-lg text-xs font-medium text-ink-800 hover:bg-surface-subtle disabled:opacity-45 disabled:cursor-not-allowed flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Quote className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                  <span>复制 BibTeX 引用</span>
                </button>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onToggleTermDrawer}
          aria-pressed={termDrawerOpen}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
            termDrawerOpen
              ? 'bg-accent text-accent-fg border-accent shadow-card'
              : 'border-transparent text-ink-600 hover:text-ink-900 hover:bg-surface-subtle'
          }`}
          title="展开/折叠术语与数学符号抽屉"
        >
          <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
          <span className={stageState.running ? 'hidden xl:inline' : 'hidden md:inline'}>
            {domainProfile.glossary.topBarBtnLabel}
          </span>
          {termCount > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono pp-tabular leading-none ${
                termDrawerOpen
                  ? 'bg-white/20 text-white'
                  : 'bg-surface-subtle text-ink-600'
              }`}
            >
              {termCount}
            </span>
          )}
        </button>

        <div className="h-4 w-px bg-line-subtle mx-0.5 hidden sm:block shrink-0" aria-hidden="true" />

        {/* Minimal Compact Token Pill (Click to Expand Full Breakdown Popover) */}
        {showUsagePill && (
          <div ref={usageRef} className="relative hidden sm:flex items-center">
            <button
              type="button"
              onClick={() => setUsageOpen((v) => !v)}
              aria-expanded={usageOpen}
              className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                usageOpen
                  ? 'bg-accent-soft text-accent-ink'
                  : 'text-ink-500 hover:bg-surface-subtle hover:text-ink-900'
              }`}
              title={`当前论文累计消耗 ${combinedTotalTokens.toLocaleString()} tokens（点击展开明细）`}
            >
              <Coins className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
              <span className="font-mono pp-tabular">
                {formatCompactUsagePill(usageStats, interactionUsage)}
              </span>
              {isReasoningDegraded && (
                <AlertTriangle
                  className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0"
                  aria-label="思考强度已降级"
                />
              )}
            </button>

            {usageOpen && (
              <div className="absolute right-0 top-full mt-2 w-80 rounded-2xl bg-surface-elevated border border-line-strong shadow-popover p-4 text-xs z-40 space-y-2.5">
                <div className="flex items-center justify-between border-b border-line-subtle pb-2">
                  <span className="font-semibold text-ink-900">
                    Token 消耗与执行明细
                  </span>
                  {usageStats && (
                    <span className="font-mono pp-tabular text-[10.5px] text-ink-400">
                      解析 {usageStats.duration_sec.toFixed(1)}s
                    </span>
                  )}
                </div>

                {usageStats && (
                  <div className="space-y-1.5 text-[11.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ink-500">解析模型</span>
                      <span
                        className="font-mono text-ink-900 truncate max-w-[175px]"
                        title={usageStats.model}
                      >
                        {usageStats.model || usageStats.provider}
                      </span>
                    </div>

                    {(usageStats.requested_reasoning_effort ||
                      usageStats.actual_reasoning_effort) && (
                      <div className="rounded-xl bg-surface-subtle/75 border border-line-subtle px-2.5 py-2 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ink-500">请求思考强度</span>
                          <span className="font-medium text-ink-800">
                            {formatEffortZh(usageStats.requested_reasoning_effort)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ink-500">实际生效强度</span>
                          <span
                            className={`font-semibold ${
                              isReasoningDegraded
                                ? 'text-amber-700 dark:text-amber-300'
                                : 'text-teal-700 dark:text-teal-300'
                            }`}
                          >
                            {formatEffortZh(usageStats.actual_reasoning_effort)}
                          </span>
                        </div>
                        {usageStats.reasoning_fallback_reason && (
                          <p className="text-[11px] leading-relaxed pt-1 border-t border-line-subtle text-amber-800 dark:text-amber-200">
                            {usageStats.reasoning_fallback_reason}
                          </p>
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-between">
                      <span className="text-ink-500">解析输入 Token</span>
                      <span className="font-mono pp-tabular text-ink-800">
                        {usageStats.prompt_tokens.toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-ink-500">解析输出 Token</span>
                      <span className="font-mono pp-tabular text-ink-800">
                        {usageStats.completion_tokens.toLocaleString()}
                      </span>
                    </div>
                    {usageStats.reasoning_tokens > 0 && (
                      <div className="flex items-center justify-between">
                        <span className="text-ink-500">深度思考 Token</span>
                        <span className="font-mono pp-tabular text-accent-ink">
                          {usageStats.reasoning_tokens.toLocaleString()}
                        </span>
                      </div>
                    )}
                    {usageStats.cached_tokens > 0 && (
                      <div className="flex items-center justify-between">
                        <span className="text-ink-500">缓存命中 Token</span>
                        <span className="font-mono pp-tabular text-teal-700 dark:text-teal-300">
                          {usageStats.cached_tokens.toLocaleString()}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {hasInteractionUsage && interactionUsage && (
                  <div className="rounded-xl bg-accent-soft/75 border border-accent-border px-2.5 py-2 space-y-1 text-[11.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-accent-ink">
                        追问 / 划词 / 纠错消耗
                      </span>
                      <span className="text-[10.5px] text-accent-ink/85">
                        {interactionBreakdownLabel}
                      </span>
                    </div>
                    {interactionUsage.last_model && (
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-ink-500">最近模型</span>
                        <span
                          className="font-mono text-ink-800 truncate max-w-[160px]"
                          title={interactionUsage.last_model}
                        >
                          {interactionUsage.last_model}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between">
                      <span className="text-ink-500">交互输入 Token</span>
                      <span className="font-mono pp-tabular text-ink-800">
                        {interactionUsage.prompt_tokens.toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-ink-500">交互输出 Token</span>
                      <span className="font-mono pp-tabular text-ink-800">
                        {interactionUsage.completion_tokens.toLocaleString()}
                      </span>
                    </div>
                    {interactionUsage.reasoning_tokens > 0 && (
                      <div className="flex items-center justify-between">
                        <span className="text-ink-500">交互思考 Token</span>
                        <span className="font-mono pp-tabular text-accent-ink">
                          {interactionUsage.reasoning_tokens.toLocaleString()}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between pt-1 border-t border-accent-border/70 font-medium">
                      <span className="text-accent-ink">交互小计</span>
                      <span className="font-mono pp-tabular text-accent-ink">
                        {interactionUsage.total_tokens.toLocaleString()}
                      </span>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between pt-1.5 border-t border-line-subtle font-semibold text-[12px]">
                  <span className="text-ink-800">当前论文累计总计 Token</span>
                  <span className="font-mono pp-tabular text-ink-900">
                    {combinedTotalTokens.toLocaleString()}
                  </span>
                </div>

                {actualSpent && paper && actualSpent.paperId === paper.id && (
                  <div className="rounded-xl bg-teal-50/85 dark:bg-teal-500/15 border border-teal-200/80 dark:border-teal-500/30 px-2.5 py-2 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-teal-900 dark:text-teal-200 font-medium">
                        本次余额实扣
                      </span>
                      <span className="font-mono pp-tabular font-semibold text-teal-950 dark:text-teal-100">
                        {formatCurrencySymbol(actualSpent.currency)}
                        {actualSpent.amount < 0.01
                          ? actualSpent.amount.toFixed(4)
                          : actualSpent.amount.toFixed(2)}{' '}
                        {actualSpent.currency}
                      </span>
                    </div>
                    <p className="text-[10px] text-teal-700/85 dark:text-teal-300/80">
                      按解析前后接口实时余额差值精确计算
                    </p>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <p className="text-[10.5px] text-ink-400 leading-relaxed flex-1">
                    {hasInteractionUsage
                      ? '已自动累计解析、追问、划词与纠错消耗。'
                      : usageStats?.pricing_note || '仅展示接口返回的精确 Token 统计。'}
                  </p>
                  {onOpenUsageSettings && (
                    <button
                      type="button"
                      onClick={() => {
                        setUsageOpen(false);
                        onOpenUsageSettings();
                      }}
                      className="text-[10.5px] font-medium text-accent-ink hover:underline shrink-0 cursor-pointer"
                    >
                      设置中心 →
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Single-Button Theme Cycle */}
        <ThemeToggle variant="cycle" mode={themeMode} onChange={onChangeTheme} />

        {/* Settings Center Button */}
        <button
          type="button"
          onClick={onOpenSettings}
          className="relative inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-line-subtle bg-surface-subtle/50 text-ink-700 hover:bg-surface-subtle hover:border-line-strong hover:text-ink-900 transition-colors cursor-pointer"
          title={`设置中心（${providerPreset.name}${
            settings.model ? ` · ${settings.model}` : ''
          }${
            settings.provider === 'openai_compatible' && settings.baseUrl
              ? ` · ${settings.baseUrl}`
              : ''
          }）`}
        >
          {settings.provider === 'gemini' ? (
            <Sparkles className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
          ) : (
            <Settings2 className="w-3.5 h-3.5 text-ink-500 shrink-0" aria-hidden="true" />
          )}
          <span className="hidden 2xl:inline max-w-[160px] truncate">
            {formatProviderModelLabel(settings)}
          </span>
          <span className="2xl:hidden">设置</span>
          {hasUpdateAvailable && (
            <span
              className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-accent ring-2 ring-surface-panel"
              aria-label="发现新版本"
            />
          )}
        </button>
      </div>
    </header>
  );
}
