import { describe, expect, it } from 'vitest'
import type { MeGraphData, VaultDocSummary, WikiGraphData } from '../src/shared/api.js'
import {
  buildGraphModel,
  communityHueColor,
  countLayerDocs,
  filterVaultDocs,
  findHeadingRange,
  resolveDraftIssuePath,
  resolveWikiStemPath,
  toVaultDocPath,
} from '../src/shared/vaultViewHelpers.js'

const SAMPLE_DOCS: VaultDocSummary[] = [
  {
    path: '20_Wiki/concepts/agent-loop.md',
    stem: 'agent-loop',
    layer: 'wiki',
    folder: '20_Wiki/concepts',
    title: 'Agent Loop',
    description: 'Core loop',
    type: 'concept',
    date: '2026-12-01',
    status: 'active',
    tags: ['agent', 'architecture'],
    backlinkCount: 3,
    outlinkCount: 2,
  },
  {
    path: '25_Me/insights/2026-12-01-first-principles.md',
    stem: '2026-12-01-first-principles',
    layer: 'me',
    folder: '25_Me/insights',
    title: 'First Principles',
    description: '',
    type: 'me',
    date: '2026-12-01',
    status: 'seed',
    tags: ['thinking'],
    backlinkCount: 0,
    outlinkCount: 1,
  },
  {
    path: '30_Outputs/drafts/2026-12-10-my-post/draft.md',
    stem: 'draft',
    layer: 'outputs',
    folder: '30_Outputs/drafts/2026-12-10-my-post',
    title: 'My Post',
    description: '',
    type: 'outputs',
    date: '2026-12-10',
    status: 'draft',
    tags: [],
    backlinkCount: 0,
    outlinkCount: 0,
  },
  {
    path: '30_Outputs/drafts/legacy-note.md',
    stem: 'legacy-note',
    layer: 'outputs',
    folder: '30_Outputs/drafts',
    title: 'Legacy Note',
    description: '',
    type: 'outputs',
    date: '',
    status: '',
    tags: [],
    backlinkCount: 0,
    outlinkCount: 0,
  },
  {
    path: '00_Inbox/To_Process/2026-12-15-clip.md',
    stem: '2026-12-15-clip',
    layer: 'inbox',
    folder: '00_Inbox/To_Process',
    title: 'Web Clip',
    description: '',
    type: 'inbox',
    date: '2026-12-15',
    status: '',
    tags: [],
    backlinkCount: 0,
    outlinkCount: 0,
  },
]

const SAMPLE_GRAPH: WikiGraphData = {
  nodes: [
    {
      id: 'concepts/agent-loop.md',
      stem: 'agent-loop',
      title: 'Agent Loop',
      type: 'concept',
      community: 0,
      inDegree: 2,
      outDegree: 1,
      degree: 3,
      tags: ['agent'],
    },
    {
      id: 'entities/codex.md',
      stem: 'codex',
      title: 'Codex Harness',
      type: 'entity',
      community: 1,
      inDegree: 1,
      outDegree: 1,
      degree: 2,
      tags: ['tool'],
    },
  ],
  edges: [
    {
      source: 'concepts/agent-loop.md',
      target: 'entities/codex.md',
      direct: true,
      sharedSources: 1,
      commonNeighbors: 0,
      weight: 3.2,
    },
    {
      source: 'entities/codex.md',
      target: 'concepts/agent-loop.md',
      direct: false,
      sharedSources: 1,
      commonNeighbors: 1,
      weight: 1.1,
    },
  ],
  communities: [
    {
      id: 0,
      size: 1,
      intraEdges: 0,
      meanIntraDegree: 0,
      cohesion: 0,
      topNodes: ['concepts/agent-loop.md'],
      members: ['concepts/agent-loop.md'],
    },
    {
      id: 1,
      size: 1,
      intraEdges: 0,
      meanIntraDegree: 0,
      cohesion: 0,
      topNodes: ['entities/codex.md'],
      members: ['entities/codex.md'],
    },
  ],
  bridgeNodes: [
    {
      relPath: 'concepts/agent-loop.md',
      title: 'Agent Loop',
      communities: 2,
      degree: 3,
    },
  ],
  sparseCommunities: [],
  surprisingConnections: [
    {
      source: 'concepts/agent-loop.md',
      sourceTitle: 'Agent Loop',
      target: 'entities/codex.md',
      targetTitle: 'Codex Harness',
      score: 2.5,
      reasons: ['shared_source'],
    },
  ],
}

const SAMPLE_ME_GRAPH: MeGraphData = {
  nodes: [
    {
      id: '25_Me/insights/2026-12-01-first-principles.md',
      stem: '2026-12-01-first-principles',
      title: 'First Principles',
      type: 'me:insights',
      community: -1,
      inDegree: 0,
      outDegree: 1,
      degree: 1,
      tags: ['thinking'],
      isMe: true,
    },
  ],
  edges: [
    {
      source: '25_Me/insights/2026-12-01-first-principles.md',
      target: 'concepts/agent-loop.md',
      direct: true,
      weight: 2.5,
      crossLayer: true,
    },
  ],
}

