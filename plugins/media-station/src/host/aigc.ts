import { randomUUID } from 'node:crypto'
import type {
  AigcDetectionReport,
  AigcLabel,
  AigcLabelsRatio,
  AigcSegment,
} from '../shared/api.js'
import { aigcContentFingerprint } from '../shared/aigc.js'
import { MediaStationError } from './errors.js'
import type { SettingsStore } from './settings.js'

export type FetchFn = typeof fetch

const AIGC_TIMEOUT_MS = 45_000
const DEFAULT_AIGC_BASE_URL = 'https://ai-gateway.edgeone.link'
const TEXT_DETECT_PATH = '/v1/providers/zhuque-text/classify'

interface RawSegment {
  text?: unknown
  label?: unknown
  conf?: unknown
  order?: unknown
  position?: unknown
}

interface RawResponse {
  status?: unknown
  softmax_confidence?: unknown
  ratio_confidence?: unknown
  labels_ratio?: unknown
  segment_labels?: unknown
  msg?: unknown
  message?: unknown
}

function unitNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

function parseLabel(value: unknown): AigcLabel | null {
  const numeric = typeof value === 'string' ? Number(value) : value
  if (numeric === 0 || numeric === 1 || numeric === 2) return numeric
  return null
}

function parsePosition(value: unknown): [number, number] | null {
  if (!Array.isArray(value) || value.length < 2) return null
  const start = value[0]
  const end = value[1]
  if (
    typeof start !== 'number'
    || typeof end !== 'number'
    || !Number.isFinite(start)
    || !Number.isFinite(end)
    || start < 0
    || end <= start
  ) {
    return null
  }
  return [Math.floor(start), Math.floor(end)]
}

function locateSegment(
  text: string,
  segmentText: string,
  rawStart: number | null,
  rawEnd: number | null,
  cursor: number,
): { start: number | null; end: number | null; cursor: number } {
  if (rawStart !== null && rawEnd !== null) {
    const start = Math.min(text.length, rawStart)
    const end = Math.min(text.length, rawEnd)
    const slice = text.slice(start, end)
    if (segmentText === '' || slice === segmentText || slice.trim() === segmentText.trim()) {
      return { start, end, cursor: Math.max(cursor, end) }
    }
  }
  if (segmentText.trim() !== '') {
    const needle = segmentText.trim()
    let found = text.indexOf(needle, cursor)
    if (found < 0) found = text.indexOf(needle)
    if (found >= 0) {
      const end = found + needle.length
      return { start: found, end, cursor: Math.max(cursor, end) }
    }
  }
  if (rawStart !== null && rawEnd !== null) {
    const start = Math.min(text.length, rawStart)
    const end = Math.min(text.length, rawEnd)
    return { start, end, cursor: Math.max(cursor, end) }
  }
  return { start: null, end: null, cursor }
}

function normalizeSegments(value: unknown, text: string): AigcSegment[] {
  if (!Array.isArray(value)) return []
  const rawSegments = value
    .filter((item): item is RawSegment => item !== null && typeof item === 'object')
    .map((item, index) => ({ item, index }))
    .sort((left, right) => {
      const leftOrder = typeof left.item.order === 'number' ? left.item.order : left.index + 1
      const rightOrder = typeof right.item.order === 'number' ? right.item.order : right.index + 1
      return leftOrder - rightOrder
    })

  const segments: AigcSegment[] = []
  let cursor = 0
  for (const { item, index } of rawSegments) {
    const label = parseLabel(item.label)
    if (label === null) continue
    const position = parsePosition(item.position)
    const segmentText = typeof item.text === 'string' ? item.text : ''
    const located = locateSegment(text, segmentText, position?.[0] ?? null, position?.[1] ?? null, cursor)
    cursor = located.cursor
    const resolvedText = segmentText !== ''
      ? segmentText
      : (located.start !== null && located.end !== null ? text.slice(located.start, located.end) : '')
    const order = typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : index + 1
    segments.push({
      text: resolvedText,
      label,
      confidence: unitNumber(item.conf),
      order,
      start: located.start,
      end: located.end,
    })
  }
  return segments
}

