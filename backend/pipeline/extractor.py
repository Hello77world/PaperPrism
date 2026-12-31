from __future__ import annotations

import asyncio
import copy
import dataclasses
import json
import math
import re
import time
from pathlib import Path
from typing import Any, AsyncIterator, Awaitable, Callable

from backend.config import (
    CHAT_FULL_CONTEXT_MAX_CHARS,
    CHAT_FULL_FALLBACK_MAX_CHARS,
    CHAT_LIGHT_CONTEXT_MAX_CHARS,
    CHAT_ULTRALONG_PRUNED_MAX_CHARS,
    LIGHTWEIGHT_TASK_CONTEXT_BUDGETS,
    LIGHTWEIGHT_TASK_MAX_TOKENS,
    PROVIDER_DEFAULTS,
    get_figures_dir,
    has_env_deepseek,
    has_env_gemini,
)
from backend.parsers.pymupdf_parser import (
    load_figure_images_base64,
    load_scanned_page_images_base64,
    render_pages_to_base64,
)
from backend.pipeline.domain_profiles import (
    default_diagram_mode_for_paper_type,
    get_domain_profile,
    infer_domain_from_paper_type,
    is_survey_paper_type,
    normalize_concrete_domain,
    normalize_domain_preset,
)
from backend.pipeline.prompts import (
    build_critic_graph_system_prompt,
    build_critic_graph_user_prompt,
    build_explain_selection_system_prompt,
    build_explain_selection_user_prompt,
    build_graph_edit_system_prompt,
    build_graph_edit_user_prompt,
    build_paper_chat_system_prompt,
    build_paper_chat_user_prompt,
    build_revise_auto_system_prompt,
    build_revise_auto_user_prompt,
    build_revise_flow_graph_system_prompt,
    build_revise_flow_graph_user_prompt,
    build_revise_innovations_system_prompt,
    build_revise_innovations_user_prompt,
    build_revise_summary_system_prompt,
    build_revise_summary_user_prompt,
    build_revise_survey_overview_system_prompt,
    build_revise_survey_overview_user_prompt,
    build_revise_terms_system_prompt,
    build_revise_terms_user_prompt,
    build_stage1_system_prompt,
    build_stage1_user_prompt,
    build_stage2_system_prompt,
    build_stage2_user_prompt,
    build_suggested_questions_system_prompt,
    build_suggested_questions_user_prompt,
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
    PaperAnalysisResult,
    PaperEstimateResponse,
    PaperMeta,
    SurveyMethodFamily,
    SurveyOverview,
    UsageStats,
    normalize_diagram_mode_value,
    normalize_paper_type_value,
)
from backend.services.diagnostics import diag_pdf_empty_text, diag_scanned_requires_vision
from backend.services.llm_client import (
    AnalysisCancelledError,
    LLMConfig,
    TokenUsage,
    UnifiedLLMClient,
    build_lightweight_llm_config,
    estimate_usage_stats,
    infer_model_supports_vision,
    parse_json_lenient,
)
from backend.storage import db


# Default client instance (can be monkeypatched in tests)
default_llm_client = UnifiedLLMClient()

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
    for i, (rlen, bud) in enumerate(zip(raw_lens, initial_budgets)):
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
    for (title, blks, _ratio), budget in zip(group_blocks, allocated):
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

    for (chap_title, blks), budget in zip(chapters, allocated):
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


async def _run_stage_streaming(
    client: Any,
    *,
    config: LLMConfig,
    system_prompt: str,
    user_prompt: str,
    images_b64: list[tuple[str, str]] | None = None,
    max_tokens: int | None = None,
    stage_name: str,
    stage_label: str,
    base_progress: int,
    cancel_check: Any = None,
) -> AsyncIterator[tuple[str, Any]]:
    """Run an LLM call while yielding live SSE heartbeat stage events and respecting client cancellation."""
    hb_queue: asyncio.Queue[str] = asyncio.Queue()

    def on_progress(reasoning_chars: int, content_chars: int) -> None:
        hb_queue.put_nowait(_format_heartbeat_message(stage_label, reasoning_chars, content_chars))

    task = asyncio.create_task(
        _call_client_with_usage(
            client,
            config=config,
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            images_b64=images_b64,
            max_tokens=max_tokens,
            progress_cb=on_progress,
            cancel_check=cancel_check,
        )
    )

    try:
        while not task.done():
            if await _check_disconnected(cancel_check):
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                raise AnalysisCancelledError("用户已手动停止解析")
            try:
                hb_msg = await asyncio.wait_for(hb_queue.get(), timeout=0.3)
                yield (
                    "sse",
                    format_sse(
                        "stage",
                        {
                            "stage": stage_name,
                            "message": hb_msg,
                            "progress": base_progress,
                        },
                    ),
                )
            except asyncio.TimeoutError:
                continue

        result = await task
        yield ("result", result)
    except asyncio.CancelledError:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        raise AnalysisCancelledError("用户已手动停止解析") from None


async def analyze_paper_stream(
    *,
    paper_record: dict[str, Any],
    llm_config: LLMConfig,
    language: str = "zh",
    resume: bool = True,
    force: bool = False,
    domain_preset: str = "auto",
    survey_mode: bool = False,
    cancel_check: Any = None,
    llm_client: UnifiedLLMClient | None = None,
) -> AsyncIterator[str]:
    """Run two-stage structured extraction (+ Stage 1 checkpoint resume, domain routing, heartbeats, cancellation & Critic repair)."""
    client = llm_client or default_llm_client
    paper_id = paper_record["id"]
    blocks: dict[str, dict[str, Any]] = paper_record.get("blocks") or {}
    figures: list[dict[str, Any]] = paper_record.get("figures") or []
    method_pages: list[int] = paper_record.get("method_pages") or [1]
    pdf_path = db.resolve_pdf_path(paper_record.get("pdf_path"), paper_id)
    had_full_analysis = paper_record.get("analysis") is not None
    normalized_preset = normalize_domain_preset(domain_preset)
    is_scanned_doc = bool(paper_record.get("is_scanned", False)) or (not blocks)
    page_count = int(paper_record.get("page_count") or 1)

    if is_scanned_doc and not llm_config.use_vision:
        db.update_status(paper_id, "error")
        yield format_sse("error", diag_scanned_requires_vision().model_dump())
        return

    start_ts = time.perf_counter()
    total_usage = TokenUsage()
    fallback_notified = False
    stage1_saved = False
    scanned_images_b64: list[tuple[str, str]] = []

    existing_partial = paper_record.get("partial")
    partial_preset = normalize_domain_preset(
        (existing_partial.get("domain_preset") if isinstance(existing_partial, dict) else None)
        or (
            existing_partial.get("paper_meta", {}).get("domain_preset")
            if isinstance(existing_partial, dict) and isinstance(existing_partial.get("paper_meta"), dict)
            else None
        )
    )
    partial_paper_type = (
        str(existing_partial.get("paper_meta", {}).get("paper_type") or "")
        if isinstance(existing_partial, dict) and isinstance(existing_partial.get("paper_meta"), dict)
        else ""
    )
    can_resume_stage1 = (
        (not force)
        and resume
        and isinstance(existing_partial, dict)
        and isinstance(existing_partial.get("paper_meta"), dict)
        and existing_partial.get("provider") == llm_config.provider
        and existing_partial.get("model") == llm_config.model
        and partial_preset == normalized_preset
        and ((not survey_mode) or is_survey_paper_type(partial_paper_type))
    )

    try:
        if is_scanned_doc and llm_config.use_vision:
            fig_dir = get_figures_dir() / paper_id
            scanned_images_b64 = await asyncio.to_thread(
                load_scanned_page_images_base64,
                fig_dir,
                pdf_path=pdf_path,
                page_count=page_count,
                max_pages=10,
            )
            yield format_sse(
                "stage",
                {
                    "stage": "preparing",
                    "message": (
                        f"扫描版 PDF 已自动启用视觉直读模式（共加载 {len(scanned_images_b64)} 页清晰扫描图像，"
                        f"使用 {llm_config.provider} / {llm_config.model}）..."
                    ),
                    "progress": 12,
                },
            )
        else:
            yield format_sse(
                "stage",
                {
                    "stage": "preparing",
                    "message": f"正在按章节角色装配上下文（共 {len(blocks)} 个定位区块，使用 {llm_config.provider} / {llm_config.model}）...",
                    "progress": 10,
                },
            )

        stage1_context = build_stage1_context(blocks)
        scan_hint = (
            f"[扫描版 PDF 视觉直读模式] 本 PDF 共 {page_count} 页，文本层极少，已附带 {len(scanned_images_b64)} 张清晰扫描页图像。"
            "请直接阅读全部随附扫描页图像完成结构化提取与核验；若下方无对应文本区块 ID，相关 anchor_ids 可留空。"
            if (is_scanned_doc and scanned_images_b64)
            else ""
        )
        if scan_hint:
            stage1_context = f"{scan_hint}\n\n{stage1_context}".strip() if stage1_context.strip() else scan_hint

        # --- Stage 1: Paper Meta + Domain + Glossary & Symbols + Key Visual Refs (or Resume from Checkpoint) ---
        if can_resume_stage1:
            assert isinstance(existing_partial, dict)
            stage1_saved = True
            yield format_sse(
                "stage",
                {
                    "stage": "stage1",
                    "message": "检测到同模型同预设 Stage 1 断点，已恢复速览与术语，跳过 Stage 1 直接续跑 Stage 2...",
                    "progress": 48,
                },
            )
            paper_meta = PaperMeta(**existing_partial["paper_meta"])
            glossary = [GlossaryItem(**g) for g in (existing_partial.get("glossary_and_symbols") or [])]
            key_visual_refs = [str(x) for x in (existing_partial.get("key_visual_refs") or [])]
            total_usage.add(_token_usage_from_dict(existing_partial.get("stage1_usage")))
        else:
            if existing_partial is not None:
                db.clear_partial_analysis(paper_id)

            stage1_msg = (
                "Stage 1/2（综述模式）：正在提炼综述范围、分类框架与核心术语/基准..."
                if survey_mode
                else (
                    "Stage 1/2：正在自动识别学科领域并提炼论文速览与核心术语/符号..."
                    if normalized_preset == "auto"
                    else get_domain_profile(normalized_preset).sse_stage1_msg
                )
            )
            if is_scanned_doc and scanned_images_b64:
                stage1_msg = f"Stage 1/2（扫描版 PDF 已自动启用视觉直读模式，正在阅读 {len(scanned_images_b64)} 页图像）..."
            yield format_sse(
                "stage",
                {
                    "stage": "stage1",
                    "message": stage1_msg,
                    "progress": 25,
                },
            )

            candidate_terms = extract_candidate_terms_hint(
                blocks,
                banned_terms=(
                    get_domain_profile(normalized_preset).banned_terms
                    if normalized_preset != "auto"
                    else _GENERIC_BANNED_TERMS
                ),
                max_candidates=30,
            )
            candidate_terms_hint = ", ".join(candidate_terms)

            stage1_raw: dict[str, Any] = {}
            stage1_usage = TokenUsage()
            async for kind, payload in _run_stage_streaming(
                client,
                config=llm_config,
                system_prompt=build_stage1_system_prompt(normalized_preset, survey_mode=survey_mode),
                user_prompt=build_stage1_user_prompt(
                    stage1_context,
                    language=language,
                    domain_preset=normalized_preset,
                    candidate_terms_hint=candidate_terms_hint,
                    survey_mode=survey_mode,
                ),
                images_b64=scanned_images_b64 if (is_scanned_doc and scanned_images_b64) else None,
                stage_name="stage1",
                stage_label="Stage 1/2",
                base_progress=35,
                cancel_check=cancel_check,
            ):
                if kind == "sse":
                    yield payload
                else:
                    stage1_raw, stage1_usage = payload

            total_usage.add(stage1_usage)
            if (
                stage1_usage.reasoning_fallback_reason
                and stage1_usage.actual_reasoning_effort != stage1_usage.requested_reasoning_effort
            ):
                fallback_notified = True
                yield format_sse(
                    "stage",
                    {
                        "stage": "stage1",
                        "message": f"思考强度提示：{stage1_usage.reasoning_fallback_reason}",
                        "progress": 42,
                    },
                )

            key_visual_refs = extract_key_visual_refs(stage1_raw)
            paper_meta, glossary = sanitize_stage1(
                stage1_raw,
                paper_id=paper_id,
                fallback_title=paper_record.get("title") or paper_record.get("filename") or "Untitled Paper",
                arxiv_id=paper_record.get("arxiv_id"),
                blocks=blocks,
                domain_preset=normalized_preset,
                survey_mode=survey_mode,
                source_type=paper_record.get("source_type"),
                source_id=paper_record.get("source_id"),
                source_url=paper_record.get("source_url"),
            )

            # Persist Stage 1 checkpoint immediately so user can pause/resume without paying twice
            db.save_partial_analysis(
                paper_id,
                {
                    "paper_meta": paper_meta.model_dump(),
                    "glossary_and_symbols": [g.model_dump() for g in glossary],
                    "key_visual_refs": key_visual_refs,
                    "stage1_usage": _token_usage_to_dict(stage1_usage),
                    "provider": llm_config.provider,
                    "model": llm_config.model,
                    "domain_preset": normalized_preset,
                },
                provider=llm_config.provider,
                model=llm_config.model,
                title=paper_meta.title,
                status="partial",
                domain=paper_meta.domain,
                domain_preset=normalized_preset,
                paper_type=paper_meta.paper_type,
            )
            stage1_saved = True

        resolved_domain = normalize_concrete_domain(paper_meta.domain, fallback="ai_cs")
        domain_profile = get_domain_profile(resolved_domain)

        yield format_sse(
            "partial",
            {
                "stage": "stage1",
                "paper_meta": paper_meta.model_dump(),
                "glossary_and_symbols": [g.model_dump() for g in glossary],
            },
        )

        if await _check_disconnected(cancel_check):
            raise AnalysisCancelledError("用户已手动停止解析")

        # --- Stage 2: Domain-routed & PaperType-routed Graph + Innovations (+ Survey Overview) ---
        is_survey = is_survey_paper_type(paper_meta.paper_type)
        stage2_context = build_survey_context(blocks) if is_survey else build_stage2_context(blocks)
        if scan_hint:
            stage2_context = f"{scan_hint}\n\n{stage2_context}".strip() if stage2_context.strip() else scan_hint

        images_b64: list[tuple[str, str]] = []
        if is_scanned_doc and scanned_images_b64:
            images_b64 = list(scanned_images_b64)
        elif llm_config.use_vision:
            fig_dir = get_figures_dir() / paper_id
            target_pages = resolve_visual_pages(
                blocks=blocks,
                figures=figures,
                key_visual_refs=key_visual_refs,
                method_pages=method_pages,
                max_pages=3,
            )
            fig_imgs = await asyncio.to_thread(load_figure_images_base64, fig_dir, figures, 2)
            images_b64.extend(fig_imgs)
            if pdf_path.exists() and target_pages:
                rendered = await asyncio.to_thread(render_pages_to_base64, pdf_path, target_pages[:2], 1600, 85)
                images_b64.extend(rendered)
            images_b64 = images_b64[:3]

        if is_scanned_doc and images_b64:
            vision_msg = f"（扫描版视觉直读模式：已附加 {len(images_b64)} 页扫描图像）"
        else:
            vision_msg = f"（已附加 {len(images_b64)} 张高清视觉图像）" if images_b64 else "（纯文本精解析模式）"
        stage2_prefix = (
            "Stage 2/2：正在构建综述研究全景图谱、主流方法族横向对比与开放挑战"
            if is_survey
            else domain_profile.sse_stage2_msg
        )
        yield format_sse(
            "stage",
            {
                "stage": "stage2",
                "message": f"{stage2_prefix}（{domain_profile.name_zh}）{vision_msg}...",
                "progress": 60,
            },
        )

        stage2_raw: dict[str, Any] = {}
        stage2_usage = TokenUsage()
        async for kind, payload in _run_stage_streaming(
            client,
            config=llm_config,
            system_prompt=build_stage2_system_prompt(resolved_domain, paper_type=paper_meta.paper_type),
            user_prompt=build_stage2_user_prompt(
                stage2_context,
                stage1_meta=paper_meta.model_dump(),
                language=language,
                has_vision_images=bool(images_b64),
                domain=resolved_domain,
                paper_type=paper_meta.paper_type,
            ),
            images_b64=images_b64 if images_b64 else None,
            stage_name="stage2",
            stage_label="Stage 2/2",
            base_progress=72,
            cancel_check=cancel_check,
        ):
            if kind == "sse":
                yield payload
            else:
                stage2_raw, stage2_usage = payload

        total_usage.add(stage2_usage)
        if (
            not fallback_notified
            and stage2_usage.reasoning_fallback_reason
            and stage2_usage.actual_reasoning_effort != stage2_usage.requested_reasoning_effort
        ):
            yield format_sse(
                "stage",
                {
                    "stage": "stage2",
                    "message": f"思考强度提示：{stage2_usage.reasoning_fallback_reason}",
                    "progress": 78,
                },
            )

        raw_edges_count = (
            len(stage2_raw.get("architecture_graph", {}).get("edges", []))
            if isinstance(stage2_raw.get("architecture_graph"), dict)
            and isinstance(stage2_raw.get("architecture_graph", {}).get("edges"), list)
            else 0
        )
        arch_graph, innovations = sanitize_stage2(
            stage2_raw,
            paper_type=paper_meta.paper_type,
            blocks=blocks,
            domain=resolved_domain,
        )
        survey_overview = (
            _sanitize_survey_overview(stage2_raw, blocks=blocks)
            if (is_survey or isinstance(stage2_raw.get("survey_overview"), dict))
            else None
        )
        suggested_questions = _sanitize_suggested_questions(
            stage2_raw.get("suggested_questions")
            or stage2_raw.get("questions")
            or stage2_raw.get("starter_questions")
        )
        if len(suggested_questions) < 2:
            suggested_questions = _build_paper_specific_fallback_questions(
                paper_meta=paper_meta,
                arch_graph=arch_graph,
                innovations=innovations,
                glossary=glossary,
                survey_overview=survey_overview,
                existing=suggested_questions,
            )
        dropped_edges = max(0, raw_edges_count - len(arch_graph.edges))

        # --- Optional 1-round lightweight Critic self-check with safe rollback ---
        issues = inspect_graph_topology_issues(arch_graph, dropped_edge_count=dropped_edges)
        if issues and len(arch_graph.nodes) >= 2:
            if await _check_disconnected(cancel_check):
                raise AnalysisCancelledError("用户已手动停止解析")
            yield format_sse(
                "stage",
                {
                    "stage": "stage2",
                    "message": domain_profile.sse_critic_msg,
                    "progress": 84,
                },
            )
            try:
                critic_raw: dict[str, Any] = {}
                critic_usage = TokenUsage()
                async for kind, payload in _run_stage_streaming(
                    client,
                    config=llm_config,
                    system_prompt=build_critic_graph_system_prompt(resolved_domain, paper_type=paper_meta.paper_type),
                    user_prompt=build_critic_graph_user_prompt(
                        arch_graph.model_dump(),
                        issues=issues,
                        language=language,
                        domain=resolved_domain,
                    ),
                    max_tokens=LIGHTWEIGHT_TASK_MAX_TOKENS["critic_graph"],
                    stage_name="stage2",
                    stage_label="拓扑自检",
                    base_progress=88,
                    cancel_check=cancel_check,
                ):
                    if kind == "sse":
                        yield payload
                    else:
                        critic_raw, critic_usage = payload

                total_usage.add(critic_usage)
                revised_graph = sanitize_graph_only(
                    critic_raw,
                    paper_type=paper_meta.paper_type,
                    blocks=blocks,
                    domain=resolved_domain,
                )
                revised_issues = inspect_graph_topology_issues(revised_graph)
                if (
                    len(revised_graph.nodes) >= 3
                    and len(revised_graph.edges) >= 1
                    and len(revised_issues) <= len(issues)
                ):
                    arch_graph = revised_graph
                    final_node_ids = {n.id for n in arch_graph.nodes}
                    for inn in innovations:
                        inn.related_node_ids = [nid for nid in inn.related_node_ids if nid in final_node_ids]
            except AnalysisCancelledError:
                raise
            except Exception:
                pass

        yield format_sse(
            "partial",
            {
                "stage": "stage2",
                "architecture_graph": arch_graph.model_dump(),
                "innovations": [inn.model_dump() for inn in innovations],
                "survey_overview": survey_overview.model_dump() if survey_overview else None,
                "suggested_questions": suggested_questions,
            },
        )

        duration_sec = time.perf_counter() - start_ts
        usage_stats = estimate_usage_stats(
            provider=llm_config.provider,
            model=llm_config.model,
            usage=total_usage,
            duration_sec=duration_sec,
            requested_reasoning_effort=llm_config.reasoning_effort,
        )

        result = PaperAnalysisResult(
            paper_meta=paper_meta,
            architecture_graph=arch_graph,
            innovations=innovations,
            glossary_and_symbols=glossary,
            survey_overview=survey_overview,
            suggested_questions=suggested_questions,
            usage_stats=usage_stats,
        )

        yield format_sse(
            "stage",
            {
                "stage": "saving",
                "message": "正在校验锚点并持久化解析结果...",
                "progress": 95,
            },
        )

        result_dict = result.model_dump()
        db.save_analysis(
            paper_id,
            result_dict,
            title=paper_meta.title,
            status="analyzed",
            provider=llm_config.provider,
            model=llm_config.model,
            domain=paper_meta.domain,
            domain_preset=paper_meta.domain_preset,
            paper_type=paper_meta.paper_type,
            clear_revision_history=True,
        )

        yield format_sse(
            "done",
            {
                "cached": False,
                "analysis": result_dict,
            },
        )
    except AnalysisCancelledError:
        if stage1_saved:
            db.update_status(paper_id, "partial")
        else:
            db.update_status(paper_id, "analyzed" if had_full_analysis else "parsed")
        return


