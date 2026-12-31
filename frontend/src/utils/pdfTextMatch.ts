export interface NormalizedRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface FindQuoteOptions {
  /** Optional normalized [x0, y0, x1, y1] region to disambiguate duplicate phrases on the same page. */
  preferredBbox?: [number, number, number, number];
  /**
   * When true (typically for legacy single-line block fragments cut off mid-sentence),
   * expand an incomplete match backward/forward within the same column & paragraph
   * to complete the full sentence.
   */
  expandIncompleteSentence?: boolean;
}

type ColumnKind = 'left' | 'right' | 'full';

interface RectWithCol extends NormalizedRect {
  col: ColumnKind;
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
  '\uFF0C': ',',
  '\u3002': '.',
  '\uFF1B': ';',
  '\uFF1A': ':',
  '\uFF1F': '?',
  '\uFF01': '!',
  '\u3001': ',',
  '\uFF08': '(',
  '\uFF09': ')',
  '\u3010': '[',
  '\u3011': ']',
  '\u300A': '<',
  '\u300B': '>',
  '\u300C': '"',
  '\u300D': '"',
  '\u300E': '"',
  '\u300F': '"',
  '\uFF5E': '~',
  '\u00B7': '.',
  '\u2022': '.',
  '\u2026': '...',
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

const CJK_OR_FULLWIDTH_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/;
const SENTENCE_END_END_RE = /[。！？.!?…][”’"'）)\]】》」』]*$/;
const SENTENCE_END_CHAR_RE = /[。！？!?…]/;

function isCjkOrFullwidth(ch: string | undefined): boolean {
  return Boolean(ch && CJK_OR_FULLWIDTH_RE.test(ch));
}

function stripQuoteWrappers(raw: string): string {
  let s = raw.trim();
  // Strip outer quotation marks commonly added by LLMs around verbatim quotes
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith('“') && s.endsWith('”')) ||
    (s.startsWith("'") && s.endsWith("'")) ||
    (s.startsWith('「') && s.endsWith('」'))
  ) {
    s = s.slice(1, -1).trim();
  }
  // Strip leading/trailing ellipsis artifacts
  s = s.replace(/^(?:\.\.\.|…)+\s*/, '').replace(/\s*(?:\.\.\.|…)+$/, '').trim();
  return s;
}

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

interface RawNodeItem {
  node: Text;
  val: string;
  rect: NormalizedRect;
  col: ColumnKind;
}

interface TextNodeEntry {
  node: Text;
  start: number;
  end: number;
  rect: NormalizedRect;
  col: ColumnKind;
}

function sortNodesInVisualLineOrder(items: RawNodeItem[]): RawNodeItem[] {
  if (items.length <= 1) return items;
  return [...items].sort((a, b) => {
    const lineTol = Math.max(0.008, Math.min(a.rect.height, b.rect.height) * 0.55);
    const aMidY = a.rect.top + a.rect.height * 0.5;
    const bMidY = b.rect.top + b.rect.height * 0.5;
    if (Math.abs(aMidY - bMidY) <= lineTol) {
      return a.rect.left - b.rect.left;
    }
    return a.rect.top - b.rect.top;
  });
}

function sortNodesReadingOrder(items: RawNodeItem[]): RawNodeItem[] {
  if (items.length <= 1) return items;

  const leftCol: RawNodeItem[] = [];
  const rightCol: RawNodeItem[] = [];
  const fullWidth: RawNodeItem[] = [];

  for (const item of items) {
    const x0 = item.rect.left;
    const x1 = item.rect.left + item.rect.width;
    const centerX = 0.5 * (x0 + x1);
    const spansCenter = (x0 < 0.45 && x1 > 0.55) || item.rect.width > 0.56;
    if (spansCenter) {
      item.col = 'full';
      fullWidth.push(item);
    } else if (x1 <= 0.54 && centerX < 0.5) {
      item.col = 'left';
      leftCol.push(item);
    } else if (x0 >= 0.46 && centerX > 0.5) {
      item.col = 'right';
      rightCol.push(item);
    } else {
      item.col = 'full';
      fullWidth.push(item);
    }
  }

  let isTwoColumn = false;
  if (
    leftCol.length >= 4 &&
    rightCol.length >= 4 &&
    leftCol.length + rightCol.length >= fullWidth.length
  ) {
    let lMinY = 1;
    let lMaxY = 0;
    for (const it of leftCol) {
      if (it.rect.top < lMinY) lMinY = it.rect.top;
      const b = it.rect.top + it.rect.height;
      if (b > lMaxY) lMaxY = b;
    }
    let rMinY = 1;
    let rMaxY = 0;
    for (const it of rightCol) {
      if (it.rect.top < rMinY) rMinY = it.rect.top;
      const b = it.rect.top + it.rect.height;
      if (b > rMaxY) rMaxY = b;
    }
    if (Math.min(lMaxY, rMaxY) - Math.max(lMinY, rMinY) > 0.06) {
      isTwoColumn = true;
    }
  }

  if (!isTwoColumn) {
    for (const it of items) {
      it.col = 'full';
    }
    return sortNodesInVisualLineOrder(items);
  }

  const fullSorted = sortNodesInVisualLineOrder(fullWidth);
  const ordered: RawNodeItem[] = [];
  let prevY = -1;

  for (const fw of fullSorted) {
    const fwTop = fw.rect.top;
    const bandLeft = sortNodesInVisualLineOrder(
      leftCol.filter((it) => it.rect.top >= prevY && it.rect.top < fwTop)
    );
    const bandRight = sortNodesInVisualLineOrder(
      rightCol.filter((it) => it.rect.top >= prevY && it.rect.top < fwTop)
    );
    ordered.push(...bandLeft, ...bandRight, fw);
    prevY = Math.max(prevY, fwTop);
  }

  const tailLeft = sortNodesInVisualLineOrder(leftCol.filter((it) => it.rect.top >= prevY));
  const tailRight = sortNodesInVisualLineOrder(rightCol.filter((it) => it.rect.top >= prevY));
  ordered.push(...tailLeft, ...tailRight);

  if (ordered.length !== items.length) {
    const seen = new Set(ordered);
    for (const it of items) {
      if (!seen.has(it)) ordered.push(it);
    }
  }
  return ordered;
}

/**
 * Collect all Text nodes in a PDF.js TextLayer in true adaptive single/two-column
 * visual reading order, avoiding spurious spaces between CJK spans while preserving
 * word boundaries between adjacent Latin/math spans.
 */
