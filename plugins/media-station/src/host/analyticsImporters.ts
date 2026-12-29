import type {
  AnalyticsAccountDailyInput,
  AnalyticsArticleImportInput,
  AnalyticsCommentCluster,
  AnalyticsCommentImportInput,
  AnalyticsImportRequest,
  AnalyticsSyncSource,
  PlatformCapabilities,
  PlatformId,
  ReadSourceMetric,
} from '../shared/api.js'
import { MediaStationError } from './errors.js'

export interface NormalizedArticleImport {
  readonly externalId: string
  readonly platform: PlatformId
  readonly title: string
  readonly url: string
  readonly publishedAt: string
  readonly reads: number
  readonly impressions: number | null
  readonly coverClickRate: number | null
  readonly readUsers: number | null
  readonly deliveries: number | null
  readonly completionRate: number | null
  readonly avgReadSeconds: number | null
  readonly shares: number
  readonly likes: number
  readonly favorites: number
  readonly commentsCount: number
  readonly netFollows: number
  readonly readSources: readonly ReadSourceMetric[] | null
  readonly capabilities: PlatformCapabilities
  readonly syncSource: AnalyticsSyncSource
  readonly daily: readonly {
    readonly date: string
    readonly reads: number
    readonly readUsers: number | null
    readonly shares: number
    readonly netFollows: number
  }[]
}

export interface NormalizedCommentImport {
  readonly externalCommentId: string
  readonly externalArticleId: string
  readonly articleTitle: string
  readonly platform: PlatformId
  readonly author: string
  readonly content: string
  readonly likes: number
  readonly elected: boolean
  readonly replied: boolean
  readonly existingReply: string | null
  readonly cluster: AnalyticsCommentCluster
  readonly createdAt: string
}

export interface NormalizedImportBundle {
  readonly articles: readonly NormalizedArticleImport[]
  readonly comments: readonly NormalizedCommentImport[]
  readonly accountDaily: readonly Required<AnalyticsAccountDailyInput>[]
}

const VALID_PLATFORMS = new Set<PlatformId>(['wechat', 'xiaohongshu', 'wechat-tuwen'])
const VALID_CLUSTERS = new Set<AnalyticsCommentCluster>(['question', 'challenge', 'resonance', 'unclassified'])

function normalizePlatform(value: unknown, fallback: PlatformId = 'wechat'): PlatformId {
  if (typeof value === 'string' && VALID_PLATFORMS.has(value as PlatformId)) {
    return value as PlatformId
  }
  return fallback
}

function normalizeSyncSource(value: unknown): AnalyticsSyncSource {
  if (value === 'ego-browser' || value === 'official-api' || value === 'import') {
    return value
  }
  return 'import'
}

export function classifyCommentCluster(content: string): AnalyticsCommentCluster {
  const text = content.trim()
  if (/[？?]|怎么|如何|能否|请问|求问|好奇|哪里|有没有|为什么/.test(text)) {
    return 'question'
  }
  if (/但是|不过|未必|觉得|其实|质疑|问题在于|解决不了|真的吗/.test(text)) {
    return 'challenge'
  }
  if (/太真实|收藏|转发|感谢|学到了|说得对|认同|共鸣|写得好|受启发/.test(text)) {
    return 'resonance'
  }
  return 'unclassified'
}

function parseOptionalFloat(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  const text = String(raw).trim().replace(/,/g, '').replace(/%$/, '')
  if (text === '' || text === '-' || text === '—') return null
  const num = Number(text)
  return Number.isFinite(num) ? num : null
}

function parseOptionalSeconds(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  const text = String(raw).trim()
  if (text === '' || text === '-' || text === '—') return null
  const minSecMatch = text.match(/^(\d+(?:\.\d+)?)\s*(?:分|m|min)\s*(\d+(?:\.\d+)?)?\s*(?:秒|s|sec)?$/i)
  if (minSecMatch) {
    const mins = Number(minSecMatch[1])
    const secs = minSecMatch[2] ? Number(minSecMatch[2]) : 0
    return Number.isFinite(mins) && Number.isFinite(secs) ? mins * 60 + secs : null
  }
  const stripped = text.replace(/,/g, '').replace(/(?:s|sec|秒)$/i, '').trim()
  if (stripped === '') return null
  const num = Number(stripped)
  return Number.isFinite(num) ? num : null
}

