from __future__ import annotations

import asyncio
from typing import Any, AsyncIterator

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.responses import StreamingResponse

from backend.routers.deps import (
    _ensure_fresh_demo_or_get,
    _format_sse,
    _merge_llm_headers,
)
from backend.schemas import (
    ChatSessionCreateRequest,
    ChatSessionItem,
    ExplainSelectionRequest,
    ExplainSelectionResponse,
    InteractionUsageStats,
    PaperChatRequest,
    PaperChatResponse,
    SuggestedQuestionsRequest,
    SuggestedQuestionsResponse,
)
from backend.services.diagnostics import (
    AppDiagnosticError,
    diag_missing_api_key,
    diagnose_llm_exception,
)
from backend.storage import db

router = APIRouter()


@router.post("/api/papers/{paper_id}/explain-selection", response_model=ExplainSelectionResponse)
async def explain_selection(
    paper_id: str,
    request: Request,
    payload: ExplainSelectionRequest,
) -> ExplainSelectionResponse:
    from backend.pipeline.extractor import explain_paper_selection
    from backend.services.llm_client import LLMConfigurationError, resolve_llm_config

    if not (payload.selected_text or "").strip():
        raise HTTPException(status_code=400, detail="划选文本不能为空。")

    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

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
        result = await explain_paper_selection(
            paper_record=record,
            selected_text=payload.selected_text,
            page=payload.page,
            mode=payload.mode,
            llm_config=llm_config,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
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
        kind="explain",
        usage=result.get("usage"),
    )
    return ExplainSelectionResponse(
        **result,
        interaction_usage=InteractionUsageStats(**interaction_usage),
    )


@router.get("/api/papers/{paper_id}/chats", response_model=list[ChatSessionItem])
async def list_paper_chats(paper_id: str) -> list[ChatSessionItem]:
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    sessions = await asyncio.to_thread(db.list_chat_sessions, paper_id)
    return [ChatSessionItem(**s) for s in sessions]


@router.post("/api/papers/{paper_id}/chats", response_model=ChatSessionItem)
async def create_paper_chat_session(
    paper_id: str,
    payload: ChatSessionCreateRequest | None = Body(default=None),
) -> ChatSessionItem:
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    session = await asyncio.to_thread(
        db.create_chat_session,
        paper_id,
        title=payload.title if payload else None,
    )
    return ChatSessionItem(**session)


@router.delete("/api/papers/{paper_id}/chats/{session_id}")
async def delete_paper_chat_session(paper_id: str, session_id: str) -> dict[str, Any]:
    deleted = await asyncio.to_thread(db.delete_chat_session, paper_id, session_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="对话记录不存在。")
    return {"deleted": True, "id": session_id}