function collectTextNodes(container: HTMLElement): {
  fullText: string;
  entries: TextNodeEntry[];
} {
  const containerRect = container.getBoundingClientRect();
  const hasRect = containerRect.width > 0 && containerRect.height > 0;
  const measureRange = hasRect ? document.createRange() : null;

  const rawItems: RawNodeItem[] = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const val = textNode.nodeValue ?? '';
    if (val.length > 0) {
      let rect: NormalizedRect = { left: 0, top: 0, width: 0, height: 0.015 };
      if (measureRange && hasRect) {
        try {
          measureRange.selectNodeContents(textNode);
          const br = measureRange.getBoundingClientRect();
          if (br.width < 0.5 || br.height < 0.5) {
            current = walker.nextNode();
            continue;
          }
          rect = {
            left: Math.max(0, Math.min(1, (br.left - containerRect.left) / containerRect.width)),
            top: Math.max(0, Math.min(1, (br.top - containerRect.top) / containerRect.height)),
            width: Math.max(0.001, Math.min(1, br.width / containerRect.width)),
            height: Math.max(0.005, Math.min(1, br.height / containerRect.height)),
          };
        } catch {
          // Keep default rect fallback
        }
      }
      rawItems.push({ node: textNode, val, rect, col: 'full' });
    }
    current = walker.nextNode();
  }

  const sortedItems = hasRect ? sortNodesReadingOrder(rawItems) : rawItems;

  const entries: TextNodeEntry[] = [];
  const parts: string[] = [];
  let offset = 0;
  let prevLastChar = '';
  let prevEndedWithSpace = true;

  for (const item of sortedItems) {
    const val = item.val;
    const trimmedStartChar = val.trimStart()[0];
    const startsWithSpace = /^\s/.test(val);
    const startsWithClosingPunct = /^[.,;:!?)\]}'"。，；：！？）】》」』、]/.test(val);
    const cjkJoin = isCjkOrFullwidth(prevLastChar) || isCjkOrFullwidth(trimmedStartChar);

    if (!prevEndedWithSpace && !startsWithSpace && !startsWithClosingPunct && !cjkJoin) {
      parts.push(' ');
      offset += 1;
    }

    const start = offset;
    const end = start + val.length;
    entries.push({
      node: item.node,
      start,
      end,
      rect: item.rect,
      col: item.col,
    });
    parts.push(val);
    offset = end;
    prevEndedWithSpace = /\s$/.test(val);
    const trimmedEnd = val.trimEnd();
    if (trimmedEnd.length > 0) {
      prevLastChar = trimmedEnd[trimmedEnd.length - 1];
    }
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

function buildCompactIndexMap(
  normalized: string,
  origIndices: number[]
): {
  compact: string;
  compactOrigIndices: number[];
} {
  const chars: string[] = [];
  const compactOrigIndices: number[] = [];
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === ' ') continue;
    // Skip soft line-wrap hyphens between ASCII letters so hyphenated words match cleanly
    if (
      ch === '-' &&
      i > 0 &&
      i + 1 < normalized.length &&
      /[a-z]/.test(normalized[i - 1]) &&
      (normalized[i + 1] === ' ' || /[a-z]/.test(normalized[i + 1]))
    ) {
      continue;
    }
    chars.push(ch);
    compactOrigIndices.push(origIndices[i]);
  }
  return { compact: chars.join(''), compactOrigIndices };
}

function toCompactQuery(normQuote: string): string {
  return normQuote.replace(/\s+/g, '').replace(/(?<=[a-z])-(?=[a-z])/g, '');
}

/**
 * Expand matched raw character bounds [origStart, origEnd) to full word/symbol
 * boundaries and trailing punctuation so we never clip a final symbol like "V." or "。".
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
  while (end < fullText.length && /[A-Za-z0-9_.\u2019')\]}。！？）”」』】]/.test(fullText[end])) {
    const ch = fullText[end];
    end += 1;
    if (
      ch === '.' ||
      ch === ')' ||
      ch === ']' ||
      ch === '}' ||
      ch === '。' ||
      ch === '！' ||
      ch === '？' ||
      ch === '）' ||
      ch === '”'
    ) {
      break;
    }
  }
  return { start, end };
}

function findEntryIndexForOffset(entries: TextNodeEntry[], offset: number): number {
  for (let i = 0; i < entries.length; i += 1) {
    if (offset < entries[i].end) return i;
  }
  return Math.max(0, entries.length - 1);
}

/**
 * When a legacy single-line block fragment was cut off mid-sentence (e.g. Image 5 p3_b43
 * ending mid-word without punctuation or starting mid-word at a line wrap), expand
 * backward/forward within the same column and same paragraph to complete the sentence.
 */
