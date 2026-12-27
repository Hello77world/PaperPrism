from __future__ import annotations

import re
from typing import Any

import httpx

from backend.schemas import ErrorDiagnostic


class AppDiagnosticError(Exception):
    """Structured HTTP error carrying both human-readable detail and ErrorDiagnostic metadata."""

    def __init__(self, status_code: int, diagnostic: ErrorDiagnostic) -> None:
        super().__init__(diagnostic.message)
        self.status_code = status_code
        self.diagnostic = diagnostic


def scrub_secrets(text: str, *secrets: str) -> str:
    cleaned = text or ""
    for sec in secrets:
        if sec and len(sec) >= 4 and sec in cleaned:
            cleaned = cleaned.replace(sec, "***")
    # Also mask common API key patterns (sk-..., AIza...) if accidentally echoed by upstream
    cleaned = re.sub(r"sk-[A-Za-z0-9_\-]{10,}", "sk-***", cleaned)
    cleaned = re.sub(r"AIza[A-Za-z0-9_\-]{12,}", "AIza***", cleaned)
    cleaned = re.sub(r"([?&]key=)[^&\s\"']+", r"\1***", cleaned)
    return cleaned


def diag_arxiv_invalid_id(url_or_id: str) -> AppDiagnosticError:
    return AppDiagnosticError(
        status_code=400,
        diagnostic=ErrorDiagnostic(
            code="arxiv_invalid_id",
            title="arXiv 链接或编号格式无效",
            message=f"无法识别有效的 arXiv ID 或链接：「{url_or_id}」。",
            causes=[
                "输入的内容缺少标准 arXiv 编号（如 1706.03762 或 2305.18290v2）。",
                "误粘贴了非 arXiv 网站链接（如 OpenReview、ACL Anthology 或网页标题）。",
            ],
            solutions=[
                "请输入纯编号（例如 1706.03762）或完整 arXiv 链接（https://arxiv.org/abs/1706.03762）。",
                "若论文来自其他站点，请先在浏览器下载 PDF 后直接拖入首页上传区。",
            ],
            retryable=False,
            action="upload_local",
        ),
    )


def diag_arxiv_download_failed(exc: Exception, url_or_id: str) -> AppDiagnosticError:
    raw = scrub_secrets(str(exc))
    low = raw.lower()
    if isinstance(exc, httpx.HTTPStatusError):
        code_num = exc.response.status_code
        if code_num == 404:
            return AppDiagnosticError(
                status_code=502,
                diagnostic=ErrorDiagnostic(
                    code="arxiv_download_failed",
                    title="未找到对应的 arXiv PDF",
                    message=f"arXiv 返回 HTTP 404，未找到「{url_or_id}」对应的 PDF 文件。",
                    causes=[
                        "arXiv 编号拼写有误或版本号不存在。",
                        "该条目仅提交了源码/撤稿，尚未生成可下载的 PDF。",
                    ],
                    solutions=[
                        "在浏览器中核对 arXiv 编号是否正确。",
                        "若您已有本地 PDF 文件，可直接拖拽上传解析。",
                    ],
                    retryable=False,
                    action="upload_local",
                ),
            )
        return AppDiagnosticError(
            status_code=502,
            diagnostic=ErrorDiagnostic(
                code="arxiv_download_failed",
                title="arXiv 论文下载失败",
                message=f"从 arXiv 下载 PDF 失败（HTTP {code_num}）。",
                causes=[
                    "arXiv 服务器临时繁忙或触发频率限制。",
                    "当前网络环境访问 arxiv.org 不稳定或代理异常。",
                ],
                solutions=[
                    "稍等数秒后点击重试。",
                    "或在浏览器手动下载该论文 PDF 后拖入首页上传区。",
                ],
                retryable=True,
                action="upload_local",
            ),
        )

    if isinstance(exc, httpx.TimeoutException) or "timeout" in low or "timed out" in low:
        return AppDiagnosticError(
            status_code=502,
            diagnostic=ErrorDiagnostic(
                code="arxiv_download_failed",
                title="arXiv 下载超时",
                message="连接 arxiv.org 下载 PDF 超时，未能获取论文文件。",
                causes=[
                    "当前网络直连 arxiv.org 较慢或需要配置系统代理。",
                    "目标论文 PDF 体积较大导致下载超过 60 秒。",
                ],
                solutions=[
                    "检查网络或代理状态后重试。",
                    "推荐在浏览器下载 PDF 后直接拖入本地上传区（解析更快且免二次下载）。",
                ],
                retryable=True,
                action="upload_local",
            ),
        )

    return AppDiagnosticError(
        status_code=502,
        diagnostic=ErrorDiagnostic(
            code="arxiv_download_failed",
            title="arXiv 论文下载失败",
            message=f"无法从 arXiv 获取有效 PDF：{raw}",
            causes=[
                "本地网络无法访问 arxiv.org，或代理/防火墙拦截了连接。",
                "该 arXiv 编号对应页面返回的不是有效 PDF（例如 HTML 错误页或人机验证）。",
            ],
            solutions=[
                "确认网络能正常打开 https://arxiv.org 后点击重试。",
                "直接将本地 PDF 文件拖入首页上传区继续精读。",
            ],
            retryable=True,
            action="upload_local",
        ),
    )