async def edit_architecture_graph(
    *,
    paper_record: dict[str, Any],
    instruction: str,
    llm_config: LLMConfig,
    llm_client: UnifiedLLMClient | None = None,
) -> tuple[ArchitectureGraph, UsageStats]:
    """Apply an incremental user edit instruction to an existing paper's architecture_graph and persist it."""
    client = llm_client or default_llm_client
    paper_id = paper_record["id"]
    analysis = paper_record.get("analysis")
    if not isinstance(analysis, dict) or not analysis.get("architecture_graph"):
        raise ValueError("该论文尚未完成图谱解析，无法执行局部微调。")

    blocks: dict[str, dict[str, Any]] = paper_record.get("blocks") or {}
    meta_dict = analysis.get("paper_meta") if isinstance(analysis.get("paper_meta"), dict) else {}
    paper_type = str(meta_dict.get("paper_type") or "architecture")
    domain = normalize_concrete_domain(meta_dict.get("domain"), fallback="ai_cs")
    current_graph = analysis["architecture_graph"]

    start_ts = time.perf_counter()
    compact_context = build_stage2_context(
        blocks,
        max_chars=LIGHTWEIGHT_TASK_CONTEXT_BUDGETS["graph_edit"],
    )

    edited_raw, usage = await _call_client_with_usage(
        client,
        config=llm_config,
        system_prompt=build_graph_edit_system_prompt(domain),
        user_prompt=build_graph_edit_user_prompt(
            current_graph=current_graph,
            instruction=instruction.strip(),
            paper_context=compact_context,
            domain=domain,
        ),
        max_tokens=LIGHTWEIGHT_TASK_MAX_TOKENS["graph_edit"],
    )

    revised_graph = sanitize_graph_only(edited_raw, paper_type=paper_type, blocks=blocks, domain=domain)
    if not revised_graph.nodes:
        raise ValueError("模型未返回有效的修订节点列表，已保留原结构图。")

    duration_sec = time.perf_counter() - start_ts
    usage_stats = estimate_usage_stats(
        provider=llm_config.provider,
        model=llm_config.model,
        usage=usage,
        duration_sec=duration_sec,
        requested_reasoning_effort=llm_config.reasoning_effort,
    )

    # Update SQLite cached analysis (preserve meta, glossary, innovations, updating dangling related_node_ids)
    updated_analysis = dict(analysis)
    updated_analysis["architecture_graph"] = revised_graph.model_dump()
    valid_node_ids = {n.id for n in revised_graph.nodes}
    if isinstance(updated_analysis.get("innovations"), list):
        for inn in updated_analysis["innovations"]:
            if isinstance(inn, dict) and isinstance(inn.get("related_node_ids"), list):
                inn["related_node_ids"] = [nid for nid in inn["related_node_ids"] if nid in valid_node_ids]

    db.save_analysis(paper_id, updated_analysis, status="analyzed")
    return revised_graph, usage_stats


# ---- Targeted AI Revision (flow_graph / terms / innovations / summary / survey_overview / auto) ----

_VALID_REVISION_TARGETS = {"flow_graph", "terms", "innovations", "summary", "survey_overview", "auto"}
_CONCRETE_REVISION_TARGETS = ("flow_graph", "terms", "innovations", "summary", "survey_overview")


def _clean_terms_to_add(raw_terms: list[str] | None) -> list[str]:
    if not raw_terms:
        return []
    cleaned: list[str] = []
    seen: set[str] = set()
    for entry in raw_terms:
        for part in re.split(r"[,，;；\n]+", str(entry or "")):
            s = re.sub(r"\s+", " ", part).strip()
            if not s:
                continue
            key = s.lower()
            if key in seen:
                continue
            seen.add(key)
            cleaned.append(s[:80])
            if len(cleaned) >= 20:
                return cleaned
    return cleaned


