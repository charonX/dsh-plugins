import type {
  AiCheckReport,
  ApiErrorBody,
  ArticleDetail,
  ArticleSummary,
  AspectRatio,
  AssetInfo,
  DbsSkillInfo,
  MediaStationSettingsPatch,
  MediaStationSettingsView,
  PlatformId,
  SelectionRewriteRequest,
  SelectionRewriteResponse,
  SkillRunRecord,
  SnapshotSource,
  WechatStyleId,
  WorkbenchBootstrap,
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
}
