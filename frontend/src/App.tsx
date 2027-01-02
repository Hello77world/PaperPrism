import {
  lazy,
  type SetStateAction,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Coins,
  ExternalLink,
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
  Sparkles,
  StickyNote,
  X,
} from 'lucide-react';
import type {
  AccountBalanceResponse,
  ActiveHighlight,
  ActualSpentInfo,
  ArchNode,
  ChatAnchor,
  DomainPreset,
  EstimateResponse,
  EvidenceAnchor,
  ExplainSelectionMode,
  GlossaryTerm,
  GraphDisplaySettings,
  HealthResponse,
  InnovationItem,
  InteractionUsageStats,
  LlmSettings,
  PaperDetailResponse,
  PaperUploadResponse,
  RevisePaperRequest,
  RevisePaperResponse,
  RevisionMode,
  RevisionTarget,
  SearchResultItem,
  UpdateCheckResponse,
} from './types';
import {
  checkAppUpdate,
  fetchAccountBalance,
  getHealth,
  getPaperDetail,
  getPaperPdfUrl,
  importPaperByUrl,
  normalizeErrorDiagnostic,
  openDemoPaper,
  revisePaper,
  setPaperSurveyMode,
  undoPaperRevision,
  uploadPaper,
} from './lib/api';
import {
  applyAnalysisTextSizeToDom,
  formatProviderModelLabel,
  formatReasoningEffortLabel,
  hydrateSettingsFromSecureStorage,
  isEffectiveVisionEnabled,
  loadAnalysisTextSize,
  loadDefaultDomainPreset,
  loadGraphSettings,
  loadLlmSettings,
  loadPdfNightMode,
  readMigratedStorageItem,
  saveAnalysisTextSize,
  saveDefaultDomainPreset,
  saveGraphSettings,
  saveLlmSettings,
  savePdfNightMode,
  type AnalysisTextSize,
} from './lib/settings';
import {
  DOMAIN_PRESET_OPTIONS,
  getEffectiveUiProfile,
  isSurveyPaperType,
} from './lib/domainProfiles';
import { useTheme } from './lib/theme';
import { useAnalysisTasks } from './hooks/useAnalysisTasks';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { usePaperAnnotations } from './hooks/usePaperAnnotations';
import { usePaperLibrary } from './hooks/usePaperLibrary';
import { useWorkbenchLayout } from './hooks/useWorkbenchLayout';
import { useWindowFileDrop } from './hooks/useWindowFileDrop';
import { downloadPaperMarkdown, generateBibTeX } from './lib/exportMarkdown';
import {
  clearIgnoredUpdateVersion,
  getIgnoredUpdateVersion,
  markSilentUpdateCheckDone,
  setIgnoredUpdateVersion,
  shouldRunSilentUpdateCheck,
  shouldShowUpdatePrompt,
} from './lib/updateCheck';
import { HomePage } from './components/HomePage';
import { formatElapsedTime, TopBar } from './components/TopBar';
import { HistoryDrawer } from './components/HistoryDrawer';
import { DeletePaperModal } from './components/DeletePaperModal';
import { ErrorBoundary } from './components/ErrorBoundary';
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

const AUTO_ANALYZE_MULTI_STORAGE_KEY = 'paperprism_auto_analyze_multi_v1';
const LEGACY_AUTO_ANALYZE_MULTI_STORAGE_KEY = 'paperlens_auto_analyze_multi_v1';
const LAST_PAGE_STORAGE_PREFIX = 'paperprism_last_page_';
const LEGACY_LAST_PAGE_STORAGE_PREFIX = 'paperlens_last_page_';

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

