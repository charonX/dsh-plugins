import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseAnalyticsImport } from '../src/host/analyticsImporters.js'
import { AnalyticsStore } from '../src/host/analyticsStore.js'
import { ArticleStore } from '../src/host/articles.js'
import { createRequestHandler } from '../src/host/http.js'
import { ImageGenService } from '../src/host/images.js'
import { SessionBindingStore } from '../src/host/sessionBinding.js'
import { SettingsStore } from '../src/host/settings.js'
import { DbsSkillLoader } from '../src/host/skills.js'
import { TopicStore } from '../src/host/topics.js'
import { runSequentialAutoSyncTicks } from '../src/host/egoBrowserSync.js'
import { WechatSyncService } from '../src/host/wechatMpSync.js'
import {
  buildXiaohongshuSyncScript,
  parseXiaohongshuSyncOutput,
  XiaohongshuSyncService,
} from '../src/host/xiaohongshuSync.js'
import { StyleStore } from '../src/styles/styleStore.js'
import type { AnalyticsDashboardSnapshot, AnalyticsSyncRunResponse, AnalyticsSyncStateView } from '../src/shared/api.js'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

function setupFixture(nowDate: Date = new Date('2026-12-26T09:00:00+08:00')) {
  const rootDir = mkdtempSync(join(tmpdir(), 'media-station-xhssync-'))
  const draftsDir = join(rootDir, '30_Outputs', 'drafts')
  const topicsDir = join(rootDir, '30_Outputs', 'topics')
  const skillsDir = join(rootDir, 'skills')
  mkdirSync(draftsDir, { recursive: true })
  mkdirSync(topicsDir, { recursive: true })
  mkdirSync(skillsDir, { recursive: true })

  const settings = new SettingsStore(join(rootDir, 'settings.json'), {
    vaultDir: rootDir,
    draftsDir,
    dbsSkillsDir: skillsDir,
    extraAssetDirs: [],
  })
  const prefix = '/dsh-media-station'
  const articles = new ArticleStore({
    getDraftsDir: () => settings.getRaw().draftsDir,
    getExtraAssetDirs: () => settings.getRaw().extraAssetDirs,
    routePrefix: prefix,
  })
  const topics = new TopicStore({ getTopicsDir: () => topicsDir })
  const analytics = new AnalyticsStore({
    dbPath: join(rootDir, 'analytics.db'),
    articles,
    topics,
    getVaultDir: () => rootDir,
    now: () => nowDate,
  })
  cleanups.push(() => {
    analytics.close()
    rmSync(rootDir, { recursive: true, force: true })
  })

  return { rootDir, settings, articles, topics, analytics, prefix, skillsDir }
}

function wrapXhsResult(payload: unknown): string {
  return `===XHS_SYNC_RESULT===\n${JSON.stringify(payload)}\n===END_XHS_SYNC_RESULT===\n`
}

