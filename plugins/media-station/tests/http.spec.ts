import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ArticleStore } from '../src/host/articles.js'
import { createRequestHandler, isTrustedRequest } from '../src/host/http.js'
import { ImageGenService } from '../src/host/images.js'
import { WritingAssistantService, type TextRunner } from '../src/host/llm.js'
import { SettingsStore } from '../src/host/settings.js'
import { DbsSkillLoader } from '../src/host/skills.js'
import type { ArticleDetail, SelectionRewriteResponse, WorkbenchBootstrap } from '../src/shared/api.js'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

function buildHandler(runner: TextRunner) {
  const rootDir = mkdtempSync(join(tmpdir(), 'media-station-http-'))
  const draftsDir = join(rootDir, 'drafts')
  const skillsDir = join(rootDir, 'skills')
  const extraDir = join(rootDir, 'extra-assets')
  mkdirSync(join(skillsDir, 'dbs-ai-check'), { recursive: true })
  mkdirSync(extraDir, { recursive: true })
  writeFileSync(join(skillsDir, 'dbs-ai-check', 'SKILL.md'), '# dbs-ai-check\nScan AI traces.', 'utf8')
  writeFileSync(join(extraDir, 'cover.png'), Buffer.from([137, 80, 78, 71]))

  const settings = new SettingsStore(join(rootDir, 'settings.json'), {
    draftsDir,
    dbsSkillsDir: skillsDir,
    extraAssetDirs: [extraDir],
  })
  const prefix = '/dsh-media-station'
  const articles = new ArticleStore({
    getDraftsDir: () => settings.getRaw().draftsDir,
    getExtraAssetDirs: () => settings.getRaw().extraAssetDirs,
    routePrefix: prefix,
  })
  const skills = new DbsSkillLoader(() => settings.getRaw().dbsSkillsDir)
  const assistant = new WritingAssistantService(runner, skills)
  const imageGen = new ImageGenService(settings)

  const handler = createRequestHandler({
    prefix,
    articles,
    settings,
    skills,
    assistant,
    imageGen,
    catalog: async () => [{ id: 'deepseek', name: 'DeepSeek', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] }],
    resolveEffectiveModel: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    trustedHosts: () => undefined,
    logger: { warn: () => {}, info: () => {} },
  })

  cleanups.push(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  return { handler, rootDir, draftsDir, prefix }
}

async function invokeInProcess(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  options: {
    method?: string
    url: string
    headers?: Record<string, string>
    body?: string
  },
): Promise<{ status: number; headers: Record<string, string>; body: string }> {
  const req = new EventEmitter() as IncomingMessage & {
    [Symbol.asyncIterator]: () => AsyncGenerator<Buffer>
  }
  req.method = options.method ?? 'GET'
  req.url = options.url
  req.headers = { host: '127.0.0.1:3080', ...(options.headers ?? {}) }
  req[Symbol.asyncIterator] = async function* () {
    if (options.body !== undefined) {
      yield Buffer.from(options.body, 'utf8')
    }
  }

  let statusCode = 200
  let respHeaders: Record<string, string> = {}
  const chunks: Buffer[] = []
  const res = new EventEmitter() as unknown as ServerResponse & {
    headersSent: boolean
    writableEnded: boolean
  }
  res.headersSent = false
  res.writableEnded = false
  res.writeHead = ((code: number, headers?: Record<string, string>) => {
    statusCode = code
    res.headersSent = true
    respHeaders = Object.fromEntries(Object.entries(headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]))
    return res
  }) as unknown as ServerResponse['writeHead']
  res.write = ((chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    return true
  }) as unknown as ServerResponse['write']
  res.end = ((chunk?: Buffer | string) => {
    if (chunk !== undefined) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    res.writableEnded = true
    res.emit('finish')
    return res
  }) as unknown as ServerResponse['end']

  await handler(req, res)
  return { status: statusCode, headers: respHeaders, body: Buffer.concat(chunks).toString('utf8') }
}

async function startTestServer(runner: TextRunner): Promise<{ baseUrl: string; rootDir: string }> {
  const { handler, rootDir, prefix } = buildHandler(runner)
  const server: Server = createServer((req, res) => {
    void handler(req, res)
  })
  await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Failed to bind server')

  cleanups.push(async () => {
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))
  })

  return { baseUrl: `http://127.0.0.1:${address.port}${prefix}`, rootDir }
}

