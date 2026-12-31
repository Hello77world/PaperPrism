import { afterEach, describe, expect, it } from 'vitest';
import {
  deoverlapPageAnnotationRects,
  deoverlapVerticalLineRects,
  findAllSearchMatchesInTextLayer,
  findQuoteRectsInTextLayer,
  normalizeAnnotationRectsForDisplay,
  normalizeSearchText,
} from '../pdfTextMatch';

interface FakeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  x: number;
  y: number;
  toJSON: () => Record<string, number>;
}

interface FakeTextNode {
  nodeValue: string;
  length: number;
  __rect: FakeRect;
}

function makeRect(left: number, top: number, width: number, height: number): FakeRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top }),
  };
}

function createTextNode(text: string, left: number, top: number, width: number, height: number): FakeTextNode {
  return {
    nodeValue: text,
    length: text.length,
    __rect: makeRect(left, top, width, height),
  };
}

const origDocument = globalThis.document;
const origNodeFilter = globalThis.NodeFilter;

function setupFakeTextLayer(
  nodes: FakeTextNode[],
  containerSize: { width: number; height: number } = { width: 1000, height: 1000 }
): HTMLElement {
  const containerRect = makeRect(0, 0, containerSize.width, containerSize.height);

  (globalThis as Record<string, unknown>).NodeFilter = {
    SHOW_TEXT: 4,
  };

  (globalThis as Record<string, unknown>).document = {
    createTreeWalker: () => {
      let index = -1;
      return {
        nextNode: () => {
          index += 1;
          return index < nodes.length ? (nodes[index] as unknown as Node) : null;
        },
      };
    },
    createRange: () => {
      let targetNode: FakeTextNode | null = null;
      let startOffset = 0;
      let endOffset = 0;

      const computeRect = (): FakeRect => {
        if (!targetNode || targetNode.length === 0) {
          return makeRect(0, 0, 0, 0);
        }
        const base = targetNode.__rect;
        const len = Math.max(1, targetNode.length);
        const s = Math.max(0, Math.min(len, startOffset));
        const e = Math.max(s, Math.min(len, endOffset));
        const fracStart = s / len;
        const fracWidth = (e - s) / len;
        return makeRect(
          base.left + base.width * fracStart,
          base.top,
          base.width * fracWidth,
          base.height
        );
      };

      return {
        selectNodeContents: (node: unknown) => {
          const fake = node as FakeTextNode;
          targetNode = fake;
          startOffset = 0;
          endOffset = fake.length;
        },
        setStart: (node: unknown, offset: number) => {
          targetNode = node as FakeTextNode;
          startOffset = offset;
        },
        setEnd: (node: unknown, offset: number) => {
          targetNode = node as FakeTextNode;
          endOffset = offset;
        },
        getBoundingClientRect: () => computeRect(),
        getClientRects: () => {
          const r = computeRect();
          return r.width > 0 && r.height > 0 ? [r] : [];
        },
      };
    },
  };

  return {
    getBoundingClientRect: () => containerRect,
  } as unknown as HTMLElement;
}

afterEach(() => {
  if (origDocument === undefined) {
    delete (globalThis as Record<string, unknown>).document;
  } else {
    (globalThis as Record<string, unknown>).document = origDocument;
  }
  if (origNodeFilter === undefined) {
    delete (globalThis as Record<string, unknown>).NodeFilter;
  } else {
    (globalThis as Record<string, unknown>).NodeFilter = origNodeFilter;
  }
});

describe('normalizeSearchText', () => {
  it('normalizes whitespace, case, and empty inputs', () => {
    expect(normalizeSearchText('')).toBe('');
    expect(normalizeSearchText('   \t\r\n  ')).toBe('');
    expect(normalizeSearchText('  Hello   WORLD\n\tTest  ')).toBe('hello world test');
  });

  it('normalizes PDF ligatures, soft hyphens, NBSP, and smart quotes/dashes', () => {
    expect(normalizeSearchText('e\uFB00ective \uFB01lter \uFB02ow o\uFB03ce ba\uFB04e')).toBe(
      'effective filter flow office baffle'
    );
    expect(normalizeSearchText('re\u00ADdesign\u00A0“smart”\u2014dashes\u2212minus')).toBe(
      'redesign "smart"-dashes-minus'
    );
    expect(normalizeSearchText('It\u2019s a \u2018test\u2019')).toBe("it's a 'test'");
  });

  it('normalizes CJK full-width punctuation to ASCII equivalents', () => {
    expect(normalizeSearchText('实验结果表明，精度提升显著。详见（表１）！')).toBe(
      '实验结果表明,精度提升显著.详见(表１)!'
    );
    expect(normalizeSearchText('「注意力机制」：A；B？C…')).toBe('"注意力机制":a;b?c...');
  });

  it('normalizes Greek letters and strips LaTeX command backslashes', () => {
    expect(normalizeSearchText('\\alpha + β = Δ')).toBe('alpha + beta = delta');
    expect(normalizeSearchText('μ and σ² with Ω')).toBe('mu and sigma² with omega');
  });
});

