from __future__ import annotations

import asyncio
import copy
import re
import time
from typing import Any

from backend.config import (
    LIGHTWEIGHT_TASK_CONTEXT_BUDGETS,
    LIGHTWEIGHT_TASK_MAX_TOKENS,
)
from backend.pipeline.chat import retrieve_relevant_blocks
from backend.pipeline.domain_profiles import (
    get_domain_profile,
    is_survey_paper_type,
    normalize_concrete_domain,
)
from backend.pipeline.normalize import (
    _BLOCK_ID_INLINE_RE,
    _call_client_with_usage,
    _resolve_db,
    _resolve_default_llm_client,
    _sanitize_glossary_items,
    _sanitize_innovations,
    _sanitize_survey_overview,
    _take_within_budget,
    _term_normalized_keys,
    build_lightweight_paper_context,
    build_stage1_context,
    build_stage2_context,
    build_survey_context,
    extract_candidate_terms_hint,
    sanitize_graph_only,
)
from backend.pipeline.prompts import (
    build_graph_edit_system_prompt,
    build_graph_edit_user_prompt,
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
)
from backend.schemas import (
    ArchitectureGraph,
    PaperAnalysisResult,
    PaperMeta,
    UsageStats,
    normalize_paper_type_value,
)
from backend.services.llm_client import (
    LLMConfig,
    UnifiedLLMClient,
    build_lightweight_llm_config,
    estimate_usage_stats,
)


async def edit_architecture_graph(
    *,
    paper_record: dict[str, Any],
    instruction: str,
    llm_config: LLMConfig,
    llm_client: UnifiedLLMClient | None = None,
) -> tuple[ArchitectureGraph, UsageStats]:
    """Apply an incremental user edit instruction to an existing paper's architecture_graph and persist it."""
    client = llm_client or _resolve_default_llm_client()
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

    await asyncio.to_thread(_resolve_db().save_analysis, paper_id, updated_analysis, status="analyzed")
    return revised_graph, usage_stats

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
    client = llm_client or _resolve_default_llm_client()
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
            updated_tags = _resolve_db().sanitize_tags([str(t) for t in raw_payload["tags"]])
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

    saved_record = await asyncio.to_thread(
        _resolve_db().apply_revision_to_paper,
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