def diag_pdf_invalid_type(filename: str) -> AppDiagnosticError:
    return AppDiagnosticError(
        status_code=400,
        diagnostic=ErrorDiagnostic(
            code="pdf_invalid_type",
            title="文件格式不是有效的 PDF",
            message=f"文件「{filename}」不是有效的 PDF 文档（缺少 %PDF 文件头）。",
            causes=[
                "上传了非 PDF 格式文件（如 .docx、.html、图片或网页另存为文件）。",
                "下载的 PDF 文件为空文件或下载未完成。",
            ],
            solutions=[
                "请确认文件为完整的 .pdf 论文文档后重新拖入上传。",
                "如果是从 arXiv 链接另存为，请确保下载的是 /pdf/ 链接而非网页 HTML。",
            ],
            retryable=False,
            action="upload_local",
        ),
    )


def diag_pdf_encrypted(filename: str) -> AppDiagnosticError:
    return AppDiagnosticError(
        status_code=422,
        diagnostic=ErrorDiagnostic(
            code="pdf_encrypted",
            title="PDF 文件已加密受保护",
            message=f"文件「{filename}」设置了打开密码或受 DRM 权限加密，无法自动提取文本与坐标。",
            causes=[
                "该 PDF 来自受加密保护的期刊库或设置了阅读密码。",
            ],
            solutions=[
                "先在本地 PDF 阅读器中解除密码保护，或通过「打印为 PDF」导出无加密副本。",
                "将解密后的 PDF 重新拖入上传区。",
            ],
            retryable=False,
            action="upload_local",
        ),
    )


def diag_pdf_corrupted(filename: str, detail: str = "") -> AppDiagnosticError:
    safe_detail = scrub_secrets(detail)
    msg = f"PDF 文件「{filename}」解析失败，文件可能已损坏。"
    if safe_detail:
        msg += f"（{safe_detail}）"
    return AppDiagnosticError(
        status_code=422,
        diagnostic=ErrorDiagnostic(
            code="pdf_corrupted",
            title="PDF 文件已损坏或结构异常",
            message=msg,
            causes=[
                "PDF 下载中途中断导致文件不完整或交叉引用表损坏。",
                "文件使用了非标准压缩流或已损坏的页面对象。",
            ],
            solutions=[
                "重新从论文来源下载完整 PDF 文件后再次上传。",
                "可先用浏览器打开该 PDF 并「打印 -> 另存为 PDF」修复文件结构后再上传。",
            ],
            retryable=False,
            action="upload_local",
        ),
    )


def diag_pdf_empty_text() -> ErrorDiagnostic:
    return ErrorDiagnostic(
        code="pdf_empty_text",
        title="未提取到有效论文文本（疑似纯图片扫描版）",
        message="该 PDF 几乎不包含可提取的文本层，纯文本模式下无法生成可靠的架构图与坐标溯源。",
        causes=[
            "这是一份扫描版或纯图片转成的 PDF，未包含内嵌文字层。",
            "当前未开启多模态视觉解析模式（或使用了纯文本模型如 DeepSeek）。",
        ],
        solutions=[
            "点击右上角「模型设置」，切换到 Google Gemini 并开启「多模态视觉增强」后重试。",
            "或先使用 OCR 工具（如 MinerU / Acrobat OCR）为 PDF 添加文本层后再上传。",
        ],
        retryable=True,
        action="open_settings",
    )


