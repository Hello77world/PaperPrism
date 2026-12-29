import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  BookOpenCheck,
  Check,
  ChevronDown,
  Coins,
  Download,
  Home,
  Library,
  Loader2,
  Quote,
  RefreshCw,
  ScanEye,
  Settings2,
  Sparkles,
  Square,
  Star,
  Undo2,
  Wand2,
} from 'lucide-react';
import type {
  ActualSpentInfo,
  AnalysisStageState,
  DomainPreset,
  InteractionUsageStats,
  LlmSettings,
  PaperAnalysisResult,
  PaperListItem,
  UsageStats,
} from '../types';
import {
  DOMAIN_PRESET_OPTIONS,
  getDomainProfile,
  PAPER_TYPE_LABELS,
} from '../lib/domainProfiles';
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
  domainPreset: DomainPreset;
  onChangeDomainPreset: (preset: DomainPreset) => void;
  actualSpent?: ActualSpentInfo | null;
  partialMetaTitle?: string;
  partialPaperType?: string;
  stageState: AnalysisStageState;
  termCount: number;
  termDrawerOpen: boolean;
  onToggleTermDrawer: () => void;
  backgroundRunningCount?: number;
  runningTasksCount?: number;
  onGoHome: () => void;
  onOpenHistory: () => void;
  onReanalyze: () => void;
  isSurveyMode?: boolean;
  togglingSurveyMode?: boolean;
  onToggleSurveyMode?: () => void;
  onOpenRevision?: () => void;
  canUndoRevision?: boolean;
  revisionHistoryCount?: number;
  undoingRevision?: boolean;
  onUndoRevision?: () => void;
  onStopAnalysis: () => void;
  onExportMarkdown: () => void;
  onCopyBibTeX?: () => Promise<boolean> | boolean | void;
  onToggleFavorite?: () => void;
  onOpenSettings: () => void;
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

function formatUsageShort(
  stats: UsageStats | null,
  interaction?: InteractionUsageStats | null
): string {
  const analysisTotal = stats?.total_tokens ?? 0;
  const interactionTotal = interaction?.total_tokens ?? 0;
  const combinedTotal = analysisTotal + interactionTotal;
  const isDemo = Boolean(stats && (stats.total_tokens === 0 || stats.pricing_note.includes('内置示例')));

  if (combinedTotal === 0) {
    return isDemo ? '示例数据 · 0 消耗' : '0 tokens';
  }
  if (analysisTotal === 0 && interactionTotal > 0) {
    return `问答 ${formatTokenCount(interactionTotal)} tokens`;
  }
  if (analysisTotal > 0 && interactionTotal > 0) {
    return `累计 ${formatTokenCount(combinedTotal)} tokens`;
  }
  const tokStr = `${formatTokenCount(analysisTotal)} tokens`;
  if (stats && stats.duration_sec > 0) {
    const secs = Math.max(1, Math.round(stats.duration_sec));
    const durStr =
      secs >= 60 ? `${Math.floor(secs / 60)}m${secs % 60}s` : `${secs}s`;
    return `${tokStr} · ${durStr}`;
  }
  return tokStr;
}

