import { Fragment, useMemo } from 'react';
import katex from 'katex';

const GREEK_TO_LATEX: Record<string, string> = {
  α: '\\alpha',
  β: '\\beta',
  γ: '\\gamma',
  δ: '\\delta',
  ε: '\\epsilon',
  ϵ: '\\varepsilon',
  ζ: '\\zeta',
  η: '\\eta',
  θ: '\\theta',
  ι: '\\iota',
  κ: '\\kappa',
  λ: '\\lambda',
  μ: '\\mu',
  ν: '\\nu',
  ξ: '\\xi',
  π: '\\pi',
  ρ: '\\rho',
  σ: '\\sigma',
  τ: '\\tau',
  υ: '\\upsilon',
  φ: '\\phi',
  ϕ: '\\varphi',
  χ: '\\chi',
  ψ: '\\psi',
  ω: '\\omega',
  Γ: '\\Gamma',
  Δ: '\\Delta',
  Θ: '\\Theta',
  Λ: '\\Lambda',
  Ξ: '\\Xi',
  Π: '\\Pi',
  Σ: '\\Sigma',
  Φ: '\\Phi',
  Ψ: '\\Psi',
  Ω: '\\Omega',
};

const UNICODE_OP_TO_LATEX: Record<string, string> = {
  '·': ' \\cdot ',
  '×': ' \\times ',
  '÷': ' \\div ',
  '±': ' \\pm ',
  '≤': ' \\le ',
  '≥': ' \\ge ',
  '≠': ' \\ne ',
  '≈': ' \\approx ',
  '∈': ' \\in ',
  '∉': ' \\notin ',
  '⊂': ' \\subset ',
  '⊆': ' \\subseteq ',
  '∪': ' \\cup ',
  '∩': ' \\cap ',
  '∑': ' \\sum ',
  '∏': ' \\prod ',
  '∫': ' \\int ',
  '∂': ' \\partial ',
  '∇': ' \\nabla ',
  '∞': ' \\infty ',
  '→': ' \\to ',
  '←': ' \\leftarrow ',
  '↔': ' \\leftrightarrow ',
  '⇒': ' \\Rightarrow ',
  '⌊': ' \\lfloor ',
  '⌋': ' \\rfloor ',
  '⌈': ' \\lceil ',
  '⌉': ' \\rceil ',
  '‖': ' \\| ',
  '⊤': '^{\\top}',
  '⊥': ' \\perp ',
  '⫫': ' \\indep ',
  '⊙': ' \\odot ',
  '⊕': ' \\oplus ',
  '⊗': ' \\otimes ',
  '−': '-',
  '–': '-',
};

const UNICODE_OP_RE = /[·×÷±≤≥≠≈∈∉⊂⊆∪∩∑∏∫∂∇∞→←↔⇒⌊⌋⌈⌉‖⊤⊥⫫⊙⊕⊗−–]/g;

/**
 * Standard academic / ML / statistics KaTeX macros so common paper macros
 * render cleanly without failing or falling back to raw text.
 */
const KATEX_MACROS: Record<string, string> = {
  '\\bm': '\\boldsymbol{#1}',
  '\\indep': '\\mathrel{\\perp\\!\\!\\!\\perp}',
  '\\nindep': '\\mathrel{\\not\\!\\perp\\!\\!\\!\\perp}',
  '\\ci': '\\mathrel{\\perp\\!\\!\\!\\perp}',
  '\\argmax': '\\operatorname*{arg\\,max}',
  '\\argmin': '\\operatorname*{arg\\,min}',
  '\\E': '\\mathbb{E}',
  '\\R': '\\mathbb{R}',
  '\\N': '\\mathbb{N}',
  '\\Z': '\\mathbb{Z}',
  '\\P': '\\mathbb{P}',
  '\\Var': '\\operatorname{Var}',
  '\\Cov': '\\operatorname{Cov}',
  '\\diag': '\\operatorname{diag}',
  '\\tr': '\\operatorname{tr}',
  '\\rank': '\\operatorname{rank}',
  '\\sign': '\\operatorname{sign}',
  '\\supp': '\\operatorname{supp}',
  '\\KL': '\\operatorname{KL}',
  '\\softmax': '\\operatorname{softmax}',
  '\\mathbbm': '\\mathbf{#1}',
  '\\norm': '\\left\\lVert #1 \\right\\rVert',
  '\\abs': '\\left\\lvert #1 \\right\\rvert',
  '\\coloneqq': '\\mathrel{:=}',
  '\\defeq': '\\mathrel{\\stackrel{\\text{def}}{=}}',
  '\\iid': '\\stackrel{\\text{i.i.d.}}{\\sim}',
  '\\given': '\\mathrel{\\vert}',
};

