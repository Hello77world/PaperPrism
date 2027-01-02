import type {
  AccountBalanceResponse,
  ActiveAnalysisTaskItem,
  BatchUploadResponse,
  CancelAnalysisResponse,
  ChatSessionItem,
  DemoPaperOption,
  DomainPreset,
  ErrorAction,
  ErrorDiagnostic,
  EstimateRequest,
  EstimateResponse,
  ExplainSelectionRequest,
  ExplainSelectionResponse,
  FetchModelsResponse,
  GraphEditResponse,
  HealthResponse,
  LlmSettings,
  PaperAnalysisResult,
  PaperAnnotation,
  PaperAnnotationCreateRequest,
  PaperAnnotationUpdateRequest,
  PaperChatRequest,
  PaperChatResponse,
  PaperDetailResponse,
  PaperFolder,
  PaperListItem,
  PaperMetaUpdateRequest,
  PaperModeUpdateResponse,
  PaperUploadResponse,
  PartialPaperAnalysis,
  RevisePaperRequest,
  RevisePaperResponse,
  SearchResponse,
  SearchScope,
  SuggestedQuestionsResponse,
  UndoRevisionResponse,
  UpdateCheckResponse,
} from '../types';
import { buildLlmHeaders, isEffectiveVisionEnabled } from './settings';

export class ApiDiagnosticError extends Error {
  diagnostic: ErrorDiagnostic;

  constructor(diagnostic: ErrorDiagnostic) {
    super(diagnostic.message || diagnostic.title);
    this.name = 'ApiDiagnosticError';
    this.diagnostic = diagnostic;
  }
}

export function buildNetworkDiagnostic(err?: unknown): ErrorDiagnostic {
  const detail = err instanceof Error ? err.message : '';
  const originHint =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : '本地服务';
  return {
    code: 'backend_unreachable',
    title: '无法连接到本地解析服务',
    message: detail
      ? `网络请求未能到达本地后端服务（${detail}）。`
      : `网络请求未能到达本地后端服务（${originHint}）。`,
    causes: [
      '本地后端 FastAPI 服务尚未启动或已意外退出',
      '本地端口被占用，或桌面/开发代理连接中断',
    ],
    solutions: [
      '请重新双击桌面 PaperPrism 快捷方式启动，或确认开发模式已运行 start.ps1',
      `查看项目根目录 logs/desktop.log 或 logs/backend.log，或访问 ${originHint}/api/health 验证服务是否存活`,
    ],
    retryable: true,
    action: 'retry',
  };
}

function normalizeAction(v: unknown): ErrorAction {
  if (v === 'open_settings' || v === 'retry' || v === 'upload_local' || v === 'none') {
    return v;
  }
  return 'none';
}

