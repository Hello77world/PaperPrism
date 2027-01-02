from __future__ import annotations

import json
import math
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from backend.config import ensure_data_dirs, get_data_dir, get_db_path, get_pdfs_dir

_CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]")


def sanitize_tags(tags: list[str] | None, *, max_tags: int = 20, max_len: int = 32) -> list[str]:
    """Normalize user tags: strip whitespace, drop empties, truncate length, deduplicate case-insensitively."""
    if not tags:
        return []
    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in tags:
        s = re.sub(r"\s+", " ", str(raw or "")).strip()
        if not s:
            continue
        if len(s) > max_len:
            s = s[:max_len].strip()
        if not s:
            continue
        key = s.lower()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(s)
        if len(cleaned) >= max_tags:
            break
    return cleaned


def _default_interaction_usage() -> dict[str, Any]:
    return {
        "calls": 0,
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "reasoning_tokens": 0,
        "cached_tokens": 0,
        "total_tokens": 0,
        "last_provider": None,
        "last_model": None,
        "chat_calls": 0,
        "explain_calls": 0,
        "graph_edit_calls": 0,
        "revision_calls": 0,
    }


def _parse_interaction_usage_json(raw: Any) -> dict[str, Any]:
    base = _default_interaction_usage()
    if isinstance(raw, str) and raw.strip():
        try:
            raw = json.loads(raw)
        except Exception:
            raw = {}
    if not isinstance(raw, dict):
        return base
    for key in (
        "calls",
        "prompt_tokens",
        "completion_tokens",
        "reasoning_tokens",
        "cached_tokens",
        "total_tokens",
        "chat_calls",
        "explain_calls",
        "graph_edit_calls",
        "revision_calls",
    ):
        try:
            base[key] = max(0, int(raw.get(key) or 0))
        except (TypeError, ValueError):
            base[key] = 0
    base["last_provider"] = str(raw.get("last_provider")).strip() if raw.get("last_provider") else None
    base["last_model"] = str(raw.get("last_model")).strip() if raw.get("last_model") else None
    return base


def _parse_tags_json(raw: Any) -> list[str]:
    if isinstance(raw, list):
        return sanitize_tags(raw)
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return sanitize_tags(parsed)
    except Exception:
        pass
    return []


def _parse_revision_history_json(raw: Any) -> list[dict[str, Any]]:
    if isinstance(raw, str) and raw.strip():
        try:
            raw = json.loads(raw)
        except Exception:
            return []
    if not isinstance(raw, list):
        return []
    return [item for item in raw if isinstance(item, dict) and isinstance(item.get("analysis"), dict)]


def estimate_doc_tokens_from_blocks(
    blocks: dict[str, Any] | None,
    *,
    page_count: int = 1,
    is_scanned: bool = False,
) -> int:
    """Fast deterministic token estimate for stored document content (CJK + Latin + scanned page images)."""
    cjk_chars = 0
    other_chars = 0
    if isinstance(blocks, dict):
        for b in blocks.values():
            if not isinstance(b, dict):
                continue
            txt = str(b.get("text") or "")
            if not txt:
                continue
            cjk = len(_CJK_RE.findall(txt))
            cjk_chars += cjk
            other_chars += max(0, len(txt) - cjk)
    text_tokens = int(math.ceil(cjk_chars * 0.72 + other_chars / 3.8))
    if is_scanned:
        scan_pages = min(max(int(page_count or 1), 1), 10)
        return max(text_tokens, scan_pages * 1200)
    return text_tokens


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


