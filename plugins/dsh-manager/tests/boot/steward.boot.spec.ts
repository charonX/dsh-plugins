import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '../../src/index.ts'
import { bootTestProfile } from './boot-test-profile.ts'

const dshManagerEntry = resolve(import.meta.dirname, '../../lib/index.js')

let home: string | undefined
let homeRepoRoot: string | undefined
let subRepo: string | undefined
let activeCtx: Context | undefined

async function writeOverlay(dir: string, repoRoot: string): Promise<string> {
  const overlay = join(dir, 'steward-boot.patch.yml')
  await writeFile(overlay, [
    '- insert:',
    '    - id: dsh-manager',
    `      name: ${JSON.stringify(dshManagerEntry)}`,
    '      config:',
    `        homeRepoRoot: ${JSON.stringify(repoRoot)}`,
    '',
  ].join('\n'), 'utf8')
  return overlay
}

afterAll(async () => {
  await activeCtx?.fiber.dispose().catch(() => {})
  if (home !== undefined) await rm(home, { recursive: true, force: true })
  if (homeRepoRoot !== undefined) await rm(homeRepoRoot, { recursive: true, force: true })
  if (subRepo !== undefined) await rm(subRepo, { recursive: true, force: true })
})

test('boots real web profile with dsh-manager, anchors main session across restarts, and isolates MEMORY.md', async () => {
  home = await mkdtemp(join(tmpdir(), 'dsh-steward-boot-home-'))
  homeRepoRoot = await mkdtemp(join(tmpdir(), 'dsh-steward-home-repo-'))
  subRepo = await mkdtemp(join(tmpdir(), 'dsh-steward-sub-repo-'))
  await mkdir(join(homeRepoRoot, 'memory'), { recursive: true })
  await writeFile(join(homeRepoRoot, 'memory', 'MEMORY.md'), 'BOOT_MEM_ANCHOR\n', 'utf8')

  const overlay = await writeOverlay(home, homeRepoRoot)

  const ctx1 = await bootTestProfile({
    binName: 'dsh-manager-test',
    profile: 'web',
    overlayPaths: [overlay],
    home,
  })
  activeCtx = ctx1
  const main1 = await ctx1.dshManagerSteward.ensureMainSession()
  expect(main1.sessionId).toBeTruthy()
  expect(main1.cwd).toBe(homeRepoRoot)

  const systemPrompt1 = ctx1.get('systemPrompt') as {
    assemble(ctx: { agent?: unknown; scope?: unknown }): Promise<{ contexts: Array<{ text: string }> }>
  }
  const mainAgent1 = ctx1.agents.get(main1.sessionId as never)!
  const mainAsm = await systemPrompt1.assemble({ agent: mainAgent1, scope: mainAgent1 })
  expect(mainAsm.contexts.map(c => c.text).join('\n')).toContain('BOOT_MEM_ANCHOR')

  await ctx1.fiber.dispose()
  activeCtx = undefined

  const ctx2 = await bootTestProfile({
    binName: 'dsh-manager-test',
    profile: 'web',
    overlayPaths: [overlay],
    home,
  })
  activeCtx = ctx2
  const main2 = await ctx2.dshManagerSteward.ensureMainSession()
  expect(main2.sessionId).toBe(main1.sessionId)
  expect(await ctx2.dshManagerSteward.persistedMainCount()).toBe(1)

  const status = await ctx2.dshManagerSteward.status()
  expect(status.memory.content).toContain('BOOT_MEM_ANCHOR')

  const attached = ctx2.workspaceRegistry.list()
    .find(workspace => workspace.sessionIds.includes(main2.sessionId as never))
  expect(attached).toBeDefined()
  expect(status.main?.pinned).toBe(false)

  const candidates = await ctx2.dshManagerSteward.listSessions()
  expect(candidates.sessions.some(candidate => candidate.sessionId === main2.sessionId)).toBe(true)

  const pinnedCwd = join(homeRepoRoot, 'pinned-repo')
  await mkdir(pinnedCwd, { recursive: true })
  const pinnedSessionId = 'session-steward-pinned-boot'
  await ctx2.agents.create({
    sessionId: pinnedSessionId as never,
    meta: { cwd: pinnedCwd },
  })
  const pinned = await ctx2.dshManagerSteward.setMainSession({ sessionId: pinnedSessionId })
  expect(pinned.main?.sessionId).toBe(pinnedSessionId)
  expect(pinned.main?.pinned).toBe(true)
  expect((await ctx2.dshManagerSteward.status()).main?.cwd).toBe(pinnedCwd)

  await ctx2.fiber.dispose()
  activeCtx = undefined

  const ctx3 = await bootTestProfile({
    binName: 'dsh-manager-test',
    profile: 'web',
    overlayPaths: [overlay],
    home,
  })
  activeCtx = ctx3
  const pinnedAfterRestart = await ctx3.dshManagerSteward.ensureMainSession()
  expect(pinnedAfterRestart.sessionId).toBe(pinnedSessionId)
  expect(pinnedAfterRestart.pinned).toBe(true)

  const unpinned = await ctx3.dshManagerSteward.setMainSession({ sessionId: null })
  expect(unpinned.main?.pinned).toBe(false)
  expect(unpinned.main?.cwd).toBe(homeRepoRoot)
  expect(unpinned.main?.sessionId).not.toBe(pinnedSessionId)
  await ctx3.fiber.dispose()
  activeCtx = undefined
}, 240_000)
