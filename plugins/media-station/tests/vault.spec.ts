import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  extractFrontmatter,
  extractWikilinks,
  normalizeKey,
  sequenceMatcherRatio,
  titleSimilarity,
  tokenizeText,
} from '../src/vault/frontmatter.js'
import { generateReport, runLintAnalysis } from '../src/vault/wikiLint.js'
import { searchVault } from '../src/vault/wikiSearch.js'
import { assembleTopic, resolveSafeAssembleOutPath } from '../src/vault/wikiAssemble.js'
import { runDraftLint } from '../src/vault/draftLint.js'
import { archiveInbox, listInbox } from '../src/vault/inboxTriage.js'
import { runRawLedger } from '../src/vault/rawLedger.js'
import { buildVaultSnapshot, readDocumentDetail } from '../src/vault/snapshot.js'
import { runCli } from '../src/cli.js'

const KNOWLEDGE_ROOT = resolve('/Users/zhanglei/charon/home-repos/repos/knowledge')
const BASELINE_DIR = resolve('/Users/zhanglei/charon/home-repos/scratch/tasks/2026-12-15-media-station-knowledge-studio/baseline')
const HAS_REAL_VAULT = existsSync(join(KNOWLEDGE_ROOT, '20_Wiki')) && existsSync(join(BASELINE_DIR, 'wiki_lint.json'))

const tempDirs: string[] = []

