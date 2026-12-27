from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, Field, field_validator


BlockType = Literal["text", "heading", "equation", "caption", "table"]
PaperType = Literal["architecture", "multimodal", "training_method", "theory_or_survey"]
DiagramMode = Literal["network_architecture", "training_pipeline", "method_flow"]
DiffTag = Literal["backbone", "proposed", "modified", "loss", "io"]
ParamState = Literal["trainable", "frozen", "none"]
EdgeKind = Literal["flow", "skip", "cross", "loss"]
InnovationStatus = Literal["verified", "unverified"]
GlossaryKind = Literal["paper_term", "symbol"]
DiagnosticAction = Literal["open_settings", "retry", "upload_local", "none"]


class PdfBlock(BaseModel):
    block_id: str
    page: int = Field(..., ge=1)
    bbox: list[float] = Field(..., min_length=4, max_length=4)
    text: str
    type: BlockType = "text"

    @field_validator("bbox")
    @classmethod
    def validate_bbox(cls, value: list[float]) -> list[float]:
        clamped = [round(max(0.0, min(1.0, float(v))), 6) for v in value]
        if clamped[2] < clamped[0]:
            clamped[0], clamped[2] = clamped[2], clamped[0]
        if clamped[3] < clamped[1]:
            clamped[1], clamped[3] = clamped[3], clamped[1]
        return clamped


class PdfFigure(BaseModel):
    figure_id: str
    page: int = Field(..., ge=1)
    bbox: list[float] = Field(..., min_length=4, max_length=4)
    width: int = Field(..., ge=1)
    height: int = Field(..., ge=1)
    image_url: str
    caption: str | None = None


class PaperMeta(BaseModel):
    id: str = ""
    title: str
    authors: list[str] = Field(default_factory=list)
    arxiv_id: str | None = None
    paper_type: PaperType = "architecture"
    one_line_summary: str
    core_problem: str
    core_method: str


class ArchNode(BaseModel):
    id: str
    label: str
    diff_tag: DiffTag = "backbone"
    group: str = ""
    param_state: ParamState = "none"
    in_shape: str = "N/A"
    out_shape: str = "N/A"
    formula_ref: str | None = None
    summary: str
    details: str | None = None
    anchor_ids: list[str] = Field(default_factory=list)
    quote: str | None = None

    @field_validator("in_shape", "out_shape", mode="before")
    @classmethod
    def default_na(cls, v: object) -> str:
        if v is None:
            return "N/A"
        s = str(v).strip()
        return s if s else "N/A"


class ArchEdge(BaseModel):
    id: str
    source: str
    target: str
    kind: EdgeKind = "flow"
    label: str | None = None


class ArchitectureGraph(BaseModel):
    diagram_title: str
    diagram_mode: DiagramMode = "network_architecture"
    nodes: list[ArchNode] = Field(default_factory=list)
    edges: list[ArchEdge] = Field(default_factory=list)


class InnovationItem(BaseModel):
    id: str
    title: str
    claim: str
    diff_from_baseline: str
    related_node_ids: list[str] = Field(default_factory=list)
    ablation_evidence: str
    limitations_or_cost: str | None = None
    status: InnovationStatus = "unverified"
    verification_reason: str = ""
    claim_anchors: list[str] = Field(default_factory=list)
    ablation_anchors: list[str] = Field(default_factory=list)
    quote: str | None = None


class GlossaryItem(BaseModel):
    id: str
    term: str
    kind: GlossaryKind = "paper_term"
    plain_meaning: str
    context_meaning: str
    first_anchor: str
    quote: str | None = None


class UsageStats(BaseModel):
    provider: str
    model: str
    prompt_tokens: int = 0
    completion_tokens: int = 0
    reasoning_tokens: int = 0
    cached_tokens: int = 0
    total_tokens: int = 0
    estimated_cost_cny: float | None = None
    estimated_cost_usd: float | None = None
    pricing_note: str = ""
    duration_sec: float = 0.0
    requested_reasoning_effort: str = "medium"
    actual_reasoning_effort: str = "model_default"
    reasoning_fallback_reason: str | None = None


class PaperAnalysisResult(BaseModel):
    paper_meta: PaperMeta
    architecture_graph: ArchitectureGraph
    innovations: list[InnovationItem] = Field(default_factory=list)
    glossary_and_symbols: list[GlossaryItem] = Field(default_factory=list)
    usage_stats: UsageStats | None = None


# ---- HTTP API DTOs ----

class HealthResponse(BaseModel):
    status: str = "ok"
    has_env_deepseek: bool
    has_env_gemini: bool


class PaperListItem(BaseModel):
    id: str
    title: str
    filename: str
    arxiv_id: str | None = None
    page_count: int
    status: str
    is_scanned: bool = False
    has_partial: bool = False
    last_provider: str | None = None
    last_model: str | None = None
    created_at: str
    updated_at: str


class PaperUploadResponse(BaseModel):
    id: str
    title: str
    filename: str
    arxiv_id: str | None = None
    page_count: int
    status: str
    cached_analysis: bool
    is_scanned: bool = False


class PartialAnalysis(BaseModel):
    paper_meta: PaperMeta
    glossary_and_symbols: list[GlossaryItem] = Field(default_factory=list)
    provider: str | None = None
    model: str | None = None


class PaperDetailResponse(BaseModel):
    paper: PaperListItem
    blocks: dict[str, PdfBlock]
    figures: list[PdfFigure]
    analysis: PaperAnalysisResult | None = None
    partial_analysis: PartialAnalysis | None = None


class ArxivRequest(BaseModel):
    url_or_id: str = Field(..., min_length=3)


class AnalyzeRequest(BaseModel):
    force: bool = False
    resume: bool = True
    language: str = "zh"


class ModelOption(BaseModel):
    id: str
    display_name: str
    description: str = ""
    supports_vision: bool = False
    supports_thinking: bool = False


class ModelsListResponse(BaseModel):
    provider: str
    models: list[ModelOption] = Field(default_factory=list)
    source: str = "live"


class BalanceInfo(BaseModel):
    currency: str
    total_balance: str
    granted_balance: str = "0.00"
    topped_up_balance: str = "0.00"


class AccountBalanceResponse(BaseModel):
    supported: bool
    provider: str
    is_available: bool | None = None
    balances: list[BalanceInfo] = Field(default_factory=list)
    message: str


class GraphEditRequest(BaseModel):
    instruction: str = Field(..., min_length=1, max_length=2000)


class GraphEditResponse(BaseModel):
    architecture_graph: ArchitectureGraph
    usage_stats: UsageStats


class ErrorDiagnostic(BaseModel):
    code: str
    title: str
    message: str
    causes: list[str] = Field(default_factory=list)
    solutions: list[str] = Field(default_factory=list)
    retryable: bool = False
    action: DiagnosticAction = "none"
