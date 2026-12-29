import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve, sep } from 'node:path'
import type {
  TopicDetail,
  TopicInput,
  TopicPatch,
  TopicStatus,
  TopicSummary,
} from '../shared/api.js'
import { extractFrontmatter } from '../vault/frontmatter.js'
import { MediaStationError } from './errors.js'

const TOPIC_STATUSES: readonly TopicStatus[] = ['candidate', 'planned', 'drafted', 'archived']
const TOPIC_STATUS_SET = new Set<string>(TOPIC_STATUSES)
const EXCERPT_LENGTH = 140

interface TopicFileState {
  readonly title: string
  readonly status: TopicStatus
  readonly source: string
  readonly angle: string
  readonly audience: string
  readonly articleSlug: string | null
  readonly tags: string[]
  readonly body: string
}

export interface SaveTopicsOptions {
  readonly source?: string
}

export interface SaveTopicsResult {
  readonly created: TopicDetail[]
  readonly updated: TopicDetail[]
}

function yamlString(value: string): string {
  return JSON.stringify(value)
}

function formatDate(now: Date = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function sanitizeSlug(rawTitle: string): string {
  const cleaned = rawTitle
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
  return cleaned || `topic-${Date.now()}`
}

function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ')
}

function asTrimmed(value: unknown): string {
  if (value === undefined || value === null) return ''
  return String(value).trim()
}

function asTags(value: unknown): string[] {
  if (Array.isArray(value)) {
    return Array.from(new Set(
      value
        .map((item) => asTrimmed(item))
        .filter((item) => item !== ''),
    ))
  }
  const single = asTrimmed(value)
  if (single === '') return []
  const tags = single
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
  return Array.from(new Set(tags))
}

function pathExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

function normalizeStatus(value: unknown, fallback: TopicStatus): TopicStatus {
  const normalized = asTrimmed(value).toLowerCase()
  if (normalized === '') return fallback
  if (!TOPIC_STATUS_SET.has(normalized)) {
    throw new MediaStationError(400, 'INVALID_TOPIC_STATUS', `Invalid topic status "${String(value)}"`)
  }
  return normalized as TopicStatus
}

function assertSafeId(id: string): string {
  const base = id.trim().replace(/\.md$/i, '')
  if (
    base === ''
    || base === '.'
    || base === '..'
    || base.includes('/')
    || base.includes('\\')
    || base.includes('\0')
  ) {
    throw new MediaStationError(400, 'INVALID_TOPIC_ID', `Invalid topic id: "${id}"`)
  }
  return base
}

function assertInside(root: string, target: string): string {
  const resolvedRoot = resolve(root)
  const resolvedTarget = resolve(target)
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(`${resolvedRoot}${sep}`)) {
    throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Path escapes allowed directory')
  }
  return resolvedTarget
}

function assertRealInside(root: string, target: string): string {
  const lexicalTarget = assertInside(root, target)
  const realRoot = realpathSync(resolve(root))
  const realTarget = realpathSync(lexicalTarget)
  if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${sep}`)) {
    throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Path escapes allowed directory via symlink')
  }
  return realTarget
}

function excerptFrom(body: string, fallback: string): string {
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith('---'))
  const text = lines.join(' ').replace(/\s+/g, ' ').trim() || fallback
  return text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH)}...` : text
}

function parseState(rawContent: string, fallbackTitle: string): TopicFileState {
  const { frontmatter: fm, body } = extractFrontmatter(rawContent)
  const title = asTrimmed(fm.title) || fallbackTitle
  const rawStatus = asTrimmed(fm.status).toLowerCase()
  const status = TOPIC_STATUS_SET.has(rawStatus) ? (rawStatus as TopicStatus) : 'candidate'
  const articleSlug = asTrimmed(fm.article)
  return {
    title,
    status,
    source: asTrimmed(fm.source),
    angle: asTrimmed(fm.angle),
    audience: asTrimmed(fm.audience),
    articleSlug: articleSlug === '' ? null : articleSlug,
    tags: asTags(fm.tags),
    body: body.replace(/^\r?\n+/, '').trimEnd(),
  }
}

function serializeState(state: TopicFileState): string {
  const lines: string[] = ['---', `title: ${yamlString(state.title)}`, `status: ${state.status}`]
  if (state.source !== '') lines.push(`source: ${yamlString(state.source)}`)
  if (state.angle !== '') lines.push(`angle: ${yamlString(state.angle)}`)
  if (state.audience !== '') lines.push(`audience: ${yamlString(state.audience)}`)
  if (state.articleSlug !== null) lines.push(`article: ${yamlString(state.articleSlug)}`)
  if (state.tags.length > 0) {
    lines.push('tags:')
    for (const tag of state.tags) lines.push(`  - ${yamlString(tag)}`)
  }
  lines.push('---')
  const body = state.body.trim()
  if (body !== '') lines.push('', body)
  lines.push('')
  return lines.join('\n')
}

