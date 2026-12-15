import type {
  MeGraphData,
  VaultDocSummary,
  VaultLayer,
  WikiGraphData,
} from './api.js'
import { normalizeLineEndings } from './draftBlocks.js'

const VAULT_TOP_PREFIXES = [
  '00_Inbox/',
  '10_Raw/',
  '20_Wiki/',
  '25_Me/',
  '30_Outputs/',
  '99_System/',
  'memory/',
]

const ROOT_DOC_NAMES = new Set(['00_Home.md', 'README.md', 'AGENTS.md', 'memory.md'])

export type GraphEdgeFilter = 'all' | 'direct' | 'strong'

export interface CombinedGraphNode {
  readonly id: string
  readonly vaultPath: string
  readonly stem: string
  readonly title: string
  readonly type: string
  readonly community: number
  readonly inDegree: number
  readonly outDegree: number
  readonly degree: number
  readonly tags: readonly string[]
  readonly isMe: boolean
}

export interface CombinedGraphEdge {
  readonly source: string
  readonly target: string
  readonly direct: boolean
  readonly weight: number
  readonly crossLayer: boolean
}

export interface CombinedGraphModel {
  readonly nodes: CombinedGraphNode[]
  readonly edges: CombinedGraphEdge[]
  readonly matchedNodeIds: Set<string>
  readonly neighborMap: Map<string, Set<string>>
}

export function toVaultDocPath(nodeOrRelPath: string, isMe = false): string {
  const clean = nodeOrRelPath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!clean) return clean
  if (isMe || ROOT_DOC_NAMES.has(clean)) return clean
  if (VAULT_TOP_PREFIXES.some((prefix) => clean.startsWith(prefix))) {
    return clean
  }
  return `20_Wiki/${clean}`
}

export function resolveDraftIssuePath(slug: string, docs: readonly VaultDocSummary[]): string {
  const clean = slug.replace(/\\/g, '/').replace(/^\/+/, '')
  const bundleCandidate = `30_Outputs/drafts/${clean}/draft.md`
  const directCandidate = `30_Outputs/drafts/${clean}`
  const found = docs.find((d) => d.path === bundleCandidate || d.path === directCandidate)
  if (found) return found.path
  return clean.toLowerCase().endsWith('.md') ? directCandidate : bundleCandidate
}

export function resolveWikiStemPath(stem: string, docs: readonly VaultDocSummary[]): string | null {
  const target = stem.trim().toLowerCase()
  if (!target) return null
  const wikiMatch = docs.find((d) => d.layer === 'wiki' && d.stem.toLowerCase() === target)
  if (wikiMatch) return wikiMatch.path
  const anyMatch = docs.find((d) => d.stem.toLowerCase() === target)
  return anyMatch ? anyMatch.path : null
}

