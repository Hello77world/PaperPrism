import { describe, expect, it } from 'vitest';
import {
  clampDrawerWidthPx,
  clampGraphRatioPct,
  clampPdfWidthPct,
} from '../useWorkbenchLayout';

describe('useWorkbenchLayout clamping helpers', () => {
  it('clamps PDF width percentage respecting min 240px and middle pane 280px', () => {
    // 1000px container: min = max(22, 24) = 24%, max = min(68, (1000-286)/1000*100 = 71.4) = 68%
    expect(clampPdfWidthPct(10, 1000)).toBe(24);
    expect(clampPdfWidthPct(80, 1000)).toBe(68);
    expect(clampPdfWidthPct(45.126, 1000)).toBe(45.13);

    // Narrow 700px container: min = 34.29%, max = (700-286)/700*100 = 59.14%
    expect(clampPdfWidthPct(22, 700)).toBe(34.29);
    expect(clampPdfWidthPct(65, 700)).toBe(59.14);
  });

  it('clamps drawer width in px respecting 240px..520px and remaining workspace width', () => {
    expect(clampDrawerWidthPx(180, 1400)).toBe(240);
    expect(clampDrawerWidthPx(600, 1400)).toBe(520);
    expect(clampDrawerWidthPx(320.4, 1400)).toBe(320);

    // Narrow 700px workbench: max = min(520, 700 - 360) = 340
    expect(clampDrawerWidthPx(450, 700)).toBe(340);
  });

  it('clamps graph/innovation vertical ratio respecting min 180px graph and 88px bottom panel', () => {
    // 800px column: min = max(28, 22.5) = 28%, max = min(84, (800-88)/800*100 = 89) = 84%
    expect(clampGraphRatioPct(15, 800)).toBe(28);
    expect(clampGraphRatioPct(92, 800)).toBe(84);
    expect(clampGraphRatioPct(64.5, 800)).toBe(64.5);

    // Short 500px column: min = max(28, 36) = 36%, max = min(84, (500-88)/500*100 = 82.4) = 82.4%
    expect(clampGraphRatioPct(28, 500)).toBe(36);
    expect(clampGraphRatioPct(84, 500)).toBe(82.4);
  });
});
