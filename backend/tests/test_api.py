from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pymupdf as fitz
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.parsers.pymupdf_parser import PyMuPDFParser, clean_invalid_unicode, detect_is_scanned
from backend.pipeline import extractor
from backend.pipeline.extractor import build_stage2_context, resolve_visual_pages
from backend.services.arxiv_service import (
    ArxivDownloadCancelledError,
    download_arxiv_pdf,
    extract_arxiv_id,
)
from backend.services.demo_paper import DEMO_PAPER_ID
from backend.services.diagnostics import diagnose_llm_exception
from backend.services.llm_client import (
    AnalysisCancelledError,
    LLMCallError,
    LLMJsonParseError,
    TokenUsage,
    UnifiedLLMClient,
    create_openai_client,
    parse_json_lenient,
    resolve_llm_config,
)
from backend.storage import db


def _parse_sse_events(raw_text: str) -> list[tuple[str, dict[str, Any]]]:
    events: list[tuple[str, dict[str, Any]]] = []
    current_event = "message"
    data_lines: list[str] = []

    for line in raw_text.splitlines():
        if line.startswith("event:"):
            current_event = line.split(":", 1)[1].strip()
        elif line.startswith("data:"):
            data_lines.append(line.split(":", 1)[1].strip())
        elif line == "" and data_lines:
            payload = json.loads("\n".join(data_lines))
            events.append((current_event, payload))
            current_event = "message"
            data_lines = []
    if data_lines:
        events.append((current_event, json.loads("\n".join(data_lines))))
    return events