function parseIntOrZero(raw: unknown): number {
  const parsed = parseOptionalFloat(raw)
  return parsed === null ? 0 : Math.max(0, Math.round(parsed))
}

function parseBool(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw
  const text = String(raw ?? '').trim().toLowerCase()
  return text === '1' || text === 'true' || text === 'yes' || text === '是' || text === '已精选' || text === '已回复'
}

function parseCsvRows(rawText: string): string[][] {
  const cleaned = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          cell += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(cell.trim())
      cell = ''
    } else if (ch === '\n') {
      row.push(cell.trim())
      if (row.some((c) => c !== '')) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  row.push(cell.trim())
  if (row.some((c) => c !== '')) rows.push(row)
  return rows
}

function buildHeaderIndex(headers: readonly string[]): Map<string, number> {
  const map = new Map<string, number>()
  headers.forEach((h, idx) => {
    const key = h.trim().toLowerCase()
    if (key !== '' && !map.has(key)) map.set(key, idx)
  })
  return map
}

function pickField(row: readonly string[], headers: Map<string, number>, aliases: readonly string[]): string | undefined {
  for (const alias of aliases) {
    const idx = headers.get(alias.toLowerCase())
    if (idx !== undefined) return row[idx]
  }
  return undefined
}

function normalizeDateText(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().replace(/(\d{4})\/(\d{1,2})\/(\d{1,2})/g, (_m, y, m, d) =>
    `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
  )
}

function assertPlainObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new MediaStationError(400, 'INVALID_IMPORT', `${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function normalizeArticle(
  rawItem: AnalyticsArticleImportInput,
  defaultPlatform: PlatformId,
  syncSource: AnalyticsSyncSource,
): NormalizedArticleImport {
  const obj = assertPlainObject(rawItem, 'Article item')
  if (typeof obj.title !== 'string' || obj.title.trim() === '') {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'Article title must be a non-empty string')
  }
  const item = obj as unknown as AnalyticsArticleImportInput
  const title = obj.title.trim()
  const platform = normalizePlatform(item.platform, defaultPlatform)
  const rawPub = item.publishedAt === undefined ? '' : typeof item.publishedAt === 'string' ? normalizeDateText(item.publishedAt) : ''
  if (item.publishedAt !== undefined && typeof item.publishedAt !== 'string') {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'Article publishedAt must be a string')
  }
  const publishedAt = rawPub || new Date().toISOString().slice(0, 10)
  if (item.externalId !== undefined && typeof item.externalId !== 'string') {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'Article externalId must be a string')
  }
  if (item.url !== undefined && typeof item.url !== 'string') {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'Article url must be a string')
  }
  const externalId = (item.externalId?.trim() || `${platform}:${publishedAt.slice(0, 10)}:${title}`).slice(0, 160)
  const completionRate = parseOptionalFloat(item.completionRate)
  const impressions = parseOptionalFloat(item.impressions)
  const coverClickRate = parseOptionalFloat(item.coverClickRate)
  const avgReadSeconds = parseOptionalSeconds(item.avgReadSeconds)
  const deliveries = parseOptionalFloat(item.deliveries)
  const readUsers = parseOptionalFloat(item.readUsers)
  const readSources = Array.isArray(item.readSources) && item.readSources.length > 0
    ? item.readSources
        .filter((s) => s && typeof s.label === 'string' && s.label.trim() !== '')
        .map((s) => ({
          label: s.label.trim(),
          reads: Math.max(0, Math.round(Number(s.reads) || 0)),
          percentage: Number((Number(s.percentage) || 0).toFixed(1)),
        }))
    : null

  const capabilities: PlatformCapabilities = {
    supportsImpressions: impressions !== null,
    supportsCoverClickRate: coverClickRate !== null,
    supportsCompletionRate: completionRate !== null,
    supportsAvgReadSeconds: avgReadSeconds !== null,
    supportsReadSources: readSources !== null && readSources.length > 0,
    supportsDeliveries: deliveries !== null,
    supportsFollows: true,
    supportsComments: true,
    supportsCommentWrite: syncSource === 'official-api',
  }

  return {
    externalId,
    platform,
    title,
    url: (item.url ?? '').trim(),
    publishedAt,
    reads: parseIntOrZero(item.reads),
    impressions: impressions === null ? null : Math.max(0, Math.round(impressions)),
    coverClickRate: coverClickRate === null ? null : Number(coverClickRate.toFixed(1)),
    readUsers: readUsers === null ? null : Math.max(0, Math.round(readUsers)),
    deliveries: deliveries === null ? null : Math.max(0, Math.round(deliveries)),
    completionRate,
    avgReadSeconds: avgReadSeconds === null ? null : Math.max(0, Math.round(avgReadSeconds)),
    shares: parseIntOrZero(item.shares),
    likes: parseIntOrZero(item.likes),
    favorites: parseIntOrZero(item.favorites),
    commentsCount: parseIntOrZero(item.commentsCount),
    netFollows: parseIntOrZero(item.netFollows),
    readSources,
    capabilities,
    syncSource,
    daily: Array.isArray(item.daily)
      ? item.daily
          .filter((d) => d && typeof d === 'object' && typeof d.date === 'string' && d.date.trim() !== '')
          .map((d) => ({
            date: normalizeDateText(d.date).slice(0, 10),
            reads: parseIntOrZero(d.reads),
            readUsers: d.readUsers === undefined || d.readUsers === null ? null : parseIntOrZero(d.readUsers),
            shares: parseIntOrZero(d.shares),
            netFollows: parseIntOrZero(d.netFollows),
          }))
      : [],
  }
}

