from __future__ import annotations

import asyncio
import re
import time
from datetime import datetime, timezone
from typing import Any

import httpx

from backend.runtime_paths import get_app_version
from backend.schemas import UpdateAssetItem, UpdateCheckResponse

GITHUB_OWNER = "Hello77world"
GITHUB_REPO = "PaperPrism"
GITHUB_LATEST_RELEASE_URL = (
    f"https://api.github.com/repos/{GITHUB_OWNER}/{GITHUB_REPO}/releases/latest"
)
GITHUB_RELEASES_PAGE_URL = f"https://github.com/{GITHUB_OWNER}/{GITHUB_REPO}/releases"

UPDATE_CACHE_TTL_SECONDS = 3600.0
RELEASE_NOTES_MAX_CHARS = 1500

_ASSET_SUFFIXES = (".exe", "-standalone.zip", ".msi", ".dmg", ".appimage", ".zip")
_SEMVER_RE = re.compile(
    r"^\s*[vV]?(?P<core>\d+(?:\.\d+){0,3})(?:-(?P<pre>[0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?\s*$"
)

_CACHE_LOCK = asyncio.Lock()
_cached_response: UpdateCheckResponse | None = None
_cached_at_mono: float = 0.0


def clear_update_cache() -> None:
    """Clear the in-memory update check cache (primarily for tests)."""
    global _cached_response, _cached_at_mono
    _cached_response = None
    _cached_at_mono = 0.0


def parse_semver(raw: str | None) -> tuple[tuple[int, int, int, int], bool, tuple[tuple[int, int | str], ...]] | None:
    """Parse a semantic version string like 'v1.5.1', '1.5.0', or '1.6.0-rc.1'.

    Returns ``(core_tuple, is_stable, prerelease_key)`` suitable for direct comparison,
    where stable releases sort higher than pre-releases with the same core version.
    """
    if not raw or not isinstance(raw, str):
        return None
    m = _SEMVER_RE.match(raw)
    if not m:
        return None
    parts = [int(p) for p in m.group("core").split(".")]
    while len(parts) < 4:
        parts.append(0)
    core = (parts[0], parts[1], parts[2], parts[3])
    pre_raw = m.group("pre")
    if not pre_raw:
        return (core, True, ())
    pre_tokens: list[tuple[int, int | str]] = []
    for tok in pre_raw.split("."):
        if tok.isdigit():
            pre_tokens.append((0, int(tok)))
        else:
            pre_tokens.append((1, tok.lower()))
    return (core, False, tuple(pre_tokens))


def normalize_version_str(raw: str | None) -> str:
    """Strip leading 'v'/'V' and whitespace from a release tag."""
    text = str(raw or "").strip()
    if text.startswith(("v", "V")) and len(text) > 1 and text[1].isdigit():
        return text[1:]
    return text


def is_newer_version(latest: str | None, current: str | None) -> bool:
    """Return True strictly when ``latest`` is a higher semantic version than ``current``."""
    parsed_latest = parse_semver(latest)
    parsed_current = parse_semver(current)
    if parsed_latest is None or parsed_current is None:
        return False
    return parsed_latest > parsed_current


def _truncate_release_notes(raw: str | None, max_chars: int = RELEASE_NOTES_MAX_CHARS) -> str:
    text = str(raw or "").replace("\r\n", "\n").strip()
    if len(text) <= max_chars:
        return text
    clipped = text[:max_chars].rstrip()
    return f"{clipped}\n..."


def _extract_release_assets(raw_assets: Any) -> list[UpdateAssetItem]:
    if not isinstance(raw_assets, list):
        return []
    matched: list[UpdateAssetItem] = []
    for item in raw_assets:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        url = str(item.get("browser_download_url") or "").strip()
        if not name or not url:
            continue
        lower = name.lower()
        if not any(lower.endswith(suffix) for suffix in _ASSET_SUFFIXES):
            continue
        raw_size = item.get("size")
        size = int(raw_size) if isinstance(raw_size, int) and raw_size >= 0 else 0
        matched.append(UpdateAssetItem(name=name, download_url=url, size=size))

    # Prefer Windows installer .exe and standalone .zip first
    def _asset_rank(asset: UpdateAssetItem) -> tuple[int, str]:
        lower = asset.name.lower()
        if lower.endswith(".exe"):
            return (0, lower)
        if lower.endswith("-standalone.zip"):
            return (1, lower)
        if lower.endswith(".zip"):
            return (2, lower)
        return (3, lower)

    matched.sort(key=_asset_rank)
    return matched[:6]


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


