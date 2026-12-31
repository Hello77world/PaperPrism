from __future__ import annotations

import asyncio
import base64
from pathlib import Path
from types import SimpleNamespace
from typing import Any, AsyncIterator

import pytest

from backend.config import (
    CHAT_FULL_CONTEXT_MAX_CHARS,
    CHAT_LIGHT_CONTEXT_MAX_CHARS,
    CHAT_ULTRALONG_PRUNED_MAX_CHARS,
    LIGHTWEIGHT_TASK_CONTEXT_BUDGETS,
    LIGHTWEIGHT_TASK_MAX_TOKENS,
)
from backend.pipeline import extractor
from backend.pipeline.prompts import (
    build_graph_edit_user_prompt,
    build_paper_chat_user_prompt,
    build_revise_summary_user_prompt,
    build_revise_terms_user_prompt,
    build_stage1_user_prompt,
    build_stage2_user_prompt,
)
from backend.services.llm_client import (
    LLMConfig,
    TokenUsage,
    UnifiedLLMClient,
    build_lightweight_llm_config,
)


def _make_ultralarge_blocks(page_count: int = 45) -> dict[str, dict[str, Any]]:
    blocks: dict[str, dict[str, Any]] = {}
    blocks["p1_b0"] = {
        "block_id": "p1_b0",
        "page": 1,
        "bbox": [0.1, 0.05, 0.9, 0.12],
        "type": "heading",
        "text": "Abstract",
    }
    blocks["p1_b1"] = {
        "block_id": "p1_b1",
        "page": 1,
        "bbox": [0.1, 0.15, 0.9, 0.35],
        "type": "text",
        "text": "ABSTRACT_CORE_SENTENCE: We introduce SpectralGate for long-context scientific reasoning.",
    }
    for p in range(2, page_count):
        blocks[f"p{p}_b0"] = {
            "block_id": f"p{p}_b0",
            "page": p,
            "bbox": [0.1, 0.05, 0.9, 0.12],
            "type": "heading",
            "text": f"Section {p} Method Analysis SEC_HEAD_{p}",
        }
        if p == 10:
            blocks[f"p{p}_b1"] = {
                "block_id": f"p{p}_b1",
                "page": p,
                "bbox": [0.1, 0.15, 0.9, 0.25],
                "type": "equation",
                "text": "KEY_EQUATION_P10: L_total = L_ce + 0.05 * L_spectral",
            }
        elif p == 18:
            blocks[f"p{p}_b1"] = {
                "block_id": f"p{p}_b1",
                "page": p,
                "bbox": [0.1, 0.15, 0.9, 0.35],
                "type": "text",
                "text": "NEIGHBOR_BEFORE_P18 context introducing thermal drift calibration.",
            }
            blocks[f"p{p}_b2"] = {
                "block_id": f"p{p}_b2",
                "page": p,
                "bbox": [0.1, 0.36, 0.9, 0.55],
                "type": "text",
                "text": "QUANTUM_ANNEAL_MARKER_P18 achieves 98.4% fidelity under noisy readout. " + ("detail " * 280),
            }
            blocks[f"p{p}_b3"] = {
                "block_id": f"p{p}_b3",
                "page": p,
                "bbox": [0.1, 0.56, 0.9, 0.75],
                "type": "text",
                "text": "NEIGHBOR_AFTER_P18 confirms variance stays below 0.3% across seeds.",
            }
            continue
        elif p == 37:
            blocks[f"p{p}_b1"] = {
                "block_id": f"p{p}_b1",
                "page": p,
                "bbox": [0.1, 0.15, 0.9, 0.35],
                "type": "text",
                "text": "NEIGHBOR_BEFORE_P37 sets up the hyperparameter sweep for routing sparsity.",
            }
            blocks[f"p{p}_b2"] = {
                "block_id": f"p{p}_b2",
                "page": p,
                "bbox": [0.1, 0.36, 0.9, 0.55],
                "type": "text",
                "text": "HYPERION_ABLATION_9917 demonstrates 4.2x throughput gain at tau=0.03. " + ("filler " * 280),
            }
            blocks[f"p{p}_b3"] = {
                "block_id": f"p{p}_b3",
                "page": p,
                "bbox": [0.1, 0.56, 0.9, 0.75],
                "type": "text",
                "text": "NEIGHBOR_AFTER_P37 reports peak VRAM drops from 48GB to 14GB.",
            }
            continue
        else:
            blocks[f"p{p}_b1"] = {
                "block_id": f"p{p}_b1",
                "page": p,
                "bbox": [0.1, 0.15, 0.9, 0.85],
                "type": "text",
                "text": f"PAGE_BODY_{p} " + ("standard academic discussion paragraph text " * 60),
            }
    blocks[f"p{page_count}_b0"] = {
        "block_id": f"p{page_count}_b0",
        "page": page_count,
        "bbox": [0.1, 0.05, 0.9, 0.12],
        "type": "heading",
        "text": "Conclusion",
    }
    blocks[f"p{page_count}_b1"] = {
        "block_id": f"p{page_count}_b1",
        "page": page_count,
        "bbox": [0.1, 0.15, 0.9, 0.45],
        "type": "text",
        "text": "FINAL_CONCLUSION_MARKER: SpectralGate generalizes across 128k windows with minimal overhead.",
    }
    return blocks


