from __future__ import annotations

import base64
import re
import statistics
import zlib
from pathlib import Path
from typing import Any

import pymupdf as fitz  # PyMuPDF
from pydantic import Field

from backend.config import get_figures_dir
from backend.parsers.base import BaseParser, ParsedDoc
from backend.schemas import BlockType, PdfBlock, PdfFigure


class PyMuPDFParsedDoc(ParsedDoc):
    """Extended ParsedDoc carrying rendered scanned page images when is_scanned=True."""

    scanned_page_images: list[dict[str, Any]] = Field(default_factory=list)


class PDFEncryptedError(ValueError):
    """Raised when a PDF requires a password and cannot be read."""


class PDFCorruptedError(ValueError):
    """Raised when a PDF is damaged or unreadable by PyMuPDF."""


_CAPTION_RE = re.compile(
    r"^(?:"
    r"(?:extended\s+data\s+|supplementary\s+)?(?:figure|fig\.?|table|tab\.?|scheme|chart|plate|algorithm|box)\s*[sS]?\d+(?:[\.\-]\d+)*"
    r"|(?:附?图|附?表|算法)\s*[sS\d]+(?:[\.\-]\d+)*"
    r")",
    re.IGNORECASE,
)
_SECTION_NUM_RE = re.compile(
    r"^(?:"
    r"(?:\d+(?:\.\d+)*|[IVX]+)\.?\s+"
    r"|[一二三四五六七八九十]+[、.．]\s*"
    r"|[（(][一二三四五六七八九十\d]+[)）]\s*"
    r"|第[一二三四五六七八九十\d]+[章节部分]\s*"
    r")[A-Za-z\u4e00-\u9fff]"
)
_SECTION_WORD_RE = re.compile(
    r"^(?:"
    # English AI/CS + general
    r"abstract|introduction|related\s+work|literature\s+review|background|institutional\s+background|"
    r"preliminaries|method|methods|methodology|approach|architecture|model|framework|"
    r"experiments?|experimental\s+(?:setup|section|procedures?|methods?|design)|"
    r"results?(?:\s+and\s+discussion)?|ablation(?:\s+study)?|analysis|discussion|limitations?|"
    r"conclusion|conclusions|references|bibliography|appendix|supplementary|"
    # Biomed / Life sciences
    r"materials?\s+and\s+methods?|methods?\s+and\s+materials?|patients?\s+and\s+methods?|"
    r"study\s+design|clinical\s+(?:trial|methods?)|cohort|participants?|subjects?|statistical\s+analysis|star\s+methods?|"
    # Physics / Chemistry / Materials
    r"synthesis|characterization|computational\s+(?:details?|methods?)|fabrication|theoretical\s+model(?:ing)?|"
    # Engineering
    r"system\s+(?:design|architecture|model|overview)|implementation|simulation|prototype|performance\s+evaluation|problem\s+formulation|"
    # Economics / Finance / Social sciences
    r"data(?:\s+and\s+(?:methodology|sample|variables))?|empirical\s+(?:strategy|analysis|results?|framework)|"
    r"identification(?:\s+strategy)?|robustness(?:\s+checks?|\s+tests?)?|heterogeneity|mechanism(?:\s+analysis)?|"
    r"hypotheses?|econometric\s+model|baseline\s+results?|"
    # Chinese academic sections
    r"摘\s*要|引\s*言|绪\s*论|问题提出|研究背景|文献综述|相关研究|理论基础|理论分析|研究假设|"
    r"研究方法|材料与方法|实验材料|实验方法|研究设计|模型构建|模型设定|识别策略|数据来源|数据与方法|变量说明|"
    r"实证分析|实证结果|基准回归|稳健性检验|异质性分析|机制检验|机制分析|实验结果|结果与分析|结果与讨论|"
    r"讨\s*论|结\s*论|结论与展望|结论与启示|政策建议|研究局限|参考文献|致\s*谢|附\s*录"
    r")(?:\b|[\s:：]|$)",
    re.IGNORECASE,
)
_METHOD_HEADING_RE = re.compile(
    r"(?:method|methodology|architecture|model|approach|framework|overview|"
    r"algorithm|formulation|pipeline|training|design|proposed|"
    r"materials?\s+and\s+methods?|patients?\s+and\s+methods?|study\s+design|star\s+methods?|"
    r"experimental\s+(?:section|procedure|protocol|methods?)|synthesis|characterization|computational\s+details?|"
    r"identification(?:\s+strategy)?|empirical\s+strategy|econometric|system\s+design|implementation|mechanism|"
    r"研究方法|材料与方法|实验方法|实验材料|研究设计|模型构建|模型设定|识别策略|系统设计|制备|合成|机理|机制)",
    re.IGNORECASE,
)
_EQUATION_NUM_RE = re.compile(r"\(\d+\)\s*$")
_MATH_TOKENS_RE = re.compile(
    r"(?:[=≈≤≥≠∈∉∀∃∑∏∫√∇∆∂⊤⊥⊗⊙⊕λθαβγσμϵε]|softmax|argmax|argmin|exp\(|log\(|\\frac|\|\|)",
    re.IGNORECASE,
)
_ARXIV_WATERMARK_RE = re.compile(r"^arXiv:\d{4}\.\d{4,5}", re.IGNORECASE)
_INVALID_UNICODE_RE = re.compile(r"[\x00\ud800-\udfff]")
_CJK_CHAR_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]")
_SENTENCE_END_RE = re.compile(r"[。！？.!?…][”’\"'）)\]】》」』]*$")
_LIST_ITEM_START_RE = re.compile(
    r"^(?:[•▪■●◆○◇◦\*]\s+"
    r"|[-–—]\s+"
    r"|\d+[.、]\s+"
    r"|(?:（\d+）|\(\d+\)|\d+[)）])\s*"
    r"|[①②③④⑤⑥⑦⑧⑨⑩]\s*)"
)
_HEADING_PREFIX_STRIP_RE = re.compile(
    r"^(?:"
    r"(?:\d+(?:\.\d+)*|[IVX]+)\.?\s+"
    r"|[一二三四五六七八九十]+[、.．]\s*"
    r"|[（(][一二三四五六七八九十\d]+[)）]\s*"
    r"|第[一二三四五六七八九十\d]+[章节部分]\s*"
    r")"
)