def _build_revision_context(
    paper_record: dict[str, Any],
    *,
    query_hint: str = "",
    prefer_stage1: bool = False,
    is_survey: bool = False,
    lightweight: bool = False,
    lightweight_role_groups: list[tuple[str, list[str], float]] | None = None,
    max_chars: int = 30000,
) -> str:
    """Build prefix-cache-friendly paper context for revisions: static paper base FIRST, deduplicated query-matched snippets AFTER."""
    blocks: dict[str, dict[str, Any]] = paper_record.get("blocks") or {}
    if blocks:
        cleaned_hint = (query_hint or "").strip()
        rel_reserve = min(5000, max_chars // 3) if cleaned_hint else 0
        base_budget = max(4000, max_chars - rel_reserve - 80)

        if is_survey:
            base_ctx = build_survey_context(blocks, max_chars=base_budget)
        elif lightweight:
            base_ctx = build_lightweight_paper_context(
                blocks,
                max_chars=base_budget,
                role_groups=lightweight_role_groups,
            )
        elif prefer_stage1:
            base_ctx = build_stage1_context(blocks, max_chars=base_budget)
        else:
            base_ctx = build_stage2_context(blocks, max_chars=base_budget)

        parts: list[str] = []
        if base_ctx:
            parts.append(base_ctx)

        if cleaned_hint:
            existing_bids = set(_BLOCK_ID_INLINE_RE.findall(base_ctx))
            retrieved = retrieve_relevant_blocks(cleaned_hint, blocks, top_k=10)
            extra_blocks = [
                b for b, sc in retrieved
                if str(b.get("block_id") or "") not in existing_bids and (sc > 0 or not existing_bids)
            ]
            if extra_blocks:
                rem_budget = max(1200, max_chars - len(base_ctx) - 80)
                rel_lines, _used = _take_within_budget(extra_blocks, char_budget=min(rel_reserve + 1500, rem_budget))
                if rel_lines:
                    parts.append("=== 与本次纠错高度相关的补充原文片段 ===")
                    parts.extend(rel_lines)
        return "\n".join(parts)

    # Graceful fallback when paper has no extracted PDF text blocks (e.g. scanned/textless record)
    analysis = paper_record.get("analysis") if isinstance(paper_record.get("analysis"), dict) else {}
    meta = analysis.get("paper_meta") if isinstance(analysis.get("paper_meta"), dict) else {}
    fallback_lines = [
        "[注：当前论文记录不包含可检索的 PDF 文本区块，以下基于已保存的结构化解析上下文进行局部修正；anchor 字段可保留原值或留空。]",
        f"标题：{meta.get('title') or paper_record.get('title') or paper_record.get('filename') or 'Untitled Paper'}",
    ]
    if meta.get("one_line_summary"):
        fallback_lines.append(f"一句话总结：{meta['one_line_summary']}")
    if meta.get("core_problem"):
        fallback_lines.append(f"核心问题：{meta['core_problem']}")
    if meta.get("core_method"):
        fallback_lines.append(f"核心方法：{meta['core_method']}")
    return "\n".join(fallback_lines)


def _sanitize_revised_meta(
    raw_meta: dict[str, Any],
    *,
    current_meta: dict[str, Any],
    fallback_title: str,
) -> PaperMeta:
    merged_domain = normalize_concrete_domain(
        raw_meta.get("domain") or current_meta.get("domain"),
        fallback=normalize_concrete_domain(current_meta.get("domain"), fallback="ai_cs"),
    )
    profile = get_domain_profile(merged_domain)
    merged_paper_type = normalize_paper_type_value(
        raw_meta.get("paper_type") or current_meta.get("paper_type"),
        fallback=str(current_meta.get("paper_type") or profile.default_paper_type),
    )

    if "authors" in raw_meta and raw_meta["authors"] is not None:
        raw_authors = raw_meta["authors"]
        if isinstance(raw_authors, list):
            authors = [str(a).strip() for a in raw_authors if str(a).strip()]
        elif isinstance(raw_authors, str) and raw_authors.strip():
            authors = [x.strip() for x in raw_authors.split(",") if x.strip()]
        else:
            authors = list(current_meta.get("authors") or [])
    else:
        authors = list(current_meta.get("authors") or [])

    return PaperMeta(
        id=str(current_meta.get("id") or ""),
        title=str(raw_meta.get("title") or current_meta.get("title") or fallback_title).strip() or fallback_title,
        authors=authors,
        arxiv_id=current_meta.get("arxiv_id"),
        paper_type=merged_paper_type,
        domain=merged_domain,
        domain_preset=str(current_meta.get("domain_preset") or "auto"),
        source_type=current_meta.get("source_type"),
        source_id=current_meta.get("source_id"),
        source_url=current_meta.get("source_url"),
        one_line_summary=str(raw_meta.get("one_line_summary") or current_meta.get("one_line_summary") or "").strip(),
        core_problem=str(raw_meta.get("core_problem") or current_meta.get("core_problem") or "").strip(),
        core_method=str(raw_meta.get("core_method") or current_meta.get("core_method") or "").strip(),
    )


def _ensure_graph_groups(graph: ArchitectureGraph, current_graph: dict[str, Any]) -> ArchitectureGraph:
    """Keep non-empty macro groups on revised nodes so UI grouping and demo freshness checks remain valid."""
    had_groups = any(
        isinstance(n, dict) and bool(str(n.get("group") or "").strip())
        for n in (current_graph.get("nodes") or [])
    )
    if not had_groups:
        return graph
    old_group_by_id = {
        str(n.get("id") or ""): str(n.get("group") or "").strip()
        for n in (current_graph.get("nodes") or [])
        if isinstance(n, dict)
    }
    fallback_group = next((g for g in old_group_by_id.values() if g), "核心模块")
    for node in graph.nodes:
        if not (node.group or "").strip():
            node.group = old_group_by_id.get(node.id) or fallback_group
    return graph


async def revise_paper_analysis(
    *,
    paper_record: dict[str, Any],
    target: str,
    instruction: str,
    mode: str = "revise",
    terms_to_add: list[str] | None = None,
    language: str = "zh",
    context_mode: str = "light",
    llm_config: LLMConfig,
    llm_client: UnifiedLLMClient | None = None,
) -> dict[str, Any]:
    """Surgically revise one (or auto-selected) section of a paper's analysis without full regeneration."""
    client = llm_client or default_llm_client
    paper_id = str(paper_record["id"])
    analysis = paper_record.get("analysis")
    if not isinstance(analysis, dict):
        raise ValueError("该论文尚未完成解析，请先完成首次解析后再进行局部纠错。")

    resolved_target = (target or "auto").strip().lower()
    if resolved_target not in _VALID_REVISION_TARGETS:
        raise ValueError(f"不支持的修订目标：{target}")

    resolved_mode = "supplement" if str(mode or "revise").strip().lower() == "supplement" else "revise"
    use_full_context = str(context_mode or "light").strip().lower() == "full"
    cleaned_instruction = (instruction or "").strip()
    cleaned_terms_to_add = _clean_terms_to_add(terms_to_add)

    if resolved_target == "terms":
        if not cleaned_instruction and not cleaned_terms_to_add and resolved_mode != "supplement":
            raise ValueError("请填写术语纠错/补充说明，或使用「AI 补漏术语」模式。")
        if not cleaned_instruction and cleaned_terms_to_add and resolved_mode == "revise":
            # User provided specific terms to add without extra edit instructions -> supplement cleanly
            resolved_mode = "supplement"
    else:
        if not cleaned_instruction:
            raise ValueError("请填写具体的纠错或修改说明。")

    blocks: dict[str, dict[str, Any]] = paper_record.get("blocks") or {}
    current_meta = analysis.get("paper_meta") if isinstance(analysis.get("paper_meta"), dict) else {}
    current_graph = analysis.get("architecture_graph") if isinstance(analysis.get("architecture_graph"), dict) else {}
    current_innovs = analysis.get("innovations") if isinstance(analysis.get("innovations"), list) else []
    current_glossary = analysis.get("glossary_and_symbols") if isinstance(analysis.get("glossary_and_symbols"), list) else []
    current_tags = list(paper_record.get("tags") or [])

    domain = normalize_concrete_domain(current_meta.get("domain") or paper_record.get("domain"), fallback="ai_cs")
    paper_type = str(current_meta.get("paper_type") or get_domain_profile(domain).default_paper_type)
    is_survey = is_survey_paper_type(paper_type)
    profile = get_domain_profile(domain)
    current_survey_overview = (
        analysis.get("survey_overview")
        if isinstance(analysis.get("survey_overview"), dict)
        else None
    )

    existing_term_strings = [str(g.get("term") or "") for g in current_glossary if isinstance(g, dict) and g.get("term")]
    existing_term_keys: set[str] = set()
    for ts in existing_term_strings:
        existing_term_keys.update(_term_normalized_keys(ts))
    existing_term_ids = {str(g.get("id") or "") for g in current_glossary if isinstance(g, dict) and g.get("id")}

    candidate_terms: list[str] = []
    candidate_terms_hint = ""
    if resolved_target in ("terms", "auto"):
        candidate_terms = extract_candidate_terms_hint(
            blocks,
            existing_terms=existing_term_strings,
            banned_terms=profile.banned_terms,
            max_candidates=32,
        )
        candidate_terms_hint = ", ".join(candidate_terms)

    query_hint_parts = [x for x in [cleaned_instruction, " ".join(cleaned_terms_to_add)] if x]
    if resolved_target == "terms" and not query_hint_parts and candidate_terms:
        query_hint_parts.append(" ".join(candidate_terms[:12]))
    query_hint = " ".join(query_hint_parts).strip()

    # Target-aware input context budget & output max_tokens convergence (with context_mode="full" fallback)
    lightweight_role_groups: list[tuple[str, list[str], float]] | None = None
    use_lightweight_builder = False
    if use_full_context:
        rev_max_chars = 34000 if (is_survey or resolved_target == "survey_overview") else 30000
    elif resolved_target == "summary":
        rev_max_chars = LIGHTWEIGHT_TASK_CONTEXT_BUDGETS["revise_summary"]
        use_lightweight_builder = not is_survey
        lightweight_role_groups = [
            ("Abstract & Introduction", ["front", "intro"], 0.55),
            ("Conclusion & Findings", ["conclusion"], 0.25),
            ("Core Method", ["method"], 0.20),
        ]
    elif resolved_target == "terms":
        rev_max_chars = (
            LIGHTWEIGHT_TASK_CONTEXT_BUDGETS["revise_terms_targeted"]
            if cleaned_terms_to_add
            else LIGHTWEIGHT_TASK_CONTEXT_BUDGETS["revise_terms_supplement"]
        )
        use_lightweight_builder = not is_survey
        lightweight_role_groups = [
            ("Abstract & Introduction", ["front", "intro"], 0.30),
            ("Method & Symbols", ["method"], 0.45),
            ("Experiments & Conclusion", ["experiments", "conclusion"], 0.25),
        ]
    elif resolved_target == "flow_graph":
        rev_max_chars = LIGHTWEIGHT_TASK_CONTEXT_BUDGETS["revise_flow_graph"]
    elif resolved_target == "innovations":
        rev_max_chars = LIGHTWEIGHT_TASK_CONTEXT_BUDGETS["revise_innovations"]
    elif resolved_target == "survey_overview":
        rev_max_chars = LIGHTWEIGHT_TASK_CONTEXT_BUDGETS["revise_survey_overview"]
    else:  # auto
        rev_max_chars = LIGHTWEIGHT_TASK_CONTEXT_BUDGETS["revise_auto"]

    paper_context = _build_revision_context(
        paper_record,
        query_hint=query_hint,
        prefer_stage1=(resolved_target in ("terms", "summary")),
        is_survey=(is_survey or resolved_target == "survey_overview"),
        lightweight=use_lightweight_builder,
        lightweight_role_groups=lightweight_role_groups,
        max_chars=rev_max_chars,
    )

    if resolved_target == "summary":
        rev_max_tokens = LIGHTWEIGHT_TASK_MAX_TOKENS["revise_summary"]
    elif resolved_target == "terms":
        rev_max_tokens = (
            LIGHTWEIGHT_TASK_MAX_TOKENS["revise_terms_supplement"]
            if resolved_mode == "supplement"
            else LIGHTWEIGHT_TASK_MAX_TOKENS["revise_terms_revise"]
        )
    elif resolved_target == "innovations":
        rev_max_tokens = LIGHTWEIGHT_TASK_MAX_TOKENS["revise_innovations"]
    elif resolved_target == "flow_graph":
        rev_max_tokens = LIGHTWEIGHT_TASK_MAX_TOKENS["revise_flow_graph"]
    elif resolved_target == "survey_overview":
        rev_max_tokens = LIGHTWEIGHT_TASK_MAX_TOKENS["revise_survey_overview"]
    else:
        rev_max_tokens = LIGHTWEIGHT_TASK_MAX_TOKENS["revise_auto"]

    effective_rev_config = (
        build_lightweight_llm_config(llm_config)
        if (not use_full_context and (resolved_target == "summary" or (resolved_target == "terms" and resolved_mode == "supplement")))
        else llm_config
    )

    start_ts = time.perf_counter()

    if resolved_target == "flow_graph":
        sys_prompt = build_revise_flow_graph_system_prompt(domain, paper_type=paper_type)
        usr_prompt = build_revise_flow_graph_user_prompt(
            current_graph=current_graph,
            instruction=cleaned_instruction,
            paper_context=paper_context,
            domain=domain,
            language=language,
        )
    elif resolved_target == "terms":
        sys_prompt = build_revise_terms_system_prompt(domain, mode=resolved_mode)
        usr_prompt = build_revise_terms_user_prompt(
            current_glossary=current_glossary,
            instruction=cleaned_instruction,
            terms_to_add=cleaned_terms_to_add,
            paper_context=paper_context,
            candidate_terms_hint=candidate_terms_hint,
            domain=domain,
            mode=resolved_mode,
            language=language,
        )
    elif resolved_target == "innovations":
        graph_nodes_summary = [
            {"id": str(n.get("id") or ""), "label": str(n.get("label") or ""), "group": str(n.get("group") or "")}
            for n in (current_graph.get("nodes") or [])
            if isinstance(n, dict) and n.get("id")
        ]
        sys_prompt = build_revise_innovations_system_prompt(domain, paper_type=paper_type)
        usr_prompt = build_revise_innovations_user_prompt(
            current_innovations=current_innovs,
            graph_nodes_summary=graph_nodes_summary,
            instruction=cleaned_instruction,
            paper_context=paper_context,
            domain=domain,
            language=language,
        )
    elif resolved_target == "summary":
        sys_prompt = build_revise_summary_system_prompt(domain, paper_type=paper_type)
        usr_prompt = build_revise_summary_user_prompt(
            current_meta=current_meta,
            current_tags=current_tags,
            instruction=cleaned_instruction,
            paper_context=paper_context,
            domain=domain,
            language=language,
        )
    elif resolved_target == "survey_overview":
        sys_prompt = build_revise_survey_overview_system_prompt(domain)
        usr_prompt = build_revise_survey_overview_user_prompt(
            current_survey_overview=current_survey_overview,
            instruction=cleaned_instruction,
            paper_context=paper_context,
            domain=domain,
            language=language,
        )
    else:  # auto
        sys_prompt = build_revise_auto_system_prompt(domain, paper_type=paper_type)
        usr_prompt = build_revise_auto_user_prompt(
            current_analysis=analysis,
            current_tags=current_tags,
            instruction=cleaned_instruction,
            terms_to_add=cleaned_terms_to_add,
            paper_context=paper_context,
            candidate_terms_hint=candidate_terms_hint,
            domain=domain,
            language=language,
        )

    raw_resp, usage = await _call_client_with_usage(
        client,
        config=effective_rev_config,
        system_prompt=sys_prompt,
        user_prompt=usr_prompt,
        max_tokens=rev_max_tokens,
    )

    updated_analysis = copy.deepcopy(analysis)
    updated_tags: list[str] | None = None
    revised_targets: list[str] = []
    change_summary = str(raw_resp.get("change_summary") or "").strip()
    push_snapshot = True

    def _apply_graph(raw_container: dict[str, Any]) -> None:
        nonlocal updated_analysis
        revised_graph = sanitize_graph_only(raw_container, paper_type=paper_type, blocks=blocks, domain=domain)
        if not revised_graph.nodes:
            raise ValueError("模型未返回有效的流程图节点，已保留原解析结果。")
        revised_graph = _ensure_graph_groups(revised_graph, current_graph)
        updated_analysis["architecture_graph"] = revised_graph.model_dump()
        valid_node_ids = {n.id for n in revised_graph.nodes}
        if isinstance(updated_analysis.get("innovations"), list):
            for inn in updated_analysis["innovations"]:
                if isinstance(inn, dict) and isinstance(inn.get("related_node_ids"), list):
                    inn["related_node_ids"] = [nid for nid in inn["related_node_ids"] if nid in valid_node_ids]
        revised_targets.append("flow_graph")

    def _apply_terms_supplement(raw_payload: dict[str, Any]) -> None:
        nonlocal updated_analysis, change_summary, push_snapshot
        raw_added = raw_payload.get("added_glossary_items")
        if not isinstance(raw_added, list):
            # Tolerate model returning glossary_and_symbols instead of added_glossary_items
            raw_added = raw_payload.get("glossary_and_symbols")
        if not isinstance(raw_added, list):
            raise ValueError("模型未返回有效的新增术语列表，请重试。")

        # Never filter out user-requested terms; for auto-supplement keep domain banned terms unless explicitly named
        explicit_low = {t.lower() for t in cleaned_terms_to_add}
        allow_all_banned = bool(cleaned_terms_to_add or cleaned_instruction)
        filtered_banned = set() if allow_all_banned else set(profile.banned_terms) - explicit_low

        new_items = _sanitize_glossary_items(
            raw_added,
            blocks=blocks,
            banned_terms=filtered_banned,
            allow_banned=allow_all_banned,
            existing_ids=existing_term_ids,
            existing_term_keys=existing_term_keys,
            id_prefix="term",
        )
        if not new_items:
            push_snapshot = False
            if not change_summary:
                change_summary = "已完成全文核查，当前关键术语表已覆盖主要术语，未发现新的遗漏条目。"
            revised_targets.append("terms")
            return

        merged_glossary = list(current_glossary) + [item.model_dump() for item in new_items]
        updated_analysis["glossary_and_symbols"] = merged_glossary
        revised_targets.append("terms")
        if not change_summary:
            added_names = "、".join(item.term for item in new_items[:6])
            suffix = f" 等 {len(new_items)} 项" if len(new_items) > 6 else f"（共 {len(new_items)} 项）"
            change_summary = f"已补充遗漏术语：{added_names}{suffix}。"

    def _apply_terms_revise(raw_payload: dict[str, Any]) -> None:
        nonlocal updated_analysis, change_summary
        raw_list = raw_payload.get("glossary_and_symbols")
        if not isinstance(raw_list, list):
            # Fallback if LLM returned added_glossary_items only
            if isinstance(raw_payload.get("added_glossary_items"), list):
                _apply_terms_supplement(raw_payload)
                return
            raise ValueError("模型未返回有效的修订后术语列表，请重试。")

        revised_items = _sanitize_glossary_items(
            raw_list,
            blocks=blocks,
            banned_terms=set(),
            allow_banned=True,
        )
        if not revised_items and current_glossary:
            raise ValueError("模型返回的术语列表为空，已保留原术语表以防误删。")
        updated_analysis["glossary_and_symbols"] = [item.model_dump() for item in revised_items]
        revised_targets.append("terms")
        if not change_summary:
            change_summary = f"已根据反馈更新关键术语表（当前共 {len(revised_items)} 条）。"

    def _apply_innovations(raw_payload: dict[str, Any]) -> None:
        nonlocal updated_analysis, change_summary
        raw_list = raw_payload.get("innovations")
        if not isinstance(raw_list, list):
            raise ValueError("模型未返回有效的创新点列表，请重试。")
        active_nodes = updated_analysis.get("architecture_graph", {}).get("nodes") or []
        valid_node_ids = {str(n.get("id") or "") for n in active_nodes if isinstance(n, dict) and n.get("id")}
        revised_innovs = _sanitize_innovations(
            raw_list,
            valid_node_ids=valid_node_ids,
            blocks=blocks,
            domain=domain,
            paper_type=paper_type,
        )
        if not revised_innovs and current_innovs:
            raise ValueError("模型返回的创新点列表为空，已保留原创新点以防误删。")
        updated_analysis["innovations"] = [inn.model_dump() for inn in revised_innovs]
        revised_targets.append("innovations")
        if not change_summary:
            change_summary = (
                f"已根据反馈修正综述核心洞察与开放挑战（共 {len(revised_innovs)} 条）。"
                if is_survey
                else f"已根据反馈修正核心创新点与证据核验（共 {len(revised_innovs)} 条）。"
            )

    def _apply_summary(raw_payload: dict[str, Any]) -> None:
        nonlocal updated_analysis, updated_tags, change_summary
        raw_meta = raw_payload.get("paper_meta")
        if not isinstance(raw_meta, dict) and not isinstance(raw_payload.get("tags"), list):
            raise ValueError("模型未返回有效的论文速览或标签修订结果，请重试。")
        if isinstance(raw_meta, dict):
            revised_meta = _sanitize_revised_meta(
                raw_meta,
                current_meta=current_meta,
                fallback_title=str(paper_record.get("title") or paper_record.get("filename") or "Untitled Paper"),
            )
            updated_analysis["paper_meta"] = revised_meta.model_dump()
        if isinstance(raw_payload.get("tags"), list):
            updated_tags = db.sanitize_tags([str(t) for t in raw_payload["tags"]])
        revised_targets.append("summary")
        if not change_summary:
            change_summary = "已根据反馈修正论文速览信息。"

    def _apply_survey_overview(raw_payload: dict[str, Any]) -> None:
        nonlocal updated_analysis, change_summary
        revised_overview = _sanitize_survey_overview(raw_payload, blocks=blocks)
        if revised_overview is None or (not revised_overview.method_families and not revised_overview.open_challenges):
            raise ValueError("模型未返回有效的主流方法族对比表或开放挑战内容，请重试。")
        updated_analysis["survey_overview"] = revised_overview.model_dump()
        revised_targets.append("survey_overview")
        if not change_summary:
            change_summary = (
                f"已更新综述主流方法族横向对比表（共 {len(revised_overview.method_families)} 个流派、"
                f"{len(revised_overview.open_challenges)} 项开放挑战）。"
            )

    if resolved_target == "flow_graph":
        _apply_graph(raw_resp)
        if not change_summary:
            change_summary = "已根据反馈修正综述研究全景图谱。" if is_survey else "已根据反馈修正架构/流程图。"
    elif resolved_target == "terms":
        if resolved_mode == "supplement":
            _apply_terms_supplement(raw_resp)
        else:
            _apply_terms_revise(raw_resp)
    elif resolved_target == "innovations":
        _apply_innovations(raw_resp)
    elif resolved_target == "summary":
        _apply_summary(raw_resp)
    elif resolved_target == "survey_overview":
        _apply_survey_overview(raw_resp)
    else:  # auto
        raw_targets = raw_resp.get("revised_targets")
        declared: set[str] = set()
        if isinstance(raw_targets, list):
            for t in raw_targets:
                ts = str(t or "").strip().lower()
                if ts in _CONCRETE_REVISION_TARGETS:
                    declared.add(ts)
        # Also infer from non-null payloads in case LLM omitted revised_targets
        if isinstance(raw_resp.get("architecture_graph"), dict):
            declared.add("flow_graph")
        if isinstance(raw_resp.get("glossary_and_symbols"), list) or isinstance(raw_resp.get("added_glossary_items"), list):
            declared.add("terms")
        if isinstance(raw_resp.get("innovations"), list):
            declared.add("innovations")
        if isinstance(raw_resp.get("paper_meta"), dict) or isinstance(raw_resp.get("tags"), list):
            declared.add("summary")
        if isinstance(raw_resp.get("survey_overview"), dict):
            declared.add("survey_overview")

        if not declared:
            raise ValueError("模型未能识别需要修改的模块，请补充更明确的纠错说明或手动指定模块。")

        # Apply in stable order (flow_graph before innovations so related_node_ids stay aligned)
        if "flow_graph" in declared and isinstance(raw_resp.get("architecture_graph"), dict):
            _apply_graph(raw_resp)
        if "terms" in declared:
            if isinstance(raw_resp.get("glossary_and_symbols"), list):
                _apply_terms_revise(raw_resp)
            elif isinstance(raw_resp.get("added_glossary_items"), list):
                _apply_terms_supplement(raw_resp)
        if "innovations" in declared and isinstance(raw_resp.get("innovations"), list):
            _apply_innovations(raw_resp)
        if "summary" in declared and (isinstance(raw_resp.get("paper_meta"), dict) or isinstance(raw_resp.get("tags"), list)):
            _apply_summary(raw_resp)
        if "survey_overview" in declared and isinstance(raw_resp.get("survey_overview"), dict):
            _apply_survey_overview(raw_resp)

        if not revised_targets:
            raise ValueError("模型未返回任何有效的模块修订内容，已保留原解析结果。")
        if not change_summary:
            change_summary = f"已完成局部纠错修正（涉及模块：{', '.join(revised_targets)}）。"

    # Validate final assembled PaperAnalysisResult before persisting
    validated_analysis = PaperAnalysisResult(**updated_analysis)
    validated_dict = validated_analysis.model_dump()

    duration_sec = time.perf_counter() - start_ts
    usage_stats = estimate_usage_stats(
        provider=llm_config.provider,
        model=llm_config.model,
        usage=usage,
        duration_sec=duration_sec,
        requested_reasoning_effort=llm_config.reasoning_effort,
    )

    saved_record = db.apply_revision_to_paper(
        paper_id,
        new_analysis=validated_dict,
        new_tags=updated_tags,
        target=resolved_target,
        change_summary=change_summary,
        push_snapshot=push_snapshot,
    )
    if saved_record is None:
        raise ValueError("论文不存在或已被删除。")

    return {
        "paper_id": paper_id,
        "target": resolved_target,
        "revised_targets": revised_targets,
        "change_summary": change_summary,
        "analysis": validated_analysis,
        "tags": list(saved_record.get("tags") or []),
        "can_undo": bool(saved_record.get("can_undo", False)),
        "revision_history_count": int(saved_record.get("revision_history_count") or 0),
        "usage_stats": usage_stats,
    }


# ---- V1.3: Selection Explain / Translate, Paper Chat with Anchors, Token & Cost Estimation ----

_STOPWORDS_EN = {
    "the", "and", "for", "that", "this", "with", "from", "are", "was", "were", "have", "has",
    "had", "what", "which", "when", "where", "how", "why", "who", "does", "did", "can", "could",
    "would", "should", "about", "into", "their", "there", "these", "those", "paper", "study",
    "using", "used", "also", "more", "than", "between", "through", "such", "been", "being",
}
_EN_TOKEN_RE = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_\-\.]{1,}")
_ZH_RUN_RE = re.compile(r"[\u4e00-\u9fff]{2,}")
_PAGE_REF_RE = re.compile(r"(?:p\.?\s*(\d+)|page\s*(\d+)|第\s*(\d+)\s*页)", re.IGNORECASE)
_FIG_TAB_EQ_RE = re.compile(
    r"(?:fig(?:ure)?|tab(?:le)?|eq(?:uation)?|sec(?:tion)?|图|表|公式)\s*\.?\s*[sS]?\d+(?:[\.\-]\d+)*",
    re.IGNORECASE,
)
_BLOCK_ID_INLINE_RE = re.compile(r"\b(p\d+_[bt]\d+)\b")
_BLOCK_ID_ITEM_PAT = r"p\d+_[bt]\d+(?:\s*\|\s*p\.?\s*\d+)?"
_BLOCK_ID_LIST_PAT = rf"{_BLOCK_ID_ITEM_PAT}(?:\s*[,，、;；]\s*{_BLOCK_ID_ITEM_PAT})*"
_INLINE_BLOCK_ID_TAG_RE = re.compile(
    rf"(?:`?\[\s*{_BLOCK_ID_LIST_PAT}\s*\]`?"
    rf"|`?\(\s*{_BLOCK_ID_LIST_PAT}\s*\)`?"
    rf"|（\s*{_BLOCK_ID_LIST_PAT}\s*）"
    rf"|【\s*{_BLOCK_ID_LIST_PAT}\s*】"
    rf"|［\s*{_BLOCK_ID_LIST_PAT}\s*］)",
    re.IGNORECASE,
)
_CJK_CHAR_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]")


