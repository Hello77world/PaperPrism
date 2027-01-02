export type DomainId =
  | 'ai_cs'
  | 'biomed'
  | 'phys_chem_mat'
  | 'engineering'
  | 'econ_social'
  | 'general';

export type DomainPreset = 'auto' | DomainId;

export interface PyWebViewSaveResult {
  saved: boolean;
  cancelled?: boolean;
  path?: string;
  error?: string;
}

export interface PyWebViewOpenDirResult {
  ok: boolean;
  opened?: boolean;
  path?: string;
  error?: string;
}

export interface PyWebViewRuntimeInfo {
  is_desktop: boolean;
  portable_mode: boolean;
  dpapi_available?: boolean;
  version: string;
}

export interface PyWebViewSecureSaveResult {
  ok: boolean;
  dpapi: boolean;
  error?: string;
}

export interface PyWebViewSecureLoadResult {
  ok: boolean;
  dpapi: boolean;
  secrets_json: string;
  exists: boolean;
  error?: string;
}

export interface PyWebViewSecureClearResult {
  ok: boolean;
  error?: string;
}

export interface PyWebViewClipboardReadResult {
  ok: boolean;
  text: string;
  error?: string;
}

export interface PyWebViewClipboardWriteResult {
  ok: boolean;
  error?: string;
}

export interface PyWebViewApi {
  save_text_file?: (filename: string, content: string) => Promise<PyWebViewSaveResult>;
  save_base64_file?: (
    filename: string,
    dataB64: string,
    fileType: string
  ) => Promise<PyWebViewSaveResult>;
  open_data_dir?: () => Promise<PyWebViewOpenDirResult>;
  get_runtime_info?: () => Promise<PyWebViewRuntimeInfo>;
  secure_save_secrets?: (secretsJson: string) => Promise<PyWebViewSecureSaveResult>;
  secure_load_secrets?: () => Promise<PyWebViewSecureLoadResult>;
  secure_clear_secrets?: () => Promise<PyWebViewSecureClearResult>;
  clipboard_read?: () => Promise<PyWebViewClipboardReadResult>;
  clipboard_write?: (text: string) => Promise<PyWebViewClipboardWriteResult>;
}

declare global {
  interface Window {
    pywebview?: {
      api?: PyWebViewApi;
    };
  }
}

export interface HealthResponse {
  status: string;
  version?: string;
  has_env_deepseek: boolean;
  has_env_gemini: boolean;
}

export interface UpdateAssetItem {
  name: string;
  download_url: string;
  size: number;
}

export interface UpdateCheckResponse {
  status: 'ok' | 'error' | 'offline';
  current_version: string;
  latest_version?: string | null;
  has_update: boolean;
  release_name: string;
  release_notes: string;
  release_url: string;
  published_at?: string | null;
  assets: UpdateAssetItem[];
  checked_at: string;
  message?: string;
  cached?: boolean;
}

export interface PaperListItem {
  id: string;
  title: string;
  filename: string;
  arxiv_id?: string | null;
  domain?: string | null;
  domain_preset?: string | null;
  paper_type?: string | null;
  source_type?: string | null;
  source_id?: string | null;
  source_url?: string | null;
  page_count: number;
  status: string;
  is_scanned?: boolean;
  tags?: string[];
  is_favorite?: boolean;
  folder_id?: string | null;
  estimated_tokens?: number;
  has_partial?: boolean;
  last_provider?: string | null;
  last_model?: string | null;
  active_stage?: string | null;
  active_progress?: number | null;
  active_message?: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaperUploadResponse {
  id: string;
  title: string;
  filename: string;
  arxiv_id?: string | null;
  domain?: string | null;
  source_type?: string | null;
  source_id?: string | null;
  source_url?: string | null;
  page_count: number;
  status: string;
  is_scanned?: boolean;
  tags?: string[];
  is_favorite?: boolean;
  folder_id?: string | null;
  estimated_tokens?: number;
  cached_analysis: boolean;
}

export interface DemoPaperOption {
  id: string;
  title: string;
  domain: string;
  domain_label: string;
  summary: string;
  badge: string;
}

export interface PaperFolder {
  id: string;
  name: string;
  color: string;
  sort_order: number;
  paper_count: number;
  created_at: string;
  updated_at: string;
}

export interface PaperMetaUpdateRequest {
  tags?: string[];
  is_favorite?: boolean;
  folder_id?: string | null;
}

export interface PaperModeUpdateResponse {
  paper_id: string;
  paper_type: PaperType;
  survey_mode: boolean;
  analysis: PaperAnalysisResult | null;
}

export type ExplainSelectionMode = 'explain' | 'translate';

export interface ExplainSelectionRequest {
  selected_text: string;
  page?: number | null;
  mode?: ExplainSelectionMode;
}

export interface ExplainSelectionResponse {
  mode: string;
  selected_text: string;
  answer: string;
  page?: number | null;
  usage?: UsageStats | null;
  interaction_usage?: InteractionUsageStats | null;
}

export interface ChatHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatAnchor {
  block_id: string;
  page: number;
  bbox?: [number, number, number, number];
  quote?: string | null;
}

export interface ChatContextCoverage {
  mode: 'full' | 'full_no_refs' | 'stratified_full_pages' | 'vision_pages' | string;
  covered_pages: number;
  total_pages: number;
  covered_blocks: number;
  total_blocks: number;
  total_chars: number;
}

export interface ChatImageInput {
  data_url: string;
  caption?: string;
}

export interface ChatSessionMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string | null;
  images?: ChatImageInput[];
  anchors?: ChatAnchor[];
  suggested_followups?: string[];
  context_coverage?: ChatContextCoverage | null;
  usage?: UsageStats | null;
  created_at?: string;
}