describe('deoverlapVerticalLineRects & annotation rect normalization', () => {
  it('handles empty and single rect inputs safely', () => {
    expect(deoverlapVerticalLineRects([])).toEqual([]);
    const single = [{ left: 0.1, top: 0.2, width: 0.4, height: 0.03 }];
    expect(deoverlapVerticalLineRects(single)).toEqual(single);
    expect(normalizeAnnotationRectsForDisplay([])).toEqual([]);
  });

  it('trims vertical overlap between consecutive same-column lines', () => {
    const rects = [
      { left: 0.1, top: 0.1, width: 0.5, height: 0.03 },
      { left: 0.1, top: 0.125, width: 0.5, height: 0.03 },
    ];
    const clean = deoverlapVerticalLineRects(rects, 0.002);
    expect(clean).toHaveLength(2);
    expect(clean[0].top + clean[0].height).toBeLessThan(clean[1].top);
  });

  it('preserves non-overlapping horizontal regions without trimming', () => {
    const rects = [
      { left: 0.05, top: 0.1, width: 0.35, height: 0.04 },
      { left: 0.55, top: 0.12, width: 0.35, height: 0.04 },
    ];
    const clean = deoverlapVerticalLineRects(rects, 0.002);
    expect(clean[0]).toEqual(rects[0]);
    expect(clean[1]).toEqual(rects[1]);
  });

  it('clamps out-of-bounds annotation rects and de-overlaps across annotations', () => {
    const normalized = normalizeAnnotationRectsForDisplay([
      { x: -0.1, y: 0.2, width: 1.5, height: 0.04 },
    ]);
    expect(normalized[0].x).toBe(0);
    expect(normalized[0].x + normalized[0].width).toBeLessThanOrEqual(1);

    const map = deoverlapPageAnnotationRects([
      { id: 'a1', rects: [{ x: 0.1, y: 0.2, width: 0.6, height: 0.03 }] },
      { id: 'a2', rects: [{ x: 0.1, y: 0.22, width: 0.6, height: 0.03 }] },
      { id: 'empty', rects: [] },
    ]);
    expect(map.get('empty')).toEqual([]);
    const r1 = map.get('a1')![0];
    const r2 = map.get('a2')![0];
    expect(r1.y + r1.height).toBeLessThan(r2.y);
  });
});

