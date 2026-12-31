from __future__ import annotations

import hashlib
import json
from functools import lru_cache
from pathlib import Path
from typing import Any

import pymupdf as fitz  # PyMuPDF

from backend.config import ensure_data_dirs, get_figures_dir, get_pdfs_dir
from backend.parsers.pymupdf_parser import PyMuPDFParser
from backend.runtime_paths import get_app_root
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

_DEMO_DATA_FILES: dict[str, str] = {
    DEMO_PAPER_ID: "gsca.json",
    DEMO_BIOMED_ID: "biomed.json",
    DEMO_ECON_ID: "econ.json",
}

_ALIGN_MAP: dict[str, int] = {
    "left": fitz.TEXT_ALIGN_LEFT,
    "center": fitz.TEXT_ALIGN_CENTER,
    "right": fitz.TEXT_ALIGN_RIGHT,
    "justify": fitz.TEXT_ALIGN_JUSTIFY,
}


def _get_demo_data_dir() -> Path:
    """Resolve the read-only directory containing externalized demo paper JSON files.

    Works in source mode, portable source mode, and PyInstaller frozen bundles.
    """
    local_dir = Path(__file__).resolve().parent / "demo_data"
    if local_dir.is_dir():
        return local_dir
    bundled_dir = get_app_root() / "backend" / "services" / "demo_data"
    if bundled_dir.is_dir():
        return bundled_dir
    raise FileNotFoundError(
        f"Demo data directory not found at {local_dir} or {bundled_dir}"
    )


@lru_cache(maxsize=8)
def _load_demo_payload(demo_id: str) -> dict[str, Any]:
    filename = _DEMO_DATA_FILES.get(demo_id)
    if filename is None:
        raise ValueError(f"未知的内置示例论文 ID：{demo_id}")
    data_path = _get_demo_data_dir() / filename
    return json.loads(data_path.read_text(encoding="utf-8"))


