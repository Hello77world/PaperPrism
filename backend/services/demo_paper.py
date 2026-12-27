from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

import pymupdf as fitz  # PyMuPDF

from backend.config import ensure_data_dirs, get_figures_dir, get_pdfs_dir
from backend.parsers.pymupdf_parser import PyMuPDFParser
from backend.schemas import (
    ArchEdge,
    ArchNode,
    ArchitectureGraph,
    GlossaryItem,
    InnovationItem,
    PaperAnalysisResult,
    PaperMeta,
    UsageStats,
)
from backend.storage import db


DEMO_PAPER_ID = "demo-gsca-v1"
DEMO_VERSION = "v3"
DEMO_FILENAME = "GSCA_Gated_Sparse_Context_Attention_Demo.pdf"
DEMO_ARXIV_ID = "2503.04192"

# Substrings that MUST exist in the parsed demo blocks; used to auto-heal stale/truncated cached PDFs.
DEMO_REQUIRED_SNIPPETS: tuple[str, ...] = (
    "Standard multi-head self-attention suffers",
    "over 85% of attention mass concentrates",
    "modified sliding-window attention branch",
    "w/o Adaptive Router Gate (Random Top-k)",
    "w/o Load-Balancing Loss (lambda_bal=0)",
    "4.2% wall-clock latency overhead",
)


def _insert_box(
    page: fitz.Page,
    x0: float,
    y: float,
    x1: float,
    text: str,
    *,
    fontsize: float,
    fontname: str,
    color: tuple[float, float, float],
    align: int = fitz.TEXT_ALIGN_LEFT,
    pad_bottom: float = 8.0,
    bottom_margin: float = 34.0,
) -> float:
    """Insert a text box with guaranteed non-truncation and return the next y cursor."""
    max_y = float(page.rect.height) - bottom_margin
    if y >= max_y - fontsize:
        raise RuntimeError(f"Demo PDF vertical cursor overflow before writing: {text[:60]!r}")

    rect = fitz.Rect(x0, y, x1, max_y)
    rc = page.insert_textbox(
        rect,
        text,
        fontsize=fontsize,
        fontname=fontname,
        color=color,
        align=align,
    )
    if rc < 0:
        raise RuntimeError(
            f"Demo PDF insert_textbox failed (rc={rc:.2f}) at y={y:.1f} for: {text[:80]!r}"
        )
    used_height = rect.height - rc
    return y + used_height + pad_bottom


def _draw_architecture_diagram(page: fitz.Page, top_y: float) -> float:
    """Draw a clean vector architecture diagram on page 1 so PyMuPDF extracts it as a real PNG figure."""
    diag_h = 136.0
    frame = fitz.Rect(50, top_y, 562, top_y + diag_h)
    page.draw_rect(frame, color=(0.82, 0.85, 0.90), fill=(0.98, 0.99, 1.0), width=0.9)

    boxes = [
        (fitz.Rect(64, top_y + 42, 148, top_y + 92), (0.88, 0.96, 0.95), (0.12, 0.55, 0.52), "Input X\n(B, L, d)"),
        (fitz.Rect(170, top_y + 16, 274, top_y + 62), (0.93, 0.91, 0.99), (0.42, 0.25, 0.78), "Adaptive Router\nGate g_t (B,L,1)"),
        (fitz.Rect(170, top_y + 76, 274, top_y + 122), (0.95, 0.96, 0.98), (0.38, 0.43, 0.50), "Q/K/V Linear\n(B, H, L, d_h)"),
        (fitz.Rect(298, top_y + 16, 414, top_y + 62), (0.93, 0.91, 0.99), (0.42, 0.25, 0.78), "Top-k Sparse Attn\n(B, H, L, d_h)"),
        (fitz.Rect(298, top_y + 76, 414, top_y + 122), (0.99, 0.95, 0.86), (0.76, 0.48, 0.08), "Local Window\nFusion (w=128)"),
        (fitz.Rect(438, top_y + 42, 548, top_y + 92), (0.92, 0.96, 0.99), (0.16, 0.42, 0.72), "Gated Merge +\nSwiGLU FFN"),
    ]

    for rect, fill_c, border_c, label in boxes:
        page.draw_rect(rect, color=border_c, fill=fill_c, width=1.1)
        rc = page.insert_textbox(
            fitz.Rect(rect.x0 + 3, rect.y0 + 7, rect.x1 - 3, rect.y1 - 3),
            label,
            fontsize=8.0,
            fontname="hebo",
            color=(0.12, 0.15, 0.22),
            align=fitz.TEXT_ALIGN_CENTER,
        )
        if rc < 0:
            raise RuntimeError(f"Diagram box text overflowed: {label!r}")

    arrow_color = (0.30, 0.35, 0.45)
    segments = [
        ((148, top_y + 60), (170, top_y + 39)),
        ((148, top_y + 74), (170, top_y + 99)),
        ((274, top_y + 39), (298, top_y + 39)),
        ((274, top_y + 99), (298, top_y + 99)),
        ((274, top_y + 90), (298, top_y + 48)),
        ((414, top_y + 39), (438, top_y + 60)),
        ((414, top_y + 99), (438, top_y + 74)),
    ]
    for p1, p2 in segments:
        page.draw_line(fitz.Point(*p1), fitz.Point(*p2), color=arrow_color, width=1.0)
        page.draw_circle(fitz.Point(*p2), 2.0, color=arrow_color, fill=arrow_color)

    return top_y + diag_h + 6.0