export function TopBar({
  paper,
  analysis,
  interactionUsage,
  domain,
  domainPreset,
  onChangeDomainPreset,
  actualSpent,
  partialMetaTitle,
  partialPaperType,
  stageState,
  termCount,
  termDrawerOpen,
  onToggleTermDrawer,
  backgroundRunningCount,
  runningTasksCount,
  onGoHome,
  onOpenHistory,
  onReanalyze,
  isSurveyMode = false,
  togglingSurveyMode = false,
  onToggleSurveyMode,
  onOpenRevision,
  canUndoRevision = false,
  revisionHistoryCount = 0,
  undoingRevision = false,
  onUndoRevision,
  onStopAnalysis,
  onExportMarkdown,
  onCopyBibTeX,
  onToggleFavorite,
  onOpenSettings,
  settings,
  themeMode,
  onChangeTheme,
}: TopBarProps) {
  const [usageOpen, setUsageOpen] = useState(false);
  const [domainMenuOpen, setDomainMenuOpen] = useState(false);
  const [bibtexCopied, setBibtexCopied] = useState(false);
  const usageRef = useRef<HTMLDivElement | null>(null);
  const domainMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!usageOpen && !domainMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as globalThis.Node;
      if (usageOpen && usageRef.current && !usageRef.current.contains(target)) {
        setUsageOpen(false);
      }
      if (domainMenuOpen && domainMenuRef.current && !domainMenuRef.current.contains(target)) {
        setDomainMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [usageOpen, domainMenuOpen]);

  const domainProfile = getDomainProfile(domain ?? analysis?.paper_meta.domain ?? paper?.domain);
  const displayTitle =
    analysis?.paper_meta.title || partialMetaTitle || paper?.title || paper?.filename || '';
  const paperType = analysis?.paper_meta.paper_type || partialPaperType || paper?.paper_type || undefined;
  const typeBadge = paperType
    ? PAPER_TYPE_LABELS[paperType] || {
        label: paperType,
        cls: 'bg-paper-100 dark:bg-slate-800 text-ink-700 dark:text-slate-300 border-paper-200 dark:border-slate-700',
      }
    : null;

  const providerPreset = PROVIDER_PRESETS[settings.provider];
  const usageStats = analysis?.usage_stats ?? null;
  const hasInteractionUsage = Boolean(interactionUsage && (interactionUsage.calls > 0 || interactionUsage.total_tokens > 0));
  const combinedTotalTokens = (usageStats?.total_tokens ?? 0) + (interactionUsage?.total_tokens ?? 0);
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
    <header className="h-[52px] shrink-0 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-paper-200 dark:border-slate-800 px-3.5 flex items-center justify-between gap-2.5 z-30">
      {/* Left: Navigation, Title, Domain Tag & Live Thinking Pill (direct flex siblings so tags never overlap) */}
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <button
          type="button"
          onClick={onGoHome}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800 hover:text-ink-900 dark:hover:text-white transition-colors shrink-0"
          title="返回聚合首页"
        >
          <Home className="w-3.5 h-3.5" />
          <span className={stageState.running ? 'hidden xl:inline' : 'hidden sm:inline'}>首页</span>
        </button>

        <button
          type="button"
          onClick={onOpenHistory}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800 hover:text-ink-900 dark:hover:text-white transition-colors shrink-0"
          title={
            badgeRunningCount > 0
              ? `切换历史论文（后台另有 ${badgeRunningCount} 篇正在解析，共 ${totalRunningTasks} 篇并行解析中）`
              : '切换历史论文'
          }
        >
          <Library className="w-3.5 h-3.5" />
          <span className={stageState.running ? 'hidden xl:inline' : 'hidden md:inline'}>历史</span>
          {badgeRunningCount > 0 && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-500/25 text-indigo-700 dark:text-indigo-200 text-[10px] font-mono font-semibold leading-none shrink-0">
              <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
              <span>{badgeRunningCount}</span>
            </span>
          )}
        </button>

        <div className="h-4 w-px bg-paper-200 dark:bg-slate-700 mx-0.5 shrink-0" />

        {paper && onToggleFavorite && (
          <button
            type="button"
            onClick={onToggleFavorite}
            className={`p-1 rounded-lg transition-colors shrink-0 ${
              paper.is_favorite
                ? 'text-amber-500 hover:bg-amber-50 dark:hover:bg-amber-500/15'
                : 'text-ink-400 dark:text-slate-500 hover:text-amber-500 hover:bg-paper-100 dark:hover:bg-slate-800'
            }`}
            title={paper.is_favorite ? '取消收藏' : '收藏论文'}
            aria-label={paper.is_favorite ? '取消收藏' : '收藏论文'}
          >
            <Star className={`w-3.5 h-3.5 ${paper.is_favorite ? 'fill-current' : ''}`} />
          </button>
        )}

        <h1
          className="text-sm font-semibold text-ink-900 dark:text-slate-100 truncate font-serif tracking-tight min-w-0 shrink"
          title={displayTitle}
        >
          {displayTitle}
        </h1>

        {paper?.is_scanned && !stageState.running && (
          <span
            className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10.5px] font-medium whitespace-nowrap shrink-0 bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-200/80 dark:border-sky-500/35"
            title="该 PDF 为扫描图像版，支持视觉直读模式解析"
          >
            <ScanEye className="w-3 h-3 shrink-0" />
            <span>扫描版 PDF（视觉直读）</span>
          </span>
        )}

        {/* Domain Badge + Re-analyze Preset Switcher */}
        <div ref={domainMenuRef} className="relative shrink-0 hidden lg:block">
          <button
            type="button"
            onClick={() => setDomainMenuOpen((v) => !v)}
            disabled={stageState.running}
            title={`当前学科：${domainProfile.label}（点击切换重解析学科预设）`}
            className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-full border transition-colors whitespace-nowrap disabled:opacity-60 ${domainProfile.badgeCls}`}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ backgroundColor: domainProfile.dotColor }}
            />
            <span>{domainProfile.shortLabel}</span>
            <ChevronDown className="w-3 h-3 opacity-70" />
          </button>

          {domainMenuOpen && (
            <div className="absolute left-0 top-full mt-2 w-64 rounded-xl bg-white dark:bg-slate-900 border border-paper-300 dark:border-slate-700 shadow-xl p-2 z-40 space-y-1">
              <div className="px-2 py-1 text-[10.5px] font-semibold text-ink-500 dark:text-slate-400 flex items-center justify-between">
                <span>切换重解析学科预设</span>
                <span className="font-mono text-[10px] text-ink-400 dark:text-slate-500">
                  {domainPreset}
                </span>
              </div>
              <div className="space-y-0.5">
                {DOMAIN_PRESET_OPTIONS.map((opt) => {
                  const selected = domainPreset === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        onChangeDomainPreset(opt.id);
                      }}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors ${
                        selected
                          ? 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-800 dark:text-indigo-200 font-semibold'
                          : 'text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <span className="truncate">{opt.label}</span>
                      {selected && <Check className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />}
                    </button>
                  );
                })}
              </div>
              <div className="pt-1.5 mt-1 border-t border-paper-200 dark:border-slate-800">
                <button
                  type="button"
                  disabled={stageState.running || !paper}
                  onClick={() => {
                    setDomainMenuOpen(false);
                    onReanalyze();
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium disabled:opacity-50 transition-colors"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>以此预设重新解析</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {!stageState.running && typeBadge && (
          <span
            className={`hidden xl:inline-flex items-center px-2 py-0.5 text-[11px] font-medium rounded-full border shrink-0 whitespace-nowrap ${typeBadge.cls}`}
          >
            {typeBadge.label}
          </span>
        )}

        {/* Live SSE stage + Elapsed Time + Stop Button */}
        {stageState.running && (
          <div className="flex items-center gap-1.5 min-w-0 shrink">
            <div
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200/80 dark:border-indigo-500/30 text-indigo-800 dark:text-indigo-200 text-xs min-w-0 max-w-full overflow-hidden"
              title={stageState.message || '正在流式解析...'}
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span className="min-w-0 truncate max-w-[180px] xl:max-w-[260px]">
                {stageState.message || '正在流式解析...'}
              </span>
              {typeof stageState.progress === 'number' && (
                <span className="font-mono text-[11px] text-indigo-600 dark:text-indigo-300 font-semibold shrink-0">
                  {Math.round(stageState.progress)}%
                </span>
              )}
              <span className="hidden xl:inline font-mono text-[11px] text-indigo-700/85 dark:text-indigo-300/90 border-l border-indigo-200 dark:border-indigo-500/40 pl-1.5 whitespace-nowrap shrink-0">
                {formatElapsedTime(stageState.elapsedSec)}
              </span>
            </div>

            <button
              type="button"
              onClick={onStopAnalysis}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
              title="立即中断本次 AI 解析"
            >
              <Square className="w-3 h-3 fill-current" />
              <span className="hidden sm:inline">停止解析</span>
            </button>
          </div>
        )}
      </div>

      {/* Right: Usage Pill + Theme + Actions */}
      <div className="flex items-center gap-1.5 shrink-0">
        {showUsagePill && (
          <div ref={usageRef} className="relative hidden md:flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setUsageOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium border transition-colors whitespace-nowrap ${
                usageOpen
                  ? 'bg-indigo-50 dark:bg-indigo-500/20 border-indigo-300 dark:border-indigo-500/40 text-indigo-900 dark:text-indigo-200'
                  : 'bg-paper-50 dark:bg-slate-800 border-paper-200 dark:border-slate-700 text-ink-700 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-700'
              }`}
              title="点击查看论文解析与追问/划词累计 Token 消耗明细"
            >
              <Coins className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="font-mono">{formatUsageShort(usageStats, interactionUsage)}</span>
              {isReasoningDegraded && (
                <span className="inline-flex items-center gap-0.5 ml-1 px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/25 text-amber-900 dark:text-amber-200 text-[10px] font-sans font-semibold leading-none">
                  <AlertTriangle className="w-2.5 h-2.5" />
                  思考已降级
                </span>
              )}
            </button>

            {usageOpen && (
              <div className="absolute right-0 top-full mt-2 w-80 rounded-xl bg-white dark:bg-slate-900 border border-paper-300 dark:border-slate-700 shadow-xl p-3.5 text-xs z-40 space-y-2.5">
                <div className="flex items-center justify-between border-b border-paper-100 dark:border-slate-800 pb-2">
                  <span className="font-semibold text-ink-900 dark:text-slate-100">
                    Token 消耗与执行明细
                  </span>
                  {usageStats && (
                    <span className="font-mono text-[10.5px] text-ink-400 dark:text-slate-400">
                      解析 {usageStats.duration_sec.toFixed(1)}s
                    </span>
                  )}
                </div>

                {usageStats && (
                  <div className="space-y-1.5 text-[11.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ink-500 dark:text-slate-400">解析模型</span>
                      <span
                        className="font-mono text-ink-900 dark:text-slate-100 truncate max-w-[175px]"
                        title={usageStats.model}
                      >
                        {usageStats.model || usageStats.provider}
                      </span>
                    </div>

                    {/* Requested vs Actual Reasoning Effort */}
                    {(usageStats.requested_reasoning_effort || usageStats.actual_reasoning_effort) && (
                      <div className="rounded-lg bg-paper-50 dark:bg-slate-800/80 border border-paper-200/80 dark:border-slate-700/80 px-2.5 py-2 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ink-500 dark:text-slate-400">请求思考强度</span>
                          <span className="font-medium text-ink-800 dark:text-slate-200">
                            {formatEffortZh(usageStats.requested_reasoning_effort)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ink-500 dark:text-slate-400">实际生效强度</span>
                          <span
                            className={`font-semibold ${
                              isReasoningDegraded
                                ? 'text-amber-700 dark:text-amber-300'
                                : 'text-emerald-700 dark:text-emerald-300'
                            }`}
                          >
                            {formatEffortZh(usageStats.actual_reasoning_effort)}
                          </span>
                        </div>
                        {usageStats.reasoning_fallback_reason && (
                          <p className="text-[11px] leading-relaxed pt-1 border-t border-paper-200/70 dark:border-slate-700 text-amber-800 dark:text-amber-200">
                            {usageStats.reasoning_fallback_reason}
                          </p>
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-between">
                      <span className="text-ink-500 dark:text-slate-400">解析输入 Token</span>
                      <span className="font-mono text-ink-800 dark:text-slate-200">
                        {usageStats.prompt_tokens.toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-ink-500 dark:text-slate-400">解析输出 Token</span>
                      <span className="font-mono text-ink-800 dark:text-slate-200">
                        {usageStats.completion_tokens.toLocaleString()}
                      </span>
                    </div>
                    {usageStats.reasoning_tokens > 0 && (
                      <div className="flex items-center justify-between">
                        <span className="text-ink-500 dark:text-slate-400">深度思考 Token</span>
                        <span className="font-mono text-indigo-700 dark:text-indigo-300">
                          {usageStats.reasoning_tokens.toLocaleString()}
                        </span>
                      </div>
                    )}
                    {usageStats.cached_tokens > 0 && (
                      <div className="flex items-center justify-between">
                        <span className="text-ink-500 dark:text-slate-400">缓存命中 Token</span>
                        <span className="font-mono text-emerald-700 dark:text-emerald-300">
                          {usageStats.cached_tokens.toLocaleString()}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {hasInteractionUsage && interactionUsage && (
                  <div className="rounded-lg bg-indigo-50/60 dark:bg-indigo-500/10 border border-indigo-200/70 dark:border-indigo-500/25 px-2.5 py-2 space-y-1 text-[11.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-indigo-900 dark:text-indigo-200">
                        追问 / 划词 / 纠错消耗
                      </span>
                      <span className="text-[10.5px] text-indigo-700 dark:text-indigo-300">
                        {interactionBreakdownLabel}
                      </span>
                    </div>
                    {interactionUsage.last_model && (
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-ink-500 dark:text-slate-400">最近模型</span>
                        <span
                          className="font-mono text-ink-800 dark:text-slate-200 truncate max-w-[160px]"
                          title={interactionUsage.last_model}
                        >
                          {interactionUsage.last_model}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between">
                      <span className="text-ink-500 dark:text-slate-400">交互输入 Token</span>
                      <span className="font-mono text-ink-800 dark:text-slate-200">
                        {interactionUsage.prompt_tokens.toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-ink-500 dark:text-slate-400">交互输出 Token</span>
                      <span className="font-mono text-ink-800 dark:text-slate-200">
                        {interactionUsage.completion_tokens.toLocaleString()}
                      </span>
                    </div>
                    {interactionUsage.reasoning_tokens > 0 && (
                      <div className="flex items-center justify-between">
                        <span className="text-ink-500 dark:text-slate-400">交互思考 Token</span>
                        <span className="font-mono text-indigo-700 dark:text-indigo-300">
                          {interactionUsage.reasoning_tokens.toLocaleString()}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between pt-1 border-t border-indigo-200/60 dark:border-indigo-500/25 font-medium">
                      <span className="text-indigo-900 dark:text-indigo-200">交互小计</span>
                      <span className="font-mono text-indigo-900 dark:text-indigo-100">
                        {interactionUsage.total_tokens.toLocaleString()}
                      </span>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between pt-1.5 border-t border-paper-200 dark:border-slate-800 font-semibold text-[12px]">
                  <span className="text-ink-800 dark:text-slate-100">当前论文累计总计 Token</span>
                  <span className="font-mono text-ink-900 dark:text-white">
                    {combinedTotalTokens.toLocaleString()}
                  </span>
                </div>

                {actualSpent && paper && actualSpent.paperId === paper.id && (
                  <div className="rounded-lg bg-emerald-50/85 dark:bg-emerald-500/15 border border-emerald-200/80 dark:border-emerald-500/30 px-2.5 py-2 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-emerald-900 dark:text-emerald-200 font-medium">
                        本次余额实扣
                      </span>
                      <span className="font-mono font-semibold text-emerald-950 dark:text-emerald-100">
                        {formatCurrencySymbol(actualSpent.currency)}
                        {actualSpent.amount < 0.01
                          ? actualSpent.amount.toFixed(4)
                          : actualSpent.amount.toFixed(2)}{' '}
                        {actualSpent.currency}
                      </span>
                    </div>
                    <p className="text-[10px] text-emerald-700/85 dark:text-emerald-300/80">
                      按解析前后接口实时余额差值精确计算
                    </p>
                  </div>
                )}

                <p className="text-[10.5px] text-ink-400 dark:text-slate-400 leading-relaxed">
                  {hasInteractionUsage
                    ? '已自动累计该论文的解析、追问、划词解释/翻译与 AI 局部纠错 API 真实 Token 消耗。'
                    : usageStats?.pricing_note || '仅展示接口返回的精确 Token 统计（费用请以服务商账单为准）。'}
                </p>
              </div>
            )}
          </div>
        )}

        {onToggleSurveyMode && paper && (
          <button
            type="button"
            role="switch"
            aria-checked={isSurveyMode}
            disabled={stageState.running || togglingSurveyMode}
            onClick={onToggleSurveyMode}
            className={`inline-flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed ${
              isSurveyMode
                ? 'border-teal-300 dark:border-teal-500/50 bg-teal-50/90 dark:bg-teal-500/20 text-teal-800 dark:text-teal-200 hover:bg-teal-100/80 dark:hover:bg-teal-500/30'
                : 'border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 text-ink-600 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-700'
            }`}
            title={
              isSurveyMode
                ? '综述模式已开启（点击切回常规论文模式；重新解析时也将沿用综述全章分层解析）'
                : '点击开启综述模式（即时切换综述精读与方法族对比表视图；重新解析时将按综述全章分层解析）'
            }
          >
            {togglingSurveyMode ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-teal-600 dark:text-teal-400" />
            ) : (
              <BookOpenCheck
                className={`w-3.5 h-3.5 shrink-0 ${
                  isSurveyMode
                    ? 'text-teal-600 dark:text-teal-400'
                    : 'text-ink-400 dark:text-slate-400'
                }`}
              />
            )}
            <span className={stageState.running ? 'hidden 2xl:inline' : 'hidden lg:inline'}>
              综述模式
            </span>
            <span
              className={`relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full transition-colors ${
                isSurveyMode
                  ? 'bg-teal-600 dark:bg-teal-400'
                  : 'bg-paper-300 dark:bg-slate-600'
              }`}
            >
              <span
                className={`inline-block h-2.5 w-2.5 rounded-full bg-white shadow-sm transition-transform ${
                  isSurveyMode ? 'translate-x-3' : 'translate-x-0.5'
                }`}
              />
            </span>
          </button>
        )}

        {onOpenRevision && analysis && !stageState.running && (
          <button
            type="button"
            onClick={onOpenRevision}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-indigo-200/90 dark:border-indigo-500/40 bg-indigo-50/80 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 transition-colors"
            title="AI 局部纠错与术语补漏（只修正指定模块，无需整篇重跑）"
          >
            <Wand2 className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden lg:inline">AI 纠错</span>
          </button>
        )}

        {canUndoRevision && onUndoRevision && !stageState.running && (
          <button
            type="button"
            disabled={undoingRevision}
            onClick={onUndoRevision}
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium border border-amber-200/90 dark:border-amber-500/40 bg-amber-50/80 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-500/25 disabled:opacity-50 transition-colors"
            title={`撤销上一次 AI 局部修正（可撤销 ${revisionHistoryCount} 步）`}
          >
            {undoingRevision ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <Undo2 className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="hidden xl:inline">撤销修正</span>
          </button>
        )}

        <button
          type="button"
          onClick={onReanalyze}
          disabled={stageState.running || !paper}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 text-ink-700 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          title="使用当前模型强制重新解析"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${stageState.running ? 'animate-spin' : ''}`} />
          <span className={stageState.running ? 'hidden 2xl:inline' : 'hidden lg:inline'}>
            重新解析
          </span>
        </button>

        {onCopyBibTeX && (
          <button
            type="button"
            disabled={!paper}
            onClick={async () => {
              const ok = await onCopyBibTeX();
              if (ok !== false) {
                setBibtexCopied(true);
                window.setTimeout(() => setBibtexCopied(false), 1800);
              }
            }}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border disabled:opacity-45 disabled:cursor-not-allowed transition-colors ${
              bibtexCopied
                ? 'border-emerald-300 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 text-ink-700 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-700'
            }`}
            title="一键复制 BibTeX 引用格式（适配 Zotero / Obsidian / Overleaf）"
          >
            {bibtexCopied ? (
              <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Quote className="w-3.5 h-3.5" />
            )}
            <span className="hidden xl:inline">{bibtexCopied ? '已复制' : '复制 BibTeX'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={onExportMarkdown}
          disabled={!analysis}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 text-ink-700 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-700 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
          title="导出 Obsidian / Notion 友好 Markdown 笔记（含 YAML Frontmatter 与 BibTeX）"
        >
          <Download className="w-3.5 h-3.5" />
          <span className={stageState.running ? 'hidden 2xl:inline' : 'hidden lg:inline'}>
            导出 MD
          </span>
        </button>

        <button
          type="button"
          onClick={onToggleTermDrawer}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
            termDrawerOpen
              ? 'bg-ink-900 dark:bg-indigo-600 text-white border-ink-900 dark:border-indigo-500'
              : 'bg-paper-50 dark:bg-slate-800 text-ink-700 dark:text-slate-200 border-paper-200 dark:border-slate-700 hover:bg-paper-100 dark:hover:bg-slate-700'
          }`}
          title="展开/折叠术语与数学符号抽屉"
        >
          <BookOpen className="w-3.5 h-3.5" />
          <span className={stageState.running ? 'hidden xl:inline' : 'hidden md:inline'}>
            {domainProfile.glossary.topBarBtnLabel}
          </span>
          {termCount > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono leading-none ${
                termDrawerOpen
                  ? 'bg-white/20 text-white'
                  : 'bg-paper-200 dark:bg-slate-700 text-ink-700 dark:text-slate-200'
              }`}
            >
              {termCount}
            </span>
          )}
        </button>

        <ThemeToggle mode={themeMode} onChange={onChangeTheme} />

        <button
          type="button"
          onClick={onOpenSettings}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-ink-700 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-700 transition-colors"
          title={`模型与 API Key 设置（${providerPreset.name}${
            settings.model ? ` · ${settings.model}` : ''
          }${
            settings.provider === 'openai_compatible' && settings.baseUrl
              ? ` · ${settings.baseUrl}`
              : ''
          }）`}
        >
          {settings.provider === 'gemini' ? (
            <Sparkles className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
          ) : (
            <Settings2 className="w-3.5 h-3.5 text-ink-500 dark:text-slate-400 shrink-0" />
          )}
          <span className="hidden xl:inline max-w-[200px] truncate">
            {formatProviderModelLabel(settings)}
          </span>
          <span className="xl:hidden">设置</span>
        </button>
      </div>
    </header>
  );
}
