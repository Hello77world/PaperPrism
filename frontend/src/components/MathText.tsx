import { Fragment, memo, useMemo } from 'react';
import katex from 'katex';

export type MathHeuristicMode = 'full' | 'safe' | 'none';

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

const KNOWN_MATH_WORDS = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'sinh',
  'cosh',
  'tanh',
  'exp',
  'log',
  'ln',
  'min',
  'max',
  'arg',
  'argmin',
  'argmax',
  'sup',
  'inf',
  'lim',
  'det',
  'dim',
  'tr',
  'diag',
  'rank',
  'norm',
  'sqrt',
  'pinv',
  'inv',
  'std',
  'var',
  'cov',
  'abs',
  'sign',
  'sgn',
  'mod',
  'softmax',
  'sigmoid',
  'relu',
  'gelu',
  'silu',
  'swiglu',
  'mlp',
  'ffn',
  'concat',
  'mean',
  'sum',
  'clip',
  'topk',
  'layernorm',
  'rmsnorm',
  'loss',
]);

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

function formatPlainSubscript(sub: string): string {
  if (sub.length === 1 || /^\d+$/.test(sub)) {
    return `{${sub}}`;
  }
  return `{\\text{${sub}}}`;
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

  // Scientific notation multiplier before 10^ (e.g., 2.3x10^-4, 2.3*10^-4 -> 2.3 \times 10^-4)
  s = s.replace(/(\d+(?:\.\d+)?)\s*[xX*]\s*(10\^)/g, '$1 \\times $2');

  // sqrt(...) -> \sqrt{...}
  s = s.replace(/(?<![\\A-Za-z])sqrt\(([^()]+)\)/gi, '\\sqrt{$1}');

  // Standard ML / linear-algebra operators -> upright operator names
  s = s.replace(
    /(?<![\\_A-Za-z{])(Softmax|Sigmoid|LayerNorm|RMSNorm|TopK|ArgMax|ArgMin|Concat|MLP|FFN|GELU|ReLU|SiLU|SwiGLU|Mean|Sum|Norm|Clip|Exp|Log|pinv|inv|diag|tr|det|rank|argmin|argmax|std|var|cov|sign)\b/g,
    '\\operatorname{$1}'
  );

  // Star-superscript + subscript (e.g. N*_cell -> N^*_{\text{cell}}, x*_i -> x^*_{i})
  s = s.replace(
    /(\\[a-zA-Z]+|[A-Za-z]{1,3})\*\s*_\s*(?:\{([^}]+)\}|([A-Za-z0-9]+))/g,
    (_m, base: string, bracedSub?: string, bareSub?: string) => {
      if (bracedSub !== undefined) {
        return `${base}^*_{${bracedSub}}`;
      }
      return `${base}^*_${formatPlainSubscript(bareSub ?? '')}`;
    }
  );

  // Multi-letter uppercase prefix + unbraced subscript (e.g. NB_x, NB_y, NB_t, NN_1, BC_0)
  s = s.replace(
    /(?<![\\A-Za-z])([A-Z]{2,3})\s*_\s*(?!\{)([A-Za-z0-9]+)/g,
    (_m, base: string, sub: string) => `${base}_${formatPlainSubscript(sub)}`
  );

  // Brace unbraced plain-text subscripts (handles λ_bal, L_total, O_global, N_f, N_bc, I_2, g_t)
  s = s.replace(
    /(\\[a-zA-Z]+|[A-Za-z])\s*_\s*(?!\{)([A-Za-z0-9]+)/g,
    (_m, base: string, sub: string) => `${base}_${formatPlainSubscript(sub)}`
  );

  // Transpose ^T -> ^{\top} (bare ^T)
  s = s.replace(/\^T(?![A-Za-z0-9])/g, '^{\\top}');

  // Unbraced exponents including negative exponents like 10^-5, C^0, x^-1, L^2, ^N
  s = s.replace(/\^\s*(?!\{)(-?[A-Za-z0-9]+)/g, (_m, exp: string) => `^{${exp}}`);

  return s.replace(/\s+/g, ' ').trim();
}

export function renderKatexHtml(latex: string, displayMode: boolean): string | null {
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

const SUPERSCRIPT_CHAR_MAP: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '(': '⁽',
  ')': '⁾',
  i: 'ⁱ',
  n: 'ⁿ',
  T: 'ᵀ',
};

/**
 * Produce clean human-readable plain text for native HTML title tooltips
 * (where KaTeX HTML cannot render) by removing raw $ / { / } clutter.
 */
export function formatPlainMathForTooltip(raw: string): string {
  if (!raw) return raw;
  return raw
    .replace(/\$\$([^$]+)\$\$/g, '$1')
    .replace(/\$([^$]+)\$/g, '$1')
    .replace(/\\text\{([^}]+)\}/g, '$1')
    .replace(/\\operatorname\{([^}]+)\}/g, '$1')
    .replace(/\\times\b/g, '×')
    .replace(/\\cdot\b/g, '·')
    .replace(/\\top\b/g, 'ᵀ')
    .replace(/\^\*/g, '*')
    .replace(/\^\{([^}]+)\}/g, (_m, inner: string) => {
      const mapped = inner
        .split('')
        .map((c) => SUPERSCRIPT_CHAR_MAP[c] ?? c)
        .join('');
      return mapped;
    })
    .replace(/\^(-?\d+)/g, (_m, exp: string) =>
      exp
        .split('')
        .map((c) => SUPERSCRIPT_CHAR_MAP[c] ?? c)
        .join('')
    )
    .replace(/_\{([^}]+)\}/g, '_$1')
    .replace(/\s+/g, ' ')
    .trim();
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
export const MathFormula = memo(function MathFormula({
  expr,
  displayMode = false,
  className = '',
}: MathFormulaProps) {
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
});