def clean_invalid_unicode(text: str) -> str:
    """Strip null bytes and lone UTF-16 surrogates that corrupt JSON / SQLite / LLM payloads."""
    if not text:
        return ""
    cleaned = _INVALID_UNICODE_RE.sub("", text)
    return cleaned.encode("utf-8", errors="ignore").decode("utf-8", errors="ignore")


def _clamp01(v: float) -> float:
    return round(max(0.0, min(1.0, v)), 6)


def _normalize_bbox(bbox: tuple[float, float, float, float] | list[float], width: float, height: float) -> list[float]:
    w = max(width, 1.0)
    h = max(height, 1.0)
    x0, y0, x1, y1 = float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3])
    return [_clamp01(x0 / w), _clamp01(y0 / h), _clamp01(x1 / w), _clamp01(y1 / h)]


def _rect_overlap_ratio(inner: fitz.Rect, outer: fitz.Rect) -> float:
    inter = inner & outer
    if inter.is_empty or inner.get_area() <= 0:
        return 0.0
    return float(inter.get_area() / inner.get_area())


def _join_line_texts(lines: list[str]) -> str:
    """Join visual lines into coherent text without inserting spaces between CJK characters."""
    out = ""
    for raw in lines:
        seg = re.sub(r"\s+", " ", raw).strip()
        if not seg:
            continue
        if not out:
            out = seg
            continue
        # De-hyphenate English line-wrap hyphens (e.g. "mem-" + "ory" -> "memory")
        if (
            out.endswith("-")
            and not out.endswith(" -")
            and not out.endswith("--")
            and len(out) >= 2
            and out[-2].isascii()
            and out[-2].isalpha()
            and seg[0].isascii()
            and seg[0].isalpha()
        ):
            out = out[:-1] + seg
            continue
        # Avoid spurious spaces across CJK / full-width punctuation line wraps
        if _CJK_CHAR_RE.match(out[-1]) or _CJK_CHAR_RE.match(seg[0]):
            out = out + seg
        else:
            out = out + " " + seg
    return out.strip()


def _extract_block_lines_info(raw_block: dict[str, Any]) -> dict[str, Any]:
    """Extract per-visual-line geometry, merged same-row fragments, text, and font statistics."""
    raw_items: list[dict[str, Any]] = []
    weighted_sizes: list[float] = []
    max_size = 0.0
    bold_chars = 0
    total_chars = 0

    for line in raw_block.get("lines", []):
        span_texts: list[str] = []
        line_sizes: list[float] = []
        line_x0 = float("inf")
        line_y0 = float("inf")
        line_x1 = float("-inf")
        line_y1 = float("-inf")

        for span in line.get("spans", []):
            txt = clean_invalid_unicode(str(span.get("text", "")))
            if not txt:
                continue
            span_texts.append(txt)
            size = float(span.get("size", 10.0))
            if size > max_size:
                max_size = size
            clean_len = len(txt.strip())
            if clean_len > 0:
                line_sizes.append(size)
                weighted_sizes.extend([size] * min(clean_len, 40))
            flags = int(span.get("flags", 0))
            font_name = str(span.get("font", "")).lower()
            is_bold = bool(flags & 16) or ("bold" in font_name) or ("medi" in font_name)
            total_chars += clean_len
            if is_bold:
                bold_chars += clean_len
            sb = span.get("bbox")
            if sb and len(sb) == 4 and txt.strip():
                line_x0 = min(line_x0, float(sb[0]))
                line_y0 = min(line_y0, float(sb[1]))
                line_x1 = max(line_x1, float(sb[2]))
                line_y1 = max(line_y1, float(sb[3]))

        line_str = "".join(span_texts).strip()
        if not line_str:
            continue

        lb = line.get("bbox")
        if line_x0 == float("inf") and lb and len(lb) == 4:
            line_x0, line_y0, line_x1, line_y1 = [float(v) for v in lb]
        elif line_x0 == float("inf"):
            bb = raw_block.get("bbox", [0.0, 0.0, 0.0, 0.0])
            line_x0, line_y0, line_x1, line_y1 = [float(v) for v in bb]

        raw_items.append(
            {
                "text": line_str,
                "bbox": [line_x0, line_y0, line_x1, line_y1],
                "font_size": statistics.median(line_sizes) if line_sizes else (max_size or 10.0),
            }
        )

    # Sort top-to-bottom and merge fragments sitting on the same visual baseline
    raw_items.sort(key=lambda item: (round(item["bbox"][1], 1), item["bbox"][0]))
    visual_lines: list[dict[str, Any]] = []
    for item in raw_items:
        if not visual_lines:
            visual_lines.append(item)
            continue
        prev = visual_lines[-1]
        pb = prev["bbox"]
        cb = item["bbox"]
        p_h = max(pb[3] - pb[1], 1.0)
        c_h = max(cb[3] - cb[1], 1.0)
        min_h = min(p_h, c_h)
        y_overlap = min(pb[3], cb[3]) - max(pb[1], cb[1])
        y_mid_diff = abs(0.5 * (pb[1] + pb[3]) - 0.5 * (cb[1] + cb[3]))
        same_row = (y_overlap >= 0.45 * min_h) or (y_mid_diff <= 0.45 * min_h)
        if same_row:
            # Order left-to-right on the same visual row
            row_parts = prev.get("_row_parts")
            if row_parts is None:
                row_parts = [(pb[0], prev["text"])]
                prev["_row_parts"] = row_parts
            row_parts.append((cb[0], item["text"]))
            row_parts.sort(key=lambda pair: pair[0])
            prev["text"] = _join_line_texts([p[1] for p in row_parts])
            prev["bbox"] = [
                min(pb[0], cb[0]),
                min(pb[1], cb[1]),
                max(pb[2], cb[2]),
                max(pb[3], cb[3]),
            ]
            prev["font_size"] = max(prev["font_size"], item["font_size"])
        else:
            visual_lines.append(item)

    for vl in visual_lines:
        vl.pop("_row_parts", None)

    text = _join_line_texts([vl["text"] for vl in visual_lines])
    eff_max_size = max_size if max_size > 0 else 10.0
    body_size = statistics.median(weighted_sizes) if weighted_sizes else eff_max_size
    is_mostly_bold = total_chars > 0 and (bold_chars / total_chars) >= 0.6

    if visual_lines:
        bbox = [
            min(vl["bbox"][0] for vl in visual_lines),
            min(vl["bbox"][1] for vl in visual_lines),
            max(vl["bbox"][2] for vl in visual_lines),
            max(vl["bbox"][3] for vl in visual_lines),
        ]
    else:
        bb = raw_block.get("bbox", [0.0, 0.0, 0.0, 0.0])
        bbox = [float(v) for v in bb]

    return {
        "text": text,
        "raw_lines": visual_lines,
        "bbox": bbox,
        "max_size": eff_max_size,
        "body_size": body_size,
        "is_bold": is_mostly_bold,
    }


