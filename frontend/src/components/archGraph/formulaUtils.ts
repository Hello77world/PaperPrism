export type FormulaRefKind = 'formula' | 'equation_ref' | 'section' | 'location';

export interface ClassifiedFormulaRef {
  kind: FormulaRefKind;
  title: string;
  text: string;
  renderAsMath: boolean;
  pillText: string;
}

const SECTION_REF_RE =
  /^(?:(?:Secs?\.?|Sections?|Ch(?:ap(?:ter)?)?\.?|App(?:endix|x)?\.?|§+|Part)\s*[A-Z0-9]+(?:\.[A-Za-z0-9]+)*(?:\s*[-–—~&,\/]\s*(?:(?:Secs?\.?|Sections?|§+)?\s*[A-Z0-9]+(?:\.[A-Za-z0-9]+)*))*|第\s*[一二三四五六七八九十百0-9]+(?:\.[0-9]+)*\s*[章节部分]|附录\s*[A-Z0-9一二三四五六七八九十]+)(?:\s*[\(（][^()（）]{1,24}[\)）])?$/i;

const LOCATION_REF_RE =
  /^(?:(?:Figs?\.?|Figures?|Tables?|Tabs?\.?|Alg(?:orithm|o)?\.?|Thm\.?|Theorems?|Lemmas?|Props?\.?|Propositions?|Defs?\.?|Definitions?|Listings?|Box|Pages?|P\.?)\s*[A-Z0-9]+(?:\.[A-Za-z0-9]+)*[a-z]?(?:\s*[-–—~&,\/]\s*(?:(?:Figs?\.?|Tables?|Tabs?\.?|Alg\.?|Secs?\.?|§+|P\.?)?\s*[A-Z0-9]+(?:\.[A-Za-z0-9]+)*[a-z]?))*|[图表]\s*[A-Z0-9]+(?:[-–.][A-Z0-9]+)*[a-z]?|(?:算法|定理|引理|命题|定义)\s*[A-Z0-9]+(?:\.[0-9]+)*)(?:\s*[\(（][^()（）]{1,24}[\)）])?$/i;

const PURE_EQ_REF_RE =
  /^(?:(?:Eqs?\.?|Equations?|Formulas?)\s*\(?[A-Z0-9]+(?:\.[0-9]+)*[a-z]?\)?(?:\s*[-–—~&,\/]\s*\(?[A-Z0-9]+(?:\.[0-9]+)*[a-z]?\)?)*|(?:公式|式)\s*\(?[0-9]+(?:\.[0-9]+)*[a-z]?\)?)$/i;

const HAS_MATH_SYNTAX_RE =
  /(\\[a-zA-Z]+|\$|[=≈≤≥≠∑∏∫∂∇∈∉⊂⊆∪∩∞→←↔⇒±×÷·⊙⊕⊗^_]|(?:\b(?:softmax|sigmoid|exp|log|min|max|arg\s*min|arg\s*max|sqrt|norm|kl)\s*\())/i;

export function isMeaningfulShapeToken(v?: string | null): boolean {
  if (!v) return false;
  const t = v.trim().toLowerCase();
  return (
    Boolean(t) &&
    !['n/a', 'na', 'none', 'null', '-', '—', '无', '未知', 'undefined'].includes(t)
  );
}

export function hasMeaningfulShape(inShape?: string | null, outShape?: string | null): boolean {
  return isMeaningfulShapeToken(inShape) || isMeaningfulShapeToken(outShape);
}

export function classifyFormulaRef(raw?: string | null): ClassifiedFormulaRef | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (['n/a', 'na', 'none', 'null', '-', '—', '无', 'undefined'].includes(lower)) {
    return null;
  }

  if (/^(?:Eqs?\.?|Equations?)\s*\(?[A-Z0-9]+(?:\.[0-9]+)*[a-z]?\)?\s*[:\-–]\s*.+/i.test(trimmed)) {
    const eqHead =
      trimmed.match(/^(Eqs?\.?\s*\(?[A-Z0-9]+(?:\.[0-9]+)*[a-z]?\)?)/i)?.[1] ?? '含公式';
    return {
      kind: 'formula',
      title: '对应公式',
      text: trimmed,
      renderAsMath: true,
      pillText: eqHead.length <= 14 ? eqHead : '含公式',
    };
  }

  if (SECTION_REF_RE.test(trimmed) && !HAS_MATH_SYNTAX_RE.test(trimmed)) {
    const shortRef =
      trimmed.length <= 14
        ? trimmed
        : trimmed
            .match(
              /^(?:Secs?\.?|Sections?|§+|Ch\.?|App\.?|第\s*[0-9一二三四五六七八九十]+(?:\.[0-9]+)*\s*[章节])\s*[A-Z0-9.]*/i
            )?.[0]
            ?.trim() || '对应章节';
    return {
      kind: 'section',
      title: '对应章节',
      text: trimmed,
      renderAsMath: false,
      pillText: shortRef.length <= 14 ? shortRef : '对应章节',
    };
  }

  if (LOCATION_REF_RE.test(trimmed) && !HAS_MATH_SYNTAX_RE.test(trimmed)) {
    const shortRef =
      trimmed.length <= 14
        ? trimmed
        : trimmed
            .match(
              /^(?:Figs?\.?|Tables?|Tabs?\.?|Alg\.?|Algorithm|Thm\.?|图|表|算法)\s*[A-Z0-9.]+/i
            )?.[0]
            ?.trim() || '对应位置';
    return {
      kind: 'location',
      title: '对应位置',
      text: trimmed,
      renderAsMath: false,
      pillText: shortRef.length <= 14 ? shortRef : '对应位置',
    };
  }

  if (PURE_EQ_REF_RE.test(trimmed)) {
    return {
      kind: 'equation_ref',
      title: '对应公式',
      text: trimmed,
      renderAsMath: false,
      pillText: trimmed.length <= 14 ? trimmed : '含公式',
    };
  }

  if (HAS_MATH_SYNTAX_RE.test(trimmed) || /[α-ωΓΔΘΛΞΠΣΦΨΩϵϕ]/.test(trimmed)) {
    return {
      kind: 'formula',
      title: '对应公式',
      text: trimmed,
      renderAsMath: true,
      pillText: trimmed.length <= 14 ? trimmed : '含公式',
    };
  }

  const looksLikeSection =
    /\b(?:sec(?:tion)?s?\.?|ch(?:apter)?\.?|app(?:endix)?\.?)\b|§|第\s*[0-9一二三四五六七八九十]+\s*[章节]/i.test(
      trimmed
    );
  return {
    kind: looksLikeSection ? 'section' : 'location',
    title: looksLikeSection ? '对应章节' : '对应位置',
    text: trimmed,
    renderAsMath: false,
    pillText: trimmed.length <= 14 ? trimmed : looksLikeSection ? '对应章节' : '对应位置',
  };
}

export function compactFormulaPill(formulaRef: string | null | undefined): string | null {
  return classifyFormulaRef(formulaRef)?.pillText ?? null;
}

/**
 * Extract a concise, single-line core role description from a node's summary
 * for low-density default card presentation.
 */
export function extractOneLineRole(summary?: string | null, maxLen = 44): string {
  const raw = (summary || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const firstClause = raw.split(/[。！？\n]/)[0]?.trim() || raw;
  const cleaned = firstClause.replace(/[；;,，:：]+$/g, '').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}
