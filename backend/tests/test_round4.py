from __future__ import annotations

import base64
from pathlib import Path
from typing import Any

import pymupdf as fitz
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.pipeline import extractor
from backend.pipeline.prompts import build_paper_chat_system_prompt
from backend.services.llm_client import TokenUsage
from backend.storage import db

# Minimal valid 1x1 PNG bytes
_TINY_PNG_B64 = base64.b64encode(
    bytes.fromhex(
        "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
        "0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082"
    )
).decode("ascii")
_TINY_PNG_DATA_URL = f"data:image/png;base64,{_TINY_PNG_B64}"
_TINY_JPEG_B64 = base64.b64encode(b"\\xff\\xd8\\xff\\xe0fakejpeg").decode("ascii")
_TINY_JPEG_DATA_URL = f"data:image/jpeg;base64,{_TINY_JPEG_B64}"


def _make_pdf_bytes(title: str) -> bytes:
    doc = fitz.open()
    try:
        for idx in (1, 2):
            page = doc.new_page(width=612, height=792)
            page.insert_text(fitz.Point(60, 70), f"{title} - Page {idx}", fontsize=14, fontname="hebo")
            page.insert_textbox(
                fitz.Rect(60, 110, 550, 320),
                f"Body paragraph for {title} on page {idx}. "
                "We present an empirical study evaluating causal structure discovery and multimodal reasoning "
                "across synthetic and real-world benchmarks with detailed ablation comparisons and error analysis.",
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


def _upload(client: TestClient, title: str) -> str:
    resp = client.post(
        "/api/papers/upload",
        files={"file": (f"{title.lower().replace(' ', '_')}.pdf", _make_pdf_bytes(title), "application/pdf")},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["id"]


def test_folder_crud_and_ordering(client: TestClient) -> None:
    assert client.get("/api/folders").json() == []

    r1 = client.post("/api/folders", json={"name": "Causal Discovery", "color": "indigo"})
    assert r1.status_code == 200, r1.text
    f1 = r1.json()
    assert f1["name"] == "Causal Discovery"
    assert f1["color"] == "indigo"
    assert f1["sort_order"] == 0
    assert f1["paper_count"] == 0

    r2 = client.post("/api/folders", json={"name": "LLM Agents", "color": "emerald"})
    assert r2.status_code == 200, r2.text
    f2 = r2.json()
    assert f2["sort_order"] == 1

    # Blank name rejected
    assert client.post("/api/folders", json={"name": "   "}).status_code == 400

    # List ordered by sort_order ASC, created_at ASC
    folders = client.get("/api/folders").json()
    assert [f["id"] for f in folders] == [f1["id"], f2["id"]]

    # PATCH reorder + rename + recolor
    r_upd = client.patch(
        f"/api/folders/{f2['id']}",
        json={"name": "Autonomous Agents", "color": "amber", "sort_order": -1},
    )
    assert r_upd.status_code == 200, r_upd.text
    updated = r_upd.json()
    assert updated["name"] == "Autonomous Agents"
    assert updated["color"] == "amber"
    assert updated["sort_order"] == -1

    folders_reordered = client.get("/api/folders").json()
    assert [f["id"] for f in folders_reordered] == [f2["id"], f1["id"]]

    # 404 cases
    assert client.patch("/api/folders/missing-id", json={"name": "X"}).status_code == 404
    assert client.delete("/api/folders/missing-id").status_code == 404

    # DELETE
    r_del = client.delete(f"/api/folders/{f1['id']}")
    assert r_del.status_code == 200
    assert r_del.json() == {"deleted": True, "id": f1["id"]}
    assert client.delete(f"/api/folders/{f1['id']}").status_code == 404


def test_paper_folder_assignment_batch_and_safe_delete(client: TestClient) -> None:
    p_a = _upload(client, "Paper A Folder Test")
    p_b = _upload(client, "Paper B Folder Test")
    p_c = _upload(client, "Paper C Folder Test")

    # PaperListItem includes folder_id=None by default
    papers_init = {p["id"]: p for p in client.get("/api/papers").json()}
    assert papers_init[p_a]["folder_id"] is None
    assert papers_init[p_b]["folder_id"] is None

    f1 = client.post("/api/folders", json={"name": "Core Reading", "color": "blue"}).json()
    f2 = client.post("/api/folders", json={"name": "Archive", "color": "slate"}).json()

    # PATCH /meta assigning folder_id
    r_assign = client.patch(f"/api/papers/{p_a}/meta", json={"folder_id": f1["id"]})
    assert r_assign.status_code == 200, r_assign.text
    assert r_assign.json()["folder_id"] == f1["id"]

    # Omitting folder_id in subsequent PATCH /meta MUST preserve existing folder_id
    r_fav = client.patch(f"/api/papers/{p_a}/meta", json={"is_favorite": True, "tags": ["causal"]})
    assert r_fav.status_code == 200
    assert r_fav.json()["folder_id"] == f1["id"]
    assert r_fav.json()["is_favorite"] is True

    # Invalid folder_id returns 404
    assert client.patch(f"/api/papers/{p_a}/meta", json={"folder_id": "nonexistent"}).status_code == 404

    # Batch assign B and C to f1
    r_batch = client.post(
        "/api/papers/batch-folder",
        json={"paper_ids": [p_b, p_c], "folder_id": f1["id"]},
    )
    assert r_batch.status_code == 200, r_batch.text
    assert r_batch.json() == {"updated": 2, "folder_id": f1["id"]}

    # Batch assign to nonexistent folder returns 404
    assert (
        client.post(
            "/api/papers/batch-folder",
            json={"paper_ids": [p_b], "folder_id": "missing-folder"},
        ).status_code
        == 404
    )

    folders_map = {f["id"]: f for f in client.get("/api/folders").json()}
    assert folders_map[f1["id"]]["paper_count"] == 3
    assert folders_map[f2["id"]]["paper_count"] == 0

    # Explicit folder_id=None unfiles paper C
    r_unfile = client.patch(f"/api/papers/{p_c}/meta", json={"folder_id": None})
    assert r_unfile.status_code == 200
    assert r_unfile.json()["folder_id"] is None

    # Deleting folder f1 MUST unfile A & B (folder_id -> None) and NEVER delete the papers
    r_del_f1 = client.delete(f"/api/folders/{f1['id']}")
    assert r_del_f1.status_code == 200
    papers_after = {p["id"]: p for p in client.get("/api/papers").json()}
    assert p_a in papers_after
    assert p_b in papers_after
    assert p_c in papers_after
    assert papers_after[p_a]["folder_id"] is None
    assert papers_after[p_b]["folder_id"] is None


def test_multimodal_chat_with_images_and_persistence(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    paper_id = _upload(client, "Multimodal Chat Paper")

    # Empty question + no images -> 400
    r_empty = client.post(
        f"/api/papers/{paper_id}/chat",
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test"},
        json={"question": "   ", "images": []},
    )
    assert r_empty.status_code == 400

    # > 4 images rejected with 422
    r_too_many = client.post(
        f"/api/papers/{paper_id}/chat",
        headers={"X-LLM-Provider": "gemini", "X-LLM-Api-Key": "sk-test"},
        json={
            "question": "解释这些图",
            "images": [{"data_url": _TINY_PNG_DATA_URL} for _ in range(5)],
        },
    )
    assert r_too_many.status_code == 422

    # Invalid image format rejected with 422
    r_bad_img = client.post(
        f"/api/papers/{paper_id}/chat",
        headers={"X-LLM-Provider": "gemini", "X-LLM-Api-Key": "sk-test"},
        json={
            "question": "解释",
            "images": [{"data_url": "https://example.com/not-data-url.png"}],
        },
    )
    assert r_bad_img.status_code == 422

    captured: dict[str, Any] = {}

    async def fake_complete_json_with_usage(
        *,
        config: Any,
        system_prompt: str,
        user_prompt: str,
        images_b64: Any = None,
        progress_cb: Any = None,
        cancel_check: Any = None,
    ) -> tuple[dict[str, Any], TokenUsage]:
        captured["use_vision"] = config.use_vision
        captured["images_b64"] = images_b64
        captured["user_prompt"] = user_prompt
        return (
            {
                "answer": "从附图中可以看出方法由两个模块组成。",
                "cited_block_ids": [],
                "suggested_followups": ["图中的核心模块是如何训练的？", "该结构在消融实验中表现如何？"],
            },
            TokenUsage(prompt_tokens=300, completion_tokens=60, total_tokens=360),
        )

    monkeypatch.setattr(extractor.default_llm_client, "complete_json_with_usage", fake_complete_json_with_usage)

    # Even when header sends X-LLM-Use-Vision: false and question is empty, attached images force vision & default prompt
    resp = client.post(
        f"/api/papers/{paper_id}/chat",
        headers={
            "X-LLM-Provider": "gemini",
            "X-LLM-Api-Key": "sk-test",
            "X-LLM-Model": "gemini-2.5-flash",
            "X-LLM-Use-Vision": "false",
        },
        json={
            "question": "",
            "images": [
                {"data_url": _TINY_PNG_DATA_URL, "caption": "PDF 第 2 页截图"},
                {"data_url": _TINY_JPEG_DATA_URL, "caption": ""},
            ],
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["vision_fallback_reason"] is None
    assert captured["use_vision"] is True
    assert len(captured["images_b64"]) == 2
    assert captured["images_b64"][0] == ("用户附图 1：PDF 第 2 页截图", _TINY_PNG_DATA_URL)
    assert captured["images_b64"][1] == ("用户附图 2", _TINY_JPEG_DATA_URL)

    # Session history preserves user-attached image thumbnails
    sessions = client.get(f"/api/papers/{paper_id}/chats").json()
    assert len(sessions) == 1
    user_msg = sessions[0]["messages"][0]
    assert user_msg["role"] == "user"
    assert len(user_msg["images"]) == 2
    assert user_msg["images"][0]["data_url"] == _TINY_PNG_DATA_URL
    assert user_msg["images"][0]["caption"] == "PDF 第 2 页截图"

    # Vision fallback reason propagates cleanly when upstream rejects images
    async def fake_vision_fallback(
        *,
        config: Any,
        system_prompt: str,
        user_prompt: str,
        images_b64: Any = None,
        progress_cb: Any = None,
        cancel_check: Any = None,
    ) -> tuple[dict[str, Any], TokenUsage]:
        return (
            {
                "answer": "仅依据论文正文给出回答。",
                "cited_block_ids": [],
                "suggested_followups": ["正文中如何描述该图？", "是否有对应实验表格？"],
            },
            TokenUsage(
                prompt_tokens=200,
                completion_tokens=40,
                total_tokens=240,
                vision_fallback_reason="模型 deepseek-chat 不支持图片/视觉输入，已自动回退为纯文本模式完成解析。",
            ),
        )

    monkeypatch.setattr(extractor.default_llm_client, "complete_json_with_usage", fake_vision_fallback)

    resp_fb = client.post(
        f"/api/papers/{paper_id}/chat",
        headers={
            "X-LLM-Provider": "deepseek",
            "X-LLM-Api-Key": "sk-test",
            "X-LLM-Model": "deepseek-chat",
        },
        json={
            "question": "解释这张图",
            "images": [{"data_url": _TINY_PNG_DATA_URL}],
        },
    )
    assert resp_fb.status_code == 200, resp_fb.text
    fb_reason = resp_fb.json()["vision_fallback_reason"]
    assert fb_reason is not None
    assert "不支持图片输入" in fb_reason
    assert "纯文本" in fb_reason


def test_followup_questions_no_truncation_and_clean_math_boundary(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    paper_id = _upload(client, "Followup Length Paper")

    # >120-char question with LaTeX (would previously be chopped at 120 chars mid-sentence!)
    long_math_q = (
        "在本文提出的线性非高斯无环因果发现模型中，结构参数矩阵 $W_{pa(j),j}$ 与逆变换矩阵 $(I - g(0))^{-1}$ "
        "在存在未观测隐变量混淆及小样本噪声扰动时是否仍满足全局可识别性条件，作者在定理 3 的证明中是如何严格排除 $W^T W$ 退化解的？"
    )
    assert len(long_math_q) > 120
    assert extractor._trim_followup_question(long_math_q, max_len=240) == long_math_q

    # Extreme >240 char question trims cleanly without leaving an unclosed '$' delimiter
    huge_q = (
        "在本文的非线性因果发现框架中，"
        + "这一步涉及到非常长的背景说明与多组实验变量设定，" * 8
        + "其中关键矩阵表达式 $\\sum_{i=1}^{n} W_{pa(j),j} (I - g(0))^{-1} x_i$ 在高维样本下如何保持数值稳定并避免梯度爆炸？"
    )
    assert len(huge_q) > 240
    trimmed = extractor._trim_followup_question(huge_q, max_len=240)
    assert len(trimmed) <= 241
    assert trimmed.count("$") % 2 == 0  # never slices inside inline $...$ math!
    assert trimmed.endswith(("？", "?", "。", "！", "!"))

    async def fake_complete_json_with_usage(
        *,
        config: Any,
        system_prompt: str,
        user_prompt: str,
        images_b64: Any = None,
        progress_cb: Any = None,
        cancel_check: Any = None,
    ) -> tuple[dict[str, Any], TokenUsage]:
        return (
            {
                "answer": "详见定理 3 的证明推导。",
                "cited_block_ids": [],
                "suggested_followups": [long_math_q, "实验在哪些合成数据集上验证了该可识别性结论？"],
            },
            TokenUsage(prompt_tokens=120, completion_tokens=50, total_tokens=170),
        )

    monkeypatch.setattr(extractor.default_llm_client, "complete_json_with_usage", fake_complete_json_with_usage)

    resp = client.post(
        f"/api/papers/{paper_id}/chat",
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test"},
        json={"question": "定理 3 的核心前提是什么？"},
    )
    assert resp.status_code == 200, resp.text
    followups = resp.json()["suggested_followups"]
    assert followups[0] == long_math_q

    # Verify prompt instructs concise complete follow-up questions with $...$
    chat_prompt = build_paper_chat_system_prompt()
    assert "25–65" in chat_prompt
    assert "以「？」结尾" in chat_prompt