def generate_demo_pdf_bytes() -> bytes:
    """Dynamically synthesize a realistic, non-truncated 2-page deep learning research paper PDF."""
    doc = fitz.open()
    try:
        dark = (0.10, 0.12, 0.18)
        muted = (0.35, 0.38, 0.45)
        x0, x1 = 50.0, 562.0

        # ==================== PAGE 1 ====================
        p1 = doc.new_page(width=612, height=792)
        y = 36.0

        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Gated Sparse-Context Attention: Efficient Long-Sequence Modeling via Adaptive Token Routing",
            fontsize=14.8,
            fontname="hebo",
            color=dark,
            align=fitz.TEXT_ALIGN_CENTER,
            pad_bottom=4.0,
        )
        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Lin Chen, Wei Zhang, Maya Patel  |  Deep Learning Systems Lab  |  arXiv:2503.04192",
            fontsize=9.0,
            fontname="helv",
            color=muted,
            align=fitz.TEXT_ALIGN_CENTER,
            pad_bottom=12.0,
        )

        y = _insert_box(p1, x0, y, x1, "Abstract", fontsize=11.0, fontname="hebo", color=dark, pad_bottom=3.0)
        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Standard multi-head self-attention suffers from O(L^2) time and KV-cache memory complexity on long documents, "
            "making 128k-token inference prohibitively expensive. Existing fixed-pattern sparse attention methods ignore "
            "content saliency and degrade on needle-in-a-haystack retrieval. We propose Gated Sparse-Context Attention (GSCA), "
            "a hybrid attention block combining an Adaptive Router Gate (ARG) for dynamic Top-k global token selection with "
            "a Local Window Fusion (LWF) branch. Across 32k-to-128k context benchmarks, GSCA achieves a 3.4x prefill speedup "
            "and 62% KV-cache reduction while improving LongBench retrieval accuracy by +2.8 points over dense Transformer baselines.",
            fontsize=9.0,
            fontname="helv",
            color=dark,
            pad_bottom=10.0,
        )

        y = _insert_box(p1, x0, y, x1, "1 Introduction", fontsize=11.0, fontname="hebo", color=dark, pad_bottom=3.0)
        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Long-context Large Language Models rely on dense scaled dot-product attention over every historical key-value pair. "
            "However, empirical attention entropy shows that over 85% of attention mass concentrates on a small set of semantic "
            "anchor tokens plus the immediate local window. Fixed strided patterns fail when critical facts appear at irregular "
            "positions. GSCA resolves this by learning a lightweight content-aware routing score g_t per token and balancing "
            "expert-like token retention with an auxiliary load-balancing loss.",
            fontsize=9.0,
            fontname="helv",
            color=dark,
            pad_bottom=10.0,
        )

        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "2 Method: Gated Sparse-Context Attention (GSCA)",
            fontsize=11.0,
            fontname="hebo",
            color=dark,
            pad_bottom=6.0,
        )

        y = _draw_architecture_diagram(p1, y)
        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Figure 1: Architecture overview of Gated Sparse-Context Attention (GSCA). Input representations X in R^(B,L,d) "
            "are routed in parallel through the Adaptive Router Gate (ARG) for Top-k global retrieval and the Local Window Fusion branch.",
            fontsize=8.3,
            fontname="helv",
            color=muted,
            pad_bottom=10.0,
        )

        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "2.1 Input Embedding and Q/K/V Backbone Projection",
            fontsize=10.0,
            fontname="hebo",
            color=dark,
            pad_bottom=3.0,
        )
        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Given token embeddings X with shape (B, L, d), we apply RMSNorm and standard linear projections W_Q, W_K, W_V "
            "with Rotary Position Embedding (RoPE) to produce multi-head tensors Q, K, V of shape (B, H, L, d_h), where "
            "H denotes the number of attention heads and d_h = d / H.",
            fontsize=9.0,
            fontname="helv",
            color=dark,
            pad_bottom=9.0,
        )

        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "2.2 Adaptive Router Gate (ARG) and Top-k Sparse Attention",
            fontsize=10.0,
            fontname="hebo",
            color=dark,
            pad_bottom=3.0,
        )
        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Unlike fixed-stride sparse masks, our Adaptive Router Gate predicts a scalar saliency score g_t for every token "
            "h_t in X using a learnable routing projection W_r in R^(d x 1) and temperature tau:",
            fontsize=9.0,
            fontname="helv",
            color=dark,
            pad_bottom=5.0,
        )
        y = _insert_box(
            p1,
            x0 + 18,
            y,
            x1 - 18,
            "g_t = sigmoid( (h_t * W_r) / tau ),   I_top = TopK(g, k = floor(rho * L))      (1)",
            fontsize=8.8,
            fontname="cour",
            color=dark,
            pad_bottom=5.0,
        )
        _insert_box(
            p1,
            x0,
            y,
            x1,
            "Here rho in (0, 1] is the KV-Cache Retention Ratio (default rho = 0.25), mapping (B, L, d) to routing scores "
            "(B, L, 1) and selecting the top-k salient keys K_top and values V_top of shape (B, H, k, d_h). Global sparse "
            "attention computes O_global = Softmax(Q K_top^T / sqrt(d_h)) V_top with output shape (B, H, L, d_h).",
            fontsize=9.0,
            fontname="helv",
            color=dark,
            pad_bottom=4.0,
        )

        # ==================== PAGE 2 ====================
        p2 = doc.new_page(width=612, height=792)
        y = 40.0

        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "2.3 Local Window Fusion (LWF) and Gated Residual Merge",
            fontsize=10.2,
            fontname="hebo",
            color=dark,
            pad_bottom=4.0,
        )
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "To preserve fine-grained syntactic continuity near the current decoding position, a modified sliding-window "
            "attention branch attends over the most recent w = 128 tokens to produce O_local in R^(B, H, L, d_h). "
            "A learned per-head mixing weight alpha in [0, 1] fuses global sparse context and local window outputs before "
            "the residual connection and standard SwiGLU FFN block:",
            fontsize=9.2,
            fontname="helv",
            color=dark,
            pad_bottom=6.0,
        )
        y = _insert_box(
            p2,
            x0 + 18,
            y,
            x1 - 18,
            "O_fused = alpha * O_global + (1 - alpha) * O_local,   Y = X + W_O * O_fused      (2)",
            fontsize=8.8,
            fontname="cour",
            color=dark,
            pad_bottom=12.0,
        )

        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "2.4 Load-Balancing Auxiliary Loss and Distillation Objective",
            fontsize=10.2,
            fontname="hebo",
            color=dark,
            pad_bottom=4.0,
        )
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Naive Top-k selection can collapse so that the router repeatedly selects only initial sink tokens. We add a "
            "differentiable Load-Balancing Auxiliary Loss L_bal penalizing variance in chunk-level selection frequency, "
            "jointly optimized with next-token cross-entropy loss L_ce:",
            fontsize=9.2,
            fontname="helv",
            color=dark,
            pad_bottom=6.0,
        )
        y = _insert_box(
            p2,
            x0 + 18,
            y,
            x1 - 18,
            "L_total = L_ce + lambda_bal * L_bal,   where lambda_bal = 0.02      (3)",
            fontsize=8.8,
            fontname="cour",
            color=dark,
            pad_bottom=14.0,
        )

        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "3 Experiments and Ablation Study",
            fontsize=11.2,
            fontname="hebo",
            color=dark,
            pad_bottom=4.0,
        )
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "We evaluate GSCA on a 7B-parameter decoder backbone trained up to 128k sequence length on WikiText-103, "
            "PG-19, and LongBench retrieval tasks. Compared against Dense FlashAttention-2 and StreamingLLM, GSCA delivers "
            "3.4x faster prefill at 128k tokens and cuts KV-cache footprint by 62% with lower perplexity (14.2 vs. 14.5).",
            fontsize=9.2,
            fontname="helv",
            color=dark,
            pad_bottom=10.0,
        )

        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Table 1: Main benchmark comparison at 128k context length on 7B models (lower PPL is better, higher LongBench is better).",
            fontsize=8.6,
            fontname="hebo",
            color=dark,
            pad_bottom=4.0,
        )
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Model Variant                  | WikiText PPL | LongBench Acc | Prefill Speedup | KV Memory\n"
            "--------------------------------------------------------------------------------------------\n"
            "Dense FlashAttention-2 (Base)  |     14.5     |     64.1%     |      1.0x       |   100%\n"
            "StreamingLLM (Fixed Window)    |     16.1     |     51.3%     |      3.8x       |    24%\n"
            "GSCA (Ours, rho=0.25, w=128)   |     14.2     |     66.9%     |      3.4x       |    38%",
            fontsize=7.8,
            fontname="cour",
            color=dark,
            pad_bottom=12.0,
        )

        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Table 2: Controlled ablation study on 32k validation split isolating each proposed component of GSCA.",
            fontsize=8.6,
            fontname="hebo",
            color=dark,
            pad_bottom=4.0,
        )
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Ablation Setting                         | WikiText PPL | LongBench Acc | Router Collapse Rate\n"
            "-----------------------------------------------------------------------------------------------\n"
            "Full GSCA (ARG + LWF + L_bal)            |     14.2     |     66.9%     |        1.2%\n"
            "w/o Adaptive Router Gate (Random Top-k)  |     15.8     |     58.4%     |         --\n"
            "w/o Local Window Fusion (Global only)    |     14.9     |     62.3%     |        1.5%\n"
            "w/o Load-Balancing Loss (lambda_bal=0)   |     15.3     |     60.7%     |       34.8%",
            fontsize=7.8,
            fontname="cour",
            color=dark,
            pad_bottom=14.0,
        )

        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "4 Limitations, Overhead, and Future Work",
            fontsize=11.2,
            fontname="hebo",
            color=dark,
            pad_bottom=4.0,
        )
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Overhead Analysis: On very short sequences (L < 512), computing the Adaptive Router Gate and Top-k gathering "
            "introduces a 4.2% wall-clock latency overhead compared to dense FlashAttention-2, so GSCA is best enabled "
            "when context exceeds 2k tokens. In addition, we hypothesize that our learned token router can generalize "
            "zero-shot to long-form video frame tokens without retraining, though we leave multimodal video validation "
            "to future work.",
            fontsize=9.2,
            fontname="helv",
            color=dark,
            pad_bottom=12.0,
        )

        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "5 Conclusion",
            fontsize=11.2,
            fontname="hebo",
            color=dark,
            pad_bottom=4.0,
        )
        _insert_box(
            p2,
            x0,
            y,
            x1,
            "We presented Gated Sparse-Context Attention (GSCA), demonstrating that combining learned Top-k global token "
            "routing with local sliding-window fusion and load-balancing regularization unlocks substantial speed and "
            "KV-cache savings while outperforming dense attention on long-context retrieval.",
            fontsize=9.2,
            fontname="helv",
            color=dark,
            pad_bottom=6.0,
        )

        doc.set_metadata(
            {
                "title": "Gated Sparse-Context Attention: Efficient Long-Sequence Modeling via Adaptive Token Routing",
                "author": "Lin Chen, Wei Zhang, Maya Patel",
                "subject": f"PaperLens Demo {DEMO_VERSION}",
            }
        )
        return doc.tobytes()
    finally:
        doc.close()