def _strip_inline_block_ids(text: str) -> str:
    """Remove leaked internal block-ID tags like [p4_b21], [p4_b21|p.4], [p4_b21, p4_b38], (p4_b21), [p6_t0]
    and tidy stray horizontal spaces around punctuation without altering newlines, indentation, or math."""
    if not text or not _INLINE_BLOCK_ID_TAG_RE.search(text):
        return text

    cleaned_lines: list[str] = []
    for line in text.split("\n"):
        if not _INLINE_BLOCK_ID_TAG_RE.search(line):
            cleaned_lines.append(line)
            continue
        stripped_lead = line.lstrip(" \t")
        indent = line[: len(line) - len(stripped_lead)]
        body = _INLINE_BLOCK_ID_TAG_RE.sub("", stripped_lead)
        body = re.sub(r"[ \t]{2,}", " ", body)
        body = re.sub(r"[ \t]+([，。；：！？、,.;:!?\)）\]】])", r"\1", body)
        body = re.sub(r"([（(\[【])[ \t]+", r"\1", body)
        body = body.strip(" \t")
        cleaned_lines.append(f"{indent}{body}" if body else "")
    return "\n".join(cleaned_lines)

_USD_TO_CNY_RATE = 7.25

# (match_substrings, display_label, input_usd_per_1m, output_usd_per_1m)
# Ordered from most specific to most general so e.g. gpt-4o-mini matches before gpt-4o.
_MODEL_PRICING_TABLE: tuple[tuple[tuple[str, ...], str, float, float], ...] = (
    (("gemini-2.5-flash-lite",), "Gemini 2.5 Flash-Lite", 0.10, 0.40),
    (("gemini-2.5-flash",), "Gemini 2.5 Flash", 0.30, 2.50),
    (("gemini-2.5-pro",), "Gemini 2.5 Pro", 1.25, 10.00),
    (("gemini-2.0-flash",), "Gemini 2.0 Flash", 0.10, 0.40),
    (("deepseek-reasoner", "deepseek-r1"), "DeepSeek Reasoner", 0.55, 2.19),
    (("deepseek-chat", "deepseek-v3"), "DeepSeek Chat", 0.27, 1.10),
    (("gpt-4o-mini",), "GPT-4o mini", 0.15, 0.60),
    (("gpt-4o",), "GPT-4o", 2.50, 10.00),
    (("gpt-4.1-mini",), "GPT-4.1 mini", 0.40, 1.60),
    (("gpt-4.1",), "GPT-4.1", 2.00, 8.00),
    (("glm-4.5-air",), "GLM-4.5-Air", 0.14, 0.55),
    (("glm-5",), "GLM-5", 0.60, 2.20),
    (("glm-4.7", "glm-4.6", "glm-4.5"), "GLM-4.5+", 0.60, 2.20),
    (("claude-3-7-sonnet", "claude-sonnet-4"), "Claude Sonnet", 3.00, 15.00),
)


def _extract_query_terms(text: str) -> list[str]:
    terms: list[str] = []
    seen: set[str] = set()

    for m in _EN_TOKEN_RE.findall(text or ""):
        tok = m.strip(".").lower()
        if len(tok) < 2 or tok in _STOPWORDS_EN:
            continue
        if tok not in seen:
            seen.add(tok)
            terms.append(tok)

    for run in _ZH_RUN_RE.findall(text or ""):
        if run not in seen:
            seen.add(run)
            terms.append(run)
        if len(run) > 2:
            for i in range(len(run) - 1):
                bg = run[i : i + 2]
                if bg not in seen:
                    seen.add(bg)
                    terms.append(bg)
    return terms


def retrieve_relevant_blocks(
    question: str,
    blocks: dict[str, dict[str, Any]],
    *,
    history: list[dict[str, str]] | None = None,
    top_k: int = 18,
) -> list[tuple[dict[str, Any], float]]:
    """Lightweight full-text block retriever scoring keywords, CJK n-grams, page refs, and captions/tables."""
    if not blocks:
        return []

    query_text = question.strip()
    if history and len(query_text) < 28:
        recent_users = [
            str(h.get("content") or "").strip()
            for h in history[-4:]
            if isinstance(h, dict) and h.get("role") == "user"
        ]
        if recent_users:
            query_text = f"{query_text} {recent_users[-1]}"

    terms = _extract_query_terms(query_text)
    mentioned_pages: set[int] = set()
    for m in _PAGE_REF_RE.finditer(query_text):
        for grp in m.groups():
            if grp and grp.isdigit():
                mentioned_pages.add(int(grp))

    fig_tab_refs = [m.group(0).strip().lower() for m in _FIG_TAB_EQ_RE.finditer(query_text)]

    # Document frequency for simple IDF weighting
    doc_freq: dict[str, int] = {}
    all_blocks = list(blocks.values())
    total_docs = max(len(all_blocks), 1)
    lowered_texts: dict[str, str] = {}
    for b in all_blocks:
        bid = str(b.get("block_id") or "")
        txt_low = str(b.get("text") or "").lower()
        lowered_texts[bid] = txt_low
        for t in terms:
            if t in txt_low:
                doc_freq[t] = doc_freq.get(t, 0) + 1

    scored: list[tuple[float, dict[str, Any]]] = []
    for b in all_blocks:
        bid = str(b.get("block_id") or "")
        txt_low = lowered_texts.get(bid, "")
        if not txt_low.strip():
            continue
        btype = str(b.get("type") or "text")
        page_num = int(b.get("page") or 1)
        score = 0.0

        for t in terms:
            if t in txt_low:
                idf = math.log((total_docs + 1.0) / (doc_freq.get(t, 1) + 0.5)) + 1.0
                weight = 1.6 if len(t) >= 4 else 1.0
                score += idf * weight

        if page_num in mentioned_pages:
            score += 6.0

        for ref in fig_tab_refs:
            num_m = re.search(r"[sS]?\d+(?:[\.\-]\d+)*", ref)
            num_tok = num_m.group(0) if num_m else ref
            if ref in txt_low:
                score += 8.5 if btype in ("caption", "table", "equation", "heading") else 4.0
            elif num_tok in txt_low and btype in ("caption", "table", "equation"):
                score += 4.5

        if score > 0 and btype in ("caption", "table", "equation", "heading"):
            score += 0.9

        scored.append((score, b))

    scored.sort(key=lambda pair: (-pair[0], _block_sort_key(pair[1])))
    selected = scored[:top_k]

    # If nothing matched keywords (e.g. generic Chinese question on an English paper), prioritize front + method + tables
    if selected and selected[0][0] <= 0.0:
        buckets = _partition_blocks_by_role(blocks)
        fallback_pool: list[dict[str, Any]] = []
        for role in ("front", "intro", "method", "experiments", "conclusion"):
            fallback_pool.extend(buckets.get(role, []))
        if not fallback_pool:
            fallback_pool = sorted(all_blocks, key=_block_sort_key)
        selected = [(0.0, b) for b in fallback_pool[:top_k]]

    # Restore natural reading order for coherent LLM reading
    selected.sort(key=lambda pair: _block_sort_key(pair[1]))
    return [(b, sc) for sc, b in selected]