async def check_for_updates(force: bool = False) -> UpdateCheckResponse:
    """Query GitHub Releases API for the latest PaperPrism version with caching & safe fallback."""
    global _cached_response, _cached_at_mono

    current_version = get_app_version()
    now_mono = time.monotonic()

    if not force and _cached_response is not None:
        if (now_mono - _cached_at_mono) < UPDATE_CACHE_TTL_SECONDS:
            return _cached_response.model_copy(
                update={"current_version": current_version, "cached": True}
            )

    async with _CACHE_LOCK:
        now_mono = time.monotonic()
        if not force and _cached_response is not None:
            if (now_mono - _cached_at_mono) < UPDATE_CACHE_TTL_SECONDS:
                return _cached_response.model_copy(
                    update={"current_version": current_version, "cached": True}
                )

        checked_at = _utc_now_iso()
        headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": f"PaperPrism/{current_version} (+https://github.com/{GITHUB_OWNER}/{GITHUB_REPO})",
            "X-GitHub-Api-Version": "2022-11-28",
        }

        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(6.0, connect=4.0),
                follow_redirects=True,
                trust_env=True,
            ) as client:
                resp = await client.get(GITHUB_LATEST_RELEASE_URL, headers=headers)
        except (
            httpx.ConnectError,
            httpx.ConnectTimeout,
            httpx.ReadTimeout,
            httpx.WriteTimeout,
            httpx.PoolTimeout,
            httpx.NetworkError,
            OSError,
        ):
            return UpdateCheckResponse(
                status="offline",
                current_version=current_version,
                latest_version=None,
                has_update=False,
                release_url=GITHUB_RELEASES_PAGE_URL,
                checked_at=checked_at,
                message="当前离线或无法连接 GitHub，未能完成更新检查。",
                cached=False,
            )
        except Exception as exc:
            return UpdateCheckResponse(
                status="error",
                current_version=current_version,
                latest_version=None,
                has_update=False,
                release_url=GITHUB_RELEASES_PAGE_URL,
                checked_at=checked_at,
                message=f"更新检查请求异常：{exc}",
                cached=False,
            )

        if resp.status_code == 404:
            result = UpdateCheckResponse(
                status="ok",
                current_version=current_version,
                latest_version=current_version,
                has_update=False,
                release_url=GITHUB_RELEASES_PAGE_URL,
                checked_at=checked_at,
                message="远端暂未发布公开 Release，当前已是最新可用版本。",
                cached=False,
            )
            _cached_response = result
            _cached_at_mono = time.monotonic()
            return result

        if resp.status_code in (403, 429):
            return UpdateCheckResponse(
                status="error",
                current_version=current_version,
                latest_version=None,
                has_update=False,
                release_url=GITHUB_RELEASES_PAGE_URL,
                checked_at=checked_at,
                message="GitHub API 请求频率受限，请稍后再试或直接访问 Releases 页面查看。",
                cached=False,
            )

        if resp.status_code >= 400:
            return UpdateCheckResponse(
                status="error",
                current_version=current_version,
                latest_version=None,
                has_update=False,
                release_url=GITHUB_RELEASES_PAGE_URL,
                checked_at=checked_at,
                message=f"GitHub Releases 接口返回异常状态码 ({resp.status_code})。",
                cached=False,
            )

        try:
            payload = resp.json()
        except Exception:
            return UpdateCheckResponse(
                status="error",
                current_version=current_version,
                latest_version=None,
                has_update=False,
                release_url=GITHUB_RELEASES_PAGE_URL,
                checked_at=checked_at,
                message="无法解析 GitHub Releases 响应数据。",
                cached=False,
            )

        if not isinstance(payload, dict):
            return UpdateCheckResponse(
                status="error",
                current_version=current_version,
                latest_version=None,
                has_update=False,
                release_url=GITHUB_RELEASES_PAGE_URL,
                checked_at=checked_at,
                message="GitHub Releases 响应格式无效。",
                cached=False,
            )

        tag_raw = str(payload.get("tag_name") or "").strip()
        latest_version = normalize_version_str(tag_raw) or None
        has_update = is_newer_version(latest_version, current_version)
        release_name = str(payload.get("name") or tag_raw or "").strip()
        release_notes = _truncate_release_notes(payload.get("body"))
        release_url = str(payload.get("html_url") or GITHUB_RELEASES_PAGE_URL).strip()
        published_at = str(payload.get("published_at") or "").strip() or None
        assets = _extract_release_assets(payload.get("assets"))

        result = UpdateCheckResponse(
            status="ok",
            current_version=current_version,
            latest_version=latest_version,
            has_update=has_update,
            release_name=release_name,
            release_notes=release_notes,
            release_url=release_url,
            published_at=published_at,
            assets=assets,
            checked_at=checked_at,
            message=(
                f"发现新版本 v{latest_version}"
                if has_update and latest_version
                else "当前已是最新版本"
            ),
            cached=False,
        )
        _cached_response = result
        _cached_at_mono = time.monotonic()
        return result
