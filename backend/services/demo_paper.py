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
    DemoPaperOption,
    GlossaryItem,
    InnovationItem,
    PaperAnalysisResult,
    PaperMeta,
    UsageStats,
)
from backend.storage import db


DEMO_PAPER_ID = "demo-gsca-v1"
DEMO_BIOMED_ID = "demo-biomed-v1"
DEMO_ECON_ID = "demo-econ-v1"
DEMO_VERSION = "v3"
DEMO_FILENAME = "GSCA_Gated_Sparse_Context_Attention_Demo.pdf"
DEMO_ARXIV_ID = "2503.04192"

DEMO_BIOMED_FILENAME = "RELIEF_UC_Zelizumab_Phase3_RCT_Demo.pdf"
DEMO_ECON_FILENAME = "Digital_Procurement_SME_Credit_DID_Demo.pdf"

# Substrings that MUST exist in the parsed demo blocks; used to auto-heal stale/truncated cached PDFs.
DEMO_REQUIRED_SNIPPETS: tuple[str, ...] = (
    "Standard multi-head self-attention suffers",
    "over 85% of attention mass concentrates",
    "modified sliding-window attention branch",
    "w/o Adaptive Router Gate (Random Top-k)",
    "w/o Load-Balancing Loss (lambda_bal=0)",
    "4.2% wall-clock latency overhead",
)

DEMO_BIOMED_REQUIRED_SNIPPETS: tuple[str, ...] = (
    "moderate-to-severe ulcerative colitis",
    "1:1:1 ratio to receive intravenous Zelizumab",
    "Modified Mayo Score (MMS)",
    "Cochran-Mantel-Haenszel (CMH)",
    "Zelizumab 400 mg (n=160)",
    "fecal microbiome alpha-diversity signature",
)