async def explain_paper_selection(
    *,
    paper_record: dict[str, Any],
    selected_text: str,
    page: int | None,
    mode: str,
    llm_config: LLMConfig,
    llm_client: UnifiedLLMClient | None = None,
) -> dict[str, Any]:
    """Explain or translate a user-selected PDF text snippet in the context of the paper."""
    client = llm_client or default_llm_client
    cleaned_text = re.sub(r"\s+", " ", (selected_text or "")).strip()
    if not cleaned_text:
        raise ValueError("划选文本不能为空。")
    if len(cleaned_text) > 2000:
        cleaned_text = cleaned_text[:2000].rstrip()

    resolved_mode = "translate" if str(mode).strip().lower() == "translate" else "explain"
    blocks: dict[str, dict[str, Any]] = paper_record.get("blocks") or {}
    analysis = paper_record.get("analysis") if isinstance(paper_record.get("analysis"), dict) else None
    partial = paper_record.get("partial") if isinstance(paper_record.get("partial"), dict) else None

    meta = (
        analysis.get("paper_meta")
        if analysis and isinstance(analysis.get("paper_meta"), dict)
        else (partial.get("paper_meta") if partial and isinstance(partial.get("paper_meta"), dict) else {})
    )
    paper_title = str(meta.get("title") or paper_record.get("title") or paper_record.get("filename") or "Untitled Paper")
    domain = normalize_concrete_domain(meta.get("domain") or paper_record.get("domain"), fallback="general")
    summary_parts = [
        str(meta.get("one_line_summary") or "").strip(),
        str(meta.get("core_method") or "").strip(),
    ]
    summary = " ".join(p for p in summary_parts if p)

    # Gather same-page context if page is provided, otherwise retrieve top matching blocks
    context_blocks: list[dict[str, Any]] = []
    if page is not None:
        page_blks = [b for b in blocks.values() if int(b.get("page") or 0) == page]
        page_blks.sort(key=_block_sort_key)
        context_blocks.extend(page_blks)
    if not context_blocks and blocks:
        retrieved = retrieve_relevant_blocks(cleaned_text, blocks, top_k=8)
        context_blocks = [b for b, _ in retrieved]

    ctx_lines, _ = _take_within_budget(
        context_blocks,
        char_budget=LIGHTWEIGHT_TASK_CONTEXT_BUDGETS["explain_selection"],
    )
    page_context = "\n".join(ctx_lines)

    # Relevant glossary excerpt (keep deterministic order on same-page lookups to maximize prefix cache hits)
    raw_glossary = (
        analysis.get("glossary_and_symbols")
        if analysis and isinstance(analysis.get("glossary_and_symbols"), list)
        else (partial.get("glossary_and_symbols") if partial and isinstance(partial.get("glossary_and_symbols"), list) else [])
    )
    glossary_lines: list[str] = []
    if page is not None:
        selected_glossary = [g for g in raw_glossary if isinstance(g, dict) and str(g.get("term") or "").strip()][:8]
    else:
        sel_low = cleaned_text.lower()
        matched_first: list[dict[str, Any]] = []
        other_items: list[dict[str, Any]] = []
        for g in raw_glossary:
            if not isinstance(g, dict):
                continue
            term = str(g.get("term") or "").strip()
            if not term:
                continue
            if term.lower() in sel_low:
                matched_first.append(g)
            else:
                other_items.append(g)
        selected_glossary = (matched_first + other_items)[:8]
    for g in selected_glossary:
        glossary_lines.append(f"- {g.get('term')}: {g.get('context_meaning') or g.get('plain_meaning') or ''}")
    glossary_excerpt = "\n".join(glossary_lines)

    start_ts = time.perf_counter()
    # Converge reasoning effort only for quick translation; preserve user's full reasoning depth for complex explanations.
    effective_sel_config = (
        build_lightweight_llm_config(llm_config) if resolved_mode == "translate" else llm_config
    )
    sel_max_tokens = (
        LIGHTWEIGHT_TASK_MAX_TOKENS["explain_translate"]
        if resolved_mode == "translate"
        else LIGHTWEIGHT_TASK_MAX_TOKENS["explain_selection"]
    )
    raw_resp, usage = await _call_client_with_usage(
        client,
        config=effective_sel_config,
        system_prompt=build_explain_selection_system_prompt(mode=resolved_mode, domain=domain),
        user_prompt=build_explain_selection_user_prompt(
            selected_text=cleaned_text,
            mode=resolved_mode,
            paper_title=paper_title,
            summary=summary,
            page_context=page_context,
            glossary_excerpt=glossary_excerpt,
            page=page,
        ),
        max_tokens=sel_max_tokens,
    )

    answer = str(
        raw_resp.get("answer")
        or raw_resp.get("explanation")
        or raw_resp.get("translation")
        or raw_resp.get("content")
        or ""
    ).strip()
    if not answer:
        answer = json.dumps(raw_resp, ensure_ascii=False)
    else:
        cleaned_answer = _strip_inline_block_ids(answer).strip()
        if cleaned_answer:
            answer = cleaned_answer

    usage_stats = estimate_usage_stats(
        provider=llm_config.provider,
        model=llm_config.model,
        usage=usage,
        duration_sec=time.perf_counter() - start_ts,
        requested_reasoning_effort=llm_config.reasoning_effort,
    )

    return {
        "mode": resolved_mode,
        "selected_text": cleaned_text,
        "answer": answer,
        "page": page,
        "usage": usage_stats.model_dump(),
    }


FULL_PAPER_CHAT_MAX_CHARS = CHAT_FULL_CONTEXT_MAX_CHARS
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


def _format_chat_block_line(b: dict[str, Any]) -> str:
    page_num = max(1, int(b.get("page") or 1))
    btype = str(b.get("type") or "text")
    txt = str(b.get("text") or "").strip()
    return f"[{b['block_id']}|p.{page_num}] ({btype}) {txt}"


def _format_blocks_by_page(blocks_list: list[dict[str, Any]], total_pages: int) -> str:
    lines: list[str] = []
    current_page: int | None = None
    for b in blocks_list:
        p = max(1, int(b.get("page") or 1))
        if p != current_page:
            current_page = p
            lines.append(f"=== Page {p} / {total_pages} ===")
        lines.append(_format_chat_block_line(b))
    return "\n".join(lines)