def _join_block_lines(raw_block: dict[str, Any]) -> tuple[str, float, bool]:
    """Return cleaned text, max font size, and whether the block is predominantly bold."""
    info = _extract_block_lines_info(raw_block)
    return info["text"], info["max_size"], info["is_bold"]


def _classify_block(text: str, max_size: float, median_size: float, is_bold: bool) -> BlockType:
    if _CAPTION_RE.match(text):
        return "caption"

    text_len = len(text)
    math_hits = len(_MATH_TOKENS_RE.findall(text))
    if text_len <= 320 and (
        (_EQUATION_NUM_RE.search(text) and ("=" in text or math_hits >= 1))
        or (math_hits >= 3 and text.count(".") <= 2)
    ):
        return "equation"

    # Standalone concise Chinese/numbered headings (e.g. "三、概念逻辑", "1.2 研究方法")
    # even when the PDF font flags do not mark Kaiti/Heiti as bold.
    is_concise_numbered_heading = False
    if text_len <= 34 and max_size >= median_size * 0.96 and _SECTION_NUM_RE.match(text):
        rest = _HEADING_PREFIX_STRIP_RE.sub("", text).strip()
        is_cjk_sec = bool(
            re.match(r"^(?:[一二三四五六七八九十]+[、.．]|第[一二三四五六七八九十\d]+[章节部分])", text)
        )
        is_plausible_num_sec = bool(
            re.match(r"^(?:[1-9]|1\d|20)(?:\.\d{1,2}){0,2}\.?\s+[A-Z\u4e00-\u9fff]", text)
        )
        is_unit_only = bool(
            re.match(r"^(?:ms|us|ns|s|min|hr|kb|mb|gb|tb|hz|khz|mhz|ghz|mm|cm|km|mg|kg|px|pt|fps)\b", rest, re.IGNORECASE)
        )
        if rest and not is_unit_only and (is_cjk_sec or is_plausible_num_sec) and not re.search(r"[。！？.!?，,；;:：]", rest):
            is_concise_numbered_heading = True

    if text_len <= 160 and (
        max_size >= median_size * 1.15
        or (is_bold and (_SECTION_NUM_RE.match(text) or _SECTION_WORD_RE.match(text)))
        or (_SECTION_WORD_RE.match(text) and text_len <= 40)
        or is_concise_numbered_heading
    ):
        return "heading"

    return "text"


def _classify_page_columns(
    text_blocks: list[dict[str, Any]],
    page_width: float,
) -> tuple[bool, dict[int, str]]:
    """Classify each block as left/right/full and detect genuine two-column layouts."""
    pw = max(page_width, 1.0)
    mid_x = pw * 0.50

    left_col: list[dict[str, Any]] = []
    right_col: list[dict[str, Any]] = []
    col_map: dict[int, str] = {}

    for b in text_blocks:
        x0, _y0, x1, _y1 = [float(v) for v in b["bbox"]]
        width = x1 - x0
        center_x = 0.5 * (x0 + x1)

        spans_center = (x0 < pw * 0.45 and x1 > pw * 0.55) or width > pw * 0.58
        if spans_center:
            col_map[id(b)] = "full"
        elif x1 <= pw * 0.55 and center_x < mid_x:
            left_col.append(b)
            col_map[id(b)] = "left"
        elif x0 >= pw * 0.45 and center_x > mid_x:
            right_col.append(b)
            col_map[id(b)] = "right"
        else:
            col_map[id(b)] = "full"

    is_two_column = False
    if len(left_col) >= 2 and len(right_col) >= 2:
        l_min_y = min(float(b["bbox"][1]) for b in left_col)
        l_max_y = max(float(b["bbox"][3]) for b in left_col)
        r_min_y = min(float(b["bbox"][1]) for b in right_col)
        r_max_y = max(float(b["bbox"][3]) for b in right_col)
        overlap_y = min(l_max_y, r_max_y) - max(l_min_y, r_min_y)
        if overlap_y > 40.0:
            is_two_column = True

    if not is_two_column:
        for b in text_blocks:
            col_map[id(b)] = "full"

    return is_two_column, col_map


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = int(round((len(ordered) - 1) * max(0.0, min(1.0, pct))))
    return ordered[idx]


def _is_short_centered_line(
    line_bbox: list[float],
    col_left: float,
    col_right: float,
    font_size: float,
) -> bool:
    col_w = max(col_right - col_left, 1.0)
    line_w = line_bbox[2] - line_bbox[0]
    if line_w >= col_w * 0.68:
        return False
    left_margin = line_bbox[0] - col_left
    right_margin = col_right - line_bbox[2]
    if left_margin <= font_size * 1.4 or right_margin <= font_size * 1.4:
        return False
    line_center = 0.5 * (line_bbox[0] + line_bbox[2])
    col_center = 0.5 * (col_left + col_right)
    return abs(line_center - col_center) <= max(font_size * 1.8, col_w * 0.08)


