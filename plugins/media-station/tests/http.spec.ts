import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ArticleStore } from '../src/host/articles.js'
import { createRequestHandler } from '../src/host/http.js'
import { ImageGenService } from '../src/host/images.js'
import { SessionBindingStore } from '../src/host/sessionBinding.js'
import { SettingsStore } from '../src/host/settings.js'
import { DbsSkillLoader } from '../src/host/skills.js'
import { TopicStore } from '../src/host/topics.js'
import type {
  ArticleDetail,
  ArticleSessionInfo,
  PromoteTopicResult,
  TopicDetail,
  TopicSummary,
  WorkbenchBootstrap,
} from '../src/shared/api.js'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

async function startFixture(): Promise<{ baseUrl: string; rootDir: string; draftsDir: string; prefix: string }> {
  const rootDir = mkdtempSync(join(tmpdir(), 'media-station-http-'))
  const draftsDir = join(rootDir, 'drafts')
  const skillsDir = join(rootDir, 'skills')
  mkdirSync(draftsDir, { recursive: true })
  mkdirSync(skillsDir, { recursive: true })
  const settings = new SettingsStore(join(rootDir, 'settings.json'), {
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
  const topics = new TopicStore({
    getTopicsDir: () => join(rootDir, '30_Outputs', 'topics'),
  })
  const skills = new DbsSkillLoader(() => settings.getRaw().dbsSkillsDir)
  const imageGen = new ImageGenService(settings)
  const bindings = new SessionBindingStore(join(rootDir, 'ai-sessions.json'))
  const handler = createRequestHandler({
    prefix,
    articles,
    topics,
    settings,
    skills,
    imageGen,
    bindings,
    getHomeRoot: () => rootDir,
    resolveSessionCwd: (sessionId) => {
      if (sessionId === 'sess-other') return join(rootDir, 'elsewhere')
      if (sessionId.startsWith('sess-')) return rootDir
      return null
    },
    trustedHosts: () => undefined,
    logger: { warn: () => {}, info: () => {} },
  })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Failed to bind server')
  cleanups.push(async () => { await new Promise<void>((resolvePromise) => server.close(() => resolvePromise())) })
  cleanups.push(() => { rmSync(rootDir, { recursive: true, force: true }) })
  return { baseUrl: `http://127.0.0.1:${address.port}`, rootDir, draftsDir, prefix }
}

async function requestJson<T>(baseUrl: string, path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  })
  const text = await response.text()
  const body = text ? JSON.parse(text) as T : undefined as T
  return { status: response.status, body }
}

async function createArticle(baseUrl: string, title: string): Promise<ArticleDetail> {
  const res = await requestJson<ArticleDetail>(baseUrl, '/dsh-media-station/api/articles', {
    method: 'POST',
    body: JSON.stringify({ title }),
  })
  if (res.status !== 201) throw new Error(`create article failed: ${res.status}`)
  return res.body
}