function expandIncompleteSentenceBounds(
  fullText: string,
  entries: TextNodeEntry[],
  origStart: number,
  origEnd: number
): { start: number; end: number } {
  if (entries.length === 0 || origEnd <= origStart) {
    return { start: origStart, end: origEnd };
  }

  let start = origStart;
  let end = origEnd;

  const startIdx = findEntryIndexForOffset(entries, start);
  const endIdx = findEntryIndexForOffset(entries, Math.max(start, end - 1));
  const anchorEntry = entries[startIdx];
  const anchorCol = anchorEntry.col;

  // Estimate flush-left & typical line height in this column around the anchor
  let colLeft = anchorEntry.rect.left;
  const lineHeights: number[] = [];
  for (let i = Math.max(0, startIdx - 6); i <= Math.min(entries.length - 1, endIdx + 6); i += 1) {
    const e = entries[i];
    if (e.col !== anchorCol) continue;
    if (e.rect.width >= 0.08) {
      colLeft = Math.min(colLeft, e.rect.left);
    }
    lineHeights.push(e.rect.height);
  }
  lineHeights.sort((a, b) => a - b);
  const anchorLineH =
    lineHeights.length > 0 ? lineHeights[Math.floor(lineHeights.length / 2)] : Math.max(anchorEntry.rect.height, 0.015);
  const maxParaLineGap = Math.max(anchorLineH * 1.45, 0.022);
  const indentThresh = Math.max(anchorLineH * 1.05, 0.018);

  const isSameParagraphTransition = (upper: TextNodeEntry, lower: TextNodeEntry): boolean => {
    if (upper.col !== lower.col) return false;
    const upperBottom = upper.rect.top + upper.rect.height;
    const vGap = lower.rect.top - upperBottom;
    // Same visual line (horizontal continuation)
    const sameVisualLine =
      Math.abs(upper.rect.top + upper.rect.height * 0.5 - (lower.rect.top + lower.rect.height * 0.5)) <=
      Math.max(anchorLineH * 0.55, 0.008);
    if (sameVisualLine) {
      return lower.rect.left >= upper.rect.left - 0.02;
    }
    // New visual line below: reject upward jumps or large vertical paragraph breaks
    if (vGap < -anchorLineH * 0.45 || vGap > maxParaLineGap) return false;
    // Reject new indented paragraph starts (e.g. Chinese 2-char first-line indent)
    const lowerIndented = lower.rect.left - colLeft >= indentThresh && lower.rect.left - upper.rect.left >= indentThresh * 0.85;
    if (lowerIndented) return false;
    return true;
  };

  const matchedText = fullText.slice(start, end).trim();
  const endsComplete = SENTENCE_END_END_RE.test(matchedText);

  // 1. Forward completion if cut off mid-sentence
  if (!endsComplete) {
    let curEnd = end;
    let prevEntry = entries[endIdx];
    let linesAdded = 0;
    let charsAdded = 0;
    const maxForwardChars = 240;
    const maxForwardLines = 4;

    // First scan remaining text inside endIdx itself, then subsequent entries
    for (let idx = endIdx; idx < entries.length; idx += 1) {
      const entry = entries[idx];
      if (idx > endIdx) {
        if (!isSameParagraphTransition(prevEntry, entry)) break;
        const sameVisualLine =
          Math.abs(
            prevEntry.rect.top + prevEntry.rect.height * 0.5 - (entry.rect.top + entry.rect.height * 0.5)
          ) <= Math.max(anchorLineH * 0.55, 0.008);
        if (!sameVisualLine) {
          linesAdded += 1;
          if (linesAdded > maxForwardLines) break;
        }
        prevEntry = entry;
      }

      const segStart = Math.max(curEnd, entry.start);
      const segEnd = entry.end;
      if (segEnd <= segStart) continue;

      let stoppedAtPunct = false;
      for (let pos = segStart; pos < segEnd; pos += 1) {
        const ch = fullText[pos];
        curEnd = pos + 1;
        charsAdded += 1;
        const isAsciiPeriodEnd =
          ch === '.' &&
          (pos + 1 >= fullText.length ||
            /[\s"'”’）)\]]/.test(fullText[pos + 1]) ||
            isCjkOrFullwidth(fullText[pos + 1])) &&
          !(pos > 0 && /\d/.test(fullText[pos - 1]) && pos + 1 < fullText.length && /\d/.test(fullText[pos + 1]));

        if (SENTENCE_END_CHAR_RE.test(ch) || isAsciiPeriodEnd) {
          // Include immediate closing quotes/parens
          while (curEnd < segEnd && /[”’"'）)\]】》」』]/.test(fullText[curEnd])) {
            curEnd += 1;
          }
          stoppedAtPunct = true;
          break;
        }
        if (charsAdded >= maxForwardChars) {
          stoppedAtPunct = true;
          break;
        }
      }
      if (stoppedAtPunct) break;
    }

    if (curEnd > end) {
      end = curEnd;
    }
  }

  // 2. Backward completion ONLY if the match starts right at the beginning of a non-indented
  //    line and the immediately preceding line in the same paragraph did NOT end a sentence
  //    (e.g. Image 5: "响效应概念之间的关系存疑..." where "影" was at the end of the prior line).
  const isAtLineStart = start - anchorEntry.start <= 1;
  const anchorIndented = anchorEntry.rect.left - colLeft >= indentThresh;
  if (isAtLineStart && !anchorIndented && startIdx > 0) {
    const prevImmediate = entries[startIdx - 1];
    const prevImmediateText = fullText.slice(prevImmediate.start, prevImmediate.end).trimEnd();
    const prevEndedSentence =
      !prevImmediateText ||
      SENTENCE_END_END_RE.test(prevImmediateText) ||
      /[：:]$/.test(prevImmediateText);

    if (!prevEndedSentence && isSameParagraphTransition(prevImmediate, anchorEntry)) {
      let curStart = start;
      let nextEntry = anchorEntry;
      let linesBack = 0;
      let charsBack = 0;
      const maxBackChars = 150;
      const maxBackLines = 3;

      for (let idx = startIdx - 1; idx >= 0; idx -= 1) {
        const entry = entries[idx];
        if (!isSameParagraphTransition(entry, nextEntry)) break;
        const sameVisualLine =
          Math.abs(
            entry.rect.top + entry.rect.height * 0.5 - (nextEntry.rect.top + nextEntry.rect.height * 0.5)
          ) <= Math.max(anchorLineH * 0.55, 0.008);
        if (!sameVisualLine) {
          linesBack += 1;
          if (linesBack > maxBackLines) break;
        }
        nextEntry = entry;

        let foundBoundary = false;
        for (let pos = entry.end - 1; pos >= entry.start; pos -= 1) {
          const ch = fullText[pos];
          const isAsciiPeriodBoundary =
            ch === '.' &&
            pos + 1 < fullText.length &&
            /[\s"'”’）)\]]/.test(fullText[pos + 1]) &&
            !(pos > 0 && /\d/.test(fullText[pos - 1]) && pos + 1 < fullText.length && /\d/.test(fullText[pos + 1]));
          if (SENTENCE_END_CHAR_RE.test(ch) || isAsciiPeriodBoundary) {
            let candidate = pos + 1;
            while (candidate < curStart && /[\s”’"'）)\]】》」』]/.test(fullText[candidate])) {
              candidate += 1;
            }
            curStart = candidate;
            foundBoundary = true;
            break;
          }
          curStart = pos;
          charsBack += 1;
          if (charsBack >= maxBackChars) {
            foundBoundary = true;
            break;
          }
        }
        if (foundBoundary) break;
        // Stop cleanly if we reached the indented first line of this paragraph
        if (entry.rect.left - colLeft >= indentThresh) {
          curStart = entry.start;
          break;
        }
      }

      if (curStart < start) {
        start = curStart;
      }
    }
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

  const containerRect = container.getBoundingClientRect();
  if (containerRect.width <= 0 || containerRect.height <= 0) return [];

  // Subtle horizontal/vertical padding; vertical overlaps between tight lines are trimmed below
  const padX = 2 / containerRect.width;
  const padY = 0.7 / containerRect.height;

  const rects: RectWithCol[] = [];
  const range = document.createRange();

  for (const entry of entries) {
    if (entry.end <= origStart) continue;
    if (entry.start >= origEnd) break;

    const localStart = Math.max(0, Math.min(entry.node.length, origStart - entry.start));
    const localEnd = Math.max(0, Math.min(entry.node.length, origEnd - entry.start));
    if (localEnd <= localStart) continue;

    try {
      range.setStart(entry.node, localStart);
      range.setEnd(entry.node, localEnd);
      const rawRects = Array.from(range.getClientRects());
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
          height: Math.max(0.006, Math.min(1 - clampedTop, height)),
          col: entry.col,
        });
      }
    } catch {
      continue;
    }
  }

  return mergeAdjacentLineRects(rects);
}

/**
 * Trim vertical overlaps between consecutive same-column line highlight rects
 * so tight single-spaced academic PDFs (e.g. LaTeX/IEEE/JAIR) render crisp,
 * non-overlapping highlighter bars with a clean hairline gap.
 */
export function deoverlapVerticalLineRects<T extends NormalizedRect>(
  rects: T[],
  minGap = 0.0012
): T[] {
  if (rects.length <= 1) return rects.map((r) => ({ ...r }));

  const out = rects.map((r) => ({ ...r }));
  for (let i = 1; i < out.length; i += 1) {
    const prev = out[i - 1];
    const cur = out[i];

    // If col metadata exists, only de-overlap lines in the same column
    const prevCol = (prev as Partial<RectWithCol>).col;
    const curCol = (cur as Partial<RectWithCol>).col;
    if (prevCol && curCol && prevCol !== curCol) continue;

    // Require horizontal overlap (same visual column stack) and downward progression
    const horizOverlap =
      Math.min(prev.left + prev.width, cur.left + cur.width) - Math.max(prev.left, cur.left);
    if (horizOverlap <= 0) continue;

    const prevMidY = prev.top + prev.height * 0.5;
    const curMidY = cur.top + cur.height * 0.5;
    if (curMidY <= prevMidY) continue;

    const prevBottom = prev.top + prev.height;
    if (prevBottom > cur.top - minGap) {
      const mid = 0.5 * (prevBottom + cur.top);
      const halfGap = minGap * 0.5;
      const newPrevBottom = Math.max(prev.top + 0.004, mid - halfGap);
      const curBottom = cur.top + cur.height;
      const newCurTop = Math.min(curBottom - 0.004, Math.max(newPrevBottom + minGap * 0.5, mid + halfGap));

      prev.height = Math.max(0.004, newPrevBottom - prev.top);
      cur.top = newCurTop;
      cur.height = Math.max(0.004, curBottom - newCurTop);
    }
  }
  return out;
}

function mergeAdjacentLineRects(rects: RectWithCol[]): NormalizedRect[] {
  if (rects.length <= 1) {
    return rects.map(({ left, top, width, height }) => ({ left, top, width, height }));
  }

  const colOrder: Record<ColumnKind, number> = { left: 0, right: 1, full: 2 };
  const sorted = [...rects].sort((a, b) => {
    if (a.col !== b.col) return colOrder[a.col] - colOrder[b.col];
    const lineTol = Math.max(0.007, Math.min(a.height, b.height) * 0.48);
    const aMidY = a.top + a.height * 0.5;
    const bMidY = b.top + b.height * 0.5;
    if (Math.abs(aMidY - bMidY) <= lineTol) return a.left - b.left;
    return a.top - b.top;
  });

  const merged: RectWithCol[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    const prev = merged[merged.length - 1];
    const sameCol = cur.col === prev.col;
    const prevMidY = prev.top + prev.height * 0.5;
    const curMidY = cur.top + cur.height * 0.5;
    const minH = Math.min(prev.height, cur.height);
    const sameLine =
      Math.abs(curMidY - prevMidY) <= Math.max(0.007, minH * 0.48) &&
      Math.abs(cur.height - prev.height) < Math.max(0.016, minH * 0.8);
    const closeHorizontally = cur.left <= prev.left + prev.width + 0.03;

    if (sameCol && sameLine && closeHorizontally) {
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

  // Eliminate vertical overlap between consecutive lines in the same column
  const clean = deoverlapVerticalLineRects(merged);
  return clean.map(({ left, top, width, height }) => ({ left, top, width, height }));
}

function scoreSpanProximity(
  entries: TextNodeEntry[],
  origStart: number,
  origEnd: number,
  preferredBbox?: [number, number, number, number]
): number {
  if (!preferredBbox) return 0;
  const [px0, py0, px1, py1] = preferredBbox;
  const pCx = 0.5 * (px0 + px1);
  const pCy = 0.5 * (py0 + py1);

  const startIdx = findEntryIndexForOffset(entries, origStart);
  const endIdx = findEntryIndexForOffset(entries, Math.max(origStart, origEnd - 1));
  const r1 = entries[startIdx]?.rect;
  const r2 = entries[endIdx]?.rect;
  if (!r1 || !r2) return 10;

  const mCx = 0.5 * (r1.left + r2.left + r2.width);
  const mCy = 0.5 * (r1.top + r2.top + r2.height);

  // Strongly penalize opposite-column matches when preferredBbox is clearly in one column
  const prefInLeft = px1 <= 0.55 && pCx < 0.5;
  const prefInRight = px0 >= 0.45 && pCx > 0.5;
  let colPenalty = 0;
  if (prefInLeft && mCx > 0.52) colPenalty = 2.0;
  if (prefInRight && mCx < 0.48) colPenalty = 2.0;

  return colPenalty + Math.abs(mCy - pCy) * 1.5 + Math.abs(mCx - pCx) * 0.6;
}

function pickBestSpan(
  spans: Array<{ start: number; end: number }>,
  entries: TextNodeEntry[],
  preferredBbox?: [number, number, number, number]
): { start: number; end: number } | null {
  if (spans.length === 0) return null;
  if (spans.length === 1 || !preferredBbox) return spans[0];
  let best = spans[0];
  let bestScore = scoreSpanProximity(entries, best.start, best.end, preferredBbox);
  for (let i = 1; i < spans.length; i += 1) {
    const sc = scoreSpanProximity(entries, spans[i].start, spans[i].end, preferredBbox);
    if (sc < bestScore) {
      bestScore = sc;
      best = spans[i];
    }
  }
  return best;
}

function findAllSubstringIndices(haystack: string, needle: string, maxHits = 12): number[] {
  if (!needle) return [];
  const hits: number[] = [];
  let pos = 0;
  while (pos < haystack.length && hits.length < maxHits) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    hits.push(idx);
    pos = idx + Math.max(1, Math.min(needle.length, 4));
  }
  return hits;
}

/**
 * Find phrase-level / multi-line normalized highlight rects inside a rendered PDF.js
 * TextLayer for a given quote string.
 * - Sorts PDF.js spans into true single/two-column reading order (never bleeds across columns)
 * - Handles CJK & full-width punctuation seamlessly without space-splitting failures
 * - Handles italic math variables & English line-wrap hyphenation across lines
 * - Renders tight per-line highlight boxes for EVERY covered line
 * - Supports preferredBbox disambiguation and optional legacy incomplete-sentence expansion
 */
export function findQuoteRectsInTextLayer(
  textLayerEl: HTMLElement,
  quote: string,
  options?: FindQuoteOptions
): NormalizedRect[] {
  const cleanedQuote = stripQuoteWrappers(quote);
  const normQuote = normalizeSearchText(cleanedQuote);
  const compactQuote = toCompactQuery(normQuote);
  if (compactQuote.length < 3) return [];

  const { fullText, entries } = collectTextNodes(textLayerEl);
  if (!fullText || entries.length === 0) return [];

  const { normalized, origIndices } = buildNormalizedIndexMap(fullText);
  if (!normalized) return [];

  const { compact: compactPage, compactOrigIndices } = buildCompactIndexMap(
    normalized,
    origIndices
  );

  const finalizeMatch = (rawStart: number, rawEnd: number): NormalizedRect[] => {
    let bounds = expandToWordBoundary(fullText, rawStart, rawEnd);
    if (options?.expandIncompleteSentence) {
      bounds = expandIncompleteSentenceBounds(fullText, entries, bounds.start, bounds.end);
    }
    return rangeToNormalizedRects(textLayerEl, entries, bounds.start, bounds.end);
  };

  // 1. Direct exact normalized match (100% coverage)
  if (normQuote.length >= 4) {
    const exactHits = findAllSubstringIndices(normalized, normQuote);
    if (exactHits.length > 0) {
      const spans = exactHits.map((idx) => {
        const endIdx = Math.min(idx + normQuote.length - 1, origIndices.length - 1);
        return { start: origIndices[idx], end: origIndices[endIdx] + 1 };
      });
      const best = pickBestSpan(spans, entries, options?.preferredBbox);
      if (best) {
        const rects = finalizeMatch(best.start, best.end);
        if (rects.length > 0) return rects;
      }
    }
  }

  // 2. Space- and hyphen-agnostic compact exact match (crucial for CJK multi-line quotes & PDF kerning)
  if (compactQuote.length >= 4) {
    const compactHits = findAllSubstringIndices(compactPage, compactQuote);
    if (compactHits.length > 0) {
      const spans = compactHits.map((cIdx) => {
        const endCIdx = Math.min(cIdx + compactQuote.length - 1, compactOrigIndices.length - 1);
        return { start: compactOrigIndices[cIdx], end: compactOrigIndices[endCIdx] + 1 };
      });
      const best = pickBestSpan(spans, entries, options?.preferredBbox);
      if (best) {
        const rects = finalizeMatch(best.start, best.end);
        if (rects.length > 0) return rects;
      }
    }
  }

  // 3. Anchor head + tail span match on compactPage (works for BOTH CJK and English!)
  if (compactQuote.length >= 10) {
    const anchorAttempts: Array<[number, number]> = [
      [
        Math.min(22, Math.max(6, Math.floor(compactQuote.length * 0.32))),
        Math.min(20, Math.max(6, Math.floor(compactQuote.length * 0.28))),
      ],
      [
        Math.min(12, Math.max(5, Math.floor(compactQuote.length * 0.2))),
        Math.min(12, Math.max(5, Math.floor(compactQuote.length * 0.18))),
      ],
    ];

    for (const [headLen, tailLen] of anchorAttempts) {
      if (headLen + tailLen > compactQuote.length) continue;
      const head = compactQuote.slice(0, headLen);
      const tail = compactQuote.slice(-tailLen);
      const headHits = findAllSubstringIndices(compactPage, head, 16);
      const candidateSpans: Array<{ start: number; end: number }> = [];

      for (const hIdx of headHits) {
        const windowEnd = Math.min(
          compactPage.length,
          hIdx + Math.ceil(compactQuote.length * 1.5) + 28
        );
        const windowSlice = compactPage.slice(hIdx, windowEnd);
        const tRel = windowSlice.lastIndexOf(tail);
        if (tRel === -1) continue;
        const matchEndCompact = hIdx + tRel + tail.length;
        const coveredLen = matchEndCompact - hIdx;
        const coverage = coveredLen / compactQuote.length;
        if (coverage >= 0.65 && coverage <= 1.55) {
          const endCIdx = Math.min(matchEndCompact - 1, compactOrigIndices.length - 1);
          candidateSpans.push({
            start: compactOrigIndices[hIdx],
            end: compactOrigIndices[endCIdx] + 1,
          });
        }
      }

      if (candidateSpans.length > 0) {
        const best = pickBestSpan(candidateSpans, entries, options?.preferredBbox);
        if (best) {
          const rects = finalizeMatch(best.start, best.end);
          if (rects.length > 0) return rects;
        }
      }
    }
  }

  // 4. Ellipsis-separated quote match (e.g., LLM elided middle with "..." or "…")
  const ellipsisParts = cleanedQuote
    .split(/(?:\.\.\.|…)+/)
    .map((seg) => toCompactQuery(normalizeSearchText(seg)))
    .filter((seg) => seg.length >= 6);
  if (ellipsisParts.length >= 2) {
    const firstPart = ellipsisParts[0];
    const lastPart = ellipsisParts[ellipsisParts.length - 1];
    const headHits = findAllSubstringIndices(compactPage, firstPart, 10);
    const candidateSpans: Array<{ start: number; end: number }> = [];
    for (const hIdx of headHits) {
      const windowEnd = Math.min(compactPage.length, hIdx + 480);
      const tRel = compactPage.slice(hIdx + firstPart.length, windowEnd).indexOf(lastPart);
      if (tRel === -1) continue;
      const matchEndCompact = hIdx + firstPart.length + tRel + lastPart.length;
      const endCIdx = Math.min(matchEndCompact - 1, compactOrigIndices.length - 1);
      candidateSpans.push({
        start: compactOrigIndices[hIdx],
        end: compactOrigIndices[endCIdx] + 1,
      });
    }
    if (candidateSpans.length > 0) {
      const best = pickBestSpan(candidateSpans, entries, options?.preferredBbox);
      if (best) {
        const rects = finalizeMatch(best.start, best.end);
        if (rects.length > 0) return rects;
      }
    }
  }

  // 5. Long-quote prefix fallback (>= 18 compact chars, e.g., clipped tail or minor trailing mismatch)
  if (compactQuote.length >= 20) {
    const prefixLen = Math.min(48, Math.floor(compactQuote.length * 0.72));
    if (prefixLen >= 14) {
      const prefix = compactQuote.slice(0, prefixLen);
      const pHits = findAllSubstringIndices(compactPage, prefix, 10);
      if (pHits.length > 0) {
        const spans = pHits.map((cIdx) => {
          const endCIdx = Math.min(cIdx + prefix.length - 1, compactOrigIndices.length - 1);
          return { start: compactOrigIndices[cIdx], end: compactOrigIndices[endCIdx] + 1 };
        });
        const best = pickBestSpan(spans, entries, options?.preferredBbox);
        if (best) {
          const rects = finalizeMatch(best.start, best.end);
          if (rects.length > 0) return rects;
        }
      }
    }
  }

  // No high-confidence match: fall back cleanly to block line_bboxes / bbox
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

  if (hits.length === 0) {
    // CJK/kerning fallback for in-document Ctrl+F search
    const compactQuery = toCompactQuery(normQuery);
    if (compactQuery.length >= 2) {
      const { compact: compactPage, compactOrigIndices } = buildCompactIndexMap(
        normalized,
        origIndices
      );
      let cPos = 0;
      while (cPos < compactPage.length) {
        const cIdx = compactPage.indexOf(compactQuery, cPos);
        if (cIdx === -1) break;
        const endCIdx = Math.min(cIdx + compactQuery.length - 1, compactOrigIndices.length - 1);
        const rects = rangeToNormalizedRects(
          textLayerEl,
          entries,
          compactOrigIndices[cIdx],
          compactOrigIndices[endCIdx] + 1
        );
        if (rects.length > 0) {
          hits.push(rects);
        }
        cPos = cIdx + Math.max(1, compactQuery.length);
        if (hits.length >= 40) break;
      }
    }
  }

  return hits;
}

export interface PdfSelectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ExtractedPdfSelection {
  text: string;
  rects: PdfSelectionRect[];
  boundingRect: DOMRect | null;
  didSnapBoundary: boolean;
}

const ASCII_WORD_CHAR_RE = /[A-Za-z0-9]/;

const SELECTION_LIGATURE_MAP: Record<string, string> = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'st',
  '\uFB06': 'st',
  '\u00A0': ' ',
  '\u00AD': '',
};

function normalizeSelectionFragment(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    out += SELECTION_LIGATURE_MAP[ch] ?? ch;
  }
  return out;
}

function isAsciiWordChar(ch: string | undefined): boolean {
  return Boolean(ch && ASCII_WORD_CHAR_RE.test(ch));
}

function shouldSnapClippedWordPart(
  missingLen: number,
  selectedLen: number,
  hasMultipleWords: boolean
): boolean {
  if (missingLen <= 0 || selectedLen <= 0) return false;
  if (missingLen <= 2 && selectedLen >= 2) return true;
  if (missingLen <= 3 && selectedLen >= 3) return true;
  if (hasMultipleWords && missingLen <= 4 && selectedLen >= missingLen) return true;
  return false;
}

function measureTextNodeRect(node: Text, helperRange: Range): DOMRect | null {
  try {
    helperRange.selectNodeContents(node);
    const rect = helperRange.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) return null;
    return rect;
  } catch {
    return null;
  }
}