def merge_paragraph_blocks(
    ordered_records: list[dict[str, Any]],
    page_width: float,
    page_height: float,
    median_size: float,
    is_two_column: bool,
) -> list[dict[str, Any]]:
    """
    Merge fragmented single-line (or split-paragraph) text blocks into coherent
    same-column paragraphs while preserving column boundaries, headings, captions,
    equations, list items, and paragraph indents/breaks.
    """
    if len(ordered_records) <= 1:
        return list(ordered_records)

    # Estimate per-column geometry (left/right margins & typical intra-paragraph line gap)
    col_stats: dict[str, dict[str, float | None]] = {}
    for col_name in ("left", "right", "full"):
        col_recs = [
            r
            for r in ordered_records
            if r["col"] == col_name
            and r["type"] == "text"
            and r["raw_lines"]
            and (median_size * 0.78 <= r["body_size"] <= median_size * 1.25)
        ]
        if not col_recs:
            continue

        all_lines = [ln for r in col_recs for ln in r["raw_lines"]]
        max_line_w = max((ln["bbox"][2] - ln["bbox"][0] for ln in all_lines), default=0.0)
        wide_lines = [
            ln for ln in all_lines if (ln["bbox"][2] - ln["bbox"][0]) >= max(max_line_w * 0.45, 60.0)
        ]
        ref_lines = wide_lines if wide_lines else all_lines

        col_left = _percentile([ln["bbox"][0] for ln in ref_lines], 0.15)
        col_right = _percentile([ln["bbox"][2] for ln in ref_lines], 0.85)
        col_width = max(col_right - col_left, max_line_w, 1.0)

        intra_gaps: list[float] = []
        for r in col_recs:
            r_lines = r["raw_lines"]
            for idx in range(len(r_lines) - 1):
                g = r_lines[idx + 1]["bbox"][1] - r_lines[idx]["bbox"][3]
                lh = max(r_lines[idx]["bbox"][3] - r_lines[idx]["bbox"][1], r["body_size"], 8.0)
                if -2.0 <= g <= lh * 1.25:
                    intra_gaps.append(max(0.0, g))

        inter_gaps: list[float] = []
        for idx in range(len(col_recs) - 1):
            prev_l = col_recs[idx]["raw_lines"][-1]["bbox"]
            cur_l = col_recs[idx + 1]["raw_lines"][0]["bbox"]
            g = cur_l[1] - prev_l[3]
            lh = max(prev_l[3] - prev_l[1], col_recs[idx]["body_size"], 8.0)
            if 0.0 <= g <= lh * 1.35:
                inter_gaps.append(g)

        col_stats[col_name] = {
            "col_left": col_left,
            "col_right": col_right,
            "col_width": col_width,
            "intra_gap": statistics.median(intra_gaps) if intra_gaps else None,
            "inter_gap": _percentile(inter_gaps, 0.30) if inter_gaps else None,
        }

    merged: list[dict[str, Any]] = []

    for rec in ordered_records:
        cur = {
            **rec,
            "raw_lines": [
                {"text": ln["text"], "bbox": list(ln["bbox"]), "font_size": ln["font_size"]}
                for ln in rec["raw_lines"]
            ],
            "bbox": list(rec["bbox"]),
        }
        if not merged:
            merged.append(cur)
            continue

        prev = merged[-1]
        should_merge = False

        if (
            prev["type"] == "text"
            and cur["type"] == "text"
            and prev["col"] == cur["col"]
            and prev["raw_lines"]
            and cur["raw_lines"]
        ):
            p_size = prev["body_size"]
            c_size = cur["body_size"]
            min_size = min(p_size, c_size)
            font_sz = max(p_size, c_size, 8.0)

            font_ok = (
                min_size >= median_size * 0.78
                and abs(p_size - c_size) <= max(1.1, 0.14 * min_size)
                and prev["is_bold"] == cur["is_bold"]
            )

            if font_ok:
                prev_last = prev["raw_lines"][-1]["bbox"]
                cur_first = cur["raw_lines"][0]["bbox"]
                line_h = max(
                    prev_last[3] - prev_last[1],
                    cur_first[3] - cur_first[1],
                    font_sz,
                    8.0,
                )

                stats = col_stats.get(prev["col"])
                if stats is not None:
                    col_left = float(stats["col_left"] or min(prev["bbox"][0], cur["bbox"][0]))
                    col_right = float(stats["col_right"] or max(prev["bbox"][2], cur["bbox"][2]))
                    col_width = float(stats["col_width"] or max(col_right - col_left, 1.0))
                    intra_gap = stats["intra_gap"]
                    inter_gap = stats["inter_gap"]
                else:
                    col_left = min(prev["bbox"][0], cur["bbox"][0])
                    col_right = max(prev["bbox"][2], cur["bbox"][2])
                    col_width = max(col_right - col_left, 1.0)
                    intra_gap = None
                    inter_gap = None

                # Ensure horizontal compatibility (never merge non-overlapping side-by-side fragments)
                x_overlap = min(prev["bbox"][2], cur["bbox"][2]) - max(prev["bbox"][0], cur["bbox"][0])
                horiz_ok = x_overlap > 0 or (
                    cur_first[0] >= col_left - 8.0
                    and cur_first[2] <= col_right + 8.0
                    and (prev_last[2] - prev_last[0]) >= col_width * 0.35
                )

                v_gap = cur_first[1] - prev_last[3]
                if intra_gap is not None:
                    max_v_gap = min(line_h * 1.15, max(float(intra_gap) * 2.1 + 1.5, line_h * 0.48))
                elif inter_gap is not None:
                    max_v_gap = min(line_h * 1.25, max(float(inter_gap) * 1.55 + 1.5, line_h * 0.58))
                else:
                    max_v_gap = line_h * 1.15

                vert_ok = (-0.35 * line_h) <= v_gap <= max_v_gap

                # Ignore page header/footer bands when vertical spacing is suspiciously wide
                near_page_edge = (
                    (prev["bbox"][3] < page_height * 0.08 and cur["bbox"][1] > page_height * 0.09)
                    or (cur["bbox"][1] > page_height * 0.92 and prev["bbox"][3] < page_height * 0.91)
                )

                if horiz_ok and vert_ok and not near_page_edge:
                    prev_text = prev["text"].rstrip()
                    cur_text = cur["text"].lstrip()
                    prev_ends_sentence = bool(_SENTENCE_END_RE.search(prev_text))
                    prev_last_w = prev_last[2] - prev_last[0]
                    cur_first_w = cur_first[2] - cur_first[0]
                    prev_short_right = (col_right - prev_last[2]) >= max(font_sz * 1.8, col_width * 0.10)
                    cur_indented_from_col = (cur_first[0] - col_left) >= max(font_sz * 0.75, 6.0)
                    cur_indented_from_prev = (cur_first[0] - prev_last[0]) >= max(font_sz * 0.65, 5.0)

                    prev_centered = (
                        len(prev["raw_lines"]) == 1
                        and _is_short_centered_line(prev_last, col_left, col_right, font_sz)
                    )
                    cur_centered = (
                        len(cur["raw_lines"]) == 1
                        and _is_short_centered_line(cur_first, col_left, col_right, font_sz)
                    )

                    is_new_indented_para = (
                        cur_indented_from_col
                        and cur_indented_from_prev
                        and (prev_ends_sentence or prev_short_right or len(prev["raw_lines"]) >= 2)
                    )
                    is_completed_short_line = prev_short_right and prev_ends_sentence
                    is_list_start = bool(_LIST_ITEM_START_RE.match(cur_text)) and (
                        prev_ends_sentence
                        or prev_short_right
                        or abs(cur_first[0] - prev_last[0]) >= font_sz * 0.5
                    )
                    is_pair_of_short_fragments = (
                        len(prev["raw_lines"]) == 1
                        and len(cur["raw_lines"]) == 1
                        and prev_last_w < col_width * 0.45
                        and cur_first_w < col_width * 0.45
                        and prev_ends_sentence
                    )
                    exceeds_para_cap = (
                        (len(prev["raw_lines"]) >= 22 or len(prev_text) >= 1600)
                        and prev_ends_sentence
                    )

                    if not (
                        prev_centered
                        or cur_centered
                        or is_new_indented_para
                        or is_completed_short_line
                        or is_list_start
                        or is_pair_of_short_fragments
                        or exceeds_para_cap
                    ):
                        should_merge = True

        if should_merge:
            prev["raw_lines"].extend(cur["raw_lines"])
            prev["text"] = _join_line_texts([ln["text"] for ln in prev["raw_lines"]])
            prev["bbox"] = [
                min(prev["bbox"][0], cur["bbox"][0]),
                min(prev["bbox"][1], cur["bbox"][1]),
                max(prev["bbox"][2], cur["bbox"][2]),
                max(prev["bbox"][3], cur["bbox"][3]),
            ]
            prev["max_size"] = max(prev["max_size"], cur["max_size"])
        else:
            merged.append(cur)

    return merged


