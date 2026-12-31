import type {
  DomainPreset,
  GraphDensity,
  GraphDisplaySettings,
  GraphLayoutStrategy,
  LlmProvider,
  LlmSettings,
  ReasoningEffort,
  RemoteModelItem,
} from '../types';
import { isValidDomainPreset } from './domainProfiles';

const LEGACY_STORAGE_KEY = 'paperlens_llm_settings_v1';
const LEGACY_PROFILES_STORAGE_KEY = 'paperlens_llm_profiles_v2';
const PROFILES_STORAGE_KEY = 'paperprism_llm_profiles_v2';
const DOMAIN_PRESET_STORAGE_KEY = 'paperprism_domain_preset_v1';
const LEGACY_DOMAIN_PRESET_STORAGE_KEY = 'paperlens_domain_preset_v1';
const GRAPH_SETTINGS_STORAGE_KEY = 'paperprism_graph_settings_v1';
const LEGACY_GRAPH_SETTINGS_STORAGE_KEY = 'paperlens_graph_settings_v1';
const SHOW_PDF_NOTE_ICONS_STORAGE_KEY = 'paperprism_show_pdf_note_icons_v1';
const LEGACY_SHOW_PDF_NOTE_ICONS_STORAGE_KEY = 'paperlens_show_pdf_note_icons_v1';
const PDF_NIGHT_MODE_STORAGE_KEY = 'paperprism_pdf_night_mode_v1';
const ANALYSIS_TEXT_SIZE_STORAGE_KEY = 'paperprism_analysis_text_size_v1';

export type AnalysisTextSize = 'compact' | 'standard' | 'comfortable';

export interface AnalysisTextSizeOption {
  value: AnalysisTextSize;
  label: string;
  spec: string;
  description: string;
  fontSizePx: string;
  fontSizeSmPx: string;
  fontSizeLgPx: string;
  lineHeight: string;
  lineHeightTight: string;
  gapPx: string;
  blockMyPx: string;
  listGapPx: string;
  spacerPx: string;
  cardPadXPx: string;
  cardPadYPx: string;
  bubbleGapPx: string;
}

export const ANALYSIS_TEXT_SIZE_OPTIONS: AnalysisTextSizeOption[] = [
  {
    value: 'compact',
    label: '紧凑',
    spec: '12px · 1.42',
    description: '12px 正文 · 行距 1.42 · 紧凑间距（单屏信息密度最高）',
    fontSizePx: '12px',
    fontSizeSmPx: '11.2px',
    fontSizeLgPx: '13.5px',
    lineHeight: '1.42',
    lineHeightTight: '1.35',
    gapPx: '5px',
    blockMyPx: '6px',
    listGapPx: '2px',
    spacerPx: '2px',
    cardPadXPx: '14px',
    cardPadYPx: '10px',
    bubbleGapPx: '10px',
  },
  {
    value: 'standard',
    label: '标准',
    spec: '14px · 1.78',
    description: '14px 正文 · 行距 1.78 · 均衡阅读间距',
    fontSizePx: '14px',
    fontSizeSmPx: '13px',
    fontSizeLgPx: '15.5px',
    lineHeight: '1.78',
    lineHeightTight: '1.68',
    gapPx: '10px',
    blockMyPx: '14px',
    listGapPx: '6px',
    spacerPx: '6px',
    cardPadXPx: '20px',
    cardPadYPx: '16px',
    bubbleGapPx: '20px',
  },
  {
    value: 'comfortable',
    label: '舒适',
    spec: '16px · 1.96',
    description: '16px 正文 · 行距 1.96 · 宽松舒展排版（护眼精读）',
    fontSizePx: '16px',
    fontSizeSmPx: '14.5px',
    fontSizeLgPx: '18px',
    lineHeight: '1.96',
    lineHeightTight: '1.84',
    gapPx: '14px',
    blockMyPx: '18px',
    listGapPx: '9px',
    spacerPx: '10px',
    cardPadXPx: '24px',
    cardPadYPx: '20px',
    bubbleGapPx: '26px',
  },
];

function isValidAnalysisTextSize(v: unknown): v is AnalysisTextSize {
  return v === 'compact' || v === 'standard' || v === 'comfortable';
}

