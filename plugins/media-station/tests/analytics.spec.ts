import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ArticleStore } from '../src/host/articles.js'
import { AnalyticsStore } from '../src/host/analyticsStore.js'
import { createRequestHandler } from '../src/host/http.js'
import { ImageGenService } from '../src/host/images.js'
import { SessionBindingStore } from '../src/host/sessionBinding.js'
import { SettingsStore } from '../src/host/settings.js'
import { DbsSkillLoader } from '../src/host/skills.js'
import { TopicStore } from '../src/host/topics.js'
import { StyleStore } from '../src/styles/styleStore.js'
import type {
  AnalyticsArticleDetailResponse,
  AnalyticsBindDraftResponse,
  AnalyticsDashboardSnapshot,
  AnalyticsImportResponse,
  AnalyticsPromoteCommentResponse,
  AnalyticsSessionInfo,
  AnalyticsCommentRecord,
} from '../src/shared/api.js'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

async function startFixture() {
  const rootDir = mkdtempSync(join(tmpdir(), 'media-station-analytics-'))
  const draftsDir = join(rootDir, '30_Outputs', 'drafts')
  const topicsDir = join(rootDir, '30_Outputs', 'topics')
  const reviewsDir = join(rootDir, '30_Outputs', 'reviews')
  const skillsDir = join(rootDir, 'skills')
  mkdirSync(draftsDir, { recursive: true })
  mkdirSync(topicsDir, { recursive: true })
  mkdirSync(reviewsDir, { recursive: true })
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
  const styles = new StyleStore(() => settings.getRaw().vaultDir, prefix)
  const topics = new TopicStore({ getTopicsDir: () => join(settings.getRaw().vaultDir, '30_Outputs', 'topics') })
  const skills = new DbsSkillLoader(() => settings.getRaw().dbsSkillsDir)
  const imageGen = new ImageGenService(settings)
  const bindings = new SessionBindingStore(join(rootDir, 'ai-sessions.json'))
  const analytics = new AnalyticsStore({
    dbPath: join(rootDir, 'analytics.db'),
    articles,
    topics,
    getVaultDir: () => settings.getRaw().vaultDir,
  })

  const buildHandler = () => createRequestHandler({
    prefix,
    articles,
    topics,
    analytics,
    styles,
    settings,
    skills,
    imageGen,
    bindings,
    getHomeRoot: () => rootDir,
    resolveSessionCwd: (sessionId) => (sessionId.startsWith('sess-') ? rootDir : null),
    trustedHosts: () => undefined,
    logger: { warn: () => {}, info: () => {} },
  })

  const server = createServer((req, res) => { void buildHandler()(req, res) })
  await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Failed to bind server')
  cleanups.push(async () => {
    analytics.close()
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))
  })
  cleanups.push(() => { rmSync(rootDir, { recursive: true, force: true }) })

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    rootDir,
    draftsDir,
    topicsDir,
    reviewsDir,
    articles,
    topics,
    analytics,
  }
}

async function reqJson<T>(baseUrl: string, path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  })
  const text = await response.text()
  const body = text ? JSON.parse(text) as T : undefined as T
  return { status: response.status, body }
}

