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
  '⊙': ' \\odot ',
  '⊕': ' \\oplus ',
  '⊗': ' \\otimes ',
  '−': '-',
  '–': '-',
};

/**
 * Convert common plain-text math notation from papers into clean LaTeX for KaTeX.
 */
export function plainMathToLatex(raw: string): string {
  let s = raw.trim();
  if (!s) return s;

  // Strip wrapping $ if passed into MathFormula
  if (s.startsWith('$$') && s.endsWith('$$') && s.length > 4) {
    s = s.slice(2, -2).trim();
  } else if (s.startsWith('$') && s.endsWith('$') && s.length > 2) {
    s = s.slice(1, -1).trim();
  }

  // If already contains LaTeX backslash commands, just normalize stray unicode symbols
  const hasExplicitLatex = /\\[a-zA-Z]+/.test(s);

  // Replace Greek unicode chars: add trailing space ONLY when immediately followed by an ASCII letter
  // (never before '_' or '^', otherwise λ_bal turns into '\lambda _bal' and KaTeX renders λ_b al!)
  s = s.replace(/([α-ωΓΔΘΛΞΠΣΦΨΩϵϕ])([A-Za-z])?/g, (_m, ch: string, nextLetter?: string) => {
    const cmd = GREEK_TO_LATEX[ch];
    if (!cmd) return ch + (nextLetter ?? '');
    return nextLetter ? `${cmd} ${nextLetter}` : cmd;
  });

  // Replace unicode operators
  s = s.replace(/[·×÷±≤≥≠≈∈∉⊂⊆∪∩∑∏∫∂∇∞→←↔⇒⌊⌋⌈⌉‖⊤⊙⊕⊗−–]/g, (ch) => {
    return UNICODE_OP_TO_LATEX[ch] ?? ch;
  });

  if (!hasExplicitLatex) {
    // sqrt(...) -> \sqrt{...}
    s = s.replace(/\bsqrt\(([^()]+)\)/gi, '\\sqrt{$1}');

    // Standard ML operators -> upright operator names
    s = s.replace(
      /\b(Softmax|Sigmoid|LayerNorm|RMSNorm|TopK|ArgMax|ArgMin|Concat|MLP|FFN|GELU|ReLU|SiLU|SwiGLU|Mean|Sum|Norm|Clip|Exp|Log)\b/g,
      '\\operatorname{$1}'
    );
  }

  // Always brace unbraced multi-char/single-char subscripts (handles λ_bal, L_total, O_global, K_top, g_t)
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
  try {
    return katex.renderToString(latex, {
      displayMode,
      throwOnError: true,
      strict: false,
      trust: false,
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
      const html = renderKatexHtml(plainMathToLatex(formulaPart), displayMode);
      return { prefix, html, suffix: null as string | null, fallback: formulaPart };
    }

    // Pattern 2: "ρ (rho)" / "λ_bal (balance weight)" where trailing parenthetical is English gloss
    const glossMatch = trimmed.match(/^([^\s()]+(?:\s*[=+\-·/]\s*[^\s()]+)?)\s*\(([A-Za-z][A-Za-z0-9\s\-_]{1,28})\)$/);
    if (glossMatch) {
      const symPart = glossMatch[1];
      const gloss = glossMatch[2];
      const html = renderKatexHtml(plainMathToLatex(symPart), false);
      return { prefix: null as string | null, html, suffix: gloss, fallback: symPart };
    }

    // Plain "Eq. (2)" reference without formula body
    if (/^Eq\.?\s*\(?\d+[a-z]?\)?$/i.test(trimmed)) {
      return { prefix: trimmed, html: null, suffix: null, fallback: null };
    }

    const html = renderKatexHtml(plainMathToLatex(trimmed), displayMode);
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
              ? 'block w-full max-w-full overflow-x-auto overflow-y-hidden py-1'
              : 'inline-block max-w-full overflow-x-auto overflow-y-hidden align-middle'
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
}

const INLINE_TOKEN_RE = new RegExp(
  [
    // 1. Display LaTeX $$...$$
    '\\$\\$([\\s\\S]+?)\\$\\$',
    // 2. Inline LaTeX $...$
    '\\$([^$\\n]+?)\\$',
    // 3. Tensor shapes like (B, H, L, d_h) or [B, L, D] (at least 2 comma-separated dims)
    '(?<![A-Za-z0-9_])([\\(\\[](?:[A-Za-z0-9_]+(?:\\s*[·*×/+-]\\s*[A-Za-z0-9_]+)?)(?:\\s*,\\s*(?:[A-Za-z0-9_]+(?:\\s*[·*×/+-]\\s*[A-Za-z0-9_]+)?)){1,5}[\\)\\]])',
    // 4. Inline equations with '=' e.g. O_global = Softmax(Q K_top^T / sqrt(d_h)) V_top, k = ⌊ρ · L⌋, L_total = L_ce + λ_bal · L_bal
    '(?<![A-Za-z0-9_])((?:[A-Za-zα-ωΓ-Ω](?:_[A-Za-z0-9]+)?|\\b[A-Z][a-z]?_[A-Za-z0-9]+)\\s*=\\s*[A-Za-z0-9α-ωΓ-Ω_\\^\\(\\)\\[\\]⌊⌋⌈⌉·×÷±/+\\-\\s]{2,72}?)(?=[，。；,;：:!?！？\\u4e00-\\u9fa5]|\\s+[a-z]{3,}|$)',
    // 5. Big-O expressions like O(L^2), O(L · w), O(N log N)
    '(?<![A-Za-z0-9_])(O\\([A-Za-z0-9α-ω\\^_·×\\s/+\\-*]+\\))',
    // 6. Math symbols with subscript/superscript or Greek letters (excluding block ids like p1_b3)
    '(?<![A-Za-z0-9_])((?:[α-ωΓΔΘΛΞΠΣΦΨΩϵϕ](?:_[A-Za-z0-9]+)?(?:\\^[A-Za-z0-9]+)?)|(?:(?!p\\d+_b\\d+\\b)[A-Za-z](?:_[A-Za-z0-9]{1,8})(?:\\^[A-Za-z0-9]+)?)|(?:[A-Za-z]\\^[0-9A-Za-z]+))(?![A-Za-z0-9_])',
  ].join('|'),
  'g'
);

function segmentMixedText(text: string): InlineSegment[] {
  const segments: InlineSegment[] = [];
  let lastIndex = 0;

  INLINE_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_TOKEN_RE.exec(text)) !== null) {
    const start = match.index;
    const full = match[0];

    if (start > lastIndex) {
      segments.push({ type: 'text', content: text.slice(lastIndex, start) });
    }

    if (match[1] !== undefined) {
      segments.push({ type: 'math', content: match[1], displayMode: true });
    } else if (match[2] !== undefined) {
      segments.push({ type: 'math', content: match[2], displayMode: false });
    } else if (match[3] !== undefined) {
      segments.push({ type: 'shape', content: match[3] });
    } else if (match[4] !== undefined) {
      segments.push({ type: 'math', content: match[4].trim(), displayMode: false });
    } else if (match[5] !== undefined) {
      segments.push({ type: 'math', content: match[5], displayMode: false });
    } else if (match[6] !== undefined) {
      segments.push({ type: 'math', content: match[6], displayMode: false });
    } else {
      segments.push({ type: 'text', content: full });
    }

    lastIndex = start + full.length;
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', content: text.slice(lastIndex) });
  }

  return segments;
}

interface MathTextProps {
  text: string | null | undefined;
  className?: string;
}

/**
 * Renders mixed Chinese/English prose containing inline LaTeX, plain-text math
 * symbols/equations (g_t, λ_bal, O(L^2), k = ⌊ρ · L⌋), and tensor shapes.
 */
export function MathText({ text, className = '' }: MathTextProps) {
  const segments = useMemo(() => {
    if (!text) return [];
    return segmentMixedText(text);
  }, [text]);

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
        const html = renderKatexHtml(plainMathToLatex(seg.content), Boolean(seg.displayMode));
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
              className="block w-full max-w-full overflow-x-auto overflow-y-hidden py-1.5 my-1"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          );
        }
        return (
          <span
            key={idx}
            className="inline-block max-w-full overflow-x-auto overflow-y-hidden align-bottom mx-[1px]"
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
