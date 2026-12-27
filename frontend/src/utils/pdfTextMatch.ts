export interface NormalizedRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const CHAR_NORMALIZE_MAP: Record<string, string> = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'st',
  '\uFB06': 'st',
  '\u2018': "'",
  '\u2019': "'",
  '\u201C': '"',
  '\u201D': '"',
  '\u2010': '-',
  '\u2011': '-',
  '\u2012': '-',
  '\u2013': '-',
  '\u2014': '-',
  '\u2212': '-',
  '\u00A0': ' ',
  '\u00AD': '',
  'α': 'alpha',
  'β': 'beta',
  'γ': 'gamma',
  'δ': 'delta',
  'ε': 'epsilon',
  'ϵ': 'epsilon',
  'θ': 'theta',
  'λ': 'lambda',
  'μ': 'mu',
  'π': 'pi',
  'ρ': 'rho',
  'σ': 'sigma',
  'τ': 'tau',
  'φ': 'phi',
  'ϕ': 'phi',
  'ω': 'omega',
  'Δ': 'delta',
  'Σ': 'sigma',
  'Ω': 'omega',
};

export function normalizeSearchText(raw: string): string {
  const out = raw.replace(/\\([a-zA-Z]+)/g, '$1');
  let result = '';
  let prevSpace = true;

  for (let i = 0; i < out.length; i += 1) {
    const ch = out[i];
    const mapped = CHAR_NORMALIZE_MAP[ch] ?? ch;
    for (let j = 0; j < mapped.length; j += 1) {
      const c = mapped[j].toLowerCase();
      if (/\s/.test(c)) {
        if (!prevSpace) {
          result += ' ';
          prevSpace = true;
        }
      } else {
        result += c;
        prevSpace = false;
      }
    }
  }
  return result.trim();
}

interface TextNodeEntry {
  node: Text;
  start: number;
  end: number;
}

/**
 * Collect all Text nodes in a PDF.js TextLayer, inserting a virtual space
 * boundary when adjacent PDF.js spans (e.g. italic math variables like K, V.)
 * lack explicit whitespace between them.
 */
function collectTextNodes(container: HTMLElement): {
  fullText: string;
  entries: TextNodeEntry[];
} {
  const entries: TextNodeEntry[] = [];
  const parts: string[] = [];
  let offset = 0;
  let prevEndedWithSpace = true;

  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const val = textNode.nodeValue ?? '';
    if (val.length > 0) {
      const startsWithSpace = /^\s/.test(val);
      const startsWithClosingPunct = /^[.,;:!?)\]}'"]/.test(val);
      if (!prevEndedWithSpace && !startsWithSpace && !startsWithClosingPunct) {
        parts.push(' ');
        offset += 1;
      }

      const start = offset;
      const end = start + val.length;
      entries.push({ node: textNode, start, end });
      parts.push(val);
      offset = end;
      prevEndedWithSpace = /\s$/.test(val);
    }
    current = walker.nextNode();
  }

  return { fullText: parts.join(''), entries };
}

function buildNormalizedIndexMap(raw: string): {
  normalized: string;
  origIndices: number[];
} {
  const chars: string[] = [];
  const origIndices: number[] = [];
  let prevSpace = true;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const mapped = CHAR_NORMALIZE_MAP[ch] ?? ch;
    for (let j = 0; j < mapped.length; j += 1) {
      const c = mapped[j].toLowerCase();
      if (/\s/.test(c)) {
        if (!prevSpace) {
          chars.push(' ');
          origIndices.push(i);
          prevSpace = true;
        }
      } else {
        chars.push(c);
        origIndices.push(i);
        prevSpace = false;
      }
    }
  }

  return { normalized: chars.join(''), origIndices };
}

/**
 * Expand matched raw character bounds [origStart, origEnd) to full word/symbol
 * boundaries and trailing punctuation so we never clip a final symbol like "V.".
 */
