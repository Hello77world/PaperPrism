import { Layers, Loader2, Play, RefreshCw, Settings2, Square } from 'lucide-react';
import type { DomainUiProfile } from '../../lib/domainProfiles';

interface GraphEmptyStateProps {
  domainProfile: DomainUiProfile;
  isStreaming: boolean;
  elapsedText?: string;
  stageMessage?: string;
  stoppedManually: boolean;
  canResumePartial: boolean;
  onResumeAnalysis?: () => void;
  onRestartAnalysis?: () => void;
  onOpenSettings?: () => void;
}

export function GraphEmptyState({
  domainProfile,
  isStreaming,
  elapsedText,
  stageMessage,
  stoppedManually,
  canResumePartial,
  onResumeAnalysis,
  onRestartAnalysis,
  onOpenSettings,
}: GraphEmptyStateProps) {
  return (
    <div className="h-full flex flex-col items-center justify-center bg-paper-50/70 dark:bg-slate-950 text-center px-6">
      {isStreaming ? (
        <div className="space-y-3 max-w-md rounded-2xl border border-paper-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 px-6 py-5 shadow-sm">
          <Loader2 className="w-6 h-6 animate-spin text-indigo-600 dark:text-indigo-400 mx-auto" />
          <p className="text-sm font-semibold text-ink-900 dark:text-slate-100 leading-snug">
            {stageMessage || domainProfile.graph.loadingHeadline}
          </p>
          <p className="text-xs text-ink-500 dark:text-slate-400 leading-relaxed">
            {domainProfile.graph.loadingSubtext}
          </p>
          {elapsedText && (
            <p className="text-xs font-mono text-indigo-600 dark:text-indigo-300 font-medium">
              {elapsedText}
            </p>
          )}
        </div>
      ) : stoppedManually ? (
        <div className="space-y-3 max-w-md rounded-2xl border border-amber-200/80 dark:border-amber-500/30 bg-white/90 dark:bg-slate-900/90 px-6 py-5 shadow-sm">
          <div className="mx-auto w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400">
            <Square className="w-4 h-4 fill-current" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold text-ink-900 dark:text-slate-100">
              解析已手动停止（未完成）
            </p>
            <p className="text-xs text-ink-500 dark:text-slate-400 leading-relaxed">
              {canResumePartial
                ? '已保留同一模型生成的 Stage 1 速览与术语断点，你可以直接续跑剩余架构图与创新点解析，或切换模型重新解析。'
                : '本次解析已在完成前中断。你可以先阅读左侧原文，或随时重新启动解析 / 切换更快的模型。'}
            </p>
          </div>
          <div className="flex items-center justify-center flex-wrap gap-2 pt-1">
            {canResumePartial && onResumeAnalysis && (
              <button
                type="button"
                onClick={onResumeAnalysis}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>继续完成解析</span>
              </button>
            )}
            {onRestartAnalysis && (
              <button
                type="button"
                onClick={onRestartAnalysis}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors ${
                  canResumePartial
                    ? 'border border-paper-300 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-800 dark:text-slate-200'
                    : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm'
                }`}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>完全重新解析</span>
              </button>
            )}
            {onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-700 dark:text-slate-300 text-xs font-medium transition-colors"
              >
                <Settings2 className="w-3.5 h-3.5" />
                <span>切换模型设置</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3 max-w-sm">
          <Layers className="w-7 h-7 text-ink-400 dark:text-slate-500 mx-auto" />
          <div className="space-y-1">
            <p className="text-sm font-medium text-ink-700 dark:text-slate-300">
              {domainProfile.graph.emptyTitle}
            </p>
            <p className="text-xs text-ink-400 dark:text-slate-500">
              {canResumePartial
                ? `该论文已保存 Stage 1 断点，可一键续跑生成完整${domainProfile.graph.sectionTitle}与证据链。`
                : '你可以先浏览左侧 PDF 原文，或随时点击下方按钮开始 AI 结构化解析。'}
            </p>
          </div>
          {(onResumeAnalysis || onRestartAnalysis) && (
            <div className="flex items-center justify-center flex-wrap gap-2 pt-1">
              {canResumePartial && onResumeAnalysis && (
                <button
                  type="button"
                  onClick={onResumeAnalysis}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>继续完成解析</span>
                </button>
              )}
              {onRestartAnalysis && (
                <button
                  type="button"
                  onClick={onRestartAnalysis}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-800 dark:text-slate-200 text-xs font-medium transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{canResumePartial ? '完全重新解析' : '开始 AI 解析'}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