def test_prefix_caching_prompt_ordering_for_chat_stages_and_revisions() -> None:
    # 1. Stage 1 & Stage 2 place fixed paper_context BEFORE variable hints / metadata / schema
    s1 = build_stage1_user_prompt("FIXED_PAPER_BODY_1", candidate_terms_hint="RoPE, ARG")
    assert s1.index("FIXED_PAPER_BODY_1") < s1.index("请输出如下 JSON Schema")
    assert s1.index("FIXED_PAPER_BODY_1") < s1.index("RoPE, ARG")

    s2 = build_stage2_user_prompt(
        "FIXED_PAPER_BODY_2",
        stage1_meta={"title": "Test", "one_line_summary": "Sum", "core_method": "Method"},
    )
    assert s2.index("FIXED_PAPER_BODY_2") < s2.index("已知 Stage 1 论文元信息")
    assert s2.index("FIXED_PAPER_BODY_2") < s2.index("请输出如下 JSON Schema")

    # 2. Chat prompts place fixed full_paper_context BEFORE history, dynamic relevant segments, and question
    chat_p1 = build_paper_chat_user_prompt(
        question="第一轮问题",
        full_paper_context="FIXED_FULL_TEXT_ABC",
        paper_title="Paper Title",
        paper_summary="Summary",
        innovations_summary="Innov",
        history_lines="",
        coverage_note="已完整提供全篇",
    )
    chat_p2 = build_paper_chat_user_prompt(
        question="第二轮问题",
        full_paper_context="FIXED_FULL_TEXT_ABC",
        paper_title="Paper Title",
        paper_summary="Summary",
        innovations_summary="Innov",
        history_lines="用户：第一轮问题\n助手：第一轮回答",
        coverage_note="已完整提供全篇",
        attached_images_note="本轮附带 1 张图片",
    )
    marker = "【最近对话历史】\n"
    assert chat_p1.index("FIXED_FULL_TEXT_ABC") < chat_p1.index(marker)
    assert chat_p1.split(marker, 1)[0] == chat_p2.split(marker, 1)[0]

    # 3. Graph edit & revise prompts place static paper_context BEFORE dynamic JSON & user feedback
    ge = build_graph_edit_user_prompt({"nodes": []}, "合并节点 A 和 B", "STATIC_CTX_GE")
    assert ge.index("STATIC_CTX_GE") < ge.index("【用户修改指令】")

    rt = build_revise_terms_user_prompt(
        current_glossary=[{"id": "t1", "term": "ARG"}],
        instruction="补充 RoPE",
        terms_to_add=["RoPE"],
        paper_context="STATIC_CTX_TERMS",
    )
    assert rt.index("STATIC_CTX_TERMS") < rt.index("【用户反馈/指令】")

    rs = build_revise_summary_user_prompt(
        current_meta={"title": "T"},
        current_tags=["LLM"],
        instruction="修正摘要",
        paper_context="STATIC_CTX_SUM",
    )
    assert rs.index("STATIC_CTX_SUM") < rs.index("【用户纠错反馈】")


