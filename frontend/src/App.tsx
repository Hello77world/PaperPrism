import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, GripHorizontal, Play, RefreshCw, ScanEye, X } from 'lucide-react';
import type {
  AccountBalanceResponse,
  ActiveHighlight,
  ActualSpentInfo,
  AnalysisStageState,
  ArchNode,
  ErrorDiagnostic,
  GlossaryTerm,
  HealthResponse,
  InnovationItem,
  LlmSettings,
  PaperAnalysisResult,
  PaperDetailResponse,
  PaperListItem,
  PartialPaperAnalysis,
} from './types';
import {
  analyzePaperStream,
  createDemoPaper,
  deletePaper,
  editPaperGraph,
  fetchAccountBalance,
  fetchArxivPaper,
  getHealth,
  getPaperDetail,
  getPaperPdfUrl,
  listPapers,
  normalizeErrorDiagnostic,
  uploadPaper,
} from './lib/api';
import {
  formatProviderModelLabel,
  loadLlmSettings,
  saveLlmSettings,
} from './lib/settings';
import { useTheme } from './lib/theme';
import { downloadPaperMarkdown } from './lib/exportMarkdown';
import { HomePage } from './components/HomePage';
import { formatElapsedTime, TopBar } from './components/TopBar';
import { HistoryDrawer } from './components/HistoryDrawer';
import { SettingsModal } from './components/SettingsModal';
import { PdfViewer } from './components/PdfViewer';
import { SummaryBanner } from './components/SummaryBanner';
import { ArchGraph } from './components/ArchGraph';
import { InnovationPanel } from './components/InnovationPanel';
import { TermDrawer } from './components/TermDrawer';
import { ErrorDiagnosticBanner } from './components/ErrorDiagnosticBanner';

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

const LAYOUT_STORAGE_KEY = 'paperlens_pane_layout_v1';
const DEFAULT_PDF_WIDTH_PCT = 43;
const DEFAULT_DRAWER_WIDTH_PX = 310;

