import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookMarked,
  Clock,
  Compass,
  FileText,
  FileUp,
  Filter,
  GitBranch,
  Info,
  KeyRound,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  Menu,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DomainId,
  DomainPreset,
  ErrorDiagnostic,
  HealthResponse,
  LlmSettings,
  PaperListItem,
} from '../types';
import {
  detectOnlineSource,
  DOMAIN_PRESET_OPTIONS,
  getDomainProfile,
  PAPER_TYPE_LABELS,
  resolveDomainId,
  resolvePaperSourceDisplay,
} from '../lib/domainProfiles';
import { formatProviderModelLabel, PROVIDER_PRESETS } from '../lib/settings';
import type { ThemeMode } from '../lib/theme';
import { ErrorDiagnosticBanner } from './ErrorDiagnosticBanner';
import { ThemeToggle } from './ThemeToggle';

interface HomePageProps {
  papers: PaperListItem[];
  loadingPapers: boolean;
  busyAction: string | null;
  settings: LlmSettings;
  health: HealthResponse | null;
  domainPreset: DomainPreset;
  onChangeDomainPreset: (preset: DomainPreset) => void;
  errorDiagnostic: ErrorDiagnostic | null;
  noticeMessage?: string | null;
  onDismissError: () => void;
  onDismissNotice?: () => void;
  onCancelImport?: () => void;
  onRetryLastAction?: () => void;
  onUploadFile: (file: File) => void;
  onImportUrl: (urlOrId: string) => void;
  onOpenDemo: () => void;
  onSelectPaper: (paperId: string) => void;
  onDeletePaper: (paperId: string) => void;
  onOpenSettings: () => void;
  themeMode: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
}

type StatusFilter = 'all' | 'analyzed' | 'partial' | 'pending';
type SortMode = 'updated' | 'created' | 'title';
type ViewMode = 'grid' | 'list';

const VIEW_MODE_STORAGE_KEY = 'paperlens_home_view_v1';

const QUICK_EXAMPLES = [
  { id: '1706.03762', label: 'Transformer · AI' },
  { id: '10.1038/s41586-021-03819-2', label: 'AlphaFold 2 · 生物' },
  { id: '10.1103/PhysRevLett.116.061102', label: 'LIGO 引力波 · 物理' },
];

function loadViewMode(): ViewMode {
  try {
    const raw = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    if (raw === 'grid' || raw === 'list') return raw;
  } catch {
    // Ignore storage errors
  }
  return 'grid';
}

function getPaperStatusBucket(item: PaperListItem): Exclude<StatusFilter, 'all'> {
  if (item.status === 'analyzed' || item.status === 'done') return 'analyzed';
  if (item.status === 'partial' || item.has_partial) return 'partial';
  return 'pending';
}

