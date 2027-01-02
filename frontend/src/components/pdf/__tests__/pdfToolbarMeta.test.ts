import { describe, expect, it } from 'vitest';
import { getPdfNightModeButtonMeta } from '../pdfToolbarMeta';

describe('getPdfNightModeButtonMeta', () => {
  it('displays Moon icon and active night semantics when night mode is enabled', () => {
    const meta = getPdfNightModeButtonMeta(true);
    expect(meta.icon).toBe('moon');
    expect(meta.ariaPressed).toBe(true);
    expect(meta.title).toContain('当前：夜读反色');
    expect(meta.title).toContain('恢复白底');
    expect(meta.ariaLabel).toContain('当前：夜读反色');
  });

  it('displays Sun icon and light-paper semantics when night mode is disabled', () => {
    const meta = getPdfNightModeButtonMeta(false);
    expect(meta.icon).toBe('sun');
    expect(meta.ariaPressed).toBe(false);
    expect(meta.title).toContain('当前：白底原色');
    expect(meta.title).toContain('开启夜读反色');
    expect(meta.ariaLabel).toContain('当前：白底原色');
  });
});
