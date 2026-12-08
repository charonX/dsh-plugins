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
})