def _find_anchor(blocks: dict[str, dict[str, Any]], *needles: str) -> str:
    for needle in needles:
        n_low = needle.lower()
        for bid, b in blocks.items():
            if n_low in str(b.get("text", "")).lower():
                return bid
    raise RuntimeError(f"Demo anchor not found in parsed blocks for needles: {needles!r}")


def _is_demo_record_fresh(record: dict[str, Any] | None) -> bool:
    if record is None or record.get("analysis") is None:
        return False
    pdf_path = Path(record.get("pdf_path", ""))
    if not pdf_path.exists():
        return False

    blocks = record.get("blocks") or {}
    if not blocks:
        return False

    joined_lower = "\n".join(str(b.get("text", "")).lower() for b in blocks.values())
    for snippet in DEMO_REQUIRED_SNIPPETS:
        if snippet.lower() not in joined_lower:
            return False

    # Verify v3 schema upgrades exist (usage_stats + reasoning effort fields, verification_reason, node.group)
    valid_ids = set(blocks.keys())
    analysis = record["analysis"]
    usage_stats = analysis.get("usage_stats")
    if not usage_stats or usage_stats.get("actual_reasoning_effort") != "medium":
        return False

    nodes = analysis.get("architecture_graph", {}).get("nodes", [])
    if not nodes or any(not n.get("group") for n in nodes):
        return False
    for node in nodes:
        if not node.get("anchor_ids") or any(aid not in valid_ids for aid in node["anchor_ids"]):
            return False

    innovations = analysis.get("innovations", [])
    if not innovations or any(not inn.get("verification_reason") for inn in innovations):
        return False
    for inn in innovations:
        if not inn.get("claim_anchors") or any(aid not in valid_ids for aid in inn["claim_anchors"]):
            return False
        if any(aid not in valid_ids for aid in inn.get("ablation_anchors", [])):
            return False

    for term in analysis.get("glossary_and_symbols", []):
        if term.get("first_anchor") not in valid_ids:
            return False

    return True


