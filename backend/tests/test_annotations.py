from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

import pymupdf as fitz
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.pipeline import extractor
from backend.pipeline.prompts import (
    build_explain_selection_system_prompt,
    build_paper_chat_system_prompt,
)
from backend.services.llm_client import TokenUsage, parse_json_lenient
from backend.storage import db


def _make_multipage_pdf_bytes(title: str = "Test Paper", pages: int = 3) -> bytes:
    doc = fitz.open()
    try:
        for idx in range(1, pages + 1):
            page = doc.new_page(width=612, height=792)
            if idx == 1:
                page.insert_text(fitz.Point(60, 70), title, fontsize=15, fontname="hebo")
                page.insert_textbox(
                    fitz.Rect(60, 110, 550, 220),
                    f"Page 1 abstract for {title}. Unique marker ALPHA_PAGE_ONE_CONTENT.",
                    fontsize=10,
                    fontname="helv",
                )
            elif idx == pages:
                page.insert_textbox(
                    fitz.Rect(60, 110, 550, 220),
                    f"Final page {idx} conclusion for {title}. Unique marker OMEGA_LAST_PAGE_CONTENT.",
                    fontsize=10,
                    fontname="helv",
                )
            else:
                page.insert_textbox(
                    fitz.Rect(60, 110, 550, 220),
                    f"Middle page {idx} experiments for {title}. Unique marker MIDDLE_PAGE_{idx}_CONTENT.",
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


def _upload_paper(client: TestClient, title: str, pages: int = 3) -> str:
    pdf_bytes = _make_multipage_pdf_bytes(title=title, pages=pages)
    resp = client.post(
        "/api/papers/upload",
        files={"file": (f"{title.lower().replace(' ', '_')}.pdf", pdf_bytes, "application/pdf")},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["id"]


def test_annotations_crud_and_ordering(client: TestClient) -> None:
    paper_id = _upload_paper(client, "Annotation CRUD Paper", pages=4)

    # Initially empty
    resp0 = client.get(f"/api/papers/{paper_id}/annotations")
    assert resp0.status_code == 200
    assert resp0.json() == []

    # Create on page 3 with defaults
    resp_p3 = client.post(
        f"/api/papers/{paper_id}/annotations",
        json={"page": 3},
    )
    assert resp_p3.status_code == 200, resp_p3.text
    a_p3 = resp_p3.json()
    uuid.UUID(a_p3["id"])  # valid UUID
    assert a_p3["paper_id"] == paper_id
    assert a_p3["page"] == 3
    assert a_p3["quote"] == ""
    assert a_p3["note"] == ""
    assert a_p3["color"] == "yellow"
    assert a_p3["kind"] == "note"
    assert a_p3["rects"] == []
    assert a_p3["created_at"]
    assert a_p3["updated_at"]

    # Create first highlight on page 1
    rect_payload = [{"x": 0.12, "y": 0.24, "width": 0.45, "height": 0.035}]
    resp_p1_a = client.post(
        f"/api/papers/{paper_id}/annotations",
        json={
            "page": 1,
            "quote": "ALPHA_PAGE_ONE_CONTENT",
            "note": "First highlight on page 1",
            "color": "green",
            "kind": "highlight",
            "rects": rect_payload,
        },
    )
    assert resp_p1_a.status_code == 200, resp_p1_a.text
    a_p1_a = resp_p1_a.json()
    assert a_p1_a["color"] == "green"
    assert a_p1_a["kind"] == "highlight"
    assert a_p1_a["rects"] == rect_payload

    # Create second annotation on page 1 (bookmark)
    resp_p1_b = client.post(
        f"/api/papers/{paper_id}/annotations",
        json={
            "page": 1,
            "quote": "",
            "note": "Bookmark page 1",
            "color": "pink",
            "kind": "bookmark",
            "rects": [],
        },
    )
    assert resp_p1_b.status_code == 200, resp_p1_b.text
    a_p1_b = resp_p1_b.json()

    # Verify ordering: page ASC, created_at ASC
    list_resp = client.get(f"/api/papers/{paper_id}/annotations")
    assert list_resp.status_code == 200
    items = list_resp.json()
    assert [item["id"] for item in items] == [a_p1_a["id"], a_p1_b["id"], a_p3["id"]]

    # Partial PATCH update on a_p1_a
    new_rects = [
        {"x": 0.1, "y": 0.2, "width": 0.4, "height": 0.03},
        {"x": 0.1, "y": 0.24, "width": 0.2, "height": 0.03},
    ]
    patch_resp = client.patch(
        f"/api/papers/{paper_id}/annotations/{a_p1_a['id']}",
        json={
            "note": "Updated note text",
            "color": "blue",
            "kind": "note",
            "quote": "Updated quote",
            "rects": new_rects,
        },
    )
    assert patch_resp.status_code == 200, patch_resp.text
    updated = patch_resp.json()
    assert updated["id"] == a_p1_a["id"]
    assert updated["page"] == 1
    assert updated["note"] == "Updated note text"
    assert updated["color"] == "blue"
    assert updated["kind"] == "note"
    assert updated["quote"] == "Updated quote"
    assert updated["rects"] == new_rects
    assert updated["updated_at"] >= a_p1_a["updated_at"]

    # Partial PATCH leaving other fields untouched
    patch_note_only = client.patch(
        f"/api/papers/{paper_id}/annotations/{a_p1_a['id']}",
        json={"note": "Second edit"},
    )
    assert patch_note_only.status_code == 200
    updated2 = patch_note_only.json()
    assert updated2["note"] == "Second edit"
    assert updated2["color"] == "blue"
    assert updated2["quote"] == "Updated quote"
    assert updated2["rects"] == new_rects

    # DELETE annotation
    del_resp = client.delete(f"/api/papers/{paper_id}/annotations/{a_p1_b['id']}")
    assert del_resp.status_code == 200
    assert del_resp.json() == {"deleted": True, "id": a_p1_b["id"]}

    # Verify removed and second delete returns 404
    after_del = client.get(f"/api/papers/{paper_id}/annotations").json()
    assert [item["id"] for item in after_del] == [a_p1_a["id"], a_p3["id"]]
    assert client.delete(f"/api/papers/{paper_id}/annotations/{a_p1_b['id']}").status_code == 404


def test_annotations_validation_and_rect_clamping(client: TestClient) -> None:
    paper_id = _upload_paper(client, "Validation Paper", pages=2)

    # Invalid page (< 1)
    assert client.post(f"/api/papers/{paper_id}/annotations", json={"page": 0}).status_code == 422
    # Invalid color
    assert (
        client.post(f"/api/papers/{paper_id}/annotations", json={"page": 1, "color": "purple"}).status_code == 422
    )
    # Invalid kind
    assert (
        client.post(f"/api/papers/{paper_id}/annotations", json={"page": 1, "kind": "drawing"}).status_code == 422
    )

    # Minor sub-pixel overflow in normalized rects gets clamped cleanly to [0.0, 1.0]
    resp = client.post(
        f"/api/papers/{paper_id}/annotations",
        json={
            "page": 1,
            "rects": [{"x": -0.002, "y": 1.005, "width": 0.5, "height": 0.04}],
        },
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["rects"] == [{"x": 0.0, "y": 1.0, "width": 0.5, "height": 0.04}]


def test_annotations_404_and_cross_paper_isolation(client: TestClient) -> None:
    missing_paper = "nonexistent-paper-id"
    missing_ann = str(uuid.uuid4())

    assert client.get(f"/api/papers/{missing_paper}/annotations").status_code == 404
    assert client.post(f"/api/papers/{missing_paper}/annotations", json={"page": 1}).status_code == 404
    assert (
        client.patch(f"/api/papers/{missing_paper}/annotations/{missing_ann}", json={"note": "x"}).status_code == 404
    )
    assert client.delete(f"/api/papers/{missing_paper}/annotations/{missing_ann}").status_code == 404

    paper_a = _upload_paper(client, "Paper Alpha Isolation", pages=2)
    paper_b = _upload_paper(client, "Paper Beta Isolation", pages=2)

    ann_a = client.post(
        f"/api/papers/{paper_a}/annotations",
        json={"page": 1, "note": "Belongs to A"},
    ).json()

    # Nonexistent annotation on existing paper
    assert client.patch(f"/api/papers/{paper_a}/annotations/{missing_ann}", json={"note": "x"}).status_code == 404
    assert client.delete(f"/api/papers/{paper_a}/annotations/{missing_ann}").status_code == 404

    # Cross-paper access must fail with 404 and not leak into paper_b
    assert client.get(f"/api/papers/{paper_b}/annotations").json() == []
    assert client.patch(f"/api/papers/{paper_b}/annotations/{ann_a['id']}", json={"note": "hack"}).status_code == 404
    assert client.delete(f"/api/papers/{paper_b}/annotations/{ann_a['id']}").status_code == 404

    # Original annotation on paper_a remains untouched
    items_a = client.get(f"/api/papers/{paper_a}/annotations").json()
    assert len(items_a) == 1
    assert items_a[0]["note"] == "Belongs to A"


def test_delete_paper_cascades_annotations(client: TestClient) -> None:
    paper_a = _upload_paper(client, "Paper To Delete", pages=2)
    paper_b = _upload_paper(client, "Paper To Keep", pages=2)

    client.post(f"/api/papers/{paper_a}/annotations", json={"page": 1, "note": "A1"})
    client.post(f"/api/papers/{paper_a}/annotations", json={"page": 2, "note": "A2"})
    ann_b = client.post(f"/api/papers/{paper_b}/annotations", json={"page": 1, "note": "B1"}).json()

    assert len(db.list_annotations(paper_a)) == 2
    assert len(db.list_annotations(paper_b)) == 1

    del_paper_resp = client.delete(f"/api/papers/{paper_a}")
    assert del_paper_resp.status_code == 200

    # Paper A annotations must be completely cleaned up in SQLite
    assert db.list_annotations(paper_a) == []
    assert client.get(f"/api/papers/{paper_a}/annotations").status_code == 404

    # Paper B annotations must remain intact
    remaining_b = client.get(f"/api/papers/{paper_b}/annotations").json()
    assert len(remaining_b) == 1
    assert remaining_b[0]["id"] == ann_b["id"]


def test_chat_always_supplies_full_paper_without_toggle(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    paper_id = _upload_paper(client, "Full Text Chat Paper", pages=3)
    captured_prompts: list[str] = []

    async def fake_complete_json_with_usage(
        *,
        config: Any,
        system_prompt: str,
        user_prompt: str,
        images_b64: Any = None,
        progress_cb: Any = None,
        cancel_check: Any = None,
    ) -> tuple[dict[str, Any], TokenUsage]:
        captured_prompts.append(user_prompt)
        return (
            {
                "answer": "已通读全文并定位到第 3 页结论。",
                "cited_block_ids": [],
                "suggested_followups": ["下一步实验是什么？", "主要局限是什么？"],
            },
            TokenUsage(prompt_tokens=200, completion_tokens=50, total_tokens=250),
        )

    monkeypatch.setattr(extractor.default_llm_client, "complete_json_with_usage", fake_complete_json_with_usage)

    resp = client.post(
        f"/api/papers/{paper_id}/chat",
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test-key"},
        json={"question": "请总结最后一页的结论"},
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert len(captured_prompts) == 1
    prompt_text = captured_prompts[0]
    assert "ALPHA_PAGE_ONE_CONTENT" in prompt_text
    assert "MIDDLE_PAGE_2_CONTENT" in prompt_text
    assert "OMEGA_LAST_PAGE_CONTENT" in prompt_text
    assert data["context_coverage"]["mode"] == "full"
    assert data["context_coverage"]["covered_pages"] == 3
    assert data["context_coverage"]["total_pages"] == 3


def test_strip_inline_block_ids_variants() -> None:
    strip_fn = extractor._strip_inline_block_ids

    # Single, adjacent, comma-separated, pipe, table ID, parenthesized, fullwidth, and backticked
    assert strip_fn("核心发现准确率提升了 3.2% [p4_b21][p4_b38]。") == "核心发现准确率提升了 3.2%。"
    assert strip_fn("见实验结果 [p4_b21, p4_b38] 以及表 2 [p6_t0]。") == "见实验结果 以及表 2。"
    assert strip_fn("Results improve significantly [p4_b21|p.4].") == "Results improve significantly."
    assert strip_fn("详见第 4 页 (p4_b21) 与（p4_b38、p6_t0）的分析。") == "详见第 4 页 与的分析。"
    assert strip_fn("引用出处 `[p4_b21]`，数值来自 `p6_t0` 之外 [p2_b5; p3_b9]。") == "引用出处，数值来自 `p6_t0` 之外。"

    # Must NOT damage math formulas, tensor shapes, citations [1], normal parens, or markdown structure
    multiline = (
        "1. 核心损失函数为 $L_{total} = L_{ce} + \\lambda_{bal} L_{bal}$ [p4_b21]。\n"
        "  - 输入张量形状为 [B, L, D] 且参考文献 [1] (see Fig. 2) 保持原样。\n"
        "$$\n"
        "p_1 + p_2 = 1\n"
        "$$"
    )
    expected = (
        "1. 核心损失函数为 $L_{total} = L_{ce} + \\lambda_{bal} L_{bal}$。\n"
        "  - 输入张量形状为 [B, L, D] 且参考文献 [1] (see Fig. 2) 保持原样。\n"
        "$$\n"
        "p_1 + p_2 = 1\n"
        "$$"
    )
    assert strip_fn(multiline) == expected


def test_chat_harvests_inline_block_ids_and_strips_from_answer(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    paper_id = _upload_paper(client, "Inline Block Id Harvest Paper", pages=2)
    record = db.get_paper(paper_id)
    assert record is not None
    block_ids = list(record["blocks"].keys())
    assert len(block_ids) >= 2
    bid1, bid2 = block_ids[0], block_ids[1]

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
                "answer": f"第 1 页摘要说明了核心方法 [{bid1}][{bid2}]，并给出了补充说明 [p6_t0] ({bid1}|p.1)。",
                "cited_block_ids": [],
                "suggested_followups": ["还有哪些实验结果？", "局限性是什么？"],
            },
            TokenUsage(prompt_tokens=150, completion_tokens=40, total_tokens=190),
        )

    monkeypatch.setattr(extractor.default_llm_client, "complete_json_with_usage", fake_complete_json_with_usage)

    resp = client.post(
        f"/api/papers/{paper_id}/chat",
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test-key"},
        json={"question": "核心方法是什么？"},
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()

    # Inline block IDs MUST be harvested into anchors[] before stripping
    anchor_ids = [a["block_id"] for a in data["anchors"]]
    assert bid1 in anchor_ids
    assert bid2 in anchor_ids

    # Raw block IDs MUST be stripped from returned and persisted answer
    assert bid1 not in data["answer"]
    assert bid2 not in data["answer"]
    assert "p6_t0" not in data["answer"]
    assert data["answer"] == "第 1 页摘要说明了核心方法，并给出了补充说明。"

    sessions = db.list_chat_sessions(paper_id)
    assert len(sessions) == 1
    assistant_msgs = [m for m in sessions[0]["messages"] if m["role"] == "assistant"]
    assert len(assistant_msgs) == 1
    assert bid1 not in assistant_msgs[0]["content"]
    assert bid2 not in assistant_msgs[0]["content"]


def test_explain_selection_strips_leaked_block_ids(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    paper_id = _upload_paper(client, "Explain Selection Strip Paper", pages=2)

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
            {"answer": "该片段总结了核心机制 [p1_b2|p.1]（p1_b3, p2_t0）。"},
            TokenUsage(prompt_tokens=100, completion_tokens=30, total_tokens=130),
        )

    monkeypatch.setattr(extractor.default_llm_client, "complete_json_with_usage", fake_complete_json_with_usage)

    resp = client.post(
        f"/api/papers/{paper_id}/explain-selection",
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test-key"},
        json={"selected_text": "ALPHA_PAGE_ONE_CONTENT", "page": 1, "mode": "explain"},
    )
    assert resp.status_code == 200, resp.text
    answer = resp.json()["answer"]
    assert "p1_b2" not in answer
    assert "p1_b3" not in answer
    assert "p2_t0" not in answer
    assert answer == "该片段总结了核心机制。"


def test_prompts_forbid_inline_block_ids() -> None:
    chat_prompt = build_paper_chat_system_prompt()
    assert "也可以在 `answer` 关键论据句末用 `[p6_t0]` 标注出处" not in chat_prompt
    assert "严禁在 `answer` 正文中直接输出任何内部区块编号" in chat_prompt

    explain_prompt = build_explain_selection_system_prompt(mode="explain")
    translate_prompt = build_explain_selection_system_prompt(mode="translate")
    assert "严禁在 `answer` 正文中输出内部区块编号" in explain_prompt
    assert "严禁在 `answer` 正文中输出内部区块编号" in translate_prompt
    assert "###" in chat_prompt
    assert "排版与公式规范" in chat_prompt
    assert "\\\\frac" in chat_prompt
    assert "\\\\begin{aligned}" in chat_prompt


def test_parse_json_lenient_preserves_single_escaped_latex_and_real_escapes() -> None:
    # Single-escaped LaTeX commands starting with JSON escape letters (b, f, n, r, t)
    # MUST NOT be silently corrupted into control characters (\x08, \x0c, \n, \r, \t).
    raw_single_escaped = (
        '{"answer": "### 核心推导\\n\\n'
        r'行内公式：$\frac{a}{b} + \beta_1 + \theta_i + \tau_0 + \rho_t + \bm{X} + \mathbbm{1} + \mathbf{W}$。'
        '\\n\\n'
        r'独立公式：$$\begin{aligned} x &\neq y, \quad u \notin S, \quad \nabla f(x) \to \rho \\ '
        r'\text{loss} &= \textbf{MSE} \times \tilde{y}^\top + \binom{n}{k} + \boxed{\norm{x}} \right) '
        r'\forall \nu_k \big( \bigl[ \rangle \rceil \rfloor \rm{d}x \end{aligned}$$'
        '\\n\\n'
        '第一段\\nnot only that\\ne.g., see Table 1.\\n\\tIndented line with \\"quotes\\"."}'
    )
    parsed = parse_json_lenient(raw_single_escaped)
    ans = parsed["answer"]

    # No silent control-char corruption (\x08 backspace, \x0c form-feed, \x0d carriage return)
    assert "\x08" not in ans
    assert "\x0c" not in ans
    assert "\x0d" not in ans

    # Every single-escaped LaTeX command preserved intact
    for token in (
        r"\frac{a}{b}",
        r"\beta_1",
        r"\theta_i",
        r"\tau_0",
        r"\rho_t",
        r"\bm{X}",
        r"\mathbbm{1}",
        r"\mathbf{W}",
        r"\begin{aligned}",
        r"\neq",
        r"\notin",
        r"\nabla",
        r"\to",
        r"\rho",
        r"\text{loss}",
        r"\textbf{MSE}",
        r"\times",
        r"\tilde{y}^\top",
        r"\binom{n}{k}",
        r"\boxed{\norm{x}}",
        r"\right)",
        r"\forall",
        r"\nu_k",
        r"\big(",
        r"\bigl[",
        r"\rangle",
        r"\rceil",
        r"\rfloor",
        r"\rm{d}x",
        r"\end{aligned}",
    ):
        assert token in ans, f"Expected LaTeX token missing or corrupted: {token!r} in {ans!r}"

    # Genuine JSON escapes MUST remain intact
    assert "### 核心推导\n\n行内公式" in ans
    assert "第一段\nnot only that\ne.g., see Table 1.\n\tIndented line with \"quotes\"." in ans


def test_parse_json_lenient_does_not_double_escape_valid_latex() -> None:
    # Already properly double-escaped LaTeX inside valid JSON must decode to single backslash
    raw_valid = (
        '{"answer": "段落一\\n\\n'
        '$$\\\\frac{1}{2} + \\\\beta + \\\\theta + \\\\text{ok} + \\\\begin{aligned} a &\\\\neq b \\\\end{aligned}$$"}'
    )
    parsed = parse_json_lenient(raw_valid)
    ans = parsed["answer"]
    assert "段落一\n\n" in ans
    assert r"\frac{1}{2}" in ans
    assert r"\\frac" not in ans
    assert r"\beta" in ans
    assert r"\\beta" not in ans
    assert r"\theta" in ans
    assert r"\text{ok}" in ans
    assert r"\begin{aligned}" in ans
    assert r"\neq" in ans
