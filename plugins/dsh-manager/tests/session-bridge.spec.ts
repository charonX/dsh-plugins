import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import DshManagerSteward from '../src/index.ts'
import { createStewardTestHarness } from './helpers.ts'

describe('AC-4 cross-session spawn, send, list, and stop without task scaffolding', () => {
  it('spawns clean root workspace sessions without worktree or scratch scaffolding, steers/stops them, and resets stale running dispatches on reload', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const targetRepo = join(fixture.homeRepoRoot, 'target-repo')
      mkdirSync(targetRepo, { recursive: true })

      const firstHandle = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
      })
      const main = await fixture.ctx.dshManagerSteward.ensureMainSession()
      const mainAgent = fixture.ctx.agents.get(brandString<SessionId>(main.sessionId))!
      const tools = fixture.ctx.get('tools') as {
        resolve(ctx: { agent: unknown; modelSelection: { provider: string; model: string }; signal: AbortSignal }): Promise<unknown>
        executable(name: string, scope?: unknown, toolSet?: unknown): { execute(args: unknown, exec: unknown): Promise<unknown> } | undefined
      }
      const mainToolSet = await tools.resolve({
        agent: mainAgent,
        modelSelection: { provider: 'mock', model: 'mock' },
        signal: new AbortController().signal,
      })

      const mainStatusTool = tools.executable('steward_main_status', mainAgent, mainToolSet)!
      const statusOut = await mainStatusTool.execute({}, { agent: mainAgent, signal: new AbortController().signal }) as { homeRepoRoot: string }
      expect(statusOut.homeRepoRoot).toBe(fixture.homeRepoRoot)

      const spawnTool = tools.executable('steward_spawn_session', mainAgent, mainToolSet)!
      const spawned = await spawnTool.execute(
        { cwd: targetRepo, title: 'Fix API bug', prompt: 'Inspect code-dev.md and fix the API bug' },
        { agent: mainAgent, signal: new AbortController().signal },
      ) as { sessionId: string; status: string }

      expect(spawned.sessionId).toBeTruthy()
      expect(spawned.sessionId).not.toBe(main.sessionId)
      expect(spawned.status).toBe('running')
      expect(existsSync(join(targetRepo, '.dsh-worktrees'))).toBe(false)
      expect(existsSync(join(targetRepo, '.dsh-manager'))).toBe(false)

      const childDriver = fixture.drivers.get(spawned.sessionId)!
      expect(childDriver.followups).toEqual(['Inspect code-dev.md and fix the API bug'])

      const sendTool = tools.executable('steward_session_send', mainAgent, mainToolSet)!
      await sendTool.execute(
        { sessionId: spawned.sessionId, message: 'Also verify edge cases while running' },
        { agent: mainAgent, signal: new AbortController().signal },
      )
      expect(childDriver.steers).toEqual(['Also verify edge cases while running'])

      childDriver.emitStatus('idle', 'First pass done')
      await sendTool.execute(
        { sessionId: spawned.sessionId, message: 'Run one more check' },
        { agent: mainAgent, signal: new AbortController().signal },
      )
      expect(childDriver.followups).toEqual([
        'Inspect code-dev.md and fix the API bug',
        'Run one more check',
      ])

      const listTool = tools.executable('steward_session_list', mainAgent, mainToolSet)!
      const listed = await listTool.execute(
        {},
        { agent: mainAgent, signal: new AbortController().signal },
      ) as { dispatches: Array<{ sessionId: string; status: string }> }
      expect(listed.dispatches.find(d => d.sessionId === spawned.sessionId)?.status).toBe('running')

      const stopTool = tools.executable('steward_session_stop', mainAgent, mainToolSet)!
      await stopTool.execute(
        { sessionId: spawned.sessionId },
        { agent: mainAgent, signal: new AbortController().signal },
      )
      expect(childDriver.cancelled).toBe(1)

      // Restart with an orphaned 'running' dispatch: reload must not remain stuck at 'running'
      await sendTool.execute(
        { sessionId: spawned.sessionId, message: 'Resume running turn before reload' },
        { agent: mainAgent, signal: new AbortController().signal },
      )
      await firstHandle.dispose()

      const secondHandle = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
      })
      const afterReload = await fixture.ctx.dshManagerSteward.listDispatches()
      expect(afterReload.dispatches.find(d => d.sessionId === spawned.sessionId)?.status).toBe('ended')
      await secondHandle.dispose()

      console.log('PASS AC-4 spawn-and-send')
    } finally {
      await fixture.dispose()
    }
  })

  it('isolates dispatched child sessions per owning Bot and respects enableDispatch=false', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const targetRepo = join(fixture.homeRepoRoot, 'shared-code')
      mkdirSync(targetRepo, { recursive: true })

      await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
      })
      const botA = await fixture.ctx.dshManagerSteward.ensureMainSession()
      const botB = await fixture.ctx.dshManagerSteward.createBot({ id: 'bot-b', name: 'Bot B' })
      const botC = await fixture.ctx.dshManagerSteward.createBot({
        id: 'bot-c',
        name: 'No Dispatch Bot',
        enableDispatch: false,
      })

      const agentA = fixture.ctx.agents.get(brandString<SessionId>(botA.sessionId))!
      const agentB = fixture.ctx.agents.get(brandString<SessionId>(botB.sessionId))!
      const agentC = fixture.ctx.agents.get(brandString<SessionId>(botC.sessionId))!

      const tools = fixture.ctx.get('tools') as {
        resolve(ctx: { agent: unknown; modelSelection: { provider: string; model: string }; signal: AbortSignal }): Promise<unknown>
        executable(name: string, scope?: unknown, toolSet?: unknown): { execute(args: unknown, exec: unknown): Promise<unknown> } | undefined
        get(name: string, scope?: unknown): { execute(args: unknown, exec: unknown): Promise<unknown> } | undefined
      }

      const toolSetA = await tools.resolve({ agent: agentA, modelSelection: { provider: 'mock', model: 'mock' }, signal: new AbortController().signal })
      const toolSetB = await tools.resolve({ agent: agentB, modelSelection: { provider: 'mock', model: 'mock' }, signal: new AbortController().signal })
      const toolSetC = await tools.resolve({ agent: agentC, modelSelection: { provider: 'mock', model: 'mock' }, signal: new AbortController().signal })

      expect(tools.executable('steward_main_status', agentC, toolSetC)).toBeDefined()
      expect(tools.executable('steward_spawn_session', agentC, toolSetC)).toBeUndefined()
      expect(tools.executable('steward_session_send', agentC, toolSetC)).toBeUndefined()
      expect(tools.executable('steward_session_stop', agentC, toolSetC)).toBeUndefined()
      const listToolC = tools.executable('steward_session_list', agentC, toolSetC)
      expect(listToolC).toBeDefined()
      const listC = await listToolC!.execute({}, { agent: agentC, signal: new AbortController().signal }) as { dispatches: unknown[] }
      expect(listC.dispatches).toEqual([])

      const childA = await tools.executable('steward_spawn_session', agentA, toolSetA)!.execute(
        { cwd: targetRepo, title: 'Task A1', prompt: 'Do A1' },
        { agent: agentA, signal: new AbortController().signal },
      ) as { sessionId: string }

      const childB = await tools.executable('steward_spawn_session', agentB, toolSetB)!.execute(
        { cwd: targetRepo, title: 'Task B1', prompt: 'Do B1' },
        { agent: agentB, signal: new AbortController().signal },
      ) as { sessionId: string }

      const listA = await tools.executable('steward_session_list', agentA, toolSetA)!.execute(
        {},
        { agent: agentA, signal: new AbortController().signal },
      ) as { dispatches: Array<{ sessionId: string; botId: string }> }
      expect(listA.dispatches.map(d => d.sessionId)).toEqual([childA.sessionId])

      const listB = await tools.executable('steward_session_list', agentB, toolSetB)!.execute(
        {},
        { agent: agentB, signal: new AbortController().signal },
      ) as { dispatches: Array<{ sessionId: string; botId: string }> }
      expect(listB.dispatches.map(d => d.sessionId)).toEqual([childB.sessionId])

      await expect(
        tools.executable('steward_session_send', agentB, toolSetB)!.execute(
          { sessionId: childA.sessionId, message: 'cross-bot hijack' },
          { agent: agentB, signal: new AbortController().signal },
        ),
      ).rejects.toThrow(/belongs to another bot/)

      await expect(
        tools.executable('steward_session_stop', agentB, toolSetB)!.execute(
          { sessionId: childA.sessionId },
          { agent: agentB, signal: new AbortController().signal },
        ),
      ).rejects.toThrow(/belongs to another bot/)

      await expect(
        tools.executable('steward_session_send', agentB, toolSetB)!.execute(
          { sessionId: botA.sessionId, message: 'direct bot-to-bot forbidden' },
          { agent: agentB, signal: new AbortController().signal },
        ),
      ).rejects.toThrow(/Cannot target a Steward \/ Bot root session/)

      expect((await fixture.ctx.dshManagerSteward.listDispatches({ botId: 'bot-b' })).dispatches.map(d => d.sessionId)).toEqual([childB.sessionId])

      console.log('PASS AC-3 cross-bot-dispatch-isolation')
    } finally {
      await fixture.dispose()
    }
  })
})
