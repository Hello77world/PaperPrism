import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpenCheck,
  Brain,
  CheckCircle2,
  Coins,
  Download,
  Eye,
  EyeOff,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Info,
  KeyRound,
  Layers,
  Loader2,
  Palette,
  PenLine,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  StickyNote,
  Trash2,
  Type,
  Wallet,
  X,
} from 'lucide-react';
import type {
  AccountBalanceResponse,
  ActualSpentInfo,
  DomainPreset,
  GraphDensity,
  GraphDisplaySettings,
  GraphLayoutStrategy,
  HealthResponse,
  InteractionUsageStats,
  LlmProvider,
  LlmSettings,
  PaperAnalysisResult,
  PaperListItem,
  PyWebViewRuntimeInfo,
  ReasoningEffort,
  RemoteModelItem,
  UpdateCheckResponse,
} from '../types';
import { DOMAIN_PRESET_OPTIONS, getDomainProfile } from '../lib/domainProfiles';
import {
  ANALYSIS_TEXT_SIZE_OPTIONS,
  clearAllApiKeys,
  DEFAULT_GRAPH_SETTINGS,
  formatReasoningEffortLabel,
  hasDesktopSecureStorage,
  inferModelSupportsVision,
  isDpapiProtected,
  isEffectiveVisionEnabled,
  isPresetReasoningEffort,
  loadAllProviderProfiles,
  normalizeReasoningEffort,
  profileToLlmSettings,
  PROVIDER_PRESETS,
  REASONING_EFFORT_PRESETS,
  saveAllProviderProfiles,
  type AnalysisTextSize,
  type ProviderProfile,
  type StoredLlmConfig,
} from '../lib/settings';
import { checkAppUpdate, fetchAccountBalance, fetchAvailableModels } from '../lib/api';
import {
  formatAssetSize,
  isVersionIgnored,
  shouldShowUpdatePrompt,
} from '../lib/updateCheck';
import type { ThemeMode } from '../lib/theme';
import { ThemeToggle } from './ThemeToggle';

export type SettingsTab = 'model' | 'reading' | 'graph' | 'usage' | 'about';

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  onClose: () => void;
  settings: LlmSettings;
  onSave: (next: LlmSettings) => void;
  onClearAllKeys?: () => void;
  graphSettings?: GraphDisplaySettings;
  onChangeGraphSettings?: (next: GraphDisplaySettings) => void;
  health: HealthResponse | null;
  cachedBalance: AccountBalanceResponse | null;
  onBalanceLoaded: (balance: AccountBalanceResponse | null) => void;
  themeMode: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
  domainPreset?: DomainPreset;
  onChangeDomainPreset?: (preset: DomainPreset) => void;
  activePaper?: PaperListItem | null;
  activeAnalysis?: PaperAnalysisResult | null;
  interactionUsage?: InteractionUsageStats | null;
  actualSpent?: ActualSpentInfo | null;
  isSurveyMode?: boolean;
  togglingSurveyMode?: boolean;
  onToggleSurveyMode?: () => void;
  isAnalyzing?: boolean;
  onReanalyzePaper?: () => void;
  autoAnalyzeMulti?: boolean;
  onChangeAutoAnalyzeMulti?: (next: boolean) => void;
  showPdfNoteIcons?: boolean;
  onChangeShowPdfNoteIcons?: (show: boolean) => void;
  analysisTextSize?: AnalysisTextSize;
  onChangeAnalysisTextSize?: (size: AnalysisTextSize) => void;
  updateInfo?: UpdateCheckResponse | null;
  ignoredUpdateVersion?: string | null;
  onUpdateInfoChange?: (info: UpdateCheckResponse) => void;
  onIgnoreUpdateVersion?: (version: string) => void;
  onClearIgnoredUpdateVersion?: () => void;
}

const PROVIDER_ORDER: LlmProvider[] = ['gemini', 'deepseek', 'openai_compatible'];

function formatCurrencySymbol(currency: string): string {
  const c = currency.toUpperCase();
  if (c === 'CNY' || c === 'RMB') return '¥';
  if (c === 'USD') return '$';
  if (c === 'EUR') return '€';
  return `${c} `;
}

function normalizeConfigForCompare(cfg: StoredLlmConfig): string {
  const normProfile = (p: LlmProvider, prof: ProviderProfile) => ({
    apiKey: prof.apiKey.trim(),
    baseUrl: prof.baseUrl.trim(),
    model: prof.model.trim(),
    useVision: isEffectiveVisionEnabled({
      provider: p,
      model: prof.model.trim(),
      useVision: Boolean(prof.useVision),
    }),
    reasoningEffort: normalizeReasoningEffort(prof.reasoningEffort),
  });
  return JSON.stringify({
    activeProvider: cfg.activeProvider,
    profiles: {
      gemini: normProfile('gemini', cfg.profiles.gemini),
      deepseek: normProfile('deepseek', cfg.profiles.deepseek),
      openai_compatible: normProfile('openai_compatible', cfg.profiles.openai_compatible),
    },
  });
}

function isGlmModelOrUrl(modelId: string, baseUrl: string): boolean {
  const m = modelId.trim().toLowerCase();
  const u = baseUrl.trim().toLowerCase();
  return m.startsWith('glm-') || u.includes('bigmodel.cn');
}

function inferModelSupportsThinking(
  modelId: string,
  remoteModel: RemoteModelItem | null
): boolean | null {
  if (remoteModel) return remoteModel.supports_thinking;
  const lower = modelId.trim().toLowerCase();
  if (!lower) return null;
  if (
    lower.includes('reasoner') ||
    lower.includes('thinking') ||
    lower.includes('gemini-2.5') ||
    lower.includes('gemini-3') ||
    lower.startsWith('glm-4.5') ||
    lower.startsWith('glm-4.6') ||
    lower.startsWith('glm-4.7') ||
    lower.startsWith('glm-5') ||
    lower.startsWith('glm-z1') ||
    lower.startsWith('deepseek-chat') ||
    lower.startsWith('deepseek-flash') ||
    lower.startsWith('deepseek-v3') ||
    lower.startsWith('deepseek-v4') ||
    lower.includes('qwen3') ||
    lower.includes('kimi-k2') ||
    /(^|[/-])(o1|o3|o4|r1|qwq)([-.\b]|$)/.test(lower)
  ) {
    return true;
  }
  if (lower.includes('gpt-4o-mini') || lower.includes('gemini-1.5')) {
    return false;
  }
  return null;
}

