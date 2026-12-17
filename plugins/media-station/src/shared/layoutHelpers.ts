import type { ArticleSummary, PlatformId, TopicSummary } from './api.js'

export const DOCK_DEFAULT_WIDTH = 560
export const DOCK_EXPANDED_WIDTH = 700
export const DOCK_MIN_WIDTH = 420
export const DOCK_MAX_WIDTH = 780
export const DOCK_WIDTH_STORAGE_KEY = 'dsh-media-station-dock-width'

export type ArticleStatusKind = 'legacy' | 'published' | 'review' | 'draft'

export function clampDockWidth(width: number): number {
  if (!Number.isFinite(width)) return DOCK_DEFAULT_WIDTH
  return Math.round(Math.min(DOCK_MAX_WIDTH, Math.max(DOCK_MIN_WIDTH, width)))
}

export function parseStoredDockWidth(raw: string | null | undefined): number {
  if (!raw) return DOCK_DEFAULT_WIDTH
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) return DOCK_DEFAULT_WIDTH
  return clampDockWidth(parsed)
}

export function isDockExpandedWidth(width: number): boolean {
  const midpoint = (DOCK_DEFAULT_WIDTH + DOCK_EXPANDED_WIDTH) / 2
  return width >= midpoint
}

export function getNextDockToggleWidth(width: number): number {
  return isDockExpandedWidth(width) ? DOCK_DEFAULT_WIDTH : DOCK_EXPANDED_WIDTH
}

export function filterDraftArticles(
  articles: readonly ArticleSummary[],
  query: string,
): ArticleSummary[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...articles]
  return articles.filter(
    (item) => item.slug.toLowerCase().includes(q) || item.title.toLowerCase().includes(q),
  )
}

export function filterTopics(
  topics: readonly TopicSummary[],
  query: string,
): TopicSummary[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...topics]
  return topics.filter((item) => [
    item.title,
    item.source,
    item.angle,
    item.audience,
    item.excerpt,
    item.tags.join(' '),
  ].some((field) => field.toLowerCase().includes(q)))
}

export function getArticlePlatformBadges(
  article: Pick<ArticleSummary, 'hasWechatHtml' | 'hasXiaohongshu' | 'hasWechatTuwen'>,
): PlatformId[] {
  const badges: PlatformId[] = []
  if (article.hasWechatHtml) badges.push('wechat')
  if (article.hasXiaohongshu) badges.push('xiaohongshu')
  if (article.hasWechatTuwen) badges.push('wechat-tuwen')
  return badges
}

export function resolveArticleStatusKind(
  article: Pick<ArticleSummary, 'kind' | 'status'>,
): ArticleStatusKind {
  if (article.kind === 'legacy-file') return 'legacy'
  const normalized = article.status.trim().toLowerCase()
  if (normalized === 'published') return 'published'
  if (normalized === 'review') return 'review'
  return 'draft'
}

export function shortDraftsDirLabel(draftsDir: string): string {
  const clean = draftsDir.replace(/\/+$/, '')
  const parts = clean.split('/').filter((part) => part.length > 0)
  if (parts.length >= 2) {
    return `${parts[parts.length - 2]}/${parts[parts.length - 1]}/`
  }
  return `${clean}/`
}

export function formatShortTimestamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const mi = String(date.getMinutes()).padStart(2, '0')
  return `${mm}/${dd} ${hh}:${mi}`
}

export function isEmptyDraftContent(content: string): boolean {
  const stripped = content
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/u, '')
    .replace(/^#\s+.*$/mu, '')
    .trim()
  return stripped.length < 24
}