/**
 * Recover legacy JSON-corrupted control characters inside explicit LaTeX
 * (e.g. \x08eta -> \beta, \x08egin -> \begin, \x0crac -> \frac, \x0dho -> \rho,
 * \text / \theta / \tau / \times / \tilde / \to / \top / \triangle corrupted to TAB)
 * so already-saved chat histories in SQLite heal immediately.
 */
function healCorruptedLatex(raw: string, displayMode: boolean): string {
  let s = raw.replace(/\r\n/g, '\n');
  // ASCII BS (\x08) and FF (\x0c) never legitimately appear inside LaTeX math
  s = s.replace(/\x08/g, '\\b');
  s = s.replace(/\x0c/g, '\\f');
  // Any remaining lone CR (\x0d) after normalizing \r\n is a corrupted \r command (\rho, \right, \rm, etc.)
  s = s.replace(/\r/g, '\\r');
  // Recover TAB before known LaTeX \t... commands without disturbing genuine indentation
  s = s.replace(
    /\t(?=(?:ext|extbf|extit|extrm|extsf|exttt|heta|au|imes|ilde|o(?![A-Za-z])|op(?![A-Za-z])|riangle|an(?![A-Za-z])|anh(?![A-Za-z])|frac|iny|herefore))/g,
    '\\t'
  );
  // In single-line inline math, recover newline before known \n... commands (\neq, \nabla, \nu, \not, \notin, \norm)
  if (!displayMode) {
    s = s.replace(
      /\n(?=(?:eq(?![A-Za-z])|e(?![A-Za-z])|abla(?![A-Za-z])|u(?![A-Za-z])|ot(?![A-Za-z])|otin(?![A-Za-z])|orm(?![A-Za-z])|i(?![A-Za-z])|atural(?![A-Za-z])))/g,
      '\\n'
    );
  }
  return s;
}

function replaceStrayUnicodeMath(s: string): string {
  // Replace Greek unicode chars: add trailing space ONLY when immediately followed by an ASCII letter
  let out = s.replace(/([α-ωΓΔΘΛΞΠΣΦΨΩϵϕ])([A-Za-z])?/g, (_m, ch: string, nextLetter?: string) => {
    const cmd = GREEK_TO_LATEX[ch];
    if (!cmd) return ch + (nextLetter ?? '');
    return nextLetter ? `${cmd} ${nextLetter}` : cmd;
  });
  out = out.replace(UNICODE_OP_RE, (ch) => UNICODE_OP_TO_LATEX[ch] ?? ch);
  return out;
}

function stripOuterMathDelimiters(raw: string): { body: string; hadDelimiters: boolean } {
  const s = raw.trim();
  if (s.startsWith('$$') && s.endsWith('$$') && s.length > 4) {
    return { body: s.slice(2, -2).trim(), hadDelimiters: true };
  }
  if (s.startsWith('\\[') && s.endsWith('\\]') && s.length > 4) {
    return { body: s.slice(2, -2).trim(), hadDelimiters: true };
  }
  if (s.startsWith('\\(') && s.endsWith('\\)') && s.length > 4) {
    return { body: s.slice(2, -2).trim(), hadDelimiters: true };
  }
  if (s.startsWith('$') && s.endsWith('$') && s.length > 2) {
    return { body: s.slice(1, -1).trim(), hadDelimiters: true };
  }
  return { body: s, hadDelimiters: false };
}

/**
 * Normalize explicit LaTeX without destructive plain-text rewrites
 * (preserves multi-line environments like aligned/cases, custom subscripts, and spacing).
 */
