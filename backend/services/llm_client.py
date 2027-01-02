from __future__ import annotations

import asyncio
import inspect
import json
import logging
import re
import time
from dataclasses import dataclass
from typing import Any, AsyncIterator, Awaitable, Callable

import httpx
from openai import APIConnectionError, APITimeoutError, AsyncOpenAI

from backend.config import PROVIDER_DEFAULTS, get_env_api_key
from backend.schemas import (
    AccountBalanceResponse,
    BalanceInfo,
    ModelOption,
    ModelsListResponse,
    UsageStats,
)
from backend.services.diagnostics import scrub_sensitive_text


logger = logging.getLogger(__name__)

_CANONICAL_REASONING_EFFORTS = {
    "off",
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
}
_DEFAULT_REASONING_SENTINELS = {"", "default", "auto", "model_default", "unset"}
_GEMINI_DEFAULT_HOST = "generativelanguage.googleapis.com"


class LLMConfigurationError(ValueError):
    """Raised when required LLM credentials or settings are missing."""


class LLMAuthError(RuntimeError):
    """Raised when upstream API key is rejected (401/403)."""


class LLMCallError(RuntimeError):
    """Raised when upstream LLM call fails or returns unparseable output."""

    def __init__(self, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class LLMJsonParseError(LLMCallError):
    """Raised when LLM output is empty or cannot be parsed as structured JSON."""


class AnalysisCancelledError(RuntimeError):
    """Raised when the client disconnects or explicitly cancels an active streaming analysis."""


@dataclass(frozen=True)
class LLMConfig:
    provider: str
    api_key: str
    base_url: str
    model: str
    use_vision: bool
    reasoning_effort: str | None = None


@dataclass
class TokenUsage:
    prompt_tokens: int = 0
    completion_tokens: int = 0
    reasoning_tokens: int = 0
    cached_tokens: int = 0
    total_tokens: int = 0
    requested_reasoning_effort: str = ""
    actual_reasoning_effort: str = ""
    reasoning_fallback_reason: str | None = None
    vision_fallback_reason: str | None = None

    def add(self, other: "TokenUsage") -> None:
        self.prompt_tokens += other.prompt_tokens
        self.completion_tokens += other.completion_tokens
        self.reasoning_tokens += other.reasoning_tokens
        self.cached_tokens += other.cached_tokens
        self.total_tokens += other.total_tokens
        if other.requested_reasoning_effort and not self.requested_reasoning_effort:
            self.requested_reasoning_effort = other.requested_reasoning_effort
        if other.actual_reasoning_effort == "fallback_default":
            self.actual_reasoning_effort = "fallback_default"
            if other.reasoning_fallback_reason:
                self.reasoning_fallback_reason = other.reasoning_fallback_reason
        elif other.actual_reasoning_effort and self.actual_reasoning_effort != "fallback_default":
            if other.reasoning_fallback_reason and (
                not self.reasoning_fallback_reason
                or other.actual_reasoning_effort != other.requested_reasoning_effort
            ):
                self.actual_reasoning_effort = other.actual_reasoning_effort
                self.reasoning_fallback_reason = other.reasoning_fallback_reason
            elif not self.actual_reasoning_effort:
                self.actual_reasoning_effort = other.actual_reasoning_effort
                if other.reasoning_fallback_reason:
                    self.reasoning_fallback_reason = other.reasoning_fallback_reason
        if other.vision_fallback_reason and not self.vision_fallback_reason:
            self.vision_fallback_reason = other.vision_fallback_reason


def estimate_usage_stats(
    *,
    provider: str,
    model: str,
    usage: TokenUsage,
    duration_sec: float,
    requested_reasoning_effort: str | None = None,
) -> UsageStats:
    total = usage.total_tokens or (usage.prompt_tokens + usage.completion_tokens)
    req_effort = usage.requested_reasoning_effort or requested_reasoning_effort or "model_default"
    act_effort = usage.actual_reasoning_effort or "model_default"
    fallback_reason = usage.reasoning_fallback_reason
    pricing_note = "仅展示接口返回的精确 Token 统计"
    if usage.vision_fallback_reason:
        pricing_note = f"{usage.vision_fallback_reason}（{pricing_note}）"

    return UsageStats(
        provider=provider,
        model=model,
        prompt_tokens=usage.prompt_tokens,
        completion_tokens=usage.completion_tokens,
        reasoning_tokens=usage.reasoning_tokens,
        cached_tokens=usage.cached_tokens,
        total_tokens=total,
        estimated_cost_cny=None,
        estimated_cost_usd=None,
        pricing_note=pricing_note,
        duration_sec=round(max(0.0, duration_sec), 2),
        requested_reasoning_effort=req_effort,
        actual_reasoning_effort=act_effort,
        reasoning_fallback_reason=fallback_reason,
    )


def _extract_usage_from_obj(u: Any) -> TokenUsage:
    if u is None:
        return TokenUsage()

    prompt_tokens = int(getattr(u, "prompt_tokens", 0) or 0)
    completion_tokens = int(getattr(u, "completion_tokens", 0) or 0)
    total_tokens = int(getattr(u, "total_tokens", 0) or (prompt_tokens + completion_tokens))

    cached_tokens = int(getattr(u, "prompt_cache_hit_tokens", 0) or 0)
    prompt_details = getattr(u, "prompt_tokens_details", None)
    if prompt_details is not None:
        detail_cached = getattr(prompt_details, "cached_tokens", None)
        if detail_cached is None and isinstance(prompt_details, dict):
            detail_cached = prompt_details.get("cached_tokens")
        if detail_cached:
            cached_tokens = max(cached_tokens, int(detail_cached))

    reasoning_tokens = 0
    comp_details = getattr(u, "completion_tokens_details", None)
    if comp_details is not None:
        detail_reason = getattr(comp_details, "reasoning_tokens", None)
        if detail_reason is None and isinstance(comp_details, dict):
            detail_reason = comp_details.get("reasoning_tokens")
        if detail_reason:
            reasoning_tokens = int(detail_reason)

    return TokenUsage(
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        reasoning_tokens=reasoning_tokens,
        cached_tokens=cached_tokens,
        total_tokens=total_tokens,
    )


def _extract_usage_from_response(resp: Any) -> TokenUsage:
    return _extract_usage_from_obj(getattr(resp, "usage", None))


def _parse_bool_header(raw: str | None, default: bool) -> bool:
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _parse_reasoning_effort(raw: str | None) -> str | None:
    """Parse reasoning effort header/override.

    Returns None when unset or set to default/auto so no unsupported parameter is forced.
    Honors both standard presets (off/none/minimal/low/medium/high/xhigh/max) and arbitrary
    custom effort strings configured by the user.
    """
    if raw is None:
        return None
    cleaned = re.sub(r"[\r\n\t]+", "", str(raw)).strip()[:64]
    if not cleaned:
        return None
    lower = cleaned.lower()
    if lower in _DEFAULT_REASONING_SENTINELS:
        return None
    if lower in _CANONICAL_REASONING_EFFORTS:
        return lower
    return cleaned


def _resolve_provider(lower_headers: dict[str, str]) -> str:
    provider = (lower_headers.get("x-llm-provider") or "").strip().lower()
    if provider in PROVIDER_DEFAULTS:
        return provider
    if get_env_api_key("gemini"):
        return "gemini"
    if get_env_api_key("deepseek"):
        return "deepseek"
    return "gemini"


def _scrub_secret(text: str, secret: str) -> str:
    return scrub_sensitive_text(text, secret)


def resolve_llm_config(headers: dict[str, str]) -> LLMConfig:
    """Resolve BYOK headers with .env fallback. Never persists API keys."""
    lower_headers = {k.lower(): v for k, v in headers.items()}
    provider = _resolve_provider(lower_headers)
    defaults = PROVIDER_DEFAULTS[provider]

    api_key = (lower_headers.get("x-llm-api-key") or "").strip()
    if not api_key:
        api_key = get_env_api_key(provider)

    if not api_key:
        raise LLMConfigurationError(
            f"未配置 {provider} API Key。请在右上角「模型设置」中填写 API Key，或在 backend/.env 中配置对应环境变量。"
        )

    base_url = (lower_headers.get("x-llm-base-url") or "").strip() or str(defaults["base_url"])
    model = (lower_headers.get("x-llm-model") or "").strip() or str(defaults["model"])

    vision_cap = infer_model_supports_vision(provider, model)
    default_vision = vision_cap if vision_cap is not None else bool(defaults["use_vision"])
    use_vision = _parse_bool_header(lower_headers.get("x-llm-use-vision"), default_vision)
    # Only force-disable vision for known text-only official DeepSeek models (e.g. deepseek-chat / r1 / v3).
    # Multimodal DeepSeek models (deepseek-v4.1-flash, deepseek-v4*, deepseek-vl*) and unknown/custom models
    # honor the user's vision toggle (with runtime text-only auto-fallback if rejected upstream).
    if provider == "deepseek" and vision_cap is False:
        use_vision = False

    reasoning_effort = _parse_reasoning_effort(lower_headers.get("x-llm-reasoning-effort"))

    return LLMConfig(
        provider=provider,
        api_key=api_key,
        base_url=base_url,
        model=model,
        use_vision=use_vision,
        reasoning_effort=reasoning_effort,
    )


def _extract_vision_from_metadata(raw_item: dict[str, Any] | None) -> bool | None:
    """Inspect OpenAI-compatible / OpenRouter / provider /models metadata for explicit vision hints."""
    if not isinstance(raw_item, dict):
        return None

    for key in ("supports_vision", "vision", "multimodal", "image_input"):
        val = raw_item.get(key)
        if isinstance(val, bool):
            return val

    caps = raw_item.get("capabilities")
    if isinstance(caps, dict):
        for key in ("vision", "multimodal", "image", "image_input", "images"):
            val = caps.get(key)
            if isinstance(val, bool):
                return val

    modalities: list[str] = []
    for key in ("input_modalities", "modalities"):
        raw_mods = raw_item.get(key)
        if isinstance(raw_mods, list):
            modalities.extend(str(m).strip().lower() for m in raw_mods if m is not None)

    arch = raw_item.get("architecture")
    if isinstance(arch, dict):
        arch_in = arch.get("input_modalities")
        if isinstance(arch_in, list):
            modalities.extend(str(m).strip().lower() for m in arch_in if m is not None)
        modality_str = str(arch.get("modality") or "").strip().lower()
        if modality_str:
            in_part = modality_str.split("->", 1)[0]
            if any(tok in in_part for tok in ("image", "vision", "video", "multimodal")):
                return True
            if in_part == "text":
                return False

    if modalities:
        if any(m in {"image", "images", "vision", "video", "multimodal"} for m in modalities):
            return True
        if all(m == "text" for m in modalities):
            return False

    desc = str(raw_item.get("description") or "").strip().lower()
    if desc and any(tok in desc for tok in ("multimodal", "vision", "image input", "多模态", "视觉")):
        return True

    return None


def infer_model_supports_vision(
    provider: str,
    model_id: str,
    raw_item: dict[str, Any] | None = None,
) -> bool | None:
    """Infer model vision capability: True (supported), False (known text-only), None (unknown/custom)."""
    meta_hint = _extract_vision_from_metadata(raw_item)
    if meta_hint is not None:
        return meta_hint

    prov = (provider or "").strip().lower()
    low = (model_id or "").strip().lower()
    if not low:
        return True if prov == "gemini" else None

    # Non-chat / known non-vision utility models
    if any(tok in low for tok in ("embedding", "aqa", "whisper", "tts", "rerank", "bge-", "moderation")):
        return False

    # DeepSeek family (official API or custom OpenAI-compatible proxy)
    if prov == "deepseek" or "deepseek" in low or "janus" in low:
        # DeepSeek multimodal / V4 / V4.1 Flash / VL / Omni / Janus models support vision
        if (
            re.search(r"deepseek[-_/ ]?(v?4(\.\d+)?|flash|vl\d*|vision|omni)", low)
            or "janus" in low
            or ("deepseek" in low and any(tok in low for tok in ("v4", "vl", "vision", "omni", "multimodal")))
        ):
            return True
        # Known legacy text-only DeepSeek models
        if re.search(r"deepseek[-_/ ]?(chat|reasoner|r1|v3|v2|coder|math|llm)", low):
            return False
        # Unknown/new DeepSeek model ID -> allow user toggle with runtime auto-fallback
        return None

    # Gemini family
    if prov == "gemini" or "gemini" in low:
        return True

    # Known text-only models on OpenAI-compatible endpoints (check before broader prefixes)
    if any(
        tok in low
        for tok in (
            "gpt-3.5",
            "o1-mini",
            "o1-preview",
            "o3-mini",
            "codestral",
            "qwen-coder",
            "qwen2.5-coder",
            "qwen3-coder",
            "qwq",
            "text-davinci",
        )
    ):
        return False

    # Known vision-capable models across OpenAI-compatible endpoints
    if any(
        tok in low
        for tok in (
            "vision",
            "multimodal",
            "gpt-4o",
            "gpt-4.1",
            "gpt-4.5",
            "gpt-4-turbo",
            "gpt-5",
            "chatgpt-4o",
            "claude-3",
            "claude-4",
            "claude-sonnet-4",
            "claude-opus-4",
            "claude-haiku-4",
            "glm-4v",
            "glm-4.1v",
            "glm-4.5v",
            "glm-4.6v",
            "glm-4.7v",
            "glm-5v",
            "qwen-vl",
            "qwen2-vl",
            "qwen2.5-vl",
            "qwen3-vl",
            "kimi-vl",
            "kimi-k2.5",
            "-vl",
            "_vl",
            "qvq",
            "omni",
            "pixtral",
            "llava",
            "internvl",
            "minicpm-v",
            "llama-3.2-vision",
            "llama-4",
            "gemma-3",
            "mistral-small-3.1",
            "step-1v",
            "yi-vision",
            "doubao-vision",
            "doubao-1.5-vision",
            "o4",
        )
    ) or re.search(r"(^|[/-])(o1|o3)([-.\b]|$)", low):
        return True

    return None


def _infer_gemini_capabilities(model_id: str, raw_item: dict[str, Any]) -> tuple[bool, bool]:
    low = model_id.lower()
    supports_vision = bool(infer_model_supports_vision("gemini", model_id, raw_item) is True)
    supports_thinking = (
        bool(raw_item.get("thinking"))
        or ("2.5" in low)
        or ("gemini-3" in low)
        or ("thinking" in low)
        or ("reason" in low)
    )
    return supports_vision, supports_thinking


def _infer_openai_compatible_capabilities(
    provider: str,
    model_id: str,
    raw_item: dict[str, Any] | None = None,
) -> tuple[bool, bool]:
    low = model_id.lower()
    supports_vision = bool(infer_model_supports_vision(provider, model_id, raw_item) is True)

    if provider == "deepseek":
        supports_thinking = any(
            tok in low for tok in ("reasoner", "r1", "thinking", "flash", "chat", "v3", "v4")
        )
        return supports_vision, supports_thinking

    supports_thinking = any(
        tok in low
        for tok in (
            "reasoner",
            "r1",
            "thinking",
            "glm-4.5",
            "glm-4.6",
            "glm-4.7",
            "glm-5",
            "glm-z1",
            "qwen3",
            "qwq",
            "qvq",
            "kimi-k2",
            "deepseek",
            "o1",
            "o3",
            "o4",
            "gpt-5",
            "2.5",
            "gemini-3",
            "claude-3-7",
            "claude-4",
        )
    )
    return supports_vision, supports_thinking


def _sort_models(provider: str, models: list[ModelOption]) -> list[ModelOption]:
    if provider == "gemini":
        def gemini_rank(m: ModelOption) -> tuple[int, str]:
            low = m.id.lower()
            if "2.5-flash" in low and "lite" not in low and "preview" not in low:
                return (0, low)
            if "2.5-pro" in low and "preview" not in low:
                return (1, low)
            if "gemini-3" in low:
                return (2, low)
            if "2.5" in low:
                return (3, low)
            if "2.0" in low:
                return (4, low)
            return (5, low)
        return sorted(models, key=gemini_rank)

    if provider == "deepseek":
        def ds_rank(m: ModelOption) -> tuple[int, str]:
            low = m.id.lower()
            if "v4" in low and "flash" in low:
                return (0, low)
            if low in ("deepseek-chat", "deepseek-flash") or "v4" in low:
                return (1, low)
            if low == "deepseek-reasoner":
                return (2, low)
            return (3, low)
        return sorted(models, key=ds_rank)

    return sorted(models, key=lambda m: m.id.lower())


async def fetch_available_models(headers: dict[str, str]) -> ModelsListResponse:
    """Fetch live available models from Gemini native API or OpenAI-compatible /models endpoint."""
    lower_headers = {k.lower(): v for k, v in headers.items()}
    provider = _resolve_provider(lower_headers)
    defaults = PROVIDER_DEFAULTS[provider]

    api_key = (lower_headers.get("x-llm-api-key") or "").strip()
    if not api_key:
        api_key = get_env_api_key(provider)
    if not api_key:
        raise LLMConfigurationError(
            f"未配置 {provider} API Key，请先填入 API Key 或在 backend/.env 中配置后再拉取模型列表。"
        )

    custom_base_url = (lower_headers.get("x-llm-base-url") or "").strip()
    base_url = custom_base_url or str(defaults["base_url"])

    use_gemini_native = provider == "gemini" and (
        not custom_base_url or _GEMINI_DEFAULT_HOST in custom_base_url.lower()
    )

    try:
        async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
            if use_gemini_native:
                resp = await client.get(
                    "https://generativelanguage.googleapis.com/v1beta/models",
                    params={"pageSize": 100},
                    headers={"x-goog-api-key": api_key},
                )
            else:
                models_url = f"{base_url.rstrip('/')}/models"
                resp = await client.get(
                    models_url,
                    headers={"Authorization": f"Bearer {api_key}"},
                )

            if resp.status_code in (401, 403):
                raise LLMAuthError(f"API Key 鉴权失败（HTTP {resp.status_code}），请检查 Key 是否正确或有效。")
            if resp.status_code == 400 and use_gemini_native:
                body_text = resp.text.lower()
                if "api key" in body_text or "api_key_invalid" in body_text:
                    raise LLMAuthError("Gemini API Key 无效（API_KEY_INVALID），请检查后重试。")
            resp.raise_for_status()
            payload = resp.json()
    except (LLMConfigurationError, LLMAuthError):
        raise
    except httpx.TimeoutException as exc:
        raise LLMCallError(f"拉取 {provider} 模型列表超时，请检查网络连接或代理设置。") from exc
    except httpx.HTTPStatusError as exc:
        detail = _scrub_secret(str(exc.response.text[:200]), api_key)
        raise LLMCallError(
            f"拉取 {provider} 模型列表失败（HTTP {exc.response.status_code}）：{detail}",
            status_code=exc.response.status_code,
        ) from exc
    except Exception as exc:
        detail = _scrub_secret(str(exc), api_key)
        raise LLMCallError(f"拉取 {provider} 模型列表失败：{detail}") from exc

    options: list[ModelOption] = []
    seen_ids: set[str] = set()

    if use_gemini_native:
        raw_models = payload.get("models") if isinstance(payload, dict) else []
        for item in raw_models or []:
            if not isinstance(item, dict):
                continue
            methods = item.get("supportedGenerationMethods") or []
            if "generateContent" not in methods:
                continue
            raw_name = str(item.get("name") or "").strip()
            model_id = raw_name[len("models/"):] if raw_name.startswith("models/") else raw_name
            if not model_id or model_id in seen_ids:
                continue
            seen_ids.add(model_id)
            supports_vision, supports_thinking = _infer_gemini_capabilities(model_id, item)
            options.append(
                ModelOption(
                    id=model_id,
                    display_name=str(item.get("displayName") or model_id).strip(),
                    description=str(item.get("description") or "").strip(),
                    supports_vision=supports_vision,
                    supports_thinking=supports_thinking,
                )
            )
    else:
        raw_data = payload.get("data") if isinstance(payload, dict) else (payload if isinstance(payload, list) else [])
        for item in raw_data or []:
            if not isinstance(item, dict):
                continue
            model_id = str(item.get("id") or "").strip()
            if not model_id or model_id in seen_ids:
                continue
            seen_ids.add(model_id)
            display_name = str(item.get("display_name") or item.get("name") or model_id).strip()
            desc = str(item.get("description") or "").strip()
            if not desc and item.get("owned_by"):
                desc = f"Provider: {item['owned_by']}"
            supports_vision, supports_thinking = _infer_openai_compatible_capabilities(
                provider,
                model_id,
                raw_item=item,
            )
            options.append(
                ModelOption(
                    id=model_id,
                    display_name=display_name,
                    description=desc,
                    supports_vision=supports_vision,
                    supports_thinking=supports_thinking,
                )
            )

    sorted_options = _sort_models(provider, options)
    return ModelsListResponse(provider=provider, models=sorted_options, source="live")


async def fetch_account_balance(headers: dict[str, str]) -> AccountBalanceResponse:
    """Query live account balance for supported providers (DeepSeek, OpenRouter) or gracefully explain unsupported ones."""
    lower_headers = {k.lower(): v for k, v in headers.items()}
    provider = _resolve_provider(lower_headers)
    defaults = PROVIDER_DEFAULTS[provider]

    api_key = (lower_headers.get("x-llm-api-key") or "").strip()
    if not api_key:
        api_key = get_env_api_key(provider)
    if not api_key:
        raise LLMConfigurationError(
            f"未配置 {provider} API Key，请先填写 API Key 或在 backend/.env 中配置后再查询余额。"
        )

    base_url = ((lower_headers.get("x-llm-base-url") or "").strip() or str(defaults["base_url"])).lower()
    is_deepseek = provider == "deepseek" or ("deepseek.com" in base_url)
    is_openrouter = "openrouter.ai" in base_url

    if not is_deepseek and not is_openrouter:
        return AccountBalanceResponse(
            supported=False,
            provider=provider,
            is_available=None,
            balances=[],
            message="该服务商暂未开放 API 余额查询接口（Gemini 请在 Google AI Studio / Cloud 控制台查看），但每次解析仍会自动统计 Token 消耗与预估费用。",
        )

    try:
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
            if is_deepseek:
                resp = await client.get(
                    "https://api.deepseek.com/user/balance",
                    headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"},
                )
                if resp.status_code in (401, 403):
                    raise LLMAuthError(f"DeepSeek API Key 无效或无权访问（HTTP {resp.status_code}）。")
                resp.raise_for_status()
                payload = resp.json()

                balances = [
                    BalanceInfo(
                        currency=str(b.get("currency") or "CNY"),
                        total_balance=str(b.get("total_balance") or "0.00"),
                        granted_balance=str(b.get("granted_balance") or "0.00"),
                        topped_up_balance=str(b.get("topped_up_balance") or "0.00"),
                    )
                    for b in (payload.get("balance_infos") or [])
                    if isinstance(b, dict)
                ]
                return AccountBalanceResponse(
                    supported=True,
                    provider="deepseek",
                    is_available=bool(payload.get("is_available", False)),
                    balances=balances,
                    message="已获取 DeepSeek 实时余额",
                )

            resp = await client.get(
                "https://openrouter.ai/api/v1/credits",
                headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"},
            )
            if resp.status_code in (401, 403):
                raise LLMAuthError(f"OpenRouter API Key 无效或无权访问（HTTP {resp.status_code}）。")
            resp.raise_for_status()
            payload = resp.json()
            data = payload.get("data") if isinstance(payload, dict) else {}
            if not isinstance(data, dict):
                data = {}
            total_credits = float(data.get("total_credits") or 0.0)
            total_usage = float(data.get("total_usage") or 0.0)
            remaining = max(0.0, total_credits - total_usage)

            return AccountBalanceResponse(
                supported=True,
                provider="openrouter",
                is_available=remaining > 0.0,
                balances=[
                    BalanceInfo(
                        currency="USD",
                        total_balance=f"{remaining:.4f}",
                        granted_balance="0.00",
                        topped_up_balance=f"{total_credits:.4f}",
                    )
                ],
                message="已获取 OpenRouter 实时余额",
            )
    except (LLMConfigurationError, LLMAuthError):
        raise
    except httpx.TimeoutException as exc:
        raise LLMCallError("查询账户余额超时，请检查网络连接。") from exc
    except httpx.HTTPStatusError as exc:
        detail = _scrub_secret(str(exc.response.text[:200]), api_key)
        raise LLMCallError(
            f"查询账户余额失败（HTTP {exc.response.status_code}）：{detail}",
            status_code=exc.response.status_code,
        ) from exc
    except Exception as exc:
        detail = _scrub_secret(str(exc), api_key)
        raise LLMCallError(f"查询账户余额失败：{detail}") from exc


def strip_json_fences(raw_text: str) -> str:
    """Clean markdown code fences and reasoning <think> blocks from LLM responses."""
    text = (raw_text or "").strip()
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL | re.IGNORECASE).strip()

    fence_match = re.search(r"```(?:json)?\s*(.*?)```", text, flags=re.DOTALL | re.IGNORECASE)
    if fence_match:
        text = fence_match.group(1).strip()

    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end != -1 and end > start:
        text = text[start : end + 1]
    return text.strip()


