from __future__ import annotations

import base64
import binascii
import math
import re
from typing import Literal
from pydantic import BaseModel, Field, field_validator


BlockType = Literal["text", "heading", "equation", "caption", "table"]

VALID_DOMAIN_PRESETS: tuple[str, ...] = (
    "auto",
    "ai_cs",
    "biomed",
    "phys_chem_mat",
    "engineering",
    "econ_social",
    "general",
)

VALID_CONCRETE_DOMAINS: tuple[str, ...] = (
    "ai_cs",
    "biomed",
    "phys_chem_mat",
    "engineering",
    "econ_social",
    "general",
)

VALID_PAPER_TYPES: tuple[str, ...] = (
    "architecture",
    "multimodal",
    "training_method",
    "theory_or_survey",
    "experimental_study",
    "clinical_study",
    "mechanism_study",
    "empirical_analysis",
    "engineering_design",
    "theoretical_modeling",
    "review_survey",
)

VALID_DIAGRAM_MODES: tuple[str, ...] = (
    "network_architecture",
    "training_pipeline",
    "method_flow",
    "experimental_protocol",
    "mechanism_pathway",
    "research_framework",
    "system_workflow",
    "survey_taxonomy",
)

# Relaxed string types paired with normalization whitelists for multi-domain + legacy compatibility
PaperType = str
DiagramMode = str
DiffTag = Literal["backbone", "proposed", "modified", "loss", "io"]
ParamState = Literal["trainable", "frozen", "none"]
EdgeKind = Literal["flow", "skip", "cross", "loss"]
InnovationStatus = Literal["verified", "unverified"]
InnovationCategory = Literal["innovation", "taxonomy", "comparison", "benchmark", "challenge", "trend"]
GlossaryKind = Literal["paper_term", "symbol"]
DiagnosticAction = Literal["open_settings", "retry", "upload_local", "none"]
RevisionTarget = Literal["flow_graph", "terms", "innovations", "summary", "survey_overview", "auto"]
RevisionMode = Literal["revise", "supplement"]
AnnotationColor = Literal["yellow", "green", "blue", "pink"]
AnnotationKind = Literal["highlight", "note", "bookmark"]


def normalize_domain_preset_value(value: object) -> str:
    raw = str(value or "").strip().lower()
    if raw in VALID_DOMAIN_PRESETS:
        return raw
    return "auto"


def normalize_concrete_domain_value(value: object, *, fallback: str = "ai_cs") -> str:
    raw = str(value or "").strip().lower()
    if raw in VALID_CONCRETE_DOMAINS:
        return raw
    aliases = {
        "ai": "ai_cs",
        "cs": "ai_cs",
        "ml": "ai_cs",
        "dl": "ai_cs",
        "deep_learning": "ai_cs",
        "computer_science": "ai_cs",
        "bio": "biomed",
        "biology": "biomed",
        "medicine": "biomed",
        "medical": "biomed",
        "biomedical": "biomed",
        "life_science": "biomed",
        "life_sciences": "biomed",
        "clinical": "biomed",
        "physics": "phys_chem_mat",
        "chemistry": "phys_chem_mat",
        "materials": "phys_chem_mat",
        "material_science": "phys_chem_mat",
        "phys_chem": "phys_chem_mat",
        "eng": "engineering",
        "mechanical": "engineering",
        "electrical": "engineering",
        "manufacturing": "engineering",
        "systems": "engineering",
        "econ": "econ_social",
        "economics": "econ_social",
        "finance": "econ_social",
        "social": "econ_social",
        "social_science": "econ_social",
        "management": "econ_social",
        "interdisciplinary": "general",
        "other": "general",
    }
    if raw in aliases:
        return aliases[raw]
    return fallback if fallback in VALID_CONCRETE_DOMAINS else "ai_cs"


def normalize_paper_type_value(value: object, *, fallback: str = "architecture") -> str:
    raw = str(value or "").strip().lower()
    if raw in VALID_PAPER_TYPES:
        return raw
    aliases = {
        "survey": "review_survey",
        "review": "review_survey",
        "theory": "theoretical_modeling",
        "empirical": "empirical_analysis",
        "experimental": "experimental_study",
        "clinical": "clinical_study",
        "mechanism": "mechanism_study",
        "engineering": "engineering_design",
    }
    if raw in aliases:
        return aliases[raw]
    return fallback


