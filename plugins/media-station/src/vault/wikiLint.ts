import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import {
  compareCodepoint,
  extractFrontmatter,
  extractWikilinks,
  normalizeKey,
  titleSimilarity,
  tokenizeText,
} from './frontmatter.js'
import {
  collectMarkdownFiles,
  formatCompactTimestamp,
  formatLocalDate,
  formatLocalDateTime,
  roundDigits,
} from './fsWalk.js'

export const EXCLUDED_WIKI_SYSTEM_FILES = new Set([
  'WIKI_SCHEMA.md',
  'purpose.md',
  'index.md',
  'log.md',
])

export interface WikiPage {
  path: string
  relPath: string
  stem: string
  title: string
  description: string
  pageType: string
  date: string
  updated: string
  status: string
  author: string
  tags: string[]
  sources: string[]
  related: string[]
  links: string[]
  resolvedOutlinks: string[]
  backlinks: string[]
  tokens: Set<string>
  body: string
}

export interface LintIssue {
  page: string
  issue: string
  severity: 'error' | 'warning' | 'info'
  category: string
  target?: string
  suggestedTarget?: string | null
  suggestedSource?: string | null
}

export interface CompilePriorityItem {
  concept: string
  refCount: number
  pages: string[]
}

export interface GraphNode {
  id: string
  stem: string
  title: string
  type: string
  community: number
  inDegree: number
  outDegree: number
  degree: number
  tags: string[]
}

export interface GraphEdge {
  source: string
  target: string
  direct: boolean
  sharedSources: number
  commonNeighbors: number
  weight: number
}

export interface GraphCommunity {
  id: number
  size: number
  intraEdges: number
  meanIntraDegree: number
  cohesion: number
  topNodes: string[]
  members: string[]
}

export interface BridgeNode {
  relPath: string
  title: string
  communities: number
  degree: number
}

export interface SurprisingConnection {
  source: string
  sourceTitle: string
  target: string
  targetTitle: string
  score: number
  reasons: string[]
}

export interface GraphAnalysis {
  nodes: GraphNode[]
  edges: GraphEdge[]
  communities: GraphCommunity[]
  bridgeNodes: BridgeNode[]
  sparseCommunities: GraphCommunity[]
  surprisingConnections: SurprisingConnection[]
}

export interface VaultStats {
  inbox_to_process: number
  inbox_topics: number
  raw_articles: number
  raw_clips: number
  raw_podcasts: number
  me_total: number
  me_categories: Record<string, number>
  me_status: Record<string, number>
  outputs_daily: number
  outputs_drafts: number
  outputs_qa: number
  outputs_health: number
  memory_daily: number
}

export interface WikiLintResult {
  generatedAt: string
  wikiDir: string
  totalPages: number
  typeCounts: Record<string, number>
  severityCounts: Record<string, number>
  categoryCounts: Record<string, number>
  issues: LintIssue[]
  compilePriority: CompilePriorityItem[]
  graph: GraphAnalysis
  vaultStats: VaultStats
  syncedFiles: string[]
}

export interface RunLintOptions {
  isolatedThreshold?: number
  syncIndex?: boolean
}

