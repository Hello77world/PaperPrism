from __future__ import annotations

import asyncio
from typing import Any, AsyncIterator

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.responses import StreamingResponse

from backend.routers.deps import (
    _ActiveAnalysisTask,
    _active_analysis_tasks,
    _ensure_fresh_demo_or_get,
    _format_sse,
    _merge_llm_headers,
)
from backend.schemas import (
    ActiveAnalysisTaskItem,
    AnalyzeRequest,
    ErrorDiagnostic,
    EstimateRequest,
    GraphEditRequest,
    GraphEditResponse,
    InteractionUsageStats,
    PaperEstimateResponse,
    PaperReviseRequest,
    PaperReviseResponse,
    PaperReviseUndoResponse,
)
from backend.services.diagnostics import (
    AppDiagnosticError,
    diag_missing_api_key,
    diagnose_llm_exception,
)
from backend.storage import db

router = APIRouter()


@router.get("/api/papers/tasks", response_model=list[ActiveAnalysisTaskItem])
async def list_active_analysis_tasks() -> list[ActiveAnalysisTaskItem]:
    return [task.to_item() for task in _active_analysis_tasks.values()]


@router.post("/api/papers/{paper_id}/estimate", response_model=PaperEstimateResponse)
async def estimate_paper_cost(
    paper_id: str,
    payload: EstimateRequest | None = Body(default=None),
) -> PaperEstimateResponse:
    from backend.pipeline.extractor import estimate_paper_analysis_cost

    body = payload or EstimateRequest()
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    return await asyncio.to_thread(
        estimate_paper_analysis_cost,
        paper_record=record,
        provider=body.provider,
        model=body.model,
        use_vision=body.use_vision,
    )


_SSE_HEADERS: dict[str, str] = {
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
}


async def _run_analysis_background(
    *,
    task_state: _ActiveAnalysisTask,
    paper_id: str,
    record: dict[str, Any],
    llm_config: Any,
    body: AnalyzeRequest,
) -> None:
    """Execute paper analysis independently of any single SSE HTTP connection."""
    from backend.pipeline.extractor import analyze_paper_stream
    from backend.services.llm_client import AnalysisCancelledError

    async def _task_cancel_check() -> bool:
        return task_state.cancel_event.is_set()

    await asyncio.to_thread(db.update_status, paper_id, "analyzing")
    try:
        async for chunk in analyze_paper_stream(
            paper_record=record,
            llm_config=llm_config,
            language=body.language,
            resume=body.resume,
            force=body.force,
            domain_preset=body.domain_preset,
            survey_mode=body.survey_mode,
            cancel_check=_task_cancel_check,
        ):
            if chunk.startswith("event: done") or chunk.startswith("event: error"):
                task_state.finish(chunk)
            else:
                task_state.publish(chunk)
    except (AnalysisCancelledError, asyncio.CancelledError):
        # Cancellation already restored clean status ('partial' or 'parsed') inside analyze_paper_stream
        task_state.finish(None)
    except Exception as exc:
        # Keep 'partial' checkpoint status if Stage 1 already succeeded
        latest = await asyncio.to_thread(db.get_paper, paper_id)
        if latest is None or not latest.get("has_partial"):
            await asyncio.to_thread(db.update_status, paper_id, "error")
        else:
            await asyncio.to_thread(db.update_status, paper_id, "partial")
        _status, diagnostic = diagnose_llm_exception(
            exc,
            provider=llm_config.provider,
            model=llm_config.model,
            api_key=llm_config.api_key,
        )
        task_state.finish(_format_sse("error", diagnostic.model_dump()))
    finally:
        if not task_state.finished:
            task_state.finish(None)
        if _active_analysis_tasks.get(paper_id) is task_state:
            _active_analysis_tasks.pop(paper_id, None)