describe('findQuoteRectsInTextLayer', () => {
  it('returns empty array for empty, too-short quotes, or empty text layer', () => {
    const layer = setupFakeTextLayer([
      createTextNode('Attention is all you need.', 100, 100, 300, 20),
    ]);
    expect(findQuoteRectsInTextLayer(layer, '')).toEqual([]);
    expect(findQuoteRectsInTextLayer(layer, '  "ab"  ')).toEqual([]);
    expect(findQuoteRectsInTextLayer(layer, '...')).toEqual([]);

    const emptyLayer = setupFakeTextLayer([]);
    expect(findQuoteRectsInTextLayer(emptyLayer, 'Attention is all you need')).toEqual([]);
  });

  it('matches exact quote wrapped in quotation marks and ellipsis', () => {
    const layer = setupFakeTextLayer([
      createTextNode('We propose a simple network architecture called Transformer.', 100, 100, 500, 20),
    ]);
    const rects = findQuoteRectsInTextLayer(layer, '“...a simple network architecture...”');
    expect(rects).toHaveLength(1);
    expect(rects[0].top).toBeCloseTo(0.1, 2);
    expect(rects[0].width).toBeGreaterThan(0.1);
  });

  it('matches hyphenated words split across lines', () => {
    const layer = setupFakeTextLayer([
      createTextNode('The model learns multi-head atten-', 100, 100, 400, 20),
      createTextNode('tion representations efficiently.', 100, 125, 360, 20),
    ]);
    const rects = findQuoteRectsInTextLayer(
      layer,
      'multi-head attention representations'
    );
    expect(rects).toHaveLength(2);
    expect(rects[0].top).toBeLessThan(rects[1].top);
  });

  it('matches consecutive single-letter hyphenated terms consistently with compact page index', () => {
    const layer = setupFakeTextLayer([
      createTextNode('We evaluate the a-b-c protocol in real settings.', 100, 150, 520, 20),
    ]);
    const rects = findQuoteRectsInTextLayer(layer, 'the a-b-c protocol');
    expect(rects).toHaveLength(1);
    expect(rects[0].top).toBeCloseTo(0.15, 2);

    const noHyphenRects = findQuoteRectsInTextLayer(layer, 'the abc protocol');
    expect(noHyphenRects).toHaveLength(1);
  });

  it('matches CJK multi-line quotes with full-width/ASCII punctuation differences', () => {
    const layer = setupFakeTextLayer([
      createTextNode('我们提出了一种全新的', 100, 200, 300, 20),
      createTextNode('注意力机制，显著降低了计算复杂度。', 100, 226, 420, 20),
    ]);
    const rects = findQuoteRectsInTextLayer(
      layer,
      '我们提出了一种全新的注意力机制, 显著降低了计算复杂度.'
    );
    expect(rects).toHaveLength(2);
  });

  it('supports anchor head+tail fuzzy match when middle text slightly differs', () => {
    const layer = setupFakeTextLayer([
      createTextNode(
        'Experimental results demonstrate consistent gains across seven standard benchmarks under identical budgets.',
        100,
        300,
        700,
        20
      ),
    ]);
    // Slight OCR/LLM variation in the middle ("all 7" vs "seven")
    const rects = findQuoteRectsInTextLayer(
      layer,
      'Experimental results demonstrate consistent gains across 7 standard benchmarks under identical budgets.'
    );
    expect(rects).toHaveLength(1);
    expect(rects[0].top).toBeCloseTo(0.3, 2);
  });

  it('supports ellipsis-separated quotes with long elided middle segment', () => {
    const layer = setupFakeTextLayer([
      createTextNode(
        'First we encode the input sequence into dense embeddings using a linear projection and positional signals before feeding it through multiple stacked blocks.',
        100,
        350,
        800,
        20
      ),
    ]);
    const rects = findQuoteRectsInTextLayer(
      layer,
      'First we encode the input sequence ... multiple stacked blocks.'
    );
    expect(rects).toHaveLength(1);
    expect(rects[0].top).toBeCloseTo(0.35, 2);
  });

  it('uses preferredBbox to disambiguate duplicate phrases in two-column layout', () => {
    const layer = setupFakeTextLayer([
      createTextNode('significant improvement over baseline', 60, 120, 360, 20),
      createTextNode('significant improvement over baseline', 550, 620, 360, 20),
    ]);
    const rightRects = findQuoteRectsInTextLayer(layer, 'significant improvement over baseline', {
      preferredBbox: [0.54, 0.6, 0.92, 0.66],
    });
    expect(rightRects).toHaveLength(1);
    expect(rightRects[0].left).toBeGreaterThan(0.5);
    expect(rightRects[0].top).toBeGreaterThan(0.5);
  });
});

describe('findAllSearchMatchesInTextLayer', () => {
  it('returns empty array for blank query or no matches', () => {
    const layer = setupFakeTextLayer([createTextNode('Deep learning models.', 100, 100, 300, 20)]);
    expect(findAllSearchMatchesInTextLayer(layer, '   ')).toEqual([]);
    expect(findAllSearchMatchesInTextLayer(layer, 'quantum')).toEqual([]);
  });

  it('finds all occurrences and supports CJK compact fallback', () => {
    const layer = setupFakeTextLayer([
      createTextNode('ResNet outperforms VGG, and ResNet converges faster.', 100, 100, 600, 20),
      createTextNode('残差', 100, 140, 80, 20),
      createTextNode('网络结构', 180, 140, 120, 20),
    ]);
    const enHits = findAllSearchMatchesInTextLayer(layer, 'resnet');
    expect(enHits).toHaveLength(2);

    const cjkHits = findAllSearchMatchesInTextLayer(layer, '残差 网络');
    expect(cjkHits).toHaveLength(1);
  });
});