export function normalizeErrorDiagnostic(
  raw: unknown,
  fallback?: { status?: number; defaultTitle?: string }
): ErrorDiagnostic {
  if (raw instanceof ApiDiagnosticError) {
    return raw.diagnostic;
  }

  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const nested =
      obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : obj;

    if (typeof nested.title === 'string' && Array.isArray(nested.causes) && Array.isArray(nested.solutions)) {
      return {
        code: typeof nested.code === 'string' ? nested.code : 'unknown_error',
        title: nested.title,
        message:
          typeof nested.message === 'string'
            ? nested.message
            : typeof obj.detail === 'string'
              ? obj.detail
              : nested.title,
        causes: nested.causes.map(String).filter(Boolean),
        solutions: nested.solutions.map(String).filter(Boolean),
        retryable: typeof nested.retryable === 'boolean' ? nested.retryable : true,
        action: normalizeAction(nested.action),
      };
    }

    const msg =
      typeof obj.detail === 'string'
        ? obj.detail
        : Array.isArray(obj.detail) && obj.detail[0] && typeof (obj.detail[0] as Record<string, unknown>).msg === 'string'
          ? String((obj.detail[0] as Record<string, unknown>).msg)
          : typeof obj.message === 'string'
            ? obj.message
            : typeof obj.error === 'string'
              ? obj.error
              : '';

    const code = typeof obj.code === 'string' ? obj.code : `http_${fallback?.status ?? 500}`;
    if (code === 'missing_api_key' || fallback?.status === 401 || fallback?.status === 403) {
      return {
        code,
        title: fallback?.status === 401 || fallback?.status === 403 ? 'API Key 鉴权失败' : '尚未配置有效的 API Key',
        message: msg || '请在模型设置中填写有效的 API Key 后重试。',
        causes: [
          '当前模型预设未填写 API Key，且服务端 .env 中也未配置对应 Key',
          'API Key 复制不完整、已过期，或无权访问所选模型',
        ],
        solutions: [
          '点击「打开模型设置」检查并重新填写 API Key 与 Base URL',
          '若仅想体验软件功能，可先返回首页点击「体验内置示例论文（免 API Key）」',
        ],
        retryable: false,
        action: 'open_settings',
      };
    }

    return {
      code,
      title: fallback?.defaultTitle || `请求处理失败${fallback?.status ? ` (${fallback.status})` : ''}`,
      message: msg || '服务端返回了异常响应。',
      causes: ['输入参数、论文文件或上游模型服务返回异常'],
      solutions: ['检查网络连接与配置后点击重试，或查看 logs/backend.log 获取详细堆栈'],
      retryable: true,
      action: 'retry',
    };
  }

  if (raw instanceof Error) {
    if (
      raw.name === 'TypeError' &&
      /fetch|network|failed to fetch|load failed/i.test(raw.message)
    ) {
      return buildNetworkDiagnostic(raw);
    }
    return {
      code: 'client_error',
      title: fallback?.defaultTitle || '操作失败',
      message: raw.message || '发生了未知错误',
      causes: ['本地请求异常或后端服务响应中断'],
      solutions: ['请稍后重试；若持续报错请确认 start.ps1 后端运行正常'],
      retryable: true,
      action: 'retry',
    };
  }

  return {
    code: 'unknown_error',
    title: fallback?.defaultTitle || '操作失败',
    message: typeof raw === 'string' && raw.trim() ? raw : '发生了未知错误',
    causes: ['请求未能正常完成'],
    solutions: ['请稍后重试或检查模型设置'],
    retryable: true,
    action: 'retry',
  };
}

async function parseErrorDiagnostic(
  res: Response,
  defaultTitle?: string
): Promise<ErrorDiagnostic> {
  try {
    const text = await res.text();
    if (!text) {
      return normalizeErrorDiagnostic({}, { status: res.status, defaultTitle });
    }
    try {
      const json = JSON.parse(text) as unknown;
      return normalizeErrorDiagnostic(json, { status: res.status, defaultTitle });
    } catch {
      return normalizeErrorDiagnostic(
        { message: text.slice(0, 300) },
        { status: res.status, defaultTitle }
      );
    }
  } catch {
    return normalizeErrorDiagnostic({}, { status: res.status, defaultTitle });
  }
}

async function safeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiDiagnosticError(buildNetworkDiagnostic(err));
  }
}

export async function getHealth(): Promise<HealthResponse> {
  const res = await safeFetch('/api/health');
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '服务健康检查失败'));
  }
  return (await res.json()) as HealthResponse;
}

export async function checkAppUpdate(
  force = false,
  signal?: AbortSignal
): Promise<UpdateCheckResponse> {
  const query = force ? '?force=true' : '';
  const res = await safeFetch(`/api/system/update-check${query}`, { signal });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '检查应用更新失败'));
  }
  return (await res.json()) as UpdateCheckResponse;
}

export async function fetchAvailableModels(
  params: Pick<LlmSettings, 'provider' | 'apiKey' | 'baseUrl'>,
  signal?: AbortSignal
): Promise<FetchModelsResponse> {
  const res = await safeFetch('/api/models', {
    method: 'POST',
    headers: {
      'X-LLM-Provider': params.provider,
      'X-LLM-Api-Key': params.apiKey.trim(),
      'X-LLM-Base-Url': params.baseUrl.trim(),
    },
    signal,
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '获取模型列表失败'));
  }
  return (await res.json()) as FetchModelsResponse;
}