def normalize_diagram_mode_value(value: object, *, fallback: str = "method_flow") -> str:
    raw = str(value or "").strip().lower()
    if raw in VALID_DIAGRAM_MODES:
        return raw
    return fallback


class PdfBlock(BaseModel):
    block_id: str
    page: int = Field(..., ge=1)
    bbox: list[float] = Field(..., min_length=4, max_length=4)
    line_bboxes: list[list[float]] | None = None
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

    @field_validator("line_bboxes")
    @classmethod
    def validate_line_bboxes(cls, value: list[list[float]] | None) -> list[list[float]] | None:
        if value is None:
            return None
        cleaned: list[list[float]] = []
        for box in value:
            if not isinstance(box, list) or len(box) != 4:
                continue
            clamped = [round(max(0.0, min(1.0, float(v))), 6) for v in box]
            if clamped[2] < clamped[0]:
                clamped[0], clamped[2] = clamped[2], clamped[0]
            if clamped[3] < clamped[1]:
                clamped[1], clamped[3] = clamped[3], clamped[1]
            cleaned.append(clamped)
        return cleaned or None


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
    domain: str = "ai_cs"
    domain_preset: str = "auto"
    source_type: str | None = None
    source_id: str | None = None
    source_url: str | None = None
    one_line_summary: str
    core_problem: str
    core_method: str

    @field_validator("domain", mode="before")
    @classmethod
    def validate_domain(cls, value: object) -> str:
        if value is None or not str(value).strip():
            return "ai_cs"
        return normalize_concrete_domain_value(value, fallback="ai_cs")

    @field_validator("domain_preset", mode="before")
    @classmethod
    def validate_domain_preset(cls, value: object) -> str:
        return normalize_domain_preset_value(value)

    @field_validator("paper_type", mode="before")
    @classmethod
    def validate_paper_type(cls, value: object) -> str:
        raw = str(value or "").strip()
        if not raw:
            return "architecture"
        norm = normalize_paper_type_value(raw, fallback=raw)
        return norm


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

    @field_validator("diagram_mode", mode="before")
    @classmethod
    def validate_diagram_mode(cls, value: object) -> str:
        raw = str(value or "").strip()
        if not raw:
            return "network_architecture"
        return normalize_diagram_mode_value(raw, fallback=raw)


class Anchor(BaseModel):
    block_id: str
    page: int = Field(..., ge=1)
    bbox: list[float] = Field(..., min_length=4, max_length=4)
    quote: str = ""


class InnovationItem(BaseModel):
    id: str
    title: str
    claim: str
    diff_from_baseline: str
    related_node_ids: list[str] = Field(default_factory=list)
    ablation_evidence: str
    limitations_or_cost: str | None = None
    status: InnovationStatus = "unverified"
    category: InnovationCategory | None = None
    verification_reason: str = ""
    claim_anchors: list[str] = Field(default_factory=list)
    ablation_anchors: list[str] = Field(default_factory=list)
    quote: str | None = None


class SurveyMethodFamily(BaseModel):
    id: str
    family_name: str
    core_idea: str
    representative_works: list[str] = Field(default_factory=list)
    pros: str
    cons: str
    best_for: str
    evidence_anchor: Anchor | None = None


class SurveyOverview(BaseModel):
    taxonomy_summary: str
    method_families: list[SurveyMethodFamily] = Field(default_factory=list)
    open_challenges: list[str] = Field(default_factory=list)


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
    survey_overview: SurveyOverview | None = None
    suggested_questions: list[str] = Field(default_factory=list)
    usage_stats: UsageStats | None = None


# ---- HTTP API DTOs ----

class HealthResponse(BaseModel):
    status: str = "ok"
    has_env_deepseek: bool
    has_env_gemini: bool


class UpdateAssetItem(BaseModel):
    name: str
    download_url: str
    size: int = 0


class UpdateCheckResponse(BaseModel):
    status: Literal["ok", "error", "offline"] = "ok"
    current_version: str
    latest_version: str | None = None
    has_update: bool = False
    release_name: str = ""
    release_notes: str = ""
    release_url: str = ""
    published_at: str | None = None
    assets: list[UpdateAssetItem] = Field(default_factory=list)
    checked_at: str
    message: str = ""
    cached: bool = False