_LATEX_COLLIDING_COMMANDS = (
    # b-commands (collide with JSON \b backspace)
    "begin|beta|bar|bm|bf|biggm|biggl|biggr|bigg|bigm|bigl|bigr|big|binom|bot|boxed|bullet|bmod|boldsymbol|bowtie|breve|"
    "bigcap|bigcup|bigodot|bigoplus|bigotimes|bigsqcup|biguplus|bigvee|bigwedge|because|backsimeq|backsim|between|bmatrix|"
    # f-commands (collide with JSON \f form-feed)
    "frac|forall|flat|fbox|frown|footnotesize|"
    # n-commands (collide with JSON \n newline; exclude bare 'ne'/'ni' to avoid breaking \ne.g. / \ni.e.)
    "nabla|neq|nu|norm|notin|not|neg|nless|ngtr|nleq|ngeq|nsubseteq|nsupseteq|nparallel|nmid|natural|nwarrow|nearrow|"
    # r-commands (collide with JSON \r carriage return)
    "rho|rightleftharpoons|rightrightarrows|rightleftarrows|rightharpoonup|rightharpoondown|rightarrow|right|"
    "rangle|rceil|rfloor|rm|rank|ref|rvert|rVert|rbrace|rbrack|restriction|rhd|"
    # t-commands (collide with JSON \t tab)
    "textnormal|textbf|textit|textrm|texttt|textsf|textsc|textup|textsl|text|theta|tau|times|tilde|"
    "triangledown|triangleleft|triangleright|triangleq|triangle|tfrac|therefore|thickapprox|thicksim|tbinom|tanh|tan|top|to|tr|tiny"
)
_LATEX_NON_JSON_ESCAPE_RE = re.compile(r'(?<!\\)((?:\\\\)*)\\(?!(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))')
_LATEX_COLLIDING_CMD_RE = re.compile(rf'(?<!\\)((?:\\\\)*)\\({_LATEX_COLLIDING_COMMANDS})(?![A-Za-z])')


