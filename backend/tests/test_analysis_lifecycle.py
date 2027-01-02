from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx
import pymupdf as fitz
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.pipeline import extractor
from backend.routers.deps import _active_analysis_tasks
from backend.services.llm_client import AnalysisCancelledError, TokenUsage
from backend.storage import db


def _make_minimal_pdf(title: str = "Lifecycle Resilience Paper") -> bytes:
    doc = fitz.open()
    try:
        page = doc.new_page(width=612, height=792)
        page.insert_text(fitz.Point(60, 72), title, fontsize=14, fontname="hebo")
        page.insert_textbox(
            fitz.Rect(60, 100, 540, 260),
            "Abstract. We study decoupled background analysis lifecycle and SSE reconnection "
            "with progress snapshots and explicit cancellation semantics.",
            fontsize=10,
            fontname="helv",
        )
        return doc.tobytes()
    finally:
        doc.close()


def _parse_sse_events(raw_text: str) -> list[tuple[str, dict[str, Any]]]:
    events: list[tuple[str, dict[str, Any]]] = []
    for block in raw_text.split("\n\n"):
        block = block.strip()
        if not block:
            continue
        event_name = "message"
        data_lines: list[str] = []
        for line in block.splitlines():
            if line.startswith("event:"):
                event_name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data_lines.append(line.split(":", 1)[1].strip())
        if data_lines:
            events.append((event_name, json.loads("\n".join(data_lines))))
    return events


async def _open_asgi_sse_and_disconnect_when(
    *,
    method: str,
    path: str,
    headers: dict[str, str] | None = None,
    json_body: dict[str, Any] | None = None,
    disconnect_when: Any,
) -> tuple[int, str]:
    """Drive the ASGI app directly so we observe real incremental SSE chunks and simulate true mid-stream disconnect."""
    raw_headers: list[tuple[bytes, bytes]] = []
    body_bytes = b""
    if json_body is not None:
        body_bytes = json.dumps(json_body).encode("utf-8")
        raw_headers.append((b"content-type", b"application/json"))
    for k, v in (headers or {}).items():
        raw_headers.append((k.lower().encode("latin-1"), v.encode("latin-1")))

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": b"",
        "headers": raw_headers,
        "client": ("127.0.0.1", 50000),
        "server": ("testserver", 80),
    }

    request_sent = False
    disconnected = asyncio.Event()
    status_code = 0
    received_chunks: list[str] = []

    async def receive() -> dict[str, Any]:
        nonlocal request_sent
        if not request_sent:
            request_sent = True
            return {"type": "http.request", "body": body_bytes, "more_body": False}
        await disconnected.wait()
        return {"type": "http.disconnect"}

    async def send(message: dict[str, Any]) -> None:
        nonlocal status_code
        if message["type"] == "http.response.start":
            status_code = int(message["status"])
        elif message["type"] == "http.response.body":
            chunk = message.get("body", b"").decode("utf-8", errors="ignore")
            if chunk:
                received_chunks.append(chunk)
            if not disconnected.is_set() and disconnect_when("".join(received_chunks)):
                disconnected.set()

    await asyncio.wait_for(app(scope, receive, send), timeout=5.0)
    return status_code, "".join(received_chunks)


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("PAPER_APP_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    _active_analysis_tasks.clear()
    db.init_db()
    with TestClient(app) as tc:
        yield tc
    _active_analysis_tasks.clear()


def _stage1_payload(title: str) -> dict[str, Any]:
    return {
        "paper_meta": {
            "title": title,
            "authors": ["Ada Lovelace"],
            "domain": "ai_cs",
            "paper_type": "architecture",
            "one_line_summary": f"{title} summary",
            "core_problem": "SSE disconnect cancels work",
            "core_method": "Detached background task + pub/sub reconnect",
        },
        "key_visual_refs": [],
        "glossary_and_symbols": [
            {
                "id": "g1",
                "term": "PubSubRunner",
                "kind": "paper_term",
                "plain_meaning": "解耦的后台发布订阅执行器",
                "context_meaning": "用于保证 SSE 断开后解析继续完成",
                "first_anchor": "",
            }
        ],
    }


def _stage2_payload(title: str) -> dict[str, Any]:
    return {
        "architecture_graph": {
            "diagram_title": f"{title} Graph",
            "diagram_mode": "network_architecture",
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
                    "label": "后台任务",
                    "diff_tag": "proposed",
                    "group": "核心",
                    "param_state": "trainable",
                    "in_shape": "N/A",
                    "out_shape": "N/A",
                    "summary": "Detached runner",
                    "anchor_ids": [],
                },
            ],
            "edges": [{"id": "e1", "source": "n1", "target": "n2", "kind": "flow"}],
        },
        "innovations": [],
        "suggested_questions": ["如何保证断线重连不丢进度？", "取消信号何时触发？"],
    }


