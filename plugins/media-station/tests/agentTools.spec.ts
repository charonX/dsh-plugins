import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMediaStationTools } from '../src/host/agentTools.js'
import { AnalyticsStore } from '../src/host/analyticsStore.js'
import { ArticleStore } from '../src/host/articles.js'
import { SessionBindingStore } from '../src/host/sessionBinding.js'
import { TopicStore } from '../src/host/topics.js'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'media-station-tools-'))
  tempDirs.push(root)
  const draftsDir = join(root, 'drafts')
  const articles = new ArticleStore({
    getDraftsDir: () => draftsDir,
    getExtraAssetDirs: () => [],
    routePrefix: '/dsh-media-station',
  })
  const bindings = new SessionBindingStore(join(root, 'ai-sessions.json'))
  const topics = new TopicStore({ getTopicsDir: () => join(root, 'topics') })
  const analytics = new AnalyticsStore({
    dbPath: join(root, 'analytics.db'),
    articles,
    topics,
    getVaultDir: () => root,
  })
  const created = articles.createArticle('工具测试')
  bindings.bind(created.summary.slug, 'sess-1')
  writeFileSync(join(draftsDir, created.summary.slug, 'interview.md'), '# 采访\n\n已有采访。', 'utf8')
  const tools = createMediaStationTools({
    articles,
    topics,
    analytics,
    bindings,
    getHomeRoot: () => root,
  })
  return { root, articles, topics, analytics, created, tools }
}

function tool(tools: ReturnType<typeof createMediaStationTools>, name: string) {
  const found = tools.find((item) => item.name === name)
  if (found === undefined) throw new Error(`missing tool ${name}`)
  return found
}

