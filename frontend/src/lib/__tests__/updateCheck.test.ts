import { describe, expect, it } from 'vitest';
import type { UpdateCheckResponse } from '../../types';
import {
  AUTO_UPDATE_COOLDOWN_MS,
  clearIgnoredUpdateVersion,
  compareSemver,
  getIgnoredUpdateVersion,
  isVersionIgnored,
  markSilentUpdateCheckDone,
  setIgnoredUpdateVersion,
  shouldRunSilentUpdateCheck,
  shouldShowUpdatePrompt,
} from '../updateCheck';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function makeUpdateInfo(overrides: Partial<UpdateCheckResponse> = {}): UpdateCheckResponse {
  return {
    status: 'ok',
    current_version: '1.5.0',
    latest_version: '1.6.0',
    has_update: true,
    release_name: 'PaperPrism v1.6.0',
    release_notes: 'Bug fixes and speedups.',
    release_url: 'https://github.com/Hello77world/PaperPrism/releases/tag/v1.6.0',
    published_at: '2026-08-01T00:00:00Z',
    assets: [],
    checked_at: '2026-08-01T01:00:00Z',
    message: '发现新版本 v1.6.0',
    cached: false,
    ...overrides,
  };
}

describe('updateCheck policy & version ignore helpers', () => {
  it('compares semver strings accurately including v-prefix and prereleases', () => {
    expect(compareSemver('v1.6.0', '1.5.0')).toBeGreaterThan(0);
    expect(compareSemver('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareSemver('v1.5.0', '1.5.0')).toBe(0);
    expect(compareSemver('1.4.9', '1.5.0')).toBeLessThan(0);
    expect(compareSemver('1.6.0', '1.6.0-rc.1')).toBeGreaterThan(0);
    expect(compareSemver('1.6.0-rc.2', '1.6.0-rc.1')).toBeGreaterThan(0);
  });

  it('suppresses ignored version permanently while notifying on strictly higher versions', () => {
    const store = createMemoryStorage();
    const v160 = makeUpdateInfo({ latest_version: '1.6.0' });
    const v161 = makeUpdateInfo({ latest_version: '1.6.1' });

    expect(shouldShowUpdatePrompt(v160, getIgnoredUpdateVersion(store))).toBe(true);

    // User clicks "暂不提示此版本"
    setIgnoredUpdateVersion('v1.6.0', store);
    const ignored = getIgnoredUpdateVersion(store);
    expect(ignored).toBe('1.6.0');
    expect(isVersionIgnored('1.6.0', ignored)).toBe(true);
    expect(shouldShowUpdatePrompt(v160, ignored)).toBe(false);

    // Future higher version triggers prompt again
    expect(isVersionIgnored('1.6.1', ignored)).toBe(false);
    expect(shouldShowUpdatePrompt(v161, ignored)).toBe(true);

    // Clearing ignored version re-enables prompt for 1.6.0
    clearIgnoredUpdateVersion(store);
    expect(getIgnoredUpdateVersion(store)).toBeNull();
    expect(shouldShowUpdatePrompt(v160, getIgnoredUpdateVersion(store))).toBe(true);
  });

  it('stays completely silent when offline, error, or already up to date', () => {
    expect(shouldShowUpdatePrompt(null, null)).toBe(false);
    expect(
      shouldShowUpdatePrompt(makeUpdateInfo({ status: 'offline', has_update: false }), null)
    ).toBe(false);
    expect(
      shouldShowUpdatePrompt(makeUpdateInfo({ status: 'error', has_update: false }), null)
    ).toBe(false);
    expect(
      shouldShowUpdatePrompt(makeUpdateInfo({ status: 'ok', has_update: false }), null)
    ).toBe(false);
  });

  it('respects 24-hour silent check cooldown', () => {
    const store = createMemoryStorage();
    const t0 = 1_700_000_000_000;

    expect(shouldRunSilentUpdateCheck(t0, store)).toBe(true);
    markSilentUpdateCheckDone(t0, store);

    expect(shouldRunSilentUpdateCheck(t0 + 60_000, store)).toBe(false);
    expect(shouldRunSilentUpdateCheck(t0 + AUTO_UPDATE_COOLDOWN_MS - 1, store)).toBe(false);
    expect(shouldRunSilentUpdateCheck(t0 + AUTO_UPDATE_COOLDOWN_MS, store)).toBe(true);
  });
});