export function normalizeExplicitLatex(raw: string, displayMode = false): string {
  const { body } = stripOuterMathDelimiters(raw);
  if (!body) return body;
  const healed = healCorruptedLatex(body, displayMode);
  return replaceStrayUnicodeMath(healed).trim();
}

/**
 * Convert common plain-text math notation from papers into clean LaTeX for KaTeX.
 * Explicit LaTeX expressions (delimited or containing backslash commands) are
 * normalized safely without destructive subscript or newline rewrites.
 */
export function plainMathToLatex(raw: string): string {
  const { body, hadDelimiters } = stripOuterMathDelimiters(raw);
  if (!body) return body;

  // If explicitly delimited or already contains LaTeX commands / corrupted control-char commands,
  // avoid destructive plain-text subscript/whitespace rewrites.
  const hasExplicitLatex =
    hadDelimiters || /\\[a-zA-Z]+/.test(body) || /[\x08\x0c]/.test(body);
  if (hasExplicitLatex) {
    return normalizeExplicitLatex(body, body.includes('\n'));
  }

  let s = replaceStrayUnicodeMath(body);

  // sqrt(...) -> \sqrt{...}
  s = s.replace(/\bsqrt\(([^()]+)\)/gi, '\\sqrt{$1}');

  // Standard ML operators -> upright operator names
  s = s.replace(
    /\b(Softmax|Sigmoid|LayerNorm|RMSNorm|TopK|ArgMax|ArgMin|Concat|MLP|FFN|GELU|ReLU|SiLU|SwiGLU|Mean|Sum|Norm|Clip|Exp|Log)\b/g,
    '\\operatorname{$1}'
  );

  // Brace unbraced plain-text subscripts (handles λ_bal, L_total, O_global, K_top, g_t)
  s = s.replace(
    /(\\[a-zA-Z]+|[A-Za-z])\s*_\s*([A-Za-z0-9]+)/g,
    (_m, base: string, sub: string) => {
      if (sub.length === 1) {
        return `${base}_{${sub}}`;
      }
      return `${base}_{\\text{${sub}}}`;
    }
  );

  // Transpose ^T -> ^{\top}
  s = s.replace(/\^T\b/g, '^{\\top}');

  // Unbraced exponents like ^2, ^N
  s = s.replace(/\^([A-Za-z0-9]+)/g, (_m, exp: string) => {
    return `^{${exp}}`;
  });

  return s.replace(/\s+/g, ' ').trim();
}

function renderKatexHtml(latex: string, displayMode: boolean): string | null {
  if (!latex.trim()) return null;
  try {
    return katex.renderToString(latex, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
      errorColor: '#e11d48',
      macros: { ...KATEX_MACROS },
    });
  } catch {
    return null;
  }
}

interface MathFormulaProps {
  expr: string;
  displayMode?: boolean;
  className?: string;
}

/**
 * Renders a standalone mathematical symbol or formula using KaTeX.
 * Handles forms like "Eq. (2): O_global = ..." and "ρ (rho)" gracefully.
 */