function makeTempVault(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ms-vault-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('vault frontmatter and text helpers', () => {
  it('parses scalars, quotes, dates as strings, inline arrays, multiline lists, booleans, numbers, and null', () => {
    const md = [
      '---',
      'title: "Agent: OS & Application"',
      "subtitle: 'Single ''quoted'' value'",
      'date: 2026-12-01',
      'updated: 2026-12-15',
      'series_index: 3',
      'weight: 1.5',
      'published_flag: true',
      'archived_flag: false',
      'empty_val:',
      'null_val: null',
      'tilde_val: ~',
      'tags: [AI, "Agent OS", \'pstack\']',
      'sources:',
      '  - "10_Raw/articles/a.md"',
      '  - 10_Raw/articles/b.md',
      '---',
      '',
      '# Body Heading',
      'Body content',
    ].join('\n')

    const { frontmatter, body } = extractFrontmatter(md)
    expect(frontmatter.title).toBe('Agent: OS & Application')
    expect(frontmatter.subtitle).toBe("Single 'quoted' value")
    expect(frontmatter.date).toBe('2026-12-01')
    expect(typeof frontmatter.date).toBe('string')
    expect(frontmatter.updated).toBe('2026-12-15')
    expect(frontmatter.series_index).toBe(3)
    expect(frontmatter.weight).toBe(1.5)
    expect(frontmatter.published_flag).toBe(true)
    expect(frontmatter.archived_flag).toBe(false)
    expect(frontmatter.empty_val).toBeNull()
    expect(frontmatter.null_val).toBeNull()
    expect(frontmatter.tilde_val).toBeNull()
    expect(frontmatter.tags).toEqual(['AI', 'Agent OS', 'pstack'])
    expect(frontmatter.sources).toEqual(['10_Raw/articles/a.md', '10_Raw/articles/b.md'])
    expect(body).toContain('# Body Heading')
  })

  it('extracts CRLF frontmatter and ignores --- inside field values', () => {
    const md = [
      '---',
      'title: "Hello --- World"',
      'description: "A --- B"',
      'date: 2026-12-15',
      '---',
      '',
      '# Body Title',
      '',
      '---',
      '',
      'After hr',
    ].join('\r\n')

    const { frontmatter, body } = extractFrontmatter(md)
    expect(frontmatter.title).toBe('Hello --- World')
    expect(frontmatter.description).toBe('A --- B')
    expect(frontmatter.date).toBe('2026-12-15')
    expect(body).toContain('# Body Title')
    expect(body).toContain('After hr')
    expect(body).not.toContain('description:')
  })

  it('extracts wikilinks while ignoring fenced code blocks and stripping anchors/aliases', () => {
    const text = [
      'See [[Agent_OS与Application分层|Agent OS]] and [[concepts/Hermes_Agent#loop]].',
      '```markdown',
      'Example [[Ignored_In_Code]] here',
      '```',
      'Also [[间接提示]].',
    ].join('\n')
    expect(extractWikilinks(text)).toEqual([
      'Agent_OS与Application分层',
      'concepts/Hermes_Agent',
      '间接提示',
    ])
  })

  it('normalizes keys with NFKC, prefixes, and .md suffix', () => {
    expect(normalizeKey('[[20_Wiki/concepts/ＡＩ_Agent.md#sec|Alias]]')).toBe('concepts/ai_agent')
    expect(normalizeKey('wiki/Hermes_Agent.md')).toBe('hermes_agent')
  })

  it('tokenizes CJK bigrams and English words', () => {
    const tokens = tokenizeText('Agent 的验证与杠杆 pstack')
    expect(tokens.has('agent')).toBe(true)
    expect(tokens.has('pstack')).toBe(true)
    expect(tokens.has('的验')).toBe(true)
    expect(tokens.has('验证')).toBe(true)
    expect(tokens.has('证与')).toBe(true)
  })

  it('computes SequenceMatcher ratio and titleSimilarity matching difflib', () => {
    expect(sequenceMatcherRatio('abcde', 'abxde')).toBeCloseTo(0.8, 5)
    expect(titleSimilarity('Agent_OS', 'agent_os')).toBe(1)
    expect(titleSimilarity('Hermes Agent', 'Hermes_Agent_v2')).toBeGreaterThanOrEqual(0.75)
  })
})

describe('vault write operations on temp fixtures', () => {
  it('syncs 20_Wiki/index.md and 00_Home.md stats without emoji in report', () => {
    const root = makeTempVault()
    mkdirSync(join(root, '20_Wiki', 'concepts'), { recursive: true })
    mkdirSync(join(root, '20_Wiki', 'mocs'), { recursive: true })
    mkdirSync(join(root, '10_Raw', 'articles'), { recursive: true })
    mkdirSync(join(root, '25_Me', 'opinions'), { recursive: true })

    writeFileSync(
      join(root, '00_Home.md'),
      [
        '# Home',
        '',
        '## 统计',
        '',
        '| 类别 | 数量 |',
        '|------|------|',
        '| 概念卡片 | 0 |',
        '| 人物笔记 | 0 |',
        '| 文章摘要 | 0 |',
        '| MOC 索引 | 0 |',
        '| 原始文章 | 0 |',
        '| 个人素材卡 (25_Me) | 0 |',
        '',
        '---',
      ].join('\n'),
      'utf-8',
    )

    writeFileSync(
      join(root, '20_Wiki', 'mocs', 'MOC_Test.md'),
      '---\ntitle: MOC Test\ntype: moc\ndate: 2026-12-01\ntags: [MOC]\n---\n\nSee [[Concept_A]]\n',
      'utf-8',
    )
    writeFileSync(
      join(root, '20_Wiki', 'concepts', 'Concept_A.md'),
      '---\ntitle: Concept A\ntype: concept\ndate: 2026-12-01\ntags: [AI]\n---\n\nBack to [[MOC_Test]]\n',
      'utf-8',
    )

    const result = runLintAnalysis(join(root, '20_Wiki'), { syncIndex: true })
    expect(result.totalPages).toBe(2)
    expect(result.syncedFiles.length).toBe(2)

    const indexContent = readFileSync(join(root, '20_Wiki', 'index.md'), 'utf-8')
    expect(indexContent).toContain('[[MOC_Test]]')
    expect(indexContent).toContain('[[Concept_A]]')

    const homeContent = readFileSync(join(root, '00_Home.md'), 'utf-8')
    expect(homeContent).toContain('| 概念卡片 | 1 |')
    expect(homeContent).toContain('| MOC 索引 | 1 |')

    const report = generateReport(result)
    expect(report).not.toContain('🎉')
  })

  it('refuses wiki-assemble --out inside 30_Outputs/drafts', () => {
    const root = makeTempVault()
    mkdirSync(join(root, '30_Outputs', 'drafts'), { recursive: true })
    expect(() => resolveSafeAssembleOutPath(root, '30_Outputs/drafts/bad.md')).toThrow()
    expect(() => resolveSafeAssembleOutPath(root, '30_Outputs/drafts/slug/brief.md')).toThrow()
    const safe = resolveSafeAssembleOutPath(root, 'brief.md')
    expect(safe).toBe(join(root, 'brief.md'))
  })

  it('archives inbox files and referenced assets then refreshes index', () => {
    const root = makeTempVault()
    mkdirSync(join(root, '00_Inbox', 'To_Process'), { recursive: true })
    mkdirSync(join(root, '00_Inbox', 'assets', 'clip-img'), { recursive: true })
    mkdirSync(join(root, '20_Wiki', 'concepts'), { recursive: true })
    writeFileSync(join(root, '00_Inbox', 'assets', 'clip-img', 'fig1.png'), 'png', 'utf-8')
    writeFileSync(
      join(root, '00_Inbox', 'To_Process', '2026-12-02-ext-article.md'),
      '---\ntitle: Ext\nchannel: x\ndate: 2026-12-02\n---\n\n![fig](../assets/clip-img/fig1.png)\n',
      'utf-8',
    )
    writeFileSync(
      join(root, '00_Inbox', 'To_Process', '2026-12-03-my-note.md'),
      '---\ntitle: Note\nchannel: note\ndate: 2026-12-03\n---\n\nMy personal note\n',
      'utf-8',
    )

    const listed = listInbox(root)
    expect(listed.total).toBe(2)

    const dry = archiveInbox(root, {
      archiveBefore: '2026-12-10',
      excludeChannels: ['note'],
      dryRun: true,
    })
    expect(dry.moved).toBe(1)
    expect(existsSync(join(root, '00_Inbox', 'To_Process', '2026-12-02-ext-article.md'))).toBe(true)

    const real = archiveInbox(root, {
      archiveBefore: '2026-12-10',
      excludeChannels: ['note'],
      dryRun: false,
    })
    expect(real.moved).toBe(1)
    expect(existsSync(join(root, '00_Inbox', 'To_Process', '2026-12-02-ext-article.md'))).toBe(false)
    expect(existsSync(join(root, '10_Raw', 'articles', '2026-12-02-ext-article.md'))).toBe(true)
    expect(existsSync(join(root, '10_Raw', 'assets', 'clip-img', 'fig1.png'))).toBe(true)
    expect(existsSync(join(root, '00_Inbox', 'To_Process', '2026-12-03-my-note.md'))).toBe(true)
    expect(existsSync(join(root, '20_Wiki', 'index.md'))).toBe(true)
  })

  it('validates draft-lint contracts and snapshots', () => {
    const root = makeTempVault()
    mkdirSync(join(root, '30_Outputs', 'drafts', '2026-12-10-good'), { recursive: true })
    mkdirSync(join(root, '10_Raw', 'articles'), { recursive: true })
    mkdirSync(join(root, '20_Wiki', 'concepts'), { recursive: true })
    mkdirSync(join(root, '25_Me', 'opinions'), { recursive: true })

    writeFileSync(join(root, '10_Raw', 'articles', 'src.md'), '# Source\n', 'utf-8')
    writeFileSync(
      join(root, '30_Outputs', 'drafts', '2026-12-10-good', 'draft.md'),
      '---\ntitle: Good Draft\nstatus: draft\ndate: 2026-12-10\nsources:\n  - 10_Raw/articles/src.md\n---\n\nSee [[Concept_One]].\n',
      'utf-8',
    )
    writeFileSync(
      join(root, '30_Outputs', 'drafts', 'legacy-2.md'),
      '---\ntitle: Legacy\nstatus: bad_status\n---\n\nText\n',
      'utf-8',
    )
    writeFileSync(
      join(root, '20_Wiki', 'concepts', 'Concept_One.md'),
      '---\ntitle: Concept One\ntype: concept\ndate: 2026-12-10\ntags: [AI]\n---\n\n# Heading\n\nBody text [[Missing_Concept]].\n',
      'utf-8',
    )
    writeFileSync(
      join(root, '25_Me', 'opinions', 'my-op.md'),
      '---\ntitle: My Opinion\ntype: opinion\ndate: 2026-12-10\ntags: [AI]\ncommodity_idea: "[[Concept_One]]"\n---\n\nOpinion text\n',
      'utf-8',
    )

    const lint = runDraftLint(root)
    expect(lint.articles).toHaveLength(2)
    expect(lint.issues.some((i) => i.code === 'invalid-status')).toBe(true)
    expect(lint.issues.some((i) => i.code === 'version-suffix')).toBe(true)

    const snapshot = buildVaultSnapshot(root)
    expect(snapshot.meCards).toHaveLength(1)
    expect(snapshot.meGraph.edges).toHaveLength(1)

    const detail = readDocumentDetail(root, '20_Wiki/concepts/Concept_One.md')
    expect(detail).not.toBeNull()
    expect(detail?.deadLinks).toEqual(['Missing_Concept'])
    expect(detail?.backlinks.map((b) => b.path)).toContain('25_Me/opinions/my-op.md')
    expect(detail?.toc).toEqual([{ level: 1, text: 'Heading' }])
    expect(readDocumentDetail(root, '../etc/passwd')).toBeNull()

    expect(runCli(['wiki-assemble', 'Concept', '--root', root, '--out', '30_Outputs/drafts/bad.md'])).toBe(1)
    expect(runCli(['wiki-assemble', 'Concept', '--root', root, '--out', 'brief.md'])).toBe(0)
    expect(existsSync(join(root, 'brief.md'))).toBe(true)
    expect(runCli(['unknown-cmd'])).toBe(1)
  })
})

describe.skipIf(!HAS_REAL_VAULT)('parity against Python baselines on repos/knowledge', () => {
  it('matches baseline/wiki_lint.json', () => {
    const baseline = JSON.parse(readFileSync(join(BASELINE_DIR, 'wiki_lint.json'), 'utf-8'))
    const actual = runLintAnalysis(join(KNOWLEDGE_ROOT, '20_Wiki'), { syncIndex: false })

    expect(actual.totalPages).toBe(baseline.totalPages)
    expect(actual.typeCounts).toEqual(baseline.typeCounts)
    expect(actual.severityCounts).toEqual(baseline.severityCounts)
    expect(actual.categoryCounts).toEqual(baseline.categoryCounts)
    expect(actual.issues).toEqual(baseline.issues)
    expect(actual.compilePriority).toEqual(baseline.compilePriority)
    expect(actual.vaultStats).toEqual(baseline.vaultStats)
    expect(actual.graph.nodes).toEqual(baseline.graph.nodes)
    expect(actual.graph.edges).toEqual(baseline.graph.edges)
    expect(actual.graph.communities).toEqual(baseline.graph.communities)
    expect(actual.graph.bridgeNodes).toEqual(baseline.graph.bridgeNodes)
    expect(actual.graph.sparseCommunities).toEqual(baseline.graph.sparseCommunities)
    expect(actual.graph.surprisingConnections).toEqual(baseline.graph.surprisingConnections)
  })

  it('matches baseline/wiki_search_agent.json', () => {
    const baseline = JSON.parse(readFileSync(join(BASELINE_DIR, 'wiki_search_agent.json'), 'utf-8'))
    const actual = searchVault(KNOWLEDGE_ROOT, 'Agent', 'all', 20)

    expect(actual.query).toBe(baseline.query)
    expect(actual.scope).toBe(baseline.scope)
    expect(actual.totalHits).toBe(baseline.totalHits)
    expect(actual.results).toEqual(baseline.results)
  })

  it('matches baseline/wiki_assemble_writing.json', () => {
    const baseline = JSON.parse(readFileSync(join(BASELINE_DIR, 'wiki_assemble_writing.json'), 'utf-8'))
    const actual = assembleTopic(KNOWLEDGE_ROOT, '写作', 24)

    expect(actual.topic).toBe(baseline.topic)
    expect(actual.assessment).toEqual(baseline.assessment)
    expect(actual.buckets).toEqual(baseline.buckets)
  })

  it('matches baseline/draft_lint.json', () => {
    const baseline = JSON.parse(readFileSync(join(BASELINE_DIR, 'draft_lint.json'), 'utf-8'))
    const actual = runDraftLint(KNOWLEDGE_ROOT)

    expect(actual).toEqual(baseline)
  })

  it('matches baseline/raw_ledger.json', () => {
    const baseline = JSON.parse(readFileSync(join(BASELINE_DIR, 'raw_ledger.json'), 'utf-8'))
    const actual = runRawLedger(KNOWLEDGE_ROOT)

    expect(actual).toEqual(baseline)
  })

  it('matches baseline/inbox_triage_list.txt and snapshots real vault', () => {
    const baselineTxt = readFileSync(join(BASELINE_DIR, 'inbox_triage_list.txt'), 'utf-8').trim()
    const actualInbox = listInbox(KNOWLEDGE_ROOT)
    expect(actualInbox.total).toBe(0)
    expect(baselineTxt).toContain('共 0 篇')

    const snapshot = buildVaultSnapshot(KNOWLEDGE_ROOT)
    expect(snapshot.lint.totalPages).toBe(34)
    expect(snapshot.meCards.length).toBe(8)
    expect(snapshot.dailyOutputs.length).toBe(4)

    const detail = readDocumentDetail(KNOWLEDGE_ROOT, '20_Wiki/concepts/Agent_OS与Application分层.md')
    expect(detail).not.toBeNull()
    expect(detail?.backlinks.length).toBeGreaterThan(0)
  })

  it('executes built CLI lib/cli.js across all 6 subcommands when built', () => {
    const cliPath = resolve('/Users/zhanglei/charon/home-repos/repos/dsh/.dsh-worktrees/feat-media-station-knowledge-studio/plugins/media-station/lib/cli.js')
    if (!existsSync(cliPath)) {
      return
    }
    const lintJson = JSON.parse(
      execFileSync('node', [cliPath, 'wiki-lint', '--root', KNOWLEDGE_ROOT, '--json'], { encoding: 'utf-8' }),
    )
    expect(lintJson.totalPages).toBe(34)

    const searchJson = JSON.parse(
      execFileSync('node', [cliPath, 'wiki-search', 'Agent', '--root', KNOWLEDGE_ROOT, '--json'], { encoding: 'utf-8' }),
    )
    expect(searchJson.totalHits).toBeGreaterThan(0)

    const assembleJson = JSON.parse(
      execFileSync('node', [cliPath, 'wiki-assemble', '写作', '--root', KNOWLEDGE_ROOT, '--json'], { encoding: 'utf-8' }),
    )
    expect(assembleJson.topic).toBe('写作')

    const draftJson = JSON.parse(
      execFileSync('node', [cliPath, 'draft-lint', '--root', KNOWLEDGE_ROOT, '--json'], { encoding: 'utf-8' }),
    )
    expect(draftJson.articles.length).toBeGreaterThan(0)

    const ledgerJson = JSON.parse(
      execFileSync('node', [cliPath, 'raw-ledger', '--root', KNOWLEDGE_ROOT, '--json'], { encoding: 'utf-8' }),
    )
    expect(ledgerJson.raw_total).toBe(31)

    const inboxJson = JSON.parse(
      execFileSync('node', [cliPath, 'inbox-triage', '--root', KNOWLEDGE_ROOT, '--list', '--json'], { encoding: 'utf-8' }),
    )
    expect(inboxJson.total).toBe(0)
  })
})
