import type {
  AnalyticsArticleDetailResponse,
  AnalyticsBindDraftResponse,
  AnalyticsCommentFilter,
  AnalyticsCommentRecord,
  AnalyticsDashboardSnapshot,
  AnalyticsImportRequest,
  AnalyticsImportResponse,
  AnalyticsPlatformFilter,
  AnalyticsPromoteCommentResponse,
  AnalyticsRange,
  AnalyticsReviewInfo,
  AnalyticsSessionInfo,
  AnalyticsSyncConfigPatch,
  AnalyticsSyncRunResponse,
  AnalyticsSyncStateView,
  ApiErrorBody,
  ArticleDetail,
  ArticleSessionInfo,
  ArticleSummary,
  AspectRatio,
  AssembleTopicResult,
  AssetInfo,
  CardChannel,
  CardRenderResponse,
  CardValidationResponse,
  DbsSkillInfo,
  DraftFromDocRequest,
  InboxTriageResult,
  MediaStationSettingsPatch,
  MediaStationSettingsView,
  PlatformId,
  PromoteTopicResult,
  PublishBrief,
  SearchScope,
  SnapshotSource,
  StyleSummary,
  SyncVaultIndexResult,
  TopicDetail,
  TopicInput,
  TopicPatch,
  TopicSummary,
  TriageInboxRequest,
  VaultDocumentDetail,
  VaultLintBundle,
  VaultOverviewSnapshot,
  VaultSaveDocResponse,
  VaultSearchResult,
  WechatValidationResponse,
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

  listTopics: (): Promise<{ topics: TopicSummary[] }> =>
    requestJson('/api/topics', { method: 'GET' }),

  getTopic: (id: string): Promise<TopicDetail> =>
    requestJson(`/api/topics/${encodeURIComponent(id)}`, { method: 'GET' }),

  createTopic: (input: TopicInput): Promise<TopicDetail> =>
    requestJson('/api/topics', { method: 'POST', body: JSON.stringify(input) }),

  updateTopic: (id: string, patch: TopicPatch): Promise<TopicDetail> =>
    requestJson(`/api/topics/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  deleteTopic: (id: string): Promise<{ ok: boolean }> =>
    requestJson(`/api/topics/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  promoteTopic: (id: string): Promise<PromoteTopicResult> =>
    requestJson(`/api/topics/${encodeURIComponent(id)}/promote`, { method: 'POST', body: '{}' }),

  getArticleSession: (slug: string, signal?: AbortSignal): Promise<ArticleSessionInfo> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/session`, { method: 'GET', signal }),

  bindArticleSession: (slug: string, sessionId: string): Promise<ArticleSessionInfo> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/session`, {
      method: 'PUT',
      body: JSON.stringify({ sessionId }),
    }),

  unbindArticleSession: (slug: string): Promise<{ ok: boolean }> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/session`, { method: 'DELETE' }),

  reconcileArticle: (slug: string): Promise<ArticleDetail> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/reconcile`, { method: 'POST', body: '{}' }),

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

  detectAigc: (slug: string): Promise<ArticleDetail> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/aigc/detect`, {
      method: 'POST',
      body: '{}',
    }),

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

  listStyles: (): Promise<{ styles: StyleSummary[] }> =>
    requestJson('/api/styles', { method: 'GET' }),

  savePlatform: (
    slug: string,
    platform: PlatformId,
    content: string,
    meta?: { styleId?: string; paletteId?: string },
  ): Promise<ArticleDetail> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/platforms`, {
      method: 'PUT',
      body: JSON.stringify({ platform, content, ...meta }),
    }),

  savePublishBrief: (
    slug: string,
    channel: PlatformId,
    brief: PublishBrief,
  ): Promise<ArticleDetail> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/publish-prep`, {
      method: 'PUT',
      body: JSON.stringify({ channel, brief }),
    }),

  confirmPublishPlan: (
    slug: string,
    channel: PlatformId,
    selection?: { styleId?: string; paletteId?: string },
  ): Promise<ArticleDetail> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/publish-prep`, {
      method: 'PUT',
      body: JSON.stringify({ channel, confirm: true, ...(selection ?? {}) }),
    }),

  validateWechat: (
    slug: string,
    options?: { content?: string; styleId?: string },
  ): Promise<WechatValidationResponse> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/wechat/validate`, {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    }),

  renderCards: (
    slug: string,
    channel: CardChannel,
    options?: { styleId?: string; paletteId?: string; only?: string[] },
  ): Promise<CardRenderResponse> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/cards/${encodeURIComponent(channel)}/render`, {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    }),

  rethemeCards: (
    slug: string,
    channel: CardChannel,
    paletteId: string,
    styleId?: string,
  ): Promise<CardRenderResponse> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/cards/${encodeURIComponent(channel)}/retheme`, {
      method: 'POST',
      body: JSON.stringify({ paletteId, styleId }),
    }),

  validateCards: (
    slug: string,
    channel: CardChannel,
    styleId?: string,
  ): Promise<CardValidationResponse> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/cards/${encodeURIComponent(channel)}/validate`, {
      method: 'POST',
      body: JSON.stringify({ styleId }),
    }),

  applyCardAsCover: (
    slug: string,
    channel: CardChannel,
    filename: string,
  ): Promise<{ asset: AssetInfo; article: ArticleDetail }> =>
    requestJson(`/api/articles/${encodeURIComponent(slug)}/cards/${encodeURIComponent(channel)}/apply-cover`, {
      method: 'POST',
      body: JSON.stringify({ filename }),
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

  getAnalyticsDashboard: (
    platform: AnalyticsPlatformFilter = 'all',
    range: AnalyticsRange = '7d',
  ): Promise<AnalyticsDashboardSnapshot> =>
    requestJson(
      `/api/analytics/dashboard?platform=${encodeURIComponent(platform)}&range=${encodeURIComponent(range)}`,
      { method: 'GET' },
    ),

  getAnalyticsArticleDetail: (id: string): Promise<AnalyticsArticleDetailResponse> =>
    requestJson(`/api/analytics/articles/${encodeURIComponent(id)}`, { method: 'GET' }),

  bindAnalyticsDraft: (id: string, slug: string): Promise<AnalyticsBindDraftResponse> =>
    requestJson(`/api/analytics/articles/${encodeURIComponent(id)}/bind`, {
      method: 'POST',
      body: JSON.stringify({ slug }),
    }),

  listAnalyticsComments: (params?: {
    articleId?: string
    platform?: AnalyticsPlatformFilter
    cluster?: AnalyticsCommentFilter
    query?: string
  }): Promise<{ comments: AnalyticsCommentRecord[] }> => {
    const sp = new URLSearchParams()
    if (params?.articleId) sp.set('articleId', params.articleId)
    if (params?.platform) sp.set('platform', params.platform)
    if (params?.cluster) sp.set('cluster', params.cluster)
    if (params?.query) sp.set('q', params.query)
    const qs = sp.toString()
    return requestJson(`/api/analytics/comments${qs ? `?${qs}` : ''}`, { method: 'GET' })
  },

  saveCommentDraftReply: (commentId: string, draftReply: string): Promise<{ comment: AnalyticsCommentRecord }> =>
    requestJson(`/api/analytics/comments/${encodeURIComponent(commentId)}/draft-reply`, {
      method: 'POST',
      body: JSON.stringify({ draftReply }),
    }),

  promoteAnalyticsComment: (
    commentId: string,
    payload?: { title?: string; angle?: string; audience?: string },
  ): Promise<AnalyticsPromoteCommentResponse> =>
    requestJson(`/api/analytics/comments/${encodeURIComponent(commentId)}/promote`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),

  importAnalytics: (payload: AnalyticsImportRequest): Promise<AnalyticsImportResponse> =>
    requestJson('/api/analytics/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listAnalyticsReviews: (): Promise<{ reviews: AnalyticsReviewInfo[] }> =>
    requestJson('/api/analytics/reviews', { method: 'GET' }),

  getAnalyticsSession: (signal?: AbortSignal): Promise<AnalyticsSessionInfo> =>
    requestJson('/api/analytics/session', { method: 'GET', signal }),

  bindAnalyticsSession: (sessionId: string): Promise<AnalyticsSessionInfo> =>
    requestJson('/api/analytics/session', {
      method: 'PUT',
      body: JSON.stringify({ sessionId }),
    }),

  unbindAnalyticsSession: (): Promise<{ ok: boolean }> =>
    requestJson('/api/analytics/session', { method: 'DELETE' }),

  getAnalyticsSyncStatus: (): Promise<AnalyticsSyncStateView> =>
    requestJson('/api/analytics/sync/status', { method: 'GET' }),

  syncWechatAnalytics: (forceFull = false): Promise<AnalyticsSyncRunResponse> =>
    requestJson('/api/analytics/sync/wechat', {
      method: 'POST',
      body: JSON.stringify({ forceFull }),
    }),

  syncXiaohongshuAnalytics: (forceFull = false): Promise<AnalyticsSyncRunResponse> =>
    requestJson('/api/analytics/sync/xiaohongshu', {
      method: 'POST',
      body: JSON.stringify({ forceFull }),
    }),

  updateAnalyticsSyncConfig: (patch: AnalyticsSyncConfigPatch): Promise<AnalyticsSyncStateView> =>
    requestJson('/api/analytics/sync/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
}
