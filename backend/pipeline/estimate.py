from __future__ import annotations

import math
from typing import Any

from backend.config import PROVIDER_DEFAULTS, has_env_deepseek, has_env_gemini
from backend.pipeline.normalize import (
    _CJK_CHAR_RE,
    build_stage1_context,
    build_stage2_context,
)
from backend.schemas import PaperEstimateResponse
from backend.services.llm_client import infer_model_supports_vision


_USD_TO_CNY_RATE = 7.25

_MODEL_PRICING_TABLE: tuple[tuple[tuple[str, ...], str, float, float], ...] = (
    (("gemini-2.5-flash-lite",), "Gemini 2.5 Flash-Lite", 0.10, 0.40),
    (("gemini-2.5-flash",), "Gemini 2.5 Flash", 0.30, 2.50),
    (("gemini-2.5-pro",), "Gemini 2.5 Pro", 1.25, 10.00),
    (("gemini-2.0-flash",), "Gemini 2.0 Flash", 0.10, 0.40),
    (("deepseek-reasoner", "deepseek-r1"), "DeepSeek Reasoner", 0.55, 2.19),
    (("deepseek-chat", "deepseek-v3"), "DeepSeek Chat", 0.27, 1.10),
    (("gpt-4o-mini",), "GPT-4o mini", 0.15, 0.60),
    (("gpt-4o",), "GPT-4o", 2.50, 10.00),
    (("gpt-4.1-mini",), "GPT-4.1 mini", 0.40, 1.60),
    (("gpt-4.1",), "GPT-4.1", 2.00, 8.00),
    (("glm-4.5-air",), "GLM-4.5-Air", 0.14, 0.55),
    (("glm-5",), "GLM-5", 0.60, 2.20),
    (("glm-4.7", "glm-4.6", "glm-4.5"), "GLM-4.5+", 0.60, 2.20),
    (("claude-3-7-sonnet", "claude-sonnet-4"), "Claude Sonnet", 3.00, 15.00),
)

def estimate_text_tokens(text: str) -> int:
    if not text:
        return 0
    cjk = len(_CJK_CHAR_RE.findall(text))
    other = max(0, len(text) - cjk)
    return int(math.ceil(cjk * 0.72 + other / 3.8))

def _lookup_model_pricing(model: str) -> tuple[str, float, float] | None:
    low = (model or "").strip().lower()
    if not low:
        return None
    for patterns, label, in_price, out_price in _MODEL_PRICING_TABLE:
        if any(pat in low for pat in patterns):
            return label, in_price, out_price
    return None

def estimate_paper_analysis_cost(
    *,
    paper_record: dict[str, Any],
    provider: str | None = None,
    model: str | None = None,
    use_vision: bool | None = None,
) -> PaperEstimateResponse:
    """Estimate Stage 1 + Stage 2 + Critic input/output tokens and reference USD/CNY cost before analysis."""
    paper_id = str(paper_record["id"])
    page_count = max(1, int(paper_record.get("page_count") or 1))
    is_scanned = bool(paper_record.get("is_scanned", False))
    blocks: dict[str, dict[str, Any]] = paper_record.get("blocks") or {}
    figures: list[dict[str, Any]] = paper_record.get("figures") or []
    method_pages: list[int] = paper_record.get("method_pages") or [1]

    resolved_provider = (provider or "").strip().lower()
    if resolved_provider not in PROVIDER_DEFAULTS:
        if has_env_gemini():
            resolved_provider = "gemini"
        elif has_env_deepseek():
            resolved_provider = "deepseek"
        else:
            resolved_provider = "gemini"
    defaults = PROVIDER_DEFAULTS[resolved_provider]
    resolved_model = (model or "").strip() or str(defaults["model"])
    vision_cap = infer_model_supports_vision(resolved_provider, resolved_model)
    if use_vision is None:
        resolved_vision = vision_cap if vision_cap is not None else bool(defaults["use_vision"])
    else:
        resolved_vision = bool(use_vision)
    if resolved_provider == "deepseek" and vision_cap is False:
        resolved_vision = False

    total_chars = sum(len(str(b.get("text") or "")) for b in blocks.values())
    stage1_ctx = build_stage1_context(blocks)
    stage2_ctx = build_stage2_context(blocks)

    stage1_text_tokens = estimate_text_tokens(stage1_ctx)
    stage2_text_tokens = estimate_text_tokens(stage2_ctx)

    # Prompt templates + expected lightweight Critic pass (~1500 input tokens)
    prompt_overhead_tokens = 900 + 1300 + 1500

    if resolved_vision:
        if is_scanned:
            vision_image_count = min(page_count, 10)
            # Scanned direct-read sends scanned page images to BOTH Stage 1 and Stage 2
            vision_input_tokens = vision_image_count * 1200 * 2
        else:
            vision_image_count = min(3, max(1, len(figures) + min(len(method_pages), 2)))
            vision_input_tokens = vision_image_count * 1100
    else:
        vision_image_count = 0
        vision_input_tokens = 0

    estimated_input_tokens = stage1_text_tokens + stage2_text_tokens + prompt_overhead_tokens + vision_input_tokens
    # Output tokens: Stage 1 (~1200) + Stage 2 (~2400-3800) + Critic (~600)
    estimated_output_tokens = 3800 + min(page_count, 30) * 60

    pricing = _lookup_model_pricing(resolved_model)
    if pricing is not None:
        label, in_per_m, out_per_m = pricing
        cost_usd = (estimated_input_tokens / 1_000_000.0) * in_per_m + (estimated_output_tokens / 1_000_000.0) * out_per_m
        cost_cny = cost_usd * _USD_TO_CNY_RATE
        estimated_cost_usd: float | None = round(cost_usd, 5)
        estimated_cost_cny: float | None = round(cost_cny, 4)
        currency_note = (
            f"按 {label} 参考单价估算（输入 ${in_per_m}/M、输出 ${out_per_m}/M，含 Stage 1+2+拓扑自检，"
            f"汇率 1 USD ≈ {_USD_TO_CNY_RATE} CNY，仅供参考）"
        )
    else:
        estimated_cost_usd = None
        estimated_cost_cny = None
        currency_note = f"模型 {resolved_model} 暂无内置参考单价，仅展示 Token 预估（汇率参考 1 USD ≈ {_USD_TO_CNY_RATE} CNY）"

    warn_long_paper = (page_count >= 25) or (estimated_input_tokens >= 30000)

    return PaperEstimateResponse(
        paper_id=paper_id,
        page_count=page_count,
        total_chars=total_chars,
        is_scanned=is_scanned,
        estimated_input_tokens=estimated_input_tokens,
        estimated_output_tokens=estimated_output_tokens,
        vision_image_count=vision_image_count,
        estimated_cost_usd=estimated_cost_usd,
        estimated_cost_cny=estimated_cost_cny,
        currency_note=currency_note,
        warn_long_paper=warn_long_paper,
    )
