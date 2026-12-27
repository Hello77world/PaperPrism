from __future__ import annotations

import asyncio
import hashlib
import mimetypes
import shutil
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator

from fastapi import Body, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

import backend.config as backend_config
from backend.config import (
    PROJECT_ROOT,
    ensure_data_dirs,
    get_figures_dir,
    get_pdfs_dir,
    has_env_deepseek,
    has_env_gemini,
)
from backend.parsers.pymupdf_parser import PDFCorruptedError, PDFEncryptedError, PyMuPDFParser
from backend.pipeline.domain_profiles import get_domain_profile, is_survey_paper_type
from backend.pipeline.extractor import (
    analyze_paper_stream,
    chat_with_paper,
    edit_architecture_graph,
    estimate_paper_analysis_cost,
    explain_paper_selection,
    format_sse,
    revise_paper_analysis,
)
from backend.schemas import (
    AccountBalanceResponse,
    AnalyzeRequest,
    ArxivRequest,
    ChatSessionCreateRequest,
    ChatSessionItem,
    DemoLoadRequest,
    DemoPaperOption,
    ErrorDiagnostic,
    EstimateRequest,
    ExplainSelectionRequest,
    ExplainSelectionResponse,
    GraphEditRequest,
    GraphEditResponse,
    HealthResponse,
    ImportUrlRequest,
    InteractionUsageStats,
    ModelsListResponse,
    PaperChatRequest,
    PaperChatResponse,
    PaperDetailResponse,
    PaperEstimateResponse,
    PaperListItem,
    PaperMetaUpdateRequest,
    PaperModeUpdateRequest,
    PaperModeUpdateResponse,
    PaperReviseRequest,
    PaperReviseResponse,
    PaperReviseUndoResponse,
    PaperUploadResponse,
    PartialAnalysis,
)
from backend.services.arxiv_service import (
    ArxivDownloadCancelledError,
    ArxivInvalidIdError,
    download_arxiv_pdf,
)
from backend.services.demo_paper import (
    create_or_get_demo_paper,
    ensure_fresh_demo_if_exists,
    list_available_demos,
)
from backend.services.diagnostics import (
    AppDiagnosticError,
    diag_arxiv_download_failed,
    diag_arxiv_invalid_id,
    diag_import_download_failed,
    diag_missing_api_key,
    diag_pdf_corrupted,
    diag_pdf_encrypted,
    diag_pdf_invalid_type,
    diagnose_llm_exception,
)
from backend.services.llm_client import (
    AnalysisCancelledError,
    LLMConfigurationError,
    fetch_account_balance,
    fetch_available_models,
    resolve_llm_config,
)
from backend.services.paper_importer import ImportCancelledError, import_paper_from_url_or_id
from backend.storage import db


parser = PyMuPDFParser()

# Ensure Windows MIME registry never serves ES modules (.mjs), PDF.js assets, or fonts with wrong Content-Type
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("font/woff", ".woff")
mimetypes.add_type("font/ttf", ".ttf")
mimetypes.add_type("font/otf", ".otf")
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("application/octet-stream", ".bcmap")
mimetypes.add_type("application/octet-stream", ".pfb")

_STATIC_ASSET_PREFIXES: tuple[str, ...] = ("assets/", "pdfjs/")
_STATIC_ASSET_EXTENSIONS: frozenset[str] = frozenset(
    {
        ".js",
        ".mjs",
        ".css",
        ".map",
        ".wasm",
        ".bcmap",
        ".pfb",
        ".ttf",
        ".otf",
        ".woff",
        ".woff2",
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".webp",
        ".svg",
        ".ico",
        ".json",
        ".pdf",
    }
)

FRONTEND_DIST_DIR = PROJECT_ROOT / "frontend" / "dist"


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    ensure_data_dirs()
    db.init_db()
    yield


app = FastAPI(
    title="PaperLens - Multi-Disciplinary Academic Paper Workbench API",
    version="1.3.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$",
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(AppDiagnosticError)
async def diagnostic_exception_handler(_request: Request, exc: AppDiagnosticError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "detail": exc.diagnostic.message,
            "error": exc.diagnostic.model_dump(),
        },
    )