@router.post("/api/papers/{paper_id}/chat", response_model=PaperChatResponse)
async def paper_chat(
    paper_id: str,
    request: Request,
    payload: PaperChatRequest,
) -> PaperChatResponse:
    from backend.pipeline.extractor import chat_with_paper
    from backend.services.llm_client import LLMConfigurationError, resolve_llm_config

    question_text = (payload.question or "").strip()
    user_images_dicts = [img.model_dump() for img in (payload.images or [])]
    if not question_text and not user_images_dicts:
        raise HTTPException(status_code=400, detail="提问内容不能为空。")
    if not question_text and user_images_dicts:
        question_text = "请结合论文上下文详细解读这张图片。"

    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    merged_headers = _merge_llm_headers(
        dict(request.headers),
        provider=payload.provider,
        api_key=payload.api_key,
        base_url=payload.base_url,
        model=payload.model,
        reasoning_effort=payload.reasoning_effort,
        use_vision=True if user_images_dicts else payload.use_vision,
    )
    try:
        llm_config = resolve_llm_config(merged_headers)
    except LLMConfigurationError as exc:
        raise AppDiagnosticError(
            status_code=400,
            diagnostic=diag_missing_api_key(merged_headers.get("x-llm-provider", "大模型"), message=str(exc)),
        ) from exc

    # If client passed session_id without history, load persisted session history automatically
    history_dicts = [item.model_dump() for item in payload.history]
    if not history_dicts and payload.session_id and not payload.ignore_session_history:
        existing_session = await asyncio.to_thread(db.get_chat_session, paper_id, payload.session_id)
        if existing_session:
            history_dicts = [
                {"role": m["role"], "content": m["content"]}
                for m in existing_session.get("messages", [])[-10:]
                if isinstance(m, dict) and m.get("role") in ("user", "assistant") and m.get("content")
            ]

    try:
        result = await chat_with_paper(
            paper_record=record,
            question=question_text,
            history=history_dicts,
            llm_config=llm_config,
            user_images=user_images_dicts,
            context_mode=payload.context_mode,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        status_code, diagnostic = diagnose_llm_exception(
            exc,
            provider=llm_config.provider,
            model=llm_config.model,
            api_key=llm_config.api_key,
        )
        raise AppDiagnosticError(status_code=status_code, diagnostic=diagnostic) from exc

    session = await asyncio.to_thread(
        db.append_chat_turn,
        paper_id,
        session_id=payload.session_id,
        question=question_text,
        answer=result["answer"],
        images=user_images_dicts,
        anchors=result.get("anchors") or [],
        suggested_followups=result.get("suggested_followups") or [],
        context_coverage=result.get("context_coverage"),
        usage=result.get("usage"),
    )
    interaction_usage = await asyncio.to_thread(
        db.record_interaction_usage,
        paper_id,
        kind="chat",
        usage=result.get("usage"),
    )

    return PaperChatResponse(
        session_id=session["id"],
        session_title=session["title"],
        **result,
        interaction_usage=InteractionUsageStats(**interaction_usage),
    )


@router.post("/api/papers/{paper_id}/chat/stream")
async def paper_chat_stream(
    paper_id: str,
    request: Request,
    payload: PaperChatRequest,
) -> StreamingResponse:
    question_text = (payload.question or "").strip()
    user_images_dicts = [img.model_dump() for img in (payload.images or [])]
    if not question_text and not user_images_dicts:
        raise HTTPException(status_code=400, detail="提问内容不能为空。")
    if not question_text and user_images_dicts:
        question_text = "请结合论文上下文详细解读这张图片。"

    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    merged_headers = _merge_llm_headers(
        dict(request.headers),
        provider=payload.provider,
        api_key=payload.api_key,
        base_url=payload.base_url,
        model=payload.model,
        reasoning_effort=payload.reasoning_effort,
        use_vision=True if user_images_dicts else payload.use_vision,
    )

    history_dicts = [item.model_dump() for item in payload.history]
    if not history_dicts and payload.session_id and not payload.ignore_session_history:
        existing_session = await asyncio.to_thread(db.get_chat_session, paper_id, payload.session_id)
        if existing_session:
            history_dicts = [
                {"role": m["role"], "content": m["content"]}
                for m in existing_session.get("messages", [])[-10:]
                if isinstance(m, dict) and m.get("role") in ("user", "assistant") and m.get("content")
            ]

    async def live_stream() -> AsyncIterator[str]:
        from backend.pipeline.extractor import chat_with_paper_stream
        from backend.services.llm_client import AnalysisCancelledError, LLMConfigurationError, resolve_llm_config

        try:
            llm_config = resolve_llm_config(merged_headers)
        except LLMConfigurationError as exc:
            diag = diag_missing_api_key(merged_headers.get("x-llm-provider", "大模型"), message=str(exc))
            yield _format_sse("error", diag.model_dump())
            return

        async def _cancel_check() -> bool:
            return await request.is_disconnected()

        try:
            async for item in chat_with_paper_stream(
                paper_record=record,
                question=question_text,
                history=history_dicts,
                llm_config=llm_config,
                user_images=user_images_dicts,
                context_mode=payload.context_mode,
                cancel_check=_cancel_check,
            ):
                event_name = item.get("event")
                event_data = item.get("data") or {}
                if event_name == "reasoning":
                    yield _format_sse("reasoning", event_data)
                elif event_name == "delta":
                    yield _format_sse("delta", event_data)
                elif event_name == "final":
                    if await request.is_disconnected():
                        return
                    session = await asyncio.to_thread(
                        db.append_chat_turn,
                        paper_id,
                        session_id=payload.session_id,
                        question=question_text,
                        answer=event_data["answer"],
                        images=user_images_dicts,
                        anchors=event_data.get("anchors") or [],
                        suggested_followups=event_data.get("suggested_followups") or [],
                        context_coverage=event_data.get("context_coverage"),
                        usage=event_data.get("usage"),
                    )
                    interaction_usage = await asyncio.to_thread(
                        db.record_interaction_usage,
                        paper_id,
                        kind="chat",
                        usage=event_data.get("usage"),
                    )
                    done_resp = PaperChatResponse(
                        session_id=session["id"],
                        session_title=session["title"],
                        **event_data,
                        interaction_usage=InteractionUsageStats(**interaction_usage),
                    )
                    yield _format_sse("done", done_resp.model_dump())
        except (AnalysisCancelledError, asyncio.CancelledError):
            # Client disconnected / cancelled mid-stream; do not persist partial turn so SQLite session stays intact
            return
        except Exception as exc:
            _status, diagnostic = diagnose_llm_exception(
                exc,
                provider=llm_config.provider,
                model=llm_config.model,
                api_key=llm_config.api_key,
            )
            yield _format_sse("error", diagnostic.model_dump())

    return StreamingResponse(
        live_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/api/papers/{paper_id}/suggested-questions", response_model=SuggestedQuestionsResponse)
async def get_or_generate_suggested_questions(
    paper_id: str,
    request: Request,
    payload: SuggestedQuestionsRequest | None = Body(default=None),
) -> SuggestedQuestionsResponse:
    body = payload or SuggestedQuestionsRequest()
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    # Fast cached path: return persisted per-paper questions without requiring API key
    analysis = record.get("analysis") if isinstance(record.get("analysis"), dict) else None
    cached_qs = (
        [str(q).strip() for q in (analysis.get("suggested_questions") or []) if str(q).strip()]
        if isinstance(analysis, dict)
        else []
    )
    if (not body.force) and len(cached_qs) >= 2:
        return SuggestedQuestionsResponse(
            paper_id=paper_id,
            suggested_questions=cached_qs[:4],
            cached=True,
            usage=None,
            interaction_usage=InteractionUsageStats(**(record.get("interaction_usage") or {})),
        )

    from backend.pipeline.extractor import generate_suggested_questions
    from backend.services.llm_client import LLMConfigurationError, resolve_llm_config

    merged_headers = _merge_llm_headers(
        dict(request.headers),
        provider=body.provider,
        api_key=body.api_key,
        base_url=body.base_url,
        model=body.model,
        reasoning_effort=body.reasoning_effort,
        use_vision=body.use_vision,
    )
    try:
        llm_config = resolve_llm_config(merged_headers)
    except LLMConfigurationError as exc:
        raise AppDiagnosticError(
            status_code=400,
            diagnostic=diag_missing_api_key(merged_headers.get("x-llm-provider", "大模型"), message=str(exc)),
        ) from exc

    try:
        result = await generate_suggested_questions(
            paper_record=record,
            llm_config=llm_config,
            force=body.force,
            context_mode=body.context_mode,
        )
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
        kind="chat",
        usage=result.get("usage"),
    )
    return SuggestedQuestionsResponse(
        paper_id=paper_id,
        suggested_questions=result.get("suggested_questions") or [],
        cached=bool(result.get("cached", False)),
        usage=result.get("usage"),
        interaction_usage=InteractionUsageStats(**interaction_usage),
    )
