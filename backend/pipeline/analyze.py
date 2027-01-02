from __future__ import annotations

import asyncio
import time
from typing import Any, AsyncIterator

from backend.config import LIGHTWEIGHT_TASK_MAX_TOKENS, get_figures_dir
from backend.parsers.pymupdf_parser import (
    load_figure_images_base64,
    load_scanned_page_images_base64,
    render_pages_to_base64,
)
from backend.pipeline.domain_profiles import (
    get_domain_profile,
    is_survey_paper_type,
    normalize_concrete_domain,
    normalize_domain_preset,
)
from backend.pipeline.normalize import (
    _GENERIC_BANNED_TERMS,
    _build_paper_specific_fallback_questions,
    _call_client_with_usage,
    _check_disconnected,
    _format_heartbeat_message,
    _resolve_db,
    _resolve_default_llm_client,
    _sanitize_suggested_questions,
    _sanitize_survey_overview,
    _token_usage_from_dict,
    _token_usage_to_dict,
    build_stage1_context,
    build_stage2_context,
    build_survey_context,
    extract_candidate_terms_hint,
    extract_key_visual_refs,
    format_sse,
    inspect_graph_topology_issues,
    resolve_visual_pages,
    sanitize_graph_only,
    sanitize_stage1,
    sanitize_stage2,
)
from backend.pipeline.prompts import (
    build_critic_graph_system_prompt,
    build_critic_graph_user_prompt,
    build_stage1_system_prompt,
    build_stage1_user_prompt,
    build_stage2_system_prompt,
    build_stage2_user_prompt,
)
from backend.schemas import (
    GlossaryItem,
    PaperAnalysisResult,
    PaperMeta,
)
from backend.services.diagnostics import diag_scanned_requires_vision
from backend.services.llm_client import (
    AnalysisCancelledError,
    LLMConfig,
    TokenUsage,
    UnifiedLLMClient,
    estimate_usage_stats,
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
    client = llm_client or _resolve_default_llm_client()
    paper_id = paper_record["id"]
    blocks: dict[str, dict[str, Any]] = paper_record.get("blocks") or {}
    figures: list[dict[str, Any]] = paper_record.get("figures") or []
    method_pages: list[int] = paper_record.get("method_pages") or [1]
    pdf_path = _resolve_db().resolve_pdf_path(paper_record.get("pdf_path"), paper_id)
    had_full_analysis = paper_record.get("analysis") is not None
    normalized_preset = normalize_domain_preset(domain_preset)
    is_scanned_doc = bool(paper_record.get("is_scanned", False)) or (not blocks)
    page_count = int(paper_record.get("page_count") or 1)

    if is_scanned_doc and not llm_config.use_vision:
        await asyncio.to_thread(_resolve_db().update_status, paper_id, "error")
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
                await asyncio.to_thread(_resolve_db().clear_partial_analysis, paper_id)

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
            await asyncio.to_thread(
                _resolve_db().save_partial_analysis,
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
        await asyncio.to_thread(
            _resolve_db().save_analysis,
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
            await asyncio.to_thread(_resolve_db().update_status, paper_id, "partial")
        else:
            await asyncio.to_thread(_resolve_db().update_status, paper_id, "analyzed" if had_full_analysis else "parsed")
        return