export async function fetchAccountBalance(
  params: Pick<LlmSettings, 'provider' | 'apiKey' | 'baseUrl'>,
  signal?: AbortSignal
): Promise<AccountBalanceResponse> {
  const res = await safeFetch('/api/account/balance', {
    method: 'POST',
    headers: {
      'X-LLM-Provider': params.provider,
      'X-LLM-Api-Key': params.apiKey.trim(),
      'X-LLM-Base-Url': params.baseUrl.trim(),
    },
    signal,
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '查询账户余额失败'));
  }
  return (await res.json()) as AccountBalanceResponse;
}

export async function listPapers(): Promise<PaperListItem[]> {
  const res = await safeFetch('/api/papers');
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '获取历史论文失败'));
  }
  return (await res.json()) as PaperListItem[];
}

export async function searchLibrary(
  query: string,
  scope: SearchScope = 'all',
  limit = 30,
  signal?: AbortSignal
): Promise<SearchResponse> {
  const params = new URLSearchParams({
    q: query,
    scope,
    limit: String(limit),
  });
  const res = await safeFetch(`/api/search?${params.toString()}`, { signal });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '跨论文全局搜索失败'));
  }
  return (await res.json()) as SearchResponse;
}

export async function uploadPaper(
  file: File,
  signal?: AbortSignal
): Promise<PaperUploadResponse> {
  const formData = new FormData();
  formData.append('file', file);
  const res = await safeFetch('/api/papers/upload', {
    method: 'POST',
    body: formData,
    signal,
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '上传并解析 PDF 失败'));
  }
  return (await res.json()) as PaperUploadResponse;
}

export async function uploadPapersBatch(
  files: File[],
  signal?: AbortSignal
): Promise<BatchUploadResponse> {
  const formData = new FormData();
  for (const file of files) {
    formData.append('files', file);
  }
  const res = await safeFetch('/api/papers/upload-batch', {
    method: 'POST',
    body: formData,
    signal,
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '批量上传 PDF 失败'));
  }
  return (await res.json()) as BatchUploadResponse;
}

export async function listActiveAnalysisTasks(
  signal?: AbortSignal
): Promise<ActiveAnalysisTaskItem[]> {
  const res = await safeFetch('/api/papers/tasks', { signal });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '获取并发解析任务状态失败'));
  }
  return (await res.json()) as ActiveAnalysisTaskItem[];
}

export async function cancelPaperAnalysis(paperId: string): Promise<CancelAnalysisResponse> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/analyze/cancel`, {
    method: 'POST',
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '取消论文解析失败'));
  }
  return (await res.json()) as CancelAnalysisResponse;
}

export async function fetchArxivPaper(
  urlOrId: string,
  signal?: AbortSignal
): Promise<PaperUploadResponse> {
  const res = await safeFetch('/api/papers/arxiv', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url_or_id: urlOrId.trim() }),
    signal,
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, 'arXiv 论文拉取失败'));
  }
  return (await res.json()) as PaperUploadResponse;
}

export async function importPaperByUrl(
  urlOrId: string,
  signal?: AbortSignal
): Promise<PaperUploadResponse> {
  const res = await safeFetch('/api/papers/import-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url_or_id: urlOrId.trim() }),
    signal,
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '在线论文导入失败'));
  }
  return (await res.json()) as PaperUploadResponse;
}

export async function listDemoPapers(): Promise<DemoPaperOption[]> {
  const res = await safeFetch('/api/papers/demos');
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '获取示例论文列表失败'));
  }
  return (await res.json()) as DemoPaperOption[];
}

export async function openDemoPaper(demoId?: string): Promise<PaperUploadResponse> {
  const init: RequestInit = demoId
    ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ demo_id: demoId }),
      }
    : {
        method: 'POST',
      };
  const res = await safeFetch('/api/papers/demo', init);
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '加载示例论文失败'));
  }
  return (await res.json()) as PaperUploadResponse;
}

export async function createDemoPaper(): Promise<PaperUploadResponse> {
  return openDemoPaper();
}

export async function updatePaperMeta(
  paperId: string,
  payload: PaperMetaUpdateRequest
): Promise<PaperListItem> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/meta`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '更新论文标签与收藏状态失败'));
  }
  return (await res.json()) as PaperListItem;
}

export async function listFolders(): Promise<PaperFolder[]> {
  const res = await safeFetch('/api/folders');
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '获取文件夹列表失败'));
  }
  return (await res.json()) as PaperFolder[];
}

