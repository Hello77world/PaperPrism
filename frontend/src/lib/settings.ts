import type {
  DomainPreset,
  GraphDensity,
  GraphDisplaySettings,
  GraphLayoutStrategy,
  LlmProvider,
  LlmSettings,
  ReasoningEffort,
} from '../types';
import { isValidDomainPreset } from './domainProfiles';

const LEGACY_STORAGE_KEY = 'paperlens_llm_settings_v1';
const PROFILES_STORAGE_KEY = 'paperlens_llm_profiles_v2';
const DOMAIN_PRESET_STORAGE_KEY = 'paperlens_domain_preset_v1';
const GRAPH_SETTINGS_STORAGE_KEY = 'paperlens_graph_settings_v1';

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
    const raw = window.localStorage.getItem(GRAPH_SETTINGS_STORAGE_KEY);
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
    badge: '高性价比 · 纯文本精解析',
    tagline: '长文与数学公式推导极强，自动以纯文本结构化解析',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    defaultUseVision: false,
    visionSupported: false,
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

export const REASONING_EFFORT_OPTIONS: {
  value: ReasoningEffort;
  label: string;
  shortLabel: string;
}[] = [
  { value: 'off', label: '关闭 (Off)', shortLabel: '关闭' },
  { value: 'low', label: '低 (Low)', shortLabel: '低' },
  { value: 'medium', label: '中 (Medium)', shortLabel: '中' },
  { value: 'high', label: '高 (High)', shortLabel: '高' },
];

function isValidProvider(v: unknown): v is LlmProvider {
  return v === 'gemini' || v === 'deepseek' || v === 'openai_compatible';
}

function isValidEffort(v: unknown): v is ReasoningEffort {
  return v === 'off' || v === 'low' || v === 'medium' || v === 'high';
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
  return {
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
    baseUrl:
      typeof raw.baseUrl === 'string' && raw.baseUrl.trim()
        ? raw.baseUrl
        : preset.defaultBaseUrl,
    model: typeof raw.model === 'string' ? raw.model : preset.defaultModel,
    useVision:
      provider === 'deepseek'
        ? false
        : typeof raw.useVision === 'boolean'
          ? raw.useVision
          : preset.defaultUseVision,
    reasoningEffort: isValidEffort(raw.reasoningEffort) ? raw.reasoningEffort : 'medium',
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
    const rawV2 = window.localStorage.getItem(PROFILES_STORAGE_KEY);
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
      if (window.localStorage.getItem(LEGACY_STORAGE_KEY)) {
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
    useVision: provider === 'deepseek' ? false : profile.useVision,
    reasoningEffort: profile.reasoningEffort || 'medium',
  };
}

export function loadLlmSettings(): LlmSettings {
  const all = loadAllProviderProfiles();
  return profileToLlmSettings(all.activeProvider, all.profiles[all.activeProvider]);
}

export function saveLlmSettings(settings: LlmSettings): void {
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
    const raw = window.localStorage.getItem(DOMAIN_PRESET_STORAGE_KEY);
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
  return {
    'X-LLM-Provider': settings.provider,
    'X-LLM-Api-Key': settings.apiKey.trim(),
    'X-LLM-Base-Url': settings.baseUrl.trim(),
    'X-LLM-Model': settings.model.trim(),
    'X-LLM-Use-Vision': settings.useVision ? 'true' : 'false',
    'X-LLM-Reasoning-Effort': settings.reasoningEffort || 'medium',
  };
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
