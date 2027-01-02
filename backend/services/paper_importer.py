from __future__ import annotations

import asyncio
import inspect
import ipaddress
import re
import socket
from dataclasses import dataclass
from typing import Awaitable, Callable
from urllib.parse import quote, urljoin, urlparse

import httpx

from backend.runtime_paths import get_app_version
from backend.services.arxiv_service import (
    ArxivDownloadCancelledError,
    ArxivInvalidIdError,
    download_arxiv_pdf,
)
from backend.services.diagnostics import (
    AppDiagnosticError,
    diag_arxiv_download_failed,
    diag_arxiv_invalid_id,
    diag_doi_not_found,
    diag_doi_paywalled,
    diag_import_download_failed,
    diag_import_file_too_large,
    diag_import_invalid_input,
    diag_import_ssrf_blocked,
    diag_pdf_invalid_type,
)


MAX_PDF_BYTES = 80 * 1024 * 1024  # 80 MB
MAX_REDIRECTS = 5

_USER_AGENT = f"PaperPrism/{get_app_version()} (Academic Paper Reader; mailto:paperprism-local@example.invalid)"

_ARXIV_BARE_NEW_RE = re.compile(r"^\d{4}\.\d{4,5}(?:v\d+)?$", re.IGNORECASE)
_ARXIV_BARE_OLD_RE = re.compile(r"^[a-z\-]+(?:\.[A-Z]{2})?/\d{7}(?:v\d+)?$")
_ARXIV_PREFIX_RE = re.compile(r"^arxiv:\s*(.+)$", re.IGNORECASE)

_BIORXIV_DOI_RE = re.compile(r"(10\.1101/[^\s?#]+)", re.IGNORECASE)
_PMC_RE = re.compile(r"\b(PMC\d{4,})\b", re.IGNORECASE)
_PMID_URL_RE = re.compile(r"pubmed\.ncbi\.nlm\.nih\.gov/(\d{4,})", re.IGNORECASE)
_PMID_PREFIX_RE = re.compile(r"^pmid[:\s]+(\d{4,})$", re.IGNORECASE)
_DOI_RE = re.compile(r"^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)?(10\.\d{4,9}/[^\s?#]+)$", re.IGNORECASE)

_BLOCKED_HOSTNAMES = {
    "localhost",
    "localhost.localdomain",
    "ip6-localhost",
    "ip6-loopback",
    "metadata.google.internal",
    "metadata",
}


class ImportCancelledError(RuntimeError):
    """Raised when the client disconnects or cancels an in-flight online import."""


class _NotPdfResponseError(RuntimeError):
    """Internal signal that a remote HTTP 200 response did not contain PDF magic bytes."""


@dataclass(frozen=True)
class ImportedPaper:
    pdf_bytes: bytes
    filename: str
    source_type: str
    source_id: str
    source_url: str
    arxiv_id: str | None = None
    title_hint: str | None = None


async def _is_cancelled(cancel_check: Callable[[], Awaitable[bool] | bool] | None) -> bool:
    if cancel_check is None:
        return False
    res = cancel_check()
    if inspect.isawaitable(res):
        return bool(await res)
    return bool(res)


def _is_disallowed_ip(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str.split("%", 1)[0])
    except ValueError:
        return True
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def _resolve_host_ips(hostname: str) -> list[str]:
    infos = socket.getaddrinfo(hostname, None, type=socket.SOCK_STREAM)
    ips: list[str] = []
    for info in infos:
        sockaddr = info[4]
        if sockaddr and sockaddr[0] not in ips:
            ips.append(str(sockaddr[0]))
    return ips


