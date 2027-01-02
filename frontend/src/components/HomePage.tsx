import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignLeft,
  ArrowRight,
  BookMarked,
  BookOpenCheck,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clock,
  Compass,
  FileText,
  FileUp,
  Filter,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Info,
  KeyRound,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  Menu,
  Pencil,
  Play,
  Plus,
  ScanEye,
  Search,
  Sparkles,
  Square,
  Star,
  StickyNote,
  Tag,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type {
  BatchUploadProgress,
  DemoPaperOption,
  DomainId,
  DomainPreset,
  ErrorDiagnostic,
  HealthResponse,
  LlmSettings,
  PaperAnalysisTaskState,
  PaperFolder,
  PaperListItem,
  SearchResponse,
  SearchResultItem,
  SearchScope,
  SearchSourceType,
} from '../types';
import { searchLibrary } from '../lib/api';
import {
  detectOnlineSource,
  DOMAIN_PRESET_OPTIONS,
  getDomainProfile,
  PAPER_TYPE_LABELS,
  resolveDomainId,
  resolvePaperSourceDisplay,
} from '../lib/domainProfiles';
import {
  formatProviderModelLabel,
  formatReasoningEffortLabel,
  isEffectiveVisionEnabled,
  PROVIDER_PRESETS,
  readMigratedStorageItem,
} from '../lib/settings';
import type { ThemeMode } from '../lib/theme';
import type { AnalysisTaskActions } from '../hooks/useAnalysisTasks';
import type { LibraryFolderActions } from '../hooks/usePaperLibrary';
import { ErrorDiagnosticBanner } from './ErrorDiagnosticBanner';
import { ThemeToggle } from './ThemeToggle';
import { formatElapsedTime } from './TopBar';

interface HomePageProps {
  papers: PaperListItem[];
  folders?: PaperFolder[];
  loadingPapers: boolean;
  busyAction: string | null;
  batchProgress?: BatchUploadProgress | null;
  analysisTasksByPaperId?: Record<string, PaperAnalysisTaskState>;
  autoAnalyzeMulti?: boolean;
  onChangeAutoAnalyzeMulti?: (next: boolean) => void;
  demoOptions?: DemoPaperOption[];
  settings: LlmSettings;
  health: HealthResponse | null;
  domainPreset: DomainPreset;
  onChangeDomainPreset: (preset: DomainPreset) => void;
  surveyMode: boolean;
  onChangeSurveyMode: (next: boolean) => void;
  errorDiagnostic: ErrorDiagnostic | null;
  noticeMessage?: string | null;
  onDismissError: () => void;
  onDismissNotice?: () => void;
  onCancelImport?: () => void;
  onCancelBatchQueue?: () => void;
  onRetryLastAction?: () => void;
  onUploadFiles: (files: File[]) => void;
  onImportUrl: (urlOrId: string) => void;
  onOpenDemo: (demoId?: string) => void;
  onSelectPaper: (paperId: string) => void;
  onOpenSearchResult?: (item: SearchResultItem) => void;
  analysisActions?: AnalysisTaskActions;
  libraryActions?: LibraryFolderActions;
  onStartAnalysis?: (paperId: string) => void;
  onStopAnalysis?: (paperId: string) => void;
  onStartBatchAnalysis?: (paperIds: string[]) => void;
  onDeletePaper: (paperId: string) => void;
  onToggleFavorite?: (paperId: string, nextFavorite: boolean) => void;
  onUpdatePaperTags?: (paperId: string, nextTags: string[]) => void;
  onCreateFolder?: (name: string, color?: string) => Promise<void>;
  onRenameFolder?: (folderId: string, name: string) => Promise<void>;
  onDeleteFolder?: (folderId: string) => Promise<void>;
  onMovePaperToFolder?: (paperId: string, folderId: string | null) => Promise<void>;
  onBatchMoveToFolder?: (paperIds: string[], folderId: string | null) => Promise<void>;
  onBatchDeletePapers?: (paperIds: string[]) => Promise<void>;
  onOpenSettings: () => void;
  themeMode: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
}

const PAPER_DRAG_MIME = 'application/x-paperprism-paper-id';

const FOLDER_COLOR_DOT: Record<string, string> = {
  slate: 'bg-slate-400',
  indigo: 'bg-indigo-500',
  emerald: 'bg-emerald-500',
  amber: 'bg-amber-500',
  rose: 'bg-rose-500',
  sky: 'bg-sky-500',
};

type StatusFilter = 'all' | 'analyzing' | 'favorites' | 'analyzed' | 'partial' | 'pending';
type SortMode = 'updated' | 'created' | 'title';
type ViewMode = 'grid' | 'list';

const VIEW_MODE_STORAGE_KEY = 'paperprism_home_view_v1';
const LEGACY_VIEW_MODE_STORAGE_KEY = 'paperlens_home_view_v1';

const SEARCH_SCOPE_TABS: Array<{ key: SearchScope; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'meta', label: '标题' },
  { key: 'text', label: '正文' },
  { key: 'annotations', label: '批注' },
  { key: 'terms', label: '术语' },
];

const SEARCH_SOURCE_BADGES: Record<
  SearchSourceType,
  { label: string; cls: string }
> = {
  meta: {
    label: '标题',
    cls: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/30',
  },
  text: {
    label: '正文',
    cls: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-700/70 dark:text-slate-200 dark:border-slate-600',
  },
  annotation: {
    label: '批注',
    cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
  },
  term: {
    label: '术语',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
  },
};

