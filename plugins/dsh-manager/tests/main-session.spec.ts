import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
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

describe('AC-1b main session workspace attachment', () => {
  it('attaches the fixed main session to the workspace at its cwd so IM binding can adopt it', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const handle = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
      })
      const main = await fixture.ctx.dshManagerSteward.ensureMainSession()

      expect(fixture.createdWorkspaces).toEqual([fixture.homeRepoRoot])
      expect(fixture.workspaceAttachments).toEqual([
        { workspacePath: fixture.homeRepoRoot, sessionId: main.sessionId },
      ])

      await fixture.ctx.dshManagerSteward.ensureMainSession()
      expect(fixture.workspaceAttachments).toHaveLength(1)
      expect(fixture.createdSessions).toHaveLength(1)
      console.log(`PASS AC-1b main-session-workspace-attach session=${main.sessionId}`)
      await handle.dispose()
    } finally {
      await fixture.dispose()
    }
  })

  it('re-anchors the main session when homeRepoRoot changes and keeps one anchor record', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const firstHandle = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
      })
      const first = await fixture.ctx.dshManagerSteward.ensureMainSession()
      await firstHandle.dispose()

      const nextRoot = join(fixture.homeRepoRoot, 'next-root')
      mkdirSync(nextRoot, { recursive: true })

      const secondHandle = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: nextRoot,
      })
      const second = await fixture.ctx.dshManagerSteward.ensureMainSession()

      expect(second.sessionId).not.toBe(first.sessionId)
      expect(second.cwd).toBe(nextRoot)
      expect(fixture.createdSessions).toEqual([first.sessionId, second.sessionId])
      expect(fixture.createdWorkspaces).toEqual([fixture.homeRepoRoot, nextRoot])
      expect(fixture.workspaceAttachments).toEqual([
        { workspacePath: fixture.homeRepoRoot, sessionId: first.sessionId },
        { workspacePath: nextRoot, sessionId: second.sessionId },
      ])
      expect(await fixture.ctx.dshManagerSteward.persistedMainCount()).toBe(1)
      const status = await fixture.ctx.dshManagerSteward.status()
      expect(status.main?.sessionId).toBe(second.sessionId)
      console.log(`PASS AC-1b main-session-reanchor from=${first.sessionId} to=${second.sessionId}`)
      await secondHandle.dispose()
    } finally {
      await fixture.dispose()
    }
  })
})
