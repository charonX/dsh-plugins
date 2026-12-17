import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Config } from '../src/config.js'
import { ArticleStore } from '../src/host/articles.js'
import { createRequestHandler } from '../src/host/http.js'
import { ImageGenService } from '../src/host/images.js'
import { SettingsStore } from '../src/host/settings.js'
import { SessionBindingStore } from '../src/host/sessionBinding.js'
import { DbsSkillLoader } from '../src/host/skills.js'
import { TopicStore } from '../src/host/topics.js'
import { VaultService } from '../src/host/vaultService.js'
import { resolveDefaultPaths } from '../src/index.js'
import type {
  ArticleDetail,
  InboxTriageResult,
  SyncVaultIndexResult,
  VaultDocumentDetail,
  VaultLintBundle,
  VaultOverviewSnapshot,
  VaultSaveDocResponse,
  VaultSearchResult,
  WriteHealthReportResult,
} from '../src/shared/api.js'
import { runDraftLint } from '../src/vault/draftLint.js'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

function createFixtureVault(): { rootDir: string; vaultRoot: string; outsideFile: string } {
  const rootDir = mkdtempSync(join(tmpdir(), 'media-station-vault-http-'))
  const vaultRoot = join(rootDir, 'knowledge')
  const outsideFile = join(rootDir, 'outside-secret.md')
  writeFileSync(outsideFile, '# Secret\nOutside vault', 'utf8')

  const dirs = [
    '00_Inbox/To_Process',
    '00_Inbox/assets/sample-img',
    '00_Inbox/topics',
    '10_Raw/articles',
    '10_Raw/clips',
    '10_Raw/podcasts',
    '10_Raw/assets',
    '20_Wiki/concepts',
    '25_Me/insights',
    '25_Me/voice',
    '30_Outputs/daily',
    '30_Outputs/drafts',
    '30_Outputs/health',
    '30_Outputs/qa',
    '99_System/Assets',
    'assets',
    'memory/daily',
  ]
  for (const d of dirs) {
    mkdirSync(join(vaultRoot, d), { recursive: true })
  }

  writeFileSync(
    join(vaultRoot, '00_Home.md'),
    [
      '---',
      'title: Knowledge Home',
      '---',
      '',
      '# Home',
      '',
      '## 统计',
      '',
      '| 类别 | 数量 |',
      '|------|------|',
      '| 概念卡片 | 0 |',
      '',
    ].join('\n'),
    'utf8',
  )

  writeFileSync(join(vaultRoot, '20_Wiki', 'purpose.md'), '---\ntitle: Purpose\n---\nKeep compounding.', 'utf8')
  writeFileSync(join(vaultRoot, '20_Wiki', 'log.md'), '---\ntitle: Log\n---\n- init', 'utf8')
  writeFileSync(join(vaultRoot, '20_Wiki', 'index.md'), '---\ntitle: Wiki Index\n---\n# Index\n', 'utf8')
  writeFileSync(join(vaultRoot, '25_Me', 'voice', 'VOICE_SPEC.md'), '---\ntitle: Voice\n---\nDirect.', 'utf8')

  writeFileSync(
    join(vaultRoot, '20_Wiki', 'concepts', 'agent-harness.md'),
    [
      '---',
      'title: Agent Harness',
      'description: 工具编排与上下文工程核心',
      'type: concept',
      'date: 2026-12-01',
      'tags: [agent, harness]',
      '---',
      '',
      '# Agent Harness',
      '',
      '关联概念 [[memory-loop]] 与待编译 [[unknown-concept]]。',
      '',
      '![示意图](../../assets/diagram.png)',
      '',
    ].join('\n'),
    'utf8',
  )

  writeFileSync(
    join(vaultRoot, '20_Wiki', 'concepts', 'memory-loop.md'),
    [
      '---',
      'title: Memory Loop',
      'description: 长期记忆闭环',
      'type: concept',
      'date: 2026-12-02',
      'tags: [agent, memory]',
      '---',
      '',
      '# Memory Loop',
      '',
      '回到 [[agent-harness]]。',
      '',
    ].join('\n'),
    'utf8',
  )

  writeFileSync(
    join(vaultRoot, '25_Me', 'insights', 'local-first-view.md'),
    [
      '---',
      'title: 本地优先的写作体验',
      'type: insight',
      'date: 2026-12-10',
      'status: evergreen',
      'tags: [writing]',
      '---',
      '',
      '直接修改 [[agent-harness]] 更顺手。',
      '',
    ].join('\n'),
    'utf8',
  )

  writeFileSync(
    join(vaultRoot, '00_Inbox', 'To_Process', '2026-12-01-clip-a.md'),
    [
      '---',
      'title: Clip A',
      'date: 2026-12-01',
      'channel: wechat',
      '---',
      '',
      'Inbox clip body ![pic](../assets/sample-img/pic.png)',
      '',
    ].join('\n'),
    'utf8',
  )

  writeFileSync(
    join(vaultRoot, '00_Inbox', 'To_Process', '2026-12-14-clip-b.md'),
    [
      '---',
      'title: Clip B',
      'date: 2026-12-14',
      'channel: newsletter',
      '---',
      '',
      'Newer inbox item.',
      '',
    ].join('\n'),
    'utf8',
  )

  writeFileSync(
    join(vaultRoot, '10_Raw', 'articles', 'raw-agent-note.md'),
    '---\ntitle: Raw Agent Note\ndate: 2026-12-03\n---\nRaw Agent details.',
    'utf8',
  )

  writeFileSync(join(vaultRoot, 'assets', 'diagram.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  writeFileSync(join(vaultRoot, '99_System', 'Assets', 'banner.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8')
  writeFileSync(join(vaultRoot, '00_Inbox', 'assets', 'sample-img', 'pic.png'), Buffer.from([137, 80, 78, 71]))

  cleanups.push(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  return { rootDir, vaultRoot, outsideFile }
}

async function startVaultTestServer(vaultRoot: string): Promise<{ baseUrl: string; settings: SettingsStore }> {
  const draftsDir = join(vaultRoot, '30_Outputs', 'drafts')
  const skillsDir = join(vaultRoot, 'skills')
  const settingsPath = join(vaultRoot, '.tmp-settings.json')
  const settings = new SettingsStore(settingsPath, {
    vaultDir: vaultRoot,
    draftsDir,
    dbsSkillsDir: skillsDir,
    extraAssetDirs: [join(vaultRoot, '99_System', 'Assets')],
  })
  const prefix = '/dsh-media-station'
  const articles = new ArticleStore({
    getDraftsDir: () => settings.getRaw().draftsDir,
    getExtraAssetDirs: () => settings.getRaw().extraAssetDirs,
    routePrefix: prefix,
  })
  const topics = new TopicStore({
    getTopicsDir: () => join(settings.getRaw().vaultDir, '30_Outputs', 'topics'),
  })
  const vault = new VaultService(
    () => settings.getRaw().vaultDir,
    articles,
  )
  const skillLoader = new DbsSkillLoader(() => settings.getRaw().dbsSkillsDir)
  const imageGen = new ImageGenService(settings)
  const bindings = new SessionBindingStore(join(vaultRoot, 'ai-sessions-test.json'))

  const handler = createRequestHandler({
    prefix,
    articles,
    topics,
    vault,
    settings,
    skills: skillLoader,
    imageGen,
    bindings,
    getHomeRoot: () => vaultRoot,
    resolveSessionCwd: () => vaultRoot,
    trustedHosts: () => undefined,
    logger: { warn: () => {}, info: () => {} },
  })

  const server: Server = createServer((req, res) => {
    void handler(req, res)
  })
  await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Failed to bind server')

  cleanups.push(async () => {
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))
  })

  return { baseUrl: `http://127.0.0.1:${address.port}${prefix}`, settings }
}

describe('vaultDir config & path derivation', () => {
  it('supports vaultDir in Config and derives vaultDir from draftsDir containing 20_Wiki ancestor', () => {
    const { rootDir, vaultRoot } = createFixtureVault()
    const parsed = Config({ vaultDir: vaultRoot })
    expect(parsed.vaultDir).toBe(vaultRoot)

    const emptyCtx = { get: () => undefined } as never
    const derivedFromDrafts = resolveDefaultPaths(
      emptyCtx,
      { draftsDir: join(vaultRoot, '30_Outputs', 'drafts') },
      join(rootDir, '.dsh'),
    )
    expect(derivedFromDrafts.vaultDir).toBe(vaultRoot)

    const explicitWins = resolveDefaultPaths(
      emptyCtx,
      { vaultDir: vaultRoot, draftsDir: join(rootDir, 'other-drafts') },
      join(rootDir, '.dsh'),
    )
    expect(explicitWins.vaultDir).toBe(vaultRoot)
    expect(explicitWins.draftsDir).toBe(join(rootDir, 'other-drafts'))
  })
})

describe('media-station Vault HTTP API', () => {
  it('serves overview, lint, search, assemble, and asset routes with strict sandbox checks', async () => {
    const { vaultRoot, outsideFile } = createFixtureVault()
    const { baseUrl } = await startVaultTestServer(vaultRoot)

    symlinkSync(outsideFile, join(vaultRoot, '20_Wiki', 'concepts', 'evil-link.md'))
    mkdirSync(join(vaultRoot, '.git'), { recursive: true })
    writeFileSync(join(vaultRoot, '.git', 'config'), '[core]\n\tbare = false\n', 'utf8')
    writeFileSync(join(vaultRoot, '.env'), 'SECRET_KEY=dummy\n', 'utf8')
    writeFileSync(join(vaultRoot, '20_Wiki', 'concepts', 'note.txt'), 'plain text\n', 'utf8')

    const overviewResp = await fetch(`${baseUrl}/api/vault/overview`)
    expect(overviewResp.status).toBe(200)
    const overview = (await overviewResp.json()) as VaultOverviewSnapshot
    expect(overview.docs.some((d) => d.path === '20_Wiki/concepts/agent-harness.md')).toBe(true)
    expect(overview.draftLint.articles).toEqual([])
    expect(overview.rawLedger.raw_total).toBe(1)
    expect(overview.inboxItems.length).toBe(2)
    expect(overview.purposeMd).toContain('Keep compounding')
    expect(overview.logMd).toContain('init')
    expect(overview.voiceSpecMd).toContain('Direct')

    const lintResp = await fetch(`${baseUrl}/api/vault/lint`)
    expect(lintResp.status).toBe(200)
    const lintBundle = (await lintResp.json()) as VaultLintBundle
    expect(lintBundle.wikiLint.totalPages).toBeGreaterThanOrEqual(2)
    expect(lintBundle.rawLedger.raw_total).toBe(1)
    expect(lintBundle.inboxItems.length).toBe(2)

    const docResp = await fetch(
      `${baseUrl}/api/vault/doc?path=${encodeURIComponent('20_Wiki/concepts/agent-harness.md')}`,
    )
    expect(docResp.status).toBe(200)
    const doc = (await docResp.json()) as VaultDocumentDetail
    expect(doc.layer).toBe('wiki')
    expect(doc.dirRel).toBe('20_Wiki/concepts')
    expect(doc.resolvedOutlinks.some((l) => l.path === '20_Wiki/concepts/memory-loop.md')).toBe(true)
    expect(doc.deadLinks).toContain('unknown-concept')
    expect(doc.backlinks.some((b) => b.path === '20_Wiki/concepts/memory-loop.md')).toBe(true)

    const escapeDocResp = await fetch(`${baseUrl}/api/vault/doc?path=${encodeURIComponent('../outside-secret.md')}`)
    expect(escapeDocResp.status).toBe(403)

    const symlinkEscapeResp = await fetch(
      `${baseUrl}/api/vault/doc?path=${encodeURIComponent('20_Wiki/concepts/evil-link.md')}`,
    )
    expect(symlinkEscapeResp.status).toBe(403)

    const missingDocResp = await fetch(
      `${baseUrl}/api/vault/doc?path=${encodeURIComponent('20_Wiki/concepts/does-not-exist.md')}`,
    )
    expect(missingDocResp.status).toBe(404)

    for (const forbiddenRead of ['.git/config', '.env', '.env.local']) {
      const forbiddenReadResp = await fetch(
        `${baseUrl}/api/vault/doc?path=${encodeURIComponent(forbiddenRead)}`,
      )
      expect(forbiddenReadResp.status).toBe(403)
    }

    const nonMdReadResp = await fetch(
      `${baseUrl}/api/vault/doc?path=${encodeURIComponent('20_Wiki/concepts/note.txt')}`,
    )
    expect([400, 403]).toContain(nonMdReadResp.status)

    const relAssetResp = await fetch(
      `${baseUrl}/api/vault/asset?dir=${encodeURIComponent('20_Wiki/concepts')}&src=${encodeURIComponent('../../assets/diagram.png')}`,
    )
    expect(relAssetResp.status).toBe(200)
    expect(relAssetResp.headers.get('content-type')).toBe('image/png')

    const rootAssetResp = await fetch(
      `${baseUrl}/api/vault/asset?dir=${encodeURIComponent('20_Wiki/concepts')}&src=${encodeURIComponent('99_System/Assets/banner.svg')}`,
    )
    expect(rootAssetResp.status).toBe(200)
    expect(rootAssetResp.headers.get('content-type')).toBe('image/svg+xml')

    const escapeAssetResp = await fetch(
      `${baseUrl}/api/vault/asset?dir=${encodeURIComponent('20_Wiki/concepts')}&src=${encodeURIComponent('../../../outside-secret.md')}`,
    )
    expect(escapeAssetResp.status).toBe(403)

    const searchResp = await fetch(`${baseUrl}/api/vault/search?q=Agent&scope=wiki&limit=5`)
    expect(searchResp.status).toBe(200)
    const searchData = (await searchResp.json()) as VaultSearchResult
    expect(searchData.totalHits).toBeGreaterThanOrEqual(1)
    expect(searchData.results[0]!.path).toBe('20_Wiki/concepts/agent-harness.md')

    const assembleResp = await fetch(`${baseUrl}/api/vault/assemble?topic=Agent&limit=10`)
    expect(assembleResp.status).toBe(200)
    const assembleData = (await assembleResp.json()) as { topic: string; buckets: { wiki: unknown[] } }
    expect(assembleData.topic).toBe('Agent')
    expect(assembleData.buckets.wiki.length).toBeGreaterThanOrEqual(1)
  })

  it('writes vault docs without creating .history/, syncs 20_Wiki index on wiki edits, and rejects forbidden paths', async () => {
    const { vaultRoot } = createFixtureVault()
    mkdirSync(join(vaultRoot, '.git'), { recursive: true })
    symlinkSync(join(vaultRoot, '.git'), join(vaultRoot, '20_Wiki', 'git-link'))
    mkdirSync(join(vaultRoot, '30_Outputs', 'drafts', '2026-12-15-sample'), { recursive: true })
    writeFileSync(
      join(vaultRoot, '30_Outputs', 'drafts', '2026-12-15-sample', 'draft.md'),
      '---\ntitle: Sample Draft\ndate: 2026-12-15\nstatus: draft\n---\n\n# Sample Draft\n',
      'utf8',
    )
    const { baseUrl } = await startVaultTestServer(vaultRoot)

    const nextWikiContent = [
      '---',
      'title: Agent Harness',
      'description: 工具编排与上下文工程核心（已更新）',
      'type: concept',
      'date: 2026-12-01',
      'tags: [agent, harness]',
      '---',
      '',
      '# Agent Harness',
      '',
      '已更新引用 [[memory-loop]]。',
      '',
    ].join('\n')

    const putWikiResp = await fetch(`${baseUrl}/api/vault/doc`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: '20_Wiki/concepts/agent-harness.md',
        content: nextWikiContent,
      }),
    })
    expect(putWikiResp.status).toBe(200)
    const savedWiki = (await putWikiResp.json()) as VaultSaveDocResponse
    expect(savedWiki.wikiIndexSynced).toBe(true)
    expect(savedWiki.deadLinks).toEqual([])
    expect(readFileSync(join(vaultRoot, '20_Wiki', 'concepts', 'agent-harness.md'), 'utf8')).toContain('已更新引用')
    expect(readFileSync(join(vaultRoot, '20_Wiki', 'index.md'), 'utf8')).toContain('[[agent-harness]]')
    expect(existsSync(join(vaultRoot, '20_Wiki', '.history'))).toBe(false)
    expect(existsSync(join(vaultRoot, '20_Wiki', 'concepts', '.history'))).toBe(false)
    expect(existsSync(join(vaultRoot, '.history'))).toBe(false)

    const putInboxResp = await fetch(`${baseUrl}/api/vault/doc`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: '00_Inbox/To_Process/2026-12-14-clip-b.md',
        content: '---\ntitle: Clip B\ndate: 2026-12-14\n---\nUpdated inbox content.\n',
      }),
    })
    expect(putInboxResp.status).toBe(200)
    const savedInbox = (await putInboxResp.json()) as VaultSaveDocResponse
    expect(savedInbox.wikiIndexSynced).toBe(false)
    expect(existsSync(join(vaultRoot, '00_Inbox', 'To_Process', '.history'))).toBe(false)

    const putDraftResp = await fetch(`${baseUrl}/api/vault/doc`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: '30_Outputs/drafts/2026-12-15-sample/draft.md',
        content: '---\ntitle: Sample Draft\ndate: 2026-12-15\nstatus: draft\n---\n\nUpdated draft body.\n',
      }),
    })
    expect(putDraftResp.status).toBe(200)
    const savedDraft = (await putDraftResp.json()) as VaultSaveDocResponse
    expect(savedDraft.wikiIndexSynced).toBe(false)
    expect(readFileSync(join(vaultRoot, '30_Outputs', 'drafts', '2026-12-15-sample', 'draft.md'), 'utf8')).toContain(
      'Updated draft body.',
    )
    expect(existsSync(join(vaultRoot, '30_Outputs', 'drafts', '2026-12-15-sample', '.history'))).toBe(false)
    expect(existsSync(join(vaultRoot, '30_Outputs', 'drafts', '.history'))).toBe(false)

    const symlinkWriteGitResp = await fetch(`${baseUrl}/api/vault/doc`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '20_Wiki/git-link/injected.md', content: 'blocked' }),
    })
    expect(symlinkWriteGitResp.status).toBe(403)
    expect(existsSync(join(vaultRoot, '.git', 'injected.md'))).toBe(false)

    for (const forbidden of [
      '.git/config.md',
      '.env',
      '20_Wiki/.env.local.md',
      '30_Outputs/drafts/sample/.history/123.md',
      'node_modules/pkg/readme.md',
      '20_Wiki/concepts/plain.txt',
      '../outside.md',
    ]) {
      const badResp = await fetch(`${baseUrl}/api/vault/doc`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: forbidden, content: 'blocked' }),
      })
      expect(badResp.status).toBeGreaterThanOrEqual(400)
      expect(badResp.status).toBeLessThan(500)
    }
  })

  it('executes sync-index, write-health-report, triage-inbox, and draft-from-doc passing runDraftLint with 0 errors', async () => {
    const { vaultRoot } = createFixtureVault()
    const { baseUrl } = await startVaultTestServer(vaultRoot)

    const syncResp = await fetch(`${baseUrl}/api/vault/actions/sync-index`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(syncResp.status).toBe(200)
    const syncData = (await syncResp.json()) as SyncVaultIndexResult
    expect(syncData.syncedFiles.some((f) => f.endsWith('20_Wiki/index.md'))).toBe(true)

    const reportResp = await fetch(`${baseUrl}/api/vault/actions/write-health-report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(reportResp.status).toBe(200)
    const reportData = (await reportResp.json()) as WriteHealthReportResult
    expect(reportData.path).toMatch(/^30_Outputs\/health\/health_check_.*\.md$/)
    expect(existsSync(join(vaultRoot, reportData.path))).toBe(true)

    const dryTriageResp = await fetch(`${baseUrl}/api/vault/actions/triage-inbox`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        archiveBefore: '2026-12-10',
        dryRun: true,
      }),
    })
    expect(dryTriageResp.status).toBe(200)
    const dryTriage = (await dryTriageResp.json()) as InboxTriageResult
    expect(dryTriage.dryRun).toBe(true)
    expect(dryTriage.moved).toBe(1)
    expect(existsSync(join(vaultRoot, '00_Inbox', 'To_Process', '2026-12-01-clip-a.md'))).toBe(true)

    const triageResp = await fetch(`${baseUrl}/api/vault/actions/triage-inbox`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        names: ['2026-12-01-clip-a.md'],
        destSubdir: 'articles',
        dryRun: false,
      }),
    })
    expect(triageResp.status).toBe(200)
    const triage = (await triageResp.json()) as InboxTriageResult
    expect(triage.moved).toBe(1)
    expect(existsSync(join(vaultRoot, '10_Raw', 'articles', '2026-12-01-clip-a.md'))).toBe(true)

    const draftFromWikiResp = await fetch(`${baseUrl}/api/vault/actions/draft-from-doc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourcePath: '20_Wiki/concepts/agent-harness.md',
        title: '从 Wiki 起草测试',
      }),
    })
    expect(draftFromWikiResp.status).toBe(201)
    const wikiDraft = (await draftFromWikiResp.json()) as ArticleDetail
    expect(wikiDraft.content).toContain('sources:')
    expect(wikiDraft.content).toContain('20_Wiki/concepts/agent-harness.md')
    expect(wikiDraft.content).toContain('status: draft')

    const draftFromMeResp = await fetch(`${baseUrl}/api/vault/actions/draft-from-doc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourcePath: '25_Me/insights/local-first-view.md',
      }),
    })
    expect(draftFromMeResp.status).toBe(201)
    const meDraft = (await draftFromMeResp.json()) as ArticleDetail
    expect(meDraft.content).toContain('personal_cards:')
    expect(meDraft.content).toContain('25_Me/insights/local-first-view.md')

    const lintResult = runDraftLint(vaultRoot)
    const errors = lintResult.issues.filter((i) => i.severity === 'error')
    expect(errors).toEqual([])
    expect(lintResult.articles.length).toBe(2)
  })
})
