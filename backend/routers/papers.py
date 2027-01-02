from __future__ import annotations

import asyncio
import inspect
import shutil
import sys
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse

from backend.config import get_figures_dir, get_pdfs_dir
from backend.routers.deps import (
    _active_analysis_tasks,
    _ensure_fresh_demo_or_get,
    _extract_partial_analysis,
    _get_parser,
    _ingest_pdf_bytes,
    _record_to_list_item,
    _record_to_upload_response,
)
from backend.schemas import (
    ArxivRequest,
    BatchUploadErrorItem,
    DemoLoadRequest,
    DemoPaperOption,
    ImportUrlRequest,
    InteractionUsageStats,
    PaperBatchUploadResponse,
    PaperDetailResponse,
    PaperListItem,
    PaperMetaUpdateRequest,
    PaperModeUpdateRequest,
    PaperModeUpdateResponse,
    PaperUploadResponse,
)
from backend.services.diagnostics import (
    AppDiagnosticError,
    diag_arxiv_download_failed,
    diag_arxiv_invalid_id,
    diag_import_download_failed,
    diag_upload_batch_too_large,
    diag_upload_batch_too_many_files,
    diag_upload_file_too_large,
)
from backend.services.paper_importer import MAX_PDF_BYTES
from backend.storage import db

router = APIRouter()

MAX_UPLOAD_FILE_BYTES = MAX_PDF_BYTES  # 80 MB (aligned with online import limit)
MAX_BATCH_UPLOAD_FILES = 20
MAX_BATCH_UPLOAD_TOTAL_BYTES = 200 * 1024 * 1024  # 200 MB
UPLOAD_READ_CHUNK_BYTES = 1024 * 1024  # 1 MB


async def _read_upload_file_chunked(
    upload: UploadFile,
    *,
    filename: str,
    max_file_bytes: int,
    remaining_batch_bytes: int | None = None,
    max_batch_total_bytes: int | None = None,
    chunk_size: int = UPLOAD_READ_CHUNK_BYTES,
) -> bytes:
    """Read UploadFile in fixed chunks and abort immediately when single-file or batch limits are exceeded."""
    chunks: list[bytes] = []
    read_bytes = 0
    step = max(1, int(chunk_size))
    while True:
        chunk = await upload.read(step)
        if not chunk:
            break
        read_bytes += len(chunk)
        if read_bytes > max_file_bytes:
            raise diag_upload_file_too_large(filename, max_bytes=max_file_bytes)
        if remaining_batch_bytes is not None and read_bytes > remaining_batch_bytes:
            raise diag_upload_batch_too_large(
                max_bytes=max_batch_total_bytes if max_batch_total_bytes is not None else remaining_batch_bytes
            )
        chunks.append(chunk)
    return b"".join(chunks)


@router.get("/api/papers", response_model=list[PaperListItem])
async def list_papers(
    favorite: bool | None = None,
    tag: str | None = None,
) -> list[PaperListItem]:
    rows = await asyncio.to_thread(db.list_papers, favorite=favorite, tag=tag)
    return [_record_to_list_item(row) for row in rows]


@router.post("/api/papers/upload", response_model=PaperUploadResponse)
async def upload_paper(file: UploadFile = File(...)) -> PaperUploadResponse:
    filename = file.filename or "uploaded_paper.pdf"
    try:
        pdf_bytes = await _read_upload_file_chunked(
            file,
            filename=filename,
            max_file_bytes=MAX_UPLOAD_FILE_BYTES,
            chunk_size=UPLOAD_READ_CHUNK_BYTES,
        )
    finally:
        await file.close()
    record = await _ingest_pdf_bytes(pdf_bytes=pdf_bytes, filename=filename)
    return _record_to_upload_response(record)


@router.post("/api/papers/upload-batch", response_model=PaperBatchUploadResponse)
async def upload_papers_batch(files: list[UploadFile] = File(...)) -> PaperBatchUploadResponse:
    if not files:
        raise HTTPException(status_code=400, detail="请至少选择一个 PDF 文件。")
    if len(files) > MAX_BATCH_UPLOAD_FILES:
        for f in files:
            await f.close()
        raise diag_upload_batch_too_many_files(len(files), max_files=MAX_BATCH_UPLOAD_FILES)

    payloads: list[tuple[str, bytes]] = []
    total_bytes = 0
    try:
        for f in files:
            fname = f.filename or "uploaded_paper.pdf"
            remaining_batch_bytes = max(0, MAX_BATCH_UPLOAD_TOTAL_BYTES - total_bytes)
            raw_bytes = await _read_upload_file_chunked(
                f,
                filename=fname,
                max_file_bytes=MAX_UPLOAD_FILE_BYTES,
                remaining_batch_bytes=remaining_batch_bytes,
                max_batch_total_bytes=MAX_BATCH_UPLOAD_TOTAL_BYTES,
                chunk_size=UPLOAD_READ_CHUNK_BYTES,
            )
            total_bytes += len(raw_bytes)
            payloads.append((fname, raw_bytes))
    finally:
        for f in files:
            await f.close()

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