def validate_public_http_url(url: str) -> str:
    """Validate that a URL is public http(s) and does not point to private/loopback/link-local targets."""
    parsed = urlparse((url or "").strip())
    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https"):
        raise diag_import_ssrf_blocked(url)

    hostname = (parsed.hostname or "").strip().lower().rstrip(".")
    if not hostname:
        raise diag_import_ssrf_blocked(url)

    if (
        hostname in _BLOCKED_HOSTNAMES
        or hostname.endswith(".localhost")
        or hostname.endswith(".local")
        or hostname.endswith(".internal")
    ):
        raise diag_import_ssrf_blocked(url)

    # Direct IP literal check (IPv4 / IPv6)
    try:
        ipaddress.ip_address(hostname.split("%", 1)[0])
        is_literal_ip = True
    except ValueError:
        is_literal_ip = False

    if is_literal_ip:
        if _is_disallowed_ip(hostname):
            raise diag_import_ssrf_blocked(url)
        return url.strip()

    # Resolve DNS and verify every returned IP is globally routable
    try:
        resolved_ips = _resolve_host_ips(hostname)
    except OSError as exc:
        raise diag_import_download_failed(exc, "在线链接", url) from exc

    if not resolved_ips or any(_is_disallowed_ip(ip) for ip in resolved_ips):
        raise diag_import_ssrf_blocked(url)

    return url.strip()


def _sanitize_filename(stem: str, fallback: str = "imported_paper") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._\-]+", "_", (stem or "").strip()).strip("._")
    if not cleaned:
        cleaned = fallback
    if len(cleaned) > 120:
        cleaned = cleaned[:120]
    if not cleaned.lower().endswith(".pdf"):
        cleaned += ".pdf"
    return cleaned


def _clean_biorxiv_doi(raw_doi: str) -> str:
    doi = raw_doi.strip().rstrip(".,;)")
    doi = re.sub(r"\.(?:full(?:\.pdf)?|abstract|pdf)$", "", doi, flags=re.IGNORECASE)
    return doi


def _extract_filename_from_url(url: str, fallback: str) -> str:
    parsed = urlparse(url)
    last_seg = parsed.path.rstrip("/").rsplit("/", 1)[-1]
    if last_seg and "." in last_seg:
        return _sanitize_filename(last_seg, fallback=fallback)
    return _sanitize_filename(fallback, fallback=fallback)


