from __future__ import annotations

import asyncio
import base64
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any, AsyncIterator

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.pipeline import extractor
from backend.services.llm_client import (
    AnalysisCancelledError,
    LLMCallError,
    LLMConfig,
    TokenUsage,
    UnifiedLLMClient,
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


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("PAPER_APP_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    db.init_db()
    with TestClient(app) as tc:
        yield tc


def test_chat_stream_sse_reasoning_deltas_anchors_and_persistence(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    demo = client.post("/api/papers/demo").json()
    paper_id = demo["id"]
    detail = client.get(f"/api/papers/{paper_id}").json()
    blocks = detail["blocks"]

    eq3_bid = next(bid for bid, b in blocks.items() if "lambda_bal = 0.02" in b["text"])
    tab2_bid = next(bid for bid, b in blocks.items() if "Router Collapse Rate" in b["text"])

    captured: dict[str, Any] = {}

    class FakeStreamLLMClient:
        async def stream_text_with_usage(
            self,
            *,
            config: LLMConfig,
            system_prompt: str,
            user_prompt: str,
            images_b64: list[tuple[str, str]] | None = None,
            cancel_check: Any = None,
            **kwargs: Any,
        ) -> AsyncIterator[dict[str, Any]]:
            captured["user_prompt"] = user_prompt
            captured["images_b64"] = images_b64
            meta_json = json.dumps(
                {
                    "cited_block_ids": [eq3_bid, "p99_fake_block", tab2_bid],
                    "citations": [
                        {"block_id": tab2_bid, "quote": "Router Collapse Rate increases from 1.2% to 34.8%"},
                    ],
                    "suggested_followups": [
                        "如果移除局部窗口融合，长序列推理延迟会增加多少？",
                        "负载均衡损失系数在 0.01 到 0.05 区间内的敏感性如何？",
                    ],
                },
                ensure_ascii=False,
            )
            yield {"type": "reasoning", "text": "先定位第 2 页公式 (3) 与 Table 2，"}
            yield {"type": "reasoning", "text": "核对路由坍缩率变化。"}
            yield {"type": "delta", "text": "### 消融影响\n\n"}
            yield {"type": "delta", "text": "关闭负载均衡损失（$\\lambda_{bal}=0.02$）后，路由坍缩率从 **1.2%** 升至 **34.8%**。\n<<"}
            # Split sentinel right across chunks to verify zero sentinel leakage
            yield {"type": "delta", "text": "<PAPERPRISM_META>>>\n" + meta_json[:24]}
            yield {"type": "delta", "text": meta_json[24:]}
            yield {
                "type": "done",
                "usage": TokenUsage(
                    prompt_tokens=640,
                    completion_tokens=180,
                    reasoning_tokens=45,
                    total_tokens=820,
                ),
            }

    monkeypatch.setattr(extractor, "default_llm_client", FakeStreamLLMClient())

    headers = {
        "X-LLM-Provider": "deepseek",
        "X-LLM-Api-Key": "sk-stream-test",
        "X-LLM-Model": "deepseek-reasoner",
    }
    resp = client.post(
        f"/api/papers/{paper_id}/chat/stream",
        json={"question": "关闭 Load-Balancing Loss 后路由坍缩率变化了多少？", "history": []},
        headers=headers,
    )
    assert resp.status_code == 200
    assert "text/event-stream" in resp.headers.get("content-type", "")

    events = _parse_sse_events(resp.text)
    event_names = [name for name, _ in events]
    assert "reasoning" in event_names
    assert "delta" in event_names
    assert event_names[-1] == "done"

    streamed_reasoning = "".join(data["text"] for name, data in events if name == "reasoning")
    streamed_delta = "".join(data["text"] for name, data in events if name == "delta")
    assert "公式 (3)" in streamed_reasoning
    assert "34.8%" in streamed_delta
    assert "PAPERPRISM_META" not in streamed_delta
    assert "cited_block_ids" not in streamed_delta

    done_payload = events[-1][1]
    assert done_payload["session_id"]
    assert done_payload["session_title"]
    assert "34.8%" in done_payload["answer"]
    assert "PAPERPRISM_META" not in done_payload["answer"]
    assert done_payload["reasoning"] == streamed_reasoning
    assert [a["block_id"] for a in done_payload["anchors"]] == [tab2_bid, eq3_bid]
    assert len(done_payload["suggested_followups"]) == 2
    assert done_payload["usage"]["total_tokens"] == 820
    assert done_payload["usage"]["reasoning_tokens"] == 45
    assert done_payload["interaction_usage"]["total_tokens"] == 820
    assert done_payload["interaction_usage"]["chat_calls"] == 1

    # Verify SQLite persistence
    sessions = client.get(f"/api/papers/{paper_id}/chats").json()
    assert len(sessions) == 1
    assert sessions[0]["id"] == done_payload["session_id"]
    assert sessions[0]["message_count"] == 2
    assert sessions[0]["total_tokens"] == 820
    assert "34.8%" in sessions[0]["messages"][1]["content"]


def test_chat_stream_inline_think_tags_and_ignore_session_history(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    demo = client.post("/api/papers/demo").json()
    paper_id = demo["id"]
    prompts_seen: list[str] = []

    class FakeThinkTagClient:
        async def stream_text_with_usage(
            self,
            *,
            user_prompt: str,
            **kwargs: Any,
        ) -> AsyncIterator[dict[str, Any]]:
            prompts_seen.append(user_prompt)
            # Split <think> and </think> across tiny chunks
            for piece in [
                "<thi",
                "nk>分析论文第一页摘要",
                "和公式。</thi",
                "nk>\n\n这是正式回答内容。",
            ]:
                yield {"type": "delta", "text": piece}
            yield {"type": "done", "usage": TokenUsage(prompt_tokens=200, completion_tokens=60, total_tokens=260)}

    monkeypatch.setattr(extractor, "default_llm_client", FakeThinkTagClient())
    headers = {"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-think-tag"}

    # Turn 1 creates a session
    r1 = client.post(
        f"/api/papers/{paper_id}/chat/stream",
        json={"question": "第一轮问题：核心贡献是什么？", "history": []},
        headers=headers,
    )
    assert r1.status_code == 200
    ev1 = _parse_sse_events(r1.text)
    reasoning1 = "".join(d["text"] for n, d in ev1 if n == "reasoning")
    delta1 = "".join(d["text"] for n, d in ev1 if n == "delta")
    assert reasoning1 == "分析论文第一页摘要和公式。"
    assert delta1 == "这是正式回答内容。"
    sess_id = ev1[-1][1]["session_id"]

    # Turn 2 with ignore_session_history=True (regenerate/edit Turn 1) must NOT inject Turn 1 into history
    r2 = client.post(
        f"/api/papers/{paper_id}/chat/stream",
        json={
            "question": "编辑后的第一轮问题：对比基线如何？",
            "history": [],
            "session_id": sess_id,
            "ignore_session_history": True,
        },
        headers=headers,
    )
    assert r2.status_code == 200
    assert "第一轮问题：核心贡献是什么？" not in prompts_seen[-1]

    # Turn 3 with default ignore_session_history=False auto-loads prior session history
    r3 = client.post(
        f"/api/papers/{paper_id}/chat/stream",
        json={
            "question": "继续追问实验细节",
            "history": [],
            "session_id": sess_id,
        },
        headers=headers,
    )
    assert r3.status_code == 200
    assert "这是正式回答内容。" in prompts_seen[-1]


def test_chat_stream_errors_validation_and_midstream_cancel_safety(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    demo = client.post("/api/papers/demo").json()
    paper_id = demo["id"]

    # 1. Empty question rejected with 400
    assert (
        client.post(
            f"/api/papers/{paper_id}/chat/stream",
            json={"question": "   "},
            headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test"},
        ).status_code
        == 400
    )

    # 2. Missing paper rejected with 404
    assert (
        client.post(
            "/api/papers/nonexistent-paper/chat/stream",
            json={"question": "hello"},
            headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-test"},
        ).status_code
        == 404
    )

    # 3. Missing API key emits SSE diagnostic error event and does not write SQLite
    no_key_resp = client.post(
        f"/api/papers/{paper_id}/chat/stream",
        json={"question": "请总结方法"},
        headers={"X-LLM-Provider": "deepseek"},
    )
    assert no_key_resp.status_code == 200
    no_key_events = _parse_sse_events(no_key_resp.text)
    assert len(no_key_events) == 1
    assert no_key_events[0][0] == "error"
    assert no_key_events[0][1]["code"] == "missing_api_key"
    assert no_key_events[0][1]["action"] == "open_settings"
    assert client.get(f"/api/papers/{paper_id}/chats").json() == []

    # 4. Mid-stream cancellation exits cleanly without corrupting SQLite
    class CancellingClient:
        async def stream_text_with_usage(self, **kwargs: Any) -> AsyncIterator[dict[str, Any]]:
            yield {"type": "delta", "text": "部分已生成内容"}
            raise AnalysisCancelledError("客户端已取消追问")

    monkeypatch.setattr(extractor, "default_llm_client", CancellingClient())
    cancel_resp = client.post(
        f"/api/papers/{paper_id}/chat/stream",
        json={"question": "会被中途取消的问题"},
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-cancel"},
    )
    assert cancel_resp.status_code == 200
    cancel_events = _parse_sse_events(cancel_resp.text)
    assert [n for n, _ in cancel_events] == ["delta"]
    assert cancel_events[0][1]["text"] == "部分已生成内容"
    assert client.get(f"/api/papers/{paper_id}/chats").json() == []

    # 5. Upstream LLM error mid-stream emits diagnostic error event and does not corrupt SQLite
    class FailingClient:
        async def stream_text_with_usage(self, **kwargs: Any) -> AsyncIterator[dict[str, Any]]:
            yield {"type": "delta", "text": "半截内容"}
            raise LLMCallError("upstream rate limit 429", status_code=429)

    monkeypatch.setattr(extractor, "default_llm_client", FailingClient())
    err_resp = client.post(
        f"/api/papers/{paper_id}/chat/stream",
        json={"question": "触发上游限流"},
        headers={"X-LLM-Provider": "deepseek", "X-LLM-Api-Key": "sk-fail"},
    )
    assert err_resp.status_code == 200
    err_events = _parse_sse_events(err_resp.text)
    assert err_events[-1][0] == "error"
    assert err_events[-1][1]["code"]
    assert err_events[-1][1]["title"]
    assert client.get(f"/api/papers/{paper_id}/chats").json() == []


def test_chat_stream_multimodal_image_and_llm_client_stream_unit(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    demo = client.post("/api/papers/demo").json()
    paper_id = demo["id"]
    tiny_png_b64 = base64.b64encode(b"\x89PNG\r\n\x1a\nfake-png-bytes").decode("ascii")
    data_url = f"data:image/png;base64,{tiny_png_b64}"

    seen_images: list[tuple[str, str]] = []

    class FakeVisionStreamClient:
        async def stream_text_with_usage(
            self,
            *,
            config: LLMConfig,
            images_b64: list[tuple[str, str]] | None = None,
            **kwargs: Any,
        ) -> AsyncIterator[dict[str, Any]]:
            assert config.use_vision is True
            seen_images.extend(images_b64 or [])
            yield {"type": "delta", "text": "图中展示了门控稀疏路由结构。"}
            yield {"type": "done", "usage": TokenUsage(prompt_tokens=500, completion_tokens=50, total_tokens=550)}

    monkeypatch.setattr(extractor, "default_llm_client", FakeVisionStreamClient())
    resp = client.post(
        f"/api/papers/{paper_id}/chat/stream",
        json={
            "question": "",
            "images": [{"data_url": data_url, "caption": "P.1 截图"}],
        },
        headers={"X-LLM-Provider": "gemini", "X-LLM-Api-Key": "AIza-fake-vision"},
    )
    assert resp.status_code == 200
    events = _parse_sse_events(resp.text)
    assert events[-1][0] == "done"
    assert len(seen_images) == 1
    assert "P.1 截图" in seen_images[0][0]
    assert "门控稀疏路由结构" in events[-1][1]["answer"]


def test_unified_llm_client_stream_text_with_usage_and_cancellation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    closed_state = {"resp_closed": 0, "client_closed": 0}

    class FakeAsyncStream:
        def __init__(self, items: list[Any]) -> None:
            self._items = list(items)
            self._idx = 0

        def __aiter__(self) -> "FakeAsyncStream":
            return self

        async def __anext__(self) -> Any:
            if self._idx >= len(self._items):
                raise StopAsyncIteration
            item = self._items[self._idx]
            self._idx += 1
            return item

        async def aclose(self) -> None:
            closed_state["resp_closed"] += 1

    chunks = [
        SimpleNamespace(
            usage=None,
            choices=[SimpleNamespace(delta=SimpleNamespace(reasoning_content="先思考", content=None))],
        ),
        SimpleNamespace(
            usage=None,
            choices=[SimpleNamespace(delta=SimpleNamespace(reasoning_content=None, content="正文A"))],
        ),
        SimpleNamespace(
            usage=SimpleNamespace(prompt_tokens=100, completion_tokens=20, total_tokens=120),
            choices=[],
        ),
    ]

    class FakeOpenAIClient:
        def __init__(self) -> None:
            self.chat = SimpleNamespace(
                completions=SimpleNamespace(create=self._create),
            )

        async def _create(self, **kwargs: Any) -> FakeAsyncStream:
            assert "response_format" not in kwargs
            assert kwargs["stream"] is True
            return FakeAsyncStream(chunks)

        async def close(self) -> None:
            closed_state["client_closed"] += 1

    monkeypatch.setattr("backend.services.llm_client.create_openai_client", lambda cfg: FakeOpenAIClient())

    cfg = LLMConfig(
        provider="deepseek",
        api_key="sk-unit",
        base_url="https://api.deepseek.com/v1",
        model="deepseek-chat",
        use_vision=False,
    )
    llm = UnifiedLLMClient()

    async def _run_normal() -> list[dict[str, Any]]:
        collected: list[dict[str, Any]] = []
        async for ev in llm.stream_text_with_usage(
            config=cfg,
            system_prompt="sys",
            user_prompt="usr",
        ):
            collected.append(ev)
        return collected

    collected = asyncio.run(_run_normal())
    assert collected[0] == {"type": "reasoning", "text": "先思考"}
    assert collected[1] == {"type": "delta", "text": "正文A"}
    assert collected[2]["type"] == "done"
    assert collected[2]["usage"].total_tokens == 120
    assert closed_state["resp_closed"] == 1
    assert closed_state["client_closed"] == 1

    # Also verify cancellation raises AnalysisCancelledError and closes stream + client
    async def _run_cancel() -> None:
        seen = 0

        def _cancel_after_first() -> bool:
            return seen >= 1

        async for _ev in llm.stream_text_with_usage(
            config=cfg,
            system_prompt="sys",
            user_prompt="usr",
            cancel_check=_cancel_after_first,
        ):
            seen += 1

    with pytest.raises(AnalysisCancelledError):
        asyncio.run(_run_cancel())
    assert closed_state["resp_closed"] == 2
    assert closed_state["client_closed"] == 2