export function SettingsModal({
  open,
  initialTab = 'model',
  onClose,
  settings,
  onSave,
  onClearAllKeys,
  graphSettings,
  onChangeGraphSettings,
  health,
  cachedBalance,
  onBalanceLoaded,
  themeMode,
  onChangeTheme,
  domainPreset = 'auto',
  onChangeDomainPreset,
  activePaper = null,
  activeAnalysis = null,
  interactionUsage = null,
  actualSpent = null,
  isSurveyMode = false,
  togglingSurveyMode = false,
  onToggleSurveyMode,
  isAnalyzing = false,
  onReanalyzePaper,
  autoAnalyzeMulti,
  onChangeAutoAnalyzeMulti,
  showPdfNoteIcons = true,
  onChangeShowPdfNoteIcons,
  analysisTextSize = 'standard',
  onChangeAnalysisTextSize,
  updateInfo = null,
  ignoredUpdateVersion = null,
  onUpdateInfoChange,
  onIgnoreUpdateVersion,
  onClearIgnoredUpdateVersion,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [configDraft, setConfigDraft] = useState<StoredLlmConfig>(() => loadAllProviderProfiles());
  const [initialSnapshotStr, setInitialSnapshotStr] = useState<string>('');
  const [unsavedPromptOpen, setUnsavedPromptOpen] = useState(false);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [utilityFeedback, setUtilityFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );
  const [desktopInfo, setDesktopInfo] = useState<PyWebViewRuntimeInfo | null>(null);
  const [showKey, setShowKey] = useState(false);

  const [remoteModels, setRemoteModels] = useState<RemoteModelItem[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [manualModelMode, setManualModelMode] = useState(false);

  const [balanceData, setBalanceData] = useState<AccountBalanceResponse | null>(null);
  const [fetchingBalance, setFetchingBalance] = useState(false);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [localUpdateInfo, setLocalUpdateInfo] = useState<UpdateCheckResponse | null>(updateInfo);
  const [updateCheckError, setUpdateCheckError] = useState<string | null>(null);

  const wasOpenRef = useRef(false);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const balanceAbortRef = useRef<AbortController | null>(null);
  const updateAbortRef = useRef<AbortController | null>(null);
  const modelSeqRef = useRef(0);
  const balanceSeqRef = useRef(0);
  const lastFetchedSigRef = useRef<string>('');
  const lastBalanceSigRef = useRef<string>('');

  const draft: LlmSettings = useMemo(
    () =>
      profileToLlmSettings(
        configDraft.activeProvider,
        configDraft.profiles[configDraft.activeProvider]
      ),
    [configDraft]
  );

  const updateActiveProfile = useCallback(
    (updater: (prev: ProviderProfile) => ProviderProfile) => {
      setConfigDraft((prev) => ({
        ...prev,
        profiles: {
          ...prev.profiles,
          [prev.activeProvider]: updater(prev.profiles[prev.activeProvider]),
        },
      }));
    },
    []
  );

  const hasMatchingEnvKey =
    (draft.provider === 'gemini' && Boolean(health?.has_env_gemini)) ||
    (draft.provider === 'deepseek' && Boolean(health?.has_env_deepseek));

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      setActiveTab(initialTab);
      const loaded = loadAllProviderProfiles();
      loaded.activeProvider = settings.provider;
      loaded.profiles[settings.provider] = {
        apiKey: settings.apiKey,
        baseUrl: settings.baseUrl,
        model: settings.model,
        useVision: isEffectiveVisionEnabled(settings),
        reasoningEffort: normalizeReasoningEffort(settings.reasoningEffort),
      };
      setConfigDraft(loaded);
      setInitialSnapshotStr(normalizeConfigForCompare(loaded));
      setUnsavedPromptOpen(false);
      setClearConfirmOpen(false);
      setUtilityFeedback(null);
      setShowKey(false);
      if (window.pywebview?.api?.get_runtime_info) {
        window.pywebview.api
          .get_runtime_info()
          .then((info) => setDesktopInfo(info))
          .catch(() => setDesktopInfo(null));
      } else if (window.pywebview?.api?.open_data_dir) {
        setDesktopInfo({
          is_desktop: true,
          portable_mode: false,
          dpapi_available: hasDesktopSecureStorage(),
          version: updateInfo?.current_version || __APP_VERSION__,
        });
      } else {
        setDesktopInfo(null);
      }
      setLocalUpdateInfo(updateInfo);
      setUpdateCheckError(null);
      setFetchError(null);
      setRemoteModels([]);
      setManualModelMode(false);
      setBalanceError(null);
      setBalanceData(
        cachedBalance && cachedBalance.provider === settings.provider ? cachedBalance : null
      );
      lastFetchedSigRef.current = '';
      lastBalanceSigRef.current = '';
    } else if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      fetchAbortRef.current?.abort();
      balanceAbortRef.current?.abort();
      updateAbortRef.current?.abort();
      modelSeqRef.current += 1;
      balanceSeqRef.current += 1;
    }
  }, [open, initialTab, settings, cachedBalance, updateInfo]);

  useEffect(() => {
    if (updateInfo) {
      setLocalUpdateInfo(updateInfo);
    }
  }, [updateInfo]);

  const handleManualCheckUpdate = useCallback(async () => {
    updateAbortRef.current?.abort();
    const controller = new AbortController();
    updateAbortRef.current = controller;
    setCheckingUpdate(true);
    setUpdateCheckError(null);
    try {
      const res = await checkAppUpdate(true, controller.signal);
      if (controller.signal.aborted) return;
      setLocalUpdateInfo(res);
      onUpdateInfoChange?.(res);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      setUpdateCheckError(err instanceof Error ? err.message : '检查更新请求失败，请稍后重试。');
    } finally {
      if (updateAbortRef.current === controller) {
        updateAbortRef.current = null;
        setCheckingUpdate(false);
      }
    }
  }, [onUpdateInfoChange]);

  const isDirty = useMemo(() => {
    if (!initialSnapshotStr) return false;
    return normalizeConfigForCompare(configDraft) !== initialSnapshotStr;
  }, [configDraft, initialSnapshotStr]);

  useEffect(() => {
    if (!isDirty && unsavedPromptOpen) {
      setUnsavedPromptOpen(false);
    }
  }, [isDirty, unsavedPromptOpen]);

  const handleRequestClose = useCallback(() => {
    if (isDirty) {
      setUnsavedPromptOpen(true);
      return;
    }
    onClose();
  }, [isDirty, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (clearConfirmOpen) {
          setClearConfirmOpen(false);
        } else if (unsavedPromptOpen) {
          setUnsavedPromptOpen(false);
        } else {
          handleRequestClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, clearConfirmOpen, unsavedPromptOpen, handleRequestClose]);

  const loadModels = useCallback(
    async (
      target: Pick<LlmSettings, 'provider' | 'apiKey' | 'baseUrl'>,
      force = false
    ) => {
      const sig = `${target.provider}|${target.apiKey.trim()}|${target.baseUrl.trim()}`;
      if (!force && sig === lastFetchedSigRef.current) return;

      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;
      const reqSeq = ++modelSeqRef.current;

      setFetchingModels(true);
      setFetchError(null);

      try {
        const res = await fetchAvailableModels(target, controller.signal);
        if (controller.signal.aborted || reqSeq !== modelSeqRef.current) return;
        lastFetchedSigRef.current = sig;
        setRemoteModels(res.models || []);

        if (res.models && res.models.length > 0) {
          setConfigDraft((prev) => {
            if (prev.activeProvider !== target.provider) return prev;
            const curProfile = prev.profiles[target.provider];
            const exists = res.models.some((m) => m.id === curProfile.model);
            if (exists || curProfile.model.trim()) return prev;
            const preferred = res.models[0];
            return {
              ...prev,
              profiles: {
                ...prev.profiles,
                [target.provider]: {
                  ...curProfile,
                  model: preferred.id,
                },
              },
            };
          });
        }
      } catch (err) {
        if (controller.signal.aborted || reqSeq !== modelSeqRef.current) return;
        setRemoteModels([]);
        setFetchError(err instanceof Error ? err.message : '拉取模型列表失败');
      } finally {
        if (!controller.signal.aborted && reqSeq === modelSeqRef.current) {
          setFetchingModels(false);
        }
      }
    },
    []
  );

  const loadBalance = useCallback(
    async (
      target: Pick<LlmSettings, 'provider' | 'apiKey' | 'baseUrl'>,
      force = false
    ) => {
      const sig = `${target.provider}|${target.apiKey.trim()}|${target.baseUrl.trim()}`;
      if (!force && sig === lastBalanceSigRef.current) return;

      balanceAbortRef.current?.abort();
      const controller = new AbortController();
      balanceAbortRef.current = controller;
      const reqSeq = ++balanceSeqRef.current;

      setFetchingBalance(true);
      setBalanceError(null);

      try {
        const res = await fetchAccountBalance(target, controller.signal);
        if (controller.signal.aborted || reqSeq !== balanceSeqRef.current) return;
        lastBalanceSigRef.current = sig;
        setBalanceData(res);
        onBalanceLoaded(res);
      } catch (err) {
        if (controller.signal.aborted || reqSeq !== balanceSeqRef.current) return;
        setBalanceData(null);
        setBalanceError(err instanceof Error ? err.message : '余额查询失败');
      } finally {
        if (!controller.signal.aborted && reqSeq === balanceSeqRef.current) {
          setFetchingBalance(false);
        }
      }
    },
    [onBalanceLoaded]
  );

  useEffect(() => {
    if (!open) return;
    const canFetch = Boolean(draft.apiKey.trim()) || hasMatchingEnvKey;
    if (!canFetch) {
      fetchAbortRef.current?.abort();
      balanceAbortRef.current?.abort();
      modelSeqRef.current += 1;
      balanceSeqRef.current += 1;
      setFetchingModels(false);
      setFetchingBalance(false);
      setRemoteModels([]);
      setFetchError(null);
      setBalanceData(null);
      setBalanceError(null);
      lastFetchedSigRef.current = '';
      lastBalanceSigRef.current = '';
      return;
    }

    const timer = window.setTimeout(() => {
      const target = {
        provider: draft.provider,
        apiKey: draft.apiKey,
        baseUrl: draft.baseUrl,
      };
      loadModels(target, false);
      loadBalance(target, false);
    }, 600);

    return () => window.clearTimeout(timer);
  }, [open, draft.provider, draft.apiKey, draft.baseUrl, hasMatchingEnvKey, loadModels, loadBalance]);

  if (!open) return null;

  const currentPreset = PROVIDER_PRESETS[draft.provider];
  const selectedRemoteModel = remoteModels.find((m) => m.id === draft.model) ?? null;
  const thinkingSupport = inferModelSupportsThinking(draft.model, selectedRemoteModel);
  const visionSupport = inferModelSupportsVision(draft.provider, draft.model, selectedRemoteModel);
  const visionLockedOff = draft.provider === 'deepseek' && visionSupport === false;
  const effectiveVisionChecked = visionLockedOff ? false : draft.useVision;
  const rawActiveEffort = configDraft.profiles[configDraft.activeProvider].reasoningEffort;
  const normalizedActiveEffort = normalizeReasoningEffort(rawActiveEffort);
  const isCustomEffort =
    normalizedActiveEffort !== ('default' as ReasoningEffort) &&
    !isPresetReasoningEffort(normalizedActiveEffort);
  const isGlm = isGlmModelOrUrl(draft.model, draft.baseUrl);
  const isGlm53Or54 = /glm-5\.[34]/i.test(draft.model);

  const handleProviderSelect = (provider: LlmProvider) => {
    if (provider === configDraft.activeProvider) return;

    fetchAbortRef.current?.abort();
    balanceAbortRef.current?.abort();
    modelSeqRef.current += 1;
    balanceSeqRef.current += 1;
    setFetchingModels(false);
    setFetchingBalance(false);
    setRemoteModels([]);
    setFetchError(null);
    setBalanceData(null);
    setBalanceError(null);
    lastFetchedSigRef.current = '';
    lastBalanceSigRef.current = '';

    setConfigDraft((prev) => ({
      ...prev,
      activeProvider: provider,
    }));
  };

  const handleSelectRemoteModel = (modelId: string) => {
    const found = remoteModels.find((m) => m.id === modelId) ?? null;
    const inferredVision = inferModelSupportsVision(draft.provider, modelId, found);
    updateActiveProfile((prev) => ({
      ...prev,
      model: modelId,
      // Only force-off for text-only models; preserve user's parsing vision toggle otherwise
      useVision: inferredVision === false ? false : prev.useVision,
    }));
  };

  const handleModelInputChange = (nextModel: string) => {
    const matchedRemote = remoteModels.find((m) => m.id === nextModel.trim()) ?? null;
    const nextVisionCap = inferModelSupportsVision(draft.provider, nextModel, matchedRemote);
    updateActiveProfile((prev) => ({
      ...prev,
      model: nextModel,
      useVision: nextVisionCap === false ? false : prev.useVision,
    }));
  };

  const saveAndClose = () => {
    const dsModel =
      configDraft.profiles.deepseek.model.trim() || PROVIDER_PRESETS.deepseek.defaultModel;
    const dsVisionCap = inferModelSupportsVision('deepseek', dsModel);
    const cleanedProfiles: Record<LlmProvider, ProviderProfile> = {
      gemini: {
        ...configDraft.profiles.gemini,
        apiKey: configDraft.profiles.gemini.apiKey.trim(),
        baseUrl:
          configDraft.profiles.gemini.baseUrl.trim() || PROVIDER_PRESETS.gemini.defaultBaseUrl,
        model: configDraft.profiles.gemini.model.trim() || PROVIDER_PRESETS.gemini.defaultModel,
        reasoningEffort: normalizeReasoningEffort(configDraft.profiles.gemini.reasoningEffort),
      },
      deepseek: {
        ...configDraft.profiles.deepseek,
        apiKey: configDraft.profiles.deepseek.apiKey.trim(),
        baseUrl:
          configDraft.profiles.deepseek.baseUrl.trim() ||
          PROVIDER_PRESETS.deepseek.defaultBaseUrl,
        model: dsModel,
        useVision: dsVisionCap === false ? false : Boolean(configDraft.profiles.deepseek.useVision),
        reasoningEffort: normalizeReasoningEffort(configDraft.profiles.deepseek.reasoningEffort),
      },
      openai_compatible: {
        ...configDraft.profiles.openai_compatible,
        apiKey: configDraft.profiles.openai_compatible.apiKey.trim(),
        baseUrl:
          configDraft.profiles.openai_compatible.baseUrl.trim() ||
          PROVIDER_PRESETS.openai_compatible.defaultBaseUrl,
        model: configDraft.profiles.openai_compatible.model.trim(),
        reasoningEffort: normalizeReasoningEffort(
          configDraft.profiles.openai_compatible.reasoningEffort
        ),
      },
    };

    const nextStored: StoredLlmConfig = {
      activeProvider: configDraft.activeProvider,
      profiles: cleanedProfiles,
    };
    saveAllProviderProfiles(nextStored);
    onSave(
      profileToLlmSettings(nextStored.activeProvider, nextStored.profiles[nextStored.activeProvider])
    );
    setUnsavedPromptOpen(false);
    onClose();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    saveAndClose();
  };

  const handleConfirmClearAllKeys = () => {
    const cleared = clearAllApiKeys();
    setConfigDraft((prev) => {
      const next: StoredLlmConfig = {
        activeProvider: prev.activeProvider,
        profiles: {
          gemini: { ...prev.profiles.gemini, apiKey: '' },
          deepseek: { ...prev.profiles.deepseek, apiKey: '' },
          openai_compatible: { ...prev.profiles.openai_compatible, apiKey: '' },
        },
      };
      setInitialSnapshotStr(normalizeConfigForCompare(next));
      return next;
    });
    setClearConfirmOpen(false);
    setRemoteModels([]);
    setBalanceData(null);
    onBalanceLoaded(null);
    onSave(
      profileToLlmSettings(cleared.activeProvider, cleared.profiles[cleared.activeProvider])
    );
    onClearAllKeys?.();
    setUtilityFeedback({ type: 'ok', text: '已清空本地保存的所有 API Key。' });
  };

  const handleOpenDataDir = async () => {
    const fn = window.pywebview?.api?.open_data_dir;
    if (!fn) return;
    try {
      const res = await fn();
      if (res?.ok || res?.opened) {
        setUtilityFeedback({
          type: 'ok',
          text: res.path ? `已打开本地数据目录：${res.path}` : '已打开本地数据目录。',
        });
      } else {
        setUtilityFeedback({
          type: 'err',
          text: res?.error || '无法打开本地数据目录。',
        });
      }
    } catch (err) {
      setUtilityFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '打开本地数据目录失败。',
      });
    }
  };

  const hasAnySavedKey = PROVIDER_ORDER.some((p) => Boolean(configDraft.profiles[p].apiKey.trim()));
  const canOpenDesktopDataDir = Boolean(
    typeof window !== 'undefined' && window.pywebview?.api?.open_data_dir
  );
  const dpapiEnabled = Boolean(desktopInfo?.dpapi_available || isDpapiProtected());

  const canQueryRemote = Boolean(draft.apiKey.trim()) || hasMatchingEnvKey;
  const usageStats = activeAnalysis?.usage_stats ?? null;
  const hasInteractionUsage = Boolean(
    interactionUsage && (interactionUsage.calls > 0 || interactionUsage.total_tokens > 0)
  );
  const combinedTotalTokens =
    (usageStats?.total_tokens ?? 0) + (interactionUsage?.total_tokens ?? 0);
  const isReasoningDegraded = Boolean(
    usageStats &&
      (usageStats.actual_reasoning_effort === 'fallback_default' ||
        (usageStats.requested_reasoning_effort &&
          usageStats.actual_reasoning_effort &&
          usageStats.actual_reasoning_effort !== usageStats.requested_reasoning_effort))
  );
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
  const activeDomainProfile = getDomainProfile(
    activeAnalysis?.paper_meta.domain ?? activePaper?.domain
  );

  const effectiveUpdateInfo = localUpdateInfo ?? updateInfo;
  const resolvedAppVersion =
    desktopInfo?.version ||
    effectiveUpdateInfo?.current_version ||
    __APP_VERSION__;
  const hasVisibleUpdateDot = shouldShowUpdatePrompt(effectiveUpdateInfo, ignoredUpdateVersion);

  const tabSubtitle =
    activeTab === 'reading'
      ? '集中管理界面外观主题、当前论文解析模式、学科预设与批量导入偏好（即时生效）'
      : activeTab === 'graph'
        ? '自定义流程图排版策略、紧凑密度、缩放保护与交互展开偏好（即时生效）'
        : activeTab === 'usage'
          ? '查看当前论文解析与追问/划词交互的 Token 消耗明细及思考强度生效状态'
          : activeTab === 'about'
            ? '查看当前 PaperPrism 版本、检查 GitHub Releases 新版本与管理忽略记录'
            : '每个厂商独立保存各自的 API Key、模型与思考强度，来回切换永不丢失';

  return (
    /* Backdrop intentionally has NO onClick so accidental outside clicks never close SettingsModal */
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/45 dark:bg-black/70 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div className="relative w-full max-w-[700px] h-[min(720px,86vh)] rounded-2xl bg-surface-canvas border border-line-strong shadow-popover overflow-hidden flex flex-col">
        {/* Header + 4-Tab Switcher (Pinned) */}
        <div className="shrink-0 bg-surface-panel border-b border-line-subtle">
          <div className="flex items-center justify-between px-6 pt-4 pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-accent-soft border border-accent-border flex items-center justify-center text-accent">
                {activeTab === 'reading' ? (
                  <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
                ) : activeTab === 'graph' ? (
                  <GitBranch className="w-4 h-4" aria-hidden="true" />
                ) : activeTab === 'usage' ? (
                  <Coins className="w-4 h-4" aria-hidden="true" />
                ) : activeTab === 'about' ? (
                  <Info className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <KeyRound className="w-4 h-4" aria-hidden="true" />
                )}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 id="settings-modal-title" className="font-serif text-[17px] font-semibold text-ink-900">
                    设置中心
                  </h2>
                  {isDirty && (
                    <span className="px-2 py-0.5 rounded-full bg-accent-soft border border-accent-border text-[10.5px] font-medium text-accent-ink">
                      模型配置未保存
                    </span>
                  )}
                </div>
                <p className="text-xs text-ink-500">{tabSubtitle}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleRequestClose}
              className="p-1.5 rounded-lg text-ink-400 hover:text-ink-900 hover:bg-surface-subtle transition-colors cursor-pointer"
              aria-label="关闭设置"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="px-6 pb-3 overflow-x-auto">
            <div
              role="tablist"
              aria-label="设置分类"
              className="inline-flex items-center rounded-xl bg-surface-subtle p-1 border border-line-subtle gap-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'model'}
                onClick={() => setActiveTab('model')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all cursor-pointer ${
                  activeTab === 'model'
                    ? 'bg-surface-panel text-accent-ink shadow-card font-semibold'
                    : 'text-ink-600 hover:text-ink-900'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                <span>模型与 API</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'reading'}
                onClick={() => setActiveTab('reading')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all cursor-pointer ${
                  activeTab === 'reading'
                    ? 'bg-surface-panel text-accent-ink shadow-card font-semibold'
                    : 'text-ink-600 hover:text-ink-900'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                <span>阅读与解析</span>
              </button>
              {graphSettings && onChangeGraphSettings && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'graph'}
                  onClick={() => setActiveTab('graph')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all ${
                    activeTab === 'graph'
                      ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-200 shadow-sm'
                      : 'text-ink-600 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100'
                  }`}
                >
                  <GitBranch className="w-3.5 h-3.5" />
                  <span>流程图与视图</span>
                </button>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'usage'}
                onClick={() => setActiveTab('usage')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all ${
                  activeTab === 'usage'
                    ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-200 shadow-sm'
                    : 'text-ink-600 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100'
                }`}
              >
                <Coins className="w-3.5 h-3.5" />
                <span>消耗与统计</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'about'}
                onClick={() => setActiveTab('about')}
                className={`relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all cursor-pointer ${
                  activeTab === 'about'
                    ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-200 shadow-sm'
                    : 'text-ink-600 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100'
                }`}
              >
                <Info className="w-3.5 h-3.5" aria-hidden="true" />
                <span>关于与更新</span>
                {hasVisibleUpdateDot && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-accent shrink-0"
                    aria-label="发现新版本"
                  />
                )}
              </button>
            </div>
          </div>
        </div>

        {activeTab === 'reading' ? (
          <div className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-4">
            {/* 1. Theme Appearance */}
            <div className="flex items-center justify-between flex-wrap gap-3 rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 px-4 py-3.5">
              <div className="flex items-center gap-2.5">
                <Palette className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <div>
                  <div className="text-sm font-medium text-ink-900 dark:text-slate-100">
                    外观主题
                  </div>
                  <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5">
                    浅色 / 深色 / 跟随系统，即时生效并自动保存
                  </p>
                </div>
              </div>
              <ThemeToggle mode={themeMode} onChange={onChangeTheme} showLabels />
            </div>

            {/* 1b. Analysis Panel Typography Size & Line Height */}
            {onChangeAnalysisTextSize && (
              <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 px-4 py-3.5 space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Type className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-ink-900 dark:text-slate-100">
                        分析面板正文字号 / 行距
                      </div>
                      <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5">
                        联动调整字号、行距与段落留白（不影响流程图与 PDF）
                      </p>
                    </div>
                  </div>
                  <div
                    role="radiogroup"
                    aria-label="分析面板正文字号与行距"
                    className="inline-flex items-center rounded-xl border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-900 p-1 gap-1 shrink-0"
                  >
                    {ANALYSIS_TEXT_SIZE_OPTIONS.map((opt) => {
                      const active = analysisTextSize === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          title={opt.description}
                          onClick={() => onChangeAnalysisTextSize(opt.value)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all flex flex-col items-center leading-tight ${
                            active
                              ? 'bg-indigo-600 text-white shadow-sm'
                              : 'text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          <span>{opt.label}</span>
                          <span
                            className={`text-[9.5px] font-mono mt-0.5 ${
                              active ? 'text-indigo-100' : 'text-ink-400 dark:text-slate-500'
                            }`}
                          >
                            {opt.spec}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Live Typography Preview */}
                <div className="rounded-lg border border-paper-200/80 dark:border-slate-700/70 bg-paper-50/75 dark:bg-slate-900/70 px-3.5 py-2.5 text-ink-800 dark:text-slate-200">
                  <div className="pp-prose">
                    <p className="pp-prose-para">
                      预览示例：该模块在保持线性复杂度的前提下，通过多尺度门控融合显著提升了长序列建模的稳定性。
                    </p>
                    <p className="pp-prose-para">
                      切换「紧凑 / 标准 / 舒适」可即时对比字号、行距与段落留白差异。
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* 2. Current Paper Analysis Mode & Discipline Preset */}
            <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 divide-y divide-paper-100 dark:divide-slate-700/80">
              <div className="px-4 py-2.5 bg-paper-50/75 dark:bg-slate-800/90 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-ink-700 dark:text-slate-200">
                  论文解析偏好{activePaper ? '（当前论文）' : '（默认设置）'}
                </span>
                {activePaper && (
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] font-medium rounded-full border ${activeDomainProfile.badgeCls}`}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: activeDomainProfile.dotColor }}
                    />
                    <span>识别学科：{activeDomainProfile.shortLabel}</span>
                  </span>
                )}
              </div>

              {activePaper && onToggleSurveyMode && (
                <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-sm font-medium text-ink-900 dark:text-slate-100">
                      <BookOpenCheck className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                      <span>当前论文综述模式</span>
                    </div>
                    <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                      开启后即时切换为「综述精读与主流方法族横向对比表」视图；重新解析时将按全章分层策略解析。
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isSurveyMode}
                    disabled={isAnalyzing || togglingSurveyMode}
                    onClick={onToggleSurveyMode}
                    className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                      isSurveyMode
                        ? 'bg-teal-600 cursor-pointer'
                        : 'bg-paper-300 dark:bg-slate-600 cursor-pointer'
                    }`}
                  >
                    {togglingSurveyMode ? (
                      <Loader2 className="w-4 h-4 m-auto animate-spin text-white" />
                    ) : (
                      <span
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                          isSurveyMode ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    )}
                  </button>
                </div>
              )}

              {onChangeDomainPreset && (
                <div className="px-4 py-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div>
                      <div className="text-sm font-medium text-ink-900 dark:text-slate-100">
                        学科解析预设
                      </div>
                      <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5">
                        决定新导入或重新解析论文时采用的学科提示词与术语模板
                      </p>
                    </div>
                    <select
                      value={domainPreset}
                      onChange={(e) => onChangeDomainPreset(e.target.value as DomainPreset)}
                      className="rounded-xl border border-paper-300 dark:border-slate-600 bg-paper-50 dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-ink-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none"
                    >
                      {DOMAIN_PRESET_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {activePaper && onReanalyzePaper && (
                    <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-paper-100 dark:border-slate-700/70">
                      <span className="text-[11px] text-ink-500 dark:text-slate-400 truncate">
                        更改学科预设后，可对当前论文立即应用重解析
                      </span>
                      <button
                        type="button"
                        disabled={isAnalyzing}
                        onClick={onReanalyzePaper}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium disabled:opacity-50 transition-colors shrink-0"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>以此预设重新解析</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 3. Reading & Batch Import Preferences */}
            <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 divide-y divide-paper-100 dark:divide-slate-700/80">
              {onChangeShowPdfNoteIcons && (
                <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-medium text-ink-900 dark:text-slate-100">
                      <StickyNote className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                      <span>在 PDF 页面显示笔记图标</span>
                    </div>
                    <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                      在有笔记的高亮所在行外侧页边距显示小图标，点击可就地快速查看或编辑笔记（也可在 PDF 工具栏一键开关）。
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={showPdfNoteIcons}
                    onClick={() => onChangeShowPdfNoteIcons(!showPdfNoteIcons)}
                    className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                      showPdfNoteIcons ? 'bg-indigo-600' : 'bg-paper-300 dark:bg-slate-600'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                        showPdfNoteIcons ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              )}

              {typeof autoAnalyzeMulti === 'boolean' && onChangeAutoAnalyzeMulti && (
                <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-medium text-ink-900 dark:text-slate-100">
                      <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                      <span>批量导入多篇 PDF 自动并发解析</span>
                    </div>
                    <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                      一次拖入或选择多篇 PDF 时，每上传完成一篇即自动在后台并发启动 AI 解析；关闭则仅先入库。
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoAnalyzeMulti}
                    onClick={() => onChangeAutoAnalyzeMulti(!autoAnalyzeMulti)}
                    className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                      autoAnalyzeMulti ? 'bg-indigo-600' : 'bg-paper-300 dark:bg-slate-600'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                        autoAnalyzeMulti ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="shrink-0 flex items-center justify-end px-6 py-3.5 bg-white dark:bg-slate-900 border-t border-paper-200 dark:border-slate-800">
            <button
              type="button"
              onClick={handleRequestClose}
              className="px-5 py-2 rounded-xl text-sm font-medium bg-ink-900 dark:bg-indigo-600 text-white hover:bg-ink-700 dark:hover:bg-indigo-500 transition-colors shadow-sm"
            >
              完成
            </button>
          </div>
          </div>
        ) : activeTab === 'usage' ? (
          <div className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-4">
            {activePaper && (usageStats || hasInteractionUsage) ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 p-3.5">
                    <div className="text-[11px] font-medium text-ink-500 dark:text-slate-400">
                      论文解析消耗
                    </div>
                    <div className="mt-1 font-mono text-lg font-bold text-ink-900 dark:text-slate-100">
                      {(usageStats?.total_tokens ?? 0).toLocaleString()}
                    </div>
                    <div className="text-[10.5px] text-ink-400 dark:text-slate-500 mt-0.5">
                      {usageStats ? `耗时 ${usageStats.duration_sec.toFixed(1)}s` : '暂无解析记录'}
                    </div>
                  </div>
                  <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 p-3.5">
                    <div className="text-[11px] font-medium text-ink-500 dark:text-slate-400">
                      追问 / 划词 / 纠错
                    </div>
                    <div className="mt-1 font-mono text-lg font-bold text-indigo-700 dark:text-indigo-300">
                      {(interactionUsage?.total_tokens ?? 0).toLocaleString()}
                    </div>
                    <div className="text-[10.5px] text-ink-400 dark:text-slate-500 mt-0.5 truncate">
                      {interactionBreakdownLabel || '暂无交互调用'}
                    </div>
                  </div>
                  <div className="rounded-xl border border-indigo-200/80 dark:border-indigo-500/35 bg-indigo-50/55 dark:bg-indigo-500/10 p-3.5">
                    <div className="text-[11px] font-semibold text-indigo-800 dark:text-indigo-300">
                      当前论文累计总计
                    </div>
                    <div className="mt-1 font-mono text-lg font-bold text-indigo-950 dark:text-white">
                      {combinedTotalTokens.toLocaleString()}
                    </div>
                    <div className="text-[10.5px] text-indigo-700/80 dark:text-indigo-300/80 mt-0.5">
                      Tokens（精确 API 返回统计）
                    </div>
                  </div>
                </div>

                {usageStats && (
                  <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 p-4 space-y-2 text-xs">
                    <div className="flex items-center justify-between pb-2 border-b border-paper-100 dark:border-slate-700/80">
                      <span className="font-semibold text-ink-900 dark:text-slate-100">
                        结构化解析明细
                      </span>
                      <span className="font-mono text-[11px] text-ink-500 dark:text-slate-400">
                        {usageStats.model || usageStats.provider}
                      </span>
                    </div>

                    {(usageStats.requested_reasoning_effort ||
                      usageStats.actual_reasoning_effort) && (
                      <div className="rounded-lg bg-paper-50 dark:bg-slate-900/70 border border-paper-200/80 dark:border-slate-700 px-3 py-2 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ink-500 dark:text-slate-400">请求思考强度</span>
                          <span className="font-medium text-ink-800 dark:text-slate-200">
                            {formatReasoningEffortLabel(usageStats.requested_reasoning_effort)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ink-500 dark:text-slate-400">实际生效强度</span>
                          <span
                            className={`inline-flex items-center gap-1 font-semibold ${
                              isReasoningDegraded
                                ? 'text-amber-700 dark:text-amber-300'
                                : 'text-emerald-700 dark:text-emerald-300'
                            }`}
                          >
                            {isReasoningDegraded && <AlertTriangle className="w-3 h-3" />}
                            {formatReasoningEffortLabel(usageStats.actual_reasoning_effort)}
                          </span>
                        </div>
                        {usageStats.reasoning_fallback_reason && (
                          <p className="text-[11px] text-amber-800 dark:text-amber-200 pt-1 border-t border-paper-200/70 dark:border-slate-700 leading-relaxed">
                            {usageStats.reasoning_fallback_reason}
                          </p>
                        )}
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 pt-1">
                      <div className="flex items-center justify-between">
                        <span className="text-ink-500 dark:text-slate-400">输入 Token</span>
                        <span className="font-mono text-ink-800 dark:text-slate-200">
                          {usageStats.prompt_tokens.toLocaleString()}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-ink-500 dark:text-slate-400">输出 Token</span>
                        <span className="font-mono text-ink-800 dark:text-slate-200">
                          {usageStats.completion_tokens.toLocaleString()}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-ink-500 dark:text-slate-400">深度思考 Token</span>
                        <span className="font-mono text-indigo-700 dark:text-indigo-300">
                          {usageStats.reasoning_tokens.toLocaleString()}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-ink-500 dark:text-slate-400">缓存命中 Token</span>
                        <span className="font-mono text-emerald-700 dark:text-emerald-300">
                          {usageStats.cached_tokens.toLocaleString()}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {hasInteractionUsage && interactionUsage && (
                  <div className="rounded-xl border border-indigo-200/70 dark:border-indigo-500/30 bg-indigo-50/45 dark:bg-indigo-500/10 p-4 space-y-2 text-xs">
                    <div className="flex items-center justify-between pb-1.5 border-b border-indigo-200/60 dark:border-indigo-500/25">
                      <span className="font-semibold text-indigo-900 dark:text-indigo-200">
                        交互累计明细（{interactionBreakdownLabel}）
                      </span>
                      {interactionUsage.last_model && (
                        <span className="font-mono text-[11px] text-indigo-700 dark:text-indigo-300">
                          {interactionUsage.last_model}
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-x-6 gap-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-ink-500 dark:text-slate-400">交互输入</span>
                        <span className="font-mono text-ink-800 dark:text-slate-200">
                          {interactionUsage.prompt_tokens.toLocaleString()}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-ink-500 dark:text-slate-400">交互输出</span>
                        <span className="font-mono text-ink-800 dark:text-slate-200">
                          {interactionUsage.completion_tokens.toLocaleString()}
                        </span>
                      </div>
                      {interactionUsage.reasoning_tokens > 0 && (
                        <div className="flex items-center justify-between">
                          <span className="text-ink-500 dark:text-slate-400">交互思考</span>
                          <span className="font-mono text-indigo-700 dark:text-indigo-300">
                            {interactionUsage.reasoning_tokens.toLocaleString()}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {actualSpent && actualSpent.paperId === activePaper.id && (
                  <div className="rounded-xl bg-emerald-50/85 dark:bg-emerald-500/15 border border-emerald-200/80 dark:border-emerald-500/30 px-4 py-3 flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                        本次解析余额实扣
                      </div>
                      <p className="text-[11px] text-emerald-700/85 dark:text-emerald-300/80 mt-0.5">
                        按解析前后接口实时余额差值精确计算
                      </p>
                    </div>
                    <span className="font-mono text-sm font-bold text-emerald-950 dark:text-emerald-100">
                      {formatCurrencySymbol(actualSpent.currency)}
                      {actualSpent.amount < 0.01
                        ? actualSpent.amount.toFixed(4)
                        : actualSpent.amount.toFixed(2)}{' '}
                      {actualSpent.currency}
                    </span>
                  </div>
                )}
              </>
            ) : (
              <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 px-5 py-8 text-center space-y-2">
                <Coins className="w-7 h-7 mx-auto text-amber-500/80" />
                <p className="text-sm font-medium text-ink-800 dark:text-slate-200">
                  {activePaper ? '当前论文尚未产生 Token 消耗统计' : '请先打开一篇已解析的论文'}
                </p>
                <p className="text-xs text-ink-500 dark:text-slate-400 max-w-sm mx-auto leading-relaxed">
                  完成论文解析或发起 AI 追问、划词解释后，这里会集中展示精确的输入/输出/思考 Token 与实扣统计。
                </p>
              </div>
            )}

            {/* Quick Cached Balance Overview */}
            {cachedBalance && cachedBalance.supported && cachedBalance.balances.length > 0 && (
              <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 px-4 py-3 flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <Wallet className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="text-ink-600 dark:text-slate-300">最近查询账户余额：</span>
                  {cachedBalance.balances.map((b, i) => (
                    <span
                      key={`${b.currency}-${i}`}
                      className="font-mono font-semibold text-emerald-800 dark:text-emerald-300"
                    >
                      {formatCurrencySymbol(b.currency)}
                      {b.total_balance} {b.currency}
                    </span>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('model')}
                  className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  前往模型页刷新 →
                </button>
              </div>
            )}

          </div>

          <div className="shrink-0 flex items-center justify-end px-6 py-3.5 bg-white dark:bg-slate-900 border-t border-paper-200 dark:border-slate-800">
            <button
              type="button"
              onClick={handleRequestClose}
              className="px-5 py-2 rounded-xl text-sm font-medium bg-ink-900 dark:bg-indigo-600 text-white hover:bg-ink-700 dark:hover:bg-indigo-500 transition-colors shadow-sm"
            >
              完成
            </button>
          </div>
          </div>
        ) : activeTab === 'graph' && graphSettings && onChangeGraphSettings ? (
          <div className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-4">
            {/* 1. Layout Strategy */}
            <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 p-4 space-y-2.5">
              <div>
                <div className="text-sm font-medium text-ink-900 dark:text-slate-100">
                  1. 布局策略（内外层排布方向）
                </div>
                <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5">
                  解决大块展开后整张图变得过宽或过长、不得不频繁缩放拖拽的问题
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {(
                  [
                    {
                      value: 'auto' as GraphLayoutStrategy,
                      label: '自动适配画布',
                      desc: '按当前画布宽高比自动选择最匹配的正交排布',
                    },
                    {
                      value: 'orthogonal' as GraphLayoutStrategy,
                      label: '内外正交混排',
                      desc: '外层横向(LR)时内部纵向(TB)，反之亦然',
                    },
                    {
                      value: 'classic' as GraphLayoutStrategy,
                      label: '经典同向',
                      desc: '内外层保持同一方向，延续旧版经典排布',
                    },
                  ] as const
                ).map((opt) => {
                  const active = graphSettings.layoutStrategy === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        onChangeGraphSettings({ ...graphSettings, layoutStrategy: opt.value })
                      }
                      className={`text-left p-3 rounded-xl border transition-all ${
                        active
                          ? 'bg-indigo-50/75 dark:bg-indigo-500/15 border-indigo-400 dark:border-indigo-500 ring-1 ring-indigo-500/20'
                          : 'bg-paper-50/70 dark:bg-slate-900/50 border-paper-200 dark:border-slate-700 hover:border-paper-300 dark:hover:border-slate-600'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold text-ink-900 dark:text-slate-100">
                          {opt.label}
                        </span>
                        {active && (
                          <CheckCircle2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                        )}
                      </div>
                      <p className="text-[11px] text-ink-500 dark:text-slate-400 mt-1 leading-relaxed">
                        {opt.desc}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 2. Auto-Wrap & Wide Fanout Packing */}
            <div className="flex items-center justify-between gap-4 rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 px-4 py-3.5">
              <div>
                <div className="text-sm font-medium text-ink-900 dark:text-slate-100">
                  2. 长链自动折行与多分支网格化
                </div>
                <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                  当阶段大块 ≥ 4 个或画布比例过宽/过瘦时自动 2–3 列折行；平行分支（如综述多流派）自动 2 列网格排布。
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={graphSettings.autoWrap}
                onClick={() =>
                  onChangeGraphSettings({ ...graphSettings, autoWrap: !graphSettings.autoWrap })
                }
                className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                  graphSettings.autoWrap
                    ? 'bg-indigo-600'
                    : 'bg-paper-300 dark:bg-slate-600'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                    graphSettings.autoWrap ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {/* 3. Layout Density */}
            <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 p-4 space-y-2.5">
              <div>
                <div className="text-sm font-medium text-ink-900 dark:text-slate-100">
                  3. 排版密度与卡片高度
                </div>
                <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5">
                  无张量维度的节点自动收紧高度，并根据可见节点数动态调节层间距与卡片间距
                </p>
              </div>
              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-paper-100 dark:bg-slate-900/80 border border-paper-200/80 dark:border-slate-700">
                {(
                  [
                    { value: 'auto' as GraphDensity, label: '智能自适应' },
                    { value: 'compact' as GraphDensity, label: '紧凑高密度' },
                    { value: 'comfortable' as GraphDensity, label: '舒展清晰' },
                  ] as const
                ).map((opt) => {
                  const active = graphSettings.density === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        onChangeGraphSettings({ ...graphSettings, density: opt.value })
                      }
                      className={`py-1.5 px-2 rounded-lg text-xs font-medium transition-all ${
                        active
                          ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-300 shadow-sm border border-indigo-200/80 dark:border-indigo-500/30'
                          : 'text-ink-600 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 4. Min Readable Zoom & Stage Quick-Nav */}
            <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 divide-y divide-paper-100 dark:divide-slate-700/80">
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div>
                  <div className="text-sm font-medium text-ink-900 dark:text-slate-100">
                    4a. 最小可读缩放保护
                  </div>
                  <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5">
                    自动适配视野时保证缩放不低于 55%（避免节点文字缩成蚂蚁字），仍支持手动滚轮缩小查看全貌。
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={graphSettings.minReadableZoom}
                  onClick={() =>
                    onChangeGraphSettings({
                      ...graphSettings,
                      minReadableZoom: !graphSettings.minReadableZoom,
                    })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                    graphSettings.minReadableZoom
                      ? 'bg-indigo-600'
                      : 'bg-paper-300 dark:bg-slate-600'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                      graphSettings.minReadableZoom ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div>
                  <div className="text-sm font-medium text-ink-900 dark:text-slate-100">
                    4b. 顶部阶段快速导航条
                  </div>
                  <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5">
                    在图谱顶部显示各宏观阶段胶囊标签，点击即可平滑定位至对应阶段，无需手动拖画布。
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={graphSettings.showStageNav}
                  onClick={() =>
                    onChangeGraphSettings({
                      ...graphSettings,
                      showStageNav: !graphSettings.showStageNav,
                    })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                    graphSettings.showStageNav
                      ? 'bg-indigo-600'
                      : 'bg-paper-300 dark:bg-slate-600'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                      graphSettings.showStageNav ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* 5. Optional Expand & Drill-down Preferences (OFF by default) */}
            <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 divide-y divide-paper-100 dark:divide-slate-700/80">
              <div className="px-4 py-2.5 bg-paper-50/75 dark:bg-slate-800/90 flex items-center justify-between">
                <span className="text-xs font-semibold text-ink-700 dark:text-slate-200">
                  5. 展开与钻取偏好（默认关闭，按需开启）
                </span>
                <span className="text-[10.5px] text-ink-400 dark:text-slate-500">
                  进阶专注阅读选项
                </span>
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div>
                  <div className="text-sm font-medium text-ink-900 dark:text-slate-100">
                    单块聚焦展开（手风琴模式）
                  </div>
                  <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5">
                    展开一个大块时自动收起其他已展开大块，保持视野整洁（仍可通过「一键展开全部块」全部展开）。
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={graphSettings.focusExpandMode}
                  onClick={() =>
                    onChangeGraphSettings({
                      ...graphSettings,
                      focusExpandMode: !graphSettings.focusExpandMode,
                    })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                    graphSettings.focusExpandMode
                      ? 'bg-indigo-600'
                      : 'bg-paper-300 dark:bg-slate-600'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                      graphSettings.focusExpandMode ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div>
                  <div className="text-sm font-medium text-ink-900 dark:text-slate-100">
                    双击大块进入子图钻取
                  </div>
                  <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5">
                    双击任意宏观大块（或点击钻取按钮）进入独立子图视图，专注精读该阶段内部细节并支持面包屑返回。
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={graphSettings.doubleClickDrilldown}
                  onClick={() =>
                    onChangeGraphSettings({
                      ...graphSettings,
                      doubleClickDrilldown: !graphSettings.doubleClickDrilldown,
                    })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                    graphSettings.doubleClickDrilldown
                      ? 'bg-indigo-600'
                      : 'bg-paper-300 dark:bg-slate-600'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                      graphSettings.doubleClickDrilldown ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>

          </div>

          {/* Graph Tab Footer (Pinned) */}
          <div className="shrink-0 flex items-center justify-between gap-2 px-6 py-3.5 bg-white dark:bg-slate-900 border-t border-paper-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => onChangeGraphSettings({ ...DEFAULT_GRAPH_SETTINGS })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-ink-700 dark:text-slate-200 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>恢复默认</span>
            </button>
            <button
              type="button"
              onClick={handleRequestClose}
              className="px-5 py-2 rounded-xl text-sm font-medium bg-ink-900 dark:bg-indigo-600 text-white hover:bg-ink-700 dark:hover:bg-indigo-500 transition-colors shadow-sm"
            >
              完成
            </button>
          </div>
          </div>
        ) : activeTab === 'about' ? (
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-4">
              {/* Current App Version & Manual Check Card */}
              <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 p-4 space-y-3.5">
                <div className="flex items-start justify-between flex-wrap gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <img
                      src="/logo.png"
                      alt="PaperPrism"
                      className="w-10 h-10 rounded-xl object-contain border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-900 p-1 shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center flex-wrap gap-2">
                        <span className="text-sm font-semibold text-ink-900 dark:text-slate-100">
                          PaperPrism
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-paper-100 dark:bg-slate-700 border border-paper-200 dark:border-slate-600 text-[11px] font-mono pp-tabular font-semibold text-ink-800 dark:text-slate-200">
                          v{resolvedAppVersion}
                        </span>
                        {desktopInfo?.is_desktop && (
                          <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200/80 dark:border-indigo-500/30 text-[10.5px] font-medium text-indigo-700 dark:text-indigo-300">
                            {desktopInfo.portable_mode ? '便携桌面版' : '桌面版'}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-ink-500 dark:text-slate-400 mt-1">
                        本地优先学术论文精读桌面工作台 · 启动后静默检测新版本（24h 冷却，离线完全静默）
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={checkingUpdate}
                    onClick={() => void handleManualCheckUpdate()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-accent hover:bg-accent-hover text-accent-fg shadow-card disabled:opacity-55 transition-colors shrink-0 cursor-pointer"
                  >
                    {checkingUpdate ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>{checkingUpdate ? '正在检查...' : '检查更新'}</span>
                  </button>
                </div>

                {/* Update Check Status Result */}
                {updateCheckError ? (
                  <div className="rounded-lg border border-amber-200/80 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-950/25 px-3 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">{updateCheckError}</span>
                  </div>
                ) : effectiveUpdateInfo ? (
                  <div
                    className={`rounded-xl border p-3.5 space-y-2.5 ${
                      effectiveUpdateInfo.status === 'ok' && effectiveUpdateInfo.has_update
                        ? 'border-accent-border bg-accent-soft/65 dark:bg-indigo-950/25'
                        : effectiveUpdateInfo.status === 'ok'
                          ? 'border-emerald-200/80 dark:border-emerald-500/30 bg-emerald-50/55 dark:bg-emerald-950/20'
                          : 'border-paper-200 dark:border-slate-700 bg-paper-50/80 dark:bg-slate-900/60'
                    }`}
                  >
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {effectiveUpdateInfo.status === 'ok' && effectiveUpdateInfo.has_update ? (
                          <Sparkles className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
                        ) : effectiveUpdateInfo.status === 'ok' ? (
                          <CheckCircle2
                            className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0"
                            aria-hidden="true"
                          />
                        ) : (
                          <Info className="w-4 h-4 text-ink-500 dark:text-slate-400 shrink-0" aria-hidden="true" />
                        )}
                        <span className="text-xs font-semibold text-ink-900 dark:text-slate-100">
                          {effectiveUpdateInfo.status === 'ok' && effectiveUpdateInfo.has_update
                            ? `发现新版本 v${effectiveUpdateInfo.latest_version}${
                                effectiveUpdateInfo.release_name &&
                                effectiveUpdateInfo.release_name !==
                                  `v${effectiveUpdateInfo.latest_version}`
                                  ? ` · ${effectiveUpdateInfo.release_name}`
                                  : ''
                              }`
                            : effectiveUpdateInfo.status === 'ok'
                              ? effectiveUpdateInfo.message || '当前已是最新版本'
                              : effectiveUpdateInfo.message || '暂未能连接到 GitHub 更新源'}
                        </span>
                      </div>
                      {effectiveUpdateInfo.published_at && (
                        <span className="text-[11px] font-mono pp-tabular text-ink-400 dark:text-slate-400">
                          {effectiveUpdateInfo.published_at.slice(0, 10)}
                        </span>
                      )}
                    </div>

                    {effectiveUpdateInfo.status === 'ok' &&
                      effectiveUpdateInfo.has_update &&
                      effectiveUpdateInfo.release_notes && (
                        <div className="rounded-lg border border-line-subtle bg-surface-panel/90 px-3 py-2.5 max-h-44 overflow-y-auto">
                          <div className="text-[10.5px] font-semibold text-ink-500 dark:text-slate-400 mb-1">
                            更新日志摘要
                          </div>
                          <pre className="whitespace-pre-wrap break-words font-sans text-xs text-ink-700 dark:text-slate-200 leading-relaxed m-0">
                            {effectiveUpdateInfo.release_notes}
                          </pre>
                        </div>
                      )}

                    <div className="flex items-center flex-wrap gap-2 pt-0.5">
                      {effectiveUpdateInfo.status === 'ok' &&
                        effectiveUpdateInfo.has_update &&
                        effectiveUpdateInfo.assets.slice(0, 2).map((asset) => (
                          <a
                            key={asset.name}
                            href={asset.download_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-accent-fg text-xs font-medium shadow-card transition-colors"
                          >
                            <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate max-w-[230px]">{asset.name}</span>
                            {asset.size > 0 && (
                              <span className="font-mono pp-tabular text-[10.5px] opacity-85">
                                ({formatAssetSize(asset.size)})
                              </span>
                            )}
                          </a>
                        ))}

                      {effectiveUpdateInfo.release_url && (
                        <a
                          href={effectiveUpdateInfo.release_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-line-strong bg-surface-panel hover:bg-surface-subtle text-xs font-medium text-ink-700 dark:text-slate-200 transition-colors"
                        >
                          <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            {effectiveUpdateInfo.has_update
                              ? '前往下载 / 查看 Release'
                              : '查看 GitHub Releases'}
                          </span>
                        </a>
                      )}

                      {effectiveUpdateInfo.status === 'ok' &&
                        effectiveUpdateInfo.has_update &&
                        effectiveUpdateInfo.latest_version &&
                        onIgnoreUpdateVersion &&
                        !isVersionIgnored(
                          effectiveUpdateInfo.latest_version,
                          ignoredUpdateVersion
                        ) && (
                          <button
                            type="button"
                            onClick={() =>
                              onIgnoreUpdateVersion(effectiveUpdateInfo.latest_version!)
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-ink-500 hover:text-ink-900 hover:bg-surface-subtle transition-colors cursor-pointer"
                          >
                            <span>暂不提示此版本</span>
                          </button>
                        )}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-ink-500 dark:text-slate-400">
                    尚未执行本次会话更新检查，点击右上角「检查更新」可立即获取 GitHub 最新版本信息。
                  </p>
                )}
              </div>

              {/* Ignored Version Management */}
              <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 px-4 py-3.5 flex items-center justify-between flex-wrap gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-ink-900 dark:text-slate-100">
                    已忽略的更新版本
                  </div>
                  <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                    {ignoredUpdateVersion
                      ? `当前已忽略 v${ignoredUpdateVersion}，后续启动将不再提示该版本，直到发布更高版本。`
                      : '当前未忽略任何版本。点击新版本提示中的「暂不提示此版本」后将记录在此。'}
                  </p>
                </div>
                {ignoredUpdateVersion && onClearIgnoredUpdateVersion ? (
                  <button
                    type="button"
                    onClick={onClearIgnoredUpdateVersion}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-paper-300 dark:border-slate-600 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-xs font-medium text-ink-700 dark:text-slate-200 transition-colors shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>清除忽略记录</span>
                  </button>
                ) : (
                  <span className="text-xs font-mono text-ink-400 dark:text-slate-500 shrink-0">
                    无
                  </span>
                )}
              </div>

              {/* Repository Link */}
              <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 px-4 py-3.5 flex items-center justify-between flex-wrap gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-ink-900 dark:text-slate-100">
                    开源仓库与反馈
                  </div>
                  <p className="text-xs text-ink-500 dark:text-slate-400 mt-0.5">
                    github.com/Hello77world/PaperPrism
                  </p>
                </div>
                <a
                  href="https://github.com/Hello77world/PaperPrism/releases"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-paper-300 dark:border-slate-600 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-xs font-medium text-ink-700 dark:text-slate-200 transition-colors shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>打开 Releases 页面</span>
                </a>
              </div>
            </div>

            <div className="shrink-0 flex items-center justify-end gap-2 px-6 py-3.5 bg-white dark:bg-slate-900 border-t border-paper-200 dark:border-slate-800">
              <button
                type="button"
                onClick={handleRequestClose}
                className="px-5 py-2 rounded-xl text-sm font-medium bg-ink-900 dark:bg-indigo-600 text-white hover:bg-ink-700 dark:hover:bg-indigo-500 transition-colors shadow-sm cursor-pointer"
              >
                完成
              </button>
            </div>
          </div>
        ) : (
        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col">
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-5">
          {/* Provider Preset Cards */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-ink-500 dark:text-slate-400 mb-2.5">
              一键切换模型预设（各自独立保存 Key）
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {PROVIDER_ORDER.map((providerKey) => {
                const preset = PROVIDER_PRESETS[providerKey];
                const active = draft.provider === providerKey;
                const savedHasKey = Boolean(configDraft.profiles[providerKey].apiKey.trim());
                const envAvailable =
                  (providerKey === 'gemini' && health?.has_env_gemini) ||
                  (providerKey === 'deepseek' && health?.has_env_deepseek);
                return (
                  <button
                    key={providerKey}
                    type="button"
                    onClick={() => handleProviderSelect(providerKey)}
                    className={`text-left p-3.5 rounded-xl border transition-all relative ${
                      active
                        ? 'bg-white dark:bg-slate-800 border-indigo-500 ring-2 ring-indigo-500/20 shadow-sm'
                        : 'bg-white/75 dark:bg-slate-800/50 border-paper-200 dark:border-slate-700/80 hover:border-paper-300 dark:hover:border-slate-600 hover:bg-white dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 mb-1.5">
                      <span className="text-sm font-semibold text-ink-900 dark:text-slate-100">
                        {preset.name}
                      </span>
                      {active && (
                        <CheckCircle2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                      )}
                    </div>
                    <div
                      className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full mb-2 ${
                        providerKey === 'gemini'
                          ? 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-500/30'
                          : providerKey === 'deepseek'
                            ? 'bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-500/30'
                            : 'bg-stone-100 dark:bg-slate-700 text-stone-700 dark:text-slate-300 border border-stone-200 dark:border-slate-600'
                      }`}
                    >
                      {providerKey === 'gemini' && <Sparkles className="w-3 h-3" />}
                      {preset.badge}
                    </div>
                    <p className="text-[11px] leading-relaxed text-ink-500 dark:text-slate-400">
                      {preset.tagline}
                    </p>
                    <div className="mt-2 flex items-center flex-wrap gap-1">
                      {savedHasKey && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-medium text-indigo-700 dark:text-indigo-300 bg-indigo-50/90 dark:bg-indigo-500/15 px-1.5 py-0.5 rounded">
                          已存本地 Key
                        </span>
                      )}
                      {envAvailable && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-50/90 dark:bg-emerald-500/15 px-1.5 py-0.5 rounded">
                          <Server className="w-3 h-3" />
                          .env Key
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Gemini guidance banner */}
          {draft.provider === 'gemini' && (
            <div className="rounded-xl bg-indigo-50/70 dark:bg-indigo-500/10 border border-indigo-200/80 dark:border-indigo-500/30 px-4 py-3 text-xs text-indigo-950 dark:text-indigo-200 space-y-1.5">
              <div className="flex items-start gap-2">
                <Info className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                <div className="space-y-1 leading-relaxed">
                  <p>
                    可在{' '}
                    <a
                      href="https://aistudio.google.com/apikey"
                      target="_blank"
                      rel="noreferrer"
                      className="font-semibold text-indigo-700 dark:text-indigo-300 underline underline-offset-2 inline-flex items-center gap-0.5 hover:text-indigo-900 dark:hover:text-indigo-100"
                    >
                      Google AI Studio
                      <ExternalLink className="w-3 h-3" />
                    </a>{' '}
                    免费申请 Gemini API Key（含免费调用额度），默认启用多模态原图解析，可直接理解论文架构图与公式截图。
                  </p>
                  <p className="text-indigo-800/80 dark:text-indigo-300/80">
                    温馨提示：Gemini Pro / Google One 网页版会员与 Gemini API 计费体系相互独立，网页会员额度无法直接用于 API 调用。
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Server .env key detected banner */}
          {hasMatchingEnvKey && (
            <div className="rounded-xl bg-emerald-50/80 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 px-4 py-2.5 flex items-center gap-2.5 text-xs text-emerald-900 dark:text-emerald-200">
              <Server className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>
                已检测到服务端本地环境变量 Key（
                <code className="font-mono font-semibold">
                  {draft.provider === 'gemini' ? 'GEMINI_API_KEY' : 'DEEPSEEK_API_KEY'}
                </code>
                ），下方 API Key 可留空直接使用。
              </span>
            </div>
          )}

          {/* API Key Input */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-medium text-ink-700 dark:text-slate-300">
                API Key（{currentPreset.shortName} 独立保存）
              </label>
              <span className="text-[11px] text-ink-400 dark:text-slate-400">
                {hasMatchingEnvKey ? '选填（留空使用服务端 .env Key）' : '填入后自动拉取模型与余额'}
              </span>
            </div>
            <div className="relative">
              <input
                type={showKey ? 'text' : 'password'}
                value={draft.apiKey}
                onChange={(e) =>
                  updateActiveProfile((prev) => ({ ...prev, apiKey: e.target.value }))
                }
                placeholder={
                  hasMatchingEnvKey
                    ? '已检测到服务端环境变量 Key，留空即可直接使用'
                    : draft.provider === 'gemini'
                      ? '输入 AIza... 开头的 Gemini API Key'
                      : draft.provider === 'deepseek'
                        ? '输入 sk-... 开头的 DeepSeek API Key'
                        : '输入兼容接口的 API Key（如智谱 GLM / Qwen / OpenRouter）'
                }
                className="w-full rounded-xl border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 pr-10 text-sm font-mono text-ink-900 dark:text-slate-100 placeholder:font-sans placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-ink-400 dark:text-slate-400 hover:text-ink-700 dark:hover:text-slate-200"
                aria-label={showKey ? '隐藏 Key' : '显示 Key'}
              >
                {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Account Balance Status Bar */}
          {canQueryRemote && (
            <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 px-4 py-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-ink-800 dark:text-slate-200">
                  <Wallet className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>账户余额状态</span>
                </div>
                <button
                  type="button"
                  disabled={fetchingBalance}
                  onClick={() =>
                    loadBalance(
                      {
                        provider: draft.provider,
                        apiKey: draft.apiKey,
                        baseUrl: draft.baseUrl,
                      },
                      true
                    )
                  }
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-[11px] font-medium text-ink-700 dark:text-slate-200 disabled:opacity-50 transition-colors"
                >
                  {fetchingBalance ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3 h-3" />
                  )}
                  <span>刷新余额</span>
                </button>
              </div>

              {fetchingBalance ? (
                <div className="flex items-center gap-1.5 text-xs text-ink-500 dark:text-slate-400">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 dark:text-indigo-400" />
                  <span>正在查询实时账户余额...</span>
                </div>
              ) : balanceError ? (
                <div className="text-xs text-amber-800 dark:text-amber-300 flex items-start gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <span>余额查询失败：{balanceError}</span>
                </div>
              ) : balanceData ? (
                balanceData.supported && balanceData.balances.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center flex-wrap gap-2">
                      {balanceData.balances.map((b, i) => (
                        <div
                          key={`${b.currency}-${i}`}
                          className="inline-flex items-baseline gap-2 px-3 py-1.5 rounded-lg bg-emerald-50/90 dark:bg-emerald-500/15 border border-emerald-200/80 dark:border-emerald-500/30"
                        >
                          <span className="text-[11px] text-emerald-800 dark:text-emerald-300 font-medium">
                            当前余额：
                          </span>
                          <span className="font-mono text-sm font-bold text-emerald-900 dark:text-emerald-200">
                            {formatCurrencySymbol(b.currency)}
                            {b.total_balance} {b.currency}
                          </span>
                          <span className="text-[10.5px] text-emerald-700/85 dark:text-emerald-300/80 font-mono">
                            (充值 {b.topped_up_balance} / 赠送 {b.granted_balance})
                          </span>
                        </div>
                      ))}
                    </div>
                    {balanceData.is_available === false && (
                      <p className="text-[11px] text-rose-600 dark:text-rose-400 font-medium">
                        当前账户可用余额不足，请前往服务商控制台充值后再解析。
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-ink-500 dark:text-slate-400 leading-relaxed">
                    {balanceData.message}
                  </p>
                )
              ) : (
                <p className="text-xs text-ink-400 dark:text-slate-500">
                  点击「刷新余额」查询当前 Key 余额
                </p>
              )}
            </div>
          )}

          {/* Live Model Selector & Base URL */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-ink-700 dark:text-slate-300 flex items-center gap-1.5">
                  <span>可用模型</span>
                  {remoteModels.length > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 font-mono text-[10px] leading-none">
                      已拉取 {remoteModels.length} 个
                    </span>
                  )}
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setManualModelMode((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] text-ink-500 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 transition-colors"
                    title="切换下拉选择或手动输入模型名"
                  >
                    <PenLine className="w-3 h-3" />
                    <span>{manualModelMode ? '下拉选择' : '手动输入'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={fetchingModels || !canQueryRemote}
                    onClick={() =>
                      loadModels(
                        {
                          provider: draft.provider,
                          apiKey: draft.apiKey,
                          baseUrl: draft.baseUrl,
                        },
                        true
                      )
                    }
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-paper-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-[11px] font-medium text-indigo-700 dark:text-indigo-300 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                    title="立即从服务端实时拉取该接口的可用模型列表"
                  >
                    {fetchingModels ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    <span>刷新列表</span>
                  </button>
                </div>
              </div>

              {!manualModelMode && remoteModels.length > 0 ? (
                <select
                  value={
                    remoteModels.some((m) => m.id === draft.model) ? draft.model : '__custom__'
                  }
                  onChange={(e) => {
                    if (e.target.value === '__custom__') {
                      setManualModelMode(true);
                    } else {
                      handleSelectRemoteModel(e.target.value);
                    }
                  }}
                  className="w-full rounded-xl border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2.5 text-sm text-ink-900 dark:text-slate-100 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                >
                  {remoteModels.map((m) => {
                    const tags = [
                      m.supports_vision ? '视觉' : null,
                      m.supports_thinking ? '思考' : null,
                    ]
                      .filter(Boolean)
                      .join('/');
                    const label =
                      m.display_name && m.display_name !== m.id
                        ? `${m.id} (${m.display_name})`
                        : m.id;
                    return (
                      <option key={m.id} value={m.id}>
                        {tags ? `${label} [${tags}]` : label}
                      </option>
                    );
                  })}
                  {!remoteModels.some((m) => m.id === draft.model) && draft.model && (
                    <option value="__custom__">{draft.model}（当前自定义）</option>
                  )}
                </select>
              ) : (
                <input
                  type="text"
                  value={draft.model}
                  onChange={(e) => handleModelInputChange(e.target.value)}
                  placeholder={
                    fetchingModels
                      ? '正在获取可用模型列表...'
                      : currentPreset.defaultModel || '输入模型 ID，或填入 Key 后自动获取'
                  }
                  className="w-full rounded-xl border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 text-sm font-mono text-ink-900 dark:text-slate-100 placeholder:font-sans placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              )}

              {fetchingModels && (
                <p className="text-[11px] text-indigo-600 dark:text-indigo-400 flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>正在向接口实时获取可用模型列表...</span>
                </p>
              )}
              {!fetchingModels && fetchError && (
                <div className="rounded-lg bg-amber-50/90 dark:bg-amber-500/15 border border-amber-200/80 dark:border-amber-500/30 px-2.5 py-1.5 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">
                    获取模型列表失败：{fetchError}（可检查 Key/网络或直接手动输入模型名）
                  </span>
                </div>
              )}
              {!fetchingModels && !fetchError && selectedRemoteModel?.description && (
                <p className="text-[11px] text-ink-500 dark:text-slate-400 line-clamp-2 leading-relaxed">
                  {selectedRemoteModel.description}
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-ink-700 dark:text-slate-300 mb-2">
                API Base URL
              </label>
              <input
                type="text"
                value={draft.baseUrl}
                onChange={(e) =>
                  updateActiveProfile((prev) => ({ ...prev, baseUrl: e.target.value }))
                }
                placeholder={currentPreset.defaultBaseUrl}
                className="w-full rounded-xl border border-paper-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 text-xs font-mono text-ink-800 dark:text-slate-200 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              <p className="mt-1.5 text-[11px] text-ink-400 dark:text-slate-500">
                OpenAI 兼容接口地址，预设已自动填好，通常无需修改。
              </p>
            </div>
          </div>

          {/* Reasoning Effort Presets + Manual Custom Input */}
          <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 px-4 py-3.5 space-y-2.5">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-1.5">
                <Brain className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span className="text-sm font-medium text-ink-900 dark:text-slate-100">
                  思考强度（Reasoning Effort）
                </span>
              </div>
              <span
                className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${
                  normalizedActiveEffort === ('default' as ReasoningEffort)
                    ? 'bg-paper-100 dark:bg-slate-700 text-ink-700 dark:text-slate-200 border-paper-200 dark:border-slate-600'
                    : thinkingSupport === true
                      ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
                      : thinkingSupport === false
                        ? 'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-500/30'
                        : 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-500/30'
                }`}
              >
                {normalizedActiveEffort === ('default' as ReasoningEffort)
                  ? '模型默认 · 不强制透传 reasoning_effort'
                  : thinkingSupport === true
                    ? `当前模型支持思考 · 预计透传：${formatReasoningEffortLabel(normalizedActiveEffort)}`
                    : thinkingSupport === false
                      ? `将尝试透传 ${formatReasoningEffortLabel(normalizedActiveEffort)} · 若不支持将自动降级`
                      : `预计透传：${formatReasoningEffortLabel(normalizedActiveEffort)} · 解析后展示实际生效值`}
              </span>
            </div>

            <div className="grid grid-cols-4 sm:grid-cols-7 gap-1 p-1 rounded-xl bg-paper-100 dark:bg-slate-900/80 border border-paper-200/80 dark:border-slate-700">
              {REASONING_EFFORT_PRESETS.map((opt) => {
                const active = normalizedActiveEffort === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    title={opt.description}
                    onClick={() =>
                      updateActiveProfile((prev) => ({
                        ...prev,
                        reasoningEffort: opt.value as ReasoningEffort,
                      }))
                    }
                    className={`py-1.5 px-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap ${
                      active
                        ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-300 shadow-sm border border-indigo-200/80 dark:border-indigo-500/30'
                        : 'text-ink-600 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* Manual / custom effort value input */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-0.5">
              <div className="relative flex-1 min-w-0">
                <input
                  type="text"
                  value={rawActiveEffort === ('default' as ReasoningEffort) ? '' : rawActiveEffort}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    updateActiveProfile((prev) => ({
                      ...prev,
                      reasoningEffort: (nextVal === '' ? 'default' : nextVal) as ReasoningEffort,
                    }));
                  }}
                  placeholder="手动输入精确强度值（如 xhigh / max / minimal / none），留空则不传参数"
                  className="w-full rounded-lg border border-paper-300 dark:border-slate-700 bg-paper-50/70 dark:bg-slate-900/70 px-3 py-1.5 pr-16 text-xs font-mono text-ink-900 dark:text-slate-100 placeholder:font-sans placeholder:text-ink-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
                {rawActiveEffort !== ('default' as ReasoningEffort) && rawActiveEffort !== '' && (
                  <button
                    type="button"
                    onClick={() =>
                      updateActiveProfile((prev) => ({
                        ...prev,
                        reasoningEffort: 'default' as ReasoningEffort,
                      }))
                    }
                    className="absolute right-2 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded text-[10.5px] font-sans text-ink-500 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-100 hover:bg-paper-200/70 dark:hover:bg-slate-700 transition-colors"
                    title="清空并恢复为模型默认（不传参数）"
                  >
                    设为默认
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0 text-[11px]">
                <span className="text-ink-400 dark:text-slate-500">常用扩展：</span>
                {(['max', 'none'] as const).map((token) => (
                  <button
                    key={token}
                    type="button"
                    onClick={() =>
                      updateActiveProfile((prev) => ({
                        ...prev,
                        reasoningEffort: token as ReasoningEffort,
                      }))
                    }
                    className={`px-2 py-0.5 rounded-md font-mono border transition-colors ${
                      normalizedActiveEffort === (token as ReasoningEffort)
                        ? 'bg-indigo-50 dark:bg-indigo-500/20 border-indigo-300 dark:border-indigo-500/40 text-indigo-700 dark:text-indigo-200 font-semibold'
                        : 'bg-paper-50 dark:bg-slate-800 border-paper-200 dark:border-slate-700 text-ink-600 dark:text-slate-300 hover:border-indigo-300 dark:hover:border-indigo-500/40'
                    }`}
                  >
                    {token}
                  </button>
                ))}
                {isCustomEffort && (
                  <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-[10.5px] font-medium">
                    自定义
                  </span>
                )}
              </div>
            </div>

            {isGlm53Or54 ? (
              <p className="text-[11px] text-indigo-700 dark:text-indigo-300 bg-indigo-50/70 dark:bg-indigo-500/10 border border-indigo-200/70 dark:border-indigo-500/25 rounded-lg px-2.5 py-1.5 leading-relaxed">
                GLM-5.3/5.4 官方支持 <code className="font-mono">low / high / max</code>（可直接点选或手动填入 <code className="font-mono">max</code>；选「中」将自动匹配 <code className="font-mono">low</code>）。
              </p>
            ) : isGlm ? (
              <p className="text-[11px] text-indigo-700 dark:text-indigo-300 bg-indigo-50/70 dark:bg-indigo-500/10 border border-indigo-200/70 dark:border-indigo-500/25 rounded-lg px-2.5 py-1.5 leading-relaxed">
                智谱 GLM 提示：后端已适配 GLM 原生 <code className="font-mono">thinking</code> 开关；选择「高 / max」深度思考耗时较长，追求解析速度可选「关闭」或「低」。
              </p>
            ) : null}

            <p className="text-[11px] text-ink-500 dark:text-slate-400 leading-relaxed">
              不同模型支持的档位不同（如部分模型无 <code className="font-mono">medium</code>，部分模型支持 <code className="font-mono">xhigh</code> / <code className="font-mono">max</code> / <code className="font-mono">minimal</code>）。可点选预设、手动输入精确值，或选「模型默认」不强制透传参数；若上游不支持，后端会自动降级并在结果明细中提示。
            </p>
          </div>

          {/* Vision Toggle with Model-Aware Capability Badge */}
          <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 px-4 py-3 space-y-2">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center flex-wrap gap-2">
                  <span className="text-sm font-medium text-ink-900 dark:text-slate-100">
                    多模态视觉增强（Use Vision）
                  </span>
                  {visionSupport === true ? (
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-500/30">
                      支持视觉
                    </span>
                  ) : visionSupport === false ? (
                    <span
                      className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${
                        visionLockedOff
                          ? 'bg-paper-100 dark:bg-slate-700 text-ink-600 dark:text-slate-300 border-paper-200 dark:border-slate-600'
                          : 'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-200/80 dark:border-amber-500/30'
                      }`}
                    >
                      {visionLockedOff ? '纯文本模型' : '疑似纯文本模型'}
                    </span>
                  ) : (
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-500/30">
                      自定义 / 未知
                    </span>
                  )}
                </div>
                <p className="text-xs text-ink-500 dark:text-slate-400 mt-1 leading-relaxed">
                  仅控制整篇论文解析时是否自动附带架构图与 Method 关键页截图（会额外消耗解析 Token）。在「论文追问」中手动粘贴图片或 PDF 框选截图时，只要所选模型支持视觉即可直接发送，无需开启此开关。
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={effectiveVisionChecked}
                disabled={visionLockedOff}
                onClick={() =>
                  updateActiveProfile((prev) => ({ ...prev, useVision: !prev.useVision }))
                }
                className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors ${
                  visionLockedOff
                    ? 'bg-paper-200 dark:bg-slate-700 cursor-not-allowed'
                    : effectiveVisionChecked
                      ? 'bg-indigo-600 cursor-pointer'
                      : 'bg-paper-300 dark:bg-slate-600 cursor-pointer'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                    effectiveVisionChecked ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {visionLockedOff ? (
              <p className="text-[11px] text-ink-500 dark:text-slate-400 bg-paper-50 dark:bg-slate-900/60 border border-paper-200/80 dark:border-slate-700/70 rounded-lg px-2.5 py-1.5 leading-relaxed">
                当前模型（<code className="font-mono">{draft.model || 'deepseek-chat'}</code>）为纯文本模型；切换至{' '}
                <code className="font-mono">deepseek-v4.1-flash</code> 等多模态模型即可自由开启视觉增强。
              </p>
            ) : visionSupport === null ? (
              <p className="text-[11px] text-indigo-800 dark:text-indigo-200 bg-indigo-50/70 dark:bg-indigo-500/10 border border-indigo-200/70 dark:border-indigo-500/25 rounded-lg px-2.5 py-1.5 leading-relaxed">
                自定义/未知 — 请按实际模型能力开启，若上游模型不支持图片输入，后端将自动回退纯文本模式完成解析并提示。
              </p>
            ) : visionSupport === false ? (
              <p className="text-[11px] text-amber-800 dark:text-amber-200 bg-amber-50/70 dark:bg-amber-500/10 border border-amber-200/70 dark:border-amber-500/25 rounded-lg px-2.5 py-1.5 leading-relaxed">
                根据模型名推测为纯文本模型，建议关闭；若该自定义接口实际支持多模态，仍可手动开启，不支持时将自动回退纯文本。
              </p>
            ) : null}
          </div>

          {/* Desktop Local Data Directory & Privacy Controls */}
          <div className="rounded-xl border border-paper-200 dark:border-slate-700/80 bg-white dark:bg-slate-800/75 px-4 py-3 space-y-2.5">
            {dpapiEnabled && (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200/90 dark:border-emerald-500/35 text-[11.5px] font-semibold text-emerald-800 dark:text-emerald-200">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>已启用 Windows DPAPI 本机加密存储（WebView 缓存无明文 Key）</span>
              </div>
            )}

            <div className="flex items-start justify-between flex-wrap gap-3">
              <div className="flex items-start gap-2 min-w-0 flex-1">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="text-xs text-ink-600 dark:text-slate-300 leading-relaxed">
                  <span>
                    {dpapiEnabled ? (
                      <>
                        安全说明：所有厂商的 API Key 均通过 Windows DPAPI 绑定当前系统账户加密保存于本地隔离数据区，WebView{' '}
                        <code className="font-mono">localStorage</code> 不落盘明文密钥；仅在调用模型时随请求头临时透传，绝不会写入服务端数据库。
                      </>
                    ) : (
                      <>
                        安全说明：API Key 仅保存在本机用户数据隔离区的{' '}
                        <code className="font-mono">localStorage</code> 中，仅随请求头临时透传，绝不会写入服务端数据库。
                      </>
                    )}
                  </span>
                  {desktopInfo?.is_desktop && (
                    <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded bg-paper-100 dark:bg-slate-700 text-[10px] font-mono text-ink-600 dark:text-slate-300">
                      Desktop v{desktopInfo.version}
                      {desktopInfo.portable_mode ? ' · 便携隔离模式' : ''}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center flex-wrap gap-2 pt-1 border-t border-paper-100 dark:border-slate-700/70">
              {canOpenDesktopDataDir && (
                <button
                  type="button"
                  onClick={handleOpenDataDir}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-800 hover:bg-paper-100 dark:hover:bg-slate-700 text-xs font-medium text-ink-700 dark:text-slate-200 transition-colors"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  <span>打开本地数据目录</span>
                </button>
              )}

              <button
                type="button"
                disabled={!hasAnySavedKey}
                onClick={() => setClearConfirmOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200/80 dark:border-rose-500/35 bg-rose-50/70 dark:bg-rose-500/10 hover:bg-rose-100/80 dark:hover:bg-rose-500/20 text-xs font-medium text-rose-700 dark:text-rose-300 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>清空已保存的 API Key</span>
              </button>
            </div>

            {utilityFeedback && (
              <div
                className={`text-[11px] flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 ${
                  utilityFeedback.type === 'ok'
                    ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-500/30'
                    : 'bg-rose-50 dark:bg-rose-500/15 text-rose-800 dark:text-rose-300 border border-rose-200/70 dark:border-rose-500/30'
                }`}
              >
                <span className="truncate">{utilityFeedback.text}</span>
                <button
                  type="button"
                  onClick={() => setUtilityFeedback(null)}
                  className="opacity-70 hover:opacity-100 shrink-0"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>

          </div>

          {/* Footer actions (Pinned) */}
          <div className="shrink-0 flex items-center justify-end gap-2.5 px-6 py-3.5 bg-white dark:bg-slate-900 border-t border-paper-200 dark:border-slate-800">
            <button
              type="button"
              onClick={handleRequestClose}
              className="px-4 py-2 rounded-xl text-sm font-medium text-ink-700 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-xl text-sm font-medium bg-ink-900 dark:bg-indigo-600 text-white hover:bg-ink-700 dark:hover:bg-indigo-500 transition-colors shadow-sm"
            >
              保存设置
            </button>
          </div>
        </form>
        )}

        {/* Clear All API Keys Secondary Confirmation Dialog */}
        {clearConfirmOpen && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-ink-900/35 dark:bg-black/60 backdrop-blur-[2px] p-4">
            <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 shadow-2xl p-5 space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 flex items-center justify-center text-rose-600 dark:text-rose-400 shrink-0">
                  <Trash2 className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-ink-900 dark:text-slate-100">
                    确认清空所有已保存的 API Key？
                  </h3>
                  <p className="text-xs text-ink-500 dark:text-slate-400 mt-1 leading-relaxed">
                    将立即清除 Gemini、DeepSeek 及自定义接口在本地保存的全部 API Key（模型名与主题偏好不受影响）。此操作不可撤销。
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setClearConfirmOpen(false)}
                  className="px-3 py-1.5 rounded-xl text-xs font-medium text-ink-600 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleConfirmClearAllKeys}
                  className="px-4 py-1.5 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white shadow-sm transition-colors"
                >
                  确认清空 Key
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Centered Unsaved Changes Confirmation Dialog */}
        {unsavedPromptOpen && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-ink-900/35 dark:bg-black/60 backdrop-blur-[2px] p-4">
            <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-700 shadow-2xl p-5 space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200/80 dark:border-indigo-500/30 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
                  <AlertCircle className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-ink-900 dark:text-slate-100">
                    是否保存模型设置？
                  </h3>
                  <p className="text-xs text-ink-500 dark:text-slate-400 mt-1 leading-relaxed">
                    检测到当前配置已做调整但尚未保存，直接关闭将丢失本次修改。
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setUnsavedPromptOpen(false)}
                  className="px-3 py-1.5 rounded-xl text-xs font-medium text-ink-600 dark:text-slate-300 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
                >
                  继续编辑
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setUnsavedPromptOpen(false);
                    onClose();
                  }}
                  className="px-3 py-1.5 rounded-xl text-xs font-medium border border-paper-300 dark:border-slate-700 text-ink-700 dark:text-slate-200 hover:bg-rose-50 dark:hover:bg-rose-500/15 hover:text-rose-700 dark:hover:text-rose-300 hover:border-rose-200 dark:hover:border-rose-500/30 transition-colors"
                >
                  不保存
                </button>
                <button
                  type="button"
                  onClick={saveAndClose}
                  className="px-4 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm transition-colors"
                >
                  保存并关闭
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