def _make_sample_pdf_bytes(title: str = "Direct Preference Alignment Without Reward Models") -> bytes:
    doc = fitz.open()
    try:
        p1 = doc.new_page(width=612, height=792)
        p1.insert_text(fitz.Point(60, 70), title, fontsize=15, fontname="hebo")
        p1.insert_text(fitz.Point(60, 105), "Abstract", fontsize=12, fontname="hebo")
        p1.insert_textbox(
            fitz.Rect(60, 115, 550, 210),
            "We introduce Direct Preference Alignment (DPA), a training pipeline that optimizes language models directly "
            "from human preference pairs (y_w, y_l) without training an explicit reward model.",
            fontsize=10,
            fontname="helv",
        )
        p1.insert_text(fitz.Point(60, 235), "2 Method", fontsize=12, fontname="hebo")
        p1.insert_textbox(
            fitz.Rect(60, 245, 550, 340),
            "Given a reference policy pi_ref and trainable policy pi_theta, DPA minimizes the contrastive preference loss "
            "L_DPA = -log sigmoid(beta * log(pi_theta(y_w)/pi_ref(y_w)) - beta * log(pi_theta(y_l)/pi_ref(y_l))) (1).",
            fontsize=10,
            fontname="helv",
        )
        p1.insert_text(fitz.Point(60, 365), "3 Experiments", fontsize=12, fontname="hebo")
        p1.insert_textbox(
            fitz.Rect(60, 375, 550, 450),
            "On HH-RLHF, DPA outperforms PPO by +3.1% win rate with 2.5x lower GPU memory consumption.",
            fontsize=10,
            fontname="helv",
        )
        return doc.tobytes()
    finally:
        doc.close()


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("PAPER_APP_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    db.init_db()
    with TestClient(app) as tc:
        yield tc


def test_health_endpoint(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    resp = client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json() == {
        "status": "ok",
        "has_env_deepseek": False,
        "has_env_gemini": False,
    }

    monkeypatch.setenv("DEEPSEEK_API_KEY", "sk-test-ds")
    monkeypatch.setenv("GEMINI_API_KEY", "AIza-test-gm")
    resp2 = client.get("/api/health")
    assert resp2.status_code == 200
    assert resp2.json() == {
        "status": "ok",
        "has_env_deepseek": True,
        "has_env_gemini": True,
    }


def test_demo_paper_real_anchors_and_cached_sse(client: TestClient) -> None:
    resp = client.post("/api/papers/demo")
    assert resp.status_code == 200
    demo_meta = resp.json()
    assert demo_meta["cached_analysis"] is True
    assert demo_meta["page_count"] == 2
    assert demo_meta["status"] == "analyzed"
    paper_id = demo_meta["id"]

    # Idempotency check
    resp_again = client.post("/api/papers/demo")
    assert resp_again.status_code == 200
    assert resp_again.json()["id"] == paper_id

    # Detail check: all blocks valid + all anchors hit real blocks
    detail_resp = client.get(f"/api/papers/{paper_id}")
    assert detail_resp.status_code == 200
    detail = detail_resp.json()

    blocks = detail["blocks"]
    assert len(blocks) >= 15
    all_block_text = "\n".join(blk["text"] for blk in blocks.values())
    # Explicitly verify previously truncated sections & Table 2 are completely present
    for expected_snippet in (
        "Standard multi-head self-attention suffers",
        "over 85% of attention mass concentrates",
        "modified sliding-window attention branch",
        "w/o Adaptive Router Gate (Random Top-k)",
        "w/o Local Window Fusion (Global only)",
        "w/o Load-Balancing Loss (lambda_bal=0)",
        "34.8%",
        "4.2% wall-clock latency overhead",
    ):
        assert expected_snippet in all_block_text, f"Missing expected demo PDF text: {expected_snippet}"

    for bid, blk in blocks.items():
        assert bid == blk["block_id"]
        assert blk["page"] in (1, 2)
        assert len(blk["bbox"]) == 4
        assert all(0.0 <= coord <= 1.0 for coord in blk["bbox"])
        assert blk["bbox"][0] <= blk["bbox"][2]
        assert blk["bbox"][1] <= blk["bbox"][3]

    analysis = detail["analysis"]
    assert analysis is not None
    assert analysis["paper_meta"]["id"] == paper_id
    assert analysis["usage_stats"] is not None
    assert "内置示例" in analysis["usage_stats"]["pricing_note"]
    assert analysis["usage_stats"]["requested_reasoning_effort"] == "medium"
    assert analysis["usage_stats"]["actual_reasoning_effort"] == "medium"
    assert analysis["usage_stats"]["reasoning_fallback_reason"] is None
    assert detail["paper"]["is_scanned"] is False

    nodes = analysis["architecture_graph"]["nodes"]
    assert 6 <= len(nodes) <= 10
    node_ids = {n["id"] for n in nodes}

    for node in nodes:
        assert node["group"], f"Node {node['id']} missing macro group"
        assert node["param_state"] in ("trainable", "frozen", "none")
        assert len(node["anchor_ids"]) >= 1
        for aid in node["anchor_ids"]:
            assert aid in blocks, f"Node {node['id']} has invalid anchor {aid}"

    for edge in analysis["architecture_graph"]["edges"]:
        assert edge["source"] in node_ids
        assert edge["target"] in node_ids

    statuses = set()
    for inn in analysis["innovations"]:
        statuses.add(inn["status"])
        assert inn["verification_reason"], f"Innovation {inn['id']} missing verification_reason"
        assert len(inn["claim_anchors"]) >= 1
        for aid in inn["claim_anchors"]:
            assert aid in blocks
        for aid in inn["ablation_anchors"]:
            assert aid in blocks
        for nid in inn["related_node_ids"]:
            assert nid in node_ids
    assert statuses == {"verified", "unverified"}

    kinds = set()
    for term in analysis["glossary_and_symbols"]:
        kinds.add(term["kind"])
        assert term["first_anchor"] in blocks
    assert kinds == {"paper_term", "symbol"}

    # Verify PDF endpoint returns valid PDF bytes containing all sections
    pdf_resp = client.get(f"/api/papers/{paper_id}/pdf")
    assert pdf_resp.status_code == 200
    assert pdf_resp.headers["content-type"].startswith("application/pdf")
    assert pdf_resp.content.startswith(b"%PDF")
    with fitz.open(stream=pdf_resp.content, filetype="pdf") as parsed_pdf:
        assert len(parsed_pdf) == 2
        raw_pdf_text = "\n".join(page.get_text("text") for page in parsed_pdf)
        assert "Standard multi-head self-attention suffers" in raw_pdf_text
        assert "over 85% of attention mass concentrates" in raw_pdf_text
        assert "modified sliding-window attention branch" in raw_pdf_text
        assert "w/o Adaptive Router Gate (Random Top-k)" in raw_pdf_text

    # Simulate stale/truncated cached demo DB record and confirm auto-heal on GET /api/papers/{id}
    db.upsert_paper(
        paper_id=DEMO_PAPER_ID,
        sha256="stale-sha256",
        title="Old Broken Demo",
        filename="old.pdf",
        arxiv_id="2503.04192",
        page_count=2,
        status="analyzed",
        pdf_path=str(Path(db.get_paper(DEMO_PAPER_ID)["pdf_path"])),
        blocks={"p1_b0": {"block_id": "p1_b0", "page": 1, "bbox": [0.1, 0.1, 0.5, 0.2], "text": "Abstract", "type": "heading"}},
        figures=[],
        method_pages=[1],
        analysis=detail["analysis"],
    )
    healed = client.get(f"/api/papers/{DEMO_PAPER_ID}").json()
    healed_text = "\n".join(b["text"] for b in healed["blocks"].values())
    assert "Standard multi-head self-attention suffers" in healed_text
    assert "w/o Adaptive Router Gate (Random Top-k)" in healed_text

    # Verify extracted vector figure PNG is served
    figures = detail["figures"]
    assert len(figures) >= 1
    fig_resp = client.get(figures[0]["image_url"])
    assert fig_resp.status_code == 200
    assert fig_resp.headers["content-type"].startswith("image/png")
    assert fig_resp.content.startswith(b"\x89PNG")

    # Verify cached SSE analyze returns immediately without API key
    sse_resp = client.post(f"/api/papers/{paper_id}/analyze", json={"force": False, "language": "zh"})
    assert sse_resp.status_code == 200
    assert "text/event-stream" in sse_resp.headers["content-type"]
    events = _parse_sse_events(sse_resp.text)
    assert len(events) == 1
    assert events[0][0] == "done"
    assert events[0][1]["cached"] is True
    assert events[0][1]["analysis"]["paper_meta"]["id"] == paper_id


def test_upload_dedup_mock_llm_sse_and_delete(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Reject invalid non-PDF
    bad_resp = client.post(
        "/api/papers/upload",
        files={"file": ("not_a_pdf.txt", b"hello world", "text/plain")},
    )
    assert bad_resp.status_code == 400

    pdf_bytes = _make_sample_pdf_bytes()
    up1 = client.post(
        "/api/papers/upload",
        files={"file": ("dpa_paper.pdf", pdf_bytes, "application/pdf")},
    )
    assert up1.status_code == 200
    data1 = up1.json()
    assert data1["cached_analysis"] is False
    assert data1["status"] == "parsed"
    paper_id = data1["id"]

    # Duplicate upload returns same SHA-256 id
    up2 = client.post(
        "/api/papers/upload",
        files={"file": ("dpa_copy.pdf", pdf_bytes, "application/pdf")},
    )
    assert up2.status_code == 200
    assert up2.json()["id"] == paper_id

    # List contains the uploaded paper
    listed = client.get("/api/papers").json()
    assert any(p["id"] == paper_id for p in listed)

    # Missing API key yields SSE error event
    err_sse = client.post(f"/api/papers/{paper_id}/analyze", json={"force": False, "language": "zh"})
    assert err_sse.status_code == 200
    err_events = _parse_sse_events(err_sse.text)
    assert err_events[0][0] == "error"
    assert err_events[0][1]["code"] == "missing_api_key"

    # Mock LLM two-stage pipeline (testing Gemini vision flag + sanitization of bad anchors & generic terms)
    detail = client.get(f"/api/papers/{paper_id}").json()
    real_block_ids = list(detail["blocks"].keys())
    captured_calls: list[dict[str, Any]] = []

    class FakeLLMClient:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            images_b64: list[tuple[str, str]] | None = None,
            temperature: float = 0.2,
        ) -> tuple[dict[str, Any], TokenUsage]:
            captured_calls.append({"config": config, "has_images": bool(images_b64), "image_count": len(images_b64 or [])})
            if len(captured_calls) == 1:
                return (
                    {
                        "paper_meta": {
                            "title": "Direct Preference Alignment Without Reward Models",
                            "authors": ["Test Author"],
                            "paper_type": "training_method",
                            "one_line_summary": "无需显式奖励模型的直接偏好对齐训练方法。",
                            "core_problem": "PPO 需要额外奖励模型且显存开销大。",
                            "core_method": "利用偏好对构造对比损失直接优化策略模型。",
                        },
                        "key_visual_refs": ["Figure 1"],
                        "glossary_and_symbols": [
                            {
                                "id": "g_bad_generic",
                                "term": "Softmax",
                                "kind": "paper_term",
                                "plain_meaning": "通用词应被过滤",
                                "context_meaning": "应被清洗器过滤掉",
                                "first_anchor": real_block_ids[0],
                            },
                            {
                                "id": "g_dpa",
                                "term": "Direct Preference Alignment (DPA)",
                                "kind": "paper_term",
                                "plain_meaning": "直接偏好对齐",
                                "context_meaning": "跳过奖励模型直接基于偏好对训练策略。",
                                "first_anchor": "p99_nonexistent",
                                "quote": "Direct Preference Alignment",
                            },
                            {
                                "id": "g_beta",
                                "term": "beta",
                                "kind": "symbol",
                                "plain_meaning": "KL 约束温度系数",
                                "context_meaning": "控制策略偏离参考策略 pi_ref 的幅度。",
                                "first_anchor": real_block_ids[-1],
                            },
                        ],
                    },
                    TokenUsage(prompt_tokens=1200, completion_tokens=400, cached_tokens=200, total_tokens=1600),
                )
            return (
                {
                    "architecture_graph": {
                        "diagram_title": "DPA 偏好对齐训练流程",
                        "diagram_mode": "training_pipeline",
                        "nodes": [
                            {
                                "id": f"n{i}",
                                "label": f"Stage {i}",
                                "diff_tag": "proposed" if i == 3 else "backbone",
                                "group": "偏好数据与参考策略" if i <= 3 else "策略优化与损失",
                                "param_state": "frozen" if i == 2 else "trainable",
                                "in_shape": "" if i == 1 else "N/A",
                                "out_shape": "N/A",
                                "summary": f"Step {i} summary",
                                "anchor_ids": [real_block_ids[0], "p999_fake"],
                            }
                            for i in range(1, 7)
                        ],
                        "edges": [
                            {"id": f"e{i}", "source": f"n{i}", "target": f"n{i+1}", "kind": "flow"}
                            for i in range(1, 6)
                        ]
                        + [{"id": "e_bad", "source": "n1", "target": "n_missing", "kind": "flow"}],
                    },
                    "innovations": [
                        {
                            "id": "inn_1",
                            "title": "无奖励模型对比偏好损失",
                            "claim": "直接优化偏好对并降低显存占用 2.5 倍。",
                            "diff_from_baseline": "去除 PPO 独立奖励模型与价值头。",
                            "related_node_ids": ["n3", "n_ghost"],
                            "ablation_evidence": "HH-RLHF 胜率提升 +3.1%，显存降低 2.5x。",
                            "status": "verified",
                            "verification_reason": "Section 3 对比 PPO 基线给出胜率与显存实测提升。",
                            "claim_anchors": [real_block_ids[1], "fake_id"],
                            "ablation_anchors": [real_block_ids[-1]],
                        }
                    ],
                },
                TokenUsage(prompt_tokens=2400, completion_tokens=900, reasoning_tokens=300, total_tokens=3300),
            )

    monkeypatch.setattr(extractor, "default_llm_client", FakeLLMClient())

    live_resp = client.post(
        f"/api/papers/{paper_id}/analyze",
        json={"force": True, "language": "zh"},
        headers={
            "X-LLM-Provider": "gemini",
            "X-LLM-Api-Key": "AIza-fake-byok-key",
            "X-LLM-Model": "gemini-2.5-flash",
            "X-LLM-Use-Vision": "true",
        },
    )
    assert live_resp.status_code == 200
    events = _parse_sse_events(live_resp.text)
    event_names = [e[0] for e in events]
    assert "stage" in event_names
    assert event_names.count("partial") == 2
    assert event_names[-1] == "done"

    # Stage 2 received rendered 1600px JPEG page images because Gemini + use_vision=true
    # (Also note Critic ran once because e_bad was dropped, and then rolled back or updated cleanly)
    assert len(captured_calls) >= 2
    assert captured_calls[1]["config"].provider == "gemini"
    assert captured_calls[1]["has_images"] is True

    final_analysis = events[-1][1]["analysis"]
    assert final_analysis["architecture_graph"]["diagram_mode"] == "training_pipeline"
    assert final_analysis["usage_stats"]["provider"] == "gemini"
    assert final_analysis["usage_stats"]["prompt_tokens"] >= 3600
    assert final_analysis["usage_stats"]["completion_tokens"] >= 1300
    assert final_analysis["usage_stats"]["estimated_cost_cny"] is None
    assert final_analysis["usage_stats"]["estimated_cost_usd"] is None
    assert final_analysis["usage_stats"]["pricing_note"] == "仅展示接口返回的精确 Token 统计"
    assert final_analysis["innovations"][0]["verification_reason"]
    assert final_analysis["architecture_graph"]["nodes"][0]["group"] == "偏好数据与参考策略"
    assert final_analysis["architecture_graph"]["nodes"][1]["param_state"] == "frozen"
    # Generic term 'Softmax' filtered out; bad anchor repaired to real block
    glossary_terms = [g["term"] for g in final_analysis["glossary_and_symbols"]]
    assert "Softmax" not in glossary_terms
    assert "Direct Preference Alignment (DPA)" in glossary_terms
    for g in final_analysis["glossary_and_symbols"]:
        assert g["first_anchor"] in detail["blocks"]

    # Fake anchors and broken edges/related_node_ids filtered out; empty shape defaulted to N/A
    for n in final_analysis["architecture_graph"]["nodes"]:
        assert n["in_shape"] == "N/A"
        assert "p999_fake" not in n["anchor_ids"]
        assert all(a in detail["blocks"] for a in n["anchor_ids"])
    assert len(final_analysis["architecture_graph"]["edges"]) == 5
    assert final_analysis["innovations"][0]["related_node_ids"] == ["n3"]
    assert "fake_id" not in final_analysis["innovations"][0]["claim_anchors"]

    # Ensure API key was never persisted anywhere in DB record
    stored = db.get_paper(paper_id)
    assert stored is not None
    assert "AIza-fake-byok-key" not in json.dumps(stored)

    # Delete removes DB row and files
    del_resp = client.delete(f"/api/papers/{paper_id}")
    assert del_resp.status_code == 200
    assert del_resp.json()["deleted"] is True
    assert client.get(f"/api/papers/{paper_id}").status_code == 404


def test_arxiv_id_parsing_and_json_fence_cleanup(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert extract_arxiv_id("1706.03762") == "1706.03762"
    assert extract_arxiv_id("https://arxiv.org/abs/1706.03762v7") == "1706.03762v7"
    assert extract_arxiv_id("https://arxiv.org/pdf/2305.18290.pdf") == "2305.18290"
    with pytest.raises(ValueError):
        extract_arxiv_id("not-an-arxiv-link")

    parsed = parse_json_lenient("<think>reasoning...</think>\n```json\n{\"ok\": true,}\n```")
    assert parsed == {"ok": True}

    # Test /api/papers/arxiv endpoint with mocked download
    sample_bytes = _make_sample_pdf_bytes("Attention Is All You Need Mock")

    async def fake_download(url_or_id: str) -> tuple[str, bytes, str]:
        aid = extract_arxiv_id(url_or_id)
        return aid, sample_bytes, f"{aid}.pdf"

    monkeypatch.setattr("backend.main.download_arxiv_pdf", fake_download)
    resp = client.post("/api/papers/arxiv", json={"url_or_id": "https://arxiv.org/abs/1706.03762"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["arxiv_id"] == "1706.03762"
    assert body["filename"] == "1706.03762.pdf"

    # DeepSeek config resolution forces use_vision=False and respects env fallback
    monkeypatch.setenv("DEEPSEEK_API_KEY", "sk-env-ds")
    ds_cfg = resolve_llm_config(
        {"X-LLM-Provider": "deepseek", "X-LLM-Use-Vision": "true", "X-LLM-Reasoning-Effort": "high"}
    )
    assert ds_cfg.provider == "deepseek"
    assert ds_cfg.api_key == "sk-env-ds"
    assert ds_cfg.model == "deepseek-chat"
    assert ds_cfg.use_vision is False
    assert ds_cfg.reasoning_effort == "high"


def test_models_endpoint_gemini_deepseek_and_errors(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. Missing API key -> HTTP 400
    no_key = client.post("/api/models", headers={"X-LLM-Provider": "gemini"})
    assert no_key.status_code == 400
    assert "API Key" in no_key.json()["detail"]

    captured_requests: list[dict[str, Any]] = []

    class FakeAsyncClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "FakeAsyncClient":
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def get(self, url: str, params: dict[str, Any] | None = None, headers: dict[str, str] | None = None) -> httpx.Response:
            captured_requests.append({"url": url, "params": params, "headers": headers})
            req = httpx.Request("GET", url)
            if "bad-key" in str(params or "") or "bad-key" in str(headers or ""):
                return httpx.Response(401, json={"error": "invalid api key"}, request=req)

            if "generativelanguage.googleapis.com/v1beta/models" in url:
                return httpx.Response(
                    200,
                    json={
                        "models": [
                            {
                                "name": "models/text-embedding-004",
                                "displayName": "Text Embedding 004",
                                "supportedGenerationMethods": ["embedContent"],
                            },
                            {
                                "name": "models/gemini-2.5-flash",
                                "displayName": "Gemini 2.5 Flash",
                                "description": "Fast multimodal model with thinking",
                                "supportedGenerationMethods": ["generateContent", "countTokens"],
                                "thinking": True,
                            },
                            {
                                "name": "models/gemini-2.5-pro",
                                "displayName": "Gemini 2.5 Pro",
                                "description": "High-reasoning multimodal model",
                                "supportedGenerationMethods": ["generateContent"],
                                "thinking": True,
                            },
                        ]
                    },
                    request=req,
                )

            return httpx.Response(
                200,
                json={
                    "data": [
                        {"id": "deepseek-reasoner", "owned_by": "deepseek"},
                        {"id": "deepseek-chat", "owned_by": "deepseek"},
                    ]
                },
                request=req,
            )

    monkeypatch.setattr("backend.services.llm_client.httpx.AsyncClient", FakeAsyncClient)

    # 2. Gemini native model list
    gm_resp = client.post(
        "/api/models",
        headers={"X-LLM-Provider": "gemini", "X-LLM-Api-Key": "AIza-good-key"},
    )
    assert gm_resp.status_code == 200
    gm_data = gm_resp.json()
    assert gm_data["provider"] == "gemini"
    assert gm_data["source"] == "live"
    gm_ids = [m["id"] for m in gm_data["models"]]
    assert gm_ids == ["gemini-2.5-flash", "gemini-2.5-pro"]
    assert all(m["supports_vision"] and m["supports_thinking"] for m in gm_data["models"])
    assert set(gm_data["models"][0].keys()) == {"id", "display_name", "description", "supports_vision", "supports_thinking"}

    # 3. DeepSeek OpenAI-compatible /models list (supports_thinking)
    ds_resp = client.post(
        "/api/models",
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-good-ds"},
    )
    assert ds_resp.status_code == 200
    ds_data = ds_resp.json()
    assert ds_data["provider"] == "deepseek"
    assert [m["id"] for m in ds_data["models"]] == ["deepseek-chat", "deepseek-reasoner"]
    ds_by_id = {m["id"]: m for m in ds_data["models"]}
    assert ds_by_id["deepseek-chat"]["supports_thinking"] is True
    assert ds_by_id["deepseek-reasoner"]["supports_thinking"] is True
    assert ds_by_id["deepseek-reasoner"]["supports_vision"] is False

    # 4. Custom proxy Base-Url for Gemini falls back to OpenAI-compatible /models
    proxy_resp = client.post(
        "/api/models",
        headers={
            "X-LLM-Provider": "gemini",
            "X-LLM-Api-Key": "sk-proxy-key",
            "X-LLM-Base-Url": "https://proxy.example.com/v1",
        },
    )
    assert proxy_resp.status_code == 200
    assert captured_requests[-1]["url"] == "https://proxy.example.com/v1/models"

    # 5. Auth failure -> HTTP 401
    auth_fail = client.post(
        "/api/models",
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-bad-key"},
    )
    assert auth_fail.status_code == 401
    assert "鉴权失败" in auth_fail.json()["detail"]


def test_reasoning_effort_passthrough_and_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    recorded_kwargs: list[dict[str, Any]] = []

    class FakeBadRequest(Exception):
        status_code = 400

    class FakeOpenAIClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

        async def _create(self, **kwargs: Any) -> Any:
            recorded_kwargs.append(dict(kwargs))
            # Simulate provider rejecting reasoning_effort with HTTP 400 on first call for custom model
            if kwargs.get("model") == "legacy-model" and "reasoning_effort" in kwargs:
                raise FakeBadRequest("Error code: 400 - unsupported parameter: reasoning_effort")
            return SimpleNamespace(
                choices=[SimpleNamespace(message=SimpleNamespace(content='{"ok": true}'))]
            )

        async def close(self) -> None:
            return None

    monkeypatch.setattr("backend.services.llm_client.AsyncOpenAI", FakeOpenAIClient)
    llm = UnifiedLLMClient()

    # Gemini with effort="off" -> sends reasoning_effort="none", actual="off"
    gm_off = resolve_llm_config(
        {
            "X-LLM-Provider": "gemini",
            "X-LLM-Api-Key": "AIza-test",
            "X-LLM-Model": "gemini-2.5-flash",
            "X-LLM-Reasoning-Effort": "off",
        }
    )
    res1, usage1 = asyncio.run(llm.complete_json_with_usage(config=gm_off, system_prompt="sys", user_prompt="usr"))
    assert res1 == {"ok": True}
    assert recorded_kwargs[-1]["reasoning_effort"] == "none"
    assert usage1.requested_reasoning_effort == "off"
    assert usage1.actual_reasoning_effort == "off"
    assert usage1.reasoning_fallback_reason is None

    # Gemini with effort="high" -> normal passthrough, actual="high"
    gm_high = resolve_llm_config(
        {
            "X-LLM-Provider": "gemini",
            "X-LLM-Api-Key": "AIza-test",
            "X-LLM-Model": "gemini-2.5-pro",
            "X-LLM-Reasoning-Effort": "high",
        }
    )
    res_hi, usage_hi = asyncio.run(llm.complete_json_with_usage(config=gm_high, system_prompt="sys", user_prompt="usr"))
    assert res_hi == {"ok": True}
    assert recorded_kwargs[-1]["reasoning_effort"] == "high"
    assert usage_hi.requested_reasoning_effort == "high"
    assert usage_hi.actual_reasoning_effort == "high"
    assert usage_hi.reasoning_fallback_reason is None

    # Custom/OpenAI-compatible model that rejects reasoning_effort -> auto-drops, reports fallback_default + reason
    legacy_cfg = resolve_llm_config(
        {
            "X-LLM-Provider": "openai_compatible",
            "X-LLM-Api-Key": "sk-test",
            "X-LLM-Base-Url": "https://api.example.com/v1",
            "X-LLM-Model": "legacy-model",
            "X-LLM-Reasoning-Effort": "high",
        }
    )
    recorded_kwargs.clear()
    res2, usage2 = asyncio.run(llm.complete_json_with_usage(config=legacy_cfg, system_prompt="sys", user_prompt="usr"))
    assert res2 == {"ok": True}
    assert len(recorded_kwargs) == 2
    assert recorded_kwargs[0]["reasoning_effort"] == "high"
    assert "reasoning_effort" not in recorded_kwargs[1]
    assert usage2.requested_reasoning_effort == "high"
    assert usage2.actual_reasoning_effort == "fallback_default"
    assert usage2.reasoning_fallback_reason and "legacy-model" in usage2.reasoning_fallback_reason


def test_account_balance_and_latex_json_repair(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Bare LaTeX backslashes in JSON should be repaired seamlessly
    latex_json = r'{"formula": "\alpha \cdot \frac{1}{2} + \mathcal{L}_{bal}", "note": "\tau = 0.1",}'
    repaired = parse_json_lenient(latex_json)
    assert r"\alpha" in repaired["formula"]
    assert r"\frac{1}{2}" in repaired["formula"]
    assert r"\tau" in repaired["note"]

    # Missing key -> 400
    no_key = client.post("/api/account/balance", headers={"X-LLM-Provider": "deepseek"})
    assert no_key.status_code == 400

    # Gemini -> 200 supported=False
    gm = client.post(
        "/api/account/balance",
        headers={"X-LLM-Provider": "gemini", "X-LLM-Api-Key": "AIza-test-key"},
    )
    assert gm.status_code == 200
    assert gm.json()["supported"] is False
    assert gm.json()["provider"] == "gemini"

    class FakeBalanceClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "FakeBalanceClient":
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def get(self, url: str, headers: dict[str, str] | None = None) -> httpx.Response:
            req = httpx.Request("GET", url)
            if "invalid" in str(headers or ""):
                return httpx.Response(401, json={"error": "unauthorized"}, request=req)
            if "deepseek.com/user/balance" in url:
                return httpx.Response(
                    200,
                    json={
                        "is_available": True,
                        "balance_infos": [
                            {
                                "currency": "CNY",
                                "total_balance": "18.42",
                                "granted_balance": "2.00",
                                "topped_up_balance": "16.42",
                            }
                        ],
                    },
                    request=req,
                )
            return httpx.Response(
                200,
                json={"data": {"total_credits": 10.0, "total_usage": 3.25}},
                request=req,
            )

    monkeypatch.setattr("backend.services.llm_client.httpx.AsyncClient", FakeBalanceClient)

    ds = client.post(
        "/api/account/balance",
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-valid-ds"},
    )
    assert ds.status_code == 200
    ds_body = ds.json()
    assert ds_body["supported"] is True
    assert ds_body["is_available"] is True
    assert ds_body["balances"][0]["currency"] == "CNY"
    assert ds_body["balances"][0]["total_balance"] == "18.42"

    or_resp = client.post(
        "/api/account/balance",
        headers={
            "X-LLM-Provider": "openai_compatible",
            "X-LLM-Base-Url": "https://openrouter.ai/api/v1",
            "X-LLM-Api-Key": "sk-or-valid",
        },
    )
    assert or_resp.status_code == 200
    assert or_resp.json()["supported"] is True
    assert or_resp.json()["balances"][0]["total_balance"] == "6.7500"

    bad = client.post(
        "/api/account/balance",
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-invalid"},
    )
    assert bad.status_code == 401


def test_two_column_sorting_table_extraction_and_scanned_detection(tmp_path: Path) -> None:
    # Build a synthetic 2-column conference PDF with a bordered ablation table
    pdf_path = tmp_path / "two_col_table.pdf"
    doc = fitz.open()
    try:
        p = doc.new_page(width=612, height=792)
        # Full-width title
        p.insert_textbox(fitz.Rect(50, 35, 562, 75), "Two-Column NeurIPS Style Paper Title", fontsize=14, fontname="hebo")
        # Left column blocks
        p.insert_textbox(fitz.Rect(50, 100, 290, 170), "LEFT_COL_FIRST_BLOCK: Introduction to sparse attention.", fontsize=10, fontname="helv")
        p.insert_textbox(fitz.Rect(50, 190, 290, 260), "LEFT_COL_SECOND_BLOCK: Core methodology details.", fontsize=10, fontname="helv")
        # Right column blocks (same Y range as left column)
        p.insert_textbox(fitz.Rect(320, 100, 562, 170), "RIGHT_COL_FIRST_BLOCK: Experimental setup and metrics.", fontsize=10, fontname="helv")
        p.insert_textbox(fitz.Rect(320, 190, 562, 260), "RIGHT_COL_SECOND_BLOCK: Ablation study discussion.", fontsize=10, fontname="helv")

        # Full-width bordered table below columns (y=320..440)
        xs = [50, 230, 395, 562]
        ys = [320, 350, 380, 410]
        for yy in ys:
            p.draw_line(fitz.Point(xs[0], yy), fitz.Point(xs[-1], yy), width=0.8)
        for xx in xs:
            p.draw_line(fitz.Point(xx, ys[0]), fitz.Point(xx, ys[-1]), width=0.8)

        rows = [
            ["Variant", "WikiText PPL", "LongBench Acc"],
            ["Full Model", "14.2", "66.9%"],
            ["w/o Router", "15.8", "58.4%"],
        ]
        for r_idx, row in enumerate(rows):
            for c_idx, cell in enumerate(row):
                p.insert_text(fitz.Point(xs[c_idx] + 8, ys[r_idx] + 19), cell, fontsize=9, fontname="helv")
        doc.save(str(pdf_path))
    finally:
        doc.close()

    parsed = PyMuPDFParser().parse(pdf_path, paper_id="two_col_test", figures_dir=tmp_path / "figs")
    assert parsed.is_scanned is False

    ordered_texts = [b.text for b in parsed.blocks]
    idx_l1 = next(i for i, t in enumerate(ordered_texts) if "LEFT_COL_FIRST_BLOCK" in t)
    idx_l2 = next(i for i, t in enumerate(ordered_texts) if "LEFT_COL_SECOND_BLOCK" in t)
    idx_r1 = next(i for i, t in enumerate(ordered_texts) if "RIGHT_COL_FIRST_BLOCK" in t)
    idx_r2 = next(i for i, t in enumerate(ordered_texts) if "RIGHT_COL_SECOND_BLOCK" in t)
    # Left column must be read completely before right column (no interleaving)
    assert idx_l1 < idx_l2 < idx_r1 < idx_r2

    table_blocks = [b for b in parsed.blocks if b.type == "table"]
    assert len(table_blocks) >= 1
    assert "|" in table_blocks[0].text
    assert "w/o Router" in table_blocks[0].text

    # Unicode cleaning and scanned PDF detection
    assert clean_invalid_unicode("hello\x00world\ud800!") == "helloworld!"
    assert detect_is_scanned("", 5) is True
    assert detect_is_scanned("arXiv:2501.00001", 8) is True

    empty_pdf = tmp_path / "scanned_empty.pdf"
    doc2 = fitz.open()
    try:
        doc2.new_page(width=612, height=792)
        doc2.save(str(empty_pdf))
    finally:
        doc2.close()
    assert PyMuPDFParser().parse(empty_pdf).is_scanned is True


def test_section_budget_context_critic_rollback_and_graph_edit(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. Section-role-budgeted context preserves Method + Experiments/Table 2 even when Related Work is huge
    huge_blocks: dict[str, dict[str, Any]] = {
        "p1_b0": {"block_id": "p1_b0", "page": 1, "type": "heading", "text": "Abstract"},
        "p1_b1": {"block_id": "p1_b1", "page": 1, "type": "text", "text": "CORE_ABSTRACT_SUMMARY"},
        "p2_b0": {"block_id": "p2_b0", "page": 2, "type": "heading", "text": "2 Related Work"},
        "p2_b1": {"block_id": "p2_b1", "page": 2, "type": "text", "text": "RELATED_NOISE " * 2500},
        "p5_b0": {"block_id": "p5_b0", "page": 5, "type": "heading", "text": "3 Method"},
        "p5_b1": {"block_id": "p5_b1", "page": 5, "type": "text", "text": "CORE_METHOD_EQUATION " * 200},
        "p8_b0": {"block_id": "p8_b0", "page": 8, "type": "heading", "text": "4 Experiments and Ablation"},
        "p8_t0": {"block_id": "p8_t0", "page": 8, "type": "table", "text": "| Setting | PPL |\n| w/o Module | 19.4 |"},
        "p10_b0": {"block_id": "p10_b0", "page": 10, "type": "heading", "text": "References"},
        "p10_b1": {"block_id": "p10_b1", "page": 10, "type": "text", "text": "[1] Some Reference Paper 2020."},
    }
    ctx = build_stage2_context(huge_blocks, max_chars=8000)
    assert "CORE_METHOD_EQUATION" in ctx
    assert "w/o Module" in ctx
    assert "RELATED_NOISE" not in ctx
    assert "[1] Some Reference Paper 2020." not in ctx

    # Verify visual page resolver maps Figure/Table refs to exact pages
    pages = resolve_visual_pages(
        blocks=huge_blocks,
        figures=[{"figure_id": "p5_fig0", "page": 5, "caption": "Figure 1: Model Overview"}],
        key_visual_refs=["Figure 1", "Table 1"],
        method_pages=[5],
    )
    assert 5 in pages

    # 2. Critic rollback test + /api/papers/{id}/graph/edit test on demo paper
    demo = client.post("/api/papers/demo").json()
    paper_id = demo["id"]
    detail = client.get(f"/api/papers/{paper_id}").json()
    first_bid = next(iter(detail["blocks"].keys()))

    # Test Critic rollback when Critic fails
    class CriticFailClient:
        def __init__(self) -> None:
            self.calls = 0

        async def complete_json_with_usage(self, **kwargs: Any) -> tuple[dict[str, Any], TokenUsage]:
            self.calls += 1
            if self.calls == 1:
                return (
                    {
                        "paper_meta": {
                            "title": "Rollback Paper",
                            "authors": ["A"],
                            "paper_type": "architecture",
                            "one_line_summary": "s",
                            "core_problem": "p",
                            "core_method": "m",
                        },
                        "glossary_and_symbols": [],
                    },
                    TokenUsage(
                        prompt_tokens=100,
                        completion_tokens=50,
                        total_tokens=150,
                        requested_reasoning_effort="high",
                        actual_reasoning_effort="fallback_default",
                        reasoning_fallback_reason="模型 deepseek-chat 不支持自定义思考强度参数，已降级为默认模式。",
                    ),
                )
            if self.calls == 2:
                # Deliberately include an isolated node n_iso to trigger Critic pass
                return (
                    {
                        "architecture_graph": {
                            "diagram_title": "Initial Graph",
                            "diagram_mode": "network_architecture",
                            "nodes": [
                                {"id": "n1", "label": "Input", "diff_tag": "io", "group": "G1", "summary": "in", "anchor_ids": [first_bid]},
                                {"id": "n2", "label": "Core", "diff_tag": "proposed", "group": "G1", "summary": "c", "anchor_ids": [first_bid]},
                                {"id": "n3", "label": "Out", "diff_tag": "io", "group": "G2", "summary": "o", "anchor_ids": [first_bid]},
                                {"id": "n_iso", "label": "Isolated", "diff_tag": "backbone", "group": "", "summary": "iso", "anchor_ids": [first_bid]},
                            ],
                            "edges": [
                                {"id": "e1", "source": "n1", "target": "n2", "kind": "flow"},
                                {"id": "e2", "source": "n2", "target": "n3", "kind": "flow"},
                            ],
                        },
                        "innovations": [],
                    },
                    TokenUsage(prompt_tokens=200, completion_tokens=100, total_tokens=300),
                )
            # 3rd call is Critic -> simulate malformed/empty graph to trigger automatic rollback!
            return ({"architecture_graph": {"diagram_title": "Broken", "nodes": [], "edges": []}}, TokenUsage(prompt_tokens=50, completion_tokens=20, total_tokens=70))

    critic_client = CriticFailClient()
    monkeypatch.setattr(extractor, "default_llm_client", critic_client)
    sse = client.post(
        f"/api/papers/{paper_id}/analyze",
        json={"force": True, "language": "zh"},
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test-critic"},
    )
    assert sse.status_code == 200
    events = _parse_sse_events(sse.text)
    assert events[-1][0] == "done"
    assert critic_client.calls == 3  # Stage 1 + Stage 2 + 1 Critic call
    rolled_back_graph = events[-1][1]["analysis"]["architecture_graph"]
    assert rolled_back_graph["diagram_title"] == "Initial Graph"
    assert len(rolled_back_graph["nodes"]) == 4
    # Critic tokens (70) accumulated into usage_stats total (150 + 300 + 70 = 520)
    assert events[-1][1]["analysis"]["usage_stats"]["total_tokens"] == 520
    assert events[-1][1]["analysis"]["usage_stats"]["requested_reasoning_effort"] == "high"
    assert events[-1][1]["analysis"]["usage_stats"]["actual_reasoning_effort"] == "fallback_default"
    assert events[-1][1]["analysis"]["usage_stats"]["reasoning_fallback_reason"]
    assert any(ev == "stage" and "降级" in data.get("message", "") for ev, data in events)

    # 3. Test POST /api/papers/{id}/graph/edit incremental edit + SQLite persistence
    class FakeEditClient:
        async def complete_json_with_usage(self, **kwargs: Any) -> tuple[dict[str, Any], TokenUsage]:
            return (
                {
                    "architecture_graph": {
                        "diagram_title": "用户微调后的分组架构图",
                        "diagram_mode": "network_architecture",
                        "nodes": [
                            {"id": "n1", "label": "输入层", "diff_tag": "io", "group": "左侧编码组", "param_state": "none", "summary": "in", "anchor_ids": [first_bid]},
                            {"id": "n2", "label": "核心模块", "diff_tag": "proposed", "group": "左侧编码组", "param_state": "trainable", "summary": "c", "anchor_ids": [first_bid]},
                            {"id": "n3", "label": "输出层", "diff_tag": "io", "group": "右侧解码组", "param_state": "none", "summary": "o", "anchor_ids": [first_bid]},
                        ],
                        "edges": [
                            {"id": "e1", "source": "n1", "target": "n2", "kind": "flow"},
                            {"id": "e2", "source": "n2", "target": "n3", "kind": "flow"},
                        ],
                    }
                },
                TokenUsage(prompt_tokens=600, completion_tokens=200, total_tokens=800),
            )

    monkeypatch.setattr(extractor, "default_llm_client", FakeEditClient())
    edit_resp = client.post(
        f"/api/papers/{paper_id}/graph/edit",
        json={"instruction": "移除孤立节点，把剩余模块分成左侧编码组和右侧解码组"},
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test-edit"},
    )
    assert edit_resp.status_code == 200
    edit_data = edit_resp.json()
    assert edit_data["architecture_graph"]["diagram_title"] == "用户微调后的分组架构图"
    assert len(edit_data["architecture_graph"]["nodes"]) == 3
    assert edit_data["usage_stats"]["total_tokens"] == 800

    # Verify SQLite was updated with the edited graph
    stored_after = db.get_paper(paper_id)
    assert stored_after is not None
    assert stored_after["analysis"]["architecture_graph"]["diagram_title"] == "用户微调后的分组架构图"


def test_structured_error_diagnostics_all_scenarios(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def assert_valid_diag(err: dict[str, Any], expected_code: str) -> None:
        assert err["code"] == expected_code
        assert err["title"]
        assert err["message"]
        assert isinstance(err["causes"], list) and len(err["causes"]) >= 1
        assert isinstance(err["solutions"], list) and len(err["solutions"]) >= 1
        assert err["action"] in ("open_settings", "retry", "upload_local", "none")

    # 1. Invalid PDF type
    bad_type = client.post(
        "/api/papers/upload",
        files={"file": ("broken.txt", b"not a pdf", "text/plain")},
    )
    assert bad_type.status_code == 400
    assert_valid_diag(bad_type.json()["error"], "pdf_invalid_type")

    # 2. Corrupted PDF (starts with %PDF but truncated/garbled body)
    corrupt_pdf = client.post(
        "/api/papers/upload",
        files={"file": ("corrupt.pdf", b"%PDF-1.7\n%%garbled_broken_body_without_xref", "application/pdf")},
    )
    assert corrupt_pdf.status_code == 422
    assert_valid_diag(corrupt_pdf.json()["error"], "pdf_corrupted")

    # 3. Invalid arXiv ID
    bad_arxiv = client.post("/api/papers/arxiv", json={"url_or_id": "https://example.com/not-arxiv"})
    assert bad_arxiv.status_code == 400
    assert_valid_diag(bad_arxiv.json()["error"], "arxiv_invalid_id")

    # 4. arXiv download timeout failure
    async def timeout_download(_url: str) -> tuple[str, bytes, str]:
        raise httpx.ReadTimeout("timed out")

    monkeypatch.setattr("backend.main.download_arxiv_pdf", timeout_download)
    dl_fail = client.post("/api/papers/arxiv", json={"url_or_id": "1706.03762"})
    assert dl_fail.status_code == 502
    assert_valid_diag(dl_fail.json()["error"], "arxiv_download_failed")

    # 5. Missing API key on /api/models + SSE /analyze
    no_key = client.post("/api/models", headers={"X-LLM-Provider": "gemini"})
    assert no_key.status_code == 400
    assert_valid_diag(no_key.json()["error"], "missing_api_key")
    assert no_key.json()["error"]["action"] == "open_settings"

    demo = client.post("/api/papers/demo").json()
    sse_no_key = client.post(
        f"/api/papers/{demo['id']}/analyze",
        json={"force": True, "language": "zh"},
        headers={"X-LLM-Provider": "deepseek"},
    )
    assert sse_no_key.status_code == 200
    sse_events = _parse_sse_events(sse_no_key.text)
    assert sse_events[0][0] == "error"
    assert_valid_diag(sse_events[0][1], "missing_api_key")

    # 6. Classifier unit checks: auth_failed, insufficient_balance, rate_limited, network_or_timeout, llm_json_parse_failed
    s401, d401 = diagnose_llm_exception(LLMCallError("401 invalid_api_key sk-secret123456789", status_code=401), provider="deepseek", api_key="sk-secret123456789")
    assert s401 == 401
    assert_valid_diag(d401.model_dump(), "auth_failed")
    assert "sk-secret123456789" not in d401.message

    s402, d402 = diagnose_llm_exception(LLMCallError("Insufficient Balance", status_code=402), provider="deepseek")
    assert s402 == 402
    assert_valid_diag(d402.model_dump(), "insufficient_balance")

    s429, d429 = diagnose_llm_exception(LLMCallError("Too Many Requests", status_code=429), provider="gemini")
    assert s429 == 429
    assert_valid_diag(d429.model_dump(), "rate_limited")

    s_net, d_net = diagnose_llm_exception(httpx.ConnectTimeout("connect timed out"), provider="gemini")
    assert s_net == 502
    assert_valid_diag(d_net.model_dump(), "network_or_timeout")

    s_json, d_json = diagnose_llm_exception(LLMJsonParseError("模型返回的 JSON 无法解析"), provider="deepseek")
    assert s_json == 502
    assert_valid_diag(d_json.model_dump(), "llm_json_parse_failed")


def test_glm_thinking_mapping_streaming_cancellation_and_recommendations(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # 1. Verify GLM capability recognition & zero-cost local recommendations on /api/models
    class FakeGlmModelsClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "FakeGlmModelsClient":
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def get(self, url: str, headers: dict[str, str] | None = None, params: Any = None) -> httpx.Response:
            req = httpx.Request("GET", url)
            return httpx.Response(
                200,
                json={
                    "data": [
                        {"id": "glm-4.5-air", "owned_by": "zhipu"},
                        {"id": "glm-4.7", "owned_by": "zhipu"},
                        {"id": "glm-4.6v", "owned_by": "zhipu"},
                    ]
                },
                request=req,
            )

    monkeypatch.setattr("backend.services.llm_client.httpx.AsyncClient", FakeGlmModelsClient)
    glm_models = client.post(
        "/api/models",
        headers={
            "X-LLM-Provider": "openai_compatible",
            "X-LLM-Base-Url": "https://open.bigmodel.cn/api/paas/v4",
            "X-LLM-Api-Key": "zhipu-test-key",
        },
    )
    assert glm_models.status_code == 200
    by_id = {m["id"]: m for m in glm_models.json()["models"]}
    assert by_id["glm-4.7"]["supports_thinking"] is True
    assert by_id["glm-4.6v"]["supports_vision"] is True
    assert by_id["glm-4.6v"]["supports_thinking"] is True
    assert "recommended" not in by_id["glm-4.7"]
    assert "recommend_reason" not in by_id["glm-4.7"]

    # 2. Verify GLM thinking parameter mapping, streaming reasoning_content, max_retries=0, and cancel_check
    init_records: list[dict[str, Any]] = []
    call_records: list[dict[str, Any]] = []
    stream_closed_flags: list[bool] = []

    class FakeBadRequest(Exception):
        status_code = 400

    class FakeAsyncStream:
        def __init__(self, chunks: list[Any]) -> None:
            self._chunks = list(chunks)
            self._idx = 0

        def __aiter__(self) -> "FakeAsyncStream":
            return self

        async def __anext__(self) -> Any:
            if self._idx >= len(self._chunks):
                raise StopAsyncIteration
            ch = self._chunks[self._idx]
            self._idx += 1
            return ch

        async def close(self) -> None:
            stream_closed_flags.append(True)

    class FakeStreamingOpenAI:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            init_records.append(dict(kwargs))
            self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

        async def _create(self, **kwargs: Any) -> Any:
            call_records.append(dict(kwargs))
            # Simulate GLM rejecting reasoning_effort="medium" with 400
            if kwargs.get("reasoning_effort") == "medium":
                raise FakeBadRequest("Error code: 400 - unsupported reasoning_effort: medium")
            chunks = [
                SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(reasoning_content="step 1 thinking", content=None))], usage=None),
                SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(reasoning_content=None, content='{"ok": '))], usage=None),
                SimpleNamespace(
                    choices=[SimpleNamespace(delta=SimpleNamespace(reasoning_content=None, content="true}"))],
                    usage=SimpleNamespace(
                        prompt_tokens=500,
                        completion_tokens=120,
                        total_tokens=620,
                        completion_tokens_details=SimpleNamespace(reasoning_tokens=80),
                    ),
                ),
            ]
            return FakeAsyncStream(chunks)

        async def close(self) -> None:
            return None

    monkeypatch.setattr("backend.services.llm_client.AsyncOpenAI", FakeStreamingOpenAI)
    llm = UnifiedLLMClient()

    # GLM off -> extra_body={"thinking": {"type": "disabled"}}
    cfg_off = resolve_llm_config(
        {
            "X-LLM-Provider": "openai_compatible",
            "X-LLM-Base-Url": "https://open.bigmodel.cn/api/paas/v4",
            "X-LLM-Api-Key": "zhipu-key",
            "X-LLM-Model": "glm-4.7",
            "X-LLM-Reasoning-Effort": "off",
        }
    )
    res_off, usage_off = asyncio.run(llm.complete_json_with_usage(config=cfg_off, system_prompt="s", user_prompt="u"))
    assert res_off == {"ok": True}
    assert init_records[-1]["max_retries"] == 0
    assert call_records[-1]["stream"] is True
    assert call_records[-1]["extra_body"] == {"thinking": {"type": "disabled"}}
    assert usage_off.actual_reasoning_effort == "off"
    assert usage_off.total_tokens == 620
    assert usage_off.reasoning_tokens == 80

    # GLM medium -> 400 on medium, auto-falls back to low with clear official-tier reason & warning log
    call_records.clear()
    cfg_med = resolve_llm_config(
        {
            "X-LLM-Provider": "openai_compatible",
            "X-LLM-Base-Url": "https://open.bigmodel.cn/api/paas/v4",
            "X-LLM-Api-Key": "zhipu-secret-key",
            "X-LLM-Model": "glm-5.3-flash",
            "X-LLM-Reasoning-Effort": "medium",
        }
    )
    with caplog.at_level("WARNING", logger="backend.services.llm_client"):
        res_med, usage_med = asyncio.run(llm.complete_json_with_usage(config=cfg_med, system_prompt="s", user_prompt="u"))
    assert res_med == {"ok": True}
    assert len(call_records) == 2
    assert call_records[0]["reasoning_effort"] == "medium"
    assert call_records[1]["reasoning_effort"] == "low"
    assert call_records[1]["extra_body"] == {"thinking": {"type": "enabled"}}
    assert usage_med.requested_reasoning_effort == "medium"
    assert usage_med.actual_reasoning_effort == "low"
    assert usage_med.reasoning_fallback_reason and "low / high / max" in usage_med.reasoning_fallback_reason
    assert any("thinking candidate fallback" in rec.message for rec in caplog.records)
    assert all("zhipu-secret-key" not in rec.message for rec in caplog.records)

    # Streaming cancellation closes upstream stream immediately
    stream_closed_flags.clear()
    with pytest.raises(AnalysisCancelledError):
        asyncio.run(
            llm.complete_json_with_usage(
                config=cfg_off,
                system_prompt="s",
                user_prompt="u",
                cancel_check=lambda: True,
            )
        )
    assert len(stream_closed_flags) >= 1


def test_stage1_checkpoint_resume_and_model_switch_rerun(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pdf_bytes = _make_sample_pdf_bytes("Checkpoint Resume Architecture Paper")
    up = client.post(
        "/api/papers/upload",
        files={"file": ("resume_test.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]
    detail = client.get(f"/api/papers/{paper_id}").json()
    first_bid = next(iter(detail["blocks"].keys()))

    stage1_payload = {
        "paper_meta": {
            "title": "Checkpoint Resume Architecture Paper",
            "authors": ["Alice"],
            "paper_type": "architecture",
            "one_line_summary": "Stage 1 断点测试论文速览。",
            "core_problem": "长思考耗时容易中断。",
            "core_method": "保存 Stage 1 断点支持续跑 Stage 2。",
        },
        "glossary_and_symbols": [
            {
                "id": "t1",
                "term": "Stage Checkpoint",
                "kind": "paper_term",
                "plain_meaning": "阶段断点",
                "context_meaning": "保存 Stage 1 输出避免重复计费。",
                "first_anchor": first_bid,
            }
        ],
    }
    stage2_payload = {
        "architecture_graph": {
            "diagram_title": "断点续跑测试架构图",
            "diagram_mode": "network_architecture",
            "nodes": [
                {"id": f"n{i}", "label": f"模块 {i}", "diff_tag": "proposed" if i == 2 else "backbone", "group": "主阶段", "param_state": "trainable", "summary": f"s{i}", "anchor_ids": [first_bid]}
                for i in range(1, 7)
            ],
            "edges": [{"id": f"e{i}", "source": f"n{i}", "target": f"n{i+1}", "kind": "flow"} for i in range(1, 6)],
        },
        "innovations": [
            {
                "id": "inn_1",
                "title": "断点续跑机制",
                "claim": "避免 Stage 1 重复计费。",
                "diff_from_baseline": "Stage 1 后落盘 partial_json。",
                "related_node_ids": ["n2"],
                "ablation_evidence": "减少 50% 重跑成本。",
                "status": "verified",
                "verification_reason": "测试直接验证。",
                "claim_anchors": [first_bid],
                "ablation_anchors": [first_bid],
            }
        ],
    }

    # 1. First run: Stage 1 succeeds, Stage 2 fails -> checkpoint must be preserved with status="partial"
    run1_calls = 0

    class FailOnStage2Client:
        async def complete_json_with_usage(self, **kwargs: Any) -> tuple[dict[str, Any], TokenUsage]:
            nonlocal run1_calls
            run1_calls += 1
            if run1_calls == 1:
                return stage1_payload, TokenUsage(prompt_tokens=300, completion_tokens=100, total_tokens=400, requested_reasoning_effort="low", actual_reasoning_effort="low")
            raise LLMCallError("simulated stage 2 interruption", status_code=502)

    monkeypatch.setattr(extractor, "default_llm_client", FailOnStage2Client())
    sse1 = client.post(
        f"/api/papers/{paper_id}/analyze",
        json={"force": False, "resume": True, "language": "zh"},
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-resume", "X-LLM-Model": "deepseek-chat"},
    )
    assert sse1.status_code == 200
    events1 = _parse_sse_events(sse1.text)
    assert events1[-1][0] == "error"

    after_fail = client.get(f"/api/papers/{paper_id}").json()
    assert after_fail["paper"]["status"] == "partial"
    assert after_fail["paper"]["has_partial"] is True
    assert after_fail["paper"]["last_provider"] == "deepseek"
    assert after_fail["paper"]["last_model"] == "deepseek-chat"
    assert after_fail["partial_analysis"] is not None
    assert after_fail["partial_analysis"]["paper_meta"]["one_line_summary"] == "Stage 1 断点测试论文速览。"

    # 2. Resume with SAME provider+model -> skips Stage 1 (only 1 LLM call for Stage 2!)
    resume_calls = 0

    class ResumeStage2OnlyClient:
        async def complete_json_with_usage(self, **kwargs: Any) -> tuple[dict[str, Any], TokenUsage]:
            nonlocal resume_calls
            resume_calls += 1
            return stage2_payload, TokenUsage(prompt_tokens=500, completion_tokens=200, total_tokens=700, requested_reasoning_effort="low", actual_reasoning_effort="low")

    monkeypatch.setattr(extractor, "default_llm_client", ResumeStage2OnlyClient())
    sse2 = client.post(
        f"/api/papers/{paper_id}/analyze",
        json={"force": False, "resume": True, "language": "zh"},
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-resume", "X-LLM-Model": "deepseek-chat"},
    )
    assert sse2.status_code == 200
    events2 = _parse_sse_events(sse2.text)
    assert events2[-1][0] == "done"
    assert resume_calls == 1  # Stage 1 was skipped!
    # Stage 1 (400) + Stage 2 (700) tokens combined
    assert events2[-1][1]["analysis"]["usage_stats"]["total_tokens"] == 1100

    after_done = client.get(f"/api/papers/{paper_id}").json()
    assert after_done["paper"]["status"] == "analyzed"
    assert after_done["paper"]["has_partial"] is False
    assert after_done["partial_analysis"] is None

    # 3. Switching to a DIFFERENT model with an existing partial checkpoint runs full Stage 1 + Stage 2 (2 calls)
    db.save_partial_analysis(
        paper_id,
        {
            "paper_meta": stage1_payload["paper_meta"],
            "glossary_and_symbols": stage1_payload["glossary_and_symbols"],
            "key_visual_refs": [],
            "stage1_usage": {},
            "provider": "deepseek",
            "model": "deepseek-chat",
        },
        provider="deepseek",
        model="deepseek-chat",
        status="partial",
    )
    # Clear final analysis to simulate incomplete paper with deepseek checkpoint
    with db._connect() as conn:
        conn.execute("UPDATE papers SET analysis_json = NULL WHERE id = ?", (paper_id,))
        conn.commit()

    switch_calls = 0

    class SwitchModelFullClient:
        async def complete_json_with_usage(self, **kwargs: Any) -> tuple[dict[str, Any], TokenUsage]:
            nonlocal switch_calls
            switch_calls += 1
            if switch_calls == 1:
                return stage1_payload, TokenUsage(prompt_tokens=200, completion_tokens=80, total_tokens=280)
            return stage2_payload, TokenUsage(prompt_tokens=400, completion_tokens=150, total_tokens=550)

    monkeypatch.setattr(extractor, "default_llm_client", SwitchModelFullClient())
    sse3 = client.post(
        f"/api/papers/{paper_id}/analyze",
        json={"force": False, "resume": True, "language": "zh"},
        headers={"X-LLM-Provider": "gemini", "X-LLM-Api-Key": "AIza-switch", "X-LLM-Model": "gemini-2.5-flash", "X-LLM-Use-Vision": "false"},
    )
    assert sse3.status_code == 200
    events3 = _parse_sse_events(sse3.text)
    assert events3[-1][0] == "done"
    assert switch_calls == 2  # Did NOT reuse DeepSeek checkpoint on Gemini!


def test_real_async_openai_client_instantiation_and_arxiv_cancel() -> None:
    """Ensure real AsyncOpenAI construction (unmocked, httpx2 compatible) and arXiv cancellation work."""
    from openai import AsyncOpenAI

    async def _verify_real_clients() -> None:
        direct = AsyncOpenAI(
            api_key="test-key",
            base_url="https://api.deepseek.com/v1",
            timeout=180.0,
            max_retries=0,
        )
        await direct.close()

        cfg = resolve_llm_config(
            {
                "X-LLM-Provider": "deepseek",
                "X-LLM-Api-Key": "test-key",
                "X-LLM-Model": "deepseek-chat",
            }
        )
        built = create_openai_client(cfg)
        assert built.max_retries == 0
        await built.close()

        # Verify arXiv download respects cancel_check before/during streaming
        with pytest.raises(ArxivDownloadCancelledError):
            await download_arxiv_pdf("1706.03762", cancel_check=lambda: True)

    asyncio.run(_verify_real_clients())


def test_production_spa_hosting_and_pythonw_logging(
    client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import sys
    import desktop_app

    # 1. Verify FastAPI serves frontend/dist/index.html, static assets, and keeps /api/* working
    resp_root = client.get("/")
    assert resp_root.status_code == 200
    assert "text/html" in resp_root.headers["content-type"]
    assert "PaperLens" in resp_root.text

    resp_fav = client.get("/favicon.svg")
    assert resp_fav.status_code == 200
    assert "image/svg+xml" in resp_fav.headers["content-type"]

    # Non-existent /api/* must return 404 JSON, never index.html
    resp_bad_api = client.get("/api/does-not-exist")
    assert resp_bad_api.status_code == 404

    # /api/health continues to coexist with SPA catch-all
    assert client.get("/api/health").status_code == 200

    # 2. Verify desktop_app logging does not crash when sys.stdout/sys.stderr are None (pythonw.exe)
    orig_out, orig_err = sys.stdout, sys.stderr
    try:
        sys.stdout = None  # type: ignore[assignment]
        sys.stderr = None  # type: ignore[assignment]
        log_file = tmp_path / "desktop_test.log"
        logger = desktop_app.configure_desktop_logging(log_file)
        logger.info("pythonw null-stdout test message")
        print("stdout print under pythonw")
        assert log_file.exists()
    finally:
        sys.stdout = orig_out
        sys.stderr = orig_err

    # 3. Verify generated desktop icon exists and is a valid multi-res ICO header
    ico_path = desktop_app.ICON_PATH
    assert ico_path.is_file()
    ico_bytes = ico_path.read_bytes()
    assert len(ico_bytes) > 1000
    assert ico_bytes[:4] == b"\x00\x00\x01\x00"


def test_multidomain_routing_banned_terms_and_checkpoint_preset(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pdf_bytes = _make_sample_pdf_bytes("CRISPR-Cas13 Targeted RNA Knockdown in Primary Human Cells")
    up = client.post(
        "/api/papers/upload",
        files={"file": ("biomed_study.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]
    detail = client.get(f"/api/papers/{paper_id}").json()
    first_bid = next(iter(detail["blocks"].keys()))

    captured_prompts: list[dict[str, Any]] = []

    class BiomedRoutingLLMClient:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            images_b64: Any = None,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            captured_prompts.append({"system": system_prompt, "user": user_prompt})
            if len(captured_prompts) == 1:
                return (
                    {
                        "paper_meta": {
                            "title": "CRISPR-Cas13 Targeted RNA Knockdown",
                            "authors": ["Dr. Li"],
                            "domain": "biomed",
                            "paper_type": "experimental_study",
                            "one_line_summary": "评估新型 Cas13 变体在原代人细胞中的 RNA 敲低特异性。",
                            "core_problem": "现有 Cas13 存在显著旁切脱靶效应。",
                            "core_method": "定向进化筛选低旁切活性变体并设立阴性/阳性对照组验证。",
                        },
                        "glossary_and_symbols": [
                            {
                                "id": "t_pbs",
                                "term": "PBS",
                                "kind": "paper_term",
                                "plain_meaning": "磷酸盐缓冲液（生物医学通识应被过滤）",
                                "context_meaning": "常规缓冲液",
                                "first_anchor": first_bid,
                            },
                            {
                                "id": "t_cnn_allowed",
                                "term": "CNN",
                                "kind": "paper_term",
                                "plain_meaning": "非 ai_cs 域不应误杀 DL 词（如钙调蛋白相关缩写）",
                                "context_meaning": "生物医学特定语境保留",
                                "first_anchor": first_bid,
                            },
                            {
                                "id": "t_cas13",
                                "term": "hfCas13d",
                                "kind": "paper_term",
                                "plain_meaning": "高保真 Cas13d 核酸酶",
                                "context_meaning": "本文核心改造效应蛋白。",
                                "first_anchor": first_bid,
                            },
                        ],
                    },
                    TokenUsage(prompt_tokens=400, completion_tokens=150, total_tokens=550),
                )
            return (
                {
                    "architecture_graph": {
                        "diagram_title": "hfCas13d 体外筛选与体内对照实验流程",
                        "diagram_mode": "experimental_protocol",
                        "nodes": [
                            {"id": f"n{i}", "label": f"实验阶段 {i}", "diff_tag": "proposed" if i == 3 else "backbone", "group": "体外筛选" if i <= 3 else "体内验证", "param_state": "none", "in_shape": "n=24" if i == 1 else "N/A", "out_shape": "N/A", "summary": f"步骤 {i}", "anchor_ids": [first_bid]}
                            for i in range(1, 7)
                        ],
                        "edges": [
                            {"id": f"e{i}", "source": f"n{i}", "target": f"n{i+1}", "kind": "flow"}
                            for i in range(1, 6)
                        ],
                    },
                    "innovations": [
                        {
                            "id": "inn_bio_1",
                            "title": "低旁切活性 hfCas13d 显著降低转录组脱靶",
                            "claim": "在保持 90% 靶基因敲低效率的同时将脱靶数降低 85%。",
                            "diff_from_baseline": "相较野生型 RfxCas13d 引入两个定点突变。",
                            "related_node_ids": ["n3"],
                            "ablation_evidence": "n=6 生物学重复，RNA-seq 对比野生型对照 p<0.001。",
                            "status": "verified",
                            "verification_reason": "包含野生型与空白对照、n=6 生物学重复及 p<0.001 显著性检验。",
                            "claim_anchors": [first_bid],
                            "ablation_anchors": [first_bid],
                        }
                    ],
                },
                TokenUsage(prompt_tokens=600, completion_tokens=250, total_tokens=850),
            )

    monkeypatch.setattr(extractor, "default_llm_client", BiomedRoutingLLMClient())
    sse = client.post(
        f"/api/papers/{paper_id}/analyze",
        json={"force": True, "language": "zh", "domain_preset": "auto"},
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-bio-test"},
    )
    assert sse.status_code == 200
    events = _parse_sse_events(sse.text)
    assert events[-1][0] == "done"

    # Stage 1 prompt ran in auto mode; Stage 2 prompt routed to biomed!
    assert len(captured_prompts) == 2
    assert "paper_meta.domain" in captured_prompts[0]["system"]
    assert 'domain = "biomed"' in captured_prompts[1]["system"]
    assert "样本量" in captured_prompts[1]["system"] or "显著性" in captured_prompts[1]["system"]

    analysis = events[-1][1]["analysis"]
    assert analysis["paper_meta"]["domain"] == "biomed"
    assert analysis["paper_meta"]["domain_preset"] == "auto"
    assert analysis["paper_meta"]["paper_type"] == "experimental_study"
    assert analysis["architecture_graph"]["diagram_mode"] == "experimental_protocol"

    terms = [g["term"] for g in analysis["glossary_and_symbols"]]
    assert "PBS" not in terms  # biomed banned term filtered
    assert "CNN" in terms      # DL banned term NOT filtered in biomed!
    assert "hfCas13d" in terms

    # Verify SQLite list & detail expose domain/paper_type
    listed = client.get("/api/papers").json()
    matched = next(p for p in listed if p["id"] == paper_id)
    assert matched["domain"] == "biomed"
    assert matched["domain_preset"] == "auto"
    assert matched["paper_type"] == "experimental_study"

    # Verify Stage 1 checkpoint resume validates domain_preset consistency:
    # Save partial checkpoint with domain_preset="auto", then request domain_preset="econ_social" -> must NOT reuse!
    db.save_partial_analysis(
        paper_id,
        {
            "paper_meta": analysis["paper_meta"],
            "glossary_and_symbols": analysis["glossary_and_symbols"],
            "key_visual_refs": [],
            "stage1_usage": {},
            "provider": "deepseek",
            "model": "deepseek-chat",
            "domain_preset": "auto",
        },
        provider="deepseek",
        model="deepseek-chat",
        status="partial",
    )
    with db._connect() as conn:
        conn.execute("UPDATE papers SET analysis_json = NULL WHERE id = ?", (paper_id,))
        conn.commit()

    econ_calls: list[str] = []

    class EconPresetClient:
        async def complete_json_with_usage(self, *, system_prompt: str, **kwargs: Any) -> tuple[dict[str, Any], TokenUsage]:
            econ_calls.append(system_prompt)
            if len(econ_calls) == 1:
                return (
                    {
                        "paper_meta": {
                            "title": "DID Empirical Paper",
                            "authors": ["Prof. Wang"],
                            "domain": "ai_cs",  # Intentionally wrong; locked econ_social preset must override!
                            "paper_type": "empirical_analysis",
                            "one_line_summary": "政策冲击的因果效应评估。",
                            "core_problem": "内生性偏差。",
                            "core_method": "双重差分与稳健性检验。",
                        },
                        "glossary_and_symbols": [],
                    },
                    TokenUsage(prompt_tokens=100, completion_tokens=50, total_tokens=150),
                )
            return (
                {
                    "architecture_graph": {
                        "diagram_title": "因果识别框架",
                        "diagram_mode": "research_framework",
                        "nodes": [
                            {"id": f"n{i}", "label": f"环节 {i}", "diff_tag": "proposed" if i == 2 else "backbone", "group": "识别与检验", "param_state": "none", "summary": "s", "anchor_ids": [first_bid]}
                            for i in range(1, 7)
                        ],
                        "edges": [{"id": f"e{i}", "source": f"n{i}", "target": f"n{i+1}", "kind": "flow"} for i in range(1, 6)],
                    },
                    "innovations": [],
                },
                TokenUsage(prompt_tokens=100, completion_tokens=50, total_tokens=150),
            )

    monkeypatch.setattr(extractor, "default_llm_client", EconPresetClient())
    sse_econ = client.post(
        f"/api/papers/{paper_id}/analyze",
        json={"force": False, "resume": True, "language": "zh", "domain_preset": "econ_social"},
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-econ-test", "X-LLM-Model": "deepseek-chat"},
    )
    assert sse_econ.status_code == 200
    events_econ = _parse_sse_events(sse_econ.text)
    assert events_econ[-1][0] == "done"
    assert len(econ_calls) == 2  # Did NOT reuse "auto" checkpoint for "econ_social"!
    assert 'domain = "econ_social"' in econ_calls[0]
    assert 'domain = "econ_social"' in econ_calls[1]
    assert "稳健性检验" in econ_calls[1]
    assert events_econ[-1][1]["analysis"]["paper_meta"]["domain"] == "econ_social"
    assert events_econ[-1][1]["analysis"]["paper_meta"]["domain_preset"] == "econ_social"


def test_legacy_dl_cache_and_sqlite_migration_zero_error(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import sqlite3

    data_dir = tmp_path / "legacy_data"
    pdfs_dir = data_dir / "pdfs"
    pdfs_dir.mkdir(parents=True, exist_ok=True)
    db_file = data_dir / "papers.db"

    monkeypatch.setenv("PAPER_APP_DATA_DIR", str(data_dir))
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

    paper_id = "legacy1234567890"
    real_pdf_path = pdfs_dir / f"{paper_id}.pdf"
    real_pdf_path.write_bytes(_make_sample_pdf_bytes("Legacy V1 Transformer Paper"))

    legacy_analysis = {
        "paper_meta": {
            "id": paper_id,
            "title": "Legacy V1 Transformer Paper",
            "authors": ["Vaswani"],
            "arxiv_id": "1706.03762",
            "paper_type": "architecture",
            "one_line_summary": "旧版无 domain 字段缓存。",
            "core_problem": "RNN 无法并行。",
            "core_method": "纯自注意力架构。",
        },
        "architecture_graph": {
            "diagram_title": "Transformer Architecture",
            "diagram_mode": "network_architecture",
            "nodes": [
                {
                    "id": "n1",
                    "label": "Self-Attention",
                    "diff_tag": "proposed",
                    "group": "Encoder",
                    "param_state": "trainable",
                    "in_shape": "(B, L, d)",
                    "out_shape": "(B, L, d)",
                    "summary": "Core attention",
                    "anchor_ids": ["p1_b0"],
                }
            ],
            "edges": [],
        },
        "innovations": [],
        "glossary_and_symbols": [],
    }

    # Build a v1.0 SQLite table WITHOUT the 6 new columns and with a stale non-existent absolute pdf_path
    with sqlite3.connect(str(db_file)) as conn:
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
        conn.execute(
            """
            INSERT INTO papers VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                paper_id,
                "legacy-sha256",
                "Legacy V1 Transformer Paper",
                "1706.03762.pdf",
                "1706.03762",
                1,
                "analyzed",
                0,
                "Z:\\moved_old_machine\\backend\\data\\pdfs\\legacy1234567890.pdf",
                json.dumps({"p1_b0": {"block_id": "p1_b0", "page": 1, "bbox": [0.1, 0.1, 0.8, 0.2], "text": "Legacy block", "type": "text"}}),
                "[]",
                "[1]",
                json.dumps(legacy_analysis, ensure_ascii=False),
                None,
                "deepseek",
                "deepseek-chat",
                "2025-01-01T00:00:00+00:00",
                "2025-01-01T00:00:00+00:00",
            ),
        )
        conn.commit()

    # Migration via init_db + TestClient lifespan must succeed cleanly
    db.init_db()
    with TestClient(app) as tc:
        listed = tc.get("/api/papers").json()
        assert len(listed) == 1
        assert listed[0]["id"] == paper_id
        assert listed[0]["domain"] == "ai_cs"
        assert listed[0]["paper_type"] == "architecture"
        assert listed[0]["source_type"] == "arxiv"
        assert listed[0]["source_id"] == "1706.03762"

        detail_resp = tc.get(f"/api/papers/{paper_id}")
        assert detail_resp.status_code == 200
        detail = detail_resp.json()
        assert detail["analysis"]["paper_meta"]["domain"] == "ai_cs"
        assert detail["analysis"]["paper_meta"]["domain_preset"] == "auto"

        # Stale moved absolute pdf_path falls back seamlessly to get_pdfs_dir()/{paper_id}.pdf
        pdf_resp = tc.get(f"/api/papers/{paper_id}/pdf")
        assert pdf_resp.status_code == 200
        assert pdf_resp.content.startswith(b"%PDF")


def test_unified_import_url_sources_paywall_and_ssrf(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend.services import paper_importer

    # Allow mocked external hostnames to resolve to a public IP in offline sandbox
    monkeypatch.setattr(paper_importer, "_resolve_host_ips", lambda host: ["93.184.216.34"])

    arxiv_pdf = _make_sample_pdf_bytes("Unified Import arXiv Paper")
    bio_pdf = _make_sample_pdf_bytes("Unified Import bioRxiv Paper")
    pmc_pdf = _make_sample_pdf_bytes("Unified Import PMC Paper")
    doi_pdf = _make_sample_pdf_bytes("Unified Import OpenAlex OA DOI Paper")
    direct_pdf = _make_sample_pdf_bytes("Unified Import Direct URL Paper")

    async def fake_arxiv_dl(url_or_id: str, cancel_check: Any = None) -> tuple[str, bytes, str]:
        aid = extract_arxiv_id(url_or_id)
        return aid, arxiv_pdf, f"{aid}.pdf"

    monkeypatch.setattr(paper_importer, "download_arxiv_pdf", fake_arxiv_dl)

    class FakeStreamResp:
        def __init__(self, status_code: int, body: bytes, headers: dict[str, str] | None = None, url: str = "") -> None:
            self.status_code = status_code
            self._body = body
            self.headers = {k.lower(): v for k, v in (headers or {}).items()}
            self._url = url

        async def __aenter__(self) -> "FakeStreamResp":
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        def raise_for_status(self) -> None:
            if self.status_code >= 400:
                req = httpx.Request("GET", self._url or "https://example.org")
                raise httpx.HTTPStatusError(f"HTTP {self.status_code}", request=req, response=httpx.Response(self.status_code, request=req))

        async def aiter_bytes(self, chunk_size: int = 65536) -> Any:
            for i in range(0, len(self._body), chunk_size):
                yield self._body[i : i + chunk_size]

    class FakeImporterHttpClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "FakeImporterHttpClient":
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def get(self, url: str, headers: dict[str, str] | None = None) -> httpx.Response:
            req = httpx.Request("GET", url)
            if "10.1038/s41586-oa-test" in url:
                return httpx.Response(
                    200,
                    json={
                        "display_name": "Open Access Nature Paper",
                        "doi": "https://doi.org/10.1038/s41586-oa-test",
                        "open_access": {"is_oa": True, "oa_url": "https://oa.example.org/nature.pdf"},
                        "best_oa_location": {
                            "pdf_url": "https://oa.example.org/nature.pdf",
                            "landing_page_url": "https://www.nature.com/articles/s41586-oa-test",
                        },
                    },
                    request=req,
                )
            if "10.1126/science.paywalled" in url:
                return httpx.Response(
                    200,
                    json={
                        "display_name": "Closed Access Science Paper",
                        "doi": "https://doi.org/10.1126/science.paywalled",
                        "open_access": {"is_oa": False, "oa_url": None},
                        "best_oa_location": None,
                        "primary_location": {"landing_page_url": "https://www.science.org/doi/10.1126/science.paywalled"},
                    },
                    request=req,
                )
            return httpx.Response(404, json={"error": "not found"}, request=req)

        def stream(self, method: str, url: str, headers: dict[str, str] | None = None) -> FakeStreamResp:
            if "biorxiv.org/content/10.1101/2024.01.01.573800v1.full.pdf" in url:
                return FakeStreamResp(200, bio_pdf, {"content-type": "application/pdf"}, url)
            if "pmc.ncbi.nlm.nih.gov/articles/PMC7094941/pdf/" in url:
                return FakeStreamResp(200, pmc_pdf, {"content-type": "application/pdf"}, url)
            if "oa.example.org/nature.pdf" in url:
                return FakeStreamResp(200, doi_pdf, {"content-type": "application/pdf"}, url)
            if "example.org/files/direct.pdf" in url:
                return FakeStreamResp(200, direct_pdf, {"content-type": "application/pdf"}, url)
            if "example.org/files/not_pdf.html" in url:
                return FakeStreamResp(200, b"<html><body>Login required</body></html>", {"content-type": "text/html"}, url)
            if "example.org/files/huge.pdf" in url:
                return FakeStreamResp(200, b"%PDF-1.7", {"content-length": str(90 * 1024 * 1024)}, url)
            if "example.org/redirect-to-internal" in url:
                return FakeStreamResp(302, b"", {"location": "http://127.0.0.1:8765/internal.pdf"}, url)
            return FakeStreamResp(404, b"", {}, url)

    monkeypatch.setattr(paper_importer.httpx, "AsyncClient", FakeImporterHttpClient)

    # 1. arXiv via unified endpoint
    r_arxiv = client.post("/api/papers/import-url", json={"url_or_id": "1706.03762"})
    assert r_arxiv.status_code == 200
    assert r_arxiv.json()["source_type"] == "arxiv"
    assert r_arxiv.json()["arxiv_id"] == "1706.03762"
    rec = db.get_paper(r_arxiv.json()["id"])
    assert rec is not None and rec["pdf_path"] == f"pdfs/{rec['id']}.pdf"

    # 2. bioRxiv via 10.1101 DOI
    r_bio = client.post("/api/papers/import-url", json={"url_or_id": "10.1101/2024.01.01.573800v1"})
    assert r_bio.status_code == 200
    assert r_bio.json()["source_type"] == "biorxiv"
    assert r_bio.json()["source_id"] == "10.1101/2024.01.01.573800v1"

    # 3. PubMed PMC
    r_pmc = client.post("/api/papers/import-url", json={"url_or_id": "PMC7094941"})
    assert r_pmc.status_code == 200
    assert r_pmc.json()["source_type"] == "pubmed"
    assert r_pmc.json()["source_id"] == "PMC7094941"

    # 4. DOI with OpenAlex OA PDF
    r_doi = client.post("/api/papers/import-url", json={"url_or_id": "https://doi.org/10.1038/s41586-oa-test"})
    assert r_doi.status_code == 200
    assert r_doi.json()["source_type"] == "doi"
    assert r_doi.json()["source_id"] == "10.1038/s41586-oa-test"

    # 5. Paywalled DOI -> 422 structured diagnostic guiding local upload (never bypassing paywall)
    r_paywall = client.post("/api/papers/import-url", json={"url_or_id": "10.1126/science.paywalled"})
    assert r_paywall.status_code == 422
    err_pw = r_paywall.json()["error"]
    assert err_pw["code"] == "doi_paywalled"
    assert err_pw["action"] == "upload_local"
    assert "付费墙" in err_pw["title"] or "开放获取" in err_pw["title"]

    # 6. Direct PDF URL (valid, non-PDF HTML rejected, >80MB rejected)
    r_direct = client.post("/api/papers/import-url", json={"url_or_id": "https://example.org/files/direct.pdf"})
    assert r_direct.status_code == 200
    assert r_direct.json()["source_type"] == "pdf_url"

    r_html = client.post("/api/papers/import-url", json={"url_or_id": "https://example.org/files/not_pdf.html"})
    assert r_html.status_code == 400
    assert r_html.json()["error"]["code"] == "pdf_invalid_type"

    r_huge = client.post("/api/papers/import-url", json={"url_or_id": "https://example.org/files/huge.pdf"})
    assert r_huge.status_code == 413
    assert r_huge.json()["error"]["code"] == "import_file_too_large"

    # 7. SSRF blocking: localhost, loopback, private IPv4/IPv6, link-local metadata, file://, and redirect to loopback
    for bad_url in (
        "http://127.0.0.1:8765/paper.pdf",
        "http://localhost:8000/paper.pdf",
        "http://10.0.0.5/internal.pdf",
        "http://192.168.1.100/paper.pdf",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]:8000/paper.pdf",
        "file:///C:/Windows/win.ini",
        "https://example.org/redirect-to-internal",
    ):
        r_ssrf = client.post("/api/papers/import-url", json={"url_or_id": bad_url})
        assert r_ssrf.status_code == 400, f"Expected SSRF block for {bad_url}, got {r_ssrf.status_code}"
        assert r_ssrf.json()["error"]["code"] == "import_ssrf_blocked"


def test_security_hardening_gemini_header_cors_scrub_and_relative_pdf_path(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend.services.diagnostics import scrub_sensitive_text

    # 1. FastAPI title de-DL-ified
    assert "Deep Learning" not in app.title

    # 2. Gemini /api/models uses x-goog-api-key header, NEVER ?key= query param
    captured: list[dict[str, Any]] = []

    class FakeGeminiHeaderClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "FakeGeminiHeaderClient":
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def get(self, url: str, params: dict[str, Any] | None = None, headers: dict[str, str] | None = None) -> httpx.Response:
            captured.append({"url": url, "params": params, "headers": headers})
            req = httpx.Request("GET", url)
            return httpx.Response(
                200,
                json={
                    "models": [
                        {
                            "name": "models/gemini-2.5-flash",
                            "displayName": "Gemini 2.5 Flash",
                            "supportedGenerationMethods": ["generateContent"],
                        }
                    ]
                },
                request=req,
            )

    monkeypatch.setattr("backend.services.llm_client.httpx.AsyncClient", FakeGeminiHeaderClient)
    resp = client.post(
        "/api/models",
        headers={"X-LLM-Provider": "gemini", "X-LLM-Api-Key": "AIzaSySecretHeaderTestKey12345"},
    )
    assert resp.status_code == 200
    assert len(captured) == 1
    assert captured[0]["headers"] == {"x-goog-api-key": "AIzaSySecretHeaderTestKey12345"}
    assert "key" not in (captured[0]["params"] or {})
    assert "AIzaSySecretHeaderTestKey12345" not in captured[0]["url"]

    # 3. CORS allows localhost / 127.0.0.1 and rejects arbitrary external origins
    cors_local = client.get("/api/health", headers={"Origin": "http://127.0.0.1:5173"})
    assert cors_local.headers.get("access-control-allow-origin") == "http://127.0.0.1:5173"

    cors_localhost = client.get("/api/health", headers={"Origin": "http://localhost:8765"})
    assert cors_localhost.headers.get("access-control-allow-origin") == "http://localhost:8765"

    cors_evil = client.get("/api/health", headers={"Origin": "https://evil.example.com"})
    assert cors_evil.headers.get("access-control-allow-origin") is None

    # 4. Sensitive text scrubbing covers all key patterns + user home paths
    zhipu_key = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4.SecretToken99"
    win_user_sample = "C:" + "\\Users\\Alice\\Documents\\secret.pdf"
    raw_log = (
        f"sk-proj1234567890abcd AIzaSyTestKey1234567890 "
        f"Authorization: Bearer tok_secret_value_12345 "
        f"X-LLM-Api-Key: custom-secret-val "
        f"https://api.example.com/v1?key=query_secret_99 "
        f"{zhipu_key} "
        f"{win_user_sample} /home/bob/notes.txt"
    )
    scrubbed = scrub_sensitive_text(raw_log)
    for leaked in (
        "sk-proj1234567890abcd",
        "AIzaSyTestKey1234567890",
        "tok_secret_value_12345",
        "custom-secret-val",
        "query_secret_99",
        zhipu_key,
        "Alice",
        "bob",
    ):
        assert leaked not in scrubbed, f"Failed to scrub {leaked} from: {scrubbed}"

    # 5. Uploaded PDF stores portable relative pdf_path
    up = client.post(
        "/api/papers/upload",
        files={"file": ("rel_test.pdf", _make_sample_pdf_bytes("Relative Path Paper"), "application/pdf")},
    )
    assert up.status_code == 200
    pid = up.json()["id"]
    stored = db.get_paper(pid)
    assert stored is not None
    assert stored["pdf_path"] == f"pdfs/{pid}.pdf"
    assert client.get(f"/api/papers/{pid}/pdf").status_code == 200


def test_interdisciplinary_and_chinese_section_caption_parsing() -> None:
    from backend.parsers.pymupdf_parser import _classify_block
    from backend.pipeline.extractor import _classify_heading_role

    # Caption detection for Chinese & cross-disciplinary labels
    assert _classify_block("图1 双重差分平行趋势检验结果", 10.0, 10.0, False) == "caption"
    assert _classify_block("表2 基准回归与稳健性检验", 10.0, 10.0, False) == "caption"
    assert _classify_block("Extended Data Fig. 3: Single-cell clustering", 10.0, 10.0, False) == "caption"
    assert _classify_block("Scheme 1: Synthesis route of catalyst", 10.0, 10.0, False) == "caption"

    # Heading role classification for Chinese & cross-disciplinary sections
    assert _classify_heading_role("摘要") == "front"
    assert _classify_heading_role("一、引言") == "intro"
    assert _classify_heading_role("2 材料与方法") == "method"
    assert _classify_heading_role("3.1 研究方法与模型设定") == "method"
    assert _classify_heading_role("Materials and Methods") == "method"
    assert _classify_heading_role("Experimental Section") == "method"
    assert _classify_heading_role("4 实证分析") == "experiments"
    assert _classify_heading_role("4.2 稳健性检验") == "experiments"
    assert _classify_heading_role("5 结论与政策启示") == "conclusion"
    assert _classify_heading_role("参考文献") == "references"

    # Visual page resolver supports Chinese 图/表 and Scheme refs
    blocks = {
        "p2_b0": {"block_id": "p2_b0", "page": 2, "type": "caption", "text": "图1 研究框架与因果识别路径"},
        "p4_b0": {"block_id": "p4_b0", "page": 4, "type": "caption", "text": "表1 基准回归与稳健性检验"},
        "p3_b0": {"block_id": "p3_b0", "page": 3, "type": "caption", "text": "Scheme 1: Catalytic cycle"},
    }
    pages = resolve_visual_pages(
        blocks=blocks,
        figures=[],
        key_visual_refs=["图1", "表1", "Scheme 1"],
        method_pages=[1],
        max_pages=3,
    )
    assert pages == [2, 4, 3]