async def _ingest_pdf_bytes(
    *,
    pdf_bytes: bytes,
    filename: str,
    arxiv_id: str | None = None,
    source_type: str | None = None,
    source_id: str | None = None,
    source_url: str | None = None,
) -> dict[str, Any]:
    if not pdf_bytes or not pdf_bytes.lstrip().startswith(b"%PDF"):
        raise diag_pdf_invalid_type(filename)

    ensure_data_dirs()
    sha256 = hashlib.sha256(pdf_bytes).hexdigest()
    existing = db.get_paper_by_sha256(sha256)
    if existing is not None and db.resolve_pdf_path(existing.get("pdf_path"), existing["id"]).exists():
        return existing

    paper_id = sha256[:16]
    pdf_path = get_pdfs_dir() / f"{paper_id}.pdf"
    pdf_path.write_bytes(pdf_bytes)

    def _safe_unlink(path: Path) -> None:
        try:
            if path.exists():
                path.unlink(missing_ok=True)
        except OSError:
            pass

    fig_dir = get_figures_dir() / paper_id
    try:
        parsed = await asyncio.to_thread(parser.parse, pdf_path, paper_id=paper_id, figures_dir=fig_dir)
    except PDFEncryptedError as exc:
        _safe_unlink(pdf_path)
        raise diag_pdf_encrypted(filename) from exc
    except PDFCorruptedError as exc:
        _safe_unlink(pdf_path)
        raise diag_pdf_corrupted(filename, str(exc)) from exc
    except Exception as exc:
        _safe_unlink(pdf_path)
        raise diag_pdf_corrupted(filename, str(exc)) from exc

    blocks_map = {b.block_id: b.model_dump() for b in parsed.blocks}
    figures_list = [f.model_dump() for f in parsed.figures]

    if arxiv_id and not source_type:
        source_type = "arxiv"
        source_id = source_id or arxiv_id
        source_url = source_url or f"https://arxiv.org/abs/{arxiv_id}"

    return db.upsert_paper(
        paper_id=paper_id,
        sha256=sha256,
        title=parsed.title,
        filename=filename,
        arxiv_id=arxiv_id,
        source_type=source_type,
        source_id=source_id,
        source_url=source_url,
        page_count=parsed.page_count,
        status="parsed",
        is_scanned=parsed.is_scanned,
        pdf_path=db.to_relative_pdf_path(paper_id),
        blocks=blocks_map,
        figures=figures_list,
        method_pages=parsed.method_pages,
        analysis=None,
    )


def _record_to_upload_response(record: dict[str, Any]) -> PaperUploadResponse:
    return PaperUploadResponse(
        id=record["id"],
        title=record["title"],
        filename=record["filename"],
        arxiv_id=record.get("arxiv_id"),
        source_type=record.get("source_type"),
        source_id=record.get("source_id"),
        source_url=record.get("source_url"),
        page_count=record["page_count"],
        status=record["status"],
        cached_analysis=record.get("analysis") is not None,
        tags=list(record.get("tags") or []),
        is_favorite=bool(record.get("is_favorite", False)),
        is_scanned=bool(record.get("is_scanned", False)),
        estimated_tokens=int(record.get("estimated_tokens") or 0),
    )


def _record_to_list_item(record: dict[str, Any]) -> PaperListItem:
    return PaperListItem(
        id=record["id"],
        title=record["title"],
        filename=record["filename"],
        arxiv_id=record.get("arxiv_id"),
        domain=record.get("domain"),
        domain_preset=record.get("domain_preset"),
        paper_type=record.get("paper_type"),
        source_type=record.get("source_type"),
        source_id=record.get("source_id"),
        source_url=record.get("source_url"),
        page_count=record["page_count"],
        status=record["status"],
        tags=list(record.get("tags") or []),
        is_favorite=bool(record.get("is_favorite", False)),
        is_scanned=bool(record.get("is_scanned", False)),
        estimated_tokens=int(record.get("estimated_tokens") or 0),
        has_partial=bool(record.get("has_partial", False)),
        last_provider=record.get("last_provider"),
        last_model=record.get("last_model"),
        created_at=record["created_at"],
        updated_at=record["updated_at"],
    )