def test_multiturn_chat_stream_preserves_byte_identical_prefix_even_with_images() -> None:
    blocks = {
        "p1_b0": {"block_id": "p1_b0", "page": 1, "bbox": [0.1, 0.1, 0.9, 0.2], "type": "heading", "text": "Introduction"},
        "p1_b1": {"block_id": "p1_b1", "page": 1, "bbox": [0.1, 0.2, 0.9, 0.5], "type": "text", "text": "STATIC_PAPER_CONTENT_XYZ"},
    }
    paper_record = {
        "id": "paper-cache-test",
        "title": "Prefix Cache Paper",
        "page_count": 1,
        "blocks": blocks,
        "analysis": {
            "paper_meta": {
                "title": "Prefix Cache Paper",
                "domain": "ai_cs",
                "paper_type": "architecture",
                "one_line_summary": "Summary",
                "core_problem": "Problem",
                "core_method": "Method",
            },
            "architecture_graph": {"diagram_title": "Graph", "nodes": []},
            "innovations": [],
            "glossary_and_symbols": [],
        },
    }
    cfg = LLMConfig(
        provider="deepseek",
        api_key="sk-test",
        base_url="https://api.deepseek.com/v1",
        model="deepseek-chat",
        use_vision=False,
    )

    seen: list[tuple[str, str]] = []

    class CaptureStreamClient:
        async def stream_text_with_usage(
            self,
            *,
            system_prompt: str,
            user_prompt: str,
            **kwargs: Any,
        ) -> AsyncIterator[dict[str, Any]]:
            seen.append((system_prompt, user_prompt))
            yield {"type": "delta", "text": "回答内容"}
            yield {"type": "done", "usage": TokenUsage(prompt_tokens=100, completion_tokens=20, total_tokens=120)}

    tiny_png = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\nfake").decode("ascii")

    async def _run() -> None:
        client = CaptureStreamClient()
        async for _ in extractor.chat_with_paper_stream(
            paper_record=paper_record,
            question="第一轮问题？",
            history=[],
            llm_config=cfg,
            llm_client=client,  # type: ignore[arg-type]
        ):
            pass
        async for _ in extractor.chat_with_paper_stream(
            paper_record=paper_record,
            question="第二轮问题？",
            history=[{"role": "user", "content": "第一轮问题？"}, {"role": "assistant", "content": "回答内容"}],
            llm_config=cfg,
            user_images=[{"data_url": tiny_png, "caption": "图1"}],
            llm_client=client,  # type: ignore[arg-type]
        ):
            pass

    asyncio.run(_run())
    assert len(seen) == 2
    # System prompt stays 100% byte-identical even when Turn 2 attaches a user screenshot!
    assert seen[0][0] == seen[1][0]
    marker = "【最近对话历史】\n"
    assert seen[0][1].split(marker, 1)[0] == seen[1][1].split(marker, 1)[0]
    assert "本轮附带图片说明" in seen[1][1]
    assert "本轮附带图片说明" not in seen[0][1]


