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


def _join_block_lines(raw_block: dict[str, Any]) -> tuple[str, float, bool]:
    """Return cleaned text, max font size, and whether the block is predominantly bold."""
    lines_out: list[str] = []
    font_sizes: list[float] = []
    bold_chars = 0
    total_chars = 0

    for line in raw_block.get("lines", []):
        span_texts: list[str] = []
        for span in line.get("spans", []):
            txt = clean_invalid_unicode(str(span.get("text", "")))
            if not txt:
                continue
            span_texts.append(txt)
            size = float(span.get("size", 10.0))
            font_sizes.append(size)
            flags = int(span.get("flags", 0))
            font_name = str(span.get("font", "")).lower()
            is_bold = bool(flags & 16) or ("bold" in font_name) or ("medi" in font_name)
            clean_len = len(txt.strip())
            total_chars += clean_len
            if is_bold:
                bold_chars += clean_len
        line_str = "".join(span_texts).strip()
        if line_str:
            if lines_out and lines_out[-1].endswith("-") and not lines_out[-1].endswith(" -"):
                lines_out[-1] = lines_out[-1][:-1] + line_str
            else:
                lines_out.append(line_str)

    text = re.sub(r"\s+", " ", " ".join(lines_out)).strip()
    max_size = max(font_sizes) if font_sizes else 10.0
    is_mostly_bold = total_chars > 0 and (bold_chars / total_chars) >= 0.6
    return text, max_size, is_mostly_bold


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

    if text_len <= 160 and (
        max_size >= median_size * 1.15
        or (is_bold and (_SECTION_NUM_RE.match(text) or _SECTION_WORD_RE.match(text)))
        or (_SECTION_WORD_RE.match(text) and text_len <= 40)
    ):
        return "heading"

    return "text"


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

                # 2. Sort text blocks in adaptive single/two-column reading order
                text_blocks = [b for b in raw_blocks if b.get("type") == 0]
                text_blocks = sort_blocks_reading_order(text_blocks, pw)

                page_block_idx = 0
                caption_rects: list[tuple[fitz.Rect, str]] = []

                for b in text_blocks:
                    text, max_size, is_bold = _join_block_lines(b)
                    if not text:
                        continue

                    # Suppress fragmented raw table-cell text blocks already captured cleanly by find_tables()
                    b_rect = fitz.Rect(b["bbox"])
                    if any(_rect_overlap_ratio(b_rect, t_rect) >= 0.80 for t_rect in table_rects):
                        continue

                    norm_bbox = _normalize_bbox(b["bbox"], pw, ph)
                    b_type = _classify_block(text, max_size, median_size, is_bold)
                    block_id = f"p{page_num}_b{page_block_idx}"
                    page_block_idx += 1

                    blocks.append(
                        PdfBlock(
                            block_id=block_id,
                            page=page_num,
                            bbox=norm_bbox,
                            text=text,
                            type=b_type,
                        )
                    )
                    raw_plain_chunks.append(text)

                    if page_num == 1 and norm_bbox[1] <= 0.42 and not _ARXIV_WATERMARK_RE.match(text):
                        if 8 <= len(text) <= 220:
                            title_candidates.append((max_size, -norm_bbox[1], text))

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