def _repair_latex_backslashes(text: str) -> str:
    """Escape bare single-escaped LaTeX backslashes inside JSON strings BEFORE json.loads().

    Preserves legitimate JSON escapes (\\n, \\t, \\r, \\\", \\\\, \\uXXXX) and already
    double-escaped LaTeX (\\\\frac, \\\\beta) while rescuing bare commands such as
    \\frac, \\begin, \\beta, \\theta, \\bm, \\neq, \\to, \\rho, \\right, \\text, \\alpha, \\mathbbm.
    """
    repaired = _LATEX_NON_JSON_ESCAPE_RE.sub(r"\1\\\\", text)
    repaired = _LATEX_COLLIDING_CMD_RE.sub(r"\1\\\\\2", repaired)
    return repaired


def parse_json_lenient(raw_text: str) -> dict[str, Any]:
    cleaned = strip_json_fences(raw_text)
    repaired_pre = _repair_latex_backslashes(cleaned)
    try:
        data = json.loads(repaired_pre)
    except json.JSONDecodeError as first_exc:
        repaired_fallback = re.sub(r",\s*([}\]])", r"\1", repaired_pre)
        try:
            data = json.loads(repaired_fallback)
        except json.JSONDecodeError:
            try:
                data = json.loads(re.sub(r",\s*([}\]])", r"\1", cleaned))
            except json.JSONDecodeError:
                raise LLMJsonParseError(f"模型返回的 JSON 无法解析: {first_exc}") from first_exc

    if not isinstance(data, dict):
        raise LLMJsonParseError("模型返回的顶层 JSON 必须是对象 (object)。")
    return data


