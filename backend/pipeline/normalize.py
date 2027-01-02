from __future__ import annotations

import json
import re
import sys
from typing import Any

from backend.pipeline.domain_profiles import (
    default_diagram_mode_for_paper_type,
    get_domain_profile,
    infer_domain_from_paper_type,
    is_survey_paper_type,
    normalize_concrete_domain,
    normalize_domain_preset,
)
from backend.schemas import (
    VALID_DIAGRAM_MODES,
    VALID_PAPER_TYPES,
    Anchor,
    ArchEdge,
    ArchNode,
    ArchitectureGraph,
    GlossaryItem,
    InnovationItem,
    PaperMeta,
    SurveyMethodFamily,
    SurveyOverview,
    normalize_diagram_mode_value,
    normalize_paper_type_value,
)
from backend.services.llm_client import (
    LLMConfig,
    TokenUsage,
    UnifiedLLMClient,
)
from backend.storage import db as _default_db

_FALLBACK_LLM_CLIENT = UnifiedLLMClient()


def _resolve_default_llm_client() -> UnifiedLLMClient:
    """Resolve default_llm_client dynamically via extractor module so monkeypatches always apply."""
    mod = sys.modules.get("backend.pipeline.extractor")
    if mod is not None:
        client = getattr(mod, "default_llm_client", None)
        if client is not None:
            return client
    return _FALLBACK_LLM_CLIENT


def _resolve_db() -> Any:
    """Resolve storage db module dynamically via extractor module so monkeypatches always apply."""
    mod = sys.modules.get("backend.pipeline.extractor")
    if mod is not None:
        ext_db = getattr(mod, "db", None)
        if ext_db is not None:
            return ext_db
    return _default_db


_GENERIC_BANNED_TERMS = {
    "mlp",
    "softmax",
    "relu",
    "gelu",
    "silu",
    "adam",
    "adamw",
    "sgd",
    "dropout",
    "batchnorm",
    "batch normalization",
    "layernorm",
    "layer normalization",
    "backpropagation",
    "gradient descent",
    "cnn",
    "rnn",
    "lstm",
    "gpu",
    "tpu",
    "pytorch",
    "cross-entropy",
    "cross entropy",
}

_VALID_PAPER_TYPES = set(VALID_PAPER_TYPES)

_VALID_DIAGRAM_MODES = set(VALID_DIAGRAM_MODES)

_VALID_DIFF_TAGS = {"backbone", "proposed", "modified", "loss", "io"}

_VALID_PARAM_STATES = {"trainable", "frozen", "none"}

_VALID_EDGE_KINDS = {"flow", "skip", "cross", "loss"}

_VALID_INNOVATION_STATUS = {"verified", "unverified"}

_VALID_INNOVATION_CATEGORIES = {"innovation", "taxonomy", "comparison", "benchmark", "challenge", "trend"}

_VALID_GLOSSARY_KINDS = {"paper_term", "symbol"}

_HEADING_PREFIX_RE = (
    r"^(?:"
    r"(?:\d+(?:\.\d+)*|[IVX]+)\.?\s+"
    r"|[一二三四五六七八九十]+[、.．]\s*"
    r"|[（(][一二三四五六七八九十\d]+[)）]\s*"
    r"|第[一二三四五六七八九十\d]+[章节部分]\s*"
    r")?"
)

_SEC_RE_ABSTRACT = re.compile(_HEADING_PREFIX_RE + r"(?:abstract\b|摘\s*要)", re.IGNORECASE)

_SEC_RE_INTRO = re.compile(
    _HEADING_PREFIX_RE + r"(?:introduction\b|引\s*言|绪\s*论|问题提出|研究背景)",
    re.IGNORECASE,
)

_SEC_RE_RELATED = re.compile(
    _HEADING_PREFIX_RE
    + r"(?:(?:related\s+work|prior\s+work|literature(?:\s+review)?|background|institutional\s+background|theoretical\s+background)\b|"
    r"文献综述|相关研究|研究综述|理论基础)",
    re.IGNORECASE,
)

_SEC_RE_METHOD_STRICT = re.compile(
    _HEADING_PREFIX_RE
    + r"(?:(?:materials?\s+and\s+methods?|methods?\s+and\s+materials?|patients?\s+and\s+methods?|"
    r"experimental\s+(?:section|procedures?|protocol|methods?|design)|study\s+design|star\s+methods?|"
    r"data\s+and\s+(?:methodology|variables|sample)|empirical\s+(?:strategy|framework)|"
    r"identification(?:\s+strategy)?|research\s+(?:design|methods?|framework)|"
    r"computational\s+(?:details?|methods?)|system\s+(?:design|architecture|model))\b|"
    r"研究方法|材料与方法|实验方法|实验材料|研究设计|模型构建|模型设定|识别策略|数据与方法|变量说明|系统设计|制备方法)",
    re.IGNORECASE,
)

_SEC_RE_METHOD = re.compile(
    _HEADING_PREFIX_RE
    + r"(?:(?:method|methods|methodology|approach|architecture|model|framework|"
    r"proposed|algorithm|formulation|preliminaries|design|pipeline|training|overview|"
    r"synthesis|characterization|fabrication|implementation|econometric\s+model|hypotheses?|statistical\s+analysis)\b|"
    r"理论分析|研究假设|模型|方法|合成|制备|机理)",
    re.IGNORECASE,
)

_SEC_RE_EXPERIMENTS = re.compile(
    _HEADING_PREFIX_RE
    + r"(?:(?:experiments?|experimental\s+(?:results?|setup|evaluation)|evaluation|results?(?:\s+and\s+discussion)?|"
    r"ablation|analysis|benchmarks?|empirical(?:\s+(?:results?|analysis))?|"
    r"robustness(?:\s+(?:checks?|tests?))?|heterogeneity|mechanism(?:\s+analysis)?|"
    r"clinical\s+outcomes?|validation|case\s+stud(?:y|ies)|simulation|performance|findings)\b|"
    r"实证分析|实证结果|基准回归|稳健性检验|异质性分析|机制检验|机制分析|实验结果|结果与分析|结果与讨论|结果|性能评估|仿真分析)",
    re.IGNORECASE,
)

_SEC_RE_CONCLUSION = re.compile(
    _HEADING_PREFIX_RE
    + r"(?:(?:conclusion|conclusions|concluding|limitations?|discussion|broader\s+impact|future\s+work|"
    r"policy\s+implications?|clinical\s+implications?)\b|"
    r"结\s*论|结论与展望|结论与启示|政策建议|研究局限|讨\s*论|总结)",
    re.IGNORECASE,
)

_SEC_RE_REFERENCES = re.compile(
    _HEADING_PREFIX_RE + r"(?:(?:references|bibliography|acknowledg(?:e)?ments?)\b|参考文献|致\s*谢)",
    re.IGNORECASE,
)

_SEC_RE_APPENDIX = re.compile(
    _HEADING_PREFIX_RE + r"(?:(?:appendix|supplementary)\b|附\s*录|补充材料)",
    re.IGNORECASE,
)

def format_sse(event: str, data: dict[str, Any]) -> str:
    payload = json.dumps(data, ensure_ascii=False)
    return f"event: {event}\ndata: {payload}\n\n"

def _block_sort_key(b: dict[str, Any]) -> tuple[int, int, int]:
    bid = str(b.get("block_id", ""))
    is_table = 1 if "_t" in bid else 0
    m = re.search(r"_[bt](\d+)$", bid)
    idx = int(m.group(1)) if m else 0
    return (int(b.get("page", 1)), is_table, idx)