function expandToWordBoundary(
  fullText: string,
  origStart: number,
  origEnd: number
): { start: number; end: number } {
  let start = Math.max(0, origStart);
  let end = Math.min(fullText.length, origEnd);

  while (start > 0 && /[A-Za-z0-9_]/.test(fullText[start - 1])) {
    start -= 1;
  }
  while (end < fullText.length && /[A-Za-z0-9_.\u2019')\]}]/.test(fullText[end])) {
    const ch = fullText[end];
    end += 1;
    // Stop immediately after sentence-ending punctuation
    if (ch === '.' || ch === ')' || ch === ']' || ch === '}') break;
  }
  return { start, end };
}

function rangeToNormalizedRects(
  container: HTMLElement,
  entries: TextNodeEntry[],
  origStart: number,
  origEnd: number
): NormalizedRect[] {
  if (entries.length === 0 || origEnd <= origStart) return [];

  let startEntry: TextNodeEntry | null = null;
  let endEntry: TextNodeEntry | null = null;

  for (const entry of entries) {
    if (!startEntry && origStart < entry.end) {
      startEntry = entry;
    }
    if (origEnd <= entry.end) {
      endEntry = entry;
      break;
    }
  }
  if (!startEntry) return [];
  if (!endEntry) endEntry = entries[entries.length - 1];

  const startOffset = Math.max(0, Math.min(startEntry.node.length, origStart - startEntry.start));
  const endOffset = Math.max(0, Math.min(endEntry.node.length, origEnd - endEntry.start));

  try {
    const range = document.createRange();
    range.setStart(startEntry.node, startOffset);
    range.setEnd(endEntry.node, endOffset);

    const containerRect = container.getBoundingClientRect();
    if (containerRect.width <= 0 || containerRect.height <= 0) return [];

    // Soft +2px padding converted to normalized coordinates
    const padX = 2.5 / containerRect.width;
    const padY = 2 / containerRect.height;

    const rawRects = Array.from(range.getClientRects());
    const rects: NormalizedRect[] = [];
    for (const r of rawRects) {
      if (r.width < 1 || r.height < 1) continue;
      const left = (r.left - containerRect.left) / containerRect.width - padX;
      const top = (r.top - containerRect.top) / containerRect.height - padY;
      const width = r.width / containerRect.width + padX * 2;
      const height = r.height / containerRect.height + padY * 2;
      if (left > 1 || top > 1 || left + width < 0 || top + height < 0) continue;

      const clampedLeft = Math.max(0, Math.min(1, left));
      const clampedTop = Math.max(0, Math.min(1, top));
      rects.push({
        left: clampedLeft,
        top: clampedTop,
        width: Math.max(0.005, Math.min(1 - clampedLeft, width)),
        height: Math.max(0.01, Math.min(1 - clampedTop, height)),
      });
    }
    return mergeAdjacentLineRects(rects);
  } catch {
    return [];
  }
}

function mergeAdjacentLineRects(rects: NormalizedRect[]): NormalizedRect[] {
  if (rects.length <= 1) return rects;
  const sorted = [...rects].sort((a, b) =>
    Math.abs(a.top - b.top) < 0.01 ? a.left - b.left : a.top - b.top
  );
  const merged: NormalizedRect[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    const prev = merged[merged.length - 1];
    const sameLine =
      Math.abs(cur.top - prev.top) < 0.012 && Math.abs(cur.height - prev.height) < 0.018;
    const closeHorizontally = cur.left <= prev.left + prev.width + 0.025;
    if (sameLine && closeHorizontally) {
      const right = Math.max(prev.left + prev.width, cur.left + cur.width);
      const bottom = Math.max(prev.top + prev.height, cur.top + cur.height);
      prev.left = Math.min(prev.left, cur.left);
      prev.top = Math.min(prev.top, cur.top);
      prev.width = right - prev.left;
      prev.height = bottom - prev.top;
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

/**
 * Find phrase-level normalized highlight rects inside a rendered PDF.js TextLayer
 * for a given quote string.
 * - Handles italic math variables across separate spans (e.g. "matrices K and V.")
 * - Expands to complete word/symbol boundaries
 * - Requires >= 75% quote coverage; otherwise returns [] so PdfViewer falls back
 *   cleanly to the full block.bbox region instead of showing a clipped half-box.
 */
export function findQuoteRectsInTextLayer(
  textLayerEl: HTMLElement,
  quote: string
): NormalizedRect[] {
  const normQuote = normalizeSearchText(quote);
  if (normQuote.length < 4) return [];

  const { fullText, entries } = collectTextNodes(textLayerEl);
  if (!fullText || entries.length === 0) return [];

  const { normalized, origIndices } = buildNormalizedIndexMap(fullText);
  if (!normalized) return [];

  // 1. Direct exact normalized match (100% coverage)
  const exactIdx = normalized.indexOf(normQuote);
  if (exactIdx !== -1) {
    const endIdx = Math.min(exactIdx + normQuote.length - 1, origIndices.length - 1);
    const bounds = expandToWordBoundary(
      fullText,
      origIndices[exactIdx],
      origIndices[endIdx] + 1
    );
    return rangeToNormalizedRects(textLayerEl, entries, bounds.start, bounds.end);
  }

  // 2. Anchor head + tail span match (bridges minor internal symbol/spacing drift
  //    while guaranteeing complete coverage from start through end including "V.")
  const words = normQuote.split(' ').filter(Boolean);
  if (words.length >= 4) {
    const headLen = Math.min(28, Math.max(12, Math.floor(normQuote.length * 0.35)));
    const tailLen = Math.min(24, Math.max(8, Math.floor(normQuote.length * 0.3)));
    const head = normQuote.slice(0, headLen).trim();
    const tail = normQuote.slice(-tailLen).trim();

    const hIdx = normalized.indexOf(head);
    if (hIdx !== -1) {
      const searchWindowEnd = Math.min(
        normalized.length,
        hIdx + Math.ceil(normQuote.length * 1.45) + 20
      );
      const windowSlice = normalized.slice(hIdx, searchWindowEnd);
      const tRel = windowSlice.lastIndexOf(tail);
      if (tRel !== -1) {
        const matchEndNorm = hIdx + tRel + tail.length;
        const coveredLen = matchEndNorm - hIdx;
        const coverage = coveredLen / normQuote.length;
        if (coverage >= 0.75 && coverage <= 1.5) {
          const endIdx = Math.min(matchEndNorm - 1, origIndices.length - 1);
          const bounds = expandToWordBoundary(
            fullText,
            origIndices[hIdx],
            origIndices[endIdx] + 1
          );
          const rects = rangeToNormalizedRects(textLayerEl, entries, bounds.start, bounds.end);
          if (rects.length > 0) return rects;
        }
      }
    }
  }

  // 3. Space-agnostic fallback for PDFs with unusual kerning around math variables
  const compactNormChars: string[] = [];
  const compactOrigIndices: number[] = [];
  for (let i = 0; i < normalized.length; i += 1) {
    if (normalized[i] !== ' ') {
      compactNormChars.push(normalized[i]);
      compactOrigIndices.push(origIndices[i]);
    }
  }
  const compactPage = compactNormChars.join('');
  const compactQuote = normQuote.replace(/\s+/g, '');
  if (compactQuote.length >= 8) {
    const cIdx = compactPage.indexOf(compactQuote);
    if (cIdx !== -1) {
      const endCIdx = Math.min(cIdx + compactQuote.length - 1, compactOrigIndices.length - 1);
      const bounds = expandToWordBoundary(
        fullText,
        compactOrigIndices[cIdx],
        compactOrigIndices[endCIdx] + 1
      );
      const rects = rangeToNormalizedRects(textLayerEl, entries, bounds.start, bounds.end);
      if (rects.length > 0) return rects;
    }
  }

  // Coverage < 75%: fall back cleanly to complete block.bbox region
  return [];
}

/**
 * Find all occurrences of a search query in a rendered PDF.js TextLayer.
 */
export function findAllSearchMatchesInTextLayer(
  textLayerEl: HTMLElement,
  query: string
): NormalizedRect[][] {
  const normQuery = normalizeSearchText(query);
  if (normQuery.length < 1) return [];

  const { fullText, entries } = collectTextNodes(textLayerEl);
  if (!fullText || entries.length === 0) return [];

  const { normalized, origIndices } = buildNormalizedIndexMap(fullText);
  if (!normalized) return [];

  const hits: NormalizedRect[][] = [];
  let pos = 0;
  while (pos < normalized.length) {
    const idx = normalized.indexOf(normQuery, pos);
    if (idx === -1) break;
    const endIdx = Math.min(idx + normQuery.length - 1, origIndices.length - 1);
    const origStart = origIndices[idx];
    const origEnd = origIndices[endIdx] + 1;
    const rects = rangeToNormalizedRects(textLayerEl, entries, origStart, origEnd);
    if (rects.length > 0) {
      hits.push(rects);
    }
    pos = idx + Math.max(1, normQuery.length);
    if (hits.length >= 40) break;
  }

  return hits;
}