export function MathFormula({ expr, displayMode = false, className = '' }: MathFormulaProps) {
  const rendered = useMemo(() => {
    const trimmed = expr.trim();
    if (!trimmed) return null;

    // Pattern 1: "Eq. (2): formula..." or "Eq. 2 - formula..."
    const eqPrefixMatch = trimmed.match(/^(Eq\.?\s*\(?\d+[a-z]?\)?)\s*[:\-–]\s*(.+)$/i);
    if (eqPrefixMatch) {
      const prefix = eqPrefixMatch[1];
      const formulaPart = eqPrefixMatch[2];
      const latex = displayMode
        ? normalizeExplicitLatex(formulaPart, true)
        : plainMathToLatex(formulaPart);
      const html = renderKatexHtml(latex, displayMode);
      return { prefix, html, suffix: null as string | null, fallback: formulaPart };
    }

    // Pattern 2: "ρ (rho)" / "λ_bal (balance weight)" where trailing parenthetical is English gloss
    const glossMatch = trimmed.match(
      /^([^\s()]+(?:\s*[=+\-·/]\s*[^\s()]+)?)\s*\(([A-Za-z][A-Za-z0-9\s\-_]{1,28})\)$/
    );
    if (glossMatch && !displayMode) {
      const symPart = glossMatch[1];
      const gloss = glossMatch[2];
      const html = renderKatexHtml(plainMathToLatex(symPart), false);
      return { prefix: null as string | null, html, suffix: gloss, fallback: symPart };
    }

    // Plain "Eq. (2)" reference without formula body
    if (/^Eq\.?\s*\(?\d+[a-z]?\)?$/i.test(trimmed)) {
      return { prefix: trimmed, html: null, suffix: null, fallback: null };
    }

    const latex = displayMode
      ? normalizeExplicitLatex(trimmed, true)
      : plainMathToLatex(trimmed);
    const html = renderKatexHtml(latex, displayMode);
    return { prefix: null, html, suffix: null, fallback: trimmed };
  }, [expr, displayMode]);

  if (!rendered) return null;

  if (rendered.prefix && !rendered.html && !rendered.fallback) {
    return (
      <span className={`font-mono text-[11px] font-medium text-ink-700 ${className}`}>
        {rendered.prefix}
      </span>
    );
  }

  return (
    <span className={`inline-flex items-baseline flex-wrap gap-1.5 max-w-full min-w-0 ${className}`}>
      {rendered.prefix && (
        <span className="font-mono text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200/70 px-1.5 py-0.5 rounded shrink-0">
          {rendered.prefix}
        </span>
      )}
      {rendered.html ? (
        <span
          className={
            displayMode
              ? 'block w-full max-w-full overflow-x-auto overflow-y-visible py-1'
              : 'inline align-baseline mx-[0.5px]'
          }
          dangerouslySetInnerHTML={{ __html: rendered.html }}
        />
      ) : (
        <span className="math-fallback break-words">{rendered.fallback}</span>
      )}
      {rendered.suffix && (
        <span className="text-[11px] font-normal text-ink-400 font-sans">
          ({rendered.suffix})
        </span>
      )}
    </span>
  );
}

interface InlineSegment {
  type: 'text' | 'math' | 'shape';
  content: string;
  displayMode?: boolean;
  isExplicit?: boolean;
}

const LEAKED_BLOCK_ID_ITEM_SRC = 'p\\d+_[bt]\\d+(?:\\s*\\|\\s*p\\.?\\s*\\d+)?';
const LEAKED_BLOCK_ID_LIST_SRC = `${LEAKED_BLOCK_ID_ITEM_SRC}(?:\\s*[,，、;；]\\s*${LEAKED_BLOCK_ID_ITEM_SRC})*`;
const LEAKED_BLOCK_ID_TAG_RE = new RegExp(
  `(?:\`?\\[\\s*${LEAKED_BLOCK_ID_LIST_SRC}\\s*\\]\`?|\`?\\(\\s*${LEAKED_BLOCK_ID_LIST_SRC}\\s*\\)\`?|（\\s*${LEAKED_BLOCK_ID_LIST_SRC}\\s*）|【\\s*${LEAKED_BLOCK_ID_LIST_SRC}\\s*】|［\\s*${LEAKED_BLOCK_ID_LIST_SRC}\\s*］)`,
  'gi'
);

/**
 * Strip leaked internal block-ID citations (e.g. [p4_b21], [p4_b21|p.4], [p4_b21, p4_b38], [p6_t0], (p4_b21))
 * while preserving surrounding prose, punctuation, newlines, and math formulas.
 */
