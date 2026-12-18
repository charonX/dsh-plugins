import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMediaStationTools } from '../src/host/agentTools.js'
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
  const created = articles.createArticle('工具测试')
  bindings.bind(created.summary.slug, 'sess-1')
  writeFileSync(join(draftsDir, created.summary.slug, 'interview.md'), '# 采访\n\n已有采访。', 'utf8')
  const tools = createMediaStationTools({
    articles,
    topics,
    bindings,
    getHomeRoot: () => root,
  })
  return { root, articles, topics, created, tools }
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
})