function asTrimmedString(value: unknown): string {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

function normalizeStrList(value: unknown): string[] {
  const result: string[] = []
  if (Array.isArray(value)) {
    for (const item of value) {
      if (Array.isArray(item)) {
        result.push(...normalizeStrList(item))
      } else {
        const s = asTrimmedString(item)
        if (s) result.push(s)
      }
    }
  } else if (typeof value === 'string' && value.trim()) {
    result.push(value.trim())
  }
  return result
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [yStr, mStr, dStr] = value.split('-')
  const y = Number.parseInt(yStr!, 10)
  const m = Number.parseInt(mStr!, 10)
  const d = Number.parseInt(dStr!, 10)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return (
    dt.getUTCFullYear() === y
    && dt.getUTCMonth() === m - 1
    && dt.getUTCDate() === d
  )
}

export function loadWikiPages(wikiDir: string): WikiPage[] {
  const files = collectMarkdownFiles(wikiDir, {
    excludeFileNames: EXCLUDED_WIKI_SYSTEM_FILES,
  })
  const pages: WikiPage[] = []

  for (const mdFile of files) {
    const content = readFileSync(mdFile, 'utf-8')
    const { frontmatter: fm, body } = extractFrontmatter(content)
    const relPath = relative(wikiDir, mdFile).replace(/\\/g, '/')
    const stem = basename(mdFile, '.md')
    const title = asTrimmedString(fm.title) || stem
    const tags = normalizeStrList(fm.tags)
    let sources = normalizeStrList(fm.sources)
    if (sources.length === 0) {
      sources = normalizeStrList(fm.source)
    }
    const related = normalizeStrList(fm.related)

    const rawLinks = extractWikilinks(body)
    for (const item of related) {
      if (item.includes('[[')) {
        rawLinks.push(...extractWikilinks(item))
      } else {
        const cleanedRel = (item.split('#')[0] ?? '').trim()
        if (cleanedRel) rawLinks.push(cleanedRel)
      }
    }

    const tokens = tokenizeText(`${title} ${stem} ${tags.join(' ')} ${body.slice(0, 2000)}`)
    pages.push({
      path: mdFile,
      relPath,
      stem,
      title,
      description: asTrimmedString(fm.description),
      pageType: asTrimmedString(fm.type).toLowerCase(),
      date: asTrimmedString(fm.date),
      updated: asTrimmedString(fm.updated),
      status: asTrimmedString(fm.status),
      author: asTrimmedString(fm.author),
      tags,
      sources,
      related,
      links: rawLinks,
      resolvedOutlinks: [],
      backlinks: [],
      tokens,
      body,
    })
  }

  return pages
}

export function buildTargetMap(pages: WikiPage[]): Map<string, WikiPage> {
  const targetMap = new Map<string, WikiPage>()
  for (const page of pages) {
    for (const rawKey of [page.stem, page.title, page.relPath]) {
      const key = normalizeKey(rawKey)
      if (key && !targetMap.has(key)) {
        targetMap.set(key, page)
      }
      const baseKey = key.split('/').pop() ?? ''
      if (baseKey && !targetMap.has(baseKey)) {
        targetMap.set(baseKey, page)
      }
    }
  }
  return targetMap
}

export function resolveLinksAndBacklinks(pages: WikiPage[], targetMap: Map<string, WikiPage>): void {
  for (const page of pages) {
    const seenOut = new Set<string>()
    for (const raw of page.links) {
      const key = normalizeKey(raw)
      const baseKey = key.split('/').pop() ?? ''
      const target = targetMap.get(key) ?? targetMap.get(baseKey)
      if (target && target.relPath !== page.relPath) {
        if (!seenOut.has(target.relPath)) {
          seenOut.add(target.relPath)
          page.resolvedOutlinks.push(target.relPath)
        }
        if (!target.backlinks.includes(page.relPath)) {
          target.backlinks.push(page.relPath)
        }
      }
    }
  }
}

export function checkFrontmatter(pages: WikiPage[]): LintIssue[] {
  const issues: LintIssue[] = []
  const requiredFields = ['title', 'type'] as const

  for (const page of pages) {
    const content = readFileSync(page.path, 'utf-8')
    const { frontmatter: fm } = extractFrontmatter(content)
    const hasFm = Object.keys(fm).length > 0

    for (const fieldName of requiredFields) {
      const val = fm[fieldName]
      if (!hasFm || !val) {
        issues.push({
          page: page.relPath,
          issue: `缺少必填字段: ${fieldName}`,
          severity: 'error',
          category: 'frontmatter',
        })
      }
    }

    if (hasFm && fm.date) {
      const dateStr = asTrimmedString(fm.date)
      if (!isValidIsoDate(dateStr)) {
        issues.push({
          page: page.relPath,
          issue: `date 格式不正确: ${dateStr}，应为 YYYY-MM-DD`,
          severity: 'warning',
          category: 'frontmatter',
        })
      }
    }

    if (hasFm && Object.hasOwn(fm, 'tags') && !Array.isArray(fm.tags)) {
      issues.push({
        page: page.relPath,
        issue: 'tags 应为列表格式',
        severity: 'warning',
        category: 'frontmatter',
      })
    }
  }

  return issues
}

function classifyDeadLink(rawTarget: string, pages: WikiPage[]): {
  kind: 'missing_source' | 'typo_candidate' | 'missing_concept'
  suggested: string | null
  score: number
} {
  const lower = rawTarget.toLowerCase()
  if (
    lower.startsWith('clip_')
    || lower.startsWith('thread by ')
    || lower.endsWith('.md')
    || lower.includes('http://')
    || lower.includes('https://')
  ) {
    return { kind: 'missing_source', suggested: null, score: 0 }
  }

  let bestPage: WikiPage | null = null
  let bestScore = 0
  for (const candidate of pages) {
    const score = Math.max(
      titleSimilarity(rawTarget, candidate.stem),
      titleSimilarity(rawTarget, candidate.title),
    )
    if (score > bestScore) {
      bestScore = score
      bestPage = candidate
    }
  }

  if (bestPage && bestScore >= 0.72) {
    return {
      kind: 'typo_candidate',
      suggested: bestPage.stem,
      score: roundDigits(bestScore, 3),
    }
  }

  return { kind: 'missing_concept', suggested: null, score: 0 }
}

export function collectRawSourceKeys(vaultRoot: string): Set<string> {
  const keys = new Set<string>()
  for (const relDir of ['10_Raw', join('00_Inbox', 'To_Process')]) {
    const target = join(vaultRoot, relDir)
    if (!existsSync(target)) continue
    for (const md of collectMarkdownFiles(target)) {
      const name = basename(md)
      const stem = basename(md, '.md')
      keys.add(normalizeKey(stem))
      keys.add(normalizeKey(name))
    }
  }
  return keys
}

export function checkDeadLinks(
  pages: WikiPage[],
  targetMap: Map<string, WikiPage>,
  rawSourceKeys: Set<string> = new Set(),
): { issues: LintIssue[]; compilePriority: CompilePriorityItem[] } {
  const issues: LintIssue[] = []
  const missingConceptRefs = new Map<string, string[]>()

  for (const page of pages) {
    for (const link of page.links) {
      const key = normalizeKey(link)
      const baseKey = key.split('/').pop() ?? ''
      if (targetMap.has(key) || targetMap.has(baseKey)) {
        continue
      }

      const { kind, suggested, score } = classifyDeadLink(link, pages)
      if (kind === 'typo_candidate') {
        issues.push({
          page: page.relPath,
          issue: `疑似错链: [[${link}]] -> 建议 [[${suggested}]] (相似度 ${Math.round(score * 100)}%)`,
          severity: 'error',
          category: 'typo_candidate',
          target: link,
          suggestedTarget: suggested,
        })
      } else if (kind === 'missing_source') {
        if (rawSourceKeys.has(key) || rawSourceKeys.has(baseKey)) {
          continue
        }
        issues.push({
          page: page.relPath,
          issue: `未归档来源链: [[${link}]]（未在 20_Wiki 或 10_Raw 中找到同名文件）`,
          severity: 'info',
          category: 'missing_source',
          target: link,
        })
      } else {
        issues.push({
          page: page.relPath,
          issue: `待编译概念链: [[${link}]]`,
          severity: 'info',
          category: 'missing_concept',
          target: link,
        })
        const refs = missingConceptRefs.get(link) ?? []
        if (!refs.includes(page.relPath)) {
          refs.push(page.relPath)
          missingConceptRefs.set(link, refs)
        }
      }
    }
  }

  const compilePriority: CompilePriorityItem[] = Array.from(missingConceptRefs.entries())
    .map(([concept, refs]) => ({
      concept,
      refCount: refs.length,
      pages: refs,
    }))
    .sort((a, b) => (b.refCount - a.refCount) || compareCodepoint(a.concept, b.concept))

  return { issues, compilePriority }
}

function recommendRelatedPage(
  page: WikiPage,
  pages: WikiPage[],
  excludePaths: Set<string>,
  preferMoc = false,
): [string, number] | null {
  if (page.tokens.size === 0) return null
  let best: [string, number] | null = null
  const pageTags = new Set(page.tags.map((t) => t.toLowerCase()))

  for (const cand of pages) {
    if (cand.relPath === page.relPath || excludePaths.has(cand.relPath)) continue
    let overlap = 0
    for (const token of page.tokens) {
      if (cand.tokens.has(token)) overlap += 1
    }
    if (overlap === 0) continue

    let score = overlap / Math.sqrt(Math.max(1, page.tokens.size) * Math.max(1, cand.tokens.size))
    let tagOverlap = 0
    for (const tag of cand.tags) {
      if (pageTags.has(tag.toLowerCase())) tagOverlap += 1
    }
    if (tagOverlap > 0) {
      score += 0.12 * tagOverlap
    }
    if (preferMoc && cand.pageType === 'moc') {
      score += 0.15
    }
    if (score >= 0.08 && (best === null || score > best[1])) {
      best = [cand.stem, roundDigits(score, 3)]
    }
  }

  return best
}

export function checkOrphanAndIsolatedPages(pages: WikiPage[], isolatedThreshold = 2): LintIssue[] {
  const issues: LintIssue[] = []

  for (const page of pages) {
    const backlinkCount = page.backlinks.length
    if (backlinkCount === 0) {
      const rec = recommendRelatedPage(page, pages, new Set([page.relPath]), true)
      const hint = rec ? `；建议挂入 [[${rec[0]}]]` : ''
      issues.push({
        page: page.relPath,
        issue: `孤儿页面: 没有被任何页面引用（有 ${page.resolvedOutlinks.length} 个有效外链）${hint}`,
        severity: 'warning',
        category: 'orphan',
        suggestedSource: rec ? rec[0] : null,
      })
    }

    const totalLinks = backlinkCount + page.resolvedOutlinks.length
    if (totalLinks < isolatedThreshold) {
      const excluded = new Set([page.relPath, ...page.resolvedOutlinks, ...page.backlinks])
      const rec = recommendRelatedPage(page, pages, excluded, true)
      const hint = rec ? `；建议关联 [[${rec[0]}]]` : ''
      issues.push({
        page: page.relPath,
        issue: `孤立页面: 有效入链(${backlinkCount}) + 有效出链(${page.resolvedOutlinks.length}) < ${isolatedThreshold}${hint}`,
        severity: 'info',
        category: 'isolated',
        suggestedTarget: rec ? rec[0] : null,
      })
    }
  }

  return issues
}

export function checkSimilarTitles(pages: WikiPage[]): LintIssue[] {
  const issues: LintIssue[] = []
  for (let i = 0; i < pages.length; i += 1) {
    const p1 = pages[i]!
    for (let j = i + 1; j < pages.length; j += 1) {
      const p2 = pages[j]!
      const sim = Math.max(
        titleSimilarity(p1.title, p2.title),
        titleSimilarity(p1.stem, p2.stem),
      )
      if (sim >= 0.78 && normalizeKey(p1.stem) !== normalizeKey(p2.stem)) {
        issues.push({
          page: `${p1.relPath} vs ${p2.relPath}`,
          issue: `标题相似度 ${Math.round(sim * 100)}%: "${p1.title}" vs "${p2.title}"`,
          severity: 'warning',
          category: 'similar_title',
        })
      }
    }
  }
  return issues
}

const TYPE_AFFINITY = new Map<string, number>([
  ['concept|moc', 1.2],
  ['moc|concept', 1.2],
  ['concept|summary', 1.0],
  ['summary|concept', 1.0],
  ['concept|person', 1.1],
  ['person|concept', 1.1],
  ['concept|concept', 0.8],
])

export function analyzeGraph(pages: WikiPage[]): GraphAnalysis {
  if (pages.length === 0) {
    return {
      nodes: [],
      edges: [],
      communities: [],
      bridgeNodes: [],
      sparseCommunities: [],
      surprisingConnections: [],
    }
  }

  const pageByRel = new Map<string, WikiPage>()
  const sourceSets = new Map<string, Set<string>>()
  const neighbors = new Map<string, Set<string>>()

  for (const p of pages) {
    pageByRel.set(p.relPath, p)
    const srcSet = new Set<string>()
    for (const s of p.sources) {
      const nk = normalizeKey(s)
      if (nk) srcSet.add(nk)
    }
    sourceSets.set(p.relPath, srcSet)
    neighbors.set(p.relPath, new Set<string>())
  }

  for (const p of pages) {
    for (const outRel of p.resolvedOutlinks) {
      neighbors.get(p.relPath)?.add(outRel)
      neighbors.get(outRel)?.add(p.relPath)
    }
  }

  const edges: GraphEdge[] = []
  const edgeMap = new Map<string, GraphEdge>()

  for (let i = 0; i < pages.length; i += 1) {
    const p1 = pages[i]!
    for (let j = i + 1; j < pages.length; j += 1) {
      const p2 = pages[j]!
      const a = p1.relPath
      const b = p2.relPath
      const nbrsA = neighbors.get(a)!
      const nbrsB = neighbors.get(b)!
      const direct = nbrsA.has(b) ? 1.0 : 0.0

      const srcA = sourceSets.get(a)!
      const srcB = sourceSets.get(b)!
      let sharedSources = 0
      for (const s of srcA) {
        if (srcB.has(s)) sharedSources += 1
      }

      let commonCount = 0
      let adamicAdar = 0.0
      for (const c of nbrsA) {
        if (nbrsB.has(c)) {
          commonCount += 1
          adamicAdar += 1.0 / Math.log(Math.max(2, neighbors.get(c)!.size))
        }
      }

      if (direct === 0.0 && sharedSources === 0 && adamicAdar < 0.35) {
        continue
      }

      const affinity = TYPE_AFFINITY.get(`${p1.pageType}|${p2.pageType}`) ?? 0.7
      const weight = roundDigits(
        direct * 3.0 + sharedSources * 4.0 + adamicAdar * 1.5 + (direct > 0 ? affinity : 0.0),
        2,
      )
      const edgeInfo: GraphEdge = {
        source: a,
        target: b,
        direct: Boolean(direct),
        sharedSources,
        commonNeighbors: commonCount,
        weight,
      }
      edges.push(edgeInfo)
      edgeMap.set(`${a}\0${b}`, edgeInfo)
      edgeMap.set(`${b}\0${a}`, edgeInfo)
    }
  }

  const labels = new Map<string, number>()
  pages.forEach((p, idx) => labels.set(p.relPath, idx))
  const orderedRels = Array.from(pageByRel.keys()).sort(compareCodepoint)

  for (let iter = 0; iter < 12; iter += 1) {
    let changed = false
    for (const rel of orderedRels) {
      const nbrs = neighbors.get(rel)!
      if (nbrs.size === 0) continue
      const counts = new Map<number, number>()
      for (const nb of nbrs) {
        const w = edgeMap.get(`${rel}\0${nb}`)?.weight ?? 1.0
        const nbLbl = labels.get(nb)!
        counts.set(nbLbl, (counts.get(nbLbl) ?? 0) + w)
      }
      let bestLabel = -1
      let bestWeight = -Infinity
      for (const [lbl, w] of counts.entries()) {
        if (w > bestWeight || (w === bestWeight && lbl < bestLabel)) {
          bestWeight = w
          bestLabel = lbl
        }
      }
      if (bestLabel !== -1 && labels.get(rel) !== bestLabel) {
        labels.set(rel, bestLabel)
        changed = true
      }
    }
    if (!changed) break
  }

  const rawGroups = new Map<number, string[]>()
  for (const p of pages) {
    const lbl = labels.get(p.relPath)!
    const list = rawGroups.get(lbl) ?? []
    list.push(p.relPath)
    rawGroups.set(lbl, list)
  }

  const sortedGroups = Array.from(rawGroups.values()).sort(
    (a, b) => (b.length - a.length) || compareCodepoint(a[0]!, b[0]!),
  )

  const commOf = new Map<string, number>()
  const communities: GraphCommunity[] = []

  sortedGroups.forEach((members, cid) => {
    for (const rel of members) {
      commOf.set(rel, cid)
    }
    const memberSet = new Set(members)
    let intraLinks = 0
    for (const u of members) {
      for (const v of neighbors.get(u)!) {
        if (memberSet.has(v) && u < v) {
          intraLinks += 1
        }
      }
    }
    const meanIntra = members.length > 0 ? roundDigits((2 * intraLinks) / members.length, 2) : 0.0
    const possible = (members.length * (members.length - 1)) / 2
    const cohesion = possible > 0 ? roundDigits(intraLinks / possible, 2) : 1.0
    const topMembers = members
      .slice()
      .sort((a, b) => (neighbors.get(b)!.size - neighbors.get(a)!.size) || compareCodepoint(a, b))
      .slice(0, 3)

    communities.push({
      id: cid,
      size: members.length,
      intraEdges: intraLinks,
      meanIntraDegree: meanIntra,
      cohesion,
      topNodes: topMembers.map((r) => pageByRel.get(r)!.title),
      members,
    })
  })

  const bridgeNodes: BridgeNode[] = []
  for (const p of pages) {
    if (p.pageType === 'moc') continue
    const nbrs = neighbors.get(p.relPath)!
    const nbrComms = new Set<number>()
    for (const nb of nbrs) {
      nbrComms.add(commOf.get(nb)!)
    }
    if (nbrComms.size >= 3 || (nbrComms.size >= 2 && nbrs.size >= 3)) {
      bridgeNodes.push({
        relPath: p.relPath,
        title: p.title,
        communities: nbrComms.size,
        degree: nbrs.size,
      })
    }
  }
  bridgeNodes.sort(
    (a, b) => (b.communities - a.communities) || (b.degree - a.degree) || compareCodepoint(a.title, b.title),
  )

  const sparseCommunities = communities.filter((c) => c.size >= 3 && c.meanIntraDegree < 2.0)

  let maxDeg = 1
  for (const p of pages) {
    const deg = neighbors.get(p.relPath)!.size
    if (deg > maxDeg) maxDeg = deg
  }

  const surprising: SurprisingConnection[] = []
  for (const edge of edges) {
    if (!edge.direct) continue
    const u = edge.source
    const v = edge.target
    const pu = pageByRel.get(u)!
    const pv = pageByRel.get(v)!
    if (pu.pageType === 'moc' || pv.pageType === 'moc') continue

    let score = 0
    const reasons: string[] = []
    if (commOf.get(u) !== commOf.get(v)) {
      score += 3
      reasons.push('跨主题聚类')
    }
    if (pu.pageType !== pv.pageType) {
      score += 1
      reasons.push(`跨类型 (${pu.pageType}↔${pv.pageType})`)
    }
    const du = neighbors.get(u)!.size
    const dv = neighbors.get(v)!.size
    if (Math.min(du, dv) <= 2 && Math.max(du, dv) >= Math.max(3, maxDeg * 0.5)) {
      score += 2
      reasons.push('边缘节点连向枢纽')
    }
    if (score >= 3) {
      surprising.push({
        source: u,
        sourceTitle: pu.title,
        target: v,
        targetTitle: pv.title,
        score,
        reasons,
      })
    }
  }
  surprising.sort((a, b) => (b.score - a.score) || compareCodepoint(a.sourceTitle, b.sourceTitle))

  const nodes: GraphNode[] = pages.map((p) => ({
    id: p.relPath,
    stem: p.stem,
    title: p.title,
    type: p.pageType || 'other',
    community: commOf.get(p.relPath)!,
    inDegree: p.backlinks.length,
    outDegree: p.resolvedOutlinks.length,
    degree: neighbors.get(p.relPath)!.size,
    tags: p.tags,
  }))

  return {
    nodes,
    edges,
    communities,
    bridgeNodes: bridgeNodes.slice(0, 8),
    sparseCommunities,
    surprisingConnections: surprising.slice(0, 8),
  }
}

export function collectVaultStats(vaultRoot: string): VaultStats {
  const countMd = (rel: string, exclude?: Set<string>): number => {
    const target = join(vaultRoot, rel)
    return collectMarkdownFiles(target, { excludeFileNames: exclude }).length
  }

  const meCategories: Record<string, number> = {}
  const meStatus: Record<string, number> = {}
  for (const cat of ['life-facts', 'opinions', 'insights', 'stories', 'lessons']) {
    const catDir = join(vaultRoot, '25_Me', cat)
    const files = collectMarkdownFiles(catDir, { recursive: false })
    meCategories[cat] = files.length
    for (const f of files) {
      const { frontmatter: fm } = extractFrontmatter(readFileSync(f, 'utf-8'))
      const st = asTrimmedString(fm.status || 'unknown').toLowerCase() || 'unknown'
      meStatus[st] = (meStatus[st] ?? 0) + 1
    }
  }

  const meTotal = Object.values(meCategories).reduce((acc, n) => acc + n, 0)
  return {
    inbox_to_process: countMd(join('00_Inbox', 'To_Process')),
    inbox_topics: countMd(join('00_Inbox', 'topics')),
    raw_articles: countMd(join('10_Raw', 'articles')),
    raw_clips: countMd(join('10_Raw', 'clips')),
    raw_podcasts: countMd(join('10_Raw', 'podcasts')),
    me_total: meTotal,
    me_categories: meCategories,
    me_status: meStatus,
    outputs_daily: countMd(join('30_Outputs', 'daily'), new Set(['README.md'])),
    outputs_drafts: countMd(join('30_Outputs', 'drafts')),
    outputs_qa: countMd(join('30_Outputs', 'qa')),
    outputs_health: countMd(join('30_Outputs', 'health')),
    memory_daily: countMd(join('memory', 'daily')),
  }
}

export function buildIndexMarkdown(pages: WikiPage[]): string {
  const groups = new Map<string, WikiPage[]>()
  for (const page of pages) {
    const key = page.pageType || 'other'
    const list = groups.get(key) ?? []
    list.push(page)
    groups.set(key, list)
  }

  const sections: Array<[string, string]> = [
    ['moc', '主题地图（MOC）'],
    ['concept', '核心概念（Concepts）'],
    ['person', '人物档案（People）'],
    ['summary', '资料摘要（Summaries）'],
  ]

  const lines: string[] = [
    '---',
    'title: Wiki Index',
    'description: 20_Wiki 全库紧凑索引（由 dsh-media-station wiki-lint --sync-index 自动维护）',
    'type: schema',
    `updated: ${formatLocalDate()}`,
    '---',
    '',
    '# 20_Wiki 全库索引',
    '',
    `> 共 ${pages.length} 个页面，自动按类型分组生成；编译与问答前优先读取本目录。`,
    '',
  ]

  const seenTypes = new Set<string>()
  for (const [ptype, heading] of sections) {
    seenTypes.add(ptype)
    const items = (groups.get(ptype) ?? []).slice().sort((a, b) => compareCodepoint(a.stem, b.stem))
    lines.push(`## ${heading} (${items.length})`)
    lines.push('')
    if (items.length === 0) {
      lines.push('- （暂无）')
    } else {
      for (const item of items) {
        const desc = item.description ? ` —— ${item.description}` : ''
        lines.push(`- [[${item.stem}]]${desc}`)
      }
    }
    lines.push('')
  }

  const extras: WikiPage[] = []
  for (const [k, list] of groups.entries()) {
    if (!seenTypes.has(k)) extras.push(...list)
  }
  if (extras.length > 0) {
    lines.push(`## 其他 (${extras.length})`)
    lines.push('')
    for (const item of extras.sort((a, b) => compareCodepoint(a.stem, b.stem))) {
      const desc = item.description ? ` —— ${item.description}` : ''
      lines.push(`- [[${item.stem}]]${desc}`)
    }
    lines.push('')
  }

  return `${lines.join('\n').trimEnd()}\n`
}

export function syncIndexAndHome(
  wikiDir: string,
  pages: WikiPage[],
  vaultStats: VaultStats,
): string[] {
  const updatedFiles: string[] = []
  const indexPath = join(wikiDir, 'index.md')
  writeFileSync(indexPath, buildIndexMarkdown(pages), 'utf-8')
  updatedFiles.push(indexPath)

  const homePath = join(dirname(wikiDir), '00_Home.md')
  if (existsSync(homePath)) {
    const content = readFileSync(homePath, 'utf-8')
    const counts = new Map<string, number>()
    for (const p of pages) {
      counts.set(p.pageType, (counts.get(p.pageType) ?? 0) + 1)
    }
    const newTable = [
      '## 统计',
      '',
      '| 类别 | 数量 |',
      '|------|------|',
      `| 概念卡片 | ${counts.get('concept') ?? 0} |`,
      `| 人物笔记 | ${counts.get('person') ?? 0} |`,
      `| 文章摘要 | ${counts.get('summary') ?? 0} |`,
      `| MOC 索引 | ${counts.get('moc') ?? 0} |`,
      `| 原始文章 | ${vaultStats.raw_articles} |`,
      `| 个人素材卡 (25_Me) | ${vaultStats.me_total} |`,
    ].join('\n')

    const pattern = /## 统计\s*\n\s*\|[\s\S]*?(?=\n---|\n## |$)/
    if (pattern.test(content)) {
      const updatedContent = content.replace(pattern, `${newTable}\n`)
      if (updatedContent !== content) {
        writeFileSync(homePath, updatedContent, 'utf-8')
        updatedFiles.push(homePath)
      }
    }
  }

  return updatedFiles
}

export function runLintAnalysis(wikiDirInput: string, options: RunLintOptions = {}): WikiLintResult {
  const isolatedThreshold = options.isolatedThreshold ?? 2
  const syncIndex = options.syncIndex ?? false

  const wikiDir = resolve(wikiDirInput)
  const vaultRoot = dirname(wikiDir)
  const pages = loadWikiPages(wikiDir)
  const targetMap = buildTargetMap(pages)
  resolveLinksAndBacklinks(pages, targetMap)

  const rawSourceKeys = collectRawSourceKeys(vaultRoot)
  const issues: LintIssue[] = []
  issues.push(...checkFrontmatter(pages))
  const { issues: deadIssues, compilePriority } = checkDeadLinks(pages, targetMap, rawSourceKeys)
  issues.push(...deadIssues)
  issues.push(...checkOrphanAndIsolatedPages(pages, isolatedThreshold))
  issues.push(...checkSimilarTitles(pages))

  const graph = analyzeGraph(pages)
  const vaultStats = collectVaultStats(vaultRoot)

  const syncedFiles = syncIndex ? syncIndexAndHome(wikiDir, pages, vaultStats) : []

  const typeCounts: Record<string, number> = {}
  for (const p of pages) {
    const k = p.pageType || 'other'
    typeCounts[k] = (typeCounts[k] ?? 0) + 1
  }
  const severityCounts: Record<string, number> = {}
  const categoryCounts: Record<string, number> = {}
  for (const issue of issues) {
    severityCounts[issue.severity] = (severityCounts[issue.severity] ?? 0) + 1
    categoryCounts[issue.category] = (categoryCounts[issue.category] ?? 0) + 1
  }

  return {
    generatedAt: formatLocalDateTime(),
    wikiDir,
    totalPages: pages.length,
    typeCounts,
    severityCounts,
    categoryCounts,
    issues,
    compilePriority,
    graph,
    vaultStats,
    syncedFiles,
  }
}

export function generateReport(result: WikiLintResult): string {
  const tc = result.typeCounts
  const sc = result.severityCounts
  const cc = result.categoryCounts
  const vs = result.vaultStats
  const graph = result.graph

  const lines: string[] = [
    '# Wiki 健康检查报告',
    '',
    `检查时间: ${result.generatedAt}`,
    `Wiki 目录: ${result.wikiDir}`,
    `总页面数: ${result.totalPages}`,
    '',
    '## 全库统计',
    '',
    `- 概念页面: ${tc.concept ?? 0} 个 | 人物页面: ${tc.person ?? 0} 个 | 摘要页面: ${tc.summary ?? 0} 个 | MOC: ${tc.moc ?? 0} 个`,
    `- 个人素材 (\`25_Me\`): ${vs.me_total} 张 | 原始文章 (\`10_Raw/articles\`): ${vs.raw_articles} 篇 | Inbox 待处理: ${vs.inbox_to_process} 篇`,
    '',
    '## 问题汇总',
    '',
    `- 错误 (frontmatter / 疑似错链): ${sc.error ?? 0} 个`,
    `- 警告 (孤儿 ${cc.orphan ?? 0} / 相似标题 ${cc.similar_title ?? 0} / frontmatter): ${sc.warning ?? 0} 个`,
    `- 提示 (待编译概念 ${cc.missing_concept ?? 0} / 未归档来源 ${cc.missing_source ?? 0} / 孤立页面 ${cc.isolated ?? 0}): ${sc.info ?? 0} 个`,
    '',
  ]

  if (result.compilePriority.length > 0) {
    lines.push('## 待编译概念优先级榜（按被引用次数）', '')
    for (const item of result.compilePriority.slice(0, 15)) {
      const refs = item.pages.slice(0, 4).join(', ')
      const more = item.pages.length > 4 ? ` 等 ${item.pages.length} 处` : ''
      lines.push(`- \`[[${item.concept}]]\`（被引用 ${item.refCount} 次）<- ${refs}${more}`)
    }
    lines.push('')
  }

  if (
    graph.bridgeNodes.length > 0
    || graph.sparseCommunities.length > 0
    || graph.surprisingConnections.length > 0
  ) {
    lines.push('## 图谱结构洞察', '')
    if (graph.bridgeNodes.length > 0) {
      lines.push('### 桥接枢纽节点（跨多个主题簇）')
      for (const b of graph.bridgeNodes.slice(0, 5)) {
        lines.push(`- [[${b.title}]]（连接 ${b.communities} 个主题簇，度=${b.degree}）`)
      }
      lines.push('')
    }
    if (graph.sparseCommunities.length > 0) {
      lines.push('### 稀疏主题聚类（内部交叉引用偏弱）')
      for (const scItem of graph.sparseCommunities) {
        lines.push(
          `- 聚类 #${scItem.id}（代表: ${scItem.topNodes.join(', ')}）：${scItem.size} 页，平均内链 ${scItem.meanIntraDegree}`,
        )
      }
      lines.push('')
    }
    if (graph.surprisingConnections.length > 0) {
      lines.push('### 跨界惊奇连接')
      for (const sp of graph.surprisingConnections.slice(0, 5)) {
        lines.push(`- [[${sp.sourceTitle}]] <-> [[${sp.targetTitle}]]（${sp.reasons.join(', ')}）`)
      }
      lines.push('')
    }
  }

  const headings: Array<['error' | 'warning' | 'info', string]> = [
    ['error', '## 错误'],
    ['warning', '## 警告'],
    ['info', '## 提示'],
  ]
  for (const [sev, heading] of headings) {
    const items = result.issues.filter(
      (i) => i.severity === sev && !(sev === 'info' && i.category === 'missing_concept'),
    )
    if (items.length === 0) continue
    lines.push(heading, '')
    for (const issue of items) {
      lines.push(`- **${issue.page}**：${issue.issue}`)
    }
    lines.push('')
  }

  if (result.issues.length === 0) {
    lines.push('未发现任何问题。', '')
  }

  lines.push('---', '', `报告生成于 ${result.generatedAt}`)
  return `${lines.join('\n')}\n`
}

export function writeHealthReport(result: WikiLintResult, outputDir: string): string {
  const report = generateReport(result)
  mkdirSync(outputDir, { recursive: true })
  const reportFile = join(outputDir, `health_check_${formatCompactTimestamp()}.md`)
  writeFileSync(reportFile, report, 'utf-8')
  return reportFile
}
