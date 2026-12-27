from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from backend.config import ensure_data_dirs, get_data_dir, get_db_path, get_pdfs_dir


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def to_relative_pdf_path(paper_id: str) -> str:
    """Canonical portable relative PDF path under the active data directory."""
    return f"pdfs/{paper_id}.pdf"


def resolve_pdf_path(stored_pdf_path: str | None, paper_id: str) -> Path:
    """Resolve stored relative or legacy absolute pdf_path, falling back to get_pdfs_dir()/{paper_id}.pdf."""
    fallback = get_pdfs_dir() / f"{paper_id}.pdf"
    raw = (stored_pdf_path or "").strip()
    if raw:
        candidate = Path(raw)
        if candidate.is_absolute():
            if candidate.exists():
                return candidate
        else:
            rel_candidate = get_data_dir() / candidate
            if rel_candidate.exists():
                return rel_candidate
    return fallback


def _connect(db_path: Path | None = None) -> sqlite3.Connection:
    ensure_data_dirs()
    path = db_path or get_db_path()
    conn = sqlite3.connect(str(path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def _extract_meta_columns(payload: dict[str, Any] | None) -> tuple[str | None, str | None, str | None]:
    if not isinstance(payload, dict):
        return None, None, None
    meta = payload.get("paper_meta")
    if not isinstance(meta, dict):
        return None, None, None
    domain = str(meta.get("domain") or "").strip() or "ai_cs"
    domain_preset = str(meta.get("domain_preset") or "").strip() or "auto"
    paper_type = str(meta.get("paper_type") or "").strip() or None
    return domain, domain_preset, paper_type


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
                domain TEXT,
                domain_preset TEXT,
                paper_type TEXT,
                source_type TEXT,
                source_id TEXT,
                source_url TEXT,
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
        if "domain" not in cols:
            conn.execute("ALTER TABLE papers ADD COLUMN domain TEXT")
        if "domain_preset" not in cols:
            conn.execute("ALTER TABLE papers ADD COLUMN domain_preset TEXT")
        if "paper_type" not in cols:
            conn.execute("ALTER TABLE papers ADD COLUMN paper_type TEXT")
        if "source_type" not in cols:
            conn.execute("ALTER TABLE papers ADD COLUMN source_type TEXT")
        if "source_id" not in cols:
            conn.execute("ALTER TABLE papers ADD COLUMN source_id TEXT")
        if "source_url" not in cols:
            conn.execute("ALTER TABLE papers ADD COLUMN source_url TEXT")

        # Backfill migrated legacy rows where analysis_json or arxiv_id already existed
        legacy_rows = conn.execute(
            """
            SELECT id, arxiv_id, domain, domain_preset, paper_type, source_type, source_id, source_url,
                   analysis_json, partial_json
            FROM papers
            WHERE (analysis_json IS NOT NULL AND (domain IS NULL OR paper_type IS NULL))
               OR (partial_json IS NOT NULL AND domain IS NULL)
               OR (arxiv_id IS NOT NULL AND arxiv_id != '' AND source_type IS NULL)
            """
        ).fetchall()
        for r in legacy_rows:
            dom = r["domain"]
            dom_preset = r["domain_preset"]
            ptype = r["paper_type"]
            src_type = r["source_type"]
            src_id = r["source_id"]
            src_url = r["source_url"]

            if r["analysis_json"]:
                try:
                    a_dom, a_preset, a_ptype = _extract_meta_columns(json.loads(r["analysis_json"]))
                    dom = dom or a_dom
                    dom_preset = dom_preset or a_preset
                    ptype = ptype or a_ptype
                except Exception:
                    pass
            elif r["partial_json"]:
                try:
                    p_dom, p_preset, p_ptype = _extract_meta_columns(json.loads(r["partial_json"]))
                    dom = dom or p_dom
                    dom_preset = dom_preset or p_preset
                    ptype = ptype or p_ptype
                except Exception:
                    pass

            if r["arxiv_id"] and not src_type:
                src_type = "arxiv"
                src_id = r["arxiv_id"]
                src_url = f"https://arxiv.org/abs/{r['arxiv_id']}"

            conn.execute(
                """
                UPDATE papers
                SET domain = ?, domain_preset = ?, paper_type = ?,
                    source_type = ?, source_id = ?, source_url = ?
                WHERE id = ?
                """,
                (dom, dom_preset, ptype, src_type, src_id, src_url, r["id"]),
            )
        conn.commit()


def _row_to_record(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    keys = set(row.keys())
    partial_raw = row["partial_json"] if "partial_json" in keys else None
    partial_data = json.loads(partial_raw) if partial_raw else None
    analysis_data = json.loads(row["analysis_json"]) if row["analysis_json"] else None

    domain = row["domain"] if "domain" in keys else None
    domain_preset = row["domain_preset"] if "domain_preset" in keys else None
    paper_type = row["paper_type"] if "paper_type" in keys else None
    source_type = row["source_type"] if "source_type" in keys else None
    source_id = row["source_id"] if "source_id" in keys else None
    source_url = row["source_url"] if "source_url" in keys else None

    if analysis_data is not None and (domain is None or paper_type is None):
        a_dom, a_preset, a_ptype = _extract_meta_columns(analysis_data)
        domain = domain or a_dom
        domain_preset = domain_preset or a_preset
        paper_type = paper_type or a_ptype
    elif partial_data is not None and (domain is None or paper_type is None):
        p_dom, p_preset, p_ptype = _extract_meta_columns(partial_data)
        domain = domain or p_dom
        domain_preset = domain_preset or p_preset
        paper_type = paper_type or p_ptype

    if row["arxiv_id"] and not source_type:
        source_type = "arxiv"
        source_id = source_id or row["arxiv_id"]
        source_url = source_url or f"https://arxiv.org/abs/{row['arxiv_id']}"

    return {
        "id": row["id"],
        "sha256": row["sha256"],
        "title": row["title"],
        "filename": row["filename"],
        "arxiv_id": row["arxiv_id"],
        "domain": domain,
        "domain_preset": domain_preset,
        "paper_type": paper_type,
        "source_type": source_type,
        "source_id": source_id,
        "source_url": source_url,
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
        "analysis": analysis_data,
        "partial": partial_data,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_papers(db_path: Path | None = None) -> list[dict[str, Any]]:
    with _connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT
                id, title, filename, arxiv_id,
                domain, domain_preset, paper_type,
                source_type, source_id, source_url,
                page_count, status, is_scanned,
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
        if item.get("arxiv_id") and not item.get("source_type"):
            item["source_type"] = "arxiv"
            item["source_id"] = item.get("source_id") or item["arxiv_id"]
            item["source_url"] = item.get("source_url") or f"https://arxiv.org/abs/{item['arxiv_id']}"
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
    domain: str | None = None,
    domain_preset: str | None = None,
    paper_type: str | None = None,
    source_type: str | None = None,
    source_id: str | None = None,
    source_url: str | None = None,
    db_path: Path | None = None,
) -> dict[str, Any]:
    now = utc_now_iso()
    blocks_json = json.dumps(blocks, ensure_ascii=False)
    figures_json = json.dumps(figures, ensure_ascii=False)
    method_pages_json = json.dumps(method_pages, ensure_ascii=False)
    analysis_json = json.dumps(analysis, ensure_ascii=False) if analysis is not None else None
    is_scanned_int = 1 if is_scanned else 0

    if analysis is not None:
        if isinstance(analysis.get("usage_stats"), dict):
            analysis_provider = analysis_provider or analysis["usage_stats"].get("provider")
            analysis_model = analysis_model or analysis["usage_stats"].get("model")
        a_dom, a_preset, a_ptype = _extract_meta_columns(analysis)
        domain = domain or a_dom
        domain_preset = domain_preset or a_preset
        paper_type = paper_type or a_ptype

    if arxiv_id and not source_type:
        source_type = "arxiv"
        source_id = source_id or arxiv_id
        source_url = source_url or f"https://arxiv.org/abs/{arxiv_id}"

    with _connect(db_path) as conn:
        existing = conn.execute("SELECT created_at FROM papers WHERE id = ?", (paper_id,)).fetchone()
        created_at = existing["created_at"] if existing else now
        conn.execute(
            """
            INSERT INTO papers (
                id, sha256, title, filename, arxiv_id,
                domain, domain_preset, paper_type,
                source_type, source_id, source_url,
                page_count, status, is_scanned,
                pdf_path, blocks_json, figures_json, method_pages_json, analysis_json,
                analysis_provider, analysis_model,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                sha256 = excluded.sha256,
                title = excluded.title,
                filename = excluded.filename,
                arxiv_id = COALESCE(excluded.arxiv_id, papers.arxiv_id),
                domain = COALESCE(excluded.domain, papers.domain),
                domain_preset = COALESCE(excluded.domain_preset, papers.domain_preset),
                paper_type = COALESCE(excluded.paper_type, papers.paper_type),
                source_type = COALESCE(excluded.source_type, papers.source_type),
                source_id = COALESCE(excluded.source_id, papers.source_id),
                source_url = COALESCE(excluded.source_url, papers.source_url),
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
                domain,
                domain_preset,
                paper_type,
                source_type,
                source_id,
                source_url,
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
    domain: str | None = None,
    domain_preset: str | None = None,
    paper_type: str | None = None,
    db_path: Path | None = None,
) -> None:
    now = utc_now_iso()
    partial_json = json.dumps(partial_data, ensure_ascii=False)
    p_dom, p_preset, p_ptype = _extract_meta_columns(partial_data)
    domain = domain or p_dom
    domain_preset = domain_preset or partial_data.get("domain_preset") or p_preset
    paper_type = paper_type or p_ptype

    with _connect(db_path) as conn:
        if title:
            conn.execute(
                """
                UPDATE papers
                SET partial_json = ?, analysis_provider = ?, analysis_model = ?,
                    domain = COALESCE(?, domain),
                    domain_preset = COALESCE(?, domain_preset),
                    paper_type = COALESCE(?, paper_type),
                    title = ?, status = ?, updated_at = ?
                WHERE id = ?
                """,
                (partial_json, provider, model, domain, domain_preset, paper_type, title, status, now, paper_id),
            )
        else:
            conn.execute(
                """
                UPDATE papers
                SET partial_json = ?, analysis_provider = ?, analysis_model = ?,
                    domain = COALESCE(?, domain),
                    domain_preset = COALESCE(?, domain_preset),
                    paper_type = COALESCE(?, paper_type),
                    status = ?, updated_at = ?
                WHERE id = ?
                """,
                (partial_json, provider, model, domain, domain_preset, paper_type, status, now, paper_id),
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
    domain: str | None = None,
    domain_preset: str | None = None,
    paper_type: str | None = None,
    db_path: Path | None = None,
) -> None:
    now = utc_now_iso()
    analysis_json = json.dumps(analysis, ensure_ascii=False)
    if isinstance(analysis.get("usage_stats"), dict):
        provider = provider or analysis["usage_stats"].get("provider")
        model = model or analysis["usage_stats"].get("model")

    a_dom, a_preset, a_ptype = _extract_meta_columns(analysis)
    domain = domain or a_dom
    domain_preset = domain_preset or a_preset
    paper_type = paper_type or a_ptype

    with _connect(db_path) as conn:
        if title:
            conn.execute(
                """
                UPDATE papers
                SET analysis_json = ?, partial_json = NULL, title = ?, status = ?,
                    domain = COALESCE(?, domain),
                    domain_preset = COALESCE(?, domain_preset),
                    paper_type = COALESCE(?, paper_type),
                    analysis_provider = COALESCE(?, analysis_provider),
                    analysis_model = COALESCE(?, analysis_model),
                    updated_at = ?
                WHERE id = ?
                """,
                (analysis_json, title, status, domain, domain_preset, paper_type, provider, model, now, paper_id),
            )
        else:
            conn.execute(
                """
                UPDATE papers
                SET analysis_json = ?, partial_json = NULL, status = ?,
                    domain = COALESCE(?, domain),
                    domain_preset = COALESCE(?, domain_preset),
                    paper_type = COALESCE(?, paper_type),
                    analysis_provider = COALESCE(?, analysis_provider),
                    analysis_model = COALESCE(?, analysis_model),
                    updated_at = ?
                WHERE id = ?
                """,
                (analysis_json, status, domain, domain_preset, paper_type, provider, model, now, paper_id),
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