function normalizeComment(
  rawItem: AnalyticsCommentImportInput,
  defaultPlatform: PlatformId,
  idx: number,
): NormalizedCommentImport {
  const obj = assertPlainObject(rawItem, 'Comment item')
  if (typeof obj.content !== 'string' || obj.content.trim() === '') {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'Comment content must be a non-empty string')
  }
  const item = obj as unknown as AnalyticsCommentImportInput
  const content = obj.content.trim()
  const platform = normalizePlatform(item.platform, defaultPlatform)
  if (item.createdAt !== undefined && typeof item.createdAt !== 'string') {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'Comment createdAt must be a string')
  }
  if (item.author !== undefined && typeof item.author !== 'string') {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'Comment author must be a string')
  }
  const createdAt = (normalizeDateText(item.createdAt) || new Date().toISOString()).trim()
  const author = (item.author || '匿名读者').trim()
  const externalArticleId = (typeof item.externalArticleId === 'string' ? item.externalArticleId : '').trim()
  const articleTitle = (typeof item.articleTitle === 'string' ? item.articleTitle : '').trim()
  const externalCommentId = (typeof item.externalCommentId === 'string' && item.externalCommentId.trim()
    ? item.externalCommentId.trim()
    : `${platform}:${externalArticleId || articleTitle}:${createdAt}:${author}:${idx}`).slice(0, 160)
  const cluster = item.cluster && VALID_CLUSTERS.has(item.cluster)
    ? item.cluster
    : classifyCommentCluster(content)
  const existingReply = typeof item.existingReply === 'string' ? (item.existingReply.trim() || null) : null

  return {
    externalCommentId,
    externalArticleId,
    articleTitle,
    platform,
    author,
    content,
    likes: parseIntOrZero(item.likes),
    elected: Boolean(item.elected),
    replied: Boolean(item.replied) || existingReply !== null,
    existingReply,
    cluster,
    createdAt,
  }
}

