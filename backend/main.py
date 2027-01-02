from __future__ import annotations

import asyncio
import mimetypes
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

import backend.config as backend_config
from backend.config import PROJECT_ROOT, ensure_data_dirs
from backend.runtime_paths import get_app_version
from backend.routers import (
    analysis_router,
    annotations_router,
    chats_router,
    folders_router,
    papers_router,
    system_router,
)
from backend.routers.deps import (
    _ActiveAnalysisTask,
    _active_analysis_tasks,
    _ensure_fresh_demo_or_get,
    _extract_partial_analysis,
    _format_sse,
    _get_parser,
    _ingest_pdf_bytes,
    _merge_llm_headers,
    _record_to_list_item,
    _record_to_upload_response,
    _update_task_from_sse_chunk,
)
from backend.services.diagnostics import AppDiagnosticError
from backend.storage import db

# Monkeypatch hook preserved for tests (resolved dynamically by routers/papers.py)
download_arxiv_pdf: Any = None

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
    try:
        yield
    finally:
        running_tasks = list(_active_analysis_tasks.values())
        for task_state in running_tasks:
            task_state.request_cancel()
        runners = [
            t.runner_task
            for t in running_tasks
            if t.runner_task is not None and not t.runner_task.done()
        ]
        if runners:
            await asyncio.gather(*runners, return_exceptions=True)
        _active_analysis_tasks.clear()


app = FastAPI(
    title="PaperPrism - Multi-Disciplinary Academic Paper Workbench API",
    version=get_app_version(),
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


# Register domain API routers (static /api/papers/* routes in analysis/folders precede /api/papers/{paper_id})
app.include_router(system_router)
app.include_router(folders_router)
app.include_router(analysis_router)
app.include_router(papers_router)
app.include_router(annotations_router)
app.include_router(chats_router)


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