def sort_blocks_reading_order(text_blocks: list[dict[str, Any]], page_width: float) -> list[dict[str, Any]]:
    """Adaptive single/two-column reading order sorter to prevent left/right column interleaving."""
    if len(text_blocks) <= 1:
        return list(text_blocks)

    pw = max(page_width, 1.0)
    mid_x = pw * 0.50

    full_width: list[dict[str, Any]] = []
    left_col: list[dict[str, Any]] = []
    right_col: list[dict[str, Any]] = []

    for b in text_blocks:
        x0, _y0, x1, _y1 = [float(v) for v in b["bbox"]]
        width = x1 - x0
        center_x = 0.5 * (x0 + x1)

        spans_center = (x0 < pw * 0.45 and x1 > pw * 0.55) or width > pw * 0.58
        if spans_center:
            full_width.append(b)
        elif x1 <= pw * 0.55 and center_x < mid_x:
            left_col.append(b)
        elif x0 >= pw * 0.45 and center_x > mid_x:
            right_col.append(b)
        else:
            full_width.append(b)

    # Confirm genuine two-column layout: at least 2 left blocks and 2 right blocks with vertical overlap
    is_two_column = False
    if len(left_col) >= 2 and len(right_col) >= 2:
        l_min_y = min(float(b["bbox"][1]) for b in left_col)
        l_max_y = max(float(b["bbox"][3]) for b in left_col)
        r_min_y = min(float(b["bbox"][1]) for b in right_col)
        r_max_y = max(float(b["bbox"][3]) for b in right_col)
        overlap_y = min(l_max_y, r_max_y) - max(l_min_y, r_min_y)
        if overlap_y > 40.0:
            is_two_column = True

    if not is_two_column:
        return sorted(text_blocks, key=lambda b: (round(float(b["bbox"][1]) / 8.0), float(b["bbox"][0])))

    # Partition vertical bands separated by full-width spanning blocks (titles, spanning figures/tables, footers)
    full_sorted = sorted(full_width, key=lambda b: (float(b["bbox"][1]), float(b["bbox"][0])))
    ordered: list[dict[str, Any]] = []
    prev_y = -1e9

    for fw in full_sorted:
        fw_y0 = float(fw["bbox"][1])
        fw_y1 = float(fw["bbox"][3])

        band_left = sorted(
            [b for b in left_col if prev_y <= float(b["bbox"][1]) < fw_y0],
            key=lambda b: (float(b["bbox"][1]), float(b["bbox"][0])),
        )
        band_right = sorted(
            [b for b in right_col if prev_y <= float(b["bbox"][1]) < fw_y0],
            key=lambda b: (float(b["bbox"][1]), float(b["bbox"][0])),
        )
        ordered.extend(band_left)
        ordered.extend(band_right)
        ordered.append(fw)
        prev_y = max(prev_y, fw_y0)

    # Remaining column blocks below the last full-width block
    tail_left = sorted(
        [b for b in left_col if float(b["bbox"][1]) >= prev_y],
        key=lambda b: (float(b["bbox"][1]), float(b["bbox"][0])),
    )
    tail_right = sorted(
        [b for b in right_col if float(b["bbox"][1]) >= prev_y],
        key=lambda b: (float(b["bbox"][1]), float(b["bbox"][0])),
    )
    ordered.extend(tail_left)
    ordered.extend(tail_right)

    # Safety check: preserve all input blocks even if an edge case occurs
    if len(ordered) != len(text_blocks):
        seen_ids = {id(b) for b in ordered}
        for b in text_blocks:
            if id(b) not in seen_ids:
                ordered.append(b)
    return ordered


def detect_is_scanned(plain_text: str, page_count: int) -> bool:
    """Detect likely scanned / image-only PDFs using text density and zlib compressed entropy."""
    stripped = plain_text.strip()
    pages = max(page_count, 1)
    if not stripped:
        return True
    avg_chars = len(stripped) / pages
    if avg_chars < 60:
        return True
    compressed_bytes = len(zlib.compress(stripped.encode("utf-8", errors="ignore")))
    if pages >= 2 and compressed_bytes < 450 and avg_chars < 180:
        return True
    return False


