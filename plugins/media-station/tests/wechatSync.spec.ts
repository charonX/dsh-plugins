import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AnalyticsStore } from '../src/host/analyticsStore.js'
import { ArticleStore } from '../src/host/articles.js'
import { createRequestHandler } from '../src/host/http.js'
import { ImageGenService } from '../src/host/images.js'
import { SessionBindingStore } from '../src/host/sessionBinding.js'
import { SettingsStore } from '../src/host/settings.js'
import { DbsSkillLoader } from '../src/host/skills.js'
import { TopicStore } from '../src/host/topics.js'
import {
  buildWechatSyncScript,
  parseTendencySeries,
  parseWechatSyncOutput,
  WechatSyncService,
} from '../src/host/wechatMpSync.js'
import { StyleStore } from '../src/styles/styleStore.js'
import type { AnalyticsSyncRunResponse, AnalyticsSyncStateView } from '../src/shared/api.js'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

function setupSyncFixture(nowDate: Date = new Date('2026-12-21T09:00:00+08:00')) {
  const rootDir = mkdtempSync(join(tmpdir(), 'media-station-wxsync-'))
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

function wrapSyncResult(payload: unknown): string {
  return `===WECHAT_MP_SYNC_RESULT===\n${JSON.stringify(payload)}\n===END_WECHAT_MP_SYNC_RESULT===\n`
}

describe('wechat incremental ego-browser sync (AC-1 ~ AC-4)', () => {
  it('AC-1: parses tendency_list, tracks frozen >30d articles and comment cursors in sync plan', async () => {
    const fx = setupSyncFixture(new Date('2026-12-21T09:00:00.000Z'))

    expect(parseTendencySeries('20261220_0,0,12,15,2', '2026-12-18')).toEqual([
      { date: '2026-12-18', reads: 12, readUsers: 12, shares: 0, netFollows: 0 },
      { date: '2026-12-19', reads: 15, readUsers: 15, shares: 0, netFollows: 0 },
      { date: '2026-12-20', reads: 2, readUsers: 2, shares: 0, netFollows: 0 },
    ])

    fx.analytics.importData({
      format: 'json',
      platform: 'wechat',
      syncSource: 'ego-browser',
      articles: [
        {
          externalId: '2455840001_1',
          title: '超过30天老文章',
          publishedAt: '2026-11-01 20:00',
          reads: 300,
          commentsCount: 2,
        },
        {
          externalId: '2455846319_1',
          title: '近期文章',
          publishedAt: '2026-12-18 11:16',
          reads: 27,
          commentsCount: 3,
        },
      ],
    })
    fx.analytics.updateArticleCursors([
      {
        externalId: '2455846319_1',
        platform: 'wechat',
        commentId: '4831360465517821971',
        lastCommentCursor: '900123',
        frozen: false,
      },
    ])

    const plan = fx.analytics.getSyncPlan()
    expect(plan.cutoffDate).toBe('2026-11-21')
    expect(plan.articles['2455840001_1']?.frozen).toBe(true)
    expect(plan.articles['2455846319_1']?.frozen).toBe(false)
    expect(plan.articles['2455846319_1']?.lastCommentCursor).toBe('900123')
    expect(plan.articles['2455846319_1']?.commentsCount).toBe(3)

    const script = buildWechatSyncScript(plan)
    expect(script).toContain('900123')
    expect(script).toContain('2026-11-21')

    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
      ...args: string[]
    ) => (...vals: unknown[]) => Promise<void>

    const runGeneratedScript = async (
      targetScript: string,
      mockResponses: (url: string) => unknown,
      currentUrl = 'https://mp.weixin.qq.com/cgi-bin/home?t=home/index&token=987654321',
    ) => {
      let captured = ''
      const logs: string[] = []
      const fakePage = {
        goto: vi.fn(async () => {}),
        waitForLoadState: vi.fn(async () => {}),
        url: vi.fn(async () => currentUrl),
        evaluate: vi.fn(async (fn: (arg: unknown) => Promise<unknown>, arg: unknown) => {
          const prevFetch = globalThis.fetch
          globalThis.fetch = (async (input: string | URL) => ({
            text: async () => {
              const out = mockResponses(String(input))
              return typeof out === 'string' ? out : JSON.stringify(out)
            },
          })) as typeof fetch
          try {
            return await fn(arg)
          } finally {
            globalThis.fetch = prevFetch
          }
        }),
      }
      const fakeTask = {
        page: () => fakePage,
        finish: vi.fn(async () => {}),
      }
      const fn = new AsyncFunction('createTaskSpace', 'console', targetScript)
      await fn(async () => fakeTask, {
        log: (msg: string) => {
          logs.push(msg)
          captured += `${msg}\n`
        },
      })
      return parseWechatSyncOutput(captured)
    }

    // Add a second article whose commentsCount changed so list_comment triggers & hits cursor
    fx.analytics.importData({
      format: 'json',
      platform: 'wechat',
      articles: [
        { externalId: '2455846399_1', title: '新留言文章', publishedAt: '2026-12-20 12:00', reads: 100, commentsCount: 2 },
      ],
    })
    fx.analytics.updateArticleCursors([
      { externalId: '2455846399_1', platform: 'wechat', commentId: 'cid-99', lastCommentCursor: 'c-old', frozen: false },
    ])
    const planWithCursor = fx.analytics.getSyncPlan()
    const scriptWithCursor = buildWechatSyncScript(planWithCursor)
    const fetchedUrls: string[] = []
    const resOk = await runGeneratedScript(scriptWithCursor, (url) => {
      fetchedUrls.push(url)
      if (url.includes('/misc/appmsganalysis')) {
        return { base_resp: { ret: 0 }, article_list: [] }
      }
      if (url.includes('/misc/useranalysis')) {
        return { base_resp: { ret: 0 }, category_list: [] }
      }
      if (url.includes('/cgi-bin/appmsgpublish')) {
        return {
          base_resp: { ret: 0 },
          publish_page: {
            publish_list: [
              {
                publish_info: {
                  sent_info: { time: Math.floor(new Date('2026-11-01T12:00:00Z').getTime() / 1000) },
                  appmsg_info: [
                    { appmsgid: '2455840001', itemidx: 1, title: '超过30天老文章', comment_num: 2, comment_id: 'cid-old' },
                  ],
                },
              },
              {
                publish_info: {
                  sent_info: { time: Math.floor(new Date('2026-12-18T11:16:00Z').getTime() / 1000) },
                  appmsg_info: [
                    {
                      appmsgid: '2455846319',
                      itemidx: 1,
                      title: '近期文章',
                      comment_num: 3,
                      comment_id: '4831360465517821971',
                      read_num: 27,
                    },
                    {
                      appmsgid: '2455846399',
                      itemidx: 1,
                      title: '新留言文章',
                      comment_num: 5,
                      comment_id: 'cid-99',
                      read_num: 120,
                    },
                  ],
                },
              },
            ],
          },
        }
      }
      if (url.includes('/misc/appmsgcomment')) {
        return {
          base_resp: { ret: 0 },
          comment_list: {
            comment: [
              { user_comment_id: 'c-new', nick_name: '读者A', content: '新增留言', like_num: 1 },
              { user_comment_id: 'c-blank', nick_name: '匿名', content: '   ', like_num: 0 },
              { user_comment_id: 'c-old', nick_name: '读者B', content: '旧游标留言', like_num: 2 },
            ],
          },
        }
      }
      return {}
    })

    expect(resOk.status).toBe('OK')
    expect(resOk.skippedFrozen).toBe(1)
    expect(resOk.skippedUnchangedComments).toBe(1)
    expect(resOk.skippedCursorStop).toBe(true)
    expect(resOk.comments).toHaveLength(1)
    expect(resOk.comments?.[0]?.externalCommentId).toBe('c-new')
    expect(fetchedUrls.some((u) => u.includes('4831360465517821971'))).toBe(false)

    const resStaleToken = await runGeneratedScript(scriptWithCursor, (url) => {
      if (url.includes('/misc/appmsganalysis')) {
        return { base_resp: { ret: 200003, err_msg: 'invalid session' } }
      }
      return '<html>login</html>'
    })
    expect(resStaleToken.status).toBe('AUTH_REQUIRED')
    expect(resStaleToken.errorCode).toBe('SYNC_AUTH_EXPIRED')
  })

  it('AC-2: exposes SYNC_AUTH_EXPIRED without erasing existing analytics.db data', async () => {
    const fx = setupSyncFixture()
    fx.analytics.importData({
      format: 'json',
      platform: 'wechat',
      articles: [{ externalId: 'keep-1', title: '已有缓存文章', publishedAt: '2026-12-18', reads: 88 }],
    })

    const runner = vi.fn(async () =>
      wrapSyncResult({
        status: 'AUTH_REQUIRED',
        errorCode: 'SYNC_AUTH_EXPIRED',
        message: 'mp.weixin.qq.com 登录态已过期，请在 ego-browser 中扫码登录',
      }),
    )
    const svc = new WechatSyncService({ analytics: fx.analytics, runner, autoStartTimer: false })
    cleanups.push(() => svc.dispose())
    expect(svc.getStatus().autoSyncHour).toBe(8)
    expect(svc.getStatus().autoSyncMinute).toBe(30)

    const res = await svc.syncNow()
    expect(res.syncState.status).toBe('auth_expired')
    expect(res.syncState.lastErrorCode).toBe('SYNC_AUTH_EXPIRED')
    expect(fx.analytics.getDashboard({ range: 'all' }).articles).toHaveLength(1)
  })

  it('AC-3: enforces single-flight concurrency and persists incremental articles, comments, and cursors over HTTP', async () => {
    const fx = setupSyncFixture()
    let releaseRunner!: () => void
    const gate = new Promise<void>((resolve) => { releaseRunner = resolve })

    const runner = vi.fn(async () => {
      await gate
      return wrapSyncResult({
        status: 'OK',
        skippedFrozen: 1,
        skippedUnchangedComments: 1,
        skippedCursorStop: true,
        articles: [
          {
            externalId: '2455846319_1',
            commentId: '4831360465517821971',
            title: 'AI 确实提效了，为什么用 AI 写代码的员工',
            url: 'https://mp.weixin.qq.com/s/FTJwK16VbNqrR8jjSRVCqw',
            publishedAt: '2026-12-18 11:16',
            reads: 27,
            readUsers: 26,
            deliveries: 13,
            shares: 2,
            likes: 1,
            favorites: 3,
            commentsCount: 1,
            tendencyList: '20261220_0,0,12,12,2',
          },
        ],
        comments: [
          {
            externalCommentId: '555001',
            externalArticleId: '2455846319_1',
            author: '读者A',
            content: '如何做到增量不重抓？',
            likes: 4,
            elected: true,
            replied: false,
            createdAt: '2026-12-20 12:00',
          },
        ],
        cursors: [
          {
            externalId: '2455846319_1',
            commentId: '4831360465517821971',
            lastCommentCursor: '555001',
          },
        ],
        accountDaily: [
          { date: '2026-12-20', newFollows: 1, unfollows: 0, netFollows: 1, cumulateFollows: 13 },
        ],
      })
    })

    const wechatSync = new WechatSyncService({ analytics: fx.analytics, runner, autoStartTimer: false })
    cleanups.push(() => wechatSync.dispose())

    const handler = createRequestHandler({
      prefix: fx.prefix,
      articles: fx.articles,
      topics: fx.topics,
      analytics: fx.analytics,
      wechatSync,
      styles: new StyleStore(() => fx.rootDir, fx.prefix),
      settings: fx.settings,
      skills: new DbsSkillLoader(() => fx.skillsDir),
      imageGen: new ImageGenService(fx.settings),
      bindings: new SessionBindingStore(join(fx.rootDir, 'ai-sessions.json')),
      getHomeRoot: () => fx.rootDir,
      resolveSessionCwd: () => fx.rootDir,
      trustedHosts: () => undefined,
      logger: { warn: () => {}, info: () => {} },
    })

    let incomingCount = 0
    let bothArrived!: () => void
    const waitBothArrived = new Promise<void>((resolve) => { bothArrived = resolve })
    const server = createServer((req, res) => {
      incomingCount += 1
      if (incomingCount >= 2) bothArrived()
      void handler(req, res)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind')
    const baseUrl = `http://127.0.0.1:${addr.port}`
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())))

    const req1 = fetch(`${baseUrl}/dsh-media-station/api/analytics/sync/wechat`, { method: 'POST', body: '{}' })
    const req2 = fetch(`${baseUrl}/dsh-media-station/api/analytics/sync/wechat`, { method: 'POST', body: '{}' })
    await waitBothArrived
    await new Promise((r) => setTimeout(r, 15))
    releaseRunner()

    const [r1, r2] = await Promise.all([req1, req2])
    expect(r1.status).toBe(200)
    expect(r2.status).toBe(200)
    expect(runner).toHaveBeenCalledTimes(1)

    const body1 = await r1.json() as AnalyticsSyncRunResponse
    expect(body1.syncState.status).toBe('idle')
    expect(body1.summary?.importedArticles).toBe(1)
    expect(body1.summary?.importedComments).toBe(1)
    expect(body1.summary?.skippedCursorStop).toBe(true)

    const dash = fx.analytics.getDashboard({ range: '30d' })
    expect(dash.articles[0]?.reads).toBe(27)
    expect(dash.articles[0]?.readUsers).toBe(26)
    expect(fx.analytics.getSyncPlan().articles['2455846319_1']?.lastCommentCursor).toBe('555001')

    const statusRes = await fetch(`${baseUrl}/dsh-media-station/api/analytics/sync/status`)
    const statusJson = await statusRes.json() as AnalyticsSyncStateView
    expect(statusJson.lastSummary?.importedArticles).toBe(1)
  })

  it('AC-4: runs scheduled auto-sync at most once per day after configured hour', async () => {
    let clock = new Date('2026-12-21T07:50:00+08:00')
    const fx = setupSyncFixture(clock)
    const runner = vi.fn(async () =>
      wrapSyncResult({
        status: 'OK',
        skippedFrozen: 0,
        skippedUnchangedComments: 0,
        skippedCursorStop: false,
        articles: [{ externalId: 'auto-1', title: '自动同步文章', publishedAt: '2026-12-21', reads: 10 }],
        comments: [],
        cursors: [],
      }),
    )
    const svc = new WechatSyncService({
      analytics: fx.analytics,
      runner,
      now: () => clock,
      autoStartTimer: false,
    })
    cleanups.push(() => svc.dispose())

    svc.updateConfig({ autoSyncEnabled: true, autoSyncHour: 8, autoSyncMinute: 30 })

    // Before 08:30 -> does not run
    expect(await svc.runAutoSyncTickIfDue()).toBe(false)
    expect(runner).toHaveBeenCalledTimes(0)

    // After 08:30 -> runs once
    clock = new Date('2026-12-21T08:35:00+08:00')
    expect(await svc.runAutoSyncTickIfDue()).toBe(true)
    expect(runner).toHaveBeenCalledTimes(1)

    // Second tick on same day -> skipped
    clock = new Date('2026-12-21T12:00:00+08:00')
    expect(await svc.runAutoSyncTickIfDue()).toBe(false)
    expect(runner).toHaveBeenCalledTimes(1)
  })
})