function areHorizontallyAdjacentSameLine(
  leftRect: DOMRect | null,
  rightRect: DOMRect | null
): boolean {
  if (!leftRect || !rightRect) return false;
  const minH = Math.max(4, Math.min(leftRect.height, rightRect.height));
  const leftMidY = leftRect.top + leftRect.height * 0.5;
  const rightMidY = rightRect.top + rightRect.height * 0.5;
  if (Math.abs(leftMidY - rightMidY) > Math.max(4, minH * 0.6)) return false;
  const gap = rightRect.left - leftRect.right;
  return gap >= -minH * 0.35 && gap <= Math.max(2.5, minH * 0.18);
}

/**
 * Extract clean, complete selected text and normalized page rects from a live
 * browser Selection inside a PDF.js v4 TextLayer.
 *
 * Root-cause fix for PDF.js TextLayer selection truncation (e.g. highlighting
 * "prolonged duration" visually while the DOM range stops 1 char early at
 * "prolonged duratio" due to font-metric / scaleX glyph drift or kerning span
 * splits):
 * - Detects mid-ASCII-word truncation at start/end boundaries (both within a
 *   single Text node and across abutting same-line kerning spans) and snaps
 *   the range cleanly to the complete word boundary.
 * - Updates the active Selection range when a boundary clip is repaired so
 *   Ctrl+C, context menu actions, AI explain/translate, and saved highlights
 *   all receive the complete text.
 * - Reconstructs text across spans using visual geometry (preserving spaces
 *   between separate words without injecting spaces inside CJK text) and
 *   normalizes PDF ligatures.
 * - Returns normalized 0..1 page rects ready for annotation persistence.
 */