def _merge_llm_headers(
    request_headers: dict[str, str],
    *,
    provider: str | None = None,
    api_key: str | None = None,
    base_url: str | None = None,
    model: str | None = None,
    reasoning_effort: str | None = None,
) -> dict[str, str]:
    """Prefer X-LLM-* request headers, falling back to optional request-body overrides."""
    merged = dict(request_headers)
    existing_lower = {k.lower(): str(v or "").strip() for k, v in merged.items()}
    fallbacks = (
        ("x-llm-provider", provider),
        ("x-llm-api-key", api_key),
        ("x-llm-base-url", base_url),
        ("x-llm-model", model),
        ("x-llm-reasoning-effort", reasoning_effort),
    )
    for h_key, val in fallbacks:
        if val is not None and str(val).strip() and not existing_lower.get(h_key):
            merged[h_key] = str(val).strip()
    return merged


def _extract_partial_analysis(record: dict[str, Any]) -> PartialAnalysis | None:
    raw = record.get("partial")
    if not isinstance(raw, dict) or not isinstance(raw.get("paper_meta"), dict):
        return None
    try:
        return PartialAnalysis(
            paper_meta=raw["paper_meta"],
            glossary_and_symbols=raw.get("glossary_and_symbols") or [],
            provider=raw.get("provider") or record.get("last_provider"),
            model=raw.get("model") or record.get("last_model"),
            domain_preset=raw.get("domain_preset") or record.get("domain_preset"),
        )
    except Exception:
        return None


@app.get("/api/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    return HealthResponse(
        status="ok",
        has_env_deepseek=has_env_deepseek(),
        has_env_gemini=has_env_gemini(),
    )


@app.post("/api/models", response_model=ModelsListResponse)
async def list_available_models(request: Request) -> ModelsListResponse:
    headers = dict(request.headers)
    try:
        return await fetch_available_models(headers)
    except Exception as exc:
        status_code, diagnostic = diagnose_llm_exception(
            exc,
            provider=headers.get("x-llm-provider", ""),
            model=headers.get("x-llm-model", ""),
            api_key=headers.get("x-llm-api-key", ""),
        )
        raise AppDiagnosticError(status_code=status_code, diagnostic=diagnostic) from exc


@app.post("/api/account/balance", response_model=AccountBalanceResponse)
async def get_account_balance(request: Request) -> AccountBalanceResponse:
    headers = dict(request.headers)
    try:
        return await fetch_account_balance(headers)
    except Exception as exc:
        status_code, diagnostic = diagnose_llm_exception(
            exc,
            provider=headers.get("x-llm-provider", ""),
            model=headers.get("x-llm-model", ""),
            api_key=headers.get("x-llm-api-key", ""),
        )
        raise AppDiagnosticError(status_code=status_code, diagnostic=diagnostic) from exc


@app.get("/api/papers", response_model=list[PaperListItem])
async def list_papers(
    favorite: bool | None = None,
    tag: str | None = None,
) -> list[PaperListItem]:
    rows = db.list_papers(favorite=favorite, tag=tag)
    return [PaperListItem(**row) for row in rows]


@app.post("/api/papers/upload", response_model=PaperUploadResponse)
async def upload_paper(file: UploadFile = File(...)) -> PaperUploadResponse:
    filename = file.filename or "uploaded_paper.pdf"
    pdf_bytes = await file.read()
    record = await _ingest_pdf_bytes(pdf_bytes=pdf_bytes, filename=filename)
    return _record_to_upload_response(record)


@app.post("/api/papers/arxiv", response_model=PaperUploadResponse)
async def import_arxiv(payload: ArxivRequest, request: Request) -> PaperUploadResponse:
    import inspect

    sig = inspect.signature(download_arxiv_pdf)
    try:
        if "cancel_check" in sig.parameters:
            arxiv_id, pdf_bytes, filename = await download_arxiv_pdf(
                payload.url_or_id,
                cancel_check=request.is_disconnected,
            )
        else:
            arxiv_id, pdf_bytes, filename = await download_arxiv_pdf(payload.url_or_id)
    except ArxivDownloadCancelledError as exc:
        raise HTTPException(status_code=499, detail=str(exc)) from exc
    except ArxivInvalidIdError as exc:
        raise diag_arxiv_invalid_id(payload.url_or_id) from exc
    except Exception as exc:
        raise diag_arxiv_download_failed(exc, payload.url_or_id) from exc

    if await request.is_disconnected():
        raise HTTPException(status_code=499, detail="已取消 arXiv 论文抓取。")

    record = await _ingest_pdf_bytes(
        pdf_bytes=pdf_bytes,
        filename=filename,
        arxiv_id=arxiv_id,
        source_type="arxiv",
        source_id=arxiv_id,
        source_url=f"https://arxiv.org/abs/{arxiv_id}",
    )
    return _record_to_upload_response(record)