describe('xiaohongshu creator ego-browser sync (AC-1 ~ AC-4)', () => {
  it('AC-1: builds CDP hook script without raw galaxy fetch and parses sync result output', () => {
    const plan = {
      cutoffDate: '2026-11-26',
      forceFull: false,
      articles: {
        old_note_1: {
          reads: 120,
          commentsCount: 2,
          commentId: null,
          lastCommentCursor: null,
          frozen: true,
        },
      },
    }
    const script = buildXiaohongshuSyncScript(plan)
    expect(script).toContain('Page.addScriptToEvaluateOnNewDocument')
    expect(script).toContain('creator.xiaohongshu.com/statistics/data-analysis')
    expect(script).toContain('creator.xiaohongshu.com/statistics/account')
    expect(script).toContain('creator.xiaohongshu.com/statistics/note-detail?noteId=')
    expect(script).toContain('XHS_LIST_HTTP_ERROR')
    expect(script).toContain('XHS_LIST_PARSE_ERROR')
    expect(script).toContain('item.coverClickRate == null')
    expect(script).toContain('item.view_time_avg == null')
    expect(script).not.toContain('fetch("/api/galaxy/')
    expect(script).not.toContain("fetch('/api/galaxy/")

    const parsed = parseXiaohongshuSyncOutput(wrapXhsResult({
      status: 'OK',
      skippedFrozen: 1,
      notes: [
        {
          id: 'note_1',
          title: '试过让 AI 写文章，总感觉差点意思',
          postTime: 1797843474000,
          impCount: 1758,
          readCount: 256,
          coverClickRate: 0.146,
          likeCount: 12,
          favCount: 24,
          commentCount: 6,
          shareCount: 3,
          increaseFansCount: 2,
          viewTimeAvg: 29.1,
          sources: [
            { title: '首页推荐', viewCount: 218, percentage: 85.8 },
            { title: '搜索', viewCount: 11, percentage: 4.3 },
          ],
          daily: [
            { dateMs: 1797782400000, count: 127 },
          ],
        },
      ],
      accountDaily: [
        { date: '2026-12-25', newFollows: 3, unfollows: 1, netFollows: 2, cumulateFollows: null },
      ],
    }))
    expect(parsed.status).toBe('OK')
    expect(parsed.notes).toHaveLength(1)
    expect(parsed.skippedFrozen).toBe(1)
  })

  it('AC-2: migrates legacy db columns, persists XHS metrics/sources/daily/accountDaily, and isolates platforms', () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'media-station-xhs-mig-'))
    const dbPath = join(rootDir, 'analytics.db')
    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE analytics_articles (
        id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        external_id TEXT NOT NULL,
        title TEXT NOT NULL,
        url TEXT NOT NULL DEFAULT '',
        published_at TEXT NOT NULL,
        article_slug TEXT,
        reads INTEGER NOT NULL DEFAULT 0,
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
    `)
    legacy.close()

    const draftsDir = join(rootDir, '30_Outputs', 'drafts')
    const topicsDir = join(rootDir, '30_Outputs', 'topics')
    mkdirSync(draftsDir, { recursive: true })
    mkdirSync(topicsDir, { recursive: true })
    const articles = new ArticleStore({ getDraftsDir: () => draftsDir, getExtraAssetDirs: () => [], routePrefix: '/dsh-media-station' })
    const topics = new TopicStore({ getTopicsDir: () => topicsDir })
    const store = new AnalyticsStore({
      dbPath,
      articles,
      topics,
      getVaultDir: () => rootDir,
      now: () => new Date('2026-12-26T09:00:00+08:00'),
    })
    cleanups.push(() => {
      store.close()
      rmSync(rootDir, { recursive: true, force: true })
    })

    store.importData({
      format: 'json',
      platform: 'wechat',
      syncSource: 'ego-browser',
      articles: [{
        externalId: 'wx_1',
        title: '公众号文章',
        publishedAt: '2026-12-20 08:30',
        reads: 500,
        completionRate: 70.5,
      }],
    })
    store.importData({
      format: 'json',
      platform: 'xiaohongshu',
      syncSource: 'ego-browser',
      articles: [{
        externalId: 'xhs_1',
        title: '小红书笔记',
        publishedAt: '2026-12-21 16:57',
        impressions: 1758,
        reads: 256,
        coverClickRate: 14.6,
        avgReadSeconds: 29,
        likes: 12,
        favorites: 24,
        commentsCount: 6,
        shares: 3,
        netFollows: 2,
        readSources: [{ label: '首页推荐', reads: 218, percentage: 85.8 }],
        daily: [{ date: '2026-12-21', reads: 127 }],
      }],
      accountDaily: [{ date: '2026-12-21', newFollows: 3, unfollows: 1, netFollows: 2 }],
    })

    const xhsDash = store.getDashboard({ platform: 'xiaohongshu', range: '30d' })
    expect(xhsDash.kpis.totalArticles).toBe(1)
    expect(xhsDash.kpis.totalReads).toBe(256)
    expect(xhsDash.kpis.totalImpressions).toBe(1758)
    expect(xhsDash.kpis.avgCoverClickRate).toBe(14.6)
    expect(xhsDash.articles[0]?.impressions).toBe(1758)
    expect(xhsDash.articles[0]?.coverClickRate).toBe(14.6)
    expect(xhsDash.articles[0]?.avgReadSeconds).toBe(29)
    expect(xhsDash.articles[0]?.capabilities.supportsImpressions).toBe(true)
    expect(xhsDash.articles[0]?.capabilities.supportsCoverClickRate).toBe(true)
    expect(xhsDash.articles[0]?.readSources).toEqual([{ label: '首页推荐', reads: 218, percentage: 85.8 }])

    const wxDash = store.getDashboard({ platform: 'wechat', range: '30d' })
    expect(wxDash.kpis.totalArticles).toBe(1)
    expect(wxDash.kpis.totalImpressions).toBeNull()
    expect(wxDash.kpis.avgCoverClickRate).toBeNull()

    const xhsPlan = store.getSyncPlan({ platform: 'xiaohongshu' })
    expect(xhsPlan.articles['xhs_1']).toBeDefined()
    expect(xhsPlan.articles['wx_1']).toBeUndefined()
  })

  it('AC-3: syncs via HTTP routes, isolates auth_expired state per platform, and sequences auto-sync', async () => {
    const fx = setupFixture(new Date('2026-12-26T09:00:00+08:00'))
    let xhsMode: 'ok' | 'auth_expired' = 'ok'

    const wechatSync = new WechatSyncService({
      analytics: fx.analytics,
      runner: vi.fn(async () => `===WECHAT_MP_SYNC_RESULT===\n${JSON.stringify({
        status: 'AUTH_REQUIRED',
        errorCode: 'SYNC_AUTH_EXPIRED',
        message: 'wechat expired',
      })}\n===END_WECHAT_MP_SYNC_RESULT===\n`),
    })
    const xiaohongshuSync = new XiaohongshuSyncService({
      analytics: fx.analytics,
      runner: vi.fn(async () => {
        if (xhsMode === 'auth_expired') {
          return wrapXhsResult({
            status: 'AUTH_REQUIRED',
            errorCode: 'XHS_AUTH_EXPIRED',
            message: 'creator.xiaohongshu.com 登录态已过期',
          })
        }
        return wrapXhsResult({
          status: 'OK',
          skippedFrozen: 1,
          notes: [
            {
              id: '6b28ea120000000029012b4e',
              title: '试过让 AI 写文章，总感觉差点意思',
              postTime: 1797843474000,
              impCount: 1758,
              readCount: 256,
              coverClickRate: 0.146,
              likeCount: 12,
              favCount: 24,
              commentCount: 6,
              shareCount: 3,
              increaseFansCount: 1,
              viewTimeAvg: 29.4,
              sources: [
                { title: '首页推荐', viewCount: 218, percentage: 85.8 },
                { title: '其他来源', viewCount: 0, percentage: 14.2 },
              ],
              daily: [{ date: '2026-12-21', count: 127 }],
            },
          ],
          accountDaily: [{ date: '2026-12-25', newFollows: 1, unfollows: 0, netFollows: 1 }],
        })
      }),
    })

    const handler = createRequestHandler({
      prefix: fx.prefix,
      articles: fx.articles,
      topics: fx.topics,
      analytics: fx.analytics,
      wechatSync,
      xiaohongshuSync,
      styles: new StyleStore(() => fx.settings.getRaw().vaultDir, fx.prefix),
      settings: fx.settings,
      skills: new DbsSkillLoader(() => fx.skillsDir),
      imageGen: new ImageGenService(fx.settings),
      bindings: new SessionBindingStore(join(fx.rootDir, 'ai-sessions.json')),
      getHomeRoot: () => fx.rootDir,
      resolveSessionCwd: () => fx.rootDir,
      trustedHosts: () => undefined,
      logger: { warn: () => {}, info: () => {} },
    })

    const server = createServer((req, res) => { void handler(req, res) })
    await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Bind failed')
    const baseUrl = `http://127.0.0.1:${addr.port}${fx.prefix}`
    cleanups.push(async () => {
      wechatSync.dispose()
      xiaohongshuSync.dispose()
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))
    })

    wechatSync.updateConfig({ autoSyncEnabled: true, autoSyncHour: 8, autoSyncMinute: 30 })
    const wxRes = await wechatSync.syncNow({ forceFull: false })
    expect(wxRes.syncState.status).toBe('auth_expired')

    const tickResults = await runSequentialAutoSyncTicks(
      [
        { name: 'wechat', runAutoSyncTickIfDue: (today) => wechatSync.runAutoSyncTickIfDue(today) },
        { name: 'xiaohongshu', runAutoSyncTickIfDue: (today) => xiaohongshuSync.runAutoSyncTickIfDue(today) },
      ],
      { today: '2026-12-26' },
    )
    expect(tickResults.wechat).toBe(false)
    expect(tickResults.xiaohongshu).toBe(true)

    const xhsPost = await fetch(`${baseUrl}/api/analytics/sync/xiaohongshu`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceFull: false }),
    })
    expect(xhsPost.status).toBe(200)
    const xhsBody = await xhsPost.json() as AnalyticsSyncRunResponse
    expect(xhsBody.syncState.status).toBe('idle')
    expect(xhsBody.summary?.importedArticles).toBe(1)
    expect(xhsBody.summary?.skippedFrozen).toBe(1)

    const statusRes = await fetch(`${baseUrl}/api/analytics/sync/status`)
    expect(statusRes.status).toBe(200)
    const statusBody = await statusRes.json() as AnalyticsSyncStateView
    expect(statusBody.status).toBe('auth_expired')
    expect(statusBody.platforms?.wechat.status).toBe('auth_expired')
    expect(statusBody.platforms?.xiaohongshu.status).toBe('idle')
    expect(statusBody.platforms?.xiaohongshu.lastSummary?.importedArticles).toBe(1)

    const dashRes = await fetch(`${baseUrl}/api/analytics/dashboard?platform=xiaohongshu&range=30d`)
    const dash = await dashRes.json() as AnalyticsDashboardSnapshot
    expect(dash.articles[0]?.coverClickRate).toBe(14.6)
    expect(dash.articles[0]?.impressions).toBe(1758)
    expect(dash.articles[0]?.avgReadSeconds).toBe(29)
    expect(dash.articles[0]?.url).toContain('6b28ea120000000029012b4e')

    const allDashRes = await fetch(`${baseUrl}/api/analytics/dashboard?platform=all&range=30d`)
    const allDash = await allDashRes.json() as AnalyticsDashboardSnapshot
    expect(allDash.lastSyncedAt).toBeTruthy()
    expect(allDash.syncSource).toBe('ego-browser')

    xhsMode = 'auth_expired'
    const xhsExpired = await xiaohongshuSync.syncNow({ forceFull: false })
    expect(xhsExpired.syncState.status).toBe('auth_expired')
    expect(xhsExpired.syncState.lastErrorCode).toBe('XHS_AUTH_EXPIRED')
    expect(wechatSync.getStatus().status).toBe('auth_expired')
  })

  it('F-04 & F-05 & F-06: preserves null metrics, isolates sync meta on comments/mixed imports, and avoids capability drift', async () => {
    const fx = setupFixture(new Date('2026-12-26T09:00:00+08:00'))

    fx.analytics.importData({
      format: 'json',
      platform: 'xiaohongshu',
      syncSource: 'import',
      comments: [{
        externalCommentId: 'xhs-c1',
        externalArticleId: 'xhs-orphan',
        articleTitle: '仅评论笔记',
        author: '读者A',
        content: '怎么搭建？',
        createdAt: '2026-12-26 08:00',
      }],
    })
    expect(fx.analytics.getSyncMeta('lastSyncedAt')).toBeNull()
    expect(fx.analytics.getSyncMeta('xhs:lastSyncedAt')).toBeTruthy()
    expect(fx.analytics.getSyncMeta('xhs:syncSource')).toBe('import')

    const xhsSync = new XiaohongshuSyncService({
      analytics: fx.analytics,
      runner: vi.fn(async () => wrapXhsResult({
        status: 'OK',
        notes: [
          {
            id: 'note_null_metrics',
            title: '空指标笔记',
            postTime: 1798097420000,
            impCount: 100,
            readCount: 10,
            coverClickRate: null,
            viewTimeAvg: null,
            sources: [{ title: '首页推荐', viewCount: 8, percentage: 80 }],
          },
        ],
      })),
    })
    await xhsSync.syncNow({ forceFull: false })
    let dash = fx.analytics.getDashboard({ platform: 'xiaohongshu', range: '30d' })
    const note = dash.articles.find((a) => a.externalId === 'note_null_metrics')!
    expect(note.coverClickRate).toBeNull()
    expect(note.avgReadSeconds).toBeNull()
    expect(note.capabilities.supportsReadSources).toBe(true)

    fx.analytics.importData({
      format: 'json',
      platform: 'xiaohongshu',
      syncSource: 'ego-browser',
      articles: [{
        externalId: 'note_null_metrics',
        title: '空指标笔记',
        publishedAt: '2026-12-24 15:30',
        reads: 15,
        readSources: null,
      }],
    })
    dash = fx.analytics.getDashboard({ platform: 'xiaohongshu', range: '30d' })
    const updated = dash.articles.find((a) => a.externalId === 'note_null_metrics')!
    expect(updated.readSources).toEqual([{ label: '首页推荐', reads: 8, percentage: 80 }])
    expect(updated.capabilities.supportsReadSources).toBe(true)

    const allDash = fx.analytics.getDashboard({ platform: 'all', range: '30d' })
    expect(allDash.syncSource).toBe('ego-browser')
    xhsSync.dispose()
  })

  it('AC-4: parses Xiaohongshu CSV export header aliases including thousands separators and min/sec durations', () => {
    const csv = [
      '笔记标题,笔记首发时间,曝光,观看,封面点击率,点赞,评论,收藏,涨粉,分享,人均观看时长',
      '"总在折腾AI工具，其实是在逃避开始写","2026-12-24 15:01","1,758",25,8.80%,1,1,0,0,0,"1分20秒"',
    ].join('\n')
    const bundle = parseAnalyticsImport({
      format: 'csv-articles',
      platform: 'xiaohongshu',
      syncSource: 'import',
      rawText: csv,
    })
    expect(bundle.articles).toHaveLength(1)
    const note = bundle.articles[0]!
    expect(note.platform).toBe('xiaohongshu')
    expect(note.title).toBe('总在折腾AI工具，其实是在逃避开始写')
    expect(note.impressions).toBe(1758)
    expect(note.reads).toBe(25)
    expect(note.coverClickRate).toBe(8.8)
    expect(note.avgReadSeconds).toBe(80)
    expect(note.likes).toBe(1)
    expect(note.commentsCount).toBe(1)
    expect(note.favorites).toBe(0)
    expect(note.capabilities.supportsImpressions).toBe(true)
    expect(note.capabilities.supportsCoverClickRate).toBe(true)
  })
})
