import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMediaStationTools } from '../src/host/agentTools.js'
import { ArticleStore } from '../src/host/articles.js'
import { SessionBindingStore } from '../src/host/sessionBinding.js'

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
  const created = articles.createArticle('工具测试')
  bindings.bind(created.summary.slug, 'sess-1')
  writeFileSync(join(draftsDir, created.summary.slug, 'interview.md'), '# 采访\n\n已有采访。', 'utf8')
  const tools = createMediaStationTools({
    articles,
    bindings,
    getHomeRoot: () => root,
  })
  return { root, articles, created, tools }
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
      { platform: 'xiaohongshu', content: '平台文案' },
      { agent: { id: 'sess-1' } } as never,
    )
    expect(articles.getArticle(created.summary.slug).platforms.xiaohongshu).toBe('平台文案')

    await expect(tool(tools, 'media_station_save_platform_copy').execute(
      { platform: 'nope', content: 'x' },
      { agent: { id: 'sess-1' } } as never,
    )).rejects.toThrow(/platform/)
  })
})