describe('analytics platform AC-2/AC-3/AC-4/AC-5/AC-6 backend contracts', () => {
  it('AC-2 & AC-3: imports JSON/CSV data, persists across Store reopen, and preserves null capability flags', async () => {
    const fx = await startFixture()

    const draft = fx.articles.createArticle('AI 确实提效了，为什么用 AI 写代码的员工反而更累')

    const jsonImport = await reqJson<AnalyticsImportResponse>(fx.baseUrl, '/dsh-media-station/api/analytics/import', {
      method: 'POST',
      body: JSON.stringify({
        format: 'json',
        platform: 'wechat',
        syncSource: 'ego-browser',
        articles: [
          {
            externalId: 'wx-001',
            title: 'AI 确实提效了，为什么用 AI 写代码的员工反而更累',
            url: 'https://mp.weixin.qq.com/s/demo-001',
            publishedAt: '2026-12-17 20:15',
            reads: 1842,
            readUsers: 1590,
            deliveries: 3200,
            completionRate: 64.2,
            avgReadSeconds: 195,
            shares: 146,
            likes: 78,
            favorites: 112,
            commentsCount: 2,
            netFollows: 34,
            readSources: [
              { label: '公众号会话', reads: 884, percentage: 48 },
              { label: '朋友圈转发', reads: 571, percentage: 31 },
              { label: '搜一搜', reads: 258, percentage: 14 },
              { label: '看一看/其他', reads: 129, percentage: 7 },
            ],
            daily: [
              { date: '2026-12-17', reads: 820, readUsers: 740, shares: 70, netFollows: 18 },
              { date: '2026-12-18', reads: 490, readUsers: 430, shares: 41, netFollows: 9 },
            ],
          },
          {
            externalId: 'wx-002',
            title: '纯线上历史文章（无读完率）',
            url: 'https://mp.weixin.qq.com/s/demo-002',
            publishedAt: '2026-12-15 19:00',
            reads: 980,
            shares: 47,
            likes: 33,
            favorites: 68,
            commentsCount: 1,
            netFollows: 12,
          },
        ],
        comments: [
          {
            externalCommentId: 'cmt-1',
            externalArticleId: 'wx-001',
            author: '林澈',
            content: 'PR 动辄 800 行，你们团队是怎么卡住代码审查门禁的？',
            likes: 18,
            elected: true,
            replied: false,
            cluster: 'question',
            createdAt: '2026-12-17 21:04',
          },
          {
            externalCommentId: 'cmt-2',
            externalArticleId: 'wx-001',
            author: 'Chen Wei',
            content: '用更强的推理模型一次性出活其实不累吧？',
            likes: 9,
            elected: false,
            replied: true,
            existingReply: '业务边界未书面化时模型仍会反复猜测。',
            cluster: 'challenge',
            createdAt: '2026-12-17 22:18',
          },
          {
            externalCommentId: 'cmt-3',
            externalArticleId: 'wx-002',
            author: '阿木',
            content: '收藏了，本地 Markdown 确实省心。',
            likes: 12,
            elected: true,
            replied: false,
            cluster: 'resonance',
            createdAt: '2026-12-15 20:10',
          },
        ],
      }),
    })

    expect(jsonImport.status).toBe(200)
    expect(jsonImport.body.importedArticles).toBe(2)
    expect(jsonImport.body.importedComments).toBe(3)

    const dash = await reqJson<AnalyticsDashboardSnapshot>(
      fx.baseUrl,
      '/dsh-media-station/api/analytics/dashboard?platform=wechat&range=30d',
    )
    expect(dash.status).toBe(200)
    expect(dash.body.kpis.totalArticles).toBe(2)
    expect(dash.body.kpis.totalReads).toBe(2822)
    expect(dash.body.kpis.avgCompletionRate).toBe(64.2)
    expect(dash.body.kpis.unlinkedArticles).toBe(2)

    const wx1 = dash.body.articles.find((a) => a.externalId === 'wx-001')!
    const wx2 = dash.body.articles.find((a) => a.externalId === 'wx-002')!
    expect(wx1.articleSlug).toBeNull()
    expect(wx1.suggestedSlug).toBe(draft.summary.slug)
    expect(wx1.capabilities.supportsCompletionRate).toBe(true)
    expect(wx1.capabilities.supportsReadSources).toBe(true)
    expect(wx1.capabilities.supportsCommentWrite).toBe(false)

    expect(wx2.completionRate).toBeNull()
    expect(wx2.readSources).toBeNull()
    expect(wx2.capabilities.supportsCompletionRate).toBe(false)
    expect(wx2.capabilities.supportsReadSources).toBe(false)

    // Reopen SQLite store to verify real disk persistence (AC-2)
    fx.analytics.close()
    const reopened = new AnalyticsStore({
      dbPath: join(fx.rootDir, 'analytics.db'),
      articles: fx.articles,
      topics: fx.topics,
      getVaultDir: () => fx.rootDir,
    })
    cleanups.push(() => reopened.close())
    const persisted = reopened.getDashboard({ platform: 'wechat', range: '30d' })
    expect(persisted.kpis.totalReads).toBe(2822)
    expect(persisted.articles).toHaveLength(2)

    const detail2 = reopened.getArticleDetail(wx2.id)
    expect(detail2.article.completionRate).toBeNull()
    expect(detail2.comments).toHaveLength(1)
  })

  it('supports CSV import with missing completion column and Chinese headers', async () => {
    const fx = await startFixture()
    const csv = [
      '标题,发布时间,阅读次数,阅读人数,转发次数,点赞数,收藏数,留言数,净增关注',
      '"测试CSV文章","2026-12-20 10:00",520,480,31,19,42,5,8',
    ].join('\n')

    const res = await reqJson<AnalyticsImportResponse>(fx.baseUrl, '/dsh-media-station/api/analytics/import', {
      method: 'POST',
      body: JSON.stringify({
        format: 'csv-articles',
        platform: 'wechat',
        rawText: csv,
      }),
    })
    expect(res.status).toBe(200)
    expect(res.body.importedArticles).toBe(1)

    const dash = await reqJson<AnalyticsDashboardSnapshot>(fx.baseUrl, '/dsh-media-station/api/analytics/dashboard?range=30d')
    expect(dash.body.articles[0]!.reads).toBe(520)
    expect(dash.body.articles[0]!.completionRate).toBeNull()
    expect(dash.body.articles[0]!.capabilities.supportsCompletionRate).toBe(false)
  })

  it('AC-4: binds an online article to a local draft and writes back url, published, and platforms to draft.md', async () => {
    const fx = await startFixture()
    const draft = fx.articles.createArticle('本地底稿标题')

    await reqJson<AnalyticsImportResponse>(fx.baseUrl, '/dsh-media-station/api/analytics/import', {
      method: 'POST',
      body: JSON.stringify({
        format: 'json',
        platform: 'wechat',
        articles: [
          {
            externalId: 'wx-bind-1',
            title: '纯线上标题',
            url: 'https://mp.weixin.qq.com/s/bound-xyz',
            publishedAt: '2026-12-19 20:30',
            reads: 700,
          },
        ],
      }),
    })

    const dashBefore = await reqJson<AnalyticsDashboardSnapshot>(fx.baseUrl, '/dsh-media-station/api/analytics/dashboard?range=30d')
    const artId = dashBefore.body.articles[0]!.id

    const bindRes = await reqJson<AnalyticsBindDraftResponse>(
      fx.baseUrl,
      `/dsh-media-station/api/analytics/articles/${encodeURIComponent(artId)}/bind`,
      {
        method: 'POST',
        body: JSON.stringify({ slug: draft.summary.slug }),
      },
    )
    expect(bindRes.status).toBe(200)
    expect(bindRes.body.article.articleSlug).toBe(draft.summary.slug)

    const draftMdPath = join(fx.draftsDir, draft.summary.slug, 'draft.md')
    const updatedContent = readFileSync(draftMdPath, 'utf8')
    expect(updatedContent).toContain('url: "https://mp.weixin.qq.com/s/bound-xyz"')
    expect(updatedContent).toContain('published: 2026-12-19')
    expect(updatedContent).toContain('wechat')
    expect(updatedContent).toContain('# 本地底稿标题')
  })

  it('AC-5 & read-only guard: promotes comment to topic in 30_Outputs/topics and supports draft reply without external write API', async () => {
    const fx = await startFixture()
    await reqJson<AnalyticsImportResponse>(fx.baseUrl, '/dsh-media-station/api/analytics/import', {
      method: 'POST',
      body: JSON.stringify({
        format: 'json',
        platform: 'wechat',
        articles: [
          {
            externalId: 'wx-c1',
            title: '留言测试文章',
            publishedAt: '2026-12-20 12:00',
            reads: 300,
          },
        ],
        comments: [
          {
            externalCommentId: 'c-promo-1',
            externalArticleId: 'wx-c1',
            author: '产品老周',
            content: '三步流程里的采访问题模板能公开一下吗？',
            likes: 14,
            cluster: 'question',
            createdAt: '2026-12-20 14:00',
          },
        ],
      }),
    })

    const commentsRes = await reqJson<{ comments: AnalyticsCommentRecord[] }>(
      fx.baseUrl,
      '/dsh-media-station/api/analytics/comments?cluster=question',
    )
    expect(commentsRes.status).toBe(200)
    expect(commentsRes.body.comments).toHaveLength(1)
    const commentId = commentsRes.body.comments[0]!.id

    const draftReplyRes = await reqJson<{ comment: AnalyticsCommentRecord }>(
      fx.baseUrl,
      `/dsh-media-station/api/analytics/comments/${encodeURIComponent(commentId)}/draft-reply`,
      {
        method: 'POST',
        body: JSON.stringify({ draftReply: '感谢关注，下周单独整理模板发出来。' }),
      },
    )
    expect(draftReplyRes.status).toBe(200)
    expect(draftReplyRes.body.comment.aiDraftReply).toBe('感谢关注，下周单独整理模板发出来。')
    expect(draftReplyRes.body.comment.replied).toBe(false)

    const promoRes = await reqJson<AnalyticsPromoteCommentResponse>(
      fx.baseUrl,
      `/dsh-media-station/api/analytics/comments/${encodeURIComponent(commentId)}/promote`,
      {
        method: 'POST',
        body: JSON.stringify({ title: '写作前采访 AI 提问模板公开' }),
      },
    )
    expect(promoRes.status).toBe(200)
    expect(promoRes.body.comment.topicId).toBe(promoRes.body.topicId)
    expect(existsSync(join(fx.topicsDir, `${promoRes.body.topicId}.md`))).toBe(true)
  })

  it('AC-6: binds and unbinds analytics review session scope cleanly without polluting article list', async () => {
    const fx = await startFixture()

    const initial = await reqJson<AnalyticsSessionInfo>(fx.baseUrl, '/dsh-media-station/api/analytics/session')
    expect(initial.status).toBe(200)
    expect(initial.body.scope).toBe('analytics')
    expect(initial.body.sessionId).toBeNull()

    const bound = await reqJson<AnalyticsSessionInfo>(fx.baseUrl, '/dsh-media-station/api/analytics/session', {
      method: 'PUT',
      body: JSON.stringify({ sessionId: 'sess-review-1' }),
    })
    expect(bound.status).toBe(200)
    expect(bound.body.sessionId).toBe('sess-review-1')

    const unbound = await reqJson<{ ok: boolean }>(fx.baseUrl, '/dsh-media-station/api/analytics/session', {
      method: 'DELETE',
    })
    expect(unbound.status).toBe(200)
    expect(unbound.body.ok).toBe(true)
  })

  it('regressions F-03/F-04/F-05: rejects malformed import with 400, merges empty frontmatter cleanly, and keeps promote idempotent', async () => {
    const fx = await startFixture()

    // F-03: malformed import returns 400 INVALID_IMPORT, never 500
    const bad1 = await reqJson<{ code: string }>(fx.baseUrl, '/dsh-media-station/api/analytics/import', {
      method: 'POST',
      body: JSON.stringify({ format: 'json', articles: [{ reads: 10 }] }),
    })
    expect(bad1.status).toBe(400)
    expect(bad1.body.code).toBe('INVALID_IMPORT')

    const bad2 = await reqJson<{ code: string }>(fx.baseUrl, '/dsh-media-station/api/analytics/import', {
      method: 'POST',
      body: JSON.stringify({ format: 'csv-articles', rawText: 12345 }),
    })
    expect(bad2.status).toBe(400)
    expect(bad2.body.code).toBe('INVALID_IMPORT')

    const bad3 = await reqJson<{ code: string }>(fx.baseUrl, '/dsh-media-station/api/analytics/import', {
      method: 'POST',
      body: JSON.stringify({ format: 'json', articles: [null], comments: [{}] }),
    })
    expect(bad3.status).toBe(400)
    expect(bad3.body.code).toBe('INVALID_IMPORT')

    const badQuery = await reqJson<{ code: string }>(
      fx.baseUrl,
      '/dsh-media-station/api/analytics/dashboard?range=invalid',
    )
    expect(badQuery.status).toBe(400)
    expect(badQuery.body.code).toBe('INVALID_QUERY')

    // F-04: empty frontmatter block merges without leaving duplicate ---
    const emptyFmDraft = fx.articles.createArticle('空头测试')
    writeFileSync(join(fx.draftsDir, emptyFmDraft.summary.slug, 'draft.md'), '---\n---\n# Body\n', 'utf8')
    fx.articles.linkPublishedMetadata(emptyFmDraft.summary.slug, {
      url: 'https://mp.weixin.qq.com/s/empty-fm',
      published: '2026-12-20',
      platform: 'wechat',
    })
    const mergedMd = readFileSync(join(fx.draftsDir, emptyFmDraft.summary.slug, 'draft.md'), 'utf8')
    expect(mergedMd.match(/^---$/gm)?.length).toBe(2)
    expect(mergedMd).toContain('url: "https://mp.weixin.qq.com/s/empty-fm"')
    expect(mergedMd).toContain('# Body')

    // F-05: promote comment twice is idempotent and does not create duplicate topic files
    await reqJson<AnalyticsImportResponse>(fx.baseUrl, '/dsh-media-station/api/analytics/import', {
      method: 'POST',
      body: JSON.stringify({
        format: 'json',
        articles: [{ externalId: 'wx-idem', title: '幂等测试', publishedAt: '2026/12/20', reads: 100 }],
        comments: [{ externalCommentId: 'c-idem', externalArticleId: 'wx-idem', author: 'A', content: '怎么实现幂等？', createdAt: '2026/12/20' }],
      }),
    })
    const cmts = await reqJson<{ comments: AnalyticsCommentRecord[] }>(fx.baseUrl, '/dsh-media-station/api/analytics/comments')
    const cid = cmts.body.comments[0]!.id
    const p1 = await reqJson<AnalyticsPromoteCommentResponse>(fx.baseUrl, `/dsh-media-station/api/analytics/comments/${cid}/promote`, { method: 'POST', body: '{}' })
    const p2 = await reqJson<AnalyticsPromoteCommentResponse>(fx.baseUrl, `/dsh-media-station/api/analytics/comments/${cid}/promote`, { method: 'POST', body: '{}' })
    expect(p1.status).toBe(200)
    expect(p2.status).toBe(200)
    expect(p2.body.topicId).toBe(p1.body.topicId)
    expect(fx.topics.listTopics()).toHaveLength(1)
  })
})
