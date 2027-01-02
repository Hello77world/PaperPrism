import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DRAWER_WIDTH_PX,
  DEFAULT_GRAPH_RATIO,
  DEFAULT_INNOVATION_COLLAPSED,
  DEFAULT_PDF_COLLAPSED,
  DEFAULT_PDF_WIDTH_PCT,
  DEFAULT_SUMMARY_COLLAPSED,
  DEFAULT_TERM_DRAWER_OPEN,
  clampDrawerWidthPx,
  clampGraphRatioPct,
  clampPdfWidthPct,
  computeDrawerGuideX,
  computeGraphGuideY,
  computePdfGuideX,
  parseLayoutPrefs,
  shouldOverlayTermDrawer,
} from '../useWorkbenchLayout';

describe('useWorkbenchLayout defaults and clamping helpers', () => {
  it('uses spacious two-pane defaults when entering a paper', () => {
    expect(DEFAULT_PDF_COLLAPSED).toBe(false);
    expect(DEFAULT_PDF_WIDTH_PCT).toBe(46);
    expect(DEFAULT_SUMMARY_COLLAPSED).toBe(true);
    expect(DEFAULT_TERM_DRAWER_OPEN).toBe(false);
    expect(DEFAULT_INNOVATION_COLLAPSED).toBe(true);
    expect(DEFAULT_DRAWER_WIDTH_PX).toBe(310);
    expect(DEFAULT_GRAPH_RATIO).toBe(64);
  });

  it('parses and clamps persisted layout preferences with safe fallbacks', () => {
    expect(parseLayoutPrefs(null)).toEqual({
      pdfWidthPct: DEFAULT_PDF_WIDTH_PCT,
      drawerWidth: DEFAULT_DRAWER_WIDTH_PX,
      graphRatio: DEFAULT_GRAPH_RATIO,
    });
    expect(parseLayoutPrefs('{invalid')).toEqual({
      pdfWidthPct: DEFAULT_PDF_WIDTH_PCT,
      drawerWidth: DEFAULT_DRAWER_WIDTH_PX,
      graphRatio: DEFAULT_GRAPH_RATIO,
    });
    // Legacy saved JSON without graphRatio should retain default graphRatio
    expect(parseLayoutPrefs(JSON.stringify({ pdfWidthPct: 50, drawerWidth: 340 }))).toEqual({
      pdfWidthPct: 50,
      drawerWidth: 340,
      graphRatio: DEFAULT_GRAPH_RATIO,
    });
    // Out-of-range values are clamped
    expect(
      parseLayoutPrefs(JSON.stringify({ pdfWidthPct: 90, drawerWidth: 100, graphRatio: 95 }))
    ).toEqual({
      pdfWidthPct: 68,
      drawerWidth: 240,
      graphRatio: 84,
    });
  });

  it('switches term drawer to overlay mode on narrower viewports', () => {
    expect(shouldOverlayTermDrawer(0, false)).toBe(false);
    expect(shouldOverlayTermDrawer(1440, false)).toBe(false);
    expect(shouldOverlayTermDrawer(1240, false)).toBe(false);
    expect(shouldOverlayTermDrawer(1239, false)).toBe(true);
    // When PDF is collapsed, side-by-side docking stays comfortable down to 900px
    expect(shouldOverlayTermDrawer(1100, true)).toBe(false);
    expect(shouldOverlayTermDrawer(899, true)).toBe(true);
  });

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

  it('computes GPU ghost guide line offsets accurately for all three splitters', () => {
    expect(computePdfGuideX(0, 1000, 46)).toBe(460);
    expect(computePdfGuideX(12, 1000, 50)).toBe(512);
    expect(computeDrawerGuideX(1400, 310)).toBe(1087);
    expect(computeDrawerGuideX(300, 400)).toBe(0);
    expect(computeGraphGuideY(40, 800, 64)).toBe(552);
  });
});