def _build_paper_chat_context_parts(
    blocks: dict[str, dict[str, Any]],
    *,
    question: str = "",
    history: list[dict[str, str]] | None = None,
    page_count: int = 1,
    max_chars: int = FULL_PAPER_CHAT_MAX_CHARS,
    pruned_max_chars: int = CHAT_ULTRALONG_PRUNED_MAX_CHARS,
    force_pruned: bool = False,
) -> tuple[str, str, dict[str, Any]]:
    """Build prefix-cache-friendly paper chat context as `(static_prefix_context, dynamic_relevant_segments, coverage)`.

    - Path A (`full`): entire paper fits verbatim in `max_chars` -> byte-stable across turns.
    - Path B (`full_no_refs`): non-reference body + appendix fits verbatim -> byte-stable across turns.
    - Path C (`stratified_full_pages`): ultra-long papers (> `max_chars`, or `force_pruned=True`) converge to
      `min(max_chars, pruned_max_chars)`, split cleanly into:
        1) Static byte-stable skeleton (TOC + per-page heading anchors + Abstract/Front + Conclusion +
           key equations/tables/captions + balanced page fill) — 100% independent of `question` & `history`.
        2) Dynamic suffix of question-relevant contiguous page segments (`±1` neighbor blocks, deduplicated
           against the static skeleton) so multi-turn prefix caching stays intact while slashing token cost.
    """
    ordered = [b for b in sorted(blocks.values(), key=_block_sort_key) if str(b.get("text") or "").strip()]
    total_blocks = len(ordered)
    if not ordered:
        return (
            "",
            "",
            {
                "mode": "full",
                "covered_pages": 0,
                "total_pages": max(1, int(page_count or 1)),
                "covered_blocks": 0,
                "total_blocks": 0,
                "total_chars": 0,
            },
        )

    max_block_page = max(int(b.get("page") or 1) for b in ordered)
    total_pages = max(int(page_count or 1), max_block_page)

    if not force_pruned:
        # Path A: Entire paper (including References & Appendices) fits verbatim in budget
        full_text = _format_blocks_by_page(ordered, total_pages)
        if len(full_text) <= max_chars:
            covered_pages = len({int(b.get("page") or 1) for b in ordered})
            return (
                full_text,
                "",
                {
                    "mode": "full",
                    "covered_pages": covered_pages,
                    "total_pages": total_pages,
                    "covered_blocks": total_blocks,
                    "total_blocks": total_blocks,
                    "total_chars": len(full_text),
                },
            )

    # Fold References/Bibliography for Path B & Path C
    buckets = _partition_blocks_by_role(blocks)
    ref_ids = {str(b.get("block_id") or "") for b in buckets.get("references", [])}
    non_ref = [b for b in ordered if str(b.get("block_id") or "") not in ref_ids]
    if not non_ref:
        non_ref = ordered

    if not force_pruned:
        # Path B: Fold ONLY References/Bibliography if all body + appendix + tables fit verbatim
        non_ref_text = _format_blocks_by_page(non_ref, total_pages)
        if len(non_ref_text) <= max_chars:
            if ref_ids:
                non_ref_text += f"\n...[References 参考文献共 {len(ref_ids)} 个区块已折叠以完整保留正文、图表与附录]..."
            covered_pages = len({int(b.get("page") or 1) for b in non_ref})
            return (
                non_ref_text,
                "",
                {
                    "mode": "full_no_refs",
                    "covered_pages": covered_pages,
                    "total_pages": total_pages,
                    "covered_blocks": len(non_ref),
                    "total_blocks": total_blocks,
                    "total_chars": len(non_ref_text),
                },
            )

    # Path C: Ultra-long document (or explicit light mode) ->
    # On-demand pruned context: deterministic static skeleton FIRST + question-relevant page segments AFTER.
    effective_budget = min(max_chars, pruned_max_chars)
    has_question = bool(question.strip())
    static_budget = int(effective_budget * 0.62) if has_question else effective_budget

    heading_blocks = [b for b in non_ref if str(b.get("type") or "") == "heading"]
    outline_lines: list[str] = []
    outline_used = 0
    outline_budget = min(3600, max(600, static_budget // 8))
    for hb in heading_blocks:
        line = f"- [{hb['block_id']}|p.{int(hb.get('page') or 1)}] {str(hb.get('text') or '').strip()[:120]}"
        if outline_used + len(line) + 1 > outline_budget:
            break
        outline_lines.append(line)
        outline_used += len(line) + 1
    outline_str = ("=== 全文章节大纲 ===\n" + "\n".join(outline_lines) + "\n") if outline_lines else ""

    body_static_budget = max(2000, static_budget - len(outline_str) - 128)
    non_ref_map = {str(b["block_id"]): b for b in non_ref}
    non_ref_buckets = _partition_blocks_by_role(non_ref_map)

    page_groups: dict[int, list[dict[str, Any]]] = {}
    for b in non_ref:
        p = max(1, int(b.get("page") or 1))
        page_groups.setdefault(p, []).append(b)
    pages_sorted = sorted(page_groups.keys())

    static_selected_ids: set[str] = set()
    static_used = 0

    def _try_add_static(blk: dict[str, Any], limit: int, *, force_first: bool = False) -> bool:
        nonlocal static_used
        bid = str(blk.get("block_id") or "")
        if not bid or bid in static_selected_ids:
            return False
        cost = len(_format_chat_block_line(blk)) + 1
        if static_used + cost <= limit or (force_first and static_used == 0):
            static_selected_ids.add(bid)
            static_used += cost
            return True
        return False

    # Pass 1 (Static): Ensure every page has a lightweight structural anchor (first heading if present, else first short block)
    for p in pages_sorted:
        p_blks = page_groups[p]
        first_heading = next((b for b in p_blks if str(b.get("type") or "") == "heading"), None)
        anchor_blk = first_heading or p_blks[0]
        _try_add_static(anchor_blk, body_static_budget, force_first=True)

    # Pass 2 (Static): Abstract/Front matter + Conclusion blocks
    front_conc_limit = min(body_static_budget, max(static_used, int(body_static_budget * 0.40)))
    for role in ("front", "conclusion"):
        for b in non_ref_buckets.get(role, []):
            if static_used >= front_conc_limit:
                break
            _try_add_static(b, front_conc_limit)

    # Pass 3 (Static): Key formulas (equations), tables, captions, and remaining headings across the paper
    structural_limit = min(body_static_budget, max(static_used, int(body_static_budget * 0.80)))
    for b in non_ref:
        if static_used >= structural_limit:
            break
        if str(b.get("type") or "") in ("equation", "table", "caption", "heading"):
            _try_add_static(b, structural_limit)

    # Pass 4 (Static): Distribute remaining static budget evenly across pages (recycling surplus from short pages)
    rem_static = body_static_budget - static_used
    if rem_static > 200 and pages_sorted:
        n_pages = len(pages_sorted)
        raw_lens = [
            sum(
                len(_format_chat_block_line(b)) + 1
                for b in page_groups[p]
                if str(b.get("block_id") or "") not in static_selected_ids
            )
            for p in pages_sorted
        ]
        base_share = rem_static // n_pages
        allocated = [base_share] * n_pages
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

        for p, p_budget in zip(pages_sorted, allocated):
            if p_budget <= 0:
                continue
            p_used = 0
            for b in page_groups[p]:
                bid = str(b.get("block_id") or "")
                if bid in static_selected_ids:
                    continue
                cost = len(_format_chat_block_line(b)) + 1
                if p_used + cost > p_budget or static_used + cost > body_static_budget:
                    continue
                static_selected_ids.add(bid)
                p_used += cost
                static_used += cost

    static_blocks = [b for b in non_ref if str(b.get("block_id") or "") in static_selected_ids]
    static_context = f"{outline_str}{_format_blocks_by_page(static_blocks, total_pages)}".strip()

    # Dynamic Suffix: Question-relevant contiguous page segments (deduplicated against static_selected_ids)
    dynamic_selected_ids: set[str] = set()
    dynamic_context = ""
    dynamic_budget = max(0, effective_budget - len(static_context) - 64)
    if has_question and dynamic_budget >= 400:
        page_pos: dict[str, tuple[int, int]] = {}
        for p, p_blks in page_groups.items():
            for idx, blk in enumerate(p_blks):
                page_pos[str(blk.get("block_id") or "")] = (p, idx)

        rel = retrieve_relevant_blocks(question, non_ref_map, history=history, top_k=24)
        ranked_rel = sorted(rel, key=lambda pair: (-pair[1], _block_sort_key(pair[0])))
        had_positive_match = any(sc > 0 for _, sc in ranked_rel)
        dyn_used = 0
        for b, score in ranked_rel:
            if score <= 0 and (dynamic_selected_ids or had_positive_match):
                break
            bid = str(b.get("block_id") or "")
            pos = page_pos.get(bid)
            if pos is None:
                continue
            p, idx = pos
            p_blks = page_groups[p]
            # Primary matched block first, then immediate ±1 same-page neighbors to form a coherent page segment
            neighbor_indices = [idx]
            if idx - 1 >= 0:
                neighbor_indices.append(idx - 1)
            if idx + 1 < len(p_blks):
                neighbor_indices.append(idx + 1)

            for n_idx in neighbor_indices:
                cand = p_blks[n_idx]
                cbid = str(cand.get("block_id") or "")
                if not cbid or cbid in static_selected_ids or cbid in dynamic_selected_ids:
                    continue
                cost = len(_format_chat_block_line(cand)) + 1
                if dyn_used + cost > dynamic_budget:
                    if not dynamic_selected_ids and n_idx == idx:
                        dynamic_selected_ids.add(cbid)
                        dyn_used += cost
                    continue
                dynamic_selected_ids.add(cbid)
                dyn_used += cost
            if dyn_used >= dynamic_budget:
                break

        if dynamic_selected_ids:
            dynamic_blocks = [b for b in non_ref if str(b.get("block_id") or "") in dynamic_selected_ids]
            dynamic_context = (
                "=== 与当前提问最相关的原文页段 ===\n" + _format_blocks_by_page(dynamic_blocks, total_pages)
            ).strip()

    all_selected_ids = static_selected_ids | dynamic_selected_ids
    covered_pages = len(
        {int(b.get("page") or 1) for b in non_ref if str(b.get("block_id") or "") in all_selected_ids}
    )
    total_chars = len(static_context) + (len(dynamic_context) + 2 if dynamic_context else 0)
    return (
        static_context,
        dynamic_context,
        {
            "mode": "stratified_full_pages",
            "covered_pages": covered_pages,
            "total_pages": total_pages,
            "covered_blocks": len(all_selected_ids),
            "total_blocks": total_blocks,
            "total_chars": total_chars,
        },
    )


def build_full_paper_chat_context(
    blocks: dict[str, dict[str, Any]],
    *,
    question: str = "",
    history: list[dict[str, str]] | None = None,
    page_count: int = 1,
    max_chars: int = FULL_PAPER_CHAT_MAX_CHARS,
    pruned_max_chars: int = CHAT_ULTRALONG_PRUNED_MAX_CHARS,
    force_pruned: bool = False,
) -> tuple[str, dict[str, Any]]:
    """Build ordered page-by-page paper context for AI chat (verbatim up to max_chars; on-demand pruned skeleton + relevant page segments for ultra-long docs)."""
    static_ctx, dynamic_ctx, coverage = _build_paper_chat_context_parts(
        blocks,
        question=question,
        history=history,
        page_count=page_count,
        max_chars=max_chars,
        pruned_max_chars=pruned_max_chars,
        force_pruned=force_pruned,
    )
    combined = f"{static_ctx}\n\n{dynamic_ctx}".strip() if dynamic_ctx else static_ctx
    return combined, coverage


def _build_chat_graph_summary(analysis: dict[str, Any] | None) -> str:
    if not isinstance(analysis, dict):
        return ""
    graph = analysis.get("architecture_graph")
    if not isinstance(graph, dict):
        return ""
    nodes = graph.get("nodes") if isinstance(graph.get("nodes"), list) else []
    if not nodes:
        return ""
    lines: list[str] = []
    title = str(graph.get("diagram_title") or "").strip()
    if title:
        lines.append(f"图谱标题：{title}")
    for n in nodes[:18]:
        if not isinstance(n, dict):
            continue
        lbl = str(n.get("label") or n.get("id") or "").strip()
        grp = f"[{n['group']}] " if n.get("group") else ""
        ref = f" ({n['formula_ref']})" if n.get("formula_ref") else ""
        summ = str(n.get("summary") or "").strip()
        lines.append(f"- {grp}{lbl}{ref}: {summ}")
    return "\n".join(lines)


def _build_chat_glossary_summary(
    analysis: dict[str, Any] | None,
    partial: dict[str, Any] | None = None,
) -> str:
    raw_glossary = (
        analysis.get("glossary_and_symbols")
        if isinstance(analysis, dict) and isinstance(analysis.get("glossary_and_symbols"), list)
        else (
            partial.get("glossary_and_symbols")
            if isinstance(partial, dict) and isinstance(partial.get("glossary_and_symbols"), list)
            else []
        )
    )
    lines: list[str] = []
    for g in raw_glossary[:24]:
        if not isinstance(g, dict):
            continue
        term = str(g.get("term") or "").strip()
        if not term:
            continue
        meaning = str(g.get("context_meaning") or g.get("plain_meaning") or "").strip()
        lines.append(f"- {term}: {meaning}")
    return "\n".join(lines)


def _build_chat_innovations_summary(analysis: dict[str, Any] | None) -> str:
    innov_lines: list[str] = []
    if isinstance(analysis, dict) and isinstance(analysis.get("innovations"), list):
        for inn in analysis["innovations"][:8]:
            if not isinstance(inn, dict):
                continue
            cat_tag = f"/{inn['category']}" if inn.get("category") else ""
            innov_lines.append(
                f"- {inn.get('title', '')} [{inn.get('status', 'unverified')}{cat_tag}]: {inn.get('claim', '')} "
                f"(依据: {inn.get('ablation_evidence', '')})"
            )
    if isinstance(analysis, dict) and isinstance(analysis.get("survey_overview"), dict):
        sov = analysis["survey_overview"]
        if sov.get("taxonomy_summary"):
            innov_lines.append(f"- 综述分类脉络：{sov['taxonomy_summary']}")
        for fam in (sov.get("method_families") or [])[:8]:
            if isinstance(fam, dict) and fam.get("family_name"):
                innov_lines.append(
                    f"- 方法流派「{fam['family_name']}」: {fam.get('core_idea', '')} "
                    f"(优势: {fam.get('pros', '')}; 局限: {fam.get('cons', '')})"
                )
    return "\n".join(innov_lines)


async def generate_suggested_questions(
    *,
    paper_record: dict[str, Any],
    llm_config: LLMConfig,
    force: bool = False,
    context_mode: str = "light",
    llm_client: UnifiedLLMClient | None = None,
) -> dict[str, Any]:
    """Generate 3-4 concrete, paper-specific starter questions for AI Chat and persist onto analysis_json if present."""
    client = llm_client or default_llm_client
    paper_id = str(paper_record["id"])
    blocks: dict[str, dict[str, Any]] = paper_record.get("blocks") or {}
    analysis = paper_record.get("analysis") if isinstance(paper_record.get("analysis"), dict) else None
    partial = paper_record.get("partial") if isinstance(paper_record.get("partial"), dict) else None
    is_scanned_doc = bool(paper_record.get("is_scanned", False)) or (not blocks)
    page_count = max(1, int(paper_record.get("page_count") or 1))
    pdf_path = db.resolve_pdf_path(paper_record.get("pdf_path"), paper_id)
    use_full_context = str(context_mode or "light").strip().lower() == "full"

    existing_questions = (
        _sanitize_suggested_questions(analysis.get("suggested_questions"))
        if isinstance(analysis, dict)
        else []
    )
    if (not force) and len(existing_questions) >= 2:
        return {
            "paper_id": paper_id,
            "suggested_questions": existing_questions,
            "cached": True,
            "usage": None,
        }

    meta = (
        analysis.get("paper_meta")
        if analysis and isinstance(analysis.get("paper_meta"), dict)
        else (partial.get("paper_meta") if partial and isinstance(partial.get("paper_meta"), dict) else {})
    )
    paper_title = str(meta.get("title") or paper_record.get("title") or paper_record.get("filename") or "Untitled Paper")
    domain = normalize_concrete_domain(meta.get("domain") or paper_record.get("domain"), fallback="general")
    paper_type = str(meta.get("paper_type") or paper_record.get("paper_type") or "")
    summary_parts = [
        str(meta.get("one_line_summary") or "").strip(),
        str(meta.get("core_problem") or "").strip(),
        str(meta.get("core_method") or "").strip(),
    ]
    paper_summary = " ".join(p for p in summary_parts if p)

    graph_summary = _build_chat_graph_summary(analysis)
    innovations_summary = _build_chat_innovations_summary(analysis)
    glossary_summary = _build_chat_glossary_summary(analysis, partial)

    if use_full_context:
        paper_context, _cov = build_full_paper_chat_context(
            blocks,
            page_count=page_count,
            max_chars=LIGHTWEIGHT_TASK_CONTEXT_BUDGETS["suggested_questions_full"],
        )
        max_scan_pages = 6
        effective_cfg = llm_config
    else:
        has_rich_analysis = bool(graph_summary.strip() or innovations_summary.strip())
        sq_budget = (
            LIGHTWEIGHT_TASK_CONTEXT_BUDGETS["suggested_questions_with_analysis"]
            if has_rich_analysis
            else LIGHTWEIGHT_TASK_CONTEXT_BUDGETS["suggested_questions_no_analysis"]
        )
        paper_context = build_lightweight_paper_context(blocks, max_chars=sq_budget)
        max_scan_pages = 3
        effective_cfg = build_lightweight_llm_config(llm_config)

    images_b64: list[tuple[str, str]] = []
    if is_scanned_doc and effective_cfg.use_vision:
        fig_dir = get_figures_dir() / paper_id
        images_b64 = await asyncio.to_thread(
            load_scanned_page_images_base64,
            fig_dir,
            pdf_path=pdf_path,
            page_count=page_count,
            max_pages=max_scan_pages,
        )

    start_ts = time.perf_counter()
    raw_resp, usage = await _call_client_with_usage(
        client,
        config=effective_cfg,
        system_prompt=build_suggested_questions_system_prompt(domain=domain, paper_type=paper_type),
        user_prompt=build_suggested_questions_user_prompt(
            paper_title=paper_title,
            paper_summary=paper_summary,
            graph_summary=graph_summary,
            innovations_summary=innovations_summary,
            glossary_summary=glossary_summary,
            paper_context=paper_context,
            existing_questions=existing_questions if force else None,
        ),
        images_b64=images_b64 if images_b64 else None,
        max_tokens=LIGHTWEIGHT_TASK_MAX_TOKENS["suggested_questions"],
    )

    raw_list = (
        raw_resp.get("suggested_questions")
        or raw_resp.get("questions")
        or raw_resp.get("starter_questions")
        or []
    )
    questions = _sanitize_suggested_questions(raw_list, max_items=4)
    if questions and analysis is not None:
        db.save_suggested_questions(paper_id, questions)

    usage_stats = estimate_usage_stats(
        provider=llm_config.provider,
        model=llm_config.model,
        usage=usage,
        duration_sec=time.perf_counter() - start_ts,
        requested_reasoning_effort=llm_config.reasoning_effort,
    )

    return {
        "paper_id": paper_id,
        "suggested_questions": questions,
        "cached": False,
        "usage": usage_stats.model_dump(),
    }


_CHAT_STREAM_META_SENTINEL = "<<<PAPERPRISM_META>>>"
_CHAT_STREAM_META_END = "<<<END_PAPERPRISM_META>>>"


def _longest_prefix_suffix(text: str, marker: str, *, case_insensitive: bool = False) -> int:
    """Return length of the longest suffix of `text` that is a proper prefix of `marker`."""
    if not text or not marker:
        return 0
    cmp_text = text.lower() if case_insensitive else text
    cmp_marker = marker.lower() if case_insensitive else marker
    max_len = min(len(cmp_text), len(cmp_marker) - 1)
    for length in range(max_len, 0, -1):
        if cmp_text.endswith(cmp_marker[:length]):
            return length
    return 0


class _StreamChatContentSplitter:
    """Splits streamed LLM content into live reasoning (`<think>...</think>`), answer deltas, and trailing metadata JSON."""

    def __init__(self) -> None:
        self._state: str = "answer"  # "answer" | "in_think" | "meta"
        self._buf: str = ""
        self._emitted_answer: bool = False
        self._meta_parts: list[str] = []

    def feed(self, text: str) -> list[tuple[str, str]]:
        if not text:
            return []
        self._buf += text
        events: list[tuple[str, str]] = []

        while self._buf:
            if self._state == "meta":
                self._meta_parts.append(self._buf)
                self._buf = ""
                break

            if self._state == "in_think":
                low = self._buf.lower()
                end_idx = low.find("</think>")
                if end_idx != -1:
                    chunk = self._buf[:end_idx]
                    if chunk:
                        events.append(("reasoning", chunk))
                    self._buf = self._buf[end_idx + len("</think>") :].lstrip("\r\n")
                    self._state = "answer"
                    continue
                hold = _longest_prefix_suffix(self._buf, "</think>", case_insensitive=True)
                emit = self._buf[: len(self._buf) - hold]
                if emit:
                    events.append(("reasoning", emit))
                self._buf = self._buf[len(self._buf) - hold :]
                break

            # state == "answer"
            if not self._emitted_answer:
                stripped = self._buf.lstrip()
                stripped_low = stripped.lower()
                if not stripped:
                    if len(self._buf) <= 16:
                        break
                elif stripped_low.startswith("<think>"):
                    start_idx = self._buf.lower().find("<think>")
                    self._buf = self._buf[start_idx + len("<think>") :]
                    self._state = "in_think"
                    continue
                elif "<think>".startswith(stripped_low):
                    break

            meta_idx = self._buf.find(_CHAT_STREAM_META_SENTINEL)
            if meta_idx != -1:
                before = self._buf[:meta_idx]
                if before:
                    events.append(("delta", before))
                    self._emitted_answer = True
                self._meta_parts.append(self._buf[meta_idx + len(_CHAT_STREAM_META_SENTINEL) :])
                self._buf = ""
                self._state = "meta"
                break

            hold = _longest_prefix_suffix(self._buf, _CHAT_STREAM_META_SENTINEL)
            emit = self._buf[: len(self._buf) - hold]
            if emit:
                events.append(("delta", emit))
                self._emitted_answer = True
            self._buf = self._buf[len(self._buf) - hold :]
            break

        return events

    def flush(self) -> list[tuple[str, str]]:
        events: list[tuple[str, str]] = []
        if not self._buf:
            return events
        if self._state == "in_think":
            events.append(("reasoning", self._buf))
        elif self._state == "meta":
            self._meta_parts.append(self._buf)
        else:
            events.append(("delta", self._buf))
            self._emitted_answer = True
        self._buf = ""
        return events

    def parse_meta(self) -> dict[str, Any]:
        raw = "".join(self._meta_parts).strip()
        if not raw:
            return {}
        if _CHAT_STREAM_META_END in raw:
            raw = raw.split(_CHAT_STREAM_META_END, 1)[0].strip()
        try:
            return parse_json_lenient(raw)
        except Exception:
            return {}


def _build_paper_chat_stream_system_prompt(
    domain: str = "general",
    *,
    has_vision_images: bool = False,
    coverage_mode: str = "full",
) -> str:
    profile = get_domain_profile(domain, fallback="general")
    if coverage_mode == "vision_pages" or has_vision_images:
        coverage_rule = (
            "你已收到本篇论文的结构化概览与随附的论文页面视觉图像（及可用文本区块）。"
            "请结合全部随附页面图像与文本回答问题，切勿漏读后半部分页面或图表。"
        )
    elif coverage_mode == "stratified_full_pages":
        coverage_rule = (
            "你已收到本篇超长文档的完整章节大纲、核心骨架（摘要、关键公式、图表与结论及全页代表区块），"
            "并在文末附带与用户当前提问关键词最相关的原文完整页段。"
            "请结合全文骨架与相关页段证据作答；若某细节属于折叠段落而未完整展开，请如实说明。"
        )
    else:
        coverage_rule = (
            "你已收到本篇论文的**完整全文**（按页码顺序排列的全部 `[BLOCK_ID|p.页码]` 区块，涵盖摘要、引言、方法、公式、实验、表格、图注、讨论、结论与附录）"
            "以及结构化架构/流程图、创新点核验与术语表。"
            "回答前请通览全篇各页（特别是靠后页面的实验、表格、讨论与附录），切勿只看开头就妄下断言；"
            "仅当整篇文章确实未提及某项数据或实验时，才如实指出「原文未给出相关说明」，严禁编造数值或结论。"
        )
    return f"""{profile.reviewer_role_zh}
你正在「论文追问（Chat with Paper）」流式模式下回答用户关于本篇论文的深度提问。

【严格输出规则】
1. **直接流式输出中文 Markdown 正文**：不要将回答包裹在 JSON 对象或外层 ```markdown 代码块中，直接输出清晰、严谨的中文解答。
2. **全文观察与证据忠实性**：{coverage_rule}
3. **排版与公式规范**：
   - 多要点或深度分析请使用 `###` 小标题分层，段落之间留空行，避免密闭大段文字；
   - 并列说明使用简洁列表，涉及方法对比、实验消融或指标汇总时优先使用 Markdown 表格（`| 列1 | 列2 |`）；
   - 行内数学符号与公式统一使用 `$...$`，独立公式块使用 `$$...$$` 并前后留空行（直接书写标准 LaTeX，无需额外双反斜杠转义）。
   - **严禁在正文中直接输出内部区块编号（如 `[p4_b21]`、`[p6_t0]`、`(p4_b21)` 或 `p4_b21`）**；若需提及页码，请使用自然中文（如「第 4 页」）。
4. **文末结构化元数据块**：回答正文全部完成后，务必另起一行单独输出分隔标记 `{_CHAT_STREAM_META_SENTINEL}`，紧随其后输出一个合法 JSON 对象（不要再输出任何其他文字）：
{_CHAT_STREAM_META_SENTINEL}
{{"cited_block_ids": ["p1_b2", "p5_b8"], "citations": [{{"block_id": "p1_b2", "quote": "逐字摘录原文完整句子（可跨多行，便于 PDF 精确高亮定位）"}}], "suggested_followups": ["紧扣本文具体内容的推荐后续追问1？", "紧扣本文具体内容的推荐后续追问2？"]}}
   - `cited_block_ids` 与 `citations[*].block_id` 必须只填写下方论文正文中真实出现过的 `BLOCK_ID`（1–6 个，不带 `|p.X` 后缀）。
   - `suggested_followups` 必须提供 2–3 条紧扣本篇论文具体方法、实验表格、公式或局限性的深度中文后续问题（每条 25–65 字，以「？」结尾，涉及数学符号时使用 `$...$` 包裹）。
"""


def _build_paper_chat_stream_user_prompt(
    *,
    question: str,
    full_paper_context: str,
    paper_title: str,
    paper_summary: str,
    innovations_summary: str,
    history_lines: str,
    graph_summary: str = "",
    glossary_summary: str = "",
    coverage_note: str = "",
    relevant_context: str = "",
    attached_images_note: str = "",
) -> str:
    body_text = full_paper_context or "（暂无可提取文本区块）"
    graph_block = f"\n【核心结构/流程图概览】\n{graph_summary}\n" if graph_summary.strip() else ""
    glossary_block = f"\n【关键术语与符号表】\n{glossary_summary}\n" if glossary_summary.strip() else ""
    cov_block = f"（{coverage_note}）" if coverage_note.strip() else ""
    relevant_block = (
        f"\n【与当前提问最相关的原文补充页段】\n---\n{relevant_context.strip()}\n---\n"
        if relevant_context.strip()
        else ""
    )
    attachment_block = f"\n【本轮附带图片说明】\n{attached_images_note.strip()}\n" if attached_images_note.strip() else ""
    return f"""【论文标题】{paper_title}
【核心摘要】{paper_summary or '（尚未完成完整结构化解析，请直接依据下方论文正文回答）'}
【核心创新点与证据摘要】
{innovations_summary or '无'}{graph_block}{glossary_block}
【论文完整正文（按页码顺序排列，格式为 [BLOCK_ID|p.页码]）{cov_block}】
---
{body_text}
---

【最近对话历史】
{history_lines or '（首轮提问）'}{relevant_block}{attachment_block}

【用户当前提问】
{question}

请直接流式输出清晰的中文 Markdown 回答，并在末尾另起一行输出 `{_CHAT_STREAM_META_SENTINEL}` 及对应 JSON 元数据。
"""


@dataclasses.dataclass
class _PreparedPaperChat:
    cleaned_question: str
    attached_images: list[dict[str, Any]]
    blocks: dict[str, dict[str, Any]]
    paper_title: str
    domain: str
    is_survey: bool
    paper_summary: str
    innovations_summary: str
    graph_summary: str
    glossary_summary: str
    trimmed_history: list[dict[str, str]]
    history_lines: str
    full_paper_context: str
    relevant_paper_context: str
    coverage: dict[str, Any]
    coverage_note: str
    attached_images_note: str
    effective_llm_config: LLMConfig
    images_b64: list[tuple[str, str]]


async def _prepare_paper_chat_inputs(
    *,
    paper_record: dict[str, Any],
    question: str,
    history: list[dict[str, str]],
    llm_config: LLMConfig,
    user_images: list[dict[str, Any]] | None = None,
    context_mode: str = "auto",
) -> _PreparedPaperChat:
    attached_images = [
        img for img in (user_images or []) if isinstance(img, dict) and str(img.get("data_url") or "").strip()
    ][:4]
    cleaned_question = (question or "").strip()
    if not cleaned_question and attached_images:
        cleaned_question = "请结合论文上下文详细解读这张图片。"
    if not cleaned_question:
        raise ValueError("提问内容不能为空。")
    if len(cleaned_question) > 3000:
        cleaned_question = cleaned_question[:3000].rstrip()

    paper_id = str(paper_record["id"])
    blocks: dict[str, dict[str, Any]] = paper_record.get("blocks") or {}
    analysis = paper_record.get("analysis") if isinstance(paper_record.get("analysis"), dict) else None
    partial = paper_record.get("partial") if isinstance(paper_record.get("partial"), dict) else None
    is_scanned_doc = bool(paper_record.get("is_scanned", False)) or (not blocks)
    page_count = max(1, int(paper_record.get("page_count") or 1))
    pdf_path = db.resolve_pdf_path(paper_record.get("pdf_path"), paper_id)

    meta = (
        analysis.get("paper_meta")
        if analysis and isinstance(analysis.get("paper_meta"), dict)
        else (partial.get("paper_meta") if partial and isinstance(partial.get("paper_meta"), dict) else {})
    )
    paper_title = str(meta.get("title") or paper_record.get("title") or paper_record.get("filename") or "Untitled Paper")
    domain = normalize_concrete_domain(meta.get("domain") or paper_record.get("domain"), fallback="general")
    paper_type = str(meta.get("paper_type") or paper_record.get("paper_type") or "")
    is_survey = is_survey_paper_type(paper_type)
    summary_parts = [
        str(meta.get("one_line_summary") or "").strip(),
        str(meta.get("core_problem") or "").strip(),
        str(meta.get("core_method") or "").strip(),
    ]
    paper_summary = " ".join(p for p in summary_parts if p)

    innovations_summary = _build_chat_innovations_summary(analysis)
    graph_summary = _build_chat_graph_summary(analysis)
    glossary_summary = _build_chat_glossary_summary(analysis, partial)

    trimmed_history = history[-8:] if history else []
    history_lines = "\n".join(
        f"{'用户' if h.get('role') == 'user' else '助手'}：{str(h.get('content') or '').strip()[:600]}"
        for h in trimmed_history
        if isinstance(h, dict) and str(h.get("content") or "").strip()
    )

    resolved_ctx_mode = str(context_mode or "auto").strip().lower()
    if resolved_ctx_mode == "full":
        chat_max_chars = CHAT_FULL_FALLBACK_MAX_CHARS
        chat_pruned_chars = CHAT_ULTRALONG_PRUNED_MAX_CHARS
        force_pruned = False
    elif resolved_ctx_mode == "light":
        chat_max_chars = CHAT_LIGHT_CONTEXT_MAX_CHARS
        chat_pruned_chars = CHAT_LIGHT_CONTEXT_MAX_CHARS
        force_pruned = True
    else:
        chat_max_chars = FULL_PAPER_CHAT_MAX_CHARS
        chat_pruned_chars = CHAT_ULTRALONG_PRUNED_MAX_CHARS
        force_pruned = False

    full_paper_context, relevant_paper_context, coverage = _build_paper_chat_context_parts(
        blocks,
        question=cleaned_question,
        history=trimmed_history,
        page_count=page_count,
        max_chars=chat_max_chars,
        pruned_max_chars=chat_pruned_chars,
        force_pruned=force_pruned,
    )

    effective_llm_config = (
        dataclasses.replace(llm_config, use_vision=True) if attached_images else llm_config
    )

    images_b64: list[tuple[str, str]] = []
    for idx, img in enumerate(attached_images, start=1):
        data_url = str(img.get("data_url") or "").strip()
        caption = str(img.get("caption") or "").strip()
        label = f"用户附图 {idx}：{caption}" if caption else f"用户附图 {idx}"
        images_b64.append((label, data_url))

    scanned_images_count = 0
    if is_scanned_doc and effective_llm_config.use_vision:
        fig_dir = get_figures_dir() / paper_id
        remaining_slots = max(0, 10 - len(images_b64))
        scanned_imgs = (
            await asyncio.to_thread(
                load_scanned_page_images_base64,
                fig_dir,
                pdf_path=pdf_path,
                page_count=page_count,
                max_pages=remaining_slots,
            )
            if remaining_slots > 0
            else []
        )
        if scanned_imgs:
            scanned_images_count = len(scanned_imgs)
            images_b64.extend(scanned_imgs)
            coverage["mode"] = "vision_pages"
            coverage["covered_pages"] = max(int(coverage.get("covered_pages") or 0), scanned_images_count)
            scan_chat_note = (
                f"[扫描版 PDF 视觉直读：已附带 {scanned_images_count} 页清晰扫描图像供直接阅读]"
            )
            full_paper_context = f"{scan_chat_note}\n{full_paper_context}".strip()

    # Keep coverage_note strictly dependent on the paper's fixed representation (never per-turn user attachments or dynamic counts)
    # so the prompt prefix stays byte-for-byte identical across turns for Prefix Caching!
    if coverage["mode"] == "full":
        coverage_note = f"已完整提供全篇 {coverage['covered_pages']}/{coverage['total_pages']} 页、共 {coverage['covered_blocks']} 个原文区块"
    elif coverage["mode"] == "full_no_refs":
        coverage_note = f"已完整提供正文与附录 {coverage['covered_pages']}/{coverage['total_pages']} 页、共 {coverage['covered_blocks']} 个区块（仅折叠参考文献）"
    elif coverage["mode"] == "vision_pages":
        coverage_note = f"扫描版视觉直读模式：已附带 {scanned_images_count}/{coverage['total_pages']} 页图像"
    else:
        coverage_note = (
            f"超长文档按需裁剪模式：固定骨架覆盖全篇 {coverage['total_pages']} 页目录、核心公式/图表与结论，"
            f"文末附带与当前提问最相关的原文页段"
        )
    attached_images_note = (
        f"本轮提问另附带用户上传/截取的 {len(attached_images)} 张图片，请结合图片与上方论文原文作答。"
        if attached_images
        else ""
    )

    return _PreparedPaperChat(
        cleaned_question=cleaned_question,
        attached_images=attached_images,
        blocks=blocks,
        paper_title=paper_title,
        domain=domain,
        is_survey=is_survey,
        paper_summary=paper_summary,
        innovations_summary=innovations_summary,
        graph_summary=graph_summary,
        glossary_summary=glossary_summary,
        trimmed_history=trimmed_history,
        history_lines=history_lines,
        full_paper_context=full_paper_context,
        relevant_paper_context=relevant_paper_context,
        coverage=coverage,
        coverage_note=coverage_note,
        attached_images_note=attached_images_note,
        effective_llm_config=effective_llm_config,
        images_b64=images_b64,
    )


def _finalize_paper_chat_result(
    *,
    answer: str,
    raw_meta: dict[str, Any],
    reasoning: str | None,
    prepared: _PreparedPaperChat,
    llm_config: LLMConfig,
    usage: TokenUsage,
    duration_sec: float,
) -> dict[str, Any]:
    final_answer = (answer or "").strip()
    if not final_answer:
        final_answer = "未能生成有效回答，请尝试换一种问法重试。"

    blocks = prepared.blocks
    candidate_ids: list[str] = []
    quote_by_bid: dict[str, str] = {}

    raw_citations = raw_meta.get("citations") if isinstance(raw_meta, dict) else None
    if isinstance(raw_citations, list):
        for item in raw_citations:
            if not isinstance(item, dict):
                continue
            raw_bid = str(item.get("block_id") or "").strip("[]() ")
            if "|" in raw_bid:
                raw_bid = raw_bid.split("|", 1)[0].strip()
            if not raw_bid:
                continue
            candidate_ids.append(raw_bid)
            q_txt = str(item.get("quote") or "").strip()
            if q_txt and raw_bid not in quote_by_bid:
                quote_by_bid[raw_bid] = q_txt[:320]

    raw_cited = raw_meta.get("cited_block_ids") if isinstance(raw_meta, dict) else None
    if isinstance(raw_cited, list):
        for item in raw_cited:
            if isinstance(item, dict) and item.get("block_id"):
                raw_bid = str(item["block_id"]).strip("[]() ")
                if "|" in raw_bid:
                    raw_bid = raw_bid.split("|", 1)[0].strip()
                candidate_ids.append(raw_bid)
                q_txt = str(item.get("quote") or "").strip()
                if q_txt and raw_bid not in quote_by_bid:
                    quote_by_bid[raw_bid] = q_txt[:320]
            elif item is not None:
                raw_s = str(item).strip("[]() ")
                if "|" in raw_s:
                    raw_s = raw_s.split("|", 1)[0].strip()
                candidate_ids.append(raw_s)

    raw_anchors_field = raw_meta.get("anchors") if isinstance(raw_meta, dict) else None
    if isinstance(raw_anchors_field, list):
        for item in raw_anchors_field:
            if isinstance(item, dict) and item.get("block_id"):
                raw_bid = str(item["block_id"]).strip("[]() ")
                if "|" in raw_bid:
                    raw_bid = raw_bid.split("|", 1)[0].strip()
                candidate_ids.append(raw_bid)
                q_txt = str(item.get("quote") or "").strip()
                if q_txt and raw_bid not in quote_by_bid:
                    quote_by_bid[raw_bid] = q_txt[:320]
            elif isinstance(item, str):
                raw_s = item.strip("[]() ")
                if "|" in raw_s:
                    raw_s = raw_s.split("|", 1)[0].strip()
                candidate_ids.append(raw_s)

    for m in _BLOCK_ID_INLINE_RE.finditer(final_answer):
        candidate_ids.append(m.group(1))

    cleaned_answer = _strip_inline_block_ids(final_answer).strip()
    if cleaned_answer:
        final_answer = cleaned_answer

    anchors: list[Anchor] = []
    seen_bids: set[str] = set()
    for bid in candidate_ids:
        if bid in seen_bids or bid not in blocks:
            continue
        blk = blocks[bid]
        bbox = blk.get("bbox")
        if not isinstance(bbox, list) or len(bbox) != 4:
            continue
        seen_bids.add(bid)
        resolved_quote = quote_by_bid.get(bid) or str(blk.get("text") or "").strip()[:320]
        anchors.append(
            Anchor(
                block_id=bid,
                page=max(1, int(blk.get("page") or 1)),
                bbox=[float(v) for v in bbox],
                quote=resolved_quote,
            )
        )
        if len(anchors) >= 6:
            break

    if not anchors and blocks:
        retrieved_fallback = retrieve_relevant_blocks(
            prepared.cleaned_question,
            blocks,
            history=prepared.trimmed_history,
            top_k=4,
        )
        for b, score in sorted(retrieved_fallback, key=lambda pair: -pair[1]):
            if score <= 0 and len(anchors) >= 1:
                break
            bid = str(b.get("block_id") or "")
            bbox = b.get("bbox")
            if bid in blocks and isinstance(bbox, list) and len(bbox) == 4 and bid not in seen_bids:
                seen_bids.add(bid)
                anchors.append(
                    Anchor(
                        block_id=bid,
                        page=max(1, int(b.get("page") or 1)),
                        bbox=[float(v) for v in bbox],
                        quote=str(b.get("text") or "").strip()[:320],
                    )
                )
            if len(anchors) >= 2:
                break

    raw_followups = raw_meta.get("suggested_followups") if isinstance(raw_meta, dict) else None
    followups: list[str] = []
    if isinstance(raw_followups, list):
        for item in raw_followups:
            s = _trim_followup_question(str(item or ""), max_len=240)
            if s and s not in followups:
                followups.append(s)
            if len(followups) >= 3:
                break

    default_followups = (
        [
            "这篇综述将现有研究划分为哪几个核心方法流派，各自的代表工作和优缺点是什么？",
            "文中汇总了哪些主流评测基准与数据集？不同流派在关键指标上呈现什么权衡？",
            "综述指出的当前最关键开放挑战和未来值得探索的研究方向有哪些？",
        ]
        if prepared.is_survey
        else [
            "这项研究与现有最强基线方法相比，核心优势和额外代价分别是什么？",
            "原文的消融实验或对照验证中，哪项证据最关键？是否存在未充分验证的假设？",
            "核心公式或实验设定中的关键超参数/控制变量是如何选择的？",
        ]
    )
    for fb in default_followups:
        if len(followups) >= 2:
            break
        if fb not in followups:
            followups.append(fb)

    usage_stats = estimate_usage_stats(
        provider=llm_config.provider,
        model=llm_config.model,
        usage=usage,
        duration_sec=duration_sec,
        requested_reasoning_effort=llm_config.reasoning_effort,
    )

    raw_vision_fallback = getattr(usage, "vision_fallback_reason", None)
    vision_fallback_reason: str | None = None
    if raw_vision_fallback:
        vision_fallback_reason = (
            f"当前模型（{prepared.effective_llm_config.model}）不支持图片输入，已回退为纯文本回答。"
            if prepared.attached_images
            else str(raw_vision_fallback)
        )

    cleaned_reasoning = (reasoning or "").strip() or None
    return {
        "answer": final_answer,
        "reasoning": cleaned_reasoning,
        "anchors": [a.model_dump() for a in anchors],
        "suggested_followups": followups[:3],
        "context_coverage": prepared.coverage,
        "vision_fallback_reason": vision_fallback_reason,
        "usage": usage_stats.model_dump(),
    }


async def chat_with_paper(
    *,
    paper_record: dict[str, Any],
    question: str,
    history: list[dict[str, str]],
    llm_config: LLMConfig,
    user_images: list[dict[str, Any]] | None = None,
    context_mode: str = "auto",
    llm_client: UnifiedLLMClient | None = None,
) -> dict[str, Any]:
    """Answer user questions with prefix-cached full paper visibility (or on-demand pruned skeleton + relevant page segments for ultra-long papers) and resolve real PDF Anchor[] citations."""
    client = llm_client or default_llm_client
    prepared = await _prepare_paper_chat_inputs(
        paper_record=paper_record,
        question=question,
        history=history,
        llm_config=llm_config,
        user_images=user_images,
        context_mode=context_mode,
    )

    start_ts = time.perf_counter()
    raw_resp, usage = await _call_client_with_usage(
        client,
        config=prepared.effective_llm_config,
        system_prompt=build_paper_chat_system_prompt(
            domain=prepared.domain,
            has_vision_images=(prepared.coverage["mode"] == "vision_pages"),
            coverage_mode=str(prepared.coverage["mode"]),
        ),
        user_prompt=build_paper_chat_user_prompt(
            question=prepared.cleaned_question,
            full_paper_context=prepared.full_paper_context,
            paper_title=prepared.paper_title,
            paper_summary=prepared.paper_summary,
            innovations_summary=prepared.innovations_summary,
            graph_summary=prepared.graph_summary,
            glossary_summary=prepared.glossary_summary,
            history_lines=prepared.history_lines,
            coverage_note=prepared.coverage_note,
            relevant_context=prepared.relevant_paper_context,
            attached_images_note=prepared.attached_images_note,
        ),
        images_b64=prepared.images_b64 if prepared.images_b64 else None,
    )

    answer = str(raw_resp.get("answer") or raw_resp.get("response") or "").strip()
    return _finalize_paper_chat_result(
        answer=answer,
        raw_meta=raw_resp if isinstance(raw_resp, dict) else {},
        reasoning=None,
        prepared=prepared,
        llm_config=llm_config,
        usage=usage,
        duration_sec=time.perf_counter() - start_ts,
    )


async def chat_with_paper_stream(
    *,
    paper_record: dict[str, Any],
    question: str,
    history: list[dict[str, str]],
    llm_config: LLMConfig,
    user_images: list[dict[str, Any]] | None = None,
    context_mode: str = "auto",
    llm_client: UnifiedLLMClient | None = None,
    cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
) -> AsyncIterator[dict[str, Any]]:
    """Stream paper Q&A as real-time reasoning/delta chunks, followed by a finalized result with verified PDF anchors."""
    client = llm_client or default_llm_client
    prepared = await _prepare_paper_chat_inputs(
        paper_record=paper_record,
        question=question,
        history=history,
        llm_config=llm_config,
        user_images=user_images,
        context_mode=context_mode,
    )

    start_ts = time.perf_counter()
    answer_parts: list[str] = []
    reasoning_parts: list[str] = []
    final_usage = TokenUsage()
    splitter = _StreamChatContentSplitter()

    stream_fn = getattr(client, "stream_text_with_usage", None)
    if callable(stream_fn):
        async for chunk in stream_fn(
            config=prepared.effective_llm_config,
            system_prompt=_build_paper_chat_stream_system_prompt(
                domain=prepared.domain,
                has_vision_images=(prepared.coverage["mode"] == "vision_pages"),
                coverage_mode=str(prepared.coverage["mode"]),
            ),
            user_prompt=_build_paper_chat_stream_user_prompt(
                question=prepared.cleaned_question,
                full_paper_context=prepared.full_paper_context,
                paper_title=prepared.paper_title,
                paper_summary=prepared.paper_summary,
                innovations_summary=prepared.innovations_summary,
                graph_summary=prepared.graph_summary,
                glossary_summary=prepared.glossary_summary,
                history_lines=prepared.history_lines,
                coverage_note=prepared.coverage_note,
                relevant_context=prepared.relevant_paper_context,
                attached_images_note=prepared.attached_images_note,
            ),
            images_b64=prepared.images_b64 if prepared.images_b64 else None,
            cancel_check=cancel_check,
        ):
            ev_type = chunk.get("type")
            if ev_type == "reasoning":
                r_txt = str(chunk.get("text") or "")
                if r_txt:
                    reasoning_parts.append(r_txt)
                    yield {"event": "reasoning", "data": {"text": r_txt}}
            elif ev_type == "delta":
                c_txt = str(chunk.get("text") or "")
                for sub_type, sub_txt in splitter.feed(c_txt):
                    if sub_type == "reasoning":
                        reasoning_parts.append(sub_txt)
                        yield {"event": "reasoning", "data": {"text": sub_txt}}
                    elif sub_type == "delta":
                        answer_parts.append(sub_txt)
                        yield {"event": "delta", "data": {"text": sub_txt}}
            elif ev_type == "done":
                maybe_usage = chunk.get("usage")
                if isinstance(maybe_usage, TokenUsage):
                    final_usage = maybe_usage

        for sub_type, sub_txt in splitter.flush():
            if sub_type == "reasoning":
                reasoning_parts.append(sub_txt)
                yield {"event": "reasoning", "data": {"text": sub_txt}}
            elif sub_type == "delta":
                answer_parts.append(sub_txt)
                yield {"event": "delta", "data": {"text": sub_txt}}

        raw_meta = splitter.parse_meta()
        raw_answer = "".join(answer_parts)
    else:
        raw_resp, final_usage = await _call_client_with_usage(
            client,
            config=prepared.effective_llm_config,
            system_prompt=build_paper_chat_system_prompt(
                domain=prepared.domain,
                has_vision_images=(prepared.coverage["mode"] == "vision_pages"),
                coverage_mode=str(prepared.coverage["mode"]),
            ),
            user_prompt=build_paper_chat_user_prompt(
                question=prepared.cleaned_question,
                full_paper_context=prepared.full_paper_context,
                paper_title=prepared.paper_title,
                paper_summary=prepared.paper_summary,
                innovations_summary=prepared.innovations_summary,
                graph_summary=prepared.graph_summary,
                glossary_summary=prepared.glossary_summary,
                history_lines=prepared.history_lines,
                coverage_note=prepared.coverage_note,
                relevant_context=prepared.relevant_paper_context,
                attached_images_note=prepared.attached_images_note,
            ),
            images_b64=prepared.images_b64 if prepared.images_b64 else None,
        )
        raw_meta = raw_resp if isinstance(raw_resp, dict) else {}
        raw_answer = str(raw_meta.get("answer") or raw_meta.get("response") or "")
        if raw_answer:
            yield {"event": "delta", "data": {"text": raw_answer}}

    finalized = _finalize_paper_chat_result(
        answer=raw_answer,
        raw_meta=raw_meta,
        reasoning="".join(reasoning_parts),
        prepared=prepared,
        llm_config=llm_config,
        usage=final_usage,
        duration_sec=time.perf_counter() - start_ts,
    )
    yield {"event": "final", "data": finalized}


def estimate_text_tokens(text: str) -> int:
    if not text:
        return 0
    cjk = len(_CJK_CHAR_RE.findall(text))
    other = max(0, len(text) - cjk)
    return int(math.ceil(cjk * 0.72 + other / 3.8))


def _lookup_model_pricing(model: str) -> tuple[str, float, float] | None:
    low = (model or "").strip().lower()
    if not low:
        return None
    for patterns, label, in_price, out_price in _MODEL_PRICING_TABLE:
        if any(pat in low for pat in patterns):
            return label, in_price, out_price
    return None


def estimate_paper_analysis_cost(
    *,
    paper_record: dict[str, Any],
    provider: str | None = None,
    model: str | None = None,
    use_vision: bool | None = None,
) -> PaperEstimateResponse:
    """Estimate Stage 1 + Stage 2 + Critic input/output tokens and reference USD/CNY cost before analysis."""
    paper_id = str(paper_record["id"])
    page_count = max(1, int(paper_record.get("page_count") or 1))
    is_scanned = bool(paper_record.get("is_scanned", False))
    blocks: dict[str, dict[str, Any]] = paper_record.get("blocks") or {}
    figures: list[dict[str, Any]] = paper_record.get("figures") or []
    method_pages: list[int] = paper_record.get("method_pages") or [1]

    resolved_provider = (provider or "").strip().lower()
    if resolved_provider not in PROVIDER_DEFAULTS:
        if has_env_gemini():
            resolved_provider = "gemini"
        elif has_env_deepseek():
            resolved_provider = "deepseek"
        else:
            resolved_provider = "gemini"
    defaults = PROVIDER_DEFAULTS[resolved_provider]
    resolved_model = (model or "").strip() or str(defaults["model"])
    vision_cap = infer_model_supports_vision(resolved_provider, resolved_model)
    if use_vision is None:
        resolved_vision = vision_cap if vision_cap is not None else bool(defaults["use_vision"])
    else:
        resolved_vision = bool(use_vision)
    if resolved_provider == "deepseek" and vision_cap is False:
        resolved_vision = False

    total_chars = sum(len(str(b.get("text") or "")) for b in blocks.values())
    stage1_ctx = build_stage1_context(blocks)
    stage2_ctx = build_stage2_context(blocks)

    stage1_text_tokens = estimate_text_tokens(stage1_ctx)
    stage2_text_tokens = estimate_text_tokens(stage2_ctx)

    # Prompt templates + expected lightweight Critic pass (~1500 input tokens)
    prompt_overhead_tokens = 900 + 1300 + 1500

    if resolved_vision:
        if is_scanned:
            vision_image_count = min(page_count, 10)
            # Scanned direct-read sends scanned page images to BOTH Stage 1 and Stage 2
            vision_input_tokens = vision_image_count * 1200 * 2
        else:
            vision_image_count = min(3, max(1, len(figures) + min(len(method_pages), 2)))
            vision_input_tokens = vision_image_count * 1100
    else:
        vision_image_count = 0
        vision_input_tokens = 0

    estimated_input_tokens = stage1_text_tokens + stage2_text_tokens + prompt_overhead_tokens + vision_input_tokens
    # Output tokens: Stage 1 (~1200) + Stage 2 (~2400-3800) + Critic (~600)
    estimated_output_tokens = 3800 + min(page_count, 30) * 60

    pricing = _lookup_model_pricing(resolved_model)
    if pricing is not None:
        label, in_per_m, out_per_m = pricing
        cost_usd = (estimated_input_tokens / 1_000_000.0) * in_per_m + (estimated_output_tokens / 1_000_000.0) * out_per_m
        cost_cny = cost_usd * _USD_TO_CNY_RATE
        estimated_cost_usd: float | None = round(cost_usd, 5)
        estimated_cost_cny: float | None = round(cost_cny, 4)
        currency_note = (
            f"按 {label} 参考单价估算（输入 ${in_per_m}/M、输出 ${out_per_m}/M，含 Stage 1+2+拓扑自检，"
            f"汇率 1 USD ≈ {_USD_TO_CNY_RATE} CNY，仅供参考）"
        )
    else:
        estimated_cost_usd = None
        estimated_cost_cny = None
        currency_note = f"模型 {resolved_model} 暂无内置参考单价，仅展示 Token 预估（汇率参考 1 USD ≈ {_USD_TO_CNY_RATE} CNY）"

    warn_long_paper = (page_count >= 25) or (estimated_input_tokens >= 30000)

    return PaperEstimateResponse(
        paper_id=paper_id,
        page_count=page_count,
        total_chars=total_chars,
        is_scanned=is_scanned,
        estimated_input_tokens=estimated_input_tokens,
        estimated_output_tokens=estimated_output_tokens,
        vision_image_count=vision_image_count,
        estimated_cost_usd=estimated_cost_usd,
        estimated_cost_cny=estimated_cost_cny,
        currency_note=currency_note,
        warn_long_paper=warn_long_paper,
    )