export interface ChatSessionItem {
  id: string;
  paper_id: string;
  title: string;
  messages: ChatSessionMessage[];
  message_count: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  created_at: string;
  updated_at: string;
}

export interface PaperChatRequest {
  question: string;
  history: ChatHistoryItem[];
  session_id?: string | null;
  ignore_session_history?: boolean;
  use_vision?: boolean | null;
  images?: ChatImageInput[];
}

export interface PaperChatResponse {
  session_id?: string | null;
  session_title?: string | null;
  answer: string;
  reasoning?: string | null;
  anchors: ChatAnchor[];
  suggested_followups: string[];
  context_coverage?: ChatContextCoverage | null;
  usage?: UsageStats | null;
  interaction_usage?: InteractionUsageStats | null;
  vision_fallback_reason?: string | null;
}

export interface SuggestedQuestionsResponse {
  paper_id: string;
  suggested_questions: string[];
  cached: boolean;
  usage?: UsageStats | null;
  interaction_usage?: InteractionUsageStats | null;
}

export interface ActiveAnalysisTaskItem {
  paper_id: string;
  title: string;
  stage: string;
  message: string;
  progress: number;
  provider: string;
  model: string;
  started_at: string;
}

export interface CancelAnalysisResponse {
  paper_id: string;
  cancelled: boolean;
}

export interface BatchUploadErrorItem {
  filename: string;
  detail: string;
}

export interface BatchUploadResponse {
  papers: PaperUploadResponse[];
  errors: BatchUploadErrorItem[];
}

export interface EstimateRequest {
  provider?: string | null;
  model?: string | null;
  use_vision?: boolean | null;
}

export interface EstimateResponse {
  paper_id: string;
  page_count: number;
  total_chars: number;
  is_scanned: boolean;
  estimated_input_tokens: number;
  estimated_output_tokens: number;
  vision_image_count: number;
  estimated_cost_usd?: number | null;
  estimated_cost_cny?: number | null;
  currency_note: string;
  warn_long_paper: boolean;
}

export interface BatchUploadProgress {
  total: number;
  currentIndex: number;
  currentFileName: string;
  succeeded: number;
  failed: number;
  cancelling: boolean;
}

export interface PdfBlock {
  block_id: string;
  page: number; // 1-indexed
  bbox: [number, number, number, number]; // normalized [x0, y0, x1, y1] in [0, 1]
  line_bboxes?: [number, number, number, number][];
  text: string;
  type: 'text' | 'heading' | 'equation' | 'caption' | 'table' | string;
}

export interface PdfFigure {
  figure_id: string;
  page: number;
  bbox: [number, number, number, number];
  width: number;
  height: number;
  image_url: string;
  caption?: string | null;
}

export type PaperType =
  | 'architecture'
  | 'multimodal'
  | 'training_method'
  | 'theory_or_survey'
  | 'experimental_study'
  | 'clinical_study'
  | 'mechanism_study'
  | 'empirical_analysis'
  | 'engineering_design'
  | 'theoretical_modeling'
  | 'review_survey'
  | string;

export interface PaperMeta {
  id: string;
  title: string;
  authors: string[];
  arxiv_id?: string | null;
  domain?: string;
  domain_preset?: string;
  source_type?: string | null;
  source_id?: string | null;
  source_url?: string | null;
  paper_type: PaperType;
  one_line_summary: string;
  core_problem: string;
  core_method: string;
}