@router.post("/api/papers/arxiv", response_model=PaperUploadResponse)
async def import_arxiv(payload: ArxivRequest, request: Request) -> PaperUploadResponse:
    from backend.services.arxiv_service import (
        ArxivDownloadCancelledError,
        ArxivInvalidIdError,
        download_arxiv_pdf as _default_download_arxiv_pdf,
    )

    main_mod = sys.modules.get("backend.main")
    override_downloader = getattr(main_mod, "download_arxiv_pdf", None) if main_mod is not None else None
    downloader = override_downloader or _default_download_arxiv_pdf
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


@router.post("/api/papers/import-url", response_model=PaperUploadResponse)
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


@router.get("/api/papers/demos", response_model=list[DemoPaperOption])
async def get_demo_options() -> list[DemoPaperOption]:
    from backend.services.demo_paper import list_available_demos

    return list_available_demos()


@router.post("/api/papers/demo", response_model=PaperUploadResponse)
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


@router.get("/api/papers/{paper_id}", response_model=PaperDetailResponse)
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


@router.patch("/api/papers/{paper_id}/meta", response_model=PaperListItem)
async def update_paper_meta(
    paper_id: str,
    payload: PaperMetaUpdateRequest,
) -> PaperListItem:
    update_folder = "folder_id" in payload.model_fields_set
    clean_folder_id: str | None = None
    if update_folder:
        clean_folder_id = (payload.folder_id or "").strip() or None
        if clean_folder_id is not None and await asyncio.to_thread(db.get_folder, clean_folder_id) is None:
            raise HTTPException(status_code=404, detail="目标文件夹不存在。")
    updated = await asyncio.to_thread(
        db.update_paper_user_meta,
        paper_id,
        tags=payload.tags,
        is_favorite=payload.is_favorite,
        folder_id=clean_folder_id,
        update_folder=update_folder,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    return _record_to_list_item(updated)


@router.patch("/api/papers/{paper_id}/mode", response_model=PaperModeUpdateResponse)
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
    updated = await asyncio.to_thread(
        db.update_paper_survey_mode,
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


@router.get("/api/papers/{paper_id}/pdf")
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


@router.get("/api/papers/{paper_id}/figures/{figure_id}")
async def get_paper_figure(paper_id: str, figure_id: str) -> FileResponse:
    record = await asyncio.to_thread(db.get_paper, paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    safe_fig_id = Path(figure_id).name
    if safe_fig_id != figure_id or not safe_fig_id:
        raise HTTPException(status_code=400, detail="非法的图像 ID。")
    fig_path = get_figures_dir() / paper_id / f"{safe_fig_id}.png"
    if not fig_path.exists():
        raise HTTPException(status_code=404, detail="图像文件不存在。")
    return FileResponse(path=str(fig_path), media_type="image/png")


@router.delete("/api/papers/{paper_id}")
async def delete_paper(paper_id: str) -> dict[str, Any]:
    active_task = _active_analysis_tasks.get(paper_id)
    if active_task is not None:
        active_task.cancel_event.set()
        if _active_analysis_tasks.get(paper_id) is active_task:
            _active_analysis_tasks.pop(paper_id, None)

    def _delete_db_and_files() -> dict[str, Any] | None:
        deleted_row = db.delete_paper(paper_id)
        if deleted_row is None:
            return None
        pdf_path = db.resolve_pdf_path(deleted_row.get("pdf_path"), paper_id)
        if pdf_path.exists():
            pdf_path.unlink(missing_ok=True)
        fallback_pdf = get_pdfs_dir() / f"{paper_id}.pdf"
        if fallback_pdf != pdf_path and fallback_pdf.exists():
            fallback_pdf.unlink(missing_ok=True)
        fig_dir = get_figures_dir() / paper_id
        if fig_dir.exists():
            shutil.rmtree(fig_dir, ignore_errors=True)
        return deleted_row

    deleted = await asyncio.to_thread(_delete_db_and_files)
    if deleted is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    return {"deleted": True, "id": paper_id}