@app.post("/api/papers/import-url", response_model=PaperUploadResponse)
async def import_paper_url(payload: ImportUrlRequest, request: Request) -> PaperUploadResponse:
    try:
        imported = await import_paper_from_url_or_id(
            payload.url_or_id,
            cancel_check=request.is_disconnected,
        )
    except ImportCancelledError as exc:
        raise HTTPException(status_code=499, detail=str(exc)) from exc
    except AppDiagnosticError:
        raise
    except Exception as exc:
        raise diag_import_download_failed(exc, "在线论文链接", payload.url_or_id) from exc

    if await request.is_disconnected():
        raise HTTPException(status_code=499, detail="已取消在线论文导入。")

    record = await _ingest_pdf_bytes(
        pdf_bytes=imported.pdf_bytes,
        filename=imported.filename,
        arxiv_id=imported.arxiv_id,
        source_type=imported.source_type,
        source_id=imported.source_id,
        source_url=imported.source_url,
    )
    return _record_to_upload_response(record)


@app.get("/api/papers/demos", response_model=list[DemoPaperOption])
async def get_demo_options() -> list[DemoPaperOption]:
    return list_available_demos()


@app.post("/api/papers/demo", response_model=PaperUploadResponse)
async def load_demo_paper(
    payload: DemoLoadRequest | None = Body(default=None),
) -> PaperUploadResponse:
    demo_id = payload.demo_id if payload is not None else None
    try:
        record = await asyncio.to_thread(create_or_get_demo_paper, parser, demo_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return _record_to_upload_response(record)


@app.get("/api/papers/{paper_id}", response_model=PaperDetailResponse)
async def get_paper_detail(paper_id: str) -> PaperDetailResponse:
    record = await asyncio.to_thread(ensure_fresh_demo_if_exists, paper_id, parser)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    list_item = _record_to_list_item(record)
    return PaperDetailResponse(
        paper=list_item,
        blocks=record["blocks"],
        figures=record["figures"],
        analysis=record.get("analysis"),
        partial_analysis=_extract_partial_analysis(record),
        interaction_usage=InteractionUsageStats(**(record.get("interaction_usage") or {})),
        can_undo=bool(record.get("can_undo", False)),
        revision_history_count=int(record.get("revision_history_count") or 0),
        tags=list_item.tags,
        is_favorite=list_item.is_favorite,
        is_scanned=list_item.is_scanned,
        estimated_tokens=list_item.estimated_tokens,
    )


@app.patch("/api/papers/{paper_id}/meta", response_model=PaperListItem)
async def update_paper_meta(
    paper_id: str,
    payload: PaperMetaUpdateRequest,
) -> PaperListItem:
    updated = db.update_paper_user_meta(
        paper_id,
        tags=payload.tags,
        is_favorite=payload.is_favorite,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    return _record_to_list_item(updated)


@app.patch("/api/papers/{paper_id}/mode", response_model=PaperModeUpdateResponse)
async def update_paper_mode(
    paper_id: str,
    payload: PaperModeUpdateRequest,
) -> PaperModeUpdateResponse:
    record = await asyncio.to_thread(ensure_fresh_demo_if_exists, paper_id, parser)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    domain = (
        (record.get("analysis") or {}).get("paper_meta", {}).get("domain")
        if isinstance(record.get("analysis"), dict)
        else record.get("domain")
    )
    fallback_paper_type = get_domain_profile(domain, fallback="ai_cs").default_paper_type
    updated = db.update_paper_survey_mode(
        paper_id,
        survey_mode=payload.survey_mode,
        fallback_paper_type=fallback_paper_type,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    effective_paper_type = str(
        (
            updated["analysis"]["paper_meta"]["paper_type"]
            if isinstance(updated.get("analysis"), dict)
            and isinstance(updated["analysis"].get("paper_meta"), dict)
            else updated.get("paper_type")
        )
        or fallback_paper_type
    )
    return PaperModeUpdateResponse(
        paper_id=paper_id,
        paper_type=effective_paper_type,
        survey_mode=is_survey_paper_type(effective_paper_type),
        analysis=updated.get("analysis"),
    )


@app.post("/api/papers/{paper_id}/estimate", response_model=PaperEstimateResponse)
async def estimate_paper_cost(
    paper_id: str,
    payload: EstimateRequest | None = Body(default=None),
) -> PaperEstimateResponse:
    body = payload or EstimateRequest()
    record = await asyncio.to_thread(ensure_fresh_demo_if_exists, paper_id, parser)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    return estimate_paper_analysis_cost(
        paper_record=record,
        provider=body.provider,
        model=body.model,
        use_vision=body.use_vision,
    )


@app.post("/api/papers/{paper_id}/explain-selection", response_model=ExplainSelectionResponse)
async def explain_selection(
    paper_id: str,
    request: Request,
    payload: ExplainSelectionRequest,
) -> ExplainSelectionResponse:
    if not (payload.selected_text or "").strip():
        raise HTTPException(status_code=400, detail="划选文本不能为空。")

    record = await asyncio.to_thread(ensure_fresh_demo_if_exists, paper_id, parser)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    merged_headers = _merge_llm_headers(
        dict(request.headers),
        provider=payload.provider,
        api_key=payload.api_key,
        base_url=payload.base_url,
        model=payload.model,
        reasoning_effort=payload.reasoning_effort,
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

    interaction_usage = db.record_interaction_usage(
        paper_id,
        kind="explain",
        usage=result.get("usage"),
    )
    return ExplainSelectionResponse(
        **result,
        interaction_usage=InteractionUsageStats(**interaction_usage),
    )


@app.get("/api/papers/{paper_id}/chats", response_model=list[ChatSessionItem])
async def list_paper_chats(paper_id: str) -> list[ChatSessionItem]:
    record = await asyncio.to_thread(ensure_fresh_demo_if_exists, paper_id, parser)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    sessions = db.list_chat_sessions(paper_id)
    return [ChatSessionItem(**s) for s in sessions]


@app.post("/api/papers/{paper_id}/chats", response_model=ChatSessionItem)
async def create_paper_chat_session(
    paper_id: str,
    payload: ChatSessionCreateRequest | None = Body(default=None),
) -> ChatSessionItem:
    record = await asyncio.to_thread(ensure_fresh_demo_if_exists, paper_id, parser)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    session = db.create_chat_session(
        paper_id,
        title=payload.title if payload else None,
    )
    return ChatSessionItem(**session)


@app.delete("/api/papers/{paper_id}/chats/{session_id}")
async def delete_paper_chat_session(paper_id: str, session_id: str) -> dict[str, Any]:
    deleted = db.delete_chat_session(paper_id, session_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="对话记录不存在。")
    return {"deleted": True, "id": session_id}


@app.post("/api/papers/{paper_id}/chat", response_model=PaperChatResponse)
async def paper_chat(
    paper_id: str,
    request: Request,
    payload: PaperChatRequest,
) -> PaperChatResponse:
    if not (payload.question or "").strip():
        raise HTTPException(status_code=400, detail="提问内容不能为空。")

    record = await asyncio.to_thread(ensure_fresh_demo_if_exists, paper_id, parser)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    merged_headers = _merge_llm_headers(
        dict(request.headers),
        provider=payload.provider,
        api_key=payload.api_key,
        base_url=payload.base_url,
        model=payload.model,
        reasoning_effort=payload.reasoning_effort,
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
    if not history_dicts and payload.session_id:
        existing_session = db.get_chat_session(paper_id, payload.session_id)
        if existing_session:
            history_dicts = [
                {"role": m["role"], "content": m["content"]}
                for m in existing_session.get("messages", [])[-10:]
                if isinstance(m, dict) and m.get("role") in ("user", "assistant") and m.get("content")
            ]

    try:
        result = await chat_with_paper(
            paper_record=record,
            question=payload.question,
            history=history_dicts,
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

    session = db.append_chat_turn(
        paper_id,
        session_id=payload.session_id,
        question=payload.question.strip(),
        answer=result["answer"],
        anchors=result.get("anchors") or [],
        suggested_followups=result.get("suggested_followups") or [],
        usage=result.get("usage"),
    )
    interaction_usage = db.record_interaction_usage(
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


@app.get("/api/papers/{paper_id}/pdf")
async def get_paper_pdf(paper_id: str) -> FileResponse:
    record = await asyncio.to_thread(ensure_fresh_demo_if_exists, paper_id, parser)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    pdf_path = db.resolve_pdf_path(record.get("pdf_path"), paper_id)
    if not pdf_path.exists():
        raise HTTPException(status_code=404, detail="PDF 源文件已丢失。")
    return FileResponse(
        path=str(pdf_path),
        media_type="application/pdf",
        filename=record["filename"],
    )


@app.get("/api/papers/{paper_id}/figures/{figure_id}")
async def get_paper_figure(paper_id: str, figure_id: str) -> FileResponse:
    record = db.get_paper(paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    safe_fig_id = Path(figure_id).name
    if safe_fig_id != figure_id or not safe_fig_id:
        raise HTTPException(status_code=400, detail="非法的图像 ID。")
    fig_path = get_figures_dir() / paper_id / f"{safe_fig_id}.png"
    if not fig_path.exists():
        raise HTTPException(status_code=404, detail="图像文件不存在。")
    return FileResponse(path=str(fig_path), media_type="image/png")


@app.post("/api/papers/{paper_id}/analyze")
async def analyze_paper(
    paper_id: str,
    request: Request,
    payload: AnalyzeRequest | None = Body(default=None),
) -> StreamingResponse:
    body = payload or AnalyzeRequest()
    record = await asyncio.to_thread(ensure_fresh_demo_if_exists, paper_id, parser)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    # Fast path: cached analysis returned directly via SSE `done` event
    # Bypass cache if user explicitly enabled survey_mode=True on an old non-survey cached analysis
    cached_paper_type = (
        record["analysis"].get("paper_meta", {}).get("paper_type")
        if isinstance(record.get("analysis"), dict) and isinstance(record["analysis"].get("paper_meta"), dict)
        else record.get("paper_type")
    )
    survey_cache_mismatch = bool(body.survey_mode and not is_survey_paper_type(cached_paper_type))
    if not body.force and record.get("analysis") is not None and not survey_cache_mismatch:
        cached_analysis = record["analysis"]

        async def cached_stream() -> AsyncIterator[str]:
            yield format_sse(
                "done",
                {
                    "cached": True,
                    "analysis": cached_analysis,
                },
            )

        return StreamingResponse(
            cached_stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    headers_dict = dict(request.headers)

    async def live_stream() -> AsyncIterator[str]:
        try:
            llm_config = resolve_llm_config(headers_dict)
        except LLMConfigurationError as exc:
            diag = diag_missing_api_key(headers_dict.get("x-llm-provider", "大模型"), message=str(exc))
            yield format_sse("error", diag.model_dump())
            return

        db.update_status(paper_id, "analyzing")
        try:
            async for chunk in analyze_paper_stream(
                paper_record=record,
                llm_config=llm_config,
                language=body.language,
                resume=body.resume,
                force=body.force,
                domain_preset=body.domain_preset,
                survey_mode=body.survey_mode,
                cancel_check=request.is_disconnected,
            ):
                yield chunk
        except (AnalysisCancelledError, asyncio.CancelledError):
            # Cancellation already restored clean status ('partial' or 'parsed') inside analyze_paper_stream
            return
        except Exception as exc:
            # Keep 'partial' checkpoint status if Stage 1 already succeeded
            latest = db.get_paper(paper_id)
            if latest is None or not latest.get("has_partial"):
                db.update_status(paper_id, "error")
            else:
                db.update_status(paper_id, "partial")
            _status, diagnostic = diagnose_llm_exception(
                exc,
                provider=llm_config.provider,
                model=llm_config.model,
                api_key=llm_config.api_key,
            )
            yield format_sse("error", diagnostic.model_dump())

    return StreamingResponse(
        live_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/api/papers/{paper_id}/graph/edit", response_model=GraphEditResponse)
async def edit_paper_graph(
    paper_id: str,
    request: Request,
    payload: GraphEditRequest,
) -> GraphEditResponse:
    record = await asyncio.to_thread(ensure_fresh_demo_if_exists, paper_id, parser)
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

    interaction_usage = db.record_interaction_usage(
        paper_id,
        kind="graph_edit",
        usage=usage_stats.model_dump(),
    )
    return GraphEditResponse(
        architecture_graph=revised_graph,
        usage_stats=usage_stats,
        interaction_usage=InteractionUsageStats(**interaction_usage),
    )


@app.post("/api/papers/{paper_id}/revise", response_model=PaperReviseResponse)
async def revise_paper(
    paper_id: str,
    request: Request,
    payload: PaperReviseRequest,
) -> PaperReviseResponse:
    record = await asyncio.to_thread(ensure_fresh_demo_if_exists, paper_id, parser)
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

    interaction_usage = db.record_interaction_usage(
        paper_id,
        kind="revision",
        usage=revised["usage_stats"].model_dump(),
    )
    return PaperReviseResponse(
        **revised,
        interaction_usage=InteractionUsageStats(**interaction_usage),
    )


@app.post("/api/papers/{paper_id}/revise/undo", response_model=PaperReviseUndoResponse)
async def undo_paper_revision(paper_id: str) -> PaperReviseUndoResponse:
    record = await asyncio.to_thread(ensure_fresh_demo_if_exists, paper_id, parser)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    restored = db.pop_revision_snapshot(paper_id)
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


@app.delete("/api/papers/{paper_id}")
async def delete_paper(paper_id: str) -> dict[str, Any]:
    deleted = db.delete_paper(paper_id)
    if deleted is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    pdf_path = db.resolve_pdf_path(deleted.get("pdf_path"), paper_id)
    if pdf_path.exists():
        pdf_path.unlink(missing_ok=True)
    fallback_pdf = get_pdfs_dir() / f"{paper_id}.pdf"
    if fallback_pdf != pdf_path and fallback_pdf.exists():
        fallback_pdf.unlink(missing_ok=True)

    fig_dir = get_figures_dir() / paper_id
    if fig_dir.exists():
        shutil.rmtree(fig_dir, ignore_errors=True)

    return {"deleted": True, "id": paper_id}


def _resolve_frontend_dist_dir() -> Path:
    getter = getattr(backend_config, "get_frontend_dist_dir", None)
    if callable(getter):
        return Path(getter())
    return FRONTEND_DIST_DIR


@app.get("/", include_in_schema=False)
async def serve_frontend_root() -> Any:
    dist_dir = _resolve_frontend_dist_dir()
    index_file = dist_dir / "index.html"
    if index_file.is_file():
        return FileResponse(path=str(index_file), media_type="text/html; charset=utf-8")
    return JSONResponse(
        {
            "status": "ok",
            "mode": "api_only",
            "message": "Frontend production build (frontend/dist/index.html) not found. Run `npm run build` in frontend/ or start Vite dev server.",
        }
    )


@app.get("/{full_path:path}", include_in_schema=False)
async def serve_frontend_spa(full_path: str) -> FileResponse:
    # Never swallow missing /api/* endpoints with index.html
    normalized = full_path.lstrip("/")
    if normalized == "api" or normalized.startswith("api/"):
        raise HTTPException(status_code=404, detail="API endpoint not found.")

    dist_dir = _resolve_frontend_dist_dir()
    index_file = dist_dir / "index.html"
    if not index_file.is_file():
        raise HTTPException(status_code=404, detail="Frontend production build not found.")

    try:
        dist_root = dist_dir.resolve()
        candidate = (dist_root / normalized).resolve()
        candidate.relative_to(dist_root)
    except (ValueError, OSError):
        raise HTTPException(status_code=400, detail="Invalid asset path.")

    if candidate.is_file():
        media_type, _ = mimetypes.guess_type(str(candidate))
        return FileResponse(path=str(candidate), media_type=media_type)

    # Never serve index.html (200 text/html) for missing static assets (e.g. PDF.js cmaps/fonts/wasm or JS bundles)
    norm_lower = normalized.lower()
    suffix = Path(norm_lower).suffix
    if norm_lower.startswith(_STATIC_ASSET_PREFIXES) or suffix in _STATIC_ASSET_EXTENSIONS:
        raise HTTPException(status_code=404, detail="Static asset not found.")

    # SPA history fallback for non-file routes
    return FileResponse(path=str(index_file), media_type="text/html; charset=utf-8")