@contextmanager
def _connect(db_path: Path | None = None) -> Iterator[sqlite3.Connection]:
    """Open a short-lived WAL/busy_timeout SQLite connection and always close it on exit."""
    ensure_data_dirs()
    path = db_path or get_db_path()
    conn = sqlite3.connect(str(path), timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA busy_timeout = 30000")
        conn.execute("PRAGMA synchronous = NORMAL")
        yield conn
        conn.commit()
    except Exception:
        try:
            conn.rollback()
        except sqlite3.Error:
            pass
        raise
    finally:
        conn.close()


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


CURRENT_SCHEMA_VERSION = 2

_FTS_TABLE_NAMES: tuple[str, ...] = (
    "papers_meta_fts",
    "paper_blocks_fts",
    "paper_annotations_fts",
    "paper_terms_fts",
)


def _create_base_tables(conn: sqlite3.Connection) -> None:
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
            previous_paper_type TEXT,
            source_type TEXT,
            source_id TEXT,
            source_url TEXT,
            folder_id TEXT,
            page_count INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'parsed',
            tags_json TEXT NOT NULL DEFAULT '[]',
            is_favorite INTEGER NOT NULL DEFAULT 0,
            is_scanned INTEGER NOT NULL DEFAULT 0,
            estimated_tokens INTEGER NOT NULL DEFAULT 0,
            pdf_path TEXT NOT NULL,
            blocks_json TEXT NOT NULL,
            figures_json TEXT NOT NULL,
            method_pages_json TEXT NOT NULL DEFAULT '[]',
            analysis_json TEXT,
            partial_json TEXT,
            analysis_provider TEXT,
            analysis_model TEXT,
            interaction_usage_json TEXT NOT NULL DEFAULT '{}',
            revision_history_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS paper_chat_sessions (
            id TEXT PRIMARY KEY,
            paper_id TEXT NOT NULL,
            title TEXT NOT NULL,
            messages_json TEXT NOT NULL DEFAULT '[]',
            prompt_tokens INTEGER NOT NULL DEFAULT 0,
            completion_tokens INTEGER NOT NULL DEFAULT 0,
            total_tokens INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_paper_chat_sessions_paper_updated
        ON paper_chat_sessions (paper_id, updated_at DESC)
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS paper_annotations (
            id TEXT PRIMARY KEY,
            paper_id TEXT NOT NULL,
            page INTEGER NOT NULL,
            quote TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '',
            color TEXT NOT NULL DEFAULT 'yellow',
            kind TEXT NOT NULL DEFAULT 'note',
            rects_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_paper_annotations_paper_page
        ON paper_annotations (paper_id, page ASC, created_at ASC)
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS paper_folders (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            color TEXT NOT NULL DEFAULT 'slate',
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )


def _create_fts_tables(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS papers_meta_fts USING fts5(
            paper_id UNINDEXED,
            title,
            authors,
            filename,
            id_text,
            tags,
            tokenize='trigram'
        )
        """
    )
    conn.execute(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS paper_blocks_fts USING fts5(
            paper_id UNINDEXED,
            block_id UNINDEXED,
            page UNINDEXED,
            text,
            tokenize='trigram'
        )
        """
    )
    conn.execute(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS paper_annotations_fts USING fts5(
            annotation_id UNINDEXED,
            paper_id UNINDEXED,
            page UNINDEXED,
            quote,
            note,
            tokenize='trigram'
        )
        """
    )
    conn.execute(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS paper_terms_fts USING fts5(
            paper_id UNINDEXED,
            term_id UNINDEXED,
            anchor_id UNINDEXED,
            page UNINDEXED,
            term,
            plain_meaning,
            context_meaning,
            quote,
            tokenize='trigram'
        )
        """
    )


def _fts_tables_exist(conn: sqlite3.Connection) -> bool:
    rows = conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?, ?, ?)",
        _FTS_TABLE_NAMES,
    ).fetchall()
    return len(rows) == len(_FTS_TABLE_NAMES)


def _sync_paper_meta_fts_from_row(conn: sqlite3.Connection, row: sqlite3.Row) -> None:
    paper_id = str(row["id"])
    title = str(row["title"] or row["filename"] or paper_id)
    filename = str(row["filename"] or "")
    arxiv_id = str(row["arxiv_id"] or "")
    source_id = str(row["source_id"] or "")
    id_text = source_id or arxiv_id
    tags = _parse_tags_json(row["tags_json"])
    tags_str = ", ".join(tags)

    authors = _extract_authors(_safe_load_json(row["analysis_json"]))
    if not authors:
        authors = _extract_authors(_safe_load_json(row["partial_json"]))
    authors_str = ", ".join(authors)

    conn.execute("DELETE FROM papers_meta_fts WHERE paper_id = ?", (paper_id,))
    conn.execute(
        """
        INSERT INTO papers_meta_fts (paper_id, title, authors, filename, id_text, tags)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (paper_id, title, authors_str, filename, id_text, tags_str),
    )


def _iter_block_entries(blocks_obj: Any) -> list[tuple[str, int, str]]:
    entries: list[tuple[str, int, str]] = []
    if isinstance(blocks_obj, dict):
        for key, blk in blocks_obj.items():
            if not isinstance(blk, dict):
                continue
            txt = str(blk.get("text") or "").strip()
            if not txt:
                continue
            try:
                page = max(1, int(blk.get("page") or 1))
            except (TypeError, ValueError):
                page = 1
            bid = str(blk.get("block_id") or key or "").strip()
            entries.append((bid, page, txt))
    elif isinstance(blocks_obj, list):
        for blk in blocks_obj:
            if not isinstance(blk, dict):
                continue
            txt = str(blk.get("text") or "").strip()
            if not txt:
                continue
            try:
                page = max(1, int(blk.get("page") or 1))
            except (TypeError, ValueError):
                page = 1
            bid = str(blk.get("block_id") or "").strip()
            entries.append((bid, page, txt))
    return entries


def _sync_paper_blocks_fts_values(conn: sqlite3.Connection, paper_id: str, blocks_obj: Any) -> None:
    conn.execute("DELETE FROM paper_blocks_fts WHERE paper_id = ?", (paper_id,))
    entries = _iter_block_entries(blocks_obj)
    if entries:
        conn.executemany(
            """
            INSERT INTO paper_blocks_fts (paper_id, block_id, page, text)
            VALUES (?, ?, ?, ?)
            """,
            [(paper_id, bid, page, txt) for bid, page, txt in entries],
        )


def _sync_paper_terms_fts_values(
    conn: sqlite3.Connection,
    paper_id: str,
    *,
    analysis_obj: Any,
    partial_obj: Any,
    blocks_obj: Any,
) -> None:
    conn.execute("DELETE FROM paper_terms_fts WHERE paper_id = ?", (paper_id,))
    glossary = _extract_glossary_items(analysis_obj)
    if not glossary:
        glossary = _extract_glossary_items(partial_obj)
    if not glossary:
        return

    block_pages = _build_block_page_map(blocks_obj)
    seen_terms: set[str] = set()
    rows_to_insert: list[tuple[Any, ...]] = []
    for item in glossary:
        term_name = str(item.get("term") or "").strip()
        plain = str(item.get("plain_meaning") or "").strip()
        context = str(item.get("context_meaning") or "").strip()
        quote = str(item.get("quote") or "").strip()
        if not (term_name or plain or context or quote):
            continue
        term_id = str(item.get("id") or "").strip()
        dedupe_key = (term_id or term_name).lower()
        if dedupe_key in seen_terms:
            continue
        seen_terms.add(dedupe_key)
        first_anchor = str(item.get("first_anchor") or "").strip()
        page = block_pages.get(first_anchor) if first_anchor else None
        rows_to_insert.append(
            (
                paper_id,
                term_id,
                first_anchor,
                "" if page is None else str(page),
                term_name,
                plain,
                context,
                quote,
            )
        )
    if rows_to_insert:
        conn.executemany(
            """
            INSERT INTO paper_terms_fts (
                paper_id, term_id, anchor_id, page,
                term, plain_meaning, context_meaning, quote
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            rows_to_insert,
        )


def _sync_paper_fts(
    conn: sqlite3.Connection,
    paper_id: str,
    *,
    sync_meta: bool = True,
    sync_blocks: bool = False,
    sync_terms: bool = False,
    blocks_obj: Any = None,
) -> None:
    cols = ["id", "title", "filename", "arxiv_id", "source_id", "tags_json", "analysis_json", "partial_json"]
    if (sync_blocks or sync_terms) and blocks_obj is None:
        cols.append("blocks_json")
    row = conn.execute(
        f"SELECT {', '.join(cols)} FROM papers WHERE id = ?",
        (paper_id,),
    ).fetchone()
    if row is None:
        _delete_paper_fts(conn, paper_id)
        return
    if sync_meta:
        _sync_paper_meta_fts_from_row(conn, row)
    resolved_blocks = blocks_obj
    if (sync_blocks or sync_terms) and resolved_blocks is None:
        resolved_blocks = _safe_load_json(row["blocks_json"])
    if sync_blocks:
        _sync_paper_blocks_fts_values(conn, paper_id, resolved_blocks)
    if sync_terms:
        _sync_paper_terms_fts_values(
            conn,
            paper_id,
            analysis_obj=_safe_load_json(row["analysis_json"]),
            partial_obj=_safe_load_json(row["partial_json"]),
            blocks_obj=resolved_blocks,
        )


def _sync_annotation_fts(
    conn: sqlite3.Connection,
    *,
    annotation_id: str,
    paper_id: str,
    page: int,
    quote: str,
    note: str,
) -> None:
    conn.execute("DELETE FROM paper_annotations_fts WHERE annotation_id = ?", (annotation_id,))
    conn.execute(
        """
        INSERT INTO paper_annotations_fts (annotation_id, paper_id, page, quote, note)
        VALUES (?, ?, ?, ?, ?)
        """,
        (annotation_id, paper_id, int(page), str(quote or ""), str(note or "")),
    )


def _delete_annotation_fts(conn: sqlite3.Connection, annotation_id: str) -> None:
    conn.execute("DELETE FROM paper_annotations_fts WHERE annotation_id = ?", (annotation_id,))


def _delete_paper_fts(conn: sqlite3.Connection, paper_id: str) -> None:
    conn.execute("DELETE FROM papers_meta_fts WHERE paper_id = ?", (paper_id,))
    conn.execute("DELETE FROM paper_blocks_fts WHERE paper_id = ?", (paper_id,))
    conn.execute("DELETE FROM paper_annotations_fts WHERE paper_id = ?", (paper_id,))
    conn.execute("DELETE FROM paper_terms_fts WHERE paper_id = ?", (paper_id,))


def _rebuild_all_fts_indexes(conn: sqlite3.Connection) -> None:
    conn.execute("DELETE FROM papers_meta_fts")
    conn.execute("DELETE FROM paper_blocks_fts")
    conn.execute("DELETE FROM paper_annotations_fts")
    conn.execute("DELETE FROM paper_terms_fts")

    paper_rows = conn.execute(
        """
        SELECT id, title, filename, arxiv_id, source_id, tags_json,
               blocks_json, analysis_json, partial_json
        FROM papers
        """
    ).fetchall()
    for row in paper_rows:
        pid = str(row["id"])
        _sync_paper_meta_fts_from_row(conn, row)
        blocks_obj = _safe_load_json(row["blocks_json"])
        _sync_paper_blocks_fts_values(conn, pid, blocks_obj)
        _sync_paper_terms_fts_values(
            conn,
            pid,
            analysis_obj=_safe_load_json(row["analysis_json"]),
            partial_obj=_safe_load_json(row["partial_json"]),
            blocks_obj=blocks_obj,
        )

    ann_rows = conn.execute(
        "SELECT id, paper_id, page, quote, note FROM paper_annotations"
    ).fetchall()
    if ann_rows:
        conn.executemany(
            """
            INSERT INTO paper_annotations_fts (annotation_id, paper_id, page, quote, note)
            VALUES (?, ?, ?, ?, ?)
            """,
            [
                (
                    str(r["id"]),
                    str(r["paper_id"]),
                    max(1, int(r["page"] or 1)),
                    str(r["quote"] or ""),
                    str(r["note"] or ""),
                )
                for r in ann_rows
            ],
        )


def _migrate_v0_to_v1(conn: sqlite3.Connection) -> None:
    """One-time legacy column additions and historical metadata backfill."""
    cols = {row["name"] for row in conn.execute("PRAGMA table_info(papers)").fetchall()}
    if "interaction_usage_json" not in cols:
        conn.execute("ALTER TABLE papers ADD COLUMN interaction_usage_json TEXT NOT NULL DEFAULT '{}'")
    if "revision_history_json" not in cols:
        conn.execute("ALTER TABLE papers ADD COLUMN revision_history_json TEXT NOT NULL DEFAULT '[]'")
    if "tags_json" not in cols:
        conn.execute("ALTER TABLE papers ADD COLUMN tags_json TEXT DEFAULT '[]'")
    if "is_favorite" not in cols:
        conn.execute("ALTER TABLE papers ADD COLUMN is_favorite INTEGER DEFAULT 0")
    if "is_scanned" not in cols:
        conn.execute("ALTER TABLE papers ADD COLUMN is_scanned INTEGER NOT NULL DEFAULT 0")
    if "estimated_tokens" not in cols:
        conn.execute("ALTER TABLE papers ADD COLUMN estimated_tokens INTEGER DEFAULT 0")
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
    if "previous_paper_type" not in cols:
        conn.execute("ALTER TABLE papers ADD COLUMN previous_paper_type TEXT")
    if "source_type" not in cols:
        conn.execute("ALTER TABLE papers ADD COLUMN source_type TEXT")
    if "source_id" not in cols:
        conn.execute("ALTER TABLE papers ADD COLUMN source_id TEXT")
    if "source_url" not in cols:
        conn.execute("ALTER TABLE papers ADD COLUMN source_url TEXT")
    if "folder_id" not in cols:
        conn.execute("ALTER TABLE papers ADD COLUMN folder_id TEXT")
    conn.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_papers_folder_id
        ON papers (folder_id)
        """
    )

    # Backfill migrated legacy rows where analysis_json, arxiv_id, or estimated_tokens need normalization
    legacy_rows = conn.execute(
        """
        SELECT id, arxiv_id, domain, domain_preset, paper_type, source_type, source_id, source_url,
               analysis_json, partial_json, blocks_json, page_count, is_scanned, estimated_tokens, tags_json, is_favorite
        FROM papers
        WHERE (analysis_json IS NOT NULL AND (domain IS NULL OR paper_type IS NULL))
           OR (partial_json IS NOT NULL AND domain IS NULL)
           OR (arxiv_id IS NOT NULL AND arxiv_id != '' AND source_type IS NULL)
           OR estimated_tokens IS NULL
           OR estimated_tokens = 0
           OR tags_json IS NULL
           OR is_favorite IS NULL
        """
    ).fetchall()
    for r in legacy_rows:
        dom = r["domain"]
        dom_preset = r["domain_preset"]
        ptype = r["paper_type"]
        src_type = r["source_type"]
        src_id = r["source_id"]
        src_url = r["source_url"]
        est_tokens = int(r["estimated_tokens"] or 0)
        tags_val = r["tags_json"] if r["tags_json"] is not None else "[]"
        fav_val = int(r["is_favorite"] or 0)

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

        if est_tokens <= 0:
            try:
                blk_dict = json.loads(r["blocks_json"]) if r["blocks_json"] else {}
                est_tokens = estimate_doc_tokens_from_blocks(
                    blk_dict,
                    page_count=int(r["page_count"] or 1),
                    is_scanned=bool(r["is_scanned"]),
                )
            except Exception:
                est_tokens = 0

        conn.execute(
            """
            UPDATE papers
            SET domain = ?, domain_preset = ?, paper_type = ?,
                source_type = ?, source_id = ?, source_url = ?,
                estimated_tokens = ?, tags_json = ?, is_favorite = ?
            WHERE id = ?
            """,
            (dom, dom_preset, ptype, src_type, src_id, src_url, est_tokens, tags_val, fav_val, r["id"]),
        )


def _migrate_v1_to_v2(conn: sqlite3.Connection) -> None:
    """Create SQLite FTS5 trigram search tables and backfill existing papers/annotations."""
    _create_fts_tables(conn)
    _rebuild_all_fts_indexes(conn)


def get_schema_version(db_path: Path | None = None) -> int:
    with _connect(db_path) as conn:
        row = conn.execute("PRAGMA user_version").fetchone()
        return int(row[0]) if row else 0


def init_db(db_path: Path | None = None) -> None:
    with _connect(db_path) as conn:
        try:
            conn.execute("PRAGMA journal_mode = WAL")
        except sqlite3.Error:
            pass
        _create_base_tables(conn)
        version_row = conn.execute("PRAGMA user_version").fetchone()
        schema_version = int(version_row[0]) if version_row else 0

        if schema_version < 1:
            _migrate_v0_to_v1(conn)
            conn.execute("PRAGMA user_version = 1")
            schema_version = 1

        if schema_version < 2:
            _migrate_v1_to_v2(conn)
            conn.execute("PRAGMA user_version = 2")
            schema_version = 2
        elif not _fts_tables_exist(conn):
            _create_fts_tables(conn)
            _rebuild_all_fts_indexes(conn)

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
        "tags": _parse_tags_json(row["tags_json"]) if "tags_json" in keys else [],
        "folder_id": row["folder_id"] if "folder_id" in keys else None,
        "is_favorite": bool(row["is_favorite"]) if "is_favorite" in keys else False,
        "is_scanned": bool(row["is_scanned"]) if "is_scanned" in keys else False,
        "estimated_tokens": int(row["estimated_tokens"] or 0) if "estimated_tokens" in keys else 0,
        "has_partial": partial_data is not None,
        "last_provider": row["analysis_provider"] if "analysis_provider" in keys else None,
        "last_model": row["analysis_model"] if "analysis_model" in keys else None,
        "pdf_path": row["pdf_path"],
        "blocks": json.loads(row["blocks_json"]) if row["blocks_json"] else {},
        "figures": json.loads(row["figures_json"]) if row["figures_json"] else [],
        "method_pages": json.loads(row["method_pages_json"]) if row["method_pages_json"] else [],
        "analysis": analysis_data,
        "partial": partial_data,
        "interaction_usage": _parse_interaction_usage_json(
            row["interaction_usage_json"] if "interaction_usage_json" in keys else None
        ),
        "revision_history": (
            rev_hist := _parse_revision_history_json(
                row["revision_history_json"] if "revision_history_json" in keys else None
            )
        ),
        "can_undo": len(rev_hist) > 0,
        "revision_history_count": len(rev_hist),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_papers(
    *,
    favorite: bool | None = None,
    tag: str | None = None,
    db_path: Path | None = None,
) -> list[dict[str, Any]]:
    with _connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT
                id, title, filename, arxiv_id,
                domain, domain_preset, paper_type,
                source_type, source_id, source_url,
                folder_id,
                page_count, status, tags_json, is_favorite, is_scanned, estimated_tokens,
                CASE WHEN partial_json IS NOT NULL AND partial_json != '' THEN 1 ELSE 0 END AS has_partial,
                analysis_provider AS last_provider,
                analysis_model AS last_model,
                created_at, updated_at
            FROM papers
            ORDER BY updated_at DESC
            """
        ).fetchall()
    out: list[dict[str, Any]] = []
    tag_filter = (tag or "").strip().lower()
    for r in rows:
        item = dict(r)
        tags = _parse_tags_json(item.pop("tags_json", "[]"))
        is_fav = bool(item.get("is_favorite", 0))
        item["tags"] = tags
        item["is_favorite"] = is_fav
        item["is_scanned"] = bool(item.get("is_scanned", 0))
        item["estimated_tokens"] = int(item.get("estimated_tokens") or 0)
        item["has_partial"] = bool(item.get("has_partial", 0))
        if item.get("arxiv_id") and not item.get("source_type"):
            item["source_type"] = "arxiv"
            item["source_id"] = item.get("source_id") or item["arxiv_id"]
            item["source_url"] = item.get("source_url") or f"https://arxiv.org/abs/{item['arxiv_id']}"
        if favorite is not None and is_fav != favorite:
            continue
        if tag_filter and not any(t.lower() == tag_filter for t in tags):
            continue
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
    estimated_tokens: int | None = None,
    tags: list[str] | None = None,
    is_favorite: bool | None = None,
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
    if estimated_tokens is None:
        estimated_tokens = estimate_doc_tokens_from_blocks(
            blocks,
            page_count=page_count,
            is_scanned=is_scanned,
        )
    tags_json_val = json.dumps(sanitize_tags(tags), ensure_ascii=False) if tags is not None else None
    is_fav_val = (1 if is_favorite else 0) if is_favorite is not None else None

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
        existing = conn.execute("SELECT created_at, tags_json, is_favorite FROM papers WHERE id = ?", (paper_id,)).fetchone()
        created_at = existing["created_at"] if existing else now
        effective_tags_json = (
            tags_json_val
            if tags_json_val is not None
            else (existing["tags_json"] if existing and existing["tags_json"] is not None else "[]")
        )
        effective_is_fav = (
            is_fav_val
            if is_fav_val is not None
            else (int(existing["is_favorite"] or 0) if existing else 0)
        )
        conn.execute(
            """
            INSERT INTO papers (
                id, sha256, title, filename, arxiv_id,
                domain, domain_preset, paper_type,
                source_type, source_id, source_url,
                page_count, status, tags_json, is_favorite, is_scanned, estimated_tokens,
                pdf_path, blocks_json, figures_json, method_pages_json, analysis_json,
                analysis_provider, analysis_model,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                tags_json = excluded.tags_json,
                is_favorite = excluded.is_favorite,
                is_scanned = excluded.is_scanned,
                estimated_tokens = excluded.estimated_tokens,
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
                effective_tags_json,
                effective_is_fav,
                is_scanned_int,
                int(estimated_tokens),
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
        _sync_paper_fts(
            conn,
            paper_id,
            sync_meta=True,
            sync_blocks=True,
            sync_terms=True,
            blocks_obj=blocks,
        )
        conn.commit()
    rec = get_paper(paper_id, db_path=db_path)
    assert rec is not None
    return rec


def update_paper_user_meta(
    paper_id: str,
    *,
    tags: list[str] | None = None,
    is_favorite: bool | None = None,
    folder_id: str | None = None,
    update_folder: bool = False,
    db_path: Path | None = None,
) -> dict[str, Any] | None:
    """Update user-managed library metadata (custom tags, favorite flag, and optional folder) for a paper."""
    existing = get_paper(paper_id, db_path=db_path)
    if existing is None:
        return None
    new_tags = sanitize_tags(tags) if tags is not None else existing.get("tags", [])
    new_fav = bool(is_favorite) if is_favorite is not None else bool(existing.get("is_favorite", False))
    new_folder_id = folder_id if update_folder else existing.get("folder_id")
    now = utc_now_iso()
    with _connect(db_path) as conn:
        conn.execute(
            """
            UPDATE papers
            SET tags_json = ?, is_favorite = ?, folder_id = ?, updated_at = ?
            WHERE id = ?
            """,
            (json.dumps(new_tags, ensure_ascii=False), 1 if new_fav else 0, new_folder_id, now, paper_id),
        )
        _sync_paper_fts(conn, paper_id, sync_meta=True, sync_blocks=False, sync_terms=False)
        conn.commit()
    return get_paper(paper_id, db_path=db_path)


def batch_assign_papers_folder(
    paper_ids: list[str],
    folder_id: str | None,
    *,
    db_path: Path | None = None,
) -> int:
    """Assign (or clear) folder_id for multiple papers at once and return the number of updated rows."""
    cleaned_ids: list[str] = []
    seen: set[str] = set()
    for pid in paper_ids or []:
        s = str(pid or "").strip()
        if s and s not in seen:
            seen.add(s)
            cleaned_ids.append(s)
    if not cleaned_ids:
        return 0
    now = utc_now_iso()
    placeholders = ",".join("?" for _ in cleaned_ids)
    with _connect(db_path) as conn:
        cur = conn.execute(
            f"UPDATE papers SET folder_id = ?, updated_at = ? WHERE id IN ({placeholders})",
            (folder_id, now, *cleaned_ids),
        )
        conn.commit()
        return int(cur.rowcount or 0)


def _normalize_folder_color(color: str | None) -> str:
    raw = re.sub(r"[^a-z0-9_-]", "", str(color or "").strip().lower())
    return raw[:24] if raw else "slate"


def _folder_row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    keys = set(row.keys())
    return {
        "id": row["id"],
        "name": row["name"],
        "color": _normalize_folder_color(row["color"]),
        "sort_order": int(row["sort_order"] or 0),
        "paper_count": int(row["paper_count"] or 0) if "paper_count" in keys else 0,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_folders(db_path: Path | None = None) -> list[dict[str, Any]]:
    with _connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT f.*, COUNT(p.id) AS paper_count
            FROM paper_folders f
            LEFT JOIN papers p ON p.folder_id = f.id
            GROUP BY f.id
            ORDER BY f.sort_order ASC, f.created_at ASC
            """
        ).fetchall()
    return [d for r in rows if (d := _folder_row_to_dict(r)) is not None]


def get_folder(folder_id: str, db_path: Path | None = None) -> dict[str, Any] | None:
    with _connect(db_path) as conn:
        row = conn.execute(
            """
            SELECT f.*, COUNT(p.id) AS paper_count
            FROM paper_folders f
            LEFT JOIN papers p ON p.folder_id = f.id
            WHERE f.id = ?
            GROUP BY f.id
            """,
            (folder_id,),
        ).fetchone()
    return _folder_row_to_dict(row)


def create_folder(
    *,
    name: str,
    color: str = "slate",
    sort_order: int | None = None,
    folder_id: str | None = None,
    db_path: Path | None = None,
) -> dict[str, Any]:
    clean_name = re.sub(r"\s+", " ", str(name or "")).strip()[:60]
    if not clean_name:
        raise ValueError("文件夹名称不能为空。")
    clean_color = _normalize_folder_color(color)
    fid = (folder_id or "").strip() or str(uuid.uuid4())
    now = utc_now_iso()
    with _connect(db_path) as conn:
        if sort_order is None:
            row = conn.execute("SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM paper_folders").fetchone()
            effective_order = int(row["next_order"]) if row else 0
        else:
            effective_order = int(sort_order)
        conn.execute(
            """
            INSERT INTO paper_folders (id, name, color, sort_order, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (fid, clean_name, clean_color, effective_order, now, now),
        )
        conn.commit()
    return get_folder(fid, db_path=db_path)  # type: ignore[return-value]


def update_folder(
    folder_id: str,
    *,
    name: str | None = None,
    color: str | None = None,
    sort_order: int | None = None,
    db_path: Path | None = None,
) -> dict[str, Any] | None:
    existing = get_folder(folder_id, db_path=db_path)
    if existing is None:
        return None
    if name is not None:
        new_name = re.sub(r"\s+", " ", str(name)).strip()[:60]
        if not new_name:
            raise ValueError("文件夹名称不能为空。")
    else:
        new_name = existing["name"]
    new_color = _normalize_folder_color(color) if color is not None else existing["color"]
    new_order = int(sort_order) if sort_order is not None else int(existing["sort_order"])
    now = utc_now_iso()
    with _connect(db_path) as conn:
        conn.execute(
            """
            UPDATE paper_folders
            SET name = ?, color = ?, sort_order = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_name, new_color, new_order, now, folder_id),
        )
        conn.commit()
    return get_folder(folder_id, db_path=db_path)