def select_scanned_sample_pages(page_count: int, max_pages: int = 10) -> list[int]:
    """Select up to max_pages 1-indexed pages (all if <= max_pages, else evenly sampled across the document)."""
    if page_count <= 0:
        return []
    if page_count <= max_pages:
        return list(range(1, page_count + 1))
    if max_pages <= 1:
        return [1]
    step = (page_count - 1) / float(max_pages - 1)
    sampled = [int(round(1 + i * step)) for i in range(max_pages)]
    return list(dict.fromkeys(sampled))


class PyMuPDFParser(BaseParser):
    """Fast local PDF parser built on PyMuPDF (fitz) with two-column sorting, tables, and clustered vector figures."""

    def parse(
        self,
        pdf_path: Path,
        *,
        paper_id: str | None = None,
        figures_dir: Path | None = None,
    ) -> ParsedDoc:
        pdf_path = Path(pdf_path)
        try:
            # Open via in-memory bytes so PyMuPDF never holds an OS file lock on Windows if parsing fails
            pdf_bytes = pdf_path.read_bytes()
            doc = fitz.open(stream=pdf_bytes, filetype="pdf")
        except Exception as exc:
            raise PDFCorruptedError(str(exc)) from exc
        try:
            if doc.needs_pass and not doc.authenticate(""):
                raise PDFEncryptedError("PDF is password-protected")
            page_count = len(doc)
            if page_count <= 0:
                raise PDFCorruptedError("PDF contains 0 pages")
            all_font_sizes: list[float] = []
            raw_pages: list[tuple[int, float, float, list[dict[str, Any]]]] = []

            for page_idx in range(page_count):
                page = doc[page_idx]
                page_dict = page.get_text("dict")
                raw_blocks = page_dict.get("blocks", [])
                for b in raw_blocks:
                    if b.get("type") != 0:
                        continue
                    for line in b.get("lines", []):
                        for span in line.get("spans", []):
                            if span.get("text", "").strip():
                                all_font_sizes.append(float(span.get("size", 10.0)))
                raw_pages.append((page_idx + 1, float(page.rect.width), float(page.rect.height), raw_blocks))

            median_size = statistics.median(all_font_sizes) if all_font_sizes else 10.0

            blocks: list[PdfBlock] = []
            figures: list[PdfFigure] = []
            method_pages_set: set[int] = set()
            title_candidates: list[tuple[float, float, str]] = []
            raw_plain_chunks: list[str] = []

            if figures_dir is not None:
                figures_dir.mkdir(parents=True, exist_ok=True)

            for page_num, pw, ph, raw_blocks in raw_pages:
                page = doc[page_num - 1]

                # 1. Extract structured tables via PyMuPDF find_tables()
                table_blocks, table_rects = self._extract_page_tables(page=page, page_num=page_num, pw=pw, ph=ph)

                # 2. Sort text blocks in adaptive single/two-column reading order & merge broken paragraphs
                raw_text_blocks = [b for b in raw_blocks if b.get("type") == 0]
                is_two_col, col_map = _classify_page_columns(raw_text_blocks, pw)
                text_blocks = sort_blocks_reading_order(raw_text_blocks, pw)

                prepared_records: list[dict[str, Any]] = []
                for b in text_blocks:
                    info = _extract_block_lines_info(b)
                    text = info["text"]
                    if not text:
                        continue

                    # Suppress fragmented raw table-cell text blocks already captured cleanly by find_tables()
                    b_rect = fitz.Rect(info["bbox"])
                    if any(_rect_overlap_ratio(b_rect, t_rect) >= 0.80 for t_rect in table_rects):
                        continue

                    b_type = _classify_block(text, info["max_size"], median_size, info["is_bold"])
                    prepared_records.append(
                        {
                            "text": text,
                            "raw_lines": info["raw_lines"],
                            "bbox": info["bbox"],
                            "max_size": info["max_size"],
                            "body_size": info["body_size"],
                            "is_bold": info["is_bold"],
                            "type": b_type,
                            "col": col_map.get(id(b), "full"),
                        }
                    )

                merged_records = merge_paragraph_blocks(
                    prepared_records,
                    page_width=pw,
                    page_height=ph,
                    median_size=median_size,
                    is_two_column=is_two_col,
                )

                page_block_idx = 0
                caption_rects: list[tuple[fitz.Rect, str]] = []
                supports_line_bboxes = "line_bboxes" in PdfBlock.model_fields

                for rec in merged_records:
                    text = rec["text"]
                    b_type = rec["type"]
                    b_rect = fitz.Rect(rec["bbox"])
                    norm_bbox = _normalize_bbox(rec["bbox"], pw, ph)
                    line_bboxes = [
                        _normalize_bbox(ln["bbox"], pw, ph)
                        for ln in rec["raw_lines"]
                        if ln.get("bbox") and len(ln["bbox"]) == 4
                    ]
                    block_id = f"p{page_num}_b{page_block_idx}"
                    page_block_idx += 1

                    block_kwargs: dict[str, Any] = {
                        "block_id": block_id,
                        "page": page_num,
                        "bbox": norm_bbox,
                        "text": text,
                        "type": b_type,
                    }
                    if supports_line_bboxes and line_bboxes:
                        block_kwargs["line_bboxes"] = line_bboxes

                    blocks.append(PdfBlock(**block_kwargs))
                    raw_plain_chunks.append(text)

                    if page_num == 1 and norm_bbox[1] <= 0.42 and not _ARXIV_WATERMARK_RE.match(text):
                        if 8 <= len(text) <= 220:
                            title_candidates.append((rec["max_size"], -norm_bbox[1], text))

                    if b_type == "heading" and _METHOD_HEADING_RE.search(text):
                        method_pages_set.add(page_num)

                    if b_type == "caption":
                        caption_rects.append((b_rect, text))
                        if re.search(
                            r"(?:architecture|overview|framework|pipeline|diagram|model|method|"
                            r"scheme|pathway|workflow|protocol|mechanism|synthesis|study\s+design|"
                            r"流程|架构|框架|机理|通路|示意图|实验设计|结构图)",
                            text,
                            re.IGNORECASE,
                        ):
                            method_pages_set.add(page_num)

                # Append clean Markdown table blocks for this page
                for tb in table_blocks:
                    blocks.append(tb)
                    raw_plain_chunks.append(tb.text)

                # 3. Extract large embedded raster images + clustered vector figures
                if figures_dir is not None and paper_id is not None:
                    page_figs = self._extract_page_figures(
                        doc=doc,
                        page=page,
                        page_num=page_num,
                        paper_id=paper_id,
                        figures_dir=figures_dir,
                        caption_rects=caption_rects,
                        table_rects=table_rects,
                    )
                    figures.extend(page_figs)

            title = self._select_title(title_candidates, doc.metadata, pdf_path)

            if not method_pages_set:
                method_pages = list(range(1, min(page_count, 2) + 1))
            else:
                method_pages = sorted(method_pages_set)[:3]

            plain_joined = "\n".join(raw_plain_chunks)
            is_scanned = detect_is_scanned(plain_joined, page_count)
            full_text = "\n".join(f"[{b.block_id}] {b.text}" for b in blocks)

            scanned_page_images: list[dict[str, Any]] = []
            if is_scanned:
                effective_fig_dir = figures_dir
                if effective_fig_dir is None and paper_id is not None:
                    effective_fig_dir = get_figures_dir() / paper_id
                if effective_fig_dir is not None:
                    effective_fig_dir.mkdir(parents=True, exist_ok=True)
                    sample_pages = select_scanned_sample_pages(page_count, max_pages=10)
                    for pno in sample_pages:
                        try:
                            scan_page = doc[pno - 1]
                            longest = max(float(scan_page.rect.width), float(scan_page.rect.height), 1.0)
                            scale = min(2.0, 1600.0 / longest)
                            pix = scan_page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
                            out_path = effective_fig_dir / f"scan_p{pno}.png"
                            pix.save(str(out_path))
                            entry: dict[str, Any] = {
                                "page": pno,
                                "path": str(out_path),
                            }
                            if paper_id is not None:
                                entry["image_url"] = f"/api/papers/{paper_id}/figures/scan_p{pno}"
                            scanned_page_images.append(entry)
                        except Exception:
                            continue

            return PyMuPDFParsedDoc(
                title=title,
                page_count=page_count,
                blocks=blocks,
                figures=figures,
                method_pages=method_pages,
                is_scanned=is_scanned,
                full_text=full_text,
                scanned_page_images=scanned_page_images,
            )
        finally:
            doc.close()

    def _extract_page_tables(
        self,
        *,
        page: fitz.Page,
        page_num: int,
        pw: float,
        ph: float,
    ) -> tuple[list[PdfBlock], list[fitz.Rect]]:
        table_blocks: list[PdfBlock] = []
        table_rects: list[fitz.Rect] = []
        try:
            finder = page.find_tables()
            tables = list(getattr(finder, "tables", []) or [])
        except Exception:
            return table_blocks, table_rects

        t_idx = 0
        for tab in tables:
            try:
                if getattr(tab, "row_count", 0) < 2 or getattr(tab, "col_count", 0) < 2:
                    continue
                md = clean_invalid_unicode(tab.to_markdown() or "").strip()
                # Skip near-empty spurious grids (e.g., diagram boxes misread as 2x2 empty tables)
                non_sep_chars = re.sub(r"[\|\-\s:<br>]", "", md)
                if len(non_sep_chars) < 20:
                    continue
                t_rect = fitz.Rect(tab.bbox)
                if t_rect.width < pw * 0.20 or t_rect.height < ph * 0.04:
                    continue
                block_id = f"p{page_num}_t{t_idx}"
                t_idx += 1
                table_rects.append(t_rect)
                table_blocks.append(
                    PdfBlock(
                        block_id=block_id,
                        page=page_num,
                        bbox=_normalize_bbox([t_rect.x0, t_rect.y0, t_rect.x1, t_rect.y1], pw, ph),
                        text=md,
                        type="table",
                    )
                )
            except Exception:
                continue
        return table_blocks, table_rects

    def _select_title(
        self,
        candidates: list[tuple[float, float, str]],
        metadata: dict[str, Any] | None,
        pdf_path: Path,
    ) -> str:
        if candidates:
            candidates.sort(key=lambda item: (round(item[0], 1), item[1]), reverse=True)
            best = candidates[0][2].strip()
            if best:
                return best
        meta_title = clean_invalid_unicode(str((metadata or {}).get("title") or ""))
        if meta_title.strip() and len(meta_title.strip()) >= 4:
            return meta_title.strip()
        return pdf_path.stem

    def _extract_page_figures(
        self,
        *,
        doc: fitz.Document,
        page: fitz.Page,
        page_num: int,
        paper_id: str,
        figures_dir: Path,
        caption_rects: list[tuple[fitz.Rect, str]],
        table_rects: list[fitz.Rect],
    ) -> list[PdfFigure]:
        results: list[PdfFigure] = []
        extracted_rects: list[fitz.Rect] = []
        pw = float(page.rect.width)
        ph = float(page.rect.height)
        seen_xrefs: set[int] = set()
        fig_counter = 0

        # 1. Embedded raster images
        for img_info in page.get_images(full=True):
            xref = img_info[0]
            if xref in seen_xrefs:
                continue
            seen_xrefs.add(xref)
            rects = page.get_image_rects(xref)
            if not rects:
                continue
            rect = rects[0]
            if rect.width < pw * 0.18 or rect.height < ph * 0.08:
                continue

            try:
                pix = fitz.Pixmap(doc, xref)
                if pix.n - pix.alpha >= 4:  # CMYK -> RGB
                    pix = fitz.Pixmap(fitz.csRGB, pix)
                if pix.width < 120 or pix.height < 80:
                    continue
                figure_id = f"p{page_num}_fig{fig_counter}"
                fig_counter += 1
                out_path = figures_dir / f"{figure_id}.png"
                pix.save(str(out_path))
                caption = self._match_caption(rect, caption_rects)
                extracted_rects.append(rect)
                results.append(
                    PdfFigure(
                        figure_id=figure_id,
                        page=page_num,
                        bbox=_normalize_bbox([rect.x0, rect.y0, rect.x1, rect.y1], pw, ph),
                        width=pix.width,
                        height=pix.height,
                        image_url=f"/api/papers/{paper_id}/figures/{figure_id}",
                        caption=caption,
                    )
                )
            except Exception:
                continue

        # 2. Vector diagram extraction via PyMuPDF cluster_drawings(x_tolerance=25, y_tolerance=25)
        try:
            clusters = page.cluster_drawings(x_tolerance=25, y_tolerance=25)
        except Exception:
            clusters = []

        for cluster_rect in clusters:
            c_rect = fitz.Rect(cluster_rect)
            if c_rect.width < pw * 0.22 or c_rect.height < ph * 0.08:
                continue
            # Skip full-page decorative borders
            if c_rect.width > pw * 0.96 and c_rect.height > ph * 0.90:
                continue
            # Skip clusters that duplicate already extracted raster images or tables
            if any(_rect_overlap_ratio(c_rect, r) >= 0.55 for r in extracted_rects):
                continue
            if any(_rect_overlap_ratio(c_rect, t) >= 0.55 for t in table_rects):
                continue

            caption = self._match_caption(c_rect, caption_rects)
            # If the page has captions, skip table captions captured as vector boxes
            if caption and re.match(r"^(?:table|tab\.?|附?表)\s*[sS\d]+", caption, re.IGNORECASE):
                continue

            clip = fitz.Rect(
                max(0.0, c_rect.x0 - 8),
                max(0.0, c_rect.y0 - 8),
                min(pw, c_rect.x1 + 8),
                min(ph, c_rect.y1 + 8),
            )
            try:
                pix = page.get_pixmap(clip=clip, matrix=fitz.Matrix(2.0, 2.0), alpha=False)
                figure_id = f"p{page_num}_fig{fig_counter}"
                fig_counter += 1
                out_path = figures_dir / f"{figure_id}.png"
                pix.save(str(out_path))
                extracted_rects.append(clip)
                results.append(
                    PdfFigure(
                        figure_id=figure_id,
                        page=page_num,
                        bbox=_normalize_bbox([clip.x0, clip.y0, clip.x1, clip.y1], pw, ph),
                        width=pix.width,
                        height=pix.height,
                        image_url=f"/api/papers/{paper_id}/figures/{figure_id}",
                        caption=caption,
                    )
                )
            except Exception:
                continue

        return results

    @staticmethod
    def _match_caption(rect: fitz.Rect, caption_rects: list[tuple[fitz.Rect, str]]) -> str | None:
        best_caption: str | None = None
        best_dist = 1e9
        for cap_rect, cap_text in caption_rects:
            dist = min(abs(cap_rect.y0 - rect.y1), abs(rect.y0 - cap_rect.y1))
            if dist < 95 and dist < best_dist:
                best_dist = dist
                best_caption = cap_text
        return best_caption


