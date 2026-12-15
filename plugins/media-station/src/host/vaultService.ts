import { existsSync, lstatSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  ArticleDetail,
  AssembleTopicResult,
  DraftFromDocRequest,
  InboxItem,
  InboxTriageResult,
  SearchScope,
  SyncVaultIndexResult,
  TriageInboxRequest,
  VaultDocumentDetail,
  VaultLintBundle,
  VaultOverviewSnapshot,
  VaultSaveDocResponse,
  VaultSearchResult,
  WikiLintResult,
  WriteHealthReportResult,
} from '../shared/api.js'
import { normalizeLineEndings } from '../shared/draftBlocks.js'
import { runDraftLint } from '../vault/draftLint.js'
import { formatLocalDate, formatLocalDateTime } from '../vault/fsWalk.js'
import { archiveInbox, listInbox } from '../vault/inboxTriage.js'
import { runRawLedger } from '../vault/rawLedger.js'
import { buildVaultSnapshot, readDocumentDetail } from '../vault/snapshot.js'
import { assembleTopic } from '../vault/wikiAssemble.js'
import { runLintAnalysis, writeHealthReport } from '../vault/wikiLint.js'
import { searchVault, VALID_SEARCH_SCOPES } from '../vault/wikiSearch.js'
import type { ArticleStore } from './articles.js'
import { MediaStationError } from './errors.js'

const FORBIDDEN_SEGMENTS = new Set(['.git', '.history', 'node_modules'])
const VAULT_ASSET_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'])

function isForbiddenSegment(segment: string): boolean {
  const lower = segment.toLowerCase()
  return FORBIDDEN_SEGMENTS.has(lower) || lower === '.env' || lower.startsWith('.env.')
}

function hasForbiddenSegment(relPosix: string): boolean {
  return relPosix.split('/').some(isForbiddenSegment)
}

function isInsideDir(root: string, target: string): boolean {
  const r = resolve(root)
  const t = resolve(target)
  return t === r || t.startsWith(`${r}${sep}`)
}

function emptyWikiLint(wikiDir: string): WikiLintResult {
  return {
    generatedAt: formatLocalDateTime(),
    wikiDir,
    totalPages: 0,
    typeCounts: {},
    severityCounts: {},
    categoryCounts: {},
    issues: [],
    compilePriority: [],
    graph: {
      nodes: [],
      edges: [],
      communities: [],
      bridgeNodes: [],
      sparseCommunities: [],
      surprisingConnections: [],
    },
    vaultStats: {
      inbox_to_process: 0,
      inbox_topics: 0,
      raw_articles: 0,
      raw_clips: 0,
      raw_podcasts: 0,
      me_total: 0,
      me_categories: {},
      me_status: {},
      outputs_daily: 0,
      outputs_drafts: 0,
      outputs_qa: 0,
      outputs_health: 0,
      memory_daily: 0,
    },
    syncedFiles: [],
  }
}

export class VaultService {
  private readonly getVaultDir: () => string
  private readonly articles: ArticleStore

  constructor(getVaultDir: () => string, articles: ArticleStore) {
    this.getVaultDir = getVaultDir
    this.articles = articles
  }

  private getRealVaultRoot(): string {
    const rawRoot = resolve(this.getVaultDir())
    if (!existsSync(rawRoot) || !statSync(rawRoot).isDirectory()) {
      throw new MediaStationError(404, 'VAULT_NOT_FOUND', `Vault directory not found: ${rawRoot}`)
    }
    return realpathSync(rawRoot)
  }

  private safeListInbox(vaultRoot: string): InboxItem[] {
    const inboxDir = join(vaultRoot, '00_Inbox', 'To_Process')
    if (!existsSync(inboxDir) || !statSync(inboxDir).isDirectory()) {
      return []
    }
    return listInbox(vaultRoot).items
  }

  private safeRunWikiLint(vaultRoot: string, syncIndex: boolean): WikiLintResult {
    const wikiDir = join(vaultRoot, '20_Wiki')
    if (!existsSync(wikiDir) || !statSync(wikiDir).isDirectory()) {
      return emptyWikiLint(wikiDir)
    }
    return runLintAnalysis(wikiDir, { syncIndex })
  }