function buildTopicSummary(
  id: string,
  state: TopicFileState,
  createdAt: string,
  updatedAt: string,
): TopicSummary {
  return {
    id,
    title: state.title,
    status: state.status,
    source: state.source,
    angle: state.angle,
    audience: state.audience,
    tags: state.tags,
    articleSlug: state.articleSlug,
    excerpt: excerptFrom(state.body, state.angle || state.audience || state.source),
    createdAt,
    updatedAt,
  }
}

function fileTimes(filePath: string): { createdAt: string; updatedAt: string } {
  const st = statSync(filePath)
  const createdMs = st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs
  return {
    createdAt: new Date(createdMs).toISOString(),
    updatedAt: st.mtime.toISOString(),
  }
}

export function renderTopicSeed(topic: TopicDetail): string {
  const lines: string[] = [
    '---',
    `title: ${yamlString(topic.title)}`,
    `date: ${formatDate()}`,
    'status: draft',
  ]
  if (topic.angle !== '') lines.push(`topic: ${yamlString(topic.angle)}`)
  if (topic.tags.length > 0) {
    lines.push('tags:')
    for (const tag of topic.tags) lines.push(`  - ${yamlString(tag)}`)
  }
  lines.push('---', '', `# ${topic.title}`, '')
  const hints: string[] = []
  if (topic.angle !== '') hints.push(`> 选题角度：${topic.angle}`)
  if (topic.audience !== '') hints.push(`> 目标受众：${topic.audience}`)
  if (topic.source !== '') hints.push(`> 来源：${topic.source}`)
  if (hints.length > 0) lines.push(...hints, '')
  if (topic.body !== '') lines.push(topic.body, '')
  return lines.join('\n')
}

export interface TopicStoreOptions {
  readonly getTopicsDir: () => string
}

export class TopicStore {
  private readonly getTopicsDir: () => string

  constructor(options: TopicStoreOptions) {
    this.getTopicsDir = options.getTopicsDir
  }

