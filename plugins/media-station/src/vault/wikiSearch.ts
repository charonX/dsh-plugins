import { existsSync, readFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import {
  compareCodepoint,
  extractFrontmatter,
  extractWikilinks,
  normalizeKey,
  tokenizeText,
} from './frontmatter.js'
import { collectMarkdownFiles, roundDigits } from './fsWalk.js'
import {
  EXCLUDED_WIKI_SYSTEM_FILES,
  analyzeGraph,
  buildTargetMap,
  loadWikiPages,
  resolveLinksAndBacklinks,
} from './wikiLint.js'

export type SearchScope = 'all' | 'wiki' | 'me' | 'raw' | 'outputs' | 'inbox' | 'memory'

export const VALID_SEARCH_SCOPES = new Set<SearchScope>([
  'all',
  'wiki',
  'me',
  'raw',
  'outputs',
  'inbox',
  'memory',
])

const STOP_WORDS = new Set([
  '的', '是', '了', '什么', '在', '有', '和', '与', '对', '从', '及', '一个',
  'the', 'is', 'a', 'an', 'what', 'how', 'are', 'was', 'were', 'do', 'does',
  'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'this', 'that',
])

const SCOPE_DIRS: Record<Exclude<SearchScope, 'all'>, string[]> = {
  wiki: ['20_Wiki'],
  me: ['25_Me'],
  raw: ['10_Raw'],
  outputs: ['30_Outputs'],
  inbox: [join('00_Inbox', 'To_Process'), join('00_Inbox', 'topics')],
  memory: ['memory'],
}

export interface SearchResultItem {
  path: string
  layer: string
  stem: string
  title: string
  description: string
  type: string
  tags: string[]
  titleMatch: boolean
  snippet: string
  keywordScore: number
  graphScore: number
  score: number
  matchMode: 'both' | 'keyword' | 'graph'
}

export interface SearchVaultResult {
  query: string
  scope: SearchScope
  totalHits: number
  results: SearchResultItem[]
}

interface IndexedDoc {
  path: string
  layer: string
  stem: string
  title: string
  description: string
  type: string
  tags: string[]
  titleMatch: boolean
  snippet: string
  bodyLinks: string[]
}

function collectScopedMarkdownFiles(vaultRoot: string, scope: SearchScope): Array<{ layer: string; fullPath: string }> {
  const roots: Array<Exclude<SearchScope, 'all'>> = scope === 'all'
    ? ['wiki', 'me', 'raw', 'outputs', 'inbox', 'memory']
    : [scope]

  const files: Array<{ layer: string; fullPath: string }> = []
  for (const layer of roots) {
    for (const relDir of SCOPE_DIRS[layer]) {
      const target = join(vaultRoot, relDir)
      if (!existsSync(target)) continue
      const excludeParts = new Set(['_templates', 'assets'])
      if (layer === 'outputs' && scope === 'all') {
        excludeParts.add('health')
      }
      const mdFiles = collectMarkdownFiles(target, {
        excludeFileNames: layer === 'wiki' ? EXCLUDED_WIKI_SYSTEM_FILES : undefined,
        excludePathParts: excludeParts,
      })
      for (const md of mdFiles) {
        files.push({ layer, fullPath: md })
      }
    }
  }
  return files
}

function extractSnippet(body: string, query: string, queryTokens: Set<string>): string {
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
  if (lines.length === 0) return ''

  const qLower = query.trim().toLowerCase()
  for (const line of lines) {
    if (qLower && line.toLowerCase().includes(qLower)) {
      return line.length > 180 ? `${line.slice(0, 180)}...` : line
    }
  }

  let bestLine = lines[0]!
  let bestHits = 0
  for (const line of lines.slice(0, 80)) {
    const lineTokens = tokenizeText(line)
    let hits = 0
    for (const t of lineTokens) {
      if (queryTokens.has(t)) hits += 1
    }
    if (hits > bestHits) {
      bestHits = hits
      bestLine = line
    }
  }
  return bestLine.length > 180 ? `${bestLine.slice(0, 180)}...` : bestLine
}

function countOverlap(a: Set<string>, b: Set<string>): number {
  let count = 0
  for (const item of a) {
    if (b.has(item)) count += 1
  }
  return count
}

function countNonOverlapping(haystack: string, needle: string): number {
  if (!needle) return 0
  let count = 0
  let idx = 0
  while (true) {
    const found = haystack.indexOf(needle, idx)
    if (found === -1) break
    count += 1
    idx = found + needle.length
  }
  return count
}

export function searchVault(
  vaultRootInput: string,
  query: string,
  scope: SearchScope = 'all',
  limit = 20,
): SearchVaultResult {
  const vaultRoot = resolve(vaultRootInput)
  const cleanQuery = query.trim()
  if (!cleanQuery) {
    return { query: '', scope, totalHits: 0, results: [] }
  }

  const baseTokens = tokenizeText(cleanQuery)
  const rawTokens = new Set<string>()
  for (const t of baseTokens) {
    if (!STOP_WORDS.has(t)) rawTokens.add(t)
  }
  const queryTokens = rawTokens.size > 0 ? rawTokens : baseTokens
  const qLower = cleanQuery.toLowerCase()

  const files = collectScopedMarkdownFiles(vaultRoot, scope)
  const docs = new Map<string, IndexedDoc>()
  const keywordScores = new Map<string, number>()

  for (const { layer, fullPath } of files) {
    const relVault = relative(vaultRoot, fullPath).replace(/\\/g, '/')
    const stem = basename(fullPath, '.md')
    const content = readFileSync(fullPath, 'utf-8')
    const { frontmatter: fm, body } = extractFrontmatter(content)

    const title = (fm.title !== null && fm.title !== undefined ? String(fm.title).trim() : '') || stem
    const desc = fm.description !== null && fm.description !== undefined ? String(fm.description).trim() : ''
    const rawTags = Array.isArray(fm.tags) ? fm.tags : []
    const tagList = rawTags.map((t) => (t !== null && t !== undefined ? String(t).trim() : '')).filter(Boolean)
    const pageType = (fm.type !== null && fm.type !== undefined ? String(fm.type).trim() : layer).toLowerCase() || layer

    const titleTokens = tokenizeText(`${title} ${stem}`)
    const tagTokens = tokenizeText(tagList.join(' '))
    const bodyTokens = tokenizeText(`${desc} ${body.slice(0, 6000)}`)

    let score = 0
    let titleHit = false
    if (title.toLowerCase().includes(qLower) || stem.toLowerCase().includes(qLower)) {
      score += 12.0
      titleHit = true
    }
    const titleOverlap = countOverlap(queryTokens, titleTokens)
    if (titleOverlap > 0) {
      score += titleOverlap * 3.5
      titleHit = true
    }
    const tagOverlap = countOverlap(queryTokens, tagTokens)
    if (tagOverlap > 0) {
      score += tagOverlap * 3.0
    }
    const bodyOverlap = countOverlap(queryTokens, bodyTokens)
    if (bodyOverlap > 0) {
      score += bodyOverlap * 1.4
    }
    const bodyLower = body.toLowerCase()
    if (bodyLower.includes(qLower)) {
      const occurrences = Math.min(5, countNonOverlapping(bodyLower, qLower))
      score += 3.0 + occurrences * 0.8
    }

    const commodityLinks = fm.commodity_idea ? extractWikilinks(String(fm.commodity_idea)) : []
    docs.set(relVault, {
      path: relVault,
      layer,
      stem,
      title,
      description: desc,
      type: pageType,
      tags: tagList,
      titleMatch: titleHit,
      snippet: extractSnippet(body, cleanQuery, queryTokens),
      bodyLinks: [...extractWikilinks(body), ...commodityLinks],
    })
    if (score > 0) {
      keywordScores.set(relVault, roundDigits(score, 2))
    }
  }

  const graphScores = new Map<string, number>()
  const wikiDir = join(vaultRoot, '20_Wiki')
  if (existsSync(wikiDir) && keywordScores.size > 0) {
    const wikiPages = loadWikiPages(wikiDir)
    const targetMap = buildTargetMap(wikiPages)
    resolveLinksAndBacklinks(wikiPages, targetMap)
    const graphData = analyzeGraph(wikiPages)

    const adj = new Map<string, Array<[string, number]>>()
    const addAdj = (from: string, to: string, weight: number): void => {
      const list = adj.get(from) ?? []
      list.push([to, weight])
      adj.set(from, list)
    }

    for (const edge of graphData.edges) {
      const u = `20_Wiki/${edge.source}`
      const v = `20_Wiki/${edge.target}`
      addAdj(u, v, edge.weight)
      addAdj(v, u, edge.weight)
    }

    for (const [relVault, doc] of docs.entries()) {
      if (doc.layer === 'wiki') continue
      for (const rawLink of doc.bodyLinks) {
        const nk = normalizeKey(rawLink)
        const tPage = targetMap.get(nk) ?? targetMap.get(nk.split('/').pop() ?? '')
        if (tPage) {
          const wikiVaultPath = `20_Wiki/${tPage.relPath}`
          addAdj(relVault, wikiVaultPath, 2.5)
          addAdj(wikiVaultPath, relVault, 2.5)
        }
      }
    }

    const nodeDegree = new Map<string, number>()
    for (const n of graphData.nodes) {
      nodeDegree.set(`20_Wiki/${n.id}`, Math.max(1, Math.trunc(n.degree ?? 1)))
    }

    const seeds = Array.from(keywordScores.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)

    for (const [seedPath, seedKw] of seeds) {
      const seedNbrs = adj.get(seedPath)
      if (!seedNbrs) continue
      const hop1Visited = new Set<string>([seedPath])
      for (const [nbr1, w1] of seedNbrs) {
        if (!docs.has(nbr1)) continue
        hop1Visited.add(nbr1)
        const deg1 = nodeDegree.get(nbr1) ?? 2
        const damp1 = 1.0 / Math.sqrt(deg1)
        const add1 = Math.min(5.0, seedKw * 0.25 * Math.min(1.8, w1 / 3.0) * damp1)
        graphScores.set(nbr1, (graphScores.get(nbr1) ?? 0) + add1)
        for (const [nbr2, w2] of adj.get(nbr1) ?? []) {
          if (hop1Visited.has(nbr2) || !docs.has(nbr2)) continue
          const deg2 = nodeDegree.get(nbr2) ?? 2
          const damp2 = 1.0 / Math.sqrt(deg2)
          const add2 = Math.min(2.5, add1 * 0.4 * Math.min(1.5, w2 / 3.0) * damp2)
          graphScores.set(nbr2, (graphScores.get(nbr2) ?? 0) + add2)
        }
      }
    }
  }

  let maxKw = 0
  for (const val of keywordScores.values()) {
    if (val > maxKw) maxKw = val
  }

  const candidatePaths = new Set<string>(keywordScores.keys())
  for (const [p, gs] of graphScores.entries()) {
    if (gs >= 0.8) candidatePaths.add(p)
  }

  const combined: SearchResultItem[] = []
  for (const relVault of candidatePaths) {
    const kw = roundDigits(keywordScores.get(relVault) ?? 0.0, 2)
    const gs = roundDigits(Math.min(graphScores.get(relVault) ?? 0.0, Math.max(8.0, maxKw * 0.55)), 2)
    const total = roundDigits(kw + gs, 2)
    const doc = docs.get(relVault)!
    const mode: SearchResultItem['matchMode'] = kw > 0 && gs > 0 ? 'both' : (kw > 0 ? 'keyword' : 'graph')

    combined.push({
      path: doc.path,
      layer: doc.layer,
      stem: doc.stem,
      title: doc.title,
      description: doc.description,
      type: doc.type,
      tags: doc.tags,
      titleMatch: doc.titleMatch,
      snippet: doc.snippet,
      keywordScore: kw,
      graphScore: gs,
      score: total,
      matchMode: mode,
    })
  }

  combined.sort(
    (a, b) => (b.score - a.score) || (b.keywordScore - a.keywordScore) || compareCodepoint(a.path, b.path),
  )

  return {
    query: cleanQuery,
    scope,
    totalHits: combined.length,
    results: combined.slice(0, limit),
  }
}