def delete_folder(folder_id: str, db_path: Path | None = None) -> bool:
    """Safely delete a folder by unfiling all papers in it first (folder_id = NULL); never delete papers."""
    with _connect(db_path) as conn:
        exists = conn.execute("SELECT 1 FROM paper_folders WHERE id = ?", (folder_id,)).fetchone()
        if exists is None:
            return False
        conn.execute("UPDATE papers SET folder_id = NULL WHERE folder_id = ?", (folder_id,))
        cur = conn.execute("DELETE FROM paper_folders WHERE id = ?", (folder_id,))
        conn.commit()
        return cur.rowcount > 0


def update_paper_survey_mode(
    paper_id: str,
    *,
    survey_mode: bool,
    fallback_paper_type: str = "architecture",
    db_path: Path | None = None,
) -> dict[str, Any] | None:
    """Atomically toggle Survey Mode (paper_type='review_survey') while remembering the prior non-survey type."""
    now = utc_now_iso()
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT paper_type, previous_paper_type, analysis_json, partial_json FROM papers WHERE id = ?",
            (paper_id,),
        ).fetchone()
        if row is None:
            return None

        analysis = json.loads(row["analysis_json"]) if row["analysis_json"] else None
        partial = json.loads(row["partial_json"]) if row["partial_json"] else None

        current_type = str(
            (analysis.get("paper_meta", {}).get("paper_type") if isinstance(analysis, dict) and isinstance(analysis.get("paper_meta"), dict) else None)
            or row["paper_type"]
            or ""
        ).strip()
        prev_type = str(row["previous_paper_type"] or "").strip()

        if survey_mode:
            if current_type and current_type.lower() != "review_survey":
                prev_type = current_type
            new_type = "review_survey"
        else:
            if prev_type and prev_type.lower() != "review_survey":
                new_type = prev_type
            elif current_type and current_type.lower() != "review_survey":
                new_type = current_type
            else:
                new_type = fallback_paper_type

        if isinstance(analysis, dict) and isinstance(analysis.get("paper_meta"), dict):
            analysis["paper_meta"]["paper_type"] = new_type
        if isinstance(partial, dict) and isinstance(partial.get("paper_meta"), dict):
            partial["paper_meta"]["paper_type"] = new_type

        conn.execute(
            """
            UPDATE papers
            SET paper_type = ?,
                previous_paper_type = ?,
                analysis_json = ?,
                partial_json = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (
                new_type,
                prev_type or None,
                json.dumps(analysis, ensure_ascii=False) if analysis is not None else None,
                json.dumps(partial, ensure_ascii=False) if partial is not None else None,
                now,
                paper_id,
            ),
        )
        conn.commit()
    return get_paper(paper_id, db_path=db_path)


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
        _sync_paper_fts(conn, paper_id, sync_meta=True, sync_blocks=False, sync_terms=True)
        conn.commit()


def clear_partial_analysis(paper_id: str, db_path: Path | None = None) -> None:
    now = utc_now_iso()
    with _connect(db_path) as conn:
        conn.execute(
            "UPDATE papers SET partial_json = NULL, updated_at = ? WHERE id = ?",
            (now, paper_id),
        )
        _sync_paper_fts(conn, paper_id, sync_meta=True, sync_blocks=False, sync_terms=True)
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
    clear_revision_history: bool = False,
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

    rev_clause = ", revision_history_json = '[]'" if clear_revision_history else ""
    with _connect(db_path) as conn:
        if title:
            conn.execute(
                f"""
                UPDATE papers
                SET analysis_json = ?, partial_json = NULL, title = ?, status = ?,
                    domain = COALESCE(?, domain),
                    domain_preset = COALESCE(?, domain_preset),
                    paper_type = COALESCE(?, paper_type),
                    analysis_provider = COALESCE(?, analysis_provider),
                    analysis_model = COALESCE(?, analysis_model),
                    updated_at = ?{rev_clause}
                WHERE id = ?
                """,
                (analysis_json, title, status, domain, domain_preset, paper_type, provider, model, now, paper_id),
            )
        else:
            conn.execute(
                f"""
                UPDATE papers
                SET analysis_json = ?, partial_json = NULL, status = ?,
                    domain = COALESCE(?, domain),
                    domain_preset = COALESCE(?, domain_preset),
                    paper_type = COALESCE(?, paper_type),
                    analysis_provider = COALESCE(?, analysis_provider),
                    analysis_model = COALESCE(?, analysis_model),
                    updated_at = ?{rev_clause}
                WHERE id = ?
                """,
                (analysis_json, status, domain, domain_preset, paper_type, provider, model, now, paper_id),
            )
        _sync_paper_fts(conn, paper_id, sync_meta=True, sync_blocks=False, sync_terms=True)
        conn.commit()


def apply_revision_to_paper(
    paper_id: str,
    *,
    new_analysis: dict[str, Any],
    new_tags: list[str] | None = None,
    target: str,
    change_summary: str,
    push_snapshot: bool = True,
    max_history: int = 10,
    db_path: Path | None = None,
) -> dict[str, Any] | None:
    """Atomically snapshot previous analysis/tags (optional) and persist a targeted revision."""
    now = utc_now_iso()
    a_dom, a_preset, a_ptype = _extract_meta_columns(new_analysis)
    new_title = None
    if isinstance(new_analysis.get("paper_meta"), dict):
        t = str(new_analysis["paper_meta"].get("title") or "").strip()
        if t:
            new_title = t

    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT analysis_json, tags_json, title, revision_history_json FROM papers WHERE id = ?",
            (paper_id,),
        ).fetchone()
        if row is None:
            return None

        history = _parse_revision_history_json(row["revision_history_json"])
        prev_analysis = json.loads(row["analysis_json"]) if row["analysis_json"] else None
        prev_tags = _parse_tags_json(row["tags_json"])

        if push_snapshot and isinstance(prev_analysis, dict):
            history.append(
                {
                    "target": target,
                    "change_summary": change_summary,
                    "analysis": prev_analysis,
                    "tags": prev_tags,
                    "title": row["title"],
                    "created_at": now,
                }
            )
            if len(history) > max_history:
                history = history[-max_history:]

        effective_tags = sanitize_tags(new_tags) if new_tags is not None else prev_tags
        effective_title = new_title or row["title"]

        conn.execute(
            """
            UPDATE papers
            SET analysis_json = ?,
                tags_json = ?,
                title = ?,
                status = 'analyzed',
                domain = COALESCE(?, domain),
                domain_preset = COALESCE(?, domain_preset),
                paper_type = COALESCE(?, paper_type),
                revision_history_json = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (
                json.dumps(new_analysis, ensure_ascii=False),
                json.dumps(effective_tags, ensure_ascii=False),
                effective_title,
                a_dom,
                a_preset,
                a_ptype,
                json.dumps(history, ensure_ascii=False),
                now,
                paper_id,
            ),
        )
        _sync_paper_fts(conn, paper_id, sync_meta=True, sync_blocks=False, sync_terms=True)
        conn.commit()
    return get_paper(paper_id, db_path=db_path)