export function loadPdfNightMode(): boolean {
  try {
    const raw = window.localStorage.getItem(PDF_NIGHT_MODE_STORAGE_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export function savePdfNightMode(enabled: boolean): void {
  try {
    window.localStorage.setItem(PDF_NIGHT_MODE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}

export function loadAnalysisTextSize(): AnalysisTextSize {
  try {
    const raw = window.localStorage.getItem(ANALYSIS_TEXT_SIZE_STORAGE_KEY);
    if (isValidAnalysisTextSize(raw)) return raw;
  } catch {
    // Ignore storage errors
  }
  return 'standard';
}

export function saveAnalysisTextSize(size: AnalysisTextSize): void {
  try {
    window.localStorage.setItem(ANALYSIS_TEXT_SIZE_STORAGE_KEY, size);
  } catch {
    // Ignore storage errors
  }
}

export function applyAnalysisTextSizeToDom(size: AnalysisTextSize): void {
  if (typeof document === 'undefined') return;
  const opt =
    ANALYSIS_TEXT_SIZE_OPTIONS.find((item) => item.value === size) ??
    ANALYSIS_TEXT_SIZE_OPTIONS[1];
  const root = document.documentElement;
  root.dataset.analysisTextSize = opt.value;
  root.style.setProperty('--pp-analysis-fs', opt.fontSizePx);
  root.style.setProperty('--pp-analysis-fs-sm', opt.fontSizeSmPx);
  root.style.setProperty('--pp-analysis-fs-lg', opt.fontSizeLgPx);
  root.style.setProperty('--pp-analysis-lh', opt.lineHeight);
  root.style.setProperty('--pp-analysis-lh-tight', opt.lineHeightTight);
  root.style.setProperty('--pp-analysis-gap', opt.gapPx);
  root.style.setProperty('--pp-analysis-block-my', opt.blockMyPx);
  root.style.setProperty('--pp-analysis-list-gap', opt.listGapPx);
  root.style.setProperty('--pp-analysis-spacer', opt.spacerPx);
  root.style.setProperty('--pp-analysis-card-px', opt.cardPadXPx);
  root.style.setProperty('--pp-analysis-card-py', opt.cardPadYPx);
  root.style.setProperty('--pp-analysis-bubble-gap', opt.bubbleGapPx);
}

export function readMigratedStorageItem(newKey: string, legacyKey: string): string | null {
  try {
    const current = window.localStorage.getItem(newKey);
    if (current !== null) return current;
    const legacy = window.localStorage.getItem(legacyKey);
    if (legacy !== null) {
      try {
        window.localStorage.setItem(newKey, legacy);
      } catch {
        // Ignore storage write errors
      }
      return legacy;
    }
  } catch {
    // Ignore storage access errors
  }
  return null;
}

export function loadShowPdfNoteIcons(): boolean {
  try {
    const raw = readMigratedStorageItem(
      SHOW_PDF_NOTE_ICONS_STORAGE_KEY,
      LEGACY_SHOW_PDF_NOTE_ICONS_STORAGE_KEY
    );
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // Ignore storage errors
  }
  return true;
}

export function saveShowPdfNoteIcons(show: boolean): void {
  try {
    window.localStorage.setItem(SHOW_PDF_NOTE_ICONS_STORAGE_KEY, show ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}

export const DEFAULT_GRAPH_SETTINGS: GraphDisplaySettings = {
  layoutStrategy: 'auto',
  autoWrap: true,
  density: 'auto',
  minReadableZoom: true,
  showStageNav: true,
  focusExpandMode: false,
  doubleClickDrilldown: false,
};

function isValidGraphLayoutStrategy(v: unknown): v is GraphLayoutStrategy {
  return v === 'auto' || v === 'orthogonal' || v === 'classic';
}

function isValidGraphDensity(v: unknown): v is GraphDensity {
  return v === 'auto' || v === 'compact' || v === 'comfortable';
}

export function loadGraphSettings(): GraphDisplaySettings {
  try {
    const raw = readMigratedStorageItem(
      GRAPH_SETTINGS_STORAGE_KEY,
      LEGACY_GRAPH_SETTINGS_STORAGE_KEY
    );
    if (!raw) return { ...DEFAULT_GRAPH_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<GraphDisplaySettings>;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_GRAPH_SETTINGS };
    return {
      layoutStrategy: isValidGraphLayoutStrategy(parsed.layoutStrategy)
        ? parsed.layoutStrategy
        : DEFAULT_GRAPH_SETTINGS.layoutStrategy,
      autoWrap:
        typeof parsed.autoWrap === 'boolean' ? parsed.autoWrap : DEFAULT_GRAPH_SETTINGS.autoWrap,
      density: isValidGraphDensity(parsed.density)
        ? parsed.density
        : DEFAULT_GRAPH_SETTINGS.density,
      minReadableZoom:
        typeof parsed.minReadableZoom === 'boolean'
          ? parsed.minReadableZoom
          : DEFAULT_GRAPH_SETTINGS.minReadableZoom,
      showStageNav:
        typeof parsed.showStageNav === 'boolean'
          ? parsed.showStageNav
          : DEFAULT_GRAPH_SETTINGS.showStageNav,
      focusExpandMode:
        typeof parsed.focusExpandMode === 'boolean'
          ? parsed.focusExpandMode
          : DEFAULT_GRAPH_SETTINGS.focusExpandMode,
      doubleClickDrilldown:
        typeof parsed.doubleClickDrilldown === 'boolean'
          ? parsed.doubleClickDrilldown
          : DEFAULT_GRAPH_SETTINGS.doubleClickDrilldown,
    };
  } catch {
    return { ...DEFAULT_GRAPH_SETTINGS };
  }
}

export function saveGraphSettings(next: GraphDisplaySettings): void {
  try {
    window.localStorage.setItem(GRAPH_SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

export interface ProviderPreset {
  provider: LlmProvider;
  name: string;
  shortName: string;
  badge: string;
  tagline: string;
  defaultBaseUrl: string;
  defaultModel: string;
  defaultUseVision: boolean;
  visionSupported: boolean;
}

export interface ProviderProfile {
  apiKey: string;
  baseUrl: string;
  model: string;
  useVision: boolean;
  reasoningEffort: ReasoningEffort;
}

export interface StoredLlmConfig {
  activeProvider: LlmProvider;
  profiles: Record<LlmProvider, ProviderProfile>;
}

export const PROVIDER_PRESETS: Record<LlmProvider, ProviderPreset> = {
  gemini: {
    provider: 'gemini',
    name: 'Gemini API',
    shortName: 'Gemini',
    badge: '推荐 · 多模态原图解析',
    tagline: '直读架构图与 Method 页截图，公式与张量流向理解更准',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    defaultModel: 'gemini-2.5-flash',
    defaultUseVision: true,
    visionSupported: true,
  },
  deepseek: {
    provider: 'deepseek',
    name: 'DeepSeek API',
    shortName: 'DeepSeek',
    badge: '高性价比 · 支持 V4 多模态',
    tagline: '长文与数学公式推导极强，V4.1 Flash 等多模态模型支持视觉增强',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    defaultUseVision: false,
    visionSupported: true,
  },
  openai_compatible: {
    provider: 'openai_compatible',
    name: '自定义 OpenAI 兼容接口',
    shortName: '自定义',
    badge: 'BYOK · 自由接入',
    tagline: '兼容智谱 GLM / Qwen / OpenRouter / SiliconFlow / Ollama 等',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: '',
    defaultUseVision: false,
    visionSupported: true,
  },
};

export type VisionSupportState = true | false | null;

/**
 * Infer whether a model supports multimodal vision (image_url) input:
 * - `true`: known vision-capable model (e.g. Gemini, DeepSeek V4.1 Flash / V4* / VL, GPT-4o/4.1/5, Claude 3/4, Qwen-VL, GLM-V)
 * - `false`: known text-only model (e.g. deepseek-chat, deepseek-reasoner, deepseek-v3/r1, embeddings)
 * - `null`: unknown / custom model (user may toggle freely; backend auto-falls back to text-only if rejected)
 */
export function inferModelSupportsVision(
  provider: LlmProvider,
  model: string,
  remoteModel?: RemoteModelItem | null
): VisionSupportState {
  if (remoteModel?.supports_vision === true) {
    return true;
  }

  const low = (model || '').trim().toLowerCase();
  if (!low) {
    return provider === 'gemini' ? true : null;
  }

  if (
    low.includes('embedding') ||
    low.includes('aqa') ||
    low.includes('whisper') ||
    low.includes('tts') ||
    low.includes('rerank') ||
    low.includes('bge-') ||
    low.includes('moderation')
  ) {
    return false;
  }

  if (provider === 'deepseek' || low.includes('deepseek') || low.includes('janus')) {
    if (
      /deepseek[-_/ ]?(v?4(\.\d+)?|flash|vl\d*|vision|omni)/.test(low) ||
      low.includes('janus') ||
      (low.includes('deepseek') &&
        (low.includes('v4') ||
          low.includes('vl') ||
          low.includes('vision') ||
          low.includes('omni') ||
          low.includes('multimodal')))
    ) {
      return true;
    }
    if (/deepseek[-_/ ]?(chat|reasoner|r1|v3|v2|coder|math|llm)/.test(low)) {
      return false;
    }
    return null;
  }

  if (provider === 'gemini' || low.includes('gemini')) {
    return true;
  }

  if (
    low.includes('gpt-3.5') ||
    low.includes('o1-mini') ||
    low.includes('o1-preview') ||
    low.includes('o3-mini') ||
    low.includes('codestral') ||
    low.includes('qwen-coder') ||
    low.includes('qwen2.5-coder') ||
    low.includes('qwen3-coder') ||
    low.includes('qwq') ||
    low.includes('text-davinci')
  ) {
    return false;
  }

  const visionTokens = [
    'vision',
    'multimodal',
    'gpt-4o',
    'gpt-4.1',
    'gpt-4.5',
    'gpt-4-turbo',
    'gpt-5',
    'chatgpt-4o',
    'claude-3',
    'claude-4',
    'claude-sonnet-4',
    'claude-opus-4',
    'claude-haiku-4',
    'glm-4v',
    'glm-4.1v',
    'glm-4.5v',
    'glm-4.6v',
    'glm-4.7v',
    'glm-5v',
    'qwen-vl',
    'qwen2-vl',
    'qwen2.5-vl',
    'qwen3-vl',
    'kimi-vl',
    'kimi-k2.5',
    '-vl',
    '_vl',
    'qvq',
    'omni',
    'pixtral',
    'llava',
    'internvl',
    'minicpm-v',
    'llama-3.2-vision',
    'llama-4',
    'gemma-3',
    'mistral-small-3.1',
    'step-1v',
    'yi-vision',
    'doubao-vision',
    'doubao-1.5-vision',
    'o4',
  ];
  if (visionTokens.some((tok) => low.includes(tok)) || /(^|[/-])(o1|o3)([-.\b]|$)/.test(low)) {
    return true;
  }

  return null;
}

/**
 * Resolve whether Vision Enhancement is effectively enabled for the active settings.
 * Only known text-only official DeepSeek models (e.g. deepseek-chat / deepseek-reasoner) are forced off;
 * DeepSeek multimodal models (e.g. deepseek-v4.1-flash) and all custom API models respect the user's toggle.
 */
export function isEffectiveVisionEnabled(
  settings: Pick<LlmSettings, 'provider' | 'model' | 'useVision'>,
  remoteModel?: RemoteModelItem | null
): boolean {
  if (!settings.useVision) return false;
  if (settings.provider === 'deepseek') {
    return inferModelSupportsVision(settings.provider, settings.model, remoteModel) !== false;
  }
  return true;
}

export interface ReasoningEffortPresetOption {
  value: string;
  label: string;
  shortLabel: string;
  description: string;
}

export const REASONING_EFFORT_PRESETS: ReasoningEffortPresetOption[] = [
  { value: 'default', label: '模型默认', shortLabel: '默认', description: '不传参数，遵循模型原生默认行为' },
  { value: 'off', label: '关闭', shortLabel: '关闭', description: '关闭思考（off / disabled）' },
  { value: 'minimal', label: '极低', shortLabel: '极低', description: 'minimal 档位' },
  { value: 'low', label: '低', shortLabel: '低', description: 'low 档位' },
  { value: 'medium', label: '中', shortLabel: '中', description: 'medium 档位' },
  { value: 'high', label: '高', shortLabel: '高', description: 'high 档位' },
  { value: 'xhigh', label: '极高', shortLabel: '极高', description: 'xhigh 档位' },
];

export const REASONING_EFFORT_OPTIONS = REASONING_EFFORT_PRESETS;

const CANONICAL_REASONING_EFFORTS = new Set([
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

export function normalizeReasoningEffort(raw: unknown): ReasoningEffort {
  if (typeof raw !== 'string') return 'medium';
  const cleaned = raw.replace(/[\r\n\t]+/g, '').trim().slice(0, 64);
  if (!cleaned) return 'default' as ReasoningEffort;
  const lower = cleaned.toLowerCase();
  if (lower === 'default' || lower === 'auto' || lower === 'model_default' || lower === 'unset') {
    return 'default' as ReasoningEffort;
  }
  if (CANONICAL_REASONING_EFFORTS.has(lower)) {
    return lower as ReasoningEffort;
  }
  return cleaned as ReasoningEffort;
}

export function isPresetReasoningEffort(effort: string): boolean {
  return REASONING_EFFORT_PRESETS.some((opt) => opt.value === effort);
}

export function formatReasoningEffortLabel(val?: string | null): string {
  if (val == null) return '模型默认 (不传)';
  const norm = val.trim();
  if (!norm) return '模型默认 (不传)';
  switch (norm.toLowerCase()) {
    case 'default':
    case 'auto':
    case 'model_default':
      return '模型默认 (不传)';
    case 'off':
      return '关闭 (off)';
    case 'none':
      return '无思考 (none)';
    case 'minimal':
      return '极低 (minimal)';
    case 'low':
      return '低 (low)';
    case 'medium':
      return '中 (medium)';
    case 'high':
      return '高 (high)';
    case 'xhigh':
      return '极高 (xhigh)';
    case 'max':
      return '最大 (max)';
    case 'fallback_default':
      return '已降级为模型默认';
    default:
      return `自定义 (${norm})`;
  }
}

function isValidProvider(v: unknown): v is LlmProvider {
  return v === 'gemini' || v === 'deepseek' || v === 'openai_compatible';
}

export function createDefaultProfile(provider: LlmProvider): ProviderProfile {
  const preset = PROVIDER_PRESETS[provider];
  return {
    apiKey: '',
    baseUrl: preset.defaultBaseUrl,
    model: preset.defaultModel,
    useVision: preset.defaultUseVision,
    reasoningEffort: 'medium',
  };
}

export function createDefaultStoredConfig(): StoredLlmConfig {
  return {
    activeProvider: 'gemini',
    profiles: {
      gemini: createDefaultProfile('gemini'),
      deepseek: createDefaultProfile('deepseek'),
      openai_compatible: createDefaultProfile('openai_compatible'),
    },
  };
}

function sanitizeProfile(provider: LlmProvider, raw: Partial<ProviderProfile> | undefined): ProviderProfile {
  const preset = PROVIDER_PRESETS[provider];
  if (!raw || typeof raw !== 'object') {
    return createDefaultProfile(provider);
  }
  const model = typeof raw.model === 'string' ? raw.model : preset.defaultModel;
  const visionCap = inferModelSupportsVision(provider, model);
  const rawVision =
    typeof raw.useVision === 'boolean'
      ? raw.useVision
      : visionCap !== null
        ? visionCap
        : preset.defaultUseVision;
  return {
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
    baseUrl:
      typeof raw.baseUrl === 'string' && raw.baseUrl.trim()
        ? raw.baseUrl
        : preset.defaultBaseUrl,
    model,
    useVision: provider === 'deepseek' && visionCap === false ? false : rawVision,
    reasoningEffort: normalizeReasoningEffort(raw.reasoningEffort),
  };
}

type SecretKeyMap = Record<LlmProvider, string>;

const EMPTY_SECRET_KEYS: SecretKeyMap = {
  gemini: '',
  deepseek: '',
  openai_compatible: '',
};

let secureKeysCache: SecretKeyMap = { ...EMPTY_SECRET_KEYS };
let secureKeysHydrated = false;
let dpapiVerifiedActive = false;

export function hasDesktopSecureStorage(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.pywebview?.api?.secure_load_secrets === 'function' &&
    typeof window.pywebview?.api?.secure_save_secrets === 'function'
  );
}

export function isDpapiProtected(): boolean {
  return dpapiVerifiedActive || hasDesktopSecureStorage();
}

function stripSensitiveKeys(config: StoredLlmConfig): StoredLlmConfig {
  return {
    activeProvider: config.activeProvider,
    profiles: {
      gemini: { ...config.profiles.gemini, apiKey: '' },
      deepseek: { ...config.profiles.deepseek, apiKey: '' },
      openai_compatible: { ...config.profiles.openai_compatible, apiKey: '' },
    },
  };
}

function extractSecretKeys(config: StoredLlmConfig): SecretKeyMap {
  return {
    gemini: config.profiles.gemini.apiKey || '',
    deepseek: config.profiles.deepseek.apiKey || '',
    openai_compatible: config.profiles.openai_compatible.apiKey || '',
  };
}

function parseSecretsJson(rawJson: string): Partial<SecretKeyMap> {
  if (!rawJson || !rawJson.trim()) return {};
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Partial<SecretKeyMap> = {};
    const nestedProfiles =
      parsed.profiles && typeof parsed.profiles === 'object'
        ? (parsed.profiles as Record<string, Record<string, unknown>>)
        : null;
    for (const p of ['gemini', 'deepseek', 'openai_compatible'] as const) {
      if (typeof parsed[p] === 'string') {
        out[p] = parsed[p] as string;
      } else if (nestedProfiles && typeof nestedProfiles[p]?.apiKey === 'string') {
        out[p] = nestedProfiles[p].apiKey as string;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function readLocalStorageRawConfig(): {
  config: StoredLlmConfig;
  hadLegacyV1: boolean;
  hadPlaintextKeys: boolean;
} {
  let hadLegacyV1 = false;
  let hadPlaintextKeys = false;
  try {
    let rawV2 = window.localStorage.getItem(PROFILES_STORAGE_KEY);
    let fromLegacyV2 = false;
    if (!rawV2) {
      const legacyV2 = window.localStorage.getItem(LEGACY_PROFILES_STORAGE_KEY);
      if (legacyV2) {
        rawV2 = legacyV2;
        fromLegacyV2 = true;
      }
    }
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Partial<StoredLlmConfig>;
      const activeProvider: LlmProvider = isValidProvider(parsed.activeProvider)
        ? parsed.activeProvider
        : 'gemini';
      const config: StoredLlmConfig = {
        activeProvider,
        profiles: {
          gemini: sanitizeProfile('gemini', parsed.profiles?.gemini),
          deepseek: sanitizeProfile('deepseek', parsed.profiles?.deepseek),
          openai_compatible: sanitizeProfile(
            'openai_compatible',
            parsed.profiles?.openai_compatible
          ),
        },
      };
      hadPlaintextKeys = Boolean(
        config.profiles.gemini.apiKey.trim() ||
          config.profiles.deepseek.apiKey.trim() ||
          config.profiles.openai_compatible.apiKey.trim()
      );
      if (fromLegacyV2 && !hasDesktopSecureStorage()) {
        try {
          window.localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(config));
        } catch {
          // Ignore storage quota errors
        }
      }
      if (window.localStorage.getItem(LEGACY_STORAGE_KEY) || fromLegacyV2) {
        hadLegacyV1 = true;
      }
      return { config, hadLegacyV1, hadPlaintextKeys };
    }

    // Seamless migration from v1 single-object settings
    const rawV1 = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (rawV1) {
      hadLegacyV1 = true;
      const parsed = JSON.parse(rawV1) as Partial<LlmSettings>;
      const provider: LlmProvider = isValidProvider(parsed.provider) ? parsed.provider : 'gemini';
      const migrated = createDefaultStoredConfig();
      migrated.activeProvider = provider;
      migrated.profiles[provider] = sanitizeProfile(provider, {
        apiKey: parsed.apiKey,
        baseUrl: parsed.baseUrl,
        model: parsed.model,
        useVision: parsed.useVision,
        reasoningEffort: parsed.reasoningEffort,
      });
      hadPlaintextKeys = Boolean(migrated.profiles[provider].apiKey.trim());
      if (!hasDesktopSecureStorage()) {
        try {
          window.localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(migrated));
        } catch {
          // Ignore storage quota errors
        }
      }
      return { config: migrated, hadLegacyV1, hadPlaintextKeys };
    }
  } catch {
    // Ignore parse/storage errors
  }
  return { config: createDefaultStoredConfig(), hadLegacyV1, hadPlaintextKeys };
}

function persistSecretsToDesktopDpapi(keys: SecretKeyMap): void {
  const api = typeof window !== 'undefined' ? window.pywebview?.api : undefined;
  if (!api?.secure_save_secrets) return;
  const hasAny = Boolean(
    keys.gemini.trim() || keys.deepseek.trim() || keys.openai_compatible.trim()
  );
  if (!hasAny && api.secure_clear_secrets) {
    void api.secure_clear_secrets().catch(() => {
      // Ignore cleanup errors
    });
    return;
  }
  void api
    .secure_save_secrets(JSON.stringify(keys))
    .then((res) => {
      if (res?.ok && res.dpapi) {
        dpapiVerifiedActive = true;
      }
    })
    .catch(() => {
      // Keep in-memory cache; never fall back to plaintext localStorage on desktop
    });
}

export interface SecureHydrationResult {
  settings: LlmSettings;
  dpapiActive: boolean;
  migrated: boolean;
}

/**
 * Hydrate API keys from Windows DPAPI encrypted storage on desktop startup.
 * Automatically migrates any legacy plaintext keys found in localStorage into DPAPI
 * and wipes plaintext keys from localStorage immediately.
 */
export async function hydrateSettingsFromSecureStorage(): Promise<SecureHydrationResult> {
  const api = typeof window !== 'undefined' ? window.pywebview?.api : undefined;
  if (!api?.secure_load_secrets || !api?.secure_save_secrets) {
    return {
      settings: loadLlmSettings(),
      dpapiActive: false,
      migrated: false,
    };
  }

  const { config: rawLocal, hadLegacyV1, hadPlaintextKeys } = readLocalStorageRawConfig();
  const localKeys = extractSecretKeys(rawLocal);

  let dpapiKeys: Partial<SecretKeyMap> = {};
  let loadOk = false;
  let loadDpapi = false;

  try {
    const loaded = await api.secure_load_secrets();
    loadOk = Boolean(loaded?.ok);
    loadDpapi = Boolean(loaded?.dpapi);
    if (loaded?.ok && loaded.exists && loaded.secrets_json) {
      dpapiKeys = parseSecretsJson(loaded.secrets_json);
    }
  } catch {
    loadOk = false;
  }

  const mergedKeys: SecretKeyMap = {
    gemini: (dpapiKeys.gemini ?? '').trim() || localKeys.gemini.trim(),
    deepseek: (dpapiKeys.deepseek ?? '').trim() || localKeys.deepseek.trim(),
    openai_compatible:
      (dpapiKeys.openai_compatible ?? '').trim() || localKeys.openai_compatible.trim(),
  };

  secureKeysCache = { ...mergedKeys };
  secureKeysHydrated = true;
  if (loadOk && loadDpapi) {
    dpapiVerifiedActive = true;
  }

  let migrated = false;
  if (hadPlaintextKeys) {
    try {
      const saveRes = await api.secure_save_secrets(JSON.stringify(mergedKeys));
      if (saveRes?.ok) {
        if (saveRes.dpapi) {
          dpapiVerifiedActive = true;
        }
        migrated = true;
        try {
          window.localStorage.setItem(
            PROFILES_STORAGE_KEY,
            JSON.stringify(stripSensitiveKeys(rawLocal))
          );
          window.localStorage.removeItem(LEGACY_STORAGE_KEY);
          window.localStorage.removeItem(LEGACY_PROFILES_STORAGE_KEY);
        } catch {
          // Ignore localStorage write errors
        }
      }
    } catch {
      // Keep keys in memory if migration save fails
    }
  } else if (loadOk && hadLegacyV1) {
    try {
      window.localStorage.setItem(
        PROFILES_STORAGE_KEY,
        JSON.stringify(stripSensitiveKeys(rawLocal))
      );
      window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      // Ignore localStorage cleanup errors
    }
  }

  const finalConfig: StoredLlmConfig = {
    activeProvider: rawLocal.activeProvider,
    profiles: {
      gemini: { ...rawLocal.profiles.gemini, apiKey: mergedKeys.gemini },
      deepseek: { ...rawLocal.profiles.deepseek, apiKey: mergedKeys.deepseek },
      openai_compatible: {
        ...rawLocal.profiles.openai_compatible,
        apiKey: mergedKeys.openai_compatible,
      },
    },
  };

  return {
    settings: profileToLlmSettings(
      finalConfig.activeProvider,
      finalConfig.profiles[finalConfig.activeProvider]
    ),
    dpapiActive: dpapiVerifiedActive || (loadOk && loadDpapi),
    migrated,
  };
}

export function loadAllProviderProfiles(): StoredLlmConfig {
  const { config } = readLocalStorageRawConfig();
  if (secureKeysHydrated || hasDesktopSecureStorage()) {
    return {
      activeProvider: config.activeProvider,
      profiles: {
        gemini: {
          ...config.profiles.gemini,
          apiKey: secureKeysHydrated
            ? secureKeysCache.gemini
            : secureKeysCache.gemini || config.profiles.gemini.apiKey,
        },
        deepseek: {
          ...config.profiles.deepseek,
          apiKey: secureKeysHydrated
            ? secureKeysCache.deepseek
            : secureKeysCache.deepseek || config.profiles.deepseek.apiKey,
        },
        openai_compatible: {
          ...config.profiles.openai_compatible,
          apiKey: secureKeysHydrated
            ? secureKeysCache.openai_compatible
            : secureKeysCache.openai_compatible || config.profiles.openai_compatible.apiKey,
        },
      },
    };
  }
  return config;
}

export function saveAllProviderProfiles(config: StoredLlmConfig): void {
  const keys = extractSecretKeys(config);
  secureKeysCache = { ...keys };

  if (hasDesktopSecureStorage()) {
    secureKeysHydrated = true;
    try {
      // Desktop mode: NEVER store plaintext apiKey in WebView localStorage
      window.localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(stripSensitiveKeys(config)));
      window.localStorage.removeItem(LEGACY_STORAGE_KEY);
      window.localStorage.removeItem(LEGACY_PROFILES_STORAGE_KEY);
    } catch {
      // Ignore storage quota errors
    }
    persistSecretsToDesktopDpapi(keys);
    return;
  }

  try {
    window.localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors
  }
}

export function profileToLlmSettings(
  provider: LlmProvider,
  profile: ProviderProfile
): LlmSettings {
  return {
    provider,
    apiKey: profile.apiKey,
    baseUrl: profile.baseUrl,
    model: profile.model,
    useVision: isEffectiveVisionEnabled({
      provider,
      model: profile.model,
      useVision: profile.useVision,
    }),
    reasoningEffort: normalizeReasoningEffort(profile.reasoningEffort),
    showPdfNoteIcons: loadShowPdfNoteIcons(),
  };
}

export function loadLlmSettings(): LlmSettings {
  const all = loadAllProviderProfiles();
  return profileToLlmSettings(all.activeProvider, all.profiles[all.activeProvider]);
}

export function saveLlmSettings(settings: LlmSettings): void {
  if (typeof settings.showPdfNoteIcons === 'boolean') {
    saveShowPdfNoteIcons(settings.showPdfNoteIcons);
  }
  const all = loadAllProviderProfiles();
  all.activeProvider = settings.provider;
  all.profiles[settings.provider] = sanitizeProfile(settings.provider, {
    apiKey: settings.apiKey,
    baseUrl: settings.baseUrl,
    model: settings.model,
    useVision: settings.useVision,
    reasoningEffort: settings.reasoningEffort,
  });
  saveAllProviderProfiles(all);
}

export function clearAllApiKeys(): StoredLlmConfig {
  const all = loadAllProviderProfiles();
  secureKeysCache = { ...EMPTY_SECRET_KEYS };
  const cleared: StoredLlmConfig = stripSensitiveKeys(all);
  try {
    window.localStorage.setItem(PROFILES_STORAGE_KEY, JSON.stringify(cleared));
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_PROFILES_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
  const api = typeof window !== 'undefined' ? window.pywebview?.api : undefined;
  if (api?.secure_clear_secrets) {
    void api.secure_clear_secrets().catch(() => {
      // Ignore cleanup errors
    });
  } else if (api?.secure_save_secrets) {
    void api.secure_save_secrets(JSON.stringify(EMPTY_SECRET_KEYS)).catch(() => {
      // Ignore cleanup errors
    });
  }
  return cleared;
}

export function loadDefaultDomainPreset(): DomainPreset {
  try {
    const raw = readMigratedStorageItem(
      DOMAIN_PRESET_STORAGE_KEY,
      LEGACY_DOMAIN_PRESET_STORAGE_KEY
    );
    if (isValidDomainPreset(raw)) return raw;
  } catch {
    // Ignore storage errors
  }
  return 'auto';
}

export function saveDefaultDomainPreset(preset: DomainPreset): void {
  try {
    window.localStorage.setItem(DOMAIN_PRESET_STORAGE_KEY, preset);
  } catch {
    // Ignore storage errors
  }
}

export function buildLlmHeaders(settings: LlmSettings): Record<string, string> {
  const effort = normalizeReasoningEffort(settings.reasoningEffort);
  const headers: Record<string, string> = {
    'X-LLM-Provider': settings.provider,
    'X-LLM-Api-Key': settings.apiKey.trim(),
    'X-LLM-Base-Url': settings.baseUrl.trim(),
    'X-LLM-Model': settings.model.trim(),
    'X-LLM-Use-Vision': isEffectiveVisionEnabled(settings) ? 'true' : 'false',
  };
  if (effort && effort !== ('default' as ReasoningEffort)) {
    headers['X-LLM-Reasoning-Effort'] = effort;
  }
  return headers;
}

/**
 * Concise, prominent model button label for TopBar and HomePage top-right button.
 * Custom OpenAI-compatible interfaces directly highlight the model name (e.g. "自定义 · glm-4.7").
 */
export function formatProviderModelLabel(settings: LlmSettings): string {
  const model = settings.model.trim();
  if (settings.provider === 'openai_compatible') {
    return model ? `自定义 · ${model}` : '自定义接口';
  }
  const short = PROVIDER_PRESETS[settings.provider].shortName;
  return model ? `${short} · ${model}` : short;
}
