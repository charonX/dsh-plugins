import { createReadStream, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname } from 'node:path'
import type {
  ApiErrorBody,
  AspectRatio,
  MediaStationSettingsPatch,
  ModelSelectionView,
  PlatformId,
  ProviderGroupView,
  SnapshotSource,
  WechatStyleId,
} from '../shared/api.js'
import { renderWechatHtml, WECHAT_STYLE_OPTIONS } from '../shared/wechatHtml.js'
import type { ArticleStore } from './articles.js'
import { MediaStationError } from './errors.js'
import type { ImageGenService } from './images.js'
import type { InterviewService } from './interview.js'
import type { WritingAssistantService } from './llm.js'
import type { SettingsStore } from './settings.js'
import type { DbsSkillLoader } from './skills.js'
import type { VaultService } from './vaultService.js'

export interface HttpDeps {
  readonly prefix: string
  readonly articles: ArticleStore
  readonly vault?: VaultService
  readonly interview?: InterviewService
  readonly settings: SettingsStore
  readonly skills: DbsSkillLoader
  readonly assistant: WritingAssistantService
  readonly imageGen: ImageGenService
  readonly catalog: (signal?: AbortSignal) => Promise<ProviderGroupView[]>
  readonly resolveEffectiveModel: () => ModelSelectionView | null
  readonly trustedHosts: () => readonly string[] | undefined
  readonly logger: { warn: (message: string) => void; info: (message: string) => void }
}

