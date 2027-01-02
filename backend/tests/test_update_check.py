from __future__ import annotations

from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.services import update_checker
from backend.storage import db


@pytest.fixture(autouse=True)
def _reset_update_cache() -> None:
    update_checker.clear_update_cache()
    yield
    update_checker.clear_update_cache()


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("PAPER_APP_DATA_DIR", str(tmp_path / "data"))
    db.init_db()
    with TestClient(app) as tc:
        yield tc


def test_semver_comparison_handles_tags_and_prereleases() -> None:
    assert update_checker.is_newer_version("v1.5.1", "1.5.0") is True
    assert update_checker.is_newer_version("1.10.0", "1.9.9") is True
    assert update_checker.is_newer_version("2.0.0", "v1.9.9") is True
    assert update_checker.is_newer_version("1.5.0", "1.5.0") is False
    assert update_checker.is_newer_version("v1.5.0", "1.5.0") is False
    assert update_checker.is_newer_version("1.4.9", "1.5.0") is False
    assert update_checker.is_newer_version("1.5.1", "1.5.1-rc.1") is True
    assert update_checker.is_newer_version("1.5.1-rc.1", "1.5.1") is False
    assert update_checker.is_newer_version("1.5.1-rc.2", "1.5.1-rc.1") is True
    assert update_checker.is_newer_version("not-a-version", "1.5.0") is False
    assert update_checker.is_newer_version(None, "1.5.0") is False


def test_update_check_endpoint_detects_new_release_and_caches(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = 0

    def _mock_handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        assert "PaperPrism/" in request.headers.get("User-Agent", "")
        return httpx.Response(
            200,
            json={
                "tag_name": "v1.6.0",
                "name": "PaperPrism v1.6.0",
                "body": "新特性：" + ("优化体验 " * 500),
                "html_url": "https://github.com/Hello77world/PaperPrism/releases/tag/v1.6.0",
                "published_at": "2026-08-01T12:00:00Z",
                "assets": [
                    {
                        "name": "SHA256SUMS.txt",
                        "browser_download_url": "https://example.com/SHA256SUMS.txt",
                        "size": 128,
                    },
                    {
                        "name": "PaperPrism-v1.6.0-win64-standalone.zip",
                        "browser_download_url": "https://example.com/standalone.zip",
                        "size": 52_000_000,
                    },
                    {
                        "name": "PaperPrism-v1.6.0-win64-setup.exe",
                        "browser_download_url": "https://example.com/setup.exe",
                        "size": 48_000_000,
                    },
                ],
            },
        )

    transport = httpx.MockTransport(_mock_handler)
    real_async_client = httpx.AsyncClient

    def _patched_client(*args, **kwargs):
        kwargs["transport"] = transport
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(update_checker, "get_app_version", lambda: "1.5.0")
    monkeypatch.setattr(update_checker.httpx, "AsyncClient", _patched_client)

    r1 = client.get("/api/system/update-check")
    assert r1.status_code == 200
    data1 = r1.json()
    assert data1["status"] == "ok"
    assert data1["current_version"] == "1.5.0"
    assert data1["latest_version"] == "1.6.0"
    assert data1["has_update"] is True
    assert data1["cached"] is False
    assert data1["release_name"] == "PaperPrism v1.6.0"
    assert data1["release_notes"].endswith("...")
    assert len(data1["release_notes"]) <= update_checker.RELEASE_NOTES_MAX_CHARS + 10
    # .exe prioritized ahead of -standalone.zip, .txt filtered out
    assert [a["name"] for a in data1["assets"]] == [
        "PaperPrism-v1.6.0-win64-setup.exe",
        "PaperPrism-v1.6.0-win64-standalone.zip",
    ]
    assert calls == 1

    # Second call hits cache without triggering HTTP
    r2 = client.get("/api/system/update-check")
    assert r2.status_code == 200
    assert r2.json()["cached"] is True
    assert calls == 1

    # force=true bypasses cache
    r3 = client.get("/api/system/update-check?force=true")
    assert r3.status_code == 200
    assert r3.json()["cached"] is False
    assert calls == 2


def test_update_check_handles_offline_403_and_404_gracefully(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(update_checker, "get_app_version", lambda: "1.5.0")
    real_async_client = httpx.AsyncClient

    # 1. Offline / network error -> status="offline", HTTP 200 (never 500)
    def _offline_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("DNS failed", request=request)

    monkeypatch.setattr(
        update_checker.httpx,
        "AsyncClient",
        lambda *a, **kw: real_async_client(
            *a, **{**kw, "transport": httpx.MockTransport(_offline_handler)}
        ),
    )
    r = client.get("/api/system/update-check?force=true")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "offline"
    assert body["has_update"] is False
    assert body["current_version"] == "1.5.0"

    # 2. 403 rate limit -> status="error", HTTP 200
    monkeypatch.setattr(
        update_checker.httpx,
        "AsyncClient",
        lambda *a, **kw: real_async_client(
            *a,
            **{
                **kw,
                "transport": httpx.MockTransport(
                    lambda req: httpx.Response(403, json={"message": "rate limit"})
                ),
            },
        ),
    )
    r = client.get("/api/system/update-check?force=true")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "error"
    assert body["has_update"] is False

    # 3. 404 no release yet -> status="ok", has_update=False
    monkeypatch.setattr(
        update_checker.httpx,
        "AsyncClient",
        lambda *a, **kw: real_async_client(
            *a,
            **{
                **kw,
                "transport": httpx.MockTransport(
                    lambda req: httpx.Response(404, json={"message": "Not Found"})
                ),
            },
        ),
    )
    r = client.get("/api/system/update-check?force=true")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["has_update"] is False
    assert body["latest_version"] == "1.5.0"