describe('media-station agent tools', () => {
  it('resolves the article from the calling session', async () => {
    const { created, tools } = setup()
    const current = await tool(tools, 'media_station_current_article').execute(
      {},
      { agent: { id: 'sess-1' } } as never,
    )
    expect(String(current)).toContain(created.summary.slug)
    expect(String(current)).toContain('interview.md')

    await expect(tool(tools, 'media_station_current_article').execute(
      {},
      { agent: { id: 'unknown' } } as never,
    )).rejects.toThrow(/not bound/)
  })

  it('saves drafts with a snapshot and platform outputs', async () => {
    const { root, articles, created, tools } = setup()
    const saved = await tool(tools, 'media_station_save_draft').execute(
      { content: '# 工具测试\n\n新的正文。', label: '测试保存' },
      { agent: { id: 'sess-1' } } as never,
    )
    expect(String(saved)).toContain('saved')
    const article = articles.getArticle(created.summary.slug)
    expect(article.content).toContain('新的正文')
    expect(article.snapshots[0]?.label).toBe('测试保存')
    expect(article.snapshots[0]?.source).toBe('agent')
    expect(root).toBeTruthy()

    await tool(tools, 'media_station_save_platform_copy').execute(
      { platform: 'wechat', content: '<section><p><span leaf="">公众号精排。</span></p></section>', styleId: 'editorial-ink', paletteId: 'ink-classic' },
      { agent: { id: 'sess-1' } } as never,
    )
    const afterWechat = articles.getArticle(created.summary.slug)
    expect(afterWechat.platforms.wechatHtml).toContain('公众号精排')
    expect(afterWechat.platforms.wechatMeta?.styleId).toBe('editorial-ink')

    await tool(tools, 'media_station_save_platform_copy').execute(
      { platform: 'xiaohongshu', content: '平台文案' },
      { agent: { id: 'sess-1' } } as never,
    )
    expect(articles.getArticle(created.summary.slug).platforms.xiaohongshu).toBe('平台文案')

    await expect(tool(tools, 'media_station_save_platform_copy').execute(
      { platform: 'nope', content: 'x' },
      { agent: { id: 'sess-1' } } as never,
    )).rejects.toThrow(/platform/)
  })

  it('saves and lists topics with or without a bound article session', async () => {
    const { topics, created, tools } = setup()
    const saved = await tool(tools, 'media_station_save_topics').execute(
      {
        topics: [
          { title: '选题一：边界与权限', angle: '权限边界怎么划', tags: ['AI'] },
          { title: '选题二：AI 写代码反而更累', source: '知识库：20_Wiki/ai.md' },
        ],
      },
      { agent: { id: 'sess-1' } } as never,
    )
    expect(String(saved)).toContain('created:')
    const listAfterSave = topics.listTopics()
    expect(listAfterSave.map((topic) => topic.title)).toContain('选题一：边界与权限')
    expect(listAfterSave.find((topic) => topic.title === '选题一：边界与权限')?.source)
      .toBe(created.summary.slug)
    expect(listAfterSave.find((topic) => topic.title === '选题二：AI 写代码反而更累')?.source)
      .toBe('知识库：20_Wiki/ai.md')

    const resolved = await tool(tools, 'media_station_list_topics').execute(
      { query: '权限' },
      { agent: { id: 'unknown' } } as never,
    )
    expect(String(resolved)).toContain('选题一：边界与权限')
    expect(String(resolved)).not.toContain('选题二')

    const unbound = await tool(tools, 'media_station_save_topics').execute(
      { topics: [{ title: '选题三：来自主会话' }] },
      { agent: { id: 'unknown' } } as never,
    )
    expect(String(unbound)).toContain('created:')
    expect(topics.listTopics().some((topic) => topic.title === '选题三：来自主会话')).toBe(true)

    const repeated = await tool(tools, 'media_station_save_topics').execute(
      { topics: [{ title: '选题一：边界与权限', body: '补充素材' }] },
      { agent: { id: 'sess-1' } } as never,
    )
    expect(String(repeated)).toContain('updated:')
    const stored = topics.listTopics()
    expect(stored.filter((topic) => topic.title === '选题一：边界与权限')).toHaveLength(1)
    expect(topics.getTopic(stored.find((topic) => topic.title === '选题一：边界与权限')!.id).body)
      .toBe('补充素材')
  })

  it('AC-6: queries analytics, lists comments, and saves reviews to 30_Outputs/reviews', async () => {
    const { root, analytics, tools } = setup()
    try {
      analytics.importData({
        format: 'json',
        platform: 'wechat',
        articles: [
          {
            externalId: 'wx-tool-1',
            title: '工具测试复盘文章',
            publishedAt: '2026-12-20 12:00',
            reads: 920,
            completionRate: 63.5,
            shares: 45,
          },
        ],
        comments: [
          {
            externalCommentId: 'tc-1',
            externalArticleId: 'wx-tool-1',
            author: '读者甲',
            content: '请问这套流程能支持多平台吗？',
            likes: 7,
            cluster: 'question',
            createdAt: '2026-12-20 13:00',
          },
        ],
      })

      const summary = await tool(tools, 'media_station_get_analytics').execute(
        { range: '30d' },
        { agent: { id: 'analytics-sess' } } as never,
      )
      expect(String(summary)).toContain('reads=920')
      expect(String(summary)).toContain('工具测试复盘文章')

      const comments = await tool(tools, 'media_station_list_comments').execute(
        { cluster: 'question' },
        { agent: { id: 'analytics-sess' } } as never,
      )
      expect(String(comments)).toContain('读者甲')
      expect(String(comments)).toContain('请问这套流程能支持多平台吗？')

      const saved = await tool(tools, 'media_station_save_review').execute(
        { title: '本周复盘简报', content: '## 结论\n\n实操内容表现最好。', filename: 'weekly-test' },
        { agent: { id: 'analytics-sess' } } as never,
      )
      expect(String(saved)).toContain('30_Outputs/reviews/weekly-test.md')
      expect(readFileSync(join(root, '30_Outputs', 'reviews', 'weekly-test.md'), 'utf8')).toContain('实操内容表现最好')

      const importedViaTool = await tool(tools, 'media_station_import_analytics').execute(
        {
          platform: 'wechat',
          syncSource: 'ego-browser',
          payloadJson: JSON.stringify({
            articles: [{ externalId: 'wx-ego-1', title: '浏览器同步文章', publishedAt: '2026-12-21', reads: 400 }],
          }),
        },
        { agent: { id: 'analytics-sess' } } as never,
      )
      expect(String(importedViaTool)).toContain('imported 1 articles')
      expect(analytics.getDashboard({ range: '30d' }).articles.some((a) => a.title === '浏览器同步文章')).toBe(true)
    } finally {
      analytics.close()
    }
  })

  it('saves a publish plan for the bound article', async () => {
    const { articles, created, tools } = setup()
    const saved = await tool(tools, 'media_station_save_publish_plan').execute(
      {
        channel: 'wechat',
        claim: '先问再写',
        title: '让 AI 反过来问我',
        blocks: [
          { heading: '开场', detail: '一键生成像会议纪要' },
          { heading: '三步分工', detail: '自己写、AI 追问、润色排版' },
        ],
        styleId: 'editorial-ink',
        paletteId: 'ink-classic',
        styleReason: '深度随笔适合个人观察',
      },
      { agent: { id: 'sess-1' } } as never,
    )
    expect(String(saved)).toContain('saved publish plan for wechat')
    const article = articles.getArticle(created.summary.slug)
    expect(article.publishPrep.wechat.plan?.claim).toBe('先问再写')
    expect(article.publishPrep.wechat.plan?.blocks).toHaveLength(2)
    expect(article.publishPrep.wechat.plan?.styleId).toBe('editorial-ink')
    expect(article.publishPrep.wechat.plan?.confirmedAt).toBeNull()

    await expect(tool(tools, 'media_station_save_publish_plan').execute(
      {
        channel: 'nope',
        claim: 'x',
        title: 'x',
        blocks: [{ heading: 'x', detail: 'x' }],
        styleId: 'editorial-ink',
        styleReason: 'x',
      },
      { agent: { id: 'sess-1' } } as never,
    )).rejects.toThrow(/channel/)
  })

  it('saves a publish brief for the bound article', async () => {
    const { articles, created, tools } = setup()
    const saved = await tool(tools, 'media_station_save_publish_brief').execute(
      {
        channel: 'xiaohongshu',
        audience: '被 AI 一键生成折磨过的创作者',
        goal: '记住先问再写',
        length: '6 张 3:4',
        constraints: '保留出处',
      },
      { agent: { id: 'sess-1' } } as never,
    )
    expect(String(saved)).toContain('saved publish brief for xiaohongshu')
    const brief = articles.getArticle(created.summary.slug).publishPrep.xiaohongshu.brief
    expect(brief?.goal).toBe('记住先问再写')
    expect(brief?.length).toBe('6 张 3:4')

    await expect(tool(tools, 'media_station_save_publish_brief').execute(
      { channel: 'xiaohongshu', audience: '', goal: '' },
      { agent: { id: 'sess-1' } } as never,
    )).rejects.toThrow(/audience and goal/)
  })
})