export function extractPdfSelection(
  selection: Selection,
  pageEl: HTMLElement,
  textLayerEl: HTMLElement,
  options?: { syncLiveSelection?: boolean }
): ExtractedPdfSelection | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }

  const range = selection.getRangeAt(0);
  const textNodes: Text[] = [];
  const walker = document.createTreeWalker(textLayerEl, NodeFilter.SHOW_TEXT);
  let cur = walker.nextNode();
  while (cur) {
    const tn = cur as Text;
    if ((tn.nodeValue ?? '').length > 0) {
      textNodes.push(tn);
    }
    cur = walker.nextNode();
  }
  if (textNodes.length === 0) return null;

  const helperRange = document.createRange();
  const initialSlices: Array<{ idx: number; start: number; end: number }> = [];

  for (let i = 0; i < textNodes.length; i += 1) {
    const node = textNodes[i];
    const len = node.length;
    if (len === 0) continue;

    let localStart = 0;
    let localEnd = len;

    if (node === range.startContainer && node === range.endContainer) {
      localStart = Math.max(0, Math.min(len, range.startOffset));
      localEnd = Math.max(0, Math.min(len, range.endOffset));
    } else if (node === range.startContainer) {
      localStart = Math.max(0, Math.min(len, range.startOffset));
      localEnd = len;
    } else if (node === range.endContainer) {
      localStart = 0;
      localEnd = Math.max(0, Math.min(len, range.endOffset));
    } else {
      try {
        if (!range.intersectsNode(node)) continue;
        helperRange.selectNodeContents(node);
        const startsBeforeNodeEnd =
          range.compareBoundaryPoints(Range.START_TO_END, helperRange) > 0;
        const endsAfterNodeStart =
          range.compareBoundaryPoints(Range.END_TO_START, helperRange) < 0;
        if (!startsBeforeNodeEnd || !endsAfterNodeStart) continue;
      } catch {
        continue;
      }
    }

    if (localEnd > localStart) {
      initialSlices.push({ idx: i, start: localStart, end: localEnd });
    }
  }

  if (initialSlices.length === 0) return null;

  let startIdx = initialSlices[0].idx;
  let startOffset = initialSlices[0].start;
  let endIdx = initialSlices[initialSlices.length - 1].idx;
  let endOffset = initialSlices[initialSlices.length - 1].end;

  const rawSelectedPreview = initialSlices
    .map((s) => (textNodes[s.idx].nodeValue ?? '').slice(s.start, s.end))
    .join('');
  const hasMultipleWords = /\s/.test(rawSelectedPreview.trim());
  const rangeEndsInThisPage = textLayerEl.contains(range.endContainer);
  const rangeStartsInThisPage = textLayerEl.contains(range.startContainer);

  let didSnapBoundary = false;

  // 1. Repair clipped END boundary (e.g. "prolonged duratio|n")
  if (rangeEndsInThisPage) {
    const endNode = textNodes[endIdx];
    const endVal = endNode.nodeValue ?? '';
    const minPosInEnd = startIdx === endIdx ? startOffset : 0;

    // Count selected ASCII word chars immediately preceding endOffset
    let selectedTailWordLen = 0;
    let p = endOffset - 1;
    while (p >= minPosInEnd && isAsciiWordChar(endVal[p])) {
      selectedTailWordLen += 1;
      p -= 1;
    }
    // If the word spans across an abutting preceding span on the same line, include its tail length
    if (p < 0 && endIdx > startIdx) {
      const prevNode = textNodes[endIdx - 1];
      const prevVal = prevNode.nodeValue ?? '';
      if (
        areHorizontallyAdjacentSameLine(
          measureTextNodeRect(prevNode, helperRange),
          measureTextNodeRect(endNode, helperRange)
        )
      ) {
        const minPosInPrev = startIdx === endIdx - 1 ? startOffset : 0;
        let pp = prevVal.length - 1;
        while (pp >= minPosInPrev && isAsciiWordChar(prevVal[pp])) {
          selectedTailWordLen += 1;
          pp -= 1;
        }
      }
    }

    if (selectedTailWordLen > 0) {
      if (endOffset < endVal.length && isAsciiWordChar(endVal[endOffset])) {
        let remLen = 0;
        while (
          endOffset + remLen < endVal.length &&
          isAsciiWordChar(endVal[endOffset + remLen])
        ) {
          remLen += 1;
        }
        // Check if remaining word also spills into an immediately abutting sibling span
        let spillNodeIdx = endIdx;
        let spillOffset = endOffset + remLen;
        let totalRemLen = remLen;
        if (spillOffset === endVal.length && endIdx + 1 < textNodes.length) {
          const nextNode = textNodes[endIdx + 1];
          const nextVal = nextNode.nodeValue ?? '';
          if (
            isAsciiWordChar(nextVal[0]) &&
            areHorizontallyAdjacentSameLine(
              measureTextNodeRect(endNode, helperRange),
              measureTextNodeRect(nextNode, helperRange)
            )
          ) {
            let nextRem = 0;
            while (nextRem < nextVal.length && isAsciiWordChar(nextVal[nextRem])) {
              nextRem += 1;
            }
            if (nextRem > 0) {
              spillNodeIdx = endIdx + 1;
              spillOffset = nextRem;
              totalRemLen += nextRem;
            }
          }
        }
        if (shouldSnapClippedWordPart(totalRemLen, selectedTailWordLen, hasMultipleWords)) {
          endIdx = spillNodeIdx;
          endOffset = spillOffset;
          didSnapBoundary = true;
        }
      } else if (endOffset === endVal.length && endIdx + 1 < textNodes.length) {
        const nextNode = textNodes[endIdx + 1];
        const nextVal = nextNode.nodeValue ?? '';
        if (
          isAsciiWordChar(nextVal[0]) &&
          areHorizontallyAdjacentSameLine(
            measureTextNodeRect(endNode, helperRange),
            measureTextNodeRect(nextNode, helperRange)
          )
        ) {
          let remLen = 0;
          while (remLen < nextVal.length && isAsciiWordChar(nextVal[remLen])) {
            remLen += 1;
          }
          if (shouldSnapClippedWordPart(remLen, selectedTailWordLen, hasMultipleWords)) {
            endIdx = endIdx + 1;
            endOffset = remLen;
            didSnapBoundary = true;
          }
        }
      }
    }
  }

  // 2. Repair clipped START boundary (e.g. "p|rolonged duration")
  if (rangeStartsInThisPage) {
    const startNode = textNodes[startIdx];
    const startVal = startNode.nodeValue ?? '';
    const maxPosInStart = startIdx === endIdx ? endOffset : startVal.length;

    let selectedHeadWordLen = 0;
    let q = startOffset;
    while (q < maxPosInStart && isAsciiWordChar(startVal[q])) {
      selectedHeadWordLen += 1;
      q += 1;
    }
    if (q === startVal.length && startIdx < endIdx) {
      const nextNode = textNodes[startIdx + 1];
      const nextVal = nextNode.nodeValue ?? '';
      if (
        areHorizontallyAdjacentSameLine(
          measureTextNodeRect(startNode, helperRange),
          measureTextNodeRect(nextNode, helperRange)
        )
      ) {
        const maxPosInNext = startIdx + 1 === endIdx ? endOffset : nextVal.length;
        let qq = 0;
        while (qq < maxPosInNext && isAsciiWordChar(nextVal[qq])) {
          selectedHeadWordLen += 1;
          qq += 1;
        }
      }
    }

    if (selectedHeadWordLen > 0) {
      if (startOffset > 0 && isAsciiWordChar(startVal[startOffset - 1])) {
        let missingLen = 0;
        while (
          startOffset - missingLen - 1 >= 0 &&
          isAsciiWordChar(startVal[startOffset - missingLen - 1])
        ) {
          missingLen += 1;
        }
        if (shouldSnapClippedWordPart(missingLen, selectedHeadWordLen, hasMultipleWords)) {
          startOffset -= missingLen;
          didSnapBoundary = true;
        }
      } else if (startOffset === 0 && startIdx > 0) {
        const prevNode = textNodes[startIdx - 1];
        const prevVal = prevNode.nodeValue ?? '';
        if (
          prevVal.length > 0 &&
          isAsciiWordChar(prevVal[prevVal.length - 1]) &&
          areHorizontallyAdjacentSameLine(
            measureTextNodeRect(prevNode, helperRange),
            measureTextNodeRect(startNode, helperRange)
          )
        ) {
          let missingLen = 0;
          while (
            prevVal.length - missingLen - 1 >= 0 &&
            isAsciiWordChar(prevVal[prevVal.length - missingLen - 1])
          ) {
            missingLen += 1;
          }
          if (shouldSnapClippedWordPart(missingLen, selectedHeadWordLen, hasMultipleWords)) {
            startIdx = startIdx - 1;
            startOffset = prevVal.length - missingLen;
            didSnapBoundary = true;
          }
        }
      }
    }
  }

  // Optionally update live browser Selection when a boundary clip was repaired
  if (
    didSnapBoundary &&
    rangeStartsInThisPage &&
    rangeEndsInThisPage &&
    options?.syncLiveSelection !== false
  ) {
    try {
      const snappedRange = document.createRange();
      snappedRange.setStart(textNodes[startIdx], startOffset);
      snappedRange.setEnd(textNodes[endIdx], endOffset);
      selection.removeAllRanges();
      selection.addRange(snappedRange);
    } catch {
      // Ignore if browser rejects selection update
    }
  }

  // 3. Reconstruct clean text & normalized rects across [startIdx .. endIdx]
  const pageRect = pageEl.getBoundingClientRect();
  const hasPageRect = pageRect.width > 0 && pageRect.height > 0;
  const rawRects: RectWithCol[] = [];
  const textParts: string[] = [];
  let prevRect: DOMRect | null = null;
  let prevText = '';
  let minLeft = Infinity;
  let minTop = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;

  for (let i = startIdx; i <= endIdx; i += 1) {
    const node = textNodes[i];
    const val = node.nodeValue ?? '';
    const ls = i === startIdx ? startOffset : 0;
    const le = i === endIdx ? endOffset : val.length;
    if (le <= ls) continue;

    const piece = normalizeSelectionFragment(val.slice(ls, le));
    if (!piece) continue;

    let sliceRect: DOMRect | null = null;
    try {
      helperRange.setStart(node, ls);
      helperRange.setEnd(node, le);
      const clientRects = Array.from(helperRange.getClientRects()).filter(
        (r) => r.width >= 0.5 && r.height >= 0.5
      );
      if (clientRects.length > 0) {
        sliceRect = clientRects[0];
        for (const cr of clientRects) {
          if (cr.left < minLeft) minLeft = cr.left;
          if (cr.top < minTop) minTop = cr.top;
          if (cr.right > maxRight) maxRight = cr.right;
          if (cr.bottom > maxBottom) maxBottom = cr.bottom;

          if (hasPageRect) {
            const clampedLeft = Math.max(0, Math.min(1, (cr.left - pageRect.left) / pageRect.width));
            const clampedTop = Math.max(0, Math.min(1, (cr.top - pageRect.top) / pageRect.height));
            const width = Math.max(0.004, Math.min(1 - clampedLeft, cr.width / pageRect.width));
            const height = Math.max(0.006, Math.min(1 - clampedTop, cr.height / pageRect.height));
            const cx = clampedLeft + width * 0.5;
            const col: ColumnKind =
              width > 0.56 ? 'full' : cx < 0.48 ? 'left' : cx > 0.52 ? 'right' : 'full';
            rawRects.push({
              left: clampedLeft,
              top: clampedTop,
              width,
              height,
              col,
            });
          }
        }
      }
    } catch {
      // Continue text extraction even if geometry measurement throws
    }

    if (prevText) {
      const prevEndsSpace = /\s$/.test(prevText);
      const curStartsSpace = /^\s/.test(piece);
      if (!prevEndsSpace && !curStartsSpace) {
        const prevLastChar = prevText[prevText.length - 1];
        const curFirstChar = piece[0];
        const cjkJoin = isCjkOrFullwidth(prevLastChar) || isCjkOrFullwidth(curFirstChar);

        if (prevRect && sliceRect) {
          const minH = Math.max(4, Math.min(prevRect.height, sliceRect.height));
          const prevMidY = prevRect.top + prevRect.height * 0.5;
          const curMidY = sliceRect.top + sliceRect.height * 0.5;
          const sameLine = Math.abs(prevMidY - curMidY) <= Math.max(4, minH * 0.6);

          if (sameLine) {
            const gap = sliceRect.left - prevRect.right;
            if (!cjkJoin && gap > Math.max(2, minH * 0.18)) {
              textParts.push(' ');
            }
          } else {
            // Different visual line
            const hyphenWrap = /[A-Za-z]-$/.test(prevText) && /^[a-z]/.test(piece);
            if (!hyphenWrap && !cjkJoin) {
              textParts.push(' ');
            }
          }
        } else if (!cjkJoin) {
          textParts.push(' ');
        }
      }
    }

    textParts.push(piece);
    prevText = piece;
    if (sliceRect) {
      prevRect = sliceRect;
    }
  }

  let extractedText = textParts.join('').replace(/[ \t\r\n]+/g, ' ').trim();

  // If the selection crossed into subsequent pages, preserve the full cross-page selection text
  if (!rangeEndsInThisPage) {
    const rawFull = normalizeSelectionFragment(selection.toString())
      .replace(/[ \t\r\n]+/g, ' ')
      .trim();
    if (rawFull.length > extractedText.length) {
      extractedText = rawFull;
    }
  }

  if (!extractedText) return null;

  const mergedNormRects = mergeAdjacentLineRects(rawRects);
  const rawSelectionRects: PdfSelectionRect[] = mergedNormRects.map((r) => ({
    x: Number(Math.max(0, Math.min(1, r.left)).toFixed(4)),
    y: Number(Math.max(0, Math.min(1, r.top)).toFixed(4)),
    width: Number(Math.max(0.004, Math.min(1, r.width)).toFixed(4)),
    height: Number(Math.max(0.006, Math.min(1, r.height)).toFixed(4)),
  }));
  const rects = normalizeAnnotationRectsForDisplay(rawSelectionRects);

  const boundingRect =
    Number.isFinite(minLeft) && Number.isFinite(minTop) && maxRight > minLeft && maxBottom > minTop
      ? new DOMRect(minLeft, minTop, maxRight - minLeft, maxBottom - minTop)
      : range.getBoundingClientRect();

  return {
    text: extractedText,
    rects,
    boundingRect,
    didSnapBoundary,
  };
}

