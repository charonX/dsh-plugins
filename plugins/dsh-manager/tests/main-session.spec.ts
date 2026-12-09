import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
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

describe('AC-1c configurable main session (mainSessionId)', () => {
  it('adopts an existing project session as the steward main session', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const projectRoot = join(fixture.homeRepoRoot, 'repos', 'demo')
      mkdirSync(projectRoot, { recursive: true })
      const pinnedId = 'session-project-conversation'
      const handle = await fixture.ctx.agents.create({
        sessionId: brandString<SessionId>(pinnedId),
        meta: { cwd: projectRoot },
      })
      await handle.dispose()

      const plugin = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
        mainSessionId: pinnedId,
      })
      const main = await fixture.ctx.dshManagerSteward.ensureMainSession()

      expect(main.sessionId).toBe(pinnedId)
      expect(main.cwd).toBe(projectRoot)
      expect(fixture.createdSessions).toEqual([pinnedId])
      expect(fixture.resumedSessions).toEqual([pinnedId])
      expect(fixture.createdWorkspaces).toEqual([projectRoot])
      expect(fixture.workspaceAttachments).toEqual([
        { workspacePath: projectRoot, sessionId: pinnedId },
      ])
      console.log(`PASS AC-1c main-session-pinned session=${pinnedId} cwd=${projectRoot}`)
      await plugin.dispose()
    } finally {
      await fixture.dispose()
    }
  })

  it('does not resume a pinned session that is already live and never closes it on unload', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const liveId = 'session-live-conversation'
      const live = await fixture.ctx.agents.create({
        sessionId: brandString<SessionId>(liveId),
        meta: { cwd: fixture.homeRepoRoot },
      })
      const plugin = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
        mainSessionId: liveId,
      })
      const main = await fixture.ctx.dshManagerSteward.ensureMainSession()
      expect(main.sessionId).toBe(liveId)
      expect(fixture.resumedSessions).toEqual([])
      expect(fixture.createdSessions).toEqual([liveId])

      await plugin.dispose()
      expect(fixture.drivers.has(liveId)).toBe(true)
      await live.dispose()
    } finally {
      await fixture.dispose()
    }
  })

  it('switches the anchor when mainSessionId changes and reports unknown ids', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const firstRoot = join(fixture.homeRepoRoot, 'repos', 'first')
      const secondRoot = join(fixture.homeRepoRoot, 'repos', 'second')
      mkdirSync(firstRoot, { recursive: true })
      mkdirSync(secondRoot, { recursive: true })
      await (await fixture.ctx.agents.create({
        sessionId: brandString<SessionId>('session-first'),
        meta: { cwd: firstRoot },
      })).dispose()
      await (await fixture.ctx.agents.create({
        sessionId: brandString<SessionId>('session-second'),
        meta: { cwd: secondRoot },
      })).dispose()

      const first = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
        mainSessionId: 'session-first',
      })
      expect((await fixture.ctx.dshManagerSteward.ensureMainSession()).cwd).toBe(firstRoot)
      await first.dispose()

      const second = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
        mainSessionId: 'session-second',
      })
      const switched = await fixture.ctx.dshManagerSteward.ensureMainSession()
      expect(switched.sessionId).toBe('session-second')
      expect(switched.cwd).toBe(secondRoot)
      expect(await fixture.ctx.dshManagerSteward.persistedMainCount()).toBe(1)
      expect(fixture.workspaceAttachments).toContainEqual({
        workspacePath: secondRoot,
        sessionId: 'session-second',
      })
      await second.dispose()

      const broken = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
        mainSessionId: 'session-does-not-exist',
      })
      await expect(fixture.ctx.dshManagerSteward.ensureMainSession()).rejects.toThrow(/does not exist/)
      await broken.dispose()
      console.log('PASS AC-1c main-session-pinned-switch')
    } finally {
      await fixture.dispose()
    }
  })
})

describe('AC-1d pinning through the remote entry point', () => {
  it('pins an existing session, survives a reload, rejects unknown ids, and unpins back to the synthesized anchor', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const projectRoot = join(fixture.homeRepoRoot, 'repos', 'pinned-project')
      mkdirSync(projectRoot, { recursive: true })
      await (await fixture.ctx.agents.create({
        sessionId: brandString<SessionId>('session-pinned'),
        meta: { cwd: projectRoot },
      })).dispose()

      const handle = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
      })
      const initial = await fixture.ctx.dshManagerSteward.ensureMainSession()
      expect(initial.pinned).toBe(false)

      const pinned = await fixture.ctx.dshManagerSteward.setMainSession({ sessionId: 'session-pinned' })
      expect(pinned.main?.sessionId).toBe('session-pinned')
      expect(pinned.main?.cwd).toBe(projectRoot)
      expect(pinned.main?.pinned).toBe(true)
      expect(fixture.workspaceAttachments).toContainEqual({
        workspacePath: projectRoot,
        sessionId: 'session-pinned',
      })

      await expect(
        fixture.ctx.dshManagerSteward.setMainSession({ sessionId: 'session-missing' }),
      ).rejects.toThrow(/does not exist/)
      expect((await fixture.ctx.dshManagerSteward.status()).main?.sessionId).toBe('session-pinned')
      await handle.dispose()

      const reloaded = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
      })
      const afterReload = await fixture.ctx.dshManagerSteward.ensureMainSession()
      expect(afterReload.sessionId).toBe('session-pinned')
      expect(afterReload.pinned).toBe(true)

      const cleared = await fixture.ctx.dshManagerSteward.setMainSession({ sessionId: null })
      expect(cleared.main?.pinned).toBe(false)
      expect(cleared.main?.cwd).toBe(fixture.homeRepoRoot)
      expect(cleared.main?.sessionId).not.toBe('session-pinned')
      console.log(`PASS AC-1d main-session-pin-rpc pinned=${String(pinned.main?.sessionId)}`)
      await reloaded.dispose()
    } finally {
      await fixture.dispose()
    }
  })
})
