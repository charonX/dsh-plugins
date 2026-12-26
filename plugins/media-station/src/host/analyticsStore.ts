import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  AnalyticsArticleDetailResponse,
  AnalyticsArticleRecord,
  AnalyticsBindDraftResponse,
  AnalyticsCommentCluster,
  AnalyticsCommentClusterSummary,
  AnalyticsCommentFilter,
  AnalyticsCommentRecord,
  AnalyticsDailyMetric,
  AnalyticsDashboardSnapshot,
  AnalyticsImportRequest,
  AnalyticsImportResponse,
  AnalyticsPlatformFilter,
  AnalyticsPromoteCommentResponse,
  AnalyticsRange,
  AnalyticsReviewInfo,
  AnalyticsSyncSource,
  AnalyticsTrendPoint,
  ArticleSummary,
  PlatformCapabilities,
  PlatformId,
  ReadSourceMetric,
} from '../shared/api.js'
import { extractFrontmatter } from '../vault/frontmatter.js'
import { parseAnalyticsImport, type NormalizedArticleImport, type NormalizedCommentImport } from './analyticsImporters.js'
import type { ArticleStore } from './articles.js'
import { MediaStationError } from './errors.js'
import type { TopicStore } from './topics.js'

export interface WechatSyncPlanArticle {
  readonly reads: number
  readonly commentsCount: number
  readonly commentId: string | null
  readonly lastCommentCursor: string | null
  readonly frozen: boolean
}

export interface WechatSyncPlan {
  readonly cutoffDate: string
  readonly forceFull: boolean
  readonly articles: Record<string, WechatSyncPlanArticle>
}

export interface ArticleCursorUpdate {
  readonly externalId: string
  readonly platform: PlatformId
  readonly commentId?: string | null
  readonly lastCommentCursor?: string | null
  readonly frozen?: boolean
}

export interface AnalyticsStoreOptions {
  readonly dbPath: string
  readonly articles: ArticleStore
  readonly topics: TopicStore
  readonly getVaultDir: () => string
  readonly now?: () => Date
}

interface ArticleRow {
  id: string
  platform: string
  external_id: string
  title: string
  url: string
  published_at: string
  article_slug: string | null
  reads: number
  impressions: number | null
  cover_click_rate: number | null
  read_users: number | null
  deliveries: number | null
  completion_rate: number | null
  avg_read_seconds: number | null
  shares: number
  likes: number
  favorites: number
  comments_count: number
  net_follows: number
  read_sources_json: string | null
  capabilities_json: string
  sync_source: string
  updated_at: string
}

interface CommentRow {
  id: string
  article_id: string
  article_title: string
  platform: string
  external_comment_id: string
  author: string
  content: string
  likes: number
  elected: number
  replied: number
  existing_reply: string | null
  cluster: string
  ai_draft_reply: string | null
  topic_id: string | null
  created_at: string
}

function stableId(prefix: string, key: string): string {
  return `${prefix}-${createHash('sha256').update(key).digest('hex').slice(0, 16)}`
}