def render_pages_to_base64(
    pdf_path: Path,
    pages: list[int],
    max_dim: int = 1600,
    jpg_quality: int = 85,
) -> list[tuple[str, str]]:
    """Render selected 1-indexed pages to 1600px JPEG q85 data URLs for multimodal vision LLMs."""
    encoded: list[tuple[str, str]] = []
    doc = fitz.open(str(pdf_path))
    try:
        for pno in pages:
            if pno < 1 or pno > len(doc):
                continue
            page = doc[pno - 1]
            longest = max(page.rect.width, page.rect.height, 1.0)
            scale = min(2.5, max_dim / longest)
            pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
            b64 = base64.b64encode(pix.tobytes("jpeg", jpg_quality=jpg_quality)).decode("ascii")
            encoded.append((f"Page {pno}", f"data:image/jpeg;base64,{b64}"))
    finally:
        doc.close()
    return encoded


def load_figure_images_base64(
    figures_dir: Path,
    figures: list[dict[str, Any]],
    max_images: int = 3,
) -> list[tuple[str, str]]:
    """Load extracted figure PNGs as data URLs for multimodal vision LLMs."""
    out: list[tuple[str, str]] = []
    for fig in figures[:max_images]:
        fig_id = fig.get("figure_id")
        if not fig_id:
            continue
        img_path = figures_dir / f"{fig_id}.png"
        if not img_path.exists():
            continue
        b64 = base64.b64encode(img_path.read_bytes()).decode("ascii")
        label = fig.get("caption") or f"Figure {fig_id} (Page {fig.get('page', '?')})"
        out.append((label, f"data:image/png;base64,{b64}"))
    return out