def build_demo_analysis(paper_id: str, blocks: dict[str, dict[str, Any]]) -> PaperAnalysisResult:
    """Build a rich Chinese PaperAnalysisResult strictly anchored to the real parsed block_ids."""
    a_abstract = _find_anchor(blocks, "Standard multi-head self-attention suffers")
    a_fig1 = _find_anchor(blocks, "Figure 1: Architecture overview")
    a_sec21 = _find_anchor(blocks, "Given token embeddings X with shape (B, L, d)")
    a_sec22_text = _find_anchor(blocks, "Unlike fixed-stride sparse masks")
    a_eq1 = _find_anchor(blocks, "g_t = sigmoid(")
    a_sec22_topk = _find_anchor(blocks, "KV-Cache Retention Ratio")
    a_sec23_text = _find_anchor(blocks, "modified sliding-window attention branch")
    a_eq2 = _find_anchor(blocks, "O_fused = alpha * O_global")
    a_sec24_text = _find_anchor(blocks, "differentiable Load-Balancing Auxiliary Loss")
    a_eq3 = _find_anchor(blocks, "L_total = L_ce + lambda_bal")
    a_exp = _find_anchor(blocks, "7B-parameter decoder backbone")
    a_tab1 = _find_anchor(blocks, "Dense FlashAttention-2 (Base)")
    a_tab2 = _find_anchor(blocks, "w/o Adaptive Router Gate (Random Top-k)")
    a_limit = _find_anchor(blocks, "4.2% wall-clock latency overhead")

    meta = PaperMeta(
        id=paper_id,
        title="Gated Sparse-Context Attention: Efficient Long-Sequence Modeling via Adaptive Token Routing",
        authors=["Lin Chen", "Wei Zhang", "Maya Patel"],
        arxiv_id=DEMO_ARXIV_ID,
        paper_type="architecture",
        one_line_summary="提出门控稀疏上下文注意力（GSCA），用自适应内容路由 Top-k 全局注意力融合局部滑窗，在 128k 长文本上实现 3.4x Prefill 加速、62% KV-Cache 压缩，同时 LongBench 检索反超稠密基线 +2.8%。",
        core_problem="标准多头自注意力在 128k 长上下文下面临 O(L^2) 计算与巨额 KV-Cache 显存瓶颈，而现有固定跨度稀疏注意力忽略内容显著性，在“大海捞针”式长距检索任务上精度大幅下滑。",
        core_method="并行组合「自适应路由门控（ARG）+ Top-k 全局稀疏注意力」与「局部滑窗融合分支（LWF）」，通过每头可学习权重 α 融合输出，并引入负载均衡辅助损失 L_bal 防止路由坍缩到句首 Sink Token。",
    )

    nodes = [
        ArchNode(
            id="n_input",
            label="输入嵌入 X",
            diff_tag="io",
            group="输入与嵌入",
            param_state="none",
            in_shape="N/A",
            out_shape="(B, L, d)",
            formula_ref=None,
            summary="长序列 Token 隐状态输入（支持 32k–128k 序列长度）。",
            details="输入张量 X ∈ R^(B×L×d) 同时送入 Q/K/V 主干投影分支、自适应路由门控（ARG）分支以及最终残差直连路径。",
            anchor_ids=[a_sec21, a_fig1],
            quote="Given token embeddings X with shape (B, L, d)",
        ),
        ArchNode(
            id="n_qkv",
            label="Q/K/V 投影 + RoPE",
            diff_tag="backbone",
            group="输入与嵌入",
            param_state="trainable",
            in_shape="(B, L, d)",
            out_shape="(B, H, L, d_h)",
            formula_ref="Sec. 2.1",
            summary="沿用标准 Transformer 解码器主干线性投影与旋转位置编码。",
            details="先执行 RMSNorm，再经可训练线性映射 W_Q、W_K、W_V 与旋转位置编码（RoPE）得到多头 Q, K, V（单头维度 d_h = d / H），供全局稀疏注意力与局部滑窗分支共享。",
            anchor_ids=[a_sec21],
            quote="apply RMSNorm and standard linear projections W_Q, W_K, W_V with Rotary Position Embedding (RoPE)",
        ),
        ArchNode(
            id="n_arg",
            label="自适应路由门控 ARG",
            diff_tag="proposed",
            group="双分支核心注意力",
            param_state="trainable",
            in_shape="(B, L, d)",
            out_shape="(B, L, 1)",
            formula_ref="Eq. (1)",
            summary="核心新增：基于内容为每个 Token 预测显著性分数 g_t 并筛选 Top-k 全局索引。",
            details="公式 Eq. (1)：g_t = sigmoid((h_t · W_r) / tau)，I_top = TopK(g, k = floor(rho · L))。利用轻量级路由投影矩阵 W_r ∈ R^(d×1) 与温度参数 τ 计算打分，按保留率 ρ=0.25 选出 k 个关键语义锚点 Token。",
            anchor_ids=[a_sec22_text, a_eq1],
            quote="predicts a scalar saliency score g_t for every token h_t in X using a learnable routing projection W_r",
        ),
        ArchNode(
            id="n_sparse_attn",
            label="Top-k 全局稀疏注意力",
            diff_tag="proposed",
            group="双分支核心注意力",
            param_state="none",
            in_shape="(B, H, k, d_h)",
            out_shape="(B, H, L, d_h)",
            formula_ref="Sec. 2.2",
            summary="核心新增：仅对路由选出的 k 个高显著性 KV 对执行全局注意力检索。",
            details="计算 O_global = Softmax(Q K_top^T / sqrt(d_h)) V_top。将全局注意力复杂度从 O(L^2) 降至 O(L·k)，在 ρ=0.25 时大幅削减 KV-Cache 占用并保留任意位置的关键信息检索能力。",
            anchor_ids=[a_sec22_topk],
            quote="selecting the top-k salient keys K_top and values V_top of shape (B, H, k, d_h)",
        ),
        ArchNode(
            id="n_lwf",
            label="局部滑窗分支 LWF",
            diff_tag="modified",
            group="双分支核心注意力",
            param_state="none",
            in_shape="(B, H, L, d_h)",
            out_shape="(B, H, L, d_h)",
            formula_ref="w = 128",
            summary="魔改分支：保留最近 128 个邻近 Token 的精细句法与局部上下文依赖。",
            details="对最近 w = 128 个邻近 Token 执行局部滑窗注意力输出 O_local ∈ R^(B×H×L×d_h)，弥补全局 Top-k 稀疏采样可能丢弃近距离语法信息的短板。",
            anchor_ids=[a_sec23_text],
            quote="a modified sliding-window attention branch attends over the most recent w = 128 tokens",
        ),
        ArchNode(
            id="n_gated_merge",
            label="门控融合 + 残差",
            diff_tag="proposed",
            group="融合输出与训练目标",
            param_state="trainable",
            in_shape="(B, H, L, d_h)",
            out_shape="(B, L, d)",
            formula_ref="Eq. (2)",
            summary="核心新增：按注意力头自适应加权融合全局稀疏与局部滑窗输出，并叠加入口残差。",
            details="公式 Eq. (2)：O_fused = alpha * O_global + (1 - alpha) * O_local，Y = X + W_O * O_fused。每个注意力头学习独立门控权重 α ∈ [0, 1] 动态平衡局部句法与全局检索。",
            anchor_ids=[a_sec23_text, a_eq2],
            quote="A learned per-head mixing weight alpha in [0, 1] fuses global sparse context and local window outputs",
        ),
        ArchNode(
            id="n_ffn",
            label="SwiGLU 前馈网络",
            diff_tag="backbone",
            group="融合输出与训练目标",
            param_state="trainable",
            in_shape="(B, L, d)",
            out_shape="(B, L, d)",
            formula_ref=None,
            summary="沿用标准 7B 解码器主干的 SwiGLU FFN 层。",
            details="对融合后的多头注意力表示进行非线性特征变换与通道混合，输出至下一层解码块。",
            anchor_ids=[a_sec23_text, a_fig1],
            quote="before the residual connection and standard SwiGLU FFN block",
        ),
        ArchNode(
            id="n_loss",
            label="联合负载均衡损失",
            diff_tag="loss",
            group="融合输出与训练目标",
            param_state="none",
            in_shape="N/A",
            out_shape="Scalar",
            formula_ref="Eq. (3)",
            summary="训练目标：主语言建模交叉熵 + 负载均衡辅助正则，防止路由坍缩。",
            details="公式 Eq. (3)：L_total = L_ce + lambda_bal * L_bal（lambda_bal = 0.02）。L_bal 惩罚分块选中频率的方差，将路由坍缩率从 34.8% 压低至 1.2%。",
            anchor_ids=[a_sec24_text, a_eq3],
            quote="L_total = L_ce + lambda_bal * L_bal, where lambda_bal = 0.02",
        ),
        ArchNode(
            id="n_output",
            label="层输出表示 Y_out",
            diff_tag="io",
            group="融合输出与训练目标",
            param_state="none",
            in_shape="(B, L, d)",
            out_shape="(B, L, d)",
            formula_ref=None,
            summary="GSCA 解码层最终隐状态输出，送入后续层或语言建模头。",
            details="与标准 Transformer 层接口完全兼容，可直接替换 7B 稠密解码器中的注意力层。",
            anchor_ids=[a_exp],
            quote="We evaluate GSCA on a 7B-parameter decoder backbone trained up to 128k sequence length",
        ),
    ]

    edges = [
        ArchEdge(id="e1", source="n_input", target="n_qkv", kind="flow", label="主干特征"),
        ArchEdge(id="e2", source="n_input", target="n_arg", kind="flow", label="内容打分"),
        ArchEdge(id="e3", source="n_qkv", target="n_sparse_attn", kind="flow", label="Q, K, V"),
        ArchEdge(id="e4", source="n_arg", target="n_sparse_attn", kind="cross", label="Top-k 索引"),
        ArchEdge(id="e5", source="n_qkv", target="n_lwf", kind="flow", label="最近 w=128"),
        ArchEdge(id="e6", source="n_sparse_attn", target="n_gated_merge", kind="flow", label="α · O_global"),
        ArchEdge(id="e7", source="n_lwf", target="n_gated_merge", kind="flow", label="(1-α) · O_local"),
        ArchEdge(id="e8", source="n_input", target="n_gated_merge", kind="skip", label="残差 +X"),
        ArchEdge(id="e9", source="n_gated_merge", target="n_ffn", kind="flow", label="Y"),
        ArchEdge(id="e10", source="n_ffn", target="n_output", kind="flow"),
        ArchEdge(id="e11", source="n_arg", target="n_loss", kind="loss", label="方差正则 L_bal"),
        ArchEdge(id="e12", source="n_output", target="n_loss", kind="loss", label="交叉熵 L_ce"),
    ]

    graph = ArchitectureGraph(
        diagram_title="GSCA 门控稀疏上下文注意力架构与训练流图",
        diagram_mode="network_architecture",
        nodes=nodes,
        edges=edges,
    )

    innovations = [
        InnovationItem(
            id="inn_1",
            title="内容感知自适应路由门控 (ARG) 实现动态 Top-k 检索",
            claim="利用轻量投影 W_r 预测每个 Token 的显著性分数 g_t，动态挑选 Top-k 全局键值，在 128k 上下文下实现 3.4x Prefill 加速、62% KV 显存压缩且检索精度反超稠密注意力 +2.8%。",
            diff_from_baseline="相比 StreamingLLM 等固定跨度/固定窗口稀疏掩码，ARG 根据语义内容动态保留关键锚点，不依赖固定位置先验。",
            related_node_ids=["n_arg", "n_sparse_attn"],
            ablation_evidence="Table 2 消融显示：将 ARG 替换为随机 Top-k 后，WikiText PPL 从 14.2 恶化至 15.8（+1.6），LongBench 检索准确率暴跌 8.5 个百分点（66.9% → 58.4%）。Table 1 显示主结果全面优于 Dense FlashAttention-2 与 StreamingLLM。",
            limitations_or_cost="在超短序列（L < 512）下，路由打分与 Top-k Gather 会引入约 4.2% 的额外端到端延迟，建议仅在长度超过 2k 时启用。",
            status="verified",
            verification_reason="Table 1 与 Table 2 给出了完整的受控消融对比：将 ARG 换为随机 Top-k 后 PPL 恶化 +1.6、LongBench 掉点 8.5%，定量验证了内容路由的核心贡献。",
            claim_anchors=[a_abstract, a_sec22_text],
            ablation_anchors=[a_tab2, a_tab1],
            quote="w/o Adaptive Router Gate (Random Top-k) | 15.8 | 58.4%",
        ),
        InnovationItem(
            id="inn_2",
            title="双分支局部滑窗融合 (LWF) 兼顾全局检索与局部句法",
            claim="通过最近 w=128 的局部滑窗分支与每头可学习权重 α 融合全局稀疏输出，避免稀疏选择破坏邻近语境连贯性。",
            diff_from_baseline="在纯全局稀疏注意力之外并行增加固定宽度滑窗分支，并用头级别门控参数 α 自适应权衡局部与全局信息。",
            related_node_ids=["n_lwf", "n_gated_merge"],
            ablation_evidence="Table 2 消融显示：移除 Local Window Fusion（仅保留全局稀疏分支）后，WikiText PPL 从 14.2 升至 14.9，LongBench 准确率从 66.9% 下降至 62.3%（-4.6%）。",
            limitations_or_cost="窗口大小 w=128 为固定超参数，需要额外保存局部窗口 KV 缓存（与全局 Top-k 叠加后总 KV 占比 38%）。",
            status="verified",
            verification_reason="Table 2 独立移除 Local Window Fusion 的对照实验表明，缺失该分支会导致 PPL 上升 0.7 且 LongBench 下降 4.6%，消融证据直接充分。",
            claim_anchors=[a_sec23_text, a_eq2],
            ablation_anchors=[a_tab2],
            quote="w/o Local Window Fusion (Global only) | 14.9 | 62.3%",
        ),
        InnovationItem(
            id="inn_3",
            title="可微负载均衡辅助损失 (L_bal) 抑制路由坍缩",
            claim="引入分块选择频率方差惩罚项 L_bal（λ_bal=0.02），避免路由器退化为只重复选中句首 Sink Token。",
            diff_from_baseline="相较朴素 Top-k 路由（仅用交叉熵端到端训练），新增显式负载均衡正则约束路由分布均匀性。",
            related_node_ids=["n_arg", "n_loss"],
            ablation_evidence="Table 2 消融显示：关闭 L_bal（λ_bal=0）时，路由坍缩率从 1.2% 飙升至 34.8%，同时 PPL 退化至 15.3、LongBench 准确率掉至 60.7%（-6.2%）。",
            limitations_or_cost="引入额外超参数 λ_bal，在不同规模模型或领域微调时可能需要重新调节平衡系数。",
            status="verified",
            verification_reason="Table 2 明确对比了 λ_bal=0 与完整模型的路由坍缩率（34.8% vs 1.2%）与任务指标变化，直接证实了辅助损失的有效性。",
            claim_anchors=[a_sec24_text, a_eq3],
            ablation_anchors=[a_tab2],
            quote="w/o Load-Balancing Loss (lambda_bal=0) | 15.3 | 60.7% | 34.8%",
        ),
        InnovationItem(
            id="inn_4",
            title="路由器对长视频帧 Token 的零样本跨模态泛化假设",
            claim="作者在局限与未来工作章节假设，训练好的内容路由器无需重训即可零样本泛化到长视频帧 Token 的稀疏筛选。",
            diff_from_baseline="试图将纯文本长上下文路由机制直接迁移至多模态视频帧压缩场景。",
            related_node_ids=["n_arg"],
            ablation_evidence="原文未提供任何视频或多模态基准上的实验或消融数据，作者明确标注为留待未来工作验证。",
            limitations_or_cost="视觉帧 Token 与文本 Token 的空间冗余和分布差异较大，零样本迁移存在显著失效风险。",
            status="unverified",
            verification_reason="原文仅在 Section 4 Limitations/展望中提及该扩展方向，未在 Section 3 或 Table 1/2 中提供多模态视频数据集实验与消融对照，因此标记为缺少消融验证。",
            claim_anchors=[a_limit],
            ablation_anchors=[],
            quote="we hypothesize that our learned token router can generalize zero-shot to long-form video frame tokens without retraining",
        ),
    ]

    glossary = [
        GlossaryItem(
            id="term_1",
            term="Adaptive Router Gate (ARG)",
            kind="paper_term",
            plain_meaning="自适应路由门控：根据每个词元自身内容重要度打分的轻量筛选器。",
            context_meaning="GSCA 的核心创新模块，替代固定跨度稀疏模式，动态挑出全局最重要的 Top-k 历史键值对。",
            first_anchor=a_sec22_text,
            quote="our Adaptive Router Gate predicts a scalar saliency score g_t for every token",
        ),
        GlossaryItem(
            id="term_2",
            term="Local Window Fusion (LWF)",
            kind="paper_term",
            plain_meaning="局部滑窗融合：只关注当前位置附近固定数量词元的局部注意力分支。",
            context_meaning="与全局稀疏分支并行运行（w=128），保障语言生成的近距离语法连贯性，最终按权重 α 融合。",
            first_anchor=a_sec23_text,
            quote="Local Window Fusion (LWF) and Gated Residual Merge",
        ),
        GlossaryItem(
            id="term_3",
            term="Load-Balancing Auxiliary Loss",
            kind="paper_term",
            plain_meaning="负载均衡辅助损失：防止路由器“偏科”只选少数固定位置的正则化惩罚项。",
            context_meaning="惩罚各文本块被选中频率的方差，将路由坍缩到句首 Sink Token 的比例从 34.8% 压低到 1.2%。",
            first_anchor=a_sec24_text,
            quote="differentiable Load-Balancing Auxiliary Loss L_bal penalizing variance in chunk-level selection frequency",
        ),
        GlossaryItem(
            id="term_4",
            term="KV-Cache Retention Ratio",
            kind="paper_term",
            plain_meaning="KV 缓存保留率：全局稀疏注意力中保留的关键历史键值对占总长度的比例。",
            context_meaning="决定全局计算量与显存压缩率的核心预算参数（本文默认 ρ=0.25，总 KV 显存降为稠密基线的 38%）。",
            first_anchor=a_sec22_topk,
            quote="Here rho in (0, 1] is the KV-Cache Retention Ratio (default rho = 0.25)",
        ),
        GlossaryItem(
            id="term_5",
            term="Router Collapse Rate",
            kind="paper_term",
            plain_meaning="路由坍缩率：路由器失效、总是把配额集中在极少数固定词元上的比例。",
            context_meaning="Table 2 用于衡量 L_bal 有效性的关键诊断指标，越低说明语义路由越健康。",
            first_anchor=a_tab2,
            quote="Router Collapse Rate",
        ),
        GlossaryItem(
            id="sym_1",
            term="g_t",
            kind="symbol",
            plain_meaning="第 t 个 Token 的标量显著性路由得分（取值 0 到 1）。",
            context_meaning="由 Eq. (1) 通过 sigmoid((h_t W_r) / τ) 计算，用于 TopK 排序决定该词元是否进入全局稀疏记忆。",
            first_anchor=a_eq1,
            quote="g_t = sigmoid( (h_t * W_r) / tau )",
        ),
        GlossaryItem(
            id="sym_2",
            term="ρ (rho)",
            kind="symbol",
            plain_meaning="全局 Top-k 保留比例超参数，取值区间 (0, 1]。",
            context_meaning="控制选入全局稀疏注意力的键数量 k = ⌊ρ·L⌋，本文默认取 0.25 以平衡速度与召回率。",
            first_anchor=a_sec22_topk,
            quote="I_top = TopK(g, k = floor(rho * L))",
        ),
        GlossaryItem(
            id="sym_3",
            term="α (alpha)",
            kind="symbol",
            plain_meaning="范围在 [0, 1] 之间的可学习门控混合权重。",
            context_meaning="在 Eq. (2) 中为每个注意力头动态加权融合全局稀疏输出 O_global 与局部滑窗输出 O_local。",
            first_anchor=a_eq2,
            quote="O_fused = alpha * O_global + (1 - alpha) * O_local",
        ),
        GlossaryItem(
            id="sym_4",
            term="w",
            kind="symbol",
            plain_meaning="局部滑动注意力的窗口宽度（Token 数）。",
            context_meaning="指定 Local Window Fusion 分支覆盖的最近历史上下文长度，本文默认设为 w = 128。",
            first_anchor=a_sec23_text,
            quote="attends over the most recent w = 128 tokens",
        ),
        GlossaryItem(
            id="sym_5",
            term="λ_bal",
            kind="symbol",
            plain_meaning="负载均衡辅助损失在总损失中的加权系数。",
            context_meaning="在 Eq. (3) L_total = L_ce + λ_bal · L_bal 中设为 0.02，防止路由坍缩且不损害主任务困惑度。",
            first_anchor=a_eq3,
            quote="L_total = L_ce + lambda_bal * L_bal, where lambda_bal = 0.02",
        ),
    ]

    demo_usage = UsageStats(
        provider="demo",
        model="built-in-demo",
        prompt_tokens=0,
        completion_tokens=0,
        reasoning_tokens=0,
        cached_tokens=0,
        total_tokens=0,
        estimated_cost_cny=None,
        estimated_cost_usd=None,
        pricing_note="内置示例数据（未消耗真实 API 额度）",
        duration_sec=0.0,
        requested_reasoning_effort="medium",
        actual_reasoning_effort="medium",
        reasoning_fallback_reason=None,
    )

    return PaperAnalysisResult(
        paper_meta=meta,
        architecture_graph=graph,
        innovations=innovations,
        glossary_and_symbols=glossary,
        usage_stats=demo_usage,
    )