function formatCompactDate(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const now = new Date();
    const sameYear = d.getFullYear() === now.getFullYear();
    return d.toLocaleString('zh-CN', {
      ...(sameYear ? {} : { year: 'numeric' }),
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
  domainPreset,
  onChangeDomainPreset,
  errorDiagnostic,
  noticeMessage,
  onDismissError,
  onDismissNotice,
  onCancelImport,
  onRetryLastAction,
  onUploadFile,
  onImportUrl,
  onOpenDemo,
  onSelectPaper,
  onDeletePaper,
  onOpenSettings,
  themeMode,
  onChangeTheme,
}: HomePageProps) {
  const [draggingLocal, setDraggingLocal] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [domainFilter, setDomainFilter] = useState<'all' | DomainId>('all');
  const [sortMode, setSortMode] = useState<SortMode>('updated');
  const [viewMode, setViewMode] = useState<ViewMode>(() => loadViewMode());
  const [sidebarOpenMobile, setSidebarOpenMobile] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, viewMode);
    } catch {
      // Ignore storage errors
    }
  }, [viewMode]);

  // Global Ctrl+K / Cmd+K shortcut to focus library search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const preset = PROVIDER_PRESETS[settings.provider];
  const hasEffectiveKey =
    Boolean(settings.apiKey.trim()) ||
    (settings.provider === 'gemini' && Boolean(health?.has_env_gemini)) ||
    (settings.provider === 'deepseek' && Boolean(health?.has_env_deepseek));

  const detectedSource = useMemo(() => detectOnlineSource(urlInput), [urlInput]);

  // Status counts
  const statusCounts = useMemo(() => {
    let analyzed = 0;
    let partial = 0;
    let pending = 0;
    for (const p of papers) {
      const b = getPaperStatusBucket(p);
      if (b === 'analyzed') analyzed += 1;
      else if (b === 'partial') partial += 1;
      else pending += 1;
    }
    return { all: papers.length, analyzed, partial, pending };
  }, [papers]);

  // Dynamic domain counts (only domains present in library)
  const domainCounts = useMemo(() => {
    const map = new Map<DomainId, number>();
    for (const p of papers) {
      const dom = resolveDomainId(p.domain);
      map.set(dom, (map.get(dom) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [papers]);

  // Reset domain filter if selected domain disappears (e.g. after deleting last paper in that domain)
  useEffect(() => {
    if (domainFilter !== 'all' && !domainCounts.some(([d]) => d === domainFilter)) {
      setDomainFilter('all');
    }
  }, [domainCounts, domainFilter]);

  const filteredPapers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = papers.filter((item) => {
      if (statusFilter !== 'all' && getPaperStatusBucket(item) !== statusFilter) {
        return false;
      }
      if (domainFilter !== 'all' && resolveDomainId(item.domain) !== domainFilter) {
        return false;
      }
      if (!q) return true;
      const domProfile = getDomainProfile(item.domain);
      const typeLabel = item.paper_type ? PAPER_TYPE_LABELS[item.paper_type]?.label || '' : '';
      return (
        (item.title || '').toLowerCase().includes(q) ||
        (item.filename || '').toLowerCase().includes(q) ||
        (item.arxiv_id || '').toLowerCase().includes(q) ||
        (item.source_id || '').toLowerCase().includes(q) ||
        (item.source_url || '').toLowerCase().includes(q) ||
        domProfile.label.toLowerCase().includes(q) ||
        typeLabel.toLowerCase().includes(q)
      );
    });

    const sorted = [...list];
    if (sortMode === 'title') {
      sorted.sort((a, b) =>
        (a.title || a.filename).localeCompare(b.title || b.filename, 'zh-CN')
      );
    } else if (sortMode === 'created') {
      sorted.sort(
        (a, b) =>
          new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
      );
    } else {
      sorted.sort(
        (a, b) =>
          new Date(b.updated_at || b.created_at || 0).getTime() -
          new Date(a.updated_at || a.created_at || 0).getTime()
      );
    }
    return sorted;
  }, [papers, searchQuery, statusFilter, domainFilter, sortMode]);

  const hasActiveFilter =
    Boolean(searchQuery.trim()) || statusFilter !== 'all' || domainFilter !== 'all';

  const currentHeading = useMemo(() => {
    const statusText =
      statusFilter === 'all'
        ? '全部论文'
        : statusFilter === 'analyzed'
          ? '已解析'
          : statusFilter === 'partial'
            ? '部分解析（可续传）'
            : '待解析';
    if (domainFilter === 'all') return statusText;
    return `${getDomainProfile(domainFilter).shortLabel} · ${statusText}`;
  }, [statusFilter, domainFilter]);

  const handleDropLocal = (e: React.DragEvent) => {
    e.preventDefault();
    setDraggingLocal(false);
    // Global window drop handler in App.tsx performs the single PDF upload
    // and clears the full-window drop overlay, preventing double-upload races.
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onUploadFile(file);
    }
    e.target.value = '';
  };

  const handleUrlSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim() || busyAction) return;
    onImportUrl(urlInput.trim());
  };

  const resetAllFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setDomainFilter('all');
  };

  const renderStatusPill = (item: PaperListItem) => {
    const bucket = getPaperStatusBucket(item);
    if (bucket === 'analyzed') {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-500/30 whitespace-nowrap">
          已解析
        </span>
      );
    }
    if (bucket === 'partial') {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-500/30 whitespace-nowrap">
          部分解析 · 可续传
        </span>
      );
    }
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-200/70 dark:border-amber-500/30 whitespace-nowrap">
        待解析
      </span>
    );
  };

  const sidebarContent = (
    <div className="h-full flex flex-col bg-white/90 dark:bg-slate-900/95 border-r border-paper-200 dark:border-slate-800 select-none">
      {/* Scrollable top/middle */}
      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {/* Section 1: Compact Import Panel */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-500 dark:text-slate-400">
              导入论文
            </span>
            <span className="text-[10px] text-ink-400 dark:text-slate-500">支持全窗口拖放 PDF</span>
          </div>

          {/* Compact PDF Drop Zone (~96px) */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!busyAction) setDraggingLocal(true);
            }}
            onDragLeave={() => setDraggingLocal(false)}
            onDrop={handleDropLocal}
            onClick={() => !busyAction && fileInputRef.current?.click()}
            className={`rounded-xl border border-dashed px-3 py-3 min-h-[96px] flex flex-col items-center justify-center text-center transition-all ${
              busyAction ? 'cursor-default' : 'cursor-pointer'
            } ${
              draggingLocal
                ? 'border-indigo-500 bg-indigo-50/80 dark:bg-indigo-500/15'
                : 'border-paper-300 dark:border-slate-700 bg-paper-50/80 dark:bg-slate-800/55 hover:border-indigo-400 dark:hover:border-indigo-500/70 hover:bg-white dark:hover:bg-slate-800'
            } ${busyAction && busyAction !== 'upload' ? 'opacity-60' : ''}`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              onChange={handleFileChange}
              className="hidden"
            />
            {busyAction === 'upload' ? (
              <div className="space-y-2 w-full">
                <div className="flex items-center justify-center gap-1.5 text-xs font-medium text-indigo-700 dark:text-indigo-300">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>正在解析 PDF 结构与坐标...</span>
                </div>
                {onCancelImport && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCancelImport();
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 text-[11px] font-semibold transition-colors"
                  >
                    <Square className="w-2.5 h-2.5 fill-current" />
                    <span>取消上传</span>
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="w-8 h-8 rounded-lg bg-white dark:bg-slate-800 border border-paper-200 dark:border-slate-700 flex items-center justify-center text-indigo-600 dark:text-indigo-400 mb-1.5 shadow-sm">
                  <FileUp className="w-4 h-4" />
                </div>
                <p className="text-xs font-semibold text-ink-900 dark:text-slate-100">
                  拖入 PDF 或点击选择文件
                </p>
                <p className="text-[10.5px] text-ink-400 dark:text-slate-500 mt-0.5">
                  自动去重缓存 · 二次打开秒加载
                </p>
              </>
            )}
          </div>

          {/* Unified Online Link Import */}
          <form onSubmit={handleUrlSubmit} className="space-y-1.5">
            <div className="relative">
              <Link2 className="w-3.5 h-3.5 text-ink-400 dark:text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                disabled={Boolean(busyAction)}
                placeholder="arXiv / DOI / PubMed / bioRxiv / PDF URL"
                className="w-full rounded-lg border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800/90 pl-8 pr-7 py-1.5 text-xs text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              {urlInput && !busyAction && (
                <button
                  type="button"
                  onClick={() => setUrlInput('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-400 dark:text-slate-500 hover:text-ink-700 dark:hover:text-slate-200"
                  aria-label="清空链接"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {detectedSource && (
              <div className="flex items-center justify-between gap-2 px-0.5">
                <span
                  className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-medium ${detectedSource.badgeCls}`}
                >
                  识别来源：{detectedSource.label}
                </span>
              </div>
            )}

            <div className="flex items-center gap-1.5">
              <button
                type="submit"
                disabled={!urlInput.trim() || Boolean(busyAction)}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-ink-900 dark:bg-indigo-600 text-white text-xs font-medium hover:bg-ink-700 dark:hover:bg-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
              >
                {busyAction === 'url' ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>抓取中...</span>
                  </>
                ) : (
                  <>
                    <span>在线导入解析</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
              {busyAction === 'url' && onCancelImport && (
                <button
                  type="button"
                  onClick={onCancelImport}
                  className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 text-xs font-semibold transition-colors shrink-0"
                  title="取消在线抓取"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  <span>取消</span>
                </button>
              )}
            </div>

            {/* Cross-disciplinary quick examples */}
            <div className="flex items-center flex-wrap gap-1 pt-0.5">
              {QUICK_EXAMPLES.map((sample) => (
                <button
                  key={sample.id}
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() => setUrlInput(sample.id)}
                  title={`点击填入 ${sample.id}`}
                  className="px-1.5 py-0.5 rounded bg-paper-100 dark:bg-slate-800 hover:bg-paper-200 dark:hover:bg-slate-700 text-[10px] text-ink-600 dark:text-slate-300 transition-colors disabled:opacity-50"
                >
                  {sample.label}
                </button>
              ))}
            </div>
          </form>

          {/* Analysis Domain Preset Selector */}
          <div className="pt-2 border-t border-paper-100 dark:border-slate-800 space-y-1">
            <label
              htmlFor="home-domain-preset"
              className="flex items-center gap-1.5 text-[11px] font-medium text-ink-600 dark:text-slate-300 px-0.5"
            >
              <Compass className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>解析学科预设</span>
            </label>
            <select
              id="home-domain-preset"
              value={domainPreset}
              onChange={(e) => onChangeDomainPreset(e.target.value as DomainPreset)}
              className="w-full rounded-lg border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs text-ink-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              {DOMAIN_PRESET_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Section 2: Status Filter Navigation */}
        <div className="pt-3 border-t border-paper-200/80 dark:border-slate-800 space-y-1">
          <div className="flex items-center gap-1.5 px-1.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-500 dark:text-slate-400">
            <BookMarked className="w-3 h-3" />
            <span>文库状态</span>
          </div>
          {(
            [
              { id: 'all', label: '全部论文', count: statusCounts.all },
              { id: 'analyzed', label: '已解析', count: statusCounts.analyzed },
              { id: 'partial', label: '部分解析（可续传）', count: statusCounts.partial },
              { id: 'pending', label: '待解析', count: statusCounts.pending },
            ] as const
          ).map((row) => {
            const active = statusFilter === row.id;
            return (
              <button
                key={row.id}
                type="button"
                onClick={() => {
                  setStatusFilter(row.id);
                  setSidebarOpenMobile(false);
                }}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                  active
                    ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-800 dark:text-indigo-200 font-semibold'
                    : 'text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800/80'
                }`}
              >
                <span className="truncate">{row.label}</span>
                <span
                  className={`font-mono text-[10.5px] px-1.5 py-0.5 leading-none rounded-full ${
                    active
                      ? 'bg-indigo-100 dark:bg-indigo-500/30 text-indigo-800 dark:text-indigo-200'
                      : 'bg-paper-100 dark:bg-slate-800 text-ink-500 dark:text-slate-400'
                  }`}
                >
                  {row.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Section 3: Dynamic Domain Filter */}
        {domainCounts.length > 0 && (
          <div className="pt-3 border-t border-paper-200/80 dark:border-slate-800 space-y-1">
            <div className="flex items-center justify-between px-1.5 pb-1">
              <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-500 dark:text-slate-400">
                <Filter className="w-3 h-3" />
                <span>学科分类</span>
              </span>
              {domainFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setDomainFilter('all')}
                  className="text-[10.5px] text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  全部
                </button>
              )}
            </div>
            {domainCounts.map(([domId, count]) => {
              const prof = getDomainProfile(domId);
              const active = domainFilter === domId;
              return (
                <button
                  key={domId}
                  type="button"
                  onClick={() => {
                    setDomainFilter(active ? 'all' : domId);
                    setSidebarOpenMobile(false);
                  }}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                    active
                      ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-800 dark:text-indigo-200 font-semibold'
                      : 'text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800/80'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: prof.dotColor }}
                    />
                    <span className="truncate">{prof.shortLabel}</span>
                  </span>
                  <span className="font-mono text-[10.5px] text-ink-400 dark:text-slate-500 shrink-0">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Fixed Sidebar Footer: Demo CTA & API Key Prompt */}
      <div className="shrink-0 p-3 border-t border-paper-200 dark:border-slate-800 bg-paper-50/75 dark:bg-slate-900 space-y-2">
        <button
          type="button"
          onClick={onOpenDemo}
          disabled={Boolean(busyAction)}
          className={`w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition-all disabled:opacity-55 ${
            !hasEffectiveKey
              ? 'bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 text-white shadow-sm shadow-indigo-500/20'
              : 'border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-800 dark:text-slate-200'
          }`}
        >
          {busyAction === 'demo' ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>正在加载示例工作台...</span>
            </>
          ) : (
            <>
              <Sparkles className="w-3.5 h-3.5" />
              <span>体验内置示例论文（免 API Key）</span>
            </>
          )}
        </button>

        {!hasEffectiveKey && (
          <button
            type="button"
            onClick={onOpenSettings}
            className="w-full text-center text-[11px] text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 font-medium py-0.5 transition-colors"
          >
            尚未配置 API Key？前往设置模型 →
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-paper-50 dark:bg-slate-950 text-ink-900 dark:text-slate-100">
      {/* Top 48px Compact Desktop Toolbar */}
      <header className="h-12 shrink-0 border-b border-paper-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur px-3.5 flex items-center justify-between gap-3 z-20">
        {/* Left: Brand & Mobile Sidebar Button */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setSidebarOpenMobile((v) => !v)}
            className="lg:hidden p-1.5 rounded-lg text-ink-600 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
            aria-label="切换导入与筛选侧栏"
          >
            <Menu className="w-4 h-4" />
          </button>
          <div className="w-7 h-7 rounded-lg bg-ink-900 dark:bg-indigo-600 text-paper-50 flex items-center justify-center shadow-sm">
            <GitBranch className="w-3.5 h-3.5" />
          </div>
          <span className="font-serif font-bold text-[15px] tracking-tight text-ink-900 dark:text-slate-100">
            PaperLens
          </span>
          <span className="hidden md:inline-flex items-center px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-paper-100 dark:bg-slate-800 text-ink-500 dark:text-slate-400 border border-paper-200 dark:border-slate-700">
            多学科论文精读工作台
          </span>
        </div>

        {/* Center: Global Library Search (Ctrl+K) */}
        <div className="flex-1 max-w-md min-w-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-ink-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  if (searchQuery) setSearchQuery('');
                  else searchInputRef.current?.blur();
                }
              }}
              placeholder="搜索本地文库（标题、文件名、arXiv、DOI、学科）..."
              className="w-full rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50/90 dark:bg-slate-800/80 pl-8 pr-14 py-1.5 text-xs text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 transition-colors"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-ink-400 dark:text-slate-400 hover:text-ink-700 dark:hover:text-slate-200"
                aria-label="清空搜索"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : (
              <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[10px] font-mono text-ink-400 dark:text-slate-500 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none">
                Ctrl K
              </kbd>
            )}
          </div>
        </div>

        {/* Right: Theme + Model Status Pill */}
        <div className="flex items-center gap-2 shrink-0">
          <ThemeToggle mode={themeMode} onChange={onChangeTheme} />

          <button
            type="button"
            onClick={onOpenSettings}
            title={`${preset.name}${settings.model ? ` · ${settings.model}` : ''} · 思考:${settings.reasoningEffort}${
              settings.provider !== 'deepseek' && settings.useVision ? ' · 视觉开' : ''
            }`}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-xs font-medium text-ink-700 dark:text-slate-200 transition-colors"
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                hasEffectiveKey ? 'bg-emerald-500' : 'bg-amber-400'
              }`}
            />
            <KeyRound className="w-3.5 h-3.5 text-ink-500 dark:text-slate-400 shrink-0" />
            <span className="max-w-[170px] truncate hidden sm:inline">
              {formatProviderModelLabel(settings)}
            </span>
          </button>
        </div>
      </header>

      {/* Main Split Body */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* Desktop Fixed 288px Sidebar */}
        <aside className="hidden lg:block w-[288px] shrink-0 h-full overflow-hidden">
          {sidebarContent}
        </aside>

        {/* Narrow-Screen Slide-Over Sidebar */}
        {sidebarOpenMobile && (
          <div
            className="lg:hidden fixed inset-0 z-30 flex bg-ink-900/35 dark:bg-black/60 backdrop-blur-[1px]"
            onClick={() => setSidebarOpenMobile(false)}
          >
            <div
              className="w-[288px] max-w-[85vw] h-full shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              {sidebarContent}
            </div>
          </div>
        )}

        {/* Right Flexible Library Workspace */}
        <main className="flex-1 min-w-0 flex flex-col overflow-hidden bg-paper-50/70 dark:bg-slate-950">
          {/* Fixed Top Notification Slot (does not shift left sidebar) */}
          {(errorDiagnostic || noticeMessage) && (
            <div className="shrink-0 px-4 pt-3 space-y-2">
              {errorDiagnostic && (
                <ErrorDiagnosticBanner
                  compact
                  diagnostic={errorDiagnostic}
                  onDismiss={onDismissError}
                  onOpenSettings={onOpenSettings}
                  onRetry={onRetryLastAction}
                  onUploadLocal={() => fileInputRef.current?.click()}
                />
              )}
              {noticeMessage && !errorDiagnostic && (
                <div className="rounded-xl border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 flex items-center justify-between gap-3 text-xs text-ink-700 dark:text-slate-200 shadow-sm">
                  <div className="flex items-center gap-2 min-w-0">
                    <Info className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <span className="truncate">{noticeMessage}</span>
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
            </div>
          )}

          {/* Secondary Library Toolbar (40px) */}
          <div className="h-10 shrink-0 px-4 border-b border-paper-200/80 dark:border-slate-800/90 flex items-center justify-between gap-3 bg-paper-50/90 dark:bg-slate-950/90">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-xs font-semibold text-ink-900 dark:text-slate-100 truncate">
                {currentHeading}
              </h2>
              <span className="font-mono text-[11px] text-ink-400 dark:text-slate-500 shrink-0">
                {filteredPapers.length}
                {hasActiveFilter ? ` / ${papers.length}` : ''} 篇
              </span>
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline shrink-0"
                >
                  清空筛选
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <select
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SortMode)}
                aria-label="排序方式"
                className="rounded-lg border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] text-ink-700 dark:text-slate-300 focus:border-indigo-500 focus:outline-none"
              >
                <option value="updated">最近更新</option>
                <option value="created">最近导入</option>
                <option value="title">按标题排序</option>
              </select>

              <div
                role="group"
                aria-label="视图切换"
                className="inline-flex items-center rounded-lg border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5"
              >
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  title="卡片网格视图"
                  className={`p-1 rounded-md transition-colors ${
                    viewMode === 'grid'
                      ? 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300'
                      : 'text-ink-400 dark:text-slate-500 hover:text-ink-700 dark:hover:text-slate-200'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  title="紧凑表格列表视图"
                  className={`p-1 rounded-md transition-colors ${
                    viewMode === 'list'
                      ? 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300'
                      : 'text-ink-400 dark:text-slate-500 hover:text-ink-700 dark:hover:text-slate-200'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Scrollable Library Content */}
          <div className="flex-1 overflow-y-auto p-4">
            {loadingPapers ? (
              <div className="h-full flex items-center justify-center gap-2 text-xs text-ink-500 dark:text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400" />
                <span>正在加载本地论文库...</span>
              </div>
            ) : papers.length === 0 ? (
              /* Empty Library Cold-Start Workbench */
              <div className="h-full flex items-center justify-center p-4">
                <div className="max-w-lg w-full rounded-2xl border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm space-y-5">
                  <div className="space-y-1.5">
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200/70 dark:border-indigo-500/30 text-[11px] font-medium text-indigo-700 dark:text-indigo-300">
                      <Sparkles className="w-3 h-3" />
                      <span>欢迎使用 PaperLens 多学科科研工作台</span>
                    </div>
                    <h3 className="font-serif text-lg font-semibold text-ink-900 dark:text-slate-100">
                      本地文库尚空，3 步开启结构化论文精读
                    </h3>
                    <p className="text-xs text-ink-500 dark:text-slate-400 leading-relaxed">
                      支持 AI / 计算机、生物医药、理化材料、工程系统与经管社科论文，自动构建可逐层展开的方法逻辑图、核心证据核验与原文精准回跳高亮。
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                    <div className="rounded-xl bg-paper-50 dark:bg-slate-800/70 border border-paper-200/80 dark:border-slate-700/80 p-3 space-y-1">
                      <span className="font-mono text-[10px] font-semibold text-indigo-600 dark:text-indigo-400">
                        01 · 导入
                      </span>
                      <p className="text-ink-700 dark:text-slate-300 leading-snug">
                        拖入本地 PDF，或粘贴 arXiv / DOI / PubMed / bioRxiv 链接
                      </p>
                    </div>
                    <div className="rounded-xl bg-paper-50 dark:bg-slate-800/70 border border-paper-200/80 dark:border-slate-700/80 p-3 space-y-1">
                      <span className="font-mono text-[10px] font-semibold text-indigo-600 dark:text-indigo-400">
                        02 · 解析
                      </span>
                      <p className="text-ink-700 dark:text-slate-300 leading-snug">
                        自动识别学科并生成交互方法图谱、创新证据链与术语表
                      </p>
                    </div>
                    <div className="rounded-xl bg-paper-50 dark:bg-slate-800/70 border border-paper-200/80 dark:border-slate-700/80 p-3 space-y-1">
                      <span className="font-mono text-[10px] font-semibold text-indigo-600 dark:text-indigo-400">
                        03 · 精读与导出
                      </span>
                      <p className="text-ink-700 dark:text-slate-300 leading-snug">
                        点击任意节点/证据回跳 PDF 高亮原文，一键导出 MD / SVG / PNG
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={Boolean(busyAction)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-ink-900 dark:bg-indigo-600 hover:bg-ink-700 dark:hover:bg-indigo-500 text-white text-xs font-semibold transition-colors disabled:opacity-50"
                    >
                      <FileUp className="w-3.5 h-3.5" />
                      <span>选择本地 PDF</span>
                    </button>
                    <button
                      type="button"
                      onClick={onOpenDemo}
                      disabled={Boolean(busyAction)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 border border-indigo-200 dark:border-indigo-500/35 text-indigo-800 dark:text-indigo-200 text-xs font-semibold transition-colors disabled:opacity-50"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>体验内置示例（免 API Key）</span>
                    </button>
                    {!hasEffectiveKey && (
                      <button
                        type="button"
                        onClick={onOpenSettings}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-700 dark:text-slate-200 text-xs font-medium transition-colors"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>配置模型</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : filteredPapers.length === 0 ? (
              /* No Filter Match State */
              <div className="h-full flex flex-col items-center justify-center gap-3 text-center py-16">
                <div className="w-10 h-10 rounded-xl bg-paper-100 dark:bg-slate-800 border border-paper-200 dark:border-slate-700 flex items-center justify-center text-ink-400 dark:text-slate-500">
                  <Search className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-medium text-ink-800 dark:text-slate-200">
                    当前筛选条件下没有匹配的论文
                  </p>
                  <p className="text-xs text-ink-400 dark:text-slate-500">
                    尝试调整搜索关键词，或重置状态与学科筛选。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="px-3.5 py-1.5 rounded-lg border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-xs font-medium text-ink-700 dark:text-slate-200 transition-colors"
                >
                  清空全部筛选
                </button>
              </div>
            ) : viewMode === 'grid' ? (
              /* Adaptive Grid Card View */
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                {filteredPapers.map((item) => {
                  const domainProfile = getDomainProfile(item.domain);
                  const typeBadge = item.paper_type
                    ? PAPER_TYPE_LABELS[item.paper_type] || {
                        label: item.paper_type,
                        cls: 'bg-paper-100 dark:bg-slate-800 text-ink-600 dark:text-slate-300 border-paper-200 dark:border-slate-700',
                      }
                    : null;
                  const source = resolvePaperSourceDisplay(item);

                  return (
                    <div
                      key={item.id}
                      onClick={() => onSelectPaper(item.id)}
                      className="group rounded-xl border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-indigo-300 dark:hover:border-indigo-500/60 hover:shadow-md transition-all p-3.5 cursor-pointer flex flex-col justify-between gap-3"
                    >
                      <div className="space-y-2 min-w-0">
                        {/* Top Badges & Delete */}
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center flex-wrap gap-1.5 min-w-0">
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium whitespace-nowrap ${domainProfile.badgeCls}`}
                            >
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{ backgroundColor: domainProfile.dotColor }}
                              />
                              {domainProfile.shortLabel}
                            </span>
                            {typeBadge && (
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-medium whitespace-nowrap ${typeBadge.cls}`}
                              >
                                {typeBadge.label}
                              </span>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeletePaper(item.id);
                            }}
                            className="p-1 rounded-md text-ink-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-all shrink-0"
                            title="删除论文"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {/* Title & Filename */}
                        <div className="min-w-0">
                          <h3 className="text-[13.5px] font-semibold text-ink-900 dark:text-slate-100 group-hover:text-indigo-700 dark:group-hover:text-indigo-300 transition-colors line-clamp-2 leading-snug">
                            {item.title || item.filename}
                          </h3>
                          <p
                            className="text-[11px] text-ink-400 dark:text-slate-500 font-mono truncate mt-1"
                            title={item.filename}
                          >
                            {source ? source.label : item.filename}
                          </p>
                        </div>
                      </div>

                      {/* Bottom Meta Bar */}
                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-paper-100 dark:border-slate-800/90 text-[11px] text-ink-500 dark:text-slate-400">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {renderStatusPill(item)}
                          <span className="text-[10.5px] text-ink-400 dark:text-slate-500 whitespace-nowrap">
                            {item.page_count} 页
                          </span>
                        </div>
                        <div className="flex items-center gap-1 text-[10.5px] text-ink-400 dark:text-slate-500 shrink-0 whitespace-nowrap">
                          <Clock className="w-3 h-3" />
                          <span>{formatCompactDate(item.updated_at || item.created_at)}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              /* High-Density Desktop Table List View */
              <div className="rounded-xl border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-sm">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-paper-200 dark:border-slate-800 bg-paper-50/90 dark:bg-slate-900/95 text-[11px] font-semibold text-ink-500 dark:text-slate-400">
                        <th className="py-2 pl-3.5 pr-2">论文标题与来源</th>
                        <th className="py-2 px-2 whitespace-nowrap">学科 / 类型</th>
                        <th className="py-2 px-2 whitespace-nowrap text-right">页数</th>
                        <th className="py-2 px-2 whitespace-nowrap">状态</th>
                        <th className="py-2 px-2 whitespace-nowrap hidden xl:table-cell">解析模型</th>
                        <th className="py-2 px-2 whitespace-nowrap">更新时间</th>
                        <th className="py-2 pl-2 pr-3 w-9 text-right" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-paper-100 dark:divide-slate-800/80 text-xs">
                      {filteredPapers.map((item) => {
                        const domainProfile = getDomainProfile(item.domain);
                        const typeLabel = item.paper_type
                          ? PAPER_TYPE_LABELS[item.paper_type]?.label || item.paper_type
                          : null;
                        const source = resolvePaperSourceDisplay(item);
                        return (
                          <tr
                            key={item.id}
                            onClick={() => onSelectPaper(item.id)}
                            className="group hover:bg-indigo-50/45 dark:hover:bg-slate-800/75 cursor-pointer transition-colors"
                          >
                            <td className="py-2 pl-3.5 pr-2 max-w-[380px]">
                              <div className="flex items-center gap-2 min-w-0">
                                <FileText className="w-3.5 h-3.5 text-ink-400 dark:text-slate-500 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 shrink-0" />
                                <div className="min-w-0">
                                  <div className="font-medium text-ink-900 dark:text-slate-100 group-hover:text-indigo-700 dark:group-hover:text-indigo-300 truncate">
                                    {item.title || item.filename}
                                  </div>
                                  <div className="text-[10.5px] font-mono text-ink-400 dark:text-slate-500 truncate">
                                    {source ? source.label : item.filename}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="py-2 px-2 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium ${domainProfile.badgeCls}`}
                                >
                                  <span
                                    className="w-1.5 h-1.5 rounded-full shrink-0"
                                    style={{ backgroundColor: domainProfile.dotColor }}
                                  />
                                  {domainProfile.shortLabel}
                                </span>
                                {typeLabel && (
                                  <span className="text-[10.5px] text-ink-500 dark:text-slate-400 hidden sm:inline">
                                    {typeLabel}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2 px-2 text-right font-mono text-[11px] text-ink-500 dark:text-slate-400 whitespace-nowrap">
                              {item.page_count}
                            </td>
                            <td className="py-2 px-2 whitespace-nowrap">{renderStatusPill(item)}</td>
                            <td className="py-2 px-2 hidden xl:table-cell font-mono text-[11px] text-ink-500 dark:text-slate-400 max-w-[140px] truncate">
                              {item.last_model || '—'}
                            </td>
                            <td className="py-2 px-2 font-mono text-[11px] text-ink-400 dark:text-slate-500 whitespace-nowrap">
                              {formatCompactDate(item.updated_at || item.created_at)}
                            </td>
                            <td className="py-2 pl-2 pr-3 text-right">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDeletePaper(item.id);
                                }}
                                className="p-1 rounded-md text-ink-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-all"
                                title="删除论文"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
