import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import type {
  AigcDetectionReport,
  AiCheckReport,
  ArticleDetail,
  ArticleSummary,
  AssetInfo,
  CardChannel,
  CardDeckMeta,
  CardDeckState,
  CardImageInfo,
  DraftSnapshot,
  PlatformId,
  PlatformOutputs,
  PublishBrief,
  PublishPlan,
  PublishPrep,
  PublishPrepState,
  SkillRunRecord,
  SnapshotSource,
  WechatPlatformMeta,
} from '../shared/api.js'
import { normalizeLineEndings } from '../shared/draftBlocks.js'
import { extractFrontmatter } from '../vault/frontmatter.js'
import { MediaStationError } from './errors.js'

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const VALID_CARD_CHANNELS = new Set<CardChannel>(['wechat-cover', 'xiaohongshu', 'wechat-tuwen'])
const PUBLISH_CHANNELS: readonly PlatformId[] = ['wechat', 'xiaohongshu', 'wechat-tuwen']

function assertSafeName(name: string, label: string): string {
  const trimmed = name.trim()
  if (
    trimmed === ''
    || trimmed === '.'
    || trimmed === '..'
    || trimmed.includes('/')
    || trimmed.includes('\\')
    || trimmed.includes('\0')
  ) {
    throw new MediaStationError(400, 'INVALID_NAME', `Invalid ${label}: "${name}"`)
  }
  return trimmed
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

function assertImageExtension(filePath: string): string {
  const ext = extname(filePath).toLowerCase()
  if (!IMAGE_EXTENSIONS.has(ext)) {
    throw new MediaStationError(400, 'UNSUPPORTED_IMAGE', `Unsupported image extension "${ext}"`)
  }
  return ext
}

function sanitizeSlug(rawTitle: string): string {
  const cleaned = rawTitle
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
  return cleaned || `article-${Date.now()}`
}

function parseFrontmatter(content: string): { title?: string; status?: string } {
  const { frontmatter } = extractFrontmatter(content)
  return {
    title: typeof frontmatter.title === 'string' ? frontmatter.title : undefined,
    status: typeof frontmatter.status === 'string' ? frontmatter.status : undefined,
  }
}

function extractTitle(slug: string, content: string): string {
  const fm = parseFrontmatter(content)
  if (fm.title) return fm.title
  const h1Match = /^#\s+(.+)$/m.exec(content)
  if (h1Match?.[1]) return h1Match[1].trim()
  return slug.replace(/\.md$/i, '')
}

function countWords(content: string): number {
  const stripped = content
    .replace(/^---\n[\s\S]*?\n---\n?/u, '')
    .replace(/[#>*`[\]()\-_~]/g, ' ')
    .trim()
  if (!stripped) return 0
  const cjk = (stripped.match(/[\u4e00-\u9fff]/gu) ?? []).length
  const latin = (stripped.replace(/[\u4e00-\u9fff]/gu, ' ').match(/[A-Za-z0-9_]+/g) ?? []).length
  return cjk + latin
}

function strField(source: Record<string, unknown>, key: string): string {
  const value = source[key]
  return typeof value === 'string' ? value.trim() : ''
}

function normalizePublishBrief(value: unknown): PublishBrief | null {
  if (value === null || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  const brief: PublishBrief = {
    audience: strField(source, 'audience'),
    goal: strField(source, 'goal'),
    length: strField(source, 'length'),
    constraints: strField(source, 'constraints'),
  }
  return brief.audience === '' && brief.goal === '' && brief.length === '' && brief.constraints === ''
    ? null
    : brief
}

function normalizePublishPlan(value: unknown): PublishPlan | null {
  if (value === null || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  const claim = strField(source, 'claim')
  const title = strField(source, 'title')
  const styleId = strField(source, 'styleId')
  if (claim === '' || title === '' || styleId === '') return null
  const blocks = Array.isArray(source.blocks)
    ? source.blocks
      .map((item) => {
        if (item === null || typeof item !== 'object') return null
        const block = item as Record<string, unknown>
        const heading = strField(block, 'heading')
        const detail = strField(block, 'detail')
        return heading === '' ? null : { heading, detail }
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
    : []
  if (blocks.length === 0) return null
  return {
    claim,
    title,
    blocks,
    styleId,
    paletteId: strField(source, 'paletteId'),
    styleReason: strField(source, 'styleReason'),
    generatedAt: strField(source, 'generatedAt'),
    confirmedAt: strField(source, 'confirmedAt') || null,
  }
}

function emptyPublishPrep(): PublishPrep {
  return { brief: null, plan: null }
}

function emptyPublishPrepState(): PublishPrepState {
  return {
    wechat: emptyPublishPrep(),
    xiaohongshu: emptyPublishPrep(),
    'wechat-tuwen': emptyPublishPrep(),
  }
}

function formatDatePrefix(now: Date = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export interface ArticleStoreOptions {
  readonly getDraftsDir: () => string
  readonly getExtraAssetDirs: () => readonly string[]
  readonly routePrefix: string
}

export class ArticleStore {
  private readonly getDraftsDir: () => string
  private readonly getExtraAssetDirs: () => readonly string[]
  private readonly routePrefix: string
  private readonly draftBaseline = new Map<string, string>()

  constructor(options: ArticleStoreOptions) {
    this.getDraftsDir = options.getDraftsDir
    this.getExtraAssetDirs = options.getExtraAssetDirs
    this.routePrefix = options.routePrefix.replace(/\/+$/, '')
  }

  private ensureRoot(): string {
    const dir = resolve(this.getDraftsDir())
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
    }
    return dir
  }

  private resolveArticleEntry(slug: string): {
    kind: 'bundle' | 'legacy-file'
    slug: string
    dirPath: string
    draftPath: string
  } {
    const safeSlug = assertSafeName(slug, 'article slug')
    const root = this.ensureRoot()
    const bundleDir = assertInside(root, join(root, safeSlug))
    const bundleDraft = join(bundleDir, 'draft.md')
    if (existsSync(bundleDir) && statSync(bundleDir).isDirectory() && existsSync(bundleDraft)) {
      assertRealInside(root, bundleDraft)
      return { kind: 'bundle', slug: safeSlug, dirPath: bundleDir, draftPath: bundleDraft }
    }
    const legacyName = safeSlug.endsWith('.md') ? safeSlug : `${safeSlug}.md`
    const legacyPath = assertInside(root, join(root, legacyName))
    if (existsSync(legacyPath) && statSync(legacyPath).isFile()) {
      assertRealInside(root, legacyPath)
      return { kind: 'legacy-file', slug: legacyName, dirPath: root, draftPath: legacyPath }
    }
    throw new MediaStationError(404, 'ARTICLE_NOT_FOUND', `Article "${slug}" not found`)
  }

  listArticles(): ArticleSummary[] {
    const root = this.ensureRoot()
    const entries = readdirSync(root, { withFileTypes: true })
    const summaries: ArticleSummary[] = []

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      try {
        if (entry.isDirectory()) {
          const draftPath = join(root, entry.name, 'draft.md')
          if (!existsSync(draftPath)) continue
          summaries.push(this.buildBundleSummary(entry.name, join(root, entry.name), draftPath))
        } else if (entry.isFile() && entry.name.endsWith('.md')) {
          const filePath = join(root, entry.name)
          const content = readFileSync(filePath, 'utf8')
          const st = statSync(filePath)
          const fm = parseFrontmatter(content)
          summaries.push({
            slug: entry.name,
            title: extractTitle(entry.name, content),
            kind: 'legacy-file',
            status: fm.status ?? 'draft',
            updatedAt: st.mtime.toISOString(),
            wordCount: countWords(content),
            snapshotCount: 0,
            assetCount: 0,
            aiCheckCount: 0,
            hasWechatHtml: false,
            hasXiaohongshu: false,
            hasWechatTuwen: false,
          })
        }
      } catch {
      }
    }

    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  private buildBundleSummary(slug: string, dirPath: string, draftPath: string): ArticleSummary {
    const content = readFileSync(draftPath, 'utf8')
    const st = statSync(draftPath)
    const fm = parseFrontmatter(content)
    const historyDir = join(dirPath, '.history')
    const assetsDir = join(dirPath, 'assets')
    const platformsDir = join(dirPath, 'platforms')
    const latestCheck = this.readLatestAiCheck(dirPath)

    const snapshotCount = existsSync(historyDir)
      ? readdirSync(historyDir).filter((f) => f.endsWith('.json')).length
      : 0
    const assetCount = existsSync(assetsDir)
      ? readdirSync(assetsDir).filter((f) => IMAGE_EXTENSIONS.has(extname(f).toLowerCase())).length
      : 0

    return {
      slug,
      title: extractTitle(slug, content),
      kind: 'bundle',
      status: fm.status ?? 'draft',
      updatedAt: st.mtime.toISOString(),
      wordCount: countWords(content),
      snapshotCount,
      assetCount,
      aiCheckCount: latestCheck ? latestCheck.findings.length : 0,
      hasWechatHtml: existsSync(join(platformsDir, 'wechat.html')),
      hasXiaohongshu: existsSync(join(platformsDir, 'xiaohongshu.md'))
        || existsSync(join(platformsDir, 'wechat-tuwen.md')),
      hasWechatTuwen: existsSync(join(platformsDir, 'wechat-tuwen.md')),
    }
  }

  createArticle(title: string, initialContent?: string): ArticleDetail {
    const root = this.ensureRoot()
    const trimmedTitle = title.trim() || '未命名文章'
    const datePrefix = formatDatePrefix()
    const baseSlug = `${datePrefix}-${sanitizeSlug(trimmedTitle)}`
    let slug = baseSlug
    let counter = 2
    while (existsSync(join(root, slug))) {
      slug = `${baseSlug}-${counter}`
      counter += 1
    }

    const dirPath = assertInside(root, join(root, slug))
    mkdirSync(join(dirPath, '.history'), { recursive: true })
    mkdirSync(join(dirPath, 'assets'), { recursive: true })
    mkdirSync(join(dirPath, 'platforms'), { recursive: true })

    const body = initialContent ?? [
      '---',
      `title: "${trimmedTitle.replace(/"/g, '\\"')}"`,
      `date: ${datePrefix}`,
      'status: draft',
      '---',
      '',
      `# ${trimmedTitle}`,
      '',
      '',
    ].join('\n')

    writeFileSync(join(dirPath, 'draft.md'), body, 'utf8')
    return this.getArticle(slug)
  }

  migrateLegacyFile(slug: string): ArticleDetail {
    const entry = this.resolveArticleEntry(slug)
    if (entry.kind === 'bundle') {
      return this.getArticle(entry.slug)
    }
    const root = this.ensureRoot()
    const baseSlug = entry.slug.replace(/\.md$/i, '')
    let targetSlug = baseSlug
    let counter = 2
    while (existsSync(join(root, targetSlug))) {
      targetSlug = `${baseSlug}-${counter}`
      counter += 1
    }

    const content = readFileSync(entry.draftPath, 'utf8')
    const dirPath = assertInside(root, join(root, targetSlug))
    mkdirSync(join(dirPath, '.history'), { recursive: true })
    mkdirSync(join(dirPath, 'assets'), { recursive: true })
    mkdirSync(join(dirPath, 'platforms'), { recursive: true })
    writeFileSync(join(dirPath, 'draft.md'), content, 'utf8')
    this.writeSnapshot(dirPath, content, '迁移自旧单文件草稿', 'migrate')
    unlinkSync(entry.draftPath)
    return this.getArticle(targetSlug)
  }

  private ensureBundle(slug: string): { slug: string; dirPath: string; draftPath: string } {
    const entry = this.resolveArticleEntry(slug)
    if (entry.kind === 'legacy-file') {
      const migrated = this.migrateLegacyFile(entry.slug)
      const next = this.resolveArticleEntry(migrated.summary.slug)
      return { slug: next.slug, dirPath: next.dirPath, draftPath: next.draftPath }
    }
    mkdirSync(join(entry.dirPath, '.history'), { recursive: true })
    mkdirSync(join(entry.dirPath, 'assets'), { recursive: true })
    mkdirSync(join(entry.dirPath, 'platforms'), { recursive: true })
    return { slug: entry.slug, dirPath: entry.dirPath, draftPath: entry.draftPath }
  }

  getBundleDirectory(slug: string): string | null {
    const entry = this.resolveArticleEntry(slug)
    return entry.kind === 'bundle' ? entry.dirPath : null
  }

  ensureBundleDirectory(slug: string): { slug: string; dirPath: string } {
    const bundle = this.ensureBundle(slug)
    return { slug: bundle.slug, dirPath: bundle.dirPath }
  }

  getArticle(slug: string): ArticleDetail {
    const entry = this.resolveArticleEntry(slug)
    const content = normalizeLineEndings(readFileSync(entry.draftPath, 'utf8'))
    if (!this.draftBaseline.has(entry.slug)) this.draftBaseline.set(entry.slug, content)
    if (entry.kind === 'legacy-file') {
      const st = statSync(entry.draftPath)
      const fm = parseFrontmatter(content)
      return {
        summary: {
          slug: entry.slug,
          title: extractTitle(entry.slug, content),
          kind: 'legacy-file',
          status: fm.status ?? 'draft',
          updatedAt: st.mtime.toISOString(),
          wordCount: countWords(content),
          snapshotCount: 0,
          assetCount: 0,
          aiCheckCount: 0,
          hasWechatHtml: false,
          hasXiaohongshu: false,
          hasWechatTuwen: false,
        },
        content,
        snapshots: [],
        assets: [],
        extraAssets: this.scanExtraAssets(),
        latestAiCheck: null,
        latestAigcCheck: null,
        latestSkillRuns: [],
        platforms: {
          wechatHtml: '',
          wechatMeta: null,
          xiaohongshu: '',
          wechatTuwen: '',
        },
        cards: this.emptyCardsState(),
        publishPrep: emptyPublishPrepState(),
      }
    }

    const summary = this.buildBundleSummary(entry.slug, entry.dirPath, entry.draftPath)
    const snapshots = this.listSnapshots(entry.dirPath)
    const assets = this.listBundleAssets(entry.slug, entry.dirPath)
    const extraAssets = this.scanExtraAssets()
    const latestAiCheck = this.readLatestAiCheck(entry.dirPath)
    const latestAigcCheck = this.readLatestAigcCheck(entry.dirPath)
    const latestSkillRuns = this.readSkillRuns(entry.dirPath)
    const platforms = this.readPlatforms(entry.dirPath)
    const cards = this.readCards(entry.slug, entry.dirPath)
    const publishPrep = this.readPublishPrep(entry.dirPath)

    return {
      summary,
      content,
      snapshots,
      assets,
      extraAssets,
      latestAiCheck,
      latestAigcCheck,
      latestSkillRuns,
      platforms,
      cards,
      publishPrep,
    }
  }

  saveDraft(
    slug: string,
    newContent: string,
    options?: { snapshotLabel?: string; snapshotSource?: SnapshotSource },
  ): ArticleDetail {
    const entry = this.resolveArticleEntry(slug)
    const previousContent = normalizeLineEndings(readFileSync(entry.draftPath, 'utf8'))
    const normalizedNew = normalizeLineEndings(newContent)
    const known = this.draftBaseline.get(entry.slug)

    if (options?.snapshotLabel) {
      const bundle = this.ensureBundle(slug)
      this.writeSnapshot(bundle.dirPath, previousContent, options.snapshotLabel, options.snapshotSource ?? 'manual')
      writeFileSync(bundle.draftPath, normalizedNew, 'utf8')
      this.draftBaseline.set(bundle.slug, normalizedNew)
      return this.getArticle(bundle.slug)
    }

    if (entry.kind === 'bundle' && known !== undefined && previousContent !== known) {
      this.writeSnapshot(entry.dirPath, previousContent, '外部修改备份', 'agent')
    }
    writeFileSync(entry.draftPath, normalizedNew, 'utf8')
    this.draftBaseline.set(entry.slug, normalizedNew)
    return this.getArticle(entry.slug)
  }

  reconcileDraft(slug: string): ArticleDetail {
    const entry = this.resolveArticleEntry(slug)
    if (entry.kind !== 'bundle') return this.getArticle(entry.slug)
    const content = normalizeLineEndings(readFileSync(entry.draftPath, 'utf8'))
    const baseline = this.draftBaseline.get(entry.slug)
    if (baseline === undefined) {
      this.draftBaseline.set(entry.slug, content)
      return this.getArticle(entry.slug)
    }
    if (baseline !== content) {
      this.writeSnapshot(entry.dirPath, baseline, '会话修改前', 'agent')
      this.draftBaseline.set(entry.slug, content)
    }
    return this.getArticle(entry.slug)
  }

  createSnapshot(slug: string, label: string, source: SnapshotSource = 'manual'): ArticleDetail {
    const bundle = this.ensureBundle(slug)
    const content = readFileSync(bundle.draftPath, 'utf8')
    this.writeSnapshot(bundle.dirPath, content, label.trim() || '手动快照', source)
    return this.getArticle(bundle.slug)
  }

  rollbackSnapshot(slug: string, snapshotId: string): ArticleDetail {
    const bundle = this.ensureBundle(slug)
    const safeId = assertSafeName(snapshotId, 'snapshot id')
    const snapPath = assertInside(join(bundle.dirPath, '.history'), join(bundle.dirPath, '.history', `${safeId}.json`))
    if (!existsSync(snapPath)) {
      throw new MediaStationError(404, 'SNAPSHOT_NOT_FOUND', `Snapshot "${snapshotId}" not found`)
    }
    let snap: DraftSnapshot
    try {
      const parsed = JSON.parse(readFileSync(snapPath, 'utf8')) as Partial<DraftSnapshot>
      if (typeof parsed.content !== 'string' || typeof parsed.label !== 'string') {
        throw new Error('Missing snapshot fields')
      }
      snap = parsed as DraftSnapshot
    } catch {
      throw new MediaStationError(400, 'CORRUPT_SNAPSHOT', `Snapshot "${snapshotId}" is corrupted`)
    }
    const current = readFileSync(bundle.draftPath, 'utf8')
    this.writeSnapshot(bundle.dirPath, current, `回滚前自动备份（目标：${snap.label}）`, 'rollback')
    writeFileSync(bundle.draftPath, snap.content, 'utf8')
    this.draftBaseline.set(bundle.slug, normalizeLineEndings(snap.content))
    return this.getArticle(bundle.slug)
  }

  savePlatformOutput(
    slug: string,
    platform: PlatformId,
    content: string,
    wechatMeta?: { styleId?: string; paletteId?: string },
  ): ArticleDetail {
    const bundle = this.ensureBundle(slug)
    const platformsDir = join(bundle.dirPath, 'platforms')
    const targetPlatform = platform === 'wechat-tuwen' ? 'xiaohongshu' : platform
    if (targetPlatform === 'wechat') {
      writeFileSync(join(platformsDir, 'wechat.html'), content, 'utf8')
      if (wechatMeta?.styleId) {
        const meta: WechatPlatformMeta = {
          styleId: wechatMeta.styleId,
          paletteId: wechatMeta.paletteId ?? '',
          updatedAt: new Date().toISOString(),
        }
        writeFileSync(join(platformsDir, 'wechat-meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
      }
    } else {
      writeFileSync(join(platformsDir, 'xiaohongshu.md'), content, 'utf8')
    }
    return this.getArticle(bundle.slug)
  }

  savePublishBrief(slug: string, channel: PlatformId, brief: PublishBrief): ArticleDetail {
    const bundle = this.ensureBundle(slug)
    const targetChannel = channel === 'wechat-tuwen' ? 'xiaohongshu' : channel
    const state = this.readPublishPrep(bundle.dirPath)
    const nextBrief: PublishBrief = {
      audience: brief.audience.trim(),
      goal: brief.goal.trim(),
      length: brief.length.trim(),
      constraints: brief.constraints.trim(),
    }
    const previous = state[targetChannel].brief
    const changed = previous === null
      || previous.audience !== nextBrief.audience
      || previous.goal !== nextBrief.goal
      || previous.length !== nextBrief.length
      || previous.constraints !== nextBrief.constraints
    state[targetChannel] = {
      ...state[targetChannel],
      brief: nextBrief,
      ...(changed && state[targetChannel].plan !== null
        ? { plan: { ...state[targetChannel].plan, confirmedAt: null } }
        : {}),
    }
    this.writePublishPrep(bundle.dirPath, state)
    return this.getArticle(bundle.slug)
  }

  savePublishPlan(
    slug: string,
    channel: PlatformId,
    plan: Omit<PublishPlan, 'generatedAt' | 'confirmedAt'>,
  ): ArticleDetail {
    const bundle = this.ensureBundle(slug)
    const targetChannel = channel === 'wechat-tuwen' ? 'xiaohongshu' : channel
    const state = this.readPublishPrep(bundle.dirPath)
    state[targetChannel] = {
      ...state[targetChannel],
      plan: {
        claim: plan.claim.trim(),
        title: plan.title.trim(),
        blocks: plan.blocks.map((block) => ({ heading: block.heading.trim(), detail: block.detail.trim() })),
        styleId: plan.styleId.trim(),
        paletteId: plan.paletteId.trim(),
        styleReason: plan.styleReason.trim(),
        generatedAt: new Date().toISOString(),
        confirmedAt: null,
      },
    }
    this.writePublishPrep(bundle.dirPath, state)
    return this.getArticle(bundle.slug)
  }

  confirmPublishPlan(
    slug: string,
    channel: PlatformId,
    selection?: { styleId?: string; paletteId?: string },
  ): ArticleDetail {
    const bundle = this.ensureBundle(slug)
    const targetChannel = channel === 'wechat-tuwen' ? 'xiaohongshu' : channel
    const state = this.readPublishPrep(bundle.dirPath)
    const plan = state[targetChannel].plan
    if (plan === null) {
      throw new MediaStationError(409, 'PUBLISH_PLAN_MISSING', '先生成发布方案，再确认')
    }
    const selectedStyleId = selection?.styleId?.trim() ?? ''
    const selectedPaletteId = selection?.paletteId?.trim() ?? ''
    state[targetChannel] = {
      ...state[targetChannel],
      plan: {
        ...plan,
        ...(selectedStyleId === '' ? {} : { styleId: selectedStyleId, styleReason: '用户手动选择的视觉方向' }),
        ...(selectedPaletteId === '' ? {} : { paletteId: selectedPaletteId }),
        confirmedAt: new Date().toISOString(),
      },
    }
    this.writePublishPrep(bundle.dirPath, state)
    return this.getArticle(bundle.slug)
  }

  linkPublishedMetadata(
    slug: string,
    meta: { url?: string; published?: string; platform?: PlatformId },
  ): ArticleDetail {
    const entry = this.resolveArticleEntry(slug)
    const raw = normalizeLineEndings(readFileSync(entry.draftPath, 'utf8'))
    const fmMatch = /^---\n(?:([\s\S]*?)\n)?---\n?([\s\S]*)$/u.exec(raw)
    const lines = fmMatch?.[1] ? fmMatch[1].split('\n') : []
    const body = fmMatch ? fmMatch[2]! : raw

    const setScalar = (key: string, formatted: string): void => {
      const idx = lines.findIndex((line) => new RegExp(`^${key}\\s*:`).test(line))
      const nextLine = `${key}: ${formatted}`
      if (idx >= 0) {
        lines[idx] = nextLine
      } else {
        lines.push(nextLine)
      }
    }

    setScalar('status', 'published')
    if (meta.published) setScalar('published', meta.published)
    if (meta.url) setScalar('url', JSON.stringify(meta.url))
    if (meta.platform) {
      const { frontmatter } = extractFrontmatter(raw)
      const current = Array.isArray(frontmatter.platforms)
        ? frontmatter.platforms.map((item) => String(item).trim()).filter(Boolean)
        : typeof frontmatter.platforms === 'string' && frontmatter.platforms.trim() !== ''
          ? [frontmatter.platforms.trim()]
          : []
      const merged = Array.from(new Set([...current, meta.platform]))
      const listIdx = lines.findIndex((line) => /^platforms\s*:/.test(line))
      if (listIdx >= 0) {
        let endIdx = listIdx + 1
        while (endIdx < lines.length && /^\s*-\s+/.test(lines[endIdx]!)) {
          endIdx += 1
        }
        lines.splice(listIdx, endIdx - listIdx, `platforms: [${merged.join(', ')}]`)
      } else {
        lines.push(`platforms: [${merged.join(', ')}]`)
      }
    }

    const nextContent = `---\n${lines.join('\n')}\n---\n${body.startsWith('\n') ? body : `\n${body}`}`
    writeFileSync(entry.draftPath, nextContent, 'utf8')
    this.draftBaseline.set(entry.slug, nextContent)
    return this.getArticle(entry.slug)
  }

  saveAssetBuffer(slug: string, filename: string, buffer: Buffer): { asset: AssetInfo; slug: string } {
    const ext = assertImageExtension(filename)
    const bundle = this.ensureBundle(slug)
    const base = sanitizeSlug(basename(filename, ext))
    const assetsDir = join(bundle.dirPath, 'assets')
    let targetName = `${base}${ext}`
    let counter = 2
    while (existsSync(join(assetsDir, targetName))) {
      targetName = `${base}-${counter}${ext}`
      counter += 1
    }
    const targetPath = assertInside(assetsDir, join(assetsDir, targetName))
    writeFileSync(targetPath, buffer)
    const st = statSync(targetPath)
    return {
      slug: bundle.slug,
      asset: {
        id: targetName,
        name: targetName,
        source: 'article',
        relativePath: `assets/${targetName}`,
        sizeBytes: st.size,
        updatedAt: st.mtime.toISOString(),
        url: `${this.routePrefix}/api/articles/${encodeURIComponent(bundle.slug)}/assets/${encodeURIComponent(targetName)}`,
      },
    }
  }

  importExtraAsset(slug: string, extraId: string): { asset: AssetInfo; slug: string } {
    const resolved = this.resolveExtraAssetPath(extraId)
    const ext = assertImageExtension(resolved)
    const bundle = this.ensureBundle(slug)
    const assetsDir = join(bundle.dirPath, 'assets')
    const base = sanitizeSlug(basename(resolved, ext))
    let targetName = `${base}${ext}`
    let counter = 2
    while (existsSync(join(assetsDir, targetName))) {
      targetName = `${base}-${counter}${ext}`
      counter += 1
    }
    const targetPath = assertInside(assetsDir, join(assetsDir, targetName))
    copyFileSync(resolved, targetPath)
    const st = statSync(targetPath)
    return {
      slug: bundle.slug,
      asset: {
        id: targetName,
        name: targetName,
        source: 'article',
        relativePath: `assets/${targetName}`,
        sizeBytes: st.size,
        updatedAt: st.mtime.toISOString(),
        url: `${this.routePrefix}/api/articles/${encodeURIComponent(bundle.slug)}/assets/${encodeURIComponent(targetName)}`,
      },
    }
  }

  deleteAsset(slug: string, assetName: string): void {
    const entry = this.resolveArticleEntry(slug)
    if (entry.kind !== 'bundle') {
      throw new MediaStationError(404, 'ASSET_NOT_FOUND', 'Asset not found')
    }
    const safeName = assertSafeName(assetName, 'asset name')
    assertImageExtension(safeName)
    const assetsDir = join(entry.dirPath, 'assets')
    const target = assertInside(assetsDir, join(assetsDir, safeName))
    if (!existsSync(target)) {
      throw new MediaStationError(404, 'ASSET_NOT_FOUND', `Asset "${assetName}" not found`)
    }
    assertRealInside(assetsDir, target)
    rmSync(target)
  }

  resolveArticleAssetPath(slug: string, assetName: string): string {
    const entry = this.resolveArticleEntry(slug)
    if (entry.kind !== 'bundle') {
      throw new MediaStationError(404, 'ASSET_NOT_FOUND', 'Asset not found')
    }
    const safeName = assertSafeName(assetName, 'asset name')
    assertImageExtension(safeName)
    const assetsDir = join(entry.dirPath, 'assets')
    const target = assertInside(assetsDir, join(assetsDir, safeName))
    if (!existsSync(target) || !statSync(target).isFile()) {
      throw new MediaStationError(404, 'ASSET_NOT_FOUND', `Asset "${assetName}" not found`)
    }
    const realTarget = assertRealInside(assetsDir, target)
    assertImageExtension(realTarget)
    return realTarget
  }

  resolveExtraAssetPath(extraId: string): string {
    const decoded = Buffer.from(extraId, 'base64url').toString('utf8')
    if (decoded.includes('\0')) {
      throw new MediaStationError(400, 'INVALID_ASSET_ID', 'Invalid extra asset id')
    }
    const sepIdx = decoded.indexOf(':')
    if (sepIdx === -1) {
      throw new MediaStationError(400, 'INVALID_ASSET_ID', 'Invalid extra asset id')
    }
    const idxPart = decoded.slice(0, sepIdx)
    if (!/^\d+$/.test(idxPart)) {
      throw new MediaStationError(400, 'INVALID_ASSET_ID', 'Invalid extra asset root index')
    }
    const dirIdx = Number(idxPart)
    const relPath = decoded.slice(sepIdx + 1)
    if (!relPath || relPath.startsWith('/') || relPath.startsWith('\\')) {
      throw new MediaStationError(400, 'INVALID_ASSET_ID', 'Invalid extra asset relative path')
    }
    const extraDirs = this.getExtraAssetDirs()
    const baseDir = extraDirs[dirIdx]
    if (!baseDir || !existsSync(baseDir)) {
      throw new MediaStationError(404, 'ASSET_NOT_FOUND', 'Extra asset root not found')
    }
    const lexicalTarget = assertInside(baseDir, join(baseDir, relPath))
    assertImageExtension(lexicalTarget)
    if (!existsSync(lexicalTarget) || !statSync(lexicalTarget).isFile()) {
      throw new MediaStationError(404, 'ASSET_NOT_FOUND', 'Extra asset not found')
    }
    const realTarget = assertRealInside(baseDir, lexicalTarget)
    assertImageExtension(realTarget)
    return realTarget
  }

  private writeSnapshot(dirPath: string, content: string, label: string, source: SnapshotSource): DraftSnapshot {
    const historyDir = join(dirPath, '.history')
    mkdirSync(historyDir, { recursive: true })
    const now = new Date()
    const id = `${now.getTime()}-${Math.random().toString(36).slice(2, 7)}`
    const snapshot: DraftSnapshot = {
      id,
      createdAt: now.toISOString(),
      label,
      source,
      content,
    }
    writeFileSync(join(historyDir, `${id}.json`), `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
    return snapshot
  }

  private listSnapshots(dirPath: string): DraftSnapshot[] {
    const historyDir = join(dirPath, '.history')
    if (!existsSync(historyDir)) return []
    const files = readdirSync(historyDir).filter((f) => f.endsWith('.json'))
    const result: DraftSnapshot[] = []
    for (const file of files) {
      try {
        const parsed = JSON.parse(readFileSync(join(historyDir, file), 'utf8')) as DraftSnapshot
        if (parsed && typeof parsed.id === 'string' && typeof parsed.content === 'string') {
          result.push(parsed)
        }
      } catch {
      }
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  private listBundleAssets(slug: string, dirPath: string): AssetInfo[] {
    const assetsDir = join(dirPath, 'assets')
    if (!existsSync(assetsDir)) return []
    const files = readdirSync(assetsDir)
    const assets: AssetInfo[] = []
    for (const file of files) {
      if (!IMAGE_EXTENSIONS.has(extname(file).toLowerCase())) continue
      const fullPath = join(assetsDir, file)
      try {
        const st = statSync(fullPath)
        if (!st.isFile()) continue
        assertRealInside(assetsDir, fullPath)
        assets.push({
          id: file,
          name: file,
          source: 'article',
          relativePath: `assets/${file}`,
          sizeBytes: st.size,
          updatedAt: st.mtime.toISOString(),
          url: `${this.routePrefix}/api/articles/${encodeURIComponent(slug)}/assets/${encodeURIComponent(file)}`,
        })
      } catch {
      }
    }
    return assets.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  private scanExtraAssets(): AssetInfo[] {
    const extraDirs = this.getExtraAssetDirs()
    const results: AssetInfo[] = []
    extraDirs.forEach((rawDir, dirIdx) => {
      const rootDir = resolve(rawDir)
      if (!existsSync(rootDir)) return
      try {
        if (!statSync(rootDir).isDirectory()) return
      } catch {
        return
      }
      const walk = (dir: string, depth: number): void => {
        if (depth > 3 || results.length >= 60) return
        let entries
        try {
          entries = readdirSync(dir, { withFileTypes: true })
        } catch {
          return
        }
        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue
          const full = join(dir, entry.name)
          try {
            if (entry.isDirectory()) {
              walk(full, depth + 1)
            } else if (entry.isFile() && IMAGE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
              const st = statSync(full)
              assertRealInside(rootDir, full)
              const rel = relative(rootDir, full)
              const id = Buffer.from(`${dirIdx}:${rel}`, 'utf8').toString('base64url')
              results.push({
                id,
                name: entry.name,
                source: 'extra',
                relativePath: rel,
                sizeBytes: st.size,
                updatedAt: st.mtime.toISOString(),
                url: `${this.routePrefix}/api/extra-assets/${encodeURIComponent(id)}`,
              })
            }
          } catch {
          }
        }
      }
      walk(rootDir, 0)
    })
    return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  private readLatestAiCheck(dirPath: string): AiCheckReport | null {
    const path = join(dirPath, 'checks', 'ai-check.json')
    if (!existsSync(path)) return null
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as AiCheckReport
    } catch {
      return null
    }
  }

  private readLatestAigcCheck(dirPath: string): AigcDetectionReport | null {
    const path = join(dirPath, 'checks', 'aigc-check.json')
    if (!existsSync(path)) return null
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as AigcDetectionReport
      if (
        parsed === null
        || typeof parsed !== 'object'
        || typeof parsed.contentFingerprint !== 'string'
        || !Array.isArray(parsed.segments)
      ) {
        return null
      }
      return parsed
    } catch {
      return null
    }
  }

  saveAigcCheck(slug: string, report: AigcDetectionReport): ArticleDetail {
    const bundle = this.ensureBundle(slug)
    const checksDir = assertInside(bundle.dirPath, join(bundle.dirPath, 'checks'))
    mkdirSync(checksDir, { recursive: true })
    const target = assertInside(bundle.dirPath, join(checksDir, 'aigc-check.json'))
    writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    return this.getArticle(bundle.slug)
  }

  private readSkillRuns(dirPath: string): SkillRunRecord[] {
    const path = join(dirPath, 'checks', 'skill-runs.json')
    if (!existsSync(path)) return []
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
      return Array.isArray(parsed) ? (parsed as SkillRunRecord[]) : []
    } catch {
      return []
    }
  }

  private assertValidCardChannel(channel: string): CardChannel {
    if (!VALID_CARD_CHANNELS.has(channel as CardChannel)) {
      throw new MediaStationError(400, 'INVALID_CARD_CHANNEL', `Invalid card channel "${channel}"`)
    }
    return channel as CardChannel
  }

  private cardDeckDirectoryHasContent(dirPath: string): boolean {
    if (!existsSync(dirPath)) return false
    if (existsSync(join(dirPath, 'index.html')) || existsSync(join(dirPath, 'meta.json'))) return true
    const outputDir = join(dirPath, 'output')
    if (!existsSync(outputDir)) return false
    try {
      return readdirSync(outputDir).some((name) => IMAGE_EXTENSIONS.has(extname(name).toLowerCase()))
    } catch {
      return false
    }
  }

  private cardDeckStateHasContent(deck: CardDeckState): boolean {
    return deck.hasHtml || deck.meta !== null || deck.images.length > 0
  }

  private resolveCardDeckDirectory(dirPath: string, safeChannel: CardChannel): string {
    const effectiveChannel = safeChannel === 'wechat-tuwen' ? 'xiaohongshu' : safeChannel
    const canonical = assertInside(dirPath, join(dirPath, 'cards', effectiveChannel))
    if (effectiveChannel === 'xiaohongshu') {
      const legacy = assertInside(dirPath, join(dirPath, 'cards', 'wechat-tuwen'))
      if (!this.cardDeckDirectoryHasContent(canonical) && this.cardDeckDirectoryHasContent(legacy)) {
        return legacy
      }
    }
    return canonical
  }

  getCardDeckDirectory(slug: string, channel: string, options?: { createIfMissing?: boolean }): string {
    const safeChannel = this.assertValidCardChannel(channel)
    const bundle = this.ensureBundle(slug)
    const cardsDir = this.resolveCardDeckDirectory(bundle.dirPath, safeChannel)
    if (options?.createIfMissing) {
      mkdirSync(cardsDir, { recursive: true })
    }
    return cardsDir
  }

  writeCardMeta(slug: string, channel: string, meta: { styleId: string; paletteId: string }): void {
    const deckDir = this.getCardDeckDirectory(slug, channel, { createIfMissing: true })
    const payload: CardDeckMeta = {
      styleId: meta.styleId,
      paletteId: meta.paletteId,
      updatedAt: new Date().toISOString(),
    }
    writeFileSync(join(deckDir, 'meta.json'), `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  }

  recordWechatValidated(slug: string): void {
    const entry = this.resolveArticleEntry(slug)
    if (entry.kind !== 'bundle') return
    const platformsDir = join(entry.dirPath, 'platforms')
    const metaPath = join(platformsDir, 'wechat-meta.json')
    const existing = this.readWechatMeta(entry.dirPath)
    if (!existing && !existsSync(join(platformsDir, 'wechat.html'))) return
    mkdirSync(platformsDir, { recursive: true })
    const payload: WechatPlatformMeta = {
      styleId: existing?.styleId ?? '',
      paletteId: existing?.paletteId ?? '',
      updatedAt: existing?.updatedAt ?? new Date().toISOString(),
      validatedAt: new Date().toISOString(),
    }
    writeFileSync(metaPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  }

  resolveCardOutputImagePath(slug: string, channel: string, filename: string): string {
    const safeChannel = this.assertValidCardChannel(channel)
    const entry = this.resolveArticleEntry(slug)
    if (entry.kind !== 'bundle') {
      throw new MediaStationError(404, 'CARD_IMAGE_NOT_FOUND', 'Card image not found')
    }
    const safeName = assertSafeName(filename, 'card image')
    assertImageExtension(safeName)
    const deckDir = this.resolveCardDeckDirectory(entry.dirPath, safeChannel)
    const outputDir = join(deckDir, 'output')
    const target = assertInside(outputDir, join(outputDir, safeName))
    if (!existsSync(target) || !statSync(target).isFile()) {
      throw new MediaStationError(404, 'CARD_IMAGE_NOT_FOUND', `Card image "${filename}" not found`)
    }
    return assertRealInside(outputDir, target)
  }

  promoteCardImageAsCover(slug: string, channel: string, filename: string): { asset: AssetInfo; slug: string } {
    const srcPath = this.resolveCardOutputImagePath(slug, channel, filename)
    const buf = readFileSync(srcPath)
    const ext = extname(srcPath).toLowerCase() || '.png'
    const baseName = `cover-${sanitizeSlug(basename(filename, ext))}-${Date.now()}${ext}`
    return this.saveAssetBuffer(slug, baseName, buf)
  }

  private emptyCardsState(): Record<CardChannel, CardDeckState> {
    return {
      'wechat-cover': { channel: 'wechat-cover', hasHtml: false, meta: null, images: [], pairPreviewUrl: null },
      xiaohongshu: { channel: 'xiaohongshu', hasHtml: false, meta: null, images: [], pairPreviewUrl: null },
      'wechat-tuwen': { channel: 'wechat-tuwen', hasHtml: false, meta: null, images: [], pairPreviewUrl: null },
    }
  }

  private readCards(slug: string, dirPath: string): Record<CardChannel, CardDeckState> {
    const result = this.emptyCardsState()
    const channels: readonly CardChannel[] = ['wechat-cover', 'xiaohongshu', 'wechat-tuwen']
    for (const channel of channels) {
      const deckDir = join(dirPath, 'cards', channel)
      const htmlPath = join(deckDir, 'index.html')
      const metaPath = join(deckDir, 'meta.json')
      const outputDir = join(deckDir, 'output')
      let meta: CardDeckMeta | null = null
      if (existsSync(metaPath)) {
        try {
          const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as Partial<CardDeckMeta>
          if (typeof parsed.styleId === 'string' && typeof parsed.paletteId === 'string') {
            meta = {
              styleId: parsed.styleId,
              paletteId: parsed.paletteId,
              updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
            }
          }
        } catch (err) {
          console.warn(`[media-station] failed to read card meta "${metaPath}":`, err)
        }
      }
      const images: CardImageInfo[] = []
      let pairPreviewUrl: string | null = null
      if (existsSync(outputDir)) {
        try {
          const files = readdirSync(outputDir).sort((a, b) => a.localeCompare(b))
          for (const file of files) {
            if (!IMAGE_EXTENSIONS.has(extname(file).toLowerCase())) continue
            const full = join(outputDir, file)
            const st = statSync(full)
            if (!st.isFile()) continue
            assertRealInside(outputDir, full)
            const url = `${this.routePrefix}/api/articles/${encodeURIComponent(slug)}/cards/${encodeURIComponent(channel)}/output/${encodeURIComponent(file)}?v=${st.mtimeMs}`
            if (file === 'wechat-cover-pair-preview.png') {
              if (channel === 'wechat-cover') {
                pairPreviewUrl = url
              }
              continue
            }
            images.push({
              id: file,
              name: file,
              url,
              updatedAt: st.mtime.toISOString(),
            })
          }
        } catch (err) {
          console.warn(`[media-station] failed to scan card outputs "${outputDir}":`, err)
        }
      }
      result[channel] = {
        channel,
        hasHtml: existsSync(htmlPath),
        meta,
        images,
        pairPreviewUrl,
      }
    }
    if (
      !this.cardDeckStateHasContent(result.xiaohongshu)
      && this.cardDeckStateHasContent(result['wechat-tuwen'])
    ) {
      result.xiaohongshu = { ...result['wechat-tuwen'], channel: 'xiaohongshu' }
    }
    return result
  }

  private readWechatMeta(dirPath: string): WechatPlatformMeta | null {
    const metaPath = join(dirPath, 'platforms', 'wechat-meta.json')
    if (!existsSync(metaPath)) return null
    try {
      const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as Partial<WechatPlatformMeta>
      if (typeof parsed.styleId === 'string') {
        return {
          styleId: parsed.styleId,
          paletteId: typeof parsed.paletteId === 'string' ? parsed.paletteId : '',
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
          ...(typeof parsed.validatedAt === 'string' ? { validatedAt: parsed.validatedAt } : {}),
        }
      }
    } catch (err) {
      console.warn(`[media-station] failed to read wechat meta "${metaPath}":`, err)
    }
    return null
  }

  private readPublishPrep(dirPath: string): PublishPrepState {
    const state = emptyPublishPrepState()
    const filePath = join(dirPath, 'publish-prep.json')
    if (!existsSync(filePath)) return state
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
      if (parsed === null || typeof parsed !== 'object') return state
      const source = parsed as Record<string, unknown>
      const aliasVersion = typeof source.channelAliasVersion === 'number'
        ? source.channelAliasVersion
        : 0
      for (const channel of PUBLISH_CHANNELS) {
        const slot = source[channel]
        if (slot === null || typeof slot !== 'object') continue
        const record = slot as Record<string, unknown>
        state[channel] = {
          brief: normalizePublishBrief(record.brief),
          plan: normalizePublishPlan(record.plan),
        }
      }
      if (aliasVersion < 1) {
        const canonical = state.xiaohongshu
        const legacy = state['wechat-tuwen']
        state.xiaohongshu = {
          brief: canonical.brief ?? legacy.brief,
          plan: canonical.plan ?? legacy.plan,
        }
      }
    } catch (err) {
      console.warn(`[media-station] failed to read publish prep "${filePath}":`, err)
    }
    return state
  }

  private writePublishPrep(dirPath: string, state: PublishPrepState): void {
    writeFileSync(join(dirPath, 'publish-prep.json'), `${JSON.stringify({
      ...state,
      channelAliasVersion: 1,
    }, null, 2)}\n`, 'utf8')
  }

  private readPlatforms(dirPath: string): PlatformOutputs {
    const platformsDir = join(dirPath, 'platforms')
    const wechatPath = join(platformsDir, 'wechat.html')
    const xhsPath = join(platformsDir, 'xiaohongshu.md')
    const tuwenPath = join(platformsDir, 'wechat-tuwen.md')

    const xiaohongshu = existsSync(xhsPath) ? readFileSync(xhsPath, 'utf8') : ''
    const wechatTuwen = existsSync(tuwenPath) ? readFileSync(tuwenPath, 'utf8') : ''
    return {
      wechatHtml: existsSync(wechatPath) ? readFileSync(wechatPath, 'utf8') : '',
      wechatMeta: this.readWechatMeta(dirPath),
      xiaohongshu: existsSync(xhsPath) ? xiaohongshu : wechatTuwen,
      wechatTuwen,
    }
  }
}