def test_ultralarge_paper_chat_pruning_keeps_static_skeleton_and_relevant_page_segments() -> None:
    huge_blocks = _make_ultralarge_blocks(page_count=65)
    raw_len = sum(len(b["text"]) for b in huge_blocks.values())
    assert raw_len > CHAT_FULL_CONTEXT_MAX_CHARS

    # Ask two completely different questions on the same ultra-long paper
    static1, dyn1, cov1 = extractor._build_paper_chat_context_parts(
        huge_blocks,
        question="HYPERION_ABLATION_9917 的吞吐增益是多少？",
        page_count=65,
    )
    static2, dyn2, cov2 = extractor._build_paper_chat_context_parts(
        huge_blocks,
        question="QUANTUM_ANNEAL_MARKER_P18 的保真度是多少？",
        page_count=65,
    )

    assert cov1["mode"] == "stratified_full_pages"
    assert cov2["mode"] == "stratified_full_pages"
    # Total size converged cleanly below pruned budget (huge reduction vs raw_len)
    assert cov1["total_chars"] <= CHAT_ULTRALONG_PRUNED_MAX_CHARS + 200
    assert cov1["total_chars"] < raw_len * 0.6

    # Static skeleton MUST be 100% byte-identical across different questions for Prefix Caching!
    assert static1 == static2
    # Static skeleton preserves TOC, Abstract, Key Formula, and Conclusion
    assert "全文章节大纲" in static1
    assert "ABSTRACT_CORE_SENTENCE" in static1
    assert "KEY_EQUATION_P10" in static1
    assert "FINAL_CONCLUSION_MARKER" in static1
    assert "SEC_HEAD_2" in static1
    assert "SEC_HEAD_64" in static1

    # Relevant content and same-page neighbors are present across static+dyn with zero duplication
    assert "HYPERION_ABLATION_9917" in (static1 + dyn1)
    assert "NEIGHBOR_BEFORE_P37" in (static1 + dyn1)
    assert "NEIGHBOR_AFTER_P37" in (static1 + dyn1)
    assert (static1 + dyn1).count("HYPERION_ABLATION_9917") == 1
    assert (static1 + dyn1).count("NEIGHBOR_BEFORE_P37") == 1
    assert "QUANTUM_ANNEAL_MARKER_P18" in (static2 + dyn2)
    assert "NEIGHBOR_BEFORE_P18" in (static2 + dyn2)
    assert "NEIGHBOR_AFTER_P18" in (static2 + dyn2)
    assert (static2 + dyn2).count("QUANTUM_ANNEAL_MARKER_P18") == 1
    assert (static2 + dyn2).count("NEIGHBOR_BEFORE_P18") == 1
    # When a keyword-matched block is already in static skeleton, dyn must NOT bloat with score=0 filler pages
    assert "PAGE_BODY_5" not in dyn2

    # Also verify neighbor expansion into dyn when static budget is tight enough to exclude target & neighbor blocks
    tight_static1, tight_dyn1, _ = extractor._build_paper_chat_context_parts(
        huge_blocks,
        question="HYPERION_ABLATION_9917",
        page_count=65,
        max_chars=18_000,
        pruned_max_chars=18_000,
    )
    tight_static2, tight_dyn2, _ = extractor._build_paper_chat_context_parts(
        huge_blocks,
        question="QUANTUM_ANNEAL_MARKER_P18",
        page_count=65,
        max_chars=18_000,
        pruned_max_chars=18_000,
    )
    assert tight_static1 == tight_static2
    assert "HYPERION_ABLATION_9917" in tight_dyn1
    assert "HYPERION_ABLATION_9917" not in tight_static1
    assert "NEIGHBOR_BEFORE_P37" in tight_dyn1 or "NEIGHBOR_AFTER_P37" in tight_dyn1
    assert "QUANTUM_ANNEAL_MARKER_P18" in tight_dyn2
    assert "QUANTUM_ANNEAL_MARKER_P18" not in tight_static2

    # Explicit light mode forces pruned budget even on shorter papers
    medium_blocks = _make_ultralarge_blocks(page_count=20)
    light_ctx, light_cov = extractor.build_full_paper_chat_context(
        medium_blocks,
        question="QUANTUM_ANNEAL_MARKER_P18",
        page_count=20,
        max_chars=CHAT_LIGHT_CONTEXT_MAX_CHARS,
        pruned_max_chars=CHAT_LIGHT_CONTEXT_MAX_CHARS,
        force_pruned=True,
    )
    assert light_cov["mode"] == "stratified_full_pages"
    assert light_cov["total_chars"] <= CHAT_LIGHT_CONTEXT_MAX_CHARS + 200
    assert "QUANTUM_ANNEAL_MARKER_P18" in light_ctx