export function stripLeakedBlockIds(text: string): string {
  if (!text) return text;
  LEAKED_BLOCK_ID_TAG_RE.lastIndex = 0;
  if (!LEAKED_BLOCK_ID_TAG_RE.test(text)) return text;

  return text
    .split('\n')
    .map((line) => {
      LEAKED_BLOCK_ID_TAG_RE.lastIndex = 0;
      if (!LEAKED_BLOCK_ID_TAG_RE.test(line)) return line;
      const indentMatch = line.match(/^[ \t]*/);
      const indent = indentMatch ? indentMatch[0] : '';
      const rest = line.slice(indent.length);
      LEAKED_BLOCK_ID_TAG_RE.lastIndex = 0;
      const cleaned = rest
        .replace(LEAKED_BLOCK_ID_TAG_RE, '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/[ \t]+([，。；：！？、,.;:!?\)）\]】])/g, '$1')
        .replace(/([（(\[【])[ \t]+/g, '$1')
        .trim();
      return cleaned ? `${indent}${cleaned}` : '';
    })
    .join('\n');
}

const PLAIN_HEURISTIC_RE = new RegExp(
  [
    // 1. Tensor shapes like (B, H, L, d_h) or [B, L, D] (at least 2 comma-separated dims)
    '(?<![A-Za-z0-9_])([\\(\\[](?:[A-Za-z0-9_]+(?:\\s*[·*×/+-]\\s*[A-Za-z0-9_]+)?)(?:\\s*,\\s*(?:[A-Za-z0-9_]+(?:\\s*[·*×/+-]\\s*[A-Za-z0-9_]+)?)){1,5}[\\)\\]])',
    // 2. Inline equations with '=' e.g. O_global = Softmax(Q K_top^T / sqrt(d_h)) V_top, k = ⌊ρ · L⌋, L_total = L_ce + λ_bal · L_bal
    '(?<![A-Za-z0-9_])((?:[A-Za-zα-ωΓ-Ω](?:_[A-Za-z0-9]+)?|\\b[A-Z][a-z]?_[A-Za-z0-9]+)\\s*=\\s*[A-Za-z0-9α-ωΓ-Ω_\\^\\(\\)\\[\\]⌊⌋⌈⌉·×÷±/+\\-\\s]{2,72}?)(?=[，。；,;：:!?！？\\u4e00-\\u9fa5]|\\s+[a-z]{3,}|$)',
    // 3. Big-O expressions like O(L^2), O(L · w), O(N log N)
    '(?<![A-Za-z0-9_])(O\\([A-Za-z0-9α-ω\\^_·×\\s/+\\-*]+\\))',
    // 4. Math symbols with subscript/superscript or Greek letters (excluding block/table ids like p1_b3, p6_t0)
    '(?<![A-Za-z0-9_])((?:[α-ωΓΔΘΛΞΠΣΦΨΩϵϕ](?:_[A-Za-z0-9]+)?(?:\\^[A-Za-z0-9]+)?)|(?:(?!p\\d+_[bt]\\d+\\b)[A-Za-z](?:_[A-Za-z0-9]{1,8})(?:\\^[A-Za-z0-9]+)?)|(?:[A-Za-z]\\^[0-9A-Za-z]+))(?![A-Za-z0-9_])',
  ].join('|'),
  'g'
);

function isEscapedAt(text: string, idx: number): boolean {
  let backslashes = 0;
  for (let p = idx - 1; p >= 0 && text[p] === '\\'; p -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function findClosingDelimiter(
  text: string,
  fromIndex: number,
  delimiter: string,
  allowNewline: boolean
): number {
  let pos = fromIndex;
  while (pos < text.length) {
    const idx = text.indexOf(delimiter, pos);
    if (idx === -1) return -1;
    if (!allowNewline && text.slice(fromIndex, idx).includes('\n')) {
      return -1;
    }
    if (!isEscapedAt(text, idx)) {
      return idx;
    }
    pos = idx + delimiter.length;
  }
  return -1;
}

function findClosingSingleDollar(text: string, openIdx: number): number {
  // Pandoc/KaTeX rule: opening $ cannot be followed by whitespace or another $
  const firstCh = text[openIdx + 1];
  if (!firstCh || /\s/.test(firstCh) || firstCh === '$') return -1;
  // Do not match if immediately preceded by a digit (e.g. "5$")
  if (openIdx > 0 && /\d/.test(text[openIdx - 1])) return -1;

  let pos = openIdx + 1;
  while (pos < text.length) {
    const ch = text[pos];
    if (ch === '\n') return -1;
    if (ch === '\\') {
      pos += 2;
      continue;
    }
    if (ch === '$') {
      // Skip $$ inside search
      if (text[pos + 1] === '$') {
        pos += 2;
        continue;
      }
      // Closing $ cannot be preceded by whitespace
      if (pos > openIdx + 1 && !/\s/.test(text[pos - 1])) {
        const nextCh = text[pos + 1];
        // Avoid currency false positives like "$5 to $10" or "$5-$10"
        if (nextCh && /\d/.test(nextCh)) {
          return -1;
        }
        const inner = text.slice(openIdx + 1, pos);
        if (/^\d+(?:[.,]\d+)?\s+(?:[a-zA-Z]{2,}|[\u4e00-\u9fff])/.test(inner)) {
          return -1;
        }
        return pos;
      }
    }
    pos += 1;
  }
  return -1;
}

function pushPlainChunk(
  out: InlineSegment[],
  chunk: string,
  disablePlainHeuristics: boolean
): void {
  if (!chunk) return;
  if (disablePlainHeuristics) {
    out.push({ type: 'text', content: chunk });
    return;
  }

  let lastIndex = 0;
  PLAIN_HEURISTIC_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PLAIN_HEURISTIC_RE.exec(chunk)) !== null) {
    const start = match.index;
    const full = match[0];
    if (start > lastIndex) {
      out.push({ type: 'text', content: chunk.slice(lastIndex, start) });
    }
    if (match[1] !== undefined) {
      out.push({ type: 'shape', content: match[1] });
    } else if (match[2] !== undefined) {
      out.push({ type: 'math', content: match[2].trim(), displayMode: false, isExplicit: false });
    } else if (match[3] !== undefined) {
      out.push({ type: 'math', content: match[3], displayMode: false, isExplicit: false });
    } else if (match[4] !== undefined) {
      out.push({ type: 'math', content: match[4], displayMode: false, isExplicit: false });
    } else {
      out.push({ type: 'text', content: full });
    }
    lastIndex = start + full.length;
  }
  if (lastIndex < chunk.length) {
    out.push({ type: 'text', content: chunk.slice(lastIndex) });
  }
}

function segmentMixedText(text: string, disablePlainHeuristics = false): InlineSegment[] {
  const segments: InlineSegment[] = [];
  let textBuf = '';
  let i = 0;

  const flushText = () => {
    if (!textBuf) return;
    pushPlainChunk(segments, textBuf, disablePlainHeuristics);
    textBuf = '';
  };

  while (i < text.length) {
    const ch = text[i];

    // Escaped dollar sign \$ -> literal "$"
    if (ch === '\\' && text[i + 1] === '$') {
      textBuf += '$';
      i += 2;
      continue;
    }

    // Display math: $$...$$
    if (ch === '$' && text[i + 1] === '$') {
      const closeIdx = findClosingDelimiter(text, i + 2, '$$', true);
      if (closeIdx !== -1) {
        const body = text.slice(i + 2, closeIdx);
        if (body.trim()) {
          flushText();
          segments.push({ type: 'math', content: body, displayMode: true, isExplicit: true });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // Display math: \[...\]
    if (ch === '\\' && text[i + 1] === '[') {
      const closeIdx = findClosingDelimiter(text, i + 2, '\\]', true);
      if (closeIdx !== -1) {
        const body = text.slice(i + 2, closeIdx);
        if (body.trim()) {
          flushText();
          segments.push({ type: 'math', content: body, displayMode: true, isExplicit: true });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // Inline math: \(...\)
    if (ch === '\\' && text[i + 1] === '(') {
      const closeIdx = findClosingDelimiter(text, i + 2, '\\)', false);
      if (closeIdx !== -1) {
        const body = text.slice(i + 2, closeIdx);
        if (body.trim()) {
          flushText();
          segments.push({ type: 'math', content: body, displayMode: false, isExplicit: true });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // Inline math: $...$ (with escaped \$ and currency protection)
    if (ch === '$' && text[i + 1] !== '$') {
      const closeIdx = findClosingSingleDollar(text, i);
      if (closeIdx !== -1) {
        const body = text.slice(i + 1, closeIdx);
        if (body.trim()) {
          flushText();
          segments.push({ type: 'math', content: body, displayMode: false, isExplicit: true });
          i = closeIdx + 1;
          continue;
        }
      }
    }

    textBuf += ch;
    i += 1;
  }

  flushText();
  return segments;
}

interface MathTextProps {
  text: string | null | undefined;
  className?: string;
  /** Disable plain-text tensor-shape & bare-identifier heuristics (recommended for prose Markdown). */
  disablePlainHeuristics?: boolean;
}

/**
 * Renders mixed Chinese/English prose containing explicit LaTeX ($...$, $$...$$,
 * \(...\), \[...\]) and optional plain-text math symbols/equations & tensor shapes.
 */
export function MathText({
  text,
  className = '',
  disablePlainHeuristics = false,
}: MathTextProps) {
  const segments = useMemo(() => {
    if (!text) return [];
    const sanitized = stripLeakedBlockIds(text);
    if (!sanitized) return [];
    return segmentMixedText(sanitized, disablePlainHeuristics);
  }, [text, disablePlainHeuristics]);

  if (!text) return null;

  return (
    <span className={className}>
      {segments.map((seg, idx) => {
        if (seg.type === 'text') {
          return <Fragment key={idx}>{seg.content}</Fragment>;
        }
        if (seg.type === 'shape') {
          return (
            <span
              key={idx}
              className="inline-block font-mono text-[0.9em] px-1.5 py-0.5 mx-0.5 rounded-md bg-paper-100/90 dark:bg-slate-800 border border-paper-200/80 dark:border-slate-700 text-ink-800 dark:text-slate-200 align-baseline"
            >
              {seg.content}
            </span>
          );
        }
        const latex = seg.isExplicit
          ? normalizeExplicitLatex(seg.content, Boolean(seg.displayMode))
          : plainMathToLatex(seg.content);
        const html = renderKatexHtml(latex, Boolean(seg.displayMode));
        if (!html) {
          return (
            <span key={idx} className="math-fallback break-words">
              {seg.content}
            </span>
          );
        }
        if (seg.displayMode) {
          return (
            <span
              key={idx}
              className="block w-full max-w-full overflow-x-auto overflow-y-visible py-1 my-2"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          );
        }
        return (
          <span
            key={idx}
            className="inline align-baseline mx-[0.5px]"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      })}
    </span>
  );
}

export function containsCjk(str: string): boolean {
  return /[\u4e00-\u9fff]/.test(str);
}

interface TensorShapeBadgeProps {
  inShape?: string | null;
  outShape?: string | null;
  compact?: boolean;
}

export function TensorShapeBadge({ inShape, outShape, compact = false }: TensorShapeBadgeProps) {
  const cleanIn = inShape?.trim() || 'N/A';
  const cleanOut = outShape?.trim() || 'N/A';
  const hasShapes = cleanIn !== 'N/A' || cleanOut !== 'N/A';
  const useSans = containsCjk(cleanIn) || containsCjk(cleanOut);

  if (!hasShapes) {
    return (
      <span className="font-mono text-[10px] text-ink-400 dark:text-slate-500">Shape: N/A</span>
    );
  }

  if (compact) {
    return (
      <div
        className={`flex items-center gap-1 leading-tight text-ink-700 dark:text-slate-300 min-w-0 ${
          useSans ? 'font-sans text-[11px]' : 'font-mono text-[10.5px]'
        }`}
        title={`${cleanIn} → ${cleanOut}`}
      >
        <span className="truncate px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-800 border border-black/10 dark:border-slate-700">
          {cleanIn}
        </span>
        <span className="text-ink-400 dark:text-slate-500 shrink-0">→</span>
        <span className="truncate px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-800 border border-black/10 dark:border-slate-700">
          {cleanOut}
        </span>
      </div>
    );
  }

  return (
    <div
      className={`flex items-center flex-wrap gap-1.5 text-ink-900 dark:text-slate-100 ${
        useSans ? 'font-sans text-[12px]' : 'font-mono text-[11.5px]'
      }`}
    >
      <span className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 border border-paper-200 dark:border-slate-700 shadow-sm break-all">
        {cleanIn}
      </span>
      <span className="text-ink-400 dark:text-slate-500 font-sans text-xs">→</span>
      <span className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 border border-paper-200 dark:border-slate-700 shadow-sm break-all">
        {cleanOut}
      </span>
    </div>
  );
}