def pop_revision_snapshot(
    paper_id: str,
    *,
    db_path: Path | None = None,
) -> dict[str, Any] | None:
    """Restore the most recent revision snapshot from SQLite and return the popped metadata + updated paper."""
    now = utc_now_iso()
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT revision_history_json, title FROM papers WHERE id = ?",
            (paper_id,),
        ).fetchone()
        if row is None:
            return None
        history = _parse_revision_history_json(row["revision_history_json"])
        if not history:
            return None

        snapshot = history.pop()
        restored_analysis = snapshot["analysis"]
        restored_tags = sanitize_tags(snapshot.get("tags") if isinstance(snapshot.get("tags"), list) else [])
        a_dom, a_preset, a_ptype = _extract_meta_columns(restored_analysis)
        restored_title = None
        if isinstance(restored_analysis.get("paper_meta"), dict):
            restored_title = str(restored_analysis["paper_meta"].get("title") or "").strip() or None
        effective_title = restored_title or str(snapshot.get("title") or row["title"])

        conn.execute(
            """
            UPDATE papers
            SET analysis_json = ?,
                tags_json = ?,
                title = ?,
                status = 'analyzed',
                domain = COALESCE(?, domain),
                domain_preset = COALESCE(?, domain_preset),
                paper_type = COALESCE(?, paper_type),
                revision_history_json = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (
                json.dumps(restored_analysis, ensure_ascii=False),
                json.dumps(restored_tags, ensure_ascii=False),
                effective_title,
                a_dom,
                a_preset,
                a_ptype,
                json.dumps(history, ensure_ascii=False),
                now,
                paper_id,
            ),
        )
        _sync_paper_fts(conn, paper_id, sync_meta=True, sync_blocks=False, sync_terms=True)
        conn.commit()

    updated = get_paper(paper_id, db_path=db_path)
    if updated is None:
        return None
    return {
        "snapshot": snapshot,
        "paper": updated,
        "remaining_count": len(history),
    }


def save_suggested_questions(
    paper_id: str,
    suggested_questions: list[str],
    *,
    db_path: Path | None = None,
) -> bool:
    """Persist paper-specific suggested starter questions onto analysis_json if analysis exists."""
    cleaned = [str(q or "").strip() for q in (suggested_questions or []) if str(q or "").strip()][:6]
    now = utc_now_iso()
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT analysis_json FROM papers WHERE id = ?",
            (paper_id,),
        ).fetchone()
        if row is None or not row["analysis_json"]:
            return False
        try:
            analysis = json.loads(row["analysis_json"])
        except Exception:
            return False
        if not isinstance(analysis, dict):
            return False
        analysis["suggested_questions"] = cleaned
        conn.execute(
            "UPDATE papers SET analysis_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(analysis, ensure_ascii=False), now, paper_id),
        )
        conn.commit()
    return True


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
        conn.execute("DELETE FROM paper_chat_sessions WHERE paper_id = ?", (paper_id,))
        conn.execute("DELETE FROM paper_annotations WHERE paper_id = ?", (paper_id,))
        conn.execute("DELETE FROM papers WHERE id = ?", (paper_id,))
        _delete_paper_fts(conn, paper_id)
        conn.commit()
    return existing


def record_interaction_usage(
    paper_id: str,
    *,
    kind: str,
    usage: dict[str, Any] | None,
    db_path: Path | None = None,
) -> dict[str, Any]:
    """Accumulate interactive API usage (chat, PDF explain/translate, graph edit) onto the paper row."""
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT interaction_usage_json FROM papers WHERE id = ?",
            (paper_id,),
        ).fetchone()
        if row is None:
            return _default_interaction_usage()
        current = _parse_interaction_usage_json(row["interaction_usage_json"])
        if isinstance(usage, dict):
            prompt_t = max(0, int(usage.get("prompt_tokens") or 0))
            comp_t = max(0, int(usage.get("completion_tokens") or 0))
            reas_t = max(0, int(usage.get("reasoning_tokens") or 0))
            cached_t = max(0, int(usage.get("cached_tokens") or 0))
            total_t = max(0, int(usage.get("total_tokens") or 0))
            if total_t == 0 and (prompt_t > 0 or comp_t > 0):
                total_t = prompt_t + comp_t

            current["calls"] += 1
            current["prompt_tokens"] += prompt_t
            current["completion_tokens"] += comp_t
            current["reasoning_tokens"] += reas_t
            current["cached_tokens"] += cached_t
            current["total_tokens"] += total_t
            if usage.get("provider"):
                current["last_provider"] = str(usage["provider"]).strip()
            if usage.get("model"):
                current["last_model"] = str(usage["model"]).strip()
            if kind == "chat":
                current["chat_calls"] += 1
            elif kind == "explain":
                current["explain_calls"] += 1
            elif kind == "graph_edit":
                current["graph_edit_calls"] += 1
            elif kind == "revision":
                current["revision_calls"] += 1

            conn.execute(
                "UPDATE papers SET interaction_usage_json = ?, updated_at = ? WHERE id = ?",
                (json.dumps(current, ensure_ascii=False), utc_now_iso(), paper_id),
            )
            conn.commit()
        return current


def _chat_row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    try:
        raw_msgs = json.loads(row["messages_json"]) if row["messages_json"] else []
        if not isinstance(raw_msgs, list):
            raw_msgs = []
    except Exception:
        raw_msgs = []
    return {
        "id": row["id"],
        "paper_id": row["paper_id"],
        "title": row["title"],
        "messages": raw_msgs,
        "message_count": len(raw_msgs),
        "prompt_tokens": int(row["prompt_tokens"] or 0),
        "completion_tokens": int(row["completion_tokens"] or 0),
        "total_tokens": int(row["total_tokens"] or 0),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_chat_sessions(paper_id: str, db_path: Path | None = None) -> list[dict[str, Any]]:
    with _connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT * FROM paper_chat_sessions
            WHERE paper_id = ?
            ORDER BY updated_at DESC
            """,
            (paper_id,),
        ).fetchall()
    return [d for r in rows if (d := _chat_row_to_dict(r)) is not None]