export async function createFolder(payload: {
  name: string;
  color?: string;
}): Promise<PaperFolder> {
  const res = await safeFetch('/api/folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: payload.name.trim(),
      color: payload.color ?? 'slate',
    }),
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '新建文件夹失败'));
  }
  return (await res.json()) as PaperFolder;
}

export async function updateFolder(
  folderId: string,
  payload: { name?: string; color?: string; sort_order?: number }
): Promise<PaperFolder> {
  const res = await safeFetch(`/api/folders/${encodeURIComponent(folderId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '更新文件夹失败'));
  }
  return (await res.json()) as PaperFolder;
}

export async function deleteFolder(folderId: string): Promise<void> {
  const res = await safeFetch(`/api/folders/${encodeURIComponent(folderId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '删除文件夹失败'));
  }
}

export async function batchAssignPaperFolder(
  paperIds: string[],
  folderId: string | null
): Promise<{ updated: number; folder_id: string | null }> {
  const res = await safeFetch('/api/papers/batch-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      paper_ids: paperIds,
      folder_id: folderId,
    }),
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '批量移动论文文件夹失败'));
  }
  return (await res.json()) as { updated: number; folder_id: string | null };
}

export async function setPaperSurveyMode(
  paperId: string,
  surveyMode: boolean
): Promise<PaperModeUpdateResponse> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/mode`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ survey_mode: surveyMode }),
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '切换综述模式失败'));
  }
  return (await res.json()) as PaperModeUpdateResponse;
}

export async function explainPaperSelection(
  paperId: string,
  payload: ExplainSelectionRequest,
  settings: LlmSettings,
  signal?: AbortSignal
): Promise<ExplainSelectionResponse> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/explain-selection`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...buildLlmHeaders(settings),
    },
    body: JSON.stringify({
      selected_text: payload.selected_text,
      page: payload.page ?? null,
      mode: payload.mode ?? 'explain',
    }),
    signal,
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(
      await parseErrorDiagnostic(
        res,
        payload.mode === 'translate' ? '划词精准翻译失败' : '划词结合本文解释失败'
      )
    );
  }
  return (await res.json()) as ExplainSelectionResponse;
}

export async function listPaperChats(paperId: string): Promise<ChatSessionItem[]> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/chats`);
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '加载论文过往对话记录失败'));
  }
  return (await res.json()) as ChatSessionItem[];
}

export async function createPaperChatSession(
  paperId: string,
  title?: string
): Promise<ChatSessionItem> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/chats`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: title ?? null }),
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '新建对话失败'));
  }
  return (await res.json()) as ChatSessionItem;
}

export async function deletePaperChatSession(
  paperId: string,
  sessionId: string
): Promise<void> {
  const res = await safeFetch(
    `/api/papers/${encodeURIComponent(paperId)}/chats/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE' }
  );
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '删除对话失败'));
  }
}

export async function getPaperAnnotations(paperId: string): Promise<PaperAnnotation[]> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/annotations`);
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '加载论文批注与笔记失败'));
  }
  return (await res.json()) as PaperAnnotation[];
}

export async function createPaperAnnotation(
  paperId: string,
  payload: PaperAnnotationCreateRequest
): Promise<PaperAnnotation> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/annotations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      page: payload.page,
      quote: payload.quote ?? '',
      note: payload.note ?? '',
      color: payload.color ?? 'yellow',
      kind: payload.kind ?? 'note',
      rects: payload.rects ?? [],
    }),
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '保存论文批注失败'));
  }
  return (await res.json()) as PaperAnnotation;
}

