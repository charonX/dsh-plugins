import type {
  AiCheckReport,
  ApiErrorBody,
  ArticleDetail,
  ArticleSummary,
  AspectRatio,
  AssembleTopicResult,
  AssetInfo,
  DbsSkillInfo,
  DraftFromDocRequest,
  InboxTriageResult,
  InterviewDraftResponse,
  InterviewSessionResponse,
  InterviewStartResponse,
  InterviewTurnResponse,
  MediaStationSettingsPatch,
  MediaStationSettingsView,
  PlatformId,
  SearchScope,
  SelectionRewriteRequest,
  SelectionRewriteResponse,
  SkillRunRecord,
  SnapshotSource,
  SyncVaultIndexResult,
  TriageInboxRequest,
  VaultDocumentDetail,
  VaultLintBundle,
  VaultOverviewSnapshot,
  VaultSaveDocResponse,
  VaultSearchResult,
  WechatStyleId,
  WorkbenchBootstrap,
  WriteHealthReportResult,
} from '../shared/api.ts'
import { DEFAULT_ROUTE_PREFIX } from '../shared/api.ts'

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${DEFAULT_ROUTE_PREFIX}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
  const text = await response.text()
  let parsed: unknown = null
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
  }
  if (!response.ok) {
    const errBody = parsed as Partial<ApiErrorBody> | null
    throw new Error(errBody?.message || `Request failed (${response.status})`)
  }
  return parsed as T
}