def _is_glm_target(config: LLMConfig) -> bool:
    return ("bigmodel.cn" in config.base_url.lower()) or config.model.lower().startswith("glm-")


@dataclass(frozen=True)
class _ThinkingCandidate:
    extra_kwargs: dict[str, Any]
    actual_effort: str
    fallback_reason: str | None = None


def _build_thinking_candidates(config: LLMConfig) -> list[_ThinkingCandidate]:
    """Build ordered thinking parameter attempts for GLM, Gemini, DeepSeek, and custom endpoints."""
    effort = config.reasoning_effort
    model = config.model
    is_reasoner = "reasoner" in model.lower() or "r1" in model.lower()

    if effort is None:
        return [_ThinkingCandidate(extra_kwargs={}, actual_effort="model_default", fallback_reason=None)]

    effort_lower = effort.lower()

    # 1. Zhipu GLM (GLM-4.5 / 4.6 / 4.7 / 5 / Z1 on bigmodel.cn or compatible)
    if _is_glm_target(config):
        if effort_lower in ("off", "none"):
            return [
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "disabled"}}},
                    actual_effort=effort,
                    fallback_reason=None,
                ),
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}, "reasoning_effort": "low"},
                    actual_effort="low",
                    fallback_reason=f"模型 {model} 不支持关闭思考（thinking=disabled），已自动降级为低思考强度（low）。",
                ),
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}},
                    actual_effort="fallback_default",
                    fallback_reason=f"模型 {model} 不支持关闭思考或自定义思考强度，已按模型默认思考模式执行。",
                ),
                _ThinkingCandidate(
                    extra_kwargs={},
                    actual_effort="fallback_default",
                    fallback_reason=f"模型 {model} 不支持思考控制参数，已自动降级为该模型默认模式。",
                ),
            ]
        if effort_lower == "low":
            return [
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}, "reasoning_effort": "low"},
                    actual_effort="low",
                    fallback_reason=None,
                ),
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}},
                    actual_effort="fallback_default",
                    fallback_reason=f"模型 {model} 不支持 reasoning_effort=low 细粒度档位，已开启默认思考模式执行。",
                ),
                _ThinkingCandidate(
                    extra_kwargs={},
                    actual_effort="fallback_default",
                    fallback_reason=f"模型 {model} 不支持自定义思考强度参数，已自动降级为该模型默认模式。",
                ),
            ]
        if effort_lower == "medium":
            return [
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}, "reasoning_effort": "medium"},
                    actual_effort="medium",
                    fallback_reason=None,
                ),
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}, "reasoning_effort": "low"},
                    actual_effort="low",
                    fallback_reason=f"模型 {model} 官方仅支持 low / high / max 思考档位（不支持 medium），已自动调整为 low 档位以兼顾速度（如需更高思考深度可选择「高」）。",
                ),
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}, "reasoning_effort": "high"},
                    actual_effort="high",
                    fallback_reason=f"模型 {model} 不支持 medium/low 思考档位，已自动兼容调整为 high 档位。",
                ),
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}},
                    actual_effort="fallback_default",
                    fallback_reason=f"模型 {model} 不支持自定义思考档位，已按默认开启思考模式执行。",
                ),
                _ThinkingCandidate(
                    extra_kwargs={},
                    actual_effort="fallback_default",
                    fallback_reason=f"模型 {model} 不支持自定义思考参数，已自动降级为该模型默认模式。",
                ),
            ]
        if effort_lower == "high":
            return [
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}, "reasoning_effort": "high"},
                    actual_effort="high",
                    fallback_reason=None,
                ),
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}, "reasoning_effort": "max"},
                    actual_effort="high",
                    fallback_reason=f"模型 {model} 已自动映射高思考档位为原生 max 档位执行。",
                ),
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}},
                    actual_effort="fallback_default",
                    fallback_reason=f"模型 {model} 不支持 reasoning_effort=high，已按默认深度思考模式执行。",
                ),
                _ThinkingCandidate(
                    extra_kwargs={},
                    actual_effort="fallback_default",
                    fallback_reason=f"模型 {model} 不支持自定义思考参数，已自动降级为该模型默认模式。",
                ),
            ]
        # Custom / extended efforts for GLM (e.g. minimal, xhigh, max, or user-defined string)
        glm_candidates: list[_ThinkingCandidate] = [
            _ThinkingCandidate(
                extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}, "reasoning_effort": effort},
                actual_effort=effort,
                fallback_reason=None,
            )
        ]
        if effort_lower == "xhigh":
            glm_candidates.append(
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}, "reasoning_effort": "max"},
                    actual_effort="max",
                    fallback_reason=f"模型 {model} 不支持 reasoning_effort=xhigh，已自动映射为原生 max 档位执行。",
                )
            )
        if effort_lower in ("xhigh", "max"):
            glm_candidates.append(
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}, "reasoning_effort": "high"},
                    actual_effort="high",
                    fallback_reason=f"模型 {model} 不支持 reasoning_effort={effort}，已自动降级为 high 档位执行。",
                )
            )
        if effort_lower == "minimal":
            glm_candidates.append(
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}, "reasoning_effort": "low"},
                    actual_effort="low",
                    fallback_reason=f"模型 {model} 不支持 reasoning_effort=minimal，已自动调整为 low 档位执行。",
                )
            )
        glm_candidates.extend(
            [
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}},
                    actual_effort="fallback_default",
                    fallback_reason=f"模型 {model} 不支持自定义思考档位 reasoning_effort={effort}，已开启模型默认思考模式执行。",
                ),
                _ThinkingCandidate(
                    extra_kwargs={},
                    actual_effort="fallback_default",
                    fallback_reason=f"模型 {model} 不支持自定义思考参数（reasoning_effort={effort}），已自动降级为该模型默认模式。",
                ),
            ]
        )
        return glm_candidates

    # 2. Google Gemini (OpenAI-compatible endpoint)
    if config.provider == "gemini":
        mapped = "none" if effort_lower == "off" else effort
        gm_candidates: list[_ThinkingCandidate] = [
            _ThinkingCandidate(
                extra_kwargs={"reasoning_effort": mapped},
                actual_effort=effort,
                fallback_reason=None,
            )
        ]
        if effort_lower in ("xhigh", "max"):
            gm_candidates.append(
                _ThinkingCandidate(
                    extra_kwargs={"reasoning_effort": "high"},
                    actual_effort="high",
                    fallback_reason=f"模型 {model} 不支持 reasoning_effort={effort}，已自动降级为 high 档位执行。",
                )
            )
        elif effort_lower == "minimal":
            gm_candidates.append(
                _ThinkingCandidate(
                    extra_kwargs={"reasoning_effort": "low"},
                    actual_effort="low",
                    fallback_reason=f"模型 {model} 不支持 reasoning_effort=minimal，已自动调整为 low 档位执行。",
                )
            )
        gm_candidates.append(
            _ThinkingCandidate(
                extra_kwargs={},
                actual_effort="fallback_default",
                fallback_reason=f"模型 {model} 不支持自定义思考强度参数（reasoning_effort={effort}），后端已自动降级为该模型默认模式。",
            )
        )
        return gm_candidates

    # 3. DeepSeek API
    if config.provider == "deepseek":
        if effort_lower in ("off", "none"):
            if is_reasoner:
                return [
                    _ThinkingCandidate(
                        extra_kwargs={},
                        actual_effort="model_default",
                        fallback_reason=f"模型 {model} 为常开推理模型，不支持关闭思考，已按该模型默认推理模式执行。",
                    )
                ]
            return [
                _ThinkingCandidate(
                    extra_kwargs={"extra_body": {"thinking": {"type": "disabled"}}},
                    actual_effort=effort,
                    fallback_reason=None,
                ),
                _ThinkingCandidate(
                    extra_kwargs={},
                    actual_effort=effort,
                    fallback_reason=None,
                ),
            ]
        return [
            _ThinkingCandidate(
                extra_kwargs={"reasoning_effort": effort},
                actual_effort=effort,
                fallback_reason=None,
            ),
            _ThinkingCandidate(
                extra_kwargs={"extra_body": {"thinking": {"type": "enabled"}}},
                actual_effort="model_default",
                fallback_reason=f"模型 {model} 不支持细粒度 reasoning_effort={effort}，已通过 thinking=enabled 开启模型默认思考。",
            ),
            _ThinkingCandidate(
                extra_kwargs={},
                actual_effort="fallback_default",
                fallback_reason=f"模型 {model} 不支持自定义思考强度参数（reasoning_effort={effort}），后端已自动降级为该模型默认模式。",
            ),
        ]

    # 4. Generic OpenAI-compatible endpoints (honors exact preset or custom effort string!)
    if effort_lower == "off":
        return [_ThinkingCandidate(extra_kwargs={}, actual_effort="off", fallback_reason=None)]
    return [
        _ThinkingCandidate(
            extra_kwargs={"reasoning_effort": effort},
            actual_effort=effort,
            fallback_reason=None,
        ),
        _ThinkingCandidate(
            extra_kwargs={},
            actual_effort="fallback_default",
            fallback_reason=f"模型 {model} 不支持自定义思考强度参数（reasoning_effort={effort}），后端已自动降级为该模型默认模式。",
        ),
    ]


