from __future__ import annotations

from abc import ABC, abstractmethod
from pathlib import Path
from pydantic import BaseModel, Field

from backend.schemas import PdfBlock, PdfFigure


class ParsedDoc(BaseModel):
    title: str
    page_count: int
    blocks: list[PdfBlock] = Field(default_factory=list)
    figures: list[PdfFigure] = Field(default_factory=list)
    method_pages: list[int] = Field(default_factory=list)
    is_scanned: bool = False
    full_text: str = ""


class BaseParser(ABC):
    """Pluggable PDF parser interface for future MinerU / Docling adapters."""

    @abstractmethod
    def parse(
        self,
        pdf_path: Path,
        *,
        paper_id: str | None = None,
        figures_dir: Path | None = None,
    ) -> ParsedDoc:
        """Parse a PDF into structured blocks, figures, and metadata."""
        raise NotImplementedError
