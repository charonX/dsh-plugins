import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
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
  await ctx2.fiber.dispose()
  activeCtx = undefined
}, 240_000)