def create_or_get_demo_paper(parser: PyMuPDFParser | None = None) -> dict[str, Any]:
    """Ensure the realistic demo PDF + aligned Chinese analysis exist and are complete in SQLite."""
    ensure_data_dirs()
    existing = db.get_paper(DEMO_PAPER_ID)
    if _is_demo_record_fresh(existing):
        assert existing is not None
        return existing

    pdf_bytes = generate_demo_pdf_bytes()
    sha256 = hashlib.sha256(pdf_bytes).hexdigest()
    paper_id = DEMO_PAPER_ID

    pdf_path = get_pdfs_dir() / f"{paper_id}.pdf"
    pdf_path.write_bytes(pdf_bytes)

    fig_dir = get_figures_dir() / paper_id
    active_parser = parser or PyMuPDFParser()
    parsed = active_parser.parse(pdf_path, paper_id=paper_id, figures_dir=fig_dir)

    blocks_map = {b.block_id: b.model_dump() for b in parsed.blocks}
    figures_list = [f.model_dump() for f in parsed.figures]
    analysis = build_demo_analysis(paper_id, blocks_map)

    return db.upsert_paper(
        paper_id=paper_id,
        sha256=sha256,
        title=analysis.paper_meta.title,
        filename=DEMO_FILENAME,
        arxiv_id=DEMO_ARXIV_ID,
        page_count=parsed.page_count,
        status="analyzed",
        is_scanned=parsed.is_scanned,
        pdf_path=str(pdf_path),
        blocks=blocks_map,
        figures=figures_list,
        method_pages=parsed.method_pages,
        analysis=analysis.model_dump(),
    )


def ensure_fresh_demo_if_exists(paper_id: str, parser: PyMuPDFParser | None = None) -> dict[str, Any] | None:
    """If the requested record is the built-in demo paper and its cached PDF/blocks are stale, heal it automatically."""
    record = db.get_paper(paper_id)
    if record is None:
        return None
    if paper_id == DEMO_PAPER_ID and not _is_demo_record_fresh(record):
        return create_or_get_demo_paper(parser=parser)
    return record