DEMO_ECON_REQUIRED_SNIPPETS: tuple[str, ...] = (
    "Municipal E-Bidding Reforms",
    "staggered municipal rollout across 142 prefecture-level cities",
    "Credit_{i,c,t} = alpha_i + lambda_t",
    "first-stage F-statistic of 41.8",
    "Callaway-Sant'Anna Group-Time ATT",
    "sovereign municipal bond yield spreads",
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
                "subject": f"PaperPrism Demo {DEMO_VERSION}",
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


def _is_demo_record_fresh(record: dict[str, Any] | None, *, required_snippets: tuple[str, ...] = DEMO_REQUIRED_SNIPPETS) -> bool:
    if record is None or record.get("analysis") is None:
        return False
    paper_id = str(record.get("id") or DEMO_PAPER_ID)
    pdf_path = db.resolve_pdf_path(record.get("pdf_path"), paper_id)
    if not pdf_path.exists():
        return False

    blocks = record.get("blocks") or {}
    if not blocks:
        return False

    joined_lower = "\n".join(str(b.get("text", "")).lower() for b in blocks.values())
    for snippet in required_snippets:
        if snippet.lower() not in joined_lower:
            return False

    # Verify v3 schema upgrades exist (usage_stats + reasoning effort fields, verification_reason, node.group)
    valid_ids = set(blocks.keys())
    analysis = record["analysis"]
    usage_stats = analysis.get("usage_stats")
    if (
        not usage_stats
        or not usage_stats.get("actual_reasoning_effort")
        or (
            usage_stats.get("provider") == "demo"
            and usage_stats.get("actual_reasoning_effort") != "medium"
        )
    ):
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


def _draw_biomed_protocol_diagram(page: fitz.Page, top_y: float) -> float:
    """Draw a vector clinical RCT protocol diagram on page 1 for demo-biomed-v1."""
    diag_h = 128.0
    frame = fitz.Rect(50, top_y, 562, top_y + diag_h)
    page.draw_rect(frame, color=(0.80, 0.88, 0.85), fill=(0.97, 1.0, 0.99), width=0.9)

    boxes = [
        (fitz.Rect(62, top_y + 38, 152, top_y + 88), (0.89, 0.97, 0.94), (0.09, 0.52, 0.40), "Screen & Enroll\nUC Patients (n=480)"),
        (fitz.Rect(172, top_y + 14, 282, top_y + 56), (0.91, 0.95, 1.0), (0.18, 0.42, 0.78), "Zelizumab 400mg\nIV Wk 0,4,8 (n=160)"),
        (fitz.Rect(172, top_y + 70, 282, top_y + 112), (0.96, 0.96, 0.98), (0.42, 0.45, 0.52), "Zelizumab 200mg /\nPlacebo (n=160 ea)"),
        (fitz.Rect(306, top_y + 38, 418, top_y + 88), (0.99, 0.95, 0.87), (0.74, 0.45, 0.10), "Week 12 Blinded\nEndoscopy & MMS"),
        (fitz.Rect(440, top_y + 38, 550, top_y + 88), (0.95, 0.91, 0.99), (0.45, 0.25, 0.76), "CMH ITT Analysis\n& 40-Wk Maint."),
    ]
    for rect, fill_c, border_c, label in boxes:
        page.draw_rect(rect, color=border_c, fill=fill_c, width=1.1)
        rc = page.insert_textbox(
            fitz.Rect(rect.x0 + 3, rect.y0 + 7, rect.x1 - 3, rect.y1 - 3),
            label,
            fontsize=7.8,
            fontname="hebo",
            color=(0.12, 0.16, 0.20),
            align=fitz.TEXT_ALIGN_CENTER,
        )
        if rc < 0:
            raise RuntimeError(f"Biomed diagram box overflowed: {label!r}")

    arrow_color = (0.25, 0.38, 0.42)
    segments = [
        ((152, top_y + 55), (172, top_y + 35)),
        ((152, top_y + 72), (172, top_y + 91)),
        ((282, top_y + 35), (306, top_y + 55)),
        ((282, top_y + 91), (306, top_y + 72)),
        ((418, top_y + 63), (440, top_y + 63)),
    ]
    for p1, p2 in segments:
        page.draw_line(fitz.Point(*p1), fitz.Point(*p2), color=arrow_color, width=1.0)
        page.draw_circle(fitz.Point(*p2), 2.0, color=arrow_color, fill=arrow_color)

    return top_y + diag_h + 6.0


def generate_biomed_demo_pdf_bytes() -> bytes:
    """Dynamically synthesize a realistic 2-page Phase III Clinical RCT PDF for demo-biomed-v1."""
    doc = fitz.open()
    try:
        dark = (0.10, 0.12, 0.18)
        muted = (0.35, 0.38, 0.45)
        x0, x1 = 50.0, 562.0

        # ==================== PAGE 1 ====================
        p1 = doc.new_page(width=612, height=792)
        y = 34.0

        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Targeted Anti-IL-23R Antibody (Zelizumab) in Moderate-to-Severe Ulcerative Colitis: A Phase III Randomized Double-Blind Placebo-Controlled Trial (RELIEF-UC)",
            fontsize=13.5,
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
            "Elena Rostova, Kenji Takahashi, Hao Lin  |  RELIEF-UC Multicenter Trial Group  |  NCT06148290",
            fontsize=8.8,
            fontname="helv",
            color=muted,
            align=fitz.TEXT_ALIGN_CENTER,
            pad_bottom=10.0,
        )

        y = _insert_box(p1, x0, y, x1, "Abstract", fontsize=10.8, fontname="hebo", color=dark, pad_bottom=3.0)
        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Background: Many patients with moderate-to-severe ulcerative colitis (UC) fail anti-TNF therapy or experience "
            "secondary loss of response. Zelizumab is a humanized IgG1 monoclonal antibody selectively blocking the IL-23 "
            "receptor (IL-23R) alpha-chain to suppress pathogenic Th17 mucosal inflammation without impairing IL-12 host defense. "
            "Methods: In this multicenter, double-blind, placebo-controlled Phase III trial, 480 adults with Modified Mayo Score "
            "(MMS) 5-9 were randomized 1:1:1 to intravenous Zelizumab 400 mg, Zelizumab 200 mg, or matched placebo at Weeks 0, 4, and 8. "
            "Results: At Week 12, clinical remission was achieved in 38.1% (61/160) of the 400 mg arm and 29.4% (47/160) of the "
            "200 mg arm versus 11.9% (19/160) with placebo (adjusted difference +26.2%, 95% CI 17.4-35.0, p < 0.001).",
            fontsize=8.9,
            fontname="helv",
            color=dark,
            pad_bottom=9.0,
        )

        y = _insert_box(p1, x0, y, x1, "1 Introduction", fontsize=10.8, fontname="hebo", color=dark, pad_bottom=3.0)
        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Ulcerative colitis causes relapsing colonic mucosal ulceration, steroid dependence, and elevated colectomy risk. "
            "While p40-targeted biologics neutralize both IL-12 and IL-23, selective IL-23R blockade directly interrupts downstream "
            "STAT3 phosphorylation in mucosal Th17 and ILC3 cells while preserving systemic Th1 immunity. RELIEF-UC rigorously "
            "evaluates induction efficacy, mucosal healing, and dose-response safety across 64 international clinical centers.",
            fontsize=8.9,
            fontname="helv",
            color=dark,
            pad_bottom=9.0,
        )

        y = _insert_box(p1, x0, y, x1, "2 Study Design and Patients & Methods", fontsize=10.8, fontname="hebo", color=dark, pad_bottom=5.0)
        y = _draw_biomed_protocol_diagram(p1, y)
        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Figure 1: RELIEF-UC Phase III randomized double-blind experimental protocol. Stratified 1:1:1 allocation across "
            "biologic-naive and anti-TNF-refractory strata followed by blinded central endoscopic adjudication at Week 12.",
            fontsize=8.2,
            fontname="helv",
            color=muted,
            pad_bottom=9.0,
        )

        y = _insert_box(p1, x0, y, x1, "2.1 Patient Eligibility and Stratified Randomization", fontsize=9.8, fontname="hebo", color=dark, pad_bottom=3.0)
        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Eligible patients (aged 18-75 years) had confirmed moderate-to-severe ulcerative colitis for >= 3 months with "
            "central-read endoscopic subscore >= 2 and total MMS 5-9. Participants (n = 480) were randomly assigned in a "
            "1:1:1 ratio to receive intravenous Zelizumab 400 mg, Zelizumab 200 mg, or placebo, stratified by prior anti-TNF "
            "failure (46.5% refractory) and baseline corticosteroid use.",
            fontsize=8.9,
            fontname="helv",
            color=dark,
            pad_bottom=8.0,
        )

        y = _insert_box(p1, x0, y, x1, "2.2 Dosing Regimen and Biomarker Sampling", fontsize=9.8, fontname="hebo", color=dark, pad_bottom=3.0)
        _insert_box(
            p1,
            x0,
            y,
            x1,
            "Induction doses were administered intravenously at Weeks 0, 4, and 8 over 60 minutes. Week-12 responders entered a "
            "40-week subcutaneous maintenance extension (200 mg Q8W vs placebo). Fecal calprotectin (fCal) and serum high-sensitivity "
            "C-reactive protein (hs-CRP) were assayed centrally at Baseline, Week 4, and Week 12.",
            fontsize=8.9,
            fontname="helv",
            color=dark,
            pad_bottom=4.0,
        )

        # ==================== PAGE 2 ====================
        p2 = doc.new_page(width=612, height=792)
        y = 38.0

        y = _insert_box(p2, x0, y, x1, "2.3 Clinical Endpoints and Statistical Analysis Plan", fontsize=10.2, fontname="hebo", color=dark, pad_bottom=3.0)
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "The primary endpoint was clinical remission at Week 12, defined by Modified Mayo Score (MMS) stool frequency <= 1, "
            "rectal bleeding = 0, and centrally read endoscopic subscore <= 1. Key secondary endpoints were Endoscopic Improvement "
            "(endoscopic subscore <= 1) and Histologic-Endoscopic Mucosal Remission (HEMR, Geboes <= 2B.0). Primary inference "
            "used the Intention-to-Treat (ITT) population with stratified Cochran-Mantel-Haenszel (CMH) testing and non-responder "
            "imputation (NRI) for missing Week-12 assessments, preserving two-sided alpha = 0.05 via hierarchical gatekeeping.",
            fontsize=9.0,
            fontname="helv",
            color=dark,
            pad_bottom=10.0,
        )

        y = _insert_box(p2, x0, y, x1, "3 Clinical Results and Safety Evaluation", fontsize=11.0, fontname="hebo", color=dark, pad_bottom=4.0)
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "All 480 randomized participants received at least one dose (94.2% completed Week-12 endoscopy). Both Zelizumab doses "
            "significantly outperformed placebo on clinical remission, endoscopic improvement, and HEMR. In the anti-TNF-refractory "
            "subgroup (n = 223), Zelizumab 400 mg achieved 31.1% remission vs 6.8% on placebo (OR = 6.18, 95% CI 2.42-15.79, p < 0.001). "
            "Median fCal dropped by 76.4% in the 400 mg arm vs 14.8% in placebo (p < 0.001).",
            fontsize=9.0,
            fontname="helv",
            color=dark,
            pad_bottom=9.0,
        )

        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Table 1: Primary and Key Secondary Efficacy Endpoints at Week 12 (ITT Population, NRI, stratified CMH test).",
            fontsize=8.5,
            fontname="hebo",
            color=dark,
            pad_bottom=4.0,
        )
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Treatment Arm              | Clinical Remission | Endoscopic Impr. | HEMR (Mucosal) | CMH p-value\n"
            "---------------------------------------------------------------------------------------------------\n"
            "Placebo (n=160)            |   11.9% (19/160)   |   18.8% (30/160) |   8.1% (13/160)|     --\n"
            "Zelizumab 200 mg (n=160)   |   29.4% (47/160)   |   40.6% (65/160) |  22.5% (36/160)|  p < 0.001\n"
            "Zelizumab 400 mg (n=160)   |   38.1% (61/160)   |   49.4% (79/160) |  30.6% (49/160)|  p < 0.001",
            fontsize=7.7,
            fontname="cour",
            color=dark,
            pad_bottom=11.0,
        )

        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Table 2: Adverse Events and Subgroup Sensitivity Outcomes through Week 12 (Safety Population, n=480).",
            fontsize=8.5,
            fontname="hebo",
            color=dark,
            pad_bottom=4.0,
        )
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Safety / Subgroup Metric                 | Placebo (n=160) | Zelizumab 200mg | Zelizumab 400mg\n"
            "-----------------------------------------------------------------------------------------------\n"
            "Any Treatment-Emergent AE (TEAE)         |      46.9%      |      44.4%      |      45.6%\n"
            "Serious Adverse Events (SAE)             |       5.6%      |       3.1%      |       3.8%\n"
            "Serious Infections / Opportunistic Inf.  |       1.3%      |       0.6%      |       1.3%\n"
            "Anti-TNF-Refractory Clinical Remission   |       6.8%      |      21.6%      |      31.1%",
            fontsize=7.7,
            fontname="cour",
            color=dark,
            pad_bottom=12.0,
        )

        y = _insert_box(p2, x0, y, x1, "4 Discussion, Limitations, and Exploratory Hypotheses", fontsize=11.0, fontname="hebo", color=dark, pad_bottom=4.0)
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Safety profiles were comparable across arms with no tuberculosis reactivation or malignancy signals during 12-week "
            "induction. Limitations include the 12-week primary window and exclusion of pediatric or acute severe colitis cohorts. "
            "Exploratory Note: Based on prior literature, we speculate that baseline fecal microbiome alpha-diversity signature "
            "may prospectively stratify 52-week sustained responders, though shotgun metagenomic sequencing was not collected in "
            "RELIEF-UC and remains an untested hypothesis for Phase IV studies.",
            fontsize=9.0,
            fontname="helv",
            color=dark,
            pad_bottom=10.0,
        )

        y = _insert_box(p2, x0, y, x1, "5 Conclusion", fontsize=11.0, fontname="hebo", color=dark, pad_bottom=4.0)
        _insert_box(
            p2,
            x0,
            y,
            x1,
            "Selective IL-23R inhibition with Zelizumab (400 mg and 200 mg) produced clinically meaningful, statistically robust "
            "improvements in clinical remission and histologic-endoscopic mucosal healing in moderate-to-severe UC with favorable "
            "short-term tolerability.",
            fontsize=9.0,
            fontname="helv",
            color=dark,
            pad_bottom=6.0,
        )

        doc.set_metadata(
            {
                "title": "Targeted Anti-IL-23R Antibody (Zelizumab) in Moderate-to-Severe Ulcerative Colitis: A Phase III Randomized Double-Blind Placebo-Controlled Trial (RELIEF-UC)",
                "author": "Elena Rostova, Kenji Takahashi, Hao Lin",
                "subject": f"PaperPrism Biomed Demo {DEMO_VERSION}",
            }
        )
        return doc.tobytes()
    finally:
        doc.close()