def get_chat_session(
    paper_id: str,
    session_id: str,
    db_path: Path | None = None,
) -> dict[str, Any] | None:
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM paper_chat_sessions WHERE id = ? AND paper_id = ?",
            (session_id, paper_id),
        ).fetchone()
    return _chat_row_to_dict(row)


def create_chat_session(
    paper_id: str,
    *,
    title: str | None = None,
    session_id: str | None = None,
    db_path: Path | None = None,
) -> dict[str, Any]:
    now = utc_now_iso()
    sid = (session_id or "").strip() or uuid.uuid4().hex[:16]
    clean_title = re.sub(r"\s+", " ", (title or "").strip())[:60] or "新对话"
    with _connect(db_path) as conn:
        conn.execute(
            """
            INSERT INTO paper_chat_sessions (
                id, paper_id, title, messages_json,
                prompt_tokens, completion_tokens, total_tokens,
                created_at, updated_at
            ) VALUES (?, ?, ?, '[]', 0, 0, 0, ?, ?)
            """,
            (sid, paper_id, clean_title, now, now),
        )
        conn.commit()
    return get_chat_session(paper_id, sid, db_path=db_path)  # type: ignore[return-value]


def _derive_session_title(question: str) -> str:
    clean = re.sub(r"\s+", " ", (question or "").strip())
    if not clean:
        return "论文追问"
    return clean[:28] + ("…" if len(clean) > 28 else "")


