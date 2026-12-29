import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TopicStore } from '../src/host/topics.js'

const tempDirs: string[] = []

function setup(): { root: string; topicsDir: string; store: TopicStore } {
  const root = mkdtempSync(join(tmpdir(), 'media-station-topics-'))
  tempDirs.push(root)
  const topicsDir = join(root, '30_Outputs', 'topics')
  const store = new TopicStore({ getTopicsDir: () => topicsDir })
  return { root, topicsDir, store }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('TopicStore', () => {
  it('stores topics with arbitrary sources and round-trips frontmatter', () => {
    const { topicsDir, store } = setup()
    const created = store.createTopic({
      title: '边界与权限',
      angle: '权限边界怎么划',
      audience: '独立开发者',
      source: '知识库：20_Wiki/ai.md',
      tags: ['AI', '权限'],
      body: '## 素材\n\n- 仓库权限模型',
    })
    expect(created.id).toMatch(/^\d{4}-\d{2}-\d{2}-边界与权限$/)
    expect(created.status).toBe('candidate')
    expect(created.articleSlug).toBeNull()

    const raw = readFileSync(join(topicsDir, `${created.id}.md`), 'utf8')
    expect(raw).toContain('source: "知识库：20_Wiki/ai.md"')
    expect(raw).toContain('angle: "权限边界怎么划"')
    expect(raw).toContain('  - "AI"')

    const loaded = store.getTopic(created.id)
    expect(loaded.title).toBe('边界与权限')
    expect(loaded.audience).toBe('独立开发者')
    expect(loaded.tags).toEqual(['AI', '权限'])
    expect(loaded.body).toBe('## 素材\n\n- 仓库权限模型')
    expect(loaded.excerpt).toContain('仓库权限模型')
  })

  it('deduplicates by title and source while preserving status', () => {
    const { store } = setup()
    const first = store.saveTopics([{ title: '选题 A', source: 's1', angle: '角度一' }])
    expect(first.created).toHaveLength(1)
    store.updateTopic(first.created[0]!.id, { status: 'planned' })

    const second = store.saveTopics([{ title: '选题 A', source: 's1', angle: '角度二', body: '补充' }])
    expect(second.created).toHaveLength(0)
    expect(second.updated).toHaveLength(1)
    const stored = store.getTopic(second.updated[0]!.id)
    expect(stored.angle).toBe('角度二')
    expect(stored.body).toBe('补充')
    expect(stored.status).toBe('planned')

    const other = store.saveTopics([{ title: '选题 A', source: 's2' }])
    expect(other.created).toHaveLength(1)
    expect(store.listTopics()).toHaveLength(2)
  })

  it('validates the whole batch before writing and deduplicates tags', () => {
    const { store } = setup()
    expect(() => store.saveTopics([
      { title: '有效选题' },
      { title: '   ' },
    ])).toThrow(/non-empty title/)
    expect(store.listTopics()).toHaveLength(0)

    const created = store.createTopic({ title: '标签去重', tags: ['AI', 'AI', '权限'] })
    expect(created.tags).toEqual(['AI', '权限'])
  })

  it('skips dangling symlinks when generating a new topic file', () => {
    const { root, topicsDir, store } = setup()
    mkdirSync(topicsDir, { recursive: true })
    const now = new Date()
    const datePrefix = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-')
    const outside = join(root, 'outside-target.md')
    symlinkSync(outside, join(topicsDir, `${datePrefix}-链接攻击.md`))

    const created = store.createTopic({ title: '链接攻击' })
    expect(created.id).toBe(`${datePrefix}-链接攻击-2`)
    expect(existsSync(outside)).toBe(false)
  })

  it('handles slug conflicts, status changes, deletion, and unsafe ids', () => {
    const { store } = setup()
    const first = store.createTopic({ title: '同名选题' })
    const second = store.createTopic({ title: '同名选题' })
    expect(second.id).toBe(`${first.id}-2`)

    const drafted = store.markDrafted(first.id, '2026-12-17-归档底稿')
    expect(drafted.status).toBe('drafted')
    expect(drafted.articleSlug).toBe('2026-12-17-归档底稿')

    const archived = store.updateTopic(first.id, { status: 'archived', source: '读者提问' })
    expect(archived.status).toBe('archived')
    expect(archived.source).toBe('读者提问')
    expect(archived.articleSlug).toBe('2026-12-17-归档底稿')

    expect(() => store.updateTopic(first.id, { status: 'nope' as never })).toThrow(/Invalid topic status/)
    expect(() => store.getTopic('../outside')).toThrow(/Invalid topic id/)
    expect(() => store.getTopic('missing')).toThrow(/not found/)

    store.deleteTopic(second.id)
    expect(store.listTopics()).toHaveLength(1)
  })
})
