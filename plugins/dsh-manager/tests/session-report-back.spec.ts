import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import DshManagerSteward from '../src/index.ts'
import { createStewardTestHarness } from './helpers.ts'

describe('AC-5 spawned session report-back and automatic turn-end relay + IM push', () => {
  it('supports explicit steward_report_back, automatic fallback on managed turn end, and skips manual child turns', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const targetRepo = join(fixture.homeRepoRoot, 'app-repo')
      mkdirSync(targetRepo, { recursive: true })

      await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
      })
      const main = await fixture.ctx.dshManagerSteward.ensureMainSession()
      const mainDriver = fixture.drivers.get(main.sessionId)!
      const tools = fixture.ctx.get('tools') as {
        resolve(ctx: { agent: unknown; modelSelection: { provider: string; model: string }; signal: AbortSignal }): Promise<unknown>
        executable(name: string, scope?: unknown, toolSet?: unknown): { execute(args: unknown, exec: unknown): Promise<unknown> } | undefined
      }

      const mainToolSet = await tools.resolve({
        agent: mainDriver.agent,
        modelSelection: { provider: 'mock', model: 'mock' },
        signal: new AbortController().signal,
      })
      expect(tools.executable('steward_report_back', mainDriver.agent, mainToolSet)).toBeUndefined()

      const spawnTool = tools.executable('steward_spawn_session', mainDriver.agent, mainToolSet)!
      const spawned = await spawnTool.execute(
        { cwd: targetRepo, title: 'Audit logs', prompt: 'Audit recent logs' },
        { agent: mainDriver.agent, signal: new AbortController().signal },
      ) as { sessionId: string }
      const childDriver = fixture.drivers.get(spawned.sessionId)!

      // 1. Explicit steward_report_back while main session is idle -> triggers followup + IM delivery
      const childToolSet = await tools.resolve({
        agent: childDriver.agent,
        modelSelection: { provider: 'mock', model: 'mock' },
        signal: new AbortController().signal,
      })
      const reportTool = tools.executable('steward_report_back', childDriver.agent, childToolSet)!
      await reportTool.execute(
        { summary: 'Need confirmation before deleting stale logs', needsDecision: true },
        { agent: childDriver.agent, signal: new AbortController().signal },
      )
      expect(mainDriver.followups).toHaveLength(1)
      expect(mainDriver.followups[0]).toContain(spawned.sessionId)
      expect(mainDriver.followups[0]).toContain('Need confirmation before deleting stale logs')
      expect(fixture.deliveredImTexts).toHaveLength(1)
      expect(fixture.deliveredImTexts[0]?.sessionId).toBe(main.sessionId)

      // Ending that already-reported managed turn should NOT double-deliver
      childDriver.emitStatus('idle', 'Paused waiting for confirmation')
      await vi.waitFor(async () => {
        const res = await fixture.ctx.dshManagerSteward.listDispatches()
        expect(res.dispatches.find(item => item.sessionId === spawned.sessionId)?.status).toBe('idle')
      })
      expect(mainDriver.followups).toHaveLength(1)
      expect(fixture.deliveredImTexts).toHaveLength(1)

      // 2. Managed turn without explicit report_back + main session running -> inject + IM push
      const sendTool = tools.executable('steward_session_send', mainDriver.agent, mainToolSet)!
      await sendTool.execute(
        { sessionId: spawned.sessionId, message: 'Proceed with cleanup' },
        { agent: mainDriver.agent, signal: new AbortController().signal },
      )
      expect(mainDriver.status).toBe('running')
      childDriver.emitStatus('idle', 'Cleaned up 12 stale files')
      await vi.waitFor(() => {
        expect(mainDriver.injects).toHaveLength(1)
        expect(fixture.deliveredImTexts).toHaveLength(2)
      })
      expect(mainDriver.injects[0]).toContain('Cleaned up 12 stale files')

      // 3. Manual user turn directly inside child session -> no automatic report-back
      mainDriver.emitStatus('idle', 'Noted')
      childDriver.emitStatus('running')
      await vi.waitFor(async () => {
        const res = await fixture.ctx.dshManagerSteward.listDispatches()
        expect(res.dispatches.find(item => item.sessionId === spawned.sessionId)?.status).toBe('running')
      })
      childDriver.emitStatus('idle', 'Manual chat answer inside child')
      await vi.waitFor(async () => {
        const res = await fixture.ctx.dshManagerSteward.listDispatches()
        expect(res.dispatches.find(item => item.sessionId === spawned.sessionId)?.lastSummary).toBe('Manual chat answer inside child')
      })
      expect(mainDriver.followups).toHaveLength(1)
      expect(mainDriver.injects).toHaveLength(1)
      expect(fixture.deliveredImTexts).toHaveLength(2)

      console.log('PASS AC-5 bidirectional-report-and-im')
    } finally {
      await fixture.dispose()
    }
  })
})