def append_chat_turn(
    paper_id: str,
    *,
    session_id: str | None,
    question: str,
    answer: str,
    images: list[dict[str, Any]] | None = None,
    anchors: list[dict[str, Any]] | None = None,
    suggested_followups: list[str] | None = None,
    context_coverage: dict[str, Any] | None = None,
    usage: dict[str, Any] | None = None,
    db_path: Path | None = None,
) -> dict[str, Any]:
    now = utc_now_iso()
    existing = get_chat_session(paper_id, session_id, db_path=db_path) if session_id else None
    if existing is None:
        existing = create_chat_session(
            paper_id,
            title=_derive_session_title(question),
            session_id=session_id,
            db_path=db_path,
        )

    messages = list(existing["messages"])
    user_msg = {
        "id": f"u-{uuid.uuid4().hex[:10]}",
        "role": "user",
        "content": question,
        "images": list(images or []),
        "anchors": [],
        "suggested_followups": [],
        "context_coverage": None,
        "usage": None,
        "created_at": now,
    }
    assistant_msg = {
        "id": f"a-{uuid.uuid4().hex[:10]}",
        "role": "assistant",
        "content": answer,
        "images": [],
        "anchors": list(anchors or []),
        "suggested_followups": list(suggested_followups or []),
        "context_coverage": dict(context_coverage) if isinstance(context_coverage, dict) else None,
        "usage": usage,
        "created_at": now,
    }
    messages.append(user_msg)
    messages.append(assistant_msg)

    title = existing["title"]
    if not title or title == "新对话":
        title = _derive_session_title(question)

    prompt_add = max(0, int((usage or {}).get("prompt_tokens") or 0))
    comp_add = max(0, int((usage or {}).get("completion_tokens") or 0))
    total_add = max(0, int((usage or {}).get("total_tokens") or 0))
    if total_add == 0 and (prompt_add > 0 or comp_add > 0):
        total_add = prompt_add + comp_add

    new_prompt = int(existing["prompt_tokens"] or 0) + prompt_add
    new_comp = int(existing["completion_tokens"] or 0) + comp_add
    new_total = int(existing["total_tokens"] or 0) + total_add

    with _connect(db_path) as conn:
        conn.execute(
            """
            UPDATE paper_chat_sessions
            SET title = ?, messages_json = ?,
                prompt_tokens = ?, completion_tokens = ?, total_tokens = ?,
                updated_at = ?
            WHERE id = ? AND paper_id = ?
            """,
            (
                title,
                json.dumps(messages, ensure_ascii=False),
                new_prompt,
                new_comp,
                new_total,
                now,
                existing["id"],
                paper_id,
            ),
        )
        conn.commit()
    return get_chat_session(paper_id, existing["id"], db_path=db_path)  # type: ignore[return-value]


def delete_chat_session(
    paper_id: str,
    session_id: str,
    db_path: Path | None = None,
) -> bool:
    with _connect(db_path) as conn:
        cur = conn.execute(
            "DELETE FROM paper_chat_sessions WHERE id = ? AND paper_id = ?",
            (session_id, paper_id),
        )
        conn.commit()
        return cur.rowcount > 0


_VALID_ANNOTATION_COLORS: frozenset[str] = frozenset({"yellow", "green", "blue", "pink"})
_VALID_ANNOTATION_KINDS: frozenset[str] = frozenset({"highlight", "note", "bookmark"})


def _normalize_annotation_color(color: str | None) -> str:
    raw = str(color or "").strip().lower()
    return raw if raw in _VALID_ANNOTATION_COLORS else "yellow"


def _normalize_annotation_kind(kind: str | None) -> str:
    raw = str(kind or "").strip().lower()
    return raw if raw in _VALID_ANNOTATION_KINDS else "note"


def _sanitize_annotation_rects(raw_rects: Any) -> list[dict[str, float]]:
    if isinstance(raw_rects, str) and raw_rects.strip():
        try:
            raw_rects = json.loads(raw_rects)
        except Exception:
            raw_rects = []
    if not isinstance(raw_rects, list):
        return []
    cleaned: list[dict[str, float]] = []
    for item in raw_rects:
        if not isinstance(item, dict):
            continue
        try:
            x = float(item["x"])
            y = float(item["y"])
            w = float(item["width"])
            h = float(item["height"])
        except (KeyError, TypeError, ValueError):
            continue
        if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(w) and math.isfinite(h)):
            continue
        cleaned.append(
            {
                "x": round(max(0.0, min(1.0, x)), 6),
                "y": round(max(0.0, min(1.0, y)), 6),
                "width": round(max(0.0, min(1.0, w)), 6),
                "height": round(max(0.0, min(1.0, h)), 6),
            }
        )
    return cleaned