class PaperListItem(BaseModel):
    id: str
    title: str
    filename: str
    arxiv_id: str | None = None
    domain: str | None = None
    domain_preset: str | None = None
    paper_type: str | None = None
    source_type: str | None = None
    source_id: str | None = None
    source_url: str | None = None
    page_count: int
    status: str
    tags: list[str] = Field(default_factory=list)
    folder_id: str | None = None
    is_favorite: bool = False
    is_scanned: bool = False
    estimated_tokens: int = 0
    has_partial: bool = False
    last_provider: str | None = None
    last_model: str | None = None
    active_stage: str | None = None
    active_progress: int | None = None
    active_message: str | None = None
    created_at: str
    updated_at: str


class ActiveAnalysisTaskItem(BaseModel):
    paper_id: str
    title: str
    stage: str
    message: str
    progress: int = 0
    provider: str = ""
    model: str = ""
    started_at: str = ""


class BatchUploadErrorItem(BaseModel):
    filename: str
    detail: str


class PaperBatchUploadResponse(BaseModel):
    papers: list[PaperUploadResponse] = Field(default_factory=list)
    errors: list[BatchUploadErrorItem] = Field(default_factory=list)


class PaperUploadResponse(BaseModel):
    id: str
    title: str
    filename: str
    arxiv_id: str | None = None
    source_type: str | None = None
    source_id: str | None = None
    source_url: str | None = None
    page_count: int
    status: str
    cached_analysis: bool
    tags: list[str] = Field(default_factory=list)
    is_favorite: bool = False
    is_scanned: bool = False
    estimated_tokens: int = 0


class PartialAnalysis(BaseModel):
    paper_meta: PaperMeta
    glossary_and_symbols: list[GlossaryItem] = Field(default_factory=list)
    provider: str | None = None
    model: str | None = None
    domain_preset: str | None = None


class InteractionUsageStats(BaseModel):
    calls: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    reasoning_tokens: int = 0
    cached_tokens: int = 0
    total_tokens: int = 0
    last_provider: str | None = None
    last_model: str | None = None
    chat_calls: int = 0
    explain_calls: int = 0
    graph_edit_calls: int = 0
    revision_calls: int = 0


class PaperDetailResponse(BaseModel):
    paper: PaperListItem
    blocks: dict[str, PdfBlock]
    figures: list[PdfFigure]
    analysis: PaperAnalysisResult | None = None
    partial_analysis: PartialAnalysis | None = None
    interaction_usage: InteractionUsageStats = Field(default_factory=InteractionUsageStats)
    can_undo: bool = False
    revision_history_count: int = 0
    tags: list[str] = Field(default_factory=list)
    is_favorite: bool = False
    is_scanned: bool = False
    estimated_tokens: int = 0


class PaperMetaUpdateRequest(BaseModel):
    tags: list[str] | None = None
    is_favorite: bool | None = None
    folder_id: str | None = None


class PaperFolderItem(BaseModel):
    id: str
    name: str
    color: str = "slate"
    sort_order: int = 0
    paper_count: int = 0
    created_at: str
    updated_at: str


class PaperFolderCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=60)
    color: str = "slate"


class PaperFolderUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=60)
    color: str | None = None
    sort_order: int | None = None


class PaperBatchFolderRequest(BaseModel):
    paper_ids: list[str] = Field(default_factory=list)
    folder_id: str | None = None


class PaperBatchFolderResponse(BaseModel):
    updated: int
    folder_id: str | None = None


class PaperModeUpdateRequest(BaseModel):
    survey_mode: bool


class PaperModeUpdateResponse(BaseModel):
    paper_id: str
    paper_type: str
    survey_mode: bool
    analysis: PaperAnalysisResult | None = None


class DemoPaperOption(BaseModel):
    id: str
    title: str
    domain: str
    domain_label: str
    summary: str
    badge: str


class DemoLoadRequest(BaseModel):
    demo_id: str | None = None


class ExplainSelectionRequest(BaseModel):
    selected_text: str
    page: int | None = Field(default=None, ge=1)
    mode: Literal["explain", "translate"] = "explain"
    provider: str | None = None
    api_key: str | None = None
    base_url: str | None = None
    model: str | None = None
    reasoning_effort: str | None = None
    use_vision: bool | None = None