/**
 * Tighten PDF.js TextLayer em-box rects vertically (~7% inset top & bottom) and
 * trim vertical overlaps between consecutive lines so multi-line highlights
 * render cleanly without dark double-tint bands. Safe to apply both at capture
 * time and at render time (immediately fixes legacy saved annotations too).
 */
export function normalizeAnnotationRectsForDisplay(
  rects: PdfSelectionRect[],
  minGap = 0.0022
): PdfSelectionRect[] {
  if (!rects || rects.length === 0) return [];

  const norm: NormalizedRect[] = rects.map((r) => {
    const x = Math.max(0, Math.min(1, r.x));
    const y = Math.max(0, Math.min(1, r.y));
    const w = Math.max(0.004, Math.min(1 - x, r.width));
    const h = Math.max(0.006, Math.min(1 - y, r.height));
    // Subtle vertical inset (~7% of line height, capped so short math lines don't vanish)
    const inset = Math.min(h * 0.075, 0.0022);
    const nextH = Math.max(0.0055, h - inset * 2);
    const nextY = Math.min(1 - nextH, y + (h - nextH) * 0.5);
    return {
      left: x,
      top: nextY,
      width: w,
      height: nextH,
    };
  });

  // Sort in column-aware reading order before de-overlapping consecutive lines
  norm.sort((a, b) => {
    const lineTol = Math.max(0.006, Math.min(a.height, b.height) * 0.45);
    const aMid = a.top + a.height * 0.5;
    const bMid = b.top + b.height * 0.5;
    if (Math.abs(aMid - bMid) <= lineTol) return a.left - b.left;
    return a.top - b.top;
  });

  const clean = deoverlapVerticalLineRects(norm, minGap);
  return clean.map((r) => ({
    x: Number(Math.max(0, Math.min(1, r.left)).toFixed(4)),
    y: Number(Math.max(0, Math.min(1, r.top)).toFixed(4)),
    width: Number(Math.max(0.004, Math.min(1, r.width)).toFixed(4)),
    height: Number(Math.max(0.0055, Math.min(1, r.height)).toFixed(4)),
  }));
}

