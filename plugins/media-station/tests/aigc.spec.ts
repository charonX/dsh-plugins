import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AigcDetectionService } from '../src/host/aigc.js'
import { ArticleStore } from '../src/host/articles.js'
import { createRequestHandler } from '../src/host/http.js'
import { ImageGenService } from '../src/host/images.js'
import { SessionBindingStore } from '../src/host/sessionBinding.js'
import { SettingsStore } from '../src/host/settings.js'
import { DbsSkillLoader } from '../src/host/skills.js'
import { TopicStore } from '../src/host/topics.js'
import { StyleStore } from '../src/styles/styleStore.js'
import type { ArticleDetail } from '../src/shared/api.js'
import {
  aigcContentFingerprint,
  buildAigcBlockMarks,
  isAigcReportCurrent,
} from '../src/shared/aigc.js'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

function createSettings(): { dir: string; settings: SettingsStore } {
  const dir = mkdtempSync(join(tmpdir(), 'media-station-aigc-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const settings = new SettingsStore(join(dir, 'settings.json'), {
    draftsDir: join(dir, 'drafts'),
    dbsSkillsDir: join(dir, 'skills'),
    extraAssetDirs: [],
  })
  return { dir, settings }
}

function zhuqueResponse(text: string, first: string, second: string): Response {
  const firstStart = text.indexOf(first)
  const secondStart = text.indexOf(second)
  return new Response(JSON.stringify({
    status: 'success',
    softmax_confidence: 0.91,
    ratio_confidence: 0.66,
    labels_ratio: { '0': 0.34, '1': 0.2, '2': 0.46 },
    segment_labels: [
      {
        text: second,
        label: 2,
        conf: 0.72,
        order: 2,
        position: [secondStart, secondStart + second.length],
      },
      {
        text: first,
        label: 0,
        conf: 0.98,
        order: 1,
        position: [firstStart, firstStart + first.length],
      },
    ],
    msg: '',
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

async function startFixture(
  fetchImpl: typeof fetch,
  configure: (settings: SettingsStore) => void = () => {},
): Promise<{
  baseUrl: string
  prefix: string
  rootDir: string
  draftsDir: string
  settings: SettingsStore
}> {
  const rootDir = mkdtempSync(join(tmpdir(), 'media-station-aigc-http-'))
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
  configure(settings)
  const prefix = '/dsh-media-station'
  const articles = new ArticleStore({
    getDraftsDir: () => settings.getRaw().draftsDir,
    getExtraAssetDirs: () => settings.getRaw().extraAssetDirs,
    routePrefix: prefix,
  })
  const handler = createRequestHandler({
    prefix,
    articles,
    aigc: new AigcDetectionService(settings, fetchImpl),
    topics: new TopicStore({ getTopicsDir: () => join(rootDir, '30_Outputs', 'topics') }),
    styles: new StyleStore(() => settings.getRaw().vaultDir, prefix),
    settings,
    skills: new DbsSkillLoader(() => settings.getRaw().dbsSkillsDir),
    imageGen: new ImageGenService(settings),
    bindings: new SessionBindingStore(join(rootDir, 'ai-sessions.json')),
    getHomeRoot: () => rootDir,
    resolveSessionCwd: () => rootDir,
    trustedHosts: () => undefined,
    logger: { warn: () => {}, info: () => {} },
  })
  const server = createServer((request, response) => { void handler(request, response) })
  await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Failed to bind server')
  cleanups.push(async () => { await new Promise<void>((resolvePromise) => server.close(() => resolvePromise())) })
  cleanups.push(() => rmSync(rootDir, { recursive: true, force: true }))
  return { baseUrl: `http://127.0.0.1:${address.port}`, prefix, rootDir, draftsDir, settings }
}

describe('AigcDetectionService', () => {
  it('calls zhuque-text with bearer auth and paragraph mode, then normalizes risk-first segments', async () => {
    const { settings } = createSettings()
    settings.update({
      aigc: { baseUrl: 'https://gateway.example', apiKey: 'test-key' },
    })
    const first = '第一段是人工写的。'
    const second = '第二段像是由模型生成的完整长句。'
    const text = `${first}\n\n${second}`
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe('https://gateway.example/v1/providers/zhuque-text/classify')
      const headers = init?.headers as Record<string, string>
      expect(headers.Authorization).toBe('Bearer test-key')
      expect(headers['Content-Type']).toBe('application/json')
      const body = JSON.parse(String(init?.body)) as { text: string; is_merge: boolean }
      expect(body).toEqual({ text, is_merge: false })
      return zhuqueResponse(body.text, first, second)
    })
    const service = new AigcDetectionService(settings, mockFetch as unknown as typeof fetch)

    const report = await service.detect(text)

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(report.provider).toBe('zhuque-text')
    expect(report.softmaxConfidence).toBe(0.91)
    expect(report.ratioConfidence).toBe(0.66)
    expect(report.labelsRatio).toEqual({ human: 0.34, ai: 0.2, suspectedAi: 0.46 })
    expect(report.contentFingerprint).toBe(aigcContentFingerprint(text))
    expect(report.segments.map((segment) => segment.order)).toEqual([1, 2])
    expect(report.segments[0]).toMatchObject({
      text: first,
      label: 0,
      confidence: 0.98,
      start: 0,
      end: first.length,
    })
    expect(report.segments[1]).toMatchObject({
      text: second,
      label: 2,
      confidence: 0.72,
      start: text.indexOf(second),
      end: text.length,
    })
  })

  it('recovers from mismatched offsets by locating returned text in order', async () => {
    const { settings } = createSettings()
    settings.update({
      aigc: { baseUrl: 'https://gateway.example', apiKey: 'test-key' },
    })
    const first = '开头一句话。'
    const second = '中段像是 AI 写的。'
    const text = `${first}\n\n${second}`
    const mockFetch = vi.fn(async () => new Response(JSON.stringify({
      status: 'success',
      softmax_confidence: 0.8,
      ratio_confidence: 0.5,
      labels_ratio: { '0': 0.5, '2': 0.5 },
      segment_labels: [
        { text: first, label: 0, conf: 0.99, order: 1, position: [0, 2] },
        { text: second, label: 2, conf: 0.8, order: 2, position: [0, 2] },
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const service = new AigcDetectionService(settings, mockFetch as unknown as typeof fetch)

    const report = await service.detect(text)

    expect(report.segments[0]).toMatchObject({ start: 0, end: first.length })
    expect(report.segments[1]).toMatchObject({
      start: text.indexOf(second),
      end: text.length,
    })
  })

  it('explains missing credentials and timeout failures', async () => {
    const { settings } = createSettings()
    const noKey = new AigcDetectionService(settings)
    await expect(noKey.detect('正文')).rejects.toMatchObject({ code: 'AIGC_NOT_CONFIGURED' })

    settings.update({
      aigc: { baseUrl: 'https://gateway.example', apiKey: 'test-key' },
    })
    const timeoutFetch = vi.fn(async () => {
      const error = new Error('request timed out')
      error.name = 'TimeoutError'
      throw error
    })
    const timeout = new AigcDetectionService(settings, timeoutFetch as unknown as typeof fetch)
    await expect(timeout.detect('正文')).rejects.toMatchObject({ code: 'AIGC_TIMEOUT' })
  })
})

describe('AIGC report mapping', () => {
  it('marks only AI and suspected-AI paragraphs and invalidates stale reports', async () => {
    const { settings } = createSettings()
    settings.update({
      aigc: { baseUrl: 'https://gateway.example', apiKey: 'test-key' },
    })
    const first = '第一段是人工写的。'
    const second = '第二段含有明显的生成腔调。'
    const third = '第三段仍然回到人的表达。'
    const text = `${first}\n\n${second}\n\n${third}`
    const mockFetch = vi.fn(async () => new Response(JSON.stringify({
      status: 'success',
      softmax_confidence: 0.88,
      ratio_confidence: 0.4,
      labels_ratio: { '0': 0.6, '2': 0.4 },
      segment_labels: [
        { text: first, label: 0, conf: 0.96, order: 1, position: [0, first.length] },
        { text: second, label: 2, conf: 0.88, order: 2, position: [text.indexOf(second), text.indexOf(second) + second.length] },
        { text: third, label: 0, conf: 0.9, order: 3, position: [text.indexOf(third), text.length] },
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const report = await new AigcDetectionService(settings, mockFetch as unknown as typeof fetch).detect(text)

    const marks = buildAigcBlockMarks(text, report)
    expect(marks).toHaveLength(1)
    expect(marks[0]).toMatchObject({ blockIndex: 1, label: 2, confidence: 0.88 })
    expect(isAigcReportCurrent(text, report)).toBe(true)
    expect(buildAigcBlockMarks(`${text}改一个字`, report)).toEqual([])
  })
})

describe('AIGC HTTP route', () => {
  it('detects the saved draft, persists the report, and returns the updated article', async () => {
    const draftText = '开头是人工的话。\n\n这一段像是 AI 写的。'
    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { text: string }
      const aiText = '这一段像是 AI 写的。'
      return new Response(JSON.stringify({
        status: 'success',
        softmax_confidence: 0.93,
        ratio_confidence: 0.55,
        labels_ratio: { '0': 0.45, '2': 0.55 },
        segment_labels: [
          { text: '开头是人工的话。', label: 0, conf: 0.97, order: 1, position: [0, 8] },
          {
            text: aiText,
            label: 2,
            conf: 0.93,
            order: 2,
            position: [body.text.indexOf(aiText), body.text.indexOf(aiText) + aiText.length],
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const fixture = await startFixture(mockFetch as unknown as typeof fetch, (settings) => {
      settings.update({
        aigc: { baseUrl: 'https://gateway.example', apiKey: 'test-key' },
      })
    })
    const created = await fetch(`${fixture.baseUrl}${fixture.prefix}/api/articles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'AIGC 检测', content: draftText }),
    }).then(async (response) => await response.json() as ArticleDetail)
    expect(created.content).toBe(draftText)

    const response = await fetch(
      `${fixture.baseUrl}${fixture.prefix}/api/articles/${encodeURIComponent(created.summary.slug)}/aigc/detect`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    )
    const updated = await response.json() as ArticleDetail

    expect(response.status).toBe(200)
    expect(updated.latestAigcCheck?.segments).toHaveLength(2)
    expect(updated.latestAigcCheck?.segments[1]).toMatchObject({
      label: 2,
      confidence: 0.93,
      text: '这一段像是 AI 写的。',
    })
    expect(updated.content).toBe(draftText)
    const reportPath = join(fixture.draftsDir, created.summary.slug, 'checks', 'aigc-check.json')
    expect(existsSync(reportPath)).toBe(true)
    expect((JSON.parse(readFileSync(reportPath, 'utf8')) as { segments: unknown[] }).segments).toHaveLength(2)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('returns a clear error when no API key is configured', async () => {
    const fixture = await startFixture(fetch)
    const created = await fetch(`${fixture.baseUrl}${fixture.prefix}/api/articles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '未配置密钥' }),
    }).then(async (response) => await response.json() as ArticleDetail)

    const response = await fetch(
      `${fixture.baseUrl}${fixture.prefix}/api/articles/${encodeURIComponent(created.summary.slug)}/aigc/detect`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    )
    const body = await response.json() as { code: string }

    expect(response.status).toBe(400)
    expect(body.code).toBe('AIGC_NOT_CONFIGURED')
  })
})