describe('media-station HTTP API', () => {
  it('supports full local creation flow: create, selection rewrite, ai-check locate, wechat html, and xiaohongshu', async () => {
    const runner: TextRunner = async ({ prompt }) => {
      if (prompt.includes('dbs-ai-check')) {
        return {
          text: JSON.stringify({
            summary: '命中 1 处典型 AI 排比',
            findings: [
              {
                quote: '不仅提升了效率，而且赋能了整个生态。',
                issue: '使用空泛递进与赋能词',
                featureId: '#3',
                featureName: '匀速排比',
                severity: 'high',
              },
            ],
          }),
          modelLabel: 'deepseek/deepseek-chat',
        }
      }
      if (prompt.includes('小红书')) {
        return { text: '## 备选标题\n1. 测试小红书标题\n\n## 正文\n短段正文', modelLabel: 'deepseek/deepseek-chat' }
      }
      return { text: '它让改稿快了不少。', modelLabel: 'deepseek/deepseek-chat' }
    }

    const { baseUrl } = await startTestServer(runner)

    const boot = (await (await fetch(`${baseUrl}/api/bootstrap`)).json()) as WorkbenchBootstrap
    expect(boot.skills.some((s) => s.id === 'dbs-ai-check' && s.available)).toBe(true)
    expect(boot.catalog[0]!.id).toBe('deepseek')

    const createdResp = await fetch(`${baseUrl}/api/articles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '实测底稿',
        content: '# 实测底稿\n\n不仅提升了效率，而且赋能了整个生态。\n\n结尾一句。',
      }),
    })
    expect(createdResp.status).toBe(201)
    const created = (await createdResp.json()) as ArticleDetail
    const slug = created.summary.slug

    const checkResp = await fetch(`${baseUrl}/api/articles/${encodeURIComponent(slug)}/ai-check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(checkResp.status).toBe(200)
    const checkData = (await checkResp.json()) as { article: ArticleDetail }
    const finding = checkData.article.latestAiCheck?.findings[0]
    expect(finding?.start).not.toBeNull()
    expect(finding?.end).not.toBeNull()
    expect(created.content.slice(finding!.start!, finding!.end!)).toBe('不仅提升了效率，而且赋能了整个生态。')

    const rewriteResp = await fetch(`${baseUrl}/api/articles/${encodeURIComponent(slug)}/rewrite-selection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        start: finding!.start!,
        end: finding!.end!,
        selectedText: '不仅提升了效率，而且赋能了整个生态。',
        instruction: '说人话，去掉赋能',
      }),
    })
    expect(rewriteResp.status).toBe(200)
    const rewrite = (await rewriteResp.json()) as SelectionRewriteResponse
    expect(rewrite.rewrittenText).toBe('它让改稿快了不少。')
    expect(rewrite.segments.some((s) => s.type === 'remove')).toBe(true)
    expect(rewrite.segments.some((s) => s.type === 'add')).toBe(true)

    const xhsResp = await fetch(`${baseUrl}/api/articles/${encodeURIComponent(slug)}/platforms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: 'xiaohongshu' }),
    })
    expect(xhsResp.status).toBe(200)
    const withXhs = (await xhsResp.json()) as ArticleDetail
    expect(withXhs.platforms.xiaohongshu).toContain('测试小红书标题')

    const wechatResp = await fetch(`${baseUrl}/api/articles/${encodeURIComponent(slug)}/platforms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: 'wechat', styleId: 'stripe' }),
    })
    expect(wechatResp.status).toBe(200)
    const withWechat = (await wechatResp.json()) as ArticleDetail
    expect(withWechat.platforms.wechatStyleId).toBe('stripe')
    expect(withWechat.platforms.wechatHtml).toContain('style=')
  })

  it('hardens input validation, CSRF checks, and legacy asset auto-migration', async () => {
    const noopRunner: TextRunner = async () => ({ text: 'ok', modelLabel: 'deepseek/deepseek-chat' })
    const { handler, draftsDir, prefix } = buildHandler(noopRunner)
    mkdirSync(draftsDir, { recursive: true })
    writeFileSync(join(draftsDir, 'legacy-upload.md'), '# 旧文\n\n内容', 'utf8')

    const badUri = await invokeInProcess(handler, { url: `${prefix}/api/articles/%ZZ` })
    expect(badUri.status).toBe(400)

    const nullBody = await invokeInProcess(handler, {
      method: 'POST',
      url: `${prefix}/api/articles`,
      body: 'null',
    })
    expect(nullBody.status).toBe(400)

    const badTitleType = await invokeInProcess(handler, {
      method: 'POST',
      url: `${prefix}/api/articles`,
      body: JSON.stringify({ title: 123 }),
    })
    expect(badTitleType.status).toBe(400)

    const badSettings = await invokeInProcess(handler, {
      method: 'PUT',
      url: `${prefix}/api/settings`,
      body: JSON.stringify({ extraAssetDirs: [123] }),
    })
    expect(badSettings.status).toBe(400)

    const crossSite = await invokeInProcess(handler, {
      method: 'POST',
      url: `${prefix}/api/articles`,
      headers: { 'sec-fetch-site': 'cross-site' },
      body: JSON.stringify({ title: 'blocked' }),
    })
    expect(crossSite.status).toBe(403)

    const dnsRebind = await invokeInProcess(handler, {
      method: 'POST',
      url: `${prefix}/api/articles`,
      headers: { host: 'evil.example:3080', origin: 'http://evil.example:3080' },
      body: JSON.stringify({ title: 'blocked' }),
    })
    expect(dnsRebind.status).toBe(403)

    expect(
      isTrustedRequest(
        { headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' } } as IncomingMessage,
        undefined,
      ),
    ).toBe(true)

    const legacyUpload = await invokeInProcess(handler, {
      method: 'POST',
      url: `${prefix}/api/articles/legacy-upload.md/assets`,
      body: JSON.stringify({
        action: 'upload',
        filename: 'pic.png',
        dataBase64: Buffer.from([137, 80, 78, 71]).toString('base64'),
      }),
    })
    expect(legacyUpload.status).toBe(201)
    const uploadPayload = JSON.parse(legacyUpload.body) as { article: ArticleDetail }
    expect(uploadPayload.article.summary.slug).toBe('legacy-upload')
    expect(uploadPayload.article.assets.length).toBe(1)

    const headResp = await invokeInProcess(handler, {
      method: 'HEAD',
      url: uploadPayload.article.assets[0]!.url,
    })
    expect(headResp.status).toBe(200)
    expect(headResp.body).toBe('')
  })
})