function normalizeTitleKey(title: string): string {
  return title.toLowerCase().replace(/[\s\-_—–:：,，.。!！?？"'“”‘’()（）]+/g, '')
}

function matchSuggestedSlug(title: string, localArticles: readonly ArticleSummary[]): string | null {
  const target = normalizeTitleKey(title)
  if (target === '') return null
  for (const item of localArticles) {
    const candidate = normalizeTitleKey(item.title)
    if (candidate === target || (candidate.length >= 6 && (target.includes(candidate) || candidate.includes(target)))) {
      return item.slug
    }
  }
  return null
}

function parseJsonOrNull<T>(raw: string | null): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function parseDateCutoff(range: AnalyticsRange, now: Date): string | null {
  if (range === 'all') return null
  const days = range === '7d' ? 7 : 30
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
  return cutoff.toISOString().slice(0, 10)
}

function assertSafeReviewFilename(name: string): string {
  const trimmed = name.trim().replace(/\.md$/i, '')
  const cleaned = trimmed
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
  return `${cleaned || `review-${Date.now()}`}.md`
}

export class AnalyticsStore {
  private readonly db: DatabaseSync
  private readonly articles: ArticleStore
  private readonly topics: TopicStore
  private readonly getVaultDir: () => string
  private readonly now: () => Date
  private closed = false

  constructor(options: AnalyticsStoreOptions) {
    mkdirSync(dirname(options.dbPath), { recursive: true })
    this.db = new DatabaseSync(options.dbPath)
    this.articles = options.articles
    this.topics = options.topics
    this.getVaultDir = options.getVaultDir
    this.now = options.now ?? (() => new Date())
    this.initSchema()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS analytics_articles (
        id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        external_id TEXT NOT NULL,
        title TEXT NOT NULL,
        url TEXT NOT NULL DEFAULT '',
        published_at TEXT NOT NULL,
        article_slug TEXT,
        reads INTEGER NOT NULL DEFAULT 0,
        impressions INTEGER,
        cover_click_rate REAL,
        read_users INTEGER,
        deliveries INTEGER,
        completion_rate REAL,
        avg_read_seconds INTEGER,
        shares INTEGER NOT NULL DEFAULT 0,
        likes INTEGER NOT NULL DEFAULT 0,
        favorites INTEGER NOT NULL DEFAULT 0,
        comments_count INTEGER NOT NULL DEFAULT 0,
        net_follows INTEGER NOT NULL DEFAULT 0,
        read_sources_json TEXT,
        capabilities_json TEXT NOT NULL,
        sync_source TEXT NOT NULL DEFAULT 'import',
        updated_at TEXT NOT NULL,
        UNIQUE(platform, external_id)
      );

      CREATE TABLE IF NOT EXISTS analytics_daily_metrics (
        article_id TEXT NOT NULL,
        date TEXT NOT NULL,
        reads INTEGER NOT NULL DEFAULT 0,
        read_users INTEGER,
        shares INTEGER NOT NULL DEFAULT 0,
        net_follows INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (article_id, date)
      );

      CREATE TABLE IF NOT EXISTS analytics_comments (
        id TEXT PRIMARY KEY,
        article_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        external_comment_id TEXT NOT NULL,
        author TEXT NOT NULL,
        content TEXT NOT NULL,
        likes INTEGER NOT NULL DEFAULT 0,
        elected INTEGER NOT NULL DEFAULT 0,
        replied INTEGER NOT NULL DEFAULT 0,
        existing_reply TEXT,
        cluster TEXT NOT NULL DEFAULT 'unclassified',
        ai_draft_reply TEXT,
        topic_id TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(platform, external_comment_id)
      );

      CREATE TABLE IF NOT EXISTS analytics_account_daily (
        platform TEXT NOT NULL,
        date TEXT NOT NULL,
        new_follows INTEGER NOT NULL DEFAULT 0,
        unfollows INTEGER NOT NULL DEFAULT 0,
        net_follows INTEGER NOT NULL DEFAULT 0,
        cumulate_follows INTEGER,
        PRIMARY KEY (platform, date)
      );

      CREATE TABLE IF NOT EXISTS analytics_sync_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)

    const columns = this.db.prepare('PRAGMA table_info(analytics_articles)').all() as Array<{ name: string }>
    const existingCols = new Set(columns.map((c) => c.name))
    if (!existingCols.has('comment_id')) {
      this.db.exec('ALTER TABLE analytics_articles ADD COLUMN comment_id TEXT')
    }
    if (!existingCols.has('last_comment_cursor')) {
      this.db.exec('ALTER TABLE analytics_articles ADD COLUMN last_comment_cursor TEXT')
    }
    if (!existingCols.has('frozen')) {
      this.db.exec('ALTER TABLE analytics_articles ADD COLUMN frozen INTEGER NOT NULL DEFAULT 0')
    }
    if (!existingCols.has('impressions')) {
      this.db.exec('ALTER TABLE analytics_articles ADD COLUMN impressions INTEGER')
    }
    if (!existingCols.has('cover_click_rate')) {
      this.db.exec('ALTER TABLE analytics_articles ADD COLUMN cover_click_rate REAL')
    }
  }

  setSyncMeta(key: string, value: string): void {
    this.setMeta(key, value)
  }

  getSyncMeta(key: string): string | null {
    return this.getMeta(key)
  }

  getNow(): Date {
    return this.now()
  }

  getSyncPlan(options?: { forceFull?: boolean; platform?: PlatformId }): WechatSyncPlan {
    const now = this.now()
    const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
    const cutoffDate = cutoff.toISOString().slice(0, 10)
    const forceFull = Boolean(options?.forceFull)
    const platform = options?.platform ?? 'wechat'

    if (!forceFull) {
      this.db.prepare(
        'UPDATE analytics_articles SET frozen = 1 WHERE platform = ? AND substr(published_at, 1, 10) < ?',
      ).run(platform, cutoffDate)
    }

    const rows = this.db.prepare(`
      SELECT external_id, published_at, reads, comments_count, comment_id, last_comment_cursor, frozen
      FROM analytics_articles
      WHERE platform = ?
    `).all(platform) as Array<{
      external_id: string
      published_at: string
      reads: number
      comments_count: number
      comment_id: string | null
      last_comment_cursor: string | null
      frozen: number
    }>

    const articles: Record<string, WechatSyncPlanArticle> = {}
    for (const row of rows) {
      articles[row.external_id] = {
        reads: row.reads,
        commentsCount: row.comments_count,
        commentId: row.comment_id,
        lastCommentCursor: row.last_comment_cursor,
        frozen: !forceFull && (row.frozen === 1 || row.published_at.slice(0, 10) < cutoffDate),
      }
    }
    return { cutoffDate, forceFull, articles }
  }

  updateArticleCursors(updates: readonly ArticleCursorUpdate[]): void {
    if (updates.length === 0) return
    const stmt = this.db.prepare(`
      UPDATE analytics_articles
      SET comment_id = COALESCE(?, comment_id),
          last_comment_cursor = COALESCE(?, last_comment_cursor),
          frozen = COALESCE(?, frozen)
      WHERE platform = ? AND external_id = ?
    `)
    this.db.exec('BEGIN')
    try {
      for (const item of updates) {
        stmt.run(
          item.commentId ?? null,
          item.lastCommentCursor ?? null,
          item.frozen === undefined ? null : (item.frozen ? 1 : 0),
          item.platform,
          item.externalId,
        )
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private setMeta(key: string, value: string): void {
    this.db.prepare(`
      INSERT INTO analytics_sync_meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value)
  }

  private getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM analytics_sync_meta WHERE key = ?').get(key) as { value: string } | undefined
    return row?.value ?? null
  }

  importData(request: AnalyticsImportRequest): AnalyticsImportResponse {
    const bundle = parseAnalyticsImport(request)
    const timestamp = this.now().toISOString()
    const syncSource: AnalyticsSyncSource = request.syncSource ?? 'import'
    const extToArticleId = new Map<string, string>()
    const titleToArticleId = new Map<string, string>()

    const existingRows = this.db.prepare('SELECT id, platform, external_id, title FROM analytics_articles').all() as Array<{
      id: string
      platform: string
      external_id: string
      title: string
    }>
    for (const row of existingRows) {
      extToArticleId.set(`${row.platform}:${row.external_id}`, row.id)
      titleToArticleId.set(`${row.platform}:${normalizeTitleKey(row.title)}`, row.id)
    }

    let importedDaily = 0
    this.db.exec('BEGIN')
    try {
      const upsertArticle = this.db.prepare(`
        INSERT INTO analytics_articles (
          id, platform, external_id, title, url, published_at, article_slug,
          reads, impressions, cover_click_rate, read_users, deliveries, completion_rate, avg_read_seconds,
          shares, likes, favorites, comments_count, net_follows,
          read_sources_json, capabilities_json, sync_source, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(platform, external_id) DO UPDATE SET
          title = excluded.title,
          url = CASE WHEN excluded.url != '' THEN excluded.url ELSE analytics_articles.url END,
          published_at = excluded.published_at,
          reads = excluded.reads,
          impressions = COALESCE(excluded.impressions, analytics_articles.impressions),
          cover_click_rate = COALESCE(excluded.cover_click_rate, analytics_articles.cover_click_rate),
          read_users = excluded.read_users,
          deliveries = excluded.deliveries,
          completion_rate = excluded.completion_rate,
          avg_read_seconds = excluded.avg_read_seconds,
          shares = excluded.shares,
          likes = excluded.likes,
          favorites = excluded.favorites,
          comments_count = excluded.comments_count,
          net_follows = excluded.net_follows,
          read_sources_json = COALESCE(excluded.read_sources_json, analytics_articles.read_sources_json),
          capabilities_json = excluded.capabilities_json,
          sync_source = excluded.sync_source,
          updated_at = excluded.updated_at
      `)

      const upsertDaily = this.db.prepare(`
        INSERT INTO analytics_daily_metrics (article_id, date, reads, read_users, shares, net_follows)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(article_id, date) DO UPDATE SET
          reads = excluded.reads,
          read_users = excluded.read_users,
          shares = excluded.shares,
          net_follows = excluded.net_follows
      `)

      for (const art of bundle.articles) {
        const id = extToArticleId.get(`${art.platform}:${art.externalId}`)
          ?? stableId('aa', `${art.platform}:${art.externalId}`)
        upsertArticle.run(
          id,
          art.platform,
          art.externalId,
          art.title,
          art.url,
          art.publishedAt,
          art.reads,
          art.impressions,
          art.coverClickRate,
          art.readUsers,
          art.deliveries,
          art.completionRate,
          art.avgReadSeconds,
          art.shares,
          art.likes,
          art.favorites,
          art.commentsCount,
          art.netFollows,
          art.readSources ? JSON.stringify(art.readSources) : null,
          JSON.stringify(art.capabilities),
          art.syncSource,
          timestamp,
        )
        extToArticleId.set(`${art.platform}:${art.externalId}`, id)
        titleToArticleId.set(`${art.platform}:${normalizeTitleKey(art.title)}`, id)

        for (const day of art.daily) {
          upsertDaily.run(id, day.date, day.reads, day.readUsers, day.shares, day.netFollows)
          importedDaily += 1
        }
      }

      const upsertComment = this.db.prepare(`
        INSERT INTO analytics_comments (
          id, article_id, platform, external_comment_id, author, content,
          likes, elected, replied, existing_reply, cluster, ai_draft_reply, topic_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)
        ON CONFLICT(platform, external_comment_id) DO UPDATE SET
          likes = excluded.likes,
          elected = excluded.elected,
          replied = excluded.replied,
          existing_reply = COALESCE(excluded.existing_reply, analytics_comments.existing_reply)
      `)

      let importedComments = 0
      for (const cmt of bundle.comments) {
        let articleId = cmt.externalArticleId
          ? extToArticleId.get(`${cmt.platform}:${cmt.externalArticleId}`)
          : undefined
        if (!articleId && cmt.articleTitle) {
          articleId = titleToArticleId.get(`${cmt.platform}:${normalizeTitleKey(cmt.articleTitle)}`)
        }
        if (!articleId) {
          const fallbackTitle = cmt.articleTitle || '未匹配文章'
          const fallbackExt = cmt.externalArticleId || `orphan:${normalizeTitleKey(fallbackTitle)}`
          const stubId = stableId('aa', `${cmt.platform}:${fallbackExt}`)
          const stubCaps: PlatformCapabilities = {
            supportsCompletionRate: false,
            supportsAvgReadSeconds: false,
            supportsReadSources: false,
            supportsDeliveries: false,
            supportsFollows: false,
            supportsComments: true,
            supportsCommentWrite: false,
          }
          upsertArticle.run(
            stubId,
            cmt.platform,
            fallbackExt,
            fallbackTitle,
            '',
            cmt.createdAt.slice(0, 10) || timestamp.slice(0, 10),
            0,
            null,
            null,
            null,
            null,
            null,
            null,
            0,
            0,
            0,
            1,
            0,
            null,
            JSON.stringify(stubCaps),
            syncSource,
            timestamp,
          )
          articleId = stubId
          extToArticleId.set(`${cmt.platform}:${fallbackExt}`, stubId)
        }
        const commentId = stableId('ac', `${cmt.platform}:${cmt.externalCommentId}`)
        upsertComment.run(
          commentId,
          articleId,
          cmt.platform,
          cmt.externalCommentId,
          cmt.author,
          cmt.content,
          cmt.likes,
          cmt.elected ? 1 : 0,
          cmt.replied ? 1 : 0,
          cmt.existingReply,
          cmt.cluster,
          cmt.createdAt,
        )
        importedComments += 1
      }

      const upsertAccountDaily = this.db.prepare(`
        INSERT INTO analytics_account_daily (platform, date, new_follows, unfollows, net_follows, cumulate_follows)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(platform, date) DO UPDATE SET
          new_follows = excluded.new_follows,
          unfollows = excluded.unfollows,
          net_follows = excluded.net_follows,
          cumulate_follows = excluded.cumulate_follows
      `)
      for (const acc of bundle.accountDaily) {
        upsertAccountDaily.run(acc.platform, acc.date, acc.newFollows, acc.unfollows, acc.netFollows, acc.cumulateFollows)
        importedDaily += 1
      }

      const touchedPlatforms = new Set<PlatformId>()
      for (const art of bundle.articles) touchedPlatforms.add(art.platform)
      for (const cmt of bundle.comments) touchedPlatforms.add(cmt.platform)
      for (const acc of bundle.accountDaily) touchedPlatforms.add(acc.platform)
      if (touchedPlatforms.size === 0 && request.platform) {
        touchedPlatforms.add(request.platform)
      }
      if (touchedPlatforms.has('xiaohongshu')) {
        this.setMeta('xhs:lastSyncedAt', timestamp)
        this.setMeta('xhs:syncSource', syncSource)
      }
      if (touchedPlatforms.has('wechat') || touchedPlatforms.has('wechat-tuwen') || touchedPlatforms.size === 0) {
        this.setMeta('lastSyncedAt', timestamp)
        this.setMeta('syncSource', syncSource)
      }
      this.db.exec('COMMIT')

      return {
        importedArticles: bundle.articles.length,
        importedComments,
        importedDaily,
        lastSyncedAt: timestamp,
      }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private mapArticleRow(
    row: ArticleRow,
    localMap: Map<string, ArticleSummary>,
    localList: readonly ArticleSummary[],
  ): AnalyticsArticleRecord {
    const local = row.article_slug ? localMap.get(row.article_slug) : undefined
    let styleId: string | null = null
    if (local) {
      try {
        const detail = this.articles.getArticle(local.slug)
        styleId = detail.platforms.wechatMeta?.styleId ?? null
      } catch {
      }
    }
    const readSources = parseJsonOrNull<ReadSourceMetric[]>(row.read_sources_json)
    const rawCapabilities = parseJsonOrNull<PlatformCapabilities>(row.capabilities_json) ?? {
      supportsImpressions: row.impressions !== null,
      supportsCoverClickRate: row.cover_click_rate !== null,
      supportsCompletionRate: row.completion_rate !== null,
      supportsAvgReadSeconds: row.avg_read_seconds !== null,
      supportsReadSources: readSources !== null && readSources.length > 0,
      supportsDeliveries: row.deliveries !== null,
      supportsFollows: true,
      supportsComments: true,
      supportsCommentWrite: false,
    }
    const capabilities: PlatformCapabilities = {
      ...rawCapabilities,
      supportsImpressions: row.impressions !== null,
      supportsCoverClickRate: row.cover_click_rate !== null,
      supportsReadSources: readSources !== null && readSources.length > 0,
    }
    return {
      id: row.id,
      platform: row.platform as PlatformId,
      externalId: row.external_id,
      title: row.title,
      url: row.url,
      publishedAt: row.published_at,
      articleSlug: row.article_slug,
      suggestedSlug: row.article_slug ? null : matchSuggestedSlug(row.title, localList),
      wordCount: local?.wordCount ?? null,
      styleId,
      reads: row.reads,
      impressions: row.impressions ?? null,
      coverClickRate: row.cover_click_rate ?? null,
      readUsers: row.read_users,
      deliveries: row.deliveries,
      completionRate: row.completion_rate,
      avgReadSeconds: row.avg_read_seconds,
      shares: row.shares,
      likes: row.likes,
      favorites: row.favorites,
      commentsCount: row.comments_count,
      netFollows: row.net_follows,
      readSources,
      capabilities,
      syncSource: row.sync_source as AnalyticsSyncSource,
      updatedAt: row.updated_at,
    }
  }

  private mapCommentRow(row: CommentRow): AnalyticsCommentRecord {
    return {
      id: row.id,
      articleId: row.article_id,
      articleTitle: row.article_title,
      platform: row.platform as PlatformId,
      externalCommentId: row.external_comment_id,
      author: row.author,
      content: row.content,
      likes: row.likes,
      elected: row.elected === 1,
      replied: row.replied === 1,
      existingReply: row.existing_reply,
      cluster: row.cluster as AnalyticsCommentCluster,
      aiDraftReply: row.ai_draft_reply,
      topicId: row.topic_id,
      createdAt: row.created_at,
    }
  }

  getDashboard(params: { platform?: AnalyticsPlatformFilter; range?: AnalyticsRange } = {}): AnalyticsDashboardSnapshot {
    const platform = params.platform ?? 'all'
    const range = params.range ?? '7d'
    const cutoff = parseDateCutoff(range, this.now())
    const localList = this.articles.listArticles()
    const localMap = new Map(localList.map((a) => [a.slug, a]))

    const clauses: string[] = []
    const args: string[] = []
    if (platform !== 'all') {
      clauses.push('platform = ?')
      args.push(platform)
    }
    if (cutoff !== null) {
      clauses.push('substr(published_at, 1, 10) >= ?')
      args.push(cutoff)
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db
      .prepare(`SELECT * FROM analytics_articles ${whereSql} ORDER BY published_at DESC`)
      .all(...args) as unknown as ArticleRow[]

    const articles = rows.map((r) => this.mapArticleRow(r, localMap, localList))

    const completionSample = articles.filter((a) => a.completionRate !== null)
    const avgCompletionRate = completionSample.length > 0
      ? Number((completionSample.reduce((sum, a) => sum + (a.completionRate ?? 0), 0) / completionSample.length).toFixed(1))
      : null

    const impressionsSample = articles.filter((a) => a.impressions !== null && a.impressions !== undefined)
    const totalImpressions = impressionsSample.length > 0
      ? impressionsSample.reduce((sum, a) => sum + (a.impressions ?? 0), 0)
      : null

    const coverClickSample = articles.filter((a) => a.coverClickRate !== null && a.coverClickRate !== undefined)
    const avgCoverClickRate = coverClickSample.length > 0
      ? Number((coverClickSample.reduce((sum, a) => sum + (a.coverClickRate ?? 0), 0) / coverClickSample.length).toFixed(1))
      : null

    const kpis = {
      totalArticles: articles.length,
      totalReads: articles.reduce((sum, a) => sum + a.reads, 0),
      totalImpressions,
      avgCoverClickRate,
      avgCompletionRate,
      totalShares: articles.reduce((sum, a) => sum + a.shares, 0),
      totalLikes: articles.reduce((sum, a) => sum + a.likes, 0),
      totalFavorites: articles.reduce((sum, a) => sum + a.favorites, 0),
      totalNetFollows: articles.reduce((sum, a) => sum + a.netFollows, 0),
      totalComments: articles.reduce((sum, a) => sum + a.commentsCount, 0),
      unlinkedArticles: articles.filter((a) => a.articleSlug === null).length,
    }

    const trendMap = new Map<string, { reads: number; shares: number; netFollows: number }>()
    const dailyClauses: string[] = []
    const dailyArgs: string[] = []
    if (platform !== 'all') {
      dailyClauses.push('a.platform = ?')
      dailyArgs.push(platform)
    }
    if (cutoff !== null) {
      dailyClauses.push('d.date >= ?')
      dailyArgs.push(cutoff)
    }
    const dailyWhere = dailyClauses.length > 0 ? `WHERE ${dailyClauses.join(' AND ')}` : ''
    const dailyRows = this.db.prepare(`
      SELECT d.date, SUM(d.reads) AS reads, SUM(d.shares) AS shares, SUM(d.net_follows) AS net_follows
      FROM analytics_daily_metrics d
      JOIN analytics_articles a ON a.id = d.article_id
      ${dailyWhere}
      GROUP BY d.date
      ORDER BY d.date ASC
    `).all(...dailyArgs) as Array<{ date: string; reads: number; shares: number; net_follows: number }>

    for (const row of dailyRows) {
      trendMap.set(row.date, {
        reads: Number(row.reads) || 0,
        shares: Number(row.shares) || 0,
        netFollows: Number(row.net_follows) || 0,
      })
    }
    if (trendMap.size === 0) {
      for (const art of articles) {
        const day = art.publishedAt.slice(0, 10)
        const cur = trendMap.get(day) ?? { reads: 0, shares: 0, netFollows: 0 }
        trendMap.set(day, {
          reads: cur.reads + art.reads,
          shares: cur.shares + art.shares,
          netFollows: cur.netFollows + art.netFollows,
        })
      }
    }
    const accClauses: string[] = []
    const accArgs: string[] = []
    if (platform !== 'all') {
      accClauses.push('platform = ?')
      accArgs.push(platform)
    }
    if (cutoff !== null) {
      accClauses.push('date >= ?')
      accArgs.push(cutoff)
    }
    const accWhere = accClauses.length > 0 ? `WHERE ${accClauses.join(' AND ')}` : ''
    const accRows = this.db.prepare(`
      SELECT date, SUM(net_follows) AS net_follows
      FROM analytics_account_daily
      ${accWhere}
      GROUP BY date
      ORDER BY date ASC
    `).all(...accArgs) as Array<{ date: string; net_follows: number }>
    for (const acc of accRows) {
      const cur = trendMap.get(acc.date)
      if (cur) {
        if (cur.netFollows === 0) cur.netFollows = Number(acc.net_follows) || 0
      } else {
        trendMap.set(acc.date, { reads: 0, shares: 0, netFollows: Number(acc.net_follows) || 0 })
      }
    }
    const trend: AnalyticsTrendPoint[] = Array.from(trendMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, vals]) => ({ date, ...vals }))

    const comments = this.listComments({ platform, cluster: 'all' })
    const clusterGroups = new Map<AnalyticsCommentCluster, AnalyticsCommentRecord[]>()
    for (const c of comments) {
      const list = clusterGroups.get(c.cluster) ?? []
      list.push(c)
      clusterGroups.set(c.cluster, list)
    }
    const clusterSummaries: AnalyticsCommentClusterSummary[] = Array.from(clusterGroups.entries())
      .filter(([cluster]) => cluster !== 'unclassified')
      .map(([cluster, list]) => {
        const sorted = [...list].sort((a, b) => b.likes - a.likes)
        const top = sorted[0]!
        return {
          cluster,
          count: list.length,
          topLikes: top.likes,
          sampleCommentId: top.id,
          sampleAuthor: top.author,
          sampleExcerpt: top.content.slice(0, 72),
        }
      })
      .sort((a, b) => b.count - a.count)

    const platformCapabilities: Record<PlatformId, PlatformCapabilities | null> = {
      wechat: articles.find((a) => a.platform === 'wechat')?.capabilities ?? null,
      xiaohongshu: articles.find((a) => a.platform === 'xiaohongshu')?.capabilities ?? null,
      'wechat-tuwen': articles.find((a) => a.platform === 'wechat-tuwen')?.capabilities ?? null,
    }

    const wxLastSyncedAt = this.getMeta('lastSyncedAt')
    const wxSyncSource = this.getMeta('syncSource')
    const xhsLastSyncedAt = this.getMeta('xhs:lastSyncedAt')
    const xhsSyncSource = this.getMeta('xhs:syncSource')

    let platformLastSyncedAt = wxLastSyncedAt
    let platformSyncSource = wxSyncSource
    if (platform === 'xiaohongshu') {
      platformLastSyncedAt = xhsLastSyncedAt
      platformSyncSource = xhsSyncSource
    } else if (platform === 'all') {
      if (xhsLastSyncedAt && (!wxLastSyncedAt || xhsLastSyncedAt.localeCompare(wxLastSyncedAt) > 0)) {
        platformLastSyncedAt = xhsLastSyncedAt
        platformSyncSource = xhsSyncSource
      }
    }

    return {
      platform,
      range,
      lastSyncedAt: platformLastSyncedAt,
      syncSource: platformSyncSource as AnalyticsSyncSource | null,
      platformCapabilities,
      kpis,
      trend,
      articles,
      clusterSummaries,
    }
  }

  getArticleDetail(id: string): AnalyticsArticleDetailResponse {
    const row = this.db.prepare('SELECT * FROM analytics_articles WHERE id = ?').get(id) as ArticleRow | undefined
    if (!row) {
      throw new MediaStationError(404, 'ANALYTICS_ARTICLE_NOT_FOUND', `Analytics article "${id}" not found`)
    }
    const localList = this.articles.listArticles()
    const localMap = new Map(localList.map((a) => [a.slug, a]))
    const article = this.mapArticleRow(row, localMap, localList)
    const dailyRows = this.db
      .prepare('SELECT date, article_id, reads, read_users, shares, net_follows FROM analytics_daily_metrics WHERE article_id = ? ORDER BY date ASC')
      .all(id) as Array<{ date: string; article_id: string; reads: number; read_users: number | null; shares: number; net_follows: number }>
    const daily: AnalyticsDailyMetric[] = dailyRows.map((d) => ({
      date: d.date,
      articleId: d.article_id,
      reads: d.reads,
      readUsers: d.read_users,
      shares: d.shares,
      netFollows: d.net_follows,
    }))
    const comments = this.listComments({ articleId: id })
    return { article, daily, comments }
  }

  listComments(params: {
    articleId?: string
    platform?: AnalyticsPlatformFilter
    cluster?: AnalyticsCommentFilter
    query?: string
  } = {}): AnalyticsCommentRecord[] {
    const clauses: string[] = []
    const args: string[] = []
    if (params.articleId) {
      clauses.push('c.article_id = ?')
      args.push(params.articleId)
    }
    if (params.platform && params.platform !== 'all') {
      clauses.push('c.platform = ?')
      args.push(params.platform)
    }
    if (params.cluster && params.cluster !== 'all') {
      clauses.push('c.cluster = ?')
      args.push(params.cluster)
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db.prepare(`
      SELECT c.*, COALESCE(a.title, '') AS article_title
      FROM analytics_comments c
      LEFT JOIN analytics_articles a ON a.id = c.article_id
      ${whereSql}
      ORDER BY c.likes DESC, c.created_at DESC
    `).all(...args) as unknown as CommentRow[]

    const query = params.query?.trim().toLowerCase() ?? ''
    return rows
      .map((r) => this.mapCommentRow(r))
      .filter((c) => {
        if (query === '') return true
        return [c.author, c.content, c.articleTitle].some((f) => f.toLowerCase().includes(query))
      })
  }

  bindDraft(articleId: string, slug: string): AnalyticsBindDraftResponse {
    const row = this.db.prepare('SELECT * FROM analytics_articles WHERE id = ?').get(articleId) as ArticleRow | undefined
    if (!row) {
      throw new MediaStationError(404, 'ANALYTICS_ARTICLE_NOT_FOUND', `Analytics article "${articleId}" not found`)
    }
    const publishedDate = row.published_at.slice(0, 10)
    this.articles.linkPublishedMetadata(slug, {
      url: row.url || undefined,
      published: /^\d{4}-\d{2}-\d{2}$/.test(publishedDate) ? publishedDate : undefined,
      platform: row.platform as PlatformId,
    })
    this.db
      .prepare('UPDATE analytics_articles SET article_slug = ?, updated_at = ? WHERE id = ?')
      .run(slug, this.now().toISOString(), articleId)
    const detail = this.getArticleDetail(articleId)
    return { article: detail.article, draftSlug: slug }
  }

  saveCommentDraftReply(commentId: string, draftReply: string): AnalyticsCommentRecord {
    const existing = this.db.prepare('SELECT id FROM analytics_comments WHERE id = ?').get(commentId) as { id: string } | undefined
    if (!existing) {
      throw new MediaStationError(404, 'ANALYTICS_COMMENT_NOT_FOUND', `Comment "${commentId}" not found`)
    }
    this.db.prepare('UPDATE analytics_comments SET ai_draft_reply = ? WHERE id = ?').run(draftReply.trim(), commentId)
    const updated = this.db.prepare(`
      SELECT c.*, COALESCE(a.title, '') AS article_title
      FROM analytics_comments c
      LEFT JOIN analytics_articles a ON a.id = c.article_id
      WHERE c.id = ?
    `).get(commentId) as unknown as CommentRow
    return this.mapCommentRow(updated)
  }

  promoteCommentToTopic(
    commentId: string,
    overrides?: { title?: string; angle?: string; audience?: string },
  ): AnalyticsPromoteCommentResponse {
    const row = this.db.prepare(`
      SELECT c.*, COALESCE(a.title, '') AS article_title
      FROM analytics_comments c
      LEFT JOIN analytics_articles a ON a.id = c.article_id
      WHERE c.id = ?
    `).get(commentId) as unknown as CommentRow | undefined
    if (!row) {
      throw new MediaStationError(404, 'ANALYTICS_COMMENT_NOT_FOUND', `Comment "${commentId}" not found`)
    }
    if (row.topic_id) {
      try {
        const existingTopic = this.topics.getTopic(row.topic_id)
        return {
          comment: this.mapCommentRow(row),
          topicId: existingTopic.id,
          topicTitle: existingTopic.title,
        }
      } catch {
      }
    }
    const artRow = this.db.prepare('SELECT article_slug, url FROM analytics_articles WHERE id = ?').get(row.article_id) as
      | { article_slug: string | null; url: string }
      | undefined

    const title = overrides?.title?.trim()
      || row.content.replace(/\s+/g, ' ').slice(0, 40)
    const fallbackSource = row.platform === 'xiaohongshu' ? '小红书读者评论' : '公众号读者留言'
    const source = artRow?.article_slug || artRow?.url || row.article_title || fallbackSource
    const topic = this.topics.createTopic({
      title,
      status: 'candidate',
      source,
      angle: overrides?.angle?.trim() || `回应读者（${row.author}）提问与反馈`,
      audience: overrides?.audience?.trim() || '',
      tags: ['读者留言', row.platform],
      body: [
        `## 来源留言`,
        `- 文章：${row.article_title || source}`,
        `- 读者：${row.author}（${row.created_at}，赞 ${row.likes}）`,
        '',
        `> ${row.content}`,
      ].join('\n'),
    })

    this.db.prepare('UPDATE analytics_comments SET topic_id = ? WHERE id = ?').run(topic.id, commentId)
    const updatedRow = this.db.prepare(`
      SELECT c.*, COALESCE(a.title, '') AS article_title
      FROM analytics_comments c
      LEFT JOIN analytics_articles a ON a.id = c.article_id
      WHERE c.id = ?
    `).get(commentId) as unknown as CommentRow

    return {
      comment: this.mapCommentRow(updatedRow),
      topicId: topic.id,
      topicTitle: topic.title,
    }
  }

  saveReviewMarkdown(options: { title: string; content: string; filename?: string }): AnalyticsReviewInfo {
    const reviewsDir = resolve(join(this.getVaultDir(), '30_Outputs', 'reviews'))
    mkdirSync(reviewsDir, { recursive: true })
    const datePrefix = this.now().toISOString().slice(0, 10)
    const baseName = options.filename?.trim() || `${datePrefix}-${options.title}`
    const filename = assertSafeReviewFilename(baseName)
    const targetPath = resolve(join(reviewsDir, filename))
    if (targetPath !== reviewsDir && !targetPath.startsWith(`${reviewsDir}${sep}`)) {
      throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Review path escapes 30_Outputs/reviews')
    }
    const normalized = options.content.trimStart().startsWith('---')
      ? options.content
      : [
          '---',
          `title: ${JSON.stringify(options.title.trim())}`,
          `date: ${datePrefix}`,
          'type: review',
          '---',
          '',
          options.content.trim(),
          '',
        ].join('\n')
    writeFileSync(targetPath, normalized, 'utf8')
    const st = statSync(targetPath)
    const { body } = extractFrontmatter(normalized)
    return {
      filename,
      relativePath: `30_Outputs/reviews/${filename}`,
      title: options.title.trim(),
      updatedAt: st.mtime.toISOString(),
      excerpt: body.replace(/\s+/g, ' ').trim().slice(0, 140),
    }
  }

  listReviews(): AnalyticsReviewInfo[] {
    const reviewsDir = resolve(join(this.getVaultDir(), '30_Outputs', 'reviews'))
    if (!existsSync(reviewsDir)) return []
    const files = readdirSync(reviewsDir).filter((f) => f.endsWith('.md'))
    const items: AnalyticsReviewInfo[] = []
    for (const filename of files) {
      try {
        const full = join(reviewsDir, filename)
        const st = statSync(full)
        if (!st.isFile()) continue
        const raw = readFileSync(full, 'utf8')
        const { frontmatter, body } = extractFrontmatter(raw)
        const title = typeof frontmatter.title === 'string' && frontmatter.title.trim() !== ''
          ? frontmatter.title.trim()
          : filename.replace(/\.md$/i, '')
        items.push({
          filename,
          relativePath: `30_Outputs/reviews/${filename}`,
          title,
          updatedAt: st.mtime.toISOString(),
          excerpt: body.replace(/\s+/g, ' ').trim().slice(0, 140),
        })
      } catch {
      }
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }
}
