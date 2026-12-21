import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
import { StyleStore } from '../src/styles/styleStore.js'
import { findChromiumExecutable } from '../src/styles/browserPath.js'
import type {
  ArticleDetail,
  ArticleSessionInfo,
  CardRenderResponse,
  CardValidationResponse,
  PromoteTopicResult,
  StyleSummary,
  TopicDetail,
  TopicSummary,
  WechatValidationResponse,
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
    styles,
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
    expect(before.body.assetsPath).toBe(join('drafts', first.summary.slug, 'assets'))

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

  it('persists wechat.html without overwriting on draft save, validates it, and dynamically scans Styles/', async () => {
    const { baseUrl, rootDir } = await startFixture()
    const article = await createArticle(baseUrl, '排版测试')
    const base = `/dsh-media-station/api/articles/${encodeURIComponent(article.summary.slug)}/platforms`

    const saved = await requestJson<ArticleDetail>(baseUrl, base, {
      method: 'PUT',
      body: JSON.stringify({
        platform: 'wechat',
        styleId: 'editorial-ink',
        paletteId: 'ink-classic',
        content: '<section><p><span leaf="">精排正文内容，规范全角标点。</span></p></section>',
      }),
    })
    expect(saved.status).toBe(200)
    expect(saved.body.platforms.wechatHtml).toContain('精排正文内容')
    expect(saved.body.platforms.wechatMeta?.styleId).toBe('editorial-ink')

    await requestJson<ArticleDetail>(baseUrl, `/dsh-media-station/api/articles/${encodeURIComponent(article.summary.slug)}`, {
      method: 'PUT',
      body: JSON.stringify({ content: '# 排版测试\n\n改写后的底稿文字。' }),
    })

    const afterDraftSave = await requestJson<ArticleDetail>(
      baseUrl,
      `/dsh-media-station/api/articles/${encodeURIComponent(article.summary.slug)}`,
    )
    expect(afterDraftSave.body.platforms.wechatHtml).toContain('精排正文内容')

    const validated = await requestJson<WechatValidationResponse>(
      baseUrl,
      `/dsh-media-station/api/articles/${encodeURIComponent(article.summary.slug)}/wechat/validate`,
      { method: 'POST', body: '{}' },
    )
    expect(validated.status).toBe(200)
    expect(validated.body.ok).toBe(true)

    const withValidatedMeta = await requestJson<ArticleDetail>(
      baseUrl,
      `/dsh-media-station/api/articles/${encodeURIComponent(article.summary.slug)}`,
    )
    expect(typeof withValidatedMeta.body.platforms.wechatMeta?.validatedAt).toBe('string')

    const legacyPost = await requestJson<{ code: string }>(baseUrl, base, {
      method: 'POST',
      body: JSON.stringify({ platform: 'wechat' }),
    })
    expect(legacyPost.status).toBe(400)
    expect(legacyPost.body.code).toBe('PLATFORM_COPY_IN_SESSION')

    const styleDir = join(rootDir, '99_System', 'Styles', 'custom-note')
    mkdirSync(join(styleDir, 'targets', 'wechat'), { recursive: true })
    writeFileSync(join(styleDir, 'targets', 'wechat', 'components.md'), '# c\n```html\n<section><p><span leaf="">字。</span></p></section>\n```', 'utf8')
    writeFileSync(join(styleDir, 'targets', 'wechat', 'preview.html'), '<section><p><span leaf="">字。</span></p></section>', 'utf8')
    writeFileSync(join(styleDir, 'style.json'), JSON.stringify({
      schemaVersion: 1,
      id: 'custom-note',
      name: '自定义笔记',
      description: '动态扫描测试',
      family: 'journal',
      appearance: 'light',
      tags: { designTechnique: ['细线'], styleFeature: ['柔和'], scenes: ['笔记'] },
      defaultPalette: 'base',
      palettes: [{
        id: 'base',
        name: '默认',
        appearance: 'light',
        tokens: {
          paper: '#ffffff', surface: '#f5f5f5', ink: '#111111', textBody: '#222222',
          textSecondary: '#555555', textMuted: '#888888', line: '#e0e0e0', lineStrong: '#111111',
          lineSubtle: '#eeeeee', accent: '#1e5c40', accentSoft: '#e5f2ec', accentInk: '#174630',
          accentDisplay: '#1e5c40', accentOn: '#ffffff', highlight: '#fff3a8', decoration: '#1e5c40', underline: '#a7d7bc',
        },
        wechatUnderlineCss: 'border-bottom:2px solid #a7d7bc;',
      }],
      typography: {
        fontPreference: 'pingfang', displayStack: 'sans-serif', bodyStack: 'sans-serif', monoStack: 'monospace',
        displayWeight: 600, bodyWeight: 400, metaWeight: 500, baseFontSizePx: 15, lineHeight: 1.8, letterSpacing: '0',
        italicPolicy: 'never', minFontSizes: { body: 24, lead: 26, caption: 18, meta: 18 },
      },
      geometry: { radiusPreference: 'sm', shadowPreference: 'none', density: 'balanced', wechatMaxWidthPx: 677 },
      atmosphere: { kind: 'none', grainOpacity: 0, washCss: '' },
      brandDerivation: { maxChroma: 0.14, minContrastWcag: 4.5, minContrastApca: 60 },
      rules: ['纯色'],
      antiPatterns: ['无'],
      source: { kind: 'original', references: [], notes: '' },
      targets: {
        wechat: { enabled: true, componentsFile: 'targets/wechat/components.md', previewFile: 'targets/wechat/preview.html', maxHeadingPx: 24, requireSpanLeaf: true },
      },
    }), 'utf8')

    const stylesRes = await requestJson<{ styles: StyleSummary[] }>(baseUrl, '/dsh-media-station/api/styles')
    expect(stylesRes.status).toBe(200)
    expect(stylesRes.body.styles.map((s) => s.id)).toContain('custom-note')
  })

  it.skipIf(findChromiumExecutable() === null)('renders, rethemes, validates, and promotes cards to article cover via HTTP', async () => {
    const { baseUrl, draftsDir } = await startFixture()
    const article = await createArticle(baseUrl, '卡片闭环测试')
    const slug = article.summary.slug
    const deckDir = join(draftsDir, slug, 'cards', 'wechat-cover')
    mkdirSync(deckDir, { recursive: true })
    writeFileSync(join(deckDir, 'index.html'), `<!doctype html>
<html lang="zh-CN" data-theme="ink-classic">
<head><style>
  :root { --paper: #f5f2eb; --ink: #141413; }
  [data-theme="forest-ink"] { --paper: #e6ebe0; --ink: #16241a; }
  body { margin: 0; }
  .poster { background: var(--paper); color: var(--ink); padding: 80px; display: flex; flex-direction: column; justify-content: space-between; box-sizing: border-box; }
  .poster.wide { width: 2100px; height: 900px; }
  .poster.square { width: 1080px; height: 1080px; }
  .pair-preview { display: flex; gap: 24px; width: max-content; }
</style></head>
<body>
  <section id="wechat-21x9-cover" class="poster wide">
    <h1 class="h-xl" style="font-size:72px;font-weight:400;margin:0;">跨媒介封面主图</h1>
    <div class="foot" style="font-size:20px;">CHARON</div>
  </section>
  <section id="wechat-1x1-cover" class="poster square">
    <h1 class="h-xl" style="font-size:84px;font-weight:400;margin:0;">设计语言</h1>
    <div class="foot" style="font-size:20px;">01</div>
  </section>
  <div class="pair-preview">
    <section class="poster wide" style="transform:scale(0.4);transform-origin:top left;"></section>
    <section class="poster square" style="transform:scale(0.4);transform-origin:top left;"></section>
  </div>
</body></html>`, 'utf8')

    const rendered = await requestJson<CardRenderResponse>(
      baseUrl,
      `/dsh-media-station/api/articles/${encodeURIComponent(slug)}/cards/wechat-cover/render`,
      { method: 'POST', body: JSON.stringify({}) },
    )
    expect(rendered.status).toBe(200)
    expect(rendered.body.ok).toBe(true)
    expect(rendered.body.article.cards['wechat-cover'].images).toHaveLength(2)
    expect(rendered.body.article.cards['wechat-cover'].pairPreviewUrl).toContain('wechat-cover-pair-preview.png')

    const validated = await requestJson<CardValidationResponse>(
      baseUrl,
      `/dsh-media-station/api/articles/${encodeURIComponent(slug)}/cards/wechat-cover/validate`,
      { method: 'POST', body: '{}' },
    )
    expect(validated.status).toBe(200)
    expect(validated.body.ok).toBe(true)

    const rethemed = await requestJson<CardRenderResponse>(
      baseUrl,
      `/dsh-media-station/api/articles/${encodeURIComponent(slug)}/cards/wechat-cover/retheme`,
      { method: 'POST', body: JSON.stringify({ paletteId: 'forest-ink' }) },
    )
    expect(rethemed.status).toBe(200)
    expect(rethemed.body.themeApplied).toBe('forest-ink')

    const promoted = await requestJson<{ asset: { name: string }; article: ArticleDetail }>(
      baseUrl,
      `/dsh-media-station/api/articles/${encodeURIComponent(slug)}/cards/wechat-cover/apply-cover`,
      { method: 'POST', body: JSON.stringify({ filename: 'wechat-21x9-cover.png' }) },
    )
    expect(promoted.status).toBe(200)
    expect(promoted.body.article.assets[0]?.name).toBe(promoted.body.asset.name)

    const missingValidate = await requestJson<{ code: string }>(
      baseUrl,
      `/dsh-media-station/api/articles/${encodeURIComponent(slug)}/cards/wechat-tuwen/validate`,
      { method: 'POST', body: '{}' },
    )
    expect(missingValidate.status).toBe(404)
    expect(existsSync(join(draftsDir, slug, 'cards', 'wechat-tuwen'))).toBe(false)
  }, 30_000)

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

  it('saves a publish brief and confirms a saved plan through publish-prep', async () => {
    const { baseUrl, draftsDir } = await startFixture()
    const created = await createArticle(baseUrl, '先澄清再生成')
    const slug = created.summary.slug
    const path = `/dsh-media-station/api/articles/${encodeURIComponent(slug)}/publish-prep`

    const saved = await requestJson<ArticleDetail>(baseUrl, path, {
      method: 'PUT',
      body: JSON.stringify({
        channel: 'xiaohongshu',
        brief: { audience: '被 AI 一键生成折磨过的创作者', goal: '记住先问再写', length: '6 张', constraints: '' },
      }),
    })
    expect(saved.status).toBe(200)
    expect(saved.body.publishPrep.xiaohongshu.brief?.goal).toBe('记住先问再写')

    const noPlan = await requestJson<{ code: string }>(baseUrl, path, {
      method: 'PUT',
      body: JSON.stringify({ channel: 'xiaohongshu', confirm: true }),
    })
    expect(noPlan.status).toBe(409)

    const prepPath = join(draftsDir, slug, 'publish-prep.json')
    const state = JSON.parse(readFileSync(prepPath, 'utf8')) as {
      xiaohongshu: { plan: unknown }
    }
    state.xiaohongshu.plan = {
      claim: '先问再写',
      title: '写出来像会议纪要',
      blocks: [{ heading: '封面', detail: '反过来问我' }],
      styleId: 'swiss-grid',
      paletteId: 'ikb',
      styleReason: '步骤清楚',
      generatedAt: '2026-12-21T00:00:00.000Z',
      confirmedAt: null,
    }
    writeFileSync(prepPath, JSON.stringify(state), 'utf8')

    const confirmed = await requestJson<ArticleDetail>(baseUrl, path, {
      method: 'PUT',
      body: JSON.stringify({ channel: 'xiaohongshu', confirm: true, styleId: 'swiss-grid', paletteId: 'ikb' }),
    })
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.publishPrep.xiaohongshu.plan?.confirmedAt).toEqual(expect.any(String))
    expect(confirmed.body.publishPrep.xiaohongshu.plan?.title).toBe('写出来像会议纪要')
  })
})