_SCAN_PNG_RE = re.compile(r"^scan_p(\d+)\.png$", re.IGNORECASE)


def load_scanned_page_images_base64(
    figures_dir: Path,
    *,
    pdf_path: Path | None = None,
    page_count: int = 0,
    max_pages: int = 10,
) -> list[tuple[str, str]]:
    """Load cached scan_p{page}.png files as base64 data URLs, rendering from pdf_path if missing."""
    existing_scans: list[tuple[int, Path]] = []
    if figures_dir.exists():
        for p in figures_dir.iterdir():
            if not p.is_file():
                continue
            m = _SCAN_PNG_RE.match(p.name)
            if m:
                existing_scans.append((int(m.group(1)), p))
    existing_scans.sort(key=lambda item: item[0])

    if not existing_scans and pdf_path is not None and pdf_path.exists():
        figures_dir.mkdir(parents=True, exist_ok=True)
        doc = fitz.open(str(pdf_path))
        try:
            total_pages = len(doc)
            sample_pages = select_scanned_sample_pages(page_count or total_pages, max_pages=max_pages)
            for pno in sample_pages:
                if pno < 1 or pno > total_pages:
                    continue
                page = doc[pno - 1]
                longest = max(float(page.rect.width), float(page.rect.height), 1.0)
                scale = min(2.0, 1600.0 / longest)
                pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
                out_path = figures_dir / f"scan_p{pno}.png"
                pix.save(str(out_path))
                existing_scans.append((pno, out_path))
        finally:
            doc.close()

    out: list[tuple[str, str]] = []
    for pno, img_path in existing_scans[:max_pages]:
        try:
            b64 = base64.b64encode(img_path.read_bytes()).decode("ascii")
            out.append((f"Scanned Page {pno}", f"data:image/png;base64,{b64}"))
        except OSError:
            continue
    return out