function normalizeLabelsRatio(value: unknown): AigcLabelsRatio {
  const source = value !== null && typeof value === 'object'
    ? value as Record<string, unknown>
    : {}
  return {
    human: unitNumber(source['0']),
    ai: unitNumber(source['1']),
    suspectedAi: unitNumber(source['2']),
  }
}

function upstreamMessage(raw: RawResponse | null, fallback: string): string {
  if (raw) {
    if (typeof raw.msg === 'string' && raw.msg.trim() !== '') return raw.msg.trim()
    if (typeof raw.message === 'string' && raw.message.trim() !== '') return raw.message.trim()
  }
  return fallback
}

function buildEndpoint(baseUrl: string): string {
  const raw = baseUrl.trim() === '' ? DEFAULT_AIGC_BASE_URL : baseUrl.trim()
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new MediaStationError(400, 'AIGC_INVALID_BASE_URL', '朱雀检测网关地址无效，请在工作台设置中检查 Base URL')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new MediaStationError(400, 'AIGC_INVALID_BASE_URL', '朱雀检测网关地址必须使用 http 或 https')
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new MediaStationError(400, 'AIGC_INVALID_BASE_URL', '朱雀检测网关地址不能包含查询参数或锚点')
  }
  return `${raw.replace(/\/+$/, '')}${TEXT_DETECT_PATH}`
}

export class AigcDetectionService {
  private readonly settings: SettingsStore
  private readonly fetchImpl: FetchFn
  private readonly timeoutMs: number

  constructor(settings: SettingsStore, fetchImpl: FetchFn = fetch, timeoutMs = AIGC_TIMEOUT_MS) {
    this.settings = settings
    this.fetchImpl = fetchImpl
    this.timeoutMs = timeoutMs
  }

  async detect(text: string): Promise<AigcDetectionReport> {
    if (text.trim() === '') {
      throw new MediaStationError(400, 'EMPTY_DRAFT', '底稿内容为空，无法进行 AIGC 检测')
    }
    const apiKey = this.settings.resolveAigcApiKey()
    if (!apiKey) {
      throw new MediaStationError(400, 'AIGC_NOT_CONFIGURED', '尚未配置腾讯云 EdgeOne Makers API Key')
    }
    const endpoint = buildEndpoint(this.settings.getRaw().aigc.baseUrl)

    let response: Response
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text, is_merge: false }),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        throw new MediaStationError(504, 'AIGC_TIMEOUT', '朱雀文本检测超时，请稍后重试')
      }
      const message = error instanceof Error ? error.message : String(error)
      throw new MediaStationError(502, 'AIGC_UPSTREAM_ERROR', `朱雀文本检测连接失败：${message}`)
    }

    const responseText = await response.text().catch(() => '')
    let parsed: RawResponse | null = null
    try {
      const value = responseText === '' ? null : JSON.parse(responseText) as unknown
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        parsed = value as RawResponse
      }
    } catch {
      parsed = null
    }

    if (!response.ok) {
      const detail = upstreamMessage(parsed, responseText.slice(0, 240))
      if (response.status === 401 || response.status === 403) {
        throw new MediaStationError(502, 'AIGC_AUTH_FAILED', `朱雀文本检测鉴权失败，请检查 API Key 与网关地址：${detail}`)
      }
      if (response.status === 429) {
        throw new MediaStationError(429, 'AIGC_RATE_LIMITED', '朱雀文本检测触发限流，请稍后重试')
      }
      throw new MediaStationError(502, 'AIGC_UPSTREAM_ERROR', `朱雀文本检测服务失败（${response.status}）：${detail}`)
    }

    if (!parsed) {
      throw new MediaStationError(502, 'AIGC_INVALID_RESPONSE', '朱雀文本检测返回了无法解析的响应')
    }
    if (parsed.status !== 'success') {
      throw new MediaStationError(
        502,
        'AIGC_FAILED',
        `朱雀文本检测失败：${upstreamMessage(parsed, '未知错误')}`,
      )
    }

    return {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      provider: 'zhuque-text',
      contentFingerprint: aigcContentFingerprint(text),
      softmaxConfidence: unitNumber(parsed.softmax_confidence),
      ratioConfidence: unitNumber(parsed.ratio_confidence),
      labelsRatio: normalizeLabelsRatio(parsed.labels_ratio),
      segments: normalizeSegments(parsed.segment_labels, text),
    }
  }
}
