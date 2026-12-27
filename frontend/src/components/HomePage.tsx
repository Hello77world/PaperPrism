import { useRef, useState } from 'react';
import {
  ArrowRight,
  BookMarked,
  Clock,
  FileUp,
  GitBranch,
  Info,
  KeyRound,
  Link2,
  Loader2,
  ScanEye,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { ErrorDiagnostic, HealthResponse, LlmSettings, PaperListItem } from '../types';
import { formatProviderModelLabel, PROVIDER_PRESETS } from '../lib/settings';
import type { ThemeMode } from '../lib/theme';
import { HomeParticlesCanvas } from './HomeParticlesCanvas';
import { ErrorDiagnosticBanner } from './ErrorDiagnosticBanner';
import { ThemeToggle } from './ThemeToggle';

interface HomePageProps {
  papers: PaperListItem[];
  loadingPapers: boolean;
  busyAction: string | null;
  settings: LlmSettings;
  health: HealthResponse | null;
  errorDiagnostic: ErrorDiagnostic | null;
  noticeMessage?: string | null;
  onDismissError: () => void;
  onDismissNotice?: () => void;
  onCancelImport?: () => void;
  onRetryLastAction?: () => void;
  onUploadFile: (file: File) => void;
  onFetchArxiv: (urlOrId: string) => void;
  onOpenDemo: () => void;
  onSelectPaper: (paperId: string) => void;
  onDeletePaper: (paperId: string) => void;
  onOpenSettings: () => void;
  themeMode: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function HomePage({
  papers,
  loadingPapers,
  busyAction,
  settings,
  health,
  errorDiagnostic,
  noticeMessage,
  onDismissError,
  onDismissNotice,
  onCancelImport,
  onRetryLastAction,
  onUploadFile,
  onFetchArxiv,
  onOpenDemo,
  onSelectPaper,
  onDeletePaper,
  onOpenSettings,
  themeMode,
  onChangeTheme,
}: HomePageProps) {
  const [dragging, setDragging] = useState(false);
  const [arxivInput, setArxivInput] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const preset = PROVIDER_PRESETS[settings.provider];
  const hasEffectiveKey =
    Boolean(settings.apiKey.trim()) ||
    (settings.provider === 'gemini' && Boolean(health?.has_env_gemini)) ||
    (settings.provider === 'deepseek' && Boolean(health?.has_env_deepseek));

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (busyAction) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      onUploadFile(file);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onUploadFile(file);
    }
    e.target.value = '';
  };

  const handleArxivSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!arxivInput.trim() || busyAction) return;
    onFetchArxiv(arxivInput.trim());
  };

  return (
    <div className="relative min-h-full bg-paper-50 dark:bg-slate-950 flex flex-col">
      <HomeParticlesCanvas />

      {/* Top minimal nav */}
      <header className="w-full border-b border-paper-200/80 dark:border-slate-800/90 bg-white/80 dark:bg-slate-900/80 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-5 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-ink-900 dark:bg-indigo-600 text-paper-50 flex items-center justify-center shadow-sm">
              <GitBranch className="w-4 h-4" />
            </div>
            <div>
              <span className="font-serif font-bold text-base tracking-tight text-ink-900 dark:text-slate-100">
                PaperLens
              </span>
              <span className="ml-2 text-[11px] font-medium px-2 py-0.5 rounded-full bg-paper-100 dark:bg-slate-800 text-ink-500 dark:text-slate-400 border border-paper-200 dark:border-slate-700 hidden sm:inline">
                DL / AI 论文精读工作台
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <ThemeToggle mode={themeMode} onChange={onChangeTheme} />

            <button
              type="button"
              onClick={onOpenSettings}
              title={`${preset.name}${settings.model ? ` · ${settings.model}` : ''}${
                settings.provider === 'openai_compatible' && settings.baseUrl
                  ? ` (${settings.baseUrl})`
                  : ''
              }`}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-paper-200 dark:border-slate-700 bg-white/90 dark:bg-slate-800/90 hover:bg-paper-100 dark:hover:bg-slate-800 text-xs font-medium text-ink-700 dark:text-slate-200 transition-colors shadow-sm"
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  hasEffectiveKey ? 'bg-emerald-500' : 'bg-amber-400'
                }`}
              />
              <KeyRound className="w-3.5 h-3.5 text-ink-500 dark:text-slate-400 shrink-0" />
              <span className="max-w-[220px] truncate">{formatProviderModelLabel(settings)}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="relative z-10 flex-1 w-full max-w-4xl mx-auto px-5 py-10 space-y-7">
        {/* Hero */}
        <section className="text-center space-y-3">
          <h1 className="font-serif text-3xl sm:text-4xl font-semibold text-ink-900 dark:text-slate-100 tracking-tight">
            把深度学习论文拆成可交互架构图与证据链
          </h1>
          <p className="text-sm text-ink-500 dark:text-slate-400 max-w-2xl mx-auto leading-relaxed">
            上传本地 PDF 或输入 arXiv 编号，自动生成可逐层展开的宏观架构图、审稿级创新点消融核验、去噪术语符号表，并支持每一处结论精准回跳高亮原文。
          </p>
        </section>

        {/* Gentle Non-Error Info Notice (e.g. Manual Cancel) */}
        {noticeMessage && !errorDiagnostic && (
          <div className="rounded-xl border border-paper-300 dark:border-slate-700 bg-white/90 dark:bg-slate-900/85 backdrop-blur-md px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-ink-700 dark:text-slate-200 shadow-sm">
            <div className="flex items-center gap-2 min-w-0">
              <Info className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span>{noticeMessage}</span>
            </div>
            {onDismissNotice && (
              <button
                type="button"
                onClick={onDismissNotice}
                className="p-1 rounded-md text-ink-400 dark:text-slate-400 hover:text-ink-800 dark:hover:text-slate-100 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors shrink-0"
                aria-label="关闭提示"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {/* Structured Error Diagnostic Card */}
        {errorDiagnostic && (
          <ErrorDiagnosticBanner
            diagnostic={errorDiagnostic}
            onDismiss={onDismissError}
            onOpenSettings={onOpenSettings}
            onRetry={onRetryLastAction}
            onUploadLocal={() => fileInputRef.current?.click()}
          />
        )}

        {/* Upload + arXiv + Demo card */}
        <section className="bg-white/85 dark:bg-slate-900/80 backdrop-blur-md rounded-2xl border border-paper-200/90 dark:border-slate-800 shadow-sm p-6 space-y-5">
          {/* Drag & Drop PDF Zone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!busyAction) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => !busyAction && fileInputRef.current?.click()}
            className={`relative rounded-xl border-2 border-dashed px-6 py-10 text-center transition-all ${
              busyAction ? 'cursor-default' : 'cursor-pointer'
            } ${
              dragging
                ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-500/15 scale-[1.005]'
                : 'border-paper-300 dark:border-slate-700 bg-paper-50/75 dark:bg-slate-800/55 hover:border-indigo-400 dark:hover:border-indigo-500/70 hover:bg-white/80 dark:hover:bg-slate-800/85'
            } ${busyAction && busyAction !== 'upload' ? 'opacity-70' : ''}`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              onChange={handleFileChange}
              className="hidden"
            />
            <div className="mx-auto w-12 h-12 rounded-2xl bg-white dark:bg-slate-800 border border-paper-200 dark:border-slate-700 shadow-sm flex items-center justify-center text-indigo-600 dark:text-indigo-400 mb-3">
              {busyAction === 'upload' ? (
                <Loader2 className="w-6 h-6 animate-spin" />
              ) : (
                <FileUp className="w-6 h-6" />
              )}
            </div>
            <p className="text-sm font-semibold text-ink-900 dark:text-slate-100">
              {busyAction === 'upload'
                ? '正在上传并提取 PDF 文本块与坐标...'
                : '拖入论文 PDF 到此处，或点击选择文件'}
            </p>
            <p className="text-xs text-ink-500 dark:text-slate-400 mt-1">
              上传后自动入库并启动流式 AI 解析（按 SHA-256 去重缓存，二次打开秒加载）
            </p>
            {busyAction === 'upload' && onCancelImport && (
              <div className="mt-4">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCancelImport();
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 text-xs font-semibold transition-colors"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>取消上传</span>
                </button>
              </div>
            )}
          </div>

          {/* arXiv Fetch Bar */}
          <form onSubmit={handleArxivSubmit} className="space-y-2">
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Link2 className="w-4 h-4 text-ink-400 dark:text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={arxivInput}
                  onChange={(e) => setArxivInput(e.target.value)}
                  disabled={Boolean(busyAction)}
                  placeholder="粘贴 arXiv 链接或编号，例如 1706.03762 或 https://arxiv.org/abs/2305.18290"
                  className="w-full rounded-xl border border-paper-300 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 pl-10 pr-3.5 py-2.5 text-sm text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="submit"
                  disabled={!arxivInput.trim() || Boolean(busyAction)}
                  className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl bg-ink-900 dark:bg-indigo-600 text-white text-sm font-medium hover:bg-ink-700 dark:hover:bg-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed transition-colors shrink-0"
                >
                  {busyAction === 'arxiv' ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>抓取中...</span>
                    </>
                  ) : (
                    <>
                      <span>arXiv 一键解析</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
                {busyAction === 'arxiv' && onCancelImport && (
                  <button
                    type="button"
                    onClick={onCancelImport}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 text-sm font-semibold transition-colors shrink-0"
                    title="取消本次 arXiv 论文抓取"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                    <span>取消抓取</span>
                  </button>
                )}
              </div>
            </div>
            <div className="flex items-center flex-wrap gap-2 text-[11px] text-ink-400 dark:text-slate-500 px-1">
              <span>快速填入经典论文：</span>
              {[
                { id: '1706.03762', label: 'Transformer (1706.03762)' },
                { id: '2304.08485', label: 'LLaVA (2304.08485)' },
                { id: '2305.18290', label: 'DPO (2305.18290)' },
              ].map((sample) => (
                <button
                  key={sample.id}
                  type="button"
                  onClick={() => setArxivInput(sample.id)}
                  className="px-2 py-0.5 rounded-md bg-paper-100/90 dark:bg-slate-800 hover:bg-paper-200/80 dark:hover:bg-slate-700 text-ink-600 dark:text-slate-300 transition-colors font-mono"
                >
                  {sample.label}
                </button>
              ))}
            </div>
          </form>

          {/* Prominent Demo CTA */}
          <div className="pt-2 border-t border-paper-100 dark:border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-ink-500 dark:text-slate-400">
              <ScanEye className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span>尚未配置 API Key？立即用内置示例论文完整体验高亮回跳、架构图与证据链</span>
            </div>
            <button
              type="button"
              onClick={onOpenDemo}
              disabled={Boolean(busyAction)}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 text-white text-sm font-semibold shadow-md shadow-indigo-500/20 disabled:opacity-55 transition-all shrink-0"
            >
              {busyAction === 'demo' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>正在加载示例工作台...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>体验内置示例论文（免 API Key）</span>
                </>
              )}
            </button>
          </div>
        </section>

        {/* Local History List */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <BookMarked className="w-4 h-4 text-ink-500 dark:text-slate-400" />
              <h2 className="text-sm font-semibold text-ink-900 dark:text-slate-100">本地历史论文</h2>
              <span className="text-xs font-mono text-ink-400 dark:text-slate-500">
                ({papers.length})
              </span>
            </div>
            {!hasEffectiveKey && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="text-xs text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 font-medium underline underline-offset-2"
              >
                配置 Gemini / DeepSeek API Key →
              </button>
            )}
          </div>

          {loadingPapers ? (
            <div className="rounded-2xl border border-paper-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/75 backdrop-blur-md py-10 flex items-center justify-center gap-2 text-xs text-ink-500 dark:text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>加载历史记录...</span>
            </div>
          ) : papers.length === 0 ? (
            <div className="rounded-2xl border border-paper-200 dark:border-slate-800 bg-white/75 dark:bg-slate-900/70 backdrop-blur-md py-10 text-center text-xs text-ink-400 dark:text-slate-500">
              本地暂无已解析论文。拖入一篇 PDF 或点击上方“体验内置示例论文”即可开始。
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {papers.map((item) => (
                <div
                  key={item.id}
                  onClick={() => onSelectPaper(item.id)}
                  className="group rounded-xl border border-paper-200 dark:border-slate-800 bg-white/85 dark:bg-slate-900/80 backdrop-blur-md hover:bg-white dark:hover:bg-slate-900 hover:border-indigo-300 dark:hover:border-indigo-500/60 hover:shadow-md transition-all p-4 cursor-pointer flex flex-col justify-between gap-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-ink-900 dark:text-slate-100 group-hover:text-indigo-700 dark:group-hover:text-indigo-300 transition-colors line-clamp-2 leading-snug">
                        {item.title || item.filename}
                      </h3>
                      <p className="text-[11px] text-ink-400 dark:text-slate-500 font-mono truncate mt-1">
                        {item.filename}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeletePaper(item.id);
                      }}
                      className="p-1.5 rounded-lg text-ink-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 opacity-70 group-hover:opacity-100 transition-all shrink-0"
                      title="删除论文"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-slate-400 pt-2 border-t border-paper-100 dark:border-slate-800">
                    <div className="flex items-center gap-2">
                      <span>{item.page_count} 页</span>
                      {item.arxiv_id && (
                        <span className="font-mono px-1.5 py-0.5 rounded bg-paper-100 dark:bg-slate-800 text-ink-700 dark:text-slate-300">
                          {item.arxiv_id}
                        </span>
                      )}
                      <span
                        className={`px-2 py-0.5 rounded-full font-medium ${
                          item.status === 'analyzed' || item.status === 'done'
                            ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : item.status === 'partial' || item.has_partial
                              ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                              : 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {item.status === 'analyzed' || item.status === 'done'
                          ? '已缓存解析'
                          : item.status === 'partial' || item.has_partial
                            ? '部分解析（可续传）'
                            : '待解析'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 text-ink-400 dark:text-slate-500">
                      <Clock className="w-3 h-3" />
                      <span>{formatDate(item.updated_at || item.created_at)}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