/**
 * De-overlap highlight rects across ALL annotations on the same page so even
 * two separate annotations on consecutive lines never collide vertically.
 */
export function deoverlapPageAnnotationRects<T extends { id: string; rects: PdfSelectionRect[] }>(
  annotations: T[],
  minGap = 0.002
): Map<string, PdfSelectionRect[]> {
  const result = new Map<string, PdfSelectionRect[]>();
  const flat: Array<{ annId: string; rectIdx: number; rect: NormalizedRect }> = [];

  for (const ann of annotations) {
    if (!ann.rects || ann.rects.length === 0) {
      result.set(ann.id, []);
      continue;
    }
    const perAnn = normalizeAnnotationRectsForDisplay(ann.rects, minGap);
    result.set(ann.id, perAnn);
    perAnn.forEach((r, idx) => {
      flat.push({
        annId: ann.id,
        rectIdx: idx,
        rect: { left: r.x, top: r.y, width: r.width, height: r.height },
      });
    });
  }

  if (flat.length <= 1) return result;

  // Sort top-to-bottom across the page and trim only cross-line vertical overlaps
  flat.sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
  for (let i = 0; i < flat.length; i += 1) {
    const upper = flat[i].rect;
    const upperMidY = upper.top + upper.height * 0.5;
    for (let j = i + 1; j < flat.length; j += 1) {
      const lower = flat[j].rect;
      if (lower.top > upper.top + upper.height + 0.01) break;
      const lowerMidY = lower.top + lower.height * 0.5;
      const minH = Math.min(upper.height, lower.height);
      // Skip rects on the same visual line (e.g. overlapping highlights on the same phrase)
      if (lowerMidY - upperMidY <= Math.max(0.004, minH * 0.45)) continue;
      // Only trim if horizontally overlapping
      const horizOverlap =
        Math.min(upper.left + upper.width, lower.left + lower.width) -
        Math.max(upper.left, lower.left);
      if (horizOverlap <= 0) continue;

      const upperBottom = upper.top + upper.height;
      if (upperBottom > lower.top - minGap) {
        const mid = 0.5 * (upperBottom + lower.top);
        const halfGap = minGap * 0.5;
        const newUpperBottom = Math.max(upper.top + 0.0045, mid - halfGap);
        const lowerBottom = lower.top + lower.height;
        const newLowerTop = Math.min(
          lowerBottom - 0.0045,
          Math.max(newUpperBottom + minGap * 0.5, mid + halfGap)
        );
        upper.height = Math.max(0.0045, newUpperBottom - upper.top);
        lower.top = newLowerTop;
        lower.height = Math.max(0.0045, lowerBottom - newLowerTop);
      }
    }
  }

  for (const item of flat) {
    const arr = result.get(item.annId);
    if (arr && arr[item.rectIdx]) {
      arr[item.rectIdx] = {
        x: Number(item.rect.left.toFixed(4)),
        y: Number(item.rect.top.toFixed(4)),
        width: Number(item.rect.width.toFixed(4)),
        height: Number(item.rect.height.toFixed(4)),
      };
    }
  }
  return result;
}
