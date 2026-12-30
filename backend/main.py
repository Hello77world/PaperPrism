from __future__ import annotations

import asyncio
import hashlib
import json
import mimetypes
import os
import shutil
import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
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
from backend.schemas import (
    AccountBalanceResponse,
    ActiveAnalysisTaskItem,
    AnalyzeRequest,
    ArxivRequest,
    BatchUploadErrorItem,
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
    PaperAnnotationCreateRequest,
    PaperAnnotationItem,
    PaperAnnotationUpdateRequest,
    PaperBatchFolderRequest,
    PaperBatchFolderResponse,
    PaperBatchUploadResponse,
    PaperChatRequest,
    PaperChatResponse,
    PaperDetailResponse,
    PaperEstimateResponse,
    PaperFolderCreateRequest,
    PaperFolderItem,
    PaperFolderUpdateRequest,
    PaperListItem,
    PaperMetaUpdateRequest,
    PaperModeUpdateRequest,
    PaperModeUpdateResponse,
    PaperReviseRequest,
    PaperReviseResponse,
    PaperReviseUndoResponse,
    PaperUploadResponse,
    PartialAnalysis,
    SuggestedQuestionsRequest,
    SuggestedQuestionsResponse,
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
from backend.storage import db


# Lazy singletons / monkeypatch hooks (avoids eager openai/pymupdf/httpx imports at server startup)
_parser_instance: Any = None
download_arxiv_pdf: Any = None


def _get_parser() -> Any:
    global _parser_instance
    if _parser_instance is None:
        from backend.parsers.pymupdf_parser import PyMuPDFParser

        _parser_instance = PyMuPDFParser()
    return _parser_instance


def _format_sse(event: str, data: dict[str, Any]) -> str:
    payload = json.dumps(data, ensure_ascii=False)
    return f"event: {event}\ndata: {payload}\n\n"


def _ensure_fresh_demo_or_get(paper_id: str) -> dict[str, Any] | None:
    """Fast path for regular papers without importing PyMuPDF/demo_paper unless the ID is a built-in demo."""
    if paper_id.startswith("demo-"):
        from backend.services.demo_paper import ensure_fresh_demo_if_exists

        return ensure_fresh_demo_if_exists(paper_id, _get_parser())
    return db.get_paper(paper_id)


@dataclass
class _ActiveAnalysisTask:
    paper_id: str
    title: str
    stage: str = "preparing"
    message: str = "正在准备解析..."
    progress: int = 5
    provider: str = ""
    model: str = ""
    started_at: str = field(default_factory=db.utc_now_iso)
    cancel_event: asyncio.Event = field(default_factory=asyncio.Event)

    def to_item(self) -> ActiveAnalysisTaskItem:
        return ActiveAnalysisTaskItem(
            paper_id=self.paper_id,
            title=self.title,
            stage=self.stage,
            message=self.message,
            progress=self.progress,
            provider=self.provider,
            model=self.model,
            started_at=self.started_at,
        )


# Per-paper concurrent analysis registry (keyed strictly by paper_id so multiple papers run independently)
_active_analysis_tasks: dict[str, _ActiveAnalysisTask] = {}
_PDF_INGEST_SEMAPHORE = asyncio.Semaphore(4)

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
    title="PaperPrism - Multi-Disciplinary Academic Paper Workbench API",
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

    def _write_pdf_atomic(target: Path, data: bytes) -> None:
        tmp_path = target.with_name(f"{target.stem}.{uuid.uuid4().hex[:8]}.tmp")
        tmp_path.write_bytes(data)
        os.replace(tmp_path, target)

    async with _PDF_INGEST_SEMAPHORE:
        # Re-check deduplication after acquiring semaphore in case an identical PDF finished concurrently
        existing_after = db.get_paper_by_sha256(sha256)
        if existing_after is not None and db.resolve_pdf_path(existing_after.get("pdf_path"), existing_after["id"]).exists():
            return existing_after

        await asyncio.to_thread(_write_pdf_atomic, pdf_path, pdf_bytes)

        def _safe_unlink(path: Path) -> None:
            try:
                if path.exists():
                    path.unlink(missing_ok=True)
            except OSError:
                pass

        fig_dir = get_figures_dir() / paper_id
        from backend.parsers.pymupdf_parser import PDFCorruptedError, PDFEncryptedError

        try:
            parsed = await asyncio.to_thread(_get_parser().parse, pdf_path, paper_id=paper_id, figures_dir=fig_dir)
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
    active_task = _active_analysis_tasks.get(str(record["id"]))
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
        status="analyzing" if active_task is not None else record["status"],
        tags=list(record.get("tags") or []),
        folder_id=record.get("folder_id"),
        is_favorite=bool(record.get("is_favorite", False)),
        is_scanned=bool(record.get("is_scanned", False)),
        estimated_tokens=int(record.get("estimated_tokens") or 0),
        has_partial=bool(record.get("has_partial", False)),
        last_provider=record.get("last_provider"),
        last_model=record.get("last_model"),
        active_stage=active_task.stage if active_task is not None else None,
        active_progress=active_task.progress if active_task is not None else None,
        active_message=active_task.message if active_task is not None else None,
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
    use_vision: bool | None = None,
) -> dict[str, str]:
    """Prefer X-LLM-* request headers, falling back to optional request-body overrides."""
    merged = dict(request_headers)
    existing_lower = {k.lower(): str(v or "").strip() for k, v in merged.items()}
    fallbacks: tuple[tuple[str, str | None], ...] = (
        ("x-llm-provider", provider),
        ("x-llm-api-key", api_key),
        ("x-llm-base-url", base_url),
        ("x-llm-model", model),
        ("x-llm-reasoning-effort", reasoning_effort),
        ("x-llm-use-vision", ("true" if use_vision else "false") if use_vision is not None else None),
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
    from backend.services.llm_client import fetch_available_models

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
    from backend.services.llm_client import fetch_account_balance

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
    return [_record_to_list_item(row) for row in rows]


@app.get("/api/folders", response_model=list[PaperFolderItem])
async def list_folders() -> list[PaperFolderItem]:
    return [PaperFolderItem(**f) for f in db.list_folders()]


@app.post("/api/folders", response_model=PaperFolderItem)
async def create_folder(payload: PaperFolderCreateRequest) -> PaperFolderItem:
    try:
        folder = db.create_folder(name=payload.name, color=payload.color)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return PaperFolderItem(**folder)


@app.patch("/api/folders/{folder_id}", response_model=PaperFolderItem)
async def update_folder(
    folder_id: str,
    payload: PaperFolderUpdateRequest,
) -> PaperFolderItem:
    try:
        updated = db.update_folder(
            folder_id,
            name=payload.name,
            color=payload.color,
            sort_order=payload.sort_order,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="文件夹不存在。")
    return PaperFolderItem(**updated)


@app.delete("/api/folders/{folder_id}")
async def delete_folder(folder_id: str) -> dict[str, Any]:
    deleted = db.delete_folder(folder_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="文件夹不存在。")
    return {"deleted": True, "id": folder_id}


@app.post("/api/papers/batch-folder", response_model=PaperBatchFolderResponse)
async def batch_assign_paper_folder(
    payload: PaperBatchFolderRequest,
) -> PaperBatchFolderResponse:
    clean_folder_id = (payload.folder_id or "").strip() or None
    if clean_folder_id is not None and db.get_folder(clean_folder_id) is None:
        raise HTTPException(status_code=404, detail="目标文件夹不存在。")
    updated = db.batch_assign_papers_folder(payload.paper_ids, clean_folder_id)
    return PaperBatchFolderResponse(updated=updated, folder_id=clean_folder_id)


@app.get("/api/papers/tasks", response_model=list[ActiveAnalysisTaskItem])
async def list_active_analysis_tasks() -> list[ActiveAnalysisTaskItem]:
    return [task.to_item() for task in _active_analysis_tasks.values()]


@app.post("/api/papers/upload", response_model=PaperUploadResponse)
async def upload_paper(file: UploadFile = File(...)) -> PaperUploadResponse:
    filename = file.filename or "uploaded_paper.pdf"
    pdf_bytes = await file.read()
    record = await _ingest_pdf_bytes(pdf_bytes=pdf_bytes, filename=filename)
    return _record_to_upload_response(record)


@app.post("/api/papers/upload-batch", response_model=PaperBatchUploadResponse)
async def upload_papers_batch(files: list[UploadFile] = File(...)) -> PaperBatchUploadResponse:
    if not files:
        raise HTTPException(status_code=400, detail="请至少选择一个 PDF 文件。")

    payloads: list[tuple[str, bytes]] = []
    for f in files:
        fname = f.filename or "uploaded_paper.pdf"
        payloads.append((fname, await f.read()))

    async def _ingest_one(fname: str, raw_bytes: bytes) -> tuple[PaperUploadResponse | None, BatchUploadErrorItem | None]:
        try:
            rec = await _ingest_pdf_bytes(pdf_bytes=raw_bytes, filename=fname)
            return _record_to_upload_response(rec), None
        except AppDiagnosticError as exc:
            return None, BatchUploadErrorItem(filename=fname, detail=exc.diagnostic.message)
        except HTTPException as exc:
            return None, BatchUploadErrorItem(filename=fname, detail=str(exc.detail))
        except Exception as exc:
            return None, BatchUploadErrorItem(filename=fname, detail=str(exc))

    results = await asyncio.gather(*(_ingest_one(fname, raw) for fname, raw in payloads))
    papers: list[PaperUploadResponse] = []
    errors: list[BatchUploadErrorItem] = []
    for p_res, err_res in results:
        if p_res is not None:
            papers.append(p_res)
        if err_res is not None:
            errors.append(err_res)
    return PaperBatchUploadResponse(papers=papers, errors=errors)


@app.post("/api/papers/arxiv", response_model=PaperUploadResponse)
async def import_arxiv(payload: ArxivRequest, request: Request) -> PaperUploadResponse:
    import inspect
    from backend.services.arxiv_service import (
        ArxivDownloadCancelledError,
        ArxivInvalidIdError,
        download_arxiv_pdf as _default_download_arxiv_pdf,
    )

    downloader = download_arxiv_pdf or _default_download_arxiv_pdf
    sig = inspect.signature(downloader)
    try:
        if "cancel_check" in sig.parameters:
            arxiv_id, pdf_bytes, filename = await downloader(
                payload.url_or_id,
                cancel_check=request.is_disconnected,
            )
        else:
            arxiv_id, pdf_bytes, filename = await downloader(payload.url_or_id)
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
    from backend.services.paper_importer import ImportCancelledError, import_paper_from_url_or_id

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
    from backend.services.demo_paper import list_available_demos

    return list_available_demos()


@app.post("/api/papers/demo", response_model=PaperUploadResponse)
async def load_demo_paper(
    payload: DemoLoadRequest | None = Body(default=None),
) -> PaperUploadResponse:
    from backend.services.demo_paper import create_or_get_demo_paper

    demo_id = payload.demo_id if payload is not None else None
    try:
        record = await asyncio.to_thread(create_or_get_demo_paper, _get_parser(), demo_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return _record_to_upload_response(record)


@app.get("/api/papers/{paper_id}", response_model=PaperDetailResponse)
async def get_paper_detail(paper_id: str) -> PaperDetailResponse:
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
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
    update_folder = "folder_id" in payload.model_fields_set
    clean_folder_id: str | None = None
    if update_folder:
        clean_folder_id = (payload.folder_id or "").strip() or None
        if clean_folder_id is not None and db.get_folder(clean_folder_id) is None:
            raise HTTPException(status_code=404, detail="目标文件夹不存在。")
    updated = db.update_paper_user_meta(
        paper_id,
        tags=payload.tags,
        is_favorite=payload.is_favorite,
        folder_id=clean_folder_id,
        update_folder=update_folder,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    return _record_to_list_item(updated)


@app.patch("/api/papers/{paper_id}/mode", response_model=PaperModeUpdateResponse)
async def update_paper_mode(
    paper_id: str,
    payload: PaperModeUpdateRequest,
) -> PaperModeUpdateResponse:
    from backend.pipeline.domain_profiles import get_domain_profile, is_survey_paper_type

    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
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
    from backend.pipeline.extractor import estimate_paper_analysis_cost

    body = payload or EstimateRequest()
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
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
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    sessions = db.list_chat_sessions(paper_id)
    return [ChatSessionItem(**s) for s in sessions]


@app.post("/api/papers/{paper_id}/chats", response_model=ChatSessionItem)
async def create_paper_chat_session(
    paper_id: str,
    payload: ChatSessionCreateRequest | None = Body(default=None),
) -> ChatSessionItem:
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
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


@app.get("/api/papers/{paper_id}/annotations", response_model=list[PaperAnnotationItem])
async def list_paper_annotations(paper_id: str) -> list[PaperAnnotationItem]:
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    annotations = db.list_annotations(paper_id)
    return [PaperAnnotationItem(**a) for a in annotations]


@app.post("/api/papers/{paper_id}/annotations", response_model=PaperAnnotationItem)
async def create_paper_annotation(
    paper_id: str,
    payload: PaperAnnotationCreateRequest,
) -> PaperAnnotationItem:
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    created = db.create_annotation(
        paper_id,
        page=payload.page,
        quote=payload.quote,
        note=payload.note,
        color=payload.color,
        kind=payload.kind,
        rects=[r.model_dump() for r in payload.rects],
    )
    return PaperAnnotationItem(**created)


@app.patch("/api/papers/{paper_id}/annotations/{annotation_id}", response_model=PaperAnnotationItem)
async def update_paper_annotation(
    paper_id: str,
    annotation_id: str,
    payload: PaperAnnotationUpdateRequest,
) -> PaperAnnotationItem:
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    updated = db.update_annotation(
        paper_id,
        annotation_id,
        quote=payload.quote,
        note=payload.note,
        color=payload.color,
        kind=payload.kind,
        rects=[r.model_dump() for r in payload.rects] if payload.rects is not None else None,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="批注不存在。")
    return PaperAnnotationItem(**updated)


@app.delete("/api/papers/{paper_id}/annotations/{annotation_id}")
async def delete_paper_annotation(paper_id: str, annotation_id: str) -> dict[str, Any]:
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    deleted = db.delete_annotation(paper_id, annotation_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="批注不存在。")
    return {"deleted": True, "id": annotation_id}


@app.post("/api/papers/{paper_id}/chat", response_model=PaperChatResponse)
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
            question=question_text,
            history=history_dicts,
            llm_config=llm_config,
            user_images=user_images_dicts,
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
        question=question_text,
        answer=result["answer"],
        images=user_images_dicts,
        anchors=result.get("anchors") or [],
        suggested_followups=result.get("suggested_followups") or [],
        context_coverage=result.get("context_coverage"),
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


@app.post("/api/papers/{paper_id}/suggested-questions", response_model=SuggestedQuestionsResponse)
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
        )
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


@app.get("/api/papers/{paper_id}/pdf")
async def get_paper_pdf(paper_id: str) -> FileResponse:
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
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


def _update_task_from_sse_chunk(task_state: _ActiveAnalysisTask, chunk: str) -> None:
    """Keep live task registry progress/stage synchronized from emitted SSE stage events."""
    if not chunk.startswith("event: stage"):
        return
    for line in chunk.splitlines():
        if line.startswith("data:"):
            try:
                data = json.loads(line.split(":", 1)[1].strip())
                if isinstance(data, dict):
                    if data.get("stage"):
                        task_state.stage = str(data["stage"])
                    if data.get("message"):
                        task_state.message = str(data["message"])
                    if isinstance(data.get("progress"), (int, float)):
                        task_state.progress = int(data["progress"])
            except Exception:
                pass
            break


@app.post("/api/papers/{paper_id}/analyze/cancel")
async def cancel_paper_analysis(paper_id: str) -> dict[str, Any]:
    task = _active_analysis_tasks.get(paper_id)
    if task is None:
        return {"paper_id": paper_id, "cancelled": False}
    task.cancel_event.set()
    return {"paper_id": paper_id, "cancelled": True}


@app.post("/api/papers/{paper_id}/analyze")
async def analyze_paper(
    paper_id: str,
    request: Request,
    payload: AnalyzeRequest | None = Body(default=None),
) -> StreamingResponse:
    body = payload or AnalyzeRequest()
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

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
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    headers_dict = dict(request.headers)

    async def live_stream() -> AsyncIterator[str]:
        from backend.pipeline.extractor import analyze_paper_stream
        from backend.services.llm_client import AnalysisCancelledError, LLMConfigurationError, resolve_llm_config

        try:
            llm_config = resolve_llm_config(headers_dict)
        except LLMConfigurationError as exc:
            diag = diag_missing_api_key(headers_dict.get("x-llm-provider", "大模型"), message=str(exc))
            yield _format_sse("error", diag.model_dump())
            return

        # Cancel any lingering task for THIS SAME paper_id only; never affect other papers
        prev_task = _active_analysis_tasks.get(paper_id)
        if prev_task is not None:
            prev_task.cancel_event.set()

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

        async def _combined_cancel_check() -> bool:
            if task_state.cancel_event.is_set():
                return True
            return await request.is_disconnected()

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
                cancel_check=_combined_cancel_check,
            ):
                _update_task_from_sse_chunk(task_state, chunk)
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
            yield _format_sse("error", diagnostic.model_dump())
        finally:
            if _active_analysis_tasks.get(paper_id) is task_state:
                _active_analysis_tasks.pop(paper_id, None)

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
    record = await asyncio.to_thread(_ensure_fresh_demo_or_get, paper_id)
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


_NO_STORE_HTML_HEADERS: dict[str, str] = {
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    "Pragma": "no-cache",
    "Expires": "0",
}
_IMMUTABLE_ASSET_HEADERS: dict[str, str] = {
    "Cache-Control": "public, max-age=31536000, immutable",
}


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
        return FileResponse(
            path=str(index_file),
            media_type="text/html; charset=utf-8",
            headers=_NO_STORE_HTML_HEADERS,
        )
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
        headers: dict[str, str] | None = None
        if candidate == index_file.resolve() or normalized.lower().endswith(".html"):
            headers = _NO_STORE_HTML_HEADERS
        elif normalized.startswith("assets/"):
            headers = _IMMUTABLE_ASSET_HEADERS
        return FileResponse(path=str(candidate), media_type=media_type, headers=headers)

    # Never serve index.html (200 text/html) for missing static assets (e.g. PDF.js cmaps/fonts/wasm or JS bundles)
    norm_lower = normalized.lower()
    suffix = Path(norm_lower).suffix
    if norm_lower.startswith(_STATIC_ASSET_PREFIXES) or suffix in _STATIC_ASSET_EXTENSIONS:
        raise HTTPException(status_code=404, detail="Static asset not found.")

    # SPA history fallback for non-file routes
    return FileResponse(
        path=str(index_file),
        media_type="text/html; charset=utf-8",
        headers=_NO_STORE_HTML_HEADERS,
    )
