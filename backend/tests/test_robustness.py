from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pymupdf as fitz
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.pipeline import extractor
from backend.routers import papers as papers_router
from backend.routers.deps import _ActiveAnalysisTask, _active_analysis_tasks
from backend.services import llm_client
from backend.services.diagnostics import AppDiagnosticError
from backend.services.llm_client import (
    AnalysisCancelledError,
    LLMCallError,
    LLMConfig,
    LLMJsonParseError,
    TokenUsage,
    UnifiedLLMClient,
)
from backend.services.paper_importer import MAX_PDF_BYTES
from backend.storage import db


def _make_minimal_pdf(title: str = "Robustness Regression Paper") -> bytes:
    doc = fitz.open()
    try:
        page = doc.new_page(width=612, height=792)
        page.insert_text(fitz.Point(60, 72), title, fontsize=14, fontname="hebo")
        page.insert_textbox(
            fitz.Rect(60, 100, 540, 260),
            "Abstract. We study robust academic paper processing, cancellation safety, upload bounds, "
            "and bounded exponential backoff retries for transient LLM upstream failures.",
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
    _active_analysis_tasks.clear()
    db.init_db()
    with TestClient(app) as tc:
        yield tc
    _active_analysis_tasks.clear()


def test_delete_paper_cancels_active_analysis_task_and_stops_background_llm(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pdf_bytes = _make_minimal_pdf("Active Analysis Delete Target")
    up = client.post(
        "/api/papers/upload",
        files={"file": ("active_delete.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]

    stage1_entered = asyncio.Event()
    cancel_observed = asyncio.Event()
    llm_calls = 0

    class BlockingLLM:
        async def complete_json_with_usage(
            self,
            *,
            cancel_check: Any = None,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            nonlocal llm_calls
            llm_calls += 1
            stage1_entered.set()
            for _ in range(100):
                if cancel_check is not None:
                    res = cancel_check()
                    cancelled = await res if asyncio.iscoroutine(res) else bool(res)
                    if cancelled:
                        cancel_observed.set()
                        raise AnalysisCancelledError("deleted while analyzing")
                await asyncio.sleep(0.01)
            raise AssertionError("Expected cancel_check to become True after DELETE /api/papers/{id}")

    monkeypatch.setattr(extractor, "default_llm_client", BlockingLLM())

    async def _run_scenario() -> None:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as ac:

            async def _stream_analyze() -> None:
                async with ac.stream(
                    "POST",
                    f"/api/papers/{paper_id}/analyze",
                    headers={
                        "X-LLM-Provider": "deepseek",
                        "X-LLM-Api-Key": "sk-test-delete-cancel",
                        "X-LLM-Model": "deepseek-chat",
                    },
                    json={"language": "zh", "force": True},
                ) as resp:
                    assert resp.status_code == 200
                    async for _chunk in resp.aiter_text():
                        pass

            analyze_task = asyncio.create_task(_stream_analyze())
            await asyncio.wait_for(stage1_entered.wait(), timeout=2.0)

            active_task = _active_analysis_tasks.get(paper_id)
            assert active_task is not None
            assert not active_task.cancel_event.is_set()

            del_resp = await ac.delete(f"/api/papers/{paper_id}")
            assert del_resp.status_code == 200
            assert del_resp.json() == {"deleted": True, "id": paper_id}
            assert active_task.cancel_event.is_set()
            assert paper_id not in _active_analysis_tasks

            await asyncio.wait_for(cancel_observed.wait(), timeout=2.0)
            await asyncio.wait_for(analyze_task, timeout=2.0)

            # Paper remains deleted and no further LLM stages ran
            assert llm_calls == 1
            get_resp = await ac.get(f"/api/papers/{paper_id}")
            assert get_resp.status_code == 404
            tasks_resp = await ac.get("/api/papers/tasks")
            assert tasks_resp.status_code == 200
            assert all(t["paper_id"] != paper_id for t in tasks_resp.json())

    asyncio.run(_run_scenario())


def test_delete_paper_cleans_up_registered_task_even_without_stream(client: TestClient) -> None:
    pdf_bytes = _make_minimal_pdf("Registered Task Delete Target")
    up = client.post(
        "/api/papers/upload",
        files={"file": ("registered.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    paper_id = up.json()["id"]

    task_state = _ActiveAnalysisTask(paper_id=paper_id, title="Registered Task Delete Target")
    _active_analysis_tasks[paper_id] = task_state

    del_resp = client.delete(f"/api/papers/{paper_id}")
    assert del_resp.status_code == 200
    assert task_state.cancel_event.is_set()
    assert paper_id not in _active_analysis_tasks


def test_upload_paper_chunked_read_and_size_limit(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert papers_router.MAX_UPLOAD_FILE_BYTES == MAX_PDF_BYTES

    # Verify _read_upload_file_chunked stops reading immediately after limit without consuming full payload
    class FakeLargeUpload:
        def __init__(self, chunk_size: int, total_chunks: int) -> None:
            self.chunk_size = chunk_size
            self.remaining_chunks = total_chunks
            self.read_calls = 0

        async def read(self, size: int = -1) -> bytes:
            assert size > 0, "Expected chunked read with explicit chunk size"
            self.read_calls += 1
            if self.remaining_chunks <= 0:
                return b""
            self.remaining_chunks -= 1
            return b"A" * min(size, self.chunk_size)

    fake_upload = FakeLargeUpload(chunk_size=1024, total_chunks=100)
    with pytest.raises(AppDiagnosticError) as exc_info:
        asyncio.run(
            papers_router._read_upload_file_chunked(
                fake_upload,  # type: ignore[arg-type]
                filename="huge.pdf",
                max_file_bytes=2500,
                chunk_size=1024,
            )
        )
    assert exc_info.value.status_code == 413
    assert exc_info.value.diagnostic.code == "upload_file_too_large"
    # Stopped on the 3rd chunk (3072 > 2500), never reading the remaining 97 chunks
    assert fake_upload.read_calls == 3

    # Verify HTTP endpoint returns structured AppDiagnosticError on single-file limit breach
    monkeypatch.setattr(papers_router, "MAX_UPLOAD_FILE_BYTES", 2048)
    monkeypatch.setattr(papers_router, "UPLOAD_READ_CHUNK_BYTES", 512)
    oversized_resp = client.post(
        "/api/papers/upload",
        files={"file": ("too_big.pdf", b"%PDF-1.4\n" + b"0" * 4096, "application/pdf")},
    )
    assert oversized_resp.status_code == 413
    body = oversized_resp.json()
    assert body["error"]["code"] == "upload_file_too_large"
    assert "too_big.pdf" in body["detail"]


def test_upload_papers_batch_limits(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. File count limit
    monkeypatch.setattr(papers_router, "MAX_BATCH_UPLOAD_FILES", 2)
    too_many = client.post(
        "/api/papers/upload-batch",
        files=[
            ("files", ("a.pdf", b"%PDF-1.4 a", "application/pdf")),
            ("files", ("b.pdf", b"%PDF-1.4 b", "application/pdf")),
            ("files", ("c.pdf", b"%PDF-1.4 c", "application/pdf")),
        ],
    )
    assert too_many.status_code == 400
    assert too_many.json()["error"]["code"] == "upload_batch_too_many_files"

    # 2. Single-file size limit inside batch
    monkeypatch.setattr(papers_router, "MAX_BATCH_UPLOAD_FILES", 10)
    monkeypatch.setattr(papers_router, "MAX_UPLOAD_FILE_BYTES", 2048)
    monkeypatch.setattr(papers_router, "MAX_BATCH_UPLOAD_TOTAL_BYTES", 10000)
    monkeypatch.setattr(papers_router, "UPLOAD_READ_CHUNK_BYTES", 512)
    single_too_big = client.post(
        "/api/papers/upload-batch",
        files=[
            ("files", ("ok.pdf", b"%PDF-1.4\n" + b"1" * 500, "application/pdf")),
            ("files", ("giant.pdf", b"%PDF-1.4\n" + b"2" * 3000, "application/pdf")),
        ],
    )
    assert single_too_big.status_code == 413
    assert single_too_big.json()["error"]["code"] == "upload_file_too_large"

    # 3. Cumulative batch total size limit
    monkeypatch.setattr(papers_router, "MAX_UPLOAD_FILE_BYTES", 2048)
    monkeypatch.setattr(papers_router, "MAX_BATCH_UPLOAD_TOTAL_BYTES", 3000)
    batch_too_big = client.post(
        "/api/papers/upload-batch",
        files=[
            ("files", ("p1.pdf", b"%PDF-1.4\n" + b"1" * 1800, "application/pdf")),
            ("files", ("p2.pdf", b"%PDF-1.4\n" + b"2" * 1800, "application/pdf")),
        ],
    )
    assert batch_too_big.status_code == 413
    assert batch_too_big.json()["error"]["code"] == "upload_batch_too_large"


class _FakeStatusError(RuntimeError):
    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code


def _make_non_stream_completion(content: str) -> Any:
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=content))],
        usage=SimpleNamespace(prompt_tokens=10, completion_tokens=5, total_tokens=15),
    )


def _make_llm_cfg() -> LLMConfig:
    return LLMConfig(
        provider="deepseek",
        api_key="sk-test-retry-secret",
        base_url="https://api.deepseek.com/v1",
        model="deepseek-chat",
        use_vision=False,
    )


@pytest.mark.parametrize(
    "transient_exc",
    [
        _FakeStatusError(429, "Too Many Requests"),
        _FakeStatusError(502, "Bad Gateway"),
        _FakeStatusError(503, "Service Unavailable"),
        _FakeStatusError(504, "Gateway Timeout"),
        ConnectionResetError("Connection reset by peer"),
    ],
)
def test_llm_client_retries_transient_errors_with_exponential_backoff(
    monkeypatch: pytest.MonkeyPatch,
    transient_exc: Exception,
) -> None:
    attempts = 0
    sleep_delays: list[float] = []

    async def fake_sleep(delay_sec: float, cancel_check: Any) -> None:
        sleep_delays.append(delay_sec)
        if await llm_client._is_cancelled(cancel_check):
            raise AnalysisCancelledError("cancelled")

    class FakeCompletions:
        async def create(self, **kwargs: Any) -> Any:
            nonlocal attempts
            attempts += 1
            if attempts <= 2:
                raise transient_exc
            return _make_non_stream_completion('{"ok": true}')

    class FakeOpenAIClient:
        def __init__(self) -> None:
            self.chat = SimpleNamespace(completions=FakeCompletions())

        async def close(self) -> None:
            return None

    monkeypatch.setattr(llm_client, "_LLM_RETRY_BASE_DELAY_SEC", 0.5)
    monkeypatch.setattr(llm_client, "_sleep_with_cancel", fake_sleep)
    monkeypatch.setattr(llm_client, "create_openai_client", lambda cfg: FakeOpenAIClient())

    client_obj = UnifiedLLMClient()
    parsed, usage = asyncio.run(
        client_obj.complete_json_with_usage(
            config=_make_llm_cfg(),
            system_prompt="sys",
            user_prompt="usr",
        )
    )
    assert parsed == {"ok": True}
    assert usage.total_tokens == 15
    assert attempts == 3
    assert sleep_delays == [0.5, 1.0]


def test_llm_client_stops_after_max_two_retries(monkeypatch: pytest.MonkeyPatch) -> None:
    attempts = 0
    sleep_delays: list[float] = []

    async def fake_sleep(delay_sec: float, cancel_check: Any) -> None:
        sleep_delays.append(delay_sec)

    class Always503Completions:
        async def create(self, **kwargs: Any) -> Any:
            nonlocal attempts
            attempts += 1
            raise _FakeStatusError(503, "Service Unavailable")

    class FakeOpenAIClient:
        def __init__(self) -> None:
            self.chat = SimpleNamespace(completions=Always503Completions())

        async def close(self) -> None:
            return None

    monkeypatch.setattr(llm_client, "_LLM_RETRY_BASE_DELAY_SEC", 0.25)
    monkeypatch.setattr(llm_client, "_sleep_with_cancel", fake_sleep)
    monkeypatch.setattr(llm_client, "create_openai_client", lambda cfg: FakeOpenAIClient())

    with pytest.raises(LLMCallError) as exc_info:
        asyncio.run(
            UnifiedLLMClient().complete_json_with_usage(
                config=_make_llm_cfg(),
                system_prompt="sys",
                user_prompt="usr",
            )
        )
    assert exc_info.value.status_code == 503
    assert attempts == 3  # 1 initial + 2 retries
    assert sleep_delays == [0.25, 0.5]


@pytest.mark.parametrize(
    "status_code,message",
    [
        (400, "Invalid request payload"),
        (401, "Incorrect API key"),
        (403, "Permission denied"),
        (404, "Model not found"),
    ],
)
def test_llm_client_does_not_retry_non_retryable_http_errors(
    monkeypatch: pytest.MonkeyPatch,
    status_code: int,
    message: str,
) -> None:
    attempts = 0
    sleep_called = False

    async def fake_sleep(delay_sec: float, cancel_check: Any) -> None:
        nonlocal sleep_called
        sleep_called = True

    class NonRetryableCompletions:
        async def create(self, **kwargs: Any) -> Any:
            nonlocal attempts
            attempts += 1
            raise _FakeStatusError(status_code, message)

    class FakeOpenAIClient:
        def __init__(self) -> None:
            self.chat = SimpleNamespace(completions=NonRetryableCompletions())

        async def close(self) -> None:
            return None

    monkeypatch.setattr(llm_client, "_sleep_with_cancel", fake_sleep)
    monkeypatch.setattr(llm_client, "create_openai_client", lambda cfg: FakeOpenAIClient())

    with pytest.raises(LLMCallError) as exc_info:
        asyncio.run(
            UnifiedLLMClient().complete_json_with_usage(
                config=_make_llm_cfg(),
                system_prompt="sys",
                user_prompt="usr",
            )
        )
    assert exc_info.value.status_code == status_code
    assert not sleep_called
    # For 401/403/404 there is no param fallback either -> strictly 1 call
    if status_code in (401, 403, 404):
        assert attempts == 1


def test_llm_client_does_not_retry_json_parse_error(monkeypatch: pytest.MonkeyPatch) -> None:
    attempts = 0
    sleep_called = False

    async def fake_sleep(delay_sec: float, cancel_check: Any) -> None:
        nonlocal sleep_called
        sleep_called = True

    class MalformedJsonCompletions:
        async def create(self, **kwargs: Any) -> Any:
            nonlocal attempts
            attempts += 1
            return _make_non_stream_completion("this is not valid json {{{")

    class FakeOpenAIClient:
        def __init__(self) -> None:
            self.chat = SimpleNamespace(completions=MalformedJsonCompletions())

        async def close(self) -> None:
            return None

    monkeypatch.setattr(llm_client, "_sleep_with_cancel", fake_sleep)
    monkeypatch.setattr(llm_client, "create_openai_client", lambda cfg: FakeOpenAIClient())

    with pytest.raises(LLMJsonParseError):
        asyncio.run(
            UnifiedLLMClient().complete_json_with_usage(
                config=_make_llm_cfg(),
                system_prompt="sys",
                user_prompt="usr",
            )
        )
    assert attempts == 1
    assert not sleep_called


def test_llm_client_retry_honors_cancel_check_during_backoff(monkeypatch: pytest.MonkeyPatch) -> None:
    attempts = 0
    cancelled = False

    class FakeCompletions:
        async def create(self, **kwargs: Any) -> Any:
            nonlocal attempts, cancelled
            attempts += 1
            # Simulate client cancelling immediately after the first transient 503
            cancelled = True
            raise _FakeStatusError(503, "Service Unavailable")

    class FakeOpenAIClient:
        def __init__(self) -> None:
            self.chat = SimpleNamespace(completions=FakeCompletions())

        async def close(self) -> None:
            return None

    monkeypatch.setattr(llm_client, "_LLM_RETRY_BASE_DELAY_SEC", 0.5)
    monkeypatch.setattr(llm_client, "_LLM_RETRY_CANCEL_POLL_SEC", 0.01)
    monkeypatch.setattr(llm_client, "create_openai_client", lambda cfg: FakeOpenAIClient())

    with pytest.raises(AnalysisCancelledError):
        asyncio.run(
            UnifiedLLMClient().complete_json_with_usage(
                config=_make_llm_cfg(),
                system_prompt="sys",
                user_prompt="usr",
                cancel_check=lambda: cancelled,
            )
        )
    assert attempts == 1


def test_llm_stream_text_retries_transient_error_on_open(monkeypatch: pytest.MonkeyPatch) -> None:
    attempts = 0
    sleep_delays: list[float] = []

    async def fake_sleep(delay_sec: float, cancel_check: Any) -> None:
        sleep_delays.append(delay_sec)

    class StreamRetryCompletions:
        async def create(self, **kwargs: Any) -> Any:
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise ConnectionResetError("peer reset connection")
            return _make_non_stream_completion("Recovered stream answer")

    class FakeOpenAIClient:
        def __init__(self) -> None:
            self.chat = SimpleNamespace(completions=StreamRetryCompletions())

        async def close(self) -> None:
            return None

    monkeypatch.setattr(llm_client, "_LLM_RETRY_BASE_DELAY_SEC", 0.3)
    monkeypatch.setattr(llm_client, "_sleep_with_cancel", fake_sleep)
    monkeypatch.setattr(llm_client, "create_openai_client", lambda cfg: FakeOpenAIClient())

    async def _collect() -> list[dict[str, Any]]:
        events: list[dict[str, Any]] = []
        async for ev in UnifiedLLMClient().stream_text_with_usage(
            config=_make_llm_cfg(),
            system_prompt="sys",
            user_prompt="usr",
        ):
            events.append(ev)
        return events

    events = asyncio.run(_collect())
    assert attempts == 2
    assert sleep_delays == [0.3]
    assert any(ev.get("type") == "delta" and ev.get("text") == "Recovered stream answer" for ev in events)
    assert events[-1]["type"] == "done"


def test_async_routes_do_not_block_event_loop_during_slow_db_calls(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import threading
    import time

    entered = threading.Event()
    release = threading.Event()
    original_search = db.search_papers

    def slow_search(*args: Any, **kwargs: Any) -> dict[str, Any]:
        entered.set()
        release.wait(timeout=2.0)
        return original_search(*args, **kwargs)

    monkeypatch.setattr(db, "search_papers", slow_search)

    async def _run() -> tuple[httpx.Response, httpx.Response, float]:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as ac:
            search_task = asyncio.create_task(ac.get("/api/search", params={"q": "test"}))
            # Wait until slow_search is actively executing in the worker threadpool
            for _ in range(100):
                if entered.is_set():
                    break
                await asyncio.sleep(0.01)
            assert entered.is_set(), "Expected /api/search to enter slow_search in worker thread"

            t0 = time.perf_counter()
            health_resp = await ac.get("/api/health")
            health_elapsed = time.perf_counter() - t0

            release.set()
            search_resp = await search_task
            return search_resp, health_resp, health_elapsed

    search_resp, health_resp, health_elapsed = asyncio.run(_run())
    assert search_resp.status_code == 200
    assert health_resp.status_code == 200
    assert health_elapsed < 0.5, f"Event loop appeared blocked during slow DB call ({health_elapsed:.3f}s)"