export default function App() {
  const { themeMode, isDark, setThemeMode } = useTheme();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [settings, setSettings] = useState<LlmSettings>(() => loadLlmSettings());
  const [graphSettings, setGraphSettings] = useState<GraphDisplaySettings>(() =>
    loadGraphSettings()
  );
  const [pdfNightMode, setPdfNightMode] = useState<boolean>(() => loadPdfNightMode());
  const [analysisTextSize, setAnalysisTextSize] = useState<AnalysisTextSize>(() =>
    loadAnalysisTextSize()
  );

  useEffect(() => {
    applyAnalysisTextSizeToDom(analysisTextSize);
  }, [analysisTextSize]);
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
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResponse | null>(null);
  const [ignoredUpdateVersion, setIgnoredUpdateVersionState] = useState<string | null>(() =>
    getIgnoredUpdateVersion()
  );
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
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

  const [activePaperDetail, setActivePaperDetail] = useState<PaperDetailResponse | null>(null);
  const [rightPaneTab, setRightPaneTabState] = useState<'reading' | 'chat' | 'annotations'>('reading');
  const [visitedRightTabs, setVisitedRightTabs] = useState<{
    reading: boolean;
    chat: boolean;
    annotations: boolean;
  }>({ reading: true, chat: false, annotations: false });

  const setRightPaneTab = useCallback(
    (next: SetStateAction<'reading' | 'chat' | 'annotations'>) => {
      setRightPaneTabState((prev) => {
        const resolved = typeof next === 'function' ? next(prev) : next;
        setVisitedRightTabs((v) => (v[resolved] ? v : { ...v, [resolved]: true }));
        return resolved;
      });
    },
    []
  );

  const {
    pdfCollapsed,
    setPdfCollapsed,
    pdfCollapsedRef,
    summaryCollapsed,
    handleChangeSummaryCollapsed,
    termDrawerOpen,
    setTermDrawerOpen,
    termDrawerOverlay,
    innovationCollapsed,
    setInnovationCollapsed,
    graphRatio: _graphRatio,
    pdfWidthPct: _pdfWidthPct,
    termDrawerWidth,
    setWorkbenchEl,
    mainColumnsRef,
    rightColRef,
    splitterGuideRef,
    handlePdfSplitterMouseDown,
    handleDrawerSplitterMouseDown,
    handleResizeMouseDown,
    resetPdfWidth,
    resetTermDrawerWidth,
    resetGraphRatio,
  } = useWorkbenchLayout();
  const [pendingSnipImage, setPendingSnipImage] = useState<PendingSnipImage | null>(null);
  const [externalPdfExplainRequest, setExternalPdfExplainRequest] =
    useState<ExternalPdfExplainRequest | null>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [scannedNoticeDismissed, setScannedNoticeDismissed] = useState(false);

  const [activeHighlight, setActiveHighlight] = useState<ActiveHighlight | null>(null);
  const [highlightedNodeIds, setHighlightedNodeIds] = useState<string[]>([]);
  const [highlightedNodeGroupKey, setHighlightedNodeGroupKey] = useState<string | null>(null);
  const highlightedNodeGroupKeyRef = useRef<string | null>(null);
  highlightedNodeGroupKeyRef.current = highlightedNodeGroupKey;
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedInnovationId, setSelectedInnovationId] = useState<string | null>(null);

  const [revisionModalState, setRevisionModalState] = useState<{
    open: boolean;
    target: RevisionTarget;
    mode?: RevisionMode;
    initialInstruction?: string;
  }>({ open: false, target: 'flow_graph' });
  const [undoingRevision, setUndoingRevision] = useState(false);

  const activePaperIdRef = useRef<string | null>(null);
  activePaperIdRef.current = activePaperDetail?.paper.id ?? null;
  const activeHighlightRef = useRef<ActiveHighlight | null>(null);
  activeHighlightRef.current = activeHighlight;
  const jumpExpandRafRef = useRef<number | null>(null);
  const openRequestSeqRef = useRef(0);
  const quickTermAbortRef = useRef<AbortController | null>(null);
  const workbenchToastTimerRef = useRef<number | null>(null);
  const triggerCounterRef = useRef(0);
  const explainTriggerCounterRef = useRef(0);
  const stopPaperTaskForDeleteRef = useRef<(paperId: string) => void>(() => {});
  const removePaperTasksRef = useRef<(paperIds: Iterable<string>) => void>(() => {});
  const openPaperByIdRef = useRef<
    (
      paperId: string,
      incompleteMode?: 'auto' | 'prompt',
      surveyModeOverride?: boolean,
      searchJump?: SearchResultItem
    ) => Promise<void>
  >(async () => {});

  const activePaperId = activePaperDetail?.paper.id ?? null;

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

  const clearActivePaperAfterDelete = useCallback(() => {
    quickTermAbortRef.current?.abort();
    setRevisionModalState({ open: false, target: 'flow_graph' });
    setActivePaperDetail(null);
    setActiveHighlight(null);
    setHighlightedNodeIds([]);
    setHighlightedNodeGroupKey(null);
    setSelectedNodeId(null);
    setSelectedInnovationId(null);
    setHistoryOpen(false);
  }, []);

  const {
    papers,
    setPapers,
    papersRef,
    folders,
    demoOptions,
    loadingPapers,
    busyAction,
    setBusyAction,
    batchProgress,
    setBatchProgress,
    homeDiagnostic,
    setHomeDiagnostic,
    homeNotice,
    setHomeNotice,
    lastHomeRetryRef,
    deleteTargetPaper,
    setDeleteTargetPaper,
    deletingPaper,
    deleteError,
    setDeleteError,
    importAbortRef,
    batchCancelRef,
    refreshFolders,
    refreshPapers,
    loadDemoOptions,
    handleCancelImport,
    handleCancelBatchQueue,
    handleToggleFavorite,
    handleRequestDeletePaper,
    handleConfirmDeletePaper,
    libraryActions,
  } = usePaperLibrary({
    activePaperDetail,
    setActivePaperDetail,
    showWorkbenchToast,
    onStopPaperTaskForDelete: (pid) => stopPaperTaskForDeleteRef.current(pid),
    onRemovePaperTasks: (pids) => removePaperTasksRef.current(pids),
    onClearActivePaperAfterDelete: clearActivePaperAfterDelete,
  });

  const {
    analysisTasksByPaperId,
    setAnalysisTasksByPaperId,
    analysisTasksRef,
    stageState,
    activeAnalyzeSurveyMode,
    partialAnalysis,
    runningTasksCount,
    backgroundRunningCount,
    longPaperEstimateModal,
    setLongPaperEstimateModal,
    reanalyzeEstimate,
    loadingReanalyzeEstimate,
    hydrateRunningTasks,
    startStreamingAnalysis,
    handleStopPaperAnalysis,
    handleStopActiveAnalysis,
    stopPaperTaskForDelete,
    removePaperTasks,
    requestAnalysisWithEstimateCheck,
    handleStartBackgroundPaperAnalysis,
    analysisActions,
  } = useAnalysisTasks({
    activePaperId,
    activePaperIdRef,
    activePaperDetail,
    setActivePaperDetail,
    papersRef,
    settings,
    domainPreset,
    importSurveyMode,
    reanalyzeConfirmOpen,
    refreshPapers,
    showWorkbenchToast,
    setHomeNotice,
    setIncompletePromptOpen,
    openPaperByIdRef,
    supportsBalanceQuery,
    silentlyRefreshBalanceIfSupported,
    setActualSpent,
  });
  stopPaperTaskForDeleteRef.current = stopPaperTaskForDelete;
  removePaperTasksRef.current = removePaperTasks;

  const {
    annotations,
    loadingAnnotations,
    activeAnnotationId,
    pendingAnnotationIdRef,
    handleCreateAnnotation,
    handleUpdateAnnotation,
    handleDeleteAnnotation,
    handleSelectAnnotationFromPanel,
    handleSelectAnnotationFromPdf,
  } = usePaperAnnotations({
    activePaperId,
    activePaperIdRef,
    pdfCollapsedRef,
    setPdfCollapsed,
    jumpExpandRafRef,
    setRightPaneTab,
    showWorkbenchToast,
  });

  useEffect(() => {
    getHealth()
      .then(setHealth)
      .catch(() => setHealth(null));
    loadDemoOptions();
    void refreshPapers();
    void refreshFolders();
    hydrateRunningTasks();
  }, [hydrateRunningTasks, loadDemoOptions, refreshFolders, refreshPapers]);

  // Silent non-blocking update check on startup (24h cooldown; silent on offline/error/latest)
  useEffect(() => {
    if (!shouldRunSilentUpdateCheck()) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      checkAppUpdate(false, controller.signal)
        .then((res) => {
          if (cancelled) return;
          if (res.status === 'ok') {
            markSilentUpdateCheckDone();
            setUpdateInfo(res);
          }
        })
        .catch(() => {
          // Stay completely silent on offline or transient errors
        });
    }, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, []);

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

  useEffect(() => {
    return () => {
      quickTermAbortRef.current?.abort();
      if (workbenchToastTimerRef.current) {
        window.clearTimeout(workbenchToastTimerRef.current);
      }
      if (jumpExpandRafRef.current !== null) {
        window.cancelAnimationFrame(jumpExpandRafRef.current);
        jumpExpandRafRef.current = null;
      }
    };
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

  const hasConfirmDialogOpen =
    reanalyzeConfirmOpen || incompletePromptOpen || Boolean(longPaperEstimateModal);

  useKeyboardShortcuts({
    readingShortcutsEnabled: Boolean(activePaperId),
    hasBlockingModal:
      settingsOpen ||
      revisionModalState.open ||
      Boolean(deleteTargetPaper) ||
      hasConfirmDialogOpen,
    confirmDialogOpen: hasConfirmDialogOpen,
    onTogglePdfCollapsed: () => setPdfCollapsed((v) => !v),
    onSelectRightPaneTab: setRightPaneTab,
    onCloseConfirmDialogs: () => {
      setReanalyzeConfirmOpen(false);
      setIncompletePromptOpen(false);
      setLongPaperEstimateModal(null);
    },
  });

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
    [pdfCollapsedRef, setPdfCollapsed]
  );

  const openPaperById = useCallback(
    async (
      paperId: string,
      incompleteMode: 'auto' | 'prompt' = 'auto',
      surveyModeOverride?: boolean,
      searchJump?: SearchResultItem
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
      pendingAnnotationIdRef.current =
        searchJump?.source_type === 'annotation' ? (searchJump.annotation_id ?? null) : null;
      const initialRightTab = searchJump?.source_type === 'annotation' ? 'annotations' : 'reading';
      setRightPaneTabState(initialRightTab);
      setVisitedRightTabs({
        reading: initialRightTab === 'reading',
        chat: false,
        annotations: initialRightTab === 'annotations',
      });

      try {
        const detail = await getPaperDetail(paperId);
        if (openRequestSeqRef.current !== reqSeq) return;
        setActivePaperDetail(detail);
        void refreshPapers();

        if (searchJump) {
          if (searchJump.source_type === 'term') {
            setTermDrawerOpen(true);
          }
          const hasPageOrAnchor = Boolean(searchJump.anchor_id || searchJump.page);
          const shouldHighlight =
            hasPageOrAnchor &&
            (searchJump.source_type === 'text' ||
              searchJump.source_type === 'term' ||
              (searchJump.source_type === 'annotation' && !searchJump.annotation_id));
          if (shouldHighlight) {
            setPdfCollapsed(false);
            triggerCounterRef.current += 1;
            const cleanedQuote = searchJump.snippet?.replace(/^…|…$/g, '').trim() || undefined;
            const labelPrefix =
              searchJump.source_type === 'term'
                ? '术语定位'
                : searchJump.source_type === 'annotation'
                  ? '批注定位'
                  : '搜索定位';
            setActiveHighlight({
              highlightKey: `search:${searchJump.source_type}:${searchJump.anchor_id ?? searchJump.term_id ?? searchJump.page ?? 0}:${triggerCounterRef.current}`,
              anchorIds: searchJump.anchor_id ? [searchJump.anchor_id] : [],
              quote: cleanedQuote,
              page: searchJump.page ?? undefined,
              label: searchJump.page ? `${labelPrefix} · P.${searchJump.page}` : labelPrefix,
              triggerId: triggerCounterRef.current,
            });
          }
        }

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
    [
      analysisTasksRef,
      lastHomeRetryRef,
      pendingAnnotationIdRef,
      refreshPapers,
      requestAnalysisWithEstimateCheck,
      setAnalysisTasksByPaperId,
      setHomeDiagnostic,
      setLongPaperEstimateModal,
      setPdfCollapsed,
      setTermDrawerOpen,
      settings,
    ]
  );
  openPaperByIdRef.current = openPaperById;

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
    [
      importAbortRef,
      importSurveyMode,
      lastHomeRetryRef,
      openPaperById,
      setBusyAction,
      setHomeDiagnostic,
      setHomeNotice,
    ]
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
      batchCancelRef,
      importAbortRef,
      setBatchProgress,
      setBusyAction,
      setHomeDiagnostic,
      setHomeNotice,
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
    [
      importAbortRef,
      importSurveyMode,
      lastHomeRetryRef,
      openPaperById,
      setBusyAction,
      setHomeDiagnostic,
      setHomeNotice,
    ]
  );

  const windowFileDragOver = useWindowFileDrop({
    enabled: !activePaperDetail && !busyAction,
    onDropFiles: handleUploadFiles,
  });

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
  }, [pdfCollapsedRef, setPdfCollapsed]);

  const handleSnipToChat = useCallback((payload: { dataUrl: string; page: number }) => {
    setRightPaneTab('chat');
    setPendingSnipImage({
      dataUrl: payload.dataUrl,
      page: payload.page,
      id: Date.now(),
    });
  }, [setRightPaneTab]);

  const handleToggleShowPdfNoteIcons = useCallback((show: boolean) => {
    setSettings((prev) => {
      const next: LlmSettings = { ...prev, showPdfNoteIcons: show };
      saveLlmSettings(next);
      return next;
    });
  }, []);

  const handleTogglePdfNightMode = useCallback((enabled: boolean) => {
    setPdfNightMode(enabled);
    savePdfNightMode(enabled);
  }, []);

  const handleChangeAnalysisTextSize = useCallback((size: AnalysisTextSize) => {
    setAnalysisTextSize(size);
    saveAnalysisTextSize(size);
    applyAnalysisTextSizeToDom(size);
  }, []);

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
  }, [refreshPapers, setHomeDiagnostic]);

  const handleSaveSettings = (next: LlmSettings) => {
    setSettings(next);
    saveLlmSettings(next);
  };

  const handleChangeGraphSettings = useCallback((next: GraphDisplaySettings) => {
    setGraphSettings(next);
    saveGraphSettings(next);
  }, []);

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
  }, [handleOpenRevision, setInnovationCollapsed]);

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

  const handleOpenAboutSettings = useCallback(() => {
    setSettingsInitialTab('about');
    setSettingsOpen(true);
  }, []);

  const handleIgnoreUpdateVersion = useCallback((version: string) => {
    const saved = setIgnoredUpdateVersion(version);
    setIgnoredUpdateVersionState(saved);
    setUpdateBannerDismissed(true);
  }, []);

  const handleClearIgnoredUpdateVersion = useCallback(() => {
    clearIgnoredUpdateVersion();
    setIgnoredUpdateVersionState(null);
    setUpdateBannerDismissed(false);
  }, []);

  const hasAvailableUpdateNotice = shouldShowUpdatePrompt(updateInfo, ignoredUpdateVersion);
  const showUpdateNoticeBanner = hasAvailableUpdateNotice && !updateBannerDismissed;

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
    [activePaperDetail, setPapers, settings, silentlyRefreshBalanceIfSupported]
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
            (addedCount > 0 ? `已补漏 ${addedCount} 个术语/符号` : '已完成术语扫描补漏'),
          !termDrawerOpen
            ? {
                label: '打开术语表',
                onClick: () => setTermDrawerOpen(true),
              }
            : undefined
        );
        return { change_summary: res.change_summary, addedCount };
      } finally {
        if (quickTermAbortRef.current === controller) {
          quickTermAbortRef.current = null;
        }
      }
    },
    [activePaperDetail, handleSubmitRevision, setTermDrawerOpen, showWorkbenchToast, termDrawerOpen]
  );

  const handleAddTermFromPdf = useCallback(
    async (term: string) => {
      const trimmed = term.trim();
      if (!trimmed) return;
      return await handleQuickSupplementTerms([trimmed]);
    },
    [handleQuickSupplementTerms]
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
  }, [activePaperDetail, setPapers, showWorkbenchToast, undoingRevision]);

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
    setAnalysisTasksByPaperId,
    setPapers,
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

  const handleSelectInnovationFromGraph = useCallback(
    (innId: string) => {
      setSelectedInnovationId(innId);
      setInnovationCollapsed(false);
    },
    [setInnovationCollapsed]
  );

  const handleReviseGraph = useCallback(() => {
    handleOpenRevision('flow_graph');
  }, [handleOpenRevision]);

  const handleReviseSummary = useCallback(() => {
    handleOpenRevision('summary');
  }, [handleOpenRevision]);

  const handleToggleInnovationCollapse = useCallback(() => {
    setInnovationCollapsed((v) => !v);
  }, [setInnovationCollapsed]);

  const handleReviseInnovations = useCallback(() => {
    handleOpenRevision('innovations');
  }, [handleOpenRevision]);

  const handleReviseSurveyOverview = useCallback(() => {
    if (effectiveSurveyOverview) {
      handleOpenRevision('survey_overview');
    } else {
      handleOpenGenerateSurveyOverview();
    }
  }, [effectiveSurveyOverview, handleOpenRevision, handleOpenGenerateSurveyOverview]);

  const handleCloseTermDrawer = useCallback(() => {
    setTermDrawerOpen(false);
  }, [setTermDrawerOpen]);

  const handleOpenTermsRevision = useCallback(
    (mode?: RevisionMode) => {
      handleOpenRevision('terms', mode);
    },
    [handleOpenRevision]
  );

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

  const handleLocateTerm = useCallback(
    (term: GlossaryTerm) => {
      toggleHighlight(
        `term:${term.id}`,
        term.first_anchor ? [term.first_anchor] : [],
        term.quote,
        `${term.kind === 'symbol' ? effectiveDomainProfile.glossary.symbolUnitLabel : '术语'} · ${term.term}`
      );
    },
    [toggleHighlight, effectiveDomainProfile.glossary.symbolUnitLabel]
  );

  const handleLocateClaim = useCallback(
    (item: InnovationItem) => {
      setSelectedInnovationId(item.id);
      toggleHighlight(`claim:${item.id}`, item.claim_anchors, item.quote, `声称 · ${item.title}`);
    },
    [toggleHighlight]
  );

  const handleLocateAblation = useCallback(
    (item: InnovationItem) => {
      setSelectedInnovationId(item.id);
      toggleHighlight(
        `ablation:${item.id}`,
        item.ablation_anchors,
        item.ablation_evidence,
        `${effectiveDomainProfile.innovation.evidenceLabel} · ${item.title}`
      );
    },
    [toggleHighlight, effectiveDomainProfile.innovation.evidenceLabel]
  );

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

  const handleHighlightNodes = useCallback((item: InnovationItem) => {
    const groupKey = `inn-nodes:${item.id}`;
    if (highlightedNodeGroupKeyRef.current === groupKey) {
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
  }, []);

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
    <div className="relative h-screen w-screen overflow-hidden flex flex-col bg-surface-canvas text-ink-900">
      <ContextMenu
        onExplainPdfSelection={activePaperDetail ? handleContextExplainPdf : undefined}
        onNotify={showWorkbenchToast}
      />

      {/* Full-Window Drop Overlay on Home View */}
      {windowFileDragOver && !activePaperDetail && (
        <div className="fixed inset-0 z-50 bg-ink-900/35 dark:bg-black/65 backdrop-blur-[2px] flex items-center justify-center p-6 pointer-events-none">
          <div className="rounded-2xl border-2 border-dashed border-accent bg-surface-elevated/95 px-10 py-8 shadow-popover text-center space-y-2.5 max-w-md">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-accent-soft border border-accent-border flex items-center justify-center text-accent">
              <FileUp className="w-6 h-6" aria-hidden="true" />
            </div>
            <p className="text-base font-serif font-semibold text-ink-900">
              松开鼠标即可导入 PDF 论文（支持一次拖入多篇）
            </p>
            <p className="text-xs text-ink-500 leading-relaxed">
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
          onOpenSearchResult={(item) => void openPaperById(item.paper_id, 'prompt', undefined, item)}
          analysisActions={analysisActions}
          libraryActions={libraryActions}
          onDeletePaper={handleRequestDeletePaper}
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
            hasUpdateAvailable={hasAvailableUpdateNotice}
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
          <div ref={setWorkbenchEl} className="relative flex-1 flex min-h-0 overflow-hidden">
            {/* GPU-composited ghost guide line for zero-reflow splitter dragging */}
            <div ref={splitterGuideRef} aria-hidden="true" className="pp-splitter-guide" />
            <div ref={mainColumnsRef} className="flex-1 flex min-w-0 min-h-0 overflow-hidden">
              {/* Left Pane: PDF Viewer (Lazy Loaded, Collapsible) */}
              <div
                style={pdfCollapsed ? undefined : { width: 'var(--pp-pdf-width, 46%)' }}
                className={
                  pdfCollapsed
                    ? 'hidden'
                    : 'pp-pane-shell pp-resize-pane-content min-w-[240px] h-full shrink-0 overflow-hidden'
                }
              >
                <ErrorBoundary
                  mode="panel"
                  title="PDF 原文阅读器"
                  resetKey={activePaperDetail.paper.id}
                  onGoHome={handleGoHome}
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
                      nightMode={pdfNightMode}
                      onToggleNightMode={handleTogglePdfNightMode}
                      onAddTerm={handleAddTermFromPdf}
                      onSnipToChat={handleSnipToChat}
                      initialPage={activePaperInitialPage}
                      onCurrentPageChange={handleCurrentPageChange}
                    />
                  </Suspense>
                </ErrorBoundary>
              </div>

              {/* Vertical Drag Splitter 1 */}
              {!pdfCollapsed && (
                <div
                  data-splitter="pdf"
                  onMouseDown={handlePdfSplitterMouseDown}
                  onDoubleClick={resetPdfWidth}
                  title="左右拖动调节 PDF 宽度（双击恢复默认）"
                  className="w-[5px] shrink-0 cursor-col-resize relative group flex items-center justify-center transition-colors bg-line-subtle/80 hover:bg-accent-soft"
                >
                  <div
                    data-splitter-bar=""
                    className="w-[1px] h-full transition-colors bg-line-strong/70 group-hover:w-[2px] group-hover:bg-accent"
                  />
                  <div className="pointer-events-none absolute w-1 h-8 rounded-full bg-line-strong opacity-60 group-hover:opacity-100 group-hover:bg-accent transition-all" />
                </div>
              )}

              {/* Middle Pane: Compact Tab Switcher (结构化精读 | 论文追问 | 批注笔记) */}
              <div className="flex-1 min-w-[280px] h-full flex flex-col overflow-hidden bg-surface-panel">
                <div className="h-10 shrink-0 px-3 bg-surface-panel border-b border-line-subtle flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => setPdfCollapsed((v) => !v)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11.5px] font-medium transition-colors shrink-0 cursor-pointer ${
                        pdfCollapsed
                          ? 'bg-accent-soft border-accent-border text-accent-ink hover:bg-accent hover:text-accent-fg hover:border-accent shadow-card'
                          : 'border-transparent text-ink-600 hover:text-ink-900 hover:bg-surface-subtle'
                      }`}
                      title={
                        pdfCollapsed
                          ? '展开左侧 PDF 原文窗口'
                          : '隐藏左侧 PDF 原文窗口，全宽阅读分析与笔记'
                      }
                    >
                      {pdfCollapsed ? (
                        <>
                          <PanelLeftOpen className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>展开 PDF</span>
                        </>
                      ) : (
                        <>
                          <PanelLeftClose className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span className="hidden sm:inline">隐藏 PDF</span>
                        </>
                      )}
                    </button>

                    <div
                      role="tablist"
                      aria-label="分析视图切换"
                      className="inline-flex items-center rounded-lg bg-surface-subtle p-0.5 border border-line-subtle"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={rightPaneTab === 'reading'}
                        onClick={() => setRightPaneTab('reading')}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-all cursor-pointer ${
                          rightPaneTab === 'reading'
                            ? 'bg-surface-panel text-accent-ink shadow-card font-semibold'
                            : 'text-ink-600 hover:text-ink-900'
                        }`}
                      >
                        <LayoutPanelTop className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>结构化精读</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={rightPaneTab === 'chat'}
                        onClick={() => setRightPaneTab('chat')}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-all cursor-pointer ${
                          rightPaneTab === 'chat'
                            ? 'bg-surface-panel text-accent-ink shadow-card font-semibold'
                            : 'text-ink-600 hover:text-ink-900'
                        }`}
                      >
                        <MessageSquareText className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>论文追问</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={rightPaneTab === 'annotations'}
                        onClick={() => setRightPaneTab('annotations')}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-all cursor-pointer ${
                          rightPaneTab === 'annotations'
                            ? 'bg-surface-panel text-accent-ink shadow-card font-semibold'
                            : 'text-ink-600 hover:text-ink-900'
                        }`}
                      >
                        <StickyNote className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>批注笔记</span>
                        {annotations.length > 0 && (
                          <span className="font-mono pp-tabular text-[10px] px-1.5 py-0.5 leading-none rounded-full bg-accent-soft text-accent-ink">
                            {annotations.length}
                          </span>
                        )}
                      </button>
                    </div>
                  </div>

                  {activePaperDetail.paper.is_scanned && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-500/35 shrink-0">
                      <ScanEye className="w-3 h-3" aria-hidden="true" />
                      <span>扫描版 · 视觉直读</span>
                    </span>
                  )}
                </div>

                {/* Stacked Visibility Deck: keeps laid-out trees warm for <1ms tab switching without display:none reflow */}
                <div className="relative flex-1 min-h-0 overflow-hidden">
                  {visitedRightTabs.reading && (
                    <div
                      data-tab-active={rightPaneTab === 'reading' ? 'true' : 'false'}
                      aria-hidden={rightPaneTab !== 'reading'}
                      className="pp-tab-deck-pane flex flex-col min-h-0 overflow-hidden"
                    >
                      {effectiveMeta && (
                        <div className="pp-analysis-scope shrink-0">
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
                                  ? handleReviseSummary
                                  : undefined
                              }
                            />
                          </Suspense>
                        </div>
                      )}

                      <div ref={rightColRef} className="flex-1 flex flex-col min-h-0 overflow-hidden">
                        <div
                          style={{
                            height: innovationCollapsed
                              ? 'calc(100% - 40px)'
                              : 'var(--pp-graph-ratio, 64%)',
                          }}
                          className="pp-pane-shell pp-resize-pane-content shrink-0 min-h-[180px] overflow-hidden"
                        >
                          <ErrorBoundary
                            mode="panel"
                            title="交互方法图谱"
                            resetKey={activePaperDetail.paper.id}
                            onGoHome={handleGoHome}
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
                          </ErrorBoundary>
                        </div>

                        {!innovationCollapsed && (
                          <div
                            data-splitter="graph"
                            onMouseDown={handleResizeMouseDown}
                            onDoubleClick={resetGraphRatio}
                            className="h-2 shrink-0 bg-surface-subtle/80 hover:bg-accent-soft border-y border-line-subtle cursor-row-resize flex items-center justify-center transition-colors group"
                            title="上下拖动调节架构图与创新点面板高度（双击恢复默认）"
                          >
                            <GripHorizontal className="w-4 h-3 text-ink-400 group-hover:text-accent transition-colors" aria-hidden="true" />
                          </div>
                        )}

                        <div
                          style={innovationCollapsed ? { height: '40px' } : undefined}
                          className={
                            innovationCollapsed
                              ? 'pp-analysis-scope pp-pane-shell pp-resize-pane-content shrink-0 overflow-hidden'
                              : 'pp-analysis-scope pp-pane-shell pp-resize-pane-content min-h-[40px] flex-1 overflow-hidden'
                          }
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
                              onToggleCollapse={handleToggleInnovationCollapse}
                              selectedInnovationId={selectedInnovationId}
                              activeHighlightKey={activeHighlight?.highlightKey ?? null}
                              activeNodeGroupKey={highlightedNodeGroupKey}
                              onLocateClaim={handleLocateClaim}
                              onLocateAblation={handleLocateAblation}
                              onHighlightNodes={handleHighlightNodes}
                              onLocateSurveyAnchor={handleLocateSurveyAnchor}
                              onReviseInnovations={
                                activePaperDetail.analysis && !stageState.running
                                  ? handleReviseInnovations
                                  : undefined
                              }
                              onReviseSurveyOverview={
                                activePaperDetail.analysis && !stageState.running
                                  ? handleReviseSurveyOverview
                                  : undefined
                              }
                              isStreaming={stageState.running}
                            />
                          </Suspense>
                        </div>
                      </div>
                    </div>
                  )}

                  {visitedRightTabs.chat && (
                    <div
                      data-tab-active={rightPaneTab === 'chat' ? 'true' : 'false'}
                      aria-hidden={rightPaneTab !== 'chat'}
                      className="pp-tab-deck-pane pp-analysis-scope pp-pane-shell pp-resize-pane-content overflow-hidden"
                    >
                      <ErrorBoundary
                        mode="panel"
                        title="论文追问面板"
                        resetKey={activePaperDetail.paper.id}
                        onGoHome={handleGoHome}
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
                            onSaveAsAnnotation={handleCreateAnnotation}
                            onUsageUpdated={handleUsageUpdated}
                            onSuggestedQuestionsUpdated={handleSuggestedQuestionsUpdated}
                          />
                        </Suspense>
                      </ErrorBoundary>
                    </div>
                  )}

                  {visitedRightTabs.annotations && (
                    <div
                      data-tab-active={rightPaneTab === 'annotations' ? 'true' : 'false'}
                      aria-hidden={rightPaneTab !== 'annotations'}
                      className="pp-tab-deck-pane pp-pane-shell pp-resize-pane-content overflow-hidden"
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
                  )}
                </div>
              </div>
            </div>

            {termDrawerOpen && (
              <div
                className={
                  termDrawerOverlay
                    ? 'absolute inset-y-0 right-0 z-30 flex h-full shadow-2xl'
                    : 'flex h-full shrink-0'
                }
              >
                <div
                  data-splitter="drawer"
                  onMouseDown={handleDrawerSplitterMouseDown}
                  onDoubleClick={resetTermDrawerWidth}
                  title="左右拖动调节术语抽屉宽度（双击恢复默认）"
                  className="w-[5px] shrink-0 cursor-col-resize relative group flex items-center justify-center transition-colors bg-line-subtle/80 hover:bg-accent-soft"
                >
                  <div
                    data-splitter-bar=""
                    className="w-[1px] h-full transition-colors bg-line-strong/70 group-hover:w-[2px] group-hover:bg-accent"
                  />
                  <div className="pointer-events-none absolute w-1 h-8 rounded-full bg-line-strong opacity-60 group-hover:opacity-100 group-hover:bg-accent transition-all" />
                </div>

                <Suspense
                  fallback={
                    <div
                      style={{ width: `var(--pp-drawer-width, ${termDrawerWidth}px)` }}
                      className="shrink-0 h-full bg-surface-panel border-l border-line-subtle"
                    >
                      <WorkbenchPaneSkeleton label="正在加载术语与符号抽屉..." />
                    </div>
                  }
                >
                  <TermDrawer
                    key={activePaperDetail.paper.id}
                    open={termDrawerOpen}
                    width={termDrawerWidth}
                    onClose={handleCloseTermDrawer}
                    items={effectiveGlossary}
                    domain={effectiveDomain}
                    activeHighlightKey={activeHighlight?.highlightKey ?? null}
                    onLocateTerm={handleLocateTerm}
                    onClearHighlight={handleClearHighlight}
                    isStreaming={stageState.running}
                    canRevise={Boolean(activePaperDetail.analysis)}
                    canUndo={Boolean(activePaperDetail.can_undo)}
                    undoing={undoingRevision}
                    onQuickSupplementTerms={handleQuickSupplementTerms}
                    onOpenRevision={handleOpenTermsRevision}
                    onUndoRevision={handleUndoRevision}
                    onOpenSettings={handleOpenSettings}
                  />
                </Suspense>
              </div>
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
            analysisTextSize={analysisTextSize}
            onChangeAnalysisTextSize={handleChangeAnalysisTextSize}
            updateInfo={updateInfo}
            ignoredUpdateVersion={ignoredUpdateVersion}
            onUpdateInfoChange={setUpdateInfo}
            onIgnoreUpdateVersion={handleIgnoreUpdateVersion}
            onClearIgnoredUpdateVersion={handleClearIgnoredUpdateVersion}
          />
        </Suspense>
      )}

      {/* Restrained Non-Intrusive New Version Notice (Only when newer & not ignored) */}
      {showUpdateNoticeBanner && updateInfo?.latest_version && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-40 max-w-[360px] rounded-xl border border-accent-border bg-surface-elevated/95 backdrop-blur-md shadow-popover px-3.5 py-2.5 text-xs text-ink-800 dark:text-slate-100"
        >
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-6 h-6 rounded-lg bg-accent-soft border border-accent-border flex items-center justify-center text-accent shrink-0">
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <div className="font-semibold text-ink-900 dark:text-slate-100 truncate">
                  发现新版本 v{updateInfo.latest_version}
                </div>
                <div className="text-[11px] text-ink-500 dark:text-slate-400 pp-tabular">
                  当前 v{updateInfo.current_version}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setUpdateBannerDismissed(true)}
              className="p-0.5 rounded text-ink-400 hover:text-ink-900 dark:hover:text-slate-100 transition-colors shrink-0 cursor-pointer"
              aria-label="暂时收起本次提示"
              title="本次会话暂时收起"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="mt-2.5 flex items-center flex-wrap gap-1.5">
            <button
              type="button"
              onClick={handleOpenAboutSettings}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-accent hover:bg-accent-hover text-accent-fg font-medium text-[11px] shadow-card transition-colors cursor-pointer"
            >
              <span>查看详情</span>
            </button>
            {updateInfo.release_url && (
              <a
                href={updateInfo.release_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-line-strong bg-surface-panel hover:bg-surface-subtle text-ink-700 dark:text-slate-200 font-medium text-[11px] transition-colors"
              >
                <span>前往更新</span>
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
            )}
            <button
              type="button"
              onClick={() => handleIgnoreUpdateVersion(updateInfo.latest_version!)}
              className="ml-auto px-2 py-1 rounded-lg text-[11px] text-ink-500 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-surface-subtle transition-colors cursor-pointer"
            >
              暂不提示此版本
            </button>
          </div>
        </div>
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