def _is_vision_unsupported_error(exc: Exception) -> bool:
    """Detect upstream 400/422 errors indicating that the target model rejects image_url / multimodal inputs."""
    status_code = getattr(exc, "status_code", None)
    if status_code is not None and status_code not in (400, 422):
        return False
    msg = str(exc).lower()
    return any(
        tok in msg
        for tok in (
            "image_url",
            "image input",
            "image is not supported",
            "images are not supported",
            "does not support image",
            "does not support vision",
            "does not support multimodal",
            "vision is not supported",
            "vision not supported",
            "not a vision model",
            "multimodal",
            "unknown variant `image_url`",
            "expected a string",
            "content must be a string",
            "invalid type: sequence, expected a string",
            "chatcompletionrequestcontent",
            "unsupported content type",
            "cannot read image",
        )
    )


def _is_bad_request_error(exc: Exception) -> bool:
    status_code = getattr(exc, "status_code", None)
    if status_code in (400, 422):
        return True
    msg = str(exc).lower()
    return any(
        tok in msg
        for tok in (
            "reasoning_effort",
            "reasoning effort",
            "thinking",
            "stream_options",
            "response_format",
            "temperature",
            "unsupported parameter",
            "unknown field",
            "invalid_request_error",
            "unrecognized request argument",
            "extra_forbidden",
            "invalid value",
            "not a valid",
            "error code: 400",
            "error code: 422",
        )
    ) or _is_vision_unsupported_error(exc)