export type DiffTag = 'backbone' | 'proposed' | 'modified' | 'loss' | 'io';
export type EdgeKind = 'flow' | 'skip' | 'cross' | 'loss';
export type ParamState = 'trainable' | 'frozen' | 'none';
export type DiagramMode =
  | 'network_architecture'
  | 'training_pipeline'
  | 'method_flow'
  | 'experimental_protocol'
  | 'mechanism_pathway'
  | 'research_framework'
  | 'system_workflow'
  | 'survey_taxonomy'
  | string;

export interface ArchNode {
  id: string;
  label: string;
  diff_tag: DiffTag;
  in_shape: string;
  out_shape: string;
  formula_ref?: string | null;
  summary: string;
  details?: string | null;
  anchor_ids: string[];
  quote?: string | null;
  group?: string;
  param_state?: ParamState;
}

export interface ArchEdge {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
  label?: string | null;
}

export interface ArchitectureGraph {
  diagram_title: string;
  diagram_mode: DiagramMode;
  nodes: ArchNode[];
  edges: ArchEdge[];
}

export type InnovationCategory =
  | 'innovation'
  | 'taxonomy'
  | 'comparison'
  | 'benchmark'
  | 'challenge'
  | 'trend';

export interface InnovationItem {
  id: string;
  title: string;
  category?: InnovationCategory | null;
  claim: string;
  diff_from_baseline: string;
  related_node_ids: string[];
  ablation_evidence: string;
  limitations_or_cost?: string | null;
  status: 'verified' | 'unverified';
  verification_reason?: string;
  claim_anchors: string[];
  ablation_anchors: string[];
  quote?: string | null;
}

export interface EvidenceAnchor {
  block_id: string;
  page: number;
  bbox?: [number, number, number, number];
  quote?: string | null;
}

export interface SurveyMethodFamily {
  id: string;
  family_name: string;
  core_idea: string;
  representative_works: string[];
  pros: string;
  cons: string;
  best_for: string;
  evidence_anchor?: EvidenceAnchor | null;
}

export interface SurveyOverview {
  taxonomy_summary: string;
  method_families: SurveyMethodFamily[];
  open_challenges: string[];
}

export interface GlossaryTerm {
  id: string;
  term: string;
  kind: 'paper_term' | 'symbol';
  plain_meaning: string;
  context_meaning: string;
  first_anchor: string;
  quote?: string | null;
}

export interface UsageStats {
  provider: string;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens: number;
  cached_tokens: number;
  total_tokens: number;
  estimated_cost_cny?: number | null;
  estimated_cost_usd?: number | null;
  pricing_note: string;
  duration_sec: number;
  requested_reasoning_effort?: string;
  actual_reasoning_effort?: string;
  reasoning_fallback_reason?: string | null;
}

export interface PaperAnalysisResult {
  paper_meta: PaperMeta;
  architecture_graph: ArchitectureGraph;
  innovations: InnovationItem[];
  glossary_and_symbols: GlossaryTerm[];
  survey_overview?: SurveyOverview | null;
  suggested_questions?: string[];
  usage_stats?: UsageStats | null;
}

export interface PartialPaperAnalysis {
  paper_meta?: PaperMeta;
  architecture_graph?: ArchitectureGraph;
  innovations?: InnovationItem[];
  glossary_and_symbols?: GlossaryTerm[];
  survey_overview?: SurveyOverview | null;
  suggested_questions?: string[];
  usage_stats?: UsageStats | null;
}

export interface InteractionUsageStats {
  calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens: number;
  cached_tokens: number;
  total_tokens: number;
  last_provider?: string | null;
  last_model?: string | null;
  chat_calls: number;
  explain_calls: number;
  graph_edit_calls: number;
  revision_calls?: number;
}

export interface PaperDetailResponse {
  paper: PaperListItem;
  blocks: Record<string, PdfBlock>;
  figures: PdfFigure[];
  analysis: PaperAnalysisResult | null;
  partial_analysis?: PartialPaperAnalysis | null;
  interaction_usage?: InteractionUsageStats | null;
  can_undo?: boolean;
  revision_history_count?: number;
}

export interface ActiveHighlight {
  highlightKey: string;
  anchorIds: string[];
  quote?: string;
  page?: number;
  label?: string;
  triggerId: number;
}

export type LlmProvider = 'gemini' | 'deepseek' | 'openai_compatible';
export type ReasoningEffortPreset =
  | 'default'
  | 'off'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh';
export type ReasoningEffort = ReasoningEffortPreset | (string & {});

export interface LlmSettings {
  provider: LlmProvider;
  apiKey: string;
  baseUrl: string;
  model: string;
  useVision: boolean;
  reasoningEffort: ReasoningEffort;
  showPdfNoteIcons?: boolean;
}