def _stream_task_subscription(
    task_state: _ActiveAnalysisTask,
    request: Request,
    *,
    replay_snapshot: bool,
) -> StreamingResponse:
    snapshots, queue = task_state.subscribe(replay_snapshot=replay_snapshot)

    async def subscriber_stream() -> AsyncIterator[str]:
        try:
            for snap in snapshots:
                yield snap
            while True:
                try:
                    chunk = await asyncio.wait_for(queue.get(), timeout=1.0)
                except asyncio.TimeoutError:
                    # Client disconnect only unsubscribes this HTTP stream; background task stays alive.
                    if await request.is_disconnected():
                        return
                    continue
                if chunk is None:
                    return
                yield chunk
        finally:
            task_state.unsubscribe(queue)

    return StreamingResponse(
        subscriber_stream(),
        media_type="text/event-stream",
        headers=_SSE_HEADERS,
    )


@router.post("/api/papers/{paper_id}/analyze/cancel")
async def cancel_paper_analysis(paper_id: str) -> dict[str, Any]:
    task = _active_analysis_tasks.get(paper_id)
    if task is None:
        return {"paper_id": paper_id, "cancelled": False}
    task.request_cancel()
    return {"paper_id": paper_id, "cancelled": True}


@router.get("/api/papers/{paper_id}/analyze/stream")
async def subscribe_paper_analysis_stream(
    paper_id: str,
    request: Request,
) -> StreamingResponse:
    """Attach/reconnect to an already-running background analysis task without re-sending LLM credentials."""
    existing_task = _active_analysis_tasks.get(paper_id)
    if existing_task is not None and not existing_task.finished:
        return _stream_task_subscription(existing_task, request, replay_snapshot=True)

    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    if record.get("analysis") is not None:
        cached_analysis = record["analysis"]

        async def cached_stream() -> AsyncIterator[str]:
            yield _format_sse(
                "done",
                {
                    "cached": True,
                    "analysis": cached_analysis,
                },
            )

        return StreamingResponse(
            cached_stream(),
            media_type="text/event-stream",
            headers=_SSE_HEADERS,
        )
    raise HTTPException(status_code=404, detail="当前没有正在运行的解析任务。")


@router.post("/api/papers/{paper_id}/analyze")
async def analyze_paper(
    paper_id: str,
    request: Request,
    payload: AnalyzeRequest | None = Body(default=None),
) -> StreamingResponse:
    body = payload or AnalyzeRequest()
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    # Reconnect path: if this paper already has a running background task and caller didn't force restart,
    # attach to the live event stream with a progress snapshot instead of cancelling or duplicating LLM work.
    existing_task = _active_analysis_tasks.get(paper_id)
    if existing_task is not None and not existing_task.finished and not body.force:
        return _stream_task_subscription(existing_task, request, replay_snapshot=True)

    # Fast path: cached analysis returned directly via SSE `done` event
    # Bypass cache if user explicitly enabled survey_mode=True on an old non-survey cached analysis
    cached_paper_type = (
        record["analysis"].get("paper_meta", {}).get("paper_type")
        if isinstance(record.get("analysis"), dict) and isinstance(record["analysis"].get("paper_meta"), dict)
        else record.get("paper_type")
    )
    survey_cache_mismatch = bool(body.survey_mode and str(cached_paper_type or "").strip().lower() != "review_survey")
    if not body.force and record.get("analysis") is not None and not survey_cache_mismatch:
        cached_analysis = record["analysis"]

        async def cached_stream() -> AsyncIterator[str]:
            yield _format_sse(
                "done",
                {
                    "cached": True,
                    "analysis": cached_analysis,
                },
            )

        return StreamingResponse(
            cached_stream(),
            media_type="text/event-stream",
            headers=_SSE_HEADERS,
        )

    headers_dict = dict(request.headers)
    from backend.services.llm_client import LLMConfigurationError, resolve_llm_config

    try:
        llm_config = resolve_llm_config(headers_dict)
    except LLMConfigurationError as exc:
        diag = diag_missing_api_key(headers_dict.get("x-llm-provider", "大模型"), message=str(exc))

        async def error_stream() -> AsyncIterator[str]:
            yield _format_sse("error", diag.model_dump())

        return StreamingResponse(
            error_stream(),
            media_type="text/event-stream",
            headers=_SSE_HEADERS,
        )

    # Cancel any lingering task for THIS SAME paper_id when explicitly restarting (force=True)
    prev_task = _active_analysis_tasks.get(paper_id)
    if prev_task is not None:
        prev_task.request_cancel()

    task_state = _ActiveAnalysisTask(
        paper_id=paper_id,
        title=str(record.get("title") or record.get("filename") or paper_id),
        stage="preparing",
        message="正在准备解析...",
        progress=5,
        provider=llm_config.provider,
        model=llm_config.model,
    )
    _active_analysis_tasks[paper_id] = task_state

    # Subscribe before launching the runner task so the initiating client receives every event from the start
    response = _stream_task_subscription(task_state, request, replay_snapshot=False)
    task_state.runner_task = asyncio.create_task(
        _run_analysis_background(
            task_state=task_state,
            paper_id=paper_id,
            record=record,
            llm_config=llm_config,
            body=body,
        ),
        name=f"paper-analysis-{paper_id}",
    )
    return response


