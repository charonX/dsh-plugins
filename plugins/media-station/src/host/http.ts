import { createReadStream, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, resolve } from 'node:path'
import type {
  AnalyticsCommentFilter,
  AnalyticsImportRequest,
  AnalyticsPlatformFilter,
  AnalyticsRange,
  AnalyticsSessionInfo,
  AnalyticsSyncConfigPatch,
  ApiErrorBody,
  AspectRatio,
  MediaStationSettingsPatch,
  PlatformId,
  SnapshotSource,
  TopicStatus,
} from '../shared/api.js'
import { renderCards } from '../styles/cardsRender.js'
import { validateCards } from '../styles/cardsValidate.js'
import type { StyleStore } from '../styles/styleStore.js'
import { validateWechatHtml } from '../styles/wechatValidate.js'
import type { AnalyticsStore } from './analyticsStore.js'
import type { AigcDetectionService } from './aigc.js'
import type { ArticleStore } from './articles.js'
import { MediaStationError } from './errors.js'
import type { ImageGenService } from './images.js'
import type { SessionBindingStore } from './sessionBinding.js'
import { getArticleSessionInfo } from './sessionInfo.js'
import type { SettingsStore } from './settings.js'
import type { DbsSkillLoader } from './skills.js'
import { renderTopicSeed, type TopicStore } from './topics.js'
import type { VaultService } from './vaultService.js'
import type { WechatSyncService } from './wechatMpSync.js'
import type { XiaohongshuSyncService } from './xiaohongshuSync.js'

export interface HttpDeps {
  readonly prefix: string
  readonly articles: ArticleStore
  readonly topics: TopicStore
  readonly analytics?: AnalyticsStore
  readonly aigc?: AigcDetectionService
  readonly wechatSync?: WechatSyncService
  readonly xiaohongshuSync?: XiaohongshuSyncService
  readonly vault?: VaultService
  readonly styles?: StyleStore
  readonly settings: SettingsStore
  readonly skills: DbsSkillLoader
  readonly imageGen: ImageGenService
  readonly bindings: SessionBindingStore
  readonly getHomeRoot: () => string | null
  readonly resolveSessionCwd: (sessionId: string) => string | null
  readonly trustedHosts: () => readonly string[] | undefined
  readonly logger: { warn: (message: string) => void; info: (message: string) => void }
}

const MAX_JSON_BYTES = 12 * 1024 * 1024
const VALID_RATIOS = new Set<AspectRatio>(['21:9', '1:1', '3:4', '16:9'])
const VALID_SNAPSHOT_SOURCES = new Set<SnapshotSource>(['manual', 'selection-rewrite', 'skill', 'agent', 'rollback', 'migrate'])

function mimeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.gif':
      return 'image/gif'
    case '.svg':
      return 'image/svg+xml'
    case '.html':
    case '.htm':
      return 'text/html; charset=utf-8'
    default:
      return 'application/octet-stream'
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  response.end(payload)
}

function sendError(response: ServerResponse, error: MediaStationError): void {
  const body: ApiErrorBody = { code: error.code, message: error.message }
  sendJson(response, error.status, body)
}

function matchSegments(pathname: string, prefix: string): string[] | undefined {
  const cleanPrefix = prefix.replace(/\/+$/, '')
  if (pathname !== cleanPrefix && !pathname.startsWith(`${cleanPrefix}/`)) {
    return undefined
  }
  const rest = pathname.slice(cleanPrefix.length)
  try {
    return rest
      .split('/')
      .filter((s) => s !== '')
      .map((s) => decodeURIComponent(s))
  } catch {
    throw new MediaStationError(400, 'INVALID_URI', 'Malformed URI encoding')
  }
}

function isLoopbackAuthority(host: string): boolean {
  const lower = host.toLowerCase()
  const name = lower.startsWith('[') ? lower.slice(0, lower.indexOf(']') + 1) : lower.split(':')[0]
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]'
}

function parseAuthority(value: string): URL | null {
  try {
    const url = new URL(`http://${value}`)
    const canonical = url.port === '' ? url.hostname : `${url.hostname}:${url.port}`
    return canonical === value.toLowerCase() ? url : null
  } catch {
    return null
  }
}

function isTrustedAuthority(host: string, trustedHosts: readonly string[]): boolean {
  const hostUrl = parseAuthority(host)
  if (hostUrl === null) return false
  return trustedHosts.some((entry) => {
    const entryUrl = parseAuthority(entry)
    if (entryUrl === null) return false
    return entryUrl.port === '' ? entryUrl.hostname === hostUrl.hostname : entryUrl.host === hostUrl.host
  })
}

export function isTrustedRequest(request: IncomingMessage, trustedHosts?: readonly string[]): boolean {
  const host = request.headers.host
  if (host !== undefined && !isLoopbackAuthority(host) && !isTrustedAuthority(host, trustedHosts ?? [])) {
    return false
  }
  if (request.headers['sec-fetch-site'] === 'cross-site') {
    return false
  }
  const origin = request.headers.origin
  if (origin === undefined) return true
  try {
    const originUrl = new URL(origin)
    return originUrl.host === host
  } catch {
    return false
  }
}

