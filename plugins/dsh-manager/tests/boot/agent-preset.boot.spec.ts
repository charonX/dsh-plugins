import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '../../src/index.ts'
import { bootTestProfile } from './boot-test-profile.ts'

const dshManagerEntry = resolve(import.meta.dirname, '../../lib/index.js')

let home: string | undefined
let homeRepoRoot: string | undefined
let activeCtx: Context | undefined

async function writeOverlay(dir: string, repoRoot: string): Promise<string> {
  const overlay = join(dir, 'steward-preset-boot.patch.yml')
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

function toolNames(ctx: Context, agent: Agent): string[] {
  const tools = ctx.get('tools') as { getAll(scope?: Agent): readonly { name: string }[] }
  return tools.getAll(agent).map(tool => tool.name).sort()
}

afterAll(async () => {
  await activeCtx?.fiber.dispose().catch(() => {})
  if (home !== undefined) await rm(home, { recursive: true, force: true })
  if (homeRepoRoot !== undefined) await rm(homeRepoRoot, { recursive: true, force: true })
})

test('steward main and dispatched sessions compose the Host agent preset, so shell and file tools exist', async () => {
  home = await mkdtemp(join(tmpdir(), 'dsh-steward-preset-home-'))
  homeRepoRoot = await mkdtemp(join(tmpdir(), 'dsh-steward-preset-repo-'))
  await mkdir(join(homeRepoRoot, 'memory'), { recursive: true })
  await writeFile(join(homeRepoRoot, 'memory', 'MEMORY.md'), 'PRESET_BOOT_ANCHOR\n', 'utf8')
  const targetRepo = join(homeRepoRoot, 'task-repo')
  await mkdir(targetRepo, { recursive: true })

  const overlay = await writeOverlay(home, homeRepoRoot)

  const ctx1 = await bootTestProfile({
    binName: 'dsh-manager-preset-test',
    profile: 'web',
    overlayPaths: [overlay],
    home,
  })
  activeCtx = ctx1

  expect(ctx1.agentPresets).toBeDefined()
  const defaultPreset = ctx1.agentPresets.defaultId
  expect(typeof defaultPreset).toBe('string')

  const main = await ctx1.dshManagerSteward.ensureMainSession()
  const mainAgent = ctx1.agents.get(main.sessionId as never)!
  expect(await ctx1.agentPresets.remoteComposedPreset(mainAgent)).toBe(defaultPreset)
  expect(toolNames(ctx1, mainAgent)).toEqual(expect.arrayContaining(['bash', 'read', 'write']))

  const spawnTool = ctx1.get('tools')?.get('steward_spawn_session', mainAgent) as {
    execute(args: unknown, exec: { readonly agent?: Agent; readonly signal: AbortSignal }): Promise<unknown>
  }
  const spawned = await spawnTool.execute(
    { cwd: targetRepo, title: 'Preset boot child', prompt: 'List the repository root.' },
    { agent: mainAgent, signal: new AbortController().signal },
  ) as { readonly sessionId: string }
  const childAgent = ctx1.agents.get(spawned.sessionId as never)!
  expect(await ctx1.agentPresets.remoteComposedPreset(childAgent)).toBe(defaultPreset)
  expect(toolNames(ctx1, childAgent)).toEqual(expect.arrayContaining(['bash', 'read', 'write']))

  await ctx1.fiber.dispose()
  activeCtx = undefined

  const ctx2 = await bootTestProfile({
    binName: 'dsh-manager-preset-test',
    profile: 'web',
    overlayPaths: [overlay],
    home,
  })
  activeCtx = ctx2

  const resumed = await ctx2.dshManagerSteward.ensureMainSession()
  expect(resumed.sessionId).toBe(main.sessionId)
  const resumedAgent = ctx2.agents.get(resumed.sessionId as never)!
  expect(await ctx2.agentPresets.remoteComposedPreset(resumedAgent)).toBe(defaultPreset)
  expect(toolNames(ctx2, resumedAgent)).toEqual(expect.arrayContaining(['bash', 'read', 'write']))

  await ctx2.fiber.dispose()
  activeCtx = undefined
}, 240_000)