# Substrings that MUST exist in the parsed demo blocks; used to auto-heal stale/truncated cached PDFs.
DEMO_REQUIRED_SNIPPETS: tuple[str, ...] = tuple(
    _load_demo_payload(DEMO_PAPER_ID)["registry"]["required_snippets"]
)
DEMO_BIOMED_REQUIRED_SNIPPETS: tuple[str, ...] = tuple(
    _load_demo_payload(DEMO_BIOMED_ID)["registry"]["required_snippets"]
)
DEMO_ECON_REQUIRED_SNIPPETS: tuple[str, ...] = tuple(
    _load_demo_payload(DEMO_ECON_ID)["registry"]["required_snippets"]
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


def _as_rgb(color: list[float] | tuple[float, ...]) -> tuple[float, float, float]:
    return (float(color[0]), float(color[1]), float(color[2]))


def _draw_diagram_from_spec(page: fitz.Page, top_y: float, spec: dict[str, Any]) -> float:
    """Draw a vector schematic diagram from a declarative JSON spec so PyMuPDF extracts it as a real PNG figure."""
    diag_h = float(spec["height"])
    frame = fitz.Rect(50, top_y, 562, top_y + diag_h)
    page.draw_rect(
        frame,
        color=_as_rgb(spec["frame_color"]),
        fill=_as_rgb(spec["frame_fill"]),
        width=float(spec["frame_width"]),
    )

    label_fontsize = float(spec["label_fontsize"])
    label_color = _as_rgb(spec["label_color"])
    overflow_label = str(spec.get("overflow_label") or "Diagram box text overflowed")

    for box in spec["boxes"]:
        bx0, by0, bx1, by1 = box["rect"]
        rect = fitz.Rect(bx0, top_y + by0, bx1, top_y + by1)
        page.draw_rect(
            rect,
            color=_as_rgb(box["border"]),
            fill=_as_rgb(box["fill"]),
            width=1.1,
        )
        rc = page.insert_textbox(
            fitz.Rect(rect.x0 + 3, rect.y0 + 7, rect.x1 - 3, rect.y1 - 3),
            box["label"],
            fontsize=label_fontsize,
            fontname="hebo",
            color=label_color,
            align=fitz.TEXT_ALIGN_CENTER,
        )
        if rc < 0:
            raise RuntimeError(f"{overflow_label}: {box['label']!r}")

    arrow_color = _as_rgb(spec["arrow_color"])
    for p1_raw, p2_raw in spec["segments"]:
        p1 = fitz.Point(p1_raw[0], top_y + p1_raw[1])
        p2 = fitz.Point(p2_raw[0], top_y + p2_raw[1])
        page.draw_line(p1, p2, color=arrow_color, width=1.0)
        page.draw_circle(p2, 2.0, color=arrow_color, fill=arrow_color)

    return top_y + diag_h + float(spec.get("pad_bottom", 6.0))


def _draw_architecture_diagram(page: fitz.Page, top_y: float) -> float:
    """Draw a clean vector architecture diagram on page 1 so PyMuPDF extracts it as a real PNG figure."""
    return _draw_diagram_from_spec(page, top_y, _load_demo_payload(DEMO_PAPER_ID)["pdf"]["diagram"])


def _draw_biomed_protocol_diagram(page: fitz.Page, top_y: float) -> float:
    """Draw a vector clinical RCT protocol diagram on page 1 for demo-biomed-v1."""
    return _draw_diagram_from_spec(page, top_y, _load_demo_payload(DEMO_BIOMED_ID)["pdf"]["diagram"])


def _draw_econ_framework_diagram(page: fitz.Page, top_y: float) -> float:
    """Draw a vector causal identification framework diagram on page 1 for demo-econ-v1."""
    return _draw_diagram_from_spec(page, top_y, _load_demo_payload(DEMO_ECON_ID)["pdf"]["diagram"])


def _generate_pdf_bytes_from_spec(pdf_spec: dict[str, Any]) -> bytes:
    """Dynamically synthesize a demo paper PDF from its declarative JSON specification."""
    doc = fitz.open()
    try:
        colors = {k: _as_rgb(v) for k, v in pdf_spec["colors"].items()}
        base_x0 = float(pdf_spec["x0"])
        base_x1 = float(pdf_spec["x1"])
        diagram_spec = pdf_spec["diagram"]

        for page_spec in pdf_spec["pages"]:
            page = doc.new_page(width=page_spec["width"], height=page_spec["height"])
            y = float(page_spec["start_y"])

            for item in page_spec["items"]:
                if item["type"] == "diagram":
                    y = _draw_diagram_from_spec(page, y, diagram_spec)
                    continue

                inset = float(item.get("x_inset", 0.0))
                raw_color = item["color"]
                color = colors[raw_color] if isinstance(raw_color, str) else _as_rgb(raw_color)
                raw_align = item.get("align", "left")
                align = _ALIGN_MAP[raw_align] if isinstance(raw_align, str) else int(raw_align)
                y = _insert_box(
                    page,
                    base_x0 + inset,
                    y,
                    base_x1 - inset,
                    item["text"],
                    fontsize=float(item["fontsize"]),
                    fontname=item["fontname"],
                    color=color,
                    align=align,
                    pad_bottom=float(item.get("pad_bottom", 8.0)),
                    bottom_margin=float(item.get("bottom_margin", 34.0)),
                )

        meta_spec = pdf_spec["metadata"]
        doc.set_metadata(
            {
                "title": meta_spec["title"],
                "author": meta_spec["author"],
                "subject": f"{meta_spec['subject_prefix']} {DEMO_VERSION}",
            }
        )
        return doc.tobytes()
    finally:
        doc.close()


def generate_demo_pdf_bytes() -> bytes:
    """Dynamically synthesize a realistic, non-truncated 2-page deep learning research paper PDF."""
    return _generate_pdf_bytes_from_spec(_load_demo_payload(DEMO_PAPER_ID)["pdf"])


def generate_biomed_demo_pdf_bytes() -> bytes:
    """Dynamically synthesize a realistic 2-page Phase III Clinical RCT PDF for demo-biomed-v1."""
    return _generate_pdf_bytes_from_spec(_load_demo_payload(DEMO_BIOMED_ID)["pdf"])


def generate_econ_demo_pdf_bytes() -> bytes:
    """Dynamically synthesize a realistic 2-page Economics / Social Science causal empirical PDF for demo-econ-v1."""
    return _generate_pdf_bytes_from_spec(_load_demo_payload(DEMO_ECON_ID)["pdf"])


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


def _build_analysis_from_spec(
    paper_id: str,
    blocks: dict[str, dict[str, Any]],
    analysis_spec: dict[str, Any],
) -> PaperAnalysisResult:
    """Hydrate a PaperAnalysisResult from static JSON data with dynamically resolved block anchors."""
    anchors = {
        key: _find_anchor(blocks, *needles)
        for key, needles in analysis_spec["anchor_needles"].items()
    }

    meta = PaperMeta(id=paper_id, **analysis_spec["paper_meta"])

    graph_spec = analysis_spec["architecture_graph"]
    nodes = [
        ArchNode(
            **{k: v for k, v in node.items() if k != "anchor_keys"},
            anchor_ids=[anchors[key] for key in node["anchor_keys"]],
        )
        for node in graph_spec["nodes"]
    ]
    edges = [ArchEdge(**edge) for edge in graph_spec["edges"]]
    graph = ArchitectureGraph(
        diagram_title=graph_spec["diagram_title"],
        diagram_mode=graph_spec["diagram_mode"],
        nodes=nodes,
        edges=edges,
    )

    innovations = [
        InnovationItem(
            **{
                k: v
                for k, v in inn.items()
                if k not in {"claim_anchor_keys", "ablation_anchor_keys"}
            },
            claim_anchors=[anchors[key] for key in inn["claim_anchor_keys"]],
            ablation_anchors=[anchors[key] for key in inn["ablation_anchor_keys"]],
        )
        for inn in analysis_spec["innovations"]
    ]

    glossary = [
        GlossaryItem(
            **{k: v for k, v in item.items() if k != "first_anchor_key"},
            first_anchor=anchors[item["first_anchor_key"]],
        )
        for item in analysis_spec["glossary_and_symbols"]
    ]

    demo_usage = UsageStats(**analysis_spec["usage_stats"])

    return PaperAnalysisResult(
        paper_meta=meta,
        architecture_graph=graph,
        innovations=innovations,
        glossary_and_symbols=glossary,
        usage_stats=demo_usage,
    )


def build_demo_analysis(paper_id: str, blocks: dict[str, dict[str, Any]]) -> PaperAnalysisResult:
    """Build a rich Chinese PaperAnalysisResult strictly anchored to the real parsed block_ids."""
    return _build_analysis_from_spec(paper_id, blocks, _load_demo_payload(DEMO_PAPER_ID)["analysis"])


def build_biomed_demo_analysis(paper_id: str, blocks: dict[str, dict[str, Any]]) -> PaperAnalysisResult:
    """Build a rich Chinese clinical RCT PaperAnalysisResult strictly anchored to real parsed block_ids."""
    return _build_analysis_from_spec(paper_id, blocks, _load_demo_payload(DEMO_BIOMED_ID)["analysis"])


def build_econ_demo_analysis(paper_id: str, blocks: dict[str, dict[str, Any]]) -> PaperAnalysisResult:
    """Build a rich Chinese economics causal-inference PaperAnalysisResult anchored to real parsed block_ids."""
    return _build_analysis_from_spec(paper_id, blocks, _load_demo_payload(DEMO_ECON_ID)["analysis"])


def _build_demo_registry() -> dict[str, dict[str, Any]]:
    builders = {
        DEMO_PAPER_ID: (generate_demo_pdf_bytes, build_demo_analysis),
        DEMO_BIOMED_ID: (generate_biomed_demo_pdf_bytes, build_biomed_demo_analysis),
        DEMO_ECON_ID: (generate_econ_demo_pdf_bytes, build_econ_demo_analysis),
    }
    registry: dict[str, dict[str, Any]] = {}
    for demo_id, (pdf_builder, analysis_builder) in builders.items():
        reg = dict(_load_demo_payload(demo_id)["registry"])
        reg["required_snippets"] = tuple(reg["required_snippets"])
        reg["pdf_builder"] = pdf_builder
        reg["analysis_builder"] = analysis_builder
        registry[demo_id] = reg
    return registry


_DEMO_REGISTRY: dict[str, dict[str, Any]] = _build_demo_registry()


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