def _annotation_row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return {
        "id": row["id"],
        "paper_id": row["paper_id"],
        "page": max(1, int(row["page"] or 1)),
        "quote": str(row["quote"] or ""),
        "note": str(row["note"] or ""),
        "color": _normalize_annotation_color(row["color"]),
        "kind": _normalize_annotation_kind(row["kind"]),
        "rects": _sanitize_annotation_rects(row["rects_json"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_annotations(paper_id: str, db_path: Path | None = None) -> list[dict[str, Any]]:
    with _connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT * FROM paper_annotations
            WHERE paper_id = ?
            ORDER BY page ASC, created_at ASC
            """,
            (paper_id,),
        ).fetchall()
    return [d for r in rows if (d := _annotation_row_to_dict(r)) is not None]


def get_annotation(
    paper_id: str,
    annotation_id: str,
    db_path: Path | None = None,
) -> dict[str, Any] | None:
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM paper_annotations WHERE id = ? AND paper_id = ?",
            (annotation_id, paper_id),
        ).fetchone()
    return _annotation_row_to_dict(row)


def create_annotation(
    paper_id: str,
    *,
    page: int,
    quote: str = "",
    note: str = "",
    color: str = "yellow",
    kind: str = "note",
    rects: list[dict[str, Any]] | None = None,
    annotation_id: str | None = None,
    db_path: Path | None = None,
) -> dict[str, Any]:
    now = utc_now_iso()
    aid = (annotation_id or "").strip() or str(uuid.uuid4())
    clean_page = max(1, int(page))
    clean_quote = str(quote or "")
    clean_note = str(note or "")
    clean_color = _normalize_annotation_color(color)
    clean_kind = _normalize_annotation_kind(kind)
    clean_rects = _sanitize_annotation_rects(rects or [])
    with _connect(db_path) as conn:
        conn.execute(
            """
            INSERT INTO paper_annotations (
                id, paper_id, page, quote, note, color, kind, rects_json,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                aid,
                paper_id,
                clean_page,
                clean_quote,
                clean_note,
                clean_color,
                clean_kind,
                json.dumps(clean_rects, ensure_ascii=False),
                now,
                now,
            ),
        )
        _sync_annotation_fts(
            conn,
            annotation_id=aid,
            paper_id=paper_id,
            page=clean_page,
            quote=clean_quote,
            note=clean_note,
        )
        conn.commit()
    return get_annotation(paper_id, aid, db_path=db_path)  # type: ignore[return-value]


def update_annotation(
    paper_id: str,
    annotation_id: str,
    *,
    quote: str | None = None,
    note: str | None = None,
    color: str | None = None,
    kind: str | None = None,
    rects: list[dict[str, Any]] | None = None,
    db_path: Path | None = None,
) -> dict[str, Any] | None:
    existing = get_annotation(paper_id, annotation_id, db_path=db_path)
    if existing is None:
        return None
    new_quote = str(quote) if quote is not None else existing["quote"]
    new_note = str(note) if note is not None else existing["note"]
    new_color = _normalize_annotation_color(color) if color is not None else existing["color"]
    new_kind = _normalize_annotation_kind(kind) if kind is not None else existing["kind"]
    new_rects = _sanitize_annotation_rects(rects) if rects is not None else existing["rects"]
    now = utc_now_iso()
    with _connect(db_path) as conn:
        conn.execute(
            """
            UPDATE paper_annotations
            SET quote = ?, note = ?, color = ?, kind = ?, rects_json = ?, updated_at = ?
            WHERE id = ? AND paper_id = ?
            """,
            (
                new_quote,
                new_note,
                new_color,
                new_kind,
                json.dumps(new_rects, ensure_ascii=False),
                now,
                annotation_id,
                paper_id,
            ),
        )
        _sync_annotation_fts(
            conn,
            annotation_id=annotation_id,
            paper_id=paper_id,
            page=int(existing["page"]),
            quote=new_quote,
            note=new_note,
        )
        conn.commit()
    return get_annotation(paper_id, annotation_id, db_path=db_path)


def delete_annotation(
    paper_id: str,
    annotation_id: str,
    db_path: Path | None = None,
) -> bool:
    with _connect(db_path) as conn:
        cur = conn.execute(
            "DELETE FROM paper_annotations WHERE id = ? AND paper_id = ?",
            (annotation_id, paper_id),
        )
        if cur.rowcount > 0:
            _delete_annotation_fts(conn, annotation_id)
        conn.commit()
        return cur.rowcount > 0


_VALID_SEARCH_SCOPES = ("all", "meta", "text", "annotations", "terms")


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _build_search_snippet(text: str, keyword: str, *, radius: int = 56) -> str:
    compact = re.sub(r"\s+", " ", str(text or "")).strip()
    if not compact:
        return ""
    kw = keyword.strip()
    if not kw:
        return compact[: radius * 2] + ("…" if len(compact) > radius * 2 else "")
    idx = compact.lower().find(kw.lower())
    if idx < 0:
        max_len = radius * 2
        return compact[:max_len] + ("…" if len(compact) > max_len else "")
    start = max(0, idx - radius)
    end = min(len(compact), idx + len(kw) + radius)
    snippet = compact[start:end]
    if start > 0:
        snippet = "…" + snippet
    if end < len(compact):
        snippet = snippet + "…"
    return snippet


def _safe_load_json(raw: Any) -> Any:
    if not raw:
        return None
    if isinstance(raw, (dict, list)):
        return raw
    try:
        return json.loads(raw)
    except Exception:
        return None


def _extract_authors(payload: Any) -> list[str]:
    if not isinstance(payload, dict):
        return []
    meta = payload.get("paper_meta")
    if not isinstance(meta, dict):
        return []
    authors = meta.get("authors")
    if not isinstance(authors, list):
        return []
    return [str(a).strip() for a in authors if str(a).strip()]


def _extract_glossary_items(payload: Any) -> list[dict[str, Any]]:
    if not isinstance(payload, dict):
        return []
    items = payload.get("glossary_and_symbols")
    if not isinstance(items, list):
        return []
    return [it for it in items if isinstance(it, dict)]


def _build_block_page_map(blocks_obj: Any) -> dict[str, int]:
    out: dict[str, int] = {}
    if isinstance(blocks_obj, dict):
        iterable = blocks_obj.items()
        for key, blk in iterable:
            if not isinstance(blk, dict):
                continue
            bid = str(blk.get("block_id") or key or "").strip()
            if not bid:
                continue
            try:
                page = max(1, int(blk.get("page") or 1))
            except (TypeError, ValueError):
                page = 1
            out[bid] = page
    elif isinstance(blocks_obj, list):
        for blk in blocks_obj:
            if not isinstance(blk, dict):
                continue
            bid = str(blk.get("block_id") or "").strip()
            if not bid:
                continue
            try:
                page = max(1, int(blk.get("page") or 1))
            except (TypeError, ValueError):
                page = 1
            out[bid] = page
    return out


def _build_fts5_phrase_query(query: str) -> str:
    escaped = query.replace('"', '""')
    return f'"{escaped}"'


def _query_fts_or_substring(
    conn: sqlite3.Connection,
    *,
    fts_sql: str,
    fts_params: tuple[Any, ...],
    fallback_sql: str,
    fallback_params: tuple[Any, ...],
    use_fts_match: bool,
) -> list[sqlite3.Row]:
    if use_fts_match:
        try:
            return conn.execute(fts_sql, fts_params).fetchall()
        except sqlite3.OperationalError:
            pass
    return conn.execute(fallback_sql, fallback_params).fetchall()


def search_papers(
    query: str,
    *,
    scope: str = "all",
    limit: int = 30,
    db_path: Path | None = None,
) -> dict[str, Any]:
    """Cross-paper full-text search backed by SQLite FTS5 trigram indexes (with short-query substring fallback)."""
    clean_query = re.sub(r"\s+", " ", str(query or "").replace("\x00", "")).strip()
    norm_scope = str(scope or "all").strip().lower()
    if norm_scope not in _VALID_SEARCH_SCOPES:
        norm_scope = "all"
    try:
        safe_limit = max(1, min(200, int(limit)))
    except (TypeError, ValueError):
        safe_limit = 30

    empty_counts = {"all": 0, "meta": 0, "text": 0, "annotations": 0, "terms": 0}
    if not clean_query:
        return {
            "query": "",
            "scope": norm_scope,
            "total": 0,
            "counts": empty_counts,
            "items": [],
        }

    q_lower = clean_query.lower()
    use_fts_match = len(clean_query) >= 3
    fts_phrase = _build_fts5_phrase_query(clean_query) if use_fts_match else ""

    meta_items: list[dict[str, Any]] = []
    text_items: list[dict[str, Any]] = []
    annotation_items: list[dict[str, Any]] = []
    term_items: list[dict[str, Any]] = []

    max_text_per_paper = 10 if norm_scope == "text" else 5

    with _connect(db_path) as conn:
        # 1. Paper metadata (title / authors / filename / arxiv_id / source_id / tags)
        meta_rows = _query_fts_or_substring(
            conn,
            fts_sql="""
            SELECT papers_meta_fts.paper_id, papers_meta_fts.title, papers_meta_fts.authors,
                   papers_meta_fts.filename, papers_meta_fts.id_text, papers_meta_fts.tags
            FROM papers_meta_fts
            JOIN papers p ON p.id = papers_meta_fts.paper_id
            WHERE papers_meta_fts MATCH ?
            ORDER BY p.updated_at DESC
            """,
            fts_params=(fts_phrase,),
            fallback_sql="""
            SELECT papers_meta_fts.paper_id, papers_meta_fts.title, papers_meta_fts.authors,
                   papers_meta_fts.filename, papers_meta_fts.id_text, papers_meta_fts.tags
            FROM papers_meta_fts
            JOIN papers p ON p.id = papers_meta_fts.paper_id
            WHERE INSTR(LOWER(papers_meta_fts.title), LOWER(?)) > 0
               OR INSTR(LOWER(papers_meta_fts.authors), LOWER(?)) > 0
               OR INSTR(LOWER(papers_meta_fts.filename), LOWER(?)) > 0
               OR INSTR(LOWER(papers_meta_fts.id_text), LOWER(?)) > 0
               OR INSTR(LOWER(papers_meta_fts.tags), LOWER(?)) > 0
            ORDER BY p.updated_at DESC
            """,
            fallback_params=(clean_query, clean_query, clean_query, clean_query, clean_query),
            use_fts_match=use_fts_match,
        )

        for row in meta_rows:
            title = str(row["title"] or row["filename"] or row["paper_id"])
            authors_str = str(row["authors"] or "")
            filename = str(row["filename"] or "")
            id_text = str(row["id_text"] or "")
            tags_str = str(row["tags"] or "")

            title_hit = q_lower in title.lower()
            author_hit = bool(authors_str) and q_lower in authors_str.lower()
            filename_hit = q_lower in filename.lower()
            id_hit = bool(id_text) and q_lower in id_text.lower()
            tag_hit = bool(tags_str) and q_lower in tags_str.lower()

            if not (title_hit or author_hit or filename_hit or id_hit or tag_hit):
                continue

            snippet_parts: list[str] = []
            if title_hit:
                snippet_parts.append(title)
            if author_hit:
                snippet_parts.append(f"作者：{_build_search_snippet(authors_str, clean_query, radius=40)}")
            if not snippet_parts and filename_hit:
                snippet_parts.append(f"文件：{filename}")
            if not snippet_parts and id_hit:
                snippet_parts.append(f"编号：{id_text}")
            if not snippet_parts and tag_hit:
                snippet_parts.append(f"标签：{tags_str}")

            meta_items.append(
                {
                    "paper_id": str(row["paper_id"]),
                    "paper_title": title,
                    "source_type": "meta",
                    "page": None,
                    "snippet": " · ".join(snippet_parts),
                    "anchor_id": None,
                    "annotation_id": None,
                    "term_id": None,
                }
            )

        # 2. Parsed text / abstract blocks (zero blocks_json json.loads!)
        block_rows = _query_fts_or_substring(
            conn,
            fts_sql="""
            SELECT paper_blocks_fts.paper_id, paper_blocks_fts.block_id, paper_blocks_fts.page,
                   paper_blocks_fts.text, p.title AS paper_title, p.filename AS paper_filename
            FROM paper_blocks_fts
            JOIN papers p ON p.id = paper_blocks_fts.paper_id
            WHERE paper_blocks_fts MATCH ?
            ORDER BY p.updated_at DESC, CAST(paper_blocks_fts.page AS INTEGER) ASC, paper_blocks_fts.block_id ASC
            """,
            fts_params=(fts_phrase,),
            fallback_sql="""
            SELECT paper_blocks_fts.paper_id, paper_blocks_fts.block_id, paper_blocks_fts.page,
                   paper_blocks_fts.text, p.title AS paper_title, p.filename AS paper_filename
            FROM paper_blocks_fts
            JOIN papers p ON p.id = paper_blocks_fts.paper_id
            WHERE INSTR(LOWER(paper_blocks_fts.text), LOWER(?)) > 0
            ORDER BY p.updated_at DESC, CAST(paper_blocks_fts.page AS INTEGER) ASC, paper_blocks_fts.block_id ASC
            """,
            fallback_params=(clean_query,),
            use_fts_match=use_fts_match,
        )

        text_count_by_paper: dict[str, int] = {}
        for row in block_rows:
            pid = str(row["paper_id"])
            if text_count_by_paper.get(pid, 0) >= max_text_per_paper:
                continue
            txt = str(row["text"] or "").strip()
            if not txt or q_lower not in txt.lower():
                continue
            try:
                page = max(1, int(row["page"] or 1))
            except (TypeError, ValueError):
                page = 1
            bid = str(row["block_id"] or "").strip()
            title = str(row["paper_title"] or row["paper_filename"] or pid)
            text_count_by_paper[pid] = text_count_by_paper.get(pid, 0) + 1
            text_items.append(
                {
                    "paper_id": pid,
                    "paper_title": title,
                    "source_type": "text",
                    "page": page,
                    "snippet": _build_search_snippet(txt, clean_query, radius=56),
                    "anchor_id": bid or None,
                    "annotation_id": None,
                    "term_id": None,
                }
            )

        # 3. Personal annotations (note / quote)
        ann_rows = _query_fts_or_substring(
            conn,
            fts_sql="""
            SELECT paper_annotations_fts.annotation_id, paper_annotations_fts.paper_id,
                   paper_annotations_fts.page, paper_annotations_fts.quote, paper_annotations_fts.note,
                   p.title AS paper_title, p.filename AS paper_filename
            FROM paper_annotations_fts
            JOIN paper_annotations a ON a.id = paper_annotations_fts.annotation_id
            JOIN papers p ON p.id = paper_annotations_fts.paper_id
            WHERE paper_annotations_fts MATCH ?
            ORDER BY a.updated_at DESC
            """,
            fts_params=(fts_phrase,),
            fallback_sql="""
            SELECT paper_annotations_fts.annotation_id, paper_annotations_fts.paper_id,
                   paper_annotations_fts.page, paper_annotations_fts.quote, paper_annotations_fts.note,
                   p.title AS paper_title, p.filename AS paper_filename
            FROM paper_annotations_fts
            JOIN paper_annotations a ON a.id = paper_annotations_fts.annotation_id
            JOIN papers p ON p.id = paper_annotations_fts.paper_id
            WHERE INSTR(LOWER(paper_annotations_fts.note), LOWER(?)) > 0
               OR INSTR(LOWER(paper_annotations_fts.quote), LOWER(?)) > 0
            ORDER BY a.updated_at DESC
            """,
            fallback_params=(clean_query, clean_query),
            use_fts_match=use_fts_match,
        )

        for row in ann_rows:
            note = str(row["note"] or "").strip()
            quote = str(row["quote"] or "").strip()
            note_hit = bool(note) and q_lower in note.lower()
            quote_hit = bool(quote) and q_lower in quote.lower()
            if not (note_hit or quote_hit):
                continue
            snippet = _build_search_snippet(note if note_hit else quote, clean_query, radius=56)
            try:
                page = max(1, int(row["page"] or 1))
            except (TypeError, ValueError):
                page = 1
            pid = str(row["paper_id"])
            title = str(row["paper_title"] or row["paper_filename"] or pid)
            annotation_items.append(
                {
                    "paper_id": pid,
                    "paper_title": title,
                    "source_type": "annotation",
                    "page": page,
                    "snippet": snippet,
                    "anchor_id": None,
                    "annotation_id": str(row["annotation_id"]),
                    "term_id": None,
                }
            )

        # 4. Glossary / term drawer entries (zero analysis_json/blocks_json json.loads!)
        term_rows = _query_fts_or_substring(
            conn,
            fts_sql="""
            SELECT paper_terms_fts.paper_id, paper_terms_fts.term_id, paper_terms_fts.anchor_id,
                   paper_terms_fts.page, paper_terms_fts.term, paper_terms_fts.plain_meaning,
                   paper_terms_fts.context_meaning, paper_terms_fts.quote,
                   p.title AS paper_title, p.filename AS paper_filename
            FROM paper_terms_fts
            JOIN papers p ON p.id = paper_terms_fts.paper_id
            WHERE paper_terms_fts MATCH ?
            ORDER BY p.updated_at DESC, paper_terms_fts.rowid ASC
            """,
            fts_params=(fts_phrase,),
            fallback_sql="""
            SELECT paper_terms_fts.paper_id, paper_terms_fts.term_id, paper_terms_fts.anchor_id,
                   paper_terms_fts.page, paper_terms_fts.term, paper_terms_fts.plain_meaning,
                   paper_terms_fts.context_meaning, paper_terms_fts.quote,
                   p.title AS paper_title, p.filename AS paper_filename
            FROM paper_terms_fts
            JOIN papers p ON p.id = paper_terms_fts.paper_id
            WHERE INSTR(LOWER(paper_terms_fts.term), LOWER(?)) > 0
               OR INSTR(LOWER(paper_terms_fts.plain_meaning), LOWER(?)) > 0
               OR INSTR(LOWER(paper_terms_fts.context_meaning), LOWER(?)) > 0
               OR INSTR(LOWER(paper_terms_fts.quote), LOWER(?)) > 0
            ORDER BY p.updated_at DESC, paper_terms_fts.rowid ASC
            """,
            fallback_params=(clean_query, clean_query, clean_query, clean_query),
            use_fts_match=use_fts_match,
        )

        for row in term_rows:
            term_name = str(row["term"] or "").strip()
            plain = str(row["plain_meaning"] or "").strip()
            context = str(row["context_meaning"] or "").strip()
            quote = str(row["quote"] or "").strip()

            matched = (
                q_lower in term_name.lower()
                or q_lower in plain.lower()
                or q_lower in context.lower()
                or q_lower in quote.lower()
            )
            if not matched:
                continue

            pid = str(row["paper_id"])
            title = str(row["paper_title"] or row["paper_filename"] or pid)
            first_anchor = str(row["anchor_id"] or "").strip()
            raw_page = str(row["page"] or "").strip()
            page: int | None = None
            if raw_page:
                try:
                    page = max(1, int(raw_page))
                except (TypeError, ValueError):
                    page = None

            if q_lower in context.lower():
                detail_text = context
            elif q_lower in plain.lower():
                detail_text = plain
            elif q_lower in quote.lower():
                detail_text = quote
            else:
                detail_text = context or plain or quote

            raw_snippet = f"{term_name}：{detail_text}" if term_name and detail_text else (term_name or detail_text)
            term_items.append(
                {
                    "paper_id": pid,
                    "paper_title": title,
                    "source_type": "term",
                    "page": page,
                    "snippet": _build_search_snippet(raw_snippet, clean_query, radius=56),
                    "anchor_id": first_anchor or None,
                    "annotation_id": None,
                    "term_id": str(row["term_id"] or "") or None,
                }
            )

    all_items = meta_items + annotation_items + term_items + text_items
    counts = {
        "all": len(all_items),
        "meta": len(meta_items),
        "text": len(text_items),
        "annotations": len(annotation_items),
        "terms": len(term_items),
    }

    if norm_scope == "meta":
        selected = meta_items
    elif norm_scope == "text":
        selected = text_items
    elif norm_scope == "annotations":
        selected = annotation_items
    elif norm_scope == "terms":
        selected = term_items
    else:
        selected = all_items

    return {
        "query": clean_query,
        "scope": norm_scope,
        "total": len(selected),
        "counts": counts,
        "items": selected[:safe_limit],
    }
