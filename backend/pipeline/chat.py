from __future__ import annotations

import asyncio
import dataclasses
import json
import math
import re
import time
from typing import Any, AsyncIterator, Awaitable, Callable

from backend.config import (
    CHAT_FULL_CONTEXT_MAX_CHARS,
    CHAT_FULL_FALLBACK_MAX_CHARS,
    CHAT_LIGHT_CONTEXT_MAX_CHARS,
    CHAT_ULTRALONG_PRUNED_MAX_CHARS,
    LIGHTWEIGHT_TASK_CONTEXT_BUDGETS,
    LIGHTWEIGHT_TASK_MAX_TOKENS,
    get_figures_dir,
)
from backend.parsers.pymupdf_parser import (
    load_scanned_page_images_base64,
)
from backend.pipeline.domain_profiles import (
    get_domain_profile,
    is_survey_paper_type,
    normalize_concrete_domain,
)
from backend.pipeline.normalize import (
    _BLOCK_ID_INLINE_RE,
    _block_sort_key,
    _call_client_with_usage,
    _partition_blocks_by_role,
    _resolve_db,
    _resolve_default_llm_client,
    _sanitize_suggested_questions,
    _take_within_budget,
    _trim_followup_question,
    build_lightweight_paper_context,
)
from backend.pipeline.prompts import (
    build_explain_selection_system_prompt,
    build_explain_selection_user_prompt,
    build_paper_chat_system_prompt,
    build_paper_chat_user_prompt,
    build_suggested_questions_system_prompt,
    build_suggested_questions_user_prompt,
)
from backend.schemas import Anchor
from backend.services.llm_client import (
    LLMConfig,
    TokenUsage,
    UnifiedLLMClient,
    build_lightweight_llm_config,
    estimate_usage_stats,
    parse_json_lenient,
)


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
    client = llm_client or _resolve_default_llm_client()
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

        for p, p_budget in zip(pages_sorted, allocated, strict=True):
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
    client = llm_client or _resolve_default_llm_client()
    paper_id = str(paper_record["id"])
    blocks: dict[str, dict[str, Any]] = paper_record.get("blocks") or {}
    analysis = paper_record.get("analysis") if isinstance(paper_record.get("analysis"), dict) else None
    partial = paper_record.get("partial") if isinstance(paper_record.get("partial"), dict) else None
    is_scanned_doc = bool(paper_record.get("is_scanned", False)) or (not blocks)
    page_count = max(1, int(paper_record.get("page_count") or 1))
    pdf_path = _resolve_db().resolve_pdf_path(paper_record.get("pdf_path"), paper_id)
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
        await asyncio.to_thread(_resolve_db().save_suggested_questions, paper_id, questions)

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
    pdf_path = _resolve_db().resolve_pdf_path(paper_record.get("pdf_path"), paper_id)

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
    client = llm_client or _resolve_default_llm_client()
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
    client = llm_client or _resolve_default_llm_client()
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