export async function updatePaperAnnotation(
  paperId: string,
  annotationId: string,
  payload: PaperAnnotationUpdateRequest
): Promise<PaperAnnotation> {
  const res = await safeFetch(
    `/api/papers/${encodeURIComponent(paperId)}/annotations/${encodeURIComponent(annotationId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '更新论文批注失败'));
  }
  return (await res.json()) as PaperAnnotation;
}

export async function deletePaperAnnotation(
  paperId: string,
  annotationId: string
): Promise<void> {
  const res = await safeFetch(
    `/api/papers/${encodeURIComponent(paperId)}/annotations/${encodeURIComponent(annotationId)}`,
    { method: 'DELETE' }
  );
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '删除论文批注失败'));
  }
}

export async function chatWithPaper(
  paperId: string,
  payload: PaperChatRequest,
  settings: LlmSettings,
  signal?: AbortSignal
): Promise<PaperChatResponse> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...buildLlmHeaders(settings),
    },
    body: JSON.stringify({
      question: payload.question,
      history: payload.history,
      session_id: payload.session_id ?? null,
      ignore_session_history: Boolean(payload.ignore_session_history),
      use_vision: payload.use_vision ?? isEffectiveVisionEnabled(settings),
      images: payload.images ?? [],
    }),
    signal,
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '论文追问请求失败'));
  }
  return (await res.json()) as PaperChatResponse;
}

export interface ChatStreamCallbacks {
  onDelta?: (text: string) => void;
  onReasoning?: (text: string) => void;
  onDone?: (response: PaperChatResponse) => void;
  onError?: (diagnostic: ErrorDiagnostic) => void;
}

export async function chatWithPaperStream(
  paperId: string,
  payload: PaperChatRequest,
  settings: LlmSettings,
  callbacks: ChatStreamCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/chat/stream`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...buildLlmHeaders(settings),
    },
    body: JSON.stringify({
      question: payload.question,
      history: payload.history,
      session_id: payload.session_id ?? null,
      ignore_session_history: Boolean(payload.ignore_session_history),
      use_vision: payload.use_vision ?? isEffectiveVisionEnabled(settings),
      images: payload.images ?? [],
    }),
    signal,
  });

  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '论文追问流式请求失败'));
  }

  if (!res.body) {
    throw new ApiDiagnosticError(
      normalizeErrorDiagnostic('浏览器不支持流式响应读取', {
        defaultTitle: '流式读取受限',
      })
    );
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let receivedTerminal = false;

  const dispatchEventBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    let parsed: unknown = rawData;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      // Keep raw string fallback
    }

    if (eventName === 'delta') {
      const text =
        parsed && typeof parsed === 'object' && 'text' in parsed
          ? String((parsed as Record<string, unknown>).text ?? '')
          : typeof parsed === 'string'
            ? parsed
            : '';
      if (text) callbacks.onDelta?.(text);
    } else if (eventName === 'reasoning') {
      const text =
        parsed && typeof parsed === 'object' && 'text' in parsed
          ? String((parsed as Record<string, unknown>).text ?? '')
          : typeof parsed === 'string'
            ? parsed
            : '';
      if (text) callbacks.onReasoning?.(text);
    } else if (eventName === 'done') {
      receivedTerminal = true;
      if (parsed && typeof parsed === 'object') {
        callbacks.onDone?.(parsed as PaperChatResponse);
      }
    } else if (eventName === 'error') {
      receivedTerminal = true;
      const diag = normalizeErrorDiagnostic(parsed, { defaultTitle: '论文追问失败' });
      callbacks.onError?.(diag);
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let sepIndex = buffer.search(/\r?\n\r?\n/);
      while (sepIndex !== -1) {
        const block = buffer.slice(0, sepIndex);
        const matchLen = buffer.slice(sepIndex).startsWith('\r\n\r\n') ? 4 : 2;
        buffer = buffer.slice(sepIndex + matchLen);
        if (block.trim()) {
          dispatchEventBlock(block);
        }
        sepIndex = buffer.search(/\r?\n\r?\n/);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      dispatchEventBlock(buffer);
    }

    if (!receivedTerminal && !signal?.aborted) {
      callbacks.onError?.(
        normalizeErrorDiagnostic('流式连接意外结束，未收到完整响应。', {
          defaultTitle: '论文追问连接中断',
        })
      );
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors
    }
  }
}

export async function generateSuggestedQuestions(
  paperId: string,
  settings: LlmSettings,
  options?: { force?: boolean; signal?: AbortSignal }
): Promise<SuggestedQuestionsResponse> {
  const res = await safeFetch(
    `/api/papers/${encodeURIComponent(paperId)}/suggested-questions`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...buildLlmHeaders(settings),
      },
      body: JSON.stringify({
        force: Boolean(options?.force),
      }),
      signal: options?.signal,
    }
  );
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '生成论文推荐追问失败'));
  }
  return (await res.json()) as SuggestedQuestionsResponse;
}