export function parseAnalyticsImport(request: AnalyticsImportRequest): NormalizedImportBundle {
  assertPlainObject(request, 'Import payload')
  if (request.rawText !== undefined && typeof request.rawText !== 'string') {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'rawText must be a string')
  }
  if (request.articles !== undefined && !Array.isArray(request.articles)) {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'articles must be an array')
  }
  if (request.comments !== undefined && !Array.isArray(request.comments)) {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'comments must be an array')
  }
  if (request.accountDaily !== undefined && !Array.isArray(request.accountDaily)) {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'accountDaily must be an array')
  }

  const defaultPlatform = normalizePlatform(request.platform, 'wechat')
  const syncSource = normalizeSyncSource(request.syncSource)
  const format = request.format ?? 'json'
  if (format !== 'json' && format !== 'csv-articles' && format !== 'csv-comments') {
    throw new MediaStationError(400, 'INVALID_IMPORT', `Unsupported import format "${String(format)}"`)
  }

  if (format === 'csv-articles') {
    if (!request.rawText || request.rawText.trim() === '') {
      throw new MediaStationError(400, 'INVALID_IMPORT', 'rawText CSV content is required')
    }
    const rows = parseCsvRows(request.rawText)
    if (rows.length < 2) {
      throw new MediaStationError(400, 'INVALID_IMPORT', 'CSV must include header and at least one data row')
    }
    const headers = buildHeaderIndex(rows[0]!)
    const articles: NormalizedArticleImport[] = []
    for (const row of rows.slice(1)) {
      const title = pickField(row, headers, ['标题', '文章标题', '笔记标题', 'title']) ?? ''
      if (title.trim() === '') continue
      const input: AnalyticsArticleImportInput = {
        externalId: pickField(row, headers, ['externalId', 'msgid', '文章id', '笔记id', 'noteId']),
        platform: defaultPlatform,
        title,
        url: pickField(row, headers, ['url', '链接', '文章链接', '笔记链接']),
        publishedAt: normalizeDateText(pickField(row, headers, ['发布时间', '发表时间', '笔记首发时间', '首发时间', '日期', 'publishedAt', 'date'])) || '',
        reads: parseIntOrZero(pickField(row, headers, ['阅读次数', '阅读量', '图文页阅读次数', '观看', '观看数', '观看量', 'reads'])),
        impressions: parseOptionalFloat(pickField(row, headers, ['曝光', '曝光数', '曝光量', 'impressions'])),
        coverClickRate: parseOptionalFloat(pickField(row, headers, ['封面点击率', '点击率', 'coverClickRate'])),
        readUsers: parseOptionalFloat(pickField(row, headers, ['阅读人数', '图文页阅读人数', 'readUsers'])),
        deliveries: parseOptionalFloat(pickField(row, headers, ['送达人数', 'deliveries'])),
        completionRate: parseOptionalFloat(pickField(row, headers, ['读完率', '阅读完成率', 'completionRate'])),
        avgReadSeconds: parseOptionalSeconds(pickField(row, headers, ['平均阅读时长', '人均观看时长', '平均观看时长', 'avgReadSeconds'])),
        shares: parseIntOrZero(pickField(row, headers, ['转发次数', '分享次数', '分享人数', '分享', 'shares'])),
        likes: parseIntOrZero(pickField(row, headers, ['点赞数', '赞', '点赞', 'likes'])),
        favorites: parseIntOrZero(pickField(row, headers, ['收藏数', '在看数', '在看', '收藏', 'favorites'])),
        commentsCount: parseIntOrZero(pickField(row, headers, ['留言数', '评论数', '评论', 'commentsCount'])),
        netFollows: parseIntOrZero(pickField(row, headers, ['净增关注', '阅读后关注', '新增关注', '涨粉', '笔记涨粉', 'netFollows'])),
      }
      articles.push(normalizeArticle(input, defaultPlatform, syncSource))
    }
    return { articles, comments: [], accountDaily: [] }
  }

  if (format === 'csv-comments') {
    if (!request.rawText || request.rawText.trim() === '') {
      throw new MediaStationError(400, 'INVALID_IMPORT', 'rawText CSV content is required')
    }
    const rows = parseCsvRows(request.rawText)
    if (rows.length < 2) {
      throw new MediaStationError(400, 'INVALID_IMPORT', 'CSV must include header and at least one data row')
    }
    const headers = buildHeaderIndex(rows[0]!)
    const comments: NormalizedCommentImport[] = []
    rows.slice(1).forEach((row, idx) => {
      const content = pickField(row, headers, ['留言内容', '评论内容', 'content']) ?? ''
      if (content.trim() === '') return
      const existingReply = pickField(row, headers, ['作者回复', '回复内容', 'existingReply'])
      const input: AnalyticsCommentImportInput = {
        externalCommentId: pickField(row, headers, ['commentId', '评论id', 'externalCommentId']),
        externalArticleId: pickField(row, headers, ['articleId', 'msgid', 'externalArticleId']),
        articleTitle: pickField(row, headers, ['文章标题', '标题', 'articleTitle']),
        platform: defaultPlatform,
        author: pickField(row, headers, ['昵称', '作者', '用户', 'author']) ?? '匿名读者',
        content,
        likes: parseIntOrZero(pickField(row, headers, ['点赞数', '赞', 'likes'])),
        elected: parseBool(pickField(row, headers, ['精选', '是否精选', 'elected'])),
        replied: parseBool(pickField(row, headers, ['已回复', 'replied'])),
        existingReply: existingReply ?? null,
        createdAt: normalizeDateText(pickField(row, headers, ['留言时间', '评论时间', '时间', 'createdAt'])) || '',
      }
      comments.push(normalizeComment(input, defaultPlatform, idx))
    })
    return { articles: [], comments, accountDaily: [] }
  }

  let parsedRaw: Partial<AnalyticsImportRequest> = request
  if (request.rawText && request.rawText.trim() !== '') {
    try {
      const obj = JSON.parse(request.rawText) as unknown
      if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
        throw new Error('JSON root must be an object')
      }
      parsedRaw = obj as Partial<AnalyticsImportRequest>
    } catch (err) {
      throw new MediaStationError(400, 'INVALID_IMPORT', err instanceof Error ? err.message : 'Invalid JSON payload')
    }
  }

  if (parsedRaw.articles !== undefined && !Array.isArray(parsedRaw.articles)) {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'articles must be an array')
  }
  if (parsedRaw.comments !== undefined && !Array.isArray(parsedRaw.comments)) {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'comments must be an array')
  }
  if (parsedRaw.accountDaily !== undefined && !Array.isArray(parsedRaw.accountDaily)) {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'accountDaily must be an array')
  }

  const articles = Array.isArray(parsedRaw.articles)
    ? parsedRaw.articles.map((item) => normalizeArticle(item, defaultPlatform, syncSource))
    : []
  const comments = Array.isArray(parsedRaw.comments)
    ? parsedRaw.comments.map((item, idx) => normalizeComment(item, defaultPlatform, idx))
    : []
  const accountDaily = Array.isArray(parsedRaw.accountDaily)
    ? parsedRaw.accountDaily
        .filter((item) => item && typeof item === 'object' && typeof item.date === 'string' && item.date.trim() !== '')
        .map((item) => ({
          date: normalizeDateText(item.date).slice(0, 10),
          platform: normalizePlatform(item.platform, defaultPlatform),
          newFollows: parseIntOrZero(item.newFollows),
          unfollows: parseIntOrZero(item.unfollows),
          netFollows: item.netFollows !== undefined
            ? Math.round(Number(item.netFollows) || 0)
            : parseIntOrZero(item.newFollows) - parseIntOrZero(item.unfollows),
          cumulateFollows: item.cumulateFollows === undefined || item.cumulateFollows === null
            ? null
            : parseIntOrZero(item.cumulateFollows),
        }))
    : []

  if (articles.length === 0 && comments.length === 0 && accountDaily.length === 0) {
    throw new MediaStationError(400, 'INVALID_IMPORT', 'No valid articles, comments, or account metrics found')
  }

  return { articles, comments, accountDaily }
}