export interface InlineSegment {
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

// Non-math tokens to skip cleanly before plain math heuristics
const SKIP_URL_RE = /^(?:https?:\/\/|www\.)[^\s<>()]+/i;
const SKIP_FILE_RE =
  /^[A-Za-z0-9._-]+\.(?:py|ts|tsx|js|jsx|mjs|cjs|json|md|pdf|zip|exe|msi|css|html|woff2?|ttf|png|jpe?g|webp|svg|csv|txt|log|db|sqlite|yaml|yml|toml|ini|iss|spec|ps1|sh)\b/i;
const SKIP_VERSION_RE = /^v\d+(?:\.\d+){1,3}(?:-[A-Za-z0-9.-]+)?\b/;
const SKIP_BLOCK_ID_RE = /^p\d+_[bt]\d+\b/i;
const SKIP_SNAKE_CASE_RE = /^[a-z]{2,}(?:_[a-z0-9]+)+\b/;
const SKIP_UPPER_CONST_RE = /^[A-Z]{2,}(?:_[A-Z]{2,})+\b/;

const SCI_NOTATION_RE =
  /^(?:(?:\d+(?:\.\d+)?)\s*[×xX*·]\s*)?10\^(?:\{-?\d+\}|-?\d+)(?![A-Za-z0-9_])/;

const BIG_O_RE = /^O\([A-Za-z0-9α-ωΓ-Ω\^_{}·×\s/+,\-*]{1,48}\)/;

const MATH_FUNC_CALL_RE =
  /^(?:pinv|sqrt|diag|argmin|argmax|Softmax|Sigmoid|LayerNorm|RMSNorm)\([^()]{1,48}\)/;

const SHAPE_TUPLE_RE =
  /^([(\[])(?:[A-Za-z0-9α-ωΓ-Ω_*^'{}]+(?:\s*[·*×/+-]\s*[A-Za-z0-9α-ωΓ-Ω_*^'{}]+)?)(?:\s*,\s*(?:[A-Za-z0-9α-ωΓ-Ω_*^'{}]+(?:\s*[·*×/+-]\s*[A-Za-z0-9α-ωΓ-Ω_*^'{}]+)?)){1,5}([)\]])/;

