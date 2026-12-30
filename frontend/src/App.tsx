import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Coins,
  FileUp,
  GripHorizontal,
  KeyRound,
  LayoutPanelTop,
  Loader2,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  RefreshCw,
  ScanEye,
  StickyNote,
  X,
} from 'lucide-react';
import type {
  AccountBalanceResponse,
  ActiveHighlight,
  ActualSpentInfo,
  AnalysisStageState,
  ArchNode,
  BatchUploadProgress,
  ChatAnchor,
  DemoPaperOption,
  DomainPreset,
  ErrorDiagnostic,
  EstimateResponse,
  EvidenceAnchor,
  ExplainSelectionMode,
  GlossaryTerm,
  GraphDisplaySettings,
  HealthResponse,
  InnovationItem,
  InteractionUsageStats,
  LlmSettings,
  PaperAnalysisResult,
  PaperAnalysisTaskState,
  PaperAnnotation,
  PaperAnnotationCreateRequest,
  PaperAnnotationUpdateRequest,
  PaperDetailResponse,
  PaperFolder,
  PaperListItem,
  PaperUploadResponse,
  PartialPaperAnalysis,
  RevisePaperRequest,
  RevisePaperResponse,
  RevisionMode,
  RevisionTarget,
} from './types';
import {
  analyzePaperStream,
  batchAssignPaperFolder,
  cancelPaperAnalysis,
  createFolder,
  createPaperAnnotation,
  deleteFolder,
  deletePaper,
  deletePaperAnnotation,
  estimatePaperCost,
  fetchAccountBalance,
  getHealth,
  getPaperAnnotations,
  getPaperDetail,
  getPaperPdfUrl,
  importPaperByUrl,
  listActiveAnalysisTasks,
  listDemoPapers,
  listFolders,
  listPapers,
  normalizeErrorDiagnostic,
  openDemoPaper,
  revisePaper,
  setPaperSurveyMode,
  undoPaperRevision,
  updateFolder,
  updatePaperAnnotation,
  updatePaperMeta,
  uploadPaper,
} from './lib/api';
import {
  formatProviderModelLabel,
  formatReasoningEffortLabel,
  hydrateSettingsFromSecureStorage,
  isEffectiveVisionEnabled,
  loadDefaultDomainPreset,
  loadGraphSettings,
  loadLlmSettings,
  readMigratedStorageItem,
  saveDefaultDomainPreset,
  saveGraphSettings,
  saveLlmSettings,
} from './lib/settings';
import {
  DOMAIN_PRESET_OPTIONS,
  getEffectiveUiProfile,
  isSurveyPaperType,
} from './lib/domainProfiles';
import { useTheme } from './lib/theme';
import { downloadPaperMarkdown, generateBibTeX } from './lib/exportMarkdown';
import { HomePage } from './components/HomePage';
import { formatElapsedTime, TopBar } from './components/TopBar';
import { HistoryDrawer } from './components/HistoryDrawer';
import { DeletePaperModal } from './components/DeletePaperModal';
import { ErrorDiagnosticBanner } from './components/ErrorDiagnosticBanner';
import { ContextMenu, copyTextReliable } from './components/ContextMenu';
import type { ExternalPdfExplainRequest } from './components/PdfViewer';
import type { PendingSnipImage } from './components/PaperChatPanel';
import type { SettingsTab } from './components/SettingsModal';

const PdfViewer = lazy(() =>
  import('./components/PdfViewer').then((m) => ({ default: m.PdfViewer }))
);
const SummaryBanner = lazy(() =>
  import('./components/SummaryBanner').then((m) => ({ default: m.SummaryBanner }))
);
const ArchGraph = lazy(() =>
  import('./components/ArchGraph').then((m) => ({ default: m.ArchGraph }))
);
const InnovationPanel = lazy(() =>
  import('./components/InnovationPanel').then((m) => ({ default: m.InnovationPanel }))
);
const TermDrawer = lazy(() =>
  import('./components/TermDrawer').then((m) => ({ default: m.TermDrawer }))
);
const PaperChatPanel = lazy(() =>
  import('./components/PaperChatPanel').then((m) => ({ default: m.PaperChatPanel }))
);
const AnnotationPanel = lazy(() =>
  import('./components/AnnotationPanel').then((m) => ({ default: m.AnnotationPanel }))
);
const SettingsModal = lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const RevisionModal = lazy(() =>
  import('./components/RevisionModal').then((m) => ({ default: m.RevisionModal }))
);

function WorkbenchPaneSkeleton({ label }: { label: string }) {
  return (
    <div className="h-full w-full flex flex-col items-center justify-center gap-2.5 bg-paper-50/70 dark:bg-slate-950 text-ink-500 dark:text-slate-400 text-xs p-6">
      <Loader2 className="w-5 h-5 animate-spin text-indigo-600 dark:text-indigo-400" />
      <span>{label}</span>
    </div>
  );
}

function formatEstimatedCostText(est: EstimateResponse): string {
  const parts: string[] = [];
  if (typeof est.estimated_cost_usd === 'number' && Number.isFinite(est.estimated_cost_usd)) {
    parts.push(
      est.estimated_cost_usd < 0.01
        ? `$${est.estimated_cost_usd.toFixed(4)}`
        : `$${est.estimated_cost_usd.toFixed(3)}`
    );
  }
  if (typeof est.estimated_cost_cny === 'number' && Number.isFinite(est.estimated_cost_cny)) {
    parts.push(
      est.estimated_cost_cny < 0.01
        ? `¥${est.estimated_cost_cny.toFixed(4)}`
        : `¥${est.estimated_cost_cny.toFixed(3)}`
    );
  }
  return parts.length > 0 ? parts.join(' / ') : '未知模型单价（仅展示 Token 估算）';
}

const INITIAL_STAGE: AnalysisStageState = {
  running: false,
  stage: '',
  message: '',
  progress: undefined,
  startedAt: null,
  elapsedSec: 0,
  error: null,
  stoppedManually: false,
};

const EMPTY_PARTIAL: PartialPaperAnalysis = {};
const AUTO_ANALYZE_MULTI_STORAGE_KEY = 'paperprism_auto_analyze_multi_v1';
const LEGACY_AUTO_ANALYZE_MULTI_STORAGE_KEY = 'paperlens_auto_analyze_multi_v1';
const PDF_COLLAPSED_STORAGE_KEY = 'paperprism_pdf_collapsed';
const LEGACY_PDF_COLLAPSED_STORAGE_KEY = 'paperlens_pdf_collapsed';
const SUMMARY_COLLAPSED_STORAGE_KEY = 'paperprism_summary_collapsed';
const LEGACY_SUMMARY_COLLAPSED_STORAGE_KEY = 'paperlens_summary_collapsed';
const LAST_PAGE_STORAGE_PREFIX = 'paperprism_last_page_';
const LEGACY_LAST_PAGE_STORAGE_PREFIX = 'paperlens_last_page_';

function loadBoolPref(key: string, legacyKey: string, defaultVal = false): boolean {
  try {
    const raw = readMigratedStorageItem(key, legacyKey);
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // Ignore storage errors
  }
  return defaultVal;
}