_LLM_TRANSIENT_MAX_RETRIES = 2
_LLM_RETRY_BASE_DELAY_SEC = 0.8
_LLM_RETRY_CANCEL_POLL_SEC = 0.1
_RETRYABLE_HTTP_STATUS_CODES: frozenset[int] = frozenset({429, 502, 503, 504})
_NON_RETRYABLE_HTTP_STATUS_CODES: frozenset[int] = frozenset({400, 401, 402, 403, 404, 422})


async def _is_cancelled(cancel_check: Callable[[], Awaitable[bool] | bool] | None) -> bool:
    if cancel_check is None:
        return False
    res = cancel_check()
    if inspect.isawaitable(res):
        return bool(await res)
    return bool(res)


def _extract_http_status_code(exc: Exception) -> int | None:
    code = getattr(exc, "status_code", None)
    if isinstance(code, int):
        return code
    if isinstance(exc, httpx.HTTPStatusError) and exc.response is not None:
        return int(exc.response.status_code)
    resp = getattr(exc, "response", None)
    resp_code = getattr(resp, "status_code", None)
    if isinstance(resp_code, int):
        return resp_code
    return None


def _is_retryable_transient_error(exc: Exception) -> bool:
    """Return True only for transient upstream/network faults (429/502/503/504/connection reset/timeout)."""
    if isinstance(
        exc,
        (
            AnalysisCancelledError,
            asyncio.CancelledError,
            LLMConfigurationError,
            LLMAuthError,
            LLMJsonParseError,
            json.JSONDecodeError,
            ValueError,
            TypeError,
        ),
    ):
        return False

    status_code = _extract_http_status_code(exc)
    if status_code is not None:
        if status_code in _NON_RETRYABLE_HTTP_STATUS_CODES:
            return False
        if status_code in _RETRYABLE_HTTP_STATUS_CODES:
            low_msg = str(exc).lower()
            if status_code == 429 and any(
                tok in low_msg for tok in ("insufficient_balance", "credit balance is too low")
            ):
                return False
            return True
        return False

    if isinstance(
        exc,
        (
            APIConnectionError,
            APITimeoutError,
            httpx.TransportError,
            httpx.TimeoutException,
            ConnectionResetError,
            ConnectionAbortedError,
            BrokenPipeError,
            TimeoutError,
        ),
    ):
        return True

    if _is_bad_request_error(exc):
        return False

    low_msg = str(exc).lower()
    if any(
        tok in low_msg
        for tok in ("error code: 400", "error code: 401", "error code: 403", "error code: 404")
    ):
        return False
    return any(
        tok in low_msg
        for tok in (
            "connection reset",
            "remoteprotocolerror",
            "server disconnected",
            "connection aborted",
            "broken pipe",
            "eof occurred",
            "temporarily unavailable",
            "bad gateway",
            "service unavailable",
            "gateway timeout",
            "error code: 429",
            "error code: 502",
            "error code: 503",
            "error code: 504",
        )
    )


async def _sleep_with_cancel(
    delay_sec: float,
    cancel_check: Callable[[], Awaitable[bool] | bool] | None,
) -> None:
    """Sleep for delay_sec while honoring cancel_check promptly."""
    if await _is_cancelled(cancel_check):
        raise AnalysisCancelledError("客户端已取消请求")
    remaining = float(delay_sec)
    if remaining <= 0:
        return
    step = max(0.01, float(_LLM_RETRY_CANCEL_POLL_SEC))
    while remaining > 0:
        chunk = min(remaining, step)
        await asyncio.sleep(chunk)
        remaining -= chunk
        if await _is_cancelled(cancel_check):
            raise AnalysisCancelledError("客户端已取消请求")


def create_openai_client(config: LLMConfig) -> AsyncOpenAI:
    """Instantiate AsyncOpenAI using a plain numeric timeout compatible with openai/httpx2."""
    return AsyncOpenAI(
        api_key=config.api_key,
        base_url=config.base_url,
        max_retries=0,
        timeout=180.0,
    )


def _extract_reasoning_text(obj: Any) -> str:
    """Extract reasoning/thinking text from an OpenAI-compatible delta or message object."""
    if obj is None:
        return ""
    if isinstance(obj, dict):
        val = obj.get("reasoning_content") or obj.get("reasoning") or ""
        return str(val) if val else ""
    val = getattr(obj, "reasoning_content", None) or getattr(obj, "reasoning", None)
    if val:
        return str(val)
    extra = getattr(obj, "model_extra", None)
    if isinstance(extra, dict):
        extra_val = extra.get("reasoning_content") or extra.get("reasoning")
        if extra_val:
            return str(extra_val)
    return ""


def _build_chat_messages(
    *,
    system_prompt: str,
    user_prompt: str,
    images_b64: list[tuple[str, str]] | None,
    use_vision: bool,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], bool]:
    has_vision_payload = bool(use_vision and images_b64)
    text_only_messages: list[dict[str, Any]] = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]
    if not has_vision_payload:
        return text_only_messages, text_only_messages, False
    parts: list[dict[str, Any]] = [{"type": "text", "text": user_prompt}]
    for label, img_data in images_b64 or []:
        image_url = img_data if img_data.startswith("data:") else f"data:image/png;base64,{img_data}"
        parts.append({"type": "text", "text": f"[视觉参考图: {label}]"})
        parts.append(
            {
                "type": "image_url",
                "image_url": {"url": image_url},
            }
        )
    messages: list[dict[str, Any]] = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": parts},
    ]
    return messages, text_only_messages, True


def _is_reasoner_model(model: str) -> bool:
    low = (model or "").strip().lower()
    return "reasoner" in low or "r1" in low


def _resolve_effective_max_tokens(config: LLMConfig, max_tokens: int | None) -> int | None:
    """Resolve a safe output max_tokens cap that avoids truncating thinking/reasoning models."""
    if max_tokens is None or int(max_tokens) <= 0:
        return None
    cap = int(max_tokens)
    model_low = (config.model or "").strip().lower()
    if _is_reasoner_model(model_low):
        return None
    effort_low = (config.reasoning_effort or "").strip().lower()
    if effort_low in ("high", "xhigh", "max"):
        return None
    # Gemini 2.5+/3.x thinking models share max_tokens with internal thinking tokens unless thinking is off.
    if (
        config.provider == "gemini"
        and effort_low not in ("off", "none")
        and any(tok in model_low for tok in ("2.5", "3.", "thinking", "pro"))
    ):
        return cap + 1536
    return cap


def build_lightweight_llm_config(config: LLMConfig) -> LLMConfig:
    """Converge heavy reasoning effort on lightweight auxiliary tasks without switching the user's chosen model."""
    model_low = (config.model or "").strip().lower()
    if _is_reasoner_model(model_low):
        return config
    effort_low = (config.reasoning_effort or "").strip().lower()
    if effort_low in ("medium", "high", "xhigh", "max"):
        return LLMConfig(
            provider=config.provider,
            api_key=config.api_key,
            base_url=config.base_url,
            model=config.model,
            use_vision=config.use_vision,
            reasoning_effort="low",
        )
    # Gemini 2.5 models enable dynamic thinking by default; lowering to "low" for trivial auxiliary JSON tasks
    # cuts unnecessary reasoning tokens while preserving quality (and safely falls back on 400 if unsupported).
    if config.provider == "gemini" and config.reasoning_effort is None and "2.5" in model_low:
        return LLMConfig(
            provider=config.provider,
            api_key=config.api_key,
            base_url=config.base_url,
            model=config.model,
            use_vision=config.use_vision,
            reasoning_effort="low",
        )
    return config