async function readJsonObject(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    total += buf.length
    if (total > MAX_JSON_BYTES) {
      throw new MediaStationError(413, 'BODY_TOO_LARGE', 'Request payload exceeds limit')
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new MediaStationError(400, 'INVALID_JSON', 'Request body is not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new MediaStationError(400, 'INVALID_JSON', 'Request body must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

function optString(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new MediaStationError(400, 'INVALID_FIELD', `"${key}" must be a string`)
  }
  return value
}

function reqString(obj: Record<string, unknown>, key: string): string {
  const value = optString(obj, key)
  if (value === undefined) {
    throw new MediaStationError(400, 'MISSING_FIELD', `"${key}" is required`)
  }
  return value
}

function optNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const value = obj[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new MediaStationError(400, 'INVALID_FIELD', `"${key}" must be a finite number`)
  }
  return value
}

function optBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const value = obj[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    throw new MediaStationError(400, 'INVALID_FIELD', `"${key}" must be a boolean`)
  }
  return value
}

function optStringArray(obj: Record<string, unknown>, key: string): string[] | undefined {
  const value = obj[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new MediaStationError(400, 'INVALID_FIELD', `"${key}" must be an array of strings`)
  }
  return value as string[]
}

function requireMethod(actual: string, allowed: readonly string[]): void {
  if (!allowed.includes(actual)) {
    throw new MediaStationError(405, 'METHOD_NOT_ALLOWED', `Method ${actual} not allowed`)
  }
}

function streamImageFile(response: ServerResponse, filePath: string, method: string): void {
  const st = statSync(filePath)
  response.writeHead(200, {
    'Content-Type': mimeForExt(extname(filePath)),
    'Content-Length': String(st.size),
    'Cache-Control': 'no-cache',
  })
  if (method === 'HEAD') {
    response.end()
    return
  }
  const stream = createReadStream(filePath)
  const cleanup = (): void => {
    if (!stream.destroyed) stream.destroy()
  }
  response.on('close', cleanup)
  stream.on('error', () => {
    if (!response.headersSent) {
      sendError(response, new MediaStationError(500, 'STREAM_ERROR', 'Failed to read image asset'))
    } else if (!response.writableEnded) {
      response.end()
    }
  })
  stream.pipe(response)
}