const MAX_JSON_BYTES = 12 * 1024 * 1024
const VALID_RATIOS = new Set<AspectRatio>(['21:9', '1:1', '3:4', '16:9'])
const VALID_STYLES = new Set<WechatStyleId>(['warm', 'minimal', 'medium', 'wired', 'stripe', 'ft', 'notion'])
const VALID_SNAPSHOT_SOURCES = new Set<SnapshotSource>(['manual', 'selection-rewrite', 'skill', 'rollback', 'migrate'])
const VALID_USAGES = new Set<'cover' | 'inline' | 'card'>(['cover', 'inline', 'card'])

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
  const [root, res, id, sub, item] = segments
  if (root !== 'api') {
    throw new MediaStationError(404, 'NOT_FOUND', 'Unknown media-station route')
  }

  if (res === 'bootstrap' && segments.length === 2) {
    requireMethod(method, ['GET', 'HEAD'])
    const catalog = await deps.catalog(signal)
    sendJson(response, 200, {
      articles: deps.articles.listArticles(),
      skills: deps.skills.listSkills(),
      settings: deps.settings.toView(deps.resolveEffectiveModel()),
      catalog,
      wechatStyles: WECHAT_STYLE_OPTIONS,
    })
    return
  }

  if (res === 'settings' && segments.length === 2) {
    if (method === 'GET' || method === 'HEAD') {
      sendJson(response, 200, deps.settings.toView(deps.resolveEffectiveModel()))
      return
    }
    requireMethod(method, ['PUT', 'PATCH'])
    const patch = (await readJsonObject(request)) as MediaStationSettingsPatch
    deps.settings.update(patch)
    sendJson(response, 200, {
      settings: deps.settings.toView(deps.resolveEffectiveModel()),
      articles: deps.articles.listArticles(),
      skills: deps.skills.listSkills(),
    })
    return
  }

  if (res === 'interviews' && segments.length === 2) {
    if (!deps.interview) {
      throw new MediaStationError(503, 'INTERVIEW_NOT_CONFIGURED', 'Interview service is not configured')
    }
    requireMethod(method, ['POST'])
    const body = await readJsonObject(request)
    const topic = reqString(body, 'topic')
    sendJson(response, 201, await deps.interview.startNew(topic, signal))
    return
  }

  if (res === 'extra-assets' && id && segments.length === 3) {
    requireMethod(method, ['GET', 'HEAD'])
    const filePath = deps.articles.resolveExtraAssetPath(id)
    streamImageFile(response, filePath, method)
    return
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

    if (sub === 'interview' && segments.length === 4) {
      if (!deps.interview) {
        throw new MediaStationError(503, 'INTERVIEW_NOT_CONFIGURED', 'Interview service is not configured')
      }
      if (method === 'GET' || method === 'HEAD') {
        sendJson(response, 200, { interview: deps.interview.getSession(id) })
        return
      }
      requireMethod(method, ['POST'])
      const body = await readJsonObject(request)
      const topic = optString(body, 'topic')
      sendJson(response, 200, await deps.interview.startForArticle(id, topic, signal))
      return
    }

    if (sub === 'interview' && item === 'messages' && segments.length === 5) {
      if (!deps.interview) {
        throw new MediaStationError(503, 'INTERVIEW_NOT_CONFIGURED', 'Interview service is not configured')
      }
      requireMethod(method, ['POST'])
      const body = await readJsonObject(request)
      const content = reqString(body, 'content')
      sendJson(response, 200, { interview: await deps.interview.addMessage(id, content, signal) })
      return
    }

    if (sub === 'interview' && item === 'draft' && segments.length === 5) {
      if (!deps.interview) {
        throw new MediaStationError(503, 'INTERVIEW_NOT_CONFIGURED', 'Interview service is not configured')
      }
      requireMethod(method, ['POST'])
      sendJson(response, 200, await deps.interview.generateDraft(id, signal))
      return
    }

    if (sub === 'rewrite-selection' && segments.length === 4) {
      requireMethod(method, ['POST'])
      const body = await readJsonObject(request)
      const start = optNumber(body, 'start') ?? 0
      const end = optNumber(body, 'end') ?? 0
      const selectedText = reqString(body, 'selectedText')
      const instruction = optString(body, 'instruction') ?? ''
      const skillId = optString(body, 'skillId')
      const article = deps.articles.getArticle(id)
      const result = await deps.assistant.rewriteSelection({
        draft: article.content,
        start,
        end,
        selectedText,
        instruction,
        skillId,
        signal,
      })
      sendJson(response, 200, result)
      return
    }

    if (sub === 'ai-check' && segments.length === 4) {
      requireMethod(method, ['POST'])
      const body = await readJsonObject(request)
      const article = deps.articles.getArticle(id)
      const targetContent = optString(body, 'content') ?? article.content
      const report = await deps.assistant.runAiCheck(targetContent, signal)
      const updated = deps.articles.saveAiCheck(id, report)
      sendJson(response, 200, { report, article: updated })
      return
    }

    if (sub === 'skills' && segments.length === 4) {
      requireMethod(method, ['POST'])
      const body = await readJsonObject(request)
      const skillId = reqString(body, 'skillId')
      const extraInstruction = optString(body, 'extraInstruction')
      const article = deps.articles.getArticle(id)
      const targetContent = optString(body, 'content') ?? article.content
      if (skillId === 'dbs-ai-check') {
        const report = await deps.assistant.runAiCheck(targetContent, signal)
        const updated = deps.articles.saveAiCheck(id, report)
        sendJson(response, 200, { mode: 'ai-check', report, article: updated })
        return
      }
      if (skillId === 'dbs-wechat-html') {
        const html = renderWechatHtml(targetContent, { styleId: article.platforms.wechatStyleId })
        const updated = deps.articles.savePlatformOutput(id, 'wechat', html, article.platforms.wechatStyleId)
        sendJson(response, 200, { mode: 'wechat-html', html, article: updated })
        return
      }
      const { outputMarkdown, model } = await deps.assistant.runDbsSkill({
        skillId,
        draft: targetContent,
        extraInstruction,
        signal,
      })
      const record = {
        id: `skill-${Date.now()}`,
        skillId,
        createdAt: new Date().toISOString(),
        outputMarkdown,
        model,
      }
      const updated = deps.articles.saveSkillRun(id, record)
      sendJson(response, 200, { mode: 'skill-run', record, article: updated })
      return
    }

    if (sub === 'platforms' && segments.length === 4) {
      requireMethod(method, ['POST', 'PUT'])
      const body = await readJsonObject(request)
      const platform = reqString(body, 'platform')
      if (!['wechat', 'xiaohongshu', 'wechat-tuwen'].includes(platform)) {
        throw new MediaStationError(400, 'INVALID_PLATFORM', 'Invalid platform')
      }
      const rawStyleId = optString(body, 'styleId')
      if (rawStyleId !== undefined && !VALID_STYLES.has(rawStyleId as WechatStyleId)) {
        throw new MediaStationError(400, 'INVALID_STYLE', 'Invalid wechat styleId')
      }
      const styleId = rawStyleId as WechatStyleId | undefined
      const article = deps.articles.getArticle(id)
      const draftSource = optString(body, 'draftContent') ?? article.content

      if (method === 'PUT') {
        const content = reqString(body, 'content')
        const updated = deps.articles.savePlatformOutput(id, platform as PlatformId, content, styleId)
        sendJson(response, 200, updated)
        return
      }

      if (platform === 'wechat') {
        const effectiveStyle = styleId ?? article.platforms.wechatStyleId
        const html = renderWechatHtml(draftSource, { styleId: effectiveStyle })
        const updated = deps.articles.savePlatformOutput(id, 'wechat', html, effectiveStyle)
        sendJson(response, 200, updated)
        return
      }

      const generated = await deps.assistant.generatePlatformCopy({
        platform: platform as Exclude<PlatformId, 'wechat'>,
        draft: draftSource,
        signal,
      })
      const updated = deps.articles.savePlatformOutput(id, platform as PlatformId, generated.content)
      sendJson(response, 200, updated)
      return
    }

    if (sub === 'assets') {
      if (segments.length === 4) {
        requireMethod(method, ['POST'])
        const body = await readJsonObject(request)
        const action = optString(body, 'action') ?? 'upload'

        if (action === 'suggest-prompt') {
          const rawUsage = optString(body, 'usage') ?? 'cover'
          if (!VALID_USAGES.has(rawUsage as 'cover' | 'inline' | 'card')) {
            throw new MediaStationError(400, 'INVALID_USAGE', 'Invalid usage value')
          }
          const article = deps.articles.getArticle(id)
          const suggested = await deps.assistant.suggestImagePrompt({
            draft: article.content,
            usage: rawUsage as 'cover' | 'inline' | 'card',
            signal,
          })
          sendJson(response, 200, suggested)
          return
        }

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

  throw new MediaStationError(404, 'NOT_FOUND', `Unknown media-station endpoint: ${segments.join('/')}`)
}
