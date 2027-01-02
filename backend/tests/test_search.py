from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.storage import db


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("PAPER_APP_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    db.init_db()
    with TestClient(app) as tc:
        yield tc


def _seed_paper(
    *,
    paper_id: str,
    sha256: str,
    title: str,
    filename: str,
    arxiv_id: str | None = None,
    tags: list[str] | None = None,
    blocks: dict[str, dict[str, Any]] | None = None,
    analysis: dict[str, Any] | None = None,
    partial: dict[str, Any] | None = None,
) -> None:
    db.upsert_paper(
        paper_id=paper_id,
        sha256=sha256,
        title=title,
        filename=filename,
        arxiv_id=arxiv_id,
        page_count=5,
        pdf_path=f"pdfs/{paper_id}.pdf",
        blocks=blocks or {},
        figures=[],
        method_pages=[2],
        status="analyzed" if analysis else "parsed",
    )
    if tags:
        db.update_paper_user_meta(paper_id, tags=tags)
    if analysis is not None:
        db.save_analysis(paper_id, analysis, provider="deepseek", model="deepseek-chat")
    elif partial is not None:
        db.save_partial_analysis(paper_id, partial, provider="deepseek", model="deepseek-chat")


def _make_sample_analysis(
    title: str,
    authors: list[str],
    glossary: list[dict[str, Any]],
) -> dict[str, Any]:
    return {
        "paper_meta": {
            "id": "",
            "title": title,
            "authors": authors,
            "paper_type": "architecture",
            "domain": "ai_cs",
            "domain_preset": "auto",
            "one_line_summary": "Summary placeholder",
            "core_problem": "Problem placeholder",
            "core_method": "Method placeholder",
        },
        "architecture_graph": {
            "diagram_title": "Flow",
            "diagram_mode": "network_architecture",
            "nodes": [],
            "edges": [],
        },
        "innovations": [],
        "glossary_and_symbols": glossary,
        "suggested_questions": [],
    }


def _seed_corpus() -> None:
    _seed_paper(
        paper_id="p1",
        sha256="sha-p1",
        title="Gated Sparse Attention for Long Context",
        filename="gsca_2026_icml.pdf",
        arxiv_id="2601.12345",
        tags=["长上下文", "SparseAttention"],
        blocks={
            "p1_b1": {
                "block_id": "p1_b1",
                "page": 1,
                "bbox": [0.1, 0.1, 0.9, 0.2],
                "text": "Abstract: We introduce NebulaGate, a routing mechanism reducing memory by 50%_exact.",
                "type": "text",
            },
            "p1_b2": {
                "block_id": "p1_b2",
                "page": 3,
                "bbox": [0.1, 0.3, 0.9, 0.4],
                "text": "Empirical ablation confirms 稀疏门控注意力 achieves lower perplexity across benchmarks.",
                "type": "text",
            },
            "p1_b3": {
                "block_id": "p1_b3",
                "page": 4,
                "bbox": [0.1, 0.5, 0.9, 0.6],
                "text": "Second hit mentioning NebulaGate scaling behavior at 128k context length.",
                "type": "text",
            },
        },
        analysis=_make_sample_analysis(
            title="Gated Sparse Attention for Long Context",
            authors=["Alice Wonderland", "Zhang Wei"],
            glossary=[
                {
                    "id": "t1",
                    "term": "NebulaGate",
                    "kind": "paper_term",
                    "plain_meaning": "可学习的稀疏门控模块",
                    "context_meaning": "用于长序列动态筛选 Top-K 上下文块的核心门控",
                    "first_anchor": "p1_b2",
                    "quote": "sparse routing gate",
                }
            ],
        ),
    )

    _seed_paper(
        paper_id="p2",
        sha256="sha-p2",
        title="Clinical Biomarker Study of Metabolic Pathways",
        filename="metabolic_trial_v2.pdf",
        blocks={
            "p2_b1": {
                "block_id": "p2_b1",
                "page": 2,
                "bbox": [0.1, 0.1, 0.9, 0.2],
                "text": "Patients showed elevated NebulaGate-like response only in control cohort.",
                "type": "text",
            },
        },
        partial={
            "paper_meta": {
                "id": "",
                "title": "Clinical Biomarker Study of Metabolic Pathways",
                "authors": ["Bob Builder"],
                "paper_type": "clinical_study",
                "domain": "biomed",
                "domain_preset": "biomed",
                "one_line_summary": "Clinical trial summary",
                "core_problem": "Metabolic variance",
                "core_method": "RCT protocol",
            },
            "glossary_and_symbols": [
                {
                    "id": "t2",
                    "term": "BioMarkerX",
                    "kind": "paper_term",
                    "plain_meaning": "代谢免疫联合标志物",
                    "context_meaning": "对照实验中的早期响应指标，可与 NebulaGate 对比",
                    "first_anchor": "p2_b1",
                }
            ],
        },
    )

    db.create_annotation(
        "p1",
        page=3,
        quote="稀疏门控注意力",
        note="重点复现：这里的 NebulaGate 梯度裁剪策略值得借鉴",
        color="yellow",
        kind="note",
        annotation_id="ann-1",
    )
    db.create_annotation(
        "p2",
        page=2,
        quote="NebulaGate-like response",
        note="需要核查对照组样本量",
        color="green",
        kind="highlight",
        annotation_id="ann-2",
    )


def test_empty_query_returns_empty_result(client: TestClient) -> None:
    _seed_corpus()
    resp = client.get("/api/search", params={"q": "   "})
    assert resp.status_code == 200
    data = resp.json()
    assert data["query"] == ""
    assert data["total"] == 0
    assert data["items"] == []
    assert data["counts"] == {"all": 0, "meta": 0, "text": 0, "annotations": 0, "terms": 0}


def test_search_all_scopes_and_counts(client: TestClient) -> None:
    _seed_corpus()
    resp = client.get("/api/search", params={"q": "nebulagate", "scope": "all"})
    assert resp.status_code == 200, resp.text
    data = resp.json()

    # text: p1_b1, p1_b3, p2_b1 => 3
    # annotations: ann-1 (note), ann-2 (quote) => 2
    # terms: t1 (term name), t2 (context_meaning from partial_json) => 2
    # meta: 0
    assert data["counts"] == {
        "all": 7,
        "meta": 0,
        "text": 3,
        "annotations": 2,
        "terms": 2,
    }
    assert data["total"] == 7
    assert len(data["items"]) == 7

    by_type = {it["source_type"] for it in data["items"]}
    assert by_type == {"text", "annotation", "term"}

    # Verify term page resolution from blocks_json first_anchor
    term_items = [it for it in data["items"] if it["source_type"] == "term"]
    term_by_id = {it["term_id"]: it for it in term_items}
    assert term_by_id["t1"]["page"] == 3
    assert term_by_id["t1"]["paper_id"] == "p1"
    assert term_by_id["t2"]["page"] == 2
    assert term_by_id["t2"]["paper_id"] == "p2"


def test_search_meta_title_author_filename_and_tags(client: TestClient) -> None:
    _seed_corpus()

    # Title match
    r_title = client.get("/api/search", params={"q": "Long Context", "scope": "meta"})
    assert r_title.status_code == 200
    items = r_title.json()["items"]
    assert len(items) == 1
    assert items[0]["paper_id"] == "p1"
    assert items[0]["source_type"] == "meta"
    assert items[0]["page"] is None

    # Author match
    r_author = client.get("/api/search", params={"q": "Alice Wonderland", "scope": "meta"})
    assert r_author.status_code == 200
    items = r_author.json()["items"]
    assert len(items) == 1
    assert items[0]["paper_id"] == "p1"
    assert "Alice Wonderland" in items[0]["snippet"]

    # Filename match
    r_file = client.get("/api/search", params={"q": "metabolic_trial_v2", "scope": "meta"})
    assert r_file.status_code == 200
    items = r_file.json()["items"]
    assert len(items) == 1
    assert items[0]["paper_id"] == "p2"

    # arXiv ID match
    r_arxiv = client.get("/api/search", params={"q": "2601.12345", "scope": "meta"})
    assert r_arxiv.status_code == 200
    assert r_arxiv.json()["items"][0]["paper_id"] == "p1"

    # Tag match
    r_tag = client.get("/api/search", params={"q": "长上下文", "scope": "meta"})
    assert r_tag.status_code == 200
    assert r_tag.json()["items"][0]["paper_id"] == "p1"


def test_search_scope_filter_and_limit(client: TestClient) -> None:
    _seed_corpus()

    r_text = client.get("/api/search", params={"q": "NebulaGate", "scope": "text", "limit": 2})
    assert r_text.status_code == 200
    d_text = r_text.json()
    assert d_text["scope"] == "text"
    assert d_text["total"] == 3
    assert len(d_text["items"]) == 2
    assert all(it["source_type"] == "text" for it in d_text["items"])

    r_ann = client.get("/api/search", params={"q": "梯度裁剪", "scope": "annotations"})
    assert r_ann.status_code == 200
    d_ann = r_ann.json()
    assert d_ann["total"] == 1
    assert d_ann["items"][0]["annotation_id"] == "ann-1"
    assert d_ann["items"][0]["page"] == 3
    assert "梯度裁剪" in d_ann["items"][0]["snippet"]

    r_term = client.get("/api/search", params={"q": "BioMarkerX", "scope": "terms"})
    assert r_term.status_code == 200
    d_term = r_term.json()
    assert d_term["total"] == 1
    assert d_term["items"][0]["paper_id"] == "p2"
    assert d_term["items"][0]["term_id"] == "t2"


def test_search_cjk_and_no_json_key_false_positives_and_like_escape(client: TestClient) -> None:
    _seed_corpus()

    # CJK substring across text and annotations
    r_cjk = client.get("/api/search", params={"q": "稀疏门控注意力", "scope": "all"})
    assert r_cjk.status_code == 200
    types = {it["source_type"] for it in r_cjk.json()["items"]}
    assert {"text", "annotation"} <= types

    # Searching JSON key names should NOT match unrelated blocks
    r_json_key = client.get("/api/search", params={"q": "block_id", "scope": "text"})
    assert r_json_key.status_code == 200
    assert r_json_key.json()["total"] == 0

    # LIKE wildcards '%' and '_' must be escaped literally
    r_pct = client.get("/api/search", params={"q": "50%_exact", "scope": "text"})
    assert r_pct.status_code == 200
    assert r_pct.json()["total"] == 1
    assert "50%_exact" in r_pct.json()["items"][0]["snippet"]

    r_wild = client.get("/api/search", params={"q": "50Xexact", "scope": "text"})
    assert r_wild.status_code == 200
    assert r_wild.json()["total"] == 0

    # Pure '%' must not match everything
    r_only_pct = client.get("/api/search", params={"q": "%", "scope": "all"})
    assert r_only_pct.status_code == 200
    assert r_only_pct.json()["counts"]["text"] == 1


def test_search_invalid_scope_rejected(client: TestClient) -> None:
    resp = client.get("/api/search", params={"q": "test", "scope": "invalid_scope"})
    assert resp.status_code == 422


def test_fts5_short_queries_and_special_quotes_and_no_json_loads(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _seed_corpus()

    # Verify search_papers never falls back to json.loads on blocks_json/analysis_json
    def _forbid_json_load(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("search_papers must not parse JSON blobs when backed by FTS5")

    monkeypatch.setattr(db, "_safe_load_json", _forbid_json_load)

    # 2-char CJK query (below trigram length 3 -> short-query path on pure-text FTS5 tables)
    r_cjk2 = client.get("/api/search", params={"q": "门控", "scope": "all"})
    assert r_cjk2.status_code == 200
    d_cjk2 = r_cjk2.json()
    assert d_cjk2["counts"]["text"] >= 1
    assert d_cjk2["counts"]["annotations"] >= 1
    assert d_cjk2["counts"]["terms"] >= 1

    # 2-char ASCII query
    r_en2 = client.get("/api/search", params={"q": "v2", "scope": "meta"})
    assert r_en2.status_code == 200
    assert r_en2.json()["items"][0]["paper_id"] == "p2"

    # Double-quote characters in query must not trigger FTS5 syntax errors
    r_quote = client.get("/api/search", params={"q": 'Nebula"Gate', "scope": "all"})
    assert r_quote.status_code == 200
    assert r_quote.json()["total"] == 0


def test_fts5_index_sync_on_mutations_revisions_and_deletes(client: TestClient) -> None:
    _seed_corpus()

    # 1. Tag update syncs papers_meta_fts immediately
    db.update_paper_user_meta("p1", tags=["量子路由新标签"])
    assert client.get("/api/search", params={"q": "量子路由新标签", "scope": "meta"}).json()["total"] == 1
    assert client.get("/api/search", params={"q": "长上下文", "scope": "meta"}).json()["total"] == 0

    # 2. Annotation update & delete syncs paper_annotations_fts
    db.update_annotation("p1", "ann-1", note="已修订批注：全新注意力正则项")
    assert client.get("/api/search", params={"q": "全新注意力正则项", "scope": "annotations"}).json()["total"] == 1
    assert client.get("/api/search", params={"q": "梯度裁剪", "scope": "annotations"}).json()["total"] == 0

    assert db.delete_annotation("p1", "ann-1") is True
    assert client.get("/api/search", params={"q": "全新注意力正则项", "scope": "annotations"}).json()["total"] == 0

    # 3. Revision & undo syncs paper_terms_fts and papers_meta_fts
    revised_analysis = _make_sample_analysis(
        title="Revised Quantum Routing Title",
        authors=["Alice Wonderland"],
        glossary=[
            {
                "id": "t-rev",
                "term": "PrismRouter",
                "kind": "paper_term",
                "plain_meaning": "修订后的棱镜路由",
                "context_meaning": "替代旧门控的新术语",
                "first_anchor": "p1_b2",
            }
        ],
    )
    db.apply_revision_to_paper(
        "p1",
        new_analysis=revised_analysis,
        new_tags=["修订标签X"],
        target="terms",
        change_summary="更新术语",
    )
    assert client.get("/api/search", params={"q": "PrismRouter", "scope": "terms"}).json()["total"] == 1
    assert client.get("/api/search", params={"q": "NebulaGate", "scope": "terms"}).json()["total"] == 1  # only p2's t2
    assert client.get("/api/search", params={"q": "Revised Quantum Routing", "scope": "meta"}).json()["total"] == 1

    # Undo restores previous title, tags, and glossary terms in FTS5
    popped = db.pop_revision_snapshot("p1")
    assert popped is not None
    assert client.get("/api/search", params={"q": "PrismRouter", "scope": "terms"}).json()["total"] == 0
    assert client.get("/api/search", params={"q": "NebulaGate", "scope": "terms"}).json()["total"] == 2
    assert client.get("/api/search", params={"q": "Gated Sparse Attention", "scope": "meta"}).json()["total"] == 1

    # 4. Partial analysis clear syncs terms/authors
    db.clear_partial_analysis("p2")
    assert client.get("/api/search", params={"q": "BioMarkerX", "scope": "terms"}).json()["total"] == 0
    assert client.get("/api/search", params={"q": "Bob Builder", "scope": "meta"}).json()["total"] == 0

    # 5. Deleting a paper purges all 4 FTS5 tables for that paper
    assert db.delete_paper("p1") is not None
    res_after_del = client.get("/api/search", params={"q": "NebulaGate", "scope": "all"}).json()
    assert all(it["paper_id"] != "p1" for it in res_after_del["items"])
    with db._connect() as conn:
        for table in ("papers_meta_fts", "paper_blocks_fts", "paper_annotations_fts", "paper_terms_fts"):
            cnt = conn.execute(f"SELECT COUNT(*) FROM {table} WHERE paper_id = ?", ("p1",)).fetchone()[0]
            assert cnt == 0, f"Stale FTS rows left in {table} for deleted paper"


def test_versioned_migration_backfills_legacy_db_and_skips_repeat_scans(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import sqlite3

    db_file = tmp_path / "legacy.db"
    # Construct a legacy v0 SQLite database without FTS5 tables and with user_version = 0
    conn = sqlite3.connect(str(db_file))
    try:
        conn.execute(
            """
            CREATE TABLE papers (
                id TEXT PRIMARY KEY,
                sha256 TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                filename TEXT NOT NULL,
                arxiv_id TEXT,
                page_count INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'parsed',
                pdf_path TEXT NOT NULL,
                blocks_json TEXT NOT NULL,
                figures_json TEXT NOT NULL,
                method_pages_json TEXT NOT NULL DEFAULT '[]',
                analysis_json TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE paper_annotations (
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
        import json

        legacy_blocks = {
            "lb1": {
                "block_id": "lb1",
                "page": 2,
                "bbox": [0.1, 0.1, 0.8, 0.2],
                "text": "LegacyTextToken: 历史数据库正文迁移回填验证。",
                "type": "text",
            }
        }
        legacy_analysis = _make_sample_analysis(
            title="Legacy Migrated Paper",
            authors=["Grace Hopper"],
            glossary=[
                {
                    "id": "lt1",
                    "term": "LegacySymbolX",
                    "kind": "paper_term",
                    "plain_meaning": "旧库术语",
                    "context_meaning": "自动回填到 FTS5",
                    "first_anchor": "lb1",
                }
            ],
        )
        conn.execute(
            """
            INSERT INTO papers (
                id, sha256, title, filename, arxiv_id, page_count, status,
                pdf_path, blocks_json, figures_json, method_pages_json,
                analysis_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "legacy-p1",
                "legacy-sha",
                "Legacy Migrated Paper",
                "legacy_paper.pdf",
                "2401.00001",
                4,
                "analyzed",
                "pdfs/legacy-p1.pdf",
                json.dumps(legacy_blocks, ensure_ascii=False),
                "[]",
                "[2]",
                json.dumps(legacy_analysis, ensure_ascii=False),
                "2026-01-01T00:00:00Z",
                "2026-01-01T00:00:00Z",
            ),
        )
        conn.execute(
            """
            INSERT INTO paper_annotations (
                id, paper_id, page, quote, note, color, kind, rects_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "legacy-ann-1",
                "legacy-p1",
                2,
                "LegacyTextToken",
                "历史批注回填成功",
                "yellow",
                "note",
                "[]",
                "2026-01-01T00:00:00Z",
                "2026-01-01T00:00:00Z",
            ),
        )
        conn.execute("PRAGMA user_version = 0")
        conn.commit()
    finally:
        conn.close()

    # Run versioned migration
    db.init_db(db_path=db_file)
    assert db.get_schema_version(db_path=db_file) == db.CURRENT_SCHEMA_VERSION

    # Verify legacy v0->v1 backfill (arxiv source_type + estimated_tokens + domain)
    migrated = db.get_paper("legacy-p1", db_path=db_file)
    assert migrated is not None
    assert migrated["source_type"] == "arxiv"
    assert migrated["domain"] == "ai_cs"
    assert migrated["estimated_tokens"] > 0

    # Verify v1->v2 FTS5 backfill across all 4 scopes
    assert db.search_papers("Grace Hopper", scope="meta", db_path=db_file)["total"] == 1
    assert db.search_papers("LegacyTextToken", scope="text", db_path=db_file)["total"] == 1
    assert db.search_papers("历史批注回填成功", scope="annotations", db_path=db_file)["total"] == 1
    term_res = db.search_papers("LegacySymbolX", scope="terms", db_path=db_file)
    assert term_res["total"] == 1
    assert term_res["items"][0]["page"] == 2

    # Second init_db() must skip both v0->v1 and v1->v2 migrations completely
    def _fail_migration(_conn: Any) -> None:
        raise AssertionError("Migration should not re-run once schema version is current")

    monkeypatch.setattr(db, "_migrate_v0_to_v1", _fail_migration)
    monkeypatch.setattr(db, "_migrate_v1_to_v2", _fail_migration)
    db.init_db(db_path=db_file)
