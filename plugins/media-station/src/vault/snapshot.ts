import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import type { VaultLayer } from '../shared/api.js'
import {
  compareCodepoint,
  extractFrontmatter,
  extractWikilinks,
  normalizeKey,
} from './frontmatter.js'
import { collectMarkdownFiles, formatLocalDateTime } from './fsWalk.js'
import {
  buildTargetMap,
  loadWikiPages,
  resolveLinksAndBacklinks,
  runLintAnalysis,
  type VaultStats,
  type WikiLintResult,
  type WikiPage,
} from './wikiLint.js'

const HIDDEN_TOP_DIRS = new Set(['.git', '.assistant', 'scripts'])
const ROOT_DOCS = new Set(['00_Home.md', 'README.md', 'AGENTS.md', 'memory.md'])
const ME_CATEGORIES = new Set(['life-facts', 'opinions', 'insights', 'stories', 'lessons'])

export interface VaultDocSummary {
  path: string
  stem: string
  layer: VaultLayer
  folder: string
  title: string
  description: string
  type: string
  date: string
  status: string
  tags: string[]
  backlinkCount: number
  outlinkCount: number
}

export interface MeCardSummary {
  path: string
  category: string
  title: string
  description: string
  date: string
  status: string
  tags: string[]
  commodityIdea: string
  excerpt: string
}

export interface DailyOutputSummary {
  path: string
  title: string
  date: string
  excerpt: string
}

export interface MeGraphNode {
  id: string
  stem: string
  title: string
  type: string
  community: number
  inDegree: number
  outDegree: number
  degree: number
  tags: string[]
  isMe: true
}

export interface MeGraphEdge {
  source: string
  target: string
  direct: boolean
  weight: number
  crossLayer: true
}

export interface VaultTagCount {
  tag: string
  count: number
}

export interface VaultSnapshot {
  vaultRoot: string
  lint: WikiLintResult
  docs: VaultDocSummary[]
  tags: VaultTagCount[]
  meCards: MeCardSummary[]
  dailyOutputs: DailyOutputSummary[]
  meGraph: {
    nodes: MeGraphNode[]
    edges: MeGraphEdge[]
  }
  purposeMd: string
  logMd: string
  voiceSpecMd: string
}

export interface ResolvedOutlink {
  label: string
  path: string
}

export interface BacklinkEntry {
  path: string
  title: string
  layer: VaultLayer
  snippet: string
}

export interface TocHeading {
  level: number
  text: string
}

export interface VaultDocumentDetail {
  path: string
  absPath: string
  dirRel: string
  stem: string
  layer: VaultLayer
  title: string
  frontmatter: Record<string, unknown>
  body: string
  raw: string
  linkResolution: Record<string, string | null>
  resolvedOutlinks: ResolvedOutlink[]
  deadLinks: string[]
  backlinks: BacklinkEntry[]
  toc: TocHeading[]
  charCount: number
}