describe('vaultViewHelpers', () => {
  it('resolves vault doc paths consistently across wiki, me, and vault-relative items', () => {
    expect(toVaultDocPath('concepts/agent-loop.md')).toBe('20_Wiki/concepts/agent-loop.md')
    expect(toVaultDocPath('20_Wiki/concepts/agent-loop.md')).toBe('20_Wiki/concepts/agent-loop.md')
    expect(toVaultDocPath('25_Me/insights/card.md', true)).toBe('25_Me/insights/card.md')
    expect(toVaultDocPath('00_Inbox/To_Process/a.md')).toBe('00_Inbox/To_Process/a.md')
    expect(toVaultDocPath('30_Outputs/daily/2026-12-01.md')).toBe('30_Outputs/daily/2026-12-01.md')
    expect(toVaultDocPath('00_Home.md')).toBe('00_Home.md')
  })

  it('resolves draft lint issue paths and wiki stems from doc summaries', () => {
    expect(resolveDraftIssuePath('2026-12-10-my-post', SAMPLE_DOCS)).toBe(
      '30_Outputs/drafts/2026-12-10-my-post/draft.md',
    )
    expect(resolveDraftIssuePath('legacy-note.md', SAMPLE_DOCS)).toBe('30_Outputs/drafts/legacy-note.md')
    expect(resolveDraftIssuePath('2026-12-15-unlisted', SAMPLE_DOCS)).toBe(
      '30_Outputs/drafts/2026-12-15-unlisted/draft.md',
    )
    expect(resolveWikiStemPath('agent-loop', SAMPLE_DOCS)).toBe('20_Wiki/concepts/agent-loop.md')
    expect(resolveWikiStemPath('missing', SAMPLE_DOCS)).toBeNull()
  })

  it('finds heading offsets outside fenced code blocks', () => {
    const md = [
      '---',
      'title: Test',
      '---',
      '',
      '```markdown',
      '## Fake Heading',
      '```',
      '',
      '## Real Heading',
      'Body text',
    ].join('\n')

    const found = findHeadingRange(md, 2, 'Real Heading')
    expect(found).not.toBeNull()
    expect(md.slice(found!.start, found!.end)).toBe('## Real Heading')
    expect(findHeadingRange(md, 2, 'Fake Heading')).toBeNull()
  })

  it('skips leading YAML frontmatter comments when finding heading range', () => {
    const md = [
      '---',
      'title: Test',
      '# Only In Frontmatter',
      '## Real Heading',
      '---',
      '',
      '## Real Heading',
      'Body text',
    ].join('\n')

    expect(findHeadingRange(md, 1, 'Only In Frontmatter')).toBeNull()
    const found = findHeadingRange(md, 2, 'Real Heading')
    expect(found).not.toBeNull()
    expect(found!.start).toBeGreaterThan(md.indexOf('---\n\n'))
    expect(md.slice(found!.start, found!.end)).toBe('## Real Heading')
  })

  it('counts and filters vault docs by layer and search query', () => {
    const counts = countLayerDocs(SAMPLE_DOCS)
    expect(counts.all).toBe(5)
    expect(counts.wiki).toBe(1)
    expect(counts.me).toBe(1)
    expect(counts.outputs).toBe(2)
    expect(counts.inbox).toBe(1)
    expect(counts.raw).toBe(0)

    expect(filterVaultDocs(SAMPLE_DOCS, 'wiki', '')).toHaveLength(1)
    expect(filterVaultDocs(SAMPLE_DOCS, 'all', 'architecture').map((d) => d.stem)).toEqual(['agent-loop'])
    expect(filterVaultDocs(SAMPLE_DOCS, 'all', 'my-post').map((d) => d.title)).toEqual(['My Post'])
  })

  it('builds combined graph model with 25_Me toggle, edge filtering, search matching, and hsl colors', () => {
    const withMe = buildGraphModel(SAMPLE_GRAPH, SAMPLE_ME_GRAPH, {
      includeMe: true,
      edgeFilter: 'all',
      searchQuery: 'thinking',
    })
    expect(withMe.nodes).toHaveLength(3)
    expect(withMe.edges).toHaveLength(3)
    expect(withMe.matchedNodeIds.has('25_Me/insights/2026-12-01-first-principles.md')).toBe(true)

    const directOnly = buildGraphModel(SAMPLE_GRAPH, SAMPLE_ME_GRAPH, {
      includeMe: false,
      edgeFilter: 'direct',
    })
    expect(directOnly.nodes).toHaveLength(2)
    expect(directOnly.edges).toHaveLength(1)
    expect(directOnly.edges[0]!.direct).toBe(true)

    const strongOnly = buildGraphModel(SAMPLE_GRAPH, SAMPLE_ME_GRAPH, {
      includeMe: false,
      edgeFilter: 'strong',
    })
    expect(strongOnly.edges).toHaveLength(1)
    expect(strongOnly.edges[0]!.weight).toBeGreaterThanOrEqual(2)

    const color = communityHueColor(0)
    expect(color.startsWith('hsl(')).toBe(true)
    expect(color.includes('#')).toBe(false)
  })
})