def build_biomed_demo_analysis(paper_id: str, blocks: dict[str, dict[str, Any]]) -> PaperAnalysisResult:
    """Build a rich Chinese clinical RCT PaperAnalysisResult strictly anchored to real parsed block_ids."""
    a_abs = _find_anchor(blocks, "moderate-to-severe ulcerative colitis")
    a_fig1 = _find_anchor(blocks, "Figure 1: RELIEF-UC Phase III")
    a_elig = _find_anchor(blocks, "1:1:1 ratio to receive intravenous Zelizumab")
    a_dose = _find_anchor(blocks, "Fecal calprotectin (fCal)")
    a_stat = _find_anchor(blocks, "Cochran-Mantel-Haenszel (CMH)")
    a_res = _find_anchor(blocks, "anti-TNF-refractory subgroup")
    a_tab1 = _find_anchor(blocks, "Zelizumab 400 mg (n=160)")
    a_tab2 = _find_anchor(blocks, "Serious Adverse Events (SAE)")
    a_disc = _find_anchor(blocks, "fecal microbiome alpha-diversity signature")

    meta = PaperMeta(
        id=paper_id,
        title="Targeted Anti-IL-23R Antibody (Zelizumab) in Moderate-to-Severe Ulcerative Colitis: A Phase III Randomized Double-Blind Placebo-Controlled Trial (RELIEF-UC)",
        authors=["Elena Rostova", "Kenji Takahashi", "Hao Lin"],
        arxiv_id=None,
        paper_type="clinical_study",
        domain="biomed",
        domain_preset="auto",
        source_type="demo",
        source_id=DEMO_BIOMED_ID,
        source_url=None,
        one_line_summary="在 480 例中重度溃疡性结肠炎（UC）多中心双盲 III 期 RCT 中，选择性抗 IL-23R 单抗 Zelizumab 400 mg 第 12 周临床缓解率达 38.1%（安慰剂 11.9%，p < 0.001），并显著提升组织学-内镜黏膜愈合且安全性与安慰剂相当。",
        core_problem="大量中重度溃疡性结肠炎患者对抗 TNF 生物制剂原发无效或继发失应答，而传统抗 p40 抗体同时阻断 IL-12 与 IL-23 可能削弱宿主 Th1 免疫防御。",
        core_method="开展 64 中心、双盲安慰剂对照 III 期随机试验（n=480），按抗 TNF 治疗史分层 1:1:1 分配至 Zelizumab 400 mg / 200 mg / 安慰剂组，结合中央盲法内镜判读与分层 CMH 意向治疗（ITT/NRI）检验评估疗效与安全终点。",
    )

    nodes = [
        ArchNode(
            id="n_enroll",
            label="中重度 UC 患者入组",
            diff_tag="io",
            group="入组与分层随机化",
            param_state="none",
            in_shape="MMS 5-9",
            out_shape="n=480",
            formula_ref="Sec. 2.1",
            summary="多中心筛选确诊 ≥3 个月、中央盲法内镜评分 ≥2 的中重度 UC 成人患者。",
            details="共纳入 64 家临床中心 480 例成人患者（其中 46.5% 为抗 TNF 经治失败人群），排除急性重症结肠炎与儿童队列。",
            anchor_ids=[a_elig, a_fig1],
            quote="Eligible patients (aged 18-75 years) had confirmed moderate-to-severe ulcerative colitis",
        ),
        ArchNode(
            id="n_rand",
            label="分层 1:1:1 双盲随机",
            diff_tag="backbone",
            group="入组与分层随机化",
            param_state="none",
            in_shape="n=480",
            out_shape="n=160/组",
            formula_ref="Fig. 1",
            summary="按既往抗 TNF 失败史及基线激素使用分层，随机均分至三个治疗臂。",
            details="采用双盲安慰剂对照设计确保组间基线均衡，降低抗 TNF 难治人群比例失衡带来的混杂偏倚。",
            anchor_ids=[a_elig, a_fig1],
            quote="randomly assigned in a 1:1:1 ratio to receive intravenous Zelizumab 400 mg, Zelizumab 200 mg, or placebo",
        ),
        ArchNode(
            id="n_zel400",
            label="Zelizumab 400mg 诱导",
            diff_tag="proposed",
            group="双盲诱导与生物标志物",
            param_state="none",
            in_shape="n=160",
            out_shape="Wk 0/4/8 IV",
            formula_ref="Sec. 2.2",
            summary="高剂量核心干预：特异性阻断 IL-23R α 链抑制 Th17/STAT3 黏膜炎症。",
            details="第 0、4、8 周静脉滴注 400 mg，选择性靶向 IL-23R 而不干扰 IL-12 介导的系统性 Th1 抗感染免疫。",
            anchor_ids=[a_abs, a_dose],
            quote="selectively blocking the IL-23 receptor (IL-23R) alpha-chain to suppress pathogenic Th17",
        ),
        ArchNode(
            id="n_zel200",
            label="Zelizumab 200mg 剂量组",
            diff_tag="modified",
            group="双盲诱导与生物标志物",
            param_state="none",
            in_shape="n=160",
            out_shape="Wk 0/4/8 IV",
            formula_ref="Sec. 2.2",
            summary="中剂量探索臂：评估剂量-效应关系及后续 40 周皮下维持方案衔接。",
            details="同周期静脉给药 200 mg，用以验证疗效是否呈剂量依赖性（29.4% vs 38.1% 临床缓解率）。",
            anchor_ids=[a_elig, a_tab1],
            quote="Zelizumab 200 mg (n=160) | 29.4% (47/160)",
        ),
        ArchNode(
            id="n_placebo",
            label="匹配安慰剂对照组",
            diff_tag="backbone",
            group="双盲诱导与生物标志物",
            param_state="none",
            in_shape="n=160",
            out_shape="Wk 0/4/8 IV",
            formula_ref="Fig. 1",
            summary="标准双盲阴性对照，建立自然波动与安慰剂应答基线（11.9%）。",
            details="同体积同频次静脉安慰剂输注，同时执行一致的中央实验室 fCal 与 hs-CRP 炎症标志物采集。",
            anchor_ids=[a_elig, a_dose],
            quote="Placebo (n=160) | 11.9% (19/160)",
        ),
        ArchNode(
            id="n_endo",
            label="W12 中央盲法内镜判读",
            diff_tag="backbone",
            group="终点判读与统计检验",
            param_state="none",
            in_shape="94.2% 完成",
            out_shape="MMS + HEMR",
            formula_ref="Sec. 2.3",
            summary="独立中央阅片评估改良 Mayo 评分、内镜改善及组织学黏膜愈合。",
            details="同步测定第 4/12 周粪钙卫蛋白（fCal）与超敏 CRP，消除单中心研究者主观评分偏差。",
            anchor_ids=[a_stat, a_res],
            quote="centrally read endoscopic subscore <= 1",
        ),
        ArchNode(
            id="n_cmh",
            label="分层 CMH 检验 (ITT/NRI)",
            diff_tag="loss",
            group="终点判读与统计检验",
            param_state="none",
            in_shape="ITT n=480",
            out_shape="α=0.05 门控",
            formula_ref="Sec. 2.3",
            summary="严格意向治疗分析与无应答填补（NRI），分层控制 I 类错误。",
            details="通过分层 Cochran-Mantel-Haenszel 检验与层级门控策略依次检验主终点及次要终点（p < 0.001）。",
            anchor_ids=[a_stat],
            quote="Intention-to-Treat (ITT) population with stratified Cochran-Mantel-Haenszel (CMH) testing",
        ),
        ArchNode(
            id="n_outcome",
            label="临床缓解与安全终点",
            diff_tag="io",
            group="终点判读与统计检验",
            param_state="none",
            in_shape="Table 1-2",
            out_shape="38.1% vs 11.9%",
            formula_ref="Table 1",
            summary="400mg 组临床缓解 +26.2%、HEMR 30.6%，严重不良事件与安慰剂相近。",
            details="全人群与抗 TNF 难治亚组均显著获益（OR=6.18），且 TEAE（45.6% vs 46.9%）与严重感染（1.3% vs 1.3%）无升高信号。",
            anchor_ids=[a_tab1, a_tab2],
            quote="Zelizumab 400 mg (n=160) | 38.1% (61/160) | 49.4% (79/160) | 30.6% (49/160) | p < 0.001",
        ),
    ]

    edges = [
        ArchEdge(id="e1", source="n_enroll", target="n_rand", kind="flow", label="分层入组"),
        ArchEdge(id="e2", source="n_rand", target="n_zel400", kind="flow", label="400mg"),
        ArchEdge(id="e3", source="n_rand", target="n_zel200", kind="flow", label="200mg"),
        ArchEdge(id="e4", source="n_rand", target="n_placebo", kind="flow", label="安慰剂"),
        ArchEdge(id="e5", source="n_zel400", target="n_endo", kind="flow", label="W12 评估"),
        ArchEdge(id="e6", source="n_zel200", target="n_endo", kind="flow", label="W12 评估"),
        ArchEdge(id="e7", source="n_placebo", target="n_endo", kind="flow", label="盲法对照"),
        ArchEdge(id="e8", source="n_endo", target="n_cmh", kind="loss", label="NRI 统计"),
        ArchEdge(id="e9", source="n_cmh", target="n_outcome", kind="flow", label="主次终点"),
    ]

    graph = ArchitectureGraph(
        diagram_title="RELIEF-UC III 期双盲临床随机试验方案与统计核验流程",
        diagram_mode="experimental_protocol",
        nodes=nodes,
        edges=edges,
    )

    innovations = [
        InnovationItem(
            id="inn_bio_1",
            title="选择性抗 IL-23R 单抗 Zelizumab 显著提升第 12 周临床缓解与黏膜愈合",
            claim="Zelizumab 400 mg 与 200 mg 诱导治疗 12 周可显著提高中重度 UC 患者临床缓解率（38.1%/29.4% vs 11.9%）及组织学-内镜黏膜缓解（HEMR 30.6% vs 8.1%）。",
            diff_from_baseline="相比传统抗 p40 单抗同时阻断 IL-12/IL-23，Zelizumab 选择性靶向 IL-23R α 链抑制 Th17 炎症通路并保留 Th1 宿主免疫。",
            related_node_ids=["n_zel400", "n_zel200", "n_outcome"],
            ablation_evidence="Table 1（n=480 ITT/NRI 分层 CMH 检验）：400 mg 较安慰剂校正差值 +26.2%（95% CI 17.4-35.0，p<0.001），内镜改善 49.4% vs 18.8%（p<0.001），中位 fCal 降幅 76.4% vs 14.8%（p<0.001）。",
            limitations_or_cost="当前报告聚焦 12 周诱导期主终点，40 周维持期长期持久性与免疫原性数据尚未完全披露。",
            status="verified",
            verification_reason="具备 64 中心双盲安慰剂对照设计、n=480 充分样本量、中央盲法内镜判读及 ITT/NRI 分层 CMH 显著性检验（p<0.001），证据等级充分。",
            claim_anchors=[a_abs, a_res],
            ablation_anchors=[a_tab1],
            quote="Zelizumab 400 mg (n=160) | 38.1% (61/160) | 49.4% (79/160) | 30.6% (49/160) | p < 0.001",
        ),
        InnovationItem(
            id="inn_bio_2",
            title="在抗 TNF 经治失败难治亚组中保持显著临床获益",
            claim="在既往抗 TNF 治疗失败的难治性 UC 亚组（n=223）中，Zelizumab 400 mg 仍实现 31.1% 临床缓解率，大幅领先安慰剂（6.8%）。",
            diff_from_baseline="克服了抗 TNF 失应答患者换用同类制剂缓解率低的临床瓶颈。",
            related_node_ids=["n_rand", "n_zel400", "n_outcome"],
            ablation_evidence="Section 3 与 Table 2 亚组分析显示：400 mg 组 vs 安慰剂组 OR = 6.18（95% CI 2.42–15.79，p < 0.001），200 mg 组达 21.6%。",
            limitations_or_cost="亚组样本量相对全人群更小（置信区间较宽），且未与上市 JAK 抑制剂或抗 p19 单抗进行头对头对照。",
            status="verified",
            verification_reason="试验入组前即按抗 TNF 失败史预设分层随机（n=223），Table 2 与正文给出了明确的比值比 OR=6.18、95% CI 及 p<0.001 统计验证。",
            claim_anchors=[a_res],
            ablation_anchors=[a_tab2],
            quote="OR = 6.18, 95% CI 2.42-15.79, p < 0.001",
        ),
        InnovationItem(
            id="inn_bio_3",
            title="12 周诱导期安全性与严重感染发生率与安慰剂相当",
            claim="选择性阻断 IL-23R 未增加治疗期间不良事件、严重不良事件或严重机会性感染风险。",
            diff_from_baseline="相比广谱免疫抑制剂或 JAK 抑制剂，短期感染与严重不良反应风险更低。",
            related_node_ids=["n_placebo", "n_outcome"],
            ablation_evidence="Table 2 安全性人群（n=480）：TEAE 为 45.6%（400mg）/ 44.4%（200mg）vs 46.9%（安慰剂）；SAE 为 3.8% / 3.1% vs 5.6%；严重感染 1.3% / 0.6% vs 1.3%，无结核复发或恶性肿瘤。",
            limitations_or_cost="12 周随访窗口偏短，罕见延迟不良事件（如长期肿瘤风险）需依赖 52 周及更长随访确认。",
            status="verified",
            verification_reason="Table 2 给出了全安全性人群（n=480）三臂并行不良事件、SAE 与严重感染发生率的完整定量对照数据。",
            claim_anchors=[a_disc],
            ablation_anchors=[a_tab2],
            quote="Serious Adverse Events (SAE) | 5.6% | 3.1% | 3.8%",
        ),
        InnovationItem(
            id="inn_bio_4",
            title="基线肠道菌群 α 多样性特征预测 52 周持久应答的生物标志物假设",
            claim="作者在讨论部分推测，基线粪便菌群 α 多样性特征可用于前瞻性筛选 52 周持续临床缓解患者。",
            diff_from_baseline="拟在现有 fCal/hs-CRP 炎症标志物外引入宏基因组菌群分层策略。",
            related_node_ids=["n_endo"],
            ablation_evidence="原文明确说明 RELIEF-UC 并未采集鸟枪法宏基因组测序样本，该猜想未在本试验中检验，留待 IV 期研究验证。",
            limitations_or_cost="缺乏队列验证数据时不可用于临床伴随诊断或用药筛选。",
            status="unverified",
            verification_reason="原文在 Section 4 讨论中明确承认未采集宏基因组菌群数据，属于缺乏实证样本与统计检验的探索性猜想。",
            claim_anchors=[a_disc],
            ablation_anchors=[],
            quote="shotgun metagenomic sequencing was not collected in RELIEF-UC and remains an untested hypothesis",
        ),
    ]

    glossary = [
        GlossaryItem(
            id="bio_term_1",
            term="Zelizumab",
            kind="paper_term",
            plain_meaning="选择性靶向 IL-23 受体（IL-23R）α 链的人源化 IgG1 单克隆抗体药物。",
            context_meaning="本 III 期 RCT 核心试验药物（400 mg 与 200 mg 两个诱导剂量组），用于抑制黏膜 Th17 炎症。",
            first_anchor=a_abs,
            quote="Zelizumab is a humanized IgG1 monoclonal antibody selectively blocking the IL-23 receptor",
        ),
        GlossaryItem(
            id="bio_term_2",
            term="Modified Mayo Score (MMS)",
            kind="paper_term",
            plain_meaning="改良 Mayo 评分：综合排便频率、直肠出血与内镜表现的溃疡性结肠炎活动度标准评分（0–9 分）。",
            context_meaning="本研究入组标准（5–9 分）与第 12 周主要临床缓解终点的核心判定尺标。",
            first_anchor=a_abs,
            quote="480 adults with Modified Mayo Score (MMS) 5-9",
        ),
        GlossaryItem(
            id="bio_term_3",
            term="HEMR",
            kind="paper_term",
            plain_meaning="组织学-内镜黏膜缓解（Histologic-Endoscopic Mucosal Remission），要求镜下与病理切片同时达标。",
            context_meaning="比单纯症状缓解更严格的深度黏膜愈合次要终点（Geboes ≤ 2B.0），400mg 组达 30.6% vs 安慰剂 8.1%。",
            first_anchor=a_stat,
            quote="Histologic-Endoscopic Mucosal Remission (HEMR, Geboes <= 2B.0)",
        ),
        GlossaryItem(
            id="bio_term_4",
            term="Intention-to-Treat (ITT) / NRI",
            kind="paper_term",
            plain_meaning="意向治疗分析与无应答填补：所有随机化受试者均纳入原分组统计，缺失随访者保守计为未缓解。",
            context_meaning="防止脱落偏倚的 III 期注册临床金标准统计策略。",
            first_anchor=a_stat,
            quote="Intention-to-Treat (ITT) population with stratified Cochran-Mantel-Haenszel (CMH) testing and non-responder imputation (NRI)",
        ),
        GlossaryItem(
            id="bio_sym_1",
            term="IL-23R",
            kind="symbol",
            plain_meaning="白细胞介素-23 受体（Interleukin-23 Receptor）。",
            context_meaning="Zelizumab 精准阻断的靶点蛋白，下游调控 STAT3 磷酸化与 Th17/ILC3 促炎反应。",
            first_anchor=a_abs,
            quote="blocking the IL-23 receptor (IL-23R) alpha-chain",
        ),
        GlossaryItem(
            id="bio_sym_2",
            term="fCal",
            kind="symbol",
            plain_meaning="粪钙卫蛋白（Fecal Calprotectin），反映肠道中性粒细胞浸润程度的无创炎症标志物。",
            context_meaning="中央实验室动态监测指标，400 mg 组第 12 周中位 fCal 下降 76.4%（安慰剂仅 14.8%）。",
            first_anchor=a_dose,
            quote="Fecal calprotectin (fCal) and serum high-sensitivity C-reactive protein (hs-CRP)",
        ),
        GlossaryItem(
            id="bio_sym_3",
            term="OR (95% CI)",
            kind="symbol",
            plain_meaning="比值比（Odds Ratio）及其 95% 置信区间，衡量治疗组相对于对照组达到临床终点的胜算倍数。",
            context_meaning="抗 TNF 难治亚组中 400 mg 组相对安慰剂的 OR = 6.18（95% CI 2.42–15.79），证实显著疗效优势。",
            first_anchor=a_res,
            quote="OR = 6.18, 95% CI 2.42-15.79, p < 0.001",
        ),
        GlossaryItem(
            id="bio_sym_4",
            term="CMH",
            kind="symbol",
            plain_meaning="Cochran-Mantel-Haenszel 分层卡方检验。",
            context_meaning="在控制抗 TNF 经治史与激素使用分层因素后，比较各剂量组与安慰剂组缓解率差异的主统计检验方法。",
            first_anchor=a_stat,
            quote="stratified Cochran-Mantel-Haenszel (CMH) testing",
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


def _draw_econ_framework_diagram(page: fitz.Page, top_y: float) -> float:
    """Draw a vector causal identification framework diagram on page 1 for demo-econ-v1."""
    diag_h = 128.0
    frame = fitz.Rect(50, top_y, 562, top_y + diag_h)
    page.draw_rect(frame, color=(0.86, 0.84, 0.78), fill=(1.0, 0.99, 0.97), width=0.9)

    boxes = [
        (fitz.Rect(62, top_y + 38, 152, top_y + 88), (0.99, 0.94, 0.85), (0.76, 0.45, 0.08), "Municipal E-Bidding\nStaggered Reform"),
        (fitz.Rect(174, top_y + 14, 286, top_y + 56), (0.92, 0.96, 1.0), (0.16, 0.42, 0.76), "Staggered DID &\nCallaway-Sant'Anna"),
        (fitz.Rect(174, top_y + 70, 286, top_y + 112), (0.94, 0.91, 0.99), (0.45, 0.25, 0.76), "Broadband Fiber IV\n(1st-Stage F=41.8)"),
        (fitz.Rect(310, top_y + 38, 422, top_y + 88), (0.89, 0.97, 0.93), (0.10, 0.52, 0.38), "Mechanisms: Verifiable\nCashflow & Faster Pay"),
        (fitz.Rect(444, top_y + 38, 550, top_y + 88), (0.95, 0.96, 0.98), (0.28, 0.34, 0.44), "SME Bank Credit\n+9.4% & Placebo"),
    ]
    for rect, fill_c, border_c, label in boxes:
        page.draw_rect(rect, color=border_c, fill=fill_c, width=1.1)
        rc = page.insert_textbox(
            fitz.Rect(rect.x0 + 3, rect.y0 + 7, rect.x1 - 3, rect.y1 - 3),
            label,
            fontsize=7.8,
            fontname="hebo",
            color=(0.14, 0.16, 0.20),
            align=fitz.TEXT_ALIGN_CENTER,
        )
        if rc < 0:
            raise RuntimeError(f"Econ diagram box overflowed: {label!r}")

    arrow_color = (0.38, 0.34, 0.28)
    segments = [
        ((152, top_y + 55), (174, top_y + 35)),
        ((152, top_y + 72), (174, top_y + 91)),
        ((286, top_y + 35), (310, top_y + 55)),
        ((286, top_y + 91), (310, top_y + 72)),
        ((422, top_y + 63), (444, top_y + 63)),
    ]
    for p1, p2 in segments:
        page.draw_line(fitz.Point(*p1), fitz.Point(*p2), color=arrow_color, width=1.0)
        page.draw_circle(fitz.Point(*p2), 2.0, color=arrow_color, fill=arrow_color)

    return top_y + diag_h + 6.0


def generate_econ_demo_pdf_bytes() -> bytes:
    """Dynamically synthesize a realistic 2-page Economics / Social Science causal empirical PDF for demo-econ-v1."""
    doc = fitz.open()
    try:
        dark = (0.10, 0.12, 0.18)
        muted = (0.35, 0.38, 0.45)
        x0, x1 = 50.0, 562.0

        # ==================== PAGE 1 ====================
        p1 = doc.new_page(width=612, height=792)
        y = 34.0

        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Digital Public Procurement and Small-Firm Credit Access: Quasi-Experimental Evidence from Municipal E-Bidding Reforms",
            fontsize=13.8,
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
            "Clara Vance, Ming-Chao Zhou, David Okafor  |  Applied Micro & Public Finance Lab  |  Working Paper 2025-14",
            fontsize=8.8,
            fontname="helv",
            color=muted,
            align=fitz.TEXT_ALIGN_CENTER,
            pad_bottom=10.0,
        )

        y = _insert_box(p1, x0, y, x1, "Abstract", fontsize=10.8, fontname="hebo", color=dark, pad_bottom=3.0)
        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Information asymmetry and weak collateral severely restrict bank credit for small and medium enterprises (SMEs). "
            "We exploit the staggered municipal rollout across 142 prefecture-level cities of mandatory digital public procurement "
            "(E-Bidding) platforms between 2014 and 2022 as a quasi-natural experiment on a panel of N = 18,420 SMEs. Using "
            "staggered Difference-in-Differences (DID) and Callaway-Sant'Anna estimators, we find that municipal E-Bidding adoption "
            "increases SME bank credit volume by 9.4% (p < 0.01) and lowers borrowing spreads by 38 basis points. Effects are "
            "driven by verifiable digital contract trails and a 21.6-day reduction in municipal payment arrears.",
            fontsize=8.9,
            fontname="helv",
            color=dark,
            pad_bottom=9.0,
        )

        y = _insert_box(p1, x0, y, x1, "1 Introduction and Institutional Background", fontsize=10.8, fontname="hebo", color=dark, pad_bottom=3.0)
        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Public procurement accounts for over 12% of local economic output, yet paper-based tendering historically suffered "
            "from opaque contract verification and slow fiscal settlement. Municipal E-Bidding mandates standardized digital bid "
            "submission, open award registries, and automated invoice tracking. Commercial banks can directly verify winning "
            "government receivables online, transforming public contracts into credible quasi-collateral for credit-constrained SMEs.",
            fontsize=8.9,
            fontname="helv",
            color=dark,
            pad_bottom=9.0,
        )

        y = _insert_box(p1, x0, y, x1, "2 Empirical Strategy and Research Framework", fontsize=10.8, fontname="hebo", color=dark, pad_bottom=5.0)
        y = _draw_econ_framework_diagram(p1, y)
        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "Figure 1: Causal identification and mechanism framework linking staggered municipal E-Bidding reforms to SME credit "
            "access via two-way fixed effects, Callaway-Sant'Anna ATT, and instrumental variable verification.",
            fontsize=8.2,
            fontname="helv",
            color=muted,
            pad_bottom=9.0,
        )

        y = _insert_box(p1, x0, y, x1, "2.1 Panel Data and Baseline Staggered DID Specification", fontsize=9.8, fontname="hebo", color=dark, pad_bottom=3.0)
        y = _insert_box(
            p1,
            x0,
            y,
            x1,
            "We match administrative procurement award records with audited SME balance sheets and bank loan registries across "
            "2014-2022 (N = 18,420 firms; 138,150 firm-year observations). Our baseline staggered DID specification estimates:",
            fontsize=8.9,
            fontname="helv",
            color=dark,
            pad_bottom=4.0,
        )
        y = _insert_box(
            p1,
            x0 + 14,
            y,
            x1 - 14,
            "Credit_{i,c,t} = alpha_i + lambda_t + beta_1 * (Treat_c x Post_{c,t}) + X'_{i,t} * gamma + eps_{i,c,t}      (1)",
            fontsize=8.5,
            fontname="cour",
            color=dark,
            pad_bottom=5.0,
        )
        _insert_box(
            p1,
            x0,
            y,
            x1,
            "Here Credit_{i,c,t} is log annual bank loan balance of firm i in city c at year t, alpha_i and lambda_t capture firm "
            "and year fixed effects, and standard errors are clustered at the city level (142 clusters). To avoid heterogeneous "
            "treatment-timing bias in TWFE, we also report Callaway-Sant'Anna Group-Time ATT estimates.",
            fontsize=8.9,
            fontname="helv",
            color=dark,
            pad_bottom=4.0,
        )

        # ==================== PAGE 2 ====================
        p2 = doc.new_page(width=612, height=792)
        y = 38.0

        y = _insert_box(p2, x0, y, x1, "2.2 Instrumental Variable (IV) and Mechanism Decomposition", fontsize=10.2, fontname="hebo", color=dark, pad_bottom=3.0)
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "To address potential endogenous timing of city-level digital reforms, we construct a Bartik-style broadband fiber "
            "backbone instrument Z_{c,t} interacting pre-2010 telecom trunk density with national cloud-procurement rollout waves. "
            "The instrument strongly predicts municipal E-Bidding adoption with a Kleibergen-Paap first-stage F-statistic of 41.8 "
            "(well above the Stock-Yogo threshold of 16.38). We further test two transmission channels: (a) Contract Verifiability "
            "(bank-accessible digital award certificates) and (b) Payment Arrears Reduction (days from invoice to fiscal settlement).",
            fontsize=9.0,
            fontname="helv",
            color=dark,
            pad_bottom=10.0,
        )

        y = _insert_box(p2, x0, y, x1, "3 Empirical Results, Robustness, and Heterogeneity", fontsize=11.0, fontname="hebo", color=dark, pad_bottom=4.0)
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Baseline DID estimates show a statistically and economically significant +9.4% expansion in SME bank credit "
            "(beta_1 = 0.094, SE = 0.021, p < 0.01) and a -38 bps drop in loan interest spreads. Event-study coefficients confirm "
            "parallel pre-trends for years t-4 through t-1 (joint F-test p = 0.64). Callaway-Sant'Anna ATT yields an almost "
            "identical +9.1% effect, and 2SLS IV yields +10.8% (SE = 0.036, p < 0.01).",
            fontsize=9.0,
            fontname="helv",
            color=dark,
            pad_bottom=9.0,
        )

        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Table 1: Baseline Staggered DID, Callaway-Sant'Anna ATT, and 2SLS IV Estimates on Log SME Bank Credit.",
            fontsize=8.5,
            fontname="hebo",
            color=dark,
            pad_bottom=4.0,
        )
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Estimation Specification                 | Coeff (beta_1) | City-Clustered SE | 1st-Stage F / Pre-Trend\n"
            "---------------------------------------------------------------------------------------------------------\n"
            "(1) Baseline TWFE Staggered DID          |    +0.094***   |      (0.021)      | Pre-trend p = 0.64\n"
            "(2) Callaway-Sant'Anna Group-Time ATT    |    +0.091***   |      (0.024)      | Pre-trend p = 0.71\n"
            "(3) 2SLS Broadband Fiber Backbone IV     |    +0.108***   |      (0.036)      | 1st-Stage F = 41.8",
            fontsize=7.6,
            fontname="cour",
            color=dark,
            pad_bottom=11.0,
        )

        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Table 2: Robustness Checks, Random-Rollout Placebo, Mechanisms, and Heterogeneity Analysis.",
            fontsize=8.5,
            fontname="hebo",
            color=dark,
            pad_bottom=4.0,
        )
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Test / Channel / Subgroup                        | Estimate / Result      | Significance\n"
            "---------------------------------------------------------------------------------------------\n"
            "500x Random City-Year Placebo Test               | Mean = +0.002 (0.019)  | p = 0.79 (Null)\n"
            "Mechanism 1: Receivable-Backed Loans Share       | +6.2 percentage points | p < 0.01\n"
            "Mechanism 2: Municipal Payment Delay (Days)      | -21.6 days (-34.2%)    | p < 0.01\n"
            "Heterogeneity: Low-Collateral Young SMEs         | +14.2% bank credit     | p < 0.01",
            fontsize=7.6,
            fontname="cour",
            color=dark,
            pad_bottom=12.0,
        )

        y = _insert_box(p2, x0, y, x1, "4 Limitations and External Validity", fontsize=11.0, fontname="hebo", color=dark, pad_bottom=4.0)
        y = _insert_box(
            p2,
            x0,
            y,
            x1,
            "Our firm-level credit registry covers formal commercial bank loans and does not capture informal trade credit or "
            "shadow-banking substitution. Moreover, while enhanced fiscal transparency could plausibly compress long-run "
            "sovereign municipal bond yield spreads through improved tax compliance, we do not observe secondary bond market "
            "pricing in our panel and leave macro fiscal-spillover testing to future research.",
            fontsize=9.0,
            fontname="helv",
            color=dark,
            pad_bottom=10.0,
        )

        y = _insert_box(p2, x0, y, x1, "5 Conclusion", fontsize=11.0, fontname="hebo", color=dark, pad_bottom=4.0)
        _insert_box(
            p2,
            x0,
            y,
            x1,
            "Digitizing municipal public procurement significantly relieves SME financing constraints by creating bank-verifiable "
            "receivable records and shortening fiscal payment cycles, with largest gains accruing to collateral-constrained firms.",
            fontsize=9.0,
            fontname="helv",
            color=dark,
            pad_bottom=6.0,
        )

        doc.set_metadata(
            {
                "title": "Digital Public Procurement and Small-Firm Credit Access: Quasi-Experimental Evidence from Municipal E-Bidding Reforms",
                "author": "Clara Vance, Ming-Chao Zhou, David Okafor",
                "subject": f"PaperPrism Econ Demo {DEMO_VERSION}",
            }
        )
        return doc.tobytes()
    finally:
        doc.close()