class ExplainSelectionResponse(BaseModel):
    mode: Literal["explain", "translate"]
    selected_text: str
    answer: str
    page: int | None = None
    usage: UsageStats | None = None
    interaction_usage: InteractionUsageStats | None = None


class ChatHistoryItem(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class ChatContextCoverage(BaseModel):
    mode: Literal["full", "full_no_refs", "stratified_full_pages", "vision_pages"] = "full"
    covered_pages: int = 0
    total_pages: int = 0
    covered_blocks: int = 0
    total_blocks: int = 0
    total_chars: int = 0


_CHAT_IMAGE_DATA_URL_RE = re.compile(
    r"^data:image/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$",
    re.IGNORECASE,
)
_MAX_CHAT_IMAGE_BYTES = 8 * 1024 * 1024  # 8 MB decoded per image


class ChatImageInput(BaseModel):
    data_url: str
    caption: str = ""

    @field_validator("data_url", mode="before")
    @classmethod
    def validate_data_url(cls, value: object) -> str:
        raw = str(value or "").strip()
        m = _CHAT_IMAGE_DATA_URL_RE.match(raw)
        if not m:
            raise ValueError("图片格式仅支持 base64 编码的 PNG / JPEG / WebP data URL。")
        mime_sub = m.group(1).lower()
        if mime_sub == "jpg":
            mime_sub = "jpeg"
        b64_clean = re.sub(r"\s+", "", m.group(2))
        if not b64_clean:
            raise ValueError("图片内容不能为空。")
        try:
            decoded = base64.b64decode(b64_clean, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("图片 base64 编码无效。") from exc
        if len(decoded) == 0:
            raise ValueError("图片内容不能为空。")
        if len(decoded) > _MAX_CHAT_IMAGE_BYTES:
            raise ValueError("单张图片大小不能超过 8MB。")
        return f"data:image/{mime_sub};base64,{b64_clean}"

    @field_validator("caption", mode="before")
    @classmethod
    def validate_caption(cls, value: object) -> str:
        return str(value or "").strip()[:200]


class PaperChatRequest(BaseModel):
    question: str = ""
    history: list[ChatHistoryItem] = Field(default_factory=list)
    images: list[ChatImageInput] = Field(default_factory=list, max_length=4)
    session_id: str | None = None
    ignore_session_history: bool = False
    context_mode: Literal["auto", "light", "full"] = "auto"
    provider: str | None = None
    api_key: str | None = None
    base_url: str | None = None
    model: str | None = None
    reasoning_effort: str | None = None
    use_vision: bool | None = None


class ChatSessionMessage(BaseModel):
    id: str
    role: Literal["user", "assistant"]
    content: str
    reasoning: str | None = None
    images: list[ChatImageInput] = Field(default_factory=list)
    anchors: list[Anchor] = Field(default_factory=list)
    suggested_followups: list[str] = Field(default_factory=list)
    context_coverage: ChatContextCoverage | None = None
    usage: UsageStats | None = None
    created_at: str = ""


class ChatSessionItem(BaseModel):
    id: str
    paper_id: str
    title: str
    messages: list[ChatSessionMessage] = Field(default_factory=list)
    message_count: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    created_at: str
    updated_at: str


class ChatSessionCreateRequest(BaseModel):
    title: str | None = None


class AnnotationRect(BaseModel):
    x: float
    y: float
    width: float
    height: float

    @field_validator("x", "y", "width", "height", mode="before")
    @classmethod
    def validate_normalized_coord(cls, value: object) -> float:
        num = float(value)  # type: ignore[arg-type]
        if not math.isfinite(num):
            raise ValueError("Rect coordinate must be a finite number.")
        return round(max(0.0, min(1.0, num)), 6)


class PaperAnnotationItem(BaseModel):
    id: str
    paper_id: str
    page: int = Field(..., ge=1)
    quote: str = ""
    note: str = ""
    color: AnnotationColor = "yellow"
    kind: AnnotationKind = "note"
    rects: list[AnnotationRect] = Field(default_factory=list)
    created_at: str
    updated_at: str


class PaperAnnotationCreateRequest(BaseModel):
    page: int = Field(..., ge=1)
    quote: str = ""
    note: str = ""
    color: AnnotationColor = "yellow"
    kind: AnnotationKind = "note"
    rects: list[AnnotationRect] = Field(default_factory=list)


class PaperAnnotationUpdateRequest(BaseModel):
    quote: str | None = None
    note: str | None = None
    color: AnnotationColor | None = None
    kind: AnnotationKind | None = None
    rects: list[AnnotationRect] | None = None


class PaperChatResponse(BaseModel):
    session_id: str | None = None
    session_title: str | None = None
    answer: str
    reasoning: str | None = None
    anchors: list[Anchor] = Field(default_factory=list)
    suggested_followups: list[str] = Field(default_factory=list)
    context_coverage: ChatContextCoverage | None = None
    vision_fallback_reason: str | None = None
    usage: UsageStats | None = None
    interaction_usage: InteractionUsageStats | None = None


class SuggestedQuestionsRequest(BaseModel):
    force: bool = False
    context_mode: Literal["light", "full"] = "light"
    provider: str | None = None
    api_key: str | None = None
    base_url: str | None = None
    model: str | None = None
    reasoning_effort: str | None = None
    use_vision: bool | None = None


class SuggestedQuestionsResponse(BaseModel):
    paper_id: str
    suggested_questions: list[str] = Field(default_factory=list)
    cached: bool = False
    usage: UsageStats | None = None
    interaction_usage: InteractionUsageStats | None = None


class EstimateRequest(BaseModel):
    provider: str | None = None
    model: str | None = None
    use_vision: bool | None = None


class PaperEstimateResponse(BaseModel):
    paper_id: str
    page_count: int
    total_chars: int
    is_scanned: bool
    estimated_input_tokens: int
    estimated_output_tokens: int
    vision_image_count: int
    estimated_cost_usd: float | None = None
    estimated_cost_cny: float | None = None
    currency_note: str
    warn_long_paper: bool


class ArxivRequest(BaseModel):
    url_or_id: str = Field(..., min_length=3)


class ImportUrlRequest(BaseModel):
    url_or_id: str = Field(..., min_length=3)


class AnalyzeRequest(BaseModel):
    force: bool = False
    resume: bool = True
    language: str = "zh"
    domain_preset: str = "auto"
    survey_mode: bool = False

    @field_validator("domain_preset", mode="before")
    @classmethod
    def validate_domain_preset(cls, value: object) -> str:
        return normalize_domain_preset_value(value)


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
    interaction_usage: InteractionUsageStats | None = None


class PaperReviseRequest(BaseModel):
    target: RevisionTarget = "auto"
    instruction: str = Field(default="", max_length=3000)
    mode: RevisionMode = "revise"
    terms_to_add: list[str] = Field(default_factory=list)
    language: str = "zh"
    context_mode: Literal["light", "full"] = "light"
    provider: str | None = None
    api_key: str | None = None
    base_url: str | None = None
    model: str | None = None
    reasoning_effort: str | None = None
    use_vision: bool | None = None


class PaperReviseResponse(BaseModel):
    paper_id: str
    target: RevisionTarget
    revised_targets: list[str] = Field(default_factory=list)
    change_summary: str
    analysis: PaperAnalysisResult
    tags: list[str] = Field(default_factory=list)
    can_undo: bool = False
    revision_history_count: int = 0
    usage_stats: UsageStats
    interaction_usage: InteractionUsageStats | None = None


class PaperReviseUndoResponse(BaseModel):
    paper_id: str
    restored_target: str
    restored_summary: str
    analysis: PaperAnalysisResult
    tags: list[str] = Field(default_factory=list)
    can_undo: bool = False
    revision_history_count: int = 0


class ErrorDiagnostic(BaseModel):
    code: str
    title: str
    message: str
    causes: list[str] = Field(default_factory=list)
    solutions: list[str] = Field(default_factory=list)
    retryable: bool = False
    action: DiagnosticAction = "none"


SearchScope = Literal["all", "meta", "text", "annotations", "terms"]
SearchSourceType = Literal["meta", "text", "annotation", "term"]


class SearchResultItem(BaseModel):
    paper_id: str
    paper_title: str
    source_type: SearchSourceType
    page: int | None = None
    snippet: str
    anchor_id: str | None = None
    annotation_id: str | None = None
    term_id: str | None = None


class SearchResponse(BaseModel):
    query: str
    scope: SearchScope = "all"
    total: int = 0
    counts: dict[str, int] = Field(default_factory=dict)
    items: list[SearchResultItem] = Field(default_factory=list)