def test_lightweight_task_budgets_suggested_questions_and_revise_dedup(monkeypatch: pytest.MonkeyPatch) -> None:
    huge_blocks = _make_ultralarge_blocks(page_count=30)
    paper_record = {
        "id": "paper-light-test",
        "title": "SpectralGate Study",
        "page_count": 30,
        "blocks": huge_blocks,
        "analysis": {
            "paper_meta": {
                "id": "paper-light-test",
                "title": "SpectralGate Study",
                "authors": ["Alice"],
                "paper_type": "architecture",
                "domain": "ai_cs",
                "one_line_summary": "Introduces SpectralGate.",
                "core_problem": "Long-context cost.",
                "core_method": "Spectral sparse routing.",
            },
            "architecture_graph": {
                "diagram_title": "SpectralGate",
                "diagram_mode": "network_architecture",
                "nodes": [{"id": "n1", "label": "SpectralGate", "summary": "Routes tokens."}],
                "edges": [],
            },
            "innovations": [
                {
                    "id": "inn_1",
                    "title": "Sparse Routing",
                    "claim": "4.2x throughput",
                    "diff_from_baseline": "Sparse vs dense",
                    "ablation_evidence": "Table 2",
                    "status": "verified",
                }
            ],
            "glossary_and_symbols": [],
        },
    }

    calls: list[dict[str, Any]] = []

    class CaptureJsonClient:
        async def complete_json_with_usage(
            self,
            *,
            config: LLMConfig,
            system_prompt: str,
            user_prompt: str,
            max_tokens: int | None = None,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            calls.append({"config": config, "user_prompt": user_prompt, "max_tokens": max_tokens})
            return (
                {
                    "suggested_questions": [
                        "SpectralGate 的稀疏路由如何在 128k 长度下维持精度？",
                        "L_spectral 损失权重 0.05 对收敛速度有什么影响？",
                    ]
                },
                TokenUsage(prompt_tokens=400, completion_tokens=80, total_tokens=480),
            )

    monkeypatch.setattr(extractor.db, "save_suggested_questions", lambda pid, qs: None)

    heavy_cfg = LLMConfig(
        provider="gemini",
        api_key="AIza-test",
        base_url="https://generativelanguage.googleapis.com/v1beta/openai/",
        model="gemini-2.5-flash",
        use_vision=True,
        reasoning_effort="high",
    )

    async def _run_sq() -> None:
        client = CaptureJsonClient()
        await extractor.generate_suggested_questions(
            paper_record=paper_record,
            llm_config=heavy_cfg,
            force=True,
            context_mode="light",
            llm_client=client,  # type: ignore[arg-type]
        )
        await extractor.generate_suggested_questions(
            paper_record=paper_record,
            llm_config=heavy_cfg,
            force=True,
            context_mode="full",
            llm_client=client,  # type: ignore[arg-type]
        )

    asyncio.run(_run_sq())
    assert len(calls) == 2
    light_call, full_call = calls[0], calls[1]
    assert light_call["max_tokens"] == LIGHTWEIGHT_TASK_MAX_TOKENS["suggested_questions"]
    assert light_call["config"].reasoning_effort == "low"
    assert full_call["config"].reasoning_effort == "high"
    # Lightweight mode shrinks prompt drastically compared to full mode
    assert len(light_call["user_prompt"]) < LIGHTWEIGHT_TASK_CONTEXT_BUDGETS["suggested_questions_with_analysis"] + 2500
    assert len(light_call["user_prompt"]) < len(full_call["user_prompt"]) * 0.4

    # Revision context places static base first and deduplicates query-matched blocks already in base
    small_blocks = {
        "p1_b0": {"block_id": "p1_b0", "page": 1, "bbox": [0, 0, 1, 1], "type": "text", "text": "SpectralGate UNIQUE_TERM_ABC"},
    }
    rev_ctx = extractor._build_revision_context(
        {"blocks": small_blocks},
        query_hint="UNIQUE_TERM_ABC",
        lightweight=True,
        max_chars=12_000,
    )
    assert rev_ctx.count("UNIQUE_TERM_ABC") == 1


def test_llm_client_max_tokens_resolution_and_400_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    # 1. Lightweight config lowers heavy effort & Gemini 2.5 default, keeps reasoner untouched
    ds_high = LLMConfig("deepseek", "k", "https://api.deepseek.com/v1", "deepseek-chat", False, "high")
    assert build_lightweight_llm_config(ds_high).reasoning_effort == "low"

    ds_reasoner = LLMConfig("deepseek", "k", "https://api.deepseek.com/v1", "deepseek-reasoner", False, "high")
    assert build_lightweight_llm_config(ds_reasoner).reasoning_effort == "high"

    gm_default = LLMConfig("gemini", "k", "https://generativelanguage.googleapis.com/v1beta/openai/", "gemini-2.5-flash", True, None)
    assert build_lightweight_llm_config(gm_default).reasoning_effort == "low"

    # 2. max_tokens passed on deepseek-chat and gracefully stripped on HTTP 400
    recorded_kwargs: list[dict[str, Any]] = []

    class FakeBadRequest(Exception):
        status_code = 400

    class FakeOpenAIClient:
        def __init__(self) -> None:
            self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

        async def _create(self, **kwargs: Any) -> Any:
            recorded_kwargs.append(dict(kwargs))
            if "max_tokens" in kwargs:
                raise FakeBadRequest("Error 400: unsupported parameter max_tokens; use max_completion_tokens")
            return SimpleNamespace(
                choices=[SimpleNamespace(message=SimpleNamespace(content='{"ok": true}'))],
                usage=SimpleNamespace(prompt_tokens=10, completion_tokens=5, total_tokens=15),
            )

        async def close(self) -> None:
            pass

    monkeypatch.setattr("backend.services.llm_client.create_openai_client", lambda cfg: FakeOpenAIClient())
    llm = UnifiedLLMClient()
    cfg = LLMConfig("deepseek", "sk-test", "https://api.deepseek.com/v1", "deepseek-chat", False, None)
    parsed, _usage = asyncio.run(
        llm.complete_json_with_usage(
            config=cfg,
            system_prompt="sys",
            user_prompt="usr",
            max_tokens=1024,
        )
    )
    assert parsed == {"ok": True}
    assert recorded_kwargs[0]["max_tokens"] == 1024
    assert "max_tokens" not in recorded_kwargs[1]


def test_explain_selection_keeps_reasoning_for_explain_and_lowers_for_translate() -> None:
    paper_record = {
        "id": "paper-sel-test",
        "title": "Math Derivation Paper",
        "blocks": {
            "p1_b0": {"block_id": "p1_b0", "page": 1, "bbox": [0, 0, 1, 1], "type": "text", "text": "Theorem 1 proof."},
        },
        "analysis": None,
    }
    heavy_cfg = LLMConfig(
        provider="gemini",
        api_key="AIza-test",
        base_url="https://generativelanguage.googleapis.com/v1beta/openai/",
        model="gemini-2.5-flash",
        use_vision=True,
        reasoning_effort="high",
    )
    seen: list[dict[str, Any]] = []

    class CaptureSelClient:
        async def complete_json_with_usage(
            self,
            *,
            config: LLMConfig,
            max_tokens: int | None = None,
            **kwargs: Any,
        ) -> tuple[dict[str, Any], TokenUsage]:
            seen.append({"effort": config.reasoning_effort, "max_tokens": max_tokens})
            return {"answer": "ok"}, TokenUsage(prompt_tokens=20, completion_tokens=10, total_tokens=30)

    async def _run() -> None:
        client = CaptureSelClient()
        await extractor.explain_paper_selection(
            paper_record=paper_record,
            selected_text="Theorem 1 proof.",
            page=1,
            mode="explain",
            llm_config=heavy_cfg,
            llm_client=client,  # type: ignore[arg-type]
        )
        await extractor.explain_paper_selection(
            paper_record=paper_record,
            selected_text="Theorem 1 proof.",
            page=1,
            mode="translate",
            llm_config=heavy_cfg,
            llm_client=client,  # type: ignore[arg-type]
        )

    asyncio.run(_run())
    assert seen[0] == {"effort": "high", "max_tokens": LIGHTWEIGHT_TASK_MAX_TOKENS["explain_selection"]}
    assert seen[1] == {"effort": "low", "max_tokens": LIGHTWEIGHT_TASK_MAX_TOKENS["explain_translate"]}