export function createRequestHandler(
  deps: HttpDeps,
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  return async (request, response) => {
    const abortController = new AbortController()
    const onClose = (): void => {
      if (!response.writableEnded) {
        abortController.abort()
      }
    }
    response.on('close', onClose)
    try {
      const url = new URL(request.url ?? '/', 'http://localhost')
      const segments = matchSegments(url.pathname, deps.prefix)
      if (!segments) {
        sendError(response, new MediaStationError(404, 'NOT_FOUND', 'Unknown media-station route'))
        return
      }
      const method = request.method ?? 'GET'
      if (method !== 'GET' && method !== 'HEAD' && !isTrustedRequest(request, deps.trustedHosts())) {
        sendError(response, new MediaStationError(403, 'UNTRUSTED_REQUEST', 'Cross-origin request rejected'))
        return
      }
      await dispatch(deps, request, response, method, segments, url.searchParams, abortController.signal)
    } catch (error) {
      if (response.headersSent) {
        if (!response.writableEnded) response.end()
        return
      }
      if (error instanceof MediaStationError) {
        sendError(response, error)
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      deps.logger.warn(`media-station: unhandled error: ${message}`)
      sendError(response, new MediaStationError(500, 'INTERNAL_ERROR', message))
    } finally {
      response.off('close', onClose)
    }
  }
}

async function dispatch(
  deps: HttpDeps,
  request: IncomingMessage,
  response: ServerResponse,
  method: string,
  segments: readonly string[],
  searchParams: URLSearchParams,
  signal: AbortSignal,
): Promise<void> {
  const [root, res, id, sub, item, extra] = segments
  if (root !== 'api') {
    throw new MediaStationError(404, 'NOT_FOUND', 'Unknown media-station route')
  }

  if (res === 'bootstrap' && segments.length === 2) {
    requireMethod(method, ['GET', 'HEAD'])
    sendJson(response, 200, {
      articles: deps.articles.listArticles(),
      skills: deps.skills.listSkills(),
      settings: deps.settings.toView(),
      styles: deps.styles?.listStyles() ?? [],
    })
    return
  }

  if (res === 'styles') {
    if (segments.length === 2) {
      requireMethod(method, ['GET', 'HEAD'])
      sendJson(response, 200, { styles: deps.styles?.listStyles() ?? [] })
      return
    }
    if (id && sub === 'preview' && (item === 'wechat' || item === 'cards') && segments.length === 5) {
      requireMethod(method, ['GET', 'HEAD'])
      if (!deps.styles) {
        throw new MediaStationError(404, 'PREVIEW_NOT_FOUND', 'Styles store is not configured')
      }
      const previewPath = deps.styles.resolvePreviewPath(id, item)
      streamImageFile(response, previewPath, method)
      return
    }
  }

  if (res === 'settings' && segments.length === 2) {
    if (method === 'GET' || method === 'HEAD') {
      sendJson(response, 200, deps.settings.toView())
      return
    }
    requireMethod(method, ['PUT', 'PATCH'])
    const patch = (await readJsonObject(request)) as MediaStationSettingsPatch
    deps.settings.update(patch)
    sendJson(response, 200, {
      settings: deps.settings.toView(),
      articles: deps.articles.listArticles(),
      skills: deps.skills.listSkills(),
    })
    return
  }

  if (res === 'extra-assets' && id && segments.length === 3) {
    requireMethod(method, ['GET', 'HEAD'])
    const filePath = deps.articles.resolveExtraAssetPath(id)
    streamImageFile(response, filePath, method)
    return
  }

  if (res === 'topics') {
    if (segments.length === 2) {
      if (method === 'GET' || method === 'HEAD') {
        sendJson(response, 200, { topics: deps.topics.listTopics() })
        return
      }
      requireMethod(method, ['POST'])
      const body = await readJsonObject(request)
      const created = deps.topics.createTopic({
        title: reqString(body, 'title'),
        status: optString(body, 'status') as TopicStatus | undefined,
        source: optString(body, 'source'),
        angle: optString(body, 'angle'),
        audience: optString(body, 'audience'),
        tags: optStringArray(body, 'tags'),
        body: optString(body, 'body'),
      })
      sendJson(response, 201, created)
      return
    }

    if (!id) {
      throw new MediaStationError(404, 'NOT_FOUND', 'Missing topic id')
    }

    if (segments.length === 3) {
      if (method === 'GET' || method === 'HEAD') {
        sendJson(response, 200, deps.topics.getTopic(id))
        return
      }
      if (method === 'DELETE') {
        deps.topics.deleteTopic(id)
        sendJson(response, 200, { ok: true })
        return
      }
      requireMethod(method, ['PUT'])
      const body = await readJsonObject(request)
      const status = optString(body, 'status')
      const updated = deps.topics.updateTopic(id, {
        title: optString(body, 'title'),
        status: status as TopicStatus | undefined,
        source: optString(body, 'source'),
        angle: optString(body, 'angle'),
        audience: optString(body, 'audience'),
        tags: optStringArray(body, 'tags'),
        body: optString(body, 'body'),
      })
      sendJson(response, 200, updated)
      return
    }

    if (sub === 'promote' && segments.length === 4) {
      requireMethod(method, ['POST'])
      const topic = deps.topics.getTopic(id)
      if (topic.articleSlug !== null) {
        try {
          const article = deps.articles.getArticle(topic.articleSlug)
          sendJson(response, 200, { topic, article })
          return
        } catch (error) {
          if (!(error instanceof MediaStationError) || error.code !== 'ARTICLE_NOT_FOUND') {
            throw error
          }
        }
      }
      const article = deps.articles.createArticle(topic.title, renderTopicSeed(topic))
      const updated = deps.topics.markDrafted(id, article.summary.slug)
      sendJson(response, 201, { topic: updated, article })
      return
    }
  }

  if (res === 'vault') {
    if (!deps.vault) {
      throw new MediaStationError(503, 'VAULT_NOT_CONFIGURED', 'Vault service is not configured')
    }
    const vault = deps.vault

    if (id === 'overview' && segments.length === 3) {
      requireMethod(method, ['GET', 'HEAD'])
      sendJson(response, 200, vault.getOverview())
      return
    }

    if (id === 'doc' && segments.length === 3) {
      if (method === 'GET' || method === 'HEAD') {
        const relPath = searchParams.get('path') ?? ''
        sendJson(response, 200, vault.getDoc(relPath))
        return
      }
      requireMethod(method, ['PUT'])
      const body = await readJsonObject(request)
      const relPath = reqString(body, 'path')
      const content = reqString(body, 'content')
      sendJson(response, 200, vault.saveDoc(relPath, content))
      return
    }

    if (id === 'asset' && segments.length === 3) {
      requireMethod(method, ['GET', 'HEAD'])
      const dirRel = searchParams.get('dir') ?? ''
      const src = searchParams.get('src') ?? ''
      const filePath = vault.resolveAsset(dirRel, src)
      streamImageFile(response, filePath, method)
      return
    }

    if (id === 'search' && segments.length === 3) {
      requireMethod(method, ['GET', 'HEAD'])
      const q = searchParams.get('q') ?? ''
      const scope = searchParams.get('scope') ?? 'all'
      const rawLimit = searchParams.get('limit')
      const limit = rawLimit !== null && rawLimit !== '' ? Number(rawLimit) : 20
      sendJson(response, 200, vault.search(q, scope, limit))
      return
    }

    if (id === 'assemble' && segments.length === 3) {
      requireMethod(method, ['GET', 'HEAD'])
      const topic = searchParams.get('topic') ?? ''
      const rawLimit = searchParams.get('limit')
      const limit = rawLimit !== null && rawLimit !== '' ? Number(rawLimit) : 24
      sendJson(response, 200, vault.assemble(topic, limit))
      return
    }

    if (id === 'lint' && segments.length === 3) {
      requireMethod(method, ['GET', 'HEAD'])
      sendJson(response, 200, vault.getLintBundle())
      return
    }

    if (id === 'actions' && segments.length === 4) {
      requireMethod(method, ['POST'])
      if (sub === 'sync-index') {
        sendJson(response, 200, vault.syncIndex())
        return
      }
      if (sub === 'write-health-report') {
        sendJson(response, 200, vault.writeHealthReport())
        return
      }
      if (sub === 'triage-inbox') {
        const body = await readJsonObject(request)
        const names = optStringArray(body, 'names')
        const archiveBefore = optString(body, 'archiveBefore')
        const excludeChannels = optStringArray(body, 'excludeChannels')
        const channels = optStringArray(body, 'channels')
        const destSubdir = optString(body, 'destSubdir') as 'articles' | 'clips' | undefined
        const dryRun = optBoolean(body, 'dryRun')
        sendJson(response, 200, vault.triageInbox({
          names,
          archiveBefore,
          excludeChannels,
          channels,
          destSubdir,
          dryRun,
        }))
        return
      }
      if (sub === 'draft-from-doc') {
        const body = await readJsonObject(request)
        const sourcePath = reqString(body, 'sourcePath')
        const title = optString(body, 'title')
        sendJson(response, 201, vault.createDraftFromDoc({ sourcePath, title }))
        return
      }
    }
  }

  if (res === 'articles') {
    if (segments.length === 2) {
      if (method === 'GET' || method === 'HEAD') {
        sendJson(response, 200, { articles: deps.articles.listArticles() })
        return
      }
      requireMethod(method, ['POST'])
      const body = await readJsonObject(request)
      const title = optString(body, 'title') ?? '未命名文章'
      const content = optString(body, 'content')
      const detail = deps.articles.createArticle(title, content)
      sendJson(response, 201, detail)
      return
    }

    if (!id) throw new MediaStationError(404, 'NOT_FOUND', 'Missing article slug')

    if (segments.length === 3) {
      if (method === 'GET' || method === 'HEAD') {
        sendJson(response, 200, deps.articles.getArticle(id))
        return
      }
      requireMethod(method, ['PUT'])
      const body = await readJsonObject(request)
      const content = reqString(body, 'content')
      const snapshotLabel = optString(body, 'snapshotLabel')
      const rawSource = optString(body, 'snapshotSource')
      if (rawSource !== undefined && !VALID_SNAPSHOT_SOURCES.has(rawSource as SnapshotSource)) {
        throw new MediaStationError(400, 'INVALID_FIELD', 'Invalid snapshotSource')
      }
      const updated = deps.articles.saveDraft(id, content, {
        snapshotLabel,
        snapshotSource: rawSource as SnapshotSource | undefined,
      })
      sendJson(response, 200, updated)
      return
    }

    if (sub === 'migrate' && segments.length === 4) {
      requireMethod(method, ['POST'])
      sendJson(response, 200, deps.articles.migrateLegacyFile(id))
      return
    }

    if (sub === 'session' && segments.length === 4) {
      const sessionInfo = () => getArticleSessionInfo(
        { articles: deps.articles, bindings: deps.bindings, styles: deps.styles, getHomeRoot: deps.getHomeRoot },
        id,
      )
      if (method === 'GET' || method === 'HEAD') {
        sendJson(response, 200, sessionInfo())
        return
      }
      if (method === 'PUT') {
        const body = await readJsonObject(request)
        const sessionId = reqString(body, 'sessionId').trim()
        if (sessionId === '') {
          throw new MediaStationError(400, 'INVALID_FIELD', 'sessionId must be a non-empty string')
        }
        if (deps.articles.getBundleDirectory(id) === null) {
          throw new MediaStationError(409, 'ARTICLE_NOT_BUNDLE', '先把单文件底稿转为文章目录，再使用会话')
        }
        const homeRoot = deps.getHomeRoot()
        if (homeRoot === null || homeRoot === '') {
          throw new MediaStationError(503, 'SESSION_CWD_UNAVAILABLE', '无法定位 home-repos 工作区，会话不可用')
        }
        const cwd = deps.resolveSessionCwd(sessionId)
        if (cwd === null) {
          throw new MediaStationError(400, 'SESSION_NOT_FOUND', '会话不存在或尚未激活')
        }
        if (resolve(cwd) !== resolve(homeRoot)) {
          throw new MediaStationError(400, 'SESSION_CWD_MISMATCH', '会话必须位于 home-repos 工作区')
        }
        deps.bindings.bind(id, sessionId)
        sendJson(response, 200, sessionInfo())
        return
      }
      requireMethod(method, ['DELETE'])
      deps.articles.getArticle(id)
      deps.bindings.unbind(id)
      sendJson(response, 200, { ok: true })
      return
    }

    if (sub === 'reconcile' && segments.length === 4) {
      requireMethod(method, ['POST'])
      if (deps.articles.getBundleDirectory(id) === null) {
        throw new MediaStationError(409, 'ARTICLE_NOT_BUNDLE', '先把单文件底稿转为文章目录')
      }
      sendJson(response, 200, deps.articles.reconcileDraft(id))
      return
    }

    if (sub === 'aigc' && item === 'detect' && segments.length === 5) {
      requireMethod(method, ['POST'])
      if (!deps.aigc) {
        throw new MediaStationError(503, 'AIGC_NOT_CONFIGURED', 'AIGC detection service is not configured')
      }
      const bundle = deps.articles.ensureBundleDirectory(id)
      const article = deps.articles.getArticle(bundle.slug)
      const report = await deps.aigc.detect(article.content)
      sendJson(response, 200, deps.articles.saveAigcCheck(bundle.slug, report))
      return
    }

    if (sub === 'snapshots' && segments.length === 4) {
      requireMethod(method, ['POST'])
      const body = await readJsonObject(request)
      const label = optString(body, 'label') ?? '手动快照'
      sendJson(response, 201, deps.articles.createSnapshot(id, label, 'manual'))
      return
    }

    if (sub === 'rollback' && segments.length === 4) {
      requireMethod(method, ['POST'])
      const body = await readJsonObject(request)
      const snapshotId = reqString(body, 'snapshotId')
      sendJson(response, 200, deps.articles.rollbackSnapshot(id, snapshotId))
      return
    }

    if (sub === 'platforms' && segments.length === 4) {
      requireMethod(method, ['POST', 'PUT'])
      const body = await readJsonObject(request)
      const platform = reqString(body, 'platform')
      if (!['wechat', 'xiaohongshu', 'wechat-tuwen'].includes(platform)) {
        throw new MediaStationError(400, 'INVALID_PLATFORM', 'Invalid platform')
      }
      if (method === 'POST') {
        throw new MediaStationError(400, 'PLATFORM_COPY_IN_SESSION', '平台文案与排版请在 AI 会话中生成，再通过 PUT 保存')
      }

      const styleId = optString(body, 'styleId')
      const paletteId = optString(body, 'paletteId')
      const content = reqString(body, 'content')
      const updated = deps.articles.savePlatformOutput(
        id,
        platform as PlatformId,
        content,
        styleId ? { styleId, paletteId } : undefined,
      )
      sendJson(response, 200, updated)
      return
    }

    if (sub === 'publish-prep' && segments.length === 4) {
      requireMethod(method, ['PUT'])
      const body = await readJsonObject(request)
      const channel = reqString(body, 'channel')
      if (channel !== 'wechat' && channel !== 'xiaohongshu' && channel !== 'wechat-tuwen') {
        throw new MediaStationError(400, 'INVALID_PLATFORM', 'Invalid channel')
      }
      const targetChannel = channel === 'wechat-tuwen' ? 'xiaohongshu' : channel
      if (body.confirm === true) {
        const styleId = optString(body, 'styleId')
        const paletteId = optString(body, 'paletteId')
        const styles = deps.styles?.listStyles() ?? []
        const currentPlan = deps.articles.getArticle(id).publishPrep[targetChannel].plan
        const effectiveStyleId = styleId !== undefined && styleId.trim() !== '' ? styleId : (currentPlan?.styleId ?? '')
        const effectivePaletteId = paletteId !== undefined && paletteId.trim() !== ''
          ? paletteId
          : (styleId === undefined ? (currentPlan?.paletteId ?? '') : '')
        if (effectiveStyleId !== '' && styles.length > 0) {
          const style = styles.find((item) => item.id === effectiveStyleId)
          if (style === undefined) {
            throw new MediaStationError(400, 'STYLE_NOT_FOUND', `Style "${effectiveStyleId}" not found`)
          }
          if (targetChannel === 'wechat' ? !style.hasWechat : !style.hasCards) {
            throw new MediaStationError(400, 'STYLE_NOT_SUPPORTED', `Style "${effectiveStyleId}" does not support ${targetChannel}`)
          }
          if (effectivePaletteId !== '' && !style.palettes.some((item) => item.id === effectivePaletteId)) {
            throw new MediaStationError(400, 'PALETTE_NOT_FOUND', `Palette "${effectivePaletteId}" not found in style "${effectiveStyleId}"`)
          }
        }
        const updated = deps.articles.confirmPublishPlan(id, targetChannel, { styleId, paletteId })
        sendJson(response, 200, updated)
        return
      }
      const rawBrief = body.brief
      if (rawBrief === null || typeof rawBrief !== 'object' || Array.isArray(rawBrief)) {
        throw new MediaStationError(400, 'INVALID_FIELD', '"brief" must be an object')
      }
      const brief = rawBrief as Record<string, unknown>
      const updated = deps.articles.savePublishBrief(id, targetChannel, {
        audience: optString(brief, 'audience') ?? '',
        goal: optString(brief, 'goal') ?? '',
        length: optString(brief, 'length') ?? '',
        constraints: optString(brief, 'constraints') ?? '',
      })
      sendJson(response, 200, updated)
      return
    }

    if (sub === 'wechat' && item === 'validate' && segments.length === 5) {
      requireMethod(method, ['POST'])
      const body = await readJsonObject(request)
      const article = deps.articles.getArticle(id)
      const overrideContent = optString(body, 'content')
      const html = overrideContent ?? article.platforms.wechatHtml
      let requireSpanLeaf = true
      const activeStyleId = optString(body, 'styleId') ?? article.platforms.wechatMeta?.styleId
      if (activeStyleId && deps.styles) {
        try {
          const pack = deps.styles.getStylePack(activeStyleId)
          if (pack.targets.wechat) requireSpanLeaf = pack.targets.wechat.requireSpanLeaf
        } catch (err) {
          console.warn(`[media-station] style lookup skipped during wechat/validate (${activeStyleId}):`, err)
        }
      }
      const validation = validateWechatHtml(html, { requireSpanLeaf })
      if (overrideContent === undefined && validation.ok) {
        deps.articles.recordWechatValidated(id)
      }
      sendJson(response, 200, validation)
      return
    }

    if (sub === 'cards' && item) {
      if (extra === 'output' && segments.length === 7) {
        requireMethod(method, ['GET', 'HEAD'])
        const filename = segments[6] ?? ''
        const filePath = deps.articles.resolveCardOutputImagePath(id, item, filename)
        streamImageFile(response, filePath, method)
        return
      }

      if (extra === 'apply-cover' && segments.length === 6) {
        requireMethod(method, ['POST'])
        const body = await readJsonObject(request)
        const filename = reqString(body, 'filename')
        const { asset, slug } = deps.articles.promoteCardImageAsCover(id, item, filename)
        sendJson(response, 200, { asset, article: deps.articles.getArticle(slug) })
        return
      }

      if ((extra === 'render' || extra === 'retheme') && segments.length === 6) {
        requireMethod(method, ['POST'])
        const body = await readJsonObject(request)
        const deckDir = deps.articles.getCardDeckDirectory(id, item)
        const article = deps.articles.getArticle(id)
        const existingMeta = article.cards[item as keyof typeof article.cards]?.meta
        const styleId = optString(body, 'styleId') ?? existingMeta?.styleId
        const paletteId = extra === 'retheme' ? reqString(body, 'paletteId') : optString(body, 'paletteId')
        const only = optStringArray(body, 'only')
        const stylePack = styleId && deps.styles ? deps.styles.getStylePack(styleId) : undefined

        const rendered = await renderCards({
          targetPath: deckDir,
          only,
          theme: paletteId,
          stylePack,
          updateHtml: extra === 'retheme' || Boolean(paletteId),
        })
        if (styleId || paletteId) {
          deps.articles.writeCardMeta(id, item, {
            styleId: styleId ?? existingMeta?.styleId ?? '',
            paletteId: paletteId ?? existingMeta?.paletteId ?? '',
          })
        }
        sendJson(response, 200, {
          ok: rendered.ok,
          themeApplied: rendered.themeApplied,
          problems: rendered.problems,
          article: deps.articles.getArticle(id),
        })
        return
      }

      if (extra === 'validate' && segments.length === 6) {
        requireMethod(method, ['POST'])
        const body = await readJsonObject(request)
        const deckDir = deps.articles.getCardDeckDirectory(id, item, { createIfMissing: false })
        const article = deps.articles.getArticle(id)
        const existingMeta = article.cards[item as keyof typeof article.cards]?.meta
        const styleId = optString(body, 'styleId') ?? existingMeta?.styleId
        let stylePack
        if (styleId && deps.styles) {
          try {
            stylePack = deps.styles.getStylePack(styleId)
          } catch (err) {
            console.warn(`[media-station] style lookup skipped during cards/validate (${styleId}):`, err)
          }
        }
        const result = await validateCards({ targetPath: deckDir, stylePack })
        sendJson(response, 200, result)
        return
      }
    }

    if (sub === 'assets') {
      if (segments.length === 4) {
        requireMethod(method, ['POST'])
        const body = await readJsonObject(request)
        const action = optString(body, 'action') ?? 'upload'

        if (action === 'import') {
          const extraId = reqString(body, 'extraId')
          const { asset, slug } = deps.articles.importExtraAsset(id, extraId)
          sendJson(response, 201, { asset, article: deps.articles.getArticle(slug) })
          return
        }

        if (action === 'generate') {
          const prompt = reqString(body, 'prompt')
          const rawRatio = optString(body, 'aspectRatio')
          if (rawRatio !== undefined && !VALID_RATIOS.has(rawRatio as AspectRatio)) {
            throw new MediaStationError(400, 'INVALID_ASPECT_RATIO', 'Invalid aspectRatio')
          }
          const ratio = (rawRatio as AspectRatio | undefined) ?? deps.settings.getRaw().imageGen.defaultAspectRatio
          const result = await deps.imageGen.generate({
            prompt,
            aspectRatio: ratio,
            signal,
          })
          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
          const filename = `gen-${ratio.replace(':', 'x')}-${stamp}${result.extension}`
          const { asset, slug } = deps.articles.saveAssetBuffer(id, filename, result.buffer)
          sendJson(response, 201, { asset, article: deps.articles.getArticle(slug) })
          return
        }

        if (action !== 'upload') {
          throw new MediaStationError(400, 'INVALID_ACTION', `Unknown asset action "${action}"`)
        }

        const filename = reqString(body, 'filename')
        const dataBase64 = reqString(body, 'dataBase64')
        const cleanedB64 = dataBase64.replace(/^data:[^;]+;base64,/, '')
        const buffer = Buffer.from(cleanedB64, 'base64')
        const { asset, slug } = deps.articles.saveAssetBuffer(id, filename, buffer)
        sendJson(response, 201, { asset, article: deps.articles.getArticle(slug) })
        return
      }

      if (item && segments.length === 5) {
        if (method === 'GET' || method === 'HEAD') {
          const filePath = deps.articles.resolveArticleAssetPath(id, item)
          streamImageFile(response, filePath, method)
          return
        }
        requireMethod(method, ['DELETE'])
        deps.articles.deleteAsset(id, item)
        sendJson(response, 200, { article: deps.articles.getArticle(id) })
        return
      }
    }
  }

  if (res === 'analytics') {
    await dispatchAnalytics(deps, request, response, method, segments, searchParams)
    return
  }

  throw new MediaStationError(404, 'NOT_FOUND', `Unknown media-station endpoint: ${segments.join('/')}`)
}

function getAnalyticsSessionInfo(deps: HttpDeps): AnalyticsSessionInfo {
  const homeRoot = deps.getHomeRoot()
  if (homeRoot === null || homeRoot === '') {
    throw new MediaStationError(503, 'SESSION_CWD_UNAVAILABLE', '无法定位 home-repos 工作区，会话不可用')
  }
  return {
    scope: 'analytics',
    title: '复盘数据分析助手',
    sessionId: deps.bindings.getScope('analytics')?.sessionId ?? null,
    cwd: homeRoot,
    reviewsDir: '30_Outputs/reviews',
  }
}

const VALID_ANALYTICS_PLATFORMS = new Set<string>(['all', 'wechat', 'xiaohongshu', 'wechat-tuwen'])
const VALID_ANALYTICS_RANGES = new Set<string>(['7d', '30d', 'all'])
const VALID_COMMENT_CLUSTERS = new Set<string>(['all', 'question', 'challenge', 'resonance', 'unclassified'])

function parseEnumQuery<T extends string>(raw: string | null, valid: Set<string>, fallback: T, name: string): T {
  if (raw === null || raw === '') return fallback
  if (!valid.has(raw)) {
    throw new MediaStationError(400, 'INVALID_QUERY', `Invalid ${name} "${raw}"`)
  }
  return raw as T
}

async function dispatchAnalytics(
  deps: HttpDeps,
  request: IncomingMessage,
  response: ServerResponse,
  method: string,
  segments: readonly string[],
  searchParams: URLSearchParams,
): Promise<void> {
  const [, , section, targetId, action] = segments

  if (section === 'session' && segments.length === 3) {
    if (method === 'GET' || method === 'HEAD') {
      sendJson(response, 200, getAnalyticsSessionInfo(deps))
      return
    }
    if (method === 'PUT') {
      const info = getAnalyticsSessionInfo(deps)
      const body = await readJsonObject(request)
      const sessionId = reqString(body, 'sessionId')
      const sessionCwd = deps.resolveSessionCwd(sessionId)
      if (sessionCwd === null || resolve(sessionCwd) !== resolve(info.cwd)) {
        throw new MediaStationError(400, 'INVALID_SESSION_CWD', '绑定会话的工作区与当前仓库不一致')
      }
      deps.bindings.bindScope('analytics', sessionId)
      sendJson(response, 200, getAnalyticsSessionInfo(deps))
      return
    }
    if (method === 'DELETE') {
      deps.bindings.unbindScope('analytics')
      sendJson(response, 200, { ok: true })
      return
    }
    throw new MediaStationError(405, 'METHOD_NOT_ALLOWED', `Method ${method} not allowed`)
  }

  if (!deps.analytics) {
    throw new MediaStationError(503, 'ANALYTICS_UNAVAILABLE', 'Analytics store is not configured')
  }

  if (section === 'dashboard' && segments.length === 3) {
    requireMethod(method, ['GET', 'HEAD'])
    const platform = parseEnumQuery<AnalyticsPlatformFilter>(searchParams.get('platform'), VALID_ANALYTICS_PLATFORMS, 'all', 'platform')
    const range = parseEnumQuery<AnalyticsRange>(searchParams.get('range'), VALID_ANALYTICS_RANGES, '7d', 'range')
    sendJson(response, 200, deps.analytics.getDashboard({ platform, range }))
    return
  }

  if (section === 'import' && segments.length === 3) {
    requireMethod(method, ['POST'])
    const body = (await readJsonObject(request)) as unknown as AnalyticsImportRequest
    const result = deps.analytics.importData(body)
    sendJson(response, 200, result)
    return
  }

  if (section === 'sync') {
    if (!deps.wechatSync && !deps.xiaohongshuSync) {
      throw new MediaStationError(503, 'SYNC_UNAVAILABLE', 'Sync service is not configured')
    }
    if (targetId === 'status' && segments.length === 4) {
      requireMethod(method, ['GET', 'HEAD'])
      const platformParam = searchParams.get('platform')
      if (platformParam === 'xiaohongshu') {
        if (!deps.xiaohongshuSync) {
          throw new MediaStationError(503, 'SYNC_UNAVAILABLE', 'Xiaohongshu sync service is not configured')
        }
        sendJson(response, 200, deps.xiaohongshuSync.getStatus())
        return
      }
      if (!deps.wechatSync) {
        if (!deps.xiaohongshuSync) {
          throw new MediaStationError(503, 'SYNC_UNAVAILABLE', 'Sync service is not configured')
        }
        sendJson(response, 200, deps.xiaohongshuSync.getStatus())
        return
      }
      const wxState = deps.wechatSync.getStatus()
      const xhsState = deps.xiaohongshuSync?.getPlatformState()
      sendJson(response, 200, {
        ...wxState,
        ...(xhsState
          ? {
              platforms: {
                wechat: {
                  status: wxState.status,
                  lastSyncedAt: wxState.lastSyncedAt,
                  lastErrorCode: wxState.lastErrorCode,
                  lastErrorMessage: wxState.lastErrorMessage,
                  lastSummary: wxState.lastSummary,
                },
                xiaohongshu: xhsState,
              },
            }
          : {}),
      })
      return
    }
    if (targetId === 'wechat' && segments.length === 4) {
      requireMethod(method, ['POST'])
      if (!deps.wechatSync) {
        throw new MediaStationError(503, 'SYNC_UNAVAILABLE', 'WeChat sync service is not configured')
      }
      const body = await readJsonObject(request)
      const forceFull = optBoolean(body, 'forceFull')
      const result = await deps.wechatSync.syncNow({ forceFull })
      sendJson(response, 200, result)
      return
    }
    if (targetId === 'xiaohongshu' && segments.length === 4) {
      requireMethod(method, ['POST'])
      if (!deps.xiaohongshuSync) {
        throw new MediaStationError(503, 'SYNC_UNAVAILABLE', 'Xiaohongshu sync service is not configured')
      }
      const body = await readJsonObject(request)
      const forceFull = optBoolean(body, 'forceFull')
      const result = await deps.xiaohongshuSync.syncNow({ forceFull })
      sendJson(response, 200, result)
      return
    }
    if (targetId === 'config' && segments.length === 4) {
      requireMethod(method, ['PUT', 'PATCH'])
      const body = await readJsonObject(request)
      const patch: AnalyticsSyncConfigPatch = {
        autoSyncEnabled: optBoolean(body, 'autoSyncEnabled'),
        autoSyncHour: optNumber(body, 'autoSyncHour'),
        autoSyncMinute: optNumber(body, 'autoSyncMinute'),
      }
      if (!deps.wechatSync) {
        if (patch.autoSyncEnabled !== undefined) {
          deps.analytics.setSyncMeta('autoSyncEnabled', patch.autoSyncEnabled ? '1' : '0')
        }
        if (patch.autoSyncHour !== undefined) {
          if (!Number.isInteger(patch.autoSyncHour) || patch.autoSyncHour < 0 || patch.autoSyncHour > 23) {
            throw new MediaStationError(400, 'INVALID_SYNC_CONFIG', 'autoSyncHour must be an integer 0..23')
          }
          deps.analytics.setSyncMeta('autoSyncHour', String(patch.autoSyncHour))
        }
        if (patch.autoSyncMinute !== undefined) {
          if (!Number.isInteger(patch.autoSyncMinute) || patch.autoSyncMinute < 0 || patch.autoSyncMinute > 59) {
            throw new MediaStationError(400, 'INVALID_SYNC_CONFIG', 'autoSyncMinute must be an integer 0..59')
          }
          deps.analytics.setSyncMeta('autoSyncMinute', String(patch.autoSyncMinute))
        }
        sendJson(response, 200, deps.xiaohongshuSync!.getStatus())
        return
      }
      const wxState = deps.wechatSync.updateConfig(patch)
      const xhsState = deps.xiaohongshuSync?.getPlatformState()
      sendJson(response, 200, {
        ...wxState,
        ...(xhsState
          ? {
              platforms: {
                wechat: {
                  status: wxState.status,
                  lastSyncedAt: wxState.lastSyncedAt,
                  lastErrorCode: wxState.lastErrorCode,
                  lastErrorMessage: wxState.lastErrorMessage,
                  lastSummary: wxState.lastSummary,
                },
                xiaohongshu: xhsState,
              },
            }
          : {}),
      })
      return
    }
  }

  if (section === 'articles' && targetId) {
    if (segments.length === 4) {
      requireMethod(method, ['GET', 'HEAD'])
      sendJson(response, 200, deps.analytics.getArticleDetail(targetId))
      return
    }
    if (action === 'bind' && segments.length === 5) {
      requireMethod(method, ['POST'])
      const body = await readJsonObject(request)
      const slug = reqString(body, 'slug')
      sendJson(response, 200, deps.analytics.bindDraft(targetId, slug))
      return
    }
  }

  if (section === 'comments') {
    if (segments.length === 3) {
      requireMethod(method, ['GET', 'HEAD'])
      const articleId = searchParams.get('articleId') ?? undefined
      const platform = parseEnumQuery<AnalyticsPlatformFilter>(searchParams.get('platform'), VALID_ANALYTICS_PLATFORMS, 'all', 'platform')
      const cluster = parseEnumQuery<AnalyticsCommentFilter>(searchParams.get('cluster'), VALID_COMMENT_CLUSTERS, 'all', 'cluster')
      const query = searchParams.get('q') ?? undefined
      sendJson(response, 200, {
        comments: deps.analytics.listComments({ articleId, platform, cluster, query }),
      })
      return
    }
    if (targetId && action === 'draft-reply' && segments.length === 5) {
      requireMethod(method, ['POST'])
      const body = await readJsonObject(request)
      const draftReply = reqString(body, 'draftReply')
      sendJson(response, 200, {
        comment: deps.analytics.saveCommentDraftReply(targetId, draftReply),
      })
      return
    }
    if (targetId && action === 'promote' && segments.length === 5) {
      requireMethod(method, ['POST'])
      const body = await readJsonObject(request)
      const result = deps.analytics.promoteCommentToTopic(targetId, {
        title: optString(body, 'title'),
        angle: optString(body, 'angle'),
        audience: optString(body, 'audience'),
      })
      sendJson(response, 200, result)
      return
    }
  }

  if (section === 'reviews' && segments.length === 3) {
    if (method === 'GET' || method === 'HEAD') {
      sendJson(response, 200, { reviews: deps.analytics.listReviews() })
      return
    }
    if (method === 'POST') {
      const body = await readJsonObject(request)
      const review = deps.analytics.saveReviewMarkdown({
        title: reqString(body, 'title'),
        content: reqString(body, 'content'),
        filename: optString(body, 'filename'),
      })
      sendJson(response, 201, { review })
      return
    }
    throw new MediaStationError(405, 'METHOD_NOT_ALLOWED', `Method ${method} not allowed`)
  }

  throw new MediaStationError(404, 'NOT_FOUND', `Unknown analytics endpoint: ${segments.join('/')}`)
}