export function findHeadingRange(
  markdown: string,
  level: number,
  text: string,
): { start: number; end: number } | null {
  const normalized = normalizeLineEndings(markdown)
  const lines = normalized.split('\n')
  const expectedPrefix = '#'.repeat(Math.max(1, Math.min(6, level)))
  const targetText = text.trim()

  let startLineIdx = 0
  let offset = 0
  if (lines[0] === '---') {
    let closeLineIdx = -1
    for (let idx = 1; idx < lines.length; idx += 1) {
      if (lines[idx] === '---') {
        closeLineIdx = idx
        break
      }
    }
    if (closeLineIdx !== -1) {
      for (let idx = 0; idx <= closeLineIdx; idx += 1) {
        offset += lines[idx]!.length + 1
      }
      startLineIdx = closeLineIdx + 1
    }
  }

  let inFence = false
  for (let idx = startLineIdx; idx < lines.length; idx += 1) {
    const line = lines[idx]!
    const trimmed = line.trim()
    if (trimmed.startsWith('```')) {
      inFence = !inFence
    } else if (!inFence) {
      const m = /^(#{1,6})\s+(.+)$/.exec(trimmed)
      if (m && m[1] === expectedPrefix && m[2]?.trim() === targetText) {
        return { start: offset, end: offset + line.length }
      }
    }
    offset += line.length + 1
  }
  return null
}

export function countLayerDocs(docs: readonly VaultDocSummary[]): Record<VaultLayer | 'all', number> {
  const counts: Record<VaultLayer | 'all', number> = {
    all: docs.length,
    root: 0,
    wiki: 0,
    me: 0,
    raw: 0,
    inbox: 0,
    outputs: 0,
    system: 0,
    memory: 0,
    other: 0,
  }
  for (const doc of docs) {
    counts[doc.layer] += 1
  }
  return counts
}

export function filterVaultDocs(
  docs: readonly VaultDocSummary[],
  layer: VaultLayer | 'all',
  query: string,
): VaultDocSummary[] {
  const q = query.trim().toLowerCase()
  return docs.filter((doc) => {
    if (layer !== 'all' && doc.layer !== layer) return false
    if (!q) return true
    if (doc.title.toLowerCase().includes(q)) return true
    if (doc.path.toLowerCase().includes(q)) return true
    if (doc.stem.toLowerCase().includes(q)) return true
    if (doc.tags.some((t) => t.toLowerCase().includes(q))) return true
    return false
  })
}

export function communityHueColor(communityId: number): string {
  if (communityId < 0) return 'hsl(28, 72%, 52%)'
  const hue = (communityId * 137.508 + 204) % 360
  return `hsl(${Math.round(hue)}, 64%, 52%)`
}

export function buildGraphModel(
  graph: WikiGraphData,
  meGraph?: MeGraphData,
  options?: {
    includeMe?: boolean
    edgeFilter?: GraphEdgeFilter
    searchQuery?: string
  },
): CombinedGraphModel {
  const includeMe = options?.includeMe ?? true
  const edgeFilter = options?.edgeFilter ?? 'all'
  const query = (options?.searchQuery ?? '').trim().toLowerCase()

  const nodes: CombinedGraphNode[] = graph.nodes.map((n) => ({
    id: n.id,
    vaultPath: toVaultDocPath(n.id, false),
    stem: n.stem,
    title: n.title,
    type: n.type,
    community: n.community,
    inDegree: n.inDegree,
    outDegree: n.outDegree,
    degree: n.degree,
    tags: n.tags,
    isMe: false,
  }))

  const nodeIds = new Set(nodes.map((n) => n.id))

  if (includeMe && meGraph) {
    for (const mn of meGraph.nodes) {
      if (nodeIds.has(mn.id)) continue
      nodeIds.add(mn.id)
      nodes.push({
        id: mn.id,
        vaultPath: toVaultDocPath(mn.id, true),
        stem: mn.stem,
        title: mn.title,
        type: mn.type,
        community: mn.community,
        inDegree: mn.inDegree,
        outDegree: mn.outDegree,
        degree: mn.degree,
        tags: mn.tags,
        isMe: true,
      })
    }
  }

  const rawEdges: CombinedGraphEdge[] = graph.edges.map((e) => ({
    source: e.source,
    target: e.target,
    direct: e.direct,
    weight: e.weight,
    crossLayer: false,
  }))

  if (includeMe && meGraph) {
    for (const meEdge of meGraph.edges) {
      rawEdges.push({
        source: meEdge.source,
        target: meEdge.target,
        direct: meEdge.direct,
        weight: meEdge.weight,
        crossLayer: true,
      })
    }
  }

  const edges = rawEdges.filter((e) => {
    if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) return false
    if (edgeFilter === 'direct') return e.direct
    if (edgeFilter === 'strong') return e.weight >= 2
    return true
  })

  const neighborMap = new Map<string, Set<string>>()
  for (const n of nodes) {
    neighborMap.set(n.id, new Set())
  }
  for (const e of edges) {
    neighborMap.get(e.source)?.add(e.target)
    neighborMap.get(e.target)?.add(e.source)
  }

  const matchedNodeIds = new Set<string>()
  if (query) {
    for (const n of nodes) {
      if (
        n.title.toLowerCase().includes(query)
        || n.stem.toLowerCase().includes(query)
        || n.id.toLowerCase().includes(query)
        || n.type.toLowerCase().includes(query)
        || n.tags.some((tag) => tag.toLowerCase().includes(query))
      ) {
        matchedNodeIds.add(n.id)
      }
    }
  }

  return {
    nodes,
    edges,
    matchedNodeIds,
    neighborMap,
  }
}

export function formatFrontmatterValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.map((item) => String(item)).join(', ')
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}