@router.post("/api/papers/{paper_id}/graph/edit", response_model=GraphEditResponse)
async def edit_paper_graph(
    paper_id: str,
    request: Request,
    payload: GraphEditRequest,
) -> GraphEditResponse:
    from backend.pipeline.extractor import edit_architecture_graph
    from backend.services.llm_client import LLMConfigurationError, resolve_llm_config

    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    if record.get("analysis") is None:
        raise AppDiagnosticError(
            status_code=400,
            diagnostic=ErrorDiagnostic(
                code="analysis_failed",
                title="尚未生成初始架构图",
                message="该论文尚未完成架构图解析，请先执行一次完整解析再进行局部微调。",
                causes=["论文仅完成 PDF 入库，尚未运行 AI 解析。"],
                solutions=["点击顶部「重新解析」按钮完成首次解析。"],
                retryable=False,
                action="retry",
            ),
        )

    headers = dict(request.headers)
    try:
        llm_config = resolve_llm_config(headers)
    except LLMConfigurationError as exc:
        raise AppDiagnosticError(
            status_code=400,
            diagnostic=diag_missing_api_key(headers.get("x-llm-provider", "大模型"), message=str(exc)),
        ) from exc

    try:
        revised_graph, usage_stats = await edit_architecture_graph(
            paper_record=record,
            instruction=payload.instruction,
            llm_config=llm_config,
        )
    except ValueError as exc:
        raise AppDiagnosticError(
            status_code=400,
            diagnostic=ErrorDiagnostic(
                code="llm_json_parse_failed",
                title="局部微调未能生成有效架构图",
                message=str(exc),
                causes=["模型返回的修订结果为空或格式不符合架构图约束。"],
                solutions=["尝试将修改指令描述得更具体一些后重试。"],
                retryable=True,
                action="retry",
            ),
        ) from exc
    except Exception as exc:
        status_code, diagnostic = diagnose_llm_exception(
            exc,
            provider=llm_config.provider,
            model=llm_config.model,
            api_key=llm_config.api_key,
        )
        raise AppDiagnosticError(status_code=status_code, diagnostic=diagnostic) from exc

    interaction_usage = await asyncio.to_thread(
        db.record_interaction_usage,
        paper_id,
        kind="graph_edit",
        usage=usage_stats.model_dump(),
    )
    return GraphEditResponse(
        architecture_graph=revised_graph,
        usage_stats=usage_stats,
        interaction_usage=InteractionUsageStats(**interaction_usage),
    )