function saveBoolPref(key: string, val: boolean): void {
  try {
    window.localStorage.setItem(key, val ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}

function loadPaperLastPage(paperId: string): number {
  try {
    const raw = readMigratedStorageItem(
      `${LAST_PAGE_STORAGE_PREFIX}${paperId}`,
      `${LEGACY_LAST_PAGE_STORAGE_PREFIX}${paperId}`
    );
    if (!raw) return 1;
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 1) return parsed;
  } catch {
    // Ignore storage errors
  }
  return 1;
}

function savePaperLastPage(paperId: string, page: number): void {
  if (!paperId || !Number.isFinite(page) || page < 1) return;
  try {
    window.localStorage.setItem(`${LAST_PAGE_STORAGE_PREFIX}${paperId}`, String(Math.floor(page)));
  } catch {
    // Ignore storage errors
  }
}

const LAYOUT_STORAGE_KEY = 'paperprism_pane_layout_v1';
const LEGACY_LAYOUT_STORAGE_KEY = 'paperlens_pane_layout_v1';
const DEFAULT_PDF_WIDTH_PCT = 43;
const DEFAULT_DRAWER_WIDTH_PX = 310;

function loadLayoutPrefs(): { pdfWidthPct: number; drawerWidth: number } {
  try {
    const raw = readMigratedStorageItem(LAYOUT_STORAGE_KEY, LEGACY_LAYOUT_STORAGE_KEY);
    if (!raw) {
      return { pdfWidthPct: DEFAULT_PDF_WIDTH_PCT, drawerWidth: DEFAULT_DRAWER_WIDTH_PX };
    }
    const parsed = JSON.parse(raw) as { pdfWidthPct?: number; drawerWidth?: number };
    const pdfWidthPct =
      typeof parsed.pdfWidthPct === 'number'
        ? Math.min(68, Math.max(22, parsed.pdfWidthPct))
        : DEFAULT_PDF_WIDTH_PCT;
    const drawerWidth =
      typeof parsed.drawerWidth === 'number'
        ? Math.min(520, Math.max(240, parsed.drawerWidth))
        : DEFAULT_DRAWER_WIDTH_PX;
    return { pdfWidthPct, drawerWidth };
  } catch {
    return { pdfWidthPct: DEFAULT_PDF_WIDTH_PCT, drawerWidth: DEFAULT_DRAWER_WIDTH_PX };
  }
}

function saveLayoutPrefs(pdfWidthPct: number, drawerWidth: number): void {
  try {
    window.localStorage.setItem(
      LAYOUT_STORAGE_KEY,
      JSON.stringify({ pdfWidthPct, drawerWidth })
    );
  } catch {
    // Ignore storage errors
  }
}

export default function App() {
  const { themeMode, isDark, setThemeMode } = useTheme();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [settings, setSettings] = useState<LlmSettings>(() => loadLlmSettings());
  const [graphSettings, setGraphSettings] = useState<GraphDisplaySettings>(() =>
    loadGraphSettings()
  );
  const [domainPreset, setDomainPreset] = useState<DomainPreset>(() => loadDefaultDomainPreset());
  const [importSurveyMode, setImportSurveyMode] = useState(false);
  const [autoAnalyzeMulti, setAutoAnalyzeMulti] = useState<boolean>(() => {
    try {
      const raw = readMigratedStorageItem(
        AUTO_ANALYZE_MULTI_STORAGE_KEY,
        LEGACY_AUTO_ANALYZE_MULTI_STORAGE_KEY
      );
      return raw === null ? true : raw === '1';
    } catch {
      return true;
    }
  });
  const [togglingSurveyMode, setTogglingSurveyMode] = useState(false);
  const [reanalyzeSurveyMode, setReanalyzeSurveyMode] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('model');
  const [reanalyzeConfirmOpen, setReanalyzeConfirmOpen] = useState(false);
  const [incompletePromptOpen, setIncompletePromptOpen] = useState(false);
  const [cachedBalance, setCachedBalance] = useState<AccountBalanceResponse | null>(null);
  const [actualSpent, setActualSpent] = useState<ActualSpentInfo | null>(null);
  const [workbenchToast, setWorkbenchToast] = useState<{
    type: 'ok' | 'err';
    text: string;
    actionLabel?: string;
    onAction?: () => void;
  } | null>(null);
  const [windowFileDragOver, setWindowFileDragOver] = useState(false);

  const [papers, setPapers] = useState<PaperListItem[]>([]);
  const [folders, setFolders] = useState<PaperFolder[]>([]);
  const [demoOptions, setDemoOptions] = useState<DemoPaperOption[]>([]);
  const [loadingPapers, setLoadingPapers] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<BatchUploadProgress | null>(null);

  const [activePaperDetail, setActivePaperDetail] = useState<PaperDetailResponse | null>(null);
  const [analysisTasksByPaperId, setAnalysisTasksByPaperId] = useState<
    Record<string, PaperAnalysisTaskState>
  >({});
  const [rightPaneTab, setRightPaneTab] = useState<'reading' | 'chat' | 'annotations'>('reading');
  const [pdfCollapsed, setPdfCollapsed] = useState<boolean>(() =>
    loadBoolPref(PDF_COLLAPSED_STORAGE_KEY, LEGACY_PDF_COLLAPSED_STORAGE_KEY, false)
  );
  const [summaryCollapsed, setSummaryCollapsed] = useState<boolean>(() =>
    loadBoolPref(SUMMARY_COLLAPSED_STORAGE_KEY, LEGACY_SUMMARY_COLLAPSED_STORAGE_KEY, false)
  );
  const [pendingSnipImage, setPendingSnipImage] = useState<PendingSnipImage | null>(null);
  const [annotations, setAnnotations] = useState<PaperAnnotation[]>([]);
  const [loadingAnnotations, setLoadingAnnotations] = useState(false);
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);

  const [externalPdfExplainRequest, setExternalPdfExplainRequest] =
    useState<ExternalPdfExplainRequest | null>(null);

  const [longPaperEstimateModal, setLongPaperEstimateModal] = useState<{
    paperId: string;
    paperTitle: string;
    force: boolean;
    resume: boolean;
    presetOverride?: DomainPreset;
    surveyMode?: boolean;
    estimate: EstimateResponse;
  } | null>(null);
  const [reanalyzeEstimate, setReanalyzeEstimate] = useState<EstimateResponse | null>(null);
  const [loadingReanalyzeEstimate, setLoadingReanalyzeEstimate] = useState(false);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [termDrawerOpen, setTermDrawerOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : true
  );
  const [innovationCollapsed, setInnovationCollapsed] = useState(false);
  const [graphRatio, setGraphRatio] = useState(64);
  const [scannedNoticeDismissed, setScannedNoticeDismissed] = useState(false);

  const initialLayout = useMemo(() => loadLayoutPrefs(), []);
  const [pdfWidthPct, setPdfWidthPct] = useState<number>(initialLayout.pdfWidthPct);
  const [termDrawerWidth, setTermDrawerWidth] = useState<number>(initialLayout.drawerWidth);
  const [activeSplitter, setActiveSplitter] = useState<'pdf' | 'drawer' | 'graph' | null>(null);

  const [activeHighlight, setActiveHighlight] = useState<ActiveHighlight | null>(null);
  const [highlightedNodeIds, setHighlightedNodeIds] = useState<string[]>([]);
  const [highlightedNodeGroupKey, setHighlightedNodeGroupKey] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedInnovationId, setSelectedInnovationId] = useState<string | null>(null);

  const [homeDiagnostic, setHomeDiagnostic] = useState<ErrorDiagnostic | null>(null);
  const [homeNotice, setHomeNotice] = useState<string | null>(null);
  const lastHomeRetryRef = useRef<(() => void) | null>(null);

  const [deleteTargetPaper, setDeleteTargetPaper] = useState<PaperListItem | null>(null);
  const [deletingPaper, setDeletingPaper] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [revisionModalState, setRevisionModalState] = useState<{
    open: boolean;
    target: RevisionTarget;
    mode?: RevisionMode;
    initialInstruction?: string;
  }>({ open: false, target: 'flow_graph' });
  const [undoingRevision, setUndoingRevision] = useState(false);

  const streamAbortsRef = useRef<Record<string, AbortController>>({});
  const stopRefreshTimersRef = useRef<Record<string, number>>({});
  const analysisTasksRef = useRef<Record<string, PaperAnalysisTaskState>>({});
  analysisTasksRef.current = analysisTasksByPaperId;
  const activePaperIdRef = useRef<string | null>(null);
  activePaperIdRef.current = activePaperDetail?.paper.id ?? null;
  const papersRef = useRef<PaperListItem[]>([]);
  papersRef.current = papers;
  const pdfWidthPctRef = useRef(pdfWidthPct);
  pdfWidthPctRef.current = pdfWidthPct;
  const pdfCollapsedRef = useRef(pdfCollapsed);
  pdfCollapsedRef.current = pdfCollapsed;
  const activeHighlightRef = useRef<ActiveHighlight | null>(null);
  activeHighlightRef.current = activeHighlight;
  const activeAnnotationIdRef = useRef<string | null>(null);
  activeAnnotationIdRef.current = activeAnnotationId;
  const jumpExpandRafRef = useRef<number | null>(null);
  const termDrawerWidthRef = useRef(termDrawerWidth);
  termDrawerWidthRef.current = termDrawerWidth;
  const openRequestSeqRef = useRef(0);
  const importAbortRef = useRef<AbortController | null>(null);
  const quickTermAbortRef = useRef<AbortController | null>(null);
  const batchCancelRef = useRef(false);
  const workbenchToastTimerRef = useRef<number | null>(null);
  const dragDepthRef = useRef(0);
  const mainColumnsRef = useRef<HTMLDivElement | null>(null);
  const rightColRef = useRef<HTMLDivElement | null>(null);
  const triggerCounterRef = useRef(0);
  const explainTriggerCounterRef = useRef(0);

  const activePaperId = activePaperDetail?.paper.id ?? null;
  const activeTask = activePaperId ? analysisTasksByPaperId[activePaperId] : undefined;
  const stageState: AnalysisStageState = activeTask ?? INITIAL_STAGE;
  const activeAnalyzeSurveyMode = Boolean(activeTask?.running && activeTask.surveyMode);
  const partialAnalysis: PartialPaperAnalysis =
    activeTask?.partialAnalysis ?? activePaperDetail?.partial_analysis ?? EMPTY_PARTIAL;

  const runningTaskIds = useMemo(
    () =>
      Object.values(analysisTasksByPaperId)
        .filter((t) => t.running)
        .map((t) => t.paperId),
    [analysisTasksByPaperId]
  );
  const runningTasksCount = runningTaskIds.length;
  const backgroundRunningCount = useMemo(
    () =>
      activePaperId
        ? runningTaskIds.filter((id) => id !== activePaperId).length
        : runningTasksCount,
    [activePaperId, runningTaskIds, runningTasksCount]
  );

  const hasEffectiveKey =
    Boolean(settings.apiKey.trim()) ||
    (settings.provider === 'gemini' && Boolean(health?.has_env_gemini)) ||
    (settings.provider === 'deepseek' && Boolean(health?.has_env_deepseek));

  const handleChangeDomainPreset = useCallback((next: DomainPreset) => {
    setDomainPreset(next);
    saveDefaultDomainPreset(next);
  }, []);

  const handleChangeAutoAnalyzeMulti = useCallback((next: boolean) => {
    setAutoAnalyzeMulti(next);
    try {
      window.localStorage.setItem(AUTO_ANALYZE_MULTI_STORAGE_KEY, next ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }, []);

  const showWorkbenchToast = useCallback(
    (
      type: 'ok' | 'err',
      text: string,
      action?: { label: string; onClick: () => void }
    ) => {
      setWorkbenchToast({
        type,
        text,
        actionLabel: action?.label,
        onAction: action?.onClick,
      });
      if (workbenchToastTimerRef.current) {
        window.clearTimeout(workbenchToastTimerRef.current);
      }
      workbenchToastTimerRef.current = window.setTimeout(
        () => {
          setWorkbenchToast(null);
          workbenchToastTimerRef.current = null;
        },
        action ? 7500 : 4200
      );
    },
    []
  );

  const refreshFolders = useCallback(async () => {
    try {
      const list = await listFolders();
      setFolders(Array.isArray(list) ? list : []);
    } catch {
      // Non-blocking
    }
  }, []);

  const refreshPapers = useCallback(async () => {
    try {
      const list = await listPapers();
      setPapers(list);
    } catch (err) {
      setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '无法加载本地论文库' }));
      lastHomeRetryRef.current = () => {
        setHomeDiagnostic(null);
        refreshPapers();
      };
    } finally {
      setLoadingPapers(false);
    }
  }, []);

  useEffect(() => {
    getHealth()
      .then(setHealth)
      .catch(() => setHealth(null));
    listDemoPapers()
      .then(setDemoOptions)
      .catch(() => {
        // Fallback demo options inside HomePage remain active
      });
    refreshPapers();
    refreshFolders();
    // Hydrate any already-running backend tasks (e.g. after browser refresh)
    listActiveAnalysisTasks()
      .then((tasks) => {
        if (!Array.isArray(tasks) || tasks.length === 0) return;
        setAnalysisTasksByPaperId((prev) => {
          const next = { ...prev };
          for (const item of tasks) {
            if (next[item.paper_id]?.running) continue;
            const startedMs = Date.parse(item.started_at);
            const startedAt = Number.isFinite(startedMs) ? startedMs : Date.now();
            next[item.paper_id] = {
              paperId: item.paper_id,
              paperTitle: item.title || item.paper_id,
              running: true,
              stage: item.stage || 'running',
              message: item.message || '正在后台解析...',
              progress: typeof item.progress === 'number' ? item.progress : undefined,
              startedAt,
              elapsedSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
              stoppedManually: false,
              error: null,
            };
          }
          return next;
        });
      })
      .catch(() => {
        // Non-blocking
      });
  }, [refreshPapers]);

  // Hydrate desktop DPAPI encrypted API keys at startup (and when pywebviewready fires)
  useEffect(() => {
    let active = true;
    const runHydration = () => {
      hydrateSettingsFromSecureStorage()
        .then((res) => {
          if (!active) return;
          setSettings(res.settings);
        })
        .catch(() => {
          // Keep current local settings
        });
    };

    runHydration();
    window.addEventListener('pywebviewready', runHydration);
    return () => {
      active = false;
      window.removeEventListener('pywebviewready', runHydration);
    };
  }, []);

  // Poll backend active tasks only for orphaned tasks (e.g. running after page refresh with no local SSE stream)
  const hasOrphanedRemoteTask = useMemo(
    () =>
      Object.values(analysisTasksByPaperId).some(
        (t) => t.running && !streamAbortsRef.current[t.paperId]
      ),
    [analysisTasksByPaperId]
  );

  useEffect(() => {
    if (!hasOrphanedRemoteTask) return;
    const id = window.setInterval(() => {
      listActiveAnalysisTasks()
        .then((remoteTasks) => {
          const remoteMap = new Map(remoteTasks.map((t) => [t.paper_id, t]));
          const finishedOrphanIds: string[] = [];
          setAnalysisTasksByPaperId((prev) => {
            let changed = false;
            const next: Record<string, PaperAnalysisTaskState> = { ...prev };
            for (const [pid, task] of Object.entries(prev)) {
              if (!task.running || streamAbortsRef.current[pid]) continue;
              const remote = remoteMap.get(pid);
              if (remote) {
                if (
                  remote.stage !== task.stage ||
                  remote.message !== task.message ||
                  remote.progress !== task.progress
                ) {
                  next[pid] = {
                    ...task,
                    stage: remote.stage || task.stage,
                    message: remote.message || task.message,
                    progress: typeof remote.progress === 'number' ? remote.progress : task.progress,
                  };
                  changed = true;
                }
              } else {
                delete next[pid];
                finishedOrphanIds.push(pid);
                changed = true;
              }
            }
            return changed ? next : prev;
          });
          if (finishedOrphanIds.length > 0) {
            void refreshPapers();
            const curActiveId = activePaperIdRef.current;
            if (curActiveId && finishedOrphanIds.includes(curActiveId)) {
              getPaperDetail(curActiveId)
                .then((detail) => {
                  if (activePaperIdRef.current === curActiveId) {
                    setActivePaperDetail(detail);
                  }
                })
                .catch(() => {});
            }
          }
        })
        .catch(() => {});
    }, 2000);
    return () => window.clearInterval(id);
  }, [hasOrphanedRemoteTask, refreshPapers]);

  // Fetch cost/token estimate whenever Re-analyze modal opens
  useEffect(() => {
    if (!reanalyzeConfirmOpen || !activePaperDetail) {
      setReanalyzeEstimate(null);
      setLoadingReanalyzeEstimate(false);
      return;
    }
    const controller = new AbortController();
    setLoadingReanalyzeEstimate(true);
    estimatePaperCost(
      activePaperDetail.paper.id,
      {
        provider: settings.provider,
        model: settings.model,
        use_vision: isEffectiveVisionEnabled(settings),
      },
      controller.signal
    )
      .then((est) => {
        if (!controller.signal.aborted) {
          setReanalyzeEstimate(est);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setReanalyzeEstimate(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingReanalyzeEstimate(false);
        }
      });
    return () => controller.abort();
  }, [reanalyzeConfirmOpen, activePaperDetail, settings]);

  useEffect(() => {
    return () => {
      for (const ctrl of Object.values(streamAbortsRef.current)) {
        ctrl.abort();
      }
      streamAbortsRef.current = {};
      importAbortRef.current?.abort();
      quickTermAbortRef.current?.abort();
      for (const timer of Object.values(stopRefreshTimersRef.current)) {
        window.clearTimeout(timer);
      }
      stopRefreshTimersRef.current = {};
      if (workbenchToastTimerRef.current) {
        window.clearTimeout(workbenchToastTimerRef.current);
      }
      if (jumpExpandRafRef.current !== null) {
        window.cancelAnimationFrame(jumpExpandRafRef.current);
        jumpExpandRafRef.current = null;
      }
    };
  }, []);

  // Load persisted annotations whenever active paper changes
  useEffect(() => {
    if (!activePaperId) {
      setAnnotations([]);
      setActiveAnnotationId(null);
      setLoadingAnnotations(false);
      return;
    }
    let cancelled = false;
    setLoadingAnnotations(true);
    setActiveAnnotationId(null);
    getPaperAnnotations(activePaperId)
      .then((list) => {
        if (!cancelled) {
          setAnnotations(Array.isArray(list) ? list : []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAnnotations([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingAnnotations(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activePaperId]);

  // 1s live elapsed timer for all concurrently running analyses (preserves non-running refs for perf)
  useEffect(() => {
    if (runningTasksCount === 0) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      setAnalysisTasksByPaperId((prev) => {
        let changed = false;
        const next: Record<string, PaperAnalysisTaskState> = { ...prev };
        for (const [pid, task] of Object.entries(prev)) {
          if (!task.running || !task.startedAt) continue;
          const elapsedSec = Math.max(0, Math.floor((now - task.startedAt) / 1000));
          if (elapsedSec !== task.elapsedSec) {
            next[pid] = { ...task, elapsedSec };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [runningTasksCount]);

  // Persist pdfCollapsed & summaryCollapsed (#8.2)
  useEffect(() => {
    saveBoolPref(PDF_COLLAPSED_STORAGE_KEY, pdfCollapsed);
  }, [pdfCollapsed]);

  const handleChangeSummaryCollapsed = useCallback((next: boolean) => {
    setSummaryCollapsed(next);
    saveBoolPref(SUMMARY_COLLAPSED_STORAGE_KEY, next);
  }, []);

  const activePaperInitialPage = useMemo(
    () => (activePaperId ? loadPaperLastPage(activePaperId) : 1),
    [activePaperId]
  );

  const handleCurrentPageChange = useCallback((page: number) => {
    const pid = activePaperIdRef.current;
    if (pid) {
      savePaperLastPage(pid, page);
    }
  }, []);

  // Reading keyboard shortcuts (#8.6): Ctrl/Cmd+B toggles PDF pane; Alt+1/2/3 switches tabs
  useEffect(() => {
    if (!activePaperId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        settingsOpen ||
        revisionModalState.open ||
        Boolean(deleteTargetPaper) ||
        reanalyzeConfirmOpen ||
        incompletePromptOpen ||
        Boolean(longPaperEstimateModal)
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setPdfCollapsed((v) => !v);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === '1') {
          e.preventDefault();
          setRightPaneTab('reading');
        } else if (e.key === '2') {
          e.preventDefault();
          setRightPaneTab('chat');
        } else if (e.key === '3') {
          e.preventDefault();
          setRightPaneTab('annotations');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activePaperId,
    settingsOpen,
    revisionModalState.open,
    deleteTargetPaper,
    reanalyzeConfirmOpen,
    incompletePromptOpen,
    longPaperEstimateModal,
  ]);

  // Close confirmation dialogs on Esc
  useEffect(() => {
    if (!reanalyzeConfirmOpen && !incompletePromptOpen && !longPaperEstimateModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setReanalyzeConfirmOpen(false);
        setIncompletePromptOpen(false);
        setLongPaperEstimateModal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [reanalyzeConfirmOpen, incompletePromptOpen, longPaperEstimateModal]);

  const toggleHighlight = useCallback(
    (highlightKey: string, anchorIds: string[], quote?: string | null, label?: string) => {
      if (activeHighlightRef.current?.highlightKey === highlightKey) {
        setActiveHighlight(null);
        return;
      }
      triggerCounterRef.current += 1;
      const nextHighlight: ActiveHighlight = {
        highlightKey,
        anchorIds: anchorIds.filter(Boolean),
        quote: quote ?? undefined,
        label,
        triggerId: triggerCounterRef.current,
      };
      if (pdfCollapsedRef.current) {
        setPdfCollapsed(false);
        if (jumpExpandRafRef.current !== null) {
          window.cancelAnimationFrame(jumpExpandRafRef.current);
        }
        jumpExpandRafRef.current = window.requestAnimationFrame(() => {
          jumpExpandRafRef.current = null;
          setActiveHighlight(nextHighlight);
        });
      } else {
        setActiveHighlight(nextHighlight);
      }
    },
    []
  );

  const supportsBalanceQuery = useCallback((currentSettings: LlmSettings) => {
    return (
      currentSettings.provider === 'deepseek' ||
      currentSettings.baseUrl.toLowerCase().includes('deepseek.com') ||
      currentSettings.baseUrl.toLowerCase().includes('openrouter.ai')
    );
  }, []);

  const silentlyRefreshBalanceIfSupported = useCallback(
    async (
      currentSettings: LlmSettings,
      preBalancePromise?: Promise<AccountBalanceResponse | null>,
      spentPaperId?: string
    ) => {
      if (!supportsBalanceQuery(currentSettings)) return;
      try {
        const [preBalance, postBalance] = await Promise.all([
          preBalancePromise ?? Promise.resolve(null),
          fetchAccountBalance({
            provider: currentSettings.provider,
            apiKey: currentSettings.apiKey,
            baseUrl: currentSettings.baseUrl,
          }),
        ]);
        setCachedBalance(postBalance);

        if (
          spentPaperId &&
          preBalance?.supported &&
          postBalance.supported &&
          preBalance.balances.length > 0 &&
          postBalance.balances.length > 0
        ) {
          for (const postEntry of postBalance.balances) {
            const preEntry = preBalance.balances.find(
              (b) => b.currency.toUpperCase() === postEntry.currency.toUpperCase()
            );
            if (!preEntry) continue;
            const preNum = Number.parseFloat(preEntry.total_balance);
            const postNum = Number.parseFloat(postEntry.total_balance);
            if (Number.isFinite(preNum) && Number.isFinite(postNum)) {
              const diff = preNum - postNum;
              if (diff >= 0) {
                setActualSpent({
                  paperId: spentPaperId,
                  currency: postEntry.currency,
                  amount: Number(diff.toFixed(6)),
                });
                break;
              }
            }
          }
        }
      } catch {
        // Silent background refresh
      }
    },
    [supportsBalanceQuery]
  );

  const startStreamingAnalysis = useCallback(
    async (
      paperId: string,
      force: boolean,
      currentSettings: LlmSettings,
      resume = true,
      presetOverride?: DomainPreset,
      surveyMode = false,
      paperTitleOverride?: string
    ) => {
      const effectivePreset = presetOverride ?? domainPreset;
      const existingStopTimer = stopRefreshTimersRef.current[paperId];
      if (existingStopTimer) {
        window.clearTimeout(existingStopTimer);
        delete stopRefreshTimersRef.current[paperId];
      }

      const prevController = streamAbortsRef.current[paperId];
      if (prevController) {
        prevController.abort();
      }
      const controller = new AbortController();
      streamAbortsRef.current[paperId] = controller;

      const resolvedTitle =
        paperTitleOverride ||
        papersRef.current.find((p) => p.id === paperId)?.title ||
        papersRef.current.find((p) => p.id === paperId)?.filename ||
        (activePaperIdRef.current === paperId
          ? activePaperDetail?.paper.title || activePaperDetail?.paper.filename
          : undefined) ||
        paperId;

      if (activePaperIdRef.current === paperId) {
        setIncompletePromptOpen(false);
      }
      setActualSpent((prev) => (prev?.paperId === paperId ? null : prev));

      const preBalancePromise: Promise<AccountBalanceResponse | null> = supportsBalanceQuery(
        currentSettings
      )
        ? fetchAccountBalance({
            provider: currentSettings.provider,
            apiKey: currentSettings.apiKey,
            baseUrl: currentSettings.baseUrl,
          }).catch(() => null)
        : Promise.resolve(null);

      if (force) {
        setActivePaperDetail((prev) =>
          prev && prev.paper.id === paperId
            ? {
                ...prev,
                analysis: null,
                partial_analysis: null,
                can_undo: false,
                revision_history_count: 0,
                paper: { ...prev.paper, has_partial: false },
              }
            : prev
        );
      }

      const startedAt = Date.now();
      setAnalysisTasksByPaperId((prev) => ({
        ...prev,
        [paperId]: {
          paperId,
          paperTitle: resolvedTitle,
          running: true,
          stage: 'preparing',
          message:
            resume && !force ? '正在检查断点并连接 AI 解析管线...' : '正在连接 AI 解析管线...',
          progress: 8,
          startedAt,
          elapsedSec: 0,
          error: null,
          stoppedManually: false,
          surveyMode: Boolean(surveyMode),
          partialAnalysis: force ? {} : prev[paperId]?.partialAnalysis,
        },
      }));

      let completedNormally = false;
      try {
        await analyzePaperStream(
          paperId,
          {
            force,
            resume: force ? false : resume,
            language: 'zh',
            domainPreset: effectivePreset,
            surveyMode,
            settings: currentSettings,
            signal: controller.signal,
          },
          {
            onStage: (payload) => {
              if (streamAbortsRef.current[paperId] !== controller) return;
              setAnalysisTasksByPaperId((prev) => {
                const cur = prev[paperId];
                const started = cur?.startedAt ?? startedAt;
                const elapsed = Math.max(0, Math.floor((Date.now() - started) / 1000));
                return {
                  ...prev,
                  [paperId]: {
                    ...(cur ?? {
                      paperId,
                      paperTitle: resolvedTitle,
                      surveyMode: Boolean(surveyMode),
                    }),
                    running: true,
                    stage: payload.stage,
                    message: payload.message,
                    progress: payload.progress ?? cur?.progress,
                    startedAt: started,
                    elapsedSec: elapsed,
                    error: null,
                    stoppedManually: false,
                  },
                };
              });
            },
            onPartial: (partial) => {
              if (streamAbortsRef.current[paperId] !== controller) return;
              setAnalysisTasksByPaperId((prev) => {
                const cur = prev[paperId];
                const prevPartial = cur?.partialAnalysis ?? {};
                return {
                  ...prev,
                  [paperId]: {
                    ...(cur ?? {
                      paperId,
                      paperTitle: resolvedTitle,
                      running: true,
                      stage: 'running',
                      message: '正在流式解析...',
                      startedAt,
                      elapsedSec: 0,
                      surveyMode: Boolean(surveyMode),
                    }),
                    paperTitle: partial.paper_meta?.title || cur?.paperTitle || resolvedTitle,
                    partialAnalysis: {
                      paper_meta: partial.paper_meta ?? prevPartial.paper_meta,
                      architecture_graph:
                        partial.architecture_graph ?? prevPartial.architecture_graph,
                      innovations: partial.innovations ?? prevPartial.innovations,
                      glossary_and_symbols:
                        partial.glossary_and_symbols ?? prevPartial.glossary_and_symbols,
                      survey_overview: partial.survey_overview ?? prevPartial.survey_overview,
                      suggested_questions:
                        partial.suggested_questions ?? prevPartial.suggested_questions,
                    },
                  },
                };
              });
            },
            onDone: (analysis: PaperAnalysisResult, meta) => {
              if (streamAbortsRef.current[paperId] !== controller) return;
              completedNormally = true;
              const finishedTitle = analysis.paper_meta.title || resolvedTitle;
              setActivePaperDetail((prev) =>
                prev && prev.paper.id === paperId
                  ? {
                      ...prev,
                      paper: {
                        ...prev.paper,
                        title: finishedTitle || prev.paper.title,
                        domain: analysis.paper_meta.domain || prev.paper.domain,
                        domain_preset: analysis.paper_meta.domain_preset || effectivePreset,
                        paper_type: analysis.paper_meta.paper_type || prev.paper.paper_type,
                        status: 'analyzed',
                        has_partial: false,
                        last_provider: currentSettings.provider,
                        last_model: currentSettings.model,
                        active_stage: null,
                        active_progress: null,
                        active_message: null,
                      },
                      analysis,
                      partial_analysis: null,
                      ...(meta?.cached
                        ? {}
                        : { can_undo: false, revision_history_count: 0 }),
                    }
                  : prev
              );
              setAnalysisTasksByPaperId((prev) => {
                if (!(paperId in prev)) return prev;
                const next = { ...prev };
                delete next[paperId];
                return next;
              });
              void refreshPapers();
              if (activePaperIdRef.current && activePaperIdRef.current !== paperId) {
                showWorkbenchToast('ok', `后台论文解析完成：「${finishedTitle.slice(0, 36)}」`, {
                  label: '立即查看',
                  onClick: () => {
                    void openPaperByIdRef.current(paperId, 'prompt');
                  },
                });
              }
              if (!meta?.cached) {
                void silentlyRefreshBalanceIfSupported(currentSettings, preBalancePromise, paperId);
              }
            },
            onError: (diagnostic) => {
              if (streamAbortsRef.current[paperId] !== controller) return;
              completedNormally = true;
              setAnalysisTasksByPaperId((prev) => ({
                ...prev,
                [paperId]: {
                  ...(prev[paperId] ?? {
                    paperId,
                    paperTitle: resolvedTitle,
                  }),
                  running: false,
                  stage: 'error',
                  message: '',
                  error: diagnostic,
                  stoppedManually: false,
                },
              }));
              void refreshPapers();
            },
          }
        );

        if (streamAbortsRef.current[paperId] === controller && !completedNormally) {
          setAnalysisTasksByPaperId((prev) => {
            const cur = prev[paperId];
            if (!cur?.running) return prev;
            return {
              ...prev,
              [paperId]: { ...cur, running: false },
            };
          });
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        if (streamAbortsRef.current[paperId] !== controller) return;
        const diagnostic = normalizeErrorDiagnostic(err, { defaultTitle: 'AI 论文解析失败' });
        setAnalysisTasksByPaperId((prev) => ({
          ...prev,
          [paperId]: {
            ...(prev[paperId] ?? {
              paperId,
              paperTitle: resolvedTitle,
            }),
            running: false,
            stage: 'error',
            message: '',
            error: diagnostic,
            stoppedManually: false,
          },
        }));
        void refreshPapers();
      } finally {
        if (streamAbortsRef.current[paperId] === controller) {
          delete streamAbortsRef.current[paperId];
        }
      }
    },
    [
      domainPreset,
      activePaperDetail?.paper.title,
      activePaperDetail?.paper.filename,
      refreshPapers,
      silentlyRefreshBalanceIfSupported,
      supportsBalanceQuery,
      showWorkbenchToast,
    ]
  );

  const handleStopPaperAnalysis = useCallback(
    (targetPaperId?: string) => {
      const pid = targetPaperId || activePaperIdRef.current;
      if (!pid) return;

      const controller = streamAbortsRef.current[pid];
      if (controller) {
        controller.abort();
        delete streamAbortsRef.current[pid];
      }
      // Also notify backend cancellation registry so server-side work stops immediately for this paper only
      void cancelPaperAnalysis(pid).catch(() => {});

      setAnalysisTasksByPaperId((prev) => {
        const cur = prev[pid];
        if (!cur) return prev;
        return {
          ...prev,
          [pid]: {
            ...cur,
            running: false,
            stage: '',
            message: '',
            progress: undefined,
            startedAt: null,
            error: null,
            stoppedManually: true,
          },
        };
      });

      const prevTimer = stopRefreshTimersRef.current[pid];
      if (prevTimer) {
        window.clearTimeout(prevTimer);
      }
      // Wait ~350ms so backend DB checkpoint write completes cleanly before refreshing
      stopRefreshTimersRef.current[pid] = window.setTimeout(() => {
        delete stopRefreshTimersRef.current[pid];
        getPaperDetail(pid)
          .then((detail) => {
            if (activePaperIdRef.current === pid) {
              setActivePaperDetail((prev) =>
                prev && prev.paper.id === pid
                  ? {
                      ...prev,
                      paper: detail.paper,
                      partial_analysis: detail.partial_analysis ?? prev.partial_analysis,
                    }
                  : prev
              );
            }
            if (detail.partial_analysis) {
              setAnalysisTasksByPaperId((prev) => {
                const cur = prev[pid];
                if (!cur) return prev;
                const prevPartial = cur.partialAnalysis ?? {};
                return {
                  ...prev,
                  [pid]: {
                    ...cur,
                    partialAnalysis: {
                      paper_meta: detail.partial_analysis?.paper_meta ?? prevPartial.paper_meta,
                      architecture_graph:
                        detail.partial_analysis?.architecture_graph ??
                        prevPartial.architecture_graph,
                      innovations: detail.partial_analysis?.innovations ?? prevPartial.innovations,
                      glossary_and_symbols:
                        detail.partial_analysis?.glossary_and_symbols ??
                        prevPartial.glossary_and_symbols,
                      survey_overview:
                        detail.partial_analysis?.survey_overview ?? prevPartial.survey_overview,
                      suggested_questions:
                        detail.partial_analysis?.suggested_questions ??
                        prevPartial.suggested_questions,
                    },
                  },
                };
              });
            }
          })
          .catch(() => {
            // Ignore silent refresh error after manual stop
          });
        void refreshPapers();
      }, 350);
    },
    [refreshPapers]
  );

  const handleStopActiveAnalysis = useCallback(() => {
    handleStopPaperAnalysis(activePaperIdRef.current ?? undefined);
  }, [handleStopPaperAnalysis]);

  const requestAnalysisWithEstimateCheck = useCallback(
    async (
      paperId: string,
      paperTitle: string,
      force: boolean,
      currentSettings: LlmSettings,
      resume = true,
      presetOverride?: DomainPreset,
      surveyMode = false,
      skipLongPaperModal = false
    ) => {
      if (!skipLongPaperModal) {
        try {
          const est = await estimatePaperCost(paperId, {
            provider: currentSettings.provider,
            model: currentSettings.model,
            use_vision: isEffectiveVisionEnabled(currentSettings),
          });
          if (est.warn_long_paper) {
            setLongPaperEstimateModal({
              paperId,
              paperTitle,
              force,
              resume,
              presetOverride,
              surveyMode,
              estimate: est,
            });
            return;
          }
        } catch {
          // Non-blocking: if estimate fails, proceed directly with analysis
        }
      }
      void startStreamingAnalysis(
        paperId,
        force,
        currentSettings,
        resume,
        presetOverride,
        surveyMode,
        paperTitle
      );
    },
    [startStreamingAnalysis]
  );

  const handleStartBackgroundPaperAnalysis = useCallback(
    (paperId: string) => {
      if (analysisTasksRef.current[paperId]?.running) return;
      const item = papersRef.current.find((p) => p.id === paperId);
      const title = item?.title || item?.filename || paperId;
      const surveyFlag = item ? isSurveyPaperType(item.paper_type) : importSurveyMode;
      void requestAnalysisWithEstimateCheck(
        paperId,
        title,
        false,
        settings,
        true,
        domainPreset,
        surveyFlag,
        false
      );
    },
    [domainPreset, importSurveyMode, requestAnalysisWithEstimateCheck, settings]
  );

  const handleStartBatchAnalysis = useCallback(
    (paperIds: string[]) => {
      const targets = paperIds.filter((id) => !analysisTasksRef.current[id]?.running);
      if (targets.length === 0) return;
      for (const pid of targets) {
        const item = papersRef.current.find((p) => p.id === pid);
        const title = item?.title || item?.filename || pid;
        const surveyFlag = item ? isSurveyPaperType(item.paper_type) : importSurveyMode;
        void startStreamingAnalysis(
          pid,
          false,
          settings,
          true,
          domainPreset,
          surveyFlag,
          title
        );
      }
      setHomeNotice(`已同时启动 ${targets.length} 篇论文并发解析，点击任意卡片可查看实时进度。`);
    },
    [domainPreset, importSurveyMode, settings, startStreamingAnalysis]
  );

  const openPaperByIdRef = useRef<
    (
      paperId: string,
      incompleteMode?: 'auto' | 'prompt',
      surveyModeOverride?: boolean
    ) => Promise<void>
  >(async () => {});

  const openPaperById = useCallback(
    async (
      paperId: string,
      incompleteMode: 'auto' | 'prompt' = 'auto',
      surveyModeOverride?: boolean
    ) => {
      // IMPORTANT (#9): Do NOT abort other papers' active analysis streams when switching papers!
      const reqSeq = ++openRequestSeqRef.current;
      quickTermAbortRef.current?.abort();
      setRevisionModalState({ open: false, target: 'flow_graph' });
      setHomeDiagnostic(null);
      setActiveHighlight(null);
      setHighlightedNodeIds([]);
      setHighlightedNodeGroupKey(null);
      setSelectedNodeId(null);
      setSelectedInnovationId(null);
      setScannedNoticeDismissed(false);
      setIncompletePromptOpen(false);
      setLongPaperEstimateModal(null);
      setRightPaneTab('reading');

      try {
        const detail = await getPaperDetail(paperId);
        if (openRequestSeqRef.current !== reqSeq) return;
        setActivePaperDetail(detail);
        void refreshPapers();

        const alreadyRunning = Boolean(
          analysisTasksRef.current[paperId]?.running || detail.paper.active_stage
        );
        if (alreadyRunning && !analysisTasksRef.current[paperId]?.running && detail.paper.active_stage) {
          setAnalysisTasksByPaperId((prev) => ({
            ...prev,
            [paperId]: {
              paperId,
              paperTitle: detail.paper.title || detail.paper.filename,
              running: true,
              stage: detail.paper.active_stage || 'running',
              message: detail.paper.active_message || '正在后台解析...',
              progress:
                typeof detail.paper.active_progress === 'number'
                  ? detail.paper.active_progress
                  : undefined,
              startedAt: Date.now(),
              elapsedSec: 0,
              stoppedManually: false,
              error: null,
              partialAnalysis: detail.partial_analysis ?? undefined,
            },
          }));
        }

        const effectiveSurveyFlag =
          surveyModeOverride !== undefined
            ? surveyModeOverride
            : isSurveyPaperType(detail.paper.paper_type);

        if (!detail.analysis) {
          if (!alreadyRunning) {
            if (incompleteMode === 'auto') {
              void requestAnalysisWithEstimateCheck(
                paperId,
                detail.paper.title || detail.paper.filename,
                false,
                settings,
                true,
                undefined,
                effectiveSurveyFlag
              );
            } else {
              setIncompletePromptOpen(true);
            }
          }
        } else if (
          !alreadyRunning &&
          surveyModeOverride === true &&
          !isSurveyPaperType(detail.analysis.paper_meta.paper_type)
        ) {
          void requestAnalysisWithEstimateCheck(
            paperId,
            detail.paper.title || detail.paper.filename,
            false,
            settings,
            false,
            undefined,
            true
          );
        }
      } catch (err) {
        if (openRequestSeqRef.current !== reqSeq) return;
        const diag = normalizeErrorDiagnostic(err, { defaultTitle: '加载论文详情失败' });
        setHomeDiagnostic(diag);
        lastHomeRetryRef.current = () =>
          openPaperById(paperId, incompleteMode, surveyModeOverride);
      }
    },
    [refreshPapers, settings, requestAnalysisWithEstimateCheck]
  );
  openPaperByIdRef.current = openPaperById;

  const handleCancelImport = useCallback(() => {
    const currentBusy = busyAction;
    importAbortRef.current?.abort();
    importAbortRef.current = null;
    setBusyAction(null);
    setHomeDiagnostic(null);
    setHomeNotice(
      currentBusy === 'upload'
        ? '已取消本次 PDF 上传'
        : currentBusy === 'url'
          ? '已取消本次在线论文抓取'
          : '已取消当前操作'
    );
  }, [busyAction]);

  const handleCancelBatchQueue = useCallback(() => {
    batchCancelRef.current = true;
    importAbortRef.current?.abort();
    setBatchProgress((prev) => (prev ? { ...prev, cancelling: true } : null));
  }, []);

  const handleUploadFile = useCallback(
    async (file: File) => {
      importAbortRef.current?.abort();
      const controller = new AbortController();
      importAbortRef.current = controller;

      setBusyAction('upload');
      setHomeDiagnostic(null);
      setHomeNotice(null);
      lastHomeRetryRef.current = () => handleUploadFile(file);
      try {
        const uploaded = await uploadPaper(file, controller.signal);
        if (controller.signal.aborted) return;
        await openPaperById(
          uploaded.id,
          uploaded.cached_analysis && !importSurveyMode ? 'prompt' : 'auto',
          importSurveyMode
        );
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '上传 PDF 失败' }));
      } finally {
        if (importAbortRef.current === controller) {
          importAbortRef.current = null;
          setBusyAction(null);
        }
      }
    },
    [openPaperById, importSurveyMode]
  );

  const handleUploadFiles = useCallback(
    async (files: File[]) => {
      const pdfs = files.filter(
        (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
      );
      const targets = pdfs.length > 0 ? pdfs : files;
      if (targets.length === 0) return;

      // Single file preserves direct upload + immediate open UX
      if (targets.length === 1) {
        await handleUploadFile(targets[0]);
        return;
      }

      // Multi-file batch upload + optional immediate concurrent multi-paper analysis (#9)
      importAbortRef.current?.abort();
      batchCancelRef.current = false;
      setBusyAction('batch');
      setHomeDiagnostic(null);
      setHomeNotice(null);

      let succeeded = 0;
      let failed = 0;
      let autoStartedCount = 0;
      const failedNames: string[] = [];
      const uploadedItems: PaperUploadResponse[] = [];

      for (let i = 0; i < targets.length; i += 1) {
        if (batchCancelRef.current) break;
        const file = targets[i];
        setBatchProgress({
          total: targets.length,
          currentIndex: i + 1,
          currentFileName: file.name,
          succeeded,
          failed,
          cancelling: false,
        });

        const controller = new AbortController();
        importAbortRef.current = controller;
        try {
          const uploaded = await uploadPaper(file, controller.signal);
          if (importSurveyMode) {
            await setPaperSurveyMode(uploaded.id, true).catch(() => {
              // Non-blocking for batch queue
            });
          }
          succeeded += 1;
          uploadedItems.push(uploaded);
          // Immediately kick off concurrent analysis as each PDF finishes uploading
          if (
            autoAnalyzeMulti &&
            hasEffectiveKey &&
            (!uploaded.cached_analysis || importSurveyMode)
          ) {
            autoStartedCount += 1;
            void startStreamingAnalysis(
              uploaded.id,
              false,
              settings,
              true,
              domainPreset,
              importSurveyMode,
              uploaded.title || uploaded.filename
            );
          }
        } catch (err) {
          if (
            batchCancelRef.current ||
            controller.signal.aborted ||
            (err instanceof DOMException && err.name === 'AbortError')
          ) {
            break;
          }
          failed += 1;
          failedNames.push(file.name);
        } finally {
          if (importAbortRef.current === controller) {
            importAbortRef.current = null;
          }
        }
      }

      const wasCancelled = batchCancelRef.current;
      batchCancelRef.current = false;
      setBatchProgress(null);
      setBusyAction(null);
      await refreshPapers();

      const autoSuffix =
        autoStartedCount > 0
          ? `，并已同步启动 ${autoStartedCount} 篇并发解析`
          : '';
      if (wasCancelled) {
        const msg = `已取消剩余导入队列：已成功入库 ${succeeded} 篇${
          failed > 0 ? `，失败 ${failed} 篇` : ''
        }${autoSuffix}。`;
        if (activePaperIdRef.current) showWorkbenchToast('ok', msg);
        else setHomeNotice(msg);
      } else if (failed > 0) {
        const msg = `批量导入完成：成功 ${succeeded} 篇，失败 ${failed} 篇（${failedNames
          .slice(0, 2)
          .join('、')}${failedNames.length > 2 ? ' 等' : ''}）${autoSuffix}。`;
        if (activePaperIdRef.current) showWorkbenchToast('ok', msg);
        else setHomeNotice(msg);
      } else {
        const msg =
          autoStartedCount > 0
            ? `批量导入完成：已成功入库 ${succeeded} 篇 PDF，并正在后台并发解析 ${autoStartedCount} 篇（点击任意论文随时切换查看）。`
            : `批量导入完成：已成功入库 ${succeeded} 篇 PDF 论文，点击任意卡片即可开始精读。`;
        if (activePaperIdRef.current) {
          showWorkbenchToast('ok', msg, uploadedItems[0]
            ? {
                label: '打开首篇',
                onClick: () => void openPaperById(uploadedItems[0].id, 'prompt'),
              }
            : undefined);
        } else {
          setHomeNotice(msg);
        }
      }
    },
    [
      handleUploadFile,
      refreshPapers,
      importSurveyMode,
      autoAnalyzeMulti,
      hasEffectiveKey,
      startStreamingAnalysis,
      settings,
      domainPreset,
      showWorkbenchToast,
      openPaperById,
    ]
  );

  const handleImportUrl = useCallback(
    async (urlOrId: string) => {
      importAbortRef.current?.abort();
      const controller = new AbortController();
      importAbortRef.current = controller;

      setBusyAction('url');
      setHomeDiagnostic(null);
      setHomeNotice(null);
      lastHomeRetryRef.current = () => handleImportUrl(urlOrId);
      try {
        const uploaded = await importPaperByUrl(urlOrId, controller.signal);
        if (controller.signal.aborted) return;
        await openPaperById(
          uploaded.id,
          uploaded.cached_analysis && !importSurveyMode ? 'prompt' : 'auto',
          importSurveyMode
        );
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '在线论文导入失败' }));
      } finally {
        if (importAbortRef.current === controller) {
          importAbortRef.current = null;
          setBusyAction(null);
        }
      }
    },
    [openPaperById, importSurveyMode]
  );

  // Global window drag-and-drop guard: prevents WebView2 from ever navigating to file:///
  // and powers full-window Drop Overlay PDF import on Home view.
  useEffect(() => {
    const hasFiles = (dt: DataTransfer | null): boolean =>
      Boolean(dt && Array.from(dt.types || []).includes('Files'));

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      if (!activePaperDetail && !busyAction) {
        setWindowFileDragOver(true);
      }
    };

    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = !activePaperDetail && !busyAction ? 'copy' : 'none';
      }
    };

    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setWindowFileDragOver(false);
      }
    };

    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setWindowFileDragOver(false);
      if (activePaperDetail || busyAction) return;
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;
      const droppedList = Array.from(files);
      const pdfFiles = droppedList.filter(
        (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
      );
      if (pdfFiles.length > 0) {
        void handleUploadFiles(pdfFiles);
      } else if (droppedList[0]) {
        void handleUploadFiles([droppedList[0]]);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [activePaperDetail, busyAction, handleUploadFiles]);

  const handleOpenDemo = async (demoId?: string) => {
    setBusyAction('demo');
    setHomeDiagnostic(null);
    setHomeNotice(null);
    lastHomeRetryRef.current = () => handleOpenDemo(demoId);
    try {
      const demo = await openDemoPaper(demoId);
      await openPaperById(demo.id, demo.cached_analysis ? 'prompt' : 'auto');
    } catch (err) {
      setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '加载示例论文失败' }));
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleFavorite = useCallback(
    async (paperId: string, nextFavorite: boolean) => {
      setPapers((prev) =>
        prev.map((p) => (p.id === paperId ? { ...p, is_favorite: nextFavorite } : p))
      );
      setActivePaperDetail((prev) =>
        prev && prev.paper.id === paperId
          ? { ...prev, paper: { ...prev.paper, is_favorite: nextFavorite } }
          : prev
      );
      try {
        const updated = await updatePaperMeta(paperId, { is_favorite: nextFavorite });
        setPapers((prev) => prev.map((p) => (p.id === paperId ? { ...p, ...updated } : p)));
        setActivePaperDetail((prev) =>
          prev && prev.paper.id === paperId
            ? { ...prev, paper: { ...prev.paper, ...updated } }
            : prev
        );
      } catch (err) {
        // Revert optimistic update on failure
        setPapers((prev) =>
          prev.map((p) => (p.id === paperId ? { ...p, is_favorite: !nextFavorite } : p))
        );
        setActivePaperDetail((prev) =>
          prev && prev.paper.id === paperId
            ? { ...prev, paper: { ...prev.paper, is_favorite: !nextFavorite } }
            : prev
        );
        const msg = err instanceof Error ? err.message : '更新收藏状态失败';
        if (activePaperDetail) {
          showWorkbenchToast('err', msg);
        } else {
          setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '更新收藏状态失败' }));
        }
      }
    },
    [activePaperDetail, showWorkbenchToast]
  );

  const handleUpdatePaperTags = useCallback(
    async (paperId: string, nextTags: string[]) => {
      const prevPapers = papers;
      setPapers((prev) => prev.map((p) => (p.id === paperId ? { ...p, tags: nextTags } : p)));
      setActivePaperDetail((prev) =>
        prev && prev.paper.id === paperId
          ? { ...prev, paper: { ...prev.paper, tags: nextTags } }
          : prev
      );
      try {
        const updated = await updatePaperMeta(paperId, { tags: nextTags });
        setPapers((prev) => prev.map((p) => (p.id === paperId ? { ...p, ...updated } : p)));
        setActivePaperDetail((prev) =>
          prev && prev.paper.id === paperId
            ? { ...prev, paper: { ...prev.paper, ...updated } }
            : prev
        );
      } catch (err) {
        setPapers(prevPapers);
        setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '更新论文标签失败' }));
      }
    },
    [papers]
  );

  const handleLocateChatAnchor = useCallback((anchor: ChatAnchor) => {
    triggerCounterRef.current += 1;
    const nextHighlight: ActiveHighlight = {
      highlightKey: `chat:${anchor.block_id}:${triggerCounterRef.current}`,
      anchorIds: anchor.block_id ? [anchor.block_id] : [],
      quote: anchor.quote ?? undefined,
      page: anchor.page,
      label: `追问引用 · P.${anchor.page}`,
      triggerId: triggerCounterRef.current,
    };
    if (pdfCollapsedRef.current) {
      setPdfCollapsed(false);
      if (jumpExpandRafRef.current !== null) {
        window.cancelAnimationFrame(jumpExpandRafRef.current);
      }
      jumpExpandRafRef.current = window.requestAnimationFrame(() => {
        jumpExpandRafRef.current = null;
        setActiveHighlight(nextHighlight);
      });
    } else {
      setActiveHighlight(nextHighlight);
    }
  }, []);

  const handleCreateAnnotation = useCallback(
    async (payload: PaperAnnotationCreateRequest) => {
      const paperId = activePaperIdRef.current;
      if (!paperId) return;
      try {
        const created = await createPaperAnnotation(paperId, payload);
        setAnnotations((prev) =>
          [...prev, created].sort((a, b) =>
            a.page !== b.page ? a.page - b.page : a.created_at.localeCompare(b.created_at)
          )
        );
        setActiveAnnotationId(created.id);
        showWorkbenchToast(
          'ok',
          created.note ? `已保存第 ${created.page} 页笔记` : `已保存第 ${created.page} 页高亮`
        );
      } catch (err) {
        const diag = normalizeErrorDiagnostic(err, { defaultTitle: '保存论文批注失败' });
        showWorkbenchToast('err', diag.message || diag.title);
        throw err;
      }
    },
    [showWorkbenchToast]
  );

  const handleUpdateAnnotation = useCallback(
    async (annotationId: string, payload: PaperAnnotationUpdateRequest) => {
      const paperId = activePaperIdRef.current;
      if (!paperId) return;
      try {
        const updated = await updatePaperAnnotation(paperId, annotationId, payload);
        setAnnotations((prev) =>
          prev.map((item) => (item.id === annotationId ? updated : item))
        );
        showWorkbenchToast('ok', '已更新批注笔记');
      } catch (err) {
        const diag = normalizeErrorDiagnostic(err, { defaultTitle: '更新论文批注失败' });
        showWorkbenchToast('err', diag.message || diag.title);
        throw err;
      }
    },
    [showWorkbenchToast]
  );

  const handleDeleteAnnotation = useCallback(
    async (annotationId: string) => {
      const paperId = activePaperIdRef.current;
      if (!paperId) return;
      try {
        await deletePaperAnnotation(paperId, annotationId);
        setAnnotations((prev) => prev.filter((item) => item.id !== annotationId));
        setActiveAnnotationId((cur) => (cur === annotationId ? null : cur));
        showWorkbenchToast('ok', '已删除该条批注');
      } catch (err) {
        const diag = normalizeErrorDiagnostic(err, { defaultTitle: '删除论文批注失败' });
        showWorkbenchToast('err', diag.message || diag.title);
        throw err;
      }
    },
    [showWorkbenchToast]
  );

  const handleSelectAnnotationFromPanel = useCallback((annotation: PaperAnnotation) => {
    const wasCollapsed = pdfCollapsedRef.current;
    if (wasCollapsed) {
      setPdfCollapsed(false);
    }
    if (jumpExpandRafRef.current !== null) {
      window.cancelAnimationFrame(jumpExpandRafRef.current);
      jumpExpandRafRef.current = null;
    }
    if (wasCollapsed || activeAnnotationIdRef.current === annotation.id) {
      setActiveAnnotationId(null);
      jumpExpandRafRef.current = window.requestAnimationFrame(() => {
        jumpExpandRafRef.current = null;
        setActiveAnnotationId(annotation.id);
      });
    } else {
      setActiveAnnotationId(annotation.id);
    }
  }, []);

  const handleSelectAnnotationFromPdf = useCallback((annotation: PaperAnnotation) => {
    setActiveAnnotationId(annotation.id);
    setRightPaneTab('annotations');
  }, []);

  const handleSnipToChat = useCallback((payload: { dataUrl: string; page: number }) => {
    setRightPaneTab('chat');
    setPendingSnipImage({
      dataUrl: payload.dataUrl,
      page: payload.page,
      id: Date.now(),
    });
  }, []);

  const handleToggleShowPdfNoteIcons = useCallback((show: boolean) => {
    setSettings((prev) => {
      const next: LlmSettings = { ...prev, showPdfNoteIcons: show };
      saveLlmSettings(next);
      return next;
    });
  }, []);

  // Folder & Bulk Actions (#6, #8.5)
  const handleCreateFolder = useCallback(
    async (name: string, color?: string) => {
      try {
        const created = await createFolder({ name, color });
        setFolders((prev) => [...prev, created]);
        setHomeNotice(`已新建文件夹「${created.name}」`);
      } catch (err) {
        setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '新建文件夹失败' }));
      }
    },
    []
  );

  const handleRenameFolder = useCallback(async (folderId: string, name: string) => {
    try {
      const updated = await updateFolder(folderId, { name });
      setFolders((prev) => prev.map((f) => (f.id === folderId ? updated : f)));
    } catch (err) {
      setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '重命名文件夹失败' }));
    }
  }, []);

  const handleDeleteFolder = useCallback(
    async (folderId: string) => {
      try {
        await deleteFolder(folderId);
        setFolders((prev) => prev.filter((f) => f.id !== folderId));
        setPapers((prev) =>
          prev.map((p) => (p.folder_id === folderId ? { ...p, folder_id: null } : p))
        );
        setActivePaperDetail((prev) =>
          prev && prev.paper.folder_id === folderId
            ? { ...prev, paper: { ...prev.paper, folder_id: null } }
            : prev
        );
        setHomeNotice('已删除文件夹，其中论文已保留在「未分类」中。');
      } catch (err) {
        setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '删除文件夹失败' }));
      }
    },
    []
  );

  const handleMovePaperToFolder = useCallback(
    async (paperId: string, folderId: string | null) => {
      const prevPapers = papersRef.current;
      setPapers((prev) =>
        prev.map((p) => (p.id === paperId ? { ...p, folder_id: folderId } : p))
      );
      setActivePaperDetail((prev) =>
        prev && prev.paper.id === paperId
          ? { ...prev, paper: { ...prev.paper, folder_id: folderId } }
          : prev
      );
      try {
        const updated = await updatePaperMeta(paperId, { folder_id: folderId });
        setPapers((prev) => prev.map((p) => (p.id === paperId ? { ...p, ...updated } : p)));
        void refreshFolders();
      } catch (err) {
        setPapers(prevPapers);
        setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '移动文件夹失败' }));
      }
    },
    [refreshFolders]
  );

  const handleBatchMoveToFolder = useCallback(
    async (paperIds: string[], folderId: string | null) => {
      if (paperIds.length === 0) return;
      const idSet = new Set(paperIds);
      const prevPapers = papersRef.current;
      setPapers((prev) =>
        prev.map((p) => (idSet.has(p.id) ? { ...p, folder_id: folderId } : p))
      );
      try {
        const res = await batchAssignPaperFolder(paperIds, folderId);
        void refreshFolders();
        const targetLabel = folderId
          ? folders.find((f) => f.id === folderId)?.name || '所选文件夹'
          : '未分类';
        setHomeNotice(`已将 ${res.updated} 篇论文移至「${targetLabel}」`);
      } catch (err) {
        setPapers(prevPapers);
        setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '批量移动文件夹失败' }));
      }
    },
    [folders, refreshFolders]
  );

  const handleBatchDeletePapers = useCallback(
    async (paperIds: string[]) => {
      if (paperIds.length === 0) return;
      let deletedCount = 0;
      const deletedSet = new Set<string>();
      for (const pid of paperIds) {
        try {
          if (streamAbortsRef.current[pid]) {
            streamAbortsRef.current[pid].abort();
            delete streamAbortsRef.current[pid];
          }
          void cancelPaperAnalysis(pid).catch(() => {});
          await deletePaper(pid);
          deletedSet.add(pid);
          deletedCount += 1;
        } catch {
          // Continue deleting remaining selected papers
        }
      }
      if (deletedSet.size > 0) {
        setPapers((prev) => prev.filter((p) => !deletedSet.has(p.id)));
        setAnalysisTasksByPaperId((prev) => {
          const next = { ...prev };
          for (const pid of deletedSet) delete next[pid];
          return next;
        });
        void refreshFolders();
        setHomeNotice(`已永久删除 ${deletedCount} 篇论文及其解析与批注记录。`);
      }
    },
    [refreshFolders]
  );

  const handleContextExplainPdf = useCallback(
    (text: string, page: number | null, mode: ExplainSelectionMode) => {
      explainTriggerCounterRef.current += 1;
      setExternalPdfExplainRequest({
        text,
        page,
        mode,
        triggerId: explainTriggerCounterRef.current,
      });
    },
    []
  );

  const handleRequestDeletePaper = useCallback(
    (paperId: string) => {
      const target =
        papers.find((p) => p.id === paperId) ??
        (activePaperDetail?.paper.id === paperId ? activePaperDetail.paper : null);
      if (!target) return;
      setDeleteError(null);
      setDeleteTargetPaper(target);
    },
    [papers, activePaperDetail]
  );

  const handleConfirmDeletePaper = useCallback(async () => {
    if (!deleteTargetPaper || deletingPaper) return;
    const target = deleteTargetPaper;
    setDeletingPaper(true);
    setDeleteError(null);
    try {
      // Stop only this paper's running task if active before deleting
      if (streamAbortsRef.current[target.id]) {
        streamAbortsRef.current[target.id].abort();
        delete streamAbortsRef.current[target.id];
      }
      void cancelPaperAnalysis(target.id).catch(() => {});
      await deletePaper(target.id);
      setPapers((prev) => prev.filter((p) => p.id !== target.id));
      setAnalysisTasksByPaperId((prev) => {
        if (!(target.id in prev)) return prev;
        const next = { ...prev };
        delete next[target.id];
        return next;
      });
      const wasActive = activePaperDetail?.paper.id === target.id;
      if (wasActive) {
        quickTermAbortRef.current?.abort();
        setRevisionModalState({ open: false, target: 'flow_graph' });
        setActivePaperDetail(null);
        setActiveHighlight(null);
        setHighlightedNodeIds([]);
        setHighlightedNodeGroupKey(null);
        setSelectedNodeId(null);
        setSelectedInnovationId(null);
        setHistoryOpen(false);
      }
      setDeleteTargetPaper(null);
      const label = target.title || target.filename;
      if (wasActive || !activePaperDetail) {
        setHomeNotice(`已永久删除论文「${label}」及其解析记录与对话历史。`);
      } else {
        showWorkbenchToast('ok', `已删除论文「${label}」`);
      }
    } catch (err) {
      const diag = normalizeErrorDiagnostic(err, { defaultTitle: '删除论文失败' });
      setDeleteError(diag.message || diag.title || '删除论文失败，请稍后重试');
    } finally {
      setDeletingPaper(false);
    }
  }, [deleteTargetPaper, deletingPaper, activePaperDetail, showWorkbenchToast]);

  const handleGoHome = useCallback(() => {
    // IMPORTANT (#9): Returning to Home does NOT cancel running background analyses!
    quickTermAbortRef.current?.abort();
    setRevisionModalState({ open: false, target: 'flow_graph' });
    setActivePaperDetail(null);
    setActiveHighlight(null);
    setHighlightedNodeIds([]);
    setHighlightedNodeGroupKey(null);
    setSelectedNodeId(null);
    setSelectedInnovationId(null);
    setHomeDiagnostic(null);
    setIncompletePromptOpen(false);
    void refreshPapers();
  }, [refreshPapers]);

  const handleSaveSettings = (next: LlmSettings) => {
    setSettings(next);
    saveLlmSettings(next);
  };

  const handleChangeGraphSettings = useCallback((next: GraphDisplaySettings) => {
    setGraphSettings(next);
    saveGraphSettings(next);
  }, []);

  const handlePdfSplitterMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const container = mainColumnsRef.current;
    if (!container) return;

    const startX = e.clientX;
    const startPct = pdfWidthPctRef.current;
    const totalWidth = Math.max(container.getBoundingClientRect().width, 400);
    let latestPct = startPct;
    let rafId: number | null = null;

    setActiveSplitter('pdf');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaPct = ((moveEvent.clientX - startX) / totalWidth) * 100;
      latestPct = Number(Math.min(68, Math.max(22, startPct + deltaPct)).toFixed(2));
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          setPdfWidthPct(latestPct);
        });
      }
    };

    const onMouseUp = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      setPdfWidthPct(latestPct);
      saveLayoutPrefs(latestPct, termDrawerWidthRef.current);
      setActiveSplitter(null);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }, []);

  const handleDrawerSplitterMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = termDrawerWidthRef.current;
    let latestWidth = startWidth;
    let rafId: number | null = null;

    setActiveSplitter('drawer');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaPx = startX - moveEvent.clientX;
      latestWidth = Math.round(Math.min(520, Math.max(240, startWidth + deltaPx)));
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          setTermDrawerWidth(latestWidth);
        });
      }
    };

    const onMouseUp = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      setTermDrawerWidth(latestWidth);
      saveLayoutPrefs(pdfWidthPctRef.current, latestWidth);
      setActiveSplitter(null);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }, []);

  const handleResizeMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const container = rightColRef.current;
      if (!container) return;

      const startY = e.clientY;
      const startRatio = graphRatio;
      const rect = container.getBoundingClientRect();
      const totalHeight = Math.max(rect.height, 300);
      let latestRatio = startRatio;
      let rafId: number | null = null;

      setActiveSplitter('graph');
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'row-resize';

      const onMouseMove = (moveEvent: MouseEvent) => {
        const deltaPct = ((moveEvent.clientY - startY) / totalHeight) * 100;
        latestRatio = Math.min(82, Math.max(35, startRatio + deltaPct));
        if (rafId === null) {
          rafId = window.requestAnimationFrame(() => {
            rafId = null;
            setGraphRatio(latestRatio);
          });
        }
      };

      const onMouseUp = () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        setGraphRatio(latestRatio);
        setActiveSplitter(null);
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
      };

      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
    },
    [graphRatio]
  );

  const handleUsageUpdated = useCallback((usage: InteractionUsageStats) => {
    setActivePaperDetail((prev) =>
      prev
        ? {
            ...prev,
            interaction_usage: usage,
          }
        : prev
    );
  }, []);

  const handleOpenRevision = useCallback(
    (target: RevisionTarget, mode?: RevisionMode, initialInstruction?: string) => {
      setRevisionModalState({ open: true, target, mode, initialInstruction });
    },
    []
  );

  const handleOpenGenerateSurveyOverview = useCallback(() => {
    setInnovationCollapsed(false);
    handleOpenRevision(
      'survey_overview',
      'revise',
      '请结合论文全文生成完整的「主流方法族横向对比表」（涵盖各主流方法流派、核心思想、代表工作、核心优势、主要局限与适用场景）以及「开放挑战与未来研究方向」。'
    );
  }, [handleOpenRevision]);

  const handleClearHighlight = useCallback(() => {
    setActiveHighlight(null);
  }, []);

  const handleOpenSettings = useCallback(() => {
    setSettingsInitialTab('model');
    setSettingsOpen(true);
  }, []);

  const handleOpenGraphSettings = useCallback(() => {
    setSettingsInitialTab('graph');
    setSettingsOpen(true);
  }, []);

  const handleOpenUsageSettings = useCallback(() => {
    setSettingsInitialTab('usage');
    setSettingsOpen(true);
  }, []);

  const handleSubmitRevision = useCallback(
    async (req: RevisePaperRequest, signal?: AbortSignal): Promise<RevisePaperResponse> => {
      if (!activePaperDetail) {
        throw new Error('当前未打开论文');
      }
      const paperId = activePaperDetail.paper.id;
      const res = await revisePaper(paperId, req, settings, signal);

      setActivePaperDetail((prev) => {
        if (!prev || prev.paper.id !== paperId) return prev;
        return {
          ...prev,
          paper: {
            ...prev.paper,
            title: res.analysis.paper_meta.title || prev.paper.title,
            domain: res.analysis.paper_meta.domain || prev.paper.domain,
            paper_type: res.analysis.paper_meta.paper_type || prev.paper.paper_type,
            tags: res.tags ?? prev.paper.tags,
          },
          analysis: res.analysis,
          can_undo: res.can_undo,
          revision_history_count: res.revision_history_count,
          interaction_usage: res.interaction_usage ?? prev.interaction_usage,
        };
      });

      setPapers((prev) =>
        prev.map((p) =>
          p.id === paperId
            ? {
                ...p,
                title: res.analysis.paper_meta.title || p.title,
                domain: res.analysis.paper_meta.domain || p.domain,
                paper_type: res.analysis.paper_meta.paper_type || p.paper_type,
                tags: res.tags ?? p.tags,
              }
            : p
        )
      );

      if (res.revised_targets.includes('flow_graph')) {
        const nextNodeIds = new Set(res.analysis.architecture_graph.nodes.map((n) => n.id));
        setSelectedNodeId((cur) => (cur && nextNodeIds.has(cur) ? cur : null));
        setHighlightedNodeIds((cur) => cur.filter((id) => nextNodeIds.has(id)));
      }
      if (res.revised_targets.includes('innovations')) {
        const nextInnIds = new Set(res.analysis.innovations.map((i) => i.id));
        setSelectedInnovationId((cur) => (cur && nextInnIds.has(cur) ? cur : null));
      }

      silentlyRefreshBalanceIfSupported(settings);
      return res;
    },
    [activePaperDetail, settings, silentlyRefreshBalanceIfSupported]
  );

  const handleQuickSupplementTerms = useCallback(
    async (termsToAdd?: string[]) => {
      if (!activePaperDetail?.analysis) {
        throw new Error('请等待论文完成解析后再补漏术语');
      }
      quickTermAbortRef.current?.abort();
      const controller = new AbortController();
      quickTermAbortRef.current = controller;

      const beforeCount = activePaperDetail.analysis.glossary_and_symbols.length;
      try {
        const res = await handleSubmitRevision(
          {
            target: 'terms',
            mode: 'supplement',
            instruction: '',
            terms_to_add: termsToAdd ?? [],
            language: 'zh',
          },
          controller.signal
        );
        const addedCount = Math.max(
          0,
          res.analysis.glossary_and_symbols.length - beforeCount
        );
        showWorkbenchToast(
          'ok',
          res.change_summary ||
            (addedCount > 0 ? `已补漏 ${addedCount} 个术语/符号` : '已完成术语扫描补漏')
        );
        return { change_summary: res.change_summary, addedCount };
      } finally {
        if (quickTermAbortRef.current === controller) {
          quickTermAbortRef.current = null;
        }
      }
    },
    [activePaperDetail, handleSubmitRevision, showWorkbenchToast]
  );

  const handleUndoRevision = useCallback(async () => {
    if (!activePaperDetail || undoingRevision || !activePaperDetail.can_undo) return;
    const paperId = activePaperDetail.paper.id;
    setUndoingRevision(true);
    try {
      const res = await undoPaperRevision(paperId);
      setActivePaperDetail((prev) => {
        if (!prev || prev.paper.id !== paperId) return prev;
        return {
          ...prev,
          paper: {
            ...prev.paper,
            title: res.analysis.paper_meta.title || prev.paper.title,
            domain: res.analysis.paper_meta.domain || prev.paper.domain,
            paper_type: res.analysis.paper_meta.paper_type || prev.paper.paper_type,
            tags: res.tags ?? prev.paper.tags,
          },
          analysis: res.analysis,
          can_undo: res.can_undo,
          revision_history_count: res.revision_history_count,
        };
      });
      setPapers((prev) =>
        prev.map((p) =>
          p.id === paperId
            ? {
                ...p,
                title: res.analysis.paper_meta.title || p.title,
                domain: res.analysis.paper_meta.domain || p.domain,
                paper_type: res.analysis.paper_meta.paper_type || p.paper_type,
                tags: res.tags ?? p.tags,
              }
            : p
        )
      );
      setSelectedNodeId(null);
      setHighlightedNodeIds([]);
      setHighlightedNodeGroupKey(null);
      showWorkbenchToast('ok', res.restored_summary || '已撤销上一次 AI 局部修正');
    } catch (err) {
      const diag = normalizeErrorDiagnostic(err, { defaultTitle: '撤销上次修正失败' });
      showWorkbenchToast('err', diag.message || diag.title);
      throw err;
    } finally {
      setUndoingRevision(false);
    }
  }, [activePaperDetail, undoingRevision, showWorkbenchToast]);

  const effectiveMeta =
    activePaperDetail?.analysis?.paper_meta ?? partialAnalysis.paper_meta ?? null;
  const effectiveDomain =
    effectiveMeta?.domain ?? activePaperDetail?.paper.domain ?? 'ai_cs';
  const effectivePaperType =
    effectiveMeta?.paper_type ?? activePaperDetail?.paper.paper_type ?? null;
  const effectivePaperTypeForUi =
    stageState.running && activeAnalyzeSurveyMode ? 'review_survey' : effectivePaperType;
  const effectiveIsSurveyMode = isSurveyPaperType(effectivePaperTypeForUi);
  const effectiveSurveyOverview =
    activePaperDetail?.analysis?.survey_overview ?? partialAnalysis.survey_overview ?? null;
  const effectiveDomainProfile = useMemo(
    () => getEffectiveUiProfile(effectiveDomain, effectivePaperTypeForUi),
    [effectiveDomain, effectivePaperTypeForUi]
  );

  const handleTogglePaperSurveyMode = useCallback(async () => {
    if (!activePaperDetail || togglingSurveyMode || stageState.running) return;
    const paperId = activePaperDetail.paper.id;
    const nextMode = !effectiveIsSurveyMode;
    setTogglingSurveyMode(true);
    try {
      const res = await setPaperSurveyMode(paperId, nextMode);
      setActivePaperDetail((prev) => {
        if (!prev || prev.paper.id !== paperId) return prev;
        return {
          ...prev,
          paper: {
            ...prev.paper,
            paper_type: res.paper_type,
          },
          analysis: res.analysis ?? prev.analysis,
          partial_analysis: prev.partial_analysis?.paper_meta
            ? {
                ...prev.partial_analysis,
                paper_meta: {
                  ...prev.partial_analysis.paper_meta,
                  paper_type: res.paper_type,
                },
              }
            : prev.partial_analysis,
        };
      });
      setAnalysisTasksByPaperId((prev) => {
        const cur = prev[paperId];
        if (!cur?.partialAnalysis?.paper_meta) return prev;
        return {
          ...prev,
          [paperId]: {
            ...cur,
            partialAnalysis: {
              ...cur.partialAnalysis,
              paper_meta: {
                ...cur.partialAnalysis.paper_meta,
                paper_type: res.paper_type,
              },
            },
          },
        };
      });
      setPapers((prev) =>
        prev.map((p) => (p.id === paperId ? { ...p, paper_type: res.paper_type } : p))
      );
      if (res.survey_mode) {
        if (res.analysis && !res.analysis.survey_overview) {
          showWorkbenchToast(
            'ok',
            '已开启综述模式（尚未生成主流方法族横向对比表）',
            {
              label: '立即补生成对比表',
              onClick: handleOpenGenerateSurveyOverview,
            }
          );
        } else {
          showWorkbenchToast('ok', '已开启综述模式');
        }
      } else {
        showWorkbenchToast('ok', '已切回常规论文模式');
      }
    } catch (err) {
      const diag = normalizeErrorDiagnostic(err, { defaultTitle: '切换综述模式失败' });
      showWorkbenchToast('err', diag.message || diag.title);
    } finally {
      setTogglingSurveyMode(false);
    }
  }, [
    activePaperDetail,
    togglingSurveyMode,
    stageState.running,
    effectiveIsSurveyMode,
    showWorkbenchToast,
    handleOpenGenerateSurveyOverview,
  ]);
  const effectiveGraph =
    activePaperDetail?.analysis?.architecture_graph ?? partialAnalysis.architecture_graph ?? null;
  const effectiveInnovations = useMemo(
    () => activePaperDetail?.analysis?.innovations ?? partialAnalysis.innovations ?? [],
    [activePaperDetail?.analysis?.innovations, partialAnalysis.innovations]
  );
  const effectiveGlossary = useMemo(
    () =>
      activePaperDetail?.analysis?.glossary_and_symbols ??
      partialAnalysis.glossary_and_symbols ??
      [],
    [activePaperDetail?.analysis?.glossary_and_symbols, partialAnalysis.glossary_and_symbols]
  );

  const handleSelectNode = useCallback((nodeId: string | null) => {
    setSelectedNodeId(nodeId);
    if (nodeId) {
      setHighlightedNodeIds([]);
      setHighlightedNodeGroupKey(null);
    }
  }, []);

  const handleLocateNode = useCallback(
    (node: ArchNode) => {
      toggleHighlight(
        `node:${node.id}`,
        node.anchor_ids,
        node.quote,
        `${effectiveDomainProfile.graph.nodeUnitLabel} · ${node.label}`
      );
    },
    [toggleHighlight, effectiveDomainProfile.graph.nodeUnitLabel]
  );

  const handleSelectInnovationFromGraph = useCallback((innId: string) => {
    setSelectedInnovationId(innId);
    setInnovationCollapsed(false);
  }, []);

  const handleReviseGraph = useCallback(() => {
    handleOpenRevision('flow_graph');
  }, [handleOpenRevision]);

  const handleResumeCurrentPaperAnalysis = useCallback(() => {
    const pid = activePaperIdRef.current;
    if (!pid) return;
    void startStreamingAnalysis(pid, false, settings, true, undefined, effectiveIsSurveyMode);
  }, [startStreamingAnalysis, settings, effectiveIsSurveyMode]);

  const handleRestartCurrentPaperAnalysis = useCallback(() => {
    const pid = activePaperIdRef.current;
    if (!pid) return;
    void startStreamingAnalysis(pid, true, settings, false, undefined, effectiveIsSurveyMode);
  }, [startStreamingAnalysis, settings, effectiveIsSurveyMode]);

  const handleSuggestedQuestionsUpdated = useCallback(
    (paperId: string, questions: string[]) => {
      setActivePaperDetail((prev) => {
        if (!prev || prev.paper.id !== paperId || !prev.analysis) return prev;
        return {
          ...prev,
          analysis: {
            ...prev.analysis,
            suggested_questions: questions,
          },
        };
      });
    },
    []
  );

  const effectiveSuggestedQuestions = useMemo(
    () =>
      activePaperDetail?.analysis?.suggested_questions ??
      partialAnalysis.suggested_questions ??
      null,
    [activePaperDetail?.analysis?.suggested_questions, partialAnalysis.suggested_questions]
  );

  const handleLocateTerm = (term: GlossaryTerm) => {
    toggleHighlight(
      `term:${term.id}`,
      term.first_anchor ? [term.first_anchor] : [],
      term.quote,
      `${term.kind === 'symbol' ? effectiveDomainProfile.glossary.symbolUnitLabel : '术语'} · ${term.term}`
    );
  };

  const handleLocateClaim = (item: InnovationItem) => {
    setSelectedInnovationId(item.id);
    toggleHighlight(`claim:${item.id}`, item.claim_anchors, item.quote, `声称 · ${item.title}`);
  };

  const handleLocateAblation = (item: InnovationItem) => {
    setSelectedInnovationId(item.id);
    toggleHighlight(
      `ablation:${item.id}`,
      item.ablation_anchors,
      item.ablation_evidence,
      `${effectiveDomainProfile.innovation.evidenceLabel} · ${item.title}`
    );
  };

  const handleLocateSurveyAnchor = useCallback(
    (anchor: EvidenceAnchor, familyName: string, familyId: string) => {
      toggleHighlight(
        `survey-fam:${familyId}:${anchor.block_id}`,
        anchor.block_id ? [anchor.block_id] : [],
        anchor.quote,
        `方法流派 · ${familyName} (P.${anchor.page})`
      );
    },
    [toggleHighlight]
  );

  const handleHighlightNodes = (item: InnovationItem) => {
    const groupKey = `inn-nodes:${item.id}`;
    if (highlightedNodeGroupKey === groupKey) {
      setHighlightedNodeGroupKey(null);
      setHighlightedNodeIds([]);
      return;
    }
    setSelectedInnovationId(item.id);
    setHighlightedNodeGroupKey(groupKey);
    setHighlightedNodeIds(item.related_node_ids);
    if (item.related_node_ids.length === 1) {
      setSelectedNodeId(item.related_node_ids[0]);
    }
  };

  const showScannedNotice =
    Boolean(activePaperDetail?.paper.is_scanned) &&
    !isEffectiveVisionEnabled(settings) &&
    !scannedNoticeDismissed;

  const hasStage1Checkpoint = Boolean(
    activePaperDetail &&
      (activePaperDetail.paper.has_partial ||
        activePaperDetail.partial_analysis?.paper_meta ||
        partialAnalysis.paper_meta)
  );
  const checkpointMatchesCurrentModel = Boolean(
    activePaperDetail &&
      activePaperDetail.paper.last_provider === settings.provider &&
      activePaperDetail.paper.last_model === settings.model &&
      (!activePaperDetail.paper.domain_preset ||
        activePaperDetail.paper.domain_preset === domainPreset)
  );
  const canResumeCurrentPaper = hasStage1Checkpoint && checkpointMatchesCurrentModel;

  const handleExportMarkdown = async () => {
    if (!activePaperDetail?.analysis) return;
    try {
      const res = await downloadPaperMarkdown(
        activePaperDetail.analysis,
        activePaperDetail.paper,
        annotations
      );
      if (res.cancelled) return;
      if (res.saved) {
        showWorkbenchToast(
          'ok',
          res.path ? `已导出 Markdown 笔记：${res.path}` : '已导出 Markdown 笔记'
        );
      } else {
        showWorkbenchToast('err', 'Markdown 笔记未能保存，请重试');
      }
    } catch (err) {
      showWorkbenchToast(
        'err',
        `导出 Markdown 失败：${err instanceof Error ? err.message : '未知错误'}`
      );
    }
  };

  const handleCopyBibTeX = async (): Promise<boolean> => {
    if (!activePaperDetail) return false;
    const bib = generateBibTeX(activePaperDetail);
    const ok = await copyTextReliable(bib);
    if (ok) {
      showWorkbenchToast('ok', '已复制 BibTeX 引用格式到剪贴板');
    } else {
      showWorkbenchToast('err', '复制 BibTeX 失败，请重试');
    }
    return ok;
  };

  return (
    <div className="relative h-screen w-screen overflow-hidden flex flex-col bg-paper-50 dark:bg-slate-950 text-ink-900 dark:text-slate-100">
      <ContextMenu
        onExplainPdfSelection={activePaperDetail ? handleContextExplainPdf : undefined}
        onNotify={showWorkbenchToast}
      />

      {/* Full-Window Drop Overlay on Home View */}
      {windowFileDragOver && !activePaperDetail && (
        <div className="fixed inset-0 z-50 bg-indigo-950/35 dark:bg-slate-950/70 backdrop-blur-[2px] flex items-center justify-center p-6 pointer-events-none">
          <div className="rounded-2xl border-2 border-dashed border-indigo-400 dark:border-indigo-400 bg-white/95 dark:bg-slate-900/95 px-10 py-8 shadow-2xl text-center space-y-2.5 max-w-md">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-500/20 border border-indigo-200 dark:border-indigo-500/40 flex items-center justify-center text-indigo-600 dark:text-indigo-300">
              <FileUp className="w-6 h-6" />
            </div>
            <p className="text-base font-semibold text-ink-900 dark:text-slate-100">
              松开鼠标即可导入 PDF 论文（支持一次拖入多篇）
            </p>
            <p className="text-xs text-ink-500 dark:text-slate-400">
              单篇将自动打开并按「
              {DOMAIN_PRESET_OPTIONS.find((d) => d.id === domainPreset)?.shortLabel || '自动识别'}
              {importSurveyMode ? ' · 综述模式' : ''}
              」启动流式解析；多篇将自动批量入库
              {autoAnalyzeMulti ? '并并发解析' : ''}
            </p>
          </div>
        </div>
      )}

      {!activePaperDetail ? (
        <HomePage
          papers={papers}
          folders={folders}
          loadingPapers={loadingPapers}
          busyAction={busyAction}
          batchProgress={batchProgress}
          analysisTasksByPaperId={analysisTasksByPaperId}
          autoAnalyzeMulti={autoAnalyzeMulti}
          onChangeAutoAnalyzeMulti={handleChangeAutoAnalyzeMulti}
          demoOptions={demoOptions}
          settings={settings}
          health={health}
          domainPreset={domainPreset}
          onChangeDomainPreset={handleChangeDomainPreset}
          surveyMode={importSurveyMode}
          onChangeSurveyMode={setImportSurveyMode}
          errorDiagnostic={homeDiagnostic}
          noticeMessage={homeNotice}
          onDismissError={() => setHomeDiagnostic(null)}
          onDismissNotice={() => setHomeNotice(null)}
          onCancelImport={handleCancelImport}
          onCancelBatchQueue={handleCancelBatchQueue}
          onRetryLastAction={() => lastHomeRetryRef.current?.()}
          onUploadFiles={handleUploadFiles}
          onImportUrl={handleImportUrl}
          onOpenDemo={handleOpenDemo}
          onSelectPaper={(id) => openPaperById(id, 'prompt')}
          onStartAnalysis={handleStartBackgroundPaperAnalysis}
          onStopAnalysis={handleStopPaperAnalysis}
          onStartBatchAnalysis={handleStartBatchAnalysis}
          onDeletePaper={handleRequestDeletePaper}
          onToggleFavorite={handleToggleFavorite}
          onUpdatePaperTags={handleUpdatePaperTags}
          onCreateFolder={handleCreateFolder}
          onRenameFolder={handleRenameFolder}
          onDeleteFolder={handleDeleteFolder}
          onMovePaperToFolder={handleMovePaperToFolder}
          onBatchMoveToFolder={handleBatchMoveToFolder}
          onBatchDeletePapers={handleBatchDeletePapers}
          onOpenSettings={handleOpenSettings}
          themeMode={themeMode}
          onChangeTheme={setThemeMode}
        />
      ) : (
        <>
          <TopBar
            paper={activePaperDetail.paper}
            analysis={activePaperDetail.analysis}
            interactionUsage={activePaperDetail.interaction_usage ?? null}
            domain={effectiveDomain}
            actualSpent={actualSpent}
            partialMetaTitle={effectiveMeta?.title}
            stageState={stageState}
            runningTasksCount={runningTasksCount}
            backgroundRunningCount={backgroundRunningCount}
            termCount={effectiveGlossary.length}
            termDrawerOpen={termDrawerOpen}
            onToggleTermDrawer={() => setTermDrawerOpen((v) => !v)}
            onGoHome={handleGoHome}
            onOpenHistory={() => setHistoryOpen(true)}
            onReanalyze={() => {
              setReanalyzeSurveyMode(effectiveIsSurveyMode);
              setReanalyzeConfirmOpen(true);
            }}
            onOpenRevision={
              activePaperDetail.analysis && !stageState.running
                ? () => handleOpenRevision('auto')
                : undefined
            }
            onStopAnalysis={handleStopActiveAnalysis}
            onExportMarkdown={handleExportMarkdown}
            onCopyBibTeX={handleCopyBibTeX}
            onToggleFavorite={() =>
              void handleToggleFavorite(
                activePaperDetail.paper.id,
                !activePaperDetail.paper.is_favorite
              )
            }
            onOpenSettings={handleOpenSettings}
            onOpenUsageSettings={handleOpenUsageSettings}
            settings={settings}
            themeMode={themeMode}
            onChangeTheme={setThemeMode}
          />

          {/* Workbench Toast Feedback (e.g. Markdown export result) */}
          {workbenchToast && (
            <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 max-w-[90vw]">
              <div
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border shadow-lg text-xs font-medium backdrop-blur-md ${
                  workbenchToast.type === 'ok'
                    ? 'bg-emerald-50/95 dark:bg-emerald-950/95 border-emerald-200 dark:border-emerald-500/40 text-emerald-900 dark:text-emerald-200'
                    : 'bg-rose-50/95 dark:bg-rose-950/95 border-rose-200 dark:border-rose-500/40 text-rose-900 dark:text-rose-200'
                }`}
              >
                {workbenchToast.type === 'ok' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                )}
                <span className="truncate">{workbenchToast.text}</span>
                {workbenchToast.actionLabel && workbenchToast.onAction && (
                  <button
                    type="button"
                    onClick={() => {
                      const action = workbenchToast.onAction;
                      setWorkbenchToast(null);
                      action?.();
                    }}
                    className="px-2.5 py-0.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-semibold shadow-sm transition-colors shrink-0 whitespace-nowrap"
                  >
                    {workbenchToast.actionLabel}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setWorkbenchToast(null)}
                  className="p-0.5 rounded opacity-70 hover:opacity-100 shrink-0"
                  aria-label="关闭提示"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            </div>
          )}

          {/* Scanned PDF Gentle Notice Banner */}
          {showScannedNotice && (
            <div className="shrink-0 bg-amber-50/95 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-500/35 px-4 py-1.5 flex items-center justify-between gap-3 text-xs text-amber-950 dark:text-amber-200">
              <div className="flex items-center gap-2 min-w-0">
                <ScanEye className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span className="truncate">
                  检测到该 PDF 可能是扫描版（提取文本极少），建议在模型设置中启用支持视觉的模型（如 Gemini、DeepSeek V4.1 Flash 或自定义视觉模型）并开启「多模态视觉增强」后重新解析。
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleOpenSettings}
                  className="px-2.5 py-0.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white font-medium text-[11px]"
                >
                  前往开启视觉模式
                </button>
                <button
                  type="button"
                  onClick={() => setScannedNoticeDismissed(true)}
                  className="p-0.5 rounded text-amber-700 dark:text-amber-300 hover:bg-amber-200/70 dark:hover:bg-amber-500/20"
                  aria-label="关闭提示"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Structured Analysis Error Diagnostic Card inside Workbench */}
          {stageState.error && (
            <div className="shrink-0 px-3.5 py-2 bg-paper-50 dark:bg-slate-950 border-b border-paper-200 dark:border-slate-800">
              <ErrorDiagnosticBanner
                compact
                diagnostic={stageState.error}
                onDismiss={() => {
                  const pid = activePaperDetail.paper.id;
                  setAnalysisTasksByPaperId((prev) => {
                    const cur = prev[pid];
                    if (!cur) return prev;
                    return { ...prev, [pid]: { ...cur, error: null } };
                  });
                }}
                onOpenSettings={handleOpenSettings}
                onRetry={() =>
                  startStreamingAnalysis(
                    activePaperDetail.paper.id,
                    !canResumeCurrentPaper,
                    settings,
                    canResumeCurrentPaper,
                    undefined,
                    effectiveIsSurveyMode
                  )
                }
                onUploadLocal={handleGoHome}
              />
            </div>
          )}

          {/* Core Resizable 3-Pane Workbench */}
          <div className="flex-1 flex min-h-0 overflow-hidden">
            <div ref={mainColumnsRef} className="flex-1 flex min-w-0 min-h-0 overflow-hidden">
              {/* Left Pane: PDF Viewer (Lazy Loaded, Collapsible) */}
              <div
                style={pdfCollapsed ? undefined : { width: `${pdfWidthPct}%` }}
                className={
                  pdfCollapsed ? 'hidden' : 'min-w-[240px] h-full shrink-0 overflow-hidden'
                }
              >
                <Suspense fallback={<WorkbenchPaneSkeleton label="正在加载 PDF 原文阅读器..." />}>
                  <PdfViewer
                    paperId={activePaperDetail.paper.id}
                    pdfUrl={getPaperPdfUrl(activePaperDetail.paper.id)}
                    blocks={activePaperDetail.blocks}
                    activeHighlight={activeHighlight}
                    onClearHighlight={handleClearHighlight}
                    llmSettings={settings}
                    externalExplainRequest={externalPdfExplainRequest}
                    onOpenSettings={handleOpenSettings}
                    onUsageUpdated={handleUsageUpdated}
                    annotations={annotations}
                    activeAnnotationId={activeAnnotationId}
                    onCreateAnnotation={handleCreateAnnotation}
                    onUpdateAnnotation={handleUpdateAnnotation}
                    onDeleteAnnotation={handleDeleteAnnotation}
                    onSelectAnnotation={handleSelectAnnotationFromPdf}
                    showNoteIcons={settings.showPdfNoteIcons !== false}
                    onToggleNoteIcons={handleToggleShowPdfNoteIcons}
                    onSnipToChat={handleSnipToChat}
                    initialPage={activePaperInitialPage}
                    onCurrentPageChange={handleCurrentPageChange}
                  />
                </Suspense>
              </div>

              {/* Vertical Drag Splitter 1 */}
              {!pdfCollapsed && (
                <div
                  onMouseDown={handlePdfSplitterMouseDown}
                  onDoubleClick={() => {
                    setPdfWidthPct(DEFAULT_PDF_WIDTH_PCT);
                    saveLayoutPrefs(DEFAULT_PDF_WIDTH_PCT, termDrawerWidthRef.current);
                  }}
                  title="左右拖动调节 PDF 宽度（双击恢复默认）"
                  className={`w-[6px] shrink-0 cursor-col-resize relative group flex items-center justify-center border-x border-transparent dark:border-slate-700/75 transition-colors ${
                    activeSplitter === 'pdf'
                      ? 'bg-indigo-200/80 dark:bg-indigo-500/40'
                      : 'bg-paper-200/80 dark:bg-slate-800/95 hover:bg-indigo-100/80 dark:hover:bg-indigo-500/30'
                  }`}
                >
                  <div
                    className={`w-[2px] h-full transition-colors ${
                      activeSplitter === 'pdf'
                        ? 'bg-indigo-500 dark:bg-indigo-400'
                        : 'bg-transparent dark:bg-slate-600/60 group-hover:bg-indigo-400'
                    }`}
                  />
                  <div className="pointer-events-none absolute w-1 h-9 rounded-full bg-paper-300 dark:bg-slate-400/85 group-hover:bg-indigo-500 dark:group-hover:bg-indigo-300 transition-colors" />
                </div>
              )}

              {/* Middle Pane: Compact Tab Switcher (结构化精读 | 论文追问 | 批注笔记) */}
              <div className="flex-1 min-w-[280px] h-full flex flex-col overflow-hidden">
                <div className="h-9 shrink-0 px-3 bg-white/95 dark:bg-slate-900 border-b border-paper-200 dark:border-slate-800 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => setPdfCollapsed((v) => !v)}
                      className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11.5px] font-medium transition-colors shrink-0 ${
                        pdfCollapsed
                          ? 'bg-indigo-50 dark:bg-indigo-500/20 border-indigo-300 dark:border-indigo-500/45 text-indigo-700 dark:text-indigo-200 hover:bg-indigo-100 dark:hover:bg-indigo-500/30 shadow-sm'
                          : 'bg-white dark:bg-slate-800/80 border-paper-200 dark:border-slate-700 text-ink-600 dark:text-slate-300 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-100 dark:hover:bg-slate-800'
                      }`}
                      title={
                        pdfCollapsed
                          ? '展开左侧 PDF 原文窗口'
                          : '隐藏左侧 PDF 原文窗口，全宽阅读分析与笔记'
                      }
                    >
                      {pdfCollapsed ? (
                        <>
                          <PanelLeftOpen className="w-3.5 h-3.5 shrink-0" />
                          <span>展开 PDF</span>
                        </>
                      ) : (
                        <>
                          <PanelLeftClose className="w-3.5 h-3.5 shrink-0" />
                          <span className="hidden sm:inline">隐藏 PDF</span>
                        </>
                      )}
                    </button>

                    <div
                      role="tablist"
                      aria-label="分析视图切换"
                      className="inline-flex items-center rounded-lg bg-paper-100/90 dark:bg-slate-800/90 p-0.5 border border-paper-200/80 dark:border-slate-700"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={rightPaneTab === 'reading'}
                        onClick={() => setRightPaneTab('reading')}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-all ${
                          rightPaneTab === 'reading'
                            ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-200 shadow-sm'
                            : 'text-ink-600 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100'
                        }`}
                      >
                        <LayoutPanelTop className="w-3.5 h-3.5" />
                        <span>结构化精读</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={rightPaneTab === 'chat'}
                        onClick={() => setRightPaneTab('chat')}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-all ${
                          rightPaneTab === 'chat'
                            ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-200 shadow-sm'
                            : 'text-ink-600 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100'
                        }`}
                      >
                        <MessageSquareText className="w-3.5 h-3.5" />
                        <span>论文追问</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={rightPaneTab === 'annotations'}
                        onClick={() => setRightPaneTab('annotations')}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-all ${
                          rightPaneTab === 'annotations'
                            ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-200 shadow-sm'
                            : 'text-ink-600 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100'
                        }`}
                      >
                        <StickyNote className="w-3.5 h-3.5" />
                        <span>批注笔记</span>
                        {annotations.length > 0 && (
                          <span className="font-mono text-[10px] px-1.5 py-0.5 leading-none rounded-full bg-indigo-100/90 dark:bg-indigo-500/25 text-indigo-700 dark:text-indigo-200">
                            {annotations.length}
                          </span>
                        )}
                      </button>
                    </div>
                  </div>

                  {activePaperDetail.paper.is_scanned && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-500/35 shrink-0">
                      <ScanEye className="w-3 h-3" />
                      <span>扫描版 · 视觉直读</span>
                    </span>
                  )}
                </div>

                <div
                  className={
                    rightPaneTab === 'reading'
                      ? 'flex-1 flex flex-col min-h-0 overflow-hidden'
                      : 'hidden'
                  }
                >
                  {effectiveMeta && (
                    <Suspense fallback={null}>
                      <SummaryBanner
                        meta={effectiveMeta}
                        paper={activePaperDetail.paper}
                        paperType={effectivePaperTypeForUi}
                        hasSurveyOverview={Boolean(effectiveSurveyOverview)}
                        collapsed={summaryCollapsed}
                        onCollapsedChange={handleChangeSummaryCollapsed}
                        onGenerateSurveyOverview={
                          activePaperDetail.analysis && !stageState.running
                            ? handleOpenGenerateSurveyOverview
                            : undefined
                        }
                        onReviseSummary={
                          activePaperDetail.analysis && !stageState.running
                            ? () => handleOpenRevision('summary')
                            : undefined
                        }
                      />
                    </Suspense>
                  )}

                  <div ref={rightColRef} className="flex-1 flex flex-col min-h-0 overflow-hidden">
                    <div
                      style={{
                        height: innovationCollapsed ? 'calc(100% - 40px)' : `${graphRatio}%`,
                      }}
                      className="min-h-[180px] overflow-hidden"
                    >
                      <Suspense
                        fallback={<WorkbenchPaneSkeleton label="正在加载交互方法图谱画布..." />}
                      >
                        <ArchGraph
                          graph={effectiveGraph}
                          domain={effectiveDomain}
                          paperType={effectivePaperTypeForUi}
                          innovations={effectiveInnovations}
                          graphSettings={graphSettings}
                          onOpenGraphSettings={handleOpenGraphSettings}
                          suppressEscape={
                            settingsOpen ||
                            revisionModalState.open ||
                            Boolean(deleteTargetPaper)
                          }
                          highlightedNodeIds={highlightedNodeIds}
                          selectedNodeId={selectedNodeId}
                          activeHighlightKey={activeHighlight?.highlightKey ?? null}
                          onSelectNode={handleSelectNode}
                          onLocateNode={handleLocateNode}
                          onSelectInnovation={handleSelectInnovationFromGraph}
                          onReviseGraph={
                            activePaperDetail.analysis && !stageState.running
                              ? handleReviseGraph
                              : undefined
                          }
                          isStreaming={stageState.running}
                          elapsedText={
                            stageState.running
                              ? formatElapsedTime(stageState.elapsedSec)
                              : undefined
                          }
                          stageMessage={stageState.message}
                          stoppedManually={Boolean(stageState.stoppedManually)}
                          canResumePartial={canResumeCurrentPaper}
                          onResumeAnalysis={handleResumeCurrentPaperAnalysis}
                          onRestartAnalysis={handleRestartCurrentPaperAnalysis}
                          onOpenSettings={handleOpenSettings}
                          isDark={isDark}
                        />
                      </Suspense>
                    </div>

                    {!innovationCollapsed && (
                      <div
                        onMouseDown={handleResizeMouseDown}
                        onDoubleClick={() => setGraphRatio(64)}
                        className="h-2 shrink-0 bg-paper-100 dark:bg-slate-800/95 hover:bg-indigo-100 dark:hover:bg-indigo-500/30 border-y border-paper-200 dark:border-slate-700 cursor-row-resize flex items-center justify-center transition-colors group"
                        title="上下拖动调节架构图与创新点面板高度（双击恢复默认）"
                      >
                        <GripHorizontal className="w-4 h-3 text-ink-400 dark:text-slate-400 group-hover:text-indigo-600 dark:group-hover:text-indigo-300" />
                      </div>
                    )}

                    <div
                      style={{
                        height: innovationCollapsed ? '40px' : `${100 - graphRatio}%`,
                      }}
                      className="min-h-[40px] flex-1 overflow-hidden"
                    >
                      <Suspense
                        fallback={<WorkbenchPaneSkeleton label="正在加载创新与证据核验面板..." />}
                      >
                        <InnovationPanel
                          innovations={effectiveInnovations}
                          domain={effectiveDomain}
                          paperType={effectivePaperTypeForUi}
                          surveyOverview={effectiveSurveyOverview}
                          collapsed={innovationCollapsed}
                          onToggleCollapse={() => setInnovationCollapsed((v) => !v)}
                          selectedInnovationId={selectedInnovationId}
                          activeHighlightKey={activeHighlight?.highlightKey ?? null}
                          activeNodeGroupKey={highlightedNodeGroupKey}
                          onLocateClaim={handleLocateClaim}
                          onLocateAblation={handleLocateAblation}
                          onHighlightNodes={handleHighlightNodes}
                          onLocateSurveyAnchor={handleLocateSurveyAnchor}
                          onReviseInnovations={
                            activePaperDetail.analysis && !stageState.running
                              ? () => handleOpenRevision('innovations')
                              : undefined
                          }
                          onReviseSurveyOverview={
                            activePaperDetail.analysis && !stageState.running
                              ? () =>
                                  effectiveSurveyOverview
                                    ? handleOpenRevision('survey_overview')
                                    : handleOpenGenerateSurveyOverview()
                              : undefined
                          }
                          isStreaming={stageState.running}
                        />
                      </Suspense>
                    </div>
                  </div>
                </div>

                <div
                  className={
                    rightPaneTab === 'chat' ? 'flex-1 min-h-0 overflow-hidden' : 'hidden'
                  }
                >
                  <Suspense
                    fallback={<WorkbenchPaneSkeleton label="正在加载论文追问对话面板..." />}
                  >
                    <PaperChatPanel
                      paperId={activePaperDetail.paper.id}
                      paperTitle={
                        effectiveMeta?.title ||
                        activePaperDetail.paper.title ||
                        activePaperDetail.paper.filename
                      }
                      pageCount={activePaperDetail.paper.page_count}
                      domain={effectiveDomain}
                      suggestedQuestions={effectiveSuggestedQuestions}
                      isAnalyzing={stageState.running}
                      isActiveTab={rightPaneTab === 'chat'}
                      settings={settings}
                      pendingSnipImage={pendingSnipImage}
                      onLocateAnchor={handleLocateChatAnchor}
                      onOpenSettings={handleOpenSettings}
                      onUsageUpdated={handleUsageUpdated}
                      onSuggestedQuestionsUpdated={handleSuggestedQuestionsUpdated}
                    />
                  </Suspense>
                </div>

                <div
                  className={
                    rightPaneTab === 'annotations' ? 'flex-1 min-h-0 overflow-hidden' : 'hidden'
                  }
                >
                  <Suspense fallback={<WorkbenchPaneSkeleton label="正在加载批注与笔记面板..." />}>
                    <AnnotationPanel
                      annotations={annotations}
                      loading={loadingAnnotations}
                      pageCount={activePaperDetail.paper.page_count}
                      activeAnnotationId={activeAnnotationId}
                      onSelectAnnotation={handleSelectAnnotationFromPanel}
                      onCreateAnnotation={handleCreateAnnotation}
                      onUpdateAnnotation={handleUpdateAnnotation}
                      onDeleteAnnotation={handleDeleteAnnotation}
                    />
                  </Suspense>
                </div>
              </div>
            </div>

            {termDrawerOpen && (
              <div
                onMouseDown={handleDrawerSplitterMouseDown}
                onDoubleClick={() => {
                  setTermDrawerWidth(DEFAULT_DRAWER_WIDTH_PX);
                  saveLayoutPrefs(pdfWidthPctRef.current, DEFAULT_DRAWER_WIDTH_PX);
                }}
                title="左右拖动调节术语抽屉宽度（双击恢复默认）"
                className={`w-[6px] shrink-0 cursor-col-resize relative group flex items-center justify-center border-x border-transparent dark:border-slate-700/75 transition-colors ${
                  activeSplitter === 'drawer'
                    ? 'bg-indigo-200/80 dark:bg-indigo-500/40'
                    : 'bg-paper-200/80 dark:bg-slate-800/95 hover:bg-indigo-100/80 dark:hover:bg-indigo-500/30'
                }`}
              >
                <div
                  className={`w-[2px] h-full transition-colors ${
                    activeSplitter === 'drawer'
                      ? 'bg-indigo-500 dark:bg-indigo-400'
                      : 'bg-transparent dark:bg-slate-600/60 group-hover:bg-indigo-400'
                  }`}
                />
                <div className="pointer-events-none absolute w-1 h-9 rounded-full bg-paper-300 dark:bg-slate-400/85 group-hover:bg-indigo-500 dark:group-hover:bg-indigo-300 transition-colors" />
              </div>
            )}

            {termDrawerOpen && (
              <Suspense
                fallback={
                  <div
                    style={{ width: `${termDrawerWidth}px` }}
                    className="shrink-0 h-full border-l border-paper-200 dark:border-slate-800"
                  >
                    <WorkbenchPaneSkeleton label="正在加载术语与符号抽屉..." />
                  </div>
                }
              >
                <TermDrawer
                  key={activePaperDetail.paper.id}
                  open={termDrawerOpen}
                  width={termDrawerWidth}
                  onClose={() => setTermDrawerOpen(false)}
                  items={effectiveGlossary}
                  domain={effectiveDomain}
                  activeHighlightKey={activeHighlight?.highlightKey ?? null}
                  onLocateTerm={handleLocateTerm}
                  onClearHighlight={() => setActiveHighlight(null)}
                  isStreaming={stageState.running}
                  canRevise={Boolean(activePaperDetail.analysis)}
                  canUndo={Boolean(activePaperDetail.can_undo)}
                  undoing={undoingRevision}
                  onQuickSupplementTerms={handleQuickSupplementTerms}
                  onOpenRevision={(mode) => handleOpenRevision('terms', mode)}
                  onUndoRevision={handleUndoRevision}
                  onOpenSettings={() => setSettingsOpen(true)}
                />
              </Suspense>
            )}
          </div>
        </>
      )}

      <HistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        papers={papers}
        folders={folders}
        activePaperId={activePaperDetail?.paper.id ?? null}
        analysisTasksByPaperId={analysisTasksByPaperId}
        onSelectPaper={(id) => openPaperById(id, 'prompt')}
        onDeletePaper={handleRequestDeletePaper}
        onStartAnalysis={handleStartBackgroundPaperAnalysis}
        onStopAnalysis={handleStopPaperAnalysis}
        onUploadFiles={handleUploadFiles}
      />

      <DeletePaperModal
        paper={deleteTargetPaper}
        isActivePaper={Boolean(
          deleteTargetPaper && activePaperDetail?.paper.id === deleteTargetPaper.id
        )}
        deleting={deletingPaper}
        errorMessage={deleteError}
        onCancel={() => {
          if (!deletingPaper) {
            setDeleteTargetPaper(null);
            setDeleteError(null);
          }
        }}
        onConfirm={handleConfirmDeletePaper}
      />

      {revisionModalState.open && activePaperDetail?.analysis && (
        <Suspense fallback={null}>
          <RevisionModal
            open={revisionModalState.open}
            initialTarget={revisionModalState.target}
            initialMode={revisionModalState.mode}
            initialInstruction={revisionModalState.initialInstruction}
            paperTitle={
              effectiveMeta?.title ||
              activePaperDetail.paper.title ||
              activePaperDetail.paper.filename
            }
            domain={effectiveDomain}
            paperType={effectivePaperType}
            settings={settings}
            canUndo={Boolean(activePaperDetail.can_undo)}
            revisionHistoryCount={activePaperDetail.revision_history_count ?? 0}
            undoing={undoingRevision}
            suppressEscape={settingsOpen}
            onClose={() => setRevisionModalState((prev) => ({ ...prev, open: false }))}
            onSubmitRevision={handleSubmitRevision}
            onUndoRevision={handleUndoRevision}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        </Suspense>
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            open={settingsOpen}
            initialTab={settingsInitialTab}
            onClose={() => {
              setSettingsOpen(false);
              setSettingsInitialTab('model');
            }}
            settings={settings}
            onSave={handleSaveSettings}
            onClearAllKeys={() => setCachedBalance(null)}
            graphSettings={graphSettings}
            onChangeGraphSettings={handleChangeGraphSettings}
            health={health}
            cachedBalance={cachedBalance}
            onBalanceLoaded={setCachedBalance}
            themeMode={themeMode}
            onChangeTheme={setThemeMode}
            domainPreset={domainPreset}
            onChangeDomainPreset={handleChangeDomainPreset}
            activePaper={activePaperDetail?.paper ?? null}
            activeAnalysis={activePaperDetail?.analysis ?? null}
            interactionUsage={activePaperDetail?.interaction_usage ?? null}
            actualSpent={actualSpent}
            isSurveyMode={effectiveIsSurveyMode}
            togglingSurveyMode={togglingSurveyMode}
            onToggleSurveyMode={
              activePaperDetail ? () => void handleTogglePaperSurveyMode() : undefined
            }
            isAnalyzing={stageState.running}
            onReanalyzePaper={
              activePaperDetail
                ? () => {
                    setSettingsOpen(false);
                    setReanalyzeSurveyMode(effectiveIsSurveyMode);
                    setReanalyzeConfirmOpen(true);
                  }
                : undefined
            }
            autoAnalyzeMulti={autoAnalyzeMulti}
            onChangeAutoAnalyzeMulti={handleChangeAutoAnalyzeMulti}
            showPdfNoteIcons={settings.showPdfNoteIcons !== false}
            onChangeShowPdfNoteIcons={handleToggleShowPdfNoteIcons}
          />
        </Suspense>
      )}

      {/* Long Paper Token & Cost Pre-Analysis Confirmation Modal */}
      {longPaperEstimateModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/45 dark:bg-black/65 backdrop-blur-[2px] p-4"
          onClick={() => setLongPaperEstimateModal(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200/80 dark:border-amber-500/35 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0">
                <Coins className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-ink-900 dark:text-slate-100">
                    长论文解析预估确认
                  </h3>
                  <span className="px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[10px] font-semibold">
                    较长篇幅
                  </span>
                </div>
                <p className="text-xs text-ink-500 dark:text-slate-400 mt-1 leading-relaxed">
                  检测到该论文篇幅较长（{longPaperEstimateModal.estimate.page_count} 页 / 约{' '}
                  {longPaperEstimateModal.estimate.estimated_input_tokens.toLocaleString()} 输入
                  Tokens），以下为调用前估算参考，确认后再启动解析：
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-paper-50 dark:bg-slate-800/80 border border-paper-200 dark:border-slate-700 px-3.5 py-3 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-500 dark:text-slate-400">当前论文</span>
                <span className="font-medium text-ink-900 dark:text-slate-100 truncate max-w-[230px]">
                  {longPaperEstimateModal.paperTitle}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-500 dark:text-slate-400">当前模型</span>
                <span className="font-mono font-medium text-ink-900 dark:text-slate-100 truncate max-w-[230px]">
                  {formatProviderModelLabel(settings)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-paper-200/70 dark:border-slate-700">
                <span className="text-ink-500 dark:text-slate-400">论文页数 / 视觉图像</span>
                <span className="font-mono text-ink-800 dark:text-slate-200">
                  {longPaperEstimateModal.estimate.page_count} 页 ·{' '}
                  {longPaperEstimateModal.estimate.vision_image_count} 张图
                  {longPaperEstimateModal.estimate.is_scanned ? '（扫描版）' : ''}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-500 dark:text-slate-400">估算输入 / 输出 Token</span>
                <span className="font-mono text-ink-800 dark:text-slate-200">
                  {longPaperEstimateModal.estimate.estimated_input_tokens.toLocaleString()} /{' '}
                  {longPaperEstimateModal.estimate.estimated_output_tokens.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-paper-200/70 dark:border-slate-700">
                <span className="text-ink-500 dark:text-slate-400">参考费用（估算参考）</span>
                <span className="font-mono font-semibold text-amber-800 dark:text-amber-300">
                  {formatEstimatedCostText(longPaperEstimateModal.estimate)}
                </span>
              </div>
              {longPaperEstimateModal.estimate.currency_note && (
                <p className="text-[10.5px] text-ink-400 dark:text-slate-500 leading-relaxed pt-0.5">
                  {longPaperEstimateModal.estimate.currency_note}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => setLongPaperEstimateModal(null)}
                className="px-3 py-1.5 rounded-xl text-xs font-medium text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
              >
                取消（先看原文）
              </button>
              <button
                type="button"
                onClick={() => {
                  setLongPaperEstimateModal(null);
                  setSettingsOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border border-paper-300 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-800 dark:text-slate-200 transition-colors"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>切换更经济模型</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = longPaperEstimateModal;
                  setLongPaperEstimateModal(null);
                  void startStreamingAnalysis(
                    target.paperId,
                    target.force,
                    settings,
                    target.resume,
                    target.presetOverride,
                    Boolean(target.surveyMode)
                  );
                }}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition-colors"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>确认开始解析</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Incomplete History Paper Confirmation Modal */}
      {incompletePromptOpen &&
        activePaperDetail &&
        !activePaperDetail.analysis &&
        !stageState.running && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/45 dark:bg-black/65 backdrop-blur-[2px] p-4">
            <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 shadow-2xl p-5 space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200/80 dark:border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0">
                  <AlertCircle className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-ink-900 dark:text-slate-100">
                    该论文上次解析尚未完成
                  </h3>
                  <p className="text-xs text-ink-500 dark:text-slate-400 mt-1 leading-relaxed">
                    {canResumeCurrentPaper
                      ? '检测到同一模型与学科预设已保存 Stage 1 断点（速览与术语表），你可以直接继续完成剩余的方法图谱与证据核验解析，也可以完全重跑或先浏览原文。'
                      : hasStage1Checkpoint && activePaperDetail.paper.last_model
                        ? `检测到该论文曾由 ${activePaperDetail.paper.last_model} 完成部分 Stage 1 解析，但当前模型或学科预设已切换。建议使用当前配置重新完整解析，或暂不解析先浏览原文。`
                        : '该论文尚未完成完整结构化解析，为避免意外消耗 Token 额度，请选择是否立即使用当前模型开始解析。'}
                  </p>
                </div>
              </div>

              <div className="rounded-xl bg-paper-50 dark:bg-slate-800/80 border border-paper-200 dark:border-slate-700 px-3.5 py-2.5 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ink-500 dark:text-slate-400 shrink-0">论文标题</span>
                  <span className="font-medium text-ink-900 dark:text-slate-100 truncate max-w-[230px]">
                    {activePaperDetail.paper.title || activePaperDetail.paper.filename}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ink-500 dark:text-slate-400 shrink-0">当前模型</span>
                  <span className="font-mono font-medium text-ink-900 dark:text-slate-100 truncate max-w-[230px]">
                    {formatProviderModelLabel(settings)}
                  </span>
                </div>
                {hasStage1Checkpoint && (
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-paper-200/70 dark:border-slate-700">
                    <span className="text-ink-500 dark:text-slate-400 shrink-0">Stage 1 断点</span>
                    <span
                      className={`font-medium ${
                        canResumeCurrentPaper
                          ? 'text-emerald-700 dark:text-emerald-300'
                          : 'text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {canResumeCurrentPaper
                        ? '已保存（同模型可直接续跑）'
                        : `由 ${activePaperDetail.paper.last_model || '其他模型'} 保存`}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setIncompletePromptOpen(false)}
                  className="px-3 py-1.5 rounded-xl text-xs font-medium text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
                >
                  暂不解析（先看原文）
                </button>
                {canResumeCurrentPaper ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const targetId = activePaperDetail.paper.id;
                        const targetTitle =
                          activePaperDetail.paper.title || activePaperDetail.paper.filename;
                        setIncompletePromptOpen(false);
                        void requestAnalysisWithEstimateCheck(
                          targetId,
                          targetTitle,
                          true,
                          settings,
                          false,
                          undefined,
                          effectiveIsSurveyMode
                        );
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border border-paper-300 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-800 dark:text-slate-200 transition-colors"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>完全重新解析</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const targetId = activePaperDetail.paper.id;
                        const targetTitle =
                          activePaperDetail.paper.title || activePaperDetail.paper.filename;
                        setIncompletePromptOpen(false);
                        void requestAnalysisWithEstimateCheck(
                          targetId,
                          targetTitle,
                          false,
                          settings,
                          true,
                          undefined,
                          effectiveIsSurveyMode
                        );
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition-colors"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>继续完成解析</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      const targetId = activePaperDetail.paper.id;
                      const targetTitle =
                        activePaperDetail.paper.title || activePaperDetail.paper.filename;
                      setIncompletePromptOpen(false);
                      void requestAnalysisWithEstimateCheck(
                        targetId,
                        targetTitle,
                        true,
                        settings,
                        false,
                        undefined,
                        effectiveIsSurveyMode
                      );
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>使用当前模型重新解析</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

      {/* Re-analyze Confirmation Modal */}
      {reanalyzeConfirmOpen && activePaperDetail && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/45 dark:bg-black/65 backdrop-blur-[2px] p-4"
          onClick={() => setReanalyzeConfirmOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200/80 dark:border-indigo-500/30 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
                <RefreshCw className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-ink-900 dark:text-slate-100">
                  确认重新解析当前论文？
                </h3>
                <p className="text-xs text-ink-500 dark:text-slate-400 mt-1 leading-relaxed">
                  重新解析将覆盖当前本地缓存的方法图谱、核心证据核验与术语结果，并重新调用大模型消耗对应 Token 额度。
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-paper-50 dark:bg-slate-800/80 border border-paper-200 dark:border-slate-700 px-3.5 py-2.5 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-500 dark:text-slate-400">当前服务商与模型</span>
                <span className="font-mono font-medium text-ink-900 dark:text-slate-100 truncate max-w-[230px]">
                  {formatProviderModelLabel(settings)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-500 dark:text-slate-400 shrink-0">解析学科预设</span>
                <select
                  value={domainPreset}
                  onChange={(e) => handleChangeDomainPreset(e.target.value as DomainPreset)}
                  className="rounded-lg border border-paper-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-1 text-xs text-ink-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none"
                >
                  {DOMAIN_PRESET_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-500 dark:text-slate-400 shrink-0">
                  综述模式（全章分层 + 对比表）
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={reanalyzeSurveyMode}
                  onClick={() => setReanalyzeSurveyMode((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-medium transition-colors ${
                    reanalyzeSurveyMode
                      ? 'bg-teal-50 dark:bg-teal-500/20 border-teal-300 dark:border-teal-500/50 text-teal-800 dark:text-teal-200'
                      : 'bg-white dark:bg-slate-800 border-paper-300 dark:border-slate-600 text-ink-600 dark:text-slate-300'
                  }`}
                >
                  <span>{reanalyzeSurveyMode ? '已开启' : '自动识别'}</span>
                  <span
                    className={`relative inline-flex h-3.5 w-6 items-center rounded-full transition-colors ${
                      reanalyzeSurveyMode
                        ? 'bg-teal-600 dark:bg-teal-400'
                        : 'bg-paper-300 dark:bg-slate-600'
                    }`}
                  >
                    <span
                      className={`inline-block h-2.5 w-2.5 rounded-full bg-white shadow-sm transition-transform ${
                        reanalyzeSurveyMode ? 'translate-x-3' : 'translate-x-0.5'
                      }`}
                    />
                  </span>
                </button>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-500 dark:text-slate-400">思考强度 / 视觉模式</span>
                <span className="font-mono text-ink-800 dark:text-slate-200">
                  {formatReasoningEffortLabel(settings.reasoningEffort)} /{' '}
                  {isEffectiveVisionEnabled(settings) ? '视觉开启' : '纯文本'}
                </span>
              </div>
              {activePaperDetail.analysis?.usage_stats && (
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-paper-200/70 dark:border-slate-700">
                  <span className="text-ink-500 dark:text-slate-400">上次解析参考</span>
                  <span className="font-mono text-ink-700 dark:text-slate-300">
                    {activePaperDetail.analysis.usage_stats.duration_sec.toFixed(1)}s ·{' '}
                    {activePaperDetail.analysis.usage_stats.total_tokens.toLocaleString()} tokens
                  </span>
                </div>
              )}

              {/* Pre-analysis Token & Reference Cost Estimate */}
              <div className="pt-1.5 border-t border-paper-200/70 dark:border-slate-700 space-y-1">
                {loadingReanalyzeEstimate ? (
                  <div className="flex items-center gap-1.5 text-[11px] text-ink-400 dark:text-slate-400">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    <span>正在估算本次解析 Token 与参考费用...</span>
                  </div>
                ) : reanalyzeEstimate ? (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ink-500 dark:text-slate-400 flex items-center gap-1">
                        <span>估算输入 / 输出</span>
                        {reanalyzeEstimate.warn_long_paper && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-[10px] font-semibold">
                            <AlertTriangle className="w-2.5 h-2.5" />
                            长文
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-ink-800 dark:text-slate-200">
                        {reanalyzeEstimate.estimated_input_tokens.toLocaleString()} /{' '}
                        {reanalyzeEstimate.estimated_output_tokens.toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ink-500 dark:text-slate-400">
                        参考费用（{reanalyzeEstimate.vision_image_count} 图 · 估算参考）
                      </span>
                      <span className="font-mono font-semibold text-indigo-700 dark:text-indigo-300">
                        {formatEstimatedCostText(reanalyzeEstimate)}
                      </span>
                    </div>
                  </>
                ) : null}
              </div>
            </div>

            <div className="flex items-center justify-end flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => setReanalyzeConfirmOpen(false)}
                className="px-3.5 py-1.5 rounded-xl text-xs font-medium text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
              >
                取消
              </button>
              {reanalyzeEstimate?.warn_long_paper && (
                <button
                  type="button"
                  onClick={() => {
                    setReanalyzeConfirmOpen(false);
                    setSettingsOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border border-paper-300 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-800 dark:text-slate-200 transition-colors"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>切换更经济模型</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const targetId = activePaperDetail.paper.id;
                  setReanalyzeConfirmOpen(false);
                  startStreamingAnalysis(
                    targetId,
                    true,
                    settings,
                    false,
                    domainPreset,
                    reanalyzeSurveyMode
                  );
                }}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>确认重新解析</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