export function safeResolveUnder(vaultRootInput: string, relPath: string): string | null {
  const vaultRoot = resolve(vaultRootInput)
  let decoded: string
  try {
    decoded = decodeURIComponent(relPath || '')
  } catch {
    decoded = relPath || ''
  }
  const clean = decoded.replace(/^\/+/, '').replace(/\\/g, '/')
  if (!clean || clean.includes('\0')) return null

  const candidate = resolve(vaultRoot, clean)
  if (candidate !== vaultRoot && !candidate.startsWith(`${vaultRoot}${sep}`)) {
    return null
  }
  if (!existsSync(vaultRoot) || !existsSync(candidate)) {
    return null
  }
  try {
    const realRoot = realpathSync(vaultRoot)
    const realTarget = realpathSync(candidate)
    if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${sep}`)) {
      return null
    }
    return realTarget
  } catch {
    return null
  }
}

export function layerForPath(relPath: string): VaultLayer {
  const top = relPath.split('/', 1)[0] ?? ''
  if (ROOT_DOCS.has(relPath)) return 'root'
  const mapping: Record<string, VaultLayer> = {
    '20_Wiki': 'wiki',
    '25_Me': 'me',
    '10_Raw': 'raw',
    '00_Inbox': 'inbox',
    '30_Outputs': 'outputs',
    '99_System': 'system',
    memory: 'memory',
  }
  return mapping[top] ?? 'other'
}

function extractExcerpt(body: string, maxLen = 180): string {
  for (const line of body.split(/\r?\n/)) {
    const s = line.trim()
    if (!s || s.startsWith('#') || s.startsWith('---') || s.startsWith('<!--')) continue
    const clean = s.replace(/^>\s*/, '')
    return clean.length > maxLen ? `${clean.slice(0, maxLen)}...` : clean
  }
  return ''
}

function emptyVaultStats(): VaultStats {
  return {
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
  }
}

function asString(value: unknown): string {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

export function buildVaultSnapshot(vaultRootInput: string): VaultSnapshot {
  const vaultRoot = resolve(vaultRootInput)
  const wikiDir = join(vaultRoot, '20_Wiki')
  const hasWiki = existsSync(wikiDir)

  const lintData: WikiLintResult = hasWiki
    ? runLintAnalysis(wikiDir, { syncIndex: false })
    : {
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
        vaultStats: emptyVaultStats(),
        syncedFiles: [],
      }

  const wikiPages = hasWiki ? loadWikiPages(wikiDir) : []
  const targetMap = buildTargetMap(wikiPages)
  resolveLinksAndBacklinks(wikiPages, targetMap)
  const wikiByRel = new Map<string, WikiPage>()
  for (const p of wikiPages) {
    wikiByRel.set(`20_Wiki/${p.relPath}`, p)
  }

  const allDocs: VaultDocSummary[] = []
  const tagCounts = new Map<string, number>()
  const meCards: MeCardSummary[] = []
  const dailyOutputs: DailyOutputSummary[] = []

  const mdFiles = collectMarkdownFiles(vaultRoot, {
    excludeDirNames: HIDDEN_TOP_DIRS,
    excludePathParts: new Set(['_templates', 'assets']),
  })

  for (const mdPath of mdFiles) {
    const rel = relative(vaultRoot, mdPath).replace(/\\/g, '/')
    const topPart = rel.split('/', 1)[0] ?? ''
    if (HIDDEN_TOP_DIRS.has(topPart)) continue

    const content = readFileSync(mdPath, 'utf-8')
    const { frontmatter: fm, body } = extractFrontmatter(content)
    const stem = basename(mdPath, '.md')
    const title = asString(fm.title) || stem
    const desc = asString(fm.description)
    const layer = layerForPath(rel)
    const pageType = (asString(fm.type) || layer).toLowerCase()
    const date = asString(fm.date ?? fm.updated)
    const status = asString(fm.status)
    const rawTags = Array.isArray(fm.tags) ? fm.tags : []
    const tags = rawTags.map((t) => asString(t)).filter(Boolean)

    if (layer === 'wiki' || layer === 'me') {
      for (const t of tags) {
        tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1)
      }
    }

    const wikiMeta = wikiByRel.get(rel)
    const backlinkCount = wikiMeta ? wikiMeta.backlinks.length : 0
    const outlinkCount = wikiMeta ? wikiMeta.resolvedOutlinks.length : 0
    const parentRel = relative(vaultRoot, dirname(mdPath)).replace(/\\/g, '/')

    allDocs.push({
      path: rel,
      stem,
      layer,
      folder: parentRel === '' ? '.' : parentRel,
      title,
      description: desc,
      type: pageType,
      date,
      status,
      tags,
      backlinkCount,
      outlinkCount,
    })

    if (layer === 'me') {
      const meRel = relative(join(vaultRoot, '25_Me'), mdPath).replace(/\\/g, '/')
      const meParts = meRel.split('/')
      const sub = meParts[0] ?? ''
      if (meParts.length >= 2 && ME_CATEGORIES.has(sub)) {
        meCards.push({
          path: rel,
          category: sub,
          title,
          description: desc,
          date,
          status: status || 'seed',
          tags,
          commodityIdea: asString(fm.commodity_idea),
          excerpt: extractExcerpt(body, 200),
        })
      }
    }

    if (rel.startsWith('30_Outputs/daily/') && basename(mdPath) !== 'README.md') {
      dailyOutputs.push({
        path: rel,
        title,
        date: date || stem.slice(0, 10),
        excerpt: extractExcerpt(body, 220),
      })
    }
  }

  const meGraphNodes: MeGraphNode[] = []
  const meGraphEdges: MeGraphEdge[] = []
  for (const card of meCards) {
    const meId = card.path
    const cardPath = join(vaultRoot, meId)
    const { frontmatter: fm, body } = extractFrontmatter(readFileSync(cardPath, 'utf-8'))
    const links = [
      ...extractWikilinks(body),
      ...extractWikilinks(asString(fm.commodity_idea)),
    ]
    const matchedTargets = new Set<string>()
    for (const rawLink of links) {
      const k = normalizeKey(rawLink)
      const t = targetMap.get(k) ?? targetMap.get(k.split('/').pop() ?? '')
      if (t && !matchedTargets.has(t.relPath)) {
        matchedTargets.add(t.relPath)
        meGraphEdges.push({
          source: meId,
          target: t.relPath,
          direct: true,
          weight: 2.5,
          crossLayer: true,
        })
      }
    }
    meGraphNodes.push({
      id: meId,
      stem: basename(meId, '.md'),
      title: card.title,
      type: `me:${card.category}`,
      community: -1,
      inDegree: 0,
      outDegree: matchedTargets.size,
      degree: matchedTargets.size,
      tags: card.tags,
      isMe: true,
    })
  }

  const readOptional = (rel: string): string => {
    const p = join(vaultRoot, rel)
    if (!existsSync(p)) return ''
    const { body } = extractFrontmatter(readFileSync(p, 'utf-8'))
    return body.trim()
  }

  dailyOutputs.sort((a, b) => compareCodepoint(b.path, a.path))
  meCards.sort((a, b) => compareCodepoint(b.date, a.date) || compareCodepoint(b.path, a.path))

  const sortedTags: VaultTagCount[] = Array.from(tagCounts.entries())
    .sort((a, b) => (b[1] - a[1]) || compareCodepoint(a[0], b[0]))
    .slice(0, 60)
    .map(([tag, count]) => ({ tag, count }))

  return {
    vaultRoot,
    lint: lintData,
    docs: allDocs,
    tags: sortedTags,
    meCards,
    dailyOutputs,
    meGraph: {
      nodes: meGraphNodes,
      edges: meGraphEdges,
    },
    purposeMd: readOptional('20_Wiki/purpose.md'),
    logMd: readOptional('20_Wiki/log.md'),
    voiceSpecMd: readOptional('25_Me/voice/VOICE_SPEC.md'),
  }
}

export function readDocumentDetail(vaultRootInput: string, relPath: string): VaultDocumentDetail | null {
  const vaultRoot = resolve(vaultRootInput)
  const target = safeResolveUnder(vaultRoot, relPath)
  if (!target || !statSync(target).isFile()) {
    return null
  }

  const realRoot = realpathSync(vaultRoot)
  const rel = relative(realRoot, target).replace(/\\/g, '/')
  const raw = readFileSync(target, 'utf-8')
  const { frontmatter: fm, body } = extractFrontmatter(raw)
  const stem = basename(target, '.md')
  const title = asString(fm.title) || stem

  const wikiDir = join(vaultRoot, '20_Wiki')
  const wikiPages = existsSync(wikiDir) ? loadWikiPages(wikiDir) : []
  const targetMap = buildTargetMap(wikiPages)
  resolveLinksAndBacklinks(wikiPages, targetMap)

  const stemToVaultRel = new Map<string, string>()
  const setDefault = (key: string, value: string): void => {
    if (key && !stemToVaultRel.has(key)) stemToVaultRel.set(key, value)
  }

  for (const p of wikiPages) {
    const fullRel = `20_Wiki/${p.relPath}`
    for (const k of [p.stem, p.title, p.relPath]) {
      const nk = normalizeKey(k)
      setDefault(nk, fullRel)
      setDefault(nk.split('/').pop() ?? '', fullRel)
    }
  }

  const allMd = collectMarkdownFiles(vaultRoot, { excludeDirNames: HIDDEN_TOP_DIRS })
  for (const md of allMd) {
    const r = relative(vaultRoot, md).replace(/\\/g, '/')
    setDefault(normalizeKey(basename(md, '.md')), r)
    setDefault(normalizeKey(r), r)
  }

  const rawLinks = extractWikilinks(body)
  if (fm.commodity_idea) {
    rawLinks.push(...extractWikilinks(String(fm.commodity_idea)))
  }
  if (fm.source) {
    rawLinks.push(...extractWikilinks(String(fm.source)))
  }
  if (Array.isArray(fm.related)) {
    for (const item of fm.related) {
      const s = asString(item)
      if (s.includes('[[')) {
        rawLinks.push(...extractWikilinks(s))
      } else if (s) {
        rawLinks.push(s)
      }
    }
  }

  const linkResolution: Record<string, string | null> = {}
  const resolvedOutlinks: ResolvedOutlink[] = []
  const deadLinks: string[] = []
  const seenOut = new Set<string>()
  const seenDead = new Set<string>()

  for (const rawTarget of rawLinks) {
    const nk = normalizeKey(rawTarget)
    const dest = stemToVaultRel.get(nk) ?? stemToVaultRel.get(nk.split('/').pop() ?? '') ?? null
    linkResolution[rawTarget] = dest
    if (dest && dest !== rel) {
      if (!seenOut.has(dest)) {
        seenOut.add(dest)
        resolvedOutlinks.push({ label: rawTarget, path: dest })
      }
    } else if (!dest && !seenDead.has(rawTarget)) {
      seenDead.add(rawTarget)
      deadLinks.push(rawTarget)
    }
  }

  const candidateKeys = new Set([
    normalizeKey(stem),
    normalizeKey(title),
    normalizeKey(rel),
  ])
  const backlinks: BacklinkEntry[] = []
  const backlinkScanFiles = collectMarkdownFiles(vaultRoot, {
    excludeDirNames: HIDDEN_TOP_DIRS,
    excludePathParts: new Set(['_templates']),
  })
  for (const md of backlinkScanFiles) {
    const r = relative(vaultRoot, md).replace(/\\/g, '/')
    if (r === rel) continue
    const otherRaw = readFileSync(md, 'utf-8')
    const { frontmatter: otherFm } = extractFrontmatter(otherRaw)
    let matchedLine = ''
    for (const line of otherRaw.split(/\r?\n/)) {
      for (const linkTarget of extractWikilinks(line)) {
        const lk = normalizeKey(linkTarget)
        const lkBase = lk.split('/').pop() ?? ''
        if (candidateKeys.has(lk) || candidateKeys.has(lkBase)) {
          matchedLine = line.trim().slice(0, 160)
          break
        }
      }
      if (matchedLine) break
    }
    if (matchedLine) {
      backlinks.push({
        path: r,
        title: asString(otherFm.title) || basename(md, '.md'),
        layer: layerForPath(r),
        snippet: matchedLine,
      })
    }
  }

  const toc: TocHeading[] = []
  let inCode = false
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.startsWith('```')) {
      inCode = !inCode
      continue
    }
    if (inCode) continue
    const m = /^(#{1,4})\s+(.+)$/.exec(trimmed)
    if (m && m[1] && m[2]) {
      toc.push({ level: m[1].length, text: m[2].trim() })
    }
  }

  const parentDir = dirname(target)
  const dirRel = parentDir === realRoot ? '' : relative(realRoot, parentDir).replace(/\\/g, '/')
  const charCount = body.replace(/\s+/g, '').length

  return {
    path: rel,
    absPath: target,
    dirRel,
    stem,
    layer: layerForPath(rel),
    title,
    frontmatter: fm,
    body,
    raw,
    linkResolution,
    resolvedOutlinks,
    deadLinks,
    backlinks,
    toc,
    charCount,
  }
}