function renderSearchSourceIcon(sourceType: SearchSourceType) {
  switch (sourceType) {
    case 'meta':
      return <FileText className="w-3 h-3 shrink-0" />;
    case 'text':
      return <AlignLeft className="w-3 h-3 shrink-0" />;
    case 'annotation':
      return <StickyNote className="w-3 h-3 shrink-0" />;
    case 'term':
      return <BookMarked className="w-3 h-3 shrink-0" />;
  }
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderHighlightedSnippet(text: string, query: string) {
  const kw = query.trim();
  if (!kw || !text) return text;
  const parts = text.split(new RegExp(`(${escapeRegExp(kw)})`, 'ig'));
  const kwLower = kw.toLowerCase();
  return parts.map((part, idx) =>
    part.toLowerCase() === kwLower ? (
      <mark
        key={`${idx}-${part}`}
        className="bg-amber-200/85 dark:bg-amber-500/35 text-ink-900 dark:text-amber-100 rounded px-0.5 font-medium"
      >
        {part}
      </mark>
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

const FALLBACK_DEMO_OPTIONS: DemoPaperOption[] = [
  {
    id: 'demo-gsca-v1',
    title: 'Gated Sparse-Context Attention (GSCA)',
    domain: 'ai_cs',
    domain_label: 'AI 架构',
    summary: '深度学习长上下文稀疏注意力架构与消融实证',
    badge: 'AI 架构',
  },
  {
    id: 'demo-biomed-v1',
    title: 'Metabolic-Immune Checkpoint Clinical RCT',
    domain: 'biomed',
    domain_label: '生物医学对照',
    summary: '多中心随机双盲对照试验流程与临床终点核验',
    badge: '生物医学',
  },
  {
    id: 'demo-econ-v1',
    title: 'Green Credit Policy & Corporate Innovation',
    domain: 'econ_social',
    domain_label: '经管实证',
    summary: '双重差分因果识别框架与稳健性检验分析',
    badge: '经管实证',
  },
];

const QUICK_EXAMPLES = [
  { id: '1706.03762', label: 'Transformer · AI' },
  { id: '10.1038/s41586-021-03819-2', label: 'AlphaFold 2 · 生物' },
  { id: '10.1103/PhysRevLett.116.061102', label: 'LIGO 引力波 · 物理' },
];

function loadViewMode(): ViewMode {
  try {
    const raw = readMigratedStorageItem(VIEW_MODE_STORAGE_KEY, LEGACY_VIEW_MODE_STORAGE_KEY);
    if (raw === 'grid' || raw === 'list') return raw;
  } catch {
    // Ignore storage errors
  }
  return 'grid';
}

function getPaperStatusBucket(item: PaperListItem): 'analyzed' | 'partial' | 'pending' {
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
  folders = [],
  loadingPapers,
  busyAction,
  batchProgress,
  analysisTasksByPaperId,
  autoAnalyzeMulti: _autoAnalyzeMulti = true,
  onChangeAutoAnalyzeMulti: _onChangeAutoAnalyzeMulti,
  demoOptions,
  settings,
  health,
  domainPreset,
  onChangeDomainPreset,
  surveyMode,
  onChangeSurveyMode,
  errorDiagnostic,
  noticeMessage,
  onDismissError,
  onDismissNotice,
  onCancelImport,
  onCancelBatchQueue,
  onRetryLastAction,
  onUploadFiles,
  onImportUrl,
  onOpenDemo,
  onSelectPaper,
  onOpenSearchResult,
  analysisActions,
  libraryActions,
  onStartAnalysis: onStartAnalysisProp,
  onStopAnalysis: onStopAnalysisProp,
  onStartBatchAnalysis: onStartBatchAnalysisProp,
  onDeletePaper,
  onToggleFavorite: onToggleFavoriteProp,
  onUpdatePaperTags: onUpdatePaperTagsProp,
  onCreateFolder: onCreateFolderProp,
  onRenameFolder: onRenameFolderProp,
  onDeleteFolder: onDeleteFolderProp,
  onMovePaperToFolder: onMovePaperToFolderProp,
  onBatchMoveToFolder: onBatchMoveToFolderProp,
  onBatchDeletePapers: onBatchDeletePapersProp,
  onOpenSettings,
  themeMode,
  onChangeTheme,
}: HomePageProps) {
  const onStartAnalysis = onStartAnalysisProp ?? analysisActions?.onStartAnalysis;
  const onStopAnalysis = onStopAnalysisProp ?? analysisActions?.onStopAnalysis;
  const onStartBatchAnalysis = onStartBatchAnalysisProp ?? analysisActions?.onStartBatchAnalysis;
  const onToggleFavorite = onToggleFavoriteProp ?? libraryActions?.onToggleFavorite ?? (() => {});
  const onUpdatePaperTags = onUpdatePaperTagsProp ?? libraryActions?.onUpdatePaperTags ?? (() => {});
  const onCreateFolder = onCreateFolderProp ?? libraryActions?.onCreateFolder;
  const onRenameFolder = onRenameFolderProp ?? libraryActions?.onRenameFolder;
  const onDeleteFolder = onDeleteFolderProp ?? libraryActions?.onDeleteFolder;
  const onMovePaperToFolder = onMovePaperToFolderProp ?? libraryActions?.onMovePaperToFolder;
  const onBatchMoveToFolder = onBatchMoveToFolderProp ?? libraryActions?.onBatchMoveToFolder;
  const onBatchDeletePapers = onBatchDeletePapersProp ?? libraryActions?.onBatchDeletePapers;
  const [draggingLocal, setDraggingLocal] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [importOptionsOpen, setImportOptionsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchScope, setSearchScope] = useState<SearchScope>('all');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResponse, setSearchResponse] = useState<SearchResponse | null>(null);
  const [folderFilter, setFolderFilter] = useState<'all' | 'unfiled' | string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [domainFilter, setDomainFilter] = useState<'all' | DomainId>('all');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [domainsExpanded, setDomainsExpanded] = useState(false);
  const [tagsExpanded, setTagsExpanded] = useState(false);
  const [selectedDemoId, setSelectedDemoId] = useState<string>('demo-gsca-v1');
  const [tagEditorPaperId, setTagEditorPaperId] = useState<string | null>(null);
  const [folderMenuPaperId, setFolderMenuPaperId] = useState<string | null>(null);
  const [newTagDraft, setNewTagDraft] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('updated');
  const [viewMode, setViewMode] = useState<ViewMode>(() => loadViewMode());
  const [sidebarOpenMobile, setSidebarOpenMobile] = useState(false);

  // Folder management state (#6)
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [savingFolder, setSavingFolder] = useState(false);
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameFolderDraft, setRenameFolderDraft] = useState('');
  const [confirmDeleteFolderId, setConfirmDeleteFolderId] = useState<string | null>(null);
  const [dragOverFolderKey, setDragOverFolderKey] = useState<string | null>(null);

  // Multi-select bulk actions state (#8.5)
  const [selectMode, setSelectMode] = useState(false);
  const [selectedPaperIds, setSelectedPaperIds] = useState<Set<string>>(() => new Set());
  const [bulkFolderMenuOpen, setBulkFolderMenuOpen] = useState(false);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const tagPopoverRef = useRef<HTMLDivElement | null>(null);
  const folderPopoverRef = useRef<HTMLDivElement | null>(null);
  const bulkFolderMenuRef = useRef<HTMLDivElement | null>(null);

  const effectiveDemos = useMemo(
    () => (demoOptions && demoOptions.length > 0 ? demoOptions : FALLBACK_DEMO_OPTIONS),
    [demoOptions]
  );

  useEffect(() => {
    if (!effectiveDemos.some((d) => d.id === selectedDemoId) && effectiveDemos[0]) {
      setSelectedDemoId(effectiveDemos[0].id);
    }
  }, [effectiveDemos, selectedDemoId]);

  useEffect(() => {
    if (!tagEditorPaperId && !folderMenuPaperId && !bulkFolderMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (tagEditorPaperId && !tagPopoverRef.current?.contains(target)) {
        setTagEditorPaperId(null);
        setNewTagDraft('');
      }
      if (folderMenuPaperId && !folderPopoverRef.current?.contains(target)) {
        setFolderMenuPaperId(null);
      }
      if (bulkFolderMenuOpen && !bulkFolderMenuRef.current?.contains(target)) {
        setBulkFolderMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTagEditorPaperId(null);
        setNewTagDraft('');
        setFolderMenuPaperId(null);
        setBulkFolderMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [tagEditorPaperId, folderMenuPaperId, bulkFolderMenuOpen]);

  // Reset folderFilter if selected folder was deleted
  useEffect(() => {
    if (
      folderFilter !== 'all' &&
      folderFilter !== 'unfiled' &&
      !folders.some((f) => f.id === folderFilter)
    ) {
      setFolderFilter('all');
    }
  }, [folders, folderFilter]);

  // Prune removed paper IDs from bulk selection
  useEffect(() => {
    if (selectedPaperIds.size === 0) return;
    const validIds = new Set(papers.map((p) => p.id));
    setSelectedPaperIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [papers, selectedPaperIds.size]);

  const folderById = useMemo(() => {
    const map = new Map<string, PaperFolder>();
    for (const f of folders) map.set(f.id, f);
    return map;
  }, [folders]);

  const unfiledCount = useMemo(() => papers.filter((p) => !p.folder_id).length, [papers]);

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
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Close global search dropdown on click outside
  useEffect(() => {
    if (!searchOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (!searchContainerRef.current?.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [searchOpen]);

  // Debounced cross-paper global search (title / authors / text / annotations / terms)
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResponse(null);
      setSearchError(null);
      setSearchLoading(false);
      return;
    }
    const controller = new AbortController();
    setSearchLoading(true);
    setSearchError(null);
    const timer = window.setTimeout(() => {
      searchLibrary(q, searchScope, 40, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted) {
            setSearchResponse(res);
          }
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          setSearchError(err instanceof Error ? err.message : '搜索请求失败');
          setSearchResponse(null);
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setSearchLoading(false);
          }
        });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, searchScope]);

  const preset = PROVIDER_PRESETS[settings.provider];
  const hasEffectiveKey =
    Boolean(settings.apiKey.trim()) ||
    (settings.provider === 'gemini' && Boolean(health?.has_env_gemini)) ||
    (settings.provider === 'deepseek' && Boolean(health?.has_env_deepseek));

  const detectedSource = useMemo(() => detectOnlineSource(urlInput), [urlInput]);

  const runningTasks = useMemo(() => {
    const list: Array<{
      paperId: string;
      paperTitle: string;
      progress?: number;
      message: string;
      elapsedSec?: number;
    }> = [];
    const seen = new Set<string>();
    if (analysisTasksByPaperId) {
      for (const task of Object.values(analysisTasksByPaperId)) {
        if (!task?.running) continue;
        seen.add(task.paperId);
        list.push({
          paperId: task.paperId,
          paperTitle: task.paperTitle || task.paperId,
          progress: task.progress,
          message: task.message || '正在流式解析...',
          elapsedSec: task.elapsedSec,
        });
      }
    }
    for (const p of papers) {
      if (!seen.has(p.id) && p.active_stage) {
        list.push({
          paperId: p.id,
          paperTitle: p.title || p.filename,
          progress: typeof p.active_progress === 'number' ? p.active_progress : undefined,
          message: p.active_message || '正在后台解析...',
        });
      }
    }
    return list;
  }, [analysisTasksByPaperId, papers]);

  const runningPaperIdSet = useMemo(
    () => new Set(runningTasks.map((t) => t.paperId)),
    [runningTasks]
  );

  // Status counts
  const statusCounts = useMemo(() => {
    let favorites = 0;
    let analyzing = 0;
    let analyzed = 0;
    let partial = 0;
    let pending = 0;
    for (const p of papers) {
      if (p.is_favorite) favorites += 1;
      if (runningPaperIdSet.has(p.id)) {
        analyzing += 1;
      }
      const b = getPaperStatusBucket(p);
      if (b === 'analyzed') analyzed += 1;
      else if (b === 'partial') partial += 1;
      else pending += 1;
    }
    return { all: papers.length, analyzing, favorites, analyzed, partial, pending };
  }, [papers, runningPaperIdSet]);

  // Dynamic domain counts (only domains present in library)
  const domainCounts = useMemo(() => {
    const map = new Map<DomainId, number>();
    for (const p of papers) {
      const dom = resolveDomainId(p.domain);
      map.set(dom, (map.get(dom) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [papers]);

  // Dynamic tag counts across library
  const tagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of papers) {
      for (const rawTag of p.tags ?? []) {
        const tag = rawTag.trim();
        if (!tag) continue;
        map.set(tag, (map.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
  }, [papers]);

  // Reset domain/tag filter if selected filter disappears
  useEffect(() => {
    if (domainFilter !== 'all' && !domainCounts.some(([d]) => d === domainFilter)) {
      setDomainFilter('all');
    }
  }, [domainCounts, domainFilter]);

  useEffect(() => {
    if (tagFilter && !tagCounts.some(([t]) => t === tagFilter)) {
      setTagFilter(null);
    }
  }, [tagCounts, tagFilter]);

  const filteredPapers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = papers.filter((item) => {
      if (folderFilter === 'unfiled') {
        if (item.folder_id) return false;
      } else if (folderFilter !== 'all') {
        if (item.folder_id !== folderFilter) return false;
      }
      if (statusFilter === 'analyzing') {
        if (!runningPaperIdSet.has(item.id)) return false;
      } else if (statusFilter === 'favorites') {
        if (!item.is_favorite) return false;
      } else if (statusFilter !== 'all' && getPaperStatusBucket(item) !== statusFilter) {
        return false;
      }
      if (domainFilter !== 'all' && resolveDomainId(item.domain) !== domainFilter) {
        return false;
      }
      if (tagFilter && !(item.tags ?? []).includes(tagFilter)) {
        return false;
      }
      if (!q) return true;
      const domProfile = getDomainProfile(item.domain);
      const typeLabel = item.paper_type ? PAPER_TYPE_LABELS[item.paper_type]?.label || '' : '';
      const folderName = item.folder_id ? folderById.get(item.folder_id)?.name || '' : '';
      return (
        (item.title || '').toLowerCase().includes(q) ||
        (item.filename || '').toLowerCase().includes(q) ||
        (item.arxiv_id || '').toLowerCase().includes(q) ||
        (item.source_id || '').toLowerCase().includes(q) ||
        (item.source_url || '').toLowerCase().includes(q) ||
        domProfile.label.toLowerCase().includes(q) ||
        typeLabel.toLowerCase().includes(q) ||
        folderName.toLowerCase().includes(q) ||
        (item.tags ?? []).some((t) => t.toLowerCase().includes(q))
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
  }, [
    papers,
    searchQuery,
    folderFilter,
    folderById,
    statusFilter,
    domainFilter,
    tagFilter,
    sortMode,
    runningPaperIdSet,
  ]);

  const unanalyzedVisibleIds = useMemo(
    () =>
      filteredPapers
        .filter((p) => getPaperStatusBucket(p) !== 'analyzed' && !runningPaperIdSet.has(p.id))
        .map((p) => p.id),
    [filteredPapers, runningPaperIdSet]
  );

  const hasActiveFilter =
    Boolean(searchQuery.trim()) ||
    folderFilter !== 'all' ||
    statusFilter !== 'all' ||
    domainFilter !== 'all' ||
    Boolean(tagFilter);

  const currentHeading = useMemo(() => {
    const folderLabel =
      folderFilter === 'all'
        ? null
        : folderFilter === 'unfiled'
          ? '未分类'
          : folderById.get(folderFilter)?.name ?? '文件夹';
    const statusText =
      statusFilter === 'all'
        ? folderLabel
          ? null
          : '全部论文'
        : statusFilter === 'analyzing'
          ? '并发解析中'
          : statusFilter === 'favorites'
            ? '我的收藏'
            : statusFilter === 'analyzed'
              ? '已解析'
              : statusFilter === 'partial'
                ? '部分解析（可续传）'
                : '待解析';
    const parts: string[] = [];
    if (folderLabel) parts.push(folderLabel);
    if (domainFilter !== 'all') parts.push(getDomainProfile(domainFilter).shortLabel);
    if (statusText) parts.push(statusText);
    if (tagFilter) parts.push(`#${tagFilter}`);
    return parts.join(' · ') || '全部论文';
  }, [folderFilter, folderById, statusFilter, domainFilter, tagFilter]);

  const handleDropLocal = (e: React.DragEvent) => {
    e.preventDefault();
    setDraggingLocal(false);
    // Global window drop handler in App.tsx performs PDF upload (single or batch)
    // and clears the full-window drop overlay, preventing double-upload races.
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files ? Array.from(e.target.files) : [];
    if (selected.length > 0) {
      onUploadFiles(selected);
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
    setFolderFilter('all');
    setStatusFilter('all');
    setDomainFilter('all');
    setTagFilter(null);
  };

  const togglePaperSelection = (paperId: string) => {
    setSelectedPaperIds((prev) => {
      const next = new Set(prev);
      if (next.has(paperId)) next.delete(paperId);
      else next.add(paperId);
      return next;
    });
    setConfirmBulkDelete(false);
  };

  const handleToggleSelectAllVisible = () => {
    const visibleIds = filteredPapers.map((p) => p.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedPaperIds.has(id));
    if (allSelected) {
      setSelectedPaperIds(new Set());
    } else {
      setSelectedPaperIds(new Set(visibleIds));
    }
    setConfirmBulkDelete(false);
  };

  const handleCreateFolderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newFolderName.trim();
    if (!name || !onCreateFolder || savingFolder) return;
    setSavingFolder(true);
    try {
      await onCreateFolder(name);
      setNewFolderName('');
      setCreatingFolder(false);
    } finally {
      setSavingFolder(false);
    }
  };

  const handleRenameFolderSubmit = async (folderId: string) => {
    const name = renameFolderDraft.trim();
    if (!name || !onRenameFolder || savingFolder) {
      setRenamingFolderId(null);
      return;
    }
    setSavingFolder(true);
    try {
      await onRenameFolder(folderId, name);
      setRenamingFolderId(null);
    } finally {
      setSavingFolder(false);
    }
  };

  const handleFolderDrop = async (e: React.DragEvent, targetFolderId: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverFolderKey(null);
    const paperId = e.dataTransfer.getData(PAPER_DRAG_MIME);
    if (!paperId || !onMovePaperToFolder) return;
    await onMovePaperToFolder(paperId, targetFolderId);
  };

  const handleFolderDragOver = (e: React.DragEvent, key: string) => {
    if (!Array.from(e.dataTransfer.types || []).includes(PAPER_DRAG_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverFolderKey !== key) setDragOverFolderKey(key);
  };

  const renderFolderMovePopover = (item: PaperListItem) => {
    if (folderMenuPaperId !== item.id || !onMovePaperToFolder) return null;
    return (
      <div
        ref={folderPopoverRef}
        onClick={(e) => e.stopPropagation()}
        className="absolute right-0 top-full mt-1.5 z-40 w-48 rounded-xl border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-1.5 space-y-0.5 text-xs"
      >
        <div className="px-2 py-1 text-[10.5px] font-semibold text-ink-500 dark:text-slate-400">
          移入文件夹
        </div>
        <button
          type="button"
          onClick={() => {
            setFolderMenuPaperId(null);
            void onMovePaperToFolder(item.id, null);
          }}
          className={`w-full text-left px-2 py-1.5 rounded-lg flex items-center justify-between gap-1.5 transition-colors ${
            !item.folder_id
              ? 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-200 font-semibold'
              : 'text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800'
          }`}
        >
          <span>未分类</span>
          {!item.folder_id && <Check className="w-3 h-3 shrink-0" />}
        </button>
        {folders.map((folder) => {
          const isCurrent = item.folder_id === folder.id;
          return (
            <button
              key={folder.id}
              type="button"
              onClick={() => {
                setFolderMenuPaperId(null);
                void onMovePaperToFolder(item.id, folder.id);
              }}
              className={`w-full text-left px-2 py-1.5 rounded-lg flex items-center justify-between gap-1.5 transition-colors ${
                isCurrent
                  ? 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-200 font-semibold'
                  : 'text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800'
              }`}
            >
              <span className="flex items-center gap-1.5 min-w-0">
                <Folder className="w-3 h-3 opacity-75 shrink-0" />
                <span className="truncate">{folder.name}</span>
              </span>
              {isCurrent && <Check className="w-3 h-3 shrink-0" />}
            </button>
          );
        })}
      </div>
    );
  };

  const handleAddTagToPaper = (item: PaperListItem, rawTag: string) => {
    const cleaned = rawTag.trim().slice(0, 24);
    if (!cleaned) return;
    const current = item.tags ?? [];
    if (current.includes(cleaned)) {
      setNewTagDraft('');
      return;
    }
    onUpdatePaperTags(item.id, [...current, cleaned]);
    setNewTagDraft('');
  };

  const handleRemoveTagFromPaper = (item: PaperListItem, tagToRemove: string) => {
    const next = (item.tags ?? []).filter((t) => t !== tagToRemove);
    onUpdatePaperTags(item.id, next);
  };

  const renderTagPopover = (item: PaperListItem) => {
    if (tagEditorPaperId !== item.id) return null;
    const currentTags = item.tags ?? [];
    const quickSuggestions = tagCounts
      .map(([t]) => t)
      .filter((t) => !currentTags.includes(t))
      .slice(0, 6);

    return (
      <div
        ref={tagPopoverRef}
        onClick={(e) => e.stopPropagation()}
        className="absolute right-0 top-full mt-1.5 z-40 w-60 rounded-xl border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-2.5 space-y-2 text-xs"
      >
        <div className="flex items-center justify-between text-[11px] font-semibold text-ink-700 dark:text-slate-300">
          <span>管理标签</span>
          <button
            type="button"
            onClick={() => {
              setTagEditorPaperId(null);
              setNewTagDraft('');
            }}
            className="p-0.5 rounded text-ink-400 hover:text-ink-800 dark:hover:text-slate-100"
          >
            <X className="w-3 h-3" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleAddTagToPaper(item, newTagDraft);
          }}
          className="flex items-center gap-1"
        >
          <input
            type="text"
            value={newTagDraft}
            onChange={(e) => setNewTagDraft(e.target.value)}
            placeholder="输入标签名回车添加..."
            autoFocus
            maxLength={24}
            className="flex-1 min-w-0 rounded-lg border border-paper-300 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 px-2 py-1 text-[11px] text-ink-900 dark:text-slate-100 placeholder:text-ink-400 focus:border-indigo-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!newTagDraft.trim()}
            className="px-2 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium disabled:opacity-40 shrink-0"
          >
            添加
          </button>
        </form>

        {currentTags.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {currentTags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-500/20 border border-indigo-200/80 dark:border-indigo-500/35 text-[10.5px] text-indigo-700 dark:text-indigo-200"
              >
                <span>#{tag}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveTagFromPaper(item, tag)}
                  className="hover:text-rose-600 dark:hover:text-rose-300"
                  aria-label={`移除标签 ${tag}`}
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </span>
            ))}
          </div>
        )}

        {quickSuggestions.length > 0 && (
          <div className="pt-1.5 border-t border-paper-100 dark:border-slate-800 space-y-1">
            <div className="text-[10px] text-ink-400 dark:text-slate-500">已有标签快速选用</div>
            <div className="flex flex-wrap gap-1">
              {quickSuggestions.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => handleAddTagToPaper(item, tag)}
                  className="px-1.5 py-0.5 rounded-full border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 hover:border-indigo-300 hover:text-indigo-700 dark:hover:text-indigo-300 text-[10px] text-ink-600 dark:text-slate-300 transition-colors"
                >
                  + {tag}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderStatusPill = (item: PaperListItem) => {
    const task = analysisTasksByPaperId?.[item.id];
    const isRunning = Boolean(task?.running || item.active_stage);
    if (isRunning) {
      const pct =
        typeof task?.progress === 'number'
          ? Math.round(task.progress)
          : typeof item.active_progress === 'number'
            ? Math.round(item.active_progress)
            : undefined;
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-200 border border-indigo-200/80 dark:border-indigo-500/40 whitespace-nowrap">
          <Loader2 className="w-3 h-3 animate-spin shrink-0" />
          <span>解析中</span>
          {typeof pct === 'number' && <span className="font-mono">{pct}%</span>}
        </span>
      );
    }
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
      <div className="flex-1 overflow-y-auto p-3 space-y-3.5">
        {/* Section 1: Streamlined Compact Import Panel (#5) */}
        <div className="space-y-2">
          {/* Compact PDF Drop / Upload Button */}
          <div
            onDragOver={(e) => {
              if (Array.from(e.dataTransfer.types || []).includes(PAPER_DRAG_MIME)) return;
              e.preventDefault();
              if (!busyAction) setDraggingLocal(true);
            }}
            onDragLeave={() => setDraggingLocal(false)}
            onDrop={handleDropLocal}
            onClick={() => !busyAction && fileInputRef.current?.click()}
            className={`rounded-xl border border-dashed px-3 py-2.5 flex items-center justify-center gap-2.5 transition-all ${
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
              multiple
              accept="application/pdf,.pdf"
              onChange={handleFileChange}
              className="hidden"
            />
            {busyAction === 'upload' ? (
              <div className="flex items-center justify-between gap-2 w-full">
                <div className="flex items-center gap-1.5 text-xs font-medium text-indigo-700 dark:text-indigo-300 min-w-0">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span className="truncate">正在解析 PDF...</span>
                </div>
                {onCancelImport && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCancelImport();
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 text-[10.5px] font-semibold shrink-0"
                  >
                    <Square className="w-2.5 h-2.5 fill-current" />
                    <span>取消</span>
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="w-7 h-7 rounded-lg bg-white dark:bg-slate-800 border border-paper-200 dark:border-slate-700 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shadow-sm shrink-0">
                  <FileUp className="w-3.5 h-3.5" />
                </div>
                <div className="min-w-0 text-left flex-1">
                  <p className="text-xs font-semibold text-ink-900 dark:text-slate-100 truncate">
                    导入 / 拖入 PDF
                  </p>
                  <p className="text-[10px] text-ink-400 dark:text-slate-500 truncate">
                    支持多选与全窗口拖放
                  </p>
                </div>
              </>
            )}
          </div>

          {/* 1-Line Online Link Import */}
          <form onSubmit={handleUrlSubmit} className="space-y-1">
            <div className="flex items-center gap-1">
              <div className="relative flex-1 min-w-0">
                <Link2 className="w-3.5 h-3.5 text-ink-400 dark:text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  disabled={Boolean(busyAction)}
                  placeholder="arXiv / DOI / PDF 链接"
                  className="w-full rounded-lg border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800/90 pl-8 pr-6 py-1.5 text-xs text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
                {urlInput && !busyAction && (
                  <button
                    type="button"
                    onClick={() => setUrlInput('')}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-ink-400 dark:text-slate-500 hover:text-ink-700 dark:hover:text-slate-200"
                    aria-label="清空链接"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
              {busyAction === 'url' && onCancelImport ? (
                <button
                  type="button"
                  onClick={onCancelImport}
                  className="inline-flex items-center justify-center px-2 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/35 text-rose-700 dark:text-rose-300 text-xs font-semibold shrink-0"
                  title="取消在线抓取"
                >
                  <Square className="w-3 h-3 fill-current" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!urlInput.trim() || Boolean(busyAction)}
                  className="inline-flex items-center justify-center px-2.5 py-1.5 rounded-lg bg-ink-900 dark:bg-indigo-600 text-white hover:bg-ink-700 dark:hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
                  title="在线导入解析"
                  aria-label="在线导入解析"
                >
                  {busyAction === 'url' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ArrowRight className="w-3.5 h-3.5" />
                  )}
                </button>
              )}
            </div>

            {detectedSource && (
              <span
                className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-medium ${detectedSource.badgeCls}`}
              >
                识别：{detectedSource.label}
              </span>
            )}
          </form>

          {/* Collapsible 1-line Import Options Disclosure (replaces 3 heavy cards now in Settings Center) */}
          <div>
            <button
              type="button"
              onClick={() => setImportOptionsOpen((v) => !v)}
              className="inline-flex items-center gap-1 px-1 py-0.5 text-[11px] font-medium text-ink-500 dark:text-slate-400 hover:text-indigo-700 dark:hover:text-indigo-300 transition-colors"
            >
              {importOptionsOpen ? (
                <ChevronDown className="w-3 h-3" />
              ) : (
                <ChevronRight className="w-3 h-3" />
              )}
              <span>导入选项</span>
              {(domainPreset !== 'auto' || surveyMode) && (
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 ml-0.5" />
              )}
            </button>

            {importOptionsOpen && (
              <div className="mt-1.5 rounded-xl border border-paper-200 dark:border-slate-800 bg-paper-50/80 dark:bg-slate-800/60 p-2.5 space-y-2">
                <div className="space-y-1">
                  <label
                    htmlFor="home-domain-preset"
                    className="flex items-center gap-1 text-[10.5px] font-medium text-ink-600 dark:text-slate-300"
                  >
                    <Compass className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                    <span>本次学科预设</span>
                  </label>
                  <select
                    id="home-domain-preset"
                    value={domainPreset}
                    onChange={(e) => onChangeDomainPreset(e.target.value as DomainPreset)}
                    className="w-full rounded-lg border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11.5px] text-ink-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none"
                  >
                    {DOMAIN_PRESET_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="flex items-center justify-between gap-2 text-[11px] font-medium text-ink-700 dark:text-slate-300 cursor-pointer">
                  <span className="inline-flex items-center gap-1">
                    <BookOpenCheck className="w-3 h-3 text-teal-600 dark:text-teal-400" />
                    <span>综述全章模式</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={surveyMode}
                    disabled={Boolean(busyAction)}
                    onChange={(e) => onChangeSurveyMode(e.target.checked)}
                    className="rounded border-paper-300 dark:border-slate-600 text-teal-600 focus:ring-teal-500"
                  />
                </label>

                <div className="flex items-center flex-wrap gap-1 pt-1 border-t border-paper-200/70 dark:border-slate-700/70">
                  {QUICK_EXAMPLES.map((sample) => (
                    <button
                      key={sample.id}
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={() => setUrlInput(sample.id)}
                      title={`点击填入 ${sample.id}`}
                      className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-paper-200 dark:border-slate-700 hover:border-indigo-300 text-[10px] text-ink-600 dark:text-slate-300 transition-colors"
                    >
                      {sample.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Section 2: One-Level Folders (#6 — Drag-and-drop paper cards onto folders!) */}
        <div className="pt-3 border-t border-paper-200/80 dark:border-slate-800 space-y-1">
          <div className="flex items-center justify-between px-1.5 pb-0.5">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-500 dark:text-slate-400">
              <Folder className="w-3 h-3" />
              <span>文件夹</span>
            </span>
            {onCreateFolder && (
              <button
                type="button"
                onClick={() => {
                  setCreatingFolder((v) => !v);
                  setNewFolderName('');
                }}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 transition-colors"
                title="新建文件夹"
              >
                <FolderPlus className="w-3 h-3" />
                <span>新建</span>
              </button>
            )}
          </div>

          {creatingFolder && onCreateFolder && (
            <form
              onSubmit={(e) => void handleCreateFolderSubmit(e)}
              className="flex items-center gap-1 px-1 pb-1"
            >
              <input
                type="text"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setCreatingFolder(false);
                    setNewFolderName('');
                  }
                }}
                autoFocus
                maxLength={40}
                disabled={savingFolder}
                placeholder="文件夹名称..."
                className="flex-1 min-w-0 rounded-lg border border-indigo-300 dark:border-indigo-500/50 bg-white dark:bg-slate-800 px-2 py-1 text-xs text-ink-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!newFolderName.trim() || savingFolder}
                className="px-2 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium disabled:opacity-45 shrink-0"
              >
                添加
              </button>
            </form>
          )}

          {/* All Papers Row */}
          <button
            type="button"
            onClick={() => {
              setFolderFilter('all');
              setSidebarOpenMobile(false);
            }}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
              folderFilter === 'all'
                ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-800 dark:text-indigo-200 font-semibold'
                : 'text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800/80'
            }`}
          >
            <span className="flex items-center gap-1.5 truncate">
              <FolderOpen className="w-3.5 h-3.5 shrink-0 opacity-80" />
              <span className="truncate">全部论文</span>
            </span>
            <span className="font-mono text-[10.5px] text-ink-400 dark:text-slate-500 shrink-0">
              {papers.length}
            </span>
          </button>

          {/* Unfiled Drop Target Row */}
          <button
            type="button"
            onClick={() => {
              setFolderFilter('unfiled');
              setSidebarOpenMobile(false);
            }}
            onDragOver={(e) => handleFolderDragOver(e, '__unfiled__')}
            onDragLeave={() => setDragOverFolderKey((k) => (k === '__unfiled__' ? null : k))}
            onDrop={(e) => void handleFolderDrop(e, null)}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-all ${
              dragOverFolderKey === '__unfiled__'
                ? 'bg-indigo-100 dark:bg-indigo-500/30 ring-2 ring-indigo-500 text-indigo-900 dark:text-indigo-100 font-semibold'
                : folderFilter === 'unfiled'
                  ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-800 dark:text-indigo-200 font-semibold'
                  : 'text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800/80'
            }`}
            title="拖拽论文卡片到此处可移出文件夹"
          >
            <span className="flex items-center gap-1.5 truncate">
              <FileText className="w-3.5 h-3.5 shrink-0 opacity-70" />
              <span className="truncate">未分类</span>
            </span>
            <span className="font-mono text-[10.5px] text-ink-400 dark:text-slate-500 shrink-0">
              {unfiledCount}
            </span>
          </button>

          {/* Custom Folder Rows (Drop Targets + Hover Rename/Delete) */}
          {folders.map((folder) => {
            const active = folderFilter === folder.id;
            const isRenaming = renamingFolderId === folder.id;
            const isConfirmingDel = confirmDeleteFolderId === folder.id;
            const isDragTarget = dragOverFolderKey === folder.id;
            const liveCount = papers.filter((p) => p.folder_id === folder.id).length;

            if (isRenaming) {
              return (
                <form
                  key={folder.id}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleRenameFolderSubmit(folder.id);
                  }}
                  className="flex items-center gap-1 px-1 py-0.5"
                >
                  <input
                    type="text"
                    value={renameFolderDraft}
                    onChange={(e) => setRenameFolderDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setRenamingFolderId(null);
                    }}
                    autoFocus
                    maxLength={40}
                    className="flex-1 min-w-0 rounded-md border border-indigo-400 bg-white dark:bg-slate-800 px-2 py-0.5 text-xs text-ink-900 dark:text-slate-100 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="p-1 rounded text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-500/15"
                    title="保存名称"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setRenamingFolderId(null)}
                    className="p-1 rounded text-ink-400 hover:bg-paper-100 dark:hover:bg-slate-800"
                    title="取消"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </form>
              );
            }

            if (isConfirmingDel && onDeleteFolder) {
              return (
                <div
                  key={folder.id}
                  className="rounded-lg border border-rose-200 dark:border-rose-500/40 bg-rose-50/80 dark:bg-rose-950/40 px-2 py-1.5 space-y-1 text-[11px]"
                >
                  <p className="text-rose-900 dark:text-rose-200 leading-snug">
                    删除「{folder.name}」？（其中的 {liveCount} 篇论文将保留在「未分类」）
                  </p>
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteFolderId(null)}
                      className="px-2 py-0.5 rounded text-ink-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-slate-800"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteFolderId(null);
                        void onDeleteFolder(folder.id);
                      }}
                      className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white font-medium"
                    >
                      确认删除
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={folder.id}
                onClick={() => {
                  setFolderFilter(active ? 'all' : folder.id);
                  setSidebarOpenMobile(false);
                }}
                onDragOver={(e) => handleFolderDragOver(e, folder.id)}
                onDragLeave={() => setDragOverFolderKey((k) => (k === folder.id ? null : k))}
                onDrop={(e) => void handleFolderDrop(e, folder.id)}
                className={`group w-full flex items-center justify-between gap-1 px-2.5 py-1.5 rounded-lg text-xs cursor-pointer transition-all ${
                  isDragTarget
                    ? 'bg-indigo-100 dark:bg-indigo-500/30 ring-2 ring-indigo-500 text-indigo-900 dark:text-indigo-100 font-semibold'
                    : active
                      ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-800 dark:text-indigo-200 font-semibold'
                      : 'text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800/80'
                }`}
                title={`拖拽论文卡片到「${folder.name}」即可归类`}
              >
                <span className="flex items-center gap-1.5 min-w-0 flex-1">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      FOLDER_COLOR_DOT[folder.color] ?? 'bg-indigo-500'
                    }`}
                  />
                  <span className="truncate">{folder.name}</span>
                </span>
                <div className="flex items-center gap-0.5 shrink-0">
                  {onRenameFolder && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setRenamingFolderId(folder.id);
                        setRenameFolderDraft(folder.name);
                        setConfirmDeleteFolderId(null);
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-ink-400 hover:text-indigo-600 dark:hover:text-indigo-300 transition-opacity"
                      title="重命名文件夹"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                  )}
                  {onDeleteFolder && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDeleteFolderId(folder.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-ink-400 hover:text-rose-600 dark:hover:text-rose-400 transition-opacity"
                      title="删除文件夹（论文保留在未分类）"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                  <span className="font-mono text-[10.5px] text-ink-400 dark:text-slate-500 ml-0.5">
                    {liveCount}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Section 3: Concise Status Filter Navigation */}
        <div className="pt-3 border-t border-paper-200/80 dark:border-slate-800 space-y-0.5">
          <div className="flex items-center gap-1.5 px-1.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-500 dark:text-slate-400">
            <BookMarked className="w-3 h-3" />
            <span>文库状态</span>
          </div>
          {(
            [
              { id: 'all', label: '全部状态', count: statusCounts.all },
              ...(statusCounts.analyzing > 0
                ? [{ id: 'analyzing' as const, label: '正在解析', count: statusCounts.analyzing }]
                : []),
              { id: 'favorites', label: '我的收藏', count: statusCounts.favorites },
              { id: 'analyzed', label: '已解析', count: statusCounts.analyzed },
              ...(statusCounts.partial > 0
                ? [{ id: 'partial' as const, label: '部分解析', count: statusCounts.partial }]
                : []),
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
                <span className="flex items-center gap-1.5 truncate">
                  {row.id === 'analyzing' && (
                    <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin text-indigo-600 dark:text-indigo-400" />
                  )}
                  {row.id === 'favorites' && (
                    <Star
                      className={`w-3.5 h-3.5 shrink-0 ${
                        active ? 'text-amber-500 fill-amber-500' : 'text-amber-500/85'
                      }`}
                    />
                  )}
                  <span className="truncate">{row.label}</span>
                </span>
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

        {/* Section 4: Collapsible Domain Filter */}
        {domainCounts.length > 0 && (
          <div className="pt-3 border-t border-paper-200/80 dark:border-slate-800 space-y-1">
            <div className="flex items-center justify-between px-1">
              <button
                type="button"
                onClick={() => setDomainsExpanded((v) => !v)}
                className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-ink-500 dark:text-slate-400 hover:text-ink-800 dark:hover:text-slate-200"
              >
                {domainsExpanded || domainFilter !== 'all' ? (
                  <ChevronDown className="w-3 h-3" />
                ) : (
                  <ChevronRight className="w-3 h-3" />
                )}
                <Filter className="w-3 h-3" />
                <span>学科分类</span>
                <span className="font-mono text-[10px] font-normal opacity-75">
                  ({domainCounts.length})
                </span>
              </button>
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
            {(domainsExpanded || domainFilter !== 'all') && (
              <div className="space-y-0.5">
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
        )}

        {/* Section 5: Collapsible Tag Filter */}
        {tagCounts.length > 0 && (
          <div className="pt-3 border-t border-paper-200/80 dark:border-slate-800 space-y-1.5">
            <div className="flex items-center justify-between px-1">
              <button
                type="button"
                onClick={() => setTagsExpanded((v) => !v)}
                className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-ink-500 dark:text-slate-400 hover:text-ink-800 dark:hover:text-slate-200"
              >
                {tagsExpanded || tagFilter ? (
                  <ChevronDown className="w-3 h-3" />
                ) : (
                  <ChevronRight className="w-3 h-3" />
                )}
                <Tag className="w-3 h-3" />
                <span>标签筛选</span>
                <span className="font-mono text-[10px] font-normal opacity-75">
                  ({tagCounts.length})
                </span>
              </button>
              {tagFilter && (
                <button
                  type="button"
                  onClick={() => setTagFilter(null)}
                  className="text-[10.5px] text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  全部
                </button>
              )}
            </div>
            {(tagsExpanded || tagFilter) && (
              <div className="flex flex-wrap gap-1 px-1">
                {tagCounts.map(([tag, count]) => {
                  const active = tagFilter === tag;
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => {
                        setTagFilter(active ? null : tag);
                        setSidebarOpenMobile(false);
                      }}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10.5px] transition-colors ${
                        active
                          ? 'bg-indigo-600 text-white border-indigo-600 font-medium'
                          : 'bg-paper-50 dark:bg-slate-800/80 border-paper-200 dark:border-slate-700 text-ink-700 dark:text-slate-300 hover:border-indigo-300 dark:hover:border-indigo-500/50'
                      }`}
                    >
                      <span className="truncate max-w-[120px]">#{tag}</span>
                      <span
                        className={`font-mono text-[9.5px] ${
                          active ? 'text-indigo-100' : 'text-ink-400 dark:text-slate-500'
                        }`}
                      >
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Sidebar Footer: Slim 1-line link when papers exist, full demo switcher only when empty (#5) */}
      <div className="shrink-0 p-3 border-t border-paper-200 dark:border-slate-800 bg-paper-50/75 dark:bg-slate-900 space-y-2">
        {papers.length > 0 ? (
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => onOpenDemo(selectedDemoId)}
              className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-ink-600 dark:text-slate-300 hover:text-indigo-700 dark:hover:text-indigo-300 transition-colors disabled:opacity-50"
            >
              {busyAction === 'demo' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
              )}
              <span>体验示例论文</span>
            </button>
            {!hasEffectiveKey && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                配置 API Key
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-0.5">
                <span className="text-[10.5px] font-semibold text-ink-600 dark:text-slate-300">
                  免 Key 跨学科示例
                </span>
                <span className="text-[10px] text-ink-400 dark:text-slate-500">3 篇可选</span>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {effectiveDemos.map((demo) => {
                  const active = selectedDemoId === demo.id;
                  return (
                    <button
                      key={demo.id}
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={() => setSelectedDemoId(demo.id)}
                      title={`${demo.title}\n${demo.summary}`}
                      className={`px-1.5 py-1 rounded-lg text-[10.5px] font-medium border truncate transition-colors ${
                        active
                          ? 'bg-indigo-50 dark:bg-indigo-500/20 border-indigo-400 dark:border-indigo-500/60 text-indigo-800 dark:text-indigo-200'
                          : 'bg-white dark:bg-slate-800 border-paper-200 dark:border-slate-700 text-ink-600 dark:text-slate-300 hover:border-paper-300 dark:hover:border-slate-600'
                      }`}
                    >
                      {demo.badge || demo.domain_label}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="button"
              onClick={() => onOpenDemo(selectedDemoId)}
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
                  <span>
                    体验「
                    {effectiveDemos.find((d) => d.id === selectedDemoId)?.badge || '内置示例'}
                    」（免 Key）
                  </span>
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
          </>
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
          <img
            src="/logo.png"
            alt="PaperPrism"
            className="w-8 h-8 rounded-lg object-contain shrink-0"
          />
          <span className="font-serif font-bold text-[15px] tracking-tight text-ink-900 dark:text-slate-100">
            PaperPrism
          </span>
        </div>

        {/* Center: Global Library Search (Ctrl+K) */}
        <div className="flex-1 max-w-md min-w-0">
          <div ref={searchContainerRef} className="relative">
            <Search className="w-3.5 h-3.5 text-ink-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onFocus={() => {
                if (searchQuery.trim()) setSearchOpen(true);
              }}
              onChange={(e) => {
                const next = e.target.value;
                setSearchQuery(next);
                setSearchOpen(Boolean(next.trim()));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  if (searchOpen) {
                    setSearchOpen(false);
                  } else if (searchQuery) {
                    setSearchQuery('');
                  } else {
                    searchInputRef.current?.blur();
                  }
                }
              }}
              placeholder="全局搜索（标题、作者、正文、批注、术语）..."
              className="w-full rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50/90 dark:bg-slate-800/80 pl-8 pr-14 py-1.5 text-xs text-ink-900 dark:text-slate-100 placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 transition-colors"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSearchOpen(false);
                  setSearchResponse(null);
                  setSearchError(null);
                }}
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

            {/* Global Cross-Paper Search Dropdown */}
            {searchOpen && searchQuery.trim() && (
              <div className="absolute left-1/2 -translate-x-1/2 top-full mt-1.5 w-[min(92vw,680px)] max-h-[70vh] flex flex-col rounded-xl border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden z-50">
                {/* Category Filter Tabs */}
                <div className="shrink-0 px-3 py-2 border-b border-paper-200/80 dark:border-slate-800 flex items-center justify-between gap-2 bg-paper-50/70 dark:bg-slate-900/90">
                  <div className="flex items-center gap-1 flex-wrap">
                    {SEARCH_SCOPE_TABS.map((tab) => {
                      const active = searchScope === tab.key;
                      const count = searchResponse?.counts?.[tab.key];
                      return (
                        <button
                          key={tab.key}
                          type="button"
                          onClick={() => setSearchScope(tab.key)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                            active
                              ? 'bg-indigo-600 text-white shadow-sm'
                              : 'text-ink-600 dark:text-slate-300 hover:bg-paper-200/70 dark:hover:bg-slate-800'
                          }`}
                        >
                          <span>{tab.label}</span>
                          {typeof count === 'number' && (
                            <span
                              className={`font-mono text-[10px] px-1 rounded ${
                                active
                                  ? 'bg-white/20 text-white'
                                  : 'bg-paper-200/80 dark:bg-slate-800 text-ink-500 dark:text-slate-400'
                              }`}
                            >
                              {count}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-ink-400 dark:text-slate-500 shrink-0">
                    {searchLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-500" />}
                    {searchResponse && !searchLoading && (
                      <span className="font-mono">
                        {searchResponse.items.length < searchResponse.total
                          ? `显示 ${searchResponse.items.length} / ${searchResponse.total}`
                          : `${searchResponse.total} 条`}
                      </span>
                    )}
                  </div>
                </div>

                {/* Search Results List */}
                <div className="flex-1 overflow-y-auto divide-y divide-paper-100 dark:divide-slate-800/80">
                  {searchError ? (
                    <div className="px-4 py-8 text-center text-xs text-rose-600 dark:text-rose-400">
                      全局搜索失败：{searchError}
                    </div>
                  ) : searchLoading && !searchResponse ? (
                    <div className="px-4 py-8 flex items-center justify-center gap-2 text-xs text-ink-500 dark:text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin text-indigo-500" />
                      <span>正在检索标题、正文、批注与术语...</span>
                    </div>
                  ) : !searchResponse || searchResponse.items.length === 0 ? (
                    <div className="px-4 py-8 text-center space-y-1">
                      <p className="text-xs font-medium text-ink-700 dark:text-slate-200">
                        未在「{SEARCH_SCOPE_TABS.find((t) => t.key === searchScope)?.label}」中找到匹配结果
                      </p>
                      <p className="text-[11px] text-ink-400 dark:text-slate-500">
                        可尝试切换其他分类或缩短关键词
                      </p>
                    </div>
                  ) : (
                    searchResponse.items.map((item, idx) => {
                      const badge = SEARCH_SOURCE_BADGES[item.source_type] ?? SEARCH_SOURCE_BADGES.text;
                      return (
                        <button
                          key={`${item.paper_id}-${item.source_type}-${item.anchor_id ?? item.annotation_id ?? item.term_id ?? idx}`}
                          type="button"
                          onClick={() => {
                            setSearchOpen(false);
                            if (onOpenSearchResult) {
                              onOpenSearchResult(item);
                            } else {
                              onSelectPaper(item.paper_id);
                            }
                          }}
                          className="w-full text-left px-3.5 py-2.5 hover:bg-indigo-50/60 dark:hover:bg-slate-800/90 transition-colors flex flex-col gap-1 group"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold shrink-0 ${badge.cls}`}
                            >
                              {renderSearchSourceIcon(item.source_type)}
                              <span>{badge.label}</span>
                            </span>
                            <span className="text-xs font-semibold text-ink-900 dark:text-slate-100 truncate group-hover:text-indigo-700 dark:group-hover:text-indigo-300">
                              {item.paper_title}
                            </span>
                            {typeof item.page === 'number' && (
                              <span className="ml-auto font-mono text-[10px] px-1.5 py-0.5 rounded bg-paper-100 dark:bg-slate-800 border border-paper-200 dark:border-slate-700 text-ink-500 dark:text-slate-400 shrink-0">
                                P.{item.page}
                              </span>
                            )}
                          </div>
                          {item.snippet && (
                            <p className="text-[11px] leading-relaxed text-ink-600 dark:text-slate-300 line-clamp-2 break-words">
                              {renderHighlightedSnippet(item.snippet, searchResponse.query)}
                            </p>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>

                <div className="shrink-0 px-3 py-1.5 border-t border-paper-200/80 dark:border-slate-800 bg-paper-50/60 dark:bg-slate-900/90 flex items-center justify-between text-[10px] text-ink-400 dark:text-slate-500">
                  <span>点击命中条目直接打开论文并定位页码或面板</span>
                  <span>Esc 关闭</span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: Concurrent Running Badge + Theme + Model Status Pill */}
        <div className="flex items-center gap-2 shrink-0">
          {runningTasks.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setStatusFilter((cur) => (cur === 'analyzing' ? 'all' : 'analyzing'))
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-indigo-200 dark:border-indigo-500/40 bg-indigo-50/90 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-200 text-xs font-semibold hover:bg-indigo-100 dark:hover:bg-indigo-500/30 transition-colors"
              title="点击筛选正在并发解析的论文"
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>{runningTasks.length} 篇解析中</span>
            </button>
          )}

          <ThemeToggle variant="cycle" mode={themeMode} onChange={onChangeTheme} />

          <button
            type="button"
            onClick={onOpenSettings}
            title={`${preset.name}${settings.model ? ` · ${settings.model}` : ''} · 思考:${formatReasoningEffortLabel(
              settings.reasoningEffort
            )}${isEffectiveVisionEnabled(settings) ? ' · 视觉开' : ''}`}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-xs font-medium text-ink-700 dark:text-slate-200 transition-colors"
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                hasEffectiveKey ? 'bg-emerald-500' : 'bg-amber-400'
              }`}
            />
            <KeyRound className="w-3.5 h-3.5 text-ink-500 dark:text-slate-400 shrink-0" />
            <span className="max-w-[160px] truncate hidden sm:inline">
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
          {/* Fixed Top Notification, Concurrent Tasks & Batch Upload Queue Slot */}
          {(runningTasks.length > 0 || batchProgress || errorDiagnostic || noticeMessage) && (
            <div className="shrink-0 px-4 pt-3 space-y-2">
              {runningTasks.length > 0 && (
                <div className="rounded-xl border border-indigo-200/90 dark:border-indigo-500/35 bg-indigo-50/85 dark:bg-indigo-950/45 px-3.5 py-2.5 space-y-2 shadow-sm">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 font-semibold text-indigo-900 dark:text-indigo-100">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 dark:text-indigo-400 shrink-0" />
                      <span>正在并发解析 {runningTasks.length} 篇论文</span>
                    </div>
                    <span className="text-[11px] text-indigo-700/80 dark:text-indigo-300/80">
                      点击任意条目可直达实时进度，互不中断
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
                    {runningTasks.map((t) => {
                      const pct =
                        typeof t.progress === 'number'
                          ? Math.min(100, Math.max(5, Math.round(t.progress)))
                          : 15;
                      return (
                        <div
                          key={t.paperId}
                          onClick={() => onSelectPaper(t.paperId)}
                          className="rounded-lg border border-indigo-200/80 dark:border-indigo-500/30 bg-white/90 dark:bg-slate-900/90 hover:border-indigo-400 dark:hover:border-indigo-400 px-2.5 py-2 cursor-pointer transition-colors space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11.5px] font-semibold text-ink-900 dark:text-slate-100 truncate">
                              {t.paperTitle}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="font-mono text-[10.5px] font-semibold text-indigo-700 dark:text-indigo-300">
                                {pct}%
                              </span>
                              {onStopAnalysis && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onStopAnalysis(t.paperId);
                                  }}
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-rose-50 dark:bg-rose-500/20 hover:bg-rose-100 dark:hover:bg-rose-500/30 border border-rose-200 dark:border-rose-500/40 text-rose-700 dark:text-rose-200 text-[10px] font-semibold"
                                  title="仅停止此论文解析"
                                >
                                  <Square className="w-2.5 h-2.5 fill-current" />
                                  <span>停止</span>
                                </button>
                              )}
                            </div>
                          </div>
                          <div className="h-1 w-full rounded-full bg-indigo-100 dark:bg-indigo-900/70 overflow-hidden">
                            <div
                              className="h-full bg-indigo-600 dark:bg-indigo-400 transition-all duration-300"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[10px] text-ink-500 dark:text-slate-400">
                            <span className="truncate">{t.message}</span>
                            {typeof t.elapsedSec === 'number' && (
                              <span className="font-mono shrink-0">
                                {formatElapsedTime(t.elapsedSec)}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {batchProgress && (
                <div className="rounded-xl border border-indigo-200 dark:border-indigo-500/35 bg-indigo-50/90 dark:bg-indigo-950/50 px-3.5 py-2.5 space-y-1.5 shadow-sm">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2 min-w-0 text-indigo-900 dark:text-indigo-100 font-medium">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 dark:text-indigo-400 shrink-0" />
                      <span className="truncate">
                        {batchProgress.cancelling
                          ? '正在取消剩余批量导入队列...'
                          : `正在导入 ${batchProgress.currentIndex}/${batchProgress.total}：${batchProgress.currentFileName}`}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-[11px] text-indigo-700 dark:text-indigo-300">
                        成功 {batchProgress.succeeded}
                        {batchProgress.failed > 0 ? ` · 失败 ${batchProgress.failed}` : ''}
                      </span>
                      {onCancelBatchQueue && !batchProgress.cancelling && (
                        <button
                          type="button"
                          onClick={onCancelBatchQueue}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-500/20 hover:bg-rose-100 dark:hover:bg-rose-500/30 border border-rose-200 dark:border-rose-500/40 text-rose-700 dark:text-rose-200 text-[11px] font-semibold transition-colors"
                        >
                          <Square className="w-2.5 h-2.5 fill-current" />
                          <span>取消剩余队列</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-indigo-200/70 dark:bg-indigo-900/80 overflow-hidden">
                    <div
                      className="h-full bg-indigo-600 dark:bg-indigo-400 transition-all duration-300"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(
                            ((batchProgress.succeeded + batchProgress.failed) /
                              Math.max(1, batchProgress.total)) *
                              100
                          )
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              )}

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
              {onStartBatchAnalysis && hasEffectiveKey && unanalyzedVisibleIds.length >= 2 && (
                <button
                  type="button"
                  onClick={() => onStartBatchAnalysis(unanalyzedVisibleIds)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold shadow-sm transition-colors"
                  title="同时并发解析当前列表中的未完成论文"
                >
                  <Zap className="w-3 h-3" />
                  <span>并发解析 ({unanalyzedVisibleIds.length})</span>
                </button>
              )}

              {papers.length > 0 && (onBatchMoveToFolder || onBatchDeletePapers) && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectMode((v) => {
                      const next = !v;
                      if (!next) {
                        setSelectedPaperIds(new Set());
                        setConfirmBulkDelete(false);
                        setBulkFolderMenuOpen(false);
                      }
                      return next;
                    });
                  }}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                    selectMode
                      ? 'bg-indigo-50 dark:bg-indigo-500/20 border-indigo-300 dark:border-indigo-500/50 text-indigo-700 dark:text-indigo-200'
                      : 'bg-white dark:bg-slate-900 border-paper-200 dark:border-slate-700 text-ink-600 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800'
                  }`}
                  title="批量移动论文到文件夹或批量删除"
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  <span>{selectMode ? '退出批量' : '批量管理'}</span>
                </button>
              )}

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

          {/* Multi-Select Bulk Action Bar (#8.5) */}
          {selectMode && (
            <div className="shrink-0 px-4 py-2 bg-indigo-50/80 dark:bg-indigo-950/40 border-b border-indigo-200/80 dark:border-indigo-500/30 flex items-center justify-between flex-wrap gap-2 text-xs">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleToggleSelectAllVisible}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-500/40 text-[11.5px] font-medium text-indigo-800 dark:text-indigo-200 hover:bg-indigo-50 dark:hover:bg-slate-800 transition-colors"
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  <span>
                    {filteredPapers.length > 0 &&
                    filteredPapers.every((p) => selectedPaperIds.has(p.id))
                      ? '取消全选'
                      : '全选当前'}
                  </span>
                </button>
                <span className="text-[11.5px] font-semibold text-indigo-900 dark:text-indigo-200">
                  已选 <span className="font-mono">{selectedPaperIds.size}</span> 篇
                </span>
              </div>

              <div className="flex items-center gap-2">
                {onBatchMoveToFolder && (
                  <div ref={bulkFolderMenuRef} className="relative">
                    <button
                      type="button"
                      disabled={selectedPaperIds.size === 0 || bulkBusy}
                      onClick={() => setBulkFolderMenuOpen((v) => !v)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-paper-300 dark:border-slate-700 text-[11.5px] font-medium text-ink-800 dark:text-slate-200 hover:border-indigo-400 disabled:opacity-45 transition-colors"
                    >
                      <FolderInput className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                      <span>移入文件夹</span>
                      <ChevronDown className="w-3 h-3 opacity-70" />
                    </button>
                    {bulkFolderMenuOpen && (
                      <div className="absolute right-0 top-full mt-1.5 z-40 w-48 rounded-xl border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-1.5 space-y-0.5 text-xs">
                        <button
                          type="button"
                          onClick={async () => {
                            const ids = Array.from(selectedPaperIds);
                            setBulkFolderMenuOpen(false);
                            setBulkBusy(true);
                            try {
                              await onBatchMoveToFolder(ids, null);
                              setSelectedPaperIds(new Set());
                            } finally {
                              setBulkBusy(false);
                            }
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg text-ink-700 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-800"
                        >
                          未分类（移出文件夹）
                        </button>
                        {folders.map((folder) => (
                          <button
                            key={folder.id}
                            type="button"
                            onClick={async () => {
                              const ids = Array.from(selectedPaperIds);
                              setBulkFolderMenuOpen(false);
                              setBulkBusy(true);
                              try {
                                await onBatchMoveToFolder(ids, folder.id);
                                setSelectedPaperIds(new Set());
                              } finally {
                                setBulkBusy(false);
                              }
                            }}
                            className="w-full text-left px-2.5 py-1.5 rounded-lg text-ink-700 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-800 flex items-center gap-1.5"
                          >
                            <Folder className="w-3 h-3 opacity-75 shrink-0" />
                            <span className="truncate">{folder.name}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {onBatchDeletePapers &&
                  (confirmBulkDelete ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={bulkBusy}
                        onClick={async () => {
                          const ids = Array.from(selectedPaperIds);
                          setBulkBusy(true);
                          try {
                            await onBatchDeletePapers(ids);
                            setSelectedPaperIds(new Set());
                            setConfirmBulkDelete(false);
                            setSelectMode(false);
                          } finally {
                            setBulkBusy(false);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11.5px] font-semibold disabled:opacity-50"
                      >
                        {bulkBusy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Trash2 className="w-3 h-3" />
                        )}
                        <span>确认删除 {selectedPaperIds.size} 篇</span>
                      </button>
                      <button
                        type="button"
                        disabled={bulkBusy}
                        onClick={() => setConfirmBulkDelete(false)}
                        className="px-2 py-1 rounded-lg text-[11px] text-ink-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-slate-800"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={selectedPaperIds.size === 0 || bulkBusy}
                      onClick={() => setConfirmBulkDelete(true)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 text-[11.5px] font-medium disabled:opacity-45 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>批量删除</span>
                    </button>
                  ))}

                <button
                  type="button"
                  onClick={() => {
                    setSelectMode(false);
                    setSelectedPaperIds(new Set());
                    setConfirmBulkDelete(false);
                    setBulkFolderMenuOpen(false);
                  }}
                  className="px-2 py-1 rounded-lg text-[11.5px] text-ink-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-slate-800 transition-colors"
                >
                  退出
                </button>
              </div>
            </div>
          )}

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
                      <img
                        src="/logo.png"
                        alt="PaperPrism"
                        className="w-4 h-4 rounded object-contain shrink-0"
                      />
                      <span>欢迎使用 PaperPrism 多学科科研工作台</span>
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

                  {/* 3 Cross-disciplinary Zero-Key Demo Cards */}
                  <div className="space-y-2 pt-1">
                    <div className="text-[11px] font-semibold text-ink-600 dark:text-slate-300 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                      <span>免 API Key 一键体验跨学科内置示例</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {effectiveDemos.map((demo) => {
                        const prof = getDomainProfile(demo.domain);
                        return (
                          <button
                            key={demo.id}
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={() => onOpenDemo(demo.id)}
                            className="text-left rounded-xl border border-paper-200 dark:border-slate-700/90 bg-paper-50/75 dark:bg-slate-800/70 hover:border-indigo-400 dark:hover:border-indigo-500/70 hover:bg-indigo-50/40 dark:hover:bg-indigo-500/10 p-2.5 space-y-1 transition-all disabled:opacity-50"
                          >
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium ${prof.badgeCls}`}
                            >
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{ backgroundColor: prof.dotColor }}
                              />
                              {demo.badge || demo.domain_label}
                            </span>
                            <div className="text-[11.5px] font-semibold text-ink-900 dark:text-slate-100 line-clamp-1">
                              {demo.title}
                            </div>
                            <div className="text-[10.5px] text-ink-500 dark:text-slate-400 line-clamp-2 leading-snug">
                              {demo.summary}
                            </div>
                          </button>
                        );
                      })}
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
                      <span>选择本地 PDF（支持多选）</span>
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
                  const task = analysisTasksByPaperId?.[item.id];
                  const isRunning = Boolean(task?.running || item.active_stage);
                  const runningPct =
                    typeof task?.progress === 'number'
                      ? Math.min(100, Math.max(5, Math.round(task.progress)))
                      : typeof item.active_progress === 'number'
                        ? Math.min(100, Math.max(5, Math.round(item.active_progress)))
                        : 15;
                  const runningMsg = task?.message || item.active_message || '正在后台解析...';
                  const bucket = getPaperStatusBucket(item);
                  const isSelected = selectedPaperIds.has(item.id);
                  const paperFolder = item.folder_id ? folderById.get(item.folder_id) ?? null : null;

                  return (
                    <div
                      key={item.id}
                      draggable={!selectMode && Boolean(onMovePaperToFolder)}
                      onDragStart={(e) => {
                        if (selectMode) return;
                        e.dataTransfer.setData(PAPER_DRAG_MIME, item.id);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onClick={() => {
                        if (selectMode) togglePaperSelection(item.id);
                        else onSelectPaper(item.id);
                      }}
                      className={`group rounded-xl border bg-white dark:bg-slate-900 hover:shadow-md transition-all p-3.5 cursor-pointer flex flex-col justify-between gap-3 ${
                        isSelected
                          ? 'border-indigo-500 dark:border-indigo-400 ring-2 ring-indigo-500/25 bg-indigo-50/25 dark:bg-indigo-950/25'
                          : isRunning
                            ? 'border-indigo-300 dark:border-indigo-500/60 ring-1 ring-indigo-400/20'
                            : 'border-paper-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-500/60'
                      }`}
                    >
                      <div className="space-y-2 min-w-0">
                        {/* Top Badges & Favorite / Folder / Tag / Delete Actions */}
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center flex-wrap gap-1.5 min-w-0">
                            {selectMode && (
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => togglePaperSelection(item.id)}
                                onClick={(e) => e.stopPropagation()}
                                className="rounded border-paper-300 dark:border-slate-600 text-indigo-600 focus:ring-indigo-500 shrink-0"
                                aria-label={`选择 ${item.title || item.filename}`}
                              />
                            )}
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium whitespace-nowrap ${domainProfile.badgeCls}`}
                            >
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{ backgroundColor: domainProfile.dotColor }}
                              />
                              {domainProfile.shortLabel}
                            </span>
                            {paperFolder && (
                              <span
                                onClick={(e) => {
                                  if (selectMode) return;
                                  e.stopPropagation();
                                  setFolderFilter(paperFolder.id);
                                }}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 text-[10px] font-medium text-ink-600 dark:text-slate-300 max-w-[110px] truncate"
                                title={`文件夹：${paperFolder.name}`}
                              >
                                <Folder className="w-2.5 h-2.5 shrink-0 opacity-75" />
                                <span className="truncate">{paperFolder.name}</span>
                              </span>
                            )}
                            {typeBadge && (
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-medium whitespace-nowrap ${typeBadge.cls}`}
                              >
                                {typeBadge.label}
                              </span>
                            )}
                            {item.is_scanned && (
                              <span
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border text-[10px] font-medium whitespace-nowrap bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-200/80 dark:border-sky-500/35"
                                title="扫描版 PDF（支持视觉直读）"
                              >
                                <ScanEye className="w-2.5 h-2.5" />
                                <span>视觉直读</span>
                              </span>
                            )}
                          </div>

                          {!selectMode && (
                          <div className="flex items-center gap-0.5 shrink-0 relative">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleFavorite(item.id, !item.is_favorite);
                              }}
                              className={`p-1 rounded-md transition-all ${
                                item.is_favorite
                                  ? 'text-amber-500 hover:bg-amber-50 dark:hover:bg-amber-500/15'
                                  : 'text-ink-400 dark:text-slate-500 hover:text-amber-500 hover:bg-paper-100 dark:hover:bg-slate-800 opacity-0 group-hover:opacity-100 focus:opacity-100'
                              }`}
                              title={item.is_favorite ? '取消收藏' : '收藏论文'}
                            >
                              <Star
                                className={`w-3.5 h-3.5 ${item.is_favorite ? 'fill-current' : ''}`}
                              />
                            </button>

                            {onMovePaperToFolder && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setTagEditorPaperId(null);
                                  setFolderMenuPaperId((cur) => (cur === item.id ? null : item.id));
                                }}
                                className={`p-1 rounded-md transition-all ${
                                  folderMenuPaperId === item.id
                                    ? 'text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-500/20'
                                    : 'text-ink-400 dark:text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-paper-100 dark:hover:bg-slate-800 opacity-0 group-hover:opacity-100 focus:opacity-100'
                                }`}
                                title="移入文件夹"
                              >
                                <FolderInput className="w-3.5 h-3.5" />
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setFolderMenuPaperId(null);
                                setNewTagDraft('');
                                setTagEditorPaperId((cur) => (cur === item.id ? null : item.id));
                              }}
                              className={`p-1 rounded-md transition-all ${
                                tagEditorPaperId === item.id
                                  ? 'text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-500/20'
                                  : 'text-ink-400 dark:text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-paper-100 dark:hover:bg-slate-800 opacity-0 group-hover:opacity-100 focus:opacity-100'
                              }`}
                              title="管理标签"
                            >
                              <Tag className="w-3.5 h-3.5" />
                            </button>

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

                            {renderTagPopover(item)}
                            {renderFolderMovePopover(item)}
                          </div>
                          )}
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

                        {/* Tag Pills Row */}
                        {((item.tags && item.tags.length > 0) || tagEditorPaperId === item.id) && (
                          <div className="flex items-center flex-wrap gap-1 pt-0.5">
                            {(item.tags ?? []).map((tag) => (
                              <span
                                key={tag}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setTagFilter(tagFilter === tag ? null : tag);
                                }}
                                className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] border transition-colors ${
                                  tagFilter === tag
                                    ? 'bg-indigo-600 text-white border-indigo-600'
                                    : 'bg-paper-50 dark:bg-slate-800 border-paper-200 dark:border-slate-700 text-ink-600 dark:text-slate-300 hover:border-indigo-300'
                                }`}
                                title={`点击按标签 #${tag} 筛选`}
                              >
                                <span>#{tag}</span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleRemoveTagFromPaper(item, tag);
                                  }}
                                  className="ml-0.5 opacity-60 hover:opacity-100 hover:text-rose-500"
                                  aria-label={`移除标签 ${tag}`}
                                >
                                  <X className="w-2.5 h-2.5" />
                                </button>
                              </span>
                            ))}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setNewTagDraft('');
                                setTagEditorPaperId(item.id);
                              }}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full border border-dashed border-paper-300 dark:border-slate-700 text-[10px] text-ink-400 dark:text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 hover:border-indigo-300 transition-colors"
                              title="添加标签"
                            >
                              <Plus className="w-2.5 h-2.5" />
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Live Concurrent Analysis Progress Bar (if running) */}
                      {isRunning && (
                        <div className="space-y-1">
                          <div className="h-1.5 w-full rounded-full bg-indigo-100 dark:bg-indigo-900/60 overflow-hidden">
                            <div
                              className="h-full bg-indigo-600 dark:bg-indigo-400 transition-all duration-300"
                              style={{ width: `${runningPct}%` }}
                            />
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[10.5px] text-indigo-700/90 dark:text-indigo-300/90">
                            <span className="truncate">{runningMsg}</span>
                            {typeof task?.elapsedSec === 'number' && (
                              <span className="font-mono shrink-0">
                                {formatElapsedTime(task.elapsedSec)}
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Bottom Meta Bar */}
                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-paper-100 dark:border-slate-800/90 text-[11px] text-ink-500 dark:text-slate-400">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {renderStatusPill(item)}
                          <span className="text-[10.5px] text-ink-400 dark:text-slate-500 whitespace-nowrap">
                            {item.page_count} 页
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isRunning && onStopAnalysis ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onStopAnalysis(item.id);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-500/20 hover:bg-rose-100 dark:hover:bg-rose-500/30 border border-rose-200 dark:border-rose-500/40 text-rose-700 dark:text-rose-200 text-[10.5px] font-semibold transition-colors"
                              title="仅停止此论文的解析"
                            >
                              <Square className="w-2.5 h-2.5 fill-current" />
                              <span>停止</span>
                            </button>
                          ) : !isRunning && bucket !== 'analyzed' && onStartAnalysis ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onStartAnalysis(item.id);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-500/20 hover:bg-indigo-100 dark:hover:bg-indigo-500/30 border border-indigo-200 dark:border-indigo-500/40 text-indigo-700 dark:text-indigo-200 text-[10.5px] font-semibold transition-colors"
                              title={
                                bucket === 'partial'
                                  ? '后台并发续传此论文解析'
                                  : '后台并发开始解析此论文'
                              }
                            >
                              <Play className="w-2.5 h-2.5 fill-current" />
                              <span>{bucket === 'partial' ? '续传' : '开始解析'}</span>
                            </button>
                          ) : (
                            <div className="flex items-center gap-1 text-[10.5px] text-ink-400 dark:text-slate-500 whitespace-nowrap">
                              <Clock className="w-3 h-3" />
                              <span>{formatCompactDate(item.updated_at || item.created_at)}</span>
                            </div>
                          )}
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
                        <th className="py-2 pl-2 pr-3 w-24 text-right" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-paper-100 dark:divide-slate-800/80 text-xs">
                      {filteredPapers.map((item) => {
                        const domainProfile = getDomainProfile(item.domain);
                        const typeLabel = item.paper_type
                          ? PAPER_TYPE_LABELS[item.paper_type]?.label || item.paper_type
                          : null;
                        const source = resolvePaperSourceDisplay(item);
                        const isSelected = selectedPaperIds.has(item.id);
                        const paperFolder = item.folder_id
                          ? folderById.get(item.folder_id) ?? null
                          : null;
                        return (
                          <tr
                            key={item.id}
                            draggable={!selectMode && Boolean(onMovePaperToFolder)}
                            onDragStart={(e) => {
                              if (selectMode) return;
                              e.dataTransfer.setData(PAPER_DRAG_MIME, item.id);
                              e.dataTransfer.effectAllowed = 'move';
                            }}
                            onClick={() => {
                              if (selectMode) togglePaperSelection(item.id);
                              else onSelectPaper(item.id);
                            }}
                            className={`group cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-indigo-50/70 dark:bg-indigo-950/35'
                                : 'hover:bg-indigo-50/45 dark:hover:bg-slate-800/75'
                            }`}
                          >
                            <td className="py-2 pl-3.5 pr-2 max-w-[380px]">
                              <div className="flex items-center gap-2 min-w-0">
                                {selectMode ? (
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    onChange={() => togglePaperSelection(item.id)}
                                    onClick={(e) => e.stopPropagation()}
                                    className="rounded border-paper-300 dark:border-slate-600 text-indigo-600 focus:ring-indigo-500 shrink-0"
                                    aria-label={`选择 ${item.title || item.filename}`}
                                  />
                                ) : (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onToggleFavorite(item.id, !item.is_favorite);
                                    }}
                                    className={`p-0.5 rounded shrink-0 transition-colors ${
                                      item.is_favorite
                                        ? 'text-amber-500'
                                        : 'text-ink-300 dark:text-slate-600 hover:text-amber-500'
                                    }`}
                                    title={item.is_favorite ? '取消收藏' : '收藏论文'}
                                  >
                                    <Star
                                      className={`w-3.5 h-3.5 ${item.is_favorite ? 'fill-current' : ''}`}
                                    />
                                  </button>
                                )}
                                <FileText className="w-3.5 h-3.5 text-ink-400 dark:text-slate-500 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 shrink-0" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="font-medium text-ink-900 dark:text-slate-100 group-hover:text-indigo-700 dark:group-hover:text-indigo-300 truncate">
                                      {item.title || item.filename}
                                    </span>
                                    {paperFolder && (
                                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 text-[9.5px] font-medium text-ink-600 dark:text-slate-300 shrink-0 max-w-[96px] truncate">
                                        <Folder className="w-2.5 h-2.5 shrink-0 opacity-75" />
                                        <span className="truncate">{paperFolder.name}</span>
                                      </span>
                                    )}
                                    {item.is_scanned && (
                                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border text-[9.5px] font-medium whitespace-nowrap bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-200/80 dark:border-sky-500/35 shrink-0">
                                        <ScanEye className="w-2.5 h-2.5" />
                                        <span>视觉直读</span>
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                                    <span className="text-[10.5px] font-mono text-ink-400 dark:text-slate-500 truncate">
                                      {source ? source.label : item.filename}
                                    </span>
                                    {(item.tags ?? []).map((tag) => (
                                      <span
                                        key={tag}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setTagFilter(tagFilter === tag ? null : tag);
                                        }}
                                        className="px-1.5 py-0 rounded-full bg-paper-100 dark:bg-slate-800 border border-paper-200 dark:border-slate-700 text-[9.5px] text-ink-600 dark:text-slate-300"
                                      >
                                        #{tag}
                                      </span>
                                    ))}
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
                            <td className="py-2 pl-2 pr-3 text-right relative">
                              {!selectMode && (
                              <div className="inline-flex items-center gap-0.5">
                                {(() => {
                                  const rowTask = analysisTasksByPaperId?.[item.id];
                                  const rowRunning = Boolean(rowTask?.running || item.active_stage);
                                  const rowBucket = getPaperStatusBucket(item);
                                  if (rowRunning && onStopAnalysis) {
                                    return (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onStopAnalysis(item.id);
                                        }}
                                        className="p-1 rounded-md text-rose-600 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-500/20 transition-colors"
                                        title="仅停止此论文解析"
                                      >
                                        <Square className="w-3 h-3 fill-current" />
                                      </button>
                                    );
                                  }
                                  if (!rowRunning && rowBucket !== 'analyzed' && onStartAnalysis) {
                                    return (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onStartAnalysis(item.id);
                                        }}
                                        className="p-1 rounded-md text-indigo-600 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-500/20 transition-colors"
                                        title={rowBucket === 'partial' ? '续传解析' : '并发开始解析'}
                                      >
                                        <Play className="w-3 h-3 fill-current" />
                                      </button>
                                    );
                                  }
                                  return null;
                                })()}
                                {onMovePaperToFolder && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setTagEditorPaperId(null);
                                      setFolderMenuPaperId((cur) =>
                                        cur === item.id ? null : item.id
                                      );
                                    }}
                                    className="p-1 rounded-md text-ink-400 dark:text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-paper-100 dark:hover:bg-slate-800 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-all"
                                    title="移入文件夹"
                                  >
                                    <FolderInput className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setFolderMenuPaperId(null);
                                    setNewTagDraft('');
                                    setTagEditorPaperId((cur) =>
                                      cur === item.id ? null : item.id
                                    );
                                  }}
                                  className="p-1 rounded-md text-ink-400 dark:text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-paper-100 dark:hover:bg-slate-800 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-all"
                                  title="管理标签"
                                >
                                  <Tag className="w-3.5 h-3.5" />
                                </button>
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
                              </div>
                              )}
                              {renderTagPopover(item)}
                              {renderFolderMovePopover(item)}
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
