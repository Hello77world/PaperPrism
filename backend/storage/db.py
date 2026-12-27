from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from backend.config import ensure_data_dirs, get_db_path


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _connect(db_path: Path | None = None) -> sqlite3.Connection:
    ensure_data_dirs()
    path = db_path or get_db_path()
    conn = sqlite3.connect(str(path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init_db(db_path: Path | None = None) -> None:
    with _connect(db_path) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS papers (
                id TEXT PRIMARY KEY,
                sha256 TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                filename TEXT NOT NULL,
                arxiv_id TEXT,
                page_count INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'parsed',
                is_scanned INTEGER NOT NULL DEFAULT 0,
                pdf_path TEXT NOT NULL,
                blocks_json TEXT NOT NULL,
                figures_json TEXT NOT NULL,
                method_pages_json TEXT NOT NULL DEFAULT '[]',
                analysis_json TEXT,
                partial_json TEXT,
                analysis_provider TEXT,
                analysis_model TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        # Lightweight schema migrations for existing SQLite databases
        cols = {row["name"] for row in conn.execute("PRAGMA table_info(papers)").fetchall()}
        if "is_scanned" not in cols:
            conn.execute("ALTER TABLE papers ADD COLUMN is_scanned INTEGER NOT NULL DEFAULT 0")
        if "partial_json" not in cols:
            conn.execute("ALTER TABLE papers ADD COLUMN partial_json TEXT")
        if "analysis_provider" not in cols:
            conn.execute("ALTER TABLE papers ADD COLUMN analysis_provider TEXT")
        if "analysis_model" not in cols:
            conn.execute("ALTER TABLE papers ADD COLUMN analysis_model TEXT")
        conn.commit()


def _row_to_record(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    keys = set(row.keys())
    partial_raw = row["partial_json"] if "partial_json" in keys else None
    partial_data = json.loads(partial_raw) if partial_raw else None
    return {
        "id": row["id"],
        "sha256": row["sha256"],
        "title": row["title"],
        "filename": row["filename"],
        "arxiv_id": row["arxiv_id"],
        "page_count": row["page_count"],
        "status": row["status"],
        "is_scanned": bool(row["is_scanned"]) if "is_scanned" in keys else False,
        "has_partial": partial_data is not None,
        "last_provider": row["analysis_provider"] if "analysis_provider" in keys else None,
        "last_model": row["analysis_model"] if "analysis_model" in keys else None,
        "pdf_path": row["pdf_path"],
        "blocks": json.loads(row["blocks_json"]) if row["blocks_json"] else {},
        "figures": json.loads(row["figures_json"]) if row["figures_json"] else [],
        "method_pages": json.loads(row["method_pages_json"]) if row["method_pages_json"] else [],
        "analysis": json.loads(row["analysis_json"]) if row["analysis_json"] else None,
        "partial": partial_data,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_papers(db_path: Path | None = None) -> list[dict[str, Any]]:
    with _connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT
                id, title, filename, arxiv_id, page_count, status, is_scanned,
                CASE WHEN partial_json IS NOT NULL AND partial_json != '' THEN 1 ELSE 0 END AS has_partial,
                analysis_provider AS last_provider,
                analysis_model AS last_model,
                created_at, updated_at
            FROM papers
            ORDER BY updated_at DESC
            """
        ).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        item = dict(r)
        item["is_scanned"] = bool(item.get("is_scanned", 0))
        item["has_partial"] = bool(item.get("has_partial", 0))
        out.append(item)
    return out


def get_paper(paper_id: str, db_path: Path | None = None) -> dict[str, Any] | None:
    with _connect(db_path) as conn:
        row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    return _row_to_record(row)


def get_paper_by_sha256(sha256: str, db_path: Path | None = None) -> dict[str, Any] | None:
    with _connect(db_path) as conn:
        row = conn.execute("SELECT * FROM papers WHERE sha256 = ?", (sha256,)).fetchone()
    return _row_to_record(row)


def upsert_paper(
    *,
    paper_id: str,
    sha256: str,
    title: str,
    filename: str,
    arxiv_id: str | None,
    page_count: int,
    status: str,
    pdf_path: str,
    blocks: dict[str, Any],
    figures: list[dict[str, Any]],
    method_pages: list[int],
    is_scanned: bool = False,
    analysis: dict[str, Any] | None = None,
    analysis_provider: str | None = None,
    analysis_model: str | None = None,
    db_path: Path | None = None,
) -> dict[str, Any]:
    now = utc_now_iso()
    blocks_json = json.dumps(blocks, ensure_ascii=False)
    figures_json = json.dumps(figures, ensure_ascii=False)
    method_pages_json = json.dumps(method_pages, ensure_ascii=False)
    analysis_json = json.dumps(analysis, ensure_ascii=False) if analysis is not None else None
    is_scanned_int = 1 if is_scanned else 0

    if analysis is not None and isinstance(analysis.get("usage_stats"), dict):
        analysis_provider = analysis_provider or analysis["usage_stats"].get("provider")
        analysis_model = analysis_model or analysis["usage_stats"].get("model")

    with _connect(db_path) as conn:
        existing = conn.execute("SELECT created_at FROM papers WHERE id = ?", (paper_id,)).fetchone()
        created_at = existing["created_at"] if existing else now
        conn.execute(
            """
            INSERT INTO papers (
                id, sha256, title, filename, arxiv_id, page_count, status, is_scanned,
                pdf_path, blocks_json, figures_json, method_pages_json, analysis_json,
                analysis_provider, analysis_model,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                sha256 = excluded.sha256,
                title = excluded.title,
                filename = excluded.filename,
                arxiv_id = COALESCE(excluded.arxiv_id, papers.arxiv_id),
                page_count = excluded.page_count,
                status = excluded.status,
                is_scanned = excluded.is_scanned,
                pdf_path = excluded.pdf_path,
                blocks_json = excluded.blocks_json,
                figures_json = excluded.figures_json,
                method_pages_json = excluded.method_pages_json,
                analysis_json = COALESCE(excluded.analysis_json, papers.analysis_json),
                analysis_provider = COALESCE(excluded.analysis_provider, papers.analysis_provider),
                analysis_model = COALESCE(excluded.analysis_model, papers.analysis_model),
                updated_at = excluded.updated_at
            """,
            (
                paper_id,
                sha256,
                title,
                filename,
                arxiv_id,
                page_count,
                status,
                is_scanned_int,
                pdf_path,
                blocks_json,
                figures_json,
                method_pages_json,
                analysis_json,
                analysis_provider,
                analysis_model,
                created_at,
                now,
            ),
        )
        conn.commit()
    rec = get_paper(paper_id, db_path=db_path)
    assert rec is not None
    return rec


def save_partial_analysis(
    paper_id: str,
    partial_data: dict[str, Any],
    *,
    provider: str,
    model: str,
    title: str | None = None,
    status: str = "partial",
    db_path: Path | None = None,
) -> None:
    now = utc_now_iso()
    partial_json = json.dumps(partial_data, ensure_ascii=False)
    with _connect(db_path) as conn:
        if title:
            conn.execute(
                """
                UPDATE papers
                SET partial_json = ?, analysis_provider = ?, analysis_model = ?,
                    title = ?, status = ?, updated_at = ?
                WHERE id = ?
                """,
                (partial_json, provider, model, title, status, now, paper_id),
            )
        else:
            conn.execute(
                """
                UPDATE papers
                SET partial_json = ?, analysis_provider = ?, analysis_model = ?,
                    status = ?, updated_at = ?
                WHERE id = ?
                """,
                (partial_json, provider, model, status, now, paper_id),
            )
        conn.commit()


def clear_partial_analysis(paper_id: str, db_path: Path | None = None) -> None:
    now = utc_now_iso()
    with _connect(db_path) as conn:
        conn.execute(
            "UPDATE papers SET partial_json = NULL, updated_at = ? WHERE id = ?",
            (now, paper_id),
        )
        conn.commit()


def save_analysis(
    paper_id: str,
    analysis: dict[str, Any],
    *,
    title: str | None = None,
    status: str = "analyzed",
    provider: str | None = None,
    model: str | None = None,
    db_path: Path | None = None,
) -> None:
    now = utc_now_iso()
    analysis_json = json.dumps(analysis, ensure_ascii=False)
    if isinstance(analysis.get("usage_stats"), dict):
        provider = provider or analysis["usage_stats"].get("provider")
        model = model or analysis["usage_stats"].get("model")

    with _connect(db_path) as conn:
        if title:
            conn.execute(
                """
                UPDATE papers
                SET analysis_json = ?, partial_json = NULL, title = ?, status = ?,
                    analysis_provider = COALESCE(?, analysis_provider),
                    analysis_model = COALESCE(?, analysis_model),
                    updated_at = ?
                WHERE id = ?
                """,
                (analysis_json, title, status, provider, model, now, paper_id),
            )
        else:
            conn.execute(
                """
                UPDATE papers
                SET analysis_json = ?, partial_json = NULL, status = ?,
                    analysis_provider = COALESCE(?, analysis_provider),
                    analysis_model = COALESCE(?, analysis_model),
                    updated_at = ?
                WHERE id = ?
                """,
                (analysis_json, status, provider, model, now, paper_id),
            )
        conn.commit()


def update_status(paper_id: str, status: str, db_path: Path | None = None) -> None:
    now = utc_now_iso()
    with _connect(db_path) as conn:
        conn.execute(
            "UPDATE papers SET status = ?, updated_at = ? WHERE id = ?",
            (status, now, paper_id),
        )
        conn.commit()


def delete_paper(paper_id: str, db_path: Path | None = None) -> dict[str, Any] | None:
    existing = get_paper(paper_id, db_path=db_path)
    if existing is None:
        return None
    with _connect(db_path) as conn:
        conn.execute("DELETE FROM papers WHERE id = ?", (paper_id,))
        conn.commit()
    return existing
