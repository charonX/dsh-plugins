import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import DshManagerSteward from '../src/index.ts'
import { truncateUtf8WithMarker } from '../src/memory.ts'
import { createStewardTestHarness } from './helpers.ts'

describe('AC-2 home-repos memory isolation, search, and budget truncation', () => {
  it('injects MEMORY.md only into the Steward main session, blocks child memory access, searches topics, and enforces byte budget', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const memDir = join(fixture.homeRepoRoot, 'memory')
      mkdirSync(join(memDir, 'topics'), { recursive: true })
      writeFileSync(join(memDir, 'MEMORY.md'), 'MEM_ANCHOR_V1\n{{literal_braces}}\n' + 'x'.repeat(220), 'utf8')
      writeFileSync(join(memDir, 'topics', 'ops.md'), '# Ops\nAlways verify against real build.\n', 'utf8')

      const tiny = truncateUtf8WithMarker('x'.repeat(100), 10)
      expect(tiny.truncated).toBe(true)
      expect(tiny.bytes).toBeLessThanOrEqual(10)

      await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
        memoryBudgetBytes: 80,
      })
      const main = await fixture.ctx.dshManagerSteward.ensureMainSession()
      const mainAgent = fixture.ctx.agents.get(brandString<SessionId>(main.sessionId))!
      const childHandle = await fixture.ctx.agents.create({
        sessionId: brandString<SessionId>('child-workspace-session'),
        meta: { cwd: '/tmp' },
      })

      const systemPrompt = fixture.ctx.get('systemPrompt') as {
        assemble(ctx: { agent?: unknown; scope?: unknown }): Promise<{
          sections: Array<{ text: string }>
          contexts: Array<{ text: string }>
        }>
      }

      const mainAssembly = await systemPrompt.assemble({ agent: mainAgent, scope: mainAgent })
      const mainText = [...mainAssembly.sections, ...mainAssembly.contexts].map(item => item.text).join('\n')
      expect(mainText).toContain('MEM_ANCHOR_V1')
      expect(mainText).toContain('[steward-memory: truncated')

      const childAssembly = await systemPrompt.assemble({ agent: childHandle.agent, scope: childHandle.agent })
      const childText = [...childAssembly.sections, ...childAssembly.contexts].map(item => item.text).join('\n')
      expect(childText).not.toContain('MEM_ANCHOR_V1')

      const tools = fixture.ctx.get('tools') as {
        resolve(ctx: { agent: unknown; modelSelection: { provider: string; model: string }; signal: AbortSignal }): Promise<unknown>
        executable(name: string, scope?: unknown, toolSet?: unknown): { execute(args: unknown, exec: unknown): Promise<unknown> } | undefined
        get(name: string, scope?: unknown): { execute(args: unknown, exec: unknown): Promise<unknown> } | undefined
      }

      const childToolSet = await tools.resolve({
        agent: childHandle.agent,
        modelSelection: { provider: 'mock', model: 'mock' },
        signal: new AbortController().signal,
      })
      expect(tools.executable('steward_memory_read', childHandle.agent, childToolSet)).toBeUndefined()
      expect(tools.executable('steward_memory_search', childHandle.agent, childToolSet)).toBeUndefined()
      expect(tools.executable('steward_memory_write', childHandle.agent, childToolSet)).toBeUndefined()
      expect(tools.executable('steward_spawn_session', childHandle.agent, childToolSet)).toBeUndefined()
      await expect(
        tools.get('steward_memory_read')!.execute({ target: 'core' }, { agent: childHandle.agent, signal: new AbortController().signal }),
      ).rejects.toThrow(/Steward Main/)

      const mainToolSet = await tools.resolve({
        agent: mainAgent,
        modelSelection: { provider: 'mock', model: 'mock' },
        signal: new AbortController().signal,
      })
      const writeTool = tools.executable('steward_memory_write', mainAgent, mainToolSet)!
      await writeTool.execute(
        { target: 'topic', topic: 'deploy', content: 'Deploy note UNIQUE_DEPLOY_KEY' },
        { agent: mainAgent, signal: new AbortController().signal },
      )
      expect(readFileSync(join(memDir, 'topics', 'deploy.md'), 'utf8')).toContain('UNIQUE_DEPLOY_KEY')

      const searchTool = tools.executable('steward_memory_search', mainAgent, mainToolSet)!
      const hits = await searchTool.execute(
        { query: 'UNIQUE_DEPLOY_KEY' },
        { agent: mainAgent, signal: new AbortController().signal },
      ) as { matches: Array<{ file: string; line: number; text: string }> }
      expect(hits.matches).toHaveLength(1)
      expect(hits.matches[0]?.file).toBe('topics/deploy.md')

      console.log('PASS AC-2 memory-isolation-and-persistence')
    } finally {
      await fixture.dispose()
    }
  })
})

describe('AC-2b configurable memory root', () => {
  it('reads MEMORY.md from memoryRoot instead of the homeRepoRoot default', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const customMemory = join(fixture.homeRepoRoot, 'custom-memory')
      mkdirSync(join(customMemory, 'topics'), { recursive: true })
      writeFileSync(join(customMemory, 'MEMORY.md'), 'CUSTOM_MEMORY_ROOT\n', 'utf8')

      const handle = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
        memoryRoot: customMemory,
      })
      await fixture.ctx.dshManagerSteward.ensureMainSession()

      const view = await fixture.ctx.dshManagerSteward.readCoreMemory()
      expect(view.path).toBe(join(customMemory, 'MEMORY.md'))
      expect(view.content).toContain('CUSTOM_MEMORY_ROOT')
      expect(view.path).not.toBe(join(fixture.homeRepoRoot, 'memory', 'MEMORY.md'))
      console.log(`PASS AC-2b memory-root-override path=${view.path}`)
      await handle.dispose()
    } finally {
      await fixture.dispose()
    }
  })
})