async def _safe_download_pdf(
    url: str,
    *,
    cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
    source_label: str = "在线链接",
    max_bytes: int = MAX_PDF_BYTES,
) -> tuple[bytes, str]:
    """Download PDF bytes from a validated public URL with manual SSRF-checked redirects and size/magic caps."""
    current_url = await asyncio.to_thread(validate_public_http_url, url)
    headers = {
        "User-Agent": _USER_AGENT,
        "Accept": "application/pdf,application/octet-stream;q=0.9,*/*;q=0.8",
    }

    async with httpx.AsyncClient(follow_redirects=False, timeout=60.0) as client:
        for _hop in range(MAX_REDIRECTS + 1):
            if await _is_cancelled(cancel_check):
                raise ImportCancelledError("已取消在线论文导入。")

            await asyncio.to_thread(validate_public_http_url, current_url)
            async with client.stream("GET", current_url, headers=headers) as resp:
                if resp.status_code in (301, 302, 303, 307, 308):
                    location = resp.headers.get("location")
                    if not location:
                        raise diag_import_download_failed(
                            RuntimeError(f"HTTP {resp.status_code} 缺少重定向地址"),
                            source_label,
                            current_url,
                        )
                    current_url = urljoin(current_url, location.strip())
                    continue

                resp.raise_for_status()

                content_length = resp.headers.get("content-length")
                if content_length and content_length.isdigit() and int(content_length) > max_bytes:
                    raise diag_import_file_too_large(current_url, max_mb=max_bytes // (1024 * 1024))

                chunks: list[bytes] = []
                total = 0
                async for chunk in resp.aiter_bytes(chunk_size=65536):
                    if await _is_cancelled(cancel_check):
                        raise ImportCancelledError("已取消在线论文导入。")
                    if not chunk:
                        continue
                    total += len(chunk)
                    if total > max_bytes:
                        raise diag_import_file_too_large(current_url, max_mb=max_bytes // (1024 * 1024))
                    chunks.append(chunk)

                content = b"".join(chunks)
                if not content or not content.lstrip().startswith(b"%PDF"):
                    raise _NotPdfResponseError("目标响应不是有效 PDF（缺少 %PDF 文件头）")
                return content, current_url

    raise diag_import_download_failed(
        RuntimeError("重定向次数过多"),
        source_label,
        url,
    )


async def _query_openalex_work(
    work_identifier: str,
    *,
    cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
) -> dict | None:
    """Query keyless OpenAlex API for open-access metadata without ever bypassing paywalls."""
    if await _is_cancelled(cancel_check):
        raise ImportCancelledError("已取消在线论文导入。")

    encoded = quote(work_identifier, safe=":/")
    api_url = f"https://api.openalex.org/works/{encoded}"
    await asyncio.to_thread(validate_public_http_url, api_url)

    async with httpx.AsyncClient(follow_redirects=True, timeout=25.0) as client:
        resp = await client.get(
            api_url,
            headers={"User-Agent": _USER_AGENT, "Accept": "application/json"},
        )
        if resp.status_code == 404:
            return None
        resp.raise_for_status()
        data = resp.json()
        return data if isinstance(data, dict) else None


def _extract_openalex_oa_pdf_candidates(work: dict) -> tuple[list[str], str | None, str | None]:
    """Extract only legitimate Open-Access PDF URLs from OpenAlex work payload."""
    title = str(work.get("display_name") or work.get("title") or "").strip() or None
    best = work.get("best_oa_location") if isinstance(work.get("best_oa_location"), dict) else {}
    primary = work.get("primary_location") if isinstance(work.get("primary_location"), dict) else {}
    landing_url = (
        str(best.get("landing_page_url") or primary.get("landing_page_url") or work.get("doi") or "").strip()
        or None
    )

    candidates: list[str] = []

    def add_url(u: object) -> None:
        s = str(u or "").strip()
        if s and s.lower().startswith(("http://", "https://")) and s not in candidates:
            candidates.append(s)

    add_url(best.get("pdf_url"))

    oa_info = work.get("open_access") if isinstance(work.get("open_access"), dict) else {}
    if oa_info.get("is_oa"):
        oa_url = str(oa_info.get("oa_url") or "").strip()
        if oa_url.lower().endswith(".pdf") or "/pdf" in oa_url.lower():
            add_url(oa_url)

    for loc in work.get("locations") or []:
        if isinstance(loc, dict) and loc.get("is_oa"):
            add_url(loc.get("pdf_url"))

    return candidates, title, landing_url


async def _import_from_arxiv(
    raw: str,
    *,
    cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
) -> ImportedPaper:
    sig = inspect.signature(download_arxiv_pdf)
    try:
        if "cancel_check" in sig.parameters:
            arxiv_id, pdf_bytes, filename = await download_arxiv_pdf(raw, cancel_check=cancel_check)
        else:
            arxiv_id, pdf_bytes, filename = await download_arxiv_pdf(raw)
    except ArxivDownloadCancelledError as exc:
        raise ImportCancelledError(str(exc)) from exc
    except ArxivInvalidIdError as exc:
        raise diag_arxiv_invalid_id(raw) from exc
    except Exception as exc:
        raise diag_arxiv_download_failed(exc, raw) from exc

    if len(pdf_bytes) > MAX_PDF_BYTES:
        raise diag_import_file_too_large(f"https://arxiv.org/pdf/{arxiv_id}.pdf")

    return ImportedPaper(
        pdf_bytes=pdf_bytes,
        filename=filename,
        source_type="arxiv",
        source_id=arxiv_id,
        source_url=f"https://arxiv.org/abs/{arxiv_id}",
        arxiv_id=arxiv_id,
    )


async def _import_from_biorxiv_or_medrxiv(
    raw: str,
    doi_with_opt_ver: str,
    *,
    preferred_host: str | None = None,
    cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
) -> ImportedPaper:
    clean_doi = _clean_biorxiv_doi(doi_with_opt_ver)
    has_version = bool(re.search(r"v\d+$", clean_doi, re.IGNORECASE))
    hosts = [preferred_host] if preferred_host else ["biorxiv", "medrxiv"]

    candidate_urls: list[tuple[str, str]] = []
    for host in hosts:
        base = f"https://www.{host}.org/content/{clean_doi}"
        if has_version:
            candidate_urls.append((host, f"{base}.full.pdf"))
        else:
            candidate_urls.append((host, f"{base}v1.full.pdf"))
            candidate_urls.append((host, f"{base}.full.pdf"))

    last_exc: Exception | None = None
    for host, pdf_url in candidate_urls:
        try:
            pdf_bytes, _final_url = await _safe_download_pdf(
                pdf_url,
                cancel_check=cancel_check,
                source_label="bioRxiv / medRxiv",
            )
            return ImportedPaper(
                pdf_bytes=pdf_bytes,
                filename=_sanitize_filename(f"{host}_{clean_doi}"),
                source_type=host,
                source_id=clean_doi,
                source_url=f"https://www.{host}.org/content/{clean_doi}",
            )
        except (ImportCancelledError, AppDiagnosticError):
            raise
        except Exception as exc:
            last_exc = exc

    # Fallback: query OpenAlex with bare DOI (without vN suffix) for OA PDF
    bare_doi = re.sub(r"v\d+$", "", clean_doi, flags=re.IGNORECASE)
    try:
        work = await _query_openalex_work(f"https://doi.org/{bare_doi}", cancel_check=cancel_check)
        if work:
            pdf_urls, title, landing = _extract_openalex_oa_pdf_candidates(work)
            for pdf_url in pdf_urls:
                try:
                    pdf_bytes, _ = await _safe_download_pdf(
                        pdf_url,
                        cancel_check=cancel_check,
                        source_label="bioRxiv / medRxiv",
                    )
                    src = preferred_host or "biorxiv"
                    return ImportedPaper(
                        pdf_bytes=pdf_bytes,
                        filename=_sanitize_filename(f"{src}_{clean_doi}"),
                        source_type=src,
                        source_id=clean_doi,
                        source_url=landing or f"https://doi.org/{bare_doi}",
                        title_hint=title,
                    )
                except (ImportCancelledError, AppDiagnosticError):
                    raise
                except Exception as exc:
                    last_exc = exc
    except (ImportCancelledError, AppDiagnosticError):
        raise
    except Exception:
        pass

    raise diag_import_download_failed(
        last_exc or RuntimeError("无法获取 bioRxiv / medRxiv PDF"),
        "bioRxiv / medRxiv",
        raw,
    )


async def _import_from_pubmed_or_pmc(
    raw: str,
    *,
    pmcid: str | None = None,
    pmid: str | None = None,
    cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
) -> ImportedPaper:
    if pmcid:
        pmcid = pmcid.upper()
        landing_url = f"https://pmc.ncbi.nlm.nih.gov/articles/{pmcid}/"
        candidate_urls = [
            f"https://pmc.ncbi.nlm.nih.gov/articles/{pmcid}/pdf/",
            f"https://europepmc.org/articles/{pmcid}?pdf=render",
        ]
        last_exc: Exception | None = None
        for pdf_url in candidate_urls:
            try:
                pdf_bytes, _ = await _safe_download_pdf(
                    pdf_url,
                    cancel_check=cancel_check,
                    source_label="PubMed Central (PMC)",
                )
                return ImportedPaper(
                    pdf_bytes=pdf_bytes,
                    filename=_sanitize_filename(pmcid),
                    source_type="pubmed",
                    source_id=pmcid,
                    source_url=landing_url,
                )
            except (ImportCancelledError, AppDiagnosticError):
                raise
            except Exception as exc:
                last_exc = exc

        # Fallback: OpenAlex lookup by PMCID
        try:
            work = await _query_openalex_work(f"pmcid:{pmcid}", cancel_check=cancel_check)
            if work:
                oa_urls, title, oa_landing = _extract_openalex_oa_pdf_candidates(work)
                for pdf_url in oa_urls:
                    try:
                        pdf_bytes, _ = await _safe_download_pdf(
                            pdf_url,
                            cancel_check=cancel_check,
                            source_label="PubMed Central (PMC)",
                        )
                        return ImportedPaper(
                            pdf_bytes=pdf_bytes,
                            filename=_sanitize_filename(pmcid),
                            source_type="pubmed",
                            source_id=pmcid,
                            source_url=oa_landing or landing_url,
                            title_hint=title,
                        )
                    except (ImportCancelledError, AppDiagnosticError):
                        raise
                    except Exception as exc:
                        last_exc = exc
        except (ImportCancelledError, AppDiagnosticError):
            raise
        except Exception:
            pass

        raise diag_import_download_failed(
            last_exc or RuntimeError(f"无法直接下载 {pmcid} 的开放 PDF"),
            "PubMed Central (PMC)",
            raw,
        )

    assert pmid is not None
    landing_url = f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/"
    try:
        work = await _query_openalex_work(f"pmid:{pmid}", cancel_check=cancel_check)
    except (ImportCancelledError, AppDiagnosticError):
        raise
    except Exception as exc:
        raise diag_import_download_failed(exc, "PubMed / OpenAlex", raw) from exc

    if work is None:
        raise diag_doi_not_found(f"PMID:{pmid}")

    oa_urls, title, oa_landing = _extract_openalex_oa_pdf_candidates(work)
    if not oa_urls:
        raise diag_doi_paywalled(f"PMID:{pmid}", title=title, landing_url=oa_landing or landing_url)

    last_exc = None
    for pdf_url in oa_urls:
        try:
            pdf_bytes, _ = await _safe_download_pdf(
                pdf_url,
                cancel_check=cancel_check,
                source_label="PubMed (Open Access)",
            )
            return ImportedPaper(
                pdf_bytes=pdf_bytes,
                filename=_sanitize_filename(f"PMID_{pmid}"),
                source_type="pubmed",
                source_id=f"PMID:{pmid}",
                source_url=landing_url,
                title_hint=title,
            )
        except (ImportCancelledError, AppDiagnosticError):
            raise
        except Exception as exc:
            last_exc = exc

    raise diag_doi_paywalled(f"PMID:{pmid}", title=title, landing_url=oa_landing or landing_url)


async def _import_from_doi(
    doi: str,
    *,
    cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
) -> ImportedPaper:
    clean_doi = doi.strip().rstrip(".,;)")
    try:
        work = await _query_openalex_work(f"https://doi.org/{clean_doi}", cancel_check=cancel_check)
    except (ImportCancelledError, AppDiagnosticError):
        raise
    except Exception as exc:
        raise diag_import_download_failed(exc, "DOI / OpenAlex", clean_doi) from exc

    if work is None:
        raise diag_doi_not_found(clean_doi)

    oa_urls, title, landing_url = _extract_openalex_oa_pdf_candidates(work)
    if not oa_urls:
        raise diag_doi_paywalled(
            clean_doi,
            title=title,
            landing_url=landing_url or f"https://doi.org/{clean_doi}",
        )

    for pdf_url in oa_urls:
        try:
            pdf_bytes, _ = await _safe_download_pdf(
                pdf_url,
                cancel_check=cancel_check,
                source_label="DOI 开放获取源",
            )
            return ImportedPaper(
                pdf_bytes=pdf_bytes,
                filename=_sanitize_filename(clean_doi),
                source_type="doi",
                source_id=clean_doi,
                source_url=f"https://doi.org/{clean_doi}",
                title_hint=title,
            )
        except (ImportCancelledError, AppDiagnosticError):
            raise
        except _NotPdfResponseError:
            # Publisher OA link returned HTML/paywall challenge -> try next candidate or report paywall
            continue
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code in (401, 403):
                continue
            continue
        except Exception:
            continue

    raise diag_doi_paywalled(
        clean_doi,
        title=title,
        landing_url=landing_url or f"https://doi.org/{clean_doi}",
    )


async def _import_from_direct_pdf_url(
    url: str,
    *,
    cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
) -> ImportedPaper:
    validated_url = await asyncio.to_thread(validate_public_http_url, url)
    try:
        pdf_bytes, final_url = await _safe_download_pdf(
            validated_url,
            cancel_check=cancel_check,
            source_label="直接 PDF 链接",
        )
    except (ImportCancelledError, AppDiagnosticError):
        raise
    except _NotPdfResponseError as exc:
        raise diag_pdf_invalid_type(_extract_filename_from_url(validated_url, "remote_document")) from exc
    except Exception as exc:
        raise diag_import_download_failed(exc, "直接 PDF 链接", validated_url) from exc

    return ImportedPaper(
        pdf_bytes=pdf_bytes,
        filename=_extract_filename_from_url(final_url, "imported_paper"),
        source_type="pdf_url",
        source_id=final_url,
        source_url=final_url,
    )


async def import_paper_from_url_or_id(
    url_or_id: str,
    *,
    cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
) -> ImportedPaper:
    """Auto-detect and safely import a paper PDF from arXiv, bioRxiv/medRxiv, PubMed/PMC, DOI (OpenAlex OA), or direct PDF URL."""
    raw = (url_or_id or "").strip()
    if len(raw) < 3:
        raise diag_import_invalid_input(raw)

    lower = raw.lower()

    # Block dangerous non-HTTP schemes immediately (file://, ftp://, etc.)
    if re.match(r"^[a-z][a-z0-9+\-.]*://", lower) and not lower.startswith(("http://", "https://")):
        raise diag_import_ssrf_blocked(raw)

    # 1. arXiv (URL, arXiv: prefix, or bare canonical ID)
    if "arxiv.org" in lower or _ARXIV_PREFIX_RE.match(raw):
        return await _import_from_arxiv(raw, cancel_check=cancel_check)
    cleaned_no_pdf = re.sub(r"\.pdf(?:\?.*)?$", "", raw, flags=re.IGNORECASE)
    if _ARXIV_BARE_NEW_RE.match(cleaned_no_pdf) or _ARXIV_BARE_OLD_RE.match(cleaned_no_pdf):
        return await _import_from_arxiv(raw, cancel_check=cancel_check)

    # 2. bioRxiv / medRxiv (URL or 10.1101/ DOI)
    if "biorxiv.org" in lower or "medrxiv.org" in lower:
        m_bio = _BIORXIV_DOI_RE.search(raw)
        if m_bio:
            host = "medrxiv" if "medrxiv.org" in lower else "biorxiv"
            return await _import_from_biorxiv_or_medrxiv(
                raw,
                m_bio.group(1),
                preferred_host=host,
                cancel_check=cancel_check,
            )
    m_doi_raw = _DOI_RE.match(raw)
    if m_doi_raw and m_doi_raw.group(1).lower().startswith("10.1101/"):
        return await _import_from_biorxiv_or_medrxiv(
            raw,
            m_doi_raw.group(1),
            preferred_host=None,
            cancel_check=cancel_check,
        )

    # 3. PubMed / PMC
    m_pmc = _PMC_RE.search(raw)
    if m_pmc and (
        raw.upper().startswith("PMC")
        or "ncbi.nlm.nih.gov" in lower
        or "europepmc.org" in lower
    ):
        return await _import_from_pubmed_or_pmc(raw, pmcid=m_pmc.group(1), cancel_check=cancel_check)

    m_pmid_url = _PMID_URL_RE.search(raw)
    if m_pmid_url:
        return await _import_from_pubmed_or_pmc(raw, pmid=m_pmid_url.group(1), cancel_check=cancel_check)

    m_pmid_prefix = _PMID_PREFIX_RE.match(raw)
    if m_pmid_prefix:
        return await _import_from_pubmed_or_pmc(raw, pmid=m_pmid_prefix.group(1), cancel_check=cancel_check)

    # 4. Standard DOI (via OpenAlex OA)
    if m_doi_raw:
        return await _import_from_doi(m_doi_raw.group(1), cancel_check=cancel_check)

    # 5. Direct HTTP(S) PDF URL (with SSRF protection)
    if lower.startswith(("http://", "https://")):
        return await _import_from_direct_pdf_url(raw, cancel_check=cancel_check)

    raise diag_import_invalid_input(raw)