export async function estimatePaperCost(
  paperId: string,
  payload: EstimateRequest,
  signal?: AbortSignal
): Promise<EstimateResponse> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/estimate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: payload.provider ?? null,
      model: payload.model ?? null,
      use_vision: payload.use_vision ?? null,
    }),
    signal,
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '预估解析 Token 与费用失败'));
  }
  return (await res.json()) as EstimateResponse;
}

export async function getPaperDetail(paperId: string): Promise<PaperDetailResponse> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}`);
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '加载论文详情失败'));
  }
  return (await res.json()) as PaperDetailResponse;
}

export async function deletePaper(paperId: string): Promise<void> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '删除论文失败'));
  }
}

export function getPaperPdfUrl(paperId: string): string {
  return `/api/papers/${encodeURIComponent(paperId)}/pdf`;
}

export async function editPaperGraph(
  paperId: string,
  instruction: string,
  settings: LlmSettings
): Promise<GraphEditResponse> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/graph/edit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...buildLlmHeaders(settings),
    },
    body: JSON.stringify({ instruction: instruction.trim() }),
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '架构图局部微调失败'));
  }
  return (await res.json()) as GraphEditResponse;
}

export async function revisePaper(
  paperId: string,
  payload: RevisePaperRequest,
  settings: LlmSettings,
  signal?: AbortSignal
): Promise<RevisePaperResponse> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/revise`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...buildLlmHeaders(settings),
    },
    body: JSON.stringify({
      target: payload.target,
      instruction: (payload.instruction ?? '').trim(),
      mode: payload.mode ?? 'revise',
      terms_to_add: payload.terms_to_add ?? [],
      language: payload.language ?? 'zh',
    }),
    signal,
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, 'AI 局部纠错修正失败'));
  }
  return (await res.json()) as RevisePaperResponse;
}

