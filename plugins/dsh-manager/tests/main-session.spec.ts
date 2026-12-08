import { describe, expect, it } from 'vitest'
import DshManagerSteward from '../src/index.ts'
import { createStewardTestHarness } from './helpers.ts'

describe('AC-1 fixed main session anchoring', () => {
  it('anchors a single Steward Main session at boot and reuses the same mainSessionId across plugin reloads', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const firstHandle = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
      })
      const firstStatus = await fixture.ctx.dshManagerSteward.ensureMainSession()
      expect(firstStatus.sessionId).toBeTruthy()
      expect(firstStatus.cwd).toBe(fixture.homeRepoRoot)
      expect(fixture.createdSessions).toHaveLength(1)

      const domainCheck = await fixture.ctx.dshManagerSteward.status()
      expect(domainCheck.main?.sessionId).toBe(firstStatus.sessionId)
      const mainAgent = fixture.ctx.agents.get(firstStatus.sessionId as never)
      const titleEvent = [...((mainAgent?.session.snapshotEvents() ?? []) as readonly { type: string; data?: { title?: string } }[])]
        .reverse()
        .find(event => event.type === 'session/title')
      expect(String(titleEvent?.data?.title ?? '')).toContain('Steward Main')

      await firstHandle.dispose()

      const secondHandle = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
      })
      const secondStatus = await fixture.ctx.dshManagerSteward.ensureMainSession()
      expect(secondStatus.sessionId).toBe(firstStatus.sessionId)
      expect(fixture.createdSessions).toHaveLength(1)
      expect(fixture.resumedSessions).toEqual([firstStatus.sessionId])

      const listed = await fixture.ctx.dshManagerSteward.persistedMainCount()
      expect(listed).toBe(1)
      console.log(`PASS AC-1 main-session-anchor mainSessionCount=${listed}`)
      await secondHandle.dispose()
    } finally {
      await fixture.dispose()
    }
  })
})