describe('media-station HTTP API', () => {
  it('bootstraps without the removed model catalog and creates articles', async () => {
    const { baseUrl } = await startFixture()
    const boot = await requestJson<WorkbenchBootstrap>(baseUrl, '/dsh-media-station/api/bootstrap')
    expect(boot.status).toBe(200)
    expect(boot.body).not.toHaveProperty('catalog')
    expect(boot.body.settings).not.toHaveProperty('effectiveModel')
    expect(boot.body.settings).not.toHaveProperty('followDefaultModel')

    const created = await createArticle(baseUrl, '会话绑定测试')
    expect(created.summary.kind).toBe('bundle')
    expect(created.summary.title).toBe('会话绑定测试')
  })

  it('binds, rejects duplicate and mismatched sessions, and unbinds', async () => {
    const { baseUrl, draftsDir, rootDir } = await startFixture()
    const first = await createArticle(baseUrl, '文章一')
    const second = await createArticle(baseUrl, '文章二')
    const sessionPath = `/dsh-media-station/api/articles/${encodeURIComponent(first.summary.slug)}/session`

    const before = await requestJson<ArticleSessionInfo>(baseUrl, sessionPath)
    expect(before.status).toBe(200)
    expect(before.body.sessionId).toBeNull()
    expect(before.body.cwd).toBe(rootDir)
    expect(before.body.draftPath).toBe(join('drafts', first.summary.slug, 'draft.md'))

    const unknown = await requestJson<{ code: string }>(baseUrl, sessionPath, {
      method: 'PUT',
      body: JSON.stringify({ sessionId: 'missing-session' }),
    })
    expect(unknown.status).toBe(400)

    const mismatch = await requestJson<{ code: string }>(baseUrl, sessionPath, {
      method: 'PUT',
      body: JSON.stringify({ sessionId: 'sess-other' }),
    })
    expect(mismatch.status).toBe(400)
    expect(mismatch.body.code).toBe('SESSION_CWD_MISMATCH')

    const bound = await requestJson<ArticleSessionInfo>(baseUrl, sessionPath, {
      method: 'PUT',
      body: JSON.stringify({ sessionId: 'sess-first' }),
    })
    expect(bound.status).toBe(200)
    expect(bound.body.sessionId).toBe('sess-first')

    const duplicate = await requestJson<{ code: string }>(
      baseUrl,
      `/dsh-media-station/api/articles/${encodeURIComponent(second.summary.slug)}/session`,
      { method: 'PUT', body: JSON.stringify({ sessionId: 'sess-first' }) },
    )
    expect(duplicate.status).toBe(409)
    expect(duplicate.body.code).toBe('SESSION_ALREADY_BOUND')

    const cleared = await requestJson<{ ok: boolean }>(baseUrl, sessionPath, { method: 'DELETE' })
    expect(cleared.status).toBe(200)
    const after = await requestJson<ArticleSessionInfo>(baseUrl, sessionPath)
    expect(after.body.sessionId).toBeNull()
    expect(draftsDir).toContain('drafts')
  })

  it('rejects a legacy file for AI sessions', async () => {
    const { baseUrl, draftsDir } = await startFixture()
    writeFileSync(join(draftsDir, 'legacy-post.md'), '# 旧文\n\n旧正文。', 'utf8')
    const res = await requestJson<{ code: string }>(
      baseUrl,
      `/dsh-media-station/api/articles/${encodeURIComponent('legacy-post.md')}/session`,
    )
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('ARTICLE_NOT_BUNDLE')
  })

  it('reconciles direct draft edits with an agent snapshot', async () => {
    const { baseUrl, rootDir } = await startFixture()
    const article = await createArticle(baseUrl, '会话直写')
    const slug = article.summary.slug
    const draftPath = join(rootDir, 'drafts', slug, 'draft.md')

    const loaded = await requestJson<ArticleDetail>(baseUrl, `/dsh-media-station/api/articles/${encodeURIComponent(slug)}`)
    expect(loaded.status).toBe(200)

    writeFileSync(draftPath, '# 会话直写\n\n这是会话直接写入的新正文。', 'utf8')
    const reconciled = await requestJson<ArticleDetail>(
      baseUrl,
      `/dsh-media-station/api/articles/${encodeURIComponent(slug)}/reconcile`,
      { method: 'POST', body: '{}' },
    )
    expect(reconciled.status).toBe(200)
    expect(reconciled.body.content).toContain('会话直接写入的新正文')
    expect(reconciled.body.snapshots.length).toBe(1)
    expect(reconciled.body.snapshots[0]!.content).toContain('会话直写')
  })

  it('keeps deterministic wechat rendering and rejects xiaohongshu generation', async () => {
    const { baseUrl } = await startFixture()
    const article = await createArticle(baseUrl, '排版测试')
    const base = `/dsh-media-station/api/articles/${encodeURIComponent(article.summary.slug)}/platforms`

    const wechat = await requestJson<ArticleDetail>(baseUrl, base, {
      method: 'POST',
      body: JSON.stringify({ platform: 'wechat', styleId: 'minimal' }),
    })
    expect(wechat.status).toBe(200)
    expect(wechat.body.platforms.wechatStyleId).toBe('minimal')

    const xhs = await requestJson<{ code: string }>(baseUrl, base, {
      method: 'POST',
      body: JSON.stringify({ platform: 'xiaohongshu' }),
    })
    expect(xhs.status).toBe(400)
    expect(xhs.body.code).toBe('PLATFORM_COPY_IN_SESSION')
  })

  it('removes old AI routes and rejects cross-site writes', async () => {
    const { baseUrl } = await startFixture()
    const article = await createArticle(baseUrl, '旧路由')
    const old = await requestJson<{ code: string }>(
      baseUrl,
      `/dsh-media-station/api/articles/${encodeURIComponent(article.summary.slug)}/ai-check`,
      { method: 'POST', body: '{}' },
    )
    expect(old.status).toBe(404)

    const cross = await fetch(`${baseUrl}/dsh-media-station/api/articles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'sec-fetch-site': 'cross-site' },
      body: JSON.stringify({ title: 'CSRF' }),
    })
    expect(cross.status).toBe(403)
  })

  it('manages independent topics and promotes one into a draft', async () => {
    const { baseUrl, rootDir } = await startFixture()
    const created = await requestJson<TopicDetail>(baseUrl, '/dsh-media-station/api/topics', {
      method: 'POST',
      body: JSON.stringify({
        title: '边界与权限',
        angle: '权限边界怎么划',
        audience: '写代码的独立开发者',
        source: '知识库：20_Wiki/ai.md',
        tags: ['AI', '权限'],
        body: '素材线索：仓库权限模型',
      }),
    })
    expect(created.status).toBe(201)
    expect(created.body.status).toBe('candidate')
    expect(created.body.source).toBe('知识库：20_Wiki/ai.md')
    expect(existsSync(join(rootDir, '30_Outputs', 'topics', `${created.body.id}.md`))).toBe(true)

    const list = await requestJson<{ topics: TopicSummary[] }>(baseUrl, '/dsh-media-station/api/topics')
    expect(list.status).toBe(200)
    expect(list.body.topics).toHaveLength(1)

    const topicPath = `/dsh-media-station/api/topics/${encodeURIComponent(created.body.id)}`
    const updated = await requestJson<TopicDetail>(baseUrl, topicPath, {
      method: 'PUT',
      body: JSON.stringify({ status: 'planned', angle: '新的切入角度' }),
    })
    expect(updated.status).toBe(200)
    expect(updated.body.status).toBe('planned')
    expect(updated.body.angle).toBe('新的切入角度')

    const invalid = await requestJson<{ code: string }>(baseUrl, topicPath, {
      method: 'PUT',
      body: JSON.stringify({ status: 'nope' }),
    })
    expect(invalid.status).toBe(400)
    expect(invalid.body.code).toBe('INVALID_TOPIC_STATUS')

    const promoted = await requestJson<PromoteTopicResult>(baseUrl, `${topicPath}/promote`, {
      method: 'POST',
      body: '{}',
    })
    expect(promoted.status).toBe(201)
    expect(promoted.body.topic.status).toBe('drafted')
    expect(promoted.body.topic.articleSlug).toBe(promoted.body.article.summary.slug)
    expect(promoted.body.article.summary.title).toBe('边界与权限')
    expect(promoted.body.article.content).toContain('选题角度：新的切入角度')
    expect(promoted.body.article.content).toContain('素材线索：仓库权限模型')

    const again = await requestJson<PromoteTopicResult>(baseUrl, `${topicPath}/promote`, {
      method: 'POST',
      body: '{}',
    })
    expect(again.status).toBe(200)
    expect(again.body.article.summary.slug).toBe(promoted.body.article.summary.slug)

    const deleted = await requestJson<{ ok: boolean }>(baseUrl, topicPath, { method: 'DELETE' })
    expect(deleted.status).toBe(200)
    const listAfterDelete = await requestJson<{ topics: TopicSummary[] }>(baseUrl, '/dsh-media-station/api/topics')
    expect(listAfterDelete.body.topics).toHaveLength(0)

    const missing = await requestJson<TopicDetail>(baseUrl, topicPath)
    expect(missing.status).toBe(404)
  })

  it('keeps quoted and backslash titles intact when promoting a topic', async () => {
    const { baseUrl } = await startFixture()
    const title = '他说"别"用\\斜杠'
    const created = await requestJson<TopicDetail>(baseUrl, '/dsh-media-station/api/topics', {
      method: 'POST',
      body: JSON.stringify({ title, angle: '引号与反斜杠' }),
    })
    expect(created.status).toBe(201)
    const promoted = await requestJson<PromoteTopicResult>(
      baseUrl,
      `/dsh-media-station/api/topics/${encodeURIComponent(created.body.id)}/promote`,
      { method: 'POST', body: '{}' },
    )
    expect(promoted.status).toBe(201)
    expect(promoted.body.article.summary.title).toBe(title)
    expect(promoted.body.article.content).toContain(`# ${title}`)
  })
})