const BRACED_MATH_TOKEN_RE =
  /^(?:[A-Za-zα-ωΓΔΘΛΞΠΣΦΨΩϵϕ][A-Za-z0-9]{0,2}[*']?|\d+)(?:_\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}|\^\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})+(?:_[A-Za-z0-9]+|\^-?[A-Za-z0-9]+)*(?![A-Za-z0-9_])/;

const STAR_SUB_TOKEN_RE =
  /^[A-Za-zα-ωΓΔΘΛΞΠΣΦΨΩϵϕ]\*_(?:\{[^{}]+\}|[A-Za-z0-9]{1,10})(?:\^(?:\{[^{}]+\}|-?[A-Za-z0-9]+))?(?![A-Za-z0-9_])/;

const MULTI_UPPER_SUB_RE =
  /^[A-Z]{2,3}_(?:\{[^{}]+\}|[a-z0-9][A-Za-z0-9]{0,5})(?:\^(?:\{[^{}]+\}|-?[A-Za-z0-9]+))?(?![A-Za-z0-9_])/;

const GREEK_SYMBOL_RE =
  /^[α-ωΓΔΘΛΞΠΣΦΨΩϵϕ][*']?(?:_(?:\{[^{}]+\}|[A-Za-z0-9]{1,10}))?(?:\^(?:\{[^{}]+\}|-?[A-Za-z0-9]+))?(?![A-Za-z0-9_])/;

const SINGLE_SUB_OR_SUP_RE =
  /^(?:[A-Za-z](?:_(?:\{[^{}]+\}|[A-Za-z0-9]{1,8})(?:\^(?:\{[^{}]+\}|-?[A-Za-z0-9]+))?|\^(?:\{[^{}]+\}|-?[0-9A-Za-z]+))|\d+\^(?:\{-?[A-Za-z0-9]+\}|-?[A-Za-z0-9]+))(?![A-Za-z0-9_])/;

const EQUATION_LHS_RE =
  /^(?:(?:[A-Za-zα-ωΓΔΘΛΞΠΣΦΨΩϵϕ][A-Za-z0-9]{0,2}[*']?(?:_\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}|\^\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}|_[A-Za-z0-9]{1,10}|\^-?[A-Za-z0-9]+)+)|(?:[α-ωΓΔΘΛΞΠΣΦΨΩϵϕ](?:\([^()]{1,24}\))?)|(?:(?:pinv|sqrt|diag|Softmax|Sigmoid)\([^()]{1,24}\))|(?:[A-Za-z](?:\([^()]{1,16}\))?)|(?:[A-Z][a-z]))\s*=(?![=>])/;

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;
const SENTENCE_STOP_CHAR_RE = /[，。；;：:!?！？\n\r]/;
const WORD_CHAR_RE = /[A-Za-z0-9_]/;

function isIdentBoundaryBefore(text: string, idx: number): boolean {
  if (idx <= 0) return true;
  return !WORD_CHAR_RE.test(text[idx - 1]);
}

function hasExplicitMathMarker(str: string): boolean {
  return /[_^{}α-ωΓΔΘΛΞΠΣΦΨΩϵϕ×·]/.test(str);
}

/**
 * Scan a balanced inline plain-text equation starting at `startIdx`, supporting:
 * - nested `{...}`, `(...)`, `[...]` (including commas inside `{bc,I_2}` or `f(a, b)`)
 * - chained `=` (e.g. `ξ_{C^0}^{(i)} = φ(...) c^{(i)} - φ(...) c^{(i+1)} = 0`)
 * - up to 260 characters without splitting mid-formula.
 */
function matchPlainEquationAt(text: string, startIdx: number): string | null {
  const slice = text.slice(startIdx);
  const lhsMatch = EQUATION_LHS_RE.exec(slice);
  if (!lhsMatch) return null;

  const eqOffset = lhsMatch[0].length;
  let pos = startIdx + eqOffset;
  const maxEnd = Math.min(text.length, startIdx + 260);

  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let rhsNonSpaceLen = 0;

  while (pos < maxEnd) {
    const ch = text[pos];
    const atTopLevel = parenDepth === 0 && braceDepth === 0 && bracketDepth === 0;

    if (CJK_CHAR_RE.test(ch)) break;
    if (atTopLevel && SENTENCE_STOP_CHAR_RE.test(ch)) break;

    if (ch === '(') {
      parenDepth += 1;
      rhsNonSpaceLen += 1;
      pos += 1;
      continue;
    }
    if (ch === ')') {
      if (parenDepth === 0) break;
      parenDepth -= 1;
      rhsNonSpaceLen += 1;
      pos += 1;
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      rhsNonSpaceLen += 1;
      pos += 1;
      continue;
    }
    if (ch === '}') {
      if (braceDepth === 0) break;
      braceDepth -= 1;
      rhsNonSpaceLen += 1;
      pos += 1;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      rhsNonSpaceLen += 1;
      pos += 1;
      continue;
    }
    if (ch === ']') {
      if (bracketDepth === 0) break;
      bracketDepth -= 1;
      rhsNonSpaceLen += 1;
      pos += 1;
      continue;
    }

    if (atTopLevel && ch === ',') {
      break;
    }

    // Period ends sentence unless part of a decimal number (e.g. 0.5)
    if (atTopLevel && ch === '.') {
      const prevDigit = pos > startIdx && /\d/.test(text[pos - 1]);
      const nextDigit = pos + 1 < text.length && /\d/.test(text[pos + 1]);
      if (!(prevDigit && nextDigit)) break;
    }

    // Stop at ordinary English prose words at top level (3+ lowercase letters not in math vocab)
    if (atTopLevel && /[a-z]/.test(ch) && (pos === startIdx + eqOffset || /\s/.test(text[pos - 1]))) {
      const wordMatch = /^[a-z]{3,}(?![A-Za-z0-9_^({])/.exec(text.slice(pos));
      if (wordMatch && !KNOWN_MATH_WORDS.has(wordMatch[0].toLowerCase())) {
        break;
      }
    }

    // Allow characters valid in math formulas
    if (
      /[A-Za-z0-9α-ωΓΔΘΛΞΠΣΦΨΩϵϕ_^'*\-+=/·×÷±≤≥≠≈∈∉⊂⊆∪∩∑∏∫∂∇∞→←↔⇒⌊⌋⌈⌉‖⊤⊥⊙⊕⊗−–.,\s]/.test(
        ch
      )
    ) {
      if (!/\s/.test(ch)) rhsNonSpaceLen += 1;
      pos += 1;
      continue;
    }

    break;
  }

  if (parenDepth !== 0 || braceDepth !== 0 || bracketDepth !== 0 || rhsNonSpaceLen === 0) {
    return null;
  }

  const candidate = text.slice(startIdx, pos).trim();
  const eqIdx = candidate.indexOf('=');
  if (eqIdx === -1) return null;
  const rhs = candidate.slice(eqIdx + 1).trim();
  if (!rhs) return null;

  // Reject trivial prose false positives like "a = the"
  if (/^[a-z]{3,}$/.test(rhs) && !KNOWN_MATH_WORDS.has(rhs)) {
    return null;
  }

  return candidate;
}

function pushPlainChunk(
  out: InlineSegment[],
  chunk: string,
  mode: MathHeuristicMode
): void {
  if (!chunk) return;
  if (mode === 'none') {
    out.push({ type: 'text', content: chunk });
    return;
  }

  let textBuf = '';
  const flushText = () => {
    if (textBuf) {
      out.push({ type: 'text', content: textBuf });
      textBuf = '';
    }
  };

  let i = 0;
  while (i < chunk.length) {
    const rest = chunk.slice(i);
    const boundaryBefore = isIdentBoundaryBefore(chunk, i);

    if (boundaryBefore) {
      // 1. Protect non-math tokens from heuristic matching
      const skipMatch =
        SKIP_URL_RE.exec(rest) ||
        SKIP_FILE_RE.exec(rest) ||
        SKIP_VERSION_RE.exec(rest) ||
        SKIP_BLOCK_ID_RE.exec(rest) ||
        SKIP_SNAKE_CASE_RE.exec(rest) ||
        SKIP_UPPER_CONST_RE.exec(rest);
      if (skipMatch) {
        textBuf += skipMatch[0];
        i += skipMatch[0].length;
        continue;
      }

      // 2. Compound or inline equations (balanced delimiters, long equations supported)
      const eqMatch = matchPlainEquationAt(chunk, i);
      if (eqMatch) {
        flushText();
        out.push({ type: 'math', content: eqMatch, displayMode: false, isExplicit: false });
        i += eqMatch.length;
        continue;
      }

      // 3. Scientific notation: 10^-5, 10^{-6}, 2.3×10^-4, 10^3
      const sciMatch = SCI_NOTATION_RE.exec(rest);
      if (sciMatch) {
        flushText();
        out.push({ type: 'math', content: sciMatch[0], displayMode: false, isExplicit: false });
        i += sciMatch[0].length;
        continue;
      }

      // 4. Big-O & math function calls like O(N log N), pinv(H), sqrt(d_h)
      const funcMatch = BIG_O_RE.exec(rest) || MATH_FUNC_CALL_RE.exec(rest);
      if (funcMatch) {
        flushText();
        out.push({ type: 'math', content: funcMatch[0], displayMode: false, isExplicit: false });
        i += funcMatch[0].length;
        continue;
      }

      // 5. Tensor shapes / math tuples like (B, H, L, d_h) or [N_f, N_bc]
      const shapeMatch = SHAPE_TUPLE_RE.exec(rest);
      if (shapeMatch) {
        const openBracket = shapeMatch[1];
        const closeBracket = shapeMatch[2];
        const bracketsMatch =
          (openBracket === '(' && closeBracket === ')') ||
          (openBracket === '[' && closeBracket === ']');
        const fullShape = shapeMatch[0];
        if (bracketsMatch && (mode === 'full' || hasExplicitMathMarker(fullShape))) {
          flushText();
          if (mode === 'safe') {
            out.push({ type: 'math', content: fullShape, displayMode: false, isExplicit: false });
          } else {
            out.push({ type: 'shape', content: fullShape });
          }
          i += fullShape.length;
          continue;
        }
      }

      // 6. Braced sub/superscript tokens: ξ_{C^0}^{(i)}, X_{bc,I_2}^{(i)}, W^{(i)T}, c^{(i)}
      const bracedMatch = BRACED_MATH_TOKEN_RE.exec(rest);
      if (bracedMatch) {
        flushText();
        out.push({ type: 'math', content: bracedMatch[0], displayMode: false, isExplicit: false });
        i += bracedMatch[0].length;
        continue;
      }

      // 7. Star-subscript tokens: N*_cell, x*_i
      const starSubMatch = STAR_SUB_TOKEN_RE.exec(rest);
      if (starSubMatch) {
        flushText();
        out.push({ type: 'math', content: starSubMatch[0], displayMode: false, isExplicit: false });
        i += starSubMatch[0].length;
        continue;
      }

      // 8. Multi-letter uppercase prefix + short math subscript: NB_x, NB_y, NB_t
      const multiUpperMatch = MULTI_UPPER_SUB_RE.exec(rest);
      if (multiUpperMatch) {
        flushText();
        out.push({
          type: 'math',
          content: multiUpperMatch[0],
          displayMode: false,
          isExplicit: false,
        });
        i += multiUpperMatch[0].length;
        continue;
      }

      // 9. Greek letters or single-letter/numeric sub/superscripts: N_f, N_bc, L_2, C^0, φ
      const symMatch = GREEK_SYMBOL_RE.exec(rest) || SINGLE_SUB_OR_SUP_RE.exec(rest);
      if (symMatch) {
        flushText();
        out.push({ type: 'math', content: symMatch[0], displayMode: false, isExplicit: false });
        i += symMatch[0].length;
        continue;
      }
    }

    textBuf += chunk[i];
    i += 1;
  }

  flushText();
}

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

export function segmentMixedText(
  text: string,
  modeOrDisable: MathHeuristicMode | boolean = 'full'
): InlineSegment[] {
  const mode: MathHeuristicMode =
    typeof modeOrDisable === 'boolean' ? (modeOrDisable ? 'none' : 'full') : modeOrDisable;

  const segments: InlineSegment[] = [];
  let textBuf = '';
  let i = 0;

  const flushText = () => {
    if (!textBuf) return;
    pushPlainChunk(segments, textBuf, mode);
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
  /** Disable plain-text heuristics completely (legacy shorthand for heuristicMode="none"). */
  disablePlainHeuristics?: boolean;
  /** Fine-grained heuristic mode: "full" (default), "safe" (prose-friendly math without false-positive pills), or "none". */
  heuristicMode?: MathHeuristicMode;
}

/**
 * Renders mixed Chinese/English prose containing explicit LaTeX ($...$, $$...$$,
 * \(...\), \[...\]) and optional plain-text math symbols/equations & tensor shapes.
 */
export const MathText = memo(function MathText({
  text,
  className = '',
  disablePlainHeuristics = false,
  heuristicMode,
}: MathTextProps) {
  const effectiveMode: MathHeuristicMode =
    heuristicMode ?? (disablePlainHeuristics ? 'none' : 'full');

  const segments = useMemo(() => {
    if (!text) return [];
    const sanitized = stripLeakedBlockIds(text);
    if (!sanitized) return [];
    return segmentMixedText(sanitized, effectiveMode);
  }, [text, effectiveMode]);

  if (!text) return null;

  return (
    <span className={className}>
      {segments.map((seg, idx) => {
        if (seg.type === 'text') {
          return <Fragment key={idx}>{seg.content}</Fragment>;
        }
        if (seg.type === 'shape') {
          const shapeHasMath = hasExplicitMathMarker(seg.content);
          const shapeHtml = shapeHasMath
            ? renderKatexHtml(plainMathToLatex(seg.content), false)
            : null;
          return (
            <span
              key={idx}
              className="inline-block font-mono text-[0.9em] px-1.5 py-0.5 mx-0.5 rounded-md bg-paper-100/90 dark:bg-slate-800 border border-paper-200/80 dark:border-slate-700 text-ink-800 dark:text-slate-200 align-baseline"
            >
              {shapeHtml ? (
                <span dangerouslySetInnerHTML={{ __html: shapeHtml }} />
              ) : (
                seg.content
              )}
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
        const isLongFormula = seg.content.length >= 44;
        return (
          <span
            key={idx}
            className={
              isLongFormula
                ? 'inline-block max-w-full overflow-x-auto overflow-y-visible align-bottom mx-[0.5px] pb-[1px]'
                : 'inline align-baseline mx-[0.5px]'
            }
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      })}
    </span>
  );
});

export function containsCjk(str: string): boolean {
  return /[\u4e00-\u9fff]/.test(str);
}

interface TensorShapeBadgeProps {
  inShape?: string | null;
  outShape?: string | null;
  compact?: boolean;
}

export const TensorShapeBadge = memo(function TensorShapeBadge({
  inShape,
  outShape,
  compact = false,
}: TensorShapeBadgeProps) {
  const cleanIn = inShape?.trim() || 'N/A';
  const cleanOut = outShape?.trim() || 'N/A';
  const hasShapes = cleanIn !== 'N/A' || cleanOut !== 'N/A';
  const useSans = containsCjk(cleanIn) || containsCjk(cleanOut);

  if (!hasShapes) {
    return (
      <span className="font-mono text-[10px] text-ink-400 dark:text-slate-500">Shape: N/A</span>
    );
  }

  const renderShapeText = (val: string) => {
    if (val === 'N/A') return val;
    if (/[_^${}α-ωΓΔΘΛΞΠΣΦΨΩϵϕ×·]/.test(val)) {
      return <MathText text={val} heuristicMode="safe" />;
    }
    return val;
  };

  if (compact) {
    return (
      <div
        className={`flex items-center gap-1 leading-tight text-ink-700 dark:text-slate-300 min-w-0 ${
          useSans ? 'font-sans text-[11px]' : 'font-mono pp-tabular text-[10.5px]'
        }`}
        title={formatPlainMathForTooltip(`${cleanIn} → ${cleanOut}`)}
      >
        <span className="truncate px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-800 border border-black/10 dark:border-slate-700">
          {renderShapeText(cleanIn)}
        </span>
        <span className="text-ink-400 dark:text-slate-500 shrink-0">→</span>
        <span className="truncate px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-800 border border-black/10 dark:border-slate-700">
          {renderShapeText(cleanOut)}
        </span>
      </div>
    );
  }

  return (
    <div
      className={`flex items-center flex-wrap gap-1.5 text-ink-900 dark:text-slate-100 ${
        useSans ? 'font-sans text-[12px]' : 'font-mono pp-tabular text-[11.5px]'
      }`}
    >
      <span className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 border border-paper-200 dark:border-slate-700 shadow-sm break-words max-w-full overflow-x-auto">
        {renderShapeText(cleanIn)}
      </span>
      <span className="text-ink-400 dark:text-slate-500 font-sans text-xs">→</span>
      <span className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 border border-paper-200 dark:border-slate-700 shadow-sm break-words max-w-full overflow-x-auto">
        {renderShapeText(cleanOut)}
      </span>
    </div>
  );
});
