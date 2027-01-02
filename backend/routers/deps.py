from __future__ import annotations

import asyncio
import hashlib
import json
import os
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from backend.config import (
    ensure_data_dirs,
    get_figures_dir,
    get_pdfs_dir,
)
from backend.schemas import (
    ActiveAnalysisTaskItem,
    PaperListItem,
    PaperUploadResponse,
    PartialAnalysis,
)
from backend.services.diagnostics import (
    diag_pdf_corrupted,
    diag_pdf_encrypted,
    diag_pdf_invalid_type,
)
from backend.storage import db

# Lazy singleton (avoids eager pymupdf import at server startup)
_parser_instance: Any = None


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
    runner_task: asyncio.Task[None] | None = field(default=None, repr=False)
    last_partial_chunk: str | None = field(default=None, repr=False)
    terminal_chunk: str | None = field(default=None, repr=False)
    finished: bool = field(default=False, repr=False)
    subscribers: set[asyncio.Queue[str | None]] = field(default_factory=set, repr=False)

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

    def snapshot_chunks(self) -> list[str]:
        chunks = [
            _format_sse(
                "stage",
                {
                    "stage": self.stage,
                    "message": self.message,
                    "progress": self.progress,
                },
            )
        ]
        if self.last_partial_chunk:
            chunks.append(self.last_partial_chunk)
        return chunks

    def publish(self, chunk: str) -> None:
        if self.finished:
            return
        _update_task_from_sse_chunk(self, chunk)
        if chunk.startswith("event: partial"):
            self.last_partial_chunk = chunk
        for q in list(self.subscribers):
            q.put_nowait(chunk)

    def subscribe(self, *, replay_snapshot: bool = True) -> tuple[list[str], asyncio.Queue[str | None]]:
        q: asyncio.Queue[str | None] = asyncio.Queue()
        if self.finished:
            chunks = [self.terminal_chunk] if self.terminal_chunk else []
            q.put_nowait(None)
            return chunks, q
        snapshots = self.snapshot_chunks() if replay_snapshot else []
        self.subscribers.add(q)
        return snapshots, q

    def unsubscribe(self, q: asyncio.Queue[str | None]) -> None:
        self.subscribers.discard(q)

    def finish(self, terminal_chunk: str | None = None) -> None:
        if self.finished:
            return
        self.finished = True
        self.terminal_chunk = terminal_chunk
        for q in list(self.subscribers):
            if terminal_chunk is not None:
                q.put_nowait(terminal_chunk)
            q.put_nowait(None)
        self.subscribers.clear()

    def request_cancel(self) -> None:
        self.cancel_event.set()


# Per-paper concurrent analysis registry (keyed strictly by paper_id so multiple papers run independently)
_active_analysis_tasks: dict[str, _ActiveAnalysisTask] = {}
_PDF_INGEST_SEMAPHORE = asyncio.Semaphore(4)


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

    def _lookup_existing_by_sha() -> dict[str, Any] | None:
        ensure_data_dirs()
        rec = db.get_paper_by_sha256(sha256)
        if rec is not None and db.resolve_pdf_path(rec.get("pdf_path"), rec["id"]).exists():
            return rec
        return None

    sha256 = hashlib.sha256(pdf_bytes).hexdigest()
    existing = await asyncio.to_thread(_lookup_existing_by_sha)
    if existing is not None:
        return existing

    paper_id = sha256[:16]
    pdf_path = get_pdfs_dir() / f"{paper_id}.pdf"

    def _write_pdf_atomic(target: Path, data: bytes) -> None:
        tmp_path = target.with_name(f"{target.stem}.{uuid.uuid4().hex[:8]}.tmp")
        tmp_path.write_bytes(data)
        os.replace(tmp_path, target)

    async with _PDF_INGEST_SEMAPHORE:
        # Re-check deduplication after acquiring semaphore in case an identical PDF finished concurrently
        existing_after = await asyncio.to_thread(_lookup_existing_by_sha)
        if existing_after is not None:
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
            await asyncio.to_thread(_safe_unlink, pdf_path)
            raise diag_pdf_encrypted(filename) from exc
        except PDFCorruptedError as exc:
            await asyncio.to_thread(_safe_unlink, pdf_path)
            raise diag_pdf_corrupted(filename, str(exc)) from exc
        except Exception as exc:
            await asyncio.to_thread(_safe_unlink, pdf_path)
            raise diag_pdf_corrupted(filename, str(exc)) from exc

    blocks_map = {b.block_id: b.model_dump() for b in parsed.blocks}
    figures_list = [f.model_dump() for f in parsed.figures]

    if arxiv_id and not source_type:
        source_type = "arxiv"
        source_id = source_id or arxiv_id
        source_url = source_url or f"https://arxiv.org/abs/{arxiv_id}"

    return await asyncio.to_thread(
        db.upsert_paper,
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
