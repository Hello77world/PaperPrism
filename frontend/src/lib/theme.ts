import { useCallback, useEffect, useState } from 'react';

export type ThemeMode = 'light' | 'dark' | 'system';

const THEME_STORAGE_KEY = 'paperprism_theme_v1';
const LEGACY_THEME_STORAGE_KEY = 'paperlens_theme_v1';
const THEME_EVENT_NAME = 'paperprism-theme-change';

export function loadThemeMode(): ThemeMode {
  try {
    let raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === null) {
      const legacy = window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
      if (legacy !== null) {
        raw = legacy;
        try {
          window.localStorage.setItem(THEME_STORAGE_KEY, legacy);
        } catch {
          // Ignore storage write errors
        }
      }
    }
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // Ignore storage access errors
  }
  return 'system';
}

export function saveThemeMode(mode: ThemeMode): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Ignore storage access errors
  }
}

export function resolveIsDark(mode: ThemeMode): boolean {
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  return false;
}

export function applyThemeToDom(mode: ThemeMode): boolean {
  const isDark = resolveIsDark(mode);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.classList.toggle('dark', isDark);
    root.dataset.theme = isDark ? 'dark' : 'light';
    root.style.colorScheme = isDark ? 'dark' : 'light';
  }
  return isDark;
}

export function useTheme() {
  const [themeMode, setThemeModeState] = useState<ThemeMode>(() => loadThemeMode());
  const [isDark, setIsDark] = useState<boolean>(() => resolveIsDark(loadThemeMode()));

  const setThemeMode = useCallback((next: ThemeMode) => {
    setThemeModeState(next);
    saveThemeMode(next);
    const resolved = applyThemeToDom(next);
    setIsDark(resolved);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent(THEME_EVENT_NAME, { detail: { mode: next, isDark: resolved } })
      );
    }
  }, []);

  useEffect(() => {
    const resolved = applyThemeToDom(themeMode);
    setIsDark(resolved);

    const onCustomTheme = (e: Event) => {
      const detail = (e as CustomEvent<{ mode: ThemeMode; isDark: boolean }>).detail;
      if (detail) {
        setThemeModeState(detail.mode);
        setIsDark(detail.isDark);
      }
    };

    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY) {
        const nextMode = loadThemeMode();
        setThemeModeState(nextMode);
        setIsDark(applyThemeToDom(nextMode));
      }
    };

    window.addEventListener(THEME_EVENT_NAME, onCustomTheme);
    window.addEventListener('storage', onStorage);

    let mq: MediaQueryList | null = null;
    const onMediaChange = () => {
      if (loadThemeMode() === 'system') {
        setIsDark(applyThemeToDom('system'));
      }
    };
    if (themeMode === 'system' && typeof window !== 'undefined' && window.matchMedia) {
      mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener('change', onMediaChange);
    }

    return () => {
      window.removeEventListener(THEME_EVENT_NAME, onCustomTheme);
      window.removeEventListener('storage', onStorage);
      mq?.removeEventListener('change', onMediaChange);
    };
  }, [themeMode]);

  return { themeMode, isDark, setThemeMode };
}