class UnifiedLLMClient:
    """Unified OpenAI-compatible async streaming client supporting DeepSeek, Gemini, GLM, and custom endpoints."""

    async def complete_json_with_usage(
        self,
        *,
        config: LLMConfig,
        system_prompt: str,
        user_prompt: str,
        images_b64: list[tuple[str, str]] | None = None,
        temperature: float = 0.2,
        max_tokens: int | None = None,
        progress_cb: Callable[[int, int], Any] | None = None,
        cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
    ) -> tuple[dict[str, Any], TokenUsage]:
        client = create_openai_client(config)
        try:
            messages, text_only_messages, has_vision_payload = _build_chat_messages(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                images_b64=images_b64,
                use_vision=config.use_vision,
            )

            base_kwargs: dict[str, Any] = {
                "model": config.model,
                "messages": messages,
                "stream": True,
                "stream_options": {"include_usage": True},
            }

            is_reasoner = _is_reasoner_model(config.model)
            if not is_reasoner:
                base_kwargs["temperature"] = temperature
                base_kwargs["response_format"] = {"type": "json_object"}

            eff_max_tokens = _resolve_effective_max_tokens(config, max_tokens)
            if eff_max_tokens is not None:
                base_kwargs["max_tokens"] = eff_max_tokens

            candidates = _build_thinking_candidates(config)
            retry_state = [0]
            while True:
                if retry_state[0] > 0 and await _is_cancelled(cancel_check):
                    raise AnalysisCancelledError("客户端已取消解析")
                resp, chosen, vision_fallback_reason = await self._create_with_fallback(
                    client,
                    config,
                    base_kwargs,
                    candidates,
                    text_only_messages=text_only_messages if has_vision_payload else None,
                    cancel_check=cancel_check,
                    retry_state=retry_state,
                )
                try:
                    content, usage = await self._consume_response(
                        resp,
                        progress_cb=progress_cb,
                        cancel_check=cancel_check,
                    )
                    break
                except Exception as exc:
                    if not _is_retryable_transient_error(exc) or retry_state[0] >= _LLM_TRANSIENT_MAX_RETRIES:
                        raise
                    retry_idx = retry_state[0]
                    retry_state[0] += 1
                    delay = _LLM_RETRY_BASE_DELAY_SEC * (2**retry_idx)
                    logger.warning(
                        "LLM stream transient interruption (%s / %s, retry %d/%d in %.1fs): %s",
                        config.provider,
                        config.model,
                        retry_state[0],
                        _LLM_TRANSIENT_MAX_RETRIES,
                        delay,
                        _scrub_secret(str(exc), config.api_key)[:200],
                    )
                    await _sleep_with_cancel(delay, cancel_check)

            usage.requested_reasoning_effort = config.reasoning_effort or "model_default"
            usage.actual_reasoning_effort = chosen.actual_effort
            usage.reasoning_fallback_reason = chosen.fallback_reason
            usage.vision_fallback_reason = vision_fallback_reason

            if not content:
                raise LLMJsonParseError("模型返回内容为空。")
            return parse_json_lenient(content), usage
        except (LLMCallError, AnalysisCancelledError):
            raise
        except Exception as exc:
            detail = _scrub_secret(str(exc), config.api_key)
            status_code = getattr(exc, "status_code", None)
            raise LLMCallError(
                f"调用 {config.provider} ({config.model}) 失败: {detail}",
                status_code=status_code,
            ) from exc
        finally:
            await client.close()

    async def stream_text_with_usage(
        self,
        *,
        config: LLMConfig,
        system_prompt: str,
        user_prompt: str,
        images_b64: list[tuple[str, str]] | None = None,
        temperature: float = 0.25,
        max_tokens: int | None = None,
        cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
    ) -> AsyncIterator[dict[str, Any]]:
        """Stream free-form Markdown/text deltas and optional reasoning deltas, ending with a usage event."""
        client = create_openai_client(config)
        resp: Any = None
        try:
            messages, text_only_messages, has_vision_payload = _build_chat_messages(
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                images_b64=images_b64,
                use_vision=config.use_vision,
            )

            base_kwargs: dict[str, Any] = {
                "model": config.model,
                "messages": messages,
                "stream": True,
                "stream_options": {"include_usage": True},
            }

            is_reasoner = _is_reasoner_model(config.model)
            if not is_reasoner:
                base_kwargs["temperature"] = temperature

            eff_max_tokens = _resolve_effective_max_tokens(config, max_tokens)
            if eff_max_tokens is not None:
                base_kwargs["max_tokens"] = eff_max_tokens

            candidates = _build_thinking_candidates(config)
            resp, chosen, vision_fallback_reason = await self._create_with_fallback(
                client,
                config,
                base_kwargs,
                candidates,
                text_only_messages=text_only_messages if has_vision_payload else None,
                cancel_check=cancel_check,
            )

            final_usage = TokenUsage()
            if not hasattr(resp, "__aiter__"):
                if await _is_cancelled(cancel_check):
                    raise AnalysisCancelledError("客户端已取消追问")
                final_usage = _extract_usage_from_response(resp)
                choices = getattr(resp, "choices", None)
                if choices:
                    msg = getattr(choices[0], "message", None)
                    r_txt = _extract_reasoning_text(msg)
                    if r_txt:
                        yield {"type": "reasoning", "text": r_txt}
                    c_txt = getattr(msg, "content", None) or ""
                    if c_txt:
                        yield {"type": "delta", "text": str(c_txt)}
            else:
                async for chunk in resp:
                    if await _is_cancelled(cancel_check):
                        raise AnalysisCancelledError("客户端已取消追问")

                    chunk_usage = getattr(chunk, "usage", None)
                    if chunk_usage is not None:
                        final_usage = _extract_usage_from_obj(chunk_usage)

                    choices = getattr(chunk, "choices", None)
                    if choices:
                        delta = getattr(choices[0], "delta", None)
                        if delta is not None:
                            r_txt = _extract_reasoning_text(delta)
                            if r_txt:
                                yield {"type": "reasoning", "text": r_txt}
                            c_txt = getattr(delta, "content", None) or ""
                            if c_txt:
                                yield {"type": "delta", "text": str(c_txt)}

            final_usage.requested_reasoning_effort = config.reasoning_effort or "model_default"
            final_usage.actual_reasoning_effort = chosen.actual_effort
            final_usage.reasoning_fallback_reason = chosen.fallback_reason
            final_usage.vision_fallback_reason = vision_fallback_reason
            yield {"type": "done", "usage": final_usage}
        except (LLMCallError, AnalysisCancelledError):
            raise
        except Exception as exc:
            detail = _scrub_secret(str(exc), config.api_key)
            status_code = getattr(exc, "status_code", None)
            raise LLMCallError(
                f"调用 {config.provider} ({config.model}) 失败: {detail}",
                status_code=status_code,
            ) from exc
        finally:
            if resp is not None:
                close_fn = getattr(resp, "close", None) or getattr(resp, "aclose", None)
                if callable(close_fn):
                    try:
                        maybe_close = close_fn()
                        if inspect.isawaitable(maybe_close):
                            await maybe_close
                    except Exception:
                        pass
            await client.close()

    async def complete_json(
        self,
        *,
        config: LLMConfig,
        system_prompt: str,
        user_prompt: str,
        images_b64: list[tuple[str, str]] | None = None,
        temperature: float = 0.2,
        max_tokens: int | None = None,
    ) -> dict[str, Any]:
        parsed, _usage = await self.complete_json_with_usage(
            config=config,
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            images_b64=images_b64,
            temperature=temperature,
            max_tokens=max_tokens,
        )
        return parsed

    @staticmethod
    async def _create_completion_with_retry(
        client: AsyncOpenAI,
        config: LLMConfig,
        attempt_kwargs: dict[str, Any],
        *,
        cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
        retry_state: list[int] | None = None,
    ) -> Any:
        """Invoke chat.completions.create with bounded exponential backoff on transient failures."""
        counter = retry_state if retry_state is not None else [0]
        while True:
            if counter[0] > 0 and await _is_cancelled(cancel_check):
                raise AnalysisCancelledError("客户端已取消请求")
            try:
                return await client.chat.completions.create(**attempt_kwargs)
            except Exception as exc:
                if not _is_retryable_transient_error(exc) or counter[0] >= _LLM_TRANSIENT_MAX_RETRIES:
                    raise
                retry_idx = counter[0]
                counter[0] += 1
                delay = _LLM_RETRY_BASE_DELAY_SEC * (2**retry_idx)
                logger.warning(
                    "LLM transient error (%s / %s, retry %d/%d in %.1fs): %s",
                    config.provider,
                    config.model,
                    counter[0],
                    _LLM_TRANSIENT_MAX_RETRIES,
                    delay,
                    _scrub_secret(str(exc), config.api_key)[:200],
                )
                await _sleep_with_cancel(delay, cancel_check)

    @staticmethod
    async def _create_with_fallback(
        client: AsyncOpenAI,
        config: LLMConfig,
        base_kwargs: dict[str, Any],
        candidates: list[_ThinkingCandidate],
        *,
        text_only_messages: list[dict[str, Any]] | None = None,
        cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
        retry_state: list[int] | None = None,
    ) -> tuple[Any, _ThinkingCandidate, str | None]:
        """Try ordered thinking parameter candidates, with graceful vision/param 400/422 fallbacks."""
        working_base = dict(base_kwargs)
        vision_active = text_only_messages is not None
        vision_fallback_reason: str | None = None
        shared_retry_state = retry_state if retry_state is not None else [0]

        for idx, cand in enumerate(candidates):
            attempt_kwargs = dict(working_base)
            attempt_kwargs.update(cand.extra_kwargs)

            while True:
                try:
                    resp = await UnifiedLLMClient._create_completion_with_retry(
                        client,
                        config,
                        attempt_kwargs,
                        cancel_check=cancel_check,
                        retry_state=shared_retry_state,
                    )
                    return resp, cand, vision_fallback_reason
                except AnalysisCancelledError:
                    raise
                except Exception as exc:
                    if not _is_bad_request_error(exc):
                        raise
                    msg = str(exc).lower()
                    safe_summary = _scrub_secret(str(exc), config.api_key)[:260]
                    # Auto-fallback to text-only if model/endpoint rejects multimodal image_url payload
                    if vision_active and _is_vision_unsupported_error(exc):
                        logger.warning(
                            "LLM vision fallback to text-only (%s / %s): %s",
                            config.provider,
                            config.model,
                            safe_summary,
                        )
                        vision_active = False
                        vision_fallback_reason = (
                            f"模型 {config.model} 不支持图片/视觉输入，已自动回退为纯文本模式完成解析。"
                        )
                        working_base["messages"] = text_only_messages
                        attempt_kwargs["messages"] = text_only_messages
                        continue
                    # Strip stream_options first if provider explicitly rejects it
                    if "stream_options" in attempt_kwargs and ("stream_options" in msg or "include_usage" in msg):
                        logger.warning(
                            "LLM stream_options fallback (%s / %s): %s",
                            config.provider,
                            config.model,
                            safe_summary,
                        )
                        attempt_kwargs.pop("stream_options", None)
                        working_base.pop("stream_options", None)
                        continue
                    # Strip response_format if provider explicitly rejects it
                    if "response_format" in attempt_kwargs and "response_format" in msg:
                        logger.warning(
                            "LLM response_format fallback (%s / %s): %s",
                            config.provider,
                            config.model,
                            safe_summary,
                        )
                        attempt_kwargs.pop("response_format", None)
                        working_base.pop("response_format", None)
                        continue
                    # Strip temperature if provider/reasoning model explicitly rejects it
                    if "temperature" in attempt_kwargs and "temperature" in msg:
                        logger.warning(
                            "LLM temperature fallback (%s / %s): %s",
                            config.provider,
                            config.model,
                            safe_summary,
                        )
                        attempt_kwargs.pop("temperature", None)
                        working_base.pop("temperature", None)
                        continue
                    # Strip max_tokens if provider explicitly rejects it (e.g. endpoints requiring max_completion_tokens)
                    if "max_tokens" in attempt_kwargs and (
                        "max_tokens" in msg or "max_completion_tokens" in msg
                    ):
                        logger.warning(
                            "LLM max_tokens fallback (%s / %s): %s",
                            config.provider,
                            config.model,
                            safe_summary,
                        )
                        attempt_kwargs.pop("max_tokens", None)
                        working_base.pop("max_tokens", None)
                        continue
                    # If there is another thinking candidate, log and advance to it
                    if idx + 1 < len(candidates):
                        logger.warning(
                            "LLM thinking candidate fallback (%s / %s, requested=%s, step %d->%d): %s",
                            config.provider,
                            config.model,
                            config.reasoning_effort,
                            idx,
                            idx + 1,
                            safe_summary,
                        )
                        break
                    # On the final candidate, still try stripping optional params gracefully
                    if "stream_options" in attempt_kwargs:
                        attempt_kwargs.pop("stream_options", None)
                        working_base.pop("stream_options", None)
                        continue
                    if "response_format" in attempt_kwargs:
                        attempt_kwargs.pop("response_format", None)
                        working_base.pop("response_format", None)
                        continue
                    if "max_tokens" in attempt_kwargs:
                        attempt_kwargs.pop("max_tokens", None)
                        working_base.pop("max_tokens", None)
                        continue
                    if vision_active:
                        logger.warning(
                            "LLM final vision fallback to text-only (%s / %s): %s",
                            config.provider,
                            config.model,
                            safe_summary,
                        )
                        vision_active = False
                        vision_fallback_reason = (
                            f"模型 {config.model} 拒绝了多模态请求，已自动回退为纯文本模式完成解析。"
                        )
                        working_base["messages"] = text_only_messages
                        attempt_kwargs["messages"] = text_only_messages
                        continue
                    raise

        raise LLMCallError("所有思考参数兼容方案均未能通过上游校验。")

    @staticmethod
    async def _consume_response(
        resp: Any,
        *,
        progress_cb: Callable[[int, int], Any] | None = None,
        cancel_check: Callable[[], Awaitable[bool] | bool] | None = None,
    ) -> tuple[str, TokenUsage]:
        """Consume either an async streaming response (with heartbeats & cancellation) or a non-stream completion."""
        if not hasattr(resp, "__aiter__"):
            usage = _extract_usage_from_response(resp)
            content = resp.choices[0].message.content if getattr(resp, "choices", None) else ""
            return str(content or ""), usage

        content_parts: list[str] = []
        reasoning_chars = 0
        content_chars = 0
        final_usage = TokenUsage()
        last_report = time.monotonic()

        try:
            async for chunk in resp:
                if await _is_cancelled(cancel_check):
                    raise AnalysisCancelledError("客户端已取消解析")

                chunk_usage = getattr(chunk, "usage", None)
                if chunk_usage is not None:
                    final_usage = _extract_usage_from_obj(chunk_usage)

                choices = getattr(chunk, "choices", None)
                if choices:
                    delta = getattr(choices[0], "delta", None)
                    if delta is not None:
                        r_txt = _extract_reasoning_text(delta)
                        if r_txt:
                            reasoning_chars += len(r_txt)
                        c_txt = getattr(delta, "content", None) or ""
                        if c_txt:
                            c_str = str(c_txt)
                            content_parts.append(c_str)
                            content_chars += len(c_str)

                now = time.monotonic()
                if progress_cb is not None and (now - last_report) >= 2.0:
                    last_report = now
                    try:
                        maybe = progress_cb(reasoning_chars, content_chars)
                        if inspect.isawaitable(maybe):
                            await maybe
                    except Exception:
                        pass
        finally:
            close_fn = getattr(resp, "close", None) or getattr(resp, "aclose", None)
            if callable(close_fn):
                try:
                    maybe_close = close_fn()
                    if inspect.isawaitable(maybe_close):
                        await maybe_close
                except Exception:
                    pass

        return "".join(content_parts), final_usage
