from __future__ import annotations

import inspect
import re
from typing import Awaitable, Callable

import httpx


_ARXIV_NEW_RE = re.compile(r"(\d{4}\.\d{4,5}(?:v\d+)?)")
_ARXIV_OLD_RE = re.compile(r"([a-z\-]+(?:\.[A-Z]{2})?/\d{7}(?:v\d+)?)")


class ArxivInvalidIdError(ValueError):
    """Raised when the user input cannot be parsed as an arXiv ID or URL."""


class ArxivDownloadError(RuntimeError):
    """Raised when downloading or validating the arXiv PDF fails."""


class ArxivDownloadCancelledError(RuntimeError):
    """Raised when the client disconnects/cancels an in-flight arXiv PDF download."""


async def _is_cancelled(cancel_check: Callable[[], Awaitable[bool] | bool] | None) -> bool:
    if cancel_check is None:
        return False
    res = cancel_check()
    if inspect.isawaitable(res):
        return bool(await res)
    return bool(res)


def extract_arxiv_id(url_or_id: str) -> str:
    """Extract canonical arXiv identifier from ID, abs URL, or pdf URL."""
    raw = (url_or_id or "").strip()
    raw = re.sub(r"\.pdf(?:\?.*)?$", "", raw, flags=re.IGNORECASE)

    m = _ARXIV_NEW_RE.search(raw)
    if m:
        return m.group(1)

    m_old = _ARXIV_OLD_RE.search(raw)
    if m_old:
        return m_old.group(1)

    raise ArxivInvalidIdError(
        f"无法识别有效的 arXiv ID 或链接: '{url_or_id}'。示例格式: 1706.03762 或 https://arxiv.org/abs/1706.03762"
    )


async def download_arxiv_pdf(
    url_or_id: str,
    *,
    cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
) -> tuple[str, bytes, str]:
    """Stream-download PDF bytes from arXiv while periodically checking client disconnect."""
    arxiv_id = extract_arxiv_id(url_or_id)
    if await _is_cancelled(cancel_check):
        raise ArxivDownloadCancelledError("已取消 arXiv 论文抓取。")

    pdf_url = f"https://arxiv.org/pdf/{arxiv_id}.pdf"
    headers = {
        "User-Agent": "PaperPrism-Research-Assistant/1.0 (https://arxiv.org)",
        "Accept": "application/pdf",
    }

    chunks: list[bytes] = []
    async with httpx.AsyncClient(follow_redirects=True, timeout=60.0) as client:
        async with client.stream("GET", pdf_url, headers=headers) as resp:
            resp.raise_for_status()
            async for chunk in resp.aiter_bytes(chunk_size=65536):
                if await _is_cancelled(cancel_check):
                    raise ArxivDownloadCancelledError("已取消 arXiv 论文抓取。")
                if chunk:
                    chunks.append(chunk)

    content = b"".join(chunks)
    if not content.startswith(b"%PDF"):
        raise ArxivDownloadError(
            f"arXiv 返回的内容不是有效 PDF（arXiv ID: {arxiv_id}），请确认该论文 ID 是否存在或已生成 PDF。"
        )

    safe_name = arxiv_id.replace("/", "_") + ".pdf"
    return arxiv_id, content, safe_name