@router.post("/api/papers/{paper_id}/revise", response_model=PaperReviseResponse)
async def revise_paper(
    paper_id: str,
    request: Request,
    payload: PaperReviseRequest,
) -> PaperReviseResponse:
    from backend.pipeline.extractor import revise_paper_analysis
    from backend.services.llm_client import LLMConfigurationError, resolve_llm_config

    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    if record.get("analysis") is None:
        raise AppDiagnosticError(
            status_code=400,
            diagnostic=ErrorDiagnostic(
                code="analysis_not_ready",
                title="尚未完成初始解析",
                message="该论文尚未生成结构化解析结果，请先执行一次完整解析再进行局部纠错或术语补漏。",
                causes=["论文仅完成 PDF 入库，尚未运行 AI 解析。"],
                solutions=["点击顶部「开始解析」或「重新解析」完成首次解析。"],
                retryable=False,
                action="retry",
            ),
        )

    # Validate required instruction upfront before touching LLM config
    instr_stripped = (payload.instruction or "").strip()
    has_terms_to_add = any(str(t or "").strip() for t in (payload.terms_to_add or []))
    if payload.target != "terms" and not instr_stripped:
        raise HTTPException(status_code=400, detail="请填写具体的纠错或修改说明。")
    if payload.target == "terms" and payload.mode != "supplement" and not instr_stripped and not has_terms_to_add:
        raise HTTPException(status_code=400, detail="请填写术语修改说明，或切换为「AI 补漏术语」模式。")

    merged_headers = _merge_llm_headers(
        dict(request.headers),
        provider=payload.provider,
        api_key=payload.api_key,
        base_url=payload.base_url,
        model=payload.model,
        reasoning_effort=payload.reasoning_effort,
        use_vision=payload.use_vision,
    )
    try:
        llm_config = resolve_llm_config(merged_headers)
    except LLMConfigurationError as exc:
        raise AppDiagnosticError(
            status_code=400,
            diagnostic=diag_missing_api_key(merged_headers.get("x-llm-provider", "大模型"), message=str(exc)),
        ) from exc

    try:
        revised = await revise_paper_analysis(
            paper_record=record,
            target=payload.target,
            instruction=payload.instruction,
            mode=payload.mode,
            terms_to_add=payload.terms_to_add,
            language=payload.language,
            context_mode=payload.context_mode,
            llm_config=llm_config,
        )
    except ValueError as exc:
        raise AppDiagnosticError(
            status_code=400,
            diagnostic=ErrorDiagnostic(
                code="llm_json_parse_failed",
                title="局部纠错未能生成有效结果",
                message=str(exc),
                causes=["模型返回的修订内容为空或格式不符合结构化约束。"],
                solutions=["尝试将纠错反馈描述得更具体一些后重试。"],
                retryable=True,
                action="retry",
            ),
        ) from exc
    except Exception as exc:
        status_code, diagnostic = diagnose_llm_exception(
            exc,
            provider=llm_config.provider,
            model=llm_config.model,
            api_key=llm_config.api_key,
        )
        raise AppDiagnosticError(status_code=status_code, diagnostic=diagnostic) from exc

    interaction_usage = await asyncio.to_thread(
        db.record_interaction_usage,
        paper_id,
        kind="revision",
        usage=revised["usage_stats"].model_dump(),
    )
    return PaperReviseResponse(
        **revised,
        interaction_usage=InteractionUsageStats(**interaction_usage),
    )


@router.post("/api/papers/{paper_id}/revise/undo", response_model=PaperReviseUndoResponse)
async def undo_paper_revision(paper_id: str) -> PaperReviseUndoResponse:
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    restored = await asyncio.to_thread(db.pop_revision_snapshot, paper_id)
    if restored is None:
        raise HTTPException(status_code=400, detail="当前没有可撤销的修正记录。")

    snapshot = restored["snapshot"]
    paper = restored["paper"]
    restored_target = str(snapshot.get("target") or "auto")
    prev_summary = str(snapshot.get("change_summary") or "").strip()
    restored_summary = f"已撤销上一次修正（{prev_summary}）" if prev_summary else "已撤销上一次局部修正。"

    return PaperReviseUndoResponse(
        paper_id=paper_id,
        restored_target=restored_target,
        restored_summary=restored_summary,
        analysis=paper["analysis"],
        tags=list(paper.get("tags") or []),
        can_undo=bool(paper.get("can_undo", False)),
        revision_history_count=int(paper.get("revision_history_count") or 0),
    )