function loadLayoutPrefs(): { pdfWidthPct: number; drawerWidth: number } {
  try {
    const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [reanalyzeConfirmOpen, setReanalyzeConfirmOpen] = useState(false);
  const [incompletePromptOpen, setIncompletePromptOpen] = useState(false);
  const [cachedBalance, setCachedBalance] = useState<AccountBalanceResponse | null>(null);
  const [actualSpent, setActualSpent] = useState<ActualSpentInfo | null>(null);

  const [papers, setPapers] = useState<PaperListItem[]>([]);
  const [loadingPapers, setLoadingPapers] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [activePaperDetail, setActivePaperDetail] = useState<PaperDetailResponse | null>(null);
  const [partialAnalysis, setPartialAnalysis] = useState<PartialPaperAnalysis>({});
  const [stageState, setStageState] = useState<AnalysisStageState>(INITIAL_STAGE);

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
  const [activeSplitter, setActiveSplitter] = useState<'pdf' | 'drawer' | null>(null);

  const [activeHighlight, setActiveHighlight] = useState<ActiveHighlight | null>(null);
  const [highlightedNodeIds, setHighlightedNodeIds] = useState<string[]>([]);
  const [highlightedNodeGroupKey, setHighlightedNodeGroupKey] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedInnovationId, setSelectedInnovationId] = useState<string | null>(null);

  const [homeDiagnostic, setHomeDiagnostic] = useState<ErrorDiagnostic | null>(null);
  const [homeNotice, setHomeNotice] = useState<string | null>(null);
  const lastHomeRetryRef = useRef<(() => void) | null>(null);

  const streamAbortRef = useRef<AbortController | null>(null);
  const importAbortRef = useRef<AbortController | null>(null);
  const mainColumnsRef = useRef<HTMLDivElement | null>(null);
  const rightColRef = useRef<HTMLDivElement | null>(null);
  const triggerCounterRef = useRef(0);

  useEffect(() => {
    saveLayoutPrefs(pdfWidthPct, termDrawerWidth);
  }, [pdfWidthPct, termDrawerWidth]);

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
    refreshPapers();
  }, [refreshPapers]);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      importAbortRef.current?.abort();
    };
  }, []);

  // 1s live elapsed timer while streaming analysis is active
  useEffect(() => {
    if (!stageState.running || !stageState.startedAt) return;
    const started = stageState.startedAt;
    const id = window.setInterval(() => {
      setStageState((prev) => {
        if (!prev.running) return prev;
        const elapsedSec = Math.max(0, Math.floor((Date.now() - started) / 1000));
        return { ...prev, elapsedSec };
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [stageState.running, stageState.startedAt]);

  // Close confirmation dialogs on Esc
  useEffect(() => {
    if (!reanalyzeConfirmOpen && !incompletePromptOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setReanalyzeConfirmOpen(false);
        setIncompletePromptOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [reanalyzeConfirmOpen, incompletePromptOpen]);

  const toggleHighlight = useCallback(
    (highlightKey: string, anchorIds: string[], quote?: string | null, label?: string) => {
      setActiveHighlight((prev) => {
        if (prev && prev.highlightKey === highlightKey) {
          return null;
        }
        triggerCounterRef.current += 1;
        return {
          highlightKey,
          anchorIds: anchorIds.filter(Boolean),
          quote: quote ?? undefined,
          label,
          triggerId: triggerCounterRef.current,
        };
      });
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
    async (paperId: string, force: boolean, currentSettings: LlmSettings, resume = true) => {
      streamAbortRef.current?.abort();
      const controller = new AbortController();
      streamAbortRef.current = controller;

      setIncompletePromptOpen(false);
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
        setPartialAnalysis({});
        setActivePaperDetail((prev) =>
          prev && prev.paper.id === paperId
            ? {
                ...prev,
                analysis: null,
                partial_analysis: null,
                paper: { ...prev.paper, has_partial: false },
              }
            : prev
        );
      }

      const startedAt = Date.now();

      setStageState({
        running: true,
        stage: 'preparing',
        message: resume && !force ? '正在检查断点并连接 AI 解析管线...' : '正在连接 AI 解析管线...',
        progress: 8,
        startedAt,
        elapsedSec: 0,
        error: null,
        stoppedManually: false,
      });

      try {
        await analyzePaperStream(
          paperId,
          {
            force,
            resume: force ? false : resume,
            language: 'zh',
            settings: currentSettings,
            signal: controller.signal,
          },
          {
            onStage: (payload) => {
              setStageState((prev) => {
                const elapsed = prev.startedAt
                  ? Math.max(0, Math.floor((Date.now() - prev.startedAt) / 1000))
                  : prev.elapsedSec ?? 0;
                return {
                  ...prev,
                  running: true,
                  stage: payload.stage,
                  message: payload.message,
                  progress: payload.progress ?? prev.progress,
                  elapsedSec: elapsed,
                  stoppedManually: false,
                };
              });
            },
            onPartial: (partial) => {
              setPartialAnalysis((prev) => ({
                paper_meta: partial.paper_meta ?? prev.paper_meta,
                architecture_graph: partial.architecture_graph ?? prev.architecture_graph,
                innovations: partial.innovations ?? prev.innovations,
                glossary_and_symbols: partial.glossary_and_symbols ?? prev.glossary_and_symbols,
              }));
            },
            onDone: (analysis: PaperAnalysisResult, meta) => {
              setActivePaperDetail((prev) =>
                prev && prev.paper.id === paperId
                  ? {
                      ...prev,
                      paper: {
                        ...prev.paper,
                        title: analysis.paper_meta.title || prev.paper.title,
                        status: 'analyzed',
                        has_partial: false,
                        last_provider: currentSettings.provider,
                        last_model: currentSettings.model,
                      },
                      analysis,
                      partial_analysis: null,
                    }
                  : prev
              );
              setPartialAnalysis({});
              setStageState(INITIAL_STAGE);
              refreshPapers();
              if (!meta?.cached) {
                silentlyRefreshBalanceIfSupported(currentSettings, preBalancePromise, paperId);
              }
            },
            onError: (diagnostic) => {
              setStageState({
                running: false,
                stage: 'error',
                message: '',
                error: diagnostic,
                stoppedManually: false,
              });
            },
          }
        );

        setStageState((prev) => (prev.running ? { ...prev, running: false } : prev));
      } catch (err) {
        if (controller.signal.aborted) return;
        const diagnostic = normalizeErrorDiagnostic(err, { defaultTitle: 'AI 论文解析失败' });
        setStageState({
          running: false,
          stage: 'error',
          message: '',
          error: diagnostic,
          stoppedManually: false,
        });
      }
    },
    [refreshPapers, silentlyRefreshBalanceIfSupported, supportsBalanceQuery]
  );

  const handleStopAnalysis = useCallback(() => {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    setStageState((prev) => ({
      ...INITIAL_STAGE,
      running: false,
      elapsedSec: prev.elapsedSec ?? 0,
      stoppedManually: true,
    }));
    const currentId = activePaperDetail?.paper.id;
    if (currentId) {
      getPaperDetail(currentId)
        .then((detail) => {
          setActivePaperDetail((prev) =>
            prev && prev.paper.id === currentId
              ? {
                  ...prev,
                  paper: detail.paper,
                  partial_analysis: detail.partial_analysis ?? prev.partial_analysis,
                }
              : prev
          );
          if (detail.partial_analysis) {
            setPartialAnalysis((prev) => ({
              paper_meta: detail.partial_analysis?.paper_meta ?? prev.paper_meta,
              architecture_graph:
                detail.partial_analysis?.architecture_graph ?? prev.architecture_graph,
              innovations: detail.partial_analysis?.innovations ?? prev.innovations,
              glossary_and_symbols:
                detail.partial_analysis?.glossary_and_symbols ?? prev.glossary_and_symbols,
            }));
          }
        })
        .catch(() => {
          // Ignore silent refresh error after manual stop
        });
    }
    refreshPapers();
  }, [activePaperDetail?.paper.id, refreshPapers]);

  const openPaperById = useCallback(
    async (paperId: string, incompleteMode: 'auto' | 'prompt' = 'auto') => {
      streamAbortRef.current?.abort();
      setHomeDiagnostic(null);
      setActiveHighlight(null);
      setHighlightedNodeIds([]);
      setHighlightedNodeGroupKey(null);
      setSelectedNodeId(null);
      setSelectedInnovationId(null);
      setPartialAnalysis({});
      setStageState(INITIAL_STAGE);
      setScannedNoticeDismissed(false);
      setIncompletePromptOpen(false);

      try {
        const detail = await getPaperDetail(paperId);
        setActivePaperDetail(detail);
        refreshPapers();

        if (!detail.analysis) {
          if (detail.partial_analysis) {
            setPartialAnalysis(detail.partial_analysis);
          }
          if (incompleteMode === 'auto') {
            startStreamingAnalysis(paperId, false, settings, true);
          } else {
            setIncompletePromptOpen(true);
          }
        }
      } catch (err) {
        const diag = normalizeErrorDiagnostic(err, { defaultTitle: '加载论文详情失败' });
        setHomeDiagnostic(diag);
        lastHomeRetryRef.current = () => openPaperById(paperId, incompleteMode);
      }
    },
    [refreshPapers, settings, startStreamingAnalysis]
  );

  const handleCancelImport = useCallback(() => {
    const currentBusy = busyAction;
    importAbortRef.current?.abort();
    importAbortRef.current = null;
    setBusyAction(null);
    setHomeDiagnostic(null);
    setHomeNotice(
      currentBusy === 'upload'
        ? '已取消本次 PDF 上传'
        : currentBusy === 'arxiv'
          ? '已取消本次 arXiv 抓取'
          : '已取消当前操作'
    );
  }, [busyAction]);

  const handleUploadFile = async (file: File) => {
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
      await openPaperById(uploaded.id, uploaded.cached_analysis ? 'prompt' : 'auto');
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
  };

  const handleFetchArxiv = async (urlOrId: string) => {
    importAbortRef.current?.abort();
    const controller = new AbortController();
    importAbortRef.current = controller;

    setBusyAction('arxiv');
    setHomeDiagnostic(null);
    setHomeNotice(null);
    lastHomeRetryRef.current = () => handleFetchArxiv(urlOrId);
    try {
      const uploaded = await fetchArxivPaper(urlOrId, controller.signal);
      if (controller.signal.aborted) return;
      await openPaperById(uploaded.id, uploaded.cached_analysis ? 'prompt' : 'auto');
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: 'arXiv 论文拉取失败' }));
    } finally {
      if (importAbortRef.current === controller) {
        importAbortRef.current = null;
        setBusyAction(null);
      }
    }
  };

  const handleOpenDemo = async () => {
    setBusyAction('demo');
    setHomeDiagnostic(null);
    setHomeNotice(null);
    lastHomeRetryRef.current = () => handleOpenDemo();
    try {
      const demo = await createDemoPaper();
      await openPaperById(demo.id, demo.cached_analysis ? 'prompt' : 'auto');
    } catch (err) {
      setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '加载示例论文失败' }));
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeletePaper = async (paperId: string) => {
    try {
      await deletePaper(paperId);
      setPapers((prev) => prev.filter((p) => p.id !== paperId));
      if (activePaperDetail?.paper.id === paperId) {
        streamAbortRef.current?.abort();
        setActivePaperDetail(null);
        setPartialAnalysis({});
        setStageState(INITIAL_STAGE);
      }
    } catch (err) {
      setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '删除论文失败' }));
    }
  };

  const handleGoHome = () => {
    streamAbortRef.current?.abort();
    setActivePaperDetail(null);
    setPartialAnalysis({});
    setStageState(INITIAL_STAGE);
    setActiveHighlight(null);
    setHighlightedNodeIds([]);
    setHighlightedNodeGroupKey(null);
    setSelectedNodeId(null);
    setSelectedInnovationId(null);
    setHomeDiagnostic(null);
    setIncompletePromptOpen(false);
    refreshPapers();
  };

  const handleSaveSettings = (next: LlmSettings) => {
    setSettings(next);
    saveLlmSettings(next);
  };

  const handlePdfSplitterMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const container = mainColumnsRef.current;
    if (!container) return;

    const startX = e.clientX;
    const startPct = pdfWidthPct;
    const totalWidth = Math.max(container.getBoundingClientRect().width, 400);

    setActiveSplitter('pdf');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaPct = ((moveEvent.clientX - startX) / totalWidth) * 100;
      const next = Math.min(68, Math.max(22, startPct + deltaPct));
      setPdfWidthPct(Number(next.toFixed(2)));
    };

    const onMouseUp = () => {
      setActiveSplitter(null);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const handleDrawerSplitterMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = termDrawerWidth;

    setActiveSplitter('drawer');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaPx = startX - moveEvent.clientX;
      const next = Math.min(520, Math.max(240, startWidth + deltaPx));
      setTermDrawerWidth(Math.round(next));
    };

    const onMouseUp = () => {
      setActiveSplitter(null);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const handleResizeMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const container = rightColRef.current;
    if (!container) return;

    const startY = e.clientY;
    const startRatio = graphRatio;
    const rect = container.getBoundingClientRect();
    const totalHeight = Math.max(rect.height, 300);

    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'row-resize';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaPct = ((moveEvent.clientY - startY) / totalHeight) * 100;
      const next = Math.min(82, Math.max(35, startRatio + deltaPct));
      setGraphRatio(next);
    };

    const onMouseUp = () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const handleEditGraph = async (instruction: string) => {
    if (!activePaperDetail) throw new Error('当前未打开论文');
    const res = await editPaperGraph(activePaperDetail.paper.id, instruction, settings);
    setActivePaperDetail((prev) => {
      if (!prev || !prev.analysis) return prev;
      return {
        ...prev,
        analysis: {
          ...prev.analysis,
          architecture_graph: res.architecture_graph,
        },
      };
    });
    setSelectedNodeId(null);
    setHighlightedNodeIds([]);
    setHighlightedNodeGroupKey(null);
    silentlyRefreshBalanceIfSupported(settings);
    return { usage_stats: res.usage_stats };
  };

  const effectiveMeta =
    activePaperDetail?.analysis?.paper_meta ?? partialAnalysis.paper_meta ?? null;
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

  const handleLocateNode = (node: ArchNode) => {
    toggleHighlight(`node:${node.id}`, node.anchor_ids, node.quote, `模块 · ${node.label}`);
  };

  const handleLocateTerm = (term: GlossaryTerm) => {
    toggleHighlight(
      `term:${term.id}`,
      term.first_anchor ? [term.first_anchor] : [],
      term.quote,
      `${term.kind === 'symbol' ? '符号' : '术语'} · ${term.term}`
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
      `消融证据 · ${item.title}`
    );
  };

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
    Boolean(activePaperDetail?.paper.is_scanned) && !settings.useVision && !scannedNoticeDismissed;

  const hasStage1Checkpoint = Boolean(
    activePaperDetail &&
      (activePaperDetail.paper.has_partial ||
        activePaperDetail.partial_analysis?.paper_meta ||
        partialAnalysis.paper_meta)
  );
  const checkpointMatchesCurrentModel = Boolean(
    activePaperDetail &&
      activePaperDetail.paper.last_provider === settings.provider &&
      activePaperDetail.paper.last_model === settings.model
  );
  const canResumeCurrentPaper = hasStage1Checkpoint && checkpointMatchesCurrentModel;

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-paper-50 dark:bg-slate-950 text-ink-900 dark:text-slate-100">
      {!activePaperDetail ? (
        <div className="flex-1 overflow-y-auto">
          <HomePage
            papers={papers}
            loadingPapers={loadingPapers}
            busyAction={busyAction}
            settings={settings}
            health={health}
            errorDiagnostic={homeDiagnostic}
            noticeMessage={homeNotice}
            onDismissError={() => setHomeDiagnostic(null)}
            onDismissNotice={() => setHomeNotice(null)}
            onCancelImport={handleCancelImport}
            onRetryLastAction={() => lastHomeRetryRef.current?.()}
            onUploadFile={handleUploadFile}
            onFetchArxiv={handleFetchArxiv}
            onOpenDemo={handleOpenDemo}
            onSelectPaper={(id) => openPaperById(id, 'prompt')}
            onDeletePaper={handleDeletePaper}
            onOpenSettings={() => setSettingsOpen(true)}
            themeMode={themeMode}
            onChangeTheme={setThemeMode}
          />
        </div>
      ) : (
        <>
          <TopBar
            paper={activePaperDetail.paper}
            analysis={activePaperDetail.analysis}
            actualSpent={actualSpent}
            partialMetaTitle={effectiveMeta?.title}
            partialPaperType={effectiveMeta?.paper_type}
            stageState={stageState}
            termCount={effectiveGlossary.length}
            termDrawerOpen={termDrawerOpen}
            onToggleTermDrawer={() => setTermDrawerOpen((v) => !v)}
            onGoHome={handleGoHome}
            onOpenHistory={() => setHistoryOpen(true)}
            onReanalyze={() => setReanalyzeConfirmOpen(true)}
            onStopAnalysis={handleStopAnalysis}
            onExportMarkdown={() => {
              if (activePaperDetail.analysis) {
                downloadPaperMarkdown(activePaperDetail.analysis);
              }
            }}
            onOpenSettings={() => setSettingsOpen(true)}
            settings={settings}
            themeMode={themeMode}
            onChangeTheme={setThemeMode}
          />

          {/* Scanned PDF Gentle Notice Banner */}
          {showScannedNotice && (
            <div className="shrink-0 bg-amber-50/95 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-500/35 px-4 py-1.5 flex items-center justify-between gap-3 text-xs text-amber-950 dark:text-amber-200">
              <div className="flex items-center gap-2 min-w-0">
                <ScanEye className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span className="truncate">
                  检测到该 PDF 可能是扫描版（提取文本极少），建议在模型设置中切换 Gemini 并开启「多模态视觉增强」后重新解析。
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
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
                onDismiss={() => setStageState((prev) => ({ ...prev, error: null }))}
                onOpenSettings={() => setSettingsOpen(true)}
                onRetry={() =>
                  startStreamingAnalysis(
                    activePaperDetail.paper.id,
                    !canResumeCurrentPaper,
                    settings,
                    canResumeCurrentPaper
                  )
                }
                onUploadLocal={handleGoHome}
              />
            </div>
          )}

          {/* Core Resizable 3-Pane Workbench */}
          <div className="flex-1 flex min-h-0 overflow-hidden">
            <div ref={mainColumnsRef} className="flex-1 flex min-w-0 min-h-0 overflow-hidden">
              {/* Left Pane: PDF Viewer */}
              <div
                style={{ width: `${pdfWidthPct}%` }}
                className="min-w-[240px] h-full shrink-0 overflow-hidden"
              >
                <PdfViewer
                  pdfUrl={getPaperPdfUrl(activePaperDetail.paper.id)}
                  blocks={activePaperDetail.blocks}
                  activeHighlight={activeHighlight}
                  onClearHighlight={() => setActiveHighlight(null)}
                />
              </div>

              {/* Vertical Drag Splitter 1 */}
              <div
                onMouseDown={handlePdfSplitterMouseDown}
                onDoubleClick={() => setPdfWidthPct(DEFAULT_PDF_WIDTH_PCT)}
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

              {/* Middle Pane */}
              <div className="flex-1 min-w-[280px] h-full flex flex-col overflow-hidden">
                {effectiveMeta && <SummaryBanner meta={effectiveMeta} />}

                <div ref={rightColRef} className="flex-1 flex flex-col min-h-0 overflow-hidden">
                  <div
                    style={{
                      height: innovationCollapsed ? 'calc(100% - 40px)' : `${graphRatio}%`,
                    }}
                    className="min-h-[180px] overflow-hidden"
                  >
                    <ArchGraph
                      graph={effectiveGraph}
                      innovations={effectiveInnovations}
                      highlightedNodeIds={highlightedNodeIds}
                      selectedNodeId={selectedNodeId}
                      activeHighlightKey={activeHighlight?.highlightKey ?? null}
                      onSelectNode={(nodeId) => {
                        setSelectedNodeId(nodeId);
                        if (nodeId) {
                          setHighlightedNodeIds([]);
                          setHighlightedNodeGroupKey(null);
                        }
                      }}
                      onLocateNode={handleLocateNode}
                      onSelectInnovation={(innId) => {
                        setSelectedInnovationId(innId);
                        setInnovationCollapsed(false);
                      }}
                      onEditGraph={activePaperDetail.analysis ? handleEditGraph : undefined}
                      isStreaming={stageState.running}
                      elapsedText={
                        stageState.running ? formatElapsedTime(stageState.elapsedSec) : undefined
                      }
                      stageMessage={stageState.message}
                      stoppedManually={Boolean(stageState.stoppedManually)}
                      canResumePartial={canResumeCurrentPaper}
                      onResumeAnalysis={() =>
                        startStreamingAnalysis(activePaperDetail.paper.id, false, settings, true)
                      }
                      onRestartAnalysis={() =>
                        startStreamingAnalysis(activePaperDetail.paper.id, true, settings, false)
                      }
                      onOpenSettings={() => setSettingsOpen(true)}
                      isDark={isDark}
                    />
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
                    <InnovationPanel
                      innovations={effectiveInnovations}
                      collapsed={innovationCollapsed}
                      onToggleCollapse={() => setInnovationCollapsed((v) => !v)}
                      selectedInnovationId={selectedInnovationId}
                      activeHighlightKey={activeHighlight?.highlightKey ?? null}
                      activeNodeGroupKey={highlightedNodeGroupKey}
                      onLocateClaim={handleLocateClaim}
                      onLocateAblation={handleLocateAblation}
                      onHighlightNodes={handleHighlightNodes}
                      isStreaming={stageState.running}
                    />
                  </div>
                </div>
              </div>
            </div>

            {termDrawerOpen && (
              <div
                onMouseDown={handleDrawerSplitterMouseDown}
                onDoubleClick={() => setTermDrawerWidth(DEFAULT_DRAWER_WIDTH_PX)}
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

            <TermDrawer
              open={termDrawerOpen}
              width={termDrawerWidth}
              onClose={() => setTermDrawerOpen(false)}
              items={effectiveGlossary}
              activeHighlightKey={activeHighlight?.highlightKey ?? null}
              onLocateTerm={handleLocateTerm}
              onClearHighlight={() => setActiveHighlight(null)}
              isStreaming={stageState.running}
            />
          </div>
        </>
      )}

      <HistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        papers={papers}
        activePaperId={activePaperDetail?.paper.id ?? null}
        onSelectPaper={(id) => openPaperById(id, 'prompt')}
        onDeletePaper={handleDeletePaper}
      />

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onSave={handleSaveSettings}
        health={health}
        cachedBalance={cachedBalance}
        onBalanceLoaded={setCachedBalance}
        themeMode={themeMode}
        onChangeTheme={setThemeMode}
      />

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
                      ? '检测到同一模型已保存 Stage 1 断点（速览与术语表），你可以直接继续完成剩余的架构图与创新点解析，也可以完全重跑或先浏览原文。'
                      : hasStage1Checkpoint && activePaperDetail.paper.last_model
                        ? `检测到该论文曾由 ${activePaperDetail.paper.last_model} 完成部分 Stage 1 解析，但当前模型已切换。建议使用当前模型重新完整解析，或暂不解析先浏览原文。`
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
                        setIncompletePromptOpen(false);
                        startStreamingAnalysis(targetId, true, settings, false);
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
                        setIncompletePromptOpen(false);
                        startStreamingAnalysis(targetId, false, settings, true);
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
                      setIncompletePromptOpen(false);
                      startStreamingAnalysis(targetId, true, settings, false);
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
                  重新解析将覆盖当前本地缓存的架构图、创新点与术语结果，并重新调用大模型消耗对应 Token 额度。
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
                <span className="text-ink-500 dark:text-slate-400">思考强度 / 视觉模式</span>
                <span className="font-mono text-ink-800 dark:text-slate-200">
                  {settings.reasoningEffort} /{' '}
                  {settings.provider !== 'deepseek' && settings.useVision ? '视觉开启' : '纯文本'}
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
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setReanalyzeConfirmOpen(false)}
                className="px-3.5 py-1.5 rounded-xl text-xs font-medium text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const targetId = activePaperDetail.paper.id;
                  setReanalyzeConfirmOpen(false);
                  startStreamingAnalysis(targetId, true, settings, false);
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