  private resolveDocForRead(vaultRoot: string, rawPath: string): { absPath: string; relPath: string } {
    if (!rawPath || rawPath.includes('\0')) {
      throw new MediaStationError(400, 'INVALID_PATH', 'Document path is required')
    }
    const normalized = rawPath.replace(/\\/g, '/')
    if (normalized.startsWith('/') || isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized)) {
      throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Absolute path is not allowed')
    }
    const candidate = resolve(vaultRoot, normalized)
    if (!isInsideDir(vaultRoot, candidate) || candidate === vaultRoot) {
      throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Document path escapes vault root')
    }
    const candidateRel = relative(vaultRoot, candidate).replace(/\\/g, '/')
    if (hasForbiddenSegment(candidateRel)) {
      throw new MediaStationError(403, 'FORBIDDEN_PATH', `Reading "${candidateRel}" is forbidden`)
    }
    if (!candidateRel.toLowerCase().endsWith('.md')) {
      throw new MediaStationError(400, 'INVALID_DOC_EXTENSION', 'Only .md documents can be read')
    }
    try {
      lstatSync(candidate)
    } catch {
      throw new MediaStationError(404, 'DOC_NOT_FOUND', `Document "${rawPath}" not found`)
    }
    let realTarget: string
    try {
      realTarget = realpathSync(candidate)
    } catch {
      throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Symlink target cannot be resolved inside vault')
    }
    if (!isInsideDir(vaultRoot, realTarget) || realTarget === vaultRoot) {
      throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Document path escapes vault root via symlink')
    }
    const realRel = relative(vaultRoot, realTarget).replace(/\\/g, '/')
    if (hasForbiddenSegment(realRel)) {
      throw new MediaStationError(403, 'FORBIDDEN_PATH', `Reading "${realRel}" is forbidden`)
    }
    if (!realRel.toLowerCase().endsWith('.md')) {
      throw new MediaStationError(400, 'INVALID_DOC_EXTENSION', 'Only .md documents can be read')
    }
    if (!statSync(realTarget).isFile()) {
      throw new MediaStationError(404, 'DOC_NOT_FOUND', `Document "${rawPath}" is not a file`)
    }
    return {
      absPath: realTarget,
      relPath: realRel,
    }
  }

  private resolveDocForWrite(vaultRoot: string, rawPath: string): { absPath: string; relPath: string } {
    if (!rawPath || rawPath.includes('\0')) {
      throw new MediaStationError(400, 'INVALID_PATH', 'Document path is required')
    }
    const normalized = rawPath.replace(/\\/g, '/')
    if (normalized.startsWith('/') || isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized)) {
      throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Absolute path is not allowed')
    }
    const candidate = resolve(vaultRoot, normalized)
    if (!isInsideDir(vaultRoot, candidate) || candidate === vaultRoot) {
      throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Document path escapes vault root')
    }
    const relPosix = relative(vaultRoot, candidate).replace(/\\/g, '/')
    if (hasForbiddenSegment(relPosix)) {
      throw new MediaStationError(403, 'FORBIDDEN_PATH', `Writing to "${relPosix}" is forbidden`)
    }
    if (!relPosix.toLowerCase().endsWith('.md')) {
      throw new MediaStationError(400, 'INVALID_DOC_EXTENSION', 'Only .md documents can be written')
    }

    let cursor = dirname(candidate)
    while (!existsSync(cursor)) {
      const parent = dirname(cursor)
      if (parent === cursor) break
      cursor = parent
    }
    if (!isInsideDir(vaultRoot, cursor)) {
      throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Target ancestor escapes vault root')
    }
    const realAncestor = realpathSync(cursor)
    if (!isInsideDir(vaultRoot, realAncestor)) {
      throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Ancestor symlink escapes vault root')
    }

    let existsOrSymlink = false
    try {
      lstatSync(candidate)
      existsOrSymlink = true
    } catch {
      existsOrSymlink = false
    }
    if (existsOrSymlink) {
      let realTarget: string
      try {
        realTarget = realpathSync(candidate)
      } catch {
        throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Symlink target cannot be resolved inside vault')
      }
      if (!isInsideDir(vaultRoot, realTarget) || realTarget === vaultRoot) {
        throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Target symlink escapes vault root')
      }
      const realRel = relative(vaultRoot, realTarget).replace(/\\/g, '/')
      if (hasForbiddenSegment(realRel)) {
        throw new MediaStationError(403, 'FORBIDDEN_PATH', `Writing to "${realRel}" is forbidden`)
      }
      if (!realRel.toLowerCase().endsWith('.md')) {
        throw new MediaStationError(400, 'INVALID_DOC_EXTENSION', 'Only .md documents can be written')
      }
      if (statSync(realTarget).isDirectory()) {
        throw new MediaStationError(400, 'INVALID_PATH', 'Target path is a directory')
      }
    }

    const tailRel = relative(cursor, candidate).replace(/\\/g, '/')
    const safeAbs = join(realAncestor, tailRel)
    if (!isInsideDir(vaultRoot, safeAbs) || safeAbs === vaultRoot) {
      throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Target path escapes vault root')
    }
    const safeRel = relative(vaultRoot, safeAbs).replace(/\\/g, '/')
    if (hasForbiddenSegment(safeRel)) {
      throw new MediaStationError(403, 'FORBIDDEN_PATH', `Writing to "${safeRel}" is forbidden`)
    }
    if (!safeRel.toLowerCase().endsWith('.md')) {
      throw new MediaStationError(400, 'INVALID_DOC_EXTENSION', 'Only .md documents can be written')
    }
    return {
      absPath: safeAbs,
      relPath: safeRel,
    }
  }

  getOverview(): VaultOverviewSnapshot {
    const vaultRoot = this.getRealVaultRoot()
    const snapshot = buildVaultSnapshot(vaultRoot)
    return {
      ...snapshot,
      draftLint: runDraftLint(vaultRoot),
      rawLedger: runRawLedger(vaultRoot),
      inboxItems: this.safeListInbox(vaultRoot),
    }
  }

  getDoc(relPath: string): VaultDocumentDetail {
    const vaultRoot = this.getRealVaultRoot()
    const resolved = this.resolveDocForRead(vaultRoot, relPath)
    const detail = readDocumentDetail(vaultRoot, resolved.relPath)
    if (!detail) {
      throw new MediaStationError(404, 'DOC_NOT_FOUND', `Document "${relPath}" not found`)
    }
    return detail
  }

  saveDoc(relPath: string, content: string): VaultSaveDocResponse {
    const vaultRoot = this.getRealVaultRoot()
    const resolved = this.resolveDocForWrite(vaultRoot, relPath)
    mkdirSync(dirname(resolved.absPath), { recursive: true })
    writeFileSync(resolved.absPath, normalizeLineEndings(content), 'utf8')

    let wikiIndexSynced = false
    if (resolved.relPath.startsWith('20_Wiki/') && resolved.relPath !== '20_Wiki/index.md') {
      const wikiDir = join(vaultRoot, '20_Wiki')
      if (existsSync(wikiDir) && statSync(wikiDir).isDirectory()) {
        runLintAnalysis(wikiDir, { syncIndex: true })
        wikiIndexSynced = true
      }
    }

    const detail = readDocumentDetail(vaultRoot, resolved.relPath)
    if (!detail) {
      throw new MediaStationError(500, 'READ_AFTER_WRITE_FAILED', `Failed to read saved document "${resolved.relPath}"`)
    }
    return {
      ...detail,
      wikiIndexSynced,
    }
  }

  resolveAsset(dirRel: string, src: string): string {
    const vaultRoot = this.getRealVaultRoot()
    if (!src || src.includes('\0') || dirRel.includes('\0')) {
      throw new MediaStationError(400, 'INVALID_ASSET_PATH', 'Asset path is required')
    }
    const cleanSrc = src.split(/[?#]/)[0]!.trim().replace(/\\/g, '/')
    if (!cleanSrc) {
      throw new MediaStationError(400, 'INVALID_ASSET_PATH', 'Asset path is empty')
    }
    if (/^(https?:|data:)/i.test(cleanSrc)) {
      throw new MediaStationError(400, 'INVALID_ASSET_PATH', 'External URL is not a local vault asset')
    }
    if (cleanSrc.startsWith('/') || isAbsolute(cleanSrc) || /^[A-Za-z]:/.test(cleanSrc)) {
      throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Absolute asset path is not allowed')
    }

    const cleanDir = dirRel.trim().replace(/\\/g, '/').replace(/^\/+/, '')
    const candidates: string[] = []
    if (cleanDir) {
      const baseDir = resolve(vaultRoot, cleanDir)
      if (!isInsideDir(vaultRoot, baseDir)) {
        throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Asset base directory escapes vault root')
      }
      candidates.push(resolve(baseDir, cleanSrc))
    }
    candidates.push(resolve(vaultRoot, cleanSrc))

    let sawEscape = false
    for (const candidate of candidates) {
      if (!isInsideDir(vaultRoot, candidate) || candidate === vaultRoot) {
        sawEscape = true
        continue
      }
      let existsOrSymlink = false
      try {
        lstatSync(candidate)
        existsOrSymlink = true
      } catch {
        existsOrSymlink = false
      }
      if (!existsOrSymlink) continue

      let realTarget: string
      try {
        realTarget = realpathSync(candidate)
      } catch {
        sawEscape = true
        continue
      }
      if (!isInsideDir(vaultRoot, realTarget) || realTarget === vaultRoot) {
        sawEscape = true
        continue
      }
      if (!statSync(realTarget).isFile()) continue

      const ext = extname(realTarget).toLowerCase()
      if (!VAULT_ASSET_EXTENSIONS.has(ext)) {
        throw new MediaStationError(400, 'UNSUPPORTED_IMAGE', `Unsupported asset extension "${ext}"`)
      }
      return realTarget
    }

    if (sawEscape) {
      throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Asset path escapes vault root')
    }
    throw new MediaStationError(404, 'ASSET_NOT_FOUND', `Asset "${src}" not found`)
  }

  search(query: string, scope: string = 'all', limit = 20): VaultSearchResult {
    const vaultRoot = this.getRealVaultRoot()
    if (!VALID_SEARCH_SCOPES.has(scope as SearchScope)) {
      throw new MediaStationError(400, 'INVALID_SCOPE', `Invalid search scope "${scope}"`)
    }
    if (!Number.isFinite(limit) || limit <= 0) {
      throw new MediaStationError(400, 'INVALID_LIMIT', 'Search limit must be a positive number')
    }
    return searchVault(vaultRoot, query, scope as SearchScope, Math.min(200, Math.trunc(limit)))
  }

  assemble(topic: string, limit = 24): AssembleTopicResult {
    const vaultRoot = this.getRealVaultRoot()
    const cleanTopic = topic.trim()
    if (!cleanTopic) {
      throw new MediaStationError(400, 'MISSING_TOPIC', 'Topic is required')
    }
    if (!Number.isFinite(limit) || limit <= 0) {
      throw new MediaStationError(400, 'INVALID_LIMIT', 'Assemble limit must be a positive number')
    }
    return assembleTopic(vaultRoot, cleanTopic, Math.min(200, Math.trunc(limit)))
  }

  getLintBundle(): VaultLintBundle {
    const vaultRoot = this.getRealVaultRoot()
    return {
      wikiLint: this.safeRunWikiLint(vaultRoot, false),
      draftLint: runDraftLint(vaultRoot),
      rawLedger: runRawLedger(vaultRoot),
      inboxItems: this.safeListInbox(vaultRoot),
    }
  }

  syncIndex(): SyncVaultIndexResult {
    const vaultRoot = this.getRealVaultRoot()
    const wikiDir = join(vaultRoot, '20_Wiki')
    if (!existsSync(wikiDir) || !statSync(wikiDir).isDirectory()) {
      throw new MediaStationError(404, 'WIKI_DIR_NOT_FOUND', '20_Wiki directory not found')
    }
    const lint = runLintAnalysis(wikiDir, { syncIndex: true })
    return {
      syncedFiles: lint.syncedFiles.map((absPath) => relative(vaultRoot, absPath).replace(/\\/g, '/')),
      lint,
    }
  }

  writeHealthReport(): WriteHealthReportResult {
    const vaultRoot = this.getRealVaultRoot()
    const lint = this.safeRunWikiLint(vaultRoot, false)
    const healthDir = join(vaultRoot, '30_Outputs', 'health')
    const absReport = writeHealthReport(lint, healthDir)
    return {
      path: relative(vaultRoot, absReport).replace(/\\/g, '/'),
      generatedAt: lint.generatedAt,
    }
  }

  triageInbox(req: TriageInboxRequest): InboxTriageResult {
    const vaultRoot = this.getRealVaultRoot()
    if (req.names) {
      for (const name of req.names) {
        if (!name || name.includes('/') || name.includes('\\') || name.includes('..') || name.includes('\0')) {
          throw new MediaStationError(400, 'INVALID_NAME', `Invalid inbox filename "${name}"`)
        }
      }
    }
    if (req.destSubdir !== undefined && req.destSubdir !== 'articles' && req.destSubdir !== 'clips') {
      throw new MediaStationError(400, 'INVALID_DEST', 'destSubdir must be "articles" or "clips"')
    }
    try {
      return archiveInbox(vaultRoot, {
        names: req.names,
        archiveBefore: req.archiveBefore,
        excludeChannels: req.excludeChannels,
        channels: req.channels,
        destSubdir: req.destSubdir,
        dryRun: req.dryRun,
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      throw new MediaStationError(400, 'TRIAGE_FAILED', msg)
    }
  }

  createDraftFromDoc(req: DraftFromDocRequest): ArticleDetail {
    const detail = this.getDoc(req.sourcePath)
    const docTitle = req.title?.trim() || detail.title || detail.stem
    const refKey = detail.path.startsWith('25_Me/') ? 'personal_cards' : 'sources'
    const today = formatLocalDate()

    const initialMarkdown = [
      '---',
      `title: ${JSON.stringify(docTitle)}`,
      `date: ${today}`,
      'status: draft',
      `${refKey}:`,
      `  - ${JSON.stringify(detail.path)}`,
      '---',
      '',
      `# ${docTitle}`,
      '',
      `> 来源：\`${detail.path}\`（[[${detail.stem}]]）`,
      '',
      '## 核心观点与结构',
      '',
      '- ',
      '',
      '## 正文初稿',
      '',
    ].join('\n')

    return this.articles.createArticle(docTitle, initialMarkdown)
  }
}
