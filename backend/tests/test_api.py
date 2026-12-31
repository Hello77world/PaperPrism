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
    # Use an isolated dist dir so tests remain deterministic in clean CI checkouts without `npm run build`
    fake_dist = tmp_path / "frontend_dist"
    fake_dist.mkdir(parents=True, exist_ok=True)
    (fake_dist / "index.html").write_text(
        "<!doctype html><html><head><title>PaperPrism</title></head><body><div id='root'></div></body></html>",
        encoding="utf-8",
    )
    (fake_dist / "favicon.ico").write_bytes(b"\x00\x00\x01\x00\x01\x00\x01\x01\x00\x00\x01\x00\x18\x00")
    (fake_dist / "logo.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    monkeypatch.setattr("backend.main._resolve_frontend_dist_dir", lambda: fake_dist)

    resp_root = client.get("/")
    assert resp_root.status_code == 200
    assert "text/html" in resp_root.headers["content-type"]
    assert "no-store" in resp_root.headers.get("cache-control", "")
    assert "PaperPrism" in resp_root.text

    resp_fav = client.get("/favicon.ico")
    assert resp_fav.status_code == 200
    assert "icon" in resp_fav.headers["content-type"] or "octet-stream" in resp_fav.headers["content-type"]
    resp_logo = client.get("/logo.png")
    assert resp_logo.status_code == 200
    assert "image/png" in resp_logo.headers["content-type"]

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


def test_v13_tags_favorites_persistence_and_filtering(client: TestClient) -> None:
    up1 = client.post(
        "/api/papers/upload",
        files={"file": ("tag_paper_1.pdf", _make_sample_pdf_bytes("Tagging & Favorites Paper One"), "application/pdf")},
    )
    assert up1.status_code == 200
    d1 = up1.json()
    pid1 = d1["id"]
    assert d1["tags"] == []
    assert d1["is_favorite"] is False
    assert d1["is_scanned"] is False
    assert d1["estimated_tokens"] > 0

    up2 = client.post(
        "/api/papers/upload",
        files={"file": ("tag_paper_2.pdf", _make_sample_pdf_bytes("Tagging & Favorites Paper Two"), "application/pdf")},
    )
    assert up2.status_code == 200
    pid2 = up2.json()["id"]

    # Update tags (with duplicates, empty strings, excessive whitespace & >32 char tag) + favorite
    long_tag = "A" * 50
    patch_resp = client.patch(
        f"/api/papers/{pid1}/meta",
        json={
            "tags": ["  NLP ", "nlp", "", "   ", "必读精读", long_tag],
            "is_favorite": True,
        },
    )
    assert patch_resp.status_code == 200
    updated = patch_resp.json()
    assert updated["id"] == pid1
    assert updated["is_favorite"] is True
    assert updated["tags"] == ["NLP", "必读精读", "A" * 32]
    assert updated["estimated_tokens"] > 0

    # Partial PATCH: toggling favorite only must preserve tags
    patch_fav_only = client.patch(f"/api/papers/{pid1}/meta", json={"is_favorite": True})
    assert patch_fav_only.status_code == 200
    assert patch_fav_only.json()["tags"] == ["NLP", "必读精读", "A" * 32]

    # Detail response exposes tags/is_favorite/is_scanned/estimated_tokens on both root & paper object
    detail = client.get(f"/api/papers/{pid1}").json()
    assert detail["tags"] == ["NLP", "必读精读", "A" * 32]
    assert detail["is_favorite"] is True
    assert detail["is_scanned"] is False
    assert detail["estimated_tokens"] > 0
    assert detail["paper"]["tags"] == detail["tags"]
    assert detail["paper"]["is_favorite"] is True

    # Library filtering by favorite & tag
    fav_list = client.get("/api/papers", params={"favorite": "true"}).json()
    assert [p["id"] for p in fav_list] == [pid1]

    tag_list = client.get("/api/papers", params={"tag": "nlp"}).json()
    assert [p["id"] for p in tag_list] == [pid1]

    unfav_list = client.get("/api/papers", params={"favorite": "false"}).json()
    assert [p["id"] for p in unfav_list] == [pid2]

    # 404 on missing paper
    assert client.patch("/api/papers/nonexistent_id/meta", json={"is_favorite": True}).status_code == 404


def test_v13_multidisciplinary_demos_real_anchors_and_figures(client: TestClient) -> None:
    from backend.services.demo_paper import DEMO_BIOMED_ID, DEMO_ECON_ID

    demos_resp = client.get("/api/papers/demos")
    assert demos_resp.status_code == 200
    demos = demos_resp.json()
    assert len(demos) == 3
    demo_ids = [d["id"] for d in demos]
    assert demo_ids == [DEMO_PAPER_ID, DEMO_BIOMED_ID, DEMO_ECON_ID]
    for d in demos:
        assert d["title"]
        assert d["domain"] in ("ai_cs", "biomed", "econ_social")
        assert d["domain_label"]
        assert d["summary"]
        assert d["badge"]

    # Empty POST /api/papers/demo stays 100% backward compatible (returns demo-gsca-v1)
    default_demo = client.post("/api/papers/demo")
    assert default_demo.status_code == 200
    assert default_demo.json()["id"] == DEMO_PAPER_ID

    # Invalid demo_id returns 404
    assert client.post("/api/papers/demo", json={"demo_id": "demo-unknown-v9"}).status_code == 404

    expected_specs = [
        (DEMO_PAPER_ID, "ai_cs", "architecture", "network_architecture"),
        (DEMO_BIOMED_ID, "biomed", "clinical_study", "experimental_protocol"),
        (DEMO_ECON_ID, "econ_social", "empirical_analysis", "research_framework"),
    ]
    for demo_id, exp_domain, exp_type, exp_mode in expected_specs:
        load_resp = client.post("/api/papers/demo", json={"demo_id": demo_id})
        assert load_resp.status_code == 200
        meta = load_resp.json()
        assert meta["id"] == demo_id
        assert meta["cached_analysis"] is True
        assert meta["page_count"] == 2
        assert meta["is_scanned"] is False
        assert meta["estimated_tokens"] > 0

        detail = client.get(f"/api/papers/{demo_id}").json()
        blocks = detail["blocks"]
        assert len(blocks) >= 12
        analysis = detail["analysis"]
        assert analysis is not None
        assert analysis["paper_meta"]["domain"] == exp_domain
        assert analysis["paper_meta"]["paper_type"] == exp_type
        assert analysis["architecture_graph"]["diagram_mode"] == exp_mode

        nodes = analysis["architecture_graph"]["nodes"]
        assert 6 <= len(nodes) <= 10
        node_ids = {n["id"] for n in nodes}
        for n in nodes:
            assert n["group"]
            assert len(n["anchor_ids"]) >= 1
            for aid in n["anchor_ids"]:
                assert aid in blocks, f"{demo_id} node {n['id']} invalid anchor {aid}"
                bbox = blocks[aid]["bbox"]
                assert len(bbox) == 4 and all(0.0 <= c <= 1.0 for c in bbox)

        for e in analysis["architecture_graph"]["edges"]:
            assert e["source"] in node_ids and e["target"] in node_ids

        statuses = set()
        for inn in analysis["innovations"]:
            statuses.add(inn["status"])
            assert inn["verification_reason"]
            assert len(inn["claim_anchors"]) >= 1
            for aid in inn["claim_anchors"] + inn["ablation_anchors"]:
                assert aid in blocks
            for nid in inn["related_node_ids"]:
                assert nid in node_ids
        assert statuses == {"verified", "unverified"}

        kinds = set()
        for g in analysis["glossary_and_symbols"]:
            kinds.add(g["kind"])
            assert g["first_anchor"] in blocks
        assert kinds == {"paper_term", "symbol"}

        # Real PDF & extracted vector figure served cleanly
        pdf_resp = client.get(f"/api/papers/{demo_id}/pdf")
        assert pdf_resp.status_code == 200 and pdf_resp.content.startswith(b"%PDF")
        assert len(detail["figures"]) >= 1
        fig_resp = client.get(detail["figures"][0]["image_url"])
        assert fig_resp.status_code == 200 and fig_resp.content.startswith(b"\x89PNG")


def _make_scanned_pdf_bytes(page_count: int = 12) -> bytes:
    """Create a multi-page image-only/vector-only scanned PDF with zero extractable text."""
    doc = fitz.open()
    try:
        for i in range(page_count):
            page = doc.new_page(width=612, height=792)
            # Draw simple grayscale scanned-like rectangles without any text layer
            page.draw_rect(fitz.Rect(60, 80, 550, 140), color=(0.2, 0.2, 0.2), fill=(0.94, 0.94, 0.94), width=1.0)
            page.draw_rect(fitz.Rect(60, 180 + (i % 4) * 30, 520, 260 + (i % 4) * 30), color=(0.3, 0.3, 0.3), width=0.8)
        return doc.tobytes()
    finally:
        doc.close()


def test_v13_scanned_pdf_vision_direct_read_and_text_only_diagnostic(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend.config import get_figures_dir

    # 1. Upload 12-page scanned PDF -> must NOT block ingest, renders evenly sampled 10 PNGs
    scanned_bytes = _make_scanned_pdf_bytes(page_count=12)
    up = client.post(
        "/api/papers/upload",
        files={"file": ("scanned_classic_1998.pdf", scanned_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    meta = up.json()
    paper_id = meta["id"]
    assert meta["is_scanned"] is True
    assert meta["page_count"] == 12
    assert meta["estimated_tokens"] >= 10000

    # Verify 10 evenly sampled scan_p{page}.png files were created in get_figures_dir() / paper_id
    fig_dir = get_figures_dir() / paper_id
    scan_pngs = sorted(fig_dir.glob("scan_p*.png"))
    assert len(scan_pngs) == 10
    assert (fig_dir / "scan_p1.png").exists()
    assert (fig_dir / "scan_p12.png").exists()

    # Also verify direct parser return structure includes scanned_page_images
    pdf_path = db.resolve_pdf_path(db.get_paper(paper_id)["pdf_path"], paper_id)
    parsed_doc = PyMuPDFParser().parse(pdf_path, paper_id=paper_id, figures_dir=fig_dir)
    assert parsed_doc.is_scanned is True
    assert len(parsed_doc.scanned_page_images) == 10
    assert parsed_doc.scanned_page_images[0]["page"] == 1
    assert parsed_doc.scanned_page_images[-1]["page"] == 12
    assert Path(parsed_doc.scanned_page_images[0]["path"]).exists()

    # 2. Analyzing in pure-text mode (DeepSeek / use_vision=False) yields diag_scanned_requires_vision
    err_sse = client.post(
        f"/api/papers/{paper_id}/analyze",
        json={"force": True, "language": "zh"},
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-text-only"},
    )
    assert err_sse.status_code == 200
    err_events = _parse_sse_events(err_sse.text)
    assert err_events[-1][0] == "error"
    assert err_events[-1][1]["code"] == "pdf_scanned_requires_vision"
    assert err_events[-1][1]["action"] == "open_settings"
    assert "视觉" in err_events[-1][1]["title"]

    # 3. Analyzing with vision-enabled model (Gemini) enters Vision Direct-Read Mode for BOTH Stage 1 & Stage 2
    vision_calls: list[dict[str, Any]] = []

    class FakeScannedVisionClient:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            images_b64: list[tuple[str, str]] | None = None,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            vision_calls.append({"image_count": len(images_b64 or []), "user_prompt": user_prompt})
            if len(vision_calls) == 1:
                return (
                    {
                        "paper_meta": {
                            "title": "Scanned Classic Control Theory Paper (1998)",
                            "authors": ["J. Doe"],
                            "domain": "engineering",
                            "paper_type": "theoretical_modeling",
                            "one_line_summary": "通过视觉直读解析扫描版经典控制理论论文。",
                            "core_problem": "非线性系统的鲁棒稳定性证明。",
                            "core_method": "构造 Lyapunov 能量函数并进行频域验证。",
                        },
                        "glossary_and_symbols": [
                            {
                                "id": "t1",
                                "term": "Lyapunov Function",
                                "kind": "paper_term",
                                "plain_meaning": "李雅普诺夫函数",
                                "context_meaning": "用于证明闭环系统全局渐近稳定性。",
                                "first_anchor": "",
                            }
                        ],
                    },
                    TokenUsage(prompt_tokens=13000, completion_tokens=500, total_tokens=13500),
                )
            return (
                {
                    "architecture_graph": {
                        "diagram_title": "扫描版闭环控制系统框图",
                        "diagram_mode": "system_workflow",
                        "nodes": [
                            {"id": f"n{i}", "label": f"环节 {i}", "diff_tag": "proposed" if i == 2 else "backbone", "group": "控制回路", "param_state": "none", "summary": f"s{i}", "anchor_ids": []}
                            for i in range(1, 7)
                        ],
                        "edges": [{"id": f"e{i}", "source": f"n{i}", "target": f"n{i+1}", "kind": "flow"} for i in range(1, 6)],
                    },
                    "innovations": [
                        {
                            "id": "inn_s1",
                            "title": "基于视觉直读识别的鲁棒控制律",
                            "claim": "在有界扰动下保持闭环稳定。",
                            "diff_from_baseline": "改进了传统线性反馈增益。",
                            "related_node_ids": ["n2"],
                            "ablation_evidence": "仿真曲线显示稳态误差收敛至零。",
                            "status": "verified",
                            "verification_reason": "扫描页仿真图给出了与传统 PID 的定量对比。",
                            "claim_anchors": [],
                            "ablation_anchors": [],
                        }
                    ],
                },
                TokenUsage(prompt_tokens=14000, completion_tokens=900, total_tokens=14900),
            )

    monkeypatch.setattr(extractor, "default_llm_client", FakeScannedVisionClient())
    ok_sse = client.post(
        f"/api/papers/{paper_id}/analyze",
        json={"force": True, "language": "zh"},
        headers={
            "X-LLM-Provider": "gemini",
            "X-LLM-Api-Key": "AIza-scan-vision",
            "X-LLM-Model": "gemini-2.5-flash",
        },
    )
    assert ok_sse.status_code == 200
    events = _parse_sse_events(ok_sse.text)
    assert events[-1][0] == "done"
    assert any(
        ev == "stage" and "扫描版 PDF 已自动启用视觉直读模式" in data.get("message", "")
        for ev, data in events
    )
    assert len(vision_calls) == 2
    assert vision_calls[0]["image_count"] == 10  # Stage 1 got 10 scanned page images
    assert vision_calls[1]["image_count"] == 10  # Stage 2 got 10 scanned page images
    assert events[-1][1]["analysis"]["paper_meta"]["title"] == "Scanned Classic Control Theory Paper (1998)"


def test_v13_explain_selection_and_translate_mock_llm(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    demo = client.post("/api/papers/demo").json()
    paper_id = demo["id"]

    # Empty/whitespace selection rejected with 400
    empty_resp = client.post(
        f"/api/papers/{paper_id}/explain-selection",
        json={"selected_text": "   ", "page": 1, "mode": "explain"},
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test"},
    )
    assert empty_resp.status_code == 400

    captured: list[dict[str, Any]] = []

    class FakeExplainClient:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            captured.append({"config": config, "system": system_prompt, "user": user_prompt})
            if "精准学术翻译" in user_prompt:
                return (
                    {"answer": "**译文**：自适应路由门控为每个词元预测标量显著性分数 $g_t$。"},
                    TokenUsage(prompt_tokens=400, completion_tokens=80, total_tokens=480),
                )
            return (
                {"answer": "该公式定义了自适应路由门控（ARG）的打分机制，通过 $\\rho$ 控制保留的 Top-k 键值比例。"},
                TokenUsage(prompt_tokens=420, completion_tokens=90, total_tokens=510),
            )

    monkeypatch.setattr(extractor, "default_llm_client", FakeExplainClient())

    # 1. Explain mode with X-LLM-* headers (priority over body)
    exp_resp = client.post(
        f"/api/papers/{paper_id}/explain-selection",
        json={
            "selected_text": "g_t = sigmoid( (h_t * W_r) / tau )",
            "page": 1,
            "mode": "explain",
            "provider": "gemini",
            "api_key": "should-not-override-header",
        },
        headers={
            "X-LLM-Provider": "deepseek",
            "X-LLM-Api-Key": "sk-header-priority",
            "X-LLM-Model": "deepseek-chat",
        },
    )
    assert exp_resp.status_code == 200
    exp_data = exp_resp.json()
    assert exp_data["mode"] == "explain"
    assert exp_data["page"] == 1
    assert "自适应路由门控" in exp_data["answer"]
    assert captured[-1]["config"].provider == "deepseek"
    assert captured[-1]["config"].api_key == "sk-header-priority"
    assert "Gated Sparse-Context Attention" in captured[-1]["user"]
    assert "Adaptive Router Gate" in captured[-1]["user"]

    # 2. Translate mode using body fallback credentials + overly long selection safely truncated
    huge_selection = "Adaptive Router Gate predicts a scalar saliency score. " * 80
    assert len(huge_selection) > 2500
    tr_resp = client.post(
        f"/api/papers/{paper_id}/explain-selection",
        json={
            "selected_text": huge_selection,
            "page": 2,
            "mode": "translate",
            "provider": "deepseek",
            "api_key": "sk-body-fallback",
        },
    )
    assert tr_resp.status_code == 200
    tr_data = tr_resp.json()
    assert tr_data["mode"] == "translate"
    assert tr_data["page"] == 2
    assert len(tr_data["selected_text"]) <= 2000
    assert "译文" in tr_data["answer"]
    assert captured[-1]["config"].api_key == "sk-body-fallback"


def test_v13_paper_chat_retrieval_and_real_anchor_resolution(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    demo = client.post("/api/papers/demo").json()
    paper_id = demo["id"]
    detail = client.get(f"/api/papers/{paper_id}").json()
    blocks = detail["blocks"]

    # Find real block IDs on page 2 for Load-Balancing Loss and Table 2
    eq3_bid = next(bid for bid, b in blocks.items() if "lambda_bal = 0.02" in b["text"])
    tab2_bid = next(bid for bid, b in blocks.items() if "Router Collapse Rate" in b["text"])

    # Empty question rejected with 400
    assert (
        client.post(
            f"/api/papers/{paper_id}/chat",
            json={"question": "   "},
            headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-chat"},
        ).status_code
        == 400
    )

    captured_prompts: list[str] = []

    class FakeChatClient:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            captured_prompts.append(user_prompt)
            return (
                {
                    "answer": f"根据公式 Eq. (3) [{eq3_bid}]，负载均衡损失系数 $\\lambda_{{bal}}=0.02$；关闭后路由坍缩率从 1.2% 飙升至 34.8% [{tab2_bid}]。",
                    "cited_block_ids": [eq3_bid, "p99_fake_block", tab2_bid],
                    "suggested_followups": [
                        "如果将 rho 从 0.25 调低到 0.10，LongBench 检索精度会如何变化？",
                        "Local Window Fusion 的窗口大小 w=128 对短序列延迟有何影响？",
                        "GSCA 在 128k 长度下相比 StreamingLLM 的核心优势是什么？",
                    ],
                },
                TokenUsage(prompt_tokens=900, completion_tokens=220, total_tokens=1120),
            )

    monkeypatch.setattr(extractor, "default_llm_client", FakeChatClient())
    resp = client.post(
        f"/api/papers/{paper_id}/chat",
        json={
            "question": "Table 2 中关闭 Load-Balancing Loss 后路由坍缩率变化了多少？",
            "history": [
                {"role": "user", "content": "这篇论文提出了什么核心架构？"},
                {"role": "assistant", "content": "提出了门控稀疏上下文注意力 GSCA。"},
            ],
        },
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-chat-test"},
    )
    assert resp.status_code == 200
    data = resp.json()

    # Verify retriever surfaced both relevant blocks with [BLOCK_ID|p.X] tags in prompt
    assert f"[{eq3_bid}|p.2]" in captured_prompts[-1]
    assert f"[{tab2_bid}|p.2]" in captured_prompts[-1]

    # Verify fake block_id was filtered out and real anchors carry accurate page, bbox, quote
    assert "34.8%" in data["answer"]
    anchors = data["anchors"]
    anchor_ids = [a["block_id"] for a in anchors]
    assert anchor_ids == [eq3_bid, tab2_bid]
    for a in anchors:
        real_blk = blocks[a["block_id"]]
        assert a["page"] == real_blk["page"]
        assert a["bbox"] == real_blk["bbox"]
        assert len(a["bbox"]) == 4
        assert a["quote"] and a["quote"][:20] in real_blk["text"]

    assert 2 <= len(data["suggested_followups"]) <= 3


def test_v13_token_and_cost_estimation(client: TestClient) -> None:
    # 1. Short demo paper estimation across known and unknown models
    demo = client.post("/api/papers/demo").json()
    demo_id = demo["id"]

    est_gm = client.post(
        f"/api/papers/{demo_id}/estimate",
        json={"provider": "gemini", "model": "gemini-2.5-flash", "use_vision": True},
    )
    assert est_gm.status_code == 200
    d_gm = est_gm.json()
    assert set(d_gm.keys()) == {
        "paper_id",
        "page_count",
        "total_chars",
        "is_scanned",
        "estimated_input_tokens",
        "estimated_output_tokens",
        "vision_image_count",
        "estimated_cost_usd",
        "estimated_cost_cny",
        "currency_note",
        "warn_long_paper",
    }
    assert d_gm["paper_id"] == demo_id
    assert d_gm["page_count"] == 2
    assert d_gm["total_chars"] > 1000
    assert d_gm["is_scanned"] is False
    assert d_gm["estimated_input_tokens"] > 2000
    assert d_gm["estimated_output_tokens"] > 2000
    assert 1 <= d_gm["vision_image_count"] <= 3
    assert d_gm["estimated_cost_usd"] is not None and d_gm["estimated_cost_usd"] > 0
    assert d_gm["estimated_cost_cny"] is not None and d_gm["estimated_cost_cny"] > d_gm["estimated_cost_usd"]
    assert d_gm["warn_long_paper"] is False

    # DeepSeek forces vision_image_count=0 and computes cost
    est_ds = client.post(
        f"/api/papers/{demo_id}/estimate",
        json={"provider": "deepseek", "model": "deepseek-chat", "use_vision": True},
    ).json()
    assert est_ds["vision_image_count"] == 0
    assert est_ds["estimated_cost_usd"] is not None and est_ds["estimated_cost_cny"] is not None

    # Unknown custom model returns null cost but still accurate token estimates
    est_unk = client.post(
        f"/api/papers/{demo_id}/estimate",
        json={"provider": "openai_compatible", "model": "my-private-finetune-70b", "use_vision": False},
    ).json()
    assert est_unk["estimated_input_tokens"] > 0
    assert est_unk["estimated_output_tokens"] > 0
    assert est_unk["estimated_cost_usd"] is None
    assert est_unk["estimated_cost_cny"] is None
    assert "暂无内置参考单价" in est_unk["currency_note"]

    # 2. Long paper (>= 25 pages) triggers warn_long_paper=True
    doc = fitz.open()
    try:
        for i in range(26):
            p = doc.new_page(width=612, height=792)
            p.insert_textbox(
                fitz.Rect(50, 60, 560, 740),
                f"Section {i + 1}: Long Academic Monograph Content. " + ("Empirical methodology and results. " * 20),
                fontsize=10,
                fontname="helv",
            )
        long_pdf_bytes = doc.tobytes()
    finally:
        doc.close()

    up_long = client.post(
        "/api/papers/upload",
        files={"file": ("long_thesis_26p.pdf", long_pdf_bytes, "application/pdf")},
    )
    assert up_long.status_code == 200
    long_id = up_long.json()["id"]

    est_long = client.post(
        f"/api/papers/{long_id}/estimate",
        json={"provider": "gemini", "model": "gemini-2.5-pro", "use_vision": True},
    ).json()
    assert est_long["page_count"] == 26
    assert est_long["warn_long_paper"] is True
    assert est_long["estimated_cost_usd"] is not None
    assert est_long["estimated_cost_cny"] is not None

    # 3. Scanned 12-page PDF estimates 10 vision images
    up_scan = client.post(
        "/api/papers/upload",
        files={"file": ("scan_est.pdf", _make_scanned_pdf_bytes(12), "application/pdf")},
    )
    assert up_scan.status_code == 200
    scan_id = up_scan.json()["id"]
    est_scan = client.post(
        f"/api/papers/{scan_id}/estimate",
        json={"provider": "gemini", "model": "gemini-2.5-flash", "use_vision": True},
    ).json()
    assert est_scan["is_scanned"] is True
    assert est_scan["vision_image_count"] == 10
    assert est_scan["estimated_input_tokens"] >= 24000


def test_v131_chat_sessions_persistence_and_interactive_token_accounting(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify multi-session chat persistence in SQLite and cumulative token tracking across Q&A + explain."""
    from backend.services.llm_client import TokenUsage

    demo_id = client.post("/api/papers/demo", json={"demo_id": "demo-econ-v1"}).json()["id"]

    # Initially zero interaction usage and zero saved chats
    detail0 = client.get(f"/api/papers/{demo_id}").json()
    assert detail0["interaction_usage"]["total_tokens"] == 0
    assert detail0["interaction_usage"]["calls"] == 0
    assert client.get(f"/api/papers/{demo_id}/chats").json() == []

    call_idx = {"n": 0}

    class FakeInteractiveUsageClient:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            call_idx["n"] += 1
            n = call_idx["n"]
            if "划选" in system_prompt or "翻译" in system_prompt or "explain" in system_prompt.lower():
                return (
                    {"answer": f"划词解释结果 #{n}"},
                    TokenUsage(prompt_tokens=120, completion_tokens=80, total_tokens=200),
                )
            return (
                {
                    "answer": f"第 {n} 轮追问回答内容",
                    "cited_block_ids": [],
                    "suggested_followups": ["继续追问 A", "继续追问 B"],
                },
                TokenUsage(prompt_tokens=300 * n, completion_tokens=100 * n, total_tokens=400 * n),
            )

    monkeypatch.setattr("backend.pipeline.extractor.default_llm_client", FakeInteractiveUsageClient())

    headers = {
        "X-LLM-Provider": "deepseek",
        "X-LLM-Api-Key": "sk-test-usage-track-key",
        "X-LLM-Model": "deepseek-chat",
    }

    # 1. Chat turn 1 auto-creates Session 1 and records 400 tokens
    r1 = client.post(
        f"/api/papers/{demo_id}/chat",
        headers=headers,
        json={"question": "本文核心因果识别策略是什么？", "history": []},
    )
    assert r1.status_code == 200
    d1 = r1.json()
    sess1_id = d1["session_id"]
    assert sess1_id
    assert "因果识别" in d1["session_title"]
    assert d1["usage"]["total_tokens"] == 400
    assert d1["interaction_usage"]["total_tokens"] == 400
    assert d1["interaction_usage"]["chat_calls"] == 1

    # 2. Chat turn 2 appends to Session 1 and accumulates 400 + 800 = 1200 tokens
    r2 = client.post(
        f"/api/papers/{demo_id}/chat",
        headers=headers,
        json={"question": "稳健性检验结论如何？", "history": [], "session_id": sess1_id},
    )
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["session_id"] == sess1_id
    assert d2["usage"]["total_tokens"] == 800
    assert d2["interaction_usage"]["total_tokens"] == 1200
    assert d2["interaction_usage"]["chat_calls"] == 2

    # 3. Start a brand-new Session 2 (session_id=None) -> preserves Session 1 and adds 1200 tokens -> 2400 total
    r3 = client.post(
        f"/api/papers/{demo_id}/chat",
        headers=headers,
        json={"question": "异质性分析发现了哪些群体差异？", "history": []},
    )
    assert r3.status_code == 200
    d3 = r3.json()
    sess2_id = d3["session_id"]
    assert sess2_id and sess2_id != sess1_id
    assert d3["interaction_usage"]["total_tokens"] == 2400
    assert d3["interaction_usage"]["chat_calls"] == 3

    # 4. Explain selection records 200 more tokens -> 2600 total
    r_exp = client.post(
        f"/api/papers/{demo_id}/explain-selection",
        headers=headers,
        json={"selected_text": "staggered difference-in-differences", "page": 1, "mode": "explain"},
    )
    assert r_exp.status_code == 200
    d_exp = r_exp.json()
    assert d_exp["usage"]["total_tokens"] == 200
    assert d_exp["interaction_usage"]["total_tokens"] == 2600
    assert d_exp["interaction_usage"]["explain_calls"] == 1
    assert d_exp["interaction_usage"]["calls"] == 4

    # 5. Reloading paper detail & listing chats preserves BOTH sessions and full cumulative usage
    detail_after = client.get(f"/api/papers/{demo_id}").json()
    assert detail_after["interaction_usage"]["total_tokens"] == 2600
    assert detail_after["interaction_usage"]["chat_calls"] == 3
    assert detail_after["interaction_usage"]["explain_calls"] == 1

    sessions = client.get(f"/api/papers/{demo_id}/chats").json()
    assert len(sessions) == 2
    by_id = {s["id"]: s for s in sessions}
    assert by_id[sess1_id]["message_count"] == 4  # 2 turns = 4 messages
    assert by_id[sess1_id]["total_tokens"] == 1200
    assert by_id[sess2_id]["message_count"] == 2  # 1 turn = 2 messages
    assert by_id[sess2_id]["total_tokens"] == 1200

    # 6. Deleting Session 1 keeps Session 2 intact
    del_resp = client.delete(f"/api/papers/{demo_id}/chats/{sess1_id}")
    assert del_resp.status_code == 200
    remaining = client.get(f"/api/papers/{demo_id}/chats").json()
    assert len(remaining) == 1
    assert remaining[0]["id"] == sess2_id


def test_candidate_term_scanner_and_stage1_recall_prompt() -> None:
    from backend.pipeline.extractor import extract_candidate_terms_hint
    from backend.pipeline.prompts import build_stage1_system_prompt, build_stage1_user_prompt

    blocks = {
        "p1_b0": {"block_id": "p1_b0", "page": 1, "type": "heading", "text": "Abstract"},
        "p1_b1": {
            "block_id": "p1_b1",
            "page": 1,
            "type": "text",
            "text": (
                "We propose Adaptive Router Gate (ARG) and Rotary Position Embedding (RoPE) for FlashAttention-2. "
                "SoftMax and MLP are standard layers. Evaluations on LongBench use KV-Cache compression."
            ),
        },
        "p5_b2": {"block_id": "p5_b2", "page": 5, "type": "heading", "text": "Appendix A"},
        "p5_b3": {
            "block_id": "p5_b3",
            "page": 5,
            "type": "text",
            "text": (
                "In Appendix A, FlashAttention-2 and LongBench are paired with KV-Cache and SwiGLU. "
                "SwiGLU improves perplexity while Modified Mayo Score (MMS) is noted in Table 2."
            ),
        },
        "p9_b0": {"block_id": "p9_b0", "page": 9, "type": "heading", "text": "References"},
        "p9_b1": {
            "block_id": "p9_b1",
            "page": 9,
            "type": "text",
            "text": "Reference Only Term (ROT) and RefOnlyToken RefOnlyToken.",
        },
    }

    candidates = extract_candidate_terms_hint(
        blocks,
        existing_terms=["Adaptive Router Gate (ARG)"],
        banned_terms={"softmax", "mlp"},
        max_candidates=20,
    )
    joined_low = " | ".join(candidates).lower()

    # Parenthetical defs from both front and appendix are captured
    assert any("rope" in c.lower() for c in candidates)
    assert any("mms" in c.lower() for c in candidates)
    # Repeated technical identifiers are captured
    assert "flashattention-2" in joined_low
    assert "longbench" in joined_low
    assert "kv-cache" in joined_low
    assert "swiglu" in joined_low
    # Already-existing term & its abbreviation are excluded
    assert not any("(arg)" in c.lower() or c.lower() == "arg" for c in candidates)
    # Banned terms and References section are excluded
    assert "softmax" not in joined_low
    assert "mlp" not in joined_low
    assert "refonlytoken" not in joined_low
    assert "(rot)" not in joined_low

    sys_prompt = build_stage1_system_prompt("auto")
    assert "12–22" in sys_prompt
    usr_prompt = build_stage1_user_prompt("paper text", candidate_terms_hint=", ".join(candidates))
    assert "候选术语参考" in usr_prompt
    assert "RoPE" in usr_prompt


def test_targeted_revision_terms_supplement_revise_and_undo(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    demo_id = client.post("/api/papers/demo").json()["id"]
    detail0 = client.get(f"/api/papers/{demo_id}").json()
    assert detail0["can_undo"] is False
    assert detail0["revision_history_count"] == 0
    orig_glossary = detail0["analysis"]["glossary_and_symbols"]
    orig_graph = detail0["analysis"]["architecture_graph"]
    orig_innovs = detail0["analysis"]["innovations"]
    orig_meta = detail0["analysis"]["paper_meta"]
    assert len(orig_glossary) == 10

    captured_prompts: list[dict[str, str]] = []
    call_num = {"n": 0}

    class FakeTermReviseLLM:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            call_num["n"] += 1
            n = call_num["n"]
            captured_prompts.append({"sys": system_prompt, "usr": user_prompt})
            if n == 1:
                # Auto-supplement: includes duplicate "ARG" (should be deduped) + 2 genuine new terms
                return (
                    {
                        "change_summary": "补充了 RoPE 与 KV-Cache 两个遗漏核心术语。",
                        "added_glossary_items": [
                            {
                                "id": "dup_arg",
                                "term": "ARG",
                                "kind": "paper_term",
                                "plain_meaning": "重复项应被去重",
                                "context_meaning": "重复项",
                                "first_anchor": "p1_b0",
                            },
                            {
                                "id": "term_rope",
                                "term": "Rotary Position Embedding (RoPE)",
                                "kind": "paper_term",
                                "plain_meaning": "旋转位置编码",
                                "context_meaning": "在 Q/K 投影后注入相对位置信息。",
                                "first_anchor": "p99_bad_anchor",
                                "quote": "Rotary Position Embedding (RoPE)",
                            },
                            {
                                "id": "term_kv",
                                "term": "KV-Cache",
                                "kind": "paper_term",
                                "plain_meaning": "键值缓存",
                                "context_meaning": "自回归解码时缓存历史 K/V，GSCA 将其压缩 62%。",
                                "first_anchor": "p1_b0",
                                "quote": "KV-cache reduction",
                            },
                        ],
                    },
                    TokenUsage(prompt_tokens=300, completion_tokens=200, total_tokens=500),
                )
            if n == 2:
                # User explicitly asks for Softmax (normally banned in Stage 1) + LongBench
                return (
                    {
                        "change_summary": "按要求补充了 Softmax 与 LongBench。",
                        "added_glossary_items": [
                            {
                                "id": "term_sm",
                                "term": "Softmax",
                                "kind": "paper_term",
                                "plain_meaning": "归一化指数函数",
                                "context_meaning": "用于全局稀疏注意力权重归一化。",
                                "first_anchor": "p1_b0",
                            },
                            {
                                "id": "term_lb",
                                "term": "LongBench",
                                "kind": "paper_term",
                                "plain_meaning": "长上下文评测基准",
                                "context_meaning": "用于评估 32k-128k 检索准确率。",
                                "first_anchor": "p1_b0",
                            },
                        ],
                    },
                    TokenUsage(prompt_tokens=250, completion_tokens=150, total_tokens=400),
                )
            if n == 3:
                # No-op supplement: model finds nothing new
                return (
                    {
                        "change_summary": "",
                        "added_glossary_items": [],
                    },
                    TokenUsage(prompt_tokens=200, completion_tokens=50, total_tokens=250),
                )
            # n == 4: revise mode modifying an existing term
            updated_list = list(orig_glossary)
            updated_list[0] = dict(updated_list[0], plain_meaning="修订后的自适应路由门控解释")
            return (
                {
                    "change_summary": "修正了 Adaptive Router Gate (ARG) 的通俗解释。",
                    "glossary_and_symbols": updated_list,
                },
                TokenUsage(prompt_tokens=280, completion_tokens=220, total_tokens=500),
            )

    monkeypatch.setattr("backend.pipeline.extractor.default_llm_client", FakeTermReviseLLM())
    headers = {"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test-revise", "X-LLM-Model": "deepseek-chat"}

    # 1. One-click supplement (empty instruction allowed in supplement mode)
    r1 = client.post(
        f"/api/papers/{demo_id}/revise",
        headers=headers,
        json={"target": "terms", "mode": "supplement", "instruction": ""},
    )
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["revised_targets"] == ["terms"]
    assert d1["can_undo"] is True
    assert d1["revision_history_count"] == 1
    assert d1["interaction_usage"]["revision_calls"] == 1
    assert d1["interaction_usage"]["total_tokens"] == 500
    assert "候选术语提示" in captured_prompts[0]["usr"]
    terms1 = [g["term"] for g in d1["analysis"]["glossary_and_symbols"]]
    assert len(terms1) == 12  # 10 original + 2 new ("ARG" duplicate skipped)
    assert "Rotary Position Embedding (RoPE)" in terms1
    assert "KV-Cache" in terms1
    assert "ARG" not in terms1
    # Repaired bad anchor to real block
    rope_item = next(g for g in d1["analysis"]["glossary_and_symbols"] if "RoPE" in g["term"])
    assert rope_item["first_anchor"] in detail0["blocks"]
    # Untouched sections preserved verbatim
    assert d1["analysis"]["architecture_graph"] == orig_graph
    assert d1["analysis"]["innovations"] == orig_innovs
    assert d1["analysis"]["paper_meta"] == orig_meta

    # Verify reload preserves revision and does NOT reset demo paper
    reloaded1 = client.get(f"/api/papers/{demo_id}").json()
    assert len(reloaded1["analysis"]["glossary_and_symbols"]) == 12
    assert reloaded1["can_undo"] is True
    assert reloaded1["revision_history_count"] == 1

    # 2. User-specified terms_to_add including normally banned term "Softmax"
    r2 = client.post(
        f"/api/papers/{demo_id}/revise",
        headers=headers,
        json={"target": "terms", "mode": "supplement", "terms_to_add": ["Softmax, LongBench"]},
    )
    assert r2.status_code == 200
    d2 = r2.json()
    terms2 = [g["term"] for g in d2["analysis"]["glossary_and_symbols"]]
    assert "Softmax" in terms2
    assert "LongBench" in terms2
    assert len(terms2) == 14
    assert d2["revision_history_count"] == 2
    assert d2["interaction_usage"]["revision_calls"] == 2
    assert d2["interaction_usage"]["total_tokens"] == 900

    # 3. No-op supplement does not push a redundant snapshot
    r3 = client.post(
        f"/api/papers/{demo_id}/revise",
        headers=headers,
        json={"target": "terms", "mode": "supplement"},
    )
    assert r3.status_code == 200
    d3 = r3.json()
    assert d3["revision_history_count"] == 2
    assert "未发现新的遗漏" in d3["change_summary"]

    # 4. Revise mode edits existing term
    r4 = client.post(
        f"/api/papers/{demo_id}/revise",
        headers=headers,
        json={"target": "terms", "mode": "revise", "instruction": "修正 ARG 的通俗解释"},
    )
    assert r4.status_code == 200
    d4 = r4.json()
    assert d4["revision_history_count"] == 3
    assert d4["analysis"]["glossary_and_symbols"][0]["plain_meaning"] == "修订后的自适应路由门控解释"

    # 5. Undo stack unwinds 3 -> 2 -> 1 -> 0 cleanly
    u1 = client.post(f"/api/papers/{demo_id}/revise/undo")
    assert u1.status_code == 200
    assert u1.json()["revision_history_count"] == 2
    assert len(u1.json()["analysis"]["glossary_and_symbols"]) == 14

    u2 = client.post(f"/api/papers/{demo_id}/revise/undo")
    assert u2.status_code == 200
    assert u2.json()["revision_history_count"] == 1
    assert len(u2.json()["analysis"]["glossary_and_symbols"]) == 12

    u3 = client.post(f"/api/papers/{demo_id}/revise/undo")
    assert u3.status_code == 200
    assert u3.json()["can_undo"] is False
    assert u3.json()["revision_history_count"] == 0
    assert len(u3.json()["analysis"]["glossary_and_symbols"]) == 10

    # Extra undo returns HTTP 400
    u4 = client.post(f"/api/papers/{demo_id}/revise/undo")
    assert u4.status_code == 400


def test_targeted_revision_all_targets_edge_cases_and_clean_delete(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    headers = {"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test-rev2", "X-LLM-Model": "deepseek-chat"}

    # 1. Unanalyzed uploaded paper rejects /revise with analysis_not_ready
    up = client.post(
        "/api/papers/upload",
        files={"file": ("unanalyzed.pdf", _make_sample_pdf_bytes("Unanalyzed Paper"), "application/pdf")},
    ).json()
    unanalyzed_id = up["id"]
    err_un = client.post(
        f"/api/papers/{unanalyzed_id}/revise",
        headers=headers,
        json={"target": "summary", "instruction": "修正标题"},
    )
    assert err_un.status_code == 400
    assert err_un.json()["error"]["code"] == "analysis_not_ready"

    demo_id = client.post("/api/papers/demo").json()["id"]
    detail0 = client.get(f"/api/papers/{demo_id}").json()

    # 2. Empty instruction validation
    assert (
        client.post(
            f"/api/papers/{demo_id}/revise",
            headers=headers,
            json={"target": "flow_graph", "instruction": "   "},
        ).status_code
        == 400
    )
    assert (
        client.post(
            f"/api/papers/{demo_id}/revise",
            headers=headers,
            json={"target": "terms", "mode": "revise", "instruction": ""},
        ).status_code
        == 400
    )

    # 3. Missing API key -> 400 missing_api_key
    no_key = client.post(
        f"/api/papers/{demo_id}/revise",
        json={"target": "summary", "instruction": "修改一句话总结"},
    )
    assert no_key.status_code == 400
    assert no_key.json()["error"]["code"] == "missing_api_key"

    # 4. Multi-target fake LLM covering flow_graph, innovations, summary+tags, auto, and bad payload
    step = {"name": ""}

    class FakeMultiReviseLLM:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            name = step["name"]
            usage = TokenUsage(prompt_tokens=200, completion_tokens=100, total_tokens=300)
            if name == "flow_graph":
                nodes = list(detail0["analysis"]["architecture_graph"]["nodes"][:3])
                # Omit group on node 0 to verify backend preserves/fills group cleanly
                nodes[0] = dict(nodes[0], label="修正后输入", group="")
                edges = [{"id": "e1", "source": nodes[0]["id"], "target": nodes[1]["id"], "kind": "flow"}]
                return (
                    {
                        "change_summary": "精简流程图并修正输入节点名称。",
                        "architecture_graph": {
                            "diagram_title": "修订后 GSCA 流程图",
                            "diagram_mode": "network_architecture",
                            "nodes": nodes,
                            "edges": edges,
                        },
                    },
                    usage,
                )
            if name == "innovations":
                inns = list(detail0["analysis"]["innovations"])
                inns[-1] = dict(
                    inns[-1],
                    status="verified",
                    ablation_evidence="补充了视频零样本对比实验数据。",
                    verification_reason="用户已核实附录新增对照表。",
                )
                return ({"change_summary": "更新第 4 条创新点核验状态。", "innovations": inns}, usage)
            if name == "summary":
                meta = dict(detail0["analysis"]["paper_meta"])
                meta["one_line_summary"] = "修订后的精准一句话总结。"
                meta["title"] = "GSCA Revised Title"
                return (
                    {
                        "change_summary": "修正了标题、一句话总结与标签。",
                        "paper_meta": meta,
                        "tags": ["稀疏注意力", "长上下文"],
                    },
                    usage,
                )
            if name == "auto":
                meta_new = dict(detail0["analysis"]["paper_meta"], core_method="自动识别并修正的核心方法描述。")
                terms_new = list(detail0["analysis"]["glossary_and_symbols"]) + [
                    {
                        "id": "term_auto_1",
                        "term": "Sink Token",
                        "kind": "paper_term",
                        "plain_meaning": "注意力汇聚词元",
                        "context_meaning": "句首容易吸走大量注意力的词元。",
                        "first_anchor": "p1_b0",
                    }
                ]
                return (
                    {
                        "revised_targets": ["summary", "terms"],
                        "change_summary": "自动识别并同步修正了核心方法与 Sink Token 术语。",
                        "paper_meta": meta_new,
                        "glossary_and_symbols": terms_new,
                        "architecture_graph": None,
                        "innovations": None,
                    },
                    usage,
                )
            if name == "invalid":
                return ({"change_summary": "oops", "architecture_graph": {"nodes": [], "edges": []}}, usage)
            # textless paper fallback test
            return (
                {
                    "change_summary": "无文本区块时优雅补充了术语。",
                    "added_glossary_items": [
                        {
                            "id": "term_scan",
                            "term": "ScanTerm",
                            "kind": "paper_term",
                            "plain_meaning": "扫描版测试术语",
                            "context_meaning": "验证无 PDF 文本区块时不会崩溃。",
                            "first_anchor": "",
                        }
                    ],
                },
                usage,
            )

    monkeypatch.setattr("backend.pipeline.extractor.default_llm_client", FakeMultiReviseLLM())

    # 4a. flow_graph revision + dangling related_node_ids pruning
    step["name"] = "flow_graph"
    rf = client.post(
        f"/api/papers/{demo_id}/revise",
        headers=headers,
        json={"target": "flow_graph", "instruction": "精简节点并修正输入名"},
    )
    assert rf.status_code == 200
    df = rf.json()
    assert df["revised_targets"] == ["flow_graph"]
    assert df["analysis"]["architecture_graph"]["nodes"][0]["label"] == "修正后输入"
    assert df["analysis"]["architecture_graph"]["nodes"][0]["group"] != ""
    remaining_node_ids = {n["id"] for n in df["analysis"]["architecture_graph"]["nodes"]}
    for inn in df["analysis"]["innovations"]:
        assert all(nid in remaining_node_ids for nid in inn["related_node_ids"])
    assert df["analysis"]["glossary_and_symbols"] == detail0["analysis"]["glossary_and_symbols"]

    # 4b. innovations revision
    step["name"] = "innovations"
    ri = client.post(
        f"/api/papers/{demo_id}/revise",
        headers=headers,
        json={"target": "innovations", "instruction": "第 4 条创新点实际已有消融验证"},
    )
    assert ri.status_code == 200
    assert ri.json()["analysis"]["innovations"][-1]["status"] == "verified"

    # 4c. summary + tags revision
    step["name"] = "summary"
    rs = client.post(
        f"/api/papers/{demo_id}/revise",
        headers=headers,
        json={"target": "summary", "instruction": "修改标题、总结并添加标签 稀疏注意力 和 长上下文"},
    )
    assert rs.status_code == 200
    ds = rs.json()
    assert ds["analysis"]["paper_meta"]["title"] == "GSCA Revised Title"
    assert ds["analysis"]["paper_meta"]["one_line_summary"] == "修订后的精准一句话总结。"
    assert ds["analysis"]["paper_meta"]["arxiv_id"] == detail0["analysis"]["paper_meta"]["arxiv_id"]
    assert ds["tags"] == ["稀疏注意力", "长上下文"]

    # 4d. auto multi-target revision
    step["name"] = "auto"
    ra = client.post(
        f"/api/papers/{demo_id}/revise",
        headers=headers,
        json={"target": "auto", "instruction": "修正核心方法并补充 Sink Token 术语"},
    )
    assert ra.status_code == 200
    da = ra.json()
    assert set(da["revised_targets"]) == {"summary", "terms"}
    assert da["analysis"]["paper_meta"]["core_method"] == "自动识别并修正的核心方法描述。"
    assert any(g["term"] == "Sink Token" for g in da["analysis"]["glossary_and_symbols"])

    # 4e. Invalid LLM output -> 400 and does NOT mutate DB or undo stack
    prev_hist_count = da["revision_history_count"]
    step["name"] = "invalid"
    rbad = client.post(
        f"/api/papers/{demo_id}/revise",
        headers=headers,
        json={"target": "flow_graph", "instruction": "触发空节点返回"},
    )
    assert rbad.status_code == 400
    assert rbad.json()["error"]["code"] == "llm_json_parse_failed"
    after_bad = client.get(f"/api/papers/{demo_id}").json()
    assert after_bad["revision_history_count"] == prev_hist_count
    assert len(after_bad["analysis"]["architecture_graph"]["nodes"]) == 3

    # 5. Paper without PDF text blocks degrades gracefully (no crash)
    textless_id = "textless-paper-01"
    db.upsert_paper(
        paper_id=textless_id,
        sha256="sha-textless-01",
        title="Scanned Paper Without Text Blocks",
        filename="scanned_no_text.pdf",
        arxiv_id=None,
        page_count=2,
        status="analyzed",
        is_scanned=True,
        pdf_path=db.to_relative_pdf_path(textless_id),
        blocks={},
        figures=[],
        method_pages=[1],
        analysis=detail0["analysis"],
    )
    step["name"] = "textless"
    rt = client.post(
        f"/api/papers/{textless_id}/revise",
        headers=headers,
        json={"target": "terms", "mode": "supplement", "terms_to_add": ["ScanTerm"]},
    )
    assert rt.status_code == 200
    dt = rt.json()
    scan_item = next(g for g in dt["analysis"]["glossary_and_symbols"] if g["term"] == "ScanTerm")
    assert scan_item["first_anchor"] == ""
    assert dt["can_undo"] is True

    # 6. Verify DELETE /api/papers/{id} cleans up DB row, chat sessions, and revision history
    db.create_chat_session(textless_id, title="即将删除的对话")
    assert len(db.list_chat_sessions(textless_id)) == 1
    del_resp = client.delete(f"/api/papers/{textless_id}")
    assert del_resp.status_code == 200
    assert del_resp.json() == {"deleted": True, "id": textless_id}
    assert client.get(f"/api/papers/{textless_id}").status_code == 404
    assert db.list_chat_sessions(textless_id) == []


def test_survey_context_preserves_literature_review_tables_and_outline() -> None:
    from backend.pipeline.extractor import build_survey_context

    long_filler = "Detailed survey analysis of multiple architectures and trade-offs. " * 25
    blocks: dict[str, dict[str, Any]] = {
        "p1_b0": {"block_id": "p1_b0", "page": 1, "type": "heading", "text": "Abstract"},
        "p1_b1": {"block_id": "p1_b1", "page": 1, "type": "text", "text": "This survey reviews long-context Transformers."},
        "p1_b2": {"block_id": "p1_b2", "page": 1, "type": "heading", "text": "1 Introduction"},
        "p1_b3": {"block_id": "p1_b3", "page": 1, "type": "text", "text": long_filler},
        "p2_b0": {"block_id": "p2_b0", "page": 2, "type": "heading", "text": "2 Literature Review and Taxonomy"},
        "p2_b1": {"block_id": "p2_b1", "page": 2, "type": "text", "text": "CRITICAL_LIT_REVIEW_TAXONOMY_AXIS: sparse vs linear vs recurrent."},
        "p2_b2": {"block_id": "p2_b2", "page": 2, "type": "text", "text": long_filler},
        "p3_b0": {"block_id": "p3_b0", "page": 3, "type": "heading", "text": "3 Paradigm A: Sparse Attention"},
        "p3_b1": {"block_id": "p3_b1", "page": 3, "type": "text", "text": long_filler},
        "p4_b0": {"block_id": "p4_b0", "page": 4, "type": "heading", "text": "4 Paradigm B: Linear & State-Space Models"},
        "p4_b1": {"block_id": "p4_b1", "page": 4, "type": "text", "text": long_filler},
        "p4_t0": {"block_id": "p4_t0", "page": 4, "type": "table", "text": "Table 1 Comparison: Sparse O(Lk) vs Linear O(Ld) vs SSM O(L)."},
        "p5_b0": {"block_id": "p5_b0", "page": 5, "type": "heading", "text": "5 Benchmarks and Evaluation"},
        "p5_t0": {"block_id": "p5_t0", "page": 5, "type": "table", "text": "Table 2 Benchmarks: LongBench, RULER, Needle-in-a-Haystack."},
        "p6_b0": {"block_id": "p6_b0", "page": 6, "type": "heading", "text": "6 Open Challenges and Future Directions"},
        "p6_b1": {"block_id": "p6_b1", "page": 6, "type": "text", "text": "OPEN_CHALLENGE_EXTRAPOLATION: length generalization beyond 1M tokens."},
        "p7_b0": {"block_id": "p7_b0", "page": 7, "type": "heading", "text": "References"},
        "p7_b1": {"block_id": "p7_b1", "page": 7, "type": "text", "text": "[1] REF_ONLY_DO_NOT_INCLUDE_2025."},
    }

    ctx = build_survey_context(blocks, max_chars=4500)
    assert "综述完整章节大纲" in ctx
    assert "2 Literature Review and Taxonomy" in ctx
    assert "6 Open Challenges and Future Directions" in ctx
    assert "CRITICAL_LIT_REVIEW_TAXONOMY_AXIS" in ctx
    assert "Table 1 Comparison: Sparse O(Lk) vs Linear O(Ld) vs SSM O(L)." in ctx
    assert "Table 2 Benchmarks: LongBench, RULER, Needle-in-a-Haystack." in ctx
    assert "OPEN_CHALLENGE_EXTRAPOLATION" in ctx
    assert "REF_ONLY_DO_NOT_INCLUDE_2025" not in ctx


def _make_survey_pdf_bytes() -> bytes:
    doc = fitz.open()
    try:
        p1 = doc.new_page(width=612, height=792)
        p1.insert_text(fitz.Point(55, 65), "A Comprehensive Survey on Long-Context LLMs", fontsize=14, fontname="hebo")
        p1.insert_text(fitz.Point(55, 100), "Abstract", fontsize=11, fontname="hebo")
        p1.insert_textbox(
            fitz.Rect(55, 110, 555, 185),
            "This survey systematically categorizes long-context LLM methods into Sparse Attention, "
            "Linear/SSM Architectures, and Memory-Augmented Retrieval, comparing them on LongBench and RULER.",
            fontsize=9.5,
            fontname="helv",
        )
        p1.insert_text(fitz.Point(55, 205), "2 Taxonomy of Method Families", fontsize=11, fontname="hebo")
        p1.insert_textbox(
            fitz.Rect(55, 215, 555, 310),
            "Sparse Attention (StreamingLLM, BigBird) restricts attention windows. Linear and State Space Models "
            "(Mamba, RWKV) achieve O(L) complexity. Memory-Augmented methods (Infini-attention) compress history.",
            fontsize=9.5,
            fontname="helv",
        )
        p1.insert_text(fitz.Point(55, 330), "3 Benchmarks and Open Challenges", fontsize=11, fontname="hebo")
        p1.insert_textbox(
            fitz.Rect(55, 340, 555, 430),
            "Table 1 compares trade-offs on LongBench and RULER. Key open challenges include faithful multi-hop "
            "reasoning over 1M tokens and unified hardware-aware kernels.",
            fontsize=9.5,
            fontname="helv",
        )
        return doc.tobytes()
    finally:
        doc.close()


def test_survey_stage1_stage2_extraction_taxonomy_and_backward_compat(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend.schemas import PaperAnalysisResult

    # 1. Backward compatibility: non-survey demo paper has survey_overview=None and innovation.category=None
    demo_id = client.post("/api/papers/demo").json()["id"]
    demo_detail = client.get(f"/api/papers/{demo_id}").json()
    assert demo_detail["analysis"]["survey_overview"] is None
    assert all(inn["category"] is None for inn in demo_detail["analysis"]["innovations"])

    # Legacy JSON without survey_overview or category fields validates cleanly
    legacy_payload = dict(demo_detail["analysis"])
    legacy_payload.pop("survey_overview", None)
    for inn in legacy_payload["innovations"]:
        inn.pop("category", None)
    validated_legacy = PaperAnalysisResult(**legacy_payload)
    assert validated_legacy.survey_overview is None
    assert all(inn.category is None for inn in validated_legacy.innovations)

    # 2. Upload & analyze a survey paper end-to-end
    up = client.post(
        "/api/papers/upload",
        files={"file": ("long_context_survey.pdf", _make_survey_pdf_bytes(), "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]
    detail0 = client.get(f"/api/papers/{paper_id}").json()
    real_bids = list(detail0["blocks"].keys())

    captured_calls: list[dict[str, str]] = []

    class FakeSurveyLLM:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            captured_calls.append({"sys": system_prompt, "usr": user_prompt})
            if len(captured_calls) == 1:
                return (
                    {
                        "paper_meta": {
                            "title": "A Comprehensive Survey on Long-Context LLMs",
                            "authors": ["Survey Author"],
                            "domain": "ai_cs",
                            "paper_type": "review_survey",
                            "one_line_summary": "系统梳理长上下文大模型三大主流路线、评测基准与开放挑战。",
                            "core_problem": "长上下文扩展面临计算复杂度、检索退化与评测体系分散问题。",
                            "core_method": "按稀疏注意力、线性/状态空间模型、记忆检索三大范式构建分类框架。",
                        },
                        "key_visual_refs": ["Table 1"],
                        "glossary_and_symbols": [
                            {
                                "id": "term_1",
                                "term": "State Space Model (SSM)",
                                "kind": "paper_term",
                                "plain_meaning": "状态空间序列模型",
                                "context_meaning": "实现线性复杂度长序列建模的代表架构流派（如 Mamba）。",
                                "first_anchor": real_bids[0],
                            },
                            {
                                "id": "term_2",
                                "term": "RULER",
                                "kind": "paper_term",
                                "plain_meaning": "长上下文合成评测基准",
                                "context_meaning": "检验长距检索与多跳推理有效上下文长度的核心基准。",
                                "first_anchor": real_bids[-1],
                            },
                        ],
                    },
                    TokenUsage(prompt_tokens=900, completion_tokens=300, total_tokens=1200),
                )

            # Stage 2 returns 13 nodes (valid for survey_taxonomy <= 15 without triggering Critic!)
            nodes = [
                {
                    "id": f"sn_{i}",
                    "label": f"分类节点 {i}",
                    "diff_tag": "io" if i == 1 else ("backbone" if i <= 4 else ("proposed" if i <= 9 else "loss")),
                    "group": "研究问题" if i <= 2 else ("主流方法流派" if i <= 9 else "评测基准与挑战"),
                    "param_state": "none",
                    "in_shape": "N/A",
                    "out_shape": "N/A",
                    "summary": f"综述分支 {i}",
                    "anchor_ids": [real_bids[0]],
                }
                for i in range(1, 14)
            ]
            edges = [
                {"id": f"se_{i}", "source": "sn_1" if i <= 4 else f"sn_{i - 1}", "target": f"sn_{i}", "kind": "flow"}
                for i in range(2, 14)
            ]
            return (
                {
                    "architecture_graph": {
                        "diagram_title": "长上下文大模型研究全景与分类图谱",
                        "diagram_mode": "survey_taxonomy",
                        "nodes": nodes,
                        "edges": edges,
                    },
                    "innovations": [
                        {
                            "id": "inn_1",
                            "category": "taxonomy",
                            "title": "三大范式统一分类体系",
                            "claim": "按注意力稀疏化、线性/SSM 替代、外挂记忆压缩三轴统一梳理长上下文技术。",
                            "diff_from_baseline": "较早期按位置编码划分的综述更能反映推理显存瓶颈。",
                            "related_node_ids": ["sn_1", "sn_5"],
                            "ablation_evidence": "Section 2 与 Table 1 系统归纳了 30+ 代表性工作。",
                            "status": "verified",
                            "verification_reason": "Table 1 给出了三大流派的系统对比汇总。",
                            "claim_anchors": [real_bids[0]],
                            "ablation_anchors": [real_bids[-1]],
                        },
                        {
                            "id": "inn_2",
                            "category": "challenge",
                            "title": "百万 Token 多跳忠实推理瓶颈",
                            "claim": "现有方法在超长上下文复杂多跳推理上仍存在显著有效长度折损。",
                            "diff_from_baseline": "超越简单大海捞针测试，指出推理一致性挑战。",
                            "related_node_ids": ["sn_12"],
                            "ablation_evidence": "Section 3 总结 RULER 多跳任务退化趋势并提出未来研究方向。",
                            "status": "unverified",
                            "verification_reason": "属于综述提出的开放性挑战与未来探索方向。",
                            "claim_anchors": [real_bids[-1]],
                            "ablation_anchors": [],
                        },
                        {
                            "id": "inn_3",
                            # Omit category to test survey auto-fallback -> "comparison" (since verified)
                            "title": "稀疏注意力与线性模型权衡规律",
                            "claim": "稀疏注意力保精度但仍有缓存压力，线性/SSM 省显存但回忆精度偏弱。",
                            "diff_from_baseline": "横向对比两类范式的精度-显存帕累托前沿。",
                            "related_node_ids": ["sn_5", "sn_6"],
                            "ablation_evidence": "Table 1 跨模型汇总对比结果。",
                            "status": "verified",
                            "verification_reason": "多篇文献实证对比支撑该权衡结论。",
                            "claim_anchors": [real_bids[0]],
                            "ablation_anchors": [],
                        },
                    ],
                    "survey_overview": {
                        "taxonomy_summary": "本综述从复杂度与记忆机制出发，将长上下文方法划分为稀疏注意力、线性/SSM 与记忆增强三大流派。",
                        "method_families": [
                            {
                                "id": "fam_1",
                                "family_name": "稀疏注意力 (Sparse Attention)",
                                "core_idea": "仅对关键 Token 或局部滑窗计算注意力，降低二次复杂度。",
                                "representative_works": ["StreamingLLM (2023)", "BigBird (2020)"],
                                "pros": "易于复用预训练 Transformer 权重，检索精度高。",
                                "cons": "KV-Cache 仍随长度线性增长，动态路由有额外开销。",
                                "best_for": "需要高精度精确检索的长文档问答场景。",
                                "evidence_anchor": real_bids[1] if len(real_bids) > 1 else real_bids[0],
                            },
                            {
                                "id": "fam_2",
                                "family_name": "线性注意力与状态空间模型 (Linear / SSM)",
                                "core_idea": "用递推隐藏状态替代 Softmax 注意力矩阵，实现 O(L) 推理复杂度。",
                                "representative_works": ["Mamba (2023)", "RWKV (2023)"],
                                "pros": "恒定推理显存与极高吞吐量。",
                                "cons": "固定状态容量限制了精确键值回忆能力。",
                                "best_for": "超长流式生成与显存受限端侧部署。",
                                "evidence_anchor": "p99_invalid_anchor",
                            },
                            {
                                "id": "fam_3",
                                "family_name": "记忆增强与分段压缩 (Memory-Augmented)",
                                "core_idea": "分段处理长文本并将历史压缩至压缩记忆矩阵或外部检索库。",
                                "representative_works": ["Infini-attention (2024)"],
                                "pros": "理论上支持无限长度流式输入。",
                                "cons": "压缩失真与检索误差会累积传播。",
                                "best_for": "多轮长对话与跨文档持续记忆任务。",
                                "evidence_anchor": real_bids[-1],
                            },
                        ],
                        "open_challenges": [
                            "超长上下文下的多跳忠实推理与抗干扰能力不足。",
                            "缺乏面向 1M+ 序列的统一硬件感知算子与低成本评测基准。",
                            "混合架构中稀疏注意力与 SSM 层的最优配比尚无理论指导。",
                        ],
                    },
                },
                TokenUsage(prompt_tokens=1600, completion_tokens=800, total_tokens=2400),
            )

    monkeypatch.setattr(extractor, "default_llm_client", FakeSurveyLLM())
    headers = {"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test-survey", "X-LLM-Model": "deepseek-chat"}

    sse_resp = client.post(
        f"/api/papers/{paper_id}/analyze",
        headers=headers,
        json={"force": True, "language": "zh"},
    )
    assert sse_resp.status_code == 200
    events = _parse_sse_events(sse_resp.text)
    assert events[-1][0] == "done"

    # Exactly 2 LLM calls (Stage 1 + Stage 2; Critic did NOT trigger for 13 nodes in survey_taxonomy!)
    assert len(captured_calls) == 2
    assert "review_survey" in captured_calls[0]["sys"]
    assert "survey_taxonomy" in captured_calls[1]["sys"]
    assert "survey_overview" in captured_calls[1]["usr"]
    assert "综述完整章节大纲" in captured_calls[1]["usr"]

    # Check Stage 2 partial SSE also carried survey_overview
    stage2_partials = [ev[1] for ev in events if ev[0] == "partial" and ev[1].get("stage") == "stage2"]
    assert len(stage2_partials) == 1
    assert stage2_partials[0]["survey_overview"] is not None

    analysis = events[-1][1]["analysis"]
    assert analysis["paper_meta"]["paper_type"] == "review_survey"
    assert analysis["architecture_graph"]["diagram_mode"] == "survey_taxonomy"
    assert len(analysis["architecture_graph"]["nodes"]) == 13
    assert [inn["category"] for inn in analysis["innovations"]] == ["taxonomy", "challenge", "comparison"]

    sov = analysis["survey_overview"]
    assert sov is not None
    assert "三大流派" in sov["taxonomy_summary"]
    assert len(sov["method_families"]) == 3
    assert len(sov["open_challenges"]) == 3
    # Every method family anchor was resolved to a real validated Anchor dict
    for fam in sov["method_families"]:
        anc = fam["evidence_anchor"]
        assert anc is not None
        assert anc["block_id"] in detail0["blocks"]
        assert len(anc["bbox"]) == 4

    # Reload from SQLite preserves survey_overview & category
    reloaded = client.get(f"/api/papers/{paper_id}").json()
    assert reloaded["analysis"]["survey_overview"]["method_families"][0]["family_name"].startswith("稀疏注意力")
    assert reloaded["analysis"]["innovations"][0]["category"] == "taxonomy"


def test_survey_targeted_revision_undo_and_chat_followups(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Seed a parsed + analyzed survey paper (starting with survey_overview=None to also test generating on legacy cached survey)
    up = client.post(
        "/api/papers/upload",
        files={"file": ("survey_revise.pdf", _make_survey_pdf_bytes(), "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]
    detail0 = client.get(f"/api/papers/{paper_id}").json()
    real_bids = list(detail0["blocks"].keys())

    initial_survey_analysis = {
        "paper_meta": {
            "id": paper_id,
            "title": "A Comprehensive Survey on Long-Context LLMs",
            "authors": ["Survey Author"],
            "arxiv_id": None,
            "paper_type": "review_survey",
            "domain": "ai_cs",
            "domain_preset": "auto",
            "one_line_summary": "长上下文综述初版。",
            "core_problem": "长上下文扩展瓶颈。",
            "core_method": "三大技术路线分类。",
        },
        "architecture_graph": {
            "diagram_title": "长上下文综述分类图谱",
            "diagram_mode": "survey_taxonomy",
            "nodes": [
                {
                    "id": "n1",
                    "label": "长上下文综述",
                    "diff_tag": "io",
                    "group": "研究问题",
                    "param_state": "none",
                    "in_shape": "N/A",
                    "out_shape": "N/A",
                    "summary": "综述主干",
                    "anchor_ids": [real_bids[0]],
                },
                {
                    "id": "n2",
                    "label": "稀疏注意力流派",
                    "diff_tag": "proposed",
                    "group": "主流方法",
                    "param_state": "none",
                    "in_shape": "N/A",
                    "out_shape": "N/A",
                    "summary": "代表方法流派",
                    "anchor_ids": [real_bids[0]],
                },
            ],
            "edges": [{"id": "e1", "source": "n1", "target": "n2", "kind": "flow", "label": "分类"}],
        },
        "innovations": [
            {
                "id": "inn_1",
                "category": "taxonomy",
                "title": "综述分类体系",
                "claim": "按注意力与记忆机制划分。",
                "diff_from_baseline": "视角更系统。",
                "related_node_ids": ["n1", "n2"],
                "ablation_evidence": "Table 1 汇总。",
                "status": "verified",
                "verification_reason": "多篇文献归纳支撑。",
                "claim_anchors": [real_bids[0]],
                "ablation_anchors": [],
            }
        ],
        "glossary_and_symbols": [
            {
                "id": "term_1",
                "term": "RULER",
                "kind": "paper_term",
                "plain_meaning": "长上下文基准",
                "context_meaning": "评测多跳推理长度。",
                "first_anchor": real_bids[0],
            }
        ],
        "survey_overview": None,
        "usage_stats": None,
    }
    db.save_analysis(paper_id, initial_survey_analysis, status="analyzed", paper_type="review_survey", domain="ai_cs")

    step = {"mode": ""}
    seen_prompts: list[dict[str, str]] = []

    class FakeSurveyReviseChatLLM:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            seen_prompts.append({"sys": system_prompt, "usr": user_prompt})
            usage = TokenUsage(prompt_tokens=220, completion_tokens=130, total_tokens=350)
            m = step["mode"]
            if m == "survey_overview":
                return (
                    {
                        "change_summary": "已补充生成主流方法族横向对比表（含 2 个流派与 2 项开放挑战）。",
                        "survey_overview": {
                            "taxonomy_summary": "围绕复杂度与记忆压缩划分主流长上下文流派。",
                            "method_families": [
                                {
                                    "id": "fam_1",
                                    "family_name": "稀疏注意力",
                                    "core_idea": "局部滑窗 + 稀疏全局路由",
                                    "representative_works": ["StreamingLLM", "BigBird"],
                                    "pros": "易微调、检索强",
                                    "cons": "KV 缓存压力仍大",
                                    "best_for": "长文档检索",
                                    "evidence_anchor": real_bids[0],
                                },
                                {
                                    "id": "fam_2",
                                    "family_name": "线性/SSM",
                                    "core_idea": "递推状态空间",
                                    "representative_works": ["Mamba", "RWKV"],
                                    "pros": "O(L) 推理速度",
                                    "cons": "精确回忆偏弱",
                                    "best_for": "超长流式任务",
                                    "evidence_anchor": real_bids[-1],
                                },
                            ],
                            "open_challenges": ["多跳忠实推理瓶颈", "超长硬件算子融合"],
                        },
                    },
                    usage,
                )
            if m == "innovations":
                return (
                    {
                        "change_summary": "补充了开放挑战洞察条目。",
                        "innovations": initial_survey_analysis["innovations"]
                        + [
                            {
                                "id": "inn_2",
                                "category": "challenge",
                                "title": "百万上下文多跳忠实性挑战",
                                "claim": "超长输入中多跳推理准确率明显下滑。",
                                "diff_from_baseline": "暴露了单针检索基准的盲区。",
                                "related_node_ids": ["n2"],
                                "ablation_evidence": "Section 3 引用 RULER 结果总结。",
                                "status": "unverified",
                                "verification_reason": "属于综述提出的开放性探索方向。",
                                "claim_anchors": [real_bids[-1]],
                                "ablation_anchors": [],
                            }
                        ],
                    },
                    usage,
                )
            if m == "auto":
                return (
                    {
                        "revised_targets": ["survey_overview", "flow_graph"],
                        "change_summary": "在分类图谱和对比表中同步补充了记忆增强流派。",
                        "architecture_graph": {
                            "diagram_title": "长上下文综述分类图谱（更新版）",
                            "diagram_mode": "survey_taxonomy",
                            "nodes": initial_survey_analysis["architecture_graph"]["nodes"]
                            + [
                                {
                                    "id": "n3",
                                    "label": "记忆增强流派",
                                    "diff_tag": "modified",
                                    "group": "主流方法",
                                    "param_state": "none",
                                    "in_shape": "N/A",
                                    "out_shape": "N/A",
                                    "summary": "历史分段压缩",
                                    "anchor_ids": [real_bids[0]],
                                }
                            ],
                            "edges": initial_survey_analysis["architecture_graph"]["edges"]
                            + [{"id": "e2", "source": "n1", "target": "n3", "kind": "flow", "label": "分类"}],
                        },
                        "survey_overview": {
                            "taxonomy_summary": "新增记忆增强流派后的三大主流路线对比。",
                            "method_families": [
                                {
                                    "id": "fam_1",
                                    "family_name": "稀疏注意力",
                                    "core_idea": "局部滑窗 + 稀疏全局路由",
                                    "representative_works": ["StreamingLLM"],
                                    "pros": "易微调",
                                    "cons": "KV 缓存占用高",
                                    "best_for": "精确检索",
                                    "evidence_anchor": real_bids[0],
                                },
                                {
                                    "id": "fam_3",
                                    "family_name": "记忆增强",
                                    "core_idea": "分段压缩历史记忆",
                                    "representative_works": ["Infini-attention"],
                                    "pros": "支持无限长度流式输入",
                                    "cons": "压缩失真累积",
                                    "best_for": "持续记忆长对话",
                                    "evidence_anchor": real_bids[0],
                                },
                            ],
                            "open_challenges": ["多跳忠实推理瓶颈", "记忆压缩无损性"],
                        },
                        "glossary_and_symbols": None,
                        "innovations": None,
                        "paper_meta": None,
                        "tags": None,
                    },
                    usage,
                )
            # chat with empty followups -> backend supplies survey-specific follow-ups
            return (
                {
                    "answer": "本综述将长上下文方法划分为稀疏注意力、线性/SSM 与记忆增强三大流派。",
                    "cited_block_ids": [real_bids[0]],
                    "suggested_followups": [],
                },
                usage,
            )

    monkeypatch.setattr("backend.pipeline.extractor.default_llm_client", FakeSurveyReviseChatLLM())
    headers = {"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test-srev", "X-LLM-Model": "deepseek-chat"}

    # 1. Generate/revise survey_overview on a legacy survey where survey_overview was None
    step["mode"] = "survey_overview"
    r1 = client.post(
        f"/api/papers/{paper_id}/revise",
        headers=headers,
        json={"target": "survey_overview", "instruction": "请根据原文补充主流方法族对比表与开放挑战"},
    )
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["revised_targets"] == ["survey_overview"]
    assert len(d1["analysis"]["survey_overview"]["method_families"]) == 2
    assert d1["analysis"]["survey_overview"]["method_families"][0]["evidence_anchor"]["block_id"] in detail0["blocks"]
    assert d1["can_undo"] is True
    assert d1["revision_history_count"] == 1
    assert d1["interaction_usage"]["revision_calls"] == 1

    # 2. Revise survey innovations (prompt must use survey insights framing, not ablation)
    step["mode"] = "innovations"
    r2 = client.post(
        f"/api/papers/{paper_id}/revise",
        headers=headers,
        json={"target": "innovations", "instruction": "补充百万 Token 多跳推理挑战"},
    )
    assert r2.status_code == 200
    assert "综述" in seen_prompts[-1]["sys"]
    assert r2.json()["analysis"]["innovations"][-1]["category"] == "challenge"
    assert r2.json()["revision_history_count"] == 2

    # 3. Auto revision updating BOTH survey_overview and flow_graph
    step["mode"] = "auto"
    r3 = client.post(
        f"/api/papers/{paper_id}/revise",
        headers=headers,
        json={"target": "auto", "instruction": "在分类图谱和方法对比表中补充记忆增强流派"},
    )
    assert r3.status_code == 200
    d3 = r3.json()
    assert set(d3["revised_targets"]) == {"survey_overview", "flow_graph"}
    assert len(d3["analysis"]["architecture_graph"]["nodes"]) == 3
    assert any(f["family_name"] == "记忆增强" for f in d3["analysis"]["survey_overview"]["method_families"])
    assert d3["revision_history_count"] == 3

    # 4. Undo unwinds cleanly (restoring previous survey_overview + 2-node graph)
    u1 = client.post(f"/api/papers/{paper_id}/revise/undo")
    assert u1.status_code == 200
    assert u1.json()["restored_target"] == "auto"
    assert len(u1.json()["analysis"]["architecture_graph"]["nodes"]) == 2
    assert len(u1.json()["analysis"]["survey_overview"]["method_families"]) == 2
    assert u1.json()["revision_history_count"] == 2

    # 5. Survey paper chat supplies survey-tailored default followups (NOT ablation study followups)
    step["mode"] = "chat"
    rc = client.post(
        f"/api/papers/{paper_id}/chat",
        headers=headers,
        json={"question": "这篇综述主要分成哪几个流派？", "history": []},
    )
    assert rc.status_code == 200
    followups = rc.json()["suggested_followups"]
    assert len(followups) >= 2
    assert any("流派" in f or "基准" in f or "开放挑战" in f for f in followups)
    assert not any("消融实验" in f for f in followups)


def test_manual_survey_mode_toggle_and_analyze_force_override(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. 404 for nonexistent paper
    assert client.patch("/api/papers/no-such-paper/mode", json={"survey_mode": True}).status_code == 404

    # 2. Unanalyzed uploaded paper supports toggling survey_mode cleanly
    up = client.post(
        "/api/papers/upload",
        files={"file": ("pending_mode_test.pdf", _make_sample_pdf_bytes("Pending Mode Test"), "application/pdf")},
    )
    assert up.status_code == 200
    pending_id = up.json()["id"]

    p_on = client.patch(f"/api/papers/{pending_id}/mode", json={"survey_mode": True})
    assert p_on.status_code == 200
    assert p_on.json() == {
        "paper_id": pending_id,
        "paper_type": "review_survey",
        "survey_mode": True,
        "analysis": None,
    }
    assert client.get(f"/api/papers/{pending_id}").json()["paper"]["paper_type"] == "review_survey"

    p_off = client.patch(f"/api/papers/{pending_id}/mode", json={"survey_mode": False})
    assert p_off.status_code == 200
    assert p_off.json()["survey_mode"] is False
    assert p_off.json()["paper_type"] != "review_survey"
    assert p_off.json()["analysis"] is None

    # 3. Analyzed paper (demo-gsca-v1, initially paper_type="architecture"): toggle ON -> review_survey, OFF -> restores "architecture"
    demo_id = client.post("/api/papers/demo").json()["id"]
    assert client.get(f"/api/papers/{demo_id}").json()["analysis"]["paper_meta"]["paper_type"] == "architecture"

    d_on = client.patch(f"/api/papers/{demo_id}/mode", json={"survey_mode": True})
    assert d_on.status_code == 200
    d_on_body = d_on.json()
    assert d_on_body["paper_type"] == "review_survey"
    assert d_on_body["survey_mode"] is True
    assert d_on_body["analysis"]["paper_meta"]["paper_type"] == "review_survey"
    # Persisted across GET detail & GET list
    assert client.get(f"/api/papers/{demo_id}").json()["analysis"]["paper_meta"]["paper_type"] == "review_survey"
    listed = {p["id"]: p for p in client.get("/api/papers").json()}
    assert listed[demo_id]["paper_type"] == "review_survey"

    d_off = client.patch(f"/api/papers/{demo_id}/mode", json={"survey_mode": False})
    assert d_off.status_code == 200
    assert d_off.json()["paper_type"] == "architecture"
    assert d_off.json()["survey_mode"] is False
    assert d_off.json()["analysis"]["paper_meta"]["paper_type"] == "architecture"
    assert client.get(f"/api/papers/{demo_id}").json()["analysis"]["paper_meta"]["paper_type"] == "architecture"

    # 4. POST /api/papers/{id}/analyze with force=False & survey_mode=True bypasses non-survey cache and forces review_survey
    detail_demo = client.get(f"/api/papers/{demo_id}").json()
    real_bid = next(iter(detail_demo["blocks"].keys()))
    captured: list[dict[str, str]] = []

    class FakeForcedSurveyLLM:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            captured.append({"sys": system_prompt, "usr": user_prompt})
            if len(captured) == 1:
                # Deliberately return non-survey paper_type to verify backend enforces review_survey when survey_mode=True
                return (
                    {
                        "paper_meta": {
                            "title": "GSCA Forced Survey Test",
                            "authors": ["Author"],
                            "domain": "ai_cs",
                            "paper_type": "architecture",
                            "one_line_summary": "强制综述模式解析测试。",
                            "core_problem": "综述问题域。",
                            "core_method": "综述分类脉络。",
                        },
                        "key_visual_refs": [],
                        "glossary_and_symbols": [
                            {
                                "id": "term_1",
                                "term": "GSCA",
                                "kind": "paper_term",
                                "plain_meaning": "门控稀疏注意力",
                                "context_meaning": "核心范式",
                                "first_anchor": real_bid,
                            }
                        ],
                    },
                    TokenUsage(prompt_tokens=200, completion_tokens=100, total_tokens=300),
                )
            return (
                {
                    "architecture_graph": {
                        "diagram_title": "综述分类图谱",
                        "diagram_mode": "survey_taxonomy",
                        "nodes": [
                            {
                                "id": "n1",
                                "label": "核心主题",
                                "diff_tag": "io",
                                "group": "问题域",
                                "param_state": "none",
                                "in_shape": "N/A",
                                "out_shape": "N/A",
                                "summary": "主题节点",
                                "anchor_ids": [real_bid],
                            },
                            {
                                "id": "n2",
                                "label": "稀疏路线",
                                "diff_tag": "proposed",
                                "group": "方法流派",
                                "param_state": "none",
                                "in_shape": "N/A",
                                "out_shape": "N/A",
                                "summary": "稀疏流派",
                                "anchor_ids": [real_bid],
                            },
                        ],
                        "edges": [{"id": "e1", "source": "n1", "target": "n2", "kind": "flow", "label": "分类"}],
                    },
                    "innovations": [
                        {
                            "id": "inn_1",
                            "category": "taxonomy",
                            "title": "稀疏注意力路线梳理",
                            "claim": "总结稀疏注意力核心路线。",
                            "diff_from_baseline": "对比稠密基线。",
                            "related_node_ids": ["n1", "n2"],
                            "ablation_evidence": "Table 1 对比汇总。",
                            "status": "verified",
                            "verification_reason": "多篇文献对比支撑。",
                            "claim_anchors": [real_bid],
                            "ablation_anchors": [],
                        }
                    ],
                    "survey_overview": {
                        "taxonomy_summary": "围绕稀疏注意力进行分类对比。",
                        "method_families": [
                            {
                                "id": "fam_1",
                                "family_name": "内容路由稀疏",
                                "core_idea": "自适应打分选 Top-k",
                                "representative_works": ["GSCA"],
                                "pros": "检索精度高",
                                "cons": "短序列有轻微开销",
                                "best_for": "128k 长上下文",
                                "evidence_anchor": real_bid,
                            }
                        ],
                        "open_challenges": ["跨模态视频长序列泛化"],
                    },
                },
                TokenUsage(prompt_tokens=300, completion_tokens=200, total_tokens=500),
            )

    monkeypatch.setattr(extractor, "default_llm_client", FakeForcedSurveyLLM())
    headers = {"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test-sm", "X-LLM-Model": "deepseek-chat"}

    # Even with force=False, survey_mode=True bypasses the old non-survey cache
    sse1 = client.post(
        f"/api/papers/{demo_id}/analyze",
        headers=headers,
        json={"force": False, "survey_mode": True, "language": "zh"},
    )
    assert sse1.status_code == 200
    ev1 = _parse_sse_events(sse1.text)
    assert ev1[-1][0] == "done"
    assert ev1[-1][1]["cached"] is False
    assert len(captured) == 2
    assert "综述模式" in captured[0]["sys"]
    assert "survey_taxonomy" in captured[1]["sys"]
    assert "综述完整章节大纲" in captured[1]["usr"]
    final_a = ev1[-1][1]["analysis"]
    assert final_a["paper_meta"]["paper_type"] == "review_survey"
    assert final_a["architecture_graph"]["diagram_mode"] == "survey_taxonomy"
    assert final_a["survey_overview"] is not None
    assert len(final_a["survey_overview"]["method_families"]) == 1

    # Subsequent call with force=False & survey_mode=True hits the survey cache cleanly (no extra LLM call)
    sse2 = client.post(
        f"/api/papers/{demo_id}/analyze",
        headers=headers,
        json={"force": False, "survey_mode": True, "language": "zh"},
    )
    assert sse2.status_code == 200
    ev2 = _parse_sse_events(sse2.text)
    assert len(ev2) == 1
    assert ev2[0][0] == "done"
    assert ev2[0][1]["cached"] is True
    assert len(captured) == 2


def test_spa_static_asset_mime_types_and_missing_asset_404(
    client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_dist = tmp_path / "fake_frontend_dist"
    (fake_dist / "assets").mkdir(parents=True)
    (fake_dist / "pdfjs" / "cmaps").mkdir(parents=True)
    (fake_dist / "pdfjs" / "standard_fonts").mkdir(parents=True)
    (fake_dist / "index.html").write_text("<!doctype html><html><body>SPA</body></html>", encoding="utf-8")
    (fake_dist / "assets" / "worker.mjs").write_text("export default 1;", encoding="utf-8")
    (fake_dist / "assets" / "decoder.wasm").write_bytes(b"\x00asm\x01\x00\x00\x00")
    (fake_dist / "pdfjs" / "cmaps" / "UniGB-UTF16-H.bcmap").write_bytes(b"\x01\x02\x03")
    (fake_dist / "pdfjs" / "standard_fonts" / "FoxitSerif.pfb").write_bytes(b"%!PS-AdobeFont")
    (fake_dist / "pdfjs" / "standard_fonts" / "LiberationSans-Regular.ttf").write_bytes(b"\x00\x01\x00\x00")

    monkeypatch.setattr("backend.main._resolve_frontend_dist_dir", lambda: fake_dist)

    r_mjs = client.get("/assets/worker.mjs")
    assert r_mjs.status_code == 200
    assert "javascript" in r_mjs.headers["content-type"]
    assert "immutable" in r_mjs.headers.get("cache-control", "")

    r_wasm = client.get("/assets/decoder.wasm")
    assert r_wasm.status_code == 200
    assert r_wasm.headers["content-type"].startswith("application/wasm")

    r_bcmap = client.get("/pdfjs/cmaps/UniGB-UTF16-H.bcmap")
    assert r_bcmap.status_code == 200
    assert r_bcmap.headers["content-type"].startswith("application/octet-stream")

    r_pfb = client.get("/pdfjs/standard_fonts/FoxitSerif.pfb")
    assert r_pfb.status_code == 200
    assert r_pfb.headers["content-type"].startswith("application/octet-stream")

    r_ttf = client.get("/pdfjs/standard_fonts/LiberationSans-Regular.ttf")
    assert r_ttf.status_code == 200
    assert r_ttf.headers["content-type"].startswith("font/ttf")

    # Missing static assets must return 404 (never 200 text/html SPA fallback)
    assert client.get("/assets/nonexistent.js").status_code == 404
    assert client.get("/pdfjs/cmaps/Missing.bcmap").status_code == 404
    assert client.get("/missing_decoder.wasm").status_code == 404

    # Extensionless SPA client route still falls back to index.html with no-store Cache-Control
    r_spa = client.get("/papers/demo-gsca-v1")
    assert r_spa.status_code == 200
    assert "text/html" in r_spa.headers["content-type"]
    assert "no-store" in r_spa.headers.get("cache-control", "")
    assert "SPA" in r_spa.text


def _make_multipage_pdf_bytes(title: str, page_count: int = 12) -> bytes:
    doc = fitz.open()
    try:
        for idx in range(1, page_count + 1):
            p = doc.new_page(width=612, height=792)
            if idx == 1:
                p.insert_text(fitz.Point(60, 70), title, fontsize=14, fontname="hebo")
                p.insert_text(fitz.Point(60, 110), "1 Introduction", fontsize=12, fontname="hebo")
                p.insert_textbox(
                    fitz.Rect(60, 125, 550, 260),
                    f"Page {idx} introduces HeliosRouter with unique front marker FRONT_MARKER_P1.",
                    fontsize=10,
                    fontname="helv",
                )
            elif idx == page_count:
                p.insert_text(fitz.Point(60, 70), "Appendix A Proofs and Hyperparameters", fontsize=12, fontname="hebo")
                p.insert_textbox(
                    fitz.Rect(60, 95, 550, 280),
                    "Appendix final page contains secret ablation detail APPENDIX_ALPHA_9981 with learning rate 3.14e-4 "
                    "and temperature tau=0.07 across 128k context windows.",
                    fontsize=10,
                    fontname="helv",
                )
            else:
                p.insert_text(fitz.Point(60, 70), f"Section {idx} Experiments and Analysis", fontsize=12, fontname="hebo")
                p.insert_textbox(
                    fitz.Rect(60, 95, 550, 320),
                    f"Page {idx} reports intermediate metric MID_MARKER_P{idx} = {idx * 1.5:.1f}% on benchmark Suite-{idx}. "
                    f"Each layer evaluates sparse routing gate weights across token chunks.",
                    fontsize=10,
                    fontname="helv",
                )
        return doc.tobytes()
    finally:
        doc.close()


def test_full_paper_chat_visibility_all_pages_citations_and_stratified_fallback(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Issue #10 + #8: AI follow-up chat sees 100% of pages verbatim (including late appendix), supports structured citations, and uses full-page stratified fallback for extreme length."""
    pdf_bytes = _make_multipage_pdf_bytes("HeliosRouter Full Paper Visibility Study", page_count=12)
    up = client.post(
        "/api/papers/upload",
        files={"file": ("helios_12p.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]
    detail = client.get(f"/api/papers/{paper_id}").json()
    blocks = detail["blocks"]
    assert max(b["page"] for b in blocks.values()) == 12
    p12_bid = next(bid for bid, b in blocks.items() if b["page"] == 12 and "APPENDIX_ALPHA_9981" in b["text"])

    captured_prompts: list[dict[str, Any]] = []

    class FakeFullChatLLM:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            images_b64: list[tuple[str, str]] | None = None,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            captured_prompts.append(
                {"sys": system_prompt, "usr": user_prompt, "images": images_b64, "config": config}
            )
            return (
                {
                    "answer": f"附录第 12 页明确给出 APPENDIX_ALPHA_9981 的学习率为 3.14e-4、温度 tau=0.07 [{p12_bid}]。",
                    "cited_block_ids": [p12_bid],
                    "citations": [
                        {
                            "block_id": p12_bid,
                            "quote": "Appendix final page contains secret ablation detail APPENDIX_ALPHA_9981 with learning rate 3.14e-4 and temperature tau=0.07 across 128k context windows.",
                        }
                    ],
                    "suggested_followups": [
                        "附录中 tau=0.07 对 HeliosRouter 的稀疏路由稳定性有何影响？",
                        "第 6 页与第 11 页的 Suite 指标变化趋势是否一致？",
                    ],
                },
                TokenUsage(prompt_tokens=3200, completion_tokens=180, total_tokens=3380),
            )

    monkeypatch.setattr(extractor, "default_llm_client", FakeFullChatLLM())
    headers = {"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test-chat", "X-LLM-Model": "deepseek-chat"}

    # Ask a generic Chinese question with NO English keyword overlap with page 12 appendix!
    # Old top-18 keyword retrieval would drop page 12; full-paper context must include ALL 12 pages verbatim.
    resp = client.post(
        f"/api/papers/{paper_id}/chat",
        headers=headers,
        json={"question": "请通读全文后告诉我最后附录里记录的具体超参数设置是什么？", "history": []},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert len(captured_prompts) == 1
    sent_user = captured_prompts[0]["usr"]
    assert "FRONT_MARKER_P1" in sent_user
    for p_idx in range(2, 12):
        assert f"MID_MARKER_P{p_idx}" in sent_user
    assert "APPENDIX_ALPHA_9981" in sent_user
    assert "=== Page 12 / 12 ===" in sent_user

    # Coverage metadata reports 100% full visibility
    cov = body["context_coverage"]
    assert cov is not None
    assert cov["mode"] == "full"
    assert cov["covered_pages"] == 12
    assert cov["total_pages"] == 12
    assert cov["covered_blocks"] == cov["total_blocks"]

    # Coverage metadata is ALSO persisted in saved chat sessions (GET /api/papers/{id}/chats)
    saved_sessions = client.get(f"/api/papers/{paper_id}/chats").json()
    assert len(saved_sessions) == 1
    saved_assistant_msgs = [m for m in saved_sessions[0]["messages"] if m["role"] == "assistant"]
    assert len(saved_assistant_msgs) == 1
    saved_cov = saved_assistant_msgs[0]["context_coverage"]
    assert saved_cov is not None
    assert saved_cov["mode"] == "full"
    assert saved_cov["covered_pages"] == 12
    assert saved_cov["total_pages"] == 12

    # Structured multi-line citation quote (>180 chars cap raised to 320) preserved on anchor
    assert len(body["anchors"]) == 1
    assert body["anchors"][0]["block_id"] == p12_bid
    assert "APPENDIX_ALPHA_9981" in body["anchors"][0]["quote"]

    # Test extreme-length stratified full-page fallback (ensuring last page is NEVER blindly truncated)
    huge_blocks: dict[str, dict[str, Any]] = {}
    for p in range(1, 21):
        huge_blocks[f"p{p}_b0"] = {
            "block_id": f"p{p}_b0",
            "page": p,
            "bbox": [0.1, 0.1, 0.9, 0.2],
            "type": "heading",
            "text": f"Chapter {p} Heading Marker CH_{p}",
        }
        huge_blocks[f"p{p}_b1"] = {
            "block_id": f"p{p}_b1",
            "page": p,
            "bbox": [0.1, 0.2, 0.9, 0.8],
            "type": "text",
            "text": f"PAGE_START_{p} " + ("long academic body text " * 120) + f" PAGE_END_{p}",
        }
    strat_ctx, strat_cov = extractor.build_full_paper_chat_context(
        huge_blocks,
        question="CH_20",
        page_count=20,
        max_chars=12_000,
    )
    assert strat_cov["mode"] == "stratified_full_pages"
    assert strat_cov["covered_pages"] == 20
    assert "CH_1" in strat_ctx
    assert "CH_10" in strat_ctx
    assert "CH_20" in strat_ctx


def test_per_paper_suggested_questions_stage2_and_on_demand_endpoint(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Issue #7: Per-paper generated starter questions saved in Stage 2 and generated on-demand for legacy papers."""
    pdf_bytes = _make_sample_pdf_bytes("Adaptive Sparse Spectral Routing for Molecular Dynamics")
    up = client.post(
        "/api/papers/upload",
        files={"file": ("spectral_md.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]
    detail = client.get(f"/api/papers/{paper_id}").json()
    real_bid = next(iter(detail["blocks"].keys()))

    # Seed a legacy paper analysis WITHOUT suggested_questions (simulating old DB row)
    legacy_analysis = {
        "paper_meta": {
            "id": paper_id,
            "title": "Adaptive Sparse Spectral Routing for Molecular Dynamics",
            "authors": ["Alice"],
            "paper_type": "architecture",
            "domain": "ai_cs",
            "domain_preset": "auto",
            "one_line_summary": "提出 DPA 偏好对齐与谱路由框架。",
            "core_problem": "显存瓶颈。",
            "core_method": "对比偏好损失 L_DPA。",
        },
        "architecture_graph": {
            "diagram_title": "DPA 流程图",
            "diagram_mode": "training_pipeline",
            "nodes": [
                {
                    "id": "n1",
                    "label": "对比偏好损失",
                    "diff_tag": "proposed",
                    "group": "优化",
                    "param_state": "trainable",
                    "in_shape": "N/A",
                    "out_shape": "N/A",
                    "summary": "直接优化偏好对",
                    "anchor_ids": [real_bid],
                }
            ],
            "edges": [],
        },
        "innovations": [],
        "glossary_and_symbols": [],
    }
    db.save_analysis(paper_id, legacy_analysis, status="analyzed")

    # Backward-compatible load defaults suggested_questions to []
    loaded_legacy = client.get(f"/api/papers/{paper_id}").json()
    assert loaded_legacy["analysis"]["suggested_questions"] == []

    call_idx = {"n": 0}
    seen_prompts: list[str] = []

    class FakeSuggestedQLLM:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            call_idx["n"] += 1
            seen_prompts.append(user_prompt)
            if call_idx["n"] == 1:
                return (
                    {
                        "suggested_questions": [
                            "Q1: L_DPA 损失函数中的温度系数 beta 如何平衡策略更新与参考策略 pi_ref 的偏离？",
                            "2. 在 HH-RLHF 数据集上，DPA 相比 PPO 实现 2.5 倍显存降低的具体来源是什么？",
                            "DPA 省去显式奖励模型后，在分布外偏好对上是否存在过拟合风险？",
                        ]
                    },
                    TokenUsage(prompt_tokens=450, completion_tokens=120, total_tokens=570),
                )
            return (
                {
                    "suggested_questions": [
                        "如果参考策略 pi_ref 本身质量较弱，L_DPA 的优化上界会如何受限？",
                        "DPA 在多轮对话偏好对齐场景下是否需要额外正则项？",
                        "原文在 HH-RLHF 上 +3.1% 胜率提升是否附带显著性检验？",
                    ]
                },
                TokenUsage(prompt_tokens=480, completion_tokens=130, total_tokens=610),
            )

    monkeypatch.setattr(extractor, "default_llm_client", FakeSuggestedQLLM())
    headers = {"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test-sq", "X-LLM-Model": "deepseek-chat"}

    # 1. On-demand generation for legacy paper
    r1 = client.post(f"/api/papers/{paper_id}/suggested-questions", headers=headers, json={"force": False})
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["cached"] is False
    assert len(d1["suggested_questions"]) == 3
    # Prefix "Q1: " and "2. " stripped cleanly
    assert not d1["suggested_questions"][0].startswith("Q1")
    assert "L_DPA" in d1["suggested_questions"][0]
    assert "HH-RLHF" in d1["suggested_questions"][1]

    # 2. Second call without force hits cache WITHOUT requiring API key or extra LLM call
    r2 = client.post(f"/api/papers/{paper_id}/suggested-questions", json={"force": False})
    assert r2.status_code == 200
    assert r2.json()["cached"] is True
    assert r2.json()["suggested_questions"] == d1["suggested_questions"]
    assert call_idx["n"] == 1

    # 3. Persisted in GET /api/papers/{id}
    reloaded = client.get(f"/api/papers/{paper_id}").json()
    assert reloaded["analysis"]["suggested_questions"] == d1["suggested_questions"]

    # 4. Force regenerate ("换一批") avoids previous questions and updates DB
    r3 = client.post(f"/api/papers/{paper_id}/suggested-questions", headers=headers, json={"force": True})
    assert r3.status_code == 200
    assert r3.json()["cached"] is False
    assert call_idx["n"] == 2
    assert "避开以下已有问题" in seen_prompts[-1]
    assert "pi_ref" in r3.json()["suggested_questions"][0]

    # 5. Stage 2 safety-net: even if an LLM omits `suggested_questions` in Stage 2 JSON,
    # analyze_paper_stream synthesizes paper-specific questions and persists them before `done`
    class FakeStage2OmitQuestionsLLM:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            if "glossary_and_symbols" in user_prompt:
                return (
                    {
                        "paper_meta": {
                            "title": "Adaptive Sparse Spectral Routing for Molecular Dynamics",
                            "authors": ["Alice"],
                            "domain": "ai_cs",
                            "paper_type": "training_method",
                            "one_line_summary": "提出 DPA 对比偏好损失。",
                            "core_problem": "PPO 显存开销大。",
                            "core_method": "利用偏好对直接优化策略。",
                        },
                        "key_visual_refs": [],
                        "glossary_and_symbols": [
                            {
                                "id": "term_1",
                                "term": "Direct Preference Alignment (DPA)",
                                "kind": "paper_term",
                                "plain_meaning": "直接偏好对齐",
                                "context_meaning": "核心对齐方法",
                                "first_anchor": real_bid,
                            }
                        ],
                    },
                    TokenUsage(prompt_tokens=100, completion_tokens=50, total_tokens=150),
                )
            # Deliberately omit suggested_questions!
            return (
                {
                    "architecture_graph": {
                        "diagram_title": "DPA 训练流程",
                        "diagram_mode": "training_pipeline",
                        "nodes": [
                            {
                                "id": "n1",
                                "label": "偏好对输入",
                                "diff_tag": "io",
                                "group": "数据",
                                "param_state": "none",
                                "in_shape": "N/A",
                                "out_shape": "N/A",
                                "summary": "输入偏好对",
                                "anchor_ids": [real_bid],
                            },
                            {
                                "id": "n2",
                                "label": "DPA 对比损失",
                                "diff_tag": "proposed",
                                "group": "优化",
                                "param_state": "trainable",
                                "in_shape": "N/A",
                                "out_shape": "N/A",
                                "summary": "直接优化策略",
                                "anchor_ids": [real_bid],
                            },
                        ],
                        "edges": [{"id": "e1", "source": "n1", "target": "n2", "kind": "flow"}],
                    },
                    "innovations": [
                        {
                            "id": "inn_1",
                            "title": "无奖励模型对比偏好对齐",
                            "claim": "降低 2.5 倍显存开销。",
                            "diff_from_baseline": "去除独立奖励模型。",
                            "related_node_ids": ["n2"],
                            "ablation_evidence": "HH-RLHF 胜率 +3.1%。",
                            "status": "verified",
                            "verification_reason": "Section 3 对比 PPO 给出定量收益。",
                            "claim_anchors": [real_bid],
                            "ablation_anchors": [real_bid],
                        }
                    ],
                },
                TokenUsage(prompt_tokens=120, completion_tokens=80, total_tokens=200),
            )

    monkeypatch.setattr(extractor, "default_llm_client", FakeStage2OmitQuestionsLLM())
    sse_omit = client.post(f"/api/papers/{paper_id}/analyze", headers=headers, json={"force": True})
    assert sse_omit.status_code == 200
    ev_omit = _parse_sse_events(sse_omit.text)
    assert ev_omit[-1][0] == "done"
    fallback_qs = ev_omit[-1][1]["analysis"]["suggested_questions"]
    assert len(fallback_qs) >= 3
    assert any("DPA" in q or "无奖励模型" in q for q in fallback_qs)
    reloaded_after_omit = client.get(f"/api/papers/{paper_id}").json()
    assert reloaded_after_omit["analysis"]["suggested_questions"] == fallback_qs


def test_concurrent_multi_paper_parsing_batch_upload_and_isolated_cancel(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Issue #9: Batch upload, WAL concurrency, concurrent multi-paper SSE analysis, and per-paper isolated cancellation."""
    pdf_a = _make_sample_pdf_bytes("Concurrent Paper Alpha")
    pdf_b = _make_sample_pdf_bytes("Concurrent Paper Beta")

    # 1. Batch upload (2 valid PDFs + 1 invalid file -> partial success with per-file errors)
    batch_resp = client.post(
        "/api/papers/upload-batch",
        files=[
            ("files", ("alpha.pdf", pdf_a, "application/pdf")),
            ("files", ("beta.pdf", pdf_b, "application/pdf")),
            ("files", ("broken.txt", b"not-a-pdf", "text/plain")),
        ],
    )
    assert batch_resp.status_code == 200
    batch_body = batch_resp.json()
    assert len(batch_body["papers"]) == 2
    assert len(batch_body["errors"]) == 1
    assert batch_body["errors"][0]["filename"] == "broken.txt"

    id_a = batch_body["papers"][0]["id"]
    id_b = batch_body["papers"][1]["id"]
    assert id_a != id_b

    # Verify SQLite WAL mode is enabled
    with db._connect() as conn:
        mode = str(conn.execute("PRAGMA journal_mode").fetchone()[0]).lower()
    assert mode == "wal"

    # 2. Run Paper A and Paper B analyses concurrently via asyncio.gather on ASGI transport
    in_flight = 0
    max_in_flight = 0
    both_started = asyncio.Event()
    proceed_event = asyncio.Event()

    class FakeConcurrentLLM:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            cancel_check: Any = None,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            nonlocal in_flight, max_in_flight
            in_flight += 1
            max_in_flight = max(max_in_flight, in_flight)
            if max_in_flight >= 2:
                both_started.set()
            try:
                if "glossary_and_symbols" in user_prompt:
                    await asyncio.wait_for(proceed_event.wait(), timeout=2.0)
                else:
                    await asyncio.sleep(0.02)
                is_alpha = "Concurrent Paper Alpha" in user_prompt
                title = "Concurrent Paper Alpha" if is_alpha else "Concurrent Paper Beta"
                if "glossary_and_symbols" in user_prompt:
                    return (
                        {
                            "paper_meta": {
                                "title": title,
                                "authors": ["Author"],
                                "domain": "ai_cs",
                                "paper_type": "training_method",
                                "one_line_summary": f"{title} summary",
                                "core_problem": "Problem",
                                "core_method": "Method",
                            },
                            "key_visual_refs": [],
                            "glossary_and_symbols": [],
                        },
                        TokenUsage(prompt_tokens=100, completion_tokens=50, total_tokens=150),
                    )
                return (
                    {
                        "architecture_graph": {
                            "diagram_title": f"{title} Graph",
                            "diagram_mode": "training_pipeline",
                            "nodes": [
                                {
                                    "id": "n1",
                                    "label": "输入",
                                    "diff_tag": "io",
                                    "group": "输入",
                                    "param_state": "none",
                                    "in_shape": "N/A",
                                    "out_shape": "N/A",
                                    "summary": "Input",
                                    "anchor_ids": [],
                                },
                                {
                                    "id": "n2",
                                    "label": "核心模块",
                                    "diff_tag": "proposed",
                                    "group": "核心",
                                    "param_state": "trainable",
                                    "in_shape": "N/A",
                                    "out_shape": "N/A",
                                    "summary": "Core",
                                    "anchor_ids": [],
                                },
                            ],
                            "edges": [{"id": "e1", "source": "n1", "target": "n2", "kind": "flow"}],
                        },
                        "innovations": [],
                        "suggested_questions": [
                            f"{title} 的核心方法相比基线有何提升？",
                            f"{title} 的实验设置有哪些局限性？",
                        ],
                    },
                    TokenUsage(prompt_tokens=120, completion_tokens=60, total_tokens=180),
                )
            finally:
                in_flight -= 1

    monkeypatch.setattr(extractor, "default_llm_client", FakeConcurrentLLM())
    headers = {"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test-conc", "X-LLM-Model": "deepseek-chat"}

    async def _run_both() -> tuple[httpx.Response, httpx.Response, list[dict[str, Any]], list[dict[str, Any]]]:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as ac:
            t1 = asyncio.create_task(
                ac.post(f"/api/papers/{id_a}/analyze", headers=headers, json={"force": True})
            )
            t2 = asyncio.create_task(
                ac.post(f"/api/papers/{id_b}/analyze", headers=headers, json={"force": True})
            )
            await asyncio.wait_for(both_started.wait(), timeout=2.0)
            tasks_resp = await ac.get("/api/papers/tasks")
            papers_live_resp = await ac.get("/api/papers")
            proceed_event.set()
            r1, r2 = await asyncio.gather(t1, t2)
            return r1, r2, tasks_resp.json(), papers_live_resp.json()

    resp_a, resp_b, active_snapshot, live_papers = asyncio.run(_run_both())
    assert resp_a.status_code == 200
    assert resp_b.status_code == 200
    assert max_in_flight >= 2, "Expected Paper A and Paper B LLM calls to overlap concurrently"
    assert {t["paper_id"] for t in active_snapshot} == {id_a, id_b}
    live_by_id = {p["id"]: p for p in live_papers}
    assert live_by_id[id_a]["status"] == "analyzing"
    assert live_by_id[id_b]["status"] == "analyzing"
    assert live_by_id[id_a]["active_progress"] is not None

    ev_a = _parse_sse_events(resp_a.text)
    ev_b = _parse_sse_events(resp_b.text)
    assert ev_a[-1][0] == "done"
    assert ev_b[-1][0] == "done"
    assert ev_a[-1][1]["analysis"]["paper_meta"]["title"] == "Concurrent Paper Alpha"
    assert ev_b[-1][1]["analysis"]["paper_meta"]["title"] == "Concurrent Paper Beta"
    assert len(ev_a[-1][1]["analysis"]["suggested_questions"]) == 2

    # After completion, task registry is clean
    assert client.get("/api/papers/tasks").json() == []

    # 3. Cancel Paper A independently while Paper B runs and finishes cleanly!
    cancel_started = asyncio.Event()
    b_release = asyncio.Event()

    class FakeSelectiveCancelLLM:
        async def complete_json_with_usage(
            self,
            *,
            config: Any,
            system_prompt: str,
            user_prompt: str,
            cancel_check: Any = None,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            is_alpha = "Concurrent Paper Alpha" in user_prompt
            if is_alpha:
                cancel_started.set()
                for _ in range(40):
                    if cancel_check is not None:
                        cancelled = cancel_check()
                        if asyncio.iscoroutine(cancelled):
                            cancelled = await cancelled
                        if cancelled:
                            raise AnalysisCancelledError("cancelled")
                    await asyncio.sleep(0.02)
            else:
                await asyncio.wait_for(b_release.wait(), timeout=2.0)
            title = "Concurrent Paper Alpha" if is_alpha else "Concurrent Paper Beta"
            if "glossary_and_symbols" in user_prompt:
                return (
                    {
                        "paper_meta": {
                            "title": title,
                            "authors": ["Author"],
                            "domain": "ai_cs",
                            "paper_type": "training_method",
                            "one_line_summary": f"{title} summary",
                            "core_problem": "Problem",
                            "core_method": "Method",
                        },
                        "key_visual_refs": [],
                        "glossary_and_symbols": [],
                    },
                    TokenUsage(prompt_tokens=80, completion_tokens=40, total_tokens=120),
                )
            return (
                {
                    "architecture_graph": {
                        "diagram_title": f"{title} Graph",
                        "diagram_mode": "training_pipeline",
                        "nodes": [
                            {
                                "id": "n1",
                                "label": "输入",
                                "diff_tag": "io",
                                "group": "输入",
                                "param_state": "none",
                                "in_shape": "N/A",
                                "out_shape": "N/A",
                                "summary": "Input",
                                "anchor_ids": [],
                            },
                            {
                                "id": "n2",
                                "label": "输出",
                                "diff_tag": "proposed",
                                "group": "输出",
                                "param_state": "none",
                                "in_shape": "N/A",
                                "out_shape": "N/A",
                                "summary": "Out",
                                "anchor_ids": [],
                            },
                        ],
                        "edges": [{"id": "e1", "source": "n1", "target": "n2", "kind": "flow"}],
                    },
                    "innovations": [],
                    "suggested_questions": ["问题一？", "问题二？"],
                },
                TokenUsage(prompt_tokens=90, completion_tokens=45, total_tokens=135),
            )

    monkeypatch.setattr(extractor, "default_llm_client", FakeSelectiveCancelLLM())

    async def _run_cancel_isolated() -> tuple[httpx.Response, httpx.Response, dict[str, Any]]:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as ac:
            t_a = asyncio.create_task(
                ac.post(f"/api/papers/{id_a}/analyze", headers=headers, json={"force": True})
            )
            t_b = asyncio.create_task(
                ac.post(f"/api/papers/{id_b}/analyze", headers=headers, json={"force": True})
            )
            await asyncio.wait_for(cancel_started.wait(), timeout=2.0)
            c_resp = await ac.post(f"/api/papers/{id_a}/analyze/cancel")
            b_release.set()
            r_a, r_b = await asyncio.gather(t_a, t_b)
            return r_a, r_b, c_resp.json()

    r_cancel_a, r_keep_b, cancel_payload = asyncio.run(_run_cancel_isolated())
    assert cancel_payload == {"paper_id": id_a, "cancelled": True}
    assert r_cancel_a.status_code == 200
    assert _parse_sse_events(r_cancel_a.text)[-1][0] != "done"
    assert r_keep_b.status_code == 200
    assert _parse_sse_events(r_keep_b.text)[-1][0] == "done"

    # Cancel endpoint returns cancelled=False when no active task exists
    cancel_idle = client.post(f"/api/papers/{id_a}/analyze/cancel")
    assert cancel_idle.status_code == 200
    assert cancel_idle.json() == {"paper_id": id_a, "cancelled": False}


def test_deepseek_multimodal_vision_and_custom_reasoning_effort(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Issues #3 & #12: DeepSeek v4.1 Flash allows vision enhancement and cost estimation; custom reasoning_effort ('xhigh', 'default') is honored."""
    # DeepSeek v4.1 Flash allows vision=True while deepseek-chat stays text-only
    cfg_v4 = resolve_llm_config(
        {
            "X-LLM-Provider": "deepseek",
            "X-LLM-Api-Key": "sk-ds-v4",
            "X-LLM-Model": "deepseek-v4.1-flash",
            "X-LLM-Use-Vision": "true",
            "X-LLM-Reasoning-Effort": "xhigh",
        }
    )
    assert cfg_v4.use_vision is True
    assert cfg_v4.reasoning_effort == "xhigh"

    cfg_default_effort = resolve_llm_config(
        {
            "X-LLM-Provider": "openai_compatible",
            "X-LLM-Api-Key": "sk-custom",
            "X-LLM-Base-Url": "https://api.example.com/v1",
            "X-LLM-Model": "my-custom-vlm",
            "X-LLM-Use-Vision": "true",
            "X-LLM-Reasoning-Effort": "default",
        }
    )
    assert cfg_default_effort.use_vision is True
    assert cfg_default_effort.reasoning_effort is None

    # Estimate endpoint honors DeepSeek v4.1 Flash vision_image_count > 0 vs deepseek-chat == 0
    demo_id = client.post("/api/papers/demo").json()["id"]
    est_v4 = client.post(
        f"/api/papers/{demo_id}/estimate",
        json={"provider": "deepseek", "model": "deepseek-v4.1-flash", "use_vision": True},
    )
    assert est_v4.status_code == 200
    assert est_v4.json()["vision_image_count"] > 0

    est_chat = client.post(
        f"/api/papers/{demo_id}/estimate",
        json={"provider": "deepseek", "model": "deepseek-chat", "use_vision": True},
    )
    assert est_chat.status_code == 200
    assert est_chat.json()["vision_image_count"] == 0


def test_paperprism_legacy_data_migration_non_destructive(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import os
    import sys
    import backend.runtime_paths as rp

    if sys.platform == "win32" or os.name == "nt":
        fake_data_root = tmp_path / "LocalAppData"
        monkeypatch.setenv("LOCALAPPDATA", str(fake_data_root))
    else:
        fake_home = tmp_path / "Home"
        monkeypatch.setenv("HOME", str(fake_home))
        fake_data_root = fake_home / ".local" / "share"

    legacy_dir = fake_data_root / "PaperLens"
    new_dir = fake_data_root / "PaperPrism"
    (legacy_dir / "pdfs").mkdir(parents=True, exist_ok=True)
    (legacy_dir / "figures" / "p1").mkdir(parents=True, exist_ok=True)
    (legacy_dir / "webview_storage").mkdir(parents=True, exist_ok=True)

    (legacy_dir / "papers.db").write_bytes(b"sqlite-legacy-db")
    (legacy_dir / "secrets.dpapi").write_bytes(b"dpapi-blob")
    (legacy_dir / "pdfs" / "p1.pdf").write_bytes(b"%PDF-1.4")
    (legacy_dir / "figures" / "p1" / "f1.png").write_bytes(b"png-bytes")
    (legacy_dir / "webview_storage" / "cache.bin").write_bytes(b"cache-should-skip")

    # 1. Explicit PAPERPRISM_DATA_DIR override MUST skip migration (e.g. smoke test isolation)
    monkeypatch.setenv("PAPERPRISM_DATA_DIR", str(tmp_path / "isolated_override"))
    monkeypatch.delenv("PAPERLENS_DATA_DIR", raising=False)
    monkeypatch.delenv("PAPER_APP_DATA_DIR", raising=False)
    monkeypatch.delenv("PAPERPRISM_PORTABLE", raising=False)
    monkeypatch.delenv("PAPERLENS_PORTABLE", raising=False)
    monkeypatch.setattr(rp, "_BRAND_MIGRATION_CHECKED", False)
    assert rp.migrate_legacy_paperlens_data_if_needed() is False
    assert not new_dir.exists()

    # 2. Normal launch without env override migrates non-destructively into PaperPrism
    monkeypatch.delenv("PAPERPRISM_DATA_DIR", raising=False)
    monkeypatch.setattr(rp, "_BRAND_MIGRATION_CHECKED", False)
    assert rp.get_user_data_dir() == new_dir.resolve()
    assert rp.migrate_legacy_paperlens_data_if_needed() is True

    assert (new_dir / "papers.db").read_bytes() == b"sqlite-legacy-db"
    assert (new_dir / "secrets.dpapi").read_bytes() == b"dpapi-blob"
    assert (new_dir / "pdfs" / "p1.pdf").read_bytes() == b"%PDF-1.4"
    assert (new_dir / "figures" / "p1" / "f1.png").read_bytes() == b"png-bytes"
    # Browser cache must NOT be copied
    assert not (new_dir / "webview_storage").exists()
    # Original PaperLens folder must remain intact (never deleted)
    assert (legacy_dir / "papers.db").is_file()