export type GraphLayoutStrategy = 'auto' | 'orthogonal' | 'classic';
export type GraphDensity = 'auto' | 'compact' | 'comfortable';

export interface GraphDisplaySettings {
  layoutStrategy: GraphLayoutStrategy;
  autoWrap: boolean;
  density: GraphDensity;
  minReadableZoom: boolean;
  showStageNav: boolean;
  focusExpandMode: boolean;
  doubleClickDrilldown: boolean;
}

export interface RemoteModelItem {
  id: string;
  display_name: string;
  description: string;
  supports_vision: boolean;
  supports_thinking: boolean;
}

export interface FetchModelsResponse {
  provider: string;
  models: RemoteModelItem[];
  source: string;
}

export interface BalanceInfo {
  currency: string;
  total_balance: string;
  granted_balance: string;
  topped_up_balance: string;
}

export interface AccountBalanceResponse {
  supported: boolean;
  provider: string;
  is_available?: boolean | null;
  balances: BalanceInfo[];
  message: string;
}

export interface ActualSpentInfo {
  paperId: string;
  currency: string;
  amount: number;
}

export interface GraphEditResponse {
  architecture_graph: ArchitectureGraph;
  usage_stats?: UsageStats | null;
  interaction_usage?: InteractionUsageStats | null;
}

export type RevisionTarget =
  | 'flow_graph'
  | 'terms'
  | 'innovations'
  | 'summary'
  | 'survey_overview'
  | 'auto';
export type RevisionMode = 'revise' | 'supplement';

export interface RevisePaperRequest {
  target: RevisionTarget;
  instruction?: string;
  mode?: RevisionMode;
  terms_to_add?: string[];
  language?: 'zh' | 'en';
}

export interface RevisePaperResponse {
  paper_id: string;
  target: RevisionTarget;
  revised_targets: RevisionTarget[];
  change_summary: string;
  analysis: PaperAnalysisResult;
  tags: string[];
  can_undo: boolean;
  revision_history_count: number;
  usage_stats?: UsageStats | null;
  interaction_usage?: InteractionUsageStats | null;
}

export interface UndoRevisionResponse {
  paper_id: string;
  restored_target: string;
  restored_summary: string;
  analysis: PaperAnalysisResult;
  tags: string[];
  can_undo: boolean;
  revision_history_count: number;
}

export type ErrorAction = 'open_settings' | 'retry' | 'upload_local' | 'none';

export interface ErrorDiagnostic {
  code: string;
  title: string;
  message: string;
  causes: string[];
  solutions: string[];
  retryable?: boolean;
  action?: ErrorAction;
}

export interface AnalysisStageState {
  running: boolean;
  stage: string;
  message: string;
  progress?: number;
  startedAt?: number | null;
  elapsedSec?: number;
  stoppedManually?: boolean;
  error?: ErrorDiagnostic | null;
}

export interface PaperAnalysisTaskState extends AnalysisStageState {
  paperId: string;
  paperTitle: string;
  surveyMode?: boolean;
  partialAnalysis?: PartialPaperAnalysis;
}

export type AnnotationColor = 'yellow' | 'green' | 'blue' | 'pink';
export type AnnotationKind = 'highlight' | 'note' | 'bookmark';

export interface AnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PaperAnnotation {
  id: string;
  paper_id: string;
  page: number;
  quote: string;
  note: string;
  color: AnnotationColor;
  kind: AnnotationKind;
  rects: AnnotationRect[];
  created_at: string;
  updated_at: string;
}

export interface PaperAnnotationCreateRequest {
  page: number;
  quote?: string;
  note?: string;
  color?: AnnotationColor;
  kind?: AnnotationKind;
  rects?: AnnotationRect[];
}

export interface PaperAnnotationUpdateRequest {
  quote?: string;
  note?: string;
  color?: AnnotationColor;
  kind?: AnnotationKind;
  rects?: AnnotationRect[];
}

export type SearchScope = 'all' | 'meta' | 'text' | 'annotations' | 'terms';
export type SearchSourceType = 'meta' | 'text' | 'annotation' | 'term';

export interface SearchResultItem {
  paper_id: string;
  paper_title: string;
  source_type: SearchSourceType;
  page?: number | null;
  snippet: string;
  anchor_id?: string | null;
  annotation_id?: string | null;
  term_id?: string | null;
}

export interface SearchResponse {
  query: string;
  scope: SearchScope;
  total: number;
  counts: Record<string, number>;
  items: SearchResultItem[];
}