  private ensureRoot(): string {
    const dir = resolve(this.getTopicsDir())
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
    }
    return dir
  }

  private resolveTopicPath(id: string): { id: string; path: string } {
    const safeId = assertSafeId(id)
    const root = this.ensureRoot()
    const path = assertInside(root, join(root, `${safeId}.md`))
    if (!existsSync(path) || !statSync(path).isFile()) {
      throw new MediaStationError(404, 'TOPIC_NOT_FOUND', `Topic "${safeId}" not found`)
    }
    assertRealInside(root, path)
    return { id: safeId, path }
  }

  private readDetail(id: string, path: string): TopicDetail {
    const content = readFileSync(path, 'utf8')
    const state = parseState(content, id)
    const times = fileTimes(path)
    return {
      ...buildTopicSummary(id, state, times.createdAt, times.updatedAt),
      body: state.body,
    }
  }

  private listIds(): string[] {
    const root = this.ensureRoot()
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      .map((entry) => entry.name.replace(/\.md$/i, ''))
  }

  listTopics(): TopicSummary[] {
    const root = this.ensureRoot()
    const summaries: TopicSummary[] = []
    for (const id of this.listIds()) {
      const path = assertInside(root, join(root, `${id}.md`))
      const detail = this.readDetail(id, assertRealInside(root, path))
      summaries.push({
        id: detail.id,
        title: detail.title,
        status: detail.status,
        source: detail.source,
        angle: detail.angle,
        audience: detail.audience,
        tags: detail.tags,
        articleSlug: detail.articleSlug,
        excerpt: detail.excerpt,
        createdAt: detail.createdAt,
        updatedAt: detail.updatedAt,
      })
    }
    return summaries.sort((a, b) => (
      b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)
    ))
  }

  getTopic(id: string): TopicDetail {
    const entry = this.resolveTopicPath(id)
    return this.readDetail(entry.id, entry.path)
  }

  private nextId(title: string): string {
    const root = this.ensureRoot()
    const base = `${formatDate()}-${sanitizeSlug(title)}`
    let id = base
    let counter = 2
    while (pathExists(join(root, `${id}.md`))) {
      id = `${base}-${counter}`
      counter += 1
    }
    return id
  }

  createTopic(input: TopicInput): TopicDetail {
    const title = asTrimmed(input.title)
    if (title === '') {
      throw new MediaStationError(400, 'MISSING_TOPIC_TITLE', 'Topic title is required')
    }
    const status = normalizeStatus(input.status, 'candidate')
    const root = this.ensureRoot()
    const id = this.nextId(title)
    const state: TopicFileState = {
      title,
      status,
      source: asTrimmed(input.source),
      angle: asTrimmed(input.angle),
      audience: asTrimmed(input.audience),
      articleSlug: null,
      tags: asTags(input.tags),
      body: asTrimmed(input.body) === '' ? '' : input.body!.replace(/^\r?\n+/, '').trimEnd(),
    }
    const path = assertInside(root, join(root, `${id}.md`))
    if (pathExists(path)) {
      throw new MediaStationError(409, 'TOPIC_EXISTS', `Topic file already exists: ${id}`)
    }
    writeFileSync(path, serializeState(state), 'utf8')
    return this.readDetail(id, path)
  }

  updateTopic(id: string, patch: TopicPatch): TopicDetail {
    const entry = this.resolveTopicPath(id)
    const current = parseState(readFileSync(entry.path, 'utf8'), entry.id)
    const next: TopicFileState = {
      title: patch.title === undefined ? current.title : asTrimmed(patch.title),
      status: patch.status === undefined ? current.status : normalizeStatus(patch.status, current.status),
      source: patch.source === undefined ? current.source : asTrimmed(patch.source),
      angle: patch.angle === undefined ? current.angle : asTrimmed(patch.angle),
      audience: patch.audience === undefined ? current.audience : asTrimmed(patch.audience),
      articleSlug: current.articleSlug,
      tags: patch.tags === undefined ? current.tags : asTags(patch.tags),
      body: patch.body === undefined
        ? current.body
        : (asTrimmed(patch.body) === '' ? '' : patch.body.replace(/^\r?\n+/, '').trimEnd()),
    }
    if (next.title === '') {
      throw new MediaStationError(400, 'MISSING_TOPIC_TITLE', 'Topic title is required')
    }
    writeFileSync(entry.path, serializeState(next), 'utf8')
    return this.readDetail(entry.id, entry.path)
  }

  markDrafted(id: string, articleSlug: string): TopicDetail {
    if (articleSlug.trim() === '') {
      throw new MediaStationError(400, 'MISSING_ARTICLE_SLUG', 'articleSlug is required')
    }
    const entry = this.resolveTopicPath(id)
    const current = parseState(readFileSync(entry.path, 'utf8'), entry.id)
    writeFileSync(entry.path, serializeState({
      ...current,
      status: 'drafted',
      articleSlug: articleSlug.trim(),
    }), 'utf8')
    return this.readDetail(entry.id, entry.path)
  }

  deleteTopic(id: string): void {
    const entry = this.resolveTopicPath(id)
    unlinkSync(entry.path)
  }

  saveTopics(inputs: readonly TopicInput[], options: SaveTopicsOptions = {}): SaveTopicsResult {
    const root = this.ensureRoot()
    const defaultSource = asTrimmed(options.source)
    const normalizedInputs = inputs.map((input, index) => {
      const title = asTrimmed(input.title)
      if (title === '') {
        throw new MediaStationError(
          400,
          'MISSING_TOPIC_TITLE',
          `Topic #${index + 1} needs a non-empty title`,
        )
      }
      if (input.status !== undefined) {
        normalizeStatus(input.status, 'candidate')
      }
      return { ...input, title }
    })
    const existing: TopicDetail[] = []
    for (const id of this.listIds()) {
      const path = assertInside(root, join(root, `${id}.md`))
      existing.push(this.readDetail(id, assertRealInside(root, path)))
    }
    const created: TopicDetail[] = []
    const updated: TopicDetail[] = []
    for (const input of normalizedInputs) {
      const title = input.title
      const source = input.source === undefined ? defaultSource : asTrimmed(input.source)
      const match = existing.find((topic) => (
        normalizeTitle(topic.title) === normalizeTitle(title)
        && topic.source.trim() === source
      ))
      if (match !== undefined) {
        const patch: TopicPatch = {
          title,
          ...(input.angle === undefined ? {} : { angle: input.angle }),
          ...(input.audience === undefined ? {} : { audience: input.audience }),
          ...(input.tags === undefined ? {} : { tags: input.tags }),
          ...(input.body === undefined ? {} : { body: input.body }),
          ...(input.status === undefined ? {} : { status: input.status }),
        }
        const next = this.updateTopic(match.id, patch)
        const index = existing.indexOf(match)
        existing[index] = next
        updated.push(next)
        continue
      }
      const next = this.createTopic({ ...input, title, source })
      existing.push(next)
      created.push(next)
    }
    return { created, updated }
  }
}