def test_sse_disconnect_does_not_cancel_background_analysis_and_supports_reconnect(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pdf_bytes = _make_minimal_pdf("Reconnectable Paper")
    up = client.post(
        "/api/papers/upload",
        files={"file": ("reconnect.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]

    stage2_entered = asyncio.Event()
    allow_stage2_finish = asyncio.Event()
    llm_calls = {"stage1": 0, "stage2": 0}

    class TwoStageGatedLLM:
        async def complete_json_with_usage(
            self,
            *,
            user_prompt: str,
            cancel_check: Any = None,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            if "glossary_and_symbols" in user_prompt:
                llm_calls["stage1"] += 1
                return _stage1_payload("Reconnectable Paper"), TokenUsage(
                    prompt_tokens=100, completion_tokens=50, total_tokens=150
                )
            llm_calls["stage2"] += 1
            stage2_entered.set()
            for _ in range(300):
                if cancel_check is not None:
                    res = cancel_check()
                    cancelled = await res if asyncio.iscoroutine(res) else bool(res)
                    if cancelled:
                        raise AnalysisCancelledError("unexpectedly cancelled on disconnect")
                if allow_stage2_finish.is_set():
                    break
                await asyncio.sleep(0.01)
            assert allow_stage2_finish.is_set(), "Stage 2 gate never released"
            return _stage2_payload("Reconnectable Paper"), TokenUsage(
                prompt_tokens=120, completion_tokens=60, total_tokens=180
            )

    monkeypatch.setattr(extractor, "default_llm_client", TwoStageGatedLLM())
    headers = {
        "X-LLM-Provider": "deepseek",
        "X-LLM-Api-Key": "sk-test-reconnect",
        "X-LLM-Model": "deepseek-chat",
    }

    async def _run() -> tuple[list[tuple[str, dict[str, Any]]], list[tuple[str, dict[str, Any]]]]:
        # 1. Client #1 starts analysis and disconnects right after receiving Stage 1 partial event
        status1, raw1 = await _open_asgi_sse_and_disconnect_when(
            method="POST",
            path=f"/api/papers/{paper_id}/analyze",
            headers=headers,
            json_body={"force": True, "language": "zh"},
            disconnect_when=lambda buf: "event: partial" in buf,
        )
        assert status1 == 200
        assert "event: partial" in raw1

        # Wait until Stage 2 is actively executing in the detached background task after client #1 dropped
        await asyncio.wait_for(stage2_entered.wait(), timeout=2.0)
        active = _active_analysis_tasks.get(paper_id)
        assert active is not None
        assert not active.cancel_event.is_set()
        assert len(active.subscribers) == 0

        # 2. Reconnect via GET /analyze/stream AND POST /analyze (force=False) simultaneously
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as ac:
            get_task = asyncio.create_task(ac.get(f"/api/papers/{paper_id}/analyze/stream"))
            post_task = asyncio.create_task(
                ac.post(
                    f"/api/papers/{paper_id}/analyze",
                    headers=headers,
                    json={"force": False, "language": "zh"},
                )
            )
            # Wait until both reconnected subscribers have attached
            for _ in range(100):
                if len(active.subscribers) >= 2:
                    break
                await asyncio.sleep(0.01)
            assert len(active.subscribers) == 2

            allow_stage2_finish.set()
            get_resp, post_resp = await asyncio.gather(get_task, post_task)
            assert get_resp.status_code == 200
            assert post_resp.status_code == 200
            return _parse_sse_events(get_resp.text), _parse_sse_events(post_resp.text)

    get_events, post_events = asyncio.run(_run())

    # LLM was only called once for Stage 1 and once for Stage 2 despite client disconnect & dual reconnects
    assert llm_calls == {"stage1": 1, "stage2": 1}

    # Both reconnecting subscribers received immediate snapshot (stage + partial) and final done
    for ev_list in (get_events, post_events):
        names = [name for name, _ in ev_list]
        assert names[0] == "stage"
        assert "partial" in names
        assert names[-1] == "done"
        assert ev_list[-1][1]["analysis"]["paper_meta"]["title"] == "Reconnectable Paper"

    # Task registry is cleaned up and persisted analysis is retrievable
    assert client.get("/api/papers/tasks").json() == []
    detail = client.get(f"/api/papers/{paper_id}").json()
    assert detail["paper"]["status"] == "analyzed"
    assert detail["analysis"]["paper_meta"]["title"] == "Reconnectable Paper"

    # Calling GET /analyze/stream after completion returns cached done event cleanly
    after_resp = client.get(f"/api/papers/{paper_id}/analyze/stream")
    assert after_resp.status_code == 200
    after_events = _parse_sse_events(after_resp.text)
    assert after_events[-1][0] == "done"
    assert after_events[-1][1]["cached"] is True


def test_subscribe_stream_404_when_idle_and_cancel_stops_background_task(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pdf_bytes = _make_minimal_pdf("Cancellable Paper")
    up = client.post(
        "/api/papers/upload",
        files={"file": ("cancellable.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]

    # No active task and no analysis yet -> 404
    idle_resp = client.get(f"/api/papers/{paper_id}/analyze/stream")
    assert idle_resp.status_code == 404

    entered = asyncio.Event()
    cancelled_seen = asyncio.Event()

    class BlockingCancelLLM:
        async def complete_json_with_usage(
            self,
            *,
            cancel_check: Any = None,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            entered.set()
            for _ in range(300):
                if cancel_check is not None:
                    res = cancel_check()
                    if await res if asyncio.iscoroutine(res) else bool(res):
                        cancelled_seen.set()
                        raise AnalysisCancelledError("explicitly cancelled")
                await asyncio.sleep(0.01)
            raise AssertionError("Expected explicit cancellation via /analyze/cancel")

    monkeypatch.setattr(extractor, "default_llm_client", BlockingCancelLLM())
    headers = {
        "X-LLM-Provider": "deepseek",
        "X-LLM-Api-Key": "sk-test-cancel",
        "X-LLM-Model": "deepseek-chat",
    }

    async def _run() -> None:
        # Disconnect client right after receiving the initial stage event; background task MUST stay alive
        status1, raw1 = await _open_asgi_sse_and_disconnect_when(
            method="POST",
            path=f"/api/papers/{paper_id}/analyze",
            headers=headers,
            json_body={"force": True},
            disconnect_when=lambda buf: "event: stage" in buf,
        )
        assert status1 == 200
        assert "event: stage" in raw1
        await asyncio.wait_for(entered.wait(), timeout=2.0)

        # Disconnected, yet background task is still running and NOT cancelled!
        await asyncio.sleep(0.05)
        assert paper_id in _active_analysis_tasks
        assert not cancelled_seen.is_set()

        # Explicit /analyze/cancel stops the background task cleanly
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as ac:
            c_resp = await ac.post(f"/api/papers/{paper_id}/analyze/cancel")
            assert c_resp.status_code == 200
            assert c_resp.json() == {"paper_id": paper_id, "cancelled": True}

        await asyncio.wait_for(cancelled_seen.wait(), timeout=2.0)
        for _ in range(50):
            if paper_id not in _active_analysis_tasks:
                break
            await asyncio.sleep(0.01)
        assert paper_id not in _active_analysis_tasks

    asyncio.run(_run())
    detail = client.get(f"/api/papers/{paper_id}").json()
    assert detail["paper"]["status"] == "parsed"


def test_end_to_end_workbench_flow_upload_search_analyze_annotate_chat_delete(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """End-to-end API smoke test covering upload, FTS5 search, detached analysis + reconnect, annotations, chat, and clean delete."""
    pdf_bytes = _make_minimal_pdf("EndToEnd PrismGraph Paper")
    up = client.post(
        "/api/papers/upload",
        files={"file": ("e2e_prismgraph.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]

    # 1. FTS5 search finds uploaded paper meta and text immediately
    meta_hit = client.get("/api/search", params={"q": "PrismGraph", "scope": "meta"}).json()
    assert meta_hit["total"] == 1
    text_hit = client.get("/api/search", params={"q": "decoupled background", "scope": "text"}).json()
    assert text_hit["total"] >= 1

    # 2. Run full detached two-stage analysis
    class E2ELLM:
        async def complete_json_with_usage(
            self,
            *,
            user_prompt: str,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            if "glossary_and_symbols" in user_prompt:
                return _stage1_payload("EndToEnd PrismGraph Paper"), TokenUsage(
                    prompt_tokens=100, completion_tokens=50, total_tokens=150
                )
            if "architecture_graph" in user_prompt or "innovations" in user_prompt:
                return _stage2_payload("EndToEnd PrismGraph Paper"), TokenUsage(
                    prompt_tokens=120, completion_tokens=60, total_tokens=180
                )
            return (
                {
                    "answer": "该论文通过解耦后台任务与事件订阅流保障解析稳定性。",
                    "cited_block_ids": [],
                    "suggested_followups": ["如何扩展到多节点？"],
                },
                TokenUsage(prompt_tokens=90, completion_tokens=40, total_tokens=130),
            )

    monkeypatch.setattr(extractor, "default_llm_client", E2ELLM())
    headers = {
        "X-LLM-Provider": "deepseek",
        "X-LLM-Api-Key": "sk-test-e2e",
        "X-LLM-Model": "deepseek-chat",
    }

    an_resp = client.post(f"/api/papers/{paper_id}/analyze", headers=headers, json={"force": True})
    assert an_resp.status_code == 200
    events = _parse_sse_events(an_resp.text)
    assert events[-1][0] == "done"

    # 3. FTS5 search indexes newly extracted glossary terms
    term_hit = client.get("/api/search", params={"q": "PubSubRunner", "scope": "terms"}).json()
    assert term_hit["total"] == 1

    # 4. Create & search personal annotation
    ann_resp = client.post(
        f"/api/papers/{paper_id}/annotations",
        json={
            "page": 1,
            "quote": "decoupled background analysis",
            "note": "端到端关键结论批注",
            "color": "yellow",
            "kind": "note",
            "rects": [],
        },
    )
    assert ann_resp.status_code == 200
    ann_hit = client.get("/api/search", params={"q": "端到端关键结论批注", "scope": "annotations"}).json()
    assert ann_hit["total"] == 1

    # 5. Chat with paper persists session
    chat_resp = client.post(
        f"/api/papers/{paper_id}/chat",
        headers=headers,
        json={"question": "请总结核心架构"},
    )
    assert chat_resp.status_code == 200
    assert "解耦后台任务" in chat_resp.json()["answer"]

    # 6. Delete paper purges paper, annotations, chat sessions, and all FTS5 entries
    del_resp = client.delete(f"/api/papers/{paper_id}")
    assert del_resp.status_code == 200
    assert client.get(f"/api/papers/{paper_id}").status_code == 404
    assert client.get("/api/search", params={"q": "PrismGraph", "scope": "all"}).json()["total"] == 0
    assert client.get("/api/search", params={"q": "PubSubRunner", "scope": "all"}).json()["total"] == 0
    assert client.get("/api/search", params={"q": "端到端关键结论批注", "scope": "all"}).json()["total"] == 0
