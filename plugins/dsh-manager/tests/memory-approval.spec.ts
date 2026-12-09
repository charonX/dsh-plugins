import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import DshManagerSteward from '../src/index.ts'
import { createStewardTestHarness } from './helpers.ts'

describe('AC-3 core memory write native userApproval gate', () => {
  it('requires native userApproval for MEMORY.md edits while allowing direct log appends', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const memDir = join(fixture.homeRepoRoot, 'memory')
      mkdirSync(memDir, { recursive: true })
      const corePath = join(memDir, 'MEMORY.md')
      writeFileSync(corePath, '# Core\nOriginal line\n', 'utf8')

      await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
        requireCoreMemoryApproval: true,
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
      const writeTool = tools.executable('steward_memory_write', mainAgent, mainToolSet)!

      fixture.approvalOutcome = 'rejected'
      const denied = await writeTool.execute(
        { target: 'core', content: '# Core\nReplaced line\n', reason: 'Update user rule' },
        { agent: mainAgent, callId: 'call-deny', signal: new AbortController().signal },
      ) as { written: boolean; outcome?: string }
      expect(denied.written).toBe(false)
      expect(denied.outcome).toBe('rejected')
      expect(readFileSync(corePath, 'utf8')).toBe('# Core\nOriginal line\n')

      fixture.approvalOutcome = 'allowed-once'
      const approved = await writeTool.execute(
        { target: 'core', content: '# Core\nReplaced line\n', reason: 'Update user rule' },
        { agent: mainAgent, callId: 'call-approve', signal: new AbortController().signal },
      ) as { written: boolean; outcome?: string }
      expect(approved.written).toBe(true)
      expect(readFileSync(corePath, 'utf8')).toBe('# Core\nReplaced line\n')
      expect(fixture.approvalRequests).toHaveLength(2)

      const beforeLogApprovals = fixture.approvalRequests.length
      const logResult = await writeTool.execute(
        { target: 'log', month: '2026-12', content: 'Completed alignment check.' },
        { agent: mainAgent, callId: 'call-log', signal: new AbortController().signal },
      ) as { written: boolean }
      expect(logResult.written).toBe(true)
      expect(fixture.approvalRequests).toHaveLength(beforeLogApprovals)
      expect(readFileSync(join(memDir, 'log', '2026-12.md'), 'utf8')).toContain('Completed alignment check.')

      console.log('PASS AC-3 memory-native-approval')
    } finally {
      await fixture.dispose()
    }
  })
})