def build_econ_demo_analysis(paper_id: str, blocks: dict[str, dict[str, Any]]) -> PaperAnalysisResult:
    """Build a rich Chinese economics causal-inference PaperAnalysisResult anchored to real parsed block_ids."""
    a_abs = _find_anchor(blocks, "staggered municipal rollout across 142 prefecture-level cities")
    a_fig1 = _find_anchor(blocks, "Figure 1: Causal identification")
    a_data = _find_anchor(blocks, "138,150 firm-year observations")
    a_eq1 = _find_anchor(blocks, "Credit_{i,c,t} = alpha_i + lambda_t")
    a_iv = _find_anchor(blocks, "first-stage F-statistic of 41.8")
    a_res = _find_anchor(blocks, "parallel pre-trends for years t-4 through t-1")
    a_tab1 = _find_anchor(blocks, "Callaway-Sant'Anna Group-Time ATT")
    a_tab2 = _find_anchor(blocks, "500x Random City-Year Placebo Test")
    a_limit = _find_anchor(blocks, "sovereign municipal bond yield spreads")

    meta = PaperMeta(
        id=paper_id,
        title="Digital Public Procurement and Small-Firm Credit Access: Quasi-Experimental Evidence from Municipal E-Bidding Reforms",
        authors=["Clara Vance", "Ming-Chao Zhou", "David Okafor"],
        arxiv_id=None,
        paper_type="empirical_analysis",
        domain="econ_social",
        domain_preset="auto",
        source_type="demo",
        source_id=DEMO_ECON_ID,
        source_url=None,
        one_line_summary="基于 142 个地级市 2014–2022 年渐进式电子招投标改革与 18,420 家中小企业面板数据，利用交错 DID、Callaway-Sant'Anna 估计量与光纤工具变量证实：政府采购数字化使中小企业银行信贷增长 9.4%、融资利差下降 38 bps。",
        core_problem="中小企业普遍面临信息不对称与缺乏硬抵押物的融资约束，传统纸质政府采购合同核验困难且财政回款滞后，难以转化为银行可采信的信用资产。",
        core_method="以 142 城强制推行电子招投标作为准自然实验，构建双向固定效应交错 DID 与异质性稳健 Callaway-Sant'Anna ATT 估计，辅以宽带光纤 Bartik 工具变量（F=41.8）与 500 次随机安慰剂检验识别因果效应及传导机制。",
    )

    nodes = [
        ArchNode(
            id="n_shock",
            label="地级市电子招投标改革",
            diff_tag="io",
            group="制度冲击与面板样本",
            param_state="none",
            in_shape="142 城 · 2014-2022",
            out_shape="N=18,420 企",
            formula_ref="Sec. 2.1",
            summary="交错推行强制电子招投标、公开中标登记与线上发票追踪制度。",
            details="匹配行政中标记录、审计资产负债表与银行信贷登记库，构成 138,150 条企业-年度平衡/非平衡面板观测。",
            anchor_ids=[a_abs, a_data],
            quote="staggered municipal rollout across 142 prefecture-level cities",
        ),
        ArchNode(
            id="n_did",
            label="基准交错 DID 模型",
            diff_tag="backbone",
            group="因果识别与内生性处理",
            param_state="none",
            in_shape="138,150 观测",
            out_shape="β1=+0.094***",
            formula_ref="Eq. (1)",
            summary="控制企业固定效应 α_i 与年份固定效应 λ_t，地级市层面聚类标准误。",
            details="Eq. (1): Credit_{i,c,t} = alpha_i + lambda_t + beta_1*(Treat_c x Post_{c,t}) + X'_{i,t}gamma + eps_{i,c,t}，事前 t-4 至 t-1 平行趋势联合检验 p=0.64。",
            anchor_ids=[a_eq1, a_res],
            quote="Credit_{i,c,t} = alpha_i + lambda_t + beta_1 * (Treat_c x Post_{c,t})",
        ),
        ArchNode(
            id="n_cs_att",
            label="Callaway-Sant'Anna ATT",
            diff_tag="modified",
            group="因果识别与内生性处理",
            param_state="none",
            in_shape="交错处理组",
            out_shape="+0.091***",
            formula_ref="Table 1",
            summary="消除传统 TWFE 在交错处理时点下的负权重与异质性偏误。",
            details="组别-时期加权平均处理效应估计值为 +9.1%（SE=0.024，事前趋势 p=0.71），与基准 DID 高度一致。",
            anchor_ids=[a_tab1, a_fig1],
            quote="(2) Callaway-Sant'Anna Group-Time ATT | +0.091*** | (0.024)",
        ),
        ArchNode(
            id="n_iv",
            label="宽带光纤 Bartik 工具变量",
            diff_tag="proposed",
            group="因果识别与内生性处理",
            param_state="none",
            in_shape="2010前干线密度",
            out_shape="F=41.8 / +10.8%",
            formula_ref="Sec. 2.2",
            summary="构造外生宽带干线交互工具变量排除城市改革时点内生性。",
            details="Kleibergen-Paap 第一阶段 F=41.8（远超 Stock-Yogo 16.38 临界值），2SLS 估计信贷增幅 +10.8%（p<0.01）。",
            anchor_ids=[a_iv, a_tab1],
            quote="Kleibergen-Paap first-stage F-statistic of 41.8",
        ),
        ArchNode(
            id="n_mech_verify",
            label="机制1：可核验数字应收账款",
            diff_tag="proposed",
            group="传导机制与异质性",
            param_state="none",
            in_shape="公开中标数据",
            out_shape="应收质押 +6.2pp",
            formula_ref="Table 2",
            summary="银行可直接线上核验政府中标合同，将政府订单转化为准抵押物。",
            details="商业银行面向中小企业的应收账款质押贷款占比显著提升 6.2 个百分点（p<0.01），有效缓解信息不对称。",
            anchor_ids=[a_iv, a_tab2],
            quote="Mechanism 1: Receivable-Backed Loans Share | +6.2 percentage points | p < 0.01",
        ),
        ArchNode(
            id="n_mech_pay",
            label="机制2：财政回款账期缩短",
            diff_tag="proposed",
            group="传导机制与异质性",
            param_state="none",
            in_shape="线上发票追踪",
            out_shape="-21.6 天 (-34.2%)",
            formula_ref="Table 2",
            summary="自动化财政结算追踪将回款拖欠压缩 21.6 天，改善企业现金流。",
            details="更稳定可预期的现金流降低了银行违约风险溢价，使中小企业借款利差平均下降 38 个基点。",
            anchor_ids=[a_abs, a_tab2],
            quote="Mechanism 2: Municipal Payment Delay (Days) | -21.6 days (-34.2%) | p < 0.01",
        ),
        ArchNode(
            id="n_robust",
            label="安慰剂与异质性检验",
            diff_tag="loss",
            group="稳健性检验与结果",
            param_state="none",
            in_shape="500次随机抽样",
            out_shape="安慰剂 p=0.79",
            formula_ref="Table 2",
            summary="随机城市-年份安慰剂检验回归零值，低抵押年轻企业获益最大。",
            details="500 次置换安慰剂均值 +0.002（p=0.79）排除偶然趋势干扰；缺乏抵押物的年轻中小企业信贷增幅达 +14.2%。",
            anchor_ids=[a_tab2],
            quote="500x Random City-Year Placebo Test | Mean = +0.002 (0.019) | p = 0.79",
        ),
        ArchNode(
            id="n_credit_out",
            label="中小企业银行信贷扩张",
            diff_tag="io",
            group="稳健性检验与结果",
            param_state="none",
            in_shape="融资约束缓解",
            out_shape="+9.4% / -38bps",
            formula_ref="Table 1",
            summary="核心结果变量：银行贷款余额提升 9.4%，融资利率利差下降 38 bps。",
            details="在基准 DID、CS-ATT 与 2SLS IV 三种识别策略下结论方向与量级高度稳健。",
            anchor_ids=[a_abs, a_res, a_tab1],
            quote="increases SME bank credit volume by 9.4% (p < 0.01) and lowers borrowing spreads by 38 basis points",
        ),
    ]

    edges = [
        ArchEdge(id="e1", source="n_shock", target="n_did", kind="flow", label="交错冲击"),
        ArchEdge(id="e2", source="n_shock", target="n_cs_att", kind="flow", label="无偏加权"),
        ArchEdge(id="e3", source="n_shock", target="n_iv", kind="cross", label="外生工具"),
        ArchEdge(id="e4", source="n_did", target="n_mech_verify", kind="flow", label="信息通道"),
        ArchEdge(id="e5", source="n_iv", target="n_mech_pay", kind="flow", label="回款通道"),
        ArchEdge(id="e6", source="n_cs_att", target="n_mech_verify", kind="skip", label="稳健一致"),
        ArchEdge(id="e7", source="n_mech_verify", target="n_credit_out", kind="flow", label="准抵押品"),
        ArchEdge(id="e8", source="n_mech_pay", target="n_credit_out", kind="flow", label="现金流改善"),
        ArchEdge(id="e9", source="n_credit_out", target="n_robust", kind="loss", label="安慰剂核验"),
    ]

    graph = ArchitectureGraph(
        diagram_title="政府电子采购改革与中小企业信贷可得性因果识别框架",
        diagram_mode="research_framework",
        nodes=nodes,
        edges=edges,
    )

    innovations = [
        InnovationItem(
            id="inn_econ_1",
            title="多重因果识别证实电子招投标显著扩张中小企业银行信贷",
            claim="地级市推行电子招投标改革使中小企业银行贷款余额显著增加 9.4%、融资利差下降 38 个基点。",
            diff_from_baseline="突破既往仅关注采购成本节约的文献，首次在大样本企业-贷款匹配面板上采用 CS-ATT 与光纤 IV 严格识别采购数字化的金融溢出效应。",
            related_node_ids=["n_did", "n_cs_att", "n_iv", "n_credit_out"],
            ablation_evidence="Table 1 显示 TWFE DID (+0.094***, 平行趋势 p=0.64)、Callaway-Sant'Anna ATT (+0.091***, 平行趋势 p=0.71) 与 2SLS IV (+0.108***, 第一阶段 F=41.8) 高度一致；Table 2 500 次随机安慰剂检验均值为 +0.002 (p=0.79)。",
            limitations_or_cost="信贷登记库仅覆盖正规商业银行贷款，未观测非正规商业信用或影子银行替代效应。",
            status="verified",
            verification_reason="同时通过事前平行趋势检验（p=0.64/0.71）、异质性稳健 CS-ATT 估计、强工具变量（F=41.8）与 500 次随机安慰剂检验，因果识别链条完整严密。",
            claim_anchors=[a_abs, a_res],
            ablation_anchors=[a_tab1, a_tab2],
            quote="(3) 2SLS Broadband Fiber Backbone IV | +0.108*** | (0.036) | 1st-Stage F = 41.8",
        ),
        InnovationItem(
            id="inn_econ_2",
            title="“可核验数字合同 + 回款提速”双传导机制定量拆解",
            claim="电子招投标通过提高中标应收账款的可核验性（+6.2pp 应收质押贷款占比）与缩短财政回款账期（-21.6 天）两条渠道改善银行授信意愿。",
            diff_from_baseline="将笼统的“数字化红利”拆解为可独立观测的信息核验渠道与现金流渠道。",
            related_node_ids=["n_mech_verify", "n_mech_pay"],
            ablation_evidence="Table 2 机制检验表明：应收账款质押贷款占比提升 +6.2 个百分点（p<0.01），市政回款延迟缩短 21.6 天（降幅 34.2%，p<0.01）。",
            limitations_or_cost="未进一步区分大型国有银行与城商行在接入政府采购数据接口上的异质性响应速度。",
            status="verified",
            verification_reason="Table 2 对两条中介机制分别给出了直接的量化回归系数与 p<0.01 统计显著性支持。",
            claim_anchors=[a_iv],
            ablation_anchors=[a_tab2],
            quote="Mechanism 2: Municipal Payment Delay (Days) | -21.6 days (-34.2%) | p < 0.01",
        ),
        InnovationItem(
            id="inn_econ_3",
            title="低抵押年轻中小企业在信贷扩张中受益最为显著",
            claim="相较抵押物充足的成熟企业，缺乏硬抵押品的年轻中小企业信贷增幅高达 +14.2%，印证“数字合同替代传统抵押物”假说。",
            diff_from_baseline="明确界定政府采购数字化对普惠金融的精准靶向人群。",
            related_node_ids=["n_robust", "n_credit_out"],
            ablation_evidence="Table 2 异质性回归显示：Low-Collateral Young SMEs 组银行信贷增长 +14.2%（p<0.01），显著高于全样本 +9.4% 均值。",
            limitations_or_cost="依赖抵押率中位数分组，对未中标同行业竞争企业的潜在挤出效应讨论有限。",
            status="verified",
            verification_reason="Table 2 异质性检验提供了明确的分组估计值（+14.2%，p<0.01），与理论机制预测方向完全吻合。",
            claim_anchors=[a_tab2],
            ablation_anchors=[a_tab2],
            quote="Heterogeneity: Low-Collateral Young SMEs | +14.2% bank credit | p < 0.01",
        ),
        InnovationItem(
            id="inn_econ_4",
            title="采购透明化压缩地方市政债长期利差的宏观财政溢出猜想",
            claim="作者在局限性章节推测，电子招投标带来的财政与税收透明化可能在长期压缩地方市政债券发行利差。",
            diff_from_baseline="试图将微观企业信贷效应外推至宏观地方主权/市政债券定价领域。",
            related_node_ids=["n_shock"],
            ablation_evidence="原文明确承认面板数据中未包含二级债券市场定价观测，未开展任何债券利差实证回归，留待后续研究。",
            limitations_or_cost="市政债利差受宏观利率周期与隐性担保影响巨大，缺乏独立识别策略易受混淆。",
            status="unverified",
            verification_reason="原文在 Section 4 明确指出数据中缺乏二级债券市场定价变量，该宏观溢出主张无实证回归与稳健性检验支撑。",
            claim_anchors=[a_limit],
            ablation_anchors=[],
            quote="we do not observe secondary bond market pricing in our panel and leave macro fiscal-spillover testing to future research",
        ),
    ]

    glossary = [
        GlossaryItem(
            id="econ_term_1",
            term="Staggered DID",
            kind="paper_term",
            plain_meaning="交错双重差分模型：利用不同地区在不同年份分批实施同一政策的时间差来识别净因果效应。",
            context_meaning="本文核心基准识别策略，利用 142 个地级市 2014–2022 年分批落地电子招投标的准自然实验。",
            first_anchor=a_abs,
            quote="staggered Difference-in-Differences (DID)",
        ),
        GlossaryItem(
            id="econ_term_2",
            term="Callaway-Sant'Anna Group-Time ATT",
            kind="paper_term",
            plain_meaning="按政策实施队列与时期分别估计并加权的异质性稳健双重差分估计量。",
            context_meaning="用于修正传统双向固定效应（TWFE）在多期交错改革中可能出现的“坏对照组/负权重”偏误（估计值 +9.1%）。",
            first_anchor=a_tab1,
            quote="Callaway-Sant'Anna Group-Time ATT",
        ),
        GlossaryItem(
            id="econ_term_3",
            term="Bartik Broadband Fiber IV",
            kind="paper_term",
            plain_meaning="份额移动法（Bartik）工具变量：用历史通信干线分布与全国数字化浪潮交互构造外生冲击。",
            context_meaning="缓解城市自主选择推行电子招投标的内生性偏误，第一阶段 Kleibergen-Paap F = 41.8。",
            first_anchor=a_iv,
            quote="Bartik-style broadband fiber backbone instrument Z_{c,t}",
        ),
        GlossaryItem(
            id="econ_term_4",
            term="Random-Rollout Placebo Test",
            kind="paper_term",
            plain_meaning="随机改革时点安慰剂检验：人为打乱政策城市与年份重复回归，验证显著结果并非虚假趋势。",
            context_meaning="500 次置换回归平均估计值为 +0.002（p=0.79），反向证实基准结论高度稳健。",
            first_anchor=a_tab2,
            quote="500x Random City-Year Placebo Test",
        ),
        GlossaryItem(
            id="econ_sym_1",
            term="β_1 (Treat_c × Post_{c,t})",
            kind="symbol",
            plain_meaning="政策处理虚拟变量与实施后时期交互项的核心回归系数。",
            context_meaning="度量电子招投标对企业对数银行贷款余额的平均处理效应（基准估计 +0.094，即 +9.4%）。",
            first_anchor=a_eq1,
            quote="beta_1 * (Treat_c x Post_{c,t})",
        ),
        GlossaryItem(
            id="econ_sym_2",
            term="α_i, λ_t",
            kind="symbol",
            plain_meaning="企业个体固定效应与年份时间固定效应。",
            context_meaning="在 Eq. (1) 中分别吸收不随时间变化的企业固有特征与全国共同宏观金融冲击。",
            first_anchor=a_eq1,
            quote="Credit_{i,c,t} = alpha_i + lambda_t",
        ),
        GlossaryItem(
            id="econ_sym_3",
            term="Z_{c,t}",
            kind="symbol",
            plain_meaning="地级市 c 在年份 t 的外生宽带光纤工具变量。",
            context_meaning="在 2SLS 第一阶段预测市政电子招投标落地概率，排除地方政府主动择时改革的内生性。",
            first_anchor=a_iv,
            quote="instrument Z_{c,t} interacting pre-2010 telecom trunk density",
        ),
        GlossaryItem(
            id="econ_sym_4",
            term="Kleibergen-Paap F",
            kind="symbol",
            plain_meaning="聚类标准误下检验工具变量相关强度的第一阶段弱工具变量统计量。",
            context_meaning="本文 F = 41.8 远高于 Stock-Yogo 10% 偏误临界值 16.38，排除了弱工具变量问题。",
            first_anchor=a_iv,
            quote="Kleibergen-Paap first-stage F-statistic of 41.8",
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


_DEMO_REGISTRY: dict[str, dict[str, Any]] = {
    DEMO_PAPER_ID: {
        "id": DEMO_PAPER_ID,
        "title": "Gated Sparse-Context Attention: Efficient Long-Sequence Modeling via Adaptive Token Routing",
        "domain": "ai_cs",
        "domain_label": "AI / 计算机",
        "summary": "长上下文门控稀疏注意力架构（GSCA）：含矢量架构图、Eq. (1)-(3) 推导与完整 Table 1/2 消融核验。",
        "badge": "架构图谱 · 消融核验",
        "filename": DEMO_FILENAME,
        "arxiv_id": DEMO_ARXIV_ID,
        "source_type": "arxiv",
        "source_id": DEMO_ARXIV_ID,
        "source_url": f"https://arxiv.org/abs/{DEMO_ARXIV_ID}",
        "required_snippets": DEMO_REQUIRED_SNIPPETS,
        "pdf_builder": generate_demo_pdf_bytes,
        "analysis_builder": build_demo_analysis,
    },
    DEMO_BIOMED_ID: {
        "id": DEMO_BIOMED_ID,
        "title": "Targeted Anti-IL-23R Antibody (Zelizumab) in Moderate-to-Severe Ulcerative Colitis (RELIEF-UC)",
        "domain": "biomed",
        "domain_label": "生物医药 / 临床",
        "summary": "480 例多中心双盲 III 期临床 RCT 试验：含随机分组流程图、分层 CMH 显著性与安全性对照表。",
        "badge": "临床 RCT · 实验流程",
        "filename": DEMO_BIOMED_FILENAME,
        "arxiv_id": None,
        "source_type": "demo",
        "source_id": DEMO_BIOMED_ID,
        "source_url": None,
        "required_snippets": DEMO_BIOMED_REQUIRED_SNIPPETS,
        "pdf_builder": generate_biomed_demo_pdf_bytes,
        "analysis_builder": build_biomed_demo_analysis,
    },
    DEMO_ECON_ID: {
        "id": DEMO_ECON_ID,
        "title": "Digital Public Procurement and Small-Firm Credit Access: Quasi-Experimental Evidence",
        "domain": "econ_social",
        "domain_label": "经济 / 社科实证",
        "summary": "142 城电子招投标改革与 18,420 家企业面板实证：含交错 DID、CS-ATT、光纤 IV 与安慰剂稳健性检验。",
        "badge": "因果识别 · 稳健性检验",
        "filename": DEMO_ECON_FILENAME,
        "arxiv_id": None,
        "source_type": "demo",
        "source_id": DEMO_ECON_ID,
        "source_url": None,
        "required_snippets": DEMO_ECON_REQUIRED_SNIPPETS,
        "pdf_builder": generate_econ_demo_pdf_bytes,
        "analysis_builder": build_econ_demo_analysis,
    },
}


def list_available_demos() -> list[DemoPaperOption]:
    """Return metadata for all built-in zero-API-key interdisciplinary demo papers."""
    return [
        DemoPaperOption(
            id=spec["id"],
            title=spec["title"],
            domain=spec["domain"],
            domain_label=spec["domain_label"],
            summary=spec["summary"],
            badge=spec["badge"],
        )
        for spec in _DEMO_REGISTRY.values()
    ]


def create_or_get_demo_paper(
    parser: PyMuPDFParser | None = None,
    demo_id: str | None = None,
) -> dict[str, Any]:
    """Ensure the selected built-in demo PDF + aligned Chinese analysis exist and are complete in SQLite."""
    ensure_data_dirs()
    target_id = (demo_id or "").strip() or DEMO_PAPER_ID
    spec = _DEMO_REGISTRY.get(target_id)
    if spec is None:
        raise ValueError(f"未知的内置示例论文 ID：{target_id}")

    existing = db.get_paper(target_id)
    if _is_demo_record_fresh(existing, required_snippets=spec["required_snippets"]):
        assert existing is not None
        return existing

    pdf_bytes = spec["pdf_builder"]()
    sha256 = hashlib.sha256(pdf_bytes).hexdigest()
    paper_id = target_id

    pdf_path = get_pdfs_dir() / f"{paper_id}.pdf"
    pdf_path.write_bytes(pdf_bytes)

    fig_dir = get_figures_dir() / paper_id
    active_parser = parser or PyMuPDFParser()
    parsed = active_parser.parse(pdf_path, paper_id=paper_id, figures_dir=fig_dir)

    blocks_map = {b.block_id: b.model_dump() for b in parsed.blocks}
    figures_list = [f.model_dump() for f in parsed.figures]
    analysis = spec["analysis_builder"](paper_id, blocks_map)

    return db.upsert_paper(
        paper_id=paper_id,
        sha256=sha256,
        title=analysis.paper_meta.title,
        filename=spec["filename"],
        arxiv_id=spec["arxiv_id"],
        source_type=spec["source_type"],
        source_id=spec["source_id"],
        source_url=spec["source_url"],
        page_count=parsed.page_count,
        status="analyzed",
        is_scanned=parsed.is_scanned,
        pdf_path=db.to_relative_pdf_path(paper_id),
        blocks=blocks_map,
        figures=figures_list,
        method_pages=parsed.method_pages,
        analysis=analysis.model_dump(),
    )


def ensure_fresh_demo_if_exists(paper_id: str, parser: PyMuPDFParser | None = None) -> dict[str, Any] | None:
    """If the requested record is a built-in demo paper and its cached PDF/blocks are stale, heal it automatically."""
    record = db.get_paper(paper_id)
    if record is None:
        return None
    spec = _DEMO_REGISTRY.get(paper_id)
    if spec is not None and not _is_demo_record_fresh(record, required_snippets=spec["required_snippets"]):
        return create_or_get_demo_paper(parser=parser, demo_id=paper_id)
    return record