def _classify_heading_role(heading_text: str) -> str:
    txt = heading_text.strip()
    if _SEC_RE_REFERENCES.match(txt):
        return "references"
    if _SEC_RE_APPENDIX.match(txt):
        return "appendix"
    if _SEC_RE_ABSTRACT.match(txt):
        return "front"
    if _SEC_RE_INTRO.match(txt):
        return "intro"
    if _SEC_RE_RELATED.match(txt):
        return "related"
    if _SEC_RE_METHOD_STRICT.match(txt):
        return "method"
    if _SEC_RE_EXPERIMENTS.match(txt):
        return "experiments"
    if _SEC_RE_CONCLUSION.match(txt):
        return "conclusion"
    if _SEC_RE_METHOD.match(txt):
        return "method"
    return "other"

def _format_block_line(b: dict[str, Any]) -> str:
    return f"[{b['block_id']}] ({b.get('type', 'text')}) {str(b.get('text', '')).strip()}"

def _partition_blocks_by_role(blocks: dict[str, dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    ordered = sorted(blocks.values(), key=_block_sort_key)
    buckets: dict[str, list[dict[str, Any]]] = {
        "front": [],
        "intro": [],
        "related": [],
        "method": [],
        "experiments": [],
        "conclusion": [],
        "appendix": [],
        "references": [],
    }

    current_role = "front"
    for b in ordered:
        text = str(b.get("text", "")).strip()
        if not text:
            continue
        btype = str(b.get("type", "text"))

        if btype == "heading":
            detected = _classify_heading_role(text)
            if detected != "other":
                current_role = detected
            elif current_role == "front":
                # Numbered section after front matter defaults to method if not matched earlier
                if re.match(r"^[234]\b", text):
                    current_role = "method"

        # Tables and Table captions are critical evidence for ablation verification:
        # route them to experiments unless clearly in method/front
        if btype == "table" and current_role not in ("experiments", "method"):
            buckets["experiments"].append(b)
        else:
            buckets[current_role].append(b)

    return buckets

def _take_within_budget(items: list[dict[str, Any]], char_budget: int) -> tuple[list[str], int]:
    lines: list[str] = []
    used = 0
    for b in items:
        line = _format_block_line(b)
        cost = len(line) + 1
        if used + cost > char_budget:
            if not lines and char_budget > 80:
                lines.append(line[: char_budget - 4] + "...")
                used = char_budget
            break
        lines.append(line)
        used += cost
    return lines, used

def _assemble_role_budgeted_context(
    blocks: dict[str, dict[str, Any]],
    *,
    role_groups: list[tuple[str, list[str], float]],
    max_chars: int,
) -> str:
    """Assemble context using role budgets; short papers pass through cleanly, long papers keep Method + Experiments/Tables."""
    buckets = _partition_blocks_by_role(blocks)

    # Fast path: if all non-reference blocks already fit in max_chars, keep full natural reading order
    non_ref_blocks = [
        b
        for role in ("front", "intro", "related", "method", "experiments", "conclusion", "appendix")
        for b in buckets[role]
    ]
    non_ref_blocks.sort(key=_block_sort_key)
    full_lines = [_format_block_line(b) for b in non_ref_blocks]
    full_len = sum(len(x) + 1 for x in full_lines)
    if full_len <= max_chars:
        return "\n".join(full_lines)

    # Budgeted path: distribute character budgets across role groups and recycle surplus
    group_blocks: list[tuple[str, list[dict[str, Any]], float]] = []
    for title, roles, ratio in role_groups:
        merged: list[dict[str, Any]] = []
        for r in roles:
            merged.extend(buckets.get(r, []))
        merged.sort(key=_block_sort_key)
        group_blocks.append((title, merged, ratio))

    # First pass: compute exact raw length of each group to reallocate unused quota
    raw_lens = [sum(len(_format_block_line(b)) + 1 for b in blks) for _, blks, _ in group_blocks]
    initial_budgets = [int(max_chars * ratio) for _, _, ratio in group_blocks]

    surplus = 0
    needs_more: list[int] = []
    allocated = list(initial_budgets)
    for i, (rlen, bud) in enumerate(zip(raw_lens, initial_budgets, strict=True)):
        if rlen < bud:
            surplus += bud - rlen
            allocated[i] = rlen
        elif rlen > bud:
            needs_more.append(i)

    if surplus > 0 and needs_more:
        share_total = sum(group_blocks[i][2] for i in needs_more) or 1.0
        for i in needs_more:
            allocated[i] += int(surplus * (group_blocks[i][2] / share_total))

    sections_out: list[str] = []
    for (title, blks, _ratio), budget in zip(group_blocks, allocated, strict=True):
        if not blks or budget <= 0:
            continue
        lines, _ = _take_within_budget(blks, budget)
        if lines:
            sections_out.append(f"=== {title} ===")
            sections_out.extend(lines)
            if len(lines) < len(blks):
                sections_out.append(f"...[{title} 已按配额保留前 {len(lines)}/{len(blks)} 个核心区块]...")

    if buckets["related"]:
        sections_out.append(f"...[Related Work 共 {len(buckets['related'])} 个区块已折叠以优先保留方法与消融实验]...")

    return "\n".join(sections_out)

def build_stage1_context(blocks: dict[str, dict[str, Any]], max_chars: int = 42000) -> str:
    """Stage 1 context prioritizes Abstract + Intro + Method + Conclusion (folding Related Work & References)."""
    return _assemble_role_budgeted_context(
        blocks,
        role_groups=[
            ("Abstract & Introduction", ["front", "intro"], 0.28),
            ("Method & Core Formulation", ["method"], 0.44),
            ("Experiments & Conclusion", ["experiments", "conclusion"], 0.28),
        ],
        max_chars=max_chars,
    )

_PAREN_DEF_RE = re.compile(
    r"\b([A-Z][A-Za-z0-9\-/]*(?:\s+[A-Za-z0-9\-/]+){0,5})\s*\(([A-Z][A-Za-z0-9\-/]{1,12})\)"
)

_TECH_TOKEN_RE = re.compile(
    r"\b(?:[A-Z]{2,}[A-Za-z0-9\-]{0,10}|[A-Z][a-z]+[A-Z][A-Za-z0-9\-]{1,18}|[A-Za-z]{2,8}\-[A-Z][A-Za-z0-9\-]{1,12})\b"
)

_CANDIDATE_IGNORE_TOKENS = {
    "THE", "AND", "FOR", "WITH", "FROM", "THAT", "THIS", "INTO", "OVER", "UNDER",
    "FIG", "FIGS", "FIGURE", "TAB", "TABLE", "TABLES", "EQ", "EQS", "SEC", "SECTION",
    "APP", "APPENDIX", "ALG", "ALGORITHM", "REF", "REFS", "PDF", "URL", "HTTP", "HTTPS",
    "DOI", "ISSN", "ISBN", "IEEE", "ACM", "CVPR", "ICML", "NEURIPS", "ICLR", "ACL", "EMNLP",
    "AAAI", "IJCAI", "ARXIV", "USA", "UK", "EU", "II", "III", "VI", "VII", "VIII", "IX",
    "ET", "AL", "VS", "EG", "IE", "ETC", "NO", "NUM", "ID", "ALL", "OUR", "OURS", "NEW",
    "BASE", "MODEL", "METHOD", "DATA", "TEST", "TRAIN", "EVAL", "RESULTS", "ABSTRACT",
    "INTRODUCTION", "CONCLUSION", "DISCUSSION", "REFERENCES", "METHODS", "EXPERIMENTS",
}

def _term_normalized_keys(term: str) -> set[str]:
    """Extract normalized lookup keys (full string + parenthetical abbr + stem before paren) for deduplication."""
    raw = (term or "").strip()
    if not raw:
        return set()
    keys = {raw.lower()}
    m = re.match(r"^(.*?)\s*\(([^()]{1,24})\)\s*$", raw)
    if m:
        stem = m.group(1).strip().lower()
        abbr = m.group(2).strip().lower()
        if len(stem) >= 3:
            keys.add(stem)
        if len(abbr) >= 2:
            keys.add(abbr)
    return keys

def extract_candidate_terms_hint(
    blocks: dict[str, dict[str, Any]],
    *,
    existing_terms: list[str] | None = None,
    banned_terms: frozenset[str] | set[str] | None = None,
    max_candidates: int = 32,
) -> list[str]:
    """Deterministically scan ALL non-reference blocks for parenthetical acronyms & repeated technical terms."""
    if not blocks:
        return []

    existing_keys: set[str] = set()
    for t in existing_terms or []:
        existing_keys.update(_term_normalized_keys(t))

    banned_low = {b.lower() for b in (banned_terms or set())}

    buckets = _partition_blocks_by_role(blocks)
    scan_blocks = [
        b
        for role in ("front", "intro", "related", "method", "experiments", "conclusion", "appendix")
        for b in buckets[role]
    ]
    if not scan_blocks:
        scan_blocks = list(blocks.values())

    paren_defs: dict[str, str] = {}  # abbr_lower -> "Full Name (ABBR)"
    token_counts: dict[str, int] = {}
    token_display: dict[str, str] = {}

    for b in scan_blocks:
        txt = str(b.get("text") or "")
        if not txt:
            continue

        for m in _PAREN_DEF_RE.finditer(txt):
            full_phrase = re.sub(r"\s+", " ", m.group(1)).strip(" -/")
            abbr = m.group(2).strip(" -/")
            abbr_up = abbr.upper()
            abbr_low = abbr.lower()
            if (
                len(abbr) < 2
                or abbr_up in _CANDIDATE_IGNORE_TOKENS
                or abbr_low in banned_low
                or abbr_low in existing_keys
                or full_phrase.lower() in banned_low
                or full_phrase.lower() in existing_keys
                or abbr.isdigit()
            ):
                continue
            # Keep only plausible multi-word or hyphenated definitions (avoid leading stopwords like "The Model")
            words = full_phrase.split()
            while words and words[0].lower() in {"the", "a", "an", "our", "this", "these", "for", "with", "using", "via", "of", "in", "on", "by", "to", "and"}:
                words.pop(0)
            cleaned_full = " ".join(words).strip()
            if not cleaned_full or len(cleaned_full) < len(abbr):
                continue
            if cleaned_full.lower() in existing_keys or cleaned_full.lower() in banned_low:
                continue
            if abbr_low not in paren_defs:
                paren_defs[abbr_low] = f"{cleaned_full} ({abbr})"

        for tok in _TECH_TOKEN_RE.findall(txt):
            tok_clean = tok.strip("-/")
            if len(tok_clean) < 2 or tok_clean.isdigit():
                continue
            up = tok_clean.upper()
            low = tok_clean.lower()
            if up in _CANDIDATE_IGNORE_TOKENS or low in banned_low or low in existing_keys:
                continue
            token_counts[low] = token_counts.get(low, 0) + 1
            if low not in token_display:
                token_display[low] = tok_clean

    candidates: list[str] = []
    seen_keys: set[str] = set()

    # 1. Parenthetical definitions first (highest signal: explicitly defined in the paper)
    for abbr_low, label in paren_defs.items():
        if abbr_low in seen_keys:
            continue
        seen_keys.add(abbr_low)
        seen_keys.update(_term_normalized_keys(label))
        candidates.append(label)
        if len(candidates) >= max_candidates:
            return candidates

    # 2. Repeated technical acronyms / CamelCase / hyphenated identifiers (count >= 2)
    ranked_tokens = sorted(
        ((cnt, low) for low, cnt in token_counts.items() if cnt >= 2 and low not in seen_keys),
        key=lambda pair: (-pair[0], pair[1]),
    )
    for _cnt, low in ranked_tokens:
        disp = token_display[low]
        if low in seen_keys:
            continue
        seen_keys.add(low)
        candidates.append(disp)
        if len(candidates) >= max_candidates:
            break

    return candidates

def build_stage2_context(blocks: dict[str, dict[str, Any]], max_chars: int = 44000) -> str:
    """Stage 2 context strictly budgets Method 55% + Experiments/Ablation/Tables 30% + Intro/Conclusion 15%."""
    return _assemble_role_budgeted_context(
        blocks,
        role_groups=[
            ("Introduction & Conclusion", ["front", "intro", "conclusion"], 0.15),
            ("Method & Architecture", ["method"], 0.55),
            ("Experiments, Ablations & Tables", ["experiments", "appendix"], 0.30),
        ],
        max_chars=max_chars,
    )

_TOP_LEVEL_HEADING_RE = re.compile(
    r"^(?:"
    r"(?:\d+|[IVX]+)\.?\s+[A-Za-z\u4e00-\u9fff]"
    r"|[一二三四五六七八九十]+[、.．]\s*"
    r"|第[一二三四五六七八九十\d]+[章节部分]\s*"
    r"|(?:abstract|introduction|background|literature\s+review|related\s+work|taxonomy|overview|"
    r"benchmarks?|datasets?|evaluation|discussion|open\s+(?:challenges?|problems?)|challenges?|"
    r"future\s+(?:work|directions?)|conclusions?|appendix|supplementary)\b"
    r"|摘\s*要|引\s*言|绪\s*论|文献综述|相关研究|分类体系|评测基准|讨论|挑战|展望|结\s*论|附\s*录"
    r")",
    re.IGNORECASE,
)

_SUBSECTION_HEADING_RE = re.compile(r"^\d+\.\d+")

def build_survey_context(blocks: dict[str, dict[str, Any]], max_chars: int = 48000) -> str:
    """Survey-aware stratified context: never folds Literature Review, prepends full outline, budgets evenly across chapters."""
    if not blocks:
        return ""

    ordered = sorted(blocks.values(), key=_block_sort_key)

    # Filter out References/Bibliography section only (keep Literature Review, Related Work, Background, Appendix)
    non_ref: list[dict[str, Any]] = []
    in_references = False
    for b in ordered:
        text = str(b.get("text", "")).strip()
        if not text:
            continue
        btype = str(b.get("type", "text"))
        if btype == "heading":
            role = _classify_heading_role(text)
            if role == "references":
                in_references = True
                continue
            elif in_references and role == "appendix":
                in_references = False
        if not in_references:
            non_ref.append(b)

    if not non_ref:
        non_ref = ordered

    # Build compact Full Section Outline from all non-reference headings
    heading_blocks = [b for b in non_ref if str(b.get("type", "")) == "heading"]
    outline_lines: list[str] = []
    outline_used = 0
    outline_budget = min(2400, max_chars // 10)
    for hb in heading_blocks:
        line = f"- [{hb['block_id']}] {str(hb.get('text', '')).strip()[:120]}"
        if outline_used + len(line) + 1 > outline_budget:
            break
        outline_lines.append(line)
        outline_used += len(line) + 1
    outline_str = (
        "=== 综述完整章节大纲 ===\n" + "\n".join(outline_lines) + "\n"
        if outline_lines
        else ""
    )

    body_budget = max(4000, max_chars - len(outline_str) - 64)

    # Fast path: entire survey fits inside budget
    full_lines = [_format_block_line(b) for b in non_ref]
    if sum(len(x) + 1 for x in full_lines) <= body_budget:
        return f"{outline_str}=== 综述全文区块 ===\n" + "\n".join(full_lines)

    # Segment into top-level chapters so every taxonomy branch, benchmark table, and open challenge gets fair quota
    use_all_headings = len(heading_blocks) <= 14
    chapters: list[tuple[str, list[dict[str, Any]]]] = []
    cur_title = "Front Matter & Abstract"
    cur_blocks: list[dict[str, Any]] = []

    for b in non_ref:
        text = str(b.get("text", "")).strip()
        btype = str(b.get("type", "text"))
        is_top_heading = False
        if btype == "heading":
            if use_all_headings:
                is_top_heading = True
            elif not _SUBSECTION_HEADING_RE.match(text) and _TOP_LEVEL_HEADING_RE.match(text):
                is_top_heading = True
        if is_top_heading and cur_blocks:
            chapters.append((cur_title, cur_blocks))
            cur_title = text[:90]
            cur_blocks = [b]
        else:
            if is_top_heading and not cur_blocks:
                cur_title = text[:90]
            cur_blocks.append(b)
    if cur_blocks:
        chapters.append((cur_title, cur_blocks))

    # Equal base share per chapter + surplus reallocation from short chapters
    n_chap = max(len(chapters), 1)
    raw_lens = [sum(len(_format_block_line(b)) + 1 for b in blks) for _, blks in chapters]
    base_share = body_budget // n_chap
    allocated = [base_share] * n_chap
    surplus = 0
    needs_more: list[int] = []
    for i, rlen in enumerate(raw_lens):
        if rlen < allocated[i]:
            surplus += allocated[i] - rlen
            allocated[i] = rlen
        elif rlen > allocated[i]:
            needs_more.append(i)
    if surplus > 0 and needs_more:
        extra_each = surplus // len(needs_more)
        for i in needs_more:
            allocated[i] += extra_each

    sections_out: list[str] = []
    if outline_str:
        sections_out.append(outline_str.rstrip())

    for (chap_title, blks), budget in zip(chapters, allocated, strict=True):
        if not blks or budget <= 0:
            continue
        # Within each chapter, prioritize headings + comparison tables/captions, then body paragraphs in reading order
        priority_ids: set[str] = set()
        used = 0
        # Pass 1: headings & tables/captions (critical for survey taxonomy & comparison tables)
        for b in blks:
            if b.get("type") in ("heading", "table", "caption"):
                line = _format_block_line(b)
                cost = len(line) + 1
                if used + cost <= budget or not priority_ids:
                    priority_ids.add(str(b.get("block_id") or ""))
                    used += cost
        # Pass 2: fill remaining chapter budget with body/equation blocks in natural order
        selected_ids = set(priority_ids)
        for b in blks:
            bid = str(b.get("block_id") or "")
            if bid in selected_ids:
                continue
            line = _format_block_line(b)
            cost = len(line) + 1
            if used + cost > budget:
                continue
            selected_ids.add(bid)
            used += cost

        chosen_lines = [_format_block_line(b) for b in blks if str(b.get("block_id") or "") in selected_ids]
        if chosen_lines:
            sections_out.append(f"=== {chap_title} ===")
            sections_out.extend(chosen_lines)
            if len(chosen_lines) < len(blks):
                sections_out.append(f"...[{chap_title} 已按综述分层配额保留 {len(chosen_lines)}/{len(blks)} 个核心区块（优先保留小节标题与对比表格）]...")

    return "\n".join(sections_out)

def build_paper_context(blocks: dict[str, dict[str, Any]], max_chars: int = 44000) -> str:
    """Backward-compatible alias for Stage 2 section-budgeted paper context."""
    return build_stage2_context(blocks, max_chars=max_chars)

def build_lightweight_paper_context(
    blocks: dict[str, dict[str, Any]],
    *,
    max_chars: int = 12000,
    role_groups: list[tuple[str, list[str], float]] | None = None,
    include_outline: bool = True,
) -> str:
    """Build a compact, byte-stable paper context for lightweight auxiliary tasks (suggested questions, summary/terms revision).

    Includes a compact section outline plus tightly budgeted high-signal sections while folding References.
    Short papers that already fit inside `max_chars` are returned in full natural reading order.
    """
    if not blocks:
        return ""
    buckets = _partition_blocks_by_role(blocks)
    non_ref = [
        b
        for role in ("front", "intro", "related", "method", "experiments", "conclusion", "appendix")
        for b in buckets[role]
    ]
    non_ref.sort(key=_block_sort_key)
    if not non_ref:
        non_ref = sorted(blocks.values(), key=_block_sort_key)

    full_lines = [_format_block_line(b) for b in non_ref]
    if sum(len(x) + 1 for x in full_lines) <= max_chars:
        return "\n".join(full_lines)

    outline_str = ""
    if include_outline:
        headings = [b for b in non_ref if str(b.get("type") or "") == "heading"]
        outline_lines: list[str] = []
        outline_used = 0
        outline_budget = min(1800, max(400, max_chars // 6))
        for hb in headings:
            line = f"- [{hb['block_id']}] {str(hb.get('text') or '').strip()[:100]}"
            if outline_used + len(line) + 1 > outline_budget:
                break
            outline_lines.append(line)
            outline_used += len(line) + 1
        if outline_lines:
            outline_str = "=== 章节大纲 ===\n" + "\n".join(outline_lines) + "\n"

    body_budget = max(2000, max_chars - len(outline_str) - 32)
    groups = role_groups or [
        ("Abstract & Introduction", ["front", "intro"], 0.35),
        ("Method & Key Formulation", ["method"], 0.40),
        ("Experiments & Conclusion", ["conclusion", "experiments"], 0.25),
    ]
    body_str = _assemble_role_budgeted_context(blocks, role_groups=groups, max_chars=body_budget)
    return f"{outline_str}{body_str}".strip()

def _find_fallback_anchor(
    query_terms: list[str],
    blocks: dict[str, dict[str, Any]],
    default_anchor: str,
) -> str:
    lowered_queries = [q.strip().lower() for q in query_terms if q and len(q.strip()) >= 2]
    if lowered_queries:
        for bid, b in blocks.items():
            txt = str(b.get("text", "")).lower()
            for q in lowered_queries:
                if q in txt:
                    return bid
    return default_anchor

def _filter_anchors(
    raw_anchors: Any,
    valid_ids: set[str],
) -> list[str]:
    if isinstance(raw_anchors, str):
        raw_list = [raw_anchors]
    elif isinstance(raw_anchors, list):
        raw_list = [str(x).strip() for x in raw_anchors if x is not None]
    else:
        raw_list = []

    seen: set[str] = set()
    cleaned: list[str] = []
    for aid in raw_list:
        aid = aid.strip("[]() ")
        if aid in valid_ids and aid not in seen:
            seen.add(aid)
            cleaned.append(aid)
    return cleaned

def extract_key_visual_refs(raw: dict[str, Any]) -> list[str]:
    refs = raw.get("key_visual_refs")
    if not isinstance(refs, list):
        return []
    out: list[str] = []
    for item in refs:
        s = str(item or "").strip()
        if s and s not in out:
            out.append(s)
    return out[:4]

def resolve_visual_pages(
    *,
    blocks: dict[str, dict[str, Any]],
    figures: list[dict[str, Any]],
    key_visual_refs: list[str],
    method_pages: list[int],
    max_pages: int = 3,
) -> list[int]:
    """Resolve pages to render for multimodal vision, prioritizing Stage 1 key_visual_refs (e.g. Figure 1, Table 2)."""
    selected: list[int] = []

    def add_page(p: int) -> None:
        if p >= 1 and p not in selected:
            selected.append(p)

    for ref in key_visual_refs:
        cleaned_ref = ref.strip()
        # Match English ("Figure 1", "Fig. 1", "Table 2", "Scheme 1", "Extended Data Fig. 2") and Chinese ("图1", "表2", "附图1", "算法1")
        m_en = re.match(
            r"^(?:(?:extended\s+data|supplementary)\s+)?(fig(?:ure)?|tab(?:le)?|alg(?:orithm)?|scheme|chart)\.?\s*([sS]?\d+(?:[\.\-]\d+)*)",
            cleaned_ref,
            re.IGNORECASE,
        )
        m_zh = re.match(r"^(附?图|附?表|算法)\s*([sS]?\d+(?:[\.\-]\d+)*)", cleaned_ref)
        if m_en:
            prefix_kind = m_en.group(1).lower()
            num = re.escape(m_en.group(2))
            if prefix_kind.startswith("fig"):
                pat = re.compile(rf"\bfig(?:ure)?\.?\s*{num}\b", re.IGNORECASE)
            elif prefix_kind.startswith("tab"):
                pat = re.compile(rf"\btab(?:le)?\.?\s*{num}\b", re.IGNORECASE)
            elif prefix_kind.startswith("scheme"):
                pat = re.compile(rf"\bscheme\.?\s*{num}\b", re.IGNORECASE)
            elif prefix_kind.startswith("chart"):
                pat = re.compile(rf"\bchart\.?\s*{num}\b", re.IGNORECASE)
            else:
                pat = re.compile(rf"\balg(?:orithm)?\.?\s*{num}\b", re.IGNORECASE)
        elif m_zh:
            zh_kind = m_zh.group(1)
            num = re.escape(m_zh.group(2))
            pat = re.compile(rf"{re.escape(zh_kind)}\s*{num}", re.IGNORECASE)
        else:
            pat = re.compile(re.escape(cleaned_ref), re.IGNORECASE)

        # 1. Check extracted figure captions first
        matched = False
        for fig in figures:
            cap = str(fig.get("caption") or "")
            if cap and pat.search(cap):
                add_page(int(fig.get("page", 1)))
                matched = True
                break
        if matched:
            continue

        # 2. Check caption / table blocks next
        for blk in blocks.values():
            if blk.get("type") in ("caption", "table") and pat.search(str(blk.get("text", ""))):
                add_page(int(blk.get("page", 1)))
                matched = True
                break
        if matched:
            continue

        # 3. Check general text mentions as fallback
        for blk in blocks.values():
            if pat.search(str(blk.get("text", ""))):
                add_page(int(blk.get("page", 1)))
                break

    for mp in method_pages:
        add_page(int(mp))

    return selected[:max_pages]

def _sanitize_glossary_items(
    raw_glossary: Any,
    *,
    blocks: dict[str, dict[str, Any]],
    banned_terms: frozenset[str] | set[str],
    allow_banned: bool = False,
    existing_ids: set[str] | None = None,
    existing_term_keys: set[str] | None = None,
    id_prefix: str = "term",
) -> list[GlossaryItem]:
    if not isinstance(raw_glossary, list):
        return []

    valid_ids = set(blocks.keys())
    default_anchor = next(iter(blocks.keys()), "")

    glossary: list[GlossaryItem] = []
    seen_ids: set[str] = set(existing_ids or set())
    seen_term_keys: set[str] = set(existing_term_keys or set())

    next_idx = len(seen_ids) + 1
    for item in raw_glossary:
        if not isinstance(item, dict):
            continue
        term = str(item.get("term") or "").strip()
        if not term:
            continue
        term_norm = term.lower()
        item_keys = _term_normalized_keys(term)
        if (not allow_banned) and (term_norm in banned_terms):
            continue
        if term_norm in seen_term_keys or (existing_term_keys is not None and bool(item_keys & seen_term_keys)):
            continue
        seen_term_keys.add(term_norm)
        seen_term_keys.update(item_keys)

        kind = str(item.get("kind") or "paper_term").strip()
        if kind not in _VALID_GLOSSARY_KINDS:
            kind = "symbol" if len(term) <= 4 and not term.isalpha() else "paper_term"

        item_id = str(item.get("id") or f"{id_prefix}_{next_idx}").strip()
        while not item_id or item_id in seen_ids:
            item_id = f"{id_prefix}_{next_idx}"
            next_idx += 1
        seen_ids.add(item_id)
        next_idx += 1

        raw_anchor = str(item.get("first_anchor") or "").strip("[]() ")
        if valid_ids:
            if raw_anchor not in valid_ids:
                raw_anchor = _find_fallback_anchor([term, str(item.get("quote") or "")], blocks, default_anchor)
        else:
            raw_anchor = raw_anchor or ""

        glossary.append(
            GlossaryItem(
                id=item_id,
                term=term,
                kind=kind,  # type: ignore[arg-type]
                plain_meaning=str(item.get("plain_meaning") or term).strip(),
                context_meaning=str(item.get("context_meaning") or item.get("plain_meaning") or term).strip(),
                first_anchor=raw_anchor,
                quote=(str(item["quote"]).strip() if item.get("quote") else None),
            )
        )

    return glossary

def sanitize_stage1(
    raw: dict[str, Any],
    *,
    paper_id: str,
    fallback_title: str,
    arxiv_id: str | None,
    blocks: dict[str, dict[str, Any]],
    domain_preset: str = "auto",
    survey_mode: bool = False,
    source_type: str | None = None,
    source_id: str | None = None,
    source_url: str | None = None,
) -> tuple[PaperMeta, list[GlossaryItem]]:
    raw_meta = raw.get("paper_meta") if isinstance(raw.get("paper_meta"), dict) else {}
    normalized_preset = normalize_domain_preset(domain_preset)

    if normalized_preset != "auto":
        resolved_domain = normalized_preset
    else:
        raw_domain = str(raw_meta.get("domain") or "").strip()
        if raw_domain and raw_domain.lower() != "auto":
            resolved_domain = normalize_concrete_domain(raw_domain, fallback="general")
        else:
            resolved_domain = infer_domain_from_paper_type(
                str(raw_meta.get("paper_type") or ""),
                fallback="general",
            )

    profile = get_domain_profile(resolved_domain)
    paper_type = (
        "review_survey"
        if survey_mode
        else normalize_paper_type_value(
            raw_meta.get("paper_type"),
            fallback=profile.default_paper_type,
        )
    )

    authors_raw = raw_meta.get("authors")
    if isinstance(authors_raw, list):
        authors = [str(a).strip() for a in authors_raw if str(a).strip()]
    elif isinstance(authors_raw, str) and authors_raw.strip():
        authors = [x.strip() for x in authors_raw.split(",") if x.strip()]
    else:
        authors = []

    resolved_arxiv_id = raw_meta.get("arxiv_id") or arxiv_id
    if resolved_arxiv_id and not source_type:
        source_type = "arxiv"
        source_id = source_id or str(resolved_arxiv_id)
        source_url = source_url or f"https://arxiv.org/abs/{resolved_arxiv_id}"

    meta = PaperMeta(
        id=paper_id,
        title=str(raw_meta.get("title") or fallback_title).strip() or fallback_title,
        authors=authors,
        arxiv_id=resolved_arxiv_id,
        paper_type=paper_type,
        domain=resolved_domain,
        domain_preset=normalized_preset,
        source_type=source_type,
        source_id=source_id,
        source_url=source_url,
        one_line_summary=str(raw_meta.get("one_line_summary") or "未提取到一句话总结").strip(),
        core_problem=str(raw_meta.get("core_problem") or "未提取到核心问题").strip(),
        core_method=str(raw_meta.get("core_method") or "未提取到核心方法").strip(),
    )

    glossary = _sanitize_glossary_items(
        raw.get("glossary_and_symbols"),
        blocks=blocks,
        banned_terms=profile.banned_terms,
        allow_banned=False,
    )

    return meta, glossary

def sanitize_graph_only(
    raw_graph_container: dict[str, Any],
    *,
    paper_type: str,
    blocks: dict[str, dict[str, Any]],
    domain: str = "ai_cs",
) -> ArchitectureGraph:
    valid_ids = set(blocks.keys())
    default_anchor = next(iter(blocks.keys()), "p1_b0")
    profile = get_domain_profile(domain)

    raw_graph = (
        raw_graph_container.get("architecture_graph")
        if isinstance(raw_graph_container.get("architecture_graph"), dict)
        else raw_graph_container
    )
    if not isinstance(raw_graph, dict):
        raw_graph = {}

    fallback_mode = default_diagram_mode_for_paper_type(profile.id, paper_type)
    diagram_mode = normalize_diagram_mode_value(raw_graph.get("diagram_mode"), fallback=fallback_mode)

    raw_nodes = raw_graph.get("nodes") if isinstance(raw_graph.get("nodes"), list) else []
    nodes: list[ArchNode] = []
    seen_node_ids: set[str] = set()
    max_nodes_slice = 18 if diagram_mode == "survey_taxonomy" else 15

    for idx, n in enumerate(raw_nodes[:max_nodes_slice]):
        if not isinstance(n, dict):
            continue
        nid = str(n.get("id") or f"node_{idx + 1}").strip()
        if not nid or nid in seen_node_ids:
            nid = f"node_{idx + 1}"
        seen_node_ids.add(nid)

        diff_tag = str(n.get("diff_tag") or "backbone").strip()
        if diff_tag not in _VALID_DIFF_TAGS:
            diff_tag = "backbone"

        param_state = str(n.get("param_state") or "none").strip().lower()
        if param_state not in _VALID_PARAM_STATES:
            param_state = "none"

        group = str(n.get("group") or "").strip()
        label = str(n.get("label") or nid).strip()
        anchors = _filter_anchors(n.get("anchor_ids"), valid_ids)
        if not anchors and valid_ids:
            anchors = [_find_fallback_anchor([label, str(n.get("quote") or "")], blocks, default_anchor)]

        nodes.append(
            ArchNode(
                id=nid,
                label=label,
                diff_tag=diff_tag,  # type: ignore[arg-type]
                group=group,
                param_state=param_state,  # type: ignore[arg-type]
                in_shape=str(n.get("in_shape") or "N/A").strip() or "N/A",
                out_shape=str(n.get("out_shape") or "N/A").strip() or "N/A",
                formula_ref=(str(n["formula_ref"]).strip() if n.get("formula_ref") else None),
                summary=str(n.get("summary") or label).strip(),
                details=(str(n["details"]).strip() if n.get("details") else None),
                anchor_ids=anchors,
                quote=(str(n["quote"]).strip() if n.get("quote") else None),
            )
        )

    valid_node_ids = {n.id for n in nodes}
    raw_edges = raw_graph.get("edges") if isinstance(raw_graph.get("edges"), list) else []
    edges: list[ArchEdge] = []
    seen_edge_ids: set[str] = set()

    for idx, e in enumerate(raw_edges):
        if not isinstance(e, dict):
            continue
        src = str(e.get("source") or "").strip()
        tgt = str(e.get("target") or "").strip()
        if src not in valid_node_ids or tgt not in valid_node_ids or src == tgt:
            continue
        eid = str(e.get("id") or f"e_{idx + 1}").strip()
        if not eid or eid in seen_edge_ids:
            eid = f"e_{idx + 1}"
        seen_edge_ids.add(eid)

        kind = str(e.get("kind") or "flow").strip()
        if kind not in _VALID_EDGE_KINDS:
            kind = "flow"

        edges.append(
            ArchEdge(
                id=eid,
                source=src,
                target=tgt,
                kind=kind,  # type: ignore[arg-type]
                label=(str(e["label"]).strip() if e.get("label") else None),
            )
        )

    return ArchitectureGraph(
        diagram_title=str(raw_graph.get("diagram_title") or profile.graph_title_fallback).strip(),
        diagram_mode=diagram_mode,
        nodes=nodes,
        edges=edges,
    )

def _resolve_block_anchor(
    raw_anchor: Any,
    *,
    blocks: dict[str, dict[str, Any]],
    fallback_queries: list[str],
) -> Anchor | None:
    """Resolve a block_id string or Anchor-shaped dict into a validated Anchor against real PDF blocks."""
    if not blocks:
        if isinstance(raw_anchor, dict) and raw_anchor.get("block_id") and isinstance(raw_anchor.get("bbox"), list) and len(raw_anchor["bbox"]) == 4:
            try:
                return Anchor(
                    block_id=str(raw_anchor["block_id"]).strip(),
                    page=max(1, int(raw_anchor.get("page") or 1)),
                    bbox=[float(v) for v in raw_anchor["bbox"]],
                    quote=str(raw_anchor.get("quote") or "").strip()[:320],
                )
            except Exception:
                return None
        return None

    bid = ""
    if isinstance(raw_anchor, dict):
        bid = str(raw_anchor.get("block_id") or "").strip("[]() ")
    elif isinstance(raw_anchor, str):
        bid = raw_anchor.strip("[]() ")
        if "|" in bid:
            bid = bid.split("|", 1)[0].strip()

    if bid not in blocks:
        default_anchor = next(iter(blocks.keys()), "")
        bid = _find_fallback_anchor(fallback_queries, blocks, default_anchor)

    blk = blocks.get(bid)
    if not isinstance(blk, dict):
        return None
    bbox = blk.get("bbox")
    if not isinstance(bbox, list) or len(bbox) != 4:
        return None
    return Anchor(
        block_id=bid,
        page=max(1, int(blk.get("page") or 1)),
        bbox=[float(v) for v in bbox],
        quote=str(blk.get("text") or "").strip()[:320],
    )

def _sanitize_survey_overview(
    raw_container: Any,
    *,
    blocks: dict[str, dict[str, Any]],
) -> SurveyOverview | None:
    if not isinstance(raw_container, dict):
        return None
    raw_ov = (
        raw_container.get("survey_overview")
        if isinstance(raw_container.get("survey_overview"), dict)
        else raw_container
    )
    if not isinstance(raw_ov, dict):
        return None

    raw_families = raw_ov.get("method_families") if isinstance(raw_ov.get("method_families"), list) else []
    families: list[SurveyMethodFamily] = []
    seen_ids: set[str] = set()

    for idx, fam in enumerate(raw_families[:10]):
        if not isinstance(fam, dict):
            continue
        name = str(fam.get("family_name") or fam.get("name") or "").strip()
        if not name:
            continue
        fid = str(fam.get("id") or f"fam_{idx + 1}").strip()
        if not fid or fid in seen_ids:
            fid = f"fam_{idx + 1}"
        seen_ids.add(fid)

        raw_works = fam.get("representative_works")
        if isinstance(raw_works, list):
            works = [str(w).strip() for w in raw_works if str(w).strip()][:8]
        elif isinstance(raw_works, str) and raw_works.strip():
            works = [w.strip() for w in re.split(r"[,，;；]+", raw_works) if w.strip()][:8]
        else:
            works = []

        anchor = _resolve_block_anchor(
            fam.get("evidence_anchor"),
            blocks=blocks,
            fallback_queries=[name, *works[:2]],
        )

        families.append(
            SurveyMethodFamily(
                id=fid,
                family_name=name,
                core_idea=str(fam.get("core_idea") or name).strip(),
                representative_works=works,
                pros=str(fam.get("pros") or "见原文详述").strip(),
                cons=str(fam.get("cons") or "见原文详述").strip(),
                best_for=str(fam.get("best_for") or "通用场景").strip(),
                evidence_anchor=anchor,
            )
        )

    raw_challenges = raw_ov.get("open_challenges") if isinstance(raw_ov.get("open_challenges"), list) else []
    open_challenges: list[str] = []
    for ch in raw_challenges[:10]:
        s = str(ch or "").strip()
        if s and s not in open_challenges:
            open_challenges.append(s)

    taxonomy_summary = str(raw_ov.get("taxonomy_summary") or "").strip()
    if not taxonomy_summary and families:
        taxonomy_summary = "本综述系统梳理了 " + "、".join(f.family_name for f in families[:5]) + " 等主要技术路线。"

    if not taxonomy_summary and not families and not open_challenges:
        return None

    return SurveyOverview(
        taxonomy_summary=taxonomy_summary,
        method_families=families,
        open_challenges=open_challenges,
    )

def _sanitize_innovations(
    raw_innovs: Any,
    *,
    valid_node_ids: set[str],
    blocks: dict[str, dict[str, Any]],
    domain: str = "ai_cs",
    paper_type: str | None = None,
) -> list[InnovationItem]:
    if not isinstance(raw_innovs, list):
        return []
    valid_ids = set(blocks.keys())
    default_anchor = next(iter(blocks.keys()), "")
    profile = get_domain_profile(domain)
    is_survey = is_survey_paper_type(paper_type)

    innovations: list[InnovationItem] = []
    seen_inn_ids: set[str] = set()

    for idx, item in enumerate(raw_innovs):
        if not isinstance(item, dict):
            continue
        iid = str(item.get("id") or f"inn_{idx + 1}").strip()
        if not iid or iid in seen_inn_ids:
            iid = f"inn_{idx + 1}"
        seen_inn_ids.add(iid)

        status = str(item.get("status") or "unverified").strip()
        if status not in _VALID_INNOVATION_STATUS:
            status = "unverified"

        raw_cat = str(item.get("category") or "").strip().lower()
        category: str | None = raw_cat if raw_cat in _VALID_INNOVATION_CATEGORIES else None
        if is_survey and category is None:
            category = "challenge" if status == "unverified" else "comparison"

        title = str(item.get("title") or (f"综述核心洞察 {idx + 1}" if is_survey else f"核心发现 {idx + 1}")).strip()
        claim_anchors = _filter_anchors(item.get("claim_anchors"), valid_ids)
        if not claim_anchors and valid_ids:
            claim_anchors = [_find_fallback_anchor([title, str(item.get("quote") or "")], blocks, default_anchor)]
        ablation_anchors = _filter_anchors(item.get("ablation_anchors"), valid_ids)

        raw_rel = item.get("related_node_ids")
        if isinstance(raw_rel, list):
            rel_nodes = [str(x).strip() for x in raw_rel if str(x).strip() in valid_node_ids]
        else:
            rel_nodes = []

        evidence_fallback = (
            "综述基于多篇代表文献归纳或开放性趋势讨论得出，详见原文对应章节。"
            if is_survey
            else profile.unverified_evidence_fallback
        )
        ablation_evidence = str(item.get("ablation_evidence") or evidence_fallback).strip()
        verification_reason = str(item.get("verification_reason") or "").strip()
        if not verification_reason:
            if is_survey:
                verification_reason = (
                    "原文通过多篇代表文献归纳或汇总对比表支撑该洞察。"
                    if status == "verified"
                    else "属于综述提出的开放性挑战或前沿探索方向，尚待后续工作进一步实证。"
                )
            elif status == "verified":
                verification_reason = profile.verified_reason_fallback
            else:
                verification_reason = profile.unverified_reason_fallback

        diff_fallback = (
            "体现了不同方法流派或既有综述之间的关键横向差异。"
            if is_survey
            else profile.diff_from_baseline_fallback
        )

        innovations.append(
            InnovationItem(
                id=iid,
                title=title,
                claim=str(item.get("claim") or title).strip(),
                diff_from_baseline=str(item.get("diff_from_baseline") or diff_fallback).strip(),
                related_node_ids=rel_nodes,
                ablation_evidence=ablation_evidence,
                limitations_or_cost=(str(item["limitations_or_cost"]).strip() if item.get("limitations_or_cost") else None),
                status=status,  # type: ignore[arg-type]
                category=category,  # type: ignore[arg-type]
                verification_reason=verification_reason,
                claim_anchors=claim_anchors,
                ablation_anchors=ablation_anchors,
                quote=(str(item["quote"]).strip() if item.get("quote") else None),
            )
        )

    return innovations

def sanitize_stage2(
    raw: dict[str, Any],
    *,
    paper_type: str,
    blocks: dict[str, dict[str, Any]],
    domain: str = "ai_cs",
) -> tuple[ArchitectureGraph, list[InnovationItem]]:
    profile = get_domain_profile(domain)
    graph = sanitize_graph_only(raw, paper_type=paper_type, blocks=blocks, domain=profile.id)
    valid_node_ids = {n.id for n in graph.nodes}
    innovations = _sanitize_innovations(
        raw.get("innovations"),
        valid_node_ids=valid_node_ids,
        blocks=blocks,
        domain=profile.id,
        paper_type=paper_type,
    )
    return graph, innovations

def inspect_graph_topology_issues(graph: ArchitectureGraph, dropped_edge_count: int = 0) -> list[str]:
    """Detect topology or layout defects that warrant 1 lightweight Critic repair pass."""
    issues: list[str] = []
    node_count = len(graph.nodes)
    if node_count == 0:
        return ["架构图缺少任何节点"]

    max_node_limit = 15 if graph.diagram_mode == "survey_taxonomy" else 12
    if node_count > max_node_limit:
        target_range = "8-14" if graph.diagram_mode == "survey_taxonomy" else "6-10"
        issues.append(f"节点过多（{node_count} 个，超过 {max_node_limit} 个上限），请合并碎微节点到 {target_range} 个宏观节点。")

    connected_ids: set[str] = set()
    for e in graph.edges:
        connected_ids.add(e.source)
        connected_ids.add(e.target)
    isolated = [n.id for n in graph.nodes if n.id not in connected_ids]
    if node_count >= 2 and isolated:
        issues.append(f"存在孤立无连边节点：{', '.join(isolated[:5])}，请接入主数据流或合并到相关模块。")

    if dropped_edge_count > 0:
        issues.append(f"初版存在 {dropped_edge_count} 条引用了不存在节点 ID 的断链边，请检查连通性。")

    missing_group_count = sum(1 for n in graph.nodes if not (n.group or "").strip())
    if node_count >= 4 and missing_group_count > node_count / 2:
        issues.append("超过半数节点缺少宏观阶段分组 `group`，请将全图归纳为 2-4 个清晰阶段分组。")

    return issues

async def _call_client_with_usage(
    client: Any,
    *,
    config: LLMConfig,
    system_prompt: str,
    user_prompt: str,
    images_b64: list[tuple[str, str]] | None = None,
    max_tokens: int | None = None,
    progress_cb: Any = None,
    cancel_check: Any = None,
) -> tuple[dict[str, Any], TokenUsage]:
    if hasattr(client, "complete_json_with_usage"):
        import inspect

        sig = inspect.signature(client.complete_json_with_usage)
        has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
        extra: dict[str, Any] = {}
        if "progress_cb" in sig.parameters or has_var_kw:
            extra["progress_cb"] = progress_cb
        if "cancel_check" in sig.parameters or has_var_kw:
            extra["cancel_check"] = cancel_check
        if max_tokens is not None and ("max_tokens" in sig.parameters or has_var_kw):
            extra["max_tokens"] = max_tokens
        return await client.complete_json_with_usage(
            config=config,
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            images_b64=images_b64,
            **extra,
        )
    data = await client.complete_json(
        config=config,
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        images_b64=images_b64,
    )
    return data, TokenUsage()

async def _check_disconnected(cancel_check: Any) -> bool:
    if cancel_check is None:
        return False
    import inspect

    res = cancel_check()
    if inspect.isawaitable(res):
        return bool(await res)
    return bool(res)

def _format_heartbeat_message(stage_label: str, reasoning_chars: int, content_chars: int) -> str:
    if reasoning_chars > 0 and content_chars > 0:
        return f"{stage_label} 正在输出结构化结果（已思考 {reasoning_chars:,} 字 / 已输出 {content_chars:,} 字）..."
    if reasoning_chars > 0:
        return f"{stage_label} 正在深度思考中（已思考 {reasoning_chars:,} 字）..."
    if content_chars > 0:
        return f"{stage_label} 正在生成结构化结果（已输出 {content_chars:,} 字）..."
    return f"{stage_label} 正在等待模型首字响应..."

def _token_usage_to_dict(u: TokenUsage) -> dict[str, Any]:
    return {
        "prompt_tokens": u.prompt_tokens,
        "completion_tokens": u.completion_tokens,
        "reasoning_tokens": u.reasoning_tokens,
        "cached_tokens": u.cached_tokens,
        "total_tokens": u.total_tokens,
        "requested_reasoning_effort": u.requested_reasoning_effort,
        "actual_reasoning_effort": u.actual_reasoning_effort,
        "reasoning_fallback_reason": u.reasoning_fallback_reason,
    }

def _token_usage_from_dict(d: Any) -> TokenUsage:
    if not isinstance(d, dict):
        return TokenUsage()
    return TokenUsage(
        prompt_tokens=int(d.get("prompt_tokens") or 0),
        completion_tokens=int(d.get("completion_tokens") or 0),
        reasoning_tokens=int(d.get("reasoning_tokens") or 0),
        cached_tokens=int(d.get("cached_tokens") or 0),
        total_tokens=int(d.get("total_tokens") or 0),
        requested_reasoning_effort=str(d.get("requested_reasoning_effort") or ""),
        actual_reasoning_effort=str(d.get("actual_reasoning_effort") or ""),
        reasoning_fallback_reason=d.get("reasoning_fallback_reason"),
    )

_BLOCK_ID_INLINE_RE = re.compile(r"\b(p\d+_[bt]\d+)\b")

_CJK_CHAR_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]")

_SUGGESTED_Q_PREFIX_RE = re.compile(r"^(?:Q\d+[\s.:：\-]+|\d+[\s.、:：)\]]+|[\-•*]\s+)", re.IGNORECASE)

def _trim_followup_question(text: str, *, max_len: int = 240) -> str:
    """Trim an overly long follow-up question at a clean sentence/clause boundary without slicing inside $...$ math."""
    s = re.sub(r"\s+", " ", str(text or "")).strip()
    if len(s) <= max_len:
        return s

    # Find safe cut index <= max_len that does not leave an unclosed inline $ math delimiter
    def _is_outside_math(prefix: str) -> bool:
        unescaped_dollars = len(re.findall(r"(?<!\\)\$", prefix))
        return unescaped_dollars % 2 == 0

    candidate = s[:max_len]
    # If cut lands inside an unclosed $...$ span, back up before the opening $
    if not _is_outside_math(candidate):
        last_dollar = candidate.rfind("$")
        if last_dollar >= max_len // 3:
            candidate = candidate[:last_dollar].rstrip()

    # Prefer ending at a complete sentence boundary within the second half
    min_keep = max(24, max_len // 2)
    best_sent = -1
    for idx in range(len(candidate) - 1, min_keep - 1, -1):
        if candidate[idx] in "？?。！!;；":
            if _is_outside_math(candidate[: idx + 1]):
                best_sent = idx + 1
                break
    if best_sent > 0:
        return candidate[:best_sent].strip()

    # Next prefer a clean clause/word boundary
    best_clause = -1
    for idx in range(len(candidate) - 1, min_keep - 1, -1):
        if candidate[idx] in "，,、 ":
            if _is_outside_math(candidate[:idx]):
                best_clause = idx
                break
    trimmed = (candidate[:best_clause] if best_clause > 0 else candidate).rstrip("，,、;:：-— ")
    if trimmed and trimmed[-1] not in "？?。！!":
        trimmed += "？"
    return trimmed

def _sanitize_suggested_questions(raw_questions: Any, *, max_items: int = 4) -> list[str]:
    if not isinstance(raw_questions, list):
        return []
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in raw_questions:
        s = re.sub(r"\s+", " ", str(item or "")).strip()
        s = _SUGGESTED_Q_PREFIX_RE.sub("", s).strip()
        if len(s) < 6:
            continue
        s = _trim_followup_question(s, max_len=240)
        key = s.lower()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(s)
        if len(cleaned) >= max_items:
            break
    return cleaned

def _build_paper_specific_fallback_questions(
    *,
    paper_meta: PaperMeta,
    arch_graph: ArchitectureGraph,
    innovations: list[InnovationItem],
    glossary: list[GlossaryItem],
    survey_overview: SurveyOverview | None = None,
    existing: list[str] | None = None,
) -> list[str]:
    """Deterministic safety net if an LLM omits suggested_questions in Stage 2: synthesize 3 concrete questions grounded in this paper's actual nodes, terms, innovations, or survey families."""
    out: list[str] = list(existing or [])
    seen: set[str] = {q.lower() for q in out}

    def _add(q: str) -> None:
        cleaned = re.sub(r"\s+", " ", q).strip()
        if len(cleaned) >= 8 and cleaned.lower() not in seen and len(out) < 4:
            seen.add(cleaned.lower())
            out.append(cleaned[:140])

    if survey_overview and survey_overview.method_families:
        fams = [f.family_name for f in survey_overview.method_families[:3] if f.family_name]
        if len(fams) >= 2:
            _add(f"本文综述对比的「{fams[0]}」与「{fams[1]}」流派在适用场景与核心代价上有哪些关键权衡？")
        if survey_overview.open_challenges:
            ch = survey_overview.open_challenges[0][:40].rstrip("。！？.!?")
            _add(f"针对本文指出的开放挑战「{ch}」，现有代表性工作为什么尚未彻底解决？")

    proposed_nodes = [n for n in arch_graph.nodes if n.diff_tag in ("proposed", "modified")] or arch_graph.nodes
    if proposed_nodes:
        n0 = proposed_nodes[0]
        _add(f"「{n0.label}」在本文整体流程中如何具体实现，相比传统方案做出了哪些关键改动？")

    if innovations:
        inn0 = innovations[0]
        if inn0.status == "verified":
            _add(f"关于「{inn0.title}」，原文的对照/消融证据具体展示了哪些定量收益，是否存在额外代价？")
        else:
            _add(f"关于「{inn0.title}」，原文为何尚未给出充分的独立对照验证，其结论的适用边界在哪里？")
        if len(innovations) >= 2:
            inn1 = innovations[1]
            _add(f"「{inn1.title}」与本文其他核心设计之间如何协同发挥作用？")

    if glossary:
        terms = [g.term for g in glossary[:2] if g.term]
        if terms:
            joined = "」与「".join(terms)
            _add(f"论文中的关键概念/符号「{joined}」在核心推导与实验设定中分别起什么作用？")

    short_title = (paper_meta.title or "本文").strip()[:36]
    if len(out) < 3:
        _add(f"《{short_title}》的核心方法在关键假设、数据规模或外推场景上有哪些主要局限？")

    return out[:4]
