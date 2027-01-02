import type { UpdateCheckResponse } from '../types';

export const IGNORED_UPDATE_VERSION_KEY = 'paperprism_ignored_update_version';
export const LAST_AUTO_UPDATE_CHECK_KEY = 'paperprism_last_update_check_ts';
export const AUTO_UPDATE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

interface ParsedSemver {
  core: [number, number, number, number];
  isStable: boolean;
  prerelease: Array<number | string>;
}

const SEMVER_RE =
  /^\s*[vV]?(\d+(?:\.\d+){0,3})(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?\s*$/;

export function normalizeVersionTag(raw: string | null | undefined): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if ((s.startsWith('v') || s.startsWith('V')) && s.length > 1 && /\d/.test(s[1])) {
    return s.slice(1);
  }
  return s;
}

function parseSemver(raw: string | null | undefined): ParsedSemver | null {
  if (!raw) return null;
  const m = SEMVER_RE.exec(raw);
  if (!m) return null;
  const parts = m[1].split('.').map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  while (parts.length < 4) parts.push(0);
  const preRaw = m[2];
  if (!preRaw) {
    return {
      core: [parts[0], parts[1], parts[2], parts[3]],
      isStable: true,
      prerelease: [],
    };
  }
  const prerelease = preRaw
    .split('.')
    .map((tok) => (/^\d+$/.test(tok) ? Number.parseInt(tok, 10) : tok.toLowerCase()));
  return {
    core: [parts[0], parts[1], parts[2], parts[3]],
    isStable: false,
    prerelease,
  };
}

/**
 * Compare two semantic versions.
 * Returns > 0 if a > b, < 0 if a < b, 0 if equal (or unparseable fallback equality).
 */
export function compareSemver(a: string | null | undefined, b: string | null | undefined): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    const na = normalizeVersionTag(a);
    const nb = normalizeVersionTag(b);
    return na === nb ? 0 : na > nb ? 1 : -1;
  }

  for (let i = 0; i < 4; i += 1) {
    if (pa.core[i] !== pb.core[i]) {
      return pa.core[i] - pb.core[i];
    }
  }
  if (pa.isStable !== pb.isStable) {
    return pa.isStable ? 1 : -1;
  }
  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ta = pa.prerelease[i];
    const tb = pb.prerelease[i];
    if (ta === undefined) return -1;
    if (tb === undefined) return 1;
    if (typeof ta === 'number' && typeof tb === 'number') {
      if (ta !== tb) return ta - tb;
    } else if (typeof ta === 'number') {
      return -1;
    } else if (typeof tb === 'number') {
      return 1;
    } else if (ta !== tb) {
      return ta > tb ? 1 : -1;
    }
  }
  return 0;
}

export function getIgnoredUpdateVersion(storage?: Storage): string | null {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    const raw = store?.getItem(IGNORED_UPDATE_VERSION_KEY);
    const norm = normalizeVersionTag(raw);
    return norm || null;
  } catch {
    return null;
  }
}

export function setIgnoredUpdateVersion(version: string, storage?: Storage): string | null {
  const norm = normalizeVersionTag(version);
  if (!norm) return null;
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    store?.setItem(IGNORED_UPDATE_VERSION_KEY, norm);
  } catch {
    // Ignore storage quota/access errors
  }
  return norm;
}

export function clearIgnoredUpdateVersion(storage?: Storage): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    store?.removeItem(IGNORED_UPDATE_VERSION_KEY);
  } catch {
    // Ignore storage errors
  }
}

/**
 * A version is considered ignored if the user ignored this exact version OR a newer version.
 * Only a strictly higher future version will clear the suppression and prompt again.
 */
export function isVersionIgnored(
  latestVersion: string | null | undefined,
  ignoredVersion: string | null | undefined
): boolean {
  const normLatest = normalizeVersionTag(latestVersion);
  const normIgnored = normalizeVersionTag(ignoredVersion);
  if (!normLatest || !normIgnored) return false;
  return compareSemver(normLatest, normIgnored) <= 0;
}

export function shouldRunSilentUpdateCheck(
  nowMs: number = Date.now(),
  storage?: Storage
): boolean {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    const raw = store?.getItem(LAST_AUTO_UPDATE_CHECK_KEY);
    if (!raw) return true;
    const lastTs = Number.parseInt(raw, 10);
    if (!Number.isFinite(lastTs) || lastTs <= 0) return true;
    return nowMs - lastTs >= AUTO_UPDATE_COOLDOWN_MS;
  } catch {
    return true;
  }
}

export function markSilentUpdateCheckDone(
  nowMs: number = Date.now(),
  storage?: Storage
): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    store?.setItem(LAST_AUTO_UPDATE_CHECK_KEY, String(Math.floor(nowMs)));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Core non-intrusive prompt policy:
 * Show a light update prompt ONLY when status === 'ok', has_update === true,
 * and latest_version is strictly newer than any user-ignored version.
 */
export function shouldShowUpdatePrompt(
  info: UpdateCheckResponse | null | undefined,
  ignoredVersion: string | null | undefined
): boolean {
  if (!info || info.status !== 'ok' || !info.has_update || !info.latest_version) {
    return false;
  }
  return !isVersionIgnored(info.latest_version, ignoredVersion);
}

export function formatAssetSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