export async function undoPaperRevision(
  paperId: string,
  signal?: AbortSignal
): Promise<UndoRevisionResponse> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/revise/undo`, {
    method: 'POST',
    signal,
  });
  if (!res.ok) {
    throw new ApiDiagnosticError(await parseErrorDiagnostic(res, '撤销上次修正失败'));
  }
  return (await res.json()) as UndoRevisionResponse;
}

export interface AnalyzeStreamCallbacks {
  onStage?: (payload: { stage: string; message: string; progress?: number }) => void;
  onPartial?: (partial: PartialPaperAnalysis) => void;
  onDone?: (analysis: PaperAnalysisResult, meta?: { cached?: boolean }) => void;
  onError?: (diagnostic: ErrorDiagnostic) => void;
}

function unwrapPartial(raw: unknown): PartialPaperAnalysis {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const candidate =
    (obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>) : null) ||
    (obj.analysis && typeof obj.analysis === 'object'
      ? (obj.analysis as Record<string, unknown>)
      : null) ||
    obj;

  const partial: PartialPaperAnalysis = {};
  if (candidate.paper_meta && typeof candidate.paper_meta === 'object') {
    partial.paper_meta = candidate.paper_meta as PartialPaperAnalysis['paper_meta'];
  }
  if (candidate.architecture_graph && typeof candidate.architecture_graph === 'object') {
    partial.architecture_graph =
      candidate.architecture_graph as PartialPaperAnalysis['architecture_graph'];
  }
  if (Array.isArray(candidate.innovations)) {
    partial.innovations = candidate.innovations as PartialPaperAnalysis['innovations'];
  }
  if (Array.isArray(candidate.glossary_and_symbols)) {
    partial.glossary_and_symbols =
      candidate.glossary_and_symbols as PartialPaperAnalysis['glossary_and_symbols'];
  }
  if (candidate.survey_overview && typeof candidate.survey_overview === 'object') {
    partial.survey_overview =
      candidate.survey_overview as PartialPaperAnalysis['survey_overview'];
  }
  if (Array.isArray(candidate.suggested_questions)) {
    partial.suggested_questions = candidate.suggested_questions
      .map((item) => String(item ?? '').trim())
      .filter(Boolean);
  }
  return partial;
}

function unwrapDone(raw: unknown): PaperAnalysisResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.analysis && typeof obj.analysis === 'object') {
    return obj.analysis as PaperAnalysisResult;
  }
  if (obj.result && typeof obj.result === 'object') {
    return obj.result as PaperAnalysisResult;
  }
  if (obj.data && typeof obj.data === 'object' && 'paper_meta' in (obj.data as object)) {
    return obj.data as PaperAnalysisResult;
  }
  if ('paper_meta' in obj) {
    return obj as unknown as PaperAnalysisResult;
  }
  return null;
}

async function consumeAnalyzeSseResponse(
  res: Response,
  callbacks: AnalyzeStreamCallbacks
): Promise<void> {
  if (!res.body) {
    const diag = normalizeErrorDiagnostic('浏览器不支持流式响应读取', {
      defaultTitle: '流式读取受限',
    });
    callbacks.onError?.(diag);
    throw new ApiDiagnosticError(diag);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchEventBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    let parsed: unknown = rawData;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      // Keep raw string fallback
    }

    if (eventName === 'stage') {
      if (parsed && typeof parsed === 'object') {
        const p = parsed as Record<string, unknown>;
        callbacks.onStage?.({
          stage: String(p.stage ?? 'running'),
          message: String(p.message ?? p.detail ?? '正在解析论文...'),
          progress: typeof p.progress === 'number' ? p.progress : undefined,
        });
      } else {
        callbacks.onStage?.({ stage: 'running', message: String(parsed) });
      }
    } else if (eventName === 'partial') {
      callbacks.onPartial?.(unwrapPartial(parsed));
    } else if (eventName === 'done') {
      const result = unwrapDone(parsed);
      const cached =
        parsed && typeof parsed === 'object' && 'cached' in parsed
          ? Boolean((parsed as Record<string, unknown>).cached)
          : undefined;
      if (result) {
        callbacks.onDone?.(result, { cached });
      }
    } else if (eventName === 'error') {
      const diag = normalizeErrorDiagnostic(parsed, { defaultTitle: 'AI 论文解析中断' });
      callbacks.onError?.(diag);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIndex = buffer.search(/\r?\n\r?\n/);
    while (sepIndex !== -1) {
      const block = buffer.slice(0, sepIndex);
      const matchLen = buffer.slice(sepIndex).startsWith('\r\n\r\n') ? 4 : 2;
      buffer = buffer.slice(sepIndex + matchLen);
      if (block.trim()) {
        dispatchEventBlock(block);
      }
      sepIndex = buffer.search(/\r?\n\r?\n/);
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    dispatchEventBlock(buffer);
  }
}

export async function analyzePaperStream(
  paperId: string,
  options: {
    force: boolean;
    resume?: boolean;
    language?: 'zh' | 'en';
    domainPreset?: DomainPreset;
    surveyMode?: boolean;
    settings: LlmSettings;
    signal?: AbortSignal;
  },
  callbacks: AnalyzeStreamCallbacks
): Promise<void> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/analyze`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...buildLlmHeaders(options.settings),
    },
    body: JSON.stringify({
      force: options.force,
      resume: options.resume ?? true,
      language: options.language ?? 'zh',
      domain_preset: options.domainPreset ?? 'auto',
      survey_mode: Boolean(options.surveyMode),
    }),
    signal: options.signal,
  });

  if (!res.ok) {
    const diag = await parseErrorDiagnostic(res, '启动 AI 论文解析失败');
    callbacks.onError?.(diag);
    throw new ApiDiagnosticError(diag);
  }

  await consumeAnalyzeSseResponse(res, callbacks);
}

export async function subscribePaperAnalysisStream(
  paperId: string,
  options: {
    signal?: AbortSignal;
  },
  callbacks: AnalyzeStreamCallbacks
): Promise<void> {
  const res = await safeFetch(`/api/papers/${encodeURIComponent(paperId)}/analyze/stream`, {
    method: 'GET',
    headers: {
      Accept: 'text/event-stream',
    },
    signal: options.signal,
  });

  if (!res.ok) {
    const diag = await parseErrorDiagnostic(res, '重连 AI 论文解析流失败');
    throw new ApiDiagnosticError(diag);
  }

  await consumeAnalyzeSseResponse(res, callbacks);
}