def diag_missing_api_key(provider: str, message: str | None = None) -> ErrorDiagnostic:
    prov_label = {"gemini": "Gemini", "deepseek": "DeepSeek"}.get(provider.lower(), provider)
    return ErrorDiagnostic(
        code="missing_api_key",
        title=f"尚未配置 {prov_label} API Key",
        message=message or f"未检测到 {prov_label} API Key，请先填写 API Key 后再继续。",
        causes=[
            "浏览器模型设置中尚未填入对应厂商的 API Key。",
            "服务端 backend/.env 中也未配置对应的兜底环境变量 Key。",
        ],
        solutions=[
            "点击「打开模型设置」，填入您的 Gemini（Google AI Studio）或 DeepSeek API Key 并保存。",
            "如仅想先体验完整功能，可在首页点击「体验内置示例论文（免 API Key）」。",
        ],
        retryable=False,
        action="open_settings",
    )


def diagnose_llm_exception(
    exc: Exception,
    *,
    provider: str = "",
    model: str = "",
    api_key: str = "",
) -> tuple[int, ErrorDiagnostic]:
    """Classify any LLM/network/parse exception into an HTTP status code + structured ErrorDiagnostic."""
    raw_msg = scrub_secrets(str(exc), api_key)
    low = raw_msg.lower()
    status_code: int | None = getattr(exc, "status_code", None)
    if status_code is None and isinstance(exc, httpx.HTTPStatusError):
        status_code = exc.response.status_code

    err_type_name = type(exc).__name__

    # 1. Missing API key
    if err_type_name == "LLMConfigurationError":
        return 400, diag_missing_api_key(provider or "大模型", message=raw_msg)

    # 2. Insufficient balance / quota exhausted (402 or quota keywords)
    if status_code == 402 or any(
        tok in low
        for tok in (
            "insufficient balance",
            "insufficient_balance",
            "insufficient_quota",
            "credit balance is too low",
            "exceeded your current quota",
            "billing",
            "余额不足",
            "error code: 402",
        )
    ):
        return 402, ErrorDiagnostic(
            code="insufficient_balance",
            title="API 账户余额或额度不足",
            message=f"当前账户余额或可用配额不足，无法完成请求。（{raw_msg}）",
            causes=[
                "账户充值余额已耗尽，或免费额度已用完。",
                "所选高阶模型（如 Pro / Reasoner）超出当前套餐配额限制。",
            ],
            solutions=[
                "前往服务商控制台检查余额并充值，或在「模型设置」中点击刷新余额确认。",
                "可临时切换至性价比更高的模型（如 deepseek-chat 或 gemini-2.5-flash）。",
            ],
            retryable=False,
            action="open_settings",
        )

    # 3. Auth failed (401 / 403 / invalid key)
    if (
        err_type_name == "LLMAuthError"
        or status_code in (401, 403)
        or any(
            tok in low
            for tok in (
                "api_key_invalid",
                "invalid_api_key",
                "incorrect api key",
                "authentication failed",
                "unauthorized",
                "permission denied",
                "鉴权失败",
                "api key 无效",
                "error code: 401",
                "error code: 403",
            )
        )
    ):
        return 401, ErrorDiagnostic(
            code="auth_failed",
            title="API Key 鉴权失败或无权限",
            message=f"上游服务商拒绝了当前 API Key 或模型访问权限。（{raw_msg}）",
            causes=[
                "API Key 复制不完整、前后多了空格，或已被撤销/过期。",
                "选错了厂商与 Key 的对应关系（例如把 Gemini Key 填到了 DeepSeek 中）。",
                "当前 Key 没有访问所选模型或所在区域的权限。",
            ],
            solutions=[
                "打开「模型设置」，核对厂商选择并重新粘贴有效的 API Key。",
                "点击「获取模型列表」验证 Key 是否能正常鉴权。",
            ],
            retryable=False,
            action="open_settings",
        )

    # 4. Rate limit (429)
    if status_code == 429 or any(
        tok in low
        for tok in (
            "rate limit",
            "rate_limit",
            "too many requests",
            "resource_exhausted",
            "error code: 429",
            "quota exceeded",
        )
    ):
        return 429, ErrorDiagnostic(
            code="rate_limited",
            title="触发模型服务频率限制 (429)",
            message=f"请求过于频繁或触发免费层每分钟并发/TPM 限制。（{raw_msg}）",
            causes=[
                "短时间内连续发起了多次论文解析或架构图微调请求。",
                "Google AI Studio 免费层级对每分钟 Token/请求数有严格配额限制。",
            ],
            solutions=[
                "等待 15–30 秒后点击「重试」。",
                "长论文可尝试关闭「多模态视觉增强」降低单次 Token 消耗，或切换 DeepSeek 模型。",
            ],
            retryable=True,
            action="retry",
        )

    # 5. JSON parse / format truncation error
    if err_type_name == "LLMJsonParseError" or any(
        tok in low
        for tok in (
            "json 无法解析",
            "顶层 json 必须是对象",
            "模型返回内容为空",
            "jsondecodeerror",
        )
    ):
        return 502, ErrorDiagnostic(
            code="llm_json_parse_failed",
            title="模型输出格式异常或内容被截断",
            message=f"模型未能返回合法的结构化 JSON，解析已中止。（{raw_msg}）",
            causes=[
                "高思考强度下模型推理文本过长，导致最终 JSON 被最大输出长度截断。",
                "所选模型对严格 JSON Schema 的遵循能力不稳定，或输出了未闭合的公式字符。",
            ],
            solutions=[
                "直接点击「重试」（模型生成存在随机性，通常重试一次即可成功）。",
                "在「模型设置」中将「思考强度」调低至「中」或「低」，或切换至 gemini-2.5-flash / deepseek-chat。",
            ],
            retryable=True,
            action="retry",
        )

    # 6. Network / timeout / unreachable Base URL
    if (
        isinstance(exc, (httpx.TimeoutException, httpx.ConnectError, httpx.NetworkError))
        or any(
            tok in low
            for tok in (
                "timed out",
                "timeout",
                "超时",
                "connection error",
                "connecterror",
                "failed to establish",
                "name or service not known",
                "getaddrinfo failed",
                "connection refused",
                "proxy",
                "ssl",
                "tls",
                "eof occurred",
            )
        )
    ):
        is_gemini = provider.lower() == "gemini" or "googleapis.com" in low
        causes = [
            "网络连接不稳定、请求超过超时上限或自定义 Base URL 填写有误。",
        ]
        if is_gemini:
            causes.insert(0, "本地环境无法直连 Google API（generativelanguage.googleapis.com），可能需要开启系统代理。")
        solutions = [
            "检查网络连接及系统代理设置，或在「模型设置」中核对自定义 Base URL 是否可达。",
            "如果暂不方便配置代理，可在「模型设置」切换为 DeepSeek API（国内直连稳定）。",
        ]
        return 502, ErrorDiagnostic(
            code="network_or_timeout",
            title="连接大模型接口超时或网络不可达",
            message=f"无法稳定连接到 {provider or '大模型'} 接口（{model or '默认模型'}）。（{raw_msg}）",
            causes=causes,
            solutions=solutions,
            retryable=True,
            action="open_settings",
        )

    # 7. Generic fallback
    return 502, ErrorDiagnostic(
        code="analysis_failed",
        title="论文解析过程发生异常",
        message=raw_msg or "解析未能顺利完成，请稍后重试。",
        causes=[
            "上游大模型接口返回了临时错误或不支持当前模型名称。",
            "论文内容结构特殊或单次请求体积过大。",
        ],
        solutions=[
            "先点击「重试」确认是否为偶发波动。",
            "打开「模型设置」点击「获取模型列表」，确认所选模型名称准确可用。",
        ],
        retryable=True,
        action="retry",
    )