export const mediaApi = {
  bootstrap: (): Promise<WorkbenchBootstrap> => requestJson('/api/bootstrap', { method: 'GET' }),

  updateSettings: (
    patch: MediaStationSettingsPatch,
  ): Promise<{ settings: MediaStationSettingsView; articles: ArticleSummary[]; skills: DbsSkillInfo[] }> =>
    requestJson('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }),

  listArticles: (): Promise<{ articles: ArticleSummary[] }> =>
    requestJson('/api/articles', { method: 'GET' }),

  createArticle: (title: string, content?: string): Promise<ArticleDetail> =>
    requestJson('/api/articles', { method: 'POST', body: JSON.stringify({ title, content }) }),

  startInterview: (topic: string, signal?: AbortSignal): Promise<InterviewStartResponse> =>
    requestJson('/api/interviews', { method: 'POST', body: JSON.stringify({ topic }), signal }),

  getInterview: (slug: string, signal?: AbortSignal): Promise<InterviewSessionResponse> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/interview`, { method: 'GET', signal }),

  startArticleInterview: (slug: string, topic?: string, signal?: AbortSignal): Promise<InterviewStartResponse> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/interview`, {
      method: 'POST',
      body: JSON.stringify({ topic }),
      signal,
    }),

  sendInterviewMessage: (slug: string, content: string, signal?: AbortSignal): Promise<InterviewTurnResponse> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/interview/messages`, {
      method: 'POST',
      body: JSON.stringify({ content }),
      signal,
    }),

  generateInterviewDraft: (slug: string, signal?: AbortSignal): Promise<InterviewDraftResponse> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/interview/draft`, {
      method: 'POST',
      body: '{}',
      signal,
    }),

  getArticle: (slug: string): Promise<ArticleDetail> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}`, { method: 'GET' }),

  saveDraft: (
    slug: string,
    content: string,
    options?: { snapshotLabel?: string; snapshotSource?: SnapshotSource },
  ): Promise<ArticleDetail> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}`, {
      method: 'PUT',
      body: JSON.stringify({ content, ...options }),
    }),

  migrateLegacy: (slug: string): Promise<ArticleDetail> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/migrate`, { method: 'POST', body: '{}' }),

  createSnapshot: (slug: string, label: string): Promise<ArticleDetail> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/snapshots`, {
      method: 'POST',
      body: JSON.stringify({ label }),
    }),

  rollbackSnapshot: (slug: string, snapshotId: string): Promise<ArticleDetail> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ snapshotId }),
    }),

  rewriteSelection: (slug: string, payload: SelectionRewriteRequest): Promise<SelectionRewriteResponse> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/rewrite-selection`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runAiCheck: (slug: string, content?: string): Promise<{ report: AiCheckReport; article: ArticleDetail }> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/ai-check`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  runSkill: (
    slug: string,
    skillId: string,
    content?: string,
    extraInstruction?: string,
  ): Promise<{
    mode: 'ai-check' | 'wechat-html' | 'skill-run'
    report?: AiCheckReport
    html?: string
    record?: SkillRunRecord
    article: ArticleDetail
  }> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/skills`, {
      method: 'POST',
      body: JSON.stringify({ skillId, content, extraInstruction }),
    }),

  generatePlatform: (
    slug: string,
    platform: PlatformId,
    options?: { styleId?: WechatStyleId; draftContent?: string },
  ): Promise<ArticleDetail> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/platforms`, {
      method: 'POST',
      body: JSON.stringify({ platform, ...options }),
    }),

  savePlatform: (
    slug: string,
    platform: PlatformId,
    content: string,
    styleId?: WechatStyleId,
  ): Promise<ArticleDetail> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/platforms`, {
      method: 'PUT',
      body: JSON.stringify({ platform, content, styleId }),
    }),

  uploadAsset: (
    slug: string,
    filename: string,
    dataBase64: string,
  ): Promise<{ asset: AssetInfo; article: ArticleDetail }> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/assets`, {
      method: 'POST',
      body: JSON.stringify({ action: 'upload', filename, dataBase64 }),
    }),

  importExtraAsset: (slug: string, extraId: string): Promise<{ asset: AssetInfo; article: ArticleDetail }> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/assets`, {
      method: 'POST',
      body: JSON.stringify({ action: 'import', extraId }),
    }),

  suggestImagePrompt: (
    slug: string,
    usage: 'cover' | 'inline' | 'card',
  ): Promise<{ prompt: string; model: string }> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/assets`, {
      method: 'POST',
      body: JSON.stringify({ action: 'suggest-prompt', usage }),
    }),

  generateImage: (
    slug: string,
    prompt: string,
    aspectRatio: AspectRatio,
  ): Promise<{ asset: AssetInfo; article: ArticleDetail }> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/assets`, {
      method: 'POST',
      body: JSON.stringify({ action: 'generate', prompt, aspectRatio }),
    }),

  deleteAsset: (slug: string, assetName: string): Promise<{ article: ArticleDetail }> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/assets/${encodeURIComponent(assetName)}`, {
      method: 'DELETE',
    }),

  getVaultOverview: (): Promise<VaultOverviewSnapshot> =>
    requestJson('/api/vault/overview', { method: 'GET' }),

  getVaultDoc: (path: string): Promise<VaultDocumentDetail> =>
    requestJson(`/api/vault/doc?path=${encodeURIComponent(path)}`, { method: 'GET' }),

  saveVaultDoc: (path: string, content: string): Promise<VaultSaveDocResponse> =>
    requestJson('/api/vault/doc', {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    }),

  vaultAssetUrl: (dirRel: string, src: string): string =>
    `${DEFAULT_ROUTE_PREFIX}/api/vault/asset?dir=${encodeURIComponent(dirRel)}&src=${encodeURIComponent(src)}`,

  searchVault: (q: string, scope: SearchScope = 'all', limit = 20): Promise<VaultSearchResult> =>
    requestJson(
      `/api/vault/search?q=${encodeURIComponent(q)}&scope=${encodeURIComponent(scope)}&limit=${encodeURIComponent(String(limit))}`,
      { method: 'GET' },
    ),

  assembleVaultTopic: (topic: string, limit = 24): Promise<AssembleTopicResult> =>
    requestJson(
      `/api/vault/assemble?topic=${encodeURIComponent(topic)}&limit=${encodeURIComponent(String(limit))}`,
      { method: 'GET' },
    ),

  getVaultLint: (): Promise<VaultLintBundle> =>
    requestJson('/api/vault/lint', { method: 'GET' }),

  syncVaultIndex: (): Promise<SyncVaultIndexResult> =>
    requestJson('/api/vault/actions/sync-index', { method: 'POST', body: '{}' }),

  writeVaultHealthReport: (): Promise<WriteHealthReportResult> =>
    requestJson('/api/vault/actions/write-health-report', { method: 'POST', body: '{}' }),

  triageVaultInbox: (payload: TriageInboxRequest): Promise<InboxTriageResult> =>
    requestJson('/api/vault/actions/triage-inbox', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createDraftFromDoc: (payload: DraftFromDocRequest): Promise<ArticleDetail> =>
    requestJson('/api/vault/actions/draft-from-doc', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
}
